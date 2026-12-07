import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api, ApiError, type Card } from './api';
import { IconBag, IconHeart, IconX } from './icons';

export const CATS: [string, string][] = [
  ['formal', 'Formal'], ['smart-casual', 'Smart casual'], ['casual', 'Casual'], ['streetwear', 'Streetwear'],
  ['iconic', 'Iconic'], ['date-night', 'Date night'], ['office', 'Office'], ['outdoor', 'Outdoor'],
  ['athleisure', 'Athleisure'], ['vacation', 'Vacation'],
];
export const SEASONS: [string, string][] = [['summer', 'Summer'], ['winter', 'Winter'], ['spring', 'Spring'], ['fall', 'Fall']];

const TARGET = 3;     // cards ready or cooking ahead of the user
const PARALLEL = 2;   // concurrent generations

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

// Generations started during onboarding (while the user reviews their profile),
// so the first card is ready the moment the feed opens.
export const prewarm: Promise<{ card: Card }>[] = [];

const WAIT_LINES = ['Pulling your next look', 'Steaming the shirt', 'Finding the right light', 'Checking the fit'];

export function Feed({ filters, onOpen, onClearFilters, firstRun }: {
  filters: string[];
  onOpen: (c: Card, fromFeed: boolean, act?: (a: 'like' | 'nope') => void) => void;
  onClearFilters: () => void;
  firstRun: boolean;
}) {
  const [cards, setCards] = useState<Card[]>([]);
  const [pending, setPending] = useState(0);
  const [stop, setStop] = useState<string | null>(null);
  const [line, setLine] = useState(0);
  const st = useRef({ cards: [] as Card[], pending: 0, epoch: 0, stopped: false, fails: 0, restored: false });
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const sync = () => { setCards([...st.current.cards]); setPending(st.current.pending); };

  const fill = useCallback(() => {
    const s = st.current;
    while (!s.stopped && s.pending < PARALLEL && s.cards.length + s.pending < TARGET) {
      s.pending++;
      const epoch = s.epoch;
      const exclude = s.cards.map((c) => c.look.id);
      api.next(filtersRef.current, exclude)
        .then(async ({ card }) => {
          if (card.image) await preload(card.image);
          if (epoch !== s.epoch) return;
          s.fails = 0;
          s.cards.push(card);
        })
        .catch((e: ApiError) => {
          if (epoch !== s.epoch) return;
          if (e.status === 502 && s.fails < 3) { s.fails++; return; }
          if (e.status === 401) { location.reload(); return; }
          s.stopped = true;
          setStop(e.message || 'Something went wrong.');
        })
        .finally(() => {
          if (epoch === s.epoch) { s.pending--; sync(); fill(); }
        });
    }
    sync();
  }, []);

  // restore unseen cards once, then keep the buffer full
  useEffect(() => {
    const s = st.current;
    s.epoch++;
    s.stopped = false;
    s.pending = 0;
    s.fails = 0;
    setStop(null);
    s.cards = s.cards.filter((c) => matches(c, filters));
    if (!s.restored && prewarm.length) {
      s.restored = true;
      const epoch = s.epoch;
      const jobs = prewarm.splice(0);
      s.pending += jobs.length;
      for (const j of jobs) {
        j.then(async ({ card }) => {
          if (card.image) await preload(card.image);
          if (epoch === s.epoch && matches(card, filtersRef.current)) s.cards.push(card);
        }).catch(() => {}).finally(() => { if (epoch === s.epoch) { s.pending--; sync(); fill(); } });
      }
      fill();
    } else if (!s.restored) {
      s.restored = true;
      const epoch = s.epoch;
      api.queue().then(async ({ cards }) => {
        const fresh = cards.filter((c) => matches(c, filtersRef.current) && !s.cards.some((x) => x.id === c.id));
        await Promise.all(fresh.slice(0, 3).map((c) => c.image && preload(c.image)));
        if (epoch === s.epoch) s.cards.unshift(...fresh);
        fill();
      }).catch(() => fill());
    } else {
      fill();
    }
    sync();
  }, [filters.join(',')]);

  useEffect(() => {
    if (cards.length) return;
    const t = setInterval(() => setLine((l) => (l + 1) % WAIT_LINES.length), 2600);
    return () => clearInterval(t);
  }, [cards.length]);

  const decide = (card: Card, action: 'like' | 'nope') => {
    const s = st.current;
    s.cards = s.cards.filter((c) => c.id !== card.id);
    sync();
    api.swipe(card.id, action).catch(() => {});
    if (navigator.vibrate) navigator.vibrate(action === 'like' ? 12 : 6);
    fill();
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
          <CardView key={top.id} card={top} handle={deckRef}
            onDecide={(a) => decide(top, a)}
            onTap={() => onOpen(top, true, (a) => deckRef.current?.fling(a === 'like' ? 1 : -1))} />
        )}
        {!top && !stop && (
          <div class="placeholder">
            <div class="serif">{firstWait ? 'Dressing you for the first time' : WAIT_LINES[line]}…</div>
            <div class="small muted">{firstWait ? 'Your first look takes about 15 seconds. The rest are ready ahead of you.' : 'About 10 seconds.'}</div>
            <div class="bar"><i style={{ width: '100%', animation: 'grow 14s cubic-bezier(.1,.6,.3,1) both' }} /></div>
          </div>
        )}
        {!top && stop && (
          <div class="empty">
            <div class="serif">{stop}</div>
            {filters.length > 0 && <button class="btn btn-ghost" style={{ width: 'auto', padding: '0 22px', height: 44 }} onClick={onClearFilters}>Clear filters</button>}
            {!filters.length && <button class="btn btn-ghost" style={{ width: 'auto', padding: '0 22px', height: 44 }} onClick={() => { st.current.stopped = false; setStop(null); fill(); }}>Try again</button>}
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

function CardView({ card, under, onDecide, onTap, handle }: {
  card: Card;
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
          <div class="inspo">{card.look.inspo || `${card.look.items.length} piece${card.look.items.length === 1 ? '' : 's'} · $${card.look.total}`}</div>
        </div>
        <button class="shop" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onTap?.(); }}>Shop</button>
      </div>
    </div>
  );
}
