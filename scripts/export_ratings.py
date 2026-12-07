#!/usr/bin/env python3
"""Download every "looks real / looks off" rating with its image and prompt.

    python3 scripts/export_ratings.py ratings-export        # from the live database
    python3 scripts/export_ratings.py ratings-export --local

Writes <folder>/ratings.jsonl (one rating per line: verdict, reasons, note, prompt,
model, look, image file name) and <folder>/images/<image_id>.webp. This is the
starting dataset for training a photo-quality (reward) model.
Needs a logged-in wrangler (npx wrangler login).
"""
import json, pathlib, subprocess, sys

IMAGES_NS = '14faf1e6231a47479febd75b23085e96'


def wrangler(*args) -> bytes:
    return subprocess.run(['npx', 'wrangler', *args], check=True, capture_output=True).stdout


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    out = pathlib.Path(sys.argv[1]); (out / 'images').mkdir(parents=True, exist_ok=True)
    where = '--local' if '--local' in sys.argv else '--remote'
    rows = json.loads(wrangler('d1', 'execute', 'drape', where, '--json', '--command',
                               'SELECT * FROM ratings ORDER BY created_at'))[0]['results']
    with open(out / 'ratings.jsonl', 'w') as f:
        for r in rows:
            img = None
            if r.get('image_id'):
                try:
                    data = wrangler('kv', 'key', 'get', r['image_id'], '--namespace-id', IMAGES_NS, where)
                    img = f"{r['image_id']}.webp"
                    (out / 'images' / img).write_bytes(data)
                except subprocess.CalledProcessError:
                    pass
            f.write(json.dumps({'verdict': r['verdict'], 'reasons': json.loads(r['reasons'] or '[]'), 'note': r['note'],
                                'look': r['look_id'], 'model': r['model'], 'prompt': r['prompt'], 'image': img,
                                'created_at': r['created_at']}) + '\n')
    real = sum(r['verdict'] == 'real' for r in rows)
    print(f'{len(rows)} ratings ({real} real, {len(rows) - real} off) -> {out}')


if __name__ == '__main__':
    main()
