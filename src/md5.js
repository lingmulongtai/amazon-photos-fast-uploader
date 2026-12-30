// Pure-JS incremental MD5 (RFC 1321) for fast chunked file hashing without external dependencies.

const S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export class IncrementalMD5 {
  constructor() {
    this.a = 0x67452301;
    this.b = 0xefcdab89;
    this.c = 0x98badcfe;
    this.d = 0x10325476;
    this.buffer = new Uint8Array(64);
    this.bufferLen = 0;
    this.totalBytes = 0;
    this.words = new Uint32Array(16);
  }

  _compress(block, offset) {
    const M = this.words;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      M[i] =
        block[j] |
        (block[j + 1] << 8) |
        (block[j + 2] << 16) |
        (block[j + 3] << 24);
    }

    let a = this.a;
    let b = this.b;
    let c = this.c;
    let d = this.d;

    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }

      const sum = (a + f + K[i] + M[g]) | 0;
      const shift = S[i];
      const rotated = (sum << shift) | (sum >>> (32 - shift));
      a = d;
      d = c;
      c = b;
      b = (b + rotated) | 0;
    }

    this.a = (this.a + a) | 0;
    this.b = (this.b + b) | 0;
    this.c = (this.c + c) | 0;
    this.d = (this.d + d) | 0;
  }

  update(input) {
    const data = input instanceof Uint8Array ? input : new Uint8Array(input);
    const len = data.length;
    if (len === 0) return this;

    this.totalBytes += len;
    let offset = 0;

    if (this.bufferLen > 0) {
      const need = 64 - this.bufferLen;
      if (len < need) {
        this.buffer.set(data, this.bufferLen);
        this.bufferLen += len;
        return this;
      }
      this.buffer.set(data.subarray(0, need), this.bufferLen);
      this._compress(this.buffer, 0);
      this.bufferLen = 0;
      offset = need;
    }

    while (offset + 64 <= len) {
      this._compress(data, offset);
      offset += 64;
    }

    if (offset < len) {
      this.buffer.set(data.subarray(offset), 0);
      this.bufferLen = len - offset;
    }

    return this;
  }

  digestHex() {
    const padBlock = new Uint8Array(128);
    padBlock.set(this.buffer.subarray(0, this.bufferLen), 0);
    padBlock[this.bufferLen] = 0x80;

    const totalLen = this.bufferLen < 56 ? 64 : 128;
    const bitLenLow = (this.totalBytes * 8) >>> 0;
    const bitLenHigh = Math.floor((this.totalBytes * 8) / 0x100000000) >>> 0;

    const view = new DataView(padBlock.buffer);
    view.setUint32(totalLen - 8, bitLenLow, true);
    view.setUint32(totalLen - 4, bitLenHigh, true);

    this._compress(padBlock, 0);
    if (totalLen === 128) {
      this._compress(padBlock, 64);
    }

    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, this.a >>> 0, true);
    outView.setUint32(4, this.b >>> 0, true);
    outView.setUint32(8, this.c >>> 0, true);
    outView.setUint32(12, this.d >>> 0, true);

    let hex = '';
    for (let i = 0; i < 16; i++) {
      hex += HEX[out[i]];
    }
    return hex;
  }
}

export function md5Bytes(bytes) {
  return new IncrementalMD5().update(bytes).digestHex();
}

export async function md5Blob(blob, chunkSize = 2 * 1024 * 1024) {
  const hasher = new IncrementalMD5();
  let offset = 0;
  while (offset < blob.size) {
    const slice = blob.slice(offset, offset + chunkSize);
    const buf = await slice.arrayBuffer();
    hasher.update(new Uint8Array(buf));
    offset += chunkSize;
  }
  return hasher.digestHex();
}
