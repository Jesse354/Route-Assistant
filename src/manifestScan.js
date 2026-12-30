// Manifest photo queue, resize/compress, and multi-page merge helpers.
// Pure functions stay Node-testable; canvas work runs only in the browser.

import { PHOTO_CHOOSE, PHOTO_UNREADABLE } from './uiCopy.js';
import { dedupeManifestStops, normalizeScannedStop } from './scanMapping.js';

export const MANIFEST_ACCEPT = 'image/jpeg,image/jpg,image/png,image/webp,.jpg,.jpeg,.JPG,.JPEG,.png,.PNG,.webp,.WEBP';

export function isLikelyManifestImage(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '');
  if (/\.(heic|heif)$/i.test(name) || /^image\/(heic|heif|heic-sequence|heif-sequence)$/i.test(type)) {
    return false;
  }
  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/png' || type === 'image/webp') return true;
  if (/\.(jpe?g|png|webp)$/i.test(name)) return true;
  if (!type || type === 'application/octet-stream') return !name;
  return false;
}

export const MANIFEST_MAX_SIDE = 2048;
export const MANIFEST_FALLBACK_MAX_SIDE = 1600;
export const MANIFEST_JPEG_QUALITY = 0.86;
export const MANIFEST_MIN_JPEG_QUALITY = 0.62;
export const MANIFEST_JPEG_QUALITY_STEP = 0.08;
export const MANIFEST_MAX_DATA_URL_CHARS = 2_200_000;
export const MANIFEST_MAX_PAGES = 12;

export function fitManifestDimensions(width, height, maxSide = MANIFEST_MAX_SIDE) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const cap = Math.max(1, Math.round(Number(maxSide) || MANIFEST_MAX_SIDE));
  const longest = Math.max(w, h);
  if (longest <= cap) return { width: w, height: h, scale: 1 };
  const scale = cap / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale
  };
}

export function jpegQualitySteps(
  start = MANIFEST_JPEG_QUALITY,
  min = MANIFEST_MIN_JPEG_QUALITY,
  step = MANIFEST_JPEG_QUALITY_STEP
) {
  const qualities = [];
  let q = Number(start);
  const floor = Number(min);
  const delta = Math.max(0.01, Number(step) || MANIFEST_JPEG_QUALITY_STEP);
  while (q > floor + 0.001) {
    qualities.push(Math.round(q * 100) / 100);
    q -= delta;
  }
  qualities.push(Math.round(floor * 100) / 100);
  return qualities;
}

export function estimateDataUrlBytes(dataUrl) {
  const raw = String(dataUrl || '');
  const comma = raw.indexOf(',');
  const b64 = comma >= 0 ? raw.slice(comma + 1) : raw;
  return Math.floor((b64.length * 3) / 4);
}

export function scanProgressText({ page, total, phase = 'scanning', donePage = 0 } = {}) {
  const n = Math.max(1, Number(total) || 1);
  const i = Math.min(n, Math.max(1, Number(page) || 1));
  if (phase === 'done' && donePage) {
    const finished = Math.min(n, Math.max(1, Number(donePage) || 1));
    if (finished >= n) return 'Page ' + finished + ' of ' + n + ' done.';
    return 'Page ' + finished + ' of ' + n + ' done — Scanning page ' + (finished + 1) + ' of ' + n + '...';
  }
  if (phase === 'failed') return 'Page ' + i + ' of ' + n + ' failed.';
  return 'Scanning page ' + i + ' of ' + n + '...';
}

export function mergeManifestPageStops(pages, profile = {}) {
  const list = Array.isArray(pages) ? pages : [];
  const merged = [];
  for (const page of list) {
    if (!page || page.status === 'failed' || page.status === 'queued' || page.status === 'scanning') continue;
    const stops = Array.isArray(page.stops) ? page.stops : [];
    for (const stop of stops) {
      if (!stop || typeof stop !== 'object') continue;
      merged.push(normalizeScannedStop(stop));
    }
  }
  return dedupeManifestStops(merged, profile);
}

export function failedManifestPages(pages) {
  return (Array.isArray(pages) ? pages : [])
    .map((page, index) => ({ page, index }))
    .filter((row) => row.page && row.page.status === 'failed');
}

export function extractedManifestStopCount(pages, profile = {}) {
  return mergeManifestPageStops(pages, profile).length;
}

