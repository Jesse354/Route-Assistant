import assert from 'node:assert/strict';
import worker, { resetMemoryGeocodeRate, resetMemoryRoutePush, resetMemoryPushRate } from '../workers/ai-proxy/src/index.js';
import { createMemoryVoiceQuotaNamespace } from '../workers/ai-proxy/src/voiceQuota.js';
import { GEOCODE_RATE_LIMIT, GEOCODE_RATE_WINDOW_MS, GeocodeRateDO } from '../workers/ai-proxy/src/geocodeRate.js';
import { RoutePushMailbox, ROUTE_PUSH_MAX_BODY_BYTES, ROUTE_PUSH_REGISTER_MAX_BODY_BYTES, ROUTE_PUSH_SLOT_MAX_MS } from '../workers/ai-proxy/src/routePushMailbox.js';
import { PUSH_RATE_LIMIT } from '../workers/ai-proxy/src/pushRate.js';

const ORIGIN = 'https://jesse354.github.io';

function req(path, { method = 'GET', body, origin = ORIGIN, headers = {} } = {}) {
  return new Request('https://route-assistant.example' + path, {
    method,
    headers: {
      Origin: origin,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
}

function voiceReq(path, token, body = {}) {
  return req(path, {
    method: 'POST',
    body,
    headers: token ? { 'X-Live-Voice-Entitlement': token } : {}
  });
}

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
  } catch (err) {
    const line = 'FAIL  ' + name;
    console.error(line);
    console.log(line);
    if (err && typeof err === 'object') {
      err.message = name + ': ' + (err.message || String(err));
    }
    throw err;
  }
  passed++;
  console.log('ok  ' + name);
}

await check('GET /health reports configured state without leaking secrets', async () => {
  const res = await worker.fetch(req('/health'), { XAI_API_KEY: '' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.configured, false);
  assert.equal(JSON.stringify(data).includes('XAI'), false);
});

await check('CORS allows localhost and rejects unknown origins', async () => {
  const local = await worker.fetch(req('/health', { origin: 'http://localhost:8080' }), {});
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8080');
  const capacitorAndroid = await worker.fetch(req('/health', { origin: 'https://localhost' }), {});
  assert.equal(capacitorAndroid.headers.get('Access-Control-Allow-Origin'), 'https://localhost');
  const capacitorIos = await worker.fetch(req('/health', { origin: 'capacitor://localhost' }), {});
  assert.equal(capacitorIos.headers.get('Access-Control-Allow-Origin'), 'capacitor://localhost');
  const androidScan = await worker.fetch(req('/api/manifest-scan', { method: 'OPTIONS', origin: 'https://localhost' }), {});
  assert.equal(androidScan.status, 204);
  assert.equal(androidScan.headers.get('Access-Control-Allow-Origin'), 'https://localhost');
  const iosScan = await worker.fetch(req('/api/manifest-scan', { method: 'OPTIONS', origin: 'capacitor://localhost' }), {});
  assert.equal(iosScan.status, 204);
  assert.equal(iosScan.headers.get('Access-Control-Allow-Origin'), 'capacitor://localhost');
  const httpLocal = await worker.fetch(req('/api/manifest-scan', { method: 'OPTIONS', origin: 'http://localhost' }), {});
  assert.equal(httpLocal.headers.get('Access-Control-Allow-Origin'), 'http://localhost');
  const blocked = await worker.fetch(req('/health', { origin: 'https://evil.example' }), {});
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), null);
  const blockedLocal = await worker.fetch(req('/health', { origin: 'https://localhost.evil.example' }), {});
  assert.equal(blockedLocal.headers.get('Access-Control-Allow-Origin'), null);
});

await check('CORS allows the GitHub Pages origin, rejects the retired Grok app origin, and rejects lookalikes', async () => {
  const origin = 'https://jesse354.github.io';
  const res = await worker.fetch(req('/health', { origin }), {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
  const preflight = await worker.fetch(req('/api/voice-parse', { method: 'OPTIONS', origin }), {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  const retired = await worker.fetch(req('/health', { origin: 'https://route-assistant.apps.grok.bot' }), {});
  assert.equal(retired.headers.get('Access-Control-Allow-Origin'), null);
  const retiredPreflight = await worker.fetch(req('/api/voice-parse', { method: 'OPTIONS', origin: 'https://route-assistant.apps.grok.bot' }), {});
  assert.equal(retiredPreflight.headers.get('Access-Control-Allow-Origin'), null);
  for (const lookalike of [
    'https://jesse354.github.io.evil.example',
    'https://evil.jesse354.github.io',
    'http://jesse354.github.io',
    'https://jesse354.github.io/'
  ]) {
    const denied = await worker.fetch(req('/health', { origin: lookalike }), {});
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null, lookalike);
  }
});

await check('health and voice-parse trim XAI_API_KEY whitespace', async () => {
  const padded = await worker.fetch(req('/health'), { XAI_API_KEY: ' \n test-key-not-real \t' });
  assert.equal(padded.status, 200);
  const paddedBody = await padded.json();
  assert.equal(paddedBody.configured, true);
  assert.equal(JSON.stringify(paddedBody).includes('test-key-not-real'), false);

  const blank = await worker.fetch(req('/health'), { XAI_API_KEY: ' \n\t ' });
  assert.equal((await blank.json()).configured, false);

  const original = globalThis.fetch;
  let sawAuth = '';
  let fetchCalls = 0;
  globalThis.fetch = async (_url, opts) => {
    fetchCalls += 1;
    sawAuth = String(opts.headers.Authorization || '');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          action: 'note', counts: {}, bottleReturns: null, logNote: 'ok', speak: 'Noted.'
        }) } }]
      })
    };
  };
  try {
    const blankVoice = await worker.fetch(req('/api/voice-parse', {
      method: 'POST',
      body: { transcript: 'note this' }
    }), { XAI_API_KEY: '\n  \t' });
    assert.equal(blankVoice.status, 503);
    assert.equal((await blankVoice.json()).code, 'UNCONFIGURED');
    assert.equal(fetchCalls, 0);

    const res = await worker.fetch(req('/api/voice-parse', {
      method: 'POST',
      body: { transcript: 'note this' }
    }), { XAI_API_KEY: ' \n test-key-not-real \r\n' });
    assert.equal(res.status, 200);
    assert.equal(sawAuth, 'Bearer test-key-not-real');
    assert.equal(JSON.stringify(await res.json()).includes('test-key-not-real'), false);
  } finally {
    globalThis.fetch = original;
  }
});

