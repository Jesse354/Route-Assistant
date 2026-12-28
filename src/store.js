// Route Assistant local state with AES-256-GCM encryption at rest (localStorage + IndexedDB mirror).
// Each signed-in client uses a namespaced partition: ra_client_<profileId>_*.

import {
  isCryptoAvailable,
  getOrCreateDeviceKey,
  deriveKeyFromSecret,
  deriveExtractableKeyFromSecret,
  encryptJson,
  decryptJson,
  encryptBackup,
  decryptBackup,
  generateSaltB64,
  base64ToBytes,
  sanitizeText,
  cryptographicWipeAll,
  wipeClientStorageKeys,
  clientStateKey,
  clientGeocacheKey,
  clientPinKey,
  encryptBytes,
  decryptBytes,
  exportRawKey,
  importAesKey,
  hashUsername,
  generateAesKey,
  wrapAesKey,
  unwrapAesKey,
  bytesToBase64,
  PBKDF2_ITERATIONS,
  LEGACY_PBKDF2_ITERATIONS
} from './crypto.js';
import {
  LOCAL_TEST_CLIENT_NAME,
  LOCAL_TEST_PROFILE_ID,
  LOCAL_TEST_SESSION_KEY,
  LOCAL_TEST_WRAP_KEY
} from './config.js';
import {
  registerAccount,
  authenticateAccount,
  upgradeAccountKdf,
  migrateAccountToEnvelope,
  addClientUser,
  changeAccountRole,
  promoteUserToAdmin,
  removeClientUser,
  resetUserPassphrase,
  changeOwnPassphrase,
  listClientAccounts,
  decryptAccountUsername,
  countClientAdmins,
  readClientAuditLog,
  appendClientAuditEvent,
  registryHasAccounts,
  findAccountByUsername,
  ROLE_ADMIN,
  ROLE_DRIVER
} from './accounts.js';
import {
  assertAuthNotLockedOut,
  assertPinNotLockedOut,
  recordAuthFailure,
  recordPinFailure,
  clearAuthLockout,
  clearPinLockout,
  authLockoutRemainingMs as readAuthLockoutRemainingMs,
  pinLockoutRemainingMs as readPinLockoutRemainingMs,
  assertAdminNotLockedOut,
  recordAdminFailure,
  clearAdminLockout,
  clearAccountLockout,
  adminLockoutRemainingMs as readAdminLockoutRemainingMs
} from './lockout.js';
import {
  cloneCulliganProducts,
  defaultBillingPlan,
  normalizeBillingPlan,
  normalizeProducts,
  asStopNumber,
  CULLIGAN_PRESET,
  CULLIGAN_TEST_CLIENT_NAME
} from './profile.js';
import { normalizeNavApp, DEFAULT_NAV_APP } from './navigation.js';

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

export const DEFAULT_ITEM_TYPES = cloneCulliganProducts();
export const AUTO_LOCK_OPTIONS = [0, 15, 30, 60, 240];
export const DEFAULT_AUTO_LOCK_MINUTES = 30;

export function normalizeAutoLockMinutes(value) {
  const n = Math.floor(Number(value));
  if (AUTO_LOCK_OPTIONS.includes(n)) return n;
  return DEFAULT_AUTO_LOCK_MINUTES;
}

export function autoLockDue({ now = Date.now(), lastActivity = now, backgroundedAt = 0, minutes = DEFAULT_AUTO_LOCK_MINUTES } = {}) {
  const mins = normalizeAutoLockMinutes(minutes);
  if (mins <= 0) return false;
  const timeout = mins * 60000;
  if (now - lastActivity >= timeout) return true;
  if (backgroundedAt && now - backgroundedAt >= timeout) return true;
  return false;
}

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
    if (item && (item.autoReturnBottle === true || item.trackReturns === true)) eligible += qty;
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

