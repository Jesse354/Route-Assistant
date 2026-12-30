// Address-only geocoding: saved pin is handled by the caller, then cache,
// then Nominatim (structured). Census and the point-address hook stay in the
// code behind disabled flags. Requests send street / city / state / ZIP only.

import { ROUTE_PARAMS } from './routeParams.js';

const SUFFIX = {
  street: 'ST', st: 'ST', avenue: 'AVE', ave: 'AVE', av: 'AVE', road: 'RD', rd: 'RD',
  drive: 'DR', dr: 'DR', lane: 'LN', ln: 'LN', boulevard: 'BLVD', blvd: 'BLVD',
  court: 'CT', ct: 'CT', way: 'WAY', place: 'PL', pl: 'PL', circle: 'CIR', cir: 'CIR',
  highway: 'HWY', hwy: 'HWY', parkway: 'PKWY', pkwy: 'PKWY', terrace: 'TER', ter: 'TER'
};
const SUFFIX_VALUES = new Set(Object.values(SUFFIX));
const DIRECTIONS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'NORTH', 'SOUTH', 'EAST', 'WEST']);
const UNIT_WORDS = /\b(?:APT|APARTMENT|STE|SUITE|UNIT|BLDG|BUILDING|FL|FLOOR|#)\b[\s.#-]*[A-Z0-9-]*\b/gi;
const BARE_UNIT = /\b(?:[A-Z]-\d+[A-Z]?|\d+[A-Z]-\d+)\b/gi;

// Known suffix-less arterials used when a house number is present and the street has no suffix.
const KNOWN_SUFFIX = {
  MAIN: 'ST',
  BROADWAY: 'ST'
};

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/address';
const NOMINATIM_UA = 'Route-Assistant/2.12 (offline-first delivery PWA; address geocoding only)';

export function hasCoords(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
}

function collapse(text) {
  return String(text || '').toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractCityStateZip(raw) {
  const text = String(raw || '');
  const bracket = text.match(/\[([^\]]+)\]/);
  const tail = bracket ? bracket[1] : (text.includes(',') ? text.slice(text.indexOf(',') + 1) : '');
  const zipMatch = (tail || text).match(/\b(\d{5})(?:-\d{4})?\b/);
  const zip = zipMatch ? zipMatch[1] : '';
  const stateMatch = (tail || text).match(/\b([A-Z]{2})\b(?:\s+\d{5})?/i);
  const state = stateMatch ? stateMatch[1].toUpperCase() : '';
  let city = '';
  if (tail) {
    city = collapse(tail.replace(/\b[A-Z]{2}\b/i, ' ').replace(/\b\d{5}(?:-\d{4})?\b/, ''));
  }
  return { city, state, zip };
}

function stripUnits(streetLine) {
  return collapse(streetLine)
    .replace(UNIT_WORDS, ' ')
    .replace(BARE_UNIT, ' ')
    .replace(/\s+#\s*[A-Z0-9-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitHouseAndStreet(streetLine) {
  const cleaned = stripUnits(streetLine);
  const m = cleaned.match(/^(\d+)\s*[A-Z]?\s+(.*)$/);
  const num = m ? parseInt(m[1], 10) : null;
  let tokens = (m ? m[2] : cleaned).split(/\s+/).filter(Boolean);
  let direction = '';
  if (tokens.length && DIRECTIONS.has(tokens[0])) {
    direction = tokens[0];
    tokens = tokens.slice(1);
  }
  let suffix = '';
  if (tokens.length && SUFFIX[tokens[tokens.length - 1].toLowerCase()]) {
    suffix = SUFFIX[tokens[tokens.length - 1].toLowerCase()];
    tokens = tokens.slice(0, -1);
  } else if (tokens.length && SUFFIX_VALUES.has(tokens[tokens.length - 1])) {
    suffix = tokens[tokens.length - 1];
    tokens = tokens.slice(0, -1);
  }
  const name = tokens.join(' ');
  return { num, direction, name, suffix, streetLine: cleaned };
}

export function inferStreetSuffix(name, suffix, siblingStops = []) {
  if (suffix) return suffix;
  const key = String(name || '').toUpperCase();
  if (KNOWN_SUFFIX[key]) return KNOWN_SUFFIX[key];
  for (const stop of siblingStops || []) {
    const parsed = parseAddressParts(stop && stop.address);
    if (parsed.name === key && parsed.suffix) return parsed.suffix;
  }
  return '';
}

export function parseAddressParts(address) {
  const raw = String(address || '');
  const streetRaw = raw.split(',')[0].replace(/\[[^\]]*\]/g, '').trim();
  const loc = extractCityStateZip(raw);
  const split = splitHouseAndStreet(streetRaw);
  return { ...split, ...loc, raw };
}

export function normalizeAddressForGeocode(address, siblingStops = []) {
  const parsed = parseAddressParts(address);
  const suffix = inferStreetSuffix(parsed.name, parsed.suffix, siblingStops);
  const street = [parsed.num, parsed.direction, parsed.name, suffix].filter((x) => x != null && x !== '').join(' ');
  const query = [street, parsed.city, parsed.state, parsed.zip].filter(Boolean).join(', ');
  return {
    ...parsed,
    suffix,
    street,
    query,
    cacheKey: collapse(query || street || parsed.raw).toLowerCase()
  };
}

export function streetKey(address) {
  const parsed = parseAddressParts(address);
  const suffix = parsed.suffix || KNOWN_SUFFIX[parsed.name] || '';
  return [parsed.direction, parsed.name, suffix].filter(Boolean).join(' ').toLowerCase();
}

export function streetNameOnly(address) {
  return parseAddressParts(address).name.toLowerCase();
}

/** Build a geocoder payload from a stop. Only address parts are copied. */
export function addressOnlyPayload(stopOrAddress, siblingStops = []) {
  const address = typeof stopOrAddress === 'string'
    ? stopOrAddress
    : String((stopOrAddress && stopOrAddress.address) || '');
  const normalized = normalizeAddressForGeocode(address, siblingStops);
  return {
    street: normalized.street,
    city: normalized.city,
    state: normalized.state,
    zip: normalized.zip,
    query: normalized.query,
    cacheKey: normalized.cacheKey
  };
}

export function geocodeRequestContainsPrivateFields(urlOrBody, stop) {
  const hay = String(urlOrBody || '').toLowerCase();
  if (!stop || typeof stop !== 'object') return false;
  const fields = [stop.name, stop.customerName, stop.accountNumber, stop.account, stop.phone, stop.notes, stop.logNote];
  return fields.some((value) => {
    const text = String(value || '').trim().toLowerCase();
    return text.length >= 3 && hay.includes(text);
  });
}

function cacheLookup(cache, key, legacyAddress) {
  if (!cache || typeof cache !== 'object') return null;
  if (cache[key] && hasCoords(cache[key])) return cache[key];
  const legacy = String(legacyAddress || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (legacy && cache[legacy] && hasCoords(cache[legacy])) return cache[legacy];
  return null;
}

function cacheStore(cache, key, hit) {
  if (!cache || !key || !hit || !hasCoords(hit)) return;
  cache[key] = {
    lat: hit.lat,
    lng: hit.lng,
    at: Date.now(),
    quality: hit.quality || 'point',
    side: hit.side || null,
    city: hit.city || '',
    zip: hit.zip || ''
  };
}

function cityMatches(expectedCity, expectedZip, gotCity, gotZip) {
  const zipOk = !expectedZip || !gotZip || String(expectedZip) === String(gotZip).slice(0, 5);
  if (!expectedCity) return zipOk;
  if (!gotCity) return zipOk;
  const a = collapse(expectedCity);
  const b = collapse(gotCity);
  return zipOk && (a === b || a.includes(b) || b.includes(a));
}

function classifyNominatim(row, payload) {
  if (!row) return null;
  const lat = Number(row.lat);
  const lng = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const addr = row.address || {};
  const city = addr.city || addr.town || addr.village || addr.hamlet || '';
  const zip = addr.postcode || '';
  const house = addr.house_number || '';
  const kind = String(row.type || '').toLowerCase();
  const cls = String(row.class || '').toLowerCase();
  const streetLevel = !house && (cls === 'highway' || kind === 'residential' || kind === 'unclassified' || kind === 'road');
  const cityOk = cityMatches(payload.city, payload.zip, city, zip);
  let quality = 'point';
  if (!cityOk) quality = 'wrong-city';
  else if (streetLevel || !house) quality = 'street';
  return {
    lat,
    lng,
    quality,
    city,
    zip,
    side: null,
    house: !!house,
    display: row.display_name || ''
  };
}

function classifyCensus(match, payload) {
  if (!match) return null;
  const coords = match.coordinates || {};
  const lat = Number(coords.y);
  const lng = Number(coords.x);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const comps = match.addressComponents || {};
  const city = comps.city || '';
  const zip = comps.zip || '';
  const cityOk = cityMatches(payload.city, payload.zip, city, zip);
  const matched = String(match.matchedAddress || '');
  const house = /^\d+/.test(matched);
  const side = match.tigerLine && (match.tigerLine.side === 'L' || match.tigerLine.side === 'R')
    ? match.tigerLine.side
    : null;
  let quality = 'point';
  if (!cityOk) quality = 'wrong-city';
  else if (!house) quality = 'street';
  return { lat, lng, quality, city, zip, side, house, display: matched };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => { clearTimeout(id); reject(new Error('Aborted')); }, { once: true });
    }
  });
}

