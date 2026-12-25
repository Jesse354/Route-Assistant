// Per-client profile defaults, Culligan preset, and generic stop display helpers.
// Sample / preset data is strictly fictional — zero real customer or employer records.

import { sanitizeText } from './crypto.js';

function makeUid(prefix = 'id') {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

export const PRODUCT_DISPLAY_MODES = ['names', 'codes', 'both'];
export const PAY_FREQUENCIES = ['weekly', 'biweekly', 'semimonthly', 'monthly'];
export const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const CULLIGAN_PRODUCTS = [
  { id: 'it_5g_purified', name: '5-Gallon Purified Water', code: '5G-PUR', countsPieces: true, autoReturnBottle: true, trackReturns: true },
  { id: 'it_5g_di', name: '5-Gallon DI Water', code: '5G-DI', countsPieces: true, autoReturnBottle: true, trackReturns: true },
  { id: 'it_3g_purified', name: '3-Gallon Purified Water', code: '3G-PUR', countsPieces: true, autoReturnBottle: true, trackReturns: true },
  { id: 'it_1g_di', name: '1-Gallon DI Water', code: '1G-DI', countsPieces: true, autoReturnBottle: false, trackReturns: false },
  { id: 'it_50lb_salt', name: '50lb Salt', code: 'SALT-50', countsPieces: true, autoReturnBottle: false, trackReturns: false },
  { id: 'it_40lb_salt', name: '40lb Salt', code: 'SALT-40', countsPieces: true, autoReturnBottle: false, trackReturns: false }
];

export const CULLIGAN_TEST_CLIENT_NAME = 'Culligan (Test Profile)';
export const CULLIGAN_TEST_PRESET_LABEL = 'Load Culligan Test Preset';

export const CULLIGAN_PRESET = {
  clientName: CULLIGAN_TEST_CLIENT_NAME,
  useProductSpecifics: true,
  productDisplayMode: 'names',
  products: CULLIGAN_PRODUCTS.map((p) => ({ ...p })),
  isTestProfile: true,
  pay: {
    frequency: 'biweekly',
    weekStartDay: 0,
    hourlyRate: 16,
    stopRate: null,
    pieceRate: 0.5,
    palletRate: 10,
    flatDayRate: null,
    defaultLunchMinutes: 0
  }
};

export function cloneCulliganProducts() {
  return CULLIGAN_PRODUCTS.map((p) => ({ ...p }));
}

export function defaultPaySettings(overrides = {}) {
  return {
    frequency: PAY_FREQUENCIES.includes(overrides.frequency) ? overrides.frequency : 'weekly',
    weekStartDay: clampWeekday(overrides.weekStartDay, 0),
    hourlyRate: numOrNull(overrides.hourlyRate),
    stopRate: numOrNull(overrides.stopRate),
    pieceRate: numOrNull(overrides.pieceRate),
    palletRate: numOrNull(overrides.palletRate),
    flatDayRate: numOrNull(overrides.flatDayRate),
    defaultLunchMinutes: Math.max(0, Math.floor(Number(overrides.defaultLunchMinutes) || 0))
  };
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clampWeekday(v, fallback = 0) {
  const n = Math.floor(Number(v));
  return n >= 0 && n <= 6 ? n : fallback;
}

export function createProfileSettings(input = {}) {
  const useProductSpecifics = input.useProductSpecifics === true;
  const mode = PRODUCT_DISPLAY_MODES.includes(input.productDisplayMode) ? input.productDisplayMode : 'names';
  const products = Array.isArray(input.products) ? input.products : (useProductSpecifics ? [] : []);
  return {
    clientName: sanitizeText(input.clientName || 'My Route', 80) || 'My Route',
    useProductSpecifics,
    productDisplayMode: mode,
    products: normalizeProducts(products, useProductSpecifics)
  };
}

export function normalizeProducts(list, useProductSpecifics = true) {
  if (!useProductSpecifics) return [];
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const name = sanitizeText(raw.name || '', 80);
    const code = sanitizeText(raw.code || '', 32);
    if (!name && !code) continue;
    const dedupe = (code || name).toLowerCase();
    if (seen.has(dedupe) || (name && seen.has(name.toLowerCase()))) continue;
    if (name) seen.add(name.toLowerCase());
    if (code) seen.add(code.toLowerCase());
    const trackReturns = raw.trackReturns === true || raw.autoReturnBottle === true;
    out.push({
      id: sanitizeText(raw.id || makeUid('it'), 64),
      name: name || code,
      code,
      countsPieces: raw.countsPieces !== false,
      autoReturnBottle: trackReturns,
      trackReturns
    });
  }
  return out;
}

export function productLabel(item, mode = 'names') {
  if (!item) return '';
  const name = String(item.name || '').trim();
  const code = String(item.code || '').trim();
  if (mode === 'codes') return code || name;
  if (mode === 'both' && code && name && code !== name) return code + ' — ' + name;
  return name || code;
}

/** Always keep stop numbers as strings so leading zeros and hyphenated IDs survive. */
export function asStopNumber(value) {
  if (value == null) return '';
  return sanitizeText(String(value), 48);
}

export function stopNumberOf(stop) {
  if (!stop) return '';
  return asStopNumber(stop.stopNumber != null && stop.stopNumber !== '' ? stop.stopNumber : stop.code);
}

export function customerNameOf(stop) {
  if (!stop) return '';
  return sanitizeText(stop.customerName != null && stop.customerName !== '' ? stop.customerName : (stop.name || ''), 160);
}

export function formatStopDisplay(stop) {
  const num = stopNumberOf(stop);
  const name = customerNameOf(stop);
  const address = sanitizeText(stop && stop.address ? stop.address : '', 240);
  if (num && name && address) return num + ': ' + name + ' - ' + address;
  if (num && name) return num + ': ' + name;
  if (num && address) return num + ': ' + address;
  if (name && address) return name + ' - ' + address;
  return name || address || num || 'Unnamed stop';
}

export function returnsEnabled(itemTypes = []) {
  return (itemTypes || []).some((t) => t && (t.trackReturns === true || t.autoReturnBottle === true));
}

export const CULLIGAN_SAMPLE_STOPS = [
  { stopNumber: 'T1', customerName: 'Oak St Bakery', address: '120 Oak St [Springfield, IL 62701]', notes: 'Use side door before 9 AM', tags: ['5-Gallon Purified Water'], willCall: false },
  { stopNumber: 'T2', customerName: 'Pine Dental Clinic', address: '410 Pine Ave, Suite 2 [Springfield, IL 62702]', notes: 'Front desk signs for delivery', tags: ['5-Gallon Purified Water'], willCall: false },
  { stopNumber: 'T3', customerName: 'Maple Street Library', address: '75 Maple St [Springfield, IL 62703]', notes: '', tags: ['50lb Salt'], willCall: false },
  { stopNumber: 'T4', customerName: 'Sample Stop A', address: '28 Birch Ln [Springfield, IL 62704]', notes: 'Leave at garage door if nobody answers', tags: ['5-Gallon DI Water'], willCall: true },
  { stopNumber: 'T5', customerName: 'Cedar Park Cafe', address: '902 Cedar Rd [Springfield, IL 62704]', notes: 'Deliveries through back entrance', tags: ['3-Gallon Purified Water', '40lb Salt'], willCall: false },
  { stopNumber: 'T6', customerName: 'Sample Stop B', address: '144 Birch Ln [Springfield, IL 62704]', notes: '', tags: ['1-Gallon DI Water'], willCall: false },
  { stopNumber: 'T7', customerName: 'Elm Street Gym', address: '330 Elm St [Springfield, IL 62701]', notes: 'Ask for manager', tags: ['5-Gallon Purified Water'], willCall: false }
];

export const GENERIC_SAMPLE_STOPS = [
  { stopNumber: '380-3026', customerName: 'John Smith', address: '120 S Oak St [Boise, ID 83702]', notes: 'Leave at front desk', tags: [], willCall: false },
  { stopNumber: '042-0105', customerName: 'Sample Recipient A', address: '88 Pine Ave [Boise, ID 83703]', notes: 'Ring doorbell', tags: [], willCall: false },
  { stopNumber: '380-3027', customerName: 'Sample Recipient B', address: '14 Maple St [Boise, ID 83704]', notes: '', tags: [], willCall: false },
  { stopNumber: '042-0106', customerName: 'Sample Recipient C', address: '501 Cedar Rd [Boise, ID 83705]', notes: 'Side gate', tags: [], willCall: true },
  { stopNumber: '380-3028', customerName: 'Sample Recipient D', address: '9 Birch Ln [Boise, ID 83706]', notes: '', tags: [], willCall: false },
  { stopNumber: '042-0107', customerName: 'Sample Recipient E', address: '220 Elm St [Boise, ID 83709]', notes: 'Business hours only', tags: [], willCall: false },
  { stopNumber: '380-3029', customerName: 'Sample Recipient F', address: '67 Walnut Dr [Boise, ID 83713]', notes: '', tags: [], willCall: false }
];

export function sampleStopsForProfile(settings = {}) {
  return settings.useProductSpecifics ? CULLIGAN_SAMPLE_STOPS.map((s) => ({ ...s })) : GENERIC_SAMPLE_STOPS.map((s) => ({ ...s }));
}
