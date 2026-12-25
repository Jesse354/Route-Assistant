// Account registry for multi-client login, roles, and envelope-encrypted vault keys.
// Never stores plaintext passwords, routes, manifests, or another client's data.

import {
  hashUsername,
  legacyHashUsername,
  normalizeUsername,
  generateSaltB64,
  base64ToBytes,
  deriveExtractableKeyFromSecret,
  encryptJson,
  decryptJson,
  sanitizeText,
  randomHex,
  PBKDF2_ITERATIONS,
  LEGACY_PBKDF2_ITERATIONS,
  generateAesKey,
  wrapAesKey,
  unwrapAesKey
} from './crypto.js';

export const REGISTRY_KEY = 'ra_account_registry_v1';
export const MIN_ACCOUNT_PASSPHRASE_LENGTH = 8;
export const ROLE_ADMIN = 'admin';
export const ROLE_DRIVER = 'driver';
const VERIFY_MARKER = 'route-assistant-account-ok';

export function accountIterations(rec) {
  const n = Number(rec && rec.iter);
  return Number.isFinite(n) && n > 0 ? n : LEGACY_PBKDF2_ITERATIONS;
}

export function makeClientId() {
  return 'c_' + randomHex(16);
}

export function makeProfileId() {
  return 'p_' + randomHex(16);
}

function readRegistry() {
  try {
    if (typeof localStorage === 'undefined') return { v: 2, accounts: {}, clients: {} };
    const raw = localStorage.getItem(REGISTRY_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return { v: 2, accounts: {}, clients: {} };
    if (!parsed.accounts || typeof parsed.accounts !== 'object') parsed.accounts = {};
    if (!parsed.clients || typeof parsed.clients !== 'object') parsed.clients = {};
    return parsed;
  } catch (_) {
    return { v: 2, accounts: {}, clients: {} };
  }
}

function writeRegistry(reg) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(REGISTRY_KEY, JSON.stringify({
      v: 2,
      accounts: reg.accounts || {},
      clients: reg.clients || {}
    }));
  } catch (_) {}
}

export function listAccountCount() {
  return Object.keys(readRegistry().accounts).length;
}

async function migrateLegacyRegistryEntry(hmacHash, legacyHash) {
  const reg = readRegistry();
  const rec = reg.accounts[legacyHash];
  if (!rec) return null;
  if (legacyHash !== hmacHash) {
    if (!reg.accounts[hmacHash]) reg.accounts[hmacHash] = rec;
    delete reg.accounts[legacyHash];
    writeRegistry(reg);
  }
  return { hash: hmacHash, ...reg.accounts[hmacHash] };
}

export async function findAccountByUsername(username) {
  const cleanUser = normalizeUsername(username);
  const hash = await hashUsername(cleanUser);
  const rec = readRegistry().accounts[hash];
  const legacyHash = await legacyHashUsername(cleanUser);
  if (rec) {
    if (legacyHash !== hash && readRegistry().accounts[legacyHash]) {
      const reg = readRegistry();
      delete reg.accounts[legacyHash];
      writeRegistry(reg);
    }
    return { hash, ...rec };
  }
  if (legacyHash === hash) return null;
  return migrateLegacyRegistryEntry(hash, legacyHash);
}

export async function usernameTaken(username) {
  return !!(await findAccountByUsername(username));
}

export function listClientAccounts(clientId) {
  if (!clientId) return [];
  const reg = readRegistry();
  return Object.entries(reg.accounts)
    .filter(([, rec]) => rec && rec.clientId === clientId)
    .map(([hash, rec]) => ({ hash, ...rec }));
}

export function countClientAdmins(clientId) {
  return listClientAccounts(clientId).filter((rec) => rec.role === ROLE_ADMIN).length;
}

export function getClientRecord(clientId) {
  if (!clientId) return null;
  return readRegistry().clients[clientId] || null;
}

function assertPassphrase(secret) {
  if (String(secret || '').length < MIN_ACCOUNT_PASSPHRASE_LENGTH) {
    throw new Error('Passphrase must be at least 8 characters');
  }
}

async function encryptUsername(username, adminKey) {
  return encryptJson({ username: normalizeUsername(username) }, adminKey);
}

export async function decryptAccountUsername(rec, adminKey) {
  if (!rec || !rec.usernameWrap || !adminKey) return '';
  try {
    const plain = await decryptJson(rec.usernameWrap, adminKey);
    return normalizeUsername(plain && plain.username);
  } catch (_) {
    return '';
  }
}