const nominatimQueue = { chain: Promise.resolve(), lastAt: 0, stamps: [] };
const censusQueue = { chain: Promise.resolve(), lastAt: 0, stamps: [] };

export function resetGeocodeThrottles() {
  nominatimQueue.chain = Promise.resolve();
  nominatimQueue.lastAt = 0;
  nominatimQueue.stamps = [];
  censusQueue.chain = Promise.resolve();
  censusQueue.lastAt = 0;
  censusQueue.stamps = [];
}

export function geocodeThrottleStamps() {
  return { nominatim: nominatimQueue.stamps.slice(), census: censusQueue.stamps.slice() };
}

function enqueue(queue, intervalMs, signal, task) {
  const run = queue.chain.then(async () => {
    const wait = Math.max(0, (queue.lastAt || 0) + Math.max(0, intervalMs) - Date.now());
    if (wait) await sleep(wait, signal);
    queue.lastAt = Date.now();
    queue.stamps.push(queue.lastAt);
    return task();
  });
  queue.chain = run.catch(() => {});
  return run;
}

function nominatimHeaders() {
  const headers = { Accept: 'application/json' };
  // Browsers forbid setting User-Agent; they send their own UA plus Referer.
  // Node and tests can send an identifying User-Agent required by Nominatim policy.
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    headers['User-Agent'] = NOMINATIM_UA;
    headers.Referer = 'https://jesse354.github.io/Route-Assistant/';
  }
  return headers;
}

