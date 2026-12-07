// Background generation. Requests never wait on the image model: they reserve
// cards (a row with no image yet) and push a job to the queue. The queue consumer
// renders, resizes and stores the image. The app polls /api/feed for ready cards.
import looksData from '../catalog/looks.json';
import type { Env, GenJob, Look, Profile } from './types';
import { rid, today } from './util';
import { buildPrompt, buildPreviewPrompt, generateImage, type RefImage } from './gen';
import { pickLook, CATEGORY_FILTERS, SEASON_FILTERS, eligible, type Weights } from './recommend';

export const LOOKS = looksData as Look[];
export const LOOK_BY_ID = new Map(LOOKS.map((l) => [l.id, l]));
export const MAX_REFS = 6;
export const GEN_TTL = 14 * 24 * 3600;
export const PENDING_MS = 10 * 60_000;   // a reservation older than this is considered dead
export const PREVIEW = { face: '_face', body: '_body' } as const;

export interface UserRow { id: string; profile: string; weights: string; refs: string }

export function matches(look: Look, filters: string[]): boolean {
  const cats = filters.filter((f) => CATEGORY_FILTERS.includes(f));
  const seas = filters.filter((f) => SEASON_FILTERS.includes(f));
  return (!cats.length || look.categories.some((c) => cats.includes(c)))
    && (!seas.length || look.seasons.some((s) => seas.includes(s)));
}

export async function loadRefs(env: Env, user: { refs: string }): Promise<RefImage[]> {
  const ids: string[] = JSON.parse(user.refs || '[]');
  const out: RefImage[] = [];
  for (const id of ids.slice(0, MAX_REFS)) {
    const r = await env.IMAGES.getWithMetadata<{ mime: string }>(id, 'arrayBuffer');
    if (r.value) out.push({ id, mime: r.metadata?.mime || 'image/jpeg', bytes: r.value });
  }
  return out;
}

// Everything not yet swiped (ready, cooking, and the preview) was made from the old
// photos/profile: throw it away. In-flight jobs notice their row is gone and discard.
export async function dropUnseen(env: Env, userId: string) {
  const { results } = await env.DB.prepare('SELECT image_id FROM cards WHERE user_id = ? AND action IS NULL').bind(userId).all<any>();
  await Promise.all(results.filter((r) => r.image_id).map((r) => env.IMAGES.delete(r.image_id)));
  await env.DB.prepare('DELETE FROM cards WHERE user_id = ? AND action IS NULL').bind(userId).run();
}

export async function budgetLeft(env: Env, userId: string): Promise<number> {
  const day = today();
  const userLimit = Number(env.DAILY_USER_LIMIT || 80);
  const globalLimit = Number(env.DAILY_GLOBAL_LIMIT || 600);
  const since = Date.now() - PENDING_MS;
  const u = await env.DB.prepare('SELECT gens FROM usage WHERE day = ? AND user_id = ?').bind(day, userId).first<any>();
  const g = await env.DB.prepare('SELECT SUM(gens) AS n FROM usage WHERE day = ?').bind(day).first<any>();
  const p = await env.DB.prepare('SELECT COUNT(*) AS n FROM cards WHERE user_id = ? AND image_id IS NULL AND action IS NULL AND created_at > ?').bind(userId, since).first<any>();
  return Math.max(0, Math.min(userLimit - (u?.gens || 0), globalLimit - (g?.n || 0)) - (p?.n || 0));
}