await check('unconfigured voice and manifest endpoints return 503', async () => {
  const voice = await worker.fetch(req('/api/voice-parse', { method: 'POST', body: { transcript: 'done' } }), {});
  assert.equal(voice.status, 503);
  const voiceBody = await voice.json();
  assert.equal(voiceBody.code, 'UNCONFIGURED');

  const scan = await worker.fetch(req('/api/manifest-scan', {
    method: 'POST',
    body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
  }), {});
  assert.equal(scan.status, 503);
});

await check('voice-parse forwards to xAI and returns structured JSON', async () => {
  const original = globalThis.fetch;
  let sawAuth = false;
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, 'https://api.x.ai/v1/chat/completions');
    sawAuth = String(opts.headers.Authorization || '').startsWith('Bearer ');
    const payload = JSON.parse(opts.body);
    assert.equal(payload.model, 'grok-4.3');
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          action: 'complete',
          counts: { '50lb Salt': 2 },
          bottleReturns: null,
          logNote: '',
          speak: 'Logged 2 bags of salt.'
        }) } }]
      })
    };
  };
  try {
    const res = await worker.fetch(req('/api/voice-parse', {
      method: 'POST',
      body: { transcript: 'Completed this stop, 2 bags of salt', itemTypes: [{ name: '50lb Salt' }] }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.action, 'complete');
    assert.equal(data.counts['50lb Salt'], 2);
    assert.equal(sawAuth, true);
  } finally {
    globalThis.fetch = original;
  }
});

await check('non-OK xAI status returns 502 with numeric upstreamStatus and no echoed secrets', async () => {
  const original = globalThis.fetch;
  try {
    for (const status of [401, 403, 404, 429]) {
      globalThis.fetch = async () => ({
        ok: false,
        status,
        json: async () => ({ error: 'upstream-secret-body', api_key: 'should-not-leak' })
      });
      const res = await worker.fetch(req('/api/voice-parse', {
        method: 'POST',
        body: { transcript: 'driver said gate code 1234' }
      }), { XAI_API_KEY: 'test-key-not-real' });
      assert.equal(res.status, 502);
      const data = await res.json();
      assert.equal(data.code, 'UPSTREAM');
      assert.equal(data.upstreamStatus, status);
      const raw = JSON.stringify(data);
      assert.equal(raw.includes('test-key-not-real'), false);
      assert.equal(raw.includes('upstream-secret-body'), false);
      assert.equal(raw.includes('should-not-leak'), false);
      assert.equal(raw.includes('gate code'), false);
      assert.equal(raw.includes('Authorization'), false);
    }

    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'bad key body' })
    });
    const scan = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(scan.status, 502);
    const scanBody = await scan.json();
    assert.equal(scanBody.code, 'UPSTREAM');
    assert.equal(scanBody.upstreamStatus, 401);
    assert.equal(JSON.stringify(scanBody).includes('bad key body'), false);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'not json' } }] })
    });
    const parsed = await worker.fetch(req('/api/voice-parse', {
      method: 'POST',
      body: { transcript: 'hello there' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(parsed.status, 502);
    const parsedBody = await parsed.json();
    assert.equal(parsedBody.code, 'UPSTREAM');
    assert.equal(Object.prototype.hasOwnProperty.call(parsedBody, 'upstreamStatus'), false);
  } finally {
    globalThis.fetch = original;
  }
});

await check('worker AbortController timeout returns 504', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
  try {
    const res = await worker.fetch(req('/api/voice-parse', {
      method: 'POST',
      body: { transcript: 'hello' }
    }), { XAI_API_KEY: 'test-key-not-real', XAI_TIMEOUT_MS: 40 });
    assert.equal(res.status, 504);
    const data = await res.json();
    assert.equal(data.code, 'TIMEOUT');
  } finally {
    globalThis.fetch = original;
  }
});

await check('manifest-scan rejects non-image payloads', async () => {
  const res = await worker.fetch(req('/api/manifest-scan', {
    method: 'POST',
    body: { imageDataUrl: 'not-an-image' }
  }), { XAI_API_KEY: 'test-key-not-real' });
  assert.equal(res.status, 400);
});

await check('manifest-scan uses a long vision timeout and high-detail image payload', async () => {
  const original = globalThis.fetch;
  let sawDetail = '';
  let sawMaxTokens = 0;
  globalThis.fetch = async (_url, opts) => {
    const payload = JSON.parse(opts.body);
    const image = payload.messages[1].content.find((part) => part.type === 'image_url');
    sawDetail = image && image.image_url && image.image_url.detail;
    sawMaxTokens = payload.max_tokens;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          stops: [{ stopNumber: '101', customerName: 'Test Mart', address: '10 Oak St', notes: '', products: [] }]
        }) } }]
      })
    };
  };
  try {
    const res = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      origin: 'https://localhost',
      body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://localhost');
    assert.equal(sawDetail, 'high');
    assert.equal(sawMaxTokens >= 2000, true);
    const data = await res.json();
    assert.equal(data.stops[0].stopNumber, '101');
  } finally {
    globalThis.fetch = original;
  }
});

await check('manifest-scan keeps account numbers as text and never uses them as Stop Number', async () => {
  const original = globalThis.fetch;
  let promptText = '';
  globalThis.fetch = async (_url, opts) => {
    const payload = JSON.parse(opts.body);
    promptText = JSON.stringify(payload.messages);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          stops: [
            { stopNumber: 'T14', accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', notes: '', products: [], per: 2 },
            { stopNumber: '00120002', accountNumber: '', customerName: 'Sample Cafe', address: '9 Sample Ave', notes: '', products: [], per: 150 },
            { stopNumber: '', accountNumber: 128456, customerName: 'Sample Library', address: '75 Sample St', notes: '', products: [] }
          ]
        }) } }]
      })
    };
  };
  try {
    const res = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.stops[0].accountNumber, '00128456');
    assert.equal(data.stops[0].stopNumber, 'T14');
    assert.equal(data.stops[1].accountNumber, '00120002');
    assert.equal(data.stops[1].stopNumber, '');
    assert.equal(typeof data.stops[2].accountNumber, 'string');
    assert.equal(data.stops[2].stopNumber, '');
    assert.equal(data.stops[0].per, 2);
    assert.equal(data.stops[1].per, 99);
    assert.equal(data.stops[2].per, null);
    assert.match(promptText, /accountNumber/);
    assert.match(promptText, /leading zeros/);
    assert.match(promptText, /Re-read/);
    assert.match(promptText, /\\"per\\"/);
    assert.match(promptText, /integer/);
    const heic = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: { imageDataUrl: 'data:image/heic;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(heic.status, 400);
  } finally {
    globalThis.fetch = original;
  }
});

