// Route Assistant local state with AES-256-GCM encryption at rest (localStorage + IndexedDB mirror).
// Each signed-in client uses a namespaced partition: ra_client_<profileId>_*.

import {
  isCryptoAvailable,
  getOrCreateDeviceKey,
  getExistingDeviceKey,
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
  LOCAL_TEST_WRAP_KEY,
  DEVICE_SESSION_KEY,
  DEVICE_PREFS_KEY,
  LAST_PROFILE_KEY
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
import { notesCapForStop, normalizeMergedStopFields } from './accountMerge.js';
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
  CULLIGAN_TEST_CLIENT_NAME,
  CULLIGAN_CLIENT_PRESET,
  normalizeClientPreset
} from './profile.js';
import { normalizeNavApp, DEFAULT_NAV_APP } from './navigation.js';
import {
  defaultPastDueReviewSettings,
  normalizePastDueReviewSettings
} from './stopNotes.js';
import { normalizeRoutePushSettings, stripRoutePushFromState } from './routePush.js';
import {
  applyPinToTarget,
  applySavedPinToStop,
  lookupLocationPin,
  normalizePin,
  pinFromObject,
  writeLocationPinKeys
} from './locationPin.js';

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
      clientId: sanitizeText(profile.clientId || '', 64),
      clientName: sanitizeText(profile.clientName || 'My Route', 80) || 'My Route',
      useProductSpecifics,
      productDisplayMode: ['names', 'codes', 'both'].includes(profile.productDisplayMode) ? profile.productDisplayMode : 'names',
      isTestProfile: profile.isTestProfile === true,
      clientPreset: normalizeClientPreset(profile.clientPreset),
      quietModeHintSeen: profile.quietModeHintSeen === true
    },
    settings: {
      itemTypes,
      depotStart: { label: '', address: '', lat: null, lng: null, pinSet: false },
      depotEnd: { label: '', address: '', lat: null, lng: null, sameAsStart: true, pinSet: false },
      billingPlan: defaultBillingPlan(profile.billingPlan || profile),
      preferredNavApp: DEFAULT_NAV_APP,
      autoNavigateNextStop: true,
      security: { autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES, privacyBlur: true },
      locationPins: {},
      pastDueReview: defaultPastDueReviewSettings(profile),
      routePush: { secret: '', pairedAt: '', importedMsgIds: [], dismissed: [] }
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

function normalizeDepot(raw, fallback, isEnd) {
  const base = {
    label: '',
    address: '',
    lat: null,
    lng: null,
    pinSet: false,
    ...(isEnd ? { sameAsStart: true } : {})
  };
  const def = fallback && typeof fallback === 'object' ? { ...base, ...fallback } : base;
  if (typeof raw === 'string') {
    return { ...def, address: sanitizeText(raw, 240), label: def.label || '' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...def };
  const next = {
    label: sanitizeText(raw.label || '', 80),
    address: sanitizeText(raw.address || '', 240),
    lat: toNumOrNull(raw.lat),
    lng: toNumOrNull(raw.lng),
    pinSet: raw.pinSet === true || raw.hasCustomPin === true
  };
  if (isEnd) next.sameAsStart = typeof raw.sameAsStart === 'boolean' ? raw.sameAsStart : true;
  const pin = pinFromObject(raw);
  if (pin) applyPinToTarget(next, pin);
  else if (next.pinSet) {
    const coords = normalizePin(next.lat, next.lng);
    if (coords) applyPinToTarget(next, coords);
    else next.pinSet = false;
  }
  return next;
}

function normalizeLocationPins(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const pin = value && typeof value === 'object' ? normalizePin(value.lat, value.lng) : null;
    const cleanKey = sanitizeText(key, 240);
    if (!cleanKey || !pin) continue;
    out[cleanKey] = { lat: pin.lat, lng: pin.lng, updatedAt: value.updatedAt || null };
  }
  return out;
}

function depotHasSavedPlace(depot) {
  if (!depot || typeof depot !== 'object') return false;
  return !!(String(depot.address || '').trim() || String(depot.label || '').trim() || pinFromObject(depot) || (Number.isFinite(depot.lat) && Number.isFinite(depot.lng)));
}

function stateLooksSparse(st) {
  if (!st || typeof st !== 'object') return true;
  const settings = st.settings || {};
  if (depotHasSavedPlace(settings.depotStart) || depotHasSavedPlace(settings.depotEnd)) return false;
  if (settings.locationPins && Object.keys(settings.locationPins).length) return false;
  const days = st.days && typeof st.days === 'object' ? Object.values(st.days) : [];
  if (days.some((day) => day && Array.isArray(day.stops) && day.stops.length)) return false;
  if (Array.isArray(st.history) && st.history.length) return false;
  if (Array.isArray(st.reminders) && st.reminders.length) return false;
  return true;
}

function applySavedPinsToState(st) {
  if (!st || !st.settings) return st;
  const pins = st.settings.locationPins || {};
  for (const day of Object.values(st.days || {})) {
    if (!day || !Array.isArray(day.stops)) continue;
    day.stops = day.stops.map((stop) => applySavedPinToStop(stop, pins));
  }
  return st;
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
  normalizeMergedStopFields(stop);
  stop.notes = sanitizeText(stop.notes || '', notesCapForStop(stop));
  stop.logNote = sanitizeText(stop.logNote || '', 500);
  stop.accountNumber = sanitizeText(stop.accountNumber || stop.account || '', 40);
  stop.phone = sanitizeText(stop.phone || '', 32);
  stop.balance = sanitizeText(stop.balance == null ? '' : String(stop.balance), 24);
  const periodNum = Number(stop.billingPeriod != null ? stop.billingPeriod : (stop.per != null ? stop.per : stop.period));
  stop.billingPeriod = Number.isFinite(periodNum) && periodNum > 0 ? Math.floor(periodNum) : null;
  stop.per = stop.billingPeriod;
  stop.period = stop.billingPeriod;
  if (stop.accountConfidence === 'low') stop.accountConfidence = 'low';
  else if (stop.accountConfidence) stop.accountConfidence = 'high';
  stop.pastDueKept = stop.pastDueKept === true;
  stop.tags = Array.isArray(stop.tags) ? stop.tags.map((x) => sanitizeText(x, 60)).filter(Boolean) : [];
  if (Array.isArray(stop.productCodes)) {
    stop.productCodes = stop.productCodes.map((code) => sanitizeText(String(code), 60)).filter(Boolean);
  }
  stop.willCall = !!stop.willCall;
  if (!STOP_STATUSES.includes(stop.status)) stop.status = 'pending';
  stop.lat = toNumOrNull(stop.lat);
  stop.lng = toNumOrNull(stop.lng);
  const stopPin = pinFromObject(stop);
  const pinSource = stop.pinSource === 'route-file' ? 'route-file' : '';
  if (stopPin) applyPinToTarget(stop, stopPin);
  else {
    stop.pinSet = false;
    stop.hasCustomPin = false;
  }
  if (stopPin && pinSource === 'route-file') stop.pinSource = 'route-file';
  else delete stop.pinSource;
  stop.counts = stop.counts && typeof stop.counts === 'object' ? stop.counts : {};
  stop.bottleReturns = stop.bottleReturns !== null && stop.bottleReturns !== undefined && stop.bottleReturns !== '' && Number.isFinite(Number(stop.bottleReturns)) ? Math.trunc(Number(stop.bottleReturns)) : 0;
  stop.bottleReturnsManuallyEdited = !!stop.bottleReturnsManuallyEdited;
  if (stop.historyId != null) stop.historyId = sanitizeText(stop.historyId, 64);
  stop.needsPin = stop.needsPin === true;
  stop.timeWindowWarning = sanitizeText(stop.timeWindowWarning || '', 160);
  stop.timeWindowKind = ['early', 'late', 'avoid'].includes(stop.timeWindowKind) ? stop.timeWindowKind : '';
  stop.geocodeQuality = sanitizeText(stop.geocodeQuality || '', 24);
  return stop;
}

const CULLIGAN_IDENTITY_KEY = 'ra_culligan_identity_v1';

function readCulliganIdentity() {
  const raw = readJsonKey(CULLIGAN_IDENTITY_KEY);
  if (!raw || typeof raw !== 'object') return null;
  const profileId = sanitizeText(raw.profileId || '', 64);
  const clientId = sanitizeText(raw.clientId || '', 64);
  if (!profileId && !clientId) return null;
  return { profileId, clientId };
}

function writeCulliganIdentity(profileId, clientId) {
  const next = {
    profileId: sanitizeText(profileId || '', 64),
    clientId: sanitizeText(clientId || '', 64)
  };
  if (!next.profileId && !next.clientId) return;
  writeJsonKey(CULLIGAN_IDENTITY_KEY, next);
}

function profileMatchesCulliganIdentity(profile = {}) {
  if (!profile || typeof profile !== 'object') return false;
  if (profile.profileId && profile.profileId === LOCAL_TEST_PROFILE_ID) return true;
  const identity = readCulliganIdentity();
  if (!identity) return false;
  if (identity.profileId && profile.profileId && identity.profileId === profile.profileId) return true;
  if (identity.clientId && profile.clientId && identity.clientId === profile.clientId) return true;
  return false;
}

function stampTrustedCulliganPreset(st) {
  if (!st || !st.profile) return st;
  st.profile.clientPreset = profileMatchesCulliganIdentity(st.profile) ? CULLIGAN_CLIENT_PRESET : '';
  return st;
}

function bootstrapExistingCulliganIdentity(st, rawProfile) {
  if (!st || !st.profile || readCulliganIdentity()) return st;
  if (st.profile.profileId === LOCAL_TEST_PROFILE_ID) {
    writeCulliganIdentity(st.profile.profileId, st.profile.clientId || '');
    return stampTrustedCulliganPreset(st);
  }
  const missingPresetField = !rawProfile || !Object.prototype.hasOwnProperty.call(rawProfile, 'clientPreset');
  // One-time: record the stored IDs of the already-created Culligan test profile.
  // Never match by clientName, and never tag every profile on the device.
  if (missingPresetField && rawProfile && rawProfile.isTestProfile === true && st.profile.profileId) {
    writeCulliganIdentity(st.profile.profileId, st.profile.clientId || rawProfile.clientId || '');
  }
  return stampTrustedCulliganPreset(st);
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
  st.profile.clientId = sanitizeText(st.profile.clientId || profileHint.clientId || '', 64);
  st.profile.clientName = sanitizeText(st.profile.clientName || def.profile.clientName, 80) || def.profile.clientName;
  st.profile.useProductSpecifics = st.profile.useProductSpecifics === true;
  st.profile.productDisplayMode = ['names', 'codes', 'both'].includes(st.profile.productDisplayMode)
    ? st.profile.productDisplayMode
    : 'names';
  st.profile.isTestProfile = st.profile.isTestProfile === true;
  // Imports, backups, and prefs cannot set the Culligan identifier.
  st.profile.clientPreset = '';
  st.profile.quietModeHintSeen = st.profile.quietModeHintSeen === true;

  stampTrustedCulliganPreset(st);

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
  s.depotStart = normalizeDepot(s.depotStart, def.settings.depotStart, false);
  s.depotEnd = normalizeDepot(s.depotEnd, def.settings.depotEnd, true);
  s.locationPins = normalizeLocationPins(s.locationPins);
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
  s.pastDueReview = normalizePastDueReviewSettings(s.pastDueReview, st.profile);
  s.routePush = normalizeRoutePushSettings(s.routePush);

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
        notes: sanitizeText(h.notes || '', Array.isArray(h.mergedNoteGroups) && h.mergedNoteGroups.length > 1 ? 8500 : 500),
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
  applySavedPinsToState(st);
  if (pinFromObject(st.settings.depotStart)) applyPinToTarget(st.settings.depotStart, pinFromObject(st.settings.depotStart));
  if (pinFromObject(st.settings.depotEnd)) applyPinToTarget(st.settings.depotEnd, pinFromObject(st.settings.depotEnd));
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
            localStorage.setItem(LAST_PROFILE_KEY, JSON.stringify(profileId));
          }
        } catch (_) {}
        await writeIdbMirror(stateKey, env);
        await writeIdbMirror(geoKey, geoEnv);
        await writeDevicePrefsSidecar(snapshot);
        await rememberDeviceSession(profileId, key);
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
    const raw = await decryptJson(env, key);
    const rawProfile = raw && raw.profile && typeof raw.profile === 'object'
      ? { ...raw.profile }
      : null;
    next = normalizeState(raw, { profileId });
    next = bootstrapExistingCulliganIdentity(next, rawProfile);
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
  return stampTrustedCulliganPreset(next);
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
  const deviceKey = await getExistingDeviceKey();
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
    clientPreset: CULLIGAN_CLIENT_PRESET,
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

