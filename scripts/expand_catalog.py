#!/usr/bin/env python3
"""Grow catalog/looks.json cheaply with a text model.

  python3 scripts/expand_catalog.py tiers   # add budget + premium versions of every look's pieces
  python3 scripts/expand_catalog.py new     # add new looks across the style archetypes below
  python3 scripts/expand_catalog.py new --only "techwear,y2k"

Variety comes from a grid of style archetypes x gender, with the existing titles
passed in so nothing repeats. Every look gets three price tiers of the *same*
garments (same kinds, colors and silhouettes), so one generated photo works for
any budget. Output is validated (kinds, categories, seasons, store ids, prices,
tier ordering) before it's written. Costs roughly $2-4 for ~150 looks with Sonnet.

Needs OPENROUTER_API_KEY in the environment (or a proxy that injects it).
"""
import json, os, re, sys, pathlib, urllib.request, concurrent.futures as cf, threading

ROOT = pathlib.Path(__file__).resolve().parent.parent
LOOKS = ROOT / 'catalog' / 'looks.json'
STORES = json.loads((ROOT / 'catalog' / 'retailers.json').read_text())['stores']
MODEL = os.environ.get('CATALOG_MODEL', 'anthropic/claude-sonnet-5.5')

KINDS = {'top', 'bottom', 'outerwear', 'suit', 'dress', 'shoes', 'hat', 'eyewear', 'accessory', 'bag'}
CATS = ['formal', 'smart-casual', 'casual', 'streetwear', 'iconic', 'date-night', 'office', 'outdoor', 'athleisure', 'vacation']
SEASONS = ['summer', 'winter', 'spring', 'fall']
STORE_IDS = {s['id'] for s in STORES} | {'google'}
BY_TIER = {t: [s['id'] for s in STORES if s['tier'] == t] for t in ('budget', 'mid', 'premium')}

# (archetype, hint, genders)
ARCHETYPES = [
    ('quiet luxury', 'old-money neutrals, fine knits, tailored trousers, loafers', 'mw'),
    ('scandinavian minimal', 'clean lines, muted palette, wool coats, white sneakers', 'mw'),
    ('japanese americana', 'selvedge denim, chore coats, workwear layering', 'mw'),
    ('gorpcore', 'technical shells, fleece, trail shoes worn in the city', 'mw'),
    ('techwear', 'black technical fabrics, cargo trousers, straps, utility', 'mw'),
    ('90s skate', 'baggy jeans, graphic tees, flannels, skate shoes', 'mw'),
    ('y2k', 'low-rise, baby tees, tinted sunglasses, platform sneakers', 'w'),
    ('dark academia', 'tweed, corduroy, turtlenecks, brogues, wool', 'mw'),
    ('prep / ivy', 'oxford shirts, cable knits, chinos, boat shoes, blazers', 'mw'),
    ('mediterranean summer', 'linen sets, open collars, espadrilles, straw hats', 'mw'),
    ('western americana', 'denim on denim, pearl snaps, suede, cowboy boots', 'mw'),
    ('70s retro', 'flares, suede, earth tones, wide collars', 'mw'),
    ('rocker', 'leather jackets, black denim, boots, band tees', 'mw'),
    ('modern tailoring', 'relaxed suits, knit polos under blazers, loafers', 'mw'),
    ('black tie and wedding guest', 'tuxedos, gowns, cocktail suits, dress shoes', 'mw'),
    ('clean athleisure', 'matching sets, premium sweats, clean runners', 'mw'),
    ('run club', 'running shorts, tech tees, running shoes, caps', 'mw'),
    ('ski and apres', 'puffers, fleece, snow boots, beanies', 'mw'),
    ('safari utility', 'khaki, field jackets, cargo, desert boots', 'mw'),
    ('coastal linen', 'breezy linen, neutral palette, sandals', 'w'),
    ('french girl', 'breton stripes, straight jeans, ballet flats, trench', 'w'),
    ('creative office', 'unstructured blazers, knit ties, wide trousers', 'mw'),
    ('cozy knitwear', 'chunky knits, cords, boots, scarves', 'mw'),
    ('rainy day city', 'trench or rain jacket, waterproof boots, umbrella-ready', 'mw'),
    ('festival', 'bold prints, crochet, sunglasses, boots or sandals', 'mw'),
    ('tennis and golf club', 'polos, pleated skirts or shorts, cable knits, court shoes', 'mw'),
    ('all black', 'monochrome black, textures, sleek boots', 'mw'),
    ('bold color', 'color-blocking, saturated knits, statement pieces', 'mw'),
    ('boho', 'flowy maxi dresses, suede, layered jewelry', 'w'),
    ('mod 60s', 'slim suits, shift dresses, chelsea boots, polo knits', 'mw'),
    ('90s grunge', 'flannel, ripped denim, slip dresses, combat boots', 'mw'),
    ('soft romantic', 'puff sleeves, floral midi dresses, cardigans', 'w'),
    ('capsule neutrals', 'versatile basics in beige, grey, navy, white', 'mw'),
    ('90s hip-hop', 'oversized denim, jerseys, puffers, fresh sneakers', 'mw'),
    ('surf', 'boardshorts, washed tees, overshirts, slides', 'mw'),
    ('countryside', 'quilted jackets, wellies, wool, cords', 'mw'),
    ('cocktail party', 'velvet, satin, sharp evening wear', 'mw'),
    ('pop-culture icons', 'recognizable looks from film, TV and music icons; set inspo to the character/person and film/show', 'mw'),
]

