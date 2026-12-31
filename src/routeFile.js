// Route-file validation and scan-path mapping.
// Importable from the browser and from Node. No network, no DOM.

import { finalizeClientManifestStops, prepareClientManifestStops } from './scanMapping.js';
import { accountMatchKey } from './accountMerge.js';

export const ROUTE_FILE_KIND = 'route-assistant-route';
export const ROUTE_FILE_VERSION = 1;
export const ROUTE_FILE_MAX_BYTES = 256 * 1024;
export const ROUTE_FILE_MAX_STOPS = 150;
export const ROUTE_FILE_MAX_PRODUCTS = 12;
export const ROUTE_FILE_NOTES_MAX = 500;
export const ROUTE_FILE_NAME_MAX = 160;
export const ROUTE_FILE_STREET_MAX = 160;
export const ROUTE_FILE_CITY_MAX = 80;
export const ROUTE_FILE_ACCOUNT_MAX = 40;
export const ROUTE_FILE_STATE_MAX = 2;
export const ROUTE_FILE_ZIP_MAX = 10;
export const ROUTE_FILE_T_MAX = 4;

export const ROUTE_FILE_ERROR_BAD = 'bad-file';
export const ROUTE_FILE_ERROR_TOO_LARGE = 'too-large';
export const ROUTE_FILE_ERROR_NO_STOPS = 'no-stops';

const TOP_KEYS = ['kind', 'version', 'date', 'stops'];
const STOP_KEYS = [
  't', 'account', 'name', 'street', 'city', 'state', 'zip',
  'per', 'products', 'notes', 'lat', 'lng', 'willCall', 'starred'
];
const PRODUCT_KEYS = ['code', 'qty'];
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const T_RE = /^T\d{0,3}$/;
const ACCOUNT_RE = /^\d+$/;
const STATE_RE = /^[A-Za-z]{2}$/;
const ZIP_RE = /^\d{5}(?:-?\d{4})?$/;
const PRODUCT_RE = /^\d{5}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function fail(code) {
  return { ok: false, error: code, date: '', stops: [], summary: emptySummary() };
}

function emptySummary() {
  return {
    stops: 0,
    withPins: 0,
    badPinsDropped: 0,
    mergesExpected: 0,
    perAtLeast2: 0,
    warnings: 0,
    tNumbers: []
  };
}

function ownValue(obj, key) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  if (BLOCKED_KEYS.has(key)) return undefined;
  if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined;
  return obj[key];
}

function stripBom(text) {
  const raw = String(text == null ? '' : text);
  return raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
}

function isRealDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cappedString(value, max) {
  if (typeof value !== 'string') return null;
  if (value.length > max) return null;
  return value;
}

function validCoordPair(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (lat === 0 && lng === 0) return false;
  return true;
}

function readProducts(raw) {
  if (!Array.isArray(raw)) return null;
  if (raw.length > ROUTE_FILE_MAX_PRODUCTS) return { tooMany: true };
  const products = [];
  for (const item of raw) {
    if (!isPlainObject(item)) return null;
    const code = ownValue(item, 'code');
    const qty = ownValue(item, 'qty');
    if (typeof code !== 'string' || !PRODUCT_RE.test(code)) return null;
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 0 || qty > 999) return null;
    products.push({ code, qty });
  }
  return { products };
}

