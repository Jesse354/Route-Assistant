// Encrypted route-push helpers. Browser and Node 18+ via globalThis.crypto.subtle.
// Never log secrets, tokens, keys, mailbox ids, or plaintext.

export const ROUTE_PUSH_SECRET_BYTES = 32;
export const ROUTE_PUSH_PLAINTEXT_MAX_BYTES = 256 * 1024;
export const ROUTE_PUSH_MSG_ID_KEEP = 50;
export const ROUTE_PUSH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const ROUTE_PUSH_MAX_FUTURE_MS = 5 * 60 * 1000;
export const ROUTE_PUSH_PAIRING_PREFIX = 'RA1-';
export const ROUTE_PUSH_BAD_CHECKSUM = 'Pairing code checksum is invalid.';
export const ROUTE_PUSH_INFO_MAILBOX = 'ra-push v1 mailbox';
export const ROUTE_PUSH_INFO_READ = 'ra-push v1 read';
export const ROUTE_PUSH_INFO_WRITE = 'ra-push v1 write';
export const ROUTE_PUSH_INFO_ENC = 'ra-push v1 enc';
export const ROUTE_PUSH_INFO_DATE = 'ra-push v1 date';
export const ROUTE_PUSH_AAD_PREFIX = 'ra-push v1';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

function getSubtle() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle;
  }
  return null;
}

function getRandomBytes(len) {
  const buf = new Uint8Array(len);
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  throw new Error('Secure random number generator unavailable');
}

export function bytesToBase64Url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  const b64 = typeof btoa === 'function'
    ? btoa(bin)
    : Buffer.from(arr).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(text) {
  const raw = String(text == null ? '' : text).replace(/-/g, '+').replace(/_/g, '/');
  const pad = raw.length % 4 === 0 ? '' : '='.repeat(4 - (raw.length % 4));
  const b64 = raw + pad;
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export function utf8ByteLength(text) {
  return new TextEncoder().encode(String(text == null ? '' : text)).length;
}

export function isRoutePushDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export function generateRoutePushSecret() {
  return getRandomBytes(ROUTE_PUSH_SECRET_BYTES);
}

export function zeroBytes(bytes) {
  if (bytes && typeof bytes.fill === 'function') bytes.fill(0);
}

async function sha256Bytes(data) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data == null ? '' : data));
  return new Uint8Array(await subtle.digest('SHA-256', bytes));
}

export async function sha256Base64Url(data) {
  return bytesToBase64Url(await sha256Bytes(data));
}

export async function pairingChecksum(secretBytes) {
  const digest = await sha256Bytes(secretBytes);
  return bytesToBase64Url(digest).slice(0, 4);
}

export async function formatPairingCode(secretBytes) {
  const secret = secretBytes instanceof Uint8Array ? secretBytes : base64UrlToBytes(secretBytes);
  if (!secret || secret.length !== ROUTE_PUSH_SECRET_BYTES) throw new Error('Invalid pairing secret');
  const checksum = await pairingChecksum(secret);
  return ROUTE_PUSH_PAIRING_PREFIX + bytesToBase64Url(secret) + '-' + checksum;
}

export function pairingCodeDisplayGroups(code) {
  const raw = String(code == null ? '' : code).replace(/\s+/g, '');
  const groups = [];
  for (let i = 0; i < raw.length; i += 4) groups.push(raw.slice(i, i + 4));
  return groups.join(' ');
}

export async function parsePairingCode(code) {
  const raw = String(code == null ? '' : code).trim().replace(/\s+/g, '');
  if (!raw.startsWith(ROUTE_PUSH_PAIRING_PREFIX)) {
    return { ok: false, error: ROUTE_PUSH_BAD_CHECKSUM };
  }
  const rest = raw.slice(ROUTE_PUSH_PAIRING_PREFIX.length);
  const split = rest.lastIndexOf('-');
  if (split <= 0) return { ok: false, error: ROUTE_PUSH_BAD_CHECKSUM };
  const secretPart = rest.slice(0, split);
  const checksum = rest.slice(split + 1);
  if (!B64URL_RE.test(secretPart) || checksum.length !== 4 || !B64URL_RE.test(checksum)) {
    return { ok: false, error: ROUTE_PUSH_BAD_CHECKSUM };
  }
  let secret;
  try {
    secret = base64UrlToBytes(secretPart);
  } catch (_) {
    return { ok: false, error: ROUTE_PUSH_BAD_CHECKSUM };
  }
  if (secret.length !== ROUTE_PUSH_SECRET_BYTES) {
    zeroBytes(secret);
    return { ok: false, error: ROUTE_PUSH_BAD_CHECKSUM };
  }
  const expected = await pairingChecksum(secret);
  if (expected !== checksum) {
    zeroBytes(secret);
    return { ok: false, error: ROUTE_PUSH_BAD_CHECKSUM };
  }
  return { ok: true, secret };
}

