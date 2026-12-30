# Amazon Photos Fast Uploader

**Upload photos and RAW files to Amazon Photos up to 5.22× faster** from a Chrome Manifest V3 Side Panel — no build step, zero dependencies, no cookie copy-paste.

Amazon Photos Web 版の「1 枚ずつ直列アップロード」によるボトルネックを解消し、Chrome サイドパネルから並列アップロードできる拡張機能です。実測では **通常写真（4 MB × 300 枚）で 5 分 04 秒 → 58 秒（5.22 倍速・81% 短縮）**、**RAW 相当（25 MB × 100 枚）で 3 分 24 秒 → 1 分 26 秒（2.36 倍速・58% 短縮）** を記録しています。

---

## Benchmarks / 実測ベンチマーク

![Amazon Photos Fast Uploader Real-World Benchmarks](docs/benchmark-chart.svg)

### Highlights / ここが速い

- **Standard Photos (4 MB × 300 = 1.18 GiB)**: Official Web **`5m 03.7s` (4.0 MiB/s)** → Fast Uploader 8× **`58.2s` (20.8 MiB/s)** — **5.22× faster (-81% time)**
- **RAW-Sized Photos (25 MB × 100 = 2.46 GiB)**: Official Web **`3m 24.4s` (12.3 MiB/s)** → Fast Uploader 7× **`1m 26.5s` (29.1 MiB/s)** — **2.36× faster (-58% time)**
- **Peak single-connection throughput**: **31.9 MiB/s (268 Mbps)**, achieving **92.5%** of the theoretical single-TCP HTTP/2 ceiling across Japan → US West (RTT ~130 ms)
- **Zero failures**: **0 failed uploads** across all 17 benchmark runs

---

### Dataset 1: Standard Photos — 4.0 MB JPEG × 300 (1.18 GiB)

Smartphone photos / exported JPEGs suffer the most on the official Web UI because per-file round trips (`~130 ms` RTT + server processing) dominate upload time.

| Method | Concurrency | Elapsed | Avg Throughput | Peak | vs. Official Web |
| :--- | :---: | ---: | ---: | ---: | ---: |
| Official Amazon Photos Web | 1 (serial) | 303.7s (`5m 03.7s`) | 4.0 MiB/s (34 Mbps) | — | 1.00× |
| Fast Uploader | 1 | 306.6s (`5m 06.6s`) | 4.0 MiB/s (33 Mbps) | 9.1 MiB/s | 0.99× |
| Fast Uploader | 2 | 163.3s (`2m 43.3s`) | 7.4 MiB/s (62 Mbps) | 11.2 MiB/s | 1.86× |
| Fast Uploader | 4 | 114.8s (`1m 54.8s`) | 10.6 MiB/s (89 Mbps) | 20.1 MiB/s | 2.65× |
| Fast Uploader | 6 | 70.4s (`1m 10.4s`) | 17.2 MiB/s (145 Mbps) | 25.9 MiB/s | 4.31× |
| **Fast Uploader (Best)** | **8** | **58.2s** | **20.8 MiB/s (175 Mbps)** | **30.6 MiB/s** | **5.22× (-81%)** |
| Fast Uploader | 12 | 79.0s (`1m 19.0s`) | 15.4 MiB/s (129 Mbps) | 27.6 MiB/s | 3.84× |
| Fast Uploader | 16 | 154.2s (`2m 34.2s`) | 7.9 MiB/s (66 Mbps) | 21.4 MiB/s | 1.97× |

### Dataset 2: RAW-Sized Photos — 25 MB JPEG × 100 (2.46 GiB)

