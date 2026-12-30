import { AmazonPhotosClient } from './amazon-api.js';
import { scanDataTransfer, normalizeFileList } from './file-scanner.js';
import { UploadEngine } from './upload-engine.js';

const STORAGE_KEY = 'apFastUploaderPrefs';
const MAX_VISIBLE_ITEMS = 120;

const $ = (id) => document.getElementById(id);

const els = {
  app: document.querySelector('.app'),
  statusDot: $('statusDot'),
  connectionLabel: $('connectionLabel'),
  reconnectBtn: $('reconnectBtn'),
  authBanner: $('authBanner'),
  authBannerText: $('authBannerText'),
  openAmazonBtn: $('openAmazonBtn'),
  retryConnectBtn: $('retryConnectBtn'),
  toastBanner: $('toastBanner'),
  dropzone: $('dropzone'),
  pickFilesBtn: $('pickFilesBtn'),
  pickFolderBtn: $('pickFolderBtn'),
  fileInput: $('fileInput'),
  folderInput: $('folderInput'),
  concurrencySlider: $('concurrencySlider'),
  concurrencyValue: $('concurrencyValue'),
  albumDropdown: $('albumDropdown'),
  albumTrigger: $('albumTrigger'),
  albumTriggerText: $('albumTriggerText'),
  albumPopover: $('albumPopover'),
  albumOptions: $('albumOptions'),
  newAlbumRow: $('newAlbumRow'),
  newAlbumInput: $('newAlbumInput'),
  skipDuplicatesToggle: $('skipDuplicatesToggle'),
  preserveFoldersToggle: $('preserveFoldersToggle'),
  queueSection: $('queueSection'),
  summaryPercent: $('summaryPercent'),
  summaryCount: $('summaryCount'),
  summarySkipped: $('summarySkipped'),
  summaryFailed: $('summaryFailed'),
  summarySpeed: $('summarySpeed'),
  progressFill: $('progressFill'),
  summaryBytes: $('summaryBytes'),
  summaryEta: $('summaryEta'),
  primaryActionBtn: $('primaryActionBtn'),
  retryFailedBtn: $('retryFailedBtn'),
  clearBtn: $('clearBtn'),
  resultBar: $('resultBar'),
  resultMetrics: $('resultMetrics'),
  copyReportBtn: $('copyReportBtn'),
  trashUploadedBtn: $('trashUploadedBtn'),
  filterTabs: $('filterTabs'),
  queueList: $('queueList'),
  appVersion: $('appVersion'),
};

const state = {
  connected: false,
  connecting: false,
  domain: 'co.jp',
  activeAlbumId: null,
  client: null,
  albums: [],
  selectedAlbumMode: 'none', // 'none' | 'new' | <albumId>
  filter: 'all', // 'all' | 'active' | 'done' | 'error'
  toastTimer: null,
  trashConfirming: false,
  trashBusy: false,
};

const workerUrl = new URL('./md5-worker.js', import.meta.url);

const engine = new UploadEngine({
  client: null,
  concurrency: 8,
  skipDuplicates: true,
  preserveFolders: false,
  albumId: null,
  workerUrl,
  onUpdate: renderSnapshot,
  onEvent: handleEngineEvent,
});

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '計算中…';
  if (seconds < 1) return 'まもなく完了';
  const s = Math.round(seconds);
  if (s < 60) return `残り約 ${s} 秒`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `残り約 ${m} 分 ${remS} 秒`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `残り約 ${h} 時間 ${remM} 分`;
}

function showToast(text, kind = 'info', durationMs = 4000) {
  if (state.toastTimer) clearTimeout(state.toastTimer);
  els.toastBanner.textContent = text;
  els.toastBanner.className = 'banner banner-toast';
  if (kind === 'ok') els.toastBanner.classList.add('is-ok');
  if (kind === 'err') els.toastBanner.classList.add('is-err');
  els.toastBanner.classList.remove('hidden');

  if (durationMs > 0) {
    state.toastTimer = setTimeout(() => {
      els.toastBanner.classList.add('hidden');
    }, durationMs);
  }
}

