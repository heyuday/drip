# drape: see yourself in it

## Morning checklist (about 3 minutes)

**Live (private) link:** https://drape.kilroyhere.workers.dev, invite code: ask the owner (set with `npx wrangler secret put INVITE_CODE`)

It's deployed and working end to end except for one thing only you can do: **give the worker an image API key.** The keys in my build sandbox are injected by a proxy, so I could never copy one into Cloudflare. Pick one:

1. **OpenRouter (recommended, everything tested on it):** create a key at openrouter.ai/keys, then
   Cloudflare dashboard → Workers & Pages → **drape** → Settings → Variables and Secrets → Add → type *Secret*, name `OPENROUTER_API_KEY`, paste → Deploy.
   (or: `npx wrangler secret put OPENROUTER_API_KEY` from this folder)
2. **Runpod:** add `RUNPOD_API_KEY` the same way. Runpod's public endpoint `qwen-image-edit-2511` ($0.02/img) is wired up but **untested**: the Runpod key in my sandbox was rejected (`401 invalid api key`), so I couldn't run a single Runpod job. Without OpenRouter you also lose the auto "here's you" description; you fill height/build in by hand.

Then on your phone: open the link → enter the code → **Allow access to photos** → select a lot of photos (Select All in an album is fine) → tap your face → keep the suggested photos → check "Here's you" → swipe.

Things to know:
- **Cost:** about $0.009 per image plus about $0.0005 once per user for the profile read. 100 swipes ≈ $1. Caps: 80 images per user per day and 600 per day in total (edit in `wrangler.jsonc`).
- **What I spent overnight:** $0.66 on OpenRouter (model bake-off, test person, end-to-end tests). $0 on Runpod, because the key didn't work.
- **Privacy:** testers' photos are scanned on their phone. Only the 1–6 they confirm are uploaded (KV), and "Delete my data" on the You tab removes everything. The site is `noindex` and gated by the invite code. To rotate the code: `npx wrangler secret put INVITE_CODE`.
- **Want sharper likeness?** Set `IMAGE_MODEL` to `black-forest-labs/flux-3-image` (+3% likeness, 5× cost) and redeploy.
- `docs/` has a screen tour (`screens.jpg`), sample outputs (`sample-looks.jpg`) and the model bake-off (`model-comparison.jpg`). The person in them is synthetic (AI-generated), not a real person.

---

A private prototype: you open a link on your phone and allow access to your photos. It finds which person is you, then shows a Tinder/Hinge-style feed of realistic photos of **you** wearing outfits made of real, buyable pieces. Swipe right on what you'd wear, left on what you wouldn't, and it learns your taste. Tap **Shop** to see and buy each piece.

## How it works

```
Phone (browser)                                  Cloudflare Worker "drape"              Model APIs
────────────────                                 ─────────────────────────              ──────────
1. "Allow access to photos" → multi-select picker
2. On-device face scan (Human / TF.js, WebGL):
   detect → embed → cluster by identity
   → "Which one is you?" → pick 1–6 photos
   (crops other people out, resizes to ≤1024px)
3. Upload only the confirmed photos  ─────────▶  KV (photo bytes) + D1 (user, profile)
                                                  one vision call: describe person, ─────▶ Gemini 3.5 Flash Lite
                                                  estimate height/build  (~$0.0005)
4. "Here's you, as we see it": user fixes
   description / height / build / glasses   ───▶  saved to profile
5. Feed keeps ~3 looks ready ahead           ───▶  pick look (taste model) → prompt ──────▶ FLUX.3 Klein edit
   swipe right/left                          ───▶  update taste weights                    (~$0.009 / image, ~10s)
   Shop sheet → retailer links
```

