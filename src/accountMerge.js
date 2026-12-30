// Culligan same-account stop merge. Other profiles keep today's duplicate-account behavior.
// Parse each source stop's notes before combining so Per, Account #, products, and time windows stay intact.

import { sanitizeText } from './crypto.js';
import { normalizeCustomerKey } from './locationPin.js';
import { parseStopNoteDetails, parsePeriodValue } from './stopNotes.js';

export const SOURCE_NOTES_MAX = 500;
export const MAX_MERGED_STOPS = 16;
// Each source note is already capped at 500. Sixteen same-account T stops is a
// generous route bound (a day is well under 80 stops) and keeps stored size finite
// without dropping product codes, windows, or leftover notes the way a 500-char cap would.
export const MERGED_NOTES_MAX = MAX_MERGED_STOPS * SOURCE_NOTES_MAX;
export const MERGED_TAGS_MAX = 48;

function isCulliganProfile(profile = {}) {
  if (!profile || typeof profile !== 'object') return false;
  return String(profile.clientPreset || '').trim().toLowerCase() === 'culligan';
}

function asAccount(value) {
  if (value == null || value === '') return '';
  return String(value).trim();
}

export function accountMatchKey(value) {
  const trimmed = asAccount(value);
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed)) return trimmed.replace(/^0+/, '') || '0';
  return trimmed;
}

const ADDRESS_SUFFIX = {
  st: 'street', street: 'street', ave: 'avenue', avenue: 'avenue', av: 'avenue',
  rd: 'road', road: 'road', dr: 'drive', drive: 'drive', ln: 'lane', lane: 'lane',
  blvd: 'boulevard', boulevard: 'boulevard', ct: 'court', court: 'court',
  pl: 'place', place: 'place', cir: 'circle', circle: 'circle', hwy: 'highway',
  highway: 'highway', pkwy: 'parkway', parkway: 'parkway', ter: 'terrace', terrace: 'terrace',
  way: 'way'
};

export function normalizeMergeAddress(value) {
  const key = normalizeCustomerKey(value);
  if (!key) return '';
  return key.split(' ').map((part) => ADDRESS_SUFFIX[part] || part).join(' ');
}

export function looksLikePrintedProductCode(value) {
  return /^\d{5}$/.test(String(value == null ? '' : value).trim());
}

function parseTStop(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return { exclude: false, stopNumber: '' };
  if (/^T[\s-]*$/i.test(raw)) return { exclude: true, stopNumber: '' };
  const match = raw.match(/^T[\s-]*([0-9O]+)$/i);
  if (!match) return { exclude: false, stopNumber: raw };
  const digits = match[1].replace(/O/gi, '0');
  if (/^0+$/.test(digits)) return { exclude: true, stopNumber: '' };
  return { exclude: false, stopNumber: 'T' + digits };
}

export function notesCapForStop(stop) {
  return hasMergedNoteGroups(stop) ? MERGED_NOTES_MAX : SOURCE_NOTES_MAX;
}

export function hasMergedNoteGroups(stop) {
  return !!(stop && Array.isArray(stop.mergedNoteGroups) && stop.mergedNoteGroups.length > 1);
}

export function culliganPositiveT(value) {
  const parsed = parseTStop(value);
  if (parsed.exclude || !parsed.stopNumber) return null;
  const match = String(parsed.stopNumber).match(/^T(\d+)$/i);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isInteger(n) || n <= 0) return null;
  return { n, label: 'T' + match[1] };
}

export function mergedStopNumbersOf(stop) {
  const labels = [];
  const seen = new Set();
  const push = (value) => {
    const parsed = culliganPositiveT(value);
    const label = parsed ? parsed.label : sanitizeText(value || '', 48);
    if (!label) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    labels.push(label);
  };
  if (stop && Array.isArray(stop.mergedStopNumbers)) {
    for (const item of stop.mergedStopNumbers) push(item);
  }
  if (stop && Array.isArray(stop.mergedNoteGroups)) {
    for (const group of stop.mergedNoteGroups) push(group && group.stopNumber);
  }
  push(stop && (stop.stopNumber || stop.code));
  return labels;
}

