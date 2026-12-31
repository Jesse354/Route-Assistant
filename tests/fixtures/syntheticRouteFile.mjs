// Synthetic route-file fixtures. SAMPLETOWN / ZZ 00000 / accounts starting with 99.
// No real customer, address, or employer data.

export const FIXTURE_DATE = '2026-12-31';
export const OTHER_DATE = '2026-12-30';

export function sampleStop(overrides = {}) {
  return {
    t: 'T1',
    account: '99001001',
    name: 'Sample Bakery',
    street: '120 OAK ST',
    city: 'SAMPLETOWN',
    state: 'ZZ',
    zip: '00000',
    per: 1,
    products: [{ code: '01234', qty: 1 }],
    notes: 'Side door',
    ...overrides
  };
}

export function sampleRouteFile(overrides = {}) {
  return {
    kind: 'route-assistant-route',
    version: 1,
    date: FIXTURE_DATE,
    stops: [sampleStop()],
    ...overrides
  };
}

export function scanShapeFromSample(stop = sampleStop()) {
  const codes = (stop.products || []).map((item) => (item.qty == null ? item.code : item.code + ' x' + item.qty));
  const mapped = {
    stopNumber: stop.t,
    code: stop.t,
    accountNumber: stop.account,
    customerName: stop.name,
    name: stop.name,
    address: stop.street + ', ' + stop.city + ', ' + stop.state + ' ' + stop.zip,
    notes: stop.notes,
    per: stop.per,
    billingPeriod: stop.per,
    products: codes.slice(),
    tags: codes.slice(),
    productCodes: (stop.products || []).map((item) => item.code),
    willCall: stop.willCall === true
  };
  if (stop.lat != null && stop.lng != null) {
    mapped.lat = stop.lat;
    mapped.lng = stop.lng;
  }
  return mapped;
}

export function twentySevenStopRoute() {
  const stops = [];
  for (let i = 1; i <= 27; i++) {
    const t = 'T' + i;
    let account = '99001' + String(i).padStart(3, '0');
    if (i === 7) account = '99001003';
    if (i === 12) account = '99001010';
    const mergeMate = i === 7 ? 3 : (i === 12 ? 10 : i);
    const stop = sampleStop({
      t,
      account,
      name: 'Sample Stop ' + mergeMate,
      street: (100 + mergeMate) + ' MAIN ST',
      per: i === 4 || i === 9 ? 2 : 1,
      products: [{ code: '01234', qty: i === 2 ? 2 : 1 }],
      notes: i === 5 ? 'Access: <script>alert(1)</script>"><img onerror=alert(1)>' : 'Dock ' + i,
      willCall: i === 6
    });
    if (i !== 8 && i !== 15 && i !== 22) {
      stop.lat = 20 + i * 0.001;
      stop.lng = -20 - i * 0.001;
    }
    if (i === 18) {
      stop.lat = '20.1';
      stop.lng = -20.1;
    }
    stops.push(stop);
  }
  stops[0].name = 'Sample <script>alert(1)</script>';
  stops[1].notes = 'RTL \u200Fmark and zero-width \u200B space';
  return {
    kind: 'route-assistant-route',
    version: 1,
    date: FIXTURE_DATE,
    stops
  };
}

export function thirtyStopRoute() {
  const stops = [];
  for (let i = 1; i <= 30; i++) {
    const stop = sampleStop({
      t: 'T' + i,
      account: '99003' + String(i).padStart(3, '0'),
      name: 'Sample Paste Stop ' + i,
      street: (200 + i) + ' PINE ST',
      per: i === 4 ? 2 : 1,
      products: i === 2 ? [{ code: '12180' }] : [{ code: '01234', qty: i === 3 ? 0 : 1 }],
      notes: 'Dock ' + i
    });
    if (i !== 8 && i !== 15) {
      stop.lat = 20.5 + i * 0.001;
      stop.lng = -20.5 - i * 0.001;
    }
    stops.push(stop);
  }
  return {
    kind: 'route-assistant-route',
    version: 1,
    date: FIXTURE_DATE,
    stops
  };
}