export function isTransientScanError(err) {
  if (!err) return false;
  if (err.code === 'CANCELED' || err.code === 'UNCONFIGURED' || err.code === 'UNREADABLE' || err.code === 'OFFLINE' || err.code === 'TIMEOUT') return false;
  if (err.code === 'NETWORK') return true;
  if (err.name === 'AbortError') return err.code !== 'CANCELED' && err.code !== 'TIMEOUT';
  const status = Number(err.status);
  if (status === 504) return false;
  if (status === 502) {
    const upstream = err.upstreamStatus;
    if (Number.isInteger(upstream) && upstream >= 400 && upstream < 500 && upstream !== 408 && upstream !== 429) {
      return false;
    }
    return true;
  }
  if (status === 408 || status === 429 || status === 503) return true;
  return false;
}

function canvasToJpegDataUrl(canvas, quality) {
  try {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl && dataUrl.startsWith('data:image/jpeg')) return dataUrl;
  } catch (_) {}
  return '';
}

async function canvasToJpegDataUrlAsync(canvas, quality) {
  const sync = canvasToJpegDataUrl(canvas, quality);
  if (sync) return sync;
  if (typeof canvas.toBlob !== 'function') return '';
  const blob = await new Promise((resolve) => {
    try { canvas.toBlob(resolve, 'image/jpeg', quality); } catch (_) { resolve(null); }
  });
  if (!blob) return '';
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not compress that photo.'));
    reader.readAsDataURL(blob);
  });
}

function makeCanvas(width, height) {
  if (typeof document !== 'undefined' && document.createElement) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height);
  }
  return null;
}

async function decodeManifestBitmap(file) {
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
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(PHOTO_UNREADABLE));
        el.src = url;
      });
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  throw new Error(PHOTO_UNREADABLE);
}

function sourceSize(source) {
  const width = source.width || source.naturalWidth || source.videoWidth || 0;
  const height = source.height || source.naturalHeight || source.videoHeight || 0;
  return { width, height };
}

async function drawCompressedJpeg(source, maxSide) {
  const size = sourceSize(source);
  if (!size.width || !size.height) throw new Error('Could not read that photo size.');
  const fitted = fitManifestDimensions(size.width, size.height, maxSide);
  const canvas = makeCanvas(fitted.width, fitted.height);
  if (!canvas) throw new Error('This phone could not prepare the photo canvas.');
  const ctx = canvas.getContext && canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('This phone could not prepare the photo canvas.');
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, fitted.width, fitted.height);
  ctx.drawImage(source, 0, 0, fitted.width, fitted.height);
  return { canvas, fitted };
}

export async function compressManifestImage(file, {
  maxSide = MANIFEST_MAX_SIDE,
  maxChars = MANIFEST_MAX_DATA_URL_CHARS
} = {}) {
  if (!file) throw new Error(PHOTO_CHOOSE);
  let source;
  try {
    source = await decodeManifestBitmap(file);
  } catch (_) {
    throw new Error(PHOTO_UNREADABLE);
  }
  try {
    const sides = [maxSide];
    if (maxSide > MANIFEST_FALLBACK_MAX_SIDE) sides.push(MANIFEST_FALLBACK_MAX_SIDE);
    let lastDataUrl = '';
    for (const side of sides) {
      const { canvas } = await drawCompressedJpeg(source, side);
      for (const quality of jpegQualitySteps()) {
        const dataUrl = await canvasToJpegDataUrlAsync(canvas, quality);
        if (!dataUrl) continue;
        lastDataUrl = dataUrl;
        if (dataUrl.length <= maxChars) {
          return {
            dataUrl,
            width: canvas.width,
            height: canvas.height,
            quality,
            chars: dataUrl.length
          };
        }
      }
    }
    if (lastDataUrl && lastDataUrl.length <= maxChars) {
      return { dataUrl: lastDataUrl, chars: lastDataUrl.length };
    }
    throw new Error('That photo is still too large after compression. Try a closer picture.');
  } finally {
    if (source && typeof source.close === 'function') {
      try { source.close(); } catch (_) {}
    }
  }
}

export function resetScanPages(pages) {
  for (const page of Array.isArray(pages) ? pages : []) {
    if (page && page.previewUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try { URL.revokeObjectURL(page.previewUrl); } catch (_) {}
    }
  }
}
