// Route ordering: cluster-then-sweep over real road times (Nominatim/Census + OSRM)
// with an offline fallback (haversine cluster-then-sweep, or street clustering).

import { ROUTE_PARAMS, routeParams } from './routeParams.js';
import { timeWindowWarningText } from './uiCopy.js';
import {
  hasCoords as geoHasCoords,
  parseAddressParts,
  streetKey,
  streetNameOnly,
  sameStreetMates,
  geocodeAddress,
  rejectStreetOutlier,
  haversineMeters
} from './geocode.js';

const SUFFIX = {
  street: 'st', st: 'st', avenue: 'ave', ave: 'ave', av: 'ave', road: 'rd', rd: 'rd', drive: 'dr', dr: 'dr',
  lane: 'ln', ln: 'ln', boulevard: 'blvd', blvd: 'blvd', court: 'ct', ct: 'ct', way: 'way', place: 'pl', pl: 'pl',
  circle: 'cir', cir: 'cir', highway: 'hwy', hwy: 'hwy', parkway: 'pkwy', pkwy: 'pkwy', terrace: 'ter', ter: 'ter'
};
const DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'north', 'south', 'east', 'west']);

const OSRM_TABLE_URL = 'https://router.project-osrm.org/table/v1/driving/';

export function hasCoords(p) {
  return geoHasCoords(p);
}

const APPROXIMATE_QUALITIES = new Set(['street', 'outlier', 'approximate', 'wrong-city', 'failed']);

/** Exact means a saved/manual pin, a route-file pin, or an address-level geocode. */
export function hasExactCoords(stop) {
  if (!hasCoords(stop)) return false;
  if (stop.pinSet === true || stop.hasCustomPin === true) return true;
  if (stop.needsPin === true) return false;
  const quality = String(stop.geocodeQuality || stop.quality || '').toLowerCase();
  if (APPROXIMATE_QUALITIES.has(quality)) return false;
  return true;
}

/** Split "123 N Oak St Apt 2" into { num, street }. Units such as D-1 are stripped. */
export function parseAddress(address) {
  const parsed = parseAddressParts(address);
  let street = [parsed.direction, parsed.name, parsed.suffix, parsed.postDirection].filter(Boolean).join(' ').toLowerCase();
  if (!street) {
    const raw = String(address || '').split(',')[0].trim().toLowerCase();
    street = raw
      .replace(/\b(apt|apartment|suite|ste|unit|#)\b.*$/, '')
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => SUFFIX[w] || w)
      .filter((w, i) => !(i === 0 && DIRECTIONS.has(w)))
      .join(' ');
  }
  return { num: parsed.num, street };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => { clearTimeout(id); reject(new Error('Aborted')); }, { once: true });
    }
  });
}

function cloneStop(stop) {
  return stop && typeof stop === 'object' ? { ...stop } : stop;
}

function isWorkedStatus(status) {
  return status === 'done' || status === 'attempted';
}

function stopDedupeKey(stop) {
  const num = String(stop.stopNumber || stop.code || '').trim().toLowerCase();
  const addr = String(stop.address || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (num && addr) return 'n:' + num + '|' + addr;
  if (stop.id) return 'id:' + stop.id;
  return 'a:' + addr;
}

export function dedupeStops(stops) {
  const seen = new Set();
  const out = [];
  for (const stop of stops || []) {
    const key = stopDedupeKey(stop);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(stop);
  }
  return out;
}

function nodeKey(node) {
  if (!node || typeof node !== 'object') return '';
  return String(node.id || node.siteId || node.clusterId || '');
}

function metersBetween(a, b, matrix, indexOf, pairDistance) {
  if (typeof pairDistance === 'function') {
    const w = pairDistance(a, b);
    if (Number.isFinite(w)) return w;
  }
  if (matrix && indexOf && indexOf.has(a) && indexOf.has(b)) {
    const i = indexOf.get(a);
    const j = indexOf.get(b);
    const w = matrix[i] && matrix[i][j];
    if (Number.isFinite(w)) return w;
  }
  if (a && b && a.members && a.members.length && b.members && b.members.length) {
    return metersBetween(a.members[0], b.members[0], matrix, indexOf, pairDistance);
  }
  if (a && a.centroid && hasCoords(a.centroid) && hasCoords(b)) return haversineMeters(a.centroid, b);
  if (b && b.centroid && hasCoords(b.centroid) && hasCoords(a)) return haversineMeters(a, b.centroid);
  if (a && a.centroid && b && b.centroid && hasCoords(a.centroid) && hasCoords(b.centroid)) {
    return haversineMeters(a.centroid, b.centroid);
  }
  if (hasCoords(a) && hasCoords(b)) return haversineMeters(a, b);
  return Infinity;
}

function durationBetween(a, b, durationMatrix, distanceMatrix, indexOf, pairDuration, pairDistance) {
  if (typeof pairDuration === 'function') {
    const w = pairDuration(a, b);
    if (Number.isFinite(w)) return w;
  }
  if (durationMatrix && indexOf && indexOf.has(a) && indexOf.has(b)) {
    const w = durationMatrix[indexOf.get(a)][indexOf.get(b)];
    if (Number.isFinite(w)) return w;
  }
  const meters = metersBetween(a, b, distanceMatrix, indexOf, pairDistance);
  return Number.isFinite(meters) ? meters / 12 : 1e7;
}

function pairLookupFromMatrix(points, matrix) {
  const indexOf = new Map();
  (points || []).forEach((p, i) => {
    indexOf.set(p, i);
    if (p && p.id) indexOf.set('id:' + p.id, i);
  });
  const idx = (node) => {
    if (!node) return undefined;
    if (indexOf.has(node)) return indexOf.get(node);
    if (node.id && indexOf.has('id:' + node.id)) return indexOf.get('id:' + node.id);
    return undefined;
  };
  return (a, b) => {
    const left = a && a.members ? a.members[0] : a;
    const right = b && b.members ? b.members[0] : b;
    const i = idx(left);
    const j = idx(right);
    if (i != null && j != null && matrix && matrix[i]) {
      const w = matrix[i][j];
      if (Number.isFinite(w)) return w;
    }
    if (hasCoords(left) && hasCoords(right)) return haversineMeters(left, right);
    if (left && left.centroid && right && right.centroid) return haversineMeters(left.centroid, right.centroid);
    return Infinity;
  };
}

/**
 * Side-of-road hook. Disabled: current Nominatim/Census/OSRM table data does not
 * provide a reliable address side plus arrival heading. Kept so a later provider
 * can turn the default penaltyLeftArrivalM on without changing the pipeline.
 */
export function leftArrivalPenaltyMeters(_stop, _arrivalHeadingDeg, _params = ROUTE_PARAMS) {
  return 0;
}

/**
 * Unprotected-left hook. Disabled: the OSRM table does not include turn type or
 * road class. Default penaltyUnprotectedLeftM is unused until that data exists.
 */
export function unprotectedLeftPenaltyMeters(_from, _to, _params = ROUTE_PARAMS) {
  return 0;
}

function sameStreet(a, b) {
  const ka = streetKey(a.address);
  const kb = streetKey(b.address);
  if (ka && kb && ka === kb) return true;
  const na = streetNameOnly(a.address);
  const nb = streetNameOnly(b.address);
  return !!(na && nb && na === nb);
}

function sameHouseAndStreet(a, b) {
  const pa = parseAddressParts(a.address);
  const pb = parseAddressParts(b.address);
  if (pa.num == null || pb.num == null) return false;
  return pa.num === pb.num && sameStreet(a, b);
}

function linkedTogether(a, b) {
  const aLinks = [].concat(a.linkedStopIds || a.linkedIds || []);
  const bLinks = [].concat(b.linkedStopIds || b.linkedIds || []);
  return aLinks.includes(b.id) || bLinks.includes(a.id);
}

export function groupSameSiteStops(stops, {
  distanceMatrix = null,
  indexOf = null,
  pairDistance = null,
  params = ROUTE_PARAMS
} = {}) {
  const list = stops.slice();
  const parent = list.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (i, j) => {
    const a = find(i);
    const b = find(j);
    if (a !== b) parent[b] = a;
  };
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (sameHouseAndStreet(a, b) || linkedTogether(a, b)) {
        union(i, j);
        continue;
      }
      const road = metersBetween(a, b, distanceMatrix, indexOf, pairDistance);
      if (Number.isFinite(road) && road <= params.sameSiteRoadM) {
        union(i, j);
        continue;
      }
      if (hasCoords(a) && hasCoords(b) && sameStreet(a, b) && haversineMeters(a, b) <= params.sameSiteCrowM) {
        union(i, j);
      }
    }
  }
  const groups = new Map();
  list.forEach((stop, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(stop);
  });
  return Array.from(groups.values()).map((members, idx) => {
    const withC = members.filter(hasCoords);
    const centroid = withC.length
      ? {
        lat: withC.reduce((s, m) => s + m.lat, 0) / withC.length,
        lng: withC.reduce((s, m) => s + m.lng, 0) / withC.length
      }
      : {};
    return {
      id: 'site-' + idx,
      members,
      lat: centroid.lat,
      lng: centroid.lng,
      address: members[0] && members[0].address,
      notes: members.map((m) => m.notes).filter(Boolean).join(' | ')
    };
  });
}

