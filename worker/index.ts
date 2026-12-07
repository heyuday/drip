import type { Env, GenJob, Item, Profile } from './types';
import { itemUrl, storeName } from './retailers';
import { json, rid, getCookie } from './util';
import { analyzePerson, provider, type RefImage } from './gen';
import { learn, eligible, type Weights } from './recommend';
import {
  LOOKS, LOOK_BY_ID, MAX_REFS, PENDING_MS, PREVIEW, type UserRow,
  matches, dropUnseen, budgetLeft, enqueuePreview, fill, starterTargets, processJob,
} from './pipeline';

const COOKIE = 'drape_sid';
const GEN_SECONDS = 40;   // typical time for one image, queue included
const MAX_REF_BYTES = 1_500_000;

function cardOut(c: any, env: Env) {
  const look = LOOK_BY_ID.get(c.look_id);
  if (!look) return null;
  const tier = (items: Item[]) => ({
    items: items.map((i) => ({ kind: i.kind, name: i.name, brand: i.brand, price: i.price, store: storeName(i), url: itemUrl(i, env, look.gender) })),
    total: Math.round(items.reduce((s, i) => s + (i.price || 0), 0)),
  });
  return {
    id: c.id,
    image: c.image_id ? `/i/${c.image_id}` : null,
    action: c.action,
    scene: c.scene,
    rating: c.rating || null,
    look: {
      id: look.id, title: look.title, inspo: look.inspo, gender: look.gender,
      categories: look.categories, seasons: look.seasons,
      tiers: {
        budget: tier(look.tiers?.budget || look.items),
        mid: tier(look.items),
        premium: tier(look.tiers?.premium || look.items),
      },
    },
  };
}

async function getUser(env: Env, req: Request): Promise<UserRow | null> {
  const sid = getCookie(req, COOKIE);
  if (!sid) return null;
  return env.DB.prepare('SELECT id, profile, weights, refs FROM users WHERE id = ?').bind(sid).first<UserRow>();
}

