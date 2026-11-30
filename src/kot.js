/* Sahara Bakers — KOT / Kitchen Order Ticket (v2.1.0).
 * Functions only — KOT has NO screen of its own. Worker B's pos.js
 * calls exactly this contract:
 *   window.Screens.Kot.printKot(saleId)      — KOT for one sale
 *   window.Screens.Kot.printLastKot()        — KOT for the latest sale
 * The KOT is a kitchen ticket: order no, order type / table, cashier,
 * time, lines qty × item, remarks (only when settings.kotRemarks is
 * on). NO prices anywhere on a KOT — the sale bill (with prices) is
 * Screens.SaleBill's job, never duplicated here.
 * Printing reuses the existing 80mm path (App.showBillPreviewHtml /
 * App.printReceiptHtml, same as transfer-bill.js), and honours
 * settings.kotEnabled — when KOT printing is off, a notice is shown
 * instead of printing. Wrapped in an IIFE.
 *
 * v2.2.0 (Worker E) — P-4 Split KOT: settings.splitKot ON aur
 * settings.kotStations set hon to sale ki lines DB.groupKotLines se
 * station/category ke hisaab se bant jati hain — har station ki apni
 * slip (kotSlipsForSale), preview mein aik section per station, aur
 * print par har slip apne station ke printer par (station ka
 * printerName, warna default KOT printer). Koi slip ka printer na ho
 * to network ESC/POS kitchen printer (settings.kotNetworkHost, main.js
 * `print-escpos`) istemal hota hai; agar har slip ka rasta na ho to
 * double print se bachne ke liye aik hi dialog print hota hai.
 * Split OFF ho to bilkul pehle jaisa aik KOT chhapta hai.
 */
(function () {
'use strict';
const DB = (function () { try { return require('./db.js'); } catch (e) { return require('./src/db.js'); } })();
DB.load();
/* Sahara circular logo as a base64 data URL (src/receipt-logo.js) —
 * prints offline, no file read at print time. Missing module = no
 * logo; the business-name text line is used instead so the KOT never
 * loses its header. */
let RECEIPT_LOGO = '';
try { RECEIPT_LOGO = require('./receipt-logo.js'); } catch (e1) { try { RECEIPT_LOGO = require('./src/receipt-logo.js'); } catch (e2) { RECEIPT_LOGO = ''; } }
const state = DB.state;
if (window.App) window.App.state = DB.state;

function S() { return (window.App && window.App.state) || state; }
function notify(m, t) { window.App.notify(m, t); }
function esc(s) { return window.esc(s); }
function fmtDate(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '—');
    return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return String(iso || '—'); }
}

const ORDER_TYPE_LABELS = {
  takeaway: 'Take Away',
  dine_in: 'Dine-in',
  delivery: 'Online Delivery',
  roadside: 'Road Side'
};
function orderTypeLabel(t) {
  return ORDER_TYPE_LABELS[t] || String(t || '—');
}
function locationName(sale) {
  if (sale.branchId == null || sale.branchId === '') return 'Warehouse Counter';
  try {
    if (window.App && window.App.branchName) {
      const n = window.App.branchName(sale.branchId);
      if (n) return n;
    }
  } catch (e) { /* fall through to DB lookup */ }
  const b = (S().branches || []).find((x) => String(x.id) === String(sale.branchId));
  return b ? (b.name || '') : ('Branch ' + sale.branchId);
}
/* v2.3.0 P3-3 — Road Side sale orderType 'takeaway' hoti hai, note
 * mein marker hota hai (sale-bill.js jaisa); rider usi se pehchana
 * jata hai. Naam ho to hi line chhapti hai. */
function isRoadSideSale(sale) {
  return !!(sale && sale.note && String(sale.note).indexOf('Road Side') !== -1);
}
function waiterRiderLines(sale) {
  const out = [];
  if (sale.orderType === 'dine_in' && sale.waiterName) out.push('Waiter: ' + sale.waiterName);
  if ((sale.orderType === 'delivery' || isRoadSideSale(sale)) && sale.riderName) out.push('Rider: ' + sale.riderName);
  return out;
}

