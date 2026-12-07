import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './styles.css';
import { api, ApiError, type Card, type Me, type Profile } from './api';
import { Gate, Onboarding, ProfileFields } from './onboarding';
import { CATS, Feed, SEASONS } from './feed';
import { IsThisYou } from './preview';
import { IconArrow, IconHeart, IconStack, IconUser, IconX } from './icons';

type Stage = 'loading' | 'gate' | 'onboard' | 'preview' | 'app' | 'error';
type Tab = 'discover' | 'saved' | 'you';

function App() {
  const [stage, setStage] = useState<Stage>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [tab, setTab] = useState<Tab>('discover');
  const [filters, setFilters] = useState<string[]>([]);
  const [sheet, setSheet] = useState<{ card: Card; fromFeed: boolean; act?: (a: 'like' | 'nope') => void } | null>(null);
  const [toast, setToast] = useState('');
  const [firstRun, setFirstRun] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);

  const load = async () => {
    try {
      const m = await api.me();
      setMe(m);
      setStage(!m.refs.length ? 'onboard' : m.profile.confirmed ? 'app' : 'preview');
    } catch (e) {
      setStage(e instanceof ApiError && e.status === 401 ? 'gate' : 'error');
    }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(''), 1800); return () => clearTimeout(t); } }, [toast]);

  if (stage === 'loading') return <div class="screen" style={{ justifyContent: 'center', alignItems: 'center' }}><div class="spinner" /></div>;
  if (stage === 'error') return (
    <div class="screen" style={{ justifyContent: 'center' }}>
      <h2>Can’t reach drape.</h2><p>Check your connection and try again.</p><div style={{ height: 20 }} />
      <button class="btn btn-ghost" onClick={() => { setStage('loading'); load(); }}>Retry</button>
    </div>
  );
  if (stage === 'gate') return <Gate onOk={() => { setStage('loading'); load(); }} />;
  if (stage === 'onboard') return (
    <Onboarding initialProfile={me?.profile}
      onCancel={me?.refs.length ? () => setStage('app') : undefined}
      onDone={async () => { await load(); setFirstRun(true); setTab('discover'); setStage('app'); }} />
  );

  if (stage === 'preview') return (
    <IsThisYou yesLabel={me?.profile.confirmed ? 'Looks right' : 'Yes, that’s me'}
      onBack={me?.profile.confirmed ? () => setStage('app') : undefined}
      onYes={async () => { const first = !me?.profile.confirmed; await load(); if (first) setFirstRun(true); setStage('app'); }}
      onMorePhotos={() => setStage('onboard')} />
  );

  const toggleFilter = (k: string) => setFilters((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k]));

  return (
    <div class="shell">
      <div class="topbar">
        <div class="brand">drape</div>
        {tab === 'discover' && filters.length > 0 && <button class="link" style={{ padding: 0 }} onClick={() => setFilters([])}>Clear</button>}
      </div>
      {tab === 'discover' && (
        <div class="chips">
          <button class={`chip ${filters.length ? '' : 'on'}`} onClick={() => setFilters([])}>For you</button>
          {CATS.map(([k, l]) => <button key={k} class={`chip ${filters.includes(k) ? 'on' : ''}`} onClick={() => toggleFilter(k)}>{l}</button>)}
          <span class="chip-sep" />
          {SEASONS.map(([k, l]) => <button key={k} class={`chip ${filters.includes(k) ? 'on' : ''}`} onClick={() => toggleFilter(k)}>{l}</button>)}
        </div>
      )}
      <div class="view">
        <div style={{ display: tab === 'discover' ? 'contents' : 'none' }}>
          <Feed filters={filters} firstRun={firstRun} onClearFilters={() => setFilters([])}
            onOpen={(card, fromFeed, act) => { setFirstRun(false); setSheet({ card, fromFeed, act }); }} />
        </div>
        {tab === 'saved' && <Saved version={savedVersion} onOpen={(card) => setSheet({ card, fromFeed: false })} onDiscover={() => setTab('discover')} />}
        {tab === 'you' && me && (
          <You me={me} onChange={(p) => setMe({ ...me, profile: p })} onToast={setToast}
            onRedo={() => setStage('onboard')} onPreview={() => setStage('preview')} onGone={() => { setStage('loading'); load(); }} />
        )}
      </div>
      <nav class="tabbar">
        <button class={`tab ${tab === 'discover' ? 'on' : ''}`} onClick={() => setTab('discover')}><IconStack />Discover</button>
        <button class={`tab ${tab === 'saved' ? 'on' : ''}`} onClick={() => { setSavedVersion((v) => v + 1); setTab('saved'); }}><IconHeart size={24} />Saved</button>
        <button class={`tab ${tab === 'you' ? 'on' : ''}`} onClick={() => setTab('you')}><IconUser />You</button>
      </nav>
      {sheet && (
        <LookSheet card={sheet.card} fromFeed={sheet.fromFeed} onClose={() => setSheet(null)}
          onAct={(a) => { const act = sheet.act; setSheet(null); setTimeout(() => act?.(a), 180); }}
          onRemove={async () => { await api.unsave(sheet.card.id); setSheet(null); setSavedVersion((v) => v + 1); setToast('Removed'); }} />
      )}
      {toast && <div class="toast">{toast}</div>}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = {
  top: 'Top', bottom: 'Bottoms', outerwear: 'Outerwear', suit: 'Suit', dress: 'Dress', shoes: 'Shoes',
  hat: 'Hat', eyewear: 'Eyewear', accessory: 'Accessory', bag: 'Bag',
};

function LookSheet({ card, fromFeed, onClose, onAct, onRemove }: {
  card: Card; fromFeed: boolean; onClose: () => void; onAct: (a: 'like' | 'nope') => void; onRemove: () => void;
}) {
  return (
    <>
      <div class="sheet-bg" onClick={onClose} />
      <div class="sheet" role="dialog">
        <div class="grab" />
        {card.image && <img class="hero" src={card.image} alt={card.look.title} />}
        <h3>{card.look.title}</h3>
        {card.look.inspo && <div class="muted small" style={{ marginTop: 4 }}>{card.look.inspo}</div>}
        <div class="faint small" style={{ marginTop: 6 }}>
          {[...card.look.categories, ...card.look.seasons].map((t) => t.replace('-', ' ')).join(' · ')}
        </div>
        <div style={{ marginTop: 10 }}>
          {card.look.items.map((it) => (
            <a class="item" href={it.url} target="_blank" rel="noopener noreferrer">
              <div>
                <div class="k">{KIND_LABEL[it.kind] || it.kind}</div>
                <div class="n">{it.name}</div>
                <div class="b">{it.brand}</div>
              </div>
              <div class="p">${Math.round(it.price)}<IconArrow /></div>
            </a>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '16px 0 18px' }}>
          <span class="muted">Whole look</span><span>${card.look.total}</span>
        </div>
        {fromFeed ? (
          <div style={{ display: 'flex', gap: 10 }}>
            <button class="btn btn-ghost" onClick={() => onAct('nope')}><IconX size={20} />Pass</button>
            <button class="btn btn-primary" onClick={() => onAct('like')}><IconHeart size={20} />Save look</button>
          </div>
        ) : (
          <button class="btn btn-ghost" onClick={onRemove}>Remove from saved</button>
        )}
        <p class="faint small" style={{ textAlign: 'center', marginTop: 14 }}>AI-generated preview. Fit and color may differ slightly from the real pieces.</p>
      </div>
    </>
  );
}

function Saved({ version, onOpen, onDiscover }: { version: number; onOpen: (c: Card) => void; onDiscover: () => void }) {
  const [cards, setCards] = useState<Card[] | null>(null);
  useEffect(() => { api.saved().then((r) => setCards(r.cards)).catch(() => setCards([])); }, [version]);
  if (!cards) return <div class="empty"><div class="spinner" /></div>;
  if (!cards.length) return (
    <div class="empty">
      <div class="serif">Nothing saved yet.</div>
      <p class="muted small">Swipe right on looks you’d wear. They’ll live here.</p>
      <button class="btn btn-ghost" style={{ width: 'auto', padding: '0 22px', height: 44 }} onClick={onDiscover}>Start swiping</button>
    </div>
  );
  return (
    <div class="scroll">
      <div class="masonry">
        {cards.map((c) => (
          <button key={c.id} onClick={() => onOpen(c)}>
            <img src={c.image!} alt={c.look.title} loading="lazy" />
            <div class="cap">{c.look.title}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

function You({ me, onChange, onRedo, onPreview, onGone, onToast }: {
  me: Me; onChange: (p: Profile) => void; onRedo: () => void; onPreview: () => void; onGone: () => void; onToast: (s: string) => void;
}) {
  const [p, setP] = useState<Profile>(me.profile);
  const [pv, setPv] = useState<{ face: string | null; body: string | null } | null>(null);
  useEffect(() => { api.preview().then(setPv).catch(() => {}); }, [me.profile]);
  const dirty = JSON.stringify(p) !== JSON.stringify(me.profile);
  const save = async () => {
    const r = await api.saveProfile(p);
    onChange(r.profile);
    onToast('Updated. Redrawing you…');
  };
  return (
    <div class="scroll">
      <div class="you">
        <h2 class="serif" style={{ fontSize: 32, fontWeight: 400, margin: '4px 0 4px' }}>You</h2>
        <p class="muted small">These photos teach us what you look like.</p>
        <div class="refs-row">{me.refs.map((r) => <img src={r} alt="" />)}</div>
        <button class="row-btn" onClick={onRedo}>Change my photos <IconArrow /></button>
        <div class="you-pv" onClick={onPreview}>
          {pv?.face ? <img src={pv.face} alt="" /> : <div class="pv-shot" style={{ flex: 'none', width: 96, height: 128 }} />}
          {pv?.body ? <img src={pv.body} alt="" /> : <div class="pv-shot" style={{ flex: 'none', width: 96, height: 128 }} />}
        </div>
        <button class="row-btn" onClick={onPreview}>How we see you{me.profile.notes ? ' · with your notes' : ''} <IconArrow /></button>
        <ProfileFields profile={p} onChange={setP} />
        {dirty && <button class="btn btn-primary" onClick={save} style={{ marginBottom: 10 }}>Save changes</button>}
        <div style={{ height: 10 }} />
        <button class="row-btn" onClick={async () => { await api.resetTaste(); onToast('Taste reset'); }}>Reset what I like <span class="faint small">{me.liked} saved</span></button>
        <button class="row-btn" style={{ color: '#e8a29a' }} onClick={async () => {
          if (!confirm('Delete your photos, looks and account data?')) return;
          await api.deleteMe();
          onGone();
        }}>Delete my data</button>
        <p class="faint small" style={{ marginTop: 22 }}>{me.usage.gens} looks generated for you so far (${me.usage.cost.toFixed(2)}).</p>
        <p class="faint small" style={{ marginTop: 6 }}>drape is a private prototype. Looks are AI-generated from your photos; links go to the retailers.</p>
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