lock = threading.Lock()
spent = [0.0]


def chat(prompt: str, max_tokens=20000) -> str:
    # Keep hidden reasoning small, or it eats the whole token budget and the reply is empty.
    body = {'model': MODEL, 'max_tokens': max_tokens, 'temperature': 0.9,
            'reasoning': {'effort': 'low', 'exclude': True},
            'messages': [{'role': 'user', 'content': prompt}]}
    req = urllib.request.Request(
        'https://openrouter.ai/api/v1/chat/completions', data=json.dumps(body).encode(),
        headers={'content-type': 'application/json',
                 'authorization': f"Bearer {os.environ.get('OPENROUTER_API_KEY', 'proxy')}"})
    d = json.load(urllib.request.urlopen(req, timeout=600))
    with lock:
        spent[0] += float(d.get('usage', {}).get('cost') or 0)
    text = d['choices'][0]['message'].get('content') or ''
    if not text.strip():
        raise ValueError(f"empty reply (finish_reason={d['choices'][0].get('finish_reason')})")
    return text


def parse_json(text: str):
    m = re.search(r'```(?:json)?\s*(.*?)```', text, re.S)
    if m:
        text = m.group(1)
    starts = [i for i in (text.find('['), text.find('{')) if i >= 0]
    if not starts:
        raise ValueError(f'no JSON in reply: {text[:120]!r}')
    obj, _ = json.JSONDecoder().raw_decode(text[min(starts):])
    return obj


STORE_GUIDE = f"""Stores (use these ids in "store"):
- budget: {', '.join(BY_TIER['budget'])}
- mid: {', '.join(BY_TIER['mid'])}
- premium: {', '.join(BY_TIER['premium'])} (ssense_men for menswear, ssense_women for womenswear)
- "google" only if a specific brand you want has no store above."""

ITEM_RULES = """Item rules:
- {"kind": one of top|bottom|outerwear|suit|dress|shoes|hat|eyewear|accessory|bag, "name": "...", "brand": "...", "store": "<store id>", "price": <USD number>}
- Use a real product name when you are confident it exists (e.g. "Uniqlo U Crew Neck T-Shirt", "Levi's 501 Original Fit Jeans"); otherwise a plain descriptive name a store would list (e.g. "Relaxed Linen Camp-Collar Shirt"). Never invent model numbers.
- Approximate US list prices, late 2026.
- The three tiers are the SAME outfit at three budgets: same garment kinds, colors, fabrics and silhouettes, so one photo represents all three.
  * budget: whole look roughly under $180. Mostly Amazon (include at least one Amazon item), Uniqlo, H&M, Zara, Old Navy, Target, ASOS, Gap, Walmart.
  * mid: roughly $200-700. J.Crew, Abercrombie, Everlane, Banana Republic, Madewell, Levi's, Quince, Nordstrom Rack and brand stores.
  * premium: roughly $800+. Nordstrom, SSENSE, Farfetch and premium brand stores."""


