// Phone-side route-push network helpers. Never logs tokens, keys, mailbox ids, or bodies.

import { AI_PROXY_BASE } from './aiClient.js';
import {
  decryptRoutePushMessage,
  deriveRoutePushKeys,
  dropDerivedRoutePushKeys,
  findDateForTag,
  inspectPushPlaintext
} from './routePush.js';
import { validateRouteFileObject } from './routeFile.js';

export const ROUTE_PUSH_BASE = AI_PROXY_BASE;
export const ROUTE_PUSH_POLL_MS = 2 * 60 * 1000;
export const ROUTE_PUSH_BACKOFF_MAX_MS = 16 * 60 * 1000;

function pushUrl(path) {
  return String(ROUTE_PUSH_BASE).replace(/\/+$/, '') + path;
}

function isOffline() {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch (_) {
    return false;
  }
}

async function pushFetch(path, { method = 'GET', token = '', body = null } = {}) {
  if (isOffline()) {
    const err = new Error('offline');
    err.code = 'OFFLINE';
    throw err;
  }
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body != null) headers['Content-Type'] = 'application/json';
  const resp = await fetch(pushUrl(path), {
    method,
    headers,
    body: body != null ? JSON.stringify(body) : undefined
  });
  return resp;
}

export async function registerRoutePushMailbox(keys, { previousReadToken = '' } = {}) {
  const headersToken = previousReadToken || '';
  const resp = await pushFetch('/push/register', {
    method: 'POST',
    token: headersToken,
    body: {
      mailboxId: keys.mailboxId,
      readHash: keys.readHash,
      writeHash: keys.writeHash
    }
  });
  return resp;
}

export async function deleteRoutePushMailbox(keys) {
  return pushFetch('/push/' + keys.mailboxId, { method: 'DELETE', token: keys.readToken });
}

export async function ackRoutePushSlot(keys, dateTag) {
  return pushFetch('/push/' + keys.mailboxId + '/' + dateTag, { method: 'DELETE', token: keys.readToken });
}

export async function fetchRoutePushSlots(keys) {
  const resp = await pushFetch('/push/' + keys.mailboxId, { method: 'GET', token: keys.readToken });
  return resp;
}

export async function openRoutePushSlot({
  keys,
  slot,
  today,
  extraDates = [],
  importedMsgIds = [],
  now = Date.now(),
  profile
} = {}) {
  const dateTag = slot && slot.dateTag;
  const date = await findDateForTag(keys.dateKey, dateTag, { today, extraDates });
  if (!date) return { ok: false, definite: true, dateTag, reason: 'open-failed' };
  let plain;
  try {
    plain = await decryptRoutePushMessage({
      keys,
      mailboxId: keys.mailboxId,
      date,
      iv: slot.iv,
      ct: slot.ct
    });
  } catch (_) {
    return { ok: false, definite: true, dateTag, date, reason: 'open-failed' };
  }
  const inspected = inspectPushPlaintext(plain, { expectedDate: date, now, importedMsgIds });
  plain = null;
  if (!inspected.ok) {
    return {
      ok: false,
      definite: inspected.reason !== 'future',
      dateTag,
      date,
      reason: inspected.reason
    };
  }
  const validated = validateRouteFileObject(inspected.route, { profile });
  if (!validated.ok) {
    return { ok: false, definite: true, dateTag, date, msgId: inspected.msgId, reason: 'validation' };
  }
  return {
    ok: true,
    dateTag,
    date: validated.date,
    msgId: inspected.msgId,
    createdAt: inspected.createdAt,
    result: validated
  };
}

export { deriveRoutePushKeys, dropDerivedRoutePushKeys };
