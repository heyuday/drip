import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, type Profile } from './api';
import { IsThisYou } from './preview';
import { IconBack, IconLock } from './icons';
import type { Cluster, Face, Photo } from './faces';

type Step = 'welcome' | 'scan' | 'who' | 'pick' | 'upload' | 'about' | 'preview';
const MAX_PICK = 6;
const MAX_SCAN = 300;

export function Gate({ onOk }: { onOk: () => void }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try { await api.auth(code); onOk(); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <form class="screen" onSubmit={submit}>
      <div class="brand">drape</div>
      <div class="grow" />
      <h1>Private preview.</h1>
      <p>Enter your invite code to continue.</p>
      <div style={{ height: 24 }} />
      <input class="input" autoFocus autoCapitalize="none" autoCorrect="off" spellcheck={false}
        placeholder="Invite code" value={code} onInput={(e) => setCode((e.target as HTMLInputElement).value)} />
      <div class="err">{err}</div>
      <div style={{ height: 12 }} />
      <button class="btn btn-primary" disabled={!code || busy}>{busy ? 'Checking…' : 'Continue'}</button>
    </form>
  );
}

const HERO = ['/hero/1.jpg', '/hero/2.jpg', '/hero/3.jpg', '/hero/4.jpg', '/hero/5.jpg', '/hero/6.jpg'];