export function createDefaultState(profile = {}) {
  const useProductSpecifics = profile.useProductSpecifics === true;
  const itemTypes = useProductSpecifics
    ? normalizeProducts(profile.products && profile.products.length ? profile.products : cloneCulliganProducts(), true)
    : [];
  return {
    schemaVersion: 3,
    profile: {
      profileId: profile.profileId || '',
      clientName: sanitizeText(profile.clientName || 'My Route', 80) || 'My Route',
      useProductSpecifics,
      productDisplayMode: ['names', 'codes', 'both'].includes(profile.productDisplayMode) ? profile.productDisplayMode : 'names',
      isTestProfile: profile.isTestProfile === true,
      quietModeHintSeen: profile.quietModeHintSeen === true
    },
    settings: {
      itemTypes,
      depotStart: { label: '', address: '', lat: null, lng: null },
      depotEnd: { label: '', address: '', lat: null, lng: null, sameAsStart: true },
      billingPlan: defaultBillingPlan(profile.billingPlan || profile),
      preferredNavApp: DEFAULT_NAV_APP,
      autoNavigateNextStop: true,
      security: { autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES, privacyBlur: true }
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
    phase: 'before',
    phaseTimes: {},
    lunchMinutes: null,
    palletCount: null,
    createdAt: new Date().toISOString()
  };
}

function isLegacyDefaultItemTypes(list) {
  if (!Array.isArray(list) || list.length !== 3) return false;
  const ids = list.map((t) => t && t.id).join(',');
  return ids === 'it_water,it_salt,it_other';
}

function inferAutoReturnBottle(t) {
  if (typeof t.trackReturns === 'boolean') return t.trackReturns;
  if (typeof t.autoReturnBottle === 'boolean') return t.autoReturnBottle;
  const name = String(t.name || '').toLowerCase();
  if (!name.includes('water')) return false;
  if (name.includes('1-gallon') || name.includes('1 gallon') || name.includes('1gal')) return false;
  return true;
}

function normalizeStop(stop) {
  stop.id = sanitizeText(stop.id || makeUid('st'), 64);
  const stopNumber = asStopNumber(stop.stopNumber != null && stop.stopNumber !== '' ? stop.stopNumber : stop.code);
  const customerName = sanitizeText(
    stop.customerName != null && stop.customerName !== '' ? stop.customerName : (stop.name || ''),
    160
  );
  stop.stopNumber = stopNumber;
  stop.code = stopNumber;
  stop.customerName = customerName;
  stop.name = customerName;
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
  return stop;
}

export function normalizeState(st, profileHint = {}) {
  const inferredCulligan = !st || !st.profile || st.schemaVersion == null || st.schemaVersion < 3;
  const defProfile = inferredCulligan
    ? {
      profileId: (st && st.profile && st.profile.profileId) || profileHint.profileId || '',
      clientName: (st && st.profile && st.profile.clientName) || profileHint.clientName || CULLIGAN_TEST_CLIENT_NAME,
      useProductSpecifics: true,
      productDisplayMode: 'names',
      isTestProfile: true,
      products: cloneCulliganProducts(),
      billingPlan: (st && st.settings && (st.settings.billingPlan || st.settings.paySchedule || st.settings.pay)) || defaultBillingPlan()
    }
    : { ...profileHint, ...(st.profile || {}) };
  const def = createDefaultState(defProfile);
  if (!st || typeof st !== 'object') return def;
  st.schemaVersion = 3;
  if (!st.profile || typeof st.profile !== 'object') st.profile = def.profile;
  st.profile.profileId = sanitizeText(st.profile.profileId || profileHint.profileId || '', 64);
  st.profile.clientName = sanitizeText(st.profile.clientName || def.profile.clientName, 80) || def.profile.clientName;
  st.profile.useProductSpecifics = st.profile.useProductSpecifics === true;
  st.profile.productDisplayMode = ['names', 'codes', 'both'].includes(st.profile.productDisplayMode)
    ? st.profile.productDisplayMode
    : 'names';
  st.profile.isTestProfile = st.profile.isTestProfile === true;
  st.profile.quietModeHintSeen = st.profile.quietModeHintSeen === true;

  if (!st.settings || typeof st.settings !== 'object') st.settings = def.settings;
  const s = st.settings;
  if (!st.profile.useProductSpecifics) {
    s.itemTypes = [];
  } else if (!Array.isArray(s.itemTypes) || s.itemTypes.length === 0 || isLegacyDefaultItemTypes(s.itemTypes)) {
    s.itemTypes = def.settings.itemTypes.length ? def.settings.itemTypes : cloneCulliganProducts();
  } else {
    s.itemTypes = normalizeProducts(s.itemTypes.map((t) => ({
      ...t,
      autoReturnBottle: inferAutoReturnBottle(t),
      trackReturns: inferAutoReturnBottle(t)
    })), true);
    if (!s.itemTypes.length) s.itemTypes = cloneCulliganProducts();
  }
  if (!s.depotStart || typeof s.depotStart !== 'object') s.depotStart = def.settings.depotStart;
  if (!s.depotEnd || typeof s.depotEnd !== 'object') s.depotEnd = def.settings.depotEnd;
  if (typeof s.depotEnd.sameAsStart !== 'boolean') s.depotEnd.sameAsStart = true;
  s.billingPlan = normalizeBillingPlan(
    (s.billingPlan && typeof s.billingPlan === 'object' && (s.billingPlan.tierId || s.billingPlan.cadence))
      ? s.billingPlan
      : (s.paySchedule || s.pay || def.settings.billingPlan)
  );
  delete s.pay;
  delete s.paySchedule;
  if (!s.security || typeof s.security !== 'object') s.security = def.settings.security;
  s.security.autoLockMinutes = normalizeAutoLockMinutes(s.security.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES);
  s.security.privacyBlur = s.security.privacyBlur !== false;
  s.preferredNavApp = normalizeNavApp(s.preferredNavApp);
  s.autoNavigateNextStop = s.autoNavigateNextStop !== false;

  if (!st.days || typeof st.days !== 'object' || Array.isArray(st.days)) st.days = {};
  for (const [k, day] of Object.entries(st.days)) {
    if (!day || typeof day !== 'object') { delete st.days[k]; continue; }
    day.date = sanitizeText(day.date || k, 20);
    if (!Array.isArray(day.stops)) day.stops = [];
    day.stops = day.stops.filter((x) => x && typeof x === 'object').map(normalizeStop);
    if (!['before', 'started', 'returned', 'clockedout'].includes(day.phase)) day.phase = 'before';
    if (!day.phaseTimes || typeof day.phaseTimes !== 'object') day.phaseTimes = {};
    day.lunchMinutes = toNumOrNull(day.lunchMinutes);
    day.palletCount = toNumOrNull(day.palletCount);
  }
  if (!Array.isArray(st.history)) st.history = [];
  st.history = st.history
    .filter((h) => h && typeof h === 'object')
    .map((h) => {
      const stopNumber = asStopNumber(h.stopNumber != null && h.stopNumber !== '' ? h.stopNumber : h.code);
      const customerName = sanitizeText(h.customerName != null && h.customerName !== '' ? h.customerName : (h.name || ''), 160);
      return {
        ...h,
        id: sanitizeText(h.id || makeUid('hist'), 64),
        stopNumber,
        code: stopNumber,
        customerName,
        name: customerName,
        address: sanitizeText(h.address || '', 240),
        notes: sanitizeText(h.notes || '', 500),
        status: STOP_STATUSES.includes(h.status) ? h.status : 'done',
        counts: h.counts && typeof h.counts === 'object' ? h.counts : {},
        bottleReturns: h.bottleReturns !== null && h.bottleReturns !== undefined && h.bottleReturns !== '' && Number.isFinite(Number(h.bottleReturns)) ? Math.trunc(Number(h.bottleReturns)) : 0
      };
    });
  if (!Array.isArray(st.reminders)) st.reminders = [];
  st.reminders = st.reminders.filter((r) => r && typeof r === 'object');
  if (!st.geocodeCache || typeof st.geocodeCache !== 'object' || Array.isArray(st.geocodeCache)) {
    st.geocodeCache = {};
  }
  return st;
}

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

async function deleteIdbKey(key) {
  try {
    const db = await openIdb();
    if (!db) return;
    db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).delete(key);
  } catch (_) {}
}

