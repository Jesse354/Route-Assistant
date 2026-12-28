// Static allowlist of navigation apps. Custom URL templates and free-form schemes are never accepted.

const NAV_APP_TABLE = Object.freeze({
  default: Object.freeze({ id: 'default', label: 'System Default' }),
  google_maps: Object.freeze({ id: 'google_maps', label: 'Google Maps' }),
  apple_maps: Object.freeze({ id: 'apple_maps', label: 'Apple Maps' }),
  waze: Object.freeze({ id: 'waze', label: 'Waze' }),
  copilot: Object.freeze({ id: 'copilot', label: 'CoPilot (Truck GPS)' }),
  hammer: Object.freeze({ id: 'hammer', label: 'Hammer (Truck GPS)' }),
  trucker_path: Object.freeze({ id: 'trucker_path', label: 'Trucker Path (Truck GPS)' })
});

export const NAV_APPS = NAV_APP_TABLE;
export const NAV_APP_IDS = Object.freeze(Object.keys(NAV_APP_TABLE));
export const DEFAULT_NAV_APP = 'default';

const SAFE_URL_PREFIXES = Object.freeze([
  'geo:',
  'https://maps.apple.com/',
  'https://www.google.com/maps/',
  'https://waze.com/ul',
  'copilot://options',
  'https://hammerapp.com/app/route/',
  'truckerpath://cal_route'
]);

export function normalizeNavApp(id) {
  const key = String(id == null ? '' : id);
  for (let i = 0; i < NAV_APP_IDS.length; i++) {
    if (NAV_APP_IDS[i] === key) return key;
  }
  return DEFAULT_NAV_APP;
}

export function navAppLabel(id) {
  const app = NAV_APP_TABLE[normalizeNavApp(id)];
  return app ? app.label : NAV_APP_TABLE.default.label;
}

export function detectNavPlatform(ua, platformHint) {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const source = String(ua != null ? ua : ((nav && nav.userAgent) || '')) + ' ' + String(platformHint || (nav && nav.platform) || '');
  if (/iPhone|iPad|iPod/i.test(source)) return 'ios';
  if (/Android/i.test(source)) return 'android';
  if (nav && /Mac/i.test(String(nav.platform || '')) && Number(nav.maxTouchPoints) > 1) return 'ios';
  if (/Mac OS X|Macintosh|MacIntel/i.test(source)) return 'macos';
  return 'web';
}

function stripControlChars(value) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001F\u007F]/g, '');
}

export function sanitizeNavAddress(address) {
  return stripControlChars(address).trim();
}

