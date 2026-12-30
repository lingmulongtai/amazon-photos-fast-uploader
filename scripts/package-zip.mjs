#!/usr/bin/env node
/**
 * Package the Chrome extension into a clean distributable ZIP archive under dist/.
 * The archive contains a single top-level folder `amazon-photos-fast-uploader/`
 * so users can unzip cleanly and select the folder in chrome://extensions.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const version = manifest.version;

const distDir = path.join(root, 'dist');
const stageParent = path.join(distDir, '.stage');
const stageDir = path.join(stageParent, 'amazon-photos-fast-uploader');

fs.rmSync(stageParent, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

const includePaths = [
  'manifest.json',
  'background.js',
  'sidepanel.html',
  'sidepanel.css',
  'src',
  'icons',
  'LICENSE',
  'README.md',
];

for (const rel of includePaths) {
  const srcPath = path.join(root, rel);
  const dstPath = path.join(stageDir, rel);
  fs.cpSync(srcPath, dstPath, { recursive: true });
}

const zipName = `amazon-photos-fast-uploader-v${version}.zip`;
const zipPath = path.join(distDir, zipName);
fs.rmSync(zipPath, { force: true });

execFileSync('zip', ['-r', '-q', zipPath, 'amazon-photos-fast-uploader'], {
  cwd: stageParent,
  stdio: 'inherit',
});

fs.rmSync(stageParent, { recursive: true, force: true });

const sizeKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(`Created ${zipPath} (${sizeKb} KB)`);