function clusterDistance(a, b, distanceMatrix, indexOf, pairDistance) {
  return metersBetween(a, b, distanceMatrix, indexOf, pairDistance);
}

function averageLinkage(ca, cb, distanceMatrix, indexOf, pairDistance) {
  let sum = 0;
  let n = 0;
  for (const a of ca.members) {
    for (const b of cb.members) {
      const d = clusterDistance(a, b, distanceMatrix, indexOf, pairDistance);
      if (Number.isFinite(d)) { sum += d; n++; }
    }
  }
  return n ? sum / n : Infinity;
}

function nearestMembers(ca, cb, distanceMatrix, indexOf, pairDistance) {
  let best = Infinity;
  for (const a of ca.members) {
    for (const b of cb.members) {
      const d = clusterDistance(a, b, distanceMatrix, indexOf, pairDistance);
      if (d < best) best = d;
    }
  }
  return best;
}

function centroidOf(members) {
  const withC = members.filter(hasCoords);
  if (!withC.length) return null;
  return {
    lat: withC.reduce((s, m) => s + m.lat, 0) / withC.length,
    lng: withC.reduce((s, m) => s + m.lng, 0) / withC.length
  };
}

export function clusterSuperStops(superStops, depot, {
  distanceMatrix = null,
  indexOf = null,
  pairDistance = null,
  params = ROUTE_PARAMS
} = {}) {
  const plant = [];
  const rest = [];
  for (const site of superStops) {
    if (hasCoords(depot) && hasCoords(site) && haversineMeters(depot, site) <= params.plantPocketM) plant.push(site);
    else rest.push(site);
  }
  let clusters = rest.map((site, i) => ({ id: 'c' + i, sites: [site], members: site.members.slice() }));
  let merged = true;
  while (merged && clusters.length > 1) {
    merged = false;
    let bestI = -1;
    let bestJ = -1;
    let bestD = params.clusterRadiusM;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        // Spec 7.4: merge clusters whose nearest members are within clusterRadiusM.
        const d = nearestMembers(
          { members: clusters[i].sites },
          { members: clusters[j].sites },
          distanceMatrix,
          indexOf,
          pairDistance
        );
        if (d <= bestD) { bestD = d; bestI = i; bestJ = j; }
      }
    }
    if (bestI >= 0) {
      const a = clusters[bestI];
      const b = clusters[bestJ];
      a.sites = a.sites.concat(b.sites);
      a.members = a.members.concat(b.members);
      clusters.splice(bestJ, 1);
      merged = true;
    }
  }

  const kept = [];
  const singles = [];
  for (const cluster of clusters) {
    if (cluster.sites.length === 1) singles.push(cluster);
    else kept.push(cluster);
  }
  for (const single of singles) {
    let best = null;
    let bestD = params.singletonAttachM;
    for (const cluster of kept) {
      const d = nearestMembers(
        { members: single.sites },
        { members: cluster.sites },
        distanceMatrix,
        indexOf,
        pairDistance
      );
      if (d <= bestD) { bestD = d; best = cluster; }
    }
    if (best) {
      best.sites = best.sites.concat(single.sites);
      best.members = best.members.concat(single.members);
    } else {
      kept.push(single);
    }
  }

  const out = [];
  if (plant.length) {
    out.push({
      id: 'plant',
      plant: true,
      sites: plant,
      members: plant.flatMap((s) => s.members),
      centroid: centroidOf(plant)
    });
  }
  kept.forEach((cluster, i) => {
    out.push({
      id: cluster.id || ('k' + i),
      plant: false,
      sites: cluster.sites,
      members: cluster.members,
      centroid: centroidOf(cluster.sites)
    });
  });
  return out;
}

function pathCost(order, start, end, costFn) {
  let total = 0;
  let prev = start;
  for (const node of order) {
    if (prev) total += costFn(prev, node);
    prev = node;
  }
  if (prev && end) total += costFn(prev, end);
  return total;
}

function nearestNeighborOrder(nodes, start, costFn) {
  const remaining = nodes.slice();
  const route = [];
  let cur = start;
  if (!cur && remaining.length) {
    route.push(remaining.shift());
    cur = route[0];
  }
  while (remaining.length) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = cur ? costFn(cur, remaining[i]) : 0;
      if (d < bestD) { bestD = d; best = i; }
    }
    route.push(remaining.splice(best, 1)[0]);
    cur = route[route.length - 1];
  }
  return route;
}

function twoOptOrder(route, start, end, costFn) {
  let best = route.slice();
  if (best.length < 3) return best;
  let bestLen = pathCost(best, start, end, costFn);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = best.slice(0, i).concat(best.slice(i, k + 1).reverse(), best.slice(k + 1));
        const len = pathCost(cand, start, end, costFn);
        if (len + 1e-9 < bestLen) { best = cand; bestLen = len; improved = true; }
      }
    }
  }
  return best;
}

function heldKarpOrder(nodes, start, end, costFn) {
  const n = nodes.length;
  if (n === 0) return [];
  if (n === 1) return nodes.slice();
  const N = 1 << n;
  const dp = Array.from({ length: N }, () => Array(n).fill(Infinity));
  const prev = Array.from({ length: N }, () => Array(n).fill(-1));
  for (let i = 0; i < n; i++) {
    dp[1 << i][i] = start ? costFn(start, nodes[i]) : 0;
  }
  for (let mask = 1; mask < N; mask++) {
    for (let j = 0; j < n; j++) {
      if (!(mask & (1 << j))) continue;
      const prevMask = mask ^ (1 << j);
      if (!prevMask) continue;
      for (let i = 0; i < n; i++) {
        if (!(prevMask & (1 << i))) continue;
        const cand = dp[prevMask][i] + costFn(nodes[i], nodes[j]);
        if (cand < dp[mask][j]) {
          dp[mask][j] = cand;
          prev[mask][j] = i;
        }
      }
    }
  }
  const full = N - 1;
  let bestJ = 0;
  let bestCost = Infinity;
  for (let j = 0; j < n; j++) {
    const extra = end ? costFn(nodes[j], end) : 0;
    const c = dp[full][j] + extra;
    if (c < bestCost) { bestCost = c; bestJ = j; }
  }
  const orderIdx = [];
  let mask = full;
  let j = bestJ;
  while (j !== -1 && orderIdx.length < n) {
    orderIdx.push(j);
    const i = prev[mask][j];
    mask ^= 1 << j;
    j = i;
  }
  orderIdx.reverse();
  return orderIdx.map((i) => nodes[i]);
}

