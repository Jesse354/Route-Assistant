// New routing UI strings for this PR. src/uiCopy.js is not on main, so these
// live in one constants block pending Jesse's copy approval.

export const ROUTE_COPY = {
  pinNeededBadge: 'Pin needed',
  pinNeededHint: 'Could not confirm this address. Pin the stop so it stays with nearby deliveries.',
  windowLate: 'May arrive after this stop closes',
  windowEarly: 'May arrive before this stop opens',
  windowLunch: 'May arrive during a closed lunch window',
  optimizedOnDevice: 'Optimized on this device.',
  pinNeededOne: '1 stop needs a pin.',
  pinNeededMany: '{n} stops need a pin.',
  openHoursOne: '1 may miss its open hours.',
  openHoursMany: '{n} may miss their open hours.',
  closeTimeOne: '1 may miss its close time.',
  closeTimeMany: '{n} may miss their close times.',
  lunchOne: '1 may miss its lunch window.',
  lunchMany: '{n} may miss their lunch windows.'
};

function countLine(n, one, many) {
  if (!n) return '';
  if (n === 1) return one;
  return many.replace('{n}', String(n));
}

export function timeWindowWarningText(kind) {
  if (kind === 'late') return ROUTE_COPY.windowLate;
  if (kind === 'early') return ROUTE_COPY.windowEarly;
  if (kind === 'avoid') return ROUTE_COPY.windowLunch;
  return '';
}

export function optimizeWarningCounts(stops) {
  const pending = (stops || []).filter((s) => !s.status || s.status === 'pending');
  let pin = 0;
  let open = 0;
  let close = 0;
  let lunch = 0;
  for (const stop of pending) {
    if (stop.needsPin) pin++;
    const warn = String(stop.timeWindowWarning || '');
    if (warn === ROUTE_COPY.windowEarly) open++;
    else if (warn === ROUTE_COPY.windowLate) close++;
    else if (warn === ROUTE_COPY.windowLunch) lunch++;
  }
  return [
    countLine(pin, ROUTE_COPY.pinNeededOne, ROUTE_COPY.pinNeededMany),
    countLine(open, ROUTE_COPY.openHoursOne, ROUTE_COPY.openHoursMany),
    countLine(close, ROUTE_COPY.closeTimeOne, ROUTE_COPY.closeTimeMany),
    countLine(lunch, ROUTE_COPY.lunchOne, ROUTE_COPY.lunchMany)
  ].filter(Boolean).join(' ');
}