async function writeAccount(hash, rec) {
  const reg = readRegistry();
  reg.accounts[hash] = rec;
  writeRegistry(reg);
}

async function ensureClient(clientId) {
  const reg = readRegistry();
  if (!reg.clients[clientId]) {
    reg.clients[clientId] = { adminWraps: {}, audit: null };
    writeRegistry(reg);
  }
  return readRegistry().clients[clientId];
}

export async function registerAccount({ username, passphrase, profileId, clientId, role, adminKey }) {
  const cleanUser = normalizeUsername(username);
  const secret = String(passphrase || '');
  if (cleanUser.length < 2) throw new Error('Username must be at least 2 characters');
  assertPassphrase(secret);
  if (await usernameTaken(cleanUser)) throw new Error('That username is already registered on this device');

  const id = profileId || makeProfileId();
  const orgId = clientId || makeClientId();
  const userRole = role === ROLE_DRIVER ? ROLE_DRIVER : ROLE_ADMIN;
  const salt = generateSaltB64();
  const passKey = await deriveExtractableKeyFromSecret(secret, base64ToBytes(salt), PBKDF2_ITERATIONS);
  const dek = await generateAesKey(true);
  const clientAdminKey = adminKey || (userRole === ROLE_ADMIN ? await generateAesKey(true) : null);
  if (!clientAdminKey) throw new Error('Client admin key unavailable');

  const verify = await encryptJson({ marker: VERIFY_MARKER, profileId: id }, passKey);
  const dekUser = await wrapAesKey(dek, passKey);
  const dekAdmin = await wrapAesKey(dek, clientAdminKey);
  const usernameWrap = await encryptUsername(cleanUser, clientAdminKey);
  const hash = await hashUsername(cleanUser);

  await ensureClient(orgId);
  const reg = readRegistry();
  reg.accounts[hash] = {
    profileId: id,
    clientId: orgId,
    role: userRole,
    salt,
    iter: PBKDF2_ITERATIONS,
    verify,
    envelope: true,
    dekUser,
    dekAdmin,
    usernameWrap,
    mustChangePassphrase: false
  };
  if (userRole === ROLE_ADMIN) {
    if (!reg.clients[orgId]) reg.clients[orgId] = { adminWraps: {}, audit: null };
    if (!reg.clients[orgId].adminWraps) reg.clients[orgId].adminWraps = {};
    reg.clients[orgId].adminWraps[hash] = await wrapAesKey(clientAdminKey, passKey);
  }
  writeRegistry(reg);
  return {
    profileId: id,
    key: dek,
    hash,
    salt,
    clientId: orgId,
    role: userRole,
    adminKey: userRole === ROLE_ADMIN ? clientAdminKey : null,
    passKey
  };
}

export async function authenticateAccount(username, passphrase) {
  const rec = await findAccountByUsername(username);
  if (!rec) throw new Error('That username or passphrase did not match.');
  const passKey = await deriveExtractableKeyFromSecret(
    String(passphrase || ''),
    base64ToBytes(rec.salt),
    accountIterations(rec)
  );
  try {
    const plain = await decryptJson(rec.verify, passKey);
    if (!plain || plain.marker !== VERIFY_MARKER || plain.profileId !== rec.profileId) {
      throw new Error('mismatch');
    }
  } catch (_) {
    throw new Error('That username or passphrase did not match.');
  }

  let vaultKey = passKey;
  let adminKey = null;
  if (rec.envelope && rec.dekUser) {
    vaultKey = await unwrapAesKey(rec.dekUser, passKey, true);
    if (rec.role === ROLE_ADMIN && rec.clientId) {
      const client = getClientRecord(rec.clientId);
      const wrap = client && client.adminWraps && client.adminWraps[rec.hash];
      if (wrap) adminKey = await unwrapAesKey(wrap, passKey, true);
    }
  }

  return {
    profileId: rec.profileId,
    key: vaultKey,
    passKey,
    adminKey,
    hash: rec.hash,
    salt: rec.salt,
    iter: accountIterations(rec),
    clientId: rec.clientId || '',
    role: rec.role || ROLE_ADMIN,
    envelope: rec.envelope === true,
    mustChangePassphrase: rec.mustChangePassphrase === true,
    legacyVaultKey: rec.envelope === true ? null : passKey
  };
}

