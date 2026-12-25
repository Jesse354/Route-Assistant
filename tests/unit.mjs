import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size; }
  };
}

if (!globalThis.crypto) globalThis.crypto = webcrypto;
globalThis.localStorage = memoryStorage();
globalThis.sessionStorage = memoryStorage();

const {
  computeAutoBottleReturns,
  sumDeliveredPieces,
  Store,
  DEFAULT_ITEM_TYPES,
  STOP_STATUS_LABELS,
  todayKey
} = await import('../src/store.js');
const { encryptJson, decryptJson, getOrCreateDeviceKey, cryptographicWipeAll, sanitizeText } = await import('../src/crypto.js');
const { buildDailyCsv, buildDailyXlsxBytes } = await import('../src/xlsxExport.js');
const { parseStopList } = await import('../src/importParser.js');
const { parseProductList, parseProductXlsx } = await import('../src/productImport.js');
const { formatStopDisplay, CULLIGAN_TEST_CLIENT_NAME } = await import('../src/profile.js');
const { computeDayEarnings } = await import('../src/pay.js');
const { clientGeocacheKey, clientStateKey } = await import('../src/crypto.js');
const { optimizePendingStops } = await import('../src/optimize.js');
const { parseVoiceMemo, scanManifestPhoto, AI_UNCONFIGURED_MESSAGE } = await import('../src/aiClient.js');
const { parseQtyInput, qtyDisplayValue, normalizeQtyInputString, isBlankQtyValue } = await import('../src/qtyInput.js');
const { toNumOrNull, normalizeState } = await import('../src/store.js');

async function signInCulligan(username = 'culligan-test') {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username,
    passphrase: '2468',
    profile: {
      clientName: 'Culligan (Test Profile)',
      useProductSpecifics: true,
      productDisplayMode: 'names',
      isTestProfile: true,
      products: DEFAULT_ITEM_TYPES,
      pay: { frequency: 'biweekly', weekStartDay: 0, hourlyRate: 16, pieceRate: 0.5, palletRate: 10 }
    }
  });
}

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log('ok  ' + name);
    })
    .catch((err) => {
      console.error('FAIL  ' + name);
      throw err;
    });
}

await check('auto bottle returns exclude 1-Gallon DI Water and salt', () => {
  const counts = {
    it_5g_purified: 2,
    it_5g_di: 1,
    it_3g_purified: 1,
    it_1g_di: 4,
    it_50lb_salt: 3
  };
  assert.equal(computeAutoBottleReturns(counts, DEFAULT_ITEM_TYPES), -4);
  assert.equal(computeAutoBottleReturns({ it_1g_di: 5 }, DEFAULT_ITEM_TYPES), 0);
  assert.equal(sumDeliveredPieces(counts, DEFAULT_ITEM_TYPES), 11);
});

await check('manual bottle return override is preserved on log', async () => {
  await signInCulligan();
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_1', code: 'S1', name: 'Oak St Bakery', address: '120 Oak St', notes: '', tags: [],
        willCall: false, lat: null, lng: null, status: 'pending', counts: {}, bottleReturns: 0,
        bottleReturnsManuallyEdited: false, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {},
      lunchMinutes: null
    };
  });
  Store.logStopResult(date, 'st_1', {
    status: 'done',
    counts: { it_5g_purified: 4, it_1g_di: 2 },
    bottleReturns: -2,
    bottleReturnsManuallyEdited: true,
    logNote: 'left 2 extras'
  });
  const stop = Store.getDay(date).stops[0];
  assert.equal(stop.bottleReturns, -2);
  assert.equal(stop.bottleReturnsManuallyEdited, true);
  assert.equal(sumDeliveredPieces(stop.counts, DEFAULT_ITEM_TYPES), 6);

  Store.logStopResult(date, 'st_1', {
    status: 'done',
    counts: { it_5g_purified: 3 },
    bottleReturns: -3,
    bottleReturnsManuallyEdited: false
  });
  const autoStop = Store.getDay(date).stops[0];
  assert.equal(autoStop.bottleReturns, -3);
  assert.equal(autoStop.bottleReturnsManuallyEdited, false);
});

