// Persisted exponential lockout for failed passphrase and PIN attempts.
// Survives reloads so a refresh cannot trivially reset the backoff window.

export const LOCKOUT_KEY = 'ra_auth_lockout_v1';
const BACKOFF_STEPS_MS = [5000, 15000, 30000, 60000, 120000];
const BACKOFF_CAP_MS = 15 * 60 * 1000;

export function lockoutBackoffMs(failCount) {
  const fails = Math.max(0, Math.floor(Number(failCount) || 0));
  if (fails < 3) return 0;
  const idx = fails - 3;
  if (idx < BACKOFF_STEPS_MS.length) return BACKOFF_STEPS_MS[idx];
  let ms = BACKOFF_STEPS_MS[BACKOFF_STEPS_MS.length - 1];
  for (let i = BACKOFF_STEPS_MS.length; i <= idx; i++) {
    ms = Math.min(ms * 2, BACKOFF_CAP_MS);
  }
  return ms;
}

function emptyState() {
  return { v: 1, device: { fails: 0, until: 0 }, accounts: {}, pins: {}, admins: {}, adminDevice: { fails: 0, until: 0 } };
}

function readLockout() {
  try {
    if (typeof localStorage === 'undefined') return emptyState();
    const raw = localStorage.getItem(LOCKOUT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return emptyState();
    if (!parsed.device || typeof parsed.device !== 'object') parsed.device = { fails: 0, until: 0 };
    if (!parsed.accounts || typeof parsed.accounts !== 'object') parsed.accounts = {};
    if (!parsed.pins || typeof parsed.pins !== 'object') parsed.pins = {};
    if (!parsed.admins || typeof parsed.admins !== 'object') parsed.admins = {};
    if (!parsed.adminDevice || typeof parsed.adminDevice !== 'object') parsed.adminDevice = { fails: 0, until: 0 };
    return parsed;
  } catch (_) {
    return emptyState();
  }
}

function writeLockout(state) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LOCKOUT_KEY, JSON.stringify(state));
  } catch (_) {}
}

function remainingMs(entry, now = Date.now()) {
  if (!entry || !entry.until) return 0;
  return Math.max(0, Number(entry.until) - now);
}

function bump(entry, now = Date.now()) {
  const next = { fails: Math.max(0, Math.floor(Number(entry && entry.fails) || 0)) + 1, until: 0 };
  const wait = lockoutBackoffMs(next.fails);
  next.until = wait ? now + wait : 0;
  return next;
}

export function lockoutMessage(remaining) {
  const sec = Math.max(1, Math.ceil(Number(remaining) / 1000));
  return 'Too many attempts. Try again in ' + sec + 's.';
}

export function authLockoutRemainingMs(accountKey, now = Date.now()) {
  const state = readLockout();
  const account = accountKey ? state.accounts[accountKey] : null;
  return Math.max(remainingMs(state.device, now), remainingMs(account, now));
}

export function pinLockoutRemainingMs(profileId, now = Date.now()) {
  const state = readLockout();
  const pin = profileId ? state.pins[profileId] : null;
  return Math.max(remainingMs(state.device, now), remainingMs(pin, now));
}

export function assertAuthNotLockedOut(accountKey) {
  const remaining = authLockoutRemainingMs(accountKey);
  if (remaining > 0) throw new Error(lockoutMessage(remaining));
}

export function assertPinNotLockedOut(profileId) {
  const remaining = pinLockoutRemainingMs(profileId);
  if (remaining > 0) throw new Error(lockoutMessage(remaining));
}

export function recordAuthFailure(accountKey) {
  const state = readLockout();
  const now = Date.now();
  state.device = bump(state.device, now);
  if (accountKey) state.accounts[accountKey] = bump(state.accounts[accountKey], now);
  writeLockout(state);
  return authLockoutRemainingMs(accountKey, now);
}

export function recordPinFailure(profileId) {
  const state = readLockout();
  const now = Date.now();
  state.device = bump(state.device, now);
  if (profileId) state.pins[profileId] = bump(state.pins[profileId], now);
  writeLockout(state);
  return pinLockoutRemainingMs(profileId, now);
}

export function clearAuthLockout(accountKey) {
  const state = readLockout();
  state.device = { fails: 0, until: 0 };
  if (accountKey && state.accounts[accountKey]) delete state.accounts[accountKey];
  writeLockout(state);
}

export function clearPinLockout(profileId) {
  const state = readLockout();
  state.device = { fails: 0, until: 0 };
  if (profileId && state.pins[profileId]) delete state.pins[profileId];
  writeLockout(state);
}

export function adminLockoutRemainingMs(adminKey, now = Date.now()) {
  const state = readLockout();
  const admin = adminKey ? state.admins[adminKey] : null;
  return Math.max(remainingMs(admin, now), remainingMs(state.adminDevice, now));
}

export function assertAdminNotLockedOut(adminKey) {
  const remaining = adminLockoutRemainingMs(adminKey);
  if (remaining > 0) throw new Error(lockoutMessage(remaining));
}

export function recordAdminFailure(adminKey) {
  const state = readLockout();
  const now = Date.now();
  state.adminDevice = bump(state.adminDevice, now);
  if (adminKey) state.admins[adminKey] = bump(state.admins[adminKey], now);
  writeLockout(state);
  return adminLockoutRemainingMs(adminKey, now);
}

export function clearAdminLockout(adminKey) {
  const state = readLockout();
  state.adminDevice = { fails: 0, until: 0 };
  if (adminKey && state.admins[adminKey]) delete state.admins[adminKey];
  writeLockout(state);
}

export function clearAccountLockout(accountKey, profileId) {
  const state = readLockout();
  state.device = { fails: 0, until: 0 };
  if (accountKey && state.accounts[accountKey]) delete state.accounts[accountKey];
  if (profileId && state.pins[profileId]) delete state.pins[profileId];
  writeLockout(state);
}
