# Amazon Photos Fast Uploader

A Chrome Manifest V3 Side Panel extension that uploads photos and RAW files to Amazon Photos **in parallel (up to 16 concurrent uploads)** instead of the web app's slow one-by-one queue.

Amazon Photos Web 版の「1 枚ずつ直列アップロード」によるボトルネックを解消し、Chrome のサイドパネルから **最大 16 並列** で高速アップロードできる拡張機能です（ビルド不要・依存パッケージゼロ）。

---

## Features / 主な機能

- **Parallel uploads (1–16 concurrent)**: Sends files concurrently to Amazon Photos' upload endpoint (`upload-photos.amazon.<domain>/v2/upload`) using `XMLHttpRequest` with live per-file progress, throughput (MB/s), and ETA. Adjust concurrency live while uploading.
- **Zero cookie copy-paste**: Uses your existing Chrome login session automatically (`amazon.co.jp`, `amazon.com`, `amazon.co.uk`, `ca`, `de`, `fr`, `it`, `es`, `com.au`).
- **Folder drag & drop (RAW / JPEG)**: Drop folders directly into the side panel. System junk files (`.DS_Store`, `._*`, `Thumbs.db`, `__MACOSX`) are ignored automatically.
- **Client-side MD5 deduplication**: Computes MD5 hashes in parallel Web Workers (non-blocking UI) and skips files that already exist in your Amazon Photos library.
- **Album targeting**: Upload straight into an existing album (auto-detects the album tab you currently have open) or create a new album on the fly. Batches additions automatically within Amazon's 25-item API limit.
- **Optional folder preservation**: Keep your local directory hierarchy in Amazon Photos when enabled.
- **Pause / Resume / Auto-retry**: Exponential backoff retries for `429`, `5xx`, timeouts, and transient network errors, plus one-click retry for failed files.

---

## Install (Chrome / Chromium) / 導入手順

No build step is required. Load the repository folder directly as an unpacked extension:

1. Clone or download this repository:
   ```bash
   git clone https://github.com/lingmulongtai/amazon-photos-fast-uploader.git
   ```
2. Open `chrome://extensions` in Chrome (or Chromium-based browsers such as Vivaldi, Edge, Brave).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** (パッケージ化されていない拡張機能を読み込む) and select the cloned folder.
5. Sign in to [Amazon Photos](https://www.amazon.co.jp/photos) (or your regional domain) and click the extension icon to open the side panel.

---

## Privacy & Security / プライバシーとセキュリティ

- **Direct-to-Amazon only**: All requests go directly from your browser to official `*.amazon.<domain>` endpoints. No third-party servers, analytics, or telemetry are used.
- **Scoped header rules**: Uses `declarativeNetRequest` session rules restricted strictly to `initiatorDomains: [chrome.runtime.id]` so regular browsing traffic is untouched.
- **Local preferences only**: Only your UI preferences (concurrency, deduplication toggle, folder toggle) are stored in `chrome.storage.local`.

---

## Disclaimer / 注意事項

- This is an unofficial source-available tool and is **not affiliated with or endorsed by Amazon**.
- It uses Amazon Photos' internal web endpoints; changes by Amazon may require updates.
- Setting very high concurrency may trigger temporary rate limits (`429`); 8–12 concurrent uploads is a good starting point.
- Very large video files (>2 GB) may hit Amazon Photos' web upload size limit.

---

## Development & Tests

Requires Node.js 20+ (no `npm install` needed):

```bash
node --test tests/*.test.mjs
```

## License

[MIT + No Capture License (MITNC-1.1)](LICENSE) (`SPDX-License-Identifier: LicenseRef-MITNC-1.1`, Source-Available)
