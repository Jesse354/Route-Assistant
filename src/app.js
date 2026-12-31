import {
  Store,
  todayKey,
  REMINDER_BUCKETS,
  makeUid,
  toNumOrNull,
  STOP_STATUS_LABELS,
  computeAutoBottleReturns,
  sumDeliveredPieces,
  normalizeAutoLockMinutes,
  autoLockDue,
  DEFAULT_AUTO_LOCK_MINUTES
} from './store.js';
import { parseStopList } from './importParser.js';
import { notesCapForStop, normalizeMergedStopFields, applyMergedNotesEdit } from './accountMerge.js';
import { optimizeRoadRoute, hasCoords } from './optimize.js';
import { buildDailyCsv, buildDailyXlsxBlob, csvCell } from './xlsxExport.js';
import { icon } from './icons.js';
import { sanitizeText } from './crypto.js';
import {
  formatStopDisplay,
  productLabel,
  sampleStopsForProfile,
  CULLIGAN_PRESET,
  CULLIGAN_TEST_PRESET_LABEL,
  CULLIGAN_TEST_CLIENT_NAME,
  returnsEnabled,
  normalizeProducts,
  BILLING_CADENCES,
  BILLING_TIERS,
  BILLING_CANCEL_NOTE,
  LIVE_VOICE_TOPUP_NOTE,
  DEFAULT_BILLING_PLAN,
  normalizeBillingPlan,
  billingPriceLabel,
  isLiveVoiceTier
} from './profile.js';
import {
  startLiveVoiceSession,
  teardownLiveVoice,
  liveVoiceIsActive,
  getLiveVoiceUiState,
  getLiveVoiceQuietMode,
  setLiveVoiceQuietMode,
  undoLastLiveVoiceAction,
  remainingLiveVoiceRatio,
  QUIET_MODE_HINT
} from './liveVoice.js';
import { parseProductList, parseProductFile } from './productImport.js';
import {
  abortAiRequest,
  aiErrorMessage,
  fetchAiHealth,
  parseVoiceMemo,
  scanManifestPhoto,
  validateImageDataUrl,
  AI_UNCONFIGURED_MESSAGE,
  AI_PROXY_BASE
} from './aiClient.js';
import {
  compressManifestImage,
  mergeManifestPageStops,
  scanProgressText,
  failedManifestPages,
  resetScanPages,
  MANIFEST_MAX_PAGES
} from './manifestScan.js';
import { parseQtyInput, qtyDisplayValue, normalizeQtyInputString, isBlankQtyValue } from './qtyInput.js';
import {
  NAV_APPS,
  NAV_APP_IDS,
  normalizeNavApp,
  detectNavPlatform,
  buildNavigationUrl,
  navigationAnchorAttrs,
  navigationLaunchKind,
  isSafeNavigationUrl,
  shouldTriggerAutoNavigate,
  autoNavigateTarget,
  autoNavigateBannerLabel,
  normalizeAutoNavigateNextStop
} from './navigation.js';
import { isAccountBypassEnabled } from './config.js';
import {
  applyPinToTarget,
  applySavedPinToStop,
  formatPinLabel,
  hasCustomPin,
  parseLocationPinInput,
  pinFromObject
} from './locationPin.js';
import {
  ROUTE_FILE_MAX_BYTES,
  mapRouteFileStopToScan,
  validatePastedRouteText,
  validateRouteFileText
} from './routeFile.js';
import {
  bytesToBase64Url,
  dropDerivedRoutePushKeys,
  formatPairingCode,
  generateRoutePushSecret,
  normalizeRoutePushSettings,
  pairingCodeDisplayGroups,
  rememberImportedMsgId,
  rememberDismissedPushId,
  pruneDismissedPushIds,
  dismissedPushHasMsgId,
  pushOpenFailureNeedsBanner,
  pushOpenFailureShouldAck,
  zeroBytes
} from './routePush.js';
import {
  ackRoutePushSlot,
  deleteRoutePushMailbox,
  deriveRoutePushKeys,
  fetchRoutePushSlots,
  openRoutePushSlot,
  registerRoutePushMailbox,
  ROUTE_PUSH_BACKOFF_MAX_MS,
  ROUTE_PUSH_POLL_MS
} from './routePushApp.js';
import {
  PAST_DUE_REVIEW_TITLE,
  flaggedPastDueStops,
  isPastDueStop,
  normalizePastDueReviewSettings,
  normalizePastDueThreshold,
  parseStopNoteDetails,
  pastDueReviewRows,
  structuredStopNotesHtml
} from './stopNotes.js';
import {
  SEARCH_PLACEHOLDER,
  SEARCH_CLEAR,
  SCAN_REVIEW_TITLE,
  SCAN_REVIEW_HINT,
  SCAN_REVIEW_ACCOUNT_LABEL,
  SCAN_REVIEW_STOP_LABEL,
  SCAN_REVIEW_IMPORT,
  SCAN_USE_SAVED_ACCOUNT,
  SCAN_USE_SCANNED_ACCOUNT,
  SCAN_LOW_CONFIDENCE,
  SCAN_DIGIT_COUNT,
  SCAN_DUPLICATE_ACCOUNT,
  STOP_ACCOUNT_LABEL,
  STOP_DETAIL_TITLE,
  PHOTO_CHOOSE,
  PHOTO_ACCEPT_HINT,
  searchEmptyText,
  accountMismatchText,
  ROUTE_COPY,
  optimizeWarningCounts,
  ROUTE_FILE_IMPORT,
  ROUTE_FILE_PASTE,
  ROUTE_FILE_PASTE_HINT,
  ROUTE_FILE_PASTE_IMPORT,
  ROUTE_FILE_PASTE_CANCEL,
  ROUTE_FILE_BAD,
  ROUTE_FILE_TOO_LARGE,
  ROUTE_FILE_REPLACE_CONFIRM,
  ROUTE_FILE_REPLACE_CANCEL,
  ROUTE_FILE_REPLACE_BLOCKED_OK,
  ROUTE_FILE_FINISHED_HINT,
  ROUTE_FILE_UNDO,
  routeFileImportedText,
  routeFileReplaceText,
  routeFileReplaceBlockedText,
  routeFileDateAskText,
  routeFileDateConfirmText,
  routeFileUserError,
  routePasteUserError,
  streetGroupingStatusText,
  ROUTE_PUSH_SECTION,
  ROUTE_PUSH_NOT_SET_UP,
  ROUTE_PUSH_SETUP,
  ROUTE_PUSH_STOP,
  ROUTE_PUSH_STOP_CONFIRM,
  ROUTE_PUSH_SHEET_HINT,
  ROUTE_PUSH_COPY,
  ROUTE_PUSH_DONE,
  ROUTE_PUSH_ONLY_ADAM,
  ROUTE_PUSH_DELETE_MSG,
  ROUTE_PUSH_SETUP_FAILED,
  ROUTE_PUSH_VIEW,
  ROUTE_PUSH_DISMISS,
  ROUTE_PUSH_REVIEW,
  ROUTE_PUSH_WAITING,
  ROUTE_PUSH_OPEN_FAILED,
  routePushPairedSinceText,
  routePushImportedTodayText,
  routePushImportedOtherText,
  routePushNewRouteText,
  routePushNewRouteFinishedText
} from './uiCopy.js';
import {
  asAccountNumber,
  collectSavedCustomerStops,
  finalizeClientManifestStops,
  flagScanReviewRows,
  isCulliganManifestProfile,
  parseManifestPeriod,
  prepareClientManifestStops
} from './scanMapping.js';
import {
  exactAccountMatchStops,
  filterStopsByQuery,
  highlightEscaped,
  historyEntryMatchesQuery
} from './search.js';
import { isLikelyManifestImage, MANIFEST_ACCEPT } from './manifestScan.js';

const TABS = ['route', 'history', 'reminders', 'settings'];
let currentTab = 'route';
let selectedDate = todayKey();
let showDone = true;
let historyQuery = '';
let historyDate = '';
let todaySearchQuery = '';
let todaySearchScrollY = 0;
let todaySearchHistoryPushed = false;
let todaySearchAutoOpened = '';
let optimizeStatus = '';
let optimizeStatusWarn = false;
let optimizeBusy = false;
let pinBuffer = '';
let pinError = '';
let lastActivity = Date.now();
let backgroundedAt = 0;
let autoLockTimer = null;
let voiceState = 'idle'; // idle | listening | processing
let voiceSession = null;
let scanState = emptyScanState();
let cameraStream = null;
let lastManifestFile = null;
let scanGeneration = 0;
let scanPageSeq = 0;
let authMode = 'signin'; // signin | create | migrate
let authError = '';
let setupStep = 1;
let setupDraft = null;
let intentionalPicker = false;
let adminUnlockOpen = false;
let adminUnlockMode = 'clear';
let adminUnlockError = '';
let adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
let teamCache = [];
let auditCache = [];
let teamAction = null;
let pendingBackup = null;
let intentionalPickerTimer = null;
let lockoutTimer = null;
const INTENTIONAL_PICKER_FAILSAFE_MS = 10000;
let productImportPreview = [];
let productImportWarnings = [];
let billingDraft = null;
let pastDueReviewState = null;
let liveVoiceQuota = { remainingSec: null, capSec: null };
let liveVoiceHintTimer = null;
let liveVoiceActionTimer = null;
let pendingRouteFile = null;
let routeFileUndo = null;
let pairingCodeMemory = '';
let routePushKeys = null;
let routePushPollTimer = null;
let routePushPollDueAt = 0;
let routePushBackoffMs = 0;
let routePushBusy = false;
let routePushNotices = [];
let routePushBanners = [];
let routePushWaiting = [];
let pendingRoutePush = null;

const $ = (sel, root = document) => root.querySelector(sel);
const view = () => $('#app-view');

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDate(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  if (!y) return key;
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
function fmtDateLong(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  if (!y) return key;
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

const state = () => Store.get();
const day = (create = false) => Store.getDay(selectedDate, create);
const stopsOf = () => (day() ? day().stops : []);
const itemTypes = () => state().settings.itemTypes;
const profile = () => {
  const p = { ...(state().profile || {}) };
  if (!p.clientId && typeof Store.activeClientId === 'function') p.clientId = Store.activeClientId() || '';
  if (!p.billingPlan && state().settings && state().settings.billingPlan) p.billingPlan = state().settings.billingPlan;
  return p;
};
const liveVoiceEligible = () => isLiveVoiceTier(profile().billingPlan?.tierId);
const useProducts = () => profile().useProductSpecifics === true;
const displayMode = () => profile().productDisplayMode || 'names';
const itemName = (id) => {
  const t = itemTypes().find((x) => x.id === id);
  return t ? productLabel(t, displayMode()) : id;
};
const itemByName = (name) => {
  const key = String(name || '').trim().toLowerCase();
  return itemTypes().find((t) => t.name.toLowerCase() === key || String(t.code || '').toLowerCase() === key) || null;
};

function makeStop(p) {
  const stopNumber = sanitizeText(String(p.stopNumber != null && p.stopNumber !== '' ? p.stopNumber : (p.code || '')), 48);
  const customerName = sanitizeText(p.customerName || p.name || '', 160);
  const stop = {
    id: makeUid('st'),
    stopNumber,
    code: stopNumber,
    customerName,
    name: customerName,
    address: sanitizeText(p.address || '', 240),
    notes: sanitizeText(p.notes || '', notesCapForStop(p)),
    accountNumber: sanitizeText(asAccountNumber(p.accountNumber || p.account || ''), 40),
    phone: sanitizeText(p.phone || '', 32),
    balance: sanitizeText(p.balance == null ? '' : String(p.balance), 24),
    billingPeriod: parseManifestPeriod(p, p.notes || ''),
    per: parseManifestPeriod(p, p.notes || ''),
    accountConfidence: p.accountConfidence === 'low' ? 'low' : (p.accountConfidence ? 'high' : undefined),
    mergedNoteGroups: Array.isArray(p.mergedNoteGroups) ? p.mergedNoteGroups : undefined,
    mergedStopNumbers: Array.isArray(p.mergedStopNumbers) ? p.mergedStopNumbers : undefined,
    pieces: Number.isFinite(Number(p.pieces)) ? Math.trunc(Number(p.pieces)) : undefined,
    qty: Number.isFinite(Number(p.qty != null ? p.qty : p.quantity)) ? Math.trunc(Number(p.qty != null ? p.qty : p.quantity)) : undefined,
    pastDueKept: false,
    tags: (Array.isArray(p.tags) && p.tags.length ? p.tags : (Array.isArray(p.products) ? p.products : [])).map((t) => sanitizeText(t, 60)).filter(Boolean),
    willCall: !!p.willCall,
    lat: toNumOrNull(p.lat),
    lng: toNumOrNull(p.lng),
    pinSet: p.pinSet === true || p.hasCustomPin === true,
    hasCustomPin: p.hasCustomPin === true || p.pinSet === true,
    locationPin: p.locationPin && typeof p.locationPin === 'object' ? { lat: p.locationPin.lat, lng: p.locationPin.lng } : undefined,
    pinSource: p.pinSource === 'route-file' ? 'route-file' : undefined,
    status: 'pending',
    statusAt: null,
    counts: {},
    bottleReturns: 0,
    productCodes: Array.isArray(p.productCodes) ? p.productCodes.map((code) => sanitizeText(String(code), 60)).filter(Boolean) : undefined,
    bottleReturnsManuallyEdited: false,
    logNote: ''
  };
  return normalizeMergedStopFields(stop);
}

function defaultSetupDraft() {
  return {
    username: '',
    passphrase: '',
    confirm: '',
    clientName: '',
    useProductSpecifics: null,
    productDisplayMode: 'names',
    products: [],
    billingPlan: { ...DEFAULT_BILLING_PLAN },
    isTestProfile: false,
    clientPreset: ''
  };
}

function dayTotals(date) {
  const d = state().days[date];
  const stops = d ? d.stops : [];
  const counts = {};
  let pieces = 0;
  let bottleReturns = 0;
  for (const s of stops) {
    if (s.status !== 'done') continue;
    for (const [id, n] of Object.entries(s.counts || {})) {
      const v = Number(n) || 0;
      if (!v) continue;
      counts[id] = (counts[id] || 0) + v;
    }
    pieces += sumDeliveredPieces(s.counts, itemTypes());
    bottleReturns += Number(s.bottleReturns) || 0;
  }
  return {
    counts,
    pieces,
    bottleReturns,
    done: stops.filter((s) => s.status === 'done').length,
    attempted: stops.filter((s) => s.status === 'attempted').length,
    skipped: stops.filter((s) => s.status === 'skipped').length,
    pending: stops.filter((s) => s.status === 'pending').length,
    total: stops.length
  };
}

function countsText(counts) {
  return Object.entries(counts || {}).filter(([, n]) => Number(n) > 0).map(([id, n]) => itemName(id) + ' ' + n).join(', ');
}

const PHASE_ORDER = { before: 0, started: 1, returned: 2, clockedout: 3 };
const BUCKET_DUE_AT = { start: 0, return: 2, clockout: 3, custom: 0 };
const bucketLabel = (b) => (REMINDER_BUCKETS.find(([k]) => k === b) || [b, b])[1];
function reminderDone(r, date) { return !!(r.doneOn && r.doneOn[date]); }

function dueReminders(date) {
  const d = state().days[date];
  const phase = d ? d.phase : 'before';
  return state().reminders.filter((r) => {
    if (reminderDone(r, date)) return false;
    if (r.bucket === 'custom') return !r.dueDate || r.dueDate <= date;
    if (date !== todayKey() && date !== selectedDate) return false;
    return PHASE_ORDER[phase] >= BUCKET_DUE_AT[r.bucket];
  });
}

function paintStaticIcons() {
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon, 22);
  });
  const fab = $('#voice-fab');
  if (fab) fab.innerHTML = icon('mic', 26);
  const lockBtn = $('#lock-now-btn');
  if (lockBtn) lockBtn.innerHTML = icon('lock', 18);
}

function applyPrivacyBlur(on) {
  const enabled = state().settings.security && state().settings.security.privacyBlur !== false;
  document.body.classList.toggle('privacy-blur', !!(on && (enabled || Store.isLocked())));
  refreshAutoNavBannerLabel();
}

function renderLockScreen() {
  const root = $('#lock-root');
  if (!Store.isLocked() || Store.needsLogin()) {
    root.innerHTML = '';
    document.body.classList.remove('app-locked');
    const lockBtn = $('#lock-now-btn');
    if (lockBtn) lockBtn.hidden = Store.needsLogin() || Store.isLocalTestSession();
    return;
  }
  if (Store.isLocalTestSession()) {
    root.innerHTML = '';
    document.body.classList.remove('app-locked');
    const lockBtn = $('#lock-now-btn');
    if (lockBtn) lockBtn.hidden = true;
    return;
  }
  document.body.classList.add('app-locked');
  applyPrivacyBlur(true);
  const signOutBtn = '<button type="button" class="btn ghost block mt-10" data-action="lock-sign-out">Sign out</button>' +
    '<button type="button" class="btn outline block mt-8" data-action="admin-unlock-open">Admin Unlock</button>' +
    (adminUnlockOpen ? adminUnlockFormHtml() : '');
  if (Store.hasPin()) {
    const dots = Array.from({ length: Math.max(4, pinBuffer.length) }, (_, i) =>
      '<span class="pin-dot' + (i < pinBuffer.length ? ' filled' : '') + '"></span>'
    ).join('');
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'];
    root.innerHTML = '<div class="lock-screen" role="dialog" aria-modal="true" aria-labelledby="lock-title">' +
      '<div>' + icon('lock', 36) + '</div>' +
      '<h2 id="lock-title">Route Assistant</h2>' +
      '<p class="muted">Enter your PIN to unlock route data.</p>' +
      '<div class="pin-dots" aria-hidden="true">' + dots + '</div>' +
      (pinError ? '<p class="danger-text">' + esc(pinError) + '</p>' : '') +
      '<div class="pin-pad">' + keys.map((k) =>
        '<button type="button" class="pin-key" data-action="pin-key" data-key="' + k + '">' + k + '</button>'
      ).join('') + '</div>' + signOutBtn + '</div>';
  } else {
    root.innerHTML = '<div class="lock-screen" role="dialog" aria-modal="true" aria-labelledby="lock-title">' +
      '<div>' + icon('lock', 36) + '</div>' +
      '<h2 id="lock-title">Route Assistant</h2>' +
      '<p class="muted">Enter your password to unlock route data.</p>' +
      '<label for="unlock-pass">Password</label><input id="unlock-pass" type="password" autocomplete="current-password" />' +
      (pinError ? '<p class="danger-text">' + esc(pinError) + '</p>' : '') +
      '<button type="button" class="btn block mt-10" data-action="unlock-passphrase">Unlock with password</button>' +
      signOutBtn + '</div>';
  }
  scheduleLockoutCountdown();
}

function disarmIntentionalPicker() {
  intentionalPicker = false;
  if (intentionalPickerTimer) {
    clearTimeout(intentionalPickerTimer);
    intentionalPickerTimer = null;
  }
}

function armIntentionalPicker() {
  intentionalPicker = true;
  if (intentionalPickerTimer) clearTimeout(intentionalPickerTimer);
  intentionalPickerTimer = setTimeout(() => {
    intentionalPicker = false;
    intentionalPickerTimer = null;
  }, INTENTIONAL_PICKER_FAILSAFE_MS);
}

async function lockScreenLockoutRemainingMs() {
  if (!Store.isLocked()) return 0;
  return Store.lockScreenLockoutRemainingMs();
}

function scheduleLockoutCountdown() {
  clearInterval(lockoutTimer);
  lockScreenLockoutRemainingMs().then((remaining) => {
    if (remaining > 0 && !pinError) {
      pinError = 'Too many attempts. Try again in ' + Math.ceil(remaining / 1000) + 's.';
      const err = document.querySelector('#lock-root .danger-text');
      if (err) err.textContent = pinError;
      else renderLockScreen();
    }
    if (remaining <= 0) return;
    lockoutTimer = setInterval(() => {
      lockScreenLockoutRemainingMs().then((left) => {
        if (!Store.isLocked()) {
          clearInterval(lockoutTimer);
          return;
        }
        if (left <= 0) {
          pinError = '';
          clearInterval(lockoutTimer);
          renderLockScreen();
          return;
        }
        pinError = 'Too many attempts. Try again in ' + Math.ceil(left / 1000) + 's.';
        const err = document.querySelector('#lock-root .danger-text');
        if (err) err.textContent = pinError;
      }).catch(() => {});
    }, 250);
  }).catch(() => {});
}

function setChromeVisible(on) {
  const nav = document.querySelector('.bottom-nav');
  const fab = $('#voice-fab');
  const logoutBtn = $('#logout-btn');
  if (nav) nav.hidden = !on;
  if (fab) fab.hidden = !on || Store.isLocked();
  if (logoutBtn) logoutBtn.hidden = !on || Store.isLocalTestSession();
  const lockBtn = $('#lock-now-btn');
  if (lockBtn) lockBtn.hidden = !on || Store.needsLogin() || Store.isLocalTestSession();
  if (!on) {
    const bar = $('#live-voice-bar');
    if (bar) { bar.hidden = true; bar.innerHTML = ''; }
    hideQuietModeHint();
  }
}

function adminUnlockFormHtml() {
  return '<div class="notice mt-8" id="admin-unlock-form">' +
    '<p class="muted small">A client admin can clear a lockout or set a temporary password. This cannot open another client\'s data.</p>' +
    '<label for="admin-target">Locked-out username</label><input id="admin-target" autocomplete="off" value="' + esc(adminUnlockDraft.target) + '" />' +
    '<label for="admin-username">Admin username</label><input id="admin-username" autocomplete="username" value="' + esc(adminUnlockDraft.username) + '" />' +
    '<label for="admin-pass">Admin password</label><input id="admin-pass" type="password" autocomplete="current-password" value="' + esc(adminUnlockDraft.pass) + '" />' +
    '<label for="admin-temp-pass">Temporary password (reset only, 8+ characters)</label><input id="admin-temp-pass" type="password" minlength="8" value="' + esc(adminUnlockDraft.temp) + '" />' +
    (adminUnlockError ? '<p class="danger-text">' + esc(adminUnlockError) + '</p>' : '') +
    '<div class="grid-2 mt-8"><button class="btn" data-action="admin-clear-lockout">Clear lockout</button>' +
    '<button class="btn ghost" data-action="admin-reset-pass">Reset password</button></div>' +
    '<button class="btn ghost block mt-8" data-action="admin-unlock-close">Cancel</button></div>';
}

function renderAuthScreen() {
  const root = $('#auth-root');
  document.body.classList.add('auth-open');
  setChromeVisible(false);
  view().innerHTML = '';
  $('#reminder-banner').hidden = true;
  const legacy = Store.hasLegacyV1Data();
  if (!setupDraft) setupDraft = defaultSetupDraft();
  let html = '<div class="auth-screen" role="dialog" aria-labelledby="auth-title">';
  html += '<h2 id="auth-title">Route Assistant</h2>';
  html += '<p class="muted">Sign in to a client account. Each client stays encrypted and isolated on this device.</p>';
  if (legacy && authMode !== 'migrate') {
    html += '<div class="notice">Existing route data from the previous version was found. You can migrate it into a <b>' + esc(CULLIGAN_TEST_CLIENT_NAME) + '</b> account so nothing is lost.</div>';
    html += '<button class="btn block mt-8" data-action="auth-migrate">Migrate existing data</button>';
  }
  html += '<div class="grid-2 mt-10">' +
    '<button class="btn ' + (authMode === 'signin' ? '' : 'ghost') + '" data-action="auth-mode" data-mode="signin">Sign In</button>' +
    '<button class="btn ' + (authMode === 'create' || authMode === 'migrate' ? '' : 'ghost') + '" data-action="auth-mode" data-mode="create">Create Account</button>' +
  '</div>';
  if (authError) html += '<p class="danger-text mt-8">' + esc(authError) + '</p>';

  if (authMode === 'signin') {
    html += '<label for="auth-username">Username</label><input id="auth-username" autocomplete="username" />' +
      '<label for="auth-pass">Password</label><input id="auth-pass" type="password" autocomplete="current-password" />' +
      '<p class="muted small">Existing accounts can sign in with their current password. New passwords require at least 8 characters. Optional quick-unlock PINs require 4+ digits.</p>' +
      '<button class="btn block mt-10" data-action="auth-signin">Sign In</button>' +
      '<button class="btn outline block mt-8" data-action="admin-unlock-open">Admin Unlock</button>' +
      (adminUnlockOpen ? adminUnlockFormHtml() : '');
  } else if (authMode === 'migrate') {
    html += '<p class="muted small mt-8">Create a ' + esc(CULLIGAN_TEST_CLIENT_NAME) + ' login. Your existing stops, history, and settings will move into that isolated account.</p>' +
      '<label for="auth-username">Username</label><input id="auth-username" autocomplete="username" />' +
      '<label for="auth-pass">Password</label><input id="auth-pass" type="password" minlength="8" autocomplete="new-password" />' +
      '<label for="auth-confirm">Confirm password</label><input id="auth-confirm" type="password" minlength="8" autocomplete="new-password" />' +
      '<p class="muted small">Password (8+ characters). Optional quick-unlock PINs require 4+ digits.</p>' +
      (legacyNeedsPin() ? '<label for="auth-legacy-pin">Previous PIN</label><input id="auth-legacy-pin" type="password" inputmode="numeric" />' : '') +
      '<button class="btn block mt-10" data-action="auth-migrate-save">Migrate into ' + esc(CULLIGAN_TEST_CLIENT_NAME) + '</button>';
  } else {
    html += renderSetupSteps();
  }
  html += '</div>';
  root.innerHTML = html;
}

function legacyNeedsPin() {
  try { return !!localStorage.getItem('route-assistant_pin_meta_v1'); } catch (_) { return false; }
}