await check('manifest-scan timeout and upstream 4xx/5xx stay distinguishable', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
  try {
    const timed = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real', XAI_VISION_TIMEOUT_MS: 40 });
    assert.equal(timed.status, 504);
    const timedBody = await timed.json();
    assert.equal(timedBody.code, 'TIMEOUT');
    assert.match(timedBody.error, /timed out/i);

    globalThis.fetch = async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: 'rate-secret' })
    });
    const rejected = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(rejected.status, 502);
    const rejectedBody = await rejected.json();
    assert.equal(rejectedBody.code, 'UPSTREAM');
    assert.equal(rejectedBody.upstreamStatus, 429);
    assert.match(rejectedBody.error, /rejected/i);
    assert.equal(JSON.stringify(rejectedBody).includes('rate-secret'), false);

    globalThis.fetch = async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'upstream-down' })
    });
    const down = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: { imageDataUrl: 'data:image/jpeg;base64,abc' }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(down.status, 502);
    const downBody = await down.json();
    assert.equal(downBody.upstreamStatus, 503);
    assert.match(downBody.error, /server error/i);
  } finally {
    globalThis.fetch = original;
  }
});

function b64url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function makeEntitlementPair() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const pemBody = btoa(String.fromCharCode(...new Uint8Array(spki)));
  const pem = '-----BEGIN PUBLIC KEY-----\n' + pemBody + '\n-----END PUBLIC KEY-----';
  return { pair, pem };
}

async function signEntitlement(privateKey, payload) {
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })));
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const data = new TextEncoder().encode(header + '.' + body);
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, data);
  return header + '.' + body + '.' + b64url(sig);
}

function voiceEnv(pem, extra = {}) {
  return {
    XAI_API_KEY: 'test-key-not-real',
    ENTITLEMENT_PUBLIC_KEY: pem,
    VOICE_QUOTA: extra.VOICE_QUOTA || createMemoryVoiceQuotaNamespace(),
    ...extra
  };
}

await check('voice session rejects missing, invalid, expired, and non-live-tier entitlements', async () => {
  const { pair, pem } = await makeEntitlementPair();
  const env = voiceEnv(pem);
  const missing = await worker.fetch(req('/voice/session', { method: 'POST', body: {} }), env);
  assert.equal(missing.status, 401);

  const bodyOnly = await worker.fetch(req('/voice/session', { method: 'POST', body: { entitlementToken: 'not-a-token' } }), env);
  assert.equal(bodyOnly.status, 401);

  const bad = await worker.fetch(voiceReq('/voice/session', 'not-a-token'), env);
  assert.equal(bad.status, 401);

  const expired = await signEntitlement(pair.privateKey, {
    clientId: 'cli_1', accountId: 'acct_1', tierId: 'tier3_light', exp: Math.floor(Date.now() / 1000) - 10
  });
  const expiredRes = await worker.fetch(voiceReq('/voice/session', expired), env);
  assert.equal(expiredRes.status, 401);
  assert.equal((await expiredRes.json()).code, 'ENTITLEMENT_EXPIRED');

  const futureNbf = await signEntitlement(pair.privateKey, {
    clientId: 'cli_1', accountId: 'acct_1', tierId: 'tier3_light',
    exp: Math.floor(Date.now() / 1000) + 600,
    nbf: Math.floor(Date.now() / 1000) + 300
  });
  const nbfRes = await worker.fetch(voiceReq('/voice/session', futureNbf), env);
  assert.equal(nbfRes.status, 401);
  assert.equal((await nbfRes.json()).code, 'ENTITLEMENT_NBF');

  const malformed = expired.split('.').slice(0, 2).join('.') + '.%%%';
  const malformedRes = await worker.fetch(voiceReq('/voice/session', malformed), env);
  assert.equal(malformedRes.status, 401);

  const tier2 = await signEntitlement(pair.privateKey, {
    clientId: 'cli_1', accountId: 'acct_1', tierId: 'tier2_ptt', exp: Math.floor(Date.now() / 1000) + 600
  });
  const tierRes = await worker.fetch(voiceReq('/voice/session', tier2), env);
  assert.equal(tierRes.status, 403);

  const noKey = await worker.fetch(voiceReq('/voice/session', expired), {
    XAI_API_KEY: 'test-key-not-real',
    VOICE_QUOTA: createMemoryVoiceQuotaNamespace()
  });
  assert.equal(noKey.status, 503);
});

await check('voice session mints a short-lived secret after upfront lease deduction', async () => {
  const { pair, pem } = await makeEntitlementPair();
  const env = voiceEnv(pem);
  const token = await signEntitlement(pair.privateKey, {
    clientId: 'cli_live', accountId: 'acct_live', sub: 'acct_live', tierId: 'tier3_light', exp: Math.floor(Date.now() / 1000) + 600
  });
  const original = globalThis.fetch;
  let sawSecretCall = false;
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, 'https://api.x.ai/v1/realtime/client_secrets');
    sawSecretCall = String(opts.headers.Authorization || '') === 'Bearer test-key-not-real';
    const payload = JSON.parse(opts.body);
    assert.equal(payload.expires_after.seconds <= 60, true);
    return {
      ok: true,
      json: async () => ({ value: 'xai-realtime-client-secret-test', expires_at: Math.floor(Date.now() / 1000) + 60 })
    };
  };
  try {
    const res = await worker.fetch(voiceReq('/voice/session', token), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.clientSecret, 'xai-realtime-client-secret-test');
    assert.equal(typeof data.leaseId, 'string');
    assert.match(data.leaseId, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(data.leaseDurationSec, 600);
    assert.equal(data.capSec, 7200);
    assert.equal(data.remainingSec, 6600);
    assert.equal(String(data.quotaPeriod).length > 0, true);
    assert.equal(JSON.stringify(data).includes('test-key-not-real'), false);
    assert.equal(sawSecretCall, true);

    const concurrent = await worker.fetch(voiceReq('/voice/session', token), env);
    assert.equal(concurrent.status, 409);
    assert.equal((await concurrent.json()).code, 'CONCURRENT_SESSION');

    const emptyEnd = await worker.fetch(voiceReq('/voice/session/end', token, { leaseId: '' }), env);
    assert.equal(emptyEnd.status, 200);
    const stillConcurrent = await worker.fetch(voiceReq('/voice/session', token), env);
    assert.equal(stillConcurrent.status, 409);

    const ended = await worker.fetch(voiceReq('/voice/session/end', token, { leaseId: data.leaseId }), env);
    assert.equal(ended.status, 200);

    const again = await worker.fetch(voiceReq('/voice/session', token), env);
    assert.equal(again.status, 200);
    const second = await again.json();
    assert.equal(second.remainingSec, 6000);
  } finally {
    globalThis.fetch = original;
  }
});

