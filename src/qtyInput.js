// Quantity fields treat 0 as a placeholder, never as a typed prefix.

export function parseQtyInput(raw, { allowNegative = false } = {}) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text || text === '-' || text === '+' || text === '.') return 0;
  const stripped = text.replace(/^(-?)0+(?=\d)/, '$1');
  const n = Math.trunc(Number(stripped));
  if (!Number.isFinite(n)) return 0;
  if (!allowNegative) return Math.max(0, n);
  return n;
}

export function qtyDisplayValue(qty) {
  const n = Math.trunc(Number(qty));
  if (!Number.isFinite(n) || n === 0) return '';
  return String(n);
}

export function normalizeQtyInputString(raw, { allowNegative = false } = {}) {
  const text = String(raw == null ? '' : raw);
  if (text.trim() === '') return '';
  if (allowNegative && (text === '-' || text === '-0')) return text === '-' ? '-' : '';
  const n = parseQtyInput(text, { allowNegative });
  return qtyDisplayValue(n);
}

export function isBlankQtyValue(value) {
  const text = String(value == null ? '' : value).trim();
  return text === '' || text === '0' || text === '-0' || text === '+0' || text === '00';
}