function lastClusterHeadsHome(order, depot) {
  if (!order.length || !hasCoords(depot)) return true;
  const last = order[order.length - 1];
  const prev = order.length > 1 ? order[order.length - 2] : depot;
  if (!hasCoords(last.centroid) || !hasCoords(prev && prev.centroid ? prev.centroid : prev)) return true;
  const from = prev.centroid || prev;
  const before = haversineMeters(from, depot);
  const after = haversineMeters(last.centroid, depot);
  return after <= before + 250;
}

function corridorFarFirstScore(order, depot) {
  if (!hasCoords(depot) || order.length < 2) return 0;
  let score = 0;
  for (let i = 1; i < order.length; i++) {
    const prevD = hasCoords(order[i - 1].centroid) ? haversineMeters(order[i - 1].centroid, depot) : 0;
    const curD = hasCoords(order[i].centroid) ? haversineMeters(order[i].centroid, depot) : 0;
    if (curD + 50 < prevD) score += 1;
  }
  return score;
}

export function orderClusters(clusters, start, end, costFn, params = ROUTE_PARAMS) {
  const plant = clusters.filter((c) => c.plant);
  const rest = clusters.filter((c) => !c.plant);
  const solve = (nodes, from, to) => {
    if (nodes.length <= params.clusterTspExactMax) return heldKarpOrder(nodes, from, to, costFn);
    return twoOptOrder(nearestNeighborOrder(nodes, from, costFn), from, to, costFn);
  };

  const candidates = [];
  if (plant.length) {
    const plantNode = plant[0];
    const afterPlant = solve(rest, plantNode, end);
    candidates.push([plantNode].concat(afterPlant));
    const beforePlant = solve(rest, start, plantNode);
    candidates.push(beforePlant.concat([plantNode]));
  } else {
    candidates.push(solve(rest, start, end));
  }

  const scored = candidates.map((order) => {
    const reversed = order.slice().reverse();
    return [order, reversed];
  }).flat();

  let best = scored[0] || [];
  let bestCost = Infinity;
  for (const order of scored) {
    if (plant.length) {
      const idx = order.findIndex((c) => c.plant);
      if (idx !== 0 && idx !== order.length - 1) continue;
    }
    const cost = pathCost(order, start, end, costFn);
    const home = lastClusterHeadsHome(order, end || start);
    const far = corridorFarFirstScore(order, start);
    const rank = cost - (home ? 15 : 0) - far * 2;
    if (rank < bestCost) { bestCost = rank; best = order; }
  }
  return best;
}

function houseNum(stop) {
  return parseAddressParts(stop.address).num;
}

function isCorridor(stops, params) {
  if (stops.length < 3) return false;
  const keys = new Map();
  for (const stop of stops) {
    const key = streetKey(stop.address) || streetNameOnly(stop.address);
    if (!key) continue;
    keys.set(key, (keys.get(key) || 0) + 1);
  }
  for (const count of keys.values()) if (count >= 3) return true;
  if (stops.every(hasCoords)) {
    const origin = stops[0];
    const along = stops.filter((s) => haversineMeters(origin, s) <= params.corridorRoadM * 20);
    return along.length >= 3 && keys.size <= 2;
  }
  return false;
}

function orderCorridor(stops, start, depot) {
  const sorted = stops.slice().sort((a, b) => {
    const na = houseNum(a);
    const nb = houseNum(b);
    if (na == null && nb == null) return 0;
    if (na == null) return 1;
    if (nb == null) return -1;
    return na - nb;
  });
  if (!hasCoords(depot) || !sorted.every(hasCoords)) return sorted;
  const farFirst = sorted.slice().sort((a, b) => haversineMeters(depot, b) - haversineMeters(depot, a));
  return farFirst;
}

function orderSiteMembers(members, start) {
  return members.slice().sort((a, b) => {
    const na = houseNum(a);
    const nb = houseNum(b);
    if (na != null && nb != null && na !== nb) {
      if (start && hasCoords(start) && hasCoords(a) && hasCoords(b)) {
        const aFirst = haversineMeters(start, a) <= haversineMeters(start, b);
        return aFirst ? -1 : 1;
      }
      return na - nb;
    }
    return String(a.address || '').localeCompare(String(b.address || ''));
  });
}

function orderClusterSites(cluster, start, end, costFn, params) {
  const sites = cluster.sites.slice();
  if (isCorridor(cluster.members, params) && cluster.members.length >= 3) {
    const orderedMembers = orderCorridor(cluster.members, start, end);
    const seen = new Set();
    const orderedSites = [];
    for (const stop of orderedMembers) {
      const site = sites.find((s) => s.members.includes(stop));
      if (site && !seen.has(site.id)) {
        seen.add(site.id);
        orderedSites.push(site);
      }
    }
    return orderedSites;
  }
  if (sites.length <= params.inClusterExactMax) {
    return heldKarpOrder(sites, start, end, costFn);
  }
  return twoOptOrder(nearestNeighborOrder(sites, start, costFn), start, end, costFn);
}

function flattenClusters(clusterOrder, start, end, costFn, params) {
  const stops = [];
  let cursor = start;
  clusterOrder.forEach((cluster, idx) => {
    const next = clusterOrder[idx + 1];
    const exit = next ? next.centroid : end;
    const sites = orderClusterSites(cluster, cursor, exit, costFn, params);
    cluster.sites = sites;
    for (const site of sites) {
      const members = orderSiteMembers(site.members, cursor);
      site.members = members;
      for (const stop of members) {
        stop.clusterId = cluster.id;
        stop.siteId = site.id;
        stops.push(stop);
        cursor = hasCoords(stop) ? stop : cursor;
      }
    }
  });
  return stops;
}

function clusterRuns(stops) {
  const runs = [];
  for (const stop of stops) {
    const id = stop.clusterId || '';
    if (!runs.length || runs[runs.length - 1] !== id) runs.push(id);
  }
  return runs;
}

function clustersIntact(stops) {
  const seen = new Set();
  let prev = null;
  for (const stop of stops) {
    const id = stop.clusterId;
    if (id !== prev) {
      if (seen.has(id)) return false;
      seen.add(id);
      prev = id;
    }
  }
  const siteSeen = new Map();
  stops.forEach((stop, i) => {
    if (!stop.siteId) return;
    if (!siteSeen.has(stop.siteId)) siteSeen.set(stop.siteId, i);
    else if (i !== siteSeen.get(stop.siteId) + 1 && stops[i - 1].siteId !== stop.siteId) return false;
    siteSeen.set(stop.siteId, i);
  });
  return true;
}

function constrainedImprove(stops, start, end, costFn) {
  let best = stops.slice();
  let bestCost = pathCost(best, start, end, costFn);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 20 && best.length >= 4) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = best.slice(0, i).concat(best.slice(i, k + 1).reverse(), best.slice(k + 1));
        if (!clustersIntact(cand)) continue;
        const c = pathCost(cand, start, end, costFn);
        if (c + 1e-6 < bestCost) { best = cand; bestCost = c; improved = true; }
      }
    }
    for (let i = 0; i < best.length; i++) {
      for (let j = 0; j < best.length; j++) {
        if (i === j) continue;
        const cand = best.slice();
        const [moved] = cand.splice(i, 1);
        cand.splice(j, 0, moved);
        if (!clustersIntact(cand)) continue;
        const c = pathCost(cand, start, end, costFn);
        if (c + 1e-6 < bestCost) { best = cand; bestCost = c; improved = true; }
      }
    }
  }
  return best;
}

const WEEKDAYS = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6
};