function renderSetupSteps() {
  const d = setupDraft;
  let html = '<p class="muted small mt-8">Step ' + setupStep + ' of 3</p>';
  if (setupStep === 1) {
    html += '<label for="auth-username">Username</label><input id="auth-username" value="' + esc(d.username) + '" autocomplete="username" />' +
      '<label for="auth-pass">Password</label><input id="auth-pass" type="password" minlength="8" value="' + esc(d.passphrase) + '" autocomplete="new-password" />' +
      '<label for="auth-confirm">Confirm password</label><input id="auth-confirm" type="password" minlength="8" value="' + esc(d.confirm) + '" autocomplete="new-password" />' +
      '<p class="muted small">Password (8+ characters). Optional quick-unlock PINs require 4+ digits.</p>' +
      '<label for="auth-client">Client name</label><input id="auth-client" value="' + esc(d.clientName) + '" placeholder="e.g. FedEx" />' +
      '<button class="btn outline block mt-8" data-action="load-culligan-preset">' + esc(CULLIGAN_TEST_PRESET_LABEL) + '</button>' +
      '<p class="muted small">The Culligan preset is a testing profile with sample products and a default billing plan. It contains zero customer data.</p>' +
      '<button class="btn block mt-10" data-action="setup-next">Continue</button>';
  } else if (setupStep === 2) {
    html += '<p><b>Track product specifics?</b></p>' +
      '<div class="grid-2"><button class="btn ' + (d.useProductSpecifics === true ? '' : 'ghost') + '" data-action="setup-products" data-yes="1">Yes</button>' +
      '<button class="btn ' + (d.useProductSpecifics === false ? '' : 'ghost') + '" data-action="setup-products" data-yes="0">No</button></div>';
    if (d.useProductSpecifics === true) {
      html += '<label for="setup-display">Product display mode</label><select id="setup-display">' +
        ['names', 'codes', 'both'].map((m) => '<option value="' + m + '"' + (d.productDisplayMode === m ? ' selected' : '') + '>' + m + '</option>').join('') + '</select>';
      html += '<div id="setup-product-list">';
      (d.products || []).forEach((p, i) => {
        html += '<div class="product-edit-row"><input data-setup-code="' + i + '" placeholder="Code" value="' + esc(p.code || '') + '" />' +
          '<input data-setup-name="' + i + '" placeholder="Name" value="' + esc(p.name || '') + '" />' +
          '<label class="check-row"><input type="checkbox" data-setup-returns="' + i + '"' + (p.trackReturns ? ' checked' : '') + ' /> Track returns (e.g. bottle returns)</label>' +
          '<button class="btn ghost sm" data-action="setup-remove-product" data-idx="' + i + '">Remove</button></div>';
      });
      html += '</div><button class="btn ghost sm mt-8" data-action="setup-add-product">+ Add product</button>' +
        '<button class="btn outline sm mt-8" data-action="load-culligan-preset">' + esc(CULLIGAN_TEST_PRESET_LABEL) + '</button>' +
        '<label for="setup-paste">Paste product lines</label><textarea id="setup-paste" placeholder="code,name or one product per line"></textarea>' +
        '<label class="btn ghost block mt-8">Upload CSV / TSV / .xlsx<input type="file" id="setup-product-file" accept=".csv,.tsv,.txt,.xlsx,text/*" hidden /></label>' +
        '<button class="btn ghost sm mt-8" data-action="setup-preview-paste">Preview pasted products</button>';
      if (productImportPreview.length) {
        html += '<div class="notice mt-8"><b>Preview (' + productImportPreview.length + ')</b><ul>' +
          productImportPreview.map((p) => '<li>' + esc((p.code ? p.code + ' — ' : '') + p.name) + (p.trackReturns ? ' · returns' : '') + '</li>').join('') +
          '</ul>' + (productImportWarnings.length ? '<p class="muted small">' + esc(productImportWarnings.join(' ')) + '</p>' : '') +
          '<button class="btn sm mt-8" data-action="setup-apply-preview">Save previewed products</button></div>';
      }
    }
    html += '<div class="grid-2 mt-10"><button class="btn ghost" data-action="setup-back">Back</button><button class="btn" data-action="setup-next">Continue</button></div>';
  } else {
    html += '<h2>Client Billing Schedule</h2>' +
      billingScheduleHtml(d.billingPlan, { prefix: 'setup-', editable: true });
    html += '<div class="grid-2 mt-10"><button class="btn ghost" data-action="setup-back">Back</button><button class="btn" data-action="setup-finish">Create account</button></div>';
  }
  return html;
}

function render() {
  paintStaticIcons();
  renderLockScreen();
  if (Store.needsLogin() && !isAccountBypassEnabled()) {
    $('#lock-root').innerHTML = '';
    renderAuthScreen();
    return;
  }
  if (Store.needsLogin() && isAccountBypassEnabled()) {
    $('#lock-root').innerHTML = '';
    const authRoot = $('#auth-root');
    if (authRoot) authRoot.innerHTML = '';
    view().innerHTML = '<div class="card"><p class="muted">Local Test Mode could not open this session. Reload the app to try again.</p></div>';
    return;
  }
  document.body.classList.remove('auth-open');
  const authRoot = $('#auth-root');
  if (authRoot) authRoot.innerHTML = '';
  if (Store.isLocked()) {
    view().innerHTML = '';
    $('#reminder-banner').hidden = true;
    hideAutoNavBanner();
    setChromeVisible(false);
    return;
  }
  if (Store.mustChangePassphrase() && !Store.isLocalTestSession()) {
    view().innerHTML = '<div class="card"><h2>Set a new password</h2>' +
      '<p class="muted small">An admin reset this account. Choose a new password of at least 8 characters. Your encrypted stops stay intact.</p>' +
      '<label for="temp-pass">Temporary password</label><input id="temp-pass" type="password" autocomplete="current-password" />' +
      '<label for="new-pass">New password</label><input id="new-pass" type="password" minlength="8" autocomplete="new-password" />' +
      '<label for="new-pass-confirm">Confirm password</label><input id="new-pass-confirm" type="password" minlength="8" autocomplete="new-password" />' +
      '<button class="btn block mt-10" data-action="force-passphrase">Save password</button></div>';
    setChromeVisible(false);
    return;
  }
  setChromeVisible(true);
  if (!document.hidden) applyPrivacyBlur(false);
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === currentTab));
  const client = profile().clientName || 'Route Assistant';
  const appName = $('#topbar-app-name');
  if (appName) appName.textContent = client;
  $('#topbar-sub').textContent = (profile().isTestProfile ? 'Testing profile · ' : '') + fmtDateLong(selectedDate);
  updateNetStatus();
  renderBanner();
  const v = view();
  if (currentTab === 'route') v.innerHTML = renderRoute();
  else if (currentTab === 'history') v.innerHTML = renderHistory();
  else if (currentTab === 'reminders') v.innerHTML = renderReminders();
  else {
    v.innerHTML = renderSettings();
    if (Store.isAdmin()) {
      Promise.all([Store.listTeam(), Store.readAuditLog()]).then(([team, audit]) => {
        teamCache = team;
        auditCache = audit;
        const busy = $('#team-username') && $('#team-username').value;
        if (!busy && currentTab === 'settings' && Store.isSignedIn()) view().innerHTML = renderSettings();
      }).catch(() => {});
    }
  }
  document.querySelectorAll('[data-progress]').forEach((el) => {
    el.style.width = (el.getAttribute('data-progress') || '0') + '%';
  });
  updateVoiceUi();
  renderLiveVoiceChrome();
}

function updateNetStatus() {
  const el = $('#net-status');
  const online = navigator.onLine !== false;
  el.textContent = online ? 'Offline-Ready' : 'Offline Mode';
  el.classList.toggle('offline', !online);
}

function renderBanner() {
  const due = dueReminders(todayKey());
  const b = $('#reminder-banner');
  const badge = $('#nav-reminder-badge');
  if (due.length) {
    b.hidden = false;
    b.innerHTML = '<span>' + due.length + ' reminder' + (due.length > 1 ? 's' : '') + ' due: ' + esc(due[0].text) + (due.length > 1 ? ' +' + (due.length - 1) + ' more' : '') + '</span><span aria-hidden="true">&rsaquo;</span>';
    badge.hidden = false;
    badge.textContent = String(due.length);
  } else {
    b.hidden = true;
    badge.hidden = true;
  }
}

function statusBadge(s) {
  if (s.status === 'done') return '<span class="badge done">Delivered ' + esc(fmtTime(s.statusAt)) + '</span>';
  if (s.status === 'attempted') return '<span class="badge attempted">Attempted ' + esc(fmtTime(s.statusAt)) + '</span>';
  if (s.status === 'skipped') return '<span class="badge skipped">Skipped ' + esc(fmtTime(s.statusAt)) + '</span>';
  return '';
}

function preferredNavApp() {
  return normalizeNavApp(state().settings && state().settings.preferredNavApp);
}

function autoNavigateNextStopEnabled() {
  return normalizeAutoNavigateNextStop(state().settings && state().settings.autoNavigateNextStop);
}

let autoNavBannerStop = null;

function hideAutoNavBanner() {
  autoNavBannerStop = null;
  document.body.classList.remove('auto-nav-banner-open');
  const el = $('#auto-nav-banner');
  if (!el) return;
  el.hidden = true;
  el.replaceChildren();
}

function refreshAutoNavBannerLabel() {
  const el = $('#auto-nav-banner');
  const link = el && el.querySelector('.auto-nav-banner-go');
  if (!link || !autoNavBannerStop) return;
  link.textContent = autoNavigateBannerLabel(autoNavBannerStop, {
    privacyBlurred: document.body.classList.contains('privacy-blur')
  });
}

function showAutoNavBanner(stop, url) {
  const el = $('#auto-nav-banner');
  const attrs = navigationAnchorAttrs(url);
  if (!el || !stop || !attrs || !isSafeNavigationUrl(attrs.href)) {
    hideAutoNavBanner();
    return;
  }
  autoNavBannerStop = stop;
  el.hidden = false;
  document.body.classList.add('auto-nav-banner-open');
  el.replaceChildren();
  const link = document.createElement('a');
  link.className = 'auto-nav-banner-go';
  link.href = attrs.href;
  if (attrs.target) link.target = attrs.target;
  link.rel = 'noopener noreferrer';
  link.dataset.action = 'auto-nav-go';
  link.textContent = autoNavigateBannerLabel(stop, {
    privacyBlurred: document.body.classList.contains('privacy-blur')
  });
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'auto-nav-banner-dismiss';
  dismiss.dataset.action = 'dismiss-auto-nav';
  dismiss.setAttribute('aria-label', 'Dismiss navigation prompt');
  dismiss.textContent = '✕';
  el.append(link, dismiss);
}

function handoffCustomSchemeNavigation(url) {
  let link = null;
  try {
    link = document.createElement('a');
    link.href = url;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    return true;
  } catch (_) {
    try {
      window.location.assign(url);
      return true;
    } catch (_) {
      return false;
    }
  } finally {
    if (link && link.parentNode) link.parentNode.removeChild(link);
  }
}

function tryLaunchNavigation(url, { userGesture = false } = {}) {
  const kind = navigationLaunchKind(url, { userGesture });
  if (kind === 'blocked' || kind === 'defer') return false;
  if (kind === 'same-window') return handoffCustomSchemeNavigation(url);
  try {
    // https:// only. Chrome returns null for
    // window.open(url, '_blank', 'noopener,noreferrer') even when the tab opens,
    // so a blocked popup cannot be told apart from success. Open without that
    // feature string, then sever opener. Custom schemes never reach this call.
    const win = window.open(url, '_blank');
    if (!win) return false;
    try { win.opener = null; } catch (_) {}
    return true;
  } catch (_) {
    return false;
  }
}

function maybeAutoNavigateAfterCompletion(previousStatus, nextStatus, { userGesture = false } = {}) {
  hideAutoNavBanner();
  if (!shouldTriggerAutoNavigate({
    previousStatus,
    nextStatus,
    enabled: autoNavigateNextStopEnabled(),
    signedIn: Store.isSignedIn(),
    locked: Store.isLocked() || Store.needsLogin()
  })) return;
  const dayState = Store.getDay(selectedDate, false);
  const next = autoNavigateTarget(dayState && dayState.stops);
  if (!next) return;
  const url = buildNavigationUrl(next, preferredNavApp(), detectNavPlatform());
  if (!url || !isSafeNavigationUrl(url)) return;
  if (tryLaunchNavigation(url, { userGesture })) return;
  showAutoNavBanner(next, url);
}

function navigateButtonHtml(stop) {
  const url = buildNavigationUrl(stop, preferredNavApp(), detectNavPlatform());
  const attrs = navigationAnchorAttrs(url);
  if (!attrs) return '';
  return '<a class="btn outline stop-navigate" href="' + esc(attrs.href) + '"' +
    (attrs.target ? ' target="_blank"' : '') +
    ' rel="noopener noreferrer">Navigate</a>';
}

function pastDueReviewSettings() {
  return normalizePastDueReviewSettings(state().settings && state().settings.pastDueReview, profile());
}

function stopNotesHtml(stop) {
  const review = pastDueReviewSettings();
  return structuredStopNotesHtml(stop, {
    esc,
    pastDueEnabled: review.enabled,
    threshold: review.threshold
  });
}

function pastDueBadgeHtml(stop) {
  const review = pastDueReviewSettings();
  if (!review.enabled || !stop || stop.status === 'skipped') return '';
  if (!isPastDueStop(stop, review.threshold)) return '';
  const details = parseStopNoteDetails(stop);
  return '<span class="badge past-due">' + esc(details.periodLabel || 'Past due') + '</span>';
}

function highlightField(text) {
  return todaySearchQuery ? highlightEscaped(text, todaySearchQuery, esc) : esc(text);
}

function stopCard(s, idx, isNext, total) {
  const cls = ['stop', s.status === 'done' ? 'done' : '', s.status === 'attempted' ? 'attempted' : '', s.status === 'skipped' ? 'skipped' : '', isNext ? 'next' : ''].filter(Boolean).join(' ');
  const maps = s.address ? highlightField(s.address) : '<span class="muted">No address</span>';
  const tags = (s.tags || []).map((t) => '<span class="chip tag">' + esc(t) + '</span>').join('');
  let logged = '';
  if (s.status === 'done') {
    const bits = useProducts()
      ? [countsText(s.counts), s.bottleReturns ? ('Returns ' + s.bottleReturns) : '', s.logNote].filter(Boolean)
      : [s.logNote].filter(Boolean);
    if (bits.length) logged = '<div class="stop-meta">Logged: ' + esc(bits.join(' · ')) + '</div>';
  } else if (s.logNote) {
    logged = '<div class="stop-meta">Note: ' + esc(s.logNote) + '</div>';
  }
  const pending = s.status === 'pending';
  const actions = pending
    ? '<button class="btn success" data-action="complete" data-id="' + s.id + '">Complete</button>' +
      '<button class="btn attempted" data-action="attempted" data-id="' + s.id + '">Attempted</button>' +
      '<button class="btn ghost" data-action="skip" data-id="' + s.id + '">Skip</button>'
    : '<button class="btn ghost" data-action="undo" data-id="' + s.id + '">Undo</button>' +
      (s.status === 'done' ? '<button class="btn ghost" data-action="complete" data-id="' + s.id + '">Edit counts</button>' : '');
  return '<article class="' + cls + '" data-stop-id="' + s.id + '" draggable="false">' +
    '<div class="stop-num" aria-label="Stop ' + (idx + 1) + '">' + (idx + 1) + '</div>' +
    '<div class="stop-body" data-action="open-stop-detail" data-id="' + s.id + '">' +
      '<div class="stop-name">' + highlightField(formatStopDisplay(s)) +
        (s.willCall ? '<span class="badge willcall">Will Call</span>' : '') + (isNext ? '<span class="badge next">Next</span>' : '') +
        (hasCustomPin(s) ? '<span class="badge pin">Pin</span>' : '') + (s.needsPin ? '<span class="badge pin-needed">' + esc(ROUTE_COPY.pinNeededBadge) + '</span>' : '') + pastDueBadgeHtml(s) + statusBadge(s) + '</div>' +
      '<div class="stop-address">' + maps + '</div>' +
      (s.needsPin ? '<div class="stop-meta warn-text">' + esc(ROUTE_COPY.pinNeededHint) + '</div>' : '') +
      (s.timeWindowWarning ? '<div class="stop-meta warn-text">' + esc(s.timeWindowWarning) + '</div>' : '') +
      stopNotesHtml(s) +
      (tags ? '<div class="chips">' + tags + '</div>' : '') +
      logged +
    '</div>' +
    '<div class="stop-side">' +
      '<button class="drag-handle" data-drag="' + s.id + '" aria-label="Drag to reorder" title="Drag to reorder">' + icon('grip', 18) + '</button>' +
      '<button class="btn ghost sm icon" data-action="move-up" data-id="' + s.id + '" aria-label="Move up"' + (idx === 0 ? ' disabled' : '') + '>&#9650;</button>' +
      '<button class="btn ghost sm icon" data-action="move-down" data-id="' + s.id + '" aria-label="Move down"' + (idx === total - 1 ? ' disabled' : '') + '>&#9660;</button>' +
    '</div>' +
    '<div class="stop-actions">' + navigateButtonHtml(s) + actions +
      '<button class="btn ghost icon" data-action="edit-stop" data-id="' + s.id + '" aria-label="Edit stop">Edit</button>' +
    '</div>' +
  '</article>';
}

function renderRoute() {
  const d = day();
  const stops = d ? d.stops : [];
  const t = dayTotals(selectedDate);
  const nextIdx = stops.findIndex((s) => s.status === 'pending');
  const chips = useProducts() ? Object.entries(t.counts).map(([id, n]) => '<span class="chip">' + esc(itemName(id)) + ': <b>' + n + '</b></span>').join('') : '';
  const handled = t.done + t.attempted + t.skipped;
  const pct = t.total ? Math.round((handled / t.total) * 100) : 0;
  let html = '<div class="card">' +
    '<div class="row"><label for="route-date" class="m-0">Route date</label>' +
    '<input type="date" id="route-date" value="' + esc(selectedDate) + '" class="w-auto" /></div>' +
    '<div class="summary mt-10">' +
      '<div class="stat"><b>' + t.done + '/' + t.total + '</b><span>Delivered</span></div>' +
      (useProducts() ? '<div class="stat"><b>' + t.pieces + '</b><span>Total pieces</span></div>' : '<div class="stat"><b>' + t.pending + '</b><span>Pending</span></div>') +
      '<div class="stat"><b>' + t.attempted + '</b><span>Attempted</span></div>' +
    '</div>' +
    '<div class="summary mt-8">' +
      '<div class="stat"><b>' + t.skipped + '</b><span>Skipped</span></div>' +
      (useProducts() ? '<div class="stat"><b>' + t.bottleReturns + '</b><span>Bottle returns</span></div>' : '<div class="stat"><b>' + handled + '</b><span>Handled</span></div>') +
      '<div class="stat"><b>' + t.pending + '</b><span>Pending</span></div>' +
    '</div>' +
    (chips ? '<div class="chips">' + chips + (t.bottleReturns ? '<span class="chip returns">Bottle returns: <b>' + t.bottleReturns + '</b></span>' : '') + '</div>' : (useProducts() && t.bottleReturns ? '<div class="chips"><span class="chip returns">Bottle returns: <b>' + t.bottleReturns + '</b></span></div>' : '')) +
    '<div class="progress" aria-hidden="true"><div data-progress="' + pct + '"></div></div>' +
  '</div>';

  html += liveVoiceStartHtml();

  html += '<div class="grid-2 mb-8">' +
    '<button class="btn" data-action="add-stop">+ Add Stop</button>' +
    '<button class="btn ghost" data-action="paste-route">' + esc(ROUTE_FILE_PASTE) + '</button>' +
  '</div>' +
  (dayHasFinishedStops(stops) ? '<p class="muted small mb-8">' + esc(ROUTE_FILE_FINISHED_HINT) + '</p>' : '') +
  routePushWaitingHtml() +
  '<div class="grid-2 mb-8">' +
    '<button class="btn ghost" data-action="scan-manifest">Scan Manifest</button>' +
    '<button class="btn ghost" data-action="more-route">More&hellip;</button>' +
  '</div>' +
  '<div class="grid-2 mb-12">' +
    '<button class="btn accent" data-action="optimize"' + (t.pending < 2 || optimizeBusy ? ' disabled' : '') + '>' + (optimizeBusy ? 'Optimizing…' : 'Optimize Order') + '</button>' +
    '<button class="btn ghost" data-action="undo-optimize"' + (!Store.canUndoOptimize(selectedDate) ? ' disabled' : '') + '>Undo Optimize</button>' +
  '</div>';
  if (optimizeStatus) html += '<div class="notice' + (optimizeStatusWarn ? ' warn' : '') + '" role="status">' + esc(optimizeStatus) + '</div>';
  html += routePushNoticeHtml();
  if (routeFileUndo && routeFileUndo.date === selectedDate && !dayHasFinishedStops(stops)) {
    html += '<div class="notice" role="status">' + esc(routeFileUndo.notice || '') +
      ' <button class="btn ghost sm" data-action="undo-route-file">' + esc(ROUTE_FILE_UNDO) + '</button></div>';
  }

  if (!stops.length) {
    html += '<div class="card empty"><div class="big">&#128666;</div><h2>No stops yet</h2>' +
      '<p class="muted">Add stops one at a time, paste your day\'s list, or scan a paper manifest.</p>' +
      '<button class="btn block" data-action="paste-route">' + esc(ROUTE_FILE_PASTE) + '</button>' +
      '<label class="btn ghost block mt-8" for="route-file-input">' + esc(ROUTE_FILE_IMPORT) + '</label>' +
      '<button class="btn outline mt-8" data-action="load-sample">Load Sample Route</button></div>';
    return html;
  }

  const searching = !!todaySearchQuery.trim();
  const visibleStops = searching ? filterStopsByQuery(stops, todaySearchQuery) : stops;

  if (!searching && nextIdx >= 0) {
    const n = stops[nextIdx];
    html += '<div class="card next-card"><div class="muted small">NEXT STOP &middot; #' + (nextIdx + 1) + '</div>' +
      '<div class="stop-name">' + esc(formatStopDisplay(n)) + (n.willCall ? '<span class="badge willcall">Will Call</span>' : '') + (hasCustomPin(n) ? '<span class="badge pin">Pin</span>' : '') + (n.needsPin ? '<span class="badge pin-needed">' + esc(ROUTE_COPY.pinNeededBadge) + '</span>' : '') + pastDueBadgeHtml(n) + '</div>' +
      '<div class="stop-address">' + esc(n.address) + '</div>' +
      (n.needsPin ? '<div class="stop-meta warn-text">' + esc(ROUTE_COPY.pinNeededHint) + '</div>' : '') +
      (n.timeWindowWarning ? '<div class="stop-meta warn-text">' + esc(n.timeWindowWarning) + '</div>' : '') +
      stopNotesHtml(n) +
      '<div class="stop-actions mt-10">' + navigateButtonHtml(n) +
      '<button class="btn success" data-action="complete" data-id="' + n.id + '">Complete</button>' +
      '<button class="btn attempted" data-action="attempted" data-id="' + n.id + '">Attempted</button>' +
      '<button class="btn ghost" data-action="skip" data-id="' + n.id + '">Skip</button></div>' +
    '</div>';
  } else if (!searching) {
    html += '<div class="card"><b>All stops handled.</b> <span class="muted">' + t.done + ' delivered, ' + t.attempted + ' attempted, ' + t.skipped + ' skipped.</span>' +
      '<div class="grid-2 mt-10"><button class="btn" data-action="export-xlsx">Export daily .xlsx</button><button class="btn ghost" data-action="export-daily-csv">Export daily CSV</button></div></div>';
  }

  html += todaySearchHtml();
  html += '<div class="row section-title"><span>Stops (' + (searching ? visibleStops.length : stops.length) + ')</span>' +
    (!searching && handled ? '<button class="btn ghost sm" data-action="toggle-done">' + (showDone ? 'Hide finished' : 'Show finished (' + handled + ')') + '</button>' : '') + '</div>';
  html += '<div id="stop-list">';
  if (searching && !visibleStops.length) {
    html += '<div class="card empty" id="today-search-empty"><p>' + esc(searchEmptyText(todaySearchQuery)) + '</p></div>';
  } else {
    stops.forEach((s, i) => {
      if (searching) {
        if (!visibleStops.includes(s)) return;
      } else if (!showDone && s.status !== 'pending') return;
      html += stopCard(s, i, i === nextIdx, stops.length);
    });
  }
  html += '</div>';
  return html;
}

function todaySearchHtml() {
  return '<div class="today-search">' +
    '<input type="search" id="today-search" placeholder="' + esc(SEARCH_PLACEHOLDER) + '" value="' + esc(todaySearchQuery) + '" autocomplete="off" />' +
    (todaySearchQuery ? '<button type="button" class="btn ghost" data-action="clear-today-search">' + esc(SEARCH_CLEAR) + '</button>' : '') +
  '</div>';
}

function renderHistory() {
  const dates = Object.keys(state().days).sort().reverse();
  const histDates = new Set(state().history.map((h) => h.date));
  const allDates = Array.from(new Set(dates.concat(Array.from(histDates)))).sort().reverse();
  const q = historyQuery.trim().toLowerCase();

  let html = '<div class="card"><h2>Delivery History</h2>' +
    '<input type="search" id="history-search" placeholder="Search name, code, address, or note" value="' + esc(historyQuery) + '" />' +
    '<label for="history-date">Day</label>' +
    '<select id="history-date"><option value="">All days</option>' +
    allDates.map((dt) => '<option value="' + dt + '"' + (historyDate === dt ? ' selected' : '') + '>' + esc(fmtDate(dt)) + '</option>').join('') +
    '</select></div>';

  if (historyDate) {
    const t = dayTotals(historyDate);
    const chips = Object.entries(t.counts).map(([id, n]) => '<span class="chip">' + esc(itemName(id)) + ': <b>' + n + '</b></span>').join('');
    html += '<div class="card"><h3>' + esc(fmtDate(historyDate)) + ' totals</h3><div class="summary">' +
      '<div class="stat"><b>' + t.done + '</b><span>Delivered</span></div>' +
      '<div class="stat"><b>' + t.pieces + '</b><span>Total pieces</span></div>' +
      '<div class="stat"><b>' + t.attempted + '</b><span>Attempted</span></div></div>' +
      '<div class="summary mt-8"><div class="stat"><b>' + t.skipped + '</b><span>Skipped</span></div>' +
      '<div class="stat"><b>' + t.bottleReturns + '</b><span>Bottle returns</span></div>' +
      '<div class="stat"><b>' + t.pending + '</b><span>Pending</span></div></div>' +
      (chips ? '<div class="chips">' + chips + '</div>' : '') +
      '<div class="grid-2 mt-10"><button class="btn" data-action="export-xlsx">Export daily .xlsx</button><button class="btn ghost" data-action="export-daily-csv">Export daily CSV</button></div></div>';
  }

  const entries = state().history
    .filter((h) => !historyDate || h.date === historyDate)
    .filter((h) => !q || historyEntryMatchesQuery(h, historyQuery) || [h.name, h.customerName, h.code, h.stopNumber, h.address, h.notes, countsText(h.counts), formatStopDisplay(h)].join(' ').toLowerCase().includes(q))
    .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));

  if (!entries.length) {
    html += '<div class="card empty"><div class="big">&#128220;</div><p class="muted">' + (state().history.length ? 'No matching history.' : 'Delivered, attempted, and skipped stops will show up here.') + '</p></div>';
  } else {
    const groups = new Map();
    for (const h of entries) {
      const key = ((h.name || h.address || 'Unnamed') + '|' + (h.address || '')).toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(h);
    }
    for (const list of groups.values()) {
      const first = list[0];
      html += '<div class="card hist-group"><div class="stop-name">' + esc(formatStopDisplay(first)) + '</div>' +
        (first.address ? '<div class="muted small">' + esc(first.address) + '</div>' : '') +
        '<div class="muted small">' + list.length + ' visit' + (list.length > 1 ? 's' : '') + '</div>';
      for (const h of list) {
        const label = STOP_STATUS_LABELS[h.status] || h.status;
        const what = h.status === 'done'
          ? (useProducts() ? ((esc(countsText(h.counts)) || '<span class="muted">No counts</span>') + (h.bottleReturns ? ' · Returns ' + esc(h.bottleReturns) : '')) : '<span class="badge done">Delivered</span>')
          : '<span class="badge ' + (h.status === 'attempted' ? 'attempted' : 'skipped') + '">' + esc(label) + '</span>';
        html += '<div class="hist-entry"><div class="row"><span>' + esc(fmtDate(h.date)) + ' &middot; ' + esc(fmtTime(h.completedAt)) + '</span><span>' + what + '</span></div>' +
          (h.notes ? '<div class="stop-meta">' + esc(h.notes) + '</div>' : '') + '</div>';
      }
      html += '</div>';
    }
  }
  html += '<div class="grid-2"><button class="btn ghost" data-action="export-csv">Export history CSV</button><button class="btn ghost" data-action="export-json">Export JSON</button></div>';
  return html;
}