async function getDurableWrapKey({ create = true } = {}) {
  if (typeof localStorage === 'undefined' || !isCryptoAvailable()) return null;
  let rawB64 = null;
  try { rawB64 = localStorage.getItem(LOCAL_TEST_WRAP_KEY); } catch (_) { rawB64 = null; }
  if (!rawB64 && create) {
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    rawB64 = bytesToBase64(raw);
    try { localStorage.setItem(LOCAL_TEST_WRAP_KEY, rawB64); } catch (_) {}
  }
  if (!rawB64) return null;
  try {
    return await importAesKey(base64ToBytes(rawB64), false);
  } catch (_) {
    return null;
  }
}

async function listWrappingKeys({ createDurable = false, createDevice = false } = {}) {
  const keys = [];
  const durable = await getDurableWrapKey({ create: createDurable });
  if (durable) keys.push(durable);
  if (indexedDbAvailable()) {
    const deviceKey = createDevice ? await getOrCreateDeviceKey() : await getExistingDeviceKey();
    if (deviceKey) keys.push(deviceKey);
  }
  return keys;
}

async function unwrapWithAnyKey(envelope, keys) {
  if (!envelope) return null;
  for (const key of keys) {
    try {
      return await unwrapAesKey(envelope, key, true);
    } catch (_) {}
  }
  return null;
}

