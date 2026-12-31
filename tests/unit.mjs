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
  todayKey,
  normalizeAutoLockMinutes,
  autoLockDue,
  DEFAULT_AUTO_LOCK_MINUTES
} = await import('../src/store.js');
const {
  encryptJson,
  decryptJson,
  getOrCreateDeviceKey,
  cryptographicWipeAll,
  sanitizeText,
  hashUsername,
  legacyHashUsername,
  sha256Hex,
  DEVICE_USERNAME_HMAC_STORAGE_KEY,
  deriveExtractableKeyFromSecret,
  generateSaltB64,
  base64ToBytes
} = await import('../src/crypto.js');
const { makeProfileId, REGISTRY_KEY, MIN_ACCOUNT_PASSPHRASE_LENGTH } = await import('../src/accounts.js');
const {
  TEST_RUN_ACCOUNT_BYPASS,
  isAccountBypassEnabled,
  LOCAL_TEST_CLIENT_NAME,
  LOCAL_TEST_PROFILE_ID,
  LOCAL_TEST_SESSION_KEY,
  LOCAL_TEST_WRAP_KEY,
  DEVICE_PREFS_KEY
} = await import('../src/config.js');
const {
  parseLocationPinInput,
  lookupLocationPin,
  formatPinLabel
} = await import('../src/locationPin.js');
const {
  parseStopNoteDetails,
  parsePeriodValue,
  flaggedPastDueStops,
  defaultPastDueReviewSettings,
  normalizePastDueReviewSettings,
  structuredStopNotesHtml,
  PAST_DUE_REVIEW_TITLE,
  composeImportedNotes
} = await import('../src/stopNotes.js');
const { PBKDF2_ITERATIONS, LEGACY_PBKDF2_ITERATIONS } = await import('../src/crypto.js');
const { lockoutBackoffMs, LOCKOUT_KEY } = await import('../src/lockout.js');
const { csvCell, accountNumberOf } = await import('../src/xlsxExport.js');
const { buildDailyCsv, buildDailyXlsxBytes } = await import('../src/xlsxExport.js');
const { parseStopList } = await import('../src/importParser.js');
const { parseProductList, parseProductXlsx } = await import('../src/productImport.js');
const { formatStopDisplay, CULLIGAN_TEST_CLIENT_NAME, normalizeBillingPlan, billingPriceLabel, isLiveVoiceTier } = await import('../src/profile.js');
const { computeDayDeliverySummary } = await import('../src/pay.js');
const { clientGeocacheKey, clientStateKey } = await import('../src/crypto.js');
const { optimizePendingStops } = await import('../src/optimize.js');
const {
  parseVoiceMemo,
  scanManifestPhoto,
  aiErrorMessage,
  isTransientAiError,
  AI_UNCONFIGURED_MESSAGE,
  AI_TIMEOUT_MS,
  MANIFEST_SCAN_TIMEOUT_MS,
  MANIFEST_SCAN_RETRIES
} = await import('../src/aiClient.js');
const {
  fitManifestDimensions,
  jpegQualitySteps,
  mergeManifestPageStops,
  scanProgressText,
  failedManifestPages,
  isTransientScanError,
  MANIFEST_MAX_SIDE
} = await import('../src/manifestScan.js');
const { parseQtyInput, qtyDisplayValue, normalizeQtyInputString, isBlankQtyValue } = await import('../src/qtyInput.js');
const { toNumOrNull, normalizeState } = await import('../src/store.js');
const {
  NAV_APPS,
  NAV_APP_IDS,
  normalizeNavApp,
  buildNavigationUrl,
  navigationAnchorAttrs,
  navigationLaunchKind,
  canNavigateStop,
  isSafeNavigationUrl,
  sanitizeNavAddress,
  encodeNavComponent,
  firstPendingStop,
  shouldTriggerAutoNavigate,
  autoNavigateTarget,
  autoNavigateBannerLabel,
  normalizeAutoNavigateNextStop
} = await import('../src/navigation.js');

async function signInCulligan(username = 'culligan-test') {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username,
    passphrase: 'culligan-pass',
    profile: {
      clientName: 'Culligan (Test Profile)',
      useProductSpecifics: true,
      productDisplayMode: 'names',
      isTestProfile: true,
      culliganPreset: true,
      products: DEFAULT_ITEM_TYPES,
      billingPlan: { tierId: 'tier2_ptt', cadence: 'monthly' }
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
      const line = 'FAIL  ' + name;
      console.error(line);
      console.log(line);
      if (err && typeof err === 'object') {
        err.message = name + ': ' + (err.message || String(err));
      }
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
    settings: { itemTypes: DEFAULT_ITEM_TYPES, billingPlan: { tierId: 'tier2_ptt', cadence: 'monthly' } }
  };
  const csv = buildDailyCsv(day, state);
  assert.match(csv, /Bottle Returns/);
  assert.match(csv, /Attempted — Nothing Delivered/);
  assert.match(csv, /Oak St Bakery/);
  assert.match(csv, /"-2"/);
  assert.equal(csv.includes("'-2"), false);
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

await check('manifest image resize keeps aspect ratio and caps the long side', () => {
  assert.equal(MANIFEST_MAX_SIDE >= 1600 && MANIFEST_MAX_SIDE <= 2048, true);
  const landscape = fitManifestDimensions(4000, 3000, 2048);
  assert.equal(landscape.width, 2048);
  assert.equal(landscape.height, 1536);
  const portrait = fitManifestDimensions(3000, 4000, 2048);
  assert.equal(portrait.width, 1536);
  assert.equal(portrait.height, 2048);
  const small = fitManifestDimensions(1200, 900, 2048);
  assert.equal(small.width, 1200);
  assert.equal(small.height, 900);
  assert.equal(small.scale, 1);
  const qualities = jpegQualitySteps();
  assert.equal(qualities[0] >= 0.82, true);
  assert.equal(qualities[qualities.length - 1] <= 0.7, true);
});

await check('manifest scan timeout is long enough for vision latency', () => {
  assert.equal(AI_TIMEOUT_MS, 30000);
  assert.equal(MANIFEST_SCAN_TIMEOUT_MS >= 90000, true);
  assert.equal(MANIFEST_SCAN_RETRIES, 1);
});

await check('AI error messages distinguish timeout, offline, network, and HTTP failures', async () => {
  assert.match(aiErrorMessage({ code: 'TIMEOUT' }), /timed out/i);
  assert.match(aiErrorMessage({ code: 'OFFLINE' }), /offline/i);
  assert.match(aiErrorMessage({ code: 'NETWORK' }), /connection/i);
  assert.match(aiErrorMessage({ code: 'NETWORK' }), /AI helper/i);
  assert.match(aiErrorMessage({ code: 'NETWORK' }, 'scan helper'), /scan helper/i);
  assert.equal(/scan helper/i.test(aiErrorMessage({ code: 'TIMEOUT' })), false);
  assert.match(aiErrorMessage({ status: 400, message: 'Choose a JPEG, PNG, or WebP photo.' }), /HTTP 400/);
  assert.match(aiErrorMessage({ status: 502, code: 'UPSTREAM', upstreamStatus: 429, message: 'The scan helper rejected that manifest scan.' }), /HTTP 502/);
  assert.match(aiErrorMessage({ status: 502, code: 'UPSTREAM', upstreamStatus: 429, message: 'The scan helper rejected that manifest scan.' }), /upstream HTTP 429/);
  assert.match(aiErrorMessage({ status: 504, code: 'TIMEOUT' }), /timed out/i);

  await assert.rejects(
    () => scanManifestPhoto('data:image/jpeg;base64,abc', {
      retries: 0,
      timeoutMs: 30,
      fetchImpl: (_url, opts) => new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })
    }),
    (err) => err.code === 'TIMEOUT'
  );

  await assert.rejects(
    () => scanManifestPhoto('data:image/jpeg;base64,abc', {
      retries: 0,
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
    }),
    (err) => err.code === 'NETWORK'
  );
});

await check('manifest scan retries transient 429 once then succeeds, and does not auto-retry timeout', async () => {
  let timeoutCalls = 0;
  await assert.rejects(
    () => scanManifestPhoto('data:image/jpeg;base64,abc', {
      retries: 1,
      retryDelayMs: 1,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        timeoutCalls += 1;
        return {
          ok: false,
          status: 504,
          json: async () => ({ code: 'TIMEOUT', error: 'Manifest scan timed out. The scan helper took too long. Retry this page.' })
        };
      }
    }),
    (err) => err.code === 'TIMEOUT'
  );
  assert.equal(timeoutCalls, 1);

  let calls = 0;
  const result = await scanManifestPhoto('data:image/jpeg;base64,abc', {
    retries: 1,
    retryDelayMs: 1,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls < 2) {
        return {
          ok: false,
          status: 429,
          json: async () => ({ code: 'UPSTREAM', error: 'The scan helper is busy.', upstreamStatus: 429 })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ stops: [{ stopNumber: '101', customerName: 'Test Mart', address: '10 Oak St' }] })
      };
    }
  });
  assert.equal(calls, 2);
  assert.equal(result.stops[0].customerName, 'Test Mart');
  assert.equal(isTransientScanError({ code: 'TIMEOUT' }), false);
  assert.equal(isTransientScanError({ status: 429 }), true);
  assert.equal(isTransientScanError({ code: 'UNREADABLE', status: 422 }), false);
});

await check('transient scan retries skip offline and hard upstream 4xx failures', async () => {
  assert.equal(isTransientAiError({ code: 'OFFLINE' }), false);
  assert.equal(isTransientAiError({ status: 502, code: 'UPSTREAM', upstreamStatus: 400 }), false);
  assert.equal(isTransientAiError({ status: 502, code: 'UPSTREAM', upstreamStatus: 401 }), false);
  assert.equal(isTransientAiError({ status: 502, code: 'UPSTREAM', upstreamStatus: 403 }), false);
  assert.equal(isTransientAiError({ status: 408 }), true);
  assert.equal(isTransientAiError({ status: 429 }), true);
  assert.equal(isTransientAiError({ status: 503, code: 'UPSTREAM' }), true);
  assert.equal(isTransientAiError({ code: 'TIMEOUT' }), false);
  assert.equal(isTransientAiError({ status: 504, code: 'TIMEOUT' }), false);
  assert.equal(isTransientAiError({ status: 502, code: 'UPSTREAM', upstreamStatus: 408 }), true);
  assert.equal(isTransientAiError({ status: 502, code: 'UPSTREAM', upstreamStatus: 429 }), true);

  let calls = 0;
  await assert.rejects(
    () => scanManifestPhoto('data:image/jpeg;base64,abc', {
      retries: 2,
      retryDelayMs: 1,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: false,
          status: 502,
          json: async () => ({ code: 'UPSTREAM', error: 'The scan helper rejected that manifest scan.', upstreamStatus: 401 })
        };
      }
    }),
    (err) => err.status === 502 && err.upstreamStatus === 401
  );
  assert.equal(calls, 1);
});

await check('multi-page manifest stops merge in page order and keep failed pages retryable', () => {
  const pages = [
    { status: 'done', stops: [{ stopNumber: '101', customerName: 'Alpha Mart' }, { stopNumber: '102', customerName: 'Bravo Shop' }] },
    { status: 'failed', stops: [], error: 'timed out' },
    { status: 'done', stops: [{ stopNumber: '201', customerName: 'Charlie Depot' }] }
  ];
  const merged = mergeManifestPageStops(pages);
  assert.deepEqual(merged.map((s) => s.stopNumber), ['101', '102', '201']);
  assert.equal(failedManifestPages(pages).length, 1);
  assert.equal(failedManifestPages(pages)[0].index, 1);
  assert.equal(scanProgressText({ page: 1, total: 3 }), 'Scanning page 1 of 3...');
  assert.equal(scanProgressText({ phase: 'done', donePage: 1, total: 3 }), 'Page 1 of 3 done — Scanning page 2 of 3...');
  assert.equal(scanProgressText({ phase: 'failed', page: 2, total: 3 }), 'Page 2 of 3 failed.');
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

await check('null and empty lunch/returns are not coerced into configured zeros', () => {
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
  assert.equal(normalized.settings.pay, undefined);
  assert.deepEqual(normalized.settings.billingPlan, { tierId: 'tier2_ptt', cadence: 'monthly' });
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
    passphrase: 'fedex-pass-a',
    profile: {
      clientName: 'FedEx',
      useProductSpecifics: false,
      billingPlan: { tierId: 'tier1_text', cadence: 'monthly' }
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
    passphrase: 'culligan-b-pass',
    profile: {
      clientName: CULLIGAN_TEST_CLIENT_NAME,
      useProductSpecifics: true,
      productDisplayMode: 'both',
      isTestProfile: true,
      products: DEFAULT_ITEM_TYPES,
      billingPlan: { tierId: 'tier2_ptt', cadence: 'monthly' }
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
  await Store.login('fedex-a', 'fedex-pass-a');
  assert.equal(Store.get().days[date].stops[0].stopNumber, '380-3026');
  assert.equal(Store.get().geocodeCache['120 s oak'].lat, 43.6);
});

await check('generic and product exports keep stop numbers as text and omit employee pay rows', () => {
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
  assert.match(csv, /Shift Summary/);
  assert.match(csv, /Delivered stops/);
  assert.equal(/Hourly Pay|Stop Pay|Piece Pay|Pallet Pay|Flat Day Rate|Estimated Total Pay|Pay Summary/.test(csv), false);
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(fedexDay, fedexState));
  assert.match(xml, /t="inlineStr"/);
  assert.match(xml, /380-3026/);
  assert.equal(xml.includes('Bottle Returns'), false);
  assert.match(xml, /Shift Summary/);
  assert.equal(/Hourly Pay|Stop Pay|Piece Pay|Pallet Pay|Flat Day Rate|Estimated Total Pay|Pay Summary/.test(xml), false);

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
  assert.match(bothCsv, /Total pieces/);
  assert.equal(/Hourly Pay|Piece Pay|Pallet Pay|Estimated Total Pay/.test(bothCsv), false);
  const summary = computeDayDeliverySummary(culliganDay, culliganState);
  assert.equal(summary.doneStops, 1);
  assert.equal(summary.pieces, 2);
  assert.equal(summary.totalHours, 8);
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
    st.settings.billingPlan = { tierId: 'tier3_light', cadence: 'annual' };
  });
  assert.equal(Store.get().days[date].stops[0].stopNumber, 'T14');
  assert.equal(Store.get().history[0].name, 'Oak St Bakery');
  assert.equal(Store.get().profile.clientName, 'Renamed Client');
});

await check('account creation rejects passphrases under 8 characters and accepts 8+', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  assert.equal(MIN_ACCOUNT_PASSPHRASE_LENGTH, 8);
  await assert.rejects(
    () => Store.createAccount({ username: 'short-pass', passphrase: '1234567', profile: { clientName: 'FedEx' } }),
    /at least 8 characters/
  );
  await Store.createAccount({
    username: 'long-pass',
    passphrase: '12345678',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  assert.equal(Store.isSignedIn(), true);
  await Store.setPin('2468');
  assert.equal(Store.hasPin(), true);
  await assert.rejects(() => Store.setPin('123'), /at least 4 digits/);
  await assert.rejects(() => Store.setPin('abcd'), /at least 4 digits/);
});

await check('legacy short passphrases can still sign in', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  const username = 'legacy-user';
  const passphrase = '2468';
  const profileId = makeProfileId();
  const salt = generateSaltB64();
  const key = await deriveExtractableKeyFromSecret(passphrase, base64ToBytes(salt), 250000);
  const verify = await encryptJson({ marker: 'route-assistant-account-ok', profileId }, key);
  const hash = await hashUsername(username);
  localStorage.setItem(REGISTRY_KEY, JSON.stringify({
    v: 1,
    accounts: { [hash]: { profileId, salt, iter: 250000, verify } }
  }));
  await Store.login(username, passphrase);
  assert.equal(Store.activeProfileId(), profileId);
});

await check('username registry keys use per-device HMAC-SHA-256, not unsalted SHA-256', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'culligan',
    passphrase: 'culligan-pass',
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, isTestProfile: true }
  });
  const hmac = await hashUsername('culligan');
  const unsalted = await sha256Hex('culligan');
  const legacy = await legacyHashUsername('culligan');
  assert.equal(legacy, unsalted);
  assert.notEqual(hmac, unsalted);
  const raw = localStorage.getItem(REGISTRY_KEY) || '';
  const reg = JSON.parse(raw);
  assert.ok(reg.accounts[hmac]);
  assert.equal(reg.accounts[unsalted], undefined);
  assert.equal(raw.includes(unsalted), false);
  assert.ok(localStorage.getItem(DEVICE_USERNAME_HMAC_STORAGE_KEY));
  const secret = Buffer.from(localStorage.getItem(DEVICE_USERNAME_HMAC_STORAGE_KEY), 'base64');
  assert.equal(secret.length, 32);
});

await check('legacy unsalted registry entries migrate cleanly on sign-in', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'culligan',
    passphrase: 'culligan-pass',
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, isTestProfile: true }
  });
  const profileId = Store.activeProfileId();
  const hmac = await hashUsername('culligan');
  const unsalted = await legacyHashUsername('culligan');
  const reg = JSON.parse(localStorage.getItem(REGISTRY_KEY));
  const rec = reg.accounts[hmac];
  delete reg.accounts[hmac];
  reg.accounts[unsalted] = rec;
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(reg));
  Store.logout();
  await Store.login('culligan', 'culligan-pass');
  assert.equal(Store.activeProfileId(), profileId);
  const migrated = JSON.parse(localStorage.getItem(REGISTRY_KEY));
  assert.ok(migrated.accounts[hmac]);
  assert.equal(migrated.accounts[unsalted], undefined);
});

await check('setPin zeroes the raw exported key buffer and makeProfileId uses CSPRNG', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'pin-hygiene',
    passphrase: 'hygiene-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  const fills = [];
  const origFill = Uint8Array.prototype.fill;
  Uint8Array.prototype.fill = function patchedFill(...args) {
    fills.push({ length: this.length, value: args[0] });
    return origFill.apply(this, args);
  };
  try {
    await Store.setPin('2468');
  } finally {
    Uint8Array.prototype.fill = origFill;
  }
  assert.ok(fills.some((f) => f.length === 32 && f.value === 0));

  const origRandom = Math.random;
  let randomCalls = 0;
  Math.random = () => {
    randomCalls += 1;
    return origRandom();
  };
  let id;
  try {
    id = makeProfileId();
  } finally {
    Math.random = origRandom;
  }
  assert.equal(randomCalls, 0);
  assert.match(id, /^p_[0-9a-f]{32}$/);

  const fs = await import('node:fs');
  for (const file of ['src/accounts.js', 'src/crypto.js']) {
    const text = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.equal(text.includes('Math.random'), false, file);
  }
  const storeSrc = fs.readFileSync(new URL('../src/store.js', import.meta.url), 'utf8');
  assert.match(storeSrc, /finally\s*\{\s*raw\.fill\(0\);/);
});

await check('wiping one client never breaks another client HMAC registry lookup or vault', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'fedex-keep',
    passphrase: 'fedex-keep-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  const idKeep = Store.activeProfileId();
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_keep', stopNumber: '380-3026', customerName: 'John Smith',
        address: '120 S Oak St [Boise, ID 83702]', status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
  });
  await Store.flush();
  Store.logout();

  await Store.createAccount({
    username: 'culligan-wipe',
    passphrase: 'culligan-wipe-pass',
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, isTestProfile: true }
  });
  const hmacKeep = await hashUsername('fedex-keep');
  const hmacWipe = await hashUsername('culligan-wipe');
  const secretBefore = localStorage.getItem(DEVICE_USERNAME_HMAC_STORAGE_KEY);
  await Store.wipeCurrentAccount();
  assert.equal(localStorage.getItem(DEVICE_USERNAME_HMAC_STORAGE_KEY), secretBefore);
  const afterWipe = JSON.parse(localStorage.getItem(REGISTRY_KEY));
  assert.ok(afterWipe.accounts[hmacKeep]);
  assert.ok(afterWipe.accounts[hmacWipe]);
  Store.logout();
  await Store.login('fedex-keep', 'fedex-keep-pass');
  assert.equal(Store.activeProfileId(), idKeep);
  assert.equal(Store.get().days[date].stops[0].stopNumber, '380-3026');
});

await check('new accounts use PBKDF2 600k and legacy 250k records upgrade on sign-in', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  assert.equal(PBKDF2_ITERATIONS, 600000);
  assert.equal(LEGACY_PBKDF2_ITERATIONS, 250000);
  await Store.createAccount({
    username: 'kdf-new',
    passphrase: 'kdf-new-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  const created = JSON.parse(localStorage.getItem(REGISTRY_KEY));
  const createdRec = Object.values(created.accounts)[0];
  assert.equal(createdRec.iter, 600000);
  await Store.setPin('2468');
  const pinMeta = JSON.parse(localStorage.getItem('ra_client_' + Store.activeProfileId() + '_pin'));
  assert.equal(pinMeta.iter, 600000);

  await Store.wipeAllData();
  await Store.initEncrypted();
  const username = 'kdf-legacy';
  const passphrase = 'legacy-pass';
  const profileId = makeProfileId();
  const salt = generateSaltB64();
  const key = await deriveExtractableKeyFromSecret(passphrase, base64ToBytes(salt), 250000);
  const verify = await encryptJson({ marker: 'route-assistant-account-ok', profileId }, key);
  const hash = await hashUsername(username);
  localStorage.setItem(REGISTRY_KEY, JSON.stringify({
    v: 1,
    accounts: { [hash]: { profileId, salt, verify } }
  }));
  await Store.login(username, passphrase);
  const upgraded = JSON.parse(localStorage.getItem(REGISTRY_KEY));
  assert.equal(upgraded.accounts[hash].iter, 600000);
  assert.notEqual(upgraded.accounts[hash].salt, salt);
  Store.logout();
  await Store.login(username, passphrase);
  assert.equal(Store.activeProfileId(), profileId);
});

await check('failed login and PIN attempts persist exponential lockout across reload', async () => {
  assert.equal(lockoutBackoffMs(1), 0);
  assert.equal(lockoutBackoffMs(2), 0);
  assert.equal(lockoutBackoffMs(3), 5000);
  assert.equal(lockoutBackoffMs(4), 15000);
  assert.equal(lockoutBackoffMs(5), 30000);
  assert.equal(lockoutBackoffMs(6), 60000);
  assert.equal(lockoutBackoffMs(7), 120000);
  assert.equal(lockoutBackoffMs(20), 15 * 60 * 1000);

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'lockout-user',
    passphrase: 'lockout-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  Store.logout();
  await assert.rejects(() => Store.login('lockout-user', 'wrong-pass'), /did not match/);
  await assert.rejects(() => Store.login('lockout-user', 'wrong-pass'), /did not match/);
  await assert.rejects(() => Store.login('lockout-user', 'wrong-pass'), /Too many attempts/);
  const persisted = JSON.parse(localStorage.getItem(LOCKOUT_KEY));
  assert.ok(persisted.device.fails >= 3);
  assert.ok(persisted.device.until > Date.now());
  await assert.rejects(() => Store.login('lockout-user', 'lockout-pass'), /Too many attempts/);
  persisted.device.until = Date.now() - 1;
  for (const rec of Object.values(persisted.accounts)) rec.until = Date.now() - 1;
  localStorage.setItem(LOCKOUT_KEY, JSON.stringify(persisted));
  await Store.login('lockout-user', 'lockout-pass');
  const cleared = JSON.parse(localStorage.getItem(LOCKOUT_KEY));
  assert.equal(cleared.device.fails, 0);

  await Store.setPin('2468');
  Store.lockSession();
  await assert.rejects(() => Store.unlockWithPin('0000'), /did not match|Too many attempts/);
  await assert.rejects(() => Store.unlockWithPin('0000'), /did not match|Too many attempts/);
  await assert.rejects(() => Store.unlockWithPin('0000'), /Too many attempts/);
  const pinLock = JSON.parse(localStorage.getItem(LOCKOUT_KEY));
  assert.ok(pinLock.device.until > Date.now());
});

await check('background lock purges in-memory route data until passphrase unlock', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'lock-user',
    passphrase: 'lock-user-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_lock', stopNumber: '380-3026', customerName: 'John Smith',
        address: '120 S Oak St [Boise, ID 83702]', status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
  });
  await Store.flush();
  Store.lockSession();
  await Store.flush();
  assert.equal(Store.isLocked(), true);
  assert.equal(JSON.stringify(Store.get()).includes('John Smith'), false);
  assert.equal(JSON.stringify(Store.get()).includes('120 S Oak St'), false);
  await Store.unlockWithPassphrase('lock-user-pass');
  assert.equal(Store.get().days[date].stops[0].customerName, 'John Smith');
});

await check('CSV formula injection is neutralized and xlsx stop numbers stay inline text', () => {
  assert.equal(csvCell('=CMD()'), '"\'=CMD()"');
  assert.equal(csvCell('+1+1'), '"\'+1+1"');
  assert.equal(csvCell('-2'), '"-2"');
  assert.equal(csvCell('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.equal(csvCell('\tTAB'), '"\'\tTAB"');
  assert.equal(csvCell('\rRET'), '"\'\rRET"');
  assert.equal(csvCell('380-3026'), '"380-3026"');
  const day = {
    date: '2026-12-25',
    stops: [{ stopNumber: '380-3026', customerName: '=HYPERLINK("http://evil")', address: '+1 Main', status: 'done', counts: {}, bottleReturns: -2, statusAt: '2026-12-25T15:04:00.000Z' }],
    phaseTimes: {}
  };
  const state = { profile: { clientName: 'FedEx', useProductSpecifics: false }, settings: { itemTypes: [], billingPlan: { tierId: 'tier2_ptt', cadence: 'monthly' } } };
  const csv = buildDailyCsv(day, state);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'\+1 Main"/);
  assert.match(csv, /"380-3026"/);
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(day, state));
  assert.match(xml, /t="inlineStr"/);
  assert.match(xml, /380-3026/);
  assert.match(xml, /042-0105|380-3026|T01/);
});

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  const src = String(text || '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; }
        else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') {
      if (cur.endsWith('\r')) cur = cur.slice(0, -1);
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) {
    if (cur.endsWith('\r')) cur = cur.slice(0, -1);
    row.push(cur);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''));
}

await check('CSV sanitizer keeps plain negative numbers numeric and still blocks formula injection', () => {
  assert.equal(csvCell(-4), '"-4"');
  assert.equal(csvCell(-11), '"-11"');
  assert.equal(csvCell('-1.5'), '"-1.5"');
  assert.equal(csvCell(-1.5), '"-1.5"');
  assert.equal(csvCell('-0'), '"-0"');
  assert.equal(csvCell('0'), '"0"');
  assert.equal(csvCell('4'), '"4"');
  assert.equal(csvCell('-1+1'), '"\'-1+1"');
  assert.equal(csvCell('-SUM(A1:A2)'), '"\'-SUM(A1:A2)"');
  assert.equal(csvCell('-cmd'), '"\'-cmd"');
  assert.equal(csvCell('- 4'), '"\'- 4"');
  assert.equal(csvCell('--4'), '"\'--4"');
  assert.equal(csvCell('-.5'), '"\'-.5"');
  assert.equal(csvCell('-4.'), '"\'-4."');
  assert.equal(csvCell('-4e2'), '"\'-4e2"');
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
  assert.equal(csvCell('+SUM(A1)'), '"\'+SUM(A1)"');
  assert.equal(csvCell('@cmd'), '"\'@cmd"');
  assert.equal(csvCell('\n-4'), '"\n-4"');
  assert.equal(csvCell('"-4"'), '"""-4"""');
});

