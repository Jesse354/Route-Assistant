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
  geocodeThrottleStamps,
  parseAddressParts,
  streetKey,
  streetNameOnly,
  streetIdentity,
  sameStreetMates
} from '../src/geocode.js';
import { ROUTE_PARAMS } from '../src/routeParams.js';
import {
  groupSameSiteStops,
  leftArrivalPenaltyMeters,
  optimizePendingStops,
  optimizeRoadRoute,
  parseTimeWindows,
  planPendingRoute,
  unprotectedLeftPenaltyMeters,
  isMostStopsUnlocated,
  shouldUseStreetGrouping,
  clusterByStreet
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
      const line = 'FAIL  ' + name;
      console.error(line);
      console.log(line);
      if (err && typeof err === 'object') {
        err.message = name + ': ' + (err.message || String(err));
      }
      throw err;
    });
}

const FIXTURE_DATE = '2026-12-29';
function fixtureNow(hours, minutes = 0) {
  return new Date(2026, 11, 29, hours, minutes, 0, 0);
}

function pendingDriven(overrides = {}) {
  return drivenStops().map((s) => ({ ...s, ...(overrides[s.id] || {}) }));
}

function plan(stops, extra = {}) {
  return optimizePendingStops(stops, DEPOT, DEPOT, {
    pairDistance,
    pairDuration,
    routeStartMinutes: 9 * 60 + 30,
    now: fixtureNow(9, 30),
    weekday: 2,
    routeDate: FIXTURE_DATE,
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
    now: fixtureNow(9, 30),
    weekday: 2
  });
  const t3 = result.stops.find((s) => s.id === 't3');
  const far = t3 && Number.isFinite(t3.lat) ? haversineMeters(t3, clinicStop) > 2000 : true;
  assert.equal(t3.needsPin === true || far === false, true);
  if (Number.isFinite(t3.lat) && haversineMeters(t3, clinicStop) > 2000) {
    assert.equal(t3.needsPin, true);
  }
});

await check('4 geocode failure keeps T14 and T16 at their listed slots and flags them', () => {
  const listed = pendingDriven();
  const t14Listed = listed.findIndex((s) => s.id === 't14');
  const t16Listed = listed.findIndex((s) => s.id === 't16');
  const stops = listed.map((s) => {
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
  const t14 = result.stops.find((s) => s.id === 't14');
  const t16 = result.stops.find((s) => s.id === 't16');
  assert.equal(t14.needsPin, true);
  assert.equal(t16.needsPin, true);
  assert.equal(order[t14Listed], 't14');
  assert.equal(order[t16Listed], 't16');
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
  const result = plan(pendingDriven(), { routeStartMinutes: 9 * 60 + 30, now: fixtureNow(9, 30) });
  const pending = result.stops.filter((s) => s.status === 'pending');
  const idx = pending.findIndex((s) => s.id === 't33');
  const arrival = result.arrivals[idx];
  const warned = !!(pending[idx].timeWindowWarning || (result.warnings || []).some((w) => /opens|before/i.test(w)));
  assert.equal(arrival >= 10 * 60 || warned, true);
});

await check('12 Tuesday close-at-3pm window is met for Stop Clinic', () => {
  const result = plan(pendingDriven(), { weekday: 2, routeStartMinutes: 9 * 60 + 30, now: fixtureNow(9, 30) });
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

await check('15 outbound highway corridor keeps the listed order when it is not longer', () => {
  const listed = corridorStops();
  const result = plan(listed);
  const order = pendingIds(result);
  assert.equal(routeLengthMeters(result.stops.filter((s) => s.status === 'pending')) <= routeLengthMeters(listed) + 1, true);
  assert.deepEqual(order, listed.map((s) => s.id));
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
    rateLimitMs: 0,
    routeStartMinutes: 9 * 60 + 30,
    now: fixtureNow(9, 30),
    weekday: 2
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

await check('Nominatim 429 retries once and does not call Census directly', async () => {
  resetGeocodeThrottles();
  const started = Date.now();
  let nominatimCalls = 0;
  let censusHostCalls = 0;
  let workerCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      nominatimCalls++;
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (String(url).includes('geocoding.geo.census.gov')) censusHostCalls++;
    if (String(url).includes('/geocode/census')) workerCalls++;
    return jsonResponse({ match: false });
  };
  const hit = await geocodeAddress('100 MAIN ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(Date.now() - started < 8000, true);
  assert.equal(nominatimCalls, 2);
  assert.equal(censusHostCalls, 0);
  assert.equal(workerCalls, 1);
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
  assert.equal(calls >= 1, true);
  assert.equal(Date.now() - started < 1800, true);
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
  assert.equal(urls.some((url) => /geocoding\.geo\.census\.gov/i.test(url)), false);
  const { ROUTE_PARAMS } = await import('../src/routeParams.js');
  assert.equal(ROUTE_PARAMS.censusGeocoderEnabled, false);
  assert.equal(ROUTE_PARAMS.censusWorkerEnabled, true);
});

await check('Nominatim house-level hit does not call the Census Worker', async () => {
  resetGeocodeThrottles();
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: '20.11',
        lon: '-20.11',
        class: 'place',
        type: 'house',
        address: { house_number: '100', city: 'Sampletown', postcode: '00000' }
      }]);
    }
    return jsonResponse({ match: false });
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.quality, 'point');
  assert.equal(hit.needsPin, false);
  assert.equal(urls.some((url) => url.includes('/geocode/census')), false);
  assert.equal(urls.some((url) => /geocoding\.geo\.census\.gov/i.test(url)), false);
});

await check('Nominatim street-level then Census Exact upgrades the stop', async () => {
  resetGeocodeThrottles();
  const cache = {};
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: '20.10',
        lon: '-20.10',
        class: 'highway',
        type: 'residential',
        address: { city: 'Sampletown', postcode: '00000' }
      }]);
    }
    if (String(url).includes('/geocode/census')) {
      const body = JSON.parse(opts.body || '{}');
      assert.deepEqual(Object.keys(body).sort(), ['city', 'state', 'street', 'zip']);
      assert.equal(body.street, '100 SYNTHETIC ST');
      assert.equal(body.zip, '00000');
      return jsonResponse({
        lat: 20.22,
        lng: -20.22,
        matchedAddress: '100 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000',
        quality: 'exact',
        city: 'SAMPLETOWN',
        state: 'ZZ',
        zip: '00000'
      });
    }
    return jsonResponse({ match: false });
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    geocodeCache: cache,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.quality, 'exact');
  assert.equal(hit.needsPin, false);
  assert.equal(hit.lat, 20.22);
  const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
  assert.equal(cache[key].quality, 'exact');
});

await check('Census Non_Exact keeps the Nominatim point and needsPin', async () => {
  resetGeocodeThrottles();
  const cache = {};
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: '20.10',
        lon: '-20.10',
        class: 'highway',
        type: 'residential',
        address: { city: 'Sampletown', postcode: '00000' }
      }]);
    }
    if (String(url).includes('/geocode/census')) {
      return jsonResponse({
        lat: 20.33,
        lng: -20.33,
        matchedAddress: '100 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000',
        quality: 'approximate',
        city: 'SAMPLETOWN',
        state: 'ZZ',
        zip: '00000'
      });
    }
    return jsonResponse({ match: false });
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    geocodeCache: cache,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.quality, 'street');
  assert.equal(hit.needsPin, true);
  assert.equal(hit.lat, 20.10);
  const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
  assert.equal(cache[key].quality, 'street');
  assert.equal(cache[key].censusChecked, true);
  assert.notEqual(cache[key].quality, 'exact');
});

