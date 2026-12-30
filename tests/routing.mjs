import assert from 'node:assert/strict';
import {
  AREAS,
  CLINIC_COORDS,
  DEPOT,
  OUTLIER_SOUTH,
  PRECOMPUTED,
  areaOf,
  backtrackingOrder,
  corridorStops,
  drivenStops,
  goodSweepOrder,
  kmToLatLng,
  pairDistance,
  pairDuration,
  routeLengthMeters,
  skippedStops
} from './fixtures/syntheticRoute.mjs';
import {
  geocodeAddress,
  normalizeAddressForGeocode,
  addressOnlyPayload,
  geocodeRequestContainsPrivateFields,
  resetGeocodeThrottles,
  geocodeThrottleStamps
} from '../src/geocode.js';
import { ROUTE_PARAMS } from '../src/routeParams.js';
import {
  groupSameSiteStops,
  leftArrivalPenaltyMeters,
  optimizePendingStops,
  optimizeRoadRoute,
  parseTimeWindows,
  planPendingRoute,
  unprotectedLeftPenaltyMeters
} from '../src/optimize.js';
import { optimizeRoadRoute as optimizeRoadRouteMain } from './legacy/optimize-051962d.mjs';
import { geocodePointAddressProvider } from '../src/geocode.js';
import { haversineMeters } from '../src/geocode.js';

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log('ok  ' + name);
    })
    .catch((err) => {
      console.error('FAIL  ' + name);
      throw err;
    });
}

function pendingDriven(overrides = {}) {
  return drivenStops().map((s) => ({ ...s, ...(overrides[s.id] || {}) }));
}

function plan(stops, extra = {}) {
  return optimizePendingStops(stops, DEPOT, DEPOT, {
    pairDistance,
    pairDuration,
    routeStartMinutes: 9 * 60 + 30,
    weekday: 2,
    routeDate: '2026-12-29',
    ...extra
  });
}

function ids(stops) {
  return stops.filter((s) => s.status === 'pending' || !s.status).map((s) => s.id);
}

function pendingIds(result) {
  return result.stops.filter((s) => s.status === 'pending').map((s) => s.id);
}

function adjacent(order, a, b) {
  const i = order.indexOf(a);
  const j = order.indexOf(b);
  return i >= 0 && j >= 0 && Math.abs(i - j) === 1;
}

function contiguous(order, group) {
  const idx = group.map((id) => order.indexOf(id)).filter((i) => i >= 0).sort((a, b) => a - b);
  if (idx.length !== group.length) return false;
  return idx[idx.length - 1] - idx[0] === idx.length - 1;
}

function areaRuns(orderStops) {
  const runs = [];
  for (const stop of orderStops) {
    const area = areaOf(stop);
    if (!runs.length || runs[runs.length - 1] !== area) runs.push(area);
  }
  return runs;
}

function jsonResponse(body) {
  return {
    ok: true,
    json: async () => body
  };
}

await check('1 same strip mall groups 101 MAIN ST with 100 MAIN D-1', () => {
  const stops = pendingDriven();
  const sites = groupSameSiteStops(stops.filter((s) => s.id === 'clinic' || s.id === 't3'));
  assert.equal(sites.length, 1);
  const order = pendingIds(plan(stops));
  assert.equal(adjacent(order, 'clinic', 't3'), true);
});

await check('2 same address with unit keeps 500 OAK RD and APT 9 adjacent', () => {
  const order = pendingIds(plan(pendingDriven()));
  assert.equal(adjacent(order, 't31', 't30'), true);
});