await check('daily CSV Account # column is populated from stop fields, import headers, and notes', async () => {
  assert.equal(accountNumberOf({ accountNumber: '100234' }), '100234');
  assert.equal(accountNumberOf({ notes: 'Account # 100234 | Use side door' }), '100234');
  assert.equal(accountNumberOf({ notes: 'Acct: 100235' }), '100235');
  assert.equal(accountNumberOf({ notes: 'Gate code 4455' }), '');
  assert.equal(parseStopNoteDetails({ notes: 'Account # 100234 | Use side door' }).accountNumber, '100234');

  const parsedHeader = parseStopList('Stop Number,Account #,Customer Name,Address,Notes\nT8,100236,Oak St Bakery,120 Oak St,Side door');
  assert.equal(parsedHeader.stops.length, 1);
  assert.equal(parsedHeader.stops[0].accountNumber, '100236');
  assert.equal(parsedHeader.stops[0].notes.includes('Side door'), true);
  assert.equal(parsedHeader.stops[0].notes.includes('100236'), true);

  const parsedNotes = parseStopList('Stop Number,Customer Name,Address,Notes\nT9,Pine Dental Clinic,410 Pine Ave,Account #: 100237 | Front desk');
  assert.equal(parsedNotes.stops[0].accountNumber, '100237');

  const day = {
    date: '2026-12-25',
    stops: [
      {
        stopNumber: 'T8', customerName: 'Oak St Bakery', address: '120 Oak St',
        accountNumber: '100236', notes: 'Side door', logNote: 'left at dock',
        status: 'done', counts: { it_5g_purified: 2 }, bottleReturns: -2,
        statusAt: '2026-12-25T15:04:00.000Z'
      },
      {
        stopNumber: 'T9', customerName: 'Pine Dental Clinic', address: '410 Pine Ave',
        notes: 'Account #: 100237 | Front desk', logNote: '',
        status: 'attempted', counts: {}, bottleReturns: 0,
        statusAt: '2026-12-25T15:20:00.000Z'
      },
      {
        stopNumber: 'T10', customerName: 'Maple Street Library', address: '75 Maple St',
        notes: 'Ring bell', status: 'skipped', counts: {}, bottleReturns: 0
      }
    ],
    phaseTimes: {}
  };
  const state = {
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, productDisplayMode: 'names' },
    settings: { itemTypes: DEFAULT_ITEM_TYPES }
  };
  const csv = buildDailyCsv(day, state);
  const rows = parseCsv(csv);
  assert.equal(rows[0][2], 'Account #');
  assert.equal(rows[1][2], '100236');
  assert.equal(rows[2][2], '100237');
  assert.equal(rows[3][2], '');
  assert.equal(rows[1].at(-1), 'left at dock | Side door');
  assert.equal(rows[2].at(-1), 'Front desk');
  assert.equal(rows[2].at(-1).includes('100237'), false);
  assert.equal(csv.includes('Account # 100237'), false);

  await signInCulligan('acct-persist');
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: parsedHeader.stops.map((s, i) => ({
        ...s,
        id: 'st_acct_' + i,
        status: 'pending',
        counts: {},
        bottleReturns: 0,
        logNote: ''
      })),
      phase: 'before',
      phaseTimes: {}
    };
  });
  await Store.flush();
  Store.lockSession();
  await Store.unlockWithPassphrase('culligan-pass');
  assert.equal(Store.get().days[date].stops[0].accountNumber, '100236');
});

await check('CSV Shift Summary lists per-product and per-return totals as real numbers', () => {
  const day = {
    date: '2026-12-25',
    stops: [
      {
        stopNumber: 'T1', customerName: 'Oak St Bakery', address: '120 Oak St',
        counts: { it_5g_purified: 3, it_5g_di: 1, it_1g_di: 2 }, bottleReturns: -4,
        status: 'done', statusAt: '2026-12-25T15:04:00.000Z'
      },
      {
        stopNumber: 'T2', customerName: 'Pine Dental Clinic', address: '410 Pine Ave',
        counts: { it_5g_purified: 2, it_50lb_salt: 1 }, bottleReturns: -2,
        status: 'done', statusAt: '2026-12-25T15:20:00.000Z'
      },
      {
        stopNumber: 'T3', customerName: 'Maple Street Library', address: '75 Maple St',
        counts: { it_5g_purified: 9, it_40lb_salt: 4 }, bottleReturns: 0, status: 'attempted',
        statusAt: '2026-12-25T15:40:00.000Z'
      },
      {
        stopNumber: 'T4', customerName: 'Sample Stop A', address: '28 Birch Ln',
        counts: { it_5g_di: 7 }, bottleReturns: 0, status: 'skipped',
        statusAt: '2026-12-25T15:50:00.000Z'
      },
      {
        stopNumber: 'T5', customerName: 'Cedar Park Cafe', address: '902 Cedar Rd',
        counts: { it_1g_di: 6 }, bottleReturns: 0, status: 'pending'
      }
    ],
    phaseTimes: { started: '2026-12-25T14:00:00.000Z', clockedout: '2026-12-25T18:00:00.000Z' }
  };
  const state = {
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, productDisplayMode: 'names' },
    settings: { itemTypes: DEFAULT_ITEM_TYPES }
  };
  const csv = buildDailyCsv(day, state);
  const rows = parseCsv(csv);
  const summaryStart = rows.findIndex((r) => r[0] === 'Shift Summary');
  assert.ok(summaryStart > 0);
  const summary = Object.fromEntries(rows.slice(summaryStart + 1).map((r) => [r[0], r[1]]));
  assert.equal(summary['Total pieces'], '9');
  assert.equal(summary['5-Gallon Purified Water'], '5');
  assert.equal(summary['5-Gallon DI Water'], '1');
  assert.equal(summary['3-Gallon Purified Water'], '0');
  assert.equal(summary['1-Gallon DI Water'], '2');
  assert.equal(summary['50lb Salt'], '1');
  assert.equal(summary['40lb Salt'], '0');
  const productSum = ['5-Gallon Purified Water', '5-Gallon DI Water', '3-Gallon Purified Water', '1-Gallon DI Water', '50lb Salt', '40lb Salt']
    .reduce((n, key) => n + Number(summary[key] || 0), 0);
  assert.equal(String(productSum), summary['Total pieces']);
  assert.equal(summary['5-Gallon Purified Water Returns'], '-5');
  assert.equal(summary['5-Gallon DI Water Returns'], '-1');
  assert.equal(summary['3-Gallon Purified Water Returns'], '0');
  assert.equal(summary['Bottle Returns'], '-6');
  assert.equal(csv.includes("'-5"), false);
  assert.equal(csv.includes("'-6"), false);
  assert.equal(csv.includes("'-1"), false);
  const bakery = rows[1];
  const returnsHeader = rows[0].indexOf('5-Gallon Purified Water Returns');
  const bottleHeader = rows[0].indexOf('Bottle Returns');
  assert.equal(bakery[returnsHeader], '-3');
  assert.equal(bakery[bottleHeader], '-4');
});

await check('zero plaintext leak to storage, SW cache policy, and locked memory', async () => {
  await signInCulligan('leak-check');
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_leak', stopNumber: 'T01', customerName: 'Oak St Bakery',
        address: '120 Oak St', notes: 'side door', status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
    st.geocodeCache['120 oak st'] = { lat: 1, lng: 2, at: Date.now() };
  });
  await Store.flush();
  const profileId = Store.activeProfileId();
  const blobs = [];
  for (let i = 0; i < localStorage.length; i++) blobs.push(localStorage.getItem(localStorage.key(i)) || '');
  const joined = blobs.join('\n');
  assert.equal(joined.includes('Oak St Bakery'), false);
  assert.equal(joined.includes('120 Oak St'), false);
  assert.equal(joined.includes('side door'), false);
  const geo = localStorage.getItem('ra_client_' + profileId + '_geocache') || '';
  assert.ok(geo.includes('AES-256-GCM'));
  assert.equal(geo.includes('120 oak st'), false);

  const fs = await import('node:fs');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /isStaticAppShellRequest/);
  assert.equal(sw.includes('nominatim'), false);
  const appSrc = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const storeSrc = fs.readFileSync(new URL('../src/store.js', import.meta.url), 'utf8');
  assert.equal(/console\.log\(/.test(appSrc), false);
  assert.equal(/console\.log\(/.test(storeSrc), false);

  Store.lockSession();
  assert.equal(JSON.stringify(Store.get()).includes('Oak St Bakery'), false);
  Store.logout();
  assert.equal(JSON.stringify(Store.get()).includes('Oak St Bakery'), false);
});

await check('unknown-username lockout stores only HMAC keys, never plaintext input', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'known-user',
    passphrase: 'known-user-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  Store.logout();
  const mistyped = 'SecretPassphrase!';
  await assert.rejects(() => Store.login('unknown-user', 'whatever-pass'), /did not match/);
  await assert.rejects(() => Store.login(mistyped, 'whatever-pass'), /did not match/);
  const raw = localStorage.getItem(LOCKOUT_KEY) || '';
  assert.equal(raw.toLowerCase().includes('unknown-user'), false);
  assert.equal(raw.includes(mistyped), false);
  assert.equal(raw.toLowerCase().includes('secretpassphrase'), false);
  const unknownHash = await hashUsername('unknown-user');
  const mistypedHash = await hashUsername(mistyped);
  const parsed = JSON.parse(raw);
  assert.ok(parsed.accounts[unknownHash]);
  assert.ok(parsed.accounts[mistypedHash]);
  assert.equal(parsed.accounts['unknown-user'], undefined);
  assert.equal(parsed.accounts[mistyped.toLowerCase()], undefined);
});

await check('passphrase lock screen lockout remaining is tracked for accounts without a PIN', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'pass-lock',
    passphrase: 'pass-lock-secret',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  Store.lockSession();
  assert.equal(Store.hasPin(), false);
  await assert.rejects(() => Store.unlockWithPassphrase('wrong-pass'), /did not match/);
  await assert.rejects(() => Store.unlockWithPassphrase('wrong-pass'), /did not match/);
  await assert.rejects(() => Store.unlockWithPassphrase('wrong-pass'), /Too many attempts/);
  const remaining = await Store.lockScreenLockoutRemainingMs();
  assert.ok(remaining > 0);
  assert.equal(Store.pinLockoutRemainingMs() > 0, true);
});

await check('intentional picker failsafe and settle cleanup are wired in app.js', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /INTENTIONAL_PICKER_FAILSAFE_MS = 10000/);
  assert.match(app, /function disarmIntentionalPicker/);
  assert.match(app, /finally \{\s*disarmIntentionalPicker\(\);/);
  assert.match(app, /input\[type="file"\].*disarmIntentionalPicker|disarmIntentionalPicker\(\);\s*\}, true\)/);
  assert.match(app, /window\.addEventListener\('focus'/);
  assert.match(app, /lock-sign-out/);
  assert.match(app, /data-action="lock-sign-out">Sign out</);
  assert.match(app, /lockScreenLockoutRemainingMs/);
});

await check('new client starts with one admin and last-admin demote/remove is blocked', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  const created = await Store.createAccount({
    username: 'client-a-admin',
    passphrase: 'client-a-admin-pass',
    profile: { clientName: 'Client A', useProductSpecifics: false }
  });
  assert.equal(Store.activeRole(), 'admin');
  assert.ok(created.clientId);
  const team = await Store.listTeam();
  assert.equal(team.length, 1);
  assert.equal(team[0].role, 'admin');
  await assert.rejects(
    () => Store.changeTeamRoleWithPassphrases({
      adminPassphrase: 'client-a-admin-pass',
      username: 'client-a-admin',
      role: 'driver'
    }),
    /at least one admin/
  );
  await assert.rejects(
    () => Store.removeTeamUser({ adminPassphrase: 'client-a-admin-pass', username: 'client-a-admin' }),
    /at least one admin/
  );
  await Store.addTeamUser({ username: 'client-a-admin-2', passphrase: 'client-a-admin-2-pass', role: 'admin' });
  const demoted = await Store.changeTeamRoleWithPassphrases({
    adminPassphrase: 'client-a-admin-pass',
    username: 'client-a-admin',
    role: 'driver'
  });
  assert.equal(demoted.selfDemoted, true);
  assert.equal(Store.activeRole(), 'driver');
  assert.equal(Store.isAdmin(), false);
  assert.deepEqual(await Store.listTeam(), []);
  Store.logout();
  await Store.login('client-a-admin-2', 'client-a-admin-2-pass');
  const after = await Store.listTeam();
  assert.equal(after.find((u) => u.username === 'client-a-admin').role, 'driver');
  assert.equal(after.filter((u) => u.role === 'admin').length, 1);
});

await check('admin can clear lockout and reset a driver passphrase without losing stops', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'org-admin',
    passphrase: 'org-admin-pass',
    profile: { clientName: 'Org A', useProductSpecifics: false }
  });
  await Store.addTeamUser({ username: 'org-driver', passphrase: 'org-driver-pass', role: 'driver' });
  Store.logout();
  await Store.login('org-driver', 'org-driver-pass');
  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_keep', stopNumber: '380-3026', customerName: 'John Smith',
        address: '120 S Oak St [Boise, ID 83702]', status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
  });
  await Store.flush();
  Store.logout();
  await assert.rejects(() => Store.login('org-driver', 'wrong-pass'), /did not match/);
  await assert.rejects(() => Store.login('org-driver', 'wrong-pass'), /did not match/);
  await assert.rejects(() => Store.login('org-driver', 'wrong-pass'), /Too many attempts/);
  await Store.adminClearLockout({
    targetUsername: 'org-driver',
    adminUsername: 'org-admin',
    adminPassphrase: 'org-admin-pass'
  });
  await Store.adminResetPassphrase({
    targetUsername: 'org-driver',
    adminUsername: 'org-admin',
    adminPassphrase: 'org-admin-pass',
    temporaryPassphrase: 'temp-driver-pass'
  });
  await Store.login('org-driver', 'temp-driver-pass');
  assert.equal(Store.mustChangePassphrase(), true);
  assert.equal(Store.get().days[date].stops[0].stopNumber, '380-3026');
  await Store.changePassphrase({ currentPassphrase: 'temp-driver-pass', nextPassphrase: 'driver-new-pass' });
  assert.equal(Store.mustChangePassphrase(), false);
  Store.logout();
  await Store.login('org-driver', 'driver-new-pass');
  assert.equal(Store.get().days[date].stops[0].customerName, 'John Smith');
});

await check('cross-client admin unlock is rejected without leaking the other client', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'alpha-admin',
    passphrase: 'alpha-admin-pass',
    profile: { clientName: 'Alpha', useProductSpecifics: false }
  });
  await Store.addTeamUser({ username: 'alpha-driver', passphrase: 'alpha-driver-pass', role: 'driver' });
  Store.logout();
  await Store.createAccount({
    username: 'beta-admin',
    passphrase: 'beta-admin-pass',
    profile: { clientName: 'Beta', useProductSpecifics: false }
  });
  Store.logout();
  await assert.rejects(() => Store.login('alpha-driver', 'nope-pass-1'), /did not match/);
  await assert.rejects(() => Store.login('alpha-driver', 'nope-pass-1'), /did not match/);
  await assert.rejects(() => Store.login('alpha-driver', 'nope-pass-1'), /Too many attempts/);
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'alpha-driver',
      adminUsername: 'beta-admin',
      adminPassphrase: 'beta-admin-pass'
    }),
    /did not match/
  );
  await assert.rejects(
    () => Store.adminResetPassphrase({
      targetUsername: 'alpha-driver',
      adminUsername: 'beta-admin',
      adminPassphrase: 'beta-admin-pass',
      temporaryPassphrase: 'should-not-work'
    }),
    /did not match/
  );
  await assert.rejects(() => Store.login('alpha-driver', 'alpha-driver-pass'), /Too many attempts/);
});

await check('admin unlock prompt has independent HMAC lockout and encrypted audit events', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'audit-admin',
    passphrase: 'audit-admin-pass',
    profile: { clientName: 'Audit Co', useProductSpecifics: false }
  });
  await Store.addTeamUser({ username: 'audit-driver', passphrase: 'audit-driver-pass', role: 'driver' });
  Store.logout();
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'audit-driver',
      adminUsername: 'audit-admin',
      adminPassphrase: 'wrong-admin-pass'
    }),
    /did not match/
  );
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'audit-driver',
      adminUsername: 'audit-admin',
      adminPassphrase: 'wrong-admin-pass'
    }),
    /did not match/
  );
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'audit-driver',
      adminUsername: 'audit-admin',
      adminPassphrase: 'wrong-admin-pass'
    }),
    /Too many attempts/
  );
  const rawLock = localStorage.getItem(LOCKOUT_KEY) || '';
  assert.equal(rawLock.includes('audit-admin'), false);
  assert.equal(rawLock.includes('audit-driver'), false);
  const adminHash = await hashUsername('admin-unlock:audit-admin');
  assert.ok(JSON.parse(rawLock).admins[adminHash]);

  const lockState = JSON.parse(rawLock);
  lockState.admins[adminHash].until = 0;
  if (lockState.adminDevice) lockState.adminDevice.until = 0;
  localStorage.setItem(LOCKOUT_KEY, JSON.stringify(lockState));
  await Store.adminClearLockout({
    targetUsername: 'audit-driver',
    adminUsername: 'audit-admin',
    adminPassphrase: 'audit-admin-pass'
  });
  await Store.login('audit-admin', 'audit-admin-pass');
  const audit = await Store.readAuditLog();
  assert.ok(audit.some((e) => e.type === 'add_user'));
  assert.ok(audit.some((e) => e.type === 'clear_lockout'));
  const blobs = [];
  for (let i = 0; i < localStorage.length; i++) blobs.push(localStorage.getItem(localStorage.key(i)) || '');
  const joined = blobs.join('\n');
  assert.equal(joined.includes('clear_lockout'), false);
  assert.equal(joined.includes('audit-driver'), false);
  assert.equal(joined.includes('John Smith'), false);
});

await check('rotating guessed admin usernames still triggers device-wide admin unlock backoff', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'rotate-admin',
    passphrase: 'rotate-admin-pass',
    profile: { clientName: 'Rotate Co', useProductSpecifics: false }
  });
  await Store.addTeamUser({ username: 'rotate-driver', passphrase: 'rotate-driver-pass', role: 'driver' });
  Store.logout();

  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'rotate-driver',
      adminUsername: 'guess-admin-one',
      adminPassphrase: 'wrong-admin-pass'
    }),
    /did not match/
  );
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'rotate-driver',
      adminUsername: 'guess-admin-two',
      adminPassphrase: 'wrong-admin-pass'
    }),
    /did not match/
  );
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'rotate-driver',
      adminUsername: 'guess-admin-three',
      adminPassphrase: 'wrong-admin-pass'
    }),
    /Too many attempts/
  );

  const rawLock = localStorage.getItem(LOCKOUT_KEY) || '';
  assert.equal(rawLock.includes('guess-admin-one'), false);
  assert.equal(rawLock.includes('guess-admin-two'), false);
  assert.equal(rawLock.includes('guess-admin-three'), false);
  assert.equal(rawLock.includes('rotate-admin'), false);
  const parsed = JSON.parse(rawLock);
  assert.ok(parsed.adminDevice && parsed.adminDevice.fails >= 3);
  assert.ok(parsed.adminDevice.until > Date.now());
  await assert.rejects(
    () => Store.adminClearLockout({
      targetUsername: 'rotate-driver',
      adminUsername: 'rotate-admin',
      adminPassphrase: 'rotate-admin-pass'
    }),
    /Too many attempts/
  );

  parsed.adminDevice.until = 0;
  for (const rec of Object.values(parsed.admins || {})) rec.until = 0;
  localStorage.setItem(LOCKOUT_KEY, JSON.stringify(parsed));
  await Store.adminClearLockout({
    targetUsername: 'rotate-driver',
    adminUsername: 'rotate-admin',
    adminPassphrase: 'rotate-admin-pass'
  });
  const cleared = JSON.parse(localStorage.getItem(LOCKOUT_KEY) || '{}');
  assert.equal(cleared.adminDevice.fails, 0);
  assert.equal(cleared.adminDevice.until, 0);
});

await check('self-demote and self-remove clean up the admin session', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'self-admin',
    passphrase: 'self-admin-pass',
    profile: { clientName: 'Self Co', useProductSpecifics: false }
  });
  await Store.addTeamUser({ username: 'self-admin-2', passphrase: 'self-admin-2-pass', role: 'admin' });
  const demoted = await Store.changeTeamRoleWithPassphrases({
    adminPassphrase: 'self-admin-pass',
    username: 'self-admin',
    role: 'driver'
  });
  assert.equal(demoted.selfDemoted, true);
  assert.equal(Store.activeRole(), 'driver');
  assert.equal(Store.isAdmin(), false);
  assert.deepEqual(await Store.listTeam(), []);
  assert.deepEqual(await Store.readAuditLog(), []);

  Store.logout();
  await Store.login('self-admin-2', 'self-admin-2-pass');
  await Store.addTeamUser({ username: 'self-admin-3', passphrase: 'self-admin-3-pass', role: 'admin' });
  const removed = await Store.removeTeamUser({
    adminPassphrase: 'self-admin-2-pass',
    username: 'self-admin-2'
  });
  assert.equal(removed.loggedOut, true);
  assert.equal(Store.needsLogin(), true);
});

