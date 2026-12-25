import assert from 'node:assert/strict';
import worker from '../workers/ai-proxy/src/index.js';

const ORIGIN = 'https://jesse354.github.io';

function req(path, { method = 'GET', body, origin = ORIGIN } = {}) {
  return new Request('https://route-assistant.example' + path, {
    method,
    headers: {
      Origin: origin,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
}

let passed = 0;
async function check(name, fn) {
  await fn();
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
  const blocked = await worker.fetch(req('/health', { origin: 'https://evil.example' }), {});
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), null);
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

console.log('\n' + passed + ' worker checks passed');