export function Onboarding({ initialProfile, onDone, onCancel }: {
  initialProfile?: Profile;
  onDone: (p: Profile) => void;
  onCancel?: () => void;
}) {
  const [step, setStep] = useState<Step>('welcome');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [faces, setFaces] = useState<Face[]>([]);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [cluster, setCluster] = useState<Cluster | null>(null);   // null + 'pick' = manual pick from everything
  const [picked, setPicked] = useState<number[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [profile, setProfile] = useState<Profile>(initialProfile || {});
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const facesMod = useRef<typeof import('./faces') | null>(null);

  // Start fetching the face models while the user reads the welcome screen.
  useEffect(() => {
    import('./faces').then((m) => { facesMod.current = m; m.loadHuman().catch(() => {}); });
  }, []);

  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(''), 1800); return () => clearTimeout(t); } }, [toast]);

  const onFiles = async (list: FileList | null) => {
    if (!list || !list.length) return;
    const files = [...list].filter((f) => f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp)$/i.test(f.name)).slice(0, MAX_SCAN);
    if (!files.length) return;
    setStep('scan');
    setPhotos([]);
    setProgress({ done: 0, total: files.length });
    const m = facesMod.current || (await import('./faces'));
    const seen: Photo[] = [];
    const res = await m.scanPhotos(files, (done, total, p) => {
      if (p) seen.push(p);
      setProgress({ done, total });
      setPhotos([...seen]);
    });
    setPhotos(res.photos);
    setFaces(res.faces);
    const cs = m.clusterFaces(res.faces, res.photos);
    setClusters(cs);
    if (!res.photos.length) { setStep('welcome'); setErr('We couldn’t read those photos. Try again?'); return; }
    if (!cs.length) { choose(null, res.photos); return; }
    setStep('who');
  };

  const choose = (c: Cluster | null, ph = photos) => {
    setCluster(c);
    setShowAll(false);
    if (c && facesMod.current) setPicked(facesMod.current.suggestPhotos(c, MAX_PICK));
    else setPicked(ph.slice(0, Math.min(3, ph.length)).map((p) => p.idx));
    setStep('pick');
  };

  const candidates = useMemo(() => (cluster ? cluster.photos : photos.map((p) => p.idx)), [cluster, photos]);
  const faceFor = (photoIdx: number) => cluster?.faces.find((f) => f.photo === photoIdx);

  const toggle = (i: number) => {
    setPicked((p) => {
      if (p.includes(i)) return p.filter((x) => x !== i);
      if (p.length >= MAX_PICK) { setToast(`Up to ${MAX_PICK} photos`); return p; }
      return [...p, i];
    });
  };

  const upload = async () => {
    setStep('upload');
    setErr('');
    try {
      const m = facesMod.current || (await import('./faces'));
      // Order: clearest face first, then full-length shots. The model leans on the first.
      const ordered = [...picked].sort((a, b) => {
        const fa = faceFor(a), fb = faceFor(b);
        return (fb ? fb.box[3] * fb.frontal : 0) - (fa ? fa.box[3] * fa.frontal : 0);
      });
      const blobs = [];
      for (const i of ordered) blobs.push(await m.prepareUpload(photos[i], faceFor(i)));
      const res = await api.uploadRefs(blobs);
      setProfile(res.profile);
      // The server has already started drawing the preview and the first looks.
      setStep('about');
    } catch (e: any) {
      setErr(e.message || 'Upload failed');
      setStep('pick');
    }
  };

  const input = (
    <input ref={fileRef} type="file" accept="image/*" multiple hidden
      onChange={(e) => { onFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ''; }} />
  );

  if (step === 'welcome') {
    return (
      <div class="screen">
        {input}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div class="brand">drape</div>
          {onCancel && <button class="link" onClick={onCancel}>Cancel</button>}
        </div>
        <div class="hero-mosaic">{HERO.map((s) => <div><img src={s} alt="" loading="eager" /></div>)}</div>
        <h1>See yourself in it.</h1>
        <p>Real outfits, on you. Swipe through looks you’d actually wear, and buy the ones you love.</p>
        <div class="grow" />
        <div class="lock"><IconLock /><span>Your photos are scanned on this phone to find you. Only the few you confirm are uploaded, and you can delete them any time.</span></div>
        <button class="btn btn-primary" onClick={() => fileRef.current?.click()}>Allow access to photos</button>
        <div class="err" style={{ textAlign: 'center' }}>{err}</div>
        <p class="small faint" style={{ textAlign: 'center' }}>Select lots: 30 or more helps us find you.</p>
      </div>
    );
  }

  if (step === 'scan') {
    const pct = progress.total ? (progress.done / progress.total) * 100 : 0;
    return (
      <div class="screen">
        <div class="grow" style={{ maxHeight: '18vh' }} />
        <h2>Finding you…</h2>
        <p>{progress.done ? `Looked through ${progress.done} of ${progress.total} photos` : 'Warming up the face finder (it runs on your phone)…'}</p>
        <div class="bar"><i style={{ width: `${pct}%` }} /></div>
        <div class="scan-grid">{photos.slice(-16).map((p) => <img key={p.idx} src={p.thumb} alt="" />)}</div>
      </div>
    );
  }

  if (step === 'who') {
    const top = clusters.slice(0, 6);
    return (
      <div class="screen">
        {input}
        <button onClick={() => setStep('welcome')} style={{ alignSelf: 'flex-start', marginLeft: -6 }}><IconBack /></button>
        <div style={{ height: 18 }} />
        <h2>Which one is you?</h2>
        <p>We found {clusters.length === 1 ? 'one person' : `${clusters.length} people`} in your photos.</p>
        <div class="who">
          {top.map((c) => (
            <button key={c.id} onClick={() => choose(c)}>
              <img src={c.rep.thumb} alt="" />
              <span>{c.photos.length} photo{c.photos.length === 1 ? '' : 's'}</span>
            </button>
          ))}
        </div>
        <div class="grow" />
        <button class="link" onClick={() => choose(null)}>None of these. Let me pick photos myself</button>
      </div>
    );
  }

  if (step === 'pick') {
    const visible = showAll ? candidates : candidates.slice(0, 15);
    return (
      <div class="screen" style={{ paddingBottom: 0 }}>
        <button onClick={() => setStep(clusters.length ? 'who' : 'welcome')} style={{ alignSelf: 'flex-start', marginLeft: -6 }}><IconBack /></button>
        <div style={{ height: 14 }} />
        <h2>Pick the ones that look like you.</h2>
        <p class="small">A clear face shot plus a couple of full-length photos works best. We’ll use these to get your face, build and height right.</p>
        <div class="pick-grid">
          {visible.map((i) => {
            const on = picked.includes(i);
            return (
              <button key={i} class={`pick ${on ? 'on' : 'off'}`} onClick={() => toggle(i)}>
                <img src={photos[i].thumb} alt="" loading="lazy" />
                <span class="tick">{on ? picked.indexOf(i) + 1 : ''}</span>
              </button>
            );
          })}
        </div>
        {!showAll && candidates.length > 15 && (
          <button class="btn btn-ghost" style={{ marginTop: 14, height: 46 }} onClick={() => setShowAll(true)}>
            Show {candidates.length - 15} more
          </button>
        )}
        <div class="err">{err}</div>
        <div class="sticky-cta" style={{ paddingBottom: 'calc(var(--safe-b) + 20px)' }}>
          <button class="btn btn-primary" disabled={!picked.length} onClick={upload}>
            {picked.length ? `Use ${picked.length} photo${picked.length === 1 ? '' : 's'}` : 'Pick at least one'}
          </button>
        </div>
        {toast && <div class="toast">{toast}</div>}
      </div>
    );
  }

  if (step === 'upload') {
    return (
      <div class="screen" style={{ justifyContent: 'center' }}>
        <div class="refs-row" style={{ justifyContent: 'center' }}>
          {picked.map((i) => <img key={i} src={photos[i].thumb} alt="" style={{ animation: 'pop .4s ease both' }} />)}
        </div>
        <div style={{ height: 26 }} />
        <h2 style={{ textAlign: 'center' }}>Getting a sense of you…</h2>
        <p style={{ textAlign: 'center' }}>Face, build, proportions.</p>
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 24 }}><div class="spinner" /></div>
      </div>
    );
  }

  if (step === 'preview') {
    return (
      <IsThisYou onYes={() => onDone(profile)} onBack={() => setStep('about')}
        onMorePhotos={() => setStep(photos.length ? 'pick' : 'welcome')} />
    );
  }

  // about
  return (
    <AboutYou profile={profile} onChange={setProfile}
      cta="Continue" onSubmit={async (p) => { const r = await api.saveProfile(p); setProfile(r.profile); setStep('preview'); }}
      refs={picked.map((i) => photos[i].thumb)} />
  );
}