await check('3 missing suffix geocode lands next to 101 MAIN ST, not 2.4 km south', async () => {
  const clinic = CLINIC_COORDS;
  const outlier = OUTLIER_SOUTH;
  const fetchImpl = async (url) => {
    const text = decodeURIComponent(String(url).replace(/\+/g, ' '));
    if (text.includes('nominatim')) {
      if (/MAIN ST/i.test(text)) {
        return jsonResponse([{
          lat: String(clinic.lat),
          lon: String(clinic.lng),
          class: 'place',
          type: 'house',
          address: { house_number: '100', city: 'Sampletown', postcode: '00000' }
        }]);
      }
      return jsonResponse([{
        lat: String(outlier.lat),
        lon: String(outlier.lng),
        class: 'highway',
        type: 'residential',
        address: { city: 'Sampletown', postcode: '00000' }
      }]);
    }
    return jsonResponse({ result: { addressMatches: [] } });
  };
  const hit = await geocodeAddress('100 MAIN D-1, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    siblingStops: pendingDriven(),
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(Number.isFinite(hit.lat), true);
  assert.equal(haversineMeters(hit, clinic) <= 100, true);
  assert.equal(haversineMeters(hit, outlier) > 2000, true);
  const normalized = normalizeAddressForGeocode('100 MAIN D-1, SAMPLETOWN, ZZ 00000');
  assert.match(normalized.street, /MAIN ST/);
});

await check('3b 2.4 km street outlier is rejected or flagged when a same-street mate exists', async () => {
  const clinicStop = pendingDriven().find((s) => s.id === 'clinic');
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: String(OUTLIER_SOUTH.lat),
        lon: String(OUTLIER_SOUTH.lng),
        class: 'place',
        type: 'house',
        address: { house_number: '100', city: 'Sampletown', postcode: '00000' }
      }]);
    }
    return jsonResponse({ result: { addressMatches: [] } });
  };
  const stops = pendingDriven({ t3: { lat: undefined, lng: undefined } }).map((s) => {
    if (s.id === 't3') {
      const next = { ...s };
      delete next.lat;
      delete next.lng;
      return next;
    }
    return s;
  });
  const result = await optimizeRoadRoute(stops, DEPOT, DEPOT, {
    fetchImpl,
    pairDistance,
    pairDuration,
    rateLimitMs: 0,
    routeStartMinutes: 9 * 60 + 30,
    weekday: 2
  });
  const t3 = result.stops.find((s) => s.id === 't3');
  const far = t3 && Number.isFinite(t3.lat) ? haversineMeters(t3, clinicStop) > 2000 : true;
  assert.equal(t3.needsPin === true || far === false, true);
  if (Number.isFinite(t3.lat) && haversineMeters(t3, clinicStop) > 2000) {
    assert.equal(t3.needsPin, true);
  }
});

await check('4 geocode failure places T14 and T16 inside Cluster M and flags them', () => {
  const stops = pendingDriven().map((s) => {
    if (s.id === 't14' || s.id === 't16') {
      const next = { ...s };
      delete next.lat;
      delete next.lng;
      return next;
    }
    return s;
  });
  const result = plan(stops);
  const order = pendingIds(result);
  assert.equal(contiguous(order, AREAS.clusterM.filter((id) => order.includes(id))), true);
  const t14 = result.stops.find((s) => s.id === 't14');
  const t16 = result.stops.find((s) => s.id === 't16');
  assert.equal(t14.needsPin, true);
  assert.equal(t16.needsPin, true);
  assert.notEqual(order[order.length - 1], 't14');
  assert.notEqual(order[order.length - 1], 't16');
  const mIdx = AREAS.clusterM.map((id) => order.indexOf(id)).filter((i) => i >= 0);
  const t14i = order.indexOf('t14');
  const t16i = order.indexOf('t16');
  assert.equal(t14i >= Math.min(...mIdx) && t14i <= Math.max(...mIdx), true);
  assert.equal(t16i >= Math.min(...mIdx) && t16i <= Math.max(...mIdx), true);
});

await check('5 Cluster M stops stay in one contiguous run', () => {
  const order = pendingIds(plan(pendingDriven()));
  assert.equal(contiguous(order, AREAS.clusterM), true);
});

await check('6 Cluster S stops stay contiguous', () => {
  const order = pendingIds(plan(pendingDriven()));
  assert.equal(contiguous(order, AREAS.clusterS), true);
});

