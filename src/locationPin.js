// Custom GPS pins for stops and the depot. Parsing stays on-device; routing math is unchanged.

import { sanitizeText } from './crypto.js';

const COORD_PAIR = /(-?\d{1,3}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)/;

export function isValidLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function normalizePin(lat, lng) {
  const nextLat = typeof lat === 'number' ? lat : Number(lat);
  const nextLng = typeof lng === 'number' ? lng : Number(lng);
  if (!isValidLatLng(nextLat, nextLng)) return null;
  return { lat: nextLat, lng: nextLng };
}

export function pinFromObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.locationPin && typeof obj.locationPin === 'object') {
    const nested = normalizePin(obj.locationPin.lat, obj.locationPin.lng);
    if (nested) return nested;
  }
  if (obj.pinLat != null || obj.pinLng != null) {
    const pinned = normalizePin(obj.pinLat, obj.pinLng);
    if (pinned) return pinned;
  }
  if (obj.pinSet === true || obj.hasCustomPin === true) {
    return normalizePin(obj.lat, obj.lng);
  }
  return null;
}

export function hasCustomPin(obj) {
  return !!pinFromObject(obj);
}

function decodeMaybe(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch (_) {
    return raw;
  }
}

function pairFromText(text) {
  const match = String(text || '').match(COORD_PAIR);
  if (!match) return null;
  return normalizePin(match[1], match[2]);
}

function firstQueryPin(params, keys) {
  for (const key of keys) {
    if (!params.has(key)) continue;
    const pin = pairFromText(decodeMaybe(params.get(key)));
    if (pin) return pin;
  }
  return null;
}

/** Parse pasted "lat, lng" text or a Google Maps / Apple Maps / geo URL. */
export function parseLocationPinInput(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return null;

  const direct = pairFromText(raw);
  if (direct && !/^https?:/i.test(raw) && !/^geo:/i.test(raw)) return direct;

  const bang = raw.match(/!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  if (bang) {
    const pin = normalizePin(bang[1], bang[2]);
    if (pin) return pin;
  }

  const at = raw.match(/@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/);
  if (at) {
    const pin = normalizePin(at[1], at[2]);
    if (pin) return pin;
  }

  try {
    const url = new URL(raw, 'https://maps.local');
    const fromQuery = firstQueryPin(url.searchParams, [
      'q', 'query', 'll', 'sll', 'daddr', 'destination', 'center', 'cbll', 'dll'
    ]);
    if (fromQuery) return fromQuery;
    const pathPin = pairFromText(decodeMaybe(url.pathname.replace(/\//g, ' ')));
    if (pathPin) return pathPin;
  } catch (_) {}

  if (/^geo:/i.test(raw)) {
    const geo = pairFromText(raw.slice(4));
    if (geo) return geo;
  }

  return direct;
}

export function normalizeCustomerKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function locationPinLookupKeys(stop = {}) {
  const keys = [];
  const account = sanitizeText(String(stop.stopNumber || stop.code || ''), 48).trim();
  if (account) keys.push('acct:' + account.toLowerCase());
  const name = normalizeCustomerKey(stop.customerName || stop.name);
  const address = normalizeCustomerKey(stop.address);
  if (name && address) keys.push('nameaddr:' + name + '|' + address);
  if (name) keys.push('name:' + name);
  if (address) keys.push('addr:' + address);
  return keys;
}

export function lookupLocationPin(pins, stop) {
  if (!pins || typeof pins !== 'object') return null;
  for (const key of locationPinLookupKeys(stop)) {
    const hit = pins[key];
    const pin = hit && typeof hit === 'object' ? normalizePin(hit.lat, hit.lng) : null;
    if (pin) return pin;
  }
  if (stop && stop.pinSource === 'route-file') return null;
  return pinFromObject(stop);
}

export function writeLocationPinKeys(pins, stop, pin) {
  const next = pins && typeof pins === 'object' && !Array.isArray(pins) ? { ...pins } : {};
  const keys = locationPinLookupKeys(stop);
  if (!keys.length) return next;
  if (!pin) {
    for (const key of keys) delete next[key];
    return next;
  }
  const record = { lat: pin.lat, lng: pin.lng, updatedAt: new Date().toISOString() };
  for (const key of keys) next[key] = { ...record };
  return next;
}

export function applyPinToTarget(target, pin) {
  if (!target || typeof target !== 'object') return target;
  if (!pin) {
    target.pinSet = false;
    target.hasCustomPin = false;
    if (target.locationPin) delete target.locationPin;
    delete target.pinLat;
    delete target.pinLng;
    return target;
  }
  target.lat = pin.lat;
  target.lng = pin.lng;
  target.pinLat = pin.lat;
  target.pinLng = pin.lng;
  target.pinSet = true;
  target.hasCustomPin = true;
  target.locationPin = { lat: pin.lat, lng: pin.lng };
  return target;
}

export function applySavedPinToStop(stop, pins) {
  if (!stop || typeof stop !== 'object') return stop;
  const saved = lookupLocationPin(pins, stop);
  if (saved) {
    applyPinToTarget(stop, saved);
    if (stop.pinSource === 'route-file') delete stop.pinSource;
    return stop;
  }
  const existing = pinFromObject(stop);
  if (existing) applyPinToTarget(stop, existing);
  return stop;
}

export function coordsForNavigation(stop) {
  const pin = pinFromObject(stop);
  if (pin) return pin;
  return normalizePin(stop && stop.lat, stop && stop.lng);
}

export function formatPinLabel(pin) {
  const normalized = pin && typeof pin === 'object' ? normalizePin(pin.lat, pin.lng) : null;
  if (!normalized) return '';
  return normalized.lat.toFixed(6) + ', ' + normalized.lng.toFixed(6);
}
