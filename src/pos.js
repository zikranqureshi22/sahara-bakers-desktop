/* Sahara Bakers — Counter POS Sale screen (v2.1.0).
 * Dark POS screen (#171310 background, #f97316 orange accents — the
 * web AsanBilling dark theme), for the Counter Manager login.
 * Order types: Take Away, Dine-in (Table 1-9), Online Delivery,
 * Road Side, plus Hold Orders. NOTE on the freeze (API freeze §c.1):
 * the frozen orderType enum is ONLY 'takeaway' | 'dine_in' |
 * 'delivery' — Road Side is NOT a separate enum value, so a Road
 * Side order is stored as orderType 'takeaway' with a 'Road Side'
 * note marker (sale-bill.js reads the marker back for the label).
 * Khata is a PAYMENT method, not an order type (freeze §4.2).
 * Menu: all finished items with photos (assets/products/<id>-<slug>.jpg);
 * ONLY items with a price are saleable — an unpriced item shows
 * "rate nahi" and cannot be added (never price 0, never invent a
 * price). Item 96 has image null — it renders a placeholder card.
 * Cart: qty +/-, subtotal, discount (Rs), delivery charges (Rs),
 * service charge from settings.posServiceCharge (flat Rs OR % — read
 * live, never hardcoded), total = subtotal - discount + delivery +
 * service charge. Payments: Cash / JazzCash / Easypaisa / Card /
 * Bank / Khata (Khata needs a khata customer; amountPaid 0 adds the
 * rest to the customer's balance — DB derives it).
 * Hold/Resume: held orders store lines WITHOUT prices
 * (DB.holdOrder); resume uses CURRENT prices (DB.resumeHoldOrder).
 * Shift gate (web behaviour): no open shift = sale blocked, with a
 * banner + Start Shift button (App.go('shifts') — Worker I wires
 * the route). KOT buttons call window.Screens.Kot (Worker D) behind
 * typeof guards, so this screen works before kot.js loads.
 * Sale completion: DB.createSale with a FRESH clientRef per attempt
 * ('sale_' + time + random — the freeze's dedupe pattern); on
 * success the bill opens at once via Screens.SaleBill (the sale
 * object from createSale is passed — no second fetch); on DB
 * rejection the Roman Urdu error is shown as-is.
 * Wrapped in an IIFE. Module state lives in P and survives
 * re-renders (navigating away and back keeps the cart).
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
function money(n) { return window.App.money(n); }
function moneyOrDash(n) { return window.App.moneyOrDash ? window.App.moneyOrDash(n) : (n == null ? '—' : money(n)); }
function fmtTime(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '—');
    return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return String(iso || '—'); }
}

/* ---------- module state (survives re-render) ---------- */
var P = {
  orderType: 'takeaway',   // UI pick: takeaway | dine_in | delivery | roadside
  tableNo: null,           // 1-9 for dine_in
  cart: [],                // [{key, productId, qty, unitPrice?}] — unitPrice
                          // sirf tab hota hai jab rate edit kiya gaya ho (P3-4);
                          // warna item ki current price lagti hai.
  waiterName: null,        // v2.3.0 P3-3: dine-in waiter ka naam (staff, login nahi)
  riderName: null,         // v2.3.0 P3-3: delivery / road-side rider ka naam
  discount: 0,             // flat Rs discount (discountType 'flat')
  discountType: 'flat',    // v2.2.0 Q3: 'flat' (Rs) | 'percent' (% of subtotal)
  discountPercent: 0,      // 0-100, only when discountType === 'percent'
  saveKotNoPrint: false,   // v2.2.0 P2-2: KOT save ho, print na ho (per-order)
  dlvPhone: '',            // v2.2.0 P2-3: delivery customer phone
  dlvName: '',             // v2.2.0 P2-3: delivery customer name (auto-fill)
  lastKotNo: null,         // v2.2.0 P2-6: last completed dine-in KOT number
  delivery: 0,
  payment: 'Cash',         // Cash | JazzCash | Easypaisa | Card | Bank | Khata
  khataCustomerId: null,
  cashierId: null,         // staff id, or null = logged-in user
  note: '',
  search: '',
  category: 'All',
  lastSaleId: null,        // last completed sale (for Print KOT)
};
var containerEl = null;

function productById(id) {
  return (S().products || []).find((p) => String(p.id) === String(id));
}
/* Sale location: the login's branch, or null = Warehouse Counter.
 * (Counter Manager's branchId is null, so the counter sells from
 * the Warehouse; a branch login sells from its own branch.) */
function locBranchId() {
  const u = window.App.user;
  return (u && u.branchId != null) ? u.branchId : null;
}
function locId() {
  const b = locBranchId();
  return b == null ? window.App.warehouseBranchId() : b;
}
function locName() {
  const b = locBranchId();
  return b == null ? 'Warehouse Counter' : window.App.branchName(b);
}
function openShift() {
  try { return DB.getOpenShift ? DB.getOpenShift() : null; } catch (e) { return null; }
}
/* Frozen orderType for DB calls: roadside folds into 'takeaway'
 * (freeze §c.1) — the Road Side marker travels in the note. */
function dbOrderType() {
  return P.orderType === 'roadside' ? 'takeaway' : P.orderType;
}
function orderNote() {
  const parts = [];
  if (P.orderType === 'roadside') parts.push('Road Side');
  // v2.2.0 P2-3: delivery customer (naam/phone) note mein jata hai —
  // desktop par delivery-customer table nahi hai, is liye ye maloomat
  // bill par note ki line mein mehfooz rehti hai.
  if (isDeliveryType()) {
    const nm = String(P.dlvName || '').trim();
    const ph = String(P.dlvPhone || '').trim();
    if (nm || ph) parts.push('Customer: ' + (nm || '—') + (ph ? ' (' + ph + ')' : ''));
  }
  const extra = String(P.note || '').trim();
  if (extra) parts.push(extra);
  return parts.join(' — ');
}
function isDeliveryType() { return P.orderType === 'delivery' || P.orderType === 'roadside'; }

/* Service charge from settings.posServiceCharge — flat Rs or % of
 * subtotal. Read live on every total; never hardcoded. */
function serviceChargeFor(subtotal) {
  const sc = (S().settings && S().settings.posServiceCharge) || { type: 'flat', value: 0 };
  if (sc.type === 'percent') return Math.max(0, subtotal * (Number(sc.value) || 0) / 100);
  return Math.max(0, Number(sc.value) || 0);
}
function serviceChargeLabel() {
  const sc = (S().settings && S().settings.posServiceCharge) || { type: 'flat', value: 0 };
  if (sc.type === 'percent') return 'Service Charge (' + (Number(sc.value) || 0) + '%)';
  return 'Service Charge (flat)';
}
/* v2.3.0 P3-4 — line ki asal price: edited unitPrice ho to wahi,
 * warna item ki current price. */
function lineUnitPrice(ln) {
  const p = productById(ln.productId);
  if (ln.unitPrice != null) return Number(ln.unitPrice) || 0;
  return p && p.price != null ? Number(p.price) || 0 : 0;
}
function lineIsEdited(ln) {
  const p = productById(ln.productId);
  if (ln.unitPrice == null) return false;
  if (!p || p.price == null) return true;
  return Number(ln.unitPrice) !== Number(p.price);
}
/* Cart line ki key — aik hi item ki do lines (alag edited price)
 * alag rehti hain (X2 merge se resume par aisa ho sakta hai). */
