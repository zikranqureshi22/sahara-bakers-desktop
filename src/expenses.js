/* Sahara Bakers — Godown Expenses (v2.2.0, Worker D).
 * Godown expenses screen: entry form (head, amount, category,
 * backdated date, optional shift link, note), category management,
 * filters (date / shift / category), per-category + month-wise
 * report with CSS bar chart, and Print / PDF export.
 * Built ONLY against the frozen DB API (api-freeze.md §4.4):
 * DB.addExpense / listExpenses / getExpenseReport /
 * listExpenseCategories / addExpenseCategory /
 * renameExpenseCategory / deleteExpenseCategory.
 * SEPARATE from shift expenses (shifts.js, Worker C) — godown
 * expenses enter a shift's closing totals ONLY when linked to
 * that shift via shiftId (freeze §4.4 closeShift rule).
 * No cost/profit here. Wrapped in an IIFE.
 * Route: 'expenses' (window.Screens.expenses).
 */
(function () {
'use strict';
const DB = (function () { try { return require('./db.js'); } catch (e) { return require('./src/db.js'); } })();
DB.load();
const state = DB.state;
if (window.App) window.App.state = DB.state;

function S() { return (window.App && window.App.state) || state; }
function money(n) { return window.App.money(n); }
function notify(m, t) { window.App.notify(m, t); }
function esc(s) { return window.esc(s); }
function el(html) { return window.el(html); }
function todayLocal() {
  if (DB._todayLocal) return DB._todayLocal();
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/* ---- Module-level filters: list + report dono par lagte hain ---- */
let fltFrom = '';
let fltTo = '';
let fltShiftId = '';
let fltCategoryId = '';

function allShifts() {
  const shiftState = DB.getShiftState ? DB.getShiftState() : { openShift: null, history: [] };
  const list = [];
  if (shiftState.openShift) list.push(shiftState.openShift);
  (shiftState.history || []).forEach((h) => list.push(h));
  return list;
}
function shiftLabel(sh) {
  return (sh.cashierName || 'Cashier') + ' — ' + String(sh.startedAt || '').slice(0, 10) +
    (sh.status === 'open' ? ' (Maujooda shift)' : ' (Band)');
}
function shiftOptions(selectedId, includeAll) {
  let html = '';
  if (includeAll) html += '<option value="">— Sab shifts —</option>';
  allShifts().forEach((sh) => {
    html += '<option value="' + esc(sh.id) + '"' + (String(sh.id) === String(selectedId) ? ' selected' : '') + '>' +
      esc(shiftLabel(sh)) + '</option>';
  });
  return html;
}
function categoryOptions(selectedId, includeAll) {
  const cats = DB.listExpenseCategories ? DB.listExpenseCategories() : [];
  let html = '';
  if (includeAll) html += '<option value="">— Sab categories —</option>';
  cats.forEach((c) => {
    html += '<option value="' + esc(c.id) + '"' + (String(c.id) === String(selectedId) ? ' selected' : '') + '>' +
      esc(c.name) + '</option>';
  });
  return html;
}
/* CSS bar chart ki aik row (plain CSS, koi chart library nahi). */
function barRow(label, total, max) {
  const pct = max > 0 ? Math.max(2, Math.round((total / max) * 100)) : 0;
  return '<div class="wd-bar-row"><div class="wd-bar-label">' + esc(label) + '</div>' +
    '<div class="wd-bar-track"><div class="wd-bar-fill" style="width:' + pct + '%"></div></div>' +
    '<div class="wd-bar-val"><b>' + money(total) + '</b></div></div>';
}

function renderExpenses(container) {
  container.innerHTML = '';
  const st = S();
  const cats = DB.listExpenseCategories ? DB.listExpenseCategories() : [];
  const shifts = allShifts();
  const shiftById = {};
  shifts.forEach((sh) => { shiftById[String(sh.id)] = sh; });

  const wrap = el('<div></div>');
  wrap.appendChild(el('<div class="screen-head"><h1>Expenses</h1></div>'));
  wrap.appendChild(el('<p class="screen-sub">Godown kharche — shift kharche alag hain (shifts screen mein). Shift se link kiya gaya kharcha us shift ki closing mein gina jata hai.</p>'));

  // ---- Add expense form (E1 category picker, E4 backdated date, E5 shift link) ----
  const fCard = el('<div class="card"><h2>Naya Kharcha</h2></div>');
  const form = el('<form></form>');
  const headIn = el('<input class="input" type="text" placeholder="Kharch ka head — jaise Bijli, Kiraya, Transport">');
  const amtIn = el('<input class="input" type="number" min="0" step="0.01" placeholder="Raqam (Rs)">');
  const catSel = el('<select class="input"><option value="">— Bina category —</option>' + categoryOptions('', false) + '</select>');
  const dateIn = el('<input class="input" type="date" value="' + esc(todayLocal()) + '">');
  const shiftSel = el('<select class="input"><option value="">— Koi shift nahi —</option>' + shiftOptions('', false) + '</select>');
  const noteIn = el('<input class="input" type="text" placeholder="Note (optional)">');
  form.appendChild(el('<label>Head</label>')); form.appendChild(headIn);
  form.appendChild(el('<label>Raqam (Rs)</label>')); form.appendChild(amtIn);
  form.appendChild(el('<label>Category</label>')); form.appendChild(catSel);
  form.appendChild(el('<label>Date — purani tareekh bhi daal sakte hain</label>')); form.appendChild(dateIn);
  form.appendChild(el('<label>Shift (optional — link karein to closing mein ginega)</label>')); form.appendChild(shiftSel);
  form.appendChild(el('<label>Note</label>')); form.appendChild(noteIn);
  form.appendChild(el('<div class="form-actions"><button type="submit" class="btn btn-primary">Save Expense</button></div>'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const head = headIn.value.trim();
    const amount = Number(amtIn.value);
    if (!head) { notify('Issue — Kharch ka head zaroori hai', 'error'); return; }
    if (!amount || amount <= 0) { notify('Issue — Raqam durust likhein', 'error'); return; }
    const res = DB.addExpense ? DB.addExpense({
      head, amount, note: noteIn.value.trim(),
      categoryId: catSel.value ? catSel.value : null,
      shiftId: shiftSel.value ? shiftSel.value : null,
      recordedBy: window.App.user ? window.App.user.name : '',
      occurredAt: dateIn.value ? new Date(dateIn.value + 'T12:00:00').toISOString() : new Date().toISOString(),
    }) : { ok: false, message: 'Expense available nahi hai' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Expense save nahi ho saka'), 'error'); return; }
    window.App.save();
    notify('Ho Gaya ✓ — Kharcha save ho gaya — ' + head + ' ' + money(amount), 'success');
    renderExpenses(container);
  });
  fCard.appendChild(form);
  wrap.appendChild(fCard);

  // ---- Filters (E2 date filter, E5 shift filter, category filter) ----
  const filterCard = el('<div class="card"><h2>Filter — List Aur Report Dono</h2></div>');
  const toolbar = el('<div class="toolbar">' +
    '<div class="field"><label>From Date</label><input id="ex-from" class="input" type="date" value="' + esc(fltFrom) + '"></div>' +
    '<div class="field"><label>To Date</label><input id="ex-to" class="input" type="date" value="' + esc(fltTo) + '"></div>' +
    '<div class="field"><label>Shift</label><select id="ex-shift" class="input">' + shiftOptions(fltShiftId, true) + '</select></div>' +
    '<div class="field"><label>Category</label><select id="ex-cat" class="input">' + categoryOptions(fltCategoryId, true) + '</select></div>' +
    '<div class="field"><label>&nbsp;</label><button type="button" class="btn btn-primary" id="ex-apply">Filter Lagayein</button> <button type="button" class="btn" id="ex-clear">Clear</button></div>' +
    '</div>');
  filterCard.appendChild(toolbar);
  wrap.appendChild(filterCard);
  toolbar.querySelector('#ex-apply').addEventListener('click', () => {
    const f = toolbar.querySelector('#ex-from').value;
    const t = toolbar.querySelector('#ex-to').value;
    if (f && t && f > t) { notify('Issue — From date To date se baad ki nahi ho sakti', 'error'); return; }
    fltFrom = f || ''; fltTo = t || '';
    fltShiftId = toolbar.querySelector('#ex-shift').value || '';
    fltCategoryId = toolbar.querySelector('#ex-cat').value || '';
    renderExpenses(container);
  });
  toolbar.querySelector('#ex-clear').addEventListener('click', () => {
    fltFrom = ''; fltTo = ''; fltShiftId = ''; fltCategoryId = '';
    renderExpenses(container);
  });

  const listOpts = {};
  if (fltFrom) listOpts.from = fltFrom;
  if (fltTo) listOpts.to = fltTo;
  if (fltShiftId) listOpts.shiftId = fltShiftId;
  if (fltCategoryId) listOpts.categoryId = fltCategoryId;

  // ---- Expense report (E2 per-category + month-wise + CSS bars, E3 Print/PDF) ----
  const repOpts = {};
  if (fltFrom) repOpts.from = fltFrom;
  if (fltTo) repOpts.to = fltTo;
  if (fltShiftId) repOpts.shiftId = fltShiftId;
  const rep = DB.getExpenseReport ? DB.getExpenseReport(repOpts) : { byCategory: [], byMonth: [], grandTotal: 0, count: 0 };
  const rCard = el('<div class="card"><h2>Expense Report</h2><p class="muted">Kul kharcha: <b>' + money(rep.grandTotal) + '</b> (' + rep.count + ' entries)' +
    (fltShiftId && shiftById[String(fltShiftId)] ? ' — Shift: ' + esc(shiftLabel(shiftById[String(fltShiftId)])) : '') + '</p>' +
    '<div class="btn-row"><button type="button" class="btn btn-primary" id="ex-print">Print</button>' +
    '<button type="button" class="btn" id="ex-pdf">PDF (Save as PDF)</button></div>' +
    '<p class="muted">PDF ke liye print dialog mein destination "Save as PDF" chunein — app ka wohi print pattern hai.</p></div>');
  rCard.querySelector('#ex-print').addEventListener('click', () => { window.print(); });
  rCard.querySelector('#ex-pdf').addEventListener('click', () => { window.print(); });
  if ((rep.byCategory || []).length === 0) {
    rCard.appendChild(el('<p class="muted">Is filter mein koi kharcha nahi hai.</p>'));
  } else {
    const maxCat = Math.max.apply(null, rep.byCategory.map((c) => c.total));
    rCard.appendChild(el('<h3>Category-wise</h3>'));
    rCard.appendChild(el('<div>' + rep.byCategory.map((c) => barRow(c.category + ' (' + c.count + ')', c.total, maxCat)).join('') + '</div>'));
    const catRows = rep.byCategory.map((c) => '<tr><td><b>' + esc(c.category) + '</b></td><td><b>' + c.count + '</b></td><td class="r-right"><b>' + money(c.total) + '</b></td></tr>').join('');
    rCard.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Category</th><th>Entries</th><th class="r-right">Total</th></tr></thead><tbody>' + catRows +
      '<tr><td><b>Kul</b></td><td><b>' + rep.count + '</b></td><td class="r-right"><b>' + money(rep.grandTotal) + '</b></td></tr></tbody></table></div>'));
  }
  if ((rep.byMonth || []).length > 0) {
    const maxMon = Math.max.apply(null, rep.byMonth.map((m) => m.total));
    rCard.appendChild(el('<h3>Month-wise</h3>'));
    rCard.appendChild(el('<div>' + rep.byMonth.map((m) => barRow(m.month + ' (' + m.count + ')', m.total, maxMon)).join('') + '</div>'));
    const monRows = rep.byMonth.map((m) => '<tr><td><b>' + esc(m.month) + '</b></td><td><b>' + m.count + '</b></td><td class="r-right"><b>' + money(m.total) + '</b></td></tr>').join('');
    rCard.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Mahina</th><th>Entries</th><th class="r-right">Total</th></tr></thead><tbody>' + monRows + '</tbody></table></div>'));
  }
  wrap.appendChild(rCard);

  // ---- Categories management (E1: add / rename / delete) ----
  const cCard = el('<div class="card"><h2>Expense Categories</h2><p class="muted">Category delete sirf tab hoti hai jab us mein koi kharcha darj na ho — warna pehle rename karein (DB rule).</p></div>');
  const addRow = el('<div class="toolbar"><div class="field"><label>Nayi Category</label><input id="ex-cat-new" class="input" type="text" placeholder="Category ka naam" maxlength="60"></div>' +
    '<div class="field"><label>&nbsp;</label><button type="button" class="btn btn-primary" id="ex-cat-add">Add Category</button></div></div>');
  cCard.appendChild(addRow);
  addRow.querySelector('#ex-cat-add').addEventListener('click', () => {
    const name = addRow.querySelector('#ex-cat-new').value.trim();
    const res = DB.addExpenseCategory ? DB.addExpenseCategory(name) : { ok: false, message: 'Category available nahi hai' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Category add nahi ho saki'), 'error'); return; }
    window.App.save();
    notify('Ho Gaya ✓ — Category add ho gayi — ' + name, 'success');
    renderExpenses(container);
  });
  if (cats.length === 0) cCard.appendChild(el('<p class="muted">Koi category nahi hai.</p>'));
  else {
    const catRows = cats.map((c) => {
      const used = Number(c.usedCount) || 0;
      return '<tr><td><b>' + esc(c.name) + '</b></td><td><b>' + used + '</b> kharche</td>' +
        '<td><input class="input" type="text" data-rename="' + esc(c.id) + '" value="' + esc(c.name) + '" maxlength="60"></td>' +
        '<td><button type="button" class="btn" data-rename-btn="' + esc(c.id) + '">Rename</button> ' +
        '<button type="button" class="btn" data-del-cat="' + esc(c.id) + '"' + (used > 0 ? ' disabled title="Is category mein kharche hain — delete nahi ho sakti, rename karein"' : '') + '>Delete</button></td></tr>';
    }).join('');
    cCard.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Category</th><th>Istemaal</th><th>Naya Naam</th><th>Action</th></tr></thead><tbody>' + catRows + '</tbody></table></div>'));
    cCard.querySelectorAll('[data-rename-btn]').forEach((b) => b.addEventListener('click', () => {
      const id = b.getAttribute('data-rename-btn');
      const input = cCard.querySelector('[data-rename="' + id + '"]');
      const name = input ? input.value.trim() : '';
      const res = DB.renameExpenseCategory ? DB.renameExpenseCategory(id, name) : { ok: false, message: 'Rename available nahi hai' };
      if (!res.ok) { notify('Issue — ' + (res.message || 'Rename nahi ho saka'), 'error'); return; }
      window.App.save();
      notify('Ho Gaya ✓ — Category rename ho gayi — ' + name, 'success');
      renderExpenses(container);
    }));
    cCard.querySelectorAll('[data-del-cat]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.getAttribute('data-del-cat');
      const cat = cats.find((c) => String(c.id) === String(id));
      const ok = window.App.confirmDialog
        ? await window.App.confirmDialog('Category Delete Karein?', '"' + (cat ? cat.name : '') + '" category delete ho jayegi. Ye wapas nahi aayegi.')
        : true;
      if (!ok) return;
      const res = DB.deleteExpenseCategory ? DB.deleteExpenseCategory(id) : { ok: false, message: 'Delete available nahi hai' };
      if (!res.ok) { notify('Issue — ' + (res.message || 'Delete nahi ho saki'), 'error'); return; }
      window.App.save();
      notify('Ho Gaya ✓ — Category delete ho gayi', 'success');
      renderExpenses(container);
    }));
  }
  wrap.appendChild(cCard);

  // ---- Expenses list (filtered) ----
  const expenses = DB.listExpenses ? DB.listExpenses(listOpts) : (st.expenses || []).slice();
  const total = expenses.reduce((a, e) => a + (Number(e.amount) || 0), 0);
  const lCard = el('<div class="card"><h2>Expenses List</h2><p class="muted">Kul kharcha (filter ke mutabiq): <b>' + money(total) + '</b> (' + expenses.length + ' entries)</p></div>');
  if (expenses.length === 0) lCard.appendChild(el('<p class="muted">Is filter mein koi kharcha record nahi hai.</p>'));
  else {
    const rows = expenses.map((x) => {
      const sh = x.shiftId != null ? shiftById[String(x.shiftId)] : null;
      return '<tr><td><b>' + esc(x.head || '') + '</b>' + (x.note ? '<br><span class="muted">' + esc(x.note) + '</span>' : '') + '</td>' +
        '<td>' + esc(x.category || '—') + '</td><td><b>' + money(x.amount) + '</b></td>' +
        '<td class="muted">' + esc(String(x.occurredAt || '').slice(0, 10)) + '</td>' +
        '<td>' + (sh ? esc(shiftLabel(sh)) : '<span class="muted">—</span>') + '</td>' +
        '<td>' + esc(x.recordedBy || '') + '</td></tr>';
    }).join('');
    lCard.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Head</th><th>Category</th><th>Raqam</th><th>Date</th><th>Shift</th><th>Recorded By</th></tr></thead><tbody>' + rows + '</tbody></table></div>'));
  }
  wrap.appendChild(lCard);

  container.appendChild(wrap);
}

window.Screens.expenses = renderExpenses;
window.Screens.Expenses = renderExpenses;
})();
