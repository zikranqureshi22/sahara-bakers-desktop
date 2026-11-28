/* Sahara Bakers — Stock In/Out + Stock levels (v2.0.0).
 * Stock In/Out: a simple form — Item + Miqdaar + Save only. Extra
 * details sit behind "Aur Details (optional)". Before saving, a
 * preview shows "Abhi godown mein: X — save ke baad kul Y". After
 * saving, a clear confirmation (item name, kitna aaya/gaya, ab kul
 * stock kitna hai) plus a low-stock inline note when the item falls
 * below its limit.
 * Stock: a clean stock-levels page (warehouse + each branch). Low-stock
 * rows get a bold border + "Kam Stock" tag + the line "Kam Stock
 * Notice — Warehouse mein sirf X bacha hai (limit: Y)".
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

// Called from the Items screen: a whole-card click opens the Stock In
// sheet for that item. The stockio screen picks the pending product up.
window.App.openStockInSheet = function (productId) {
  window.App._pendingStockInProduct = productId;
  window.App.go('stockio');
};

function productOptions(selectedId) {
  return (S().products || []).map((p) =>
    '<option value="' + esc(p.id) + '"' + (String(p.id) === String(selectedId) ? ' selected' : '') + '>' + esc(p.name) + ' (' + esc(p.unit || '') + ')</option>'
  ).join('');
}

function renderStockIO(container) {
  container.innerHTML = '';
  const st = S();
  const products = st.products || [];
  const branches = st.branches || [];
  const pendingId = window.App._pendingStockInProduct;
  window.App._pendingStockInProduct = null;

  const wrap = el('<div></div>');
  wrap.appendChild(el('<div class="screen-head"><h1>Stock In / Out</h1></div>'));

  // v2.1.0 — Owner gate: Owner Stock In/Out + Adjustment nahi kar
  // sakta (App.adjustStock mein Owner-check hai — DB layer mein koi
  // role check nahi, gate UI-level hai) — form chhupa di jati hai; neeche Recent Stock Movement
  // history read-only rehti hai. Stock screen (levels) alag se
  // readable rehti hai.
  const isOwner = !!(window.App.user && window.App.user.role === 'Owner');
  let formCtl = null;
  if (isOwner) {
    wrap.appendChild(el('<div class="card"><h2>Stock In / Out — Read-Only</h2><p class="muted">Owner stock in/out nahi kar sakta — stock entry Warehouse ka kaam hai. Aap neeche recent stock movements dekh sakte hain.</p></div>'));
  } else {
    const card = el('<div class="card"><h2>Stock Entry</h2></div>');
    formCtl = renderStockIOForm(card, pendingId, products, branches);
    wrap.appendChild(card);
  }

  // Recent movements (latest first, max 15).
  const moves = (S().stockMovements || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).slice(0, 15);
  const hist = el('<div class="card"><h2>Recent Stock Movement</h2></div>');
  if (moves.length === 0) hist.appendChild(el('<p class="muted">Abhi tak koi stock movement nahi hai.</p>'));
  else {
    const rows = moves.map((m) => {
      const q = Number(m.qty) || 0;
      return '<tr><td>' + esc(m.productName || '') + '</td><td>' + (q > 0 ? 'Aaya' : 'Gaya') + '</td><td><b>' + Math.abs(q) + '</b></td><td>' + esc(window.App.branchName(m.branchId)) + '</td><td>' + esc(m.reason || '') + '</td><td class="muted">' + esc(String(m.date || '').slice(0, 16).replace('T', ' ')) + '</td></tr>';
    }).join('');
    hist.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Item</th><th>Type</th><th>Miqdaar</th><th>Branch</th><th>Wajah</th><th>Date</th></tr></thead><tbody>' + rows + '</tbody></table></div>'));
  }
  wrap.appendChild(hist);

  container.appendChild(wrap);
  if (formCtl) {
    formCtl.updatePreview();
    if (pendingId) { try { formCtl.qtyIn.focus(); } catch (e) { /* ignore */ } }
  }
}
// v2.1.0 — Stock Entry form, renderStockIO se alag kiya gaya taake
// Owner gate par form chhupaya ja sake aur history read-only rahe.
// (Pehle ye code renderStockIO ke andar inline tha; behaviour waisa
// hi hai — sirf updatePreview/qtyIn wapas diye jate hain.)
function renderStockIOForm(card, pendingId, products, branches) {
  const form = el('<form></form>');
  const itemSel = el('<select class="input" id="sio-item">' + productOptions(pendingId || (products[0] && products[0].id)) + '</select>');
  const qtyIn = el('<input class="input" type="number" min="0" step="any" required placeholder="Quantity (jaise 5)">');
  const dirSel = el('<select class="input"><option value="in">Stock In — Godown mein aaya</option><option value="out">Stock Out — Godown se gaya</option></select>');
  // Warehouse is a real location, not a branch: it is the FIRST
  // option (and the default), then the 3 branches.
  const branchSel = el('<select class="input"><option value="warehouse" selected>Warehouse (Godown)</option>' + branches.map((b) =>
    '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>'
  ).join('') + '</select>');
  // Extra details — hidden behind one toggle, never in the way.
  const detailsToggle = el('<button type="button" class="btn btn-ghost btn-sm" id="sio-details-toggle">More Details (optional) +</button>');
  const details = el('<div id="sio-details" hidden></div>');
  const reasonIn = el('<input class="input" type="text" placeholder="Wajah / Note (optional)">');
  const refIn = el('<input class="input" type="text" placeholder="Reference — bill / invoice no (optional)">');
  details.appendChild(el('<label>Reason / Note</label>')); details.appendChild(reasonIn);
  details.appendChild(el('<label>Reference</label>')); details.appendChild(refIn);
  const preview = el('<p class="muted" id="sio-preview"></p>');
  const confirmBox = el('<div id="sio-confirm" class="confirm-box-inline" hidden></div>');

  form.appendChild(el('<label>Item</label>')); form.appendChild(itemSel);
  form.appendChild(el('<label>Quantity</label>')); form.appendChild(qtyIn);
  form.appendChild(el('<label>Type</label>')); form.appendChild(dirSel);
  form.appendChild(el('<label>Branch / Godown</label>')); form.appendChild(branchSel);
  form.appendChild(detailsToggle);
  form.appendChild(details);
  form.appendChild(preview);
  form.appendChild(el('<div class="form-actions"><button type="submit" class="btn btn-primary btn-block">Save</button></div>'));
  form.appendChild(confirmBox);
  card.appendChild(form);

  function updatePreview() {
    const p = (S().products || []).find((x) => String(x.id) === String(itemSel.value));
    const qty = Number(qtyIn.value) || 0;
    const dir = dirSel.value;
    if (!p || qty <= 0) { preview.textContent = ''; return; }
    const nowQty = window.App.stockOf(p, branchSel.value);
    const after = dir === 'in' ? nowQty + qty : Math.max(0, nowQty - qty);
    preview.textContent = 'Abhi godown mein: ' + nowQty + ' ' + (p.unit || '') + ' — save ke baad kul ' + after + ' ' + (p.unit || '');
  }
  [itemSel, qtyIn, dirSel, branchSel].forEach((inp) => inp.addEventListener('input', updatePreview));
  [itemSel, dirSel, branchSel].forEach((inp) => inp.addEventListener('change', updatePreview));
  detailsToggle.addEventListener('click', () => {
    const hidden = details.hidden;
    details.hidden = !hidden;
    detailsToggle.textContent = hidden ? 'More Details (optional) −' : 'More Details (optional) +';
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const p = (S().products || []).find((x) => String(x.id) === String(itemSel.value));
    const qty = Number(qtyIn.value);
    if (!p) { notify('Issue — Pehle item chunein', 'error'); return; }
    if (!qty || qty <= 0) { notify('Issue — Miqdaar durust likhein', 'error'); return; }
    const dir = dirSel.value;
    const branchId = window.App.normBranchId(branchSel.value);
    const delta = dir === 'in' ? qty : -qty;
    const before = window.App.stockOf(p, branchId);
    if (dir === 'out' && qty > before && !S().settings.allowNegativeStock) {
      notify('Issue — Itna stock nahi hai — godown mein sirf ' + before + ' ' + (p.unit || '') + ' hai', 'error');
      return;
    }
    const after = window.App.adjustStock(p, branchId, delta, reasonIn.value.trim() || (dir === 'in' ? 'Stock In' : 'Stock Out'), refIn.value.trim());
    window.App.save();
    const dirWord = dir === 'in' ? 'aaya' : 'gaya';
    confirmBox.hidden = false;
    const lowNow = window.App.isLowStock(p, branchId);
    const lim = window.App.lowLimitFor(p);
    confirmBox.innerHTML = '<b>' + esc(p.name) + '</b> — ' + qty + ' ' + esc(p.unit || '') + ' ' + dirWord +
      '. Ab kul stock: <b>' + after + ' ' + esc(p.unit || '') + '</b> (' + esc(window.App.branchName(branchId)) + ').' +
      (lowNow ? '<br><span class="low-tag">Kam Stock Notice — ' + esc(window.App.branchName(branchId)) + ' mein sirf ' + after + ' bacha hai (limit: ' + (lim == null ? '—' : lim) + ')</span>' : '');
    notify('Ho Gaya ✓ — ' + p.name + ': ' + qty + ' ' + (p.unit || '') + ' ' + dirWord + ' — ab kul ' + after, 'success');
    qtyIn.value = '';
    reasonIn.value = '';
    refIn.value = '';
    updatePreview();
  });

  return { updatePreview, qtyIn };
}

