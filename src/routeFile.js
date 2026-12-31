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

function fail(code, detail = null) {
  const out = { ok: false, error: code, date: '', stops: [], summary: emptySummary() };
  if (detail) out.detail = detail;
  return out;
}

function detailOf({ stopIndex = null, t = '', field = '', reason = '' } = {}) {
  const detail = { field, reason };
  if (stopIndex != null) detail.stopIndex = stopIndex;
  if (typeof t === 'string' && T_RE.test(t)) detail.t = t;
  return detail;
}

function emptySummary() {
  return {
    stops: 0,
    withPins: 0,
    badPinsDropped: 0,
    mergesExpected: 0,
    importable: 0,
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

function readProducts(raw, stopIndex, t) {
  if (!Array.isArray(raw)) return { detail: detailOf({ stopIndex, t, field: 'products', reason: 'must be an array' }) };
  if (raw.length > ROUTE_FILE_MAX_PRODUCTS) return { tooMany: true };
  const products = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return { detail: detailOf({ stopIndex, t, field: 'products', reason: 'must be an object' }) };
    }
    const code = ownValue(item, 'code');
    const qty = ownValue(item, 'qty');
    if (typeof code !== 'string') {
      return { detail: detailOf({ stopIndex, t, field: 'code', reason: 'must be a string' }) };
    }
    if (!PRODUCT_RE.test(code)) {
      return { detail: detailOf({ stopIndex, t, field: 'code', reason: 'not 5 digits' }) };
    }
    const hasQty = Object.prototype.hasOwnProperty.call(item, 'qty') && !BLOCKED_KEYS.has('qty');
    if (!hasQty || qty == null) {
      products.push({ code });
      continue;
    }
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 0 || qty > 999) {
      return { detail: detailOf({ stopIndex, t, field: 'qty', reason: 'must be an integer from 0 to 999' }) };
    }
    products.push({ code, qty });
  }
  return { products };
}

function readRequiredString(raw, key, max, stopIndex, t, reason) {
  const value = ownValue(raw, key);
  if (typeof value !== 'string') return { detail: detailOf({ stopIndex, t, field: key, reason: 'must be a string' }) };
  if (value.length > max) return { detail: detailOf({ stopIndex, t, field: key, reason: 'too long' }) };
  if (reason && !reason(value)) return { detail: detailOf({ stopIndex, t, field: key, reason: reason.label }) };
  return { value };
}