await check('7 each neighborhood cluster appears once', () => {
  const result = plan(pendingDriven());
  const pending = result.stops.filter((s) => s.status === 'pending');
  const runs = areaRuns(pending);
  const unique = new Set(runs);
  assert.equal(runs.length, unique.size);
  for (const area of Object.keys(AREAS)) {
    assert.equal(runs.filter((r) => r === area).length, 1);
  }
});

await check('8 plant pocket is not split between start and end', () => {
  const order = pendingIds(plan(pendingDriven()));
  const plantIdx = AREAS.plant.map((id) => order.indexOf(id)).sort((a, b) => a - b);
  const span = plantIdx[plantIdx.length - 1] - plantIdx[0];
  assert.equal(span, plantIdx.length - 1);
  const atStart = plantIdx[0] === 0;
  const atEnd = plantIdx[plantIdx.length - 1] === order.length - 1;
  assert.equal(atStart || atEnd, true);
});

await check('9 duplicate T11 is kept once', () => {
  const stops = pendingDriven();
  const t11 = stops.find((s) => s.id === 't11');
  stops.push({ ...t11, id: 't11-dup' });
  const order = pendingIds(plan(stops));
  assert.equal(order.filter((id) => id === 't11' || id === 't11-dup').length, 1);
});

await check('10 skipped stop does not become the start anchor', () => {
  const skipped = skippedStops().find((s) => s.id === 't27');
  const stops = [skipped].concat(pendingDriven());
  const result = plan(stops);
  assert.equal(result.stops[0].id, 't27');
  const firstPending = result.stops.find((s) => s.status === 'pending');
  const fromSkip = haversineMeters(skipped, firstPending);
  const fromDepot = haversineMeters(DEPOT, firstPending);
  assert.equal(fromDepot < fromSkip, true);
  assert.equal(AREAS.plant.includes(firstPending.id) || fromDepot < 800, true);
});

await check('11 Opens at 10am is met or warned when the route starts at 9:30', () => {
  const result = plan(pendingDriven());
  const pending = result.stops.filter((s) => s.status === 'pending');
  const idx = pending.findIndex((s) => s.id === 't33');
  const arrival = result.arrivals[idx];
  const warned = !!(pending[idx].timeWindowWarning || (result.warnings || []).some((w) => /opens|before/i.test(w)));
  assert.equal(arrival >= 10 * 60 || warned, true);
});

await check('12 Tuesday close-at-3pm window is met for Stop Clinic', () => {
  const result = plan(pendingDriven(), { weekday: 2, routeStartMinutes: 9 * 60 + 30 });
  const pending = result.stops.filter((s) => s.status === 'pending');
  const idx = pending.findIndex((s) => s.id === 'clinic');
  assert.equal(result.arrivals[idx] < 15 * 60, true);
  const parsed = parseTimeWindows('Tue, Thur, close at 3 pm', 2);
  assert.equal(parsed.closeMinutes, 15 * 60);
  const friday = parseTimeWindows('CLOSE AT 2:00 ON FRIDAYS', 5);
  assert.equal(friday.closeMinutes, 14 * 60);
  const lunch = parseTimeWindows('LUNCH 12-1', 2);
  assert.equal(lunch.avoid[0].start, 12 * 60);
  assert.equal(lunch.avoid[0].end, 13 * 60);
});

await check('13 synthetic distance regression vs backtracking and good sweep', () => {
  const result = plan(pendingDriven());
  const pending = result.stops.filter((s) => s.status === 'pending');
  const optimized = routeLengthMeters(pending);
  const backtrack = routeLengthMeters(backtrackingOrder());
  const good = routeLengthMeters(goodSweepOrder());
  assert.equal(optimized < backtrack, true);
  assert.equal(optimized <= good * 1.1, true);
  const runs = areaRuns(pending);
  assert.equal(runs.length, new Set(runs).size);
  console.log('    synthetic optimized km', (optimized / 1000).toFixed(2));
  console.log('    synthetic good-sweep km', (good / 1000).toFixed(2));
  console.log('    synthetic backtracking km', (backtrack / 1000).toFixed(2));
});

