// User-facing copy for PR A scanner, search, HEIC, and zero-piece flows.
// Placeholder pending Jesse's approval (Mary / UX). Keep every new string here.

export const SEARCH_PLACEHOLDER = 'Search name, account #, or address';
export const SEARCH_CLEAR = 'Clear';
export const SEARCH_EMPTY = 'No stops today match "{query}"';

export const SCAN_REVIEW_TITLE = 'Review scanned stops';
export const SCAN_REVIEW_HINT = 'Check each Account # before import. You can edit a misread number.';
export const SCAN_REVIEW_ACCOUNT_LABEL = 'Account #';
export const SCAN_REVIEW_STOP_LABEL = 'Stop Number';
export const SCAN_REVIEW_IMPORT = 'Import scanned stops';
export const SCAN_ACCOUNT_MISMATCH = 'Account number differs from last time: {saved} vs {scanned}';
export const SCAN_USE_SAVED_ACCOUNT = 'Use saved Account #';
export const SCAN_USE_SCANNED_ACCOUNT = 'Use scanned Account #';
export const SCAN_LOW_CONFIDENCE = 'Scanner was not sure about this Account #. Please check it.';
export const SCAN_DIGIT_COUNT = 'This Account # has a different digit count from the rest of the manifest.';

export const STOP_ACCOUNT_LABEL = 'Account #';
export const STOP_DETAIL_TITLE = 'Stop detail';

export const HEIC_UNREADABLE = 'This photo type can\'t be read. Try a JPG or a screenshot.';
export const PHOTO_ACCEPT_HINT = 'JPG, PNG, WebP, or HEIC';

export const ZERO_PIECE_TITLE = 'No pieces entered';
export const ZERO_PIECE_BODY = 'This stop will be saved as Delivered with 0 pieces. If nothing was delivered, mark it Attempted instead.';
export const ZERO_PIECE_ATTEMPTED = 'Mark Attempted';
export const ZERO_PIECE_DELIVERED = 'Save as Delivered';
export const ZERO_PIECE_CANCEL = 'Cancel';

export function searchEmptyText(query) {
  return SEARCH_EMPTY.replace('{query}', String(query == null ? '' : query));
}

export function accountMismatchText(saved, scanned) {
  return SCAN_ACCOUNT_MISMATCH
    .replace('{saved}', String(saved == null ? '' : saved))
    .replace('{scanned}', String(scanned == null ? '' : scanned));
}