function renderReminders() {
  const d = day();
  const phase = d ? d.phase : 'before';
  const due = new Set(dueReminders(selectedDate).map((r) => r.id));
  const pt = d ? d.phaseTimes : {};
  let html = '<div class="card"><h2>Day progress</h2>' +
    '<p class="muted small">Tap each step as you reach it. Reminders in that bucket become due.</p>' +
    '<div class="phase-steps">' +
      '<button class="btn ' + (PHASE_ORDER[phase] >= 1 ? 'success' : 'outline') + '" data-action="phase" data-phase="started">Start Day' + (pt.started ? '<br><span class="small">' + esc(fmtTime(pt.started)) + '</span>' : '') + '</button>' +
      '<button class="btn ' + (PHASE_ORDER[phase] >= 2 ? 'success' : 'outline') + '" data-action="phase" data-phase="returned">Returned /<br>Unload' + (pt.returned ? '<br><span class="small">' + esc(fmtTime(pt.returned)) + '</span>' : '') + '</button>' +
      '<button class="btn ' + (PHASE_ORDER[phase] >= 3 ? 'success' : 'outline') + '" data-action="phase" data-phase="clockedout">Clock Out' + (pt.clockedout ? '<br><span class="small">' + esc(fmtTime(pt.clockedout)) + '</span>' : '') + '</button>' +
    '</div>' +
    '<label for="lunch-min">Lunch minutes</label><input id="lunch-min" inputmode="numeric" value="' + esc(d && d.lunchMinutes != null ? d.lunchMinutes : '') + '" placeholder="Optional" />' +
    (phase !== 'before' ? '<button class="btn ghost sm mt-8" data-action="phase-reset">Reset day progress</button>' : '') +
  '</div>';

  for (const [key, label] of REMINDER_BUCKETS) {
    const list = state().reminders.filter((r) => r.bucket === key);
    html += '<div class="card"><div class="row"><h3 class="m-0">' + esc(label) + '</h3><button class="btn ghost sm" data-action="add-reminder" data-bucket="' + key + '">+ Add</button></div>';
    if (!list.length) html += '<p class="muted small">No reminders.</p>';
    for (const r of list) {
      const done = reminderDone(r, selectedDate);
      html += '<div class="rem' + (done ? ' checked' : '') + (due.has(r.id) ? ' due' : '') + '">' +
        '<input type="checkbox" data-action="toggle-reminder" data-id="' + r.id + '"' + (done ? ' checked' : '') + ' aria-label="Done: ' + esc(r.text) + '" />' +
        '<div class="rem-text">' + esc(r.text) + (due.has(r.id) ? ' <span class="badge willcall">Due</span>' : '') +
          (r.bucket === 'custom' && r.dueDate ? '<div class="muted small">Due ' + esc(fmtDate(r.dueDate)) + '</div>' : '') +
          (r.repeat === false ? '<div class="muted small">One-time</div>' : '') + '</div>' +
        '<button class="btn ghost sm icon" data-action="edit-reminder" data-id="' + r.id + '" aria-label="Edit reminder">Edit</button>' +
      '</div>';
    }
    html += '</div>';
  }
  return html;
}

function depotSummary(dp) {
  if (!dp || (!dp.address && !hasCoords(dp))) return '<span class="muted">Not set</span>';
  return esc(dp.label || dp.address || '') + (dp.address && dp.label ? ' <span class="muted small">' + esc(dp.address) + '</span>' : '') +
    (hasCustomPin(dp) ? ' <span class="badge pin">Pin</span>' : (hasCoords(dp) ? ' <span class="badge done">located</span>' : ''));
}

function pinEditorHtml(prefix, target) {
  const pin = pinFromObject(target);
  return '<div class="pin-editor" data-pin-prefix="' + prefix + '">' +
    '<h3 class="pin-title">Exact GPS pin</h3>' +
    '<p class="muted small">Use this when the street address is too vague for GPS. The pin is saved for future routes and app updates.</p>' +
    (pin ? '<p class="pin-current">Saved pin: <b>' + esc(formatPinLabel(pin)) + '</b></p>' : '<p class="muted small">No custom pin saved.</p>') +
    '<button type="button" class="btn outline block" data-action="pin-current-location" data-pin-target="' + prefix + '">Use Current Location</button>' +
    '<label for="' + prefix + '-pin-paste">Paste lat, lng or a Maps link</label>' +
    '<input id="' + prefix + '-pin-paste" placeholder="43.612345, -112.123456" value="' + (pin ? esc(formatPinLabel(pin)) : '') + '" />' +
    '<div class="grid-2 mt-8">' +
      '<button type="button" class="btn" data-action="pin-apply-paste" data-pin-target="' + prefix + '">Save pin</button>' +
      '<button type="button" class="btn ghost" data-action="pin-clear" data-pin-target="' + prefix + '"' + (pin ? '' : ' disabled') + '>Clear pin</button>' +
    '</div></div>';
}

function readCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
      reject(new Error('Location is not available on this device.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => reject(new Error('Could not read current location. Allow location access and try again.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}

function billingScheduleHtml(plan, { prefix = '', editable = true } = {}) {
  const current = normalizeBillingPlan(plan || DEFAULT_BILLING_PLAN);
  const p = prefix || '';
  const disabled = editable ? '' : ' disabled';
  let html = '<p class="muted small">Choose a Rebel Codes client plan and billing cadence. This records preference only.</p>' +
    '<p class="choice-label">Billing cadence</p>' +
    '<div class="choice-grid" role="group" aria-label="Billing cadence">';
  for (const cadence of BILLING_CADENCES) {
    const selected = current.cadence === cadence.id;
    html += '<button type="button" class="choice-btn' + (selected ? ' selected' : '') + '" data-action="' + p + 'billing-cadence" data-cadence="' + cadence.id + '"' + disabled + '>' +
      '<b>' + esc(cadence.label) + '</b>' +
      (cadence.hint ? '<span>' + esc(cadence.hint) + '</span>' : '') +
      '</button>';
  }
  html += '</div>' +
    '<p class="muted small">' + esc(BILLING_CANCEL_NOTE) + '</p>' +
    '<p class="choice-label">Plan / tier</p>' +
    '<div class="choice-grid choice-grid-stack" role="group" aria-label="Billing plan">';
  let lastGroup = '';
  for (const tier of BILLING_TIERS) {
    if (tier.group && tier.group !== lastGroup) {
      html += '<p class="choice-label">' + esc(tier.group) + '</p>';
      lastGroup = tier.group;
    }
    const selected = current.tierId === tier.id;
    html += '<button type="button" class="choice-btn choice-btn-plan' + (selected ? ' selected' : '') + '" data-action="' + p + 'billing-tier" data-tier="' + tier.id + '"' + disabled + '>' +
      '<b>' + esc(tier.name) + '</b>' +
      '<span>' + esc(billingPriceLabel(tier.id, current.cadence)) + '</span>' +
      '</button>';
  }
  html += '</div>';
  if (BILLING_TIERS.some((t) => t.liveVoice)) {
    html += '<p class="muted small">' + esc(LIVE_VOICE_TOPUP_NOTE) + '</p>';
  }
  return html;
}

function currentRoutePushSettings() {
  try {
    return normalizeRoutePushSettings(state().settings && state().settings.routePush);
  } catch (_) {
    return { secret: '', pairedAt: '', importedMsgIds: [], dismissed: [] };
  }
}

function dropRoutePushMemory() {
  pairingCodeMemory = '';
  if (routePushKeys) dropDerivedRoutePushKeys(routePushKeys);
  routePushKeys = null;
  routePushNotices = [];
  routePushBanners = [];
  routePushWaiting = [];
  pendingRoutePush = null;
  routePushBusy = false;
  if (routePushPollTimer) {
    clearTimeout(routePushPollTimer);
    routePushPollTimer = null;
  }
}

function canUseRoutePush() {
  return !Store.needsLogin() && !Store.isLocked() && Store.isSignedIn();
}

function isRoutePushPaired() {
  return !!currentRoutePushSettings().secret;
}

async function ensureRoutePushKeys() {
  if (!canUseRoutePush()) return null;
  const settings = currentRoutePushSettings();
  if (!settings.secret) return null;
  if (routePushKeys && routePushKeys.mailboxId) return routePushKeys;
  routePushKeys = await deriveRoutePushKeys(settings.secret);
  return routePushKeys;
}

function routePushNoticeHtml() {
  let html = '';
  for (const notice of routePushNotices) {
    html += '<div class="notice" role="status" data-route-push-notice="' + esc(notice.id) + '">' + esc(notice.text);
    if (notice.kind === 'imported-today' && !dayHasFinishedStops(((Store.getDay(notice.date, false) || {}).stops) || [])) {
      html += ' <button class="btn ghost sm" data-action="route-push-undo" data-id="' + esc(notice.id) + '">' + esc(ROUTE_FILE_UNDO) + '</button>';
    } else if (notice.kind === 'imported-other') {
      html += ' <button class="btn ghost sm" data-action="route-push-view" data-id="' + esc(notice.id) + '" data-date="' + esc(notice.date) + '">' + esc(ROUTE_PUSH_VIEW) + '</button>';
    }
    html += ' <button class="btn ghost sm" data-action="route-push-dismiss-notice" data-id="' + esc(notice.id) + '">' + esc(ROUTE_PUSH_DISMISS) + '</button></div>';
  }
  for (const banner of routePushBanners) {
    html += '<div class="notice warn" role="status" data-route-push-banner="' + esc(banner.id) + '">' + esc(banner.text);
    if (banner.kind === 'review') {
      html += ' <button class="btn ghost sm" data-action="route-push-review" data-id="' + esc(banner.id) + '">' + esc(ROUTE_PUSH_REVIEW) + '</button>';
    }
    html += ' <button class="btn ghost sm" data-action="route-push-dismiss-banner" data-id="' + esc(banner.id) + '">' + esc(ROUTE_PUSH_DISMISS) + '</button></div>';
  }
  return html;
}

function routePushWaitingHtml() {
  if (!routePushWaiting.length) return '';
  let html = '';
  for (const item of routePushWaiting) {
    html += '<p class="muted small mb-8" data-route-push-waiting="' + esc(item.msgId) + '">' + esc(ROUTE_PUSH_WAITING) +
      ' <button class="btn ghost sm" data-action="route-push-waiting-review" data-id="' + esc(item.msgId) + '">' + esc(ROUTE_PUSH_REVIEW) + '</button></p>';
  }
  return html;
}

function currentDismissedPushIds() {
  return pruneDismissedPushIds(currentRoutePushSettings().dismissed);
}

function rememberDismissedBanner(banner) {
  if (!banner || !banner.msgId || !banner.date) return;
  Store.update((st) => {
    const current = normalizeRoutePushSettings(st.settings.routePush);
    current.dismissed = rememberDismissedPushId(current.dismissed, banner.msgId, banner.date);
    st.settings.routePush = current;
  });
}

function upsertRoutePushBanner(banner) {
  routePushBanners = routePushBanners.filter((item) => item.id !== banner.id && item.date !== banner.date);
  routePushBanners.push(banner);
}

function rememberPushMsgId(msgId) {
  if (!msgId) return;
  Store.update((st) => {
    const current = normalizeRoutePushSettings(st.settings.routePush);
    current.importedMsgIds = rememberImportedMsgId(current.importedMsgIds, msgId);
    st.settings.routePush = current;
  });
}

async function ackPushSlot(dateTag) {
  try {
    const keys = await ensureRoutePushKeys();
    if (!keys || !dateTag) return;
    await ackRoutePushSlot(keys, dateTag);
  } catch (_) {}
}

function importPushRouteToDate(date, result, replace) {
  const mapped = result.stops.map(mapRouteFileStopToScan);
  const prepared = prepareClientManifestStops(mapped, profile());
  const stops = finalizeClientManifestStops(mapped, profile());
  const merged = Math.max(0, prepared.length - stops.length);
  const previous = cloneDayStops(((Store.getDay(date, false) || {}).stops) || []);
  const added = addStops(stops, replace, { filePins: true, date });
  return { count: stops.length, merged, previous, added };
}

async function applyOpenedPushSlot(opened) {
  const date = opened.date;
  const existing = ((Store.getDay(date, false) || {}).stops) || [];
  if (dayHasFinishedStops(existing)) {
    upsertRoutePushBanner({
      id: 'finished-' + date,
      kind: 'finished',
      date,
      dateTag: opened.dateTag,
      msgId: opened.msgId,
      text: routePushNewRouteFinishedText(fmtDate(date))
    });
    if (dismissedPushHasMsgId(currentDismissedPushIds(), opened.msgId)) {
      routePushBanners = routePushBanners.filter((item) => item.msgId !== opened.msgId);
      routePushWaiting = routePushWaiting.filter((item) => item.msgId !== opened.msgId);
      routePushWaiting.push({ msgId: opened.msgId, date, dateTag: opened.dateTag, kind: 'finished' });
    }
    return;
  }
  if (existing.length) {
    if (dismissedPushHasMsgId(currentDismissedPushIds(), opened.msgId)) {
      routePushBanners = routePushBanners.filter((item) => item.date !== date);
      routePushWaiting = routePushWaiting.filter((item) => item.msgId !== opened.msgId && item.date !== date);
      routePushWaiting.push({ msgId: opened.msgId, date, dateTag: opened.dateTag, kind: 'review' });
      return;
    }
    routePushWaiting = routePushWaiting.filter((item) => item.date !== date);
    upsertRoutePushBanner({
      id: 'review-' + date,
      kind: 'review',
      date,
      dateTag: opened.dateTag,
      msgId: opened.msgId,
      text: routePushNewRouteText(fmtDate(date))
    });
    return;
  }
  const imported = importPushRouteToDate(date, opened.result, false);
  rememberPushMsgId(opened.msgId);
  await ackPushSlot(opened.dateTag);
  const notice = {
    id: 'imported-' + date + '-' + opened.msgId,
    date,
    previous: imported.previous,
    count: imported.count
  };
  if (date === selectedDate) {
    notice.kind = 'imported-today';
    notice.text = routePushImportedTodayText(imported.count, imported.merged);
  } else {
    notice.kind = 'imported-other';
    notice.text = routePushImportedOtherText(imported.count, fmtDate(date), imported.merged);
  }
  routePushNotices = routePushNotices.filter((item) => item.date !== date);
  routePushNotices.push(notice);
  if (date === selectedDate) maybeOpenPastDueReview(imported.added);
}

async function pollRoutePush({ force = false } = {}) {
  if (!canUseRoutePush() || !isRoutePushPaired()) return;
  if (routePushBusy) return;
  if (!force && Date.now() < routePushPollDueAt) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  } catch (_) {}
  routePushBusy = true;
  try {
    const keys = await ensureRoutePushKeys();
    if (!keys || !canUseRoutePush()) return;
    const resp = await fetchRoutePushSlots(keys);
    if (!canUseRoutePush()) return;
    if (resp.status === 429) {
      routePushBackoffMs = Math.min(ROUTE_PUSH_BACKOFF_MAX_MS, Math.max(ROUTE_PUSH_POLL_MS, (routePushBackoffMs || ROUTE_PUSH_POLL_MS) * 2));
      routePushPollDueAt = Date.now() + routePushBackoffMs;
      return;
    }
    if (!resp.ok) {
      routePushBackoffMs = Math.min(ROUTE_PUSH_BACKOFF_MAX_MS, Math.max(ROUTE_PUSH_POLL_MS, (routePushBackoffMs || ROUTE_PUSH_POLL_MS) * 2));
      routePushPollDueAt = Date.now() + routePushBackoffMs;
      return;
    }
    routePushBackoffMs = 0;
    routePushPollDueAt = Date.now() + ROUTE_PUSH_POLL_MS;
    const slots = await resp.json().catch(() => []);
    if (!Array.isArray(slots)) return;
    const extraDates = Object.keys(state().days || {});
    const importedMsgIds = currentRoutePushSettings().importedMsgIds;
    routePushWaiting = [];
    let changed = false;
    for (const slot of slots) {
      if (!canUseRoutePush()) return;
      const opened = await openRoutePushSlot({
        keys,
        slot,
        today: todayKey(),
        extraDates,
        importedMsgIds,
        profile: profile()
      });
      if (!opened.ok) {
        if (!pushOpenFailureNeedsBanner(opened.reason)) {
          routePushBanners = routePushBanners.filter((item) => item.dateTag !== opened.dateTag);
          if (opened.definite && pushOpenFailureShouldAck(opened.reason)) await ackPushSlot(opened.dateTag);
          continue;
        }
        upsertRoutePushBanner({
          id: 'failed-' + (opened.dateTag || 'slot'),
          kind: 'failed',
          date: opened.date || '',
          dateTag: opened.dateTag,
          text: ROUTE_PUSH_OPEN_FAILED
        });
        if (opened.definite && pushOpenFailureShouldAck(opened.reason)) await ackPushSlot(opened.dateTag);
        changed = true;
        continue;
      }
      await applyOpenedPushSlot(opened);
      changed = true;
    }
    if (changed && canUseRoutePush()) render();
  } catch (err) {
    if (err && err.code === 'OFFLINE') return;
    routePushBackoffMs = Math.min(ROUTE_PUSH_BACKOFF_MAX_MS, Math.max(ROUTE_PUSH_POLL_MS, (routePushBackoffMs || ROUTE_PUSH_POLL_MS) * 2));
    routePushPollDueAt = Date.now() + routePushBackoffMs;
  } finally {
    routePushBusy = false;
    scheduleRoutePushPoll();
  }
}

function scheduleRoutePushPoll() {
  if (routePushPollTimer) {
    clearTimeout(routePushPollTimer);
    routePushPollTimer = null;
  }
  if (!canUseRoutePush() || !isRoutePushPaired()) return;
  const wait = Math.max(1000, (routePushPollDueAt || (Date.now() + ROUTE_PUSH_POLL_MS)) - Date.now());
  routePushPollTimer = setTimeout(() => {
    pollRoutePush({ force: true });
  }, wait);
}

function startRoutePushPolling() {
  if (!canUseRoutePush() || !isRoutePushPaired()) return;
  pollRoutePush({ force: true });
}

function pairingSheetHtml(code) {
  return '<h2>' + esc(ROUTE_PUSH_SECTION) + '</h2>' +
    '<p>' + esc(ROUTE_PUSH_SHEET_HINT) + '</p>' +
    '<div class="pairing-code" id="route-push-code">' + esc(pairingCodeDisplayGroups(code)) + '</div>' +
    '<p class="muted small">' + esc(ROUTE_PUSH_ONLY_ADAM) + '</p>' +
    '<p class="muted small">' + esc(ROUTE_PUSH_DELETE_MSG) + '</p>' +
    '<div class="sheet-actions">' +
      '<button class="btn" data-action="route-push-copy">' + esc(ROUTE_PUSH_COPY) + '</button>' +
      '<button class="btn ghost" data-action="route-push-done">' + esc(ROUTE_PUSH_DONE) + '</button>' +
    '</div>';
}

async function setupRouteDelivery() {
  if (!canUseRoutePush()) return;
  const previous = currentRoutePushSettings();
  try {
    let deletedOldMailbox = false;
    if (previous.secret) {
      const oldKeys = await deriveRoutePushKeys(previous.secret);
      try {
        const deleted = await deleteRoutePushMailbox(oldKeys);
        deletedOldMailbox = !!(deleted && deleted.ok);
      } catch (_) {}
      dropDerivedRoutePushKeys(oldKeys);
    }
    const secret = generateRoutePushSecret();
    const keys = await deriveRoutePushKeys(secret);
    const resp = await registerRoutePushMailbox(keys);
    if (!resp || !resp.ok) {
      zeroBytes(secret);
      dropDerivedRoutePushKeys(keys);
      if (deletedOldMailbox) {
        Store.update((st) => {
          st.settings.routePush = { secret: '', pairedAt: '', importedMsgIds: [], dismissed: [] };
        });
        dropRoutePushMemory();
        render();
      }
      toast(ROUTE_PUSH_SETUP_FAILED);
      return;
    }
    const code = await formatPairingCode(secret);
    Store.update((st) => {
      st.settings.routePush = {
        secret: bytesToBase64Url(secret),
        pairedAt: todayKey(),
        importedMsgIds: [],
        dismissed: []
      };
    });
    zeroBytes(secret);
    if (routePushKeys) dropDerivedRoutePushKeys(routePushKeys);
    routePushKeys = keys;
    pairingCodeMemory = code;
    openSheet(pairingSheetHtml(code));
    startRoutePushPolling();
  } catch (_) {
    toast(ROUTE_PUSH_SETUP_FAILED);
  }
}

async function stopRouteDelivery() {
  if (!canUseRoutePush()) return;
  if (!confirm(ROUTE_PUSH_STOP_CONFIRM)) return;
  try {
    const keys = await ensureRoutePushKeys();
    if (keys) {
      try { await deleteRoutePushMailbox(keys); } catch (_) {}
    }
  } catch (_) {}
  Store.update((st) => {
    st.settings.routePush = { secret: '', pairedAt: '', importedMsgIds: [], dismissed: [] };
  });
  dropRoutePushMemory();
  render();
}

async function reviewRoutePushBanner(bannerId) {
  const banner = routePushBanners.find((item) => item.id === bannerId) ||
    routePushWaiting.find((item) => item.msgId === bannerId);
  if (!banner) return;
  if (!canUseRoutePush()) return;
  try {
    const keys = await ensureRoutePushKeys();
    if (!keys) return;
    const resp = await fetchRoutePushSlots(keys);
    if (!resp.ok) return;
    const slots = await resp.json().catch(() => []);
    const slot = (Array.isArray(slots) ? slots : []).find((item) => item && item.dateTag === banner.dateTag);
    if (!slot) return;
    const opened = await openRoutePushSlot({
      keys,
      slot,
      today: todayKey(),
      extraDates: Object.keys(state().days || {}),
      importedMsgIds: currentRoutePushSettings().importedMsgIds,
      profile: profile()
    });
    if (!opened.ok) {
      if (!pushOpenFailureNeedsBanner(opened.reason)) {
        if (opened.definite && pushOpenFailureShouldAck(opened.reason)) {
          await ackPushSlot(opened.dateTag || banner.dateTag);
        }
        return;
      }
      upsertRoutePushBanner({
        id: 'failed-' + (opened.dateTag || banner.dateTag),
        kind: 'failed',
        date: opened.date || banner.date,
        dateTag: opened.dateTag || banner.dateTag,
        text: ROUTE_PUSH_OPEN_FAILED
      });
      if (opened.definite && pushOpenFailureShouldAck(opened.reason)) {
        await ackPushSlot(opened.dateTag || banner.dateTag);
      }
      render();
      return;
    }
    const existing = ((Store.getDay(opened.date, false) || {}).stops) || [];
    if (dayHasFinishedStops(existing)) {
      upsertRoutePushBanner({
        id: 'finished-' + opened.date,
        kind: 'finished',
        date: opened.date,
        dateTag: opened.dateTag,
        text: routePushNewRouteFinishedText(fmtDate(opened.date))
      });
      render();
      return;
    }
    pendingRoutePush = opened;
    pendingRouteFile = {
      date: opened.result.date,
      stops: opened.result.stops,
      summary: opened.result.summary
    };
    selectedDate = opened.date;
    const mapped = pendingRouteFile.stops.map(mapRouteFileStopToScan);
    const finalized = finalizeClientManifestStops(mapped, profile());
    pendingRouteFile.incomingCount = finalized.length;
    render();
    routeFileReplaceSheet(existing.length, finalized.length);
  } catch (_) {}
}