function readStop(raw, stopIndex) {
  if (!isPlainObject(raw)) {
    return { detail: detailOf({ stopIndex, field: 'stop', reason: 'must be an object' }) };
  }
  const tRaw = ownValue(raw, 't');
  const tSafe = typeof tRaw === 'string' && T_RE.test(tRaw) ? tRaw : '';
  if (typeof tRaw !== 'string') {
    return { detail: detailOf({ stopIndex, field: 't', reason: 'must be a string' }) };
  }
  if (tRaw.length > ROUTE_FILE_T_MAX) {
    return { detail: detailOf({ stopIndex, t: tSafe, field: 't', reason: 'too long' }) };
  }
  if (!T_RE.test(tRaw)) {
    return { detail: detailOf({ stopIndex, field: 't', reason: 'must match T and up to 3 digits' }) };
  }

  const account = ownValue(raw, 'account');
  if (typeof account !== 'string') {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'account', reason: 'must be a string' }) };
  }
  if (account.length > ROUTE_FILE_ACCOUNT_MAX) {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'account', reason: 'too long' }) };
  }
  if (!ACCOUNT_RE.test(account)) {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'account', reason: 'must be a string of digits' }) };
  }

  const nameRead = readRequiredString(raw, 'name', ROUTE_FILE_NAME_MAX, stopIndex, tRaw);
  if (nameRead.detail) return nameRead;
  const streetRead = readRequiredString(raw, 'street', ROUTE_FILE_STREET_MAX, stopIndex, tRaw);
  if (streetRead.detail) return streetRead;
  const cityRead = readRequiredString(raw, 'city', ROUTE_FILE_CITY_MAX, stopIndex, tRaw);
  if (cityRead.detail) return cityRead;

  const state = ownValue(raw, 'state');
  if (typeof state !== 'string') {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'state', reason: 'must be a string' }) };
  }
  if (state.length > ROUTE_FILE_STATE_MAX || !STATE_RE.test(state)) {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'state', reason: 'must be 2 letters' }) };
  }

  const zip = ownValue(raw, 'zip');
  if (typeof zip !== 'string') {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'zip', reason: 'must be a string' }) };
  }
  if (zip.length > ROUTE_FILE_ZIP_MAX) {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'zip', reason: 'too long' }) };
  }
  if (!ZIP_RE.test(zip)) {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'zip', reason: 'must be 5 or 9 digits' }) };
  }

  const per = ownValue(raw, 'per');
  if (typeof per !== 'number' || !Number.isInteger(per) || per < 0 || per > 99) {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'per', reason: 'must be an integer from 0 to 99' }) };
  }

  let notes = '';
  if (Object.prototype.hasOwnProperty.call(raw, 'notes')) {
    const notesRaw = ownValue(raw, 'notes');
    if (typeof notesRaw !== 'string') {
      return { detail: detailOf({ stopIndex, t: tRaw, field: 'notes', reason: 'must be a string' }) };
    }
    if (notesRaw.length > ROUTE_FILE_NOTES_MAX) {
      return { detail: detailOf({ stopIndex, t: tRaw, field: 'notes', reason: 'too long' }) };
    }
    notes = notesRaw;
  }

  let products = [];
  if (Object.prototype.hasOwnProperty.call(raw, 'products')) {
    const productsRead = readProducts(ownValue(raw, 'products'), stopIndex, tRaw);
    if (productsRead.tooMany) return { tooMany: true };
    if (productsRead.detail) return productsRead;
    products = productsRead.products;
  }

  const willCallRaw = ownValue(raw, 'willCall');
  const starredRaw = ownValue(raw, 'starred');
  if (willCallRaw !== undefined && typeof willCallRaw !== 'boolean') {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'willCall', reason: 'must be a boolean' }) };
  }
  if (starredRaw !== undefined && typeof starredRaw !== 'boolean') {
    return { detail: detailOf({ stopIndex, t: tRaw, field: 'starred', reason: 'must be a boolean' }) };
  }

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
      t: tRaw,
      account,
      name: nameRead.value,
      street: streetRead.value,
      city: cityRead.value,
      state: state.toUpperCase(),
      zip,
      per,
      products,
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
  if (qty == null) return code;
  return code + ' x' + qty;
}