/** Encode a navigation query value, including apostrophes that encodeURIComponent leaves raw. */
export function encodeNavComponent(value) {
  return encodeURIComponent(String(value == null ? '' : value)).replace(/'/g, '%27');
}

export function validNavCoords(stop) {
  if (!stop || typeof stop !== 'object') return null;
  const pinLat = stop.pinSet === true || stop.hasCustomPin === true
    ? (stop.pinLat != null ? stop.pinLat : (stop.locationPin && stop.locationPin.lat))
    : null;
  const pinLng = stop.pinSet === true || stop.hasCustomPin === true
    ? (stop.pinLng != null ? stop.pinLng : (stop.locationPin && stop.locationPin.lng))
    : null;
  const latRaw = pinLat != null && pinLat !== '' ? pinLat : stop.lat;
  const lngRaw = pinLng != null && pinLng !== '' ? pinLng : stop.lng;
  if (latRaw == null || lngRaw == null || latRaw === '' || lngRaw === '') return null;
  const lat = typeof latRaw === 'number' ? latRaw : Number(latRaw);
  const lng = typeof lngRaw === 'number' ? lngRaw : Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function stopHasCustomPin(stop) {
  if (!stop || typeof stop !== 'object') return false;
  if (stop.pinSet === true || stop.hasCustomPin === true) return !!validNavCoords(stop);
  if (stop.locationPin && typeof stop.locationPin === 'object') {
    return validNavCoords({ lat: stop.locationPin.lat, lng: stop.locationPin.lng }) != null;
  }
  return false;
}

function encodedAddress(stop) {
  const clean = sanitizeNavAddress(stop && stop.address);
  return clean ? encodeNavComponent(clean) : '';
}

function destinationToken(stop) {
  const coords = validNavCoords(stop);
  if (stopHasCustomPin(stop) && coords) return coords.lat + ',' + coords.lng;
  const encoded = encodedAddress(stop);
  if (encoded) return encoded;
  return coords ? (coords.lat + ',' + coords.lng) : '';
}

function googleMapsUrl(stop) {
  const dest = destinationToken(stop);
  return dest ? ('https://www.google.com/maps/dir/?api=1&destination=' + dest) : null;
}

function appleMapsUrl(stop) {
  const dest = destinationToken(stop);
  return dest ? ('https://maps.apple.com/?daddr=' + dest) : null;
}

function geoUrl(stop) {
  const coords = validNavCoords(stop);
  const encoded = encodedAddress(stop);
  if (coords) {
    const query = encoded || encodeNavComponent(coords.lat + ',' + coords.lng);
    return 'geo:' + coords.lat + ',' + coords.lng + '?q=' + query;
  }
  if (encoded) return 'geo:0,0?q=' + encoded;
  return null;
}

function defaultNavUrl(stop, platform) {
  const plat = String(platform || 'web');
  if (plat === 'ios' || plat === 'macos') return appleMapsUrl(stop);
  if (plat === 'android') return geoUrl(stop) || googleMapsUrl(stop);
  return googleMapsUrl(stop);
}

function wazeUrl(stop) {
  const coords = validNavCoords(stop);
  if (coords) return 'https://waze.com/ul?ll=' + coords.lat + ',' + coords.lng + '&navigate=yes';
  const encoded = encodedAddress(stop);
  return encoded ? ('https://waze.com/ul?q=' + encoded + '&navigate=yes') : null;
}

function copilotUrl(stop) {
  const coords = validNavCoords(stop);
  const origin = 'Start|||||||';
  if (coords) {
    return 'copilot://options?type=STOPS&stop=' + origin + '&stop=End||||||' + coords.lat + '|' + coords.lng;
  }
  const address = sanitizeNavAddress(stop && stop.address).replace(/[|=&]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!address) return null;
  return 'copilot://options?type=STOPS&stop=' + origin + '&stop=End|' + encodeNavComponent(address) + '||||||';
}

function hammerUrl(stop) {
  const coords = validNavCoords(stop);
  if (coords) {
    return 'https://hammerapp.com/app/route/current-location/' + coords.lat + ',' + coords.lng;
  }
  const encoded = encodedAddress(stop);
  return encoded ? ('https://hammerapp.com/app/route/current-location/' + encoded) : null;
}

function truckerPathUrl(stop, platform) {
  const coords = validNavCoords(stop);
  if (coords) {
    const dest = coords.lat + ',' + coords.lng;
    if (String(platform || '') === 'android') return 'truckerpath://cal_route?d_addr=' + dest;
    return 'truckerpath://cal_route?daddr=' + dest;
  }
  // Official Trucker Path launch URLs accept coordinates only. Fall back to Google Maps with the street address.
  return googleMapsUrl(stop);
}

export function isSafeNavigationUrl(url) {
  const value = String(url || '');
  if (!value || /[\u0000-\u001F\u007F\s<>"']/.test(value)) return false;
  return SAFE_URL_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export function canNavigateStop(stop) {
  return !!(validNavCoords(stop) || sanitizeNavAddress(stop && stop.address));
}

export function buildNavigationUrl(stop, navAppId, platform) {
  if (!canNavigateStop(stop)) return null;
  const app = normalizeNavApp(navAppId);
  const plat = platform || detectNavPlatform();
  let url = null;
  if (app === 'google_maps') url = googleMapsUrl(stop);
  else if (app === 'apple_maps') url = appleMapsUrl(stop);
  else if (app === 'waze') url = wazeUrl(stop);
  else if (app === 'copilot') url = copilotUrl(stop);
  else if (app === 'hammer') url = hammerUrl(stop);
  else if (app === 'trucker_path') url = truckerPathUrl(stop, plat);
  else url = defaultNavUrl(stop, plat);
  return isSafeNavigationUrl(url) ? url : null;
}

export function navigationAnchorAttrs(url) {
  if (!isSafeNavigationUrl(url)) return null;
  const https = /^https:\/\//i.test(url);
  return {
    href: url,
    rel: 'noopener noreferrer',
    target: https ? '_blank' : ''
  };
}

/**
 * popup: https opens in a new tab.
 * same-window: custom scheme (geo:, copilot://, truckerpath://) during a direct user gesture.
 * defer: custom scheme outside a user gesture — caller shows the one-tap banner and must not call window.open.
 * blocked: URL is not on the navigation allowlist.
 */
export function navigationLaunchKind(url, { userGesture = false } = {}) {
  if (!isSafeNavigationUrl(url)) return 'blocked';
  if (/^https:\/\//i.test(url)) return 'popup';
  return userGesture ? 'same-window' : 'defer';
}

/** First pending stop in current route order. Does not wrap. */
export function firstPendingStop(stops) {
  return (Array.isArray(stops) ? stops : []).find((s) => s && s.status === 'pending') || null;
}

export function normalizeAutoNavigateNextStop(value) {
  return value !== false;
}

/**
 * Auto-navigate only on a live non-completed → completed transition.
 * The app stores completed deliveries as status "done".
 */
export function shouldTriggerAutoNavigate({
  previousStatus,
  nextStatus,
  enabled,
  signedIn,
  locked
} = {}) {
  if (normalizeAutoNavigateNextStop(enabled) !== true) return false;
  if (signedIn !== true || locked === true) return false;
  if (nextStatus !== 'done') return false;
  if (previousStatus === 'done') return false;
  return true;
}

/** Next pending stop if it can be navigated; otherwise null (do not skip ahead). */
export function autoNavigateTarget(stops) {
  const next = firstPendingStop(stops);
  if (!next || !canNavigateStop(next)) return null;
  return next;
}

export function autoNavigateBannerLabel(stop, { privacyBlurred = false } = {}) {
  if (privacyBlurred) return 'Navigate to Next Stop';
  const address = sanitizeNavAddress(stop && stop.address);
  return address ? ('Navigate to ' + address) : 'Navigate to Next Stop';
}
