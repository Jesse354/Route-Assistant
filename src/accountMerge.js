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
      .concat(Array.isArray(stop && stop.products) ? stop.products : []),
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
const PRODUCT_LABEL_RE = /\b(?:products?|codes?|items?)\s*[:\-]\s*([A-Za-z0-9][A-Za-z0-9 ,+/_-]{0,80})/i;
const WINDOW_SNIPPET_RE = /\b(?:opens?\s+at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|closes?\s+at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?(?:\s+on\s+[a-z]+)?|close\s+at\s+\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|lunch\s+\d{1,2}(?::\d{2})?\s*[-–]\s*\d{1,2}(?::\d{2})?)/ig;

function trimField(text) {
  return sanitizeText(String(text || '')
    .split(/\b(?:products?|codes?|items?|history|per(?:iod)?|acct|account|freq(?:uency)?|eta|bal(?:ance)?)\s*[:.#\-]/i)[0]
    .replace(/[.,;|]+$/g, '')
    .trim(), 240);
}

function codesFromNotes(notes) {
  const text = String(notes || '');
  const labeled = text.match(PRODUCT_LABEL_RE);
  const fromLabel = labeled ? labeled[1].split(/[,/]| and /i).map((s) => s.trim()).filter(Boolean) : [];
  const hits = text.match(PRODUCT_CODE_RE) || [];
  return uniqueStrings(fromLabel.concat(hits), 60, MERGED_TAGS_MAX);
}

function windowSnippets(notes) {
  return uniqueStrings((String(notes || '').match(WINDOW_SNIPPET_RE) || []).map((item) => item.replace(/[.,;:]+$/g, '')), 80, 8);
}

function leftoverOf(details, notes) {
  const remainder = trimField((details && details.remainder) || '');
  const windows = windowSnippets(notes);
  const bits = [];
  if (remainder) bits.push(remainder);
  for (const snippet of windows) {
    const hay = bits.join(' ').toLowerCase();
    if (!hay.includes(snippet.toLowerCase()) &&
        !String(details && details.history || '').toLowerCase().includes(snippet.toLowerCase()) &&
        !String(details && details.accessComment || '').toLowerCase().includes(snippet.toLowerCase()) &&
        !String(details && details.remainder || '').toLowerCase().includes(snippet.toLowerCase())) {
      bits.push(snippet);
    }
  }
  if (bits.length) return sanitizeText(bits.join('. '), SOURCE_NOTES_MAX);
  if (!details || !details.structured) return sanitizeText(notes || '', SOURCE_NOTES_MAX);
  return '';
}

export function noteGroupFromStop(stop = {}) {
  const notes = sanitizeText(stop.notes || '', SOURCE_NOTES_MAX);
  const details = parseStopNoteDetails({
    notes,
    tags: stop.tags,
    accountNumber: stop.accountNumber || stop.account,
    phone: stop.phone,
    billingPeriod: stop.billingPeriod != null ? stop.billingPeriod : stop.per,
    per: stop.per,
    balance: stop.balance,
    freq: stop.freq,
    eta: stop.eta
  });
  const t = culliganPositiveT(stop.stopNumber || stop.code);
  const historyRaw = trimField(details.history);
  const historyParts = historyRaw.split(/\.\s+/).map((part) => part.trim()).filter(Boolean);
  const historyHead = historyParts[0] || '';
  const historyTail = historyParts.slice(1).join('. ');
  const cleaned = {
    ...details,
    accessComment: trimField(details.accessComment),
    history: historyHead
  };
  if (historyTail) cleaned.remainder = [historyTail, details.remainder].filter(Boolean).join('. ');
  return {
    stopNumber: t ? t.label : sanitizeText(stop.stopNumber || stop.code || '', 48),
    tNumber: t ? t.n : null,
    notes,
    productCodes: uniqueStrings(productCodesOf(stop).concat(codesFromNotes(notes)), 60, MERGED_TAGS_MAX),
    accessComment: sanitizeText(cleaned.accessComment || '', 240),
    history: sanitizeText(cleaned.history || '', 240),
    remainder: leftoverOf({ ...cleaned, history: historyHead }, notes),
    freq: sanitizeText(details.freq || '', 24),
    eta: sanitizeText(details.eta || '', 24),
    period: periodOf(stop),
    phone: sanitizeText(details.phone || stop.phone || '', 32),
    balance: sanitizeText(details.balance || stop.balance || '', 24),
    accountNumber: sanitizeText(asAccount(stop.accountNumber || details.accountNumber || ''), 40),
    address: sanitizeText(stop.address || '', 240),
    customerName: sanitizeText(stop.customerName || stop.name || '', 160),
    tags: uniqueStrings([].concat(stop.tags || [], stop.products || []), 60, MERGED_TAGS_MAX),
    counts: numericMap(stop.counts),
    pieces: Number.isFinite(Number(stop.pieces)) ? Math.trunc(Number(stop.pieces)) : 0,
    qty: Number.isFinite(Number(stop.qty != null ? stop.qty : stop.quantity)) ? Math.trunc(Number(stop.qty != null ? stop.qty : stop.quantity)) : 0,
    bottleReturns: Number.isFinite(Number(stop.bottleReturns)) ? Math.trunc(Number(stop.bottleReturns)) : 0,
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
    accessComment: sanitizeText(raw.accessComment || '', 240),
    history: sanitizeText(raw.history || '', 240),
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
    counts: numericMap(raw.counts),
    pieces: Number.isFinite(Number(raw.pieces)) ? Math.trunc(Number(raw.pieces)) : 0,
    qty: Number.isFinite(Number(raw.qty)) ? Math.trunc(Number(raw.qty)) : 0,
    bottleReturns: Number.isFinite(Number(raw.bottleReturns)) ? Math.trunc(Number(raw.bottleReturns)) : 0,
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
    .map((g) => g.stopNumber + ': ' + g.productCodes.join(', '));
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

  for (const group of groups) {
    for (const snippet of windowSnippets(group.notes)) {
      const blob = lines.join('\n').toLowerCase();
      if (!blob.includes(snippet.toLowerCase())) lines.push(group.stopNumber + ': ' + snippet);
    }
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
        counts: group.counts,
        pieces: group.pieces,
        qty: group.qty,
        bottleReturns: group.bottleReturns,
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
  target.tags = uniqueStrings([].concat(target.tags || [], incoming.tags || [], target.products || [], incoming.products || []), 60, MERGED_TAGS_MAX);
  target.products = target.tags.slice();
  target.counts = maxMaps(target.counts, incoming.counts);
  target.pieces = Math.max(Number(target.pieces) || 0, Number(incoming.pieces) || 0);
  target.qty = Math.max(
    Number(target.qty != null ? target.qty : target.quantity) || 0,
    Number(incoming.qty != null ? incoming.qty : incoming.quantity) || 0
  );
  target.bottleReturns = Math.max(Number(target.bottleReturns) || 0, Number(incoming.bottleReturns) || 0);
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
    if (!t) {
      out.push(stop);
      continue;
    }
    if (!byT.has(t.n)) {
      byT.set(t.n, out.length);
      out.push(stop);
      continue;
    }
    mergeRepeatInto(out[byT.get(t.n)], stop);
  }
  return out;
}

export function addressesClearlyDifferent(stops) {
  const keys = [];
  for (const stop of Array.isArray(stops) ? stops : []) {
    for (const source of expandStopSources(stop)) {
      const key = normalizeCustomerKey(source && source.address);
      if (key && !keys.includes(key)) keys.push(key);
    }
  }
  return keys.length > 1;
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
  let counts = {};
  let pieces = 0;
  let qty = 0;
  let bottleReturns = 0;
  let tags = [];
  let low = false;
  let willCall = false;
  for (const stop of collapsed) {
    counts = addMaps(counts, stop.counts);
    pieces += Number(stop.pieces) || 0;
    qty += Number(stop.qty != null ? stop.qty : stop.quantity) || 0;
    bottleReturns += Number(stop.bottleReturns) || 0;
    tags = uniqueStrings(tags.concat(stop.tags || [], stop.products || [], productCodesOf(stop)), 60, MERGED_TAGS_MAX);
    if (stop.accountConfidence === 'low') low = true;
    if (stop.willCall) willCall = true;
  }
  const merged = {
    ...display,
    stopNumber: displayT ? displayT.label : display.stopNumber,
    code: displayT ? displayT.label : display.code,
    customerName: pickDisplayName(collapsed),
    name: pickDisplayName(collapsed),
    address: pickDisplayAddress(collapsed),
    accountNumber: asAccount(display.accountNumber || (collapsed.find((s) => s.accountNumber) || {}).accountNumber || ''),
    tags,
    products: tags.slice(),
    counts,
    pieces,
    qty,
    bottleReturns,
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
    const acct = asAccount(stop.accountNumber);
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
    if (addressesClearlyDifferent(members)) {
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
