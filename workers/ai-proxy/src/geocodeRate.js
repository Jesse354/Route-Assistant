// Durable Object: per-client Census geocode rate limit.
// Never stores addresses, coordinates, or request bodies.

export const GEOCODE_RATE_LIMIT = 30;
export const GEOCODE_RATE_WINDOW_MS = 60_000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export class GeocodeRateDO {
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
      await this.state.storage.setAlarm(now + GEOCODE_RATE_WINDOW_MS);
    }
  }

  async alarm() {
    const now = Date.now();
    const data = await this.load();
    data.stamps = data.stamps.filter((stamp) => now - stamp < GEOCODE_RATE_WINDOW_MS);
    if (await this.clearIfEmpty(data.stamps)) return;
    await this.save(data);
    const oldest = Math.min(...data.stamps);
    await this.scheduleClear(oldest);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/hit') {
      return json({ error: 'Use POST /hit.' }, 404);
    }
    const now = Date.now();
    const data = await this.load();
    data.stamps = data.stamps.filter((stamp) => now - stamp < GEOCODE_RATE_WINDOW_MS);
    if (!data.stamps.length) await this.clearIfEmpty(data.stamps);
    if (data.stamps.length >= GEOCODE_RATE_LIMIT) {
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

export function createMemoryGeocodeRateNamespace() {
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
        instances.set(key, new GeocodeRateDO({ storage: storage() }));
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

export function resetMemoryGeocodeRate() {
  memoryHits.clear();
}

export function takeMemoryGeocodeRateSlot(clientId, now = Date.now()) {
  const key = String(clientId || 'unknown');
  const stamps = (memoryHits.get(key) || []).filter((stamp) => now - stamp < GEOCODE_RATE_WINDOW_MS);
  if (!stamps.length) memoryHits.delete(key);
  if (stamps.length >= GEOCODE_RATE_LIMIT) {
    memoryHits.set(key, stamps);
    return false;
  }
  stamps.push(now);
  memoryHits.set(key, stamps);
  return true;
}