await check('credential prompts are gone and session caches purge on lock helpers', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal(/prompt\([^)]*passphrase/i.test(app), false);
  assert.equal(/prompt\([^)]*PIN/i.test(app), false);
  assert.match(app, /id="temp-pass" type="password"/);
  assert.match(app, /id="team-admin-pass" type="password"/);
  assert.match(app, /teamCache = \[\]/);
  assert.match(app, /auditCache = \[\]/);
  assert.match(app, /function clearSessionBuffers\(\) \{[\s\S]*teamCache = \[\]/);
  assert.match(app, /function logoutNow\(\) \{[\s\S]*clearSessionBuffers\(\)/);
  assert.match(app, /function lockNow\(\) \{[\s\S]*clearSessionBuffers\(\)/);
  const store = fs.readFileSync(new URL('../src/store.js', import.meta.url), 'utf8');
  assert.equal(store.includes('setTeamRole'), false);
  assert.match(store, /admin\.role !== ROLE_ADMIN \|\| admin\.clientId !== target\.clientId \|\| !admin\.adminKey/);
});

await check('auto-lock defaults to 30 minutes and brief backgrounding does not lock', async () => {
  assert.equal(DEFAULT_AUTO_LOCK_MINUTES, 30);
  assert.equal(normalizeAutoLockMinutes(5), 30);
  assert.equal(normalizeAutoLockMinutes(15), 15);
  assert.equal(normalizeAutoLockMinutes(0), 0);
  const now = 1_000_000;
  assert.equal(autoLockDue({ now, lastActivity: now - 60_000, backgroundedAt: now - 60_000, minutes: 30 }), false);
  assert.equal(autoLockDue({ now, lastActivity: now - 31 * 60_000, backgroundedAt: 0, minutes: 30 }), true);
  assert.equal(autoLockDue({ now, lastActivity: now, backgroundedAt: now - 31 * 60_000, minutes: 30 }), true);
  assert.equal(autoLockDue({ now, lastActivity: now - 31 * 60_000, backgroundedAt: now - 31 * 60_000, minutes: 0 }), false);

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'maps-driver',
    passphrase: 'maps-driver-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  assert.equal(Store.get().settings.security.autoLockMinutes, 30);
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const backgrounded = app.slice(app.indexOf('function handleBackgrounded()'), app.indexOf('function handleForegrounded()'));
  assert.match(backgrounded, /applyPrivacyBlur\(true\)/);
  assert.equal(backgrounded.includes('lockSession'), false);
  assert.match(app, /maybeLockIfTimeoutExpired/);
  assert.match(app, /15 minutes/);
  assert.match(app, /Manual only/);
  assert.match(app, /Lock Now/);
});

await check('sign-in loads the matching client profile with no cross-client listing', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  const fedex = await Store.createAccount({
    username: 'fedex-login',
    passphrase: 'fedex-login-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  Store.logout();
  const culligan = await Store.createAccount({
    username: 'culligan-login',
    passphrase: 'culligan-login-pass',
    profile: { clientName: 'Culligan (Test Profile)', useProductSpecifics: true, isTestProfile: true }
  });
  Store.logout();
  await Store.login('fedex-login', 'fedex-login-pass');
  assert.equal(Store.activeClientId(), fedex.clientId);
  assert.equal(Store.get().profile.clientName, 'FedEx');
  assert.equal(JSON.stringify(Store.get()).includes('Culligan'), false);
  const team = await Store.listTeam();
  assert.equal(team.some((u) => u.username === 'culligan-login'), false);
  Store.logout();
  await Store.login('culligan-login', 'culligan-login-pass');
  assert.equal(Store.activeClientId(), culligan.clientId);
  assert.equal(Store.get().profile.clientName, 'Culligan (Test Profile)');
  assert.equal(JSON.stringify(Store.get()).includes('FedEx'), false);

  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal(app.includes('Switch account'), false);
  assert.equal(app.includes('Switch Account'), false);
  assert.match(app, /data-action="lock-sign-out">Sign out</);
  const settingsFn = app.slice(app.indexOf('function renderSettings()'), app.indexOf('function openTeamActionSheet()'));
  assert.equal(settingsFn.includes('load-culligan-preset'), false);
});

await check('user-visible copy says password, never passphrase', async () => {
  const fs = await import('node:fs');
  const files = ['src/app.js', 'src/accounts.js', 'src/store.js', 'index.html'];
  const internal = /unlock-passphrase|force-passphrase|reset_passphrase|mustChangePassphrase|changePassphrase|unlockWithPassphrase|adminResetPassphrase|adminPassphrase|temporaryPassphrase|currentPassphrase|nextPassphrase|targetPassphrase|actorPassphrase|resetUserPassphrase|changeOwnPassphrase|changeTeamRoleWithPassphrases|assertPassphrase|MIN_ACCOUNT_PASSPHRASE_LENGTH|setupDraft\.passphrase|d\.passphrase|\bpassphrase\b/g;
  for (const file of files) {
    const text = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    const hits = text.split('\n').filter((line) => {
      if (!/passphrase/i.test(line)) return false;
      if (/^\s*\/\//.test(line) || /^\s*\*/.test(line)) return false;
      return /passphrase/i.test(line.replace(internal, ''));
    });
    assert.deepEqual(hits, [], file + ' still has user-facing passphrase copy: ' + hits.join(' | '));
  }
});

await check('client bundle has no xAI key material', async () => {
  const fs = await import('node:fs');
  const files = ['src/app.js', 'src/aiClient.js', 'src/store.js', 'src/liveVoice.js', 'index.html'];
  for (const file of files) {
    const text = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.equal(text.includes('XAI_API_KEY'), false, file);
  }
  const proxyClient = fs.readFileSync(new URL('../src/aiClient.js', import.meta.url), 'utf8');
  assert.equal(proxyClient.includes('api.x.ai'), false);
});

await check('billing plan stores only tier and cadence with approved prices', () => {
  assert.deepEqual(normalizeBillingPlan({}), { tierId: 'tier2_ptt', cadence: 'monthly' });
  assert.deepEqual(normalizeBillingPlan({ paySchedule: { frequency: 'biweekly' }, pay: { hourlyRate: 16 } }), { tierId: 'tier2_ptt', cadence: 'monthly' });
  assert.deepEqual(normalizeBillingPlan({ billingPlan: { tierId: 'tier4_full_b2b', cadence: 'annual' } }), { tierId: 'tier4_full_b2b', cadence: 'annual' });
  assert.deepEqual(normalizeBillingPlan({ billingPlan: { tierId: 'tier3_full_b2b', cadence: 'annual' } }), { tierId: 'tier4_full_b2b', cadence: 'annual' });
  assert.deepEqual(normalizeBillingPlan({ tierId: 'tier3_full_appstore', cadence: 'biannual' }), { tierId: 'tier4_full_appstore', cadence: 'biannual' });
  assert.deepEqual(normalizeBillingPlan({ billingPlan: { tierId: 'tier9_unknown', cadence: 'annual' } }), { tierId: 'tier2_ptt', cadence: 'annual' });
  assert.equal(billingPriceLabel('tier1_text', 'monthly'), '$4.99/mo');
  assert.equal(billingPriceLabel('tier2_ptt', 'biannual'), '$45.54 / 6 mo');
  assert.equal(billingPriceLabel('tier3_light', 'annual'), '$183.49 / yr');
  assert.equal(billingPriceLabel('tier3_standard', 'monthly'), '$38.99/mo');
  assert.equal(billingPriceLabel('tier4_full_b2b', 'biannual'), '$1,590.30 / 6 mo');
  assert.equal(billingPriceLabel('tier4_full_appstore', 'annual'), '$3,563.89 / yr');
  assert.equal(isLiveVoiceTier('tier1_text'), false);
  assert.equal(isLiveVoiceTier('tier2_ptt'), false);
  assert.equal(isLiveVoiceTier('tier3_light'), true);
  assert.equal(isLiveVoiceTier('tier3_standard'), true);
  assert.equal(isLiveVoiceTier('tier4_full_b2b'), true);
  assert.equal(isLiveVoiceTier('tier4_full_appstore'), true);
  assert.equal(isLiveVoiceTier('tier3_full_b2b'), true);
  assert.equal(isLiveVoiceTier('tier3_full_appstore'), true);
});

await check('legacy paySchedule profiles migrate without losing stops', async () => {
  const migrated = normalizeState({
    schemaVersion: 3,
    profile: { clientName: CULLIGAN_TEST_CLIENT_NAME, useProductSpecifics: true, productDisplayMode: 'names', isTestProfile: true },
    settings: {
      itemTypes: DEFAULT_ITEM_TYPES,
      paySchedule: { frequency: 'biweekly', weekStartDay: 0 },
      pay: { hourlyRate: 16, pieceRate: 0.5, palletRate: 10 }
    },
    days: {
      '2026-12-25': {
        date: '2026-12-25',
        stops: [{ id: 'st_keep', stopNumber: 'T01', customerName: 'Oak St Bakery', address: '120 Oak St', status: 'done', counts: { it_5g_purified: 1 } }],
        phaseTimes: {}
      }
    },
    history: [{ id: 'h_keep', name: 'Oak St Bakery', status: 'done' }]
  });
  assert.deepEqual(migrated.settings.billingPlan, { tierId: 'tier2_ptt', cadence: 'monthly' });
  assert.equal(migrated.settings.pay, undefined);
  assert.equal(migrated.settings.paySchedule, undefined);
  assert.equal(migrated.days['2026-12-25'].stops[0].stopNumber, 'T01');
  assert.equal(migrated.history[0].name, 'Oak St Bakery');
  const migratedTier4 = normalizeState({
    schemaVersion: 3,
    profile: { clientName: 'FedEx', useProductSpecifics: false },
    settings: { itemTypes: [], billingPlan: { tierId: 'tier3_full_appstore', cadence: 'annual' } },
    days: {
      '2026-12-25': {
        date: '2026-12-25',
        stops: [{ id: 'st_t4', stopNumber: '380-3026', customerName: 'John Smith', address: '120 S Oak St', status: 'done' }],
        phaseTimes: {}
      }
    },
    history: []
  });
  assert.deepEqual(migratedTier4.settings.billingPlan, { tierId: 'tier4_full_appstore', cadence: 'annual' });
  assert.equal(migratedTier4.days['2026-12-25'].stops[0].stopNumber, '380-3026');

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'legacy-pay',
    passphrase: 'legacy-pay-pass',
    profile: {
      clientName: CULLIGAN_TEST_CLIENT_NAME,
      useProductSpecifics: true,
      isTestProfile: true,
      products: DEFAULT_ITEM_TYPES,
      pay: { frequency: 'biweekly', hourlyRate: 16, pieceRate: 0.5, palletRate: 10 }
    }
  });
  assert.deepEqual(Store.get().settings.billingPlan, { tierId: 'tier2_ptt', cadence: 'monthly' });
  assert.equal(Store.get().settings.pay, undefined);
});

await check('app source has no card, CVV, bank, routing, or ACH inputs', async () => {
  const fs = await import('node:fs');
  const files = ['src/app.js', 'src/store.js', 'src/profile.js', 'index.html'];
  const banned = /credit card|card number|\bcvv\b|routing number|bank account|\bach\b|account number/i;
  for (const file of files) {
    const text = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.equal(banned.test(text), false, file);
  }
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal(app.includes('Hourly ($/hr)'), false);
  assert.equal(app.includes('Payment schedule'), false);
  assert.equal(app.includes('Est. pay'), false);
  assert.match(app, /Client Billing Schedule/);
  assert.match(app, /Billing Schedule/);
});

const {
  LIVE_VOICE_TOOL_NAMES,
  dispatchLiveVoiceTool,
  createLiveVoiceToolContext,
  liveVoiceToolDefinitions,
  isAllowlistedLiveVoiceTool,
  claimHandledCallId,
  resolveLiveVoiceWsUrl,
  LIVE_VOICE_WS_URL,
  startLiveVoiceSession,
  teardownLiveVoice,
  setLiveVoiceTransport,
  setLiveVoiceQuietMode,
  getLiveVoiceQuietMode
} = await import('../src/liveVoice.js');

async function seedLiveVoiceRoute() {
  await signInCulligan('livevoice-unit');
  const date = todayKey();
  Store.update((st) => {
    st.settings.billingPlan = { tierId: 'tier3_light', cadence: 'monthly' };
    const day = Store.getDay(date, true);
    day.stops = [
      { id: 'st_live_1', stopNumber: 'T1', code: 'T1', customerName: 'Oak St Bakery', name: 'Oak St Bakery', address: '120 Oak St', notes: 'Use side door', tags: [], willCall: false, status: 'pending', counts: {}, bottleReturns: 0, logNote: '' },
      { id: 'st_live_2', stopNumber: 'T2', code: 'T2', customerName: 'Pine Dental Clinic', name: 'Pine Dental Clinic', address: '410 Pine Ave', notes: 'Front desk', tags: [], willCall: true, status: 'pending', counts: {}, bottleReturns: 0, logNote: '' }
    ];
  });
  return createLiveVoiceToolContext({ store: Store, date, undoStack: [] });
}

await check('Live Voice tools are a strict 7-item allowlist with zero willCall', () => {
  assert.deepEqual(LIVE_VOICE_TOOL_NAMES, [
    'mark_stop_status',
    'set_stop_items',
    'append_stop_note',
    'get_next_stop',
    'get_route_summary',
    'undo_last_voice_action',
    'set_quiet_mode'
  ]);
  const defs = JSON.stringify(liveVoiceToolDefinitions({ useProductSpecifics: true }));
  assert.equal(/willCall/i.test(defs), false);
  assert.equal(isAllowlistedLiveVoiceTool('wipe'), false);
  assert.equal(isAllowlistedLiveVoiceTool('admin_reset'), false);
  assert.equal(isLiveVoiceTier('tier2_ptt'), false);
  assert.equal(isLiveVoiceTier('tier3_standard'), true);
});

await check('Live Voice dispatcher rejects blocked tools and invalid arguments', async () => {
  const ctx = await seedLiveVoiceRoute();
  const blocked = dispatchLiveVoiceTool('wipe_all', {}, ctx);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'TOOL_BLOCKED');
  const missing = dispatchLiveVoiceTool('mark_stop_status', { stopId: 'nope', status: 'delivered' }, ctx);
  assert.equal(missing.ok, false);
  const badQty = dispatchLiveVoiceTool('set_stop_items', { stopId: 'st_live_1', counts: { it_5g_purified: 10000 } }, ctx);
  assert.equal(badQty.ok, false);
  const badProduct = dispatchLiveVoiceTool('set_stop_items', { stopId: 'st_live_1', counts: { it_fake: 1 } }, ctx);
  assert.equal(badProduct.ok, false);
  assert.equal(Store.getDay(todayKey()).stops[0].status, 'pending');
});

await check('mark_stop_status returns next stop without willCall and undo restores state', async () => {
  const ctx = await seedLiveVoiceRoute();
  const marked = dispatchLiveVoiceTool('mark_stop_status', {
    stopId: 'st_live_1',
    status: 'delivered',
    counts: { it_5g_purified: 2 }
  }, ctx);
  assert.equal(marked.ok, true);
  assert.equal(marked.previousStatus, 'pending');
  assert.equal(marked.nextStop.stopNumber, 'T2');
  assert.equal(marked.nextStop.customerName, 'Pine Dental Clinic');
  assert.equal('willCall' in (marked.nextStop || {}), false);
  assert.equal(JSON.stringify(marked).includes('willCall'), false);
  assert.equal(Store.getDay(todayKey()).stops[0].status, 'done');
  const next = dispatchLiveVoiceTool('get_next_stop', {}, ctx);
  assert.equal(next.nextStop.stopId, 'st_live_2');
  assert.equal(JSON.stringify(next).includes('willCall'), false);
  const undone = dispatchLiveVoiceTool('undo_last_voice_action', {}, ctx);
  assert.equal(undone.ok, true);
  assert.equal(Store.getDay(todayKey()).stops[0].status, 'pending');
});

await check('Quiet Mode hard-blocks mutations and hang-up tools until resume', async () => {
  const ctx = await seedLiveVoiceRoute();
  const quiet = dispatchLiveVoiceTool('set_quiet_mode', { enabled: true }, ctx);
  assert.equal(quiet.ok, true);
  assert.equal(ctx.quietMode, true);
  const blocked = dispatchLiveVoiceTool('mark_stop_status', { stopId: 'st_live_1', status: 'skipped' }, ctx);
  assert.equal(blocked.code, 'QUIET_MODE');
  assert.equal(Store.getDay(todayKey()).stops[0].status, 'pending');
  const hangup = dispatchLiveVoiceTool('end_call', {}, ctx);
  assert.equal(hangup.code, 'TOOL_BLOCKED');
  const stillQuiet = dispatchLiveVoiceTool('get_next_stop', {}, ctx);
  assert.equal(stillQuiet.code, 'QUIET_MODE');
  const resume = dispatchLiveVoiceTool('set_quiet_mode', { enabled: false }, ctx);
  assert.equal(resume.ok, true);
  assert.equal(ctx.quietMode, false);
  const after = dispatchLiveVoiceTool('append_stop_note', { stopId: 'st_live_1', mode: 'append', note: 'Gate code 12' }, ctx);
  assert.equal(after.ok, true);
  assert.match(Store.getDay(todayKey()).stops[0].notes, /Gate code 12/);
});

await check('locked Live Voice dispatcher cannot mutate stops', async () => {
  const ctx = await seedLiveVoiceRoute();
  Store.lockSession();
  const locked = dispatchLiveVoiceTool('mark_stop_status', { stopId: 'st_live_1', status: 'delivered' }, ctx);
  assert.equal(locked.code, 'LOCKED');
});

await check('Live Voice claimHandledCallId ignores duplicate call_id values', () => {
  const runtime = { handledCallIds: new Set() };
  assert.equal(claimHandledCallId(runtime, 'call_1'), true);
  assert.equal(claimHandledCallId(runtime, 'call_1'), false);
  assert.equal(claimHandledCallId(runtime, 'call_2'), true);
  runtime.handledCallIds.clear();
  assert.equal(claimHandledCallId(runtime, 'call_1'), true);
});

await check('Live Voice source keeps Quiet Mode mic uplink and suppresses playback', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/liveVoice.js', import.meta.url), 'utf8');
  assert.equal(src.includes('if (runtime.toolCtx.quietMode) return;'), false);
  assert.match(src, /if \(runtime\.toolCtx && runtime\.toolCtx\.quietMode\) return;/);
  assert.match(src, /sessionRuntime = null;/);
  const teardown = src.slice(src.indexOf('export async function teardownLiveVoice'));
  assert.equal(teardown.indexOf('sessionRuntime = null') < teardown.indexOf('await closeAudio(runtime)'), true);
  assert.equal(teardown.indexOf('releaseWakeLock(runtime)') < teardown.indexOf('await closeAudio(runtime)'), true);
  assert.equal(src.includes('JSON.stringify({ entitlementToken })'), false);
  assert.equal(src.includes('JSON.stringify({ leaseId, entitlementToken })'), false);
});

await check('Live Voice WebSocket URL is locked except on localhost test hosts', () => {
  assert.equal(resolveLiveVoiceWsUrl('wss://evil.example/v1/realtime', 'jesse354.github.io'), LIVE_VOICE_WS_URL);
  assert.equal(resolveLiveVoiceWsUrl('wss://evil.example/v1/realtime', 'localhost'), 'wss://evil.example/v1/realtime');
  assert.equal(resolveLiveVoiceWsUrl('wss://evil.example/v1/realtime', '127.0.0.1'), 'wss://evil.example/v1/realtime');
  assert.equal(resolveLiveVoiceWsUrl('', 'example.com'), LIVE_VOICE_WS_URL);
});

await check('duplicate Live Voice tool events with the same call_id mutate a stop once', async () => {
  await seedLiveVoiceRoute();
  let socket;
  setLiveVoiceTransport({
    skipMic: true,
    mintSession: async () => ({ ok: true, clientSecret: 's', leaseId: 'lease-unit', remainingSec: 100, capSec: 200, leaseDurationSec: 600 }),
    createWebSocket: () => {
      socket = {
        readyState: 1,
        sent: [],
        send(data) { this.sent.push(String(data)); },
        close() { this.readyState = 3; if (this.onclose) this.onclose(); }
      };
      queueMicrotask(() => socket.onmessage && socket.onmessage({ data: JSON.stringify({ type: 'session.created' }) }));
      return socket;
    }
  });
  const started = await startLiveVoiceSession({
    store: Store,
    date: todayKey(),
    billingPlan: { tierId: 'tier3_light' },
    proxyBase: 'https://example.test'
  });
  assert.equal(started.ok, true);
  const payload = {
    type: 'response.function_call_arguments.done',
    name: 'mark_stop_status',
    call_id: 'dup_call',
    arguments: JSON.stringify({ stopId: 'st_live_1', status: 'delivered' })
  };
  socket.onmessage({ data: JSON.stringify(payload) });
  socket.onmessage({ data: JSON.stringify({ type: 'response.output_item.done', item: { type: 'function_call', name: 'mark_stop_status', call_id: 'dup_call', arguments: payload.arguments } }) });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(Store.getDay(todayKey()).stops[0].status, 'done');
  const outputs = socket.sent.filter((row) => row.includes('function_call_output'));
  assert.equal(outputs.length, 1);
  setLiveVoiceQuietMode(true);
  assert.equal(getLiveVoiceQuietMode(), true);
  setLiveVoiceQuietMode(false);
  assert.equal(getLiveVoiceQuietMode(), false);
  await teardownLiveVoice({ fetchEnd: false });
  setLiveVoiceTransport(null);
});

await check('Live Voice startup aborts if the session is locked during mint or mic setup', async () => {
  await seedLiveVoiceRoute();
  let resolveMint;
  let openedSocket = 0;
  const ended = [];
  setLiveVoiceTransport({
    skipMic: true,
    fetchImpl: async (url, opts) => {
      ended.push({ url: String(url), body: opts && opts.body });
      return { ok: true, json: async () => ({ ok: true }) };
    },
    mintSession: () => new Promise((resolve) => { resolveMint = resolve; }),
    createWebSocket: () => {
      openedSocket += 1;
      return { readyState: 1, send() {}, close() {} };
    }
  });
  const pending = startLiveVoiceSession({
    store: Store,
    date: todayKey(),
    billingPlan: { tierId: 'tier3_light' },
    proxyBase: 'https://example.test',
    entitlementToken: 'tok'
  });
  await new Promise((r) => setTimeout(r, 10));
  Store.lockSession();
  await teardownLiveVoice({ fetchEnd: false });
  resolveMint({ ok: true, clientSecret: 's', leaseId: 'lease-race', remainingSec: 10, capSec: 20, leaseDurationSec: 600 });
  const cancelled = await pending;
  assert.equal(cancelled.cancelled, true);
  assert.equal(openedSocket, 0);
  assert.equal(ended.some((row) => row.url.includes('/voice/session/end') && String(row.body).includes('lease-race')), true);

  await seedLiveVoiceRoute();
  let resolveMic;
  let tracksStopped = false;
  openedSocket = 0;
  setLiveVoiceTransport({
    skipMic: false,
    disableWorklet: true,
    mintSession: async () => ({ ok: true, clientSecret: 's', leaseId: 'lease-mic', remainingSec: 10, capSec: 20, leaseDurationSec: 600 }),
    getUserMedia: () => new Promise((resolve) => { resolveMic = resolve; }),
    AudioContextImpl: class {
      constructor() { this.sampleRate = 24000; this.destination = {}; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createScriptProcessor() { return { connect() {}, disconnect() {} }; }
      close() {}
    },
    createWebSocket: () => {
      openedSocket += 1;
      return { readyState: 1, send() {}, close() {} };
    },
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) })
  });
  const micPending = startLiveVoiceSession({
    store: Store,
    date: todayKey(),
    billingPlan: { tierId: 'tier3_light' },
    proxyBase: 'https://example.test',
    entitlementToken: 'tok'
  });
  await new Promise((r) => setTimeout(r, 10));
  Store.lockSession();
  await teardownLiveVoice({ fetchEnd: false });
  resolveMic({
    getTracks: () => [{ stop() { tracksStopped = true; } }]
  });
  const micCancelled = await micPending;
  assert.equal(micCancelled.cancelled, true);
  assert.equal(openedSocket, 0);
  assert.equal(tracksStopped, true);
  await teardownLiveVoice({ fetchEnd: false });
  setLiveVoiceTransport(null);
});

await check('Quiet Mode blocked tool calls do not send response.create', async () => {
  await seedLiveVoiceRoute();
  let socket;
  setLiveVoiceTransport({
    skipMic: true,
    mintSession: async () => ({ ok: true, clientSecret: 's', leaseId: 'lease-quiet', remainingSec: 10, capSec: 20, leaseDurationSec: 600 }),
    createWebSocket: () => {
      socket = {
        readyState: 1,
        sent: [],
        send(data) { this.sent.push(String(data)); },
        close() { this.readyState = 3; }
      };
      queueMicrotask(() => socket.onmessage && socket.onmessage({ data: JSON.stringify({ type: 'session.created' }) }));
      return socket;
    }
  });
  const started = await startLiveVoiceSession({
    store: Store,
    date: todayKey(),
    billingPlan: { tierId: 'tier3_light' },
    proxyBase: 'https://example.test'
  });
  assert.equal(started.ok, true);
  setLiveVoiceQuietMode(true);
  socket.sent.length = 0;
  socket.onmessage({
    data: JSON.stringify({
      type: 'response.function_call_arguments.done',
      name: 'mark_stop_status',
      call_id: 'quiet_block',
      arguments: JSON.stringify({ stopId: 'st_live_1', status: 'skipped' })
    })
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(Store.getDay(todayKey()).stops[0].status, 'pending');
  assert.equal(socket.sent.some((row) => row.includes('function_call_output')), true);
  assert.equal(socket.sent.some((row) => row.includes('response.create')), false);
  socket.sent.length = 0;
  socket.onmessage({
    data: JSON.stringify({
      type: 'response.function_call_arguments.done',
      name: 'set_quiet_mode',
      call_id: 'quiet_resume',
      arguments: JSON.stringify({ enabled: false })
    })
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(getLiveVoiceQuietMode(), false);
  assert.equal(socket.sent.some((row) => row.includes('response.create')), true);
  await teardownLiveVoice({ fetchEnd: false });
  setLiveVoiceTransport(null);
});

await check('app source resets Live Voice quota on session clear and skips local first-call TTS', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /liveVoiceQuota = \{ remainingSec: null, capSec: null \}/);
  assert.equal(app.includes('speak(QUIET_MODE_HINT)'), false);
  assert.match(app, /undo_last_voice_action/);
  assert.match(app, /toast\('Last change undone'\)/);
  const chrome = app.slice(app.indexOf('function renderLiveVoiceChrome'), app.indexOf('function showQuietModeHint'));
  assert.equal(chrome.includes("currentTab === 'route'"), false);
});

await check('navigation allowlist builds zero-PII URLs and rejects unknown keys', async () => {
  assert.deepEqual(NAV_APP_IDS, ['default', 'google_maps', 'apple_maps', 'waze', 'copilot', 'hammer', 'trucker_path']);
  assert.equal(Object.isFrozen(NAV_APPS), true);
  assert.equal(normalizeNavApp('google_maps'), 'google_maps');
  assert.equal(normalizeNavApp('waze'), 'waze');
  assert.equal(normalizeNavApp('not-an-app'), 'default');
  assert.equal(normalizeNavApp(''), 'default');
  assert.equal(normalizeNavApp(null), 'default');
  assert.equal(normalizeNavApp('__proto__'), 'default');
  assert.equal(normalizeNavApp('constructor'), 'default');
  assert.equal(normalizeNavApp('prototype'), 'default');
  assert.equal(normalizeNavApp('toString'), 'default');
  assert.equal(normalizeNavApp('javascript:alert(1)'), 'default');

  const stop = {
    customerName: 'Jane Customer',
    name: 'Jane Customer',
    stopNumber: '380-3026',
    notes: 'Gate code 4455',
    logNote: 'Left at dock',
    tags: ['secret-tag'],
    address: '120 Oak St & Pine #4',
    lat: 43.615,
    lng: -116.202
  };
  const pii = ['Jane Customer', '380-3026', 'Gate code 4455', 'Left at dock', 'secret-tag', '4455'];
  for (const id of NAV_APP_IDS) {
    const url = buildNavigationUrl(stop, id, 'web');
    assert.equal(typeof url, 'string', id);
    assert.equal(isSafeNavigationUrl(url), true, id + ' ' + url);
    for (const leak of pii) assert.equal(url.includes(leak), false, id + ' leaked ' + leak + ' in ' + url);
    assert.equal(url.includes('Jane'), false, id);
  }

  const google = buildNavigationUrl(stop, 'google_maps', 'web');
  assert.match(google, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/);
  assert.equal(google.includes(encodeURIComponent('120 Oak St & Pine #4')), true);
  const apple = buildNavigationUrl(stop, 'apple_maps', 'ios');
  assert.match(apple, /^https:\/\/maps\.apple\.com\/\?daddr=/);
  const waze = buildNavigationUrl(stop, 'waze', 'android');
  assert.equal(waze, 'https://waze.com/ul?ll=43.615,-116.202&navigate=yes');
  const copilot = buildNavigationUrl(stop, 'copilot', 'android');
  assert.equal(copilot, 'copilot://options?type=STOPS&stop=Start|||||||&stop=End||||||43.615|-116.202');
  const hammer = buildNavigationUrl(stop, 'hammer', 'ios');
  assert.equal(hammer, 'https://hammerapp.com/app/route/current-location/43.615,-116.202');
  const truckerIos = buildNavigationUrl(stop, 'trucker_path', 'ios');
  assert.equal(truckerIos, 'truckerpath://cal_route?daddr=43.615,-116.202');
  const truckerAndroid = buildNavigationUrl(stop, 'trucker_path', 'android');
  assert.equal(truckerAndroid, 'truckerpath://cal_route?d_addr=43.615,-116.202');

  const special = { address: '12 A&B St, Suite #4 / "Dock"', notes: 'Gate 9988', customerName: 'Hidden Co' };
  const encoded = buildNavigationUrl(special, 'google_maps', 'web');
  assert.equal(encoded.includes(encodeURIComponent(sanitizeNavAddress(special.address))), true);
  assert.equal(encoded.includes('Hidden Co'), false);
  assert.equal(encoded.includes('9988'), false);
  assert.equal(encoded.includes('A&B'), false);

  const wazeAddr = buildNavigationUrl({ address: '410 Pine Ave' }, 'waze', 'web');
  assert.equal(wazeAddr, 'https://waze.com/ul?q=' + encodeURIComponent('410 Pine Ave') + '&navigate=yes');
  const copilotAddr = buildNavigationUrl({ address: '410 Pine Ave' }, 'copilot', 'web');
  assert.equal(copilotAddr, 'copilot://options?type=STOPS&stop=Start|||||||&stop=End|' + encodeURIComponent('410 Pine Ave') + '||||||');
  const hammerAddr = buildNavigationUrl({ address: '410 Pine Ave' }, 'hammer', 'web');
  assert.equal(hammerAddr, 'https://hammerapp.com/app/route/current-location/' + encodeURIComponent('410 Pine Ave'));

  assert.equal(buildNavigationUrl({ address: '   ' }, 'google_maps', 'web'), null);
  assert.equal(buildNavigationUrl({ customerName: 'Only Name', notes: 'Gate 1' }, 'waze', 'web'), null);
  assert.equal(buildNavigationUrl({ customerName: 'Only Name', address: '', lat: null, lng: null }, 'google_maps', 'web'), null);
  assert.equal(canNavigateStop({ lat: 1, lng: 2 }), true);
  assert.equal(canNavigateStop({ lat: null, lng: null, address: '' }), false);
  assert.equal(canNavigateStop({ lat: 'nope', lng: 2, address: '' }), false);
  assert.equal(buildNavigationUrl({ lat: Infinity, lng: 2 }, 'default', 'web'), null);

  const iosDefault = buildNavigationUrl({ address: '120 Oak St' }, 'default', 'ios');
  assert.match(iosDefault, /^https:\/\/maps\.apple\.com\/\?daddr=/);
  const androidDefault = buildNavigationUrl({ lat: 43.6, lng: -116.2, address: '120 Oak St' }, 'default', 'android');
  assert.match(androidDefault, /^geo:43\.6,-116\.2\?q=/);
  const webDefault = buildNavigationUrl({ address: '120 Oak St' }, 'unknown-app', 'web');
  assert.match(webDefault, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/);

  const fallback = buildNavigationUrl(stop, '__proto__', 'web');
  assert.equal(fallback, buildNavigationUrl(stop, 'default', 'web'));

  const dirty = normalizeState({
    settings: { preferredNavApp: 'constructor', itemTypes: [], billingPlan: { tierId: 'tier1_text', cadence: 'monthly' } }
  });
  assert.equal(dirty.settings.preferredNavApp, 'default');

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'nav-driver',
    passphrase: 'nav-driver-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false }
  });
  assert.equal(Store.get().settings.preferredNavApp, 'default');
  Store.update((st) => { st.settings.preferredNavApp = normalizeNavApp('waze'); });
  await Store.flush();
  const raw = [];
  for (let i = 0; i < localStorage.length; i++) raw.push(localStorage.getItem(localStorage.key(i)) || '');
  const joined = raw.join('\n');
  assert.equal(joined.includes('preferredNavApp'), false);
  assert.equal(joined.includes('"waze"'), false);
  Store.lockSession();
  await Store.login('nav-driver', 'nav-driver-pass');
  assert.equal(Store.get().settings.preferredNavApp, 'waze');

  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(app, /preferred-nav-app/);
  assert.match(app, /rel="noopener noreferrer"/);
  const navSrc = fs.readFileSync(new URL('../src/navigation.js', import.meta.url), 'utf8');
  assert.match(navSrc, /noopener noreferrer/);
  assert.equal(/customerName|stopNumber|logNote/.test(navSrc), false);
  assert.match(sw, /route-assistant-app-v2\.12\.9/);
  assert.match(sw, /src\/routeFile\.js/);
  assert.match(sw, /src\/locationPin\.js/);
  assert.match(sw, /src\/manifestScan\.js/);
  assert.match(sw, /src\/stopNotes\.js/);
  assert.match(sw, /src\/accountMerge\.js/);
  assert.equal(/localStorage\.clear|indexedDB\.deleteDatabase/.test(sw), false);
  assert.match(sw, /src\/config\.js/);
  assert.match(sw, /src\/navigation\.js/);
});

await check('apostrophe addresses encode as %27 and keep Navigate URLs safe', () => {
  const address = "123 O'Brien Rd, Coeur d'Alene, ID";
  assert.equal(encodeURIComponent(address).includes("'"), true);
  assert.equal(encodeNavComponent(address).includes("'"), false);
  assert.equal(encodeNavComponent(address).includes('%27'), true);
  assert.equal(isSafeNavigationUrl("https://www.google.com/maps/dir/?api=1&destination=123 O'Brien"), false);

  const stop = {
    address,
    customerName: "O'Brien Clinic",
    notes: "Gate code 12'34",
    stopNumber: "T9"
  };
  for (const id of NAV_APP_IDS) {
    const url = buildNavigationUrl(stop, id, 'web');
    assert.equal(typeof url, 'string', id + ' should build a URL for an apostrophe address');
    assert.equal(isSafeNavigationUrl(url), true, id + ' ' + url);
    assert.equal(url.includes('%27'), true, id + ' missing %27 in ' + url);
    assert.equal(url.includes("'"), false, id + ' leaked a raw apostrophe in ' + url);
    assert.equal(url.includes("O'Brien Clinic"), false, id);
    assert.equal(url.includes('12\'34'), false, id);
  }

  const androidDefault = buildNavigationUrl(stop, 'default', 'android');
  assert.match(androidDefault, /^geo:0,0\?q=/);
  assert.equal(androidDefault.includes('%27'), true);
  assert.equal(androidDefault.includes("'"), false);
  const iosDefault = buildNavigationUrl(stop, 'default', 'ios');
  assert.match(iosDefault, /^https:\/\/maps\.apple\.com\/\?daddr=/);
  assert.equal(iosDefault.includes('%27'), true);
});