function updateConcurrencyVisual(val) {
  const n = Math.max(1, Math.min(16, Number(val) || 8));
  const pct = ((n - 1) / 15) * 100;
  els.concurrencySlider.value = String(n);
  els.concurrencySlider.style.setProperty('--fill-pct', `${pct}%`);
  els.concurrencyValue.textContent = `${n} 並列`;
  const power = n <= 4 ? 'low' : n <= 10 ? 'mid' : 'turbo';
  els.app.dataset.power = power;
}

async function loadPrefs() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const prefs = data?.[STORAGE_KEY] || {};
    const concurrency = Number(prefs.concurrency) || 8;
    const skipDuplicates = prefs.skipDuplicates !== undefined ? Boolean(prefs.skipDuplicates) : true;
    const preserveFolders = Boolean(prefs.preserveFolders);

    updateConcurrencyVisual(concurrency);
    els.skipDuplicatesToggle.checked = skipDuplicates;
    els.preserveFoldersToggle.checked = preserveFolders;

    engine.setConcurrency(concurrency);
    engine.setOptions({ skipDuplicates, preserveFolders });
  } catch {
    updateConcurrencyVisual(8);
  }
}

function savePrefs() {
  chrome.storage.local
    .set({
      [STORAGE_KEY]: {
        concurrency: Number(els.concurrencySlider.value) || 8,
        skipDuplicates: els.skipDuplicatesToggle.checked,
        preserveFolders: els.preserveFoldersToggle.checked,
      },
    })
    .catch(() => {});
}

function setConnectionUI(mode, label, bannerMessage = null) {
  els.statusDot.className = `status-dot ${mode}`;
  els.connectionLabel.textContent = label;
  els.reconnectBtn.classList.toggle('spinning', mode === 'connecting');

  if (bannerMessage) {
    els.authBannerText.textContent = bannerMessage;
    els.authBanner.classList.remove('hidden');
  } else {
    els.authBanner.classList.add('hidden');
  }
}

