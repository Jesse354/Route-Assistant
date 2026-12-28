// Hardened client-side encryption at rest (AES-256-GCM via Web Crypto API).
// Keeps customer PII encrypted in localStorage & IndexedDB with zero external dependencies.

const KEY_DB_NAME = 'route-assistant-keys';
const KEY_STORE = 'keys';
const DEVICE_KEY_ID = 'device_aes_gcm_v1';
export const PBKDF2_ITERATIONS = 600000;
export const LEGACY_PBKDF2_ITERATIONS = 250000;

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

function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Cryptographically random hex string (default 128-bit). */
export function randomHex(byteLen = 16) {
  return bytesToHex(getRandomBytes(byteLen));
}

export function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isCryptoAvailable() {
  return !!getSubtle();
}

function openKeyDb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(KEY_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(KEY_STORE)) {
          req.result.createObjectStore(KEY_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function idbGetKey(id) {
  const db = await openKeyDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(KEY_STORE, 'readonly').objectStore(KEY_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function idbPutKey(id, key) {
  const db = await openKeyDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(KEY_STORE, 'readwrite');
      tx.objectStore(KEY_STORE).put(key, id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

/** Read the existing device AES-256-GCM key. Never mints a replacement key. */
export async function getExistingDeviceKey() {
  const subtle = getSubtle();
  if (!subtle) return null;
  return idbGetKey(DEVICE_KEY_ID);
}

/** Generate or retrieve a non-extractable device AES-256-GCM key stored in IndexedDB. */
export async function getOrCreateDeviceKey() {
  const subtle = getSubtle();
  if (!subtle) return null;
  const existing = await getExistingDeviceKey();
  if (existing) return existing;
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const stored = await idbPutKey(DEVICE_KEY_ID, key);
  if (!stored) {
    const raced = await getExistingDeviceKey();
    if (raced) return raced;
  }
  return key;
}

/** Derive an AES-256-GCM key from a user PIN or backup passphrase using PBKDF2-SHA256. */
export async function deriveKeyFromSecret(secret, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey('raw', enc.encode(String(secret)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Encrypt a JSON-serializable object with an AES-256-GCM CryptoKey. */
export async function encryptJson(data, key, meta = {}) {
  const subtle = getSubtle();
  if (!subtle || !key) throw new Error('Encryption key unavailable');
  const iv = getRandomBytes(12);
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return {
    v: 2,
    alg: 'AES-256-GCM',
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
    ...meta
  };
}

/** Decrypt an AES-256-GCM envelope produced by encryptJson. */
export async function decryptJson(envelope, key) {
  const subtle = getSubtle();
  if (!subtle || !key) throw new Error('Decryption key unavailable');
  if (!envelope || !envelope.iv || !envelope.ct) throw new Error('Invalid encrypted payload');
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ct);
  const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

/** Create a passphrase-encrypted portable backup envelope. */
export async function encryptBackup(data, passphrase) {
  const salt = getRandomBytes(16);
  const key = await deriveKeyFromSecret(passphrase, salt, PBKDF2_ITERATIONS);
  return encryptJson(data, key, {
    kind: 'route-assistant-encrypted-backup',
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    exportedAt: new Date().toISOString()
  });
}

/** Decrypt a passphrase-encrypted backup envelope. */
export async function decryptBackup(envelope, passphrase) {
  if (!envelope || !envelope.salt) throw new Error('Not an encrypted Route Assistant backup');
  const salt = base64ToBytes(envelope.salt);
  const iter = Number(envelope.iter) || PBKDF2_ITERATIONS;
  const key = await deriveKeyFromSecret(passphrase, salt, iter);
  return decryptJson(envelope, key);
}

/** Generate a fresh 16-byte random salt encoded as base64 (for PIN setup). */
export function generateSaltB64() {
  return bytesToBase64(getRandomBytes(16));
}

/** SHA-256 hex digest. Used only for legacy unsalted username registry fallback. */
export async function sha256Hex(text) {
  const subtle = getSubtle();
  const bytes = new TextEncoder().encode(String(text == null ? '' : text));
  if (subtle) {
    const digest = await subtle.digest('SHA-256', bytes);
    return bytesToHex(new Uint8Array(digest));
  }
  throw new Error('Web Crypto API unavailable');
}

export function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase();
}

export const DEVICE_USERNAME_HMAC_STORAGE_KEY = 'ra_device_username_hmac_v1';
const DEVICE_USERNAME_HMAC_IDB_ID = 'device_username_hmac_v1';
let deviceUsernameHmacSecretPromise = null;

function readLocalDeviceHmacSecret() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(DEVICE_USERNAME_HMAC_STORAGE_KEY);
    if (!raw) return null;
    const bytes = base64ToBytes(raw);
    return bytes && bytes.length === 32 ? bytes : null;
  } catch (_) {
    return null;
  }
}

function writeLocalDeviceHmacSecret(bytes) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DEVICE_USERNAME_HMAC_STORAGE_KEY, bytesToBase64(bytes));
  } catch (_) {}
}

function coerceHmacSecretBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array && value.length === 32) return value;
  if (value instanceof ArrayBuffer && value.byteLength === 32) return new Uint8Array(value);
  if (typeof value === 'string') {
    try {
      const bytes = base64ToBytes(value);
      return bytes && bytes.length === 32 ? bytes : null;
    } catch (_) {
      return null;
    }
  }
  return null;
}

/** Drop the in-memory HMAC secret cache after a full-device wipe. */
export function resetDeviceUsernameHmacSecretCache() {
  deviceUsernameHmacSecretPromise = null;
}

/**
 * Persist a random 256-bit per-device secret used to HMAC username registry keys.
 * Stored in IndexedDB when available, with a dedicated localStorage fallback.
 */
export async function getOrCreateDeviceUsernameHmacSecret() {
  if (!deviceUsernameHmacSecretPromise) {
    deviceUsernameHmacSecretPromise = (async () => {
      const fromIdb = coerceHmacSecretBytes(await idbGetKey(DEVICE_USERNAME_HMAC_IDB_ID));
      const fromLocal = readLocalDeviceHmacSecret();
      let secret = fromIdb || fromLocal;
      if (!secret) secret = getRandomBytes(32);
      writeLocalDeviceHmacSecret(secret);
      await idbPutKey(DEVICE_USERNAME_HMAC_IDB_ID, secret);
      return secret;
    })().catch((err) => {
      deviceUsernameHmacSecretPromise = null;
      throw err;
    });
  }
  return deviceUsernameHmacSecretPromise;
}

export async function hmacSha256Hex(keyBytes, message) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  const cryptoKey = await subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await subtle.sign(
    'HMAC',
    cryptoKey,
    new TextEncoder().encode(String(message == null ? '' : message))
  );
  return bytesToHex(new Uint8Array(sig));
}