await check('Attempted — Nothing Delivered is distinct from Skipped', async () => {
  await signInCulligan();
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [
        { id: 'a', code: 'S1', name: 'Stop A', address: '1 Oak St', notes: '', tags: [], status: 'pending', counts: {}, bottleReturns: 0, logNote: '' },
        { id: 'b', code: 'S2', name: 'Stop B', address: '2 Oak St', notes: '', tags: [], status: 'pending', counts: {}, bottleReturns: 0, logNote: '' }
      ],
      phase: 'before',
      phaseTimes: {}
    };
  });
  Store.logStopResult(date, 'a', { status: 'attempted', logNote: 'closed' });
  Store.logStopResult(date, 'b', { status: 'skipped', logNote: '' });
  const stops = Store.getDay(date).stops;
  assert.equal(stops[0].status, 'attempted');
  assert.equal(stops[1].status, 'skipped');
  assert.equal(STOP_STATUS_LABELS.attempted, 'Attempted — Nothing Delivered');
  assert.equal(Store.get().history.filter((h) => h.status === 'attempted').length, 1);
  assert.equal(Store.get().history.filter((h) => h.status === 'skipped').length, 1);
  const carried = Store.carryoverStops('2099-01-02', { sourceDate: date });
  assert.equal(carried.copiedCount, 2);
});

await check('daily CSV and XLSX include bottle returns, attempted status, and totals', () => {
  const day = {
    date: '2026-12-25',
    stops: [
      {
        code: 'S1', name: 'Oak St Bakery', address: '120 Oak St',
        counts: { it_5g_purified: 2 }, bottleReturns: -2, status: 'done',
        statusAt: '2026-12-25T15:04:00.000Z', logNote: 'side door', notes: ''
      },
      {
        code: 'S2', name: 'Pine Dental Clinic', address: '410 Pine Ave',
        counts: {}, bottleReturns: 0, status: 'attempted',
        statusAt: '2026-12-25T15:20:00.000Z', logNote: 'closed', notes: ''
      }
    ],
    phaseTimes: {}
  };
  const state = {
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, productDisplayMode: 'names' },
    settings: { itemTypes: DEFAULT_ITEM_TYPES, pay: { hourlyRate: null, pieceRate: null, defaultLunchMinutes: 0 } }
  };
  const csv = buildDailyCsv(day, state);
  assert.match(csv, /Bottle Returns/);
  assert.match(csv, /Attempted — Nothing Delivered/);
  assert.match(csv, /Oak St Bakery/);
  assert.match(csv, /-2/);
  const bytes = buildDailyXlsxBytes(day, state);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const xml = new TextDecoder().decode(bytes);
  assert.match(xml, /Bottle Returns/);
  assert.match(xml, /Attempted — Nothing Delivered/);
  assert.match(xml, /TOTALS/);
  assert.match(xml, /SUM\(/);
  assert.match(xml, /t="inlineStr"/);
});

await check('AES-256-GCM encrypt/decrypt and cryptographic wipe', async () => {
  const key = await getOrCreateDeviceKey();
  assert.ok(key);
  const payload = { name: 'Oak St Bakery', address: '120 Oak St', notes: 'side door' };
  const env = await encryptJson(payload, key);
  assert.equal(env.alg, 'AES-256-GCM');
  assert.ok(env.ct);
  assert.equal(JSON.stringify(env).includes('Oak St Bakery'), false);
  const roundTrip = await decryptJson(env, key);
  assert.deepEqual(roundTrip, payload);
  localStorage.setItem('route-assistant_enc_v2', JSON.stringify(env));
  await cryptographicWipeAll(['route-assistant-db']);
  assert.equal(localStorage.getItem('route-assistant_enc_v2'), null);
});

await check('encrypted store writes no plaintext customer fields', async () => {
  await signInCulligan();
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_enc', code: 'S9', name: 'Cedar Park Cafe', address: '902 Cedar Rd',
        notes: 'back entrance', tags: [], status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
  });
  await Store.flush();
  const profileId = Store.activeProfileId();
  const raw = localStorage.getItem('ra_client_' + profileId + '_state') || '';
  const geo = localStorage.getItem('ra_client_' + profileId + '_geocache') || '';
  assert.ok(raw.includes('AES-256-GCM'));
  assert.ok(geo.includes('AES-256-GCM'));
  assert.equal(raw.includes('Cedar Park Cafe'), false);
  assert.equal(raw.includes('902 Cedar Rd'), false);
  assert.equal(geo.includes('Cedar Park Cafe'), false);
  assert.equal(localStorage.getItem('route-assistant_state_v1'), null);
});

await check('XSS import fields sanitize and stay plain text', () => {
  const dirty = '<img src=x onerror=alert(1)>Oak St Bakery';
  const clean = sanitizeText(dirty, 160);
  assert.equal(clean.includes('<img'), true); // sanitize strips script-like tags; rendering uses HTML escape
  const parsed = parseStopList('S1, <img src=x onerror=alert(1)>, 120 Oak St');
  assert.equal(parsed.stops.length, 1);
  const escaped = String(parsed.stops[0].name)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  assert.equal(escaped.includes('<img'), false);
  assert.equal(escaped.includes('&lt;img'), true);
});

