// User-facing copy for PR A scanner, search, and photo flows.
// Placeholder pending Jesse's approval (Mary / UX). Keep every new string here.

export const SEARCH_PLACEHOLDER = 'Search name, Account #, or address';
export const SEARCH_CLEAR = 'Clear';
export const SEARCH_EMPTY = 'No stops today match "{query}"';

export const SCAN_REVIEW_TITLE = 'Review scanned stops';
export const SCAN_REVIEW_HINT = 'Check each Account # before import. You can edit a misread number.';
export const SCAN_REVIEW_ACCOUNT_LABEL = 'Account #';
export const SCAN_REVIEW_STOP_LABEL = 'Stop Number';
export const SCAN_REVIEW_IMPORT = 'Import scanned stops';
export const SCAN_ACCOUNT_MISMATCH = 'Check Account # — doesn\'t match the last one saved for this customer ({saved}).';
export const SCAN_USE_SAVED_ACCOUNT = 'Use saved Account #';
export const SCAN_USE_SCANNED_ACCOUNT = 'Use scanned Account #';
export const SCAN_LOW_CONFIDENCE = 'Check Account # — the scanner wasn\'t sure about this one.';
export const SCAN_DIGIT_COUNT = 'This Account # has a different digit count from the rest of the manifest.';
export const SCAN_DUPLICATE_ACCOUNT = 'This Account # appears on more than one scanned stop. Confirm each customer before import.';

export const STOP_ACCOUNT_LABEL = 'Account #';
export const STOP_DETAIL_TITLE = 'Stop detail';

export const PHOTO_UNREADABLE = 'Couldn\'t read this photo. Try retaking it, or upload a JPG or PNG.';
export const PHOTO_ACCEPT_HINT = 'JPG, PNG, or WebP';
export const PHOTO_CHOOSE = 'Choose a JPG, PNG, or WebP photo.';

export function searchEmptyText(query) {
  return SEARCH_EMPTY.replace('{query}', String(query == null ? '' : query));
}

export function accountMismatchText(saved) {
  return SCAN_ACCOUNT_MISMATCH.replace('{saved}', String(saved == null ? '' : saved));
}

// Routing copy from PR B. Wording is unchanged. Jesse approved this copy.
export const ROUTE_COPY = {
  pinNeededBadge: 'Pin needed',
  pinNeededHint: 'Could not confirm this address. Pin the stop so it stays with nearby deliveries.',
  windowLate: 'May arrive after closing.',
  windowEarly: 'May arrive before opening.',
  windowLunch: 'May arrive during lunch.',
  optimizedOnDevice: 'Optimized on this device.',
  pinNeededOne: '1 stop needs a pin.',
  pinNeededMany: '{n} stops need a pin.',
  openHoursOne: '1 may arrive before opening.',
  openHoursMany: '{n} may arrive before opening.',
  closeTimeOne: '1 may arrive after closing.',
  closeTimeMany: '{n} may arrive after closing.',
  lunchOne: '1 may arrive during lunch.',
  lunchMany: '{n} may arrive during lunch.'
};

// Placeholder pending Jesse's approval. Street-grouping fallback when most or
// all pending stops could not be located. One-line swap after approval.
export const STREET_GROUPING_STATUS = 'Couldn\'t locate {n} of {total} stops, so this order is only grouped by street, not by distance. Try again with a signal, or pin those stops. Undo Optimize restores your previous order.';

export function streetGroupingStatusText(unlocated, total) {
  return STREET_GROUPING_STATUS
    .replace('{n}', String(unlocated == null ? 0 : unlocated))
    .replace('{total}', String(total == null ? 0 : total));
}

function countLine(n, one, many) {
  if (!n) return '';
  if (n === 1) return one;
  return many.replace('{n}', String(n));
}

export function timeWindowWarningText(kind) {
  if (kind === 'late') return ROUTE_COPY.windowLate;
  if (kind === 'early') return ROUTE_COPY.windowEarly;
  if (kind === 'avoid') return ROUTE_COPY.windowLunch;
  return '';
}

