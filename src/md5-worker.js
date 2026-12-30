import { md5Blob } from './md5.js';

self.onmessage = async (event) => {
  const { id, file } = event.data || {};
  try {
    const md5 = await md5Blob(file);
    self.postMessage({ id, ok: true, md5 });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.message || error) });
  }
};
