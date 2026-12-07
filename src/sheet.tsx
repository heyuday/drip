import { useState } from 'preact/hooks';
import { api, type Card, type Tier } from './api';
import { IconArrow, IconDownload, IconHeart, IconShare, IconX } from './icons';

const KIND_LABEL: Record<string, string> = {
  top: 'Top', bottom: 'Bottoms', outerwear: 'Outerwear', suit: 'Suit', dress: 'Dress', shoes: 'Shoes',
  hat: 'Hat', eyewear: 'Eyewear', accessory: 'Accessory', bag: 'Bag',
};
const TIER_LABEL: Record<Tier, string> = { budget: 'Affordable', mid: 'Mid', premium: 'Premium' };
const OFF_REASONS = ['Weird smile', 'Stiff pose', 'Staring at camera', 'Doesn’t look like me', 'Hands or body look off', 'Looks AI / plastic', 'Clothes look wrong'];

async function imageFile(card: Card): Promise<File> {
  const blob = await (await fetch(card.image!)).blob();
  const ext = blob.type.includes('webp') ? 'webp' : blob.type.includes('png') ? 'png' : 'jpg';
  const name = `${card.look.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${ext}`;
  return new File([blob], name, { type: blob.type || 'image/jpeg' });
}

function download(file: File) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// On phones the share sheet is how you save to Photos ("Save Image"), so Save
// uses it when files can be shared and falls back to a plain download.
async function saveOrShare(card: Card, mode: 'save' | 'share'): Promise<string | null> {
  try {
    const file = await imageFile(card);
    const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
    const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent);
    if (canShare && (mode === 'share' || mobile)) {
      await navigator.share({ files: [file] });
      return null;
    }
    download(file);
    return mode === 'share' ? 'Saved. Sharing isn’t supported in this browser.' : 'Saved';
  } catch (e: any) {
    return e?.name === 'AbortError' ? null : 'Couldn’t save that one.';
  }
}

export function LookSheet({ card, fromFeed, budget, onClose, onAct, onRemove, onToast }: {
  card: Card; fromFeed: boolean; budget: Tier; onClose: () => void; onAct: (a: 'like' | 'nope') => void;
  onRemove: () => void; onToast: (s: string) => void;
}) {
  const [tier, setTier] = useState<Tier>(budget);
  const [verdict, setVerdict] = useState<'real' | 'off' | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const t = card.look.tiers[tier];

  const rate = (v: 'real' | 'off', rs: string[] = reasons) => {
    setVerdict(v);
    api.rate(card.id, v, v === 'off' ? rs : []).catch(() => {});
  };
  const toggleReason = (r: string) => {
    const next = reasons.includes(r) ? reasons.filter((x) => x !== r) : [...reasons, r];
    setReasons(next);
    rate('off', next);
  };

  return (
    <>
      <div class="sheet-bg" onClick={onClose} />
      <div class="sheet" role="dialog">
        <div class="grab" />
        {card.image && <img class="hero" src={card.image} alt={card.look.title} />}
        {card.image && (
          <div class="photo-actions">
            <button class="pill" onClick={async () => { const m = await saveOrShare(card, 'save'); if (m) onToast(m); }}><IconDownload />Save photo</button>
            <button class="pill" onClick={async () => { const m = await saveOrShare(card, 'share'); if (m) onToast(m); }}><IconShare />Share</button>
          </div>
        )}
        <h3>{card.look.title}</h3>
        {card.look.inspo && <div class="muted small" style={{ marginTop: 4 }}>{card.look.inspo}</div>}
        <div class="faint small" style={{ marginTop: 6 }}>
          {[...card.look.categories, ...card.look.seasons].map((x) => x.replace('-', ' ')).join(' · ')}
        </div>

        <div class="seg tiers" role="tablist">
          {(['budget', 'mid', 'premium'] as Tier[]).map((k) => (
            <button class={tier === k ? 'on' : ''} onClick={() => setTier(k)}>
              {TIER_LABEL[k]}<span>${card.look.tiers[k].total.toLocaleString()}</span>
            </button>
          ))}
        </div>

        <div>
          {t.items.map((it) => (
            <a class="item" href={it.url} target="_blank" rel="noopener noreferrer">
              <div>
                <div class="k">{KIND_LABEL[it.kind] || it.kind}</div>
                <div class="n">{it.name}</div>
                <div class="b">{it.brand}{it.store && it.store !== it.brand ? ` · at ${it.store}` : ''}</div>
              </div>
              <div class="p">${Math.round(it.price).toLocaleString()}<IconArrow /></div>
            </a>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '16px 0 18px' }}>
          <span class="muted">Whole look</span><span>${t.total.toLocaleString()}</span>
        </div>
        {fromFeed ? (
          <div style={{ display: 'flex', gap: 10 }}>
            <button class="btn btn-ghost" onClick={() => onAct('nope')}><IconX size={20} />Pass</button>
            <button class="btn btn-primary" onClick={() => onAct('like')}><IconHeart size={20} />Save look</button>
          </div>
        ) : (
          <button class="btn btn-ghost" onClick={onRemove}>Remove from saved</button>
        )}

        {card.image && (
          <div class="rate">
            <div class="small muted">How real does this photo look?</div>
            <div class="rate-row">
              <button class={`chip ${verdict === 'real' ? 'on' : ''}`} onClick={() => { setReasons([]); rate('real', []); }}>Looks real</button>
              <button class={`chip ${verdict === 'off' ? 'on' : ''}`} onClick={() => rate('off')}>Looks off</button>
            </div>
            {verdict === 'off' && (
              <div class="rate-row wrap">
                {OFF_REASONS.map((r) => <button class={`chip small-chip ${reasons.includes(r) ? 'on' : ''}`} onClick={() => toggleReason(r)}>{r}</button>)}
              </div>
            )}
            {verdict && <div class="faint small" style={{ marginTop: 8 }}>Thanks. This trains better photos.</div>}
          </div>
        )}
        <p class="faint small" style={{ textAlign: 'center', marginTop: 14 }}>AI-generated preview. Pieces are close matches; fit and color may differ slightly.</p>
      </div>
    </>
  );
}