await check('auto-navigate defaults on, persists per profile, and ignores unsafe next stops', async () => {
  assert.equal(normalizeAutoNavigateNextStop(undefined), true);
  assert.equal(normalizeAutoNavigateNextStop(true), true);
  assert.equal(normalizeAutoNavigateNextStop(false), false);

  const missing = normalizeState({
    settings: { preferredNavApp: 'waze', itemTypes: [], billingPlan: { tierId: 'tier1_text', cadence: 'monthly' } }
  });
  assert.equal(missing.settings.autoNavigateNextStop, true);

  const disabled = normalizeState({
    settings: { autoNavigateNextStop: false, itemTypes: [], billingPlan: { tierId: 'tier1_text', cadence: 'monthly' } }
  });
  assert.equal(disabled.settings.autoNavigateNextStop, false);

  const stops = [
    { id: 'a', status: 'done', address: '120 Oak St', customerName: 'Oak St Bakery' },
    { id: 'b', status: 'pending', address: '410 Pine Ave', customerName: 'Pine Dental Clinic', notes: 'Front desk' },
    { id: 'c', status: 'pending', address: '75 Maple St' }
  ];
  assert.equal(firstPendingStop(stops).id, 'b');
  assert.equal(autoNavigateTarget(stops).id, 'b');
  assert.equal(autoNavigateTarget([{ id: 'z', status: 'done', address: '1 Main' }]), null);
  assert.equal(autoNavigateTarget([
    { id: 'n1', status: 'pending', address: '', lat: null, lng: null, customerName: 'No Address' },
    { id: 'n2', status: 'pending', address: '75 Maple St' }
  ]), null);

  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'pending', nextStatus: 'done', enabled: true, signedIn: true, locked: false
  }), true);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'attempted', nextStatus: 'done', enabled: true, signedIn: true, locked: false
  }), true);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'done', nextStatus: 'done', enabled: true, signedIn: true, locked: false
  }), false);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'pending', nextStatus: 'attempted', enabled: true, signedIn: true, locked: false
  }), false);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'pending', nextStatus: 'skipped', enabled: true, signedIn: true, locked: false
  }), false);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'pending', nextStatus: 'done', enabled: false, signedIn: true, locked: false
  }), false);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'pending', nextStatus: 'done', enabled: true, signedIn: false, locked: false
  }), false);
  assert.equal(shouldTriggerAutoNavigate({
    previousStatus: 'pending', nextStatus: 'done', enabled: true, signedIn: true, locked: true
  }), false);

  const next = autoNavigateTarget(stops);
  const url = buildNavigationUrl(next, 'google_maps', 'web');
  assert.equal(isSafeNavigationUrl(url), true);
  assert.equal(url.includes('410 Pine Ave') || url.includes(encodeURIComponent('410 Pine Ave')), true);
  assert.equal(url.includes('Pine Dental Clinic'), false);
  assert.equal(url.includes('Front desk'), false);
  assert.equal(autoNavigateBannerLabel(next), 'Navigate to 410 Pine Ave');
  assert.equal(autoNavigateBannerLabel({ lat: 43.6, lng: -116.2 }), 'Navigate to Next Stop');
  assert.equal(autoNavigateBannerLabel(next, { privacyBlurred: true }), 'Navigate to Next Stop');
  assert.equal(autoNavigateBannerLabel(next).includes('Pine Dental'), false);

  const apostropheNext = { status: 'pending', address: "123 O'Brien Rd, Coeur d'Alene, ID", customerName: "O'Brien Clinic" };
  const apostropheUrl = buildNavigationUrl(apostropheNext, 'google_maps', 'web');
  assert.equal(isSafeNavigationUrl(apostropheUrl), true);
  assert.equal(apostropheUrl.includes('%27'), true);
  assert.equal(apostropheUrl.includes("'"), false);
  assert.equal(autoNavigateBannerLabel(apostropheNext).includes("O'Brien Clinic"), false);

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'auto-nav-driver',
    passphrase: 'auto-nav-driver-pass',
    profile: { clientName: 'Sample Client', useProductSpecifics: false }
  });
  assert.equal(Store.get().settings.autoNavigateNextStop, true);
  Store.update((st) => { st.settings.autoNavigateNextStop = false; });
  await Store.flush();
  const raw = [];
  for (let i = 0; i < localStorage.length; i++) raw.push(localStorage.getItem(localStorage.key(i)) || '');
  const joined = raw.join('\n');
  assert.equal(joined.includes('autoNavigateNextStop'), false);
  Store.lockSession();
  await Store.login('auto-nav-driver', 'auto-nav-driver-pass');
  assert.equal(Store.get().settings.autoNavigateNextStop, false);

  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /auto-navigate-next-stop/);
  assert.match(app, /Auto-navigate to next stop/);
  assert.match(app, /Opens your nav app right after a stop is completed/);
  assert.match(app, /maybeAutoNavigateAfterCompletion/);
  assert.match(app, /buildNavigationUrl\(next, preferredNavApp\(\), detectNavPlatform\(\)\)/);
  assert.match(app, /isSafeNavigationUrl\(url\)/);
  assert.match(app, /rel = 'noopener noreferrer'/);
  assert.match(app, /if \(attrs\.target\) link\.target = attrs\.target/);
  assert.equal(app.includes("link.target = '_blank'"), false);
  const gestureLaunches = app.match(/maybeAutoNavigateAfterCompletion\([\s\S]*?userGesture:\s*true/g) || [];
  assert.equal(gestureLaunches.length, 1);
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="auto-nav-banner"/);
});

await check('auto-nav banner target and custom-scheme launch kind', async () => {
  const https = buildNavigationUrl({ address: '410 Pine Ave' }, 'google_maps', 'web');
  const geo = buildNavigationUrl({ lat: 43.6, lng: -116.2, address: '120 Oak St' }, 'default', 'android');
  const copilot = buildNavigationUrl({ lat: 43.615, lng: -116.202 }, 'copilot', 'android');
  const trucker = buildNavigationUrl({ lat: 43.6, lng: -116.2 }, 'trucker_path', 'android');
  const waze = buildNavigationUrl({ address: '410 Pine Ave' }, 'waze', 'android');
  assert.match(https, /^https:\/\//);
  assert.match(geo, /^geo:/);
  assert.match(copilot, /^copilot:\/\//);
  assert.match(trucker, /^truckerpath:\/\//);
  assert.match(waze, /^https:\/\//);

  assert.equal(navigationAnchorAttrs(https).target, '_blank');
  assert.equal(navigationAnchorAttrs(geo).target, '');
  assert.equal(navigationAnchorAttrs(copilot).target, '');
  assert.equal(navigationAnchorAttrs(trucker).target, '');
  assert.equal(navigationAnchorAttrs(waze).target, '_blank');

  assert.equal(navigationLaunchKind(https, { userGesture: true }), 'popup');
  assert.equal(navigationLaunchKind(https, { userGesture: false }), 'popup');
  assert.equal(navigationLaunchKind(waze, { userGesture: false }), 'popup');
  for (const url of [geo, copilot, trucker]) {
    assert.equal(navigationLaunchKind(url, { userGesture: true }), 'same-window', url);
    assert.equal(navigationLaunchKind(url, { userGesture: false }), 'defer', url);
  }
  assert.equal(navigationLaunchKind('javascript:alert(1)'), 'blocked');
  assert.equal(navigationLaunchKind(''), 'blocked');

  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /kind === 'blocked' \|\| kind === 'defer'\) return false/);
  assert.match(app, /handoffCustomSchemeNavigation/);
  assert.match(app, /window\.open\(url, '_blank'\)/);
  assert.match(app, /userGesture: true/);
  assert.match(app, /maybeAutoNavigateAfterCompletion\(\s*toolResult\.previousStatus/);
  assert.match(app, /maybeAutoNavigateAfterCompletion\(previousStatus, 'done'\);/);
});

await check('field-test account bypass flag defaults on and can be overridden for tests', () => {
  assert.equal(TEST_RUN_ACCOUNT_BYPASS, true);
  assert.equal(isAccountBypassEnabled(), true);
  globalThis.__RA_ACCOUNT_BYPASS__ = false;
  assert.equal(isAccountBypassEnabled(), false);
  globalThis.__RA_ACCOUNT_BYPASS__ = true;
  assert.equal(isAccountBypassEnabled(), true);
  delete globalThis.__RA_ACCOUNT_BYPASS__;
  assert.equal(isAccountBypassEnabled(), true);
});

await check('local Field Test session persists route data without creating an account', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  assert.equal(Store.needsLogin(), true);
  const started = await Store.startLocalTestSession();
  assert.equal(started.profileId, LOCAL_TEST_PROFILE_ID);
  assert.equal(Store.isLocalTestSession(), true);
  assert.equal(Store.needsLogin(), false);
  assert.equal(Store.isSignedIn(), true);
  assert.equal(Store.isLocked(), false);
  assert.equal(Store.isAdmin(), false);
  assert.equal(Store.hasAccounts(), false);
  assert.equal(Store.get().profile.clientName, LOCAL_TEST_CLIENT_NAME);
  assert.equal(Store.get().profile.isTestProfile, true);
  assert.equal(Store.get().profile.useProductSpecifics, true);
  assert.equal(Store.get().settings.billingPlan.tierId, 'tier2_ptt');
  assert.equal(Store.get().settings.autoNavigateNextStop, true);
  assert.equal(isLiveVoiceTier(Store.get().settings.billingPlan.tierId), false);

  const date = todayKey();
  Store.update((st) => {
    st.days[date] = {
      date,
      stops: [{
        id: 'st_field', stopNumber: 'T1', code: 'T1', customerName: 'Oak St Bakery', name: 'Oak St Bakery',
        address: '120 Oak St', notes: 'Use side door', tags: ['5-Gallon Purified Water'], status: 'pending',
        counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
    st.settings.preferredNavApp = 'waze';
    st.settings.autoNavigateNextStop = false;
    st.profile.quietModeHintSeen = true;
  });
  Store.logStopResult(date, 'st_field', {
    status: 'done',
    counts: { it_5g_purified: 2 },
    logNote: 'Left at dock'
  });
  await Store.flush();

  const raw = [];
  for (let i = 0; i < localStorage.length; i++) raw.push(localStorage.getItem(localStorage.key(i)) || '');
  const joined = raw.join('\n');
  assert.equal(joined.includes('Oak St Bakery'), false);
  assert.equal(joined.includes('Use side door'), false);
  assert.equal(joined.includes('Left at dock'), false);
  assert.ok(localStorage.getItem(LOCAL_TEST_SESSION_KEY));
  assert.equal(localStorage.getItem(REGISTRY_KEY), null);

  assert.equal(Store.lockSession(), false);
  assert.equal(Store.lock(), false);
  Store.logout();
  assert.equal(Store.isLocalTestSession(), true);
  assert.equal(Store.needsLogin(), false);
  assert.equal(Store.get().settings.preferredNavApp, 'waze');
  assert.equal(Store.get().settings.autoNavigateNextStop, false);

  await Store.initEncrypted();
  assert.equal(Store.needsLogin(), true);
  await Store.startLocalTestSession();
  assert.equal(Store.get().profile.clientName, LOCAL_TEST_CLIENT_NAME);
  assert.equal(Store.get().settings.preferredNavApp, 'waze');
  assert.equal(Store.get().settings.autoNavigateNextStop, false);
  assert.equal(Store.get().profile.quietModeHintSeen, true);
  const restored = Store.getDay(date);
  assert.equal(restored.stops[0].customerName, 'Oak St Bakery');
  assert.equal(restored.stops[0].notes, 'Use side door');
  assert.equal(restored.stops[0].logNote, 'Left at dock');
  assert.equal(Store.hasAccounts(), false);
});

await check('bypass-disabled account flow still creates, isolates, and signs in', async () => {
  globalThis.__RA_ACCOUNT_BYPASS__ = false;
  assert.equal(isAccountBypassEnabled(), false);
  await Store.wipeAllData();
  await Store.initEncrypted();
  assert.equal(Store.needsLogin(), true);
  assert.equal(Store.isLocalTestSession(), false);
  await Store.createAccount({
    username: 'field-driver',
    passphrase: 'field-driver-pass',
    profile: { clientName: 'Field Test', useProductSpecifics: false }
  });
  assert.equal(Store.needsLogin(), false);
  assert.equal(Store.isLocalTestSession(), false);
  assert.equal(Store.isAdmin(), true);
  assert.equal(Store.hasAccounts(), true);
  Store.lockSession();
  assert.equal(Store.isLocked(), true);
  await Store.login('field-driver', 'field-driver-pass');
  assert.equal(Store.isSignedIn(), true);
  Store.logout();
  assert.equal(Store.needsLogin(), true);
  delete globalThis.__RA_ACCOUNT_BYPASS__;
});

const WATER_PLANT_DEPOT = {
  label: 'Water plant',
  address: 'Simplot Road Plant',
  lat: 43.012345,
  lng: -112.434567
};

await check('saved depot survives Field Test reload and a simulated PWA rebuild', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  Store.update((st) => {
    st.settings.depotStart = { ...WATER_PLANT_DEPOT };
    st.settings.depotEnd = { ...WATER_PLANT_DEPOT, sameAsStart: true };
    st.settings.preferredNavApp = 'google_maps';
    st.profile.quietModeHintSeen = true;
  });
  await Store.flush();
  assert.equal(Store.get().settings.depotStart.label, 'Water plant');

  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().settings.depotStart.label, 'Water plant');
  assert.equal(Store.get().settings.depotStart.address, 'Simplot Road Plant');
  assert.equal(Store.get().settings.depotStart.lat, 43.012345);
  assert.equal(Store.get().settings.depotStart.lng, -112.434567);
  assert.equal(Store.get().settings.preferredNavApp, 'google_maps');
  assert.equal(Store.get().profile.quietModeHintSeen, true);
});

await check('legacy string depot and schemaVersion 2 migrate without wiping the water plant', () => {
  const migrated = normalizeState({
    schemaVersion: 2,
    settings: {
      depotStart: 'Water plant, Simplot Road',
      depotEnd: { address: 'Water plant, Simplot Road', sameAsStart: true }
    },
    days: {},
    history: []
  });
  assert.equal(migrated.settings.depotStart.address, 'Water plant, Simplot Road');
  assert.equal(migrated.settings.depotEnd.address, 'Water plant, Simplot Road');
  assert.equal(migrated.schemaVersion, 3);
});

await check('failed Field Test unwrap never overwrites saved depot ciphertext', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  Store.update((st) => {
    st.settings.depotStart = { ...WATER_PLANT_DEPOT };
  });
  await Store.flush();
  const wrapBefore = localStorage.getItem(LOCAL_TEST_WRAP_KEY);
  const stateKey = clientStateKey(LOCAL_TEST_PROFILE_ID);
  const cipherBefore = localStorage.getItem(stateKey);
  assert.ok(wrapBefore);
  assert.ok(cipherBefore);

  localStorage.setItem(LOCAL_TEST_WRAP_KEY, Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
  await Store.initEncrypted();
  let failed = false;
  try {
    await Store.startLocalTestSession();
  } catch (_) {
    failed = true;
  }
  assert.equal(failed, true);
  assert.equal(localStorage.getItem(stateKey), cipherBefore);

  localStorage.setItem(LOCAL_TEST_WRAP_KEY, wrapBefore);
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().settings.depotStart.label, 'Water plant');
  assert.equal(Store.get().settings.depotStart.address, 'Simplot Road Plant');
});

await check('account depot is recovered into Field Test after a bypass upgrade', async () => {
  globalThis.__RA_ACCOUNT_BYPASS__ = false;
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'depot-driver',
    passphrase: 'depot-driver-pass',
    profile: { clientName: 'Culligan', useProductSpecifics: true, products: DEFAULT_ITEM_TYPES }
  });
  Store.update((st) => {
    st.settings.depotStart = { ...WATER_PLANT_DEPOT };
    st.settings.depotEnd = { ...WATER_PLANT_DEPOT, sameAsStart: true };
  });
  await Store.flush();
  Store.logout();

  globalThis.__RA_ACCOUNT_BYPASS__ = true;
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().settings.depotStart.label, 'Water plant');
  assert.equal(Store.get().settings.depotStart.address, 'Simplot Road Plant');
  delete globalThis.__RA_ACCOUNT_BYPASS__;
});

await check('device prefs sidecar restores a depot if the active partition is empty', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  Store.update((st) => {
    st.settings.depotStart = { ...WATER_PLANT_DEPOT };
  });
  await Store.flush();
  assert.ok(localStorage.getItem(DEVICE_PREFS_KEY));
  const sidecar = localStorage.getItem(DEVICE_PREFS_KEY);
  localStorage.removeItem(clientStateKey(LOCAL_TEST_PROFILE_ID));
  localStorage.setItem(DEVICE_PREFS_KEY, sidecar);
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().settings.depotStart.label, 'Water plant');
  assert.equal(Store.get().settings.depotStart.address, 'Simplot Road Plant');
});

await check('parseLocationPinInput reads lat/lng pairs and Maps URLs', () => {
  assert.deepEqual(parseLocationPinInput('43.123456, -112.654321'), { lat: 43.123456, lng: -112.654321 });
  assert.deepEqual(parseLocationPinInput('https://www.google.com/maps/@43.111,-112.222,17z'), { lat: 43.111, lng: -112.222 });
  assert.deepEqual(parseLocationPinInput('https://maps.apple.com/?ll=43.333,-112.444'), { lat: 43.333, lng: -112.444 });
  assert.deepEqual(parseLocationPinInput('https://www.google.com/maps/dir/?api=1&destination=43.55,-112.66'), { lat: 43.55, lng: -112.66 });
  assert.equal(parseLocationPinInput('Simplot Road'), null);
});

await check('stop pins save, update, clear, survive reload, and apply to a future route stop', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  const today = todayKey();
  Store.update((st) => {
    st.days[today] = {
      date: today,
      stops: [{
        id: 'st_hall', stopNumber: 'FH-100', code: 'FH-100',
        customerName: 'Fort Hall Gaming Commission', name: 'Fort Hall Gaming Commission',
        address: 'Simplot Road', notes: '', tags: [], status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
  });
  Store.setStopLocationPin('st_hall', 43.0271, -112.4382);
  await Store.flush();
  assert.equal(Store.getDay(today).stops[0].pinSet, true);
  assert.equal(Store.getDay(today).stops[0].lat, 43.0271);
  assert.equal(lookupLocationPin(Store.get().settings.locationPins, Store.getDay(today).stops[0]).lng, -112.4382);

  Store.setStopLocationPin('st_hall', 43.0275, -112.4388);
  assert.equal(Store.getDay(today).stops[0].lat, 43.0275);

  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.getDay(today).stops[0].lat, 43.0275);
  assert.equal(Store.getDay(today).stops[0].lng, -112.4388);
  assert.equal(Store.getDay(today).stops[0].pinSet, true);

  const future = '2099-01-02';
  Store.update((st) => {
    st.days[future] = {
      date: future,
      stops: [{
        id: 'st_hall_future', stopNumber: 'FH-100', code: 'FH-100',
        customerName: 'Fort Hall Gaming Commission', name: 'Fort Hall Gaming Commission',
        address: 'Simplot Road', notes: '', tags: [], status: 'pending', counts: {}, bottleReturns: 0, logNote: ''
      }],
      phase: 'before',
      phaseTimes: {}
    };
  });
  Store.applySavedPinsToDay(future);
  assert.equal(Store.getDay(future).stops[0].lat, 43.0275);
  assert.equal(Store.getDay(future).stops[0].pinSet, true);

  const navStop = Store.getDay(future).stops[0];
  const google = buildNavigationUrl(navStop, 'google_maps', 'web');
  const apple = buildNavigationUrl(navStop, 'apple_maps', 'ios');
  const waze = buildNavigationUrl(navStop, 'waze', 'android');
  assert.equal(google.includes('destination=43.0275,-112.4388'), true);
  assert.equal(google.includes('Simplot'), false);
  assert.equal(apple.includes('daddr=43.0275,-112.4388'), true);
  assert.equal(waze, 'https://waze.com/ul?ll=43.0275,-112.4388&navigate=yes');

  Store.clearStopLocationPin('st_hall');
  Store.clearStopLocationPin('st_hall_future');
  assert.equal(Store.getDay(today).stops[0].pinSet, false);
  assert.equal(lookupLocationPin(Store.get().settings.locationPins, { stopNumber: 'FH-100' }), null);
});

await check('custom depot pin persists across reload and is kept with depot settings', async () => {
  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  Store.update((st) => {
    st.settings.depotStart = { label: 'Water plant', address: 'Simplot Road', lat: null, lng: null };
    st.settings.depotEnd = { label: 'Water plant', address: 'Simplot Road', lat: null, lng: null, sameAsStart: true };
  });
  Store.setDepotLocationPin('start', 43.001122, -112.334455);
  await Store.flush();
  assert.equal(Store.get().settings.depotStart.pinSet, true);
  assert.equal(Store.get().settings.depotStart.lat, 43.001122);
  assert.equal(formatPinLabel(Store.get().settings.depotStart.locationPin), '43.001122, -112.334455');

  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().settings.depotStart.label, 'Water plant');
  assert.equal(Store.get().settings.depotStart.address, 'Simplot Road');
  assert.equal(Store.get().settings.depotStart.pinSet, true);
  assert.equal(Store.get().settings.depotStart.lat, 43.001122);
  assert.equal(Store.get().settings.depotStart.lng, -112.334455);
  assert.equal(Store.get().settings.depotEnd.lat, 43.001122);

  Store.setDepotLocationPin('start', 43.0099, -112.3388);
  assert.equal(Store.get().settings.depotStart.lat, 43.0099);
  Store.clearDepotLocationPin('start');
  assert.equal(Store.get().settings.depotStart.pinSet, false);
  assert.equal(Store.get().settings.depotStart.lat, null);
  assert.equal(Store.get().settings.depotStart.address, 'Simplot Road');
});

await check('service worker updates never clear persisted client storage', async () => {
  const fs = await import('node:fs');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const optimize = fs.readFileSync(new URL('../src/optimize.js', import.meta.url), 'utf8');
  assert.equal(/localStorage|indexedDB|sessionStorage/.test(sw), false);
  assert.match(app, /Use Current Location/);
  assert.match(app, /pin-current-location/);
  assert.match(app, /setDepotLocationPin/);
  assert.equal(optimize.includes('locationPin'), false);
  assert.equal(optimize.includes('Use Current Location'), false);
});

const PAST_DUE_CSV = [
  'Stop,Customer,Address,Notes',
  'T1,Oak St Bakery,120 Oak St [Springfield IL 62701],"Access: Use side door. Acct 99001001. Phone 208-555-0101. Per 1. Bal $42.00. 5G-PUR. Freq W. ETA 8:30. History: last 2x 5G"',
  'T2,Pine Dental Clinic,410 Pine Ave [Springfield IL 62702],"Access: Front desk signs. Acct 99001002. Phone 208-555-0102. Per 2. Bal $148.60. 5G-PUR. Freq 2W. ETA 9:15. History: last 1x 5G"',
  'T3,Maple Street Library,75 Maple St [Springfield IL 62703],"Access: Loading dock. Acct 99001003. Phone 208-555-0103. Period 3. Bal $210.00. SALT-50. Freq M. ETA 10:00. History: last 3x salt"',
  'T4,Cedar Park Cafe,902 Cedar Rd [Springfield IL 62704],"Leave at back door"'
].join('\n');

await check('past-due review defaults off for generic profiles and on for Culligan / Field Test', async () => {
  assert.deepEqual(defaultPastDueReviewSettings({ clientName: 'FedEx', isTestProfile: false }), { enabled: false, threshold: 2 });
  assert.deepEqual(defaultPastDueReviewSettings({ clientName: 'Culligan (Test Profile)', isTestProfile: true, clientPreset: 'culligan' }), { enabled: true, threshold: 2 });
  assert.deepEqual(defaultPastDueReviewSettings({ clientName: 'Field Test', isTestProfile: true, clientPreset: 'culligan' }), { enabled: true, threshold: 2 });
  assert.deepEqual(defaultPastDueReviewSettings({ clientName: 'Other Test', isTestProfile: true }), { enabled: false, threshold: 2 });
  assert.equal(normalizePastDueReviewSettings({ enabled: true, threshold: 4 }, { isTestProfile: false }).threshold, 4);

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'generic-pastdue',
    passphrase: 'generic-pastdue-pass',
    profile: { clientName: 'FedEx', useProductSpecifics: false, isTestProfile: false }
  });
  assert.equal(Store.get().settings.pastDueReview.enabled, false);
  assert.equal(Store.get().settings.pastDueReview.threshold, 2);
  const genericStops = parseStopList(PAST_DUE_CSV).stops;
  assert.equal(flaggedPastDueStops(genericStops, Store.get().settings.pastDueReview, Store.get().profile).length, 0);

  await signInCulligan('culligan-pastdue');
  assert.equal(Store.get().settings.pastDueReview.enabled, true);
  assert.equal(Store.get().settings.pastDueReview.threshold, 2);
  const culliganStops = parseStopList(PAST_DUE_CSV).stops;
  const flagged = flaggedPastDueStops(culliganStops, Store.get().settings.pastDueReview, Store.get().profile);
  assert.deepEqual(flagged.map((s) => s.customerName), ['Pine Dental Clinic', 'Maple Street Library']);
  assert.equal(flagged[0].accountNumber, '99001002');
  assert.equal(parseStopNoteDetails(flagged[0]).accountNumber, '99001002');
  assert.equal(parsePeriodValue('Per 2'), 2);
  assert.equal(parsePeriodValue('Period 3'), 3);
  assert.equal(parsePeriodValue(culliganStops[2].notes), 3);

  Store.update((st) => { st.settings.pastDueReview = { enabled: true, threshold: 3 }; });
  await Store.flush();
  assert.equal(flaggedPastDueStops(culliganStops, Store.get().settings.pastDueReview, Store.get().profile).map((s) => s.customerName).join(','), 'Maple Street Library');
  Store.logout();
  await Store.login('culligan-pastdue', 'culligan-pass');
  assert.equal(Store.get().settings.pastDueReview.enabled, true);
  assert.equal(Store.get().settings.pastDueReview.threshold, 3);

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().profile.clientName, LOCAL_TEST_CLIENT_NAME);
  assert.equal(Store.get().settings.pastDueReview.enabled, true);
  assert.equal(Store.get().settings.pastDueReview.threshold, 2);
  Store.update((st) => { st.settings.pastDueReview = { enabled: true, threshold: 4 }; });
  await Store.flush();
  await Store.initEncrypted();
  await Store.startLocalTestSession();
  assert.equal(Store.get().settings.pastDueReview.threshold, 4);
});