/* IPC helper (renderer, nodeIntegration on) — main.js ke native
 * printer channels ke liye. Na mile to null (browser-print fallback
 * ui.js mein hai). */
function ipc() {
  try { return require('electron').ipcRenderer; } catch (e) { return null; }
}

/* v2.2.0 (Worker F, P2-6) — KOT number, idempotent re-derivation:
 * DB.nextKotNo(sale.tableNo, sale.orderNo, DB.kotSignature(lines)).
 * Wahi base + wahi signature ho to wahi number milta hai — re-print
 * par counter nahi badhta. Sirf dine-in (tableNo set) ke liye; baqi
 * order types par null. DB.clearKotSeq yahan KABHI nahi bulaya jata
 * (clear karne se re-print ki idempotent derivation toot jati). */
function kotNoFor(sale, lines) {
  if (!sale || sale.tableNo == null) return null;
  if (!DB.nextKotNo || !DB.kotSignature) return null;
  try {
    const res = DB.nextKotNo(sale.tableNo, sale.orderNo, DB.kotSignature(lines || []));
    return (res && res.ok) ? res.kotNo : null;
  } catch (e) { return null; }
}
/* Poori sale ki lines (split slip ki subset lines nahi) se KOT number
 * nikalein — har station slip par wahi aik number chhapta hai. */
function kotNoForSale(sale) {
  if (!sale || sale.tableNo == null) return null;
  let lines = null;
  try {
    const bill = DB.getSaleBill ? DB.getSaleBill(sale.id) : null;
    lines = bill ? (bill.lines || []) : null;
  } catch (e) { lines = null; }
  return kotNoFor(sale, lines || []);
}

/* KOT ticket HTML — aik slip (station) ke liye. Kitchen ticket only
 * — no price, no total, no payment info. stationName null ho to
 * purani mukammal heading. */
function kotTicketHtml(sale, lines, stationName, kotNo) {
  const st = S();
  const settings = st.settings || {};
  const showRemarks = settings.kotRemarks !== false; // default on
  const totalQty = (lines || []).reduce((a, l) => a + (Number(l.quantity) || 0), 0);
  const logoHtml = RECEIPT_LOGO
    ? '<div class="r-center"><img class="r-logo" src="' + RECEIPT_LOGO + '" alt="Sahara Bakers"></div>'
    : '<div class="r-center r-bold">' + esc(settings.businessName || 'Sahara Bakers') + '</div>';
  const linesHtml = (lines || []).map((l) =>
    '<tr><td><b>' + esc(l.name || 'Item') + '</b></td>' +
    '<td class="r-right"><b>× ' + esc(String(l.quantity)) + ' ' + esc(l.unit || '') + '</b></td></tr>'
  ).join('');
  return '' +
    logoHtml +
    '<div class="r-center r-bold">' + esc(settings.businessName || 'Sahara Bakers') + '</div>' +
    '<div class="r-line"></div>' +
    '<div class="r-center r-bold">' + (stationName ? 'KOT — ' + esc(stationName) : 'KOT — KITCHEN ORDER TICKET') + '</div>' +
    '<div>Order No: <b>#' + esc(sale.orderNo != null ? String(sale.orderNo) : '—') + '</b></div>' +
    (kotNo != null ? '<div>KOT No: <b>#' + esc(String(kotNo)) + '</b></div>' : '') +
    '<div>Bill No: <b>' + esc(DB.saleBillNo ? DB.saleBillNo(sale) : ('SL-' + String(sale.saleNo || '').padStart(4, '0'))) + '</b></div>' +
    '<div>Order: ' + esc(orderTypeLabel(sale.orderType)) + (sale.tableNo != null ? ' · Table ' + esc(sale.tableNo) : '') + '</div>' +
    '<div>Date / Time: ' + esc(fmtDate(sale.occurredAt)) + '</div>' +
    (sale.cashierName ? '<div>Cashier: ' + esc(sale.cashierName) + '</div>' : '') +
    waiterRiderLines(sale).map((l) => '<div>' + esc(l) + '</div>').join('') +
    '<div>From: ' + esc(locationName(sale)) + '</div>' +
    '<div class="r-line"></div>' +
    '<table><tbody>' + linesHtml + '</tbody></table>' +
    '<div class="r-line"></div>' +
    '<table><tr><td class="r-bold">TOTAL QTY</td><td class="r-right r-bold">' + totalQty + '</td></tr></table>' +
    (showRemarks && sale.note
      ? '<div class="r-line"></div><div>Remarks: ' + esc(sale.note) + '</div>'
      : '') +
    '<div class="r-line"></div>' +
    '<div class="r-center">Kitchen copy — no prices</div>';
}

