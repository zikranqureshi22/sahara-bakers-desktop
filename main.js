// Sahara Bakers — Electron main process (v1.0.0).
// Local-only offline desktop app. No remote content is ever loaded:
// the window only loads the bundled local index.html.
// NO auto-update in v1.0.0 — delivery is by manual installer download.
const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const fs = require('fs');
const net = require('net');
const path = require('path');

let mainWin = null;

// ---------------------------------------------------------------------------
// Startup-failure diagnostics (v2.2.0): v2.1.0 installs but silently does
// not open on the user's first laptop. main.js previously had NO
// uncaughtException / did-fail-load / render-process-gone handler, so a
// main-process throw died with no window and no message. These handlers
// only log + show the error — they change no other behaviour.
// Log file: <userData>/sahara-bakers-error.log — the user can send us
// this file if the app ever fails to open again.
// Typical userData on Windows:
//   C:\Users\<name>\AppData\Roaming\sahara-bakers\sahara-bakers-error.log
// ---------------------------------------------------------------------------
const ERROR_LOG_NAME = 'sahara-bakers-error.log';
let reloadAttempted = false;

function errorLogPath() {
  try { return path.join(app.getPath('userData'), ERROR_LOG_NAME); }
  catch (e) { return null; }
}

function logStartupError(kind, err) {
  try {
    const logPath = errorLogPath();
    if (!logPath) return;
    const stamp = new Date().toISOString();
    const msg = err && err.stack ? err.stack : String(err);
    fs.appendFileSync(logPath, '[' + stamp + '] ' + kind + ': ' + msg + '\n');
  } catch (e) { /* logging must never crash the app */ }
}

function showStartupError(title, detail) {
  try { dialog.showErrorBox(title, detail); } catch (e) { /* ignore */ }
}

// GPU fallback: if a previous launch crashed while loading, the app
// relaunches itself once with --disable-gpu (see maybeGpuFallback).
// Must be honoured BEFORE the app is ready, so it is checked here.
if (process.argv.includes('--disable-gpu')) {
  try { app.disableHardwareAcceleration(); } catch (e) { /* ignore */ }
}

function maybeGpuFallback(kind) {
  // One-time fallback, guarded by the --disable-gpu argv flag so it can
  // never loop: with the flag already set, log + show the error instead.
  if (process.argv.includes('--disable-gpu')) {
    logStartupError(kind, new Error('GPU pehle se disabled hai — dobara relaunch nahi. Log file bhej dein.'));
    showStartupError('Sahara Bakers — ghalti', 'App nahi khul raha. Log file bhej dein:\n' + (errorLogPath() || '—'));
    return;
  }
  try {
    logStartupError(kind, new Error('GPU fallback: --disable-gpu ke saath dobara khol rahe hain.'));
    app.relaunch({ args: process.argv.slice(1).concat(['--disable-gpu']) });
    app.exit(0);
  } catch (e) {
    logStartupError(kind, e);
    showStartupError('Sahara Bakers — ghalti', 'App nahi khul raha. Log file bhej dein:\n' + (errorLogPath() || '—'));
  }
}

process.on('uncaughtException', (err) => {
  logStartupError('uncaughtException', err);
  showStartupError('Sahara Bakers — ghalti', 'App kholte waqt ghalti aayi:\n' + (err && err.message ? err.message : String(err)) + '\n\nLog file: ' + (errorLogPath() || '—'));
});
process.on('unhandledRejection', (reason) => {
  logStartupError('unhandledRejection', reason);
});


