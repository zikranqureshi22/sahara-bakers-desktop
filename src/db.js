// Sahara Bakers — database layer (v2.2.0).
//
// Single local JSON store, copied from the RARA POS v1.1.9 hardening
// (the 2026-11-15 data-loss lesson). In Electron the data file lives in
// the app's userData folder (<userData>/sahara-bakers-data.json). When
// required outside Electron (plain node, e.g. tests) it falls back to a
// ./data folder next to this file.
//
//   DB.load()            load from disk, or seed from ./seed.json on first run
//   DB.save()            persist state to disk (atomic: temp file + rename)
//   DB.state             the in-memory state object
//   DB.nextId(collection)  max id in state[collection] + 1 (cached, O(1))
//   DB.hashPin(pin)      sha256(pin + ':sahara-bakers-salt') hex
//   DB.checkPin(user, pin)  compare a user's stored pinHash with a PIN
//   DB.stockOf(product, branchId)
//   DB.setStock(product, branchId, qty)
//   DB.addMovement({productId, productName, branchId, qty, reason, user, reference})
//   DB.recalcProductStock(product)
//   DB.backup()          verified timestamped backup, keeps last 7
//   DB.backupInfo()      { lastBackup, count, files[] }
//   DB.newestGoodBackup()  newest backup that actually holds data
//                        (products, else logins) — never the newest
//                        empty one
//   DB.restoreLatestBackup()  restores the newest GOOD backup, with
//                        { ok, at, name, products, logins }
//   DB.completeProduction({finishProductId, finishQty, lines, createdBy, clientRef})
//                        validate-then-apply raw->finish conversion:
//                        rejects over-stock with NO stock moved; on
//                        success deducts raw at the Warehouse, adds the
//                        finish, records the production (bill PB-XXXX)
//                        and one movement per leg (clientRef deduped)
//   DB.productionBillNo(production)  'PB-0001' ...
//   DB.WAREHOUSE_ID    'warehouse' — the Warehouse/Godown location.
//                        It is a REAL location, separate from the 3
//                        branches: stock lives in branchStocks rows
//                        with branchId 'warehouse', exactly like a
//                        branch id, but it is NOT a branch record —
//                        it never appears in the branch list, the
//                        header branch selector, or a transfer To
//                        dropdown. Transfers always start HERE.
//
// State shape:
//   products, branches, stockMovements, transfers, productions,
//   purchases, purchaseLines, suppliers, appUsers, loginSecurity, settings
//   + v2.1.0: sales, saleLines, heldOrders, khataCustomers, khataPayments,
//   shifts, staff, staffAttendance, shiftExpenses, deletedSales, batches,
//   wastage, expenses, recipes
//   + v2.2.0: dealComponents, expenseCategories
// Product: {id, name, price, purchasePrice, costPrice (production-only,
// null until a production sets it), category, type ('raw' |
// 'finished'), unit, sku, barcode, lowThreshold, status, image,
// expiryTracked (default false), stock, branchStocks:[{branchId, qty}],
// purchaseUnit, usageUnit, conversionFactor (v2.2.0 I2 — null = unit
// hi kharid/istemaal unit hai, factor 1)}. A branchStocks row whose
// branchId is DB.WAREHOUSE_ID ('warehouse') is warehouse stock;
// rows with a numeric branchId are that branch's stock. Prices are
// null until the user enters them in-app — never invented.
// Indexes are in-memory only and are never written to the JSON file.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Resolve the data directory. Inside Electron use app.getPath('userData');
// outside Electron (plain node) fall back to ./data next to this file.
// main.js sets SAHARA_DATA_DIR in the environment before the window is
// created and the renderer inherits it. That is the first choice; the
// direct app.getPath() call below only works if db.js is ever required
// from the main process, and ./data is only for plain-node tests.
let dataDir;
if (process.env.SAHARA_DATA_DIR) {
  dataDir = process.env.SAHARA_DATA_DIR;
} else {
  try {
    const electron = require('electron');
    const app = electron.app || (electron.remote && electron.remote.app);
    if (app && typeof app.getPath === 'function') {
      dataDir = app.getPath('userData');
    }
  } catch (e) {
    // Not running under Electron (or electron not installed) — fall through.
  }
}
if (!dataDir) {
  dataDir = path.join(__dirname, 'data');
}

const DATA_FILE = path.join(dataDir, 'sahara-bakers-data.json');
const BAK_FILE = DATA_FILE + '.bak';
const BACKUP_DIR = path.join(dataDir, 'backups');
const SEED_FILE = path.join(__dirname, 'seed.json');
const MAX_BACKUPS = 7;

function emptyState() {
  return {
    products: [],
    branches: [],
    stockMovements: [],
    transfers: [],
    productions: [],
    purchases: [],
    purchaseLines: [],
    suppliers: [],
    appUsers: [],
    // v2.1.0 — Counter POS tables (web v53 schema, local JSON port).
    // Live web transactions are NEVER seeded: fresh installs start
    // with all of these empty, and the v210 migration never touches
    // existing rows in them.
    sales: [],
    saleLines: [],
    heldOrders: [],
    khataCustomers: [],
    khataPayments: [],
    shifts: [],
    staff: [],
    staffAttendance: [],
    shiftExpenses: [],
    deletedSales: [],
    batches: [],
    wastage: [],
    expenses: [],
    recipes: [],
    // v2.2.0 — deal components (D1) + expense categories (E1).
    dealComponents: [],
    expenseCategories: [],
    // v2.3.0 — dine-in tables (P3-2, S19/L10). Row {id, name}; the
    // id IS the tableNo used by sales/heldOrders (defaults 1-9).
    // Seeded with Table 1-9 by listTables()/migration when empty.
    tables: [],
    // PIN brute-force protection: per-username
    // { attempts, lockedUntil } — persisted here so restarting the app
    // does NOT reset the counter or the lock.
    loginSecurity: {},
    settings: {
      businessName: 'Sahara Bakers',
      phone: '',
      address: '',
      currency: 'PKR',
      defaultBranchId: 1,
      allowNegativeStock: false,
      sessionTimeoutMinutes: 15,
      printerName: '',
      lowStockNotifications: true,
      defaultLowStockLimit: null,
      // v2.1.0 settings (defaults; see DB.canSeeCost / POS settings).
      managerCanSeeCost: false,
      posServiceCharge: { type: 'flat', value: 0 },
      posBillCopies: 1,
      kotEnabled: true,
      kotRemarks: true,
      backupFormatVersion: 2,
      v210Migrated: false,
      // v2.2.0 settings (defaults; see the v2.2.0 freeze doc §2).
      // splitKot + kotStations: Split KOT (P-4) — station = {id, name,
      // categories:[...], printerName:''}; kotPrinterName /
      // billPrinterName: printer picker (P-1); savedPrinters: naam ki
      // list; printerTestedAt: aakhri Test Print (P-2); kotSeq:
      // per-table incremental KOT numbering (P2-6).
      splitKot: false,
      kotStations: [],
      kotPrinterName: '',
      billPrinterName: '',
      savedPrinters: [],
      printerTestedAt: null,
      kotSeq: {},
      v220Migrated: false,
      // v2.3.0 settings (defaults; see the v2.3.0 freeze doc §2).
      // confirmationBill: P3-1 — final bill se pehle confirmation
      // bill dikhayein (default ON); phone2: business ka dusra
      // phone (S22 — bill par "phone / phone2" chhapta hai jab
      // dono hon); v230Migrated: v2.3.0 migration flag.
      confirmationBill: true,
      phone2: '',
      v230Migrated: false
    }
  };
}