async function wrapWithDurableKey(vaultKey) {
  const wrappingKey = (await getDurableWrapKey({ create: true })) || (await getOrCreateDeviceKey());
  if (!wrappingKey) throw new Error('Local test session encryption is unavailable');
  return wrapAesKey(vaultKey, wrappingKey);
}

async function rememberDeviceSession(profileId, vaultKey) {
  if (!profileId || !vaultKey) return;
  try {
    const wrappedDek = await wrapWithDurableKey(vaultKey);
    writeJsonKey(DEVICE_SESSION_KEY, { v: 1, profileId, wrappedDek });
    writeJsonKey(LAST_PROFILE_KEY, profileId);
  } catch (_) {}
}

function prefsFromState(st) {
  const settings = (st && st.settings) || {};
  return {
    v: 1,
    depotStart: settings.depotStart || null,
    depotEnd: settings.depotEnd || null,
    locationPins: settings.locationPins || {},
    preferredNavApp: settings.preferredNavApp,
    autoNavigateNextStop: settings.autoNavigateNextStop,
    pastDueReview: settings.pastDueReview || null,
    pastDueReviewProfileId: (st && st.profile && st.profile.profileId) || ''
  };
}

async function writeDevicePrefsSidecar(snapshot) {
  try {
    const wrap = await getDurableWrapKey({ create: true });
    if (!wrap) return;
    const env = await encryptJson(prefsFromState(snapshot), wrap, { mode: 'device-prefs' });
    writeJsonKey(DEVICE_PREFS_KEY, env);
    await writeIdbMirror(DEVICE_PREFS_KEY, env);
  } catch (_) {}
}