function renderSettings() {
  const s = state().settings;
  const p = profile();
  let html = '<div class="card"><h2>Client profile</h2>' +
    '<p class="muted small">' + (Store.isLocalTestSession() ? 'Local Test Mode keeps this Field Test session on this device only.' : 'Signed in to this client profile only.') + '</p>' +
    '<label for="client-name">Client name</label><input id="client-name" value="' + esc(p.clientName || '') + '" />' +
    (p.isTestProfile ? '<p class="notice">This is a testing profile for Monday route checks. It is not an official corporate account.</p>' : '') +
    '<label class="check-row"><input type="checkbox" id="use-products"' + (p.useProductSpecifics ? ' checked' : '') + ' /> Track product specifics</label>' +
    (p.useProductSpecifics ? '<label for="display-mode">Product display mode</label><select id="display-mode">' +
      ['names', 'codes', 'both'].map((m) => '<option value="' + m + '"' + (p.productDisplayMode === m ? ' selected' : '') + '>' + m[0].toUpperCase() + m.slice(1) + '</option>').join('') +
      '</select>' : '') +
    '<button class="btn ghost sm mt-8" data-action="save-profile">Save profile</button></div>';

  if (p.useProductSpecifics) {
    html += '<div class="card"><h2>Products</h2><p class="muted small">These products appear in the single-row logger. Returns stay optional per product. Changing this list does not erase historical stops.</p>';
    s.itemTypes.forEach((t) => {
      html += '<div class="rem"><div class="rem-text">' + esc(productLabel(t, displayMode())) +
        (t.trackReturns || t.autoReturnBottle ? ' <span class="muted small">· track returns</span>' : '') + '</div>' +
        '<button class="btn ghost sm icon" data-action="edit-item" data-id="' + t.id + '" aria-label="Edit ' + esc(t.name) + '">Edit</button></div>';
    });
    html += '<div class="grid-2 mt-8"><button class="btn ghost sm" data-action="add-item">+ Add product</button>' +
      '<button class="btn ghost sm" data-action="import-products">Import products</button></div></div>';
  }

  const navApp = preferredNavApp();
  const pushSettings = currentRoutePushSettings();
  html += '<div class="card" id="route-delivery-settings"><h2>' + esc(ROUTE_PUSH_SECTION) + '</h2>' +
    '<p class="muted small" id="route-delivery-status">' + esc(pushSettings.secret ? routePushPairedSinceText(fmtDate(pushSettings.pairedAt || '')) : ROUTE_PUSH_NOT_SET_UP) + '</p>' +
    '<button class="btn block mt-8" data-action="route-push-setup">' + esc(ROUTE_PUSH_SETUP) + '</button>' +
    (pushSettings.secret ? '<button class="btn danger block mt-8" data-action="route-push-stop">' + esc(ROUTE_PUSH_STOP) + '</button>' : '') +
  '</div>';

  html += '<div class="card" id="navigation-settings"><h2>Navigation</h2>' +
    '<label for="preferred-nav-app">Preferred navigation app</label>' +
    '<select id="preferred-nav-app">' +
      NAV_APP_IDS.map((id) => '<option value="' + esc(id) + '"' + (navApp === id ? ' selected' : '') + '>' + esc(NAV_APPS[id].label) + '</option>').join('') +
    '</select>' +
    '<button type="button" class="settings-switch-row" id="auto-navigate-next-stop" data-action="toggle-auto-navigate" role="switch" aria-checked="' + (autoNavigateNextStopEnabled() ? 'true' : 'false') + '">' +
      '<span class="settings-switch-copy">' +
        '<span class="settings-switch-label">Auto-navigate to next stop</span>' +
        '<span class="settings-switch-sub">Opens your nav app right after a stop is completed</span>' +
      '</span>' +
      '<span class="settings-switch-ui" aria-hidden="true"></span>' +
    '</button>' +
    '<p class="muted small">Tapping Navigate on any stop sends only the destination address or coordinates, never customer names or notes. If a commercial truck GPS app isn\'t installed on this device, switch to System Default or Google/Apple Maps.</p>' +
  '</div>';

  html += '<div class="card"><h2>Start / End depot</h2>' +
    '<div class="rem"><div class="rem-text"><span class="muted small">Start</span><br>' + depotSummary(s.depotStart) + '</div></div>' +
    '<div class="rem"><div class="rem-text"><span class="muted small">End</span><br>' + (s.depotEnd.sameAsStart ? 'Same as start' : depotSummary(s.depotEnd)) + '</div></div>' +
    '<button class="btn ghost sm mt-8" data-action="edit-depots">Edit depots</button>' +
    '<p class="muted small">Optimize Order looks up addresses and driving times when online, then falls back to on-device ordering if the network is unavailable.</p>' +
  '</div>';

  const pastDue = pastDueReviewSettings();
  html += '<div class="card" id="past-due-review-settings"><h2>Past-due period review</h2>' +
    (p.clientPreset === 'culligan'
      ? '<p class="notice">Culligan Test Profile: past-due review is on for field testing. The default threshold is 2 periods.</p>'
      : '<p class="muted small">Off unless this client tracks past-due billing periods. Generic profiles keep this off so billing assumptions stay hidden.</p>') +
    '<label class="check-row"><input type="checkbox" id="past-due-enabled"' + (pastDue.enabled ? ' checked' : '') + ' /> Review stops at or above the period threshold after import</label>' +
    '<label for="past-due-threshold">Period threshold</label>' +
    '<input id="past-due-threshold" inputmode="numeric" value="' + esc(String(pastDue.threshold)) + '" />' +
    '<p class="muted small">Flag stops whose billing period is greater than or equal to this number, such as Per 2, Per 3, or Period 4. Saved with depot and pin settings across app updates.</p>' +
    '<button class="btn ghost sm mt-8" data-action="save-past-due-review">Save past-due review</button></div>';

  if (Store.hasRecoverablePriorData()) {
    html += '<div class="card" id="restore-prior-data"><h2>Restore saved depot</h2>' +
      '<p class="muted small">A previous sign-in on this device still has encrypted route data. Enter that account once to bring back the saved depot, pins, and settings.</p>' +
      '<label for="restore-prior-user">Username</label><input id="restore-prior-user" autocomplete="username" />' +
      '<label for="restore-prior-pass">Password</label><input id="restore-prior-pass" type="password" autocomplete="current-password" />' +
      '<button class="btn block mt-8" data-action="restore-prior-account">Restore saved data</button></div>';
  }

  const billingPlan = normalizeBillingPlan(billingDraft || s.billingPlan);
  const canEditBilling = Store.isAdmin();
  if (!Store.isLocalTestSession()) {
    html += '<div class="card" id="billing-schedule"><h2>Billing Schedule</h2>' +
      billingScheduleHtml(billingPlan, { prefix: '', editable: canEditBilling }) +
      (canEditBilling
        ? '<button class="btn ghost sm mt-8" data-action="save-billing">Save billing plan</button>'
        : '<p class="muted small">Client admins can change the billing plan.</p>') +
      '</div>';
  } else {
    html += '<div class="card" id="billing-schedule"><h2>Billing Schedule</h2>' +
      '<p class="muted small">Local Test Mode uses the default on-device plan. Manifests, stop logging, navigation, and offline tools stay available. Live Voice stays off unless a paid entitlement is configured after accounts are restored.</p>' +
      '</div>';
  }

  if (Store.isLocalTestSession()) {
    html += '<div class="card"><h2>Security</h2>' +
      '<p class="muted small">Local Test Mode is on. This session stays on this device with no login, password, or account setup. The app stays unlocked for the field test.</p>' +
      '<label class="check-row"><input type="checkbox" id="privacy-blur"' + (s.security.privacyBlur !== false ? ' checked' : '') + ' /> Privacy blur when the app is in the background</label>' +
      '<button class="btn ghost sm mt-8" data-action="save-security">Save security</button>' +
    '</div>';
  } else {
  html += '<div class="card"><h2>Security</h2>' +
    '<p class="muted small">This client\'s route data is encrypted with its own key. Account passwords require at least 8 characters. Brief switches to Maps keep you signed in; auto-lock waits for the timeout below. Privacy blur still hides route data immediately in the app switcher.</p>' +
    '<p class="muted small">' + (Store.hasPin() ? 'PIN lock is on.' : 'PIN lock is off.') + '</p>' +
    '<label for="auto-lock">Auto-lock</label>' +
    '<select id="auto-lock">' +
      [['15', '15 minutes'], ['30', '30 minutes'], ['60', '1 hour'], ['240', '4 hours'], ['0', 'Manual only']].map(([value, label]) =>
        '<option value="' + value + '"' + (String(normalizeAutoLockMinutes(s.security.autoLockMinutes)) === value ? ' selected' : '') + '>' + label + '</option>'
      ).join('') +
    '</select>' +
    '<label class="check-row"><input type="checkbox" id="privacy-blur"' + (s.security.privacyBlur !== false ? ' checked' : '') + ' /> Privacy blur when the app is in the background</label>' +
    '<div class="grid-2"><button class="btn ghost" data-action="set-pin">' + (Store.hasPin() ? 'Change PIN' : 'Set PIN') + '</button>' +
    (Store.hasPin() ? '<button class="btn ghost" data-action="remove-pin">Remove PIN</button>' : '<button class="btn ghost" data-action="save-security">Save security</button>') +
    '</div>' +
    (Store.hasPin() ? '<button class="btn ghost block mt-8" data-action="save-security">Save security</button>' : '') +
    '<button class="btn ghost block mt-8" data-action="lock-now">Lock Now</button>' +
    '<button class="btn ghost block mt-8" data-action="logout">Sign out</button>' +
  '</div>';
  }
  if (Store.isAdmin()) {
    html += '<div class="card"><h2>Team / Admins</h2>' +
      '<p class="muted small">Admins can add drivers or additional admins for this client only. Each client must keep at least one admin.</p>';
    (teamCache || []).forEach((u) => {
      html += '<div class="rem"><div class="rem-text"><b>' + esc(u.username || 'user') + '</b> · ' + esc(u.role) +
        (u.mustChangePassphrase ? ' · must change password' : '') + '</div>' +
        '<button class="btn ghost sm" data-action="team-toggle-role" data-username="' + esc(u.username) + '" data-role="' + esc(u.role) + '">' +
        (u.role === 'admin' ? 'Demote' : 'Make admin') + '</button>' +
        '<button class="btn ghost sm" data-action="team-remove" data-username="' + esc(u.username) + '">Remove</button></div>';
    });
    html += '<label for="team-username">New username</label><input id="team-username" autocomplete="off" />' +
      '<label for="team-pass">Temporary password</label><input id="team-pass" type="password" minlength="8" />' +
      '<label for="team-role">Role</label><select id="team-role"><option value="driver">driver</option><option value="admin">admin</option></select>' +
      '<button class="btn block mt-8" data-action="team-add">Add user</button></div>';
    html += '<div class="card"><h2>Admin audit log</h2>' +
      '<p class="muted small">Encrypted per-client security events. Visible to this client\'s admins only.</p>';
    if (!(auditCache || []).length) html += '<p class="muted small">No admin events yet.</p>';
    (auditCache || []).forEach((ev) => {
      html += '<div class="rem"><div class="rem-text"><b>' + esc(ev.type) + '</b> · ' + esc(ev.actor || '') +
        (ev.target ? ' → ' + esc(ev.target) : '') + '<br><span class="muted small">' + esc(ev.at || '') + '</span></div></div>';
    });
    html += '</div>';
  }

  const dayCount = Object.keys(state().days).length;
  html += '<div class="card"><h2>Backup &amp; data</h2>' +
    '<p class="muted small">' + dayCount + ' route day' + (dayCount === 1 ? '' : 's') + ', ' + state().history.length + ' history entries. Everything is stored only on this device for this client.</p>' +
    '<div class="grid-2"><button class="btn ghost" data-action="backup">Encrypted backup</button><button class="btn ghost" data-action="restore">Restore backup</button></div>' +
    '<input type="file" id="restore-file" accept="application/json,.json" hidden />' +
    '<div class="grid-2 mt-8"><button class="btn ghost" data-action="export-xlsx">Export daily .xlsx</button><button class="btn ghost" data-action="export-daily-csv">Export daily CSV</button></div>' +
    '<div class="grid-2 mt-8"><button class="btn ghost" data-action="export-csv">Export history CSV</button><button class="btn ghost" data-action="load-sample">Load Sample Route</button></div>' +
    '<hr class="sep" />' +
    '<button class="btn danger block" data-action="wipe-all">Wipe Current Account Data</button>' +
  '</div>';
  html += '<p class="muted small ta-center">Route Assistant · works offline</p>';
  return html;
}

function openTeamActionSheet() {
  if (!teamAction) return;
  const promote = teamAction.type === 'role' && teamAction.nextRole === 'admin';
  openSheet('<h2>' + (teamAction.type === 'remove' ? 'Remove user' : 'Change role') + '</h2>' +
    '<p class="muted small">' + esc(teamAction.username || '') + '</p>' +
    '<label for="team-admin-pass">Admin password</label><input id="team-admin-pass" type="password" autocomplete="current-password" />' +
    (promote ? '<label for="team-target-pass">User password</label><input id="team-target-pass" type="password" autocomplete="current-password" />' : '') +
    '<div class="grid-2 mt-10"><button class="btn ghost" data-action="team-action-cancel">Cancel</button>' +
    '<button class="btn" data-action="team-action-confirm">Confirm</button></div>');
}

function openSheet(html) {
  hideAutoNavBanner();
  const root = $('#sheet-root');
  root.innerHTML = '<div class="sheet-backdrop" data-action="sheet-backdrop"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
}
function emptyScanState() {
  return { busy: false, error: '', preview: '', progress: '', pages: [], imported: false, reviewStops: [] };
}

function clearPasteRouteText() {
  const area = $('#route-paste-text');
  if (area) area.value = '';
}

function closeSheet() {
  abortAiRequest();
  scanGeneration += 1;
  stopCameraTracks();
  scanState.busy = false;
  resetScanPages(scanState.pages);
  scanState = emptyScanState();
  clearPasteRouteText();
  pairingCodeMemory = '';
  $('#sheet-root').innerHTML = '';
}

function liveVoiceStartHtml() {
  if (!liveVoiceEligible() || liveVoiceIsActive() || currentTab !== 'route') return '';
  let html = '<button type="button" class="btn live-voice-start mb-12" data-action="live-voice-start">Start Live Voice</button>';
  const ratio = remainingLiveVoiceRatio(liveVoiceQuota.remainingSec, liveVoiceQuota.capSec);
  if (liveVoiceQuota.capSec && ratio < 0.2) {
    const mins = Math.max(0, Math.round((Number(liveVoiceQuota.remainingSec) || 0) / 60));
    html += '<p class="live-voice-remain">' + mins + ' min Live Voice left</p>';
  }
  return html;
}

function liveVoiceStateMeta(uiState) {
  if (uiState === 'speaking') return { label: 'Speaking', icon: '<span class="live-voice-wave" aria-hidden="true"><i></i><i></i><i></i></span>' };
  if (uiState === 'updating') return { label: 'Updating', icon: '<span class="live-voice-dot" aria-hidden="true"></span>' };
  if (uiState === 'quiet') return { label: 'Quiet Mode', icon: '<span class="live-voice-dot" aria-hidden="true"></span>' };
  if (uiState === 'fallback') return { label: 'Push-to-Talk Fallback', icon: icon('mic', 18) };
  return { label: 'Listening', icon: '<span class="live-voice-dot" aria-hidden="true"></span>' + icon('mic', 18) };
}

function renderLiveVoiceChrome() {
  const bar = $('#live-voice-bar');
  const hint = $('#quiet-mode-hint');
  if (!bar) return;
  const show = liveVoiceIsActive() && !Store.isLocked() && !Store.needsLogin();
  if (!show) {
    bar.hidden = true;
    bar.innerHTML = '';
    if (hint && !liveVoiceIsActive()) hint.hidden = true;
    return;
  }
  const uiState = getLiveVoiceUiState() || 'listening';
  const meta = liveVoiceStateMeta(uiState);
  const quietOn = getLiveVoiceQuietMode();
  bar.hidden = false;
  bar.dataset.state = uiState;
  bar.innerHTML =
    '<button type="button" class="btn ghost live-voice-quiet" data-action="live-voice-quiet" id="live-voice-quiet-btn">' + (quietOn ? 'Resume' : 'Quiet') + '</button>' +
    '<div class="live-voice-state" role="status">' + meta.icon + '<span>' + esc(meta.label) + '</span></div>' +
    '<button type="button" class="btn live-voice-end" data-action="live-voice-end">End Call</button>';
}

function showQuietModeHint() {
  const hint = $('#quiet-mode-hint');
  if (!hint) return;
  hint.hidden = false;
  hint.textContent = QUIET_MODE_HINT;
  clearTimeout(liveVoiceHintTimer);
  liveVoiceHintTimer = setTimeout(() => { hint.hidden = true; hint.textContent = ''; }, 6000);
}

function hideQuietModeHint() {
  const hint = $('#quiet-mode-hint');
  if (hint) { hint.hidden = true; hint.textContent = ''; }
  clearTimeout(liveVoiceHintTimer);
}

function showLiveVoiceActionToast(message, { undoable = true } = {}) {
  const el = $('#live-voice-toast');
  if (!el) return;
  el.hidden = false;
  el.innerHTML = '<span>' + esc(message) + '</span>' +
    (undoable ? '<button type="button" class="btn sm" data-action="live-voice-undo">Undo</button>' : '');
  clearTimeout(liveVoiceActionTimer);
  liveVoiceActionTimer = setTimeout(() => { el.hidden = true; el.innerHTML = ''; }, 4000);
}

function liveVoiceEntitlementToken() {
  if (typeof window !== 'undefined' && window.__RA_LIVE_VOICE_ENTITLEMENT__) return String(window.__RA_LIVE_VOICE_ENTITLEMENT__);
  const settings = state().settings || {};
  return settings.liveVoiceEntitlement ? String(settings.liveVoiceEntitlement) : '';
}

async function startLiveVoiceFromUi() {
  if (!liveVoiceEligible()) return;
  if (liveVoiceIsActive()) return;
  const firstCall = profile().quietModeHintSeen !== true;
  const result = await startLiveVoiceSession({
    store: Store,
    date: selectedDate,
    billingPlan: profile().billingPlan,
    proxyBase: AI_PROXY_BASE,
    entitlementToken: liveVoiceEntitlementToken(),
    firstCallHint: firstCall,
    onState: () => renderLiveVoiceChrome(),
    onHint: (text) => {
      if (text) showQuietModeHint();
      else hideQuietModeHint();
    },
    onToolResult: (name, toolResult) => {
      if (!toolResult || !toolResult.ok) return;
      if (name === 'set_quiet_mode') {
        renderLiveVoiceChrome();
        return;
      }
      if (name === 'get_next_stop' || name === 'get_route_summary') return;
      if (name === 'undo_last_voice_action') {
        hideAutoNavBanner();
        toast('Last change undone');
        render();
        return;
      }
      const labels = {
        mark_stop_status: 'Stop updated',
        set_stop_items: 'Items updated',
        append_stop_note: 'Note saved'
      };
      showLiveVoiceActionToast(labels[name] || 'Route updated');
      render();
      if (name === 'mark_stop_status') {
        maybeAutoNavigateAfterCompletion(
          toolResult.previousStatus,
          toolResult.status === 'delivered' ? 'done' : toolResult.status
        );
      }
    },
    onFallback: (info) => {
      const msg = info && info.code === 'QUOTA_EXHAUSTED'
        ? 'Live Voice time is used up. Switched to unlimited Push-to-Talk.'
        : ((info && info.error) || 'Live Voice dropped. Switched to Push-to-Talk.');
      toast(msg);
      speak(msg);
      render();
    },
    onTeardown: () => {
      hideQuietModeHint();
      renderLiveVoiceChrome();
    }
  });
  if (result && result.ok) {
    liveVoiceQuota = { remainingSec: result.remainingSec, capSec: result.capSec };
    if (firstCall) {
      Store.update((st) => { st.profile.quietModeHintSeen = true; });
      showQuietModeHint();
    }
    render();
    return;
  }
  render();
}

async function endLiveVoiceFromUi() {
  await teardownLiveVoice();
  hideQuietModeHint();
  const toastEl = $('#live-voice-toast');
  if (toastEl) { toastEl.hidden = true; toastEl.innerHTML = ''; }
  render();
}

function clearSessionBuffers() {
  abortAiRequest();
  stopVoiceSession();
  teardownLiveVoice({ notifyEnd: false });
  liveVoiceQuota = { remainingSec: null, capSec: null };
  stopCameraTracks();
  voiceState = 'idle';
  resetScanPages(scanState.pages);
  scanState = emptyScanState();
  lastManifestFile = null;
  scanGeneration += 1;
  productRows = [];
  bottleReturnsValue = 0;
  bottleReturnsManual = false;
  completeStopId = '';
  optimizeStatus = '';
  optimizeStatusWarn = false;
  optimizeBusy = false;
  pinBuffer = '';
  pinError = '';
  historyQuery = '';
  historyDate = '';
  todaySearchQuery = '';
  todaySearchScrollY = 0;
  todaySearchHistoryPushed = false;
  todaySearchAutoOpened = '';
  teamCache = [];
  auditCache = [];
  adminUnlockOpen = false;
  adminUnlockError = '';
  adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
  teamAction = null;
  pendingBackup = null;
  billingDraft = null;
  pendingRouteFile = null;
  routeFileUndo = null;
  dropRoutePushMemory();
  try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch (_) {}
  closeSheet();
  const lockRoot = $('#lock-root');
  if (lockRoot) lockRoot.innerHTML = '';
  const toastEl = $('#toast');
  if (toastEl) { toastEl.hidden = true; toastEl.textContent = ''; }
  const liveToast = $('#live-voice-toast');
  if (liveToast) { liveToast.hidden = true; liveToast.innerHTML = ''; }
  hideQuietModeHint();
  const voiceBar = $('#voice-status-bar');
  if (voiceBar) { voiceBar.hidden = true; voiceBar.textContent = ''; }
  const cameraFallback = $('#manifest-camera-fallback');
  const uploadInput = $('#manifest-upload-input');
  const routeFileInput = $('#route-file-input');
  if (cameraFallback) cameraFallback.value = '';
  if (uploadInput) uploadInput.value = '';
  if (routeFileInput) routeFileInput.value = '';
  clearPasteRouteText();
}

function logoutNow() {
  if (Store.isLocalTestSession() || isAccountBypassEnabled()) return;
  clearSessionBuffers();
  Store.logout();
  currentTab = 'route';
  selectedDate = todayKey();
  authMode = 'signin';
  authError = '';
  setupStep = 1;
  setupDraft = defaultSetupDraft();
  productImportPreview = [];
  applyPrivacyBlur(false);
  render();
}
function sheetOpen() { return !!$('#sheet-root').innerHTML; }

function stopFormSheet(stop) {
  const s = stop || makeStop({});
  const editing = !!(stop && stop.id);
  openSheet('<h2>' + (editing ? 'Edit stop' : 'Add stop') + '</h2>' +
    '<div class="grid-2"><div><label for="f-code">Stop number</label><input id="f-code" value="' + esc(s.stopNumber || s.code) + '" /></div>' +
    (useProducts() ? '<div><label for="f-tags">Items / tags</label><input id="f-tags" value="' + esc((s.tags || []).join(', ')) + '" placeholder="Water, Salt" /></div>' : '<div></div>') + '</div>' +
    '<label for="f-name">Customer name</label><input id="f-name" value="' + esc(s.customerName || s.name) + '" />' +
    '<label for="f-account">' + esc(STOP_ACCOUNT_LABEL) + '</label><input id="f-account" inputmode="numeric" autocomplete="off" value="' + esc(s.accountNumber || '') + '" />' +
    '<label for="f-address">Address</label><input id="f-address" value="' + esc(s.address) + '" />' +
    '<label for="f-notes">Access / delivery notes</label><textarea id="f-notes" enterkeyhint="done" class="notes-short">' + esc(s.notes) + '</textarea>' +
    '<label class="check-row"><input type="checkbox" id="f-willcall"' + (s.willCall ? ' checked' : '') + ' /> Will Call</label>' +
    pinEditorHtml('stop', s) +
    '<details><summary class="muted small">Coordinates (optional)</summary><div class="grid-2"><div><label for="f-lat">Latitude</label><input id="f-lat" inputmode="decimal" value="' + (s.lat ?? '') + '" /></div>' +
    '<div><label for="f-lng">Longitude</label><input id="f-lng" inputmode="decimal" value="' + (s.lng ?? '') + '" /></div></div></details>' +
    '<div class="sheet-actions">' + (editing ? '<button class="btn danger" data-action="delete-stop" data-id="' + s.id + '">Delete</button>' : '') +
    '<button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn" data-action="save-stop" data-id="' + (editing ? s.id : '') + '">Save</button></div>');
}

