// Background client for the Route Assistant Cloudflare Worker.
// The Worker URL is fixed; drivers never configure it in Settings.

export const AI_PROXY_BASE = 'https://route-assistant.curtis-jesse22.workers.dev';
export const AI_TIMEOUT_MS = 30000;
export const AI_UNCONFIGURED_MESSAGE =
  'Voice memo and manifest scan will turn on once the server key is added. Everything else works offline.';

let activeController = null;

export function abortAiRequest() {
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
}

export function aiErrorMessage(err) {
  if (!err) return 'The AI helper could not finish that request. Try again, or log the stop by hand.';
  if (err.code === 'UNCONFIGURED' || err.status === 503) return AI_UNCONFIGURED_MESSAGE;
  if (err.name === 'AbortError' || err.code === 'TIMEOUT') {
    return err.code === 'CANCELED'
      ? 'Canceled.'
      : 'That request timed out. Check your connection and try again.';
  }
  return err.message ? String(err.message) : 'The AI helper could not finish that request. Try again, or log the stop by hand.';
}

async function requestJson(path, { method = 'GET', body = null, timeoutMs = AI_TIMEOUT_MS, fetchImpl = fetch } = {}) {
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
      const abortErr = new Error(timedOut ? 'That request timed out. Check your connection and try again.' : 'Canceled.');
      abortErr.name = 'AbortError';
      abortErr.code = timedOut ? 'TIMEOUT' : 'CANCELED';
      throw abortErr;
    }
    throw new Error('Could not reach the AI helper. Check your connection and try again.');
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

  if (resp.status === 503 || (data && data.code === 'UNCONFIGURED')) {
    const err = new Error(AI_UNCONFIGURED_MESSAGE);
    err.code = 'UNCONFIGURED';
    err.status = 503;
    throw err;
  }
  if (!resp.ok) {
    const err = new Error((data && (data.error || data.detail)) || 'The AI helper could not finish that request.');
    err.status = resp.status;
    err.code = data && data.code;
    throw err;
  }
  return data || {};
}

export async function fetchAiHealth(opts = {}) {
  return requestJson('/health', { method: 'GET', ...opts });
}

export async function parseVoiceMemo(payload, opts = {}) {
  return requestJson('/api/voice-parse', { method: 'POST', body: payload, ...opts });
}

export async function scanManifestPhoto(imageDataUrl, opts = {}) {
  const { itemTypes, useProductSpecifics, productDisplayMode, ...rest } = opts;
  return requestJson('/api/manifest-scan', {
    method: 'POST',
    body: { imageDataUrl, itemTypes, useProductSpecifics, productDisplayMode },
    ...rest
  });
}

export function validateImageDataUrl(value) {
  const dataUrl = String(value || '');
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(dataUrl)) {
    return { ok: false, error: 'Choose a JPEG, PNG, or WebP photo.' };
  }
  if (dataUrl.length > 2_400_000) {
    return { ok: false, error: 'That photo is too large. Try a closer picture.' };
  }
  return { ok: true, dataUrl };
}