/* KOT HTML for one sale (or null when the sale does not exist).
 * Kitchen ticket only — no price, no total, no payment info. */
function kotHtml(saleId) {
  const bill = DB.getSaleBill ? DB.getSaleBill(saleId) : null;
  if (!bill || !bill.sale) return null;
  return kotTicketHtml(bill.sale, bill.lines || [], null, kotNoFor(bill.sale, bill.lines || []));
}

/* P-4 — aik sale ki lines ko KOT slips mein baantein
 * (DB.groupKotLines + settings.kotStations). Category saleLines par
 * nahi hoti — product se li jati hai. Returns
 * {sale, slips:[{stationId, stationName, printerName, lines}]} ya
 * null (sale na mile). */
function kotSlipsForSale(saleId) {
  const bill = DB.getSaleBill ? DB.getSaleBill(saleId) : null;
  if (!bill || !bill.sale) return null;
  const lines = (bill.lines || []).map((l) => {
    const p = DB.productById ? DB.productById(l.itemId) : null;
    return {
      itemId: l.itemId, productId: l.itemId, name: l.name,
      category: (p && p.category) || l.category || '',
      quantity: l.quantity, qty: l.quantity, unit: l.unit || ''
    };
  });
  const slips = DB.groupKotLines
    ? DB.groupKotLines(lines)
    : [{ stationId: null, stationName: null, printerName: '', lines: lines }];
  return { sale: bill.sale, slips: slips };
}

/* Aik slip ka HTML (split preview ke liye — aik section per station). */
function kotSlipHtml(sale, slip) {
  return kotTicketHtml(sale, slip.lines || [], (slip && slip.stationName) || null, kotNoForSale(sale));
}

/* Aik slip ka saaf text — network ESC/POS kitchen printer ke liye. */
function kotText(sale, slip) {
  const settings = (S().settings || {});
  const out = [];
  out.push(settings.businessName || 'Sahara Bakers');
  out.push(slip.stationName ? 'KOT - ' + slip.stationName : 'KOT - KITCHEN ORDER TICKET');
  out.push('Order No: #' + (sale.orderNo != null ? String(sale.orderNo) : '-'));
  const kotNo = kotNoForSale(sale);
  if (kotNo != null) out.push('KOT No: #' + kotNo);
  out.push('Bill No: ' + (DB.saleBillNo ? DB.saleBillNo(sale) : ('SL-' + String(sale.saleNo || '').padStart(4, '0'))));
  out.push('Order: ' + orderTypeLabel(sale.orderType) + (sale.tableNo != null ? ' - Table ' + sale.tableNo : ''));
  out.push('Date / Time: ' + fmtDate(sale.occurredAt));
  if (sale.cashierName) out.push('Cashier: ' + sale.cashierName);
  waiterRiderLines(sale).forEach((l) => out.push(l));
  out.push('------------------------------');
  (slip.lines || []).forEach((l) => out.push('x ' + (l.quantity || 0) + ' ' + (l.unit || '') + '  ' + (l.name || 'Item')));
  out.push('------------------------------');
  out.push('TOTAL QTY: ' + (slip.lines || []).reduce((a, l) => a + (Number(l.quantity) || 0), 0));
  if (settings.kotRemarks !== false && sale.note) out.push('Remarks: ' + sale.note);
  out.push('Kitchen copy - no prices');
  return out.join('\n');
}

