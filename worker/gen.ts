// Image generation: prompt building + providers (OpenRouter default, Runpod optional).
import type { Env, Look, Profile } from './types';
import { b64ToBytes, bytesToB64 } from './util';
import posesData from '../catalog/poses.json';

// Poses described from real candid photos (scripts/describe_poses.py). Empty until
// someone adds example photos; then about half of all looks use one.
const POSES = posesData as { posture: string; body: string; face: string; smile: string }[];

export interface RefImage { id: string; mime: string; bytes: ArrayBuffer }
export interface GenResult { bytes: ArrayBuffer; mime: string; cost: number | null; model: string; ms: number }

// Body and face are chosen independently so photos don't all look alike.
// Everyone is standing, walking or sitting; expressions run from a straight,
// model-like face to an unposed laugh, and the smile is only sometimes there.
const BODY: { w: number; text: string }[] = [
  { w: 3, text: 'standing with their weight on one leg, one hand in a pocket' },
  { w: 2, text: 'standing with a shoulder leaned against a wall or doorway' },
  { w: 2, text: 'standing, turned slightly sideways to the camera, one hand fixing a collar, cuff or jacket' },
  { w: 1, text: 'standing with arms loosely crossed' },
  { w: 3, text: 'walking toward the camera mid-stride' },
  { w: 2, text: 'walking past the camera, body in profile, head turned slightly toward the camera' },
  { w: 1, text: 'walking away and glancing back over their shoulder' },
  { w: 2, text: 'sitting on steps or a low wall, forearms resting on their knees' },
  { w: 2, text: 'sitting at a table, one arm resting on it, leaning back a little' },
  { w: 1, text: 'sitting on a bench, relaxed, one leg stretched out' },
];

// The model exaggerates smiles (a "slight smile" comes out as a grin), so the mix
// leans neutral and smiles are worded as barely there.
const FACE: { w: number; text: string }[] = [
  { w: 4, text: 'a calm, confident straight face like an off-duty model, mouth closed, no smile, looking at the camera' },
  { w: 3, text: 'looking off to the side at something out of frame, relaxed, mouth closed, neutral expression' },
  { w: 2, text: 'the faintest closed-mouth smile, barely there, eyes just past the camera' },
  { w: 1, text: 'a soft closed-mouth smile toward the camera, no teeth' },
  { w: 1, text: 'a quiet laugh at something a friend off-camera said, looking away from the camera' },
  { w: 1, text: 'glancing down, neutral and relaxed' },
];

const FRAMES = [
  'Framed from the head to just below the knees, shot by a friend from a couple of meters away.',
  'Framed from the head to mid-thigh, slightly off to one side, like a quick snap from across the street or table.',
  'Framed from the head to just below the knees, camera at chest height, a little off-center.',
  'Full length from head to shoes, from a few steps away.',
];

const NATURAL = 'Ignore the facial expressions in the reference photos; use the expression described here. Expression and pose must look completely natural and human: teeth not showing unless laughing, no grin, no frozen or exaggerated smile, no stiff catalog posing, no intense stare into the lens. Relaxed shoulders, natural hands.';

// A very slight, believable lift: them on a good day, never a different person.
const GOOD_DAY = 'Show them on a good day: well-rested, good posture, neatly groomed, flattering soft natural light. Keep this to the smallest believable amount: no face reshaping, no slimming, no skin smoothing, no change to skin tone, features, age or body; anyone who knows them must instantly recognize them.';

const STYLE = 'Style: a real candid photo a friend took on a modern phone, not a photoshoot. Natural light, true-to-life colors, real skin texture, natural fabric folds, slightly imperfect framing. The face is clearly visible and in focus. No studio lighting, no text, no visible logos. Nobody else in focus.';

