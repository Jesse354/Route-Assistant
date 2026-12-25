// Zero-dependency offline client-side daily delivery spreadsheet (.xlsx & .csv) builder.
// Generates a valid OOXML workbook with styled headers, SUM formulas, bottle returns,
// and an optional generic shift & pay summary.

import { STOP_STATUS_LABELS, sumDeliveredPieces } from './store.js';

function xmlEsc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(idx0) {
  let n = idx0 + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function fmtClock(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function computeShiftSummary(day, settings) {
  const pt = (day && day.phaseTimes) || {};
  const startIso = pt.started || null;
  const returnIso = pt.returned || null;
  const endIso = pt.clockedout || null;
  const pay = (settings && settings.pay) || {};
  const hasDayLunch = day && day.lunchMinutes !== null && day.lunchMinutes !== undefined && day.lunchMinutes !== '' && Number.isFinite(Number(day.lunchMinutes));
  const lunchMin = hasDayLunch
    ? Math.max(0, Math.floor(Number(day.lunchMinutes)))
    : Math.max(0, Math.floor(Number(pay.defaultLunchMinutes) || 0));

  let totalHours = null;
  if (startIso && endIso) {
    const ms = new Date(endIso).getTime() - new Date(startIso).getTime() - lunchMin * 60000;
    if (Number.isFinite(ms) && ms > 0) totalHours = Math.round((ms / 3600000) * 100) / 100;
  }
  return {
    startIso,
    returnIso,
    endIso,
    lunchMin,
    totalHours,
    hourlyRate: pay.hourlyRate !== null && pay.hourlyRate !== undefined && pay.hourlyRate !== '' && Number.isFinite(Number(pay.hourlyRate)) ? Number(pay.hourlyRate) : null,
    pieceRate: pay.pieceRate !== null && pay.pieceRate !== undefined && pay.pieceRate !== '' && Number.isFinite(Number(pay.pieceRate)) ? Number(pay.pieceRate) : null
  };
}

// ---------------- Minimal STORE ZIP Builder (CRC-32) ----------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildZip(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5921, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5921, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localParts.push(local, dataBytes);
    centralParts.push(central);
    offset += local.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.length; }
  for (const p of centralParts) { out.set(p, pos); pos += p.length; }
  out.set(eocd, pos);
  return out;
}

function cellStr(ref, val, style = 0) {
  const sAttr = style ? ` s="${style}"` : '';
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${xmlEsc(val)}</t></is></c>`;
}

function cellNum(ref, val, style = 0) {
  const sAttr = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${sAttr}><v>${Number(val) || 0}</v></c>`;
}

