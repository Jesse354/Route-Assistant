// Fully synthetic routing fixture. Coordinates sit on a made-up grid around
// 20 N, 20 W — not a real delivery city. Distances are precomputed haversine
// meters so tests never hit the network.

import { haversineMeters } from '../../src/geocode.js';

const ORIGIN = { lat: 20, lng: -20 };
const KM_PER_DEG_LAT = 111.32;
const KM_PER_DEG_LNG = 111.32 * Math.cos((ORIGIN.lat * Math.PI) / 180);

export function kmToLatLng(eastKm, northKm) {
  return {
    lat: ORIGIN.lat + northKm / KM_PER_DEG_LAT,
    lng: ORIGIN.lng + eastKm / KM_PER_DEG_LNG
  };
}

function stop(id, stopNumber, name, address, eastKm, northKm, extra = {}) {
  const coords = eastKm == null ? {} : kmToLatLng(eastKm, northKm);
  return {
    id,
    stopNumber,
    code: stopNumber,
    name,
    customerName: name,
    address,
    notes: extra.notes || '',
    status: extra.status || 'pending',
    area: extra.area || '',
    ...coords
  };
}

export const DEPOT = {
  id: 'depot',
  address: '10 PLANT RD, SAMPLETOWN, ZZ 00000',
  ...kmToLatLng(0, 0)
};

export const CLINIC_COORDS = kmToLatLng(0.2, 0.04);
export const OUTLIER_SOUTH = kmToLatLng(0.2, -2.36);

export const AREAS = {
  plant: ['plant-1', 'clinic', 't3'],
  east: ['t5', 't4', 't7', 't8', 't9', 't10', 't11', 't12'],
  clusterM: ['t14', 't15', 't16', 't17', 't18', 't19', 't20', 't21'],
  clusterS: ['t22', 't23', 't24'],
  northwest: ['t25', 't26', 't28'],
  west: ['t29', 't31', 't30'],
  north: ['t32', 't33']
};

export function drivenStops() {
  return [
    stop('plant-1', 'P1', 'Stop Plant-1', '20 PLANT RD, SAMPLETOWN, ZZ 00000', 0.1, 0.05, { area: 'plant' }),
    stop('clinic', 'C1', 'Stop Clinic', '101 MAIN ST, SAMPLETOWN, ZZ 00000', 0.2, 0.04, { area: 'plant', notes: 'Tue, Thur, close at 3 pm' }),
    stop('t3', 'T3', 'Acme Dental', '100 MAIN D-1, SAMPLETOWN, ZZ 00000', 0.24, 0.04, { area: 'plant' }),
    stop('t33', 'T33', 'Stop North-1', '80 RIDGE RD, SAMPLETOWN, ZZ 00000', 0.05, 1.7, { area: 'north', notes: 'Opens at 10am' }),
    stop('t21', 'T21', 'Stop M-8', '40 CEDAR RD, SAMPLETOWN, ZZ 00000', 3.9, 3.0, { area: 'clusterM' }),
    stop('t12', 'T12', 'Stop East-8', '12 BRIDGE DR, SAMPLETOWN, ZZ 00000', 6.1, 1.2, { area: 'east' }),
    stop('t15', 'T15', 'Stop M-2', '80 MAPLE LN, SAMPLETOWN, ZZ 00000', 2.5, 3.5, { area: 'clusterM' }),
    stop('t18', 'T18', 'Stop M-5', '70 CHURCH RD, SAMPLETOWN, ZZ 00000', 3.0, 3.62, { area: 'clusterM' }),
    stop('t19', 'T19', 'Stop M-6', '90 CHURCH RD, SAMPLETOWN, ZZ 00000', 3.3, 3.2, { area: 'clusterM' }),
    stop('t23', 'T23', 'Stop S-2', '187 BROOK ST, SAMPLETOWN, ZZ 00000', 1.4, 5.9, { area: 'clusterS' }),
    stop('t24', 'T24', 'Stop S-3', '210 BROOK ST, SAMPLETOWN, ZZ 00000', 1.7, 6.2, { area: 'clusterS' }),
    stop('t26', 'T26', 'Stop NW-2', '50 PINE WAY, SAMPLETOWN, ZZ 00000', -2.7, 5.5, { area: 'northwest' }),
    stop('t29', 'T29', 'Stop West-1', '33 GROVE DR, SAMPLETOWN, ZZ 00000', -3.5, 1.9, { area: 'west' }),
    stop('t31', 'T31', 'Stop West-2', '500 OAK RD, SAMPLETOWN, ZZ 00000', -3.9, 1.3, { area: 'west' }),
    stop('t30', 'T30', 'Stop West-3', '500 OAK RD APT 9, SAMPLETOWN, ZZ 00000', -3.9, 1.3, { area: 'west' }),
    stop('t5', 'T5', 'Stop East-1', '15 HILL LN, SAMPLETOWN, ZZ 00000', 3.4, 0.3, { area: 'east' }),
    stop('t10', 'T10', 'Stop East-6', '44 HILL LN, SAMPLETOWN, ZZ 00000', 5.4, 0.9, { area: 'east' }),
    stop('t9', 'T9', 'Stop East-5', '61 CREEK RD, SAMPLETOWN, ZZ 00000', 5.0, 0.5, { area: 'east' }),
    stop('t8', 'T8', 'Stop East-4', '28 CREEK RD, SAMPLETOWN, ZZ 00000', 4.6, 1.0, { area: 'east' }),
    stop('t7', 'T7', 'Stop East-3', '19 VALE ST, SAMPLETOWN, ZZ 00000', 4.2, 0.7, { area: 'east' }),
    stop('t4', 'T4', 'Stop East-2', '11 VALE ST, SAMPLETOWN, ZZ 00000', 3.9, 0.1, { area: 'east' }),
    stop('t11', 'T11', 'Stop East-7', '88 CREEK RD, SAMPLETOWN, ZZ 00000', 5.8, 0.4, { area: 'east' }),
    stop('t14', 'T14', 'Stop M-1', '200 MAPLE LN, SAMPLETOWN, ZZ 00000', 2.3, 3.3, { area: 'clusterM' }),
    stop('t16', 'T16', 'Stop M-3', '50 MAPLE LN, SAMPLETOWN, ZZ 00000', 2.55, 3.62, { area: 'clusterM' }),
    stop('t17', 'T17', 'Stop M-4', '72 CHURCH RD, SAMPLETOWN, ZZ 00000', 2.9, 3.7, { area: 'clusterM' }),
    stop('t20', 'T20', 'Stop M-7', '25 CEDAR RD, SAMPLETOWN, ZZ 00000', 3.6, 3.4, { area: 'clusterM' }),
    stop('t22', 'T22', 'Stop S-1', '16 BROOK ST, SAMPLETOWN, ZZ 00000', 1.1, 5.5, { area: 'clusterS' }),
    stop('t25', 'T25', 'Stop NW-1', '12 PINE WAY, SAMPLETOWN, ZZ 00000', -2.3, 5.1, { area: 'northwest' }),
    stop('t28', 'T28', 'Stop NW-3', '9 PINE WAY, SAMPLETOWN, ZZ 00000', -3.1, 4.8, { area: 'northwest' }),
    stop('t32', 'T32', 'Stop North-2', '40 RIDGE RD, SAMPLETOWN, ZZ 00000', -0.25, 1.85, { area: 'north' })
  ];
}