await check('14 last stop heads back toward the depot', () => {
  const pending = plan(pendingDriven()).stops.filter((s) => s.status === 'pending');
  const last = pending[pending.length - 1];
  const prev = pending[pending.length - 2];
  assert.equal(haversineMeters(last, DEPOT) <= 2500, true);
  assert.equal(haversineMeters(last, DEPOT) <= haversineMeters(prev, DEPOT) + 250, true);
});

await check('15 outbound highway corridor serves furthest first', () => {
  const result = plan(corridorStops());
  const order = pendingIds(result);
  assert.deepEqual(order, ['hwy-1100', 'hwy-900', 'hwy-700']);
});

await check('geocoder requests send only address fields', async () => {
  const stop = {
    id: 'priv-1',
    name: 'Acme Dental',
    customerName: 'Acme Dental',
    accountNumber: 'ACC-99881',
    phone: '555-0142',
    notes: 'Opens at 10am gate code 4455',
    address: '100 MAIN ST, SAMPLETOWN, ZZ 00000'
  };
  const captured = [];
  const fetchImpl = async (url, opts = {}) => {
    captured.push({ url: String(url), body: opts.body || '', headers: JSON.stringify(opts.headers || {}) });
    return jsonResponse([]);
  };
  await geocodeAddress(stop, {
    fetchImpl,
    siblingStops: [stop],
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(captured.length >= 1, true);
  for (const req of captured) {
    const blob = req.url + ' ' + req.body + ' ' + req.headers;
    assert.equal(geocodeRequestContainsPrivateFields(blob, stop), false);
    assert.equal(/Acme Dental|ACC-99881|555-0142|gate code 4455|Opens at 10am/i.test(blob), false);
    assert.equal(/MAIN/i.test(blob), true);
  }
  const payload = addressOnlyPayload(stop);
  assert.equal(payload.street.includes('MAIN'), true);
  assert.equal(JSON.stringify(payload).includes('Acme'), false);
});

await check('offline optimizer still works with no network and keeps finished stops first', () => {
  const stops = [
    { id: 'done-1', status: 'done', address: '10 OAK ST', lat: 20.01, lng: -20.01 },
    { id: 'skip-1', status: 'skipped', address: '90 OAK ST', lat: 20.2, lng: -20.2 },
    { id: 'p1', status: 'pending', address: '30 OAK ST', lat: 20.03, lng: -20.00 },
    { id: 'p2', status: 'pending', address: '20 OAK ST', lat: 20.02, lng: -20.00 }
  ];
  const result = optimizePendingStops(stops, DEPOT, DEPOT);
  assert.equal(result.stops[0].id, 'done-1');
  assert.equal(result.stops[1].id, 'skip-1');
  assert.equal(result.stops.length, 4);
});

await check('saved pin coordinates win over geocoding', async () => {
  let called = 0;
  const stops = pendingDriven().map((s) => ({ ...s, pinSet: true, hasCustomPin: true }));
  const result = await optimizeRoadRoute(stops, { ...DEPOT, pinSet: true }, DEPOT, {
    fetchImpl: async (url) => {
      if (/nominatim|census|geocoding/i.test(String(url))) called++;
      return jsonResponse([]);
    },
    pairDistance,
    pairDuration,
    rateLimitMs: 0
  });
  assert.equal(called, 0);
  assert.equal(result.stops.filter((s) => s.status === 'pending').length, 30);
});

await check('precomputed synthetic matrices stay aligned with the fixture', () => {
  assert.equal(PRECOMPUTED.points.length, PRECOMPUTED.distances.length);
  assert.equal(PRECOMPUTED.distances[0][0], 0);
});

await check('geocode cache hit skips the network', async () => {
  resetGeocodeThrottles();
  let calls = 0;
  const cache = {
    '100 main st sampletown zz 00000': { lat: CLINIC_COORDS.lat, lng: CLINIC_COORDS.lng, quality: 'point', at: Date.now() }
  };
  const hit = await geocodeAddress('100 MAIN ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl: async () => { calls++; return jsonResponse([]); },
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(calls, 0);
  assert.equal(hit.fromCache, true);
  assert.equal(hit.lat, CLINIC_COORDS.lat);
});

await check('Nominatim throttle queues requests at least 1 second apart by default', async () => {
  assert.equal(ROUTE_PARAMS.nominatimMinIntervalMs >= 1000, true);
  resetGeocodeThrottles();
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: String(CLINIC_COORDS.lat),
        lon: String(CLINIC_COORDS.lng),
        class: 'place',
        type: 'house',
        address: { house_number: '100', city: 'Sampletown', postcode: '00000' }
      }]);
    }
    return jsonResponse({ result: { addressMatches: [] } });
  };
  await geocodeAddress('100 MAIN ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl, nominatimMinIntervalMs: 40, censusMinIntervalMs: 0, backoffMs: 0
  });
  await geocodeAddress('101 MAIN ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl, nominatimMinIntervalMs: 40, censusMinIntervalMs: 0, backoffMs: 0
  });
  const stamps = geocodeThrottleStamps().nominatim;
  assert.equal(stamps.length >= 2, true);
  assert.equal(stamps[1] - stamps[0] >= 40, true);
});