function sendRuntimeMessage(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

async function connectSession() {
  if (state.connecting) return;
  state.connecting = true;
  state.connected = false;
  setConnectionUI('connecting', 'セッション確認中…');

  try {
    const res = await sendRuntimeMessage({ type: 'GET_AMAZON_CONTEXT' });
    if (!res?.ok) {
      throw new Error(res?.error || 'セッション情報を取得できませんでした');
    }

    const ctx = res.context;
    state.domain = ctx.domain || 'co.jp';
    state.activeAlbumId = ctx.activeAlbumId || null;

    if (!ctx.loggedIn || !ctx.sessionId) {
      setConnectionUI(
        'disconnected',
        `未ログイン (amazon.${state.domain})`,
        `amazon.${state.domain} の Amazon Photos にログインしてから「再確認」を押してください。`,
      );
      state.client = null;
      engine.setClient(null);
      renderAlbumOptions();
      renderSnapshot(engine.getSnapshot());
      return;
    }

    const client = new AmazonPhotosClient({
      domain: state.domain,
      sessionId: ctx.sessionId,
    });
    await client.initialize();

    state.client = client;
    state.connected = true;
    engine.setClient(client);
    setConnectionUI('connected', `amazon.${state.domain}`);

    // Load albums in background so connection completes immediately
    client
      .listAlbums()
      .then((albums) => {
        state.albums = albums;
        if (state.activeAlbumId && albums.some((a) => a.id === state.activeAlbumId)) {
          if (state.selectedAlbumMode === 'none') {
            selectAlbumMode(state.activeAlbumId);
          }
        }
        renderAlbumOptions();
      })
      .catch(() => {
        renderAlbumOptions();
      });

    renderSnapshot(engine.getSnapshot());
  } catch (err) {
    state.connected = false;
    state.client = null;
    engine.setClient(null);
    setConnectionUI(
      'disconnected',
      `接続エラー (amazon.${state.domain})`,
      err?.message || 'Amazon Photos に接続できませんでした。',
    );
    renderSnapshot(engine.getSnapshot());
  } finally {
    state.connecting = false;
  }
}

/* Custom Album Dropdown */
function closeAlbumPopover() {
  els.albumPopover.classList.add('hidden');
  els.albumTrigger.setAttribute('aria-expanded', 'false');
}

function toggleAlbumPopover() {
  const isOpen = !els.albumPopover.classList.contains('hidden');
  if (isOpen) {
    closeAlbumPopover();
  } else {
    els.albumPopover.classList.remove('hidden');
    els.albumTrigger.setAttribute('aria-expanded', 'true');
  }
}

function getAlbumDisplayLabel(mode) {
  if (mode === 'none') return '追加しない（タイムラインのみ）';
  if (mode === 'new') return '＋ 新規アルバムを作成…';
  const found = state.albums.find((a) => a.id === mode);
  return found ? found.name : '選択中のアルバム';
}

function selectAlbumMode(mode) {
  state.selectedAlbumMode = mode;
  els.albumTriggerText.textContent = getAlbumDisplayLabel(mode);
  els.newAlbumRow.classList.toggle('hidden', mode !== 'new');
  if (mode === 'new') {
    els.newAlbumInput.focus();
  }
  engine.setOptions({
    albumId: mode !== 'none' && mode !== 'new' ? mode : null,
  });
  renderAlbumOptions();
  closeAlbumPopover();
}

function renderAlbumOptions() {
  const container = els.albumOptions;
  container.innerHTML = '';

  const baseChoices = [
    { value: 'none', label: '追加しない（タイムラインのみ）', pill: null },
    { value: 'new', label: '＋ 新規アルバムを作成…', pill: null },
  ];

  const sortedAlbums = [...state.albums];
  if (state.activeAlbumId) {
    sortedAlbums.sort((a, b) => {
      if (a.id === state.activeAlbumId) return -1;
      if (b.id === state.activeAlbumId) return 1;
      return 0;
    });
  }

  for (const album of sortedAlbums) {
    baseChoices.push({
      value: album.id,
      label: album.name,
      pill: album.id === state.activeAlbumId ? '開いているタブ' : null,
    });
  }

  for (const opt of baseChoices) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'option';
    btn.className = 'dropdown-option';
    if (state.selectedAlbumMode === opt.value) {
      btn.classList.add('selected');
      btn.setAttribute('aria-selected', 'true');
    }

    const nameSpan = document.createElement('span');
    nameSpan.className = 'dropdown-option-name';
    nameSpan.textContent = opt.label;
    btn.appendChild(nameSpan);

    if (opt.pill) {
      const pill = document.createElement('span');
      pill.className = 'dropdown-pill';
      pill.textContent = opt.pill;
      btn.appendChild(pill);
    }

    btn.addEventListener('click', () => selectAlbumMode(opt.value));
    container.appendChild(btn);
  }
}

/* File Intake */
async function handleIncomingFiles(entries) {
  if (!entries || entries.length === 0) {
    showToast('追加できるファイルが見つかりませんでした。', 'err', 3000);
    return;
  }

  const added = engine.addFiles(entries);
  if (added === 0) {
    showToast('同じファイルはすでにキューに入っています。', 'info', 2500);
    return;
  }

  if (!engine.running) {
    els.toastBanner.classList.add('hidden');
  }

  // Auto-start if already running
  if (engine.running && !engine.paused) {
    engine.start();
  }
}

/* Upload Start / Pause / Resume */
async function handlePrimaryAction() {
  const snap = engine.getSnapshot();

  if (snap.running && !snap.paused) {
    engine.pause();
    return;
  }

  if (snap.paused) {
    engine.resume();
    return;
  }

  if (!state.connected || !state.client) {
    await connectSession();
    if (!state.connected || !state.client) return;
  }

  // If user chose "new album", create it once before uploading
  if (state.selectedAlbumMode === 'new') {
    const name = els.newAlbumInput.value.trim();
    if (!name) {
      showToast('新しいアルバム名を入力してください。', 'err', 3000);
      els.newAlbumInput.focus();
      return;
    }
    try {
      els.primaryActionBtn.disabled = true;
      els.primaryActionBtn.textContent = 'アルバム作成中…';
      const created = await state.client.createAlbum(name);
      state.albums.unshift(created);
      selectAlbumMode(created.id);
      els.newAlbumInput.value = '';
      showToast(`アルバム「${created.name}」を作成しました。`, 'ok', 2800);
    } catch (err) {
      showToast(err?.message || 'アルバム作成に失敗しました。', 'err', 4000);
      renderSnapshot(engine.getSnapshot());
      return;
    } finally {
      els.primaryActionBtn.disabled = false;
    }
  }

  engine.setOptions({
    skipDuplicates: els.skipDuplicatesToggle.checked,
    preserveFolders: els.preserveFoldersToggle.checked,
    albumId:
      state.selectedAlbumMode !== 'none' && state.selectedAlbumMode !== 'new'
        ? state.selectedAlbumMode
        : null,
  });

  engine.start();
}