// ---------------------------------------------------------------------------
// Thermal bill printing: the printed bill must be exactly one page whose
// length matches the bill content. CSS alone cannot do that (@page
// size:80mm auto is invalid in Blink; a square 80mm page splits a bill
// across 2 pages mid-bill). So the renderer measures the rendered bill
// height and the main process prints it with Electron's pageSize option
// — 80mm wide, content height, one copy, no margins.
// ---------------------------------------------------------------------------
ipcMain.handle('printer-list', async () => {
  try {
    if (!mainWin || mainWin.isDestroyed()) return [];
    const printers = await mainWin.webContents.getPrintersAsync();
    return (printers || []).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault, status: (p.status == null ? null : p.status) }));
  } catch (e) { return []; }
});
ipcMain.handle('print-receipt', async (_e, opts) => {
  try {
    if (!mainWin || mainWin.isDestroyed()) return { ok: false, error: 'no-window' };
    const height = opts && Number(opts.heightMicrons);
    // deviceName (existing callers, ui.js) ya printerName (naye callers)
    // — dono ek hi cheez hain: system printer ka naam.
    const deviceName = opts && typeof (opts.deviceName || opts.printerName) === 'string' ? String(opts.deviceName || opts.printerName).trim() : '';
    // silent:false = print dialog dikhao (koi printer save na ho to
    // renderer isi ko fallback ke tor par istemal karta hai).
    const silent = !(opts && opts.silent === false);
    if (!deviceName && silent) return { ok: false, error: 'no-printer' };
    if (silent && (!height || height < 20000 || height > 600000)) return { ok: false, error: 'bad-height' };
    const printOpts = {
      silent: silent,
      printBackground: false,
      copies: 1
    };
    if (deviceName) printOpts.deviceName = deviceName;
    if (silent) {
      printOpts.pageSize = { width: 80000, height: Math.round(height) };
      printOpts.margins = { marginType: 'none' };
    }
    await mainWin.webContents.print(printOpts);
    return { ok: true };
  } catch (e) {
    // Never surface raw errors (they can contain paths); the renderer
    // shows a short Roman Urdu notice and falls back to the dialog.
    return { ok: false, error: 'print-failed' };
  }
});

// ---------------------------------------------------------------------------
// Native network ESC/POS kitchen printer (P-5, desktop only — web app
// browser-print par hi rehta hai). Node ke built-in `net` module se
// TCP socket khulta hai — koi nayi npm dependency nahi. Renderer
// saaf text lines bhejta hai; yahan ESC/POS bytes bante hain:
// ESC @ (init), text, feed, GS V (cut). Bluetooth printers OS level
// par pair hote hain aur system printers mein aa jate hain — un ke
// liye ye channel nahi, `printer-list` / `print-receipt` istemal hota
// hai (dekhein handoff note).
// ---------------------------------------------------------------------------
function escposBytes(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const body = Buffer.from(lines.join('\n') + '\n', 'latin1');
  return Buffer.concat([
    Buffer.from([0x1B, 0x40]), // ESC @ — init
    body,
    Buffer.from([0x0A, 0x0A, 0x0A, 0x1D, 0x56, 0x00]) // feed + cut
  ]);
}
function escposSend(host, port, text) {
  return new Promise((resolve) => {
    const h = String(host || '').trim();
    const p = Number(port);
    if (!h || !p || p < 1 || p > 65535) { resolve({ ok: false, reachable: false, error: 'bad-address' }); return; }
    const socket = net.createConnection({ host: h, port: p });
    let done = false;
    const finish = (res) => { if (!done) { done = true; try { socket.destroy(); } catch (e) { /* ignore */ } resolve(res); } };
    const timer = setTimeout(() => finish({ ok: false, reachable: false, error: 'timeout' }), 5000);
    socket.on('connect', () => {
      try { socket.write(escposBytes(text)); } catch (e) { clearTimeout(timer); finish({ ok: false, reachable: true, error: 'send-failed' }); return; }
      socket.end();
      clearTimeout(timer);
      finish({ ok: true, reachable: true });
    });
    socket.on('error', () => { clearTimeout(timer); finish({ ok: false, reachable: false, error: 'unreachable' }); });
  });
}
ipcMain.handle('print-escpos', async (_e, opts) => {
  try {
    return await escposSend(opts && opts.host, opts && opts.port, opts && opts.text);
  } catch (e) { return { ok: false, reachable: false, error: 'unreachable' }; }
});
// Test connection: socket khol kar aik chhoti test slip bhejta hai —
// reachable:true ka matlab printer ne connection liya; warna
// reachable:false + error ('unreachable' / 'timeout' / 'bad-address').
ipcMain.handle('escpos-test', async (_e, opts) => {
  try {
    const testText = 'SAHARA BAKERS\nTEST PRINT\n' + new Date().toLocaleString('en-GB') + '\nPrinter theek hai.';
    return await escposSend(opts && opts.host, opts && opts.port, testText);
  } catch (e) { return { ok: false, reachable: false, error: 'unreachable' }; }
});

