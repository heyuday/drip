import looksData from '../catalog/sample.json'; // TEMP-SAMPLE
import type { Env, Look, Profile } from './types';
import { json, rid, today, getCookie } from './util';
import { buildPrompt, generateImage, analyzePerson, provider, type RefImage } from './gen';
import { pickLook, learn, eligible, type Weights } from './recommend';

const LOOKS = looksData as Look[];
const LOOK_BY_ID = new Map(LOOKS.map((l) => [l.id, l]));
const COOKIE = 'drape_sid';
const MAX_REFS = 6;
const MAX_REF_BYTES = 1_500_000;

interface UserRow { id: string; profile: string; weights: string; refs: string }
const GEN_TTL = 14 * 24 * 3600;

function cardOut(c: any) {
  const look = LOOK_BY_ID.get(c.look_id);
  if (!look) return null;
  return {
    id: c.id,
    image: c.image_id ? `/i/${c.image_id}` : null,
    action: c.action,
    scene: c.scene,
    look: {
      id: look.id, title: look.title, inspo: look.inspo, gender: look.gender,
      categories: look.categories, seasons: look.seasons, items: look.items,
      total: Math.round(look.items.reduce((s, i) => s + (i.price || 0), 0)),
    },
  };
}

async function getUser(env: Env, req: Request): Promise<UserRow | null> {
  const sid = getCookie(req, COOKIE);
  if (!sid) return null;
  return env.DB.prepare('SELECT id, profile, weights, refs FROM users WHERE id = ?').bind(sid).first<UserRow>();
}

async function loadRefs(env: Env, user: UserRow): Promise<RefImage[]> {
  const ids: string[] = JSON.parse(user.refs || '[]');
  const out: RefImage[] = [];
  for (const id of ids.slice(0, MAX_REFS)) {
    const r = await env.IMAGES.getWithMetadata<{ mime: string }>(id, 'arrayBuffer');
    if (r.value) out.push({ id, mime: r.metadata?.mime || 'image/jpeg', bytes: r.value });
  }
  return out;
}