export async function upgradeAccountKdf(username, passphrase) {
  const rec = await findAccountByUsername(username);
  if (!rec) throw new Error('That username or passphrase did not match.');
  if (accountIterations(rec) >= PBKDF2_ITERATIONS) {
    return { upgraded: false, profileId: rec.profileId, hash: rec.hash, salt: rec.salt, iter: accountIterations(rec) };
  }
  const auth = await authenticateAccount(username, passphrase);
  const salt = generateSaltB64();
  const passKey = await deriveExtractableKeyFromSecret(String(passphrase || ''), base64ToBytes(salt), PBKDF2_ITERATIONS);
  const verify = await encryptJson({ marker: VERIFY_MARKER, profileId: rec.profileId }, passKey);
  const next = {
    ...rec,
    salt,
    iter: PBKDF2_ITERATIONS,
    verify
  };
  delete next.hash;
  if (rec.envelope && auth.key) {
    next.dekUser = await wrapAesKey(auth.key, passKey);
    if (rec.role === ROLE_ADMIN && auth.adminKey) {
      const reg = readRegistry();
      if (!reg.clients[rec.clientId]) reg.clients[rec.clientId] = { adminWraps: {}, audit: null };
      reg.clients[rec.clientId].adminWraps[rec.hash] = await wrapAesKey(auth.adminKey, passKey);
      writeRegistry(reg);
    }
  }
  await writeAccount(rec.hash, next);
  return {
    upgraded: true,
    profileId: rec.profileId,
    key: auth.key,
    passKey,
    adminKey: auth.adminKey,
    hash: rec.hash,
    salt,
    iter: PBKDF2_ITERATIONS
  };
}

/** Promote a legacy single-key account to envelope encryption without changing vault contents yet. */
export async function migrateAccountToEnvelope({ username, passphrase, vaultKey, clientId, role }) {
  const rec = await findAccountByUsername(username);
  if (!rec) throw new Error('That username or passphrase did not match.');
  if (rec.envelope && rec.dekUser && rec.clientId && rec.role) {
    const auth = await authenticateAccount(username, passphrase);
    return { migrated: false, ...auth };
  }
  const orgId = rec.clientId || clientId || makeClientId();
  const userRole = rec.role || role || ROLE_ADMIN;
  const passKey = await deriveExtractableKeyFromSecret(
    String(passphrase || ''),
    base64ToBytes(rec.salt),
    accountIterations(rec)
  );
  const dek = await generateAesKey(true);
  let adminKey = null;
  await ensureClient(orgId);
  const client = getClientRecord(orgId);
  if (userRole === ROLE_ADMIN) {
    const existingWrap = client && client.adminWraps && Object.values(client.adminWraps)[0];
    if (existingWrap && rec.role === ROLE_ADMIN) {
      try { adminKey = await unwrapAesKey(existingWrap, passKey, true); } catch (_) { adminKey = null; }
    }
    if (!adminKey) adminKey = await generateAesKey(true);
  } else if (client && client.adminWraps) {
    throw new Error('Driver envelope migration requires an admin session');
  }
  if (!adminKey) adminKey = await generateAesKey(true);

  const dekUser = await wrapAesKey(dek, passKey);
  const dekAdmin = await wrapAesKey(dek, adminKey);
  const usernameWrap = await encryptUsername(username, adminKey);
  const next = {
    profileId: rec.profileId,
    clientId: orgId,
    role: userRole,
    salt: rec.salt,
    iter: accountIterations(rec),
    verify: rec.verify,
    envelope: true,
    dekUser,
    dekAdmin,
    usernameWrap,
    mustChangePassphrase: rec.mustChangePassphrase === true
  };
  const reg = readRegistry();
  reg.accounts[rec.hash] = next;
  if (!reg.clients[orgId]) reg.clients[orgId] = { adminWraps: {}, audit: null };
  if (userRole === ROLE_ADMIN) {
    reg.clients[orgId].adminWraps[rec.hash] = await wrapAesKey(adminKey, passKey);
  }
  writeRegistry(reg);
  return {
    migrated: true,
    profileId: rec.profileId,
    key: dek,
    legacyVaultKey: vaultKey || passKey,
    passKey,
    adminKey: userRole === ROLE_ADMIN ? adminKey : null,
    hash: rec.hash,
    clientId: orgId,
    role: userRole,
    envelope: true,
    mustChangePassphrase: next.mustChangePassphrase
  };
}

export async function addClientUser({ adminUsername, adminPassphrase, username, passphrase, role }) {
  const admin = await authenticateAccount(adminUsername, adminPassphrase);
  if (admin.role !== ROLE_ADMIN || !admin.clientId || !admin.adminKey) {
    throw new Error('Only a client admin can add users');
  }
  const userRole = role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_DRIVER;
  const created = await registerAccount({
    username,
    passphrase,
    clientId: admin.clientId,
    role: userRole,
    adminKey: admin.adminKey
  });
  return created;
}

