#!/usr/bin/env node
/**
 * Generate a valid high-resolution ~25 MB JPEG benchmark dataset with unique MD5 per file.
 * Usage:
 *   node scripts/generate-bench-dataset.mjs --out ~/Projects/ap-bench-dataset/bench-2.5gb --count 100
 *   node scripts/generate-bench-dataset.mjs --out ~/Projects/ap-bench-dataset/bench-20gb --count 800
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const args = { out: '', count: 100, base: '', width: 5600, height: 3736 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') args.out = argv[++i];
    else if (a === '--count') args.count = Number(argv[++i]);
    else if (a === '--base') args.base = argv[++i];
    else if (a === '--width') args.width = Number(argv[++i]);
    else if (a === '--height') args.height = Number(argv[++i]);
  }
  if (!args.out || !Number.isInteger(args.count) || args.count <= 0) {
    console.error('Usage: node scripts/generate-bench-dataset.mjs --out <dir> --count <N> [--base <jpeg>]');
    process.exit(1);
  }
  return args;
}

function makeComSegment(tag) {
  const payload = Buffer.from(tag, 'ascii');
  const len = payload.length + 2;
  const header = Buffer.from([0xff, 0xfe, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.concat([header, payload]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });

  let basePath = args.base ? path.resolve(args.base) : '';
  let createdTempBase = false;
  if (!basePath || !fs.existsSync(basePath)) {
    basePath = path.join(outDir, '_base_tmp.jpg');
    createdTempBase = true;
    console.log(`Generating ~25 MB base JPEG (${args.width}x${args.height}) via ffmpeg...`);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        `nullsrc=s=${args.width}x${args.height},geq=random(1)*255:128+(random(2)-0.5)*180:128+(random(3)-0.5)*180`,
        '-frames:v',
        '1',
        '-q:v',
        '1',
        '-qmin',
        '1',
        '-qmax',
        '1',
        basePath,
      ],
      { stdio: 'inherit' },
    );
  }

  const baseBuf = fs.readFileSync(basePath);
  if (baseBuf[0] !== 0xff || baseBuf[1] !== 0xd8) {
    throw new Error('Base file is not a valid JPEG (missing SOI 0xFFD8)');
  }

  const soi = baseBuf.subarray(0, 2);
  const rest = baseBuf.subarray(2);
  const runId = crypto.randomBytes(6).toString('hex');
  const t0 = Date.now();
  let totalBytes = 0;

  for (let i = 1; i <= args.count; i++) {
    const idx = String(i).padStart(4, '0');
    const com = makeComSegment(`AP-BENCH-${runId}-${idx}`);
    const outFile = path.join(outDir, `BENCH_${idx}.jpg`);
    const fd = fs.openSync(outFile, 'w');
    try {
      fs.writeSync(fd, soi);
      fs.writeSync(fd, com);
      fs.writeSync(fd, rest);
    } finally {
      fs.closeSync(fd);
    }
    totalBytes += soi.length + com.length + rest.length;
    if (i % 100 === 0 || i === args.count) {
      process.stdout.write(`\rGenerated ${i}/${args.count} files (${(totalBytes / 1024 ** 3).toFixed(2)} GiB)`);
    }
  }

  if (createdTempBase) {
    fs.unlinkSync(basePath);
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nDone in ${sec}s -> ${outDir}`);
}

main();