async function handleApi(req: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  const path = url.pathname;

  if (path === '/api/auth' && req.method === 'POST') {
    const { code } = await req.json<any>().catch(() => ({}));
    if (!env.INVITE_CODE || String(code || '').trim().toLowerCase() !== env.INVITE_CODE.toLowerCase()) {
      return json({ error: 'That code didn’t work.' }, 401);
    }
    const existing = await getUser(env, req);
    const id = existing?.id || rid(18);
    if (!existing) {
      await env.DB.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').bind(id, Date.now()).run();
    }
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    return json({ ok: true }, 200, {
      'set-cookie': `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`,
    });
  }

  const user = await getUser(env, req);
  if (!user) return json({ error: 'auth' }, 401);
  const profile: Profile = JSON.parse(user.profile || '{}');

  if (path === '/api/me' && req.method === 'GET') {
    const counts = await env.DB.prepare(
      "SELECT SUM(action = 'like') AS liked, SUM(action IS NOT NULL) AS seen FROM cards WHERE user_id = ?",
    ).bind(user.id).first<any>();
    const spend = await env.DB.prepare('SELECT SUM(gens) AS gens, SUM(cost) AS cost FROM usage WHERE user_id = ?').bind(user.id).first<any>();
    return json({
      usage: { gens: spend?.gens || 0, cost: Math.round((spend?.cost || 0) * 1000) / 1000 },
      profile,
      refs: (JSON.parse(user.refs || '[]') as string[]).map((id) => `/i/${id}`),
      liked: counts?.liked || 0,
      seen: counts?.seen || 0,
      provider: provider(env),
    });
  }

  if (path === '/api/refs' && req.method === 'POST') {
    const form = await req.formData();
    const files = form.getAll('photo').filter((f): f is File => typeof f !== 'string').slice(0, MAX_REFS);
    if (!files.length) return json({ error: 'No photos received' }, 400);
    for (const f of files) if (f.size > MAX_REF_BYTES) return json({ error: 'Photo too large' }, 413);
    const refs: RefImage[] = [];
    for (const f of files) {
      const id = rid(18);
      const mime = f.type || 'image/jpeg';
      const bytes = await f.arrayBuffer();
      refs.push({ id, mime, bytes });
      await env.IMAGES.put(id, bytes, { metadata: { mime, user: user.id } });
    }
    const oldRefs: string[] = JSON.parse(user.refs || '[]');
    await Promise.all(oldRefs.map((id) => env.IMAGES.delete(id)));
    await env.DB.prepare('UPDATE users SET refs = ? WHERE id = ?').bind(JSON.stringify(refs.map((r) => r.id)), user.id).run();
    // Unseen cards were made from the old photos: drop them.
    await dropUnseen(env, user.id);

    const hint = String(form.get('shop_for') || '');
    const auto = await analyzePerson(env, refs);
    const next: Profile = { ...profile, ...(auto || {}), analyzed: !!auto };
    if (hint === 'men' || hint === 'women') next.shop_for = next.shop_for || hint;
    if (!next.shop_for) next.shop_for = 'both';
    next.confirmed = false;
    await env.DB.prepare('UPDATE users SET profile = ? WHERE id = ?').bind(JSON.stringify(next), user.id).run();
    // Start cooking right away: the "is this you?" preview, plus a first few looks.
    if (provider(env)) {
      const fresh = { ...user, refs: JSON.stringify(refs.map((r) => r.id)), profile: JSON.stringify(next) };
      await enqueuePreview(env, user.id);
      ctx.waitUntil(fill(env, fresh, [{ filters: [], want: 3 }]).then(() => {}));
    }
    return json({ profile: next, refs: refs.map((r) => `/i/${r.id}`) });
  }

  if (path === '/api/profile' && req.method === 'PUT') {
    const body = await req.json<any>();
    const next: Profile = { ...profile };
    if (['men', 'women', 'both'].includes(body.shop_for)) next.shop_for = body.shop_for;
    if (Number.isFinite(body.height_cm) && body.height_cm > 120 && body.height_cm < 230) next.height_cm = Math.round(body.height_cm);
    if (typeof body.build === 'string') next.build = body.build.slice(0, 20);
    if (typeof body.description === 'string') next.description = body.description.slice(0, 160);
    if (['never', 'sometimes', 'always'].includes(body.glasses)) next.glasses = body.glasses;
    if (['budget', 'mid', 'premium'].includes(body.budget)) next.budget = body.budget;   // only changes links, not photos
    await env.DB.prepare('UPDATE users SET profile = ? WHERE id = ?').bind(JSON.stringify(next), user.id).run();
    // Cards rendered with the old body/profile are stale.
    if (next.height_cm !== profile.height_cm || next.build !== profile.build || next.description !== profile.description || next.glasses !== profile.glasses) {
      await dropUnseen(env, user.id);
      if (provider(env)) {
        const fresh = { ...user, profile: JSON.stringify(next) };
        await enqueuePreview(env, user.id);
        ctx.waitUntil(fill(env, fresh, next.confirmed ? starterTargets(next) : [{ filters: [], want: 3 }]).then(() => {}));
      }
    }
    return json({ profile: next });
  }

  if (path === '/api/preview' && req.method === 'GET') {
    const { results } = await env.DB.prepare(
      "SELECT look_id, image_id, created_at FROM cards WHERE user_id = ? AND look_id IN ('_face', '_body')",
    ).bind(user.id).all<any>();
    const hasRefs = JSON.parse(user.refs || '[]').length > 0;
    const alive = results.filter((r) => r.image_id || r.created_at > Date.now() - PENDING_MS);
    if (hasRefs && alive.length < 2 && provider(env)) {
      ctx.waitUntil(enqueuePreview(env, user.id));     // lost or never made: make it now
    }
    const img = (k: string) => {
      const r = results.find((x) => x.look_id === k && x.image_id);
      return r ? `/i/${r.image_id}` : null;
    };
    return json({ face: img(PREVIEW.face), body: img(PREVIEW.body), notes: profile.notes || '', confirmed: !!profile.confirmed });
  }

  if (path === '/api/feedback' && req.method === 'POST') {
    const body = await req.json<any>().catch(() => ({}));
    if ((await budgetLeft(env, user.id)) < 2) return json({ error: 'That’s today’s limit. Come back tomorrow to redo it.' }, 429);
    const next: Profile = { ...profile, confirmed: false, notes: String(body.notes || '').trim().slice(0, 400) || undefined };
    await env.DB.prepare('UPDATE users SET profile = ? WHERE id = ?').bind(JSON.stringify(next), user.id).run();
    await dropUnseen(env, user.id);
    await enqueuePreview(env, user.id);
    const fresh = { ...user, profile: JSON.stringify(next) };
    ctx.waitUntil(fill(env, fresh, [{ filters: [], want: 3 }]).then(() => {}));
    return json({ profile: next });
  }

  if (path === '/api/confirm' && req.method === 'POST') {
    const next: Profile = { ...profile, confirmed: true };
    await env.DB.prepare('UPDATE users SET profile = ? WHERE id = ?').bind(JSON.stringify(next), user.id).run();
    // Starter pack: a few looks ready under every filter chip, so switching is instant.
    const r = await fill(env, { ...user, profile: JSON.stringify(next) }, starterTargets(next));
    return json({ profile: next, queued: r.queued });
  }

  if (path === '/api/feed' && req.method === 'POST') {
    const body = await req.json<any>().catch(() => ({}));
    const filters: string[] = Array.isArray(body.filters) ? body.filters.map(String).slice(0, 10) : [];
    const have = new Set<string>(Array.isArray(body.have) ? body.have.map(String) : []);
    if (!provider(env)) return json({ cards: [], pending: 0, error: 'Image generation isn’t configured yet (missing API key).' });
    if (!JSON.parse(user.refs || '[]').length) return json({ cards: [], pending: 0, error: 'Add your photos first.' });

    let exhausted = false;
    if (body.top_up) {
      // Keep enough cooking that a fast swiper never catches up: an image takes
      // ~40s, so at one swipe every `pace` seconds we need ~40/pace in the pipe.
      const pace = Number(body.pace);
      const want = Number.isFinite(pace) && pace > 0 ? Math.min(10, Math.max(4, Math.ceil(GEN_SECONDS / pace) + 2)) : 4;
      const r = await fill(env, user, [{ filters, want }]);
      exhausted = r.exhausted[0];
    }
    const { results } = await env.DB.prepare(
      "SELECT * FROM cards WHERE user_id = ? AND action IS NULL AND substr(look_id, 1, 1) != '_' AND (image_id IS NOT NULL OR created_at > ?) ORDER BY created_at LIMIT 200",
    ).bind(user.id, Date.now() - PENDING_MS).all<any>();
    const mine = results.filter((c) => {
      const look = LOOK_BY_ID.get(c.look_id);
      return look && matches(look, filters);
    });
    const ready = mine.filter((c) => c.image_id && !have.has(c.id)).slice(0, 6).map((c: any) => cardOut(c, env)).filter(Boolean);
    const pending = mine.filter((c) => !c.image_id).length;
    let error: string | undefined;
    if (!ready.length && !pending && !mine.some((c) => have.has(c.id))) {
      if (exhausted) {
        const any = eligible({ looks: LOOKS, shopFor: profile.shop_for || 'both', filters }).length;
        error = any ? 'You’ve seen everything in this filter for now.' : 'No looks match these filters.';
      } else if (body.top_up && (await budgetLeft(env, user.id)) <= 0) {
        error = 'That’s today’s limit. Come back tomorrow for more looks.';
      }
    }
    return json({ cards: ready, pending, error });
  }

  if (path === '/api/swipe' && req.method === 'POST') {
    const { card_id, action } = await req.json<any>();
    if (!['like', 'nope'].includes(action)) return json({ error: 'bad action' }, 400);
    const card = await env.DB.prepare('SELECT * FROM cards WHERE id = ? AND user_id = ?').bind(card_id, user.id).first<any>();
    if (!card) return json({ error: 'not found' }, 404);
    const look = LOOK_BY_ID.get(card.look_id);
    const weights: Weights = JSON.parse(user.weights || '{}');
    if (look && !card.action) learn(weights, look, action);
    const stmts = [
      env.DB.prepare('UPDATE cards SET action = ?, acted_at = ? WHERE id = ?').bind(action, Date.now(), card.id),
      env.DB.prepare('UPDATE users SET weights = ? WHERE id = ?').bind(JSON.stringify(weights), user.id),
    ];
    // Storage hygiene: we only keep pixels for looks people liked.
    const rated = await env.DB.prepare('SELECT 1 FROM ratings WHERE card_id = ?').bind(card.id).first();
    if (action === 'nope' && card.image_id && !rated) {
      ctx.waitUntil(env.IMAGES.delete(card.image_id));
      stmts.push(env.DB.prepare('UPDATE cards SET image_id = NULL WHERE id = ?').bind(card.id));
    }
    if (action === 'like' && card.image_id && !card.action) {
      // Liked images are kept: rewrite without the expiry.
      ctx.waitUntil((async () => {
        const r = await env.IMAGES.getWithMetadata<any>(card.image_id, 'arrayBuffer');
        if (r.value) await env.IMAGES.put(card.image_id, r.value, { metadata: r.metadata });
      })());
    }
    await env.DB.batch(stmts);
    return json({ ok: true });
  }

  // "Looks real / looks off": a snapshot of image + prompt + verdict, kept for
  // training a photo-quality model later. The image is kept (no expiry).
  if (path === '/api/rate' && req.method === 'POST') {
    const body = await req.json<any>().catch(() => ({}));
    if (!['real', 'off'].includes(body.verdict)) return json({ error: 'bad verdict' }, 400);
    const card = await env.DB.prepare('SELECT * FROM cards WHERE id = ? AND user_id = ?').bind(body.card_id, user.id).first<any>();
    if (!card) return json({ error: 'not found' }, 404);
    const reasons = (Array.isArray(body.reasons) ? body.reasons : []).map((r: unknown) => String(r).slice(0, 40)).slice(0, 8);
    await env.DB.prepare(
      `INSERT INTO ratings (card_id, user_id, look_id, image_id, prompt, model, verdict, reasons, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(card_id) DO UPDATE SET verdict = excluded.verdict, reasons = excluded.reasons, note = excluded.note, created_at = excluded.created_at`,
    ).bind(card.id, user.id, card.look_id, card.image_id, card.prompt, card.model, body.verdict, JSON.stringify(reasons),
      body.note ? String(body.note).slice(0, 300) : null, Date.now()).run();
    if (card.image_id) {
      ctx.waitUntil((async () => {
        const r = await env.IMAGES.getWithMetadata<any>(card.image_id, 'arrayBuffer');
        if (r.value) await env.IMAGES.put(card.image_id, r.value, { metadata: r.metadata });
      })());
    }
    return json({ ok: true });
  }

  if (path === '/api/saved' && req.method === 'GET') {
    const { results } = await env.DB.prepare(
      "SELECT * FROM cards WHERE user_id = ? AND action = 'like' AND image_id IS NOT NULL ORDER BY acted_at DESC LIMIT 200",
    ).bind(user.id).all<any>();
    return json({ cards: results.map((c: any) => cardOut(c, env)).filter(Boolean) });
  }

  if (path === '/api/unsave' && req.method === 'POST') {
    const { card_id } = await req.json<any>();
    const card = await env.DB.prepare('SELECT * FROM cards WHERE id = ? AND user_id = ?').bind(card_id, user.id).first<any>();
    if (!card) return json({ error: 'not found' }, 404);
    if (card.image_id) await env.IMAGES.delete(card.image_id);
    await env.DB.prepare("UPDATE cards SET action = 'nope', image_id = NULL WHERE id = ?").bind(card.id).run();
    return json({ ok: true });
  }

  if (path === '/api/reset-taste' && req.method === 'POST') {
    await env.DB.prepare("UPDATE users SET weights = '{}' WHERE id = ?").bind(user.id).run();
    return json({ ok: true });
  }

  if (path === '/api/delete-me' && req.method === 'POST') {
    const { results } = await env.DB.prepare('SELECT image_id FROM cards WHERE user_id = ? AND image_id IS NOT NULL').bind(user.id).all<any>();
    const rated = await env.DB.prepare('SELECT image_id FROM ratings WHERE user_id = ? AND image_id IS NOT NULL').bind(user.id).all<any>();
    const ids = [...new Set([...results, ...rated.results].map((r) => r.image_id as string)), ...(JSON.parse(user.refs || '[]') as string[])];
    await Promise.all(ids.map((id) => env.IMAGES.delete(id)));
    await env.DB.batch([
      env.DB.prepare('DELETE FROM cards WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM ratings WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
    ]);
    return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0` });
  }

  return json({ error: 'not found' }, 404);
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', woff2: 'font/woff2', woff: 'font/woff',
  bin: 'application/octet-stream', txt: 'text/plain', webmanifest: 'application/manifest+json',
};

// The built frontend lives in KV (scripts/upload-static.mjs). SPA fallback to index.html.
async function serveStatic(env: Env, url: URL, req: Request): Promise<Response> {
  let path = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  let obj = await env.STATIC.get(path, 'stream');
  if (!obj && !/\.[a-z0-9]+$/i.test(path)) { path = 'index.html'; obj = await env.STATIC.get(path, 'stream'); }
  if (!obj) return new Response('not found', { status: 404 });
  const ext = path.split('.').pop()!.toLowerCase();
  const hashed = path.startsWith('assets/') || path.startsWith('models/');
  return new Response(obj, {
    headers: {
      'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-robots-tag': 'noindex, nofollow',
      'referrer-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    },
  });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, env, url, ctx);
      if (url.pathname.startsWith('/i/')) {
        const id = url.pathname.slice(3);
        const img = await env.IMAGES.getWithMetadata<{ mime: string }>(id, 'stream');
        if (!img.value) return new Response('not found', { status: 404 });
        return new Response(img.value, {
          headers: { 'content-type': img.metadata?.mime || 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable', 'x-robots-tag': 'noindex' },
        });
      }
      return await serveStatic(env, url, req);
    } catch (e) {
      console.log('error', String(e), (e as Error)?.stack);
      return json({ error: 'Something went wrong.' }, 500);
    }
  },

  // Background generation (see pipeline.ts). A batch's cards render in parallel:
  // the queue only scales consumers up gradually, so one-at-a-time would serialize.
  async queue(batch: MessageBatch<GenJob>, env: Env): Promise<void> {
    await Promise.all(batch.messages.map(async (msg) => {
      try {
        await processJob(env, msg.body);
        msg.ack();
      } catch (e) {
        console.log('gen failed', msg.body.card, `attempt ${msg.attempts}`, String(e).slice(0, 300));
        if (msg.attempts < 3) msg.retry({ delaySeconds: 5 * msg.attempts });
        else {
          await env.DB.prepare('DELETE FROM cards WHERE id = ? AND image_id IS NULL').bind(msg.body.card).run();
          msg.ack();
        }
      }
    }));
  },
} satisfies ExportedHandler<Env, GenJob>;
