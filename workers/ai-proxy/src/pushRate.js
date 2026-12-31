// Durable Object: per-key route-push rate limit.
// Never stores tokens, mailbox ids, bodies, or plaintext.

export const PUSH_RATE_LIMIT = 60;
export const PUSH_RATE_WINDOW_MS = 60_000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export class PushRateDO {
  constructor(state) {
    this.state = state;
  }

  async load() {
    const stored = await this.state.storage.get('rate');
    if (!stored || typeof stored !== 'object') return { stamps: [] };
    const stamps = Array.isArray(stored.stamps) ? stored.stamps.map((n) => Number(n)).filter((n) => Number.isFinite(n)) : [];
    return { stamps };
  }

  async save(data) {
    await this.state.storage.put('rate', data);
  }

  async clearIfEmpty(stamps) {
    if (stamps.length) return false;
    if (typeof this.state.storage.deleteAll === 'function') {
      await this.state.storage.deleteAll();
    } else if (typeof this.state.storage.delete === 'function') {
      await this.state.storage.delete('rate');
    }
    return true;
  }

  async scheduleClear(now) {
    if (typeof this.state.storage.setAlarm === 'function') {
      await this.state.storage.setAlarm(now + PUSH_RATE_WINDOW_MS);
    }
  }

  async alarm() {
    const now = Date.now();
    const data = await this.load();
    data.stamps = data.stamps.filter((stamp) => now - stamp < PUSH_RATE_WINDOW_MS);
    if (await this.clearIfEmpty(data.stamps)) return;
    await this.save(data);
    const oldest = Math.min(...data.stamps);
    await this.scheduleClear(oldest);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/hit') {
      return json({ error: 'Not found.' }, 404);
    }
    const now = Date.now();
    const data = await this.load();
    data.stamps = data.stamps.filter((stamp) => now - stamp < PUSH_RATE_WINDOW_MS);
    if (!data.stamps.length) await this.clearIfEmpty(data.stamps);
    if (data.stamps.length >= PUSH_RATE_LIMIT) {
      await this.save(data);
      await this.scheduleClear(now);
      return json({ ok: false, limited: true }, 429);
    }
    data.stamps.push(now);
    await this.save(data);
    await this.scheduleClear(now);
    return json({ ok: true, limited: false }, 200);
  }
}

export function createMemoryPushRateNamespace() {
  const instances = new Map();
  function storage() {
    const map = new Map();
    return {
      async get(key) { return map.has(key) ? map.get(key) : undefined; },
      async put(key, value) { map.set(key, value); },
      async delete(key) { map.delete(key); },
      async deleteAll() { map.clear(); },
      async setAlarm() {},
      _map: map
    };
  }
  return {
    idFromName(name) { return String(name); },
    get(id) {
      const key = String(id);
      if (!instances.has(key)) {
        instances.set(key, new PushRateDO({ storage: storage() }));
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

const memoryHits = new Map();

export function resetMemoryPushRate() {
  memoryHits.clear();
}

export function takeMemoryPushRateSlot(clientId, now = Date.now()) {
  const key = String(clientId || 'unknown');
  const stamps = (memoryHits.get(key) || []).filter((stamp) => now - stamp < PUSH_RATE_WINDOW_MS);
  if (!stamps.length) memoryHits.delete(key);
  if (stamps.length >= PUSH_RATE_LIMIT) {
    memoryHits.set(key, stamps);
    return false;
  }
  stamps.push(now);
  memoryHits.set(key, stamps);
  return true;
}