var cartKeySeq = 0;
function newCartLine(productId, qty, unitPrice) {
  const ln = { key: 'c' + (++cartKeySeq) + '_' + Date.now().toString(36), productId: productId, qty: qty };
  if (unitPrice != null) ln.unitPrice = unitPrice;
  return ln;
}
function cartTotals() {
  let subtotal = 0;
  P.cart.forEach((ln) => {
    subtotal += lineUnitPrice(ln) * (Number(ln.qty) || 0);
  });
  // v2.2.0 Q3 (% discount, web P2-13 / freeze §4.6): 'percent' par
  // discount = Math.round(subtotal × % / 100) — % 0-100 ke darmiyan
  // (100 se zyada clamp ho jata hai, DB bhi >100 reject karta hai);
  // 'flat' par pehle wali Rs raqam hi lagti hai.
  const discountPercent = P.discountType === 'percent'
    ? Math.min(100, Math.max(0, Number(P.discountPercent) || 0)) : null;
  const discount = discountPercent != null
    ? Math.round(subtotal * discountPercent / 100)
    : Math.max(0, Number(P.discount) || 0);
  const delivery = Math.max(0, Number(P.delivery) || 0);
  const service = serviceChargeFor(subtotal);
  const total = Math.max(0, subtotal - discount + delivery + service);
  return { subtotal: subtotal, discount: discount, discountPercent: discountPercent, delivery: delivery, service: service, total: total };
}
function freshClientRef() {
  return 'sale_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ---------- cashier picker ----------
 * CONTRACT for Worker F (staff.js): if Screens.Staff.cashierOptions()
 * exists it must return an array of {id, name} for active Cashier
 * staff; this screen uses it when present, otherwise it reads
 * DB.state.staff directly (active === 1, role 'Cashier'). Staff are
 * NOT logins — just names stamped on the bill. */
function cashierOptions() {
  try {
    if (window.Screens && window.Screens.Staff && typeof window.Screens.Staff.cashierOptions === 'function') {
      const opts = window.Screens.Staff.cashierOptions();
      if (Array.isArray(opts) && opts.every((o) => o && o.name)) return opts;
    }
  } catch (e) { /* fall through to direct read */ }
  return (S().staff || [])
    .filter((s) => s.active !== 0 && s.active !== false && s.role === 'Cashier')
    .map((s) => ({ id: s.id, name: s.name }));
}
function cashierName() {
  if (P.cashierId != null) {
    const c = cashierOptions().find((o) => String(o.id) === String(P.cashierId));
    if (c) return c.name;
  }
  return window.App.user ? window.App.user.name : '';
}

/* ---------- v2.3.0 P3-3: waiter / rider pickers ----------
 * Staff sirf naam hain (login nahi) — active staff, pehle wali role
 * pehle, phir baqi, har group mein naam ke hisaab se. Dine-in par
 * waiter, Online Delivery / Road Side par rider. */
function activeStaff() {
  return (S().staff || []).filter((s) => s.active !== 0 && s.active !== false && s.name);
}
function staffOptionsRoleFirst(roleFirst) {
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
  const list = activeStaff();
  const first = list.filter((s) => s.role === roleFirst).sort(byName);
  const rest = list.filter((s) => s.role !== roleFirst).sort(byName);
  return first.concat(rest).map((s) => ({ id: s.id, name: s.name, role: s.role }));
}
function confirmationBillOn() {
  // Default ON — key missing ho to bhi ON (pos-settings.js jaisa).
  const st = S().settings || {};
  return st.confirmationBill !== false;
}

/* ---------- KOT hooks (Worker D — kot.js) ----------
 * Guarded with typeof checks: the buttons work (with a plain
 * notice) even before kot.js is loaded/wired. */
function kotAvailable() {
  return !!(window.Screens && window.Screens.Kot);
}
function printKotForSale(saleId) {
  if (!kotAvailable() || typeof window.Screens.Kot.printKot !== 'function') {
    notify('Issue — KOT abhi tayyar nahi hai — kitchen ticket baad mein aayega', 'error');
    return;
  }
  try { window.Screens.Kot.printKot(saleId); }
  catch (e) { notify('Issue — KOT print nahi ho saka', 'error'); }
}
function printLastKot() {
  if (!kotAvailable() || typeof window.Screens.Kot.printLastKot !== 'function') {
    notify('Issue — KOT abhi tayyar nahi hai — kitchen ticket baad mein aayega', 'error');
    return;
  }
  try { window.Screens.Kot.printLastKot(); }
  catch (e) { notify('Issue — KOT print nahi ho saka', 'error'); }
}

/* ---------- cart ops ---------- */
function addToCart(productId) {
  const p = productById(productId);
  if (!p) return;
  if (p.price == null) { notify('Issue — "' + p.name + '" ka rate nahi hai — pehle is ki price set karein', 'error'); return; }
  // Unedited line mein milayein (edited-price wali line alag rehti hai).
  const line = P.cart.find((l) => String(l.productId) === String(productId) && l.unitPrice == null);
  if (line) line.qty += 1;
  else P.cart.push(newCartLine(p.id, 1));
  drawCart();
}
function setQty(productId, qty, unitPrice) {
  const line = P.cart.find((l) => String(l.productId) === String(productId) &&
    (unitPrice == null ? l.unitPrice == null : Number(l.unitPrice) === Number(unitPrice)));
  if (!line) return;
  line.qty = Math.max(0, Number(qty) || 0);
  if (line.qty === 0) P.cart = P.cart.filter((l) => l !== line);
  drawCart();
}
function setQtyByKey(key, qty) {
  const line = P.cart.find((l) => l.key === key);
  if (!line) return;
  line.qty = Math.max(0, Number(qty) || 0);
  if (line.qty === 0) P.cart = P.cart.filter((l) => l !== line);
  drawCart();
}
function removeCartLine(key) {
  P.cart = P.cart.filter((l) => l.key !== key);
  drawCart();
}
function clearCart(keepType) {
  P.cart = [];
  P.discount = 0;
  P.discountPercent = 0;
  P.saveKotNoPrint = false;
  P.dlvPhone = '';
  P.dlvName = '';
  P.delivery = 0;
  P.note = '';
  P.waiterName = null;
  P.riderName = null;
  if (!keepType) { P.orderType = 'takeaway'; P.tableNo = null; }
  drawCart();
  drawTypes();
  drawTables();
}

/* ---------- v2.2.0 Q2: bulk qty entry (long-press) ---------- */
/* Card ko ~900ms daba kar rakhein (web P2-1/Q2 — 900ms timer, touch /
 * mouse dono) to "Miqdaar" dialog khulta hai — bari miqdaar (masalan
 * 50) aik hi dafa likh kar Save. Aam tap pehle ki tarah +1 hi karta
 * hai. Dialog Save cart ki miqdaar ko likhi hui miqdaar par set karta
 * hai (web setQty jaisa) — 0 likhne se line hat jati hai. */
var lpTimer = null;
var lpFired = false;
function lpStart(p) {
  lpFired = false;
  if (lpTimer) clearTimeout(lpTimer);
  lpTimer = setTimeout(function () {
    lpTimer = null;
    lpFired = true;
    openQtyDialog(p);
  }, 900);
}
function lpClear() {
  if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
}
function addQtyToCart(productId, qty) {
  const p = productById(productId);
  if (!p) return;
  if (p.price == null) { notify('Issue — "' + p.name + '" ka rate nahi hai — pehle is ki price set karein', 'error'); return; }
  const n = Math.max(0, Math.floor(Number(qty) || 0));
  if (n === 0) { setQty(productId, 0); return; }
  const line = P.cart.find((l) => String(l.productId) === String(productId) && l.unitPrice == null);
  if (line) line.qty = n;
  else P.cart.push(newCartLine(p.id, n));
  drawCart();
}
function closeQtyDialog() {
  const old = document.getElementById('pos-qty-overlay');
  if (old && old.parentNode) old.parentNode.removeChild(old);
}
/* Qty dialog — app ke maujooda modal pattern jaisa (confirm-overlay /
 * confirm-box classes, index.html mein overlay banaye baghair DOM mein
 * banaya jata hai). Stock check web jaisa: miqdaar maujooda stock se
 * zyada nahi ho sakti. */
function openQtyDialog(p) {
  closeQtyDialog();
  const cur = P.cart.find((l) => String(l.productId) === String(p.id));
  const overlay = el('<div class="confirm-overlay" id="pos-qty-overlay"><div class="confirm-box"><h3>Miqdaar — ' + esc(p.name) + '</h3><p class="muted">Kitni miqdaar cart mein daalein? (masalan 50)</p><input class="input" id="pos-qty-input" type="number" min="0" step="1" value="' + (cur ? cur.qty : 1) + '"><p class="pos-dialog-err" id="pos-qty-err"></p><div class="confirm-actions"><button type="button" class="btn" id="pos-qty-cancel">Cancel</button><button type="button" class="btn btn-primary" id="pos-qty-save">Save</button></div></div></div>');
  document.body.appendChild(overlay);
  const input = overlay.querySelector('#pos-qty-input');
  const errEl = overlay.querySelector('#pos-qty-err');
  const close = function () {
    // Long-press ka click na aaya ho to bhi flag saaf — warna agli
    // tap bekaar mein ruk jati.
    lpFired = false;
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  };
  overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  overlay.querySelector('#pos-qty-cancel').addEventListener('click', close);
  overlay.querySelector('#pos-qty-save').addEventListener('click', function () {
    const n = Number(input.value);
    if (!Number.isFinite(n) || n < 0 || Math.floor(n) !== n) {
      errEl.textContent = 'Durust miqdaar likhein — poora number (masalan 50).';
      return;
    }
    const avail = window.App.stockOf(p, locId());
    if (n > avail) {
      errEl.textContent = '"' + p.name + '": ' + locName() + ' mein sirf ' + avail + ' ' + (p.unit || '') + ' hai — is se zyada cart mein nahi daal sakte.';
      return;
    }
    addQtyToCart(p.id, n);
    close();
  });
  input.focus();
  input.select();
}

/* ---------- v2.3.0 P3-4: runtime price edit ----------
 * Cart line ki price par tap karein to ye dialog khulta hai — nayi
 * Rs price SIRF is sale ke liye (line.unitPrice). Item ki master
 * price KABHI nahi badalti. Nayi price master ke barabar ho to edit
 * khatam (marker hat jata hai). Negative / ghalat rate par Roman
 * Urdu inline error — dialog band nahi hota. */
function openPriceDialog(ln) {
  const p = productById(ln.productId);
  if (!p) return;
  const old = document.getElementById('pos-price-overlay');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  const cur = lineUnitPrice(ln);
  const overlay = el('<div class="confirm-overlay" id="pos-price-overlay"><div class="confirm-box"><h3>Rate Badlein — ' + esc(p.name) + '</h3><p class="muted">Naya rate sirf is sale ke liye hoga — item ki asal price nahi badlegi. (Asal rate: ' + moneyOrDash(p.price) + ')</p><input class="input" id="pos-price-input" type="number" min="0" step="any" value="' + cur + '"><p class="pos-dialog-err" id="pos-price-err"></p><div class="confirm-actions"><button type="button" class="btn" id="pos-price-cancel">Cancel</button><button type="button" class="btn btn-primary" id="pos-price-save">Save</button></div></div></div>');
  document.body.appendChild(overlay);
  const input = overlay.querySelector('#pos-price-input');
  const errEl = overlay.querySelector('#pos-price-err');
  const close = function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); };
  overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  overlay.querySelector('#pos-price-cancel').addEventListener('click', close);
  overlay.querySelector('#pos-price-save').addEventListener('click', function () {
    const raw = String(input.value || '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0) {
      errEl.textContent = 'Durust rate likhein — 0 ya is se zyada (masalan 550). Negative rate nahi chalega.';
      return;
    }
    if (p.price != null && n === Number(p.price)) delete ln.unitPrice;
    else ln.unitPrice = n;
    close();
    drawCart();
  });
  input.focus();
  input.select();
}