def validate_items(items, tier, errs):
    out = []
    for it in items or []:
        try:
            k = it['kind']; name = str(it['name']).strip(); brand = str(it['brand']).strip()
            store = it.get('store') or 'google'; price = float(it['price'])
        except Exception:
            errs.append(f'{tier}: bad item {it}'); continue
        if k not in KINDS or not name or price <= 0:
            errs.append(f'{tier}: bad item {it}'); continue
        if store not in STORE_IDS:
            store = 'google'
        out.append({'kind': k, 'name': name, 'brand': brand, 'store': store, 'price': round(price, 2)})
    return out


def total(items):
    return sum(i['price'] for i in items)


def clean_prompt(text: str) -> str:
    # The person's own hair/face must win: drop any styling sentences.
    parts = re.split(r'(?<=[.!?])\s+', text.strip())
    keep = [x for x in parts if not re.match(r'(?i)\s*(hair|makeup|lips|nails|skin)\b', x)]
    return ' '.join(keep)


def validate_look(l, errs):
    need = ['title', 'gender', 'categories', 'seasons', 'outfit_prompt', 'scenes', 'tiers']
    if any(k not in l for k in need):
        errs.append(f"missing fields in {l.get('title')}"); return None
    if l['gender'] not in ('men', 'women'):
        errs.append(f"bad gender {l['title']}"); return None
    cats = [c for c in l['categories'] if c in CATS]
    seas = [s for s in l['seasons'] if s in SEASONS]
    if not cats or not seas:
        errs.append(f"bad cats/seasons {l['title']}"); return None
    tiers = {t: validate_items(l['tiers'].get(t), t, errs) for t in ('budget', 'mid', 'premium')}
    if any(len(v) < 2 for v in tiers.values()):
        errs.append(f"thin tiers {l['title']}"); return None
    if not (total(tiers['budget']) < total(tiers['mid']) < total(tiers['premium'])):
        errs.append(f"tier totals out of order {l['title']}: {[round(total(v)) for v in tiers.values()]}"); return None
    scenes = [s.strip().rstrip('.') for s in l['scenes'] if isinstance(s, str) and s.strip()][:3]
    if len(scenes) < 2 or len(l['outfit_prompt']) < 60:
        errs.append(f"thin prompt/scenes {l['title']}"); return None
    slug = re.sub(r'[^a-z0-9]+', '-', l['title'].lower()).strip('-')
    out = {'id': slug, 'title': l['title'].strip(), 'gender': l['gender'], 'categories': cats, 'seasons': seas,
           'outfit_prompt': clean_prompt(l['outfit_prompt']), 'scenes': scenes,
           'items': tiers['mid'], 'tiers': {'budget': tiers['budget'], 'premium': tiers['premium']}}
    if l.get('inspo'):
        out['inspo'] = str(l['inspo']).strip()
    return out


def gen_new(arch, hint, genders, existing_titles):
    want = []
    if 'm' in genders: want.append('2 menswear')
    if 'w' in genders: want.append('2 womenswear')
    prompt = f"""You are a sharp fashion stylist building a catalog for an app that shows people realistic photos of themselves in outfits, then links to buy each piece.

Create {' and '.join(want)} looks in the style archetype "{arch}" ({hint}). Each look must be clearly distinct from the others and from these existing looks: {', '.join(existing_titles)}.
Make them wearable and current, with varied colors and silhouettes (not all neutral, not all the same garment types).

Return JSON only: a list of looks, each:
{{"title": "2-4 word evocative name",
 "inspo": "only for pop-culture icons: who/what it's from, else omit",
 "gender": "men"|"women",
 "categories": 1-3 of {CATS},
 "seasons": 1-3 of {SEASONS},
 "outfit_prompt": "40-90 words, garment by garment: colors, fabrics, fit, how it's worn, plus shoes and any hat/eyewear/accessory. This text is given to an image model, so be visual and specific. Clothes and accessories ONLY: never describe hair, makeup, body, skin or face (the person's own look is kept).",
 "scenes": ["3 everyday real-world places with light/time of day, e.g. 'a neighborhood bakery counter on a bright morning'. Places only: no poses or actions. Vary them: not all streets."],
 "tiers": {{"budget": [items], "mid": [items], "premium": [items]}}}}

{ITEM_RULES}

{STORE_GUIDE}"""
    errs = []
    looks = []
    try:
        reply = parse_json(chat(prompt))
    except Exception as e:
        return [], [f'{arch}: {e}']
    for l in reply if isinstance(reply, list) else reply.get('looks', []):
        v = validate_look(l, errs)
        if v:
            v['style'] = arch
            looks.append(v)
    return looks, errs


