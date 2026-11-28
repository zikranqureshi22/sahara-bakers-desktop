/* Sahara Bakers — Menu Export/Import + CSV bulk import (v2.2.0,
 * Worker C — M1, M2).
 * M1: menu (sirf finished items — naam, category, price, unit, SKU)
 * JSON file mein export (DB.exportMenu) aur file se import
 * (DB.importMenu — sirf naye items add hote hain, maujooda kabhi
 * overwrite nahi hota; stock/cost/raw/photo transfer nahi hote).
 * M2: CSV file se bulk product import (DB.importProductsCSV — text
 * bhejta hai, DB header/positional columns pehchanta hai; add/update;
 * khaali price maujooda price ko nahi badalti — price kabhi invent
 * nahi hoti, null null rehta hai). Wrapped in an IIFE.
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

// Products screen mein lagne wala section. canEdit false ho to sirf
// Export dikhta hai (import ke liye edit ijazat chahiye).
function renderMenuIO(container, opts) {
  const canEdit = !opts || opts.canEdit !== false;
  container.innerHTML = '';
  const card = el('<div class="card"><h2>Menu Export / Import + CSV Import</h2>' +
    '<p class="muted">Menu export: sirf finished items (naam, category, price, unit, SKU) JSON file mein — doosre laptop par import ho jata hai. Stock, cost, raw material aur photos transfer nahi hote. CSV import: columns — name, category, type (raw/finished), unit, price, purchase price (optional), sku (optional).</p></div>');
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
        const skipped = res.skipped || [];
        resultBox.innerHTML = '<p><b>CSV import mukammal:</b> ' + res.added + ' add hue, ' + res.updated + ' update hue, ' + skipped.length + ' skip hue.</p>' +
          (skipped.length ? '<div class="table-wrap"><table><thead><tr><th>Row</th><th>Naam</th><th>Wajah</th></tr></thead><tbody>' +
            skipped.map((s) => '<tr><td>' + esc(s.row) + '</td><td>' + esc(s.name || '') + '</td><td>' + esc(s.reason || '') + '</td></tr>').join('') +
            '</tbody></table></div>' : '');
        notify('Ho Gaya ✓ — CSV import: ' + res.added + ' add, ' + res.updated + ' update, ' + skipped.length + ' skip', 'success');
        if (opts && typeof opts.onChanged === 'function') opts.onChanged();
      }, (msg) => notify('Issue — ' + msg, 'error'));
      csvFileIn.value = '';
    });
    row.appendChild(importMenuBtn);
    row.appendChild(importCsvBtn);
    card.appendChild(menuFileIn);
    card.appendChild(csvFileIn);
  }
  card.appendChild(row);
  card.appendChild(resultBox);
  container.appendChild(card);
}

window.MenuIO = { renderInto: renderMenuIO };
})();
