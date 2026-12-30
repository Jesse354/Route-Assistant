// Zero-dependency offline client-side daily delivery spreadsheet (.xlsx & .csv) builder.
// stopNumber is always written as an explicit text cell so Excel never coerces IDs to dates.

import { STOP_STATUS_LABELS, sumDeliveredPieces, toNumOrNull } from './store.js';
import { productLabel, stopNumberOf, customerNameOf, returnsEnabled } from './profile.js';
import { computeDayDeliverySummary } from './pay.js';
import { parseStopNoteDetails } from './stopNotes.js';
import { isCulliganManifestProfile } from './scanMapping.js';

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

function profileOf(state) {
  return (state && state.profile) || {};
}

function settingsOf(state) {
  return (state && state.settings) || {};
}

function useProducts(state) {
  const flag = profileOf(state).useProductSpecifics;
  if (flag === false) return false;
  if (flag === true) return true;
  return Array.isArray(settingsOf(state).itemTypes) && settingsOf(state).itemTypes.length > 0;
}

function itemTypesOf(state) {
  if (!useProducts(state)) return [];
  return (settingsOf(state).itemTypes) || [];
}

function returnsItems(state) {
  return itemTypesOf(state).filter((t) => t && (t.trackReturns === true || t.autoReturnBottle === true));
}

function clientTitle(state, dateLabel) {
  const name = profileOf(state).clientName || 'Route Assistant';
  return name + ' — Daily Delivery Log (' + dateLabel + ')';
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
    lv.setUint16(8, 0, true);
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

function stylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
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
}

function sheetXml(rowsXml, colWidths) {
  const colsXml = `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml.join('')}</sheetData>
</worksheet>`;
}