await check('structured stop notes parse in scan order and keep raw text', () => {
  const raw = 'History: last 2x 5G. 5G-PUR. Freq W. ETA 8:30. Bal $148.60. Per 2. Phone 208-555-0102. Acct 99001002. Access: Front desk signs.';
  const details = parseStopNoteDetails({ notes: raw, tags: ['5-Gallon Purified Water'] });
  assert.equal(details.rawNotes, raw);
  assert.equal(details.accessComment, 'Front desk signs.');
  assert.equal(details.accountNumber, '99001002');
  assert.equal(details.phone.includes('208-555-0102'), true);
  assert.equal(details.period, 2);
  assert.equal(details.periodLabel, 'Per 2');
  assert.match(details.balanceLabel, /148\.60/);
  assert.equal(details.productCodes.includes('5G-PUR'), true);
  assert.equal(details.freq, 'W');
  assert.match(details.eta, /8:30/);
  assert.match(details.history, /last 2x 5G/);

  const html = structuredStopNotesHtml({ notes: raw }, {
    esc: (v) => String(v),
    pastDueEnabled: true,
    threshold: 2
  });
  const accessAt = html.indexOf('stop-note-access');
  const accountAt = html.indexOf('stop-note-account');
  const billingAt = html.indexOf('stop-note-billing');
  const productsAt = html.indexOf('stop-note-products');
  const historyAt = html.indexOf('stop-note-history');
  assert.equal(accessAt < accountAt && accountAt < billingAt && billingAt < productsAt && productsAt < historyAt, true);
  assert.match(html, /tel:2085550102/);
  assert.match(html, /past-due/);
  assert.match(html, /data-raw-notes="/);
  assert.equal(html.includes(raw), true);

  const plain = parseStopNoteDetails({ notes: 'Use side door before 9 AM', tags: ['5-Gallon Purified Water'] });
  assert.equal(plain.structured, false);
  assert.equal(plain.rawNotes, 'Use side door before 9 AM');
  const plainHtml = structuredStopNotesHtml({ notes: 'Use side door before 9 AM' }, { esc: (v) => String(v) });
  assert.equal(plainHtml.includes('Use side door before 9 AM'), true);
  assert.equal(plainHtml.includes('stop-note-access'), false);

  const composed = composeImportedNotes('Use side door', { accountNumber: '99001002', billingPeriod: 2, balance: '148.60' });
  assert.match(composed, /Use side door/);
  assert.match(composed, /Acct 99001002/);
  assert.match(composed, /Per 2/);
  const imported = parseStopList('Stop,Customer,Address,Account,Period,Balance,Notes\nT2,Pine Dental Clinic,410 Pine Ave,99001002,2,$148.60,Front desk signs');
  assert.equal(imported.stops[0].notes.includes('Front desk signs'), true);
  assert.equal(imported.stops[0].notes.includes('99001002'), true);
  assert.equal(imported.stops[0].accountNumber, '99001002');
  assert.equal(imported.stops[0].billingPeriod, 2);

  const day = {
    date: '2026-12-28',
    stops: [{ stopNumber: 'T2', customerName: 'Pine Dental Clinic', address: '410 Pine Ave', notes: raw, status: 'pending', counts: {} }],
    phaseTimes: {}
  };
  const csv = buildDailyCsv(day, { profile: { useProductSpecifics: false, clientName: 'Culligan (Test Profile)', isTestProfile: true, clientPreset: 'culligan' }, settings: { itemTypes: [] } });
  assert.equal(csv.includes('99001002'), true);
  assert.equal(csv.includes('Per 2'), true);
  const genericCsv = buildDailyCsv(day, { profile: { useProductSpecifics: false, clientName: 'Culligan', isTestProfile: false }, settings: { itemTypes: [] } });
  assert.equal(genericCsv.includes('Per 2'), true);
  assert.equal(csv.includes('"Account #"'), true);
  assert.equal(csv.includes(raw.replace(/"/g, '""')) || csv.includes('"99001002"'), true);
});

await check('past-due review UI copy and import hooks stay out of routing optimization', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const optimize = fs.readFileSync(new URL('../src/optimize.js', import.meta.url), 'utf8');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.equal(PAST_DUE_REVIEW_TITLE, 'Make sure you review these stops');
  assert.match(app, /Make sure you review these stops|PAST_DUE_REVIEW_TITLE/);
  assert.match(app, /maybeOpenPastDueReview\(added\)/);
  assert.match(app, /Done Reviewing/);
  assert.match(app, /past-due-keep/);
  assert.match(app, /past-due-skip/);
  assert.equal(optimize.includes('pastDue'), false);
  assert.equal(optimize.includes('past-due'), false);
  assert.match(sw, /stopNotes\.js/);
});

await check('scanned account numbers stay in Account # and never fall back into Stop Number', async () => {
  const { normalizeScannedStop, dedupeManifestStops, flagScanReviewRows, looksLikeAccountNumber } = await import('../src/scanMapping.js');
  const coded = normalizeScannedStop({
    stopNumber: 'T14',
    accountNumber: '00128456',
    customerName: 'Acme Bottling',
    address: '123 Sample St'
  });
  assert.equal(coded.stopNumber, 'T14');
  assert.equal(coded.accountNumber, '00128456');

  const noCode = normalizeScannedStop({
    stopNumber: '00128456',
    customerName: 'Acme Bottling',
    address: '123 Sample St'
  });
  assert.equal(noCode.accountNumber, '00128456');
  assert.equal(noCode.stopNumber, '');
  assert.equal(looksLikeAccountNumber('00128456'), true);
  assert.equal(looksLikeAccountNumber('128456'), true);
  assert.equal(looksLikeAccountNumber('T14'), false);

  const sixDigit = normalizeScannedStop({ stopNumber: '128456', customerName: 'Sample Cafe', address: '9 Sample Ave' });
  assert.equal(sixDigit.accountNumber, '128456');
  assert.equal(sixDigit.stopNumber, '');

  const eightDigit = normalizeScannedStop({ stopNumber: '00129456', accountNumber: '', customerName: 'Sample Clinic', address: '10 Sample Ave' });
  assert.equal(eightDigit.accountNumber, '00129456');
  assert.equal(eightDigit.stopNumber, '');

  const merged = mergeManifestPageStops([
    { status: 'done', stops: [{ stopNumber: '', accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St' }] },
    { status: 'done', stops: [{ stopNumber: 'T2', accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St' }] }
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].accountNumber, '00128456');
  assert.equal(merged[0].stopNumber, 'T2');

  const flagged = flagScanReviewRows([
    { stopNumber: 'T8', accountNumber: '00129456', customerName: 'Acme Bottling', address: '123 Sample St', accountConfidence: 'low' },
    { stopNumber: 'T9', accountNumber: '00128456', customerName: 'Sample Cafe', address: '9 Sample Ave' },
    { stopNumber: 'T10', accountNumber: '00128457', customerName: 'Sample Library', address: '75 Sample St' }
  ], [{ customerName: 'Acme Bottling', address: '123 Sample St', accountNumber: '00128456' }]);
  assert.equal(flagged[0].flags.some((f) => f.type === 'mismatch'), true);
  assert.equal(flagged[0].flags.some((f) => f.type === 'low-confidence'), true);

  const day = {
    date: '2026-12-29',
    stops: [{ stopNumber: '', customerName: 'Acme Bottling', address: '123 Sample St', accountNumber: '00128456', status: 'pending', counts: {} }],
    phaseTimes: {}
  };
  const state = { profile: { clientName: 'Sample Client', useProductSpecifics: false }, settings: { itemTypes: [] } };
  const csv = buildDailyCsv(day, state);
  assert.equal(csv.includes('"00128456"'), true);
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(day, state));
  assert.equal(xml.includes('Account #'), true);
  assert.equal(xml.includes('00128456'), true);
  assert.match(xml, /t="inlineStr"[^>]*>[\s\S]*00128456/);
  assert.equal(accountNumberOf({ accountNumber: '00128456' }), '00128456');
});

await check('JPG PNG and WebP files are detected from MIME or extension and HEIC is rejected', async () => {
  const { isLikelyManifestImage, MANIFEST_ACCEPT } = await import('../src/manifestScan.js');
  const { PHOTO_CHOOSE, PHOTO_UNREADABLE, PHOTO_ACCEPT_HINT } = await import('../src/uiCopy.js');
  const fs = await import('node:fs');
  assert.equal(isLikelyManifestImage({ name: 'photo.JPG', type: '' }), true);
  assert.equal(isLikelyManifestImage({ name: 'photo.jpeg', type: 'image/jpeg' }), true);
  assert.equal(isLikelyManifestImage({ name: 'photo.PNG', type: 'application/octet-stream' }), true);
  assert.equal(isLikelyManifestImage({ name: 'photo.webp', type: 'image/webp' }), true);
  assert.equal(isLikelyManifestImage({ name: 'page.HEIC', type: '' }), false);
  assert.equal(isLikelyManifestImage({ name: 'page.heif', type: 'image/heif' }), false);
  assert.equal(MANIFEST_ACCEPT.includes('.jpg'), true);
  assert.equal(MANIFEST_ACCEPT.includes('.png'), true);
  assert.equal(MANIFEST_ACCEPT.includes('.webp'), true);
  assert.equal(/heic|heif/i.test(MANIFEST_ACCEPT), false);
  assert.equal(MANIFEST_ACCEPT.includes('image/*'), false);
  assert.equal(PHOTO_CHOOSE, 'Choose a JPG, PNG, or WebP photo.');
  assert.equal(PHOTO_UNREADABLE, 'Couldn\'t read this photo. Try retaking it, or upload a JPG or PNG.');
  assert.equal(PHOTO_ACCEPT_HINT, 'JPG, PNG, or WebP');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(/heic|heif/i.test(html), false);
  assert.equal(html.includes('wasm-unsafe-eval'), false);
  assert.equal(/manifest-upload-input[^>]*image\/\*/.test(html), false);
  assert.equal(/manifest-camera-fallback[^>]*image\/\*/.test(html), false);
  const aiClient = fs.readFileSync(new URL('../src/aiClient.js', import.meta.url), 'utf8');
  assert.match(aiClient, /PHOTO_CHOOSE/);
  assert.equal(aiClient.includes('Choose a JPG, PNG, or WebP photo.'), false);
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.equal(/heic|heifer/i.test(sw), false);
  const worker = fs.readFileSync(new URL('../workers/ai-proxy/src/index.js', import.meta.url), 'utf8');
  assert.match(worker, /data:image\\\/\(jpeg\|jpg\|png\|webp\)/);
  assert.equal(worker.includes('image/heic'), false);
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal(app.includes('Choose a JPEG, PNG, WebP, or HEIC photo.'), false);
  assert.match(app, /PHOTO_CHOOSE/);
});

await check('universal search matches name, account, address, stop number, and notes', async () => {
  const { stopMatchesQuery, filterStopsByQuery, exactAccountMatchStops, highlightEscaped, normalizeSearchText } = await import('../src/search.js');
  const stops = [
    { id: '1', customerName: 'Acme Bottling', accountNumber: '00128456', address: '123 Sample St', stopNumber: 'T14', notes: 'Side door', status: 'pending' },
    { id: '2', customerName: 'Sample Cafe', accountNumber: '00120002', address: '9 Sample Ave.', stopNumber: 'T2', notes: 'Ring bell', status: 'done' },
    { id: '3', customerName: 'Sample Library', accountNumber: '00120003', address: '75 Sample Street', stopNumber: '', notes: 'Ask for Pat', phone: '555-0100', status: 'attempted' }
  ];
  assert.equal(stopMatchesQuery(stops[0], 'acme'), true);
  assert.equal(stopMatchesQuery(stops[0], '128456'), true);
  assert.equal(stopMatchesQuery(stops[0], '00128456'), true);
  assert.equal(stopMatchesQuery(stops[0], '123 sample'), true);
  assert.equal(stopMatchesQuery(stops[1], '9 Sample Ave'), true);
  assert.equal(stopMatchesQuery(stops[0], 'T14'), true);
  assert.equal(stopMatchesQuery(stops[2], 'ask for pat'), true);
  assert.equal(stopMatchesQuery(stops[2], '555-0100'), true);
  assert.equal(filterStopsByQuery(stops, 'sample').length, 3);
  assert.equal(exactAccountMatchStops(stops, '128456').length, 1);
  assert.equal(normalizeSearchText('  9 Sample Ave. '), '9 sample ave');
  const html = highlightEscaped('Acme <Bottling>', 'acme', (v) => String(v).replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  assert.equal(html.includes('<mark>'), true);
  assert.equal(html.includes('&lt;Bottling&gt;'), true);
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /todaySearchQuery = ''/);
  assert.match(app, /clearSessionBuffers\(\)[\s\S]*todaySearchQuery = ''/);
  assert.equal(/location\.search|history\.pushState\([^)]*todaySearchQuery/.test(app), false);
});

await check('zero-piece confirm sheet is gone and complete saves the same way as main', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const copy = fs.readFileSync(new URL('../src/uiCopy.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../styles/app.css', import.meta.url), 'utf8');
  assert.equal(copy.includes('ZERO_PIECE_'), false);
  assert.equal(copy.includes('No pieces entered'), false);
  assert.equal(app.includes('zero-piece'), false);
  assert.equal(app.includes('needsZeroPiecePrompt'), false);
  assert.equal(css.includes('.sheet-actions.stack'), false);
  assert.match(copy, /Couldn\\'t read this photo/);
  assert.match(copy, /JPG, PNG, or WebP/);
  assert.equal(/account number/i.test(copy), false);
  assert.equal(/\bJPEG\b/.test(copy), false);
});

await check('same account merges only when name or address also matches, otherwise both rows stay flagged', async () => {
  const { dedupeManifestStops, flagScanReviewRows } = await import('../src/scanMapping.js');
  const sameSite = dedupeManifestStops([
    { accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', stopNumber: '' },
    { accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', stopNumber: 'T2' }
  ]);
  assert.equal(sameSite.length, 1);
  assert.equal(sameSite[0].stopNumber, 'T2');

  const twoSites = dedupeManifestStops([
    { accountNumber: '00128456', customerName: 'Acme Bottling North', address: '123 Sample St' },
    { accountNumber: '00128456', customerName: 'Acme Bottling South', address: '900 Sample Ave' }
  ]);
  assert.equal(twoSites.length, 2);
  const flagged = flagScanReviewRows(twoSites);
  assert.equal(flagged.every((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), true);
});

await check('saved account mismatch requires both name and address', async () => {
  const { findSavedAccountForCustomer, flagScanReviewRows } = await import('../src/scanMapping.js');
  const saved = [
    { customerName: 'Acme Bottling', address: '100 Shared Plaza', accountNumber: '00128456' },
    { customerName: 'Sample Cafe', address: '100 Shared Plaza', accountNumber: '00120002' },
    { customerName: 'Chain Market', address: '10 North Rd', accountNumber: '00120077' }
  ];
  assert.equal(findSavedAccountForCustomer({ customerName: 'Sample Cafe', address: '100 Shared Plaza' }, saved), '00120002');
  assert.equal(findSavedAccountForCustomer({ customerName: 'Other Shop', address: '100 Shared Plaza' }, saved), '');
  assert.equal(findSavedAccountForCustomer({ customerName: 'Chain Market', address: '88 South Rd' }, saved), '');
  const flagged = flagScanReviewRows([
    { customerName: 'Sample Cafe', address: '100 Shared Plaza', accountNumber: '00129999', stopNumber: 'T4' }
  ], saved);
  assert.equal(flagged[0].flags.some((flag) => flag.type === 'mismatch'), true);
  const sameAddress = flagScanReviewRows([
    { customerName: 'Other Shop', address: '100 Shared Plaza', accountNumber: '00120002', stopNumber: 'T5' }
  ], saved);
  assert.equal(sameAddress[0].flags.some((flag) => flag.type === 'mismatch'), false);
  const sameName = flagScanReviewRows([
    { customerName: 'Chain Market', address: '88 South Rd', accountNumber: '00120088', stopNumber: 'T6' }
  ], saved);
  assert.equal(sameName[0].flags.some((flag) => flag.type === 'mismatch'), false);
});

await check('account digit search runs only for mostly numeric queries', async () => {
  const { stopMatchesQuery, isAccountDigitQuery } = await import('../src/search.js');
  const stop = { customerName: 'Acme Bottling', accountNumber: '00116599', address: '1165 Wilson', stopNumber: 'T8', notes: '' };
  assert.equal(isAccountDigitQuery('1165'), true);
  assert.equal(isAccountDigitQuery('#001165'), true);
  assert.equal(isAccountDigitQuery('1165 Wilson'), false);
  assert.equal(stopMatchesQuery(stop, '1165'), true);
  assert.equal(stopMatchesQuery({ ...stop, address: '9 Sample Ave' }, '1165'), true);
  assert.equal(stopMatchesQuery({ customerName: 'Other Shop', accountNumber: '00116599', address: '9 Sample Ave', stopNumber: 'T9' }, '1165 Wilson'), false);
  assert.equal(stopMatchesQuery(stop, '1165 Wilson'), true);
});

await check('Per values flag Culligan past-due review and never flag other profiles', async () => {
  const { parseManifestPeriod, normalizeScannedStop } = await import('../src/scanMapping.js');
  const { flaggedPastDueStops, parsePeriodValue } = await import('../src/stopNotes.js');
  assert.equal(parsePeriodValue('Per: 2'), 2);
  assert.equal(parsePeriodValue('Per:2'), 2);
  assert.equal(parsePeriodValue('PER: 3'), 3);
  assert.equal(parsePeriodValue('Per: 10'), 10);
  assert.equal(parsePeriodValue('Per: 1'), 1);
  assert.equal(parsePeriodValue('Per: 0'), null);
  assert.equal(parsePeriodValue('Per: --'), null);
  assert.equal(parseManifestPeriod({ per: '2' }, ''), 2);
  assert.equal(parseManifestPeriod({}, 'Per: 5'), 5);
  assert.equal(parseManifestPeriod({ notes: 'Per: --' }, 'Per: --'), null);

  const stops = [
    normalizeScannedStop({ stopNumber: 'T1', customerName: 'Acme Bottling', address: '123 Sample St', notes: 'Per: 0' }),
    normalizeScannedStop({ stopNumber: 'T2', customerName: 'Sample Cafe', address: '9 Sample Ave', notes: 'Per: 1' }),
    normalizeScannedStop({ stopNumber: 'T3', customerName: 'Sample Library', address: '75 Sample St', per: '2' }),
    normalizeScannedStop({ stopNumber: 'T4', customerName: 'Sample Gym', address: '330 Sample St', notes: 'PER: 5' }),
    normalizeScannedStop({ stopNumber: 'T5', customerName: 'Sample Depot', address: '1 Sample Rd', notes: 'Side door' }),
    normalizeScannedStop({ stopNumber: 'T6', customerName: 'Sample Clinic', address: '10 Sample Ave', notes: 'Per: --' })
  ];
  assert.equal(stops[2].billingPeriod, 2);
  assert.equal(stops[3].billingPeriod, 5);
  const culligan = { clientName: 'Culligan (Test Profile)', isTestProfile: true, clientPreset: 'culligan' };
  const flagged = flaggedPastDueStops(stops, { enabled: true, threshold: 2 }, culligan);
  assert.deepEqual(flagged.map((s) => s.stopNumber), ['T3', 'T4']);
  const generic = flaggedPastDueStops(stops, { enabled: false, threshold: 2 }, { clientName: 'Sample Client', isTestProfile: false });
  assert.equal(generic.length, 0);
});

await check('Culligan T-number rules drop T0 and bare T and leave other profiles untouched', async () => {
  const { applyCulliganStopRules, parseCulliganTStop } = await import('../src/scanMapping.js');
  const culligan = { clientName: 'North Route', isTestProfile: true, clientPreset: 'culligan', clientId: 'cli_culligan_test' };
  const generic = { clientName: 'Sample Client', isTestProfile: false };
  const renamedGeneric = { clientName: 'Culligan', isTestProfile: false, clientId: 'cli_generic' };
  for (const code of ['T0', 'T00', 't0', 'T 0', 'T', 'T  ', 'T-', 't00', 'TO', 'T O', 'T-O', 'to', 'TOO', 'T0O', 'TO0']) {
    assert.equal(parseCulliganTStop(code).exclude, true, code);
  }
  assert.equal(parseCulliganTStop('T1O').exclude, false);
  assert.equal(parseCulliganTStop('T1O').stopNumber, 'T10');
  assert.equal(parseCulliganTStop('T10').stopNumber, 'T10');
  for (const code of ['T10', 'T20', 'T30', 'T01', 'T1', 'T40']) {
    assert.equal(parseCulliganTStop(code).exclude, false, code);
  }
  assert.equal(parseCulliganTStop('T10').stopNumber, 'T10');
  assert.equal(parseCulliganTStop('T20').stopNumber, 'T20');
  assert.equal(parseCulliganTStop('T30').stopNumber, 'T30');
  assert.equal(parseCulliganTStop('T01').stopNumber, 'T01');
  assert.equal(parseCulliganTStop('t 10').stopNumber, 'T10');
  const rows = [
    { stopNumber: 'T0', customerName: 'Skip Stop', address: '1 Sample St' },
    { stopNumber: 'T00', customerName: 'Skip Zero', address: '2 Sample St' },
    { stopNumber: 'T', customerName: 'Bare Stop', address: '3 Sample St' },
    { stopNumber: 'T-', customerName: 'Bare Dash', address: '4 Sample St' },
    { stopNumber: 'T10', customerName: 'Acme Bottling', address: '123 Sample St' },
    { stopNumber: 'T20', customerName: 'Sample Cafe', address: '9 Sample Ave' },
    { stopNumber: 'T30', customerName: 'Sample Gym', address: '330 Sample St' },
    { stopNumber: 'T01', customerName: 'Sample Library', address: '75 Sample St' }
  ];
  assert.deepEqual(applyCulliganStopRules(rows, culligan).map((s) => s.stopNumber), ['T10', 'T20', 'T30', 'T01']);
  assert.deepEqual(applyCulliganStopRules(rows, generic).map((s) => s.stopNumber), ['T0', 'T00', 'T', 'T-', 'T10', 'T20', 'T30', 'T01']);
  assert.deepEqual(applyCulliganStopRules(rows, renamedGeneric).map((s) => s.stopNumber), ['T0', 'T00', 'T', 'T-', 'T10', 'T20', 'T30', 'T01']);
  const ocrRows = [
    { stopNumber: 'TO', customerName: 'Skip Letter', address: '1 Sample St' },
    { stopNumber: 'T O', customerName: 'Skip Space', address: '2 Sample St' },
    { stopNumber: 'T-O', customerName: 'Skip Dash', address: '3 Sample St' },
    { stopNumber: 'TOO', customerName: 'Skip Mix', address: '4 Sample St' },
    { stopNumber: 'T1O', customerName: 'Acme Bottling', address: '123 Sample St' },
    { stopNumber: 'T10', customerName: 'Sample Cafe', address: '9 Sample Ave' }
  ];
  assert.deepEqual(applyCulliganStopRules(ocrRows, culligan).map((s) => s.stopNumber), ['T10', 'T10']);
  assert.deepEqual(applyCulliganStopRules(ocrRows, generic).map((s) => s.stopNumber), ['TO', 'T O', 'T-O', 'TOO', 'T1O', 'T10']);
});

await check('old Worker scan payloads without accountNumber still map accounts and keep stops', async () => {
  const { normalizeScannedStop, applyCulliganStopRules } = await import('../src/scanMapping.js');
  const oldWorkerStops = [
    { stopNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', notes: 'Per: 2', products: [] },
    { stopNumber: 'T14', customerName: 'Sample Cafe', address: '9 Sample Ave', notes: '', products: [] }
  ];
  const mapped = applyCulliganStopRules(oldWorkerStops.map((stop) => normalizeScannedStop(stop)), { clientName: 'North Route', isTestProfile: true, clientPreset: 'culligan' });
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].accountNumber, '00128456');
  assert.equal(mapped[0].stopNumber, '');
  assert.equal(mapped[0].billingPeriod, 2);
  assert.equal(mapped[0].accountConfidence, 'high');
  assert.equal(mapped[1].stopNumber, 'T14');
  assert.equal(/^\d{6,}$/.test(mapped[0].stopNumber), false);
  const imported = parseStopList('Stop Number,Account #,Customer Name,Address,Notes\nT8,00128456,Acme Bottling,123 Sample St,Per: 2');
  assert.equal(imported.stops[0].accountNumber, '00128456');
  assert.equal(imported.stops[0].billingPeriod, 2);
});

await check('renamed generic profile named Culligan does not get T-number or past-due rules', async () => {
  const { applyCulliganStopRules, isCulliganManifestProfile, finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { flaggedPastDueStops, defaultPastDueReviewSettings } = await import('../src/stopNotes.js');
  const renamed = { clientName: 'Culligan', isTestProfile: false, clientId: 'cli_generic_renamed' };
  assert.equal(isCulliganManifestProfile(renamed), false);
  assert.equal(isCulliganManifestProfile({ clientName: 'Culligan (Test Profile)', isTestProfile: false }), false);
  assert.equal(isCulliganManifestProfile({ clientName: 'North Route', isTestProfile: true, clientPreset: 'culligan' }), true);
  assert.equal(isCulliganManifestProfile({ clientName: 'Other Test', isTestProfile: true }), false);
  assert.deepEqual(defaultPastDueReviewSettings(renamed), { enabled: false, threshold: 2 });
  const rows = [
    { stopNumber: 'T0', customerName: 'Skip Stop', address: '1 Sample St', notes: 'Per: 3' },
    { stopNumber: 'T10', customerName: 'Acme Bottling', address: '123 Sample St', notes: 'Per: 2' }
  ];
  assert.deepEqual(applyCulliganStopRules(rows, renamed).map((s) => s.stopNumber), ['T0', 'T10']);
  const mapped = finalizeClientManifestStops(rows, renamed);
  assert.equal(flaggedPastDueStops(mapped, defaultPastDueReviewSettings(renamed), renamed).length, 0);
});

await check('one past-due list keeps every Per >= 2 stop from a mixed batch', async () => {
  const { finalizeClientManifestStops, parseManifestPeriod } = await import('../src/scanMapping.js');
  const { flaggedPastDueStops, pastDueReviewRows } = await import('../src/stopNotes.js');
  assert.equal(parseManifestPeriod({ per: 2 }, ''), 2);
  assert.equal(parseManifestPeriod({ per: 0 }, ''), null);
  assert.equal(parseManifestPeriod({ per: 0, notes: 'Per: 3' }, 'Per: 3'), 3);
  assert.equal(parseManifestPeriod({ per: null, notes: 'Per: 3' }, 'Per: 3'), 3);
  assert.equal(parseManifestPeriod({ per: 150, notes: 'Per: 4' }, 'Per: 4'), 4);
  assert.equal(parseManifestPeriod({ per: 2, notes: 'Per: 5' }, 'Per: 5'), 2);
  assert.equal(parseManifestPeriod({ rawText: 'Acme Bottling Per: 3' }, ''), 3);
  const batch = finalizeClientManifestStops([
    { stopNumber: 'T1', accountNumber: '00120001', customerName: 'Acme Bottling', address: '123 Sample St', notes: 'Per: 0' },
    { stopNumber: 'T2', accountNumber: '00120002', customerName: 'Sample Cafe', address: '9 Sample Ave', per: 2 },
    { stopNumber: 'T3', accountNumber: '00120003', customerName: 'Sample Library', address: '75 Sample St', notes: 'PER:2' },
    { stopNumber: 'T4', accountNumber: '00120004', customerName: 'Sample Gym', address: '330 Sample St', notes: 'Per 3' },
    { stopNumber: 'T5', accountNumber: '00120005', customerName: 'Sample Depot', address: '1 Sample Rd', notes: 'Side door' }
  ], { isTestProfile: true, clientPreset: 'culligan' });
  const culligan = { isTestProfile: true, clientPreset: 'culligan' };
  const flagged = flaggedPastDueStops(batch, { enabled: true, threshold: 2 }, culligan);
  assert.deepEqual(flagged.map((s) => s.customerName), ['Sample Cafe', 'Sample Library', 'Sample Gym']);
  const rows = pastDueReviewRows(flagged, { enabled: true, threshold: 2 }, culligan);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.accountNumber), ['00120002', '00120003', '00120004']);
  const imported = parseStopList([
    'Stop Number,Account #,Customer Name,Address,Per,Notes',
    'T1,00120001,Acme Bottling,123 Sample St,1,Per: 1',
    'T2,00120002,Sample Cafe,9 Sample Ave,2,',
    'T0,00120009,Skip Stop,2 Sample St,4,Per: 4',
    'T3,00120003,Sample Library,75 Sample St,,PER:2',
    'T,00120008,Bare Stop,3 Sample St,5,Per: 5',
    'T4,00120004,Sample Gym,330 Sample St,3,Per 3',
    'T5,00120005,Sample Depot,1 Sample Rd,,Side door'
  ].join('\n'));
  const kept = finalizeClientManifestStops(imported.stops, culligan);
  assert.equal(kept.some((s) => s.customerName === 'Skip Stop' || s.customerName === 'Bare Stop'), false);
  const importFlagged = flaggedPastDueStops(kept, { enabled: true, threshold: 2 }, culligan);
  assert.deepEqual(importFlagged.map((s) => s.customerName), ['Sample Cafe', 'Sample Library', 'Sample Gym']);
});

await check('multi-page dedupe keeps the highest Per for a merged stop', async () => {
  const { dedupeManifestStops } = await import('../src/scanMapping.js');
  const merged = dedupeManifestStops([
    { stopNumber: 'T8', accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', per: 1 },
    { stopNumber: 'T8', accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', notes: 'Per: 3' }
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].billingPeriod, 3);
});

async function rewriteClientPartition(username, passphrase, mutate) {
  const { authenticateAccount } = await import('../src/accounts.js');
  const auth = await authenticateAccount(username, passphrase);
  const stateKey = clientStateKey(auth.profileId);
  const env = JSON.parse(localStorage.getItem(stateKey));
  const plain = await decryptJson(env, auth.key);
  mutate(plain);
  localStorage.setItem(stateKey, JSON.stringify(await encryptJson(plain, auth.key, { mode: 'client', profileId: auth.profileId })));
  return auth.profileId;
}

await check('Culligan identifier is preset-only, migrated by stored ID, and ignored on import', async () => {
  const { isCulliganManifestProfile, applyCulliganStopRules } = await import('../src/scanMapping.js');
  const { CULLIGAN_PRESET } = await import('../src/profile.js');
  const rows = [
    { stopNumber: 'T0', customerName: 'Skip Stop', address: '1 Sample St' },
    { stopNumber: 'T10', customerName: 'Acme Bottling', address: '123 Sample St' }
  ];

  assert.equal(CULLIGAN_PRESET.clientPreset, 'culligan');
  assert.equal(isCulliganManifestProfile(CULLIGAN_PRESET), true);
  assert.deepEqual(applyCulliganStopRules(rows, CULLIGAN_PRESET).map((s) => s.stopNumber), ['T10']);

  const imported = normalizeState({
    schemaVersion: 3,
    profile: {
      profileId: 'p_imported',
      clientId: 'cli_imported',
      clientName: 'Culligan (Test Profile)',
      useProductSpecifics: true,
      isTestProfile: true,
      clientPreset: 'culligan'
    },
    settings: { itemTypes: DEFAULT_ITEM_TYPES },
    days: {},
    history: []
  });
  assert.equal(imported.profile.clientPreset, '');
  assert.equal(isCulliganManifestProfile(imported.profile), false);

  await Store.wipeAllData();
  await Store.initEncrypted();
  await Store.createAccount({
    username: 'typed-culligan',
    passphrase: 'typed-culligan-pass',
    profile: {
      clientName: 'Culligan (Test Profile)',
      useProductSpecifics: false,
      isTestProfile: false
    }
  });
  assert.equal(Store.get().profile.clientName, 'Culligan (Test Profile)');
  assert.equal(Store.get().profile.isTestProfile, false);
  assert.equal(Store.get().profile.clientPreset, '');
  assert.equal(isCulliganManifestProfile(Store.get().profile), false);

  await Store.wipeAllData();
  await Store.initEncrypted();
  const created = await Store.createAccount({
    username: 'culligan-preset',
    passphrase: 'culligan-preset-pass',
    profile: {
      clientName: 'Culligan (Test Profile)',
      useProductSpecifics: true,
      culliganPreset: true,
      products: DEFAULT_ITEM_TYPES
    }
  });
  assert.equal(Store.get().profile.isTestProfile, true);
  assert.equal(Store.get().profile.clientPreset, 'culligan');
  Store.update((st) => { st.profile.clientName = 'North Route'; });
  await Store.flush();
  Store.logout();
  await Store.login('culligan-preset', 'culligan-preset-pass');
  assert.equal(Store.get().profile.clientName, 'North Route');
  assert.equal(Store.get().profile.clientPreset, 'culligan');

  await Store.wipeAllData();
  await Store.initEncrypted();
  const legacy = await Store.createAccount({
    username: 'legacy-culligan',
    passphrase: 'legacy-culligan-pass',
    profile: { clientName: 'North Route', useProductSpecifics: true, isTestProfile: true, products: DEFAULT_ITEM_TYPES }
  });
  Store.logout();
  await rewriteClientPartition('legacy-culligan', 'legacy-culligan-pass', (plain) => {
    delete plain.profile.clientPreset;
    plain.profile.isTestProfile = true;
    plain.profile.clientName = 'North Route';
  });
  localStorage.removeItem('ra_culligan_identity_v1');
  await Store.login('legacy-culligan', 'legacy-culligan-pass');
  assert.equal(Store.get().profile.profileId, legacy.profileId);
  assert.equal(Store.get().profile.clientPreset, 'culligan');
  assert.equal(isCulliganManifestProfile(Store.get().profile), true);

  const other = await Store.createAccount({
    username: 'other-test',
    passphrase: 'other-test-pass',
    profile: { clientName: 'Other Test', useProductSpecifics: false, isTestProfile: true }
  });
  assert.equal(Store.get().profile.isTestProfile, true);
  assert.equal(Store.get().profile.clientPreset, '');
  assert.equal(isCulliganManifestProfile(Store.get().profile), false);
  Store.logout();
  await rewriteClientPartition('other-test', 'other-test-pass', (plain) => {
    delete plain.profile.clientPreset;
    plain.profile.isTestProfile = true;
  });
  await Store.login('other-test', 'other-test-pass');
  assert.equal(Store.get().profile.profileId, other.profileId);
  assert.equal(Store.get().profile.clientPreset, '');

  Store.update((st) => { st.profile.clientPreset = 'culligan'; });
  const backup = await Store.exportEncryptedBackup('other-test-pass');
  await Store.importEncryptedBackup(backup, 'other-test-pass');
  assert.equal(Store.get().profile.clientPreset, '');
  assert.equal(isCulliganManifestProfile(Store.get().profile), false);

  const fs = await import('node:fs');
  const storeSrc = fs.readFileSync(new URL('../src/store.js', import.meta.url), 'utf8');
  assert.match(storeSrc, /delete prefs\.clientPreset/);
  const sidecar = localStorage.getItem(DEVICE_PREFS_KEY);
  assert.ok(sidecar);
});

await check('Culligan page dedupe keeps distinct T numbers and only collapses a repeated T', async () => {
  const { dedupeManifestStops, flagScanReviewRows, finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { mergeManifestPageStops } = await import('../src/manifestScan.js');
  const culligan = { clientPreset: 'culligan' };
  const distinct = [
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 5G-WTR. Side dock', tags: ['5G-WTR'] },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SALT-50. Ring bell', tags: ['SALT-50'] }
  ];
  const kept = dedupeManifestStops(distinct, culligan);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].notes.includes('5G-WTR'), true);
  assert.equal(kept[1].notes.includes('SALT-50'), true);
  assert.deepEqual(kept[1].tags, ['SALT-50']);

  const other = dedupeManifestStops(distinct);
  assert.equal(other.length, 1);

  const pages = mergeManifestPageStops([
    { status: 'done', stops: distinct },
    { status: 'done', stops: [{ stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SALT-50. Ring bell', tags: ['SALT-50'], counts: { salt: 2 }, pieces: 2 }] }
  ], culligan);
  assert.deepEqual(pages.map((s) => s.stopNumber), ['T3', 'T7']);

  const chain = dedupeManifestStops([
    { stopNumber: 'T4', accountNumber: '00120021', customerName: 'Chain Market', address: '10 North Rd', notes: 'Products: 5G-WTR' },
    { stopNumber: 'T9', accountNumber: '00120021', customerName: 'Chain Market', address: '90 South Rd', notes: 'Products: SALT-50' }
  ], culligan);
  assert.equal(chain.length, 2);
  const flagged = flagScanReviewRows(finalizeClientManifestStops(chain, culligan), [], culligan);
  assert.equal(flagged.length, 2);
  assert.equal(flagged.every((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), true);
});

await check('Culligan same-account merge keeps lowest T, sums totals, and is gated by stored preset', async () => {
  const { finalizeClientManifestStops, isCulliganManifestProfile } = await import('../src/scanMapping.js');
  const { parseStopList } = await import('../src/importParser.js');
  const culligan = { clientName: 'North Route', isTestProfile: false, clientPreset: 'culligan' };
  const rows = [
    { stopNumber: 'T10', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 5G-WTR. Per: 1', tags: ['5G-WTR'], counts: { water: 2 }, pieces: 2, qty: 2 },
    { stopNumber: 'T9', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SALT-50. Per: 3', tags: ['SALT-50'], counts: { salt: 1 }, pieces: 1, qty: 1, accountConfidence: 'low' },
    { stopNumber: 'T0', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SKIP-ME' },
    { stopNumber: 'T', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: BARE' }
  ];
  const merged = finalizeClientManifestStops(rows, culligan);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].stopNumber, 'T9');
  assert.deepEqual(merged[0].mergedStopNumbers, ['T9', 'T10']);
  assert.deepEqual(merged[0].counts, {});
  assert.equal(merged[0].per, 3);
  assert.equal(merged[0].billingPeriod, 3);
  assert.equal(merged[0].accountConfidence, 'low');
  assert.equal(merged[0].notes.includes('SKIP-ME'), false);
  assert.equal(merged[0].notes.includes('T9: SALT-50'), true);
  assert.equal(merged[0].notes.includes('T10: 5G-WTR'), true);

  const again = finalizeClientManifestStops(merged, culligan);
  assert.equal(again.length, 1);
  assert.deepEqual(again[0].counts, {});
  assert.equal(again[0].notes, merged[0].notes);
  assert.equal(again[0].notes.split('T9: SALT-50').length, 2);

  const repeats = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 5G-WTR', counts: { water: 2 }, pieces: 2 },
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 5G-WTR', counts: { water: 2 }, pieces: 2 }
  ], culligan);
  assert.equal(repeats.length, 1);
  assert.deepEqual(repeats[0].counts || {}, {});

  const blank = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 5G-WTR' },
    { stopNumber: 'T7', accountNumber: '', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SALT-50' }
  ], culligan);
  assert.equal(blank.length, 2);

  const missingAddr = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '', notes: 'Products: 5G-WTR' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SALT-50' }
  ], culligan);
  assert.equal(missingAddr.length, 1);
  assert.equal(missingAddr[0].stopNumber, 'T3');
  assert.equal(missingAddr[0].address, '10 Sample Rd');

  const imported = parseStopList([
    'Stop Number,Account #,Customer Name,Address,Notes',
    'T3,00120021,Sample Market,10 Sample Rd,Products: 5G-WTR',
    'T7,00120021,Sample Market,10 Sample Rd,Products: SALT-50'
  ].join('\n'));
  const fromFile = finalizeClientManifestStops(imported.stops, culligan);
  assert.equal(fromFile.length, 1);
  assert.equal(fromFile[0].stopNumber, 'T3');
  assert.equal(fromFile[0].notes.includes('T7: SALT-50'), true);

  assert.equal(isCulliganManifestProfile({ clientName: 'Culligan', isTestProfile: true }), false);
  const generic = finalizeClientManifestStops(rows, { clientName: 'Culligan', isTestProfile: true });
  assert.equal(generic.length, 4);
  const renamed = finalizeClientManifestStops(rows.filter((s) => s.stopNumber !== 'T0' && s.stopNumber !== 'T'), { clientName: 'Culligan', isTestProfile: false });
  assert.equal(renamed.length, 2);
});

await check('merged notes render grouped products, keep leftovers, and survive the 500-character cap', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml, flaggedPastDueStops } = await import('../src/stopNotes.js');
  const { stopMatchesQuery } = await import('../src/search.js');
  const { parseStopTimeWindows } = await import('../src/optimize.js');
  const { buildDailyCsv, buildDailyXlsxBytes } = await import('../src/xlsxExport.js');
  const { normalizeState } = await import('../src/store.js');
  const culligan = { clientPreset: 'culligan', clientName: 'Sample Client', useProductSpecifics: false };
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: 5G-WTR, SALT-50. Per: 1. History: last 2x water. leftover T3 dock. close at 3pm on Monday. Freq W. ETA 8:30' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Side door. Products: 5G-WTR. Per: 3. History: last 2x water. leftover T7 bell. close at 2pm. Freq M. ETA 9:15' }
  ], culligan)[0];

  const html = structuredStopNotesHtml(merged, {
    esc: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    pastDueEnabled: true,
    threshold: 2
  });
  assert.match(html, /T3: 5G-WTR, SALT-50/);
  assert.match(html, /T7: 5G-WTR/);
  assert.match(html, /Acct 00120021/);
  assert.match(html, /Per 3/);
  assert.match(html, /past-due/);
  assert.match(html, /T3: Front desk/);
  assert.match(html, /T7: Side door/);
  assert.match(html, /last 2x water/);
  assert.match(html, /leftover T3 dock/);
  assert.match(html, /leftover T7 bell/);
  assert.match(html, /T3: Freq W/);
  assert.match(html, /T7: Freq M/);
  assert.equal(html.includes('T3: 5G-WTR | T7: 5G-WTR'), false);
  assert.equal(stopMatchesQuery(merged, 'T7'), true);
  assert.equal(flaggedPastDueStops([merged], { enabled: true, threshold: 2 }, culligan).length, 1);

  const monday = parseStopTimeWindows(merged, 1);
  const tuesday = parseStopTimeWindows(merged, 2);
  assert.equal(monday.closeMinutes, 14 * 60);
  assert.equal(tuesday.closeMinutes, 14 * 60);
  const absorbedOnly = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 5G-WTR' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: SALT-50. close at 2pm' }
  ], culligan)[0];
  assert.equal(parseStopTimeWindows(absorbedOnly, 2).closeMinutes, 14 * 60);

  const xss = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: <img src=x onerror=alert(1)>. Products: 5G-WTR' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Side door. Products: SALT-50' }
  ], culligan)[0];
  const xssHtml = structuredStopNotesHtml(xss, { esc: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') });
  assert.equal(xssHtml.includes('<img'), false);
  assert.equal(xssHtml.includes('&lt;img'), true);

  const longA = 'Access: Front desk. Products: 5G-WTR. History: last visit. close at 3pm on Monday. ' + 'A'.repeat(420);
  const longB = 'Access: Side door. Products: SALT-50. History: last visit. close at 2pm. ' + 'B'.repeat(420);
  const longMerged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: longA },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: longB }
  ], culligan)[0];
  assert.equal(longMerged.notes.length > 500, true);
  assert.equal(longMerged.notes.includes('5G-WTR'), true);
  assert.equal(longMerged.notes.includes('SALT-50'), true);
  assert.equal(longMerged.notes.includes('close at 2pm'), true);
  assert.equal(longMerged.mergedNoteGroups[0].notes.includes('AAAA'), true);
  assert.equal(longMerged.mergedNoteGroups[1].notes.includes('BBBB'), true);

  const state = normalizeState({
    schemaVersion: 3,
    profile: { profileId: 'p_merge', clientId: 'cli_merge', clientName: 'Sample Client', useProductSpecifics: false, clientPreset: 'culligan' },
    days: { '2026-12-30': { date: '2026-12-30', stops: [{ ...longMerged, id: 'st_merge', status: 'pending', counts: {} }] } }
  });
  const reloaded = state.days['2026-12-30'].stops[0];
  assert.equal(reloaded.notes.length > 500, true);
  assert.equal(reloaded.mergedNoteGroups.length, 2);
  assert.equal(reloaded.notes.includes('SALT-50'), true);
  assert.equal(reloaded.mergedNoteGroups[1].notes.includes('BBBB'), true);
  assert.equal(reloaded.per, reloaded.billingPeriod);

  const day = { date: '2026-12-30', stops: [merged], phaseTimes: {} };
  const csv = buildDailyCsv(day, { profile: culligan, settings: { itemTypes: [] } });
  assert.equal(csv.includes('5G-WTR'), true);
  assert.equal(csv.includes('SALT-50'), true);
  assert.equal(csv.includes('T7: 5G-WTR'), true);
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(day, { profile: culligan, settings: { itemTypes: [] } }));
  assert.equal(xml.includes('5G-WTR'), true);
  assert.equal(xml.includes('SALT-50'), true);
  assert.equal(xml.includes('T7'), true);
});

