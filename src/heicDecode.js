// HEIC/HEIF detection and on-device decode. Converts to a canvas/bitmap for JPEG upload.
// Worker uploads stay JPEG/PNG/WebP; this module never sends HEIC to the network.

import { HEIC_UNREADABLE } from './uiCopy.js';

export const HEIC_DECODE_TIMEOUT_MS = 8000;
export const MANIFEST_ACCEPT = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.JPG,.JPEG,.png,.PNG,.webp,.WEBP,.heic,.heif,.HEIC,.HEIF,image/*';

const HEIC_EXT = /\.(heic|heif)$/i;
const HEIC_MIME = /^image\/(heic|heif|heic-sequence|heif-sequence)$/i;

export function fileExtension(name) {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1) : '';
}

export function isHeicMimeOrName(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  if (HEIC_MIME.test(type)) return true;
  return HEIC_EXT.test(String(file.name || ''));
}

export function hasHeifMagic(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (buf.length < 12) return false;
  const tag = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
  if (tag !== 'ftyp') return false;
  const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]).toLowerCase();
  if (brand === 'heic' || brand === 'heif' || brand === 'heix' || brand === 'hevc' || brand === 'mif1' || brand === 'msf1') {
    return true;
  }
  const extra = String.fromCharCode(...buf.slice(16, Math.min(buf.length, 32))).toLowerCase();
  return extra.includes('heic') || extra.includes('heif') || extra.includes('mif1');
}

export async function readFileBytes(file) {
  if (!file) return new Uint8Array();
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Uint8Array();
}

export async function isHeicFile(file) {
  if (isHeicMimeOrName(file)) return true;
  try {
    const bytes = await readFileBytes(file);
    return hasHeifMagic(bytes);
  } catch (_) {
    return false;
  }
}

export function isLikelyManifestImage(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  if (type.startsWith('image/')) return true;
  if (HEIC_MIME.test(type) || HEIC_EXT.test(String(file.name || ''))) return true;
  if (!type || type === 'application/octet-stream') {
    const name = String(file.name || '');
    if (!name) return true;
    return /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(name);
  }
  return /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(String(file.name || ''));
}

function heicError(message = HEIC_UNREADABLE) {
  const err = new Error(message);
  err.code = 'HEIC_UNREADABLE';
  return err;
}

export function withTimeout(promise, ms, message = HEIC_UNREADABLE) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(heicError(message)), Math.max(1, Number(ms) || HEIC_DECODE_TIMEOUT_MS));
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function canvasFromRgba(width, height, data) {
  if (typeof document === 'undefined' || !document.createElement) {
    throw heicError();
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw heicError();
  const imageData = new ImageData(data, width, height);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

async function decodeNativeHeic(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (_) {
      try { return await createImageBitmap(file); } catch (_) {}
    }
  }
  if (typeof Image === 'function' && typeof URL !== 'undefined' && URL.createObjectURL) {
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(heicError());
        el.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  throw heicError();
}

async function decodeWithHeifer(bytes) {
  const mod = await import('./vendor/heifer-js/index.js');
  const decoded = await mod.decode(bytes);
  if (!decoded || !decoded.width || !decoded.height || !decoded.data) throw heicError();
  const canvas = canvasFromRgba(decoded.width, decoded.height, decoded.data);
  decoded.data = null;
  return canvas;
}

export async function decodeHeicFile(file, { timeoutMs = HEIC_DECODE_TIMEOUT_MS } = {}) {
  const work = (async () => {
    try {
      const native = await decodeNativeHeic(file);
      const width = native.width || native.naturalWidth || 0;
      const height = native.height || native.naturalHeight || 0;
      if (width && height) return native;
      if (native && typeof native.close === 'function') native.close();
    } catch (_) {}
    const bytes = await readFileBytes(file);
    if (!bytes.length) throw heicError();
    try {
      return await decodeWithHeifer(bytes);
    } catch (_) {
      throw heicError();
    }
  })();
  return withTimeout(work, timeoutMs, HEIC_UNREADABLE);
}