function readStop(raw) {
  if (!isPlainObject(raw)) return null;
  const t = ownValue(raw, 't');
  const account = ownValue(raw, 'account');
  const name = cappedString(ownValue(raw, 'name'), ROUTE_FILE_NAME_MAX);
  const street = cappedString(ownValue(raw, 'street'), ROUTE_FILE_STREET_MAX);
  const city = cappedString(ownValue(raw, 'city'), ROUTE_FILE_CITY_MAX);
  const state = ownValue(raw, 'state');
  const zip = ownValue(raw, 'zip');
  const per = ownValue(raw, 'per');
  const notes = cappedString(ownValue(raw, 'notes'), ROUTE_FILE_NOTES_MAX);
  const productsRead = readProducts(ownValue(raw, 'products'));
  if (typeof t !== 'string' || t.length > ROUTE_FILE_T_MAX || !T_RE.test(t)) return null;
  if (typeof account !== 'string' || account.length > ROUTE_FILE_ACCOUNT_MAX || !ACCOUNT_RE.test(account)) return null;
  if (name == null || street == null || city == null || notes == null) return null;
  if (typeof state !== 'string' || state.length > ROUTE_FILE_STATE_MAX || !STATE_RE.test(state)) return null;
  if (typeof zip !== 'string' || zip.length > ROUTE_FILE_ZIP_MAX || !ZIP_RE.test(zip)) return null;
  if (typeof per !== 'number' || !Number.isInteger(per) || per < 0 || per > 99) return null;
  if (!productsRead || productsRead.tooMany) return productsRead && productsRead.tooMany ? { tooMany: true } : null;

  const willCallRaw = ownValue(raw, 'willCall');
  const starredRaw = ownValue(raw, 'starred');
  if (willCallRaw !== undefined && typeof willCallRaw !== 'boolean') return null;
  if (starredRaw !== undefined && typeof starredRaw !== 'boolean') return null;

  const hasLat = Object.prototype.hasOwnProperty.call(raw, 'lat') && !BLOCKED_KEYS.has('lat');
  const hasLng = Object.prototype.hasOwnProperty.call(raw, 'lng') && !BLOCKED_KEYS.has('lng');
  const lat = hasLat ? ownValue(raw, 'lat') : undefined;
  const lng = hasLng ? ownValue(raw, 'lng') : undefined;
  let pin = null;
  let badPin = false;
  if (hasLat || hasLng) {
    if (hasLat && hasLng && validCoordPair(lat, lng)) pin = { lat, lng };
    else badPin = true;
  }

  return {
    stop: {
      t,
      account,
      name,
      street,
      city,
      state: state.toUpperCase(),
      zip,
      per,
      products: productsRead.products,
      notes,
      willCall: willCallRaw === true,
      starred: starredRaw === true,
      lat: pin ? pin.lat : null,
      lng: pin ? pin.lng : null,
      hasPin: !!pin,
      badPin
    }
  };
}

export function routeFileAddress(stop) {
  const street = String(stop && stop.street || '').trim();
  const city = String(stop && stop.city || '').trim();
  const state = String(stop && stop.state || '').trim();
  const zip = String(stop && stop.zip || '').trim();
  const tail = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  if (street && tail) return street + ', ' + tail;
  return street || tail;
}

export function productDisplayCode(product) {
  const code = String(product && product.code || '');
  const qty = product && product.qty;
  if (!code) return '';
  if (qty == null || qty === 1) return code;
  return code + ' x' + qty;
}

export function mapRouteFileStopToScan(stop) {
  const codes = (stop.products || []).map(productDisplayCode).filter(Boolean);
  const mapped = {
    stopNumber: stop.t,
    code: stop.t,
    accountNumber: stop.account,
    account: stop.account,
    customerName: stop.name,
    name: stop.name,
    address: routeFileAddress(stop),
    notes: stop.notes,
    per: stop.per,
    billingPeriod: stop.per,
    period: stop.per,
    products: codes.slice(),
    tags: codes.slice(),
    productCodes: (stop.products || []).map((item) => item.code),
    willCall: stop.willCall === true
  };
  if (stop.hasPin) {
    mapped.lat = stop.lat;
    mapped.lng = stop.lng;
  }
  return mapped;
}

function countMerges(scanStops, profile) {
  const before = prepareClientManifestStops(scanStops, profile).length;
  const after = finalizeClientManifestStops(scanStops, profile).length;
  return Math.max(0, before - after);
}

