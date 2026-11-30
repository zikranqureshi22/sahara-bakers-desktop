/* Sahara Bakers — POS Settings Hub (v2.1.0).
 * One hub screen for the POS: POS settings (service charge flat Rs /
 * percent + bill copies), KOT settings (KOT print on/off, remarks
 * on/off), and links to the existing Branches / Products / Prices
 * screens (Prices lives on the Products screen — there is no
 * separate Prices screen). All writes go through the frozen
 * settings keys only (settings.posServiceCharge,
 * settings.posBillCopies, settings.kotEnabled, settings.kotRemarks)
 * via window.App.save(). No order-type-defaults setting exists in
 * the frozen API, so none is offered here — order types are picked
 * on the Sale screen at sale time. No cost or profit appears here.
 * Wrapped in an IIFE.
 *
 * Route: 'pos-settings' (Worker I wires the nav + script tag).
 * Exports: window.Screens['pos-settings'] = render (router) and
 * window.Screens.PosSettings = { render }.
 *
 * v2.2.0 (Worker E):
 *   P-1 — Printer picker: system printers (main.js `printer-list`)
 *   + saved names (DB.getPrinterSettings / DB.setPrinter) — bill
 *   printer aur KOT printer alag alag; connection status green
 *   (system mein mil gaya) / blue (sirf save hai).
 *   P-2 — Test Print button: test slip selected printer par native
 *   silent print se (na ho to print dialog), phir
 *   DB.recordPrinterTest() se waqt stamp.
 *   P-5 — Network ESC/POS kitchen printer: host:port settings +
 *   Test Connection (main.js `escpos-test`, reachable/unreachable).
 *   Bluetooth: OS mein pair hone ke baad system printer ban jata hai
 *   — picker se chuna jata hai (dekhein handoff note).
 *   P-4 — Split KOT stations editor: splitKot toggle + stations
 *   (naam, categories, per-station printer) — DB.saveKotStations.
 *   KOT print khud kot.js karta hai; yahan sirf setup hai.
 *
 * v2.3.0 (Worker E, P3-1):
 *   Confirmation Bill toggle — settings.confirmationBill (default
 *   ON). Sirf flag save hota hai yahan; confirmation overlay khud
 *   Worker B dikhata hai (sale-bill.js).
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
function ipc() {
  try { return require('electron').ipcRenderer; } catch (e) { return null; }
}

function renderPosSettings(container) {
  container.innerHTML = '';
  const st = S();
  const settings = st.settings || {};
  // Frozen defaults (db.js load() fills these too — read defensively).
  const sc = settings.posServiceCharge || { type: 'flat', value: 0 };
  const billCopies = settings.posBillCopies != null ? settings.posBillCopies : 1;
  const kotEnabled = settings.kotEnabled !== false; // default on
  const kotRemarks = settings.kotRemarks !== false; // default on
  // v2.3.0 (P3-1) — Confirmation Bill: default ON when the key is
  // missing (DB fills true too); Worker B reads this flag to show
  // the confirmation overlay before the final bill.
  const confirmationBill = settings.confirmationBill !== false;

  const wrap = el('<div></div>');
  wrap.appendChild(el('<div class="screen-head"><h1>POS Settings</h1></div>'));
  wrap.appendChild(el('<p class="muted">Sale screen ki settings — service charge, bill copies, confirmation bill aur KOT. Ye settings agle sale se lagti hain.</p>'));

  // ---- POS settings ----
  const pCard = el('<div class="card"><h2>POS Settings</h2></div>');
  const pForm = el('<form></form>');
  const scTypeSel = el('<select class="input" id="ps-sc-type">' +
    '<option value="flat"' + (sc.type === 'percent' ? '' : ' selected') + '>Flat — Rs (har sale par aik raqam)</option>' +
    '<option value="percent"' + (sc.type === 'percent' ? ' selected' : '') + '>Percent — % (subtotal ka hissa)</option>' +
    '</select>');
  const scValIn = el('<input class="input" id="ps-sc-value" type="number" min="0" step="any" value="' + esc(sc.value != null ? sc.value : 0) + '" placeholder="Service charge value">');
  const copiesIn = el('<input class="input" id="ps-bill-copies" type="number" min="1" step="1" value="' + esc(billCopies) + '" placeholder="Bill copies">');
  // v2.3.0 (P3-1) — Confirmation Bill toggle (default ON).
  const confBillWrap = el('<label class="ps-confirm-row"><input type="checkbox" id="ps-confirm-bill"' + (confirmationBill ? ' checked' : '') + '> Bill se pehle confirmation dikhayein</label>');
  pForm.appendChild(el('<label>Service Charge Type</label>')); pForm.appendChild(scTypeSel);
  pForm.appendChild(el('<label>Service Charge Value</label>')); pForm.appendChild(scValIn);
  pForm.appendChild(el('<p class="muted">Flat ho to har sale par yahi Rs lagte hain; Percent ho to subtotal ka utna % lagta hai. 0 ka matlab hai koi service charge nahi.</p>'));
  pForm.appendChild(el('<label>Bill Copies — Har sale par kitne bill print hon</label>')); pForm.appendChild(copiesIn);
  pForm.appendChild(confBillWrap);
  pForm.appendChild(el('<p class="muted">ON ho to final bill se pehle aik confirmation bill dikhega — bill print karne se pehle check kar lein. OFF ho to seedha final bill banta hai.</p>'));
  pForm.appendChild(el('<div class="form-actions"><button type="submit" class="btn btn-primary">Save POS Settings</button></div>'));
  pForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const type = scTypeSel.value === 'percent' ? 'percent' : 'flat';
    const value = Number(scValIn.value);
    const copies = Number(copiesIn.value);
    if (isNaN(value) || value < 0) { notify('Issue — Service charge ki value durust likhein (0 ya zyada)', 'error'); return; }
    if (type === 'percent' && value > 100) { notify('Issue — Service charge percent 100 se zyada nahi ho sakta', 'error'); return; }
    if (!copies || copies < 1 || !Number.isInteger(copies)) { notify('Issue — Bill copies kam az kam 1 honi chahiye', 'error'); return; }
    settings.posServiceCharge = { type, value };
    settings.posBillCopies = copies;
    settings.confirmationBill = !!confBillWrap.querySelector('#ps-confirm-bill').checked;
    window.App.save();
    notify('Ho Gaya ✓ — POS settings save ho gayi', 'success');
    renderPosSettings(container);
  });
  pCard.appendChild(pForm);
  wrap.appendChild(pCard);

  // ---- KOT settings ----
  const kCard = el('<div class="card"><h2>KOT Settings — Kitchen Order Ticket</h2></div>');
  const kForm = el('<form></form>');
  const kotOn = el('<label style="display:flex;align-items:center;gap:10px;font-weight:600"><input type="checkbox" id="ps-kot-on"' + (kotEnabled ? ' checked' : '') + '> KOT Print ON karein</label>');
  const kotRem = el('<label style="display:flex;align-items:center;gap:10px;font-weight:600"><input type="checkbox" id="ps-kot-remarks"' + (kotRemarks ? ' checked' : '') + '> KOT par Remarks dikhayein</label>');
  kForm.appendChild(kotOn);
  kForm.appendChild(kotRem);
  kForm.appendChild(el('<p class="muted">KOT print band ho to sale ke baad KOT nahi chhapega — sirf notice aayega. Remarks band hon to sale ka note KOT par nahi aata. KOT par kabhi price nahi aati — sirf kitchen ticket hota hai.</p>'));
  kForm.appendChild(el('<div class="form-actions"><button type="submit" class="btn btn-primary">Save KOT Settings</button></div>'));
  kForm.addEventListener('submit', (e) => {
    e.preventDefault();
    settings.kotEnabled = !!kForm.querySelector('#ps-kot-on').checked;
    settings.kotRemarks = !!kForm.querySelector('#ps-kot-remarks').checked;
    window.App.save();
    notify('Ho Gaya ✓ — KOT settings save ho gayi', 'success');
    renderPosSettings(container);
  });
  kCard.appendChild(kForm);
  wrap.appendChild(kCard);

  // ---- Printer picker (P-1) + Test Print (P-2) ----
  const prCard = el('<div class="card"><h2>Printer — Bill aur KOT Printer</h2></div>');
  prCard.appendChild(el('<p class="muted">System printers (USB / Bluetooth — OS mein pair hon to yahan aate hain) aur pehle save kiye gaye naam. Green = system mein mil gaya, Blue = sirf save hai, abhi system mein nahi dikh raha. Koi printer na chunein to print dialog khulta hai.</p>'));
  const prSettings = DB.getPrinterSettings ? DB.getPrinterSettings() : { billPrinterName: '', kotPrinterName: '', savedPrinters: [], printerTestedAt: null };
  const billSel = el('<select class="input" id="ps-bill-printer"><option value="">(Koi nahi — print dialog)</option></select>');
  const kotSel = el('<select class="input" id="ps-kot-printer"><option value="">(Koi nahi — print dialog)</option></select>');
  const billStatus = el('<span class="muted" id="ps-bill-status"></span>');
  const kotStatus = el('<span class="muted" id="ps-kot-status"></span>');
  const testedLine = el('<p class="muted" id="ps-tested-line">' + (prSettings.printerTestedAt ? 'Aakhri Test Print: ' + esc(new Date(prSettings.printerTestedAt).toLocaleString('en-GB')) : 'Abhi tak Test Print nahi hua.') + '</p>');
  prCard.appendChild(el('<label>Bill Printer</label>')); prCard.appendChild(billSel); prCard.appendChild(billStatus);
  prCard.appendChild(el('<label>KOT Printer</label>')); prCard.appendChild(kotSel); prCard.appendChild(kotStatus);
  prCard.appendChild(testedLine);
  const prBtnRow = el('<div class="btn-row"></div>');
  const prSaveBtn = el('<button type="button" class="btn btn-primary" id="ps-printer-save">Save Printer</button>');
  const testBtn = el('<button type="button" class="btn" id="ps-test-print">Test Print</button>');
  prBtnRow.appendChild(prSaveBtn);
  prBtnRow.appendChild(testBtn);
  prCard.appendChild(prBtnRow);
  prCard.appendChild(el('<p class="muted">Test Print se aik test slip print hogi — koi sale ya record nahi banta. Bluetooth printer (jaise Media Link PT-210) pehle OS mein pair karein (PIN 0000), phir yahan picker se chunein.</p>'));
  wrap.appendChild(prCard);

  let systemPrinters = [];
  function printerStatus(name) {
    if (!name) return { cls: '', text: 'Koi printer nahi — print dialog khulega' };
    const found = systemPrinters.find((p) => p.name === name);
    if (found) return { cls: 'printer-dot-green', text: '● Connected — system mein mil gaya' + (found.isDefault ? ' (Default)' : '') };
    return { cls: 'printer-dot-blue', text: '● Saved — abhi system mein nahi dikh raha (printer on karein ya dobara pair karein)' };
  }
  function drawPrinterStatus() {
    const b = printerStatus(billSel.value);
    billStatus.className = 'muted ' + b.cls; billStatus.textContent = b.text;
    const k = printerStatus(kotSel.value);
    kotStatus.className = 'muted ' + k.cls; kotStatus.textContent = k.text;
  }
  function fillPrinterSelect(sel, keepValue) {
    const cur = keepValue != null ? keepValue : sel.value;
    sel.querySelectorAll('option:not([value=""])').forEach((o) => o.remove());
    const names = [];
    systemPrinters.forEach((p) => { if (names.indexOf(p.name) === -1) names.push(p.name); });
    (prSettings.savedPrinters || []).forEach((n) => { if (names.indexOf(n) === -1) names.push(n); });
    if (cur && names.indexOf(cur) === -1) names.push(cur);
    names.forEach((n) => {
      const inSystem = systemPrinters.some((p) => p.name === n);
      const opt = document.createElement('option');
      opt.value = n; opt.textContent = n + (inSystem ? '' : ' (saved)');
      sel.appendChild(opt);
    });
    sel.value = cur;
  }
  // Station printer select bharna — saved naam hamesha options mein
  // rehta hai (warna value set karte waqt khamoshi se default ho jata).
  function fillStationPrinterSelect(sel, savedName) {
    const cur = savedName != null ? savedName : sel.value;
    sel.querySelectorAll('option').forEach((o) => o.remove());
    const def = document.createElement('option');
    def.value = ''; def.textContent = '(Default KOT printer)'; sel.appendChild(def);
    const names = [];
    systemPrinters.forEach((p) => { if (names.indexOf(p.name) === -1) names.push(p.name); });
    (prSettings.savedPrinters || []).forEach((n) => { if (names.indexOf(n) === -1) names.push(n); });
    if (cur && names.indexOf(cur) === -1) names.push(cur);
    names.forEach((n) => { const o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });
    sel.value = cur || '';
  }
  function refreshStationPrinterOptions() {
    document.querySelectorAll('.ps-station-printer').forEach((sel) => fillStationPrinterSelect(sel, sel.value));
  }
  async function loadPrinters() {
    try { systemPrinters = (window.App.printerList ? await window.App.printerList() : []); } catch (e) { systemPrinters = []; }
    if (!Array.isArray(systemPrinters)) systemPrinters = [];
    fillPrinterSelect(billSel, prSettings.billPrinterName || '');
    fillPrinterSelect(kotSel, prSettings.kotPrinterName || '');
    refreshStationPrinterOptions();
    drawPrinterStatus();
  }
  billSel.addEventListener('change', drawPrinterStatus);
  kotSel.addEventListener('change', drawPrinterStatus);
  prSaveBtn.addEventListener('click', () => {
    const bill = billSel.value || '';
    const kot = kotSel.value || '';
    let res = DB.setPrinter ? DB.setPrinter({ name: bill, kind: 'bill' }) : { ok: false, message: 'Printer save available nahi hai' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Printer save nahi ho saka'), 'error'); return; }
    res = DB.setPrinter ? DB.setPrinter({ name: kot, kind: 'kot' }) : { ok: false, message: 'Printer save available nahi hai' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'KOT printer save nahi ho saka'), 'error'); return; }
    window.App.save();
    notify('Ho Gaya ✓ — Printer save ho gaya' + (bill ? ' — Bill: ' + bill : '') + (kot ? ' — KOT: ' + kot : ''), 'success');
    renderPosSettings(container);
  });
  // P-2 — Test Print: native silent print (printer set ho to), warna
  // print dialog. Kaamyab print ke baad DB.recordPrinterTest().
  async function nativePrintHtml(html, printerName) {
    const ipcR = ipc();
    if (!ipcR || !printerName || !window.App.measureReceiptHeightPx) return false;
    const heightPx = window.App.measureReceiptHeightPx(html);
    if (!heightPx || heightPx <= 0) return false;
    const heightMicrons = Math.round((heightPx * 25.4 / 96 + 6) * 1000);
    try {
      const res = await Promise.race([
        ipcR.invoke('print-receipt', { heightMicrons, deviceName: printerName }),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: 'timeout' }), 12000))
      ]);
      return !!(res && res.ok);
    } catch (e) { return false; }
  }
  function testSlipHtml(printerName) {
    const s2 = S().settings || {};
    return '<div class="r-center r-bold">' + esc(s2.businessName || 'Sahara Bakers') + '</div>' +
      '<div class="r-line"></div>' +
      '<div class="r-center r-bold">TEST PRINT</div>' +
      '<div>Printer: <b>' + esc(printerName || 'Print dialog') + '</b></div>' +
      '<div>Date / Time: ' + esc(new Date().toLocaleString('en-GB')) + '</div>' +
      '<div class="r-line"></div>' +
      '<div class="r-center">Printer theek hai — test slip, koi sale nahi</div>';
  }
  testBtn.addEventListener('click', async () => {
    const printer = billSel.value || kotSel.value || '';
    const html = testSlipHtml(printer);
    let ok = false;
    if (printer) {
      ok = await nativePrintHtml(html, printer);
      if (!ok) {
        // Native silent na ho saka — dialog fallback (ui.js).
        notify('Issue — Silent print nahi ho saka — dialog se print karein', 'error');
        if (window.App.printReceiptHtml) ok = await window.App.printReceiptHtml(html);
      }
    } else if (window.App.printReceiptHtml) {
      ok = await window.App.printReceiptHtml(html);
    }
    if (!ok) { notify('Issue — Test Print nahi ho saka — printer check karein', 'error'); return; }
    if (DB.recordPrinterTest) {
      const res = DB.recordPrinterTest();
      if (res && res.ok) window.App.save();
      testedLine.textContent = 'Aakhri Test Print: ' + new Date((res && res.printerTestedAt) || Date.now()).toLocaleString('en-GB');
    }
    notify('Ho Gaya ✓ — Test Print ho gaya', 'success');
  });

  // ---- Network ESC/POS kitchen printer (P-5) ----
  const netCard = el('<div class="card"><h2>Network Kitchen Printer — WiFi / LAN (ESC/POS)</h2></div>');
  netCard.appendChild(el('<p class="muted">Kitchen ka WiFi/LAN thermal printer — host (IP) aur port likhein (aam tor par 9100). KOT is printer par ESC/POS bytes se jata hai. Bluetooth printer OS mein pair karne ke baad upar wale Printer picker mein aata hai — us ke liye yahan kuch nahi likhna.</p>'));
  const netHostIn = el('<input class="input" id="ps-net-host" type="text" maxlength="120" value="' + esc(settings.kotNetworkHost || '') + '" placeholder="Printer IP — masalan 192.168.1.50">');
  const netPortIn = el('<input class="input" id="ps-net-port" type="number" min="1" max="65535" step="1" value="' + esc(settings.kotNetworkPort || 9100) + '" placeholder="Port — 9100">');
  const netOnWrap = el('<label style="display:flex;align-items:center;gap:10px;font-weight:600"><input type="checkbox" id="ps-net-on"' + (settings.kotNetworkEnabled ? ' checked' : '') + '> KOT is network printer par bhejein</label>');
  const netStatus = el('<span class="muted" id="ps-net-status"></span>');
  netCard.appendChild(el('<label>Printer IP (Host)</label>')); netCard.appendChild(netHostIn);
  netCard.appendChild(el('<label>Port</label>')); netCard.appendChild(netPortIn);
  netCard.appendChild(netOnWrap);
  netCard.appendChild(netStatus);
  const netBtnRow = el('<div class="btn-row"></div>');
  const netSaveBtn = el('<button type="button" class="btn btn-primary" id="ps-net-save">Save Network Printer</button>');
  const netTestBtn = el('<button type="button" class="btn" id="ps-net-test">Test Connection</button>');
  netBtnRow.appendChild(netSaveBtn);
  netBtnRow.appendChild(netTestBtn);
  netCard.appendChild(netBtnRow);
  wrap.appendChild(netCard);
  netSaveBtn.addEventListener('click', () => {
    const host = netHostIn.value.trim();
    const port = Number(netPortIn.value);
    if (host && (!port || port < 1 || port > 65535)) { notify('Issue — Port 1 se 65535 ke beech likhein', 'error'); return; }
    settings.kotNetworkHost = host;
    settings.kotNetworkPort = port || 9100;
    settings.kotNetworkEnabled = !!netCard.querySelector('#ps-net-on').checked;
    window.App.save();
    notify('Ho Gaya ✓ — Network printer save ho gaya' + (host ? ' — ' + host + ':' + (port || 9100) : ' (band)'), 'success');
    renderPosSettings(container);
  });
  netTestBtn.addEventListener('click', async () => {
    const host = netHostIn.value.trim();
    const port = Number(netPortIn.value) || 9100;
    if (!host) { notify('Issue — Pehle Printer IP likhein', 'error'); return; }
    const ipcR = ipc();
    if (!ipcR) { notify('Issue — Test desktop app mein chalta hai', 'error'); return; }
    netStatus.textContent = 'Check ho raha hai…';
    netStatus.className = 'muted';
    try {
      const res = await ipcR.invoke('escpos-test', { host, port });
      if (res && res.reachable) {
        netStatus.textContent = '● Reachable — printer ne connection liya, test slip gayi';
        netStatus.className = 'muted printer-dot-green';
      } else {
        netStatus.textContent = '● Unreachable — IP/port ya printer off check karein' + (res && res.error ? ' (' + res.error + ')' : '');
        netStatus.className = 'muted printer-dot-blue';
      }
    } catch (e) {
      netStatus.textContent = '● Unreachable — connection nahi ho saka';
      netStatus.className = 'muted printer-dot-blue';
    }
  });

  // ---- Split KOT stations (P-4) ----
  const spCard = el('<div class="card"><h2>Split KOT — Stations</h2></div>');
  spCard.appendChild(el('<p class="muted">Split KOT ON ho to har station ko sirf us ki categories ki items milti hain — har station ki apni slip, apne printer par. Jis category ka koi station na ho wo pehle station par jati hai — koi item KOT se gayab nahi hota. Split OFF ho to aik hi KOT chhapta hai. Aik category sirf aik station mein ho sakti hai (pehla station jeetta hai).</p>'));
  const splitOnWrap = el('<label style="display:flex;align-items:center;gap:10px;font-weight:600"><input type="checkbox" id="ps-split-on"' + (settings.splitKot ? ' checked' : '') + '> Split KOT ON karein</label>');
  spCard.appendChild(splitOnWrap);
  const stationsWrap = el('<div id="ps-stations-wrap"></div>');
  spCard.appendChild(stationsWrap);
  const spBtnRow = el('<div class="btn-row"></div>');
  const spAddBtn = el('<button type="button" class="btn" id="ps-station-add">+ Station Add Karein</button>');
  const spSaveBtn = el('<button type="button" class="btn btn-primary" id="ps-stations-save">Save Split KOT</button>');
  spBtnRow.appendChild(spAddBtn);
  spBtnRow.appendChild(spSaveBtn);
  spCard.appendChild(spBtnRow);
  wrap.appendChild(spCard);
  const stationCategories = Array.from(new Set((S().products || []).filter((p) => p.type === 'finished' && p.category).map((p) => p.category))).sort();
  let stationsDraft = JSON.parse(JSON.stringify(settings.kotStations || []));
  function readStationsFromInputs() {
    const rows = stationsWrap.querySelectorAll('.ps-station-row');
    const list = [];
    rows.forEach((row, i) => {
      const name = (row.querySelector('.ps-station-name') || {}).value || '';
      const printerName = (row.querySelector('.ps-station-printer') || {}).value || '';
      const cats = [];
      row.querySelectorAll('.ps-station-cat:checked').forEach((c) => cats.push(c.value));
      list.push({ id: (stationsDraft[i] && stationsDraft[i].id) || ('station_' + Date.now().toString(36) + i), name: String(name).trim(), categories: cats, printerName: String(printerName).trim() });
    });
    stationsDraft = list;
    return list;
  }
  function drawStations() {
    stationsWrap.innerHTML = '';
    if (stationsDraft.length === 0) {
      stationsWrap.appendChild(el('<p class="muted">Abhi koi station nahi — "+ Station Add Karein" se pehla station banayein (masalan Bakers / Kitchen).</p>'));
    }
    stationsDraft.forEach((stn, i) => {
      const row = el('<div class="card ps-station-row" style="margin-top:10px"></div>');
      const nameIn = el('<input class="input ps-station-name" type="text" maxlength="60" value="' + esc(stn.name || '') + '" placeholder="Station ka naam — masalan Bakers">');
      const printerSel = el('<select class="input ps-station-printer"><option value="">(Default KOT printer)</option></select>');
      const catsHtml = stationCategories.length === 0
        ? '<p class="muted">Abhi koi finished category nahi — pehle Products se items add karein.</p>'
        : stationCategories.map((c) => '<label style="display:inline-flex;align-items:center;gap:6px;margin:2px 10px 2px 0"><input type="checkbox" class="ps-station-cat" value="' + esc(c) + '"' + ((stn.categories || []).indexOf(c) !== -1 ? ' checked' : '') + '> ' + esc(c) + '</label>').join('');
      row.appendChild(el('<label>Station ' + (i + 1) + ' — Naam</label>')); row.appendChild(nameIn);
      row.appendChild(el('<label>Station Printer</label>')); row.appendChild(printerSel);
      row.appendChild(el('<label>Categories (is station ki items)</label>'));
      row.appendChild(el('<div>' + catsHtml + '</div>'));
      const rmBtn = el('<button type="button" class="btn btn-sm btn-danger">Station Hatayein</button>');
      rmBtn.addEventListener('click', () => { readStationsFromInputs(); stationsDraft.splice(i, 1); drawStations(); refreshStationPrinterOptions(); });
      row.appendChild(rmBtn);
      stationsWrap.appendChild(row);
      fillStationPrinterSelect(printerSel, stn.printerName || '');
    });
  }
  drawStations();
  spAddBtn.addEventListener('click', () => {
    readStationsFromInputs();
    stationsDraft.push({ id: 'station_' + Date.now().toString(36), name: '', categories: [], printerName: '' });
    drawStations();
    refreshStationPrinterOptions();
  });
  spSaveBtn.addEventListener('click', () => {
    const list = readStationsFromInputs();
    for (const stn of list) {
      if (!stn.name) { notify('Issue — Har station ka naam zaroori hai', 'error'); return; }
    }
    const res = DB.saveKotStations ? DB.saveKotStations(list) : { ok: false, message: 'Stations save available nahi hai' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Stations save nahi ho sake'), 'error'); return; }
    settings.splitKot = !!spCard.querySelector('#ps-split-on').checked;
    window.App.save();
    notify('Ho Gaya ✓ — Split KOT save ho gaya' + (settings.splitKot ? ' (ON — ' + list.length + ' stations)' : ' (OFF)'), 'success');
    renderPosSettings(container);
  });

  // ---- Links to existing screens ----
  const lCard = el('<div class="card"><h2>Links — Branches, Products, Prices</h2></div>');
  lCard.appendChild(el('<p class="muted">Ye screens pehle se hain — yahan se seedha khol lein.</p>'));
  const linkRow = el('<div class="btn-row">' +
    '<button type="button" class="btn btn-primary btn-bilingual" id="ps-go-branches">Branches<span class="btn-sub">Teeno branches</span></button>' +
    '<button type="button" class="btn btn-bilingual" id="ps-go-products">Products<span class="btn-sub">Sab items</span></button>' +
    '<button type="button" class="btn btn-bilingual" id="ps-go-prices">Prices<span class="btn-sub">Products screen par prices set karein</span></button>' +
    '</div>');
  lCard.appendChild(linkRow);
  linkRow.querySelector('#ps-go-branches').addEventListener('click', () => window.App.go('branches'));
  linkRow.querySelector('#ps-go-products').addEventListener('click', () => window.App.go('products'));
  // Prices live on the Products screen (Edit Item) — no separate screen.
  linkRow.querySelector('#ps-go-prices').addEventListener('click', () => window.App.go('products'));
  wrap.appendChild(lCard);

  loadPrinters();
  container.appendChild(wrap);
}

window.Screens['pos-settings'] = renderPosSettings;
window.Screens.PosSettings = { render: renderPosSettings };
})();