// Route-file import copy. Placeholder pending Jesse's approval.
export const ROUTE_FILE_IMPORT = 'Import route';
export const ROUTE_FILE_PASTE = 'Paste route';
export const ROUTE_FILE_PASTE_HINT = 'Paste the route text from Adam.';
export const ROUTE_FILE_PASTE_IMPORT = 'Import';
export const ROUTE_FILE_PASTE_CANCEL = 'Cancel';
export const ROUTE_FILE_DETAIL_WITH_T = 'Stop {n} ({t}): {field}, {reason}.';
export const ROUTE_FILE_DETAIL_NO_T = 'Stop {n}: {field}, {reason}.';
export const ROUTE_FILE_BAD = 'This file isn\'t a Route Assistant route.';
export const ROUTE_FILE_TOO_LARGE = 'This route file is too large to import.';
export const ROUTE_PASTE_ERROR_BAD = 'This text isn\'t a Route Assistant route.';
export const ROUTE_PASTE_ERROR_TOO_LARGE = 'This route is too large to import.';
export const ROUTE_FILE_NO_STOPS = 'This route has no stops.';
export const ROUTE_FILE_IMPORTED_ONE = 'Imported 1 stop.';
export const ROUTE_FILE_IMPORTED_MANY = 'Imported {n} stops.';
export const ROUTE_FILE_MERGED_ONE = ' 1 same-account stop combined.';
export const ROUTE_FILE_MERGED_MANY = ' {k} same-account stops combined.';
export const ROUTE_FILE_REPLACE = 'Replace this day\'s {n} stops with {m} from the route file?';
export const ROUTE_FILE_REPLACE_CONFIRM = 'Replace stops';
export const ROUTE_FILE_REPLACE_CANCEL = 'Cancel';
export const ROUTE_FILE_REPLACE_BLOCKED_ONE = '{date} already has 1 finished stop, so this route can\'t replace it. Import it to another day, or keep this day\'s stops.';
export const ROUTE_FILE_REPLACE_BLOCKED_MANY = '{date} already has {k} finished stops, so this route can\'t replace them. Import it to another day, or keep this day\'s stops.';
export const ROUTE_FILE_REPLACE_BLOCKED_OK = 'OK';
export const ROUTE_FILE_FINISHED_HINT = 'This day\'s finished stops can\'t be replaced.';
export const ROUTE_FILE_DATE_ASK = 'This route is for {date}. Import it to that day?';
export const ROUTE_FILE_DATE_CONFIRM = 'Import to {date}';
export const ROUTE_FILE_UNDO = 'Undo';

export function routeFileImportedText(n, merged) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  let text = countLine(count, ROUTE_FILE_IMPORTED_ONE, ROUTE_FILE_IMPORTED_MANY);
  const k = Math.max(0, Math.floor(Number(merged) || 0));
  if (k) text += countLine(k, ROUTE_FILE_MERGED_ONE, ROUTE_FILE_MERGED_MANY);
  return text;
}

export function routeFileReplaceText(n, m) {
  return ROUTE_FILE_REPLACE
    .replace('{n}', String(Math.max(0, Math.floor(Number(n) || 0))))
    .replace('{m}', String(Math.max(0, Math.floor(Number(m) || 0))));
}

export function routeFileReplaceBlockedText(k, dateLabel) {
  const count = Math.max(0, Math.floor(Number(k) || 0));
  const date = String(dateLabel == null ? '' : dateLabel);
  if (count === 1) return ROUTE_FILE_REPLACE_BLOCKED_ONE.replace('{date}', date);
  return ROUTE_FILE_REPLACE_BLOCKED_MANY
    .replace('{date}', date)
    .replace('{k}', String(count));
}

export function routeFileDateAskText(date) {
  return ROUTE_FILE_DATE_ASK.replace('{date}', String(date == null ? '' : date));
}

export function routeFileDateConfirmText(date) {
  return ROUTE_FILE_DATE_CONFIRM.replace('{date}', String(date == null ? '' : date));
}

export function routeFileDetailLine(detail) {
  if (!detail || typeof detail !== 'object') return '';
  if (detail.stopIndex == null || !Number.isInteger(detail.stopIndex) || detail.stopIndex < 0) return '';
  const field = String(detail.field || '');
  const reason = String(detail.reason || '');
  if (!field || !reason) return '';
  const n = String(detail.stopIndex + 1);
  const t = typeof detail.t === 'string' && /^T\d{0,3}$/.test(detail.t) ? detail.t : '';
  if (t) {
    return ROUTE_FILE_DETAIL_WITH_T
      .replace('{n}', n)
      .replace('{t}', t)
      .replace('{field}', field)
      .replace('{reason}', reason);
  }
  return ROUTE_FILE_DETAIL_NO_T
    .replace('{n}', n)
    .replace('{field}', field)
    .replace('{reason}', reason);
}

export function routeFileUserError(result) {
  const code = result && result.error;
  let base = ROUTE_FILE_BAD;
  if (code === 'too-large') base = ROUTE_FILE_TOO_LARGE;
  else if (code === 'no-stops') base = ROUTE_FILE_NO_STOPS;
  const line = routeFileDetailLine(result && result.detail);
  return line ? base + ' ' + line : base;
}

export function routePasteUserError(result) {
  const code = result && result.error;
  let base = ROUTE_PASTE_ERROR_BAD;
  if (code === 'too-large') base = ROUTE_PASTE_ERROR_TOO_LARGE;
  else if (code === 'no-stops') base = ROUTE_FILE_NO_STOPS;
  const line = routeFileDetailLine(result && result.detail);
  return line ? base + ' ' + line : base;
}

