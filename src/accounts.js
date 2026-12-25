// Minimal account registry for multi-client login.
// Stores hashed username lookup + per-account PBKDF2 salt + encrypted verification token.
// Never stores plaintext passwords, routes, manifests, or another client's data.

import {
  hashUsername,
  normalizeUsername,
  generateSaltB64,
  base64ToBytes,
  deriveExtractableKeyFromSecret,
  encryptJson,
  decryptJson,
  sanitizeText
} from './crypto.js';

export const REGISTRY_KEY = 'ra_account_registry_v1';
const VERIFY_MARKER = 'route-assistant-account-ok';
const PBKDF2_ITERATIONS = 250000;

function readRegistry() {
  try {
    if (typeof localStorage === 'undefined') return { v: 1, accounts: {} };
    const raw = localStorage.getItem(REGISTRY_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return { v: 1, accounts: {} };
    if (!parsed.accounts || typeof parsed.accounts !== 'object') parsed.accounts = {};
    return parsed;
  } catch (_) {
    return { v: 1, accounts: {} };
  }
}

function writeRegistry(reg) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(REGISTRY_KEY, JSON.stringify({ v: 1, accounts: reg.accounts || {} }));
  } catch (_) {}
}

export function listAccountCount() {
  return Object.keys(readRegistry().accounts).length;
}

export async function findAccountByUsername(username) {
  const hash = await hashUsername(username);
  const rec = readRegistry().accounts[hash];
  return rec ? { hash, ...rec } : null;
}

export async function usernameTaken(username) {
  return !!(await findAccountByUsername(username));
}

export function makeProfileId() {
  const rand = Math.random().toString(36).slice(2, 10);
  return 'p_' + Date.now().toString(36) + '_' + rand;
}

export async function registerAccount({ username, passphrase, profileId }) {
  const cleanUser = normalizeUsername(username);
  const secret = String(passphrase || '');
  if (cleanUser.length < 2) throw new Error('Username must be at least 2 characters');
  if (secret.length < 4) throw new Error('Passphrase / PIN must be at least 4 characters');
  if (await usernameTaken(cleanUser)) throw new Error('That username is already registered on this device');
  const id = profileId || makeProfileId();
  const salt = generateSaltB64();
  const key = await deriveExtractableKeyFromSecret(secret, base64ToBytes(salt), PBKDF2_ITERATIONS);
  const verify = await encryptJson({ marker: VERIFY_MARKER, profileId: id }, key);
  const hash = await hashUsername(cleanUser);
  const reg = readRegistry();
  reg.accounts[hash] = {
    profileId: id,
    salt,
    iter: PBKDF2_ITERATIONS,
    verify
  };
  writeRegistry(reg);
  return { profileId: id, key, hash, salt };
}

export async function authenticateAccount(username, passphrase) {
  const rec = await findAccountByUsername(username);
  if (!rec) throw new Error('That username or passphrase / PIN did not match.');
  const key = await deriveExtractableKeyFromSecret(
    String(passphrase || ''),
    base64ToBytes(rec.salt),
    rec.iter || PBKDF2_ITERATIONS
  );
  try {
    const plain = await decryptJson(rec.verify, key);
    if (!plain || plain.marker !== VERIFY_MARKER || plain.profileId !== rec.profileId) {
      throw new Error('mismatch');
    }
  } catch (_) {
    throw new Error('That username or passphrase / PIN did not match.');
  }
  return { profileId: rec.profileId, key, hash: rec.hash, salt: rec.salt };
}

export function removeAccountFromRegistry(usernameHash) {
  const reg = readRegistry();
  if (usernameHash && reg.accounts[usernameHash]) {
    delete reg.accounts[usernameHash];
    writeRegistry(reg);
  }
}

export function registryHasAccounts() {
  return listAccountCount() > 0;
}

export function sanitizeClientName(name) {
  return sanitizeText(name || '', 80);
}