function importSheet() {
  openSheet('<h2>Paste / Import stops</h2>' +
    '<p class="muted small">One stop per line. Works with CSV, TSV, or plain lines. A header row is detected automatically.</p>' +
    '<textarea id="import-text" placeholder="code, name, address, notes, items&#10;S1, Oak St Bakery, 120 Oak St, Side door, Water"></textarea>' +
    '<label class="btn ghost block mt-8">Choose a .csv / .tsv / .txt file<input type="file" id="import-file" accept=".csv,.tsv,.txt,text/*" hidden /></label>' +
    '<label class="check-row"><input type="checkbox" id="import-replace" /> Replace current stops for this day</label>' +
    '<div id="import-preview" class="notice" hidden></div>' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn" data-action="do-import">Import</button></div>');
}

let productRows = [];
let bottleReturnsValue = 0;
let bottleReturnsManual = false;
let completeStopId = '';

function countsFromRows() {
  const counts = {};
  for (const row of productRows) {
    const qty = parseQtyInput(row.qty);
    if (!row.itemId || !qty) continue;
    counts[row.itemId] = (counts[row.itemId] || 0) + qty;
  }
  return counts;
}

function syncAutoReturns() {
  if (bottleReturnsManual) return;
  bottleReturnsValue = computeAutoBottleReturns(countsFromRows(), itemTypes());
}

function productRowHtml(row, idx) {
  const options = itemTypes().map((t) => '<option value="' + esc(t.id) + '"' + (t.id === row.itemId ? ' selected' : '') + '>' + esc(productLabel(t, displayMode())) + '</option>').join('');
  const canRemove = productRows.length > 1;
  return '<div class="product-row' + (canRemove ? '' : ' no-remove') + '" data-row="' + idx + '">' +
    '<select class="product-select" data-action="product-select" data-row="' + idx + '" aria-label="Product">' + options + '</select>' +
    '<div class="qty-stepper">' +
      '<button type="button" class="btn ghost" data-action="row-dec" data-row="' + idx + '" aria-label="Fewer">−</button>' +
      '<input type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" data-row-qty="' + idx + '" value="' + esc(qtyDisplayValue(row.qty)) + '" placeholder="0" aria-label="Quantity" />' +
      '<button type="button" class="btn ghost" data-action="row-inc" data-row="' + idx + '" aria-label="More">+</button>' +
    '</div>' +
    (canRemove ? '<button type="button" class="remove-row-btn" data-action="remove-row" data-row="' + idx + '" aria-label="Remove product row">✕</button>' : '') +
  '</div>';
}

function isQtyField(el) {
  return !!(el && ((el.dataset && el.dataset.rowQty != null) || el.id === 'bottle-returns'));
}

function sanitizeQtyField(el) {
  if (!isQtyField(el)) return;
  if (isBlankQtyValue(el.value)) el.value = '';
  el.placeholder = '0';
}

function sanitizeQtyFields(root = document) {
  root.querySelectorAll('[data-row-qty], #bottle-returns').forEach(sanitizeQtyField);
}

function renderCompleteProducts() {
  const wrap = $('#product-rows');
  if (!wrap) return;
  wrap.innerHTML = productRows.map(productRowHtml).join('');
  const ret = $('#bottle-returns');
  if (ret) ret.value = qtyDisplayValue(bottleReturnsValue);
  sanitizeQtyFields($('#sheet-root') || document);
  const hint = $('#returns-hint');
  if (hint) hint.textContent = bottleReturnsManual ? 'Manual bottle return count.' : 'Auto-matched to eligible water bottles — tap to adjust.';
}

function completeSheet(stop, draft = null) {
  completeStopId = stop.id;
  const last = Store.getLastDeliveryForStop(stop, { excludeDate: selectedDate });
  const noteValue = draft && draft.note != null ? draft.note : (stop.logNote || '');
  if (!useProducts()) {
    openSheet('<h2>' + (stop.status === 'done' ? 'Edit stop' : 'Complete stop') + '</h2>' +
      '<div class="muted">' + esc(formatStopDisplay(stop)) + (stop.willCall ? ' <span class="badge willcall">Will Call</span>' : '') + '</div>' +
      '<label for="c-note">Quick note (optional)</label>' +
      '<input id="c-note" enterkeyhint="done" autocomplete="off" value="' + esc(noteValue) + '" />' +
      '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
      '<button class="btn success" data-action="save-complete" data-id="' + stop.id + '">' + (stop.status === 'done' ? 'Save' : 'Complete') + '</button></div>');
    return;
  }
  if (draft && Array.isArray(draft.productRows) && draft.productRows.length) {
    productRows = draft.productRows.map((row) => ({ itemId: row.itemId, qty: Number(row.qty) || 0 }));
    bottleReturnsManual = !!draft.bottleReturnsManual;
    bottleReturnsValue = Number(draft.bottleReturnsValue) || 0;
  } else {
    const existing = stop.counts || {};
    const entries = Object.entries(existing).filter(([, n]) => Number(n) > 0);
    productRows = entries.length
      ? entries.map(([itemId, qty]) => ({ itemId, qty: Number(qty) || 0 }))
      : [{ itemId: itemTypes()[0] ? itemTypes()[0].id : '', qty: 0 }];
    bottleReturnsManual = !!stop.bottleReturnsManuallyEdited;
    bottleReturnsValue = bottleReturnsManual ? (Number(stop.bottleReturns) || 0) : computeAutoBottleReturns(countsFromRows(), itemTypes());
  }
  const showReturns = returnsEnabled(itemTypes());
  openSheet('<h2>' + (stop.status === 'done' ? 'Edit counts' : 'Complete stop') + '</h2>' +
    '<div class="muted">' + esc(formatStopDisplay(stop)) + (stop.willCall ? ' <span class="badge willcall">Will Call</span>' : '') + '</div>' +
    (last && last.summary ? '<p class="muted small">Last delivered: ' + esc(last.summary) + ' <button class="btn ghost sm" data-action="repeat-last" data-id="' + stop.id + '">Repeat last</button></p>' : '') +
    '<div id="product-rows" class="product-rows">' + productRows.map(productRowHtml).join('') + '</div>' +
    '<button type="button" class="add-product-btn" data-action="add-product-row">+ Add product</button>' +
    (showReturns ? '<div class="returns-row">' +
      '<div class="returns-label"><strong>' + icon('bottle', 16) + ' Bottle Returns</strong><span id="returns-hint">' +
        (bottleReturnsManual ? 'Manual bottle return count.' : 'Auto-matched to eligible water bottles — tap to adjust.') +
      '</span></div>' +
      '<div class="qty-stepper">' +
        '<button type="button" class="btn ghost" data-action="returns-dec" aria-label="Fewer returns">−</button>' +
        '<input type="text" inputmode="decimal" autocomplete="off" id="bottle-returns" value="' + esc(qtyDisplayValue(bottleReturnsValue)) + '" placeholder="0" aria-label="Bottle returns" />' +
        '<button type="button" class="btn ghost" data-action="returns-inc" aria-label="More returns">+</button>' +
      '</div>' +
    '</div>' : '') +
    '<label for="c-note">Quick note (optional)</label>' +
    '<input id="c-note" enterkeyhint="done" autocomplete="off" value="' + esc(noteValue) + '" />' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn success" data-action="save-complete" data-id="' + stop.id + '">' + (stop.status === 'done' ? 'Save' : 'Complete') + '</button></div>');
  sanitizeQtyFields($('#sheet-root') || document);
}

function attemptedSheet(stop) {
  const noteValue = stop.logNote || '';
  openSheet('<h2>Attempted — Nothing Delivered</h2>' +
    '<p class="muted">' + esc(formatStopDisplay(stop)) + '</p>' +
    '<p class="muted small">Use this when you reached the stop but delivered nothing, such as a locked door or product already on hand.</p>' +
    '<label for="c-note">Note (optional)</label>' +
    '<input id="c-note" enterkeyhint="done" autocomplete="off" value="' + esc(noteValue) + '" placeholder="e.g. closed" />' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn attempted" data-action="save-attempted" data-id="' + stop.id + '">Save attempted</button></div>');
}

function moreRouteSheet() {
  const stops = stopsOf();
  openSheet('<h2>Route options</h2><div class="stack">' +
    '<label class="btn ghost block" for="route-file-input">' + esc(ROUTE_FILE_IMPORT) + '</label>' +
    '<button class="btn ghost block" data-action="import">Paste / Import</button>' +
    '<button class="btn ghost block" data-action="reverse-pending"' + (stops.length < 2 ? ' disabled' : '') + '>Reverse pending stops</button>' +
    '<button class="btn ghost block" data-action="sort-code"' + (stops.length < 2 ? ' disabled' : '') + '>Sort by stop code</button>' +
    '<button class="btn ghost block" data-action="load-sample">Load Sample Route</button>' +
    '<button class="btn ghost block" data-action="carry-skipped">Carry over attempted &amp; skipped from previous day</button>' +
    '<button class="btn ghost block" data-action="carry-forward"' + (!stops.length ? ' disabled' : '') + '>Copy stops to another day…</button>' +
    '<button class="btn ghost block" data-action="export-xlsx">Export daily .xlsx</button>' +
    '<button class="btn ghost block" data-action="export-daily-csv">Export daily CSV</button>' +
    '<button class="btn danger block" data-action="clear-day"' + (!stops.length ? ' disabled' : '') + '>Clear this day\'s stops</button>' +
    '</div><div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Close</button></div>');
}

function reminderSheet(r, bucket) {
  const rem = r || { text: '', bucket: bucket || 'start', repeat: true, dueDate: '' };
  openSheet('<h2>' + (r ? 'Edit reminder' : 'Add reminder') + '</h2>' +
    '<label for="r-text">Reminder</label><input id="r-text" value="' + esc(rem.text) + '" />' +
    '<label for="r-bucket">When</label><select id="r-bucket">' + REMINDER_BUCKETS.map(([k, l]) => '<option value="' + k + '"' + (rem.bucket === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
    '<label for="r-date">Due date (Custom only, optional)</label><input type="date" id="r-date" value="' + esc(rem.dueDate || '') + '" />' +
    '<label class="check-row"><input type="checkbox" id="r-repeat"' + (rem.repeat !== false ? ' checked' : '') + ' /> Repeats every day</label>' +
    '<div class="sheet-actions">' + (r ? '<button class="btn danger" data-action="delete-reminder" data-id="' + r.id + '">Delete</button>' : '') +
    '<button class="btn ghost" data-action="close-sheet">Cancel</button><button class="btn" data-action="save-reminder" data-id="' + (r ? r.id : '') + '">Save</button></div>');
}

function itemSheet(t) {
  openSheet('<h2>' + (t ? 'Edit product' : 'Add product') + '</h2>' +
    '<label for="i-name">Name</label><input id="i-name" value="' + esc(t ? t.name : '') + '" />' +
    '<label for="i-code">Code (optional)</label><input id="i-code" value="' + esc(t ? (t.code || '') : '') + '" />' +
    '<label class="check-row"><input type="checkbox" id="i-pieces"' + (!t || t.countsPieces ? ' checked' : '') + ' /> Count toward Total pieces</label>' +
    '<label class="check-row"><input type="checkbox" id="i-returns"' + (t && (t.autoReturnBottle || t.trackReturns) ? ' checked' : '') + ' /> Track returns (e.g. bottle returns)</label>' +
    '<div class="sheet-actions">' + (t && itemTypes().length > 1 ? '<button class="btn danger" data-action="delete-item" data-id="' + t.id + '">Delete</button>' : '') +
    '<button class="btn ghost" data-action="close-sheet">Cancel</button><button class="btn" data-action="save-item" data-id="' + (t ? t.id : '') + '">Save</button></div>');
}

function readDepotDraftFromDom() {
  if (!$('#ds-label')) return;
  const read = (p) => ({
    label: sanitizeText($('#' + p + '-label').value, 80),
    address: sanitizeText($('#' + p + '-address').value, 240),
    lat: toNumOrNull($('#' + p + '-lat').value),
    lng: toNumOrNull($('#' + p + '-lng').value)
  });
  const ds = read('ds');
  const same = $('#de-same') ? $('#de-same').checked : true;
  const de = same ? { ...ds, sameAsStart: true } : { ...read('de'), sameAsStart: false };
  Store.update((st) => {
    const prevStartPin = pinFromObject(st.settings.depotStart);
    const prevEndPin = pinFromObject(st.settings.depotEnd);
    st.settings.depotStart = { ...st.settings.depotStart, ...ds };
    st.settings.depotEnd = { ...st.settings.depotEnd, ...de };
    if (prevStartPin) {
      st.settings.depotStart.lat = prevStartPin.lat;
      st.settings.depotStart.lng = prevStartPin.lng;
      st.settings.depotStart.pinSet = true;
      st.settings.depotStart.hasCustomPin = true;
      st.settings.depotStart.locationPin = { ...prevStartPin };
    }
    if (!same && prevEndPin) {
      st.settings.depotEnd.lat = prevEndPin.lat;
      st.settings.depotEnd.lng = prevEndPin.lng;
      st.settings.depotEnd.pinSet = true;
      st.settings.depotEnd.hasCustomPin = true;
      st.settings.depotEnd.locationPin = { ...prevEndPin };
    }
  });
}

function depotsSheet() {
  const s = state().settings;
  const f = (p, dp) => '<label for="' + p + '-label">Label</label><input id="' + p + '-label" value="' + esc(dp.label || '') + '" placeholder="e.g. Warehouse" />' +
    '<label for="' + p + '-address">Address</label><input id="' + p + '-address" value="' + esc(dp.address || '') + '" />' +
    '<div class="grid-2"><div><label for="' + p + '-lat">Latitude (optional)</label><input id="' + p + '-lat" inputmode="decimal" value="' + (dp.lat ?? '') + '" /></div>' +
    '<div><label for="' + p + '-lng">Longitude (optional)</label><input id="' + p + '-lng" inputmode="decimal" value="' + (dp.lng ?? '') + '" /></div></div>';
  openSheet('<h2>Start / End depot</h2>' + f('ds', s.depotStart) +
    pinEditorHtml('depot-start', s.depotStart) +
    '<hr class="sep" /><label class="check-row"><input type="checkbox" id="de-same"' + (s.depotEnd.sameAsStart ? ' checked' : '') + ' /> End at the same place as start</label>' +
    '<div id="de-fields"' + (s.depotEnd.sameAsStart ? ' hidden' : '') + '>' + f('de', s.depotEnd) + pinEditorHtml('depot-end', s.depotEnd) + '</div>' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button><button class="btn" data-action="save-depots">Save</button></div>');
}

function stopCameraTracks() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => {
      try { track.stop(); } catch (_) {}
    });
    cameraStream = null;
  }
  const video = $('#manifest-camera-video');
  if (video) {
    try { video.pause(); } catch (_) {}
    video.srcObject = null;
  }
}

function scanPageListHtml() {
  if (!scanState.pages.length) return '';
  return '<div class="scan-pages" role="list">' + scanState.pages.map((page, index) => {
    const status = page.status === 'failed'
      ? 'Failed'
      : page.status === 'done'
        ? 'Scanned'
        : page.status === 'scanning'
          ? 'Scanning'
          : 'Queued';
    return '<div class="scan-page" role="listitem" data-page-index="' + index + '">' +
      (page.previewUrl ? '<img alt="Manifest page ' + (index + 1) + '" src="' + esc(page.previewUrl) + '" />' : '') +
      '<div class="scan-page-meta"><strong>Page ' + (index + 1) + '</strong><span>' + status +
        (page.status === 'done' && Array.isArray(page.stops) ? ' · ' + page.stops.length + ' stop' + (page.stops.length === 1 ? '' : 's') : '') +
      '</span></div>' +
      (scanState.busy ? '' : '<button type="button" class="btn ghost sm" data-action="remove-manifest-page" data-index="' + index + '">Remove</button>') +
    '</div>';
  }).join('') + '</div>';
}

function readScanReviewEdits() {
  if (!Array.isArray(scanState.reviewStops)) return;
  scanState.reviewStops.forEach((row, index) => {
    const acct = document.querySelector('[data-review-account="' + index + '"]');
    const stopNum = document.querySelector('[data-review-stop="' + index + '"]');
    if (acct) row.accountNumber = asAccountNumber(acct.value);
    if (stopNum) {
      row.stopNumber = String(stopNum.value || '').trim();
      row.code = row.stopNumber;
    }
  });
}

function scanReviewHtml() {
  const rows = Array.isArray(scanState.reviewStops) ? scanState.reviewStops : [];
  if (!rows.length) return '';
  let html = '<div class="scan-review" id="scan-review">' +
    '<h3>' + esc(SCAN_REVIEW_TITLE) + '</h3>' +
    '<p class="muted small">' + esc(SCAN_REVIEW_HINT) + '</p>';
  rows.forEach((row, index) => {
    html += '<article class="scan-review-row" data-review-index="' + index + '">' +
      '<div class="scan-review-name">' + esc(row.customerName || row.name || 'Unnamed stop') + '</div>' +
      '<div class="muted small">' + esc(row.address || '') + '</div>' +
      '<label for="scan-stop-' + index + '">' + esc(SCAN_REVIEW_STOP_LABEL) + '</label>' +
      '<input id="scan-stop-' + index + '" data-review-stop="' + index + '" value="' + esc(row.stopNumber || '') + '" />' +
      '<label for="scan-acct-' + index + '">' + esc(SCAN_REVIEW_ACCOUNT_LABEL) + '</label>' +
      '<input id="scan-acct-' + index + '" data-review-account="' + index + '" inputmode="numeric" autocomplete="off" value="' + esc(row.accountNumber || '') + '" />';
    for (const flag of row.flags || []) {
      if (flag.type === 'mismatch') {
        html += '<div class="notice warn" role="status">' + esc(accountMismatchText(flag.savedAccount)) + '</div>' +
          '<div class="grid-2 mt-8">' +
            '<button type="button" class="btn ghost sm" data-action="scan-use-saved-account" data-index="' + index + '">' + esc(SCAN_USE_SAVED_ACCOUNT) + '</button>' +
            '<button type="button" class="btn ghost sm" data-action="scan-use-scanned-account" data-index="' + index + '">' + esc(SCAN_USE_SCANNED_ACCOUNT) + '</button>' +
          '</div>';
      } else if (flag.type === 'low-confidence') {
        html += '<div class="notice warn" role="status">' + esc(SCAN_LOW_CONFIDENCE) + '</div>';
      } else if (flag.type === 'digit-count') {
        html += '<div class="notice warn" role="status">' + esc(SCAN_DIGIT_COUNT) + '</div>';
      } else if (flag.type === 'duplicate-account') {
        html += '<div class="notice warn" role="status">' + esc(SCAN_DUPLICATE_ACCOUNT) + '</div>';
      }
    }
    html += '</article>';
  });
  html += '</div>';
  return html;
}

function prepareScanReview() {
  const stops = prepareClientManifestStops(mergeManifestPageStops(scanState.pages, profile()), profile());
  const saved = collectSavedCustomerStops(state(), { excludeDate: selectedDate });
  scanState.reviewStops = flagScanReviewRows(stops, saved, profile());
}

function extractedScanStopCount() {
  const source = (scanState.reviewStops && scanState.reviewStops.length)
    ? scanState.reviewStops
    : mergeManifestPageStops(scanState.pages, profile());
  return finalizeClientManifestStops(source, profile()).length;
}

function scanSheet() {
  stopCameraTracks();
  readScanReviewEdits();
  const queued = scanState.pages.length;
  const queuedCount = scanState.pages.filter((p) => p.status === 'queued').length;
  const failed = failedManifestPages(scanState.pages);
  const extracted = extractedScanStopCount();
  const canScan = !scanState.busy && queuedCount > 0;
  openSheet('<h2>Scan Manifest</h2>' +
    '<p class="muted small">Take Photo opens the camera. Upload Photo can pick one or more pictures (' + esc(PHOTO_ACCEPT_HINT) + '). Add more pages before or after a scan. Photos are sent only to the scan helper and are not stored.</p>' +
    scanPageListHtml() +
    (scanState.preview && !queued ? '<img class="scan-preview" alt="Manifest preview" src="' + scanState.preview + '" />' : '') +
    (scanState.busy && scanState.progress ? '<div class="notice" role="status">' + esc(scanState.progress) + '</div>' : '') +
    (scanState.busy && !scanState.progress ? '<div class="notice" role="status">Scanning manifest photo…</div>' : '') +
    (scanState.error ? '<div class="notice warn" role="alert">' + esc(scanState.error) + '</div>' : '') +
    '<div class="scan-actions">' +
      (scanState.busy ? '' : '<button class="btn' + (queued ? ' ghost' : '') + '" data-action="take-manifest-photo">' + (queued ? 'Add page photo' : 'Take Photo') + '</button>') +
      (scanState.busy ? '' : '<button class="btn ghost" data-action="upload-manifest-photo">' + (queued ? 'Add more pages' : 'Upload Photo') + '</button>') +
      (canScan ? '<button class="btn" data-action="scan-manifest-pages">Scan ' + queuedCount + ' page' + (queuedCount === 1 ? '' : 's') + '</button>' : '') +
      (!scanState.busy && failed.length ? '<button class="btn outline" data-action="retry-scan">Retry failed page' + (failed.length === 1 ? '' : 's') + '</button>' : '') +
      (!scanState.busy && extracted > 0 ? '<button class="btn" data-action="import-scanned-stops">' + esc(SCAN_REVIEW_IMPORT) + ' (' + extracted + ')</button>' : '') +
    '</div>' +
    scanReviewHtml() +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Close</button></div>');
}

function cameraSheet() {
  openSheet('<h2>Take Photo</h2>' +
    '<p class="muted small">Line up the manifest, then tap Snap Photo.</p>' +
    '<div class="camera-viewfinder"><video id="manifest-camera-video" autoplay playsinline muted></video></div>' +
    '<div class="camera-shutter-row">' +
      '<button class="btn ghost" data-action="cancel-camera">Cancel</button>' +
      '<button class="btn" data-action="snap-manifest-photo">Snap Photo</button>' +
    '</div>');
  const video = $('#manifest-camera-video');
  if (video && cameraStream) {
    video.srcObject = cameraStream;
    const play = video.play();
    if (play && typeof play.catch === 'function') play.catch(() => {});
  }
}

async function openManifestCamera() {
  stopCameraTracks();
  armIntentionalPicker();
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    $('#manifest-camera-fallback').click();
    return;
  }
  let openFallback = false;
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false
    });
    cameraSheet();
  } catch (_) {
    stopCameraTracks();
    openFallback = true;
  } finally {
    disarmIntentionalPicker();
  }
  if (openFallback) {
    armIntentionalPicker();
    $('#manifest-camera-fallback').click();
  }
}

async function snapManifestPhoto() {
  const video = $('#manifest-camera-video');
  if (!video || !video.videoWidth || !video.videoHeight) {
    toast('Camera is still starting. Try Snap Photo again.');
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  stopCameraTracks();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) {
    scanState.error = 'Could not capture that photo. Try again.';
    scanSheet();
    return;
  }
  const file = new File([blob], 'manifest.jpg', { type: 'image/jpeg' });
  queueManifestFiles([file]);
}

function findStop(id) { return stopsOf().find((s) => s.id === id); }

function stopDetailSheet(stop) {
  if (!stop) return;
  const pending = stop.status === 'pending';
  openSheet('<div id="stop-detail">' +
    '<h2>' + esc(STOP_DETAIL_TITLE) + '</h2>' +
    '<div class="stop-name">' + esc(formatStopDisplay(stop)) + statusBadge(stop) + '</div>' +
    (stop.accountNumber ? '<p><b>' + esc(STOP_ACCOUNT_LABEL) + ':</b> ' + esc(stop.accountNumber) + '</p>' : '') +
    '<div class="stop-address">' + esc(stop.address || '') + '</div>' +
    stopNotesHtml(stop) +
    '<div class="stop-actions mt-10">' + navigateButtonHtml(stop) +
      (pending
        ? '<button class="btn success" data-action="complete" data-id="' + stop.id + '">Complete</button>' +
          '<button class="btn attempted" data-action="attempted" data-id="' + stop.id + '">Attempted</button>' +
          '<button class="btn ghost" data-action="skip" data-id="' + stop.id + '">Skip</button>'
        : '<button class="btn ghost" data-action="undo" data-id="' + stop.id + '">Undo</button>') +
      '<button class="btn ghost" data-action="edit-stop" data-id="' + stop.id + '">Edit</button>' +
    '</div>' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Close</button></div></div>');
}


function setTodaySearchQuery(value) {
  const next = String(value == null ? '' : value);
  if (!todaySearchQuery && next) todaySearchScrollY = window.scrollY || 0;
  todaySearchQuery = next;
  if (next && !todaySearchHistoryPushed) {
    try { history.pushState({ raUi: 'today-search' }, ''); todaySearchHistoryPushed = true; } catch (_) {}
  }
  const pos = $('#today-search') ? $('#today-search').selectionStart : next.length;
  render();
  const again = $('#today-search');
  if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) {} }
  maybeAutoOpenExactAccount();
}

function clearTodaySearch() {
  todaySearchQuery = '';
  todaySearchAutoOpened = '';
  const y = todaySearchScrollY || 0;
  const pushed = todaySearchHistoryPushed;
  todaySearchHistoryPushed = false;
  render();
  try { window.scrollTo(0, y); } catch (_) {}
  if (pushed) {
    try { history.back(); } catch (_) {}
  }
}

function maybeAutoOpenExactAccount() {
  const matches = exactAccountMatchStops(stopsOf(), todaySearchQuery);
  if (matches.length !== 1) {
    todaySearchAutoOpened = '';
    return;
  }
  const stop = matches[0];
  if (todaySearchAutoOpened === stop.id) return;
  todaySearchAutoOpened = stop.id;
  stopDetailSheet(stop);
}

function moveStop(id, delta) {
  const stops = stopsOf();
  const i = stops.findIndex((s) => s.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= stops.length) return;
  Store.update(() => { const [x] = stops.splice(i, 1); stops.splice(j, 0, x); });
  render();
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
}

function download(filename, text, type) {
  downloadBlob(filename, new Blob([text], { type: type || 'text/plain' }));
}

function exportDate() {
  return historyDate || selectedDate;
}

function dailyDay() {
  return Store.getDay(exportDate(), false) || { date: exportDate(), stops: [], phaseTimes: {} };
}

function historyCsv() {
  const types = itemTypes();
  const rows = [['Date', 'Time', 'Stop Number', 'Customer Name', 'Address', 'Status'].concat(useProducts() ? ['Bottle Returns', 'Total Pieces'].concat(types.map((t) => productLabel(t, displayMode()))) : [], ['Notes'])];
  const sorted = state().history.slice().sort((a, b) => String(a.completedAt).localeCompare(String(b.completedAt)));
  for (const h of sorted) {
    const base = [h.date, fmtTime(h.completedAt), h.stopNumber || h.code, h.customerName || h.name, h.address, STOP_STATUS_LABELS[h.status] || h.status];
    rows.push(useProducts()
      ? base.concat([h.bottleReturns || 0, h.pieces || 0], types.map((t) => (h.counts && h.counts[t.id]) || 0), [h.notes || ''])
      : base.concat([h.notes || '']));
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function addStops(list, replace, { filePins = false, date = selectedDate } = {}) {
  const targetDate = date || selectedDate;
  Store.getDay(targetDate, true);
  const added = [];
  Store.update((st) => {
    const d = st.days[targetDate];
    if (replace) d.stops = [];
    for (const p of list) {
      const stop = applySavedPinToStop(makeStop(p), st.settings.locationPins || {});
      if (hasCustomPin(stop) && stop.pinSource !== 'route-file') {
        delete stop.pinSource;
      }
      if (filePins && !hasCustomPin(stop) && p && p.lat != null && p.lng != null) {
        applyPinToTarget(stop, { lat: p.lat, lng: p.lng });
        stop.pinSource = 'route-file';
      }
      d.stops.push(stop);
      added.push(stop);
    }
  });
  return added;
}

function cloneDayStops(stops) {
  return JSON.parse(JSON.stringify(Array.isArray(stops) ? stops : []));
}

function dayHasFinishedStops(stops) {
  return finishedStopCount(stops) > 0;
}

function finishedStopCount(stops) {
  return (Array.isArray(stops) ? stops : []).filter((stop) => stop && (stop.status === 'done' || stop.status === 'attempted')).length;
}

function syncPasteImportButton() {
  const area = $('#route-paste-text');
  const btn = document.querySelector('[data-action="route-paste-import"]');
  if (!btn) return;
  btn.disabled = !String(area && area.value || '').trim();
}

function showPasteRouteError(message) {
  const box = $('#route-paste-error');
  if (!box) return;
  box.hidden = false;
  box.textContent = String(message || '');
}

function pasteRouteSheet() {
  if (Store.needsLogin() || Store.isLocked()) return;
  openSheet('<h2>' + esc(ROUTE_FILE_PASTE) + '</h2>' +
    '<p class="muted small">' + esc(ROUTE_FILE_PASTE_HINT) + '</p>' +
    '<textarea id="route-paste-text" class="mono" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea>' +
    '<div id="route-paste-error" class="notice warn" hidden></div>' +
    '<div class="sheet-actions">' +
      '<button class="btn ghost" data-action="route-paste-cancel">' + esc(ROUTE_FILE_PASTE_CANCEL) + '</button>' +
      '<button class="btn" data-action="route-paste-import" disabled>' + esc(ROUTE_FILE_PASTE_IMPORT) + '</button>' +
    '</div>');
  syncPasteImportButton();
}

function acceptValidatedRouteFile(result) {
  pendingRouteFile = {
    date: result.date,
    stops: result.stops,
    summary: result.summary
  };
  if (result.date !== selectedDate) {
    routeFileDateSheet(result.date);
    return;
  }
  proceedRouteFileImport(selectedDate);
}

function importPastedRoute() {
  if (Store.needsLogin() || Store.isLocked()) return;
  const area = $('#route-paste-text');
  let text = area ? String(area.value || '') : '';
  if (!text.trim()) {
    text = '';
    syncPasteImportButton();
    return;
  }
  const result = validatePastedRouteText(text, { profile: profile() });
  text = '';
  if (!result.ok) {
    showPasteRouteError(routePasteUserError(result));
    return;
  }
  clearPasteRouteText();
  closeSheet();
  acceptValidatedRouteFile(result);
}

function dropPendingRouteFile() {
  pendingRouteFile = null;
}

function routeFileDateSheet(date) {
  const label = fmtDate(date);
  openSheet('<h2>' + esc(routeFileDateAskText(label)) + '</h2>' +
    '<div class="sheet-actions">' +
      '<button class="btn ghost" data-action="route-file-cancel">' + esc(ROUTE_FILE_REPLACE_CANCEL) + '</button>' +
      '<button class="btn" data-action="route-file-use-date">' + esc(routeFileDateConfirmText(label)) + '</button>' +
    '</div>');
}

function routeFileReplaceSheet(currentCount, incomingCount) {
  openSheet('<h2>' + esc(routeFileReplaceText(currentCount, incomingCount)) + '</h2>' +
    '<div class="sheet-actions">' +
      '<button class="btn ghost" data-action="route-file-cancel">' + esc(ROUTE_FILE_REPLACE_CANCEL) + '</button>' +
      '<button class="btn danger" data-action="route-file-replace">' + esc(ROUTE_FILE_REPLACE_CONFIRM) + '</button>' +
    '</div>');
}

function routeFileBlockedSheet(finishedCount, date) {
  openSheet('<h2>' + esc(routeFileReplaceBlockedText(finishedCount, fmtDate(date))) + '</h2>' +
    '<div class="sheet-actions">' +
      '<button class="btn" data-action="route-file-cancel">' + esc(ROUTE_FILE_REPLACE_BLOCKED_OK) + '</button>' +
    '</div>');
}

function clearRouteFileUndo() {
  routeFileUndo = null;
}

function maybeClearRouteFileUndoForDay(date) {
  if (!routeFileUndo) return;
  if (date && routeFileUndo.date !== date) {
    clearRouteFileUndo();
    return;
  }
  const stops = ((Store.getDay(routeFileUndo.date, false) || {}).stops) || [];
  if (dayHasFinishedStops(stops)) clearRouteFileUndo();
}

function proceedRouteFileImport(targetDate) {
  if (!pendingRouteFile) return;
  if (Store.needsLogin() || Store.isLocked()) {
    dropPendingRouteFile();
    return;
  }
  selectedDate = targetDate;
  const existing = ((Store.getDay(targetDate, false) || {}).stops) || [];
  if (dayHasFinishedStops(existing)) {
    dropPendingRouteFile();
    render();
    routeFileBlockedSheet(finishedStopCount(existing), targetDate);
    return;
  }
  const mapped = pendingRouteFile.stops.map(mapRouteFileStopToScan);
  const finalized = finalizeClientManifestStops(mapped, profile());
  if (existing.length) {
    pendingRouteFile.incomingCount = finalized.length;
    routeFileReplaceSheet(existing.length, finalized.length);
    return;
  }
  commitRouteFileImport(false);
}

function commitRouteFileImport(replace) {
  if (!pendingRouteFile) return;
  if (Store.needsLogin() || Store.isLocked()) {
    dropPendingRouteFile();
    return;
  }
  const mapped = pendingRouteFile.stops.map(mapRouteFileStopToScan);
  const prepared = prepareClientManifestStops(mapped, profile());
  const stops = finalizeClientManifestStops(mapped, profile());
  const merged = Math.max(0, prepared.length - stops.length);
  const notice = routeFileImportedText(stops.length, merged);
  if (replace) {
    routeFileUndo = { date: selectedDate, stops: cloneDayStops(stopsOf()), notice };
  } else {
    routeFileUndo = null;
  }
  const added = addStops(stops, replace, { filePins: true });
  dropPendingRouteFile();
  closeSheet();
  render();
  toast(notice);
  maybeOpenPastDueReview(added);
}

async function readRouteFile(file) {
  if (Store.needsLogin() || Store.isLocked()) return;
  if (!file) return;
  if (Number(file.size) > ROUTE_FILE_MAX_BYTES) {
    toast(ROUTE_FILE_TOO_LARGE);
    return;
  }
  let text = '';
  try {
    text = await file.text();
  } catch (_) {
    toast(ROUTE_FILE_BAD);
    return;
  }
  const result = validateRouteFileText(text, { byteLength: file.size, profile: profile() });
  text = '';
  if (!result.ok) {
    toast(routeFileUserError(result));
    return;
  }
  acceptValidatedRouteFile(result);
}

function pastDueReviewSheet() {
  if (!pastDueReviewState || !pastDueReviewState.rows.length) return;
  const rows = pastDueReviewState.rows;
  let html = '<div class="past-due-review" id="past-due-review-modal">' +
    '<h2>' + esc(PAST_DUE_REVIEW_TITLE) + '</h2>' +
    '<p class="muted small">These imported stops are at or above the past-due period threshold. Each Account # is listed so it can be read to the office. Keep a stop on the route or skip it.</p>';
  for (const row of rows) {
    const decision = pastDueReviewState.decisions[row.id] || 'keep';
    html += '<article class="past-due-row" data-past-due-id="' + esc(row.id) + '">' +
      '<div class="past-due-account">Account ' + esc(row.accountNumber || '—') + '</div>' +
      '<div class="past-due-meta">Stop ' + esc(row.stopNumber || '—') + ' · ' + esc(row.customerName || 'Unnamed stop') + '</div>' +
      '<div class="past-due-billing">' + esc(row.periodLabel || '') + (row.balanceLabel ? ' · ' + esc(row.balanceLabel) : '') + '</div>' +
      '<div class="grid-2 mt-8">' +
        '<button type="button" class="btn' + (decision === 'keep' ? ' success' : ' ghost') + '" data-action="past-due-keep" data-id="' + esc(row.id) + '">Keep</button>' +
        '<button type="button" class="btn' + (decision === 'skip' ? ' danger' : ' ghost') + '" data-action="past-due-skip" data-id="' + esc(row.id) + '">Skip</button>' +
      '</div>' +
    '</article>';
  }
  html += '<div class="sheet-actions"><button class="btn" data-action="past-due-done">Done Reviewing</button></div></div>';
  openSheet(html);
}

function maybeOpenPastDueReview(importedStops) {
  const review = pastDueReviewSettings();
  const flagged = flaggedPastDueStops(importedStops, review, profile());
  if (!flagged.length) {
    pastDueReviewState = null;
    return false;
  }
  const decisions = {};
  for (const stop of flagged) decisions[stop.id] = 'keep';
  pastDueReviewState = {
    rows: pastDueReviewRows(flagged, review, profile()),
    decisions
  };
  pastDueReviewSheet();
  return true;
}

function applyPastDueReviewDecisions() {
  if (!pastDueReviewState) return;
  const decisions = pastDueReviewState.decisions || {};
  Store.update((st) => {
    const dayStops = (st.days[selectedDate] && st.days[selectedDate].stops) || [];
    for (const stop of dayStops) {
      if (!decisions[stop.id]) continue;
      if (decisions[stop.id] === 'skip') {
        stop.pastDueKept = false;
      } else {
        stop.pastDueKept = true;
      }
    }
  });
  for (const [id, decision] of Object.entries(decisions)) {
    if (decision === 'skip') Store.logStopResult(selectedDate, id, { status: 'skipped' });
  }
  pastDueReviewState = null;
}

async function optimizeRoute() {
  const d = day();
  if (!d) return;
  const pending = d.stops.filter((s) => s.status === 'pending');
  if (pending.length < 2) { toast('Need at least 2 pending stops.'); return; }
  const settings = state().settings;
  const start = { ...settings.depotStart };
  const startPin = pinFromObject(start);
  if (startPin) { start.lat = startPin.lat; start.lng = startPin.lng; }
  const endSource = settings.depotEnd.sameAsStart ? settings.depotStart : settings.depotEnd;
  const end = { ...endSource };
  const endPin = pinFromObject(end);
  if (endPin) { end.lat = endPin.lat; end.lng = endPin.lng; }
  Store.saveOptimizeSnapshot(selectedDate);
  optimizeBusy = true;
  optimizeStatusWarn = false;
  optimizeStatus = 'Looking up roads and driving times…';
  render();
  try {
    const copies = d.stops.map((s) => applySavedPinToStop({ ...s }, settings.locationPins || {}));
    const result = await optimizeRoadRoute(copies, start, end, {
      geocodeCache: state().geocodeCache,
      routeDate: selectedDate,
      onProgress: (p) => {
        optimizeStatus = p.stage === 'geocode'
          ? 'Locating stop ' + p.current + ' of ' + p.total + '…'
          : 'Calculating driving order…';
        const notice = document.querySelector('.notice');
        if (notice) notice.textContent = optimizeStatus;
      }
    });
    Store.update((st) => {
      st.days[selectedDate].stops = result.stops;
      if (hasCoords(start)) st.settings.depotStart = { ...st.settings.depotStart, lat: start.lat, lng: start.lng };
      if (!st.settings.depotEnd.sameAsStart && hasCoords(end)) st.settings.depotEnd = { ...st.settings.depotEnd, lat: end.lat, lng: end.lng };
    });
    const pendingTotal = result.pendingCount != null
      ? result.pendingCount
      : result.stops.filter((s) => s.status === 'pending').length;
    const unlocated = result.unlocatedCount != null
      ? result.unlocatedCount
      : result.stops.filter((s) => s.status === 'pending' && !hasCoords(s)).length;
    if (result.mode === 'street' || result.streetGrouping) {
      optimizeStatus = streetGroupingStatusText(unlocated, pendingTotal);
      optimizeStatusWarn = true;
    } else if (result.keptListedOrder || result.mode === 'unchanged') {
      optimizeStatus = 'Route order is unchanged.';
      optimizeStatusWarn = false;
    } else if (result.mode === 'osrm') {
      const mins = result.durationSec ? Math.round(result.durationSec / 60) : null;
      optimizeStatus = 'Optimized by driving time' + (mins ? ' (about ' + mins + ' min)' : '') + '. Use Undo Optimize to restore the previous order.';
      optimizeStatusWarn = false;
    } else if (result.mode === 'coords') {
      optimizeStatus = ROUTE_COPY.optimizedOnDevice;
      optimizeStatusWarn = false;
    } else {
      optimizeStatus = 'Route order is unchanged.';
      optimizeStatusWarn = false;
    }
    const warnCounts = optimizeWarningCounts(result.stops);
    if (warnCounts) optimizeStatus += ' ' + warnCounts;
  } catch (_) {
    optimizeStatus = 'Could not optimize right now. The current order was kept.';
    optimizeStatusWarn = false;
  }
  optimizeBusy = false;
  render();
}

function speak(text) {
  if (!text || typeof speechSynthesis === 'undefined') return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text));
    speechSynthesis.speak(u);
  } catch (_) {}
}

