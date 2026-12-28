// Parses pasted stop lists: CSV, TSV, pipe-separated, or plain lines.

import { composeImportedNotes, parsePeriodValue, parseStopNoteDetails } from './stopNotes.js';

const HEADER_ALIASES = {
  code: ['code', 'stop', 'stop #', 'stop#', 'stop code', 'stopcode', 'stop number', 'stopnumber', 'no', 'no.', '#', 'number', 'seq', 'order'],
  name: ['name', 'customer', 'customer name', 'stop name', 'business', 'account name', 'location'],
  address: ['address', 'addr', 'street', 'street address', 'location address'],
  notes: ['notes', 'note', 'comments', 'comment', 'access', 'access notes', 'delivery notes', 'instructions'],
  tags: ['tags', 'tag', 'product', 'products', 'item', 'items', 'type'],
  willCall: ['will call', 'willcall', 'will_call', 'wc'],
  lat: ['lat', 'latitude'],
  lng: ['lng', 'lon', 'long', 'longitude'],
  account: ['acct', 'acct #', 'acct#', 'account', 'account #', 'account#', 'account number', 'account no', 'account no.', 'account_number'],
  period: ['period', 'per', 'billing period', 'periods', 'past due periods'],
  balance: ['balance', 'bal', 'amount due', 'amt due', 'amount'],
  phone: ['phone', 'tel', 'telephone', 'mobile', 'cell', 'phone number']
};

const CODE_RE = /^[A-Za-z]{0,4}\d{1,6}[A-Za-z0-9-]*$|^\d{2,4}-\d{2,6}$/;

function splitRow(line, delim) {
  if (delim === '|') return line.split('|').map((c) => c.trim());
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') { cur += '"'; i++; }
      else q = !q;
    } else if (ch === delim && !q) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function detectDelim(lines) {
  const sample = lines.slice(0, 5);
  const count = (d) => sample.reduce((a, l) => a + splitRow(l, d).length - 1, 0);
  const opts = [['\t', count('\t')], ['|', count('|')], [',', count(',')], [';', count(';')]];
  opts.sort((a, b) => b[1] - a[1]);
  return opts[0][1] > 0 ? opts[0][0] : null;
}

function headerMap(cells) {
  const map = {};
  let hits = 0;
  cells.forEach((c, i) => {
    const k = c.toLowerCase().replace(/[*:]/g, '').trim();
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(k) && map[field] === undefined) { map[field] = i; hits++; break; }
    }
  });
  if (hits >= 2) return map;
  if (hits === 1 && (map.name !== undefined || map.address !== undefined)) return map;
  return null;
}

const truthy = (v) => /^(y|yes|true|1|x|will ?call)$/i.test(String(v || '').trim());
const splitTags = (v) => String(v || '').split(/[;,/]|\s\+\s/).map((t) => t.trim()).filter(Boolean);

function numOrNull(v) {
  const t = String(v == null ? '' : v).trim();
  const n = Number(t);
  return t !== '' && Number.isFinite(n) ? n : null;
}

function stripWillCall(v) {
  return String(v || '').replace(/\s*[\(\[]?\bwill ?call\b[\)\]]?\s*/ig, ' ').replace(/\s{2,}/g, ' ').trim();
}

function blankStop() {
  return {
    stopNumber: '', code: '', customerName: '', name: '', address: '', notes: '', tags: [], willCall: false, lat: null, lng: null,
    accountNumber: '', billingPeriod: null, balance: '', phone: ''
  };
}

function applyBillingFields(s, extras = {}) {
  const accountNumber = String(extras.accountNumber || extras.account || s.accountNumber || '').trim();
  const phone = String(extras.phone || s.phone || '').trim();
  const period = parsePeriodValue(extras.billingPeriod != null ? extras.billingPeriod : (extras.period != null ? extras.period : s.billingPeriod));
  const balance = extras.balance != null && extras.balance !== '' ? String(extras.balance).trim() : String(s.balance || '').trim();
  s.accountNumber = accountNumber;
  s.phone = phone;
  s.billingPeriod = period;
  s.balance = balance;
  s.notes = composeImportedNotes(s.notes, { accountNumber, phone, billingPeriod: period, balance });
  const details = parseStopNoteDetails(s);
  s.accountNumber = details.accountNumber || accountNumber;
  s.phone = details.phone || phone;
  s.billingPeriod = details.period != null ? details.period : period;
  s.balance = details.balance || balance;
  return s;
}

function finalizeStop(s) {
  const stopNumber = String(s.stopNumber || s.code || '');
  const customerName = String(s.customerName || s.name || '');
  s.stopNumber = stopNumber;
  s.code = stopNumber;
  s.customerName = customerName;
  s.name = customerName;
  applyBillingFields(s);
  return s;
}