/** Legacy unsalted SHA-256(username) registry key used before per-device HMAC. */
export async function legacyHashUsername(username) {
  return sha256Hex(normalizeUsername(username));
}

/** Per-device HMAC-SHA-256 registry key. Never stores plaintext usernames. */
export async function hashUsername(username) {
  const secret = await getOrCreateDeviceUsernameHmacSecret();
  return hmacSha256Hex(secret, normalizeUsername(username));
}

/** Encrypt raw bytes with AES-256-GCM (used to wrap a client key under a PIN). */
export async function encryptBytes(plainBytes, key) {
  const subtle = getSubtle();
  if (!subtle || !key) throw new Error('Encryption key unavailable');
  const iv = getRandomBytes(12);
  const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes);
  return { iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(cipherBuf)) };
}

export async function decryptBytes(envelope, key) {
  const subtle = getSubtle();
  if (!subtle || !key) throw new Error('Decryption key unavailable');
  if (!envelope || !envelope.iv || !envelope.ct) throw new Error('Invalid encrypted payload');
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ct);
  const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return new Uint8Array(plainBuf);
}

export async function exportRawKey(key) {
  const subtle = getSubtle();
  if (!subtle || !key) throw new Error('Encryption key unavailable');
  return new Uint8Array(await subtle.exportKey('raw', key));
}

