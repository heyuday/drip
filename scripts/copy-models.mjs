// Copy only the face models we use (~9 MB) into the build output / public dir.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const src = 'node_modules/@vladmandic/human/models';
const targets = process.argv[2] ? [process.argv[2]] : ['dist/models'];
for (const dst of targets) {
  mkdirSync(dst, { recursive: true });
  for (const m of ['blazeface', 'facemesh', 'faceres']) {
    for (const ext of ['json', 'bin']) cpSync(`${src}/${m}.${ext}`, `${dst}/${m}.${ext}`);
  }
  console.log('models ->', dst, existsSync(`${dst}/faceres.bin`));
}
