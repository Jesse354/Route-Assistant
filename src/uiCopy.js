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
