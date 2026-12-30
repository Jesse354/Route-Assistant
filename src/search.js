// In-memory Today-stop search. Queries are never persisted, logged, or put in the URL.

export function normalizeSearchText(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function stripLeadingZeros(value) {
  const digits = String(value == null ? '' : value).replace(/\D/g, '');
  if (!digits) return '';
  return digits.replace(/^0+/, '') || '0';
}

export function isAccountDigitQuery(query) {
  const raw = String(query == null ? '' : query).trim();
  if (!raw || !/\d/.test(raw)) return false;
  return /^#?[\d\s-]+$/.test(raw);
}

export function accountNumbersMatch(query, account) {
  if (!isAccountDigitQuery(query)) return false;
  const q = stripLeadingZeros(query);
  const a = stripLeadingZeros(account);
  if (!q || !a) return false;
  return a.includes(q);
}

export function accountsExactMatch(query, account) {
  if (!isAccountDigitQuery(query)) return false;
  const q = stripLeadingZeros(query);
  const a = stripLeadingZeros(account);
  return !!(q && a && q === a);
}

function fieldText(stop, key) {
  if (!stop) return '';
  if (key === 'name') return String(stop.customerName || stop.name || '');
  if (key === 'account') return String(stop.accountNumber || stop.account || '');
  if (key === 'stop') {
    const extra = Array.isArray(stop.mergedStopNumbers) ? stop.mergedStopNumbers.join(' ') : '';
    return String([stop.stopNumber || stop.code || '', extra].filter(Boolean).join(' '));
  }
  if (key === 'address') return String(stop.address || '');
  if (key === 'notes') return String([stop.notes, stop.logNote, stop.phone].filter(Boolean).join(' '));
  return '';
}

export function stopMatchesQuery(stop, query) {
  const raw = String(query == null ? '' : query).trim();
  if (!raw) return true;
  const needle = normalizeSearchText(raw);
  if (!needle && !/\d/.test(raw)) return true;

  const hay = normalizeSearchText([
    fieldText(stop, 'name'),
    fieldText(stop, 'account'),
    fieldText(stop, 'stop'),
    fieldText(stop, 'address'),
    fieldText(stop, 'notes')
  ].join(' '));
  if (needle && hay.includes(needle)) return true;
  if (accountNumbersMatch(raw, fieldText(stop, 'account'))) return true;
  return false;
}

export function filterStopsByQuery(stops, query) {
  const list = Array.isArray(stops) ? stops : [];
  const raw = String(query == null ? '' : query).trim();
  if (!raw) return list.slice();
  return list.filter((stop) => stopMatchesQuery(stop, raw));
}

export function exactAccountMatchStops(stops, query) {
  const raw = String(query == null ? '' : query).trim();
  if (!raw) return [];
  return (Array.isArray(stops) ? stops : []).filter((stop) => accountsExactMatch(raw, stop && (stop.accountNumber || stop.account)));
}

export function highlightEscaped(text, query, esc) {
  const escape = typeof esc === 'function' ? esc : (v) => String(v == null ? '' : v);
  const raw = String(text == null ? '' : text);
  const q = String(query == null ? '' : query).trim();
  if (!q) return escape(raw);

  const lower = raw.toLowerCase();
  const needle = q.toLowerCase();
  let idx = needle ? lower.indexOf(needle) : -1;
  let len = needle.length;

  if (idx < 0 && isAccountDigitQuery(q)) {
    const strippedQuery = stripLeadingZeros(q);
    const rawDigits = raw.replace(/\D/g, '');
    if (strippedQuery && rawDigits.includes(strippedQuery)) {
      const digitIdx = rawDigits.indexOf(strippedQuery);
      let seen = 0;
      for (let i = 0; i < raw.length; i++) {
        if (/\d/.test(raw[i])) {
          if (seen === digitIdx) {
            idx = i;
            break;
          }
          seen += 1;
        }
      }
      if (idx >= 0) {
        let end = idx;
        let taken = 0;
        while (end < raw.length && taken < strippedQuery.length) {
          if (/\d/.test(raw[end])) taken += 1;
          end += 1;
        }
        len = end - idx;
      }
    }
  }

  if (idx < 0 || len <= 0) return escape(raw);
  return escape(raw.slice(0, idx)) + '<mark>' + escape(raw.slice(idx, idx + len)) + '</mark>' + escape(raw.slice(idx + len));
}

export function historyEntryMatchesQuery(entry, query) {
  const raw = String(query == null ? '' : query).trim();
  if (!raw) return true;
  return stopMatchesQuery({
    customerName: entry && (entry.customerName || entry.name),
    name: entry && (entry.name || entry.customerName),
    accountNumber: entry && (entry.accountNumber || entry.account),
    stopNumber: entry && (entry.stopNumber || entry.code),
    code: entry && (entry.code || entry.stopNumber),
    mergedStopNumbers: entry && entry.mergedStopNumbers,
    address: entry && entry.address,
    notes: entry && entry.notes,
    logNote: entry && entry.logNote,
    phone: entry && entry.phone
  }, raw);
}