function nextPendingStop() {
  return stopsOf().find((s) => s.status === 'pending') || null;
}

function updateVoiceUi() {
  const fab = $('#voice-fab');
  const bar = $('#voice-status-bar');
  if (!fab || !bar) return;
  fab.classList.toggle('listening', voiceState === 'listening');
  fab.classList.toggle('processing', voiceState === 'processing');
  fab.hidden = Store.isLocked();
  if (voiceState === 'listening') {
    bar.hidden = false;
    bar.textContent = 'Listening… auto-stops after 2 seconds of silence.';
  } else if (voiceState === 'processing') {
    bar.hidden = false;
    bar.textContent = 'Logging voice memo…';
  } else {
    bar.hidden = true;
  }
}

function stopVoiceSession() {
  if (!voiceSession) return;
  try { voiceSession.recognition && voiceSession.recognition.stop(); } catch (_) {}
  try { voiceSession.stream && voiceSession.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
  try { voiceSession.audioCtx && voiceSession.audioCtx.close(); } catch (_) {}
  if (voiceSession.silenceTimer) clearTimeout(voiceSession.silenceTimer);
  if (voiceSession.maxTimer) clearTimeout(voiceSession.maxTimer);
  if (voiceSession.raf) cancelAnimationFrame(voiceSession.raf);
  voiceSession = null;
}

async function finishVoiceMemo(transcript) {
  stopVoiceSession();
  const text = String(transcript || '').trim();
  if (!text) {
    voiceState = 'idle';
    updateVoiceUi();
    toast('No speech was heard. Tap the mic and try again.');
    return;
  }
  voiceState = 'processing';
  updateVoiceUi();
  const stop = nextPendingStop();
  try {
    const health = await fetchAiHealth().catch(() => null);
    if (health && health.configured === false) {
      voiceState = 'idle';
      updateVoiceUi();
      toast(AI_UNCONFIGURED_MESSAGE);
      speak(AI_UNCONFIGURED_MESSAGE);
      return;
    }
    const parsed = await parseVoiceMemo({
      transcript: text,
      currentStop: stop ? { stopNumber: stop.stopNumber || stop.code, code: stop.code, customerName: stop.customerName || stop.name, name: stop.name, address: stop.address, notes: stop.notes } : {},
      itemTypes: itemTypes().map((t) => ({ id: t.id, name: t.name }))
    });
    if (!stop) {
      voiceState = 'idle';
      updateVoiceUi();
      speak(parsed.speak || 'There is no pending stop to log.');
      return;
    }
    const counts = {};
    for (const [name, qty] of Object.entries(parsed.counts || {})) {
      const item = itemByName(name) || itemTypes().find((t) => t.id === name);
      if (item) counts[item.id] = Math.max(0, Math.floor(Number(qty) || 0));
    }
    const action = parsed.action || 'complete';
    const previousStatus = stop.status;
    if (action === 'skip') {
      Store.logStopResult(selectedDate, stop.id, { status: 'skipped', logNote: parsed.logNote || text });
    } else if (action === 'attempted') {
      Store.logStopResult(selectedDate, stop.id, { status: 'attempted', logNote: parsed.logNote || text });
      maybeClearRouteFileUndoForDay(selectedDate);
    } else if (action === 'note') {
      Store.update(() => { stop.logNote = sanitizeText(parsed.logNote || text, 500); });
    } else {
      Store.logStopResult(selectedDate, stop.id, {
        status: 'done',
        counts,
        bottleReturns: parsed.bottleReturns,
        bottleReturnsManuallyEdited: parsed.bottleReturns != null,
        logNote: parsed.logNote || ''
      });
      maybeClearRouteFileUndoForDay(selectedDate);
    }
    const next = nextPendingStop();
    const spoken = [
      parsed.speak || 'Stop logged.',
      next ? ('Next stop: ' + formatStopDisplay(next) + '.') : 'That was the last pending stop.',
      next && next.notes ? ('Access notes: ' + next.notes) : ''
    ].filter(Boolean).join(' ');
    speak(spoken);
    toast('Voice memo logged');
    render();
    if (action !== 'skip' && action !== 'attempted' && action !== 'note') {
      maybeAutoNavigateAfterCompletion(previousStatus, 'done');
    }
  } catch (err) {
    toast(aiErrorMessage(err));
    speak(aiErrorMessage(err));
  }
  voiceState = 'idle';
  updateVoiceUi();
}

async function startVoiceMemo() {
  if (voiceState === 'listening') {
    const transcript = voiceSession && voiceSession.transcript;
    finishVoiceMemo(transcript);
    return;
  }
  if (voiceState === 'processing') return;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    toast('Voice memo needs speech recognition on this device. You can still log stops by hand.');
    return;
  }
  try {
    const health = await fetchAiHealth();
    if (health && health.configured === false) {
      toast(AI_UNCONFIGURED_MESSAGE);
      return;
    }
  } catch (err) {
    toast(aiErrorMessage(err));
    return;
  }

  const recognition = new SpeechRec();
  recognition.lang = navigator.language || 'en-US';
  recognition.interimResults = true;
  recognition.continuous = true;
  recognition.maxAlternatives = 1;
  const session = { recognition, transcript: '', heardSpeech: false, stream: null, audioCtx: null, silenceTimer: null, maxTimer: null, raf: 0 };
  voiceSession = session;
  voiceState = 'listening';
  updateVoiceUi();

  recognition.onresult = (event) => {
    let text = '';
    for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript + ' ';
    session.transcript = text.trim();
    if (session.transcript) session.heardSpeech = true;
  };
  recognition.onerror = () => {};
  recognition.onend = () => {
    if (voiceState === 'listening' && voiceSession === session) finishVoiceMemo(session.transcript);
  };

  try { recognition.start(); } catch (_) {
    voiceState = 'idle';
    updateVoiceUi();
    toast('Could not start the microphone.');
    return;
  }

  try {
    armIntentionalPicker();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    session.stream = stream;
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    session.audioCtx = audioCtx;
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    let silentSince = 0;
    const tick = () => {
      if (voiceSession !== session) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      if (rms > 0.045) {
        session.heardSpeech = true;
        silentSince = 0;
      } else if (session.heardSpeech) {
        if (!silentSince) silentSince = Date.now();
        if (Date.now() - silentSince >= 2000) {
          finishVoiceMemo(session.transcript);
          return;
        }
      }
      session.raf = requestAnimationFrame(tick);
    };
    session.raf = requestAnimationFrame(tick);
  } catch (_) {
    // Speech recognition can still auto-end; VAD is best-effort.
  } finally {
    disarmIntentionalPicker();
  }

  session.maxTimer = setTimeout(() => {
    if (voiceSession === session) finishVoiceMemo(session.transcript);
  }, 20000);
}

function isLikelyImageFile(file) {
  return isLikelyManifestImage(file);
}

function queueManifestFiles(fileList) {
  const all = Array.from(fileList || []);
  const incoming = all.filter(isLikelyImageFile);
  const rejected = all.length - incoming.length;
  if (!incoming.length) {
    scanState.error = PHOTO_CHOOSE;
    scanSheet();
    return;
  }
  const room = Math.max(0, MANIFEST_MAX_PAGES - scanState.pages.length);
  if (!room) {
    scanState.error = 'You can scan up to ' + MANIFEST_MAX_PAGES + ' pages at a time.';
    scanSheet();
    return;
  }
  const accepted = incoming.slice(0, room);
  for (const file of accepted) {
    scanPageSeq += 1;
    scanState.pages.push({
      id: 'scan-page-' + scanPageSeq,
      file,
      previewUrl: URL.createObjectURL(file),
      status: 'queued',
      stops: [],
      error: ''
    });
  }
  lastManifestFile = accepted[accepted.length - 1];
  if (incoming.length > accepted.length) {
    scanState.error = 'Added ' + accepted.length + ' page' + (accepted.length === 1 ? '' : 's') + '. Extra photos over the ' + MANIFEST_MAX_PAGES + '-page limit were skipped.';
  } else if (rejected) {
    scanState.error = PHOTO_CHOOSE;
  } else {
    scanState.error = '';
  }
  scanState.progress = '';
  scanSheet();
}

function finishImportedScan(stops) {
  const pageCount = scanState.pages.length;
  scanState.imported = true;
  const mapped = finalizeClientManifestStops(stops, profile());
  const added = addStops(mapped, false);
  closeSheet();
  render();
  toast('Imported ' + mapped.length + ' stop' + (mapped.length === 1 ? '' : 's') + ' from ' + (pageCount > 1 ? 'the manifest pages' : 'the photo'));
  maybeOpenPastDueReview(added);
}

async function runManifestScanQueue({ retryFailedOnly = false } = {}) {
  if (!scanState.pages.length) {
    scanSheet();
    return;
  }
  const generation = ++scanGeneration;
  scanState.busy = true;
  scanState.error = '';
  scanState.progress = scanProgressText({ page: 1, total: scanState.pages.length, phase: 'scanning' });
  scanSheet();
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const offlineErr = new Error('You appear to be offline. Reconnect and try again.');
      offlineErr.code = 'OFFLINE';
      throw offlineErr;
    }
    const health = await fetchAiHealth().catch(() => null);
    if (generation !== scanGeneration) return;
    if (health && health.configured === false) {
      scanState.busy = false;
      scanState.error = AI_UNCONFIGURED_MESSAGE;
      scanSheet();
      return;
    }
    const total = scanState.pages.length;
    for (let i = 0; i < scanState.pages.length; i++) {
      if (generation !== scanGeneration) return;
      const page = scanState.pages[i];
      if (retryFailedOnly && page.status !== 'failed') continue;
      if (!retryFailedOnly && page.status === 'done') continue;
      page.status = 'scanning';
      page.error = '';
      scanState.progress = (i > 0 && scanState.pages[i - 1] && scanState.pages[i - 1].status === 'done')
        ? scanProgressText({ page: i + 1, total, phase: 'done', donePage: i })
        : scanProgressText({ page: i + 1, total, phase: 'scanning' });
      scanSheet();
      try {
        const compressed = await compressManifestImage(page.file);
        if (generation !== scanGeneration) return;
        const checked = validateImageDataUrl(compressed.dataUrl);
        if (!checked.ok) throw new Error(checked.error);
        scanState.preview = checked.dataUrl;
        const result = await scanManifestPhoto(checked.dataUrl, {
          useProductSpecifics: useProducts(),
          productDisplayMode: displayMode(),
          itemTypes: itemTypes().map((t) => ({ id: t.id, name: t.name, code: t.code || '' })),
          printedProductCodes: isCulliganManifestProfile(profile())
        });
        if (generation !== scanGeneration) return;
        const stops = Array.isArray(result.stops) ? result.stops : [];
        if (!stops.length) throw new Error('No stops were found on that photo.');
        page.stops = prepareClientManifestStops(stops, profile());
        page.status = 'done';
        scanState.progress = scanProgressText({ page: i + 1, total, phase: 'done', donePage: i + 1 });
        scanSheet();
      } catch (err) {
        if (generation !== scanGeneration) return;
        if (err && err.code === 'CANCELED') throw err;
        page.status = 'failed';
        page.error = aiErrorMessage(err, 'scan helper');
        scanState.error = 'Page ' + (i + 1) + ' of ' + total + ' failed. ' + page.error;
        scanState.progress = scanProgressText({ page: i + 1, total, phase: 'failed' });
        scanSheet();
      }
    }
    if (generation !== scanGeneration) return;
    const failed = failedManifestPages(scanState.pages);
    const stops = mergeManifestPageStops(scanState.pages, profile());
    if (!failed.length && stops.length) {
      scanState.busy = false;
      prepareScanReview();
      scanSheet();
      return;
    }
    if (stops.length) prepareScanReview();
    scanState.busy = false;
    if (!stops.length && failed.length) {
      scanState.error = scanState.error || 'No pages could be scanned. Retry the failed page(s).';
    } else if (failed.length) {
      scanState.error = failed.map((row) => 'Page ' + (row.index + 1) + ' of ' + scanState.pages.length + ' failed. ' + (row.page.error || '')).join(' ');
    }
    scanSheet();
  } catch (err) {
    if (generation !== scanGeneration) return;
    scanState.busy = false;
    scanState.error = aiErrorMessage(err, 'scan helper');
    scanSheet();
  }
}

function noteFieldKeydown(e) {
  if (e.key !== 'Enter') return;
  const el = e.target;
  if (!el || (el.id !== 'c-note' && el.id !== 'f-notes')) return;
  e.preventDefault();
  el.blur();
}

function bumpActivity() {
  lastActivity = Date.now();
}

function currentAutoLockMinutes() {
  try {
    return normalizeAutoLockMinutes(state().settings.security.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES);
  } catch (_) {
    return DEFAULT_AUTO_LOCK_MINUTES;
  }
}

function lockNow() {
  if (Store.isLocalTestSession() || isAccountBypassEnabled()) return;
  clearSessionBuffers();
  Store.lockSession();
  pinBuffer = '';
  pinError = '';
  backgroundedAt = 0;
  render();
}

function maybeLockIfTimeoutExpired() {
  if (Store.isLocalTestSession() || isAccountBypassEnabled()) return false;
  if (Store.needsLogin() || Store.isLocked()) return false;
  if (!autoLockDue({
    now: Date.now(),
    lastActivity,
    backgroundedAt,
    minutes: currentAutoLockMinutes()
  })) return false;
  lockNow();
  return true;
}

function scheduleAutoLock() {
  clearInterval(autoLockTimer);
  autoLockTimer = setInterval(() => {
    maybeLockIfTimeoutExpired();
  }, 5000);
}

async function handlePinKey(key) {
  if (key === '⌫') {
    pinBuffer = pinBuffer.slice(0, -1);
    pinError = '';
    renderLockScreen();
    return;
  }
  if (key === 'OK') {
    try {
      await Store.unlockWithPin(pinBuffer);
      pinBuffer = '';
      pinError = '';
      applyPrivacyBlur(false);
      bumpActivity();
      render();
      startRoutePushPolling();
    } catch (err) {
      pinBuffer = '';
      pinError = (err && err.message) || 'That PIN did not match. Try again.';
      renderLockScreen();
    }
    return;
  }
  if (/^\d$/.test(key) && pinBuffer.length < 12) {
    pinBuffer += key;
    pinError = '';
    renderLockScreen();
  }
}

function readSetupDraftFromDom() {
  if (!setupDraft) setupDraft = defaultSetupDraft();
  const user = $('#auth-username');
  const pass = $('#auth-pass');
  const confirm = $('#auth-confirm');
  const client = $('#auth-client');
  if (user) setupDraft.username = user.value;
  if (pass) setupDraft.passphrase = pass.value;
  if (confirm) setupDraft.confirm = confirm.value;
  if (client) setupDraft.clientName = client.value;
  const display = $('#setup-display');
  if (display) setupDraft.productDisplayMode = display.value;
  (setupDraft.products || []).forEach((p, i) => {
    const code = document.querySelector('[data-setup-code="' + i + '"]');
    const name = document.querySelector('[data-setup-name="' + i + '"]');
    const ret = document.querySelector('[data-setup-returns="' + i + '"]');
    if (code) p.code = code.value;
    if (name) p.name = name.value;
    if (ret) p.trackReturns = ret.checked;
  });
  setupDraft.billingPlan = normalizeBillingPlan(setupDraft.billingPlan);
}

function applyCulliganPresetToDraft() {
  if (!setupDraft) setupDraft = defaultSetupDraft();
  setupDraft.clientName = CULLIGAN_TEST_CLIENT_NAME;
  setupDraft.useProductSpecifics = true;
  setupDraft.productDisplayMode = CULLIGAN_PRESET.productDisplayMode;
  setupDraft.products = CULLIGAN_PRESET.products.map((p) => ({ ...p }));
  setupDraft.billingPlan = { ...CULLIGAN_PRESET.billingPlan };
  setupDraft.isTestProfile = true;
  setupDraft.clientPreset = CULLIGAN_PRESET.clientPreset;
}

async function handleAuthAction(a, el) {
  authError = '';
  if (a === 'auth-mode') {
    authMode = el.dataset.mode === 'create' ? 'create' : 'signin';
    setupStep = 1;
    render();
    return true;
  }
  if (a === 'auth-migrate') { authMode = 'migrate'; render(); return true; }
  if (a === 'admin-unlock-open') { adminUnlockOpen = true; adminUnlockError = ''; render(); return true; }
  if (a === 'admin-unlock-close') {
    adminUnlockOpen = false;
    adminUnlockError = '';
    adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
    render();
    return true;
  }
  if (a === 'admin-clear-lockout' || a === 'admin-reset-pass') {
    try {
      adminUnlockDraft = {
        target: ($('#admin-target') && $('#admin-target').value) || adminUnlockDraft.target,
        username: ($('#admin-username') && $('#admin-username').value) || adminUnlockDraft.username,
        pass: ($('#admin-pass') && $('#admin-pass').value) || adminUnlockDraft.pass,
        temp: ($('#admin-temp-pass') && $('#admin-temp-pass').value) || adminUnlockDraft.temp
      };
      const target = adminUnlockDraft.target || ($('#auth-username') && $('#auth-username').value) || Store.activeUsername();
      if (a === 'admin-clear-lockout') {
        await Store.adminClearLockout({
          targetUsername: target,
          adminUsername: adminUnlockDraft.username,
          adminPassphrase: adminUnlockDraft.pass
        });
        adminUnlockError = '';
        adminUnlockOpen = false;
        adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
        authError = 'Lockout cleared. The user can try again.';
      } else {
        await Store.adminResetPassphrase({
          targetUsername: target,
          adminUsername: adminUnlockDraft.username,
          adminPassphrase: adminUnlockDraft.pass,
          temporaryPassphrase: adminUnlockDraft.temp
        });
        adminUnlockError = '';
        adminUnlockOpen = false;
        adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
        authError = 'Temporary password set. The user must change it on next sign-in.';
      }
      render();
    } catch (err) {
      adminUnlockError = err.message || 'That admin unlock did not match';
      render();
    }
    return true;
  }
  if (a === 'auth-signin') {
    try {
      const username = $('#auth-username').value;
      const remaining = await Store.authLockoutRemainingMs(username);
      if (remaining > 0) {
        authError = 'Too many attempts. Try again in ' + Math.ceil(remaining / 1000) + 's.';
        render();
        return true;
      }
      await Store.login(username, $('#auth-pass').value);
      render();
      startRoutePushPolling();
    } catch (err) {
      authError = err.message || 'That username or password did not match.';
      render();
    }
    return true;
  }
  if (a === 'auth-migrate-save') {
    const pass = $('#auth-pass').value;
    if (pass.length < 8) { authError = 'Password must be at least 8 characters.'; render(); return true; }
    if (pass !== $('#auth-confirm').value) { authError = 'Password confirmation does not match.'; render(); return true; }
    try {
      await Store.migrateLegacyToCulligan({
        username: $('#auth-username').value,
        passphrase: pass,
        legacyPin: $('#auth-legacy-pin') ? $('#auth-legacy-pin').value : ''
      });
      render();
      toast('Migrated into ' + CULLIGAN_TEST_CLIENT_NAME);
    } catch (err) {
      authError = err.message || 'Could not migrate existing data.';
      render();
    }
    return true;
  }
  if (a === 'load-culligan-preset') {
    if (Store.needsLogin()) {
      readSetupDraftFromDom();
      applyCulliganPresetToDraft();
      render();
    }
    return true;
  }
  if (a === 'setup-products') {
    readSetupDraftFromDom();
    setupDraft.useProductSpecifics = el.dataset.yes === '1';
    render();
    return true;
  }
  if (a === 'setup-add-product') {
    readSetupDraftFromDom();
    setupDraft.products.push({ name: '', code: '', trackReturns: false });
    render();
    return true;
  }
  if (a === 'setup-remove-product') {
    readSetupDraftFromDom();
    setupDraft.products.splice(Number(el.dataset.idx), 1);
    render();
    return true;
  }
  if (a === 'setup-preview-paste') {
    readSetupDraftFromDom();
    const parsed = parseProductList($('#setup-paste') ? $('#setup-paste').value : '');
    productImportPreview = parsed.products;
    productImportWarnings = parsed.warnings || [];
    render();
    return true;
  }
  if (a === 'setup-apply-preview') {
    readSetupDraftFromDom();
    setupDraft.products = normalizeProducts(productImportPreview, true);
    productImportPreview = [];
    render();
    return true;
  }
  if (a === 'setup-back') {
    readSetupDraftFromDom();
    setupStep = Math.max(1, setupStep - 1);
    render();
    return true;
  }
  if (a === 'setup-next') {
    readSetupDraftFromDom();
    if (setupStep === 1) {
      if (!setupDraft.username.trim() || setupDraft.username.trim().length < 2) { authError = 'Username must be at least 2 characters.'; render(); return true; }
      if (setupDraft.passphrase.length < 8) { authError = 'Password must be at least 8 characters.'; render(); return true; }
      if (setupDraft.passphrase !== setupDraft.confirm) { authError = 'Password confirmation does not match.'; render(); return true; }
      if (!setupDraft.clientName.trim()) { authError = 'Enter a client name.'; render(); return true; }
    }
    if (setupStep === 2 && setupDraft.useProductSpecifics == null) { authError = 'Choose Yes or No for product specifics.'; render(); return true; }
    if (setupStep === 2 && setupDraft.useProductSpecifics === true && !(setupDraft.products || []).some((p) => p.name || p.code)) {
      authError = 'Add at least one product, import a list, or load the Culligan test preset.';
      render();
      return true;
    }
    setupStep = Math.min(3, setupStep + 1);
    render();
    return true;
  }
  if (a === 'setup-billing-cadence' || a === 'setup-billing-tier') {
    readSetupDraftFromDom();
    const current = normalizeBillingPlan(setupDraft.billingPlan);
    if (a === 'setup-billing-cadence') current.cadence = el.dataset.cadence;
    if (a === 'setup-billing-tier') current.tierId = el.dataset.tier;
    setupDraft.billingPlan = normalizeBillingPlan(current);
    render();
    return true;
  }
  if (a === 'setup-finish') {
    readSetupDraftFromDom();
    try {
      await Store.createAccount({
        username: setupDraft.username,
        passphrase: setupDraft.passphrase,
        profile: {
          clientName: setupDraft.clientName,
          useProductSpecifics: setupDraft.useProductSpecifics === true,
          productDisplayMode: setupDraft.productDisplayMode,
          isTestProfile: setupDraft.isTestProfile === true,
          culliganPreset: setupDraft.clientPreset === 'culligan',
          products: setupDraft.products,
          billingPlan: normalizeBillingPlan(setupDraft.billingPlan)
        }
      });
      setupDraft = defaultSetupDraft();
      setupStep = 1;
      render();
    } catch (err) {
      authError = err.message || 'Could not create that account.';
      render();
    }
    return true;
  }
  return false;
}