| Method | Concurrency | Elapsed | Avg Throughput | Peak | vs. Official Web |
| :--- | :---: | ---: | ---: | ---: | ---: |
| Official Amazon Photos Web | 1 (serial) | 204.4s (`3m 24.4s`) | 12.3 MiB/s (103 Mbps) | — | 1.00× |
| Fast Uploader | 1 | 219.8s (`3m 39.8s`) | 11.5 MiB/s (96 Mbps) | 20.3 MiB/s | 0.93× |
| Fast Uploader | 2 | 119.5s (`1m 59.5s`) | 21.1 MiB/s (177 Mbps) | 27.8 MiB/s | 1.71× |
| Fast Uploader | 4 | 90.6s (`1m 30.6s`) | 27.8 MiB/s (233 Mbps) | **31.9 MiB/s** | 2.26× |
| Fast Uploader | 6 | 92.7s (`1m 32.7s`) | 27.2 MiB/s (228 Mbps) | 31.3 MiB/s | 2.21× |
| **Fast Uploader (Best)** | **7** | **86.5s (`1m 26.5s`)** | **29.1 MiB/s (244 Mbps)** | **31.5 MiB/s** | **2.36× (-58%)** |
| Fast Uploader | 8 | 118.1s (`1m 58.1s`) | 21.3 MiB/s (179 Mbps) | 31.4 MiB/s | 1.73× |
| Fast Uploader | 12 | 116.2s (`1m 56.2s`) | 21.7 MiB/s (182 Mbps) | 31.3 MiB/s | 1.76× |
| Fast Uploader | 16 | 122.4s (`2m 02.4s`) | 20.4 MiB/s (171 Mbps) | 31.4 MiB/s | 1.67× |

> **Recommended Concurrency / おすすめ並列数**: **6–8**（一般写真・JPEG は **8**、大きい RAW は **6〜7** が最速です）。

### Why 6–8 Is the Sweet Spot / なぜ 6〜8 並列が最速なのか

1. **The Official Web UI is effectively 1-by-1 serial**: On 4 MB × 300 photos, the official Web UI (`303.7s`) matched 1× concurrency (`306.6s`) within 1%.
2. **Single-TCP HTTP/2 ceiling (~31.5 MiB/s from Japan)**: Even for `amazon.co.jp`, `upload-photos.amazon.co.jp` routes to AWS `us-west-2` (~130 ms RTT). Chromium multiplexes all requests to the same origin onto one HTTP/2 TCP connection, capping peak throughput around ~31.5 MiB/s regardless of local fiber bandwidth.
3. **Why 12–16 slows back down**: Pushing more than 8 streams onto the same HTTP/2 connection increases stream contention and backend tail latency (stragglers), dropping throughput sharply — especially for 4 MB photos (`20.8 → 7.9 MiB/s`).
4. **Minimal deduplication overhead**: With `Skip duplicates: ON` at 16× on Dataset 2, elapsed time was `120.5s` vs `122.4s` (`OFF`), so keeping MD5 deduplication enabled in daily use costs virtually nothing.

<details>
<summary>Test Environment & Reproducibility / 測定環境と再現手順</summary>

- **Date**: 2026-12-30
- **Machine**: Apple M2 Max (12-core CPU, internal NVMe SSD)
- **Browser**: Chromium-based (Vivaldi)
- **Network**: 4.28 Gbps uplink / 4.20 Gbps downlink (`networkQuality -s`), RTT ~130 ms to `upload-photos.amazon.co.jp` (HTTP/2)
- **Settings**: `Skip duplicates: OFF` for all runs in the tables above so every file is freshly uploaded; every file is a valid JPEG with a unique MD5 hash generated via `scripts/generate-bench-dataset.mjs`:

```bash
# 25 MB x 100 (2.46 GiB)
node scripts/generate-bench-dataset.mjs --out /tmp/ap-bench-2.5gb --count 100

# 4 MB x 300 (1.18 GiB)
node scripts/generate-bench-dataset.mjs --out /tmp/ap-bench-4mb --count 300 --width 2240 --height 1496
```

</details>

---

## Why a Chrome Side Panel Extension? / なぜ Chrome サイドパネル拡張なのか

- **Works across platforms with zero setup / OS を問わずそのまま使える**: Runs on macOS, Windows, Linux, and ChromeOS in Chrome, Vivaldi, Edge, Brave, and other Chromium browsers — no desktop app, Python environment, or cookie copy-paste required.
- **Persistent Side Panel, not a fragile page overlay / ページ内オーバーレイではなく横パネル常駐**: Uploads keep running cleanly even when you switch tabs, navigate, or reload pages.
- **No need to keep Amazon Photos open / Amazon Photos を開かずに使える**: As long as you are signed in to Amazon in your browser, you can drop photos and watch live upload progress beside YouTube, X, or any other tab while you wait.

