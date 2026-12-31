// Durable Object: one encrypted route-push mailbox per mailboxId.
// Never stores plaintext dates, tokens, or route bodies. Never logs request data.

export const ROUTE_PUSH_MAX_SLOTS = 7;
export const ROUTE_PUSH_SLOT_MAX_MS = 72 * 60 * 60 * 1000;
export const ROUTE_PUSH_MAILBOX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const ROUTE_PUSH_MAX_BODY_BYTES = 400 * 1024;
export const ROUTE_PUSH_REGISTER_MAX_BODY_BYTES = 1024;

const NOT_FOUND = 'Not found.';
const BAD_REQUEST = 'Bad request.';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function notFound() {
  return json({ error: NOT_FOUND }, 404);
}

function badRequest() {
  return json({ error: BAD_REQUEST }, 400);
}

function timingSafeEqual(a, b) {
  const left = String(a == null ? '' : a);
  const right = String(b == null ? '' : b);
  const len = Math.max(left.length, right.length);
  let diff = left.length === right.length ? 0 : 1;
  for (let i = 0; i < len; i++) {
    const lc = i < left.length ? left.charCodeAt(i) : 0;
    const rc = i < right.length ? right.charCodeAt(i) : 0;
    diff |= lc ^ rc;
  }
  return diff === 0;
}