function duplicateAccountWarnings(stops) {
  const counts = new Map();
  for (const stop of stops) {
    const key = accountMatchKey(stop.account);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let warnings = 0;
  for (const n of counts.values()) {
    if (n > 1) warnings += 1;
  }
  return warnings;
}

export function summarizeRouteFile(stops, profile = { clientPreset: 'culligan' }) {
  const list = Array.isArray(stops) ? stops : [];
  const scanStops = list.map(mapRouteFileStopToScan);
  const tNumbers = [];
  const seenT = new Set();
  let withPins = 0;
  let badPinsDropped = 0;
  let perAtLeast2 = 0;
  for (const stop of list) {
    if (stop.hasPin) withPins += 1;
    if (stop.badPin) badPinsDropped += 1;
    if (stop.per >= 2) perAtLeast2 += 1;
    if (stop.t && !seenT.has(stop.t)) {
      seenT.add(stop.t);
      tNumbers.push(stop.t);
    }
  }
  const mergesExpected = countMerges(scanStops, profile);
  const warnings = badPinsDropped + duplicateAccountWarnings(list);
  return {
    stops: list.length,
    withPins,
    badPinsDropped,
    mergesExpected,
    perAtLeast2,
    warnings,
    tNumbers
  };
}

export function validateRouteFileText(text, { byteLength = null, profile = { clientPreset: 'culligan' } } = {}) {
  if (byteLength != null && Number(byteLength) > ROUTE_FILE_MAX_BYTES) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  const raw = stripBom(text);
  if (raw.length > ROUTE_FILE_MAX_BYTES) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return fail(ROUTE_FILE_ERROR_BAD);
  }
  return validateRouteFileObject(parsed, { profile });
}

export function validateRouteFileObject(parsed, { profile = { clientPreset: 'culligan' } } = {}) {
  if (!isPlainObject(parsed)) return fail(ROUTE_FILE_ERROR_BAD);
  const kind = ownValue(parsed, 'kind');
  const version = ownValue(parsed, 'version');
  const date = ownValue(parsed, 'date');
  const stopsRaw = ownValue(parsed, 'stops');
  if (kind !== ROUTE_FILE_KIND) return fail(ROUTE_FILE_ERROR_BAD);
  if (version !== ROUTE_FILE_VERSION) return fail(ROUTE_FILE_ERROR_BAD);
  if (!isRealDate(date)) return fail(ROUTE_FILE_ERROR_BAD);
  if (!Array.isArray(stopsRaw)) return fail(ROUTE_FILE_ERROR_BAD);
  if (stopsRaw.length > ROUTE_FILE_MAX_STOPS) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  if (!stopsRaw.length) return fail(ROUTE_FILE_ERROR_NO_STOPS);

  const stops = [];
  for (const raw of stopsRaw) {
    const read = readStop(raw);
    if (!read) return fail(ROUTE_FILE_ERROR_BAD);
    if (read.tooMany) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
    stops.push(read.stop);
  }

  return {
    ok: true,
    error: '',
    date,
    stops,
    summary: summarizeRouteFile(stops, profile)
  };
}

export function formatRouteFileCliSummary(result) {
  if (!result || !result.ok) {
    const code = result && result.error ? result.error : ROUTE_FILE_ERROR_BAD;
    return 'valid: no\nerror: ' + code + '\n';
  }
  const s = result.summary || emptySummary();
  return [
    'valid: yes',
    'stops: ' + s.stops,
    'withPins: ' + s.withPins,
    'badPinsDropped: ' + s.badPinsDropped,
    'mergesExpected: ' + s.mergesExpected,
    'perAtLeast2: ' + s.perAtLeast2,
    'warnings: ' + s.warnings,
    'tNumbers: ' + (s.tNumbers || []).join(' ')
  ].join('\n') + '\n';
}

export { TOP_KEYS as ROUTE_FILE_TOP_KEYS, STOP_KEYS as ROUTE_FILE_STOP_KEYS, PRODUCT_KEYS as ROUTE_FILE_PRODUCT_KEYS };