function readJsonKey(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeJsonKey(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

function readPinMeta() {
  if (!activeProfileId) return readJsonKey(PIN_META_KEY);
  return readJsonKey(clientPinKey(activeProfileId));
}

function writePinMeta(meta) {
  if (!activeProfileId) {
    writeJsonKey(PIN_META_KEY, meta);
    return;
  }
  writeJsonKey(clientPinKey(activeProfileId), meta);
}

function readLegacyPlaintextSync() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function hasLegacyV1Data() {
  try {
    if (typeof localStorage !== 'undefined') {
      if (localStorage.getItem(LEGACY_STORAGE_KEY) || localStorage.getItem(ENC_STORAGE_KEY) || localStorage.getItem(PIN_META_KEY)) {
        return true;
      }
    }
  } catch (_) {}
  return false;
}

let state = createDefaultState();
let activeCryptoKey = null;
let activeAdminKey = null;
let activeProfileId = null;
let activeUsernameHash = null;
let activeUsername = null;
let activeClientId = null;
let activeRole = null;
let mustChangePassphrase = false;
let signedIn = false;
let locked = true;
let localTestSession = false;
let persistQueue = Promise.resolve();
const listeners = new Set();
const optimizeSnapshots = new Map();

function notify() {
  listeners.forEach((fn) => fn(state));
}

function clearMemorySecrets() {
  activeCryptoKey = null;
  activeAdminKey = null;
  state = createDefaultState();
  optimizeSnapshots.clear();
}

function snapshotForPersist() {
  const snapshot = JSON.parse(JSON.stringify(state));
  const geocodeCache = snapshot.geocodeCache && typeof snapshot.geocodeCache === 'object' ? snapshot.geocodeCache : {};
  delete snapshot.geocodeCache;
  return { snapshot, geocodeCache };
}

function persist() {
  if (locked || !signedIn || !activeProfileId) return;
  const { snapshot, geocodeCache } = snapshotForPersist();
  const key = activeCryptoKey;
  const profileId = activeProfileId;
  if (isCryptoAvailable() && key) {
    persistQueue = persistQueue
      .then(async () => {
        const env = await encryptJson(snapshot, key, { mode: 'client', profileId });
        const geoEnv = await encryptJson(geocodeCache, key, { mode: 'geocache', profileId });
        const stateKey = clientStateKey(profileId);
        const geoKey = clientGeocacheKey(profileId);
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(stateKey, JSON.stringify(env));
            localStorage.setItem(geoKey, JSON.stringify(geoEnv));
          }
        } catch (_) {}
        await writeIdbMirror(stateKey, env);
        await writeIdbMirror(geoKey, geoEnv);
      })
      .catch(() => {});
  }
}

async function loadClientPartition(profileId, key) {
  const stateKey = clientStateKey(profileId);
  const geoKey = clientGeocacheKey(profileId);
  let env = readJsonKey(stateKey);
  if (!env) env = await readIdbMirror(stateKey);
  let next = createDefaultState({ profileId });
  if (env && env.ct) {
    next = normalizeState(await decryptJson(env, key), { profileId });
  }
  let geoEnv = readJsonKey(geoKey);
  if (!geoEnv) geoEnv = await readIdbMirror(geoKey);
  if (geoEnv && geoEnv.ct) {
    try {
      const cache = await decryptJson(geoEnv, key);
      next.geocodeCache = cache && typeof cache === 'object' && !Array.isArray(cache) ? cache : {};
    } catch (_) {
      next.geocodeCache = {};
    }
  } else if (next.geocodeCache && Object.keys(next.geocodeCache).length) {
    // Legacy in-state cache stays only inside this client's partition after first persist.
  } else {
    next.geocodeCache = {};
  }
  next.profile.profileId = profileId;
  return next;
}

async function decryptLegacyV1(legacyPin) {
  const pinMeta = readJsonKey(PIN_META_KEY);
  if (pinMeta && pinMeta.salt) {
    if (!legacyPin) throw new Error('Enter the previous PIN to migrate existing route data.');
    const key = await deriveKeyFromSecret(String(legacyPin).trim(), base64ToBytes(pinMeta.salt), pinMeta.iter || LEGACY_PBKDF2_ITERATIONS);
    let env = readJsonKey(ENC_STORAGE_KEY) || await readIdbMirror(ENC_STORAGE_KEY);
    if (env && env.ct) return normalizeState(await decryptJson(env, key));
    return createDefaultState({ ...CULLIGAN_PRESET, clientName: CULLIGAN_TEST_CLIENT_NAME });
  }
  if (!isCryptoAvailable()) {
    const legacy = readLegacyPlaintextSync();
    return legacy ? normalizeState(legacy) : createDefaultState({ ...CULLIGAN_PRESET });
  }
  const deviceKey = await getOrCreateDeviceKey();
  let env = readJsonKey(ENC_STORAGE_KEY) || await readIdbMirror(ENC_STORAGE_KEY);
  if (env && env.ct && deviceKey) {
    try {
      return normalizeState(await decryptJson(env, deviceKey));
    } catch (_) {}
  }
  const legacy = readLegacyPlaintextSync() || await readIdbMirror(LEGACY_STORAGE_KEY);
  return legacy ? normalizeState(legacy) : createDefaultState({ ...CULLIGAN_PRESET });
}