async function hkdfBits(secretBytes, info, length) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  const baseKey = await subtle.importKey('raw', secretBytes, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(info)
    },
    baseKey,
    length * 8
  );
  return new Uint8Array(bits);
}

export async function deriveRoutePushKeys(secretBytes) {
  const secret = secretBytes instanceof Uint8Array ? secretBytes : base64UrlToBytes(secretBytes);
  if (!secret || secret.length !== ROUTE_PUSH_SECRET_BYTES) throw new Error('Invalid pairing secret');
  const mailboxBytes = await hkdfBits(secret, ROUTE_PUSH_INFO_MAILBOX, 16);
  const readBytes = await hkdfBits(secret, ROUTE_PUSH_INFO_READ, 32);
  const writeBytes = await hkdfBits(secret, ROUTE_PUSH_INFO_WRITE, 32);
  const encBytes = await hkdfBits(secret, ROUTE_PUSH_INFO_ENC, 32);
  const dateBytes = await hkdfBits(secret, ROUTE_PUSH_INFO_DATE, 32);
  const subtle = getSubtle();
  const encKey = await subtle.importKey('raw', encBytes, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const dateKey = await subtle.importKey('raw', dateBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const keys = {
    mailboxId: bytesToBase64Url(mailboxBytes),
    readToken: bytesToBase64Url(readBytes),
    writeToken: bytesToBase64Url(writeBytes),
    readHash: await sha256Base64Url(readBytes),
    writeHash: await sha256Base64Url(writeBytes),
    encKey,
    dateKey,
    mailboxBytes,
    readBytes,
    writeBytes,
    encBytes,
    dateBytes
  };
  return keys;
}

export function dropDerivedRoutePushKeys(keys) {
  if (!keys || typeof keys !== 'object') return;
  zeroBytes(keys.mailboxBytes);
  zeroBytes(keys.readBytes);
  zeroBytes(keys.writeBytes);
  zeroBytes(keys.encBytes);
  zeroBytes(keys.dateBytes);
  keys.mailboxId = '';
  keys.readToken = '';
  keys.writeToken = '';
  keys.readHash = '';
  keys.writeHash = '';
  keys.encKey = null;
  keys.dateKey = null;
}

export async function routePushDateTag(dateKey, date) {
  const subtle = getSubtle();
  if (!subtle || !dateKey) throw new Error('Date key unavailable');
  if (!isRoutePushDate(date)) throw new Error('Invalid date');
  const sig = await subtle.sign('HMAC', dateKey, new TextEncoder().encode(date));
  return bytesToBase64Url(new Uint8Array(sig)).slice(0, 22);
}

export function routePushAad(mailboxId, date) {
  return ROUTE_PUSH_AAD_PREFIX + '|' + String(mailboxId || '') + '|' + String(date || '');
}

function shiftDate(date, days) {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

export function candidateRoutePushDates({ today, extraDates = [], backDays = 60, forwardDays = 60 } = {}) {
  const seen = new Set();
  const out = [];
  const add = (value) => {
    if (!isRoutePushDate(value) || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  for (const extra of extraDates || []) add(extra);
  const origin = isRoutePushDate(today) ? today : '';
  if (origin) {
    add(origin);
    for (let i = 1; i <= backDays; i++) add(shiftDate(origin, -i));
    for (let i = 1; i <= forwardDays; i++) add(shiftDate(origin, i));
  }
  return out;
}

export async function findDateForTag(dateKey, dateTag, options = {}) {
  const tag = String(dateTag || '');
  if (!tag) return '';
  const dates = candidateRoutePushDates(options);
  for (const date of dates) {
    const computed = await routePushDateTag(dateKey, date);
    if (computed === tag) return date;
  }
  return '';
}

export function randomRoutePushMsgId() {
  return bytesToBase64Url(getRandomBytes(16));
}

export async function encryptRoutePushMessage({ secretBytes, keys, date, route, createdAt = Date.now(), msgId = '' } = {}) {
  const derived = keys || await deriveRoutePushKeys(secretBytes);
  const payload = {
    v: 1,
    msgId: msgId || randomRoutePushMsgId(),
    date,
    createdAt: Number(createdAt) || Date.now(),
    route
  };
  const plaintext = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(plaintext);
  if (bytes.length > ROUTE_PUSH_PLAINTEXT_MAX_BYTES) {
    throw new Error('Route is too large to send.');
  }
  const iv = getRandomBytes(12);
  const subtle = getSubtle();
  const aad = new TextEncoder().encode(routePushAad(derived.mailboxId, date));
  const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, derived.encKey, bytes);
  return {
    mailboxId: derived.mailboxId,
    dateTag: await routePushDateTag(derived.dateKey, date),
    body: {
      v: 1,
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(new Uint8Array(cipherBuf))
    },
    msgId: payload.msgId
  };
}

export async function decryptRoutePushMessage({ keys, mailboxId, date, iv, ct }) {
  const subtle = getSubtle();
  if (!subtle || !keys || !keys.encKey) throw new Error('open-failed');
  const ivBytes = base64UrlToBytes(iv);
  const ctBytes = base64UrlToBytes(ct);
  if (ivBytes.length !== 12) throw new Error('open-failed');
  const aad = new TextEncoder().encode(routePushAad(mailboxId || keys.mailboxId, date));
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes, additionalData: aad },
    keys.encKey,
    ctBytes
  );
  const text = new TextDecoder().decode(plainBuf);
  if (utf8ByteLength(text) > ROUTE_PUSH_PLAINTEXT_MAX_BYTES) throw new Error('open-failed');
  return JSON.parse(text);
}

export function inspectPushPlaintext(plain, { expectedDate, now = Date.now(), importedMsgIds = [] } = {}) {
  if (!plain || typeof plain !== 'object' || Array.isArray(plain)) return { ok: false, reason: 'open-failed' };
  if (plain.v !== 1) return { ok: false, reason: 'open-failed' };
  if (typeof plain.msgId !== 'string' || !B64URL_RE.test(plain.msgId) || plain.msgId.length < 16) {
    return { ok: false, reason: 'open-failed' };
  }
  if (!isRoutePushDate(plain.date)) return { ok: false, reason: 'open-failed' };
  if (expectedDate && plain.date !== expectedDate) return { ok: false, reason: 'date-mismatch' };
  const createdAt = Number(plain.createdAt);
  if (!Number.isFinite(createdAt)) return { ok: false, reason: 'open-failed' };
  if (createdAt > now + ROUTE_PUSH_MAX_FUTURE_MS) return { ok: false, reason: 'future' };
  if (createdAt < now - ROUTE_PUSH_MAX_AGE_MS) return { ok: false, reason: 'stale' };
  const seen = Array.isArray(importedMsgIds) ? importedMsgIds : [];
  if (seen.includes(plain.msgId)) return { ok: false, reason: 'replay' };
  if (!plain.route || typeof plain.route !== 'object' || Array.isArray(plain.route)) {
    return { ok: false, reason: 'open-failed' };
  }
  if (plain.route.date && plain.route.date !== plain.date) return { ok: false, reason: 'date-mismatch' };
  return { ok: true, msgId: plain.msgId, date: plain.date, createdAt, route: plain.route };
}

export function rememberImportedMsgId(list, msgId) {
  const next = Array.isArray(list) ? list.filter((id) => id && id !== msgId) : [];
  next.push(String(msgId || ''));
  while (next.length > ROUTE_PUSH_MSG_ID_KEEP) next.shift();
  return next.filter(Boolean);
}

export function normalizeRoutePushSettings(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const secret = typeof src.secret === 'string' ? src.secret.trim() : '';
  let secretOk = false;
  if (secret && B64URL_RE.test(secret)) {
    try {
      secretOk = base64UrlToBytes(secret).length === ROUTE_PUSH_SECRET_BYTES;
    } catch (_) {
      secretOk = false;
    }
  }
  const pairedAt = typeof src.pairedAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(src.pairedAt)
    ? src.pairedAt.slice(0, 10)
    : '';
  const importedMsgIds = Array.isArray(src.importedMsgIds)
    ? src.importedMsgIds.filter((id) => typeof id === 'string' && B64URL_RE.test(id)).slice(-ROUTE_PUSH_MSG_ID_KEEP)
    : [];
  if (!secretOk) {
    return { secret: '', pairedAt: '', importedMsgIds: [] };
  }
  return { secret, pairedAt, importedMsgIds };
}

export function stripRoutePushFromState(state) {
  if (!state || typeof state !== 'object') return state;
  const copy = JSON.parse(JSON.stringify(state));
  if (copy.settings && typeof copy.settings === 'object') {
    delete copy.settings.routePush;
  }
  return copy;
}
