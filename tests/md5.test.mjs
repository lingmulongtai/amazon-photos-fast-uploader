import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { IncrementalMD5, md5Bytes, md5Blob } from '../src/md5.js';

const encoder = new TextEncoder();

test('RFC 1321 standard test vectors', () => {
  const vectors = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    [
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
      'd174ab98d277d9f5a5611c2c9f419d9f',
    ],
    [
      '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
      '57edf4a22be3c955ac49da2e2107b67a',
    ],
  ];

  for (const [input, expected] of vectors) {
    assert.equal(md5Bytes(encoder.encode(input)), expected, `failed for "${input}"`);
  }
});

test('IncrementalMD5 matches Node crypto across arbitrary chunk boundaries', () => {
  const buf = crypto.randomBytes(150_000);
  const expected = crypto.createHash('md5').update(buf).digest('hex');

  const hasher = new IncrementalMD5();
  const chunkSizes = [1, 7, 55, 64, 65, 1024, 4097, 32768];
  let offset = 0;
  let idx = 0;
  while (offset < buf.length) {
    const step = chunkSizes[idx++ % chunkSizes.length];
    hasher.update(buf.subarray(offset, offset + step));
    offset += step;
  }

  assert.equal(hasher.digestHex(), expected);
});

test('md5Blob matches Node crypto for multi-chunk Blob', async () => {
  const buf = crypto.randomBytes(200_000);
  const expected = crypto.createHash('md5').update(buf).digest('hex');
  const blob = new Blob([buf]);
  const actual = await md5Blob(blob, 32 * 1024);
  assert.equal(actual, expected);
});