// Encrypted route-push copy. Placeholder pending Jesse's approval.
export const ROUTE_PUSH_SECTION = 'Route delivery';
export const ROUTE_PUSH_NOT_SET_UP = 'Not set up';
export const ROUTE_PUSH_PAIRED_SINCE = 'Getting routes from Adam since {date}';
export const ROUTE_PUSH_SETUP = 'Set up route delivery';
export const ROUTE_PUSH_STOP = 'Stop route delivery';
export const ROUTE_PUSH_STOP_CONFIRM = 'Stop route delivery? Routes will no longer appear on this phone.';
export const ROUTE_PUSH_SHEET_HINT = 'Send this code to Adam once. After that, routes show up here on their own.';
export const ROUTE_PUSH_COPY = 'Copy code';
export const ROUTE_PUSH_DONE = 'Done';
export const ROUTE_PUSH_ONLY_ADAM = 'Only send this to Adam. Anyone with this code can see your routes.';
export const ROUTE_PUSH_DELETE_MSG = 'After Adam confirms he has it, delete the message.';
export const ROUTE_PUSH_SETUP_FAILED = 'Could not set up route delivery. Try again when you have a signal.';
export const ROUTE_PUSH_IMPORTED_TODAY_ONE = 'Imported 1 stop from Adam.';
export const ROUTE_PUSH_IMPORTED_TODAY = 'Imported {n} stops from Adam.';
export const ROUTE_PUSH_IMPORTED_OTHER_ONE = 'Imported 1 stop for {date}.';
export const ROUTE_PUSH_IMPORTED_OTHER = 'Imported {n} stops for {date}.';
export const ROUTE_PUSH_WAITING = 'Route from Adam waiting';
export const ROUTE_PUSH_VIEW = 'View';
export const ROUTE_PUSH_DISMISS = 'Dismiss';
export const ROUTE_PUSH_NEW_ROUTE = 'Adam sent a new route for {date}.';
export const ROUTE_PUSH_NEW_ROUTE_FINISHED = 'Adam sent a new route for {date}, but this day has finished stops.';
export const ROUTE_PUSH_REVIEW = 'Review';
export const ROUTE_PUSH_OPEN_FAILED = 'A route from Adam couldn\'t be opened. Ask Adam to send it again.';

export function routePushPairedSinceText(date) {
  return ROUTE_PUSH_PAIRED_SINCE.replace('{date}', String(date == null ? '' : date));
}

function routePushMergedSuffix(merged) {
  const k = Math.max(0, Math.floor(Number(merged) || 0));
  if (!k) return '';
  return countLine(k, ROUTE_FILE_MERGED_ONE, ROUTE_FILE_MERGED_MANY);
}

export function routePushImportedTodayText(n, merged = 0) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  const text = count === 1 ? ROUTE_PUSH_IMPORTED_TODAY_ONE : ROUTE_PUSH_IMPORTED_TODAY.replace('{n}', String(count));
  return text + routePushMergedSuffix(merged);
}

export function routePushImportedOtherText(n, date, merged = 0) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  const dateText = String(date == null ? '' : date);
  const text = count === 1
    ? ROUTE_PUSH_IMPORTED_OTHER_ONE.replace('{date}', dateText)
    : ROUTE_PUSH_IMPORTED_OTHER.replace('{n}', String(count)).replace('{date}', dateText);
  return text + routePushMergedSuffix(merged);
}

export function routePushNewRouteText(date) {
  return ROUTE_PUSH_NEW_ROUTE.replace('{date}', String(date == null ? '' : date));
}

export function routePushNewRouteFinishedText(date) {
  return ROUTE_PUSH_NEW_ROUTE_FINISHED.replace('{date}', String(date == null ? '' : date));
}

export function optimizeWarningCounts(stops) {
  const pending = (stops || []).filter((s) => !s.status || s.status === 'pending');
  let pin = 0;
  let open = 0;
  let close = 0;
  let lunch = 0;
  for (const stop of pending) {
    if (stop.needsPin) pin++;
    const kind = String(stop.timeWindowKind || '');
    if (kind === 'early') open++;
    else if (kind === 'late') close++;
    else if (kind === 'avoid') lunch++;
  }
  return [
    countLine(pin, ROUTE_COPY.pinNeededOne, ROUTE_COPY.pinNeededMany),
    countLine(open, ROUTE_COPY.openHoursOne, ROUTE_COPY.openHoursMany),
    countLine(close, ROUTE_COPY.closeTimeOne, ROUTE_COPY.closeTimeMany),
    countLine(lunch, ROUTE_COPY.lunchOne, ROUTE_COPY.lunchMany)
  ].filter(Boolean).join(' ');
}
