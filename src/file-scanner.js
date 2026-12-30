const IGNORED_NAMES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.spotlight-v100',
  '.trashes',
  '.fseventsd',
  '__macosx',
]);

export function shouldIgnorePath(name, relativePath = '') {
  if (!name) return true;
  const lower = name.toLowerCase();
  if (IGNORED_NAMES.has(lower)) return true;
  if (name.startsWith('._')) return true;
  if (relativePath) {
    const parts = relativePath.split('/').filter(Boolean);
    for (const part of parts) {
      if (IGNORED_NAMES.has(part.toLowerCase())) return true;
    }
  }
  return false;
}

function readAllDirectoryEntries(directoryReader) {
  return new Promise((resolve, reject) => {
    const results = [];
    const readBatch = () => {
      directoryReader.readEntries(
        (entries) => {
          if (!entries.length) {
            resolve(results);
          } else {
            results.push(...entries);
            readBatch();
          }
        },
        (err) => reject(err),
      );
    };
    readBatch();
  });
}

function entryToFile(fileEntry) {
  return new Promise((resolve, reject) => {
    fileEntry.file(resolve, reject);
  });
}

async function traverseEntry(entry, prefix = '', out = []) {
  if (!entry) return out;
  const currentPath = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (shouldIgnorePath(entry.name, currentPath)) return out;

  if (entry.isFile) {
    const file = await entryToFile(entry);
    if (file && file.size > 0) {
      out.push({
        file,
        name: file.name,
        relativePath: prefix,
        fullPath: currentPath,
        size: file.size,
      });
    }
    return out;
  }

  if (entry.isDirectory) {
    const reader = entry.createReader();
    const children = await readAllDirectoryEntries(reader);
    children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const child of children) {
      await traverseEntry(child, currentPath, out);
    }
  }
  return out;
}

export async function scanDataTransfer(dataTransfer) {
  const results = [];
  const items = Array.from(dataTransfer?.items || []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter(Boolean);

  if (entries.length > 0) {
    for (const entry of entries) {
      await traverseEntry(entry, '', results);
    }
    return results;
  }

  return normalizeFileList(dataTransfer?.files || []);
}

export function normalizeFileList(fileList) {
  const files = Array.from(fileList || []);
  const results = [];
  for (const file of files) {
    const rawRel = file.webkitRelativePath || '';
    const relDir = rawRel.includes('/') ? rawRel.slice(0, rawRel.lastIndexOf('/')) : '';
    const fullPath = rawRel || file.name;
    if (shouldIgnorePath(file.name, fullPath)) continue;
    if (file.size === 0) continue;
    results.push({
      file,
      name: file.name,
      relativePath: relDir,
      fullPath,
      size: file.size,
    });
  }
  return results;
}
