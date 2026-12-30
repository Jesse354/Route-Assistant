// Snapshot of src/optimize.js at 051962d for the Dec 29 regression.
// The 1050ms Nominatim delay is skipped so the unit test stays fast; routing logic is unchanged.
// Route ordering: Real road driving-time optimization (OpenStreetMap Nominatim + OSRM)
// with instant offline fallback (nearest-neighbor + 2-opt on coordinates, or street clustering).

const SUFFIX = {
  street: 'st', st: 'st', avenue: 'ave', ave: 'ave', av: 'ave', road: 'rd', rd: 'rd', drive: 'dr', dr: 'dr',
  lane: 'ln', ln: 'ln', boulevard: 'blvd', blvd: 'blvd', court: 'ct', ct: 'ct', way: 'way', place: 'pl', pl: 'pl',
  circle: 'cir', cir: 'cir', highway: 'hwy', hwy: 'hwy', parkway: 'pkwy', pkwy: 'pkwy', terrace: 'ter', ter: 'ter'
};
const DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'north', 'south', 'east', 'west']);

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const OSRM_TABLE_URL = 'https://router.project-osrm.org/table/v1/driving/';

export function hasCoords(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
}

export function distanceKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Split "123 N Oak St Apt 2" into { num, street }. */
export function parseAddress(address) {
  const raw = String(address || '').split(',')[0].trim().toLowerCase();
  const m = raw.match(/^(\d+)\s*[a-z]?\s+(.*)$/);
  const num = m ? parseInt(m[1], 10) : null;
  let street = (m ? m[2] : raw)
    .replace(/\b(apt|apartment|suite|ste|unit|#)\b.*$/, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => SUFFIX[w] || w);
  street = street.filter((w, i) => !(i === 0 && DIRECTIONS.has(w)));
  return { num, street: street.join(' ') };
}

export function pathLengthKm(points, start, end) {
  let total = 0;
  let prev = hasCoords(start) ? start : null;
  for (const p of points) {
    if (prev && hasCoords(p)) total += distanceKm(prev, p);
    if (hasCoords(p)) prev = p;
  }
  if (prev && hasCoords(end)) total += distanceKm(prev, end);
  return total;
}

/** Nearest-neighbor tour + 2-opt. Stops without coordinates are street-clustered at the end. */
export function nearestNeighbor(stops, start, end) {
  const withC = stops.filter(hasCoords);
  const without = stops.filter((s) => !hasCoords(s));
  const remaining = withC.slice();
  const route = [];
  let cur = hasCoords(start) ? start : null;
  if (!cur && remaining.length) {
    const c = {
      lat: remaining.reduce((a, s) => a + s.lat, 0) / remaining.length,
      lng: remaining.reduce((a, s) => a + s.lng, 0) / remaining.length
    };
    remaining.sort((a, b) => distanceKm(c, b) - distanceKm(c, a));
    route.push(remaining.shift());
    cur = route[0];
  }
  while (remaining.length) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = distanceKm(cur, remaining[i]);
      if (d < bestD) { bestD = d; best = i; }
    }
    const next = remaining.splice(best, 1)[0];
    route.push(next);
    cur = next;
  }
  let ordered = twoOpt(route, start, end);
  if (hasCoords(end) && !hasCoords(start)) {
    const rev = ordered.slice().reverse();
    if (pathLengthKm(rev, start, end) < pathLengthKm(ordered, start, end)) ordered = rev;
  }
  const clusteredWithout = without.length > 1 ? clusterByStreet(without) : without;
  return ordered.concat(clusteredWithout);
}

/** 2-opt improvement pass (cheap for daily routes of a few dozen stops). */
export function twoOpt(route, start, end) {
  let best = route.slice();
  if (best.length < 4) return best;
  let bestLen = pathLengthKm(best, start, end);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = best.slice(0, i).concat(best.slice(i, k + 1).reverse(), best.slice(k + 1));
        const len = pathLengthKm(cand, start, end);
        if (len + 1e-9 < bestLen) { best = cand; bestLen = len; improved = true; }
      }
    }
  }
  return best;
}

/**
 * Offline fallback: group stops by street, order streets by first appearance in the
 * current list, and walk each street in house-number order (alternating direction per street).
 */
export function clusterByStreet(stops) {
  const groups = new Map();
  stops.forEach((s, idx) => {
    const { street } = parseAddress(s.address);
    const key = street || ('~' + idx);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });
  const out = [];
  let flip = false;
  for (const list of groups.values()) {
    const sorted = list.slice().sort((a, b) => {
      const na = parseAddress(a.address).num;
      const nb = parseAddress(b.address).num;
      if (na == null && nb == null) return 0;
      if (na == null) return 1;
      if (nb == null) return -1;
      return na - nb;
    });
    if (flip) sorted.reverse();
    if (sorted.length > 1) flip = !flip;
    out.push(...sorted);
  }
  return out;
}

