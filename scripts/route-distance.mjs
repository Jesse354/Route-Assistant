#!/usr/bin/env node
// Dev-only helper: compute route distance for an ordered stop list.
// Usage:
//   node scripts/route-distance.mjs path/to/ordered-stops.json
// JSON may be an array of {lat,lng} or { stops, start, end }.
// Uses haversine by default. Pass --osrm to query the public OSRM route service.
// Keep real customer data off-repo; this script does not write files.

import fs from 'node:fs';
import { haversineMeters } from '../src/geocode.js';

function usage() {
  console.error('Usage: node scripts/route-distance.mjs <ordered-stops.json> [--osrm]');
  process.exit(1);
}

const args = process.argv.slice(2).filter((a) => a !== '--osrm');
const useOsrm = process.argv.includes('--osrm');
if (!args[0]) usage();

const raw = JSON.parse(fs.readFileSync(args[0], 'utf8'));
const stops = Array.isArray(raw) ? raw : (raw.stops || []);
const start = Array.isArray(raw) ? null : (raw.start || null);
const end = Array.isArray(raw) ? null : (raw.end || raw.start || null);

function hasCoords(p) {
  return p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
}

function pathMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineMeters(points[i - 1], points[i]);
  return total;
}

const ordered = [];
if (hasCoords(start)) ordered.push({ lat: Number(start.lat), lng: Number(start.lng) });
for (const stop of stops) {
  if (hasCoords(stop)) ordered.push({ lat: Number(stop.lat), lng: Number(stop.lng) });
}
if (hasCoords(end)) ordered.push({ lat: Number(end.lat), lng: Number(end.lng) });

if (ordered.length < 2) {
  console.error('Need at least two coordinates.');
  process.exit(1);
}

let meters = pathMeters(ordered);
let source = 'haversine';

if (useOsrm) {
  const coords = ordered.map((p) => p.lng.toFixed(6) + ',' + p.lat.toFixed(6)).join(';');
  const url = 'https://router.project-osrm.org/route/v1/driving/' + coords + '?overview=false';
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    console.error('OSRM request failed:', res.status);
    process.exit(1);
  }
  const json = await res.json();
  if (json.code !== 'Ok' || !json.routes || !json.routes[0]) {
    console.error('OSRM did not return a route.');
    process.exit(1);
  }
  meters = json.routes[0].distance;
  source = 'osrm';
}

const km = meters / 1000;
const mi = km * 0.621371;
console.log(JSON.stringify({
  source,
  stops: stops.length,
  meters: Math.round(meters),
  km: Number(km.toFixed(2)),
  miles: Number(mi.toFixed(2))
}, null, 2));