function rng(seed: number) {
  let t = (seed * 2654435761) >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function weighted<T extends { w: number }>(list: T[], r: number): T {
  const total = list.reduce((s, x) => s + x.w, 0);
  let x = r * total;
  for (const item of list) { if ((x -= item.w) < 0) return item; }
  return list[list.length - 1];
}

function heightText(p: Profile): string {
  if (!p.height_cm) return '';
  const inches = Math.round(p.height_cm / 2.54);
  return `about ${Math.floor(inches / 12)}'${inches % 12}" (${p.height_cm} cm) tall`;
}

function identity(p: Profile): string[] {
  const body = [heightText(p), p.build ? `with a ${p.build} build` : ''].filter(Boolean).join(' ');
  const who = p.description ? ` (${p.description})` : '';
  const lines = [
    `The reference photos all show the same person${who}. Use them only to learn exactly what this person looks like.`,
    `Create a brand-new, realistic photo of this exact person. Keep their face, facial structure, eyes, nose, mouth, skin tone, skin texture, hairline, hairstyle, facial hair, age and body proportions identical to the references${body ? `; they are ${body}` : ''}.`,
  ];
  if (p.notes) lines.push(`Corrections from the person themselves, follow these precisely: ${p.notes}`);
  return lines;
}

export function buildPrompt(look: Look, scene: string, p: Profile, seed: number): string {
  const r = rng(seed);
  let body = weighted(BODY, r());
  let face = weighted(FACE, r());
  const frame = FRAMES[Math.floor(r() * FRAMES.length)];
  if (POSES.length && r() < 0.5) {
    const real = POSES[Math.floor(r() * POSES.length)];
    body = { w: 1, text: real.body };
    face = { w: 1, text: real.face };
  }
  const glasses = p.glasses === 'always' && !/sunglasses|glasses|frames/i.test(look.outfit_prompt)
    ? 'They always wear their own glasses; keep them.' : '';
  return [
    ...identity(p),
    glasses,
    `They are wearing: ${look.outfit_prompt}`,
    `Setting: ${scene}. Use the setting only for the place and light; the pose below takes priority.`,
    `Pose: ${body.text}; ${face.text}. Adapt it naturally to the setting.`,
    NATURAL,
    frame,
    GOOD_DAY,
    STYLE,
  ].filter(Boolean).join('\n');
}

// "Is this you?" check images: a clear portrait and a plain full-length shot.
export function buildPreviewPrompt(kind: 'face' | 'body', p: Profile): string {
  const glasses = p.glasses === 'always' ? ' Wearing their usual glasses.' : '';
  const shot = kind === 'face'
    ? `A clear, natural close-up portrait from the chest up, facing the camera straight on with a relaxed, natural resting expression (at most a very slight smile), wearing a plain light grey crew-neck t-shirt.${glasses} Soft window daylight, plain off-white wall behind.`
    : `A full-length photo from head to shoes, standing straight and relaxed, front view, arms at their sides, wearing a plain white crew-neck t-shirt, dark blue straight jeans and white sneakers.${glasses} Plain light wall and floor, even daylight, so their height and build are easy to read.`;
  return [...identity(p), shot, GOOD_DAY, 'Ordinary phone photo, true-to-life skin tone and texture, no heavy retouching, no text.'].join('\n');
}

async function openrouter(env: Env, prompt: string, refs: RefImage[]): Promise<GenResult> {
  const model = env.IMAGE_MODEL || 'bytedance-seed/seedream-4.5';
  const base = env.OPENROUTER_BASE || 'https://openrouter.ai';
  const t = Date.now();
  const res = await fetch(`${base}/api/v1/images`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      'x-title': 'Drape prototype',
    },
    body: JSON.stringify({
      model,
      prompt,
      aspect_ratio: '3:4',
      output_format: 'jpeg',
      response_format: 'b64_json',
      input_references: refs.map((r) => ({
        type: 'image_url',
        image_url: { url: `data:${r.mime};base64,${bytesToB64(r.bytes)}` },
      })),
    }),
  });
  if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const d: any = await res.json();
  const img = d?.data?.[0];
  if (!img?.b64_json) throw new Error('openrouter: no image in response');
  return {
    bytes: b64ToBytes(img.b64_json).buffer as ArrayBuffer,
    mime: img.media_type || 'image/jpeg',
    cost: d?.usage?.cost ?? null,
    model,
    ms: Date.now() - t,
  };
}