await check('Nominatim 429 retries once and does not call disabled Census', async () => {
  resetGeocodeThrottles();
  const started = Date.now();
  let nominatimCalls = 0;
  let censusCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      nominatimCalls++;
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (String(url).includes('census') || String(url).includes('geocoding.geo')) censusCalls++;
    return jsonResponse({ result: { addressMatches: [] } });
  };
  const hit = await geocodeAddress('100 MAIN ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(Date.now() - started < 1500, true);
  assert.equal(nominatimCalls, 2);
  assert.equal(censusCalls, 0);
  assert.equal(hit.needsPin, true);
  assert.equal(hit.quality, 'failed');
});

await check('CORS or network TypeError is not retried and adds no backoff', async () => {
  resetGeocodeThrottles();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new TypeError('Failed to fetch');
  };
  const started = Date.now();
  const hit = await geocodeAddress('100 MAIN ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 2000
  });
  assert.equal(calls, 1);
  assert.equal(Date.now() - started < 500, true);
  assert.equal(hit.needsPin, true);
});

await check('disabled Census is not called at runtime', async () => {
  resetGeocodeThrottles();
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return jsonResponse([]);
  };
  await geocodeAddress('100 MAIN ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(urls.some((url) => /census|geocoding\.geo/i.test(url)), false);
  const { ROUTE_PARAMS } = await import('../src/routeParams.js');
  assert.equal(ROUTE_PARAMS.censusGeocoderEnabled, false);
});

await check('cached addresses are not bulk re-geocoded during optimize', async () => {
  resetGeocodeThrottles();
  let calls = 0;
  const cache = {};
  for (const stop of pendingDriven()) {
    const key = normalizeAddressForGeocode(stop.address).cacheKey;
    cache[key] = { lat: stop.lat, lng: stop.lng, quality: 'point', at: Date.now() };
  }
  const stops = pendingDriven().map((s) => {
    const next = { ...s };
    delete next.lat;
    delete next.lng;
    return next;
  });
  await optimizeRoadRoute(stops, DEPOT, DEPOT, {
    geocodeCache: cache,
    fetchImpl: async () => { calls++; return jsonResponse([]); },
    pairDistance,
    pairDuration,
    rateLimitMs: 0
  });
  assert.equal(calls, 0);
});

function tNumberOrder(stops) {
  return stops.slice().sort((a, b) => {
    const rank = (s) => {
      const n = String(s.stopNumber || '');
      if (n === 'P1') return 0;
      if (n === 'C1') return 1;
      const m = n.match(/(\d+)/);
      return m ? parseInt(m[1], 10) : 99;
    };
    return rank(a) - rank(b) || String(a.stopNumber).localeCompare(String(b.stopNumber));
  });
}