export async function importAesKey(rawBytes, extractable = false) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  return subtle.importKey('raw', rawBytes, { name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);
}

/** Generate a random extractable AES-256-GCM key for DEK / Client Admin Key use. */
export async function generateAesKey(extractable = true) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  return subtle.generateKey({ name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);
}

/** Wrap an AES key under another AES key. Temporary raw bytes are always zeroed. */
export async function wrapAesKey(targetKey, wrappingKey) {
  const raw = await exportRawKey(targetKey);
  try {
    return await encryptBytes(raw, wrappingKey);
  } finally {
    raw.fill(0);
  }
}

/** Unwrap an AES key. Temporary raw bytes are always zeroed. */
export async function unwrapAesKey(envelope, wrappingKey, extractable = true) {
  const raw = await decryptBytes(envelope, wrappingKey);
  try {
    return await importAesKey(raw, extractable);
  } finally {
    raw.fill(0);
  }
}

/** Derive an extractable AES-256-GCM key so it can be wrapped under an optional PIN. */
export async function deriveExtractableKeyFromSecret(secret, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const subtle = getSubtle();
  if (!subtle) throw new Error('Web Crypto API unavailable');
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey('raw', enc.encode(String(secret)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

/** Strip control chars and neutralize HTML/script injection vectors on imported text fields. */
export function sanitizeText(v, maxLen = 500) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<\s*\/?\s*(script|iframe|object|embed|style|svg|math)[^>]*>/gi, '')
    .replace(/javascript\s*:/gi, '')
    .trim()
    .slice(0, maxLen);
}

function deleteIdb(name) {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve();
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch (_) {
      resolve();
    }
  });
}

function listStorageKeys(storage) {
  const keys = [];
  try {
    if (!storage) return keys;
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k) keys.push(k);
    }
  } catch (_) {}
  return keys;
}

export function clientStoragePrefix(profileId) {
  return 'ra_client_' + String(profileId || '') + '_';
}

export function clientGeocacheKey(profileId) {
  return clientStoragePrefix(profileId) + 'geocache';
}

export function clientStateKey(profileId) {
  return clientStoragePrefix(profileId) + 'state';
}

export function clientPinKey(profileId) {
  return clientStoragePrefix(profileId) + 'pin';
}

/**
 * Wipe only one client's namespaced localStorage / sessionStorage keys.
 * Never touches the account registry or any other profile's partition.
 */
export function wipeClientStorageKeys(profileId) {
  const prefix = clientStoragePrefix(profileId);
  if (!profileId) return [];
  const removed = [];
  for (const storage of [
    typeof localStorage !== 'undefined' ? localStorage : null,
    typeof sessionStorage !== 'undefined' ? sessionStorage : null
  ]) {
    for (const key of listStorageKeys(storage)) {
      if (key.startsWith(prefix)) {
        try { storage.removeItem(key); removed.push(key); } catch (_) {}
      }
    }
  }
  return removed;
}

/**
 * Full-device wipe used only by automated tests / recovery.
 * Production UI must call wipeCurrentAccount instead so other clients stay intact.
 */
export async function cryptographicWipeAll(dbNames = ['route-assistant-db']) {
  resetDeviceUsernameHmacSecretCache();
  try { if (typeof localStorage !== 'undefined') localStorage.clear(); } catch (_) {}
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.clear(); } catch (_) {}
  await Promise.all([KEY_DB_NAME, ...dbNames].map((n) => deleteIdb(n)));
  try {
    if (typeof caches !== 'undefined' && caches.keys) {
      const names = await caches.keys();
      await Promise.all(names.map((k) => caches.delete(k)));
    }
  } catch (_) {}
}