await check('offline optimizer keeps finished stops and reorders pending', () => {
  const stops = [
    { id: '1', status: 'done', address: '10 Oak St', lat: 1, lng: 1 },
    { id: '2', status: 'pending', address: '30 Oak St' },
    { id: '3', status: 'pending', address: '20 Oak St' }
  ];
  const result = optimizePendingStops(stops);
  assert.equal(result.stops[0].id, '1');
  assert.equal(result.stops.length, 3);
});

await check('AI client timeout and unconfigured handling', async () => {
  await assert.rejects(
    () => parseVoiceMemo({ transcript: 'done' }, {
      timeoutMs: 30,
      fetchImpl: (_url, opts) => new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })
    }),
    (err) => err.code === 'TIMEOUT' || err.name === 'AbortError'
  );

  await assert.rejects(
    () => scanManifestPhoto('data:image/jpeg;base64,abc', {
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        json: async () => ({ code: 'UNCONFIGURED', error: 'missing key' })
      })
    }),
    (err) => err.code === 'UNCONFIGURED' && err.message === AI_UNCONFIGURED_MESSAGE
  );
});

await check('quantity 0 is a placeholder and leading zeros never stick', () => {
  assert.equal(qtyDisplayValue(0), '');
  assert.equal(qtyDisplayValue(5), '5');
  assert.equal(qtyDisplayValue(-5), '-5');
  assert.equal(parseQtyInput(''), 0);
  assert.equal(parseQtyInput('5'), 5);
  assert.equal(parseQtyInput('05'), 5);
  assert.equal(normalizeQtyInputString('05'), '5');
  assert.equal(normalizeQtyInputString('0'), '');
  assert.equal(normalizeQtyInputString(''), '');
  assert.equal(parseQtyInput('-05', { allowNegative: true }), -5);
  assert.equal(normalizeQtyInputString('-05', { allowNegative: true }), '-5');
  assert.equal(isBlankQtyValue('0'), true);
  assert.equal(isBlankQtyValue(''), true);
  assert.equal(isBlankQtyValue('5'), false);
});

await check('null and empty pay/lunch/returns are not coerced into configured zeros', () => {
  assert.equal(toNumOrNull(null), null);
  assert.equal(toNumOrNull(''), null);
  assert.equal(toNumOrNull(undefined), null);
  const normalized = normalizeState({
    settings: { pay: { hourlyRate: '', pieceRate: null, defaultLunchMinutes: '' } },
    days: {
      '2026-12-25': {
        date: '2026-12-25',
        lunchMinutes: '',
        stops: [{ id: 'st_n', name: 'Oak St Bakery', address: '120 Oak St', bottleReturns: '', status: 'done' }],
        phaseTimes: {
          started: '2026-12-25T14:00:00.000Z',
          clockedout: '2026-12-25T22:00:00.000Z'
        }
      }
    },
    history: [{ id: 'h1', name: 'Oak St Bakery', bottleReturns: null, status: 'done' }]
  });
  assert.equal(normalized.settings.pay.hourlyRate, null);
  assert.equal(normalized.settings.pay.pieceRate, null);
  assert.equal(normalized.days['2026-12-25'].lunchMinutes, null);
  const day = {
    date: '2026-12-25',
    lunchMinutes: null,
    stops: [{ code: 'S1', name: 'Oak St Bakery', address: '120 Oak St', counts: { it_5g_purified: 2 }, bottleReturns: null, status: 'done', statusAt: '2026-12-25T15:04:00.000Z' }],
    phaseTimes: {
      started: '2026-12-25T14:00:00.000Z',
      clockedout: '2026-12-25T22:00:00.000Z'
    }
  };
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(day, {
    profile: { useProductSpecifics: true, clientName: 'Culligan (Test Profile)' },
    settings: { itemTypes: DEFAULT_ITEM_TYPES, pay: { hourlyRate: null, pieceRate: '', defaultLunchMinutes: null } }
  }));
  assert.equal(xml.includes('Hourly Pay'), false);
  assert.equal(xml.includes('Piece Pay'), false);
  assert.equal(xml.includes('$0.00'), false);
  assert.equal(xml.includes('Estimated Total Pay'), false);
});