function uniqueStreetStops() {
  // Unique streets so main's clusterByStreet keeps unmapped stops in T-number order.
  const rows = [
    ['plant-1', 'P1', 'Stop Plant-1', '20 PLANT RD, SAMPLETOWN, ZZ 00000', 0.10, 0.05],
    ['clinic', 'C1', 'Stop Clinic', '101 MAIN ST, SAMPLETOWN, ZZ 00000', 0.20, 0.04],
    ['t3', 'T3', 'Stop A', '100 OAK ST, SAMPLETOWN, ZZ 00000', 0.24, 0.04],
    ['t4', 'T4', 'Stop B', '11 VALE ST, SAMPLETOWN, ZZ 00000', 3.90, 0.10],
    ['t5', 'T5', 'Stop C', '15 HILL LN, SAMPLETOWN, ZZ 00000', 3.40, 0.30],
    ['t6', 'T6', 'Stop D', '5 ORCHARD ST, SAMPLETOWN, ZZ 00000', 4.00, -1.50],
    ['t7', 'T7', 'Stop E', '19 RIDGE ST, SAMPLETOWN, ZZ 00000', 4.20, 0.70],
    ['t8', 'T8', 'Stop F', '28 CREEK RD, SAMPLETOWN, ZZ 00000', 4.60, 1.00],
    ['t9', 'T9', 'Stop G', '61 RIVER RD, SAMPLETOWN, ZZ 00000', 5.00, 0.50],
    ['t10', 'T10', 'Stop H', '44 MEADOW LN, SAMPLETOWN, ZZ 00000', 5.40, 0.90],
    ['t11', 'T11', 'Stop I', '88 HARBOR RD, SAMPLETOWN, ZZ 00000', 5.80, 0.40],
    ['t12', 'T12', 'Stop J', '12 BRIDGE DR, SAMPLETOWN, ZZ 00000', 6.10, 1.20],
    ['t13', 'T13', 'Stop K', '8 QUARRY ST, SAMPLETOWN, ZZ 00000', 2.00, -2.00],
    ['t14', 'T14', 'Stop L', '200 MAPLE LN, SAMPLETOWN, ZZ 00000', 2.30, 3.30],
    ['t15', 'T15', 'Stop M', '80 GROVE LN, SAMPLETOWN, ZZ 00000', 2.50, 3.50],
    ['t16', 'T16', 'Stop N', '50 PINE LN, SAMPLETOWN, ZZ 00000', 2.55, 3.62],
    ['t17', 'T17', 'Stop O', '72 CHURCH RD, SAMPLETOWN, ZZ 00000', 2.90, 3.70],
    ['t18', 'T18', 'Stop P', '70 CHAPEL RD, SAMPLETOWN, ZZ 00000', 3.00, 3.62],
    ['t19', 'T19', 'Stop Q', '90 MILL RD, SAMPLETOWN, ZZ 00000', 3.30, 3.20],
    ['t20', 'T20', 'Stop R', '25 CEDAR RD, SAMPLETOWN, ZZ 00000', 3.60, 3.40],
    ['t21', 'T21', 'Stop S', '40 MARKET RD, SAMPLETOWN, ZZ 00000', 3.90, 3.00],
    ['t22', 'T22', 'Stop T', '16 BROOK ST, SAMPLETOWN, ZZ 00000', 1.10, 5.50],
    ['t23', 'T23', 'Stop U', '187 CREEK ST, SAMPLETOWN, ZZ 00000', 1.40, 5.90],
    ['t24', 'T24', 'Stop V', '210 LAKE ST, SAMPLETOWN, ZZ 00000', 1.70, 6.20],
    ['t25', 'T25', 'Stop W', '12 ASPEN WAY, SAMPLETOWN, ZZ 00000', -2.30, 5.10],
    ['t26', 'T26', 'Stop X', '50 BIRCH WAY, SAMPLETOWN, ZZ 00000', -2.70, 5.50],
    ['t27', 'T27', 'Stop Y', '3 FORGE ST, SAMPLETOWN, ZZ 00000', -1.50, -1.80],
    ['t28', 'T28', 'Stop Z', '9 WILLOW WAY, SAMPLETOWN, ZZ 00000', -3.10, 4.80],
    ['t29', 'T29', 'Stop AA', '33 GROVE DR, SAMPLETOWN, ZZ 00000', -3.50, 1.90],
    ['t30', 'T30', 'Stop AB', '500 OAK RD APT 9, SAMPLETOWN, ZZ 00000', -3.90, 1.30],
    ['t31', 'T31', 'Stop AC', '500 ELM RD, SAMPLETOWN, ZZ 00000', -3.90, 1.30],
    ['t32', 'T32', 'Stop AD', '40 RIDGE RD, SAMPLETOWN, ZZ 00000', -0.25, 1.85],
    ['t33', 'T33', 'Stop AE', '80 SUMMIT RD, SAMPLETOWN, ZZ 00000', 0.05, 1.70]
  ];
  return rows.map(([id, stopNumber, name, address, east, north]) => {
    const coords = kmToLatLng(east, north);
    return { id, stopNumber, code: stopNumber, name, customerName: name, address, notes: '', status: 'pending', ...coords };
  });
}

