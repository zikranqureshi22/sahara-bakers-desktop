/* Sahara Bakers — Deal Builder (v2.2.0, Worker C — D1).
 * Deal item (category 'Deals', finished) ke components: Add Item
 * (menu — finished item, bill/KOT par sub-line, stock nahi katta),
 * Custom (free-text, stock kabhi nahi katta), Inventory (raw
 * material — sale par selling location se asal stock katta hai, kam
 * ho to sale ruk jati hai). Save via DB.saveDealComponents /
 * getDealComponents (frozen API). Sale-time deduction DB.createSale
 * ke andar hoti hai — pos.js usay lines bhejta hai, yahan kuch nahi.
 * Overlay: maujooda #item-form-overlay istemal hoti hai (index.html
 * mein pehle se hai). Wrapped in an IIFE.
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

function kindLabel(kind) {
  if (kind === 'menu') return 'Menu Item';
  if (kind === 'custom') return 'Custom';
  return 'Inventory (Raw)';
}

function openDealBuilder(deal, onSaved) {
  const overlay = document.getElementById('item-form-overlay');
  const bodyEl = document.getElementById('item-form-body');
  const titleEl = document.getElementById('item-form-title');
  const closeBtn = document.getElementById('item-form-x');
  if (!overlay || !bodyEl) return;
  const products = S().products || [];
  const menuItems = products.filter((p) => p.type === 'finished' && String(p.id) !== String(deal.id));
  const rawItems = products.filter((p) => p.type === 'raw');
  // Drafts: DB rows se shuru — menu/inventory ka naam/unit save ke
  // waqt ref item se snapshot hota hai, is liye draft mein sirf
  // kind + refItemId + quantity chahiye (custom mein naam/unit typed).
  let drafts = (DB.getDealComponents ? DB.getDealComponents(deal.id) : []).map((c) => ({
    kind: c.kind, refItemId: c.refItemId == null ? null : c.refItemId,
    name: c.name || '', quantity: Number(c.quantity) || 1, unit: c.unit || ''
  }));
  function closeForm() {
    overlay.hidden = true;
    overlay.style.display = 'none';
  }
  titleEl.textContent = 'Deal ke Items — ' + (deal.name || '');
  bodyEl.innerHTML = '';

  const wrap = el('<div></div>');
  wrap.appendChild(el('<p class="muted">Is deal ke andar ke hisse — bill aur KOT par deal ke neeche sub-lines mein print hote hain. <b>Menu Item</b> aur <b>Custom</b> alag stock nahi kaatte; <b>Inventory</b> hissa raw material hai jo sale par asal stock se katta hai — stock kam ho to sale ruk jayegi.</p>'));
  const listWrap = el('<div id="deal-comp-list"></div>');
  wrap.appendChild(listWrap);
  const addRow = el('<div class="btn-row" style="margin:10px 0"></div>');
  [['menu', '+ Menu Item'], ['custom', '+ Custom Item'], ['inventory', '+ Inventory (Raw)']].forEach((pair) => {
    const b = el('<button type="button" class="btn">' + pair[1] + '</button>');
    b.addEventListener('click', () => {
      if (drafts.length >= 50) { notify('Issue — Deal mein 50 se zyada components nahi ho sakte', 'error'); return; }
      drafts.push({ kind: pair[0], refItemId: null, name: '', quantity: 1, unit: '' });
      drawList();
    });
    addRow.appendChild(b);
  });
  wrap.appendChild(addRow);
  const actions = el('<div class="form-actions"></div>');
  const saveBtn = el('<button type="button" class="btn btn-primary">Save Deal Items</button>');
  const cancelBtn = el('<button type="button" class="btn">Cancel</button>');
  actions.appendChild(saveBtn);
  actions.appendChild(cancelBtn);
  wrap.appendChild(actions);

  function refName(d) {
    if (d.kind === 'custom') return d.name || '(naam likhein)';
    const ref = products.find((x) => String(x.id) === String(d.refItemId));
    return ref ? ref.name : '(item chunein)';
  }
  function refUnit(d) {
    if (d.kind === 'custom') return d.unit || '';
    const ref = products.find((x) => String(x.id) === String(d.refItemId));
    return ref ? (ref.unit || '') : '';
  }
  function drawList() {
    listWrap.innerHTML = '';
    if (drafts.length === 0) {
      listWrap.appendChild(el('<p class="muted">Abhi koi hissa nahi hai — upar se Menu, Custom ya Inventory hissa add karein.</p>'));
      return;
    }
    drafts.forEach((d, i) => {
      const row = el('<div class="deal-comp-row"></div>');
      row.appendChild(el('<span class="deal-comp-kind">' + esc(kindLabel(d.kind)) + '</span>'));
      if (d.kind === 'custom') {
        const nameIn = el('<input class="input" type="text" placeholder="Custom item ka naam" value="' + esc(d.name) + '">');
        const unitIn = el('<input class="input" type="text" placeholder="Unit (jaise Pcs)" value="' + esc(d.unit) + '" style="max-width:110px">');
        nameIn.addEventListener('input', () => { d.name = nameIn.value; });
        unitIn.addEventListener('input', () => { d.unit = unitIn.value; });
        row.appendChild(nameIn);
        row.appendChild(unitIn);
      } else {
        const pool = d.kind === 'menu' ? menuItems : rawItems;
        const sel = el('<select class="input">' +
          '<option value="">— ' + (d.kind === 'menu' ? 'Menu item chunein' : 'Raw material chunein') + ' —</option>' +
          pool.map((p) => '<option value="' + esc(p.id) + '"' + (String(p.id) === String(d.refItemId) ? ' selected' : '') + '>' + esc(p.name) + ' (' + esc(p.unit || '') + ')</option>').join('') +
          '</select>');
        sel.addEventListener('change', () => {
          d.refItemId = sel.value === '' ? null : sel.value;
          const ref = products.find((x) => String(x.id) === String(d.refItemId));
          d.name = ref ? ref.name : '';
          d.unit = ref ? (ref.unit || '') : '';
          drawList();
        });
        row.appendChild(sel);
        row.appendChild(el('<span class="muted">' + esc(refUnit(d)) + '</span>'));
      }
      const qtyIn = el('<input class="input" type="number" min="0" step="any" value="' + esc(d.quantity) + '" style="max-width:110px" title="Miqdaar">');
      qtyIn.addEventListener('input', () => { d.quantity = Number(qtyIn.value); });
      row.appendChild(qtyIn);
      const delBtn = el('<button type="button" class="btn btn-sm">Hataein</button>');
      delBtn.addEventListener('click', () => { drafts.splice(i, 1); drawList(); });
      row.appendChild(delBtn);
      listWrap.appendChild(row);
    });
  }
  saveBtn.addEventListener('click', () => {
    const comps = drafts.map((d) => {
      if (d.kind === 'custom') return { kind: 'custom', refItemId: null, name: d.name, quantity: d.quantity, unit: d.unit };
      return { kind: d.kind, refItemId: d.refItemId, quantity: d.quantity };
    });
    const res = DB.saveDealComponents ? DB.saveDealComponents(deal.id, comps) : { ok: false, message: 'Deal save nahi ho saka' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Deal items save nahi ho sake'), 'error'); return; }
    window.App.save();
    closeForm();
    notify('Ho Gaya ✓ — "' + (deal.name || '') + '" ke deal items save ho gaye (' + (res.components || []).length + ' hisse)', 'success');
    if (typeof onSaved === 'function') onSaved();
  });
  cancelBtn.addEventListener('click', closeForm);
  if (closeBtn) closeBtn.onclick = closeForm;
  drawList();
  bodyEl.appendChild(wrap);
  overlay.hidden = false;
  overlay.style.display = 'flex';
}

// Products screen ke liye aik-line summary: "2 hisse: Zinger ×1, Fries ×1".
function dealSummary(dealId) {
  const comps = DB.getDealComponents ? DB.getDealComponents(dealId) : [];
  if (!comps.length) return '';
  return comps.length + ' hisse: ' + comps.map((c) => (c.name || '') + ' × ' + c.quantity).join(', ');
}

window.DealBuilder = { open: openDealBuilder, summary: dealSummary, kindLabel: kindLabel };
})();