/** Plain line, e.g. "T3 Oak St Bakery, 120 Oak St" or "3) 120 Oak St" or "120 Oak St". */
function parsePlainLine(line) {
  const s = blankStop();
  let rest = line.replace(/^[-*\u2022]\s*/, '').trim();
  s.willCall = /\bwill ?call\b/i.test(rest);
  const generic = rest.match(/^([A-Za-z0-9][A-Za-z0-9._-]{0,46}):\s*(.+)$/);
  const lettered = rest.match(/^([A-Za-z]{1,3}\d{1,4}[A-Za-z]?)[.):\-]?\s+(.*)$/);
  const numbered = rest.match(/^(\d{1,3})[.):\-]\s+(.*)$/);
  if (generic) { s.code = generic[1]; rest = generic[2]; }
  else if (lettered) { s.code = lettered[1]; rest = lettered[2]; }
  else if (numbered) { s.code = numbered[1]; rest = numbered[2]; }
  const dashSplit = rest.split(/\s+-\s+/);
  if (dashSplit.length >= 2 && generic) {
    s.name = dashSplit[0].trim();
    s.address = dashSplit.slice(1).join(' - ').trim();
    s.address = stripWillCall(s.address);
    s.name = stripWillCall(s.name);
    return finalizeStop(s);
  }
  const parts = rest.split(/\s+[\u2013\u2014-]\s+|,\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 1) {
    if (/^\d/.test(parts[0])) s.address = parts[0]; else s.name = parts[0];
  } else if (parts.length > 1) {
    const addrIdx = parts.findIndex((p) => /^\d/.test(p));
    if (addrIdx > 0) { s.name = parts.slice(0, addrIdx).join(', '); s.address = parts.slice(addrIdx).join(', '); }
    else if (addrIdx === 0) { s.address = parts.join(', '); }
    else { s.name = parts[0]; s.address = parts.slice(1).join(', '); }
  }
  s.address = stripWillCall(s.address);
  s.name = stripWillCall(s.name);
  return finalizeStop(s);
}

/**
 * @returns {{ stops: object[], warnings: string[] }}
 */
export function parseStopList(text) {
  const warnings = [];
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { stops: [], warnings: ['Nothing to import.'] };
  const genericLines = lines.every((l) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,46}:\s+\S/.test(l));
  const delim = genericLines ? null : detectDelim(lines);
  const stops = [];
  if (!delim) {
    for (const l of lines) {
      const s = parsePlainLine(l);
      if (s.name || s.address) stops.push(finalizeStop(s));
    }
    return { stops, warnings };
  }
  let rows = lines.map((l) => splitRow(l, delim));
  const map = headerMap(rows[0]);
  if (map) rows = rows.slice(1);
  rows.forEach((cells, idx) => {
    if (cells.every((c) => !c)) return;
    const s = blankStop();
    if (map) {
      const get = (f) => (map[f] !== undefined ? cells[map[f]] || '' : '');
      s.code = String(get('code') || '');
      s.name = get('name');
      s.address = get('address');
      s.notes = get('notes');
      s.tags = splitTags(get('tags'));
      s.accountNumber = get('account');
      s.phone = get('phone');
      s.billingPeriod = parsePeriodValue(get('period'));
      s.balance = get('balance');
      s.willCall = truthy(get('willCall')) || /\bwill ?call\b/i.test(s.notes);
      s.lat = numOrNull(get('lat'));
      s.lng = numOrNull(get('lng'));
      if (!s.name && !s.address) { warnings.push('Row ' + (idx + 1) + ' skipped (no name or address).'); return; }
    } else if (cells.length === 1) {
      // Only one delimited cell on this line (e.g. "2) Library - 75 Maple St"): treat as a plain line.
      Object.assign(s, parsePlainLine(cells[0]));
      if (!s.name && !s.address) return;
    } else {
      // Positional: [code,] name, address, [notes, tags, lat, lng]. "Will call" cells set the flag.
      let c = cells.slice();
      const lead = c[0].match(/^([A-Za-z]{1,3}\d{1,4}[A-Za-z]?|\d{1,3}[.):\-])\s+(.+)$/);
      if (lead && !/^\d/.test(lead[2])) { s.code = lead[1].replace(/[.):\-]$/, ''); c[0] = lead[2]; }
      if (c.length >= 2 && CODE_RE.test(c[0]) && !(/^\d+$/.test(c[0]) && /^[A-Za-z]/.test(c[1]) && !/^\d/.test(c[2] || ''))) {
        // A bare number followed by a word is more likely a house number + street than a code.
        const bareNumberIsAddress = /^\d+$/.test(c[0]) && c.length === 2 && /^[A-Za-z]/.test(c[1]);
        if (!bareNumberIsAddress) { s.code = c[0]; c = c.slice(1); }
      }
      const wcIdx = c.findIndex((x) => /^will ?call$/i.test(x));
      if (wcIdx >= 0) { s.willCall = true; c.splice(wcIdx, 1); }
      let name = c[0] || '';
      let address = c[1] || '';
      if (c.length === 1) {
        if (/^\d/.test(name)) { address = name; name = ''; }
      } else if (/^\d/.test(name) && !/^\d/.test(address)) {
        const t = name; name = address; address = t;
      }
      s.name = name;
      s.address = address;
      const extra = c.slice(2);
      const nums = extra.filter((x) => numOrNull(x) !== null && /^-?\d+\.\d+$/.test(x));
      const textCells = extra.filter((x) => !nums.includes(x));
      s.notes = textCells[0] || '';
      s.tags = splitTags(textCells[1]);
      if (textCells.length > 2) s.notes = [s.notes].concat(textCells.slice(2)).filter(Boolean).join(' | ');
      if (nums.length >= 2) { s.lat = numOrNull(nums[0]); s.lng = numOrNull(nums[1]); }
      if (!s.willCall && (/\bwill ?call\b/i.test(s.notes) || /\bwill ?call\b/i.test(s.address) || /\bwill ?call\b/i.test(s.name))) s.willCall = true;
      s.address = stripWillCall(s.address);
      s.name = stripWillCall(s.name);
      if (!s.name && !s.address) return;
    }
    stops.push(finalizeStop(s));
  });
  return { stops, warnings };
}