await check('VoiceQuotaDO keys cannot collide when clientId or accountId contain colons', async () => {
  const { pair, pem } = await makeEntitlementPair();
  const names = [];
  const inner = createMemoryVoiceQuotaNamespace();
  const quota = {
    idFromName(name) {
      names.push(String(name));
      return inner.idFromName(name);
    },
    get(id) { return inner.get(id); }
  };
  const env = voiceEnv(pem, { VOICE_QUOTA: quota });
  const tokenA = await signEntitlement(pair.privateKey, {
    clientId: 'cli:shared', accountId: 'acct', tierId: 'tier3_light', exp: Math.floor(Date.now() / 1000) + 600
  });
  const tokenB = await signEntitlement(pair.privateKey, {
    clientId: 'cli', accountId: 'shared:acct', tierId: 'tier3_light', exp: Math.floor(Date.now() / 1000) + 600
  });
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ value: 'xai-realtime-client-secret-test', expires_at: Math.floor(Date.now() / 1000) + 60 })
  });
  try {
    const first = await worker.fetch(voiceReq('/voice/session', tokenA), env);
    const second = await worker.fetch(voiceReq('/voice/session', tokenB), env);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(names.includes(JSON.stringify(['cli:shared', 'acct'])), true);
    assert.equal(names.includes(JSON.stringify(['cli', 'shared:acct'])), true);
    assert.equal(names.includes('cli:shared:acct'), false);
  } finally {
    globalThis.fetch = original;
  }
});

await check('voice session returns QUOTA_EXHAUSTED when remaining time is gone', async () => {
  const { pair, pem } = await makeEntitlementPair();
  const quota = createMemoryVoiceQuotaNamespace();
  const env = voiceEnv(pem, { VOICE_QUOTA: quota });
  const token = await signEntitlement(pair.privateKey, {
    clientId: 'cli_quota', accountId: 'acct_quota', tierId: 'tier3_light', exp: Math.floor(Date.now() / 1000) + 3600
  });
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ value: 'xai-realtime-client-secret-test', expires_at: Math.floor(Date.now() / 1000) + 60 })
  });
  try {
    for (let i = 0; i < 12; i++) {
      const res = await worker.fetch(voiceReq('/voice/session', token), env);
      assert.equal(res.status, 200);
      const data = await res.json();
      await worker.fetch(voiceReq('/voice/session/end', token, { leaseId: data.leaseId }), env);
    }
    const exhausted = await worker.fetch(voiceReq('/voice/session', token), env);
    assert.equal(exhausted.status === 402 || exhausted.status === 429, true);
    const body = await exhausted.json();
    assert.equal(body.code, 'QUOTA_EXHAUSTED');
    assert.equal(body.remainingSec, 0);
  } finally {
    globalThis.fetch = original;
  }
});

await check('voice session mint failure returns 502 upstreamStatus and trims the API key', async () => {
  const { pair, pem } = await makeEntitlementPair();
  const env = voiceEnv(pem, { XAI_API_KEY: ' \n test-key-not-real \n' });
  const token = await signEntitlement(pair.privateKey, {
    clientId: 'cli_up', accountId: 'acct_up', tierId: 'tier3_light', exp: Math.floor(Date.now() / 1000) + 600
  });
  const original = globalThis.fetch;
  let sawAuth = '';
  globalThis.fetch = async (_url, opts) => {
    sawAuth = String(opts && opts.headers && opts.headers.Authorization || '');
    return {
      ok: false,
      status: 403,
      json: async () => ({ error: 'permission-secret', key: 'test-key-not-real' })
    };
  };
  try {
    const res = await worker.fetch(voiceReq('/voice/session', token), env);
    assert.equal(res.status, 502);
    const data = await res.json();
    assert.equal(data.code, 'UPSTREAM');
    assert.equal(data.upstreamStatus, 403);
    const raw = JSON.stringify(data);
    assert.equal(raw.includes('test-key-not-real'), false);
    assert.equal(raw.includes('permission-secret'), false);
    assert.equal(sawAuth, 'Bearer test-key-not-real');
  } finally {
    globalThis.fetch = original;
  }
});

await check('manifest-scan without printedProductCodes keeps the v2.12.3 prompt and response', async () => {
  const original = globalThis.fetch;
  let promptText = '';
  globalThis.fetch = async (_url, opts) => {
    promptText = JSON.stringify(JSON.parse(opts.body).messages);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          stops: [{ stopNumber: 'T14', accountNumber: '00128456', customerName: 'Acme Bottling', address: '123 Sample St', notes: '01234', products: ['5G-WTR'], productCodes: ['01234'], per: 2 }]
        }) } }]
      })
    };
  };
  try {
    const res = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: {
        imageDataUrl: 'data:image/jpeg;base64,abc',
        useProductSpecifics: true,
        itemTypes: [{ name: '5-Gallon Purified Water', code: '5G-WTR' }]
      }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(promptText.includes('productCodes'), false);
    assert.equal(promptText.includes('01234'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(data.stops[0], 'productCodes'), false);
    assert.deepEqual(data.stops[0].products, ['5G-WTR']);
    assert.equal(data.stops[0].accountNumber, '00128456');
    assert.equal(data.stops[0].notes, '01234');
  } finally {
    globalThis.fetch = original;
  }
});

