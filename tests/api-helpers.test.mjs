import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AmazonPhotosClient,
  MAX_ALBUM_BATCH_SIZE,
  MAX_TRASH_BATCH_SIZE,
  parsePageConfig,
  extractNodeId,
  isRetryableStatus,
} from '../src/amazon-api.js';
import { shouldIgnorePath } from '../src/file-scanner.js';

test('parsePageConfig extracts applicationId and endpoints from HTML', () => {
  const sampleHtml = `
    <script>
      window.__CONFIG__ = {
        "applicationId": "YW16bjEuYXBwbGljYXRpb24uMTIzNA==",
        "uploadServiceEndpoint": "https:\\/\\/upload-photos.amazon.co.jp",
        "proxyServiceEndpoint": "https:\\u002F\\u002Fcontent-na.drive.amazonaws.com\\u002Fcdproxy\\u002Fdrive\\u002Fv1"
      };
    </script>
  `;
  const cfg = parsePageConfig(sampleHtml);
  assert.equal(cfg.applicationId, 'YW16bjEuYXBwbGljYXRpb24uMTIzNA==');
  assert.equal(cfg.uploadServiceEndpoint, 'https://upload-photos.amazon.co.jp');
  assert.equal(cfg.proxyServiceEndpoint, 'https://content-na.drive.amazonaws.com/cdproxy/drive/v1');
});

test('extractNodeId handles standard and conflict payloads', () => {
  assert.equal(extractNodeId({ id: 'abc123' }), 'abc123');
  assert.equal(extractNodeId({ info: { nodeId: 'dup456' } }), 'dup456');
  assert.equal(extractNodeId({ nodeId: 'n789' }), 'n789');
  assert.equal(extractNodeId(null), null);
});

test('isRetryableStatus classifies HTTP statuses accurately', () => {
  assert.equal(isRetryableStatus(0), true);
  assert.equal(isRetryableStatus(408), true);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(400), false);
  assert.equal(isRetryableStatus(401), false);
  assert.equal(isRetryableStatus(403), false);
  assert.equal(isRetryableStatus(409), false);
});

test('shouldIgnorePath filters macOS and Windows metadata files', () => {
  assert.equal(shouldIgnorePath('.DS_Store'), true);
  assert.equal(shouldIgnorePath('._IMG_0001.CR3'), true);
  assert.equal(shouldIgnorePath('Thumbs.db'), true);
  assert.equal(shouldIgnorePath('IMG_0001.ARW', '__MACOSX/IMG_0001.ARW'), true);
  assert.equal(shouldIgnorePath('IMG_0001.ARW', '2026-12/IMG_0001.ARW'), false);
});

test('addToAlbum chunks nodeIds into batches of at most 25', async () => {
  const client = new AmazonPhotosClient({ domain: 'co.jp', sessionId: 'sid-1' });
  const sentChunks = [];
  client._fetchJson = async (_url, options) => {
    const parsed = JSON.parse(options.body);
    sentChunks.push(parsed.value);
    return { status: 200, data: {} };
  };

  const ids = Array.from({ length: 60 }, (_, i) => `node-${i}`);
  await client.addToAlbum('album-1', ids);

  assert.equal(MAX_ALBUM_BATCH_SIZE, 25);
  assert.deepEqual(
    sentChunks.map((c) => c.length),
    [25, 25, 10],
  );
  assert.equal(sentChunks.flat().length, 60);
});

test('trashNodes chunks nodeIds into batches of at most 25', async () => {
  const client = new AmazonPhotosClient({ domain: 'co.jp', sessionId: 'sid-1' });
  const sentChunks = [];
  client._fetchJson = async (url, options) => {
    assert.ok(url.endsWith('/drive/v1/trash'));
    assert.equal(options.method, 'PATCH');
    const parsed = JSON.parse(options.body);
    assert.equal(parsed.op, 'add');
    sentChunks.push(parsed.value);
    return { status: 200, data: {} };
  };

  const ids = Array.from({ length: 53 }, (_, i) => `trash-${i}`);
  const count = await client.trashNodes(ids);

  assert.equal(MAX_TRASH_BATCH_SIZE, 25);
  assert.equal(count, 53);
  assert.deepEqual(
    sentChunks.map((c) => c.length),
    [25, 25, 3],
  );
});