function renderStock(container) {
  container.innerHTML = '';
  const st = S();
  const products = st.products || [];
  const branches = st.branches || [];
  const warehouseId = window.App.warehouseBranchId();

  const wrap = el('<div></div>');
  wrap.appendChild(el('<div class="screen-head"><h1>Stock</h1></div>'));

  // v2.2.0 (I5): Inventory Dashboard — counts + required-vs-have.
  if (DB.inventoryCounts && DB.requiredVsHave) {
    const counts = DB.inventoryCounts();
    const reqRows = DB.requiredVsHave();
    const dash = el('<div class="card"><h2>Inventory Dashboard</h2></div>');
    const stats = el('<div class="stat-grid"></div>');
    stats.appendChild(el('<div class="stat"><div class="stat-label">Kul Items</div><div class="stat-value">' + counts.totalProducts + '</div><div class="muted">raw ' + counts.rawCount + ' · finished ' + counts.finishedCount + '</div></div>'));
    stats.appendChild(el('<div class="stat"><div class="stat-label">Kam Stock</div><div class="stat-value">' + counts.lowStockCount + '</div><div class="muted">low ya khatam (godown)</div></div>'));
    stats.appendChild(el('<div class="stat"><div class="stat-label">Khatam (Out)</div><div class="stat-value">' + counts.outOfStockCount + '</div><div class="muted">godown mein 0</div></div>'));
    stats.appendChild(el('<div class="stat"><div class="stat-label">Price Wale / Baghair</div><div class="stat-value">' + counts.pricedCount + ' / ' + counts.unpricedCount + '</div><div class="muted">price nahi = "—"</div></div>'));
    dash.appendChild(stats);
    dash.appendChild(el('<h3 style="margin-top:14px">Required vs Have — Recipes ke liye kacha maal</h3>'));
    if (reqRows.length === 0) {
      dash.appendChild(el('<p class="muted">Koi recipe nahi hai — required-vs-have table khaali hai.</p>'));
    } else {
      const rRows = reqRows.map((r) => {
        const stateLabel = r.state === 'ok' ? 'OK' : (r.state === 'short' ? 'Kami' : 'Khatam');
        return '<tr class="' + (r.state === 'ok' ? '' : 'low-row') + '"><td><b>' + esc(r.name) + '</b><br><span class="muted">' + esc((r.usedBy || []).map((u) => u.finishName + ' × ' + u.qtyPerUnit).join(', ')) + '</span></td>' +
          '<td>' + esc(r.unit || '') + '</td><td><b>' + r.required + '</b></td><td><b>' + r.have + '</b></td>' +
          '<td>' + (r.shortfall > 0 ? '<b>' + r.shortfall + '</b>' : '0') + '</td>' +
          '<td>' + stateLabel + '</td></tr>';
      }).join('');
      dash.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Raw Item (Used By)</th><th>Unit</th><th>Required</th><th>Have (Godown)</th><th>Shortfall</th><th>Haalat</th></tr></thead><tbody>' + rRows + '</tbody></table></div>'));
      dash.appendChild(el('<p class="muted">Required = har finish item ki 1 unit banane ke liye kul zaroorat (tamam recipes se).</p>'));
    }
    wrap.appendChild(dash);
  }

  // v2.2.0 (I4): Low-stock list — Print / Save as PDF (print dialog
  // se "Save as PDF", reports.js wala pattern).
  if (DB.listLowStock) {
    const lowList = DB.listLowStock();
    const lowCard = el('<div class="card"><h2>Low Stock List — Godown</h2></div>');
    lowCard.appendChild(el('<p class="muted">' + lowList.length + ' items kam ya khatam hain (Warehouse). Print se list print ya "Save as PDF" karein.</p>'));
    if (lowList.length === 0) {
      lowCard.appendChild(el('<p class="muted">Sab items ki stock theek hai — koi low-stock item nahi.</p>'));
    } else {
      const lRows = lowList.map((r) => '<tr><td><b>' + esc(r.name) + '</b>' + (r.dualDisplay ? '<br><span class="muted">' + esc(r.dualDisplay) + '</span>' : '') + '</td><td>' + esc(r.unit || '') + '</td><td><b>' + r.balance + '</b></td><td>' + (r.limit == null ? '—' : r.limit) + '</td><td>' + (r.state === 'out' ? 'Khatam' : 'Kam Stock') + '</td></tr>').join('');
      lowCard.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Item</th><th>Unit</th><th>Have</th><th>Limit</th><th>Haalat</th></tr></thead><tbody>' + lRows + '</tbody></table></div>'));
    }
    const printBtn = el('<button type="button" class="btn btn-primary" style="margin-top:10px">Print / Save as PDF</button>');
    printBtn.addEventListener('click', () => renderLowStockPrint(container));
    lowCard.appendChild(printBtn);
    wrap.appendChild(lowCard);
  }

  // Warehouse first — a real location, separate from the 3 branches.
  const whCard = el('<div class="card"><h2>Warehouse (Godown)</h2></div>');
  // v2.2.0 (I3): haalat DB.stockStateFor se — 'out' (Khatam) / 'low'
  // (Kam Stock) / 'ok'. (I2): dual display. (I6): Buy Now button.
  const canBuy = window.App.canEditItems();
  const whRows = products.map((p) => {
    const qty = window.App.stockOf(p, warehouseId);
    const whState = DB.stockStateFor ? DB.stockStateFor(p, warehouseId) : (window.App.isLowStock(p, warehouseId) ? 'low' : 'ok');
    const low = whState === 'low' || whState === 'out';
    const lowLabel = whState === 'out' ? 'Khatam' : 'Kam Stock';
    const lim = window.App.lowLimitFor(p);
    const dual = DB.dualDisplayFor ? DB.dualDisplayFor(p, qty) : null;
    const note = low
      ? (whState === 'out'
        ? 'Khatam — Warehouse mein stock khatam hai (limit: ' + (lim == null ? '—' : lim) + ')'
        : 'Kam Stock Notice — Warehouse mein sirf ' + qty + ' bacha hai (limit: ' + (lim == null ? '—' : lim) + ')')
      : '';
    return '<tr class="' + (low ? 'low-row' : '') + '"><td>' + esc(p.name) + '</td><td>' + esc(p.unit || '') + '</td><td><b>' + qty + '</b>' + (dual ? '<br><span class="muted">' + esc(dual) + '</span>' : '') + (low ? ' <span class="low-tag">' + lowLabel + '</span>' : '') + '</td><td>' + esc(window.App.moneyOrDash(p.price)) + '</td>' +
      '<td>' + (canBuy ? '<button type="button" class="btn btn-sm stock-buy-now" data-id="' + esc(p.id) + '">Buy Now</button>' : '') + '</td></tr>' +
      (low ? '<tr class="low-note-row"><td colspan="5">' + note + '</td></tr>' : '');
  }).join('');
  whCard.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Item</th><th>Unit</th><th>Stock</th><th>Price</th><th>Kharidari</th></tr></thead><tbody>' + whRows + '</tbody></table></div>'));
  // v2.2.0 (I6): Buy Now — purchase form is item ke sath pehle se
  // bhara khulta hai (purchases.js prefill hook).
  whCard.querySelectorAll('.stock-buy-now').forEach((b) => b.addEventListener('click', () => {
    window.App._prefillPurchaseProduct = b.getAttribute('data-id');
    window.App.go('purchases');
  }));
  wrap.appendChild(whCard);

  branches.forEach((b) => {
    const card = el('<div class="card"><h2>' + esc(b.name) + '</h2></div>');
    const rows = products.map((p) => {
      const qty = window.App.stockOf(p, b.id);
      // v2.2.0 (I3): branch par balance 0 = 'none' (item wahan rakha
      // hi nahi gaya) — koi tag nahi; 'low' par Kam Stock tag.
      const brState = DB.stockStateFor ? DB.stockStateFor(p, b.id) : (window.App.isLowStock(p, b.id) ? 'low' : 'ok');
      const low = brState === 'low';
      const lim = window.App.lowLimitFor(p);
      const dual = DB.dualDisplayFor ? DB.dualDisplayFor(p, qty) : null;
      return '<tr class="' + (low ? 'low-row' : '') + '"><td>' + esc(p.name) + '</td><td>' + esc(p.unit || '') + '</td><td><b>' + qty + '</b>' + (dual ? '<br><span class="muted">' + esc(dual) + '</span>' : '') + (low ? ' <span class="low-tag">Kam Stock</span>' : '') + '</td><td>' + esc(window.App.moneyOrDash(p.price)) + '</td></tr>' +
        (low ? '<tr class="low-note-row"><td colspan="4">Kam Stock Notice — ' + esc(b.name) + ' mein sirf ' + qty + ' bacha hai (limit: ' + (lim == null ? '—' : lim) + ')</td></tr>' : '');
    }).join('');
    card.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Item</th><th>Unit</th><th>Stock</th><th>Price</th></tr></thead><tbody>' + rows + '</tbody></table></div>'));
    wrap.appendChild(card);
  });

  container.appendChild(wrap);
}

