/* Sahara Bakers — Menu Export/Import + CSV bulk import (v2.2.0,
 * Worker C — M1, M2; v2.3.0 Worker D — X1 Excel import + CSV
 * Food Cost column).
 * M1: menu (sirf finished items — naam, category, price, unit, SKU)
 * JSON file mein export (DB.exportMenu) aur file se import
 * (DB.importMenu — sirf naye items add hote hain, maujooda kabhi
 * overwrite nahi hota; stock/cost/raw/photo transfer nahi hote).
 * M2: CSV file se bulk product import (DB.importProductsCSV — text
 * bhejta hai, DB header/positional columns pehchanta hai; add/update;
 * khaali price maujooda price ko nahi badalti — price kabhi invent
 * nahi hoti, null null rehta hai). CSV mein "Food Cost" column bhi
 * pehchana jata hai (v2.3.0, DB ki taraf se).
 * X1: Excel (.xlsx) file se bulk product import — .xlsx ko Node
 * built-ins se parhte hain (ZIP + zlib, koi xlsx library nahi):
 * pehli sheet, header ya positional columns, rows DB ke
 * importProductsXLSX ko jati hain (CSV wali validation/dedupe).
 * Wrapped in an IIFE.
 */
(function () {
'use strict';
const DB = (function () { try { return require('./db.js'); } catch (e) { return require('./src/db.js'); } })();
DB.load();
const state = DB.state;
if (window.App) window.App.state = DB.state;

function S() { return (window.App && window.App.state) || state; }
function notify(m, t) { window.App.notify(m, t); }
function esc(s) { return window.esc(s); }
function el(html) { return window.el(html); }

function stamp() { return new Date().toISOString().slice(0, 10); }
function downloadFile(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function readFileAsText(file, onOk, onErr) {
  const reader = new FileReader();
  reader.onload = () => onOk(String(reader.result || ''));
  reader.onerror = () => onErr('File parhi nahi gayi — dobara koshish karein.');
  reader.readAsText(file);
}

// ---- v2.3.0 (X1) — .xlsx reader, Node built-ins only ----
// .xlsx ek ZIP hai: central directory se entries dhoondh kar
// xl/sharedStrings.xml aur pehli worksheet ko zlib.inflateRawSync
// se kholte hain. Styles ignore hote hain; sirf pehli sheet parhi
// jati hai. Koi price/cost invent nahi hoti — khaali cell null
// rehta hai (DB khaali price/purchasePrice/foodCost ko kabhi
// overwrite nahi karta). 1000 se zyada data rows reject hoti hain.
const XLSX_MAX_ROWS = 1000;
function xlsxDecodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    if (e.charAt(0) === '#') {
      const code = (e.charAt(1) === 'x' || e.charAt(1) === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return isNaN(code) ? m : String.fromCodePoint(code);
    }
    return m;
  });
}
function xlsxOpenZip(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('Ye .xlsx file nahi lagti — file ZIP format mein nahi hai.');
  let eocd = -1;
  const start = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Ye .xlsx file nahi lagti — ZIP directory nahi mili.');
  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const fnLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + fnLen);
    entries.set(name, { method: method, compSize: compSize, localOff: localOff });
    p += 46 + fnLen + extraLen + commentLen;
  }
  return {
    has: (name) => entries.has(name),
    read: (name) => {
      const e = entries.get(name);
      if (!e) throw new Error('Excel file mein ' + name + ' nahi mili.');
      const lh = e.localOff;
      if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) throw new Error('Excel file kharab hai — entry parhi nahi gayi (' + name + ').');
      const fnLen = buf.readUInt16LE(lh + 26);
      const extraLen = buf.readUInt16LE(lh + 28);
      const dataStart = lh + 30 + fnLen + extraLen;
      const dataEnd = dataStart + e.compSize;
      if (dataEnd > buf.length) throw new Error('Excel file kharab hai — entry adhoori hai (' + name + ').');
      const raw = buf.slice(dataStart, dataEnd);
      if (e.method === 0) return Buffer.from(raw);
      if (e.method === 8) return require('zlib').inflateRawSync(raw);
      throw new Error('Excel file ka compression support nahi hai (method ' + e.method + ').');
    }
  };
}
function xlsxParseSharedStrings(xml) {
  const out = [];
  const siRe = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    let text = '';
    const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(m[1])) !== null) text += xlsxDecodeEntities(t[1]);
    out.push(text);
  }
  return out;
}
function xlsxColToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
  return idx - 1;
}
function xlsxParseSheet(xml, shared) {
  const grid = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const cells = [];
    const cellRe = /<c\b([^>]*?)>([\s\S]*?)<\/c>|<c\b([^>]*?)\/>/g;
    let cm;
    let nextCol = 0;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = cm[1] !== undefined ? cm[1] : cm[3];
      const inner = cm[2] || '';
      const refM = /r="([A-Z]+)(\d+)"/.exec(attrs || '');
      const col = refM ? xlsxColToIndex(refM[1]) : nextCol;
      nextCol = col + 1;
      const typeM = /t="([^"]+)"/.exec(attrs || '');
      const t = typeM ? typeM[1] : '';
      let val = '';
      if (t === 's') {
        const vM = /<v>([\s\S]*?)<\/v>/.exec(inner);
        const idx = vM ? parseInt(vM[1], 10) : NaN;
        val = isNaN(idx) ? '' : (shared[idx] != null ? shared[idx] : '');
      } else if (t === 'inlineStr') {
        const tM = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner);
        val = tM ? xlsxDecodeEntities(tM[1]) : '';
      } else if (t === 'e') {
        val = '';
      } else {
        const vM = /<v>([\s\S]*?)<\/v>/.exec(inner);
        val = vM ? xlsxDecodeEntities(vM[1]) : '';
      }
      while (cells.length < col) cells.push('');
      cells[col] = val;
    }
    grid.push(cells);
  }
  return grid;
}
// .xlsx bytes (Buffer/Uint8Array) -> {ok:true, rows:[DB row shape]}
// ya {ok:false, message} (Roman Urdu). Header pehchan CSV jaisi
// hai (case-insensitive); header na mile to positional order:
// name, category, type, unit, price, purchase price, food cost, sku.
function parseXlsxBuffer(input) {
  try {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
    const zip = xlsxOpenZip(buf);
    // Pehli sheet: workbook.xml + rels se dhoondhein, warna sheet1.xml.
    let sheetPath = 'xl/worksheets/sheet1.xml';
    try {
      if (zip.has('xl/workbook.xml') && zip.has('xl/_rels/workbook.xml.rels')) {
        const wb = zip.read('xl/workbook.xml').toString('utf8');
        const rels = zip.read('xl/_rels/workbook.xml.rels').toString('utf8');
        const sheetM = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb);
        if (sheetM) {
          const relRe = new RegExp('<Relationship[^>]*Id="' + sheetM[1].replace(/"/g, '') + '"[^>]*Target="([^"]+)"');
          const relM = relRe.exec(rels);
          if (relM) {
            const target = relM[1].replace(/^\//, '');
            sheetPath = target.indexOf('xl/') === 0 ? target : 'xl/' + target;
          }
        }
      }
    } catch (e) { sheetPath = 'xl/worksheets/sheet1.xml'; }
    if (!zip.has(sheetPath)) return { ok: false, message: 'Excel file mein pehli sheet nahi mili — file ko Excel mein dobara save kar ke koshish karein.' };
    const shared = zip.has('xl/sharedStrings.xml') ? xlsxParseSharedStrings(zip.read('xl/sharedStrings.xml').toString('utf8')) : [];
    const grid = xlsxParseSheet(zip.read(sheetPath).toString('utf8'), shared);
    if (!grid.length) return { ok: false, message: 'Excel file mein koi row nahi mili — file khaali hai.' };
    const norm = (s) => String(s || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    const headerIdx = new Map();
    grid[0].forEach((cell, i) => {
      const n = norm(cell);
      if (n === 'id') headerIdx.set('id', i);
      else if (n === 'name' || n === 'productname' || n === 'itemname') headerIdx.set('name', i);
      else if (n === 'category') headerIdx.set('category', i);
      else if (n === 'type') headerIdx.set('type', i);
      else if (n === 'unit') headerIdx.set('unit', i);
      else if (n === 'price' || n === 'saleprice') headerIdx.set('price', i);
      else if (n === 'purchaseprice' || n === 'cost' || n === 'costprice' || n === 'purchase') headerIdx.set('purchasePrice', i);
      else if (n === 'foodcost' || n === 'food') headerIdx.set('foodCost', i);
      else if (n === 'sku') headerIdx.set('sku', i);
    });
    const hasHeader = headerIdx.has('name');
    const col = (key, fallback) => hasHeader ? (headerIdx.has(key) ? headerIdx.get(key) : -1) : fallback;
    const cols = { id: col('id', -1), name: col('name', 0), category: col('category', 1), type: col('type', 2),
      unit: col('unit', 3), price: col('price', 4), purchasePrice: col('purchasePrice', 5),
      foodCost: col('foodCost', 6), sku: col('sku', 7) };
    const dataRows = hasHeader ? grid.slice(1) : grid;
    const pick = (r, idx) => (idx >= 0 && idx < r.length) ? String(r[idx] == null ? '' : r[idx]).trim() : '';
    const rows = [];
    dataRows.forEach((r) => {
      const row = {
        name: pick(r, cols.name), category: pick(r, cols.category),
        type: pick(r, cols.type).toLowerCase(), unit: pick(r, cols.unit),
        price: pick(r, cols.price), purchasePrice: pick(r, cols.purchasePrice),
        foodCost: pick(r, cols.foodCost), sku: pick(r, cols.sku)
      };
      if (cols.id >= 0) {
        const idNum = Number(pick(r, cols.id));
        if (!isNaN(idNum) && pick(r, cols.id) !== '') row.id = idNum;
      }
      // Bilkul khaali row skip (usable row nahi).
      if (!row.name && !row.category && !row.type && !row.unit && !row.price && !row.purchasePrice && !row.foodCost && !row.sku && row.id == null) return;
      rows.push(row);
    });
    if (!rows.length) return { ok: false, message: 'Excel file mein koi usable row nahi mili — naam wali kam az kam aik row chahiye.' };
    if (rows.length > XLSX_MAX_ROWS) return { ok: false, message: 'Excel file bohat bari hai (' + rows.length + ' rows — 1000 se zyada nahi). File ko chhota kar ke dobara koshish karein.' };
    return { ok: true, rows: rows };
  } catch (e) {
    return { ok: false, message: (e && e.message) ? e.message : 'Excel file parhi nahi gayi — file dobara check karein.' };
  }
}

// CSV aur Excel import ka aik jaisa result summary (added / updated /
// skipped + per-row wajah). kind = 'CSV' ya 'Excel'.
function showImportResult(box, kind, res) {
  const skipped = res.skipped || [];
  box.innerHTML = '<p><b>' + esc(kind) + ' import mukammal:</b> ' + res.added + ' add hue, ' + res.updated + ' update hue, ' + skipped.length + ' skip hue.</p>' +
    (skipped.length ? '<div class="table-wrap"><table><thead><tr><th>Row</th><th>Naam</th><th>Wajah</th></tr></thead><tbody>' +
      skipped.map((s) => '<tr><td>' + esc(s.row) + '</td><td>' + esc(s.name || '') + '</td><td>' + esc(s.reason || '') + '</td></tr>').join('') +
      '</tbody></table></div>' : '');
}

// Products screen mein lagne wala section. canEdit false ho to sirf
// Export dikhta hai (import ke liye edit ijazat chahiye).
function renderMenuIO(container, opts) {
  const canEdit = !opts || opts.canEdit !== false;
  container.innerHTML = '';
  const card = el('<div class="card"><h2>Menu Export / Import + CSV Import</h2>' +
    '<p class="muted">Menu export: sirf finished items (naam, category, price, unit, SKU) JSON file mein — doosre laptop par import ho jata hai. Stock, cost, raw material aur photos transfer nahi hote. CSV import: columns — name, category, type (raw/finished), unit, price, purchase price (optional), food cost (optional), sku (optional). Excel import: .xlsx file ki pehli sheet — wohi columns (header ya isi order mein).</p>' +
    '<p class="muted menu-io-xlsx-hint">Excel: pehli sheet parhi jati hai; 1000 rows se zyada wali file reject ho jati hai. Khaali price/purchase price/food cost purani value ko nahi badalti.</p></div>');
  const row = el('<div class="btn-row"></div>');
  const exportBtn = el('<button type="button" class="btn btn-primary">Menu Export (JSON)</button>');
  exportBtn.addEventListener('click', () => {
    const menu = DB.exportMenu();
    downloadFile('sahara-menu-' + stamp() + '.json', JSON.stringify(menu, null, 2));
    notify('Ho Gaya ✓ — Menu export ho gaya (' + (menu.items || []).length + ' items ki file download ho gayi)', 'success');
  });
  row.appendChild(exportBtn);
  const resultBox = el('<div id="menu-io-result" style="margin-top:10px"></div>');
  if (canEdit) {
    const menuFileIn = el('<input type="file" accept=".json,application/json" style="display:none">');
    const importMenuBtn = el('<button type="button" class="btn">Menu Import (JSON)</button>');
    importMenuBtn.addEventListener('click', () => menuFileIn.click());
    menuFileIn.addEventListener('change', () => {
      const f = menuFileIn.files && menuFileIn.files[0];
      if (!f) return;
      readFileAsText(f, (text) => {
        const res = DB.importMenu(text);
        if (!res.ok) {
          resultBox.innerHTML = '<p class="error-text">Issue — ' + esc(res.message || 'Menu import nahi ho saka') + '</p>';
          notify('Issue — ' + (res.message || 'Menu import nahi ho saka'), 'error');
          return;
        }
        window.App.save();
        resultBox.innerHTML = '<p><b>Menu import mukammal:</b> ' + res.added + ' naye items add hue, ' + res.skipped + ' skip hue (pehle se maujood).' +
          ((res.errors || []).length ? '<br><span class="muted">' + esc(res.errors.join(' ')) + '</span>' : '') + '</p>';
        notify('Ho Gaya ✓ — Menu import: ' + res.added + ' add, ' + res.skipped + ' skip', 'success');
        if (opts && typeof opts.onChanged === 'function') opts.onChanged();
      }, (msg) => notify('Issue — ' + msg, 'error'));
      menuFileIn.value = '';
    });
    const csvFileIn = el('<input type="file" accept=".csv,text/csv" style="display:none">');
    const importCsvBtn = el('<button type="button" class="btn">Products Import — CSV File Se</button>');
    importCsvBtn.addEventListener('click', () => csvFileIn.click());
    csvFileIn.addEventListener('change', () => {
      const f = csvFileIn.files && csvFileIn.files[0];
      if (!f) return;
      readFileAsText(f, (text) => {
        if (!text.trim()) { notify('Issue — CSV file khaali hai', 'error'); return; }
        const res = DB.importProductsCSV(text);
        if (!res.ok) {
          resultBox.innerHTML = '<p class="error-text">Issue — ' + esc(res.message || 'CSV import nahi ho saka') + '</p>';
          notify('Issue — ' + (res.message || 'CSV import nahi ho saka'), 'error');
          return;
        }
        window.App.save();
        showImportResult(resultBox, 'CSV', res);
        notify('Ho Gaya ✓ — CSV import: ' + res.added + ' add, ' + res.updated + ' update, ' + (res.skipped || []).length + ' skip', 'success');
        if (opts && typeof opts.onChanged === 'function') opts.onChanged();
      }, (msg) => notify('Issue — ' + msg, 'error'));
      csvFileIn.value = '';
    });
    // v2.3.0 (X1): Excel (.xlsx) import — file ko Node built-ins
    // se parh kar rows DB.importProductsXLSX ko dete hain.
    const xlsxFileIn = el('<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none">');
    const importXlsxBtn = el('<button type="button" class="btn">Products Import — Excel (.xlsx) Se</button>');
    importXlsxBtn.addEventListener('click', () => xlsxFileIn.click());
    xlsxFileIn.addEventListener('change', () => {
      const f = xlsxFileIn.files && xlsxFileIn.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const parsed = parseXlsxBuffer(reader.result);
        if (!parsed.ok || !parsed.rows || !parsed.rows.length) {
          const msg = (parsed && parsed.message) || 'Excel file parhi nahi gayi — file dobara check karein.';
          resultBox.innerHTML = '<p class="error-text">Issue — ' + esc(msg) + '</p>';
          notify('Issue — ' + msg, 'error');
          return;
        }
        const res = DB.importProductsXLSX(parsed.rows);
        if (!res.ok) {
          resultBox.innerHTML = '<p class="error-text">Issue — ' + esc(res.message || 'Excel import nahi ho saka') + '</p>';
          notify('Issue — ' + (res.message || 'Excel import nahi ho saka'), 'error');
          return;
        }
        window.App.save();
        showImportResult(resultBox, 'Excel', res);
        notify('Ho Gaya ✓ — Excel import: ' + res.added + ' add, ' + res.updated + ' update, ' + (res.skipped || []).length + ' skip', 'success');
        if (opts && typeof opts.onChanged === 'function') opts.onChanged();
      };
      reader.onerror = () => notify('Issue — File parhi nahi gayi — dobara koshish karein.', 'error');
      reader.readAsArrayBuffer(f);
      xlsxFileIn.value = '';
    });
    row.appendChild(importMenuBtn);
    row.appendChild(importCsvBtn);
    row.appendChild(importXlsxBtn);
    card.appendChild(menuFileIn);
    card.appendChild(csvFileIn);
    card.appendChild(xlsxFileIn);
  }
  card.appendChild(row);
  card.appendChild(resultBox);
  container.appendChild(card);
}

window.MenuIO = { renderInto: renderMenuIO, parseXlsx: parseXlsxBuffer };
})();
