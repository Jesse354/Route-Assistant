// Map vision-scan rows onto Route Assistant stops.
// Account numbers stay strings so leading zeros survive. Stop Number never falls back to Account #.

import { normalizeCustomerKey } from './locationPin.js';
import { parseStopNoteDetails } from './stopNotes.js';

export function asAccountNumber(value) {
  if (value == null || value === '') return '';
  return String(value).trim();
}

export function asStopCode(value) {
  if (value == null || value === '') return '';
  return String(value).trim();
}

export function looksLikeRouteCode(value) {
  const s = asStopCode(value);
  if (!s) return false;
  if (/^[A-Za-z]{1,4}\d{1,4}[A-Za-z]?$/.test(s)) return true;
  if (/^\d{2,4}-\d{2,6}$/.test(s)) return true;
  if (/^\d{1,3}$/.test(s)) return true;
  return false;
}

export function looksLikeAccountNumber(value) {
  const s = asAccountNumber(value);
  if (!s || /[A-Za-z-]/.test(s)) return false;
  if (/^0\d{5,15}$/.test(s)) return true;
  if (/^\d{6,16}$/.test(s)) return true;
  return false;
}

export function accountDigits(value) {
  return asAccountNumber(value).replace(/\D/g, '');
}

export function normalizeScannedStop(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let stopNumber = asStopCode(src.stopNumber != null && src.stopNumber !== '' ? src.stopNumber : src.code);
  let accountNumber = asAccountNumber(src.accountNumber || src.account || '');
  const notes = String(src.notes || '');
  if (!accountNumber) {
    const fromNotes = parseStopNoteDetails({ notes, accountNumber: '' }).accountNumber;
    if (fromNotes) accountNumber = asAccountNumber(fromNotes);
  }

  // Old scans (and manifests with no T-code) stuffed the account into Stop Number.
  // Never keep that fallback: move account-like values into Account # and leave Stop Number blank.
  if (stopNumber && looksLikeAccountNumber(stopNumber) && !looksLikeRouteCode(stopNumber)) {
    if (!accountNumber) accountNumber = stopNumber;
    if (!accountNumber || accountNumber === stopNumber || accountDigits(accountNumber) === accountDigits(stopNumber)) {
      stopNumber = '';
    }
  }
  if (stopNumber && accountNumber && stopNumber === accountNumber && !looksLikeRouteCode(stopNumber)) {
    stopNumber = '';
  }

  const confidenceRaw = String(src.accountConfidence || src.confidence || '').toLowerCase();
  const accountConfidence = (src.lowConfidence === true || confidenceRaw === 'low') ? 'low' : 'high';

  return {
    ...src,
    stopNumber,
    code: stopNumber,
    accountNumber,
    customerName: String(src.customerName || src.name || ''),
    name: String(src.customerName || src.name || ''),
    address: String(src.address || ''),
    notes,
    accountConfidence
  };
}

export function dedupeManifestStops(stops) {
  const list = Array.isArray(stops) ? stops : [];
  const out = [];
  const byAccount = new Map();
  const byPlace = new Map();

  const mergeInto = (target, incoming) => {
    if (!target.stopNumber && incoming.stopNumber) {
      target.stopNumber = incoming.stopNumber;
      target.code = incoming.stopNumber;
    }
    if (!target.accountNumber && incoming.accountNumber) target.accountNumber = incoming.accountNumber;
    if (!target.customerName && incoming.customerName) {
      target.customerName = incoming.customerName;
      target.name = incoming.customerName;
    }
    if (!target.address && incoming.address) target.address = incoming.address;
    if (!target.notes && incoming.notes) target.notes = incoming.notes;
    if (incoming.accountConfidence === 'low') target.accountConfidence = 'low';
  };

  for (const raw of list) {
    const stop = normalizeScannedStop(raw);
    const acct = asAccountNumber(stop.accountNumber);
    if (acct) {
      if (byAccount.has(acct)) {
        mergeInto(out[byAccount.get(acct)], stop);
        continue;
      }
      byAccount.set(acct, out.length);
      out.push(stop);
      continue;
    }
    const place = normalizeCustomerKey(stop.customerName || stop.name) + '|' + normalizeCustomerKey(stop.address);
    if (place !== '|' && byPlace.has(place)) {
      mergeInto(out[byPlace.get(place)], stop);
      continue;
    }
    if (place !== '|') byPlace.set(place, out.length);
    out.push(stop);
  }
  return out;
}

export function modalAccountDigitCount(stops) {
  const counts = new Map();
  for (const stop of Array.isArray(stops) ? stops : []) {
    const digits = accountDigits(stop && stop.accountNumber);
    if (!digits) continue;
    counts.set(digits.length, (counts.get(digits.length) || 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [len, n] of counts.entries()) {
    if (n > bestCount || (n === bestCount && len > best)) {
      best = len;
      bestCount = n;
    }
  }
  return best;
}

export function findSavedAccountForCustomer(stop, savedStops) {
  const name = normalizeCustomerKey(stop && (stop.customerName || stop.name));
  const address = normalizeCustomerKey(stop && stop.address);
  if (!name && !address) return '';
  for (const prev of Array.isArray(savedStops) ? savedStops : []) {
    const saved = asAccountNumber(prev && (prev.accountNumber || prev.account));
    if (!saved) continue;
    const prevName = normalizeCustomerKey(prev.customerName || prev.name);
    const prevAddr = normalizeCustomerKey(prev.address);
    if ((name && prevName && name === prevName) || (address && prevAddr && address === prevAddr)) {
      return saved;
    }
  }
  return '';
}

export function flagScanReviewRows(stops, savedStops = []) {
  const rows = dedupeManifestStops(stops);
  const modal = modalAccountDigitCount(rows);
  return rows.map((stop, index) => {
    const flags = [];
    const savedAccount = findSavedAccountForCustomer(stop, savedStops);
    const scanned = asAccountNumber(stop.accountNumber);
    if (savedAccount && scanned && savedAccount !== scanned) {
      flags.push({ type: 'mismatch', savedAccount, scannedAccount: scanned });
    }
    if (stop.accountConfidence === 'low') flags.push({ type: 'low-confidence' });
    const digits = accountDigits(scanned);
    if (modal && digits && digits.length !== modal) flags.push({ type: 'digit-count', expected: modal, actual: digits.length });
    return { ...stop, reviewIndex: index, savedAccount, flags };
  });
}

export function collectSavedCustomerStops(state, { excludeDate = '' } = {}) {
  const days = state && state.days && typeof state.days === 'object' ? state.days : {};
  const out = [];
  for (const [date, day] of Object.entries(days)) {
    if (excludeDate && date === excludeDate) continue;
    const stops = day && Array.isArray(day.stops) ? day.stops : [];
    for (const stop of stops) out.push(stop);
  }
  return out;
}