function buildLogSheet(day, state) {
  const itemTypes = itemTypesOf(state);
  const retItems = returnsItems(state);
  const productsOn = useProducts(state);
  const mode = profileOf(state).productDisplayMode || 'names';
  const stops = (day && Array.isArray(day.stops)) ? day.stops : [];
  const dateLabel = (day && day.date) || 'Daily Log';

  const headers = [
    'Stop Number',
    'Account #',
    'Customer Name',
    'Address',
    ...(productsOn ? itemTypes.map((t) => productLabel(t, mode)) : []),
    ...(productsOn ? retItems.map((t) => productLabel(t, mode) + ' Returns') : []),
    ...(productsOn && returnsEnabled(itemTypes) ? ['Bottle Returns'] : []),
    ...(productsOn ? ['Total Pieces'] : []),
    'Clock Time',
    'Status',
    'Notes'
  ];

  const colWidths = [
    16, 16, 26, 36,
    ...(productsOn ? itemTypes.map((t) => Math.max(14, Math.min(28, productLabel(t, mode).length + 3))) : []),
    ...(productsOn ? retItems.map(() => 16) : []),
    ...(productsOn && returnsEnabled(itemTypes) ? [15] : []),
    ...(productsOn ? [14] : []),
    13, 28, 34
  ];

  const rowsXml = [];
  rowsXml.push(`<row r="1">${cellStr('A1', clientTitle(state, dateLabel), 3)}</row>`);
  const headerCells = headers.map((h, i) => cellStr(`${colLetter(i)}3`, h, 1)).join('');
  rowsXml.push(`<row r="3">${headerCells}</row>`);

  const firstDataRow = 4;
  const colSums = itemTypes.map(() => 0);
  const retSums = retItems.map(() => 0);
  let totalReturns = 0;
  let totalPiecesAll = 0;
  const productStart = 4;
  const retStart = productStart + itemTypes.length;
  const bottleCol = retStart + retItems.length;
  const piecesCol = bottleCol + (productsOn && returnsEnabled(itemTypes) ? 1 : 0);
  const clockCol = productsOn ? piecesCol + 1 : 4;
  const statusCol = clockCol + 1;
  const notesCol = statusCol + 1;

  stops.forEach((s, idx) => {
    const r = firstDataRow + idx;
    const cells = [];
    cells.push(cellStr(`A${r}`, stopNumberOf(s)));
    cells.push(cellStr(`B${r}`, accountNumberOf(s)));
    cells.push(cellStr(`C${r}`, customerNameOf(s)));
    cells.push(cellStr(`D${r}`, s.address || ''));

    const counts = (s.counts && typeof s.counts === 'object') ? s.counts : {};
    if (productsOn) {
      itemTypes.forEach((t, ti) => {
        const qty = Math.max(0, Math.floor(Number(counts[t.id]) || 0));
        colSums[ti] += qty;
        cells.push(cellNum(`${colLetter(productStart + ti)}${r}`, qty));
      });
      retItems.forEach((t, ti) => {
        const qty = Math.max(0, Math.floor(Number(counts[t.id]) || 0));
        const retVal = (t.trackReturns || t.autoReturnBottle) && s.status === 'done' ? -qty : 0;
        retSums[ti] += retVal;
        cells.push(cellNum(`${colLetter(retStart + ti)}${r}`, retVal));
      });
      if (returnsEnabled(itemTypes)) {
        const returnsNum = toNumOrNull(s.bottleReturns);
        const returnsVal = returnsNum == null ? 0 : Math.trunc(returnsNum);
        totalReturns += returnsVal;
        cells.push(cellNum(`${colLetter(bottleCol)}${r}`, returnsVal));
      }
      const pieces = sumDeliveredPieces(counts, itemTypes);
      totalPiecesAll += pieces;
      cells.push(cellNum(`${colLetter(piecesCol)}${r}`, pieces));
    }
    cells.push(cellStr(`${colLetter(clockCol)}${r}`, fmtClock(s.statusAt)));
    cells.push(cellStr(`${colLetter(statusCol)}${r}`, STOP_STATUS_LABELS[s.status] || s.status || 'Pending'));
    const combinedNote = csvNotesOf(s, state);
    cells.push(cellStr(`${colLetter(notesCol)}${r}`, combinedNote));
    rowsXml.push(`<row r="${r}">${cells.join('')}</row>`);
  });

  const lastDataRow = firstDataRow + stops.length - 1;
  const totalsRow = Math.max(firstDataRow, lastDataRow + 1);
  const totCells = [
    cellStr(`A${totalsRow}`, 'TOTALS', 2),
    cellStr(`B${totalsRow}`, '', 2),
    cellStr(`C${totalsRow}`, `${stops.length} stops`, 2),
    cellStr(`D${totalsRow}`, '', 2)
  ];
  if (productsOn) {
    itemTypes.forEach((_, ti) => {
      const col = colLetter(productStart + ti);
      const ref = `${col}${totalsRow}`;
      if (stops.length > 0) totCells.push(cellFormula(ref, `SUM(${col}${firstDataRow}:${col}${lastDataRow})`, colSums[ti], 2));
      else totCells.push(cellNum(ref, 0, 2));
    });
    retItems.forEach((_, ti) => {
      const col = colLetter(retStart + ti);
      const ref = `${col}${totalsRow}`;
      if (stops.length > 0) totCells.push(cellFormula(ref, `SUM(${col}${firstDataRow}:${col}${lastDataRow})`, retSums[ti], 2));
      else totCells.push(cellNum(ref, 0, 2));
    });
    if (returnsEnabled(itemTypes)) {
      const col = colLetter(bottleCol);
      if (stops.length > 0) totCells.push(cellFormula(`${col}${totalsRow}`, `SUM(${col}${firstDataRow}:${col}${lastDataRow})`, totalReturns, 2));
      else totCells.push(cellNum(`${col}${totalsRow}`, 0, 2));
    }
    const col = colLetter(piecesCol);
    if (stops.length > 0) totCells.push(cellFormula(`${col}${totalsRow}`, `SUM(${col}${firstDataRow}:${col}${lastDataRow})`, totalPiecesAll, 2));
    else totCells.push(cellNum(`${col}${totalsRow}`, 0, 2));
  }
  const doneCount = stops.filter((s) => s.status === 'done').length;
  const attCount = stops.filter((s) => s.status === 'attempted').length;
  const skipCount = stops.filter((s) => s.status === 'skipped').length;
  totCells.push(cellStr(`${colLetter(clockCol)}${totalsRow}`, '', 2));
  totCells.push(cellStr(`${colLetter(statusCol)}${totalsRow}`, `${doneCount} delivered, ${attCount} attempted, ${skipCount} skipped`, 2));
  totCells.push(cellStr(`${colLetter(notesCol)}${totalsRow}`, '', 2));
  rowsXml.push(`<row r="${totalsRow}">${totCells.join('')}</row>`);

  return { xml: sheetXml(rowsXml, colWidths), totalPiecesAll };
}

