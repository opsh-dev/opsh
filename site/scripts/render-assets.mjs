import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.resolve(here, '../../docs/assets');

const files = ['terminal-mock', 'social-preview'];

for (const name of files) {
  const source = path.join(assets, `${name}.svg`);
  const target = path.join(assets, `${name}.png`);
  await sharp(source).png().toFile(target);
  process.stdout.write(`rendered ${path.relative(process.cwd(), target)}\n`);
}