document.addEventListener('click', async (e) => {
  bumpActivity();
  if (Store.needsLogin() && !isAccountBypassEnabled()) {
    const el = e.target.closest('[data-action]');
    if (el) await handleAuthAction(el.dataset.action, el);
    return;
  }
  if (Store.isLocked()) {
    const signOutBtn = e.target.closest('[data-action="lock-sign-out"]');
    if (signOutBtn) {
      logoutNow();
      return;
    }
    const adminOpen = e.target.closest('[data-action="admin-unlock-open"]');
    if (adminOpen) { adminUnlockOpen = true; adminUnlockError = ''; renderLockScreen(); return; }
    const adminClose = e.target.closest('[data-action="admin-unlock-close"]');
    if (adminClose) {
      adminUnlockOpen = false;
      adminUnlockError = '';
      adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
      renderLockScreen();
      return;
    }
    const adminClear = e.target.closest('[data-action="admin-clear-lockout"]');
    const adminReset = e.target.closest('[data-action="admin-reset-pass"]');
    if (adminClear || adminReset) {
      try {
        adminUnlockDraft = {
          target: ($('#admin-target') && $('#admin-target').value) || adminUnlockDraft.target,
          username: ($('#admin-username') && $('#admin-username').value) || adminUnlockDraft.username,
          pass: ($('#admin-pass') && $('#admin-pass').value) || adminUnlockDraft.pass,
          temp: ($('#admin-temp-pass') && $('#admin-temp-pass').value) || adminUnlockDraft.temp
        };
        const payload = {
          targetUsername: adminUnlockDraft.target || Store.activeUsername(),
          adminUsername: adminUnlockDraft.username,
          adminPassphrase: adminUnlockDraft.pass
        };
        if (adminClear) await Store.adminClearLockout(payload);
        else await Store.adminResetPassphrase({ ...payload, temporaryPassphrase: adminUnlockDraft.temp });
        adminUnlockOpen = false;
        adminUnlockError = '';
        adminUnlockDraft = { target: '', username: '', pass: '', temp: '' };
        pinError = adminClear ? 'Lockout cleared.' : 'Temporary password set.';
        renderLockScreen();
      } catch (err) {
        adminUnlockError = err.message || 'That admin unlock did not match';
        renderLockScreen();
      }
      return;
    }
    const pinBtn = e.target.closest('[data-action="pin-key"]');
    if (pinBtn) await handlePinKey(pinBtn.dataset.key);
    const unlockBtn = e.target.closest('[data-action="unlock-passphrase"]');
    if (unlockBtn) {
      try {
        await Store.unlockWithPassphrase($('#unlock-pass') ? $('#unlock-pass').value : '');
        pinError = '';
        applyPrivacyBlur(false);
        bumpActivity();
        render();
        startRoutePushPolling();
      } catch (err) {
        pinError = (err && err.message) || 'That username or password did not match.';
        renderLockScreen();
      }
    }
    return;
  }

  const nav = e.target.closest('.nav-btn');
  if (nav) { hideAutoNavBanner(); currentTab = nav.dataset.tab; optimizeStatus = ''; optimizeStatusWarn = false; render(); window.scrollTo(0, 0); return; }
  if (e.target.closest('#reminder-banner')) { hideAutoNavBanner(); currentTab = 'reminders'; render(); return; }

  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  const id = el.dataset.id;

  if (a === 'sheet-backdrop') {
    if (pastDueReviewState) return;
    if (e.target === el) {
      dropPendingRouteFile();
      pendingRoutePush = null;
      closeSheet();
    }
    return;
  }
  if (a === 'clear-today-search') {
    clearTodaySearch();
    return;
  }
  if (a === 'close-sheet') { dropPendingRouteFile(); closeSheet(); return; }
  if (a === 'lock-now') { lockNow(); return; }
  if (a === 'logout') { logoutNow(); return; }
  if (a === 'force-passphrase') {
    const current = $('#temp-pass') ? $('#temp-pass').value : '';
    const next = $('#new-pass') ? $('#new-pass').value : '';
    const confirm = $('#new-pass-confirm') ? $('#new-pass-confirm').value : '';
    if (next.length < 8) { toast('Password must be at least 8 characters'); return; }
    if (next !== confirm) { toast('Password confirmation does not match'); return; }
    try {
      await Store.changePassphrase({ currentPassphrase: current, nextPassphrase: next });
      render();
    } catch (err) { toast(err.message || 'Could not change password'); }
    return;
  }
  if (a === 'team-add') {
    try {
      await Store.addTeamUser({
        username: $('#team-username').value,
        passphrase: $('#team-pass').value,
        role: $('#team-role').value
      });
      teamCache = await Store.listTeam();
      auditCache = await Store.readAuditLog();
      render();
      toast('User added');
    } catch (err) { toast(err.message || 'Could not add user'); }
    return;
  }
  if (a === 'team-remove') {
    teamAction = { type: 'remove', username: el.dataset.username };
    openTeamActionSheet();
    return;
  }
  if (a === 'team-toggle-role') {
    teamAction = {
      type: 'role',
      username: el.dataset.username,
      nextRole: el.dataset.role === 'admin' ? 'driver' : 'admin'
    };
    openTeamActionSheet();
    return;
  }
  if (a === 'team-action-cancel') {
    teamAction = null;
    closeSheet();
    return;
  }
  if (a === 'team-action-confirm') {
    const adminPassphrase = $('#team-admin-pass') ? $('#team-admin-pass').value : '';
    const targetPassphrase = $('#team-target-pass') ? $('#team-target-pass').value : '';
    if (!teamAction || !adminPassphrase) { toast('Enter your admin password'); return; }
    try {
      if (teamAction.type === 'remove') {
        const result = await Store.removeTeamUser({ adminPassphrase, username: teamAction.username });
        teamAction = null;
        closeSheet();
        if (result && result.loggedOut) { logoutNow(); return; }
      } else {
        const result = await Store.changeTeamRoleWithPassphrases({
          adminPassphrase,
          username: teamAction.username,
          role: teamAction.nextRole,
          targetPassphrase
        });
        teamAction = null;
        closeSheet();
        if (result && result.selfDemoted) {
          teamCache = [];
          auditCache = [];
          render();
          return;
        }
      }
      teamCache = await Store.listTeam();
      auditCache = await Store.readAuditLog();
      render();
    } catch (err) { toast(err.message || 'Could not update team'); }
    return;
  }
  if (a === 'voice-memo') { startVoiceMemo(); return; }
  if (a === 'live-voice-start') { startLiveVoiceFromUi(); return; }
  if (a === 'live-voice-end') { endLiveVoiceFromUi(); return; }
  if (a === 'live-voice-quiet') {
    hideQuietModeHint();
    setLiveVoiceQuietMode(!getLiveVoiceQuietMode());
    renderLiveVoiceChrome();
    return;
  }
  if (a === 'live-voice-undo') {
    hideAutoNavBanner();
    const undone = undoLastLiveVoiceAction();
    const toastEl = $('#live-voice-toast');
    if (toastEl) { toastEl.hidden = true; toastEl.innerHTML = ''; }
    if (undone && undone.ok) { render(); toast('Last change undone'); }
    return;
  }
  if (a === 'quiet-mode-hint' || (el.id === 'quiet-mode-hint')) {
    hideQuietModeHint();
    return;
  }

  if (a === 'add-stop') { stopFormSheet(null); return; }
  if (a === 'edit-stop') { const s = findStop(id); if (s) stopFormSheet(s); return; }
  if (a === 'save-stop') {
    const p = {
      stopNumber: String($('#f-code').value || ''),
      code: String($('#f-code').value || ''),
      customerName: $('#f-name').value,
      name: $('#f-name').value,
      accountNumber: asAccountNumber($('#f-account') ? $('#f-account').value : ''),
      address: $('#f-address').value, notes: $('#f-notes').value,
      tags: ($('#f-tags') ? $('#f-tags').value : '').split(/[,;]/).map((t) => t.trim()).filter(Boolean), willCall: $('#f-willcall').checked,
      lat: toNumOrNull($('#f-lat').value), lng: toNumOrNull($('#f-lng').value)
    };
    const pastedPin = parseLocationPinInput($('#stop-pin-paste') ? $('#stop-pin-paste').value : '');
    if (pastedPin) {
      p.lat = pastedPin.lat;
      p.lng = pastedPin.lng;
      p.pinSet = true;
      p.hasCustomPin = true;
      p.locationPin = pastedPin;
    }
    if (!p.name.trim() && !p.address.trim()) { toast('Enter a name or address.'); return; }
    if (id) {
      Store.update((st) => {
        const s = findStop(id);
        if (!s) return;
        const addrChanged = s.address !== sanitizeText(p.address, 240);
        s.stopNumber = sanitizeText(String(p.stopNumber || p.code || ''), 48);
        s.code = s.stopNumber;
        s.customerName = sanitizeText(p.customerName || p.name, 160);
        s.name = s.customerName;
        s.address = sanitizeText(p.address, 240);
        applyMergedNotesEdit(s, sanitizeText(p.notes, notesCapForStop(s)));
        const parsedNotes = parseStopNoteDetails({ notes: s.notes, tags: p.tags, accountNumber: p.accountNumber });
        s.accountNumber = sanitizeText(asAccountNumber(p.accountNumber || parsedNotes.accountNumber), 40);
        s.phone = parsedNotes.phone;
        s.balance = parsedNotes.balance;
        s.billingPeriod = parsedNotes.period;
        s.tags = p.tags.map((t) => sanitizeText(t, 60)).filter(Boolean);
        s.willCall = !!p.willCall;
        const keepPin = hasCustomPin(s) || !!pastedPin;
        s.lat = p.lat;
        s.lng = p.lng;
        if (keepPin) applySavedPinToStop(s, st.settings.locationPins || {});
        else if (addrChanged && p.lat == null) { s.lat = null; s.lng = null; }
      });
      if (pastedPin) Store.setStopLocationPin(id, pastedPin.lat, pastedPin.lng);
    } else {
      addStops([p], false);
      if (pastedPin) {
        const dayStops = (Store.getDay(selectedDate) || {}).stops || [];
        const added = dayStops[dayStops.length - 1];
        if (added) Store.setStopLocationPin(added.id, pastedPin.lat, pastedPin.lng);
      }
    }
    closeSheet(); render(); toast(id ? 'Stop saved' : 'Stop added');
    return;
  }
  if (a === 'delete-stop') {
    if (!confirm('Delete this stop?')) return;
    Store.update((st) => {
      const d = st.days[selectedDate];
      d.stops = d.stops.filter((x) => x.id !== id);
      st.history = st.history.filter((h) => !(h.stopId === id && h.date === selectedDate));
    });
    closeSheet(); render(); toast('Stop deleted');
    return;
  }

  if (a === 'import') { importSheet(); return; }
  if (a === 'paste-route') { pasteRouteSheet(); return; }
  if (a === 'route-paste-cancel') {
    clearPasteRouteText();
    closeSheet();
    return;
  }
  if (a === 'route-paste-import') {
    importPastedRoute();
    return;
  }
  if (a === 'route-file-cancel') {
    dropPendingRouteFile();
    pendingRoutePush = null;
    closeSheet();
    render();
    return;
  }
  if (a === 'route-file-use-date') {
    if (!pendingRouteFile) { closeSheet(); return; }
    const target = pendingRouteFile.date;
    closeSheet();
    proceedRouteFileImport(target);
    return;
  }
  if (a === 'route-file-replace') {
    if (!pendingRouteFile) { closeSheet(); return; }
    if (pendingRoutePush) {
      const opened = pendingRoutePush;
      pendingRoutePush = null;
      const imported = importPushRouteToDate(opened.date, opened.result, true);
      rememberPushMsgId(opened.msgId);
      routePushBanners = routePushBanners.filter((item) => item.date !== opened.date);
      dropPendingRouteFile();
      closeSheet();
      ackPushSlot(opened.dateTag);
      render();
      maybeOpenPastDueReview(imported.added);
      return;
    }
    commitRouteFileImport(true);
    return;
  }
  if (a === 'route-push-setup') { setupRouteDelivery(); return; }
  if (a === 'route-push-stop') { stopRouteDelivery(); return; }
  if (a === 'route-push-copy') {
    const code = pairingCodeMemory;
    if (code && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    return;
  }
  if (a === 'route-push-done') {
    pairingCodeMemory = '';
    closeSheet();
    render();
    return;
  }
  if (a === 'route-push-dismiss-notice') {
    routePushNotices = routePushNotices.filter((item) => item.id !== el.dataset.id);
    render();
    return;
  }
  if (a === 'route-push-undo') {
    const notice = routePushNotices.find((item) => item.id === el.dataset.id);
    const dayStops = notice ? (((Store.getDay(notice.date, false) || {}).stops) || []) : [];
    if (!notice || notice.date !== selectedDate || dayHasFinishedStops(dayStops)) {
      if (notice && dayHasFinishedStops(dayStops)) {
        routePushNotices = routePushNotices.filter((item) => item.id !== notice.id);
        render();
      }
      return;
    }
    Store.update((st) => {
      if (!st.days[notice.date]) return;
      st.days[notice.date].stops = cloneDayStops(notice.previous || []);
    });
    routePushNotices = routePushNotices.filter((item) => item.id !== el.dataset.id);
    render();
    return;
  }
  if (a === 'route-push-view') {
    const date = el.dataset.date;
    routePushNotices = routePushNotices.filter((item) => item.id !== el.dataset.id);
    if (date) selectedDate = date;
    currentTab = 'route';
    render();
    return;
  }
  if (a === 'route-push-dismiss-banner') {
    const banner = routePushBanners.find((item) => item.id === el.dataset.id);
    if (banner) {
      rememberDismissedBanner(banner);
      if (banner.msgId && banner.dateTag) {
        routePushWaiting = routePushWaiting.filter((item) => item.msgId !== banner.msgId);
        routePushWaiting.push({
          msgId: banner.msgId,
          date: banner.date,
          dateTag: banner.dateTag,
          kind: banner.kind
        });
      }
    }
    routePushBanners = routePushBanners.filter((item) => item.id !== el.dataset.id);
    render();
    return;
  }
  if (a === 'route-push-review' || a === 'route-push-waiting-review') {
    reviewRoutePushBanner(el.dataset.id);
    return;
  }
  if (a === 'undo-route-file') {
    maybeClearRouteFileUndoForDay(selectedDate);
    if (!routeFileUndo || routeFileUndo.date !== selectedDate) return;
    if (dayHasFinishedStops(stopsOf())) {
      clearRouteFileUndo();
      render();
      return;
    }
    const restored = cloneDayStops(routeFileUndo.stops);
    Store.update((st) => {
      if (!st.days[selectedDate]) Store.getDay(selectedDate, true);
      st.days[selectedDate].stops = restored;
    });
    routeFileUndo = null;
    render();
    return;
  }
  if (a === 'do-import') {
    const text = $('#import-text').value;
    const parsed = parseStopList(text);
    const stops = finalizeClientManifestStops(parsed.stops, profile());
    const warnings = parsed.warnings;
    if (!stops.length) { const p = $('#import-preview'); p.hidden = false; p.textContent = warnings.join(' ') || 'No stops found.'; return; }
    const added = addStops(stops, $('#import-replace').checked);
    closeSheet(); render(); toast('Imported ' + stops.length + ' stop' + (stops.length > 1 ? 's' : ''));
    maybeOpenPastDueReview(added);
    return;
  }
  if (a === 'past-due-keep' || a === 'past-due-skip') {
    if (!pastDueReviewState) return;
    pastDueReviewState.decisions[id] = a === 'past-due-skip' ? 'skip' : 'keep';
    pastDueReviewSheet();
    return;
  }
  if (a === 'past-due-done') {
    applyPastDueReviewDecisions();
    closeSheet();
    render();
    toast('Past-due review saved');
    return;
  }
  if (a === 'save-past-due-review') {
    const enabled = !!($('#past-due-enabled') && $('#past-due-enabled').checked);
    const threshold = normalizePastDueThreshold($('#past-due-threshold') ? $('#past-due-threshold').value : 2);
    Store.update((st) => {
      st.settings.pastDueReview = { enabled, threshold };
    });
    toast('Past-due review settings saved');
    render();
    return;
  }
  if (a === 'load-sample') {
    closeSheet();
    if (stopsOf().length && !confirm('Add the sample stops to this day?')) return;
    addStops(sampleStopsForProfile(profile()), false);
    currentTab = 'route';
    render(); toast('Sample route loaded (fictional stops)');
    return;
  }
  if (a === 'scan-manifest') {
    if (!scanState.busy) {
      resetScanPages(scanState.pages);
      scanState = emptyScanState();
    }
    scanSheet();
    return;
  }
  if (a === 'take-manifest-photo') { openManifestCamera(); return; }
  if (a === 'upload-manifest-photo') { armIntentionalPicker(); $('#manifest-upload-input').click(); return; }
  if (a === 'cancel-camera') { stopCameraTracks(); scanSheet(); return; }
  if (a === 'snap-manifest-photo') { snapManifestPhoto(); return; }
  if (a === 'remove-manifest-page') {
    const index = Number(el.dataset.index);
    if (!scanState.busy && Number.isInteger(index) && scanState.pages[index]) {
      resetScanPages([scanState.pages[index]]);
      scanState.pages.splice(index, 1);
      scanState.error = '';
    }
    scanSheet();
    return;
  }
  if (a === 'scan-manifest-pages') { runManifestScanQueue(); return; }
  if (a === 'retry-scan') {
    if (scanState.pages.some((page) => page.status === 'failed')) runManifestScanQueue({ retryFailedOnly: true });
    else if (scanState.pages.length) runManifestScanQueue();
    else scanSheet();
    return;
  }
  if (a === 'import-scanned-stops') {
    readScanReviewEdits();
    const stops = finalizeClientManifestStops(
      (scanState.reviewStops && scanState.reviewStops.length)
        ? scanState.reviewStops
        : mergeManifestPageStops(scanState.pages, profile()),
      profile()
    );
    if (stops.length) finishImportedScan(stops);
    else scanSheet();
    return;
  }
  if (a === 'scan-use-saved-account' || a === 'scan-use-scanned-account') {
    readScanReviewEdits();
    const index = Number(el.dataset.index);
    const row = scanState.reviewStops && scanState.reviewStops[index];
    if (row) {
      row.accountNumber = a === 'scan-use-saved-account' ? (row.savedAccount || row.accountNumber) : (row.accountNumber || '');
      const mismatch = (row.flags || []).find((flag) => flag.type === 'mismatch');
      if (mismatch && a === 'scan-use-scanned-account') row.accountNumber = mismatch.scannedAccount;
    }
    scanSheet();
    return;
  }

  if (a === 'open-stop-detail') { const s = findStop(id); if (s) stopDetailSheet(s); return; }
  if (a === 'complete') { const s = findStop(id); if (s) completeSheet(s); return; }
  if (a === 'attempted') { const s = findStop(id); if (s) attemptedSheet(s); return; }
  if (a === 'add-product-row') {
    productRows.push({ itemId: itemTypes()[0] ? itemTypes()[0].id : '', qty: 0 });
    renderCompleteProducts();
    return;
  }
  if (a === 'remove-row') {
    productRows.splice(Number(el.dataset.row), 1);
    if (!productRows.length) productRows = [{ itemId: itemTypes()[0] ? itemTypes()[0].id : '', qty: 0 }];
    syncAutoReturns();
    renderCompleteProducts();
    return;
  }
  if (a === 'row-inc' || a === 'row-dec') {
    const idx = Number(el.dataset.row);
    const row = productRows[idx];
    if (!row) return;
    row.qty = Math.max(0, parseQtyInput(row.qty) + (a === 'row-inc' ? 1 : -1));
    syncAutoReturns();
    renderCompleteProducts();
    return;
  }
  if (a === 'returns-inc' || a === 'returns-dec') {
    bottleReturnsManual = true;
    bottleReturnsValue = parseQtyInput(bottleReturnsValue, { allowNegative: true }) + (a === 'returns-inc' ? 1 : -1);
    renderCompleteProducts();
    return;
  }
  if (a === 'repeat-last') {
    const s = findStop(id);
    const last = s && Store.getLastDeliveryForStop(s, { excludeDate: selectedDate });
    if (!last) return;
    productRows = Object.entries(last.counts || {}).filter(([, n]) => Number(n) > 0).map(([itemId, qty]) => ({ itemId, qty: Number(qty) || 0 }));
    if (!productRows.length) productRows = [{ itemId: itemTypes()[0] ? itemTypes()[0].id : '', qty: 0 }];
    bottleReturnsManual = true;
    bottleReturnsValue = Number(last.bottleReturns) || 0;
    renderCompleteProducts();
    return;
  }
  if (a === 'save-complete') {
    const s = findStop(id);
    if (!s) { closeSheet(); return; }
    const previousStatus = s.status;
    const counts = useProducts() ? countsFromRows() : {};
    const note = sanitizeText($('#c-note').value, 500);
    Store.logStopResult(selectedDate, id, {
      status: 'done',
      counts,
      bottleReturns: useProducts() ? bottleReturnsValue : 0,
      bottleReturnsManuallyEdited: useProducts() ? bottleReturnsManual : false,
      logNote: note
    });
    maybeClearRouteFileUndoForDay(selectedDate);
    closeSheet(); render(); toast('Logged at ' + fmtTime(findStop(id) && findStop(id).statusAt));
    maybeAutoNavigateAfterCompletion(previousStatus, 'done', { userGesture: true });
    return;
  }
  if (a === 'save-attempted') {
    hideAutoNavBanner();
    const note = sanitizeText(($('#c-note') && $('#c-note').value) || '', 500);
    Store.logStopResult(selectedDate, id, { status: 'attempted', logNote: note });
    maybeClearRouteFileUndoForDay(selectedDate);
    closeSheet(); render(); toast('Marked attempted');
    return;
  }
  if (a === 'skip') {
    hideAutoNavBanner();
    Store.logStopResult(selectedDate, id, { status: 'skipped' });
    render(); toast('Skipped');
    return;
  }
  if (a === 'undo') {
    hideAutoNavBanner();
    Store.undoStopStatus(selectedDate, id);
    render(); toast('Back to pending');
    return;
  }
  if (a === 'toggle-auto-navigate') {
    const next = !autoNavigateNextStopEnabled();
    Store.update((st) => { st.settings.autoNavigateNextStop = next; });
    if (!next) hideAutoNavBanner();
    render();
    return;
  }
  if (a === 'dismiss-auto-nav') {
    hideAutoNavBanner();
    return;
  }
  if (a === 'auto-nav-go') {
    setTimeout(hideAutoNavBanner, 0);
    return;
  }
  if (a === 'move-up') { moveStop(id, -1); return; }
  if (a === 'move-down') { moveStop(id, 1); return; }
  if (a === 'toggle-done') { showDone = !showDone; render(); return; }
  if (a === 'more-route') { moreRouteSheet(); return; }
  if (a === 'optimize') { optimizeRoute(); return; }
  if (a === 'undo-optimize') {
    if (Store.undoOptimize(selectedDate)) { optimizeStatus = 'Previous stop order restored.'; optimizeStatusWarn = false; render(); }
    return;
  }
  if (a === 'reverse-pending') {
    Store.update((st) => {
      const dd = st.days[selectedDate];
      const pend = dd.stops.filter((s) => s.status === 'pending').reverse();
      dd.stops = dd.stops.map((s) => (s.status === 'pending' ? pend.shift() : s));
    });
    closeSheet(); render();
    return;
  }
  if (a === 'sort-code') {
    Store.update((st) => {
      const dd = st.days[selectedDate];
      const pend = dd.stops.filter((s) => s.status === 'pending').sort((x, y) => String(x.code).localeCompare(String(y.code), undefined, { numeric: true }));
      dd.stops = dd.stops.map((s) => (s.status === 'pending' ? pend.shift() : s));
    });
    closeSheet(); render();
    return;
  }
  if (a === 'clear-day') {
    if (!confirm("Clear all stops for this day? History entries for these stops are kept.")) return;
    Store.update((st) => { st.days[selectedDate].stops = []; });
    closeSheet(); render();
    return;
  }
  if (a === 'carry-forward') {
    const target = prompt('Copy this day\'s stops to which date? (YYYY-MM-DD)', todayKey());
    if (!target || !/^\d{4}-\d{2}-\d{2}$/.test(target)) { if (target) toast('Use YYYY-MM-DD.'); return; }
    const copies = stopsOf().map((s) => ({ ...s }));
    Store.update((st) => {
      if (!st.days[target]) Store.getDay(target, true);
      for (const c of copies) {
        if (c.pinSource === 'route-file') {
          c.lat = null;
          c.lng = null;
          c.pinSet = false;
          c.hasCustomPin = false;
          delete c.locationPin;
          delete c.pinLat;
          delete c.pinLng;
          delete c.pinSource;
        }
        const stop = makeStop(c);
        st.days[target].stops.push(applySavedPinToStop(stop, st.settings.locationPins || {}));
      }
    });
    if (routeFileUndo && routeFileUndo.date !== target) clearRouteFileUndo();
    closeSheet(); selectedDate = target; render(); toast('Copied ' + copies.length + ' stops to ' + fmtDate(target));
    return;
  }
  if (a === 'carry-skipped') {
    const result = Store.carryoverStops(selectedDate);
    closeSheet(); render();
    toast(result.copiedCount ? ('Carried over ' + result.copiedCount + ' stop' + (result.copiedCount > 1 ? 's' : '')) : 'No attempted or skipped stops to carry over.');
    return;
  }

  if (a === 'phase') {
    const p = el.dataset.phase;
    Store.update((st) => {
      if (!st.days[selectedDate]) Store.getDay(selectedDate, true);
      const dd = st.days[selectedDate];
      dd.phase = p;
      dd.phaseTimes[p] = dd.phaseTimes[p] || new Date().toISOString();
    });
    render();
    return;
  }
  if (a === 'phase-reset') {
    Store.update((st) => { const dd = st.days[selectedDate]; if (dd) { dd.phase = 'before'; dd.phaseTimes = {}; } });
    render();
    return;
  }
  if (a === 'add-reminder') { reminderSheet(null, el.dataset.bucket); return; }
  if (a === 'edit-reminder') { const r = state().reminders.find((x) => x.id === id); if (r) reminderSheet(r); return; }
  if (a === 'save-reminder') {
    const text = sanitizeText($('#r-text').value, 200);
    if (!text) { toast('Enter reminder text.'); return; }
    const bucket = $('#r-bucket').value;
    const dueDate = $('#r-date').value || '';
    const repeat = $('#r-repeat').checked;
    Store.update((st) => {
      if (id) { const r = st.reminders.find((x) => x.id === id); if (r) Object.assign(r, { text, bucket, dueDate, repeat }); }
      else st.reminders.push({ id: makeUid('rm'), text, bucket, dueDate, repeat, doneOn: {} });
    });
    closeSheet(); render();
    return;
  }
  if (a === 'delete-reminder') {
    Store.update((st) => { st.reminders = st.reminders.filter((x) => x.id !== id); });
    closeSheet(); render();
    return;
  }

  if (a === 'add-item') { itemSheet(null); return; }
  if (a === 'edit-item') { const t = itemTypes().find((x) => x.id === id); if (t) itemSheet(t); return; }
  if (a === 'save-item') {
    const name = sanitizeText($('#i-name').value, 80);
    if (!name) { toast('Enter a name.'); return; }
    const pieces = $('#i-pieces').checked;
    const returns = $('#i-returns').checked;
    Store.update((st) => {
      if (id) { const t = st.settings.itemTypes.find((x) => x.id === id); if (t) { t.name = name; t.code = sanitizeText(($('#i-code') && $('#i-code').value) || '', 32); t.countsPieces = pieces; t.autoReturnBottle = returns; t.trackReturns = returns; } }
      else st.settings.itemTypes.push({ id: makeUid('it'), name, code: sanitizeText(($('#i-code') && $('#i-code').value) || '', 32), countsPieces: pieces, autoReturnBottle: returns, trackReturns: returns });
    });
    closeSheet(); render();
    return;
  }
  if (a === 'delete-item') {
    Store.update((st) => { st.settings.itemTypes = st.settings.itemTypes.filter((x) => x.id !== id); });
    closeSheet(); render();
    return;
  }
  if (a === 'pin-current-location' || a === 'pin-apply-paste' || a === 'pin-clear') {
    const target = el.dataset.pinTarget;
    try {
      let pin = null;
      if (a === 'pin-apply-paste') {
        const input = $('#' + target + '-pin-paste');
        pin = parseLocationPinInput(input ? input.value : '');
        if (!pin) { toast('Paste lat, lng or a Maps link with coordinates.'); return; }
      } else if (a === 'pin-current-location') {
        toast('Reading current location…');
        pin = await readCurrentPosition();
      }
      if (target === 'stop') {
        const stopId = ($('[data-action="save-stop"]') && $('[data-action="save-stop"]').dataset.id) || '';
        if (a === 'pin-clear') {
          if (stopId) Store.clearStopLocationPin(stopId);
          if ($('#f-lat')) $('#f-lat').value = '';
          if ($('#f-lng')) $('#f-lng').value = '';
          toast('Stop pin cleared');
        } else {
          if ($('#f-lat')) $('#f-lat').value = String(pin.lat);
          if ($('#f-lng')) $('#f-lng').value = String(pin.lng);
          if (stopId) Store.setStopLocationPin(stopId, pin.lat, pin.lng);
          toast('Stop pin saved');
        }
        const draft = {
          stopNumber: $('#f-code') ? $('#f-code').value : '',
          customerName: $('#f-name') ? $('#f-name').value : '',
          name: $('#f-name') ? $('#f-name').value : '',
          address: $('#f-address') ? $('#f-address').value : '',
          notes: $('#f-notes') ? $('#f-notes').value : '',
          tags: ($('#f-tags') ? $('#f-tags').value : '').split(/[,;]/).map((t) => t.trim()).filter(Boolean),
          willCall: $('#f-willcall') ? $('#f-willcall').checked : false,
          lat: a === 'pin-clear' ? null : (pin ? pin.lat : toNumOrNull($('#f-lat') && $('#f-lat').value)),
          lng: a === 'pin-clear' ? null : (pin ? pin.lng : toNumOrNull($('#f-lng') && $('#f-lng').value)),
          pinSet: a !== 'pin-clear' && !!pin,
          hasCustomPin: a !== 'pin-clear' && !!pin,
          locationPin: a === 'pin-clear' ? null : pin
        };
        if (stopId) {
          const existing = findStop(stopId) || {};
          stopFormSheet({ ...existing, ...draft, id: stopId });
        } else {
          stopFormSheet({ ...draft, id: '' });
        }
        return;
      }
      const which = target === 'depot-end' ? 'end' : 'start';
      readDepotDraftFromDom();
      if (a === 'pin-clear') Store.clearDepotLocationPin(which);
      else Store.setDepotLocationPin(which, pin.lat, pin.lng);
      toast(a === 'pin-clear' ? 'Depot pin cleared' : 'Depot pin saved');
      depotsSheet();
    } catch (err) {
      toast(err.message || 'Could not update the pin');
    }
    return;
  }
  if (a === 'restore-prior-account') {
    const username = $('#restore-prior-user') ? $('#restore-prior-user').value : '';
    const passphrase = $('#restore-prior-pass') ? $('#restore-prior-pass').value : '';
    try {
      await Store.restorePriorAccountIntoCurrentSession({ username, passphrase });
      render();
      toast('Saved depot and route data restored');
    } catch (err) {
      toast(err.message || 'Could not restore saved data');
    }
    return;
  }
  if (a === 'edit-depots') { depotsSheet(); return; }
  if (a === 'save-depots') {
    const read = (p) => ({ label: sanitizeText($('#' + p + '-label').value, 80), address: sanitizeText($('#' + p + '-address').value, 240), lat: toNumOrNull($('#' + p + '-lat').value), lng: toNumOrNull($('#' + p + '-lng').value) });
    const ds = read('ds');
    const same = $('#de-same').checked;
    const de = same ? { ...ds, sameAsStart: true } : { ...read('de'), sameAsStart: false };
    Store.update((st) => {
      const prevStartPin = pinFromObject(st.settings.depotStart);
      const prevEndPin = pinFromObject(st.settings.depotEnd);
      st.settings.depotStart = ds;
      st.settings.depotEnd = de;
      if (prevStartPin) applySavedPinToStop(st.settings.depotStart, {});
      if (prevStartPin) {
        st.settings.depotStart.lat = prevStartPin.lat;
        st.settings.depotStart.lng = prevStartPin.lng;
        st.settings.depotStart.pinSet = true;
        st.settings.depotStart.hasCustomPin = true;
        st.settings.depotStart.locationPin = { ...prevStartPin };
      }
      if (!same && prevEndPin) {
        st.settings.depotEnd.lat = prevEndPin.lat;
        st.settings.depotEnd.lng = prevEndPin.lng;
        st.settings.depotEnd.pinSet = true;
        st.settings.depotEnd.hasCustomPin = true;
        st.settings.depotEnd.locationPin = { ...prevEndPin };
      } else if (same && prevStartPin) {
        st.settings.depotEnd.lat = prevStartPin.lat;
        st.settings.depotEnd.lng = prevStartPin.lng;
        st.settings.depotEnd.pinSet = true;
        st.settings.depotEnd.hasCustomPin = true;
        st.settings.depotEnd.locationPin = { ...prevStartPin };
      }
    });
    closeSheet(); render(); toast('Depots saved');
    return;
  }
  if (a === 'save-billing') {
    if (!Store.isAdmin()) { toast('Only a client admin can change the billing plan.'); return; }
    const next = normalizeBillingPlan(billingDraft || state().settings.billingPlan);
    Store.update((st) => { st.settings.billingPlan = next; });
    billingDraft = null;
    toast('Billing plan saved');
    render();
    return;
  }
  if (a === 'billing-cadence' || a === 'billing-tier') {
    if (!Store.isAdmin()) return;
    const current = normalizeBillingPlan(billingDraft || state().settings.billingPlan);
    if (a === 'billing-cadence') current.cadence = el.dataset.cadence;
    if (a === 'billing-tier') current.tierId = el.dataset.tier;
    billingDraft = normalizeBillingPlan(current);
    render();
    return;
  }
  if (a === 'save-profile') {
    Store.update((st) => {
      st.profile.clientName = sanitizeText($('#client-name').value, 80) || st.profile.clientName;
      st.profile.useProductSpecifics = $('#use-products').checked;
      if ($('#display-mode')) st.profile.productDisplayMode = $('#display-mode').value;
      if (!st.profile.useProductSpecifics) st.settings.itemTypes = [];
      else if (!st.settings.itemTypes.length) st.settings.itemTypes = [];
    });
    toast('Profile saved');
    render();
    return;
  }
  if (a === 'load-culligan-preset') {
    return;
  }
  if (a === 'import-products') {
    openSheet('<h2>Import products</h2>' +
      '<p class="muted small">Paste lines or upload CSV, TSV, or .xlsx. A preview appears before saving.</p>' +
      '<textarea id="product-import-text" placeholder="code,name"></textarea>' +
      '<label class="btn ghost block mt-8">Choose a file<input type="file" id="product-import-file" accept=".csv,.tsv,.txt,.xlsx,text/*" hidden /></label>' +
      '<div id="product-import-preview" class="notice" hidden></div>' +
      '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
      '<button class="btn ghost" data-action="preview-products">Preview</button>' +
      '<button class="btn" data-action="save-imported-products">Save products</button></div>');
    return;
  }
  if (a === 'preview-products' || a === 'save-imported-products') {
    const parsed = parseProductList($('#product-import-text').value);
    const preview = $('#product-import-preview');
    if (preview) {
      preview.hidden = false;
      preview.innerHTML = parsed.products.length
        ? '<b>Preview (' + parsed.products.length + ')</b><ul>' + parsed.products.map((p) => '<li>' + esc((p.code ? p.code + ' — ' : '') + p.name) + '</li>').join('') + '</ul>'
        : 'No products found.';
    }
    if (a === 'preview-products') return;
    if (!parsed.products.length) { toast('No products found.'); return; }
    Store.update((st) => {
      st.settings.itemTypes = normalizeProducts([...(st.settings.itemTypes || []), ...parsed.products], true);
    });
    closeSheet(); render(); toast('Products imported');
    return;
  }
  if (a === 'save-security') {
    Store.update((st) => {
      if ($('#auto-lock')) st.settings.security.autoLockMinutes = normalizeAutoLockMinutes($('#auto-lock').value);
      if ($('#privacy-blur')) st.settings.security.privacyBlur = $('#privacy-blur').checked;
    });
    toast('Security settings saved');
    return;
  }
  if (a === 'set-pin') {
    openSheet('<h2>' + (Store.hasPin() ? 'Change PIN' : 'Set PIN') + '</h2>' +
      '<p class="muted small"></p>' +
      '<label for="pin-sheet">PIN</label><input id="pin-sheet" type="password" inputmode="numeric" autocomplete="off" />' +
      '<div class="grid-2 mt-10"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
      '<button class="btn" data-action="save-pin">Save PIN</button></div>');
    return;
  }
  if (a === 'save-pin') {
    const pin = $('#pin-sheet') ? $('#pin-sheet').value : '';
    try {
      await Store.setPin(pin);
      closeSheet();
      render(); toast('PIN lock is on');
    } catch (err) { toast(err.message || 'Could not set PIN'); }
    return;
  }
  if (a === 'remove-pin') {
    try { await Store.removePin(); render(); toast('PIN lock removed'); }
    catch (err) { toast(err.message || 'Unlock first'); }
    return;
  }
  if (a === 'backup') {
    openSheet('<h2>Encrypted backup</h2>' +
      '<label for="backup-pass">Backup password</label><input id="backup-pass" type="password" minlength="6" autocomplete="new-password" />' +
      '<div class="grid-2 mt-10"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
      '<button class="btn" data-action="save-backup">Export backup</button></div>');
    return;
  }
  if (a === 'save-backup') {
    const pass = $('#backup-pass') ? $('#backup-pass').value : '';
    try {
      const json = await Store.exportEncryptedBackup(pass);
      closeSheet();
      download('route-assistant-backup-' + todayKey() + '.json', json, 'application/json');
    } catch (err) { toast(err.message || 'Could not export backup'); }
    return;
  }
  if (a === 'restore-encrypted') {
    const pass = $('#restore-pass') ? $('#restore-pass').value : '';
    try {
      await Store.importEncryptedBackup(pendingBackup, pass);
      pendingBackup = null;
      closeSheet();
      render(); toast('Backup restored');
    } catch (err) { toast(err.message || 'Could not restore backup'); }
    return;
  }
  if (a === 'restore') { armIntentionalPicker(); $('#restore-file').click(); return; }
  if (a === 'export-json') { download('route-assistant-history-' + todayKey() + '.json', JSON.stringify({ app: 'Route Assistant', exportedAt: new Date().toISOString(), history: state().history, itemTypes: itemTypes() }, null, 2), 'application/json'); return; }
  if (a === 'export-csv') { download('route-assistant-history-' + todayKey() + '.csv', historyCsv(), 'text/csv'); return; }
  if (a === 'export-daily-csv') { download('route-assistant-daily-' + exportDate() + '.csv', buildDailyCsv(dailyDay(), state()), 'text/csv'); return; }
  if (a === 'export-xlsx') { downloadBlob('route-assistant-daily-' + exportDate() + '.xlsx', buildDailyXlsxBlob(dailyDay(), state())); return; }
  if (a === 'wipe-all') {
    if (!confirm("Erase this client's stops, history, settings, geocache, and encryption data? This can't be undone.")) return;
    clearSessionBuffers();
    await Store.wipeCurrentAccount();
    selectedDate = todayKey();
    currentTab = 'route';
    render(); toast('Current account data wiped');
    return;
  }
});

document.addEventListener('change', (e) => {
  bumpActivity();
  if (Store.needsLogin() && !isAccountBypassEnabled()) {
    const el = e.target;
    if (el.id === 'setup-product-file' && el.files && el.files[0]) {
      parseProductFile(el.files[0]).then((parsed) => {
        productImportPreview = parsed.products;
        productImportWarnings = parsed.warnings || [];
        render();
      }).catch(() => { authError = 'Could not read that product file.'; render(); });
    }
    return;
  }
  if (Store.isLocked()) return;
  const el = e.target;
  if (el.id === 'route-date' && el.value) {
    hideAutoNavBanner();
    if (routeFileUndo && routeFileUndo.date !== el.value) clearRouteFileUndo();
    selectedDate = el.value;
    optimizeStatus = '';
    optimizeStatusWarn = false;
    render();
    return;
  }
  if (el.id === 'history-date') { historyDate = el.value; render(); return; }
  if (el.id === 'de-same') { $('#de-fields').hidden = el.checked; return; }
  if (el.id === 'lunch-min') {
    Store.update((st) => {
      if (!st.days[selectedDate]) Store.getDay(selectedDate, true);
      st.days[selectedDate].lunchMinutes = el.value === '' ? null : Math.max(0, Math.floor(Number(el.value) || 0));
    });
    return;
  }
  if (el.id === 'setup-product-file' && el.files && el.files[0]) {
    parseProductFile(el.files[0]).then((parsed) => {
      productImportPreview = parsed.products;
      productImportWarnings = parsed.warnings || [];
      render();
    }).catch(() => { authError = 'Could not read that product file.'; render(); });
    return;
  }
  if (el.id === 'product-import-file' && el.files && el.files[0]) {
    parseProductFile(el.files[0]).then((parsed) => {
      const ta = $('#product-import-text');
      if (ta) ta.value = parsed.products.map((p) => [p.code, p.name].filter(Boolean).join(',')).join('\n');
      const preview = $('#product-import-preview');
      if (preview) {
        preview.hidden = false;
        preview.innerHTML = '<b>Preview (' + parsed.products.length + ')</b><ul>' + parsed.products.map((p) => '<li>' + esc((p.code ? p.code + ' — ' : '') + p.name) + '</li>').join('') + '</ul>';
      }
    }).catch(() => toast('Could not read that product file.'));
    return;
  }
  if (el.id === 'privacy-blur') {
    Store.update((st) => { st.settings.security.privacyBlur = el.checked; });
    return;
  }
  if (el.id === 'preferred-nav-app') {
    Store.update((st) => { st.settings.preferredNavApp = normalizeNavApp(el.value); });
    return;
  }
  if (el.dataset && el.dataset.action === 'product-select') {
    const idx = Number(el.dataset.row);
    if (productRows[idx]) productRows[idx].itemId = el.value;
    syncAutoReturns();
    renderCompleteProducts();
    return;
  }
  if (el.id === 'import-file' && el.files && el.files[0]) {
    disarmIntentionalPicker();
    el.files[0].text().then((t) => { $('#import-text').value = t; });
    return;
  }
  if (el.id === 'route-file-input' && el.files && el.files[0]) {
    disarmIntentionalPicker();
    const file = el.files[0];
    el.value = '';
    closeSheet();
    readRouteFile(file);
    return;
  }
  if ((el.id === 'manifest-camera-fallback' || el.id === 'manifest-upload-input') && el.files && el.files.length) {
    disarmIntentionalPicker();
    const files = Array.from(el.files);
    el.value = '';
    queueManifestFiles(files);
    return;
  }
  if (el.id === 'restore-file' && el.files && el.files[0]) {
    disarmIntentionalPicker();
    el.files[0].text().then(async (t) => {
      try {
        const data = JSON.parse(t);
        if (data && data.kind === 'route-assistant-encrypted-backup') {
          pendingBackup = data;
          openSheet('<h2>Restore encrypted backup</h2>' +
            '<label for="restore-pass">Backup password</label><input id="restore-pass" type="password" autocomplete="current-password" />' +
            '<div class="grid-2 mt-10"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
            '<button class="btn" data-action="restore-encrypted">Restore backup</button></div>');
          return;
        } else {
          const st = data && data.state ? data.state : data;
          if (!st || typeof st !== 'object' || (!st.days && !st.history)) throw new Error('bad');
          if (!confirm('Replace all current data with this backup?')) return;
          Store.replace(st);
        }
        render(); toast('Backup restored');
      } catch (_) { toast('That file is not a Route Assistant backup.'); }
    });
    return;
  }
  const act = el.dataset ? el.dataset.action : null;
  if (act === 'toggle-reminder') {
    Store.update((st) => {
      const r = st.reminders.find((x) => x.id === el.dataset.id);
      if (!r) return;
      r.doneOn = r.doneOn || {};
      if (el.checked) r.doneOn[selectedDate] = new Date().toISOString(); else delete r.doneOn[selectedDate];
    });
    render();
  }
});

document.addEventListener('input', (e) => {
  bumpActivity();
  if (e.target && e.target.id === 'admin-target') adminUnlockDraft.target = e.target.value;
  if (e.target && e.target.id === 'admin-username') adminUnlockDraft.username = e.target.value;
  if (e.target && e.target.id === 'admin-pass') adminUnlockDraft.pass = e.target.value;
  if (e.target && e.target.id === 'admin-temp-pass') adminUnlockDraft.temp = e.target.value;
  if (Store.needsLogin() || Store.isLocked()) return;
  if (e.target.id === 'history-search') {
    historyQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const again = $('#history-search');
    if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) {} }
    return;
  }
  if (e.target.id === 'today-search') {
    setTodaySearchQuery(e.target.value);
    return;
  }
  if (e.target && e.target.id === 'route-paste-text') {
    syncPasteImportButton();
    return;
  }
  if (e.target && e.target.dataset && e.target.dataset.reviewAccount != null) {
    readScanReviewEdits();
    const saved = collectSavedCustomerStops(state(), { excludeDate: selectedDate });
    scanState.reviewStops = flagScanReviewRows(scanState.reviewStops, saved, profile(), { dedupe: false });
    const review = $('#scan-review');
    if (review) {
      const pos = e.target.selectionStart;
      const index = e.target.dataset.reviewAccount;
      review.outerHTML = scanReviewHtml();
      const importBtn = document.querySelector('[data-action="import-scanned-stops"]');
      if (importBtn) importBtn.textContent = SCAN_REVIEW_IMPORT + ' (' + extractedScanStopCount() + ')';
      const again = document.querySelector('[data-review-account="' + index + '"]');
      if (again) {
        again.focus();
        try { again.setSelectionRange(pos, pos); } catch (_) {}
      }
    }
    return;
  }
  if (e.target.dataset && e.target.dataset.rowQty != null) {
    const idx = Number(e.target.dataset.rowQty);
    const normalized = normalizeQtyInputString(e.target.value);
    if (e.target.value !== normalized) e.target.value = normalized;
    if (productRows[idx]) productRows[idx].qty = parseQtyInput(e.target.value);
    syncAutoReturns();
    const ret = $('#bottle-returns');
    if (ret && !bottleReturnsManual) ret.value = qtyDisplayValue(bottleReturnsValue);
    return;
  }
  if (e.target.id === 'bottle-returns') {
    bottleReturnsManual = true;
    const normalized = normalizeQtyInputString(e.target.value, { allowNegative: true });
    if (e.target.value !== normalized && e.target.value !== '-') e.target.value = normalized;
    bottleReturnsValue = parseQtyInput(e.target.value, { allowNegative: true });
    const hint = $('#returns-hint');
    if (hint) hint.textContent = 'Manual bottle return count.';
  }
});