export function skippedStops() {
  return [
    stop('t6', 'T6', 'Stop Skip-A', '5 SOUTH ST, SAMPLETOWN, ZZ 00000', 4.0, -1.5, { status: 'skipped', area: 'skip' }),
    stop('t13', 'T13', 'Stop Skip-B', '8 SOUTH ST, SAMPLETOWN, ZZ 00000', 2.0, -2.0, { status: 'skipped', area: 'skip' }),
    stop('t27', 'T27', 'Stop Skip-C', '3 SOUTH ST, SAMPLETOWN, ZZ 00000', -1.5, -1.8, { status: 'skipped', area: 'skip' })
  ];
}

export function allRouteStops() {
  return drivenStops().concat(skippedStops());
}

export function backtrackingOrder() {
  const byId = Object.fromEntries(drivenStops().map((s) => [s.id, s]));
  return [
    'plant-1', 't33', 't21', 't12', 't15', 't18', 't19', 't23', 't24', 't26',
    't29', 't31', 't30', 't5', 't10', 't9', 't8', 't7', 't4', 't11',
    't14', 't16', 't17', 't20', 't22', 't25', 't28', 't32', 'clinic', 't3'
  ].map((id) => byId[id]);
}

export function goodSweepOrder() {
  const byId = Object.fromEntries(drivenStops().map((s) => [s.id, s]));
  return [
    'plant-1', 'clinic', 't3',
    't5', 't4', 't7', 't8', 't9', 't10', 't11', 't12',
    't14', 't15', 't16', 't17', 't18', 't19', 't20', 't21',
    't22', 't23', 't24',
    't25', 't26', 't28',
    't29', 't31', 't30',
    't32', 't33'
  ].map((id) => byId[id]);
}

export function corridorStops() {
  return [
    stop('hwy-700', 'H1', 'Stop Hwy A', '700 HIGHWAY X, SAMPLETOWN, ZZ 00000', 4.0, 0.05, { area: 'corridor' }),
    stop('hwy-900', 'H2', 'Stop Hwy B', '900 HIGHWAY X, SAMPLETOWN, ZZ 00000', 6.0, 0.05, { area: 'corridor' }),
    stop('hwy-1100', 'H3', 'Stop Hwy C', '1100 HIGHWAY X, SAMPLETOWN, ZZ 00000', 8.0, 0.05, { area: 'corridor' })
  ];
}

export function pairDistance(a, b) {
  if (!a || !b) return Infinity;
  const left = a.members ? a.members[0] : a;
  const right = b.members ? b.members[0] : b;
  if (!Number.isFinite(left.lat) || !Number.isFinite(right.lat)) return Infinity;
  return haversineMeters(left, right);
}

export function pairDuration(a, b) {
  const meters = pairDistance(a, b);
  return Number.isFinite(meters) ? meters / 12 : 1e7;
}

export function buildMatrices(points) {
  const distances = points.map((a) => points.map((b) => pairDistance(a, b)));
  const durations = distances.map((row) => row.map((m) => m / 12));
  return { distances, durations };
}

export const PRECOMPUTED = (() => {
  const points = [DEPOT].concat(allRouteStops());
  return { points, ...buildMatrices(points) };
})();

export function routeLengthMeters(ordered, start = DEPOT, end = DEPOT) {
  let total = 0;
  let prev = start;
  for (const stop of ordered) {
    if (prev && Number.isFinite(prev.lat) && Number.isFinite(stop.lat)) total += pairDistance(prev, stop);
    if (Number.isFinite(stop.lat)) prev = stop;
  }
  if (prev && end && Number.isFinite(end.lat)) total += pairDistance(prev, end);
  return total;
}

export function areaOf(stop) {
  if (!stop) return '';
  if (stop.area) return stop.area;
  for (const [area, ids] of Object.entries(AREAS)) {
    if (ids.includes(stop.id)) return area;
  }
  return stop.clusterId || '';
}