function osrmTableResponse(url) {
  const text = decodeURIComponent(String(url).replace(/\+/g, ' '));
  const coordStr = text.split('/driving/')[1].split('?')[0];
  const pts = coordStr.split(';').map((pair) => {
    const [lng, lat] = pair.split(',').map(Number);
    return { lat, lng };
  });
  const n = pts.length;
  const distances = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : haversineMeters(pts[i], pts[j]))));
  const durations = distances.map((row) => row.map((m) => m / 12));
  return jsonResponse({ code: 'Ok', durations, distances });
}

await check('Dec 29 appended-tail bug: main leaves failed geocodes in T-number order; branch does not', async () => {
  const { kmToLatLng } = await import('./fixtures/syntheticRoute.mjs');
  const stops = uniqueStreetStops().map((s) => {
    const next = { ...s };
    delete next.lat;
    delete next.lng;
    return next;
  });
  const ordered = tNumberOrder(stops);
  const failIds = new Set(['t3', 't4', 't6', 't11', 't13', 't14', 't16', 't17', 't20', 't22', 't25', 't27', 't28', 't30', 't32']);
  const byStreet = Object.fromEntries(uniqueStreetStops().map((s) => [s.address.split(',')[0].toUpperCase(), s]));

  const fetchImpl = async (url) => {
    const text = decodeURIComponent(String(url).replace(/\+/g, ' '));
    if (text.includes('nominatim')) {
      const upper = text.toUpperCase();
      for (const id of failIds) {
        const stop = ordered.find((s) => s.id === id);
        if (stop && upper.includes(stop.address.split(',')[0].toUpperCase())) return jsonResponse([]);
      }
      for (const stop of Object.values(byStreet)) {
        if (upper.includes(stop.address.split(',')[0].toUpperCase())) {
          return jsonResponse([{ lat: String(stop.lat), lon: String(stop.lng), class: 'place', type: 'house', address: { house_number: '1', city: 'Sampletown', postcode: '00000' } }]);
        }
      }
      return jsonResponse([]);
    }
    if (text.includes('geocoding.geo.census.gov')) {
      const upper = text.toUpperCase();
      for (const stop of Object.values(byStreet)) {
        if (upper.includes(stop.address.split(',')[0].toUpperCase())) {
          return jsonResponse({
            result: {
              addressMatches: [{
                matchedAddress: stop.address,
                coordinates: { x: stop.lng, y: stop.lat },
                addressComponents: { city: 'SAMPLETOWN', zip: '00000' }
              }]
            }
          });
        }
      }
      return jsonResponse({ result: { addressMatches: [] } });
    }
    if (text.includes('project-osrm.org/table')) return osrmTableResponse(url);
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  let mainResult;
  try {
    mainResult = await optimizeRoadRouteMain(ordered.map((s) => ({ ...s })), { ...DEPOT }, { ...DEPOT }, { geocodeCache: {} });
  } finally {
    globalThis.fetch = prevFetch;
  }
  const mainIds = mainResult.stops.map((s) => s.id);
  const mainTail = mainIds.slice(-failIds.size);
  assert.equal(mainResult.unmappedCount, failIds.size);
  assert.deepEqual(mainTail, tNumberOrder(uniqueStreetStops().filter((s) => failIds.has(s.id))).map((s) => s.id));
  const mainHeadAreas = mainIds.slice(0, -failIds.size);
  assert.equal(mainHeadAreas.includes('t33') && mainHeadAreas.includes('t5'), true);

  resetGeocodeThrottles();
  const branchStops = ordered.map((s) => ({ ...s }));
  const branchResult = await optimizeRoadRoute(branchStops, { ...DEPOT }, { ...DEPOT }, {
    geocodeCache: {},
    fetchImpl,
    rateLimitMs: 0,
    pairDistance,
    pairDuration
  });
  const branchIds = branchResult.stops.map((s) => s.id);
  const branchTail = branchIds.slice(-failIds.size);
  const tailStillAppended = tNumberOrder(uniqueStreetStops().filter((s) => failIds.has(s.id))).map((s) => s.id);
  assert.notDeepEqual(branchTail, tailStillAppended);
  for (const id of failIds) {
    const stop = branchResult.stops.find((s) => s.id === id);
    assert.equal(Number.isFinite(stop.lat) || stop.needsPin === true, true);
  }
  const pending = branchResult.stops.filter((s) => s.status === 'pending');
  const last = pending[pending.length - 1];
  assert.equal(failIds.has(last.id) && pending.slice(-failIds.size).every((s) => failIds.has(s.id)), false);
});

await check('optimize warning counts use singular and plural and omit zero counts', async () => {
  const { optimizeWarningCounts, ROUTE_COPY } = await import('../src/routeCopy.js');
  assert.equal(optimizeWarningCounts([]), '');
  assert.equal(
    optimizeWarningCounts([{ status: 'pending', needsPin: true }]),
    '1 stop needs a pin.'
  );
  assert.equal(
    optimizeWarningCounts([
      { status: 'pending', needsPin: true },
      { status: 'pending', needsPin: true },
      { status: 'pending', needsPin: true },
      { status: 'pending', timeWindowKind: 'early', timeWindowWarning: ROUTE_COPY.windowEarly }
    ]),
    '3 stops need a pin. 1 may arrive before opening.'
  );
  assert.equal(
    optimizeWarningCounts([
      { status: 'pending', timeWindowKind: 'late', timeWindowWarning: ROUTE_COPY.windowLate },
      { status: 'pending', timeWindowKind: 'late', timeWindowWarning: ROUTE_COPY.windowLate }
    ]),
    '2 may arrive after closing.'
  );
  assert.equal(
    optimizeWarningCounts([
      { status: 'pending', timeWindowKind: 'avoid', timeWindowWarning: 'totally different lunch copy' }
    ]),
    '1 may arrive during lunch.'
  );
  assert.equal(ROUTE_COPY.optimizedOnDevice, 'Optimized on this device.');
});

await check('warning counts follow stored kind even if display copy changes', async () => {
  const copy = await import('../src/routeCopy.js');
  const original = copy.ROUTE_COPY.windowEarly;
  copy.ROUTE_COPY.windowEarly = 'Changed opening copy';
  try {
    assert.equal(
      copy.optimizeWarningCounts([
        { status: 'pending', timeWindowKind: 'early', timeWindowWarning: 'Changed opening copy' },
        { status: 'pending', timeWindowWarning: original }
      ]),
      '1 may arrive before opening.'
    );
  } finally {
    copy.ROUTE_COPY.windowEarly = original;
  }
});

await check('side-of-road and left-turn hooks stay disabled; point-address provider stays off', async () => {
  assert.equal(leftArrivalPenaltyMeters({ addressSide: 'L' }, 90), 0);
  assert.equal(unprotectedLeftPenaltyMeters({}, {}), 0);
  assert.equal(await geocodePointAddressProvider({ street: '100 MAIN ST' }), null);
});

console.log('\n' + passed + ' routing checks passed');