function uniqueStrings(list, maxLen, maxCount) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const text = sanitizeText(item, maxLen);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxCount) break;
  }
  return out;
}

function numericMap(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    const id = sanitizeText(key, 60);
    const n = Number(raw);
    if (!id || !Number.isFinite(n)) continue;
    out[id] = Math.trunc(n);
  }
  return out;
}

function addMaps(a, b) {
  const out = { ...numericMap(a) };
  for (const [key, n] of Object.entries(numericMap(b))) {
    out[key] = (out[key] || 0) + n;
  }
  return out;
}

function maxMaps(a, b) {
  const out = { ...numericMap(a) };
  for (const [key, n] of Object.entries(numericMap(b))) {
    out[key] = out[key] == null ? n : Math.max(out[key], n);
  }
  return out;
}

function productCodesOf(stop) {
  const details = parseStopNoteDetails({
    notes: stop && stop.notes,
    tags: stop && stop.tags,
    accountNumber: stop && stop.accountNumber
  });
  return uniqueStrings(
    []
      .concat(details.productCodes || [])
      .concat(Array.isArray(stop && stop.tags) ? stop.tags : [])
      .concat(Array.isArray(stop && stop.products) ? stop.products : [])
      .concat(Array.isArray(stop && stop.productCodes) ? stop.productCodes : []),
    60,
    MERGED_TAGS_MAX
  );
}

function periodOf(stop) {
  const direct = stop && (stop.per != null && stop.per !== ''
    ? stop.per
    : (stop.billingPeriod != null && stop.billingPeriod !== '' ? stop.billingPeriod : stop.period));
  const fromField = parsePeriodValue(direct);
  if (fromField != null && fromField >= 2) return fromField;
  const fromNotes = parseStopNoteDetails({ notes: (stop && stop.notes) || '' }).period;
  if (fromNotes != null && (fromField == null || fromNotes > fromField)) return fromNotes;
  return fromField;
}

const PRODUCT_CODE_RE = /\b(?:\d[A-Z0-9]{0,6}-[A-Z0-9]{1,8}|[A-Z]{2,8}-\d{1,4}|\dG-[A-Z]{2,6})\b/g;
const PRODUCT_LABEL_RE = /\b(?:products|codes|items)\s*[:\-]\s*([A-Za-z0-9][A-Za-z0-9 ,+/_-]{0,80})/i;
const WINDOW_SNIPPET_RE = /\b(?:opens?\s+at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|closes?\s+at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?(?:\s+on\s+[a-z]+)?|close\s+at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|lunch\s+\d{1,2}(?::\d{2})?\s*[-–]\s*\d{1,2}(?::\d{2})?)/ig;

function keepNoteText(text) {
  return sanitizeText(text || '', SOURCE_NOTES_MAX);
}

