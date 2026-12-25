// Dynamic pay-period and combo pay-model calculations.

function toNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

export function dateFromKey(key) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y) return new Date();
  return new Date(y, m - 1, d);
}

export function keyFromDate(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

export function payPeriodBounds(dateKey, pay = {}) {
  const date = dateFromKey(dateKey);
  const freq = pay.frequency || 'weekly';
  const weekStart = Number.isFinite(Number(pay.weekStartDay)) ? Number(pay.weekStartDay) : 0;

  if (freq === 'monthly') {
    const start = new Date(date.getFullYear(), date.getMonth(), 1);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    return { start: keyFromDate(start), end: keyFromDate(end), label: 'Monthly' };
  }
  if (freq === 'semimonthly') {
    if (date.getDate() <= 15) {
      const start = new Date(date.getFullYear(), date.getMonth(), 1);
      const end = new Date(date.getFullYear(), date.getMonth(), 15);
      return { start: keyFromDate(start), end: keyFromDate(end), label: 'Semi-monthly' };
    }
    const start = new Date(date.getFullYear(), date.getMonth(), 16);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    return { start: keyFromDate(start), end: keyFromDate(end), label: 'Semi-monthly' };
  }

  const day = date.getDay();
  const delta = (day - weekStart + 7) % 7;
  const start = new Date(date);
  start.setDate(date.getDate() - delta);
  const span = freq === 'biweekly' ? 13 : 6;
  const end = new Date(start);
  end.setDate(start.getDate() + span);
  return {
    start: keyFromDate(start),
    end: keyFromDate(end),
    label: freq === 'biweekly' ? 'Biweekly' : 'Weekly'
  };
}

export function computeShiftHours(day, settings) {
  const pt = (day && day.phaseTimes) || {};
  const startIso = pt.started || null;
  const endIso = pt.clockedout || null;
  const pay = (settings && settings.pay) || {};
  const dayLunch = day ? toNumOrNull(day.lunchMinutes) : null;
  const defaultLunch = toNumOrNull(pay.defaultLunchMinutes);
  const lunchMin = dayLunch != null
    ? Math.max(0, Math.floor(dayLunch))
    : (defaultLunch != null ? Math.max(0, Math.floor(defaultLunch)) : 0);
  let totalHours = null;
  if (startIso && endIso) {
    const ms = new Date(endIso).getTime() - new Date(startIso).getTime() - lunchMin * 60000;
    if (Number.isFinite(ms) && ms > 0) totalHours = Math.round((ms / 3600000) * 100) / 100;
  }
  return { startIso, returnIso: pt.returned || null, endIso, lunchMin, totalHours };
}

export function computeDayEarnings(day, state) {
  const settings = (state && state.settings) || {};
  const pay = settings.pay || {};
  const stops = (day && Array.isArray(day.stops)) ? day.stops : [];
  const doneStops = stops.filter((s) => s.status === 'done').length;
  let pieces = 0;
  for (const s of stops) {
    if (s.status !== 'done') continue;
    pieces += Number(s.pieces) || 0;
    if (!s.pieces && s.counts) {
      for (const n of Object.values(s.counts)) pieces += Math.max(0, Math.floor(Number(n) || 0));
    }
  }
  const pallets = Math.max(0, Math.floor(Number(day && day.palletCount) || 0));
  const shift = computeShiftHours(day, settings);
  const hourlyRate = toNumOrNull(pay.hourlyRate);
  const stopRate = toNumOrNull(pay.stopRate);
  const pieceRate = toNumOrNull(pay.pieceRate);
  const palletRate = toNumOrNull(pay.palletRate);
  const flatDayRate = toNumOrNull(pay.flatDayRate);

  const lines = [];
  let total = 0;
  const add = (label, amount) => {
    const rounded = Math.round(amount * 100) / 100;
    lines.push({ label, amount: rounded });
    total += rounded;
  };

  if (hourlyRate != null && shift.totalHours != null) add('Hourly Pay ($' + hourlyRate.toFixed(2) + '/hr)', hourlyRate * shift.totalHours);
  if (stopRate != null) add('Stop Pay ($' + stopRate.toFixed(2) + '/stop)', stopRate * doneStops);
  if (pieceRate != null) add('Piece Pay ($' + pieceRate.toFixed(2) + '/pc)', pieceRate * pieces);
  if (palletRate != null) add('Pallet Pay ($' + palletRate.toFixed(2) + '/pallet)', palletRate * pallets);
  if (flatDayRate != null) add('Flat Day Rate ($' + flatDayRate.toFixed(2) + '/day)', flatDayRate);

  return {
    ...shift,
    doneStops,
    pieces,
    pallets,
    lines,
    total: Math.round(total * 100) / 100,
    hasPay: lines.length > 0,
    hourlyRate,
    stopRate,
    pieceRate,
    palletRate,
    flatDayRate
  };
}

export function formatMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0.00';
  return '$' + v.toFixed(2);
}
