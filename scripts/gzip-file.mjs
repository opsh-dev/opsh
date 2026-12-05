#!/usr/bin/env node
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

const [source, destination] = process.argv.slice(2);
if (!source || !destination) {
  console.error('usage: node scripts/gzip-file.mjs <source> <destination>');
  process.exit(1);
}

await pipeline(createReadStream(source), createGzip({ level: 9 }), createWriteStream(destination));