function parseClock(text) {
  const m = String(text || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = (m[3] || '').toLowerCase();
  if (ap.startsWith('p') && h < 12) h += 12;
  if (ap.startsWith('a') && h === 12) h = 0;
  if (!ap && h <= 7) h += 12;
  return h * 60 + min;
}

function mergeParsedWindows(windows) {
  const out = { openMinutes: null, closeMinutes: null, avoid: [], raw: '' };
  for (const win of windows) {
    if (!win) continue;
    if (win.openMinutes != null) {
      out.openMinutes = out.openMinutes == null ? win.openMinutes : Math.max(out.openMinutes, win.openMinutes);
    }
    if (win.closeMinutes != null) {
      out.closeMinutes = out.closeMinutes == null ? win.closeMinutes : Math.min(out.closeMinutes, win.closeMinutes);
    }
    if (Array.isArray(win.avoid)) out.avoid.push(...win.avoid);
    if (win.raw) out.raw = out.raw ? (out.raw + ' | ' + win.raw) : win.raw;
  }
  return out;
}

export function parseStopTimeWindows(stop, weekday = null) {
  const groups = stop && Array.isArray(stop.mergedNoteGroups) ? stop.mergedNoteGroups : [];
  if (groups.length > 1 && !stop.mergedNotesPlain) {
    return mergeParsedWindows(groups.map((group) => parseTimeWindows(group && group.notes, weekday)));
  }
  return parseTimeWindows(stop && stop.notes, weekday);
}

export function parseTimeWindows(notes, weekday = null) {
  const text = String(notes || '');
  const windows = { openMinutes: null, closeMinutes: null, avoid: [], raw: text };
  if (!text.trim()) return windows;

  const dayHits = [];
  const dayRe = /\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/gi;
  let dm;
  while ((dm = dayRe.exec(text))) {
    const key = dm[1].toLowerCase();
    if (WEEKDAYS[key] != null) dayHits.push(WEEKDAYS[key]);
  }
  const appliesToday = weekday == null || !dayHits.length || dayHits.includes(weekday);

  const open = text.match(/\bopens?\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)/i);
  if (open) windows.openMinutes = parseClock(open[1]);

  const close = text.match(/\bcloses?\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(?:\s+on\s+([a-z]+))?/i);
  if (close) {
    const dayWord = close[2] ? WEEKDAYS[close[2].toLowerCase()] : null;
    if (dayWord == null || weekday == null || dayWord === weekday) {
      if (appliesToday) windows.closeMinutes = parseClock(close[1]);
    }
  } else if (appliesToday) {
    const close2 = text.match(/\bclose\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)/i);
    if (close2) windows.closeMinutes = parseClock(close2[1]);
  }

  const lunch = text.match(/\blunch\s+(\d{1,2})(?::(\d{2}))?\s*[-–]\s*(\d{1,2})(?::(\d{2}))?/i);
  if (lunch) {
    let a = parseInt(lunch[1], 10);
    let b = parseInt(lunch[3], 10);
    if (a < 8) a += 12;
    if (b <= 8) b += 12;
    windows.avoid.push({ start: a * 60 + (lunch[2] ? parseInt(lunch[2], 10) : 0), end: b * 60 + (lunch[4] ? parseInt(lunch[4], 10) : 0) });
  }
  return windows;
}

function weekdayFromDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && value >= 0 && value <= 6) return value;
  const key = String(value).toLowerCase();
  if (WEEKDAYS[key] != null) return WEEKDAYS[key];
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.getDay();
}

function minutesNow(opts) {
  if (Number.isFinite(opts.routeStartMinutes)) return opts.routeStartMinutes;
  const d = opts.now instanceof Date ? opts.now : new Date();
  return d.getHours() * 60 + d.getMinutes();
}

function estimateArrivals(stops, start, durationFn, startMinutes, serviceMinutes, unlocatedLegMinutes = 0) {
  let t = startMinutes;
  let prev = start;
  return stops.map((stop) => {
    if (prev && hasExactCoords(prev) && hasExactCoords(stop)) t += durationFn(prev, stop) / 60;
    else if (prev && unlocatedLegMinutes > 0) {
      const sec = durationFn(prev, stop);
      t += Number.isFinite(sec) && sec > 0 ? sec / 60 : unlocatedLegMinutes;
    }
    const arrival = t;
    t += serviceMinutes;
    prev = (hasExactCoords(stop) || unlocatedLegMinutes > 0) ? stop : prev;
    return arrival;
  });
}

function windowViolation(stop, arrival, weekday) {
  const win = parseStopTimeWindows(stop, weekday);
  if (win.openMinutes != null && arrival + 0.5 < win.openMinutes) return { type: 'early', wait: win.openMinutes - arrival, win };
  if (win.closeMinutes != null && arrival > win.closeMinutes) return { type: 'late', win };
  for (const block of win.avoid) {
    if (arrival >= block.start && arrival < block.end) return { type: 'avoid', wait: block.end - arrival, win };
  }
  return null;
}