// v2.2.0 (I4): Low-stock list ka print-friendly A4 view — Print /
// Save as PDF dono yahi se; PDF ke liye print dialog mein
// "Save as PDF" chunein (reports.js wala pattern, web P2-9 jaisa).
function renderLowStockPrint(container) {
  container.innerHTML = '';
  const lowList = DB.listLowStock ? DB.listLowStock() : [];
  const today = new Date().toISOString().slice(0, 10);
  const wrap = el('<div class="low-print"></div>');
  wrap.appendChild(el('<div class="no-print btn-row"><button type="button" class="btn btn-primary" id="low-print-btn">Print / Save as PDF</button>' +
    '<button type="button" class="btn" id="low-print-back">← Wapas Stock</button></div>'));
  wrap.appendChild(el('<h1>Sahara Bakers — Low Stock List</h1>'));
  wrap.appendChild(el('<p class="muted">Date: ' + today + ' · Warehouse (Godown) · ' + lowList.length + ' items kam ya khatam hain</p>'));
  if (lowList.length === 0) {
    wrap.appendChild(el('<p>Sab items ki stock theek hai — koi low-stock item nahi.</p>'));
  } else {
    const rows = lowList.map((r) => '<tr><td><b>' + esc(r.name) + '</b>' + (r.dualDisplay ? '<br><span class="muted">' + esc(r.dualDisplay) + '</span>' : '') + '</td><td>' + esc(r.unit || '') + '</td><td><b>' + r.balance + '</b></td><td>' + (r.limit == null ? '—' : r.limit) + '</td><td>' + (r.state === 'out' ? 'Khatam' : 'Kam Stock') + '</td></tr>').join('');
    wrap.appendChild(el('<div class="table-wrap"><table><thead><tr><th>Item</th><th>Unit</th><th>Have</th><th>Limit</th><th>Haalat</th></tr></thead><tbody>' + rows + '</tbody></table></div>'));
  }
  container.appendChild(wrap);
  wrap.querySelector('#low-print-btn').addEventListener('click', () => { window.print(); });
  wrap.querySelector('#low-print-back').addEventListener('click', () => renderStock(container));
}

window.Screens.stockio = renderStockIO;
window.Screens.stock = renderStock;
})();