await check('merged stop fields survive makeStop-style save and encrypted reload', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  await signInCulligan('culligan-merge');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: 5G-WTR. Per: 1. close at 3pm on Monday' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: SALT-50. Per: 3. close at 2pm' }
  ], Store.get().profile)[0];
  Store.update((st) => {
    st.days[todayKey()] = {
      date: todayKey(),
      stops: [{
        id: 'st_merge_live',
        ...merged,
        status: 'pending',
        counts: {},
        logNote: ''
      }],
      phaseTimes: {}
    };
  });
  await Store.flush();
  Store.lockSession();
  await Store.unlockWithPassphrase('culligan-pass');
  const saved = Store.getDay(todayKey()).stops[0];
  assert.equal(saved.stopNumber, 'T3');
  assert.deepEqual(saved.mergedStopNumbers, ['T3', 'T7']);
  assert.equal(saved.per, 3);
  assert.equal(saved.notes.includes('T7: SALT-50'), true);
  assert.equal(saved.mergedNoteGroups[1].notes.includes('close at 2pm'), true);
});

await check('acceptance M5 M6 M15 M16 M17 and printed five-digit codes', async () => {
  const {
    finalizeClientManifestStops,
    prepareClientManifestStops,
    flagScanReviewRows,
    normalizeScannedStop,
    dedupeManifestStops
  } = await import('../src/scanMapping.js');
  const { parseStopNoteDetails } = await import('../src/stopNotes.js');
  const { canMergeAccountGroup, accountMatchKey } = await import('../src/accountMerge.js');
  const culligan = { clientPreset: 'culligan' };

  assert.equal(accountMatchKey('00120021'), accountMatchKey('120021'));
  const leading = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234' },
    { stopNumber: 'T7', accountNumber: '120021', customerName: 'Sample Market', address: '10 Sample Road', notes: 'Products: 04567' }
  ], culligan);
  assert.equal(leading.length, 1);
  assert.equal(leading[0].accountNumber, '00120021');
  assert.equal(leading[0].notes.includes('01234'), true);
  assert.equal(leading[0].notes.includes('04567'), true);

  const tPad = dedupeManifestStops([
    { stopNumber: 'T01', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234', productCodes: ['01234'] },
    { stopNumber: 'T1', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234', productCodes: ['01234'] }
  ], culligan);
  assert.equal(tPad.length, 1);

  const unitDiff = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample St Apt 1', notes: 'Products: 01234' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample St Apt 2', notes: 'Products: 04567' }
  ], culligan);
  assert.equal(unitDiff.length, 2);
  assert.equal(flagScanReviewRows(unitDiff, [], culligan).every((row) => row.flags.some((f) => f.type === 'duplicate-account')), true);

  const blankNamesDiffer = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'North Desk', address: '', notes: 'Products: 01234' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'South Desk', address: '', notes: 'Products: 04567' }
  ], culligan);
  assert.equal(blankNamesDiffer.length, 2);
  assert.equal(canMergeAccountGroup(blankNamesDiffer), false);

  const reviewRows = prepareClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 04567' }
  ], culligan);
  assert.equal(reviewRows.length, 2);
  reviewRows[1].accountNumber = '00120999';
  const split = finalizeClientManifestStops(reviewRows, culligan);
  assert.equal(split.length, 2);

  const parsed = parseStopNoteDetails({ notes: '01234', accountNumber: '' });
  assert.equal(parsed.accountNumber, '');
  assert.equal(parsed.period, null);
  assert.equal(parsed.productCodes.includes('01234'), false);
  const mapped = normalizeScannedStop({ stopNumber: 'T4', accountNumber: '01234', notes: '', productCodes: ['01234'] });
  assert.equal(mapped.accountNumber, '');
  assert.equal(mapped.productCodes.includes('01234'), true);
  const keptFive = normalizeScannedStop({ stopNumber: 'T4', accountNumber: '01234', notes: '' });
  assert.equal(keptFive.accountNumber, '01234');
  const blankAcct = normalizeScannedStop({ stopNumber: 'T4', accountNumber: '', notes: '01234', productCodes: ['01234'] });
  assert.equal(blankAcct.accountNumber, '');
  const flagged = flagScanReviewRows([blankAcct], [], culligan);
  assert.equal(flagged[0].flags.some((f) => f.type === 'digit-count' || f.type === 'mismatch' || f.type === 'duplicate-account'), false);
});

await check('review fixes keep non-Culligan five-digit accounts and preserve long source notes', async () => {
  const { normalizeScannedStop, finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { parseStopNoteDetails, structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const { buildDailyCsv, buildDailyXlsxBytes } = await import('../src/xlsxExport.js');

  const generic = normalizeScannedStop({ stopNumber: 'T4', accountNumber: '01234', notes: 'Gate 83702' });
  assert.equal(generic.accountNumber, '01234');
  assert.equal(generic.productCodes, undefined);
  const genericParsed = parseStopNoteDetails({ notes: 'Leave at 83702 near gate 44556', accountNumber: '' });
  assert.equal(genericParsed.productCodes.includes('83702'), false);
  assert.equal(genericParsed.productCodes.includes('44556'), false);

  const zipNotes = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Deliver to 83702. Products: 01234' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'House 44556. Products: 07890' }
  ], { clientPreset: 'culligan' })[0];
  assert.equal(zipNotes.mergedNoteGroups[0].productCodes.includes('01234'), true);
  assert.equal(zipNotes.mergedNoteGroups[0].productCodes.includes('83702'), false);
  assert.equal(zipNotes.mergedNoteGroups[1].productCodes.includes('44556'), false);

  const accessTail = 'ACCESSENDWORD';
  const remainTail = 'REMAINENDWORD';
  const accessNote = 'Access: Use the side door and ask for the code: desk. ' + 'pad '.repeat(96) + accessTail;
  const remainNote = 'Ring once. Please keep the account. open after lunch. ' + 'hold '.repeat(80) + remainTail + '. close at 2pm';
  assert.equal(accessNote.length >= 450 && accessNote.length < 500, true);
  assert.equal(remainNote.length >= 450 && remainNote.length < 500, true);
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: accessNote },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: remainNote }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) });
  const visible = html.replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(visible.split(accessTail).length - 1, 1);
  assert.equal(visible.split(remainTail).length - 1, 1);
  assert.equal(html.includes('close at 2pm'), true);
  assert.equal(merged.notes.includes(accessTail), true);
  assert.equal(merged.notes.includes(remainTail), true);
  const day = { date: '2026-12-30', stops: [merged], phaseTimes: {} };
  const state = { profile: { clientPreset: 'culligan', useProductSpecifics: false }, settings: { itemTypes: [] } };
  assert.equal(buildDailyCsv(day, state).includes(accessTail), true);
  assert.equal(buildDailyCsv(day, state).includes(remainTail), true);
  const xml = new TextDecoder().decode(buildDailyXlsxBytes(day, state));
  assert.equal(xml.includes(accessTail), true);
  assert.equal(xml.includes(remainTail), true);
});

await check('acceptance M12 keeps three 400-character notes through reload edit history and backup', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  await signInCulligan('culligan-merge-m12');
  const notes = (label) => ('Access: ' + label + '. Products: 01234. ' + label.repeat(400)).slice(0, 400);
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T2', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: notes('A') },
    { stopNumber: 'T5', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: notes('B') },
    { stopNumber: 'T8', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: notes('C') }
  ], Store.get().profile)[0];
  assert.equal(merged.mergedNoteGroups.length, 3);
  assert.equal(merged.mergedNoteGroups.every((g) => g.notes.length === 400), true);
  Store.update((st) => {
    st.days[todayKey()] = {
      date: todayKey(),
      stops: [{ id: 'st_m12', ...merged, status: 'pending', counts: {}, logNote: '' }],
      phaseTimes: {}
    };
  });
  Store.update((st) => {
    const stop = st.days[todayKey()].stops[0];
    stop.customerName = 'Sample Market Desk';
    stop.name = stop.customerName;
  });
  Store.logStopResult(todayKey(), 'st_m12', { status: 'done', counts: {}, logNote: 'left at desk' });
  const backup = await Store.exportEncryptedBackup('culligan-pass');
  await Store.flush();
  Store.lockSession();
  await Store.unlockWithPassphrase('culligan-pass');
  const saved = Store.getDay(todayKey()).stops[0];
  assert.equal(saved.mergedNoteGroups.length, 3);
  assert.equal(saved.mergedNoteGroups[2].notes.includes('C'), true);
  assert.equal(saved.notes.length > 500, true);
  const hist = Store.get().history.find((h) => h.stopId === 'st_m12');
  assert.equal(Array.isArray(hist.mergedStopNumbers) && hist.mergedStopNumbers.includes('T8'), true);
  await Store.importEncryptedBackup(backup, 'culligan-pass');
  const restored = Store.getDay(todayKey()).stops[0];
  assert.equal(restored.mergedNoteGroups.length, 3);
  assert.equal(restored.mergedNoteGroups[0].notes.length, 400);
});

await check('acceptance M14 M24 three stops different pages T0 and import count', async () => {
  const { finalizeClientManifestStops, prepareClientManifestStops } = await import('../src/scanMapping.js');
  const { mergeManifestPageStops } = await import('../src/manifestScan.js');
  const culligan = { clientPreset: 'culligan' };
  const pages = mergeManifestPageStops([
    { status: 'done', stops: [
      { stopNumber: 'T0', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 00000' },
      { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234 x2', productCodes: ['01234'], phone: '555-0100', balance: '12.00', lat: 1.1, lng: 2.2 }
    ] },
    { status: 'done', stops: [
      { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 04567', productCodes: ['04567'], willCall: true },
      { stopNumber: 'T11', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 07890', productCodes: ['07890'] }
    ] }
  ], culligan);
  const prepared = prepareClientManifestStops(pages, culligan);
  assert.equal(prepared.some((s) => s.stopNumber === 'T0'), false);
  assert.equal(prepared.length, 3);
  const merged = finalizeClientManifestStops(prepared, culligan);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].stopNumber, 'T3');
  assert.deepEqual(merged[0].mergedStopNumbers, ['T3', 'T7', 'T11']);
  assert.equal(merged[0].phone, '555-0100');
  assert.equal(merged[0].balance, '12.00');
  assert.equal(merged[0].willCall, true);
  assert.deepEqual(merged[0].counts, {});
  assert.equal(merged[0].notes.includes('01234'), true);
  const generic = finalizeClientManifestStops(prepared, { clientName: 'Sample Client' });
  assert.equal(generic.length, 3);
});

await check('merged sample card partitions each source span once and keeps only the highest Per', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: 5G-WTR, SALT-50. Per: 1. History: last 2x water. leftover T3 dock. close at 3pm on Monday' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: 5G-WTR. Per: 3. History: last 2x water. leftover T7 bell. close at 2pm' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v), pastDueEnabled: true, threshold: 2 });
  const text = html
    .replace(/<br>/g, '\n')
    .replace(/<span class="stop-note-label">([^<]*)<\/span>/g, (_, label) => '\n' + label.toUpperCase() + '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n+/g, '\n')
    .trim();
  assert.equal(text, [
    'ACCESS',
    'Front desk',
    'T3: leftover T3 dock. close at 3pm on Monday',
    'T7: leftover T7 bell. close at 2pm',
    'ACCOUNT',
    'Acct 00120021',
    'BILLING',
    'Per 3',
    'PRODUCTS',
    'T3: 5G-WTR, SALT-50',
    'T7: 5G-WTR',
    'HISTORY',
    'last 2x water'
  ].join('\n'));
  const once = (hay, needle) => hay.split(needle).length - 1;
  for (const word of ['Front desk', '5G-WTR', 'SALT-50', 'last 2x water', 'leftover T3 dock', 'leftover T7 bell', 'close at 2pm']) {
    assert.equal(once(text, word), word === '5G-WTR' ? 2 : 1, word);
  }
  assert.equal(merged.notes.includes('T3: leftover T3 dock'), true);
  assert.equal(merged.notes.includes('History: last 2x water'), true);
  assert.equal(merged.notes.indexOf('leftover T3 dock') < merged.notes.indexOf('History:'), true);
  assert.equal(text.includes('Per: 1'), false);
  assert.equal(text.includes('Access:'), false);
  assert.equal(text.includes('Products:'), false);
  assert.equal(merged.mergedNoteGroups[0].notes.includes('Per: 1'), true);
  assert.equal(merged.notes.includes('Per: 1'), false);
  assert.equal(merged.notes.includes('Per 3'), true);
  const { composeImportedNotes } = await import('../src/stopNotes.js');
  const imported = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: composeImportedNotes('Access: Front desk. Products: 5G-WTR, SALT-50. Per: 1. History: last 2x water. leftover T3 dock. close at 3pm on Monday', { accountNumber: '00120021' }) },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: composeImportedNotes('Access: Front desk. Products: 5G-WTR. Per: 3. History: last 2x water. leftover T7 bell. close at 2pm', { accountNumber: '00120021' }) }
  ], { clientPreset: 'culligan' })[0];
  const importedHtml = structuredStopNotesHtml(imported, { esc: (v) => String(v), pastDueEnabled: true, threshold: 2 });
  const importedText = importedHtml
    .replace(/<br>/g, '\n')
    .replace(/<span class="stop-note-label">([^<]*)<\/span>/g, (_, label) => '\n' + label.toUpperCase() + '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n+/g, '\n')
    .trim();
  assert.equal(importedText, text);
});

await check('partition keeps short-field leftovers and every composeImportedNotes value', async () => {
  const { partitionSourceNote } = await import('../src/accountMerge.js');
  const { composeImportedNotes } = await import('../src/stopNotes.js');
  const cases = [
    'Acct 00120021. Use the back door',
    'Freq W. Use the back door',
    'Phone 555-555-0101. Use the back door',
    'Bal $40.00. Use the back door',
    'Acct 00120021. Phone 555-555-0101. Per 3. Bal $40.00',
    'Leave 2 per week',
    composeImportedNotes('Use the back door', { accountNumber: '00120021', phone: '555-555-0101', billingPeriod: 3, balance: '40.00' }),
    'Access: Front desk. Products: 5G-WTR. Per: 3. History: last 2x water. leftover dock',
    'ETA 8:30. Ring twice',
    'Products: 01234 x2. Leave at dock'
  ];
  for (const notes of cases) {
    const parts = partitionSourceNote(notes);
    const shown = [
      parts.accessComment, parts.history, parts.remainder, parts.freq, parts.eta,
      parts.phone, parts.balance, parts.accountNumber, parts.period, parts.printedQty,
      ...(parts.productCodes || [])
    ].join(' ');
    const words = notes.split(/[^A-Za-z0-9$]+/).filter((word) => word && !/^(access|products|history|acct|account|phone|bal|balance|freq|eta|per|period)$/i.test(word));
    for (const word of words) {
      assert.equal(shown.toLowerCase().includes(word.toLowerCase()), true, notes + ' lost ' + word);
    }
  }
  assert.equal(partitionSourceNote('Leave 2 per week').remainder.includes('per'), true);
  assert.equal(partitionSourceNote('Acct 00120021. Use the back door').remainder, 'Use the back door');
  assert.equal(partitionSourceNote('Acct 00120021. Phone 555-555-0101. Per 3. Bal $40.00').phone, '555-555-0101');
  assert.equal(partitionSourceNote('Acct 00120021. Phone 555-555-0101. Per 3. Bal $40.00').remainder.includes('3.'), false);
});

await check('merged leftovers, phones, balances, and printed qty stay unique and labeled', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const culligan = { clientPreset: 'culligan' };
  const card = (stop) => structuredStopNotesHtml(stop, { esc: (v) => String(v) });
  const leftovers = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Ask for Sam. Ring bell' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Ask for Sam. Ring bell' }
  ], culligan)[0];
  const leftoverHtml = card(leftovers).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(leftoverHtml.split('Ask for Sam').length - 1, 1);
  assert.equal(leftoverHtml.split('Ring bell').length - 1, 1);
  assert.equal(leftoverHtml.includes('T3: Ring bell'), false);
  assert.equal(leftovers.notes.includes('Ask for Sam. Ring bell'), true);
  assert.equal(leftovers.notes.includes('T3:'), false);

  const phones = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Phone 555-555-0101. Lunch 12-1' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Phone 555-555-0102. Lunch 12-1' }
  ], culligan)[0];
  const phoneHtml = card(phones);
  assert.equal(phoneHtml.includes('555-555<'), false);
  assert.equal((phones.productCodes || []).includes('555-555'), false);
  assert.equal((phones.productCodes || []).includes('12-1'), false);
  assert.equal(phoneHtml.includes('href="tel:5555550101"'), true);
  assert.equal(phoneHtml.includes('href="tel:5555550102"'), true);
  assert.equal(phoneHtml.includes('Lunch 12-1'), true);

  const balances = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Bal 40', balance: '40' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Bal 40', balance: '40' }
  ], culligan)[0];
  const balanceHtml = card(balances);
  assert.equal(balanceHtml.includes('Bal $40.00'), true);
  assert.equal(balanceHtml.includes('Billing</span><span class="stop-note-value"><br>'), false);
  assert.equal(balances.notes.includes('Bal $40.00'), true);

  const qty = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234 x2' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 04567 x2' }
  ], culligan)[0];
  const qtyHtml = card(qty).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(qtyHtml.split('x2').length - 1, 2);
  assert.equal(qty.notes.split('x2').length - 1, 2);
});