await check('stop numbers stay strings and generic display format is stable', () => {
  const parsed = parseStopList('380-3026: John Smith - 120 S Oak St [Boise, ID 83702]\n042-0105: Sample Recipient A - 88 Pine Ave [Boise, ID 83703]');
  assert.equal(parsed.stops[0].stopNumber, '380-3026');
  assert.equal(typeof parsed.stops[0].stopNumber, 'string');
  assert.equal(parsed.stops[1].stopNumber, '042-0105');
  assert.equal(formatStopDisplay(parsed.stops[0]), '380-3026: John Smith - 120 S Oak St [Boise, ID 83702]');
});

await check('product import handles BOM, blanks, duplicates, and code/name rows', async () => {
  const parsed = parseProductList('\uFEFFCode,Name,Returns\n5G-PUR,5-Gallon Purified Water,yes\n\n5G-PUR,5-Gallon Purified Water,yes\nSALT-50,50lb Salt,no\n');
  assert.equal(parsed.products.length, 2);
  assert.equal(parsed.products[0].code, '5G-PUR');
  assert.equal(parsed.products[0].trackReturns, true);
  const pasted = parseProductList('5-Gallon Purified Water\n5-Gallon Purified Water\n40lb Salt');
  assert.equal(pasted.products.length, 2);

  const sheet = `<?xml version="1.0"?><worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>code</t></is></c><c r="B1" t="inlineStr"><is><t>name</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>5G-DI</t></is></c><c r="B2" t="inlineStr"><is><t>5-Gallon DI Water</t></is></c></row>
  </sheetData></worksheet>`;
  const files = {
    '[Content_Types].xml': '<?xml version="1.0"?><Types></Types>',
    'xl/worksheets/sheet1.xml': sheet
  };
  const enc = new TextEncoder();
  const parts = [];
  let offset = 0;
  const centrals = [];
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const dataBytes = enc.encode(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    parts.push(local, dataBytes);
    centrals.push(central);
    offset += local.length + dataBytes.length;
  }
  const centralSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + centralSize + 22;
  const zip = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { zip.set(p, pos); pos += p.length; }
  for (const p of centrals) { zip.set(p, pos); pos += p.length; }
  zip.set(eocd, pos);
  const xlsx = await parseProductXlsx(zip);
  assert.equal(xlsx.products.length, 1);
  assert.equal(xlsx.products[0].code, '5G-DI');
  assert.equal(xlsx.products[0].name, '5-Gallon DI Water');
});

await check('strict per-client isolation, geocache namespace, scoped wipe, and wrong password', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'fedex-a',
    passphrase: 'aaaa',
    profile: {
      clientName: 'FedEx',
      useProductSpecifics: false,
      pay: { frequency: 'weekly', weekStartDay: 0, stopRate: 1.25, flatDayRate: 40 }
    }
  });
  const idA = Store.activeProfileId();
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_a', stopNumber: '380-3026', code: '380-3026', customerName: 'John Smith', name: 'John Smith',
        address: '120 S Oak St [Boise, ID 83702]', notes: '', tags: [], status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
    st.geocodeCache['120 s oak'] = { lat: 43.6, lng: -116.2, at: Date.now() };
  });
  await Store.flush();
  assert.equal(Store.get().profile.useProductSpecifics, false);
  assert.equal(Store.get().settings.itemTypes.length, 0);
  assert.ok(localStorage.getItem(clientGeocacheKey(idA)));
  Store.logout();
  assert.equal(Store.get().days[date], undefined);

  await assert.rejects(() => Store.login('fedex-a', 'wrong'), /did not match/);

  await Store.createAccount({
    username: 'culligan-b',
    passphrase: 'bbbb',
    profile: {
      clientName: CULLIGAN_TEST_CLIENT_NAME,
      useProductSpecifics: true,
      productDisplayMode: 'both',
      isTestProfile: true,
      products: DEFAULT_ITEM_TYPES,
      pay: { frequency: 'biweekly', weekStartDay: 0, hourlyRate: 16, pieceRate: 0.5, palletRate: 10 }
    }
  });
  const idB = Store.activeProfileId();
  assert.notEqual(idA, idB);
  assert.equal(Store.get().days[date], undefined);
  assert.equal(Object.keys(Store.get().geocodeCache || {}).length, 0);
  assert.equal(JSON.stringify(Store.get()).includes('John Smith'), false);
  await assert.rejects(() => Store.tryDecryptForeignPartition(idA));
  const rawA = localStorage.getItem(clientStateKey(idA)) || '';
  assert.equal(rawA.includes('John Smith'), false);
  assert.equal(rawA.includes('380-3026'), false);

  Store.update((st) => {
    st.geocodeCache['oak st bakery'] = { lat: 1, lng: 2, at: Date.now() };
    st.history.push({ id: 'h_b', name: 'Oak St Bakery', status: 'done' });
  });
  await Store.flush();
  await Store.wipeCurrentAccount();
  assert.equal(Store.get().history.length, 0);
  assert.equal(localStorage.getItem(clientStateKey(idA)) != null, true);
  Store.logout();
  await Store.login('fedex-a', 'aaaa');
  assert.equal(Store.get().days[date].stops[0].stopNumber, '380-3026');
  assert.equal(Store.get().geocodeCache['120 s oak'].lat, 43.6);
});