function clearLegacyV1Keys() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      localStorage.removeItem(ENC_STORAGE_KEY);
      localStorage.removeItem(PIN_META_KEY);
    }
  } catch (_) {}
}

function localTestProfile(profileId) {
  return {
    profileId,
    clientName: LOCAL_TEST_CLIENT_NAME,
    useProductSpecifics: true,
    productDisplayMode: 'names',
    isTestProfile: true,
    products: cloneCulliganProducts(),
    billingPlan: defaultBillingPlan()
  };
}

function indexedDbAvailable() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch (_) {
    return false;
  }
}

async function getLocalTestWrappingKey() {
  // Device keys live in IndexedDB. Node unit tests have no IndexedDB, and
  // getOrCreateDeviceKey() would otherwise mint a new in-memory key on every call.
  if (indexedDbAvailable()) {
    const deviceKey = await getOrCreateDeviceKey();
    if (deviceKey) return deviceKey;
  }
  if (typeof localStorage === 'undefined' || !isCryptoAvailable()) return null;
  let rawB64 = null;
  try { rawB64 = localStorage.getItem(LOCAL_TEST_WRAP_KEY); } catch (_) { rawB64 = null; }
  if (!rawB64) {
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    rawB64 = bytesToBase64(raw);
    try { localStorage.setItem(LOCAL_TEST_WRAP_KEY, rawB64); } catch (_) {}
  }
  try {
    return await importAesKey(base64ToBytes(rawB64), false);
  } catch (_) {
    return null;
  }
}

function normKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function stopSignature(stop) {
  const code = normKey(stop.stopNumber || stop.code);
  const name = normKey(stop.customerName || stop.name);
  const addr = normKey(stop.address);
  return code ? `c:${code}` : `na:${name}|${addr}`;
}

