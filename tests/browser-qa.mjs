import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prefix = '/Route-Assistant';

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.startsWith(prefix + '/') && url.pathname !== prefix) {
      res.writeHead(404); res.end('not found'); return;
    }
    let rel = url.pathname.slice(prefix.length) || '/';
    if (rel === '/') rel = '/index.html';
    const file = path.join(root, rel);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('missing'); return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const server = await startServer();
const { port } = server.address();
const base = `http://127.0.0.1:${port}${prefix}/`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-gpu']
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  acceptDownloads: true
});
await installNavOpenStub(context);
const page = await context.newPage();
const consoleErrors = [];
const failed = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(String(err)));
page.on('requestfailed', (req) => failed.push(req.url() + ' ' + req.failure()?.errorText));
page.on('response', (res) => {
  if (res.status() >= 400 && res.url().startsWith(base.slice(0, -1))) failed.push(res.status() + ' ' + res.url());
});

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  const line = (ok ? 'ok  ' : 'FAIL  ') + name + (detail ? ' — ' + detail : '');
  if (ok) console.log(line);
  else {
    console.error(line);
    console.log(line);
  }
}

async function pinBrowserClock(page, iso) {
  const fixed = new Date(iso);
  if (page.clock && typeof page.clock.install === 'function') {
    await page.clock.install({ time: fixed });
    return;
  }
  await page.addInitScript((ms) => {
    const RealDate = Date;
    class FakeDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(ms);
        else super(...args);
      }
      static now() { return ms; }
    }
    globalThis.Date = FakeDate;
  }, fixed.getTime());
}

async function installLiveVoiceMock(p, { quotaExhausted = false } = {}) {
  await p.evaluate((exhausted) => {
    window.__qaLiveVoice = { sockets: [], tracksStopped: false, closed: false, ws: null };
    class FakeTrack {
      constructor() { this.readyState = 'live'; }
      stop() { this.readyState = 'ended'; window.__qaLiveVoice.tracksStopped = true; }
    }
    class FakeWS {
      constructor(url, protocols) {
        this.url = url;
        this.protocols = protocols;
        this.readyState = 1;
        this.sent = [];
        window.__qaLiveVoice.sockets.push(this);
        window.__qaLiveVoice.ws = this;
        setTimeout(() => {
          if (this.onopen) this.onopen();
          if (this.onmessage) this.onmessage({ data: JSON.stringify({ type: 'session.created' }) });
        }, 0);
      }
      send(data) { this.sent.push(String(data)); }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        window.__qaLiveVoice.closed = true;
        if (this.onclose) this.onclose();
      }
    }
    window.__RA_LIVE_VOICE_TRANSPORT__ = {
      disableWorklet: true,
      mintSession: async () => exhausted
        ? { code: 'QUOTA_EXHAUSTED', status: 402, remainingSec: 0 }
        : { ok: true, clientSecret: 'ephemeral-test-secret', leaseId: 'lease_qa', leaseDurationSec: 600, remainingSec: 6600, capSec: 7200 },
      createWebSocket: (url, protocols) => new FakeWS(url, protocols),
      getUserMedia: async () => ({ getTracks: () => [new FakeTrack()] }),
      AudioContextImpl: class {
        constructor() {
          this.sampleRate = 24000;
          this.currentTime = 0;
          this.destination = {};
          this.audioWorklet = null;
        }
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
        createBuffer(_c, length) { return { duration: length / 24000, getChannelData() { return { set() {} }; } }; }
        createBufferSource() { return { connect() {}, start() {} }; }
        close() {}
      }
    };
  }, quotaExhausted);
}

async function enableLiveVoiceTier(p, tierId = 'tier3_light') {
  await p.click('[data-tab="settings"]');
  await p.click('[data-action="billing-tier"][data-tier="' + tierId + '"]');
  await p.click('[data-action="save-billing"]');
  await p.click('[data-tab="route"]');
}

async function runAutoNavigateQa(label, viewport, extras = {}) {
  const errors = [];
  const fails = [];
  const ctx = await browser.newContext({
    viewport,
    acceptDownloads: true,
    ...extras
  });
  await installNavOpenStub(ctx);
  await ctx.addInitScript(() => {
    globalThis.__RA_ACCOUNT_BYPASS__ = false;
  });
  const p = await ctx.newPage();
  attachPageGuards(p, errors, fails);
  await p.goto(base, { waitUntil: 'networkidle' });
  await createCulliganAccount(p, label === 'desktop' ? 'autonavdesk' : 'autonavqa');
  await p.click('[data-action="load-sample"]');
  await p.waitForSelector('.stop');
  await p.click('[data-tab="settings"]');
  await p.waitForSelector('#auto-navigate-next-stop');
  const toggleBox = await p.locator('#auto-navigate-next-stop').boundingBox();
  record(
    label + ' Auto-navigate toggle defaults on and is at least 48px tall',
    (await p.locator('#auto-navigate-next-stop').getAttribute('aria-checked')) === 'true' &&
      toggleBox && toggleBox.height >= 48,
    'height=' + (toggleBox && toggleBox.height)
  );
  await p.click('#lock-now-btn');
  await p.waitForSelector('.lock-screen');
  await p.fill('#unlock-pass', 'culligan-pass');
  await p.click('[data-action="unlock-passphrase"]');
  await p.waitForSelector('.lock-screen', { state: 'detached', timeout: 8000 });
  await p.click('[data-tab="settings"]');
  await p.waitForSelector('#auto-navigate-next-stop');
  record(
    label + ' Auto-navigate default persists across lock/unlock',
    (await p.locator('#auto-navigate-next-stop').getAttribute('aria-checked')) === 'true'
  );

  await p.click('[data-tab="route"]');
  await p.waitForSelector('.next-card [data-action="complete"]');
  await p.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = false; });
  await completeNextStop(p);
  const launched = await p.evaluate(() => window.__qaNavOpens || []);
  const firstLaunch = launched[0] || {};
  record(
    label + ' manual completion auto-launches the next pending stop with zero PII',
    launched.length === 1 &&
      /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=|^https:\/\/maps\.apple\.com\/\?daddr=/.test(firstLaunch.url || '') &&
      decodeURIComponent(firstLaunch.url || '').includes('410 Pine Ave') &&
      !(firstLaunch.url || '').includes('Pine Dental') &&
      !(firstLaunch.url || '').includes('Oak St Bakery') &&
      firstLaunch.target === '_blank' &&
      (await p.locator('#auto-nav-banner:not([hidden])').count()) === 0,
    JSON.stringify(firstLaunch)
  );

  await p.evaluate(() => { window.__qaNavOpens = []; });
  await p.locator('.stop.done [data-action="complete"]').first().click();
  await p.waitForSelector('[data-action="save-complete"]');
  await p.click('[data-action="save-complete"]');
  await p.waitForSelector('[data-action="save-complete"]', { state: 'detached' });
  record(
    label + ' editing an already-completed stop does not auto-launch',
    (await p.evaluate(() => (window.__qaNavOpens || []).length)) === 0 &&
      (await p.locator('#auto-nav-banner:not([hidden])').count()) === 0
  );

  await p.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = true; });
  await completeNextStop(p);
  await p.waitForSelector('#auto-nav-banner:not([hidden])');
  const bannerLink = p.locator('#auto-nav-banner .auto-nav-banner-go');
  const bannerHref = await bannerLink.getAttribute('href');
  const bannerRel = await bannerLink.getAttribute('rel');
  const bannerTarget = await bannerLink.getAttribute('target');
  const bannerText = await bannerLink.innerText();
  const bannerBox = await bannerLink.boundingBox();
  const dismissBox = await p.locator('#auto-nav-banner .auto-nav-banner-dismiss').boundingBox();
  const fabBox = await p.locator('#voice-fab').boundingBox();
  const navBox = await p.locator('.bottom-nav').boundingBox();
  const bannerRoot = await p.locator('#auto-nav-banner').boundingBox();
  record(
    label + ' blocked popup shows a one-tap fallback banner with a safe noopener URL',
    (await p.evaluate(() => (window.__qaNavOpens || []).length)) === 1 &&
      bannerRel === 'noopener noreferrer' &&
      bannerTarget === '_blank' &&
      /^https:\/\//.test(bannerHref || '') &&
      decodeURIComponent(bannerHref || '').includes('75 Maple St') &&
      !(bannerHref || '').includes('Maple Street Library') &&
      /^Navigate to 75 Maple St/.test(bannerText) &&
      !/Maple Street Library/.test(bannerText) &&
      bannerBox && bannerBox.height >= 52 &&
      dismissBox && dismissBox.width >= 44 && dismissBox.height >= 44 &&
      bannerRoot && fabBox && bannerRoot.x + bannerRoot.width <= fabBox.x + 1 &&
      bannerRoot && fabBox && bannerRoot.y + bannerRoot.height <= fabBox.y + 1 &&
      bannerRoot && navBox && bannerRoot.y + bannerRoot.height <= navBox.y + 1,
    bannerText + ' | ' + bannerHref
  );
  await p.screenshot({ path: '/opt/cursor/artifacts/' + label + '_auto_nav_fallback.png' });
  await p.click('#auto-nav-banner .auto-nav-banner-dismiss');
  record(
    label + ' fallback banner dismisses from the 44px close control',
    (await p.locator('#auto-nav-banner:not([hidden])').count()) === 0
  );

  const followingStop = p.locator('.stop', { hasText: '28 Birch Ln' });
  await followingStop.locator('[data-action="edit-stop"]').click();
  await p.waitForSelector('#f-address');
  await p.fill('#f-address', '');
  await p.click('[data-action="save-stop"]');
  await p.waitForSelector('[data-action="save-stop"]', { state: 'detached' });
  await p.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = false; });
  await completeNextStop(p);
  record(
    label + ' non-navigable next stop does not auto-launch or show a banner',
    (await p.evaluate(() => (window.__qaNavOpens || []).length)) === 0 &&
      (await p.locator('#auto-nav-banner:not([hidden])').count()) === 0
  );

  await p.click('[data-tab="settings"]');
  await p.click('#auto-navigate-next-stop');
  await p.waitForFunction(() => document.querySelector('#auto-navigate-next-stop') && document.querySelector('#auto-navigate-next-stop').getAttribute('aria-checked') === 'false');
  await p.click('#lock-now-btn');
  await p.waitForSelector('.lock-screen');
  await p.fill('#unlock-pass', 'culligan-pass');
  await p.click('[data-action="unlock-passphrase"]');
  await p.waitForSelector('.lock-screen', { state: 'detached', timeout: 8000 });
  await p.click('[data-tab="settings"]');
  record(
    label + ' Auto-navigate off persists across lock/unlock',
    (await p.locator('#auto-navigate-next-stop').getAttribute('aria-checked')) === 'false'
  );
  await p.click('[data-tab="route"]');
  await p.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = true; });
  await completeNextStop(p);
  record(
    label + ' toggle off does not auto-launch or show a fallback banner',
    (await p.evaluate(() => (window.__qaNavOpens || []).length)) === 0 &&
      (await p.locator('#auto-nav-banner:not([hidden])').count()) === 0
  );

  await p.click('[data-tab="settings"]');
  await p.click('#auto-navigate-next-stop');
  await p.waitForFunction(() => document.querySelector('#auto-navigate-next-stop') && document.querySelector('#auto-navigate-next-stop').getAttribute('aria-checked') === 'true');
  await p.click('[data-tab="route"]');
  while (await p.locator('.next-card [data-action="complete"]').count()) {
    const remaining = await p.locator('.stop:not(.done):not(.attempted):not(.skipped)').count();
    await p.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = false; });
    await completeNextStop(p);
    if (remaining <= 1) {
      record(
        label + ' last pending stop does not auto-launch',
        (await p.evaluate(() => (window.__qaNavOpens || []).length)) === 0 &&
          (await p.locator('#auto-nav-banner:not([hidden])').count()) === 0
      );
      break;
    }
  }

  await p.click('[data-action="add-stop"]');
  await p.waitForSelector('#f-address');
  await p.fill('#f-name', 'Sample Stop C');
  await p.fill('#f-address', '9 Cedar Rd');
  await p.click('[data-action="save-stop"]');
  await p.click('[data-action="add-stop"]');
  await p.waitForSelector('#f-address');
  await p.fill('#f-name', "O'Brien Clinic");
  await p.fill('#f-address', "123 O'Brien Rd, Coeur d'Alene, ID");
  await p.click('[data-action="save-stop"]');
  await p.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = false; });
  await completeNextStop(p);
  const apostropheLaunch = await p.evaluate(() => (window.__qaNavOpens || [])[0] || {});
  record(
    label + ' auto-navigate encodes apostrophe addresses as %27',
    (apostropheLaunch.url || '').includes('%27') &&
      !(apostropheLaunch.url || '').includes("'") &&
      !(apostropheLaunch.url || '').includes("O'Brien Clinic"),
    apostropheLaunch.url
  );

  record(label + ' auto-navigate QA has zero console errors', errors.length === 0, errors.join(' | '));
  record(label + ' auto-navigate QA has zero broken relative paths', fails.length === 0, fails.join(' | '));
  await ctx.close();
}

async function createCulliganAccount(p, username = 'culliganqa') {
  await p.waitForSelector('[data-action="auth-mode"]');
  await p.click('[data-action="auth-mode"][data-mode="create"]');
  await p.fill('#auth-username', username);
  await p.fill('#auth-pass', 'culligan-pass');
  await p.fill('#auth-confirm', 'culligan-pass');
  await p.fill('#auth-client', 'Culligan (Test Profile)');
  await p.click('[data-action="load-culligan-preset"]');
  await p.click('[data-action="setup-next"]');
  await p.waitForSelector('[data-action="setup-products"]');
  await p.click('[data-action="setup-next"]');
  await p.waitForSelector('[data-action="setup-finish"]');
  await p.waitForSelector('[data-action="setup-billing-cadence"]');
  await p.click('[data-action="setup-finish"]');
  await p.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
}

async function installNavOpenStub(ctx) {
  await ctx.addInitScript(() => {
    window.__qaNavOpens = [];
    window.__qaNavOpenBlocked = false;
    window.open = function (url, target, features) {
      window.__qaNavOpens = window.__qaNavOpens || [];
      window.__qaNavOpens.push({
        url: String(url || ''),
        target: String(target || ''),
        features: String(features || '')
      });
      if (window.__qaNavOpenBlocked) return null;
      return { closed: false, opener: null, close() { this.closed = true; } };
    };
  });
}

async function installSchemeHandoffStub(ctx) {
  await ctx.addInitScript(() => {
    window.__qaSchemeHandoffs = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      const href = String(this.getAttribute('href') || '');
      if (/^https?:/i.test(href)) return origClick.apply(this, arguments);
      window.__qaSchemeHandoffs.push({
        href,
        target: this.getAttribute('target'),
        rel: this.getAttribute('rel') || ''
      });
    };
  });
}

async function readAutoNavProbe(p) {
  return p.evaluate(() => {
    const link = document.querySelector('#auto-nav-banner:not([hidden]) .auto-nav-banner-go');
    return {
      opens: window.__qaNavOpens || [],
      handoffs: window.__qaSchemeHandoffs || [],
      href: link ? link.getAttribute('href') : '',
      target: link ? link.getAttribute('target') : null,
      rel: link ? link.getAttribute('rel') : '',
      text: link ? link.textContent : '',
      banner: document.querySelectorAll('#auto-nav-banner:not([hidden])').length
    };
  });
}

async function runCustomSchemeAutoNavQa(label, viewport, { userAgent, navApp, schemePrefix }) {
  const errors = [];
  const fails = [];
  const ctx = await browser.newContext({
    viewport,
    userAgent,
    acceptDownloads: true,
    isMobile: viewport.width < 800,
    hasTouch: viewport.width < 800
  });
  await installNavOpenStub(ctx);
  await installSchemeHandoffStub(ctx);
  await ctx.addInitScript(() => {
    globalThis.__RA_ACCOUNT_BYPASS__ = false;
  });
  const p = await ctx.newPage();
  attachPageGuards(p, errors, fails);
  await p.goto(base, { waitUntil: 'networkidle' });
  await createCulliganAccount(p, label + 'scheme');
  await p.click('[data-action="load-sample"]');
  await p.waitForSelector('.stop');
  await p.click('[data-tab="settings"]');
  await p.waitForSelector('#preferred-nav-app');
  if (navApp !== 'default') await p.selectOption('#preferred-nav-app', navApp);
  const selectedNav = await p.inputValue('#preferred-nav-app');
  await p.click('[data-tab="route"]');
  await p.waitForSelector('.next-card [data-action="complete"]');
  await p.evaluate(() => {
    window.__qaNavOpens = [];
    window.__qaSchemeHandoffs = [];
    window.__qaNavOpenBlocked = false;
  });
  await completeNextStop(p);
  const manual = await readAutoNavProbe(p);
  const handoff = manual.handoffs[0] || {};
  record(
    label + ' manual custom-scheme completion hands off in the same window',
    selectedNav === navApp &&
      manual.opens.length === 0 &&
      manual.handoffs.length === 1 &&
      String(handoff.href || '').startsWith(schemePrefix) &&
      handoff.target == null &&
      handoff.rel === 'noopener noreferrer' &&
      manual.banner === 0 &&
      decodeURIComponent(handoff.href || '').includes('410 Pine Ave') &&
      !(handoff.href || '').includes('Pine Dental') &&
      !(handoff.href || '').includes('Oak St Bakery'),
    JSON.stringify({ selectedNav, manual })
  );

  await p.evaluate(() => {
    window.__qaNavOpens = [];
    window.__qaSchemeHandoffs = [];
    window.__qaNavOpenBlocked = false;
    const origFetch = window.fetch.bind(window);
    window.fetch = (url, opts) => {
      const u = String(url || '');
      if (u.includes('/health')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, configured: true }) });
      }
      if (u.includes('/api/voice-parse')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ action: 'complete', counts: {}, bottleReturns: null, logNote: '', speak: 'Logged the stop.' })
        });
      }
      return origFetch(url, opts);
    };
    const stream = { getTracks: () => [{ stop() {} }] };
    navigator.mediaDevices.getUserMedia = async () => stream;
    class FakeAudio {
      constructor() { this.destination = {}; this.currentTime = 0; this.sampleRate = 48000; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createAnalyser() { return { fftSize: 2048, getByteTimeDomainData(arr) { arr.fill(128); } }; }
      close() { return Promise.resolve(); }
    }
    window.AudioContext = FakeAudio;
    window.webkitAudioContext = FakeAudio;
    class FakeRec {
      start() {
        setTimeout(() => {
          if (this.onresult) this.onresult({ results: [[{ transcript: 'completed this stop' }]] });
          if (this.onend) this.onend();
        }, 30);
      }
      stop() {}
    }
    window.SpeechRecognition = FakeRec;
    window.webkitSpeechRecognition = FakeRec;
  });
  await p.click('#voice-fab');
  await p.waitForSelector('#auto-nav-banner:not([hidden])', { timeout: 8000 });
  const ptt = await readAutoNavProbe(p);
  record(
    label + ' async push-to-talk custom scheme returns false and shows the fallback banner',
    ptt.opens.length === 0 &&
      ptt.handoffs.length === 0 &&
      ptt.banner === 1 &&
      ptt.target == null &&
      String(ptt.href || '').startsWith(schemePrefix) &&
      ptt.rel === 'noopener noreferrer' &&
      decodeURIComponent(ptt.href || '').includes('75 Maple St') &&
      !/Pine Dental|Maple Street Library|Oak St Bakery/.test(ptt.href || '') &&
      !/Pine Dental|Maple Street Library|Oak St Bakery/.test(ptt.text || ''),
    JSON.stringify(ptt)
  );
  await p.screenshot({ path: '/opt/cursor/artifacts/' + label + '_custom_scheme_autonav_banner.png' });
  await p.click('#auto-nav-banner .auto-nav-banner-dismiss');

  await enableLiveVoiceTier(p, 'tier3_light');
  await installLiveVoiceMock(p);
  await p.click('[data-action="live-voice-start"]');
  await p.waitForSelector('#live-voice-bar:not([hidden])');
  const stopId = await p.locator('.stop').evaluateAll((els) => {
    const pending = els.find((el) => !el.classList.contains('done') && !el.classList.contains('attempted') && !el.classList.contains('skipped'));
    return pending ? pending.getAttribute('data-stop-id') : '';
  });
  await p.evaluate(() => {
    window.__qaNavOpens = [];
    window.__qaSchemeHandoffs = [];
    window.__qaNavOpenBlocked = false;
  });
  await p.waitForFunction(() => window.__qaLiveVoice && window.__qaLiveVoice.ws && typeof window.__qaLiveVoice.ws.onmessage === 'function');
  await p.evaluate((id) => {
    window.__qaLiveVoice.ws.onmessage({
      data: JSON.stringify({
        type: 'response.function_call_arguments.done',
        name: 'mark_stop_status',
        call_id: 'call_scheme_async',
        arguments: JSON.stringify({ stopId: id, status: 'delivered' })
      })
    });
  }, stopId);
  await p.waitForSelector('#auto-nav-banner:not([hidden])', { timeout: 8000 });
  const live = await readAutoNavProbe(p);
  record(
    label + ' async Live Voice custom scheme returns false and shows the fallback banner',
    live.opens.length === 0 &&
      live.handoffs.length === 0 &&
      live.banner === 1 &&
      live.target == null &&
      String(live.href || '').startsWith(schemePrefix) &&
      live.rel === 'noopener noreferrer' &&
      !/Oak St Bakery|Pine Dental|Maple Street Library/.test(live.href || '') &&
      !/Oak St Bakery|Pine Dental|Maple Street Library/.test(live.text || ''),
    JSON.stringify(live)
  );
  await p.click('#auto-nav-banner .auto-nav-banner-dismiss');
  await p.click('[data-action="live-voice-end"]');
  await p.waitForSelector('#live-voice-bar', { state: 'hidden' });

  await p.click('[data-tab="settings"]');
  await p.selectOption('#preferred-nav-app', 'google_maps');
  await p.click('[data-tab="route"]');
  await p.evaluate(() => {
    window.__qaNavOpens = [];
    window.__qaSchemeHandoffs = [];
    window.__qaNavOpenBlocked = true;
  });
  await completeNextStop(p);
  await p.waitForSelector('#auto-nav-banner:not([hidden])');
  const httpsBanner = await readAutoNavProbe(p);
  record(
    label + ' https fallback banner keeps target _blank',
    httpsBanner.opens.length === 1 &&
      httpsBanner.opens[0].target === '_blank' &&
      httpsBanner.target === '_blank' &&
      /^https:\/\/www\.google\.com\/maps\//.test(httpsBanner.href || '') &&
      httpsBanner.rel === 'noopener noreferrer' &&
      httpsBanner.handoffs.length === 0,
    JSON.stringify(httpsBanner)
  );

  record(label + ' custom-scheme auto-nav QA has zero console errors', errors.length === 0, errors.join(' | '));
  record(label + ' custom-scheme auto-nav QA has zero broken relative paths', fails.length === 0, fails.join(' | '));
  await ctx.close();
}