function base64UrlToBytes(text) {
  const raw = String(text == null ? '' : text).replace(/-/g, '+').replace(/_/g, '/');
  const pad = raw.length % 4 === 0 ? '' : '='.repeat(4 - (raw.length % 4));
  const bin = atob(raw + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Base64Url(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function bearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : '';
}

function isHash(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function isMailboxId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function isDateTag(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function isB64Url(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 600000 && /^[A-Za-z0-9_-]+$/.test(value);
}

export class RoutePushMailbox {
  constructor(state) {
    this.state = state;
  }

  async load() {
    const stored = await this.state.storage.get('mailbox');
    if (!stored || typeof stored !== 'object') return null;
    const slots = stored.slots && typeof stored.slots === 'object' && !Array.isArray(stored.slots) ? stored.slots : {};
    return {
      readHash: typeof stored.readHash === 'string' ? stored.readHash : '',
      writeHash: typeof stored.writeHash === 'string' ? stored.writeHash : '',
      slots,
      lastTrafficAt: Number(stored.lastTrafficAt) || 0
    };
  }

  async save(data) {
    await this.state.storage.put('mailbox', data);
  }

  async wipe() {
    if (typeof this.state.storage.deleteAll === 'function') {
      await this.state.storage.deleteAll();
    } else if (typeof this.state.storage.delete === 'function') {
      await this.state.storage.delete('mailbox');
    }
  }

  nextAlarmAt(data, now) {
    if (!data) return 0;
    let next = (Number(data.lastTrafficAt) || now) + ROUTE_PUSH_MAILBOX_IDLE_MS;
    const slots = data.slots || {};
    for (const slot of Object.values(slots)) {
      const exp = Number(slot && slot.expiresAt) || 0;
      if (!exp) continue;
      if (exp < next) next = exp;
    }
    return next;
  }

  async scheduleAlarm(data, now) {
    if (typeof this.state.storage.setAlarm !== 'function') return;
    const next = this.nextAlarmAt(data, now);
    if (next > 0) await this.state.storage.setAlarm(next);
  }

  pruneSlots(data, now) {
    const slots = data.slots || {};
    let changed = false;
    for (const [tag, slot] of Object.entries(slots)) {
      const expiresAt = Number(slot && slot.expiresAt) || 0;
      if (!expiresAt || now >= expiresAt) {
        delete slots[tag];
        changed = true;
      }
    }
    data.slots = slots;
    return changed;
  }

  async alarm() {
    const now = Date.now();
    const data = await this.load();
    if (!data) return;
    if (now - (Number(data.lastTrafficAt) || 0) >= ROUTE_PUSH_MAILBOX_IDLE_MS) {
      await this.wipe();
      return;
    }
    this.pruneSlots(data, now);
    await this.save(data);
    await this.scheduleAlarm(data, now);
  }

  async touch(data, now) {
    data.lastTrafficAt = now;
    this.pruneSlots(data, now);
    await this.save(data);
    await this.scheduleAlarm(data, now);
  }

  async authorize(data, token, kind) {
    if (!data || !token) return false;
    let raw;
    try {
      raw = base64UrlToBytes(token);
    } catch (_) {
      return false;
    }
    if (raw.length !== 32) return false;
    const hash = await sha256Base64Url(raw);
    if (kind === 'read') return timingSafeEqual(hash, data.readHash);
    if (kind === 'write') return timingSafeEqual(hash, data.writeHash);
    return false;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const now = Date.now();

    if (request.method === 'POST' && path === '/register') {
      let body;
      try {
        body = await request.json();
      } catch (_) {
        return badRequest();
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest();
      if (!isMailboxId(body.mailboxId) || !isHash(body.readHash) || !isHash(body.writeHash)) return badRequest();
      const existing = await this.load();
      if (existing && existing.readHash) {
        const token = bearerToken(request);
        const ok = await this.authorize(existing, token, 'read');
        if (!ok) return notFound();
      }
      const next = {
        readHash: body.readHash,
        writeHash: body.writeHash,
        slots: {},
        lastTrafficAt: now
      };
      await this.save(next);
      await this.scheduleAlarm(next, now);
      return json({ ok: true }, 200);
    }

    const data = await this.load();
    const token = bearerToken(request);

    if (request.method === 'GET' && path === '/mailbox') {
      if (!data || !(await this.authorize(data, token, 'read'))) return notFound();
      await this.touch(data, now);
      const slots = [];
      for (const [dateTag, slot] of Object.entries(data.slots || {})) {
        if (!slot || typeof slot !== 'object') continue;
        slots.push({
          dateTag,
          iv: slot.iv,
          ct: slot.ct,
          storedAt: slot.storedAt
        });
      }
      return json(slots, 200);
    }

    if (request.method === 'DELETE' && path === '/mailbox') {
      if (!data || !(await this.authorize(data, token, 'read'))) return notFound();
      await this.wipe();
      return json({ ok: true }, 200);
    }

    const slotMatch = path.match(/^\/slot\/([A-Za-z0-9_-]{22})$/);
    if (slotMatch) {
      const dateTag = slotMatch[1];
      if (!isDateTag(dateTag)) return badRequest();

      if (request.method === 'PUT') {
        if (!data || !(await this.authorize(data, token, 'write'))) return notFound();
        let body;
        try {
          body = await request.json();
        } catch (_) {
          return badRequest();
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest();
        if (body.v !== 1 || !isB64Url(body.iv) || !isB64Url(body.ct)) return badRequest();
        const expiresAt = Number(body.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= now) return badRequest();
        this.pruneSlots(data, now);
        const tags = Object.keys(data.slots || {});
        if (!data.slots[dateTag] && tags.length >= ROUTE_PUSH_MAX_SLOTS) return badRequest();
        data.slots[dateTag] = {
          iv: body.iv,
          ct: body.ct,
          storedAt: now,
          expiresAt: Math.min(expiresAt, now + ROUTE_PUSH_SLOT_MAX_MS)
        };
        await this.touch(data, now);
        return json({ ok: true }, 200);
      }

      if (request.method === 'DELETE') {
        if (!data || !(await this.authorize(data, token, 'read'))) return notFound();
        this.pruneSlots(data, now);
        if (data.slots && data.slots[dateTag]) delete data.slots[dateTag];
        await this.touch(data, now);
        return json({ ok: true }, 200);
      }
    }

    return notFound();
  }
}

function memoryStorage() {
  const map = new Map();
  let alarmAt = 0;
  return {
    async get(key) { return map.has(key) ? map.get(key) : undefined; },
    async put(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
    async deleteAll() { map.clear(); },
    async setAlarm(when) { alarmAt = Number(when) || 0; },
    async getAlarm() { return alarmAt || null; },
    _map: map
  };
}

export function createMemoryRoutePushNamespace() {
  const instances = new Map();
  return {
    idFromName(name) { return String(name); },
    get(id) {
      const key = String(id);
      if (!instances.has(key)) {
        const storage = memoryStorage();
        instances.set(key, { inst: new RoutePushMailbox({ storage }), storage });
      }
      const entry = instances.get(key);
      return {
        fetch(input, init) {
          const req = input instanceof Request ? input : new Request(input, init);
          return entry.inst.fetch(req);
        },
        alarm() { return entry.inst.alarm(); },
        storage: entry.storage
      };
    },
    _instances: instances
  };
}

let memoryNamespace = createMemoryRoutePushNamespace();

export function resetMemoryRoutePush() {
  memoryNamespace = createMemoryRoutePushNamespace();
}

export function getMemoryRoutePushNamespace() {
  return memoryNamespace;
}

export function getMemoryRoutePushMailbox(mailboxId) {
  return memoryNamespace.get(mailboxId);
}