async function readDevicePrefsSidecar() {
  const keys = await listWrappingKeys({ createDurable: false, createDevice: false });
  let env = readJsonKey(DEVICE_PREFS_KEY);
  if (!env) env = await readIdbMirror(DEVICE_PREFS_KEY);
  if (!env || !env.ct) return null;
  for (const key of keys) {
    try {
      const prefs = await decryptJson(env, key);
      if (prefs && typeof prefs === 'object') return prefs;
    } catch (_) {}
  }
  return null;
}

function mergePrefsIntoState(st, prefs) {
  if (!st || !prefs || typeof prefs !== 'object') return st;
  if (prefs && typeof prefs === 'object') {
    delete prefs.clientPreset;
    if (prefs.profile && typeof prefs.profile === 'object') delete prefs.profile.clientPreset;
  }
  if (!st.settings) st.settings = {};
  if (!depotHasSavedPlace(st.settings.depotStart) && depotHasSavedPlace(prefs.depotStart)) {
    st.settings.depotStart = normalizeDepot(prefs.depotStart, st.settings.depotStart, false);
  } else if (st.settings.depotStart && !pinFromObject(st.settings.depotStart) && pinFromObject(prefs.depotStart)) {
    applyPinToTarget(st.settings.depotStart, pinFromObject(prefs.depotStart));
  }
  if (!depotHasSavedPlace(st.settings.depotEnd) && depotHasSavedPlace(prefs.depotEnd)) {
    st.settings.depotEnd = normalizeDepot(prefs.depotEnd, st.settings.depotEnd, true);
  } else if (st.settings.depotEnd && !pinFromObject(st.settings.depotEnd) && pinFromObject(prefs.depotEnd)) {
    applyPinToTarget(st.settings.depotEnd, pinFromObject(prefs.depotEnd));
  }
  const incomingPins = normalizeLocationPins(prefs.locationPins);
  st.settings.locationPins = { ...incomingPins, ...(st.settings.locationPins || {}) };
  applySavedPinsToState(st);
  const sameProfile = !prefs.pastDueReviewProfileId || !st.profile || !st.profile.profileId
    || prefs.pastDueReviewProfileId === st.profile.profileId;
  if (sameProfile && prefs.pastDueReview && typeof prefs.pastDueReview === 'object') {
    if (!st.settings.pastDueReview || stateLooksSparse(st)) {
      st.settings.pastDueReview = prefs.pastDueReview;
    }
  }
  return st;
}