await check('Census same city with a different ZIP is accepted as exact', async () => {
  resetGeocodeThrottles();
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: '20.10',
        lon: '-20.10',
        class: 'highway',
        type: 'residential',
        address: { city: 'Sampletown', postcode: '00000' }
      }]);
    }
    if (String(url).includes('/geocode/census')) {
      return jsonResponse({
        lat: 20.22,
        lng: -20.22,
        matchedAddress: '100 SYNTHETIC ST, SAMPLETOWN, ZZ, 00001',
        quality: 'exact',
        city: 'SAMPLETOWN',
        state: 'ZZ',
        zip: '00001'
      });
    }
    return jsonResponse({ match: false });
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.quality, 'exact');
  assert.equal(hit.needsPin, false);
  assert.equal(hit.lat, 20.22);
});

await check('Census city or ZIP mismatch keeps needsPin and does not replace Nominatim', async () => {
  resetGeocodeThrottles();
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: '20.10',
        lon: '-20.10',
        class: 'highway',
        type: 'residential',
        address: { city: 'Sampletown', postcode: '00000' }
      }]);
    }
    if (String(url).includes('/geocode/census')) {
      return jsonResponse({
        lat: 21.00,
        lng: -21.00,
        matchedAddress: '100 SYNTHETIC ST, OTHERVILLE, ZZ, 00001',
        quality: 'exact',
        city: 'OTHERVILLE',
        state: 'ZZ',
        zip: '00001'
      });
    }
    return jsonResponse({ match: false });
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.lat, 20.10);
  assert.equal(hit.needsPin, true);
  assert.notEqual(hit.quality, 'exact');
});

await check('Census Worker payload strips units and ZIP+4 using the existing cleaner', async () => {
  resetGeocodeThrottles();
  const bodies = [];
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes('nominatim')) return jsonResponse([]);
    if (String(url).includes('/geocode/census')) {
      bodies.push(JSON.parse(opts.body || '{}'));
      return jsonResponse({ match: false });
    }
    return jsonResponse({ match: false });
  };
  const cases = [
    '100 SYNTHETIC ST BLDG F, SAMPLETOWN, ZZ 00000-1234',
    '100 SYNTHETIC ST STE B, SAMPLETOWN, ZZ 00000-1234 [GATE NOTE]',
    '100 SYNTHETIC ST #4, SAMPLETOWN, ZZ 00000-1234',
    '100 SYNTHETIC ST APT 2, SAMPLETOWN, ZZ 00000-1234'
  ];
  for (const address of cases) {
    await geocodeAddress(address, {
      fetchImpl,
      nominatimMinIntervalMs: 0,
      censusMinIntervalMs: 0,
      backoffMs: 0
    });
  }
  assert.equal(bodies.length, 4);
  for (const body of bodies) {
    assert.equal(body.street, '100 SYNTHETIC ST');
    assert.equal(body.city, 'SAMPLETOWN');
    assert.equal(body.state, 'ZZ');
    assert.equal(body.zip, '00000');
    assert.equal(/BLDG|STE|#4|APT|1234|GATE NOTE/i.test(JSON.stringify(body)), false);
  }
});

await check('cached street hit plus Census Exact upgrades and caches', async () => {
  resetGeocodeThrottles();
  const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
  const cache = {
    [key]: { lat: 20.10, lng: -20.10, quality: 'street', at: Date.now() }
  };
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes('/geocode/census')) {
      return jsonResponse({
        lat: 20.22,
        lng: -20.22,
        matchedAddress: '100 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000',
        quality: 'exact',
        city: 'SAMPLETOWN',
        state: 'ZZ',
        zip: '00000'
      });
    }
    return jsonResponse([]);
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.quality, 'exact');
  assert.equal(hit.needsPin, false);
  assert.equal(hit.lat, 20.22);
  assert.equal(cache[key].quality, 'exact');
  assert.equal(urls.some((url) => url.includes('nominatim')), false);
  assert.equal(urls.filter((url) => url.includes('/geocode/census')).length, 1);
});

await check('cached street hit plus no match is marked and not called again', async () => {
  resetGeocodeThrottles();
  const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
  const cache = {
    [key]: { lat: 20.10, lng: -20.10, quality: 'street', at: Date.now() }
  };
  let censusCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('/geocode/census')) {
      censusCalls++;
      return jsonResponse({ match: false });
    }
    return jsonResponse([]);
  };
  const first = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(first.quality, 'street');
  assert.equal(first.lat, 20.10);
  assert.equal(cache[key].censusChecked, true);
  const second = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(second.fromCache, true);
  assert.equal(second.quality, 'street');
  assert.equal(censusCalls, 1);
});

await check('cached street hit plus Worker offline is not marked and is retried', async () => {
  resetGeocodeThrottles();
  const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
  const cache = {
    [key]: { lat: 20.10, lng: -20.10, quality: 'street', at: Date.now() }
  };
  let censusCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('/geocode/census')) {
      censusCalls++;
      throw new TypeError('Failed to fetch');
    }
    return jsonResponse([]);
  };
  const first = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(first.quality, 'street');
  assert.equal(cache[key].censusChecked, undefined);
  const second = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(second.quality, 'street');
  assert.equal(censusCalls, 2);
});

await check('cached exact or point hit never calls Census', async () => {
  resetGeocodeThrottles();
  let calls = 0;
  const fetchImpl = async () => { calls++; return jsonResponse([]); };
  for (const quality of ['exact', 'point']) {
    const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
    const cache = {
      [key]: { lat: 20.22, lng: -20.22, quality, at: Date.now() }
    };
    const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
      geocodeCache: cache,
      fetchImpl,
      nominatimMinIntervalMs: 0,
      censusMinIntervalMs: 0,
      backoffMs: 0
    });
    assert.equal(hit.fromCache, true);
    assert.equal(hit.quality, quality);
  }
  assert.equal(calls, 0);
});

