import { md5Blob } from './md5.js';
import { MAX_ALBUM_BATCH_SIZE } from './amazon-api.js';

function defaultHashPoolSize() {
  const cores = typeof globalThis.navigator?.hardwareConcurrency === 'number'
    ? globalThis.navigator.hardwareConcurrency
    : 4;
  return Math.min(8, Math.max(4, Math.floor(cores * 0.75)));
}

class HashWorkerPool {
  constructor(workerUrl, size = defaultHashPoolSize()) {
    this.workerUrl = workerUrl;
    this.size = size;
    this.workers = [];
    this.idle = [];
    this.queue = [];
    this.pending = new Map();
    this.nextId = 1;
    this.useWorkers = typeof Worker === 'function' && Boolean(workerUrl);
  }

  _ensureWorker() {
    if (this.idle.length > 0) return this.idle.pop();
    if (this.workers.length >= this.size) return null;

    const w = new Worker(this.workerUrl, { type: 'module' });
    w.onmessage = (event) => {
      const { id, ok, md5, error } = event.data || {};
      const entry = this.pending.get(id);
      this.pending.delete(id);
      this.idle.push(w);
      this._drain();
      if (!entry) return;
      if (ok) entry.resolve(md5);
      else entry.reject(new Error(error || 'MD5 worker error'));
    };
    w.onerror = (err) => {
      // Remove broken worker and reject any tasks waiting on it
      this.workers = this.workers.filter((x) => x !== w);
      this.idle = this.idle.filter((x) => x !== w);
      for (const [id, entry] of this.pending.entries()) {
        if (entry.worker === w) {
          this.pending.delete(id);
          entry.reject(new Error(err?.message || 'MD5 worker crashed'));
        }
      }
      this._drain();
    };
    this.workers.push(w);
    return w;
  }

  _drain() {
    while (this.queue.length > 0) {
      const worker = this._ensureWorker();
      if (!worker) return;
      const task = this.queue.shift();
      const id = this.nextId++;
      this.pending.set(id, { resolve: task.resolve, reject: task.reject, worker });
      worker.postMessage({ id, file: task.file });
    }
  }

  hash(file) {
    if (!this.useWorkers) {
      return md5Blob(file);
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ file, resolve, reject });
      this._drain();
    });
  }

  terminate() {
    for (const w of this.workers) {
      w.terminate();
    }
    this.workers = [];
    this.idle = [];
    this.queue = [];
    this.pending.clear();
  }
}

export class UploadEngine {
  constructor({
    client,
    concurrency = 8,
    skipDuplicates = true,
    preserveFolders = false,
    albumId = null,
    maxRetries = 4,
    workerUrl = null,
    md5Fn = null,
    onUpdate = () => {},
    onEvent = () => {},
  }) {
    this.client = client;
    this.concurrency = Math.max(1, Math.min(16, concurrency));
    this.skipDuplicates = skipDuplicates;
    this.preserveFolders = preserveFolders;
    this.albumId = albumId;
    this.maxRetries = maxRetries;
    this.onUpdate = onUpdate;
    this.onEvent = onEvent;

    this.hashPool = md5Fn ? null : new HashWorkerPool(workerUrl);
    this.md5Fn = md5Fn || ((file) => this.hashPool.hash(file));

    this.items = [];
    this.nextItemId = 1;
    this.running = false;
    this.paused = false;
    this.activeWorkers = 0;
    this.activeControllers = new Map();
    this.pendingAlbumNodeIds = [];
    this.albumFlushInFlight = null;

    // Speed sampling (3s sliding window) & accurate benchmark timing
    this.speedSamples = [];
    this.lastEmitTs = 0;
    this.emitTimer = null;
    this.activeRunStartedAt = null;
    this.accumulatedActiveMs = 0;
    this.peakSpeedBps = 0;
  }

  setClient(client) {
    this.client = client;
    if (!client && this.running && !this.paused) {
      this.pause();
    }
  }

  setConcurrency(n) {
    this.concurrency = Math.max(1, Math.min(16, Number(n) || 8));
    if (this.running && !this.paused) {
      this._pump();
    }
    this._scheduleUpdate(true);
  }

  setOptions({ skipDuplicates, preserveFolders, albumId }) {
    if (typeof skipDuplicates === 'boolean') this.skipDuplicates = skipDuplicates;
    if (typeof preserveFolders === 'boolean') this.preserveFolders = preserveFolders;
    if (albumId !== undefined) this.albumId = albumId;
  }