function cellFormula(ref, formula, cachedVal, style = 0) {
  const sAttr = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${sAttr}><f>${xmlEsc(formula)}</f><v>${Number(cachedVal) || 0}</v></c>`;
}

/**
 * Build a formatted daily delivery `.xlsx` workbook as a Uint8Array.
 * @param {object} day - Day object from Store.getDay(date)
 * @param {object} state - Full Store.get() state
 * @returns {Uint8Array}
 */
export function buildDailyXlsxBytes(day, state) {
  const itemTypes = (state && state.settings && state.settings.itemTypes) || [];
  const stops = (day && Array.isArray(day.stops)) ? day.stops : [];
  const dateLabel = (day && day.date) || 'Daily Log';

  const headers = [
    'Stop Code',
    'Customer / Location',
    'Address',
    ...itemTypes.map((t) => t.name),
    'Bottle Returns',
    'Total Pieces',
    'Clock Time',
    'Status',
    'Notes'
  ];

  const colWidths = [
    12, 26, 32,
    ...itemTypes.map((t) => Math.max(14, Math.min(24, t.name.length + 3))),
    15, 14, 13, 28, 34
  ];

  const rowsXml = [];
  // Row 1: Title
  rowsXml.push(`<row r="1">${cellStr('A1', `Route Assistant — Daily Delivery Log (${dateLabel})`, 3)}</row>`);

  // Row 3: Header
  const headerCells = headers.map((h, i) => cellStr(`${colLetter(i)}3`, h, 1)).join('');
  rowsXml.push(`<row r="3">${headerCells}</row>`);

  const firstDataRow = 4;
  const colSums = itemTypes.map(() => 0);
  let totalReturns = 0;
  let totalPiecesAll = 0;

  stops.forEach((s, idx) => {
    const r = firstDataRow + idx;
    const cells = [];
    cells.push(cellStr(`A${r}`, s.code || ''));
    cells.push(cellStr(`B${r}`, s.name || ''));
    cells.push(cellStr(`C${r}`, s.address || ''));

    const counts = (s.counts && typeof s.counts === 'object') ? s.counts : {};
    itemTypes.forEach((t, ti) => {
      const qty = Math.max(0, Math.floor(Number(counts[t.id]) || 0));
      colSums[ti] += qty;
      cells.push(cellNum(`${colLetter(3 + ti)}${r}`, qty));
    });

    const retColIdx = 3 + itemTypes.length;
    const pcsColIdx = retColIdx + 1;
    const returnsVal = Number.isFinite(Number(s.bottleReturns)) ? Math.trunc(Number(s.bottleReturns)) : 0;
    const pieces = sumDeliveredPieces(counts, itemTypes);
    totalReturns += returnsVal;
    totalPiecesAll += pieces;

    cells.push(cellNum(`${colLetter(retColIdx)}${r}`, returnsVal));
    cells.push(cellNum(`${colLetter(pcsColIdx)}${r}`, pieces));
    cells.push(cellStr(`${colLetter(pcsColIdx + 1)}${r}`, fmtClock(s.statusAt)));
    cells.push(cellStr(`${colLetter(pcsColIdx + 2)}${r}`, STOP_STATUS_LABELS[s.status] || s.status || 'Pending'));
    const combinedNote = [s.logNote, s.notes].filter(Boolean).join(' | ');
    cells.push(cellStr(`${colLetter(pcsColIdx + 3)}${r}`, combinedNote));

    rowsXml.push(`<row r="${r}">${cells.join('')}</row>`);
  });

  // Totals row
  const lastDataRow = firstDataRow + stops.length - 1;
  const totalsRow = Math.max(firstDataRow, lastDataRow + 1);
  const totCells = [
    cellStr(`A${totalsRow}`, 'TOTALS', 2),
    cellStr(`B${totalsRow}`, `${stops.length} stops`, 2),
    cellStr(`C${totalsRow}`, '', 2)
  ];
  itemTypes.forEach((_, ti) => {
    const col = colLetter(3 + ti);
    const ref = `${col}${totalsRow}`;
    if (stops.length > 0) {
      totCells.push(cellFormula(ref, `SUM(${col}${firstDataRow}:${col}${lastDataRow})`, colSums[ti], 2));
    } else {
      totCells.push(cellNum(ref, 0, 2));
    }
  });
  const retCol = colLetter(3 + itemTypes.length);
  const pcsCol = colLetter(4 + itemTypes.length);
  if (stops.length > 0) {
    totCells.push(cellFormula(`${retCol}${totalsRow}`, `SUM(${retCol}${firstDataRow}:${retCol}${lastDataRow})`, totalReturns, 2));
    totCells.push(cellFormula(`${pcsCol}${totalsRow}`, `SUM(${pcsCol}${firstDataRow}:${pcsCol}${lastDataRow})`, totalPiecesAll, 2));
  } else {
    totCells.push(cellNum(`${retCol}${totalsRow}`, 0, 2));
    totCells.push(cellNum(`${pcsCol}${totalsRow}`, 0, 2));
  }
  const doneCount = stops.filter((s) => s.status === 'done').length;
  const attCount = stops.filter((s) => s.status === 'attempted').length;
  const skipCount = stops.filter((s) => s.status === 'skipped').length;
  totCells.push(cellStr(`${colLetter(5 + itemTypes.length)}${totalsRow}`, '', 2));
  totCells.push(cellStr(`${colLetter(6 + itemTypes.length)}${totalsRow}`, `${doneCount} delivered, ${attCount} attempted, ${skipCount} skipped`, 2));
  totCells.push(cellStr(`${colLetter(7 + itemTypes.length)}${totalsRow}`, '', 2));
  rowsXml.push(`<row r="${totalsRow}">${totCells.join('')}</row>`);

  // Optional Shift & Pay Summary section
  const shift = computeShiftSummary(day, state && state.settings);
  const hasShift = !!(shift.startIso || shift.returnIso || shift.endIso || shift.hourlyRate != null || shift.pieceRate != null);
  if (hasShift) {
    let sr = totalsRow + 2;
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Shift & Pay Summary', 3)}</row>`);
    sr++;
    if (shift.startIso) {
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Clock-In')}${cellStr(`B${sr}`, fmtClock(shift.startIso))}</row>`);
      sr++;
    }
    if (shift.returnIso) {
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Return / Unload')}${cellStr(`B${sr}`, fmtClock(shift.returnIso))}</row>`);
      sr++;
    }
    if (shift.endIso) {
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Clock-Out')}${cellStr(`B${sr}`, fmtClock(shift.endIso))}</row>`);
      sr++;
    }
    if (shift.lunchMin > 0) {
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Lunch (min)')}${cellNum(`B${sr}`, shift.lunchMin)}</row>`);
      sr++;
    }
    if (shift.totalHours != null) {
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Total Hours')}${cellNum(`B${sr}`, shift.totalHours)}</row>`);
      sr++;
    }
    let estTotal = 0;
    if (shift.hourlyRate != null && shift.totalHours != null) {
      const hourlyPay = Math.round(shift.hourlyRate * shift.totalHours * 100) / 100;
      estTotal += hourlyPay;
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, `Hourly Pay ($${shift.hourlyRate.toFixed(2)}/hr)`)}${cellNum(`B${sr}`, hourlyPay, 4)}</row>`);
      sr++;
    }
    if (shift.pieceRate != null) {
      const piecePay = Math.round(shift.pieceRate * totalPiecesAll * 100) / 100;
      estTotal += piecePay;
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, `Piece Pay ($${shift.pieceRate.toFixed(2)}/pc)`)}${cellNum(`B${sr}`, piecePay, 4)}</row>`);
      sr++;
    }
    if ((shift.hourlyRate != null && shift.totalHours != null) || shift.pieceRate != null) {
      rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Estimated Total Pay', 2)}${cellNum(`B${sr}`, Math.round(estTotal * 100) / 100, 4)}</row>`);
    }
  }

  const colsXml = `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml.join('')}</sheetData>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top/><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>
    <border><left/><right/><top style="thin"><color rgb="FF475569"/></top><bottom style="double"><color rgb="FF475569"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <numFmts count="1"><numFmt numFmtId="164" formatCode="$#,##0.00"/></numFmts>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Daily Delivery Log" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
  ]);
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Build a matching CSV export with all item types, bottle returns, and Attempted status. */
export function buildDailyCsv(day, state) {
  const itemTypes = (state && state.settings && state.settings.itemTypes) || [];
  const stops = (day && Array.isArray(day.stops)) ? day.stops : [];
  const header = [
    'Date', 'Stop Code', 'Customer', 'Address',
    ...itemTypes.map((t) => t.name),
    'Bottle Returns', 'Total Pieces', 'Clock Time', 'Status', 'Notes'
  ];
  const rows = [header.map(csvCell).join(',')];
  for (const s of stops) {
    const counts = s.counts || {};
    const pieces = sumDeliveredPieces(counts, itemTypes);
    const line = [
      (day && day.date) || '',
      s.code || '',
      s.name || '',
      s.address || '',
      ...itemTypes.map((t) => Math.max(0, Math.floor(Number(counts[t.id]) || 0))),
      Number.isFinite(Number(s.bottleReturns)) ? Math.trunc(Number(s.bottleReturns)) : 0,
      pieces,
      fmtClock(s.statusAt),
      STOP_STATUS_LABELS[s.status] || s.status || 'Pending',
      [s.logNote, s.notes].filter(Boolean).join(' | ')
    ];
    rows.push(line.map(csvCell).join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

/** Trigger browser download (or Web Share on mobile if supported) for the daily `.xlsx` file. */
export function buildDailyXlsxBlob(day, state) {
  const bytes = buildDailyXlsxBytes(day, state);
  return new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
}