await check('Census exact cache hit makes no network calls', async () => {
  resetGeocodeThrottles();
  let calls = 0;
  const key = normalizeAddressForGeocode('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000').cacheKey;
  const cache = {
    [key]: { lat: 20.22, lng: -20.22, quality: 'exact', at: Date.now() }
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    geocodeCache: cache,
    fetchImpl: async () => { calls++; return jsonResponse([]); },
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(calls, 0);
  assert.equal(hit.fromCache, true);
  assert.equal(hit.quality, 'exact');
  assert.equal(hit.needsPin, false);
});

await check('Worker down falls through to Nominatim without throwing', async () => {
  resetGeocodeThrottles();
  const fetchImpl = async (url) => {
    if (String(url).includes('nominatim')) {
      return jsonResponse([{
        lat: '20.10',
        lon: '-20.10',
        class: 'highway',
        type: 'residential',
        address: { city: 'Sampletown', postcode: '00000' }
      }]);
    }
    throw new TypeError('Failed to fetch');
  };
  const hit = await geocodeAddress('100 SYNTHETIC ST, SAMPLETOWN, ZZ 00000', {
    fetchImpl,
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(hit.quality, 'street');
  assert.equal(hit.needsPin, true);
  assert.equal(hit.lat, 20.10);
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
    rateLimitMs: 0,
    routeStartMinutes: 9 * 60 + 30,
    now: fixtureNow(9, 30),
    weekday: 2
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
    pairDuration,
    routeStartMinutes: 9 * 60 + 30,
    now: fixtureNow(9, 30),
    weekday: 2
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
  const { optimizeWarningCounts, ROUTE_COPY } = await import('../src/uiCopy.js');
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
  const copy = await import('../src/uiCopy.js');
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

function parserSnapshot(address) {
  const parsed = parseAddressParts(address);
  const normalized = normalizeAddressForGeocode(address);
  return {
    num: parsed.num,
    direction: parsed.direction,
    name: parsed.name,
    suffix: parsed.suffix,
    streetLine: parsed.streetLine,
    city: parsed.city,
    state: parsed.state,
    zip: parsed.zip,
    street: normalized.street,
    query: normalized.query,
    cacheKey: normalized.cacheKey,
    key: streetKey(address),
    nameOnly: streetNameOnly(address)
  };
}

await check('comma-separated addresses parse exactly as the pre-fix snapshot', () => {
  assert.deepEqual(parserSnapshot('10 PLANT RD, SAMPLETOWN, ZZ 00000'), {
    num: 10, direction: '', name: 'PLANT', suffix: 'RD', streetLine: '10 PLANT RD',
    city: 'SAMPLETOWN', state: 'ZZ', zip: '00000', street: '10 PLANT RD',
    query: '10 PLANT RD, SAMPLETOWN, ZZ, 00000', cacheKey: '10 plant rd sampletown zz 00000',
    key: 'plant rd', nameOnly: 'plant'
  });
  assert.deepEqual(parserSnapshot('100 MAIN D-1, SAMPLETOWN, ZZ 00000'), {
    num: 100, direction: '', name: 'MAIN', suffix: '', streetLine: '100 MAIN',
    city: 'SAMPLETOWN', state: 'ZZ', zip: '00000', street: '100 MAIN ST',
    query: '100 MAIN ST, SAMPLETOWN, ZZ, 00000', cacheKey: '100 main st sampletown zz 00000',
    key: 'main st', nameOnly: 'main'
  });
  assert.deepEqual(parserSnapshot('500 OAK RD APT 9, SAMPLETOWN, ZZ 00000'), {
    num: 500, direction: '', name: 'OAK', suffix: 'RD', streetLine: '500 OAK RD',
    city: 'SAMPLETOWN', state: 'ZZ', zip: '00000', street: '500 OAK RD',
    query: '500 OAK RD, SAMPLETOWN, ZZ, 00000', cacheKey: '500 oak rd sampletown zz 00000',
    key: 'oak rd', nameOnly: 'oak'
  });
  assert.deepEqual(parserSnapshot('700 HWY 30 W, SAMPLETOWN, ZZ 00000'), {
    num: 700, direction: '', name: 'HWY 30', suffix: '', streetLine: '700 HWY 30 W',
    city: 'SAMPLETOWN', state: 'ZZ', zip: '00000', street: '700 HWY 30 W',
    query: '700 HWY 30 W, SAMPLETOWN, ZZ, 00000', cacheKey: '700 hwy 30 w sampletown zz 00000',
    key: 'hwy 30 w', nameOnly: 'hwy 30'
  });
  assert.deepEqual(parserSnapshot('PO BOX 12, SAMPLETOWN, ZZ 00000'), {
    num: null, direction: '', name: 'PO BOX 12', suffix: '', streetLine: 'PO BOX 12',
    city: 'SAMPLETOWN', state: 'ZZ', zip: '00000', street: 'PO BOX 12',
    query: 'PO BOX 12, SAMPLETOWN, ZZ, 00000', cacheKey: 'po box 12 sampletown zz 00000',
    key: 'po box 12', nameOnly: 'po box 12'
  });
  assert.deepEqual(parserSnapshot('12 N OAK ST, SAMPLETOWN, ZZ 00000'), {
    num: 12, direction: 'N', name: 'OAK', suffix: 'ST', streetLine: '12 N OAK ST',
    city: 'SAMPLETOWN', state: 'ZZ', zip: '00000', street: '12 N OAK ST',
    query: '12 N OAK ST, SAMPLETOWN, ZZ, 00000', cacheKey: '12 n oak st sampletown zz 00000',
    key: 'n oak st', nameOnly: 'oak'
  });
});

await check('comma-less QA fixtures peel the town and keep units on the street', () => {
  const maple = parseAddressParts('12 OAK ST MAPLE FALLS, ID 00000');
  assert.equal(maple.city, 'MAPLE FALLS');
  assert.equal(normalizeAddressForGeocode('12 OAK ST MAPLE FALLS, ID 00000').street, '12 OAK ST');
  assert.equal(maple.state, 'ID');
  assert.equal(maple.zip, '00000');

  const unit = parseAddressParts('20 PINE WAY BLDG 1 STE 1 SAMPLETOWN, ID 00000-1234');
  assert.equal(unit.city, 'SAMPLETOWN');
  assert.equal(unit.streetLine, '20 PINE WAY BLDG 1 STE 1');
  assert.equal(unit.state, 'ID');
  assert.equal(unit.zip, '00000');
  assert.match(unit.raw, /00000-1234/);

  const hwy = parseAddressParts('5 SAMPLETOWN HWY SAMPLETOWN, ID 00000');
  assert.equal(hwy.city, 'SAMPLETOWN');
  assert.equal(normalizeAddressForGeocode('5 SAMPLETOWN HWY SAMPLETOWN, ID 00000').street, '5 SAMPLETOWN HWY');
});

await check('letter and hash units stay on the street, including MAPLE FALLS', () => {
  const cases = [
    ['9 OAK ST UNIT B SAMPLETOWN, ID 00000', 'SAMPLETOWN', '9 OAK ST UNIT B'],
    ['9 OAK ST STE A SAMPLETOWN, ID 00000', 'SAMPLETOWN', '9 OAK ST STE A'],
    ['9 OAK ST #4 SAMPLETOWN, ID 00000', 'SAMPLETOWN', '9 OAK ST #4'],
    ['9 OAK ST BLDG A SAMPLETOWN, ID 00000', 'SAMPLETOWN', '9 OAK ST BLDG A'],
    ['9 OAK ST APT 2B SAMPLETOWN, ID 00000', 'SAMPLETOWN', '9 OAK ST APT 2B'],
    ['9 OAK ST # 4 SAMPLETOWN, ID 00000', 'SAMPLETOWN', '9 OAK ST # 4'],
    ['9 OAK ST UNIT B MAPLE FALLS, ID 00000', 'MAPLE FALLS', '9 OAK ST UNIT B']
  ];
  for (const [address, city, streetLine] of cases) {
    const parsed = parseAddressParts(address);
    assert.equal(parsed.city, city, address);
    assert.equal(parsed.streetLine, streetLine, address);
    assert.equal(normalizeAddressForGeocode(address).city, city, address);
    assert.equal(/UNIT B|STE A|#4|BLDG A/.test(normalizeAddressForGeocode(address).city), false);
  }
  assert.equal(parseAddressParts('12 OAK ST MAPLE FALLS, ID 00000').city, 'MAPLE FALLS');
});

await check('bracket notes are stripped before any geocoder query', async () => {
  const addresses = [
    '10 PLANT RD, SAMPLETOWN, ZZ 00000 [GATE CODE NOTE]',
    '123 SAMPLE AVE SAMPLETOWN, ID 00000 [GATE CODE NOTE]'
  ];
  for (const address of addresses) {
    const payload = addressOnlyPayload(address);
    const query = normalizeAddressForGeocode(address).query;
    assert.equal(payload.city.includes('GATE'), false);
    assert.equal(/\[|\]|GATE CODE NOTE/i.test(payload.query), false);
    assert.equal(/\[|\]|GATE CODE NOTE/i.test(query), false);
    assert.equal(/SAMPLETOWN/.test(payload.city), true);
  }
  const captured = [];
  resetGeocodeThrottles();
  await geocodeAddress('10 PLANT RD, SAMPLETOWN, ZZ 00000 [GATE CODE NOTE]', {
    fetchImpl: async (url) => {
      captured.push(decodeURIComponent(String(url).replace(/\+/g, ' ')));
      return jsonResponse([]);
    },
    nominatimMinIntervalMs: 0,
    censusMinIntervalMs: 0,
    backoffMs: 0
  });
  assert.equal(captured.length >= 1, true);
  assert.equal(/GATE CODE NOTE|\[|\]/i.test(captured[0]), false);
  assert.equal(/city=SAMPLETOWN/i.test(captured[0]), true);
});

await check('pre-directional stays on the geocode street and street key', () => {
  const west = normalizeAddressForGeocode('300 W CENTER ST SAMPLETOWN, ID 00000');
  const east = normalizeAddressForGeocode('300 E CENTER ST SAMPLETOWN, ID 00000');
  assert.equal(west.street, '300 W CENTER ST');
  assert.equal(east.street, '300 E CENTER ST');
  assert.equal(west.city, 'SAMPLETOWN');
  assert.equal(east.city, 'SAMPLETOWN');
  assert.notEqual(streetKey('300 W CENTER ST SAMPLETOWN, ID 00000'), streetKey('300 E CENTER ST SAMPLETOWN, ID 00000'));
  assert.equal(streetKey('300 W CENTER ST SAMPLETOWN, ID 00000'), 'w center st');
  assert.equal(normalizeAddressForGeocode('12 OAK ST W SAMPLETOWN, ID 00000').street, '12 OAK ST W');
});

await check('comma-less neighboring towns share one street key and keep city for geocoding', async () => {
  const a = '10 OAK ST SAMPLETOWN, ZZ 00000';
  const b = '20 OAK ST OTHERVILLE, ZZ 00000';
  const c = '10 oak st sampletown, zz 00000';
  assert.equal(streetKey(a), streetKey(b));
  assert.equal(streetKey(a), 'oak st');
  assert.equal(streetKey(a), streetKey(c));
  assert.equal(parseAddressParts(a).city, 'SAMPLETOWN');
  assert.equal(parseAddressParts(b).city, 'OTHERVILLE');
  assert.equal(streetNameOnly(a), streetNameOnly(b));

  const captured = [];
  const fetchImpl = async (url) => {
    captured.push(decodeURIComponent(String(url).replace(/\+/g, ' ')));
    return jsonResponse([]);
  };
  resetGeocodeThrottles();
  await geocodeAddress(a, {
    fetchImpl, nominatimMinIntervalMs: 0, censusMinIntervalMs: 0, backoffMs: 0
  });
  assert.equal(captured.length >= 1, true);
  assert.equal(/street=10(?:\+| )OAK(?:\+| )ST/i.test(captured[0]) || /street=10 OAK ST/i.test(captured[0]), true);
  assert.equal(/city=SAMPLETOWN/i.test(captured[0]), true);
  assert.equal(/street=10(?:\+| )OAK(?:\+| )ST(?:\+| )SAMPLETOWN/i.test(captured[0]), false);
  const payload = addressOnlyPayload(a);
  assert.equal(payload.city, 'SAMPLETOWN');
  assert.equal(payload.street, '10 OAK ST');
});

await check('comma-less edge cases: highway, PO box, suffix-less, lowercase, extra spaces', () => {
  assert.equal(parseAddressParts('700 HWY 30 W SAMPLETOWN, ZZ 00000').city, 'SAMPLETOWN');
  assert.equal(normalizeAddressForGeocode('700 HWY 30 W SAMPLETOWN, ZZ 00000').street, '700 HWY 30 W');
  assert.equal(parseAddressParts('PO BOX 12 SAMPLETOWN, ZZ 00000').city, 'SAMPLETOWN');
  assert.equal(parseAddressParts('PO BOX 12 SAMPLETOWN, ZZ 00000').streetLine, 'PO BOX 12');
  assert.equal(parseAddressParts('100 BROADWAY SAMPLETOWN, ZZ 00000').city, 'SAMPLETOWN');
  assert.equal(parseAddressParts('  123   sample ave   sampletown,  zz 00000 ').city, 'SAMPLETOWN');
  assert.equal(parseAddressParts('12 NORTH SAMPLE BLVD NORTH SAMPLETOWN, ZZ 00000').city, 'NORTH SAMPLETOWN');
  assert.equal(parseAddressParts('8 SAMPLE CIR UNIT 4 SAMPLETOWN, ZZ 00000').city, 'SAMPLETOWN');
  assert.match(parseAddressParts('8 SAMPLE CIR UNIT 4 SAMPLETOWN, ZZ 00000').streetLine, /UNIT 4/);
});

await check('CLOSES AT 3 without am/pm parses as 15:00', () => {
  assert.equal(parseTimeWindows('CLOSES AT 3').closeMinutes, 15 * 60);
  assert.equal(parseTimeWindows('CLOSE AT 3').closeMinutes, 15 * 60);
  assert.equal(parseTimeWindows('closes at 3').closeMinutes, 15 * 60);
});

await check('most-unlocated threshold is a strict majority of pending stops', () => {
  assert.equal(isMostStopsUnlocated(2, 4), false);
  assert.equal(shouldUseStreetGrouping(2, 4), false);
  assert.equal(isMostStopsUnlocated(3, 4), true);
  assert.equal(shouldUseStreetGrouping(1, 4), true);
  assert.equal(isMostStopsUnlocated(2, 5), false);
  assert.equal(shouldUseStreetGrouping(3, 5), false);
  assert.equal(isMostStopsUnlocated(3, 5), true);
  assert.equal(shouldUseStreetGrouping(2, 5), true);
  assert.equal(shouldUseStreetGrouping(0, 3), true);
  assert.equal(shouldUseStreetGrouping(1, 2), true);
});

await check('nothing geocodes: street grouping, close-at-3 moves up, not a distance route', () => {
  const stops = [
    { id: 'near-a', status: 'pending', address: '10 PINE RD SAMPLETOWN, ZZ 00000', notes: '' },
    { id: 'near-b', status: 'pending', address: '20 CEDAR RD SAMPLETOWN, ZZ 00000', notes: '' },
    { id: 'far-close', status: 'pending', address: '90 OAK ST OTHERVILLE, ZZ 00000', notes: 'CLOSES AT 3' }
  ];
  const grouped = clusterByStreet(stops).map((s) => s.id);
  const result = planPendingRoute(stops, DEPOT, DEPOT, {
    routeStartMinutes: 14 * 60 + 30,
    now: fixtureNow(14, 30),
    weekday: 2
  });
  assert.equal(result.mode, 'street');
  assert.equal(result.streetGrouping, true);
  assert.equal(result.unlocatedCount, 3);
  assert.equal(result.pendingCount, 3);
  const order = result.stops.map((s) => s.id);
  assert.equal(order[0], 'far-close');
  assert.notDeepEqual(order, grouped);
  const closeStop = result.stops.find((s) => s.id === 'far-close');
  const idx = result.stops.findIndex((s) => s.id === 'far-close');
  const arrival = result.arrivals[idx];
  const warned = !!(closeStop.timeWindowWarning || (result.warnings || []).some((w) => /closing|after/i.test(w)));
  assert.equal(arrival <= 15 * 60 || warned, true);
});

await check('half located stays on the coordinate path; a majority unlocated uses street grouping', () => {
  const half = [
    { id: 'h1', status: 'pending', address: '10 OAK ST, SAMPLETOWN, ZZ 00000', lat: 20.01, lng: -20.01, notes: '' },
    { id: 'h2', status: 'pending', address: '20 OAK ST, SAMPLETOWN, ZZ 00000', lat: 20.02, lng: -20.01, notes: '' },
    { id: 'h3', status: 'pending', address: '30 PINE ST, SAMPLETOWN, ZZ 00000', notes: '' },
    { id: 'h4', status: 'pending', address: '40 PINE ST, SAMPLETOWN, ZZ 00000', notes: '' }
  ];
  const halfPlan = planPendingRoute(half, DEPOT, DEPOT, { routeStartMinutes: 9 * 60 + 30, now: fixtureNow(9, 30), weekday: 2 });
  assert.equal(halfPlan.streetGrouping, false);
  assert.notEqual(halfPlan.mode, 'street');

  const most = half.map((s, i) => (i === 0 ? s : { ...s, lat: undefined, lng: undefined }));
  most.forEach((s) => { if (s.lat == null) { delete s.lat; delete s.lng; } });
  const mostPlan = planPendingRoute(most, DEPOT, DEPOT, { routeStartMinutes: 9 * 60 + 30, now: fixtureNow(9, 30), weekday: 2 });
  assert.equal(mostPlan.mode, 'street');
  assert.equal(mostPlan.streetGrouping, true);
  assert.equal(mostPlan.unlocatedCount, 3);
  assert.equal(mostPlan.pendingCount, 4);
});

await check('partial geocode still repairs a close-at-3 window', () => {
  const stops = pendingDriven().map((s) => {
    const next = { ...s };
    if (s.id === 't33') next.notes = 'CLOSES AT 3';
    if (s.id === 't14' || s.id === 't16') {
      delete next.lat;
      delete next.lng;
    }
    return next;
  });
  const result = plan(stops, { routeStartMinutes: 14 * 60, now: fixtureNow(14, 0), weekday: 2 });
  assert.equal(result.streetGrouping, false);
  const pending = result.stops.filter((s) => s.status === 'pending');
  const idx = pending.findIndex((s) => s.id === 't33');
  const warned = !!(pending[idx].timeWindowWarning || (result.warnings || []).some((w) => /closing|after/i.test(w)));
  assert.equal(result.arrivals[idx] <= 15 * 60 || warned, true);
});

function mostlyUnlocatedRoute(total, located) {
  const stops = [];
  for (let i = 0; i < total; i++) {
    const last = i === total - 1;
    const stop = {
      id: 'u' + i,
      status: 'pending',
      address: (10 + i) + ' ' + (last ? 'OAK ST' : ('RD' + i + ' RD')) + ' SAMPLETOWN, ZZ 00000',
      notes: last ? 'CLOSES AT 3' : ''
    };
    if (i < located) {
      stop.lat = 20 + i * 0.001;
      stop.lng = -20;
    }
    stops.push(stop);
  }
  return stops;
}

function assertCloseStopCovered(result) {
  const pending = result.stops;
  const idx = pending.findIndex((s) => /CLOSES AT 3/.test(s.notes || ''));
  assert.equal(idx >= 0, true);
  const warned = !!(pending[idx].timeWindowWarning || (result.warnings || []).some((w) => /closing|after/i.test(w)));
  assert.equal(result.arrivals[idx] < 15 * 60 || warned, true);
}

await check('3 of 10 located: close-at-3 lands before 15:00 or is warned', () => {
  const result = planPendingRoute(mostlyUnlocatedRoute(10, 3), DEPOT, DEPOT, {
    routeStartMinutes: 14 * 60,
    now: fixtureNow(14, 0),
    weekday: 2
  });
  assert.equal(result.mode, 'street');
  assert.equal(result.streetGrouping, true);
  assert.equal(result.unlocatedCount, 7);
  assertCloseStopCovered(result);
});

await check('3 of 27 located: close-at-3 lands before 15:00 or is warned', () => {
  const result = planPendingRoute(mostlyUnlocatedRoute(27, 3), DEPOT, DEPOT, {
    routeStartMinutes: 14 * 60,
    now: fixtureNow(14, 0),
    weekday: 2
  });
  assert.equal(result.mode, 'street');
  assert.equal(result.streetGrouping, true);
  assert.equal(result.unlocatedCount, 24);
  assertCloseStopCovered(result);
});

function townPairStops(order) {
  const sample = kmToLatLng(0, 0);
  const other = kmToLatLng(2.2, 0);
  const rows = {
    sample: { id: 'oak-sample', status: 'pending', address: '10 OAK ST SAMPLETOWN, ZZ 00000', notes: '', expect: sample },
    other: { id: 'oak-other', status: 'pending', address: '20 OAK ST OTHERVILLE, ZZ 00000', notes: '', expect: other }
  };
  return order.map((id) => ({ ...rows[id] }));
}

async function geocodeTownPair(order) {
  resetGeocodeThrottles();
  const sample = kmToLatLng(0, 0);
  const other = kmToLatLng(2.2, 0);
  const fetchImpl = async (url) => {
    const text = decodeURIComponent(String(url).replace(/\+/g, ' ')).toUpperCase();
    if (!text.includes('NOMINATIM')) return jsonResponse([]);
    const hit = text.includes('OTHERVILLE') ? other : sample;
    const city = text.includes('OTHERVILLE') ? 'Otherville' : 'Sampletown';
    return jsonResponse([{
      lat: String(hit.lat),
      lon: String(hit.lng),
      class: 'place',
      type: 'house',
      address: { house_number: '10', city, postcode: '00000' }
    }]);
  };
  const stops = townPairStops(order).map((s) => {
    const next = { ...s };
    delete next.expect;
    return next;
  });
  return optimizeRoadRoute(stops, { ...DEPOT, ...sample }, { ...DEPOT, ...sample }, {
    fetchImpl,
    pairDistance,
    pairDuration,
    rateLimitMs: 0,
    routeStartMinutes: 9 * 60 + 30,
    now: fixtureNow(9, 30),
    weekday: 2
  });
}

await check('same street name in two towns 2.2 km apart keeps both geocodes in either order', async () => {
  assert.equal(streetKey('10 OAK ST SAMPLETOWN, ZZ 00000'), streetKey('20 OAK ST OTHERVILLE, ZZ 00000'));
  assert.notEqual(streetIdentity('10 OAK ST SAMPLETOWN, ZZ 00000'), streetIdentity('20 OAK ST OTHERVILLE, ZZ 00000'));
  assert.equal(sameStreetMates('10 OAK ST SAMPLETOWN, ZZ 00000', '20 OAK ST OTHERVILLE, ZZ 00000'), false);
  assert.equal(sameStreetMates('10 OAK ST', '20 OAK ST SAMPLETOWN, ZZ 00000'), true);
  const gap = haversineMeters(kmToLatLng(0, 0), kmToLatLng(2.2, 0));
  assert.equal(gap > 1500, true);
  assert.equal(gap < 2500, true);

  for (const order of [['sample', 'other'], ['other', 'sample']]) {
    const result = await geocodeTownPair(order);
    const sampleStop = result.stops.find((s) => s.id === 'oak-sample');
    const otherStop = result.stops.find((s) => s.id === 'oak-other');
    assert.equal(Number.isFinite(sampleStop.lat) && Number.isFinite(sampleStop.lng), true);
    assert.equal(Number.isFinite(otherStop.lat) && Number.isFinite(otherStop.lng), true);
    assert.equal(sampleStop.needsPin === true, false);
    assert.equal(otherStop.needsPin === true, false);
    assert.equal(haversineMeters(sampleStop, kmToLatLng(0, 0)) < 50, true);
    assert.equal(haversineMeters(otherStop, kmToLatLng(2.2, 0)) < 50, true);
  }
});

await check('same-town 5 km street outlier is still rejected in either order', async () => {
  const home = kmToLatLng(0, 0);
  const mateB = kmToLatLng(0.05, 0);
  const far = kmToLatLng(5, 0);
  assert.equal(haversineMeters(home, far) > 1500, true);

  async function run(order) {
    resetGeocodeThrottles();
    const fetchImpl = async (url) => {
      if (!String(url).includes('nominatim')) return jsonResponse([]);
      return jsonResponse([{
        lat: String(far.lat),
        lon: String(far.lng),
        class: 'place',
        type: 'house',
        address: { house_number: '30', city: 'Sampletown', postcode: '00000' }
      }]);
    };
    const rows = {
      mateA: { id: 'mate-a', status: 'pending', address: '10 OAK ST SAMPLETOWN, ZZ 00000', notes: '', ...home },
      outlier: { id: 'outlier', status: 'pending', address: '30 OAK ST SAMPLETOWN, ZZ 00000', notes: '' },
      mateB: { id: 'mate-b', status: 'pending', address: '20 OAK ST SAMPLETOWN, ZZ 00000', notes: '', ...mateB }
    };
    return optimizeRoadRoute(order.map((id) => ({ ...rows[id] })), { ...DEPOT, ...home }, { ...DEPOT, ...home }, {
      fetchImpl,
      pairDistance,
      pairDuration,
      rateLimitMs: 0,
      routeStartMinutes: 9 * 60 + 30,
      now: fixtureNow(9, 30),
      weekday: 2
    });
  }

  for (const order of [['mateA', 'outlier', 'mateB'], ['mateB', 'outlier', 'mateA']]) {
    const result = await run(order);
    const outlier = result.stops.find((s) => s.id === 'outlier');
    const keptFar = Number.isFinite(outlier.lat) && haversineMeters(outlier, far) < 50;
    assert.equal(keptFar, false);
    assert.equal(outlier.needsPin, true);
    assert.equal(result.stops.find((s) => s.id === 'mate-a').needsPin === true, false);
    assert.equal(result.stops.find((s) => s.id === 'mate-b').needsPin === true, false);
  }
});

await check('street-grouping drive estimate honors params.unlocatedLegDriveMinutes', () => {
  const stops = [
    { id: 'p1', status: 'pending', address: '10 PINE RD SAMPLETOWN, ZZ 00000', notes: '' },
    { id: 'p2', status: 'pending', address: '20 CEDAR RD SAMPLETOWN, ZZ 00000', notes: '' },
    { id: 'p3', status: 'pending', address: '30 OAK ST SAMPLETOWN, ZZ 00000', notes: '' }
  ];
  const short = planPendingRoute(stops, DEPOT, DEPOT, {
    routeStartMinutes: 9 * 60,
    now: fixtureNow(9, 0),
    weekday: 2,
    params: { unlocatedLegDriveMinutes: 1 }
  });
  const long = planPendingRoute(stops, DEPOT, DEPOT, {
    routeStartMinutes: 9 * 60,
    now: fixtureNow(9, 0),
    weekday: 2,
    params: { unlocatedLegDriveMinutes: 20 }
  });
  assert.equal(short.streetGrouping, true);
  assert.equal(long.arrivals[2] > short.arrivals[2], true);
  assert.equal(long.arrivals[2] - short.arrivals[2] >= 30, true);
});

function tenStopMinorityUnlocated() {
  const rows = [
    ['s1', '10 OAK ST, SAMPLETOWN, ZZ 00000', 0.2, 0.1],
    ['s2', '20 OAK ST, SAMPLETOWN, ZZ 00000', 0.4, 0.1],
    ['s3', '30 PINE ST, SAMPLETOWN, ZZ 00000', 4.8, 3.4],
    ['s4', '40 PINE ST, SAMPLETOWN, ZZ 00000', 0.6, 0.2],
    ['s5', '50 CEDAR ST, SAMPLETOWN, ZZ 00000', 0.8, 0.2],
    ['s6', '60 CEDAR ST, SAMPLETOWN, ZZ 00000', 1.0, 0.3],
    ['s7', '70 MAPLE ST, SAMPLETOWN, ZZ 00000', -3.2, 2.8],
    ['s8', '80 MAPLE ST, SAMPLETOWN, ZZ 00000', 1.2, 0.3],
    ['s9', '90 BIRCH ST, SAMPLETOWN, ZZ 00000', 1.4, 0.4],
    ['s10', '15 BIRCH ST, SAMPLETOWN, ZZ 00000', 1.6, 0.4]
  ];
  return rows.map(([id, address, east, north]) => ({
    id,
    status: 'pending',
    address,
    notes: '',
    ...kmToLatLng(east, north)
  }));
}

await check('minority unlocated stops stay at listed positions 3 and 7', () => {
  const stops = tenStopMinorityUnlocated().map((s, idx) => {
    if (idx === 2 || idx === 6) {
      const next = { ...s };
      delete next.lat;
      delete next.lng;
      return next;
    }
    return s;
  });
  const result = plan(stops);
  const order = pendingIds(result);
  assert.equal(result.streetGrouping, false);
  assert.equal(order[2], 's3');
  assert.equal(order[6], 's7');
  assert.equal(result.stops.find((s) => s.id === 's3').needsPin, true);
  assert.equal(result.stops.find((s) => s.id === 's7').needsPin, true);
  const located = order.filter((id) => id !== 's3' && id !== 's7');
  assert.equal(located.length, 8);
});

await check('distance guard keeps the listed order when it is already optimal', () => {
  const located = tenStopMinorityUnlocated();
  const optimized = plan(located);
  const listed = optimized.stops.filter((s) => s.status === 'pending' || !s.status).map((s) => ({ ...s }));
  const listedIds = listed.map((s) => s.id);
  const withGaps = listed.map((s, idx) => {
    if (idx === 2 || idx === 6) {
      const next = { ...s };
      delete next.lat;
      delete next.lng;
      return next;
    }
    return s;
  });
  const result = plan(withGaps);
  const resultLocated = routeLengthMeters(result.stops.filter((s) => Number.isFinite(s.lat)));
  const listedLocated = routeLengthMeters(withGaps.filter((s) => Number.isFinite(s.lat)));
  assert.equal(resultLocated <= listedLocated + 1, true);
  if (result.keptListedOrder) {
    assert.deepEqual(pendingIds(result), withGaps.map((s) => s.id));
    assert.equal(result.mode, 'unchanged');
  }
  assert.equal(listedIds.length, 10);
});

await check('time windows still move a close-at-3 stop when two stops are unlocated', () => {
  const stops = tenStopMinorityUnlocated().map((s, idx) => {
    const next = { ...s };
    if (idx === 2 || idx === 6) {
      delete next.lat;
      delete next.lng;
    }
    if (idx === 9) next.notes = 'CLOSES AT 3';
    return next;
  });
  const result = plan(stops, { routeStartMinutes: 14 * 60, now: fixtureNow(14, 0), weekday: 2 });
  const order = pendingIds(result);
  const idx = order.indexOf('s10');
  const stop = result.stops.find((s) => s.id === 's10');
  const warned = !!(stop.timeWindowWarning || (result.warnings || []).some((w) => /closing|after/i.test(w)));
  assert.equal(idx < 9 || warned, true);
  assert.equal(result.arrivals[idx] < 15 * 60 || warned, true);
});

function thirteenStopRoute({ unlocatedLast = true, lastNotes = '', lastOpen = false } = {}) {
  const stops = [];
  for (let i = 0; i < 13; i++) {
    const last = i === 12;
    const stop = {
      id: 's' + (i + 1),
      status: 'pending',
      address: (10 + i) + ' OAK ST, SAMPLETOWN, ZZ 00000',
      notes: last ? lastNotes : '',
      ...kmToLatLng(0.15 * i, 0.05)
    };
    if (last && unlocatedLast) {
      delete stop.lat;
      delete stop.lng;
    }
    if (last && lastOpen) stop.notes = 'OPENS AT 10';
    stops.push(stop);
  }
  return stops;
}

await check('unlocated CLOSES AT 9 listed last at 8:40 moves early enough to make 9:00', () => {
  const result = plan(thirteenStopRoute({ lastNotes: 'CLOSES AT 9' }), {
    routeStartMinutes: 8 * 60 + 40,
    now: fixtureNow(8, 40),
    weekday: 2
  });
  const order = pendingIds(result);
  const idx = order.indexOf('s13');
  const stop = result.stops.find((s) => s.id === 's13');
  assert.equal(idx < 12, true);
  assert.equal(result.arrivals[idx] <= 9 * 60, true);
  assert.equal(stop.needsPin, true);
});

await check('unlocated CLOSES AT 9 at 8:58 moves forward and warns when slot 1 still misses', () => {
  const result = plan(thirteenStopRoute({ lastNotes: 'CLOSES AT 9' }), {
    routeStartMinutes: 8 * 60 + 58,
    now: fixtureNow(8, 58),
    weekday: 2
  });
  const order = pendingIds(result);
  const idx = order.indexOf('s13');
  const stop = result.stops.find((s) => s.id === 's13');
  assert.equal(idx < 12, true);
  assert.equal(!!stop.timeWindowWarning, true);
  assert.equal(stop.timeWindowKind, 'late');
  assert.match(stop.timeWindowWarning, /after closing/i);
});

await check('unlocated stop with no time window stays in its listed slot', () => {
  const result = plan(thirteenStopRoute({ lastNotes: '' }), {
    routeStartMinutes: 8 * 60 + 40,
    now: fixtureNow(8, 40),
    weekday: 2
  });
  assert.equal(pendingIds(result)[12], 's13');
  assert.equal(result.stops.find((s) => s.id === 's13').needsPin, true);
});

await check('unlocated stop that opens later is not pulled too early', () => {
  const result = plan(thirteenStopRoute({ lastOpen: true }), {
    routeStartMinutes: 8 * 60 + 40,
    now: fixtureNow(8, 40),
    weekday: 2
  });
  const order = pendingIds(result);
  assert.equal(order[0] === 's13', false);
  assert.equal(order[12], 's13');
});

function listedDistance(stops) {
  return routeLengthMeters(stops.filter((s) => Number.isFinite(s.lat)));
}

await check('listed order that is already good stays identical', () => {
  const listed = plan(goodSweepOrder().map((s) => ({ ...s }))).stops
    .filter((s) => s.status === 'pending')
    .map((s) => ({ ...s }));
  const result = plan(listed);
  assert.deepEqual(pendingIds(result), listed.map((s) => s.id));
  assert.equal(listedDistance(result.stops) <= listedDistance(listed) + 1, true);
});

await check('two anchors keep stretches separate and only an improving stretch changes', () => {
  const rows = [
    ['a1', 0.2, 0.1], ['a2', 3.5, 0.1], ['a3', 0.4, 0.1], ['a4', 3.7, 0.1],
    ['anchor-1', 1.0, 0.2],
    ['b1', 5.0, 2.0], ['b2', 5.3, 2.0], ['b3', 5.6, 2.0],
    ['anchor-2', 6.0, 2.1],
    ['c1', 1.2, 0.3], ['c2', 1.4, 0.3], ['c3', 1.6, 0.3]
  ];
  const listed = rows.map(([id, east, north], idx) => {
    const stop = {
      id,
      status: 'pending',
      address: (10 + idx) + ' OAK ST, SAMPLETOWN, ZZ 00000',
      notes: '',
      ...kmToLatLng(east, north)
    };
    if (id.startsWith('anchor')) {
      delete stop.lat;
      delete stop.lng;
    }
    return stop;
  });
  const result = plan(listed);
  const order = pendingIds(result);
  assert.equal(order[4], 'anchor-1');
  assert.equal(order[8], 'anchor-2');
  const stretchA = order.slice(0, 4);
  const stretchB = order.slice(5, 8);
  const stretchC = order.slice(9);
  assert.deepEqual(stretchB, ['b1', 'b2', 'b3']);
  assert.notDeepEqual(stretchA, ['a1', 'a2', 'a3', 'a4']);
  assert.equal(stretchA.every((id) => id.startsWith('a')), true);
  assert.equal(stretchC.every((id) => id.startsWith('c')), true);
  assert.equal(listedDistance(result.stops) <= listedDistance(listed) + 1, true);
});

await check('no located stop crosses an unlocated anchor', () => {
  const listed = pendingDriven().map((s, idx) => {
    if (idx !== 5 && idx !== 15) return { ...s };
    const next = { ...s };
    delete next.lat;
    delete next.lng;
    return next;
  });
  const anchors = [listed[5].id, listed[15].id];
  const result = plan(listed);
  const order = pendingIds(result);
  assert.equal(order[5], anchors[0]);
  assert.equal(order[15], anchors[1]);
  const before = new Set(listed.slice(0, 5).map((s) => s.id));
  const mid = new Set(listed.slice(6, 15).map((s) => s.id));
  const after = new Set(listed.slice(16).map((s) => s.id));
  assert.equal(order.slice(0, 5).every((id) => before.has(id)), true);
  assert.equal(order.slice(6, 15).every((id) => mid.has(id)), true);
  assert.equal(order.slice(16).every((id) => after.has(id)), true);
});

await check('all-located route keeps the listed order when the optimizer is not shorter', () => {
  const listed = corridorStops();
  const result = plan(listed);
  assert.deepEqual(pendingIds(result), listed.map((s) => s.id));
  assert.equal(result.keptListedOrder, true);
  assert.equal(listedDistance(result.stops) <= listedDistance(listed) + 1, true);
});

await check('unlocated CLOSES AT 9 and CLOSES AT 10 listed last at 8:30 both make it, 9 before 10', () => {
  const stops = [];
  for (let i = 0; i < 12; i++) {
    stops.push({
      id: 's' + (i + 1),
      status: 'pending',
      address: (10 + i) + ' OAK ST, SAMPLETOWN, ZZ 00000',
      notes: '',
      ...kmToLatLng(0.12 * i, 0.04)
    });
  }
  stops.push({ id: 'close9', status: 'pending', address: '90 PINE ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSES AT 9' });
  stops.push({ id: 'close10', status: 'pending', address: '91 PINE ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSES AT 10' });
  const result = plan(stops, { routeStartMinutes: 8 * 60 + 30, now: fixtureNow(8, 30), weekday: 2 });
  const order = pendingIds(result);
  const i9 = order.indexOf('close9');
  const i10 = order.indexOf('close10');
  assert.equal(i9 < i10, true);
  assert.equal(result.arrivals[i9] <= 9 * 60, true);
  assert.equal(result.arrivals[i10] <= 10 * 60, true);
});

function spreadLocatedStops(count, spreadKm = 3) {
  const stops = [];
  for (let i = 0; i < count; i++) {
    stops.push({
      id: 's' + i,
      status: 'pending',
      address: (10 + i) + ' OAK ST, SAMPLETOWN, ZZ 00000',
      notes: '',
      ...kmToLatLng(spreadKm * i, 0.2 * ((i % 2) ? 1 : -1))
    });
  }
  return stops;
}

function planFixedNow(stops, hours, minutes) {
  return planPendingRoute(stops, DEPOT, DEPOT, {
    now: fixtureNow(hours, minutes),
    routeStartMinutes: hours * 60 + minutes,
    weekday: 2,
    routeDate: FIXTURE_DATE
  });
}

function assertCloseMoveSurvived(listed, result, id, closeMinutes) {
  const listedIdx = listed.findIndex((s) => s.id === id);
  const order = pendingIds(result);
  const idx = order.indexOf(id);
  const stop = result.stops.find((s) => s.id === id);
  assert.equal(listedIdx >= 0 && idx >= 0, true);
  assert.equal(idx < listedIdx, true);
  const warned = stop.timeWindowWarning === 'May arrive after closing.';
  assert.equal(result.arrivals[idx] <= closeMinutes || warned, true);
  return { idx, stop, warned };
}

await check('13 stops at 8:40: unlocated CLOSES AT 9 listed last makes 9:00 or warns', () => {
  const listed = spreadLocatedStops(12);
  listed.push({ id: 'U9', status: 'pending', address: '90 PINE ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSES AT 9' });
  const result = planFixedNow(listed, 8, 40);
  assert.equal(result.streetGrouping, false);
  assert.equal(listed.length, 13);
  assertCloseMoveSurvived(listed, result, 'U9', 9 * 60);
});

await check('U9 listed after U10 at 8:30 is placed before U10 and both make close or warn', () => {
  const listed = spreadLocatedStops(10);
  listed.push({ id: 'U10', status: 'pending', address: '90 PINE ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSES AT 10' });
  listed.push({ id: 'U9', status: 'pending', address: '91 PINE ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSES AT 9' });
  const result = planFixedNow(listed, 8, 30);
  assert.equal(result.streetGrouping, false);
  const u9 = assertCloseMoveSurvived(listed, result, 'U9', 9 * 60);
  const u10 = assertCloseMoveSurvived(listed, result, 'U10', 10 * 60);
  assert.equal(u9.idx < u10.idx, true);
});

await check('unlocated CLOSES AT 8 at 8:30 moves to slot 1 and warns', () => {
  const listed = spreadLocatedStops(10);
  listed.push({ id: 'U8', status: 'pending', address: '90 PINE ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSES AT 8' });
  const result = planFixedNow(listed, 8, 30);
  assert.equal(result.streetGrouping, false);
  const moved = assertCloseMoveSurvived(listed, result, 'U8', 8 * 60);
  assert.equal(moved.idx, 0);
  assert.equal(moved.stop.timeWindowWarning, 'May arrive after closing.');
});

function exactStop(id, eastKm, northKm, extra = {}) {
  return {
    id,
    status: 'pending',
    address: extra.address || (id + ' OAK ST, SAMPLETOWN, ZZ 00000'),
    notes: extra.notes || '',
    geocodeQuality: 'point',
    needsPin: false,
    ...kmToLatLng(eastKm, northKm)
  };
}

function streetLevelStop(id, eastKm, northKm, extra = {}) {
  return {
    id,
    status: 'pending',
    address: extra.address || (id + ' PINE ST, SAMPLETOWN, ZZ 00000'),
    notes: extra.notes || '',
    geocodeQuality: 'street',
    needsPin: true,
    ...kmToLatLng(eastKm, northKm)
  };
}

await check('street-level match keeps its listed slot even when its approximate point looks shorter elsewhere', () => {
  const listed = [
    exactStop('s0', 0.2, 0.05),
    exactStop('s1', 0.6, 0.05),
    streetLevelStop('street-a', 8.0, 0.05),
    exactStop('s2', 1.0, 0.05),
    exactStop('s3', 1.4, 0.05),
    exactStop('s4', 1.8, 0.05)
  ];
  const result = planPendingRoute(listed, DEPOT, DEPOT, {
    now: fixtureNow(9, 30),
    routeStartMinutes: 9 * 60 + 30,
    weekday: 2,
    routeDate: FIXTURE_DATE
  });
  assert.equal(result.streetGrouping, false);
  assert.equal(pendingIds(result)[2], 'street-a');
  assert.equal(result.stops.find((s) => s.id === 'street-a').needsPin, true);
});

await check('two street-level matches in one route both keep their listed slots', () => {
  const listed = [
    exactStop('s0', 0.2, 0.05),
    streetLevelStop('street-a', 7.5, 0.4),
    exactStop('s1', 0.7, 0.05),
    exactStop('s2', 1.1, 0.05),
    streetLevelStop('street-b', 8.2, -0.3),
    exactStop('s3', 1.5, 0.05)
  ];
  const result = planPendingRoute(listed, DEPOT, DEPOT, {
    now: fixtureNow(9, 30),
    routeStartMinutes: 9 * 60 + 30,
    weekday: 2,
    routeDate: FIXTURE_DATE
  });
  const order = pendingIds(result);
  assert.equal(result.streetGrouping, false);
  assert.equal(order[1], 'street-a');
  assert.equal(order[4], 'street-b');
});

await check('street-level CLOSES AT 9 still moves to make the close', () => {
  const listed = spreadLocatedStops(10).map((stop) => ({ ...stop, geocodeQuality: 'point', needsPin: false }));
  listed.push(streetLevelStop('street-close', 9.0, 0.2, { notes: 'CLOSES AT 9' }));
  const result = planFixedNow(listed, 8, 40);
  assert.equal(result.streetGrouping, false);
  assertCloseMoveSurvived(listed, result, 'street-close', 9 * 60);
});

await check('planned distance is never greater than the listed distance', () => {
  const fixtures = [
    pendingDriven(),
    goodSweepOrder(),
    corridorStops(),
    pendingDriven().map((s, idx) => {
      if (idx !== 4 && idx !== 12) return { ...s };
      const next = { ...s };
      delete next.lat;
      delete next.lng;
      return next;
    })
  ];
  for (const listed of fixtures) {
    const result = plan(listed.map((s) => ({ ...s })));
    assert.equal(listedDistance(result.stops) <= listedDistance(listed) + 1, true);
  }
});

await check('street grouping status copy stays pending approval and names the locate counts', async () => {
  const { STREET_GROUPING_STATUS, streetGroupingStatusText } = await import('../src/uiCopy.js');
  assert.equal(
    STREET_GROUPING_STATUS,
    'Couldn\'t locate {n} of {total} stops, so this order is only grouped by street, not by distance. Try again with a signal, or pin those stops. Undo Optimize restores your previous order.'
  );
  const text = streetGroupingStatusText(27, 27);
  assert.equal(text.includes('27 of 27'), true);
  assert.equal(/Optimized/i.test(text), false);
});

console.log('\n' + passed + ' routing checks passed');
