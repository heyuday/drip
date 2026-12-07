// On-device face scan: detect faces in the picked photos, embed them, cluster by
// identity. Nothing here leaves the phone. Only the photos the user confirms are
// later cropped, downscaled and uploaded.
import type { Human as HumanT } from '@vladmandic/human';

export interface Face {
  id: number;
  photo: number;          // index into photos
  box: [number, number, number, number]; // normalized x, y, w, h in the photo
  emb: Float32Array;      // L2-normalized embedding
  score: number;
  frontal: number;        // 0..1, 1 = looking straight at the camera
  thumb: string;          // object URL of a square face crop
}

export interface Photo {
  idx: number;
  file: File;
  thumb: string;          // object URL, ~360px
  w: number;
  h: number;
  faces: number[];        // face ids
}

export interface Cluster {
  id: number;
  faces: Face[];
  photos: number[];       // distinct photo indexes, best first
  rep: Face;              // best face to show
}

let humanP: Promise<HumanT> | null = null;

export function loadHuman(): Promise<HumanT> {
  if (humanP) return humanP;
  humanP = (async () => {
    const { Human } = await import('@vladmandic/human');
    const human = new Human({
      modelBasePath: '/models/',
      backend: 'webgl',
      async: true,
      warmup: 'none',
      cacheSensitivity: 0,
      debug: false,
      filter: { enabled: false },
      face: {
        enabled: true,
        detector: { rotation: false, maxDetected: 12, minConfidence: 0.3, return: false },
        mesh: { enabled: true },
        iris: { enabled: false },
        description: { enabled: true },
        emotion: { enabled: false },
        antispoof: { enabled: false },
        liveness: { enabled: false },
        attention: { enabled: false },
      },
      body: { enabled: false },
      hand: { enabled: false },
      object: { enabled: false },
      gesture: { enabled: false },
      segmentation: { enabled: false },
    } as any);
    await human.load();
    return human;
  })();
  return humanP;
}

function normalize(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

export function cos(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

async function decode(file: File, maxSide: number): Promise<HTMLCanvasElement> {
  let bmp: ImageBitmap | HTMLImageElement;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as any);
  } catch {
    // Fallback for formats createImageBitmap rejects
    bmp = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = URL.createObjectURL(file);
    });
  }
  const w0 = (bmp as any).width, h0 = (bmp as any).height;
  const s = Math.min(1, maxSide / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * s);
  c.height = Math.round(h0 * s);
  c.getContext('2d')!.drawImage(bmp as any, 0, 0, c.width, c.height);
  if ('close' in bmp) (bmp as ImageBitmap).close();
  return c;
}

function toUrl(c: HTMLCanvasElement, q = 0.8): Promise<string> {
  return new Promise((res) => c.toBlob((b) => res(URL.createObjectURL(b!)), 'image/jpeg', q));
}

function crop(src: HTMLCanvasElement, x: number, y: number, w: number, h: number, outW: number, outH: number) {
  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  c.getContext('2d')!.drawImage(src, x, y, w, h, 0, 0, outW, outH);
  return c;
}

let faceSeq = 0;

async function detectOn(human: HumanT, canvas: HTMLCanvasElement) {
  const r = await human.detect(canvas);
  return (r.face || []).filter((f: any) => f.embedding && f.embedding.length && f.box[2] >= 24);
}

export async function scanPhotos(
  files: File[],
  onProgress: (done: number, total: number, photo?: Photo) => void,
): Promise<{ photos: Photo[]; faces: Face[]; ok: boolean }> {
  const photos: Photo[] = [];
  const faces: Face[] = [];
  let human: HumanT | null = null;
  try {
    human = await loadHuman();
  } catch (e) {
    console.warn('face model failed to load', e);
  }
  for (let i = 0; i < files.length; i++) {
    let canvas: HTMLCanvasElement;
    try {
      canvas = await decode(files[i], 1024);
    } catch {
      onProgress(i + 1, files.length);
      continue;
    }
    const thumb = await toUrl(crop(canvas, 0, 0, canvas.width, canvas.height,
      Math.round(canvas.width * Math.min(1, 360 / canvas.width)), Math.round(canvas.height * Math.min(1, 360 / canvas.width))), 0.75);
    const photo: Photo = { idx: photos.length, file: files[i], thumb, w: canvas.width, h: canvas.height, faces: [] };
    if (human) {
      let found = await detectOn(human, canvas);
      let ox = 0, oy = 0, sc = 1;
      // Full-length shots: faces are small. Retry on the upper-middle region, upscaled.
      if (!found.length) {
        const cw = Math.round(canvas.width * 0.6), ch = Math.round(canvas.height * 0.45);
        const cx = Math.round((canvas.width - cw) / 2);
        sc = Math.min(2.2, 900 / Math.max(cw, ch));
        const sub = crop(canvas, cx, 0, cw, ch, Math.round(cw * sc), Math.round(ch * sc));
        found = await detectOn(human, sub);
        ox = cx; oy = 0;
      }
      for (const f of found) {
        const [bx, by, bw, bh] = f.box.map((v: number) => v / sc);
        const x = bx + ox, y = by + oy;
        const pad = bw * 0.35;
        const fx = Math.max(0, x - pad), fy = Math.max(0, y - pad);
        const fw = Math.min(canvas.width - fx, bw + pad * 2), fh = Math.min(canvas.height - fy, bh + pad * 2);
        const side = Math.min(fw, fh);
        const ft = await toUrl(crop(canvas, fx + (fw - side) / 2, fy + (fh - side) / 2, side, side, 160, 160), 0.8);
        const yaw = Math.abs((f as any).rotation?.angle?.yaw ?? 0);
        const pitch = Math.abs((f as any).rotation?.angle?.pitch ?? 0);
        const face: Face = {
          id: faceSeq++,
          photo: photo.idx,
          box: [x / canvas.width, y / canvas.height, bw / canvas.width, bh / canvas.height],
          emb: normalize(f.embedding as number[]),
          score: f.score,
          frontal: Math.max(0, 1 - (yaw + pitch * 0.5) / 1.2),
          thumb: ft,
        };
        faces.push(face);
        photo.faces.push(face.id);
      }
    }
    photos.push(photo);
    onProgress(i + 1, files.length, photo);
    // Let the UI breathe between photos
    await new Promise((r) => setTimeout(r, 0));
  }
  return { photos, faces, ok: !!human };
}

