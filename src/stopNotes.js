// Structured stop-note parsing and the configurable past-due period review framework.
// Generic client profiles keep past-due review OFF. Culligan / Field Test profiles turn it ON.

import { sanitizeText } from './crypto.js';

export const DEFAULT_PAST_DUE_THRESHOLD = 2;
export const MIN_PAST_DUE_THRESHOLD = 1;
export const MAX_PAST_DUE_THRESHOLD = 20;
export const PAST_DUE_REVIEW_TITLE = 'Make sure you review these stops';

const PERIOD_RE = /\b(?:per(?:iod)?)\s*[:.#]?\s*(\d{1,2})\b/i;
const ACCOUNT_RE = /\b(?:acct|account)\s*(?:#|no\.?|number)?\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,31})\b/i;
const BALANCE_RE = /\b(?:bal(?:ance)?)\s*[:.]?\s*\$?\s*(-?\d{1,7}(?:\.\d{1,2})?)/i;
const PHONE_LABEL_RE = /\b(?:phone|tel(?:ephone)?|mobile|cell)\s*[:.#]?\s*([+\d(][\d\s().-]{6,20}\d)/i;
const PHONE_BARE_RE = /(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/;
const ACCESS_RE = /\b(?:access(?:\s+comment)?|access\s+notes?|instructions?)\s*[:\-]\s*(.+?)(?=(?:\s*[|;]|\s+\b(?:acct|account|phone|tel|per(?:iod)?|bal(?:ance)?|freq|eta|history|last\s+del)\b)|$)/i;
const FREQ_RE = /\bfreq(?:uency)?\s*[:.]?\s*([A-Za-z0-9][A-Za-z0-9\/-]{0,16})/i;
const ETA_RE = /\beta\s*[:.]?\s*(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)/i;
const HISTORY_RE = /\b(?:history|last(?:\s+del(?:ivery)?)?)\s*[:\-]\s*(.+?)(?=(?:\s+\b(?:acct|account|phone|tel|per(?:iod)?|bal(?:ance)?|freq|eta|access)\b)|$)/i;
const PRODUCT_LABEL_RE = /\b(?:products?|codes?|items?)\s*[:\-]\s*([A-Za-z0-9][A-Za-z0-9 ,+/_-]{0,80})/i;
const PRODUCT_CODE_RE = /\b(?:\d[A-Z0-9]{0,6}-[A-Z0-9]{1,8}|[A-Z]{2,8}-\d{1,4}|\dG-[A-Z]{2,6})\b/g;

export function profileUsesPastDueReviewByDefault(profile = {}) {
  if (!profile || typeof profile !== 'object') return false;
  // Culligan preset only. A generic testing profile does not inherit Per rules.
  return String(profile.clientPreset || '').trim().toLowerCase() === 'culligan';
}

export function normalizePastDueThreshold(value, fallback = DEFAULT_PAST_DUE_THRESHOLD) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_PAST_DUE_THRESHOLD, Math.max(MIN_PAST_DUE_THRESHOLD, n));
}

export function defaultPastDueReviewSettings(profile = {}) {
  return {
    enabled: profileUsesPastDueReviewByDefault(profile),
    threshold: DEFAULT_PAST_DUE_THRESHOLD
  };
}

export function normalizePastDueReviewSettings(input, profile = {}) {
  const defaults = defaultPastDueReviewSettings(profile);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return defaults;
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : defaults.enabled,
    threshold: normalizePastDueThreshold(input.threshold, defaults.threshold)
  };
}

export function parsePeriodValue(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const n = Math.floor(value);
    return n > 0 ? n : null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const labeled = text.match(PERIOD_RE);
  if (labeled) {
    const n = Math.floor(Number(labeled[1]));
    return n > 0 ? n : null;
  }
  if (/^\d{1,2}$/.test(text)) {
    const n = Math.floor(Number(text));
    return n > 0 ? n : null;
  }
  return null;
}

export function formatPeriodLabel(period) {
  const n = parsePeriodValue(period);
  return n ? 'Per ' + n : '';
}

export function formatBalanceLabel(balance) {
  if (balance == null || balance === '') return '';
  const raw = String(balance).trim();
  if (!raw) return '';
  if (/^\$/.test(raw) || /^bal/i.test(raw)) return raw.replace(/^balance\s*[:.]?\s*/i, 'Bal ').replace(/^bal\s*[:.]?\s*/i, 'Bal ');
  const n = Number(String(raw).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n)) return raw;
  return 'Bal $' + n.toFixed(2);
}

export function sanitizePhoneHref(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  if (digits.replace(/\D/g, '').length < 7) return '';
  return 'tel:' + digits;
}

function takeMatch(text, re) {
  const match = String(text || '').match(re);
  if (!match) return { value: '', rest: String(text || '') };
  const rest = (String(text).slice(0, match.index) + ' ' + String(text).slice(match.index + match[0].length))
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,;|])/g, '$1')
    .trim();
  return { value: match[1] != null ? String(match[1]).trim() : match[0].trim(), rest, raw: match[0] };
}