document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (!isQtyField(el)) return;
  sanitizeQtyFields($('#sheet-root') || document);
  try { el.setSelectionRange(el.value.length, el.value.length); } catch (_) {}
});

document.addEventListener('blur', (e) => {
  const el = e.target;
  if (!el) return;
  if (el.dataset && el.dataset.rowQty != null) {
    const idx = Number(el.dataset.rowQty);
    const qty = parseQtyInput(el.value);
    if (productRows[idx]) productRows[idx].qty = qty;
    el.value = qtyDisplayValue(qty);
    syncAutoReturns();
    const ret = $('#bottle-returns');
    if (ret && !bottleReturnsManual) ret.value = qtyDisplayValue(bottleReturnsValue);
    return;
  }
  if (el.id === 'bottle-returns') {
    bottleReturnsValue = parseQtyInput(el.value, { allowNegative: true });
    el.value = qtyDisplayValue(bottleReturnsValue);
  }
}, true);

document.addEventListener('keydown', (e) => {
  bumpActivity();
  noteFieldKeydown(e);
  if (e.key === 'Escape') {
    if (todaySearchQuery && !sheetOpen()) {
      clearTodaySearch();
      return;
    }
    if (scanState.busy) abortAiRequest();
    stopCameraTracks();
    if (sheetOpen()) closeSheet();
  }
});

let drag = null;
document.addEventListener('pointerdown', (e) => {
  bumpActivity();
  if (Store.isLocked()) return;
  const h = e.target.closest('[data-drag]');
  if (!h) return;
  const card = h.closest('.stop');
  drag = { id: h.dataset.drag, card, startY: e.clientY, moved: false };
  try { h.setPointerCapture(e.pointerId); } catch (_) {}
  e.preventDefault();
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.moved && Math.abs(e.clientY - drag.startY) < 6) return;
  drag.moved = true;
  drag.card.classList.add('dragging');
  const over = document.elementFromPoint(e.clientX, e.clientY);
  const target = over && over.closest ? over.closest('.stop') : null;
  document.querySelectorAll('.stop.drag-over').forEach((x) => x.classList.remove('drag-over'));
  if (target && target !== drag.card) target.classList.add('drag-over');
  drag.target = target && target !== drag.card ? target.dataset.stopId : null;
  if (e.clientY < 90) window.scrollBy(0, -12);
  else if (e.clientY > window.innerHeight - 110) window.scrollBy(0, 12);
});
function endDrag() {
  if (!drag) return;
  const { id, target, moved } = drag;
  drag = null;
  if (!moved || !target) { render(); return; }
  Store.update((st) => {
    const stops = st.days[selectedDate].stops;
    const from = stops.findIndex((s) => s.id === id);
    const to = stops.findIndex((s) => s.id === target);
    if (from < 0 || to < 0) return;
    const [x] = stops.splice(from, 1);
    stops.splice(to, 0, x);
  });
  render();
}
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

window.addEventListener('popstate', () => {
  if (!todaySearchQuery && !todaySearchHistoryPushed) return;
  todaySearchHistoryPushed = false;
  todaySearchQuery = '';
  todaySearchAutoOpened = '';
  const y = todaySearchScrollY || 0;
  if (sheetOpen() && $('#stop-detail')) closeSheet();
  render();
  try { window.scrollTo(0, y); } catch (_) {}
});

window.addEventListener('online', updateNetStatus);
window.addEventListener('offline', updateNetStatus);
document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t) return;
  if (t.matches && t.matches('input[type="file"]')) armIntentionalPicker();
  const label = t.closest ? t.closest('label') : null;
  if (label && label.querySelector && label.querySelector('input[type="file"]')) armIntentionalPicker();
  if (label && label.getAttribute && label.getAttribute('for') === 'route-file-input') armIntentionalPicker();
}, true);
document.addEventListener('change', (e) => {
  if (e.target && e.target.matches && e.target.matches('input[type="file"]')) disarmIntentionalPicker();
}, true);
document.addEventListener('cancel', (e) => {
  if (e.target && e.target.matches && e.target.matches('input[type="file"]')) disarmIntentionalPicker();
}, true);
window.addEventListener('focus', () => disarmIntentionalPicker());

function handleBackgrounded() {
  applyPrivacyBlur(true);
  if (routePushPollTimer) {
    clearTimeout(routePushPollTimer);
    routePushPollTimer = null;
  }
  if (Store.needsLogin()) return;
  if (!backgroundedAt) backgroundedAt = Date.now();
  if (Store.isLocked()) renderLockScreen();
}

function handleForegrounded() {
  if (intentionalPicker) disarmIntentionalPicker();
  if (maybeLockIfTimeoutExpired()) return;
  backgroundedAt = 0;
  if (Store.isLocked()) render();
  else {
    applyPrivacyBlur(false);
    startRoutePushPolling();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) handleBackgrounded();
  else handleForegrounded();
});
window.addEventListener('pagehide', () => handleBackgrounded());
window.addEventListener('pageshow', () => handleForegrounded());
document.addEventListener('ra-qa-expire-autolock', () => {
  lastActivity = Date.now() - (currentAutoLockMinutes() || DEFAULT_AUTO_LOCK_MINUTES) * 60000 - 1;
  backgroundedAt = lastActivity;
  maybeLockIfTimeoutExpired();
});

(async function init() {
  await Store.initEncrypted();
  if (isAccountBypassEnabled()) {
    try {
      await Store.startLocalTestSession();
    } catch (_) {}
  }
  paintStaticIcons();
  scheduleAutoLock();
  setupDraft = defaultSetupDraft();
  const uploadInput = $('#manifest-upload-input');
  const cameraFallback = $('#manifest-camera-fallback');
  if (uploadInput) uploadInput.setAttribute('accept', MANIFEST_ACCEPT);
  if (cameraFallback) cameraFallback.setAttribute('accept', MANIFEST_ACCEPT);
  render();
  startRoutePushPolling();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      if (reg && typeof reg.update === 'function') reg.update().catch(() => {});
    }).catch(() => {});
  }
})();