async function completeNextStop(p) {
  await p.locator('.next-card [data-action="complete"]').click();
  await p.waitForSelector('[data-action="save-complete"]');
  await p.click('[data-action="save-complete"]');
  await p.waitForSelector('[data-action="save-complete"]', { state: 'detached' });
}

async function attachPageGuards(p, errors, fails) {
  p.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  p.on('pageerror', (err) => errors.push(String(err)));
  p.on('requestfailed', (req) => fails.push(req.url() + ' ' + req.failure()?.errorText));
  p.on('response', (res) => {
    if (res.status() >= 400 && res.url().startsWith(base.slice(0, -1))) fails.push(res.status() + ' ' + res.url());
  });
}

async function runBypassEnabledViewport(label, viewport, extras = {}) {
  const errors = [];
  const fails = [];
  const ctx = await browser.newContext({
    viewport,
    acceptDownloads: true,
    ...extras
  });
  await installNavOpenStub(ctx);
  const p = await ctx.newPage();
  attachPageGuards(p, errors, fails);
  await p.goto(base, { waitUntil: 'networkidle' });
  await p.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
  const body = await p.locator('body').innerText();
  const authCount = await p.locator('#auth-root').innerText();
  record(
    label + ' bypass opens Field Test workspace with no login gate',
    (await p.locator('[data-action="auth-signin"]').count()) === 0 &&
      (await p.locator('[data-action="auth-mode"]').count()) === 0 &&
      !/Sign In|Create Account|Client Admin|Admin Unlock/i.test(authCount) &&
      /Field Test/.test(await p.locator('#topbar-app-name').innerText()) &&
      (await p.locator('[data-action="load-sample"]').count()) === 1,
    body.slice(0, 180)
  );
  record(label + ' bypass hides Log out and Lock controls',
    (await p.locator('#logout-btn').isHidden()) && (await p.locator('#lock-now-btn').isHidden())
  );
  await p.click('[data-action="load-sample"]');
  await p.waitForSelector('.stop');
  await p.click('[data-tab="settings"]');
  await p.waitForSelector('#preferred-nav-app');
  await p.waitForSelector('#auto-navigate-next-stop');
  const autoNavDefault = await p.locator('#auto-navigate-next-stop').getAttribute('aria-checked');
  const autoNavBox = await p.locator('#auto-navigate-next-stop').boundingBox();
  const autoNavCopy = await p.locator('#navigation-settings').innerText();
  record(
    label + ' bypass Auto-navigate toggle defaults on under Preferred Navigation App',
    autoNavDefault === 'true' &&
      autoNavBox && autoNavBox.height >= 48 &&
      /Auto-navigate to next stop/.test(autoNavCopy) &&
      /Opens your nav app right after a stop is completed/.test(autoNavCopy),
    'checked=' + autoNavDefault + ' height=' + (autoNavBox && autoNavBox.height)
  );
  const settingsCopy = await p.locator('#app-view').innerText();
  record(
    label + ' bypass settings hide Sign out, Lock Now, PIN, Team / Admins, and Client Admin',
    (await p.locator('[data-action="logout"]:visible').count()) === 0 &&
      (await p.locator('[data-action="lock-now"]:visible').count()) === 0 &&
      (await p.locator('[data-action="set-pin"]').count()) === 0 &&
      (await p.locator('[data-action="team-add"]').count()) === 0 &&
      !/Team \/ Admins|Admin audit log|Admin Unlock/i.test(settingsCopy) &&
      /Local Test Mode/.test(settingsCopy),
    settingsCopy.slice(0, 220)
  );
  await p.selectOption('#preferred-nav-app', 'google_maps');
  await p.click('#auto-navigate-next-stop');
  await p.waitForFunction(() => document.querySelector('#auto-navigate-next-stop') && document.querySelector('#auto-navigate-next-stop').getAttribute('aria-checked') === 'false');
  await p.locator('.stop, [data-action="load-sample"]').first().waitFor({ timeout: 5000 }).catch(() => {});
  await p.click('[data-tab="route"]');
  await p.waitForSelector('.stop');
  const notesBtn = p.locator('[data-action="edit-stop"]').first();
  if (await notesBtn.count()) {
    await notesBtn.click();
    await p.waitForSelector('#f-notes');
    await p.fill('#f-notes', 'Field test note');
    await p.click('[data-action="save-stop"]');
  }
  await p.evaluate(() => {
    document.dispatchEvent(new Event('ra-qa-expire-autolock'));
  });
  await p.waitForTimeout(200);
  record(
    label + ' bypass auto-lock does not open a login or lock screen',
    (await p.locator('.lock-screen').count()) === 0 &&
      (await p.locator('[data-action="auth-signin"]').count()) === 0 &&
      (await p.locator('.stop').count()) > 0
  );
  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForSelector('.stop', { timeout: 15000 });
  await p.click('[data-tab="settings"]');
  await p.waitForSelector('#preferred-nav-app');
  record(
    label + ' bypass reloads stops, notes, and Preferred Navigation App',
    (await p.inputValue('#preferred-nav-app')) === 'google_maps'
  );
  record(
    label + ' bypass persists Auto-navigate toggle off across reload',
    (await p.locator('#auto-navigate-next-stop').getAttribute('aria-checked')) === 'false'
  );
  await p.click('#auto-navigate-next-stop');
  await p.waitForFunction(() => document.querySelector('#auto-navigate-next-stop') && document.querySelector('#auto-navigate-next-stop').getAttribute('aria-checked') === 'true');
  await p.click('[data-tab="route"]');
  const routeCopy = await p.locator('#app-view').innerText();
  record(label + ' bypass persisted sample stops and notes', /Oak St Bakery/.test(routeCopy) && /Field test note/.test(routeCopy), routeCopy.slice(0, 160));
  record(label + ' bypass default plan hides Start Live Voice', (await p.locator('[data-action="live-voice-start"]').count()) === 0);
  await p.click('[data-action="scan-manifest"]');
  await p.waitForTimeout(400);
  const scanCopy = await p.locator('body').innerText();
  record(
    label + ' bypass manifest scan degrades cleanly without an account entitlement',
    /Take Photo|Upload Photo|manifest|AI voice|server key|offline/i.test(scanCopy)
  );
  await p.keyboard.press('Escape').catch(() => {});
  const closeSheet = p.locator('[data-action="close-sheet"]');
  if (await closeSheet.count()) await closeSheet.first().click().catch(() => {});
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  record(label + ' bypass has zero horizontal overflow', overflow);
  record(label + ' bypass has zero console errors', errors.length === 0, errors.join(' | '));
  record(label + ' bypass has zero broken relative paths', fails.length === 0, fails.join(' | '));
  await p.screenshot({ path: '/opt/cursor/artifacts/' + label.replace(/\s+/g, '_') + '_bypass_workspace.png', fullPage: true });
  await ctx.close();
}