function listStoredClientProfileIds() {
  const ids = new Set();
  try {
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        const match = key && key.match(/^ra_client_(.+)_state$/);
        if (match && match[1]) ids.add(match[1]);
      }
      const lastRaw = localStorage.getItem(LAST_PROFILE_KEY);
      if (lastRaw) {
        try {
          const parsed = JSON.parse(lastRaw);
          if (typeof parsed === 'string' && parsed) ids.add(parsed);
          else ids.add(lastRaw);
        } catch (_) {
          ids.add(lastRaw);
        }
      }
    }
  } catch (_) {}
  return Array.from(ids);
}

async function readClientEnvelope(profileId) {
  const stateKey = clientStateKey(profileId);
  return readJsonKey(stateKey) || await readIdbMirror(stateKey);
}

async function tryDecryptPartition(profileId, keys) {
  const env = await readClientEnvelope(profileId);
  if (!env || !env.ct) return null;
  for (const key of keys) {
    try {
      return normalizeState(await decryptJson(env, key), { profileId });
    } catch (_) {}
  }
  return null;
}

async function recoverLegacyState() {
  try {
    if (!hasLegacyV1Data()) return null;
    const pinMeta = readJsonKey(PIN_META_KEY);
    if (pinMeta && pinMeta.salt) return null;
    return await decryptLegacyV1();
  } catch (_) {
    return null;
  }
}

function adoptRecoveredState(current, recovered, profileId) {
  if (!recovered || typeof recovered !== 'object') return current;
  const next = normalizeState(recovered, { profileId, ...(current && current.profile) });
  next.profile = {
    ...(current && current.profile ? current.profile : {}),
    ...next.profile,
    profileId,
    isTestProfile: true,
    clientName: (current && current.profile && current.profile.clientName) || next.profile.clientName || LOCAL_TEST_CLIENT_NAME
  };
  return stampTrustedCulliganPreset(next);
}

