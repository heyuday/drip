import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError, type Card, type Tier } from './api';
import { IconBag, IconHeart, IconX } from './icons';

export const CATS: [string, string][] = [
  ['formal', 'Formal'], ['smart-casual', 'Smart casual'], ['casual', 'Casual'], ['streetwear', 'Streetwear'],
  ['iconic', 'Iconic'], ['date-night', 'Date night'], ['office', 'Office'], ['outdoor', 'Outdoor'],
  ['athleisure', 'Athleisure'], ['vacation', 'Vacation'],
];
export const SEASONS: [string, string][] = [['summer', 'Summer'], ['winter', 'Winter'], ['spring', 'Spring'], ['fall', 'Fall']];

function matches(c: Card, filters: string[]) {
  const cats = filters.filter((f) => CATS.some(([k]) => k === f));
  const seas = filters.filter((f) => SEASONS.some(([k]) => k === f));
  return (!cats.length || c.look.categories.some((x) => cats.includes(x)))
    && (!seas.length || c.look.seasons.some((x) => seas.includes(x)));
}

function preload(src: string): Promise<void> {
  return new Promise((res) => {
    const i = new Image();
    i.onload = () => { (i.decode ? i.decode() : Promise.resolve()).catch(() => {}).then(() => res()); };
    i.onerror = () => res();
    i.src = src;
  });
}

const WAIT_LINES = ['Pulling your next look', 'Steaming the shirt', 'Finding the right light', 'Checking the fit'];

