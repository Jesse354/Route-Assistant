// User-facing copy for PR A scanner, search, photo, and zero-piece flows.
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

export const STOP_ACCOUNT_LABEL = 'Account #';
export const STOP_DETAIL_TITLE = 'Stop detail';

export const PHOTO_UNREADABLE = 'Couldn\'t read this photo. Try retaking it, or upload a JPG or PNG.';
export const PHOTO_ACCEPT_HINT = 'JPG, PNG, or WebP';
export const PHOTO_CHOOSE = 'Choose a JPG, PNG, or WebP photo.';

export const ZERO_PIECE_TITLE = 'No pieces entered';
export const ZERO_PIECE_BODY = 'This stop will be saved as Delivered with 0 pieces. If nothing was delivered, mark it Attempted instead.';
export const ZERO_PIECE_ATTEMPTED = 'Mark Attempted';
export const ZERO_PIECE_DELIVERED = 'Save as Delivered';
export const ZERO_PIECE_CANCEL = 'Cancel';

export function searchEmptyText(query) {
  return SEARCH_EMPTY.replace('{query}', String(query == null ? '' : query));
}

export function accountMismatchText(saved) {
  return SCAN_ACCOUNT_MISMATCH.replace('{saved}', String(saved == null ? '' : saved));
}
