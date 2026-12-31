// Zero-retention Route Assistant AI proxy.
// Never log request payloads, transcripts, photos, or API keys.

import { verifyEntitlementToken } from './entitlement.js';
import {
  GeocodeRateDO,
  resetMemoryGeocodeRate,
  takeMemoryGeocodeRateSlot
} from './geocodeRate.js';
import {
  CONNECT_TTL_SEC,
  LEASE_CHUNK_SEC,
  VoiceQuotaDO,
  quotaForTier,
  quotaPeriodKey
} from './voiceQuota.js';
import {
  RoutePushMailbox,
  ROUTE_PUSH_MAX_BODY_BYTES,
  ROUTE_PUSH_REGISTER_MAX_BODY_BYTES,
  getMemoryRoutePushNamespace,
  resetMemoryRoutePush
} from './routePushMailbox.js';
import {
  PushRateDO,
  resetMemoryPushRate,
  takeMemoryPushRateSlot
} from './pushRate.js';

export {
  VoiceQuotaDO,
  GeocodeRateDO,
  RoutePushMailbox,
  PushRateDO,
  resetMemoryGeocodeRate,
  resetMemoryRoutePush,
  resetMemoryPushRate
};

const ALLOWED_GITHUB_ORIGIN = 'https://jesse354.github.io';
const XAI_CHAT_URL = 'https://api.x.ai/v1/chat/completions';
const XAI_CLIENT_SECRETS_URL = 'https://api.x.ai/v1/realtime/client_secrets';
const DEFAULT_MODEL = 'grok-4.3';
const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_VISION_TIMEOUT_MS = 80000;
const CENSUS_TIMEOUT_MS = 8000;
const CENSUS_HOST = 'geocoding.geo.census.gov';
const CENSUS_ADDRESS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/address';
const CENSUS_ALLOWED_ORIGINS = new Set([
  'https://jesse354.github.io',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost'
]);
const CENSUS_BAD_REQUEST = 'Request body must be JSON with street, city, state, and zip only.';
const CENSUS_MAX_BODY_CHARS = 1024;
const CENSUS_FORBIDDEN = 'Origin is not allowed.';
const CENSUS_RATE_LIMITED = 'Too many geocode requests. Try again shortly.';
const CENSUS_UNAVAILABLE = 'Geocoding is unavailable right now.';
const CENSUS_TIMED_OUT = 'Geocoding timed out.';
const PUSH_NOT_FOUND = 'Not found.';
const PUSH_BAD_REQUEST = 'Bad request.';
const PUSH_RATE_LIMITED = 'Too many requests.';
const PUSH_ALLOWED_ORIGINS = CENSUS_ALLOWED_ORIGINS;
const PUSH_MAILBOX_RE = /^\/push\/([A-Za-z0-9_-]{22})$/;
const PUSH_SLOT_RE = /^\/push\/([A-Za-z0-9_-]{22})\/([A-Za-z0-9_-]{22})$/;
const MAX_CENSUS_STREET = 120;
const MAX_CENSUS_CITY = 60;
const MAX_TRANSCRIPT_CHARS = 2000;
const MAX_IMAGE_DATA_URL_CHARS = 2_400_000;
const VISION_MAX_TOKENS = 4000;

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

function xaiApiKey(env) {
  if (!env) return '';
  return String(env.XAI_API_KEY || '').trim();
}

function upstreamFailure(message, err) {
  const body = { error: message, code: 'UPSTREAM' };
  if (err && Number.isInteger(err.status)) body.upstreamStatus = err.status;
  return jsonResponse(body, 502);
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === ALLOWED_GITHUB_ORIGIN) return true;
  try {
    const url = new URL(origin);
    if (url.protocol === 'capacitor:' && url.hostname === 'localhost') return true;
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      return url.protocol === 'http:' || url.protocol === 'https:';
    }
    return false;
  } catch (_) {
    return false;
  }
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Live-Voice-Entitlement',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
  if (isAllowedOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function isCensusAllowedOrigin(origin) {
  return CENSUS_ALLOWED_ORIGINS.has(String(origin || ''));
}

function isPushAllowedOrigin(origin) {
  if (!origin) return true;
  return PUSH_ALLOWED_ORIGINS.has(String(origin || ''));
}

function pushCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
  if (origin && PUSH_ALLOWED_ORIGINS.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function withPushCors(response, request) {
  const headers = new Headers(response.headers);
  const cors = pushCorsHeaders(request);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function pushClientId(request) {
  return String(request.headers.get('CF-Connecting-IP') || 'unknown').trim() || 'unknown';
}

function pushMailboxStub(env, mailboxId) {
  if (env && env.ROUTE_PUSH && typeof env.ROUTE_PUSH.idFromName === 'function') {
    return env.ROUTE_PUSH.get(env.ROUTE_PUSH.idFromName(String(mailboxId)));
  }
  return getMemoryRoutePushNamespace().get(String(mailboxId));
}

function pushRateStub(env, clientId) {
  if (env && env.PUSH_RATE && typeof env.PUSH_RATE.idFromName === 'function') {
    return env.PUSH_RATE.get(env.PUSH_RATE.idFromName(String(clientId)));
  }
  return null;
}

async function allowPushRequest(request, env, mailboxId) {
  const ip = pushClientId(request);
  const ipStub = pushRateStub(env, 'ip:' + ip);
  if (ipStub) {
    const reserved = await ipStub.fetch('https://push-rate/hit', { method: 'POST' });
    if (reserved.status === 429) return false;
  } else if (!takeMemoryPushRateSlot('ip:' + ip)) {
    return false;
  }
  if (mailboxId) {
    const boxStub = pushRateStub(env, 'mb:' + mailboxId);
    if (boxStub) {
      const reserved = await boxStub.fetch('https://push-rate/hit', { method: 'POST' });
      if (reserved.status === 429) return false;
    } else if (!takeMemoryPushRateSlot('mb:' + mailboxId)) {
      return false;
    }
  }
  return true;
}

async function readPushBody(request, maxBytes = ROUTE_PUSH_MAX_BODY_BYTES) {
  const declaredLength = request.headers.get('Content-Length');
  if (declaredLength != null && declaredLength !== '') {
    const length = Number(declaredLength);
    if (!Number.isFinite(length) || length < 0 || length > maxBytes) {
      return { ok: false };
    }
  }
  if (!request.body || typeof request.body.getReader !== 'function') {
    let raw = '';
    try {
      raw = await request.text();
    } catch (_) {
      return { ok: false };
    }
    if (raw.length > maxBytes) return { ok: false };
    return { ok: true, raw };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value || []);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (_) {}
        return { ok: false };
      }
      chunks.push(chunk);
    }
  } catch (_) {
    return { ok: false };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, raw: new TextDecoder().decode(merged) };
}