try {
  await runBypassEnabledViewport('mobile', { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  await runBypassEnabledViewport('desktop', { width: 1280, height: 800 });

  await context.addInitScript(() => {
    globalThis.__RA_ACCOUNT_BYPASS__ = false;
  });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForSelector('#auth-root');
  const signInVisible = await page.locator('text=Sign In').count();
  record('launch shows Sign In / Create Account', signInVisible > 0);

  await page.click('[data-action="auth-mode"][data-mode="create"]');
  const createCopy = await page.locator('#auth-root').innerText();
  record(
    'create account copy requires 8+ password and 4+ digit PIN',
    createCopy.includes('Password (8+ characters)') && createCopy.includes('4+ digits') && !/passphrase/i.test(createCopy)
  );
  record('create account keeps Culligan preset inside setup only', createCopy.includes('Load Culligan Test Preset'));
  await page.fill('#auth-username', 'fedexqa');
  await page.fill('#auth-pass', '1111');
  await page.fill('#auth-confirm', '1111');
  await page.fill('#auth-client', 'FedEx');
  await page.click('[data-action="setup-next"]');
  await page.waitForSelector('.danger-text');
  const shortPass = await page.locator('.danger-text').innerText();
  record('account creation rejects passwords under 8 characters', /at least 8 characters/i.test(shortPass), shortPass);
  await page.fill('#auth-pass', 'fedex-qa-pass');
  await page.fill('#auth-confirm', 'fedex-qa-pass');
  await page.click('[data-action="setup-next"]');
  await page.click('[data-action="setup-products"][data-yes="0"]');
  await page.click('[data-action="setup-next"]');
  await page.waitForSelector('[data-action="setup-billing-cadence"]');
  const step3Copy = await page.locator('#auth-root').innerText();
  const paymentInputs = await page.locator('#auth-root input').evaluateAll((els) => els.map((el) => ({
    id: el.id, name: el.name, type: el.type, autocomplete: el.autocomplete, placeholder: el.placeholder
  })));
  record(
    'Step 3 shows Client Billing Schedule with cadence, tiers, and cancel note',
    step3Copy.includes('Client Billing Schedule') &&
      step3Copy.includes('Monthly') &&
      step3Copy.includes('6-Month') &&
      step3Copy.includes('5% off up-front') &&
      step3Copy.includes('Annual') &&
      step3Copy.includes('10% off up-front') &&
      step3Copy.includes('Cancel anytime — access continues through the end of your billing cycle. No payment details are collected inside the app.') &&
      step3Copy.includes('Tier 1 — Text-Only') &&
      step3Copy.includes('$4.99/mo') &&
      step3Copy.includes('Tier 2 — Push-to-Talk Voice AI') &&
      step3Copy.includes('$7.99/mo') &&
      step3Copy.includes('Tier 3 — Live Voice AI (Capped + unlimited PTT)') &&
      step3Copy.includes('Tier 3 Light — 2 hrs/mo Live Voice + unlimited PTT') &&
      step3Copy.includes('Tier 4 — Full-Shift Live Voice (10 hrs/wk + unlimited PTT)') &&
      step3Copy.includes('Tier 4 Full-Shift Direct B2B — 10 hrs/wk Live Voice + unlimited PTT') &&
      step3Copy.includes('Tier 4 Full-Shift App Store — 10 hrs/wk Live Voice + unlimited PTT') &&
      step3Copy.includes('Live Voice Top-Up: $6.99/hr') &&
      !/Tier 3 Full-Shift/i.test(step3Copy) &&
      !/Hourly|Per stop|Pay period|Payment schedule|Est\. pay/i.test(step3Copy)
  );
  record(
    'Step 3 has zero card, CVV, bank, routing, or ACH inputs',
    paymentInputs.every((el) => !/card|cvv|cvc|routing|iban|ach|bank|account.?number/i.test([el.id, el.name, el.autocomplete, el.placeholder].join(' '))) &&
      (await page.locator('#auth-root input[autocomplete*="cc-"], #auth-root input[name*="card" i], #auth-root input[name*="cvv" i]').count()) === 0,
    JSON.stringify(paymentInputs)
  );
  await page.click('[data-action="setup-billing-cadence"][data-cadence="annual"]');
  const annualCopy = await page.locator('#auth-root').innerText();
  record('annual cadence shows approved yearly tier prices', annualCopy.includes('$53.89 / yr') && annualCopy.includes('$86.29 / yr') && annualCopy.includes('$3,563.89 / yr'));
  await page.click('[data-action="setup-billing-tier"][data-tier="tier3_light"]');
  await page.screenshot({ path: '/opt/cursor/artifacts/mobile_step3_client_billing_schedule.png', fullPage: true });
  await page.click('[data-action="setup-billing-cadence"][data-cadence="monthly"]');
  await page.click('[data-action="setup-billing-tier"][data-tier="tier2_ptt"]');
  await page.click('[data-action="setup-finish"]');
  await page.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
  await page.click('[data-action="load-sample"]');
  await page.waitForSelector('.stop');
  const fedexLabel = await page.locator('.stop-name').first().innerText();
  const productUi = await page.locator('.product-row, #bottle-returns').count();
  record('FedEx account uses generic stop format and hides product UI', fedexLabel.includes('380-3026') && productUi === 0, fedexLabel);
  record('Tier 2 never sees Start Live Voice', (await page.locator('[data-action="live-voice-start"]').count()) === 0);

  await page.click('[data-action="logout"]');
  await page.waitForSelector('[data-action="auth-signin"]');
  await page.fill('#auth-username', 'fedexqa');
  await page.fill('#auth-pass', 'wrong');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('.danger-text');
  const badLogin = await page.locator('.danger-text').innerText();
  record('wrong password/PIN is cleanly rejected', /did not match/i.test(badLogin), badLogin);
  await page.fill('#auth-pass', 'wrong');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('.danger-text');
  await page.fill('#auth-pass', 'wrong');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('.danger-text');
  const lockoutMsg = await page.locator('.danger-text').innerText();
  record('repeated failed sign-in shows persisted lockout countdown', /Too many attempts/i.test(lockoutMsg), lockoutMsg);
  await page.evaluate(() => {
    const raw = localStorage.getItem('ra_auth_lockout_v1');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    parsed.device.until = 0;
    Object.values(parsed.accounts || {}).forEach((rec) => { rec.until = 0; });
    localStorage.setItem('ra_auth_lockout_v1', JSON.stringify(parsed));
  });

  await createCulliganAccount(page);
  const header = await page.locator('#topbar-app-name').innerText();
  record('Culligan test profile label is shown', header.includes('Culligan (Test Profile)'), header);

  const empty = await page.locator('text=No stops yet').count();
  const sampleBtn = await page.locator('[data-action="load-sample"]').count();
  record('empty start with Load Sample Route', empty > 0 && sampleBtn > 0);

  await page.click('[data-action="load-sample"]');
  await page.waitForSelector('.stop');
  const stopCount = await page.locator('.stop').count();
  record('Load Sample Route adds fictional stops', stopCount >= 7, String(stopCount) + ' stops');
  record('Tier 2 Culligan default hides Start Live Voice', (await page.locator('[data-action="live-voice-start"]').count()) === 0);

  const sampleNavCount = await page.locator('.stop .stop-navigate').count();
  const sampleNavBox = await page.locator('.stop .stop-navigate').first().boundingBox();
  record(
    'mobile stop cards show a glove-friendly Navigate button',
    sampleNavCount >= 7 && sampleNavBox && sampleNavBox.height >= 48,
    'count=' + sampleNavCount + ' height=' + (sampleNavBox && sampleNavBox.height)
  );
  await page.click('[data-tab="settings"]');
  await page.waitForSelector('#preferred-nav-app');
  const navSettingsCopy = await page.locator('#navigation-settings').innerText();
  const navOptions = await page.locator('#preferred-nav-app option').evaluateAll((els) => els.map((el) => el.value));
  record(
    'mobile Settings Navigation picker lists allowlisted apps',
    navOptions.join(',') === 'default,google_maps,apple_maps,waze,copilot,hammer,trucker_path' &&
      /never customer names or notes/i.test(navSettingsCopy) &&
      /System Default or Google\/Apple Maps/i.test(navSettingsCopy),
    navOptions.join(',')
  );
  await page.selectOption('#preferred-nav-app', 'google_maps');
  await page.waitForTimeout(150);
  await page.click('#lock-now-btn');
  await page.waitForSelector('.lock-screen');
  await page.fill('#unlock-pass', 'culligan-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForSelector('.lock-screen', { state: 'detached', timeout: 8000 });
  await page.click('[data-tab="settings"]');
  await page.waitForSelector('#preferred-nav-app');
  record('preferred navigation app persists across lock/unlock', (await page.inputValue('#preferred-nav-app')) === 'google_maps');
  await page.click('[data-tab="route"]');
  await page.waitForSelector('.stop .stop-navigate');
  const navHref = await page.locator('.stop .stop-navigate').first().getAttribute('href');
  const navRel = await page.locator('.stop .stop-navigate').first().getAttribute('rel');
  const navTarget = await page.locator('.stop .stop-navigate').first().getAttribute('target');
  record(
    'mobile Navigate href matches Google Maps and contains zero customer PII',
    /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/.test(navHref || '') &&
      decodeURIComponent(navHref || '').includes('120 Oak St') &&
      !(navHref || '').includes('Oak St Bakery') &&
      !(navHref || '').includes('side door') &&
      navRel === 'noopener noreferrer' &&
      navTarget === '_blank',
    navHref
  );
  await page.click('[data-action="add-stop"]');
  await page.waitForSelector('#f-name');
  await page.fill('#f-name', 'No Address Stop');
  await page.fill('#f-notes', 'Gate code 7788');
  await page.click('[data-action="save-stop"]');
  await page.waitForSelector('.stop');
  const noAddrCard = page.locator('.stop', { hasText: 'No Address Stop' });
  record(
    'Navigate is omitted on a stop without an address or coordinates',
    (await noAddrCard.count()) === 1 && (await noAddrCard.locator('.stop-navigate').count()) === 0,
    'cards=' + (await noAddrCard.count()) + ' nav=' + (await noAddrCard.locator('.stop-navigate').count())
  );
  await noAddrCard.locator('[data-action="edit-stop"]').click();
  await page.waitForSelector('[data-action="delete-stop"]');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-action="delete-stop"]');
  await page.waitForSelector('[data-action="delete-stop"]', { state: 'detached' });
  await page.click('[data-action="add-stop"]');
  await page.waitForSelector('#f-address');
  await page.fill('#f-name', "O'Brien Clinic");
  await page.fill('#f-address', "123 O'Brien Rd, Coeur d'Alene, ID");
  await page.click('[data-action="save-stop"]');
  await page.waitForSelector('.stop');
  const apostropheCard = page.locator('.stop', { hasText: "123 O'Brien Rd" });
  const apostropheNav = apostropheCard.locator('.stop-navigate');
  const apostropheHref = await apostropheNav.getAttribute('href');
  record(
    'mobile Navigate renders for an apostrophe address',
    (await apostropheCard.count()) === 1 &&
      (await apostropheNav.count()) === 1 &&
      (apostropheHref || '').includes('%27') &&
      !(apostropheHref || '').includes("'") &&
      !(apostropheHref || '').includes("O'Brien Clinic"),
    apostropheHref
  );
  await apostropheCard.locator('[data-action="edit-stop"]').click();
  await page.waitForSelector('[data-action="delete-stop"]');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-action="delete-stop"]');
  await page.waitForSelector('[data-action="delete-stop"]', { state: 'detached' });
  await page.screenshot({ path: '/opt/cursor/artifacts/mobile_stop_navigate.png', fullPage: true });

  await enableLiveVoiceTier(page, 'tier3_light');
  const startBtn = page.locator('[data-action="live-voice-start"]');
  const startBox = await startBtn.boundingBox();
  record(
    'Tier 3 shows a sunlight-readable Start Live Voice button at least 56px tall',
    (await startBtn.count()) === 1 && startBox && startBox.height >= 56,
    startBox ? String(startBox.height) : 'missing'
  );

  await page.evaluate(() => {
    window.__qaSpokenHint = false;
    if (typeof speechSynthesis !== 'undefined') {
      const orig = speechSynthesis.speak.bind(speechSynthesis);
      speechSynthesis.speak = (utter) => {
        if (utter && /quiet mode/i.test(String(utter.text || ''))) window.__qaSpokenHint = true;
        return orig(utter);
      };
    }
  });
  await installLiveVoiceMock(page);
  await startBtn.click();
  await page.waitForSelector('#live-voice-bar:not([hidden])');
  await page.waitForFunction(() => {
    const quiet = document.querySelector('[data-action="live-voice-quiet"]');
    const end = document.querySelector('[data-action="live-voice-end"]');
    return !!(quiet && end && quiet.getBoundingClientRect().height >= 52 && end.getBoundingClientRect().height >= 52);
  });
  const listening = await page.locator('#live-voice-bar').innerText();
  const liveVoiceSizes = await page.evaluate(() => {
    const quiet = document.querySelector('[data-action="live-voice-quiet"]');
    const end = document.querySelector('[data-action="live-voice-end"]');
    return {
      quiet: quiet ? quiet.getBoundingClientRect().height : 0,
      end: end ? end.getBoundingClientRect().height : 0
    };
  });
  record(
    'Start Live Voice shows Listening with Quiet and End Call thumb controls',
    /Listening/.test(listening) && liveVoiceSizes.quiet >= 52 && liveVoiceSizes.end >= 52,
    listening + ' quiet=' + liveVoiceSizes.quiet + ' end=' + liveVoiceSizes.end
  );
  await page.waitForFunction(() => /Talking to a customer/.test((document.querySelector('#quiet-mode-hint') || {}).innerText || ''));
  const firstHint = await page.locator('#quiet-mode-hint').innerText();
  const localHintSpoken = await page.evaluate(() => window.__qaSpokenHint === true);
  record(
    'first Live Voice call shows the Quiet Mode tooltip',
    firstHint.includes("Talking to a customer? Say 'quiet mode' or tap Quiet"),
    firstHint
  );
  record('first Live Voice call does not double-speak the Quiet hint with local TTS', localHintSpoken === false);
  await page.screenshot({ path: '/opt/cursor/artifacts/mobile_live_voice_listening.png' });

  await page.evaluate(() => {
    window.__qaLiveVoice.ws.onmessage({ data: JSON.stringify({ type: 'response.output_audio.delta', delta: '' }) });
  });
  await page.waitForFunction(() => /Speaking/.test((document.querySelector('#live-voice-bar') || {}).innerText || ''));
  record('Live Voice bar shows Speaking', /Speaking/.test(await page.locator('#live-voice-bar').innerText()));

  const firstStopId = await page.locator('.stop').first().getAttribute('data-stop-id');
  await page.evaluate(() => { window.__qaNavOpens = []; window.__qaNavOpenBlocked = false; });
  await page.evaluate((stopId) => {
    window.__qaLiveVoice.ws.onmessage({
      data: JSON.stringify({
        type: 'response.function_call_arguments.done',
        name: 'mark_stop_status',
        call_id: 'call_qa_1',
        arguments: JSON.stringify({ stopId, status: 'delivered', counts: { it_5g_purified: 1 } })
      })
    });
  }, firstStopId);
  await page.waitForSelector('#live-voice-toast:not([hidden])');
  const actionToast = await page.locator('#live-voice-toast').innerText();
  const updatingOrDelivered = await page.locator('#live-voice-bar').innerText();
  const liveVoiceLaunch = await page.evaluate(() => (window.__qaNavOpens || [])[0] || {});
  record(
    'mocked voice stop mutation shows Updating or confirmation with Undo and no Will Call',
    (/Updating/.test(updatingOrDelivered) || /Stop updated/.test(actionToast)) && /Undo/.test(actionToast) && !/Will Call/i.test(actionToast),
    actionToast + ' | ' + updatingOrDelivered
  );
  record(
    'Live Voice completion auto-launches the next pending stop with zero PII',
    /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/.test(liveVoiceLaunch.url || '') &&
      decodeURIComponent(liveVoiceLaunch.url || '').includes('410 Pine Ave') &&
      !(liveVoiceLaunch.url || '').includes('Pine Dental') &&
      liveVoiceLaunch.target === '_blank',
    liveVoiceLaunch.url
  );
  await page.click('[data-action="live-voice-undo"]');
  await page.waitForTimeout(100);
  const undonePending = await page.locator('.next-card .stop-name').innerText();
  const undoToastHasButton = await page.locator('#toast').innerText();
  record(
    'Undo toast reverts the mocked voice mutation',
    /Oak St Bakery/.test(undonePending) && /Last change undone/.test(undoToastHasButton) && (await page.locator('#toast button, #live-voice-toast [data-action="live-voice-undo"]').count()) === 0,
    undonePending + ' | ' + undoToastHasButton
  );

  await page.evaluate((stopId) => {
    const payload = {
      type: 'response.function_call_arguments.done',
      name: 'mark_stop_status',
      call_id: 'call_dup_1',
      arguments: JSON.stringify({ stopId, status: 'skipped' })
    };
    window.__qaLiveVoice.ws.onmessage({ data: JSON.stringify(payload) });
    window.__qaLiveVoice.ws.onmessage({
      data: JSON.stringify({
        type: 'response.output_item.done',
        item: { type: 'function_call', name: 'mark_stop_status', call_id: 'call_dup_1', arguments: payload.arguments }
      })
    });
  }, firstStopId);
  await page.waitForTimeout(80);
  const skippedCount = await page.locator('.badge.skipped').count();
  const toolOutputs = await page.evaluate(() => (window.__qaLiveVoice.ws.sent || []).filter((row) => row.includes('function_call_output') && row.includes('call_dup_1')).length);
  record('duplicate call_id tool events mutate the stop only once', skippedCount === 1 && toolOutputs === 1, 'skipped=' + skippedCount + ' outputs=' + toolOutputs);
  await page.click('[data-action="live-voice-undo"]');
  await page.waitForTimeout(80);

  await page.click('[data-tab="settings"]');
  const barOnSettings = await page.locator('#live-voice-bar:not([hidden])').count();
  record('active Live Voice bar stays visible on Settings', barOnSettings === 1 && (await page.locator('[data-action="live-voice-end"]').count()) === 1);
  await page.click('[data-tab="history"]');
  record('active Live Voice bar stays visible on History', (await page.locator('#live-voice-bar:not([hidden])').count()) === 1);
  await page.click('[data-tab="reminders"]');
  record('active Live Voice bar stays visible on Reminders', (await page.locator('#live-voice-bar:not([hidden])').count()) === 1);
  await page.click('[data-tab="route"]');

  await page.click('[data-action="live-voice-quiet"]');
  await page.waitForFunction(() => /Quiet Mode/.test((document.querySelector('#live-voice-bar') || {}).innerText || ''));
  record('Quiet toggle switches the bar to Quiet Mode', /Quiet Mode/.test(await page.locator('#live-voice-bar').innerText()));
  await page.evaluate((stopId) => {
    window.__qaLiveVoice.ws.onmessage({
      data: JSON.stringify({
        type: 'response.function_call_arguments.done',
        name: 'mark_stop_status',
        call_id: 'call_qa_quiet',
        arguments: JSON.stringify({ stopId, status: 'skipped' })
      })
    });
  }, firstStopId);
  await page.waitForTimeout(80);
  const stillPending = await page.locator('.stop').first().innerText();
  const quietSent = await page.evaluate(() => window.__qaLiveVoice.ws.sent || []);
  const quietOutputs = quietSent.filter((row) => row.includes('call_qa_quiet'));
  const responseCreatesAfterQuiet = quietSent.filter((row, idx) => {
    const outputIdx = quietSent.findIndex((item) => item.includes('call_qa_quiet') && item.includes('function_call_output'));
    return outputIdx >= 0 && idx > outputIdx && row.includes('"type":"response.create"');
  });
  record('Quiet Mode hard-blocks voice stop mutations', !/Skipped/.test(stillPending), stillPending);
  record(
    'Quiet Mode blocked tool calls do not send response.create',
    quietOutputs.some((row) => row.includes('function_call_output')) && responseCreatesAfterQuiet.length === 0,
    JSON.stringify({ quietOutputs, responseCreatesAfterQuiet })
  );

  await page.evaluate(() => { window.__qaLiveVoice.ws.close(); });
  await page.waitForFunction(() => /Push-to-Talk Fallback|Reconnecting/.test((document.querySelector('#live-voice-bar') || {}).innerText || ''));
  record('dropped Live Voice socket shows Push-to-Talk Fallback', /Push-to-Talk Fallback|Reconnecting/.test(await page.locator('#live-voice-bar').innerText()));
  await page.waitForSelector('#live-voice-bar', { state: 'hidden', timeout: 3000 });

  await installLiveVoiceMock(page);
  await page.click('[data-action="live-voice-start"]');
  await page.waitForSelector('#live-voice-bar:not([hidden])');
  const repeatHintHidden = await page.locator('#quiet-mode-hint').isHidden();
  record('repeat Live Voice call suppresses the first-time Quiet tooltip', repeatHintHidden);

  await page.click('#lock-now-btn');
  await page.waitForSelector('.lock-screen');
  const lockTeardown = await page.evaluate(() => ({
    barHidden: !document.querySelector('#live-voice-bar') || document.querySelector('#live-voice-bar').hidden || document.querySelector('#live-voice-bar').innerHTML === '',
    closed: window.__qaLiveVoice.closed === true,
    tracksStopped: window.__qaLiveVoice.tracksStopped === true,
    bakery: document.body.innerText.includes('Oak St Bakery')
  }));
  record(
    'Lock Now immediately tears down Live Voice and hides route data',
    lockTeardown.barHidden && lockTeardown.closed && lockTeardown.tracksStopped && lockTeardown.bakery === false,
    JSON.stringify(lockTeardown)
  );
  await page.fill('#unlock-pass', 'culligan-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForSelector('.stop', { timeout: 15000 });

  await installLiveVoiceMock(page, { quotaExhausted: true });
  await page.click('[data-action="live-voice-start"]');
  await page.waitForFunction(() => /Push-to-Talk/.test((document.querySelector('#toast') || {}).innerText || ''));
  const fallbackToast = await page.locator('#toast').innerText();
  const fabVisible = await page.locator('#voice-fab').isVisible();
  record(
    'quota exhaustion falls back to unlimited Push-to-Talk',
    /Push-to-Talk/.test(fallbackToast) && fabVisible && (await page.locator('#live-voice-bar').isHidden()),
    fallbackToast
  );

  const leaked = await page.evaluate(() => {
    const blob = JSON.stringify(localStorage) + JSON.stringify(sessionStorage);
    return /ephemeral-test-secret|Oak St Bakery transcript|input_audio_buffer/.test(blob);
  });
  record('Live Voice stores zero plaintext secrets, audio, or transcripts', leaked === false);
  const barCss = await page.evaluate(() => {
    const rule = [...document.styleSheets].flatMap((sheet) => {
      try { return [...sheet.cssRules]; } catch (_) { return []; }
    }).find((r) => r.selectorText === '.live-voice-bar');
    return rule ? rule.cssText : '';
  });
  record('Live Voice bar docks below the topbar with safe-area clearance', /safe-top/.test(barCss) && /sticky/.test(barCss), barCss);

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(100);
  const briefBlur = await page.evaluate(() => document.body.classList.contains('privacy-blur'));
  const briefLock = await page.locator('.lock-screen').count();
  const briefStops = await page.locator('.stop').count();
  record('brief backgrounding shows privacy blur without locking the driver out', briefBlur && briefLock === 0 && briefStops >= 7);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const clearedBlur = await page.evaluate(() => document.body.classList.contains('privacy-blur'));
  record('returning before the auto-lock timeout clears privacy blur and keeps route data', clearedBlur === false && (await page.locator('.stop').count()) >= 7);

  await page.click('#lock-now-btn');
  await page.waitForSelector('.lock-screen');
  const hiddenDom = await page.locator('#app-view').innerText();
  const lockCopyBg = await page.locator('.lock-screen').innerText();
  record(
    'Lock Now purges the session and hides route data',
    hiddenDom.includes('Oak St Bakery') === false && /password|PIN/i.test(lockCopyBg) && !/passphrase/i.test(lockCopyBg),
    lockCopyBg
  );
  const signOutVisible = await page.locator('[data-action="lock-sign-out"]').count();
  record('lock screen offers Sign out', signOutVisible === 1 && /(^|\n)Sign out(\n|$)/.test(lockCopyBg) && !/Switch account/i.test(lockCopyBg));
  await page.fill('#unlock-pass', 'wrong-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForSelector('#lock-root .danger-text');
  await page.fill('#unlock-pass', 'wrong-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForFunction(() => /did not match|Too many attempts/i.test((document.querySelector('#lock-root .danger-text') || {}).textContent || ''));
  await page.fill('#unlock-pass', 'wrong-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForFunction(() => /Too many attempts/i.test((document.querySelector('#lock-root .danger-text') || {}).textContent || ''));
  const firstCountdown = await page.locator('#lock-root .danger-text').innerText();
  await page.waitForTimeout(1200);
  const laterCountdown = await page.locator('#lock-root .danger-text').innerText();
  record(
    'password lock screen shows a live lockout countdown',
    /Too many attempts/i.test(firstCountdown) && /Too many attempts/i.test(laterCountdown),
    firstCountdown + ' -> ' + laterCountdown
  );
  await page.evaluate(() => {
    const raw = localStorage.getItem('ra_auth_lockout_v1');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    parsed.device.until = 0;
    parsed.device.fails = 0;
    Object.values(parsed.accounts || {}).forEach((rec) => { rec.until = 0; rec.fails = 0; });
    localStorage.setItem('ra_auth_lockout_v1', JSON.stringify(parsed));
  });
  await page.waitForFunction(() => !/Too many attempts/i.test((document.querySelector('#lock-root .danger-text') || {}).textContent || ''));
  await page.fill('#unlock-pass', 'culligan-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForSelector('.stop', { timeout: 15000 });
  record('password unlock restores route after Lock Now', (await page.locator('.stop').count()) >= 7);

  await page.evaluate(() => document.dispatchEvent(new Event('ra-qa-expire-autolock')));
  await page.waitForSelector('.lock-screen');
  record('exceeding the auto-lock timeout purges the in-memory key and locks the session', (await page.locator('.lock-screen').count()) === 1);
  await page.fill('#unlock-pass', 'culligan-pass');
  await page.click('[data-action="unlock-passphrase"]');
  await page.waitForSelector('.stop', { timeout: 15000 });

  await page.click('#lock-now-btn');
  await page.waitForSelector('[data-action="lock-sign-out"]');
  await page.click('[data-action="lock-sign-out"]');
  await page.waitForSelector('[data-action="auth-signin"]');
  const signedOutView = await page.locator('#app-view').innerText();
  const signInCopy = await page.locator('#auth-root').innerText();
  const blankUser = await page.inputValue('#auth-username');
  const blankPass = await page.inputValue('#auth-pass');
  record(
    'lock screen Sign out returns to a blank Username + Password sign-in screen',
    (await page.locator('[data-action="auth-signin"]').count()) === 1 && signedOutView.includes('Oak St Bakery') === false && blankUser === '' && blankPass === '' && !/passphrase/i.test(signInCopy) && !/Culligan|FedEx|culliganqa/i.test(signInCopy)
  );
  await page.fill('#auth-username', 'culliganqa');
  await page.fill('#auth-pass', 'culligan-pass');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('.stop', { timeout: 15000 });

  await page.locator('.next-card [data-action="complete"]').click();
  await page.waitForSelector('.product-row');
  const rows = await page.locator('.product-row').count();
  const dropdown = await page.locator('.product-select').count();
  const stepper = await page.locator('.qty-stepper').count();
  const addBtn = await page.locator('[data-action="add-product-row"]').count();
  record('single-row product logger', rows === 1 && dropdown === 1 && stepper >= 1 && addBtn === 1);

  const options = await page.locator('.product-select option').allTextContents();
  const expected = ['5-Gallon Purified Water', '5-Gallon DI Water', '3-Gallon Purified Water', '1-Gallon DI Water', '50lb Salt', '40lb Salt'];
  record('default product dropdown options', expected.every((name) => options.includes(name)), options.join(', '));

  async function qtyFieldReport() {
    return page.evaluate(() => [...document.querySelectorAll('[data-row-qty], #bottle-returns')].map((el) => ({
      value: el.value,
      placeholder: el.placeholder,
      type: el.type
    })));
  }
  function allEmptyPlaceholders(rows) {
    return rows.length > 0 && rows.every((r) => r.value === '' && r.placeholder === '0' && r.value !== '0' && r.type === 'text');
  }
  const restFields = await qtyFieldReport();
  record('every quantity and Bottle Returns input is empty with placeholder 0 at rest', allEmptyPlaceholders(restFields), JSON.stringify(restFields));

  await page.evaluate(() => {
    document.querySelectorAll('[data-row-qty], #bottle-returns').forEach((el) => { el.value = '0'; });
  });
  await page.click('[data-row-qty="0"]');
  const afterStuckZero = await qtyFieldReport();
  const focused = await page.evaluate(() => {
    const el = document.querySelector('[data-row-qty="0"]');
    return { value: el.value, placeholder: el.placeholder, start: el.selectionStart, end: el.selectionEnd, active: document.activeElement === el };
  });
  record('click/focus clears a stuck 0 so the field is empty', focused.active && focused.value === '' && focused.placeholder === '0' && focused.start === 0 && focused.end === 0, JSON.stringify(focused));
  record('focus sanitizes every quantity and Bottle Returns input', allEmptyPlaceholders(afterStuckZero), JSON.stringify(afterStuckZero));

  await page.click('#bottle-returns');
  const returnsFocus = await page.evaluate(() => {
    const el = document.querySelector('#bottle-returns');
    return { value: el.value, placeholder: el.placeholder, start: el.selectionStart, end: el.selectionEnd };
  });
  record('clicking Bottle Returns focuses an empty placeholder field', returnsFocus.value === '' && returnsFocus.placeholder === '0', JSON.stringify(returnsFocus));

  const qtyInput = page.locator('[data-row-qty="0"]');
  const qtyValue = await qtyInput.inputValue();
  const qtyPlaceholder = await qtyInput.getAttribute('placeholder');
  record('quantity input uses empty value and placeholder 0', qtyValue === '' && qtyPlaceholder === '0', 'value=' + JSON.stringify(qtyValue) + ' placeholder=' + JSON.stringify(qtyPlaceholder));

  await qtyInput.click();
  await page.keyboard.type('5');
  const typedQty = await qtyInput.inputValue();
  record('typing 5 into quantity yields 5, not 05 or 50', typedQty === '5', typedQty);

  await page.selectOption('.product-select', 'it_5g_purified');
  const typedReturns = await page.inputValue('#bottle-returns');
  record('typed eligible water quantity auto-fills bottle returns -5', typedReturns === '-5', typedReturns);

  await page.click('[data-action="add-product-row"]');
  await page.selectOption('.product-row:nth-child(2) .product-select', 'it_1g_di');
  const gallonQty = page.locator('.product-row:nth-child(2) [data-row-qty]');
  await gallonQty.click();
  await page.keyboard.type('3');
  const afterTypedGallon = await page.inputValue('#bottle-returns');
  record('typed 1-Gallon DI Water does not change auto bottle returns', afterTypedGallon === '-5', afterTypedGallon);

  await page.locator('[data-row-qty="0"]').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.locator('[data-row-qty="0"]').blur();
  const clearedValue = await page.locator('[data-row-qty="0"]').inputValue();
  const clearedPlaceholder = await page.locator('[data-row-qty="0"]').getAttribute('placeholder');
  record('clearing and blurring quantity keeps empty placeholder 0', clearedValue === '' && clearedPlaceholder === '0', 'value=' + JSON.stringify(clearedValue));

  await page.click('.product-row:nth-child(1) [data-action="row-inc"]');
  const afterPlus = await page.locator('[data-row-qty="0"]').inputValue();
  record('plus stepper from empty placeholder goes to 1', afterPlus === '1', afterPlus);
  await page.click('.product-row:nth-child(1) [data-action="row-dec"]');
  const afterMinus = await page.locator('[data-row-qty="0"]').inputValue();
  const afterMinusPlaceholder = await page.locator('[data-row-qty="0"]').getAttribute('placeholder');
  record('minus stepper from 1 back to 0 shows empty placeholder, not 0', afterMinus === '' && afterMinusPlaceholder === '0', 'value=' + JSON.stringify(afterMinus));

  await page.click('[data-action="returns-dec"]');
  const returnsMinus = await page.inputValue('#bottle-returns');
  record('bottle returns minus from empty goes to -1', returnsMinus === '-1', returnsMinus);
  await page.click('[data-action="returns-inc"]');
  const returnsZero = await page.inputValue('#bottle-returns');
  const returnsPlaceholder = await page.locator('#bottle-returns').getAttribute('placeholder');
  record('bottle returns stepper back to 0 shows empty placeholder, not 0', returnsZero === '' && returnsPlaceholder === '0', 'value=' + JSON.stringify(returnsZero));

  await page.click('[data-action="close-sheet"]');
  await page.locator('.next-card [data-action="complete"]').click();
  await page.waitForSelector('.product-row');
  await page.selectOption('.product-select', 'it_5g_purified');
  await page.click('[data-action="row-inc"]');
  await page.click('[data-action="row-inc"]');
  const autoReturns = await page.inputValue('#bottle-returns');
  record('bottle returns auto-default for eligible water', autoReturns === '-2', autoReturns);

  await page.click('[data-action="add-product-row"]');
  await page.selectOption('.product-row:nth-child(2) .product-select', 'it_1g_di');
  await page.click('.product-row:nth-child(2) [data-action="row-inc"]');
  const afterGallon = await page.inputValue('#bottle-returns');
  record('1-Gallon DI Water does not change auto bottle returns', afterGallon === '-2', afterGallon);

  await page.click('#bottle-returns');
  await page.locator('#bottle-returns').evaluate((el) => {
    el.value = '-1';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('.product-row:nth-child(1) [data-action="row-inc"]');
  const manual = await page.inputValue('#bottle-returns');
  record('manual bottle returns edit is respected', manual === '-1', manual);

  await page.fill('#c-note', 'closed');
  await page.focus('#c-note');
  await page.keyboard.press('Enter');
  const noteVal = await page.inputValue('#c-note');
  const stillOpen = await page.locator('[data-action="save-complete"]').count();
  const activeId = await page.evaluate(() => document.activeElement && document.activeElement.id);
  record('Notes Enter keeps text, blurs, does not complete', noteVal === 'closed' && stillOpen === 1 && activeId !== 'c-note', 'active=' + activeId);

  await page.click('[data-action="save-complete"]');
  await page.waitForSelector('[data-action="save-complete"]', { state: 'detached' });
  if (await page.locator('[data-action="dismiss-auto-nav"]').count()) {
    await page.click('[data-action="dismiss-auto-nav"]');
  }
  await page.locator('.next-card [data-action="attempted"]').click();
  await page.waitForSelector('[data-action="save-attempted"]');
  await page.fill('#c-note', 'closed');
  await page.click('[data-action="save-attempted"]');
  await page.waitForSelector('.badge.attempted');
  const attemptedBadge = await page.locator('.badge.attempted').count();
  const summaryAttempted = await page.locator('.stat span', { hasText: 'Attempted' }).count();
  record('Attempted — Nothing Delivered status', attemptedBadge > 0 && summaryAttempted > 0);
  const routeCopy = await page.locator('#app-view').innerText();
  record('route summary keeps stop totals and hides employee pay', /Delivered/.test(routeCopy) && /Attempted/.test(routeCopy) && !/Est\. pay|Hourly Pay|Payment schedule/i.test(routeCopy));

  await page.click('[data-tab="history"]');
  const historyDay = await page.evaluate(() => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  });
  await page.selectOption('#history-date', historyDay);
  await page.waitForSelector('[data-action="export-daily-csv"]');
  const culliganCsvDownload = page.waitForEvent('download');
  await page.click('[data-action="export-daily-csv"]');
  const culliganCsvFile = await culliganCsvDownload;
  const culliganCsvText = await (await import('node:fs/promises')).readFile(await culliganCsvFile.path(), 'utf8');
  record(
    'Culligan CSV export keeps numeric negatives, Account #, and per-product Shift Summary totals',
    culliganCsvText.includes('"Account #"') &&
      culliganCsvText.includes('Shift Summary') &&
      culliganCsvText.includes('"Total pieces"') &&
      culliganCsvText.includes('"5-Gallon Purified Water"') &&
      culliganCsvText.includes('"Bottle Returns"') &&
      /"Bottle Returns","-\d+"/.test(culliganCsvText) &&
      /"5-Gallon Purified Water Returns","-\d+"/.test(culliganCsvText) &&
      !/"'-\d/.test(culliganCsvText),
    culliganCsvText.slice(-500)
  );

  await page.click('[data-tab="settings"]');
  await page.click('[data-action="set-pin"]');
  await page.waitForSelector('#pin-sheet');
  await page.fill('#pin-sheet', '2468');
  await page.click('[data-action="save-pin"]');
  await page.waitForTimeout(300);
  await page.click('#lock-now-btn');
  await page.waitForSelector('.lock-screen');
  const lockCopy = await page.locator('.lock-screen').innerText();
  record('PIN lock screen', lockCopy.includes('Enter your PIN to unlock route data.'));

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const blurred = await page.evaluate(() => document.body.classList.contains('privacy-blur'));
  record('privacy blur when backgrounded/locked', blurred);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  for (const key of ['2', '4', '6', '8', 'OK']) {
    await page.click(`.pin-key[data-key="${key}"]`);
  }
  await page.waitForSelector('.lock-screen', { state: 'detached', timeout: 8000 });
  record('PIN unlock restores route data', (await page.locator('.lock-screen').count()) === 0);

  await page.click('[data-tab="route"]');
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="take-manifest-photo"]');
  const takePhoto = await page.locator('[data-action="take-manifest-photo"]').innerText();
  const uploadPhoto = await page.locator('[data-action="upload-manifest-photo"]').innerText();
  const uploadCapture = await page.getAttribute('#manifest-upload-input', 'capture');
  const fallbackCapture = await page.getAttribute('#manifest-camera-fallback', 'capture');
  const fallbackAccept = await page.getAttribute('#manifest-camera-fallback', 'accept');
  const uploadAccept = await page.getAttribute('#manifest-upload-input', 'accept');
  record(
    'Take Photo and Upload Photo are separate actions',
    takePhoto.includes('Take Photo') && uploadPhoto.includes('Upload Photo') && uploadCapture == null && fallbackCapture === 'environment' && /jpe?g/i.test(fallbackAccept || '') && !/image\/\*/.test(fallbackAccept || '')
  );
  record(
    'manifest picker accepts JPG, PNG, and WebP',
    /jpe?g/i.test(uploadAccept || '') && /png/i.test(uploadAccept || '') && /webp/i.test(uploadAccept || '') && !/heic|heif|image\/\*/i.test(uploadAccept || ''),
    uploadAccept
  );

  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 320, 240);
    const stream = canvas.captureStream(5);
    window.__qaStream = stream;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      window.__qaConstraints = constraints;
      return stream;
    };
  });
  await page.click('[data-action="take-manifest-photo"]');
  await page.waitForSelector('#manifest-camera-video');
  const snapVisible = await page.locator('[data-action="snap-manifest-photo"]').count();
  const constraints = await page.evaluate(() => window.__qaConstraints);
  record(
    'Take Photo opens in-app camera viewfinder',
    snapVisible === 1 && constraints && constraints.audio === false && constraints.video && constraints.video.facingMode && constraints.video.facingMode.ideal === 'environment'
  );
  await page.click('[data-action="cancel-camera"]');
  const tracksStopped = await page.evaluate(() => window.__qaStream.getTracks().every((t) => t.readyState === 'ended'));
  record('Cancel stops camera tracks', tracksStopped);

  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new Error('denied'); };
  });
  const fallbackClicked = page.waitForEvent('filechooser', { timeout: 10000 }).then(() => true).catch(() => false);
  await page.click('[data-action="take-manifest-photo"]');
  record('Take Photo falls back to camera file input when getUserMedia fails', await fallbackClicked);

  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    canvas.getContext('2d').fillRect(0, 0, 320, 240);
    const stream = canvas.captureStream(5);
    navigator.mediaDevices.getUserMedia = async () => stream;
  });
  await page.click('[data-action="take-manifest-photo"]');
  await page.waitForSelector('#manifest-camera-video');
  await page.click('[data-action="cancel-camera"]');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(100);
  record(
    'getUserMedia settle does not leave a stale picker bypass, and brief backgrounding does not lock',
    (await page.evaluate(() => document.body.classList.contains('privacy-blur'))) && (await page.locator('.lock-screen').count()) === 0
  );
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  if (await page.locator('[data-action="close-sheet"]').count()) {
    await page.click('[data-action="close-sheet"]');
  }

  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const chooserPromise = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  const chooser = await chooserPromise;
  await chooser.setFiles([]);
  await page.waitForTimeout(50);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(100);
  record(
    'canceled file picker and window focus re-arm privacy blur without an instant lock',
    (await page.evaluate(() => document.body.classList.contains('privacy-blur'))) && (await page.locator('.lock-screen').count()) === 0
  );
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  if (await page.locator('[data-action="close-sheet"]').count()) {
    await page.click('[data-action="close-sheet"]');
  }

  await page.click('[data-action="scan-manifest"]');
  const failsafeChooser = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await failsafeChooser;
  await page.waitForTimeout(10100);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(100);
  record(
    '10s failsafe disarms a stale intentional picker without locking on a brief app switch',
    (await page.evaluate(() => document.body.classList.contains('privacy-blur'))) && (await page.locator('.lock-screen').count()) === 0
  );
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  if (await page.locator('[data-action="close-sheet"]').count()) {
    await page.click('[data-action="close-sheet"]');
  }

  async function jpegFile(name, width, height, label) {
    const dataUrl = await page.evaluate(async ({ width, height, label }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#111111';
      ctx.font = Math.max(28, Math.round(width / 28)) + 'px sans-serif';
      ctx.fillText(label, 40, Math.round(height / 4));
      ctx.fillText('101 Test Mart 10 Oak St', 40, Math.round(height / 4) + 80);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(blob);
      });
    }, { width, height, label });
    return {
      name,
      mimeType: 'image/jpeg',
      buffer: Buffer.from(dataUrl.split(',')[1], 'base64')
    };
  }

  const scanMock = {
    calls: [],
    successes: 0,
    failPages: new Set(),
    hold: null,
    stopsForSuccess(n) {
      if (n === 1) return [{ stopNumber: '101', customerName: 'Alpha Mart', address: '10 Oak St', notes: '', products: [] }];
      if (n === 2) return [{ stopNumber: '202', customerName: 'Bravo Shop', address: '20 Pine St', notes: '', products: [] }];
      return [{ stopNumber: '303', customerName: 'Charlie Depot', address: '30 Cedar St', notes: '', products: [] }];
    }
  };

  await page.route('https://route-assistant.curtis-jesse22.workers.dev/**', async (route) => {
    const request = route.request();
    const origin = request.headers().origin || '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Live-Voice-Entitlement',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Content-Type': 'application/json'
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors, body: '' });
      return;
    }
    if (request.url().includes('/health')) {
      await route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, configured: true }) });
      return;
    }
    if (request.url().includes('/api/manifest-scan')) {
      scanMock.calls.push(request.postDataJSON());
      const callNumber = scanMock.calls.length;
      if (scanMock.hold) await scanMock.hold;
      if (scanMock.failPages.has(callNumber)) {
        await route.fulfill({
          status: 504,
          headers: cors,
          body: JSON.stringify({ code: 'TIMEOUT', error: 'Manifest scan timed out. The scan helper took too long. Retry this page.' })
        });
        return;
      }
      scanMock.successes += 1;
      await route.fulfill({
        status: 200,
        headers: cors,
        body: JSON.stringify({ stops: scanMock.stopsForSuccess(scanMock.successes) })
      });
      return;
    }
    await route.fulfill({ status: 404, headers: cors, body: JSON.stringify({ error: 'missing' }) });
  });

  await page.click('[data-tab="route"]');
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const uploadMultiple = await page.getAttribute('#manifest-upload-input', 'multiple');
  record('manifest upload input accepts multiple photos', uploadMultiple !== null);

  const page1 = await jpegFile('manifest-page-1.jpg', 4000, 3000, 'PAGE 1');
  const page2 = await jpegFile('manifest-page-2.jpg', 1800, 2400, 'PAGE 2');
  const page3 = await jpegFile('manifest-page-3.jpg', 1200, 900, 'PAGE 3');

  const multiChooserPromise = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  const multiChooser = await multiChooserPromise;
  record('upload file chooser allows selecting multiple manifest photos', multiChooser.isMultiple());
  await multiChooser.setFiles([page1, page2]);
  await page.waitForSelector('.scan-page');
  record(
    'selecting multiple photos queues each page',
    (await page.locator('.scan-page').count()) === 2 && (await page.locator('text=Scan 2 pages').count()) === 1
  );

  const addChooserPromise = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  const addChooser = await addChooserPromise;
  await addChooser.setFiles([page3]);
  await page.waitForFunction(() => document.querySelectorAll('.scan-page').length === 3);
  record('Add more pages appends another queued photo', (await page.locator('.scan-page').count()) === 3);

  await page.click('[data-action="remove-manifest-page"][data-index="1"]');
  await page.waitForFunction(() => document.querySelectorAll('.scan-page').length === 2);
  record('a queued page can be removed without clearing the rest', (await page.locator('.scan-page').count()) === 2);

  const addBackPromise = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await addBackPromise).setFiles([page2]);
  await page.waitForFunction(() => document.querySelectorAll('.scan-page').length === 3);

  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set();
  let releaseScan;
  scanMock.hold = new Promise((resolve) => { releaseScan = resolve; });
  const scanStarted = page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('text=Scanning page 1 of 3', { timeout: 8000 });
  const firstProgress = await page.locator('.sheet [role="status"]').innerText();
  releaseScan();
  scanMock.hold = null;
  await page.waitForFunction(() => /Page 1 of 3 done/.test(document.body.innerText) && /Scanning page 2 of 3/.test(document.body.innerText), { timeout: 8000 });
  const secondProgress = await page.locator('body').innerText();
  await scanStarted;
  await page.waitForSelector('#scan-review', { timeout: 20000 });
  await page.click('[data-action="import-scanned-stops"]');
  await page.waitForFunction(() => !document.querySelector('#sheet-root').innerHTML, { timeout: 8000 });
  const mergedCopy = await page.locator('#app-view').innerText();
  const posted = scanMock.calls[0] && scanMock.calls[0].imageDataUrl;
  const compressed = posted ? await page.evaluate(async (dataUrl) => {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve({ width: el.naturalWidth, height: el.naturalHeight });
      el.onerror = reject;
      el.src = dataUrl;
    });
    return { ...img, chars: dataUrl.length, jpeg: dataUrl.startsWith('data:image/jpeg') };
  }, posted) : null;
  record(
    'sequential scan shows page progress and merges stops in page order',
    /Scanning page 1 of 3/.test(firstProgress) &&
      /Page 1 of 3 done/.test(secondProgress) &&
      /Scanning page 2 of 3/.test(secondProgress) &&
      mergedCopy.indexOf('Alpha Mart') !== -1 &&
      mergedCopy.indexOf('Alpha Mart') < mergedCopy.indexOf('Bravo Shop') &&
      mergedCopy.indexOf('Bravo Shop') < mergedCopy.indexOf('Charlie Depot'),
    mergedCopy
  );
  record(
    'high-res phone photo is resized to a sharp JPEG under the payload cap',
    !!(compressed && compressed.jpeg && compressed.width <= 2048 && compressed.height <= 2048 && compressed.chars < 2200000 && compressed.width >= 1500),
    JSON.stringify(compressed)
  );

  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set([2, 3, 4]);
  scanMock.hold = null;
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const failChooserPromise = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await failChooserPromise).setFiles([page1, page2]);
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('[data-action="retry-scan"]', { timeout: 20000 });
  const failCopy = await page.locator('.sheet').innerText();
  const stopsAfterPartial = await page.locator('.stop').count();
  record(
    'a failed page keeps earlier extracted stops and names the failed page',
    /Page 1/.test(failCopy) && /Scanned/.test(failCopy) && /Page 2 of 2 failed/.test(failCopy) && /timed out/i.test(failCopy) && /Retry failed page/.test(failCopy) && /Import scanned stops/.test(failCopy) && stopsAfterPartial === 10,
    failCopy + ' | stops=' + stopsAfterPartial
  );
  record(
    'partial failure with no queued pages shows Retry without a duplicate Scan button',
    (await page.locator('[data-action="retry-scan"]').count()) === 1 &&
      (await page.locator('[data-action="scan-manifest-pages"]').count()) === 0 &&
      !/Scan \d+ pages?/.test(failCopy)
  );

  scanMock.failPages = new Set();
  await page.click('[data-action="retry-scan"]');
  await page.waitForSelector('#scan-review', { timeout: 20000 });
  await page.click('[data-action="import-scanned-stops"]');
  await page.waitForFunction(() => !document.querySelector('#sheet-root').innerHTML, { timeout: 8000 });
  const afterRetry = await page.locator('#app-view').innerText();
  record(
    'retrying the failed page imports merged stops without dropping the successful page',
    /Alpha Mart/.test(afterRetry) && /Bravo Shop/.test(afterRetry)
  );

  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set([2, 3, 4]);
  scanMock.hold = null;
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const removeFailChooser = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await removeFailChooser).setFiles([page1, page2]);
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('[data-action="retry-scan"]', { timeout: 20000 });
  await page.click('[data-action="remove-manifest-page"][data-index="1"]');
  await page.waitForSelector('[data-action="import-scanned-stops"]');
  const afterRemoveCopy = await page.locator('.sheet').innerText();
  record(
    'removing a failed page after partial success keeps the Import scanned stops button',
    /Import scanned stops/.test(afterRemoveCopy) &&
      (await page.locator('[data-action="import-scanned-stops"]').count()) === 1 &&
      (await page.locator('[data-action="retry-scan"]').count()) === 0 &&
      (await page.locator('.scan-page').count()) === 1,
    afterRemoveCopy
  );
  await page.click('[data-action="import-scanned-stops"]');
  await page.waitForFunction(() => !document.querySelector('#sheet-root').innerHTML, { timeout: 8000 });
  const afterRemoveImport = await page.locator('#app-view').innerText();
  record(
    'Import scanned stops still works after the failed page is removed',
    /Alpha Mart/.test(afterRemoveImport)
  );

  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set([2]);
  scanMock.hold = null;
  const stopsBeforeClose = await page.locator('.stop').count();
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const closeChooser = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await closeChooser).setFiles([page1, page2]);
  const queuedPrimary = await page.locator('[data-action="take-manifest-photo"]').getAttribute('class');
  record(
    'queued pages demote Add page photo so Scan stays the primary CTA',
    /\bghost\b/.test(queuedPrimary || '') && (await page.locator('[data-action="scan-manifest-pages"]').count()) === 1
  );
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('[data-action="retry-scan"]', { timeout: 20000 });
  await page.click('[data-action="close-sheet"]');
  await page.waitForFunction(() => !document.querySelector('#sheet-root').innerHTML, { timeout: 8000 });
  const stopsAfterClose = await page.locator('.stop').count();
  record(
    'Close discards a partial scan without silently importing extracted stops',
    stopsAfterClose === stopsBeforeClose
  );

  const overflowScan = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  record('multi-page scanner layout has zero horizontal overflow', overflowScan);

  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set();
  scanMock.stopsForSuccess = () => ([
    { stopNumber: '00128456', accountNumber: '', customerName: 'Acme Bottling', address: '123 Sample St', notes: '', products: [] },
    { stopNumber: 'T14', accountNumber: '00120002', customerName: 'Sample Cafe', address: '9 Sample Ave', notes: '', products: [] }
  ]);
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const accountChooser = page.waitForEvent('filechooser', { timeout: 3000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await accountChooser).setFiles([page1]);
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('#scan-review', { timeout: 20000 });
  const reviewAccount = await page.inputValue('[data-review-account="0"]');
  const reviewStop = await page.inputValue('[data-review-stop="0"]');
  const reviewAccount2 = await page.inputValue('[data-review-account="1"]');
  record(
    'scan review maps leading-zero account numbers and leaves Stop Number blank without a route code',
    reviewAccount === '00128456' && reviewStop === '' && reviewAccount2 === '00120002',
    reviewAccount + ' / ' + reviewStop + ' / ' + reviewAccount2
  );
  await page.fill('[data-review-account="0"]', '00128456');
  await page.click('[data-action="import-scanned-stops"]');
  await page.waitForFunction(() => !document.querySelector('#sheet-root').innerHTML, { timeout: 8000 });
  if (await page.locator('#past-due-review-modal').count()) {
    await page.click('[data-action="past-due-done"]');
  }
  const importedText = await page.locator('#app-view').innerText();
  record('imported scanned stop keeps Account # 00128456', importedText.includes('Acme Bottling') && importedText.includes('00128456'));

  const searchBox = page.locator('#today-search');
  record('Today search is a full-width search field', (await searchBox.count()) === 1 && (await searchBox.getAttribute('type')) === 'search');
  await searchBox.fill('128456');
  await page.waitForTimeout(150);
  const searchHit = await page.locator('#app-view').innerText();
  record('searching 128456 finds account 00128456', searchHit.includes('Acme Bottling') && (await page.locator('#stop-detail').count()) === 1);
  if (await page.locator('#stop-detail [data-action="close-sheet"]').count()) {
    await page.click('#stop-detail [data-action="close-sheet"]');
  }
  await page.fill('#today-search', 'zzzz-no-match');
  await page.waitForSelector('#today-search-empty');
  const emptySearch = await page.locator('#today-search-empty').innerText();
  record('unmatched search shows empty state without an in-card Clear button', emptySearch.includes('No stops today match') && (await page.locator('#today-search-empty [data-action="clear-today-search"]').count()) === 0);
  await page.locator('.today-search [data-action="clear-today-search"]').click();
  await page.waitForSelector('#today-search-empty', { state: 'detached', timeout: 8000 });
  record('Clear restores the full Today list', (await page.locator('.stop').count()) > 1 && (await page.inputValue('#today-search')) === '');

  await page.locator('.next-card [data-action="complete"]').click();
  await page.waitForSelector('[data-action="save-complete"]');
  await page.click('[data-action="save-complete"]');
  await page.waitForSelector('[data-action="save-complete"]', { state: 'detached' });
  record(
    'Complete with 0 pieces saves Delivered the same way as main',
    (await page.locator('#zero-piece-prompt').count()) === 0 && (await page.locator('.badge.done').count()) > 0
  );

  async function pngFile(name, width, height, label) {
    const dataUrl = await page.evaluate(async ({ width, height, label }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#111111';
      ctx.font = '28px sans-serif';
      ctx.fillText(label, 20, 40);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(blob);
      });
    }, { width, height, label });
    return {
      name,
      mimeType: 'image/png',
      buffer: Buffer.from(dataUrl.split(',')[1], 'base64')
    };
  }

  const pngPage = await pngFile('manifest-page-2.png', 800, 600, 'PAGE PNG');
  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set();
  scanMock.stopsForSuccess = (n) => (n === 1
    ? [{ stopNumber: 'T3', accountNumber: '00120003', customerName: 'Sample Library', address: '75 Sample St', notes: '', products: [] }]
    : [{ stopNumber: 'T4', accountNumber: '00120004', customerName: 'Sample Gym', address: '330 Sample St', notes: '', products: [] }]);
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const mixedChooser = page.waitForEvent('filechooser', { timeout: 8000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await mixedChooser).setFiles([page1, pngPage]);
  await page.waitForFunction(() => document.querySelectorAll('.scan-page').length === 2);
  record('mixed JPG and PNG pages can be queued together', (await page.locator('.scan-page').count()) === 2);
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('#scan-review', { timeout: 25000 });
  const mixedPosted = scanMock.calls.every((call) => String(call.imageDataUrl || '').startsWith('data:image/jpeg'));
  record('JPG and PNG pages are both transcoded to JPEG before upload', scanMock.calls.length === 2 && mixedPosted, JSON.stringify(scanMock.calls.map((c) => String(c.imageDataUrl || '').slice(0, 23))));
  await page.click('[data-action="close-sheet"]');

  const badHeic = { name: 'page.HEIC', mimeType: '', buffer: Buffer.from('not-a-supported-photo') };
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const heicChooser = page.waitForEvent('filechooser', { timeout: 8000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await heicChooser).setFiles([badHeic]);
  await page.waitForSelector('.sheet [role="alert"]');
  const heicCopy = await page.locator('.sheet').innerText();
  record(
    'picking a HEIC file fails fast with the JPG/PNG/WebP choose message',
    heicCopy.includes('Choose a JPG, PNG, or WebP photo.') && (await page.locator('.scan-page').count()) === 0,
    heicCopy.slice(0, 240)
  );
  await page.click('[data-action="close-sheet"]');

  const badJpg = { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not-a-jpeg-file') };
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const badChooser = page.waitForEvent('filechooser', { timeout: 8000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await badChooser).setFiles([page1, badJpg]);
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('[data-action="retry-scan"]', { timeout: 20000 });
  const badCopy = await page.locator('.sheet').innerText();
  record(
    'an unreadable photo fails with a plain error and does not block the other page',
    badCopy.includes('Couldn\'t read this photo. Try retaking it, or upload a JPG or PNG.') && /Scanned|Page 1/i.test(badCopy),
    badCopy.slice(0, 240)
  );
  await page.click('[data-action="close-sheet"]');

  scanMock.calls = [];
  scanMock.successes = 0;
  scanMock.failPages = new Set();
  scanMock.stopsForSuccess = () => ([
    { stopNumber: 'T0', accountNumber: '00120010', customerName: 'Skip Stop', address: '1 Sample St', notes: 'Per: 4', products: [] },
    { stopNumber: 'T', accountNumber: '00120011', customerName: 'Bare Stop', address: '2 Sample St', notes: 'Per: 5', products: [] },
    { stopNumber: 'T11', accountNumber: '00120012', customerName: 'Acme Bottling', address: '123 Sample St', notes: 'Per: 0', products: [] },
    { stopNumber: 'T12', accountNumber: '00120013', customerName: 'Sample Cafe', address: '9 Sample Ave', per: 2, products: [] },
    { stopNumber: 'T13', accountNumber: '00120014', customerName: 'Sample Library', address: '75 Sample St', notes: 'PER:2', products: [] },
    { stopNumber: 'T14', accountNumber: '00120015', customerName: 'Sample Gym', address: '330 Sample St', notes: 'Per 3', products: [] },
    { stopNumber: 'T15', accountNumber: '00120016', customerName: 'Sample Depot', address: '1 Sample Rd', notes: 'Side door', products: [] }
  ]);
  await page.click('[data-action="scan-manifest"]');
  await page.waitForSelector('[data-action="upload-manifest-photo"]');
  const pastDueChooser = page.waitForEvent('filechooser', { timeout: 8000 });
  await page.click('[data-action="upload-manifest-photo"]');
  await (await pastDueChooser).setFiles([page1]);
  await page.click('[data-action="scan-manifest-pages"]');
  await page.waitForSelector('#scan-review', { timeout: 20000 });
  const reviewCopy = await page.locator('#scan-review').innerText();
  record(
    'Culligan scan review silently drops T0 and bare T rows',
    !reviewCopy.includes('Skip Stop') && !reviewCopy.includes('Bare Stop') && reviewCopy.includes('Sample Cafe') && !/excluded/i.test(reviewCopy),
    reviewCopy.slice(0, 240)
  );
  await page.click('[data-action="import-scanned-stops"]');
  await page.waitForSelector('#past-due-review-modal', { timeout: 8000 });
  const scanPastDue = await page.locator('#past-due-review-modal').innerText();
  const scanPastDueRows = await page.locator('.past-due-row').count();
  record(
    'one scan past-due sheet lists every Per >= 2 stop and drops none',
    (await page.locator('#past-due-review-modal').count()) === 1 &&
      scanPastDueRows === 3 &&
      scanPastDue.includes('00120013') &&
      scanPastDue.includes('00120014') &&
      scanPastDue.includes('00120015') &&
      !scanPastDue.includes('00120012') &&
      !scanPastDue.includes('00120016') &&
      !scanPastDue.includes('Skip Stop') &&
      !scanPastDue.includes('Bare Stop'),
    scanPastDue.slice(0, 260)
  );
  await page.click('[data-action="past-due-done"]');
  await page.waitForSelector('#past-due-review-modal', { state: 'detached' });
  const afterScanImport = await page.locator('#app-view').innerText();
  record(
    'T0 and bare T scan rows stay off the Today list with no exclusion notice',
    !afterScanImport.includes('Skip Stop') && !afterScanImport.includes('Bare Stop') && afterScanImport.includes('Sample Cafe') && !/excluded/i.test(afterScanImport)
  );

  await page.unroute('https://route-assistant.curtis-jesse22.workers.dev/**');

  await page.click('[data-tab="settings"]');
  page.once('dialog', async (dialog) => { await dialog.accept(); });
  await page.click('[data-action="wipe-all"]');
  await page.waitForTimeout(400);
  await page.click('[data-tab="route"]');
  const wiped = await page.locator('text=No stops yet').count();
  record('Wipe Current Account Data returns to empty start', wiped > 0);

  await page.click('[data-action="logout"]');
  await page.waitForSelector('[data-action="auth-signin"]');
  await page.fill('#auth-username', 'fedexqa');
  await page.fill('#auth-pass', 'fedex-qa-pass');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('.stop', { timeout: 15000 });
  const stillFedex = await page.locator('.stop-name').first().innerText();
  const culliganLeak = await page.locator('text=Oak St Bakery').count();
  record('logging back into FedEx shows only FedEx stops', stillFedex.includes('380-3026') && culliganLeak === 0, stillFedex);

  await page.click('[data-tab="settings"]');
  await page.waitForSelector('text=Team / Admins');
  const teamCopy = await page.locator('text=Team / Admins').count();
  record('admin settings show Team / Admins for the first client user', teamCopy > 0);
  const fedexSettings = await page.locator('#app-view').innerText();
  record(
    'signed-in FedEx settings hide the Culligan preset and other clients',
    !/Load Culligan Test Preset|Culligan|Switch Account|passphrase/i.test(fedexSettings) && fedexSettings.includes('Lock Now') && fedexSettings.includes('30 minutes')
  );
  record(
    'Settings Billing Schedule shows saved plan without payroll fields',
    fedexSettings.includes('Billing Schedule') &&
      fedexSettings.includes('Tier 2 — Push-to-Talk Voice AI') &&
      fedexSettings.includes('$7.99/mo') &&
      fedexSettings.includes('Cancel anytime — access continues through the end of your billing cycle. No payment details are collected inside the app.') &&
      !/Hourly \(\$\/hr\)|Per stop|Pay period frequency|Payment schedule|Est\. pay/i.test(fedexSettings)
  );
  const settingsInputs = await page.locator('#app-view input').evaluateAll((els) => els.map((el) => ({
    id: el.id, name: el.name, type: el.type, autocomplete: el.autocomplete, placeholder: el.placeholder
  })));
  record(
    'Settings has zero card, CVV, bank, routing, or ACH inputs',
    settingsInputs.every((el) => !/card|cvv|cvc|routing|iban|ach|bank|account.?number/i.test([el.id, el.name, el.autocomplete, el.placeholder].join(' '))),
    JSON.stringify(settingsInputs)
  );
  await page.locator('#billing-schedule').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/opt/cursor/artifacts/mobile_settings_billing_schedule.png', fullPage: true });
  await page.click('[data-action="billing-cadence"][data-cadence="biannual"]');
  await page.click('[data-action="billing-tier"][data-tier="tier1_text"]');
  await page.click('[data-action="save-billing"]');
  await page.waitForFunction(() => /Billing plan saved/i.test((document.querySelector('#toast') || {}).textContent || ''));
  const savedBilling = await page.locator('#billing-schedule').innerText();
  record('admin can edit and save the Settings billing plan', savedBilling.includes('Tier 1 — Text-Only') && savedBilling.includes('$28.44 / 6 mo'));

  const csvDownload = page.waitForEvent('download');
  await page.click('[data-action="export-daily-csv"]');
  const csvFile = await csvDownload;
  const csvPath = await csvFile.path();
  const csvText = await (await import('node:fs/promises')).readFile(csvPath, 'utf8');
  record(
    'CSV export keeps delivery totals and omits employee pay rows',
    csvText.includes('380-3026') && csvText.includes('"Account #"') && csvText.includes('Shift Summary') && csvText.includes('Delivered stops') &&
      !/Hourly Pay|Stop Pay|Piece Pay|Pallet Pay|Flat Day Rate|Estimated Total Pay|Pay Summary/.test(csvText)
  );
  const xlsxDownload = page.waitForEvent('download');
  await page.click('[data-action="export-xlsx"]');
  const xlsxFile = await xlsxDownload;
  const xlsxPath = await xlsxFile.path();
  const xlsxBytes = await (await import('node:fs/promises')).readFile(xlsxPath);
  const xlsxText = new TextDecoder().decode(xlsxBytes);
  record(
    'xlsx export keeps text stop numbers and omits employee pay rows',
    xlsxText.includes('t="inlineStr"') && xlsxText.includes('380-3026') && xlsxText.includes('Shift Summary') &&
      !/Hourly Pay|Stop Pay|Piece Pay|Pallet Pay|Flat Day Rate|Estimated Total Pay|Pay Summary/.test(xlsxText)
  );
  await page.click('[data-action="team-toggle-role"][data-username="fedexqa"]');
  await page.waitForSelector('#team-admin-pass');
  const teamPassType = await page.getAttribute('#team-admin-pass', 'type');
  record('team role change uses a masked password field', teamPassType === 'password');
  await page.fill('#team-admin-pass', 'fedex-qa-pass');
  await page.click('[data-action="team-action-confirm"]');
  await page.waitForTimeout(400);
  const lastAdminBlocked = await page.locator('#toast').innerText().catch(() => '');
  record('demoting the last admin is blocked in the UI', /at least one admin/i.test(lastAdminBlocked), lastAdminBlocked);
  if (await page.locator('[data-action="team-action-cancel"]').count()) {
    await page.click('[data-action="team-action-cancel"]');
  }
  await page.waitForFunction(() => document.querySelector('#toast') && document.querySelector('#toast').hidden);

  await page.waitForSelector('#team-username');
  await page.fill('#team-username', 'fedex-driver');
  await page.fill('#team-pass', 'fedex-driver-pass');
  await page.selectOption('#team-role', 'driver');
  await page.click('[data-action="team-add"]');
  await page.waitForSelector('text=fedex-driver', { timeout: 15000 });
  await page.click('[data-action="logout"]');
  await page.waitForSelector('[data-action="auth-signin"]');
  for (let i = 0; i < 3; i++) {
    await page.fill('#auth-username', 'fedex-driver');
    await page.fill('#auth-pass', 'wrong-driver');
    await page.click('[data-action="auth-signin"]');
    await page.waitForSelector('.danger-text');
  }
  await page.click('[data-action="admin-unlock-open"]');
  await page.waitForSelector('#admin-unlock-form');
  const adminLockCopy = await page.locator('#auth-root').innerText();
  if (/Try again in \d+s/.test(adminLockCopy)) await page.waitForTimeout(6000);
  await page.fill('#admin-target', 'fedex-driver');
  await page.fill('#admin-username', 'fedexqa');
  await page.fill('#admin-pass', 'fedex-qa-pass');
  await page.waitForTimeout(200);
  if ((await page.inputValue('#admin-username')) !== 'fedexqa') await page.fill('#admin-username', 'fedexqa');
  await page.click('[data-action="admin-clear-lockout"]');
  try {
    await page.waitForFunction(() => /Lockout cleared/i.test((document.querySelector('#auth-root') || {}).innerText || ''), { timeout: 20000 });
  } catch (err) {
    throw new Error('admin clear UI: ' + (await page.locator('#auth-root').innerText()) + ' fields=' + JSON.stringify(await page.evaluate(() => ({
      target: document.querySelector('#admin-target') && document.querySelector('#admin-target').value,
      admin: document.querySelector('#admin-username') && document.querySelector('#admin-username').value,
      passLen: document.querySelector('#admin-pass') && document.querySelector('#admin-pass').value.length
    }))));
  }
  await page.fill('#auth-username', 'fedex-driver');
  await page.fill('#auth-pass', 'fedex-driver-pass');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
  record('client admin can clear a driver lockout from the sign-in screen', (await page.locator('[data-action="load-sample"]').count()) > 0);

  await page.click('[data-action="logout"]');
  await page.click('[data-action="admin-unlock-open"]');
  await page.fill('#admin-target', 'fedex-driver');
  await page.fill('#admin-username', 'fedexqa');
  await page.fill('#admin-pass', 'fedex-qa-pass');
  await page.fill('#admin-temp-pass', 'temp-driver-pass');
  if ((await page.inputValue('#admin-username')) !== 'fedexqa') await page.fill('#admin-username', 'fedexqa');
  await page.click('[data-action="admin-reset-pass"]');
  try {
    await page.waitForFunction(() => /Temporary password set/i.test((document.querySelector('#auth-root') || {}).innerText || ''), { timeout: 20000 });
  } catch (err) {
    throw new Error('admin reset UI: ' + (await page.locator('#auth-root').innerText()));
  }
  await page.fill('#auth-username', 'fedex-driver');
  await page.fill('#auth-pass', 'temp-driver-pass');
  await page.click('[data-action="auth-signin"]');
  await page.waitForSelector('[data-action="force-passphrase"]', { timeout: 15000 });
  record('admin password reset forces a new password and keeps the driver session usable', true);
  const tempPassType = await page.getAttribute('#temp-pass', 'type');
  const forceCopy = await page.locator('#app-view').innerText();
  record('forced password change uses masked password fields', tempPassType === 'password' && !/passphrase/i.test(forceCopy));
  await page.fill('#temp-pass', 'temp-driver-pass');
  await page.fill('#new-pass', 'driver-final-pass');
  await page.fill('#new-pass-confirm', 'driver-final-pass');
  await page.click('[data-action="force-passphrase"]');
  await page.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  record('zero horizontal overflow on 390x844 mobile', overflow);

  const rel = await page.evaluate(() => ({
    manifest: document.querySelector('link[rel="manifest"]').getAttribute('href'),
    css: document.querySelector('link[rel="stylesheet"]').getAttribute('href'),
    script: document.querySelector('script[type="module"]').getAttribute('src')
  }));
  record('relative asset paths', rel.manifest.startsWith('./') && rel.css.startsWith('./') && rel.script.startsWith('./'));

  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.active && reg.active.scriptURL : '';
  });
  record('service worker registered under subpath', String(sw).includes('/Route-Assistant/sw.js'), sw);

  const visiblePassphrase = await page.evaluate(() => /passphrase/i.test(document.body.innerText));
  record('zero user-visible passphrase copy on the current screen', visiblePassphrase === false);
  const unexpectedConsole = consoleErrors.filter((msg) => !/504 \(Gateway Timeout\)/.test(msg));
  record('zero console errors', unexpectedConsole.length === 0, unexpectedConsole.join(' | '));
  record('zero broken relative paths', failed.length === 0, failed.join(' | '));

  await runAutoNavigateQa('mobile', { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  await runAutoNavigateQa('desktop', { width: 1280, height: 800 });
  await runCustomSchemeAutoNavQa('mobile', { width: 390, height: 844 }, {
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    navApp: 'default',
    schemePrefix: 'geo:'
  });
  await runCustomSchemeAutoNavQa('desktop', { width: 1280, height: 800 }, {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    navApp: 'copilot',
    schemePrefix: 'copilot://'
  });

  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await installNavOpenStub(desktop);
  await desktop.addInitScript(() => {
    globalThis.__RA_ACCOUNT_BYPASS__ = false;
  });
  const desk = await desktop.newPage();
  await desk.goto(base, { waitUntil: 'networkidle' });
  await desk.click('[data-action="auth-mode"][data-mode="create"]');
  const deskCopy = await desk.locator('#auth-root').innerText();
  record(
    'desktop create account copy requires 8+ password',
    deskCopy.includes('Password (8+ characters)') && deskCopy.includes('4+ digits') && !/passphrase/i.test(deskCopy)
  );
  await createCulliganAccount(desk, 'culligandesk');
  await desk.click('[data-tab="settings"]');
  await desk.waitForSelector('text=Team / Admins');
  record('desktop admin settings show Team / Admins', (await desk.locator('text=Team / Admins').count()) > 0);
  const deskBilling = await desk.locator('#billing-schedule').innerText();
  record(
    'desktop Settings Billing Schedule shows plan and cadence without payment inputs',
    deskBilling.includes('Billing Schedule') && deskBilling.includes('Monthly') && deskBilling.includes('Tier 2 — Push-to-Talk Voice AI') &&
      (await desk.locator('#app-view input[autocomplete*="cc-"]').count()) === 0
  );
  await desk.click('[data-tab="route"]');
  await desk.click('[data-action="load-sample"]');
  record('desktop Tier 2 hides Start Live Voice', (await desk.locator('[data-action="live-voice-start"]').count()) === 0);
  await desk.click('[data-tab="settings"]');
  await desk.waitForSelector('#preferred-nav-app');
  record(
    'desktop Settings Navigation picker renders',
    (await desk.locator('#preferred-nav-app option').count()) === 7 &&
      /never customer names or notes/i.test(await desk.locator('#navigation-settings').innerText())
  );
  await desk.selectOption('#preferred-nav-app', 'waze');
  await desk.waitForTimeout(150);
  await desk.click('#lock-now-btn');
  await desk.waitForSelector('.lock-screen');
  await desk.fill('#unlock-pass', 'culligan-pass');
  await desk.click('[data-action="unlock-passphrase"]');
  await desk.waitForSelector('.lock-screen', { state: 'detached', timeout: 8000 });
  await desk.click('[data-tab="settings"]');
  record('desktop preferred navigation app persists across lock/unlock', (await desk.inputValue('#preferred-nav-app')) === 'waze');
  await desk.click('[data-tab="route"]');
  await desk.waitForSelector('.stop .stop-navigate');
  const deskNavHref = await desk.locator('.stop .stop-navigate').first().getAttribute('href');
  record(
    'desktop Navigate href matches Waze and contains zero customer PII',
    /^https:\/\/waze\.com\/ul\?q=/.test(deskNavHref || '') &&
      decodeURIComponent(deskNavHref || '').includes('120 Oak St') &&
      !(deskNavHref || '').includes('Oak St Bakery') &&
      !(deskNavHref || '').includes('side door') &&
      (await desk.locator('.stop .stop-navigate').first().getAttribute('rel')) === 'noopener noreferrer',
    deskNavHref
  );
  await desk.click('[data-action="add-stop"]');
  await desk.waitForSelector('#f-name');
  await desk.fill('#f-name', 'Desktop No Address');
  await desk.click('[data-action="save-stop"]');
  const deskNoAddr = desk.locator('.stop', { hasText: 'Desktop No Address' });
  record(
    'desktop Navigate is omitted on a stop without an address or coordinates',
    (await deskNoAddr.count()) === 1 && (await deskNoAddr.locator('.stop-navigate').count()) === 0
  );
  await deskNoAddr.locator('[data-action="edit-stop"]').click();
  await desk.waitForSelector('[data-action="delete-stop"]');
  desk.once('dialog', (dialog) => dialog.accept());
  await desk.click('[data-action="delete-stop"]');
  await desk.waitForSelector('[data-action="delete-stop"]', { state: 'detached' });
  await desk.click('[data-action="add-stop"]');
  await desk.waitForSelector('#f-address');
  await desk.fill('#f-name', "O'Brien Clinic");
  await desk.fill('#f-address', "123 O'Brien Rd, Coeur d'Alene, ID");
  await desk.click('[data-action="save-stop"]');
  await desk.waitForSelector('.stop');
  const deskApostropheCard = desk.locator('.stop', { hasText: "123 O'Brien Rd" });
  const deskApostropheNav = deskApostropheCard.locator('.stop-navigate');
  const deskApostropheHref = await deskApostropheNav.getAttribute('href');
  record(
    'desktop Navigate renders for an apostrophe address',
    (await deskApostropheCard.count()) === 1 &&
      (await deskApostropheNav.count()) === 1 &&
      (deskApostropheHref || '').includes('%27') &&
      !(deskApostropheHref || '').includes("'") &&
      !(deskApostropheHref || '').includes("O'Brien Clinic"),
    deskApostropheHref
  );
  await deskApostropheCard.locator('[data-action="edit-stop"]').click();
  await desk.waitForSelector('[data-action="delete-stop"]');
  desk.once('dialog', (dialog) => dialog.accept());
  await desk.click('[data-action="delete-stop"]');
  await desk.waitForSelector('[data-action="delete-stop"]', { state: 'detached' });
  await desk.screenshot({ path: '/opt/cursor/artifacts/desktop_stop_navigate.png' });
  await enableLiveVoiceTier(desk, 'tier3_standard');
  await installLiveVoiceMock(desk);
  const deskStart = desk.locator('[data-action="live-voice-start"]');
  const deskStartBox = await deskStart.boundingBox();
  record('desktop Tier 3 shows Start Live Voice', (await deskStart.count()) === 1 && deskStartBox && deskStartBox.height >= 56);
  await deskStart.click();
  await desk.waitForSelector('#live-voice-bar:not([hidden])');
  record('desktop Live Voice bar shows Listening and End Call', /Listening/.test(await desk.locator('#live-voice-bar').innerText()) && (await desk.locator('[data-action="live-voice-end"]').count()) === 1);
  await desk.click('[data-tab="settings"]');
  record('desktop active Live Voice bar stays visible on Settings', (await desk.locator('#live-voice-bar:not([hidden])').count()) === 1);
  await desk.click('[data-tab="route"]');
  await desk.screenshot({ path: '/opt/cursor/artifacts/desktop_live_voice_listening.png' });
  await desk.click('[data-action="live-voice-end"]');
  await desk.waitForSelector('#live-voice-bar', { state: 'hidden' });
  record('desktop End Call tears down Live Voice', (await desk.locator('[data-action="live-voice-start"]').count()) === 1);
  await desk.click('.next-card [data-action="complete"]');
  await desk.waitForSelector('[data-row-qty="0"]');
  await desk.evaluate(() => {
    document.querySelectorAll('[data-row-qty], #bottle-returns').forEach((el) => { el.value = '0'; });
  });
  await desk.click('[data-row-qty="0"]');
  const deskFocus = await desk.evaluate(() => {
    const fields = [...document.querySelectorAll('[data-row-qty], #bottle-returns')].map((el) => ({
      value: el.value, placeholder: el.placeholder, type: el.type
    }));
    const el = document.querySelector('[data-row-qty="0"]');
    return { fields, value: el.value, start: el.selectionStart, end: el.selectionEnd };
  });
  await desk.keyboard.type('5');
  const deskTyped = await desk.inputValue('[data-row-qty="0"]');
  record(
    'desktop click focuses empty quantity field and typing 5 yields 5',
    deskFocus.value === '' && deskFocus.start === 0 && deskFocus.end === 0 && deskTyped === '5' && deskFocus.fields.every((f) => f.placeholder === '0' && f.type === 'text' && f.value !== '0'),
    JSON.stringify({ deskFocus, deskTyped })
  );
  await desktop.close();

  const PAST_DUE_CSV = [
    'Stop,Customer,Address,Notes',
    'T1,Oak St Bakery,120 Oak St [Springfield IL 62701],"Access: Use side door. Acct 99001001. Phone 208-555-0101. Per 1. Bal $42.00. 5G-PUR. Freq W. ETA 8:30. History: last 2x 5G"',
    'T2,Pine Dental Clinic,410 Pine Ave [Springfield IL 62702],"Access: Front desk signs. Acct 99001002. Phone 208-555-0102. Per 2. Bal $148.60. 5G-PUR. Freq 2W. ETA 9:15. History: last 1x 5G"',
    'T3,Maple Street Library,75 Maple St [Springfield IL 62703],"Access: Loading dock. Acct 99001003. Phone 208-555-0103. Period 3. Bal $210.00. SALT-50. Freq M. ETA 10:00. History: last 3x salt"',
    'T4,Cedar Park Cafe,902 Cedar Rd [Springfield IL 62704],"Leave at back door"'
  ].join('\n');

  async function importCsv(p, csv, { replace = true } = {}) {
    await p.click('[data-action="more-route"]');
    await p.click('[data-action="import"]');
    await p.waitForSelector('#import-text');
    await p.fill('#import-text', csv);
    if (replace) await p.check('#import-replace');
    await p.click('[data-action="do-import"]');
  }

  async function createGenericAccount(p, username) {
    await p.waitForSelector('[data-action="auth-mode"]');
    await p.click('[data-action="auth-mode"][data-mode="create"]');
    await p.fill('#auth-username', username);
    await p.fill('#auth-pass', 'generic-qa-pass');
    await p.fill('#auth-confirm', 'generic-qa-pass');
    await p.fill('#auth-client', 'FedEx');
    await p.click('[data-action="setup-next"]');
    await p.waitForSelector('[data-action="setup-products"]');
    await p.click('[data-action="setup-products"][data-yes="0"]');
    await p.click('[data-action="setup-next"]');
    await p.waitForSelector('[data-action="setup-finish"]');
    await p.click('[data-action="setup-finish"]');
    await p.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => { globalThis.__RA_ACCOUNT_BYPASS__ = false; });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.goto(base, { waitUntil: 'networkidle' });
    await createGenericAccount(p, 'genericpastdue');
    await p.click('[data-tab="settings"]');
    await p.waitForSelector('#past-due-review-settings');
    const genericSettings = await p.locator('#past-due-review-settings').innerText();
    record(
      'generic profile past-due review defaults off and hides Culligan billing assumptions',
      (await p.locator('#past-due-enabled').isChecked()) === false &&
        genericSettings.includes('Period threshold') &&
        !/Culligan/i.test(genericSettings),
      genericSettings.slice(0, 180)
    );
    await p.click('[data-tab="route"]');
    await importCsv(p, PAST_DUE_CSV);
    await p.waitForSelector('.stop');
    record(
      'generic profile import of Per 2 / Per 3 stops does not open the past-due review pop-up',
      (await p.locator('#past-due-review-modal').count()) === 0 &&
        (await p.locator('text=Make sure you review these stops').count()) === 0 &&
        (await p.locator('.stop').count()) >= 4
    );
    const genericNotes = (await p.locator('.stop', { hasText: 'Pine Dental Clinic' }).innerText()).toLowerCase();
    const genericOrder = ['access', 'account', 'billing', 'products', 'history'].map((label) => genericNotes.indexOf(label));
    record(
      'generic stop cards still render structured notes in scan order without a past-due highlight requirement',
      genericOrder.every((n, i) => n >= 0 && (i === 0 || n > genericOrder[i - 1])) &&
        genericNotes.includes('front desk signs') &&
        genericNotes.includes('99001002') &&
        genericNotes.includes('leave at back door') === false,
      genericNotes.slice(0, 220)
    );
    await p.click('[data-tab="settings"]');
    await p.fill('#client-name', 'Culligan');
    await p.click('[data-action="save-profile"]');
    await p.click('[data-tab="route"]');
    await importCsv(p, [
      'Stop,Customer,Address,Notes',
      'T0,Skip Stop,1 Sample St,"Per: 4"',
      'T10,Acme Bottling,123 Sample St,"Per: 2"',
      'T20,Sample Cafe,9 Sample Ave,"Per: 3"'
    ].join('\n'));
    await p.waitForSelector('.stop');
    const renamedToday = await p.locator('#app-view').innerText();
    record(
      'generic profile renamed to Culligan does not drop T0 or open past-due review',
      renamedToday.includes('Skip Stop') &&
        renamedToday.includes('Acme Bottling') &&
        (await p.locator('#past-due-review-modal').count()) === 0,
      renamedToday.slice(0, 220)
    );
    record('generic past-due QA has zero console errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => { globalThis.__RA_ACCOUNT_BYPASS__ = false; });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.goto(base, { waitUntil: 'networkidle' });
    await createCulliganAccount(p, 'culliganpastdue');
    await p.click('[data-tab="settings"]');
    await p.waitForSelector('#past-due-review-settings');
    const culliganSettings = await p.locator('#past-due-review-settings').innerText();
    record(
      'Culligan test profile past-due review defaults on with threshold 2',
      (await p.locator('#past-due-enabled').isChecked()) === true &&
        (await p.inputValue('#past-due-threshold')) === '2' &&
        /Culligan Test Profile/.test(culliganSettings),
      culliganSettings.slice(0, 180)
    );
    await p.click('[data-tab="route"]');
    await importCsv(p, [
      'Stop,Customer,Address,Account #,Notes',
      'T1,Oak St Bakery,120 Oak St,99001001,"Per 1"',
      'T2,Pine Dental Clinic,410 Pine Ave,99001002,"Per 2"',
      'T3,Maple Street Library,75 Maple St,99001003,"Per 3"',
      'T4,Cedar Park Cafe,902 Cedar Rd,99001004,"Per 4"',
      'T5,Sample Depot,1 Sample Rd,99001005,"Side door"',
      'T0,Skip Stop,2 Sample St,99001009,"Per 6"',
      'T,Bare Stop,3 Sample St,99001008,"Per 7"'
    ].join('\n'));
    await p.waitForSelector('#past-due-review-modal');
    const mixedModal = await p.locator('#past-due-review-modal').innerText();
    record(
      'one Culligan import past-due sheet lists every Per >= 2 stop and drops none',
      (await p.locator('#past-due-review-modal').count()) === 1 &&
        (await p.locator('.past-due-row').count()) === 3 &&
        mixedModal.includes('99001002') &&
        mixedModal.includes('99001003') &&
        mixedModal.includes('99001004') &&
        !mixedModal.includes('99001001') &&
        !mixedModal.includes('99001005') &&
        !mixedModal.includes('Skip Stop') &&
        !mixedModal.includes('Bare Stop'),
      mixedModal.slice(0, 260)
    );
    await p.click('[data-action="past-due-done"]');
    await p.waitForSelector('#past-due-review-modal', { state: 'detached' });
    await importCsv(p, PAST_DUE_CSV);
    await p.waitForSelector('#past-due-review-modal');
    const modal = await p.locator('#past-due-review-modal').innerText();
    record(
      'Culligan CSV import opens Make sure you review these stops with account numbers',
      modal.includes('Make sure you review these stops') &&
        modal.includes('99001002') &&
        modal.includes('99001003') &&
        modal.includes('Per 2') &&
        modal.includes('Per 3') &&
        modal.includes('Pine Dental Clinic') &&
        modal.includes('Maple Street Library') &&
        !modal.includes('99001001'),
      modal.slice(0, 260)
    );
    const pineRow = p.locator('.past-due-row', { hasText: '99001002' });
    const mapleRow = p.locator('.past-due-row', { hasText: '99001003' });
    await pineRow.locator('[data-action="past-due-keep"]').click();
    await mapleRow.locator('[data-action="past-due-skip"]').click();
    await p.click('[data-action="past-due-done"]');
    await p.waitForSelector('#past-due-review-modal', { state: 'detached' });
    const pineCard = p.locator('.stop', { hasText: 'Pine Dental Clinic' });
    const mapleCard = p.locator('.stop', { hasText: 'Maple Street Library' });
    record(
      'Keep leaves a flagged stop on the route with a past-due badge and Skip marks the other skipped',
      (await pineCard.locator('.badge.past-due').count()) === 1 &&
        (await mapleCard.locator('.badge.skipped').count()) === 1 &&
        (await pineCard.innerText()).includes('99001002')
    );
    const pineNotes = await pineCard.locator('.stop-notes').innerText();
    const pineNotesLower = pineNotes.toLowerCase();
    const noteOrder = ['access', 'account', 'billing', 'products', 'history'].map((label) => pineNotesLower.indexOf(label));
    const phoneHref = await pineCard.locator('.stop-phone').getAttribute('href');
    record(
      'structured stop notes render cleanly in consistent order and keep the raw billing text',
      noteOrder.every((n, i) => n >= 0 && (i === 0 || n > noteOrder[i - 1])) &&
        pineNotes.includes('Front desk signs') &&
        pineNotes.includes('99001002') &&
        pineNotes.includes('Per 2') &&
        pineNotes.includes('148.60') &&
        pineNotes.includes('5G-PUR') &&
        /^tel:/.test(phoneHref || ''),
      pineNotes + ' href=' + phoneHref
    );
    const rawNotes = await pineCard.locator('.stop-notes').getAttribute('data-raw-notes');
    record('raw stop note text is preserved on the card', /Acct 99001002/.test(rawNotes || '') && /Per 2/.test(rawNotes || ''), rawNotes);

    await p.click('[data-tab="settings"]');
    await p.fill('#past-due-threshold', '3');
    await p.click('[data-action="save-past-due-review"]');
    await p.waitForTimeout(200);
    await p.reload({ waitUntil: 'networkidle' });
    if (await p.locator('[data-action="auth-signin"]').count()) {
      await p.fill('#auth-username', 'culliganpastdue');
      await p.fill('#auth-pass', 'culligan-pass');
      await p.click('[data-action="auth-signin"]');
    }
    if (await p.locator('#unlock-pass').count()) {
      await p.fill('#unlock-pass', 'culligan-pass');
      await p.click('[data-action="unlock-passphrase"]');
    }
    await p.waitForSelector('[data-tab="settings"]', { timeout: 15000, state: 'visible' });
    await p.click('[data-tab="settings"]');
    await p.waitForSelector('#past-due-threshold');
    record(
      'past-due threshold 3 persists across reload',
      (await p.inputValue('#past-due-threshold')) === '3' && (await p.locator('#past-due-enabled').isChecked()) === true
    );
    await p.click('[data-tab="route"]');
    await importCsv(p, PAST_DUE_CSV);
    await p.waitForSelector('#past-due-review-modal');
    const thresholdModal = await p.locator('#past-due-review-modal').innerText();
    record(
      'threshold 3 flags Per 3 stops and leaves Per 2 off the review list',
      thresholdModal.includes('99001003') &&
        thresholdModal.includes('Per 3') &&
        !thresholdModal.includes('99001002') &&
        !thresholdModal.includes('Pine Dental Clinic'),
      thresholdModal.slice(0, 220)
    );
    await p.click('[data-action="past-due-done"]');
    await p.click('[data-tab="settings"]');
    await p.fill('#past-due-threshold', '4');
    await p.click('[data-action="save-past-due-review"]');
    await p.click('[data-tab="route"]');
    await importCsv(p, PAST_DUE_CSV);
    await p.waitForTimeout(300);
    record(
      'threshold 4 does not open the review pop-up for Per 2 / Per 3 stops',
      (await p.locator('#past-due-review-modal').count()) === 0
    );

    const csvPath = path.join('/tmp', 'fictional-past-due-route.csv');
    fs.writeFileSync(csvPath, PAST_DUE_CSV);
    await p.click('[data-tab="settings"]');
    await p.fill('#past-due-threshold', '2');
    await p.click('[data-action="save-past-due-review"]');
    await p.click('[data-tab="route"]');
    await p.click('[data-action="more-route"]');
    await p.click('[data-action="import"]');
    await p.waitForSelector('#import-file', { state: 'attached' });
    await p.setInputFiles('#import-file', csvPath);
    await p.waitForFunction(() => (document.querySelector('#import-text') || {}).value.includes('99001002'));
    await p.check('#import-replace');
    await p.click('[data-action="do-import"]');
    await p.waitForSelector('#past-due-review-modal');
    record(
      'CSV file upload opens the past-due review pop-up',
      (await p.locator('#past-due-review-modal').innerText()).includes('Make sure you review these stops')
    );
    await p.click('[data-action="past-due-done"]');
    fs.unlinkSync(csvPath);
    record('Culligan past-due QA has zero console errors', errors.length === 0, errors.join(' | '));
    record('Culligan past-due QA has zero broken relative paths', fails.length === 0, fails.join(' | '));
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.goto(base, { waitUntil: 'networkidle' });
    await p.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
    await importCsv(p, PAST_DUE_CSV);
    await p.waitForSelector('#past-due-review-modal');
    const fieldModal = await p.locator('#past-due-review-modal').innerText();
    record(
      'Field Test profile opens the past-due review pop-up on CSV import',
      fieldModal.includes('Make sure you review these stops') && fieldModal.includes('99001002'),
      fieldModal.slice(0, 180)
    );
    await p.click('[data-action="past-due-done"]');
    record('Field Test past-due QA has zero console errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await pinBrowserClock(p, '2026-12-29T09:30:00');
    await p.goto(base, { waitUntil: 'networkidle' });
    await p.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
    await p.evaluate(async () => {
      const { Store, todayKey } = await import('./src/store.js');
      const date = todayKey();
      Store.update((st) => {
        st.days[date] = {
          date,
          stops: [
            { id: 'qa-a', stopNumber: 'T1', code: 'T1', customerName: 'Stop A', name: 'Stop A', address: '10 MAIN ST, SAMPLETOWN, ZZ 00000', notes: '', status: 'pending', lat: 20.001, lng: -20.001, counts: {}, bottleReturns: 0, logNote: '' },
            { id: 'qa-b', stopNumber: 'T2', code: 'T2', customerName: 'Stop B', name: 'Stop B', address: '20 MAIN ST, SAMPLETOWN, ZZ 00000', notes: 'CLOSE AT 1:00 AM', status: 'pending', lat: 20.002, lng: -20.000, counts: {}, bottleReturns: 0, logNote: '' },
            { id: 'qa-c', stopNumber: 'T3', code: 'T3', customerName: 'Stop C', name: 'Stop C', address: '30 MAIN ST, SAMPLETOWN, ZZ 00000', notes: '', status: 'pending', lat: null, lng: null, counts: {}, bottleReturns: 0, logNote: '' }
          ],
          phase: 'before',
          phaseTimes: {}
        };
      });
    });
    await p.reload({ waitUntil: 'networkidle' });
    await p.waitForSelector('[data-action="optimize"]', { timeout: 15000 });
    await ctx.setOffline(true);
    await p.click('[data-action="optimize"]');
    await p.waitForFunction(() => {
      const notice = document.querySelector('.notice');
      return notice && /Optimized|unchanged|Could not optimize/i.test(notice.textContent || '');
    }, { timeout: 15000 });
    const pinNeeded = await p.locator('.badge.pin-needed').count();
    const pinCopy = await p.locator('body').innerText();
    const noticeText = await p.locator('.notice').innerText();
    record('optimize flags an ungeocoded stop for the driver to pin', pinNeeded >= 1 && /Pin needed/i.test(pinCopy), 'badges=' + pinNeeded);
    record(
      'optimize status lists warning counts without customer names',
      /1 stop needs a pin/i.test(noticeText) &&
        /1 may arrive after closing/i.test(noticeText) &&
        !/Stop A|Stop B|Stop C/.test(noticeText) &&
        (/Optimized on this device/i.test(noticeText) || /Route order is unchanged/i.test(noticeText)),
      noticeText
    );
    const warnCopy = await p.locator('.warn-text, .notice').allInnerTexts();
    const warnJoined = warnCopy.join(' | ');
    record(
      'optimize shows a time-window warning when a close time cannot be met',
      /May arrive after closing/i.test(warnJoined),
      warnJoined.slice(0, 180)
    );
    record('routing flag QA has zero console errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await pinBrowserClock(p, '2026-12-29T14:30:00');
    await p.goto(base, { waitUntil: 'networkidle' });
    await p.waitForSelector('[data-action="load-sample"]', { timeout: 15000 });
    await p.evaluate(async () => {
      const { Store, todayKey } = await import('./src/store.js');
      const date = todayKey();
      Store.update((st) => {
        st.days[date] = {
          date,
          stops: [
            { id: 'qa-u1', stopNumber: 'T1', code: 'T1', customerName: 'Stop A', name: 'Stop A', address: '10 PINE RD SAMPLETOWN, ZZ 00000', notes: '', status: 'pending', lat: null, lng: null, counts: {}, bottleReturns: 0, logNote: '' },
            { id: 'qa-u2', stopNumber: 'T2', code: 'T2', customerName: 'Stop B', name: 'Stop B', address: '20 CEDAR RD SAMPLETOWN, ZZ 00000', notes: '', status: 'pending', lat: null, lng: null, counts: {}, bottleReturns: 0, logNote: '' },
            { id: 'qa-u3', stopNumber: 'T3', code: 'T3', customerName: 'Stop C', name: 'Stop C', address: '90 OAK ST OTHERVILLE, ZZ 00000', notes: 'CLOSES AT 3', status: 'pending', lat: null, lng: null, counts: {}, bottleReturns: 0, logNote: '' }
          ],
          phase: 'before',
          phaseTimes: {}
        };
      });
    });
    await p.reload({ waitUntil: 'networkidle' });
    await p.waitForSelector('[data-action="optimize"]', { timeout: 15000 });
    await ctx.setOffline(true);
    await p.click('[data-action="optimize"]');
    await p.waitForFunction(() => {
      const notice = document.querySelector('.notice');
      return notice && /Couldn.t locate|unchanged|Could not optimize/i.test(notice.textContent || '');
    }, { timeout: 15000 });
    const notice = p.locator('.notice[role="status"]');
    const noticeText = await notice.innerText();
    const noticeClass = await notice.getAttribute('class');
    const buttonText = await p.locator('[data-action="optimize"], [data-action="undo-optimize"]').allInnerTexts();
    const order = await p.locator('.stop').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-id') || n.innerText));
    const firstStop = await p.locator('.stop').first().innerText();
    record(
      'ungeocoded route status warns that the order is only grouped by street',
      /Couldn.t locate 3 of 3 stops/.test(noticeText) &&
        /only grouped by street, not by distance/.test(noticeText) &&
        /3 stops need a pin/.test(noticeText) &&
        /\bwarn\b/.test(noticeClass || '') &&
        !/Optimized/i.test(noticeText) &&
        buttonText.every((label) => !/Optimized/i.test(label)),
      noticeText + ' | class=' + noticeClass + ' | buttons=' + buttonText.join(',')
    );
    record(
      'ungeocoded route still moves a CLOSES AT 3 stop up',
      /Stop C|T3|90 OAK ST/i.test(firstStop),
      firstStop.slice(0, 160) + ' | order=' + JSON.stringify(order).slice(0, 180)
    );
    record('ungeocoded street-group QA has zero console errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => { globalThis.__RA_ACCOUNT_BYPASS__ = false; });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.goto(base, { waitUntil: 'networkidle' });
    await createCulliganAccount(p, 'culliganmerge');
    await importCsv(p, [
      'Stop Number,Account #,Customer Name,Address,Notes',
      'T3,00120021,Sample Market,10 Sample Rd,"Access: Front desk. Products: 5G-WTR, SALT-50. Per: 1. History: last 2x water. leftover T3 dock. close at 3pm on Monday"',
      'T7,00120021,Sample Market,10 Sample Rd,"Access: Front desk. Products: 5G-WTR. Per: 3. History: last 2x water. leftover T7 bell. close at 2pm"',
      'T4,00120022,Chain North,10 North Rd,"Products: 5G-WTR"',
      'T9,00120022,Chain South,90 South Rd,"Products: SALT-50"'
    ].join('\n'));
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    await p.waitForSelector('.stop');
    const cards = p.locator('.stop');
    const mergedCard = p.locator('.stop', { hasText: 'Sample Market' });
    const mergedText = await mergedCard.innerText();
    const shotDir = '/opt/cursor/artifacts';
    await mergedCard.screenshot({ path: shotDir + '/merged-stop-card.png' });
    record(
      'Culligan import merges same-account T3 and T7 into one rendered card',
      (await cards.count()) === 3 &&
        mergedText.includes('T3') &&
        mergedText.includes('Front desk') &&
        mergedText.includes('T3: 5G-WTR, SALT-50') &&
        mergedText.includes('T7: 5G-WTR') &&
        mergedText.includes('Per 3') &&
        mergedText.includes('last 2x water') &&
        mergedText.includes('leftover T3 dock') &&
        mergedText.includes('leftover T7 bell') &&
        mergedText.includes('00120021') &&
        !mergedText.includes('Per: 1') &&
        !mergedText.includes('Access:') &&
        mergedText.split('Front desk').length === 2 &&
        mergedText.indexOf('leftover T3 dock') < mergedText.indexOf('HISTORY'),
      mergedText.slice(0, 320)
    );
    const chainText = await p.locator('#app-view').innerText();
    record(
      'same Account # at clearly different addresses stays as two stops',
      chainText.includes('Chain North') && chainText.includes('Chain South')
    );
    await p.fill('#today-search', 'T7');
    await p.waitForTimeout(150);
    const searchHit = await p.locator('#app-view').innerText();
    record('searching absorbed T7 finds the merged Sample Market stop', searchHit.includes('Sample Market') && !searchHit.includes('Chain North'));
    await p.locator('.today-search [data-action="clear-today-search"]').click();
    await p.reload({ waitUntil: 'networkidle' });
    if (await p.locator('#auth-username').count()) {
      await p.fill('#auth-username', 'culliganmerge');
      await p.fill('#auth-pass', 'culligan-pass');
      await p.click('[data-action="auth-signin"]');
    } else if (await p.locator('#unlock-pass').count()) {
      await p.fill('#unlock-pass', 'culligan-pass');
      await p.click('[data-action="unlock-passphrase"]');
    }
    await p.waitForSelector('.stop', { timeout: 15000 });
    const afterReload = await p.locator('.stop', { hasText: 'Sample Market' }).innerText();
    record(
      'merged card still shows grouped products after reload',
      afterReload.includes('T3: 5G-WTR, SALT-50') && afterReload.includes('T7: 5G-WTR') && afterReload.includes('Per 3'),
      afterReload.slice(0, 240)
    );
    const editCard = p.locator('.stop', { hasText: 'Sample Market' });
    await editCard.locator('[data-action="edit-stop"]').click();
    await p.waitForSelector('#f-notes');
    const currentNotes = await p.locator('#f-notes').inputValue();
    await p.fill('#f-notes', currentNotes);
    await p.click('[data-action="save-stop"]');
    await p.waitForSelector('[data-action="save-stop"]', { state: 'detached' });
    const unchangedCard = await p.locator('.stop', { hasText: 'Sample Market' }).innerText();
    record(
      'saving a merged stop without changing notes keeps the grouped layout',
      unchangedCard.includes('T3: 5G-WTR, SALT-50') && unchangedCard.includes('HISTORY'),
      unchangedCard.slice(0, 240)
    );
    await p.locator('.stop', { hasText: 'Sample Market' }).locator('[data-action="edit-stop"]').click();
    await p.waitForSelector('#f-notes');
    await p.fill('#f-notes', currentNotes + '\nGate code 4455');
    await p.click('[data-action="save-stop"]');
    await p.waitForSelector('[data-action="save-stop"]', { state: 'detached' });
    const editedCard = await p.locator('.stop', { hasText: 'Sample Market' }).innerText();
    record(
      'changed merged notes show as plain text and keep the added gate code',
      editedCard.includes('Gate code 4455') && !editedCard.includes('HISTORY'),
      editedCard.slice(0, 280)
    );
    record('merge QA has zero console errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.addInitScript(() => {
      const original = window.fetch.bind(window);
      window.fetch = (...args) => {
        window.__routeFileFetchCalls = (window.__routeFileFetchCalls || 0) + 1;
        return original(...args);
      };
    });
    await p.goto(base, { waitUntil: 'networkidle' });
    await p.waitForSelector('[data-action="paste-route"]', { timeout: 15000 });
    const pasteButtons = await p.locator('[data-action="paste-route"]').count();
    record('Paste route button is visible on the empty Route screen', pasteButtons >= 1);
    const filledPaste = await p.locator('button.btn[data-action="paste-route"]:not(.ghost)').count();
    const ghostPaste = await p.locator('button.btn.ghost[data-action="paste-route"]').count();
    const filledImport = await p.locator('label.btn[for="route-file-input"]:not(.ghost)').count();
    const ghostImport = await p.locator('.card.empty label.btn.ghost[for="route-file-input"]').count();
    record(
      'empty card keeps Paste route as the only filled primary and Import route as ghost',
      filledPaste === 1 && ghostPaste === 1 && filledImport === 0 && ghostImport === 1,
      'filledPaste=' + filledPaste + ' ghostPaste=' + ghostPaste + ' filledImport=' + filledImport + ' ghostImport=' + ghostImport
    );
    const pasteBox = await p.locator('.card.empty [data-action="paste-route"]').boundingBox();
    record('Paste route control is at least 44 px tall', !!(pasteBox && pasteBox.height >= 44), pasteBox ? String(pasteBox.height) : 'missing');
    await p.click('[data-action="more-route"]');
    const moreImport = await p.locator('#sheet-root label[for="route-file-input"]').count();
    record('Import route moves into the More sheet', moreImport === 1);
    await p.click('[data-action="close-sheet"]');

    const { twentySevenStopRoute, FIXTURE_DATE } = await import('./fixtures/syntheticRouteFile.mjs');
    await p.fill('#route-date', FIXTURE_DATE);
    await p.waitForTimeout(100);
    const fetchBefore = await p.evaluate(() => window.__routeFileFetchCalls || 0);
    const goodPath = path.join('/tmp', 'synthetic-route-file.json');
    fs.writeFileSync(goodPath, JSON.stringify(twentySevenStopRoute()));
    await p.setInputFiles('#route-file-input', goodPath);
    await p.waitForSelector('.stop', { timeout: 10000 });
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    const importedCount = await p.locator('.stop').count();
    record('27-stop route file renders 27 minus same-account merges', importedCount === 25, String(importedCount));
    const fetchAfter = await p.evaluate(() => window.__routeFileFetchCalls || 0);
    record('route file import makes no fetch calls', fetchAfter === fetchBefore, String(fetchAfter - fetchBefore));
    const pageText = await p.locator('#app-view').innerText();
    record('imported XSS name is escaped in the route list', pageText.includes('<script>') === false && pageText.includes('Sample <script>') === false);

    const beforeReplace = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return JSON.stringify((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []);
    });
    await p.setInputFiles('#route-file-input', goodPath);
    await p.waitForSelector('[data-action="route-file-replace"]');
    const replaceCopy = await p.locator('#sheet-root').innerText();
    record(
      'replace sheet appears when the day already has stops',
      replaceCopy.includes("Replace this day's 25 stops with 25 from the route file?") && replaceCopy.includes('Replace stops'),
      replaceCopy.slice(0, 180)
    );
    await p.click('[data-action="route-file-cancel"]');
    const afterCancel = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return JSON.stringify((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []);
    });
    record('cancel on the replace sheet leaves the day unchanged', afterCancel === beforeReplace);

    await completeNextStop(p);
    const finishedHint = await p.locator('#app-view').innerText();
    record(
      'finished-stop hint appears under the toolbar and Paste route stays enabled',
      finishedHint.includes("This day's finished stops can't be replaced.") &&
        (await p.locator('[data-action="paste-route"]').count()) >= 1
    );
    record(
      'Undo import is unavailable after a stop is completed and the completion is kept',
      (await p.locator('[data-action="undo-route-file"]').count()) === 0 &&
        (await p.locator('.stop.done').count()) >= 1
    );
    const beforeBlocked = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return JSON.stringify((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []);
    });
    await p.setInputFiles('#route-file-input', goodPath);
    await p.waitForSelector('[data-action="route-file-cancel"]');
    const blockedCopy = await p.locator('#sheet-root').innerText();
    const viewedLabel = await p.evaluate(() => {
      const key = document.querySelector('#route-date').value;
      const [y, m, d] = key.split('-').map(Number);
      return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    });
    record(
      'finished target day shows the blocked-replace sheet',
      blockedCopy.includes(viewedLabel + ' already has 1 finished stop, so this route can\'t replace it.') &&
        blockedCopy.includes('OK') &&
        (await p.locator('[data-action="route-file-replace"]').count()) === 0,
      blockedCopy.slice(0, 220)
    );
    await p.click('[data-action="route-file-cancel"]');
    const afterBlocked = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return JSON.stringify((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []);
    });
    record('OK on the blocked-replace sheet leaves the day unchanged', afterBlocked === beforeBlocked);

    const { OTHER_DATE } = await import('./fixtures/syntheticRouteFile.mjs');
    const otherDay = twentySevenStopRoute();
    otherDay.date = OTHER_DATE;
    const otherPath = path.join('/tmp', 'synthetic-route-other-day.json');
    fs.writeFileSync(otherPath, JSON.stringify(otherDay));
    await p.setInputFiles('#route-file-input', otherPath);
    await p.waitForSelector('[data-action="route-file-use-date"]');
    const dateCopy = await p.locator('#sheet-root').innerText();
    const otherLabel = await p.evaluate((key) => {
      const [y, m, d] = key.split('-').map(Number);
      return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    }, OTHER_DATE);
    record(
      'date mismatch asks before writing to another day',
      dateCopy.includes('This route is for ' + otherLabel + '. Import it to that day?') &&
        dateCopy.includes('Import to ' + otherLabel) &&
        dateCopy.includes(OTHER_DATE) === false,
      dateCopy.slice(0, 180)
    );
    await p.click('[data-action="route-file-use-date"]');
    await p.waitForSelector('.stop', { timeout: 10000 });
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    record(
      'import to another date is allowed even when the viewed day had finished stops',
      (await p.inputValue('#route-date')) === OTHER_DATE && (await p.locator('.stop').count()) === 25
    );
    fs.unlinkSync(otherPath);

    const badPath = path.join('/tmp', 'synthetic-route-bad.json');
    fs.writeFileSync(badPath, '{not json');
    await p.setInputFiles('#route-file-input', badPath);
    await p.waitForFunction(() => ((document.querySelector('#toast') || {}).textContent || '').includes("This file isn't a Route Assistant route."));
    const badToast = await p.locator('#toast').innerText();
    record(
      'malformed route file shows the file wording',
      badToast.includes("This file isn't a Route Assistant route.") &&
        badToast.includes("This text isn't a Route Assistant route.") === false,
      badToast
    );
    record('route file QA has zero console errors', errors.length === 0, errors.join(' | '));
    record('route file QA has zero broken relative paths', fails.length === 0, fails.join(' | '));
    fs.unlinkSync(goodPath);
    fs.unlinkSync(badPath);
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => {
      globalThis.__RA_ACCOUNT_BYPASS__ = false;
    });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.addInitScript(() => {
      const original = window.fetch.bind(window);
      window.fetch = (...args) => {
        window.__routePasteFetchCalls = (window.__routePasteFetchCalls || 0) + 1;
        return original(...args);
      };
      window.__pasteConsole = [];
      const wrap = (fn) => function (...args) {
        window.__pasteConsole.push(args.map((item) => String(item)).join(' '));
        return fn.apply(console, args);
      };
      console.log = wrap(console.log.bind(console));
      console.error = wrap(console.error.bind(console));
    });
    await p.goto(base, { waitUntil: 'networkidle' });
    await createCulliganAccount(p, 'pasterouteqa');
    const { thirtyStopRoute, FIXTURE_DATE, OTHER_DATE, sampleRouteFile, sampleStop } = await import('./fixtures/syntheticRouteFile.mjs');
    await p.fill('#route-date', FIXTURE_DATE);
    await p.waitForTimeout(100);

    await p.click('.card.empty [data-action="paste-route"]');
    await p.waitForSelector('#route-paste-text');
    const sheetCopy = await p.locator('#sheet-root').innerText();
    record(
      'paste sheet shows the placeholder title and hint',
      sheetCopy.includes('Paste route') && sheetCopy.includes('Paste the route text from Adam.')
    );
    const attrs = await p.locator('#route-paste-text').evaluate((el) => ({
      autocomplete: el.getAttribute('autocomplete'),
      autocorrect: el.getAttribute('autocorrect'),
      autocapitalize: el.getAttribute('autocapitalize'),
      spellcheck: el.getAttribute('spellcheck')
    }));
    record(
      'paste textarea turns off autocomplete, autocorrect, autocapitalize, and spellcheck',
      attrs.autocomplete === 'off' && attrs.autocorrect === 'off' && attrs.autocapitalize === 'off' && attrs.spellcheck === 'false',
      JSON.stringify(attrs)
    );
    record('Import stays disabled while the pasted text is empty', await p.locator('[data-action="route-paste-import"]').isDisabled());
    await p.fill('#route-paste-text', '   ');
    record('Import stays disabled while the pasted text is only whitespace', await p.locator('[data-action="route-paste-import"]').isDisabled());
    await p.click('[data-action="route-paste-cancel"]');
    await p.click('.card.empty [data-action="paste-route"]');
    await p.waitForSelector('#route-paste-text');
    record('Cancel clears the paste textarea', (await p.inputValue('#route-paste-text')) === '');
    await p.fill('#route-paste-text', 'keep-me-not');
    await p.click('[data-action="route-paste-cancel"]');

    const route = thirtyStopRoute();
    const json = JSON.stringify(route);
    const goodPath = path.join('/tmp', 'synthetic-route-paste.json');
    fs.writeFileSync(goodPath, json);
    await p.setInputFiles('#route-file-input', goodPath);
    await p.waitForSelector('.stop', { timeout: 10000 });
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    const fileStops = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return ((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []).map((s) => [s.stopNumber, s.accountNumber, s.customerName, s.address, s.notes, (s.tags || []).join(',')].join('|'));
    });
    record('30-stop file import renders 30 stops', fileStops.length === 30, String(fileStops.length));

    p.once('dialog', (dialog) => dialog.accept());
    await p.click('[data-action="more-route"]');
    await p.click('[data-action="clear-day"]');
    await p.waitForSelector('.card.empty');

    const fetchBefore = await p.evaluate(() => window.__routePasteFetchCalls || 0);
    const wrapped = '  \nPASTE-WRAP-TOKEN-ZZ99\n' + json + '\n  ';
    await p.click('.card.empty [data-action="paste-route"]');
    await p.waitForSelector('#route-paste-text');
    await p.fill('#route-paste-text', wrapped);
    record('Import enables after pasted text is present', await p.locator('[data-action="route-paste-import"]').isEnabled());
    await p.click('[data-action="route-paste-import"]');
    await p.waitForSelector('.stop', { timeout: 10000 });
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    const pasteStops = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return ((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []).map((s) => [s.stopNumber, s.accountNumber, s.customerName, s.address, s.notes, (s.tags || []).join(',')].join('|'));
    });
    record('paste of the same 30-stop JSON imports the same stops as the file', JSON.stringify(pasteStops) === JSON.stringify(fileStops), String(pasteStops.length));
    const fetchAfter = await p.evaluate(() => window.__routePasteFetchCalls || 0);
    record('paste import makes no fetch calls', fetchAfter === fetchBefore, String(fetchAfter - fetchBefore));
    const storageDump = await p.evaluate(async () => {
      const chunks = [];
      for (let i = 0; i < localStorage.length; i++) chunks.push(localStorage.getItem(localStorage.key(i)) || '');
      for (let i = 0; i < sessionStorage.length; i++) chunks.push(sessionStorage.getItem(sessionStorage.key(i)) || '');
      if (indexedDB.databases) {
        const dbs = await indexedDB.databases();
        for (const info of dbs) {
          if (!info || !info.name) continue;
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(info.name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          for (const storeName of Array.from(db.objectStoreNames)) {
            const rows = await new Promise((resolve, reject) => {
              const tx = db.transaction(storeName, 'readonly');
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
            chunks.push(JSON.stringify(rows));
          }
          db.close();
        }
      }
      return chunks.join('\n');
    });
    record(
      'pasted wrapper text is not stored raw in localStorage or IndexedDB',
      storageDump.includes('PASTE-WRAP-TOKEN-ZZ99') === false && storageDump.includes(wrapped) === false
    );
    const consoleDump = await p.evaluate(() => (window.__pasteConsole || []).join('\n'));
    record(
      'console.log and console.error were not called with the pasted text',
      consoleDump.includes('PASTE-WRAP-TOKEN-ZZ99') === false && consoleDump.includes('Sample Paste Stop 1') === false
    );

    const beforeBad = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return JSON.stringify((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []);
    });
    await p.click('[data-action="paste-route"]');
    await p.waitForSelector('#route-paste-text');
    const badPaste = '{not json PASTE-WRAP-TOKEN-ZZ99';
    await p.fill('#route-paste-text', badPaste);
    await p.click('[data-action="route-paste-import"]');
    await p.waitForSelector('#route-paste-error:not([hidden])');
    const badError = await p.locator('#route-paste-error').innerText();
    const keptText = await p.inputValue('#route-paste-text');
    const toastText = await p.locator('#toast').innerText();
    record(
      'bad paste shows the paste wording inside the sheet and keeps the textarea text',
      badError.includes("This text isn't a Route Assistant route.") &&
        badError.includes("This file isn't a Route Assistant route.") === false &&
        badError.includes('PASTE-WRAP-TOKEN-ZZ99') === false &&
        keptText === badPaste &&
        toastText.includes('PASTE-WRAP-TOKEN-ZZ99') === false,
      badError
    );
    const afterBad = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return JSON.stringify((Store.getDay(document.querySelector('#route-date').value) || {}).stops || []);
    });
    record('bad paste leaves the day untouched', afterBad === beforeBad);
    await p.click('[data-action="route-paste-cancel"]');

    await p.click('[data-action="paste-route"]');
    await p.waitForSelector('#route-paste-text');
    await p.evaluate((n) => {
      const el = document.querySelector('#route-paste-text');
      el.value = 'x'.repeat(n);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, 256 * 1024 + 1);
    await p.click('[data-action="route-paste-import"]');
    await p.waitForSelector('#route-paste-error:not([hidden])');
    const oversizeError = await p.locator('#route-paste-error').innerText();
    record(
      'oversize paste shows the paste too-large wording inside the sheet',
      oversizeError.includes('This route is too large to import.') &&
        oversizeError.includes('This route file is too large to import.') === false,
      oversizeError
    );
    await p.click('[data-action="route-paste-cancel"]');

    const typed = sampleRouteFile({
      date: FIXTURE_DATE,
      stops: [sampleStop({ t: 'T12', account: '99-001999', name: 'Sample Typed' })]
    });
    await p.click('[data-action="paste-route"]');
    await p.fill('#route-paste-text', JSON.stringify(typed));
    await p.click('[data-action="route-paste-import"]');
    await p.waitForSelector('#route-paste-error:not([hidden])');
    const detailError = await p.locator('#route-paste-error').innerText();
    record(
      'stop validation failure shows the detail line without the value',
      detailError.includes("This text isn't a Route Assistant route.") &&
        detailError.includes('Stop 1 (T12): account, must be a string of digits.') &&
        detailError.includes('99-001999') === false,
      detailError
    );
    await p.click('[data-action="route-paste-cancel"]');

    await p.click('[data-action="paste-route"]');
    await p.fill('#route-paste-text', json);
    await p.click('[data-action="route-paste-import"]');
    await p.waitForSelector('[data-action="route-file-replace"]');
    const replaceCopy = await p.locator('#sheet-root').innerText();
    record(
      'Replace sheet works from paste',
      replaceCopy.includes("Replace this day's 30 stops with 30 from the route file?"),
      replaceCopy.slice(0, 180)
    );
    await p.click('[data-action="route-file-replace"]');
    await p.waitForSelector('[data-action="undo-route-file"]');
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    await p.click('[data-action="undo-route-file"]');
    record('Undo after paste replace restores the previous stops', (await p.locator('.stop').count()) === 30);

    const otherDay = thirtyStopRoute();
    otherDay.date = OTHER_DATE;
    await p.click('[data-action="paste-route"]');
    await p.fill('#route-paste-text', JSON.stringify(otherDay));
    await p.click('[data-action="route-paste-import"]');
    await p.waitForSelector('[data-action="route-file-use-date"]');
    const dateCopy = await p.locator('#sheet-root').innerText();
    record('date-mismatch question works from paste', dateCopy.includes('Import it to that day?'));
    await p.click('[data-action="route-file-cancel"]');

    await p.click('[data-action="paste-route"]');
    await p.fill('#route-paste-text', 'LOCK-CLEAR-TOKEN-ZZ99');
    await p.evaluate(() => document.querySelector('#lock-now-btn').click());
    await p.waitForSelector('.lock-screen');
    record('lock closes the paste sheet', (await p.locator('#route-paste-text').count()) === 0);
    await p.fill('#unlock-pass', 'culligan-pass');
    await p.click('[data-action="unlock-passphrase"]');
    await p.waitForSelector('.lock-screen', { state: 'detached', timeout: 8000 });
    await p.click('[data-action="paste-route"]');
    await p.waitForSelector('#route-paste-text');
    record('lock clears the paste textarea', (await p.inputValue('#route-paste-text')) === '');
    await p.click('[data-action="route-paste-cancel"]');

    record('paste route QA has zero console errors', errors.length === 0, errors.join(' | '));
    record('paste route QA has zero broken relative paths', fails.length === 0, fails.join(' | '));
    fs.unlinkSync(goodPath);
    await ctx.close();
  }

  {
    const errors = [];
    const fails = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => {
      globalThis.__RA_ACCOUNT_BYPASS__ = false;
      window.__pushSlots = {};
      window.__pushFetches = [];
      window.__pushConsole = [];
      const wrap = (fn) => function (...args) {
        window.__pushConsole.push(args.map((item) => String(item)).join(' '));
        return fn.apply(console, args);
      };
      console.log = wrap(console.log.bind(console));
      console.error = wrap(console.error.bind(console));
      const original = window.fetch.bind(window);
      window.fetch = async (input, init = {}) => {
        const url = String(input && input.url ? input.url : input);
        if (!url.includes('/push/')) return original(input, init);
        window.__pushFetches.push({ url, method: String((init && init.method) || 'GET') });
        const method = String((init && init.method) || 'GET').toUpperCase();
        if (url.endsWith('/push/register') && method === 'POST') {
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        const slotMatch = url.match(/\/push\/[^/]+\/([^/?#]+)$/);
        const boxMatch = url.match(/\/push\/([^/?#]+)$/);
        if (slotMatch && method === 'PUT') {
          const body = JSON.parse(String(init.body || '{}'));
          window.__pushSlots[slotMatch[1]] = { dateTag: slotMatch[1], iv: body.iv, ct: body.ct, storedAt: Date.now() };
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (slotMatch && method === 'DELETE') {
          delete window.__pushSlots[slotMatch[1]];
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (boxMatch && method === 'GET') {
          return new Response(JSON.stringify(Object.values(window.__pushSlots)), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (boxMatch && method === 'DELETE') {
          window.__pushSlots = {};
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ error: 'Not found.' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      };
    });
    const p = await ctx.newPage();
    attachPageGuards(p, errors, fails);
    await p.goto(base, { waitUntil: 'networkidle' });
    await createCulliganAccount(p, 'routepushqa');
    await p.click('[data-tab="settings"]');
    await p.waitForSelector('#route-delivery-settings');
    const statusBefore = await p.locator('#route-delivery-status').innerText();
    record('route delivery starts as Not set up', statusBefore.includes('Not set up'));
    await p.click('[data-action="route-push-setup"]');
    await p.waitForSelector('#route-push-code');
    const sheet = await p.locator('#sheet-root').innerText();
    record(
      'pairing sheet shows the one-time code and warnings',
      sheet.includes('Send this code to Adam once. After that, routes show up here on their own.') &&
        sheet.includes('Copy code') &&
        sheet.includes('Done') &&
        sheet.includes('Only send this to Adam. Anyone with this code can see your routes.') &&
        sheet.includes('After Adam confirms he has it, delete the message.')
    );
    const grouped = await p.locator('#route-push-code').innerText();
    record('pairing code is grouped in fours', grouped.split(/\s+/).every((part) => part.length <= 4) && grouped.includes('RA1-'));
    await p.click('[data-action="route-push-done"]');
    record('pairing code is gone after Done', (await p.locator('#route-push-code').count()) === 0);
    const statusAfter = await p.locator('#route-delivery-status').innerText();
    const pairedLabel = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      const key = Store.get().settings.routePush.pairedAt;
      const [y, m, d] = String(key).split('-').map(Number);
      return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    });
    record('route delivery status shows the paired date', statusAfter.includes('Getting routes from Adam since ' + pairedLabel), statusAfter);

    const { sampleRouteFile, sampleStop, FIXTURE_DATE, OTHER_DATE } = await import('./fixtures/syntheticRouteFile.mjs');
    await p.evaluate(async ({ route, date }) => {
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      const enc = await rp.encryptRoutePushMessage({ keys, date, route, createdAt: Date.now() });
      window.__pushSlots[enc.dateTag] = { dateTag: enc.dateTag, iv: enc.body.iv, ct: enc.body.ct, storedAt: Date.now() };
      window.__lastPushTag = enc.dateTag;
    }, { route: sampleRouteFile({ date: OTHER_DATE, stops: [sampleStop({ name: 'Sample Depot', street: '9 PINE ST' })] }), date: OTHER_DATE });

    await p.click('[data-tab="route"]');
    await p.fill('#route-date', FIXTURE_DATE);
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-route-push-notice]', { timeout: 8000 });
    const otherNotice = await p.locator('#app-view').innerText();
    const todayCount = await p.evaluate(async (date) => {
      const { Store } = await import('./src/store.js');
      return ((Store.getDay(date, false) || {}).stops || []).length;
    }, FIXTURE_DATE);
    const otherCount = await p.evaluate(async (date) => {
      const { Store } = await import('./src/store.js');
      return ((Store.getDay(date, false) || {}).stops || []).length;
    }, OTHER_DATE);
    record(
      'empty other-day push auto-imports without touching today',
      otherNotice.includes('Imported 1 stop for') && todayCount === 0 && otherCount === 1,
      'today=' + todayCount + ' other=' + otherCount
    );
    const slotAfterImport = await p.evaluate(() => Object.keys(window.__pushSlots).length);
    record('auto-import acks the slot', slotAfterImport === 0);

    await p.evaluate(async ({ route, date }) => {
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      const enc = await rp.encryptRoutePushMessage({ keys, date, route, createdAt: Date.now() });
      window.__pushSlots[enc.dateTag] = { dateTag: enc.dateTag, iv: enc.body.iv, ct: enc.body.ct, storedAt: Date.now() };
    }, { route: sampleRouteFile({ date: OTHER_DATE, stops: [sampleStop({ name: 'Sample Cafe', street: '8 PINE ST' })] }), date: OTHER_DATE });
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-action="route-push-review"]', { timeout: 8000 });
    const banner = await p.locator('#app-view').innerText();
    record('day with stops shows the review banner', banner.includes('Adam sent a new route for'));
    await p.click('[data-action="route-push-review"]');
    await p.waitForSelector('[data-action="route-file-replace"]');
    await p.click('[data-action="route-file-cancel"]');
    const slotAfterCancel = await p.evaluate(() => Object.keys(window.__pushSlots).length);
    record('cancel on Replace keeps the waiting slot', slotAfterCancel === 1);
    await p.click('[data-action="route-push-review"]');
    await p.waitForSelector('[data-action="route-file-replace"]');
    await p.click('[data-action="route-file-replace"]');
    if (await p.locator('#past-due-review-modal').count()) {
      await p.click('[data-action="past-due-done"]');
    }
    const slotAfterReplace = await p.evaluate(() => Object.keys(window.__pushSlots).length);
    record('confirmed Replace acks the slot', slotAfterReplace === 0);
    const remembered = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return (Store.get().settings.routePush.importedMsgIds || []).length;
    });
    record('confirmed Replace remembers the imported msgId', remembered >= 1, String(remembered));

    await p.evaluate(async ({ route, date }) => {
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      const enc = await rp.encryptRoutePushMessage({ keys, date, route, createdAt: Date.now() });
      window.__pushSlots[enc.dateTag] = { dateTag: enc.dateTag, iv: enc.body.iv, ct: enc.body.ct, storedAt: Date.now() };
    }, { route: sampleRouteFile({ date: FIXTURE_DATE, stops: [sampleStop({ name: 'Sample Diner', street: '6 PINE ST' })] }), date: FIXTURE_DATE });
    await p.fill('#route-date', FIXTURE_DATE);
    await p.evaluate(async ({ route, date }) => {
      const { Store } = await import('./src/store.js');
      if (!((Store.getDay(date, false) || {}).stops || []).length) {
        Store.update((st) => {
          if (!st.days[date]) st.days[date] = { date, stops: [{ id: 'seed', stopNumber: 'T9', code: 'T9', customerName: 'Sample Seed', name: 'Sample Seed', address: '1 SAMPLE ST', status: 'pending' }], phase: 'before', phaseTimes: {} };
        });
      }
    }, { route: sampleRouteFile({ date: FIXTURE_DATE }), date: FIXTURE_DATE });
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-action="route-push-review"]', { timeout: 8000 });
    await p.click('[data-action="route-push-dismiss-banner"]');
    record('dismiss leaves the waiting slot', (await p.evaluate(() => Object.keys(window.__pushSlots).length)) === 1);
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(400);
    record(
      'dismissed banner does not return on the next poll',
      (await p.locator('[data-route-push-banner]').count()) === 0 &&
        (await p.locator('[data-route-push-waiting]').count()) === 1 &&
        (await p.locator('#app-view').innerText()).includes('Route from Adam waiting')
    );
    await p.evaluate(async ({ route, date }) => {
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      const enc = await rp.encryptRoutePushMessage({ keys, date, route, createdAt: Date.now(), msgId: 'BBBBBBBBBBBBBBBBBBBBBB' });
      window.__pushSlots[enc.dateTag] = { dateTag: enc.dateTag, iv: enc.body.iv, ct: enc.body.ct, storedAt: Date.now() };
    }, { route: sampleRouteFile({ date: FIXTURE_DATE, stops: [sampleStop({ name: 'Sample Grill', street: '5 PINE ST' })] }), date: FIXTURE_DATE });
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-action="route-push-review"]', { timeout: 8000 });
    record('a newer msgId brings the full banner back', (await p.locator('[data-route-push-banner]').count()) === 1);
    await p.click('[data-action="route-push-dismiss-banner"]');

    await p.fill('#route-date', FIXTURE_DATE);
    await completeNextStop(p);
    await p.evaluate(async ({ route, date }) => {
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      const enc = await rp.encryptRoutePushMessage({ keys, date, route, createdAt: Date.now() });
      window.__pushSlots[enc.dateTag] = { dateTag: enc.dateTag, iv: enc.body.iv, ct: enc.body.ct, storedAt: Date.now() };
    }, { route: sampleRouteFile({ date: FIXTURE_DATE, stops: [sampleStop({ name: 'Sample Market', street: '7 PINE ST' })] }), date: FIXTURE_DATE });
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-route-push-banner]', { timeout: 8000 });
    const finishedBanner = await p.locator('#app-view').innerText();
    record(
      'finished-stops banner has Dismiss only',
      finishedBanner.includes('but this day has finished stops.') &&
        (await p.locator('[data-action="route-push-review"]').count()) === 0
    );
    const slotAfterFinished = await p.evaluate(() => Object.keys(window.__pushSlots).length);
    record('finished-stops block keeps the slot', slotAfterFinished === 1);
    await p.click('[data-action="route-push-dismiss-banner"]');
    record(
      'finished-day dismiss keeps the waiting link',
      (await p.locator('[data-route-push-waiting]').count()) >= 1
    );

    await p.click('[data-tab="route"]');
    await p.evaluate(async ({ date }) => {
      const { Store } = await import('./src/store.js');
      Store.update((st) => {
        if (st.days[date]) st.days[date].stops = [];
      });
    }, { date: FIXTURE_DATE });

    await p.evaluate(() => { window.__failNextAck = true; });
    await p.evaluate(async ({ route, date }) => {
      const original = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = String(input && input.url ? input.url : input);
        const method = String((init && init.method) || 'GET').toUpperCase();
        if (window.__failNextAck && url.includes('/push/') && method === 'DELETE' && /\/push\/[^/]+\/[^/]+$/.test(url)) {
          window.__failNextAck = false;
          window.__pushFetches.push({ url, method });
          return new Response(JSON.stringify({ error: 'Not found.' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        return original(input, init);
      };
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      const enc = await rp.encryptRoutePushMessage({ keys, date, route, createdAt: Date.now() });
      window.__pushSlots = {};
      window.__pushSlots[enc.dateTag] = { dateTag: enc.dateTag, iv: enc.body.iv, ct: enc.body.ct, storedAt: Date.now() };
    }, { route: sampleRouteFile({ date: FIXTURE_DATE, stops: [sampleStop({ name: 'Sample Inn', street: '4 PINE ST' })] }), date: FIXTURE_DATE });
    await p.fill('#route-date', FIXTURE_DATE);
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-route-push-notice]', { timeout: 8000 });
    const importedOnce = await p.evaluate(async (date) => {
      const { Store } = await import('./src/store.js');
      return ((Store.getDay(date, false) || {}).stops || []).length;
    }, FIXTURE_DATE);
    record('auto-import still lands when ack fails', importedOnce === 1 && (await p.evaluate(() => Object.keys(window.__pushSlots).length)) === 1);
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(400);
    const afterReplay = await p.locator('#app-view').innerText();
    const replayCount = await p.evaluate(async (date) => {
      const { Store } = await import('./src/store.js');
      return ((Store.getDay(date, false) || {}).stops || []).length;
    }, FIXTURE_DATE);
    record(
      'replay after a failed ack stays quiet and leaves the day unchanged',
      afterReplay.includes('couldn\'t be opened') === false &&
        replayCount === 1 &&
        (await p.evaluate(() => Object.keys(window.__pushSlots).length)) === 0,
      afterReplay.slice(0, 180)
    );

    await completeNextStop(p);
    record('push Undo hides after a stop is finished', (await p.locator('[data-action="route-push-undo"]').count()) === 0);

    const storageBlob = await p.evaluate(() => {
      const rows = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        rows.push(key + '=' + localStorage.getItem(key));
      }
      return rows.join('\n');
    });
    const secretNow = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return Store.get().settings.routePush.secret;
    });
    record('pairing secret is absent from plain localStorage', secretNow && storageBlob.includes(secretNow) === false);
    const consoleBlob = await p.evaluate(() => (window.__pushConsole || []).join('\n'));
    record('console does not contain the pairing secret or sample stop name', consoleBlob.includes(secretNow) === false && consoleBlob.includes('Sample Depot') === false);

    await p.click('[data-tab="settings"]');
    const oldPair = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      const rp = await import('./src/routePush.js');
      const secret = rp.base64UrlToBytes(Store.get().settings.routePush.secret);
      const keys = await rp.deriveRoutePushKeys(secret);
      window.__oldReadToken = keys.readToken;
      window.__oldMailbox = keys.mailboxId;
      window.__repairDeletes = [];
      window.__failNextRegister = true;
      const original = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = String(input && input.url ? input.url : input);
        const method = String((init && init.method) || 'GET').toUpperCase();
        const headers = init.headers || {};
        const auth = headers.Authorization || headers.authorization || '';
        if (url.includes('/push/') && method === 'DELETE' && !/\/push\/[^/]+\/[^/]+$/.test(url)) {
          window.__repairDeletes.push({ url, auth });
        }
        if (window.__failNextRegister && url.endsWith('/push/register') && method === 'POST') {
          window.__failNextRegister = false;
          return new Response(JSON.stringify({ error: 'Bad request.' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
        }
        return original(input, init);
      };
      return { secret: Store.get().settings.routePush.secret };
    });
    await p.click('[data-action="route-push-setup"]');
    await p.waitForTimeout(400);
    const afterRepairFail = await p.evaluate(async () => {
      const { Store } = await import('./src/store.js');
      return {
        secret: Store.get().settings.routePush.secret,
        deletes: window.__repairDeletes || [],
        oldToken: window.__oldReadToken,
        oldMailbox: window.__oldMailbox
      };
    });
    record(
      're-pair deletes the old mailbox with the old read token before switching keys',
      afterRepairFail.deletes.some((item) => item.url.includes(afterRepairFail.oldMailbox) && String(item.auth).includes(afterRepairFail.oldToken))
    );
    record('failed re-pair does not leave the old secret in settings', afterRepairFail.secret === '', oldPair.secret ? 'cleared' : 'missing');

    await p.click('[data-tab="route"]');
    await p.click('[data-action="lock-now"]');
    const fetchesBeforeLockWait = await p.evaluate(() => window.__pushFetches.length);
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(300);
    const fetchesAfterLock = await p.evaluate(() => window.__pushFetches.length);
    record('locked app does not fetch route push', fetchesAfterLock === fetchesBeforeLockWait);

    record('route push QA has zero console errors', errors.length === 0, errors.join(' | '));
    record('route push QA has zero broken relative paths', fails.length === 0, fails.join(' | '));
    await ctx.close();
  }
} catch (err) {
  record('browser QA run', false, String(err && err.stack || err));
} finally {
  await browser.close();
  server.close();
}

const failedChecks = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failedChecks.length) + '/' + results.length + ' browser checks passed');
if (failedChecks.length) {
  process.exitCode = 1;
}