await check('manifest-scan printedProductCodes returns five-digit codes as text and never as Account #', async () => {
  const original = globalThis.fetch;
  let promptText = '';
  globalThis.fetch = async (_url, opts) => {
    promptText = JSON.stringify(JSON.parse(opts.body).messages);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          stops: [
            { stopNumber: 'T3', accountNumber: '', customerName: 'Sample Market', address: '10 Sample Rd', notes: '', products: [], productCodes: ['01234', '04567'], per: 1 },
            { stopNumber: 'T7', accountNumber: '01234', customerName: 'Sample Market', address: '10 Sample Rd', notes: '', products: [], productCodes: ['01234'], per: null },
            { stopNumber: 'T8', accountNumber: '04567', customerName: 'Sample Cafe', address: '9 Sample Ave', notes: '', products: [], productCodes: ['01234'], per: null },
            { stopNumber: 'T9', accountNumber: '00120021', customerName: 'Sample Depot', address: '1 Sample Rd', notes: '01234', products: [], productCodes: ['00120021', '04567 x2'], per: null }
          ]
        }) } }]
      })
    };
  };
  try {
    const res = await worker.fetch(req('/api/manifest-scan', {
      method: 'POST',
      body: {
        imageDataUrl: 'data:image/jpeg;base64,abc',
        useProductSpecifics: true,
        printedProductCodes: true,
        itemTypes: [{ name: '5-Gallon Purified Water', code: '5G-WTR' }]
      }
    }), { XAI_API_KEY: 'test-key-not-real' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(promptText, /productCodes/);
    assert.match(promptText, /01234/);
    assert.equal(promptText.includes('or notes'), false);
    assert.deepEqual(data.stops[0].productCodes, ['01234', '04567']);
    assert.equal(data.stops[0].accountNumber, '');
    assert.equal(data.stops[0].notes.includes('01234'), false);
    assert.equal(data.stops[1].accountNumber, '');
    assert.equal(data.stops[1].productCodes.includes('01234'), true);
    assert.equal(data.stops[2].accountNumber, '04567');
    assert.equal(data.stops[3].accountNumber, '00120021');
    assert.deepEqual(data.stops[3].productCodes, ['04567 x2']);
    assert.equal(data.stops[3].notes.includes('01234'), true);
    assert.equal(typeof data.stops[0].productCodes[0], 'string');
  } finally {
    globalThis.fetch = original;
  }
});

const CENSUS_BODY = {
  street: '100 SYNTHETIC ST',
  city: 'SAMPLETOWN',
  state: 'ZZ',
  zip: '00000'
};

function censusReq({ body = CENSUS_BODY, origin = ORIGIN, headers = {}, rawBody = null } = {}) {
  return new Request('https://route-assistant.example/geocode/census', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': headers['CF-Connecting-IP'] || '203.0.113.10',
      ...headers
    },
    body: rawBody != null ? rawBody : JSON.stringify(body)
  });
}

function censusErrorHasAddress(data) {
  const raw = JSON.stringify(data);
  return /SYNTHETIC|SAMPLETOWN|100 SYNTHETIC|00000/i.test(raw);
}

await check('Census route rejects a disallowed origin with 403', async () => {
  resetMemoryGeocodeRate();
  const res = await worker.fetch(censusReq({ origin: 'https://evil.example' }), {});
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  const data = await res.json();
  assert.equal(data.error, 'Origin is not allowed.');
  assert.equal(censusErrorHasAddress(data), false);
});

await check('Census route allows the exact GitHub Pages and Capacitor origins', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ result: { addressMatches: [] } })
  });
  try {
    for (const origin of ['https://jesse354.github.io', 'https://localhost', 'capacitor://localhost', 'http://localhost']) {
      const res = await worker.fetch(censusReq({ origin }), {});
      assert.equal(res.status, 200, origin);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
    }
    const ported = await worker.fetch(censusReq({ origin: 'http://localhost:8080' }), {});
    assert.equal(ported.status, 403);
  } finally {
    globalThis.fetch = original;
  }
});

await check('Census route rejects an oversized declared Content-Length without reading', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return { ok: true, status: 200, json: async () => ({ result: { addressMatches: [] } }) };
  };
  try {
    const res = await worker.fetch(censusReq({
      headers: { 'CF-Connecting-IP': '203.0.113.41', 'Content-Length': '2048' }
    }), {});
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.equal(data.error, 'Request body must be JSON with street, city, state, and zip only.');
    assert.equal(censusErrorHasAddress(data), false);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

await check('Census route rejects an oversized body with no or lying Content-Length', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return { ok: true, status: 200, json: async () => ({ result: { addressMatches: [] } }) };
  };
  try {
    const oversized = JSON.stringify({ ...CENSUS_BODY, street: 'S'.repeat(1100) });
    assert.equal(oversized.length > 1024, true);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(oversized));
        controller.close();
      }
    });
    const noLength = new Request('https://route-assistant.example/geocode/census', {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.42'
      },
      body: stream,
      duplex: 'half'
    });
    const noLengthRes = await worker.fetch(noLength, {});
    assert.equal(noLengthRes.status, 400);
    assert.equal((await noLengthRes.json()).error, 'Request body must be JSON with street, city, state, and zip only.');

    const lying = new Request('https://route-assistant.example/geocode/census', {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.43',
        'Content-Length': '12'
      },
      body: oversized
    });
    const lyingRes = await worker.fetch(lying, {});
    assert.equal(lyingRes.status, 400);
    const lyingBody = await lyingRes.json();
    assert.equal(lyingBody.error, 'Request body must be JSON with street, city, state, and zip only.');
    assert.equal(censusErrorHasAddress(lyingBody), false);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

await check('Census route rejects extra fields, over-long street, and non-JSON with 400', async () => {
  resetMemoryGeocodeRate();
  const extra = await worker.fetch(censusReq({ body: { ...CENSUS_BODY, name: 'Sample Shop' } }), {});
  assert.equal(extra.status, 400);
  const extraBody = await extra.json();
  assert.equal(extraBody.error, 'Request body must be JSON with street, city, state, and zip only.');
  assert.equal(censusErrorHasAddress(extraBody), false);

  const overlong = await worker.fetch(censusReq({
    body: { ...CENSUS_BODY, street: 'S'.repeat(121) }
  }), {});
  assert.equal(overlong.status, 400);
  assert.equal(censusErrorHasAddress(await overlong.json()), false);

  const nonJson = await worker.fetch(censusReq({ rawBody: 'street=100 SYNTHETIC ST' }), {});
  assert.equal(nonJson.status, 400);
  const nonJsonBody = await nonJson.json();
  assert.equal(nonJsonBody.error, 'Request body must be JSON with street, city, state, and zip only.');
  assert.equal(censusErrorHasAddress(nonJsonBody), false);
});

await check('Census route returns 429 after the per-client limit', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ result: { addressMatches: [] } })
  });
  try {
    let last = null;
    for (let i = 0; i < GEOCODE_RATE_LIMIT; i++) {
      last = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.77' } }), {});
      assert.equal(last.status, 200);
    }
    const limited = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.77' } }), {});
    assert.equal(limited.status, 429);
    const data = await limited.json();
    assert.equal(data.error, 'Too many geocode requests. Try again shortly.');
    assert.equal(censusErrorHasAddress(data), false);
  } finally {
    globalThis.fetch = original;
  }
});