---

## Features / 主な機能

- **Parallel uploads (1–16 concurrent)**: Sends files concurrently to Amazon Photos' upload endpoint (`upload-photos.amazon.<domain>/v2/upload`) using `XMLHttpRequest` with live per-file progress, throughput (MB/s), and ETA. Adjust concurrency live while uploading.
- **Zero cookie copy-paste**: Uses your existing Chrome login session automatically (`amazon.co.jp`, `amazon.com`, `amazon.co.uk`, `ca`, `de`, `fr`, `it`, `es`, `com.au`).
- **Folder drag & drop (RAW / JPEG)**: Drop folders directly into the side panel. System junk files (`.DS_Store`, `._*`, `Thumbs.db`, `__MACOSX`) are ignored automatically.
- **Client-side MD5 deduplication**: Computes MD5 hashes in parallel Web Workers (non-blocking UI) and skips files that already exist in your Amazon Photos library.
- **Album targeting**: Upload straight into an existing album (auto-detects the album tab you currently have open) or create a new album on the fly. Batches additions automatically within Amazon's 25-item API limit.
- **Optional folder preservation**: Keep your local directory hierarchy in Amazon Photos when enabled.
- **Pause / Resume / Auto-retry**: Exponential backoff retries for `429`, `5xx`, timeouts, and transient network errors, plus one-click retry for failed files.
- **Built-in benchmark summary & safe trash cleanup**: Displays elapsed time, average/peak throughput, clipboard export, and two-step trash cleanup restricted strictly to newly uploaded nodes from the current batch.

---

## Install (Chrome / Chromium) / 導入手順

No build step is required.

### Option A: Download ZIP from Releases (Easiest / 一番簡単)

1. Download the latest `amazon-photos-fast-uploader-vX.Y.Z.zip` from [**GitHub Releases**](https://github.com/lingmulongtai/amazon-photos-fast-uploader/releases/latest) and unzip it.
2. Open `chrome://extensions` in Chrome (or Vivaldi, Edge, Brave, etc.).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** (パッケージ化されていない拡張機能を読み込む) and select the unzipped `amazon-photos-fast-uploader` folder.
5. Sign in to [Amazon Photos](https://www.amazon.co.jp/photos) (or your regional domain) and click the extension icon to open the side panel.

> **Updating / 更新方法**: Download and unzip the new release ZIP, overwrite the folder (or load the new folder), and click the reload (↻) icon in `chrome://extensions`. The current version (`vX.Y.Z`) is displayed in the side panel footer.

### Option B: Clone via Git

```bash
git clone https://github.com/lingmulongtai/amazon-photos-fast-uploader.git
```

Then follow steps 2–5 above and select the cloned folder.

---

## Privacy & Security / プライバシーとセキュリティ

- **Direct-to-Amazon only**: All requests go directly from your browser to official `*.amazon.<domain>` endpoints. No third-party servers, analytics, or telemetry are used.
- **Scoped header rules**: Uses `declarativeNetRequest` session rules restricted strictly to `initiatorDomains: [chrome.runtime.id]` so regular browsing traffic is untouched.
- **Local preferences only**: Only your UI preferences (concurrency, deduplication toggle, folder toggle) are stored in `chrome.storage.local`.

---

## Disclaimer / 注意事項

- This is an unofficial source-available tool and is **not affiliated with or endorsed by Amazon**.
- It uses Amazon Photos' internal web endpoints; changes by Amazon may require updates.
- Setting concurrency too high (12–16) can actually reduce speed due to HTTP/2 stream contention or trigger temporary rate limits (`429`); **6–8** is recommended.
- Very large video files (>2 GB) may hit Amazon Photos' web upload size limit.

---

## Development & Tests

Requires Node.js 20+ (no `npm install` needed):

```bash
node --test tests/*.test.mjs
```

## License

[MIT + No Capture License (MITNC-1.1)](LICENSE) (`SPDX-License-Identifier: LicenseRef-MITNC-1.1`, Source-Available)
