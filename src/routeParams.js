// Configurable routing defaults (spec 7.9). Tune here rather than scattering magic numbers.

export const ROUTE_PARAMS = {
  sameSiteRoadM: 80,
  sameSiteCrowM: 60,
  clusterRadiusM: 1200,
  singletonAttachM: 1800,
  plantPocketM: 600,
  penaltyLeftArrivalM: 150,
  penaltyUnprotectedLeftM: 300,
  serviceMinutesPerStop: 6,
  // Street-grouping fallback has no road matrix for unlocated legs.
  unlocatedLegDriveMinutes: 4,
  maxWaitMinutes: 10,
  corridorRoadM: 150,
  outlierStreetM: 1500,
  maxNetworkGeocodes: 80,
  nominatimMinIntervalMs: 1050,
  censusMinIntervalMs: 250,
  // Direct Census calls stay off: the public endpoint sends no CORS header.
  // The Worker route is the only Census path the PWA and APK use.
  censusGeocoderEnabled: false,
  censusWorkerEnabled: true,
  censusWorkerTimeoutMs: 9000,
  geocodeBackoffMs: 2000,
  geocodeTimeoutMs: 6000,
  osrmTimeoutMs: 9000,
  clusterTspExactMax: 12,
  inClusterExactMax: 10
};

export function routeParams(overrides = null) {
  if (!overrides || typeof overrides !== 'object') return { ...ROUTE_PARAMS };
  return { ...ROUTE_PARAMS, ...overrides };
}