await check('Census timeout and upstream errors use fixed strings plus upstreamStatus', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  globalThis.fetch = (_url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
  try {
    const timed = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.21' } }), { CENSUS_TIMEOUT_MS: 40 });
    assert.equal(timed.status, 504);
    const timedBody = await timed.json();
    assert.equal(timedBody.error, 'Geocoding timed out.');
    assert.equal(timedBody.upstreamStatus, 504);
    assert.equal(censusErrorHasAddress(timedBody), false);

    globalThis.fetch = async (url) => {
      assert.equal(new URL(String(url)).hostname, 'geocoding.geo.census.gov');
      return { ok: false, status: 503, json: async () => ({ error: 'upstream said 100 SYNTHETIC ST' }) };
    };
    const upstream = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.22' } }), {});
    assert.equal(upstream.status, 502);
    const upstreamBody = await upstream.json();
    assert.equal(upstreamBody.error, 'Geocoding is unavailable right now.');
    assert.equal(upstreamBody.upstreamStatus, 503);
    assert.equal(censusErrorHasAddress(upstreamBody), false);
    assert.equal(JSON.stringify(upstreamBody).includes('upstream said'), false);
  } finally {
    globalThis.fetch = original;
  }
});

function censusLiveMatch({
  matchedAddress = '100 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000',
  streetName = 'SYNTHETIC',
  city = 'SAMPLETOWN',
  state = 'ZZ',
  zip = '00000',
  lat = 20.22,
  lng = -20.22,
  matchType = undefined,
  preDirection = '',
  suffixDirection = '',
  suffixType = 'ST',
  fromAddress = '100'
} = {}) {
  const row = {
    tigerLine: { side: 'L', tigerLineId: '1' },
    coordinates: { x: lng, y: lat },
    addressComponents: {
      zip,
      streetName,
      preType: '',
      city,
      preDirection,
      suffixDirection,
      fromAddress,
      state,
      suffixType,
      toAddress: '198',
      suffixQualifier: '',
      preQualifier: ''
    },
    matchedAddress
  };
  if (matchType) row.matchType = matchType;
  return row;
}

await check('Census Worker classifies a live-shaped match without matchType as exact', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  let sawHost = '';
  let sawBenchmark = '';
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    sawHost = parsed.hostname;
    sawBenchmark = parsed.searchParams.get('benchmark');
    assert.equal(parsed.searchParams.get('street'), '100 SYNTHETIC ST');
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: { addressMatches: [censusLiveMatch()] } })
    };
  };
  try {
    const exact = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.31' } }), {});
    assert.equal(exact.status, 200);
    const exactBody = await exact.json();
    assert.equal(sawHost, 'geocoding.geo.census.gov');
    assert.equal(sawBenchmark, 'Public_AR_Current');
    assert.deepEqual(exactBody, {
      lat: 20.22,
      lng: -20.22,
      matchedAddress: '100 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000',
      quality: 'exact',
      city: 'SAMPLETOWN',
      state: 'ZZ',
      zip: '00000'
    });
  } finally {
    globalThis.fetch = original;
  }
});

await check('Census house or street mismatch becomes approximate, Non_Exact stays approximate', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          addressMatches: [censusLiveMatch({
            matchedAddress: '102 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000',
            lat: 20.33,
            lng: -20.33
          })]
        }
      })
    });
    const house = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.32' } }), {});
    const houseBody = await house.json();
    assert.equal(houseBody.quality, 'approximate');
    assert.equal(houseBody.lat, 20.33);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          addressMatches: [censusLiveMatch({
            matchedAddress: '100 OTHER ST, SAMPLETOWN, ZZ, 00000',
            streetName: 'OTHER',
            lat: 20.34,
            lng: -20.34
          })]
        }
      })
    });
    const street = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.34' } }), {});
    assert.equal((await street.json()).quality, 'approximate');

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: { addressMatches: [censusLiveMatch({ matchType: 'Non_Exact', lat: 20.35, lng: -20.35 })] }
      })
    });
    const legacy = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.35' } }), {});
    assert.equal((await legacy.json()).quality, 'approximate');

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          addressMatches: [
            censusLiveMatch(),
            censusLiveMatch({ matchedAddress: '102 SYNTHETIC ST, SAMPLETOWN, ZZ, 00000', lat: 20.2, lng: -20.2 })
          ]
        }
      })
    });
    const tie = await worker.fetch(censusReq({ headers: { 'CF-Connecting-IP': '203.0.113.33' } }), {});
    assert.deepEqual(await tie.json(), { match: false });
  } finally {
    globalThis.fetch = original;
  }
});

await check('Census direction and suffix mismatches stay approximate', async () => {
  resetMemoryGeocodeRate();
  const original = globalThis.fetch;
  async function classify(street, match, ip) {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: { addressMatches: [match] } })
    });
    const res = await worker.fetch(censusReq({
      body: { street, city: 'SAMPLETOWN', state: 'ZZ', zip: '00000' },
      headers: { 'CF-Connecting-IP': ip }
    }), {});
    return res.json();
  }
  try {
    const westEast = await classify(
      '300 W CENTER ST',
      censusLiveMatch({
        matchedAddress: '300 E CENTER ST, SAMPLETOWN, ZZ, 00000',
        streetName: 'CENTER',
        preDirection: 'E',
        suffixType: 'ST',
        fromAddress: '300'
      }),
      '203.0.113.51'
    );
    assert.equal(westEast.quality, 'approximate');

    const stAve = await classify(
      '100 OAK ST',
      censusLiveMatch({
        matchedAddress: '100 OAK AVE, SAMPLETOWN, ZZ, 00000',
        streetName: 'OAK',
        suffixType: 'AVE'
      }),
      '203.0.113.52'
    );
    assert.equal(stAve.quality, 'approximate');

    const matching = await classify(
      '300 W CENTER ST',
      censusLiveMatch({
        matchedAddress: '300 W CENTER ST, SAMPLETOWN, ZZ, 00000',
        streetName: 'CENTER',
        preDirection: 'W',
        suffixType: 'ST',
        fromAddress: '300'
      }),
      '203.0.113.53'
    );
    assert.equal(matching.quality, 'exact');

    const noSuffix = await classify(
      '100 SYNTHETIC',
      censusLiveMatch(),
      '203.0.113.54'
    );
    assert.equal(noSuffix.quality, 'exact');

    const spelled = await classify(
      '100 SYNTHETIC STREET',
      censusLiveMatch({ suffixType: 'ST' }),
      '203.0.113.55'
    );
    assert.equal(spelled.quality, 'exact');

    const censusOnlyDirection = await classify(
      '1600 PENNSYLVANIA AVE',
      censusLiveMatch({
        matchedAddress: '1600 PENNSYLVANIA AVE NW, SAMPLETOWN, ZZ, 00000',
        streetName: 'PENNSYLVANIA',
        preDirection: '',
        suffixDirection: 'NW',
        suffixType: 'AVE',
        fromAddress: '1600'
      }),
      '203.0.113.56'
    );
    assert.equal(censusOnlyDirection.quality, 'approximate');

    const neitherDirection = await classify(
      '100 SYNTHETIC ST',
      censusLiveMatch({ preDirection: '', suffixDirection: '' }),
      '203.0.113.57'
    );
    assert.equal(neitherDirection.quality, 'exact');
  } finally {
    globalThis.fetch = original;
  }
});