export function mapRouteFileStopToScan(stop) {
  const codes = (stop.products || []).map(productDisplayCode).filter(Boolean);
  const mapped = {
    stopNumber: stop.t,
    code: stop.t,
    accountNumber: stop.account,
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
  const importable = finalizeClientManifestStops(scanStops, profile).length;
  const warnings = badPinsDropped + duplicateAccountWarnings(list);
  return {
    stops: list.length,
    importable,
    withPins,
    badPinsDropped,
    mergesExpected,
    perAtLeast2,
    warnings,
    tNumbers
  };
}

export function utf8ByteLength(text) {
  const raw = String(text == null ? '' : text);
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(raw).length;
  return unescape(encodeURIComponent(raw)).length;
}

function stripZeroWidth(text) {
  return String(text == null ? '' : text).replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');
}

function stripMarkdownFence(text) {
  const raw = String(text == null ? '' : text).trim();
  const fenced = raw.match(/^```(?:json)?[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/i);
  if (!fenced) return raw;
  return String(fenced[1] || '').trim();
}

function extractJsonObjectText(text) {
  const raw = String(text == null ? '' : text);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return raw;
  return raw.slice(start, end + 1);
}

export function normalizePastedRouteText(text) {
  let raw = String(text == null ? '' : text);
  raw = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
  raw = stripZeroWidth(raw);
  raw = raw.replace(/\u00A0/g, ' ');
  raw = raw.trim();
  raw = stripMarkdownFence(raw);
  raw = raw.trim();
  return extractJsonObjectText(raw);
}

function convertCurlyDoubleQuotes(text) {
  return String(text == null ? '' : text).replace(/[\u201C\u201D]/g, '"');
}

function parseJsonQuiet(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (_) {
    return { ok: false, value: null };
  }
}

export function validateRouteFileText(text, { byteLength = null, profile = { clientPreset: 'culligan' } } = {}) {
  if (byteLength != null && Number(byteLength) > ROUTE_FILE_MAX_BYTES) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  const raw = stripBom(text);
  if (raw.length > ROUTE_FILE_MAX_BYTES) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  const parsed = parseJsonQuiet(raw);
  if (!parsed.ok) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'file', reason: 'must be valid JSON' }));
  }
  return validateRouteFileObject(parsed.value, { profile });
}

export function validatePastedRouteText(text, { profile = { clientPreset: 'culligan' } } = {}) {
  const trimmed = String(text == null ? '' : text).trim();
  if (utf8ByteLength(trimmed) > ROUTE_FILE_MAX_BYTES) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  if (!trimmed) return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'file', reason: 'must be valid JSON' }));
  const normalized = normalizePastedRouteText(trimmed);
  let parsed = parseJsonQuiet(normalized);
  if (!parsed.ok) {
    const converted = convertCurlyDoubleQuotes(normalized);
    if (converted !== normalized) parsed = parseJsonQuiet(converted);
  }
  if (!parsed.ok) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'file', reason: 'must be valid JSON' }));
  }
  return validateRouteFileObject(parsed.value, { profile });
}

export function validateRouteFileObject(parsed, { profile = { clientPreset: 'culligan' } } = {}) {
  if (!isPlainObject(parsed)) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'file', reason: 'must be an object' }));
  }
  const kind = ownValue(parsed, 'kind');
  const version = ownValue(parsed, 'version');
  const date = ownValue(parsed, 'date');
  const stopsRaw = ownValue(parsed, 'stops');
  if (kind !== ROUTE_FILE_KIND) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'kind', reason: 'must be route-assistant-route' }));
  }
  if (version !== ROUTE_FILE_VERSION) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'version', reason: 'must be 1' }));
  }
  if (!isRealDate(date)) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'date', reason: 'must be a real YYYY-MM-DD date' }));
  }
  if (!Array.isArray(stopsRaw)) {
    return fail(ROUTE_FILE_ERROR_BAD, detailOf({ field: 'stops', reason: 'must be an array' }));
  }
  if (stopsRaw.length > ROUTE_FILE_MAX_STOPS) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
  if (!stopsRaw.length) return fail(ROUTE_FILE_ERROR_NO_STOPS);

  const stops = [];
  for (let i = 0; i < stopsRaw.length; i++) {
    const read = readStop(stopsRaw[i], i);
    if (read.tooMany) return fail(ROUTE_FILE_ERROR_TOO_LARGE);
    if (read.detail) return fail(ROUTE_FILE_ERROR_BAD, read.detail);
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
    const lines = ['valid: no', 'error: ' + code];
    const detail = result && result.detail && typeof result.detail === 'object' ? result.detail : null;
    if (detail) {
      if (detail.stopIndex != null && Number.isInteger(detail.stopIndex)) {
        let stopLine = 'stop: ' + (detail.stopIndex + 1);
        if (typeof detail.t === 'string' && T_RE.test(detail.t)) stopLine += ' (' + detail.t + ')';
        lines.push(stopLine);
      }
      if (detail.field) lines.push('field: ' + detail.field);
      if (detail.reason) lines.push('reason: ' + detail.reason);
    }
    return lines.join('\n') + '\n';
  }
  const s = result.summary || emptySummary();
  return [
    'valid: yes',
    'stops: ' + s.stops,
    'importable: ' + s.importable,
    'badPinsDropped: ' + s.badPinsDropped,
    'mergesExpected: ' + s.mergesExpected,
    'perAtLeast2: ' + s.perAtLeast2,
    'warnings: ' + s.warnings,
    'tNumbers: ' + (s.tNumbers || []).join(' ')
  ].join('\n') + '\n';
}

export { TOP_KEYS as ROUTE_FILE_TOP_KEYS, STOP_KEYS as ROUTE_FILE_STOP_KEYS, PRODUCT_KEYS as ROUTE_FILE_PRODUCT_KEYS };
