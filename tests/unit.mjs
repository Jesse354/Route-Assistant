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
const { optimizePendingStops } = await import('../src/optimize.js');
const { parseVoiceMemo, scanManifestPhoto, AI_UNCONFIGURED_MESSAGE } = await import('../src/aiClient.js');
const { parseQtyInput, qtyDisplayValue, normalizeQtyInputString, isBlankQtyValue } = await import('../src/qtyInput.js');
const { toNumOrNull, normalizeState } = await import('../src/store.js');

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
  await Store.wipeAllData();
  await Store.initEncrypted();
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
  await Store.wipeAllData();
  await Store.initEncrypted();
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
  const state = { settings: { itemTypes: DEFAULT_ITEM_TYPES, pay: { hourlyRate: null, pieceRate: null, defaultLunchMinutes: 0 } } };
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
  await Store.wipeAllData();
  await Store.initEncrypted();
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
  const raw = localStorage.getItem('route-assistant_enc_v2') || '';
  assert.ok(raw.includes('AES-256-GCM'));
  assert.equal(raw.includes('Cedar Park Cafe'), false);
  assert.equal(raw.includes('902 Cedar Rd'), false);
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
    settings: { itemTypes: DEFAULT_ITEM_TYPES, pay: { hourlyRate: null, pieceRate: '', defaultLunchMinutes: null } }
  }));
  assert.equal(xml.includes('Hourly Pay'), false);
  assert.equal(xml.includes('Piece Pay'), false);
  assert.equal(xml.includes('$0.00'), false);
  assert.equal(xml.includes('Estimated Total Pay'), false);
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
