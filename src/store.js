// Route Assistant local state with AES-256-GCM encryption at rest (localStorage + IndexedDB mirror).
// All data stays on the device; zero personal or employer-specific defaults.

import {
  isCryptoAvailable,
  getOrCreateDeviceKey,
  deriveKeyFromSecret,
  encryptJson,
  decryptJson,
  encryptBackup,
  decryptBackup,
  generateSaltB64,
  base64ToBytes,
  sanitizeText,
  cryptographicWipeAll
} from './crypto.js';

const LEGACY_STORAGE_KEY = 'route-assistant_state_v1';
const ENC_STORAGE_KEY = 'route-assistant_enc_v2';
const PIN_META_KEY = 'route-assistant_pin_meta_v1';
const IDB_NAME = 'route-assistant-db';
const IDB_STORE = 'kv';

export const STOP_STATUSES = ['pending', 'done', 'attempted', 'skipped'];
export const STOP_STATUS_LABELS = {
  pending: 'Pending',
  done: 'Delivered',
  attempted: 'Attempted — Nothing Delivered',
  skipped: 'Skipped'
};

export const DEFAULT_ITEM_TYPES = [
  { id: 'it_5g_purified', name: '5-Gallon Purified Water', countsPieces: true, autoReturnBottle: true },
  { id: 'it_5g_di', name: '5-Gallon DI Water', countsPieces: true, autoReturnBottle: true },
  { id: 'it_3g_purified', name: '3-Gallon Purified Water', countsPieces: true, autoReturnBottle: true },
  { id: 'it_1g_di', name: '1-Gallon DI Water', countsPieces: true, autoReturnBottle: false },
  { id: 'it_50lb_salt', name: '50lb Salt', countsPieces: true, autoReturnBottle: false },
  { id: 'it_40lb_salt', name: '40lb Salt', countsPieces: true, autoReturnBottle: false }
];

export const REMINDER_BUCKETS = [
  ['start', 'Start of Day'],
  ['return', 'On Return / Unload'],
  ['clockout', 'Clock-Out'],
  ['custom', 'Custom']
];

export function todayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