  addFiles(scannedEntries) {
    if (
      Array.isArray(scannedEntries) &&
      scannedEntries.length > 0 &&
      !this.running &&
      !this.paused &&
      this.items.length > 0 &&
      this.items.every((it) => it.status === 'done' || it.status === 'skipped')
    ) {
      // Previous batch finished cleanly: start fresh so metrics & trash scope don't mix across runs
      this.items = [];
      this.pendingAlbumNodeIds = [];
      this.speedSamples = [];
      this.activeRunStartedAt = null;
      this.accumulatedActiveMs = 0;
      this.peakSpeedBps = 0;
    }

    const existingKeys = new Set(
      this.items
        .filter((it) => it.status === 'queued' || it.status === 'hashing' || it.status === 'uploading')
        .map((it) => `${it.fullPath}:${it.size}`),
    );

    const added = [];
    for (const entry of scannedEntries) {
      const key = `${entry.fullPath}:${entry.size}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);

      const item = {
        id: this.nextItemId++,
        file: entry.file,
        name: entry.name,
        relativePath: entry.relativePath || '',
        fullPath: entry.fullPath || entry.name,
        size: entry.size,
        loaded: 0,
        status: 'queued', // queued | hashing | uploading | done | skipped | error
        md5: null,
        nodeId: null,
        retries: 0,
        error: null,
      };
      this.items.push(item);
      added.push(item);
    }

    this._scheduleUpdate(true);
    return added.length;
  }

  start() {
    if (!this.client) return;
    const hasWork = this.items.some((it) => it.status === 'queued');
    if (!hasWork) return;
    this.running = true;
    this.paused = false;
    if (!this.activeRunStartedAt) {
      this.activeRunStartedAt = Date.now();
    }
    this._pump();
    this._scheduleUpdate(true);
  }

  pause() {
    if (!this.running || this.paused) return;
    this.paused = true;
    if (this.activeRunStartedAt) {
      this.accumulatedActiveMs += Date.now() - this.activeRunStartedAt;
      this.activeRunStartedAt = null;
    }
    for (const [id, ctrl] of this.activeControllers.entries()) {
      ctrl.abort();
      this.activeControllers.delete(id);
    }
    this._scheduleUpdate(true);
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.running = true;
    if (!this.activeRunStartedAt) {
      this.activeRunStartedAt = Date.now();
    }
    this._pump();
    this._scheduleUpdate(true);
  }

  retryFailed() {
    let count = 0;
    for (const item of this.items) {
      if (item.status === 'error') {
        item.status = 'queued';
        item.loaded = 0;
        item.retries = 0;
        item.error = null;
        count++;
      }
    }
    if (count > 0 && this.client) {
      this.running = true;
      this.paused = false;
      if (!this.activeRunStartedAt) {
        this.activeRunStartedAt = Date.now();
      }
      this._pump();
    }
    this._scheduleUpdate(true);
    return count;
  }

  clearCompleted() {
    this.items = this.items.filter(
      (it) => it.status !== 'done' && it.status !== 'skipped',
    );
    if (this.items.length === 0) {
      this.running = false;
      this.paused = false;
      this.activeRunStartedAt = null;
      this.accumulatedActiveMs = 0;
      this.peakSpeedBps = 0;
      this.speedSamples = [];
    }
    this._scheduleUpdate(true);
  }

  clearAll() {
    this.paused = true;
    this.running = false;
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    this.items = [];
    this.pendingAlbumNodeIds = [];
    this.speedSamples = [];
    this.activeRunStartedAt = null;
    this.accumulatedActiveMs = 0;
    this.peakSpeedBps = 0;
    this.paused = false;
    this._scheduleUpdate(true);
  }

  _nextQueuedItem() {
    return this.items.find((it) => it.status === 'queued') || null;
  }

  _pump() {
    if (!this.running || this.paused || !this.client) return;

    while (this.activeWorkers < this.concurrency) {
      const next = this._nextQueuedItem();
      if (!next) break;
      this.activeWorkers++;
      this._processItem(next)
        .catch((err) => {
          next.status = 'error';
          next.error = err?.message || '予期しないエラー';
          this._scheduleUpdate(true);
        })
        .finally(() => {
          this.activeWorkers--;
          if (this.running && !this.paused && this.client) {
            this._pump();
          }
          this._checkFinished();
        });
    }
  }

  async _flushAlbum(force = false) {
    if (!this.albumId || !this.client) {
      if (!this.albumId) this.pendingAlbumNodeIds = [];
      return;
    }
    if (!force && this.pendingAlbumNodeIds.length < MAX_ALBUM_BATCH_SIZE) return;
    if (this.pendingAlbumNodeIds.length === 0) return;

    if (this.albumFlushInFlight) {
      if (force) {
        await this.albumFlushInFlight;
        if (this.pendingAlbumNodeIds.length > 0) {
          await this._flushAlbum(true);
        }
      }
      return;
    }

    const run = (async () => {
      while (
        this.pendingAlbumNodeIds.length > 0 &&
        (force || this.pendingAlbumNodeIds.length >= MAX_ALBUM_BATCH_SIZE)
      ) {
        const batch = this.pendingAlbumNodeIds.splice(0, MAX_ALBUM_BATCH_SIZE);
        try {
          await this.client.addToAlbum(this.albumId, batch);
        } catch (err) {
          this.pendingAlbumNodeIds.unshift(...batch);
          this.onEvent({ type: 'album_error', error: err?.message || String(err) });
          break;
        }
      }
    })();

    this.albumFlushInFlight = run;
    try {
      await run;
    } finally {
      if (this.albumFlushInFlight === run) {
        this.albumFlushInFlight = null;
      }
    }
  }

  async _checkFinished() {
    if (this.activeWorkers > 0) return;
    if (this.paused) {
      this._scheduleUpdate(true);
      return;
    }
    const stillQueued = this.items.some((it) => it.status === 'queued');
    if (stillQueued) return;

    if (this.running) {
      if (this.albumId && this.pendingAlbumNodeIds.length > 0) {
        await this._flushAlbum(true);
      }
      if (this.activeRunStartedAt) {
        this.accumulatedActiveMs += Date.now() - this.activeRunStartedAt;
        this.activeRunStartedAt = null;
      }
      this.running = false;
      this._scheduleUpdate(true);
      this.onEvent({ type: 'finished', summary: this.getSnapshot() });
    }
  }

  _recordTransferredBytes(delta) {
    if (delta <= 0) return;
    const now = Date.now();
    this.speedSamples.push({ t: now, bytes: delta });
    const cutoff = now - 3500;
    while (this.speedSamples.length > 0 && this.speedSamples[0].t < cutoff) {
      this.speedSamples.shift();
    }
  }

  _computeSpeedBps() {
    const now = Date.now();
    const cutoff = now - 3500;
    while (this.speedSamples.length > 0 && this.speedSamples[0].t < cutoff) {
      this.speedSamples.shift();
    }
    if (this.speedSamples.length === 0) return 0;
    const total = this.speedSamples.reduce((acc, s) => acc + s.bytes, 0);
    const spanMs = Math.max(500, now - this.speedSamples[0].t);
    return (total / spanMs) * 1000;
  }

  async _processItem(item) {
    item.error = null;
    item.loaded = 0;

    // Step 1: MD5 hash
    if (!item.md5) {
      item.status = 'hashing';
      this._scheduleUpdate();
      try {
        item.md5 = await this.md5Fn(item.file);
      } catch (err) {
        item.status = 'error';
        item.error = `ハッシュ計算失敗: ${err?.message || err}`;
        this._scheduleUpdate(true);
        return;
      }
    }

    if (this.paused || !this.running || !this.client) {
      item.status = 'queued';
      item.loaded = 0;
      this._scheduleUpdate();
      return;
    }

    const client = this.client;

    // Step 2: Optional server-side duplicate check by MD5
    if (this.skipDuplicates && typeof client.findExistingByMd5 === 'function') {
      const existingId = await client.findExistingByMd5(item.md5);
      if (this.paused || !this.running || !this.client) {
        item.status = 'queued';
        item.loaded = 0;
        this._scheduleUpdate();
        return;
      }
      if (existingId) {
        item.status = 'skipped';
        item.nodeId = existingId;
        item.loaded = item.size;
        if (this.albumId) {
          this.pendingAlbumNodeIds.push(existingId);
          this._flushAlbum(false);
        }
        this._scheduleUpdate();
        return;
      }
    }

    // Step 3: Optional folder creation
    let parentNodeId = client.rootNode?.id || null;
    if (this.preserveFolders && item.relativePath) {
      try {
        parentNodeId = await client.ensureFolderPath(item.relativePath);
      } catch (err) {
        if (err?.code === 'AUTH_EXPIRED') {
          this._handleAuthExpired(item, err);
          return;
        }
        item.status = 'error';
        item.error = err?.message || 'フォルダ作成失敗';
        this._scheduleUpdate(true);
        return;
      }
    }

    // Step 4: Upload with exponential backoff retries
    item.status = 'uploading';
    this._scheduleUpdate();

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const activeClient = this.client;
      if (this.paused || !this.running || !activeClient) {
        item.status = 'queued';
        item.loaded = 0;
        this._scheduleUpdate();
        return;
      }

      const controller = new AbortController();
      this.activeControllers.set(item.id, controller);
      let prevLoaded = 0;

      try {
        const res = await activeClient.uploadFile({
          file: item.file,
          md5: item.md5,
          parentNodeId,
          conflictResolution: 'RENAME',
          signal: controller.signal,
          onProgress: (loaded) => {
            const clamped = Math.min(loaded, item.size);
            const delta = clamped - prevLoaded;
            prevLoaded = clamped;
            item.loaded = clamped;
            this._recordTransferredBytes(delta);
            this._scheduleUpdate();
          },
        });

        this.activeControllers.delete(item.id);
        const remaining = item.size - prevLoaded;
        if (remaining > 0) this._recordTransferredBytes(remaining);
        item.loaded = item.size;
        item.nodeId = res?.nodeId || null;

        if (res?.status === 'duplicate') {
          item.status = 'skipped';
        } else {
          item.status = 'done';
        }

        if (this.albumId && item.nodeId) {
          this.pendingAlbumNodeIds.push(item.nodeId);
          this._flushAlbum(false);
        }

        this._scheduleUpdate();
        return;
      } catch (err) {
        this.activeControllers.delete(item.id);

        if (err?.code === 'ABORTED' || this.paused || !this.running) {
          item.status = 'queued';
          item.loaded = 0;
          this._scheduleUpdate();
          return;
        }

        if (err?.code === 'AUTH_EXPIRED') {
          this._handleAuthExpired(item, err);
          return;
        }

        const retryable = Boolean(err?.retryable);
        if (!retryable || attempt >= this.maxRetries) {
          item.status = 'error';
          item.error = err?.message || 'アップロード失敗';
          this._scheduleUpdate(true);
          return;
        }

        item.retries = attempt + 1;
        item.loaded = 0;
        const backoffMs = Math.min(15000, Math.round((800 * 2 ** attempt) * (0.7 + Math.random() * 0.6)));
        this._scheduleUpdate();
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
  }

  _handleAuthExpired(item, err) {
    item.status = 'queued';
    item.loaded = 0;
    this.pause();
    this.onEvent({ type: 'auth_expired', error: err?.message || '認証切れ' });
  }

  _scheduleUpdate(immediate = false) {
    const now = Date.now();
    if (immediate || now - this.lastEmitTs >= 80) {
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.lastEmitTs = now;
      this.onUpdate(this.getSnapshot());
      return;
    }

    if (!this.emitTimer) {
      this.emitTimer = setTimeout(() => {
        this.emitTimer = null;
        this.lastEmitTs = Date.now();
        this.onUpdate(this.getSnapshot());
      }, 80);
    }
  }

  getElapsedMs() {
    return this.accumulatedActiveMs + (this.activeRunStartedAt ? Date.now() - this.activeRunStartedAt : 0);
  }

  getUploadedNodeIds() {
    return this.items
      .filter((it) => it.status === 'done' && it.nodeId)
      .map((it) => it.nodeId);
  }

  getSnapshot() {
    let totalBytes = 0;
    let transferredBytes = 0;
    let uploadedBytes = 0;
    let done = 0;
    let skipped = 0;
    let failed = 0;
    let active = 0;
    let queued = 0;

    for (const item of this.items) {
      totalBytes += item.size;
      if (item.status === 'done') {
        done++;
        transferredBytes += item.size;
        uploadedBytes += item.size;
      } else if (item.status === 'skipped') {
        skipped++;
        transferredBytes += item.size;
      } else if (item.status === 'error') {
        failed++;
      } else if (item.status === 'uploading' || item.status === 'hashing') {
        active++;
        transferredBytes += item.loaded;
        uploadedBytes += item.loaded;
      } else {
        queued++;
      }
    }

    const speedBps = this.running && !this.paused ? this._computeSpeedBps() : 0;
    if (speedBps > this.peakSpeedBps) {
      this.peakSpeedBps = speedBps;
    }
    const elapsedMs = this.getElapsedMs();
    const avgUploadBps = elapsedMs > 0 && uploadedBytes > 0 ? (uploadedBytes / elapsedMs) * 1000 : 0;
    const remainingBytes = Math.max(0, totalBytes - transferredBytes);
    const etaSeconds = speedBps > 0 ? remainingBytes / speedBps : null;
    const completedCount = done + skipped;
    const progress = totalBytes > 0 ? Math.min(1, transferredBytes / totalBytes) : 0;

    return {
      running: this.running,
      paused: this.paused,
      concurrency: this.concurrency,
      activeWorkers: this.activeWorkers,
      total: this.items.length,
      done,
      skipped,
      failed,
      active,
      queued,
      completedCount,
      totalBytes,
      transferredBytes,
      uploadedBytes,
      progress,
      speedBps,
      peakSpeedBps: this.peakSpeedBps,
      avgUploadBps,
      elapsedMs,
      uploadedNodeCount: this.getUploadedNodeIds().length,
      etaSeconds,
      items: this.items,
    };
  }

  destroy() {
    this.clearAll();
    if (this.emitTimer) clearTimeout(this.emitTimer);
    if (this.hashPool) this.hashPool.terminate();
  }
}