await check('GeocodeRateDO deletes idle per-IP records after the window', async () => {
  const map = new Map();
  const storage = {
    async get(key) { return map.has(key) ? map.get(key) : undefined; },
    async put(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
    async deleteAll() { map.clear(); },
    async setAlarm() {}
  };
  const dob = new GeocodeRateDO({ storage });
  const hit = await dob.fetch(new Request('https://geocode-rate/hit', { method: 'POST' }));
  assert.equal(hit.status, 200);
  assert.equal(map.has('rate'), true);
  map.set('rate', { stamps: [Date.now() - GEOCODE_RATE_WINDOW_MS - 5] });
  await dob.alarm();
  assert.equal(map.size, 0);

  map.set('rate', { stamps: [Date.now() - GEOCODE_RATE_WINDOW_MS - 5] });
  const again = await dob.fetch(new Request('https://geocode-rate/hit', { method: 'POST' }));
  assert.equal(again.status, 200);
  const stored = map.get('rate');
  assert.equal(Array.isArray(stored.stamps), true);
  assert.equal(stored.stamps.length, 1);
});

function pushReq(path, { method = 'GET', body, origin = ORIGIN, token = '', headers = {}, rawBody } = {}) {
  const hdrs = {
    ...(origin ? { Origin: origin } : {}),
    ...(body || rawBody ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...headers
  };
  return new Request('https://route-assistant.example' + path, {
    method,
    headers: hdrs,
    body: rawBody != null ? rawBody : (body ? JSON.stringify(body) : undefined)
  });
}

await check('route push register, put, get, ack, and unpair honor token separation', async () => {
  resetMemoryRoutePush();
  resetMemoryPushRate();
  const { deriveRoutePushKeys, encryptRoutePushMessage } = await import('../src/routePush.js');
  const { sampleRouteFile } = await import('./fixtures/syntheticRouteFile.mjs');
  const keys = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
  const missingOrigin = await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    origin: '',
    body: { mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash }
  }), {});
  assert.equal(missingOrigin.status, 200);

  const reRegister = await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    body: { mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash }
  }), {});
  assert.equal(reRegister.status, 404);
  assert.equal((await reRegister.json()).error, 'Not found.');

  const encrypted = await encryptRoutePushMessage({ keys, date: '2026-12-31', route: sampleRouteFile() });
  const put = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/' + encrypted.dateTag, {
    method: 'PUT',
    token: keys.writeToken,
    origin: '',
    body: { ...encrypted.body, expiresAt: Date.now() + 36 * 60 * 60 * 1000 }
  }), {});
  assert.equal(put.status, 200);

  const writeRead = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: keys.writeToken }), {});
  assert.equal(writeRead.status, 404);
  const writeReadBody = await writeRead.json();
  const unknown = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: 'wrong-token-value-not-real-xxxxx' }), {});
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), writeReadBody);

  const readWrite = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/' + encrypted.dateTag, {
    method: 'PUT',
    token: keys.readToken,
    body: { ...encrypted.body, expiresAt: Date.now() + 36 * 60 * 60 * 1000 }
  }), {});
  assert.equal(readWrite.status, 404);

  const listed = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: keys.readToken }), {});
  assert.equal(listed.status, 200);
  const slots = await listed.json();
  assert.equal(slots.length, 1);
  assert.equal(slots[0].dateTag, encrypted.dateTag);
  assert.equal(JSON.stringify(slots).includes('2026-12-31'), false);
  assert.equal(JSON.stringify(slots).includes('Sample Bakery'), false);

  const replaced = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/' + encrypted.dateTag, {
    method: 'PUT',
    token: keys.writeToken,
    origin: '',
    body: { v: 1, iv: encrypted.body.iv, ct: encrypted.body.ct, expiresAt: Date.now() + 36 * 60 * 60 * 1000 }
  }), {});
  assert.equal(replaced.status, 200);
  const afterReplace = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: keys.readToken }), {});
  assert.equal((await afterReplace.json()).length, 1);

  const ack = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/' + encrypted.dateTag, {
    method: 'DELETE',
    token: keys.readToken
  }), {});
  assert.equal(ack.status, 200);
  const afterAck = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: keys.readToken }), {});
  assert.equal((await afterAck.json()).length, 0);

  const unpair = await worker.fetch(pushReq('/push/' + keys.mailboxId, { method: 'DELETE', token: keys.readToken }), {});
  assert.equal(unpair.status, 200);
  const gone = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: keys.readToken }), {});
  assert.equal(gone.status, 404);
});

await check('route push CORS preflight allows Authorization and exact origins', async () => {
  const preflight = await worker.fetch(pushReq('/push/register', { method: 'OPTIONS' }), {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers') || '', /Authorization/);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods') || '', /PUT/);
  const blocked = await worker.fetch(pushReq('/push/register', { method: 'OPTIONS', origin: 'https://evil.example' }), {});
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), null);
});

await check('route push rejects oversized bodies from Content-Length and stream caps', async () => {
  resetMemoryRoutePush();
  resetMemoryPushRate();
  const { deriveRoutePushKeys } = await import('../src/routePush.js');
  const keys = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 2));
  await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    body: { mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash }
  }), {});
  const oversized = 'x'.repeat(ROUTE_PUSH_MAX_BODY_BYTES + 10);
  const declared = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/AAAAAAAAAAAAAAAAAAAAAA', {
    method: 'PUT',
    token: keys.writeToken,
    headers: { 'Content-Length': String(ROUTE_PUSH_MAX_BODY_BYTES + 10) },
    rawBody: oversized
  }), {});
  assert.equal(declared.status, 400);
  assert.equal((await declared.json()).error, 'Bad request.');
});

