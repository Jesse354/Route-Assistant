import {
  Store,
  todayKey,
  REMINDER_BUCKETS,
  makeUid,
  toNumOrNull,
  STOP_STATUS_LABELS,
  computeAutoBottleReturns,
  sumDeliveredPieces
} from './store.js';
import { parseStopList } from './importParser.js';
import { optimizeRoadRoute, hasCoords } from './optimize.js';
import { buildDailyCsv, buildDailyXlsxBlob } from './xlsxExport.js';
import { icon } from './icons.js';
import { sanitizeText } from './crypto.js';
import {
  abortAiRequest,
  aiErrorMessage,
  fetchAiHealth,
  parseVoiceMemo,
  scanManifestPhoto,
  validateImageDataUrl,
  AI_UNCONFIGURED_MESSAGE
} from './aiClient.js';
import { parseQtyInput, qtyDisplayValue, normalizeQtyInputString, isBlankQtyValue } from './qtyInput.js';

const TABS = ['route', 'history', 'reminders', 'settings'];
let currentTab = 'route';
let selectedDate = todayKey();
let showDone = true;
let historyQuery = '';
let historyDate = '';
let optimizeStatus = '';
let optimizeBusy = false;
let pinBuffer = '';
let pinError = '';
let lastActivity = Date.now();
let autoLockTimer = null;
let voiceState = 'idle'; // idle | listening | processing
let voiceSession = null;
let scanState = { busy: false, error: '', preview: '' };
let cameraStream = null;
let lastManifestFile = null;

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
const itemName = (id) => { const t = itemTypes().find((x) => x.id === id); return t ? t.name : id; };
const itemByName = (name) => {
  const key = String(name || '').trim().toLowerCase();
  return itemTypes().find((t) => t.name.toLowerCase() === key) || null;
};

const SAMPLE_STOPS = [
  { code: 'S1', name: 'Oak St Bakery', address: '120 Oak St', notes: 'Use side door before 9 AM', tags: ['5-Gallon Purified Water'], willCall: false },
  { code: 'S2', name: 'Pine Dental Clinic', address: '410 Pine Ave, Suite 2', notes: 'Front desk signs for delivery', tags: ['5-Gallon Purified Water'], willCall: false },
  { code: 'S3', name: 'Maple Street Library', address: '75 Maple St', notes: '', tags: ['50lb Salt'], willCall: false },
  { code: 'S4', name: 'Sample Stop A', address: '28 Birch Ln', notes: 'Leave at garage door if nobody answers', tags: ['5-Gallon DI Water'], willCall: true },
  { code: 'S5', name: 'Cedar Park Cafe', address: '902 Cedar Rd', notes: 'Deliveries through back entrance', tags: ['3-Gallon Purified Water', '40lb Salt'], willCall: false },
  { code: 'S6', name: 'Sample Stop B', address: '144 Birch Ln', notes: '', tags: ['1-Gallon DI Water'], willCall: false },
  { code: 'S7', name: 'Elm Street Gym', address: '330 Elm St', notes: 'Ask for manager', tags: ['5-Gallon Purified Water'], willCall: false }
];

function makeStop(p) {
  return {
    id: makeUid('st'),
    code: sanitizeText(p.code || '', 32),
    name: sanitizeText(p.name || '', 160),
    address: sanitizeText(p.address || '', 240),
    notes: sanitizeText(p.notes || '', 500),
    tags: Array.isArray(p.tags) ? p.tags.map((t) => sanitizeText(t, 60)).filter(Boolean) : [],
    willCall: !!p.willCall,
    lat: toNumOrNull(p.lat),
    lng: toNumOrNull(p.lng),
    status: 'pending',
    statusAt: null,
    counts: {},
    bottleReturns: 0,
    bottleReturnsManuallyEdited: false,
    logNote: ''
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
}

function renderLockScreen() {
  const root = $('#lock-root');
  if (!Store.isLocked()) {
    root.innerHTML = '';
    document.body.classList.remove('app-locked');
    const lockBtn = $('#lock-now-btn');
    if (lockBtn) lockBtn.hidden = !Store.hasPin();
    return;
  }
  document.body.classList.add('app-locked');
  applyPrivacyBlur(true);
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
    ).join('') + '</div></div>';
}

function render() {
  paintStaticIcons();
  renderLockScreen();
  if (Store.isLocked()) {
    view().innerHTML = '';
    $('#reminder-banner').hidden = true;
    return;
  }
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === currentTab));
  $('#topbar-sub').textContent = fmtDateLong(selectedDate);
  updateNetStatus();
  renderBanner();
  const v = view();
  if (currentTab === 'route') v.innerHTML = renderRoute();
  else if (currentTab === 'history') v.innerHTML = renderHistory();
  else if (currentTab === 'reminders') v.innerHTML = renderReminders();
  else v.innerHTML = renderSettings();
  document.querySelectorAll('[data-progress]').forEach((el) => {
    el.style.width = (el.getAttribute('data-progress') || '0') + '%';
  });
  updateVoiceUi();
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

