// Upload dist/ to the STATIC KV namespace (local or remote).
// Usage: node scripts/upload-static.mjs [--local]
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

const local = process.argv.includes('--local');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk('dist');
const entries = files.map((f) => ({ key: relative('dist', f).split('\\').join('/'), value: readFileSync(f).toString('base64'), base64: true }));
mkdirSync('.wrangler', { recursive: true });
// KV bulk requests are capped at 100 MB; split to be safe.
let batch = [], size = 0, n = 0;
const flush = () => {
  if (!batch.length) return;
  const file = `.wrangler/static-${n++}.json`;
  writeFileSync(file, JSON.stringify(batch));
  execFileSync('npx', ['wrangler', 'kv', 'bulk', 'put', file, '--binding', 'STATIC', local ? '--local' : '--remote'], { stdio: 'inherit' });
  batch = []; size = 0;
};
for (const e of entries) {
  if (size + e.value.length > 40e6) flush();
  batch.push(e); size += e.value.length;
}
flush();
console.log(`uploaded ${entries.length} files to STATIC (${local ? 'local' : 'remote'})`);