export async function changeAccountRole({ actorUsername, actorPassphrase, targetUsername, role }) {
  const actor = await authenticateAccount(actorUsername, actorPassphrase);
  const target = await findAccountByUsername(targetUsername);
  if (!target || actor.role !== ROLE_ADMIN || actor.clientId !== target.clientId) {
    throw new Error('That admin action is not allowed');
  }
  const nextRole = role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_DRIVER;
  if (target.role === ROLE_ADMIN && nextRole !== ROLE_ADMIN && countClientAdmins(target.clientId) <= 1) {
    throw new Error('Each client must keep at least one admin');
  }
  const reg = readRegistry();
  const rec = { ...reg.accounts[target.hash], role: nextRole };
  if (nextRole === ROLE_ADMIN) {
    const targetAuth = null;
    rec.role = ROLE_ADMIN;
    if (!reg.clients[target.clientId]) reg.clients[target.clientId] = { adminWraps: {}, audit: null };
    // Admin key wrap for a newly promoted admin is created on their next passphrase sign-in
    // if they present the passphrase; until then they remain unable to unwrap the admin key.
    void targetAuth;
  } else if (reg.clients[target.clientId] && reg.clients[target.clientId].adminWraps) {
    delete reg.clients[target.clientId].adminWraps[target.hash];
  }
  reg.accounts[target.hash] = rec;
  writeRegistry(reg);
  return { hash: target.hash, role: nextRole, clientId: target.clientId };
}

export async function wrapAdminKeyForUser(username, passphrase) {
  const auth = await authenticateAccount(username, passphrase);
  if (auth.role !== ROLE_ADMIN || !auth.clientId) return false;
  let adminKey = auth.adminKey;
  if (!adminKey) {
    const client = getClientRecord(auth.clientId);
    const other = client && client.adminWraps && Object.values(client.adminWraps)[0];
    if (!other) return false;
    // Cannot unwrap another admin's wrap with this user's key.
    return false;
  }
  const reg = readRegistry();
  if (!reg.clients[auth.clientId]) reg.clients[auth.clientId] = { adminWraps: {}, audit: null };
  reg.clients[auth.clientId].adminWraps[auth.hash] = await wrapAesKey(adminKey, auth.passKey);
  writeRegistry(reg);
  return true;
}

export async function promoteUserToAdmin({ actorUsername, actorPassphrase, targetUsername, targetPassphrase }) {
  const actor = await authenticateAccount(actorUsername, actorPassphrase);
  const target = await findAccountByUsername(targetUsername);
  if (!target || actor.role !== ROLE_ADMIN || actor.clientId !== target.clientId || !actor.adminKey) {
    throw new Error('That admin action is not allowed');
  }
  const targetAuth = await authenticateAccount(targetUsername, targetPassphrase);
  const reg = readRegistry();
  reg.accounts[target.hash] = { ...reg.accounts[target.hash], role: ROLE_ADMIN };
  if (!reg.clients[target.clientId]) reg.clients[target.clientId] = { adminWraps: {}, audit: null };
  reg.clients[target.clientId].adminWraps[target.hash] = await wrapAesKey(actor.adminKey, targetAuth.passKey);
  writeRegistry(reg);
  return true;
}

export async function removeClientUser({ actorUsername, actorPassphrase, targetUsername, wipeEntireClient = false }) {
  const actor = await authenticateAccount(actorUsername, actorPassphrase);
  const target = await findAccountByUsername(targetUsername);
  if (!target || actor.role !== ROLE_ADMIN || actor.clientId !== target.clientId) {
    throw new Error('That admin action is not allowed');
  }
  if (!wipeEntireClient && target.role === ROLE_ADMIN && countClientAdmins(target.clientId) <= 1) {
    throw new Error('Each client must keep at least one admin');
  }
  const reg = readRegistry();
  delete reg.accounts[target.hash];
  if (reg.clients[target.clientId] && reg.clients[target.clientId].adminWraps) {
    delete reg.clients[target.clientId].adminWraps[target.hash];
  }
  if (wipeEntireClient) {
    for (const [hash, rec] of Object.entries(reg.accounts)) {
      if (rec && rec.clientId === target.clientId) delete reg.accounts[hash];
    }
    delete reg.clients[target.clientId];
  }
  writeRegistry(reg);
  return { profileId: target.profileId, clientId: target.clientId };
}