/* Aik slip ki HTML ko us ke printer par khamoshi se print karein
 * (main.js `print-receipt`, silent). Na ho sake to false. */
async function printSlipSilent(html, printerName) {
  const ipcR = ipc();
  if (!ipcR || !printerName) return false;
  if (!window.App.measureReceiptHeightPx) return false;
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

/* Print the KOT for one sale. Respects settings.kotEnabled.
 * P-4: splitKot ON ho to har station ki slip alag print hoti hai. */
function printKot(saleId) {
  const settings = (S().settings || {});
  if (settings.kotEnabled === false) {
    notify('Issue — KOT print band hai — Settings Hub (POS Settings) se KOT print on karein', 'error');
    return false;
  }
  const split = kotSlipsForSale(saleId);
  if (!split) {
    notify('Issue — Sale nahi mili — KOT print nahi ho saka', 'error');
    return false;
  }
  const slips = split.slips || [];
  // Aik hi slip — purana rasta (preview + print dialog fallback).
  if (slips.length <= 1) {
    const html = kotHtml(saleId);
    if (!html) {
      notify('Issue — Sale nahi mili — KOT print nahi ho saka', 'error');
      return false;
    }
    if (window.App.showBillPreviewHtml) {
      return window.App.showBillPreviewHtml(html, function () { return window.App.printReceiptHtml(html); });
    }
    return false;
  }
  // Split KOT (P-4): preview mein aik section per station.
  const sale = split.sale;
  const combinedHtml = slips.map((sl) => kotSlipHtml(sale, sl)).join('<div class="r-line"></div>');
  const netOn = !!(settings.kotNetworkEnabled && settings.kotNetworkHost);
  // Pehle tay karein: kya HAR slip ka apna rasta hai (station printer
  // ya network kitchen printer)? Na ho to aadha native + aadha dialog
  // double print kar dega — is liye tab aik hi dialog print hota hai.
  const allRouted = slips.every((sl) => (sl.printerName && String(sl.printerName).trim()) || netOn);
  if (window.App.showBillPreviewHtml) {
    return window.App.showBillPreviewHtml(combinedHtml, async function () {
      if (allRouted) {
        const ipcR = ipc();
        let ok = true;
        for (const sl of slips) {
          const html = kotSlipHtml(sale, sl);
          if (sl.printerName && String(sl.printerName).trim()) {
            if (!(await printSlipSilent(html, sl.printerName))) ok = false;
          } else if (ipcR && netOn) {
            // Network ESC/POS kitchen printer (P-5).
            try {
              const res = await ipcR.invoke('print-escpos', {
                host: settings.kotNetworkHost, port: settings.kotNetworkPort || 9100, text: kotText(sale, sl)
              });
              if (!res || !res.ok) ok = false;
            } catch (e) { ok = false; }
          } else { ok = false; }
        }
        return ok;
      }
      // Koi station printer set nahi — aik hi dialog se saari slips.
      if (window.App.printReceiptHtml) return window.App.printReceiptHtml(combinedHtml);
      return false;
    });
  }
  return false;
}

/* Print the KOT for the latest (most recent, non-voided) sale. */
function printLastKot() {
  const sales = ((S().sales || []).filter((s) => !s.voidedAt)).slice()
    .sort((a, b) => Number(b.id) - Number(a.id));
  if (sales.length === 0) {
    notify('Issue — Abhi tak koi sale nahi hui — KOT print karne ke liye pehle sale karein', 'error');
    return false;
  }
  return printKot(sales[0].id);
}

window.Screens.Kot = {
  printKot: printKot,
  printLastKot: printLastKot,
  kotHtml: kotHtml,
  kotSlipsForSale: kotSlipsForSale,
  kotSlipHtml: kotSlipHtml,
  kotText: kotText
};
/* Same functions on App, like transfer-bill.js does for its bill. */
window.App.printKot = printKot;
window.App.printLastKot = printLastKot;
window.App.kotHtml = kotHtml;
})();