function collapseNoteBits(text) {
  return String(text || '')
    .replace(/[|;]+/g, ' ')
    .replace(/(?:\s*\.\s*){2,}/g, '. ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, '')
    .trim();
}

function uniqueCodes(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const code = sanitizeText(item, 32);
    if (!code) continue;
    const key = code.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(code);
  }
  return out;
}

export function composeImportedNotes(baseNotes, extras = {}) {
  const notes = sanitizeText(baseNotes || '', 500);
  const bits = [];
  const account = sanitizeText(extras.accountNumber || extras.account || '', 40);
  const phone = sanitizeText(extras.phone || '', 32);
  const period = parsePeriodValue(extras.billingPeriod != null ? extras.billingPeriod : extras.period);
  const balance = extras.balance != null && extras.balance !== '' ? String(extras.balance).trim() : '';
  const access = sanitizeText(extras.accessComment || extras.access || '', 240);
  if (access && !ACCESS_RE.test(notes) && !notes.toLowerCase().includes(access.toLowerCase())) {
    bits.push('Access: ' + access);
  }
  if (account && !ACCOUNT_RE.test(notes)) bits.push('Acct ' + account);
  if (phone && !PHONE_LABEL_RE.test(notes) && !PHONE_BARE_RE.test(notes)) bits.push('Phone ' + phone);
  if (period && parsePeriodValue(notes) == null) bits.push(formatPeriodLabel(period));
  if (balance && !BALANCE_RE.test(notes)) bits.push(formatBalanceLabel(balance));
  if (!bits.length) return notes;
  return sanitizeText([notes, bits.join('. ')].filter(Boolean).join(notes ? '. ' : ''), 500);
}

export function parseStopNoteDetails(stop = {}) {
  const rawNotes = sanitizeText(stop.notes || '', 500);
  let rest = rawNotes;
  const details = {
    rawNotes,
    accessComment: sanitizeText(stop.accessComment || '', 240),
    accountNumber: sanitizeText(stop.accountNumber || stop.account || '', 40),
    phone: sanitizeText(stop.phone || '', 32),
    period: parsePeriodValue(stop.billingPeriod != null ? stop.billingPeriod : (stop.per != null ? stop.per : stop.period)),
    periodLabel: '',
    balance: stop.balance != null && stop.balance !== '' ? String(stop.balance).trim() : '',
    balanceLabel: '',
    productCodes: [],
    freq: sanitizeText(stop.freq || stop.frequency || '', 24),
    eta: sanitizeText(stop.eta || '', 24),
    history: sanitizeText(stop.historyNote || '', 240),
    remainder: '',
    structured: false
  };

  const access = takeMatch(rest, ACCESS_RE);
  if (access.value) {
    details.accessComment = sanitizeText(access.value, 240);
    rest = access.rest;
  }

  const acct = takeMatch(rest, ACCOUNT_RE);
  if (acct.value) {
    details.accountNumber = sanitizeText(acct.value, 40);
    rest = acct.rest;
  }

  const labeledPhone = takeMatch(rest, PHONE_LABEL_RE);
  if (labeledPhone.value) {
    details.phone = sanitizeText(labeledPhone.value, 32);
    rest = labeledPhone.rest;
  } else {
    const bare = rest.match(PHONE_BARE_RE);
    if (bare) {
      details.phone = sanitizeText(bare[0], 32);
      rest = collapseNoteBits(rest.replace(bare[0], ' '));
    }
  }

  const storedPeriod = details.period;
  const period = takeMatch(rest, PERIOD_RE);
  if (period.value) {
    if (storedPeriod == null) details.period = parsePeriodValue(period.value);
    rest = period.rest;
  }

  const bal = takeMatch(rest, BALANCE_RE);
  if (bal.value) {
    details.balance = bal.value;
    rest = bal.rest;
  }

  const productLabel = takeMatch(rest, PRODUCT_LABEL_RE);
  if (productLabel.value) {
    details.productCodes = uniqueCodes(productLabel.value.split(/[,/]| and /i).map((s) => s.trim()).filter(Boolean));
    rest = productLabel.rest;
  }
  const codeHits = rest.match(PRODUCT_CODE_RE) || [];
  if (codeHits.length) {
    details.productCodes = uniqueCodes(details.productCodes.concat(codeHits));
    for (const code of codeHits) rest = rest.replace(code, ' ');
  }
  const noteProductCodes = details.productCodes.slice();
  if (!details.productCodes.length && Array.isArray(stop.tags) && stop.tags.length) {
    details.productCodes = uniqueCodes(stop.tags);
  }

  if (!details.freq) {
    const freq = takeMatch(rest, FREQ_RE);
    if (freq.value) {
      details.freq = sanitizeText(freq.value, 24);
      rest = freq.rest;
    }
  } else {
    rest = takeMatch(rest, FREQ_RE).rest;
  }

  if (!details.eta) {
    const eta = takeMatch(rest, ETA_RE);
    if (eta.value) {
      details.eta = sanitizeText(eta.value, 24);
      rest = eta.rest;
    }
  } else {
    rest = takeMatch(rest, ETA_RE).rest;
  }

  if (!details.history) {
    const history = takeMatch(rest, HISTORY_RE);
    if (history.value) {
      details.history = sanitizeText(collapseNoteBits(history.value), 240);
      rest = history.rest;
    }
  } else {
    rest = takeMatch(rest, HISTORY_RE).rest;
  }

  rest = collapseNoteBits(rest);
  details.periodLabel = formatPeriodLabel(details.period);
  details.balanceLabel = details.balance ? formatBalanceLabel(details.balance) : '';
  details.structured = !!(
    details.accessComment ||
    details.accountNumber ||
    details.phone ||
    details.period ||
    details.balance ||
    noteProductCodes.length ||
    details.freq ||
    details.eta ||
    details.history
  );

  if (details.structured && !details.accessComment && rest) {
    details.accessComment = sanitizeText(rest, 240);
    rest = '';
  }
  details.remainder = rest;
  if (!details.history && rest) details.history = rest;
  return details;
}

