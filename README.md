# drape: see yourself in it

## Morning checklist (about 3 minutes)

**Status: offline.** The `workers.dev` URL is switched off and the generation queue is paused. To turn it back on: set `"workers_dev": true` in `wrangler.jsonc`, run `npm run deploy`, then `npx wrangler queues resume-delivery drape-gen`. Set an invite code with `npx wrangler secret put INVITE_CODE`.

Deployed and working end to end: `OPENROUTER_API_KEY` is set as a Worker secret. When you rotate the key, update it with `npx wrangler secret put OPENROUTER_API_KEY` (or in the dashboard: Workers & Pages → drape → Settings → Variables and Secrets). To use Runpod instead, add `RUNPOD_API_KEY` and set `PROVIDER=runpod`; that path is wired up but untested.

Then on your phone: open the link → enter the code → **Allow access to photos** → select a lot of photos (Select All in an album is fine) → tap your face → keep the suggested photos → check the details → **"Is this you?"** (a portrait + a full-length shot) → *Yes* or *Not quite* (type what's off, or use different photos) → swipe.

Things to know:
- **Cost:** $0.04 per image (Seedream 4.5). A new user costs about $0.50–0.80 up front: 2 preview shots, ~3 looks while they check the preview, then a starter pack so every filter chip has looks ready (8–15 images; looks cover several chips at once). After that it's one image per swipe, so 100 swipes ≈ $4. Each "Not quite" redo is $0.08. Caps: 80 images per user per day and 600 per day in total (`DAILY_USER_LIMIT` / `DAILY_GLOBAL_LIMIT` in `wrangler.jsonc`).
- **What I spent:** overnight, $0.66 on OpenRouter (model bake-off, test person, end-to-end tests). Today, ~$1.70 more on bake-offs and local tests (build key), plus ~$0.85 on your key for prod tests. $0 on Runpod, because the key didn't work.
- **Privacy:** testers' photos are scanned on their phone. Only the 1–6 they confirm are uploaded (KV), and "Delete my data" on the You tab removes everything. The site is `noindex` and gated by the invite code. To rotate the code: `npx wrangler secret put INVITE_CODE`.
- **Cheaper/faster instead?** Set `IMAGE_MODEL` to `black-forest-labs/flux-3-image-klein` ($0.009, ~15s, noticeably less like you) and redeploy.
- `docs/` has a screen tour (`screens.jpg`), sample outputs (`sample-looks.jpg`) and the model bake-off (`model-comparison.jpg`). The person in them is synthetic (AI-generated), not a real person.

---

A private prototype: you open a link on your phone and allow access to your photos. It finds which person is you, then shows a Tinder/Hinge-style feed of realistic photos of **you** wearing outfits made of real, buyable pieces. Swipe right on what you'd wear, left on what you wouldn't, and it learns your taste. Tap **Shop** to see and buy each piece.

## How it works

```
Phone (browser)                                  Cloudflare Worker "drape"                    Model APIs
────────────────                                 ─────────────────────────                    ──────────
1. "Allow access to photos" → multi-select picker
2. On-device face scan (Human / TF.js, WebGL):
   detect → embed → cluster by identity
   → "Which one is you?" → pick 1–6 photos
   (crops other people out, resizes to ≤1024px)
3. Upload only the confirmed photos  ─────────▶  KV (photo bytes) + D1 (user, profile)
                                                  one vision call: describe person ──────────▶ Gemini 3.5 Flash Lite
                                                  queue: preview ×2 + 3 looks ─┐
4. Check description / height / build             (profile change → redraw)    │
5. "Is this you?" portrait + full-length    ◀──── polls /api/preview           │   Queue consumer
   Yes  → starter pack: every filter chip   ───▶  queue ~8–15 looks ───────────┼─▶ (batches of 6, parallel)
          gets ~2 looks ready in background                                    │   Seedream 4.5 edit ─▶ OpenRouter
   Not quite → notes ("darker skin, fuller                                     │   ($0.04, ~35s)
          beard") go into every prompt; redraw                                 │   resize → 1080px WebP
          or pick different/more photos                                        │   (~60 KB) → KV
6. Feed shows what's ready, polls while thin ◀──── /api/feed tops up to 4 ahead ┘
   for the current filter; swipe → taste weights
   Shop sheet → retailer links
```

- **Nothing waits on the model.** Requests only reserve cards and push jobs onto a Cloudflare Queue. The queue consumer renders them in the background, even if the app is closed. Changing a filter shows looks that already exist; the feed keeps ~4 ready-or-cooking per filter as you swipe.
- **"Is this you?"** Before the feed, you see a plain portrait and a full-length shot made from your photos. If something's off, type it ("my skin is a shade darker, wider jaw, short boxed beard") or tap quick hints. The notes are added to every prompt from then on. You can also go back and use different or more photos. Reachable later from **You → How we see you**. Changing photos, notes or height/build throws away unseen looks and redraws.
- **Image model: Seedream 4.5 (via OpenRouter), $0.04 per image, ~35s, three-quarter framing.** You said the first model wasn't good enough, so I re-ran the bake-off with likeness as the priority. I tested 2 people, full-length vs three-quarter framing, and 7 models, scored by face-embedding similarity to the reference photos and by eye. Full-length shots make the face tiny, and every model loses likeness there, so most looks are now three-quarter shots (head to knees), with one in four full length. Seedream 4.5 was the most consistent across both people. Outputs are ~1.3 MB at 3.7 MP, so they're resized to 1080px WebP on the server (Cloudflare Images binding, ~60 KB each).

  | model | cost/img | time | notes |
  |---|---|---|---|
  | **Seedream 4.5** | **$0.040** | ~35s | chosen: most consistent likeness across both test people (round 3 similarity 0.88 / 0.76) |
  | Seedream 5.0 Pro | $0.090 | 60–70s | 2× the price and time |
  | gpt-image-2 | $0.06–0.12 | | pricier |
  | Gemini 3 Pro Image | ~$0.14 | | 3.5× the price |
  | FLUX.3 Klein | $0.009 | ~15s | the previous default; cheapest, weaker likeness |
  | Qwen-image-3-pro | | ~200s | too slow |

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

Cloudflare resources: Worker `drape`, D1 `drape`, KV `drape-images`, KV `drape-static`, Queue `drape-gen`, Images binding (resizing).

Runpod alternative: `npx wrangler secret put RUNPOD_API_KEY` plus `PROVIDER=runpod` in `wrangler.jsonc` vars. That uses the Runpod public endpoint `qwen-image-edit-2511` ($0.02/img). It's implemented but **untested**, because the Runpod key in my build environment was rejected.

## Files

- `src/faces.ts`: on-device face detection, embeddings, clustering, photo suggestions, cropping
- `src/onboarding.tsx`: invite gate, photo access, "which one is you", photo picker, "here's you"
- `src/feed.tsx`: swipe deck (polls for ready looks) and gestures
- `src/preview.tsx`: "Is this you?" with notes and quick hints
- `src/main.tsx`: app shell, shop sheet, Saved grid, You/profile
- `worker/index.ts`: API, storage, queue consumer entry
- `worker/pipeline.ts`: background generation: reserve cards, starter pack and top-up, spend guards, render + resize
- `worker/gen.ts`: prompt builder, OpenRouter + Runpod providers, person analysis
- `worker/recommend.ts`: taste model
- `catalog/looks.json`: the looks and products
