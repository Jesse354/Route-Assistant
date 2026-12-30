// Map vision-scan rows onto Route Assistant stops.
// Account numbers stay strings so leading zeros survive. Stop Number never falls back to Account #.

import { normalizeCustomerKey } from './locationPin.js';
import { parsePeriodValue, parseStopNoteDetails } from './stopNotes.js';
import {
  accountMatchKey,
  canMergeAccountGroup,
  culliganRepeatDedupeStops,
  isCulliganMergeEligible,
  mergeCulliganSameAccountStops
} from './accountMerge.js';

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
  const printedCodes = []
    .concat(Array.isArray(src.productCodes) ? src.productCodes : [])
    .map((code) => String(code == null ? '' : code).trim())
    .filter(Boolean);
  const keptCodes = [];
  for (const code of printedCodes) {
    const bare = String(code).trim().replace(/\s+x\s*\d+$/i, '');
    const five = /^\d{5}$/.test(bare);
    if (accountNumber && (code === accountNumber || bare === accountNumber)) {
      if (five) accountNumber = '';
      else continue;
    }
    if (stopNumber && (code === stopNumber || bare === stopNumber)) {
      if (five) stopNumber = '';
      else continue;
    }
    keptCodes.push(code);
  }
  printedCodes.length = 0;
  printedCodes.push(...keptCodes);
  if (!accountNumber) {
    const fromNotes = parseStopNoteDetails({ notes, accountNumber: '' }).accountNumber;
    if (fromNotes && !printedCodes.includes(asAccountNumber(fromNotes))) accountNumber = asAccountNumber(fromNotes);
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
  const billingPeriod = parseManifestPeriod(src, notes);

  return {
    ...src,
    stopNumber,
    code: stopNumber,
    accountNumber,
    customerName: String(src.customerName || src.name || ''),
    name: String(src.customerName || src.name || ''),
    address: String(src.address || ''),
    notes,
    accountConfidence,
    billingPeriod,
    period: billingPeriod,
    ...(printedCodes.length ? { productCodes: printedCodes } : {})
  };
}

function rawManifestText(src = {}, notes = '') {
  return [
    notes,
    src.notes,
    src.raw,
    src.rawText,
    src.rawRow,
    src.line,
    src.text,
    src.rowText
  ].map((part) => String(part == null ? '' : part)).filter(Boolean).join(' ');
}

function usableWorkerPeriod(value) {
  if (value == null || value === '') return null;
  let n = null;
  if (typeof value === 'number') n = value;
  else {
    const text = String(value).trim();
    if (!text || text === '--') return null;
    if (/^\d{1,2}$/.test(text)) n = Number(text);
    else return null;
  }
  if (!Number.isFinite(n)) return null;
  const whole = Math.floor(n);
  // 0, blank, and out-of-range Worker values fall through to notes / raw text.
  if (whole < 1 || whole > 99) return null;
  return whole;
}

export function parseManifestPeriod(src = {}, notes = '') {
  const direct = src.per != null && src.per !== ''
    ? src.per
    : (src.billingPeriod != null && src.billingPeriod !== ''
      ? src.billingPeriod
      : src.period);
  const fromField = usableWorkerPeriod(direct);
  if (fromField != null && fromField >= 2) return fromField;
  if (fromField === 1) return 1;
  const fromNotes = parseStopNoteDetails({ notes: notes || src.notes || '' }).period;
  if (fromNotes != null) return fromNotes;
  const fromRaw = parseStopNoteDetails({ notes: rawManifestText(src, notes) }).period;
  return fromRaw != null ? fromRaw : null;
}

export function isCulliganManifestProfile(profile = {}) {
  if (!profile || typeof profile !== 'object') return false;
  // Dedicated stored preset only. isTestProfile is a general testing flag, and
  // clientName is editable, so neither one gates Culligan T-number or Per rules.
  return String(profile.clientPreset || '').trim().toLowerCase() === 'culligan';
}

export function parseCulliganTStop(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return { exclude: false, stopNumber: '' };
  if (/^T[\s-]*$/i.test(raw)) return { exclude: true, stopNumber: '' };
  const match = raw.match(/^T[\s-]*([0-9O]+)$/i);
  if (!match) return { exclude: false, stopNumber: raw };
  const digits = match[1].replace(/O/gi, '0');
  if (/^0+$/.test(digits)) return { exclude: true, stopNumber: '' };
  return { exclude: false, stopNumber: 'T' + digits };
}

export function applyCulliganStopRules(stops, profile = {}) {
  const list = Array.isArray(stops) ? stops : [];
  if (!isCulliganManifestProfile(profile)) return list.slice();
  const kept = [];
  for (const raw of list) {
    const stop = raw && typeof raw === 'object' ? { ...raw } : raw;
    if (!stop || typeof stop !== 'object') continue;
    const parsed = parseCulliganTStop(stop.stopNumber || stop.code);
    if (parsed.exclude) continue;
    if (parsed.stopNumber) {
      stop.stopNumber = parsed.stopNumber;
      stop.code = parsed.stopNumber;
    } else if (stop.stopNumber && looksLikeAccountNumber(stop.stopNumber) && !looksLikeRouteCode(stop.stopNumber)) {
      if (!stop.accountNumber) stop.accountNumber = asAccountNumber(stop.stopNumber);
      stop.stopNumber = '';
      stop.code = '';
    }
    kept.push(stop);
  }
  return kept;
}

