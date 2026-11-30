/* Sahara Bakers — Tables Manager (v2.3.0, P3-2).
 * Dine-in tables manage karein: list, inline rename, add (max 15),
 * delete (DB ka busy-table refusal Roman Urdu mein surface hota
 * hai). Table ka id kabhi nahi badalta — rename sirf dikhaya gaya
 * naam badalta hai; purani sales apna tableNo hamesha rakhti hain.
 *
 * WIRING (Worker C): pos.js ko edit NAHI kiya gaya (Worker B us ka
 * owner hai; drawTables() wahan fixed 1-9 se DB.listTables() par
 * jayega). Is module ka "Tables Manage karein" button pos.js se
 * attach NAHI hota — ye module khud MutationObserver se .pos-tables
 * container dhoondh kar button lagata hai, kyun ke drawTables() har
 * dafa #pos-tables ka innerHTML dobara banata hai (load-time append
 * agle render par mit jata). POS worker dialog ko seedha bhi khol
 * sakta hai: window.TablesManager.open().
 * NOTE: index.html mein <script src="src/tables.js"></script> tag
 * abhi nahi hai (index.html Worker C ki files mein nahi) — Worker F
 * integration mein tag lagaye (pos.js ke baad).
 * Wrapped in an IIFE.
 */
(function () {
'use strict';
const DB = (function () { try { return require('./db.js'); } catch (e) { return require('./src/db.js'); } })();
try { DB.load(); } catch (e) { /* DB pehle se loaded hai */ }

function esc(s) {
  if (window.esc) return window.esc(s);
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function el(html) {
  if (window.el) return window.el(html);
  const t = document.createElement('div');
  t.innerHTML = html;
  return t.firstElementChild;
}
function notify(m, t) {
  if (window.App && window.App.notify) window.App.notify(m, t);
  else if (window.alert) window.alert(m);
}
function save() { if (window.App && window.App.save) window.App.save(); }
async function confirmDlg(title, msg) {
  if (window.App && window.App.confirmDialog) return window.App.confirmDialog(title, msg);
  return window.confirm ? window.confirm(title + '\n' + msg) : true;
}
// Busy table par "since" — chhota waqt (pos.js fmtTime jaisa).
function fmtSince(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + m + ' ' + ap;
  } catch (e) { return '—'; }
}

function tableStatus(id) {
  try { return DB.tableStatus ? DB.tableStatus(id) : { busy: false, since: null }; }
  catch (e) { return { busy: false, since: null }; }
}

function open() {
  close();
  const overlay = el('<div id="tables-manager-overlay" class="bill-preview-overlay"></div>');
  const card = el('<div class="card tm-card"></div>');
  card.appendChild(el('<h2 style="margin-top:0">Tables Manage Karein</h2>'));
  card.appendChild(el('<p class="muted">Dine-in tables — naam badlein, nayi table add karein ya delete karein. Rename se table ka number (id) nahi badalta, is liye hold orders aur purani sales waisi hi rehti hain.</p>'));
  const errEl = el('<p class="tm-err"></p>');
  const listEl = el('<div class="tm-list"></div>');
  card.appendChild(errEl);
  card.appendChild(listEl);
  const foot = el('<div class="tm-actions"></div>');
  const addBtn = el('<button type="button" class="btn btn-primary" id="tm-add">+ Table Add Karein</button>');
  const closeBtn = el('<button type="button" class="btn" id="tm-close">Band Karein</button>');
  foot.appendChild(addBtn);
  foot.appendChild(closeBtn);
  card.appendChild(foot);
  const maxNote = el('<p class="tm-note" id="tm-max-note"></p>');
  card.appendChild(maxNote);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  function showErr(msg) { errEl.textContent = msg || ''; }

  function renderList() {
    showErr('');
    listEl.innerHTML = '';
    let tables = [];
    try { tables = DB.listTables ? DB.listTables() : []; } catch (e) { tables = []; }
    // Add button: 15 par disable + Roman Urdu note.
    const atMax = tables.length >= (DB.MAX_TABLES || 15);
    addBtn.disabled = atMax;
    maxNote.textContent = atMax ? '15 tables ho gaye hain — pehle koi table delete karein, phir nayi add ho sakegi.' : '';
    if (tables.length === 0) {
      listEl.appendChild(el('<p class="muted">Koi table nahi hai.</p>'));
      return;
    }
    tables.forEach((t) => {
      const st = tableStatus(t.id);
      const row = el('<div class="tm-row" data-id="' + esc(t.id) + '"></div>');
      const nameEl = el('<span class="tm-name">' + esc(t.name) + '</span>');
      const badge = el('<span class="tm-badge ' + (st.busy ? 'tm-badge-busy' : 'tm-badge-free') + '">' + (st.busy ? 'Busy · ' + esc(fmtSince(st.since)) : 'Khali') + '</span>');
      const renameBtn = el('<button type="button" class="btn btn-sm">Rename</button>');
      const delBtn = el('<button type="button" class="btn btn-sm btn-danger">Delete</button>');
      row.appendChild(nameEl);
      row.appendChild(badge);
      row.appendChild(renameBtn);
      row.appendChild(delBtn);
      listEl.appendChild(row);

      renameBtn.addEventListener('click', () => {
        row.innerHTML = '';
        const input = el('<input class="input" type="text" maxlength="60" value="' + esc(t.name) + '" placeholder="Table ka naam">');
        const saveBtn = el('<button type="button" class="btn btn-sm btn-primary">Save</button>');
        const cancelBtn = el('<button type="button" class="btn btn-sm">Cancel</button>');
        row.appendChild(input);
        row.appendChild(saveBtn);
        row.appendChild(cancelBtn);
        input.focus();
        input.select();
        const doSave = () => {
          const res = DB.renameTable ? DB.renameTable(t.id, input.value) : { ok: false, message: 'Rename nahi ho saka.' };
          if (!res.ok) { notify('Issue — ' + (res.message || 'Rename nahi ho saka'), 'error'); showErr(res.message || 'Rename nahi ho saka.'); input.focus(); return; }
          save();
          notify('Ho Gaya ✓ — Table rename ho gayi: ' + res.table.name, 'success');
          renderList();
        };
        saveBtn.addEventListener('click', doSave);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); doSave(); }
          if (e.key === 'Escape') renderList();
        });
        cancelBtn.addEventListener('click', renderList);
      });

      delBtn.addEventListener('click', async () => {
        const ok = await confirmDlg('Table Delete Karein?', '"' + (t.name || '') + '" delete kar di jayegi. Purani sales ka table number waisa hi rahega.');
        if (!ok) return;
        const res = DB.deleteTable ? DB.deleteTable(t.id) : { ok: false, message: 'Delete nahi ho saka.' };
        if (!res.ok) {
          // DB refusal (masalan busy table par hold order) — Roman
          // Urdu message jaisa hai waisa hi dikhayein.
          notify('Issue — ' + (res.message || 'Table delete nahi ho saki'), 'error');
          showErr(res.message || 'Table delete nahi ho saki.');
          return;
        }
        save();
        notify('Ho Gaya ✓ — Table delete ho gayi: ' + (res.table ? res.table.name : t.name), 'success');
        renderList();
      });
    });
  }

  addBtn.addEventListener('click', () => {
    // Naam nahi diya — DB khud agla khaali "Table N" naam lagata hai
    // (sab se chhota free N), max 15.
    const res = DB.addTable ? DB.addTable() : { ok: false, message: 'Table add nahi ho saki.' };
    if (!res.ok) { notify('Issue — ' + (res.message || 'Table add nahi ho saki'), 'error'); showErr(res.message || 'Table add nahi ho saki.'); return; }
    save();
    notify('Ho Gaya ✓ — Table add ho gayi: ' + res.table.name, 'success');
    renderList();
  });
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  renderList();
}

function close() {
  const ov = document.getElementById('tables-manager-overlay');
  if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
}

/* "Tables Manage karein" button — .pos-tables container mein lagta
 * hai. drawTables() har render par container dobara banata hai, is
 * liye MutationObserver har DOM tabdeeli par dobara check karta hai
 * (button pehle se ho to dobara nahi lagta). */
function attachButton() {
  if (!document.body) return;
  document.querySelectorAll('.pos-tables').forEach((wrap) => {
    if (wrap.querySelector('[data-tm-manage]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm tm-manage-btn';
    btn.setAttribute('data-tm-manage', '1');
    btn.textContent = 'Tables Manage karein';
    btn.addEventListener('click', () => open());
    wrap.appendChild(btn);
  });
}
function installObserver() {
  attachButton();
  if (!('MutationObserver' in window) || !document.body) return;
  try {
    const obs = new MutationObserver(() => attachButton());
    obs.observe(document.body, { childList: true, subtree: true });
  } catch (e) { /* observer na chale to button sirf pehli dafa lagta hai */ }
}

window.TablesManager = { open: open, close: close, refreshButton: attachButton };

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installObserver);
else installObserver();
})();
