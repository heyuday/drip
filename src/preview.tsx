import { useEffect, useRef, useState } from 'preact/hooks';
import { api, type Preview } from './api';
import { IconBack } from './icons';

// Quick corrections people can tap instead of typing. They append to the note.
const HINTS = [
  'Skin should be darker', 'Skin should be lighter', 'I look older', 'I look younger',
  'Face is too thin', 'Face is too full', 'Fuller beard', 'Clean-shaven', 'Hair is different',
  'I’m taller', 'I’m shorter', 'Slimmer build', 'Broader build',
];

export function IsThisYou({ onYes, onMorePhotos, onBack, yesLabel = 'Yes, that’s me' }: {
  onYes: () => void | Promise<void>;
  onMorePhotos: () => void;
  onBack?: () => void;
  yesLabel?: string;
}) {
  const [pv, setPv] = useState<Preview | null>(null);
  const [fixing, setFixing] = useState(false);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [since, setSince] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [big, setBig] = useState<string | null>(null);
  const seeded = useRef(false);

  const readyRef = useRef(false);
  useEffect(() => {
    let live = true;
    readyRef.current = false;
    const tick = async () => {
      setNow(Date.now());
      if (readyRef.current) return;
      try {
        const p = await api.preview();
        if (!live) return;
        readyRef.current = !!(p.face && p.body);
        setPv(p);
        if (!seeded.current) { seeded.current = true; setNotes(p.notes || ''); }
      } catch { /* keep polling */ }
    };
    tick();
    const t = setInterval(tick, 2500);
    return () => { live = false; clearInterval(t); };
  }, [since]);

  const ready = !!(pv?.face && pv?.body);
  const slow = !ready && now - since > 100_000;

  const [err, setErr] = useState('');
  const redo = async () => {
    setBusy(true);
    setErr('');
    try {
      await api.feedback(notes);
      setPv((p) => (p ? { ...p, face: null, body: null } : p));
      setFixing(false);
      setSince(Date.now());
    } catch (e: any) { setErr(e.message || 'Couldn’t redo that. Try again.'); } finally { setBusy(false); }
  };
  const yes = async () => {
    setBusy(true);
    try { await api.confirm(); await onYes(); } finally { setBusy(false); }
  };
  const addHint = (h: string) => setNotes((n) => (n.trim() ? `${n.trim().replace(/[.,;]$/, '')}. ${h}` : h));

  const shot = (src: string | null | undefined, label: string) => (
    <div class="pv-shot" onClick={() => src && setBig(src)}>
      {src ? <img src={src} alt={label} style={{ animation: 'fade .5s ease both' }} /> : (
        <div class="pv-wait"><span>{label}</span></div>
      )}
    </div>
  );

  return (
    <div class="screen">
      {onBack && <button onClick={onBack} style={{ alignSelf: 'flex-start', marginLeft: -6 }}><IconBack /></button>}
      <h2>{ready ? 'Is this you?' : 'Drawing you…'}</h2>
      <p class="small">
        {ready
          ? 'This is who we’ll dress. Check the face, skin tone, hair and build.'
          : 'A plain portrait and a full-length shot, so you can check we got you right. About 30 seconds.'}
      </p>
      <div class="pv-row">
        {shot(pv?.face, 'Portrait')}
        {shot(pv?.body, 'Full length')}
      </div>

      {!fixing && (
        <>
          <div class="grow" />
          {slow && <p class="small faint" style={{ textAlign: 'center', marginBottom: 12 }}>Taking longer than usual.</p>}
          <button class="btn btn-primary" disabled={busy || (!ready && !slow)} onClick={yes}>
            {busy ? 'One sec…' : ready ? yesLabel : slow ? 'Skip for now' : 'Almost there…'}
          </button>
          <div style={{ height: 10 }} />
          <button class="btn btn-ghost" disabled={busy || !ready} onClick={() => setFixing(true)}>Not quite</button>
        </>
      )}

      {fixing && (
        <div class="pv-fix">
          <label class="small muted">What’s off? Be specific, we’ll use it in every photo.</label>
          <textarea class="textarea" rows={3} maxLength={400} value={notes} autoFocus
            placeholder="e.g. My skin is a shade darker, my jaw is wider, and I have a short boxed beard"
            onInput={(e) => setNotes((e.target as HTMLTextAreaElement).value)} />
          <div class="pv-hints">
            {HINTS.map((h) => <button class="chip" onClick={() => addHint(h)}>{h}</button>)}
          </div>
          {err && <p class="small" style={{ color: '#e8a29a' }}>{err}</p>}
          <button class="btn btn-primary" disabled={busy || !notes.trim()} onClick={redo}>
            {busy ? 'Redrawing…' : 'Redo with these notes'}
          </button>
          <div style={{ height: 10 }} />
          <button class="btn btn-ghost" disabled={busy} onClick={onMorePhotos}>Use different or more photos</button>
          <button class="link" style={{ marginTop: 12, alignSelf: 'center' }} onClick={() => setFixing(false)}>Cancel</button>
        </div>
      )}

      {big && (
        <div class="pv-big" onClick={() => setBig(null)}><img src={big} alt="" /></div>
      )}
    </div>
  );
}
