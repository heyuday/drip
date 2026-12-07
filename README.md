# drape: see yourself in it

## Morning checklist (about 3 minutes)

**Status: offline.** The `workers.dev` URL is switched off and the generation queue is paused. To turn it back on:
1. Run the new database migration once: `npx wrangler d1 execute drape --remote --file worker/migrations/0002_ratings.sql`
2. Set `"workers_dev": true` in `wrangler.jsonc`, then run `npm run deploy`.
3. Resume the queue: `npx wrangler queues resume-delivery drape-gen`.
4. Set an invite code: `npx wrangler secret put INVITE_CODE`.
5. Optional, to earn on clicks: `npx wrangler secret put AMAZON_TAG` (Amazon Associates tag) and `npx wrangler secret put SKIMLINKS_ID` (one Skimlinks signup covers most other stores). Links work without them; they just don't earn.

Deployed and working end to end: `OPENROUTER_API_KEY` is set as a Worker secret. When you rotate the key, update it with `npx wrangler secret put OPENROUTER_API_KEY` (or in the dashboard: Workers & Pages → drape → Settings → Variables and Secrets). To use Runpod instead, add `RUNPOD_API_KEY` and set `PROVIDER=runpod`; that path is wired up but untested.

Then on your phone: open the link → enter the code → **Allow access to photos** → select a lot of photos (Select All in an album is fine) → tap your face → keep the suggested photos → check the details → **"Is this you?"** (a portrait + a full-length shot) → *Yes* or *Not quite* (type what's off, or use different photos) → swipe.

Things to know:
- **Cost:** $0.04 per image (Seedream 4.5). A new user costs about $0.50–0.80 up front: 2 preview shots, ~3 looks while they check the preview, then a starter pack so every filter chip has looks ready (8–15 images; looks cover several chips at once). After that it's one image per swipe, so 100 swipes ≈ $4. Each "Not quite" redo is $0.08. Caps: 80 images per user per day and 600 per day in total (`DAILY_USER_LIMIT` / `DAILY_GLOBAL_LIMIT` in `wrangler.jsonc`).
- **What I spent:** latest round (realism, variety, tiers), about $6.40 on the build key: ~$5.20 writing 133 new looks plus budget and premium versions of all 223 with Claude, ~$1.20 on test images. Total across all sessions is about $8 of the $20 cap. Earlier: overnight, $0.66 on OpenRouter (model bake-off, test person, end-to-end tests). Today, ~$1.70 more on bake-offs and local tests (build key), plus ~$0.85 on your key for prod tests. $0 on Runpod, because the key didn't work.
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
- **Taste learning.** Each look is a bag of features (style, category, season, colors, fabrics, garment types). Swipes nudge feature weights. The next look is sampled from score + exploration noise, with diversity penalties against the last 6 looks. Filters (Formal, Streetwear, Summer, …) narrow the pool.
- **Storage is small.** Reference photos are ~150 KB each. Generated images live in KV with a 14-day expiry. Swiped-left images are deleted right away, and liked ones are kept.
- **Spend guards.** 80 generations per user per day and 600 per day overall (`DAILY_USER_LIMIT` / `DAILY_GLOBAL_LIMIT`).
- **Private.** Invite code, HttpOnly cookie, `noindex` everywhere, unguessable image URLs. Not linked from anywhere.

## What's new (realism, variety, price tiers)

- **More human photos.** Every look draws a body pose (standing, walking or sitting; around 20 variants) and an expression from weighted lists: mostly a calm straight face or looking off to the side, sometimes a faint closed-mouth smile, rarely a quiet laugh. The prompt tells the model to ignore the expressions in your reference photos (it was copying the smile from them) and bans grins, showing teeth unless laughing, stiff posing and staring into the lens. The setting only sets the place and light; the pose wins. See `docs/realism-before-after.jpg`, `docs/new-looks.jpg` and `docs/shop-sheet.jpg`.
- **Your own reference photos.** Put candid, human-looking photos of people (standing, walking, sitting) in a folder and run `python3 scripts/describe_poses.py <folder>`. It writes text pose descriptions to `catalog/poses.json` (skipping selfies, group shots and studio shots), and half of all looks then use one of them. Only the description is used, never the photo. I tested attaching a stranger's photo as a pose reference: it didn't leak their face, but it barely changed the pose, so text works better. Needs `OPENROUTER_API_KEY` in your shell. Redeploy afterwards.
- **Variety.** The catalog went from 90 to 223 looks across 38 style archetypes (workwear, quiet luxury, Scandi minimal, gorpcore, preppy, 70s, skate, Japanese Americana, and so on). The recommender now penalizes repeating the style, the categories, or the same garments and colors as the last 6 looks. In a simulation (a menswear user, 40 swipes, 30 runs), the same style twice in a row dropped from 10.5 times to 0.7, outfits look less like the one before (garment/color overlap 0.39 → 0.27), and distinct styles seen went from 11 to 13. To add more looks cheaply: `python3 scripts/expand_catalog.py new --only "style a,style b"` (about $0.04 per look with Claude), then `tiers` to price them.
- **Budget tiers.** Every look has three versions of each piece: **Affordable**, **Mid** and **Premium** (for example $179 / $735 / $4,800 for the same outfit). Users pick a default under **You → Budget**, and the shop sheet has a switcher. Links go to the store's own search for that exact product. There are 46 stores in `catalog/retailers.json`, including Amazon, Walmart, Target, H&M, Uniqlo, Zara, Old Navy, Gap, J.Crew, Madewell, Everlane, Quince, Levi's, Nike, Nordstrom, SSENSE, Farfetch, Arc'teryx and Barbour. Multi-brand stores search "brand + men's/women's + product"; a brand's own store searches just the product. Affiliate tags are added in one place (`worker/retailers.ts`).
- **No waiting while swiping.** The app sends your swipe pace. The server keeps enough looks cooking that the next ones are done before you get there: `ceil(40s ÷ seconds per swipe) + 2`, from 4 to 10 ahead.
- **Save / Share.** On the shop sheet. On phones, Save opens the share sheet ("Save Image" puts it in Photos); on desktop it downloads. No watermark.
- **"How real does this photo look?"** Also on the sheet: *Looks real* or *Looks off*, with reasons (weird smile, stiff pose, staring at camera, doesn't look like me, hands or body, looks AI, clothes wrong). Each rating stores the exact prompt, the model and the image, and rated images aren't deleted. That's training data for a reward model. Export it with `python3 scripts/export_ratings.py` (writes `ratings.jsonl` and the images; add `--local` for the dev database).

## Catalog

`catalog/looks.json` has 223 looks (117 menswear, 106 womenswear) in 38 styles, about 3,000 product links across the three tiers. The original 90 curated looks:
- **Iconic looks:** 13, including Cliff Booth, Steve McQueen, James Dean, Bond, Thomas Shelby, Carmy, Neo, Holly Golightly, Annie Hall, Carolyn Bessette and Princess Diana.
- **Coverage:** every category and season. 52 looks include a hat or eyewear.
- **Per look:** a garment-by-garment prompt, 2–3 everyday scenes, and items with brand, price and a link.
- **Links:** they open the retailer's own site search for that exact product (verified per retailer). Where a retailer blocks bots, they open a Google Shopping search instead.
- **Prices:** approximate list prices, December 2026. The 133 newer looks and all budget/premium versions were written by Claude from the style archetypes, so their products are real brands and plausible product names rather than individually verified listings; the store search link still finds the closest match.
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
- `src/main.tsx`: app shell, Saved grid, You/profile
- `src/sheet.tsx`: shop sheet (tiers, Save/Share, realism rating)
- `worker/index.ts`: API, storage, queue consumer entry
- `worker/pipeline.ts`: background generation: reserve cards, starter pack and top-up, spend guards, render + resize
- `worker/gen.ts`: prompt builder, OpenRouter + Runpod providers, person analysis
- `worker/recommend.ts`: taste model and diversity
- `worker/retailers.ts`: shop links and affiliate tags
- `catalog/looks.json`: the looks and products (three tiers)
- `catalog/retailers.json`: stores, tiers and search URLs
- `catalog/poses.json`: pose descriptions from your reference photos (empty until you run `describe_poses.py`)
- `scripts/`: `expand_catalog.py`, `describe_poses.py`, `export_ratings.py`