// Automatic backup on close: copy the live data file into
// <userData>/backups with a timestamp and verify it parses, so the
// last good state always survives a bad shutdown. Keeps the last 7.
// Runs synchronously in the window 'close' handler — any failure is
// swallowed, never shown as a crash.
//
// Data-safety rule (RARA v1.1.9, 2026-11-15 incident): NEVER back up an
// empty or corrupt data file. An empty close-backup becomes the "newest"
// backup, so the next restore brings back nothing — and pruning to the
// last 7 then pushes a good backup out. Parse first and skip when the
// file has 0 products AND 0 logins, or does not parse.
function backupOnClose() {
  try {
    const userData = app.getPath('userData');
    const dataFile = path.join(userData, 'sahara-bakers-data.json');
    if (!fs.existsSync(dataFile)) return;
    let parsed = null;
    try { parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch (e) { return; }
    if (!parsed || typeof parsed !== 'object') return;
    const products = Array.isArray(parsed.products) ? parsed.products.length : 0;
    const logins = Array.isArray(parsed.appUsers) ? parsed.appUsers.length : 0;
    if (products === 0 && logins === 0) return;
    const backupDir = path.join(userData, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const now = new Date();
    const stamp = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') +
      '_' + String(now.getHours()).padStart(2, '0') + '-' + String(now.getMinutes()).padStart(2, '0') + '-' + String(now.getSeconds()).padStart(2, '0') +
      '-' + String(now.getMilliseconds()).padStart(3, '0');
    const dest = path.join(backupDir, 'sahara-bakers-backup-' + stamp + '.json');
    fs.copyFileSync(dataFile, dest);
    // Verify the copy parses — a backup that cannot be read is useless.
    JSON.parse(fs.readFileSync(dest, 'utf8'));
    const files = fs.readdirSync(backupDir)
      .filter((f) => f.startsWith('sahara-bakers-backup-') && f.endsWith('.json'))
      .map((f) => ({ name: f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    files.slice(7).forEach((f) => { try { fs.unlinkSync(path.join(backupDir, f.name)); } catch (e) { /* ignore */ } });
  } catch (e) { /* backup failure must never stop the app closing */ }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  mainWin = win;

  win.on('close', () => { backupOnClose(); });

  // Startup-failure diagnostics (v2.2.0): log load/render failures and
  // recover once — see the diagnostics block above. did-fail-load is
  // main-frame only (sub-resource failures must not trigger anything).
  win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    logStartupError('did-fail-load', new Error('code=' + errorCode + ' desc=' + errorDescription + ' url=' + validatedURL));
    showStartupError('Sahara Bakers — ghalti', 'App ka page load nahi hua (' + errorDescription + ').\n\nLog file: ' + (errorLogPath() || '—'));
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    const reason = details && details.reason ? details.reason : 'unknown';
    const exitCode = details && typeof details.exitCode === 'number' ? details.exitCode : -1;
    logStartupError('render-process-gone', new Error('reason=' + reason + ' exitCode=' + exitCode));
    if (!reloadAttempted) {
      reloadAttempted = true;
      try { win.webContents.reload(); } catch (e) { /* ignore */ }
    } else {
      maybeGpuFallback('render-process-gone');
    }
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  // The renderer cannot call app.getPath() itself (app lives in the
  // main process), so hand it the data folder through the environment
  // before the window is created — src/db.js reads SAHARA_DATA_DIR
  // first and stores the live data in <userData>/sahara-bakers-data.json.
  process.env.SAHARA_DATA_DIR = app.getPath('userData');
  // No default application menu — the app provides its own in-app navigation.
  Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // On Windows (and Linux) quit when every window is closed.
  if (process.platform !== 'darwin') app.quit();
});
