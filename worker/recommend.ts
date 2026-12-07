// Lightweight preference learning: every look is a bag of features (categories,
// seasons, colors, fabrics, garment types). Swipes nudge feature weights; the next
// look is sampled from scores + exploration noise, with a diversity penalty.
import type { Look } from './types';

const VOCAB = [
  'black', 'white', 'cream', 'ivory', 'navy', 'blue', 'grey', 'gray', 'charcoal', 'beige', 'tan', 'camel', 'khaki',
  'olive', 'green', 'brown', 'burgundy', 'red', 'yellow', 'mustard', 'pink', 'orange', 'pastel',
  'floral', 'stripe', 'striped', 'check', 'plaid', 'herringbone', 'print', 'graphic',
  'denim', 'leather', 'suede', 'linen', 'wool', 'cashmere', 'knit', 'cotton', 'corduroy', 'silk', 'satin', 'nylon', 'fleece',
  'suit', 'blazer', 'tuxedo', 'overcoat', 'trench', 'bomber', 'puffer', 'parka', 'jacket', 'cardigan', 'sweater', 'turtleneck',
  'hoodie', 'sweatshirt', 'oxford', 'polo', 't-shirt', 'tee', 'shirt', 'dress', 'skirt', 'jeans', 'trousers', 'chinos',
  'shorts', 'cargo', 'sneakers', 'boots', 'loafers', 'sandals', 'heels',
  'cap', 'beanie', 'hat', 'fedora', 'sunglasses', 'glasses', 'scarf', 'oversized', 'tailored', 'slim', 'relaxed', 'wide-leg',
];

export function features(look: Look): string[] {
  const f = new Set<string>();
  for (const c of look.categories) f.add(`cat:${c}`);
  if (look.style) f.add(`sty:${look.style}`);
  for (const s of look.seasons) f.add(`sea:${s}`);
  const text = look.outfit_prompt.toLowerCase();
  for (const w of VOCAB) if (new RegExp(`\\b${w}\\b`).test(text)) f.add(`w:${w === 'gray' ? 'grey' : w === 'tee' ? 't-shirt' : w}`);
  for (const it of look.items) f.add(`kind:${it.kind}`);
  return [...f];
}

export type Weights = Record<string, number>;

export function learn(w: Weights, look: Look, action: 'like' | 'nope'): Weights {
  const delta = action === 'like' ? 1 : -0.7;
  for (const f of features(look)) {
    const scale = f.startsWith('cat:') ? 1.4 : f.startsWith('sty:') ? 1.2 : f.startsWith('sea:') ? 0.6 : f.startsWith('kind:') ? 0.3 : 1;
    w[f] = Math.max(-6, Math.min(6, (w[f] || 0) + delta * scale));
  }
  w[`look:${look.id}`] = (w[`look:${look.id}`] || 0) + (action === 'like' ? 2 : -10);
  return w;
}

function gauss(): number {
  return Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
}

export interface PickOptions {
  looks: Look[];
  weights: Weights;
  shopFor: 'men' | 'women' | 'both';
  filters: string[];             // e.g. ['formal','summer']
  shown: Map<string, number>;    // look id -> times generated already
  recent: Look[];                // the last few looks queued or shown, newest first
  exclude: Set<string>;          // in-flight look ids
}

export const CATEGORY_FILTERS = ['formal', 'smart-casual', 'casual', 'streetwear', 'iconic', 'date-night', 'office', 'outdoor', 'athleisure', 'vacation'];
export const SEASON_FILTERS = ['summer', 'winter', 'spring', 'fall'];

export function eligible(o: Pick<PickOptions, 'looks' | 'shopFor' | 'filters'>): Look[] {
  const cats = o.filters.filter((f) => CATEGORY_FILTERS.includes(f));
  const seas = o.filters.filter((f) => SEASON_FILTERS.includes(f));
  return o.looks.filter((l) =>
    (o.shopFor === 'both' || l.gender === o.shopFor) &&
    (!cats.length || l.categories.some((c) => cats.includes(c))) &&
    (!seas.length || l.seasons.some((s) => seas.includes(s))));
}

// Garment/color/fabric words only: what makes two looks *look* alike.
function visual(look: Look): Set<string> {
  return new Set(features(look).filter((f) => f.startsWith('w:')));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}

const RECENCY = [1, 0.7, 0.5, 0.35, 0.25, 0.15];

export function pickLook(o: PickOptions): Look | null {
  const pool = eligible(o).filter((l) => !o.exclude.has(l.id) && (o.weights[`look:${l.id}`] || 0) > -5);
  if (!pool.length) return null;
  const totalSwipes = Object.keys(o.weights).filter((k) => k.startsWith('look:')).length;
  const explore = totalSwipes < 8 ? 1.2 : 0.7;
  const recent = o.recent.slice(0, RECENCY.length).map((l) => ({ l, v: visual(l) }));
  let best: Look | null = null;
  let bestScore = -Infinity;
  for (const l of pool) {
    const f = features(l);
    let s = 0;
    for (const k of f) s += o.weights[k] || 0;
    s = s / Math.sqrt(f.length);
    s += (o.weights[`look:${l.id}`] || 0) * 0.3;
    const seen = o.shown.get(l.id) || 0;
    s -= seen * 2.5;                                     // fresh looks first; liked ones can come back in new scenes
    // Variety: don't follow a look with its near-twin (same style, same garments/colors).
    const v = visual(l);
    recent.forEach(({ l: r, v: rv }, i) => {
      const w = RECENCY[i];
      if (l.style && l.style === r.style) s -= 1.2 * w;
      for (const c of l.categories) if (r.categories.includes(c)) s -= 0.3 * w;
      s -= 2.2 * jaccard(v, rv) * w;
    });
    s += gauss() * explore;
    if (s > bestScore) { bestScore = s; best = l; }
  }
  return best;
}