export function prepareClientManifestStops(stops, profile = {}) {
  const mapped = (Array.isArray(stops) ? stops : []).map((stop) => normalizeScannedStop(stop));
  return applyCulliganStopRules(mapped, profile);
}

export function finalizeClientManifestStops(stops, profile = {}) {
  return mergeCulliganSameAccountStops(prepareClientManifestStops(stops, profile), profile);
}

function normalizedName(stop) {
  return normalizeCustomerKey(stop && (stop.customerName || stop.name));
}

function normalizedAddress(stop) {
  return normalizeCustomerKey(stop && stop.address);
}

export function sameScanCustomerSite(a, b) {
  const nameA = normalizedName(a);
  const nameB = normalizedName(b);
  const addrA = normalizedAddress(a);
  const addrB = normalizedAddress(b);
  if (nameA && nameB && nameA === nameB) return true;
  if (addrA && addrB && addrA === addrB) return true;
  return false;
}

export function dedupeManifestStops(stops, profile = {}) {
  const list = Array.isArray(stops) ? stops : [];
  if (isCulliganManifestProfile(profile)) {
    // Eligible rows skip the old same-site collapse. Only a repeated T number
    // and Account # is treated as the same stop from overlapping photos.
    const normalized = list.map((stop) => normalizeScannedStop(stop));
    const eligible = [];
    const other = [];
    for (const stop of normalized) {
      if (isCulliganMergeEligible(stop)) eligible.push(stop);
      else other.push(stop);
    }
    const keptEligible = culliganRepeatDedupeStops(eligible);
    const keptOther = dedupeManifestStops(other);
    const out = [];
    const eligibleLeft = keptEligible.slice();
    const otherLeft = keptOther.slice();
    for (const stop of normalized) {
      if (isCulliganMergeEligible(stop)) {
        const next = eligibleLeft.shift();
        if (next) out.push(next);
      } else {
        const next = otherLeft.shift();
        if (next) out.push(next);
      }
    }
    return out;
  }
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
    const incomingPeriod = incoming.billingPeriod;
    const targetPeriod = target.billingPeriod;
    if (incomingPeriod != null && (targetPeriod == null || incomingPeriod > targetPeriod)) {
      target.billingPeriod = incomingPeriod;
      target.period = incomingPeriod;
    }
  };

  for (const raw of list) {
    const stop = normalizeScannedStop(raw);
    const acct = asAccountNumber(stop.accountNumber);
    if (acct) {
      const indices = byAccount.get(acct) || [];
      const matchIdx = indices.find((index) => sameScanCustomerSite(out[index], stop));
      if (matchIdx != null) {
        mergeInto(out[matchIdx], stop);
        continue;
      }
      indices.push(out.length);
      byAccount.set(acct, indices);
      out.push(stop);
      continue;
    }
    const place = normalizedName(stop) + '|' + normalizedAddress(stop);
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
  const name = normalizedName(stop);
  const address = normalizedAddress(stop);
  if (!name || !address) return '';
  for (const prev of Array.isArray(savedStops) ? savedStops : []) {
    const saved = asAccountNumber(prev && (prev.accountNumber || prev.account));
    if (!saved) continue;
    const prevName = normalizedName(prev);
    const prevAddress = normalizedAddress(prev);
    if (!prevName || prevName !== name) continue;
    if (!prevAddress || prevAddress !== address) continue;
    return saved;
  }
  return '';
}

function reviewGroupWillMerge(group, profile) {
  const culligan = String(profile && profile.clientPreset || '').trim().toLowerCase() === 'culligan';
  if (!culligan || group.length < 2 || group.length > 16) return false;
  if (!group.every((stop) => isCulliganMergeEligible(stop))) return false;
  return canMergeAccountGroup(group);
}

export function flagScanReviewRows(stops, savedStops = [], profile = {}, { dedupe = true } = {}) {
  const rows = dedupe ? dedupeManifestStops(stops, profile) : (Array.isArray(stops) ? stops : []);
  const modal = modalAccountDigitCount(rows);
  const culligan = String(profile && profile.clientPreset || '').trim().toLowerCase() === 'culligan';
  const accountGroups = new Map();
  const accountCounts = new Map();
  for (const stop of rows) {
    const scanned = asAccountNumber(stop.accountNumber);
    if (!scanned) continue;
    accountCounts.set(scanned, (accountCounts.get(scanned) || 0) + 1);
    const acct = culligan ? accountMatchKey(scanned) : scanned;
    if (!acct) continue;
    if (!accountGroups.has(acct)) accountGroups.set(acct, []);
    accountGroups.get(acct).push(stop);
  }
  return rows.map((stop, index) => {
    const flags = [];
    const savedAccount = findSavedAccountForCustomer(stop, savedStops);
    const scanned = asAccountNumber(stop.accountNumber);
    if (savedAccount && scanned && savedAccount !== scanned) {
      flags.push({ type: 'mismatch', savedAccount, scannedAccount: scanned });
    }
    const groupKey = culligan ? accountMatchKey(scanned) : scanned;
    const group = accountGroups.get(groupKey) || [];
    const duplicate = culligan
      ? group.length > 1 && !reviewGroupWillMerge(group, profile)
      : !!(scanned && (accountCounts.get(scanned) || 0) > 1);
    if (scanned && duplicate) {
      flags.push({ type: 'duplicate-account', accountNumber: scanned });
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