// Runpod public endpoint (e.g. qwen-image-edit-2511). These take image URLs, so
// references are exposed through unguessable /i/<id> URLs on this worker.
async function runpod(env: Env, prompt: string, refs: RefImage[], origin: string): Promise<GenResult> {
  const endpoint = env.RUNPOD_ENDPOINT || 'qwen-image-edit-2511';
  const t = Date.now();
  const res = await fetch(`https://api.runpod.ai/v2/${endpoint}/runsync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.RUNPOD_API_KEY}` },
    body: JSON.stringify({
      input: {
        prompt,
        images: refs.slice(0, 3).map((r) => `${origin}/i/${r.id}`),
        size: '1024*1280',
        output_format: 'jpeg',
        seed: -1,
      },
    }),
  });
  if (!res.ok) throw new Error(`runpod ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let d: any = await res.json();
  // runsync can return IN_PROGRESS for slow jobs; poll briefly.
  for (let i = 0; i < 30 && d.status && d.status !== 'COMPLETED' && d.status !== 'FAILED'; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    d = await (await fetch(`https://api.runpod.ai/v2/${endpoint}/status/${d.id}`, {
      headers: { authorization: `Bearer ${env.RUNPOD_API_KEY}` },
    })).json();
  }
  const url = d?.output?.result;
  if (d.status !== 'COMPLETED' || !url) throw new Error(`runpod: ${d.status} ${d.error || ''}`);
  const img = await fetch(url);
  return {
    bytes: await img.arrayBuffer(),
    mime: img.headers.get('content-type') || 'image/jpeg',
    cost: d?.output?.cost ?? null,
    model: `runpod/${endpoint}`,
    ms: Date.now() - t,
  };
}

export function provider(env: Env): 'openrouter' | 'runpod' | null {
  if (env.PROVIDER === 'runpod' && env.RUNPOD_API_KEY) return 'runpod';
  if (env.OPENROUTER_API_KEY) return 'openrouter';
  if (env.RUNPOD_API_KEY) return 'runpod';
  return null;
}

export async function generateImage(env: Env, prompt: string, refs: RefImage[], origin: string): Promise<GenResult> {
  const p = provider(env);
  if (p === 'openrouter') return openrouter(env, prompt, refs);
  if (p === 'runpod') return runpod(env, prompt, refs, origin);
  throw new Error('No image provider configured (set OPENROUTER_API_KEY or RUNPOD_API_KEY)');
}

// One cheap vision call to describe the person so prompts carry height/build
// hints and the user can correct anything we got wrong.
export async function analyzePerson(env: Env, refs: RefImage[]): Promise<Partial<Profile> | null> {
  if (!env.OPENROUTER_API_KEY) return null;
  const base = env.OPENROUTER_BASE || 'https://openrouter.ai';
  const content: any[] = [{
    type: 'text',
    text: `These photos all show the same person. Describe them for a clothing stylist. Reply with JSON only:
{"description": "<10-16 words: apparent ethnicity, approximate age, hair, facial hair, notable features. Neutral, factual, no clothing>",
 "shop_for": "men" | "women",
 "height_cm": <best estimate, integer>,
 "build": "slim" | "lean" | "athletic" | "average" | "broad" | "heavyset" | "curvy" | "plus-size",
 "glasses": "never" | "sometimes" | "always"}`,
  }];
  for (const r of refs.slice(0, 4)) {
    content.push({ type: 'image_url', image_url: { url: `data:${r.mime};base64,${bytesToB64(r.bytes)}` } });
  }
  try {
    const res = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
      body: JSON.stringify({
        model: env.VISION_MODEL || 'google/gemini-3.5-flash-lite',
        messages: [{ role: 'user', content }],
        response_format: { type: 'json_object' },
        temperature: 0.2,
      }),
    });
    if (!res.ok) { console.log('analyze failed', res.status, (await res.text()).slice(0, 300)); return null; }
    const d: any = await res.json();
    const txt: string = d?.choices?.[0]?.message?.content || '';
    const j = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
    const out: Partial<Profile> = {};
    if (typeof j.description === 'string') out.description = j.description.slice(0, 160);
    if (j.shop_for === 'men' || j.shop_for === 'women') out.shop_for = j.shop_for;
    if (Number.isFinite(j.height_cm) && j.height_cm > 120 && j.height_cm < 220) out.height_cm = Math.round(j.height_cm);
    if (typeof j.build === 'string') out.build = j.build;
    if (['never', 'sometimes', 'always'].includes(j.glasses)) out.glasses = j.glasses;
    return out;
  } catch (e) {
    console.log('analyze error', String(e));
    return null;
  }
}