function handleEngineEvent(event) {
  if (event.type === 'auth_expired') {
    setConnectionUI('disconnected', `認証切れ (amazon.${state.domain})`, event.error);
    showToast('セッションが切れました。ログイン後に再接続して再開できます。', 'err', 6000);
  } else if (event.type === 'album_error') {
    showToast(`アルバム追加に失敗: ${event.error}`, 'err', 5000);
  } else if (event.type === 'finished') {
    const s = event.summary;
    if (s.failed > 0) {
      showToast(`完了: 成功 ${s.done}件 / スキップ ${s.skipped}件 / 失敗 ${s.failed}件`, 'err', 0);
    } else if (s.done > 0 || s.skipped > 0) {
      const skipPart = s.skipped > 0 ? `（重複スキップ ${s.skipped}件）` : '';
      showToast(`アップロード完了: ${s.done}件${skipPart}`, 'ok', 0);
    }
  }
}

function formatElapsed(ms) {
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)} 秒`;
  const m = Math.floor(sec / 60);
  const rem = (sec - m * 60).toFixed(1);
  return `${m} 分 ${rem} 秒`;
}

function buildReportText(snap) {
  const elapsedSec = snap.elapsedMs / 1000;
  const mbps = (snap.avgUploadBps * 8) / 1_000_000;
  const mbs = snap.avgUploadBps / (1024 * 1024);
  const peakMbs = snap.peakSpeedBps / (1024 * 1024);
  const sizeGb = snap.uploadedBytes / (1024 * 1024 * 1024);
  const dateStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
  return [
    `[Amazon Photos Fast Uploader Benchmark] ${dateStr}`,
    `- Domain: amazon.${state.domain}`,
    `- Concurrency: ${snap.concurrency}`,
    `- Skip duplicates: ${els.skipDuplicatesToggle.checked ? 'ON' : 'OFF'}`,
    `- Uploaded: ${snap.done} files (${formatBytes(snap.uploadedBytes)} / ${sizeGb.toFixed(2)} GiB)`,
    `- Skipped: ${snap.skipped} | Failed: ${snap.failed}`,
    `- Elapsed: ${elapsedSec.toFixed(2)}s (${formatElapsed(snap.elapsedMs)})`,
    `- Avg Throughput: ${mbs.toFixed(2)} MiB/s (${mbps.toFixed(1)} Mbps) | Peak: ${peakMbs.toFixed(2)} MiB/s`,
    `| ${snap.concurrency} 並列 | ${snap.done} 枚 (${sizeGb.toFixed(2)} GiB) | ${elapsedSec.toFixed(1)} 秒 | ${mbs.toFixed(1)} MiB/s (${mbps.toFixed(0)} Mbps) | ${peakMbs.toFixed(1)} MiB/s |`,
  ].join('\n');
}

function renderResultBar(snap) {
  const isFinished = !snap.running && !snap.paused && snap.queued === 0 && snap.active === 0 && snap.elapsedMs > 0;
  els.resultBar.classList.toggle('hidden', !isFinished);
  if (!isFinished) {
    state.trashConfirming = false;
    return;
  }

  const mbs = snap.avgUploadBps / (1024 * 1024);
  const mbps = (snap.avgUploadBps * 8) / 1_000_000;
  const peakMbs = snap.peakSpeedBps / (1024 * 1024);
  if (snap.done > 0) {
    els.resultMetrics.innerHTML =
      `所要 <strong>${formatElapsed(snap.elapsedMs)}</strong> · 平均 <strong>${mbs.toFixed(1)} MB/s</strong> (${mbps.toFixed(0)} Mbps) · 最大 ${peakMbs.toFixed(1)} MB/s`;
  } else {
    els.resultMetrics.innerHTML =
      `所要 <strong>${formatElapsed(snap.elapsedMs)}</strong> · 新規アップロード 0 件（重複スキップ ${snap.skipped} 件）`;
  }

  const canTrash = snap.uploadedNodeCount > 0 && state.connected;
  els.trashUploadedBtn.classList.toggle('hidden', !canTrash);
  if (canTrash && !state.trashBusy) {
    els.trashUploadedBtn.disabled = false;
    els.trashUploadedBtn.classList.toggle('confirming', state.trashConfirming);
    els.trashUploadedBtn.textContent = state.trashConfirming
      ? `本当に ${snap.uploadedNodeCount} 件をゴミ箱へ？`
      : `今回分(${snap.uploadedNodeCount})をゴミ箱へ`;
  }
}

/* Render Queue & Metrics */
function renderSnapshot(snap) {
  const hasItems = snap.total > 0;
  els.queueSection.classList.toggle('hidden', !hasItems);
  els.dropzone.classList.toggle('compact', hasItems);
  els.app.classList.toggle('is-running', snap.running && !snap.paused);

  if (!hasItems) return;

  const pct = Math.round(snap.progress * 100);
  els.summaryPercent.textContent = `${pct}%`;
  els.summaryCount.textContent = `${snap.completedCount} / ${snap.total} 枚`;
  els.progressFill.style.width = `${(snap.progress * 100).toFixed(1)}%`;

  if (snap.skipped > 0) {
    els.summarySkipped.textContent = `重複 ${snap.skipped}`;
    els.summarySkipped.classList.remove('hidden');
  } else {
    els.summarySkipped.classList.add('hidden');
  }

  if (snap.failed > 0) {
    els.summaryFailed.textContent = `失敗 ${snap.failed}`;
    els.summaryFailed.classList.remove('hidden');
  } else {
    els.summaryFailed.classList.add('hidden');
  }

  els.summaryBytes.textContent = `${formatBytes(snap.transferredBytes)} / ${formatBytes(snap.totalBytes)}`;

  if (snap.running && !snap.paused) {
    els.summarySpeed.textContent = snap.speedBps > 0 ? `${formatBytes(snap.speedBps)}/s` : '準備中…';
    els.summaryEta.textContent = `${snap.activeWorkers} 並列稼働中 · ${formatDuration(snap.etaSeconds)}`;
  } else if (snap.paused) {
    els.summarySpeed.textContent = '一時停止';
    els.summaryEta.textContent = `残り ${snap.queued} 枚`;
  } else if (snap.queued === 0 && snap.active === 0) {
    els.summarySpeed.textContent = snap.failed > 0 ? '一部失敗' : '完了';
    els.summaryEta.textContent = snap.failed > 0 ? `${snap.failed} 件の失敗を再試行できます` : 'すべて処理済み';
  } else {
    els.summarySpeed.textContent = '待機中';
    els.summaryEta.textContent = `${snap.queued} 枚が待機中`;
  }

  // Primary action button state
  if (snap.running && !snap.paused) {
    els.primaryActionBtn.textContent = '一時停止';
    els.primaryActionBtn.disabled = false;
  } else if (snap.paused) {
    els.primaryActionBtn.textContent = '再開';
    els.primaryActionBtn.disabled = false;
  } else if (snap.queued > 0) {
    els.primaryActionBtn.textContent = `アップロード開始 (${snap.queued})`;
    els.primaryActionBtn.disabled = !state.connected;
  } else {
    els.primaryActionBtn.textContent = '完了';
    els.primaryActionBtn.disabled = true;
  }

  els.retryFailedBtn.classList.toggle('hidden', snap.failed === 0 || (snap.running && !snap.paused));
  els.clearBtn.textContent = snap.running && !snap.paused ? '中止' : 'クリア';

  renderResultBar(snap);
  renderQueueList(snap.items);
}

function statusOrder(status) {
  switch (status) {
    case 'uploading':
      return 0;
    case 'hashing':
      return 1;
    case 'error':
      return 2;
    case 'queued':
      return 3;
    case 'done':
      return 4;
    case 'skipped':
      return 5;
    default:
      return 6;
  }
}

function statusLabel(item) {
  switch (item.status) {
    case 'hashing':
      return 'MD5計算中…';
    case 'uploading': {
      const pct = item.size > 0 ? Math.min(99, Math.round((item.loaded / item.size) * 100)) : 0;
      const retryNote = item.retries > 0 ? ` (再試行${item.retries})` : '';
      return `${pct}%${retryNote}`;
    }
    case 'done':
      return '完了';
    case 'skipped':
      return '重複スキップ';
    case 'error':
      return '失敗';
    default:
      return formatBytes(item.size);
  }
}

function renderQueueList(items) {
  const filtered = items.filter((it) => {
    if (state.filter === 'all') return true;
    if (state.filter === 'active') return it.status === 'uploading' || it.status === 'hashing' || it.status === 'queued';
    if (state.filter === 'done') return it.status === 'done' || it.status === 'skipped';
    if (state.filter === 'error') return it.status === 'error';
    return true;
  });

  // Sort active items to the top without mutating engine.items
  const sorted = [...filtered].sort((a, b) => {
    const diff = statusOrder(a.status) - statusOrder(b.status);
    return diff !== 0 ? diff : a.id - b.id;
  });

  const visible = sorted.slice(0, MAX_VISIBLE_ITEMS);
  const frag = document.createDocumentFragment();

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'queue-more';
    empty.textContent = '該当するファイルはありません';
    frag.appendChild(empty);
  } else {
    for (const item of visible) {
      const row = document.createElement('div');
      row.className = 'queue-item';

      const top = document.createElement('div');
      top.className = 'queue-item-top';

      const name = document.createElement('span');
      name.className = 'queue-name';
      name.textContent = item.relativePath ? `${item.relativePath}/${item.name}` : item.name;
      name.title = name.textContent;

      const st = document.createElement('span');
      st.className = `queue-status is-${item.status}`;
      st.textContent = statusLabel(item);

      top.appendChild(name);
      top.appendChild(st);
      row.appendChild(top);

      if (item.status === 'uploading' || item.status === 'hashing') {
        const bar = document.createElement('div');
        bar.className = 'item-bar';
        const fill = document.createElement('div');
        fill.className = 'item-bar-fill';
        const pct = item.status === 'hashing' ? 12 : item.size > 0 ? Math.min(100, (item.loaded / item.size) * 100) : 0;
        fill.style.width = `${pct.toFixed(1)}%`;
        bar.appendChild(fill);
        row.appendChild(bar);
      }

      if (item.status === 'error' && item.error) {
        const errEl = document.createElement('div');
        errEl.className = 'queue-error';
        errEl.textContent = item.error;
        row.appendChild(errEl);
      }

      frag.appendChild(row);
    }

    if (sorted.length > MAX_VISIBLE_ITEMS) {
      const more = document.createElement('div');
      more.className = 'queue-more';
      more.textContent = `ほか ${sorted.length - MAX_VISIBLE_ITEMS} 件`;
      frag.appendChild(more);
    }
  }

  els.queueList.innerHTML = '';
  els.queueList.appendChild(frag);
}

/* Event Listeners */
els.reconnectBtn.addEventListener('click', connectSession);
els.retryConnectBtn.addEventListener('click', connectSession);
els.openAmazonBtn.addEventListener('click', () => {
  sendRuntimeMessage({ type: 'OPEN_AMAZON_PHOTOS', domain: state.domain }).catch(() => {});
});

els.pickFilesBtn.addEventListener('click', () => els.fileInput.click());
els.pickFolderBtn.addEventListener('click', () => els.folderInput.click());

els.fileInput.addEventListener('change', async () => {
  const entries = normalizeFileList(els.fileInput.files);
  els.fileInput.value = '';
  await handleIncomingFiles(entries);
});

els.folderInput.addEventListener('change', async () => {
  const entries = normalizeFileList(els.folderInput.files);
  els.folderInput.value = '';
  await handleIncomingFiles(entries);
});

// Drag & Drop across the whole panel
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  els.dropzone.classList.add('drag-over');
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    els.dropzone.classList.remove('drag-over');
  }
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropzone.classList.remove('drag-over');
  const entries = await scanDataTransfer(e.dataTransfer);
  await handleIncomingFiles(entries);
});

els.concurrencySlider.addEventListener('input', () => {
  const n = Number(els.concurrencySlider.value) || 8;
  updateConcurrencyVisual(n);
  engine.setConcurrency(n);
  savePrefs();
});

els.skipDuplicatesToggle.addEventListener('change', () => {
  engine.setOptions({ skipDuplicates: els.skipDuplicatesToggle.checked });
  savePrefs();
});

els.preserveFoldersToggle.addEventListener('change', () => {
  engine.setOptions({ preserveFolders: els.preserveFoldersToggle.checked });
  savePrefs();
});

els.albumTrigger.addEventListener('click', toggleAlbumPopover);
document.addEventListener('click', (e) => {
  if (!els.albumDropdown.contains(e.target)) {
    closeAlbumPopover();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAlbumPopover();
});

els.primaryActionBtn.addEventListener('click', handlePrimaryAction);
els.retryFailedBtn.addEventListener('click', () => {
  engine.retryFailed();
});
els.clearBtn.addEventListener('click', () => {
  const snap = engine.getSnapshot();
  state.trashConfirming = false;
  if (snap.queued > 0 && snap.completedCount > 0 && !snap.running) {
    engine.clearCompleted();
  } else {
    engine.clearAll();
    els.toastBanner.classList.add('hidden');
  }
});

els.copyReportBtn.addEventListener('click', async () => {
  const report = buildReportText(engine.getSnapshot());
  try {
    await navigator.clipboard.writeText(report);
    showToast('実測レポートをクリップボードにコピーしました。', 'ok', 2800);
  } catch {
    showToast('コピーに失敗しました。', 'err', 3000);
  }
});

els.trashUploadedBtn.addEventListener('click', async () => {
  if (state.trashBusy || !state.client) return;
  const nodeIds = engine.getUploadedNodeIds();
  if (nodeIds.length === 0) return;

  if (!state.trashConfirming) {
    state.trashConfirming = true;
    renderResultBar(engine.getSnapshot());
    return;
  }

  state.trashConfirming = false;
  state.trashBusy = true;
  els.trashUploadedBtn.disabled = true;
  els.trashUploadedBtn.classList.remove('confirming');
  els.trashUploadedBtn.textContent = `ゴミ箱へ移動中 (0/${nodeIds.length})…`;

  try {
    const count = await state.client.trashNodes(nodeIds, (done, total) => {
      els.trashUploadedBtn.textContent = `ゴミ箱へ移動中 (${done}/${total})…`;
    });
    // Mark trashed items so they can't be trashed twice
    for (const item of engine.items) {
      if (item.status === 'done' && item.nodeId) {
        item.nodeId = null;
      }
    }
    showToast(`今回アップロードした ${count} 件をゴミ箱へ移動しました。`, 'ok', 5000);
  } catch (err) {
    showToast(`ゴミ箱への移動に失敗: ${err?.message || err}`, 'err', 5000);
  } finally {
    state.trashBusy = false;
    renderSnapshot(engine.getSnapshot());
  }
});

els.filterTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.filter-tab');
  if (!btn) return;
  state.filter = btn.dataset.filter || 'all';
  for (const tab of els.filterTabs.querySelectorAll('.filter-tab')) {
    const active = tab === btn;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  renderQueueList(engine.getSnapshot().items);
});

window.addEventListener('beforeunload', () => {
  engine.destroy();
});

// Boot
try {
  const version = chrome.runtime.getManifest?.()?.version;
  if (version && els.appVersion) {
    els.appVersion.textContent = `v${version}`;
  }
} catch {
  // Fallback to HTML version text
}
await loadPrefs();
renderAlbumOptions();
connectSession();