const SAME = 0.48; // cosine threshold for "same person" (calibrated on test sets)

export function clusterFaces(faces: Face[], photos: Photo[]): Cluster[] {
  const order = [...faces].sort((a, b) => b.box[2] * b.score - a.box[2] * a.score);
  type C = { faces: Face[]; sum: Float32Array; cen: Float32Array };
  const cs: C[] = [];
  for (const f of order) {
    let best = -1, bestS = SAME;
    for (let i = 0; i < cs.length; i++) {
      // one face per photo per cluster
      if (cs[i].faces.some((g) => g.photo === f.photo)) continue;
      const s = cos(cs[i].cen, f.emb);
      if (s > bestS) { bestS = s; best = i; }
    }
    if (best < 0) {
      cs.push({ faces: [f], sum: Float32Array.from(f.emb), cen: f.emb });
    } else {
      const c = cs[best];
      c.faces.push(f);
      for (let k = 0; k < c.sum.length; k++) c.sum[k] += f.emb[k];
      c.cen = normalize(c.sum);
    }
  }
  const quality = (f: Face) => Math.sqrt(f.box[2]) * f.score * (0.5 + f.frontal * 0.5);
  return cs
    .map((c, id) => {
      const fs = [...c.faces].sort((a, b) => quality(b) - quality(a));
      return { id, faces: fs, photos: fs.map((f) => f.photo), rep: fs[0] };
    })
    .sort((a, b) => b.photos.length - a.photos.length || quality(b.rep) - quality(a.rep))
    .filter((c) => photos.length > 0);
}

// Choose a good default set: a clear face shot first, then full-length photos,
// then whatever else is sharpest. 6 max.
export function suggestPhotos(cluster: Cluster, max = 6): number[] {
  const byPhoto = cluster.faces;
  // box[3] = face height relative to photo height
  const close = byPhoto.filter((f) => f.box[3] > 0.3 && f.frontal > 0.5);
  const full = byPhoto.filter((f) => f.box[3] < 0.2);
  const picked: number[] = [];
  const add = (f?: Face) => { if (f && !picked.includes(f.photo) && picked.length < max) picked.push(f.photo); };
  add(close[0]);
  add(full[0]);
  add(full[1]);
  add(close[1]);
  for (const f of byPhoto) add(f);
  return picked;
}

// Prepare one reference photo for upload: if the photo has other people in it,
// crop to the chosen person (head to bottom of frame), then downscale to <=1024px.
export async function prepareUpload(photo: Photo, face: Face | undefined): Promise<Blob> {
  const full = await decode(photo.file, 2048);
  let out = full;
  if (face && photo.faces.length > 1) {
    const [x, y, w] = face.box;
    const W = full.width, H = full.height;
    const cx = (x + w / 2) * W;
    const fw = w * W;
    const left = Math.max(0, cx - fw * 2.6), right = Math.min(W, cx + fw * 2.6);
    const top = Math.max(0, y * H - fw * 0.9);
    out = crop(full, left, top, right - left, H - top, Math.round(right - left), Math.round(H - top));
  }
  const s = Math.min(1, 1024 / Math.max(out.width, out.height));
  const fin = s < 1 ? crop(out, 0, 0, out.width, out.height, Math.round(out.width * s), Math.round(out.height * s)) : out;
  return new Promise((res) => fin.toBlob((b) => res(b!), 'image/jpeg', 0.86));
}
