// Shift timestamps and duration helpers. Employee pay rates are not calculated.

function toNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function computeShiftHours(day) {
  const pt = (day && day.phaseTimes) || {};
  const startIso = pt.started || null;
  const endIso = pt.clockedout || null;
  const dayLunch = day ? toNumOrNull(day.lunchMinutes) : null;
  const lunchMin = dayLunch != null ? Math.max(0, Math.floor(dayLunch)) : 0;
  let totalHours = null;
  if (startIso && endIso) {
    const ms = new Date(endIso).getTime() - new Date(startIso).getTime() - lunchMin * 60000;
    if (Number.isFinite(ms) && ms > 0) totalHours = Math.round((ms / 3600000) * 100) / 100;
  }
  return { startIso, returnIso: pt.returned || null, endIso, lunchMin, totalHours };
}

export function computeDayDeliverySummary(day, state) {
  const settings = (state && state.settings) || {};
  const itemTypes = Array.isArray(settings.itemTypes) ? settings.itemTypes : [];
  const stops = (day && Array.isArray(day.stops)) ? day.stops : [];
  const doneStops = stops.filter((s) => s.status === 'done').length;
  const attemptedStops = stops.filter((s) => s.status === 'attempted').length;
  const skippedStops = stops.filter((s) => s.status === 'skipped').length;
  let pieces = 0;
  for (const s of stops) {
    if (s.status !== 'done') continue;
    pieces += Number(s.pieces) || 0;
    if (!s.pieces && s.counts) {
      for (const n of Object.values(s.counts)) pieces += Math.max(0, Math.floor(Number(n) || 0));
    }
  }
  const shift = computeShiftHours(day);
  return {
    ...shift,
    doneStops,
    attemptedStops,
    skippedStops,
    pieces,
    itemTypes
  };
}