/* ---------- v2.3.0 P3-6: swipe-to-remove (cart lines) ----------
 * Touch drag YA mouse drag — line ko left khenchne par wo slide
 * hoti hai aur peeche "Hataein" hint dikhta hai; threshold (80px)
 * se zyada khench kar chhor dein to line hat jati hai, warna wapas
 * aa jati hai. +/- aur × buttons bilkul waisi hi rehte hain. */
var swipeState = null;      // {key, startX, dx, moved}
var swipeSuppressClick = false;
function attachSwipeToRemove(swipeWrap, innerRow, key) {
  if (!swipeWrap || !innerRow) return;
  swipeWrap.addEventListener('pointerdown', function (e) {
    if (e.button != null && e.button !== 0) return;
    // v2.3.0 (Worker F, Launch 7 se pakda gaya bug): pointerdown kisi
    // button/input par ho (price, +/-, ×) to swipe tracking shuru hi
    // na karein — warna setPointerCapture click ko wrap par le jata
    // hai aur button ka click handler kabhi nahi chalta (real mouse
    // click se price dialog khulta hi nahi tha; el.click() se khulta
    // tha). Row ki khaali jagah se drag ab bhi swipe karta hai.
    if (e.target && e.target.closest && e.target.closest('button, input, select, textarea, a')) return;
    swipeState = { key: key, startX: e.clientX, dx: 0, moved: false };
    // Drag row se bahar khatam ho to bhi pointerup yahin aaye.
    try { if (e.pointerId != null) swipeWrap.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });
  swipeWrap.addEventListener('pointermove', function (e) {
    if (!swipeState || swipeState.key !== key) return;
    const dx = e.clientX - swipeState.startX;
    if (dx < 0) {
      if (Math.abs(dx) > 10) swipeState.moved = true;
      swipeState.dx = dx;
      innerRow.style.transform = 'translateX(' + dx + 'px)';
      swipeWrap.classList.toggle('swiping', Math.abs(dx) > 10);
    } else if (swipeState.moved) {
      swipeState.dx = 0;
      innerRow.style.transform = '';
      swipeWrap.classList.remove('swiping');
    }
  });
  function swipeEnd() {
    if (!swipeState || swipeState.key !== key) return;
    const dx = swipeState.dx;
    const wasSwipe = swipeState.moved;
    swipeState = null;
    innerRow.style.transform = '';
    swipeWrap.classList.remove('swiping');
    if (wasSwipe && dx <= -80) {
      swipeSuppressClick = true;
      setTimeout(function () { swipeSuppressClick = false; }, 300);
      removeCartLine(key);
    }
  }
  swipeWrap.addEventListener('pointerup', swipeEnd);
  swipeWrap.addEventListener('pointercancel', swipeEnd);
  swipeWrap.addEventListener('pointerleave', function () {
    if (swipeState && swipeState.key === key && !swipeState.moved) swipeState = null;
  });
  // Swipe ke baad aane wala click usi drag ka hissa hai — use rokein
  // taake +/- ya × ghalti se na dab jaye.
  swipeWrap.addEventListener('click', function (e) {
    if (swipeSuppressClick) { e.stopPropagation(); e.preventDefault(); }
  }, true);
}

/* ---------- v2.3.0 P3-1: confirmation bill ----------
 * Sale mukammal hone se pehle poora bill preview (lines, subtotal,
 * discount, delivery, service, total, payment, waiter/rider).
 * Confirm = sale waisi hi mukammal hoti hai jaisi aaj hoti hai;
 * Back = overlay band, cart bilkul waisa hi rehta hai. */
function openConfirmBill() {
  const old = document.getElementById('pos-confirm-overlay');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  const t = cartTotals();
  const typeLabel = P.orderType === 'dine_in' ? 'Dine-in' + (P.tableNo != null ? ' — Table ' + P.tableNo : '')
    : P.orderType === 'delivery' ? 'Online Delivery'
    : P.orderType === 'roadside' ? 'Road Side' : 'Take Away';
  const rows = P.cart.map((ln) => {
    const p = productById(ln.productId);
    if (!p) return '';
    const up = lineUnitPrice(ln);
    return '<tr><td>' + esc(p.name) + (lineIsEdited(ln) ? ' <span class="pos-edited-tag">(rate badla gaya)</span>' : '') + '</td><td>' + ln.qty + ' × ' + money(up) + '</td><td class="r-right">' + money(up * (Number(ln.qty) || 0)) + '</td></tr>';
  }).join('');
  const personLine = P.orderType === 'dine_in' && P.waiterName
    ? '<div>Waiter: <b>' + esc(P.waiterName) + '</b></div>'
    : isDeliveryType() && P.riderName
    ? '<div>Rider: <b>' + esc(P.riderName) + '</b></div>' : '';
  const overlay = el('<div class="confirm-overlay" id="pos-confirm-overlay"><div class="confirm-box pos-confirm-box"><h3>Bill Confirm Karein</h3>' +
    '<p class="muted">Order: <b>' + esc(typeLabel) + '</b> · ' + esc(locName()) + '</p>' + personLine +
    '<div class="table-wrap"><table><thead><tr><th>Item</th><th>Qty × Rate</th><th class="r-right">Total</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<div class="table-wrap"><table><tbody>' +
    '<tr><td>Subtotal</td><td class="r-right">' + money(t.subtotal) + '</td></tr>' +
    '<tr><td>Discount</td><td class="r-right">− ' + money(t.discount) + '</td></tr>' +
    '<tr><td>Delivery</td><td class="r-right">' + money(t.delivery) + '</td></tr>' +
    '<tr><td>' + esc(serviceChargeLabel()) + '</td><td class="r-right">' + money(t.service) + '</td></tr>' +
    '<tr><td><b>TOTAL</b></td><td class="r-right"><b>' + money(t.total) + '</b></td></tr>' +
    '<tr><td>Payment</td><td class="r-right"><b>' + esc(P.payment) + '</b></td></tr>' +
    '</tbody></table></div>' +
    '<div class="confirm-actions"><button type="button" class="btn" id="pos-confirm-back">Wapas (Back)</button><button type="button" class="btn btn-primary" id="pos-confirm-ok">Confirm — Sale Mukammal Karein</button></div></div></div>');
  document.body.appendChild(overlay);
  overlay.querySelector('#pos-confirm-back').addEventListener('click', function () {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  });
  overlay.querySelector('#pos-confirm-ok').addEventListener('click', function () {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    doCompleteSale();
  });
}

/* ---------- v2.2.0 P2-6: incremental KOT numbering ---------- */
/* Cart ki shakal (signature) — DB.kotSignature, freeze §4.8. */
function cartSignature(lines) {
  try {
    if (DB.kotSignature) return DB.kotSignature(lines);
  } catch (e) { /* fall through */ }
  return (lines || []).map((l) => String(l.itemId != null ? l.itemId : l.productId) + ':' + String(Number(l.qty != null ? l.qty : l.quantity) || 0)).sort().join('|');
}
/* Agla order number (is shift mein) — KOT preview ke liye base. */
function nextOrderNo() {
  const shift = openShift();
  if (!shift) return null;
  const maxNo = (S().sales || [])
    .filter((s) => String(s.shiftId) === String(shift.id))
    .reduce((m, s) => Math.max(m, Number(s.orderNo) || 0), 0);
  return maxNo + 1;
}
/* KOT number ka READ-ONLY preview — DB.nextKotNo ka rule, baghair
 * likhe: wahi base + wahi signature = wahi number; signature badli =
 * agla number (base + count); base badla = dobara base se. Sirf
 * dikhane ke liye — asli number completeSale par nextKotNo se banta
 * hai (wahan settings.kotSeq persist hota hai). */
function previewKotNo(tableNo, baseNo, signature) {
  try {
    const map = (S().settings && S().settings.kotSeq) || {};
    const cur = map[String(tableNo)];
    if (cur && cur.base === baseNo) {
      if (cur.signature === signature) return baseNo + cur.count - 1;
      return baseNo + cur.count;
    }
    return baseNo;
  } catch (e) { return baseNo; }
}

/* ---------- v2.2.0 P2-3: repeat customer (Khata) phone lookup ---------- */
/* Phone se Khata customer dhoondein — 7 se kam digits par kuch nahi
 * (web onDlvPhoneChange jaisa). Mile to naam + hint wapas. */
function lookupKhataByPhone(phone) {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (digits.length < 7) return null;
  try {
    if (!DB.findKhataCustomerByPhone) return null;
    const res = DB.findKhataCustomerByPhone(phone);
    return (res && res.ok && res.customer) ? res.customer : null;
  } catch (e) { return null; }
}

/* ---------- render ---------- */
function renderPos(container) {
  containerEl = container;
  container.innerHTML = '';
  const wrap = el('<div class="pos-wrap"></div>');
  wrap.appendChild(el('<div class="screen-head"><h1>Counter Sale</h1></div>'));
  wrap.appendChild(el('<p class="pos-sub">Counter sale — item chunein, cart banayein, payment lein. Location: <b>' + esc(locName()) + '</b></p>'));
  wrap.appendChild(el('<div id="pos-shift"></div>'));
  wrap.appendChild(el('<div id="pos-types"></div>'));
  wrap.appendChild(el('<div id="pos-tables"></div>'));
  const main = el('<div class="pos-main"></div>');
  main.appendChild(el('<div id="pos-menu"></div>'));
  main.appendChild(el('<div id="pos-cart"></div>'));
  wrap.appendChild(main);
  wrap.appendChild(el('<div id="pos-held"></div>'));
  container.appendChild(wrap);
  drawShift();
  drawTypes();
  drawTables();
  drawMenu();
  drawCart();
  drawHeld();
}

/* Shift banner + gate. No open shift = banner + Start Shift button
 * (App.go('shifts') — Worker I wires the route) and the Complete
 * Sale button is blocked in completeSale() with a Roman Urdu notice. */
function drawShift() {
  const host = containerEl && containerEl.querySelector('#pos-shift');
  if (!host) return;
  host.innerHTML = '';
  const shift = openShift();
  if (shift) {
    const bar = el('<div class="pos-banner pos-banner-ok">Shift chal rahi hai — Cashier: <b>' + esc(shift.cashierName || '') + '</b> · Opening: <b>' + money(shift.openingBalance) + '</b> · Started: ' + esc(fmtTime(shift.startedAt)) + ' <button type="button" class="btn btn-sm" id="pos-shift-view">Shift Dekhein</button></div>');
    bar.querySelector('#pos-shift-view').addEventListener('click', () => window.App.go('shifts'));
    host.appendChild(bar);
  } else {
    const bar = el('<div class="pos-banner pos-banner-warn">Koi shift open nahi hai — pehle shift start karein, warna sale nahi ho sakti. <button type="button" class="btn btn-sm btn-primary" id="pos-shift-start">Start Shift</button></div>');
    bar.querySelector('#pos-shift-start').addEventListener('click', () => window.App.go('shifts'));
    host.appendChild(bar);
  }
}

var ORDER_TYPES = [
  { id: 'takeaway', label: 'Take Away', sub: 'Le jane wala' },
  { id: 'dine_in', label: 'Dine-in', sub: 'Tables' },
  { id: 'delivery', label: 'Online Delivery', sub: 'Delivery' },
  { id: 'roadside', label: 'Road Side', sub: 'Road side' },
];
function drawTypes() {
  const host = containerEl && containerEl.querySelector('#pos-types');
  if (!host) return;
  host.innerHTML = '';
  const row = el('<div class="pos-type-row"></div>');
  ORDER_TYPES.forEach((t) => {
    const b = el('<button type="button" class="pos-type-btn' + (P.orderType === t.id ? ' active' : '') + '">' + esc(t.label) + '<span>' + esc(t.sub) + '</span></button>');
    b.addEventListener('click', () => {
      P.orderType = t.id;
      if (t.id !== 'dine_in') P.tableNo = null;
      drawTypes(); drawTables(); drawCart();
    });
    row.appendChild(b);
  });
  const heldBtn = el('<button type="button" class="pos-type-btn">Hold Orders<span>Ruke hue orders</span></button>');
  heldBtn.addEventListener('click', () => {
    const h = containerEl.querySelector('#pos-held');
    if (h) h.scrollIntoView({ behavior: 'smooth', block: 'start' });
    drawHeld();
  });
  row.appendChild(heldBtn);
  host.appendChild(row);
}

/* Dine-in table picker — DB.listTables() se (v2.3.0 P3-2, Worker F).
 * Busy = an active held dine-in order sits on the table
 * (DB.tableStatus) — busy table par click karne se us ka held order
 * resume hota hai. Cart mein pehle se items hon to resumeHeld pehle
 * maujooda confirm dialog se poochta hai (X2 — doosri busy table ka
 * order cart ko khamoshi se overwrite nahi karta). Renamed/added
 * tables yahin se dikhte hain; max 15 (DB.MAX_TABLES).
 * WIRING (Worker F decision): "Tables Manage karein" button tables.js
 * khud MutationObserver se lagata hai (pos.js se koi button nahi) —
 * drawTables() har render par #pos-tables ka innerHTML dobara banata
 * hai, is liye load-time append mit jata; observer hi sahi jagah hai
 * aur data-tm-manage guard se duplicate kabhi nahi banta. */
function drawTables() {
  const host = containerEl && containerEl.querySelector('#pos-tables');
  if (!host) return;
  host.innerHTML = '';
  if (P.orderType !== 'dine_in') return;
  const wrap = el('<div class="pos-tables"><h3>Table chunein</h3><div class="pos-table-grid"></div></div>');
  const grid = wrap.querySelector('.pos-table-grid');
  let tables = [];
  try { tables = (DB.listTables ? DB.listTables() : []) || []; } catch (e) { tables = []; }
  if (tables.length === 0) tables = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ id: n, name: 'Table ' + n }));
  tables.forEach((t) => {
    const id = t.id;
    const name = t.name || ('Table ' + id);
    let st = { busy: false, since: null, heldOrderId: null };
    try { if (DB.tableStatus) st = DB.tableStatus(id); } catch (e) { /* table free */ }
    const b = el('<button type="button" class="pos-table-btn' + (P.tableNo === id ? ' active' : '') + (st.busy ? ' busy' : '') + '">' + esc(name) + (st.busy ? '<span>Busy · ' + esc(fmtTime(st.since)) + '</span>' : '<span>Khali</span>') + '</button>');
    b.addEventListener('click', () => {
      if (st.busy && st.heldOrderId != null) { resumeHeld(st.heldOrderId); return; }
      P.tableNo = id;
      drawTables(); drawCart();
    });
    grid.appendChild(b);
  });
  host.appendChild(wrap);
}

