export interface Item { kind: string; name: string; brand: string; price: number; store: string; url: string }
export type Tier = 'budget' | 'mid' | 'premium';
export interface Card {
  id: string;
  image: string | null;
  action: string | null;
  scene: string;
  look: {
    id: string; title: string; inspo?: string; gender: string; categories: string[]; seasons: string[];
    tiers: Record<Tier, { items: Item[]; total: number }>;
  };
}
export interface Profile {
  shop_for?: 'men' | 'women' | 'both';
  height_cm?: number;
  build?: string;
  description?: string;
  glasses?: 'never' | 'sometimes' | 'always';
  analyzed?: boolean;
  notes?: string;
  confirmed?: boolean;
  budget?: Tier;
}
export interface Preview { face: string | null; body: string | null; notes: string; confirmed: boolean }
export interface FeedResp { cards: Card[]; pending: number; error?: string }
export interface Me { usage: { gens: number; cost: number }; profile: Profile; refs: string[]; liked: number; seen: number; provider: string | null }

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: any = {}) { super(message); }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init });
  let data: any = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data);
  return data as T;
}
const post = <T>(path: string, body?: unknown) =>
  call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

export const api = {
  auth: (code: string) => post<{ ok: true }>('/api/auth', { code }),
  me: () => call<Me>('/api/me'),
  uploadRefs: (blobs: Blob[], shopFor?: string) => {
    const fd = new FormData();
    blobs.forEach((b, i) => fd.append('photo', b, `ref${i}.jpg`));
    if (shopFor) fd.append('shop_for', shopFor);
    return call<{ profile: Profile; refs: string[] }>('/api/refs', { method: 'POST', body: fd });
  },
  saveProfile: (p: Partial<Profile>) =>
    call<{ profile: Profile }>('/api/profile', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) }),
  feed: (filters: string[], have: string[], pace?: number) => post<FeedResp>('/api/feed', { filters, have, top_up: true, pace }),
  rate: (card_id: string, verdict: 'real' | 'off', reasons: string[] = []) => post('/api/rate', { card_id, verdict, reasons }),
  preview: () => call<Preview>('/api/preview'),
  feedback: (notes: string) => post<{ profile: Profile }>('/api/feedback', { notes }),
  confirm: () => post<{ profile: Profile; queued: number }>('/api/confirm'),
  swipe: (card_id: string, action: 'like' | 'nope') => post('/api/swipe', { card_id, action }),
  saved: () => call<{ cards: Card[] }>('/api/saved'),
  unsave: (card_id: string) => post('/api/unsave', { card_id }),
  resetTaste: () => post('/api/reset-taste'),
  deleteMe: () => post('/api/delete-me'),
};