function buildShiftSheet(day, state) {
  const summary = computeDayDeliverySummary(day, state);
  const rowsXml = [];
  rowsXml.push(`<row r="1">${cellStr('A1', (profileOf(state).clientName || 'Route Assistant') + ' — Shift Summary', 3)}</row>`);
  let sr = 3;
  if (summary.startIso) {
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Clock-In')}${cellStr(`B${sr}`, fmtClock(summary.startIso))}</row>`);
    sr++;
  }
  if (summary.returnIso) {
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Return / Unload')}${cellStr(`B${sr}`, fmtClock(summary.returnIso))}</row>`);
    sr++;
  }
  if (summary.endIso) {
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Clock-Out')}${cellStr(`B${sr}`, fmtClock(summary.endIso))}</row>`);
    sr++;
  }
  if (summary.lunchMin > 0) {
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Lunch (min)')}${cellNum(`B${sr}`, summary.lunchMin)}</row>`);
    sr++;
  }
  if (summary.totalHours != null) {
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Shift duration (hours)')}${cellNum(`B${sr}`, summary.totalHours)}</row>`);
    sr++;
  }
  rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Delivered stops')}${cellNum(`B${sr}`, summary.doneStops)}</row>`);
  sr++;
  rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Attempted stops')}${cellNum(`B${sr}`, summary.attemptedStops)}</row>`);
  sr++;
  rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Skipped stops')}${cellNum(`B${sr}`, summary.skippedStops)}</row>`);
  sr++;
  if (useProducts(state)) {
    rowsXml.push(`<row r="${sr}">${cellStr(`A${sr}`, 'Total pieces')}${cellNum(`B${sr}`, summary.pieces)}</row>`);
  }
  return sheetXml(rowsXml, [36, 22]);
}

export function buildDailyXlsxBytes(day, state) {
  const log = buildLogSheet(day, state);
  const shiftXml = buildShiftSheet(day, state);

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Daily Delivery Log" sheetId="1" r:id="rId1"/>
    <sheet name="Shift Summary" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    { name: 'xl/styles.xml', data: stylesXml() },
    { name: 'xl/worksheets/sheet1.xml', data: log.xml },
    { name: 'xl/worksheets/sheet2.xml', data: shiftXml }
  ]);
}

const PLAIN_NEGATIVE_NUMBER = /^-\d+(?:\.\d+)?$/;

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function accountNumberOf(stop) {
  if (!stop || typeof stop !== 'object') return '';
  const dedicated = String(stop.accountNumber || stop.account || '').trim();
  // Keep the value as text. Never coerce through Number(), which drops leading zeros.
  if (dedicated) return dedicated;
  const fromNotes = parseStopNoteDetails(stop).accountNumber;
  if (fromNotes) return fromNotes;
  return parseStopNoteDetails({ notes: stop.logNote || '' }).accountNumber || '';
}