/**
 * Synchronous offline optimizer with pending-only guard:
 * completed / attempted / skipped stops stay fixed at the front in their current order,
 * and only pending stops are reordered (anchored from the last completed stop if mid-route).
 */
export function optimizePendingStops(stops, start = null, end = null) {
  const finished = stops.filter((s) => s.status !== 'pending');
  const pending = stops.filter((s) => s.status === 'pending');
  if (pending.length <= 1) {
    return { stops: stops.slice(), mode: 'unchanged', mappedCount: pending.filter(hasCoords).length, unmappedCount: pending.filter((s) => !hasCoords(s)).length };
  }
  const lastWorked = [...finished].reverse().find(hasCoords);
  const effectiveStart = lastWorked || (hasCoords(start) ? start : null);
  const effectiveEnd = hasCoords(end) ? end : null;

  const mappedCount = pending.filter(hasCoords).length;
  const unmappedCount = pending.length - mappedCount;
  let orderedPending;
  let mode;
  if (mappedCount >= 2) {
    orderedPending = nearestNeighbor(pending, effectiveStart, effectiveEnd);
    mode = 'coords';
  } else {
    orderedPending = clusterByStreet(pending);
    mode = 'street';
  }
  return {
    stops: finished.concat(orderedPending),
    mode,
    mappedCount,
    unmappedCount
  };
}

// ---------------- Real Road Optimization (Nominatim + OSRM) ----------------
function normAddrKey(addr) {
  return String(addr || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => { clearTimeout(id); reject(new Error('Aborted')); }, { once: true });
    }
  });
}

/** Geocode one address via free OpenStreetMap Nominatim (respects cache). */
export async function geocodeAddressNominatim(address, { geocodeCache = null, signal = null, timeoutMs = 6000 } = {}) {
  const clean = String(address || '').trim();
  if (!clean) return null;
  const key = normAddrKey(clean);
  if (geocodeCache && geocodeCache[key] && hasCoords(geocodeCache[key])) {
    return { lat: geocodeCache[key].lat, lng: geocodeCache[key].lng, fromCache: true };
  }
  if (typeof fetch !== 'function') return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

  try {
    const url = `${NOMINATIM_URL}?format=json&limit=1&q=${encodeURIComponent(clean)}`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) return null;
    const lat = Number(rows[0].lat);
    const lng = Number(rows[0].lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (geocodeCache) geocodeCache[key] = { lat, lng, at: Date.now() };
    return { lat, lng, fromCache: false };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch real road driving duration (seconds) & distance (meters) matrix from public OSRM. */
export async function fetchOsrmTable(points, { signal = null, timeoutMs = 9000 } = {}) {
  if (typeof fetch !== 'function' || !Array.isArray(points) || points.length < 2) return null;
  const coordStr = points.map((p) => `${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}`).join(';');
  const url = `${OSRM_TABLE_URL}${coordStr}?annotations=duration,distance`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const json = await res.json();
    if (json.code !== 'Ok' || !Array.isArray(json.durations)) return null;
    return { durations: json.durations, distances: json.distances || null };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function matrixCost(order, durations, startIdx, endIdx) {
  let total = 0;
  let prev = startIdx;
  for (const idx of order) {
    if (prev != null) {
      const w = durations[prev] && durations[prev][idx];
      total += Number.isFinite(w) ? w : 1e7;
    }
    prev = idx;
  }
  if (prev != null && endIdx != null) {
    const w = durations[prev] && durations[prev][endIdx];
    total += Number.isFinite(w) ? w : 1e7;
  }
  return total;
}

/** Solve driving-time TSP on an OSRM duration matrix with nearest-neighbor + 2-opt. */
export function solveDurationMatrix(stopIndices, durations, startIdx = null, endIdx = null) {
  const remaining = stopIndices.slice();
  const route = [];
  let cur = startIdx;
  if (cur == null && remaining.length) {
    route.push(remaining.shift());
    cur = route[0];
  }
  while (remaining.length) {
    let bestI = 0;
    let bestW = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const w = durations[cur] && durations[cur][remaining[i]];
      const val = Number.isFinite(w) ? w : 1e7;
      if (val < bestW) { bestW = val; bestI = i; }
    }
    const next = remaining.splice(bestI, 1)[0];
    route.push(next);
    cur = next;
  }
  // 2-opt pass on driving duration matrix (handles asymmetric one-way roads accurately).
  let best = route.slice();
  let bestCost = matrixCost(best, durations, startIdx, endIdx);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 60 && best.length >= 3) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = best.slice(0, i).concat(best.slice(i, k + 1).reverse(), best.slice(k + 1));
        const c = matrixCost(cand, durations, startIdx, endIdx);
        if (c + 0.5 < bestCost) {
          best = cand;
          bestCost = c;
          improved = true;
        }
      }
    }
  }
  return { order: best, durationSec: bestCost };
}