/* Menu grid: finished items only, category chips + search.
 * Unpriced items show "rate nahi" and cannot be added. */
function menuItems() {
  const q = String(P.search || '').trim().toLowerCase();
  return (S().products || [])
    .filter((p) => p.type === 'finished' && p.status !== 'inactive')
    .filter((p) => P.category === 'All' || String(p.category || '') === P.category)
    .filter((p) => !q || String(p.name || '').toLowerCase().indexOf(q) !== -1)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}
function drawMenu() {
  const host = containerEl && containerEl.querySelector('#pos-menu');
  if (!host) return;
  host.innerHTML = '';
  const cats = ['All'];
  (S().products || []).forEach((p) => {
    if (p.type === 'finished' && p.category && cats.indexOf(p.category) === -1) cats.push(p.category);
  });
  const bar = el('<div class="pos-menu-bar"></div>');
  const searchIn = el('<input class="input pos-search" type="text" placeholder="Search Item — naam likhein" value="' + esc(P.search) + '">');
  searchIn.addEventListener('input', () => { P.search = searchIn.value; drawGrid(); });
  bar.appendChild(searchIn);
  const chips = el('<div class="pos-chips"></div>');
  cats.forEach((c) => {
    const chip = el('<button type="button" class="pos-chip' + (P.category === c ? ' active' : '') + '">' + esc(c) + '</button>');
    chip.addEventListener('click', () => { P.category = c; drawMenu(); });
    chips.appendChild(chip);
  });
  bar.appendChild(chips);
  host.appendChild(bar);
  const grid = el('<div class="pos-menu-grid" id="pos-grid"></div>');
  host.appendChild(grid);
  drawGrid();
}
function drawGrid() {
  const grid = containerEl && containerEl.querySelector('#pos-grid');
  if (!grid) return;
  grid.innerHTML = '';
  const items = menuItems();
  if (items.length === 0) {
    grid.appendChild(el('<p class="muted">Koi item nahi mila — search ya category badlein.</p>'));
    return;
  }
  items.forEach((p) => {
    const priced = p.price != null;
    const photo = p.image
      ? '<img src="' + esc(p.image) + '" alt="' + esc(p.name) + '" onerror="this.style.display=\'none\'">'
      : '<div class="pos-photo-ph">' + esc(String(p.name || '').slice(0, 12)) + '</div>';
    /* v2.2.0 Q1 (P0): card par stock ki miqdaar NAHI dikhti — stock
     * wali line hata di gayi hai. Sirf naam, unit aur price dikhte
     * hain. Cart-qty badge desktop cards par pehle bhi nahi tha;
     * cart lines, cart +/-, aur stock/sale logic bilkul waisi hi hai. */
    const card = el('<button type="button" class="pos-card' + (priced ? '' : ' unpriced') + '" ' + (priced ? '' : 'disabled') + '>' +
      photo +
      '<span class="pos-card-name">' + esc(p.name) + '</span>' +
      '<span class="pos-card-unit">' + esc(p.unit || '') + '</span>' +
      (priced
        ? '<span class="pos-price">' + money(p.price) + '</span>'
        : '<span class="pos-noprice">rate nahi</span>') +
      '</button>');
    if (priced) {
      /* v2.2.0 Q2: long-press (~900ms, pointer events — mouse/touch
       * dono) par Miqdaar dialog; aam tap/click +1 karta hai. Long-
       * press ke baad aane wala click usi dabao ka hissa hai — use
       * lpFired se roka jata hai taake +1 na ho. */
      card.addEventListener('pointerdown', () => lpStart(p));
      card.addEventListener('pointerup', lpClear);
      card.addEventListener('pointerleave', lpClear);
      card.addEventListener('pointercancel', lpClear);
      card.addEventListener('contextmenu', (e) => e.preventDefault());
      card.addEventListener('click', () => {
        if (lpFired) { lpFired = false; return; }
        addToCart(p.id);
      });
    }
    grid.appendChild(card);
  });
}