export function stopPeriodOf(stop) {
  return parseStopNoteDetails(stop).period;
}

export function isPastDueStop(stop, threshold = DEFAULT_PAST_DUE_THRESHOLD) {
  const period = stopPeriodOf(stop);
  if (period == null) return false;
  return period >= normalizePastDueThreshold(threshold);
}

export function flaggedPastDueStops(stops, settings, profile = {}) {
  const review = normalizePastDueReviewSettings(settings, profile);
  if (!review.enabled) return [];
  return (Array.isArray(stops) ? stops : []).filter((stop) => stop && isPastDueStop(stop, review.threshold));
}

export function pastDueReviewRows(stops, settings, profile = {}) {
  return flaggedPastDueStops(stops, settings, profile).map((stop) => {
    const details = parseStopNoteDetails(stop);
    return {
      id: stop.id || '',
      stopNumber: sanitizeText(stop.stopNumber || stop.code || '', 48),
      customerName: sanitizeText(stop.customerName || stop.name || '', 160),
      accountNumber: details.accountNumber,
      period: details.period,
      periodLabel: details.periodLabel,
      balanceLabel: details.balanceLabel,
      details
    };
  });
}

function lineHtml(label, valueHtml, extraClass = '') {
  if (!valueHtml) return '';
  return '<div class="stop-note-line' + (extraClass ? ' ' + extraClass : '') + '">' +
    '<span class="stop-note-label">' + label + '</span>' +
    '<span class="stop-note-value">' + valueHtml + '</span>' +
  '</div>';
}

export function structuredStopNotesHtml(stop, { esc, pastDueEnabled = false, threshold = DEFAULT_PAST_DUE_THRESHOLD } = {}) {
  const escape = typeof esc === 'function' ? esc : (v) => String(v == null ? '' : v);
  const details = parseStopNoteDetails(stop);
  if (!details.rawNotes && !details.structured) return '';
  if (!details.structured) {
    return '<div class="stop-notes" data-raw-notes="' + escape(details.rawNotes) + '">' + escape(details.rawNotes) + '</div>';
  }

  const pastDue = pastDueEnabled && details.period != null && details.period >= normalizePastDueThreshold(threshold);
  const phoneHref = sanitizePhoneHref(details.phone);
  const accountPhone = [
    details.accountNumber ? ('Acct ' + escape(details.accountNumber)) : '',
    details.phone
      ? (phoneHref
        ? '<a class="stop-phone" href="' + escape(phoneHref) + '">' + escape(details.phone) + '</a>'
        : escape(details.phone))
      : ''
  ].filter(Boolean).join(' · ');
  const billing = [details.periodLabel, details.balanceLabel].filter(Boolean).map(escape).join(' · ');
  const products = [
    details.productCodes.length ? details.productCodes.map(escape).join(', ') : '',
    details.freq ? ('Freq ' + escape(details.freq)) : '',
    details.eta ? ('ETA ' + escape(details.eta)) : ''
  ].filter(Boolean).join(' · ');
  const history = details.history || details.remainder;

  let html = '<div class="stop-notes structured" data-raw-notes="' + escape(details.rawNotes) + '">';
  html += lineHtml('Access', details.accessComment ? escape(details.accessComment) : '', 'stop-note-access');
  html += lineHtml('Account', accountPhone, 'stop-note-account');
  html += lineHtml('Billing', billing, 'stop-note-billing' + (pastDue ? ' past-due' : ''));
  html += lineHtml('Products', products, 'stop-note-products');
  html += lineHtml('History', history ? escape(history) : '', 'stop-note-history');
  html += '</div>';
  return html;
}