const DB = {
  state: emptyState(),
  dataFile: DATA_FILE,
  backupDir: BACKUP_DIR,
  // The Warehouse/Godown is a REAL location, separate from the 3
  // branches (Branch 1, Branch 2, Branch 3). Its id is the string
  // 'warehouse' — stored in branchStocks rows, movements, transfers
  // and purchases exactly like a branch id, but it is NOT a branch
  // record (see the header comment). Never hard-code the string
  // elsewhere; always use DB.WAREHOUSE_ID.
  WAREHOUSE_ID: 'warehouse',
  WAREHOUSE_NAME: 'Warehouse',
  // v2.2.0 (E1): web default expense categories — seeded ONLY when
  // the expenseCategories table is empty (migration + ensure).
  DEFAULT_EXPENSE_CATEGORIES: ['Kiraya', 'Bijli', 'Gas', 'Tankhwah', 'Kharidari', 'Marammat', 'Transport', 'Mutafarriq'],
  // v2.2.0 (T1): the 4 staff-role presets. addStaff also accepts any
  // free-text custom role (max 40 chars) — presets are UI shortcuts.
  STAFF_ROLES: ['Cashier', 'Rider', 'Road Side Waiter', 'Waiter'],
  // v2.3.0 (P3-2): the 9 default dine-in table names. listTables()
  // seeds these (ids 1-9) the first time the list is empty.
  DEFAULT_TABLES: ['Table 1', 'Table 2', 'Table 3', 'Table 4', 'Table 5',
    'Table 6', 'Table 7', 'Table 8', 'Table 9'],
  // v2.3.0 (P3-2): at most 15 tables (AsanBilling S19: up to 10-15).
  MAX_TABLES: 15,
  // Set by load(): true when the data was recovered from a backup/seed.
  recoveredFromBackup: false,
  loadError: null,
  // In-memory indexes (never serialised). Rebuilt by buildIndexes().
  indexes: null,

  /* ---------- indexes ---------- */
  buildIndexes() {
    const st = this.state;
    const idx = {
      productById: new Map(),
      productBySku: new Map(),
      productByBarcode: new Map(),
      branchById: new Map(),
      supplierById: new Map(),
      supplierByName: new Map(),
      userByUsername: new Map(),
      maxId: {},
      movementsByBranch: new Map()
    };
    const trackMax = (coll, id) => {
      if (typeof id === 'number' && (!idx.maxId[coll] || id > idx.maxId[coll])) idx.maxId[coll] = id;
    };
    const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
    (st.products || []).forEach((p) => {
      idx.productById.set(String(p.id), p);
      if (p.sku && String(p.sku).trim()) idx.productBySku.set(norm(p.sku), p);
      if (p.barcode && String(p.barcode).trim()) idx.productByBarcode.set(String(p.barcode).trim(), p);
      trackMax('products', p.id);
    });
    (st.branches || []).forEach((b) => { idx.branchById.set(String(b.id), b); trackMax('branches', b.id); });
    (st.suppliers || []).forEach((s) => {
      idx.supplierById.set(String(s.id), s);
      if (s.name && String(s.name).trim()) idx.supplierByName.set(norm(s.name), s);
      trackMax('suppliers', s.id);
    });
    (st.stockMovements || []).forEach((m) => {
      trackMax('stockMovements', m.id);
      const key = m.branchId == null ? 'all' : String(m.branchId);
      if (!idx.movementsByBranch.has(key)) idx.movementsByBranch.set(key, []);
      idx.movementsByBranch.get(key).push(m);
      if (key !== 'all') {
        if (!idx.movementsByBranch.has('all')) idx.movementsByBranch.set('all', []);
        idx.movementsByBranch.get('all').push(m);
      }
    });
    idx.movementsByBranch.forEach((arr) => arr.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))));
    (st.appUsers || []).forEach((u) => {
      if (u.username) idx.userByUsername.set(norm(u.username), u);
      trackMax('appUsers', u.id);
    });
    ['transfers', 'productions', 'purchases', 'purchaseLines',
      'sales', 'saleLines', 'heldOrders', 'khataCustomers', 'khataPayments',
      'shifts', 'staff', 'staffAttendance', 'shiftExpenses', 'deletedSales',
      'batches', 'wastage', 'expenses', 'recipes',
      'dealComponents', 'expenseCategories', 'tables'].forEach((coll) => {
      (st[coll] || []).forEach((r) => trackMax(coll, r.id));
    });
    this.indexes = idx;
    return idx;
  },

  _idx() {
    return this.indexes || this.buildIndexes();
  },

  /* O(1) lookups — fall back to a scan only if indexes are unavailable. */
  productById(id) {
    if (id == null) return undefined;
    const hit = this._idx().productById.get(String(id));
    if (hit) return hit;
    return (this.state.products || []).find((p) => String(p.id) === String(id));
  },
  productBySku(sku) {
    if (!sku || !String(sku).trim()) return undefined;
    const hit = this._idx().productBySku.get(String(sku).trim().toLowerCase());
    if (hit) return hit;
    return (this.state.products || []).find((p) => p.sku && String(p.sku).trim().toLowerCase() === String(sku).trim().toLowerCase());
  },
  productByBarcode(code) {
    if (!code || !String(code).trim()) return undefined;
    const hit = this._idx().productByBarcode.get(String(code).trim());
    if (hit) return hit;
    return (this.state.products || []).find((p) => p.barcode && String(p.barcode).trim() === String(code).trim());
  },
  branchById(id) {
    if (id == null) return undefined;
    return this._idx().branchById.get(String(id)) ||
      (this.state.branches || []).find((b) => String(b.id) === String(id));
  },
  supplierById(id) {
    if (id == null) return undefined;
    return this._idx().supplierById.get(String(id)) ||
      (this.state.suppliers || []).find((s) => String(s.id) === String(id));
  },
  userByUsername(username) {
    if (!username || !String(username).trim()) return undefined;
    return this._idx().userByUsername.get(String(username).trim().toLowerCase());
  },

  /* ---------- load / save (atomic + .bak recovery) ---------- */
  load() {
    // The recovery flags are STICKY on purpose — load() runs once per
    // renderer module at startup on the same DB object, so a later
    // clean re-read of the just-recovered file must NOT wipe the first
    // load's recovery report before App.init() shows it. A load that
    // recovers or fails overwrites the flags with its own report; a
    // clean load leaves them exactly as they were.
    const readState = (file) => {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      return Object.assign(emptyState(), parsed);
    };
    // The newest backup can itself be the empty state, so a recovery
    // never trusts it blindly — it takes the newest backup that
    // actually has products (or, failing that, logins).
    const recoverFromGoodBackup = (why) => {
      const good = this.newestGoodBackup();
      if (!good.ok) return false;
      this.state = good.state;
      this.recoveredFromBackup = true;
      this.loadError = why + ' — backup "' + good.name + '" se data wapas laya gaya hai.';
      try { this._saveRecovered(); } catch (saveErr) { /* keep running on the recovered state */ }
      return true;
    };
    // The .bak copy is the last good file before the most recent save.
    // It is consulted not only when the file is corrupt but also when
    // the file parses yet is EMPTY: a good .bak (products, else logins)
    // recovers the data before the timestamped backups are tried.
    // A missing, corrupt or empty .bak simply returns false and the
    // caller falls through to the next recovery step unchanged.
    const recoverFromBak = () => {
      try {
        if (!fs.existsSync(BAK_FILE)) return false;
        const bakState = readState(BAK_FILE);
        const products = (bakState.products || []).length;
        const logins = (bakState.appUsers || []).length;
        if (products === 0 && logins === 0) return false;
        this.state = bakState;
        this.recoveredFromBackup = true;
        this.loadError = 'Khaali data mila — pichli achi copy (.bak) se data wapas laya gaya hai.';
        try { this._saveRecovered(); } catch (saveErr) { /* keep running on the recovered state */ }
        return true;
      } catch (e) {
        return false;
      }
    };
    // One-time fresh-seed migration: first launch on a lost or empty
    // state loads the seed (44 items, 3 branches, logins) instead of
    // starting empty. Flag-guarded (settings.v100FreshSeedApplied) —
    // once applied, later losses auto-recover from a good backup
    // instead of re-seeding. The write uses _saveRecovered() (atomic,
    // no .bak touch): the file on disk is empty/corrupt and must never
    // become the last-good .bak copy.
    const applyFreshSeed = () => {
      try {
        if (!fs.existsSync(SEED_FILE)) return false;
        const raw = fs.readFileSync(SEED_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        delete parsed._note;
        // Existing users WIN over seed users: they go first, a seed
        // user is skipped when its username already exists, and the
        // seed Owner is skipped when an existing user already has the
        // Owner role (his PIN wins, so there is never a second Owner).
        const existingUsers = (this.state.appUsers || []).slice();
        const oldSettings = Object.assign({}, this.state.settings || {});
        this.state = Object.assign(emptyState(), parsed);
        const seedUsers = this.state.appUsers || [];
        const merged = existingUsers.slice();
        for (const s of seedUsers) {
          const nameTaken = merged.some((m) => String(m.username || '').toLowerCase() === String(s.username || '').toLowerCase());
          if (nameTaken) continue;
          if (s.role === 'Owner' && merged.some((m) => m.role === 'Owner')) continue;
          merged.push(s);
        }
        this.state.appUsers = merged;
        this.state.settings = Object.assign({}, parsed.settings || {}, oldSettings, { v100FreshSeedApplied: true });
        this.recoveredFromBackup = true;
        this.loadError = 'Naya data load ho gaya hai — 44 items aur logins tayyar hain.';
        try { this._saveRecovered(); } catch (saveErr) { /* keep running on the seeded state */ }
        return true;
      } catch (e) {
        return false;
      }
    };
    if (fs.existsSync(DATA_FILE)) {
      try {
        this.state = readState(DATA_FILE);
        // The file parses but holds no products — the empty-state
        // start. Fresh seed FIRST (the fresh start for v1.0.0): first
        // launch with no products becomes the new seed. Only if the
        // seed cannot be applied (already applied, or no seed file)
        // fall back to auto-recovery: the .bak copy first, then a good
        // timestamped backup. NOTE: the trigger is products == 0
        // alone, not products == 0 AND users == 0 — the user may
        // already have an Owner login, and applyFreshSeed merges
        // existing users so his Owner survives.
        if ((this.state.products || []).length === 0) {
          const seeded = !((this.state.settings || {}).v100FreshSeedApplied) && applyFreshSeed();
          if (!seeded && !recoverFromBak() && !recoverFromGoodBackup('Khaali data mila')) {
            this.recoveredFromBackup = false;
            this.loadError = 'Khaali data mila aur koi acha backup nahi mila — Backup se restore karein ya naya item add karein.';
          }
        }
      } catch (e) {
        // Main file is corrupt — try the last-good backup copy.
        try {
          this.state = readState(BAK_FILE);
          this.recoveredFromBackup = true;
          this.loadError = 'Main data file kharab thi — pichli achi copy (.bak) se data wapas laya gaya hai.';
          try { this.save(); } catch (saveErr) { /* keep running on the recovered state */ }
        } catch (bakErr) {
          // .bak also failed — try the newest GOOD backup before
          // giving up and starting empty.
          if (!recoverFromGoodBackup('Data file kharab thi')) {
            const seeded = !((this.state.settings || {}).v100FreshSeedApplied) && applyFreshSeed();
            if (!seeded) {
              this.state = emptyState();
              this.recoveredFromBackup = false;
              this.loadError = 'Data file kharab thi aur backup bhi nahi mila — khaali data se shuru kiya gaya hai. Backup se restore karein.';
            }
          }
        }
      }
    } else if (fs.existsSync(SEED_FILE)) {
      const raw = fs.readFileSync(SEED_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      delete parsed._note;
      this.state = Object.assign(emptyState(), parsed);
      if (!this.state.settings) this.state.settings = {};
      // A seed load counts as the fresh seed being applied, so a later
      // data-loss empty state auto-recovers from a good backup instead
      // of re-seeding.
      this.state.settings.v100FreshSeedApplied = true;
      this.save();
    } else {
      this.state = emptyState();
      this.save();
    }
    // v2.0.0 one-time migration (flag-guarded by
    // settings.v200SeedMigrated, so it runs exactly once on a v1.0.0
    // data file and never again). Fresh v2.0.0 seeds already carry the
    // flag as true, so this is a no-op for them.
    //  - Auth: the single v1 PIN 3333 Owner becomes PIN 1234, and a
    //    Manager login (username 'manager', PIN 123) is added. The
    //    hash scheme is unchanged: sha256(pin + ':sahara-bakers-salt').
    //    Any other existing PIN (e.g. a user-changed Owner PIN) is
    //    left untouched — only the exact 3333 hash is replaced.
    //  - Branches: the old v1 names become Branch 1 / Branch 2 /
    //    Branch 3 (only the exact old names are renamed; a name the
    //    user chose himself is kept).
    //  - Live prices: Cheese (id 18) price 8000 / purchasePrice 5000
    //    with unit '1 Kg', Bakery Cake (id 55) price 9000 /
    //    purchasePrice 7000 with unit '10 Pieces' — but ONLY when the
    //    item still has no prices at all, so a price the user entered
    //    in-app is never overwritten.
    if (!this.state.settings || !this.state.settings.v200SeedMigrated) {
      try {
        let changed = false;
        const users = this.state.appUsers || [];
        const owner3333 = users.find((u) => u.pinHash === this.hashPin('3333'));
        if (owner3333) { owner3333.pinHash = this.hashPin('1234'); changed = true; }
        const hasManager = users.some((u) => String(u.username || '').toLowerCase() === 'manager' || u.role === 'Manager');
        if (!hasManager && users.length > 0) {
          users.push({ id: this.nextId('appUsers'), name: 'Manager', username: 'manager',
            pinHash: this.hashPin('123'), role: 'Manager', branchId: null, branchName: null, isActive: true });
          changed = true;
        }
        const renameBranch = (id, oldName, newName) => {
          const b = (this.state.branches || []).find((x) => String(x.id) === String(id));
          if (b && String(b.name || '').trim().toLowerCase() === oldName) { b.name = newName; changed = true; }
        };
        renameBranch(1, 'sahara backers railway road', 'Branch 1');
        renameBranch(2, 'tehzeeb cafe', 'Branch 2');
        const priceIfBlank = (id, price, purchasePrice, unit) => {
          const p = (this.state.products || []).find((x) => String(x.id) === String(id));
          if (p && p.price == null && p.purchasePrice == null) {
            p.price = price; p.purchasePrice = purchasePrice; changed = true;
            if (unit && p.unit !== unit) { p.unit = unit; }
          }
        };
        priceIfBlank(18, 8000, 5000, '1 Kg');
        priceIfBlank(55, 9000, 7000, '10 Pieces');
        if (!this.state.settings) this.state.settings = {};
        this.state.settings.v200SeedMigrated = true;
        if (changed) { try { this.save(); } catch (e) { /* migration lives in memory until the next save */ } }
      } catch (e) { /* a failed migration must never block loading */ }
    }
    // v2.0.0 -> v2.0.1 Warehouse migration (flag-guarded by
    // settings.v201WarehouseMigrated, so it runs exactly once and
    // never again). In v1.0.0 and v2.0.0 Branch 1 WAS the warehouse
    // by convention: stock lived in branchStocks rows with
    // branchId 1, and movements/transfers/purchases pointed at
    // branch 1. The warehouse is now a REAL separate location
    // (DB.WAREHOUSE_ID, 'warehouse'), so branch-1 stock becomes
    // warehouse stock:
    //  - per product, the branch-1 qty moves into the warehouse row
    //    (added to any warehouse qty already there — never
    //    duplicated, never lost) and the branch-1 row is removed;
    //  - stock movements, transfers (from AND to) and purchases at
    //    branch 1 are re-pointed to 'warehouse'.
    // Branch 1 itself stays a normal branch — after the migration
    // its stock is 0 until a transfer sends stock to it. Totals
    // never change: the move is a re-label, not a copy. User
    // branchIds (Branch-role logins) are NOT touched — a login
    // tied to Branch 1 is a real branch login, not the warehouse.
    // Fresh seeds already carry the flag as true, so this is a
    // no-op for them.
    if (!this.state.settings || !this.state.settings.v201WarehouseMigrated) {
      try {
        let changed = false;
        const W = this.WAREHOUSE_ID;
        const isB1 = (v) => String(v) === '1';
        (this.state.products || []).forEach((p) => {
          const rows = p.branchStocks || [];
          const b1 = rows.find((r) => isB1(r.branchId));
          if (!b1) return;
          const qty = Number(b1.qty) || 0;
          const wh = rows.find((r) => String(r.branchId) === W);
          if (wh) wh.qty = (Number(wh.qty) || 0) + qty;
          else rows.push({ branchId: W, qty });
          rows.splice(rows.indexOf(b1), 1);
          this.recalcProductStock(p);
          changed = true;
        });
        (this.state.stockMovements || []).forEach((m) => { if (isB1(m.branchId)) { m.branchId = W; changed = true; } });
        (this.state.transfers || []).forEach((t) => {
          if (isB1(t.fromBranchId)) { t.fromBranchId = W; changed = true; }
          if (isB1(t.toBranchId)) { t.toBranchId = W; changed = true; }
        });
        (this.state.purchases || []).forEach((pu) => { if (isB1(pu.branchId)) { pu.branchId = W; changed = true; } });
        if (!this.state.settings) this.state.settings = {};
        this.state.settings.v201WarehouseMigrated = true;
        if (changed) { try { this.save(); } catch (e) { /* migration lives in memory until the next save */ } }
      } catch (e) { /* a failed migration must never block loading */ }
    }
    // v2.1.0 migration (flag-guarded by settings.v210Migrated, runs
    // exactly once on a v2.0.0 data file, never again). Fresh v2.1.0
    // seeds already carry the flag as true, so this is a no-op there.
    // A SAFETY BACKUP is taken FIRST (v200/v201 did not do this).
    //   (a) Counter Manager login add (username 'counter', PIN 1234,
    //       role 'Counter Manager', isPosOnly true) — only when no
    //       user with username 'counter' AND no Counter Manager exists.
    //       Existing PINs are NEVER changed.
    //   (b) Manager display rename: exact name 'Manager' ->
    //       'Warehouse'. Username 'manager' and PIN stay unchanged.
    //       A name the user renamed himself is left alone.
    //   (c) Seed merge of the 96 video-menu products (ids 63-158)
    //       from seed.json: an id that already exists is SKIPPED —
    //       existing rows (name/price/stock/photo/PIN) are NEVER
    //       overwritten. New rows come in with stock 0 and a
    //       warehouse branchStocks row. The merge only runs when the
    //       file already holds products (a real v2.0.0 install): a
    //       login-only recovery (0 products) stays empty — the
    //       fresh-seed path owns the empty case.
    //   (d) Any missing v2.1.0 table is created as an empty array.
    //   (e) Missing settings keys are filled with defaults; existing
    //       settings are never changed.
    if (!this.state.settings || !this.state.settings.v210Migrated) {
      try {
        // Safety backup FIRST — but only when there is product data
        // to protect. An empty (or login-only) state has nothing to
        // lose, and writing a backup of it would pollute backups/
        // with an empty file (it also broke the Electron L3b check,
        // which asserts a fresh empty-state app writes NO backup).
        if ((this.state.products || []).length > 0) {
          try { this.backup(); } catch (e) { /* safety backup is best-effort */ }
        }
        let changed = false;
        const users = this.state.appUsers || [];
        const hasCounter = users.some((u) => String(u.username || '').toLowerCase() === 'counter' || u.role === 'Counter Manager');
        if (!hasCounter && users.length > 0) {
          users.push({ id: this.nextId('appUsers'), name: 'Counter Manager', username: 'counter',
            pinHash: this.hashPin('1234'), role: 'Counter Manager', branchId: null, branchName: null,
            isPosOnly: true, isActive: true });
          changed = true;
        }
        const mgrUser = users.find((u) => u.name === 'Manager');
        if (mgrUser) { mgrUser.name = 'Warehouse'; changed = true; }
        const NEW_TABLES = ['sales', 'saleLines', 'heldOrders', 'khataCustomers', 'khataPayments',
          'shifts', 'staff', 'staffAttendance', 'shiftExpenses', 'deletedSales',
          'batches', 'wastage', 'expenses', 'recipes'];
        NEW_TABLES.forEach((t) => {
          if (!Array.isArray(this.state[t])) { this.state[t] = []; changed = true; }
        });
        if ((this.state.products || []).length > 0) {
          try {
            const seedRaw = fs.readFileSync(SEED_FILE, 'utf8');
            const seedParsed = JSON.parse(seedRaw);
            const have = new Set((this.state.products || []).map((p) => String(p.id)));
            (seedParsed.products || []).forEach((sp) => {
              if (Number(sp.id) < 63) return; // only the video-menu rows merge; base 44 are never touched
              if (have.has(String(sp.id))) return;
              this.state.products.push(JSON.parse(JSON.stringify(sp)));
              have.add(String(sp.id));
              changed = true;
            });
          } catch (e) { /* a missing/unreadable seed must never block the migration */ }
        }
        if (!this.state.settings) this.state.settings = {};
        const s = this.state.settings;
        const fill = (k, v) => { if (s[k] == null) { s[k] = v; changed = true; } };
        fill('managerCanSeeCost', false);
        fill('posServiceCharge', { type: 'flat', value: 0 });
        fill('posBillCopies', 1);
        fill('kotEnabled', true);
        fill('kotRemarks', true);
        fill('backupFormatVersion', 2);
        s.v210Migrated = true;
        if (changed) { this.buildIndexes(); try { this.save(); } catch (e) { /* migration lives in memory until the next save */ } }
      } catch (e) { /* a failed migration must never block loading */ }
    }
    // v2.2.0 migration (flag-guarded by settings.v220Migrated, runs
    // exactly once on a v2.1.0 data file, never again). Fresh v2.2.0
    // seeds already carry the flag as true, so this is a no-op there.
    // A SAFETY BACKUP is taken FIRST (only when the file holds
    // products, same rule as v210 — an empty state writes no backup).
    //   (a) New tables dealComponents + expenseCategories created as
    //       [] when missing. Expense categories are SEEDED with the
    //       8 web defaults (Kiraya, Bijli, Gas, Tankhwah, Kharidari,
    //       Marammat, Transport, Mutafarriq) ONLY when the table is
    //       empty — a list the user emptied on purpose stays empty
    //       on later loads because the flag is set (same rule as the
    //       web ensureExpenseCategories: seed only when empty).
    //   (b) Missing settings keys filled with defaults (splitKot,
    //       kotStations, kotPrinterName, billPrinterName,
    //       savedPrinters, printerTestedAt, kotSeq); existing
    //       settings are never changed.
    //   (c) Missing fields filled on EXISTING rows only (never a
    //       value overwritten): products get purchaseUnit/usageUnit/
    //       conversionFactor = null; sales get discountType 'flat',
    //       discountPercent null, saveKotNoPrint false; heldOrders
    //       get saveKotNoPrint false; deletedSales get reason '';
    //       expenses get categoryId null, category '', shiftId null.
    //   (d) No row is ever overwritten — name/price/stock/photo/PIN
    //       untouched; no live transactions are seeded.
    if (!this.state.settings || !this.state.settings.v220Migrated) {
      try {
        if ((this.state.products || []).length > 0) {
          try { this.backup(); } catch (e) { /* safety backup is best-effort */ }
        }
        let changed = false;
        const NEW_TABLES_220 = ['dealComponents', 'expenseCategories'];
        NEW_TABLES_220.forEach((t) => {
          if (!Array.isArray(this.state[t])) { this.state[t] = []; changed = true; }
        });
        if ((this.state.expenseCategories || []).length === 0) {
          this.state.expenseCategories = this.DEFAULT_EXPENSE_CATEGORIES.map((name, i) => ({
            id: i + 1, name, createdAt: new Date().toISOString()
          }));
          changed = true;
        }
        (this.state.products || []).forEach((p) => {
          if (p.purchaseUnit === undefined) { p.purchaseUnit = null; changed = true; }
          if (p.usageUnit === undefined) { p.usageUnit = null; changed = true; }
          if (p.conversionFactor === undefined) { p.conversionFactor = null; changed = true; }
        });
        (this.state.sales || []).forEach((s) => {
          if (s.discountType === undefined) { s.discountType = 'flat'; changed = true; }
          if (s.discountPercent === undefined) { s.discountPercent = null; changed = true; }
          if (s.saveKotNoPrint === undefined) { s.saveKotNoPrint = false; changed = true; }
        });
        (this.state.heldOrders || []).forEach((h) => {
          if (h.saveKotNoPrint === undefined) { h.saveKotNoPrint = false; changed = true; }
        });
        (this.state.deletedSales || []).forEach((d) => {
          if (d.reason === undefined) { d.reason = ''; changed = true; }
        });
        (this.state.expenses || []).forEach((e) => {
          if (e.categoryId === undefined) { e.categoryId = null; changed = true; }
          if (e.category === undefined) { e.category = ''; changed = true; }
          if (e.shiftId === undefined) { e.shiftId = null; changed = true; }
        });
        if (!this.state.settings) this.state.settings = {};
        const s220 = this.state.settings;
        const fill220 = (k, v) => { if (s220[k] == null) { s220[k] = v; changed = true; } };
        fill220('splitKot', false);
        fill220('kotStations', []);
        fill220('kotPrinterName', '');
        fill220('billPrinterName', '');
        fill220('savedPrinters', []);
        fill220('printerTestedAt', null);
        fill220('kotSeq', {});
        s220.v220Migrated = true;
        if (changed) { this.buildIndexes(); try { this.save(); } catch (e) { /* migration lives in memory until the next save */ } }
      } catch (e) { /* a failed migration must never block loading */ }
    }
    // v2.3.0 migration (flag-guarded by settings.v230Migrated, runs
    // exactly once on a v2.2.0 data file, never again). Fresh v2.3.0
    // seeds already carry the flag as true, so this is a no-op there.
    // A SAFETY BACKUP is taken FIRST (only when the file holds
    // products, same rule as v210/v220 — an empty state writes no
    // backup).
    //   (a) New table `tables` created as [] when missing, then
    //       SEEDED with the 9 defaults (Table 1-9, ids 1-9) ONLY
    //       when the table is empty.
    //   (b) Missing fields filled on EXISTING rows only (never a
    //       value overwritten): products get foodCost = null; sales
    //       + heldOrders get waiterName/riderName = null.
    //   (c) Missing settings keys filled with defaults
    //       (confirmationBill true, phone2 ''); existing settings
    //       are never changed.
    //   (d) No row is ever overwritten — name/price/stock/photo/PIN
    //       untouched; no live transactions are seeded.
    if (!this.state.settings || !this.state.settings.v230Migrated) {
      try {
        if ((this.state.products || []).length > 0) {
          try { this.backup(); } catch (e) { /* safety backup is best-effort */ }
        }
        let changed = false;
        if (!Array.isArray(this.state.tables)) { this.state.tables = []; changed = true; }
        if ((this.state.tables || []).length === 0) {
          this.state.tables = this.DEFAULT_TABLES.map((name, i) => ({ id: i + 1, name }));
          changed = true;
        }
        (this.state.products || []).forEach((p) => {
          if (p.foodCost === undefined) { p.foodCost = null; changed = true; }
        });
        (this.state.sales || []).forEach((s) => {
          if (s.waiterName === undefined) { s.waiterName = null; changed = true; }
          if (s.riderName === undefined) { s.riderName = null; changed = true; }
        });
        (this.state.heldOrders || []).forEach((h) => {
          if (h.waiterName === undefined) { h.waiterName = null; changed = true; }
          if (h.riderName === undefined) { h.riderName = null; changed = true; }
        });
        if (!this.state.settings) this.state.settings = {};
        const s230 = this.state.settings;
        const fill230 = (k, v) => { if (s230[k] == null) { s230[k] = v; changed = true; } };
        fill230('confirmationBill', true);
        fill230('phone2', '');
        s230.v230Migrated = true;
        if (changed) { this.buildIndexes(); try { this.save(); } catch (e) { /* migration lives in memory until the next save */ } }
      } catch (e) { /* a failed migration must never block loading */ }
    }
    // Field defaults for older rows (idempotent, runs every load):
    // products without expiryTracked behave as not tracked, and
    // without costPrice as "no production cost yet". No row is ever
    // overwritten — only a missing field is filled.
    (this.state.products || []).forEach((p) => {
      if (p.expiryTracked == null) p.expiryTracked = false;
      if (p.costPrice === undefined) p.costPrice = null;
      if (p.purchaseUnit === undefined) p.purchaseUnit = null;
      if (p.usageUnit === undefined) p.usageUnit = null;
      if (p.conversionFactor === undefined) p.conversionFactor = null;
      if (p.foodCost === undefined) p.foodCost = null;
    });
    // v2.3.0 field defaults (same rule: fill only when missing).
    (this.state.sales || []).forEach((s) => {
      if (s.discountType === undefined) s.discountType = 'flat';
      if (s.discountPercent === undefined) s.discountPercent = null;
      if (s.saveKotNoPrint === undefined) s.saveKotNoPrint = false;
      if (s.waiterName === undefined) s.waiterName = null;
      if (s.riderName === undefined) s.riderName = null;
    });
    (this.state.heldOrders || []).forEach((h) => {
      if (h.saveKotNoPrint === undefined) h.saveKotNoPrint = false;
      if (h.waiterName === undefined) h.waiterName = null;
      if (h.riderName === undefined) h.riderName = null;
    });
    (this.state.deletedSales || []).forEach((d) => {
      if (d.reason === undefined) d.reason = '';
    });
    (this.state.expenses || []).forEach((e) => {
      if (e.categoryId === undefined) e.categoryId = null;
      if (e.category === undefined) e.category = '';
      if (e.shiftId === undefined) e.shiftId = null;
    });
    // Settings defaults for older data files.
    if (!this.state.settings) this.state.settings = {};
    if (this.state.settings.sessionTimeoutMinutes == null) this.state.settings.sessionTimeoutMinutes = 15;
    if (this.state.settings.lowStockNotifications == null) this.state.settings.lowStockNotifications = true;
    if (this.state.settings.defaultLowStockLimit == null) this.state.settings.defaultLowStockLimit = null;
    if (!this.state.settings.currency) this.state.settings.currency = 'PKR';
    if (this.state.settings.managerCanSeeCost == null) this.state.settings.managerCanSeeCost = false;
    if (this.state.settings.posServiceCharge == null) this.state.settings.posServiceCharge = { type: 'flat', value: 0 };
    if (this.state.settings.posBillCopies == null) this.state.settings.posBillCopies = 1;
    if (this.state.settings.kotEnabled == null) this.state.settings.kotEnabled = true;
    if (this.state.settings.kotRemarks == null) this.state.settings.kotRemarks = true;
    if (this.state.settings.backupFormatVersion == null) this.state.settings.backupFormatVersion = 2;
    if (this.state.settings.splitKot == null) this.state.settings.splitKot = false;
    if (!Array.isArray(this.state.settings.kotStations)) this.state.settings.kotStations = [];
    if (this.state.settings.kotPrinterName == null) this.state.settings.kotPrinterName = '';
    if (this.state.settings.billPrinterName == null) this.state.settings.billPrinterName = '';
    if (!Array.isArray(this.state.settings.savedPrinters)) this.state.settings.savedPrinters = [];
    if (this.state.settings.printerTestedAt === undefined) this.state.settings.printerTestedAt = null;
    if (this.state.settings.kotSeq == null || typeof this.state.settings.kotSeq !== 'object') this.state.settings.kotSeq = {};
    if (this.state.settings.confirmationBill == null) this.state.settings.confirmationBill = true;
    if (this.state.settings.phone2 == null) this.state.settings.phone2 = '';
    if (!Array.isArray(this.state.dealComponents)) this.state.dealComponents = [];
    if (!Array.isArray(this.state.expenseCategories)) this.state.expenseCategories = [];
    if (!Array.isArray(this.state.tables)) this.state.tables = [];
    this.buildIndexes();
    return this.state;
  },

  // Atomic save: keep a .bak copy of the last good file, write to a temp
  // file in the same folder, then rename over the real file, so a crash
  // mid-write never leaves a half file. Indexes are rebuilt first so
  // they always match the state that was just saved.
  save() {
    fs.mkdirSync(dataDir, { recursive: true });
    this.buildIndexes();
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    // Preserve the previous good file as .bak before replacing it.
    try {
      if (fs.existsSync(DATA_FILE)) {
        const prev = fs.readFileSync(DATA_FILE, 'utf8');
        JSON.parse(prev); // only back up a file that parses
        fs.writeFileSync(BAK_FILE, prev, 'utf8');
      }
    } catch (e) { /* a corrupt previous file is not worth backing up */ }
    fs.renameSync(tmpFile, DATA_FILE);
  },

  // Atomic write of the current state WITHOUT touching the .bak copy.
  // Used after a recovery: the file on disk is corrupt or empty, and it
  // must never become the "last good" .bak copy.
  _saveRecovered() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  },

  nextId(collection) {
    const idx = this._idx();
    if (typeof idx.maxId[collection] === 'number') return idx.maxId[collection] + 1;
    const rows = this.state[collection] || [];
    let max = 0;
    for (const row of rows) {
      if (typeof row.id === 'number' && row.id > max) max = row.id;
    }
    return max + 1;
  },

  hashPin(pin) {
    return crypto.createHash('sha256').update(String(pin) + ':sahara-bakers-salt').digest('hex');
  },

  checkPin(user, pin) {
    if (!user || !user.pinHash) return false;
    return user.pinHash === this.hashPin(pin);
  },

  /* ---------- PIN brute-force protection ---------- */
  // After LOCKOUT_AFTER consecutive wrong PINs for one username, that
  // login is locked for LOCKOUT_MINUTES minutes. The counter and the
  // lock live in state.loginSecurity (the local data file), so restarting
  // the app does NOT reset them. A successful login clears the counter.
  LOCKOUT_AFTER: 5,
  LOCKOUT_MINUTES: 15,
  _loginSecurity() {
    if (!this.state.loginSecurity || typeof this.state.loginSecurity !== 'object') this.state.loginSecurity = {};
    return this.state.loginSecurity;
  },
  _loginSecKey(username) { return String(username == null ? '' : username).trim().toLowerCase(); },
  // { locked: bool, attempts: n, remainingMs, remainingMinutes }
  isLoginLocked(username) {
    const sec = this._loginSecurity();
    const rec = sec[this._loginSecKey(username)];
    if (!rec) return { locked: false, attempts: 0, remainingMs: 0, remainingMinutes: 0 };
    if (rec.lockedUntil && Date.now() >= rec.lockedUntil) {
      delete sec[this._loginSecKey(username)];
      try { this.save(); } catch (e) { /* lock clears on next load */ }
      return { locked: false, attempts: 0, remainingMs: 0, remainingMinutes: 0 };
    }
    if (rec.lockedUntil) {
      const remainingMs = rec.lockedUntil - Date.now();
      return { locked: true, attempts: rec.attempts || 0, remainingMs: remainingMs, remainingMinutes: Math.max(1, Math.ceil(remainingMs / 60000)) };
    }
    return { locked: false, attempts: rec.attempts || 0, remainingMs: 0, remainingMinutes: 0 };
  },
  // Call after a wrong PIN. Returns { locked: bool, attempts: n }.
  recordFailedLogin(username) {
    const sec = this._loginSecurity();
    const key = this._loginSecKey(username);
    const rec = sec[key] || { attempts: 0, lockedUntil: null };
    rec.attempts = (rec.attempts || 0) + 1;
    let locked = false;
    if (rec.attempts >= this.LOCKOUT_AFTER) {
      rec.lockedUntil = Date.now() + this.LOCKOUT_MINUTES * 60 * 1000;
      locked = true;
    }
    sec[key] = rec;
    try { this.save(); } catch (e) { /* counter lives in memory until the next save */ }
    return { locked: locked, attempts: rec.attempts };
  },
  // Call after a successful login — resets the counter to zero.
  recordSuccessfulLogin(username) {
    const sec = this._loginSecurity();
    const key = this._loginSecKey(username);
    if (sec[key]) {
      delete sec[key];
      try { this.save(); } catch (e) { /* cleared on next load */ }
    }
  },

  /* ---------- uniqueness (data layer — never UI-only) ---------- */
  // Returns { ok: true } or { ok: false, message } (Roman Urdu).
  // Empty values are ignored. excludeId skips the record being edited.
  checkUniqueness(collection, record, excludeId) {
    const same = (a, b) => String(a) === String(b);
    if (collection === 'products') {
      if (record.sku && String(record.sku).trim()) {
        const hit = this.productBySku(record.sku);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye SKU pehle se mojood hai (' + (hit.name || '') + ') — duplicate SKU allow nahi hai.' };
      }
      if (record.barcode && String(record.barcode).trim()) {
        const hit = this.productByBarcode(record.barcode);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye Barcode pehle se mojood hai (' + (hit.name || '') + ') — duplicate barcode allow nahi hai.' };
      }
    }
    if (collection === 'suppliers') {
      if (record.name && String(record.name).trim()) {
        const hit = this._idx().supplierByName.get(String(record.name).trim().toLowerCase());
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Is naam ka supplier pehle se mojood hai.' };
      }
    }
    if (collection === 'appUsers') {
      if (record.username && String(record.username).trim()) {
        const hit = this.userByUsername(record.username);
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye username pehle se mojood hai — koi aur username chunein.' };
      }
    }
    if (collection === 'branches') {
      if (record.name && String(record.name).trim()) {
        const hit = (this.state.branches || []).find((b) => String(b.name).trim().toLowerCase() === String(record.name).trim().toLowerCase());
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Is naam ki branch pehle se mojood hai.' };
      }
    }
    if (collection === 'purchases') {
      if (record.invoiceNo && String(record.invoiceNo).trim()) {
        const hit = (this.state.purchases || []).find((p) => String(p.invoiceNo || '').trim().toLowerCase() === String(record.invoiceNo).trim().toLowerCase());
        if (hit && !same(hit.id, excludeId)) return { ok: false, message: 'Ye invoice number pehle se mojood hai — duplicate invoice number allow nahi hai.' };
      }
    }
    return { ok: true };
  },

  /* ---------- backup (verified, keeps last 7) ---------- */
  backup() {
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const now = new Date();
      const stamp = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') +
        '_' + String(now.getHours()).padStart(2, '0') + '-' + String(now.getMinutes()).padStart(2, '0') + '-' + String(now.getSeconds()).padStart(2, '0') +
        '-' + String(now.getMilliseconds()).padStart(3, '0');
      const file = path.join(BACKUP_DIR, 'sahara-bakers-backup-' + stamp + '.json');
      // Two backups in the same millisecond must never overwrite each
      // other — suffix until the name is free.
      let dest = file, n = 0;
      while (fs.existsSync(dest)) { n += 1; dest = path.join(BACKUP_DIR, 'sahara-bakers-backup-' + stamp + '-' + n + '.json'); }
      const payload = JSON.stringify(this.state, null, 2);
      fs.writeFileSync(dest, payload, 'utf8');
      // Verify: read it back and parse it. A backup that cannot be read
      // back is not a backup.
      const check = JSON.parse(fs.readFileSync(dest, 'utf8'));
      if (!check || !Array.isArray(check.products)) throw new Error('Backup verify nahi hua');
      // Prune to the newest MAX_BACKUPS files.
      const files = fs.readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith('sahara-bakers-backup-') && f.endsWith('.json'))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      files.slice(MAX_BACKUPS).forEach((f) => { try { fs.unlinkSync(path.join(BACKUP_DIR, f.name)); } catch (e) { /* ignore */ } });
      return { ok: true, path: dest, name: path.basename(dest), at: now.toISOString() };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  },

  backupInfo() {
    try {
      if (!fs.existsSync(BACKUP_DIR)) return { lastBackup: null, count: 0, files: [] };
      const files = fs.readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith('sahara-bakers-backup-') && f.endsWith('.json'))
        .map((f) => {
          const st = fs.statSync(path.join(BACKUP_DIR, f));
          return { name: f, path: path.join(BACKUP_DIR, f), at: st.mtime.toISOString(), size: st.size };
        })
        .sort((a, b) => (b.at < a.at ? -1 : 1));
      return { lastBackup: files.length ? files[0].at : null, count: files.length, files };
    } catch (e) {
      return { lastBackup: null, count: 0, files: [], error: e && e.message ? e.message : String(e) };
    }
  },

  // The NEWEST backup is not trusted blindly — after a data loss it can
  // itself be the empty state. Scan backups newest-first and take the
  // first one that actually holds data: products present (a real backup
  // always has products and branches). If no backup has products, fall
  // back to the newest backup that at least has logins.
  // Returns { ok, name, at, state, products, logins } or { ok: false }.
  newestGoodBackup() {
    const info = this.backupInfo();
    let loginFallback = null;
    for (const f of info.files) {
      let parsed = null;
      try { parsed = JSON.parse(fs.readFileSync(f.path, 'utf8')); } catch (e) { continue; }
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.products) || !Array.isArray(parsed.branches)) continue;
      const logins = Array.isArray(parsed.appUsers) ? parsed.appUsers.length : 0;
      if (parsed.products.length > 0) {
        return { ok: true, name: f.name, at: f.at, state: Object.assign(emptyState(), parsed),
          products: parsed.products.length, logins };
      }
      if (!loginFallback && logins > 0) {
        loginFallback = { ok: true, name: f.name, at: f.at, state: Object.assign(emptyState(), parsed),
          products: 0, logins };
      }
    }
    return loginFallback || { ok: false };
  },

  // Replace current data with the newest GOOD backup (the newest backup
  // can itself be the empty state — it is skipped, never restored).
  // Returns { ok, at, name, products, logins } or { ok: false, message }.
  restoreLatestBackup() {
    const info = this.backupInfo();
    if (!info.files.length) return { ok: false, message: 'Koi backup nahi mila — pehle backup banayein.' };
    // Read the good backup into memory FIRST: the safety backup below
    // writes a new file and prunes to the last 7, which must never be
    // able to push the good backup out before it is read.
    const good = this.newestGoodBackup();
    if (!good.ok) return { ok: false, message: 'Koi acha backup nahi mila — tamam backups khaali hain ya kharab hain.' };
    try {
      // Keep a safety copy of the current (possibly broken) state first.
      try { this.backup(); } catch (e) { /* ignore */ }
      this.state = good.state;
      if (this.state.settings.sessionTimeoutMinutes == null) this.state.settings.sessionTimeoutMinutes = 15;
      this.save();
      return { ok: true, at: good.at, name: good.name, products: good.products, logins: good.logins };
    } catch (e) {
      return { ok: false, message: 'Backup restore nahi ho saka: ' + (e && e.message ? e.message : 'unknown error') };
    }
  },

  /* ---------- roles ---------- */
  requireRole(user, roles, action) {
    const role = user && user.role;
    if (!user || roles.indexOf(role) === -1) {
      throw new Error('Is kaam ki permission nahi hai' + (action ? ' — ' + action : ''));
    }
    return true;
  },

  /* ---------- Stock Transfer Bill values ---------- */
  // Per-item values for a transfer, from the line's stamped unitPrice
  // when present, else the product's CURRENT price (old transfers
  // carry no stamp, so the current price is the fallback — a line
  // whose stamp is null AND whose current price is null contributes
  // value null). No price is ever invented: a product with price null
  // contributes value null and sets the priceMissing flag so the UI
  // can say so plainly. The bill is about stock GIVEN, so quantities
  // are the dispatched qty. Cost = qty x purchasePrice (null when the
  // item has no purchase price); margin = value - cost when both are
  // known, else null. Read-only — no transfer record is ever changed.
  // Returns { rows: [{productId, name, qty, unit, price, lineValue,
  // priceMissing, costPrice, lineCost, lineMargin, marginKnown}],
  // totals: {qty, value, valueKnown, cost, costKnown, margin,
  // marginKnown}, priceMissing }.
  transferBillValues(transfer, products) {
    var byId = {};
    (products || []).forEach(function (p) { byId[String(p.id)] = p; });
    var rows = [];
    var totals = { qty: 0, value: 0, valueKnown: true, cost: 0, costKnown: true, margin: 0, marginKnown: true };
    var priceMissing = false;
    (transfer && Array.isArray(transfer.items) ? transfer.items : []).forEach(function (it) {
      var prod = it.productId != null ? byId[String(it.productId)] : null;
      var qty = Number(it.qty) || 0;
      // Stamped supply value wins; current price is the fallback for
      // pre-v2.1.0 transfers whose lines carry no stamp.
      var price = (it.unitPrice != null && !isNaN(Number(it.unitPrice))) ? Number(it.unitPrice)
        : (prod && prod.price != null ? Number(prod.price) : null);
      if (qty > 0 && (price == null || isNaN(price))) priceMissing = true;
      var costPrice = (prod && prod.purchasePrice != null && !isNaN(Number(prod.purchasePrice))) ? Number(prod.purchasePrice) : null;
      if (qty > 0 && costPrice == null) totals.costKnown = false;
      var row = {
        productId: it.productId != null ? String(it.productId) : null,
        name: (prod && prod.name) || it.name || it.productName || 'Item',
        unit: (prod && prod.unit) || it.unit || '',
        qty: qty, price: price,
        lineValue: price == null ? null : qty * price,
        priceMissing: price == null,
        costPrice: costPrice,
        lineCost: costPrice == null ? null : qty * costPrice,
        lineMargin: (price == null || costPrice == null) ? null : (qty * price - qty * costPrice),
        marginKnown: price != null && costPrice != null
      };
      rows.push(row);
      totals.qty += qty;
      if (row.lineValue != null) totals.value += row.lineValue;
      else totals.valueKnown = false;
      if (row.lineCost != null) totals.cost += row.lineCost;
      else totals.marginKnown = false;
      if (row.lineMargin != null) totals.margin += row.lineMargin;
      else totals.marginKnown = false;
    });
    if (!totals.costKnown) totals.cost = null;
    if (!totals.marginKnown) totals.margin = null;
    // When a value is unknown the partial sum stays, but
    // valueKnown=false says plainly that it is incomplete.
    return { rows: rows, totals: totals, priceMissing: priceMissing };
  },

  // Bill number for a production: PB-0001, PB-0002, ... (id-based,
  // same pattern as the transfer bill SB-XXXX).
  productionBillNo(production) {
    return 'PB-' + String(production.id == null ? '' : production.id).padStart(4, '0');
  },

  // Raw -> Finish production, as ONE validated transaction.
  //   completeProduction({ finishProductId, finishQty, lines, createdBy, clientRef, warehouseBranchId, user, recipeId })
  //   lines: [{ productId, qty }] — raw items and the quantity of
  //   each used. warehouseBranchId defaults to DB.WAREHOUSE_ID
  //   (the real Warehouse location, separate from the 3 branches).
  //   user: the login doing the production (role 'Owner' is REJECTED
  //   — the Owner never produces; Warehouse does). When no user is
  //   passed (tests / legacy callers) the role check is skipped.
  //   recipeId: when lines are omitted, the saved recipe's lines
  //   are used instead.
  // Validation runs FIRST and rejects the whole cart when ANY line
  // is short — over-stock is rejected with NO stock moved at all.
  // On success: raw is deducted at the Warehouse, the finish is
  // added at the Warehouse, one stockMovement per leg is recorded
  // (clientRef deduped, so a double submit cannot double-count),
  // and a production record is stored with the bill number.
  // Costing uses each raw item's purchasePrice; a line whose
  // purchasePrice is null contributes no cost and makes costKnown
  // false — no cost is ever invented. costPerUnit = totalCost /
  // finishQty when the full cost is known, else null. When costKnown,
  // the finish item's costPrice is set to costPerUnit — production
  // is the ONLY writer of costPrice (no UI edit ever touches it).
  // Returns { ok: true, production } or { ok: false, message }.
  completeProduction(opts) {
    const finishQty = Number(opts && opts.finishQty) || 0;
    let lines = (opts && Array.isArray(opts.lines)) ? opts.lines : [];
    const warehouseId = (opts && opts.warehouseBranchId != null) ? opts.warehouseBranchId : this.WAREHOUSE_ID;
    // Owner gate: the Owner never runs production (web v53 rule).
    const callerRole = (opts && opts.user && opts.user.role) || (opts && opts.callerRole) || null;
    if (callerRole === 'Owner') return { ok: false, message: 'Owner production nahi kar sakta — production Warehouse ka kaam hai.' };
    // Recipe lines: when no ad-hoc lines are given, a saved recipe
    // supplies them (quantities are per-batch as stored on the recipe).
    if (lines.length === 0 && opts && opts.recipeId != null) {
      const recipe = (this.state.recipes || []).find((r) => String(r.id) === String(opts.recipeId));
      if (!recipe) return { ok: false, message: 'Recipe nahi mili.' };
      lines = (recipe.lines || []).map((l) => ({ productId: l.productId, qty: l.qty }));
    }
    const finish = this.productById(opts && opts.finishProductId);
    if (!finish) return { ok: false, message: 'Finish item nahi mila — pehle finish item chunein.' };
    if (finish.type !== 'finished') return { ok: false, message: '"' + (finish.name || '') + '" finish item nahi hai — Production sirf Finish Goods ke liye hai.' };
    if (!finishQty || finishQty <= 0) return { ok: false, message: 'Bani hui miqdaar durust likhein (0 se zyada).' };
    if (lines.length === 0) return { ok: false, message: 'Pehle cart mein kam az kam aik raw item add karein.' };
    // Idempotency FIRST (before the stock check): the same clientRef
    // completed before returns the original production instead of
    // producing twice. A retry after success would otherwise fail
    // the stock check, because the raw is already deducted.
    const clientRef = (opts && opts.clientRef) || null;
    if (clientRef) {
      const prev = (this.state.productions || []).find((p) => p.clientRef === clientRef);
      if (prev) return { ok: true, production: prev, duplicate: true };
    }
    // ---- validate every line BEFORE moving anything ----
    const checked = [];
    for (const ln of lines) {
      const qty = Number(ln.qty) || 0;
      const raw = this.productById(ln.productId);
      if (!raw) return { ok: false, message: 'Raw item nahi mila (id ' + ln.productId + ').' };
      if (raw.type !== 'raw') return { ok: false, message: '"' + (raw.name || '') + '" raw item nahi hai.' };
      if (!qty || qty <= 0) return { ok: false, message: '"' + (raw.name || '') + '" ki miqdaar durust likhein.' };
      const avail = this.stockOf(raw, warehouseId);
      if (qty > avail && !(this.state.settings && this.state.settings.allowNegativeStock)) {
        return { ok: false, message: '"' + (raw.name || '') + '" ka itna stock nahi hai — godown mein sirf ' + avail + ' ' + (raw.unit || '') + ' hai, aap ne ' + qty + ' manga hai. Kuch bhi move nahi hua.' };
      }
      const pp = (raw.purchasePrice != null && !isNaN(Number(raw.purchasePrice))) ? Number(raw.purchasePrice) : null;
      checked.push({ productId: raw.id, name: raw.name, qty, unit: raw.unit || '', purchasePrice: pp, lineCost: pp == null ? null : qty * pp, availableBefore: avail });
    }
    const totalCost = checked.reduce((a, l) => a + (l.lineCost == null ? 0 : l.lineCost), 0);
    const costKnown = checked.every((l) => l.lineCost != null);
    const id = this.nextId('productions');
    const billNo = 'PB-' + String(id).padStart(4, '0');
    const now = new Date().toISOString();
    const createdBy = (opts && opts.createdBy) || '';
    const remainingRaw = checked.map((l) => {
      const raw = this.productById(l.productId);
      return { productId: l.productId, name: l.name, unit: l.unit, usedQty: l.qty, remaining: this.stockOf(raw, warehouseId) - l.qty };
    });
    // ---- apply: deduct raw, add finish, record movements ----
    checked.forEach((l) => {
      const raw = this.productById(l.productId);
      this.setStock(raw, warehouseId, this.stockOf(raw, warehouseId) - l.qty);
      this.addMovement({ productId: raw.id, productName: raw.name, branchId: warehouseId, qty: -l.qty,
        reason: 'Production ' + billNo + ' — ' + finish.name + ' banane mein use hua', user: createdBy,
        reference: billNo, clientRef: clientRef ? clientRef + ':raw:' + raw.id : null });
    });
    this.setStock(finish, warehouseId, this.stockOf(finish, warehouseId) + finishQty);
    this.addMovement({ productId: finish.id, productName: finish.name, branchId: warehouseId, qty: finishQty,
      reason: 'Production ' + billNo + ' — tayyar hua', user: createdBy,
      reference: billNo, clientRef: clientRef ? clientRef + ':finish:' + finish.id : null });
    const finalFinishStock = this.stockOf(finish, warehouseId);
    const production = {
      id, billNo, date: now, finishProductId: finish.id, finishName: finish.name,
      finishQty, finishUnit: finish.unit || '',
      lines: checked, totalCost, costKnown,
      costPerUnit: costKnown && finishQty > 0 ? totalCost / finishQty : null,
      remainingRaw, finalFinishStock, warehouseBranchId: warehouseId,
      createdBy, clientRef, recipeId: (opts && opts.recipeId) || null
    };
    if (!Array.isArray(this.state.productions)) this.state.productions = [];
    this.state.productions.unshift(production);
    // Production is the ONLY writer of products.costPrice: when the
    // full cost is known, the finish item's cost becomes the
    // per-unit production cost. When cost is unknown, the old
    // costPrice (if any) is left exactly as it was.
    if (production.costKnown && production.costPerUnit != null) {
      finish.costPrice = production.costPerUnit;
    }
    return { ok: true, production };
  },

  /* ---------- stock ---------- */
  // Total stock of a product across branches when branchId is omitted;
  // the stock held at one branch when it is given.
  stockOf(product, branchId) {
    if (!product) return 0;
    if (branchId === undefined || branchId === null) {
      if (typeof product.stock === 'number') return product.stock;
      return (product.branchStocks || []).reduce((sum, b) => sum + (b.qty || 0), 0);
    }
    const row = (product.branchStocks || []).find(b => b.branchId === branchId);
    return row ? row.qty : 0;
  },

  setStock(product, branchId, qty) {
    if (!product) return;
    qty = Math.max(0, Number(qty) || 0);
    product.branchStocks = product.branchStocks || [];
    const row = product.branchStocks.find(b => b.branchId === branchId);
    if (row) {
      row.qty = qty;
    } else {
      product.branchStocks.push({ branchId, qty });
    }
    this.recalcProductStock(product);
  },

  // Duplicate-stock-entry protection: a movement that carries a
  // clientRef (one stable id per transaction leg, e.g. a production
  // or transfer leg) is recorded at most ONCE — a second add with
  // the same clientRef returns the existing record and moves no
  // stock. Movements without a clientRef behave exactly as before.
  addMovement(movement) {
    if (movement && movement.clientRef) {
      const dup = (this.state.stockMovements || []).find((m) => m.clientRef === movement.clientRef);
      if (dup) return dup;
    }
    const now = new Date().toISOString();
    const record = {
      id: this.nextId('stockMovements'),
      productId: movement.productId,
      productName: movement.productName || '',
      branchId: movement.branchId !== undefined ? movement.branchId : null,
      qty: movement.qty,
      date: movement.date || now,
      reason: movement.reason || '',
      user: movement.user || '',
      reference: movement.reference || '',
      clientRef: movement.clientRef || null
    };
    this.state.stockMovements.push(record);
    // Keep the movement index in step without a full rebuild.
    const idx = this.indexes;
    if (idx) {
      const key = record.branchId == null ? 'all' : String(record.branchId);
      const keys = key === 'all' ? ['all'] : [key, 'all'];
      keys.forEach((k) => {
        if (!idx.movementsByBranch.has(k)) idx.movementsByBranch.set(k, []);
        idx.movementsByBranch.get(k).push(record);
      });
      if (typeof idx.maxId.stockMovements !== 'number' || record.id > idx.maxId.stockMovements) idx.maxId.stockMovements = record.id;
    }
    return record;
  },

  // ---- "Sold" per branch (Branches screen) ----
  // A stock movement counts as a SALE only when it is an explicit
  // Stock Out: a negative movement that is NOT a transfer leg and
  // NOT a production leg. Stock movements carry no `kind` field, so
  // the rule is decided by the movement's reason prefix — the only
  // marker each writer sets (see completeProduction and
  // transfer.js). In particular, production raw consumption
  // (reason 'Production PB-0001 — ...', recorded at the Warehouse)
  // is NOT a sale: the raw was consumed to make a finish
  // item, not sold. Counting it as sold inflated the "Sold"
  // figure for the location holding the raw stock. The same
  // applies to stock corrections from item edits (reasons
  // 'Raw Item Edit — stock set' / 'Finish Item Edit — stock
  // set', written by raw.js and finished.js when an edit changes
  // a quantity): a correction is not a sale either. Positive
  // movements (stock in, finish produced) never count as sold.
  isSaleMovement(m) {
    if (!m || Number(m.qty) >= 0) return false;
    const reason = String(m.reason || '');
    if (reason.indexOf('Transfer') === 0) return false; // transfer leg, not a sale
    if (reason.indexOf('Production') === 0) return false; // production consumption, not a sale
    if (reason.indexOf('Raw Item Edit') === 0) return false; // stock correction, not a sale
    if (reason.indexOf('Finish Item Edit') === 0) return false; // stock correction, not a sale
    if (reason.indexOf('Wastage') === 0) return false; // wastage, not a sale
    if (reason.indexOf('Sale') === 0) return true; // counter sale (Sale SL-0001 — ...)
    return true;
  },

  // Total units sold at one branch: |qty| of that branch's sale
  // movements only (see isSaleMovement). Used by the Branches
  // screen; kept here (not in branches.js) so the rule is defined
  // once and unit-testable from the Node DB suite.
  soldQtyForBranch(branchId) {
    return (this.state.stockMovements || [])
      .filter((m) => String(m.branchId) === String(branchId) && this.isSaleMovement(m))
      .reduce((a, m) => a + Math.abs(Number(m.qty) || 0), 0);
  },

  movementsInRange(fromISO, toISO, branchId) {
    const idx = this._idx();
    const key = branchId == null || branchId === 'all' ? 'all' : String(branchId);
    let arr = idx.movementsByBranch.get(key) || [];
    if (key !== 'all') {
      const extra = (idx.movementsByBranch.get('all') || []).filter((m) => m.branchId == null);
      arr = arr.concat(extra);
    }
    const from = fromISO ? String(fromISO).slice(0, 10) : null;
    const to = toISO ? String(toISO).slice(0, 10) : null;
    if (!from && !to) return arr.slice();
    return arr.filter((m) => {
      const d = String(m.date || '').slice(0, 10);
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
  },

  // Recompute a product's total stock from its per-branch stocks.
  recalcProductStock(product) {
    if (!product) return 0;
    product.stock = (product.branchStocks || []).reduce((sum, b) => sum + (b.qty || 0), 0);
    return product.stock;
  },

  // Low-stock limit for one item: the item's own limit wins; otherwise
  // the Settings default; null means no limit set.
  lowLimitFor(product) {
    if (!product) return null;
    if (product.lowThreshold != null && product.lowThreshold !== '') return Number(product.lowThreshold);
    const s = this.state.settings || {};
    if (s.defaultLowStockLimit != null && s.defaultLowStockLimit !== '') return Number(s.defaultLowStockLimit);
    return null;
  },
  isLowStock(product, branchId) {
    const lim = this.lowLimitFor(product);
    if (lim == null || isNaN(lim)) return false;
    return this.stockOf(product, branchId) <= lim;
  },

  /* ================= v2.1.0 — helpers ================= */
  _ensureColl(name) {
    if (!Array.isArray(this.state[name])) this.state[name] = [];
    return this.state[name];
  },
  // Keep the cached max-id index in step after an insert, so a
  // second nextId() in the same call (e.g. several sale lines in
  // one sale) never hands out the same id twice.
  _noteId(coll, id) {
    const idx = this.indexes;
    if (idx && typeof id === 'number' && (typeof idx.maxId[coll] !== 'number' || id > idx.maxId[coll])) idx.maxId[coll] = id;
  },
  // Local YYYY-MM-DD (the app works in the shop's local day).
  _todayLocal(d) {
    const dt = d instanceof Date ? d : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  },
  _dayOf(iso) { return String(iso || '').slice(0, 10); },
  _addDays(dayStr, n) {
    const d = new Date(dayStr + 'T12:00:00');
    d.setDate(d.getDate() + n);
    return this._todayLocal(d);
  },
  // Date range for a chip: 'today' | 'yesterday' | 'thisWeek' |
  // 'thisMonth'. Returns { from, to } as local YYYY-MM-DD.
  dateRangeFor(chip) {
    const today = this._todayLocal();
    if (chip === 'yesterday') { const y = this._addDays(today, -1); return { from: y, to: y }; }
    if (chip === 'thisWeek') {
      const d = new Date(today + 'T12:00:00');
      const dow = (d.getDay() + 6) % 7; // Monday = 0
      return { from: this._addDays(today, -dow), to: today };
    }
    if (chip === 'thisMonth') return { from: today.slice(0, 8) + '01', to: today };
    return { from: today, to: today };
  },

  /* ================= v2.1.0 — items & cost gating ================= */
  // CENTRAL item patcher — every item edit in the app must go through
  // this. purchasePrice AND costPrice are ALWAYS dropped from the
  // patch, for Owner and non-Owner alike: purchasePrice changes only
  // via DB.setItemCostPrice (Owner-only), costPrice only via
  // production (DB.completeProduction). Returns { ok, product } or
  // { ok: false, message }.
  updateItem(productId, patch, user) {
    const product = this.productById(productId);
    if (!product) return { ok: false, message: 'Item nahi mila.' };
    const clean = Object.assign({}, patch || {});
    delete clean.purchasePrice;
    delete clean.costPrice;
    delete clean.id;
    delete clean.stock;
    delete clean.branchStocks;
    const allowed = ['name', 'price', 'category', 'type', 'unit', 'sku', 'barcode', 'lowThreshold', 'status', 'image', 'expiryTracked',
      // v2.2.0 (I2): purchase→usage unit pair. purchaseUnit/usageUnit
      // are free text (max 30 chars); conversionFactor is > 0 or null
      // (null = 1). purchasePrice/costPrice are still always dropped.
      'purchaseUnit', 'usageUnit', 'conversionFactor',
      // v2.3.0 (P3-8/I7): foodCost — number >= 0, ya null (clear).
      // purchasePrice/costPrice ki tarah drop NAHI hota; foodCost
      // ka profit/costing par koi asar nahi (dekhein foodCostFor).
      'foodCost'];
    const next = {};
    allowed.forEach((k) => { if (clean[k] !== undefined) next[k] = clean[k]; });
    if (next.name != null && String(next.name).trim() === '') return { ok: false, message: 'Item ka naam khaali nahi ho sakta.' };
    if (next.price != null && (isNaN(Number(next.price)) || Number(next.price) < 0)) return { ok: false, message: 'Price durust likhein (0 ya zyada).' };
    if (next.foodCost != null && (isNaN(Number(next.foodCost)) || Number(next.foodCost) < 0)) return { ok: false, message: 'Food cost durust likhein (0 ya zyada, ya khaali).' };
    if (next.foodCost != null) next.foodCost = Number(next.foodCost);
    if (next.purchaseUnit != null && String(next.purchaseUnit).length > 30) return { ok: false, message: 'Purchase unit 30 characters se zyada nahi ho sakti.' };
    if (next.usageUnit != null && String(next.usageUnit).length > 30) return { ok: false, message: 'Usage unit 30 characters se zyada nahi ho sakti.' };
    if (next.conversionFactor != null && (isNaN(Number(next.conversionFactor)) || Number(next.conversionFactor) <= 0 || Number(next.conversionFactor) > 1000000)) {
      return { ok: false, message: 'Conversion factor 0 se zyada hona chahiye (ya khaali).' };
    }
    if (next.purchaseUnit != null) next.purchaseUnit = String(next.purchaseUnit).trim() || null;
    if (next.usageUnit != null) next.usageUnit = String(next.usageUnit).trim() || null;
    if (next.conversionFactor != null) next.conversionFactor = Number(next.conversionFactor);
    const uniq = this.checkUniqueness('products', Object.assign({}, product, next), product.id);
    if (!uniq.ok) return uniq;
    Object.assign(product, next);
    this.buildIndexes();
    return { ok: true, product };
  },

  // Who may SEE a cost (purchasePrice / costPrice)? Owner: always.
  // Manager (Warehouse): only when the Owner switched
  // settings.managerCanSeeCost ON. Counter Manager and everyone
  // else: never.
  canSeeCost(user) {
    if (!user) return false;
    if (user.role === 'Owner') return true;
    if (user.role === 'Manager') return (this.state.settings || {}).managerCanSeeCost === true;
    return false;
  },

  // v2.3.0 (P3-8/I7): foodCost ki READ gating — bilkul
  // purchasePrice jaisi. Product par foodCost raw save hota hai
  // (null = koi food cost nahi), lekin UI ko sirf tab dikhana hai
  // jab canSeeCost(user) true ho — warna null. Food cost ka profit
  // ya costing se koi lena-dena nahi: profit hamesha purchasePrice
  // se banta hai (dekhein getSalesSummary lineCost), aur koi
  // purchase foodCost kabhi nahi likhta.
  foodCostFor(product, user) {
    if (!product) return null;
    if (!this.canSeeCost(user)) return null;
    return (product.foodCost == null || isNaN(Number(product.foodCost))) ? null : Number(product.foodCost);
  },

  // Owner-only cost setter: the ONLY way to change an item's
  // purchasePrice (the master cost). A purchase never changes it,
  // and updateItem never changes it. Returns { ok, product } or
  // { ok: false, message }.
  setItemCostPrice(itemId, purchasePrice, user) {
    if (!user || user.role !== 'Owner') return { ok: false, message: 'Sirf Owner cost price set kar sakta hai.' };
    const product = this.productById(itemId);
    if (!product) return { ok: false, message: 'Item nahi mila.' };
    if (purchasePrice != null && (isNaN(Number(purchasePrice)) || Number(purchasePrice) < 0)) {
      return { ok: false, message: 'Cost price durust likhein (0 ya zyada, ya khaali).' };
    }
    product.purchasePrice = purchasePrice == null ? null : Number(purchasePrice);
    return { ok: true, product };
  },

  // Bill number for a sale: SL-0001, SL-0002, ... (saleNo-based,
  // same pad-4 pattern as SB-XXXX / PB-XXXX).
  saleBillNo(sale) {
    return 'SL-' + String(sale.saleNo == null ? '' : sale.saleNo).padStart(4, '0');
  },

  /* ================= v2.1.0 — shifts ================= */
  // The one open shift, or null. At most one shift is open at a time.
  getOpenShift() {
    return (this.state.shifts || []).find((s) => s.status === 'open') || null;
  },
  getShiftState() {
    const open = this.getOpenShift();
    const closed = (this.state.shifts || []).filter((s) => s.status === 'closed')
      .slice().sort((a, b) => String(b.endedAt || '').localeCompare(String(a.endedAt || '')));
    return { openShift: open || null, history: closed };
  },
  // Start a shift. Rejects when another shift is already open.
  // clientRef dedupe: the same clientRef returns the original shift.
  // Returns { ok, shift } or { ok: false, message }.
  startShift(opts) {
    const open = this.getOpenShift();
    if (open) return { ok: false, message: 'Aik shift pehle se khuli hui hai (' + (open.cashierName || 'Cashier') + ') — pehle usay band karein.' };
    const clientRef = (opts && opts.clientRef) || null;
    if (clientRef) {
      const prev = (this.state.shifts || []).find((s) => s.clientRef === clientRef);
      if (prev) return { ok: true, shift: prev, duplicate: true };
    }
    const opening = Number((opts && opts.openingBalance) || 0);
    if (isNaN(opening) || opening < 0) return { ok: false, message: 'Opening balance durust likhein (0 ya zyada).' };
    const shift = {
      id: this.nextId('shifts'),
      cashierId: (opts && opts.cashierId) || null,
      cashierName: (opts && opts.cashierName) || '',
      openingBalance: opening,
      deposit: 0, withdrawal: 0, notes: '',
      status: 'open',
      startedAt: new Date().toISOString(),
      endedAt: null,
      clientRef: clientRef,
      closeClientRef: null,
      // Closing snapshot (stamped by closeShift, null while open).
      totalSales: null, billCount: null, cashBills: null, khataPaid: null,
      stillKhata: null, cardOther: null, cashInDrawer: null, nextOpening: null,
      closing: null
    };
    this._ensureColl('shifts').push(shift);
    this._noteId('shifts', shift.id);
    return { ok: true, shift };
  },
  // Close a shift and stamp the closing snapshot. countedDrawer is
  // the cash actually counted in the drawer; ownerDeposit /
  // ownerWithdrawal are entered on the Close screen.
  // expectedDrawer = opening + cashSales - expenses + deposit -
  // withdrawal; difference = counted - expected. nextOpening =
  // countedDrawer (the next shift opens with what was counted).
  // Returns { ok, shift } or { ok: false, message }.
  closeShift(opts) {
    const shift = (this.state.shifts || []).find((s) => String(s.id) === String(opts && opts.shiftId));
    if (!shift) return { ok: false, message: 'Shift nahi mili.' };
    if (shift.status !== 'open') return { ok: false, message: 'Ye shift pehle se band hai.' };
    const closeClientRef = (opts && opts.closeClientRef) || null;
    if (closeClientRef && shift.closeClientRef === closeClientRef) return { ok: true, shift, duplicate: true };
    const counted = Number((opts && opts.countedDrawer) || 0);
    if (isNaN(counted) || counted < 0) return { ok: false, message: 'Counted cash durust likhein (0 ya zyada).' };
    const deposit = Number((opts && opts.ownerDeposit) || 0);
    const withdrawal = Number((opts && opts.ownerWithdrawal) || 0);
    if (isNaN(deposit) || deposit < 0 || isNaN(withdrawal) || withdrawal < 0) {
      return { ok: false, message: 'Deposit/withdrawal durust likhein (0 ya zyada).' };
    }
    const sales = (this.state.sales || []).filter((s) => String(s.shiftId) === String(shift.id) && !s.voidedAt);
    const byPayment = {};
    let totalSales = 0, cashSales = 0, khataPaid = 0, stillKhata = 0, cardOther = 0;
    sales.forEach((s) => {
      const t = Number(s.total) || 0;
      totalSales += t;
      byPayment[s.paymentMethod] = (byPayment[s.paymentMethod] || 0) + t;
      if (s.paymentMethod === 'Cash') cashSales += t;
      else if (s.paymentMethod === 'Khata') { khataPaid += Number(s.amountPaid) || 0; stillKhata += t - (Number(s.amountPaid) || 0); }
      else cardOther += t;
    });
    const expensesTotal = (this.state.shiftExpenses || [])
      .filter((e) => String(e.shiftId) === String(shift.id))
      .reduce((a, e) => a + (Number(e.amount) || 0), 0)
      // v2.2.0 (E5): godown expenses jo is shift se linked hain
      // (expenses.shiftId) bhi Close Shift ki Expenses line mein
      // ginte hain — web shiftExpensesTotal ki tarah.
      + (this.state.expenses || [])
      .filter((e) => e.shiftId != null && String(e.shiftId) === String(shift.id))
      .reduce((a, e) => a + (Number(e.amount) || 0), 0);
    const expectedDrawer = (Number(shift.openingBalance) || 0) + cashSales - expensesTotal + deposit - withdrawal;
    const closing = {
      openingBalance: Number(shift.openingBalance) || 0,
      totalSales, billCount: sales.length, cashSales,
      byPayment, khataPaid, stillKhata, cardOther,
      expensesTotal, ownerDeposit: deposit, ownerWithdrawal: withdrawal,
      expectedDrawer, countedDrawer: counted,
      difference: counted - expectedDrawer,
      nextOpening: counted,
      closedBy: (opts && opts.recordedBy) || ''
    };
    shift.status = 'closed';
    shift.endedAt = new Date().toISOString();
    shift.deposit = deposit;
    shift.withdrawal = withdrawal;
    shift.notes = (opts && opts.notes) || '';
    shift.closeClientRef = closeClientRef;
    shift.totalSales = totalSales;
    shift.billCount = sales.length;
    shift.cashBills = cashSales;
    shift.khataPaid = khataPaid;
    shift.stillKhata = stillKhata;
    shift.cardOther = cardOther;
    shift.cashInDrawer = expectedDrawer;
    shift.nextOpening = counted;
    shift.closing = closing;
    return { ok: true, shift };
  },
  // Shift expense (the Close Shift "Expenses" line). The shift must
  // exist; amount must be > 0.
  addShiftExpense(opts) {
    const shift = (this.state.shifts || []).find((s) => String(s.id) === String(opts && opts.shiftId));
    if (!shift) return { ok: false, message: 'Shift nahi mili — pehle shift start karein.' };
    const amount = Number(opts && opts.amount) || 0;
    if (!amount || amount <= 0) return { ok: false, message: 'Kharch ki raqam durust likhein (0 se zyada).' };
    const expense = {
      id: this.nextId('shiftExpenses'),
      shiftId: shift.id,
      amount,
      note: (opts && opts.note) || '',
      recordedBy: (opts && opts.recordedBy) || '',
      occurredAt: (opts && opts.occurredAt) || new Date().toISOString()
    };
    this._ensureColl('shiftExpenses').push(expense);
    this._noteId('shiftExpenses', expense.id);
    return { ok: true, expense };
  },
  listShiftExpenses(shiftId) {
    return (this.state.shiftExpenses || []).filter((e) => String(e.shiftId) === String(shiftId));
  },

  // v2.3.0 (P3-3): waiter/rider naam — trim, max 80 chars (zyada
  // lamba naam 80 par kaat diya jata hai, sale reject nahi hoti),
  // khaali ho to null.
  _cleanPersonName(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    return s.slice(0, 80);
  },

  /* ================= v2.1.0 — counter sales ================= */
  // Counter sale, as ONE validated transaction.
  //   createSale({ lines: [{productId, qty}], orderType, tableNo,
  //     branchId (null = warehouse counter), paymentMethod, customerId,
  //     discount, discountType ('flat'|'percent', default 'flat'),
  //     discountPercent (0-100, only for 'percent'), deliveryCharges,
  //     serviceCharge, amountPaid, clientRef,
  //     shiftId, cashierId, cashierName, note, recordedBy, occurredAt,
  //     saveKotNoPrint (v2.2.0 P2-2 — KOT save ho, print na ho),
  //     waiterName, riderName (v2.3.0 P3-3 — max 80 chars, null),
  //     lines: [{productId, qty, unitPrice?}] — unitPrice null =
  //     item ki current price, number >= 0 = runtime override
  //     (v2.3.0 P3-4; negative poori sale reject karta hai) })
  // Rules (web v53 + v58): an OPEN SHIFT is required — a sale with no open
  // shift is rejected; every line must have a sale price (an unpriced
  // item rejects the whole sale, nothing is cut); stock is deducted
  // at the sale location (branchId, or the Warehouse when null) and
  // one movement per line is recorded with reason 'Sale SL-…'
  // (negative qty, so isSaleMovement counts it); clientRef dedupe —
  // a second call with the same clientRef returns { duplicate: true }
  // with the original sale and cuts no stock again. Prices are
  // stamped from items.price at sale time. Khata sales need an
  // existing khata customer; their unpaid rest is the balance due.
  // total = subtotal - discount + deliveryCharges + serviceCharge.
  // % discount (v2.2.0 Q3, web P2-13): discountType 'percent' ho to
  // discount = Math.round(subtotal × discountPercent / 100) aur
  // discountPercent sale par stamp hota hai; 'flat' par bheji hui Rs
  // raqam hi lagti hai (purana tareeqa bilkul waisa hi) aur
  // discountPercent null rehta hai.
  // Deal components (v2.2.0 D1, web P1-1): Deals-category line ke
  // 'inventory' components selling location se kat te hain (aggregate
  // need pehle check hoti hai — koi hissa kam ho to poori sale rukti
  // hai, aadhi sale kabhi nahi hoti). 'menu'/'custom' components
  // stock nahi kaatte. Inventory katauti ki movement ka reason bhi
  // 'Sale SL-…' se shuru hota hai aur reference bill no hota hai,
  // is liye void/delete par wo stock khud wapas aa jata hai.
  // serviceCharge: when not passed, it is computed from
  // settings.posServiceCharge (flat Rs, or % of subtotal).
  // Returns { ok: true, sale, billNo } or { ok: false, message }.
  createSale(opts) {
    const lines = (opts && Array.isArray(opts.lines)) ? opts.lines : [];
    const branchId = (opts && opts.branchId != null) ? opts.branchId : null;
    const locId = branchId == null ? this.WAREHOUSE_ID : branchId;
    const paymentMethods = ['Cash', 'JazzCash', 'Easypaisa', 'Card', 'Bank', 'Khata'];
    const paymentMethod = (opts && opts.paymentMethod) || 'Cash';
    if (paymentMethods.indexOf(paymentMethod) === -1) return { ok: false, message: 'Payment method durust chunein.' };
    if (lines.length === 0) return { ok: false, message: 'Pehle cart mein kam az kam aik item add karein.' };
    // Shift gate: an explicit shiftId wins, else the open shift.
    let shift = null;
    if (opts && opts.shiftId != null) {
      shift = (this.state.shifts || []).find((s) => String(s.id) === String(opts.shiftId));
    }
    if (!shift) shift = this.getOpenShift();
    if (!shift || shift.status !== 'open') {
      return { ok: false, message: 'Pehle shift start karein — bina shift ke sale nahi ho sakti.' };
    }
    // Idempotency FIRST: the same clientRef returns the original sale.
    const clientRef = (opts && opts.clientRef) || null;
    if (clientRef) {
      const prev = (this.state.sales || []).find((s) => s.clientRef === clientRef);
      if (prev) return { ok: true, sale: prev, billNo: this.saleBillNo(prev), duplicate: true };
    }
    // Khata needs a real customer.
    let customer = null;
    if (paymentMethod === 'Khata') {
      customer = (this.state.khataCustomers || []).find((c) => String(c.id) === String(opts && opts.customerId));
      if (!customer) return { ok: false, message: 'Khata sale ke liye pehle customer chunein.' };
    }
    // ---- validate every line BEFORE moving anything ----
    const checked = [];
    for (const ln of lines) {
      const qty = Number(ln.qty) || 0;
      const product = this.productById(ln.productId);
      if (!product) return { ok: false, message: 'Item nahi mila (id ' + ln.productId + ').' };
      if (product.type !== 'finished') return { ok: false, message: '"' + (product.name || '') + '" counter par sale nahi ho sakta — sirf tayyar (finished) items bikte hain.' };
      if (!qty || qty <= 0) return { ok: false, message: '"' + (product.name || '') + '" ki miqdaar durust likhein.' };
      // v2.3.0 (P3-4): runtime price edit — line par unitPrice diya
      // ho to wahi rate lagta hai (null = item ki current price).
      // Negative rate poori sale reject karta hai, kuch nahi kat ta.
      // Override diya ho to be-price item bhi bik sakta hai.
      let unitPrice = null;
      if (ln.unitPrice != null && ln.unitPrice !== '') {
        unitPrice = Number(ln.unitPrice);
        if (isNaN(unitPrice) || unitPrice < 0) {
          return { ok: false, message: '"' + (product.name || '') + '" ka rate 0 se kam nahi ho sakta. Sale nahi hui, kuch bhi kata nahi.' };
        }
      }
      if (unitPrice == null) {
        if (product.price == null || isNaN(Number(product.price))) {
          return { ok: false, message: '"' + (product.name || '') + '" ka rate nahi hai — pehle is ki price set karein. Sale nahi hui, kuch bhi kata nahi.' };
        }
        unitPrice = Number(product.price);
      }
      const avail = this.stockOf(product, locId);
      if (qty > avail && !(this.state.settings && this.state.settings.allowNegativeStock)) {
        return { ok: false, message: '"' + (product.name || '') + '" ka itna stock nahi hai — yahan sirf ' + avail + ' ' + (product.unit || '') + ' hai, aap ne ' + qty + ' manga hai. Kuch bhi kata nahi.' };
      }
      // FEFO: an expiry-tracked item is picked from its batches,
      // earliest expiry first; expired batches are never used.
      let picks = null;
      if (product.expiryTracked) {
        const fefo = this.fefoPick(product.id, locId, qty);
        if (!fefo.ok) return { ok: false, message: fefo.message };
        picks = fefo.picks;
      }
      checked.push({ productId: product.id, name: product.name, unit: product.unit || '',
        qty, unitPrice, lineTotal: qty * unitPrice,
        availableBefore: avail, picks });
    }
    const subtotal = checked.reduce((a, l) => a + l.lineTotal, 0);
    // v2.2.0 (D1): deal inventory needs — validate BEFORE any stock moves.
    const dealNeeds = this.dealComponentNeeds(checked);
    if (!dealNeeds.ok) return dealNeeds;
    for (const need of dealNeeds.needs) {
      const raw = this.productById(need.refItemId);
      const avail = this.stockOf(raw, locId);
      if (need.quantity > avail && !(this.state.settings && this.state.settings.allowNegativeStock)) {
        return { ok: false, message: '"' + need.dealName + '": is deal ke hisse "' + (raw && raw.name) + '" ka stock kam hai — yahan sirf ' + avail + ' ' + (raw && raw.unit || '') + ' hai, ' + need.quantity + ' ' + (raw && raw.unit || '') + ' chahiye. Pehle stock pura karein, phir sale karein. Kuch bhi kata nahi.' };
      }
      if (raw && raw.expiryTracked) {
        const fefo = this.fefoPick(raw.id, locId, need.quantity);
        if (!fefo.ok) return { ok: false, message: fefo.message };
        need.picks = fefo.picks;
      }
    }
    // v2.2.0 (Q3): % discount.
    const discountType = (opts && opts.discountType) === 'percent' ? 'percent' : 'flat';
    const discountPercent = discountType === 'percent' ? Number((opts && opts.discountPercent) || 0) : null;
    if (discountType === 'percent' && (isNaN(discountPercent) || discountPercent < 0 || discountPercent > 100)) {
      return { ok: false, message: 'Discount % 0 se 100 ke darmiyan likhein.' };
    }
    const discount = discountType === 'percent'
      ? Math.round(subtotal * discountPercent / 100)
      : Math.max(0, Number((opts && opts.discount) || 0));
    const deliveryCharges = Math.max(0, Number((opts && opts.deliveryCharges) || 0));
    let serviceCharge;
    if (opts && opts.serviceCharge != null) serviceCharge = Math.max(0, Number(opts.serviceCharge) || 0);
    else {
      const sc = (this.state.settings || {}).posServiceCharge || { type: 'flat', value: 0 };
      serviceCharge = sc.type === 'percent' ? subtotal * (Number(sc.value) || 0) / 100 : (Number(sc.value) || 0);
    }
    const total = Math.max(0, subtotal - discount + deliveryCharges + serviceCharge);
    const amountPaid = (opts && opts.amountPaid != null) ? Math.max(0, Number(opts.amountPaid) || 0)
      : (paymentMethod === 'Khata' ? 0 : total);
    const orderType = (opts && opts.orderType) || 'takeaway';
    const tableNo = orderType === 'dine_in' && opts && opts.tableNo != null ? Number(opts.tableNo) : null;
    const saleNo = ((this.state.sales || []).reduce((m, s) => Math.max(m, Number(s.saleNo) || 0), 0)) + 1;
    const orderNo = ((this.state.sales || []).filter((s) => String(s.shiftId) === String(shift.id))
      .reduce((m, s) => Math.max(m, Number(s.orderNo) || 0), 0)) + 1;
    const id = this.nextId('sales');
    const billNo = 'SL-' + String(saleNo).padStart(4, '0');
    const now = (opts && opts.occurredAt) || new Date().toISOString();
    const recordedBy = (opts && opts.recordedBy) || '';
    const sale = {
      id, saleNo, orderType, tableNo, branchId,
      paymentMethod, customerId: customer ? customer.id : null,
      subtotal, discount, discountType, discountPercent,
      deliveryCharges, serviceCharge, total, amountPaid,
      clientRef, shiftId: shift.id, orderNo,
      cashierId: (opts && opts.cashierId) || null,
      cashierName: (opts && opts.cashierName) || '',
      voidedAt: null, voidedBy: null,
      saveKotNoPrint: !!(opts && opts.saveKotNoPrint),
      // v2.3.0 (P3-3): waiter/rider naam bill par chhapta hai
      // (max 80 chars, null = koi naam nahi).
      waiterName: this._cleanPersonName(opts && opts.waiterName),
      riderName: this._cleanPersonName(opts && opts.riderName),
      note: (opts && opts.note) || '', recordedBy, occurredAt: now
    };
    this._ensureColl('sales').push(sale);
    this._noteId('sales', sale.id);
    checked.forEach((l) => {
      const lineId = this.nextId('saleLines');
      this._ensureColl('saleLines').push({
        id: lineId,
        saleId: sale.id, itemId: l.productId, quantity: l.qty, unitPrice: l.unitPrice
      });
      this._noteId('saleLines', lineId);
      const product = this.productById(l.productId);
      this.setStock(product, locId, this.stockOf(product, locId) - l.qty);
      this.addMovement({ productId: l.productId, productName: l.name, branchId: locId, qty: -l.qty,
        reason: 'Sale ' + billNo + ' — ' + l.name, user: recordedBy,
        reference: billNo, clientRef: clientRef ? clientRef + ':line:' + l.productId : null });
      if (l.picks) this._consumeBatches(l.picks);
    });
    // v2.2.0 (D1): deal inventory components deduct — same bill
    // reference, reason starts with 'Sale' so void/delete returns
    // this stock too (see voidSale/deleteSale).
    dealNeeds.needs.forEach((need) => {
      const raw = this.productById(need.refItemId);
      if (!raw) return;
      this.setStock(raw, locId, this.stockOf(raw, locId) - need.quantity);
      this.addMovement({ productId: raw.id, productName: raw.name, branchId: locId, qty: -need.quantity,
        reason: 'Sale ' + billNo + ' — Deal hissa — ' + need.dealName + ' · ' + raw.name, user: recordedBy,
        reference: billNo, clientRef: clientRef ? clientRef + ':deal:' + raw.id : null });
      if (need.picks) this._consumeBatches(need.picks);
    });
    return { ok: true, sale, billNo };
  },

  // One sale with its lines (for the bill / history screens).
  // Returns { sale, lines: [{...line, name, unit, components}] } or
  // null. components (v2.2.0 D1): Deals-category line ke components,
  // line qty se scaled — menu/custom/inventory sab bill/KOT par
  // sub-lines ki tarah dikhte hain; baqi lines par [].
  // v2.3.0 (P3-3/P3-4): sale par waiterName/riderName hote hain
  // (null = koi naam nahi) aur har line ki stamped unitPrice hoti
  // hai (runtime override ho to wahi, warna item ki price).
  getSaleBill(saleId) {
    const sale = (this.state.sales || []).find((s) => String(s.id) === String(saleId));
    if (!sale) return null;
    const lines = (this.state.saleLines || []).filter((l) => String(l.saleId) === String(sale.id))
      .map((l) => {
        const p = this.productById(l.itemId);
        const comps = (p && p.category === 'Deals') ? this.getDealComponents(l.itemId) : [];
        return Object.assign({}, l, { name: (p && p.name) || 'Item', unit: (p && p.unit) || '',
          components: comps.map((c) => ({ kind: c.kind, refItemId: c.refItemId, name: c.name,
            quantity: (Number(c.quantity) || 0) * (Number(l.quantity) || 0), unit: c.unit || '' })) });
      });
    return { sale, lines };
  },

  // Void a sale: the row STAYS (voidedAt/voidedBy stamp), its stock
  // movements are REMOVED so the stock comes back, and the sale
  // leaves every total (Summary, Dashboard, Close Shift) and the
  // khata balance (khata is derived from non-voided sales). A
  // voided sale cannot be voided twice. v2.2.0 (D1): deal inventory
  // components ki katauti bhi wapas aati hai — saleLines se finished
  // items wapas hote hain, aur jo 'Sale …' movements sale lines mein
  // nahi hain (deal ke raw hisse) un ki miqdaar bhi wapas hoti hai.
  // Returns { ok, sale } or { ok: false, message }.
  voidSale(saleId, user) {
    const sale = (this.state.sales || []).find((s) => String(s.id) === String(saleId));
    if (!sale) return { ok: false, message: 'Sale nahi mili.' };
    if (sale.voidedAt) return { ok: false, message: 'Ye sale pehle se void hai — dobara void nahi ho sakti.' };
    const billNo = this.saleBillNo(sale);
    const locId = sale.branchId == null ? this.WAREHOUSE_ID : sale.branchId;
    const lines = (this.state.saleLines || []).filter((l) => String(l.saleId) === String(sale.id));
    lines.forEach((l) => {
      const product = this.productById(l.itemId);
      if (product) this.setStock(product, locId, this.stockOf(product, locId) + (Number(l.quantity) || 0));
    });
    this._restoreDealComponentStock(billNo, new Set(lines.map((l) => String(l.itemId))));
    this.state.stockMovements = (this.state.stockMovements || []).filter((m) =>
      !(m.reference === billNo && String(m.reason || '').indexOf('Sale') === 0));
    sale.voidedAt = new Date().toISOString();
    sale.voidedBy = (user && (user.name || user.username)) || '';
    this.buildIndexes();
    return { ok: true, sale };
  },

  // Internal (v2.2.0 D1): void/delete se pehle call hoti hai — jo
  // 'Sale <billNo>' movements sale lines mein nahi hain (deal ke
  // inventory/raw hisse), un ki miqdaar un ke location par wapas
  // kar deti hai. Finished lines ka stock saleLines loop se wapas
  // hota hai, is liye yahan sirf baqi movements restore hoti hain
  // (double-restore nahi hota).
  _restoreDealComponentStock(billNo, lineItemIds) {
    (this.state.stockMovements || [])
      .filter((m) => m.reference === billNo && String(m.reason || '').indexOf('Sale') === 0 &&
        !lineItemIds.has(String(m.productId)))
      .forEach((m) => {
        const product = this.productById(m.productId);
        if (!product) return;
        const loc = m.branchId == null ? this.WAREHOUSE_ID : m.branchId;
        this.setStock(product, loc, this.stockOf(product, loc) + Math.abs(Number(m.qty) || 0));
      });
  },

  // Delete a sale — OWNER ONLY. The row is removed (its lines too),
  // the stock comes back exactly like a void, and a snapshot lands
  // in deletedSales so the Summary can still show a true Deleted
  // count. v2.2.0 (P2-4): deleteSale(saleId, user, reason?) — reason
  // (string, ya {reason} object) deletedSales row par stamp hoti hai
  // (purani rows par ''). Deal raw stock bhi void ki tarah wapas
  // aata hai. Returns { ok, deleted: { saleNo, total, reason } } or
  // { ok: false, message }.
  deleteSale(saleId, user, reason) {
    if (!user || user.role !== 'Owner') return { ok: false, message: 'Sirf Owner sale delete kar sakta hai.' };
    const sale = (this.state.sales || []).find((s) => String(s.id) === String(saleId));
    if (!sale) return { ok: false, message: 'Sale nahi mili.' };
    const reasonText = typeof reason === 'string' ? reason
      : (reason && typeof reason.reason === 'string' ? reason.reason : '');
    const lines = (this.state.saleLines || []).filter((l) => String(l.saleId) === String(sale.id));
    if (!sale.voidedAt) {
      // Stock returns (same as a void); a voided sale's stock is
      // already back, so this runs only for live sales.
      const billNo = this.saleBillNo(sale);
      const locId = sale.branchId == null ? this.WAREHOUSE_ID : sale.branchId;
      lines.forEach((l) => {
        const product = this.productById(l.itemId);
        if (product) this.setStock(product, locId, this.stockOf(product, locId) + (Number(l.quantity) || 0));
      });
      this._restoreDealComponentStock(billNo, new Set(lines.map((l) => String(l.itemId))));
      this.state.stockMovements = (this.state.stockMovements || []).filter((m) =>
        !(m.reference === billNo && String(m.reason || '').indexOf('Sale') === 0));
    }
    const snapshot = JSON.parse(JSON.stringify({ sale, lines }));
    const delId = this.nextId('deletedSales');
    this._ensureColl('deletedSales').push({
      id: delId,
      saleNo: sale.saleNo,
      orderType: sale.orderType,
      paymentMethod: sale.paymentMethod,
      total: sale.total,
      reason: String(reasonText || '').trim(),
      deletedBy: user.name || user.username || '',
      occurredAt: sale.occurredAt,
      deletedAt: new Date().toISOString(),
      snapshotJson: JSON.stringify(snapshot)
    });
    this._noteId('deletedSales', delId);
    this.state.sales = (this.state.sales || []).filter((s) => String(s.id) !== String(sale.id));
    this.state.saleLines = (this.state.saleLines || []).filter((l) => String(l.saleId) !== String(sale.id));
    this.buildIndexes();
    return { ok: true, deleted: { saleNo: sale.saleNo, total: sale.total, reason: String(reasonText || '').trim() } };
  },

  /* ================= v2.1.0 — hold orders & tables ================= */
  // Park a cart: lines are stored as JSON [{itemId, quantity}]
  // with NO price key on UNEDITED lines — on resume the cart uses
  // each item's CURRENT price; an edited line stores its unitPrice.
  // opts.saveKotNoPrint (default false) — KOT save ho, print na ho.
  // v2.3.0 (P3-3): opts.waiterName/riderName (max 80 chars, null)
  // held order par stamp hote hain aur resume par cart mein wapas
  // aate hain. v2.3.0 (P3-4): line ki unitPrice SIRF tab store
  // hoti hai jab billing screen par rate EDIT kiya gaya ho (item ki
  // current price se mukhtalif); unedited line par unitPrice null
  // rehta hai aur resume par current price lagti hai.
  // v2.3.0 (X2 — merged orders): orderType 'dine_in' ho aur us
  // table par pehle se aik active held order ho to NAYA held order
  // NAHI banta — nayi lines usi held order mein MERGE hoti hain
  // (same itemId + same unitPrice → quantity add; mukhtalif
  // unitPrice → alag line). waiterName/riderName diye hon to
  // update ho jate hain. Merge hua order wahi tableNo rakhta hai,
  // is liye nextKotNo/kotSeq ka sequence baghair reset ke aage
  // chalta hai. Returns { ok, heldOrder, merged } ya
  // { ok: false, message } (merged: true = purane order mein mila).
  holdOrder(opts) {
    const lines = (opts && Array.isArray(opts.lines)) ? opts.lines : [];
    if (lines.length === 0) return { ok: false, message: 'Pehle cart mein kam az kam aik item add karein.' };
    const normLines = [];
    for (const ln of lines) {
      const qty = Number(ln.qty) || 0;
      const product = this.productById(ln.itemId);
      if (!product) return { ok: false, message: 'Item nahi mila (id ' + ln.itemId + ').' };
      if (!qty || qty <= 0) return { ok: false, message: 'Miqdaar durust likhein.' };
      // Edited price = di hui unitPrice jo item ki current price se
      // mukhtalif ho (null/blank ya barabar = unedited → key hi
      // nahi store hoti, resume par current price lagti hai).
      let unitPrice = null;
      if (ln.unitPrice != null && ln.unitPrice !== '') {
        const n = Number(ln.unitPrice);
        if (isNaN(n) || n < 0) return { ok: false, message: '"' + (product.name || '') + '" ka rate 0 se kam nahi ho sakta.' };
        if (product.price == null || n !== Number(product.price)) unitPrice = n;
      }
      const nl = { itemId: ln.itemId, quantity: qty };
      if (unitPrice != null) nl.unitPrice = unitPrice;
      normLines.push(nl);
    }
    const orderType = (opts && opts.orderType) || 'takeaway';
    const tableNo = (opts && opts.tableNo) != null ? Number(opts.tableNo) : null;
    const waiterName = this._cleanPersonName(opts && opts.waiterName);
    const riderName = this._cleanPersonName(opts && opts.riderName);
    // X2: dine-in table par pehle se active held order ho to merge.
    if (orderType === 'dine_in' && tableNo != null) {
      const existing = this.heldOrderForTable(tableNo);
      if (existing) {
        let raw = [];
        try { raw = JSON.parse(existing.linesJson || '[]'); } catch (e) { raw = []; }
        normLines.forEach((nl) => {
          const same = raw.find((l) =>
            String(l.itemId) === String(nl.itemId) &&
            (l.unitPrice == null ? null : Number(l.unitPrice)) === (nl.unitPrice == null ? null : Number(nl.unitPrice)));
          if (same) same.quantity = (Number(same.quantity) || 0) + nl.quantity;
          else raw.push({ itemId: nl.itemId, quantity: nl.quantity, unitPrice: nl.unitPrice });
        });
        existing.linesJson = JSON.stringify(raw);
        if (waiterName != null) existing.waiterName = waiterName;
        if (riderName != null) existing.riderName = riderName;
        if (opts && opts.saveKotNoPrint === true) existing.saveKotNoPrint = true;
        return { ok: true, heldOrder: existing, merged: true };
      }
    }
    const held = {
      id: this.nextId('heldOrders'),
      orderType,
      tableNo,
      branchId: (opts && opts.branchId != null) ? opts.branchId : null,
      linesJson: JSON.stringify(normLines),
      note: (opts && opts.note) || '',
      saveKotNoPrint: !!(opts && opts.saveKotNoPrint),
      waiterName,
      riderName,
      recordedBy: (opts && opts.recordedBy) || '',
      createdAt: new Date().toISOString()
    };
    this._ensureColl('heldOrders').push(held);
    this._noteId('heldOrders', held.id);
    return { ok: true, heldOrder: held, merged: false };
  },
  // v2.3.0 (X2): table ka active held dine-in order, ya null.
  // tableNo = tables row ki id (defaults 1-9).
  heldOrderForTable(tableNo) {
    if (tableNo == null) return null;
    return (this.state.heldOrders || []).find((h) =>
      h.orderType === 'dine_in' && Number(h.tableNo) === Number(tableNo)) || null;
  },
  // v2.2.0 (P2-2): held order par "Save KOT No Print" flag badlein.
  setHeldOrderKotNoPrint(heldId, flag) {
    const held = (this.state.heldOrders || []).find((h) => String(h.id) === String(heldId));
    if (!held) return { ok: false, message: 'Hold order nahi mila.' };
    held.saveKotNoPrint = !!flag;
    return { ok: true, heldOrder: held };
  },
  // v2.2.0 (P2-2): sale par "Save KOT No Print" flag badlein.
  setSaleKotNoPrint(saleId, flag) {
    const sale = (this.state.sales || []).find((s) => String(s.id) === String(saleId));
    if (!sale) return { ok: false, message: 'Sale nahi mili.' };
    sale.saveKotNoPrint = !!flag;
    return { ok: true, sale };
  },
  // Resume a held order: the cart is rebuilt from CURRENT prices —
  // EXCEPT lines whose price was edited on the billing screen
  // (v2.3.0 P3-4): un ki stored unitPrice cart mein wapas aati hai.
  // v2.3.0 (P3-3): cart mein waiterName/riderName bhi hote hain.
  // Returns { ok, cart } or { ok: false, message }.
  resumeHoldOrder(heldId) {
    const held = (this.state.heldOrders || []).find((h) => String(h.id) === String(heldId));
    if (!held) return { ok: false, message: 'Hold order nahi mila.' };
    let raw = [];
    try { raw = JSON.parse(held.linesJson || '[]'); } catch (e) { raw = []; }
    const lines = raw.map((l) => {
      const p = this.productById(l.itemId);
      const edited = (l.unitPrice != null && l.unitPrice !== '') ? Number(l.unitPrice) : null;
      return { itemId: l.itemId, quantity: l.quantity, name: (p && p.name) || 'Item',
        unit: (p && p.unit) || '', unitPrice: edited != null ? edited : (p ? p.price : null) };
    });
    return { ok: true, cart: { orderType: held.orderType, tableNo: held.tableNo,
      branchId: held.branchId, note: held.note, saveKotNoPrint: !!held.saveKotNoPrint,
      waiterName: held.waiterName == null ? null : held.waiterName,
      riderName: held.riderName == null ? null : held.riderName, lines } };
  },
  deleteHoldOrder(heldId) {
    const before = (this.state.heldOrders || []).length;
    this.state.heldOrders = (this.state.heldOrders || []).filter((h) => String(h.id) !== String(heldId));
    if (this.state.heldOrders.length === before) return { ok: false, message: 'Hold order nahi mila.' };
    return { ok: true };
  },
  // Table state (dine-in tables 1-9): busy when an active held
  // dine-in order sits on it. Returns { tableNo, busy, since, heldOrderId }.
  tableStatus(tableNo) {
    const held = (this.state.heldOrders || []).find((h) =>
      h.orderType === 'dine_in' && Number(h.tableNo) === Number(tableNo));
    if (!held) return { tableNo: Number(tableNo), busy: false, since: null, heldOrderId: null };
    return { tableNo: Number(tableNo), busy: true, since: held.createdAt, heldOrderId: held.id };
  },

  /* ================= v2.3.0 — dine-in tables (P3-2, S19/L10) ================= */
  // Tables: rows {id, name}. The id IS the tableNo used by sales
  // and held orders (defaults 1-9 = Table 1-9), so renaming a table
  // never breaks a sale or held order — sirf dikhaya gaya naam
  // badalta hai. Past sales apna tableNo hamesha rakhte hain.
  // listTables() seeds the 9 defaults the first time the list is
  // empty (migration bhi yehi karti hai; khaali ki hui list dobara
  // call par phir defaults se bhar jati hai).
  listTables() {
    if (!Array.isArray(this.state.tables)) this.state.tables = [];
    if (this.state.tables.length === 0) {
      // Seed sirf khaali list par — ids seedhe 1-9 (map ke andar
      // nextId() nahi chalta: rows map khatam hone ke baad assign
      // hote hain, is liye har row ko id 1 milta).
      this.state.tables = this.DEFAULT_TABLES.map((name, i) => ({ id: i + 1, name }));
      this.state.tables.forEach((t) => this._noteId('tables', t.id));
    }
    return this.state.tables.map((t) => ({ id: t.id, name: t.name }));
  },
  // Add a table (max 15). Naam na diya ho to agla khaali
  // "Table N" naam lagta hai. Returns { ok, table } ya
  // { ok: false, message }.
  addTable(name) {
    if (!Array.isArray(this.state.tables)) this.state.tables = [];
    if (this.state.tables.length >= this.MAX_TABLES) {
      return { ok: false, message: 'Table zyada se zyada ' + this.MAX_TABLES + ' ho sakte hain — pehle koi table delete karein.' };
    }
    let clean = String(name == null ? '' : name).trim();
    if (!clean) {
      let n = 1;
      const taken = new Set(this.state.tables.map((t) => String(t.name || '').trim().toLowerCase()));
      while (taken.has(('table ' + n).toLowerCase())) n += 1;
      clean = 'Table ' + n;
    }
    if (clean.length > 60) return { ok: false, message: 'Table ka naam 60 characters se zyada nahi ho sakta.' };
    if (this.state.tables.some((t) => String(t.name || '').trim().toLowerCase() === clean.toLowerCase())) {
      return { ok: false, message: 'Is naam ka table pehle se mojood hai.' };
    }
    const table = { id: this.nextId('tables'), name: clean };
    this._ensureColl('tables').push(table);
    this._noteId('tables', table.id);
    return { ok: true, table: { id: table.id, name: table.name } };
  },
  // Rename a table — sirf naam badalta hai; id (aur us se juri
  // sales/held orders) kabhi nahi badalta. Returns { ok, table }.
  renameTable(id, name) {
    const table = (this.state.tables || []).find((t) => String(t.id) === String(id));
    if (!table) return { ok: false, message: 'Table nahi mila.' };
    const clean = String(name == null ? '' : name).trim();
    if (!clean) return { ok: false, message: 'Table ka naam khaali nahi ho sakta.' };
    if (clean.length > 60) return { ok: false, message: 'Table ka naam 60 characters se zyada nahi ho sakta.' };
    if ((this.state.tables || []).some((t) => String(t.id) !== String(table.id) &&
      String(t.name || '').trim().toLowerCase() === clean.toLowerCase())) {
      return { ok: false, message: 'Is naam ka table pehle se mojood hai.' };
    }
    table.name = clean;
    return { ok: true, table: { id: table.id, name: table.name } };
  },
  // Delete a table. REFUSED jab tak us table par aik active held
  // dine-in order hai (pehle order complete/delete karein). Purani
  // sales apna tableNo rakhte hain — un par koi asar nahi.
  // Returns { ok, table } ya { ok: false, message }.
  deleteTable(id) {
    const table = (this.state.tables || []).find((t) => String(t.id) === String(id));
    if (!table) return { ok: false, message: 'Table nahi mila.' };
    const busy = this.heldOrderForTable(table.id);
    if (busy) {
      return { ok: false, message: 'Ye table delete nahi ho sakta — is par aik order abhi hold hai. Pehle us order ko complete ya delete karein, phir table delete karein.' };
    }
    this.state.tables = (this.state.tables || []).filter((t) => String(t.id) !== String(table.id));
    return { ok: true, table: { id: table.id, name: table.name } };
  },

  /* ================= v2.1.0 — khata ================= */
  // Khata customer: the NAME is required (a customer without a name
  // is rejected). No uniqueness rule on the web side — none here.
  addKhataCustomer(opts) {
    const name = String((opts && opts.name) || '').trim();
    if (!name) return { ok: false, message: 'Khata customer ka naam zaroori hai — bina naam ke customer nahi ban sakta.' };
    const customer = {
      id: this.nextId('khataCustomers'),
      name,
      phone: String((opts && opts.phone) || '').trim(),
      createdAt: new Date().toISOString()
    };
    this._ensureColl('khataCustomers').push(customer);
    this._noteId('khataCustomers', customer.id);
    return { ok: true, customer };
  },
  // Derived balance: sum of the customer's Khata sale totals minus
  // everything paid (paid at sale time + later payments). Voided
  // sales are excluded.
  khataBalance(customerId) {
    const salesTotal = (this.state.sales || [])
      .filter((s) => s.paymentMethod === 'Khata' && String(s.customerId) === String(customerId) && !s.voidedAt)
      .reduce((a, s) => a + ((Number(s.total) || 0) - (Number(s.amountPaid) || 0)), 0);
    const paid = (this.state.khataPayments || [])
      .filter((p) => String(p.customerId) === String(customerId))
      .reduce((a, p) => a + (Number(p.amount) || 0), 0);
    return salesTotal - paid;
  },
  // Ledger: Khata sales and payments for one customer, oldest first.
  khataLedger(customerId) {
    const customer = (this.state.khataCustomers || []).find((c) => String(c.id) === String(customerId));
    if (!customer) return { ok: false, message: 'Khata customer nahi mila.' };
    const entries = [];
    (this.state.sales || [])
      .filter((s) => s.paymentMethod === 'Khata' && String(s.customerId) === String(customerId) && !s.voidedAt)
      .forEach((s) => entries.push({ type: 'sale', date: s.occurredAt, saleNo: s.saleNo,
        billNo: this.saleBillNo(s), total: s.total, paid: s.amountPaid }));
    (this.state.khataPayments || [])
      .filter((p) => String(p.customerId) === String(customerId))
      .forEach((p) => entries.push({ type: 'payment', date: p.occurredAt, amount: p.amount,
        note: p.note || '' }));
    entries.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    return { ok: true, customer, balance: this.khataBalance(customerId), entries };
  },
  recordKhataPayment(opts) {
    const customer = (this.state.khataCustomers || []).find((c) => String(c.id) === String(opts && opts.customerId));
    if (!customer) return { ok: false, message: 'Khata customer nahi mila.' };
    const amount = Number(opts && opts.amount) || 0;
    if (!amount || amount <= 0) return { ok: false, message: 'Payment ki raqam durust likhein (0 se zyada).' };
    const payment = {
      id: this.nextId('khataPayments'),
      customerId: customer.id,
      amount,
      note: (opts && opts.note) || '',
      recordedBy: (opts && opts.recordedBy) || '',
      occurredAt: (opts && opts.occurredAt) || new Date().toISOString(),
      createdAt: new Date().toISOString()
    };
    this._ensureColl('khataPayments').push(payment);
    this._noteId('khataPayments', payment.id);
    return { ok: true, payment, balance: this.khataBalance(customer.id) };
  },

  /* ================= v2.1.0 — staff ================= */
  // POS staff (NOT logins — just names for the cashier picker, bills
  // and reports). Roles: the 4 presets (Cashier | Rider |
  // Road Side Waiter | Waiter) OR any custom free-text role
  // (v2.2.0 T1, web P2-7 — max 40 chars, stored as written).
  addStaff(opts) {
    const name = String((opts && opts.name) || '').trim();
    if (!name) return { ok: false, message: 'Staff ka naam zaroori hai.' };
    const role = String((opts && opts.role) || 'Cashier').trim() || 'Cashier';
    if (role.length > 40) return { ok: false, message: 'Staff role 40 characters se zyada nahi ho sakta.' };
    const clientRef = (opts && opts.clientRef) || null;
    if (clientRef) {
      const prev = (this.state.staff || []).find((s) => s.clientRef === clientRef);
      if (prev) return { ok: true, staff: prev, duplicate: true };
    }
    const member = {
      id: this.nextId('staff'),
      name, role,
      phone: String((opts && opts.phone) || '').trim(),
      nic: (opts && opts.nic) || null,
      imageBlobKey: null,
      active: 1,
      clientRef,
      createdAt: new Date().toISOString()
    };
    this._ensureColl('staff').push(member);
    this._noteId('staff', member.id);
    return { ok: true, staff: member };
  },
  // Soft-remove: bills and closings keep the stamped cashierName, so
  // history never breaks.
  deactivateStaff(staffId) {
    const member = (this.state.staff || []).find((s) => String(s.id) === String(staffId));
    if (!member) return { ok: false, message: 'Staff nahi mila.' };
    member.active = 0;
    return { ok: true, staff: member };
  },
  // Daily attendance: one row per staff member per day — re-marking
  // the same day UPDATES the same row (never a duplicate row).
  markAttendance(opts) {
    const member = (this.state.staff || []).find((s) => String(s.id) === String(opts && opts.staffId));
    if (!member) return { ok: false, message: 'Staff nahi mila.' };
    const day = (opts && opts.day) || this._todayLocal();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, message: 'Din durust likhein (YYYY-MM-DD).' };
    const status = (opts && opts.status) || 'present';
    if (status !== 'present' && status !== 'absent') return { ok: false, message: 'Attendance present ya absent hoti hai.' };
    const rows = this._ensureColl('staffAttendance');
    const existing = rows.find((r) => String(r.staffId) === String(member.id) && r.day === day);
    if (existing) {
      existing.status = status;
      existing.updatedAt = new Date().toISOString();
      return { ok: true, attendance: existing, updated: true };
    }
    const row = { id: this.nextId('staffAttendance'), staffId: member.id, day, status,
      recordedBy: (opts && opts.recordedBy) || '', createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString() };
    rows.push(row);
    this._noteId('staffAttendance', row.id);
    return { ok: true, attendance: row };
  },

  /* ================= v2.1.0 — recipes ================= */
  // Saved production recipe: a finish item + its raw lines.
  // completeProduction can take recipeId instead of ad-hoc lines.
  saveRecipe(opts) {
    const finish = this.productById(opts && opts.finishProductId);
    if (!finish) return { ok: false, message: 'Finish item nahi mila.' };
    if (finish.type !== 'finished') return { ok: false, message: '"' + (finish.name || '') + '" finish item nahi hai — recipe sirf Finish Goods ke liye hai.' };
    const lines = (opts && Array.isArray(opts.lines)) ? opts.lines : [];
    if (lines.length === 0) return { ok: false, message: 'Recipe mein kam az kam aik raw item chahiye.' };
    for (const ln of lines) {
      const raw = this.productById(ln.productId);
      if (!raw) return { ok: false, message: 'Raw item nahi mila (id ' + ln.productId + ').' };
      if (raw.type !== 'raw') return { ok: false, message: '"' + (raw.name || '') + '" raw item nahi hai.' };
      if (!(Number(ln.qty) > 0)) return { ok: false, message: '"' + (raw.name || '') + '" ki miqdaar durust likhein.' };
    }
    const recipe = {
      id: this.nextId('recipes'),
      finishProductId: finish.id,
      name: String((opts && opts.name) || '').trim() || (finish.name + ' Recipe'),
      lines: lines.map((l) => ({ productId: l.productId, qty: Number(l.qty) })),
      createdBy: (opts && opts.createdBy) || '',
      createdAt: new Date().toISOString()
    };
    this._ensureColl('recipes').push(recipe);
    this._noteId('recipes', recipe.id);
    return { ok: true, recipe };
  },
  listRecipes(finishProductId) {
    const all = this.state.recipes || [];
    if (finishProductId == null) return all.slice();
    return all.filter((r) => String(r.finishProductId) === String(finishProductId));
  },
  deleteRecipe(recipeId) {
    const before = (this.state.recipes || []).length;
    this.state.recipes = (this.state.recipes || []).filter((r) => String(r.id) !== String(recipeId));
    if (this.state.recipes.length === before) return { ok: false, message: 'Recipe nahi mili.' };
    return { ok: true };
  },

  /* ================= v2.1.0 — expiry batches (FEFO) & wastage ================= */
  // A stock batch for an expiry-tracked item (created on purchase).
  // expiryDate is YYYY-MM-DD and required for tracked items.
  addBatch(opts) {
    const product = this.productById(opts && opts.productId);
    if (!product) return { ok: false, message: 'Item nahi mila.' };
    const qty = Number(opts && opts.qty) || 0;
    if (!qty || qty <= 0) return { ok: false, message: 'Batch ki miqdaar durust likhein (0 se zyada).' };
    const expiryDate = String((opts && opts.expiryDate) || '').slice(0, 10);
    if (product.expiryTracked && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      return { ok: false, message: 'Expiry-tracked item ke liye expiry date zaroori hai (YYYY-MM-DD).' };
    }
    const batch = {
      id: this.nextId('batches'),
      productId: product.id,
      qty,
      expiryDate: expiryDate || null,
      purchaseId: (opts && opts.purchaseId) || null,
      branchId: (opts && opts.branchId != null) ? opts.branchId : this.WAREHOUSE_ID,
      createdAt: new Date().toISOString()
    };
    this._ensureColl('batches').push(batch);
    this._noteId('batches', batch.id);
    return { ok: true, batch };
  },
  // FEFO pick: take `qty` from this product's batches at one
  // location, earliest expiry first. EXPIRED batches (expiryDate
  // before today) are never picked — if the non-expired stock is
  // short, the whole pick is rejected (nothing is consumed).
  // Returns { ok, picks: [{batchId, qty}], totalAvailable } or
  // { ok: false, message }.
  fefoPick(productId, branchId, qty) {
    const need = Number(qty) || 0;
    if (!need || need <= 0) return { ok: false, message: 'Miqdaar durust likhein.' };
    const today = this._todayLocal();
    const batches = (this.state.batches || [])
      .filter((b) => String(b.productId) === String(productId) &&
        String(b.branchId) === String(branchId == null ? this.WAREHOUSE_ID : branchId) &&
        (Number(b.qty) || 0) > 0)
      .sort((a, b) => String(a.expiryDate || '9999-12-31').localeCompare(String(b.expiryDate || '9999-12-31')));
    const usable = batches.filter((b) => !b.expiryDate || String(b.expiryDate) >= today);
    const available = usable.reduce((a, b) => a + (Number(b.qty) || 0), 0);
    if (available < need) {
      const product = this.productById(productId);
      return { ok: false, message: '"' + ((product && product.name) || 'Item') + '" ki fresh (non-expired) stock sirf ' + available + ' hai, aap ne ' + need + ' manga hai — expired batch se dispatch nahi ho sakta. Kuch bhi kata nahi.' };
    }
    const picks = [];
    let left = need;
    for (const b of usable) {
      if (left <= 0) break;
      const take = Math.min(Number(b.qty) || 0, left);
      picks.push({ batchId: b.id, qty: take });
      left -= take;
    }
    return { ok: true, picks, totalAvailable: available };
  },
  // Apply FEFO picks (decrement batch quantities). Internal — called
  // by createSale after the stock move succeeds.
  _consumeBatches(picks) {
    (picks || []).forEach((p) => {
      const b = (this.state.batches || []).find((x) => String(x.id) === String(p.batchId));
      if (b) b.qty = Math.max(0, (Number(b.qty) || 0) - (Number(p.qty) || 0));
    });
  },
  // Wastage: stock goes down, a movement with reason 'Wastage …'
  // is recorded (isSaleMovement counts it as NOT a sale).
  recordWastage(opts) {
    const product = this.productById(opts && opts.productId);
    if (!product) return { ok: false, message: 'Item nahi mila.' };
    const qty = Number(opts && opts.qty) || 0;
    if (!qty || qty <= 0) return { ok: false, message: 'Wastage ki miqdaar durust likhein (0 se zyada).' };
    const branchId = (opts && opts.branchId != null) ? opts.branchId : this.WAREHOUSE_ID;
    const avail = this.stockOf(product, branchId);
    if (qty > avail && !(this.state.settings && this.state.settings.allowNegativeStock)) {
      return { ok: false, message: '"' + (product.name || '') + '" ka itna stock nahi hai — yahan sirf ' + avail + ' hai.' };
    }
    const row = {
      id: this.nextId('wastage'),
      productId: product.id,
      qty,
      reason: String((opts && opts.reason) || '').trim() || 'Wastage',
      branchId,
      recordedBy: (opts && opts.recordedBy) || '',
      occurredAt: (opts && opts.occurredAt) || new Date().toISOString()
    };
    this._ensureColl('wastage').push(row);
    this._noteId('wastage', row.id);
    this.setStock(product, branchId, this.stockOf(product, branchId) - qty);
    this.addMovement({ productId: product.id, productName: product.name, branchId,
      qty: -qty, reason: 'Wastage — ' + row.reason, user: row.recordedBy, reference: '' });
    return { ok: true, wastage: row };
  },

  /* ================= v2.1.0 — suppliers & godown expenses ================= */
  // Supplier add (duplicate NAME is rejected — the same rule the
  // purchase screen's auto-create uses).
  addSupplier(opts) {
    const name = String((opts && opts.name) || '').trim();
    if (!name) return { ok: false, message: 'Supplier ka naam zaroori hai.' };
    const uniq = this.checkUniqueness('suppliers', { name }, null);
    if (!uniq.ok) return uniq;
    const supplier = {
      id: this.nextId('suppliers'),
      name,
      phone: String((opts && opts.phone) || '').trim(),
      address: String((opts && opts.address) || '').trim(),
      createdAt: new Date().toISOString()
    };
    this._ensureColl('suppliers').push(supplier);
    this._noteId('suppliers', supplier.id);
    this.buildIndexes();
    return { ok: true, supplier };
  },
  supplierPurchases(supplierId) {
    return (this.state.purchases || []).filter((p) => String(p.supplierId) === String(supplierId));
  },
  // Godown expense (separate from shift expenses).
  // v2.2.0 (E1/E4/E5): opts.categoryId (expenseCategories row, must
  // exist) ya opts.category (category NAME, free text) — categoryId
  // diya ho to naam us se snapshot hota hai; naam diya ho aur wo
  // maujooda category se milta ho to categoryId bhi lag jata hai.
  // opts.shiftId: POS shift se linked expense (Close Shift ki
  // Expenses line mein ginta hai). occurredAt: backdated entry
  // (pehle se tha — verify: addExpense hamesha se occurredAt leta
  // hai; na diya ho to abhi ka waqt lagta hai).
  addExpense(opts) {
    const head = String((opts && opts.head) || '').trim();
    if (!head) return { ok: false, message: 'Kharch ka head zaroori hai.' };
    const amount = Number(opts && opts.amount) || 0;
    if (!amount || amount <= 0) return { ok: false, message: 'Raqam durust likhein (0 se zyada).' };
    let categoryId = null, category = '';
    if (opts && opts.categoryId != null) {
      const cat = (this.state.expenseCategories || []).find((c) => String(c.id) === String(opts.categoryId));
      if (!cat) return { ok: false, message: 'Expense category nahi mili.' };
      categoryId = cat.id;
      category = cat.name;
    } else if (opts && opts.category != null && String(opts.category).trim() !== '') {
      category = String(opts.category).trim().slice(0, 60);
      const cat = (this.state.expenseCategories || []).find((c) => c.name.toLowerCase() === category.toLowerCase());
      if (cat) categoryId = cat.id;
    }
    let shiftId = null;
    if (opts && opts.shiftId != null) {
      const shift = (this.state.shifts || []).find((s) => String(s.id) === String(opts.shiftId));
      if (!shift) return { ok: false, message: 'Shift nahi mili.' };
      shiftId = shift.id;
    }
    const expense = {
      id: this.nextId('expenses'),
      head, amount,
      categoryId, category, shiftId,
      note: String((opts && opts.note) || '').trim(),
      recordedBy: (opts && opts.recordedBy) || '',
      occurredAt: (opts && opts.occurredAt) || new Date().toISOString()
    };
    this._ensureColl('expenses').push(expense);
    this._noteId('expenses', expense.id);
    return { ok: true, expense };
  },
  // v2.2.0 (E5): godown expenses list — filters: from/to (local
  // YYYY-MM-DD, occurredAt day), shiftId (sirf us shift se linked),
  // categoryId ya category (naam). Newest first. No filter = all.
  listExpenses(opts) {
    let rows = (this.state.expenses || []).slice();
    if (opts && opts.shiftId != null) rows = rows.filter((e) => e.shiftId != null && String(e.shiftId) === String(opts.shiftId));
    if (opts && opts.categoryId != null) rows = rows.filter((e) => e.categoryId != null && String(e.categoryId) === String(opts.categoryId));
    if (opts && opts.category != null && String(opts.category).trim() !== '') {
      rows = rows.filter((e) => String(e.category || '').toLowerCase() === String(opts.category).trim().toLowerCase());
    }
    const from = opts && opts.from ? String(opts.from).slice(0, 10) : null;
    const to = opts && opts.to ? String(opts.to).slice(0, 10) : null;
    if (from || to) {
      rows = rows.filter((e) => {
        const d = this._dayOf(e.occurredAt);
        if (!d) return false;
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      });
    }
    rows.sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) ||
      (Number(b.id) || 0) - (Number(a.id) || 0));
    const limit = opts && opts.limit != null ? Math.max(0, Number(opts.limit) || 0) : 0;
    return limit > 0 ? rows.slice(0, limit) : rows;
  },
  // v2.2.0 (E1–E3): expense report — web getExpenseReport ki tarah:
  // per-category totals (count + total), month-wise totals
  // (YYYY-MM, local date), grand total + count. opts {from, to,
  // shiftId} — from/to YYYY-MM-DD inclusive; khaali category
  // 'Mutafarriq' mein ginti hai (web rule).
  getExpenseReport(opts) {
    const rows = this.listExpenses(opts || {});
    const byCat = {}, byMonth = {};
    let grandTotal = 0;
    rows.forEach((e) => {
      const cat = String(e.category || '').trim() || 'Mutafarriq';
      const amt = Number(e.amount) || 0;
      grandTotal += amt;
      if (!byCat[cat]) byCat[cat] = { category: cat, count: 0, total: 0 };
      byCat[cat].count += 1; byCat[cat].total += amt;
      const mk = this._dayOf(e.occurredAt).slice(0, 7);
      if (mk) {
        if (!byMonth[mk]) byMonth[mk] = { month: mk, count: 0, total: 0 };
        byMonth[mk].count += 1; byMonth[mk].total += amt;
      }
    });
    return {
      from: (opts && opts.from) || null, to: (opts && opts.to) || null,
      shiftId: (opts && opts.shiftId) || null,
      byCategory: Object.values(byCat).sort((a, b) => b.total - a.total),
      byMonth: Object.values(byMonth).sort((a, b) => String(a.month).localeCompare(String(b.month))),
      grandTotal, count: rows.length
    };
  },

  /* ================= v2.2.0 — expense categories (E1) ================= */
  // Defaults seed sirf tab hote hain jab list bilkul khaali ho (web
  // ensureExpenseCategories rule) — Owner/Manager ke delete kiye hue
  // naam wapas nahi aate kyunke list khaali nahi rehti... jab tak
  // list poori khaali na ho jaye (phir defaults dobara seed hote
  // hain — web jaisa hi).
  ensureExpenseCategories() {
    const rows = this._ensureColl('expenseCategories');
    if (rows.length > 0) return rows;
    this.DEFAULT_EXPENSE_CATEGORIES.forEach((name) => {
      const id = this.nextId('expenseCategories');
      rows.push({ id, name, createdAt: new Date().toISOString() });
      this._noteId('expenseCategories', id);
    });
    return rows;
  },
  // [{id, name, usedCount}] — usedCount = is naam/categoryId wale
  // expenses ki gintee.
  listExpenseCategories() {
    const cats = this.ensureExpenseCategories();
    return cats.map((c) => ({
      id: c.id, name: c.name,
      usedCount: (this.state.expenses || []).filter((e) =>
        (e.categoryId != null && String(e.categoryId) === String(c.id)) ||
        String(e.category || '') === c.name).length
    }));
  },
  addExpenseCategory(name) {
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, message: 'Category ka naam zaroori hai.' };
    if (clean.length > 60) return { ok: false, message: 'Category ka naam 60 characters se zyada nahi ho sakta.' };
    const cats = this.ensureExpenseCategories();
    if (cats.some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
      return { ok: false, message: '"' + clean + '" category pehle se maujood hai.' };
    }
    const cat = { id: this.nextId('expenseCategories'), name: clean, createdAt: new Date().toISOString() };
    cats.push(cat);
    this._noteId('expenseCategories', cat.id);
    return { ok: true, category: cat };
  },
  // Rename — is category ke naam se darj expenses bhi naye naam par
  // chale jate hain taake reports saaf rahen (web rule).
  renameExpenseCategory(id, name) {
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, message: 'Category ka naam zaroori hai.' };
    const cats = this.ensureExpenseCategories();
    const cat = cats.find((c) => String(c.id) === String(id));
    if (!cat) return { ok: false, message: 'Category nahi mili.' };
    if (cats.some((c) => String(c.id) !== String(id) && c.name.toLowerCase() === clean.toLowerCase())) {
      return { ok: false, message: '"' + clean + '" category pehle se maujood hai.' };
    }
    const old = cat.name;
    cat.name = clean;
    (this.state.expenses || []).forEach((e) => {
      if (String(e.category || '') === old) e.category = clean;
    });
    return { ok: true, category: cat };
  },
  // Delete — refuse jab koi expense is category ko istemal kar chuka
  // ho (web rule: rename karein, delete nahi).
  deleteExpenseCategory(id) {
    const cats = this._ensureColl('expenseCategories');
    const cat = cats.find((c) => String(c.id) === String(id));
    if (!cat) return { ok: false, message: 'Category nahi mili.' };
    const used = (this.state.expenses || []).some((e) =>
      (e.categoryId != null && String(e.categoryId) === String(id)) ||
      String(e.category || '') === cat.name);
    if (used) return { ok: false, message: '"' + cat.name + '" category kharchon mein istemal ho chuki hai — is liye delete nahi ho sakti. Chaahein to is ka naam badal lein.' };
    this.state.expenseCategories = cats.filter((c) => String(c.id) !== String(id));
    return { ok: true };
  },

  /* ================= v2.1.0 — range queries, summary, dashboards ================= */
  // Non-voided sales in [from, to] (local YYYY-MM-DD, inclusive).
  // branchId: undefined = all locations; null = warehouse counter
  // only; a number = that branch only. opts.includeVoided=true
  // keeps voided sales in (default: excluded).
  salesInRange(fromISO, toISO, branchId, opts) {
    const includeVoided = !!(opts && opts.includeVoided);
    const from = fromISO ? String(fromISO).slice(0, 10) : null;
    const to = toISO ? String(toISO).slice(0, 10) : null;
    return (this.state.sales || []).filter((s) => {
      if (!includeVoided && s.voidedAt) return false;
      const d = this._dayOf(s.occurredAt);
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (branchId === undefined) return true;
      if (branchId === null) return s.branchId == null;
      return String(s.branchId) === String(branchId);
    }).slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));
  },
  // Transfers (dispatches) in [from, to], each with its computed
  // values (transferBillValues: stamped value, cost, margin).
  // Returns [{ transfer, values }].
  dispatchesInRange(fromISO, toISO) {
    const from = fromISO ? String(fromISO).slice(0, 10) : null;
    const to = toISO ? String(toISO).slice(0, 10) : null;
    return (this.state.transfers || []).filter((t) => {
      const d = this._dayOf(t.date);
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    }).slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
      .map((t) => ({ transfer: t, values: this.transferBillValues(t, this.state.products) }));
  },
  // Sales Summary (web getSalesSummary): totals for a date range
  // and/or one shift. byPayment / byOrderType are sums of sale
  // totals; serviceCharge is the summed service charge; tax is
  // ALWAYS 0 (there is no tax system in this app). Voided sales
  // are excluded from every total and counted separately; deleted
  // sales are counted from the deletedSales log.
  getSalesSummary(opts) {
    const from = opts && opts.from ? String(opts.from).slice(0, 10) : null;
    const to = opts && opts.to ? String(opts.to).slice(0, 10) : null;
    let sales = this.salesInRange(from, to);
    if (opts && opts.shiftId != null) sales = sales.filter((s) => String(s.shiftId) === String(opts.shiftId));
    const voided = (this.state.sales || []).filter((s) => {
      if (!s.voidedAt) return false;
      const d = this._dayOf(s.occurredAt);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (opts && opts.shiftId != null && String(s.shiftId) !== String(opts.shiftId)) return false;
      return true;
    });
    const deleted = (this.state.deletedSales || []).filter((d) => {
      const day = this._dayOf(d.deletedAt);
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
    const byPayment = {}, byOrderType = {};
    let totalSales = 0, serviceCharge = 0;
    sales.forEach((s) => {
      const t = Number(s.total) || 0;
      totalSales += t;
      serviceCharge += Number(s.serviceCharge) || 0;
      byPayment[s.paymentMethod] = (byPayment[s.paymentMethod] || 0) + t;
      byOrderType[s.orderType] = (byOrderType[s.orderType] || 0) + t;
    });
    return {
      from, to, shiftId: (opts && opts.shiftId) || null,
      totalSales, bills: sales.length,
      byPayment, byOrderType, serviceCharge,
      tax: 0,
      voidCount: voided.length,
      voidedTotal: voided.reduce((a, s) => a + (Number(s.total) || 0), 0),
      deletedCount: deleted.length,
      deletedTotal: deleted.reduce((a, d) => a + (Number(d.total) || 0), 0)
    };
  },
  // POS Dashboard (web getPosDashboard): one day's sales — totals
  // and the bill list. Cost/profit are deliberately NOT here (the
  // web POS dashboard does not show them either).
  getPosDashboard(opts) {
    const date = (opts && opts.date) || this._todayLocal();
    const sales = this.salesInRange(date, date);
    const byPayment = {}, byOrderType = {};
    let totalSales = 0, serviceCharge = 0;
    sales.forEach((s) => {
      const t = Number(s.total) || 0;
      totalSales += t;
      serviceCharge += Number(s.serviceCharge) || 0;
      byPayment[s.paymentMethod] = (byPayment[s.paymentMethod] || 0) + t;
      byOrderType[s.orderType] = (byOrderType[s.orderType] || 0) + t;
    });
    return {
      date, totalSales, bills: sales.length, byPayment, byOrderType, serviceCharge,
      sales: sales.map((s) => ({ id: s.id, saleNo: s.saleNo, billNo: this.saleBillNo(s),
        total: s.total, paymentMethod: s.paymentMethod, orderType: s.orderType,
        tableNo: s.tableNo, time: s.occurredAt, cashierName: s.cashierName || '' }))
    };
  },
  // Owner Dashboard (web getOwnerDashboard, local compute): counter
  // sales and warehouse dispatch are computed from their own
  // separate sources and NEVER mixed. Any cost or profit is null
  // whenever an involved item has no purchase price set — figures
  // are never estimated (a null line makes its branch total and
  // the grand total null too).
  // opts: { from, to } or { range: 'today'|'yesterday'|'thisWeek'|'thisMonth' }.
  // Returns { from, to, totals, branches, bills, dispatchTotals,
  // dispatchBranches, dispatches }.
  getOwnerDashboard(opts) {
    let from, to;
    if (opts && opts.range) { const r = this.dateRangeFor(opts.range); from = r.from; to = r.to; }
    else {
      from = opts && opts.from ? String(opts.from).slice(0, 10) : this._todayLocal();
      to = opts && opts.to ? String(opts.to).slice(0, 10) : from;
    }
    const branchNameOf = (id) => {
      if (id == null) return 'Warehouse Counter';
      const b = this.branchById(id);
      return (b && b.name) || ('Branch ' + id);
    };
    // ---- Counter sales ----
    const sales = this.salesInRange(from, to);
    const saleIds = new Set(sales.map((s) => s.id));
    const linesBySale = {};
    (this.state.saleLines || []).forEach((l) => {
      if (!saleIds.has(l.saleId)) return;
      (linesBySale[l.saleId] = linesBySale[l.saleId] || []).push(l);
    });
    const lineCost = (l) => {
      const p = this.productById(l.itemId);
      const pp = (p && p.purchasePrice != null && !isNaN(Number(p.purchasePrice))) ? Number(p.purchasePrice) : null;
      const qty = Number(l.quantity) || 0;
      const unitPrice = Number(l.unitPrice) || 0;
      return { costPrice: pp, lineCost: pp == null ? null : qty * pp,
        lineTotal: qty * unitPrice, lineProfit: pp == null ? null : (qty * unitPrice - qty * pp) };
    };
    let totalSales = 0, costSum = 0, allCostKnown = true, productsSold = 0;
    const branchAcc = {};
    const accFor = (branchId) => {
      const key = branchId == null ? 'counter' : 'b' + branchId;
      if (!branchAcc[key]) branchAcc[key] = { branchId, branchName: branchNameOf(branchId),
        bills: 0, totalSales: 0, cost: 0, costKnown: true, productsSold: 0 };
      return branchAcc[key];
    };
    const bills = sales.map((s) => {
      const acc = accFor(s.branchId);
      acc.bills += 1;
      acc.totalSales += Number(s.total) || 0;
      totalSales += Number(s.total) || 0;
      const lines = (linesBySale[s.id] || []).map((l) => {
        const p = this.productById(l.itemId);
        const c = lineCost(l);
        const qty = Number(l.quantity) || 0;
        productsSold += qty;
        acc.productsSold += qty;
        if (c.lineCost == null) { allCostKnown = false; acc.costKnown = false; }
        else { costSum += c.lineCost; acc.cost += c.lineCost; }
        return { productId: l.itemId, name: (p && p.name) || 'Item', unit: (p && p.unit) || '',
          qty, unitPrice: Number(l.unitPrice) || 0, lineTotal: c.lineTotal,
          costPrice: c.costPrice, lineCost: c.lineCost, lineProfit: c.lineProfit };
      });
      return { id: s.id, saleNo: s.saleNo, billNo: this.saleBillNo(s),
        branchId: s.branchId, branchName: branchNameOf(s.branchId),
        date: s.occurredAt, orderType: s.orderType, paymentMethod: s.paymentMethod,
        subtotal: s.subtotal, discount: s.discount, deliveryCharges: s.deliveryCharges,
        serviceCharge: s.serviceCharge, total: s.total, lines };
    });
    const branches = Object.values(branchAcc).map((a) => ({
      branchId: a.branchId, branchName: a.branchName, bills: a.bills,
      totalSales: a.totalSales, productsSold: a.productsSold,
      cost: a.costKnown ? a.cost : null,
      profit: a.costKnown ? (a.totalSales - a.cost) : null
    }));
    const cost = allCostKnown ? costSum : null;
    // ---- Warehouse dispatch (SB transfers) — separate source ----
    const dispatchesRaw = this.dispatchesInRange(from, to);
    let dispatchQty = 0, dispatchValue = 0, dispatchCost = 0, dispatchMargin = 0;
    let valueKnown = true, costKnown = true, marginKnown = true;
    const dispatchBranchAcc = {};
    const dispatches = dispatchesRaw.map(({ transfer, values }) => {
      dispatchQty += values.totals.qty;
      if (values.totals.valueKnown) dispatchValue += values.totals.value; else valueKnown = false;
      if (values.totals.costKnown) dispatchCost += values.totals.cost; else costKnown = false;
      if (values.totals.marginKnown) dispatchMargin += values.totals.margin; else marginKnown = false;
      const key = transfer.toBranchId == null ? 'counter' : 'b' + transfer.toBranchId;
      if (!dispatchBranchAcc[key]) dispatchBranchAcc[key] = { branchId: transfer.toBranchId,
        branchName: branchNameOf(transfer.toBranchId), dispatches: 0, qty: 0,
        value: 0, valueKnown: true, cost: 0, costKnown: true, margin: 0, marginKnown: true };
      const da = dispatchBranchAcc[key];
      da.dispatches += 1;
      da.qty += values.totals.qty;
      if (values.totals.valueKnown) da.value += values.totals.value; else da.valueKnown = false;
      if (values.totals.costKnown) da.cost += values.totals.cost; else da.costKnown = false;
      if (values.totals.marginKnown) da.margin += values.totals.margin; else da.marginKnown = false;
      return { id: transfer.id, billNo: transfer.billNo || ('SB-' + String(transfer.id).padStart(4, '0')),
        date: transfer.date, fromBranchId: transfer.fromBranchId, toBranchId: transfer.toBranchId,
        toBranchName: branchNameOf(transfer.toBranchId),
        items: values.rows, value: values.totals.valueKnown ? values.totals.value : null,
        cost: values.totals.costKnown ? values.totals.cost : null,
        margin: values.totals.marginKnown ? values.totals.margin : null };
    });
    const dispatchBranches = Object.values(dispatchBranchAcc).map((a) => ({
      branchId: a.branchId, branchName: a.branchName, dispatches: a.dispatches, qty: a.qty,
      value: a.valueKnown ? a.value : null,
      cost: a.costKnown ? a.cost : null,
      margin: a.marginKnown ? a.margin : null
    }));
    return {
      from, to,
      totals: { totalSales, bills: sales.length, productsSold,
        cost, profit: cost == null ? null : (totalSales - cost),
        totalStockTransferred: dispatchQty,
        totalDispatchValue: valueKnown ? dispatchValue : null,
        totalDispatchCost: costKnown ? dispatchCost : null,
        totalDispatchMargin: marginKnown ? dispatchMargin : null },
      branches, bills,
      dispatchTotals: { dispatches: dispatches.length, qty: dispatchQty,
        value: valueKnown ? dispatchValue : null,
        cost: costKnown ? dispatchCost : null,
        margin: marginKnown ? dispatchMargin : null },
      dispatchBranches, dispatches
    };
  },

  /* ================= v2.2.0 — units (I2) ================= */
  // Web P1-2: `unit` hi asal usage unit hai; purchaseUnit null =
  // unit hi kharid unit hai; conversionFactor null = 1. Stock
  // hamesha usage unit mein rehta hai.
  unitPairOf(product) {
    if (!product) return { purchaseUnit: '', usageUnit: '', factor: 1 };
    const factor = (product.conversionFactor != null && Number(product.conversionFactor) > 0)
      ? Number(product.conversionFactor) : 1;
    return {
      purchaseUnit: (product.purchaseUnit && String(product.purchaseUnit).trim()) || product.unit || '',
      usageUnit: (product.usageUnit && String(product.usageUnit).trim()) || product.unit || '',
      factor
    };
  },
  // Dual display — "2 Carton (48 Bottle)". Factor 1 ho to null
  // (purani aik-unit shakal hi rehti hai). balance na diya ho to
  // product ka kul stock istemal hota hai.
  dualDisplayFor(product, balance) {
    if (!product) return null;
    const pair = this.unitPairOf(product);
    if (pair.factor === 1) return null;
    const bal = balance != null ? Number(balance) : this.stockOf(product);
    const inPurchase = Math.round((bal / pair.factor) * 1000) / 1000;
    const inUsage = Math.round(bal * 1000) / 1000;
    return inPurchase + ' ' + pair.purchaseUnit + ' (' + inUsage + ' ' + pair.usageUnit + ')';
  },
  // Kharid unit mein miqdaar → usage unit mein stock miqdaar.
  convertPurchaseQty(product, purchaseQty) {
    const pair = this.unitPairOf(product);
    return (Number(purchaseQty) || 0) * pair.factor;
  },
  // Usage unit mein miqdaar → kharid unit mein miqdaar.
  convertToPurchaseQty(product, usageQty) {
    const pair = this.unitPairOf(product);
    return (Number(usageQty) || 0) / pair.factor;
  },

  /* ================= v2.2.0 — min-stock states (I3) ================= */
  // Web P1-3: aik location ke balance ki haalat — 'out' (Khatam,
  // balance 0; branch par 'none', kyunke wahan item rakha hi nahi
  // gaya), 'low' (Kam Stock, balance > 0 magar threshold ke andar),
  // 'ok'. Threshold na ho to sirf Khatam/OK banta hai. Notices ki
  // on/off setting se haalat nahi badalti (wo sirf notices rokti
  // hai) — is liye yahan lowStockNotifications check nahi hoti.
  stockStateFor(product, branchId) {
    if (!product) return 'none';
    const loc = branchId == null ? this.WAREHOUSE_ID : branchId;
    const isBranch = String(loc) !== String(this.WAREHOUSE_ID);
    const balance = this.stockOf(product, loc);
    if (balance <= 0) return isBranch ? 'none' : 'out';
    const limit = this.lowLimitFor(product);
    if (limit != null && !isNaN(limit) && balance <= limit) return 'low';
    return 'ok';
  },
  // Low-stock list: 'low' ya 'out' haalat wale items (branch par
  // 'none' wale nahi — wahan item rakha hi nahi gaya). branchId na
  // diya ho to Warehouse. Returns [{productId, name, unit, balance,
  // limit, state, dualDisplay}], naam ke hisaab se sorted.
  listLowStock(branchId) {
    const loc = branchId == null ? this.WAREHOUSE_ID : branchId;
    return (this.state.products || [])
      .map((p) => {
        const state = this.stockStateFor(p, loc);
        return { productId: p.id, name: p.name, unit: p.unit || '',
          balance: this.stockOf(p, loc), limit: this.lowLimitFor(p), state,
          dualDisplay: this.dualDisplayFor(p, this.stockOf(p, loc)) };
      })
      .filter((r) => r.state === 'low' || r.state === 'out')
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  },

  /* ================= v2.2.0 — deal components (D1) ================= */
  // Deal Builder: aik deal item (finished) ke components, save ki
  // hui tarteeb mein. Row: {id, dealItemId, kind
  // ('menu'|'custom'|'inventory'), refItemId (custom par null),
  // name, quantity, unit}. name/unit save hone ke waqt ke snapshot
  // hain (menu/inventory ke liye picked item se).
  getDealComponents(dealItemId) {
    return (this.state.dealComponents || [])
      .filter((c) => String(c.dealItemId) === String(dealItemId))
      .slice().sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0))
      .map((c) => ({ id: c.id, dealItemId: c.dealItemId, kind: c.kind,
        refItemId: c.refItemId == null ? null : c.refItemId, name: c.name,
        quantity: c.quantity, unit: c.unit || '' }));
  },
  // Poori component list replace kar deta hai (web saveDealComponents
  // ki tarah). Rules: deal finished hona chahiye; 'menu' ref sirf
  // finished, 'inventory' ref sirf raw; 'custom' ko naam chahiye aur
  // us ka refItemId hamesha null. Max 50 components.
  saveDealComponents(dealItemId, components) {
    const deal = this.productById(dealItemId);
    if (!deal) return { ok: false, message: 'Deal item nahi mila.' };
    if (deal.type !== 'finished') return { ok: false, message: '"' + (deal.name || '') + '" finish item nahi hai — deal sirf Finish Good item par ban sakta hai.' };
    const list = Array.isArray(components) ? components : [];
    if (list.length > 50) return { ok: false, message: 'Deal mein 50 se zyada components nahi ho sakte.' };
    const prepared = [];
    for (const c of list) {
      const kind = c && c.kind;
      if (kind !== 'menu' && kind !== 'custom' && kind !== 'inventory') {
        return { ok: false, message: 'Component ki kind durust likhein (menu / custom / inventory).' };
      }
      const qty = Number(c && c.quantity) || 0;
      if (!qty || qty <= 0 || qty > 1000000) return { ok: false, message: 'Component ki miqdaar durust likhein (0 se zyada).' };
      if (kind === 'custom') {
        const name = String((c && c.name) || '').trim();
        if (!name) return { ok: false, message: 'Custom hisse ka naam likhein.' };
        prepared.push({ kind, refItemId: null, name, quantity: qty, unit: String((c && c.unit) || '').trim() });
        continue;
      }
      if (c.refItemId == null) {
        return { ok: false, message: kind === 'menu' ? 'Menu item chunein.' : 'Raw material (inventory) item chunein.' };
      }
      const ref = this.productById(c.refItemId);
      if (!ref) return { ok: false, message: 'Component item nahi mila.' };
      if (kind === 'menu' && ref.type !== 'finished') return { ok: false, message: '"' + (ref.name || '') + '": Menu Item sirf Finish Good ho sakta hai.' };
      if (kind === 'inventory' && ref.type !== 'raw') return { ok: false, message: '"' + (ref.name || '') + '": Inventory hissa sirf Raw Material ho sakta hai.' };
      prepared.push({ kind, refItemId: ref.id, name: ref.name, quantity: qty, unit: ref.unit || '' });
    }
    this.state.dealComponents = (this.state.dealComponents || []).filter((c) => String(c.dealItemId) !== String(deal.id));
    prepared.forEach((p) => {
      const id = this.nextId('dealComponents');
      this._ensureColl('dealComponents').push({
        id, dealItemId: deal.id, kind: p.kind, refItemId: p.refItemId,
        name: p.name, quantity: p.quantity, unit: p.unit,
        createdAt: new Date().toISOString()
      });
      this._noteId('dealComponents', id);
    });
    return { ok: true, components: this.getDealComponents(deal.id) };
  },
  // Sale-time needs (createSale istemal karta hai; POS worker bhi
  // isi ko call kar sakta hai): checked sale lines se Deals-category
  // items ke 'inventory' components ki kul zaroorat — refItemId ke
  // hisaab se aggregate. 'menu'/'custom' kabhi nahi aate (wo stock
  // nahi kaatte). Returns {ok:true, needs:[{refItemId, quantity,
  // dealName}]}. Sirf Deals-category items ke components gine jate
  // hain (web createSale rule).
  dealComponentNeeds(checkedLines) {
    const needs = new Map();
    (checkedLines || []).forEach((l) => {
      const product = this.productById(l.productId);
      if (!product || product.category !== 'Deals') return;
      const comps = this.getDealComponents(product.id);
      comps.forEach((c) => {
        if (c.kind !== 'inventory' || c.refItemId == null) return;
        const need = (Number(c.quantity) || 0) * (Number(l.qty) || 0);
        const cur = needs.get(String(c.refItemId));
        if (cur) cur.quantity = Math.round((cur.quantity + need) * 1000) / 1000;
        else needs.set(String(c.refItemId), { refItemId: c.refItemId, quantity: Math.round(need * 1000) / 1000, dealName: product.name });
      });
    });
    return { ok: true, needs: Array.from(needs.values()) };
  },

  /* ================= v2.2.0 — detailed analytics (R1) ================= */
  // Sales Summary — Tafseel (web getSalesAnalytics, P1-6): [from, to]
  // local YYYY-MM-DD inclusive, non-voided sales se. opts {from, to,
  // branchId} — branchId undefined = all, null = warehouse counter
  // only. Hour/weekday DUKAN ke local time par hain (web PKT use
  // karta hai; desktop local time hi shop time hai).
  // Returns {from, to, branchId, billCount, totalAmount,
  // averageOrderValue, uniqueItems, topItems:[{itemId, itemName,
  // quantity, amount}] (top 5, amount ke hisaab se), byHour:[24 ×
  // {hour, count, total}], busiestHour (null jab koi bill na ho),
  // byWeekday:[7 × {weekday (0=Mon), label, count, total}],
  // byPayment:[{method, count, total, share%}], topKhataCustomers
  // (top 5), repeatCustomerCount (2+ bills wale Khata customers)}.
  getDetailedSummary(opts) {
    const from = opts && opts.from ? String(opts.from).slice(0, 10) : this._todayLocal();
    const to = opts && opts.to ? String(opts.to).slice(0, 10) : from;
    const branchId = opts ? opts.branchId : undefined;
    const sales = this.salesInRange(from, to, branchId);
    const totalAmount = sales.reduce((a, s) => a + (Number(s.total) || 0), 0);
    const saleIds = new Set(sales.map((s) => s.id));
    const itemMap = new Map();
    (this.state.saleLines || []).forEach((l) => {
      if (!saleIds.has(l.saleId)) return;
      const p = this.productById(l.itemId);
      const cur = itemMap.get(String(l.itemId)) || { itemId: l.itemId, itemName: (p && p.name) || 'Item', quantity: 0, amount: 0 };
      cur.quantity += Number(l.quantity) || 0;
      cur.amount += (Number(l.unitPrice) || 0) * (Number(l.quantity) || 0);
      itemMap.set(String(l.itemId), cur);
    });
    const topItems = Array.from(itemMap.values())
      .sort((a, b) => b.amount - a.amount).slice(0, 5);
    const labels = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const hourMap = new Map(), dayMap = new Map(), payMap = new Map(), custMap = new Map();
    sales.forEach((s) => {
      const d = new Date(s.occurredAt);
      const hour = isNaN(d.getTime()) ? 0 : d.getHours();
      const h = hourMap.get(hour) || { count: 0, total: 0 };
      h.count += 1; h.total += Number(s.total) || 0; hourMap.set(hour, h);
      const weekday = isNaN(d.getTime()) ? 0 : (d.getDay() + 6) % 7;
      const wd = dayMap.get(weekday) || { count: 0, total: 0 };
      wd.count += 1; wd.total += Number(s.total) || 0; dayMap.set(weekday, wd);
      const p = payMap.get(s.paymentMethod) || { count: 0, total: 0 };
      p.count += 1; p.total += Number(s.total) || 0; payMap.set(s.paymentMethod, p);
      if (s.customerId != null) {
        const c = custMap.get(String(s.customerId)) || { customerId: s.customerId, name: '', bills: 0, total: 0 };
        c.bills += 1; c.total += Number(s.total) || 0; custMap.set(String(s.customerId), c);
      }
    });
    custMap.forEach((c) => {
      const cust = (this.state.khataCustomers || []).find((x) => String(x.id) === String(c.customerId));
      c.name = (cust && cust.name) || '—';
    });
    const byHour = Array.from({ length: 24 }, (_, hour) => ({
      hour, count: (hourMap.get(hour) || {}).count || 0, total: (hourMap.get(hour) || {}).total || 0
    }));
    const busiest = byHour.reduce((best, h) => (h.count > (best ? best.count : 0) ? h : best), null);
    return {
      from, to, branchId: branchId === undefined ? null : branchId,
      billCount: sales.length, totalAmount,
      averageOrderValue: sales.length > 0 ? Math.round((totalAmount / sales.length) * 100) / 100 : 0,
      uniqueItems: itemMap.size,
      topItems,
      byHour,
      busiestHour: busiest && busiest.count > 0 ? busiest.hour : null,
      byWeekday: labels.map((label, weekday) => ({
        weekday, label, count: (dayMap.get(weekday) || {}).count || 0, total: (dayMap.get(weekday) || {}).total || 0
      })),
      byPayment: Array.from(payMap.entries()).map(([method, v]) => ({
        method, count: v.count, total: v.total,
        share: totalAmount > 0 ? Math.round((v.total / totalAmount) * 10000) / 100 : 0
      })).sort((a, b) => b.total - a.total),
      topKhataCustomers: Array.from(custMap.values()).sort((a, b) => b.total - a.total).slice(0, 5),
      repeatCustomerCount: Array.from(custMap.values()).filter((c) => c.bills > 1).length
    };
  },

  /* ================= v2.2.0 — printer picker / test print (P-1/P-2) ================= */
  // Saved printer names (web posSettings: printerName user-typed,
  // savedPrinters list, printerTestedAt aakhri Test Print). Desktop
  // par printerName legacy generic naam hai; billPrinterName /
  // kotPrinterName alag-alag save hote hain. NOTE: ye sirf naam
  // save karta hai — asal print hamesha browser print dialog se
  // hota hai (native BT/WiFi direct print P-5 desktop ka kaam hai,
  // is DB layer mein nahi).
  getPrinterSettings() {
    const s = this.state.settings || {};
    return {
      printerName: s.printerName || '',
      billPrinterName: s.billPrinterName || '',
      kotPrinterName: s.kotPrinterName || '',
      savedPrinters: Array.isArray(s.savedPrinters) ? s.savedPrinters.slice() : [],
      printerTestedAt: s.printerTestedAt == null ? null : s.printerTestedAt
    };
  },
  // Picked printer save karein. opts {name, kind} — kind 'bill'
  // (default): billPrinterName + legacy printerName; 'kot':
  // kotPrinterName; 'both': teeno. Naam savedPrinters ki list mein
  // sab se upar aa jata hai (dedupe, max 30). Khaali naam sirf
  // clear karta hai (list mein nahi jata).
  setPrinter(opts) {
    const name = typeof opts === 'string' ? opts : String((opts && opts.name) || '').trim();
    if (name.length > 120) return { ok: false, message: 'Printer ka naam 120 characters se zyada nahi ho sakta.' };
    const kind = (opts && opts.kind) || 'bill';
    if (kind !== 'bill' && kind !== 'kot' && kind !== 'both') return { ok: false, message: 'Printer kind bill, kot ya both hoti hai.' };
    const s = this.state.settings || {};
    if (kind === 'bill' || kind === 'both') { s.billPrinterName = name; s.printerName = name; }
    if (kind === 'kot' || kind === 'both') { s.kotPrinterName = name; }
    if (name) {
      const list = (Array.isArray(s.savedPrinters) ? s.savedPrinters : []).filter((n) => n !== name);
      list.unshift(name);
      s.savedPrinters = list.slice(0, 30);
    }
    return { ok: true, printers: this.getPrinterSettings() };
  },
  // Test Print ka waqt stamp karein (P-2 — POS worker test slip
  // print karne ke baad ye call karta hai).
  recordPrinterTest() {
    const at = new Date().toISOString();
    if (!this.state.settings) this.state.settings = {};
    this.state.settings.printerTestedAt = at;
    return { ok: true, printerTestedAt: at };
  },

  /* ================= v2.2.0 — Split KOT (P-4) ================= */
  // KOT stations save karein: [{id, name, categories:[...],
  // printerName:''}]. Aik category sirf aik station mein ho sakti
  // hai — dobara aane wali category baad wale station se hata di
  // jati hai (pehla station jeetta hai; web client bhi save se pehle
  // saaf karta hai). Max 20 stations. splitKot flag alag se
  // settings mein rehta hai (POS worker set karta hai).
  saveKotStations(stations) {
    const list = Array.isArray(stations) ? stations : [];
    if (list.length > 20) return { ok: false, message: 'KOT stations 20 se zyada nahi ho sakte.' };
    const seenCats = new Set();
    const clean = [];
    for (const st of list) {
      const id = String((st && st.id) || '').trim();
      const name = String((st && st.name) || '').trim();
      if (!id) return { ok: false, message: 'Har KOT station ki id zaroori hai.' };
      if (!name) return { ok: false, message: 'Har KOT station ka naam zaroori hai.' };
      if (id.length > 60 || name.length > 60) return { ok: false, message: 'KOT station ki id/naam 60 characters se zyada nahi ho sakta.' };
      const cats = [];
      (Array.isArray(st.categories) ? st.categories : []).forEach((c) => {
        const cc = String(c || '').trim();
        if (!cc || cc.length > 80 || seenCats.has(cc.toLowerCase())) return;
        seenCats.add(cc.toLowerCase());
        cats.push(cc);
      });
      const printerName = String((st && st.printerName) || '').trim().slice(0, 120);
      clean.push({ id, name, categories: cats.slice(0, 200), printerName });
    }
    if (!this.state.settings) this.state.settings = {};
    this.state.settings.kotStations = clean;
    return { ok: true, stations: clean };
  },
  // Sale/cart lines ko KOT slips mein baantein (web kotSlips rule):
  // splitKot OFF ya stations khaali hon to aik hi slip (pehle jaisi);
  // ON ho to har line apni category wale station par jati hai, jis
  // category ka koi station na ho wo PEHLE station par jati hai —
  // koi item KOT se gayab nahi hota. Har slip: {stationId,
  // stationName (null = aik hi slip), printerName (station ka, warna
  // kotPrinterName, warna printerName), lines}.
  // lines: [{itemId|productId, name, category, quantity|qty, ...}].
  groupKotLines(lines, opts) {
    const all = Array.isArray(lines) ? lines : [];
    const s = (opts && opts.settings) || this.state.settings || {};
    const stations = Array.isArray(s.kotStations) ? s.kotStations : [];
    const fallbackPrinter = s.kotPrinterName || s.printerName || '';
    if (!s.splitKot || stations.length === 0) {
      return [{ stationId: null, stationName: null, printerName: fallbackPrinter, lines: all }];
    }
    const byStation = new Map();
    all.forEach((l) => {
      const cat = l.category != null ? String(l.category) : null;
      let idx = cat != null ? stations.findIndex((st) => (st.categories || []).indexOf(cat) !== -1) : -1;
      if (idx < 0) idx = 0;
      if (!byStation.has(idx)) byStation.set(idx, []);
      byStation.get(idx).push(l);
    });
    const slips = [];
    stations.forEach((st, i) => {
      const ls = byStation.get(i);
      if (ls && ls.length > 0) {
        slips.push({ stationId: st.id, stationName: st.name,
          printerName: st.printerName || fallbackPrinter, lines: ls });
      }
    });
    return slips.length > 0 ? slips : [{ stationId: null, stationName: null, printerName: fallbackPrinter, lines: all }];
  },

  /* ================= v2.2.0 — incremental KOT numbering (P2-6) ================= */
  // Cart ki shakal (signature) — "itemId:qty" sorted, '|' se juri
  // hui (web nextTableKotNo rule). lines: [{itemId|productId,
  // qty|quantity}].
  kotSignature(lines) {
    return (Array.isArray(lines) ? lines : [])
      .map((l) => String(l.itemId != null ? l.itemId : l.productId) + ':' + String(Number(l.qty != null ? l.qty : l.quantity) || 0))
      .sort().join('|');
  },
  // Dine-in table ke liye KOT number (web nextTableKotNo, desktop
  // par settings.kotSeq mein persisted — restart ke baad bhi yaad
  // rehta hai): base = is order ka orderNo (shift ki bill gintee
  // se); signature wahi ho to wahi number; signature badli ho to
  // agla number (base + count - 1); base badla ho to count dobara 1
  // se. Returns {ok:true, kotNo} ya {ok:false, message}.
  nextKotNo(tableNo, baseNo, signature) {
    const table = Number(tableNo);
    if (!table || table < 1) return { ok: false, message: 'KOT number ke liye Table number chahiye.' };
    const base = Number(baseNo) || 0;
    const sig = String(signature || '');
    if (!this.state.settings) this.state.settings = {};
    if (!this.state.settings.kotSeq || typeof this.state.settings.kotSeq !== 'object') this.state.settings.kotSeq = {};
    const map = this.state.settings.kotSeq;
    const key = String(table);
    const cur = map[key];
    if (cur && cur.base === base) {
      if (cur.signature === sig) return { ok: true, kotNo: base + cur.count - 1 };
      const next = { base, count: cur.count + 1, signature: sig };
      map[key] = next;
      return { ok: true, kotNo: base + next.count - 1 };
    }
    map[key] = { base, count: 1, signature: sig };
    return { ok: true, kotNo: base };
  },
  // Table khaali ho to us ka KOT sequence saaf karein (agla order
  // dobara base se shuru hota hai).
  clearKotSeq(tableNo) {
    const map = this.state.settings && this.state.settings.kotSeq;
    if (map) delete map[String(tableNo)];
    return { ok: true };
  },

  /* ================= v2.2.0 — repeat customer (P2-3) ================= */
  // Khata customer ko phone number se dhoondein (delivery par
  // repeat-customer auto-fill). Number normalize hota hai (spaces /
  // dashes / + hata kar) aur aakhri 10 digits milne par bhi match
  // hota hai (+92 / 0 prefix ka farq nahi parta). Returns
  // {ok:true, customer} ya {ok:false, message}.
  findKhataCustomerByPhone(phone) {
    const digits = String(phone || '').replace(/[^0-9]/g, '');
    if (!digits) return { ok: false, message: 'Phone number likhein.' };
    const tail = digits.slice(-10);
    const hit = (this.state.khataCustomers || []).find((c) => {
      const d = String(c.phone || '').replace(/[^0-9]/g, '');
      if (!d) return false;
      return d === digits || d.slice(-10) === tail;
    });
    if (!hit) return { ok: false, message: 'Is number ka customer nahi mila.' };
    return { ok: true, customer: hit };
  },

  /* ================= v2.2.0 — menu export/import (M1) ================= */
  // Menu-only export (web exportMenu): sirf finished items — naam,
  // category, price, unit, SKU, photo flag. NO stock, NO cost, NO
  // raw materials. Returns {app:'sahara-bakers-menu', version:1,
  // exportedAt, items:[...]} (category phir naam ke hisaab se sorted).
  exportMenu() {
    const items = (this.state.products || [])
      .filter((p) => p.type === 'finished')
      .slice().sort((a, b) => String(a.category || '').localeCompare(String(b.category || '')) ||
        String(a.name || '').localeCompare(String(b.name || '')))
      .map((p) => ({ name: p.name, category: p.category || 'Other Items',
        price: p.price == null ? null : Number(p.price), unit: p.unit || 'Pcs',
        sku: p.sku || null, hasPhoto: p.image != null }));
    return { app: 'sahara-bakers-menu', version: 1, exportedAt: new Date().toISOString(), items };
  },
  // Menu-only import (web importMenu): sahara-bakers-menu JSON
  // document (object ya JSON string). Validate pehle — ghalat file
  // reject, kuch import nahi hota. Sirf NAYE finished items add
  // hote hain (stock 0, no cost, no photo); naam+category ya SKU se
  // milne wala item SKIP hota hai — maujooda item ka naam/price/
  // stock/photo KABHI overwrite nahi hota. Returns {ok:true, added,
  // skipped, errors} ya {ok:false, message, added:0, skipped:0,
  // errors:[]}.
  importMenu(data) {
    let doc = data;
    if (typeof data === 'string') {
      try { doc = JSON.parse(data); }
      catch (e) {
        return { ok: false, message: 'Menu file durust nahi hai (JSON nahi). Koi item add nahi hua.', added: 0, skipped: 0, errors: [] };
      }
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      return { ok: false, message: 'Menu file durust nahi hai — file parh nahi sakay. Sahara Bakers ki export ki hui menu file chunein.', added: 0, skipped: 0, errors: [] };
    }
    if (doc.app !== 'sahara-bakers-menu') {
      return { ok: false, message: 'Ye Sahara Bakers ki menu file nahi hai — import reject kar diya gaya. Koi item add nahi hua.', added: 0, skipped: 0, errors: [] };
    }
    if (!Array.isArray(doc.items)) {
      return { ok: false, message: 'Menu file mein items ki list maujood nahi hai — import reject kar diya gaya. Koi item add nahi hua.', added: 0, skipped: 0, errors: [] };
    }
    if (doc.items.length > 1000) {
      return { ok: false, message: 'Menu file bohat bari hai (1000 items se zyada).', added: 0, skipped: 0, errors: [] };
    }
    const keyOf = (name, category) => String(name || '').trim().toLowerCase() + '|' + String(category || '').trim().toLowerCase();
    const seen = new Set((this.state.products || []).map((p) => keyOf(p.name, p.category)));
    const seenSku = new Set((this.state.products || []).map((p) => (p.sku || '').trim().toLowerCase()).filter(Boolean));
    const seenId = new Set((this.state.products || []).map((p) => String(p.id)));
    let added = 0, skipped = 0;
    const errors = [];
    doc.items.forEach((raw) => {
      const it = (raw && typeof raw === 'object') ? raw : {};
      const name = typeof it.name === 'string' ? it.name.trim() : '';
      const category = (typeof it.category === 'string' && it.category.trim()) ? it.category.trim() : 'Other Items';
      if (!name) { errors.push('Aik item ka naam khaali tha — wo skip ho gaya.'); skipped += 1; return; }
      const sku = (typeof it.sku === 'string' && it.sku.trim()) ? it.sku.trim() : null;
      if ((it.id != null && seenId.has(String(it.id))) || seen.has(keyOf(name, category)) ||
        (sku != null && seenSku.has(sku.toLowerCase()))) {
        skipped += 1; return;
      }
      const price = (typeof it.price === 'number' && it.price >= 0) ? it.price : null;
      const unit = (typeof it.unit === 'string' && it.unit.trim()) ? it.unit.trim().slice(0, 30) : 'Pcs';
      const id = this.nextId('products');
      const item = {
        id, name: name.slice(0, 120), price, purchasePrice: null, costPrice: null,
        foodCost: null,
        category: category.slice(0, 60), type: 'finished', unit,
        sku, barcode: null, lowThreshold: null, status: 'active', image: null,
        expiryTracked: false, stock: 0,
        branchStocks: [{ branchId: this.WAREHOUSE_ID, qty: 0 }, { branchId: 2, qty: 0 }, { branchId: 3, qty: 0 }],
        purchaseUnit: null, usageUnit: null, conversionFactor: null
      };
      this._ensureColl('products').push(item);
      this._noteId('products', id);
      seen.add(keyOf(name, category));
      if (sku != null) seenSku.add(sku.toLowerCase());
      seenId.add(String(id));
      added += 1;
    });
    if (added > 0) this.buildIndexes();
    return { ok: true, added, skipped, errors };
  },

  /* ================= v2.2.0 — CSV bulk product import (M2) ================= */
  // Saada CSV parser (web parseProductCsv jaisa): comma-separated,
  // double-quote wale fields support karta hai. Header row ki
  // pehchan column naamon se hoti hai (name, category, type, unit,
  // price, purchase price, sku); header na mile to tarteeb mani
  // jati hai: name, category, type, unit, price, purchase price, sku.
  _parseProductCsv(text) {
    const grid = [];
    let row = [], field = '', inQuotes = false;
    const src = String(text || '');
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 1; }
          else inQuotes = false;
        } else field += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        row.push(field); field = '';
        if (row.some((c) => String(c).trim() !== '')) grid.push(row);
        row = [];
      } else field += ch;
    }
    row.push(field);
    if (row.some((c) => String(c).trim() !== '')) grid.push(row);
    return grid;
  },
  // Bulk product import (web importProducts P2-11, desktop par
  // add/update): rows = [{id?, name, category?, type?, unit?,
  // price?, purchasePrice?, foodCost?, sku?}] ya CSV text string.
  // CSV header 'Food Cost' bhi pehchana jata hai. Match: id
  // diya ho aur maujood ho to us row ko update; warna naam
  // (case-insensitive) se match ho to update; warna naya item add
  // (stock 0). UPDATE sirf wahi fields badalta hai jo row mein
  // diye gaye hon — price/purchasePrice/foodCost null/khaali ho to
  // purani price waisi hi rehti hai (koi price kabhi invent nahi
  // hoti, null null hi rehta hai). SKU kisi AUR item se takraye to
  // wo row skip hoti hai (reason ke saath). Returns {ok:true,
  // added, updated, skipped:[{row, name, reason}]}. v2.3.0 (X1):
  // importProductsXLSX wahi rules pehle se parhe hue rows par
  // lagata hai (shared _importProductRows).
  importProductsCSV(rows) {
    let list = rows;
    if (typeof rows === 'string') {
      const grid = this._parseProductCsv(rows);
      if (grid.length === 0) return { ok: true, added: 0, updated: 0, skipped: [] };
      const norm = (s) => String(s || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
      const headerIdx = new Map();
      grid[0].forEach((cell, i) => {
        const n = norm(cell);
        if (n === 'name' || n === 'productname' || n === 'itemname') headerIdx.set('name', i);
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
      const cols = { name: col('name', 0), category: col('category', 1), type: col('type', 2),
        unit: col('unit', 3), price: col('price', 4), purchasePrice: col('purchasePrice', 5), sku: col('sku', 6),
        foodCost: col('foodCost', -1) };
      const dataRows = hasHeader ? grid.slice(1) : grid;
      list = dataRows.map((r) => ({
        name: cols.name >= 0 ? r[cols.name] : '', category: cols.category >= 0 ? r[cols.category] : '',
        type: cols.type >= 0 ? r[cols.type] : '', unit: cols.unit >= 0 ? r[cols.unit] : '',
        price: cols.price >= 0 ? r[cols.price] : '', purchasePrice: cols.purchasePrice >= 0 ? r[cols.purchasePrice] : '',
        foodCost: cols.foodCost >= 0 ? r[cols.foodCost] : '',
        sku: cols.sku >= 0 ? r[cols.sku] : ''
      }));
    }
    if (!Array.isArray(list)) return { ok: false, message: 'CSV rows ki list chahiye.', added: 0, updated: 0, skipped: [] };
    const res = this._importProductRows(list);
    return { ok: true, added: res.added, updated: res.updated, skipped: res.skipped };
  },
  // v2.3.0 (X1): .xlsx bulk product import — .xlsx bytes ka parse
  // renderer karta hai (Worker D); yahan sirf pehle se parhe hue
  // rows aate hain, importProductsCSV wali row shape mein
  // {id?, name, category?, type?, unit?, price?, purchasePrice?,
  // foodCost?, sku?}. Validation/dedupe bilkul wahi jo CSV ki hai
  // (dekhein _importProductRows). Returns {ok:true, added, updated,
  // skipped:[{row, name, reason}]} ya {ok:false, message}.
  importProductsXLSX(rows) {
    if (!Array.isArray(rows)) return { ok: false, message: 'XLSX rows ki list chahiye.', added: 0, updated: 0, skipped: [] };
    const res = this._importProductRows(rows);
    return { ok: true, added: res.added, updated: res.updated, skipped: res.skipped };
  },
  // Shared row engine for importProductsCSV + importProductsXLSX:
  // match id se pehle (id match ko naam ki zaroorat nahi), warna
  // naam se (case-insensitive). UPDATE sirf wahi fields badalta hai
  // jo row mein diye gaye hon — price/purchasePrice/foodCost
  // null/khaali ho to purani value waisi hi rehti hai (koi price
  // kabhi invent nahi hoti, null null hi rehta hai). SKU kisi AUR
  // item se takraye to wo row skip hoti hai (reason ke saath).
  // Naye items: stock 0, purchasePrice/foodCost null jab tak row na
  // de. Returns {added, updated, skipped}.
  _importProductRows(list) {
    let added = 0, updated = 0;
    const skipped = [];
    const numOrNull = (v) => {
      if (v == null || String(v).trim() === '') return null;
      const n = Number(v);
      return (!isNaN(n) && n >= 0) ? n : null;
    };
    list.forEach((raw, idx) => {
      const rowNo = idx + 1;
      const it = (raw && typeof raw === 'object') ? raw : {};
      const name = typeof it.name === 'string' ? it.name.trim() : String(it.name || '').trim();
      // Match pehle id se (id diya ho aur maujood ho to naam ki
      // zaroorat nahi — sirf price badalne wali row mein naam nahi
      // hota); warna naam se match.
      let target = null;
      if (it.id != null) target = this.productById(it.id) || null;
      if (!target && !name) { skipped.push({ row: rowNo, name: '', reason: 'Naam khaali hai — row skip ho gayi.' }); return; }
      if (!target) {
        target = (this.state.products || []).find((p) => String(p.name || '').trim().toLowerCase() === name.toLowerCase()) || null;
      }
      const rowName = name || (target && target.name) || '';
      const sku = (it.sku != null && String(it.sku).trim() !== '') ? String(it.sku).trim() : null;
      if (sku != null) {
        const clash = this.productBySku(sku);
        if (clash && (!target || String(clash.id) !== String(target.id))) {
          skipped.push({ row: rowNo, name: rowName, reason: 'Ye SKU pehle se maujood hai (' + (clash.name || '') + ') — row skip ho gayi.' });
          return;
        }
      }
      const price = numOrNull(it.price);
      const purchasePrice = numOrNull(it.purchasePrice);
      const foodCost = numOrNull(it.foodCost);
      if (target) {
        // UPDATE: sirf diye gaye fields; price null/khaali = purani
        // price waisi hi (kabhi overwrite nahi hoti).
        if (it.category != null && String(it.category).trim() !== '') target.category = String(it.category).trim().slice(0, 60);
        if (it.type === 'raw' || it.type === 'finished') target.type = it.type;
        if (it.unit != null && String(it.unit).trim() !== '') target.unit = String(it.unit).trim().slice(0, 30);
        if (price != null) target.price = price;
        if (purchasePrice != null) target.purchasePrice = purchasePrice;
        if (foodCost != null) target.foodCost = foodCost;
        if (sku != null) target.sku = sku;
        updated += 1;
        return;
      }
      const type = (it.type === 'raw' || it.type === 'finished') ? it.type : 'finished';
      const id = this.nextId('products');
      const item = {
        id, name: name.slice(0, 120),
        price,
        purchasePrice,
        foodCost,
        costPrice: null,
        category: (it.category != null && String(it.category).trim() !== '') ? String(it.category).trim().slice(0, 60) : 'Other Items',
        type,
        unit: (it.unit != null && String(it.unit).trim() !== '') ? String(it.unit).trim().slice(0, 30) : 'Pcs',
        sku, barcode: null, lowThreshold: null, status: 'active', image: null,
        expiryTracked: false, stock: 0,
        branchStocks: [{ branchId: this.WAREHOUSE_ID, qty: 0 }, { branchId: 2, qty: 0 }, { branchId: 3, qty: 0 }],
        purchaseUnit: null, usageUnit: null, conversionFactor: null
      };
      this._ensureColl('products').push(item);
      this._noteId('products', id);
      added += 1;
    });
    if (added > 0) this.buildIndexes();
    return { added, updated, skipped };
  },

  /* ================= v2.2.0 — inventory dashboard (I5) ================= */
  // Inventory dashboard counts (web dashboard lowStockCount jaisa,
  // Warehouse balance par): total/raw/finished, low-stock (state
  // 'low' ya 'out'), out-of-stock (state 'out'), priced/unpriced.
  inventoryCounts() {
    let rawCount = 0, finishedCount = 0, lowStockCount = 0, outOfStockCount = 0, pricedCount = 0;
    (this.state.products || []).forEach((p) => {
      if (p.type === 'raw') rawCount += 1;
      else finishedCount += 1;
      if (p.price != null) pricedCount += 1;
      const state = this.stockStateFor(p, this.WAREHOUSE_ID);
      if (state === 'low' || state === 'out') lowStockCount += 1;
      if (state === 'out') outOfStockCount += 1;
    });
    const total = (this.state.products || []).length;
    return { totalProducts: total, rawCount, finishedCount,
      lowStockCount, outOfStockCount, pricedCount, unpricedCount: total - pricedCount };
  },
  // Required-vs-have table (web S10): har raw item jo kisi recipe
  // mein istemal hota hai — required = tamam recipes mein us ki kul
  // miqdaar (har finish item ki 1 unit banane ke liye), have =
  // Warehouse stock, shortfall = kami (0 se kam nahi), state 'ok' /
  // 'short' (kuch hai, poora nahi) / 'out' (kuch nahi). usedBy =
  // kin finish items ki recipe mein hai (qtyPerUnit ke saath).
  requiredVsHave() {
    const agg = new Map();
    (this.state.recipes || []).forEach((r) => {
      const finish = this.productById(r.finishProductId);
      (r.lines || []).forEach((l) => {
        const raw = this.productById(l.productId);
        if (!raw) return;
        const cur = agg.get(String(raw.id)) || { productId: raw.id, name: raw.name,
          unit: raw.unit || '', required: 0, usedBy: [] };
        cur.required = Math.round((cur.required + (Number(l.qty) || 0)) * 1000) / 1000;
        cur.usedBy.push({ finishProductId: r.finishProductId,
          finishName: (finish && finish.name) || 'Item', qtyPerUnit: Number(l.qty) || 0 });
        agg.set(String(raw.id), cur);
      });
    });
    return Array.from(agg.values()).map((r) => {
      const have = this.stockOf(this.productById(r.productId), this.WAREHOUSE_ID);
      return Object.assign({}, r, { have,
        shortfall: Math.max(0, Math.round((r.required - have) * 1000) / 1000),
        state: have >= r.required ? 'ok' : (have > 0 ? 'short' : 'out') });
    }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  },

  /* ================= v2.1.0 — backup export / validate / import ================= */
  // Wrapped export format (v2): { app, version, exportedAt, data }.
  // The on-disk data file and backupOnClose keep writing the raw
  // state; this wrapper is what Settings "Backup download" writes,
  // and what validateBackup/importBackup understand.
  exportBackup() {
    return {
      app: 'sahara-bakers-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      data: this.state
    };
  },
  // Validate a parsed backup BEFORE anything is replaced.
  // Accepts BOTH the new wrapper format and the legacy raw desktop
  // state (accept-with-warning). REJECTS web-format backups (their
  // schema uses items/users, not products/appUsers) with a clear
  // message. Returns { ok, warning, data, isWrapper } or
  // { ok: false, message } (Roman Urdu). Never touches state.
  validateBackup(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: 'Backup file durust nahi hai — file khaali ya ghalat format hai. Current data waisa hi hai.' };
    }
    const isWrapper = parsed.app != null || parsed.data != null;
    let data = parsed;
    let warning = null;
    // Web-format backup: the web export puts its tables at the TOP
    // level (items/users/movements) instead of products/appUsers/
    // stockMovements, and has no `data` wrapper. Never import it
    // into the desktop store — the schema is different.
    if (Array.isArray(parsed.items) || Array.isArray(parsed.users)) {
      return { ok: false, message: 'Ye WEB app ka backup hai — desktop mein web backup restore nahi ho sakta (schema alag hai: items/users ke bajaye products/appUsers chahiye). Current data waisa hi hai.' };
    }
    if (isWrapper) {
      if (parsed.app !== 'sahara-bakers-backup') {
        return { ok: false, message: 'Ye backup Sahara Bakers ka nahi hai (app: ' + String(parsed.app || '—') + '). Restore nahi hua, current data waisa hi hai.' };
      }
      if (parsed.version != null && [1, 2].indexOf(Number(parsed.version)) === -1) {
        return { ok: false, message: 'Backup version ' + parsed.version + ' support nahi hai (sirf version 1 aur 2). Restore nahi hua, current data waisa hi hai.' };
      }
      if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
        return { ok: false, message: 'Backup file mein data nahi mila. Restore nahi hua, current data waisa hi hai.' };
      }
      data = parsed.data;
    }
    // Web-format backup nested under a wrapper: same different
    // schema (items/users/movements instead of
    // products/appUsers/stockMovements). Never import it.
    if (Array.isArray(data.items) || Array.isArray(data.users)) {
      return { ok: false, message: 'Ye WEB app ka backup hai — desktop mein web backup restore nahi ho sakta (schema alag hai: items/users ke bajaye products/appUsers chahiye). Current data waisa hi hai.' };
    }
    if (!isWrapper) {
      warning = 'Purana backup format hai (bina app/version ke) — checks pass honay par restore kiya ja raha hai.';
    }
    const required = ['products', 'branches', 'appUsers', 'stockMovements', 'transfers', 'productions', 'purchases'];
    for (const t of required) {
      if (!Array.isArray(data[t])) {
        return { ok: false, message: 'Backup mein zaroori table nahi hai: ' + t + '. Restore nahi hua, current data waisa hi hai.' };
      }
    }
    const owners = (data.appUsers || []).filter((u) => u.role === 'Owner' && u.isActive !== false);
    if (owners.length === 0) {
      return { ok: false, message: 'Backup mein koi active Owner login nahi hai — restore nahi ho sakta. Current data waisa hi hai.' };
    }
    // Empty-backup guard: a backup with no items at all must never
    // overwrite a store that has items, and a fully empty backup
    // must never overwrite a store that has any data.
    const cur = this.state;
    const curHasData = (cur.products || []).length > 0 || (cur.appUsers || []).length > 0 ||
      (cur.stockMovements || []).length > 0 || (cur.sales || []).length > 0 || (cur.branches || []).length > 0;
    const bakEmpty = (data.products || []).length === 0 && (data.appUsers || []).length === 0 &&
      (data.stockMovements || []).length === 0 && ((data.sales || []).length === 0) && (data.branches || []).length === 0;
    if (bakEmpty && curHasData) {
      return { ok: false, message: 'Backup khaali hai (koi item, login ya movement nahi) jabke current data mojood hai — khaali backup se data overwrite nahi hoga.' };
    }
    if ((data.products || []).length === 0 && (cur.products || []).length > 0) {
      return { ok: false, message: 'Backup mein koi item nahi hai jabke current data mein items hain — restore nahi ho sakta. Current data waisa hi hai.' };
    }
    return { ok: true, warning, data, isWrapper };
  },
  // Validate-then-replace import. `input` is a parsed object or a
  // JSON string. A safety backup of the CURRENT state is taken
  // before anything is replaced. On any failure the current data
  // is untouched. Returns { ok, warning, products, logins, sales,
  // transfers } or { ok: false, message }.
  importBackup(input) {
    let parsed = input;
    if (typeof input === 'string') {
      try { parsed = JSON.parse(input); }
      catch (e) {
        return { ok: false, message: 'Backup file durust nahi hai (JSON nahi). Restore nahi hua, current data waisa hi hai.' };
      }
    }
    const v = this.validateBackup(parsed);
    if (!v.ok) return v;
    try { this.backup(); } catch (e) { /* safety backup is best-effort */ }
    this.state = Object.assign(emptyState(), v.data);
    const NEW_TABLES = ['sales', 'saleLines', 'heldOrders', 'khataCustomers', 'khataPayments',
      'shifts', 'staff', 'staffAttendance', 'shiftExpenses', 'deletedSales',
      'batches', 'wastage', 'expenses', 'recipes',
      'dealComponents', 'expenseCategories', 'tables'];
    NEW_TABLES.forEach((t) => { if (!Array.isArray(this.state[t])) this.state[t] = []; });
    // v2.3.0: purani backup mein naye fields na hon to fill karein
    // (tables khaali [] rehta hai — listTables() mangne par
    // defaults se bhar deta hai; settings keys + row fields yahan).
    (this.state.products || []).forEach((p) => { if (p.foodCost === undefined) p.foodCost = null; });
    (this.state.sales || []).forEach((s) => {
      if (s.waiterName === undefined) s.waiterName = null;
      if (s.riderName === undefined) s.riderName = null;
    });
    (this.state.heldOrders || []).forEach((h) => {
      if (h.waiterName === undefined) h.waiterName = null;
      if (h.riderName === undefined) h.riderName = null;
    });
    if (!this.state.settings) this.state.settings = {};
    const s = this.state.settings;
    if (s.confirmationBill == null) s.confirmationBill = true;
    if (s.phone2 == null) s.phone2 = '';
    if (s.v230Migrated == null) s.v230Migrated = true;
    if (s.managerCanSeeCost == null) s.managerCanSeeCost = false;
    if (s.posServiceCharge == null) s.posServiceCharge = { type: 'flat', value: 0 };
    if (s.posBillCopies == null) s.posBillCopies = 1;
    if (s.kotEnabled == null) s.kotEnabled = true;
    if (s.kotRemarks == null) s.kotRemarks = true;
    if (s.backupFormatVersion == null) s.backupFormatVersion = 2;
    if (s.splitKot == null) s.splitKot = false;
    if (!Array.isArray(s.kotStations)) s.kotStations = [];
    if (s.kotPrinterName == null) s.kotPrinterName = '';
    if (s.billPrinterName == null) s.billPrinterName = '';
    if (!Array.isArray(s.savedPrinters)) s.savedPrinters = [];
    if (s.printerTestedAt === undefined) s.printerTestedAt = null;
    if (s.kotSeq == null || typeof s.kotSeq !== 'object') s.kotSeq = {};
    if (s.v220Migrated == null) s.v220Migrated = true;
    if (s.sessionTimeoutMinutes == null) s.sessionTimeoutMinutes = 15;
    if (s.lowStockNotifications == null) s.lowStockNotifications = true;
    if (s.defaultLowStockLimit == null) s.defaultLowStockLimit = null;
    if (!s.currency) s.currency = 'PKR';
    this.buildIndexes();
    try { this.save(); }
    catch (e) {
      return { ok: false, message: 'Restore save nahi ho saka: ' + (e && e.message ? e.message : 'unknown error') };
    }
    return { ok: true, warning: v.warning || null,
      products: (this.state.products || []).length,
      logins: (this.state.appUsers || []).length,
      sales: (this.state.sales || []).length,
      transfers: (this.state.transfers || []).length };
  }
};

module.exports = DB;