async function dropUnseen(env: Env, userId: string) {
  const { results } = await env.DB.prepare('SELECT image_id FROM cards WHERE user_id = ? AND action IS NULL').bind(userId).all<any>();
  await Promise.all(results.filter((r) => r.image_id).map((r) => env.IMAGES.delete(r.image_id)));
  await env.DB.prepare('DELETE FROM cards WHERE user_id = ? AND action IS NULL').bind(userId).run();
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
    await env.DB.prepare('UPDATE users SET profile = ? WHERE id = ?').bind(JSON.stringify(next), user.id).run();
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
    await env.DB.prepare('UPDATE users SET profile = ? WHERE id = ?').bind(JSON.stringify(next), user.id).run();
    // Cards rendered with the old body/profile are stale.
    if (next.height_cm !== profile.height_cm || next.build !== profile.build || next.description !== profile.description || next.glasses !== profile.glasses) {
      await dropUnseen(env, user.id);
    }
    return json({ profile: next });
  }

  if (path === '/api/queue' && req.method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM cards WHERE user_id = ? AND action IS NULL AND image_id IS NOT NULL ORDER BY created_at LIMIT 10',
    ).bind(user.id).all<any>();
    return json({ cards: results.map(cardOut).filter(Boolean) });
  }

  if (path === '/api/next' && req.method === 'POST') {
    const body = await req.json<any>().catch(() => ({}));
    const filters: string[] = Array.isArray(body.filters) ? body.filters.map(String).slice(0, 10) : [];
    const exclude = new Set<string>(Array.isArray(body.exclude) ? body.exclude.map(String) : []);
    if (!provider(env)) return json({ error: 'Image generation isn’t configured yet (missing API key).' }, 503);

    const refs = await loadRefs(env, user);
    if (!refs.length) return json({ error: 'Add your photos first.' }, 409);

    // Spend guards
    const day = today();
    const userLimit = Number(env.DAILY_USER_LIMIT || 80);
    const globalLimit = Number(env.DAILY_GLOBAL_LIMIT || 600);
    const u = await env.DB.prepare('SELECT gens FROM usage WHERE day = ? AND user_id = ?').bind(day, user.id).first<any>();
    if ((u?.gens || 0) >= userLimit) return json({ error: 'That’s today’s limit. Come back tomorrow for more looks.' }, 429);
    const g = await env.DB.prepare('SELECT SUM(gens) AS n FROM usage WHERE day = ?').bind(day).first<any>();
    if ((g?.n || 0) >= globalLimit) return json({ error: 'We’ve hit today’s generation budget. Back tomorrow.' }, 429);

    const history = await env.DB.prepare(
      'SELECT look_id, created_at FROM cards WHERE user_id = ? AND (image_id IS NOT NULL OR action IS NOT NULL OR created_at > ?) ORDER BY created_at DESC LIMIT 400',
    ).bind(user.id, Date.now() - 180_000).all<any>();
    const shown = new Map<string, number>();
    for (const r of history.results) shown.set(r.look_id, (shown.get(r.look_id) || 0) + 1);
    const recentCats = history.results.slice(0, 3).flatMap((r) => LOOK_BY_ID.get(r.look_id)?.categories || []);
    const weights: Weights = JSON.parse(user.weights || '{}');
    const shopFor = profile.shop_for || 'both';

    // Pick + reserve. Parallel requests can race, so after reserving we check for a
    // twin reservation of the same look; the lower id keeps it, the other re-picks.
    let look: Look | null = null;
    let cardId = '';
    let scene = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      look = pickLook({ looks: LOOKS, weights, shopFor, filters, shown, recentCats, exclude });
      if (!look) break;
      const n = shown.get(look.id) || 0;
      scene = look.scenes[(n + Math.floor(Math.random() * look.scenes.length)) % look.scenes.length];
      cardId = rid(12);
      await env.DB.prepare('INSERT INTO cards (id, user_id, look_id, scene, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(cardId, user.id, look.id, scene, Date.now()).run();
      const first = await env.DB.prepare(
        'SELECT id FROM cards WHERE user_id = ? AND look_id = ? AND action IS NULL AND created_at > ? ORDER BY id LIMIT 1',
      ).bind(user.id, look.id, Date.now() - 180_000).first<any>();
      if (!first || first.id === cardId || (shown.get(look.id) || 0) > 0) break;
      await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(cardId).run();
      exclude.add(look.id);
      look = null;
    }
    if (!look) {
      const any = eligible({ looks: LOOKS, shopFor, filters }).length;
      return json({ error: any ? 'You’ve seen everything in this filter for now.' : 'No looks match these filters.' }, 404);
    }
    const prompt = buildPrompt(look, scene, profile, Math.floor(Math.random() * 1000));

    let gen;
    try {
      gen = await generateImage(env, prompt, refs, url.origin);
    } catch (e) {
      console.log('generation failed', look.id, String(e));
      await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(cardId).run();
      return json({ error: 'That one didn’t come out right. Trying another…', retry: true, detail: String(e).slice(0, 200) }, 502);
    }
    const imageId = rid(18);
    await env.IMAGES.put(imageId, gen.bytes, { metadata: { mime: gen.mime, user: user.id }, expirationTtl: GEN_TTL });
    const [upd] = await env.DB.batch([
      env.DB.prepare('UPDATE cards SET image_id = ?, model = ?, cost = ?, ms = ? WHERE id = ?')
        .bind(imageId, gen.model, gen.cost, gen.ms, cardId),
      env.DB.prepare('INSERT INTO usage (day, user_id, gens, cost) VALUES (?, ?, 1, ?) ON CONFLICT(day, user_id) DO UPDATE SET gens = gens + 1, cost = cost + excluded.cost')
        .bind(day, user.id, gen.cost || 0),
    ]);
    if (!upd.meta.changes) {
      // The user changed their photos/profile while this was cooking: it's stale.
      ctx.waitUntil(env.IMAGES.delete(imageId));
      return json({ error: 'stale', retry: true }, 502);
    }
    return json({ card: cardOut({ id: cardId, look_id: look.id, scene, image_id: imageId, action: null }) });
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
    if (action === 'nope' && card.image_id) {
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

  if (path === '/api/saved' && req.method === 'GET') {
    const { results } = await env.DB.prepare(
      "SELECT * FROM cards WHERE user_id = ? AND action = 'like' AND image_id IS NOT NULL ORDER BY acted_at DESC LIMIT 200",
    ).bind(user.id).all<any>();
    return json({ cards: results.map(cardOut).filter(Boolean) });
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
    const ids = [...results.map((r) => r.image_id as string), ...(JSON.parse(user.refs || '[]') as string[])];
    await Promise.all(ids.map((id) => env.IMAGES.delete(id)));
    await env.DB.batch([
      env.DB.prepare('DELETE FROM cards WHERE user_id = ?').bind(user.id),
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
} satisfies ExportedHandler<Env>;
