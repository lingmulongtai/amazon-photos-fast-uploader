export const MAX_ALBUM_BATCH_SIZE = 25;
export const MAX_TRASH_BATCH_SIZE = 25;

export const BASE_PARAMS = {
  asset: 'ALL',
  tempLink: 'false',
  resourceVersion: 'V2',
  ContentType: 'JSON',
};

export function parsePageConfig(html) {
  if (!html || typeof html !== 'string') return {};
  const keys = [
    'applicationId',
    'uploadServiceEndpoint',
    'downloadServiceEndpoint',
    'proxyServiceEndpoint',
    'thumbnailServiceEndpoint',
  ];
  const found = {};
  for (const key of keys) {
    const m = html.match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`));
    if (m && m[1]) {
      found[key] = m[1].replace(/\\u002F/g, '/').replace(/\\\//g, '/');
    }
  }
  return found;
}

export function extractNodeId(payload) {
  if (!payload || typeof payload !== 'object') return null;
  return (
    payload.id ||
    payload.nodeId ||
    payload.info?.nodeId ||
    payload.data?.id ||
    null
  );
}

export function buildQuery(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      sp.set(k, String(v));
    }
  }
  return sp.toString();
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = null, retryable = false, body = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.body = body;
  }
}

export function isRetryableStatus(status) {
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export class AmazonPhotosClient {
  constructor({ domain = 'co.jp', sessionId }) {
    this.domain = domain;
    this.sessionId = sessionId;
    this.baseUrl = `https://www.amazon.${domain}`;
    this.driveUrl = `${this.baseUrl}/drive/v1`;
    this.uploadUrl = `https://upload-photos.amazon.${domain}/v2/upload`;
    this.cdproxyUrl = null;
    this.appId = null;
    this.rootNode = null;
    this.folderCache = new Map();
    this.folderInFlight = new Map();
    this.md5SearchDisabled = false;
  }

  _headers(extra = {}) {
    const h = {
      'x-amzn-sessionid': this.sessionId,
      'x-requested-with': 'XMLHttpRequest',
      ...extra,
    };
    if (this.appId) {
      h['x-amz-clouddrive-appid'] = this.appId;
    }
    return h;
  }

  async _fetchJson(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'include',
      ...options,
      headers: this._headers(options.headers || {}),
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new ApiError('Amazon Photos の認証が切れています。ページを再読み込みして再接続してください。', {
          status: res.status,
          code: 'AUTH_EXPIRED',
          retryable: false,
          body: json || text,
        });
      }
      throw new ApiError(
        json?.message || `HTTP ${res.status} (${url})`,
        {
          status: res.status,
          code: json?.code || null,
          retryable: isRetryableStatus(res.status),
          body: json || text,
        },
      );
    }

    return { status: res.status, data: json, raw: text };
  }

  async initialize() {
    if (!this.sessionId) {
      throw new ApiError('Amazon にログインしていません。', {
        status: 401,
        code: 'NO_SESSION',
      });
    }

    // 1. Discover endpoints and applicationId from /photos/all
    try {
      const res = await fetch(`${this.baseUrl}/photos/all`, {
        credentials: 'include',
      });
      if (res.ok) {
        const html = await res.text();
        const cfg = parsePageConfig(html);
        if (cfg.applicationId) this.appId = cfg.applicationId;
        if (cfg.uploadServiceEndpoint) {
          this.uploadUrl = `${cfg.uploadServiceEndpoint.replace(/\/+$/, '')}/v2/upload`;
        }
        if (cfg.proxyServiceEndpoint) {
          this.cdproxyUrl = `${cfg.proxyServiceEndpoint.replace(/\/+$/, '')}/nodes`;
        }
      }
    } catch {
      // Fallback below
    }

    // 2. Fallback for applicationId via /photos/share/x
    if (!this.appId) {
      const shareDomains = [...new Set([this.domain, 'com'])];
      for (const d of shareDomains) {
        try {
          const res = await fetch(`https://www.amazon.${d}/photos/share/x`, {
            credentials: 'include',
          });
          if (!res.ok) continue;
          const html = await res.text();
          const cfg = parsePageConfig(html);
          if (cfg.applicationId) {
            this.appId = cfg.applicationId;
            break;
          }
        } catch {
          // Try next domain
        }
      }
    }

    if (!this.appId) {
      throw new ApiError('Amazon Photos の設定（applicationId）を取得できませんでした。Amazon Photos を一度開いてから再接続してください。', {
        code: 'NO_APP_ID',
      });
    }

    // 3. Fetch root folder node
    this.rootNode = await this.getRoot();
    this.folderCache.set('', this.rootNode.id);

    return {
      domain: this.domain,
      uploadUrl: this.uploadUrl,
      rootId: this.rootNode.id,
      ownerId: this.rootNode.ownerId || null,
    };
  }

  async getRoot() {
    const qs = buildQuery({
      ...BASE_PARAMS,
      filters: 'isRoot:true',
    });
    const { data } = await this._fetchJson(`${this.driveUrl}/nodes?${qs}`);
    const root = data?.data?.[0];
    if (!root?.id) {
      throw new ApiError('Amazon Photos のルートノードを取得できませんでした。ログイン状態を確認してください。', {
        code: 'NO_ROOT',
      });
    }
    return root;
  }

  async listAlbums(limit = 200) {
    const qs = buildQuery({
      asset: 'NONE',
      tempLink: 'false',
      resourceVersion: 'V2',
      ContentType: 'JSON',
      filters: 'kind:VISUAL_COLLECTION AND status:AVAILABLE',
      limit,
      sort: '["modifiedDate DESC"]',
    });
    const { data } = await this._fetchJson(`${this.driveUrl}/nodes?${qs}`);
    const list = Array.isArray(data?.data) ? data.data : [];
    return list
      .filter((n) => n?.id && n?.name)
      .map((n) => ({
        id: n.id,
        name: n.name,
        modifiedDate: n.modifiedDate || '',
      }));
  }

  async createAlbum(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) {
      throw new ApiError('アルバム名を入力してください。', { code: 'INVALID_ALBUM' });
    }
    const { data } = await this._fetchJson(`${this.driveUrl}/nodes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'VISUAL_COLLECTION',
        name: trimmed,
        resourceVersion: 'V2',
        ContentType: 'JSON',
      }),
    });
    const id = extractNodeId(data);
    if (!id) {
      throw new ApiError('アルバムの作成に失敗しました。', { code: 'CREATE_ALBUM_FAILED', body: data });
    }
    return { id, name: data?.name || trimmed };
  }

  async addToAlbum(albumId, nodeIds) {
    const unique = [...new Set((nodeIds || []).filter(Boolean))];
    if (!albumId || unique.length === 0) return;

    const chunkSize = MAX_ALBUM_BATCH_SIZE;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      await this._fetchJson(`${this.driveUrl}/nodes/${encodeURIComponent(albumId)}/children`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          op: 'add',
          value: chunk,
          resourceVersion: 'V2',
          ContentType: 'JSON',
        }),
      });
    }
  }

  async trashNodes(nodeIds, onProgress = null) {
    const unique = [...new Set((nodeIds || []).filter(Boolean))];
    if (unique.length === 0) return 0;

    let trashed = 0;
    const chunkSize = MAX_TRASH_BATCH_SIZE;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      await this._fetchJson(`${this.driveUrl}/trash`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          recurse: 'true',
          op: 'add',
          conflictResolution: 'RENAME',
          value: chunk,
          resourceVersion: 'V2',
          ContentType: 'JSON',
        }),
      });
      trashed += chunk.length;
      if (onProgress) onProgress(trashed, unique.length);
    }
    return trashed;
  }

  async findExistingByMd5(md5Hex) {
    if (!md5Hex || this.md5SearchDisabled) return null;
    try {
      const qs = buildQuery({
        asset: 'NONE',
        tempLink: 'false',
        resourceVersion: 'V2',
        ContentType: 'JSON',
        filters: `contentProperties.md5:${md5Hex} AND status:AVAILABLE`,
        limit: 1,
      });
      const res = await fetch(`${this.driveUrl}/nodes?${qs}`, {
        credentials: 'include',
        headers: this._headers(),
      });
      if (res.status === 400) {
        this.md5SearchDisabled = true;
        return null;
      }
      if (!res.ok) return null;
      const data = await res.json();
      const first = data?.data?.[0];
      return first?.id || null;
    } catch {
      return null;
    }
  }

  async _findChildFolder(parentId, folderName) {
    const escaped = folderName.replace(/([\\:"])/g, '\\$1');
    const qs = buildQuery({
      asset: 'NONE',
      tempLink: 'false',
      resourceVersion: 'V2',
      ContentType: 'JSON',
      filters: `kind:FOLDER AND status:AVAILABLE AND parents:${parentId} AND name:"${escaped}"`,
      limit: 10,
    });
    const res = await fetch(`${this.driveUrl}/nodes?${qs}`, {
      credentials: 'include',
      headers: this._headers(),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const match = (data?.data || []).find((n) => n?.name === folderName);
    return match?.id || null;
  }

  async _createOrGetFolder(parentId, folderName) {
    const res = await fetch(`${this.driveUrl}/nodes`, {
      method: 'POST',
      credentials: 'include',
      headers: this._headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        ...BASE_PARAMS,
        kind: 'FOLDER',
        name: folderName,
        parents: [parentId],
      }),
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    if (res.ok || res.status === 409) {
      const id = extractNodeId(json);
      if (id) return id;
      const existing = await this._findChildFolder(parentId, folderName);
      if (existing) return existing;
    }

    if (res.status === 401 || res.status === 403) {
      throw new ApiError('認証が切れました。再接続してください。', {
        status: res.status,
        code: 'AUTH_EXPIRED',
        retryable: false,
      });
    }

    throw new ApiError(json?.message || `フォルダ作成に失敗 (${folderName}: HTTP ${res.status})`, {
      status: res.status,
      retryable: isRetryableStatus(res.status),
    });
  }

  async ensureFolderPath(relativePath) {
    const cleaned = String(relativePath || '')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (cleaned.length === 0) return this.rootNode.id;

    let currentParentId = this.rootNode.id;
    let builtPath = '';

    for (const segment of cleaned) {
      builtPath = builtPath ? `${builtPath}/${segment}` : segment;
      if (this.folderCache.has(builtPath)) {
        currentParentId = this.folderCache.get(builtPath);
        continue;
      }

      if (!this.folderInFlight.has(builtPath)) {
        const parentForStep = currentParentId;
        const p = this._createOrGetFolder(parentForStep, segment)
          .then((id) => {
            this.folderCache.set(builtPath, id);
            return id;
          })
          .finally(() => {
            this.folderInFlight.delete(builtPath);
          });
        this.folderInFlight.set(builtPath, p);
      }

      currentParentId = await this.folderInFlight.get(builtPath);
    }

    return currentParentId;
  }

  uploadFile({
    file,
    md5,
    parentNodeId,
    conflictResolution = 'RENAME',
    timeoutMs = 180000,
    onProgress,
    signal,
  }) {
    const pid = parentNodeId || this.rootNode?.id;
    const qs = buildQuery({
      conflictResolution,
      fileSize: file.size,
      name: file.name,
      parentNodeId: pid,
    });
    const url = `${this.uploadUrl}?${qs}`;

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ApiError('キャンセルされました', { code: 'ABORTED', retryable: false }));
        return;
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.withCredentials = true;
      xhr.timeout = timeoutMs;

      xhr.setRequestHeader('x-amzn-sessionid', this.sessionId);
      if (this.appId) {
        xhr.setRequestHeader('x-amz-clouddrive-appid', this.appId);
      }
      if (md5) {
        xhr.setRequestHeader('x-amzn-file-md5', md5);
      }
      xhr.setRequestHeader('x-requested-with', 'XMLHttpRequest');
      xhr.setRequestHeader('content-type', 'application/x-www-form-urlencoded');

      const onAbort = () => {
        xhr.abort();
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const cleanup = () => {
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      xhr.upload.onprogress = (ev) => {
        if (onProgress && ev.lengthComputable) {
          onProgress(ev.loaded, ev.total);
        }
      };

      xhr.onload = () => {
        cleanup();
        let json = null;
        try {
          json = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          json = null;
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({
            status: 'uploaded',
            nodeId: extractNodeId(json),
            raw: json,
          });
          return;
        }

        if (xhr.status === 409) {
          resolve({
            status: 'duplicate',
            nodeId: extractNodeId(json),
            raw: json,
          });
          return;
        }

        if (xhr.status === 401 || xhr.status === 403) {
          reject(
            new ApiError('認証が切れました。Amazon Photos にログインし直して再接続してください。', {
              status: xhr.status,
              code: 'AUTH_EXPIRED',
              retryable: false,
              body: json,
            }),
          );
          return;
        }

        reject(
          new ApiError(json?.message || `HTTP ${xhr.status}`, {
            status: xhr.status,
            code: json?.code || null,
            retryable: isRetryableStatus(xhr.status),
            body: json,
          }),
        );
      };

      xhr.onerror = () => {
        cleanup();
        reject(new ApiError('ネットワークエラー', { status: 0, code: 'NETWORK', retryable: true }));
      };

      xhr.ontimeout = () => {
        cleanup();
        reject(new ApiError('タイムアウト', { status: 408, code: 'TIMEOUT', retryable: true }));
      };

      xhr.onabort = () => {
        cleanup();
        reject(new ApiError('中断されました', { code: 'ABORTED', retryable: false }));
      };

      xhr.send(file);
    });
  }
}