await check('route push mailbox alarm drops expired slots and idle mailboxes after 30 days', async () => {
  const map = new Map();
  const storage = {
    async get(key) { return map.has(key) ? map.get(key) : undefined; },
    async put(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
    async deleteAll() { map.clear(); },
    async setAlarm() {}
  };
  const dob = new RoutePushMailbox({ storage });
  const { deriveRoutePushKeys } = await import('../src/routePush.js');
  const keys = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 4));
  await dob.fetch(new Request('https://route-push/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash })
  }));
  await dob.fetch(new Request('https://route-push/slot/AAAAAAAAAAAAAAAAAAAAAA', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + keys.writeToken },
    body: JSON.stringify({ v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB', expiresAt: Date.now() + 36 * 60 * 60 * 1000 })
  }));
  const stored = map.get('mailbox');
  stored.slots.AAAAAAAAAAAAAAAAAAAAAA.expiresAt = Date.now() - 5;
  stored.lastTrafficAt = Date.now();
  map.set('mailbox', stored);
  await dob.alarm();
  const afterSlot = map.get('mailbox');
  assert.equal(Object.keys(afterSlot.slots).length, 0);

  afterSlot.lastTrafficAt = Date.now() - (30 * 24 * 60 * 60 * 1000) - 5;
  map.set('mailbox', afterSlot);
  await dob.alarm();
  assert.equal(map.size, 0);
});

await check('route push mailbox keeps at most 7 slots', async () => {
  resetMemoryRoutePush();
  resetMemoryPushRate();
  const { deriveRoutePushKeys } = await import('../src/routePush.js');
  const keys = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 6));
  await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    body: { mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash }
  }), {});
  const tags = [
    'AAAAAAAAAAAAAAAAAAAAAA',
    'BBBBBBBBBBBBBBBBBBBBBB',
    'CCCCCCCCCCCCCCCCCCCCCC',
    'DDDDDDDDDDDDDDDDDDDDDD',
    'EEEEEEEEEEEEEEEEEEEEEE',
    'FFFFFFFFFFFFFFFFFFFFFF',
    'GGGGGGGGGGGGGGGGGGGGGG',
    'HHHHHHHHHHHHHHHHHHHHHH'
  ];
  for (let i = 0; i < 7; i++) {
    const put = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/' + tags[i], {
      method: 'PUT',
      token: keys.writeToken,
      body: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB', expiresAt: Date.now() + 36 * 60 * 60 * 1000 }
    }), {});
    assert.equal(put.status, 200);
  }
  const eighth = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/' + tags[7], {
    method: 'PUT',
    token: keys.writeToken,
    body: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB', expiresAt: Date.now() + 36 * 60 * 60 * 1000 }
  }), {});
  assert.equal(eighth.status, 400);
  const listed = await worker.fetch(pushReq('/push/' + keys.mailboxId, { token: keys.readToken }), {});
  assert.equal((await listed.json()).length, 7);
});

await check('route push rate limit returns 429 after the per-key cap', async () => {
  resetMemoryRoutePush();
  resetMemoryPushRate();
  const { deriveRoutePushKeys } = await import('../src/routePush.js');
  const keys = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 5));
  await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    body: { mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash }
  }), {});
  let last = null;
  for (let i = 0; i < PUSH_RATE_LIMIT; i++) {
    last = await worker.fetch(pushReq('/push/' + keys.mailboxId, {
      token: keys.readToken,
      headers: { 'CF-Connecting-IP': '203.0.113.90' }
    }), {});
  }
  const limited = await worker.fetch(pushReq('/push/' + keys.mailboxId, {
    token: keys.readToken,
    headers: { 'CF-Connecting-IP': '203.0.113.90' }
  }), {});
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, 'Too many requests.');
  assert.equal(last.status === 200 || last.status === 429, true);
});

await check('route push clamps expiresAt to 72h and rejects a past or non-numeric expiry', async () => {
  resetMemoryRoutePush();
  resetMemoryPushRate();
  const { deriveRoutePushKeys } = await import('../src/routePush.js');
  const keys = await deriveRoutePushKeys(Uint8Array.from({ length: 32 }, (_, i) => i + 7));
  await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    body: { mailboxId: keys.mailboxId, readHash: keys.readHash, writeHash: keys.writeHash }
  }), {});
  const past = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/AAAAAAAAAAAAAAAAAAAAAA', {
    method: 'PUT',
    token: keys.writeToken,
    body: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB', expiresAt: Date.now() - 1000 }
  }), {});
  assert.equal(past.status, 400);
  const bad = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/AAAAAAAAAAAAAAAAAAAAAA', {
    method: 'PUT',
    token: keys.writeToken,
    body: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB', expiresAt: 'soon' }
  }), {});
  assert.equal(bad.status, 400);
  const before = Date.now();
  const far = await worker.fetch(pushReq('/push/' + keys.mailboxId + '/AAAAAAAAAAAAAAAAAAAAAA', {
    method: 'PUT',
    token: keys.writeToken,
    body: { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'BBBBBBBBBBBBBBBBBBBBBB', expiresAt: before + 100 * 60 * 60 * 1000 }
  }), {});
  assert.equal(far.status, 200);
  const { getMemoryRoutePushMailbox } = await import('../workers/ai-proxy/src/routePushMailbox.js');
  const box = getMemoryRoutePushMailbox(keys.mailboxId);
  const stored = await box.storage.get('mailbox');
  const slot = stored.slots.AAAAAAAAAAAAAAAAAAAAAA;
  assert.equal(slot.expiresAt <= slot.storedAt + ROUTE_PUSH_SLOT_MAX_MS, true);
  assert.equal(slot.expiresAt >= before + ROUTE_PUSH_SLOT_MAX_MS - 50, true);
});

await check('route push register rate-limits before reading and caps the body at 1 KB', async () => {
  resetMemoryRoutePush();
  resetMemoryPushRate();
  const oversized = 'x'.repeat(ROUTE_PUSH_REGISTER_MAX_BODY_BYTES + 20);
  const declared = await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    headers: { 'Content-Length': String(ROUTE_PUSH_REGISTER_MAX_BODY_BYTES + 20), 'CF-Connecting-IP': '203.0.113.91' },
    rawBody: oversized
  }), {});
  assert.equal(declared.status, 400);
  const { PUSH_RATE_LIMIT } = await import('../workers/ai-proxy/src/pushRate.js');
  for (let i = 0; i < PUSH_RATE_LIMIT; i++) {
    await worker.fetch(pushReq('/push/register', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.92' },
      body: { mailboxId: 'AAAAAAAAAAAAAAAAAAAAAA', readHash: 'A'.repeat(43), writeHash: 'B'.repeat(43) }
    }), {});
  }
  const limited = await worker.fetch(pushReq('/push/register', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '203.0.113.92', 'Content-Length': String(ROUTE_PUSH_REGISTER_MAX_BODY_BYTES + 50) },
    rawBody: 'x'.repeat(ROUTE_PUSH_REGISTER_MAX_BODY_BYTES + 50)
  }), {});
  assert.equal(limited.status, 429);
});

console.log('\n' + passed + ' worker checks passed');
