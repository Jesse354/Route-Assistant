// Durable Object: upfront fixed-chunk Live Voice lease metering.
// Never stores audio, transcripts, or API secrets.

export const LEASE_CHUNK_SEC = 600;
export const XAI_MAX_SESSION_SEC = 900;
export const CONNECT_TTL_SEC = 60;

export const TIER_QUOTAS = {
  tier3_light: { capSec: 2 * 3600, period: 'month' },
  tier3_standard: { capSec: 5 * 3600, period: 'month' },
  tier4_full_b2b: { capSec: 10 * 3600, period: 'week' },
  tier4_full_appstore: { capSec: 10 * 3600, period: 'week' }
};

export function quotaForTier(tierId) {
  return TIER_QUOTAS[tierId] || null;
}

export function quotaPeriodKey(tierId, now = new Date()) {
  const quota = quotaForTier(tierId);
  if (!quota) return '';
  const d = now instanceof Date ? now : new Date(now);
  const year = d.getUTCFullYear();
  if (quota.period === 'month') {
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    return year + '-' + month;
  }
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
  return tmp.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function emptyState() {
  return { windows: {}, activeLease: null };
}

export class VoiceQuotaDO {
  constructor(state) {
    this.state = state;
  }

  async load() {
    const stored = await this.state.storage.get('quota');
    if (!stored || typeof stored !== 'object') return emptyState();
    return {
      windows: stored.windows && typeof stored.windows === 'object' ? stored.windows : {},
      activeLease: stored.activeLease && typeof stored.activeLease === 'object' ? stored.activeLease : null
    };
  }

  async save(data) {
    await this.state.storage.put('quota', data);
  }

  leaseActive(lease, nowMs) {
    if (!lease || !lease.leaseId) return false;
    if (lease.closed) return false;
    return Number(lease.expiresAtMs) > nowMs;
  }

  windowFor(data, periodKey, capSec) {
    const current = data.windows[periodKey];
    if (!current || typeof current !== 'object') {
      data.windows[periodKey] = { usedSec: 0, capSec };
      return data.windows[periodKey];
    }
    current.capSec = capSec;
    current.usedSec = Math.max(0, Math.floor(Number(current.usedSec) || 0));
    return current;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let body = {};
    if (request.method === 'POST') {
      try { body = await request.json(); } catch (_) { body = {}; }
    }
    const nowMs = Date.now();

    if (request.method === 'POST' && path === '/reserve') {
      return this.reserve(body, nowMs);
    }
    if (request.method === 'POST' && path === '/release') {
      return this.release(body, nowMs);
    }
    if (request.method === 'POST' && path === '/abort') {
      return this.abort(body, nowMs);
    }
    if (request.method === 'GET' && path === '/status') {
      return this.status(url, nowMs);
    }
    return json({ error: 'Unknown quota operation.' }, 404);
  }

  async reserve(body, nowMs) {
    const tierId = String(body.tierId || '');
    const quota = quotaForTier(tierId);
    if (!quota) return json({ error: 'This plan does not include Live Voice.', code: 'ENTITLEMENT_TIER' }, 403);

    const periodKey = String(body.periodKey || quotaPeriodKey(tierId, new Date(nowMs)));
    const data = await this.load();
    if (this.leaseActive(data.activeLease, nowMs)) {
      return json({
        error: 'A Live Voice call is already active for this account.',
        code: 'CONCURRENT_SESSION',
        leaseId: data.activeLease.leaseId
      }, 409);
    }

    const window = this.windowFor(data, periodKey, quota.capSec);
    const remainingBefore = Math.max(0, quota.capSec - window.usedSec);
    if (remainingBefore <= 0) {
      data.activeLease = null;
      await this.save(data);
      return json({ code: 'QUOTA_EXHAUSTED', remainingSec: 0, capSec: quota.capSec, quotaPeriod: periodKey }, 402);
    }

    const requested = Math.max(1, Math.floor(Number(body.leaseSec) || LEASE_CHUNK_SEC));
    const leaseDurationSec = Math.max(1, Math.min(requested, remainingBefore, XAI_MAX_SESSION_SEC, LEASE_CHUNK_SEC));
    window.usedSec += leaseDurationSec;
    const leaseId = 'lv_' + nowMs.toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    data.activeLease = {
      leaseId,
      durationSec: leaseDurationSec,
      startedAtMs: nowMs,
      expiresAtMs: nowMs + leaseDurationSec * 1000,
      periodKey,
      closed: false
    };
    await this.save(data);
    return json({
      leaseId,
      leaseDurationSec,
      remainingSec: Math.max(0, quota.capSec - window.usedSec),
      capSec: quota.capSec,
      quotaPeriod: periodKey
    }, 200);
  }

  async release(body, nowMs) {
    const data = await this.load();
    const leaseId = String(body.leaseId || '');
    if (data.activeLease && (!leaseId || data.activeLease.leaseId === leaseId)) {
      data.activeLease.closed = true;
      data.activeLease.expiresAtMs = Math.min(Number(data.activeLease.expiresAtMs) || nowMs, nowMs);
      data.activeLease = null;
      await this.save(data);
    }
    return json({ ok: true }, 200);
  }

  async abort(body, nowMs) {
    const data = await this.load();
    const lease = data.activeLease;
    const leaseId = String(body.leaseId || '');
    if (lease && (!leaseId || lease.leaseId === leaseId)) {
      const periodKey = lease.periodKey;
      const refund = Math.max(0, Math.floor(Number(lease.durationSec) || 0));
      if (periodKey && data.windows[periodKey]) {
        data.windows[periodKey].usedSec = Math.max(0, (Number(data.windows[periodKey].usedSec) || 0) - refund);
      }
      data.activeLease = null;
      await this.save(data);
    }
    return json({ ok: true }, 200);
  }

  async status(url, nowMs) {
    const tierId = String(url.searchParams.get('tierId') || '');
    const quota = quotaForTier(tierId);
    const data = await this.load();
    if (!quota) return json({ error: 'This plan does not include Live Voice.', code: 'ENTITLEMENT_TIER' }, 403);
    const periodKey = quotaPeriodKey(tierId, new Date(nowMs));
    const window = data.windows[periodKey] || { usedSec: 0, capSec: quota.capSec };
    return json({
      remainingSec: Math.max(0, quota.capSec - (Number(window.usedSec) || 0)),
      capSec: quota.capSec,
      quotaPeriod: periodKey,
      active: this.leaseActive(data.activeLease, nowMs)
    }, 200);
  }
}

export function createMemoryVoiceQuotaNamespace() {
  const instances = new Map();
  function storage() {
    const map = new Map();
    return {
      async get(key) { return map.has(key) ? map.get(key) : undefined; },
      async put(key, value) { map.set(key, value); }
    };
  }
  return {
    idFromName(name) { return String(name); },
    get(id) {
      const key = String(id);
      if (!instances.has(key)) {
        instances.set(key, new VoiceQuotaDO({ storage: storage() }));
      }
      const inst = instances.get(key);
      return {
        fetch(input, init) {
          const req = input instanceof Request ? input : new Request(input, init);
          return inst.fetch(req);
        }
      };
    }
  };
}
