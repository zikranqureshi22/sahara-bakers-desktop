// Sahara Bakers Desktop v1.0.0 — Node DB tests (tester subagent).
// Plain node, no framework. Each case gets a fresh temp dir; SAHARA_DATA_DIR
// is set before (re-)requiring src/db.js (cache-busted per case).
// Run: node db-test.mjs   (from the evidence dir or anywhere)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = path.join(APP_DIR, 'src/db.js');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'src/seed.json'), 'utf8'));
const EXPORT = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'seed-export.json'), 'utf8'));
const LIVE = JSON.parse(fs.readFileSync(path.join(APP_DIR, '..', 'sahara-bakers-v2', 'live-backup-2026-11-19.json'), 'utf8'));
const LIVE23 = JSON.parse(fs.readFileSync(path.join(APP_DIR, '..', 'sahara-bakers-backup', 'sahara-backup-2026-11-23.json'), 'utf8'));
const PHOTOMAP = JSON.parse(fs.readFileSync(path.join(APP_DIR, '..', 'sahara-bakers-v2', 'photo-map.json'), 'utf8'));

const results = [];
function log(name, pass, detail = '') {
  results.push({ name, pass, detail });
  console.log((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freshDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sahara-db-')); }
function loadDB(dir) {
  process.env.SAHARA_DATA_DIR = dir;
  delete require.cache[DB_PATH];
  const DB = require(DB_PATH);
  DB.recoveredFromBackup = false; DB.loadError = null;
  return DB;
}
function writeState(dir, state, name = 'sahara-bakers-data.json') {
  fs.writeFileSync(path.join(dir, name), JSON.stringify(state, null, 2), 'utf8');
}
function goodState(over = {}) {
  const s = JSON.parse(JSON.stringify(SEED)); delete s._note;
  return Object.assign(s, over);
}
function emptyStateWithFlag(flag = true) {
  return {
    products: [], branches: [], stockMovements: [], transfers: [], purchases: [],
    purchaseLines: [], suppliers: [], appUsers: [], loginSecurity: {},
    settings: { businessName: 'Sahara Bakers', currency: 'PKR', v100FreshSeedApplied: flag },
  };
}
function writeBackup(dir, state, stamp) {
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  const name = 'sahara-bakers-backup-' + stamp + '.json';
  fs.writeFileSync(path.join(dir, 'backups', name), JSON.stringify(state, null, 2), 'utf8');
  return name;
}
const sleepSync = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} };

try {
  // ---- 1. Fresh load seeds 140 items / 3 branches / 3 users (v2.1.0) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const raw = DB.state.products.filter((p) => p.type === 'raw').length;
    const fin = DB.state.products.filter((p) => p.type === 'finished').length;
    const branchNames = DB.state.branches.map((b) => b.name);
    const priced = DB.state.products.filter((p) => p.price != null);
    const allZeroStock = DB.state.products.every((p) => (p.stock || 0) === 0);
    const cheese = DB.state.products.find((p) => p.id === 18);
    const cake = DB.state.products.find((p) => p.id === 55);
    const fancy = DB.state.products.find((p) => p.id === 50);
    const sada = DB.state.products.find((p) => p.id === 51);
    const roti = DB.state.products.find((p) => p.id === 52);
    log('D1 fresh load seeds 140 items (28 raw / 112 finished), branches Branch 1/2/3, Owner + Warehouse + Counter Manager, all stock 0, 98 priced items (Cheese 8000/5000, Bakery Cake 9000/7000, + 22-Nov live merges: Fancy Biscuit 1200, Sada Biscuit 1000, Double Roti 200), productions empty',
      DB.state.products.length === 140 && raw === 28 && fin === 112 &&
      JSON.stringify(branchNames) === JSON.stringify(['Branch 1', 'Branch 2', 'Branch 3']) &&
      DB.state.appUsers.length === 3 &&
      DB.state.appUsers[0].username === 'rahmanullah' && DB.state.appUsers[0].role === 'Owner' && DB.state.appUsers[0].name === 'Rahmanullah' &&
      DB.state.appUsers[1].username === 'manager' && DB.state.appUsers[1].role === 'Manager' && DB.state.appUsers[1].name === 'Warehouse' &&
      DB.state.appUsers[2].username === 'counter' && DB.state.appUsers[2].role === 'Counter Manager' && DB.state.appUsers[2].isPosOnly === true &&
      priced.length === 98 && cheese.price === 8000 && cheese.purchasePrice === 5000 && cheese.unit === '1 Kg' &&
      cake.price === 9000 && cake.purchasePrice === 7000 && cake.unit === '10 Pieces' &&
      fancy.price === 1200 && sada.price === 1000 && roti.price === 200 &&
      allZeroStock && Array.isArray(DB.state.productions) && DB.state.productions.length === 0 &&
      DB.state.settings.v100FreshSeedApplied === true && DB.state.settings.v200SeedMigrated === true && DB.state.settings.v210Migrated === true,
      'products=' + DB.state.products.length + ' raw=' + raw + ' fin=' + fin + ' branches=' + JSON.stringify(branchNames) + ' priced=' + priced.map((p) => p.name).join(','));
  }

  // ---- 2. Seed matches the LIVE backups: base ids 12-55 vs 2026-11-23 (latest live backup; the 19-Nov file predates the 22-Nov price merges for ids 50/51/52), video ids 63-158 vs 2026-11-23 ----
  {
    const liveItems = LIVE.items;
    const live23Items = LIVE23.items;
    const seedIds = SEED.products.map((p) => p.id);
    const baseIds = seedIds.filter((id) => id <= 55);
    const videoIds = seedIds.filter((id) => id >= 63);
    const baseMatch = SEED.products.filter((p) => p.id <= 55).every((p) => {
      const e = live23Items.find((x) => x.id === p.id);
      return e && e.name === p.name && e.type === p.type && e.unit === p.unit &&
        e.price === p.price && e.purchasePrice === p.purchasePrice && e.category === p.category;
    });
    const videoMatch = SEED.products.filter((p) => p.id >= 63).every((p) => {
      const e = live23Items.find((x) => x.id === p.id);
      return e && e.name === p.name && e.type === p.type && e.unit === p.unit &&
        e.price === p.price && e.purchasePrice === p.purchasePrice && e.category === p.category;
    });
    const photosBase = SEED.products.filter((p) => p.id <= 55).every((p) => {
      const e = EXPORT.items.find((x) => x.id === p.id);
      return e && e.desktopPhoto === p.image;
    });
    const photoById = {};
    PHOTOMAP.items.forEach((m) => { photoById[m.id] = m.target; });
    const photosVideo = SEED.products.filter((p) => p.id >= 63).every((p) =>
      p.id === 96 ? p.image === null : photoById[p.id] === p.image);
    const idsOk = JSON.stringify(baseIds) === JSON.stringify(live23Items.filter((i) => i.id <= 55).map((i) => i.id)) &&
      JSON.stringify(videoIds) === JSON.stringify(live23Items.filter((i) => i.id >= 63).map((i) => i.id));
    log('D2 seed.json matches live backups: base ids 12-55 vs 2026-11-23, video ids 63-158 vs 2026-11-23 (names/types/units/prices/categories); base photos match seed-export desktopPhoto, video photos match photo-map.json, id 96 image null',
      idsOk && baseMatch && videoMatch && photosBase && photosVideo && SEED.products.length === 140,
      'baseMatch=' + baseMatch + ' videoMatch=' + videoMatch + ' photosBase=' + photosBase + ' photosVideo=' + photosVideo + ' idsOk=' + idsOk);
  }

  // ---- 3. v2 PINs verify: Owner 1234, Manager 123 (same sha256 scheme) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const owner = DB.state.appUsers.find((u) => u.role === 'Owner');
    const mgr = DB.state.appUsers.find((u) => u.role === 'Manager');
    const ownerHash = '59a52044930fc8ebb17b69c7733f2b5ad37d5758c3a574c0a36a70d3bea06f9e';
    const mgrHash = '11908e709ed39a955bc8a3d448b736f344d873aedb5a02dabcf0693a6ec64065';
    log('D3 v2.1.0 PINs verify: Owner 1234 (hash 59a52044…), Manager 123 (hash 11908e70…), Counter Manager 1234 (same hash as Owner, isPosOnly); old PIN 3333 fails; wrong PINs fail',
      DB.hashPin('1234') === ownerHash && owner.pinHash === ownerHash &&
      DB.hashPin('123') === mgrHash && mgr.pinHash === mgrHash &&
      DB.checkPin(owner, '1234') === true && DB.checkPin(mgr, '123') === true &&
      DB.checkPin(owner, '3333') === false && DB.checkPin(owner, '0000') === false &&
      DB.checkPin(mgr, '1234') === false && DB.checkPin(owner, '123') === false &&
      (() => { const c = DB.state.appUsers.find((u) => u.role === 'Counter Manager'); return c && c.username === 'counter' && c.isPosOnly === true && DB.checkPin(c, '1234') === true && c.pinHash === ownerHash; })(),
      'ownerHash=' + DB.hashPin('1234').slice(0, 8) + ' mgrHash=' + DB.hashPin('123').slice(0, 8));
  }

  // ---- 4. Lockout: 5 wrong PINs locks 15 min ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    let lockedAt = null;
    for (let i = 1; i <= 5; i++) { const r = DB.recordFailedLogin('rahmanullah'); if (i === 5) lockedAt = r.locked; }
    const st = DB.isLoginLocked('rahmanullah');
    log('D4 5 wrong PINs -> locked for 15 min (remainingMinutes 14-15), attempts=5',
      lockedAt === true && st.locked === true && st.attempts === 5 &&
      st.remainingMinutes >= 14 && st.remainingMinutes <= 15,
      'locked=' + st.locked + ' remainingMinutes=' + st.remainingMinutes + ' attempts=' + st.attempts);
    // successful login clears the counter
    DB.recordSuccessfulLogin('rahmanullah');
    const st2 = DB.isLoginLocked('rahmanullah');
    log('D5 successful login clears the lockout counter', st2.locked === false && st2.attempts === 0, JSON.stringify(st2));
  }

  // ---- 6. Lockout persists across reload ----
  {
    const dir = freshDir();
    let DB = loadDB(dir); DB.load();
    for (let i = 0; i < 5; i++) DB.recordFailedLogin('rahmanullah');
    DB = loadDB(dir); DB.load(); // fresh process-equivalent reload
    const st = DB.isLoginLocked('rahmanullah');
    log('D6 lockout persists across reload (same data dir, fresh DB object)',
      st.locked === true && st.attempts === 5, 'locked=' + st.locked + ' attempts=' + st.attempts);
  }

  // ---- 7. Expired lock auto-clears ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    for (let i = 0; i < 5; i++) DB.recordFailedLogin('rahmanullah');
    DB.state.loginSecurity.rahmanullah.lockedUntil = Date.now() - 1000;
    DB.save();
    const DB2 = loadDB(dir); DB2.load();
    const st = DB2.isLoginLocked('rahmanullah');
    log('D7 expired lock auto-clears on next check', st.locked === false && st.attempts === 0, JSON.stringify(st));
  }

  // ---- 8. Corrupt main file recovers from .bak ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load(); // seeds good state, saves file
    const goodBytes = fs.readFileSync(path.join(dir, 'sahara-bakers-data.json'), 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), goodBytes, 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json'), '{corrupt json!!!', 'utf8');
    const DB2 = loadDB(dir); DB2.load();
    const bakStillGood = JSON.parse(fs.readFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), 'utf8')).products.length === 140;
    log('D8 corrupt main file recovers 140 items from .bak, flags set, .bak still good',
      DB2.state.products.length === 140 && DB2.recoveredFromBackup === true &&
      /pichli achi copy \(\.bak\)/.test(DB2.loadError || '') && bakStillGood,
      'products=' + DB2.state.products.length + ' loadError=' + DB2.loadError);
  }

  // ---- 9. Corrupt main + corrupt .bak -> recovers from timestamped backup ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    writeBackup(dir, goodState(), '2026-11-17_10-00-00-000');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json'), 'not json', 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), 'also not json', 'utf8');
    const DB2 = loadDB(dir); DB2.load();
    log('D9 corrupt main + corrupt .bak recovers 140 items from timestamped backup',
      DB2.state.products.length === 140 && DB2.recoveredFromBackup === true,
      'products=' + DB2.state.products.length + ' loadError=' + DB2.loadError);
  }

  // ---- 10. Empty file + newest EMPTY backup + older GOOD backup -> good wins ----
  {
    const dir = freshDir();
    writeState(dir, emptyStateWithFlag(true)); // flag already applied: no re-seed
    writeBackup(dir, goodState(), '2026-11-16_09-00-00-000'); // older GOOD
    const emptyName = writeBackup(dir, emptyStateWithFlag(true), '2026-11-17_10-00-00-000'); // newest EMPTY
    // force newest-empty to actually be newest by mtime
    const now = new Date(); fs.utimesSync(path.join(dir, 'backups', emptyName), now, now);
    const DB = loadDB(dir);
    const good = DB.newestGoodBackup();
    DB.load();
    log('D10 empty data file recovers from the OLDER good backup, NOT the newest empty one',
      good.ok === true && good.products === 140 && good.name.includes('2026-11-16') &&
      DB.state.products.length === 140 && DB.recoveredFromBackup === true,
      'newestGood=' + good.name + ' products=' + DB.state.products.length + ' loadError=' + DB.loadError);
  }

  // ---- 11. newestGoodBackup skips a corrupt newest backup ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    writeBackup(dir, goodState(), '2026-11-16_09-00-00-000');
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'backups', 'sahara-bakers-backup-2026-11-17_10-00-00-000.json'), '{broken', 'utf8');
    const good = DB.newestGoodBackup();
    log('D11 newestGoodBackup skips a corrupt newest backup and returns the older good one',
      good.ok === true && good.products === 140 && good.name.includes('2026-11-16'),
      'picked=' + good.name);
  }

  // ---- 12. Login-only fallback ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const loginOnly = emptyStateWithFlag(true);
    loginOnly.appUsers = [{ id: 1, name: 'Rahmanullah', username: 'rahmanullah', role: 'Owner', pinHash: DB.hashPin('3333') }];
    writeBackup(dir, loginOnly, '2026-11-17_10-00-00-000');
    const good = DB.newestGoodBackup();
    log('D12 newestGoodBackup falls back to a login-only backup (0 products, 1 login) when no backup has products',
      good.ok === true && good.products === 0 && good.logins === 1, JSON.stringify({ products: good.products, logins: good.logins }));
  }

  // ---- 13. restoreLatestBackup returns counts; no-backup / empty-only fail ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.state.products = DB.state.products.slice(0, 5); DB.save(); // simulate a damaged current state
    writeBackup(dir, goodState(), '2026-11-16_09-00-00-000');
    const res = DB.restoreLatestBackup();
    log('D13 restoreLatestBackup returns counts (140 products, 3 logins) and restores the state',
      res.ok === true && res.products === 140 && res.logins === 3 && DB.state.products.length === 140,
      JSON.stringify(res));
    const dir2 = freshDir();
    const DB2 = loadDB(dir2); DB2.load();
    const res2 = DB2.restoreLatestBackup();
    log('D14 restoreLatestBackup with no backups at all -> ok:false',
      res2.ok === false && /Koi backup nahi mila/.test(res2.message || ''), JSON.stringify(res2));
    const dir3 = freshDir();
    const DB3 = loadDB(dir3); DB3.load();
    writeBackup(dir3, emptyStateWithFlag(true), '2026-11-17_10-00-00-000');
    const res3 = DB3.restoreLatestBackup();
    log('D15 restoreLatestBackup with only empty backups -> ok:false (never restores the empty state)',
      res3.ok === false && /Koi acha backup nahi mila/.test(res3.message || ''), JSON.stringify(res3));
  }

  // ---- 16. backup() writes a verifiable backup and prunes to 7 ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const r1 = DB.backup();
    const info1 = DB.backupInfo();
    // create 8 more backups with distinct mtimes
    for (let i = 0; i < 8; i++) { sleepSync(15); DB.backup(); }
    const info2 = DB.backupInfo();
    log('D16 backup() writes a verified backup; 9 backups prune to the newest 7',
      r1.ok === true && info1.count === 1 && info2.count === 7,
      'first=' + JSON.stringify(r1.ok) + ' countAfter9=' + info2.count);
  }

  // ---- 17. _saveRecovered never overwrites .bak ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const goodBytes = fs.readFileSync(path.join(dir, 'sahara-bakers-data.json'), 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), goodBytes, 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json'), '{corrupt', 'utf8');
    const DB2 = loadDB(dir); DB2.load(); // recovery path uses _saveRecovered
    const bakAfter = fs.readFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), 'utf8');
    log('D17 _saveRecovered after corrupt recovery leaves .bak byte-identical to the good copy',
      bakAfter === goodBytes && DB2.state.products.length === 140, 'bakUnchanged=' + (bakAfter === goodBytes));
  }

  // ---- 18. save() only refreshes .bak from a parsing previous file ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.state.products[0].name = 'Ghee-EDITED'; DB.save();
    const bak = JSON.parse(fs.readFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), 'utf8'));
    const main = JSON.parse(fs.readFileSync(path.join(dir, 'sahara-bakers-data.json'), 'utf8'));
    log('D18 save() keeps .bak as the PREVIOUS good state (pre-edit name) while main has the edit',
      bak.products[0].name === 'Ghee' && main.products[0].name === 'Ghee-EDITED',
      'bak=' + bak.products[0].name + ' main=' + main.products[0].name);
  }

  // ---- 19. Empty file + good .bak + no backups: NOW recovers from .bak (fix) ----
  // (Was OBSERVED pre-fix: stayed EMPTY, .bak never consulted on the empty
  // path. The fix consults .bak there too, so this case now recovers.)
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const goodBytes = fs.readFileSync(path.join(dir, 'sahara-bakers-data.json'), 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), goodBytes, 'utf8');
    writeState(dir, emptyStateWithFlag(true)); // empty, flag already applied
    const DB2 = loadDB(dir); DB2.load();
    const bakAfter = fs.readFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), 'utf8');
    const mainAfter = JSON.parse(fs.readFileSync(path.join(dir, 'sahara-bakers-data.json'), 'utf8'));
    log('D19 FIXED: empty file (flag applied) + good .bak + no timestamped backups recovers 140 items from .bak, flags set, .bak untouched, data file rewritten with 140 items',
      DB2.state.products.length === 140 && DB2.recoveredFromBackup === true &&
      /Khaali data mila — pichli achi copy \(\.bak\)/.test(DB2.loadError || '') &&
      bakAfter === goodBytes && mainAfter.products.length === 140,
      'products=' + DB2.state.products.length + ' loadError=' + DB2.loadError);
  }

  // ---- 20. Empty file + flag NOT applied -> fresh seed applies (by design) ----
  {
    const dir = freshDir();
    writeState(dir, emptyStateWithFlag(false));
    const DB = loadDB(dir); DB.load();
    log('D20 empty file with seed flag NOT yet applied re-seeds 140 items (fresh-start path)',
      DB.state.products.length === 140 && DB.state.settings.v100FreshSeedApplied === true,
      'products=' + DB.state.products.length);
  }

  // ---- 21. Fresh-seed merge: existing Owner survives, his PIN wins, no second Owner ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const existingOwner = { id: 99, name: 'Rahmanullah', username: 'rahmanullah', role: 'Owner', pinHash: DB0.hashPin('9999'), branchId: null, isActive: true };
    const st = emptyStateWithFlag(false);
    st.appUsers = [existingOwner];
    writeState(dir, st);
    const DB = loadDB(dir); DB.load();
    const owners = DB.state.appUsers.filter((u) => u.role === 'Owner');
    log('D21 fresh-seed merge: existing Owner survives with HIS PIN (9999 verifies, 1234 fails), never a second Owner',
      DB.state.products.length === 140 && owners.length === 1 &&
      DB.checkPin(owners[0], '9999') === true && DB.checkPin(owners[0], '1234') === false,
      'owners=' + owners.length + ' pin9999=' + DB.checkPin(owners[0], '9999'));
  }

  // ---- 22. setStock persists; negative clamps to 0 ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    DB.setStock(flour, DB.WAREHOUSE_ID, 25); DB.setStock(flour, 2, 10); DB.save();
    const DB2 = loadDB(dir); DB2.load();
    const f2 = DB2.state.products.find((p) => p.name === 'Flour');
    log('D22 setStock persists across reload (warehouse 25, branch 10, total 35); negative qty clamps to 0',
      DB2.stockOf(f2, DB.WAREHOUSE_ID) === 25 && DB2.stockOf(f2, 2) === 10 && DB2.stockOf(f2) === 35 &&
      (() => { DB2.setStock(f2, DB.WAREHOUSE_ID, -5); return DB2.stockOf(f2, DB.WAREHOUSE_ID) === 0; })(),
      'wh=' + DB2.stockOf(f2, DB.WAREHOUSE_ID) + ' br2=' + DB2.stockOf(f2, 2) + ' total=' + DB2.stockOf(f2));
  }

  // ---- 23. Uniqueness guards ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.state.purchases.push({ id: 1, invoiceNo: 'INV-001' });
    const dupInv = DB.checkUniqueness('purchases', { invoiceNo: 'inv-001' }, null);
    const dupUser = DB.checkUniqueness('appUsers', { username: 'Rahmanullah' }, null);
    const dupBranch = DB.checkUniqueness('branches', { name: 'branch 1' }, null);
    const okInv = DB.checkUniqueness('purchases', { invoiceNo: 'INV-002' }, null);
    log('D23 uniqueness: duplicate invoice (case-insensitive), username and branch name (Branch 1) rejected; new invoice OK',
      dupInv.ok === false && dupUser.ok === false && dupBranch.ok === false && okInv.ok === true,
      'inv=' + dupInv.ok + ' user=' + dupUser.ok + ' branch=' + dupBranch.ok + ' new=' + okInv.ok);
  }

  // ---- 24. Transfer-bill math with null prices invents no price ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const t = { id: 1, items: [{ productId: 15, qty: 5 }, { productId: 12, qty: 2 }] }; // Flour 5, Ghee 2 — both price null
    const v = DB.transferBillValues(t, DB.state.products);
    const noInvented = v.rows.every((r) => r.lineValue == null && r.price == null) && v.totals.value === 0;
    log('D24 transfer bill with ALL prices null: lineValue null, total 0, priceMissing=true, valueKnown=false — no invented amount',
      v.priceMissing === true && v.totals.valueKnown === false && v.totals.qty === 7 && noInvented,
      JSON.stringify(v.totals) + ' rows=' + JSON.stringify(v.rows.map((r) => [r.name, r.lineValue])));
    // priced item: exact math
    DB.state.products.find((p) => p.id === 15).price = 100;
    const v2 = DB.transferBillValues(t, DB.state.products);
    log('D25 transfer bill with one priced item (Flour Rs 100 x5): line 500, total 500, valueKnown=false (Ghee still blank)',
      v2.rows.find((r) => r.name === 'Flour').lineValue === 500 && v2.totals.value === 500 && v2.totals.valueKnown === false,
      JSON.stringify(v2.totals));
  }

  // ---- 26. Sticky recovery flags survive a second load() on the same object ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const goodBytes = fs.readFileSync(path.join(dir, 'sahara-bakers-data.json'), 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json.bak'), goodBytes, 'utf8');
    fs.writeFileSync(path.join(dir, 'sahara-bakers-data.json'), '{corrupt', 'utf8');
    const DB2 = loadDB(dir); DB2.load();
    const flag1 = DB2.recoveredFromBackup; const err1 = DB2.loadError;
    DB2.load(); // second load on the SAME object (renderer modules each call load())
    log('D26 recovery flags are STICKY: a second load() on the same object does not wipe recoveredFromBackup/loadError',
      flag1 === true && DB2.recoveredFromBackup === true && DB2.loadError === err1,
      'flag=' + DB2.recoveredFromBackup + ' err=' + DB2.loadError);
  }

  // ---- 27. Low-stock limits: null = no limit; default applies; item limit wins ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const ghee = DB.state.products.find((p) => p.name === 'Ghee');
    const noLimit = DB.isLowStock(ghee, 1) === false && DB.lowLimitFor(ghee) === null;
    DB.state.settings.defaultLowStockLimit = 5;
    const withDefault = DB.lowLimitFor(ghee) === 5 && DB.isLowStock(ghee, 1) === true; // stock 0 <= 5
    ghee.lowThreshold = 2;
    const ownWins = DB.lowLimitFor(ghee) === 2 && DB.isLowStock(ghee, 1) === true;
    DB.setStock(ghee, 1, 3);
    const aboveOwn = DB.isLowStock(ghee, 1) === false; // 3 > 2
    log('D27 low-stock: null limit = never low; default 5 makes 0-stock low; item limit (2) wins over default; 3 > 2 not low',
      noLimit && withDefault && ownWins && aboveOwn,
      'noLimit=' + noLimit + ' withDefault=' + withDefault + ' ownWins=' + ownWins + ' aboveOwn=' + aboveOwn);
  }

  // ---- 28. backupOnClose guard exists in main.js (static check — main.js needs Electron to run) ----
  {
    const src = fs.readFileSync(path.join(APP_DIR, 'main.js'), 'utf8');
    const hasParseGuard = src.includes("try { parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch (e) { return; }");
    const hasEmptyGuard = src.includes('if (products === 0 && logins === 0) return;');
    const wired = src.includes("win.on('close', () => { backupOnClose(); })");
    log('D28 STATIC: main.js backupOnClose skips corrupt (parse-fail return) and empty (0 products AND 0 logins) files, wired to window close',
      hasParseGuard && hasEmptyGuard && wired,
      'parseGuard=' + hasParseGuard + ' emptyGuard=' + hasEmptyGuard + ' wired=' + wired);
  }

  // ================= v2.0.0 cases =================

  // ---- V1. v1.0.0 data file migrates once: PIN 3333 -> 1234, Manager added, branches renamed, live prices applied ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const v1 = goodState();
    v1.appUsers = [{ id: 1, name: 'Rahmanullah', username: 'rahmanullah', role: 'Owner', pinHash: DB0.hashPin('3333'), branchId: null, isActive: true }];
    v1.branches = [
      { id: 1, name: 'sahara backers railway road', address: 'sahara backers main railway road', contact: '', manager: '' },
      { id: 2, name: 'TEHZEEB CAFE', address: '', contact: '', manager: '' },
      { id: 3, name: 'Branch 3', address: '', contact: '', manager: '' },
    ];
    v1.settings.v200SeedMigrated = false;
    v1.settings.v210Migrated = false;
    const ch = v1.products.find((p) => p.id === 18); ch.price = null; ch.purchasePrice = null; ch.unit = 'Kg';
    const ck = v1.products.find((p) => p.id === 55); ck.price = null; ck.purchasePrice = null; ck.unit = 'Pieces';
    writeState(dir, v1);
    const DB = loadDB(dir); DB.load();
    const owner = DB.state.appUsers.find((u) => u.role === 'Owner');
    const mgr = DB.state.appUsers.find((u) => u.role === 'Manager');
    const cheese = DB.state.products.find((p) => p.id === 18);
    const cake = DB.state.products.find((p) => p.id === 55);
    // second load: migration must NOT run again (no duplicate Manager)
    DB.load();
    log('V1 v1.0.0 data migrates once on load: Owner PIN 3333->1234, Manager (PIN 123) added, branches Branch 1/2/3, Cheese 8000/5000 "1 Kg", Bakery Cake 9000/7000 "10 Pieces", no duplicate Manager on second load; v210 also adds Counter Manager (PIN 1234) and renames Manager display to Warehouse',
      DB.checkPin(owner, '1234') === true && DB.checkPin(owner, '3333') === false &&
      mgr && DB.checkPin(mgr, '123') === true && mgr.name === 'Warehouse' && DB.state.appUsers.length === 3 &&
      (() => { const c = DB.state.appUsers.find((u) => u.role === 'Counter Manager'); return c && c.username === 'counter' && DB.checkPin(c, '1234') === true; })() &&
      JSON.stringify(DB.state.branches.map((b) => b.name)) === JSON.stringify(['Branch 1', 'Branch 2', 'Branch 3']) &&
      cheese.price === 8000 && cheese.purchasePrice === 5000 && cheese.unit === '1 Kg' &&
      cake.price === 9000 && cake.purchasePrice === 7000 && cake.unit === '10 Pieces' &&
      DB.state.settings.v200SeedMigrated === true,
      'users=' + DB.state.appUsers.map((u) => u.username).join(',') + ' branches=' + JSON.stringify(DB.state.branches.map((b) => b.name)));
  }

  // ---- V2. Production example 100 Kg raw -> 80 Kg finish: exact bill numbers ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    flour.purchasePrice = 100;
    DB.setStock(flour, DB.WAREHOUSE_ID, 100); DB.save();
    const res = DB.completeProduction({ finishProductId: 40, finishQty: 80, lines: [{ productId: 15, qty: 100 }], createdBy: 'Rahmanullah', clientRef: 'v2-test-1', warehouseBranchId: DB.WAREHOUSE_ID });
    DB.save();
    const gulab = DB.state.products.find((p) => p.id === 40);
    log('V2 production 100 Kg Flour (Rs 100/Kg) -> 80 Kg Gulab Jamun: bill PB-0001, total cost Rs 10,000, cost/unit Rs 125, raw remaining 0, finish stock 80, 2 movement legs',
      res.ok === true && res.production.billNo === 'PB-0001' && res.production.totalCost === 10000 &&
      res.production.costPerUnit === 125 && res.production.costKnown === true &&
      res.production.remainingRaw[0].remaining === 0 && res.production.finalFinishStock === 80 &&
      DB.stockOf(flour, DB.WAREHOUSE_ID) === 0 && DB.stockOf(gulab, DB.WAREHOUSE_ID) === 80 &&
      DB.state.productions.length === 1 && DB.state.stockMovements.length === 2,
      JSON.stringify({ billNo: res.production && res.production.billNo, totalCost: res.production && res.production.totalCost, costPerUnit: res.production && res.production.costPerUnit, remaining: res.production && res.production.remainingRaw, final: res.production && res.production.finalFinishStock }));
  }

  // ---- V3. Over-stock production rejected: NO stock moved, no production, no movements ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    flour.purchasePrice = 100;
    DB.setStock(flour, DB.WAREHOUSE_ID, 100); DB.save();
    const res = DB.completeProduction({ finishProductId: 40, finishQty: 80, lines: [{ productId: 15, qty: 101 }], createdBy: 'Rahmanullah', clientRef: 'v2-test-over', warehouseBranchId: DB.WAREHOUSE_ID });
    log('V3 over-stock cart (101 Kg Flour, only 100 in godown) rejected: ok=false, Flour still 100, Gulab Jamun still 0, no production, no movements',
      res.ok === false && /itna stock nahi hai/.test(res.message || '') &&
      DB.stockOf(flour, DB.WAREHOUSE_ID) === 100 && DB.stockOf(DB.state.products.find((p) => p.id === 40), DB.WAREHOUSE_ID) === 0 &&
      DB.state.productions.length === 0 && DB.state.stockMovements.length === 0,
      'message=' + res.message);
  }

  // ---- V4. clientRef dedupe: same production submitted twice produces once; same movement leg recorded once ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    flour.purchasePrice = 100;
    DB.setStock(flour, DB.WAREHOUSE_ID, 100); DB.save();
    const opts = { finishProductId: 40, finishQty: 80, lines: [{ productId: 15, qty: 100 }], createdBy: 'Rahmanullah', clientRef: 'v2-dup-1', warehouseBranchId: DB.WAREHOUSE_ID };
    const r1 = DB.completeProduction(opts);
    const r2 = DB.completeProduction(opts);
    const m1 = DB.addMovement({ productId: 15, productName: 'Flour', branchId: 1, qty: 5, reason: 'dup test', clientRef: 'move-dup-1' });
    const m2 = DB.addMovement({ productId: 15, productName: 'Flour', branchId: 1, qty: 5, reason: 'dup test', clientRef: 'move-dup-1' });
    log('V4 duplicate production (same clientRef) returns the ORIGINAL bill (duplicate=true), Flour still 0, Gulab still 80, still 1 production; duplicate movement leg recorded once (same id)',
      r1.ok === true && r2.ok === true && r2.duplicate === true && r2.production.billNo === 'PB-0001' &&
      DB.state.productions.length === 1 && DB.stockOf(flour, DB.WAREHOUSE_ID) === 0 &&
      m1.id === m2.id && DB.state.stockMovements.filter((m) => m.clientRef === 'move-dup-1').length === 1,
      'r2.duplicate=' + r2.duplicate + ' productions=' + DB.state.productions.length + ' m1.id=' + m1.id + ' m2.id=' + m2.id);
  }

  // ---- V5. Production with blank purchase price: costKnown=false, costPerUnit null, no invented cost ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour'); // purchasePrice null
    DB.setStock(flour, DB.WAREHOUSE_ID, 50); DB.save();
    const res = DB.completeProduction({ finishProductId: 40, finishQty: 40, lines: [{ productId: 15, qty: 50 }], createdBy: 'Rahmanullah', clientRef: 'v2-blank-cost', warehouseBranchId: DB.WAREHOUSE_ID });
    log('V5 production with blank purchase price still completes (stock moves) but costKnown=false, totalCost 0, costPerUnit null — no cost invented',
      res.ok === true && res.production.costKnown === false && res.production.totalCost === 0 &&
      res.production.costPerUnit === null && res.production.lines[0].lineCost === null &&
      DB.stockOf(flour, DB.WAREHOUSE_ID) === 0 && DB.stockOf(DB.state.products.find((p) => p.id === 40), DB.WAREHOUSE_ID) === 40,
      JSON.stringify({ costKnown: res.production.costKnown, totalCost: res.production.totalCost, costPerUnit: res.production.costPerUnit }));
  }

  // ---- V6. Transfer bill values with the live priced items (Cheese Rs 8000) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const t = { id: 1, items: [{ productId: 18, qty: 2 }, { productId: 15, qty: 5 }] }; // Cheese 2 (priced), Flour 5 (blank)
    const v = DB.transferBillValues(t, DB.state.products);
    const cheeseRow = v.rows.find((r) => r.name === 'Cheese');
    log('V6 transfer bill: Cheese 2 x Rs 8000 = Rs 16,000 line; Flour blank keeps valueKnown=false; totals qty 7, value 16000',
      cheeseRow && cheeseRow.lineValue === 16000 && v.totals.qty === 7 && v.totals.value === 16000 && v.totals.valueKnown === false && v.priceMissing === true,
      JSON.stringify(v.totals) + ' cheeseLine=' + (cheeseRow && cheeseRow.lineValue));
    log('V7 productionBillNo: first production is PB-0001 (same pad-4 pattern as SB-0001)',
      DB.productionBillNo({ id: 1 }) === 'PB-0001' && DB.productionBillNo({ id: 12 }) === 'PB-0012',
      DB.productionBillNo({ id: 1 }));
  }

  // ---- V8. Manager lockout: 5 wrong PINs lock the Manager login too ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    for (let i = 0; i < 5; i++) DB.recordFailedLogin('manager');
    const st = DB.isLoginLocked('manager');
    const ownerSt = DB.isLoginLocked('rahmanullah');
    log('V8 Manager lockout: 5 wrong PINs lock "manager" for 15 min; Owner login is NOT locked by it (per-user)',
      st.locked === true && st.attempts === 5 && ownerSt.locked === false,
      'managerLocked=' + st.locked + ' ownerLocked=' + ownerSt.locked);
  }

  // ---- V9. Migration never overwrites a user-entered price ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const v1 = goodState();
    v1.settings.v200SeedMigrated = false;
    v1.settings.v210Migrated = false;
    const ch = v1.products.find((p) => p.id === 18);
    ch.price = 7500; ch.purchasePrice = 4000; ch.unit = 'Kg'; // user-entered in v1
    writeState(dir, v1);
    const DB = loadDB(dir); DB.load();
    const cheese = DB.state.products.find((p) => p.id === 18);
    log('V9 migration does NOT overwrite a user-entered Cheese price (7500/4000 kept, unit stays Kg)',
      cheese.price === 7500 && cheese.purchasePrice === 4000 && cheese.unit === 'Kg',
      'price=' + cheese.price + ' purchase=' + cheese.purchasePrice + ' unit=' + cheese.unit);
  }

  // ---- V10. Production validation: finish must be a finished item; qty must be > 0 ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    DB.setStock(flour, DB.WAREHOUSE_ID, 10); DB.save();
    const wrongType = DB.completeProduction({ finishProductId: 15, finishQty: 5, lines: [{ productId: 15, qty: 5 }], createdBy: 'Rahmanullah', clientRef: 'v2-bad-1', warehouseBranchId: DB.WAREHOUSE_ID });
    const zeroQty = DB.completeProduction({ finishProductId: 40, finishQty: 0, lines: [{ productId: 15, qty: 5 }], createdBy: 'Rahmanullah', clientRef: 'v2-bad-2', warehouseBranchId: DB.WAREHOUSE_ID });
    const noLines = DB.completeProduction({ finishProductId: 40, finishQty: 5, lines: [], createdBy: 'Rahmanullah', clientRef: 'v2-bad-3', warehouseBranchId: DB.WAREHOUSE_ID });
    log('V10 production validation: raw item as finish rejected; finishQty 0 rejected; empty cart rejected — Flour still 10, no productions',
      wrongType.ok === false && zeroQty.ok === false && noLines.ok === false &&
      DB.stockOf(flour, DB.WAREHOUSE_ID) === 10 && DB.state.productions.length === 0,
      'wrongType=' + wrongType.message + ' | zeroQty=' + zeroQty.message + ' | noLines=' + noLines.message);
  }

  // ---- V11. REGRESSION (Sold fix): production raw consumption is NOT sold ----
  // Production now runs at the Warehouse (a separate location, not a
  // branch), so the Warehouse's Sold stays 0 after a production run;
  // the branch Sold checks below use Branch 1 (a real branch).
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const W = DB.WAREHOUSE_ID;
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    flour.purchasePrice = 100;
    DB.setStock(flour, W, 100); DB.save();
    const soldBefore = DB.soldQtyForBranch(W);
    const res = DB.completeProduction({ finishProductId: 40, finishQty: 80, lines: [{ productId: 15, qty: 100 }], createdBy: 'Rahmanullah', clientRef: 'v11-sold-fix', warehouseBranchId: W });
    DB.save();
    const gulab = DB.state.products.find((p) => p.id === 40);
    const gulabAfterProduction = DB.stockOf(gulab, W);
    const soldAfterProduction = DB.soldQtyForBranch(W);
    // A real manual Stock Out (counter sale) at Branch 1 DOES count as sold...
    DB.setStock(gulab, 1, 80);
    DB.addMovement({ productId: 40, productName: 'Gulab Jamun', branchId: 1, qty: -5, reason: 'Stock Out', user: 'Rahmanullah', reference: '' });
    DB.setStock(gulab, 1, 75);
    const soldAfterStockOut = DB.soldQtyForBranch(1);
    // ...but a transfer leg out does NOT.
    DB.addMovement({ productId: 40, productName: 'Gulab Jamun', branchId: 1, qty: -3, reason: 'Transfer — Branch 2', user: 'Rahmanullah', reference: 'SB-0001' });
    DB.setStock(gulab, 1, 72);
    const soldAfterTransfer = DB.soldQtyForBranch(1);
    // ...and a stock correction from an item edit does NOT either.
    DB.addMovement({ productId: 15, productName: 'Flour', branchId: 1, qty: -4, reason: 'Raw Item Edit — stock set', user: 'Rahmanullah', reference: 'Edit Item' });
    const soldAfterStockSet = DB.soldQtyForBranch(1);
    log('V11 REGRESSION Sold fix: 100 Kg Flour -> 80 Kg Gulab Jamun production at the Warehouse leaves Warehouse Sold = 0 (raw consumption is not a sale); finish stock 80 at the Warehouse; manual Stock Out of 5 at Branch 1 counts as Sold = 5; transfer leg of 3 does not; stock-set correction of -4 does not; Branch 2 Sold = 0; isSaleMovement rejects Production/Transfer/Raw Item Edit/Finish Item Edit reasons and positive qty',
      res.ok === true && soldBefore === 0 && soldAfterProduction === 0 &&
      DB.stockOf(flour, W) === 0 && gulabAfterProduction === 80 &&
      soldAfterStockOut === 5 && soldAfterTransfer === 5 && soldAfterStockSet === 5 && DB.soldQtyForBranch(2) === 0 &&
      DB.isSaleMovement({ qty: -100, reason: 'Production PB-0001 — Gulab Jamun banane mein use hua' }) === false &&
      DB.isSaleMovement({ qty: -3, reason: 'Transfer — Branch 2' }) === false &&
      DB.isSaleMovement({ qty: -4, reason: 'Raw Item Edit — stock set' }) === false &&
      DB.isSaleMovement({ qty: -4, reason: 'Finish Item Edit — stock set' }) === false &&
      DB.isSaleMovement({ qty: -5, reason: 'Stock Out' }) === true &&
      DB.isSaleMovement({ qty: 10, reason: 'Stock Out' }) === false,
      'soldBefore=' + soldBefore + ' soldAfterProduction=' + soldAfterProduction + ' soldAfterStockOut=' + soldAfterStockOut + ' soldAfterTransfer=' + soldAfterTransfer + ' soldAfterStockSet=' + soldAfterStockSet + ' gulabAfterProduction=' + gulabAfterProduction);
  }

  // ================= Warehouse (v2.0.1) cases =================

  // ---- W1. Warehouse -> Branch 1 transfer works (both legs, totals unchanged) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const W = DB.WAREHOUSE_ID;
    const gulab = DB.state.products.find((p) => p.id === 40);
    DB.setStock(gulab, W, 80); DB.save();
    const fromBefore = DB.stockOf(gulab, W);
    // The two legs exactly as transfer.js records them.
    DB.setStock(gulab, W, DB.stockOf(gulab, W) - 10);
    DB.addMovement({ productId: 40, productName: 'Gulab Jamun', branchId: W, qty: -10, reason: 'Transfer — Branch 1', user: 'Rahmanullah', reference: 'SB-0001', clientRef: 'w1-out' });
    DB.setStock(gulab, 1, DB.stockOf(gulab, 1) + 10);
    DB.addMovement({ productId: 40, productName: 'Gulab Jamun', branchId: 1, qty: 10, reason: 'Transfer — Warehouse se aaya', user: 'Rahmanullah', reference: 'SB-0001', clientRef: 'w1-in' });
    DB.state.transfers.unshift({ id: 1, date: new Date().toISOString(), fromBranchId: W, toBranchId: 1, items: [{ productId: 40, qty: 10 }], status: 'sent', createdBy: 'Rahmanullah', receivedBy: 'Ali', issuedBy: 'Rahmanullah' });
    DB.save();
    log('W1 warehouse -> Branch 1 transfer works: warehouse 80->70, Branch 1 0->10, total still 80, transfer fromBranchId is the warehouse id',
      fromBefore === 80 && DB.stockOf(gulab, W) === 70 && DB.stockOf(gulab, 1) === 10 && DB.stockOf(gulab) === 80 &&
      DB.state.transfers[0].fromBranchId === W && DB.state.transfers[0].toBranchId === 1 &&
      DB.state.stockMovements.length === 2,
      'wh=' + DB.stockOf(gulab, W) + ' br1=' + DB.stockOf(gulab, 1) + ' total=' + DB.stockOf(gulab) + ' from=' + DB.state.transfers[0].fromBranchId);
  }

  // ---- W2/W3. STATIC: bill From name + locked transfer source ----
  {
    const billSrc = fs.readFileSync(path.join(APP_DIR, 'src/transfer-bill.js'), 'utf8');
    const uiSrc = fs.readFileSync(path.join(APP_DIR, 'src/ui.js'), 'utf8');
    const tSrc = fs.readFileSync(path.join(APP_DIR, 'src/transfer.js'), 'utf8');
    log('W2 STATIC: transfer-bill.js and ui.js branchName return "Warehouse" for the warehouse id — the SB bill From line can never read "Branch 1"',
      billSrc.includes("if (String(id) === 'warehouse') return 'Warehouse';") &&
      uiSrc.includes("if (String(id) === 'warehouse') return 'Warehouse';"),
      'billHasCheck=' + billSrc.includes("if (String(id) === 'warehouse') return 'Warehouse';") + ' uiHasCheck=' + uiSrc.includes("if (String(id) === 'warehouse') return 'Warehouse';"));
    log('W3 STATIC: transfer form has NO From <select> (source is a fixed Warehouse line, #tr-from-static) and the To dropdown is built from ALL branches with no warehouse exclusion',
      !tSrc.includes('id="tr-from"') && tSrc.includes('id="tr-from-static"') &&
      !tSrc.includes("filter((b) => String(b.id) !== String(warehouseId))") &&
      tSrc.includes('const fromId = warehouseId;'),
      'hasFromSelect=' + tSrc.includes('id="tr-from"') + ' hasStatic=' + tSrc.includes('id="tr-from-static"'));
  }

  // ---- W4. v1.0.0 data file migrates: branch-1 stock becomes warehouse stock, nothing lost ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const v1 = goodState();
    v1.appUsers = [{ id: 1, name: 'Rahmanullah', username: 'rahmanullah', role: 'Owner', pinHash: DB0.hashPin('3333'), branchId: null, isActive: true }];
    v1.branches = [
      { id: 1, name: 'sahara backers railway road', address: '', contact: '', manager: '' },
      { id: 2, name: 'TEHZEEB CAFE', address: '', contact: '', manager: '' },
      { id: 3, name: 'Branch 3', address: '', contact: '', manager: '' },
    ];
    v1.settings.v200SeedMigrated = false;
    v1.settings.v201WarehouseMigrated = false;
    v1.settings.v210Migrated = false;
    v1.products = v1.products.filter((p) => p.id <= 55); // a real v2.0.0 file holds only the 44 base items
    // v1.0.0 stock lived at branch 1 (the old warehouse convention).
    const fl = v1.products.find((p) => p.name === 'Flour');
    fl.branchStocks = [{ branchId: 1, qty: 100 }, { branchId: 2, qty: 5 }, { branchId: 3, qty: 0 }];
    fl.stock = 105;
    const gj = v1.products.find((p) => p.id === 40);
    gj.branchStocks = [{ branchId: 1, qty: 80 }, { branchId: 2, qty: 0 }, { branchId: 3, qty: 0 }];
    gj.stock = 80;
    v1.stockMovements = [
      { id: 1, productId: 15, productName: 'Flour', branchId: 1, qty: 100, date: '2026-11-19T10:00:00.000Z', reason: 'Stock In', user: 'Rahmanullah', reference: '', clientRef: null },
      { id: 2, productId: 15, productName: 'Flour', branchId: 1, qty: -100, date: '2026-11-19T11:00:00.000Z', reason: 'Production PB-0001 — Gulab Jamun banane mein use hua', user: 'Rahmanullah', reference: 'PB-0001', clientRef: null },
    ];
    v1.transfers = [{ id: 1, billNo: 'SB-0001', date: '2026-11-19T12:00:00.000Z', fromBranchId: 1, toBranchId: 2, items: [{ productId: 40, qty: 10 }], status: 'sent', createdBy: 'Rahmanullah' }];
    writeState(dir, v1);
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    const gulab = DB.state.products.find((p) => p.id === 40);
    const noB1Rows = DB.state.products.every((p) => !(p.branchStocks || []).some((r) => String(r.branchId) === '1'));
    const whFlour = DB.stockOf(flour, DB.WAREHOUSE_ID);
    const whGulab = DB.stockOf(gulab, DB.WAREHOUSE_ID);
    // Second load: the migration must NOT run again (no duplication).
    DB.load();
    const whFlour2 = DB.stockOf(DB.state.products.find((p) => p.name === 'Flour'), DB.WAREHOUSE_ID);
    log('W4 v1.0.0 migration: branch-1 stock becomes warehouse stock — Flour 100 (branch 2 keeps 5, total 105 unchanged), Gulab 80, no branch-1 rows left, movements + transfer re-pointed to warehouse, flag set, second load does not duplicate; v210 merges the 96 video items (44 -> 140)',
      whFlour === 100 && DB.stockOf(flour, 1) === 0 && DB.stockOf(flour, 2) === 5 && DB.stockOf(flour) === 105 &&
      whGulab === 80 && DB.stockOf(gulab) === 80 && noB1Rows === true &&
      DB.state.stockMovements.every((m) => String(m.branchId) === DB.WAREHOUSE_ID) &&
      DB.state.transfers[0].fromBranchId === DB.WAREHOUSE_ID && DB.state.transfers[0].toBranchId === 2 &&
      DB.state.settings.v201WarehouseMigrated === true && DB.state.settings.v210Migrated === true && DB.state.products.length === 140 && whFlour2 === 100,
      'whFlour=' + whFlour + ' br1=' + DB.stockOf(flour, 1) + ' total=' + DB.stockOf(flour) + ' whGulab=' + whGulab + ' moves=' + JSON.stringify(DB.state.stockMovements.map((m) => m.branchId)) + ' transferFrom=' + DB.state.transfers[0].fromBranchId + ' whFlour2ndLoad=' + whFlour2);
  }

  // ---- W5. Fresh seed carries warehouse rows (and no branch-1 rows) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const allHaveWh = DB.state.products.every((p) => (p.branchStocks || []).some((r) => String(r.branchId) === DB.WAREHOUSE_ID));
    const noneHaveB1 = DB.state.products.every((p) => !(p.branchStocks || []).some((r) => String(r.branchId) === '1'));
    const whZero = DB.state.products.every((p) => DB.stockOf(p, DB.WAREHOUSE_ID) === 0);
    log('W5 fresh seed: every product (140/140) has a warehouse stock row, no branch-1 rows, warehouse stock 0 everywhere (the live backup held no stock), flag v201WarehouseMigrated true, new v2.1.0 tables empty, flag v210Migrated true',
      allHaveWh && noneHaveB1 && whZero && DB.state.settings.v201WarehouseMigrated === true && DB.state.settings.v210Migrated === true &&
      DB.state.sales.length === 0 && DB.state.saleLines.length === 0 && DB.state.shifts.length === 0 && DB.state.heldOrders.length === 0 &&
      DB.state.khataCustomers.length === 0 && DB.state.recipes.length === 0 && DB.state.batches.length === 0 && DB.state.expenses.length === 0 &&
      DB.state.settings.managerCanSeeCost === false && DB.state.settings.posBillCopies === 1 && DB.state.settings.kotEnabled === true,
      'allHaveWh=' + allHaveWh + ' noneHaveB1=' + noneHaveB1 + ' whZero=' + whZero);
  }

  // ---- W6. completeProduction with NO warehouseBranchId defaults to the Warehouse ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    flour.purchasePrice = 100;
    DB.setStock(flour, DB.WAREHOUSE_ID, 100); DB.save();
    const res = DB.completeProduction({ finishProductId: 40, finishQty: 80, lines: [{ productId: 15, qty: 100 }], createdBy: 'Rahmanullah', clientRef: 'w6-default' });
    log('W6 completeProduction with NO warehouseBranchId defaults to the Warehouse: Flour warehouse 100->0, Gulab warehouse 0->80, Branch 1 stays 0, production.warehouseBranchId is the warehouse id',
      res.ok === true && res.production.warehouseBranchId === DB.WAREHOUSE_ID &&
      DB.stockOf(flour, DB.WAREHOUSE_ID) === 0 &&
      DB.stockOf(DB.state.products.find((p) => p.id === 40), DB.WAREHOUSE_ID) === 80 &&
      DB.stockOf(DB.state.products.find((p) => p.id === 40), 1) === 0,
      'warehouseBranchId=' + (res.production && res.production.warehouseBranchId) + ' flourWh=' + DB.stockOf(flour, DB.WAREHOUSE_ID));
  }

  // ================= v2.1.0 cases =================
  const stockUp = (DB, id, qty, branchId) => {
    const p = DB.state.products.find((x) => x.id === id);
    DB.setStock(p, branchId == null ? DB.WAREHOUSE_ID : branchId, qty);
    return p;
  };
  const openShift = (DB, opening = 5000) =>
    DB.startShift({ cashierName: 'Test Cashier', openingBalance: opening, recordedBy: 'Test' });
  const ownerUser = (DB) => DB.state.appUsers.find((u) => u.role === 'Owner');
  const mgrUser = (DB) => DB.state.appUsers.find((u) => u.role === 'Manager');
  const counterUser = (DB) => DB.state.appUsers.find((u) => u.role === 'Counter Manager');
  const yesterdayISO = () => new Date(Date.now() - 86400000).toISOString();

  // ---- D-MIG1: a real v2.0.0 file (44 items, 2 logins, user-edited Cheese) migrates to 140/3 ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const v2 = goodState();
    v2.products = v2.products.filter((p) => p.id <= 55);
    v2.appUsers = [
      { id: 1, name: 'Rahmanullah', username: 'rahmanullah', pinHash: DB0.hashPin('1234'), role: 'Owner', branchId: null, branchName: null, isActive: true },
      { id: 2, name: 'Manager', username: 'manager', pinHash: DB0.hashPin('123'), role: 'Manager', branchId: null, branchName: null, isActive: true },
    ];
    // Strip every v2.1.0 addition so the file looks like a real v2.0.0 file.
    ['sales', 'saleLines', 'heldOrders', 'khataCustomers', 'khataPayments', 'shifts', 'staff', 'staffAttendance', 'shiftExpenses', 'deletedSales', 'batches', 'wastage', 'expenses', 'recipes', 'dealComponents', 'expenseCategories'].forEach((t) => delete v2[t]);
    ['v210Migrated', 'managerCanSeeCost', 'posServiceCharge', 'posBillCopies', 'kotEnabled', 'kotRemarks', 'backupFormatVersion', 'v220Migrated', 'splitKot', 'kotStations', 'kotPrinterName', 'billPrinterName', 'savedPrinters', 'printerTestedAt', 'kotSeq'].forEach((k) => delete v2.settings[k]);
    const ch = v2.products.find((p) => p.id === 18);
    ch.price = 7500; ch.purchasePrice = 4000; // user-entered prices
    ch.branchStocks = [{ branchId: 'warehouse', qty: 7 }, { branchId: 2, qty: 0 }, { branchId: 3, qty: 0 }];
    ch.stock = 7; // user stock
    writeState(dir, v2);
    const DB = loadDB(dir); DB.load();
    const cheese = DB.state.products.find((p) => p.id === 18);
    const counter = counterUser(DB);
    const mgr = mgrUser(DB);
    const owner = ownerUser(DB);
    DB.load(); // second load: migration must NOT re-run
    log('D-MIG1 v2.0.0 file (44 items, user Cheese 7500/4000 + stock 7, 2 logins) migrates on load: 140 items, 3 logins, Counter Manager PIN 1234 works, Manager display Warehouse, user Cheese price/stock/PINs unchanged, migration does not re-run',
      DB.state.products.length === 140 && DB.state.appUsers.length === 3 &&
      counter && DB.checkPin(counter, '1234') === true && counter.isPosOnly === true &&
      mgr && mgr.name === 'Warehouse' && mgr.username === 'manager' && DB.checkPin(mgr, '123') === true &&
      DB.checkPin(owner, '1234') === true &&
      cheese.price === 7500 && cheese.purchasePrice === 4000 && DB.stockOf(cheese, DB.WAREHOUSE_ID) === 7 &&
      DB.state.settings.v210Migrated === true && DB.state.settings.managerCanSeeCost === false &&
      DB.state.products.filter((p) => p.id >= 63).length === 96,
      'products=' + DB.state.products.length + ' users=' + DB.state.appUsers.map((u) => u.username).join(',') + ' cheese=' + cheese.price + '/' + cheese.purchasePrice + ' stockWh=' + DB.stockOf(cheese, DB.WAREHOUSE_ID));
  }

  // ---- D-MIG2: fresh seed is already fully migrated ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const newTables = ['sales', 'saleLines', 'heldOrders', 'khataCustomers', 'khataPayments', 'shifts', 'staff', 'staffAttendance', 'shiftExpenses', 'deletedSales', 'batches', 'wastage', 'expenses', 'recipes', 'dealComponents'];
    const tablesEmpty = newTables.every((t) => Array.isArray(DB.state[t]) && DB.state[t].length === 0);
    const cats = (DB.state.expenseCategories || []).map((c) => c.name);
    const tableNames = (DB.state.tables || []).map((t) => t.name);
    log('D-MIG2 fresh seed: 140 items, 3 logins, all 15 new tables empty, expenseCategories = 8 web defaults, flags true, settings defaults present, tables = 9 defaults (v2.3.0), confirmationBill true + phone2 empty',
      DB.state.products.length === 140 && DB.state.appUsers.length === 3 && tablesEmpty &&
      JSON.stringify(cats) === JSON.stringify(['Kiraya', 'Bijli', 'Gas', 'Tankhwah', 'Kharidari', 'Marammat', 'Transport', 'Mutafarriq']) &&
      DB.state.settings.v210Migrated === true && DB.state.settings.v220Migrated === true &&
      DB.state.settings.v230Migrated === true &&
      DB.state.settings.confirmationBill === true && DB.state.settings.phone2 === '' &&
      JSON.stringify(tableNames) === JSON.stringify(['Table 1', 'Table 2', 'Table 3', 'Table 4', 'Table 5', 'Table 6', 'Table 7', 'Table 8', 'Table 9']) &&
      DB.state.settings.managerCanSeeCost === false &&
      DB.state.settings.posBillCopies === 1 && DB.state.settings.kotEnabled === true &&
      DB.state.settings.posServiceCharge && DB.state.settings.posServiceCharge.type === 'flat' &&
      DB.state.settings.backupFormatVersion === 2 &&
      DB.state.settings.splitKot === false && Array.isArray(DB.state.settings.kotStations) &&
      DB.state.settings.kotPrinterName === '' && DB.state.settings.billPrinterName === '' &&
      Array.isArray(DB.state.settings.savedPrinters) && DB.state.settings.printerTestedAt === null,
      'products=' + DB.state.products.length + ' users=' + DB.state.appUsers.length + ' tablesEmpty=' + tablesEmpty + ' cats=' + cats.join(','));
  }

  // ---- D-MIG3: id 96 exists (the plan's "id 96 absent" was wrong) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const p96 = DB.state.products.find((p) => p.id === 96);
    const videoIds = DB.state.products.filter((p) => p.id >= 63).map((p) => p.id).sort((a, b) => a - b);
    const allPresent = videoIds.length === 96 && videoIds[0] === 63 && videoIds[95] === 158 &&
      videoIds.every((id, i) => id === 63 + i);
    log('D-MIG3 id 96 PRESENT: "Sahara Sp 1 Meter Pizza", price 4000, image null; ids 63-158 all present (96 items, no gap)',
      p96 && p96.name === 'Sahara Sp 1 Meter Pizza' && p96.price === 4000 && p96.image === null && allPresent,
      'id96=' + JSON.stringify(p96 && { name: p96.name, price: p96.price, image: p96.image }) + ' videoCount=' + videoIds.length);
  }

  // ---- D-SALE1: cash sale math, stock cut, movement reason, bill number ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    const sh = openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 64, qty: 2 }], discount: 100, deliveryCharges: 50, clientRef: 'sale-1', recordedBy: 'Test' });
    const fajita = DB.state.products.find((p) => p.id === 64);
    const move = DB.state.stockMovements.find((m) => m.reference === 'SL-0001');
    log('D-SALE1 cash sale 2x Fajita S (600) + discount 100 + delivery 50: subtotal 1200, total 1150, stock 10->8, movement reason "Sale SL-0001", bill SL-0001, orderNo 1',
      sh.ok === true && res.ok === true && res.billNo === 'SL-0001' && res.sale.saleNo === 1 && res.sale.orderNo === 1 &&
      res.sale.subtotal === 1200 && res.sale.total === 1150 && res.sale.serviceCharge === 0 &&
      DB.stockOf(fajita, DB.WAREHOUSE_ID) === 8 &&
      move && move.qty === -2 && move.reason === 'Sale SL-0001 — Fajita S' &&
      DB.state.saleLines.length === 1 && DB.state.saleLines[0].unitPrice === 600,
      JSON.stringify({ billNo: res.billNo, subtotal: res.sale && res.sale.subtotal, total: res.sale && res.sale.total, stock: DB.stockOf(fajita, DB.WAREHOUSE_ID), move: move && move.reason }));
  }

  // ---- D-SALE2: same clientRef twice -> one sale, stock cut once ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const opts = { lines: [{ productId: 64, qty: 2 }], clientRef: 'sale-dup-1', recordedBy: 'Test' };
    const r1 = DB.createSale(opts);
    const r2 = DB.createSale(opts);
    const fajita = DB.state.products.find((p) => p.id === 64);
    log('D-SALE2 double-submit same clientRef: one sale only (duplicate=true, same id), stock cut once (10->8, not 6)',
      r1.ok === true && r2.ok === true && r2.duplicate === true && r2.sale.id === r1.sale.id &&
      DB.state.sales.length === 1 && DB.stockOf(fajita, DB.WAREHOUSE_ID) === 8,
      'sales=' + DB.state.sales.length + ' stock=' + DB.stockOf(fajita, DB.WAREHOUSE_ID) + ' duplicate=' + r2.duplicate);
  }

  // ---- D-SALE3: unpriced item (id 130 goll rask) rejects the whole sale ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 130, 5);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 130, qty: 1 }], clientRef: 'sale-noprice', recordedBy: 'Test' });
    const item = DB.state.products.find((p) => p.id === 130);
    log('D-SALE3 unpriced item (id 130 goll rask, price null) sale rejected: no sale row, stock still 5, no movement',
      res.ok === false && /rate nahi hai/.test(res.message || '') &&
      DB.state.sales.length === 0 && DB.stockOf(item, DB.WAREHOUSE_ID) === 5 && DB.state.stockMovements.length === 0,
      'message=' + res.message);
  }

  // ---- D-HOLD1: hold stores lines JSON without prices; resume uses current price ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const h = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 2 }], recordedBy: 'Test' });
    const stored = DB.state.heldOrders[0];
    const busyWhileHeld = DB.tableStatus(3).busy; // captured BEFORE the delete below
    const r1 = DB.resumeHoldOrder(h.heldOrder.id);
    DB.updateItem(64, { price: 650 }, ownerUser(DB));
    const r2 = DB.resumeHoldOrder(h.heldOrder.id);
    const del = DB.deleteHoldOrder(h.heldOrder.id);
    log('D-HOLD1 dine-in Table 3 hold: lines JSON has no prices; resume uses current price (600, then 650 after a price change); table busy while held, free after delete',
      h.ok === true && stored && stored.linesJson === JSON.stringify([{ itemId: 64, quantity: 2 }]) &&
      !stored.linesJson.includes('price') && busyWhileHeld === true &&
      r1.ok === true && r1.cart.lines[0].unitPrice === 600 &&
      r2.ok === true && r2.cart.lines[0].unitPrice === 650 &&
      del.ok === true && DB.tableStatus(3).busy === false,
      'linesJson=' + stored.linesJson + ' resume1=' + (r1.cart.lines[0].unitPrice) + ' resume2=' + (r2.cart.lines[0].unitPrice));
  }

  // ---- D-KHATA1: khata sale -> balance; payment -> balance down; ledger has both ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const c = DB.addKhataCustomer({ name: 'Test Customer', phone: '0300-1234567' });
    const sale = DB.createSale({ lines: [{ productId: 64, qty: 2 }], discount: 200, paymentMethod: 'Khata', customerId: c.customer.id, amountPaid: 0, clientRef: 'khata-1', recordedBy: 'Test' });
    const bal1 = DB.khataBalance(c.customer.id);
    const pay = DB.recordKhataPayment({ customerId: c.customer.id, amount: 400, note: 'Jama', recordedBy: 'Test' });
    const ledger = DB.khataLedger(c.customer.id);
    log('D-KHATA1 khata sale Rs 1,000 (2x600 - 200 discount, paid 0) -> balance 1,000; payment 400 -> balance 600; ledger has the sale + the payment',
      c.ok === true && sale.ok === true && sale.sale.total === 1000 && bal1 === 1000 &&
      pay.ok === true && pay.balance === 600 && DB.khataBalance(c.customer.id) === 600 &&
      ledger.ok === true && ledger.entries.length === 2 &&
      ledger.entries.some((e) => e.type === 'sale' && e.total === 1000) &&
      ledger.entries.some((e) => e.type === 'payment' && e.amount === 400),
      'bal1=' + bal1 + ' bal2=' + pay.balance + ' entries=' + JSON.stringify(ledger.entries.map((e) => e.type)));
  }

  // ---- D-KHATA2: khata customer without a name is rejected; khata sale without a customer is rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const noName = DB.addKhataCustomer({ name: '' });
    const noName2 = DB.addKhataCustomer({});
    const noCustomer = DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Khata', clientRef: 'khata-nocust', recordedBy: 'Test' });
    log('D-KHATA2 khata customer without a name rejected; khata sale without a customer rejected; no sale row created',
      noName.ok === false && noName2.ok === false && noCustomer.ok === false &&
      DB.state.khataCustomers.length === 0 && DB.state.sales.length === 0,
      'noName=' + noName.message + ' | noCustomer=' + noCustomer.message);
  }

  // ---- D-SHIFT1: start -> 2 sales -> close with counted=expected; next shift orderNo restarts at 1 ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10); stockUp(DB, 63, 10);
    const sh = openShift(DB, 5000);
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Cash', clientRef: 'sh1-a', recordedBy: 'Test' });
    DB.createSale({ lines: [{ productId: 63, qty: 1 }], paymentMethod: 'JazzCash', clientRef: 'sh1-b', recordedBy: 'Test' });
    const close = DB.closeShift({ shiftId: sh.shift.id, countedDrawer: 5600, recordedBy: 'Test' });
    const cl = close.shift.closing;
    const sh2 = DB.startShift({ cashierName: 'Test Cashier', openingBalance: 5600, recordedBy: 'Test' });
    const s3 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Cash', clientRef: 'sh1-c', recordedBy: 'Test' });
    log('D-SHIFT1 start opening 5,000 -> Cash 600 + JazzCash 1,500 -> close counted 5,600: snapshot totals correct (totalSales 2,100, bills 2, expected 5,600, difference 0, nextOpening 5,600); next shift orderNo restarts at 1',
      sh.ok === true && close.ok === true && cl.totalSales === 2100 && cl.billCount === 2 &&
      cl.cashSales === 600 && cl.byPayment.Cash === 600 && cl.byPayment.JazzCash === 1500 &&
      cl.expectedDrawer === 5600 && cl.difference === 0 && cl.nextOpening === 5600 &&
      sh2.ok === true && s3.ok === true && s3.sale.orderNo === 1 && s3.sale.saleNo === 3,
      JSON.stringify(cl) + ' nextOrderNo=' + (s3.sale && s3.sale.orderNo));
  }

  // ---- D-SHIFT2: sale without any open shift is rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    const res = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'noshift-1', recordedBy: 'Test' });
    log('D-SHIFT2 sale with NO open shift rejected (shift required); no sale, no stock cut',
      res.ok === false && /shift start karein/.test(res.message || '') &&
      DB.state.sales.length === 0 && DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID) === 10,
      'message=' + res.message);
  }

  // ---- D-SHIFT3: one open shift at a time; shift expense appears in the close snapshot ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const sh1 = openShift(DB, 5000);
    const sh2 = DB.startShift({ cashierName: 'Other', openingBalance: 1000, recordedBy: 'Test' });
    const exp = DB.addShiftExpense({ shiftId: sh1.shift.id, amount: 200, note: 'Chai', recordedBy: 'Test' });
    const close = DB.closeShift({ shiftId: sh1.shift.id, countedDrawer: 4800, recordedBy: 'Test' });
    log('D-SHIFT3 second open shift rejected; shift expense Rs 200 lands in the close snapshot (expensesTotal 200, expected 4,800, difference 0)',
      sh2.ok === false && exp.ok === true && close.ok === true &&
      close.shift.closing.expensesTotal === 200 && close.shift.closing.expectedDrawer === 4800 &&
      close.shift.closing.difference === 0 && close.shift.status === 'closed',
      'second=' + sh2.message + ' closing=' + JSON.stringify(close.shift.closing));
  }

  // ---- D-SUM1: summary math, void excluded, tax always 0 ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10); stockUp(DB, 63, 10);
    openShift(DB);
    const s1 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Cash', clientRef: 'sum-1', recordedBy: 'Test' });
    const s2 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Cash', clientRef: 'sum-2', recordedBy: 'Test' });
    DB.createSale({ lines: [{ productId: 63, qty: 1 }], paymentMethod: 'JazzCash', clientRef: 'sum-3', recordedBy: 'Test' });
    DB.voidSale(s2.sale.id, mgrUser(DB));
    const sum = DB.getSalesSummary({});
    log('D-SUM1 3 sales (Cash 600 + Cash 600 + JazzCash 1,500) + 1 void: byPayment Cash 600 / JazzCash 1,500, totalSales 2,100, bills 2, voidCount 1, voidedTotal 600, tax always 0',
      sum.totalSales === 2100 && sum.bills === 2 && sum.byPayment.Cash === 600 && sum.byPayment.JazzCash === 1500 &&
      sum.voidCount === 1 && sum.voidedTotal === 600 && sum.tax === 0 && sum.deletedCount === 0,
      JSON.stringify(sum));
  }

  // ---- D-SUM2: POS dashboard date filter — yesterday's sale is not in today's list ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'sum2-today', recordedBy: 'Test' });
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], occurredAt: yesterdayISO(), clientRef: 'sum2-yest', recordedBy: 'Test' });
    const today = DB._todayLocal();
    const yest = yesterdayISO().slice(0, 10);
    const dashToday = DB.getPosDashboard({ date: today });
    const dashYest = DB.getPosDashboard({ date: yest });
    log('D-SUM2 POS dashboard date filter: today shows 1 bill (Rs 600), yesterday shows 1 bill (Rs 600) — neither day leaks into the other',
      dashToday.bills === 1 && dashToday.totalSales === 600 && dashToday.sales[0].billNo === 'SL-0001' &&
      dashYest.bills === 1 && dashYest.totalSales === 600 && dashYest.sales[0].billNo === 'SL-0002' &&
      !('cost' in dashToday) && !('profit' in dashToday),
      'today=' + JSON.stringify({ bills: dashToday.bills, total: dashToday.totalSales }) + ' yest=' + JSON.stringify({ bills: dashYest.bills, total: dashYest.totalSales }));
  }

  // ---- D-VOID1: void returns stock, drops the khata balance, excludes from totals, keeps the row ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const c = DB.addKhataCustomer({ name: 'Void Customer' });
    const ks = DB.createSale({ lines: [{ productId: 64, qty: 2 }], discount: 200, paymentMethod: 'Khata', customerId: c.customer.id, amountPaid: 0, clientRef: 'void-1', recordedBy: 'Test' });
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Cash', clientRef: 'void-2', recordedBy: 'Test' });
    const stockBefore = DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID); // 7
    const v = DB.voidSale(ks.sale.id, mgrUser(DB));
    const fajita = DB.state.products.find((p) => p.id === 64);
    const sum = DB.getSalesSummary({});
    const kept = DB.state.sales.find((s) => s.id === ks.sale.id);
    log('D-VOID1 void khata sale: stock back 7->9, khata balance 1,000->0, summary keeps only the Cash 600, sale row kept with voidedAt/voidedBy stamp',
      v.ok === true && stockBefore === 7 && DB.stockOf(fajita, DB.WAREHOUSE_ID) === 9 &&
      DB.khataBalance(c.customer.id) === 0 && sum.totalSales === 600 && sum.bills === 1 && sum.voidCount === 1 &&
      kept && kept.voidedAt != null && kept.voidedBy === 'Warehouse' &&
      !DB.state.stockMovements.some((m) => m.reference === 'SL-0001'),
      'stock=' + DB.stockOf(fajita, DB.WAREHOUSE_ID) + ' balance=' + DB.khataBalance(c.customer.id) + ' voidedBy=' + (kept && kept.voidedBy));
  }

  // ---- D-VOID2: double void is rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const s = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'void2-1', recordedBy: 'Test' });
    const v1 = DB.voidSale(s.sale.id, mgrUser(DB));
    const v2 = DB.voidSale(s.sale.id, mgrUser(DB));
    log('D-VOID2 voiding an already-voided sale is rejected; stock returned exactly once (10->9->10, not 11)',
      v1.ok === true && v2.ok === false && /pehle se void/.test(v2.message || '') &&
      DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID) === 10,
      'v2=' + v2.message + ' stock=' + DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID));
  }

  // ---- D-DEL1: Owner delete removes the row + logs a snapshot; Manager delete is rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const s1 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'del-1', recordedBy: 'Test' });
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'del-2', recordedBy: 'Test' });
    const mgrDel = DB.deleteSale(s1.sale.id, mgrUser(DB));
    const salesAfterMgrDel = DB.state.sales.length;
    const ownerDel = DB.deleteSale(s1.sale.id, ownerUser(DB));
    const snap = DB.state.deletedSales[0] ? JSON.parse(DB.state.deletedSales[0].snapshotJson) : null;
    log('D-DEL1 Manager delete rejected (both sales stay); Owner delete removes the row, stock back 8->9, deletedSales holds a snapshot (saleNo 1, total 600)',
      mgrDel.ok === false && salesAfterMgrDel === 2 &&
      ownerDel.ok === true && DB.state.sales.length === 1 && DB.state.deletedSales.length === 1 &&
      DB.state.deletedSales[0].saleNo === 1 && DB.state.deletedSales[0].total === 600 &&
      snap && snap.sale.saleNo === 1 && snap.lines.length === 1 &&
      DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID) === 9,
      'mgrDel=' + mgrDel.message + ' deleted=' + JSON.stringify(DB.state.deletedSales[0] && { saleNo: DB.state.deletedSales[0].saleNo, total: DB.state.deletedSales[0].total }));
  }

  // ---- D-OWN1: owner dashboard — counter vs dispatch kept separate, branch breakdown, per-bill lines ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.setItemCostPrice(64, 400, ownerUser(DB));
    stockUp(DB, 64, 10); stockUp(DB, 64, 10, 2);
    openShift(DB);
    DB.createSale({ lines: [{ productId: 64, qty: 2 }], clientRef: 'own-1', recordedBy: 'Test' }); // warehouse counter, 1200
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], branchId: 2, clientRef: 'own-2', recordedBy: 'Test' }); // branch 2, 600
    DB.state.transfers.unshift({ id: 1, billNo: 'SB-0001', date: new Date().toISOString(), fromBranchId: DB.WAREHOUSE_ID, toBranchId: 2, items: [{ productId: 64, qty: 5, unitPrice: 600 }], status: 'sent', createdBy: 'Test' });
    const today = DB._todayLocal();
    const d = DB.getOwnerDashboard({ from: today, to: today });
    const counter = d.branches.find((b) => b.branchId == null);
    const br2 = d.branches.find((b) => String(b.branchId) === '2');
    const line = d.bills[0].lines[0];
    log('D-OWN1 owner dashboard Today: totalSales 1,800 / bills 2 / cost 1,200 / profit 600; counter 1,200 vs Branch 2 600; per-bill line qty 2 / sale 600 / cost 400 / lineCost 800 / lineProfit 400; dispatch separate — qty 5, value 3,000, cost 2,000, margin 1,000',
      d.totals.totalSales === 1800 && d.totals.bills === 2 && d.totals.cost === 1200 && d.totals.profit === 600 &&
      counter && counter.totalSales === 1200 && counter.cost === 800 && counter.profit === 400 &&
      br2 && br2.totalSales === 600 && br2.cost === 400 && br2.profit === 200 &&
      line.qty === 2 && line.unitPrice === 600 && line.costPrice === 400 && line.lineCost === 800 && line.lineProfit === 400 &&
      d.totals.totalStockTransferred === 5 && d.dispatchTotals.qty === 5 && d.dispatchTotals.value === 3000 &&
      d.dispatchTotals.cost === 2000 && d.dispatchTotals.margin === 1000,
      JSON.stringify(d.totals) + ' dispatch=' + JSON.stringify(d.dispatchTotals));
  }

  // ---- D-OWN2: a line with no purchasePrice makes cost/profit null, never 0 or guessed ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 63, 5); // Fajita L, purchasePrice null
    openShift(DB);
    DB.createSale({ lines: [{ productId: 63, qty: 1 }], clientRef: 'own2-1', recordedBy: 'Test' });
    const d = DB.getOwnerDashboard({ range: 'today' });
    const line = d.bills[0].lines[0];
    log('D-OWN2 sale of an item with no purchasePrice: totalSales 1,500 but cost null, profit null, line costPrice/lineCost/lineProfit all null',
      d.totals.totalSales === 1500 && d.totals.cost === null && d.totals.profit === null &&
      line.costPrice === null && line.lineCost === null && line.lineProfit === null &&
      d.branches[0].cost === null && d.branches[0].profit === null,
      JSON.stringify({ totalSales: d.totals.totalSales, cost: d.totals.cost, profit: d.totals.profit }));
  }

  // ---- D-OWN3: Yesterday / Custom ranges exclude today's sales ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'own3-today', recordedBy: 'Test' });
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], occurredAt: yesterdayISO(), clientRef: 'own3-yest', recordedBy: 'Test' });
    const today = DB._todayLocal();
    const yest = yesterdayISO().slice(0, 10);
    const dY = DB.getOwnerDashboard({ range: 'yesterday' });
    const dT = DB.getOwnerDashboard({ from: today, to: today });
    log('D-OWN3 Yesterday range shows only yesterday (1 bill, 600); Custom today-only shows only today (1 bill, 600)',
      dY.totals.bills === 1 && dY.totals.totalSales === 600 && dY.from === yest && dY.to === yest &&
      dT.totals.bills === 1 && dT.totals.totalSales === 600,
      'yest=' + JSON.stringify(dY.totals) + ' today=' + JSON.stringify(dT.totals));
  }

  // ---- D-COST1: Manager cannot see cost (toggle OFF); Manager updateItem cannot change purchasePrice ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const mgr = mgrUser(DB);
    const before = DB.state.products.find((p) => p.id === 18).purchasePrice; // 5000
    const r = DB.updateItem(18, { price: 8100, purchasePrice: 9999 }, mgr);
    const cheese = DB.state.products.find((p) => p.id === 18);
    log('D-COST1 toggle OFF: canSeeCost(Manager)=false, canSeeCost(Owner)=true, canSeeCost(Counter Manager)=false; Manager updateItem changes price (8000->8100) but purchasePrice stays 5000',
      DB.canSeeCost(mgr) === false && DB.canSeeCost(ownerUser(DB)) === true && DB.canSeeCost(counterUser(DB)) === false &&
      r.ok === true && cheese.price === 8100 && cheese.purchasePrice === 5000 && before === 5000,
      'price=' + cheese.price + ' purchasePrice=' + cheese.purchasePrice);
  }

  // ---- D-COST2: Owner updateItem also cannot change purchasePrice; only setItemCostPrice can; non-Owner setItemCostPrice rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const owner = ownerUser(DB);
    const mgr = mgrUser(DB);
    const r1 = DB.updateItem(18, { purchasePrice: 9999 }, owner);
    const still = DB.state.products.find((p) => p.id === 18).purchasePrice;
    const r2 = DB.setItemCostPrice(18, 4500, owner);
    const after = DB.state.products.find((p) => p.id === 18).purchasePrice;
    const r3 = DB.setItemCostPrice(18, 9999, mgr);
    const afterMgr = DB.state.products.find((p) => p.id === 18).purchasePrice;
    log('D-COST2 Owner updateItem leaves purchasePrice at 5000; Owner setItemCostPrice moves it to 4500; Manager setItemCostPrice rejected (stays 4500)',
      r1.ok === true && still === 5000 && r2.ok === true && after === 4500 &&
      r3.ok === false && afterMgr === 4500,
      'afterOwnerUpdate=' + still + ' afterSet=' + after + ' afterMgr=' + afterMgr);
  }

  // ---- D-COST3: a purchase (Manager or Owner) never changes the master purchasePrice ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    // Exactly what purchases.js records: a purchase + lines with a rate — the master price is untouched.
    DB.state.purchases.push({ id: 1, invoiceNo: 'INV-001', date: new Date().toISOString(), supplierId: null, supplierName: 'Test', total: 9999, paid: 0, remaining: 9999, branchId: DB.WAREHOUSE_ID, createdBy: 'Warehouse' });
    DB.state.purchaseLines.push({ purchaseId: 1, productId: 18, qty: 1, unitPrice: 9999, lineTotal: 9999 });
    const cheese = DB.state.products.find((p) => p.id === 18);
    const r = DB.updateItem(18, { costPrice: 123 }, ownerUser(DB));
    log('D-COST3 Manager purchase at Rs 9,999/line leaves master purchasePrice at 5000 (rate lives only on the purchase line); updateItem also drops costPrice (stays null)',
      cheese.purchasePrice === 5000 && r.ok === true && cheese.costPrice === null,
      'purchasePrice=' + cheese.purchasePrice + ' costPrice=' + cheese.costPrice);
  }

  // ---- D-COST4: toggle ON lets the Manager SEE cost but still not edit it ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.state.settings.managerCanSeeCost = true;
    const mgr = mgrUser(DB);
    const r1 = DB.updateItem(18, { purchasePrice: 7777 }, mgr);
    const r2 = DB.setItemCostPrice(18, 7777, mgr);
    const cheese = DB.state.products.find((p) => p.id === 18);
    log('D-COST4 toggle ON: Manager canSeeCost=true, but updateItem still cannot change purchasePrice (5000) and setItemCostPrice is still rejected',
      DB.canSeeCost(mgr) === true && r1.ok === true && cheese.purchasePrice === 5000 && r2.ok === false,
      'canSee=' + DB.canSeeCost(mgr) + ' purchasePrice=' + cheese.purchasePrice);
  }

  // ---- D-REC1: recipe save -> production from recipe -> PB bill + stock moves; Owner production rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    flour.purchasePrice = 100;
    stockUp(DB, 15, 100);
    const ownerProd = DB.completeProduction({ finishProductId: 40, finishQty: 80, lines: [{ productId: 15, qty: 100 }], createdBy: 'Rahmanullah', clientRef: 'rec-owner', user: ownerUser(DB) });
    const flourAfterOwnerReject = DB.stockOf(flour, DB.WAREHOUSE_ID);
    const rec = DB.saveRecipe({ finishProductId: 40, name: 'Gulab Jamun Recipe', lines: [{ productId: 15, qty: 100 }], createdBy: 'Warehouse' });
    const res = DB.completeProduction({ finishProductId: 40, finishQty: 80, recipeId: rec.recipe.id, createdBy: 'Warehouse', clientRef: 'rec-1' });
    const gulab = DB.state.products.find((p) => p.id === 40);
    log('D-REC1 Owner production rejected (Flour still 100); recipe saved -> production from recipe: bill PB-0001, Flour 100->0, Gulab 0->80, cost/unit 125, finish costPrice set to 125 by production only',
      ownerProd.ok === false && flourAfterOwnerReject === 100 &&
      rec.ok === true && res.ok === true && res.production.billNo === 'PB-0001' &&
      res.production.costPerUnit === 125 && res.production.recipeId === rec.recipe.id &&
      DB.stockOf(flour, DB.WAREHOUSE_ID) === 0 && DB.stockOf(gulab, DB.WAREHOUSE_ID) === 80 && gulab.costPrice === 125,
      'ownerProd=' + ownerProd.message + ' bill=' + (res.production && res.production.billNo) + ' costPrice=' + gulab.costPrice);
  }

  // ---- D-EXP1: FEFO picks the earlier-expiry batch first; expired batches block dispatch ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.updateItem(15, { expiryTracked: true }, ownerUser(DB));
    stockUp(DB, 15, 100);
    const today = DB._todayLocal();
    const bA = DB.addBatch({ productId: 15, qty: 10, expiryDate: DB._addDays(today, 30) }); // later expiry
    const bB = DB.addBatch({ productId: 15, qty: 10, expiryDate: DB._addDays(today, 1) }); // earlier expiry
    DB.addBatch({ productId: 15, qty: 50, expiryDate: DB._addDays(today, -1) }); // EXPIRED
    const pick = DB.fefoPick(15, DB.WAREHOUSE_ID, 12);
    const blocked = DB.fefoPick(15, DB.WAREHOUSE_ID, 25); // fresh is only 20
    log('D-EXP1 FEFO: 12 units come from the earlier-expiry batch first (10) then the later one (2); asking 25 is rejected because only 20 fresh units exist (the expired 50 are never used)',
      bA.ok === true && bB.ok === true && pick.ok === true &&
      pick.picks.length === 2 && pick.picks[0].batchId === bB.batch.id && pick.picks[0].qty === 10 &&
      pick.picks[1].batchId === bA.batch.id && pick.picks[1].qty === 2 &&
      blocked.ok === false && /expired/.test(blocked.message || ''),
      'picks=' + JSON.stringify(pick.picks) + ' blocked=' + blocked.message);
  }

  // ---- D-EXP2: wastage cuts stock, is not a sale ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 15, 100);
    const soldBefore = DB.soldQtyForBranch(DB.WAREHOUSE_ID);
    const w = DB.recordWastage({ productId: 15, qty: 5, reason: 'Kharab ho gaya', recordedBy: 'Warehouse' });
    const flour = DB.state.products.find((p) => p.name === 'Flour');
    const lastMove = DB.state.stockMovements[DB.state.stockMovements.length - 1];
    log('D-EXP2 wastage 5 Kg Flour: stock 100->95, movement reason "Wastage — …", isSaleMovement=false, Sold figure unchanged',
      w.ok === true && DB.stockOf(flour, DB.WAREHOUSE_ID) === 95 &&
      lastMove.reason === 'Wastage — Kharab ho gaya' && DB.isSaleMovement(lastMove) === false &&
      DB.soldQtyForBranch(DB.WAREHOUSE_ID) === soldBefore,
      'stock=' + DB.stockOf(flour, DB.WAREHOUSE_ID) + ' reason=' + lastMove.reason);
  }

  // ---- D-SUP1: supplier add/list + supplier-wise purchases; duplicate name rejected ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const s1 = DB.addSupplier({ name: 'Test Supplier', phone: '0300-1' });
    const dup = DB.addSupplier({ name: 'test supplier' });
    const noName = DB.addSupplier({ name: '' });
    DB.state.purchases.push({ id: 1, invoiceNo: 'INV-1', date: new Date().toISOString(), supplierId: s1.supplier.id, supplierName: 'Test Supplier', total: 5000, paid: 5000, remaining: 0, branchId: DB.WAREHOUSE_ID, createdBy: 'Warehouse' });
    const list = DB.supplierPurchases(s1.supplier.id);
    log('D-SUP1 supplier added; duplicate name (case-insensitive) rejected; nameless rejected; supplier-wise purchases list the one purchase',
      s1.ok === true && dup.ok === false && noName.ok === false &&
      DB.state.suppliers.length === 1 && list.length === 1 && list[0].invoiceNo === 'INV-1',
      'suppliers=' + DB.state.suppliers.length + ' purchases=' + list.length);
  }

  // ---- D-SALE4 (REGRESSION): a multi-line sale gives every saleLine a distinct id ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10); stockUp(DB, 63, 10);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 64, qty: 1 }, { productId: 63, qty: 2 }], clientRef: 'sale4-1', recordedBy: 'Test' });
    const ids = DB.state.saleLines.map((l) => l.id);
    const bill = DB.getSaleBill(res.sale.id);
    log('D-SALE4 multi-line sale (Fajita S x1 + Fajita L x2): subtotal 3,600, 2 saleLines with DISTINCT ids, getSaleBill returns both lines with names',
      res.ok === true && res.sale.subtotal === 3600 && DB.state.saleLines.length === 2 &&
      new Set(ids).size === 2 && bill && bill.lines.length === 2 &&
      bill.lines.some((l) => l.name === 'Fajita S') && bill.lines.some((l) => l.name === 'Fajita L'),
      'saleLineIds=' + JSON.stringify(ids) + ' subtotal=' + (res.sale && res.sale.subtotal));
  }

  // ---- D-BKP1: backup guard rejects every bad backup; valid round-trip restores SL-0001 + SB-0001 ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'bkp-1', recordedBy: 'Test' });
    DB.state.transfers.unshift({ id: 1, billNo: 'SB-0001', date: new Date().toISOString(), fromBranchId: DB.WAREHOUSE_ID, toBranchId: 2, items: [{ productId: 64, qty: 2, unitPrice: 600 }], status: 'sent', createdBy: 'Test' });
    DB.save();
    const untouched = () => DB.state.products.length === 140 && DB.state.sales.length === 1 && DB.state.transfers.length === 1;
    const rBadJson = DB.importBackup('{oops');
    const rEmpty = DB.importBackup({});
    const w0 = DB.exportBackup(); w0.data = JSON.parse(JSON.stringify(w0.data)); w0.data.products = [];
    const r0items = DB.importBackup(w0);
    const wApp = DB.exportBackup(); wApp.app = 'rara-pos';
    const rApp = DB.importBackup(wApp);
    const wVer = DB.exportBackup(); wVer.version = 99;
    const rVer = DB.importBackup(wVer);
    const wMov = DB.exportBackup(); wMov.data = JSON.parse(JSON.stringify(wMov.data)); delete wMov.data.stockMovements;
    const rMov = DB.importBackup(wMov);
    const wOwn = DB.exportBackup(); wOwn.data = JSON.parse(JSON.stringify(wOwn.data));
    wOwn.data.appUsers = wOwn.data.appUsers.filter((u) => u.role !== 'Owner');
    const rOwn = DB.importBackup(wOwn);
    const rWeb = DB.importBackup(LIVE23);
    const allRejected = [rBadJson, rEmpty, r0items, rApp, rVer, rMov, rOwn, rWeb].every((r) => r.ok === false);
    const webMsg = /WEB app/.test(rWeb.message || '');
    const stillUntouched = untouched(); // captured BEFORE the round-trip reset below
    const exp = JSON.stringify(DB.exportBackup());
    DB.state.sales = []; DB.state.transfers = []; DB.save();
    const rt = DB.importBackup(exp);
    log('D-BKP1 guard: bad JSON / {} / 0-items / wrong app / version 99 / movements missing / no active Owner / WEB-format backup ALL rejected, current data untouched; valid round-trip restores SL-0001 + SB-0001',
      allRejected && webMsg && stillUntouched === true &&
      rt.ok === true && DB.state.sales.length === 1 && DB.state.sales[0].saleNo === 1 &&
      DB.state.transfers.length === 1 && DB.state.transfers[0].billNo === 'SB-0001' && DB.state.products.length === 140,
      'rejected=' + [rBadJson, rEmpty, r0items, rApp, rVer, rMov, rOwn, rWeb].map((r) => r.ok).join(',') + ' webMsg=' + webMsg + ' roundTrip=' + JSON.stringify(rt));
  }

  // ---- D-BKP2: legacy raw format (no wrapper) is accepted with a warning ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const raw = goodState();
    const r1 = DB.importBackup(raw);
    const r2 = DB.importBackup(JSON.stringify(goodState()));
    log('D-BKP2 legacy raw desktop state (object and JSON string) accepted WITH a warning; products 140, logins 3',
      r1.ok === true && r1.warning != null && r2.ok === true && r2.warning != null &&
      DB.state.products.length === 140 && DB.state.appUsers.length === 3,
      'warning=' + r1.warning);
  }

  // ---- D-PHOTO1: every seed item with a photo has its file in assets/products/ ----
  {
    const withPhoto = SEED.products.filter((p) => p.image);
    const missing = withPhoto.filter((p) => !fs.existsSync(path.join(APP_DIR, 'assets', 'products', path.basename(p.image))));
    const p96 = SEED.products.find((p) => p.id === 96);
    log('D-PHOTO1 every seed item with a non-null image has its file in assets/products/ (139 files); id 96 image null',
      withPhoto.length === 139 && missing.length === 0 && p96 && p96.image === null,
      'withPhoto=' + withPhoto.length + ' missing=' + missing.map((p) => p.id).join(','));
  }

   // ================= v2.2.0 cases =================
  const todayStr = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  // ---- V220-MIG1: a real v2.1.0 file (no v220 tables/keys, old rows without new fields) migrates ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const v21 = goodState();
    delete v21.dealComponents; delete v21.expenseCategories;
    ['v220Migrated', 'splitKot', 'kotStations', 'kotPrinterName', 'billPrinterName', 'savedPrinters', 'printerTestedAt', 'kotSeq'].forEach((k) => delete v21.settings[k]);
    v21.sales = [{ id: 1, saleNo: 1, orderType: 'takeaway', tableNo: null, branchId: null, paymentMethod: 'Cash', customerId: null, subtotal: 600, discount: 0, deliveryCharges: 0, serviceCharge: 0, total: 600, amountPaid: 600, clientRef: null, shiftId: null, orderNo: 1, cashierId: null, cashierName: '', voidedAt: null, voidedBy: null, note: '', recordedBy: '', occurredAt: '2026-11-27T10:00:00' }];
    v21.expenses = [{ id: 1, head: 'Bijli', amount: 100, note: '', recordedBy: '', occurredAt: '2026-11-27T10:00:00' }];
    v21.deletedSales = [{ id: 1, saleNo: 9, orderType: 'takeaway', paymentMethod: 'Cash', total: 100, deletedBy: 'Owner', occurredAt: '2026-11-27T10:00:00', deletedAt: '2026-11-27T11:00:00', snapshotJson: '{}' }];
    v21.heldOrders = [{ id: 1, orderType: 'takeaway', tableNo: null, branchId: null, linesJson: '[]', note: '', recordedBy: '', createdAt: '2026-11-27T10:00:00' }];
    writeState(dir, v21);
    const DB = loadDB(dir); DB.load();
    const p64 = DB.state.products.find((p) => p.id === 64);
    const cats = (DB.state.expenseCategories || []).map((c) => c.name);
    DB.load(); // second load: migration must NOT re-run
    log('V220-MIG1 v2.1.0 file migrates: dealComponents [] + expenseCategories 8 defaults seeded, v220 flag true, old sale/expense/deleted/held rows get new fields filled (flat/null/false), Fajita price 600 unchanged, no re-run',
      DB.state.settings.v220Migrated === true &&
      Array.isArray(DB.state.dealComponents) && DB.state.dealComponents.length === 0 &&
      JSON.stringify(cats) === JSON.stringify(['Kiraya', 'Bijli', 'Gas', 'Tankhwah', 'Kharidari', 'Marammat', 'Transport', 'Mutafarriq']) &&
      DB.state.settings.splitKot === false && Array.isArray(DB.state.settings.kotStations) &&
      DB.state.settings.kotPrinterName === '' && DB.state.settings.billPrinterName === '' &&
      DB.state.sales[0].discountType === 'flat' && DB.state.sales[0].discountPercent === null && DB.state.sales[0].saveKotNoPrint === false &&
      DB.state.expenses[0].categoryId === null && DB.state.expenses[0].category === '' && DB.state.expenses[0].shiftId === null &&
      DB.state.deletedSales[0].reason === '' && DB.state.heldOrders[0].saveKotNoPrint === false &&
      p64.price === 600 && p64.purchaseUnit === null && p64.usageUnit === null && p64.conversionFactor === null &&
      DB.state.expenseCategories.length === 8,
      'cats=' + cats.join(',') + ' sale=' + JSON.stringify({ t: DB.state.sales[0].discountType, p: DB.state.sales[0].discountPercent }) + ' p64price=' + p64.price);
  }

  // ---- V220-I2a: unit pair via updateItem + dual display + conversions ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const bad = DB.updateItem(64, { conversionFactor: 0 }, ownerUser(DB));
    const res = DB.updateItem(64, { purchaseUnit: 'Carton', usageUnit: 'Bottle', conversionFactor: 24 }, ownerUser(DB));
    const p = DB.state.products.find((x) => x.id === 64);
    const pair = DB.unitPairOf(p);
    log('V220-I2a updateItem sets Carton->Bottle x24 (factor 0 rejected, purchasePrice still dropped): pair Carton/Bottle/24, dual "2 Carton (48 Bottle)", 2 Carton = 48 Bottle, 48 Bottle = 2 Carton',
      bad.ok === false && res.ok === true &&
      pair.purchaseUnit === 'Carton' && pair.usageUnit === 'Bottle' && pair.factor === 24 &&
      DB.dualDisplayFor(p, 48) === '2 Carton (48 Bottle)' &&
      DB.convertPurchaseQty(p, 2) === 48 && DB.convertToPurchaseQty(p, 48) === 2,
      'pair=' + JSON.stringify(pair) + ' dual=' + DB.dualDisplayFor(p, 48));
  }

  // ---- V220-I2b: default pair is unit/1, dual display null ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const p = DB.state.products.find((x) => x.id === 64);
    const pair = DB.unitPairOf(p);
    log('V220-I2b fresh item (no pair set): purchaseUnit = usageUnit = unit (Piece(s)), factor 1, dualDisplay null',
      pair.purchaseUnit === 'Piece(s)' && pair.usageUnit === 'Piece(s)' && pair.factor === 1 && DB.dualDisplayFor(p, 10) === null,
      'pair=' + JSON.stringify(pair));
  }

  // ---- V220-I3: stock states out/low/ok/none + listLowStock ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.updateItem(64, { lowThreshold: 5 }, ownerUser(DB));
    const p = DB.state.products.find((x) => x.id === 64);
    const out = DB.stockStateFor(p, DB.WAREHOUSE_ID);
    const lowList0 = DB.listLowStock().find((r) => r.productId === 64);
    DB.setStock(p, DB.WAREHOUSE_ID, 3);
    const low = DB.stockStateFor(p, DB.WAREHOUSE_ID);
    DB.setStock(p, DB.WAREHOUSE_ID, 10);
    const ok = DB.stockStateFor(p, DB.WAREHOUSE_ID);
    const lowListOk = DB.listLowStock().find((r) => r.productId === 64);
    const branchNone = DB.stockStateFor(p, 2);
    log('V220-I3 threshold 5: stock 0 = out (in low list), 3 = low, 10 = ok (out of low list), branch with 0 stock = none',
      out === 'out' && lowList0 && lowList0.state === 'out' && lowList0.limit === 5 &&
      low === 'low' && ok === 'ok' && lowListOk === undefined && branchNone === 'none',
      'out=' + out + ' low=' + low + ' ok=' + ok + ' branch=' + branchNone);
  }

  // ---- V220-D1a: deal builder save/get + validation ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const res = DB.saveDealComponents(140, [
      { kind: 'menu', refItemId: 64, quantity: 1 },
      { kind: 'custom', name: 'Extra Sauce', quantity: 1, unit: 'Pcs' },
      { kind: 'inventory', refItemId: 15, quantity: 0.5 },
    ]);
    const comps = DB.getDealComponents(140);
    const badMenu = DB.saveDealComponents(140, [{ kind: 'menu', refItemId: 15, quantity: 1 }]);
    const badInv = DB.saveDealComponents(140, [{ kind: 'inventory', refItemId: 64, quantity: 1 }]);
    const badCustom = DB.saveDealComponents(140, [{ kind: 'custom', name: '  ', quantity: 1 }]);
    const badDeal = DB.saveDealComponents(15, [{ kind: 'custom', name: 'X', quantity: 1 }]);
    log('V220-D1a deal 140 components saved in order (menu Fajita S / custom Extra Sauce / inventory Flour 0.5, names+units snapshotted); menu-raw, inventory-finished, nameless custom, raw deal all rejected',
      res.ok === true && comps.length === 3 &&
      comps[0].kind === 'menu' && comps[0].name === 'Fajita S' && comps[0].quantity === 1 &&
      comps[1].kind === 'custom' && comps[1].name === 'Extra Sauce' && comps[1].refItemId === null &&
      comps[2].kind === 'inventory' && comps[2].name === 'Flour' && comps[2].quantity === 0.5 &&
      badMenu.ok === false && badInv.ok === false && badCustom.ok === false && badDeal.ok === false &&
      DB.getDealComponents(140).length === 3,
      'comps=' + JSON.stringify(comps.map((c) => c.kind + ':' + c.name)));
  }

  // ---- V220-D1b: deal sale deducts inventory component only; bill shows scaled components ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 140, 5); stockUp(DB, 15, 10); stockUp(DB, 64, 10);
    DB.saveDealComponents(140, [
      { kind: 'menu', refItemId: 64, quantity: 1 },
      { kind: 'custom', name: 'Extra Sauce', quantity: 1, unit: 'Pcs' },
      { kind: 'inventory', refItemId: 15, quantity: 0.5 },
    ]);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 140, qty: 2 }], clientRef: 'deal-sale-1', recordedBy: 'Test' });
    const flour = DB.state.products.find((p) => p.id === 15);
    const deal = DB.state.products.find((p) => p.id === 140);
    const fajita = DB.state.products.find((p) => p.id === 64);
    const dealMove = DB.state.stockMovements.find((m) => String(m.reason || '').includes('Deal hissa'));
    const bill = DB.getSaleBill(res.sale.id);
    log('V220-D1b deal sale 2x Burger Deal 1 (500): total 1000, deal stock 5->3, Flour 10->9 (0.5x2), Fajita/menu stock untouched, "Deal hissa" movement, bill line carries 3 scaled components',
      res.ok === true && res.sale.total === 1000 &&
      DB.stockOf(deal, DB.WAREHOUSE_ID) === 3 && DB.stockOf(flour, DB.WAREHOUSE_ID) === 9 &&
      DB.stockOf(fajita, DB.WAREHOUSE_ID) === 10 &&
      dealMove && dealMove.qty === -1 && dealMove.reference === 'SL-0001' &&
      bill.lines[0].components.length === 3 && bill.lines[0].components[2].quantity === 1,
      'flour=' + DB.stockOf(flour, DB.WAREHOUSE_ID) + ' deal=' + DB.stockOf(deal, DB.WAREHOUSE_ID) + ' move=' + (dealMove && dealMove.reason));
  }

  // ---- V220-D1c: short inventory component rejects the whole sale ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 140, 5); stockUp(DB, 15, 0.4);
    DB.saveDealComponents(140, [{ kind: 'inventory', refItemId: 15, quantity: 0.5 }]);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 140, qty: 2 }], clientRef: 'deal-short-1', recordedBy: 'Test' });
    const flour = DB.state.products.find((p) => p.id === 15);
    log('V220-D1c deal needs Flour 1 but only 0.4 in stock: sale rejected, no sale row, Flour still 0.4, no movement',
      res.ok === false && DB.state.sales.length === 0 && DB.stockOf(flour, DB.WAREHOUSE_ID) === 0.4 &&
      DB.state.stockMovements.length === 0,
      'message=' + res.message);
  }

  // ---- V220-D1d: voiding a deal sale returns the raw component stock too ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 140, 5); stockUp(DB, 15, 10);
    DB.saveDealComponents(140, [{ kind: 'inventory', refItemId: 15, quantity: 0.5 }]);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 140, qty: 2 }], clientRef: 'deal-void-1', recordedBy: 'Test' });
    const v = DB.voidSale(res.sale.id, ownerUser(DB));
    const flour = DB.state.products.find((p) => p.id === 15);
    const deal = DB.state.products.find((p) => p.id === 140);
    log('V220-D1d void deal sale: Flour 9->10 and deal 3->5 (both back), no Sale movements left',
      v.ok === true && DB.stockOf(flour, DB.WAREHOUSE_ID) === 10 && DB.stockOf(deal, DB.WAREHOUSE_ID) === 5 &&
      DB.state.stockMovements.filter((m) => String(m.reason || '').indexOf('Sale') === 0).length === 0,
      'flour=' + DB.stockOf(flour, DB.WAREHOUSE_ID) + ' deal=' + DB.stockOf(deal, DB.WAREHOUSE_ID));
  }

  // ---- V220-E1a: expense categories CRUD ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const list0 = DB.listExpenseCategories();
    const dup = DB.addExpenseCategory('kiraya');
    const add = DB.addExpenseCategory('Test Cat');
    const exp = DB.addExpense({ head: 'Bijli bill', amount: 500, category: 'Bijli', recordedBy: 'Test' });
    const expCat = exp.expense.category; // capture BEFORE the rename below mutates the same row
    const expCatId = exp.expense.categoryId;
    const used = DB.listExpenseCategories().find((c) => c.name === 'Bijli');
    const delUsed = DB.deleteExpenseCategory(used.id);
    const ren = DB.renameExpenseCategory(used.id, 'Bijli Paani');
    const expAfter = DB.state.expenses.find((e) => e.id === exp.expense.id);
    const delFree = DB.deleteExpenseCategory(add.category.id);
    log('V220-E1a categories: 8 defaults, duplicate Kiraya rejected, add/rename/delete work; used category delete refused; rename moves the expense to the new name',
      list0.length === 8 && list0[0].usedCount === 0 && dup.ok === false && add.ok === true &&
      exp.ok === true && expCat === 'Bijli' && expCatId === used.id &&
      used.usedCount === 1 && delUsed.ok === false && ren.ok === true &&
      expAfter.category === 'Bijli Paani' && delFree.ok === true &&
      DB.listExpenseCategories().length === 8,
      'cats=' + DB.listExpenseCategories().map((c) => c.name).join(','));
  }

  // ---- V220-E1b: addExpense categoryId + backdated + list/report filters ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const t = todayStr();
    const cat = DB.listExpenseCategories().find((c) => c.name === 'Bijli');
    const e1 = DB.addExpense({ head: 'Bijli', amount: 500, categoryId: cat.id, occurredAt: t + 'T09:00:00', recordedBy: 'Test' });
    const e2 = DB.addExpense({ head: 'Kiraya', amount: 1000, category: 'Kiraya', occurredAt: t + 'T10:00:00', recordedBy: 'Test' });
    const badCat = DB.addExpense({ head: 'X', amount: 10, categoryId: 9999 });
    const sh = openShift(DB);
    const e3 = DB.addExpense({ head: 'Shift kharcha', amount: 200, category: 'Mutafarriq', shiftId: sh.shift.id, recordedBy: 'Test' });
    const byShift = DB.listExpenses({ shiftId: sh.shift.id });
    const rep = DB.getExpenseReport({ from: t, to: t });
    const repShift = DB.getExpenseReport({ from: t, to: t, shiftId: sh.shift.id });
    log('V220-E1b expense: categoryId snapshots name, backdated occurredAt kept, bad categoryId rejected; shift filter lists 1; report grand 1700 / 3 rows, byCategory 3, shift report 200 / 1',
      e1.ok === true && e1.expense.category === 'Bijli' && e1.expense.occurredAt === t + 'T09:00:00' &&
      e2.ok === true && e2.expense.categoryId != null && badCat.ok === false &&
      e3.ok === true && byShift.length === 1 && byShift[0].head === 'Shift kharcha' &&
      rep.grandTotal === 1700 && rep.count === 3 && rep.byCategory.length === 3 &&
      repShift.grandTotal === 200 && repShift.count === 1,
      'rep=' + JSON.stringify({ g: rep.grandTotal, c: rep.count, s: repShift.grandTotal }));
  }

  // ---- V220-R1: detailed summary analytics ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const t = todayStr();
    stockUp(DB, 64, 10); stockUp(DB, 65, 10);
    const cust = DB.addKhataCustomer({ name: 'Ahmed', phone: '03001234567' });
    openShift(DB);
    const s1 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], paymentMethod: 'Khata', customerId: cust.customer.id, occurredAt: t + 'T10:00:00', clientRef: 'r1-1', recordedBy: 'Test' });
    const s2 = DB.createSale({ lines: [{ productId: 65, qty: 1 }], paymentMethod: 'Khata', customerId: cust.customer.id, occurredAt: t + 'T14:30:00', clientRef: 'r1-2', recordedBy: 'Test' });
    const d = DB.getDetailedSummary({ from: t, to: t });
    log('V220-R1 detailed summary: 2 Khata bills of 600, AOV 600, 2 unique items, topItems 2x600, hour 10 + 14, busiest 10, weekday counts 2, Khata share 100%, top customer 2 bills, repeat count 1',
      s1.ok === true && s2.ok === true && d.billCount === 2 && d.totalAmount === 1200 &&
      d.averageOrderValue === 600 && d.uniqueItems === 2 && d.topItems.length === 2 &&
      d.byHour[10].count === 1 && d.byHour[14].count === 1 && d.busiestHour === 10 &&
      d.byWeekday.reduce((a, w) => a + w.count, 0) === 2 &&
      d.byPayment.length === 1 && d.byPayment[0].method === 'Khata' && d.byPayment[0].share === 100 &&
      d.topKhataCustomers[0].bills === 2 && d.repeatCustomerCount === 1,
      'd=' + JSON.stringify({ bills: d.billCount, aov: d.averageOrderValue, busiest: d.busiestHour, repeat: d.repeatCustomerCount }));
  }

  // ---- V220-Q3a: % discount math + stamping ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 64, qty: 2 }], discountType: 'percent', discountPercent: 20, clientRef: 'pct-1', recordedBy: 'Test' });
    const bad = DB.createSale({ lines: [{ productId: 64, qty: 1 }], discountType: 'percent', discountPercent: 101, clientRef: 'pct-2', recordedBy: 'Test' });
    log('V220-Q3a 20% off 1200: discount 240, total 960, type percent + 20 stamped; 101% rejected, no second sale',
      res.ok === true && res.sale.subtotal === 1200 && res.sale.discount === 240 && res.sale.total === 960 &&
      res.sale.discountType === 'percent' && res.sale.discountPercent === 20 &&
      bad.ok === false && DB.state.sales.length === 1,
      'discount=' + (res.sale && res.sale.discount) + ' total=' + (res.sale && res.sale.total));
  }

  // ---- V220-Q3b: flat is still the default ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const res = DB.createSale({ lines: [{ productId: 64, qty: 2 }], discount: 100, clientRef: 'flat-1', recordedBy: 'Test' });
    log('V220-Q3b no discountType given: flat by default, discount 100, total 1100, discountPercent null',
      res.ok === true && res.sale.discountType === 'flat' && res.sale.discountPercent === null &&
      res.sale.discount === 100 && res.sale.total === 1100,
      'type=' + res.sale.discountType + ' total=' + res.sale.total);
  }

  // ---- V220-P4: Split KOT stations + grouping ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const save = DB.saveKotStations([
      { id: 'k1', name: 'Kitchen', categories: ['Pizza', 'Burger'] },
      { id: 'k2', name: 'Bar', categories: ['Cold Drinks', 'Pizza'], printerName: 'Bar-Printer' },
    ]);
    DB.state.settings.splitKot = true;
    const slips = DB.groupKotLines([
      { itemId: 64, name: 'Fajita S', category: 'sp Pizza', quantity: 1 },
      { itemId: 65, name: 'Malai Boti', category: 'Burger', quantity: 2 },
      { itemId: 100, name: 'Drink', category: 'Cold Drinks', quantity: 1 },
    ]);
    DB.state.settings.splitKot = false;
    const single = DB.groupKotLines([
      { itemId: 64, name: 'Fajita S', category: 'sp Pizza', quantity: 1 },
      { itemId: 100, name: 'Drink', category: 'Cold Drinks', quantity: 1 },
    ]);
    log('V220-P4 Split KOT: duplicate Pizza dropped from Bar (first station wins); split ON gives Kitchen slip (sp Pizza unmatched -> first station + Burger) and Bar slip (Cold Drinks, Bar-Printer); split OFF gives one slip',
      save.ok === true && save.stations[1].categories.length === 1 && save.stations[1].categories[0] === 'Cold Drinks' &&
      slips.length === 2 && slips[0].stationName === 'Kitchen' && slips[0].lines.length === 2 &&
      slips[1].stationName === 'Bar' && slips[1].lines.length === 1 && slips[1].printerName === 'Bar-Printer' &&
      single.length === 1 && single[0].stationName === null && single[0].lines.length === 2,
      'slips=' + JSON.stringify(slips.map((s) => s.stationName + ':' + s.lines.length)));
  }

  // ---- V220-P1: printer picker + test print stamp ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const b = DB.setPrinter('HP-80');
    const k = DB.setPrinter({ name: 'KOT-58', kind: 'kot' });
    const bad = DB.setPrinter({ name: 'X'.repeat(121), kind: 'bill' });
    const t = DB.recordPrinterTest();
    const ps = DB.getPrinterSettings();
    log('V220-P1 printer picker: bill HP-80 sets printerName + billPrinterName, kot KOT-58 sets kotPrinterName, savedPrinters keeps both, 121-char name rejected, Test Print stamps printerTestedAt',
      b.ok === true && ps.printerName === 'HP-80' && ps.billPrinterName === 'HP-80' &&
      k.ok === true && ps.kotPrinterName === 'KOT-58' &&
      ps.savedPrinters[0] === 'KOT-58' && ps.savedPrinters.indexOf('HP-80') !== -1 &&
      bad.ok === false && t.ok === true && ps.printerTestedAt === t.printerTestedAt && ps.printerTestedAt != null,
      'printers=' + JSON.stringify(ps));
  }

  // ---- V220-P22: Save KOT No Print flag on held orders and sales ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const h = DB.holdOrder({ orderType: 'dine_in', tableNo: 2, lines: [{ itemId: 64, qty: 1 }], saveKotNoPrint: true, recordedBy: 'Test' });
    const heldFlag = h.heldOrder.saveKotNoPrint; // capture BEFORE the toggle below mutates the same row
    const cart = DB.resumeHoldOrder(h.heldOrder.id);
    const t1 = DB.setHeldOrderKotNoPrint(h.heldOrder.id, false);
    stockUp(DB, 64, 10);
    openShift(DB);
    const s = DB.createSale({ lines: [{ productId: 64, qty: 1 }], saveKotNoPrint: true, clientRef: 'kotnp-1', recordedBy: 'Test' });
    const saleFlag = s.sale.saveKotNoPrint; // capture BEFORE the toggle below mutates the same row
    const t2 = DB.setSaleKotNoPrint(s.sale.id, false);
    log('V220-P22 Save KOT No Print: hold order flag true + resume carries it, toggle off works; sale flag true on create, toggle off works',
      h.ok === true && heldFlag === true && cart.cart.saveKotNoPrint === true &&
      t1.ok === true && t1.heldOrder.saveKotNoPrint === false &&
      s.ok === true && saleFlag === true && t2.ok === true && t2.sale.saveKotNoPrint === false,
      'held=' + heldFlag + ' sale=' + saleFlag);
  }

  // ---- V220-P26: incremental KOT numbering per table ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const sigA = DB.kotSignature([{ itemId: 64, qty: 1 }]);
    const sigB = DB.kotSignature([{ itemId: 64, qty: 2 }]);
    const n1 = DB.nextKotNo(3, 5, sigA);
    const n2 = DB.nextKotNo(3, 5, sigA);
    const n3 = DB.nextKotNo(3, 5, sigB);
    const n4 = DB.nextKotNo(3, 7, sigA);
    DB.clearKotSeq(3);
    const n5 = DB.nextKotNo(3, 5, sigA);
    const bad = DB.nextKotNo(null, 5, sigA);
    log('V220-P26 KOT numbering: same cart signature repeats 5, changed cart -> 6, new base 7 -> 7, clear resets to 5; signature is sorted item:qty',
      sigA === '64:1' && sigB === '64:2' &&
      n1.kotNo === 5 && n2.kotNo === 5 && n3.kotNo === 6 && n4.kotNo === 7 && n5.kotNo === 5 && bad.ok === false,
      'n=' + [n1.kotNo, n2.kotNo, n3.kotNo, n4.kotNo, n5.kotNo].join(','));
  }

  // ---- V220-P24: delete-sale reason ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    openShift(DB);
    const s1 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'del-r1', recordedBy: 'Test' });
    const d1 = DB.deleteSale(s1.sale.id, ownerUser(DB), 'mistake');
    const s2 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'del-r2', recordedBy: 'Test' });
    const d2 = DB.deleteSale(s2.sale.id, ownerUser(DB));
    const rows = DB.state.deletedSales;
    log('V220-P24 delete with reason "mistake" stamps it on the deletedSales row and the return; delete without reason stores empty string',
      d1.ok === true && d1.deleted.reason === 'mistake' && rows[0].reason === 'mistake' &&
      d2.ok === true && rows[1].reason === '' && DB.state.sales.length === 0,
      'reasons=' + rows.map((r) => JSON.stringify(r.reason)).join(','));
  }

  // ---- V220-P23: repeat-customer lookup by phone ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const c = DB.addKhataCustomer({ name: 'Ahmed', phone: '0336 8347648' });
    const f1 = DB.findKhataCustomerByPhone('03368347648');
    const f2 = DB.findKhataCustomerByPhone('+92 336 8347648');
    const f3 = DB.findKhataCustomerByPhone('03000000000');
    log('V220-P23 phone lookup: exact digits match, +92 prefix matches on last 10 digits, unknown number returns ok:false',
      c.ok === true && f1.ok === true && f1.customer.id === c.customer.id &&
      f2.ok === true && f2.customer.id === c.customer.id && f3.ok === false,
      'f1=' + f1.ok + ' f2=' + f2.ok + ' f3=' + f3.ok);
  }

  // ---- V220-M1a: menu export/import round-trip + dedupe ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const exp = DB.exportMenu();
    const re = DB.importMenu(exp);
    const add = DB.importMenu({ app: 'sahara-bakers-menu', version: 1, exportedAt: new Date().toISOString(),
      items: [{ name: 'Naya Item', category: 'Burger', price: 250, unit: 'Pcs', sku: null }] });
    const added = DB.state.products.find((p) => p.name === 'Naya Item');
    const again = DB.importMenu({ app: 'sahara-bakers-menu', version: 1, exportedAt: new Date().toISOString(),
      items: [{ name: 'Naya Item', category: 'Burger', price: 999, unit: 'Pcs', sku: null }] });
    const bad = DB.importMenu({ app: 'rara-menu', version: 1, items: [] });
    log('V220-M1a menu export (app sahara-bakers-menu v1, 112 finished only) re-imports as all-skipped; new item adds at 250/stock 0; re-import skips it (price stays 250, never overwritten); wrong app rejected',
      exp.app === 'sahara-bakers-menu' && exp.version === 1 && exp.items.length === 112 &&
      exp.items.every((i) => i.price === null || typeof i.price === 'number') &&
      re.ok === true && re.added === 0 && re.skipped === 112 &&
      add.ok === true && add.added === 1 && added && added.price === 250 && added.stock === 0 &&
      again.ok === true && again.added === 0 && again.skipped === 1 && added.price === 250 &&
      bad.ok === false && DB.state.products.filter((p) => p.name === 'Naya Item').length === 1,
      'export=' + exp.items.length + ' reAdded=' + re.added + ' add=' + add.added);
  }

  // ---- V220-M1b: menu import accepts a JSON string ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const r = DB.importMenu(JSON.stringify({ app: 'sahara-bakers-menu', version: 1, items: [{ name: 'String Item', category: 'Fries', price: 100, unit: 'Pcs', sku: null }] }));
    const badJson = DB.importMenu('{oops');
    log('V220-M1b menu import from JSON string adds the item; bad JSON rejected with nothing added',
      r.ok === true && r.added === 1 && DB.state.products.some((p) => p.name === 'String Item') && badJson.ok === false,
      'added=' + r.added + ' badOk=' + badJson.ok);
  }

  // ---- V220-M2a: CSV bulk import — add/update by id or name, never inventing prices ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const r1 = DB.importProductsCSV([{ name: 'CSV Cake', category: 'Chocolate', type: 'finished', unit: 'Pcs', price: 500 }]);
    const cake = DB.state.products.find((p) => p.name === 'CSV Cake');
    const priceAfterR1 = cake && cake.price; // capture BEFORE later updates change the same row
    const r2 = DB.importProductsCSV([{ name: 'CSV Cake', price: '' }]);
    const priceAfterR2 = cake.price; // empty-price update must leave 500
    const r3 = DB.importProductsCSV([{ id: cake.id, price: 600 }]);
    const priceAfterR3 = cake.price; // id update must set 600
    const r4 = DB.importProductsCSV([{ name: 'CSV Cake', price: 700 }, { name: 'CSV Cake', price: 800 }]);
    DB.updateItem(64, { sku: 'SKU64' }, ownerUser(DB));
    const r5 = DB.importProductsCSV([{ name: 'Other Item', sku: 'SKU64', price: 100 }, { name: '', price: 100 }]);
    const r6 = DB.importProductsCSV('name,category,type,unit,price,purchase price,sku\nText Cake,Chocolate,finished,Pcs,300,,\n');
    const textCake = DB.state.products.find((p) => p.name === 'Text Cake');
    log('V220-M2a CSV import: new item added at 500; empty price update leaves 500; id update sets 600; same-batch dup name updates (700 then 800); SKU clash + nameless row skipped; CSV text adds Text Cake at 300 with purchasePrice null',
      r1.added === 1 && cake && priceAfterR1 === 500 && cake.stock === 0 && cake.purchasePrice === null &&
      r2.updated === 1 && priceAfterR2 === 500 &&
      r3.updated === 1 && priceAfterR3 === 600 &&
      r4.added === 0 && r4.updated === 2 && cake.price === 800 &&
      r5.skipped.length === 2 && r5.added === 0 &&
      r6.added === 1 && textCake && textCake.price === 300 && textCake.purchasePrice === null,
      'cake=' + cake.price + ' textCake=' + (textCake && textCake.price) + ' skipped=' + r5.skipped.length);
  }

  // ---- V220-I5: inventory counts + required-vs-have ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const c0 = DB.inventoryCounts();
    const rec = DB.saveRecipe({ finishProductId: 40, name: 'Gulab Test', lines: [{ productId: 15, qty: 2 }], createdBy: 'Test' });
    const flour = DB.state.products.find((p) => p.id === 15);
    DB.setStock(flour, DB.WAREHOUSE_ID, 1);
    const short = DB.requiredVsHave().find((r) => r.productId === 15);
    DB.setStock(flour, DB.WAREHOUSE_ID, 5);
    const okRow = DB.requiredVsHave().find((r) => r.productId === 15);
    const c1 = DB.inventoryCounts();
    log('V220-I5 inventory counts: 140 total (28 raw / 112 finished, 98 priced / 42 unpriced), fresh seed all 140 out of stock; recipe Flour 2/unit: have 1 -> shortfall 1 (short), have 5 -> ok; out count drops by 1',
      c0.totalProducts === 140 && c0.rawCount === 28 && c0.finishedCount === 112 &&
      c0.pricedCount === 98 && c0.unpricedCount === 42 && c0.outOfStockCount === 140 && c0.lowStockCount === 140 &&
      rec.ok === true && short && short.required === 2 && short.have === 1 && short.shortfall === 1 && short.state === 'short' &&
      okRow && okRow.state === 'ok' && okRow.shortfall === 0 && c1.outOfStockCount === 139,
      'short=' + JSON.stringify(short) + ' okRow=' + JSON.stringify(okRow));
  }

  // ---- V220-T1: custom staff roles ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const custom = DB.addStaff({ name: 'Ali', role: 'Head Chef', phone: '0300' });
    const preset = DB.addStaff({ name: 'Bilal', role: 'Waiter' });
    const def = DB.addStaff({ name: 'Usman' });
    const long = DB.addStaff({ name: 'X', role: 'A'.repeat(41) });
    log('V220-T1 staff roles: custom "Head Chef" accepted, preset Waiter ok, no role defaults to Cashier, 41-char role rejected',
      custom.ok === true && custom.staff.role === 'Head Chef' &&
      preset.ok === true && preset.staff.role === 'Waiter' &&
      def.ok === true && def.staff.role === 'Cashier' && long.ok === false,
      'roles=' + [custom.staff && custom.staff.role, def.staff && def.staff.role].join(','));
  }

  // ---- V220-E5: shift-start filter — summary by shift + close shift counts linked godown expenses ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10);
    const sh = openShift(DB, 5000);
    const sale = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'e5-1', recordedBy: 'Test' });
    const sumShift = DB.getSalesSummary({ shiftId: sh.shift.id });
    const sumOther = DB.getSalesSummary({ shiftId: 9999 });
    DB.addShiftExpense({ shiftId: sh.shift.id, amount: 100, note: 'Shift', recordedBy: 'Test' });
    DB.addExpense({ head: 'Godown shift kharcha', amount: 50, category: 'Mutafarriq', shiftId: sh.shift.id, recordedBy: 'Test' });
    const close = DB.closeShift({ shiftId: sh.shift.id, countedDrawer: 5450, recordedBy: 'Test' });
    log('V220-E5 shift filter: summary for this shift has 1 bill / 600, other shift has 0; close shift expensesTotal = 100 (shift) + 50 (linked godown) = 150, expected drawer 5450, difference 0',
      sale.ok === true && sumShift.bills === 1 && sumShift.totalSales === 600 &&
      sumOther.bills === 0 && sumOther.totalSales === 0 &&
      close.ok === true && close.shift.closing.expensesTotal === 150 &&
      close.shift.closing.expectedDrawer === 5450 && close.shift.closing.difference === 0,
      'expenses=' + (close.shift.closing && close.shift.closing.expensesTotal) + ' diff=' + (close.shift.closing && close.shift.closing.difference));
  }

  // ---- V220-BKP: importBackup of a v2.1.0-format state fills the new tables/keys ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const v21 = goodState();
    delete v21.dealComponents; delete v21.expenseCategories;
    ['v220Migrated', 'splitKot', 'kotStations', 'kotPrinterName', 'billPrinterName', 'savedPrinters', 'printerTestedAt', 'kotSeq'].forEach((k) => delete v21.settings[k]);
    const r = DB.importBackup(v21);
    const cats = DB.listExpenseCategories();
    log('V220-BKP importBackup of v2.1.0 state: ok, new tables exist as [], v220 flag set, categories seed on demand (8)',
      r.ok === true && Array.isArray(DB.state.dealComponents) && DB.state.dealComponents.length === 0 &&
      Array.isArray(DB.state.expenseCategories) && DB.state.settings.v220Migrated === true &&
      DB.state.settings.splitKot === false && cats.length === 8,
      'importOk=' + r.ok + ' cats=' + cats.length);
  }

  // ---- V230-MIG1: a real v2.2.0 file (no tables, no v230 keys/fields) migrates ----
  {
    const dir = freshDir();
    const DB0 = loadDB(dir); DB0.load();
    const v22 = goodState();
    delete v22.tables;
    ['v230Migrated', 'confirmationBill', 'phone2'].forEach((k) => delete v22.settings[k]);
    v22.settings.confirmationBill = false; // existing setting: untouched
    v22.settings.phone2 = '0333-1112222'; // existing setting: untouched
    v22.products.forEach((p) => delete p.foodCost);
    v22.products.find((p) => p.id === 64).foodCost = 123; // existing value: untouched
    v22.sales = [{ id: 1, saleNo: 1, orderType: 'takeaway', tableNo: null, branchId: null, paymentMethod: 'Cash', customerId: null, subtotal: 600, discount: 0, deliveryCharges: 0, serviceCharge: 0, total: 600, amountPaid: 600, clientRef: null, shiftId: null, orderNo: 1, cashierId: null, cashierName: '', voidedAt: null, voidedBy: null, note: '', recordedBy: '', occurredAt: '2026-11-27T10:00:00' }];
    v22.heldOrders = [{ id: 1, orderType: 'takeaway', tableNo: null, branchId: null, linesJson: '[]', note: '', recordedBy: '', createdAt: '2026-11-27T10:00:00' }];
    writeState(dir, v22);
    const DB = loadDB(dir); DB.load();
    const p64 = DB.state.products.find((p) => p.id === 64);
    const p63 = DB.state.products.find((p) => p.id === 63);
    const tableNames = (DB.state.tables || []).map((t) => t.name);
    DB.load(); // second load: migration must NOT re-run
    log('V230-MIG1 v2.2.0 file migrates: tables seeded 9 defaults (ids 1-9), v230 flag true, foodCost null (123 kept), waiter/rider null on old sale/held, existing confirmationBill false + phone2 kept, no re-run',
      DB.state.settings.v230Migrated === true &&
      JSON.stringify(tableNames) === JSON.stringify(['Table 1', 'Table 2', 'Table 3', 'Table 4', 'Table 5', 'Table 6', 'Table 7', 'Table 8', 'Table 9']) &&
      JSON.stringify((DB.state.tables || []).map((t) => t.id)) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9]) &&
      DB.state.settings.confirmationBill === false && DB.state.settings.phone2 === '0333-1112222' &&
      p64.foodCost === 123 && p63.foodCost === null &&
      DB.state.sales[0].waiterName === null && DB.state.sales[0].riderName === null &&
      DB.state.heldOrders[0].waiterName === null && DB.state.heldOrders[0].riderName === null &&
      DB.state.tables.length === 9,
      'tables=' + tableNames.join(',') + ' confBill=' + DB.state.settings.confirmationBill + ' p64fc=' + p64.foodCost);
  }

  // ---- V230-TAB1: tables CRUD — defaults, add (auto name), rename, max 15, delete, reseed on empty ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const first = DB.listTables();
    first.forEach((t) => DB.deleteTable(t.id)); // empty the list on purpose
    const reseeded = DB.listTables();
    const auto = DB.addTable();
    const vip = DB.addTable('VIP Corner');
    const dup = DB.addTable('vip corner');
    const ren = DB.renameTable(vip.table.id, 'VIP');
    const renBad = DB.renameTable(vip.table.id, '  ');
    const renMissing = DB.renameTable(999, 'X');
    DB.addTable(); DB.addTable(); DB.addTable(); DB.addTable(); // 15 total now
    const count15 = DB.listTables().length;
    const over = DB.addTable();
    const del = DB.deleteTable(15);
    log('V230-TAB1 tables: fresh 9 defaults (Table 1-9, ids 1-9); empty list reseeds 9; auto-add = Table 10; VIP add + rename keeps id; duplicate/blank/missing rename rejected; 16th table refused at max 15; delete works',
      first.length === 9 && first[0].name === 'Table 1' && first[8].id === 9 &&
      reseeded.length === 9 && JSON.stringify(reseeded.map((t) => t.id)) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9]) &&
      auto.ok === true && auto.table.id === 10 && auto.table.name === 'Table 10' &&
      vip.ok === true && vip.table.id === 11 && dup.ok === false &&
      ren.ok === true && ren.table.id === 11 && ren.table.name === 'VIP' &&
      renBad.ok === false && renMissing.ok === false &&
      count15 === 15 && over.ok === false && del.ok === true && DB.listTables().length === 14,
      'auto=' + JSON.stringify(auto.table) + ' vip=' + JSON.stringify(vip.table) + ' count=' + DB.listTables().length);
  }

  // ---- V230-TAB2: delete refused while a held dine-in order sits on the table; past sales keep tableNo ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    DB.renameTable(3, 'Family');
    const h = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 1 }] });
    const refused = DB.deleteTable(3);
    const busy = DB.heldOrderForTable(3);
    DB.deleteHoldOrder(h.heldOrder.id);
    const freed = DB.deleteTable(3);
    stockUp(DB, 64, 10); openShift(DB);
    const sale = DB.createSale({ lines: [{ productId: 64, qty: 1 }], orderType: 'dine_in', tableNo: 5, clientRef: 'tab2-sale' });
    const del5 = DB.deleteTable(5);
    const kept = DB.state.sales.find((s) => s.id === sale.sale.id);
    log('V230-TAB2 busy table delete refused (Roman Urdu), free after hold deleted; renamed table keeps id 3 for holds; dine-in sale on table 5 keeps tableNo 5 after the table is deleted',
      h.ok === true && refused.ok === false && /hold hai/.test(refused.message || '') &&
      busy && busy.id === h.heldOrder.id && freed.ok === true &&
      sale.ok === true && del5.ok === true && kept && kept.tableNo === 5 &&
      DB.heldOrderForTable(3) === null && DB.heldOrderForTable(null) === null,
      'refused=' + refused.message + ' saleTableNo=' + (kept && kept.tableNo));
  }

  // ---- V230-FC1: foodCost via updateItem + read gating (Owner / Manager toggle / Counter Manager) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const owner = ownerUser(DB), mgr = mgrUser(DB), counter = counterUser(DB);
    const bad = DB.updateItem(64, { foodCost: -5 }, owner);
    const res = DB.updateItem(64, { foodCost: 350, purchasePrice: 9999 }, owner);
    const p = DB.state.products.find((x) => x.id === 64);
    const foodCostSet = p.foodCost;
    const purchaseKept = p.purchasePrice;
    const ownerSees = DB.foodCostFor(p, owner);
    const mgrOff = DB.foodCostFor(p, mgr);
    DB.state.settings.managerCanSeeCost = true;
    const mgrOn = DB.foodCostFor(p, mgr);
    const counterSees = DB.foodCostFor(p, counter);
    const noUser = DB.foodCostFor(p, null);
    const cleared = DB.updateItem(64, { foodCost: null }, owner);
    log('V230-FC1 foodCost 350 set (negative rejected, purchasePrice still dropped via updateItem): Owner sees 350, Manager null with toggle OFF / 350 with toggle ON, Counter Manager null, no user null; null clears it',
      bad.ok === false && res.ok === true && foodCostSet === 350 && purchaseKept !== 9999 &&
      ownerSees === 350 && mgrOff === null && mgrOn === 350 && counterSees === null && noUser === null &&
      cleared.ok === true && DB.state.products.find((x) => x.id === 64).foodCost === null,
      'owner=' + ownerSees + ' mgrOff=' + mgrOff + ' mgrOn=' + mgrOn + ' counter=' + counterSees);
  }

  // ---- V230-FC2: foodCost has NO effect on profit (profit stays purchasePrice-based) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 55, 5); openShift(DB);
    const t = todayStr();
    const before = DB.getOwnerDashboard({ from: t, to: t });
    DB.updateItem(55, { foodCost: 1000 }, ownerUser(DB));
    const sale = DB.createSale({ lines: [{ productId: 55, qty: 1 }], clientRef: 'fc2-sale' });
    const d1 = DB.getOwnerDashboard({ from: t, to: t });
    const profit1 = d1.bills[0].lines[0].lineProfit;
    DB.updateItem(55, { foodCost: 5000 }, ownerUser(DB));
    const d2 = DB.getOwnerDashboard({ from: t, to: t });
    const profit2 = d2.bills[0].lines[0].lineProfit;
    log('V230-FC2 foodCost 1000 then 5000 on Cake (price 9000 / purchasePrice 7000): sale total 9000, lineProfit stays 2000 both times — profit is purchasePrice-based, foodCost ignored',
      sale.ok === true && sale.sale.total === 9000 && profit1 === 2000 && profit2 === 2000 &&
      (before.bills || []).length === 0,
      'profit1=' + profit1 + ' profit2=' + profit2 + ' total=' + sale.sale.total);
  }

  // ---- V230-WR1: waiter/rider stamped on sale + bill + hold/resume; trim + 80-char cap ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10); openShift(DB);
    const long = 'R'.repeat(90);
    const s1 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], waiterName: '  Ali  ', riderName: long, clientRef: 'wr1-sale' });
    const bill = DB.getSaleBill(s1.sale.id);
    const s0 = DB.createSale({ lines: [{ productId: 64, qty: 1 }], clientRef: 'wr1-sale-old' });
    const h = DB.holdOrder({ orderType: 'takeaway', lines: [{ itemId: 64, qty: 1 }], waiterName: 'Sara', recordedBy: 'Test' });
    const cart = DB.resumeHoldOrder(h.heldOrder.id);
    log('V230-WR1 waiter "Ali" trimmed + rider 90 chars capped at 80 on sale and bill; old sale has nulls; hold/resume carries waiter Sara + rider null',
      s1.ok === true && s1.sale.waiterName === 'Ali' && s1.sale.riderName.length === 80 &&
      bill && bill.sale.waiterName === 'Ali' && bill.sale.riderName.length === 80 &&
      s0.ok === true && s0.sale.waiterName === null && s0.sale.riderName === null &&
      h.ok === true && cart.ok === true && cart.cart.waiterName === 'Sara' && cart.cart.riderName === null,
      'waiter=' + s1.sale.waiterName + ' riderLen=' + s1.sale.riderName.length + ' cartWaiter=' + cart.cart.waiterName);
  }

  // ---- V230-PE1: runtime price override on sale — stamped price, negative rejected, unpriced + zero work ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    stockUp(DB, 64, 10); openShift(DB);
    const over = DB.createSale({ lines: [{ productId: 64, qty: 2, unitPrice: 550 }], clientRef: 'pe1-over' });
    const bill = DB.getSaleBill(over.sale.id);
    const neg = DB.createSale({ lines: [{ productId: 64, qty: 1, unitPrice: -10 }], clientRef: 'pe1-neg' });
    const salesAfterNeg = DB.state.sales.length;
    const stockAfterNeg = DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID);
    const unpriced = DB.state.products.find((p) => p.type === 'finished' && p.price == null);
    stockUp(DB, unpriced.id, 5);
    const unpricedSale = DB.createSale({ lines: [{ productId: unpriced.id, qty: 1, unitPrice: 100 }], clientRef: 'pe1-unpriced' });
    const zero = DB.createSale({ lines: [{ productId: 64, qty: 1, unitPrice: 0 }], clientRef: 'pe1-zero' });
    const stockLeft = DB.stockOf(DB.state.products.find((p) => p.id === 64), DB.WAREHOUSE_ID);
    log('V230-PE1 override 550 (vs 600): total 1100, bill line 550, stock cut 2; negative rejected with no sale + no stock cut; unpriced item sells at override 100; zero price accepted',
      over.ok === true && over.sale.total === 1100 && over.sale.subtotal === 1100 &&
      bill && bill.lines[0].unitPrice === 550 && bill.lines[0].quantity === 2 &&
      neg.ok === false && salesAfterNeg === 1 && stockAfterNeg === 8 && stockLeft === 7 &&
      unpricedSale.ok === true && unpricedSale.sale.total === 100 &&
      zero.ok === true && zero.sale.total === 0,
      'overTotal=' + over.sale.total + ' billUnit=' + (bill && bill.lines[0].unitPrice) + ' stockLeft=' + stockLeft);
  }

  // ---- V230-PE2: edited price survives Hold/Resume; unedited line follows the current price ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const p63 = DB.state.products.find((x) => x.id === 63);
    const price63 = p63.price;
    const h = DB.holdOrder({ lines: [{ itemId: 64, qty: 2, unitPrice: 550 }, { itemId: 63, qty: 1 }], recordedBy: 'Test' });
    const stored = JSON.parse(DB.state.heldOrders[0].linesJson);
    const r1 = DB.resumeHoldOrder(h.heldOrder.id);
    DB.updateItem(63, { price: price63 + 50 }, ownerUser(DB));
    DB.updateItem(64, { price: 700 }, ownerUser(DB));
    const r2 = DB.resumeHoldOrder(h.heldOrder.id);
    log('V230-PE2 hold stores unitPrice ONLY on the edited line (550); resume gives edited 550 + current 63 price; after price change resume still 550 for 64 but follows the new price for 63',
      h.ok === true && stored.length === 2 && stored[0].unitPrice === 550 && !('unitPrice' in stored[1]) &&
      r1.cart.lines.find((l) => l.itemId === 64).unitPrice === 550 &&
      r1.cart.lines.find((l) => l.itemId === 63).unitPrice === price63 &&
      r2.cart.lines.find((l) => l.itemId === 64).unitPrice === 550 &&
      r2.cart.lines.find((l) => l.itemId === 63).unitPrice === price63 + 50,
      'stored=' + JSON.stringify(stored) + ' r2-63=' + r2.cart.lines.find((l) => l.itemId === 63).unitPrice);
  }

  // ---- V230-SET1: confirmationBill default ON + phone2 default '' (existing values untouched) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const freshOk = DB.state.settings.confirmationBill === true && DB.state.settings.phone2 === '';
    const dir2 = freshDir();
    const v22 = goodState();
    delete v22.tables;
    v22.settings.confirmationBill = false; v22.settings.phone2 = '0333-9998888';
    delete v22.settings.v230Migrated;
    writeState(dir2, v22);
    const DB2 = loadDB(dir2); DB2.load();
    const dir3 = freshDir();
    const v22b = goodState();
    delete v22b.tables;
    delete v22b.settings.confirmationBill; delete v22b.settings.phone2; delete v22b.settings.v230Migrated;
    writeState(dir3, v22b);
    const DB3 = loadDB(dir3); DB3.load();
    log('V230-SET1 fresh seed: confirmationBill true + phone2 empty; existing false/0333 kept on load; missing keys fill to true/empty',
      freshOk === true &&
      DB2.state.settings.confirmationBill === false && DB2.state.settings.phone2 === '0333-9998888' &&
      DB3.state.settings.confirmationBill === true && DB3.state.settings.phone2 === '',
      'fresh=' + freshOk + ' kept=' + DB2.state.settings.confirmationBill + '/' + DB2.state.settings.phone2);
  }

  // ---- V230-X2a: merged dine-in orders on one table (same item+price adds up, different price = separate line) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const h1 = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 2 }], waiterName: 'Ali' });
    const h2 = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 1 }, { itemId: 63, qty: 1 }], riderName: 'Bilal' });
    const h3 = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 1, unitPrice: 550 }] });
    const merged = JSON.parse(DB.state.heldOrders[0].linesJson);
    const forTable = DB.heldOrderForTable(3);
    const t1 = DB.holdOrder({ orderType: 'takeaway', lines: [{ itemId: 64, qty: 1 }] });
    const t2 = DB.holdOrder({ orderType: 'takeaway', lines: [{ itemId: 64, qty: 1 }] });
    const line64 = merged.find((l) => l.itemId === 64 && l.unitPrice == null);
    const line64edited = merged.find((l) => l.itemId === 64 && l.unitPrice === 550);
    log('V230-X2a dine-in table 3: 2nd hold merges (merged:true, same id, 64 qty 2+1=3, waiter Ali kept, rider Bilal set); edited-price 64 is a separate line; takeaway holds never merge; heldOrderForTable finds it',
      h1.ok === true && h1.merged === false && h2.ok === true && h2.merged === true && h2.heldOrder.id === h1.heldOrder.id &&
      h3.ok === true && h3.merged === true && DB.state.heldOrders.filter((x) => x.orderType === 'dine_in').length === 1 &&
      line64 && line64.quantity === 3 && merged.find((l) => l.itemId === 63).quantity === 1 &&
      line64edited && line64edited.quantity === 1 &&
      DB.state.heldOrders[0].waiterName === 'Ali' && DB.state.heldOrders[0].riderName === 'Bilal' &&
      forTable && forTable.id === h1.heldOrder.id && DB.heldOrderForTable(4) === null &&
      t1.ok === true && t2.ok === true && t1.heldOrder.id !== t2.heldOrder.id && t1.merged === false && t2.merged === false,
      'merged=' + JSON.stringify(merged) + ' heldCount=' + DB.state.heldOrders.length);
  }

  // ---- V230-X2b: KOT sequence continues across a merge (same tableNo, no reset) ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const k1 = DB.nextKotNo(3, 1, '64:2');
    const h1 = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 2 }] });
    const h2 = DB.holdOrder({ orderType: 'dine_in', tableNo: 3, lines: [{ itemId: 64, qty: 1 }] });
    const k2 = DB.nextKotNo(3, 1, '64:3');
    const kSame = DB.nextKotNo(3, 1, '64:3');
    log('V230-X2b KOT: first cart 64:2 -> #1; after merge (64:3) -> #2, repeat -> #2 again; merged order keeps tableNo 3 so the sequence is never reset',
      k1.ok === true && k1.kotNo === 1 && h2.merged === true &&
      h2.heldOrder.tableNo === 3 && k2.ok === true && k2.kotNo === 2 && kSame.kotNo === 2,
      'k1=' + k1.kotNo + ' k2=' + k2.kotNo + ' kSame=' + kSame.kotNo);
  }

  // ---- V230-X1a: XLSX rows import — same validation/dedupe as CSV, incl. foodCost ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const r1 = DB.importProductsXLSX([{ name: 'XLSX Cake', category: 'Bakery', type: 'finished', unit: 'Pcs', price: 500, purchasePrice: 300, foodCost: 120, sku: 'XLSX-1' }]);
    const added = DB.state.products.find((p) => p.name === 'XLSX Cake');
    const addedFoodCost = added.foodCost, addedPurchase = added.purchasePrice, addedStock = added.stock;
    const r2 = DB.importProductsXLSX([{ name: 'XLSX Cake', price: '', foodCost: '' }]);
    const keptPrice = added.price, keptFoodCost = added.foodCost;
    const r3 = DB.importProductsXLSX([{ name: 'XLSX Cake', foodCost: 150 }]);
    const r4 = DB.importProductsXLSX([{ name: 'Other Cake', sku: 'XLSX-1' }]);
    const r5 = DB.importProductsXLSX([{ id: 64, price: 700 }]);
    const rBad = DB.importProductsXLSX('nope');
    const rCsv = DB.importProductsCSV([{ name: 'CSV Cake', price: 400, foodCost: 80 }]);
    const csvCake = DB.state.products.find((p) => p.name === 'CSV Cake');
    const rCsvText = DB.importProductsCSV('Name,Price,Food Cost\nText Cake,300,90\n');
    const textCake = DB.state.products.find((p) => p.name === 'Text Cake');
    log('V230-X1a XLSX: new item added (500/300/foodCost 120, stock 0); empty price+foodCost update leaves both; foodCost 150 updates; SKU clash skipped with reason; id update sets 700; non-array rejected; CSV path shares the engine (CSV Cake foodCost 80, Text Cake 90 via Food Cost header)',
      r1.ok === true && r1.added === 1 && addedFoodCost === 120 && addedPurchase === 300 && addedStock === 0 &&
      r2.ok === true && r2.updated === 1 && keptPrice === 500 && keptFoodCost === 120 &&
      r3.ok === true && added.foodCost === 150 &&
      r4.ok === true && r4.added === 0 && r4.skipped.length === 1 && /SKU/.test(r4.skipped[0].reason || '') &&
      r5.ok === true && r5.updated === 1 && DB.state.products.find((p) => p.id === 64).price === 700 &&
      rBad.ok === false && rCsv.ok === true && rCsv.added === 1 && csvCake.foodCost === 80 &&
      rCsvText.ok === true && rCsvText.added === 1 && textCake && textCake.foodCost === 90 && textCake.price === 300,
      'added=' + r1.added + ' r4skip=' + JSON.stringify(r4.skipped) + ' textCakeFC=' + (textCake && textCake.foodCost));
  }

  // ---- V230-BKP: importBackup of a v2.2.0-format state fills the new table/keys ----
  {
    const dir = freshDir();
    const DB = loadDB(dir); DB.load();
    const v22 = goodState();
    delete v22.tables;
    ['v230Migrated', 'confirmationBill', 'phone2'].forEach((k) => delete v22.settings[k]);
    v22.products.forEach((p) => delete p.foodCost);
    v22.sales = [{ id: 1, saleNo: 1, orderType: 'takeaway', tableNo: null, branchId: null, paymentMethod: 'Cash', customerId: null, subtotal: 600, discount: 0, deliveryCharges: 0, serviceCharge: 0, total: 600, amountPaid: 600, clientRef: null, shiftId: null, orderNo: 1, cashierId: null, cashierName: '', voidedAt: null, voidedBy: null, note: '', recordedBy: '', occurredAt: '2026-11-27T10:00:00' }];
    const r = DB.importBackup(v22);
    const tables = DB.listTables();
    const p64 = DB.state.products.find((p) => p.id === 64);
    log('V230-BKP importBackup of v2.2.0 state: ok, tables table exists (listTables seeds 9), foodCost null, confirmationBill true, phone2 empty, v230 flag set, old sale waiter/rider null',
      r.ok === true && Array.isArray(DB.state.tables) && tables.length === 9 && tables[0].name === 'Table 1' &&
      p64.foodCost === null && DB.state.settings.confirmationBill === true && DB.state.settings.phone2 === '' &&
      DB.state.settings.v230Migrated === true && DB.state.sales[0].waiterName === null && DB.state.sales[0].riderName === null,
      'importOk=' + r.ok + ' tables=' + tables.length + ' confBill=' + DB.state.settings.confirmationBill);
  }


} catch (e) {
  log('HARNESS ERROR: ' + (e && e.stack ? e.stack : e.message), false);
} finally {
  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  console.log(`\n==== SUMMARY: ${passed}/${total} passed, ${total - passed} failed ====`);
  process.exit(passed === total ? 0 : 1);
}