async function enqueue(env: Env, userId: string, rows: { look: string; scene: string }[]): Promise<string[]> {
  if (!rows.length) return [];
  const now = Date.now();
  const ids = rows.map(() => rid(12));
  await env.DB.batch(rows.map((r, i) =>
    env.DB.prepare('INSERT INTO cards (id, user_id, look_id, scene, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(ids[i], userId, r.look, r.scene, now + i)));
  await env.GEN_QUEUE.sendBatch(ids.map((card) => ({ body: { card } satisfies GenJob })));
  return ids;
}

export async function enqueuePreview(env: Env, userId: string) {
  const { results } = await env.DB.prepare(
    "SELECT id, image_id FROM cards WHERE user_id = ? AND look_id IN ('_face', '_body')",
  ).bind(userId).all<any>();
  await Promise.all(results.filter((r) => r.image_id).map((r) => env.IMAGES.delete(r.image_id)));
  await env.DB.prepare("DELETE FROM cards WHERE user_id = ? AND look_id IN ('_face', '_body')").bind(userId).run();
  await enqueue(env, userId, [{ look: PREVIEW.face, scene: '' }, { look: PREVIEW.body, scene: '' }]);
}

export interface Target { filters: string[]; want: number }

// Make sure each target filter has at least `want` cards ready or cooking.
// Used for the starter pack (2 per filter chip) and for topping up while swiping.
export async function fill(env: Env, user: UserRow, targets: Target[]): Promise<{ queued: number; exhausted: boolean[] }> {
  const profile: Profile = JSON.parse(user.profile || '{}');
  const weights: Weights = JSON.parse(user.weights || '{}');
  const shopFor = profile.shop_for || 'both';
  let budget = await budgetLeft(env, user.id);
  const since = Date.now() - PENDING_MS;
  const { results } = await env.DB.prepare(
    'SELECT look_id, image_id, action, created_at FROM cards WHERE user_id = ? ORDER BY created_at DESC LIMIT 500',
  ).bind(user.id).all<any>();
  const shown = new Map<string, number>();
  const open: Look[] = [];                       // unseen + (ready or still cooking)
  for (const r of results) {
    if (r.look_id.startsWith('_')) continue;
    const alive = r.image_id || r.action || r.created_at > since;
    if (!alive) continue;
    shown.set(r.look_id, (shown.get(r.look_id) || 0) + 1);
    const look = LOOK_BY_ID.get(r.look_id);
    if (look && !r.action) open.push(look);
  }
  const recent: Look[] = results.filter((r) => !r.look_id.startsWith('_')).slice(0, 6)
    .map((r) => LOOK_BY_ID.get(r.look_id)).filter((l): l is Look => !!l);
  const rows: { look: string; scene: string }[] = [];
  const exhausted: boolean[] = [];
  for (const t of targets) {
    let have = open.filter((l) => matches(l, t.filters)).length;
    let dead = false;
    while (have < t.want && budget > 0) {
      const exclude = new Set(open.map((l) => l.id));
      const look = pickLook({ looks: LOOKS, weights, shopFor, filters: t.filters, shown, recent, exclude });
      if (!look) { dead = true; break; }
      const n = shown.get(look.id) || 0;
      rows.push({ look: look.id, scene: look.scenes[(n + Math.floor(Math.random() * look.scenes.length)) % look.scenes.length] });
      shown.set(look.id, n + 1);
      open.push(look);
      recent.unshift(look);
      have++;
      budget--;
    }
    exhausted.push(dead && have === 0);
  }
  await enqueue(env, user.id, rows);
  return { queued: rows.length, exhausted };
}

export function starterTargets(profile: Profile): Target[] {
  const shopFor = profile.shop_for || 'both';
  const chips = [...CATEGORY_FILTERS, ...SEASON_FILTERS]
    .filter((c) => eligible({ looks: LOOKS, shopFor, filters: [c] }).length > 0);
  return [{ filters: [], want: 4 }, ...chips.map((c) => ({ filters: [c], want: 2 }))];
}

async function shrink(env: Env, bytes: ArrayBuffer, mime: string): Promise<{ bytes: ArrayBuffer; mime: string }> {
  if (!env.IMG) return { bytes, mime };
  try {
    const out = await env.IMG.input(new Blob([bytes]).stream())
      .transform({ width: 1080 })
      .output({ format: 'image/webp', quality: 82 });
    const b = await out.response().arrayBuffer();
    if (b.byteLength > 2000) return { bytes: b, mime: 'image/webp' };
  } catch (e) {
    console.log('resize failed, storing original', String(e));
  }
  return { bytes, mime };
}

// Queue consumer: render one reserved card.
export async function processJob(env: Env, job: GenJob): Promise<'done' | 'skip'> {
  const card = await env.DB.prepare('SELECT * FROM cards WHERE id = ?').bind(job.card).first<any>();
  if (!card || card.image_id || card.action) return 'skip';      // dropped or already done
  const user = await env.DB.prepare('SELECT id, profile, weights, refs FROM users WHERE id = ?').bind(card.user_id).first<UserRow>();
  if (!user) return 'skip';
  const profile: Profile = JSON.parse(user.profile || '{}');
  const refs = await loadRefs(env, user);
  if (!refs.length) return 'skip';

  let prompt: string;
  if (card.look_id === PREVIEW.face) prompt = buildPreviewPrompt('face', profile);
  else if (card.look_id === PREVIEW.body) prompt = buildPreviewPrompt('body', profile);
  else {
    const look = LOOK_BY_ID.get(card.look_id);
    if (!look) return 'skip';
    prompt = buildPrompt(look, card.scene, profile, Math.floor(Math.random() * 1000));
  }
  const gen = await generateImage(env, prompt, refs, env.PUBLIC_ORIGIN || '');
  const small = await shrink(env, gen.bytes, gen.mime);
  const imageId = rid(18);
  await env.IMAGES.put(imageId, small.bytes, { metadata: { mime: small.mime, user: user.id }, expirationTtl: GEN_TTL });
  const [upd] = await env.DB.batch([
    env.DB.prepare('UPDATE cards SET image_id = ?, model = ?, cost = ?, ms = ?, prompt = ? WHERE id = ? AND image_id IS NULL')
      .bind(imageId, gen.model, gen.cost, gen.ms, prompt, card.id),
    env.DB.prepare('INSERT INTO usage (day, user_id, gens, cost) VALUES (?, ?, 1, ?) ON CONFLICT(day, user_id) DO UPDATE SET gens = gens + 1, cost = cost + excluded.cost')
      .bind(today(), user.id, gen.cost || 0),
  ]);
  if (!upd.meta.changes) await env.IMAGES.delete(imageId);     // went stale while cooking
  return 'done';
}
