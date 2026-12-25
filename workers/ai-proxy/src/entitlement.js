// Pinned public-key verification for Live Voice entitlement tokens.
// ai-proxy holds only ENTITLEMENT_PUBLIC_KEY — never a billing signing key.

export const LIVE_VOICE_TIER_IDS = [
  'tier3_light',
  'tier3_standard',
  'tier4_full_b2b',
  'tier4_full_appstore'
];

const encoder = new TextEncoder();

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function b64urlToBytes(value) {
  const raw = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = raw.length % 4 === 0 ? '' : '='.repeat(4 - (raw.length % 4));
  const bin = atob(raw + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin);
}

function pemToSpki(pem) {
  const body = String(pem || '')
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');
  if (!body) throw fail('ENTITLEMENT_KEY', 'Pinned entitlement public key is missing.');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parsePublicKeyMaterial(raw) {
  const text = String(raw || '').trim();
  if (!text) throw fail('ENTITLEMENT_KEY', 'Pinned entitlement public key is missing.');
  if (text.startsWith('{')) {
    const jwk = JSON.parse(text);
    if (!jwk || typeof jwk !== 'object' || jwk.d) {
      throw fail('ENTITLEMENT_KEY', 'Pinned entitlement key must be a public verification key.');
    }
    return { kind: 'jwk', jwk };
  }
  if (text.includes('BEGIN PUBLIC KEY')) {
    return { kind: 'spki', spki: pemToSpki(text) };
  }
  try {
    const bytes = b64urlToBytes(text.replace(/\s+/g, ''));
    if (bytes.length === 32) return { kind: 'raw-ed25519', raw: bytes };
    return { kind: 'spki', spki: bytes };
  } catch (_) {
    throw fail('ENTITLEMENT_KEY', 'Pinned entitlement public key could not be read.');
  }
}

async function importVerifyKey(material, alg) {
  if (alg === 'EdDSA') {
    if (material.kind === 'jwk') {
      if (material.jwk.kty !== 'OKP' || material.jwk.crv !== 'Ed25519' || !material.jwk.x) {
        throw fail('ENTITLEMENT_KEY', 'Pinned key is not an Ed25519 public key.');
      }
      return crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: material.jwk.x }, { name: 'Ed25519' }, false, ['verify']);
    }
    if (material.kind === 'raw-ed25519') {
      return crypto.subtle.importKey('raw', material.raw, { name: 'Ed25519' }, false, ['verify']);
    }
    return crypto.subtle.importKey('spki', material.spki, { name: 'Ed25519' }, false, ['verify']);
  }
  if (alg === 'ES256') {
    if (material.kind === 'jwk') {
      if (material.jwk.kty !== 'EC' || material.jwk.crv !== 'P-256' || !material.jwk.x || !material.jwk.y) {
        throw fail('ENTITLEMENT_KEY', 'Pinned key is not an ES256 public key.');
      }
      return crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: material.jwk.x, y: material.jwk.y },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
    }
    if (material.kind === 'raw-ed25519') {
      throw fail('ENTITLEMENT_KEY', 'Pinned key is not an ES256 public key.');
    }
    return crypto.subtle.importKey('spki', material.spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  }
  throw fail('ENTITLEMENT_ALG', 'Entitlement token algorithm is not allowed.');
}

function decodeJsonPart(part) {
  const bytes = b64urlToBytes(part);
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function isLiveVoiceTierId(tierId) {
  return LIVE_VOICE_TIER_IDS.includes(String(tierId || ''));
}

export async function verifyEntitlementToken(token, publicKeyMaterial, nowMs = Date.now()) {
  if (!publicKeyMaterial) throw fail('ENTITLEMENT_KEY', 'Pinned entitlement public key is missing.');
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');
  }

  let header;
  let payload;
  try {
    header = decodeJsonPart(parts[0]);
    payload = decodeJsonPart(parts[1]);
  } catch (_) {
    throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');
  }

  const alg = header && header.alg;
  if (alg !== 'EdDSA' && alg !== 'ES256') {
    throw fail('ENTITLEMENT_ALG', 'Entitlement token algorithm is not allowed.');
  }
  if (header.jku || header.x5u || header.jwk || header.x5c) {
    throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');
  }

  const material = parsePublicKeyMaterial(publicKeyMaterial);
  const key = await importVerifyKey(material, alg);
  const data = encoder.encode(parts[0] + '.' + parts[1]);
  let signature;
  try {
    signature = b64urlToBytes(parts[2]);
  } catch (_) {
    throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');
  }
  const ok = alg === 'EdDSA'
    ? await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, data)
    : await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, data);
  if (!ok) throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');

  const clientId = String(payload.clientId || '').trim();
  const accountId = String(payload.accountId || payload.sub || '').trim();
  const tierId = String(payload.tierId || '').trim();
  const exp = Number(payload.exp);
  if (!clientId || !accountId || !tierId || !Number.isFinite(exp)) {
    throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');
  }
  if (payload.nbf != null && payload.nbf !== '') {
    const nbf = Number(payload.nbf);
    if (!Number.isFinite(nbf)) throw fail('ENTITLEMENT_INVALID', 'Live Voice entitlement token is missing or invalid.');
    if (nbf * 1000 > nowMs) throw fail('ENTITLEMENT_NBF', 'Live Voice entitlement token is not valid yet.');
  }
  if (exp * 1000 <= nowMs) throw fail('ENTITLEMENT_EXPIRED', 'Live Voice entitlement token has expired.');
  if (!isLiveVoiceTierId(tierId)) throw fail('ENTITLEMENT_TIER', 'This plan does not include Live Voice.');

  return { clientId, accountId, tierId, exp };
}

export function exportSpkiB64(spkiBuffer) {
  return bytesToB64(spkiBuffer);
}