async function recoverPriorPersistedState(current, profileId, vaultKey) {
  let next = current;
  const wrapKeys = await listWrappingKeys({ createDurable: false, createDevice: false });
  const decryptKeys = vaultKey ? [vaultKey, ...wrapKeys] : wrapKeys;

  if (stateLooksSparse(next) || !depotHasSavedPlace(next.settings && next.settings.depotStart)) {
    const session = readJsonKey(DEVICE_SESSION_KEY);
    if (session && session.wrappedDek && session.profileId) {
      const recoveredKey = await unwrapWithAnyKey(session.wrappedDek, wrapKeys);
      if (recoveredKey) {
        const recovered = await tryDecryptPartition(session.profileId, [recoveredKey, ...decryptKeys]);
        if (recovered && !stateLooksSparse(recovered)) next = adoptRecoveredState(next, recovered, profileId);
      }
    }
  }

  if (stateLooksSparse(next) || !depotHasSavedPlace(next.settings && next.settings.depotStart)) {
    for (const otherId of listStoredClientProfileIds()) {
      if (!otherId || otherId === profileId) continue;
      const recovered = await tryDecryptPartition(otherId, decryptKeys);
      if (recovered && (!stateLooksSparse(recovered) || depotHasSavedPlace(recovered.settings && recovered.settings.depotStart))) {
        next = adoptRecoveredState(next, recovered, profileId);
        break;
      }
    }
  }

  if (stateLooksSparse(next) || !depotHasSavedPlace(next.settings && next.settings.depotStart)) {
    const legacy = await recoverLegacyState();
    if (legacy && (!stateLooksSparse(legacy) || depotHasSavedPlace(legacy.settings && legacy.settings.depotStart))) {
      next = adoptRecoveredState(next, legacy, profileId);
    }
  }

  const prefs = await readDevicePrefsSidecar();
  if (prefs) next = mergePrefsIntoState(next, prefs);
  return normalizeState(next, localTestProfile(profileId));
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
    const existingWrapKeys = await listWrappingKeys({ createDurable: false, createDevice: false });
    let meta = readJsonKey(LOCAL_TEST_SESSION_KEY);
    let profileId = (meta && meta.profileId) || LOCAL_TEST_PROFILE_ID;
    const existingEnv = await readClientEnvelope(profileId);
    let vaultKey = null;
    if (meta && meta.wrappedDek) {
      vaultKey = await unwrapWithAnyKey(meta.wrappedDek, existingWrapKeys);
    }
    if (!vaultKey && existingEnv && existingEnv.ct) {
      throw new Error('Saved Field Test data is still on this device, but the session key could not be opened. Reload after unlocking the device storage.');
    }
    if (!vaultKey) {
      const wrappingKey = (await getDurableWrapKey({ create: true })) || (indexedDbAvailable() ? await getOrCreateDeviceKey() : null);
      if (!wrappingKey) throw new Error('Local test session encryption is unavailable');
      vaultKey = await generateAesKey(true);
      profileId = LOCAL_TEST_PROFILE_ID;
      meta = {
        v: 1,
        profileId,
        wrappedDek: await wrapAesKey(vaultKey, wrappingKey)
      };
      writeJsonKey(LOCAL_TEST_SESSION_KEY, meta);
    } else {
      try {
        const durable = await getDurableWrapKey({ create: true });
        if (durable) {
          meta = {
            ...(meta || {}),
            v: 1,
            profileId,
            wrappedDek: await wrapAesKey(vaultKey, durable)
          };
          writeJsonKey(LOCAL_TEST_SESSION_KEY, meta);
        }
      } catch (_) {}
    }

    let next;
    if (existingEnv && existingEnv.ct) {
      next = await loadClientPartition(profileId, vaultKey);
    } else {
      next = createDefaultState(localTestProfile(profileId));
    }
    next = await recoverPriorPersistedState(next, profileId, vaultKey);
    next.profile.profileId = profileId;
    next.profile.isTestProfile = true;
    if (!next.profile.clientName) next.profile.clientName = LOCAL_TEST_CLIENT_NAME;
    next = stampTrustedCulliganPreset(next);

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
    const preset = { ...(profile || {}) };
    const culliganPreset = preset.culliganPreset === true;
    delete preset.clientPreset;
    delete preset.culliganPreset;
    if (culliganPreset) {
      preset.isTestProfile = true;
      writeCulliganIdentity(created.profileId, created.clientId);
    }
    state = createDefaultState({
      ...preset,
      profileId: created.profileId,
      clientId: created.clientId,
      clientPreset: culliganPreset ? CULLIGAN_CLIENT_PRESET : ''
    });
    const prefs = await readDevicePrefsSidecar();
    if (prefs) state = normalizeState(mergePrefsIntoState(state, prefs), { profileId: created.profileId, clientId: created.clientId, ...preset });
    state = stampTrustedCulliganPreset(state);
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
      writePinMeta(null);
    } else if (activeRole === ROLE_ADMIN && !activeAdminKey) {
      const refreshed = await authenticateAccount(username, passphrase);
      activeAdminKey = refreshed.adminKey || null;
    }
    const prefs = await readDevicePrefsSidecar();
    if (prefs) state = normalizeState(mergePrefsIntoState(state, prefs), { profileId: activeProfileId });
    persist();
    await persistQueue;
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
      clientId: created.clientId,
      clientName: CULLIGAN_TEST_CLIENT_NAME,
      useProductSpecifics: true,
      productDisplayMode: (migrated.profile && migrated.profile.productDisplayMode) || 'names',
      isTestProfile: true
    };
    writeCulliganIdentity(created.profileId, created.clientId);
    if (!migrated.settings) migrated.settings = {};
    if (!Array.isArray(migrated.settings.itemTypes) || !migrated.settings.itemTypes.length) {
      migrated.settings.itemTypes = cloneCulliganProducts();
    }
    migrated.settings.billingPlan = normalizeBillingPlan(
      migrated.settings.billingPlan || migrated.settings.paySchedule || migrated.settings.pay || defaultBillingPlan()
    );
    delete migrated.settings.pay;
    delete migrated.settings.paySchedule;
    state = stampTrustedCulliganPreset(normalizeState(migrated, { profileId: created.profileId, clientId: created.clientId, clientName: CULLIGAN_TEST_CLIENT_NAME }));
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
          persist();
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
      clientPreset: state.profile && state.profile.clientPreset,
      clientId: state.profile && state.profile.clientId,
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

  hasRecoverablePriorData() {
    if (depotHasSavedPlace(state.settings && state.settings.depotStart)) return false;
    if (!stateLooksSparse(state)) return false;
    return listStoredClientProfileIds().some((id) => id && id !== activeProfileId) || hasLegacyV1Data() || registryHasAccounts();
  },

  setStopLocationPin(stopId, lat, lng, date = null) {
    if (locked || !signedIn) return null;
    const pin = normalizePin(lat, lng);
    if (!pin) throw new Error('Enter valid latitude and longitude.');
    let found = null;
    const applyTo = (stop) => {
      applyPinToTarget(stop, pin);
      delete stop.pinSource;
      state.settings.locationPins = writeLocationPinKeys(state.settings.locationPins, stop, pin);
      found = stop;
    };
    if (stopId) {
      for (const day of Object.values(state.days || {})) {
        const stop = day && Array.isArray(day.stops) ? day.stops.find((s) => s.id === stopId) : null;
        if (stop) applyTo(stop);
      }
    }
    if (!found && date && state.days[date]) {
      const stop = state.days[date].stops.find((s) => s.id === stopId);
      if (stop) applyTo(stop);
    }
    if (found) {
      for (const day of Object.values(state.days || {})) {
        if (!day || !Array.isArray(day.stops)) continue;
        for (const stop of day.stops) applySavedPinToStop(stop, state.settings.locationPins);
      }
    }
    persist();
    notify();
    return found;
  },

  clearStopLocationPin(stopId) {
    if (locked || !signedIn) return false;
    let found = null;
    for (const day of Object.values(state.days || {})) {
      const stop = day && Array.isArray(day.stops) ? day.stops.find((s) => s.id === stopId) : null;
      if (!stop) continue;
      found = stop;
      state.settings.locationPins = writeLocationPinKeys(state.settings.locationPins, stop, null);
      applyPinToTarget(stop, null);
      delete stop.pinSource;
      stop.lat = null;
      stop.lng = null;
    }
    if (!found) return false;
    persist();
    notify();
    return true;
  },

  applySavedPinsToDay(date) {
    if (locked || !signedIn) return;
    const day = date ? state.days[date] : null;
    if (day && Array.isArray(day.stops)) {
      day.stops = day.stops.map((stop) => applySavedPinToStop(stop, state.settings.locationPins || {}));
      persist();
    }
  },

  setDepotLocationPin(which, lat, lng) {
    if (locked || !signedIn) return null;
    const pin = normalizePin(lat, lng);
    if (!pin) throw new Error('Enter valid latitude and longitude.');
    const key = which === 'end' ? 'depotEnd' : 'depotStart';
    if (!state.settings[key] || typeof state.settings[key] !== 'object') {
      state.settings[key] = key === 'depotEnd'
        ? { label: '', address: '', lat: null, lng: null, sameAsStart: true, pinSet: false }
        : { label: '', address: '', lat: null, lng: null, pinSet: false };
    }
    applyPinToTarget(state.settings[key], pin);
    if (key === 'depotStart' && state.settings.depotEnd && state.settings.depotEnd.sameAsStart) {
      applyPinToTarget(state.settings.depotEnd, pin);
    }
    persist();
    notify();
    return state.settings[key];
  },

  clearDepotLocationPin(which) {
    if (locked || !signedIn) return false;
    const key = which === 'end' ? 'depotEnd' : 'depotStart';
    const depot = state.settings[key];
    if (!depot || typeof depot !== 'object') return false;
    applyPinToTarget(depot, null);
    depot.lat = null;
    depot.lng = null;
    if (key === 'depotStart' && state.settings.depotEnd && state.settings.depotEnd.sameAsStart) {
      applyPinToTarget(state.settings.depotEnd, null);
      state.settings.depotEnd.lat = null;
      state.settings.depotEnd.lng = null;
    }
    persist();
    notify();
    return true;
  },

  async restorePriorAccountIntoCurrentSession({ username, passphrase } = {}) {
    if (!signedIn || locked) throw new Error('Open the current session before restoring saved data');
    const auth = await authenticateAccount(username, passphrase);
    const recovered = await loadClientPartition(auth.profileId, auth.key);
    if (!recovered) throw new Error('No saved route data was found for that account');
    const profileId = activeProfileId;
    const keepProfile = { ...(state.profile || {}) };
    state = adoptRecoveredState(state, recovered, profileId);
    state.profile = {
      ...state.profile,
      ...keepProfile,
      profileId,
      isTestProfile: localTestSession ? true : keepProfile.isTestProfile === true
    };
    state = stampTrustedCulliganPreset(state);
    persist();
    await persistQueue;
    notify();
    return true;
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
    return JSON.stringify({
      app: 'Route Assistant',
      exportedAt: new Date().toISOString(),
      state: stripRoutePushFromState(state)
    }, null, 2);
  },

  async exportEncryptedBackup(passphrase) {
    if (!passphrase || String(passphrase).length < 6) {
      throw new Error('Password must be at least 6 characters');
    }
    const env = await encryptBackup({ app: 'Route Assistant', state: stripRoutePushFromState(state) }, passphrase);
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
      notes: Array.isArray(stop.mergedNoteGroups) && stop.mergedNoteGroups.length > 1
        ? sanitizeText([note, stop.notes].filter(Boolean).join(note && stop.notes ? ' | ' : ''), 8000)
        : note,
      mergedNoteGroups: Array.isArray(stop.mergedNoteGroups) ? stop.mergedNoteGroups : undefined,
      mergedStopNumbers: Array.isArray(stop.mergedStopNumbers) ? stop.mergedStopNumbers : undefined,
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
      const filePin = s.pinSource === 'route-file';
      targetDay.stops.push({
        id: makeUid('st'),
        stopNumber: asStopNumber(s.stopNumber || s.code),
        code: asStopNumber(s.stopNumber || s.code),
        customerName: s.customerName || s.name,
        name: s.customerName || s.name,
        address: s.address,
        notes: s.notes,
        accountNumber: s.accountNumber || '',
        phone: s.phone || '',
        balance: s.balance || '',
        billingPeriod: s.billingPeriod || null,
        pastDueKept: false,
        tags: Array.isArray(s.tags) ? [...s.tags] : [],
        willCall: !!s.willCall,
        lat: filePin ? null : toNumOrNull(s.lat),
        lng: filePin ? null : toNumOrNull(s.lng),
        pinSet: filePin ? false : s.pinSet === true,
        hasCustomPin: filePin ? false : (s.hasCustomPin === true || s.pinSet === true),
        locationPin: filePin ? undefined : (s.locationPin && typeof s.locationPin === 'object' ? { lat: s.locationPin.lat, lng: s.locationPin.lng } : undefined),
        status: 'pending',
        statusAt: null,
        counts: {},
        bottleReturns: 0,
        bottleReturnsManuallyEdited: false,
        logNote: ''
      });
      applySavedPinToStop(targetDay.stops[targetDay.stops.length - 1], state.settings.locationPins);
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
