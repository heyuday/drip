# drape: see yourself in it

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

`catalog/looks.json` holds the curated looks (menswear + womenswear, including iconic ones like Cliff Booth's Hawaiian shirt). Each look has a garment-by-garment prompt, 2–3 everyday scenes and the real products with price and link. To add looks, edit the file and redeploy.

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
npm run deploy
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put INVITE_CODE
```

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