export function makeUid(prefix = 'id') {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

export function toNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Compute default bottle returns for a stop's delivered product counts.
 * Every water product with autoReturnBottle === true (5-Gal Purified, 5-Gal DI, 3-Gal Purified)
 * contributes -qty; 1-Gallon DI Water and salt are excluded.
 */
export function computeAutoBottleReturns(counts = {}, itemTypes = DEFAULT_ITEM_TYPES) {
  if (!counts || typeof counts !== 'object') return 0;
  let eligible = 0;
  const byId = new Map((itemTypes || DEFAULT_ITEM_TYPES).map((t) => [t.id, t]));
  for (const [id, rawQty] of Object.entries(counts)) {
    const qty = Math.max(0, Math.floor(Number(rawQty) || 0));
    if (!qty) continue;
    const item = byId.get(id);
    if (item && item.autoReturnBottle === true) eligible += qty;
  }
  return eligible > 0 ? -eligible : 0;
}

/** Sum delivered pieces across item types (strictly excludes bottle returns). */
export function sumDeliveredPieces(counts = {}, itemTypes = DEFAULT_ITEM_TYPES) {
  if (!counts || typeof counts !== 'object') return 0;
  const byId = new Map((itemTypes || DEFAULT_ITEM_TYPES).map((t) => [t.id, t]));
  let total = 0;
  for (const [id, rawQty] of Object.entries(counts)) {
    const qty = Math.max(0, Math.floor(Number(rawQty) || 0));
    if (!qty) continue;
    const item = byId.get(id);
    if (!item || item.countsPieces !== false) total += qty;
  }
  return total;
}

export function createDefaultState() {
  return {
    schemaVersion: 2,
    settings: {
      itemTypes: DEFAULT_ITEM_TYPES.map((t) => ({ ...t })),
      depotStart: { label: '', address: '', lat: null, lng: null },
      depotEnd: { label: '', address: '', lat: null, lng: null, sameAsStart: true },
      pay: { hourlyRate: null, pieceRate: null, defaultLunchMinutes: 0 },
      security: { autoLockMinutes: 5, privacyBlur: true }
    },
    days: {},
    history: [],
    reminders: [],
    geocodeCache: {}
  };
}

export function createDay(date) {
  return {
    date,
    stops: [],
    phase: 'before', // before | started | returned | clockedout
    phaseTimes: {},
    lunchMinutes: null,
    createdAt: new Date().toISOString()
  };
}

function isLegacyDefaultItemTypes(list) {
  if (!Array.isArray(list) || list.length !== 3) return false;
  const ids = list.map((t) => t && t.id).join(',');
  return ids === 'it_water,it_salt,it_other';
}

function inferAutoReturnBottle(t) {
  if (typeof t.autoReturnBottle === 'boolean') return t.autoReturnBottle;
  const name = String(t.name || '').toLowerCase();
  if (!name.includes('water')) return false;
  if (name.includes('1-gallon') || name.includes('1 gallon') || name.includes('1gal')) return false;
  return true;
}

export function normalizeState(st) {
  const def = createDefaultState();
  if (!st || typeof st !== 'object') return def;
  st.schemaVersion = 2;
  if (!st.settings || typeof st.settings !== 'object') st.settings = def.settings;
  const s = st.settings;
  if (!Array.isArray(s.itemTypes) || s.itemTypes.length === 0 || isLegacyDefaultItemTypes(s.itemTypes)) {
    s.itemTypes = def.settings.itemTypes;
  } else {
    s.itemTypes = s.itemTypes
      .filter((t) => t && typeof t === 'object' && sanitizeText(t.name, 80))
      .map((t) => ({
        id: sanitizeText(t.id || makeUid('it'), 64),
        name: sanitizeText(t.name, 80),
        countsPieces: t.countsPieces !== false,
        autoReturnBottle: inferAutoReturnBottle(t)
      }));
    if (!s.itemTypes.length) s.itemTypes = def.settings.itemTypes;
  }
  if (!s.depotStart || typeof s.depotStart !== 'object') s.depotStart = def.settings.depotStart;
  if (!s.depotEnd || typeof s.depotEnd !== 'object') s.depotEnd = def.settings.depotEnd;
  if (typeof s.depotEnd.sameAsStart !== 'boolean') s.depotEnd.sameAsStart = true;
  if (!s.pay || typeof s.pay !== 'object') s.pay = def.settings.pay;
  s.pay.hourlyRate = toNumOrNull(s.pay.hourlyRate);
  s.pay.pieceRate = toNumOrNull(s.pay.pieceRate);
  const defaultLunch = toNumOrNull(s.pay.defaultLunchMinutes);
  s.pay.defaultLunchMinutes = defaultLunch == null ? 0 : Math.max(0, Math.floor(defaultLunch));
  if (!s.security || typeof s.security !== 'object') s.security = def.settings.security;
  s.security.autoLockMinutes = Math.max(0, Math.floor(Number(s.security.autoLockMinutes ?? 5)));
  s.security.privacyBlur = s.security.privacyBlur !== false;

  if (!st.days || typeof st.days !== 'object' || Array.isArray(st.days)) st.days = {};
  for (const [k, day] of Object.entries(st.days)) {
    if (!day || typeof day !== 'object') { delete st.days[k]; continue; }
    day.date = sanitizeText(day.date || k, 20);
    if (!Array.isArray(day.stops)) day.stops = [];
    day.stops = day.stops.filter((x) => x && typeof x === 'object');
    for (const stop of day.stops) {
      stop.id = sanitizeText(stop.id || makeUid('st'), 64);
      stop.code = sanitizeText(stop.code || '', 32);
      stop.name = sanitizeText(stop.name || '', 160);
      stop.address = sanitizeText(stop.address || '', 240);
      stop.notes = sanitizeText(stop.notes || '', 500);
      stop.logNote = sanitizeText(stop.logNote || '', 500);
      stop.tags = Array.isArray(stop.tags) ? stop.tags.map((x) => sanitizeText(x, 60)).filter(Boolean) : [];
      stop.willCall = !!stop.willCall;
      if (!STOP_STATUSES.includes(stop.status)) stop.status = 'pending';
      stop.lat = toNumOrNull(stop.lat);
      stop.lng = toNumOrNull(stop.lng);
      stop.counts = stop.counts && typeof stop.counts === 'object' ? stop.counts : {};
      stop.bottleReturns = stop.bottleReturns !== null && stop.bottleReturns !== undefined && stop.bottleReturns !== '' && Number.isFinite(Number(stop.bottleReturns)) ? Math.trunc(Number(stop.bottleReturns)) : 0;
      stop.bottleReturnsManuallyEdited = !!stop.bottleReturnsManuallyEdited;
      if (stop.historyId != null) stop.historyId = sanitizeText(stop.historyId, 64);
    }
    if (!['before', 'started', 'returned', 'clockedout'].includes(day.phase)) day.phase = 'before';
    if (!day.phaseTimes || typeof day.phaseTimes !== 'object') day.phaseTimes = {};
    day.lunchMinutes = toNumOrNull(day.lunchMinutes);
  }
  if (!Array.isArray(st.history)) st.history = [];
  st.history = st.history
    .filter((h) => h && typeof h === 'object')
    .map((h) => ({
      ...h,
      id: sanitizeText(h.id || makeUid('hist'), 64),
      code: sanitizeText(h.code || '', 32),
      name: sanitizeText(h.name || '', 160),
      address: sanitizeText(h.address || '', 240),
      notes: sanitizeText(h.notes || '', 500),
      status: STOP_STATUSES.includes(h.status) ? h.status : 'done',
      counts: h.counts && typeof h.counts === 'object' ? h.counts : {},
      bottleReturns: h.bottleReturns !== null && h.bottleReturns !== undefined && h.bottleReturns !== '' && Number.isFinite(Number(h.bottleReturns)) ? Math.trunc(Number(h.bottleReturns)) : 0
    }));
  if (!Array.isArray(st.reminders)) st.reminders = [];
  st.reminders = st.reminders.filter((r) => r && typeof r === 'object');
  if (!st.geocodeCache || typeof st.geocodeCache !== 'object' || Array.isArray(st.geocodeCache)) {
    st.geocodeCache = {};
  }
  return st;
}

// ---------------- Storage & Encryption Plumbing ----------------
function openIdb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

async function writeIdbMirror(key, data) {
  try {
    const db = await openIdb();
    if (!db) return;
    db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put(data, key);
  } catch (_) {}
}

async function readIdbMirror(key) {
  try {
    const db = await openIdb();
    if (!db) return null;
    return await new Promise((resolve) => {
      const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

function readPinMeta() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PIN_META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writePinMeta(meta) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!meta) localStorage.removeItem(PIN_META_KEY);
    else localStorage.setItem(PIN_META_KEY, JSON.stringify(meta));
  } catch (_) {}
}

function readEncryptedEnvelopeSync() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ENC_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function readLegacyPlaintextSync() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    return raw ? normalizeState(JSON.parse(raw)) : null;
  } catch (_) {
    return null;
  }
}