def gen_tiers(look):
    prompt = f"""You are a sharp fashion stylist. This outfit is shown in a shopping app with a "mid" budget version of each piece:

Outfit: {look['outfit_prompt']}
Mid pieces: {json.dumps([{k: i[k] for k in ('kind', 'name', 'brand', 'price')} for i in look['items']])}

Give the SAME outfit (same garment kinds, colors, fabrics, silhouettes; one item per mid piece, same order) at a cheaper and a pricier budget.
Return JSON only: {{"budget": [items], "premium": [items]}}

{ITEM_RULES}

{STORE_GUIDE}"""
    errs = []
    d = parse_json(chat(prompt, 4000))
    b = validate_items(d.get('budget'), 'budget', errs)
    p = validate_items(d.get('premium'), 'premium', errs)
    mid = total(look['items'])
    if len(b) < 2 or len(p) < 2 or not (total(b) < mid < total(p)):
        errs.append(f"{look['id']}: tiers rejected ({round(total(b))} / {round(mid)} / {round(total(p))})")
        return None, errs
    return {'budget': b, 'premium': p}, errs


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    looks = json.loads(LOOKS.read_text())
    errs_all = []
    if mode == 'tiers':
        todo = [l for l in looks if 'tiers' not in l]
        with cf.ThreadPoolExecutor(8) as ex:
            for l, (t, errs) in zip(todo, ex.map(gen_tiers, todo)):
                errs_all += errs
                if t: l['tiers'] = t
    elif mode == 'new':
        only = None
        if '--only' in sys.argv:
            only = set(sys.argv[sys.argv.index('--only') + 1].split(','))
        titles = [l['title'] for l in looks]
        jobs = [a for a in ARCHETYPES if not only or a[0] in only]
        ids = {l['id'] for l in looks}
        with cf.ThreadPoolExecutor(8) as ex:
            futs = [ex.submit(gen_new, a, h, g, titles) for a, h, g in jobs]
            for f in futs:
                try:
                    new, errs = f.result()
                except Exception as e:
                    errs_all.append(f'job failed: {e}'); continue
                errs_all += errs
                for l in new:
                    base, n = l['id'], 2
                    while l['id'] in ids:
                        l['id'] = f'{base}-{n}'; n += 1
                    if l['title'].lower() in {t.lower() for t in titles}:
                        errs_all.append(f"duplicate title {l['title']}"); continue
                    ids.add(l['id']); titles.append(l['title']); looks.append(l)
    elif mode == 'styles':
        # Tag looks with their closest archetype (used for variety in the feed).
        names = [a for a, _, _ in ARCHETYPES]
        todo = [l for l in looks if 'style' not in l]
        for i in range(0, len(todo), 40):
            chunk = todo[i:i + 40]
            listing = '\n'.join(f"{l['id']}: {l['title']} - {l['outfit_prompt'][:220]}" for l in chunk)
            prompt = (f'Assign each outfit the single closest style from this list: {names}.\n'
                      f'Return JSON only: {{"<id>": "<style>", ...}}\n\n{listing}')
            global MODEL
            saved, MODEL = MODEL, 'anthropic/claude-haiku-5.5'
            try:
                tags = parse_json(chat(prompt, 8000))
            finally:
                MODEL = saved
            for l in chunk:
                if tags.get(l['id']) in names:
                    l['style'] = tags[l['id']]
                else:
                    errs_all.append(f"no style for {l['id']}")
    else:
        sys.exit(__doc__)
    LOOKS.write_text(json.dumps(looks, indent=1, ensure_ascii=False) + '\n')
    for e in errs_all: print('  !', e)
    print(f'{len(looks)} looks; {sum("tiers" in l for l in looks)} with tiers; spent ${spent[0]:.2f}')


if __name__ == '__main__':
    main()
