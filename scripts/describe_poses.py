#!/usr/bin/env python3
"""Turn real, natural-looking photos of people into pose descriptions.

Drop example photos (the vibe you want: candid, standing / walking / sitting) into a
folder, then run:

    python3 scripts/describe_poses.py path/to/folder

A vision model describes each photo's pose, body language and expression in words,
and the result is merged into catalog/poses.json. Generation then mixes these
descriptions into its prompts. The photos themselves are never stored or sent to the
image model: tested Dec 2026, attaching a stranger's photo as a "pose reference"
barely changed Seedream's output, while words do. Costs about $0.0005 per photo.

Needs OPENROUTER_API_KEY in the environment (or a proxy that injects it).
"""
import base64, json, os, sys, urllib.request, pathlib, hashlib

MODEL = os.environ.get('VISION_MODEL', 'google/gemini-3.5-flash-lite')
OUT = pathlib.Path(__file__).resolve().parent.parent / 'catalog' / 'poses.json'

ASK = """Look at this photo of a person. Describe ONLY how they are posed and what their face is doing, so another photo of a different person could copy the same natural, candid feel.
Ignore their identity, gender, age, clothes, hair and the location.
Answer with JSON only:
{"usable": true|false,            // false if it's a selfie, a group shot, a heavily posed studio shot, or no person is clearly visible
 "posture": "standing"|"walking"|"sitting",
 "body": "...",                   // 8-25 words: stance, weight, arms/hands, head angle, relation to the camera. e.g. "walking past the camera in profile, hands in jacket pockets, head turned slightly toward the lens"
 "face": "...",                   // 6-20 words: gaze direction and expression, precise about the mouth (closed, no smile / faint smile / laughing). e.g. "looking off to the left, mouth closed, calm neutral expression"
 "smile": "none"|"faint"|"smile"|"laugh"}"""


def describe(path: pathlib.Path) -> dict | None:
    mime = 'image/png' if path.suffix.lower() == '.png' else 'image/jpeg'
    b64 = base64.b64encode(path.read_bytes()).decode()
    body = {
        'model': MODEL,
        'response_format': {'type': 'json_object'},
        'messages': [{'role': 'user', 'content': [
            {'type': 'text', 'text': ASK},
            {'type': 'image_url', 'image_url': {'url': f'data:{mime};base64,{b64}'}},
        ]}],
    }
    req = urllib.request.Request(
        'https://openrouter.ai/api/v1/chat/completions', data=json.dumps(body).encode(),
        headers={'content-type': 'application/json',
                 'authorization': f"Bearer {os.environ.get('OPENROUTER_API_KEY', 'proxy')}"})
    d = json.load(urllib.request.urlopen(req, timeout=120))
    text = d['choices'][0]['message']['content'].strip().removeprefix('```json').removesuffix('```')
    return json.loads(text)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    folder = pathlib.Path(sys.argv[1])
    have = json.loads(OUT.read_text()) if OUT.exists() else []
    seen = {p['source'] for p in have}
    added = 0
    for f in sorted(folder.iterdir()):
        if f.suffix.lower() not in ('.jpg', '.jpeg', '.png'):
            continue
        key = hashlib.sha1(f.read_bytes()).hexdigest()[:12]
        if key in seen:
            continue
        try:
            r = describe(f)
        except Exception as e:  # keep going; report at the end
            print(f'{f.name}: failed ({e})')
            continue
        if not r or not r.get('usable') or r.get('posture') not in ('standing', 'walking', 'sitting'):
            print(f'{f.name}: skipped (not usable)')
            continue
        have.append({'source': key, 'posture': r['posture'], 'body': r['body'].strip().rstrip('.'),
                     'face': r['face'].strip().rstrip('.'), 'smile': r.get('smile', 'none')})
        seen.add(key)
        added += 1
        print(f"{f.name}: {r['posture']} | {r['body']} | {r['face']}")
    OUT.write_text(json.dumps(have, indent=1) + '\n')
    print(f'added {added}, total {len(have)} -> {OUT}')


if __name__ == '__main__':
    main()
