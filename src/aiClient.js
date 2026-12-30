// Background client for the Route Assistant Cloudflare Worker.
// The Worker URL is fixed; drivers never configure it in Settings.

import { PHOTO_CHOOSE } from './uiCopy.js';

export const AI_PROXY_BASE = 'https://route-assistant.curtis-jesse22.workers.dev';
export const AI_TIMEOUT_MS = 30000;
export const MANIFEST_SCAN_TIMEOUT_MS = 90000;
export const MANIFEST_SCAN_RETRIES = 1;
export const AI_UNCONFIGURED_MESSAGE =
  'Voice memo and manifest scan will turn on once the server key is added. Everything else works offline.';

let activeController = null;

export function abortAiRequest() {
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
}

function isOffline() {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch (_) {
    return false;
  }
}

function helperLabel(serviceLabel) {
  const label = String(serviceLabel || '').trim();
  return label || 'AI helper';
}

export function aiErrorMessage(err, serviceLabel = 'AI helper') {
  const helper = helperLabel(serviceLabel);
  if (!err) return 'The ' + helper + ' could not finish that request. Try again, or log the stop by hand.';
  if (err.code === 'UNCONFIGURED' || (err.status === 503 && err.code !== 'UPSTREAM')) return AI_UNCONFIGURED_MESSAGE;
  if (err.code === 'CANCELED') return 'Canceled.';
  if (err.code === 'TIMEOUT' || err.status === 504 || (err.name === 'AbortError' && err.code !== 'CANCELED')) {
    return 'That request timed out. The ' + helper + ' took too long to respond. Try again.';
  }
  if (err.code === 'OFFLINE' || isOffline()) {
    return 'You appear to be offline. Reconnect and try again.';
  }
  if (err.code === 'NETWORK') {
    return 'Could not reach the ' + helper + '. Check your connection and try again.';
  }
  const status = Number(err.status);
  const upstream = Number(err.upstreamStatus);
  if (status === 400 || status === 413 || status === 415 || status === 422) {
    return (err.message ? String(err.message) : 'The ' + helper + ' rejected that request.') + ' (HTTP ' + status + ')';
  }
  if (status >= 400 && status < 500) {
    return (err.message ? String(err.message) : 'The ' + helper + ' rejected that request.') + ' (HTTP ' + status + ')';
  }
  if (status >= 500) {
    const extra = Number.isInteger(upstream) ? ', upstream HTTP ' + upstream : '';
    return (err.message ? String(err.message) : 'The ' + helper + ' had a server error.') + ' (HTTP ' + status + extra + ')';
  }
  return err.message ? String(err.message) : 'The ' + helper + ' could not finish that request. Try again, or log the stop by hand.';
}

function sleep(ms, sleepImpl) {
  if (typeof sleepImpl === 'function') return sleepImpl(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isTransientAiError(err) {
  if (!err) return false;
  if (err.code === 'CANCELED' || err.code === 'UNCONFIGURED' || err.code === 'UNREADABLE' || err.code === 'OFFLINE' || err.code === 'TIMEOUT') return false;
  if (err.code === 'NETWORK') return true;
  const status = Number(err.status);
  if (status === 504) return false;
  if (status === 502) {
    const upstream = err.upstreamStatus;
    if (Number.isInteger(upstream) && upstream >= 400 && upstream < 500 && upstream !== 408 && upstream !== 429) {
      return false;
    }
    return true;
  }
  return status === 408 || status === 429 || status === 503;
}

async function requestJson(path, { method = 'GET', body = null, timeoutMs = AI_TIMEOUT_MS, fetchImpl = fetch, serviceLabel = 'AI helper' } = {}) {
  const helper = helperLabel(serviceLabel);
  abortAiRequest();
  const controller = new AbortController();
  activeController = controller;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let resp;
  try {
    resp = await fetchImpl(AI_PROXY_BASE + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
  } catch (err) {
    if ((err && err.name === 'AbortError') || timedOut) {
      const abortErr = new Error(timedOut
        ? 'That request timed out. The ' + helper + ' took too long to respond. Try again.'
        : 'Canceled.');
      abortErr.name = 'AbortError';
      abortErr.code = timedOut ? 'TIMEOUT' : 'CANCELED';
      throw abortErr;
    }
    const offline = isOffline();
    const netErr = new Error(offline
      ? 'You appear to be offline. Reconnect and try again.'
      : 'Could not reach the ' + helper + '. Check your connection and try again.');
    netErr.code = offline ? 'OFFLINE' : 'NETWORK';
    throw netErr;
  } finally {
    clearTimeout(timer);
    if (activeController === controller) activeController = null;
  }

  let data = null;
  try {
    data = await resp.json();
  } catch (_) {
    data = null;
  }

  if (resp.status === 503 && !(data && data.code === 'UPSTREAM')) {
    const err = new Error(AI_UNCONFIGURED_MESSAGE);
    err.code = (data && data.code) || 'UNCONFIGURED';
    err.status = 503;
    throw err;
  }
  if (data && data.code === 'UNCONFIGURED') {
    const err = new Error(AI_UNCONFIGURED_MESSAGE);
    err.code = 'UNCONFIGURED';
    err.status = resp.status || 503;
    throw err;
  }
  if (!resp.ok) {
    const timeout = resp.status === 504 || (data && data.code === 'TIMEOUT');
    const err = new Error(
      timeout
        ? ((data && data.error) || 'That request timed out. The ' + helper + ' took too long to respond. Try again.')
        : ((data && (data.error || data.detail)) || 'The ' + helper + ' could not finish that request.')
    );
    err.status = resp.status;
    err.code = timeout ? 'TIMEOUT' : (data && data.code);
    if (data && Number.isInteger(data.upstreamStatus)) err.upstreamStatus = data.upstreamStatus;
    throw err;
  }
  return data || {};
}

export async function fetchAiHealth(opts = {}) {
  return requestJson('/health', { method: 'GET', timeoutMs: 15000, ...opts });
}

export async function parseVoiceMemo(payload, opts = {}) {
  return requestJson('/api/voice-parse', { method: 'POST', body: payload, ...opts });
}

export async function scanManifestPhoto(imageDataUrl, opts = {}) {
  const {
    itemTypes,
    useProductSpecifics,
    productDisplayMode,
    printedProductCodes,
    retries = MANIFEST_SCAN_RETRIES,
    retryDelayMs = 800,
    sleepImpl,
    timeoutMs = MANIFEST_SCAN_TIMEOUT_MS,
    serviceLabel = 'scan helper',
    ...rest
  } = opts;
  const attempts = Math.max(0, Number(retries) || 0) + 1;
  let lastErr = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await requestJson('/api/manifest-scan', {
        method: 'POST',
        body: {
          imageDataUrl,
          itemTypes,
          useProductSpecifics,
          productDisplayMode,
          ...(printedProductCodes === true ? { printedProductCodes: true } : {})
        },
        timeoutMs,
        serviceLabel,
        ...rest
      });
    } catch (err) {
      lastErr = err;
      if (!isTransientAiError(err) || attempt === attempts - 1) throw err;
      await sleep(retryDelayMs * Math.pow(2, attempt), sleepImpl);
    }
  }
  throw lastErr;
}

export function validateImageDataUrl(value) {
  const dataUrl = String(value || '');
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(dataUrl)) {
    return { ok: false, error: PHOTO_CHOOSE };
  }
  if (dataUrl.length > 2_400_000) {
    return { ok: false, error: 'That photo is too large. Try a closer picture.' };
  }
  return { ok: true, dataUrl };
}