await check('editing merged notes keeps T numbers and the larger cap, and plain text survives reload', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const { applyMergedNotesEdit, notesCapForStop } = await import('../src/accountMerge.js');
  const { stopMatchesQuery } = await import('../src/search.js');
  const { parseStopTimeWindows } = await import('../src/optimize.js');
  await signInCulligan('culligan-merge-edit');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: 5G-WTR. History: last 2x water. close at 3pm on Monday' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk. Products: SALT-50. History: last 2x water. close at 2pm' }
  ], Store.get().profile)[0];
  const unchanged = { ...merged, mergedNoteGroups: merged.mergedNoteGroups.map((g) => ({ ...g })) };
  applyMergedNotesEdit(unchanged, unchanged.notes);
  assert.equal(unchanged.mergedNotesPlain, undefined);
  assert.match(structuredStopNotesHtml(unchanged, { esc: (v) => String(v) }), /T3: 5G-WTR/);

  const editedNotes = merged.notes.replace('close at 2pm', '').trim() + '\nGate code 4455';
  applyMergedNotesEdit(merged, editedNotes);
  assert.equal(merged.mergedNotesPlain, true);
  assert.deepEqual(merged.mergedStopNumbers, ['T3', 'T7']);
  assert.equal(notesCapForStop(merged) > 500, true);
  assert.equal(stopMatchesQuery(merged, 'T7'), true);
  assert.equal(merged.notes.includes('Gate code 4455'), true);
  assert.equal(merged.notes.includes('close at 2pm'), false);
  assert.equal(parseStopTimeWindows(merged, 2).closeMinutes, null);
  const plain = structuredStopNotesHtml(merged, { esc: (v) => String(v) });
  assert.equal(plain.includes('Gate code 4455'), true);
  assert.equal(plain.includes('stop-note-label'), false);

  Store.update((st) => {
    st.days[todayKey()] = {
      date: todayKey(),
      stops: [{ id: 'st_merge_edit', ...merged, status: 'pending', counts: {}, logNote: '' }],
      phaseTimes: {}
    };
  });
  await Store.flush();
  Store.lockSession();
  await Store.unlockWithPassphrase('culligan-pass');
  const saved = Store.getDay(todayKey()).stops[0];
  assert.equal(saved.notes.includes('Gate code 4455'), true);
  assert.equal(saved.notes.includes('close at 2pm'), false);
  assert.deepEqual(saved.mergedStopNumbers, ['T3', 'T7']);
  assert.equal(saved.mergedNotesPlain, true);
  assert.equal(stopMatchesQuery(saved, 'T7'), true);
  Store.logStopResult(todayKey(), 'st_merge_edit', { status: 'done', counts: {}, logNote: 'left at desk' });
  const hist = Store.get().history.find((h) => h.stopId === 'st_merge_edit');
  assert.equal(hist.notes.includes('left at desk'), true);
  assert.equal(hist.notes.includes('Gate code 4455'), true);
});

await check('account and other note labels match whole words and keep following prose', async () => {
  const { partitionSourceNote } = await import('../src/accountMerge.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  assert.equal(partitionSourceNote('Account is past due').remainder, 'Account is past due');
  assert.equal(partitionSourceNote('Account is past due').accountNumber, '');
  assert.equal(partitionSourceNote('Check with accounting').remainder, 'Check with accounting');
  assert.equal(partitionSourceNote('Frequency of visits').remainder, 'Frequency of visits');
  assert.equal(partitionSourceNote('Eternal flame').remainder, 'Eternal flame');
  assert.equal(partitionSourceNote('Account 00120021. Use the back door').accountNumber, '00120021');
  assert.equal(partitionSourceNote('Account 00120021. Use the back door').remainder, 'Use the back door');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Account is past due' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Check with accounting' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(html.includes('Account is past due'), true);
  assert.equal(html.includes('Check with accounting'), true);
});

await check('each printed product quantity stays with its own code', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234 x2, 05678 x5' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234 x2, 05678 x5' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(html.includes('01234 x2, 05678 x5'), true);
  assert.equal(html.includes('01234, 05678 x2'), false);
  assert.equal(merged.notes.includes('01234 x2, 05678 x5'), true);
});

await check('Per 0 does not duplicate the following leftover', async () => {
  const { partitionSourceNote } = await import('../src/accountMerge.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  assert.equal(partitionSourceNote('Per 0. Ring bell').remainder, 'Per 0. Ring bell');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Per 0. Ring bell' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Per 0. Ring bell' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(html.split('Ring bell').length - 1, 1);
  assert.equal(html.includes('0. Ring bell Ring bell'), false);
});

await check('balance amounts keep thousands commas', async () => {
  const { partitionSourceNote } = await import('../src/accountMerge.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml, formatBalanceLabel } = await import('../src/stopNotes.js');
  assert.equal(partitionSourceNote('Bal $1,250.00').balance, '$1,250.00');
  assert.equal(partitionSourceNote('Bal $1,250.00').remainder, '');
  assert.equal(formatBalanceLabel('$1,250.00'), 'Bal $1250.00');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Bal $1,250.00' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Bal $1,250.00' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(html.includes('Bal $1250.00'), true);
  assert.equal(html.includes('250.00') && html.includes('>$1<'), false);
  assert.equal(html.includes('>250.00<'), false);
});

await check('a product list does not repeat the last code under Access', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234, 05678. Ring bell' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234, 05678. Ring bell' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(html.split('05678').length - 1, 2);
  assert.equal(html.includes('Ring bell'), true);
  const access = (html.match(/stop-note-access[\s\S]*?<\/div>/) || [''])[0];
  assert.equal(access.includes('05678'), false);
  assert.equal(access.includes('Ring bell'), true);
});

await check('edited merged notes keep line breaks without changing other stop notes', async () => {
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../styles/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.stop-notes\.merged-plain\s*\{\s*white-space:\s*pre-line;\s*\}/);
  const plain = structuredStopNotesHtml({
    notes: 'Gate code 4455\nUse the side door',
    mergedNotesPlain: true,
    mergedNoteGroups: [{ stopNumber: 'T3' }, { stopNumber: 'T7' }]
  }, { esc: (v) => String(v) });
  assert.equal(plain.includes('merged-plain'), true);
  assert.equal(plain.includes('Gate code 4455\nUse the side door'), true);
  const other = structuredStopNotesHtml({ notes: 'Leave at desk\nRing bell' }, { esc: (v) => String(v) });
  assert.equal(other.includes('merged-plain'), false);
});

await check('unmerged stops match main and merged stops show each product code once', async () => {
  const { finalizeClientManifestStops, normalizeScannedStop } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const { buildDailyCsv, buildDailyXlsxBytes } = await import('../src/xlsxExport.js');
  await signInCulligan('culligan-unmerged-codes');
  const stop = finalizeClientManifestStops([
    normalizeScannedStop({ stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk', productCodes: ['01234'] })
  ], Store.get().profile)[0];
  assert.equal(structuredStopNotesHtml(stop, { esc: (v) => String(v) }).includes('01234'), false);
  const day = { date: todayKey(), stops: [stop], phaseTimes: {} };
  assert.equal(buildDailyCsv(day, { profile: Store.get().profile, settings: { itemTypes: [] } }).includes('01234'), false);
  assert.equal(new TextDecoder().decode(buildDailyXlsxBytes(day, { profile: Store.get().profile, settings: { itemTypes: [] } })).includes('01234'), false);
  Store.update((st) => {
    st.days[todayKey()] = { date: todayKey(), stops: [{ id: 'st_code', ...stop, status: 'pending', counts: {}, logNote: '' }], phaseTimes: {} };
  });
  Store.update((st) => {
    const saved = st.days[todayKey()].stops[0];
    saved.notes = 'Access: Front desk. Gate 9';
  });
  await Store.flush();
  Store.lockSession();
  await Store.unlockWithPassphrase('culligan-pass');
  const reloaded = Store.getDay(todayKey()).stops[0];
  assert.deepEqual(reloaded.productCodes, ['01234']);
  assert.equal(structuredStopNotesHtml(reloaded, { esc: (v) => String(v) }).includes('01234'), false);
  Store.logStopResult(todayKey(), 'st_code', { status: 'done', counts: {}, logNote: 'left at desk' });
  const hist = Store.get().history.find((h) => h.stopId === 'st_code');
  assert.equal(hist.notes, 'left at desk');
  const merged = finalizeClientManifestStops([
    { ...reloaded, notes: '01234 left at dock' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Products: 01234', productCodes: ['01234'] }
  ], Store.get().profile)[0];
  const mergedHtml = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(merged.mergedNoteGroups[0].productCodes.filter((code) => String(code).startsWith('01234')).length, 1);
  assert.equal(mergedHtml.split('01234').length - 1, 2);
  const access = (mergedHtml.match(/stop-note-access[\s\S]*?<\/div>/) || [''])[0];
  assert.equal(access.includes('01234'), false);
  assert.equal(access.includes('left at dock'), true);
});

await check('blank-account T repeats stay separate and oversized account groups stay unmerged', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const culligan = { clientPreset: 'culligan' };
  const blank = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '', customerName: 'Acme', address: '10 Sample Rd', notes: 'Acme note' },
    { stopNumber: 'T3', accountNumber: '', customerName: 'Other Co', address: '90 Other Rd', notes: 'Other note' }
  ], culligan);
  assert.equal(blank.length, 2);
  assert.equal(blank.some((stop) => stop.customerName === 'Acme'), true);
  assert.equal(blank.some((stop) => stop.customerName === 'Other Co'), true);
  const splitT = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'North', address: '10 North Rd', notes: 'north' },
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'South', address: '90 South Rd', notes: 'south' }
  ], culligan);
  assert.equal(splitT.length, 2);
  const big = Array.from({ length: 17 }, (_, i) => ({
    stopNumber: 'T' + (i + 1),
    accountNumber: '00120021',
    customerName: 'Sample Market',
    address: '10 Sample Rd',
    notes: 'note ' + (i + 1)
  }));
  const oversized = finalizeClientManifestStops(big, culligan);
  assert.equal(oversized.length, 17);
  assert.equal(oversized.every((stop) => !stop.mergedNoteGroups), true);
});

await check('scan review warns only for account groups that will not merge, including leading-zero matches', async () => {
  const { flagScanReviewRows } = await import('../src/scanMapping.js');
  const culligan = { clientPreset: 'culligan' };
  const mergeable = flagScanReviewRows([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd' }
  ], [], culligan);
  assert.equal(mergeable.some((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), false);
  const split = flagScanReviewRows([
    { stopNumber: 'T4', accountNumber: '00128456', customerName: 'North', address: '10 North Rd' },
    { stopNumber: 'T9', accountNumber: '128456', customerName: 'South', address: '90 South Rd' }
  ], [], culligan);
  assert.equal(split.every((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), true);
  const edited = flagScanReviewRows([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd' },
    { stopNumber: 'T7', accountNumber: '00999999', customerName: 'Sample Market', address: '10 Sample Rd' }
  ], [], culligan);
  assert.equal(edited.some((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), false);
  const noT = flagScanReviewRows([
    { stopNumber: '', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd' }
  ], [], culligan);
  assert.equal(noT.every((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), true);
  const oversized = flagScanReviewRows(Array.from({ length: 17 }, (_, i) => ({
    stopNumber: 'T' + (i + 1), accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd'
  })), [], culligan);
  assert.equal(oversized.length, 17);
  assert.equal(oversized.every((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), true);
  const typed = flagScanReviewRows([
    { stopNumber: 'T3', accountNumber: '0012', customerName: 'Sample Market', address: '10 Sample Rd' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd' }
  ], [], culligan, { dedupe: false });
  assert.equal(typed.length, 2);
  const generic = flagScanReviewRows([
    { accountNumber: '00128456', customerName: 'North', address: '10 North Rd' },
    { accountNumber: '128456', customerName: 'South', address: '90 South Rd' }
  ], [], { clientPreset: '' });
  assert.equal(generic.some((row) => row.flags.some((flag) => flag.type === 'duplicate-account')), false);
});

await check('product-code filtering clears only five-digit account matches and keeps printed quantities', async () => {
  const { normalizeScannedStop } = await import('../src/scanMapping.js');
  const kept = normalizeScannedStop({ stopNumber: 'T3', accountNumber: '00120021', notes: '', productCodes: ['00120021', '01234 x2'] });
  assert.equal(kept.accountNumber, '00120021');
  assert.deepEqual(kept.productCodes, ['01234 x2']);
  const cleared = normalizeScannedStop({ stopNumber: 'T3', accountNumber: '01234', notes: '', productCodes: ['01234 x2'] });
  assert.equal(cleared.accountNumber, '');
  assert.deepEqual(cleared.productCodes, ['01234 x2']);
});

await check('clearing merged notes sticks across normalize', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { applyMergedNotesEdit, normalizeMergedStopFields } = await import('../src/accountMerge.js');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Front desk' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Access: Side door' }
  ], { clientPreset: 'culligan' })[0];
  applyMergedNotesEdit(merged, '');
  normalizeMergedStopFields(merged);
  assert.equal(merged.notes, '');
  assert.equal(merged.mergedNotesPlain, true);
  assert.deepEqual(merged.mergedStopNumbers, ['T3', 'T7']);
});

await check('Culligan merge reads Codes lists without a colon and keeps them under Products', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Codes 01234, 05678' },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: 'Codes 01234' }
  ], { clientPreset: 'culligan' })[0];
  const html = structuredStopNotesHtml(merged, { esc: (v) => String(v) }).replace(/data-raw-notes="[^"]*"/g, '');
  assert.equal(html.includes('T3: 01234, 05678'), true);
  assert.equal(html.includes('Codes 01234'), false);
  assert.equal(html.includes('stop-note-access'), false);
});

await check('Live Voice keeps merged notes longer than 500 characters', async () => {
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { dispatchLiveVoiceTool, createLiveVoiceToolContext } = await import('../src/liveVoice.js');
  await signInCulligan('culligan-voice-notes');
  const longA = 'Access: Front desk. ' + 'A'.repeat(420);
  const longB = 'Access: Side door. ' + 'B'.repeat(420);
  const merged = finalizeClientManifestStops([
    { stopNumber: 'T3', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: longA },
    { stopNumber: 'T7', accountNumber: '00120021', customerName: 'Sample Market', address: '10 Sample Rd', notes: longB }
  ], Store.get().profile)[0];
  assert.equal(merged.notes.length > 500, true);
  Store.update((st) => {
    st.days[todayKey()] = { date: todayKey(), stops: [{ id: 'st_voice_merge', ...merged, status: 'pending', counts: {}, logNote: '' }], phaseTimes: {} };
  });
  const ctx = createLiveVoiceToolContext({ store: Store, date: todayKey(), undoStack: [] });
  const result = dispatchLiveVoiceTool('append_stop_note', { stopId: 'st_voice_merge', mode: 'append', note: 'Gate 12' }, ctx);
  assert.equal(result.ok, true);
  const saved = Store.getDay(todayKey()).stops[0];
  assert.equal(saved.notes.length > 500, true);
  assert.equal(saved.notes.includes('Gate 12'), true);
  assert.equal(saved.notes.includes('BBBB'), true);
});

await check('route file validator accepts a valid synthetic file and rejects bad kind, version, size, and types', async () => {
  const {
    validateRouteFileText,
    ROUTE_FILE_MAX_BYTES,
    ROUTE_FILE_MAX_STOPS,
    mapRouteFileStopToScan
  } = await import('../src/routeFile.js');
  const { sampleRouteFile, sampleStop, FIXTURE_DATE } = await import('./fixtures/syntheticRouteFile.mjs');
  const valid = validateRouteFileText('\uFEFF' + JSON.stringify(sampleRouteFile()));
  assert.equal(valid.ok, true);
  assert.equal(valid.date, FIXTURE_DATE);
  assert.equal(valid.stops[0].account, '99001001');
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ kind: 'other' }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ version: 2 }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify([sampleStop()])).ok, false);
  assert.equal(validateRouteFileText('{', { byteLength: 1 }).error, 'bad-file');
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile()), { byteLength: ROUTE_FILE_MAX_BYTES + 1 }).error, 'too-large');
  const tooMany = sampleRouteFile({
    stops: Array.from({ length: ROUTE_FILE_MAX_STOPS + 1 }, (_, i) => sampleStop({ t: 'T' + ((i % 27) + 1), account: '99002' + String(i).padStart(3, '0') }))
  });
  assert.equal(validateRouteFileText(JSON.stringify(tooMany)).error, 'too-large');
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ notes: 'N'.repeat(501) })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ name: 'N'.repeat(161) })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ account: 99001001 })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ t: 1 })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ zip: 0 })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ products: [{ code: 1234, qty: 1 }] })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ t: 'TO' })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ t: 'T0' })] }))).ok, true);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ t: 'T' })] }))).ok, true);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ date: '2026-02-31' }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [] }))).error, 'no-stops');
  const noNotes = sampleStop();
  delete noNotes.notes;
  delete noNotes.products;
  const optional = validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [noNotes] })));
  assert.equal(optional.ok, true);
  assert.equal(optional.stops[0].notes, '');
  assert.deepEqual(optional.stops[0].products, []);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ notes: 12 })] }))).ok, false);
  assert.equal(validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [sampleStop({ products: '01234' })] }))).ok, false);
  const typed = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ t: 'T12', account: 99001999 })]
  })));
  assert.equal(typed.detail.field, 'account');
  assert.equal(typed.detail.reason, 'must be a string');
  assert.equal(typed.detail.t, 'T12');
  assert.equal(JSON.stringify(typed.detail).includes('99001999'), false);
  const proto = JSON.parse(JSON.stringify(sampleRouteFile()));
  proto.__proto__ = { polluted: true };
  proto.stops[0].__proto__ = { hacked: true };
  proto.stops[0].constructor = { prototype: { x: 1 } };
  const protoResult = validateRouteFileText(JSON.stringify(proto));
  assert.equal(protoResult.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(protoResult.stops[0], 'polluted'), false);
  const mapped = mapRouteFileStopToScan(protoResult.stops[0]);
  assert.equal(mapped.accountNumber, '99001001');
  assert.equal(mapped.stopNumber, 'T1');
});

await check('route file bad pins drop without failing, duplicate T stays, and HTML stays escaped', async () => {
  const { validateRouteFileText, mapRouteFileStopToScan } = await import('../src/routeFile.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { structuredStopNotesHtml } = await import('../src/stopNotes.js');
  const { formatStopDisplay } = await import('../src/profile.js');
  const { sampleRouteFile, sampleStop } = await import('./fixtures/syntheticRouteFile.mjs');
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const lone = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ lat: 20.1 })]
  })));
  assert.equal(lone.ok, true);
  assert.equal(lone.stops[0].hasPin, false);
  assert.equal(lone.summary.badPinsDropped, 1);
  const zero = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ lat: 0, lng: 0 })]
  })));
  assert.equal(zero.ok, true);
  assert.equal(zero.stops[0].hasPin, false);
  const ranged = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ lat: 120, lng: -20 })]
  })));
  assert.equal(ranged.ok, true);
  assert.equal(ranged.summary.badPinsDropped, 1);
  const dupT = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [
      sampleStop({ t: 'T3', account: '99001003', name: 'Sample Cafe' }),
      sampleStop({ t: 'T3', account: '99001004', name: 'Sample Gym', street: '9 PINE ST' })
    ]
  })));
  assert.equal(dupT.ok, true);
  const kept = finalizeClientManifestStops(dupT.stops.map(mapRouteFileStopToScan), { clientPreset: 'culligan' });
  assert.equal(kept.length, 2);
  const xssStop = sampleStop({
    name: 'Sample <script>alert(1)</script>',
    notes: 'Access: "><img onerror=alert(1)>'
  });
  const xss = validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [xssStop] })));
  const imported = finalizeClientManifestStops(xss.stops.map(mapRouteFileStopToScan), { clientPreset: 'culligan' })[0];
  const html = '<div>' + esc(formatStopDisplay(imported)) + structuredStopNotesHtml(imported, { esc }) + '</div>';
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('&lt;img'), true);
});

await check('route file import uses the scan path, merges, pins, and never calls fetch', async () => {
  const { validateRouteFileText, mapRouteFileStopToScan } = await import('../src/routeFile.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { applySavedPinToStop, applyPinToTarget, hasCustomPin } = await import('../src/locationPin.js');
  const { optimizeRoadRoute } = await import('../src/optimize.js');
  const {
    sampleRouteFile,
    sampleStop,
    scanShapeFromSample,
    twentySevenStopRoute,
    FIXTURE_DATE
  } = await import('./fixtures/syntheticRouteFile.mjs');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network disabled during route-file import'); };
  try {
    const culligan = { clientPreset: 'culligan', clientName: 'Sample Client' };
    const pair = [
      sampleStop({ t: 'T3', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD', notes: 'Products: 01234', products: [{ code: '01234', qty: 1 }] }),
      sampleStop({ t: 'T7', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD', notes: 'Products: 04567', products: [{ code: '04567', qty: 1 }], per: 2 })
    ];
    const fromJson = finalizeClientManifestStops(
      validateRouteFileText(JSON.stringify(sampleRouteFile({ date: FIXTURE_DATE, stops: pair }))).stops.map(mapRouteFileStopToScan),
      culligan
    );
    const fromScan = finalizeClientManifestStops(pair.map(scanShapeFromSample), culligan);
    assert.equal(fromJson.length, 1);
    assert.equal(fromScan.length, 1);
    assert.equal(fromJson[0].stopNumber, fromScan[0].stopNumber);
    assert.equal(fromJson[0].accountNumber, fromScan[0].accountNumber);
    assert.equal(fromJson[0].address, fromScan[0].address);
    assert.equal(fromJson[0].notes, fromScan[0].notes);
    assert.deepEqual(fromJson[0].mergedStopNumbers, fromScan[0].mergedStopNumbers);
    const noQtyPair = [
      sampleStop({ t: 'T3', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD', products: [{ code: '12180' }] }),
      sampleStop({ t: 'T7', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD', products: [{ code: '04567' }] })
    ];
    const noQtyFile = finalizeClientManifestStops(
      validateRouteFileText(JSON.stringify(sampleRouteFile({ date: FIXTURE_DATE, stops: noQtyPair }))).stops.map(mapRouteFileStopToScan),
      culligan
    );
    const noQtyScan = finalizeClientManifestStops(noQtyPair.map(scanShapeFromSample), culligan);
    assert.equal(noQtyFile.length, 1);
    assert.deepEqual(noQtyFile[0].tags, noQtyScan[0].tags);
    assert.equal((noQtyFile[0].tags || []).includes('12180'), true);
    assert.equal((noQtyFile[0].tags || []).some((tag) => /12180\s+x/i.test(tag)), false);
    const dropped = finalizeClientManifestStops(
      validateRouteFileText(JSON.stringify(sampleRouteFile({
        stops: [
          sampleStop({ t: 'T0', account: '99001009', name: 'Skip Stop' }),
          sampleStop({ t: 'T', account: '99001008', name: 'Bare Stop' }),
          sampleStop({ t: 'T4', account: '99001004', per: 2 })
        ]
      }))).stops.map(mapRouteFileStopToScan),
      culligan
    );
    assert.equal(dropped.some((s) => s.stopNumber === 'T0' || s.stopNumber === 'T'), false);
    assert.equal(dropped.some((s) => s.customerName === 'Skip Stop' || s.customerName === 'Bare Stop'), false);
    const generic = finalizeClientManifestStops(pair.map(mapRouteFileStopToScan), { clientName: 'Culligan', isTestProfile: true });
    assert.equal(generic.length, 2);

    const pinned = mapRouteFileStopToScan(validateRouteFileText(JSON.stringify(sampleRouteFile({
      stops: [sampleStop({ lat: 20.25, lng: -20.25 })]
    }))).stops[0]);
    const dayStop = applySavedPinToStop({ ...pinned, pinSet: false, hasCustomPin: false }, {});
    if (!hasCustomPin(dayStop)) applyPinToTarget(dayStop, { lat: pinned.lat, lng: pinned.lng });
    assert.equal(hasCustomPin(dayStop), true);
    assert.equal(dayStop.lat, 20.25);
    const savedWins = applySavedPinToStop(
      { ...pinned, stopNumber: 'T1', code: 'T1', pinSet: false, hasCustomPin: false },
      { 'acct:t1': { lat: 21.5, lng: -21.5 } }
    );
    assert.equal(savedWins.lat, 21.5);
    assert.equal(savedWins.lng, -21.5);

    const twentySeven = validateRouteFileText(JSON.stringify(twentySevenStopRoute()));
    assert.equal(twentySeven.ok, true);
    assert.equal(twentySeven.stops.length, 27);
    const imported27 = finalizeClientManifestStops(twentySeven.stops.map(mapRouteFileStopToScan), culligan);
    assert.equal(imported27.length, 25);
    assert.equal(imported27.every((s) => !s.status || s.status === 'pending'), true);

    const located = imported27.filter((s) => s.lat != null && s.lng != null).map((s, i) => ({
      ...s,
      id: 'st_' + i,
      status: 'pending',
      pinSet: true,
      hasCustomPin: true
    }));
    if (located.length >= 2) {
      const result = await optimizeRoadRoute(located, { lat: 20, lng: -20 }, { lat: 20, lng: -20 }, {
        fetchImpl: () => { throw new Error('network disabled during route-file import'); }
      });
      assert.equal(Array.isArray(result.stops), true);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await check('route file CLI prints counts only and uses exit codes', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { sampleRouteFile, twentySevenStopRoute } = await import('./fixtures/syntheticRouteFile.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-route-'));
  const good = path.join(dir, 'good.json');
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(good, JSON.stringify(twentySevenStopRoute()));
  fs.writeFileSync(bad, JSON.stringify(sampleRouteFile({ kind: 'nope' })));
  const ok = spawnSync(process.execPath, ['tools/validate-route-file.mjs', good], { encoding: 'utf8' });
  const fail = spawnSync(process.execPath, ['tools/validate-route-file.mjs', bad], { encoding: 'utf8' });
  const typedPath = path.join(dir, 'typed.json');
  const typedStops = twentySevenStopRoute();
  typedStops.stops[6] = { ...typedStops.stops[6], t: 'T12', account: 'SECRET-ACCOUNT-VALUE' };
  fs.writeFileSync(typedPath, JSON.stringify(typedStops));
  const typed = spawnSync(process.execPath, ['tools/validate-route-file.mjs', typedPath], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(ok.status, 0);
  assert.equal(fail.status === 0, false);
  assert.equal(typed.status === 0, false);
  assert.match(ok.stdout, /stops: 27/);
  assert.match(ok.stdout, /importable: 25/);
  assert.match(ok.stdout, /mergesExpected: 2/);
  assert.match(ok.stdout, /tNumbers: /);
  assert.equal(/Sample Stop|SAMPLETOWN|MAIN ST|Side door|Dock /.test(ok.stdout), false);
  assert.equal(/Sample Stop|SAMPLETOWN|MAIN ST/.test(fail.stdout), false);
  assert.match(fail.stdout, /valid: no/);
  assert.match(typed.stdout, /error: bad-file/);
  assert.match(typed.stdout, /stop: 7 \(T12\)/);
  assert.match(typed.stdout, /field: account/);
  assert.match(typed.stdout, /reason: must be a string of digits/);
  assert.equal(typed.stdout.includes('SECRET-ACCOUNT-VALUE'), false);
  assert.equal(typed.stdout.includes('Sample Stop'), false);
  const { routeFileReplaceBlockedText, routeFileImportedText, ROUTE_FILE_FINISHED_HINT } = await import('../src/uiCopy.js');
  assert.equal(
    routeFileReplaceBlockedText(1, 'Thu, Dec 31'),
    'Thu, Dec 31 already has 1 finished stop, so this route can\'t replace it. Import it to another day, or keep this day\'s stops.'
  );
  assert.equal(routeFileImportedText(1, 1), 'Imported 1 stop. 1 same-account stop combined.');
  assert.equal(ROUTE_FILE_FINISHED_HINT, 'This day\'s finished stops can\'t be replaced.');
});

await check('route file summary counts importable stops after Culligan drops and merges', async () => {
  const { validateRouteFileText } = await import('../src/routeFile.js');
  const { sampleRouteFile, sampleStop } = await import('./fixtures/syntheticRouteFile.mjs');
  const result = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [
      sampleStop({ t: 'T3', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD' }),
      sampleStop({ t: 'T1', account: '99001001', name: 'Sample Bakery', street: '120 OAK ST' }),
      sampleStop({ t: 'T2', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD' }),
      sampleStop({ t: 'T0', account: '99001009', name: 'Skip Stop', street: '1 SAMPLE ST' }),
      sampleStop({ t: 'T', account: '99001008', name: 'Bare Stop', street: '2 SAMPLE ST' })
    ]
  })));
  assert.equal(result.ok, true);
  assert.equal(result.summary.stops, 5);
  assert.equal(result.summary.importable, 2);
});

await check('route file import matches the scan path for merge and Per >= 2 flags', async () => {
  const { validateRouteFileText, mapRouteFileStopToScan } = await import('../src/routeFile.js');
  const { finalizeClientManifestStops, prepareClientManifestStops } = await import('../src/scanMapping.js');
  const { flaggedPastDueStops, defaultPastDueReviewSettings } = await import('../src/stopNotes.js');
  const { sampleRouteFile, sampleStop, scanShapeFromSample } = await import('./fixtures/syntheticRouteFile.mjs');
  const culligan = { clientPreset: 'culligan', clientName: 'Sample Client' };
  const rows = [
    sampleStop({ t: 'T3', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD', per: 1, notes: 'Front desk', lat: 20.1, lng: -20.1, products: [{ code: '01234', qty: 1 }, { code: '12180' }] }),
    sampleStop({ t: 'T7', account: '99001003', name: 'Sample Market', street: '10 SAMPLE RD', per: 3, notes: 'Side door', products: [{ code: '04567', qty: 0 }] }),
    sampleStop({ t: 'T4', account: '99001004', name: 'Sample Cafe', street: '9 PINE ST', per: 2, products: [{ code: '01234', qty: 1 }] })
  ];
  const fromFile = finalizeClientManifestStops(
    validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: rows }))).stops.map(mapRouteFileStopToScan),
    culligan
  );
  const fromScan = finalizeClientManifestStops(
    prepareClientManifestStops(rows.map(scanShapeFromSample), culligan),
    culligan
  );
  const strip = (stop) => {
    const copy = { ...stop };
    delete copy.id;
    delete copy.statusAt;
    delete copy.pinSource;
    delete copy.historyId;
    return copy;
  };
  assert.equal(fromFile.length, fromScan.length);
  assert.deepEqual(fromFile.map(strip), fromScan.map(strip));
  const review = defaultPastDueReviewSettings(culligan);
  assert.deepEqual(
    flaggedPastDueStops(fromFile, review, culligan).map((s) => s.accountNumber),
    flaggedPastDueStops(fromScan, review, culligan).map((s) => s.accountNumber)
  );
  assert.equal(flaggedPastDueStops(fromFile, review, culligan).some((s) => s.per >= 2 || s.billingPeriod >= 2), true);
});

await check('route file pins stay route-file after reload and do not write locationPins', async () => {
  const { validateRouteFileText, mapRouteFileStopToScan } = await import('../src/routeFile.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { applySavedPinToStop, applyPinToTarget, hasCustomPin } = await import('../src/locationPin.js');
  const { sampleRouteFile, sampleStop, FIXTURE_DATE } = await import('./fixtures/syntheticRouteFile.mjs');
  await signInCulligan('culligan-route-pin');
  const pinsBefore = JSON.stringify(Store.get().settings.locationPins || {});
  const cacheBefore = JSON.stringify(Store.get().geocodeCache || {});
  const validated = validateRouteFileText(JSON.stringify(sampleRouteFile({
    date: FIXTURE_DATE,
    stops: [sampleStop({ lat: 20.25, lng: -20.25 })]
  })));
  const mapped = finalizeClientManifestStops(validated.stops.map(mapRouteFileStopToScan), Store.get().profile);
  Store.update((st) => {
    st.days[FIXTURE_DATE] = { date: FIXTURE_DATE, stops: [], phaseTimes: {} };
    for (const row of mapped) {
      const stop = applySavedPinToStop({
        id: 'st_route_pin',
        ...row,
        status: 'pending',
        counts: {},
        pinSet: false,
        hasCustomPin: false
      }, st.settings.locationPins || {});
      if (!hasCustomPin(stop) && row.lat != null && row.lng != null) {
        applyPinToTarget(stop, { lat: row.lat, lng: row.lng });
        stop.pinSource = 'route-file';
      }
      st.days[FIXTURE_DATE].stops.push(stop);
    }
  });
  await Store.flush();
  Store.lockSession();
  await Store.login('culligan-route-pin', 'culligan-pass');
  const reloaded = Store.getDay(FIXTURE_DATE).stops[0];
  assert.equal(reloaded.pinSource, 'route-file');
  assert.equal(reloaded.pinSet, true);
  assert.equal(reloaded.lat, 20.25);
  assert.equal(JSON.stringify(Store.get().settings.locationPins || {}), pinsBefore);
  assert.equal(JSON.stringify(Store.get().geocodeCache || {}), cacheBefore);
});

await check('replacing a day with the same route file does not duplicate stops', async () => {
  const { validateRouteFileText, mapRouteFileStopToScan } = await import('../src/routeFile.js');
  const { finalizeClientManifestStops } = await import('../src/scanMapping.js');
  const { twentySevenStopRoute, FIXTURE_DATE } = await import('./fixtures/syntheticRouteFile.mjs');
  await signInCulligan('culligan-route-replace');
  const mapped = finalizeClientManifestStops(
    validateRouteFileText(JSON.stringify(twentySevenStopRoute())).stops.map(mapRouteFileStopToScan),
    Store.get().profile
  );
  const writeDay = (replace) => {
    Store.update((st) => {
      if (!st.days[FIXTURE_DATE] || replace) st.days[FIXTURE_DATE] = { date: FIXTURE_DATE, stops: [], phaseTimes: {} };
      for (const row of mapped) {
        st.days[FIXTURE_DATE].stops.push({
          id: 'st_' + st.days[FIXTURE_DATE].stops.length,
          ...row,
          status: 'pending',
          counts: {}
        });
      }
    });
  };
  writeDay(true);
  const first = Store.getDay(FIXTURE_DATE).stops.map((s) => [s.stopNumber, s.accountNumber, s.address, s.notes].join('|'));
  writeDay(true);
  const second = Store.getDay(FIXTURE_DATE).stops.map((s) => [s.stopNumber, s.accountNumber, s.address, s.notes].join('|'));
  assert.equal(first.length, 25);
  assert.deepEqual(second, first);
  assert.equal(new Set(second).size, second.length);
});

await check('copying a day drops route-file pins and a later driver pin still persists', async () => {
  await signInCulligan('culligan-route-copy');
  Store.update((st) => {
    st.days['2026-12-31'] = {
      date: '2026-12-31',
      stops: [{
        id: 'st_file_pin',
        stopNumber: 'T4',
        code: 'T4',
        customerName: 'Sample Bakery',
        name: 'Sample Bakery',
        address: '120 OAK ST, SAMPLETOWN, ZZ 00000',
        notes: '',
        accountNumber: '99001004',
        status: 'attempted',
        lat: 20.25,
        lng: -20.25,
        pinSet: true,
        hasCustomPin: true,
        locationPin: { lat: 20.25, lng: -20.25 },
        pinSource: 'route-file',
        counts: {}
      }],
      phaseTimes: {}
    };
  });
  const copied = Store.carryoverStops('2027-01-02', { sourceDate: '2026-12-31' });
  assert.equal(copied.copiedCount, 1);
  const next = Store.getDay('2027-01-02').stops[0];
  assert.equal(next.pinSource === 'route-file', false);
  assert.equal(next.pinSet === true, false);
  assert.equal(next.lat, null);
  assert.equal(next.lng, null);
  Store.setStopLocationPin(next.id, 21.5, -21.5, '2027-01-02');
  await Store.flush();
  Store.lockSession();
  await Store.login('culligan-route-copy', 'culligan-pass');
  const saved = Store.getDay('2027-01-02').stops[0];
  assert.equal(saved.pinSet, true);
  assert.equal(saved.lat, 21.5);
  assert.equal(saved.pinSource === 'route-file', false);
  assert.equal(Object.keys(Store.get().settings.locationPins || {}).length > 0, true);
});

await check('paste normalizer strips BOM, zero-width, NBSP, fences, surrounding text, and CRLF', async () => {
  const {
    normalizePastedRouteText,
    validatePastedRouteText
  } = await import('../src/routeFile.js');
  const { sampleRouteFile, sampleStop } = await import('./fixtures/syntheticRouteFile.mjs');
  const json = JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ name: "Sample O'Bakery" })]
  }));
  assert.equal(normalizePastedRouteText('\uFEFF' + json), json);
  assert.equal(normalizePastedRouteText('\u200B' + json + '\u200D'), json);
  assert.equal(normalizePastedRouteText('\u00A0' + json + '\u00A0').includes('\u00A0'), false);
  assert.equal(validatePastedRouteText('\uFEFF\u200B' + json).ok, true);
  assert.equal(validatePastedRouteText('\u00A0' + json).stops[0].name, "Sample O'Bakery");
  assert.equal(validatePastedRouteText('```json\n' + json + '\n```').ok, true);
  assert.equal(validatePastedRouteText('```\n' + json + '\n```').ok, true);
  assert.equal(validatePastedRouteText('Adam says:\n\n' + json + '\nThanks').ok, true);
  assert.equal(validatePastedRouteText('\n\n  ' + json + '  \n\n').ok, true);
  assert.equal(validatePastedRouteText(json.replace(/\n/g, '\r\n')).ok, true);
  let quoteFlip = 0;
  const curlyQuoted = json.replace(/"/g, () => {
    quoteFlip += 1;
    return quoteFlip % 2 === 1 ? '\u201C' : '\u201D';
  });
  assert.equal(validatePastedRouteText(curlyQuoted).ok, true);
  const apostrophe = validatePastedRouteText(json);
  assert.equal(apostrophe.ok, true);
  assert.equal(apostrophe.stops[0].name, "Sample O'Bakery");
  const curlyInside = JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ name: 'Sample “Bakery”' })]
  }));
  const kept = validatePastedRouteText(curlyInside);
  assert.equal(kept.ok, true);
  assert.equal(kept.stops[0].name, 'Sample “Bakery”');
  assert.equal(validatePastedRouteText('').error, 'bad-file');
  assert.equal(validatePastedRouteText('   \n\n  ').error, 'bad-file');
  const broken = json.replace('"Sample O\'Bakery"', '"Sample\nO\'Bakery"');
  assert.equal(validatePastedRouteText(broken).error, 'bad-file');
  assert.equal(validatePastedRouteText(json.slice(0, 40)).error, 'bad-file');
  assert.equal(validatePastedRouteText(json + json).error, 'bad-file');
});