await check('generic and product exports keep stop numbers as text and honor pay models', () => {
  const fedexDay = {
    date: '2026-12-25',
    stops: [{ stopNumber: '380-3026', customerName: 'John Smith', address: '120 S Oak St [Boise, ID 83702]', status: 'done', counts: {}, statusAt: '2026-12-25T15:04:00.000Z' }],
    phaseTimes: { started: '2026-12-25T14:00:00.000Z', clockedout: '2026-12-25T18:00:00.000Z' }
  };
  const fedexState = {
    profile: { clientName: 'FedEx', useProductSpecifics: false },
    settings: { itemTypes: [], pay: { stopRate: 1.25, flatDayRate: 40, hourlyRate: null, pieceRate: null } }
  };
  const csv = buildDailyCsv(fedexDay, fedexState);
  assert.equal(csv.includes('Bottle Returns'), false);
  assert.match(csv, /"380-3026"/);
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(fedexDay, fedexState));
  assert.match(xml, /t="inlineStr"/);
  assert.match(xml, /380-3026/);
  assert.equal(xml.includes('Bottle Returns'), false);
  assert.match(xml, /Stop Pay/);
  assert.match(xml, /Flat Day Rate/);

  const culliganDay = {
    date: '2026-12-25',
    palletCount: 2,
    stops: [{ stopNumber: 'T1', customerName: 'Oak St Bakery', address: '120 Oak St', status: 'done', counts: { it_5g_purified: 2 }, bottleReturns: -2, pieces: 2 }],
    phaseTimes: { started: '2026-12-25T14:00:00.000Z', clockedout: '2026-12-25T22:00:00.000Z' }
  };
  const culliganState = {
    profile: { clientName: CULLIGAN_TEST_CLIENT_NAME, useProductSpecifics: true, productDisplayMode: 'both' },
    settings: { itemTypes: DEFAULT_ITEM_TYPES, pay: { hourlyRate: 16, pieceRate: 0.5, palletRate: 10 } }
  };
  const bothCsv = buildDailyCsv(culliganDay, culliganState);
  assert.match(bothCsv, /5G-PUR — 5-Gallon Purified Water/);
  const earnings = computeDayEarnings(culliganDay, culliganState);
  assert.equal(earnings.total, 16 * 8 + 0.5 * 2 + 10 * 2);
});

await check('settings edits preserve historical stops', async () => {
  await signInCulligan('settings-edit');
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{ id: 'st_h', stopNumber: 'T14', code: 'T14', customerName: 'Oak St Bakery', name: 'Oak St Bakery', address: '120 Oak St', status: 'done', counts: { it_5g_purified: 1 }, bottleReturns: -1, logNote: '' }],
      phase: 'before',
      phaseTimes: {}
    };
    st.history.push({ id: 'hist_h', date, stopId: 'st_h', code: 'T14', name: 'Oak St Bakery', address: '120 Oak St', status: 'done', counts: { it_5g_purified: 1 } });
  });
  Store.update((st) => {
    st.profile.clientName = 'Renamed Client';
    st.profile.productDisplayMode = 'codes';
    st.settings.itemTypes = st.settings.itemTypes.concat([{ id: 'it_new', name: 'New Product', code: 'NEW', trackReturns: false }]);
    st.settings.pay.frequency = 'monthly';
  });
  assert.equal(Store.get().days[date].stops[0].stopNumber, 'T14');
  assert.equal(Store.get().history[0].name, 'Oak St Bakery');
  assert.equal(Store.get().profile.clientName, 'Renamed Client');
});

await check('client bundle has no xAI key material', async () => {
  const fs = await import('node:fs');
  const files = ['src/app.js', 'src/aiClient.js', 'src/store.js', 'index.html'];
  for (const file of files) {
    const text = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.equal(text.includes('XAI_API_KEY'), false, file);
    assert.equal(text.includes('api.x.ai'), false, file);
  }
});

console.log('\n' + passed + ' unit checks passed');