async function handleRoutePush(request, env, path) {
  const origin = request.headers.get('Origin') || '';
  if (origin && !isPushAllowedOrigin(origin)) {
    return jsonResponse({ error: PUSH_NOT_FOUND }, 404);
  }

  if (path === '/push/register') {
    if (request.method !== 'POST') return jsonResponse({ error: PUSH_BAD_REQUEST }, 405);
    const allowedIp = await allowPushRequest(request, env, '');
    if (!allowedIp) return jsonResponse({ error: PUSH_RATE_LIMITED }, 429);
    const read = await readPushBody(request, ROUTE_PUSH_REGISTER_MAX_BODY_BYTES);
    if (!read.ok) return jsonResponse({ error: PUSH_BAD_REQUEST }, 400);
    let body;
    try {
      body = JSON.parse(read.raw);
    } catch (_) {
      return jsonResponse({ error: PUSH_BAD_REQUEST }, 400);
    }
    const mailboxId = body && typeof body.mailboxId === 'string' ? body.mailboxId : '';
    if (!/^[A-Za-z0-9_-]{22}$/.test(mailboxId)) return jsonResponse({ error: PUSH_BAD_REQUEST }, 400);
    const allowed = await allowPushRequest(request, env, mailboxId);
    if (!allowed) return jsonResponse({ error: PUSH_RATE_LIMITED }, 429);
    const stub = pushMailboxStub(env, mailboxId);
    const headers = { 'Content-Type': 'application/json' };
    const auth = request.headers.get('Authorization');
    if (auth) headers.Authorization = auth;
    const forwarded = await stub.fetch('https://route-push/register', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mailboxId,
        readHash: body.readHash,
        writeHash: body.writeHash
      })
    });
    return forwarded;
  }

  const slotMatch = path.match(PUSH_SLOT_RE);
  const boxMatch = path.match(PUSH_MAILBOX_RE);
  const mailboxId = (slotMatch && slotMatch[1]) || (boxMatch && boxMatch[1]) || '';
  if (!mailboxId) return jsonResponse({ error: PUSH_NOT_FOUND }, 404);

  const allowed = await allowPushRequest(request, env, mailboxId);
  if (!allowed) return jsonResponse({ error: PUSH_RATE_LIMITED }, 429);

  const stub = pushMailboxStub(env, mailboxId);
  const headers = {};
  const auth = request.headers.get('Authorization');
  if (auth) headers.Authorization = auth;

  if (slotMatch) {
    const dateTag = slotMatch[2];
    if (request.method === 'PUT') {
      const read = await readPushBody(request);
      if (!read.ok) return jsonResponse({ error: PUSH_BAD_REQUEST }, 400);
      headers['Content-Type'] = 'application/json';
      return stub.fetch('https://route-push/slot/' + dateTag, {
        method: 'PUT',
        headers,
        body: read.raw
      });
    }
    if (request.method === 'DELETE') {
      return stub.fetch('https://route-push/slot/' + dateTag, { method: 'DELETE', headers });
    }
    return jsonResponse({ error: PUSH_BAD_REQUEST }, 405);
  }

  if (request.method === 'GET') {
    return stub.fetch('https://route-push/mailbox', { method: 'GET', headers });
  }
  if (request.method === 'DELETE') {
    return stub.fetch('https://route-push/mailbox', { method: 'DELETE', headers });
  }
  return jsonResponse({ error: PUSH_BAD_REQUEST }, 405);
}

function censusCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
  if (isCensusAllowedOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function withCensusCors(response, request) {
  const headers = new Headers(response.headers);
  const cors = censusCorsHeaders(request);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function censusTimeoutMs(env) {
  const n = Number(env && env.CENSUS_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : CENSUS_TIMEOUT_MS;
}

function censusClientId(request) {
  return String(request.headers.get('CF-Connecting-IP') || 'unknown').trim() || 'unknown';
}

function censusRateStub(env, clientId) {
  if (!env || !env.GEOCODE_RATE || typeof env.GEOCODE_RATE.idFromName !== 'function') return null;
  const id = env.GEOCODE_RATE.idFromName(String(clientId));
  return env.GEOCODE_RATE.get(id);
}

function censusUpstreamFailure(status) {
  const body = { error: CENSUS_UNAVAILABLE, code: 'UPSTREAM' };
  if (Number.isInteger(status)) body.upstreamStatus = status;
  return jsonResponse(body, 502);
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateCensusBody(body) {
  if (!isPlainObject(body)) return { ok: false };
  const keys = Object.keys(body);
  if (keys.some((key) => key !== 'street' && key !== 'city' && key !== 'state' && key !== 'zip')) {
    return { ok: false };
  }
  if (typeof body.street !== 'string') return { ok: false };
  const street = body.street.trim();
  if (!street || street.length > MAX_CENSUS_STREET) return { ok: false };
  let city = '';
  if (body.city != null) {
    if (typeof body.city !== 'string' || body.city.length > MAX_CENSUS_CITY) return { ok: false };
    city = body.city.trim();
    if (city.length > MAX_CENSUS_CITY) return { ok: false };
  }
  let state = '';
  if (body.state != null && body.state !== '') {
    if (typeof body.state !== 'string' || !/^[A-Za-z]{2}$/.test(body.state.trim())) return { ok: false };
    state = body.state.trim().toUpperCase();
  }
  let zip = '';
  if (body.zip != null && body.zip !== '') {
    if (typeof body.zip !== 'string' || !/^\d{5}(?:-?\d{4})?$/.test(body.zip.trim())) return { ok: false };
    zip = body.zip.trim();
  }
  return { ok: true, street, city, state, zip };
}

const CENSUS_SUFFIX_MAP = {
  ST: 'ST', STREET: 'ST',
  AVE: 'AVE', AVENUE: 'AVE', AV: 'AVE',
  RD: 'RD', ROAD: 'RD',
  DR: 'DR', DRIVE: 'DR',
  LN: 'LN', LANE: 'LN',
  CT: 'CT', COURT: 'CT',
  BLVD: 'BLVD', BOULEVARD: 'BLVD',
  PL: 'PL', PLACE: 'PL',
  CIR: 'CIR', CIRCLE: 'CIR',
  HWY: 'HWY', HIGHWAY: 'HWY',
  PKWY: 'PKWY', PARKWAY: 'PKWY',
  TER: 'TER', TERRACE: 'TER',
  WAY: 'WAY'
};
const CENSUS_DIRECTION_MAP = {
  N: 'N', NORTH: 'N',
  S: 'S', SOUTH: 'S',
  E: 'E', EAST: 'E',
  W: 'W', WEST: 'W',
  NE: 'NE', NORTHEAST: 'NE',
  NW: 'NW', NORTHWEST: 'NW',
  SE: 'SE', SOUTHEAST: 'SE',
  SW: 'SW', SOUTHWEST: 'SW'
};
const CENSUS_UNIT_WORDS = /\b(?:APT|APARTMENT|STE|SUITE|UNIT|BLDG|BUILDING|FL|FLOOR|#)\b[\s.#-]*[A-Z0-9-]*\b/gi;

function censusCollapse(text) {
  return String(text || '').toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
}

function censusLeadingHouse(text) {
  const match = censusCollapse(text).match(/^(\d+)/);
  return match ? match[1] : '';
}

function censusNormalizeDirection(value) {
  return CENSUS_DIRECTION_MAP[censusCollapse(value)] || '';
}

function censusNormalizeSuffix(value) {
  const token = censusCollapse(value);
  return CENSUS_SUFFIX_MAP[token] || '';
}

function censusParseRequestStreet(street) {
  let tokens = censusCollapse(street)
    .replace(CENSUS_UNIT_WORDS, ' ')
    .replace(/\s+#\s*[A-Z0-9-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  let house = '';
  if (tokens.length && /^\d+[A-Z]?$/.test(tokens[0])) {
    house = tokens[0].match(/^\d+/)[0];
    tokens = tokens.slice(1);
  }
  let direction = '';
  if (tokens.length && censusNormalizeDirection(tokens[0])) {
    direction = censusNormalizeDirection(tokens[0]);
    tokens = tokens.slice(1);
  }
  if (tokens.length > 1 && censusNormalizeDirection(tokens[tokens.length - 1])) {
    if (!direction) direction = censusNormalizeDirection(tokens[tokens.length - 1]);
    tokens = tokens.slice(0, -1);
  }
  let suffix = '';
  if (tokens.length && censusNormalizeSuffix(tokens[tokens.length - 1])) {
    suffix = censusNormalizeSuffix(tokens[tokens.length - 1]);
    tokens = tokens.slice(0, -1);
  }
  return { house, direction, suffix, name: tokens.join(' ') };
}

function censusDirectionAgrees(requestDirection, match) {
  const comps = match && match.addressComponents && typeof match.addressComponents === 'object'
    ? match.addressComponents
    : {};
  const pre = censusNormalizeDirection(comps.preDirection);
  const suf = censusNormalizeDirection(comps.suffixDirection);
  if (!requestDirection) return !pre && !suf;
  return pre === requestDirection || suf === requestDirection;
}

function censusSuffixAgrees(requestSuffix, match) {
  if (!requestSuffix) return true;
  const comps = match && match.addressComponents && typeof match.addressComponents === 'object'
    ? match.addressComponents
    : {};
  return censusNormalizeSuffix(comps.suffixType) === requestSuffix;
}

function censusMatchQuality(match, requestStreet) {
  const matchType = String(match && match.matchType || '').trim();
  if (matchType && matchType !== 'Exact') return 'approximate';
  const parsed = censusParseRequestStreet(requestStreet);
  if (!censusDirectionAgrees(parsed.direction, match) || !censusSuffixAgrees(parsed.suffix, match)) {
    return 'approximate';
  }
  if (matchType === 'Exact') return 'exact';
  const matchedAddress = String(match && match.matchedAddress || '');
  const matchedHouse = censusLeadingHouse(matchedAddress);
  const matchedName = censusCollapse(match && match.addressComponents && match.addressComponents.streetName);
  if (parsed.house && matchedHouse && parsed.house === matchedHouse && parsed.name && matchedName && parsed.name === matchedName) {
    return 'exact';
  }
  return 'approximate';
}

function censusComponentField(match, key, max) {
  const comps = match && match.addressComponents && typeof match.addressComponents === 'object'
    ? match.addressComponents
    : {};
  return String(comps[key] == null ? '' : comps[key]).trim().slice(0, max);
}

function censusCoords(match) {
  const coords = match && match.coordinates ? match.coordinates : {};
  const lat = Number(coords.y);
  const lng = Number(coords.x);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

async function allowCensusRequest(request, env) {
  const clientId = censusClientId(request);
  const stub = censusRateStub(env, clientId);
  if (stub) {
    const reserved = await stub.fetch('https://geocode-rate/hit', { method: 'POST' });
    return reserved.status !== 429;
  }
  return takeMemoryGeocodeRateSlot(clientId);
}

async function handleCensusGeocode(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!isCensusAllowedOrigin(origin)) {
    return jsonResponse({ error: CENSUS_FORBIDDEN }, 403);
  }

  const allowed = await allowCensusRequest(request, env);
  if (!allowed) return jsonResponse({ error: CENSUS_RATE_LIMITED }, 429);

  const declaredLength = request.headers.get('Content-Length');
  if (declaredLength != null && declaredLength !== '') {
    const length = Number(declaredLength);
    if (!Number.isFinite(length) || length > CENSUS_MAX_BODY_CHARS) {
      return jsonResponse({ error: CENSUS_BAD_REQUEST }, 400);
    }
  }

  let raw = '';
  try {
    raw = await request.text();
  } catch (_) {
    return jsonResponse({ error: CENSUS_BAD_REQUEST }, 400);
  }
  if (raw.length > CENSUS_MAX_BODY_CHARS) {
    return jsonResponse({ error: CENSUS_BAD_REQUEST }, 400);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch (_) {
    return jsonResponse({ error: CENSUS_BAD_REQUEST }, 400);
  }
  const checked = validateCensusBody(body);
  if (!checked.ok) return jsonResponse({ error: CENSUS_BAD_REQUEST }, 400);

  const params = new URLSearchParams();
  params.set('street', checked.street);
  if (checked.city) params.set('city', checked.city);
  if (checked.state) params.set('state', checked.state);
  if (checked.zip) params.set('zip', checked.zip);
  params.set('benchmark', 'Public_AR_Current');
  params.set('format', 'json');
  const censusUrl = `${CENSUS_ADDRESS_URL}?${params.toString()}`;
  let parsedUrl;
  try {
    parsedUrl = new URL(censusUrl);
  } catch (_) {
    return censusUpstreamFailure();
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== CENSUS_HOST) {
    return censusUpstreamFailure();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), censusTimeoutMs(env));
  let resp;
  try {
    resp = await fetch(censusUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return jsonResponse({ error: CENSUS_TIMED_OUT, code: 'TIMEOUT', upstreamStatus: 504 }, 504);
    }
    return censusUpstreamFailure(0);
  } finally {
    clearTimeout(timer);
  }

  if (!resp || !resp.ok) {
    const status = resp && Number.isInteger(resp.status) ? resp.status : 0;
    return censusUpstreamFailure(status);
  }

  const payload = await resp.json().catch(() => null);
  const matches = payload && payload.result && Array.isArray(payload.result.addressMatches)
    ? payload.result.addressMatches
    : [];
  if (matches.length !== 1) return jsonResponse({ match: false }, 200);

  const match = matches[0] || {};
  const quality = censusMatchQuality(match, checked.street);
  const coords = censusCoords(match);
  const matchedAddress = typeof match.matchedAddress === 'string' ? match.matchedAddress : '';
  if (!quality || !coords || !matchedAddress) return jsonResponse({ match: false }, 200);
  return jsonResponse({
    lat: coords.lat,
    lng: coords.lng,
    matchedAddress,
    quality,
    city: censusComponentField(match, 'city', 60),
    state: censusComponentField(match, 'state', 2).toUpperCase(),
    zip: censusComponentField(match, 'zip', 10)
  }, 200);
}

function withCors(response, request) {
  const headers = new Headers(response.headers);
  const cors = corsHeaders(request);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function timeoutMs(env) {
  const n = Number(env && env.XAI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

function visionTimeoutMs(env) {
  const vision = Number(env && env.XAI_VISION_TIMEOUT_MS);
  if (Number.isFinite(vision) && vision > 0) return vision;
  return DEFAULT_VISION_TIMEOUT_MS;
}

function extractChatText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const content = payload.choices && payload.choices[0] && payload.choices[0].message
    ? payload.choices[0].message.content
    : '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('\n');
  }
  return '';
}

function parseModelJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const unfenced = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(unfenced);
  } catch (_) {}
  const match = unfenced.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch (_) {
    return null;
  }
}

function clip(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function sanitizeScanPer(value) {
  if (value == null || value === '') return null;
  let n = null;
  if (typeof value === 'number') {
    n = value;
  } else {
    const text = String(value).trim();
    if (!text) return null;
    const labeled = text.match(/^(?:per(?:iod)?\s*[:.#]?\s*)?(-?\d+(?:\.\d+)?)$/i);
    if (labeled) n = Number(labeled[1]);
    else {
      const fromText = text.match(/\b(?:per(?:iod)?)\s*[:.#]?\s*(-?\d+(?:\.\d+)?)\b/i);
      if (!fromText) return null;
      n = Number(fromText[1]);
    }
  }
  if (!Number.isFinite(n)) return null;
  const whole = Math.floor(n);
  if (whole < 0) return null;
  return Math.min(99, whole);
}

function validateImageDataUrl(value) {
  const dataUrl = String(value || '');
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(dataUrl)) {
    return { ok: false, error: 'Send a JPEG, PNG, or WebP photo as a data URL.' };
  }
  if (dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
    return { ok: false, error: 'That photo is too large. Try a closer, smaller picture.' };
  }
  return { ok: true, dataUrl };
}

async function callXai(env, messages, { json = true, timeout = timeoutMs(env), maxTokens = 0 } = {}) {
  const apiKey = xaiApiKey(env);
  if (!apiKey) {
    const err = new Error('UNCONFIGURED');
    err.code = 'UNCONFIGURED';
    throw err;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let resp;
  try {
    const payload = {
      model: String(env.XAI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL,
      temperature: 0.1,
      messages
    };
    if (maxTokens > 0) payload.max_tokens = maxTokens;
    resp = await fetch(XAI_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify(payload)
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error('The AI request timed out.');
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const payload = await resp.json().catch(() => null);
  if (!resp.ok) {
    const fail = new Error('Upstream AI request failed.');
    fail.code = 'UPSTREAM';
    fail.status = resp.status;
    throw fail;
  }
  const text = extractChatText(payload);
  if (!json) return text;
  const parsed = parseModelJson(text);
  if (!parsed) {
    const fail = new Error('The AI response could not be read.');
    fail.code = 'PARSE';
    throw fail;
  }
  return parsed;
}

function unconfiguredResponse() {
  return jsonResponse({
    error: 'AI voice and manifest scan are not configured on this worker yet.',
    code: 'UNCONFIGURED'
  }, 503);
}

function entitlementTokenFrom(request) {
  const header = request.headers.get('X-Live-Voice-Entitlement') || '';
  if (header.trim()) return header.trim();
  const auth = request.headers.get('Authorization') || '';
  if (/^Bearer\s+\S+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return '';
}

function quotaStub(env, clientId, accountId) {
  if (!env || !env.VOICE_QUOTA || typeof env.VOICE_QUOTA.idFromName !== 'function') return null;
  const id = env.VOICE_QUOTA.idFromName(JSON.stringify([String(clientId), String(accountId)]));
  return env.VOICE_QUOTA.get(id);
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch (_) {
    return null;
  }
}

async function mintXaiClientSecret(env) {
  const apiKey = xaiApiKey(env);
  if (!apiKey) {
    const err = new Error('UNCONFIGURED');
    err.code = 'UNCONFIGURED';
    throw err;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs(env));
  try {
    const resp = await fetch(XAI_CLIENT_SECRETS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({ expires_after: { seconds: CONNECT_TTL_SEC } })
    });
    const payload = await resp.json().catch(() => null);
    if (!resp.ok || !payload || typeof payload.value !== 'string' || !payload.value) {
      const fail = new Error('Could not start Live Voice right now.');
      fail.code = 'UPSTREAM';
      fail.status = resp.status;
      throw fail;
    }
    return {
      clientSecret: payload.value,
      expiresAt: Number(payload.expires_at) || Math.floor(Date.now() / 1000) + CONNECT_TTL_SEC
    };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error('Live Voice session timed out.');
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function handleVoiceSession(request, env) {
  if (!xaiApiKey(env)) return unconfiguredResponse();
  if (!env.ENTITLEMENT_PUBLIC_KEY) {
    return jsonResponse({ error: 'Live Voice is not configured on this worker yet.', code: 'UNCONFIGURED' }, 503);
  }
  let claims;
  try {
    claims = await verifyEntitlementToken(entitlementTokenFrom(request), env.ENTITLEMENT_PUBLIC_KEY);
  } catch (err) {
    const code = (err && err.code) || 'ENTITLEMENT_INVALID';
    const status = code === 'ENTITLEMENT_TIER' ? 403 : 401;
    return jsonResponse({ error: 'Live Voice entitlement was rejected.', code }, status);
  }

  const quota = quotaForTier(claims.tierId);
  if (!quota) {
    return jsonResponse({ error: 'This plan does not include Live Voice.', code: 'ENTITLEMENT_TIER' }, 403);
  }

  const stub = quotaStub(env, claims.clientId, claims.accountId);
  if (!stub) {
    return jsonResponse({ error: 'Live Voice metering is not configured on this worker yet.', code: 'UNCONFIGURED' }, 503);
  }

  const periodKey = quotaPeriodKey(claims.tierId);
  const reservedResp = await stub.fetch('https://voice-quota/reserve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tierId: claims.tierId,
      periodKey,
      leaseSec: LEASE_CHUNK_SEC
    })
  });
  const reserved = await reservedResp.json().catch(() => ({}));
  if (reservedResp.status === 409 || reserved.code === 'CONCURRENT_SESSION') {
    return jsonResponse({
      error: 'A Live Voice call is already active for this account.',
      code: 'CONCURRENT_SESSION'
    }, 409);
  }
  if (reservedResp.status === 402 || reservedResp.status === 429 || reserved.code === 'QUOTA_EXHAUSTED') {
    return jsonResponse({ code: 'QUOTA_EXHAUSTED', remainingSec: 0, capSec: reserved.capSec, quotaPeriod: reserved.quotaPeriod || periodKey }, reservedResp.status === 429 ? 429 : 402);
  }
  if (!reservedResp.ok || !reserved.leaseId) {
    return jsonResponse({ error: 'Could not reserve Live Voice time.', code: reserved.code || 'QUOTA' }, reservedResp.status || 500);
  }

  try {
    const minted = await mintXaiClientSecret(env);
    return jsonResponse({
      clientSecret: minted.clientSecret,
      expiresAt: minted.expiresAt,
      leaseId: reserved.leaseId,
      leaseDurationSec: reserved.leaseDurationSec,
      remainingSec: reserved.remainingSec,
      capSec: reserved.capSec,
      quotaPeriod: reserved.quotaPeriod
    }, 200);
  } catch (err) {
    await stub.fetch('https://voice-quota/abort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaseId: reserved.leaseId })
    }).catch(() => {});
    if (err && err.code === 'TIMEOUT') {
      return jsonResponse({ error: 'Live Voice session timed out. Try again.', code: 'TIMEOUT' }, 504);
    }
    return upstreamFailure('Could not start Live Voice right now.', err);
  }
}

async function handleVoiceSessionEnd(request, env) {
  if (!env.ENTITLEMENT_PUBLIC_KEY) {
    return jsonResponse({ error: 'Live Voice is not configured on this worker yet.', code: 'UNCONFIGURED' }, 503);
  }
  const body = (await readJsonBody(request)) || {};
  let claims;
  try {
    claims = await verifyEntitlementToken(entitlementTokenFrom(request), env.ENTITLEMENT_PUBLIC_KEY);
  } catch (err) {
    const code = (err && err.code) || 'ENTITLEMENT_INVALID';
    const status = code === 'ENTITLEMENT_TIER' ? 403 : 401;
    return jsonResponse({ error: 'Live Voice entitlement was rejected.', code }, status);
  }
  const stub = quotaStub(env, claims.clientId, claims.accountId);
  if (!stub) {
    return jsonResponse({ error: 'Live Voice metering is not configured on this worker yet.', code: 'UNCONFIGURED' }, 503);
  }
  await stub.fetch('https://voice-quota/release', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ leaseId: body.leaseId || '' })
  });
  return jsonResponse({ ok: true }, 200);
}

async function handleVoiceParse(request, env) {
  if (!xaiApiKey(env)) return unconfiguredResponse();
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return jsonResponse({ error: 'Request body must be JSON with a transcript.' }, 400);
  }
  const transcript = clip(body && body.transcript, MAX_TRANSCRIPT_CHARS);
  if (!transcript) return jsonResponse({ error: 'transcript is required.' }, 400);

  const currentStop = body && body.currentStop && typeof body.currentStop === 'object' ? body.currentStop : {};
  const itemTypes = Array.isArray(body && body.itemTypes) ? body.itemTypes.slice(0, 20) : [];
  const itemNames = itemTypes.map((t) => clip(t && (t.name || t), 80)).filter(Boolean);

  try {
    const parsed = await callXai(env, [
      {
        role: 'system',
        content: 'You convert a delivery driver voice memo into a structured stop log. Reply with only strict JSON and no extra text. Never invent products that were not mentioned.'
      },
      {
        role: 'user',
        content: [
          'Parse this driver voice memo for the current stop.',
          `Transcript: ${transcript}`,
          `Current stop number: ${clip(currentStop.stopNumber || currentStop.code, 48)}`,
          `Current stop customer name: ${clip(currentStop.customerName || currentStop.name, 160)}`,
          `Current stop address: ${clip(currentStop.address, 240)}`,
          `Access notes: ${clip(currentStop.notes, 500)}`,
          `Allowed product names: ${itemNames.join(', ') || 'none'}`,
          'Return ONLY JSON with this shape:',
          '{"action":"complete"|"attempted"|"skip"|"note","counts":{"<product name>": number},"bottleReturns": number|null,"logNote": string,"speak": string}',
          'action complete means products were delivered. attempted means nothing was delivered. skip means skip the stop. note means keep the stop pending and only save a note.',
          'counts keys must match allowed product names. bottleReturns is a negative integer when empty bottles were picked up, otherwise null.',
          'speak is a short confirmation the phone can read aloud, including the logged result.'
        ].join('\n')
      }
    ]);

    const action = ['complete', 'attempted', 'skip', 'note'].includes(parsed.action) ? parsed.action : 'complete';
    const counts = {};
    if (parsed.counts && typeof parsed.counts === 'object') {
      for (const [name, qty] of Object.entries(parsed.counts)) {
        const n = Math.max(0, Math.floor(Number(qty) || 0));
        if (n > 0) counts[clip(name, 80)] = n;
      }
    }
    const bottleReturns = parsed.bottleReturns == null || parsed.bottleReturns === ''
      ? null
      : Math.trunc(Number(parsed.bottleReturns));
    return jsonResponse({
      action,
      counts,
      bottleReturns: Number.isFinite(bottleReturns) ? bottleReturns : null,
      logNote: clip(parsed.logNote, 500),
      speak: clip(parsed.speak, 400) || 'Stop logged.'
    }, 200);
  } catch (err) {
    if (err && err.code === 'UNCONFIGURED') return unconfiguredResponse();
    if (err && err.code === 'TIMEOUT') {
      return jsonResponse({ error: 'Voice parse timed out. Try again.', code: 'TIMEOUT' }, 504);
    }
    return upstreamFailure('Could not parse that voice memo right now.', err);
  }
}

async function handleManifestScan(request, env) {
  if (!xaiApiKey(env)) return unconfiguredResponse();
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return jsonResponse({ error: 'Request body must be JSON with imageDataUrl.' }, 400);
  }
  const checked = validateImageDataUrl(body && body.imageDataUrl);
  if (!checked.ok) return jsonResponse({ error: checked.error }, 400);
  const useProductSpecifics = body && body.useProductSpecifics === true;
  const printedProductCodes = body && body.printedProductCodes === true;
  const itemTypes = Array.isArray(body && body.itemTypes) ? body.itemTypes.slice(0, 30) : [];
  const itemNames = itemTypes.map((t) => clip(t && (t.name || t.code || t), 80)).filter(Boolean);
  const MAX_PRINTED_CODES = 12;
  const MAX_PRINTED_CODE_LEN = 16;

  try {
    const parsed = await callXai(env, [
      {
        role: 'system',
        content: 'You extract delivery stops from a photo of a paper route manifest. Reply with only strict JSON and no extra text. Do not invent stops that are not visible. Keep stop numbers and account numbers as strings, including leading zeros and hyphenated IDs. Re-read every numeric field carefully, especially 8 vs 9, 0 vs 6, and 1 vs 7.'
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              'Read this route manifest photo. It may be printed or handwritten.',
              'If the photo is not a manifest or is too blurry, return {"unreadable":true}.',
              'Otherwise return ONLY JSON with this shape:',
              printedProductCodes
                ? '{"stops":[{"stopNumber": string, "accountNumber": string, "accountConfidence": "high"|"low", "per": integer|null, "customerName": string, "address": string, "notes": string, "products": [string], "productCodes": [string]}]}'
                : '{"stops":[{"stopNumber": string, "accountNumber": string, "accountConfidence": "high"|"low", "per": integer|null, "customerName": string, "address": string, "notes": string, "products": [string]}]}',
              'stopNumber is the route or sequence code such as "T14", "380-3026", or "042-0105". If the row has no route code, stopNumber must be an empty string.',
              'accountNumber is the customer account number as printed, returned as a string. Keep leading zeros, for example "00128456". Never put the account number in stopNumber.',
              'per is the payments-behind integer from a Per: field, such as 2 or 10. Use null when Per is missing or not a number. Clamp per to a whole number from 0 to 99.',
              'Re-read account numbers and other numeric fields digit by digit before answering. If a digit is unclear, still return your best reading and set accountConfidence to "low".',
              'stopNumber and accountNumber must stay strings. Never convert them to JSON numbers. per must be a JSON integer or null.',
              'Keep original stop order. Use empty strings when a field is missing.',
              useProductSpecifics
                ? ('Configured products: ' + (itemNames.join(', ') || 'none') + '. products may list visible configured product names or codes.')
                : 'This client does not track product specifics. products must be an empty array.',
              ...(printedProductCodes
                ? ['productCodes must list the printed product codes exactly as strings, including leading zeros, for example "01234". Include a printed code even when it is not in the configured list. A five-digit code is not an Account #. productCodes must stay strings, never JSON numbers.']
                : [])
            ].join(' ')
          },
          { type: 'image_url', image_url: { url: checked.dataUrl, detail: 'high' } }
        ]
      }
    ], { timeout: visionTimeoutMs(env), maxTokens: VISION_MAX_TOKENS });

    if (parsed && parsed.unreadable) {
      return jsonResponse({ error: 'That photo was too hard to read. Try a clearer picture.', code: 'UNREADABLE' }, 422);
    }
    const stops = Array.isArray(parsed && parsed.stops) ? parsed.stops : [];
    const clean = stops.slice(0, 80).map((s) => {
      let stopNumber = clip(s && (s.stopNumber || s.code), 48);
      let accountNumber = clip(s && (s.accountNumber || s.account), 40);
      const looksLikeAccount = (value) => /^0\d{5,15}$/.test(value) || (/^\d{6,16}$/.test(value) && !/[A-Za-z-]/.test(value));
      const looksLikeRoute = (value) => /^[A-Za-z]{1,4}\d{1,4}[A-Za-z]?$/.test(value) || /^\d{2,4}-\d{2,6}$/.test(value) || /^\d{1,3}$/.test(value);
      if (stopNumber && looksLikeAccount(stopNumber) && !looksLikeRoute(stopNumber)) {
        if (!accountNumber) accountNumber = stopNumber;
        stopNumber = '';
      }
      if (stopNumber && accountNumber && stopNumber === accountNumber && !looksLikeRoute(stopNumber)) {
        stopNumber = '';
      }
      const customerName = clip(s && (s.customerName || s.name), 160);
      const products = Array.isArray(s && (s.products || s.tags))
        ? (s.products || s.tags).map((t) => clip(t, 60)).filter(Boolean).slice(0, 8)
        : [];
      let productCodes = printedProductCodes && Array.isArray(s && s.productCodes)
        ? s.productCodes.map((t) => clip(t == null ? '' : String(t), MAX_PRINTED_CODE_LEN)).filter(Boolean).slice(0, MAX_PRINTED_CODES)
        : [];
      if (printedProductCodes) {
        const keptCodes = [];
        for (const code of productCodes) {
          const bare = String(code).trim().replace(/\s+x\s*\d+$/i, '');
          const five = /^\d{5}$/.test(bare);
          if (accountNumber && (code === accountNumber || bare === accountNumber)) {
            if (five) accountNumber = '';
            else continue;
          }
          if (stopNumber && (code === stopNumber || bare === stopNumber)) {
            if (five) stopNumber = '';
            else continue;
          }
          keptCodes.push(code);
        }
        productCodes = keptCodes;
      }
      const confidence = String(s && (s.accountConfidence || s.confidence) || '').toLowerCase() === 'low' ? 'low' : 'high';
      const per = sanitizeScanPer(s && (s.per != null ? s.per : (s.billingPeriod != null ? s.billingPeriod : s.period)));
      const row = {
        stopNumber,
        code: stopNumber,
        accountNumber,
        accountConfidence: confidence,
        per,
        billingPeriod: per,
        customerName,
        name: customerName,
        address: clip(s && s.address, 240),
        notes: clip(s && s.notes, 500),
        tags: useProductSpecifics ? products : [],
        products: useProductSpecifics ? products : []
      };
      if (printedProductCodes) row.productCodes = productCodes;
      return row;
    }).filter((s) => s.customerName || s.name || s.address);
    if (!clean.length) {
      return jsonResponse({ error: 'No stops were found on that photo. Try a clearer picture.', code: 'UNREADABLE' }, 422);
    }
    return jsonResponse({ stops: clean }, 200);
  } catch (err) {
    if (err && err.code === 'UNCONFIGURED') return unconfiguredResponse();
    if (err && err.code === 'TIMEOUT') {
      return jsonResponse({ error: 'Manifest scan timed out. The scan helper took too long. Retry this page.', code: 'TIMEOUT' }, 504);
    }
    if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
      return upstreamFailure('The scan helper rejected that manifest scan.', err);
    }
    if (err && Number.isInteger(err.status) && err.status >= 500) {
      return upstreamFailure('The scan helper had a server error while scanning that photo.', err);
    }
    return upstreamFailure('Could not scan that manifest photo right now.', err);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/geocode/census') {
      const origin = request.headers.get('Origin') || '';
      if (!isCensusAllowedOrigin(origin)) {
        return withCensusCors(jsonResponse({ error: CENSUS_FORBIDDEN }, 403), request);
      }
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: censusCorsHeaders(request) });
      }
      if (request.method === 'POST') {
        return withCensusCors(await handleCensusGeocode(request, env || {}), request);
      }
      return withCensusCors(jsonResponse({ error: CENSUS_BAD_REQUEST }, 405), request);
    }

    if (path === '/push/register' || path.startsWith('/push/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: pushCorsHeaders(request) });
      }
      return withPushCors(await handleRoutePush(request, env || {}, path), request);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    if (request.method === 'GET' && (path === '/health' || path === '/')) {
      return withCors(jsonResponse({
        ok: true,
        service: 'route-assistant',
        configured: Boolean(xaiApiKey(env))
      }), request);
    }

    if (request.method === 'POST' && path === '/api/voice-parse') {
      return withCors(await handleVoiceParse(request, env || {}), request);
    }

    if (request.method === 'POST' && path === '/api/manifest-scan') {
      return withCors(await handleManifestScan(request, env || {}), request);
    }

    if (request.method === 'POST' && path === '/voice/session') {
      return withCors(await handleVoiceSession(request, env || {}), request);
    }

    if (request.method === 'POST' && path === '/voice/session/end') {
      return withCors(await handleVoiceSessionEnd(request, env || {}), request);
    }

    return withCors(jsonResponse({ error: 'Use GET /health, POST /api/voice-parse, POST /api/manifest-scan, POST /voice/session, POST /voice/session/end, or POST /geocode/census.' }, 404), request);
  }
};
