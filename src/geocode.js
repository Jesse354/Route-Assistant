// Address-only geocoding: saved pin is handled by the caller, then cache,
// then Nominatim (structured). Census Exact upgrades run through the Worker
// only after Nominatim misses or returns below house level. Direct Census
// stays disabled. Requests send street / city / state / ZIP only.

import { ROUTE_PARAMS } from './routeParams.js';
import { AI_PROXY_BASE } from './aiClient.js';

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
const CENSUS_WORKER_URL = AI_PROXY_BASE + '/geocode/census';
const NOMINATIM_UA = 'Route-Assistant/2.12 (offline-first delivery PWA; address geocoding only)';

export function hasCoords(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
}

function collapse(text) {
  return String(text || '').toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripBracketNotes(text) {
  return String(text || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

function trailingStateZip(text) {
  const m = String(text || '').trim().match(/^(.*?)(?:[,\s]+)?\b([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/i);
  if (!m) return null;
  const state = m[2].toUpperCase();
  // Street suffixes such as ST/RD are not states when they sit at the end.
  if (SUFFIX_VALUES.has(state) || SUFFIX[state.toLowerCase()]) return null;
  return { head: m[1].trim(), state, zip: m[3].slice(0, 5) };
}

function extractCityStateZip(raw) {
  // Bracket spans are notes, not locality. Never treat them as city/state/ZIP.
  const text = stripBracketNotes(raw);
  if (!text.includes(',')) {
    const trailing = trailingStateZip(text);
    if (trailing) return { city: '', state: trailing.state, zip: trailing.zip };
  }
  const tail = text.includes(',') ? text.slice(text.indexOf(',') + 1) : '';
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

function isSuffixToken(token) {
  const upper = String(token || '').toUpperCase();
  return !!(SUFFIX[upper.toLowerCase()] || SUFFIX_VALUES.has(upper));
}

function isUnitWord(token) {
  const upper = String(token || '').toUpperCase();
  return /^(?:APT|APARTMENT|STE|SUITE|UNIT|BLDG|BUILDING|FL|FLOOR|#)$/.test(upper) || /^#[A-Z0-9-]+$/.test(upper);
}

function isUnitValue(token) {
  const upper = String(token || '').toUpperCase();
  if (!upper) return false;
  if (/^#[A-Z0-9-]+$/.test(upper)) return true;
  if (/^[A-Z]$/.test(upper)) return true;
  if (/\d/.test(upper)) return true;
  return false;
}

function isRouteNumber(token) {
  return /^\d+[A-Z]?$/.test(String(token || '').toUpperCase());
}

function looksLikeCityToken(token) {
  const upper = String(token || '').toUpperCase();
  if (!upper) return false;
  if (isSuffixToken(upper) || DIRECTIONS.has(upper) || isUnitWord(upper) || isRouteNumber(upper)) return false;
  if (/^\d{5}(?:-\d{4})?$/.test(upper)) return false;
  return /[A-Z]/.test(upper);
}

function consumeHighwayTail(tokens, start) {
  let i = start;
  if (i < tokens.length && isRouteNumber(tokens[i])) i += 1;
  else if (
    i < tokens.length &&
    tokens[i].length <= 3 &&
    looksLikeCityToken(tokens[i]) === false &&
    i + 1 < tokens.length &&
    DIRECTIONS.has(tokens[i + 1])
  ) {
    i += 1;
  } else if (
    i < tokens.length &&
    /^[A-Z0-9]{1,3}$/.test(tokens[i]) &&
    i + 1 < tokens.length &&
    (DIRECTIONS.has(tokens[i + 1]) || isRouteNumber(tokens[i + 1]))
  ) {
    i += 1;
  }
  if (i < tokens.length && DIRECTIONS.has(tokens[i])) i += 1;
  return i;
}

function consumeUnits(tokens, start) {
  let i = start;
  while (i < tokens.length && isUnitWord(tokens[i])) {
    const token = String(tokens[i] || '').toUpperCase();
    i += 1;
    // `#4` / `#B` already include the value. Other unit words take a following
    // single letter, digit-bearing id, or `#`-prefixed token.
    if (/^#[A-Z0-9-]+$/.test(token)) continue;
    if (i < tokens.length && isUnitValue(tokens[i])) i += 1;
  }
  return i;
}

function cityTokensAfter(tokens, start) {
  const i = consumeUnits(tokens, start);
  const city = tokens.slice(i);
  if (!city.length) return [];
  if (city.every((tok) => isUnitWord(tok) || isRouteNumber(tok) || DIRECTIONS.has(tok) || isSuffixToken(tok))) return [];
  if (!city.some(looksLikeCityToken)) return [];
  return city;
}

/**
 * When the comma tail is only state + ZIP, peel the glued-on town from the
 * street line. Split after the last street suffix so SAMPLETOWN HWY keeps the
 * town-named street and drops only the trailing city. No town gazetteer.
 */
function peelTownFromStreetLine(streetLine) {
  const collapsed = collapse(streetLine);
  if (!collapsed) return { street: '', city: '' };
  const tokens = collapsed.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return { street: collapsed, city: '' };

  const po = collapsed.match(/^(?:P O BOX|PO BOX|POST OFFICE BOX)\s+(\d+[A-Z]?)\s+(.+)$/);
  if (po && po[2] && po[2].split(/\s+/).some(looksLikeCityToken)) {
    return { street: 'PO BOX ' + po[1], city: po[2] };
  }

  let houseOffset = 0;
  if (/^\d+$/.test(tokens[0])) houseOffset = 1;
  if (houseOffset < tokens.length && DIRECTIONS.has(tokens[houseOffset])) houseOffset += 1;

  for (let i = tokens.length - 1; i >= houseOffset; i--) {
    if (!isSuffixToken(tokens[i])) continue;
    let after = i + 1;
    const suf = SUFFIX[tokens[i].toLowerCase()] || tokens[i];
    if (suf === 'HWY') after = consumeHighwayTail(tokens, after);
    else if (
      after < tokens.length &&
      /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(tokens[after]) &&
      after + 1 < tokens.length
    ) {
      // Abbreviated trailing direction stays on the street: OAK ST W SAMPLETOWN.
      // Full words such as NORTH start a multi-word town: BLVD NORTH SAMPLETOWN.
      after += 1;
    }
    const city = cityTokensAfter(tokens, after);
    if (city.length) {
      const streetTokens = tokens.slice(0, tokens.length - city.length);
      return { street: streetTokens.join(' '), city: city.join(' ') };
    }
  }

  const nameTok = tokens[houseOffset] || '';
  if (KNOWN_SUFFIX[nameTok] && houseOffset + 1 < tokens.length) {
    const city = cityTokensAfter(tokens, houseOffset + 1);
    if (city.length) {
      return { street: tokens.slice(0, tokens.length - city.length).join(' '), city: city.join(' ') };
    }
  }

  // Suffix-less fallback: last token as the town when a house number and state/ZIP
  // are present. Multi-word suffix-less towns keep only the last word as city.
  if (/^\d+$/.test(tokens[0]) && tokens.length >= 3) {
    const last = tokens[tokens.length - 1];
    if (looksLikeCityToken(last)) {
      return { street: tokens.slice(0, -1).join(' '), city: last };
    }
  }

  return { street: collapsed, city: '' };
}

function streetLineForParse(raw) {
  const text = stripBracketNotes(raw);
  if (text.includes(',')) return text.split(',')[0].trim();
  return text
    .replace(/\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?\s*$/i, '')
    .replace(/\s+\d{5}(?:-\d{4})?\s*$/i, '')
    .trim();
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
  // Keep a spaced directional such as W in `300 W CENTER ST`. Only an attached
  // house letter (`12A MAIN ST`) is consumed with the number.
  const m = cleaned.match(/^(\d+)([A-Z])?\s+(.*)$/);
  const num = m ? parseInt(m[1], 10) : null;
  let tokens = (m ? m[3] : cleaned).split(/\s+/).filter(Boolean);
  let direction = '';
  let postDirection = '';
  if (tokens.length && DIRECTIONS.has(tokens[0])) {
    direction = tokens[0];
    tokens = tokens.slice(1);
  }
  if (tokens.length > 1 && /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(tokens[tokens.length - 1])) {
    postDirection = tokens[tokens.length - 1];
    tokens = tokens.slice(0, -1);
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
  return { num, direction, postDirection, name, suffix, streetLine: cleaned };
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
  const cleaned = stripBracketNotes(raw);
  let streetRaw = cleaned.split(',')[0].trim();
  const loc = extractCityStateZip(cleaned);
  let peeledCity = '';
  let peeledStreet = '';
  // Comma-separated city stays on the existing path. Peel only when the city
  // was glued to the street (no comma before the town).
  if (!loc.city && (loc.state || loc.zip)) {
    const line = streetLineForParse(raw);
    const peeled = peelTownFromStreetLine(line);
    if (peeled.city) {
      peeledCity = peeled.city;
      peeledStreet = peeled.street;
      streetRaw = peeled.street;
    } else if (!cleaned.includes(',')) {
      streetRaw = line;
    }
  }
  const split = splitHouseAndStreet(streetRaw);
  if (peeledStreet) split.streetLine = collapse(peeledStreet);
  return { ...split, ...loc, city: peeledCity || loc.city, raw };
}

export function normalizeAddressForGeocode(address, siblingStops = []) {
  const parsed = parseAddressParts(address);
  const suffix = inferStreetSuffix(parsed.name, parsed.suffix, siblingStops);
  const street = [parsed.num, parsed.direction, parsed.name, suffix, parsed.postDirection].filter((x) => x != null && x !== '').join(' ');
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
  // Keep direction so W CENTER ST and E CENTER ST stay different streets.
  return [parsed.direction, parsed.name, suffix, parsed.postDirection].filter(Boolean).join(' ').toLowerCase();
}

export function streetNameOnly(address) {
  return parseAddressParts(address).name.toLowerCase();
}

/** Direction + street + city. Used for outlier mates, not for grouping. */
export function streetIdentity(address) {
  const parsed = parseAddressParts(address);
  const suffix = parsed.suffix || KNOWN_SUFFIX[parsed.name] || '';
  return [parsed.direction, parsed.name, suffix, parsed.postDirection, parsed.city]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function sameStreetMates(addressA, addressB) {
  const cityA = parseAddressParts(addressA).city;
  const cityB = parseAddressParts(addressB).city;
  if (cityA && cityB) return streetIdentity(addressA) === streetIdentity(addressB);
  return streetNameOnly(addressA) === streetNameOnly(addressB);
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

function qualityRank(quality) {
  const value = String(quality || '').toLowerCase();
  if (value === 'pin') return 5;
  if (value === 'exact' || value === 'point') return 4;
  if (value === 'cache') return 3;
  if (value === 'street') return 2;
  if (value === 'approximate') return 1;
  return 0;
}

function cacheStore(cache, key, hit) {
  if (!cache || !key || !hit || !hasCoords(hit)) return;
  const existing = cache[key];
  if (existing && hasCoords(existing) && qualityRank(existing.quality) > qualityRank(hit.quality)) return;
  cache[key] = {
    lat: hit.lat,
    lng: hit.lng,
    at: Date.now(),
    quality: hit.quality || 'point',
    side: hit.side || null,
    city: hit.city || '',
    zip: hit.zip || '',
    censusChecked: hit.censusChecked === true
  };
}

function isWeakCacheQuality(quality) {
  const value = String(quality || '').toLowerCase();
  return value === 'street' || value === 'approximate';
}

function markCensusChecked(cache, key) {
  if (!cache || !key || !cache[key] || typeof cache[key] !== 'object') return;
  cache[key].censusChecked = true;
}

function cachedHitResult(cached, payload) {
  return {
    lat: cached.lat,
    lng: cached.lng,
    fromCache: true,
    quality: cached.quality || 'cache',
    side: cached.side || null,
    needsPin: cachedNeedsPin(cached.quality),
    payload
  };
}

function cachedNeedsPin(quality) {
  const value = String(quality || '').toLowerCase();
  return value === 'street' || value === 'approximate' || value === 'outlier' || value === 'wrong-city';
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
    const minGap = Math.max(0, intervalMs);
    // setTimeout can fire about 1 ms early relative to Date.now(). Re-check and
    // wait out any shortfall so the minimum spacing always holds.
    let wait = Math.max(0, (queue.lastAt || 0) + minGap - Date.now());
    while (wait > 0) {
      await sleep(wait, signal);
      wait = Math.max(0, (queue.lastAt || 0) + minGap - Date.now());
    }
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

async function fetchJson(url, { fetchImpl, signal, timeoutMs, headers, method = 'GET', body = undefined }) {
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) return { ok: false, status: 0, json: null, retryable: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  try {
    const res = await fetchFn(url, { method, body, signal: ctrl.signal, headers });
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
    headers: opts.headers,
    method: opts.method || 'GET',
    body: opts.body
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
  const fetched = await fetchWithBackoff(url, { ...opts, headers: nominatimHeaders(), retryHttp: true, method: 'GET' }, nominatimQueue, interval);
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

export function censusWorkerEnabled(opts = {}) {
  if (typeof opts.enableCensusWorker === 'boolean') return opts.enableCensusWorker;
  return ROUTE_PARAMS.censusWorkerEnabled === true;
}

function censusPayloadBody(payload) {
  return {
    street: String(payload.street || ''),
    city: String(payload.city || ''),
    state: String(payload.state || ''),
    zip: String(payload.zip || '').slice(0, 5)
  };
}

function parseCensusMatchedLocality(matchedAddress) {
  const text = String(matchedAddress || '').trim();
  const zipMatch = text.match(/\b(\d{5})(?:-\d{4})?\b/);
  const zip = zipMatch ? zipMatch[1] : '';
  const stateMatch = text.match(/\b([A-Z]{2})\b(?:\s*,?\s*\d{5}(?:-\d{4})?)?\s*$/i);
  const state = stateMatch ? stateMatch[1].toUpperCase() : '';
  let city = '';
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 3) city = collapse(parts[parts.length - 3]);
  else if (parts.length === 2) city = collapse(parts[1].replace(/\b[A-Z]{2}\b/i, ' ').replace(/\b\d{5}(?:-\d{4})?\b/, ''));
  return { city, state, zip };
}

function censusLocalityOk(payload, gotCity, gotZip) {
  const expectedCity = collapse(payload && payload.city);
  const city = collapse(gotCity);
  if (expectedCity) {
    if (!city) return false;
    return expectedCity === city || expectedCity.includes(city) || city.includes(expectedCity);
  }
  if (!payload || !payload.zip) return true;
  if (!gotZip) return true;
  return String(payload.zip) === String(gotZip).slice(0, 5);
}

function classifyCensusWorkerHit(json, payload) {
  if (!json || typeof json !== 'object' || json.match === false) return null;
  const lat = Number(json.lat);
  const lng = Number(json.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const quality = String(json.quality || '').toLowerCase();
  if (quality !== 'exact' && quality !== 'approximate') return null;
  const matchedAddress = String(json.matchedAddress || '');
  const fallback = parseCensusMatchedLocality(matchedAddress);
  const city = String(json.city || fallback.city || '');
  const zip = String(json.zip || fallback.zip || '');
  const cityOk = censusLocalityOk(payload, city, zip);
  if (!cityOk) {
    return {
      lat,
      lng,
      quality: 'wrong-city',
      city,
      zip,
      side: null,
      house: quality === 'exact',
      display: matchedAddress
    };
  }
  return {
    lat,
    lng,
    quality,
    city,
    zip,
    side: null,
    house: quality === 'exact',
    display: matchedAddress
  };
}

/**
 * Direct US Census provider. Disabled at runtime because the public endpoint
 * sends no Access-Control-Allow-Origin header. The Worker route is the live path.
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

export async function geocodeCensusViaWorker(payload, opts = {}) {
  if (!censusWorkerEnabled(opts)) return { hit: null, url: '', disabled: true };
  if (!payload || !payload.street) return { hit: null, url: CENSUS_WORKER_URL };
  const body = censusPayloadBody(payload);
  const interval = Number.isFinite(opts.censusMinIntervalMs) ? opts.censusMinIntervalMs : ROUTE_PARAMS.censusMinIntervalMs;
  const timeoutMs = Number.isFinite(opts.censusWorkerTimeoutMs)
    ? opts.censusWorkerTimeoutMs
    : (opts.timeoutMs && opts.timeoutMs > ROUTE_PARAMS.censusWorkerTimeoutMs ? opts.timeoutMs : ROUTE_PARAMS.censusWorkerTimeoutMs);
  const fetched = await fetchWithBackoff(CENSUS_WORKER_URL, {
    ...opts,
    timeoutMs,
    method: 'POST',
    body: JSON.stringify(body),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    retryHttp: false
  }, censusQueue, interval);
  if (!fetched.ok) {
    return {
      hit: null,
      url: CENSUS_WORKER_URL,
      blocked: !!fetched.retryable,
      status: fetched.status,
      definitive: false
    };
  }
  return {
    hit: classifyCensusWorkerHit(fetched.json, payload),
    url: CENSUS_WORKER_URL,
    definitive: true,
    status: fetched.status
  };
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
  return hit.quality === 'point' || hit.quality === 'exact' || hit.quality === 'pin' || hit.quality === 'cache';
}

/**
 * Geocode one address through cache → Nominatim → Census Worker → point-address hook.
 * Census runs only when Nominatim misses or returns below house level.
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
  censusWorkerTimeoutMs = ROUTE_PARAMS.censusWorkerTimeoutMs,
  backoffMs = ROUTE_PARAMS.geocodeBackoffMs,
  enableCensus = ROUTE_PARAMS.censusGeocoderEnabled,
  enableCensusWorker = ROUTE_PARAMS.censusWorkerEnabled
} = {}) {
  const payload = addressOnlyPayload(stopOrAddress, siblingStops);
  if (!payload.query && !payload.street) return null;
  const cached = cacheLookup(geocodeCache, payload.cacheKey, typeof stopOrAddress === 'string' ? stopOrAddress : stopOrAddress && stopOrAddress.address);
  const opts = {
    fetchImpl,
    signal,
    timeoutMs,
    nominatimMinIntervalMs,
    censusMinIntervalMs,
    censusWorkerTimeoutMs,
    backoffMs,
    enableCensus,
    enableCensusWorker
  };
  if (cached) {
    const weak = isWeakCacheQuality(cached.quality);
    if (weak && censusWorkerEnabled(opts) && cached.censusChecked !== true) {
      const census = await geocodeCensusViaWorker(payload, opts);
      if (census.hit && census.hit.quality === 'exact' && acceptHit(census.hit)) {
        cacheStore(geocodeCache, payload.cacheKey, { ...census.hit, censusChecked: true });
        return { ...census.hit, fromCache: false, provider: 'census', needsPin: false, payload, requestUrl: census.url };
      }
      if (census.definitive) cached.censusChecked = true;
    }
    return cachedHitResult(cached, payload);
  }

  let streetFallback = null;

  const nom = await geocodeNominatimStructured(payload, opts);
  if (acceptHit(nom.hit)) {
    cacheStore(geocodeCache, payload.cacheKey, nom.hit);
    return { ...nom.hit, fromCache: false, provider: 'nominatim', needsPin: false, payload, requestUrl: nom.url };
  }
  if (nom.hit && nom.hit.quality === 'street') streetFallback = { ...nom.hit, provider: 'nominatim', requestUrl: nom.url };
  if (nom.hit && nom.hit.quality === 'wrong-city') streetFallback = streetFallback || { ...nom.hit, provider: 'nominatim', requestUrl: nom.url };

  // Direct Census stays off (CORS). After a Nominatim miss or below-house-level
  // hit, ask the Worker. Exact upgrades the stop. Non_Exact, city/ZIP mismatch,
  // Worker errors, and offline failures fall through without replacing Nominatim.
  let census = { hit: null, url: '', disabled: true };
  if (censusWorkerEnabled(opts)) {
    census = await geocodeCensusViaWorker(payload, opts);
  } else if (censusGeocoderEnabled(opts)) {
    census = await geocodeCensusAddress(payload, opts);
  }
  if (census.hit && census.hit.quality === 'exact' && acceptHit(census.hit)) {
    cacheStore(geocodeCache, payload.cacheKey, { ...census.hit, censusChecked: true });
    return { ...census.hit, fromCache: false, provider: 'census', needsPin: false, payload, requestUrl: census.url };
  }

  const point = await geocodePointAddressProvider(payload, opts);
  if (acceptHit(point)) {
    cacheStore(geocodeCache, payload.cacheKey, point);
    return { ...point, fromCache: false, provider: 'point-address', needsPin: false, payload };
  }

  if (allowStreetFallback && streetFallback && hasCoords(streetFallback) && streetFallback.quality !== 'wrong-city') {
    cacheStore(geocodeCache, payload.cacheKey, {
      ...streetFallback,
      censusChecked: census.definitive === true
    });
    return { ...streetFallback, fromCache: false, needsPin: true, payload };
  }
  if (
    census.hit &&
    census.hit.quality === 'approximate' &&
    hasCoords(census.hit) &&
    census.hit.quality !== 'wrong-city'
  ) {
    cacheStore(geocodeCache, payload.cacheKey, { ...census.hit, censusChecked: census.definitive === true });
    return { ...census.hit, fromCache: false, provider: 'census', needsPin: true, payload, requestUrl: census.url };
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

export { NOMINATIM_URL, CENSUS_URL, CENSUS_WORKER_URL, NOMINATIM_UA };