async function fetchJson(url, { fetchImpl, signal, timeoutMs, headers }) {
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) return { ok: false, status: 0, json: null, retryable: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, headers });
    const status = res && Number.isFinite(res.status) ? res.status : (res && res.ok ? 200 : 0);
    if (!res) return { ok: false, status: 0, json: null, retryable: false };
    // Retry only a real HTTP 429/5xx. CORS and network failures surface as
    // TypeError or status 0 and must fail fast to the next step.
    if (status === 429 || status >= 500) return { ok: false, status, json: null, retryable: true };
    if (!res.ok) return { ok: false, status, json: null, retryable: false };
    return { ok: true, status, json: await res.json(), retryable: false };
  } catch (_) {
    return { ok: false, status: 0, json: null, retryable: false };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithBackoff(url, opts, queue, intervalMs) {
  const timeoutMs = opts.timeoutMs || ROUTE_PARAMS.geocodeTimeoutMs;
  const backoffMs = Number.isFinite(opts.backoffMs) ? opts.backoffMs : ROUTE_PARAMS.geocodeBackoffMs;
  const attempt = () => enqueue(queue, intervalMs, opts.signal, () => fetchJson(url, {
    fetchImpl: opts.fetchImpl,
    signal: opts.signal,
    timeoutMs,
    headers: opts.headers
  }));
  let result = await attempt();
  // One retry after backoff, and only for Nominatim HTTP 429/5xx.
  if (result.retryable && opts.retryHttp) {
    if (backoffMs > 0) {
      try { await sleep(backoffMs, opts.signal); } catch (_) { return { ok: false, status: result.status, json: null, retryable: true }; }
    }
    result = await attempt();
  }
  return result;
}

export async function geocodeNominatimStructured(payload, opts = {}) {
  const params = new URLSearchParams();
  params.set('format', 'json');
  params.set('addressdetails', '1');
  params.set('limit', '3');
  if (payload.street) params.set('street', payload.street);
  if (payload.city) params.set('city', payload.city);
  if (payload.state) params.set('state', payload.state);
  if (payload.zip) params.set('postalcode', payload.zip);
  if (!payload.street) params.set('q', payload.query);
  const url = `${NOMINATIM_URL}?${params.toString()}`;
  const interval = Number.isFinite(opts.nominatimMinIntervalMs) ? opts.nominatimMinIntervalMs : ROUTE_PARAMS.nominatimMinIntervalMs;
  const fetched = await fetchWithBackoff(url, { ...opts, headers: nominatimHeaders(), retryHttp: true }, nominatimQueue, interval);
  if (!fetched.ok) return { hit: null, url, blocked: !!fetched.retryable, status: fetched.status };
  const rows = fetched.json;
  if (!Array.isArray(rows) || !rows.length) return { hit: null, url };
  const ranked = rows.map((row) => classifyNominatim(row, payload)).filter(Boolean);
  const point = ranked.find((h) => h.quality === 'point');
  const street = ranked.find((h) => h.quality === 'street');
  return { hit: point || street || ranked[0] || null, url, candidates: ranked };
}

export function censusGeocoderEnabled(opts = {}) {
  if (typeof opts.enableCensus === 'boolean') return opts.enableCensus;
  return ROUTE_PARAMS.censusGeocoderEnabled === true;
}

/**
 * US Census provider. Disabled at runtime because the public endpoint sends no
 * Access-Control-Allow-Origin header. Kept so a Worker proxy can re-enable it.
 */
export async function geocodeCensusAddress(payload, opts = {}) {
  if (!censusGeocoderEnabled(opts)) return { hit: null, url: '', disabled: true };
  const params = new URLSearchParams();
  params.set('street', payload.street || payload.query);
  if (payload.city) params.set('city', payload.city);
  if (payload.state) params.set('state', payload.state);
  if (payload.zip) params.set('zip', payload.zip);
  params.set('benchmark', 'Public_AR_Current');
  params.set('format', 'json');
  const url = `${CENSUS_URL}?${params.toString()}`;
  const interval = Number.isFinite(opts.censusMinIntervalMs) ? opts.censusMinIntervalMs : ROUTE_PARAMS.censusMinIntervalMs;
  const fetched = await fetchWithBackoff(url, { ...opts, headers: { Accept: 'application/json' }, retryHttp: false }, censusQueue, interval);
  if (!fetched.ok) return { hit: null, url, blocked: !!fetched.retryable, status: fetched.status };
  const json = fetched.json;
  const matches = json && json.result && Array.isArray(json.result.addressMatches)
    ? json.result.addressMatches
    : [];
  if (!matches.length) return { hit: null, url };
  const ranked = matches.map((row) => classifyCensus(row, payload)).filter(Boolean);
  const point = ranked.find((h) => h.quality === 'point');
  const street = ranked.find((h) => h.quality === 'street');
  return { hit: point || street || ranked[0] || null, url, candidates: ranked };
}

/**
 * Future point-address provider hook.
 * Intentionally unimplemented: do not add ArcGIS or any keyed/paid geocoder here
 * without an explicit product decision. Return null so the chain falls through.
 */
export async function geocodePointAddressProvider(_payload, _opts = {}) {
  return null;
}

function acceptHit(hit, { allowStreet = false } = {}) {
  if (!hit || !hasCoords(hit)) return false;
  if (hit.quality === 'wrong-city') return false;
  if (hit.quality === 'street') return allowStreet;
  return hit.quality === 'point' || hit.quality === 'pin' || hit.quality === 'cache';
}

/**
 * Geocode one address through cache → Nominatim → Census → point-address hook.
 * `stop` may be a string address or a stop object; only the address is sent.
 */
export async function geocodeAddress(stopOrAddress, {
  geocodeCache = null,
  siblingStops = [],
  fetchImpl = null,
  signal = null,
  timeoutMs = ROUTE_PARAMS.geocodeTimeoutMs,
  allowStreetFallback = true,
  nominatimMinIntervalMs = ROUTE_PARAMS.nominatimMinIntervalMs,
  censusMinIntervalMs = ROUTE_PARAMS.censusMinIntervalMs,
  backoffMs = ROUTE_PARAMS.geocodeBackoffMs,
  enableCensus = ROUTE_PARAMS.censusGeocoderEnabled
} = {}) {
  const payload = addressOnlyPayload(stopOrAddress, siblingStops);
  if (!payload.query && !payload.street) return null;
  const cached = cacheLookup(geocodeCache, payload.cacheKey, typeof stopOrAddress === 'string' ? stopOrAddress : stopOrAddress && stopOrAddress.address);
  if (cached) {
    return {
      lat: cached.lat,
      lng: cached.lng,
      fromCache: true,
      quality: cached.quality || 'cache',
      side: cached.side || null,
      needsPin: cached.quality === 'street',
      payload
    };
  }

  const opts = { fetchImpl, signal, timeoutMs, nominatimMinIntervalMs, censusMinIntervalMs, backoffMs, enableCensus };
  let streetFallback = null;

  const nom = await geocodeNominatimStructured(payload, opts);
  if (acceptHit(nom.hit)) {
    cacheStore(geocodeCache, payload.cacheKey, nom.hit);
    return { ...nom.hit, fromCache: false, provider: 'nominatim', needsPin: false, payload, requestUrl: nom.url };
  }
  if (nom.hit && nom.hit.quality === 'street') streetFallback = { ...nom.hit, provider: 'nominatim', requestUrl: nom.url };
  if (nom.hit && nom.hit.quality === 'wrong-city') streetFallback = streetFallback || { ...nom.hit, provider: 'nominatim', requestUrl: nom.url };

  // Census stays off in the app runtime (CORS). Nominatim 429/5xx retries once,
  // then the stop is flagged for a pin instead of calling Census from the phone.
  const census = censusGeocoderEnabled(opts) ? await geocodeCensusAddress(payload, opts) : { hit: null, url: '', disabled: true };
  if (acceptHit(census.hit)) {
    cacheStore(geocodeCache, payload.cacheKey, census.hit);
    return { ...census.hit, fromCache: false, provider: 'census', needsPin: false, payload, requestUrl: census.url };
  }
  if (census.hit && census.hit.quality === 'street') streetFallback = streetFallback || { ...census.hit, provider: 'census', requestUrl: census.url };

  const point = await geocodePointAddressProvider(payload, opts);
  if (acceptHit(point)) {
    cacheStore(geocodeCache, payload.cacheKey, point);
    return { ...point, fromCache: false, provider: 'point-address', needsPin: false, payload };
  }

  if (allowStreetFallback && streetFallback && hasCoords(streetFallback) && streetFallback.quality !== 'wrong-city') {
    cacheStore(geocodeCache, payload.cacheKey, streetFallback);
    return { ...streetFallback, fromCache: false, needsPin: true, payload };
  }
  return { hit: null, quality: 'failed', needsPin: true, payload, requestUrl: (nom && nom.url) || (census && census.url) || '' };
}

export function rejectStreetOutlier(hit, siblings, maxMeters = ROUTE_PARAMS.outlierStreetM) {
  if (!hit || !hasCoords(hit) || !Array.isArray(siblings) || !siblings.length) return hit;
  const withC = siblings.filter(hasCoords);
  if (!withC.length) return hit;
  const nearest = Math.min(...withC.map((s) => haversineMeters(hit, s)));
  if (nearest > maxMeters) {
    return { ...hit, quality: 'outlier', needsPin: true, rejected: true };
  }
  return hit;
}

export function haversineMeters(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export { NOMINATIM_URL, CENSUS_URL, NOMINATIM_UA };