const NOTE_FIELD_LABELS = [
  { key: 'accessComment', re: /\b(?:access(?:\s+comment)?|access\s+notes?|instructions?)\s*[:\-]\s*/gi },
  { key: 'productText', re: /\b(?:products|codes|items)\s*[:\-]\s*/gi },
  { key: 'periodText', re: /\b(?:per(?:iod)?)\s*[:.#]?\s*/gi },
  { key: 'history', re: /\b(?:history|last(?:\s+del(?:ivery)?)?)\s*[:\-]\s*/gi },
  { key: 'accountNumber', re: /\b(?:acct|account)\s*(?:#|no\.?|number)?\s*[:#]?\s*(?=\d)/gi },
  { key: 'phone', re: /\b(?:phone|tel(?:ephone)?|mobile|cell)\s*[:.#]\s*/gi },
  { key: 'balance', re: /\b(?:bal(?:ance)?)\s*[:.]\s*/gi },
  { key: 'freq', re: /\bfreq(?:uency)?\s*[:.]?\s*/gi },
  { key: 'eta', re: /\beta\s*[:.]?\s*/gi }
];

function findNoteLabels(notes) {
  const hits = [];
  for (const field of NOTE_FIELD_LABELS) {
    const re = new RegExp(field.re.source, 'gi');
    let match;
    while ((match = re.exec(notes))) {
      hits.push({ key: field.key, start: match.index, end: match.index + match[0].length });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const hit of hits) {
    if (kept.some((prev) => hit.start < prev.end)) continue;
    kept.push(hit);
  }
  return kept;
}

function cleanFieldValue(text) {
  return keepNoteText(String(text || '').replace(/^[\s,;|]+|[\s,;|]+$/g, '').trim());
}

export function partitionSourceNote(notes) {
  const text = keepNoteText(notes);
  const fields = {
    accessComment: '',
    productText: '',
    history: '',
    remainder: '',
    freq: '',
    eta: '',
    phone: '',
    balance: '',
    accountNumber: '',
    period: null
  };
  if (!text) return fields;
  const labels = findNoteLabels(text);
  const leftovers = [];
  if (!labels.length) {
    fields.remainder = text;
    return fields;
  }
  if (labels[0].start > 0) leftovers.push(cleanFieldValue(text.slice(0, labels[0].start)));
  labels.forEach((label, index) => {
    const stop = index + 1 < labels.length ? labels[index + 1].start : text.length;
    let value = cleanFieldValue(text.slice(label.end, stop));
    if (label.key === 'periodText') {
      const n = parsePeriodValue(String(value || '').replace(/[.]+$/g, ''));
      if (n != null) fields.period = n;
      else if (value) leftovers.push(value);
      return;
    }
    if (label.key === 'history') {
      const split = value.match(/^(.*?[.!?])\s+(.+)$/);
      if (split) {
        fields.history = cleanFieldValue(split[1]).replace(/[.]+$/g, '');
        leftovers.push(cleanFieldValue(split[2]));
      } else {
        fields.history = value.replace(/[.]+$/g, '');
      }
      return;
    }
    if (label.key === 'productText') {
      fields.productText = value;
      const tokens = value.split(/[,/]| and /i).map((item) => item.trim()).filter(Boolean);
      const leftoverBits = [];
      for (const token of tokens) {
        const code = token.replace(/[.]+$/g, '');
        if (/^[A-Za-z0-9][A-Za-z0-9+_-]{0,15}$/.test(code)) continue;
        const rest = token.replace(/^[A-Za-z0-9][A-Za-z0-9+_-]{0,15}\.?\s*/, '').trim();
        leftoverBits.push(rest || token);
      }
      if (leftoverBits.length) leftovers.push(cleanFieldValue(leftoverBits.join(' ')));
      return;
    }
    if (!fields[label.key]) fields[label.key] = value;
    else if (value) leftovers.push(value);
  });
  fields.remainder = leftovers.filter(Boolean).join(' ');
  if (fields.accountNumber && fields.remainder) fields.remainder = fields.remainder.replace(/[.]+$/g, '');
  return fields;
}

function codesFromNotes(notes) {
  const text = String(notes || '');
  const labeled = text.match(PRODUCT_LABEL_RE);
  const fromLabel = labeled ? labeled[1].split(/[,/]| and /i).map((s) => s.trim().replace(/[.]+$/g, '')).filter(Boolean) : [];
  const hits = text.match(PRODUCT_CODE_RE) || [];
  return uniqueStrings(fromLabel.concat(hits), 60, MERGED_TAGS_MAX);
}

function windowSnippets(notes) {
  return uniqueStrings((String(notes || '').match(WINDOW_SNIPPET_RE) || []).map((item) => item.replace(/[.,;:]+$/g, '')), 80, 8);
}

export function noteGroupFromStop(stop = {}) {
  const notes = sanitizeText(stop.notes || '', SOURCE_NOTES_MAX);
  const parts = partitionSourceNote(notes);
  const t = culliganPositiveT(stop.stopNumber || stop.code);
  const labeledCodes = parts.productText
    ? parts.productText.split(/[,/]| and /i).map((item) => item.trim().replace(/[.]+$/g, '')).filter((item) => /^[A-Za-z0-9][A-Za-z0-9+_-]{0,15}$/.test(item))
    : [];
  return {
    stopNumber: t ? t.label : sanitizeText(stop.stopNumber || stop.code || '', 48),
    tNumber: t ? t.n : null,
    notes,
    productCodes: uniqueStrings(
      []
        .concat(Array.isArray(stop.productCodes) ? stop.productCodes : [])
        .concat(Array.isArray(stop.products) ? stop.products : [])
        .concat(Array.isArray(stop.tags) ? stop.tags : [])
        .concat(labeledCodes)
        .concat(codesFromNotes(notes)),
      60,
      MERGED_TAGS_MAX
    ),
    accessComment: parts.accessComment,
    history: parts.history,
    remainder: parts.remainder,
    freq: sanitizeText(parts.freq || stop.freq || '', 24),
    eta: sanitizeText(parts.eta || stop.eta || '', 24),
    period: periodOf(stop) != null ? periodOf(stop) : parts.period,
    phone: sanitizeText(parts.phone || stop.phone || '', 32),
    balance: sanitizeText(parts.balance || stop.balance || '', 24),
    accountNumber: sanitizeText(asAccount(stop.accountNumber || parts.accountNumber || ''), 40),
    address: sanitizeText(stop.address || '', 240),
    customerName: sanitizeText(stop.customerName || stop.name || '', 160),
    tags: uniqueStrings([].concat(stop.tags || [], stop.products || [], stop.productCodes || []), 60, MERGED_TAGS_MAX),
    printedQty: sanitizeText(stop.printedQty || '', 80),
    lat: stop.lat,
    lng: stop.lng,
    pinSet: stop.pinSet === true || stop.hasCustomPin === true,
    hasCustomPin: stop.hasCustomPin === true || stop.pinSet === true,
    locationPin: stop.locationPin && typeof stop.locationPin === 'object' ? stop.locationPin : undefined,
    accountConfidence: stop.accountConfidence === 'low' ? 'low' : 'high',
    willCall: stop.willCall === true
  };
}

export function normalizeMergedNoteGroup(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const stopNumber = sanitizeText(raw.stopNumber || '', 48);
  const t = culliganPositiveT(stopNumber);
  return {
    stopNumber: t ? t.label : stopNumber,
    tNumber: t ? t.n : (Number.isFinite(Number(raw.tNumber)) ? Math.floor(Number(raw.tNumber)) : null),
    notes: sanitizeText(raw.notes || '', SOURCE_NOTES_MAX),
    productCodes: uniqueStrings(raw.productCodes, 60, MERGED_TAGS_MAX),
    accessComment: sanitizeText(raw.accessComment || '', SOURCE_NOTES_MAX),
    history: sanitizeText(raw.history || '', SOURCE_NOTES_MAX),
    remainder: sanitizeText(raw.remainder || '', SOURCE_NOTES_MAX),
    freq: sanitizeText(raw.freq || '', 24),
    eta: sanitizeText(raw.eta || '', 24),
    period: parsePeriodValue(raw.period),
    phone: sanitizeText(raw.phone || '', 32),
    balance: sanitizeText(raw.balance || '', 24),
    accountNumber: sanitizeText(raw.accountNumber || '', 40),
    address: sanitizeText(raw.address || '', 240),
    customerName: sanitizeText(raw.customerName || '', 160),
    tags: uniqueStrings(raw.tags, 60, MERGED_TAGS_MAX),
    printedQty: sanitizeText(raw.printedQty || '', 80),
    lat: raw.lat,
    lng: raw.lng,
    pinSet: raw.pinSet === true || raw.hasCustomPin === true,
    hasCustomPin: raw.hasCustomPin === true || raw.pinSet === true,
    locationPin: raw.locationPin && typeof raw.locationPin === 'object' ? raw.locationPin : undefined,
    accountConfidence: raw.accountConfidence === 'low' ? 'low' : 'high',
    willCall: raw.willCall === true
  };
}

function highestPeriod(groups, stop) {
  let best = periodOf(stop);
  for (const group of groups || []) {
    if (group.period != null && (best == null || group.period > best)) best = group.period;
    const fromNotes = parseStopNoteDetails({ notes: group.notes || '' }).period;
    if (fromNotes != null && (best == null || fromNotes > best)) best = fromNotes;
  }
  return best;
}

function sameText(a, b) {
  return sanitizeText(a || '', SOURCE_NOTES_MAX).toLowerCase() === sanitizeText(b || '', SOURCE_NOTES_MAX).toLowerCase();
}

function groupedLines(groups, pick) {
  const rows = groups.map((group) => ({
    stopNumber: group.stopNumber,
    value: sanitizeText(pick(group) || '', SOURCE_NOTES_MAX)
  })).filter((row) => row.value);
  if (!rows.length) return [];
  const first = rows[0].value;
  if (rows.every((row) => sameText(row.value, first))) return [first];
  return rows.map((row) => row.stopNumber + ': ' + row.value);
}

function labeledOrPlain(lines, label) {
  if (!lines.length) return '';
  if (lines.length === 1 && !/^T\d+:\s/i.test(lines[0])) return label + lines[0];
  return lines.map((line) => (/^T\d+:\s/i.test(line) ? line : label + line)).join('\n');
}

export function composeMergedNotes(stop = {}) {
  const groups = (Array.isArray(stop.mergedNoteGroups) ? stop.mergedNoteGroups : [])
    .map(normalizeMergedNoteGroup)
    .filter(Boolean)
    .sort((a, b) => (a.tNumber || 0) - (b.tNumber || 0));
  if (groups.length < 2) return sanitizeText(stop.notes || '', SOURCE_NOTES_MAX);

  const lines = [];
  const access = labeledOrPlain(groupedLines(groups, (g) => g.accessComment), 'Access: ');
  if (access) lines.push(access);

  const account = asAccount(stop.accountNumber || (groups.find((g) => g.accountNumber) || {}).accountNumber || '');
  const phones = groupedLines(groups, (g) => g.phone);
  const accountBits = [];
  if (account) accountBits.push('Acct ' + account);
  if (phones.length === 1 && !/^T\d+:\s/i.test(phones[0])) accountBits.push(phones[0]);
  if (accountBits.length) lines.push(accountBits.join('. '));
  if (phones.length > 1 || (phones.length === 1 && /^T\d+:\s/i.test(phones[0]))) lines.push(phones.join('\n'));

  const period = highestPeriod(groups, stop);
  const balances = groupedLines(groups, (g) => g.balance);
  const billing = [];
  if (period) billing.push('Per ' + period);
  if (balances.length === 1 && !/^T\d+:\s/i.test(balances[0])) billing.push(balances[0]);
  if (billing.length) lines.push(billing.join('. '));
  if (balances.length > 1 || (balances.length === 1 && /^T\d+:\s/i.test(balances[0]))) lines.push(balances.join('\n'));

  const productLines = groups
    .filter((g) => g.productCodes.length)
    .map((g) => g.stopNumber + ': ' + g.productCodes.join(', ') + (g.printedQty ? ' ' + g.printedQty : ''));
  if (productLines.length) lines.push('Products:\n' + productLines.join('\n'));

  const freq = groupedLines(groups, (g) => (g.freq ? 'Freq ' + g.freq : ''));
  if (freq.length) lines.push(freq.join('\n'));

  const eta = groupedLines(groups, (g) => (g.eta ? 'ETA ' + g.eta : ''));
  if (eta.length) lines.push(eta.join('\n'));

  const history = labeledOrPlain(groupedLines(groups, (g) => g.history), 'History: ');
  if (history) lines.push(history);

  const leftovers = groups
    .map((g) => ({ stopNumber: g.stopNumber, value: g.remainder || '' }))
    .filter((row) => row.value && !sameText(row.value, groups.find((g) => g.stopNumber === row.stopNumber)?.history));
  if (leftovers.length) {
    const first = leftovers[0].value;
    if (leftovers.every((row) => sameText(row.value, first))) lines.push(first);
    else leftovers.forEach((row) => lines.push(row.stopNumber + ': ' + row.value));
  }

  return sanitizeText(lines.filter(Boolean).join('\n'), MERGED_NOTES_MAX);
}

export function normalizeMergedStopFields(stop) {
  if (!stop || typeof stop !== 'object') return stop;
  const groups = [];
  const seenT = new Set();
  for (const raw of Array.isArray(stop.mergedNoteGroups) ? stop.mergedNoteGroups : []) {
    const group = normalizeMergedNoteGroup(raw);
    if (!group) continue;
    const key = group.tNumber != null ? 't:' + group.tNumber : 's:' + String(group.stopNumber).toLowerCase();
    if (seenT.has(key)) continue;
    seenT.add(key);
    groups.push(group);
    if (groups.length >= MAX_MERGED_STOPS) break;
  }
  groups.sort((a, b) => {
    if (a.tNumber != null && b.tNumber != null && a.tNumber !== b.tNumber) return a.tNumber - b.tNumber;
    return String(a.stopNumber).localeCompare(String(b.stopNumber));
  });
  if (groups.length > 1) {
    stop.mergedNoteGroups = groups;
    stop.mergedStopNumbers = uniqueStrings(groups.map((g) => g.stopNumber), 48, MAX_MERGED_STOPS);
    stop.notes = sanitizeText(composeMergedNotes({ ...stop, mergedNoteGroups: groups }), MERGED_NOTES_MAX);
    const highest = highestPeriod(groups, stop);
    if (highest != null) {
      stop.billingPeriod = highest;
      stop.per = highest;
      stop.period = highest;
    }
    if (groups.some((g) => g.accountConfidence === 'low')) stop.accountConfidence = 'low';
  } else {
    delete stop.mergedNoteGroups;
    delete stop.mergedStopNumbers;
  }
  return stop;
}

function expandStopSources(stop) {
  if (stop && Array.isArray(stop.mergedNoteGroups) && stop.mergedNoteGroups.length) {
    return stop.mergedNoteGroups.map((raw) => {
      const group = normalizeMergedNoteGroup(raw) || {};
      return {
        ...stop,
        stopNumber: group.stopNumber,
        code: group.stopNumber,
        notes: group.notes,
        tags: group.tags && group.tags.length ? group.tags : group.productCodes,
        products: group.productCodes,
        productCodes: group.productCodes,
        printedQty: group.printedQty,
        lat: group.lat,
        lng: group.lng,
        pinSet: group.pinSet,
        hasCustomPin: group.hasCustomPin,
        locationPin: group.locationPin,
        billingPeriod: group.period,
        per: group.period,
        period: group.period,
        phone: group.phone,
        balance: group.balance,
        address: group.address || stop.address,
        customerName: group.customerName || stop.customerName,
        name: group.customerName || stop.name,
        accountNumber: group.accountNumber || stop.accountNumber,
        accountConfidence: group.accountConfidence,
        willCall: group.willCall || stop.willCall,
        mergedNoteGroups: undefined,
        mergedStopNumbers: undefined
      };
    });
  }
  return [stop];
}

function mergeRepeatInto(target, incoming) {
  if (!target.accountNumber && incoming.accountNumber) target.accountNumber = incoming.accountNumber;
  if (!target.customerName && incoming.customerName) {
    target.customerName = incoming.customerName;
    target.name = incoming.customerName;
  }
  if (!target.address && incoming.address) target.address = incoming.address;
  if (!target.notes && incoming.notes) target.notes = incoming.notes;
  else if (incoming.notes && String(incoming.notes).length > String(target.notes || '').length) target.notes = incoming.notes;
  target.tags = uniqueStrings([].concat(target.tags || [], incoming.tags || [], target.products || [], incoming.products || [], target.productCodes || [], incoming.productCodes || []), 60, MERGED_TAGS_MAX);
  target.products = target.tags.slice();
  target.productCodes = uniqueStrings([].concat(target.productCodes || [], incoming.productCodes || []), 60, MERGED_TAGS_MAX);
  if (!target.phone && incoming.phone) target.phone = incoming.phone;
  if (!target.balance && incoming.balance) target.balance = incoming.balance;
  if (target.lat == null && incoming.lat != null) target.lat = incoming.lat;
  if (target.lng == null && incoming.lng != null) target.lng = incoming.lng;
  if (!target.pinSet && (incoming.pinSet || incoming.hasCustomPin)) {
    target.pinSet = incoming.pinSet;
    target.hasCustomPin = incoming.hasCustomPin;
    target.locationPin = incoming.locationPin;
  }
  if (incoming.accountConfidence === 'low' || target.accountConfidence === 'low') target.accountConfidence = 'low';
  const incomingPeriod = periodOf(incoming);
  const targetPeriod = periodOf(target);
  const highest = incomingPeriod != null && (targetPeriod == null || incomingPeriod > targetPeriod) ? incomingPeriod : targetPeriod;
  if (highest != null) {
    target.billingPeriod = highest;
    target.per = highest;
    target.period = highest;
  }
  if (incoming.willCall) target.willCall = true;
}

function collapseSameT(stops) {
  const out = [];
  const byT = new Map();
  for (const raw of stops) {
    const stop = raw && typeof raw === 'object' ? { ...raw } : raw;
    if (!stop || typeof stop !== 'object') continue;
    const t = culliganPositiveT(stop.stopNumber || stop.code);
    const acct = accountMatchKey(stop.accountNumber);
    if (!t) {
      stop.counts = {};
      stop.pieces = 0;
      stop.qty = 0;
      stop.bottleReturns = 0;
      out.push(stop);
      continue;
    }
    const key = t.n + '|' + acct;
    const blankKey = t.n + '|';
    const existing = byT.has(key) ? byT.get(key) : (!acct && byT.has(blankKey) ? byT.get(blankKey) : (acct && byT.has(blankKey) ? byT.get(blankKey) : null));
    if (existing == null) {
      byT.set(key, out.length);
      byT.set(blankKey, out.length);
      stop.counts = {};
      stop.pieces = 0;
      stop.qty = 0;
      stop.bottleReturns = 0;
      out.push(stop);
      continue;
    }
    mergeRepeatInto(out[existing], stop);
    out[existing].counts = {};
    out[existing].pieces = 0;
    out[existing].qty = 0;
    out[existing].bottleReturns = 0;
    const mergedAcct = accountMatchKey(out[existing].accountNumber);
    byT.set(t.n + '|' + mergedAcct, existing);
    byT.set(blankKey, existing);
  }
  return out;
}

export function addressesClearlyDifferent(stops) {
  const keys = [];
  for (const stop of Array.isArray(stops) ? stops : []) {
    for (const source of expandStopSources(stop)) {
      const key = normalizeMergeAddress(source && source.address);
      if (key && !keys.includes(key)) keys.push(key);
    }
  }
  return keys.length > 1;
}

function namesCompatible(stops) {
  const names = [];
  for (const stop of stops) {
    const name = normalizeCustomerKey(stop && (stop.customerName || stop.name));
    if (name && !names.includes(name)) names.push(name);
  }
  return names.length <= 1;
}

function groupHasBlankAddress(stops) {
  return (Array.isArray(stops) ? stops : []).some((stop) => !normalizeMergeAddress(stop && stop.address));
}

export function canMergeAccountGroup(stops) {
  const members = Array.isArray(stops) ? stops : [];
  if (members.length < 2) return false;
  if (addressesClearlyDifferent(members)) return false;
  if (groupHasBlankAddress(members) && !namesCompatible(members)) return false;
  return true;
}

function firstPresent(stops, pick) {
  for (const stop of stops) {
    const value = pick(stop);
    if (value != null && value !== '') return value;
  }
  return '';
}

function pickDisplayAddress(stops) {
  for (const stop of stops) {
    if (sanitizeText(stop.address || '', 240)) return stop.address;
  }
  return '';
}

function pickDisplayName(stops) {
  for (const stop of stops) {
    const name = sanitizeText(stop.customerName || stop.name || '', 160);
    if (name) return name;
  }
  return '';
}

function buildMergedStop(stops) {
  const collapsed = collapseSameT(stops.flatMap((stop) => expandStopSources(stop)));
  collapsed.sort((a, b) => {
    const ta = culliganPositiveT(a.stopNumber || a.code);
    const tb = culliganPositiveT(b.stopNumber || b.code);
    if (ta && tb && ta.n !== tb.n) return ta.n - tb.n;
    return 0;
  });
  const groups = collapsed.map(noteGroupFromStop).slice(0, MAX_MERGED_STOPS);
  const display = collapsed[0] || stops[0];
  const displayT = culliganPositiveT(display.stopNumber || display.code);
  let tags = [];
  let low = false;
  let willCall = false;
  for (const stop of collapsed) {
    tags = uniqueStrings(tags.concat(stop.tags || [], stop.products || [], stop.productCodes || [], productCodesOf(stop)), 60, MERGED_TAGS_MAX);
    if (stop.accountConfidence === 'low') low = true;
    if (stop.willCall) willCall = true;
  }
  const pinSource = collapsed.find((stop) => stop.pinSet || stop.hasCustomPin || stop.locationPin) || display;
  const merged = {
    ...display,
    stopNumber: displayT ? displayT.label : display.stopNumber,
    code: displayT ? displayT.label : display.code,
    customerName: sanitizeText(display.customerName || display.name || '', 160) || pickDisplayName(collapsed),
    name: sanitizeText(display.customerName || display.name || '', 160) || pickDisplayName(collapsed),
    address: sanitizeText(display.address || '', 240) || pickDisplayAddress(collapsed),
    accountNumber: asAccount(display.accountNumber || (collapsed.find((s) => s.accountNumber) || {}).accountNumber || ''),
    phone: firstPresent(collapsed, (stop) => stop.phone) || display.phone || '',
    balance: firstPresent(collapsed, (stop) => stop.balance) || display.balance || '',
    lat: firstPresent(collapsed, (stop) => (stop.lat != null && stop.lat !== '' ? stop.lat : '')) || display.lat,
    lng: firstPresent(collapsed, (stop) => (stop.lng != null && stop.lng !== '' ? stop.lng : '')) || display.lng,
    pinSet: pinSource.pinSet === true || pinSource.hasCustomPin === true,
    hasCustomPin: pinSource.hasCustomPin === true || pinSource.pinSet === true,
    locationPin: pinSource.locationPin,
    tags,
    products: tags.slice(),
    productCodes: tags.slice(),
    counts: {},
    pieces: 0,
    qty: 0,
    bottleReturns: 0,
    willCall,
    accountConfidence: low ? 'low' : 'high',
    mergedNoteGroups: groups,
    mergedStopNumbers: groups.map((g) => g.stopNumber)
  };
  const highest = highestPeriod(groups, merged);
  if (highest != null) {
    merged.billingPeriod = highest;
    merged.per = highest;
    merged.period = highest;
  }
  merged.notes = composeMergedNotes(merged);
  return merged;
}

export function mergeCulliganSameAccountStops(stops, profile = {}) {
  const list = Array.isArray(stops) ? stops : [];
  if (!isCulliganProfile(profile)) return list.slice();

  const expanded = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    expanded.push(...expandStopSources(raw));
  }
  const collapsed = collapseSameT(expanded);

  const groups = new Map();
  const slots = [];
  for (const stop of collapsed) {
    const t = culliganPositiveT(stop.stopNumber || stop.code);
    const acct = accountMatchKey(stop.accountNumber);
    if (!t || !acct) {
      slots.push({ type: 'one', stop });
      continue;
    }
    if (!groups.has(acct)) {
      const bucket = [];
      groups.set(acct, bucket);
      slots.push({ type: 'acct', acct, bucket });
    }
    groups.get(acct).push(stop);
  }

  const out = [];
  for (const slot of slots) {
    if (slot.type === 'one') {
      out.push(slot.stop);
      continue;
    }
    const members = slot.bucket;
    if (members.length === 1) {
      out.push(members[0]);
      continue;
    }
    if (!canMergeAccountGroup(members)) {
      out.push(...members);
      continue;
    }
    out.push(buildMergedStop(members));
  }
  return out;
}

export function culliganRepeatDedupeStops(stops) {
  return collapseSameT(Array.isArray(stops) ? stops : []);
}

export function isCulliganMergeEligible(stop) {
  return !!(culliganPositiveT(stop && (stop.stopNumber || stop.code)) && accountMatchKey(stop && stop.accountNumber));
}
