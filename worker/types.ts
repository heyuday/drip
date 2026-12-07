export interface Env {
  DB: D1Database;
  IMAGES: KVNamespace;
  STATIC: KVNamespace;           // built frontend (dist/), keyed by path
  GEN_QUEUE: Queue<GenJob>;      // background image generation
  IMG?: ImagesBinding;           // Cloudflare Images: resize outputs for phones
  PUBLIC_ORIGIN?: string;        // e.g. https://drape.example.workers.dev (Runpod fetches refs from here)
  INVITE_CODE: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_BASE?: string;      // local dev: point at scripts/relay.mjs
  RUNPOD_API_KEY?: string;
  RUNPOD_ENDPOINT?: string;
  PROVIDER?: string;             // 'openrouter' | 'runpod'
  IMAGE_MODEL?: string;
  VISION_MODEL?: string;
  DAILY_USER_LIMIT?: string;     // generations per user per day
  DAILY_GLOBAL_LIMIT?: string;   // generations per day across everyone
}

export interface Item { kind: string; name: string; brand: string; price: number; url: string }
export interface Look {
  id: string;
  title: string;
  inspo?: string;
  gender: 'men' | 'women';
  categories: string[];
  seasons: string[];
  outfit_prompt: string;
  scenes: string[];
  items: Item[];
}

export interface Profile {
  shop_for?: 'men' | 'women' | 'both';
  height_cm?: number;
  build?: string;
  description?: string;
  glasses?: 'never' | 'sometimes' | 'always';
  analyzed?: boolean;
  notes?: string;               // the person's own corrections ("I'm darker", "fuller beard")
  confirmed?: boolean;          // said "yes, that's me" to the preview
}

export interface GenJob { card: string }
