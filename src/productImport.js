// Forgiving product-list parser for CSV / TSV / pasted lines / .xlsx uploads.

const HEADER_CODE = ['code', 'sku', 'product code', 'item code', 'id'];
const HEADER_NAME = ['name', 'product', 'product name', 'item', 'item name', 'description'];
const HEADER_RETURNS = ['returns', 'track returns', 'bottle returns', 'return', 'trackreturns'];

function stripBom(text) {
  return String(text || '').replace(/^\uFEFF/, '');
}

function splitRow(line, delim) {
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
  const sample = lines.slice(0, 8);
  const count = (d) => sample.reduce((a, l) => a + splitRow(l, d).length - 1, 0);
  const opts = [['\t', count('\t')], [',', count(',')], [';', count(';')], ['|', count('|')]];
  opts.sort((a, b) => b[1] - a[1]);
  return opts[0][1] > 0 ? opts[0][0] : null;
}

function truthy(v) {
  return /^(y|yes|true|1|x|returns?)$/i.test(String(v || '').trim());
}

function headerMap(cells) {
  const map = {};
  let hits = 0;
  cells.forEach((c, i) => {
    const k = String(c || '').toLowerCase().replace(/[*:]/g, '').trim();
    if (HEADER_CODE.includes(k) && map.code === undefined) { map.code = i; hits++; }
    else if (HEADER_NAME.includes(k) && map.name === undefined) { map.name = i; hits++; }
    else if (HEADER_RETURNS.includes(k) && map.returns === undefined) { map.returns = i; hits++; }
  });
  return hits ? map : null;
}

function dedupeProducts(rows) {
  const seen = new Set();
  const products = [];
  for (const row of rows) {
    const name = String(row.name || '').trim();
    const code = String(row.code || '').trim();
    if (!name && !code) continue;
    const keys = [name.toLowerCase(), code.toLowerCase()].filter(Boolean);
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    products.push({
      name: name || code,
      code,
      trackReturns: !!row.trackReturns,
      autoReturnBottle: !!row.trackReturns
    });
  }
  return products;
}

export function parseProductList(text) {
  const warnings = [];
  const raw = stripBom(text);
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { products: [], warnings: ['Nothing to import.'] };
  const delim = detectDelim(lines);
  const rows = [];
  if (!delim) {
    for (const line of lines) {
      const cleaned = line.replace(/^[-*\u2022]\s*/, '').trim();
      if (!cleaned) continue;
      const comma = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
      if (comma.length >= 2 && !/\s/.test(comma[0]) && comma[0].length <= 16) {
        rows.push({ code: comma[0], name: comma.slice(1).join(', '), trackReturns: false });
      } else {
        rows.push({ code: '', name: cleaned, trackReturns: false });
      }
    }
    return { products: dedupeProducts(rows), warnings };
  }

  let table = lines.map((l) => splitRow(l, delim));
  const map = headerMap(table[0] || []);
  if (map) table = table.slice(1);
  table.forEach((cells, idx) => {
    if (!cells || cells.every((c) => !c)) return;
    if (map) {
      const name = map.name !== undefined ? cells[map.name] || '' : '';
      const code = map.code !== undefined ? cells[map.code] || '' : '';
      const trackReturns = map.returns !== undefined ? truthy(cells[map.returns]) : false;
      if (!name && !code) {
        warnings.push('Row ' + (idx + 1) + ' skipped (no name or code).');
        return;
      }
      rows.push({ name, code, trackReturns });
      return;
    }
    if (cells.length === 1) {
      rows.push({ name: cells[0], code: '', trackReturns: false });
    } else {
      rows.push({ code: cells[0], name: cells[1] || cells[0], trackReturns: truthy(cells[2]) });
    }
  });
  return { products: dedupeProducts(rows), warnings };
}

function u8(buf) {
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const zlib = await import('node:zlib');
  return new Uint8Array(zlib.inflateRawSync(Buffer.from(bytes)));
}

function readU16(view, offset) { return view.getUint16(offset, true); }
function readU32(view, offset) { return view.getUint32(offset, true); }

async function unzipEntries(buffer) {
  const bytes = u8(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = {};
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (readU32(view, offset) !== 0x04034b50) break;
    const method = readU16(view, offset + 8);
    const compSize = readU32(view, offset + 18);
    const nameLen = readU16(view, offset + 26);
    const extraLen = readU16(view, offset + 28);
    const name = new TextDecoder().decode(bytes.slice(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = bytes.slice(dataStart, dataStart + compSize);
    let raw = data;
    if (method === 8) raw = await inflateRaw(data);
    else if (method !== 0) throw new Error('Unsupported zip compression');
    files[name] = raw;
    offset = dataStart + compSize;
  }
  return files;
}

function xmlText(xml) {
  return String(xml || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseSharedStrings(xml) {
  const out = [];
  const blocks = String(xml || '').match(/<si[\s\S]*?<\/si>/g) || [];
  for (const block of blocks) out.push(xmlText(block));
  return out;
}

function colIndex(ref) {
  const m = String(ref || '').match(/^([A-Z]+)/i);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSheetRows(xml, shared) {
  const rows = [];
  const rowBlocks = String(xml || '').match(/<row[\s\S]*?<\/row>/g) || [];
  for (const rowXml of rowBlocks) {
    const cells = [];
    const cellBlocks = rowXml.match(/<c[\s\S]*?<\/c>/g) || [];
    for (const cellXml of cellBlocks) {
      const ref = (cellXml.match(/\sr="([^"]+)"/) || [])[1] || '';
      const type = (cellXml.match(/\st="([^"]+)"/) || [])[1] || '';
      let value = '';
      if (type === 'inlineStr' || type === 's') {
        const t = (cellXml.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1];
        value = t != null ? xmlText(t) : '';
        if (type === 's') value = shared[Number(value)] || shared[Number((cellXml.match(/<v>([\s\S]*?)<\/v>/) || [])[1])] || '';
      } else {
        const v = (cellXml.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        value = v != null ? xmlText(v) : xmlText(cellXml);
      }
      const idx = colIndex(ref);
      cells[idx] = String(value || '').trim();
    }
    rows.push(cells.map((c) => c || ''));
  }
  return rows;
}

export async function parseProductXlsx(buffer) {
  const files = await unzipEntries(buffer);
  const sheetName = Object.keys(files).find((n) => /xl\/worksheets\/sheet1\.xml$/i.test(n))
    || Object.keys(files).find((n) => /xl\/worksheets\/sheet/i.test(n));
  if (!sheetName) return { products: [], warnings: ['No worksheet found in that spreadsheet.'] };
  const sharedXml = files['xl/sharedStrings.xml'] ? new TextDecoder().decode(files['xl/sharedStrings.xml']) : '';
  const sheetXml = new TextDecoder().decode(files[sheetName]);
  const rows = parseSheetRows(sheetXml, parseSharedStrings(sharedXml));
  const text = rows.map((r) => r.join('\t')).join('\n');
  return parseProductList(text);
}

export async function parseProductFile(file) {
  const name = String(file && file.name || '').toLowerCase();
  if (name.endsWith('.xlsx')) {
    const buf = await file.arrayBuffer();
    return parseProductXlsx(buf);
  }
  const text = await file.text();
  return parseProductList(text);
}