/**
 * Full async real-road optimizer:
 * 1. Keeps completed/attempted/skipped stops untouched at the front.
 * 2. Geocodes unmapped pending stops + depots via Nominatim (using cache first).
 * 3. Optimizes pending stops by OSRM real driving time (with 2-opt).
 * 4. Automatically falls back to offline coords / street clustering if offline or API fails.
 */
export async function optimizeRoadRoute(stops, start = null, end = null, {
  geocodeCache = null,
  onProgress = null,
  signal = null,
  maxNetworkGeocodes = 35
} = {}) {
  const finished = stops.filter((s) => s.status !== 'pending');
  const pending = stops.filter((s) => s.status === 'pending');
  if (pending.length <= 1) {
    return { stops: stops.slice(), mode: 'unchanged', durationSec: null, distanceMeters: null, geocodedCount: 0, unmappedCount: 0 };
  }

  const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  if (!online) {
    const fb = optimizePendingStops(stops, start, end);
    return { ...fb, durationSec: null, distanceMeters: null, geocodedCount: 0 };
  }

  let geocodedCount = 0;
  let networkCalls = 0;

  async function ensureCoords(obj) {
    if (!obj) return null;
    if (hasCoords(obj)) return obj;
    if (!obj.address || networkCalls >= maxNetworkGeocodes) return obj;
    const hit = await geocodeAddressNominatim(obj.address, { geocodeCache, signal });
    if (hit) {
      obj.lat = hit.lat;
      obj.lng = hit.lng;
      geocodedCount++;
      if (!hit.fromCache) {
        networkCalls++;
        if (networkCalls < maxNetworkGeocodes) {
          try { await sleep(0, signal); } catch (_) { return obj; }
        }
      }
    }
    return obj;
  }

  const lastWorked = [...finished].reverse().find(hasCoords);
  let effectiveStart = lastWorked || (start && (hasCoords(start) || start.address) ? { ...start } : null);
  let effectiveEnd = end && (hasCoords(end) || end.address) ? { ...end } : null;

  if (effectiveStart && !hasCoords(effectiveStart)) await ensureCoords(effectiveStart);
  if (effectiveEnd && !hasCoords(effectiveEnd)) await ensureCoords(effectiveEnd);

  for (let i = 0; i < pending.length; i++) {
    if (signal && signal.aborted) break;
    if (!hasCoords(pending[i]) && pending[i].address) {
      if (onProgress) onProgress({ stage: 'geocode', current: i + 1, total: pending.length });
      await ensureCoords(pending[i]);
    }
  }

  const mapped = pending.filter(hasCoords);
  const unmapped = pending.filter((s) => !hasCoords(s));

  if (mapped.length >= 2 && mapped.length <= 95) {
    if (onProgress) onProgress({ stage: 'routing', current: mapped.length, total: mapped.length });
    const points = [];
    let startIdx = null;
    let endIdx = null;
    if (hasCoords(effectiveStart)) { startIdx = points.length; points.push(effectiveStart); }
    const stopIndices = [];
    for (const s of mapped) { stopIndices.push(points.length); points.push(s); }
    if (hasCoords(effectiveEnd)) { endIdx = points.length; points.push(effectiveEnd); }

    const table = await fetchOsrmTable(points, { signal });
    if (table && table.durations) {
      const { order, durationSec } = solveDurationMatrix(stopIndices, table.durations, startIdx, endIdx);
      let distanceMeters = null;
      if (table.distances) {
        distanceMeters = matrixCost(order, table.distances, startIdx, endIdx);
      }
      const orderedMapped = order.map((ptIdx) => points[ptIdx]);
      const clusteredUnmapped = unmapped.length > 1 ? clusterByStreet(unmapped) : unmapped;
      return {
        stops: finished.concat(orderedMapped, clusteredUnmapped),
        mode: 'osrm',
        durationSec: Number.isFinite(durationSec) && durationSec < 1e6 ? Math.round(durationSec) : null,
        distanceMeters: Number.isFinite(distanceMeters) && distanceMeters < 1e7 ? Math.round(distanceMeters) : null,
        geocodedCount,
        unmappedCount: unmapped.length
      };
    }
  }

  // Fallback to offline Haversine / street clustering if OSRM unavailable or <2 mapped stops
  const fb = optimizePendingStops(stops, effectiveStart, effectiveEnd);
  return {
    ...fb,
    durationSec: null,
    distanceMeters: null,
    geocodedCount
  };
}