let state = createDefaultState();
let activeCryptoKey = null;
let locked = !!readPinMeta();
let persistQueue = Promise.resolve();
const listeners = new Set();
const optimizeSnapshots = new Map(); // date -> string[] of stop IDs

function notify() {
  listeners.forEach((fn) => fn(state));
}

function persist() {
  if (locked) return;
  const snapshot = JSON.parse(JSON.stringify(state));
  // Never write plaintext customer PII to localStorage/IDB when Web Crypto is available.
  if (isCryptoAvailable() && activeCryptoKey) {
    persistQueue = persistQueue
      .then(async () => {
        const env = await encryptJson(snapshot, activeCryptoKey, { mode: readPinMeta() ? 'pin' : 'device' });
        const serialized = JSON.stringify(env);
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(ENC_STORAGE_KEY, serialized);
            localStorage.removeItem(LEGACY_STORAGE_KEY);
          }
        } catch (_) {}
        await writeIdbMirror(ENC_STORAGE_KEY, env);
      })
      .catch(() => {});
  }
}

function normKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function stopSignature(stop) {
  const code = normKey(stop.code);
  const name = normKey(stop.name);
  const addr = normKey(stop.address);
  return code ? `c:${code}` : `na:${name}|${addr}`;
}

export const Store = {
  get() { return state; },
  isLocked() { return locked; },
  hasPin() { return !!readPinMeta(); },

  /**
   * Initialize encrypted storage at startup.
   * Migrates any legacy plaintext v1 state to AES-256-GCM and removes plaintext immediately.
   */
  async initEncrypted() {
    const pinMeta = readPinMeta();
    if (pinMeta) {
      locked = true;
      activeCryptoKey = null;
      state = createDefaultState();
      return { locked: true, hasPin: true };
    }
    if (!isCryptoAvailable()) {
      const legacy = readLegacyPlaintextSync();
      if (legacy) state = legacy;
      locked = false;
      return { locked: false, hasPin: false, encrypted: false };
    }
    activeCryptoKey = await getOrCreateDeviceKey();
    let env = readEncryptedEnvelopeSync();
    if (!env) env = await readIdbMirror(ENC_STORAGE_KEY);
    if (env && env.ct && activeCryptoKey) {
      try {
        state = normalizeState(await decryptJson(env, activeCryptoKey));
      } catch (_) {
        state = createDefaultState();
      }
    } else {
      const legacy = readLegacyPlaintextSync() || (await readIdbMirror(LEGACY_STORAGE_KEY));
      state = legacy ? normalizeState(legacy) : createDefaultState();
      persist();
      await persistQueue;
    }
    locked = false;
    notify();
    return { locked: false, hasPin: false, encrypted: true };
  },

  /** Enable or change PIN lock (re-encrypts all local data with PBKDF2-derived AES-256-GCM key). */
  async setPin(pin) {
    const clean = String(pin || '').trim();
    if (clean.length < 4) throw new Error('PIN must be at least 4 characters');
    const saltB64 = generateSaltB64();
    const key = await deriveKeyFromSecret(clean, base64ToBytes(saltB64));
    activeCryptoKey = key;
    locked = false;
    writePinMeta({ v: 1, salt: saltB64, iter: 250000 });
    persist();
    await persistQueue;
    notify();
    return true;
  },

  /** Unlock PIN-protected state. Throws if PIN is incorrect. */
  async unlockWithPin(pin) {
    const meta = readPinMeta();
    if (!meta) return true;
    const key = await deriveKeyFromSecret(String(pin || '').trim(), base64ToBytes(meta.salt), meta.iter || 250000);
    let env = readEncryptedEnvelopeSync();
    if (!env) env = await readIdbMirror(ENC_STORAGE_KEY);
    if (env && env.ct) {
      const plain = await decryptJson(env, key);
      state = normalizeState(plain);
    } else {
      state = createDefaultState();
    }
    activeCryptoKey = key;
    locked = false;
    notify();
    return true;
  },

  /** Lock immediately: wipes plaintext state & key from RAM until PIN is entered again. */
  lock() {
    if (!readPinMeta()) return false;
    locked = true;
    activeCryptoKey = null;
    state = createDefaultState();
    optimizeSnapshots.clear();
    notify();
    return true;
  },

  /** Disable PIN lock and re-encrypt state under the device key. */
  async removePin() {
    if (locked) throw new Error('Unlock before removing PIN');
    writePinMeta(null);
    activeCryptoKey = isCryptoAvailable() ? await getOrCreateDeviceKey() : null;
    persist();
    await persistQueue;
    notify();
    return true;
  },

  /** One-tap cryptographic Wipe All Data. */
  async wipeAllData() {
    activeCryptoKey = null;
    locked = false;
    optimizeSnapshots.clear();
    await cryptographicWipeAll([IDB_NAME]);
    state = createDefaultState();
    if (isCryptoAvailable()) activeCryptoKey = await getOrCreateDeviceKey();
    notify();
    return true;
  },

  update(mutator) {
    if (locked) return;
    mutator(state);
    persist();
    notify();
  },

  replace(next) {
    if (locked) return;
    state = normalizeState(next);
    persist();
    notify();
  },

  reset() {
    if (locked) return;
    state = createDefaultState();
    optimizeSnapshots.clear();
    persist();
    notify();
  },

  getDay(date, create = false) {
    if (!state.days[date] && create) {
      state.days[date] = createDay(date);
      persist();
    }
    return state.days[date] || null;
  },

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  uid: makeUid,

  /** Flush pending async encrypted writes (useful for tests & before page unload). */
  flush() { return persistQueue; },

  exportJson() {
    return JSON.stringify({ app: 'Route Assistant', exportedAt: new Date().toISOString(), state }, null, 2);
  },

  async exportEncryptedBackup(passphrase) {
    if (!passphrase || String(passphrase).length < 6) {
      throw new Error('Passphrase must be at least 6 characters');
    }
    const env = await encryptBackup({ app: 'Route Assistant', state }, passphrase);
    return JSON.stringify(env, null, 2);
  },

  async importEncryptedBackup(jsonOrObj, passphrase) {
    const env = typeof jsonOrObj === 'string' ? JSON.parse(jsonOrObj) : jsonOrObj;
    const decoded = await decryptBackup(env, passphrase);
    const nextState = decoded && decoded.state ? decoded.state : decoded;
    Store.replace(nextState);
    await persistQueue;
    return true;
  },

  /** Backward-compatible startup hook (calls initEncrypted). */
  async restoreMirrorIfEmpty() {
    const res = await Store.initEncrypted();
    return !res.locked;
  },

  // ---------------- Delivery Logging & Clean Undo ----------------
  /**
   * Atomically log a stop as done / attempted / skipped and upsert its single History entry.
   * For 'attempted' or 'skipped', counts default to empty and bottleReturns to 0 unless supplied.
   */
  logStopResult(date, stopId, { status = 'done', counts = {}, bottleReturns, bottleReturnsManuallyEdited = false, logNote = '', completedAt } = {}) {
    if (locked) return null;
    const day = Store.getDay(date, true);
    const stop = day.stops.find((s) => s.id === stopId);
    if (!stop) return null;
    const validStatus = STOP_STATUSES.includes(status) ? status : 'done';
    const ts = completedAt || new Date().toISOString();
    const cleanCounts = {};
    if (validStatus === 'done' && counts && typeof counts === 'object') {
      for (const [k, v] of Object.entries(counts)) {
        const n = Math.max(0, Math.floor(Number(v) || 0));
        if (n > 0) cleanCounts[k] = n;
      }
    }
    const hasExplicitReturns = bottleReturns !== null && bottleReturns !== undefined && bottleReturns !== '' && Number.isFinite(Number(bottleReturns));
    const returnsVal = validStatus === 'done'
      ? (hasExplicitReturns
        ? Math.trunc(Number(bottleReturns))
        : computeAutoBottleReturns(cleanCounts, state.settings.itemTypes))
      : 0;
    const pieces = sumDeliveredPieces(cleanCounts, state.settings.itemTypes);
    const note = sanitizeText(logNote, 500);

    stop.status = validStatus;
    stop.statusAt = ts;
    stop.counts = cleanCounts;
    stop.bottleReturns = returnsVal;
    stop.bottleReturnsManuallyEdited = validStatus === 'done' && !!bottleReturnsManuallyEdited;
    stop.logNote = note;

    // Remove any previous history record for this (date, stopId) so re-logging never duplicates.
    state.history = state.history.filter(
      (h) => !(h.id === stop.historyId || (h.date === date && h.stopId === stop.id))
    );

    const histId = stop.historyId || makeUid('hist');
    stop.historyId = histId;
    const entry = {
      id: histId,
      date,
      stopId: stop.id,
      code: stop.code,
      name: stop.name,
      address: stop.address,
      status: validStatus,
      counts: { ...cleanCounts },
      bottleReturns: returnsVal,
      pieces,
      notes: note,
      completedAt: ts
    };
    state.history.unshift(entry);
    persist();
    notify();
    return entry;
  },

  /**
   * Undo a stop's done / attempted / skipped status AND remove its logged history record
   * so history never retains stale or duplicate entries.
   */
  undoStopStatus(date, stopId) {
    if (locked) return false;
    const day = Store.getDay(date, false);
    if (!day) return false;
    const stop = day.stops.find((s) => s.id === stopId);
    if (!stop) return false;
    const prevHistId = stop.historyId;
    stop.status = 'pending';
    stop.statusAt = null;
    stop.counts = {};
    stop.bottleReturns = 0;
    stop.bottleReturnsManuallyEdited = false;
    stop.logNote = '';
    delete stop.historyId;

    const beforeLen = state.history.length;
    state.history = state.history.filter(
      (h) => !(h.id === prevHistId || (h.date === date && h.stopId === stop.id))
    );
    persist();
    notify();
    return beforeLen !== state.history.length || true;
  },

  // ---------------- Carryover & Copy Route ----------------
  /** Find the most recent date strictly before `beforeDate` that has at least 1 stop. */
  getPreviousRouteDate(beforeDate) {
    const dates = Object.keys(state.days)
      .filter((d) => d < beforeDate && Array.isArray(state.days[d].stops) && state.days[d].stops.length > 0)
      .sort();
    return dates.length ? dates[dates.length - 1] : null;
  },

  /**
   * Copy skipped/attempted stops (or the full route when copyAll: true) from an earlier day
   * into `targetDate`, reset to pending and deduplicated against stops already on `targetDate`.
   */
  carryoverStops(targetDate, { sourceDate, statuses = ['skipped', 'attempted'], copyAll = false } = {}) {
    if (locked) return { copiedCount: 0, sourceDate: null };
    const srcDate = sourceDate || Store.getPreviousRouteDate(targetDate);
    if (!srcDate || !state.days[srcDate]) return { copiedCount: 0, sourceDate: null };
    const srcStops = state.days[srcDate].stops || [];
    const wanted = copyAll ? srcStops : srcStops.filter((s) => statuses.includes(s.status));
    if (!wanted.length) return { copiedCount: 0, sourceDate: srcDate };

    const targetDay = Store.getDay(targetDate, true);
    const existingSigs = new Set(targetDay.stops.map(stopSignature));
    let copiedCount = 0;
    for (const s of wanted) {
      const sig = stopSignature(s);
      if (existingSigs.has(sig)) continue;
      existingSigs.add(sig);
      targetDay.stops.push({
        id: makeUid('st'),
        code: s.code,
        name: s.name,
        address: s.address,
        notes: s.notes,
        tags: Array.isArray(s.tags) ? [...s.tags] : [],
        willCall: !!s.willCall,
        lat: toNumOrNull(s.lat),
        lng: toNumOrNull(s.lng),
        status: 'pending',
        statusAt: null,
        counts: {},
        bottleReturns: 0,
        bottleReturnsManuallyEdited: false,
        logNote: ''
      });
      copiedCount++;
    }
    if (copiedCount > 0) {
      persist();
      notify();
    }
    return { copiedCount, sourceDate: srcDate };
  },

  // ---------------- Last Delivered / Repeat Last ----------------
  /**
   * Look up the most recent completed delivery for a stop in `state.history`
   * so the UI can show "Last delivered" and offer a 1-tap "Repeat Last" prefill.
   */
  getLastDeliveryForStop(stop, { excludeDate = null } = {}) {
    if (!stop || !Array.isArray(state.history) || !state.history.length) return null;
    const codeKey = normKey(stop.code);
    const nameKey = normKey(stop.name);
    const addrKey = normKey(stop.address);

    const match = state.history.find((h) => {
      if (!h || h.status !== 'done') return false;
      if (excludeDate && h.date === excludeDate) return false;
      if (codeKey && normKey(h.code) === codeKey) return true;
      if (nameKey && addrKey && normKey(h.name) === nameKey && normKey(h.address) === addrKey) return true;
      if (!nameKey && addrKey && normKey(h.address) === addrKey) return true;
      return false;
    });
    if (!match) return null;

    const itemById = new Map(state.settings.itemTypes.map((t) => [t.id, t.name]));
    const parts = [];
    for (const [id, qty] of Object.entries(match.counts || {})) {
      if (qty > 0) parts.push(`${qty} ${itemById.get(id) || id}`);
    }
    if (match.bottleReturns) parts.push(`Returns: ${match.bottleReturns}`);

    return {
      date: match.date,
      completedAt: match.completedAt || null,
      counts: { ...(match.counts || {}) },
      bottleReturns: toNumOrNull(match.bottleReturns) ?? 0,
      pieces: Number(match.pieces) || sumDeliveredPieces(match.counts, state.settings.itemTypes),
      notes: match.notes || '',
      summary: parts.join(', ')
    };
  },

  // ---------------- Undo Optimize ----------------
  saveOptimizeSnapshot(date) {
    const day = state.days[date];
    if (!day || !Array.isArray(day.stops)) return false;
    optimizeSnapshots.set(date, day.stops.map((s) => s.id));
    return true;
  },

  canUndoOptimize(date) {
    return optimizeSnapshots.has(date);
  },

  undoOptimize(date) {
    if (locked) return false;
    const snap = optimizeSnapshots.get(date);
    const day = state.days[date];
    if (!snap || !day) return false;
    const byId = new Map(day.stops.map((s) => [s.id, s]));
    const restored = [];
    const seen = new Set();
    for (const id of snap) {
      if (byId.has(id)) {
        restored.push(byId.get(id));
        seen.add(id);
      }
    }
    for (const s of day.stops) {
      if (!seen.has(s.id)) restored.push(s);
    }
    day.stops = restored;
    optimizeSnapshots.delete(date);
    persist();
    notify();
    return true;
  }
};