function repairTimeWindows(stops, start, durationFn, opts, params) {
  const weekday = weekdayFromDate(opts.weekday != null ? opts.weekday : opts.routeDate);
  const startMinutes = minutesNow(opts);
  let order = stops.slice();
  const warnings = [];

  const unlocatedLegMinutes = opts && opts.estimateUnlocatedLegs
    ? (Number(params.unlocatedLegDriveMinutes) || 0)
    : 0;
  const arrivalsOf = (list) => estimateArrivals(list, start, durationFn, startMinutes, params.serviceMinutesPerStop, unlocatedLegMinutes);

  const tryReorderWithin = (list, idx) => {
    const clusterId = list[idx].clusterId;
    const siteId = list[idx].siteId;
    const positions = list.map((s, i) => (s.clusterId === clusterId ? i : -1)).filter((i) => i >= 0);
    if (positions.length < 2) return list;
    const block = positions.map((i) => list[i]);
    const siteGroups = [];
    for (const stop of block) {
      const last = siteGroups[siteGroups.length - 1];
      if (last && last[0].siteId === stop.siteId) last.push(stop);
      else siteGroups.push([stop]);
    }
    const target = siteGroups.findIndex((g) => g[0].siteId === siteId);
    if (target < 0) return list;
    const moved = siteGroups.splice(target, 1)[0];
    const violation = windowViolation(list[idx], arrivalsOf(list)[idx], weekday);
    if (violation && violation.type === 'early') siteGroups.push(moved);
    else siteGroups.unshift(moved);
    const rebuilt = siteGroups.flat();
    const next = list.slice();
    positions.forEach((pos, i) => { next[pos] = rebuilt[i]; });
    return next;
  };

  const insertLateStopAtLatestSlot = (list, idx, arrivalsFn, day) => {
    const stop = list[idx];
    const win = parseStopTimeWindows(stop, day);
    if (win.closeMinutes == null || idx <= 0) return list;
    const without = list.slice();
    without.splice(idx, 1);
    let chosen = 0;
    let found = false;
    for (let slot = idx - 1; slot >= 0; slot--) {
      const cand = without.slice();
      cand.splice(slot, 0, stop);
      const arr = arrivalsFn(cand);
      if (arr[slot] > win.closeMinutes) continue;
      let pushesEarlierCloseLate = false;
      for (let j = 0; j < cand.length; j++) {
        if (j === slot) continue;
        const other = parseStopTimeWindows(cand[j], day);
        if (other.closeMinutes != null && other.closeMinutes < win.closeMinutes && arr[j] > other.closeMinutes) {
          pushesEarlierCloseLate = true;
          break;
        }
      }
      if (!pushesEarlierCloseLate) {
        chosen = slot;
        found = true;
        break;
      }
    }
    if (!found) chosen = 0;
    if (chosen === idx) return list;
    const next = without.slice();
    next.splice(chosen, 0, stop);
    return next;
  };

  const unlocatedMayMove = (stop, violation) => {
    if (hasExactCoords(stop)) return true;
    if (!violation) return false;
    // Unlocated and approximate stops stay in their listed slot unless a close
    // or lunch window requires a move. An open-later stop is not pulled forward.
    if (violation.type === 'late' || violation.type === 'avoid') return true;
    return false;
  };

  const lateCloseMoves = () => {
    const arrivals = arrivalsOf(order);
    return order
      .map((stop, i) => {
        const win = parseStopTimeWindows(stop, weekday);
        const violation = windowViolation(stop, arrivals[i], weekday);
        return { id: stop.id, close: win.closeMinutes, violation, stop };
      })
      .filter((item) => (
        item.close != null
        && item.violation
        && item.violation.type === 'late'
        && unlocatedMayMove(item.stop, item.violation)
      ))
      .sort((a, b) => a.close - b.close);
  };

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    // Several late close stops are placed earliest-close first, each at the
    // latest slot that still makes its close without making an earlier close late.
    for (const item of lateCloseMoves()) {
      const idx = order.findIndex((stop) => stop.id === item.id);
      if (idx < 0) continue;
      const current = windowViolation(order[idx], arrivalsOf(order)[idx], weekday);
      if (!current || current.type !== 'late') continue;
      const inserted = insertLateStopAtLatestSlot(order, idx, arrivalsOf, weekday);
      if (inserted !== order) {
        order = inserted;
        changed = true;
        continue;
      }
      if (!hasExactCoords(order[idx])) continue;
      const clusterId = order[idx].clusterId;
      const clusterStops = order.filter((s) => s.clusterId === clusterId);
      const rest = order.filter((s) => s.clusterId !== clusterId);
      const moved = clusterStops.concat(rest);
      if (clustersIntact(moved) && !(clusterStops[0] && clusterStops[0].clusterId === 'plant' && rest.length)) {
        order = moved;
        changed = true;
      }
    }
    const arrivals = arrivalsOf(order);
    for (let i = 0; i < order.length; i++) {
      const v = windowViolation(order[i], arrivals[i], weekday);
      if (!v) continue;
      if (!unlocatedMayMove(order[i], v)) continue;
      const repaired = tryReorderWithin(order, i);
      if (repaired !== order && clustersIntact(repaired)) {
        const nextArr = arrivalsOf(repaired);
        const nv = windowViolation(repaired.find((s) => s.id === order[i].id) || repaired[i], nextArr[repaired.findIndex((s) => s.id === order[i].id)], weekday);
        if (!nv || (nv.wait || 0) < (v.wait || 0) || nv.type !== v.type) {
          order = repaired;
          changed = true;
          break;
        }
      }
      if (v.type === 'early' || v.type === 'avoid') {
        const clusterId = order[i].clusterId;
        const clusterStops = order.filter((s) => s.clusterId === clusterId);
        const rest = order.filter((s) => s.clusterId !== clusterId);
        const moved = rest.concat(clusterStops);
        if (clustersIntact(moved)) {
          order = moved;
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }

  const arrivals = arrivalsOf(order);
  let waitBudget = 0;
  for (let i = 0; i < order.length; i++) {
    const v = windowViolation(order[i], arrivals[i] + waitBudget, weekday);
    if (!v) {
      order[i].timeWindowWarning = '';
      order[i].timeWindowKind = '';
      continue;
    }
    if ((v.type === 'early' || v.type === 'avoid') && v.wait <= params.maxWaitMinutes) {
      waitBudget += v.wait;
      order[i].timeWindowWarning = '';
      order[i].timeWindowKind = '';
      continue;
    }
    const label = timeWindowWarningText(v.type);
    order[i].timeWindowWarning = label;
    order[i].timeWindowKind = v.type;
    warnings.push(label);
  }
  return { stops: order, warnings, arrivals: arrivalsOf(order) };
}

function flagTimeWindowWarnings(stops, start, durationFn, opts, params) {
  const weekday = weekdayFromDate(opts.weekday != null ? opts.weekday : opts.routeDate);
  const startMinutes = minutesNow(opts);
  const unlocatedLegMinutes = opts && opts.estimateUnlocatedLegs
    ? (Number(params.unlocatedLegDriveMinutes) || 0)
    : 0;
  const arrivals = estimateArrivals(stops, start, durationFn, startMinutes, params.serviceMinutesPerStop, unlocatedLegMinutes);
  const warnings = [];
  let waitBudget = 0;
  stops.forEach((stop, i) => {
    const v = windowViolation(stop, arrivals[i] + waitBudget, weekday);
    if (!v) {
      stop.timeWindowWarning = '';
      stop.timeWindowKind = '';
      return;
    }
    if ((v.type === 'early' || v.type === 'avoid') && v.wait <= params.maxWaitMinutes) {
      waitBudget += v.wait;
      stop.timeWindowWarning = '';
      stop.timeWindowKind = '';
      return;
    }
    const label = timeWindowWarningText(v.type);
    stop.timeWindowWarning = label;
    stop.timeWindowKind = v.type;
    warnings.push(label);
  });
  return { stops, warnings, arrivals };
}

function sameSiteOrAccount(a, b) {
  if (!a || !b) return false;
  if (sameHouseAndStreet(a, b) || linkedTogether(a, b)) return true;
  const acctA = String(a.accountNumber || a.account || '').trim();
  const acctB = String(b.accountNumber || b.account || '').trim();
  return !!(acctA && acctB && acctA === acctB && sameStreet(a, b));
}

function locatedSequenceDistance(stops, start, end, distanceMatrix, indexOf, pairDistance) {
  let total = 0;
  let prev = start;
  for (const stop of stops || []) {
    if (hasCoords(prev) && hasCoords(stop)) total += metersBetween(prev, stop, distanceMatrix, indexOf, pairDistance);
    if (hasCoords(stop)) prev = stop;
  }
  if (hasCoords(prev) && hasCoords(end)) total += metersBetween(prev, end, distanceMatrix, indexOf, pairDistance);
  return total;
}

function fillUnlocatedListedSlots(pending, optimizedLocated) {
  const slots = new Array(pending.length).fill(null);
  const flagged = [];
  const pinnedLocated = new Set();
  pending.forEach((stop, idx) => {
    if (hasCoords(stop)) return;
    stop.needsPin = true;
    stop.geocodeQuality = stop.geocodeQuality || 'failed';
    slots[idx] = stop;
    flagged.push(stop);
  });

  // Keep same-site / same-account mates beside a pinned unlocated stop.
  pending.forEach((stop, idx) => {
    if (hasCoords(stop)) return;
    const mates = optimizedLocated.filter((located) => sameSiteOrAccount(stop, located) && !pinnedLocated.has(located.id));
    let cursor = idx;
    for (const mate of mates) {
      let placed = false;
      for (const delta of [1, -1, 2, -2]) {
        const at = cursor + delta;
        if (at < 0 || at >= slots.length || slots[at]) continue;
        slots[at] = mate;
        pinnedLocated.add(mate.id);
        placed = true;
        break;
      }
      if (!placed) break;
    }
  });

  const remaining = optimizedLocated.filter((stop) => !pinnedLocated.has(stop.id));
  let ri = 0;
  for (let i = 0; i < slots.length; i++) {
    if (!slots[i]) slots[i] = remaining[ri++];
  }
  return { stops: slots.filter(Boolean), flagged };
}

function buildIndex(points) {
  const indexOf = new Map();
  points.forEach((p, i) => indexOf.set(p, i));
  return indexOf;
}

function haversineMatrix(points) {
  return points.map((a) => points.map((b) => (hasCoords(a) && hasCoords(b) ? haversineMeters(a, b) : 1e9)));
}

function durationFromDistance(distanceMatrix) {
  return distanceMatrix.map((row) => row.map((m) => (Number.isFinite(m) ? m / 12 : 1e7)));
}

/**
 * "Most" unlocated: unlocated pending stops are a strict majority
 * (unlocated * 2 > pending). Half located is not most. Fewer than 2 located
 * stops also cannot run distance ordering, so that case uses street grouping too.
 */
export function isMostStopsUnlocated(unlocatedCount, pendingCount) {
  const total = Number(pendingCount) || 0;
  const missing = Number(unlocatedCount) || 0;
  if (total <= 0) return false;
  return missing * 2 > total;
}

export function shouldUseStreetGrouping(mappedCount, pendingCount) {
  const mapped = Number(mappedCount) || 0;
  const total = Number(pendingCount) || 0;
  const unlocated = Math.max(0, total - mapped);
  return mapped < 2 || isMostStopsUnlocated(unlocated, total);
}

function assignStreetFallbackIds(stops) {
  stops.forEach((stop, idx) => {
    const key = streetKey(stop.address) || streetNameOnly(stop.address) || ('stop-' + idx);
    stop.clusterId = 'street-' + key;
    stop.siteId = 'site-' + (stop.id || idx);
  });
  return stops;
}

function moveCloseWindowStopsEarlier(stops, weekday) {
  const withClose = [];
  const rest = [];
  for (const stop of stops) {
    const win = parseStopTimeWindows(stop, weekday);
    if (win.closeMinutes != null) withClose.push(stop);
    else rest.push(stop);
  }
  withClose.sort((a, b) => {
    const ca = parseStopTimeWindows(a, weekday).closeMinutes;
    const cb = parseStopTimeWindows(b, weekday).closeMinutes;
    return ca - cb;
  });
  return withClose.concat(rest);
}

function fallbackDurationFn(params = ROUTE_PARAMS) {
  return (a, b) => {
    if (hasCoords(a) && hasCoords(b)) return haversineMeters(a, b) / 12;
    return (Number(params.unlocatedLegDriveMinutes) || 0) * 60;
  };
}

function planStreetGroupingFallback(pending, start, opts, params) {
  const mapped = pending.filter(hasCoords);
  const unmapped = pending.filter((s) => !hasCoords(s));
  let ordered = clusterByStreet(pending);
  ordered.forEach((s) => { if (!hasCoords(s)) s.needsPin = true; });
  assignStreetFallbackIds(ordered);
  const weekday = weekdayFromDate(opts.weekday != null ? opts.weekday : opts.routeDate);
  ordered = moveCloseWindowStopsEarlier(ordered, weekday);
  const repaired = repairTimeWindows(ordered, start, fallbackDurationFn(params), { ...opts, estimateUnlocatedLegs: true }, params);
  return {
    stops: repaired.stops,
    mode: 'street',
    streetGrouping: true,
    mappedCount: mapped.length,
    unmappedCount: unmapped.length,
    unlocatedCount: unmapped.length,
    pendingCount: pending.length,
    warnings: repaired.warnings.concat(unmapped.length ? ['pin'] : []),
    clusters: [],
    distanceMeters: null,
    arrivals: repaired.arrivals
  };
}

function stretchRanges(pending) {
  const anchors = [];
  pending.forEach((stop, idx) => { if (!hasExactCoords(stop)) anchors.push(idx); });
  const bounds = [-1].concat(anchors, [pending.length]);
  const stretches = [];
  for (let i = 0; i < bounds.length - 1; i++) stretches.push({ from: bounds[i], to: bounds[i + 1] });
  return stretches;
}

function nearestLocatedProxy(pending, anchorIdx) {
  let best = null;
  let bestD = Infinity;
  pending.forEach((stop, idx) => {
    if (!hasExactCoords(stop)) return;
    const d = Math.abs(idx - anchorIdx);
    if (d < bestD) { bestD = d; best = stop; }
  });
  return best;
}

function stretchEndpoint(pending, bound, depot, isStart) {
  if (isStart && bound < 0) return depot;
  if (!isStart && bound >= pending.length) return depot;
  const anchor = pending[bound];
  if (anchor && hasExactCoords(anchor)) return anchor;
  return nearestLocatedProxy(pending, bound) || depot;
}

function stretchDistance(order, listed, stretch, start, end, pairDistance) {
  const ids = new Set();
  for (let i = stretch.from + 1; i < stretch.to; i++) ids.add(listed[i].id);
  const members = order.filter((stop) => ids.has(stop.id) && hasExactCoords(stop));
  const startPt = stretchEndpoint(listed, stretch.from, start, true);
  const endPt = stretchEndpoint(listed, stretch.to, end || start, false);
  let total = 0;
  let prev = startPt;
  for (const stop of members) {
    if (hasExactCoords(prev) && hasExactCoords(stop)) total += pairDistance(prev, stop);
    if (hasExactCoords(stop)) prev = stop;
  }
  if (hasExactCoords(prev) && hasExactCoords(endPt)) total += pairDistance(prev, endPt);
  return total;
}

function routeDistanceWithAnchors(order, listed, start, end, pairDistance) {
  return stretchRanges(listed).reduce((sum, stretch) => (
    sum + stretchDistance(order, listed, stretch, start, end, pairDistance)
  ), 0);
}

function optimizeMappedStops(mapped, start, end, opts, params) {
  if (mapped.length < 2) return { stops: mapped.slice(), clusters: [] };
  const points = [];
  if (hasCoords(start)) points.push(start);
  mapped.forEach((s) => points.push(s));
  if (hasCoords(end) && end !== start) points.push(end);
  const indexOf = buildIndex(points);
  const distanceMatrix = haversineMatrix(points);
  const durationMatrix = durationFromDistance(distanceMatrix);
  const pairDistance = opts.pairDistance || pairLookupFromMatrix(points, distanceMatrix);
  const pairDuration = opts.pairDuration || ((a, b) => {
    const meters = pairDistance(a, b);
    return Number.isFinite(meters) ? meters / 12 : 1e7;
  });
  const siteCost = (a, b) => clusterDistance(a, b, distanceMatrix, indexOf, pairDistance);
  const sites = groupSameSiteStops(mapped, { distanceMatrix, indexOf, pairDistance, params });
  const clusters = clusterSuperStops(sites, start, { distanceMatrix, indexOf, pairDistance, params });
  const clusterCost = (a, b) => {
    if (a && b && a.sites && b.sites) {
      return nearestMembers({ members: a.sites }, { members: b.sites }, distanceMatrix, indexOf, pairDistance);
    }
    const ac = a.centroid || a;
    const bc = b.centroid || b;
    if (hasCoords(ac) && hasCoords(bc)) return haversineMeters(ac, bc);
    if (hasCoords(a) && hasCoords(bc)) return haversineMeters(a, bc);
    if (hasCoords(ac) && hasCoords(b)) return haversineMeters(ac, b);
    return siteCost(a, b);
  };
  const clusterOrder = orderClusters(clusters, start, end, clusterCost, params);
  let ordered = flattenClusters(clusterOrder, start, end, (a, b) => {
    const stopA = a.members ? a.members[0] : a;
    const stopB = b.members ? b.members[0] : b;
    return durationBetween(stopA, stopB, durationMatrix, distanceMatrix, indexOf, pairDuration, pairDistance)
      + leftArrivalPenaltyMeters(stopB, null, params)
      + unprotectedLeftPenaltyMeters(stopA, stopB, params);
  }, params);
  ordered = constrainedImprove(ordered, start, end, (a, b) => durationBetween(a, b, durationMatrix, distanceMatrix, indexOf, pairDuration, pairDistance));
  return { stops: ordered, clusters: clusterOrder };
}

function revertStretchesNotShorter(current, listed, stretches, closeMovedIds, start, end, pairDistance) {
  let order = current.slice();
  for (const stretch of stretches) {
    const now = stretchDistance(order, listed, stretch, start, end, pairDistance);
    const was = stretchDistance(listed, listed, stretch, start, end, pairDistance);
    if (now < was) continue;
    const memberIds = [];
    for (let i = stretch.from + 1; i < stretch.to; i++) memberIds.push(listed[i].id);
    const listedFree = memberIds
      .filter((id) => !closeMovedIds.has(id))
      .map((id) => listed.find((s) => s.id === id));
    const slots = [];
    order.forEach((stop, idx) => {
      if (memberIds.includes(stop.id) && !closeMovedIds.has(stop.id)) slots.push(idx);
    });
    slots.forEach((idx, n) => { order[idx] = listedFree[n]; });
  }
  return order;
}

export function planPendingRoute(pendingStops, start, end, opts = {}) {
  const params = routeParams(opts.params);
  const pending = dedupeStops(pendingStops.map(cloneStop));
  pending.forEach((s) => {
    s.needsPin = s.needsPin === true;
    s.timeWindowWarning = s.timeWindowWarning || '';
    s.timeWindowKind = s.timeWindowKind || '';
  });

  const mapped = pending.filter(hasCoords);
  const unmapped = pending.filter((s) => !hasCoords(s));
  if (shouldUseStreetGrouping(mapped.length, pending.length)) {
    return planStreetGroupingFallback(pending, start, opts, params);
  }

  pending.forEach((s) => {
    if (!hasCoords(s)) {
      s.needsPin = true;
      s.geocodeQuality = s.geocodeQuality || 'failed';
    }
  });

  const pairDistance = opts.pairDistance || ((a, b) => (
    hasExactCoords(a) && hasExactCoords(b) ? haversineMeters(a, b) : Infinity
  ));
  const stretches = stretchRanges(pending);
  let candidate = pending.slice();
  let clusterOrder = [];
  for (const stretch of stretches) {
    const members = [];
    for (let i = stretch.from + 1; i < stretch.to; i++) members.push(candidate[i]);
    if (members.length < 2) continue;
    const startPt = stretchEndpoint(pending, stretch.from, start, true);
    const endPt = stretchEndpoint(pending, stretch.to, end || start, false);
    const optimized = optimizeMappedStops(members, startPt, endPt, opts, params);
    clusterOrder = optimized.clusters || clusterOrder;
    let k = 0;
    for (let i = stretch.from + 1; i < stretch.to; i++) candidate[i] = optimized.stops[k++];
  }

  const durationFn = (a, b) => {
    if (hasExactCoords(a) && hasExactCoords(b)) {
      const meters = pairDistance(a, b);
      return Number.isFinite(meters) ? meters / 12 : 1e7;
    }
    return (Number(params.unlocatedLegDriveMinutes) || 0) * 60;
  };
  // Repair runs after stretch ordering. The distance guard is last, so a
  // close-time move cannot be undone by an earlier check.
  const repaired = repairTimeWindows(candidate, start, durationFn, { ...opts, estimateUnlocatedLegs: true }, params);
  const closeMovedIds = new Set();
  repaired.stops.forEach((stop) => {
    const listedIdx = pending.findIndex((s) => s.id === stop.id);
    const nowIdx = repaired.stops.findIndex((s) => s.id === stop.id);
    const win = parseStopTimeWindows(stop, weekdayFromDate(opts.weekday != null ? opts.weekday : opts.routeDate));
    if (win.closeMinutes != null && nowIdx < listedIdx) closeMovedIds.add(stop.id);
  });
  const guarded = revertStretchesNotShorter(repaired.stops, pending, stretches, closeMovedIds, start, end, pairDistance);
  const flagged = flagTimeWindowWarnings(guarded, start, durationFn, { ...opts, estimateUnlocatedLegs: true }, params);
  const keptListedOrder = guarded.every((stop, i) => stop.id === pending[i].id);
  const distanceMeters = routeDistanceWithAnchors(guarded, pending, start, end, pairDistance);
  const warnings = flagged.warnings.concat(unmapped.length ? ['pin'] : []);
  const mode = keptListedOrder
    ? 'unchanged'
    : ((opts.distanceMatrix || opts.pairDistance) ? 'osrm' : 'coords');
  return {
    stops: flagged.stops,
    mode,
    keptListedOrder,
    streetGrouping: false,
    mappedCount: mapped.length,
    unmappedCount: unmapped.length,
    unlocatedCount: unmapped.length,
    pendingCount: pending.length,
    warnings,
    clusters: clusterOrder,
    clusterRuns: clusterRuns(flagged.stops),
    distanceMeters: Math.round(distanceMeters),
    arrivals: flagged.arrivals
  };
}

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

function lastWorkedStop(finished) {
  return [...finished].reverse().find((s) => isWorkedStatus(s.status) && hasCoords(s)) || null;
}

function resolveStart(finished, start, currentGps) {
  const lastWorked = lastWorkedStop(finished);
  if (lastWorked) return lastWorked;
  if (hasCoords(currentGps)) return currentGps;
  if (hasCoords(start)) return start;
  return start || null;
}

/**
 * Synchronous offline optimizer with pending-only guard:
 * completed / attempted / skipped stops stay fixed at the front in their current order,
 * and only pending stops are reordered. Skipped stops never become the start anchor.
 */
export function optimizePendingStops(stops, start = null, end = null, opts = {}) {
  const finished = stops.filter((s) => s.status !== 'pending');
  const pending = stops.filter((s) => s.status === 'pending');
  if (pending.length <= 1) {
    return { stops: stops.slice(), mode: 'unchanged', mappedCount: pending.filter(hasCoords).length, unmappedCount: pending.filter((s) => !hasCoords(s)).length, unlocatedCount: pending.filter((s) => !hasCoords(s)).length, pendingCount: pending.length, streetGrouping: false, warnings: [] };
  }
  const effectiveStart = resolveStart(finished, start, opts.currentGps);
  const effectiveEnd = hasCoords(end) ? end : (end || start);
  const mappedCount = pending.filter(hasCoords).length;
  const unmappedCount = pending.length - mappedCount;
  const planned = planPendingRoute(pending, effectiveStart, effectiveEnd, opts);
  return {
    stops: finished.concat(planned.stops),
    mode: planned.mode,
    streetGrouping: !!planned.streetGrouping,
    keptListedOrder: !!planned.keptListedOrder,
    mappedCount,
    unmappedCount,
    unlocatedCount: planned.unlocatedCount != null ? planned.unlocatedCount : unmappedCount,
    pendingCount: planned.pendingCount != null ? planned.pendingCount : pending.length,
    warnings: planned.warnings,
    distanceMeters: planned.distanceMeters,
    clusters: planned.clusters,
    arrivals: planned.arrivals
  };
}

export async function geocodeAddressNominatim(address, { geocodeCache = null, signal = null, timeoutMs = 6000, fetchImpl = null, siblingStops = [] } = {}) {
  const hit = await geocodeAddress(address, { geocodeCache, signal, timeoutMs, fetchImpl, siblingStops });
  if (!hit || !hasCoords(hit) || hit.rejected) return null;
  return { lat: hit.lat, lng: hit.lng, fromCache: !!hit.fromCache, quality: hit.quality, needsPin: !!hit.needsPin, side: hit.side || null };
}

export async function fetchOsrmTable(points, { signal = null, timeoutMs = 9000, fetchImpl = null } = {}) {
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn || !Array.isArray(points) || points.length < 2) return null;
  const coordStr = points.map((p) => `${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}`).join(';');
  const url = `${OSRM_TABLE_URL}${coordStr}?annotations=duration,distance`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

  try {
    const res = await fetchFn(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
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

function applyHitToStop(stop, hit) {
  if (!hit || !hasCoords(hit) || hit.rejected) {
    stop.needsPin = true;
    stop.geocodeQuality = (hit && hit.quality) || 'failed';
    return false;
  }
  stop.lat = hit.lat;
  stop.lng = hit.lng;
  stop.geocodeQuality = hit.quality || 'point';
  stop.needsPin = !!hit.needsPin || hit.quality === 'street' || hit.quality === 'approximate' || hit.quality === 'outlier';
  if (hit.side) stop.addressSide = hit.side;
  return true;
}

/**
 * Full async real-road optimizer:
 * 1. Keeps completed/attempted/skipped stops untouched at the front.
 * 2. Geocodes unmapped pending stops + depots (pin → cache → Nominatim → Census Worker).
 * 3. Cluster-then-sweep on the OSRM matrix, with time-window repair.
 * 4. Falls back to offline coords / street clustering if offline or API fails.
 */
export async function optimizeRoadRoute(stops, start = null, end = null, {
  geocodeCache = null,
  onProgress = null,
  signal = null,
  maxNetworkGeocodes = ROUTE_PARAMS.maxNetworkGeocodes,
  fetchImpl = null,
  distanceMatrix = null,
  durationMatrix = null,
  pairDistance = null,
  pairDuration = null,
  routeDate = null,
  routeStartMinutes = null,
  now = null,
  weekday = null,
  currentGps = null,
  rateLimitMs = ROUTE_PARAMS.nominatimMinIntervalMs,
  params = null
} = {}) {
  const finished = stops.filter((s) => s.status !== 'pending');
  const pending = stops.filter((s) => s.status === 'pending');
  if (pending.length <= 1) {
    return { stops: stops.slice(), mode: 'unchanged', durationSec: null, distanceMeters: null, geocodedCount: 0, unmappedCount: 0, warnings: [] };
  }

  const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  const planOpts = { routeDate, routeStartMinutes, now, weekday, currentGps, params };
  if (!online && !distanceMatrix) {
    const fb = optimizePendingStops(stops, start, end, planOpts);
    return { ...fb, durationSec: null, distanceMeters: fb.distanceMeters || null, geocodedCount: 0 };
  }

  let geocodedCount = 0;
  let networkCalls = 0;
  const siblings = pending.concat(start && start.address ? [start] : [], end && end.address ? [end] : []);

  async function ensureCoords(obj) {
    if (!obj) return null;
    if (hasCoords(obj) && (obj.pinSet || obj.hasCustomPin)) return obj;
    if (hasCoords(obj)) return obj;
    if (!obj.address || networkCalls >= maxNetworkGeocodes) {
      if (!hasCoords(obj)) obj.needsPin = true;
      return obj;
    }
    const hit = await geocodeAddress(obj, {
      geocodeCache,
      siblingStops: siblings,
      fetchImpl,
      signal,
      nominatimMinIntervalMs: rateLimitMs,
      censusMinIntervalMs: rateLimitMs > 0 ? ROUTE_PARAMS.censusMinIntervalMs : 0,
      backoffMs: rateLimitMs > 0 ? ROUTE_PARAMS.geocodeBackoffMs : 0
    });
    if (hit && hasCoords(hit) && !hit.rejected) {
      const streetMates = siblings.filter((s) => s !== obj && hasCoords(s) && sameStreetMates(s.address, obj.address));
      const checked = rejectStreetOutlier(hit, streetMates);
      if (checked.rejected) {
        applyHitToStop(obj, checked);
      } else {
        applyHitToStop(obj, hit);
        geocodedCount++;
      }
      if (!hit.fromCache) networkCalls++;
    } else {
      applyHitToStop(obj, hit);
    }
    return obj;
  }

  let effectiveStart = resolveStart(finished, start && (hasCoords(start) || start.address) ? { ...start } : start, currentGps);
  let effectiveEnd = end && (hasCoords(end) || end.address) ? { ...end } : (start ? { ...start } : null);

  if (effectiveStart && !effectiveStart.id) effectiveStart.id = 'depot-start';
  if (effectiveEnd && !effectiveEnd.id) effectiveEnd.id = effectiveEnd === effectiveStart || (start && end && start.address === end.address) ? 'depot-start' : 'depot-end';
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
  if (!shouldUseStreetGrouping(mapped.length, pending.length) && mapped.length <= 95) {
    if (onProgress) onProgress({ stage: 'routing', current: mapped.length, total: mapped.length });
    let table = null;
    if (pairDistance) {
      const planned = planPendingRoute(pending, effectiveStart, effectiveEnd, {
        ...planOpts,
        pairDistance,
        pairDuration
      });
      return {
        stops: finished.concat(planned.stops),
        mode: planned.streetGrouping ? 'street' : planned.mode,
        streetGrouping: !!planned.streetGrouping,
        keptListedOrder: !!planned.keptListedOrder,
        durationSec: null,
        distanceMeters: planned.distanceMeters,
        geocodedCount,
        unmappedCount: planned.stops.filter((s) => !hasCoords(s) || s.needsPin).length,
        unlocatedCount: planned.unlocatedCount,
        pendingCount: planned.pendingCount,
        warnings: planned.warnings,
        arrivals: planned.arrivals
      };
    }
    if (distanceMatrix && durationMatrix) {
      table = { distances: distanceMatrix, durations: durationMatrix };
    } else {
      const points = [];
      if (hasCoords(effectiveStart)) points.push(effectiveStart);
      mapped.forEach((s) => points.push(s));
      if (hasCoords(effectiveEnd)) points.push(effectiveEnd);
      table = await fetchOsrmTable(points, { signal, fetchImpl });
      if (table) {
        table._points = points;
      }
    }

    if (table && (table.durations || table.distances)) {
      const points = table._points || (() => {
        const pts = [];
        if (hasCoords(effectiveStart)) pts.push(effectiveStart);
        mapped.forEach((s) => pts.push(s));
        if (hasCoords(effectiveEnd) && effectiveEnd !== effectiveStart) pts.push(effectiveEnd);
        return pts;
      })();
      const pairDistance = pairLookupFromMatrix(points, table.distances || durationFromDistance(table.durations.map((row) => row.map((s) => s * 12))));
      const pairDuration = pairLookupFromMatrix(points, table.durations);
      const planned = planPendingRoute(pending, effectiveStart, effectiveEnd, {
        ...planOpts,
        pairDistance,
        pairDuration
      });
      return {
        stops: finished.concat(planned.stops),
        mode: planned.streetGrouping ? 'street' : planned.mode,
        streetGrouping: !!planned.streetGrouping,
        keptListedOrder: !!planned.keptListedOrder,
        durationSec: null,
        distanceMeters: planned.distanceMeters,
        geocodedCount,
        unmappedCount: planned.stops.filter((s) => !hasCoords(s) || s.needsPin).length,
        unlocatedCount: planned.unlocatedCount,
        pendingCount: planned.pendingCount,
        warnings: planned.warnings,
        arrivals: planned.arrivals
      };
    }
  }

  const fb = optimizePendingStops(stops, effectiveStart, effectiveEnd, planOpts);
  return {
    ...fb,
    durationSec: null,
    distanceMeters: fb.distanceMeters || null,
    geocodedCount
  };
}

export function orderedRouteDistanceMeters(stops, start = null, end = null, distanceMatrix = null, indexOf = null) {
  let total = 0;
  let prev = start;
  for (const stop of stops || []) {
    if (prev && hasCoords(prev) && hasCoords(stop)) total += metersBetween(prev, stop, distanceMatrix, indexOf);
    if (hasCoords(stop)) prev = stop;
  }
  if (prev && hasCoords(end)) total += metersBetween(prev, end, distanceMatrix, indexOf);
  return total;
}

export { ROUTE_PARAMS, routeParams };
export { geocodeAddress, normalizeAddressForGeocode, addressOnlyPayload, geocodePointAddressProvider, streetIdentity, sameStreetMates } from './geocode.js';