/* ---------- cart panel ---------- */
function drawCart() {
  const host = containerEl && containerEl.querySelector('#pos-cart');
  if (!host) return;
  host.innerHTML = '';
  const card = el('<div class="pos-cart"></div>');
  card.appendChild(el('<h2>Cart</h2>'));

  // Cashier picker (Worker F contract — see cashierOptions()).
  const cashiers = cashierOptions();
  const cashRow = el('<div class="pos-cashier"></div>');
  cashRow.appendChild(el('<label>Cashier</label>'));
  const cashSel = el('<select class="input" id="pos-cashier">' +
    '<option value="">' + esc(window.App.user ? window.App.user.name : 'Cashier') + ' (login)</option>' +
    cashiers.map((c) => '<option value="' + esc(c.id) + '"' + (String(P.cashierId) === String(c.id) ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') +
    '</select>');
  cashSel.addEventListener('change', () => { P.cashierId = cashSel.value ? cashSel.value : null; });
  cashRow.appendChild(cashSel);
  card.appendChild(cashRow);

  // v2.3.0 P3-3: waiter / rider picker — dine-in par waiter
  // (Waiter role pehle), delivery / road-side par rider (Rider role
  // pehle). Khali = koi naam nahi (null). Naam bill/KOT par chhapta
  // hai; staff login nahi hain.
  if (P.orderType === 'dine_in' || isDeliveryType()) {
    const isWaiter = P.orderType === 'dine_in';
    const opts = staffOptionsRoleFirst(isWaiter ? 'Waiter' : 'Rider');
    const cur = isWaiter ? P.waiterName : P.riderName;
    const prRow = el('<div class="pos-cashier"></div>');
    prRow.appendChild(el('<label>' + (isWaiter ? 'Waiter' : 'Rider') + '</label>'));
    const prSel = el('<select class="input" id="pos-person">' +
      '<option value="">— ' + (isWaiter ? 'Waiter' : 'Rider') + ' chunein (optional) —</option>' +
      opts.map((o) => '<option value="' + esc(o.name) + '"' + (cur != null && String(cur) === String(o.name) ? ' selected' : '') + '>' + esc(o.name) + ' (' + esc(o.role || '') + ')</option>').join('') +
      '</select>');
    prSel.addEventListener('change', () => {
      const v = prSel.value ? prSel.value : null;
      if (isWaiter) P.waiterName = v; else P.riderName = v;
    });
    prRow.appendChild(prSel);
    card.appendChild(prRow);
  }

  // Order summary line.
  const typeLabel = P.orderType === 'dine_in' ? 'Dine-in' + (P.tableNo != null ? ' — Table ' + P.tableNo : ' — table chunein')
    : P.orderType === 'delivery' ? 'Online Delivery'
    : P.orderType === 'roadside' ? 'Road Side' : 'Take Away';
  card.appendChild(el('<p class="pos-order-line">Order: <b>' + esc(typeLabel) + '</b> · ' + esc(locName()) + '</p>'));

  // v2.2.0 P2-6: dine-in table + cart ho to KOT number ka preview —
  // items barhne par number barhta hai (DB.nextKotNo ka rule).
  if (P.orderType === 'dine_in' && P.tableNo != null && P.cart.length > 0) {
    const baseNo = nextOrderNo();
    if (baseNo != null) {
      const kotNo = previewKotNo(P.tableNo, baseNo, cartSignature(P.cart.map((ln) => ({ itemId: ln.productId, qty: ln.qty }))));
      card.appendChild(el('<p class="pos-kot-line">KOT No: <b>#' + kotNo + '</b> <span class="muted">(is table par items barhne par number barhega)</span></p>'));
    }
  }

  // Cart lines.
  const linesHost = el('<div class="pos-lines"></div>');
  if (P.cart.length === 0) linesHost.appendChild(el('<p class="muted">Cart khali hai — menu se item chunein.</p>'));
  P.cart.forEach((ln) => {
    const p = productById(ln.productId);
    if (!p) return;
    const up = lineUnitPrice(ln);
    const edited = lineIsEdited(ln);
    // P3-6: swipe wrapper — peeche "Hataein" hint, aage line.
    const swipeWrap = el('<div class="pos-line-swipe"><div class="pos-line-swipe-hint">Hataein — chhor dein to line hat jayegi ×</div></div>');
    const row = el('<div class="pos-line' + (edited ? ' pos-line-edited' : '') + '"></div>');
    row.appendChild(el('<span class="pos-line-name">' + esc(p.name) + '<br><small>' + money(up) + ' × ' + ln.qty + ' = <b>' + money(up * ln.qty) + '</b>' + (edited ? ' <span class="pos-edited-tag">(rate badla gaya)</span>' : '') + '</small></span>'));
    // P3-4: price par tap karein to rate-edit dialog khulta hai.
    const priceBtn = el('<button type="button" class="btn btn-sm pos-price-btn" title="Rate badlein">' + money(up) + '</button>');
    priceBtn.addEventListener('click', () => openPriceDialog(ln));
    const minus = el('<button type="button" class="btn btn-sm pos-qty-btn">−</button>');
    minus.addEventListener('click', () => setQtyByKey(ln.key, ln.qty - 1));
    const qty = el('<span class="pos-qty">' + ln.qty + '</span>');
    const plus = el('<button type="button" class="btn btn-sm pos-qty-btn">+</button>');
    plus.addEventListener('click', () => setQtyByKey(ln.key, ln.qty + 1));
    const rm = el('<button type="button" class="btn btn-sm">×</button>');
    rm.addEventListener('click', () => setQtyByKey(ln.key, 0));
    row.appendChild(priceBtn); row.appendChild(minus); row.appendChild(qty); row.appendChild(plus); row.appendChild(rm);
    swipeWrap.appendChild(row);
    attachSwipeToRemove(swipeWrap, row, ln.key);
    linesHost.appendChild(swipeWrap);
  });
  card.appendChild(linesHost);

  // Discount / delivery / note inputs — 'input' only updates P +
  // the totals numbers (no rebuild, so typing never loses focus).
  // v2.2.0 Q3: Rs / % toggle (web P2-13 jaisa) — % par asal Rs raqam
  // sath hisaab ho kar dikhti hai ("= Rs X").
  const discRow = el('<div class="pos-money-row"><label>Discount</label><span class="pos-disc-toggle" role="group" aria-label="Discount ka tareeqa"><button type="button" class="pos-disc-btn' + (P.discountType === 'flat' ? ' active' : '') + '" data-disc-type="flat">Rs</button><button type="button" class="pos-disc-btn' + (P.discountType === 'percent' ? ' active' : '') + '" data-disc-type="percent">%</button></span><input class="input" id="pos-discount" type="number" min="0" step="any" value="' + (P.discountType === 'percent' ? (Number(P.discountPercent) || 0) : (Number(P.discount) || 0)) + '"><span class="pos-disc-eq" id="pos-disc-eq"></span></div>');
  discRow.querySelectorAll('[data-disc-type]').forEach((btn) => btn.addEventListener('click', () => {
    P.discountType = btn.getAttribute('data-disc-type') === 'percent' ? 'percent' : 'flat';
    drawCart();
  }));
  discRow.querySelector('#pos-discount').addEventListener('input', (e) => {
    if (P.discountType === 'percent') P.discountPercent = Math.min(100, Math.max(0, Number(e.target.value) || 0));
    else P.discount = Math.max(0, Number(e.target.value) || 0);
    updateTotals();
  });
  card.appendChild(discRow);
  const delRow = el('<div class="pos-money-row"><label>Delivery Charges (Rs)</label><input class="input" id="pos-delivery" type="number" min="0" step="any" value="' + (Number(P.delivery) || 0) + '"></div>');
  delRow.querySelector('#pos-delivery').addEventListener('input', (e) => { P.delivery = Math.max(0, Number(e.target.value) || 0); updateTotals(); });
  card.appendChild(delRow);
  if (!isDeliveryType()) delRow.style.opacity = '0.55';
  const noteRow = el('<div class="pos-money-row"><label>Note (optional)</label><input class="input" id="pos-note" type="text" placeholder="Customer naam / remarks" value="' + esc(P.note) + '"></div>');
  noteRow.querySelector('#pos-note').addEventListener('input', (e) => { P.note = e.target.value; });
  card.appendChild(noteRow);

  // v2.2.0 P2-3: Delivery / Road Side customer — phone likhte hi
  // Khata customers mein match mile to naam khud bhar jata hai aur
  // "Purana customer" hint dikhta hai. Naam kabhi invent nahi hota;
  // na mile to cashier naam khud likhta hai. (Desktop par delivery-
  // customer table nahi hai — lookup sirf Khata customers mein hai,
  // freeze §4.9.)
  if (isDeliveryType()) {
    const dlvBlock = el('<div class="pos-dlv"></div>');
    dlvBlock.appendChild(el('<label>Delivery Customer</label>'));
    const dlvPhoneIn = el('<input class="input" id="pos-dlv-phone" type="tel" placeholder="Customer phone — masalan 0336-8347648" value="' + esc(P.dlvPhone) + '">');
    const dlvNameIn = el('<input class="input" id="pos-dlv-name" type="text" placeholder="Customer naam" value="' + esc(P.dlvName) + '">');
    const dlvHint = el('<p class="pos-dlv-hint" id="pos-dlv-hint"></p>');
    const dlvLookup = (fillName) => {
      const hit = lookupKhataByPhone(dlvPhoneIn.value);
      if (hit) {
        if (fillName) { P.dlvName = hit.name || ''; dlvNameIn.value = P.dlvName; }
        dlvHint.textContent = 'Purana customer — ' + hit.name + ' (Khata) — naam khud bhar gaya.';
      } else {
        dlvHint.textContent = '';
      }
    };
    dlvPhoneIn.addEventListener('input', () => { P.dlvPhone = dlvPhoneIn.value; dlvLookup(true); });
    dlvNameIn.addEventListener('input', () => { P.dlvName = dlvNameIn.value; });
    dlvBlock.appendChild(dlvPhoneIn);
    dlvBlock.appendChild(dlvNameIn);
    dlvBlock.appendChild(dlvHint);
    card.appendChild(dlvBlock);
    // Dobara render par (masalan payment badalne se) pehle se likha
    // phone ho to hint wapas dikhao — naam haath se badla ho to use
    // overwrite na karo.
    if (P.dlvPhone) dlvLookup(false);
  }

  // Totals (ids so updateTotals() can refresh numbers only).
  const totals = el('<div class="pos-totals">' +
    '<div><span>Subtotal</span><b id="pos-t-subtotal"></b></div>' +
    '<div><span id="pos-t-discount-label">Discount</span><b id="pos-t-discount"></b></div>' +
    '<div><span>Delivery</span><b id="pos-t-delivery"></b></div>' +
    '<div><span>' + esc(serviceChargeLabel()) + '</span><b id="pos-t-service"></b></div>' +
    '<div class="pos-total"><span>TOTAL</span><b id="pos-t-total"></b></div>' +
    '</div>');
  card.appendChild(totals);

  // Payment picker.
  const payHost = el('<div class="pos-pay"></div>');
  payHost.appendChild(el('<label>Payment</label>'));
  const payRow = el('<div class="pos-pay-row"></div>');
  ['Cash', 'JazzCash', 'Easypaisa', 'Card', 'Bank', 'Khata'].forEach((m) => {
    const b = el('<button type="button" class="pos-pay-btn' + (P.payment === m ? ' active' : '') + '">' + esc(m) + '</button>');
    b.addEventListener('click', () => { P.payment = m; drawCart(); });
    payRow.appendChild(b);
  });
  payHost.appendChild(payRow);
  card.appendChild(payHost);

  // Khata customer picker (only for Khata payment).
  if (P.payment === 'Khata') card.appendChild(khataPickerEl());

  // v2.2.0 P2-2: per-order "Save KOT No Print" toggle — ON ho to KOT
  // save hoga, print nahi hoga (sale/held order par flag jata hai;
  // KOT list se baad mein print ho sakta hai).
  const noPrintRow = el('<label class="pos-check-row"><input type="checkbox" id="pos-kot-noprint"' + (P.saveKotNoPrint ? ' checked' : '') + '> KOT save karein — print na ho (Save KOT No Print)</label>');
  noPrintRow.querySelector('#pos-kot-noprint').addEventListener('change', (e) => { P.saveKotNoPrint = !!e.target.checked; });
  card.appendChild(noPrintRow);

  // Actions.
  const shift = openShift();
  const actions = el('<div class="pos-actions"></div>');
  const completeBtn = el('<button type="button" class="btn btn-primary btn-block" id="pos-complete">Complete Sale — ' + esc(P.payment) + '</button>');
  completeBtn.disabled = !shift || P.cart.length === 0;
  completeBtn.addEventListener('click', completeSale);
  actions.appendChild(completeBtn);
  const holdBtn = el('<button type="button" class="btn btn-block" id="pos-hold">Hold Order</button>');
  holdBtn.disabled = P.cart.length === 0;
  holdBtn.addEventListener('click', holdCurrentCart);
  actions.appendChild(holdBtn);
  const kotRow = el('<div class="pos-kot-row"></div>');
  const kotBtn = el('<button type="button" class="btn btn-sm" id="pos-kot">Print KOT</button>');
  kotBtn.addEventListener('click', () => {
    if (P.lastSaleId == null) { notify('Issue — Abhi tak koi KOT nahi bana — pehle sale complete karein', 'error'); return; }
    printKotForSale(P.lastSaleId);
  });
  const lastKotBtn = el('<button type="button" class="btn btn-sm" id="pos-kot-last">Print Last KOT</button>');
  lastKotBtn.addEventListener('click', printLastKot);
  kotRow.appendChild(kotBtn); kotRow.appendChild(lastKotBtn);
  actions.appendChild(kotRow);
  const clearBtn = el('<button type="button" class="btn btn-ghost btn-sm" id="pos-clear">Cart Clear Karein</button>');
  clearBtn.addEventListener('click', () => clearCart(true));
  actions.appendChild(clearBtn);
  card.appendChild(actions);

  host.appendChild(card);
  updateTotals();
}
function updateTotals() {
  if (!containerEl) return;
  const t = cartTotals();
  const set = (id, v) => { const n = containerEl.querySelector(id); if (n) n.textContent = v; };
  set('#pos-t-subtotal', money(t.subtotal));
  set('#pos-t-discount', '− ' + money(t.discount));
  // v2.2.0 Q3: % mode par label mein % aur input ke sath "= Rs X".
  set('#pos-t-discount-label', P.discountType === 'percent' ? 'Discount (' + (Number(P.discountPercent) || 0) + '%)' : 'Discount');
  set('#pos-disc-eq', (P.discountType === 'percent' && t.discount > 0) ? '= ' + money(t.discount) : '');
  set('#pos-t-delivery', money(t.delivery));
  set('#pos-t-service', money(t.service));
  set('#pos-t-total', money(t.total));
  const completeBtn = containerEl.querySelector('#pos-complete');
  if (completeBtn) {
    completeBtn.disabled = !openShift() || P.cart.length === 0;
    completeBtn.textContent = 'Complete Sale — ' + P.payment + ' · ' + money(t.total);
  }
  const holdBtn = containerEl.querySelector('#pos-hold');
  if (holdBtn) holdBtn.disabled = P.cart.length === 0;
}

/* Khata customer picker + inline new-customer form. Uses only the
 * frozen DB khata functions (addKhataCustomer / khataBalance).
 * Khata management itself (ledger, payments) is Worker D's khata.js. */
function khataPickerEl() {
  const host = el('<div class="pos-khata"></div>');
  const customers = S().khataCustomers || [];
  host.appendChild(el('<label>Khata Customer — chunein</label>'));
  const sel = el('<select class="input" id="pos-khata-cust">' +
    '<option value="">— Customer chunein —</option>' +
    customers.map((c) => '<option value="' + esc(c.id) + '"' + (String(P.khataCustomerId) === String(c.id) ? ' selected' : '') + '>' + esc(c.name) + (c.phone ? ' (' + esc(c.phone) + ')' : '') + '</option>').join('') +
    '</select>');
  sel.addEventListener('change', () => { P.khataCustomerId = sel.value ? sel.value : null; drawCart(); });
  host.appendChild(sel);
  if (P.khataCustomerId != null) {
    const c = customers.find((x) => String(x.id) === String(P.khataCustomerId));
    if (c) {
      let bal = null;
      try { bal = DB.khataBalance ? DB.khataBalance(c.id) : null; } catch (e) { bal = null; }
      host.appendChild(el('<p class="pos-khata-bal">' + esc(c.name) + ' ka baqaya balance: <b>' + (bal == null ? '—' : money(bal)) + '</b> (is sale ke baad update hoga)</p>'));
    }
  }
  // Inline new customer (name required — DB rejects an empty name).
  const addRow = el('<div class="pos-khata-add"></div>');
  const nameIn = el('<input class="input" type="text" placeholder="Naya customer naam">');
  const phoneIn = el('<input class="input" type="text" placeholder="Phone (optional)">');
  // v2.2.0 P2-3: phone likhte hi Khata mein match mile to hint —
  // duplicate customer banane se pehle batata hai ke ye number
  // pehle se maujood hai.
  const phoneHint = el('<p class="pos-dlv-hint" id="pos-khata-phone-hint"></p>');
  phoneIn.addEventListener('change', () => {
    const hit = lookupKhataByPhone(phoneIn.value);
    phoneHint.textContent = hit
      ? 'Purana customer — ' + hit.name + ' (Khata) — ye number pehle se maujood hai, upar se chunein.'
      : '';
  });
  const addBtn = el('<button type="button" class="btn btn-sm">+ New Customer</button>');
  addBtn.addEventListener('click', () => {
    const res = DB.addKhataCustomer ? DB.addKhataCustomer({ name: nameIn.value, phone: phoneIn.value }) : { ok: false, message: 'Khata abhi tayyar nahi hai.' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Customer nahi ban saka'), 'error'); return; }
    window.App.save();
    P.khataCustomerId = res.customer.id;
    notify('Ho Gaya ✓ — Khata customer ban gaya: ' + res.customer.name, 'success');
    drawCart();
  });
  addRow.appendChild(nameIn); addRow.appendChild(phoneIn); addRow.appendChild(addBtn);
  host.appendChild(addRow);
  host.appendChild(phoneHint);
  host.appendChild(el('<p class="muted">Khata sale ka baqaya (total − paid) customer ke balance mein jayega — amountPaid 0 hota hai.</p>'));
  return host;
}

/* ---------- complete sale ---------- */
/* P3-1: confirmationBill ON (default) ho to pehle confirmation bill
 * dikhao — Confirm par doCompleteSale(), Back par cart waisa hi. OFF
 * ho to sale foran waisi hi mukammal hoti hai jaisi aaj hoti hai. */
function completeSale() {
  const shift = openShift();
  if (!shift) { notify('Issue — Pehle shift start karein — bina shift ke sale nahi ho sakti.', 'error'); return; }
  if (P.cart.length === 0) { notify('Issue — Pehle cart mein kam az kam aik item add karein.', 'error'); return; }
  if (P.orderType === 'dine_in' && P.tableNo == null) { notify('Issue — Dine-in ke liye pehle table chunein.', 'error'); return; }
  if (P.payment === 'Khata' && P.khataCustomerId == null) { notify('Issue — Khata sale ke liye pehle customer chunein.', 'error'); return; }
  if (confirmationBillOn()) { openConfirmBill(); return; }
  doCompleteSale();
}
function doCompleteSale() {
  const shift = openShift();
  if (!shift) { notify('Issue — Pehle shift start karein — bina shift ke sale nahi ho sakti.', 'error'); return; }
  if (P.cart.length === 0) { notify('Issue — Pehle cart mein kam az kam aik item add karein.', 'error'); return; }
  if (P.orderType === 'dine_in' && P.tableNo == null) { notify('Issue — Dine-in ke liye pehle table chunein.', 'error'); return; }
  if (P.payment === 'Khata' && P.khataCustomerId == null) { notify('Issue — Khata sale ke liye pehle customer chunein.', 'error'); return; }
  const t = cartTotals();
  // FRESH clientRef per attempt (freeze dedupe pattern) — a retry
  // after a rejection gets a new ref; a double-click with the same
  // ref returns the original sale, never a second stock cut.
  const res = DB.createSale({
    lines: P.cart.map((ln) => {
      const o = { productId: ln.productId, qty: ln.qty };
      // P3-4: edited price sirf is sale ke liye jata hai (DB stamp
      // karta hai); unedited line par master price lagti hai.
      if (ln.unitPrice != null) o.unitPrice = ln.unitPrice;
      return o;
    }),
    waiterName: P.orderType === 'dine_in' ? P.waiterName : null,   // v2.3.0 P3-3
    riderName: isDeliveryType() ? P.riderName : null,               // v2.3.0 P3-3
    orderType: dbOrderType(),
    tableNo: P.orderType === 'dine_in' ? P.tableNo : null,
    branchId: locBranchId(),
    paymentMethod: P.payment,
    customerId: P.payment === 'Khata' ? P.khataCustomerId : null,
    discount: t.discount,
    discountType: P.discountType,               // v2.2.0 Q3
    discountPercent: t.discountPercent,          // v2.2.0 Q3 (flat par null)
    saveKotNoPrint: P.saveKotNoPrint,            // v2.2.0 P2-2
    deliveryCharges: t.delivery,
    serviceCharge: t.service,
    amountPaid: P.payment === 'Khata' ? 0 : t.total,
    clientRef: freshClientRef(),
    shiftId: shift.id,
    cashierId: P.cashierId,
    cashierName: cashierName(),
    note: orderNote(),
    recordedBy: window.App.user ? window.App.user.name : '',
    occurredAt: new Date().toISOString()
  });
  if (!res.ok) {
    // DB rejection — Roman Urdu error as-is; cart stays so the
    // user can fix it (e.g. stock kam hai, rate nahi hai).
    notify('Issue — ' + (res.message || 'Sale nahi ho saki'), 'error');
    return;
  }
  window.App.save();
  P.lastSaleId = res.sale.id;
  // v2.2.0 P2-6: dine-in sale par KOT number fix karein — base = is
  // sale ka orderNo, signature = cart ki shakal. nextKotNo wahi
  // base + wahi signature par wahi number deta hai (re-print par
  // number nahi badalta); cart badla ho to agla number milta hai.
  // settings.kotSeq persist hota hai, is liye dobara save karein.
  P.lastKotNo = null;
  if (P.orderType === 'dine_in' && P.tableNo != null) {
    try {
      if (DB.nextKotNo) {
        const sig = cartSignature(P.cart.map((ln) => ({ itemId: ln.productId, qty: ln.qty })));
        const kr = DB.nextKotNo(P.tableNo, res.sale.orderNo, sig);
        if (kr && kr.ok) { P.lastKotNo = kr.kotNo; window.App.save(); }
      }
    } catch (e) { P.lastKotNo = null; }
  }
  const billNo = res.billNo || (window.App.saleBillNo ? window.App.saleBillNo(res.sale) : ('SL-' + res.sale.saleNo));
  notify('Ho Gaya ✓ — Sale ' + billNo + ' ho gayi — ' + money(res.sale.total) + (P.lastKotNo != null ? ' · KOT No: #' + P.lastKotNo : '') + (P.saveKotNoPrint ? ' · KOT save ho gaya — print nahi hua' : ''), 'success');
  // Clear the cart, keep the order type for the next customer.
  P.cart = []; P.discount = 0; P.discountPercent = 0; P.saveKotNoPrint = false;
  P.dlvPhone = ''; P.dlvName = '';
  P.delivery = 0; P.note = ''; P.tableNo = null;
  P.waiterName = null; P.riderName = null;
  P.khataCustomerId = null;
  drawShift(); drawTypes(); drawTables(); drawCart(); drawHeld(); drawGrid();
  // Show the bill at once (sale object from createSale — no fetch).
  if (window.Screens && window.Screens.SaleBill && typeof window.Screens.SaleBill.showBill === 'function') {
    window.Screens.SaleBill.showBill(res.sale);
  } else if (window.App.showSaleBill) {
    window.App.showSaleBill(res.sale);
  }
}

/* ---------- hold / resume ---------- */
function holdCurrentCart() {
  if (P.cart.length === 0) { notify('Issue — Pehle cart mein kam az kam aik item add karein.', 'error'); return; }
  const res = DB.holdOrder({
    orderType: dbOrderType(),
    tableNo: P.orderType === 'dine_in' ? P.tableNo : null,
    branchId: locBranchId(),
    lines: P.cart.map((ln) => {
      const o = { itemId: ln.productId, qty: ln.qty };
      if (ln.unitPrice != null) o.unitPrice = ln.unitPrice;   // v2.3.0 P3-4
      return o;
    }),
    waiterName: P.orderType === 'dine_in' ? P.waiterName : null,   // v2.3.0 P3-3
    riderName: isDeliveryType() ? P.riderName : null,               // v2.3.0 P3-3
    saveKotNoPrint: P.saveKotNoPrint,   // v2.2.0 P2-2
    note: orderNote(),
    recordedBy: window.App.user ? window.App.user.name : ''
  });
  if (!res.ok) { notify('Issue — ' + (res.message || 'Hold nahi ho saka'), 'error'); return; }
  window.App.save();
  // X2: dine-in table par pehle se held order tha to nayi lines usi
  // mein merge hui hain — naya order nahi bana.
  if (res.merged) notify('Ho Gaya ✓ — Table order mein merge ho gaya', 'success');
  else notify('Ho Gaya ✓ — Order hold ho gaya — baad mein Hold Orders se wapas laein', 'success');
  clearCart(false);
  drawHeld();
}
function resumeHeld(heldId) {
  if (P.cart.length > 0) {
    // Cart already has items — resume replaces it, so confirm first.
    window.App.confirmDialog('Hold Order Resume Karein?', 'Maujooda cart hat jayega aur hold order ka cart aa jayega.').then((ok) => {
      if (ok) doResumeHeld(heldId);
    });
    return;
  }
  doResumeHeld(heldId);
}
function doResumeHeld(heldId) {
  const res = DB.resumeHoldOrder ? DB.resumeHoldOrder(heldId) : { ok: false, message: 'Hold order nahi mila.' };
  if (!res.ok) { notify('Issue — ' + (res.message || 'Hold order nahi mila'), 'error'); return; }
  const cart = res.cart;
  // Resume uses CURRENT prices — an unpriced line cannot be sold.
  // Edited-price wali line apni stored unitPrice ke sath wapas aati
  // hai (P3-4); unedited line current price par chalti hai.
  const skipped = [];
  P.cart = [];
  (cart.lines || []).forEach((l) => {
    if (l.unitPrice == null) { skipped.push(l.name); return; }
    const p = productById(l.itemId);
    const edited = p && p.price != null ? Number(l.unitPrice) !== Number(p.price) : true;
    P.cart.push(newCartLine(l.itemId, l.quantity, edited ? Number(l.unitPrice) : null));
  });
  // v2.3.0 P3-3: held order ka waiter/rider wapas.
  P.waiterName = cart.waiterName != null ? cart.waiterName : null;
  P.riderName = cart.riderName != null ? cart.riderName : null;
  P.orderType = cart.orderType === 'dine_in' ? 'dine_in' : (String(cart.note || '').indexOf('Road Side') !== -1 ? 'roadside' : (cart.orderType === 'delivery' ? 'delivery' : 'takeaway'));
  P.tableNo = cart.tableNo;
  P.note = String(cart.note || '').replace(/^Road Side( — )?/, '');
  P.discount = 0; P.delivery = 0;
  P.discountPercent = 0;
  P.saveKotNoPrint = !!cart.saveKotNoPrint;   // v2.2.0 P2-2: hold ka flag wapas
  const del = DB.deleteHoldOrder ? DB.deleteHoldOrder(heldId) : { ok: true };
  if (del.ok) window.App.save();
  if (skipped.length > 0) notify('Ho Gaya ✓ — Hold order wapas aa gaya — ' + skipped.join(', ') + ' ka rate nahi hai, is liye wo line nahi aayi', 'success');
  else notify('Ho Gaya ✓ — Hold order wapas aa gaya', 'success');
  drawTypes(); drawTables(); drawCart(); drawHeld(); drawGrid();
}
function drawHeld() {
  const host = containerEl && containerEl.querySelector('#pos-held');
  if (!host) return;
  host.innerHTML = '';
  const held = (S().heldOrders || []).slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const card = el('<div class="card pos-held-card"><h2>Hold Orders</h2></div>');
  if (held.length === 0) {
    card.appendChild(el('<p class="muted">Koi hold order nahi hai — cart se "Hold Order" dabayein to order yahan aayega.</p>'));
  } else {
    const rows = held.map((h) => {
      let lines = [];
      try { lines = JSON.parse(h.linesJson || '[]'); } catch (e) { lines = []; }
      const items = lines.map((l) => {
        const p = productById(l.itemId);
        return esc(p ? p.name : ('Item ' + l.itemId)) + ' × ' + l.quantity;
      }).join(', ');
      const typeLabel = h.orderType === 'dine_in' ? 'Dine-in' + (h.tableNo != null ? ' — Table ' + h.tableNo : '')
        : String(h.note || '').indexOf('Road Side') !== -1 ? 'Road Side'
        : h.orderType === 'delivery' ? 'Online Delivery' : 'Take Away';
      return '<tr><td><b>' + esc(typeLabel) + '</b></td><td>' + items + '</td><td>' + esc(h.recordedBy || '') + '</td><td class="muted">' + esc(fmtTime(h.createdAt)) + '</td>' +
        '<td><button type="button" class="btn btn-sm btn-primary" data-resume="' + esc(h.id) + '">Resume</button> ' +
        '<button type="button" class="btn btn-sm" data-kotnp="' + esc(h.id) + '">' + (h.saveKotNoPrint ? 'No Print: ON' : 'No Print: OFF') + '</button> ' +
        '<button type="button" class="btn btn-sm" data-delheld="' + esc(h.id) + '">Hataein</button></td></tr>';
    }).join('');
    card.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Type</th><th>Items</th><th>By</th><th>Time</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'));
    card.querySelectorAll('button[data-resume]').forEach((btn) => btn.addEventListener('click', () => resumeHeld(btn.getAttribute('data-resume'))));
    // v2.2.0 P2-2: held order par "Save KOT No Print" flag badlein.
    card.querySelectorAll('button[data-kotnp]').forEach((btn) => btn.addEventListener('click', () => {
      const heldId = btn.getAttribute('data-kotnp');
      const held = (S().heldOrders || []).find((x) => String(x.id) === String(heldId));
      if (!held) return;
      const res = DB.setHeldOrderKotNoPrint ? DB.setHeldOrderKotNoPrint(heldId, !held.saveKotNoPrint) : { ok: false, message: 'KOT setting nahi badli.' };
      if (!res.ok) { notify('Issue — ' + (res.message || 'KOT setting nahi badli'), 'error'); return; }
      window.App.save();
      notify('Ho Gaya ✓ — Hold order: KOT ' + (held.saveKotNoPrint ? 'save hoga — print nahi hoga' : 'print hoga'), 'success');
      drawHeld();
    }));
    card.querySelectorAll('button[data-delheld]').forEach((btn) => btn.addEventListener('click', async () => {
      const ok = await window.App.confirmDialog('Hold Order Hatayein?', 'Ye hold order delete ho jayega.');
      if (!ok) return;
      const res = DB.deleteHoldOrder ? DB.deleteHoldOrder(btn.getAttribute('data-delheld')) : { ok: false };
      if (res.ok) { window.App.save(); notify('Ho Gaya ✓ — Hold order hata diya', 'success'); drawHeld(); }
      else notify('Issue — ' + (res.message || 'Hold order nahi hata'), 'error');
    }));
  }
  host.appendChild(card);
}

window.Screens.sale = renderPos;
window.Screens.Pos = renderPos;
/* v2.2.0 P2-6 — KOT/bill workers (kot.js, sale-bill.js) ke liye:
 * kotNoPreview(tableNo, baseNo, signature) — DB.nextKotNo ka rule,
 * baghair likhe (sale.orderNo = base, signature = cart ki shakal);
 * cartKotSignature() — maujooda cart ki signature; lastKotNo() —
 * aakhri mukammal dine-in sale ka KOT number. KOT aur bill par
 * number dikhana un files ka kaam hai (ye file unhein chhu nahi
 * sakti); yahan number compute + persist ho chuka hota hai. */
renderPos.kotNoPreview = previewKotNo;
renderPos.cartKotSignature = function () {
  return cartSignature(P.cart.map((ln) => ({ itemId: ln.productId, qty: ln.qty })));
};
renderPos.lastKotNo = function () { return P.lastKotNo; };
})();