await check('paste size cap counts UTF-8 bytes after trimming outer whitespace', async () => {
  const { validatePastedRouteText, utf8ByteLength, ROUTE_FILE_MAX_BYTES } = await import('../src/routeFile.js');
  const { sampleRouteFile } = await import('./fixtures/syntheticRouteFile.mjs');
  const base = JSON.stringify(sampleRouteFile());
  const padTo = (text, n) => {
    const extra = n - utf8ByteLength(text);
    return text.replace('{', '{' + ' '.repeat(extra));
  };
  const exact = padTo(base, ROUTE_FILE_MAX_BYTES);
  const over = padTo(base, ROUTE_FILE_MAX_BYTES + 1);
  assert.equal(utf8ByteLength(exact), ROUTE_FILE_MAX_BYTES);
  assert.equal(utf8ByteLength(over), ROUTE_FILE_MAX_BYTES + 1);
  assert.equal(validatePastedRouteText(exact).ok, true);
  assert.equal(validatePastedRouteText('  \n' + exact + '\n  ').ok, true);
  assert.equal(validatePastedRouteText(over).error, 'too-large');
  assert.equal(validatePastedRouteText('  ' + over + '  ').error, 'too-large');
  const multi = 'é'.repeat(10);
  assert.equal(utf8ByteLength(multi) > multi.length, true);
});

await check('route file qty is optional, null means no qty, and bad qty is rejected', async () => {
  const { validateRouteFileText, mapRouteFileStopToScan, productDisplayCode } = await import('../src/routeFile.js');
  const { partitionSourceNote } = await import('../src/accountMerge.js');
  const { sampleRouteFile, sampleStop } = await import('./fixtures/syntheticRouteFile.mjs');
  const { routeFileUserError, routeFileDetailLine } = await import('../src/uiCopy.js');
  const missing = sampleStop({ products: [{ code: '12180' }] });
  const missingResult = validateRouteFileText(JSON.stringify(sampleRouteFile({ stops: [missing] })));
  assert.equal(missingResult.ok, true);
  assert.equal(missingResult.stops[0].products[0].qty, undefined);
  assert.equal(productDisplayCode(missingResult.stops[0].products[0]), '12180');
  assert.deepEqual(mapRouteFileStopToScan(missingResult.stops[0]).products, ['12180']);
  const nulled = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ products: [{ code: '12180', qty: null }] })]
  })));
  assert.equal(nulled.ok, true);
  assert.equal(productDisplayCode(nulled.stops[0].products[0]), '12180');
  const zero = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ products: [{ code: '12180', qty: 0 }] })]
  })));
  assert.equal(zero.ok, true);
  assert.equal(productDisplayCode(zero.stops[0].products[0]), '12180 x0');
  const neg = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ t: 'T12', products: [{ code: '12180', qty: -1 }] })]
  })));
  assert.equal(neg.ok, false);
  assert.equal(neg.detail.field, 'qty');
  assert.equal(neg.detail.t, 'T12');
  assert.equal(JSON.stringify(neg.detail).includes('-1'), false);
  const asString = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ t: 'T12', products: [{ code: '12180', qty: '2' }] })]
  })));
  assert.equal(asString.ok, false);
  assert.equal(asString.detail.field, 'qty');
  assert.equal(JSON.stringify(asString.detail).includes('"2"'), false);
  const empty = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ products: [{ code: '12180', qty: '' }] })]
  })));
  assert.equal(empty.ok, false);
  const typedAccount = validateRouteFileText(JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ t: 'T12', account: '99-001999' })]
  })));
  assert.equal(
    routeFileUserError(typedAccount),
    'This file isn\'t a Route Assistant route. Stop 1 (T12): account, must be a string of digits.'
  );
  assert.equal(routeFileDetailLine(typedAccount.detail).includes('99-001999'), false);
  assert.equal(routeFileUserError(validateRouteFileText('{')), 'This file isn\'t a Route Assistant route.');
  const { validatePastedRouteText } = await import('../src/routeFile.js');
  const { routePasteUserError, ROUTE_PASTE_ERROR_BAD, ROUTE_PASTE_ERROR_TOO_LARGE, ROUTE_FILE_TOO_LARGE } = await import('../src/uiCopy.js');
  assert.equal(ROUTE_PASTE_ERROR_BAD, 'This text isn\'t a Route Assistant route.');
  assert.equal(ROUTE_PASTE_ERROR_TOO_LARGE, 'This route is too large to import.');
  assert.equal(routePasteUserError(validatePastedRouteText('{not json')), 'This text isn\'t a Route Assistant route.');
  assert.equal(routePasteUserError({ ok: false, error: 'too-large' }), 'This route is too large to import.');
  assert.equal(routeFileUserError({ ok: false, error: 'too-large' }), ROUTE_FILE_TOO_LARGE);
  assert.equal(
    routePasteUserError(validatePastedRouteText(JSON.stringify(sampleRouteFile({
      stops: [sampleStop({ t: 'T12', account: '99-001999' })]
    })))),
    'This text isn\'t a Route Assistant route. Stop 1 (T12): account, must be a string of digits.'
  );
  const bare = partitionSourceNote('Products: 12180');
  assert.deepEqual(bare.productDisplay, ['12180']);
  assert.deepEqual(partitionSourceNote('Products: 12180 x2').productDisplay, ['12180 x2']);
});

await check('route push HKDF vectors stay stable and pairing checksum rejects tampering', async () => {
  const {
    deriveRoutePushKeys,
    formatPairingCode,
    parsePairingCode,
    routePushDateTag,
    pairingCodeDisplayGroups,
    ROUTE_PUSH_BAD_CHECKSUM
  } = await import('../src/routePush.js');
  const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const keys = await deriveRoutePushKeys(secret);
  assert.equal(keys.mailboxId, 'JBEe2UxAm74vjzgxzTRj-w');
  assert.equal(keys.readToken, 'S_sArVXxRtqMODNXl960pGi-OCSphLaFe-y3ALzC2PA');
  assert.equal(keys.writeToken, 'QIx7WdFzg84XLcQBxssKoTNM3ezLc45XX6xO36CqMWA');
  assert.equal(await routePushDateTag(keys.dateKey, '2026-12-31'), '1Hjc_erxsYUHEurT9bPuJ9');
  const code = await formatPairingCode(secret);
  assert.equal(code, 'RA1-AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA-riFs');
  assert.match(pairingCodeDisplayGroups(code), /RA1- AQID BAUG/);
  const parsed = await parsePairingCode(code);
  assert.equal(parsed.ok, true);
  const bad = await parsePairingCode(code.slice(0, -1) + 'A');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, ROUTE_PUSH_BAD_CHECKSUM);
  const again = await deriveRoutePushKeys(secret);
  assert.equal(again.mailboxId, keys.mailboxId);
  assert.equal(again.readHash, keys.readHash);
});

await check('pairing codes round-trip 5000 secrets including grouped copy and dash checksums', async () => {
  const {
    generateRoutePushSecret,
    formatPairingCode,
    parsePairingCode,
    pairingCodeDisplayGroups,
    pairingChecksum
  } = await import('../src/routePush.js');
  const dashFixtures = [];
  for (let i = 0; i < 5000; i++) {
    const secret = generateRoutePushSecret();
    const code = await formatPairingCode(secret);
    const raw = await parsePairingCode(code);
    assert.equal(raw.ok, true);
    assert.equal(Buffer.from(raw.secret).equals(Buffer.from(secret)), true);
    const grouped = pairingCodeDisplayGroups(code);
    const spaced = await parsePairingCode(grouped);
    assert.equal(spaced.ok, true);
    const broken = await parsePairingCode(grouped.replace(/ /g, '\n'));
    assert.equal(broken.ok, true);
    const checksum = await pairingChecksum(secret);
    if (checksum.includes('-') && dashFixtures.length < 3) dashFixtures.push({ secret, code, checksum });
  }
  assert.equal(dashFixtures.length >= 1, true);
  for (const fixture of dashFixtures) {
    assert.match(fixture.checksum, /-/);
    const parsed = await parsePairingCode(fixture.code);
    assert.equal(parsed.ok, true);
    const grouped = await parsePairingCode(pairingCodeDisplayGroups(fixture.code));
    assert.equal(grouped.ok, true);
  }
  const fs = await import('node:fs');
  const tool = fs.readFileSync(new URL('../tools/push-route.mjs', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(tool, /parsePairingCode/);
  assert.match(app, /formatPairingCode/);
});

await check('route push tool encrypt round-trips through app decrypt and rejects tampering', async () => {
  const {
    deriveRoutePushKeys,
    encryptRoutePushMessage,
    decryptRoutePushMessage,
    inspectPushPlaintext,
    findDateForTag
  } = await import('../src/routePush.js');
  const { validateRouteFileObject } = await import('../src/routeFile.js');
  const { sampleRouteFile } = await import('./fixtures/syntheticRouteFile.mjs');
  const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 3);
  const keys = await deriveRoutePushKeys(secret);
  const route = sampleRouteFile();
  const encrypted = await encryptRoutePushMessage({
    keys,
    date: route.date,
    route,
    createdAt: Date.now(),
    msgId: 'AAAAAAAAAAAAAAAAAAAAAA'
  });
  const found = await findDateForTag(keys.dateKey, encrypted.dateTag, { today: route.date });
  assert.equal(found, route.date);
  const plain = await decryptRoutePushMessage({
    keys,
    mailboxId: keys.mailboxId,
    date: route.date,
    iv: encrypted.body.iv,
    ct: encrypted.body.ct
  });
  const inspected = inspectPushPlaintext(plain, { expectedDate: route.date, importedMsgIds: [] });
  assert.equal(inspected.ok, true);
  assert.equal(validateRouteFileObject(inspected.route).ok, true);

  const other = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 9));
  await assert.rejects(() => decryptRoutePushMessage({
    keys: other,
    mailboxId: keys.mailboxId,
    date: route.date,
    iv: encrypted.body.iv,
    ct: encrypted.body.ct
  }));
  const tampered = encrypted.body.ct.slice(0, -2) + 'AA';
  await assert.rejects(() => decryptRoutePushMessage({
    keys,
    mailboxId: keys.mailboxId,
    date: route.date,
    iv: encrypted.body.iv,
    ct: tampered
  }));
  await assert.rejects(() => decryptRoutePushMessage({
    keys,
    mailboxId: keys.mailboxId,
    date: '2026-12-30',
    iv: encrypted.body.iv,
    ct: encrypted.body.ct
  }));
  await assert.rejects(() => decryptRoutePushMessage({
    keys,
    mailboxId: other.mailboxId,
    date: route.date,
    iv: encrypted.body.iv,
    ct: encrypted.body.ct
  }));
  const stillFresh = inspectPushPlaintext({ ...plain, createdAt: Date.now() - 25 * 60 * 60 * 1000 }, { expectedDate: route.date });
  assert.equal(stillFresh.ok, true);
  const stale = inspectPushPlaintext({ ...plain, createdAt: Date.now() - 73 * 60 * 60 * 1000 }, { expectedDate: route.date });
  assert.equal(stale.ok, false);
  const future = inspectPushPlaintext({ ...plain, createdAt: Date.now() + 10 * 60 * 1000 }, { expectedDate: route.date });
  assert.equal(future.ok, false);
  assert.equal(future.reason, 'future');
  const { pushOpenFailureShouldAck, pushOpenFailureNeedsBanner } = await import('../src/routePush.js');
  assert.equal(pushOpenFailureNeedsBanner('future'), false);
  assert.equal(pushOpenFailureShouldAck('future'), false);
  assert.equal(pushOpenFailureShouldAck('stale'), true);
  const replay = inspectPushPlaintext(plain, { expectedDate: route.date, importedMsgIds: [plain.msgId] });
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'replay');
  assert.equal(pushOpenFailureNeedsBanner('replay'), false);
  assert.equal(pushOpenFailureNeedsBanner('stale'), true);
  assert.equal(pushOpenFailureNeedsBanner('validation'), true);
});

await check('route push secret stays in the encrypted store and out of exports', async () => {
  const { stripRoutePushFromState, bytesToBase64Url } = await import('../src/routePush.js');
  await signInCulligan('culligan-route-push');
  const secret = bytesToBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
  Store.update((st) => {
    st.settings.routePush = { secret, pairedAt: '2026-12-31', importedMsgIds: ['abc'] };
  });
  await Store.flush();
  const raw = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    raw.push(key + '=' + localStorage.getItem(key));
  }
  const blob = raw.join('\n');
  assert.equal(blob.includes(secret), false);
  assert.equal(Store.get().settings.routePush.secret, secret);
  const exported = Store.exportJson();
  assert.equal(exported.includes(secret), false);
  const backup = await Store.exportEncryptedBackup('backup-pass');
  const { decryptBackup } = await import('../src/crypto.js');
  const decoded = await decryptBackup(JSON.parse(backup), 'backup-pass');
  assert.equal(JSON.stringify(decoded).includes(secret), false);
  const stripped = stripRoutePushFromState(Store.get());
  assert.equal(stripped.settings.routePush, undefined);
  Store.lockSession();
  assert.equal(Store.get().settings.routePush.secret, '');
});

await check('route push tool prints counts and status without field values', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { sampleRouteFile, sampleStop } = await import('./fixtures/syntheticRouteFile.mjs');
  const { formatPairingCode } = await import('../src/routePush.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-push-'));
  const routePath = path.join(dir, 'route.json');
  const pairingPath = path.join(dir, '.push-pairing');
  const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  fs.writeFileSync(pairingPath, await formatPairingCode(secret), { mode: 0o600 });
  fs.writeFileSync(routePath, JSON.stringify(sampleRouteFile({
    stops: [sampleStop({ name: 'Secret Bakery Name', account: '99001999' })]
  })));
  const badPair = path.join(dir, 'bad-pairing');
  fs.writeFileSync(badPair, 'RA1-AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA-AAAA');
  const bad = spawnSync(process.execPath, ['tools/push-route.mjs', routePath, '--pairing', badPair], { encoding: 'utf8' });
  assert.equal(bad.status === 0, false);
  assert.match(bad.stdout, /Pairing code checksum is invalid/);
  assert.equal(bad.stdout.includes('Secret Bakery Name'), false);
  const typed = sampleRouteFile({ stops: [sampleStop({ account: 'SECRET-ACCOUNT-VALUE' })] });
  const badRoute = path.join(dir, 'bad-route.json');
  fs.writeFileSync(badRoute, JSON.stringify(typed));
  const rejected = spawnSync(process.execPath, ['tools/push-route.mjs', badRoute, '--pairing', pairingPath], { encoding: 'utf8' });
  assert.equal(rejected.status === 0, false);
  assert.equal(rejected.stdout.includes('SECRET-ACCOUNT-VALUE'), false);
  assert.equal(rejected.stdout.includes('Secret Bakery Name'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

await check('route push copy and cache shell include the new modules', async () => {
  const fs = await import('node:fs');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const tool = fs.readFileSync(new URL('../tools/push-route.mjs', import.meta.url), 'utf8');
  const docs = fs.readFileSync(new URL('../docs/route-push.md', import.meta.url), 'utf8');
  assert.match(sw, /route-assistant-app-v2\.12\.9/);
  assert.match(sw, /src\/routePush\.js/);
  assert.match(sw, /src\/routePushApp\.js/);
  assert.match(app, /function clearSessionBuffers\(\) \{[\s\S]*dropRoutePushMemory\(\)/);
  assert.match(app, /Not set up|ROUTE_PUSH_NOT_SET_UP/);
  assert.match(app, /function addStops\(list, replace, \{ filePins = false, date = selectedDate \} = \{\}\)/);
  assert.match(app, /Store\.getDay\(targetDate, true\)/);
  assert.equal(app.includes('writeImportedStopsToDate'), false);
  assert.match(app, /dayHasFinishedStops\(dayStops\)/);
  assert.match(tool, /\/workspace\/route-push\/pairing\.key/);
  assert.match(docs, /\/workspace\/route-push\/pairing\.key/);
  assert.match(docs, /wipe-culligan/);
  assert.match(docs, /7-day routes sweep/);
});

await check('route push Denver expiry helpers and dismissed prune stay consistent', async () => {
  const {
    denverEndOfDateMs,
    routeDateIsOverInDenver,
    routeDateEndsMoreThan72h,
    pruneDismissedPushIds,
    rememberDismissedPushId,
    clampRoutePushExpiresAt
  } = await import('../src/routePush.js');
  const end = denverEndOfDateMs('2026-12-31');
  assert.equal(new Date(end).toISOString(), '2027-01-01T07:00:00.000Z');
  assert.equal(routeDateIsOverInDenver('2026-12-30', Date.parse('2026-12-31T12:00:00Z')), true);
  assert.equal(routeDateIsOverInDenver('2026-12-31', Date.parse('2026-12-31T12:00:00Z')), false);
  assert.equal(routeDateEndsMoreThan72h('2027-01-10', Date.parse('2026-12-31T12:00:00Z')), true);
  assert.equal(clampRoutePushExpiresAt(end + 100000, 1000), 1000 + 72 * 60 * 60 * 1000);
  const kept = rememberDismissedPushId([], 'AAAAAAAAAAAAAAAAAAAAAA', '2026-12-31', Date.parse('2026-12-31T12:00:00Z'));
  assert.equal(kept.length, 1);
  assert.equal(pruneDismissedPushIds(kept, end + 1).length, 0);
});

await check('route push tool refuses past and far route dates with fixed messages', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { sampleRouteFile } = await import('./fixtures/syntheticRouteFile.mjs');
  const { formatPairingCode, ROUTE_PUSH_DATE_OVER, ROUTE_PUSH_DATE_TOO_FAR } = await import('../src/routePush.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-push-date-'));
  const pairingPath = path.join(dir, 'pairing.key');
  fs.writeFileSync(pairingPath, await formatPairingCode(Uint8Array.from({ length: 32 }, (_, i) => i + 1)), { mode: 0o600 });
  const pastPath = path.join(dir, 'past.json');
  fs.writeFileSync(pastPath, JSON.stringify(sampleRouteFile({ date: '2020-01-01' })));
  const past = spawnSync(process.execPath, ['tools/push-route.mjs', pastPath, '--pairing', pairingPath], { encoding: 'utf8' });
  assert.equal(past.status === 0, false);
  assert.equal(past.stdout.trim(), ROUTE_PUSH_DATE_OVER);
  const farPath = path.join(dir, 'far.json');
  fs.writeFileSync(farPath, JSON.stringify(sampleRouteFile({ date: '2027-06-01' })));
  const far = spawnSync(process.execPath, ['tools/push-route.mjs', farPath, '--pairing', pairingPath], { encoding: 'utf8' });
  assert.equal(far.status === 0, false);
  assert.equal(far.stdout.trim(), ROUTE_PUSH_DATE_TOO_FAR);
  if (process.platform !== 'win32') {
    fs.chmodSync(pairingPath, 0o644);
    const loose = spawnSync(process.execPath, ['tools/push-route.mjs', pastPath, '--pairing', pairingPath], { encoding: 'utf8' });
    assert.match(loose.stdout, /warning: pairing\.key should be mode 600/);
    assert.match(loose.stdout, new RegExp(ROUTE_PUSH_DATE_OVER));
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

await check('route push imported copy uses singular forms and merge suffix', async () => {
  const { routePushImportedTodayText, routePushImportedOtherText, ROUTE_PUSH_DELETE_MSG } = await import('../src/uiCopy.js');
  assert.equal(routePushImportedTodayText(1), 'Imported 1 stop from Adam.');
  assert.equal(routePushImportedOtherText(1, 'Wed, Dec 30'), 'Imported 1 stop for Wed, Dec 30.');
  assert.equal(routePushImportedTodayText(2, 1), 'Imported 2 stops from Adam. 1 same-account stop combined.');
  assert.equal(ROUTE_PUSH_DELETE_MSG, 'After Adam confirms he has it, delete the message.');
});

console.log('\n' + passed + ' unit checks passed');