export const Store = {
  get() { return state; },
  isLocked() { return locked; },
  isSignedIn() { return signedIn && !locked; },
  needsLogin() { return !signedIn; },
  isLocalTestSession() { return localTestSession === true; },
  hasPin() { return localTestSession ? false : !!readPinMeta(); },
  activeProfileId() { return activeProfileId; },
  activeUsername() { return activeUsername; },
  activeClientId() { return activeClientId; },
  activeRole() { return activeRole; },
  isAdmin() { return localTestSession ? false : activeRole === ROLE_ADMIN; },
  mustChangePassphrase() { return mustChangePassphrase === true; },
  async authLockoutRemainingMs(username) {
    const accountKey = username
      ? await hashUsername(username)
      : (activeUsernameHash || await hashUsername(activeUsername || ''));
    return readAuthLockoutRemainingMs(accountKey);
  },
  pinLockoutRemainingMs() {
    return readPinLockoutRemainingMs(activeProfileId);
  },
  async lockScreenLockoutRemainingMs() {
    if (readPinMeta()) return readPinLockoutRemainingMs(activeProfileId);
    const accountKey = activeUsernameHash || await hashUsername(activeUsername || '');
    return readAuthLockoutRemainingMs(accountKey);
  },
  hasLegacyV1Data,
  hasAccounts() { return registryHasAccounts(); },

  async initEncrypted() {
    signedIn = false;
    locked = true;
    activeProfileId = null;
    activeUsernameHash = null;
    activeUsername = null;
    activeClientId = null;
    activeRole = null;
    mustChangePassphrase = false;
    localTestSession = false;
    clearMemorySecrets();
    return {
      locked: true,
      signedIn: false,
      hasPin: false,
      hasLegacy: hasLegacyV1Data(),
      hasAccounts: registryHasAccounts()
    };
  },

  /**
   * Open or resume the passwordless Field Test session used while
   * TEST_RUN_ACCOUNT_BYPASS is enabled. Does not create an account registry entry.
   */
  async startLocalTestSession() {
    const wrappingKey = await getLocalTestWrappingKey();
    if (!wrappingKey) throw new Error('Local test session encryption is unavailable');

    let meta = readJsonKey(LOCAL_TEST_SESSION_KEY);
    let profileId = (meta && meta.profileId) || LOCAL_TEST_PROFILE_ID;
    let vaultKey = null;
    if (meta && meta.wrappedDek) {
      try {
        vaultKey = await unwrapAesKey(meta.wrappedDek, wrappingKey, true);
      } catch (_) {
        vaultKey = null;
      }
    }
    if (!vaultKey) {
      vaultKey = await generateAesKey(true);
      profileId = LOCAL_TEST_PROFILE_ID;
      meta = {
        v: 1,
        profileId,
        wrappedDek: await wrapAesKey(vaultKey, wrappingKey)
      };
      writeJsonKey(LOCAL_TEST_SESSION_KEY, meta);
    }

    const existingEnv = readJsonKey(clientStateKey(profileId)) || await readIdbMirror(clientStateKey(profileId));
    let next;
    if (existingEnv && existingEnv.ct) {
      try {
        next = await loadClientPartition(profileId, vaultKey);
      } catch (_) {
        next = createDefaultState(localTestProfile(profileId));
      }
    } else {
      next = createDefaultState(localTestProfile(profileId));
    }
    next.profile.profileId = profileId;
    next.profile.isTestProfile = true;
    if (!next.profile.clientName) next.profile.clientName = LOCAL_TEST_CLIENT_NAME;

    activeProfileId = profileId;
    activeUsernameHash = null;
    activeUsername = null;
    activeClientId = null;
    activeRole = ROLE_DRIVER;
    activeCryptoKey = vaultKey;
    activeAdminKey = null;
    mustChangePassphrase = false;
    localTestSession = true;
    signedIn = true;
    locked = false;
    state = normalizeState(next, localTestProfile(profileId));
    persist();
    await persistQueue;
    notify();
    return { profileId, clientName: state.profile.clientName };
  },

  async createAccount({ username, passphrase, profile }) {
    localTestSession = false;
    const created = await registerAccount({ username, passphrase });
    activeProfileId = created.profileId;
    activeUsernameHash = created.hash;
    activeUsername = String(username || '').trim().toLowerCase();
    activeClientId = created.clientId;
    activeRole = created.role;
    activeCryptoKey = created.key;
    activeAdminKey = created.adminKey;
    mustChangePassphrase = false;
    signedIn = true;
    locked = false;
    clearAuthLockout(created.hash);
    const preset = profile || {};
    state = createDefaultState({ ...preset, profileId: created.profileId });
    persist();
    await persistQueue;
    notify();
    return { profileId: created.profileId, clientId: created.clientId, role: created.role };
  },

  async login(username, passphrase) {
    localTestSession = false;
    const lookup = await findAccountByUsername(username);
    const accountKey = (lookup && lookup.hash) || await hashUsername(username);
    assertAuthNotLockedOut(accountKey);
    let auth;
    try {
      auth = await authenticateAccount(username, passphrase);
    } catch (err) {
      recordAuthFailure(accountKey);
      const remaining = readAuthLockoutRemainingMs(accountKey);
      if (remaining > 0) throw new Error('Too many attempts. Try again in ' + Math.ceil(remaining / 1000) + 's.');
      throw err;
    }
    let vaultKey = auth.key;
    let next;
    try {
      next = await loadClientPartition(auth.profileId, vaultKey);
    } catch (err) {
      if (auth.legacyVaultKey) next = await loadClientPartition(auth.profileId, auth.legacyVaultKey);
      else throw err;
    }
    activeProfileId = auth.profileId;
    activeUsernameHash = auth.hash;
    activeUsername = String(username || '').trim().toLowerCase();
    activeClientId = auth.clientId || null;
    activeRole = auth.role || ROLE_ADMIN;
    activeCryptoKey = vaultKey;
    activeAdminKey = auth.adminKey || null;
    mustChangePassphrase = auth.mustChangePassphrase === true;
    state = next;
    signedIn = true;
    locked = false;
    if ((auth.iter || LEGACY_PBKDF2_ITERATIONS) < PBKDF2_ITERATIONS) {
      await upgradeAccountKdf(username, passphrase);
      writePinMeta(null);
    }
    if (!auth.envelope) {
      const migrated = await migrateAccountToEnvelope({
        username,
        passphrase,
        vaultKey: auth.legacyVaultKey || auth.key
      });
      activeCryptoKey = migrated.key;
      activeAdminKey = migrated.adminKey || activeAdminKey;
      activeClientId = migrated.clientId;
      activeRole = migrated.role;
      persist();
      await persistQueue;
      writePinMeta(null);
    } else if (activeRole === ROLE_ADMIN && !activeAdminKey) {
      const refreshed = await authenticateAccount(username, passphrase);
      activeAdminKey = refreshed.adminKey || null;
    }
    clearAuthLockout(auth.hash);
    notify();
    return true;
  },

  async migrateLegacyToCulligan({ username, passphrase, legacyPin } = {}) {
    localTestSession = false;
    const migrated = await decryptLegacyV1(legacyPin);
    const created = await registerAccount({ username, passphrase });
    activeProfileId = created.profileId;
    activeUsernameHash = created.hash;
    activeUsername = String(username || '').trim().toLowerCase();
    activeClientId = created.clientId;
    activeRole = created.role;
    activeCryptoKey = created.key;
    activeAdminKey = created.adminKey;
    mustChangePassphrase = false;
    signedIn = true;
    locked = false;
    migrated.schemaVersion = 3;
    migrated.profile = {
      profileId: created.profileId,
      clientName: CULLIGAN_TEST_CLIENT_NAME,
      useProductSpecifics: true,
      productDisplayMode: (migrated.profile && migrated.profile.productDisplayMode) || 'names',
      isTestProfile: true
    };
    if (!migrated.settings) migrated.settings = {};
    if (!Array.isArray(migrated.settings.itemTypes) || !migrated.settings.itemTypes.length) {
      migrated.settings.itemTypes = cloneCulliganProducts();
    }
    migrated.settings.billingPlan = normalizeBillingPlan(
      migrated.settings.billingPlan || migrated.settings.paySchedule || migrated.settings.pay || defaultBillingPlan()
    );
    delete migrated.settings.pay;
    delete migrated.settings.paySchedule;
    state = normalizeState(migrated, { profileId: created.profileId, clientName: CULLIGAN_TEST_CLIENT_NAME });
    persist();
    await persistQueue;
    clearLegacyV1Keys();
    notify();
    return { profileId: created.profileId };
  },

  logout() {
    if (localTestSession) {
      persist();
      notify();
      return true;
    }
    persistQueue = persistQueue.then(() => {}).catch(() => {});
    signedIn = false;
    locked = true;
    localTestSession = false;
    activeProfileId = null;
    activeUsernameHash = null;
    activeUsername = null;
    activeClientId = null;
    activeRole = null;
    mustChangePassphrase = false;
    clearMemorySecrets();
    notify();
    return true;
  },

  async setPin(pin) {
    if (!signedIn || locked) throw new Error('Sign in before setting a PIN');
    const clean = String(pin || '').trim();
    if (!/^\d{4,}$/.test(clean)) throw new Error('PIN must be at least 4 digits');
    const saltB64 = generateSaltB64();
    const pinKey = await deriveKeyFromSecret(clean, base64ToBytes(saltB64), PBKDF2_ITERATIONS);
    const raw = await exportRawKey(activeCryptoKey);
    try {
      const wrapped = await encryptBytes(raw, pinKey);
      writePinMeta({ v: 2, salt: saltB64, iter: PBKDF2_ITERATIONS, wrapped });
    } finally {
      raw.fill(0);
    }
    notify();
    return true;
  },

  async unlockWithPin(pin) {
    const meta = readPinMeta();
    if (!meta) return true;
    if (!activeProfileId && signedIn === false && meta.wrapped) {
      throw new Error('Sign in first');
    }
    assertPinNotLockedOut(activeProfileId);
    const clean = String(pin || '').trim();
    try {
      const pinKey = await deriveKeyFromSecret(clean, base64ToBytes(meta.salt), meta.iter || LEGACY_PBKDF2_ITERATIONS);
      if (meta.wrapped) {
        const raw = await decryptBytes(meta.wrapped, pinKey);
        try {
          const key = await importAesKey(raw, true);
          const profileId = activeProfileId || (state.profile && state.profile.profileId);
          if (!profileId) throw new Error('No active profile');
          state = await loadClientPartition(profileId, key);
          activeCryptoKey = key;
          activeProfileId = profileId;
          signedIn = true;
          locked = false;
          if ((meta.iter || LEGACY_PBKDF2_ITERATIONS) < PBKDF2_ITERATIONS) {
            const saltB64 = generateSaltB64();
            const upgradedPinKey = await deriveKeyFromSecret(clean, base64ToBytes(saltB64), PBKDF2_ITERATIONS);
            const rawUpgrade = await exportRawKey(key);
            try {
              writePinMeta({ v: 2, salt: saltB64, iter: PBKDF2_ITERATIONS, wrapped: await encryptBytes(rawUpgrade, upgradedPinKey) });
            } finally {
              rawUpgrade.fill(0);
            }
          }
          clearPinLockout(profileId);
          notify();
          return true;
        } finally {
          raw.fill(0);
        }
      }
      throw new Error('That PIN did not match. Try again.');
    } catch (err) {
      if (/Too many attempts/.test(err && err.message)) throw err;
      recordPinFailure(activeProfileId);
      const remaining = readPinLockoutRemainingMs(activeProfileId);
      if (remaining > 0) throw new Error('Too many attempts. Try again in ' + Math.ceil(remaining / 1000) + 's.');
      throw new Error('That PIN did not match. Try again.');
    }
  },

  async unlockWithPassphrase(passphrase) {
    if (!activeUsername) throw new Error('Sign in first');
    return Store.login(activeUsername, passphrase);
  },

  lock() {
    if (localTestSession) return false;
    if (!signedIn) return false;
    if (!readPinMeta()) return Store.lockSession();
    persist();
    locked = true;
    activeCryptoKey = null;
    activeAdminKey = null;
    const profileId = activeProfileId;
    const usernameHash = activeUsernameHash;
    const username = activeUsername;
    const clientId = activeClientId;
    const role = activeRole;
    state = createDefaultState({ profileId });
    activeProfileId = profileId;
    activeUsernameHash = usernameHash;
    activeUsername = username;
    activeClientId = clientId;
    activeRole = role;
    optimizeSnapshots.clear();
    notify();
    return true;
  },

  /** Purge the in-memory AES key and lock, even when no PIN is set. */
  lockSession() {
    if (localTestSession) return false;
    if (!signedIn) return false;
    persist();
    locked = true;
    activeCryptoKey = null;
    activeAdminKey = null;
    const profileId = activeProfileId;
    const usernameHash = activeUsernameHash;
    const username = activeUsername;
    const clientId = activeClientId;
    const role = activeRole;
    state = createDefaultState({ profileId });
    activeProfileId = profileId;
    activeUsernameHash = usernameHash;
    activeUsername = username;
    activeClientId = clientId;
    activeRole = role;
    optimizeSnapshots.clear();
    notify();
    return true;
  },

  async removePin() {
    if (locked) throw new Error('Unlock before removing PIN');
    writePinMeta(null);
    notify();
    return true;
  },

  /** Wipe only the signed-in client's namespaced keys, geocache, and in-memory state. */
  async wipeCurrentAccount() {
    if (!signedIn || !activeProfileId) throw new Error('Sign in before wiping account data');
    const profileId = activeProfileId;
    const keepProfile = {
      profileId,
      clientName: state.profile && state.profile.clientName,
      useProductSpecifics: state.profile && state.profile.useProductSpecifics,
      productDisplayMode: state.profile && state.profile.productDisplayMode,
      isTestProfile: state.profile && state.profile.isTestProfile,
      products: state.settings && state.settings.itemTypes,
      billingPlan: state.settings && state.settings.billingPlan
    };
    optimizeSnapshots.clear();
    wipeClientStorageKeys(profileId);
    await deleteIdbKey(clientStateKey(profileId));
    await deleteIdbKey(clientGeocacheKey(profileId));
    await deleteIdbKey(clientPinKey(profileId));
    state = createDefaultState(keepProfile);
    persist();
    await persistQueue;
    notify();
    return true;
  },

  /** Full wipe for automated tests. Production UI uses wipeCurrentAccount. */
  async wipeAllData() {
    activeCryptoKey = null;
    activeAdminKey = null;
    activeProfileId = null;
    activeUsernameHash = null;
    activeUsername = null;
    activeClientId = null;
    activeRole = null;
    mustChangePassphrase = false;
    signedIn = false;
    locked = true;
    localTestSession = false;
    optimizeSnapshots.clear();
    await cryptographicWipeAll([IDB_NAME]);
    state = createDefaultState();
    notify();
    return true;
  },

  update(mutator) {
    if (locked || !signedIn) return;
    mutator(state);
    persist();
    notify();
  },

  replace(next) {
    if (locked || !signedIn) return;
    state = normalizeState(next, { profileId: activeProfileId });
    persist();
    notify();
  },

  reset() {
    if (locked || !signedIn) return;
    state = createDefaultState({
      profileId: activeProfileId,
      ...(state.profile || {}),
      products: state.settings && state.settings.itemTypes,
      billingPlan: state.settings && state.settings.billingPlan
    });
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
  flush() { return persistQueue; },

  exportJson() {
    return JSON.stringify({ app: 'Route Assistant', exportedAt: new Date().toISOString(), state }, null, 2);
  },

  async exportEncryptedBackup(passphrase) {
    if (!passphrase || String(passphrase).length < 6) {
      throw new Error('Password must be at least 6 characters');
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

  async restoreMirrorIfEmpty() {
    const res = await Store.initEncrypted();
    return !res.locked;
  },

  /** Attempt to decrypt another client's stored envelope with the active key (must fail). */
  async tryDecryptForeignPartition(profileId) {
    if (!activeCryptoKey) throw new Error('No active key');
    const env = readJsonKey(clientStateKey(profileId)) || await readIdbMirror(clientStateKey(profileId));
    if (!env) return null;
    return decryptJson(env, activeCryptoKey);
  },

  readRawClientStorage(profileId) {
    const keys = [];
    try {
      if (typeof localStorage === 'undefined') return keys;
      const prefix = 'ra_client_' + profileId + '_';
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) keys.push({ key: k, value: localStorage.getItem(k) });
      }
    } catch (_) {}
    return keys;
  },

  logStopResult(date, stopId, { status = 'done', counts = {}, bottleReturns, bottleReturnsManuallyEdited = false, logNote = '', completedAt } = {}) {
    if (locked || !signedIn) return null;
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
    const useProducts = state.profile && state.profile.useProductSpecifics;
    const hasExplicitReturns = bottleReturns !== null && bottleReturns !== undefined && bottleReturns !== '' && Number.isFinite(Number(bottleReturns));
    const returnsVal = validStatus === 'done' && useProducts
      ? (hasExplicitReturns
        ? Math.trunc(Number(bottleReturns))
        : computeAutoBottleReturns(cleanCounts, state.settings.itemTypes))
      : 0;
    const pieces = useProducts ? sumDeliveredPieces(cleanCounts, state.settings.itemTypes) : 0;
    const note = sanitizeText(logNote, 500);

    stop.status = validStatus;
    stop.statusAt = ts;
    stop.counts = cleanCounts;
    stop.bottleReturns = returnsVal;
    stop.bottleReturnsManuallyEdited = validStatus === 'done' && !!bottleReturnsManuallyEdited;
    stop.logNote = note;

    state.history = state.history.filter(
      (h) => !(h.id === stop.historyId || (h.date === date && h.stopId === stop.id))
    );

    const histId = stop.historyId || makeUid('hist');
    stop.historyId = histId;
    const entry = {
      id: histId,
      date,
      stopId: stop.id,
      stopNumber: stop.stopNumber || stop.code,
      code: stop.stopNumber || stop.code,
      customerName: stop.customerName || stop.name,
      name: stop.customerName || stop.name,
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

  undoStopStatus(date, stopId) {
    if (locked || !signedIn) return false;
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

  getPreviousRouteDate(beforeDate) {
    const dates = Object.keys(state.days)
      .filter((d) => d < beforeDate && Array.isArray(state.days[d].stops) && state.days[d].stops.length > 0)
      .sort();
    return dates.length ? dates[dates.length - 1] : null;
  },

  carryoverStops(targetDate, { sourceDate, statuses = ['skipped', 'attempted'], copyAll = false } = {}) {
    if (locked || !signedIn) return { copiedCount: 0, sourceDate: null };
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
        stopNumber: asStopNumber(s.stopNumber || s.code),
        code: asStopNumber(s.stopNumber || s.code),
        customerName: s.customerName || s.name,
        name: s.customerName || s.name,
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

  getLastDeliveryForStop(stop, { excludeDate = null } = {}) {
    if (!stop || !Array.isArray(state.history) || !state.history.length) return null;
    const codeKey = normKey(stop.stopNumber || stop.code);
    const nameKey = normKey(stop.customerName || stop.name);
    const addrKey = normKey(stop.address);

    const match = state.history.find((h) => {
      if (!h || h.status !== 'done') return false;
      if (excludeDate && h.date === excludeDate) return false;
      if (codeKey && normKey(h.stopNumber || h.code) === codeKey) return true;
      if (nameKey && addrKey && normKey(h.customerName || h.name) === nameKey && normKey(h.address) === addrKey) return true;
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
    if (locked || !signedIn) return false;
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
  },

  async listTeam() {
    if (!signedIn || locked || activeRole !== ROLE_ADMIN || !activeClientId || !activeAdminKey) return [];
    const rows = [];
    for (const rec of listClientAccounts(activeClientId)) {
      rows.push({
        hash: rec.hash,
        username: await decryptAccountUsername(rec, activeAdminKey),
        role: rec.role || ROLE_DRIVER,
        profileId: rec.profileId,
        mustChangePassphrase: rec.mustChangePassphrase === true
      });
    }
    return rows;
  },

  async addTeamUser({ username, passphrase, role }) {
    if (!signedIn || locked || activeRole !== ROLE_ADMIN || !activeAdminKey) {
      throw new Error('Only a client admin can add users');
    }
    const created = await registerAccount({
      username,
      passphrase,
      clientId: activeClientId,
      role: role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_DRIVER,
      adminKey: activeAdminKey
    });
    const empty = createDefaultState({ profileId: created.profileId, clientName: state.profile && state.profile.clientName });
    const env = await encryptJson(empty, created.key, { mode: 'client', profileId: created.profileId });
    const geoEnv = await encryptJson({}, created.key, { mode: 'geocache', profileId: created.profileId });
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(clientStateKey(created.profileId), JSON.stringify(env));
        localStorage.setItem(clientGeocacheKey(created.profileId), JSON.stringify(geoEnv));
      }
    } catch (_) {}
    await appendClientAuditEvent(activeClientId, activeAdminKey, {
      type: 'add_user',
      actor: activeUsername,
      target: username
    });
    notify();
    return created;
  },

  async changeTeamRoleWithPassphrases({ adminPassphrase, username, role, targetPassphrase }) {
    if (!signedIn || locked || activeRole !== ROLE_ADMIN) throw new Error('Only a client admin can change roles');
    if (role === ROLE_ADMIN) {
      await promoteUserToAdmin({
        actorUsername: activeUsername,
        actorPassphrase: adminPassphrase,
        targetUsername: username,
        targetPassphrase
      });
    } else {
      const target = await findAccountByUsername(username);
      if (target && target.role === ROLE_ADMIN && countClientAdmins(activeClientId) <= 1) {
        throw new Error('Each client must keep at least one admin');
      }
      await changeAccountRole({
        actorUsername: activeUsername,
        actorPassphrase: adminPassphrase,
        targetUsername: username,
        role: ROLE_DRIVER
      });
    }
    await appendClientAuditEvent(activeClientId, activeAdminKey, {
      type: 'role_change',
      actor: activeUsername,
      target: username
    });
    const selfDemoted = String(username || '').trim().toLowerCase() === activeUsername && role !== ROLE_ADMIN;
    if (selfDemoted) {
      activeRole = ROLE_DRIVER;
      activeAdminKey = null;
    }
    notify();
    return { ok: true, selfDemoted };
  },

  async removeTeamUser({ adminPassphrase, username }) {
    if (!signedIn || locked || activeRole !== ROLE_ADMIN) throw new Error('Only a client admin can remove users');
    const target = await findAccountByUsername(username);
    if (!target || target.clientId !== activeClientId) throw new Error('That admin action is not allowed');
    if (target.role === ROLE_ADMIN && countClientAdmins(activeClientId) <= 1) {
      throw new Error('Each client must keep at least one admin');
    }
    await removeClientUser({
      actorUsername: activeUsername,
      actorPassphrase: adminPassphrase,
      targetUsername: username
    });
    wipeClientStorageKeys(target.profileId);
    await appendClientAuditEvent(activeClientId, activeAdminKey, {
      type: 'remove_user',
      actor: activeUsername,
      target: username
    });
    if (target.hash === activeUsernameHash) {
      Store.logout();
      return { ok: true, loggedOut: true };
    }
    notify();
    return { ok: true, loggedOut: false };
  },

  async readAuditLog() {
    if (!signedIn || locked || activeRole !== ROLE_ADMIN || !activeAdminKey) return [];
    return readClientAuditLog(activeClientId, activeAdminKey);
  },

  async changePassphrase({ currentPassphrase, nextPassphrase }) {
    if (!signedIn || locked || !activeUsername) throw new Error('Sign in before changing password');
    const changed = await changeOwnPassphrase({
      username: activeUsername,
      currentPassphrase,
      nextPassphrase
    });
    activeCryptoKey = changed.key;
    activeAdminKey = changed.adminKey || activeAdminKey;
    mustChangePassphrase = false;
    notify();
    return true;
  },

  async adminClearLockout({ targetUsername, adminUsername, adminPassphrase }) {
    const adminKeyName = await hashUsername('admin-unlock:' + String(adminUsername || ''));
    assertAdminNotLockedOut(adminKeyName);
    try {
      const admin = await authenticateAccount(adminUsername, adminPassphrase);
      const target = await findAccountByUsername(targetUsername);
      if (!target || admin.role !== ROLE_ADMIN || admin.clientId !== target.clientId || !admin.adminKey) {
        throw new Error('That admin unlock did not match');
      }
      clearAccountLockout(target.hash, target.profileId);
      if (admin.adminKey) {
        await appendClientAuditEvent(admin.clientId, admin.adminKey, {
          type: 'clear_lockout',
          actor: adminUsername,
          target: targetUsername
        });
      }
      clearAdminLockout(adminKeyName);
      return true;
    } catch (err) {
      if (/Too many attempts/.test(err && err.message)) throw err;
      recordAdminFailure(adminKeyName);
      const remaining = readAdminLockoutRemainingMs(adminKeyName);
      if (remaining > 0) throw new Error('Too many attempts. Try again in ' + Math.ceil(remaining / 1000) + 's.');
      throw new Error('That admin unlock did not match');
    }
  },

  async adminResetPassphrase({ targetUsername, adminUsername, adminPassphrase, temporaryPassphrase }) {
    const adminKeyName = await hashUsername('admin-unlock:' + String(adminUsername || ''));
    assertAdminNotLockedOut(adminKeyName);
    try {
      const reset = await resetUserPassphrase({
        adminUsername,
        adminPassphrase,
        targetUsername,
        temporaryPassphrase
      });
      const target = await findAccountByUsername(targetUsername);
      clearAccountLockout(reset.hash, reset.profileId);
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(clientPinKey(reset.profileId));
      } catch (_) {}
      const admin = await authenticateAccount(adminUsername, adminPassphrase);
      if (admin.adminKey) {
        await appendClientAuditEvent(admin.clientId, admin.adminKey, {
          type: 'reset_passphrase',
          actor: adminUsername,
          target: targetUsername
        });
      }
      clearAdminLockout(adminKeyName);
      return true;
    } catch (err) {
      if (/at least 8 characters/.test(err && err.message)) throw err;
      if (/Too many attempts/.test(err && err.message)) throw err;
      recordAdminFailure(adminKeyName);
      const remaining = readAdminLockoutRemainingMs(adminKeyName);
      if (remaining > 0) throw new Error('Too many attempts. Try again in ' + Math.ceil(remaining / 1000) + 's.');
      throw new Error('That admin unlock did not match');
    }
  },

  async adminLockoutRemainingMs(adminUsername) {
    return readAdminLockoutRemainingMs(await hashUsername('admin-unlock:' + String(adminUsername || '')));
  }
};

export { findAccountByUsername, hashUsername };
