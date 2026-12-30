import test from 'node:test';
import assert from 'node:assert/strict';
import { UploadEngine } from '../src/upload-engine.js';
import { ApiError } from '../src/amazon-api.js';

function makeFileEntry(name, size = 1000, relativePath = '') {
  const bytes = new Uint8Array(size);
  const blob = new Blob([bytes]);
  blob.name = name;
  return {
    file: blob,
    name,
    relativePath,
    fullPath: relativePath ? `${relativePath}/${name}` : name,
    size,
  };
}

test('UploadEngine runs up to configured concurrency in parallel', async () => {
  let inFlight = 0;
  let peak = 0;
  const uploaded = [];

  const mockClient = {
    rootNode: { id: 'root-1' },
    async findExistingByMd5() {
      return null;
    },
    async uploadFile({ file, onProgress }) {
      inFlight++;
      peak = Math.max(peak, inFlight);
      onProgress?.(file.size / 2, file.size);
      await new Promise((r) => setTimeout(r, 25));
      onProgress?.(file.size, file.size);
      inFlight--;
      uploaded.push(file.name);
      return { status: 'uploaded', nodeId: `node-${file.name}` };
    },
  };

  let finishedSummary = null;
  const engine = new UploadEngine({
    client: mockClient,
    concurrency: 6,
    skipDuplicates: true,
    md5Fn: async (f) => `md5-${f.name}`,
    onEvent: (ev) => {
      if (ev.type === 'finished') finishedSummary = ev.summary;
    },
  });

  const entries = Array.from({ length: 18 }, (_, i) => makeFileEntry(`img_${i}.jpg`, 2048));
  engine.addFiles(entries);
  engine.start();

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finishedSummary) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  assert.equal(peak, 6, `expected peak concurrency 6, got ${peak}`);
  assert.equal(uploaded.length, 18);
  assert.equal(finishedSummary.done, 18);
  assert.equal(finishedSummary.failed, 0);
  assert.equal(finishedSummary.progress, 1);
  engine.destroy();
});

test('UploadEngine skips duplicates via MD5 check and adds both new & existing to album', async () => {
  const albumAdded = [];
  const uploadedNames = [];

  const mockClient = {
    rootNode: { id: 'root-1' },
    async findExistingByMd5(md5) {
      return md5 === 'md5-dup.jpg' ? 'existing-node-99' : null;
    },
    async uploadFile({ file }) {
      uploadedNames.push(file.name);
      if (file.name === 'conflict.jpg') {
        return { status: 'duplicate', nodeId: 'conflict-node-88' };
      }
      return { status: 'uploaded', nodeId: `new-${file.name}` };
    },
    async addToAlbum(albumId, ids) {
      albumAdded.push({ albumId, ids });
    },
  };

  let finished = false;
  const engine = new UploadEngine({
    client: mockClient,
    concurrency: 4,
    skipDuplicates: true,
    albumId: 'album-xyz',
    md5Fn: async (f) => `md5-${f.name}`,
    onEvent: (ev) => {
      if (ev.type === 'finished') finished = true;
    },
  });

  engine.addFiles([
    makeFileEntry('new1.jpg', 500),
    makeFileEntry('dup.jpg', 500),
    makeFileEntry('conflict.jpg', 500),
  ]);
  engine.start();

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finished) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  const snap = engine.getSnapshot();
  assert.deepEqual(uploadedNames.sort(), ['conflict.jpg', 'new1.jpg']);
  assert.equal(snap.done, 1);
  assert.equal(snap.skipped, 2);
  assert.equal(snap.failed, 0);

  const allAdded = albumAdded.flatMap((x) => x.ids).sort();
  assert.deepEqual(allAdded, ['conflict-node-88', 'existing-node-99', 'new-new1.jpg']);
  engine.destroy();
});