function stopCard(s, idx, isNext, total) {
  const cls = ['stop', s.status === 'done' ? 'done' : '', s.status === 'attempted' ? 'attempted' : '', s.status === 'skipped' ? 'skipped' : '', isNext ? 'next' : ''].filter(Boolean).join(' ');
  const maps = s.address ? esc(s.address) : '<span class="muted">No address</span>';
  const tags = (s.tags || []).map((t) => '<span class="chip tag">' + esc(t) + '</span>').join('');
  let logged = '';
  if (s.status === 'done') {
    const bits = [countsText(s.counts), s.bottleReturns ? ('Returns ' + s.bottleReturns) : '', s.logNote].filter(Boolean);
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
    '<div class="stop-body">' +
      '<div class="stop-name">' + (s.code ? '<span class="stop-code">' + esc(s.code) + '</span>' : '') + esc(s.name || s.address || 'Unnamed stop') +
        (s.willCall ? '<span class="badge willcall">Will Call</span>' : '') + (isNext ? '<span class="badge next">Next</span>' : '') + statusBadge(s) + '</div>' +
      '<div class="stop-address">' + maps + '</div>' +
      (s.notes ? '<div class="stop-notes">' + esc(s.notes) + '</div>' : '') +
      (tags ? '<div class="chips">' + tags + '</div>' : '') +
      logged +
    '</div>' +
    '<div class="stop-side">' +
      '<button class="drag-handle" data-drag="' + s.id + '" aria-label="Drag to reorder" title="Drag to reorder">' + icon('grip', 18) + '</button>' +
      '<button class="btn ghost sm icon" data-action="move-up" data-id="' + s.id + '" aria-label="Move up"' + (idx === 0 ? ' disabled' : '') + '>&#9650;</button>' +
      '<button class="btn ghost sm icon" data-action="move-down" data-id="' + s.id + '" aria-label="Move down"' + (idx === total - 1 ? ' disabled' : '') + '>&#9660;</button>' +
    '</div>' +
    '<div class="stop-actions">' + actions +
      '<button class="btn ghost icon" data-action="edit-stop" data-id="' + s.id + '" aria-label="Edit stop">Edit</button>' +
    '</div>' +
  '</article>';
}

function renderRoute() {
  const d = day();
  const stops = d ? d.stops : [];
  const t = dayTotals(selectedDate);
  const nextIdx = stops.findIndex((s) => s.status === 'pending');
  const chips = Object.entries(t.counts).map(([id, n]) => '<span class="chip">' + esc(itemName(id)) + ': <b>' + n + '</b></span>').join('');
  const handled = t.done + t.attempted + t.skipped;
  const pct = t.total ? Math.round((handled / t.total) * 100) : 0;

  let html = '<div class="card">' +
    '<div class="row"><label for="route-date" class="m-0">Route date</label>' +
    '<input type="date" id="route-date" value="' + esc(selectedDate) + '" class="w-auto" /></div>' +
    '<div class="summary mt-10">' +
      '<div class="stat"><b>' + t.done + '/' + t.total + '</b><span>Delivered</span></div>' +
      '<div class="stat"><b>' + t.pieces + '</b><span>Total pieces</span></div>' +
      '<div class="stat"><b>' + t.attempted + '</b><span>Attempted</span></div>' +
    '</div>' +
    '<div class="summary mt-8">' +
      '<div class="stat"><b>' + t.skipped + '</b><span>Skipped</span></div>' +
      '<div class="stat"><b>' + t.bottleReturns + '</b><span>Bottle returns</span></div>' +
      '<div class="stat"><b>' + t.pending + '</b><span>Pending</span></div>' +
    '</div>' +
    (chips ? '<div class="chips">' + chips + (t.bottleReturns ? '<span class="chip returns">Bottle returns: <b>' + t.bottleReturns + '</b></span>' : '') + '</div>' : (t.bottleReturns ? '<div class="chips"><span class="chip returns">Bottle returns: <b>' + t.bottleReturns + '</b></span></div>' : '')) +
    '<div class="progress" aria-hidden="true"><div data-progress="' + pct + '"></div></div>' +
  '</div>';

  html += '<div class="grid-2 mb-8">' +
    '<button class="btn" data-action="add-stop">+ Add Stop</button>' +
    '<button class="btn ghost" data-action="import">Paste / Import</button>' +
  '</div>' +
  '<div class="grid-2 mb-8">' +
    '<button class="btn ghost" data-action="scan-manifest">Scan Manifest</button>' +
    '<button class="btn ghost" data-action="more-route">More&hellip;</button>' +
  '</div>' +
  '<div class="grid-2 mb-12">' +
    '<button class="btn accent" data-action="optimize"' + (t.pending < 2 || optimizeBusy ? ' disabled' : '') + '>' + (optimizeBusy ? 'Optimizing…' : 'Optimize Order') + '</button>' +
    '<button class="btn ghost" data-action="undo-optimize"' + (!Store.canUndoOptimize(selectedDate) ? ' disabled' : '') + '>Undo Optimize</button>' +
  '</div>';
  if (optimizeStatus) html += '<div class="notice" role="status">' + esc(optimizeStatus) + '</div>';

  if (!stops.length) {
    html += '<div class="card empty"><div class="big">&#128666;</div><h2>No stops yet</h2>' +
      '<p class="muted">Add stops one at a time, paste your day\'s list, or scan a paper manifest.</p>' +
      '<button class="btn outline" data-action="load-sample">Load Sample Route</button></div>';
    return html;
  }

  if (nextIdx >= 0) {
    const n = stops[nextIdx];
    html += '<div class="card next-card"><div class="muted small">NEXT STOP &middot; #' + (nextIdx + 1) + '</div>' +
      '<div class="stop-name">' + (n.code ? '<span class="stop-code">' + esc(n.code) + '</span>' : '') + esc(n.name || n.address) + (n.willCall ? '<span class="badge willcall">Will Call</span>' : '') + '</div>' +
      '<div class="stop-address">' + esc(n.address) + '</div>' +
      (n.notes ? '<div class="stop-notes">' + esc(n.notes) + '</div>' : '') +
      '<div class="stop-actions mt-10"><button class="btn success" data-action="complete" data-id="' + n.id + '">Complete</button>' +
      '<button class="btn attempted" data-action="attempted" data-id="' + n.id + '">Attempted</button>' +
      '<button class="btn ghost" data-action="skip" data-id="' + n.id + '">Skip</button></div>' +
    '</div>';
  } else {
    html += '<div class="card"><b>All stops handled.</b> <span class="muted">' + t.done + ' delivered, ' + t.attempted + ' attempted, ' + t.skipped + ' skipped.</span>' +
      '<div class="grid-2 mt-10"><button class="btn" data-action="export-xlsx">Export daily .xlsx</button><button class="btn ghost" data-action="export-daily-csv">Export daily CSV</button></div></div>';
  }

  html += '<div class="row section-title"><span>Stops (' + stops.length + ')</span>' +
    (handled ? '<button class="btn ghost sm" data-action="toggle-done">' + (showDone ? 'Hide finished' : 'Show finished (' + handled + ')') + '</button>' : '') + '</div>';
  html += '<div id="stop-list">';
  stops.forEach((s, i) => {
    if (!showDone && s.status !== 'pending') return;
    html += stopCard(s, i, i === nextIdx, stops.length);
  });
  html += '</div>';
  return html;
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
    .filter((h) => !q || [h.name, h.code, h.address, h.notes, countsText(h.counts)].join(' ').toLowerCase().includes(q))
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
      html += '<div class="card hist-group"><div class="stop-name">' + (first.code ? '<span class="stop-code">' + esc(first.code) + '</span>' : '') + esc(first.name || first.address) + '</div>' +
        (first.address && first.name ? '<div class="muted small">' + esc(first.address) + '</div>' : '') +
        '<div class="muted small">' + list.length + ' visit' + (list.length > 1 ? 's' : '') + '</div>';
      for (const h of list) {
        const label = STOP_STATUS_LABELS[h.status] || h.status;
        const what = h.status === 'done'
          ? (esc(countsText(h.counts)) || '<span class="muted">No counts</span>') + (h.bottleReturns ? ' · Returns ' + esc(h.bottleReturns) : '')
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
    (hasCoords(dp) ? ' <span class="badge done">located</span>' : '');
}

function renderSettings() {
  const s = state().settings;
  let html = '<div class="card"><h2>Item types</h2><p class="muted small">These products appear in the single-row logger. Water items except 1-Gallon DI Water auto-fill bottle returns.</p>';
  s.itemTypes.forEach((t) => {
    html += '<div class="rem"><div class="rem-text">' + esc(t.name) + (t.countsPieces ? '' : ' <span class="muted small">(not counted in pieces)</span>') +
      (t.autoReturnBottle ? ' <span class="muted small">· auto bottle return</span>' : '') + '</div>' +
      '<button class="btn ghost sm icon" data-action="edit-item" data-id="' + t.id + '" aria-label="Edit ' + esc(t.name) + '">Edit</button></div>';
  });
  html += '<button class="btn ghost sm mt-8" data-action="add-item">+ Add item type</button></div>';

  html += '<div class="card"><h2>Start / End depot</h2>' +
    '<div class="rem"><div class="rem-text"><span class="muted small">Start</span><br>' + depotSummary(s.depotStart) + '</div></div>' +
    '<div class="rem"><div class="rem-text"><span class="muted small">End</span><br>' + (s.depotEnd.sameAsStart ? 'Same as start' : depotSummary(s.depotEnd)) + '</div></div>' +
    '<button class="btn ghost sm mt-8" data-action="edit-depots">Edit depots</button>' +
    '<p class="muted small">Optimize Order looks up addresses and driving times when online, then falls back to on-device ordering if the network is unavailable.</p>' +
  '</div>';

  html += '<div class="card"><h2>Shift &amp; pay</h2>' +
    '<p class="muted small">Optional. Used only on the daily spreadsheet if you fill these in.</p>' +
    '<label for="pay-hourly">Hourly rate</label><input id="pay-hourly" inputmode="decimal" value="' + esc(s.pay.hourlyRate ?? '') + '" placeholder="Leave blank if unused" />' +
    '<label for="pay-piece">Piece rate</label><input id="pay-piece" inputmode="decimal" value="' + esc(s.pay.pieceRate ?? '') + '" placeholder="Leave blank if unused" />' +
    '<label for="pay-lunch">Default lunch minutes</label><input id="pay-lunch" type="text" inputmode="numeric" value="' + esc(qtyDisplayValue(s.pay.defaultLunchMinutes)) + '" placeholder="0" />' +
    '<button class="btn ghost sm mt-8" data-action="save-pay">Save pay settings</button></div>';

  html += '<div class="card"><h2>Security</h2>' +
    '<p class="muted small">Route data is encrypted on this device. Set a PIN to lock the app after inactivity.</p>' +
    '<p class="muted small">' + (Store.hasPin() ? 'PIN lock is on.' : 'PIN lock is off.') + '</p>' +
    '<label for="auto-lock">Auto-lock after minutes (0 = off)</label>' +
    '<input id="auto-lock" inputmode="numeric" value="' + esc(s.security.autoLockMinutes) + '" />' +
    '<label class="check-row"><input type="checkbox" id="privacy-blur"' + (s.security.privacyBlur !== false ? ' checked' : '') + ' /> Privacy blur when the app is in the background</label>' +
    '<div class="grid-2"><button class="btn ghost" data-action="set-pin">' + (Store.hasPin() ? 'Change PIN' : 'Set PIN') + '</button>' +
    (Store.hasPin() ? '<button class="btn ghost" data-action="remove-pin">Remove PIN</button>' : '<button class="btn ghost" data-action="save-security">Save security</button>') +
    '</div>' +
    (Store.hasPin() ? '<button class="btn ghost block mt-8" data-action="save-security">Save security</button>' : '') +
  '</div>';

  const dayCount = Object.keys(state().days).length;
  html += '<div class="card"><h2>Backup &amp; data</h2>' +
    '<p class="muted small">' + dayCount + ' route day' + (dayCount === 1 ? '' : 's') + ', ' + state().history.length + ' history entries. Everything is stored only on this device.</p>' +
    '<div class="grid-2"><button class="btn ghost" data-action="backup">Encrypted backup</button><button class="btn ghost" data-action="restore">Restore backup</button></div>' +
    '<input type="file" id="restore-file" accept="application/json,.json" hidden />' +
    '<div class="grid-2 mt-8"><button class="btn ghost" data-action="export-xlsx">Export daily .xlsx</button><button class="btn ghost" data-action="export-daily-csv">Export daily CSV</button></div>' +
    '<div class="grid-2 mt-8"><button class="btn ghost" data-action="export-csv">Export history CSV</button><button class="btn ghost" data-action="load-sample">Load Sample Route</button></div>' +
    '<hr class="sep" />' +
    '<button class="btn danger block" data-action="wipe-all">Wipe All Data</button>' +
  '</div>';
  html += '<p class="muted small ta-center">Route Assistant · works offline</p>';
  return html;
}

function openSheet(html) {
  const root = $('#sheet-root');
  root.innerHTML = '<div class="sheet-backdrop" data-action="sheet-backdrop"><div class="sheet" role="dialog" aria-modal="true">' + html + '</div></div>';
}
function closeSheet() {
  abortAiRequest();
  stopCameraTracks();
  scanState.busy = false;
  $('#sheet-root').innerHTML = '';
}
function sheetOpen() { return !!$('#sheet-root').innerHTML; }

function stopFormSheet(stop) {
  const s = stop || makeStop({});
  openSheet('<h2>' + (stop ? 'Edit stop' : 'Add stop') + '</h2>' +
    '<div class="grid-2"><div><label for="f-code">Stop code / #</label><input id="f-code" value="' + esc(s.code) + '" /></div>' +
    '<div><label for="f-tags">Items / tags</label><input id="f-tags" value="' + esc((s.tags || []).join(', ')) + '" placeholder="Water, Salt" /></div></div>' +
    '<label for="f-name">Name</label><input id="f-name" value="' + esc(s.name) + '" />' +
    '<label for="f-address">Address</label><input id="f-address" value="' + esc(s.address) + '" />' +
    '<label for="f-notes">Access / delivery notes</label><textarea id="f-notes" enterkeyhint="done" class="notes-short">' + esc(s.notes) + '</textarea>' +
    '<label class="check-row"><input type="checkbox" id="f-willcall"' + (s.willCall ? ' checked' : '') + ' /> Will Call</label>' +
    '<details><summary class="muted small">Coordinates (optional)</summary><div class="grid-2"><div><label for="f-lat">Latitude</label><input id="f-lat" inputmode="decimal" value="' + (s.lat ?? '') + '" /></div>' +
    '<div><label for="f-lng">Longitude</label><input id="f-lng" inputmode="decimal" value="' + (s.lng ?? '') + '" /></div></div></details>' +
    '<div class="sheet-actions">' + (stop ? '<button class="btn danger" data-action="delete-stop" data-id="' + s.id + '">Delete</button>' : '') +
    '<button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn" data-action="save-stop" data-id="' + (stop ? s.id : '') + '">Save</button></div>');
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
  const options = itemTypes().map((t) => '<option value="' + esc(t.id) + '"' + (t.id === row.itemId ? ' selected' : '') + '>' + esc(t.name) + '</option>').join('');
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

function completeSheet(stop) {
  completeStopId = stop.id;
  const existing = stop.counts || {};
  const entries = Object.entries(existing).filter(([, n]) => Number(n) > 0);
  productRows = entries.length
    ? entries.map(([itemId, qty]) => ({ itemId, qty: Number(qty) || 0 }))
    : [{ itemId: itemTypes()[0] ? itemTypes()[0].id : '', qty: 0 }];
  bottleReturnsManual = !!stop.bottleReturnsManuallyEdited;
  bottleReturnsValue = bottleReturnsManual ? (Number(stop.bottleReturns) || 0) : computeAutoBottleReturns(countsFromRows(), itemTypes());
  const last = Store.getLastDeliveryForStop(stop, { excludeDate: selectedDate });
  openSheet('<h2>' + (stop.status === 'done' ? 'Edit counts' : 'Complete stop') + '</h2>' +
    '<div class="muted">' + (stop.code ? esc(stop.code) + ' · ' : '') + esc(stop.name || stop.address) + (stop.willCall ? ' <span class="badge willcall">Will Call</span>' : '') + '</div>' +
    (last && last.summary ? '<p class="muted small">Last delivered: ' + esc(last.summary) + ' <button class="btn ghost sm" data-action="repeat-last" data-id="' + stop.id + '">Repeat last</button></p>' : '') +
    '<div id="product-rows" class="product-rows">' + productRows.map(productRowHtml).join('') + '</div>' +
    '<button type="button" class="add-product-btn" data-action="add-product-row">+ Add product</button>' +
    '<div class="returns-row">' +
      '<div class="returns-label"><strong>' + icon('bottle', 16) + ' Bottle Returns</strong><span id="returns-hint">' +
        (bottleReturnsManual ? 'Manual bottle return count.' : 'Auto-matched to eligible water bottles — tap to adjust.') +
      '</span></div>' +
      '<div class="qty-stepper">' +
        '<button type="button" class="btn ghost" data-action="returns-dec" aria-label="Fewer returns">−</button>' +
        '<input type="text" inputmode="decimal" autocomplete="off" id="bottle-returns" value="' + esc(qtyDisplayValue(bottleReturnsValue)) + '" placeholder="0" aria-label="Bottle returns" />' +
        '<button type="button" class="btn ghost" data-action="returns-inc" aria-label="More returns">+</button>' +
      '</div>' +
    '</div>' +
    '<label for="c-note">Quick note (optional)</label>' +
    '<input id="c-note" enterkeyhint="done" autocomplete="off" value="' + esc(stop.logNote || '') + '" />' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn success" data-action="save-complete" data-id="' + stop.id + '">' + (stop.status === 'done' ? 'Save' : 'Complete') + '</button></div>');
  sanitizeQtyFields($('#sheet-root') || document);
}

function attemptedSheet(stop) {
  openSheet('<h2>Attempted — Nothing Delivered</h2>' +
    '<p class="muted">' + (stop.code ? esc(stop.code) + ' · ' : '') + esc(stop.name || stop.address) + '</p>' +
    '<p class="muted small">Use this when you reached the stop but delivered nothing, such as a locked door or product already on hand.</p>' +
    '<label for="c-note">Note (optional)</label>' +
    '<input id="c-note" enterkeyhint="done" autocomplete="off" value="' + esc(stop.logNote || '') + '" placeholder="e.g. closed" />' +
    '<div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Cancel</button>' +
    '<button class="btn attempted" data-action="save-attempted" data-id="' + stop.id + '">Save attempted</button></div>');
}

function moreRouteSheet() {
  const stops = stopsOf();
  openSheet('<h2>Route options</h2><div class="stack">' +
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
  openSheet('<h2>' + (t ? 'Edit item type' : 'Add item type') + '</h2>' +
    '<label for="i-name">Name</label><input id="i-name" value="' + esc(t ? t.name : '') + '" />' +
    '<label class="check-row"><input type="checkbox" id="i-pieces"' + (!t || t.countsPieces ? ' checked' : '') + ' /> Count toward Total pieces</label>' +
    '<label class="check-row"><input type="checkbox" id="i-returns"' + (t && t.autoReturnBottle ? ' checked' : '') + ' /> Auto-fill bottle returns</label>' +
    '<div class="sheet-actions">' + (t && itemTypes().length > 1 ? '<button class="btn danger" data-action="delete-item" data-id="' + t.id + '">Delete</button>' : '') +
    '<button class="btn ghost" data-action="close-sheet">Cancel</button><button class="btn" data-action="save-item" data-id="' + (t ? t.id : '') + '">Save</button></div>');
}

function depotsSheet() {
  const s = state().settings;
  const f = (p, dp) => '<label for="' + p + '-label">Label</label><input id="' + p + '-label" value="' + esc(dp.label || '') + '" placeholder="e.g. Warehouse" />' +
    '<label for="' + p + '-address">Address</label><input id="' + p + '-address" value="' + esc(dp.address || '') + '" />' +
    '<div class="grid-2"><div><label for="' + p + '-lat">Latitude (optional)</label><input id="' + p + '-lat" inputmode="decimal" value="' + (dp.lat ?? '') + '" /></div>' +
    '<div><label for="' + p + '-lng">Longitude (optional)</label><input id="' + p + '-lng" inputmode="decimal" value="' + (dp.lng ?? '') + '" /></div></div>';
  openSheet('<h2>Start / End depot</h2>' + f('ds', s.depotStart) +
    '<hr class="sep" /><label class="check-row"><input type="checkbox" id="de-same"' + (s.depotEnd.sameAsStart ? ' checked' : '') + ' /> End at the same place as start</label>' +
    '<div id="de-fields"' + (s.depotEnd.sameAsStart ? ' hidden' : '') + '>' + f('de', s.depotEnd) + '</div>' +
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

function scanSheet() {
  stopCameraTracks();
  openSheet('<h2>Scan Manifest</h2>' +
    '<p class="muted small">Take Photo opens the camera. Upload Photo picks an existing picture. The photo is sent only to the scan helper and is not stored.</p>' +
    (scanState.preview ? '<img class="scan-preview" alt="Manifest preview" src="' + scanState.preview + '" />' : '') +
    (scanState.busy ? '<div class="notice" role="status">Scanning manifest photo…</div>' : '') +
    (scanState.error ? '<div class="notice warn" role="alert">' + esc(scanState.error) + '</div>' : '') +
    '<div class="scan-actions">' +
      '<button class="btn" data-action="take-manifest-photo">Take Photo</button>' +
      '<button class="btn ghost" data-action="upload-manifest-photo">Upload Photo</button>' +
      (scanState.error ? '<button class="btn outline" data-action="retry-scan">Retry</button>' : '') +
    '</div>' +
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
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    $('#manifest-camera-fallback').click();
    return;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    cameraSheet();
  } catch (_) {
    stopCameraTracks();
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
  runManifestScan(file);
}

function findStop(id) { return stopsOf().find((s) => s.id === id); }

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

const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

function historyCsv() {
  const types = itemTypes();
  const rows = [['Date', 'Time', 'Code', 'Name', 'Address', 'Status', 'Bottle Returns', 'Total Pieces'].concat(types.map((t) => t.name), ['Notes'])];
  const sorted = state().history.slice().sort((a, b) => String(a.completedAt).localeCompare(String(b.completedAt)));
  for (const h of sorted) {
    rows.push([h.date, fmtTime(h.completedAt), h.code, h.name, h.address, STOP_STATUS_LABELS[h.status] || h.status, h.bottleReturns || 0, h.pieces || 0]
      .concat(types.map((t) => (h.counts && h.counts[t.id]) || 0), [h.notes || '']));
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function addStops(list, replace) {
  Store.update((st) => {
    if (!st.days[selectedDate]) Store.getDay(selectedDate, true);
    const d = st.days[selectedDate];
    if (replace) d.stops = [];
    for (const p of list) d.stops.push(makeStop(p));
  });
}

async function optimizeRoute() {
  const d = day();
  if (!d) return;
  const pending = d.stops.filter((s) => s.status === 'pending');
  if (pending.length < 2) { toast('Need at least 2 pending stops.'); return; }
  const settings = state().settings;
  const start = { ...settings.depotStart };
  const end = settings.depotEnd.sameAsStart ? { ...settings.depotStart } : { ...settings.depotEnd };
  Store.saveOptimizeSnapshot(selectedDate);
  optimizeBusy = true;
  optimizeStatus = 'Looking up roads and driving times…';
  render();
  try {
    const copies = d.stops.map((s) => ({ ...s }));
    const result = await optimizeRoadRoute(copies, start, end, {
      geocodeCache: state().geocodeCache,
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
    if (result.mode === 'osrm') {
      const mins = result.durationSec ? Math.round(result.durationSec / 60) : null;
      optimizeStatus = 'Optimized by driving time' + (mins ? ' (about ' + mins + ' min)' : '') + '. Use Undo Optimize to restore the previous order.';
    } else if (result.mode === 'coords') {
      optimizeStatus = 'Optimized nearest-first on this device. Driving-time lookup was unavailable.';
    } else if (result.mode === 'street') {
      optimizeStatus = 'Grouped by street and house number. Add addresses or go online for road optimization.';
    } else {
      optimizeStatus = 'Route order is unchanged.';
    }
  } catch (_) {
    optimizeStatus = 'Could not optimize right now. The current order was kept.';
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
      currentStop: stop ? { code: stop.code, name: stop.name, address: stop.address, notes: stop.notes } : {},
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
    if (action === 'skip') {
      Store.logStopResult(selectedDate, stop.id, { status: 'skipped', logNote: parsed.logNote || text });
    } else if (action === 'attempted') {
      Store.logStopResult(selectedDate, stop.id, { status: 'attempted', logNote: parsed.logNote || text });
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
    }
    const next = nextPendingStop();
    const spoken = [
      parsed.speak || 'Stop logged.',
      next ? ('Next stop: ' + (next.name || next.address) + (next.address && next.name ? ', ' + next.address : '') + '.') : 'That was the last pending stop.',
      next && next.notes ? ('Access notes: ' + next.notes) : ''
    ].filter(Boolean).join(' ');
    speak(spoken);
    toast('Voice memo logged');
    render();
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
  }

  session.maxTimer = setTimeout(() => {
    if (voiceSession === session) finishVoiceMemo(session.transcript);
  }, 20000);
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open that photo.')); };
    img.src = url;
  });
}

async function compressManifestImage(file) {
  const img = await loadImageElement(file);
  const maxSide = 1400;
  const scale = Math.max(img.width, img.height) > maxSide ? maxSide / Math.max(img.width, img.height) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  if (dataUrl.length > 1_800_000) dataUrl = canvas.toDataURL('image/jpeg', 0.7);
  const checked = validateImageDataUrl(dataUrl);
  if (!checked.ok) throw new Error(checked.error);
  return checked.dataUrl;
}

async function runManifestScan(file) {
  scanState.busy = true;
  scanState.error = '';
  scanSheet();
  try {
    const health = await fetchAiHealth().catch(() => null);
    if (health && health.configured === false) {
      scanState.busy = false;
      scanState.error = AI_UNCONFIGURED_MESSAGE;
      scanSheet();
      return;
    }
    lastManifestFile = file;
    const dataUrl = await compressManifestImage(file);
    scanState.preview = dataUrl;
    scanSheet();
    const result = await scanManifestPhoto(dataUrl);
    const stops = Array.isArray(result.stops) ? result.stops : [];
    if (!stops.length) throw new Error('No stops were found on that photo.');
    addStops(stops, false);
    scanState = { busy: false, error: '', preview: '' };
    closeSheet();
    render();
    toast('Imported ' + stops.length + ' stop' + (stops.length > 1 ? 's' : '') + ' from the photo');
  } catch (err) {
    scanState.busy = false;
    scanState.error = aiErrorMessage(err);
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

function scheduleAutoLock() {
  clearInterval(autoLockTimer);
  autoLockTimer = setInterval(() => {
    if (!Store.hasPin() || Store.isLocked()) return;
    const mins = Number(state().settings.security.autoLockMinutes) || 0;
    if (mins <= 0) return;
    if (Date.now() - lastActivity >= mins * 60000) {
      Store.lock();
      pinBuffer = '';
      pinError = '';
      render();
    }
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
      render();
    } catch (_) {
      pinBuffer = '';
      pinError = 'That PIN did not match. Try again.';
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

document.addEventListener('click', async (e) => {
  bumpActivity();
  if (Store.isLocked()) {
    const pinBtn = e.target.closest('[data-action="pin-key"]');
    if (pinBtn) await handlePinKey(pinBtn.dataset.key);
    return;
  }

  const nav = e.target.closest('.nav-btn');
  if (nav) { currentTab = nav.dataset.tab; optimizeStatus = ''; render(); window.scrollTo(0, 0); return; }
  if (e.target.closest('#reminder-banner')) { currentTab = 'reminders'; render(); return; }

  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  const id = el.dataset.id;

  if (a === 'sheet-backdrop') { if (e.target === el) closeSheet(); return; }
  if (a === 'close-sheet') { closeSheet(); return; }
  if (a === 'lock-now') { Store.lock(); pinBuffer = ''; render(); return; }
  if (a === 'voice-memo') { startVoiceMemo(); return; }

  if (a === 'add-stop') { stopFormSheet(null); return; }
  if (a === 'edit-stop') { const s = findStop(id); if (s) stopFormSheet(s); return; }
  if (a === 'save-stop') {
    const p = {
      code: $('#f-code').value, name: $('#f-name').value, address: $('#f-address').value, notes: $('#f-notes').value,
      tags: $('#f-tags').value.split(/[,;]/).map((t) => t.trim()).filter(Boolean), willCall: $('#f-willcall').checked,
      lat: toNumOrNull($('#f-lat').value), lng: toNumOrNull($('#f-lng').value)
    };
    if (!p.name.trim() && !p.address.trim()) { toast('Enter a name or address.'); return; }
    if (id) {
      Store.update(() => {
        const s = findStop(id);
        if (!s) return;
        const addrChanged = s.address !== sanitizeText(p.address, 240);
        s.code = sanitizeText(p.code, 32);
        s.name = sanitizeText(p.name, 160);
        s.address = sanitizeText(p.address, 240);
        s.notes = sanitizeText(p.notes, 500);
        s.tags = p.tags.map((t) => sanitizeText(t, 60)).filter(Boolean);
        s.willCall = !!p.willCall;
        s.lat = p.lat;
        s.lng = p.lng;
        if (addrChanged && p.lat == null) { s.lat = null; s.lng = null; }
      });
    } else addStops([p], false);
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
  if (a === 'do-import') {
    const text = $('#import-text').value;
    const { stops, warnings } = parseStopList(text);
    if (!stops.length) { const p = $('#import-preview'); p.hidden = false; p.textContent = warnings.join(' ') || 'No stops found.'; return; }
    addStops(stops, $('#import-replace').checked);
    closeSheet(); render(); toast('Imported ' + stops.length + ' stop' + (stops.length > 1 ? 's' : ''));
    return;
  }
  if (a === 'load-sample') {
    closeSheet();
    if (stopsOf().length && !confirm('Add the sample stops to this day?')) return;
    addStops(SAMPLE_STOPS, false);
    currentTab = 'route';
    render(); toast('Sample route loaded (fictional stops)');
    return;
  }
  if (a === 'scan-manifest') { scanSheet(); return; }
  if (a === 'take-manifest-photo') { openManifestCamera(); return; }
  if (a === 'upload-manifest-photo') { $('#manifest-upload-input').click(); return; }
  if (a === 'cancel-camera') { stopCameraTracks(); scanSheet(); return; }
  if (a === 'snap-manifest-photo') { snapManifestPhoto(); return; }
  if (a === 'retry-scan') {
    if (lastManifestFile) runManifestScan(lastManifestFile);
    else scanSheet();
    return;
  }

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
    const counts = countsFromRows();
    const note = sanitizeText($('#c-note').value, 500);
    Store.logStopResult(selectedDate, id, {
      status: 'done',
      counts,
      bottleReturns: bottleReturnsValue,
      bottleReturnsManuallyEdited: bottleReturnsManual,
      logNote: note
    });
    closeSheet(); render(); toast('Logged at ' + fmtTime(findStop(id) && findStop(id).statusAt));
    return;
  }
  if (a === 'save-attempted') {
    const note = sanitizeText(($('#c-note') && $('#c-note').value) || '', 500);
    Store.logStopResult(selectedDate, id, { status: 'attempted', logNote: note });
    closeSheet(); render(); toast('Marked attempted');
    return;
  }
  if (a === 'skip') {
    Store.logStopResult(selectedDate, id, { status: 'skipped' });
    render(); toast('Skipped');
    return;
  }
  if (a === 'undo') {
    Store.undoStopStatus(selectedDate, id);
    render(); toast('Back to pending');
    return;
  }
  if (a === 'move-up') { moveStop(id, -1); return; }
  if (a === 'move-down') { moveStop(id, 1); return; }
  if (a === 'toggle-done') { showDone = !showDone; render(); return; }
  if (a === 'more-route') { moreRouteSheet(); return; }
  if (a === 'optimize') { optimizeRoute(); return; }
  if (a === 'undo-optimize') {
    if (Store.undoOptimize(selectedDate)) { optimizeStatus = 'Previous stop order restored.'; render(); }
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
      for (const c of copies) st.days[target].stops.push(makeStop(c));
    });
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
      if (id) { const t = st.settings.itemTypes.find((x) => x.id === id); if (t) { t.name = name; t.countsPieces = pieces; t.autoReturnBottle = returns; } }
      else st.settings.itemTypes.push({ id: makeUid('it'), name, countsPieces: pieces, autoReturnBottle: returns });
    });
    closeSheet(); render();
    return;
  }
  if (a === 'delete-item') {
    Store.update((st) => { st.settings.itemTypes = st.settings.itemTypes.filter((x) => x.id !== id); });
    closeSheet(); render();
    return;
  }
  if (a === 'edit-depots') { depotsSheet(); return; }
  if (a === 'save-depots') {
    const read = (p) => ({ label: sanitizeText($('#' + p + '-label').value, 80), address: sanitizeText($('#' + p + '-address').value, 240), lat: toNumOrNull($('#' + p + '-lat').value), lng: toNumOrNull($('#' + p + '-lng').value) });
    const ds = read('ds');
    const same = $('#de-same').checked;
    const de = same ? { ...ds, sameAsStart: true } : { ...read('de'), sameAsStart: false };
    Store.update((st) => { st.settings.depotStart = ds; st.settings.depotEnd = de; });
    closeSheet(); render(); toast('Depots saved');
    return;
  }
  if (a === 'save-pay') {
    Store.update((st) => {
      st.settings.pay.hourlyRate = toNumOrNull($('#pay-hourly').value);
      st.settings.pay.pieceRate = toNumOrNull($('#pay-piece').value);
      st.settings.pay.defaultLunchMinutes = parseQtyInput($('#pay-lunch').value);
    });
    toast('Pay settings saved');
    return;
  }
  if (a === 'save-security') {
    Store.update((st) => {
      st.settings.security.autoLockMinutes = Math.max(0, Math.floor(Number($('#auto-lock').value) || 0));
      st.settings.security.privacyBlur = $('#privacy-blur').checked;
    });
    toast('Security settings saved');
    return;
  }
  if (a === 'set-pin') {
    const pin = prompt(Store.hasPin() ? 'Enter a new PIN (at least 4 digits)' : 'Choose a PIN (at least 4 digits)');
    if (!pin) return;
    try {
      await Store.setPin(pin);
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
    const pass = prompt('Choose a passphrase for the encrypted backup (at least 6 characters)');
    if (!pass) return;
    try {
      const json = await Store.exportEncryptedBackup(pass);
      download('route-assistant-backup-' + todayKey() + '.json', json, 'application/json');
    } catch (err) { toast(err.message || 'Could not export backup'); }
    return;
  }
  if (a === 'restore') { $('#restore-file').click(); return; }
  if (a === 'export-json') { download('route-assistant-history-' + todayKey() + '.json', JSON.stringify({ app: 'Route Assistant', exportedAt: new Date().toISOString(), history: state().history, itemTypes: itemTypes() }, null, 2), 'application/json'); return; }
  if (a === 'export-csv') { download('route-assistant-history-' + todayKey() + '.csv', historyCsv(), 'text/csv'); return; }
  if (a === 'export-daily-csv') { download('route-assistant-daily-' + exportDate() + '.csv', buildDailyCsv(dailyDay(), state()), 'text/csv'); return; }
  if (a === 'export-xlsx') { downloadBlob('route-assistant-daily-' + exportDate() + '.xlsx', buildDailyXlsxBlob(dailyDay(), state())); return; }
  if (a === 'wipe-all') {
    if (!confirm("Erase all stops, history, settings, and encryption keys from this device? This can't be undone.")) return;
    await Store.wipeAllData();
    selectedDate = todayKey();
    currentTab = 'route';
    render(); toast('All data wiped');
    return;
  }
});

document.addEventListener('change', (e) => {
  bumpActivity();
  if (Store.isLocked()) return;
  const el = e.target;
  if (el.id === 'route-date' && el.value) { selectedDate = el.value; optimizeStatus = ''; render(); return; }
  if (el.id === 'history-date') { historyDate = el.value; render(); return; }
  if (el.id === 'de-same') { $('#de-fields').hidden = el.checked; return; }
  if (el.id === 'lunch-min') {
    Store.update((st) => {
      if (!st.days[selectedDate]) Store.getDay(selectedDate, true);
      st.days[selectedDate].lunchMinutes = el.value === '' ? null : Math.max(0, Math.floor(Number(el.value) || 0));
    });
    return;
  }
  if (el.id === 'privacy-blur') {
    Store.update((st) => { st.settings.security.privacyBlur = el.checked; });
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
    el.files[0].text().then((t) => { $('#import-text').value = t; });
    return;
  }
  if ((el.id === 'manifest-camera-fallback' || el.id === 'manifest-upload-input') && el.files && el.files[0]) {
    const file = el.files[0];
    el.value = '';
    runManifestScan(file);
    return;
  }
  if (el.id === 'restore-file' && el.files && el.files[0]) {
    el.files[0].text().then(async (t) => {
      try {
        const data = JSON.parse(t);
        if (data && data.kind === 'route-assistant-encrypted-backup') {
          const pass = prompt('Enter the backup passphrase');
          if (!pass) return;
          await Store.importEncryptedBackup(data, pass);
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
  if (Store.isLocked()) return;
  if (e.target.id === 'history-search') {
    historyQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const again = $('#history-search');
    if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) {} }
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

window.addEventListener('online', updateNetStatus);
window.addEventListener('offline', updateNetStatus);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) applyPrivacyBlur(true);
  else if (!Store.isLocked()) applyPrivacyBlur(false);
});
window.addEventListener('pagehide', () => applyPrivacyBlur(true));
window.addEventListener('pageshow', () => { if (!Store.isLocked()) applyPrivacyBlur(false); });

(async function init() {
  const boot = await Store.initEncrypted();
  paintStaticIcons();
  scheduleAutoLock();
  if (boot.locked) {
    renderLockScreen();
  } else {
    render();
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      if (reg && typeof reg.update === 'function') reg.update().catch(() => {});
    }).catch(() => {});
  }
})();