const BUILDS = ['slim', 'lean', 'athletic', 'average', 'broad', 'heavyset', 'curvy', 'plus-size'];

export function fmtHeight(cm?: number) {
  if (!cm) return '—';
  const inch = Math.round(cm / 2.54);
  return `${Math.floor(inch / 12)}′${inch % 12}″`;
}

export function ProfileFields({ profile, onChange }: { profile: Profile; onChange: (p: Profile) => void }) {
  const set = (k: keyof Profile, v: any) => onChange({ ...profile, [k]: v });
  const h = profile.height_cm || 172;
  return (
    <div>
      <div class="field">
        <label>How we describe you <span class="faint">· edit if anything’s off (skin tone, hair, age)</span></label>
        <textarea class="textarea" rows={3} maxLength={160} value={profile.description || ''}
          placeholder="e.g. Late-20s South Asian man, warm medium-brown skin, short wavy black hair, light stubble"
          onInput={(e) => set('description', (e.target as HTMLTextAreaElement).value)} />
      </div>
      <div class="field">
        <label>Show me</label>
        <div class="seg">
          {([['men', 'Menswear'], ['women', 'Womenswear'], ['both', 'Both']] as const).map(([v, l]) => (
            <button class={profile.shop_for === v ? 'on' : ''} onClick={() => set('shop_for', v)}>{l}</button>
          ))}
        </div>
      </div>
      <div class="field">
        <label>Budget <span class="faint">· which version of each piece we link you to</span></label>
        <div class="seg">
          {([['budget', 'Affordable'], ['mid', 'Mid-range'], ['premium', 'Premium']] as const).map(([v, l]) => (
            <button class={(profile.budget || 'mid') === v ? 'on' : ''} onClick={() => set('budget', v)}>{l}</button>
          ))}
        </div>
      </div>
      <div class="field">
        <label>Height</label>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span class="height-val">{fmtHeight(h)}</span><span class="muted small">{h} cm</span>
        </div>
        <input class="range" type="range" min={140} max={210} value={h}
          onInput={(e) => set('height_cm', Number((e.target as HTMLInputElement).value))} />
      </div>
      <div class="field">
        <label>Build</label>
        <div class="seg">{BUILDS.map((b) => <button class={profile.build === b ? 'on' : ''} onClick={() => set('build', b)}>{b}</button>)}</div>
      </div>
      <div class="field" style={{ borderBottom: 0 }}>
        <label>Glasses</label>
        <div class="seg">
          {(['never', 'sometimes', 'always'] as const).map((g) => (
            <button class={profile.glasses === g ? 'on' : ''} onClick={() => set('glasses', g)}>
              {g === 'always' ? 'Always wear them' : g === 'sometimes' ? 'Sometimes' : 'Never'}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function AboutYou({ profile, onChange, onSubmit, cta, refs }: {
  profile: Profile; onChange: (p: Profile) => void; onSubmit: (p: Profile) => Promise<void>; cta: string; refs: string[];
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div class="screen">
      <h2>Here’s you, as we see it.</h2>
      <p class="small">Fix anything we got wrong. It shapes how every outfit fits.</p>
      <div class="refs-row">{refs.map((r) => <img src={r} alt="" />)}</div>
      <ProfileFields profile={profile} onChange={onChange} />
      <div class="grow" />
      <button class="btn btn-primary" disabled={busy}
        onClick={async () => { setBusy(true); try { await onSubmit(profile); } finally { setBusy(false); } }}>
        {busy ? 'Saving…' : cta}
      </button>
    </div>
  );
}