- **Image model: FLUX.3 Klein (via OpenRouter), ~$0.009 per image, ~10s.** I ran the same try-on prompt with the same reference photos through 8 current models, then compared likeness by eye and with face-embedding similarity (higher = same person):

  | model | cost/img | likeness (cosine) | notes |
  |---|---|---|---|
  | **FLUX.3 Klein** | **$0.009** | **0.885** | natural phone-photo look; chosen |
  | FLUX.3 | $0.048 | 0.910 | marginally better, 5× price |
  | Seedream 4.5 | $0.040 | 0.900 | good, slower (30s) |
  | Seedream 5.0 Flash | $0.018 | 0.901 | good, a bit "AI-clean" |
  | Krea K3 edit | $0.100 | 0.891 | 6 MB outputs |
  | Nano Banana 2.1 | $0.045 | 0.757 | face drifted |

  To switch models, change `IMAGE_MODEL` in `wrangler.jsonc`, e.g. to `black-forest-labs/flux-3-image` for a small quality bump at 5× the cost.
- **Finding you is on-device.** Photos never leave the phone during the scan. Only the 1–6 you confirm get uploaded, and group photos are cropped to just you first.
- **Taste learning.** Each look is a bag of features (category, season, colors, fabrics, garment types). Swipes nudge feature weights. The next look is sampled from score + exploration noise, with a diversity penalty. Filters (Formal, Streetwear, Summer, …) narrow the pool.
- **Storage is small.** Reference photos are ~150 KB each. Generated images live in KV with a 14-day expiry. Swiped-left images are deleted right away, and liked ones are kept.
- **Spend guards.** 80 generations per user per day and 600 per day overall (`DAILY_USER_LIMIT` / `DAILY_GLOBAL_LIMIT`).
- **Private.** Invite code, HttpOnly cookie, `noindex` everywhere, unguessable image URLs. Not linked from anywhere.

## Catalog

`catalog/looks.json` has 90 curated looks (56 menswear, 34 womenswear, 371 real products):
- **Iconic looks:** 13, including Cliff Booth, Steve McQueen, James Dean, Bond, Thomas Shelby, Carmy, Neo, Holly Golightly, Annie Hall, Carolyn Bessette and Princess Diana.
- **Coverage:** every category and season. 52 looks include a hat or eyewear.
- **Per look:** a garment-by-garment prompt, 2–3 everyday scenes, and items with brand, price and a link.
- **Links:** they open the retailer's own site search for that exact product (verified per retailer). Where a retailer blocks bots, they open a Google Shopping search instead.
- **Prices:** approximate list prices, December 2026.
- **Known nits:** a few product names may be stale (J.Crew Ludlow, some Zara/COS generic names). The Peaky Blinders suit sold is two-piece while the look shows three. Abercrombie is over-represented because its listings were the easiest to verify.

To add looks, edit the file and redeploy.

## Run locally

```bash
npm install
npm run build
npx wrangler d1 execute drape --local --file worker/schema.sql
cp .dev.vars.example .dev.vars          # put your OPENROUTER_API_KEY in it
npx wrangler dev --local                # http://localhost:8787  (invite code from .dev.vars)
```

## Deploy

```bash
npm run deploy        # vite build → upload dist/ to the STATIC KV namespace → wrangler deploy
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put INVITE_CODE
```

The frontend is served from a KV namespace (`STATIC`) rather than Workers Static Assets. My sandbox's proxy broke the Assets upload handshake. With a normal login you could switch back to `assets`, but there's no need.

Cloudflare resources: Worker `drape`, D1 `drape`, KV `drape-images`, KV `drape-static`.

Runpod alternative: `npx wrangler secret put RUNPOD_API_KEY` plus `PROVIDER=runpod` in `wrangler.jsonc` vars. That uses the Runpod public endpoint `qwen-image-edit-2511` ($0.02/img). It's implemented but **untested**, because the Runpod key in my build environment was rejected.

## Files

- `src/faces.ts`: on-device face detection, embeddings, clustering, photo suggestions, cropping
- `src/onboarding.tsx`: invite gate, photo access, "which one is you", photo picker, "here's you"
- `src/feed.tsx`: swipe deck with prefetch queue and gestures
- `src/main.tsx`: app shell, shop sheet, Saved grid, You/profile
- `worker/index.ts`: API, storage, spend guards
- `worker/gen.ts`: prompt builder, OpenRouter + Runpod providers, person analysis
- `worker/recommend.ts`: taste model
- `catalog/looks.json`: the looks and products