export async function resetUserPassphrase({ adminUsername, adminPassphrase, targetUsername, temporaryPassphrase }) {
  assertPassphrase(temporaryPassphrase);
  const admin = await authenticateAccount(adminUsername, adminPassphrase);
  const target = await findAccountByUsername(targetUsername);
  if (!target || admin.role !== ROLE_ADMIN || admin.clientId !== target.clientId || !admin.adminKey) {
    throw new Error('That admin unlock did not match');
  }
  if (!target.dekAdmin) throw new Error('That admin unlock did not match');
  const dek = await unwrapAesKey(target.dekAdmin, admin.adminKey, true);
  const salt = generateSaltB64();
  const passKey = await deriveExtractableKeyFromSecret(String(temporaryPassphrase), base64ToBytes(salt), PBKDF2_ITERATIONS);
  const verify = await encryptJson({ marker: VERIFY_MARKER, profileId: target.profileId }, passKey);
  const dekUser = await wrapAesKey(dek, passKey);
  const reg = readRegistry();
  reg.accounts[target.hash] = {
    ...reg.accounts[target.hash],
    salt,
    iter: PBKDF2_ITERATIONS,
    verify,
    dekUser,
    envelope: true,
    mustChangePassphrase: true
  };
  if (target.role === ROLE_ADMIN) {
    if (!reg.clients[target.clientId]) reg.clients[target.clientId] = { adminWraps: {}, audit: null };
    reg.clients[target.clientId].adminWraps[target.hash] = await wrapAesKey(admin.adminKey, passKey);
  }
  writeRegistry(reg);
  return { profileId: target.profileId, hash: target.hash, clientId: target.clientId };
}

export async function changeOwnPassphrase({ username, currentPassphrase, nextPassphrase }) {
  assertPassphrase(nextPassphrase);
  const auth = await authenticateAccount(username, currentPassphrase);
  const rec = await findAccountByUsername(username);
  const salt = generateSaltB64();
  const passKey = await deriveExtractableKeyFromSecret(String(nextPassphrase), base64ToBytes(salt), PBKDF2_ITERATIONS);
  const verify = await encryptJson({ marker: VERIFY_MARKER, profileId: rec.profileId }, passKey);
  const dekUser = await wrapAesKey(auth.key, passKey);
  const reg = readRegistry();
  reg.accounts[rec.hash] = {
    ...reg.accounts[rec.hash],
    salt,
    iter: PBKDF2_ITERATIONS,
    verify,
    dekUser,
    envelope: true,
    mustChangePassphrase: false
  };
  if (rec.role === ROLE_ADMIN && auth.adminKey) {
    if (!reg.clients[rec.clientId]) reg.clients[rec.clientId] = { adminWraps: {}, audit: null };
    reg.clients[rec.clientId].adminWraps[rec.hash] = await wrapAesKey(auth.adminKey, passKey);
  }
  writeRegistry(reg);
  return { key: auth.key, adminKey: auth.adminKey, hash: rec.hash };
}

export async function readClientAuditLog(clientId, adminKey) {
  const client = getClientRecord(clientId);
  if (!client || !client.audit || !adminKey) return [];
  try {
    const plain = await decryptJson(client.audit, adminKey);
    return Array.isArray(plain && plain.events) ? plain.events : [];
  } catch (_) {
    return [];
  }
}

export async function appendClientAuditEvent(clientId, adminKey, event) {
  if (!clientId || !adminKey) return;
  const events = await readClientAuditLog(clientId, adminKey);
  events.unshift({
    at: new Date().toISOString(),
    type: sanitizeText(event && event.type, 40),
    actor: sanitizeText(event && event.actor, 80),
    target: sanitizeText(event && event.target, 80)
  });
  const reg = readRegistry();
  if (!reg.clients[clientId]) reg.clients[clientId] = { adminWraps: {}, audit: null };
  reg.clients[clientId].audit = await encryptJson({ events: events.slice(0, 200) }, adminKey);
  writeRegistry(reg);
}

export function removeAccountFromRegistry(usernameHash) {
  const reg = readRegistry();
  if (usernameHash && reg.accounts[usernameHash]) {
    const clientId = reg.accounts[usernameHash].clientId;
    delete reg.accounts[usernameHash];
    if (clientId && reg.clients[clientId] && reg.clients[clientId].adminWraps) {
      delete reg.clients[clientId].adminWraps[usernameHash];
    }
    writeRegistry(reg);
  }
}

export function registryHasAccounts() {
  return listAccountCount() > 0;
}

export function sanitizeClientName(name) {
  return sanitizeText(name || '', 80);
}

export function readRegistrySnapshot() {
  return readRegistry();
}