test('UploadEngine retries retryable errors and supports retryFailed', async () => {
  const attempts = new Map();

  const mockClient = {
    rootNode: { id: 'root-1' },
    async findExistingByMd5() {
      return null;
    },
    async uploadFile({ file }) {
      const n = (attempts.get(file.name) || 0) + 1;
      attempts.set(file.name, n);
      if (file.name === 'flaky.jpg' && n === 1) {
        throw new ApiError('Server busy', { status: 503, retryable: true });
      }
      if (file.name === 'bad.jpg' && n === 1) {
        throw new ApiError('Bad Request', { status: 400, retryable: false });
      }
      return { status: 'uploaded', nodeId: `ok-${file.name}` };
    },
  };

  let finishCount = 0;
  const engine = new UploadEngine({
    client: mockClient,
    concurrency: 2,
    skipDuplicates: false,
    maxRetries: 2,
    md5Fn: async (f) => `md5-${f.name}`,
    onEvent: (ev) => {
      if (ev.type === 'finished') finishCount++;
    },
  });

  engine.addFiles([makeFileEntry('flaky.jpg', 100), makeFileEntry('bad.jpg', 100)]);
  engine.start();

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finishCount >= 1) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  let snap = engine.getSnapshot();
  assert.equal(snap.done, 1);
  assert.equal(snap.failed, 1);
  assert.equal(attempts.get('flaky.jpg'), 2);

  // Retry failed item (second attempt succeeds)
  engine.retryFailed();
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finishCount >= 2) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  snap = engine.getSnapshot();
  assert.equal(snap.done, 2);
  assert.equal(snap.failed, 0);
  engine.destroy();
});

test('UploadEngine pauses cleanly without crashing if client disconnects mid-hash', async () => {
  let releaseHash;
  const mockClient = {
    rootNode: { id: 'root-1' },
    async findExistingByMd5() {
      return null;
    },
    async uploadFile({ file }) {
      return { status: 'uploaded', nodeId: `ok-${file.name}` };
    },
  };

  let finished = false;
  const engine = new UploadEngine({
    client: mockClient,
    concurrency: 2,
    skipDuplicates: true,
    md5Fn: () =>
      new Promise((resolve) => {
        releaseHash = () => resolve('md5-delayed');
      }),
    onEvent: (ev) => {
      if (ev.type === 'finished') finished = true;
    },
  });

  engine.addFiles([makeFileEntry('slow.arw', 512)]);
  engine.start();

  await new Promise((r) => setTimeout(r, 15));
  // Disconnect client while hashing is still in flight
  engine.setClient(null);
  releaseHash();
  await new Promise((r) => setTimeout(r, 20));

  let snap = engine.getSnapshot();
  assert.equal(snap.paused, true);
  assert.equal(snap.queued, 1);
  assert.equal(snap.failed, 0);

  // Reconnect and resume
  engine.setClient(mockClient);
  engine.resume();
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finished) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  snap = engine.getSnapshot();
  assert.equal(snap.done, 1);
  assert.equal(snap.failed, 0);
  engine.destroy();
});

test('UploadEngine resets previous completed batch metrics when adding new files after finish', async () => {
  const mockClient = {
    rootNode: { id: 'root-1' },
    async findExistingByMd5() {
      return null;
    },
    async uploadFile({ file, onProgress }) {
      onProgress?.(file.size, file.size);
      await new Promise((r) => setTimeout(r, 15));
      return { status: 'uploaded', nodeId: `node-${file.name}` };
    },
  };

  let finishCount = 0;
  const engine = new UploadEngine({
    client: mockClient,
    concurrency: 2,
    skipDuplicates: false,
    md5Fn: async (f) => `md5-${f.name}`,
    onEvent: (ev) => {
      if (ev.type === 'finished') finishCount++;
    },
  });

  // First run
  engine.addFiles([makeFileEntry('batch1.jpg', 1024)]);
  engine.start();
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finishCount >= 1) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  const firstSnap = engine.getSnapshot();
  assert.equal(firstSnap.done, 1);
  assert.ok(firstSnap.elapsedMs > 0);

  // Add second batch without calling clearAll()
  engine.addFiles([makeFileEntry('batch2.jpg', 2048)]);
  const queuedSnap = engine.getSnapshot();
  assert.equal(queuedSnap.total, 1);
  assert.equal(queuedSnap.done, 0);
  assert.equal(queuedSnap.elapsedMs, 0);
  assert.equal(queuedSnap.peakSpeedBps, 0);

  engine.start();
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (finishCount >= 2) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  const secondSnap = engine.getSnapshot();
  assert.equal(secondSnap.total, 1);
  assert.equal(secondSnap.done, 1);
  assert.equal(secondSnap.uploadedBytes, 2048);
  assert.deepEqual(engine.getUploadedNodeIds(), ['node-batch2.jpg']);
  engine.destroy();
});