// Looks are made in the background on the server (a starter pack per filter, topped
// up as you swipe). The deck just asks for whatever is ready and polls while it's thin.
export function Feed({ filters, onOpen, onClearFilters, firstRun, budget }: {
  filters: string[];
  budget: Tier;
  onOpen: (c: Card, fromFeed: boolean, act?: (a: 'like' | 'nope') => void) => void;
  onClearFilters: () => void;
  firstRun: boolean;
}) {
  const [cards, setCards] = useState<Card[]>([]);
  const [pending, setPending] = useState(0);
  const [stop, setStop] = useState<string | null>(null);
  const [line, setLine] = useState(0);
  const st = useRef({ cards: [] as Card[], loading: new Set<string>(), epoch: 0, busy: false, again: false, swipes: [] as number[] });
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const refresh = useCallback(async () => {
    const s = st.current;
    if (s.busy) { s.again = true; return; }
    s.busy = true;
    const epoch = s.epoch;
    try {
      const have = [...s.cards.map((c) => c.id), ...s.loading];
      // Swipe pace (median gap between the last few swipes) lets the server keep
      // enough looks cooking that a fast swiper never catches up with it.
      const t = s.swipes.slice(-6);
      const gaps = t.slice(1).map((x, i) => (x - t[i]) / 1000).sort((a, b) => a - b);
      const pace = gaps.length >= 2 ? gaps[Math.floor(gaps.length / 2)] : undefined;
      const r = await api.feed(filtersRef.current, have, pace);
      if (epoch !== s.epoch) return;
      setPending(r.pending);
      setStop(r.cards.length || s.cards.length ? null : r.error || null);
      for (const c of r.cards) {
        if (s.loading.has(c.id) || s.cards.some((x) => x.id === c.id)) continue;
        s.loading.add(c.id);
        (c.image ? preload(c.image) : Promise.resolve()).then(() => {
          s.loading.delete(c.id);
          if (epoch !== s.epoch || s.cards.some((x) => x.id === c.id)) return;
          s.cards.push(c);
          setCards([...s.cards]);
        });
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) location.reload();
    } finally {
      s.busy = false;
      if (s.again) { s.again = false; refresh(); }
    }
  }, []);

  useEffect(() => {
    const s = st.current;
    s.epoch++;
    s.loading.clear();
    s.busy = false;
    s.cards = s.cards.filter((c) => matches(c, filters));
    setCards([...s.cards]);
    setStop(null);
    refresh();
  }, [filters.join(',')]);

  // poll while the deck is thin
  useEffect(() => {
    if (cards.length >= 3 || stop) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [cards.length >= 3, !!stop]);

  useEffect(() => {
    if (cards.length) return;
    const t = setInterval(() => setLine((l) => (l + 1) % WAIT_LINES.length), 2600);
    return () => clearInterval(t);
  }, [cards.length]);

  const decide = (card: Card, action: 'like' | 'nope') => {
    const s = st.current;
    s.cards = s.cards.filter((c) => c.id !== card.id);
    setCards([...s.cards]);
    s.swipes.push(Date.now());
    if (s.swipes.length > 10) s.swipes.shift();
    if (navigator.vibrate) navigator.vibrate(action === 'like' ? 12 : 6);
    api.swipe(card.id, action).catch(() => {}).finally(refresh);
  };

  const top = cards[0];
  const under = cards[1];
  const everShown = useRef(false);
  if (top) everShown.current = true;
  const firstWait = firstRun && !everShown.current;
  const deckRef = useRef<{ fling: (dir: 1 | -1) => void } | null>(null);

  return (
    <div class="deck">
      <div class="stack">
        {under && <CardView key={under.id} card={under} under />}
        {top && (
          <CardView key={top.id} card={top} handle={deckRef} budget={budget}
            onDecide={(a) => decide(top, a)}
            onTap={() => onOpen(top, true, (a) => deckRef.current?.fling(a === 'like' ? 1 : -1))} />
        )}
        {!top && !stop && (
          <div class="placeholder">
            <div class="serif">{firstWait ? 'Dressing you for the first time' : WAIT_LINES[line]}…</div>
            <div class="small muted">{firstWait
              ? 'Your first looks take about 30 seconds. After that they’re made ahead of you, for every filter.'
              : pending ? 'Almost ready.' : 'About 30 seconds.'}</div>
            <div class="bar"><i style={{ width: '100%', animation: 'grow 30s cubic-bezier(.1,.6,.3,1) both' }} /></div>
          </div>
        )}
        {!top && stop && (
          <div class="empty">
            <div class="serif">{stop}</div>
            {filters.length > 0 && <button class="btn btn-ghost" style={{ width: 'auto', padding: '0 22px', height: 44 }} onClick={onClearFilters}>Clear filters</button>}
            {!filters.length && <button class="btn btn-ghost" style={{ width: 'auto', padding: '0 22px', height: 44 }} onClick={() => { setStop(null); refresh(); }}>Try again</button>}
          </div>
        )}
      </div>
      <div class="actions">
        <button class="act" aria-label="Not for me" disabled={!top} onClick={() => deckRef.current?.fling(-1)}><IconX /></button>
        <button class="act like" aria-label="Love it" disabled={!top} onClick={() => deckRef.current?.fling(1)}><IconHeart /></button>
        <button class="act small" aria-label="Shop this look" disabled={!top} onClick={() => top && onOpen(top, true, (a) => deckRef.current?.fling(a === 'like' ? 1 : -1))}><IconBag /></button>
      </div>
    </div>
  );
}

function CardView({ card, under, onDecide, onTap, handle, budget = 'mid' }: {
  card: Card;
  budget?: Tier;
  under?: boolean;
  onDecide?: (a: 'like' | 'nope') => void;
  onTap?: () => void;
  handle?: { current: { fling: (dir: 1 | -1) => void } | null };
}) {
  const el = useRef<HTMLDivElement>(null);
  const likeEl = useRef<HTMLDivElement>(null);
  const nopeEl = useRef<HTMLDivElement>(null);
  const g = useRef({ x: 0, y: 0, sx: 0, sy: 0, t: 0, down: false, done: false, id: -1 });

  const paint = (x: number, y: number, anim = false) => {
    const n = el.current!;
    n.style.transition = anim ? 'transform .32s cubic-bezier(.2,.8,.2,1)' : 'none';
    n.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${x / 18}deg)`;
    const p = Math.min(1, Math.abs(x) / 110);
    if (likeEl.current) likeEl.current.style.opacity = x > 0 ? String(p) : '0';
    if (nopeEl.current) nopeEl.current.style.opacity = x < 0 ? String(p) : '0';
  };

  const fling = (dir: 1 | -1) => {
    if (g.current.done) return;
    g.current.done = true;
    const n = el.current!;
    n.style.transition = 'transform .38s cubic-bezier(.3,.6,.4,1)';
    const w = window.innerWidth * 1.4;
    n.style.transform = `translate3d(${dir * w}px, ${g.current.y - 40}px, 0) rotate(${dir * 24}deg)`;
    if (likeEl.current) likeEl.current.style.opacity = dir > 0 ? '1' : '0';
    if (nopeEl.current) nopeEl.current.style.opacity = dir < 0 ? '1' : '0';
    setTimeout(() => onDecide?.(dir > 0 ? 'like' : 'nope'), 300);
  };

  useEffect(() => { if (handle && !under) handle.current = { fling }; });

  if (under) {
    return (
      <div class="card under">
        {card.image && <img class="photo" src={card.image} alt="" />}
      </div>
    );
  }

  const down = (e: PointerEvent) => {
    if (g.current.done) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    g.current = { ...g.current, sx: e.clientX, sy: e.clientY, x: 0, y: 0, t: performance.now(), down: true, id: e.pointerId };
  };
  const move = (e: PointerEvent) => {
    const s = g.current;
    if (!s.down || s.done) return;
    s.x = e.clientX - s.sx;
    s.y = (e.clientY - s.sy) * 0.35;
    paint(s.x, s.y);
  };
  const up = () => {
    const s = g.current;
    if (!s.down || s.done) return;
    s.down = false;
    const dt = performance.now() - s.t;
    const v = Math.abs(s.x) / Math.max(dt, 1);
    if (Math.abs(s.x) > 110 || (Math.abs(s.x) > 40 && v > 0.6)) { fling(s.x > 0 ? 1 : -1); return; }
    if (Math.abs(s.x) < 6 && Math.abs(s.y) < 6 && dt < 350) onTap?.();
    paint(0, 0, true);
  };

  return (
    <div class="card" ref={el} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {card.image && <img class="photo" src={card.image} alt={card.look.title} draggable={false} />}
      <div class="stamp like" ref={likeEl}>LOVE</div>
      <div class="stamp nope" ref={nopeEl}>PASS</div>
      <div class="meta">
        <div>
          <div class="title">{card.look.title}</div>
          <div class="inspo">{card.look.inspo || `${card.look.tiers[budget].items.length} piece${card.look.tiers[budget].items.length === 1 ? '' : 's'} · $${card.look.tiers[budget].total}`}</div>
        </div>
        <button class="shop" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onTap?.(); }}>Shop</button>
      </div>
    </div>
  );
}