function stripParsedAccount(text, account) {
  let s = String(text || '');
  if (!account) return s.trim();
  const labeled = new RegExp('\\b(?:acct|account)\\s*(?:#|no\\.?|number)?\\s*[:#]?\\s*' + escapeRegExp(account) + '\\b', 'i');
  s = s.replace(labeled, ' ');
  return s
    .replace(/\s*\|\s*\|\s*/g, ' | ')
    .replace(/^\s*[|,;:\-]+\s*|\s*[|,;:\-]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripPeriodLabels(text) {
  return String(text || '')
    .replace(/\b(?:per(?:iod)?)\s*[:.#]?\s*\d{1,2}\b/ig, ' ')
    .replace(/\s*\|\s*\|\s*/g, ' | ')
    .replace(/^\s*[|,;:\-]+\s*|\s*[|,;:\-]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function csvNotesOf(stop, state) {
  const account = accountNumberOf(stop);
  let logNote = stripParsedAccount(stop && stop.logNote, account);
  let notes = stripParsedAccount(stop && stop.notes, account);
  if (!isCulliganManifestProfile(profileOf(state))) {
    logNote = stripPeriodLabels(logNote);
    notes = stripPeriodLabels(notes);
  }
  return [logNote, notes].filter(Boolean).join(' | ');
}

function qtyOf(counts, id) {
  return Math.max(0, Math.floor(Number(counts && counts[id]) || 0));
}

function bottleReturnsOf(stop) {
  const n = toNumOrNull(stop && stop.bottleReturns);
  return n == null ? 0 : Math.trunc(n);
}

export function csvCell(v) {
  let s = String(v == null ? '' : v);
  // Plain signed decimals stay numeric so spreadsheet SUM() formulas keep working.
  if (!PLAIN_NEGATIVE_NUMBER.test(s) && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function csvStopNumber(v) {
  return csvCell(v);
}

export function buildDailyCsv(day, state) {
  const itemTypes = itemTypesOf(state);
  const retItems = returnsItems(state);
  const productsOn = useProducts(state);
  const mode = profileOf(state).productDisplayMode || 'names';
  const stops = (day && Array.isArray(day.stops)) ? day.stops : [];
  const header = [
    'Date', 'Stop Number', 'Account #', 'Customer Name', 'Address',
    ...(productsOn ? itemTypes.map((t) => productLabel(t, mode)) : []),
    ...(productsOn ? retItems.map((t) => productLabel(t, mode) + ' Returns') : []),
    ...(productsOn && returnsEnabled(itemTypes) ? ['Bottle Returns'] : []),
    ...(productsOn ? ['Total Pieces'] : []),
    'Clock Time', 'Status', 'Notes'
  ];
  const rows = [header.map(csvCell).join(',')];
  const productTotals = itemTypes.map(() => 0);
  const returnTotals = retItems.map(() => 0);
  let bottleReturnTotal = 0;
  for (const s of stops) {
    const counts = s.counts || {};
    const pieces = sumDeliveredPieces(counts, itemTypes);
    if (productsOn) {
      // Match computeDayDeliverySummary(): only delivered stops contribute to piece totals.
      if (s.status === 'done') {
        itemTypes.forEach((t, ti) => { productTotals[ti] += qtyOf(counts, t.id); });
      }
      retItems.forEach((t, ti) => { returnTotals[ti] += s.status === 'done' ? -qtyOf(counts, t.id) : 0; });
      if (returnsEnabled(itemTypes)) bottleReturnTotal += bottleReturnsOf(s);
    }
    const line = [
      csvCell((day && day.date) || ''),
      csvStopNumber(stopNumberOf(s)),
      csvCell(accountNumberOf(s)),
      csvCell(customerNameOf(s)),
      csvCell(s.address || ''),
      ...(productsOn ? itemTypes.map((t) => csvCell(qtyOf(counts, t.id))) : []),
      ...(productsOn ? retItems.map((t) => csvCell(s.status === 'done' ? -qtyOf(counts, t.id) : 0)) : []),
      ...(productsOn && returnsEnabled(itemTypes) ? [csvCell(bottleReturnsOf(s))] : []),
      ...(productsOn ? [csvCell(pieces)] : []),
      csvCell(fmtClock(s.statusAt)),
      csvCell(STOP_STATUS_LABELS[s.status] || s.status || 'Pending'),
      csvCell(csvNotesOf(s, state))
    ];
    rows.push(line.join(','));
  }
  const summary = computeDayDeliverySummary(day, state);
  rows.push('');
  rows.push([csvCell('Shift Summary'), csvCell(profileOf(state).clientName || '')].join(','));
  if (summary.startIso) rows.push([csvCell('Clock-In'), csvCell(fmtClock(summary.startIso))].join(','));
  if (summary.returnIso) rows.push([csvCell('Return / Unload'), csvCell(fmtClock(summary.returnIso))].join(','));
  if (summary.endIso) rows.push([csvCell('Clock-Out'), csvCell(fmtClock(summary.endIso))].join(','));
  if (summary.lunchMin > 0) rows.push([csvCell('Lunch (min)'), csvCell(summary.lunchMin)].join(','));
  if (summary.totalHours != null) rows.push([csvCell('Shift duration (hours)'), csvCell(summary.totalHours)].join(','));
  rows.push([csvCell('Delivered stops'), csvCell(summary.doneStops)].join(','));
  rows.push([csvCell('Attempted stops'), csvCell(summary.attemptedStops)].join(','));
  rows.push([csvCell('Skipped stops'), csvCell(summary.skippedStops)].join(','));
  if (productsOn) {
    rows.push([csvCell('Total pieces'), csvCell(summary.pieces)].join(','));
    itemTypes.forEach((t, ti) => {
      rows.push([csvCell(productLabel(t, mode)), csvCell(productTotals[ti])].join(','));
    });
    retItems.forEach((t, ti) => {
      rows.push([csvCell(productLabel(t, mode) + ' Returns'), csvCell(returnTotals[ti])].join(','));
    });
    if (returnsEnabled(itemTypes)) {
      rows.push([csvCell('Bottle Returns'), csvCell(bottleReturnTotal)].join(','));
    }
  }
  return rows.join('\r\n') + '\r\n';
}

export function buildDailyXlsxBlob(day, state) {
  const bytes = buildDailyXlsxBytes(day, state);
  return new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
}
