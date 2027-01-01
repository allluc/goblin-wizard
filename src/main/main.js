'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, clipboard } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Logger, describeUrl } = require('./logger');
const { Updater } = require('./updater');
const { Store } = require('./store');
const { importFiles, exportManaboxCsv, exportByLocation } = require('./manabox');
const { fetchOrders, fetchInventory, listOrderSummaries, fetchOrderDetails, fetchPayouts, testConnection, fetchMarketPrices } = require('./manapool');
const inv = require('./invoices');
const InvoiceMath = require('../renderer/invoice-math');
const { SalesStore, normalizeSale, summarize: summarizeSales, salesCsv } = require('./sales');
const { reconcile, forScreen, mismatchesCsv } = require('./reconcile');
const { buildPullList, pullListCsv, packingListCsv, applyOrders, putBack, rememberTaken, moveCards, removeCards, renameLocations, mergesLocations } = require('./inventory');
const { fetchPrices, fetchImages, fetchCardInfo } = require('./scryfall');
const { marketPrices } = require('./prices');
const { Snapshots, diffInventories } = require('./snapshots');
const { recoveryPrompt, recover } = require('./recovery');

let store, sales, invoices, win, log, updater, snapshots, ordersCache = [], lastReconcile = null, lastUnsynced = [];

const scryfallOpts = () => ({
  fetchImpl: loggedFetch, userAgent: `GoblinWizard/${app.getVersion()}`,
  onRetry: ({ status, attempt, delayMs }) => log.warn('prices', `Scryfall HTTP ${status}, retry ${attempt} in ${delayMs} ms`),
});
const lookUpPrices = (items, onProgress) => marketPrices(items, {
  fetchMarket: (ids) => fetchMarketPrices(ids, {
    fetchImpl: loggedFetch, userAgent: `GoblinWizard/${app.getVersion()}`, onProgress,
    onRetry: ({ status, attempt, delayMs }) => log.warn('prices', `Mana Pool HTTP ${status}, retry ${attempt} in ${delayMs} ms`),
  }),
  fetchTcg: (ids) => fetchPrices(ids, { ...scryfallOpts(), onProgress }),
});

// Orders sold on Mana Pool but not applied here, newest first, as the Reconcile tab lists them.
function unsyncedForScreen(orders) {
  return orders.map((o) => ({
    id: o.id, label: o.label, customer: o.customer, createdAt: o.createdAt, status: o.status, totalCents: o.totalCents, otherItems: o.otherItems,
    copies: o.items.reduce((n, i) => n + i.qty, 0),
    items: o.items.map((i) => ({ name: i.name, setCode: i.setCode, number: i.number, finish: i.finish, condition: i.condition, qty: i.qty })),
  })).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

// Saves an automatic snapshot: kind 'import' right after each CSV upload, every other kind just before the change
// it is for (if that one cannot be saved, the change is stopped and the error reaches the UI).
function autoSnapshot(kind, reason) {
  if (!store.data.cards.length) return null;
  try {
    const m = snapshots.create(store.inventory, { kind, label: reason });
    log.info('snapshot', `automatic: ${reason} (${m.rows} rows)`);
    return m;
  } catch (err) {
    log.error('snapshot', err);
    throw new Error(`Could not save a safety snapshot first, so nothing was changed (${err.message}).`);
  }
}
const PKG = require('../../package.json');
const REPO = String(PKG.repository).replace(/^github:/, '');

// fetch wrapper: records method, path and status only (never headers, so no credentials) and timing.
const loggedFetch = (url, opts = {}) => {
  const u = new URL(url), t0 = Date.now(), what = `${opts.method || 'GET'} ${describeUrl(u)}`;
  return fetch(url, opts).then((res) => {
    (res.ok ? log.info : log.warn).call(log, 'http', `${what} -> ${res.status} (${Date.now() - t0} ms)`);
    return res;
  }, (err) => { log.error('http', `${what} failed: ${err.message}${err.cause ? ' (' + (err.cause.code || err.cause.message) + ')' : ''}`); throw err; });
};

// Every IPC call: failures are logged with their stack, then re-thrown so the UI still shows them.
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    try { return await fn(e, ...args); }
    catch (err) { log.error(channel, err); throw err; }
  });
}

function getCreds() {
  const s = store.data.settings;
  let token = s.token || '';
  if (token && s.encrypted) {
    try { token = safeStorage.decryptString(Buffer.from(token, 'base64')); } catch { token = ''; }
  }
  return { email: s.email, token };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, title: 'Goblin Wizard',
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.webContents.on('render-process-gone', (_e, d) => log.error('window', `renderer process gone: ${d.reason} (exit ${d.exitCode})`));
  win.webContents.on('did-fail-load', (_e, code, desc) => log.error('window', `failed to load UI: ${desc} (${code})`));
  win.webContents.on('unresponsive', () => log.warn('window', 'window became unresponsive'));
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

async function saveCsv(defaultName, content) {
  const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, content);
  return filePath;
}

const saveDatedCsv = (name, content) => saveCsv(`${name}-${new Date().toISOString().slice(0, 10)}.csv`, content);

// Open dialogs start in the folder used last time for the same purpose. Electron no longer leaves that to the system:
// without a defaultPath it always starts in Downloads.
async function pickPaths(purpose, options) {
  const folders = store.data.settings.folders || {};
  const r = await dialog.showOpenDialog(win, { ...options, ...(folders[purpose] ? { defaultPath: folders[purpose] } : {}) });
  if (r.canceled || !r.filePaths.length) return null;
  const used = options.properties.includes('openDirectory') ? r.filePaths[0] : path.dirname(r.filePaths[0]);
  if (used !== folders[purpose]) { store.data.settings.folders = { ...folders, [purpose]: used }; store.save(); }
  return r.filePaths;
}

const ordersForScreen = () => ordersCache.map((o) => ({ ...o, applied: store.data.appliedOrders.includes(o.id), canPutBack: !!store.data.takenByOrder[o.id] }));
const selectedOrders = (ids) => ordersCache.filter((o) => ids.includes(o.id));

process.on('uncaughtException', (err) => { log?.error('process', err); });
process.on('unhandledRejection', (err) => { log?.error('process', err instanceof Error ? err : new Error(String(err))); });

// One copy at a time: each copy keeps the inventory in memory and saves all of it, so two would overwrite each
// other's changes. Opening the app again shows the window that is already open.
const isFirstCopy = app.requestSingleInstanceLock();
if (!isFirstCopy) app.quit();
app.on('second-instance', () => {
  if (!win) return; // still starting
  if (win.isDestroyed()) return createWindow(); // macOS keeps running with no window
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
});

// Asks what to do about damaged data files. Returns false when the app should quit without touching them.
function recoverDamagedFiles() {
  const stores = { store, invoices, sales };
  for (const s of Object.values(stores)) if (s.damaged) log.error('data', `could not read ${path.basename(s.file)}: ${s.damaged}`);
  const snapshot = store.damaged ? snapshots.latest() : null;
  const ask = recoveryPrompt(stores, snapshot);
  if (!ask) return true;
  const quit = ask.actions.indexOf('quit');
  const action = ask.actions[dialog.showMessageBoxSync({ type: 'warning', title: 'Goblin Wizard', message: ask.message, detail: ask.detail, buttons: ask.buttons, defaultId: 0, cancelId: quit, noLink: true })];
  log.info('data', `damaged files: user chose "${action}"`);
  if (action === 'quit') return false;
  try { for (const f of recover(stores, snapshot, action)) log.info('data', `damaged file kept as ${path.basename(f)}`); }
  catch (err) {
    log.error('data', err);
    dialog.showErrorBox('Goblin Wizard could not recover your data', `The damaged files were not overwritten.\n\n${err.message}`);
    return false;
  }
  return true;
}

app.whenReady().then(() => {
  if (!isFirstCopy) return;
  store = new Store(app.getPath('userData'));
  sales = new SalesStore(app.getPath('userData'));
  invoices = new inv.InvoiceStore(app.getPath('userData'));
  log = new Logger({
    dir: path.join(app.getPath('userData'), 'logs'),
    meta: () => ({
      App: `Goblin Wizard ${app.getVersion()}`,
      Electron: `${process.versions.electron} (Chrome ${process.versions.chrome}, Node ${process.versions.node})`,
      System: `${process.platform} ${process.arch}, ${os.type()} ${os.release()}`,
      Locale: app.getLocale(),
      Install: `${app.isPackaged ? 'installed' : 'development'}${process.env.PORTABLE_EXECUTABLE_FILE ? ' (portable)' : ''}`,
      Inventory: `${store.data.cards.length} rows, ${new Set(store.data.cards.map((c) => c.binder)).size} locations`,
      Orders: `${ordersCache.length} loaded, ${store.data.appliedOrders.length} applied`,
      'Mana Pool': `${store.data.settings.token ? 'token saved' : 'no token'}${store.data.settings.encrypted ? ' (encrypted)' : ''}`,
    }),
  });
  log.info('app', `started v${app.getVersion()} on ${process.platform} ${process.arch}`);

  // ---- point-in-time inventory snapshots (sidebar → Snapshots)
  snapshots = new Snapshots(path.join(app.getPath('userData'), 'snapshots'));
  if (!recoverDamagedFiles()) { app.quit(); return; }
  handle('snapshots:list', () => snapshots.list());
  handle('snapshots:create', (_e, label) => {
    if (!store.data.cards.length) throw new Error('Your inventory is empty, so there is nothing to snapshot yet.');
    const m = snapshots.create(store.inventory, { kind: 'manual', label });
    log.info('snapshot', `saved "${m.label}" (${m.rows} rows)`);
    return snapshots.list();
  });
  // What replacing the current inventory with this snapshot would change.
  handle('snapshots:diff', (_e, id) => { const snap = snapshots.get(id); return { meta: snap.meta, diff: diffInventories(store.data.cards, snap.cards) }; });
  // Replaces the current inventory (and which orders count as already removed) with the snapshot's.
  // The current inventory is saved first as a 'restore' snapshot, so the replace can be undone.
  handle('snapshots:restore', (_e, id) => {
    const snap = snapshots.get(id);
    const diff = diffInventories(store.data.cards, snap.cards);
    const undo = autoSnapshot('restore', snap.meta.kind === 'restore' ? 'Before undoing a restore' : `Before restoring "${snap.meta.label}"`);
    store.inventory = snap; store.save();
    log.info('snapshot', `restored "${snap.meta.label}" from ${snap.meta.createdAt}: ${diff.added.total} added, ${diff.removed.total} removed, ${diff.changed.total} changed`);
    return { cards: store.data.cards, snapshots: snapshots.list(), orders: ordersForScreen(), restored: snap.meta, diff, undoId: undo ? undo.id : null };
  });
  handle('snapshots:delete', (_e, id) => { snapshots.remove(id); log.info('snapshot', `deleted ${id}`); return snapshots.list(); });
  handle('snapshots:openFolder', () => { fs.mkdirSync(snapshots.dir, { recursive: true }); return shell.openPath(snapshots.dir); });

  handle('cards:list', () => store.data.cards);

  // Picture URLs for any cards by Scryfall id (Orders tab hover): from the inventory when it has them, else asked
  // from Scryfall once and remembered in imageCache (kept to the newest 5,000).
  handle('cards:images', async (_e, ids) => {
    const want = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))].slice(0, 2000);
    const cache = store.data.imageCache || (store.data.imageCache = {}), out = {};
    for (const c of store.data.cards) if (Array.isArray(c.images) && want.includes(c.scryfallId)) out[c.scryfallId] = c.images;
    for (const id of want) if (!out[id] && Array.isArray(cache[id])) out[id] = cache[id];
    const missing = want.filter((id) => !out[id]);
    if (missing.length) {
      const got = await fetchImages(missing, { fetchImpl: loggedFetch, userAgent: `GoblinWizard/${app.getVersion()}` });
      for (const id of missing) { out[id] = got[id] || []; if (got[id]) cache[id] = got[id]; }
      const keys = Object.keys(cache);
      if (keys.length > 5000) for (const k of keys.slice(0, keys.length - 5000)) delete cache[k];
      store.save();
      log.info('images', `looked up ${missing.length} card picture(s) on Scryfall, ${Object.keys(got).length} found`);
    }
    return out;
  });

  // Each card's Location comes from the CSV's "Binder Name" column (the file name is used
  // only for rows where that column is blank), so one file can hold several locations.
  // Re-importing replaces just the locations that appear in the files; several files for one location are combined.
  // `paths` comes from drag-and-drop; without it we show the file picker.
  handle('cards:importLocations', async (_e, paths) => {
    let filePaths = (paths || []).filter((p) => /\.csv$/i.test(p));
    if (!filePaths.length) {
      filePaths = await pickPaths('import', { filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile', 'multiSelections'] });
      if (!filePaths) return null;
    }
    const names = filePaths.map((p) => path.basename(p)).join(', ');
    const { cards, results } = importFiles(store.data.cards, filePaths.map((fp) => {
      try { return { name: path.basename(fp), text: fs.readFileSync(fp, 'utf8') }; }
      catch (err) { return { name: path.basename(fp), error: err.message }; }
    }));
    for (const r of results) {
      if (r.error) log.error('import', `could not import "${r.location}": ${r.error}`);
      else log.info('import', `location "${r.location}" from ${r.files.map((f) => `"${f}"`).join(', ')}: ${r.rows} rows`);
    }
    if (results.some((r) => !r.error)) {
      autoSnapshot('edit', `Before uploading ${names}`.slice(0, 100));
      store.data.cards = cards; store.save();
    }
    // Snapshot of the inventory as uploaded (the newest 5 uploads are kept). The upload has already been saved,
    // so a snapshot failure is reported as a warning rather than undoing it.
    let snapshotWarning = null;
    if (results.some((r) => !r.error)) {
      try { autoSnapshot('import', `Uploaded ${names}`.slice(0, 100)); }
      catch (err) { snapshotWarning = err.message.replace(/, so nothing was changed/, ''); }
    }
    return { results, cards: store.data.cards, snapshotWarning };
  });

  // ids: export only those rows (selection or the current view); label names the file, e.g. the location or set.
  handle('cards:exportManabox', (_e, ids, label) => {
    const want = Array.isArray(ids) ? new Set(ids) : null;
    const rows = want ? store.data.cards.filter((c) => want.has(c.id)) : store.data.cards;
    const safe = String(label || '').replace(/[^\w .()-]+/g, '_').trim().slice(0, 60);
    log.info('export', `ManaBox CSV: ${rows.length} row(s)${want ? ' (subset)' : ' (everything)'}`);
    return saveCsv(`manabox-${safe || 'collection'}.csv`, exportManaboxCsv(rows));
  });

  // One CSV per Location, written into a new dated folder inside the folder the user picks,
  // so an earlier export is never overwritten. ids: only those rows (the current view or a selection).
  handle('cards:exportByLocation', async (_e, ids) => {
    const want = Array.isArray(ids) ? new Set(ids) : null;
    const files = exportByLocation(want ? store.data.cards.filter((c) => want.has(c.id)) : store.data.cards);
    if (!files.length) throw new Error('There are no cards to export.');
    const picked = await pickPaths('export', { title: 'Choose where to save the ManaBox files', buttonLabel: 'Save here', properties: ['openDirectory', 'createDirectory'] });
    if (!picked) return null;
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}${p2(d.getMinutes())}`;
    let dir = path.join(picked[0], `ManaBox export ${stamp}`);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(picked[0], `ManaBox export ${stamp} (${n})`);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(dir, f.fileName), f.csv);
    log.info('export', `ManaBox CSVs by location: ${files.length} file(s), ${files.reduce((n, f) => n + f.rows, 0)} row(s)${want ? ' (subset)' : ''}`);
    return { dir, files: files.map(({ location, fileName, rows, copies }) => ({ location, fileName, rows, copies })) };
  });
  handle('cards:showFolder', (_e, dir) => shell.openPath(dir));

  handle('cards:setQty', (_e, id, qty) => {
    const c = store.data.cards.find((x) => x.id === id);
    if (c) { c.qty = Math.max(0, Math.floor(Number(qty) || 0)); store.save(); }
    return store.data.cards;
  });

  const rowsIn = (ids) => { const want = new Set(ids); return store.data.cards.filter((c) => want.has(c.id)).length; };
  handle('cards:move', (_e, ids, location) => {
    const dest = String(location || '').trim(), rows = rowsIn(ids);
    if (dest && rows) autoSnapshot('edit', `Before moving ${rows} row(s) to ${dest}`.slice(0, 100));
    const r = moveCards(store.data.cards, ids, location);
    store.data.cards = r.cards; store.save();
    log.info('inventory', `moved ${r.moved} card(s) (${ids.length} rows) to "${String(location).trim()}"`);
    return store.data.cards;
  });
  // Rename a location, or merge several into one. A merge can combine rows, so a snapshot is saved first.
  handle('locations:rename', (_e, names, to) => {
    const from = Array.isArray(names) ? names.map(String) : [], dest = String(to || '').trim();
    if (mergesLocations(store.data.cards, from, dest)) autoSnapshot('edit', `Before merging ${from.join(', ')} into ${dest}`.slice(0, 100));
    const r = renameLocations(store.data.cards, from, dest);
    store.data.cards = r.cards; store.save();
    log.info('inventory', `locations ${from.map((f) => `"${f}"`).join(', ')} -> "${dest}": ${r.moved} card(s) in ${r.rows} row(s)`);
    return { cards: store.data.cards, snapshots: snapshots.list() };
  });
  handle('cards:remove', (_e, ids) => {
    const rows = rowsIn(ids);
    if (rows) autoSnapshot('edit', `Before deleting ${rows} row(s)`);
    const r = removeCards(store.data.cards, ids);
    store.data.cards = r.cards; store.save();
    log.info('inventory', `deleted ${r.removed} row(s)`);
    return store.data.cards;
  });

  handle('cards:refreshPrices', async () => {
    // Mana Pool updates its market prices about hourly, so cards priced in the last hour are skipped: fewer requests,
    // and a second click doesn't hammer the API. Cards priced before prices came from Mana Pool have no priceSource.
    const fresh = Date.now() - 60 * 60 * 1000;
    const stale = store.data.cards.filter((c) => !c.priceSource || !(c.priceUpdated && Date.parse(c.priceUpdated) > fresh));
    log.info('prices', `refresh started: ${stale.length} of ${store.data.cards.length} row(s) need prices`);
    const progress = (done, total) => { if (win && !win.isDestroyed()) win.webContents.send('prices:progress', { done, total }); };
    let { prices: got, error } = await lookUpPrices(stale, progress);
    const now = new Date().toISOString();
    let updated = 0;
    stale.forEach((c, i) => { if (got[i]) { c.price = got[i].price; c.priceSource = got[i].source; c.priceUpdated = now; updated++; } });
    // Showcase/borderless and the hover picture still come from Scryfall, once per card.
    const info = error ? [] : store.data.cards.filter((c) => c.scryfallId && (!Array.isArray(c.treatment) || !Array.isArray(c.images)));
    if (info.length) {
      let sf;
      try { sf = await fetchPrices(info.map((c) => c.scryfallId), { ...scryfallOpts(), onProgress: progress }); }
      catch (err) { error = err; sf = err.partial || {}; }
      for (const c of info) { const p = sf[c.scryfallId]; if (p) { c.treatment = p.treatment; c.images = p.images; } }
    }
    store.save(); // whatever did arrive is kept, even when a service failed partway
    if (error && !updated) throw error;
    if (error) log.error('prices', error);
    const by = stale.reduce((n, c, i) => { const s = got[i] ? got[i].source || 'none' : 'unknown'; n[s] = (n[s] || 0) + 1; return n; }, {});
    log.info('prices', `refresh ${error ? 'stopped early' : 'done'}: ${JSON.stringify(by)}`);
    return { cards: store.data.cards, updated, warning: error ? error.message : null };
  });

  handle('settings:get', () => ({ email: store.data.settings.email, hasToken: !!store.data.settings.token, encrypted: safeStorage.isEncryptionAvailable(), autoUpdate: store.data.settings.autoUpdate !== false, version: app.getVersion() }));
  handle('settings:setAutoUpdate', (_e, on) => { store.data.settings.autoUpdate = !!on; store.save(); log.info('settings', `check for updates on start: ${!!on}`); return !!on; });
  handle('settings:set', (_e, { email, token }) => {
    const s = store.data.settings;
    s.email = (email || '').trim();
    if (token) {
      if (safeStorage.isEncryptionAvailable()) { s.token = safeStorage.encryptString(token).toString('base64'); s.encrypted = true; }
      else { s.token = token; s.encrypted = false; }
    }
    store.save();
    log.info('settings', 'Mana Pool settings saved');
    return true;
  });

  handle('settings:clearToken', () => { store.data.settings.token = ''; store.save(); log.info('settings', 'token removed'); return true; });
  handle('settings:test', async () => {
    await testConnection({ ...getCreds(), fetchImpl: loggedFetch });
    log.info('settings', 'connection test passed');
    return true;
  });

  handle('orders:fetch', async (_e, since, needsShipping) => {
    ordersCache = await fetchOrders({ ...getCreds(), since, needsShipping, fetchImpl: loggedFetch });
    log.info('orders', `fetched ${ordersCache.length} orders`);
    return ordersForScreen();
  });

  handle('orders:pullList', (_e, ids) => buildPullList(selectedOrders(ids), store.data.cards));

  handle('orders:exportPullList', (_e, ids) =>
    saveDatedCsv('pull-list', pullListCsv(buildPullList(selectedOrders(ids), store.data.cards))));

  handle('orders:exportPackingList', (_e, ids) =>
    saveDatedCsv('packing-list', packingListCsv(buildPullList(selectedOrders(ids), store.data.cards))));

  handle('orders:apply', (_e, ids) => {
    const orders = selectedOrders(ids.filter((id) => !store.data.appliedOrders.includes(id)));
    if (orders.length) autoSnapshot('orders', `Before removing ${orders.length} order(s)`);
    const { unmatched, taken } = applyOrders(orders, store.data.cards);
    store.data.takenByOrder = rememberTaken(store.data.takenByOrder, orders, taken);
    store.data.appliedOrders.push(...orders.map((o) => o.id));
    store.save();
    log.info('orders', `applied ${orders.length} order(s) to inventory, ${unmatched.length} item(s) not matched`);
    for (const u of unmatched) log.warn('orders', `no stock for ${u.name} (${u.setCode} ${u.number}) x${u.missing} in order ${u.order}`);
    return { applied: orders.length, unmatched, cards: store.data.cards };
  });
  // Orders whose cards can be put back, newest first. Orders removed before v0.17 have no record of where their cards came from.
  const takenForScreen = () => Object.entries(store.data.takenByOrder).map(([id, t]) => ({
    id, label: t.label, at: t.at, cards: t.cards.map((c) => ({ qty: c.qty, name: c.card.name, setCode: c.card.setCode, number: c.card.number, finish: c.card.finish, condition: c.card.condition, location: c.card.binder })),
  })).sort((a, b) => b.at.localeCompare(a.at));
  handle('orders:removed', () => takenForScreen());
  // Puts one order's cards back (it was cancelled, or refunded before it shipped). The order then counts as not removed.
  handle('orders:putBack', (_e, id) => {
    const t = store.data.takenByOrder[id];
    if (!t) throw new Error('There is no record of which cards this order took, or they were already put back.');
    autoSnapshot('orders', `Before putting back order ${t.label}`);
    const back = putBack(store.data.cards, t.cards);
    store.data.appliedOrders = store.data.appliedOrders.filter((x) => x !== id);
    delete store.data.takenByOrder[id];
    store.save();
    log.info('orders', `put back order ${t.label}: ${back.reduce((n, b) => n + b.qty, 0)} card(s)`);
    return { cards: store.data.cards, removed: takenForScreen(), back: back.map(({ row, qty }) => ({ qty, name: row.name, setCode: row.setCode, number: row.number, finish: row.finish, condition: row.condition, location: row.binder })) };
  });

  // ---- sales history (Sales tab). Order details are fetched once and kept; later syncs only fetch new orders,
  // refresh statuses (refunds) from the order list, and re-read payouts.
  let salesSyncing = false;
  handle('sales:summary', (_e, range) => summarizeSales(sales.data, { range }));
  handle('sales:export', (_e, range) => saveDatedCsv(`mana-pool-sales-${range}`, salesCsv(sales.data, { range })));
  handle('sales:sync', async () => {
    if (salesSyncing) throw new Error('A sales sync is already running.');
    salesSyncing = true;
    const progress = (step) => { if (win && !win.isDestroyed()) win.webContents.send('sales:progress', { step }); };
    try {
      const creds = { ...getCreds(), fetchImpl: loggedFetch };
      progress('Listing your Mana Pool orders…');
      const summaries = await listOrderSummaries(creds);
      const known = sales.data.orders;
      let statusChanges = 0;
      for (const o of summaries) {
        const k = known[String(o.id)], st = o.latest_fulfillment_status || 'needs shipping';
        if (k && k.status !== st) { k.status = st; statusChanges++; }
      }
      const fresh = summaries.map((o) => String(o.id)).filter((id) => !known[id]);
      for (let i = 0; i < fresh.length; i += 40) { // saved every 40 orders, so an interrupted first sync keeps its progress
        const details = await fetchOrderDetails({ ...creds, ids: fresh.slice(i, i + 40), onEach: (n) => progress(`Reading new orders… ${(i + n).toLocaleString()} of ${fresh.length.toLocaleString()}`) });
        for (const d of details) if (d) { const n = normalizeSale(d); known[n.id] = n; }
        sales.save();
      }
      progress('Reading payouts…');
      sales.data.payouts = await fetchPayouts(creds);
      const need = new Set();
      for (const o of Object.values(known)) for (const it of o.items) if (it.scryfallId && !Array.isArray((sales.data.cardInfo[it.scryfallId] || {}).treatment)) need.add(it.scryfallId);
      if (need.size) {
        const info = await fetchCardInfo([...need], {
          fetchImpl: loggedFetch, userAgent: `GoblinWizard/${app.getVersion()}`,
          onProgress: (done, total) => progress(`Looking up card types and colors on Scryfall… ${done.toLocaleString()} of ${total.toLocaleString()}`),
          onRetry: ({ status, attempt, delayMs }) => log.warn('sales', `Scryfall HTTP ${status}, retry ${attempt} in ${delayMs} ms`),
        });
        Object.assign(sales.data.cardInfo, info);
      }
      sales.data.syncedAt = new Date().toISOString();
      sales.save();
      log.info('sales', `sync: ${summaries.length} orders listed, ${fresh.length} new, ${statusChanges} status change(s), ${sales.data.payouts.length} payouts, ${need.size} card(s) looked up`);
      return { newOrders: fresh.length, statusChanges, totalOrders: Object.keys(known).length };
    } finally { salesSyncing = false; }
  });

  // ---- invoices for in-person sales (Invoices tab)
  const invSettings = () => inv.settingsOf(store.data.settings.invoice);
  const stockFor = (i) => Object.fromEntries(i.lines.map((l) => { const r = inv.findRow(store.data.cards, l); return [l.lineId, r ? r.qty : null]; }));
  const invView = (i) => ({ invoice: i, stock: stockFor(i), settings: invSettings() });
  const cardsById = (ids) => { const want = new Set(ids); return store.data.cards.filter((c) => want.has(c.id) && c.qty > 0); };
  handle('invoices:list', () => invoices.data.invoices.map((i) => ({
    id: i.id, number: i.number, status: i.status, createdAt: i.createdAt, finalizedAt: i.finalizedAt || null, buyer: i.buyer.name,
    lines: i.lines.length, total: i.totals ? i.totals.total : InvoiceMath.compute(i, invSettings().taxRate).total,
  })).sort((a, b) => (b.finalizedAt || b.createdAt).localeCompare(a.finalizedAt || a.createdAt)));
  handle('invoices:get', (_e, id) => invView(invoices.get(id)));
  handle('invoices:create', (_e, cardIds) => {
    const list = cardsById(cardIds || []);
    if (!list.length) throw new Error('Select the cards to sell in the Inventory first.');
    const d = inv.newDraft(list); invoices.data.invoices.push(d); invoices.save();
    log.info('invoice', `draft created with ${list.length} card(s)`);
    return invView(d);
  });
  handle('invoices:addCards', (_e, id, cardIds) => {
    const d = invoices.get(id);
    if (d.status !== 'draft') throw new Error('Cards can only be added to a draft.');
    const added = inv.addCards(d, cardsById(cardIds || [])); invoices.save();
    return { ...invView(d), added };
  });
  handle('invoices:save', (_e, id, changes) => { const d = inv.applyEdit(invoices.get(id), changes || {}); invoices.save(); return invView(d); });
  handle('invoices:delete', (_e, id) => {
    const d = invoices.get(id);
    if (d.status === 'final') throw new Error('Void a finished invoice instead of deleting it, so its cards go back and your tax records stay right.');
    invoices.data.invoices = invoices.data.invoices.filter((x) => x.id !== id); invoices.save();
    return true;
  });
  handle('invoices:finalize', (_e, id) => {
    const d = invoices.get(id);
    autoSnapshot('invoice', `Before finishing an invoice (${d.lines.length} card line${d.lines.length === 1 ? '' : 's'})`);
    inv.finalize(invoices, d, store.data.cards, invSettings()); // changes nothing if it throws
    store.save(); invoices.save();
    log.info('invoice', `${d.number} finished: ${d.totals.cards} card(s), total ${d.totals.total} cents incl. ${d.totals.tax} tax`);
    return { ...invView(d), cards: store.data.cards };
  });
  handle('invoices:void', (_e, id) => {
    const d = invoices.get(id);
    autoSnapshot('invoice', `Before voiding ${d.number}`);
    const n = inv.voidInvoice(d, store.data.cards);
    store.save(); invoices.save();
    log.info('invoice', `${d.number} voided, ${n} card(s) put back`);
    return { ...invView(d), cards: store.data.cards, restored: n };
  });
  handle('invoices:refreshMarket', async (_e, id) => {
    const d = invoices.get(id);
    if (d.status !== 'draft') throw new Error('Only a draft’s market prices can be refreshed.');
    const { prices: got, error } = await lookUpPrices(d.lines);
    let n = 0;
    d.lines.forEach((l, i) => {
      if (!got[i]) return;
      l.marketCents = got[i].price != null ? Math.round(got[i].price * 100) : null; n++;
      const row = inv.findRow(store.data.cards, l);
      if (row) { row.price = got[i].price; row.priceSource = got[i].source; row.priceUpdated = new Date().toISOString(); }
    });
    invoices.save(); store.save();
    if (error && !n) throw error;
    if (error) log.error('prices', error);
    return { ...invView(d), updated: n, cards: store.data.cards, warning: error ? error.message : null };
  });
  async function invoicePdf(i) {
    const tmp = path.join(app.getPath('temp'), `gw-invoice-${crypto.randomBytes(6).toString('hex')}.html`);
    fs.writeFileSync(tmp, inv.invoiceHtml(i, invSettings()));
    const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
    try { await w.loadFile(tmp); return await w.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }); }
    finally { w.destroy(); fs.rm(tmp, () => {}); }
  }
  const pdfName = (i) => `${i.number || 'Draft invoice'}${i.buyer.name ? ' - ' + i.buyer.name.replace(/[\\/:*?"<>|]/g, '') : ''}.pdf`;
  handle('invoices:previewPdf', async (_e, id) => {
    const i = invoices.get(id), pdf = await invoicePdf(i);
    const file = path.join(app.getPath('temp'), `${pdfName(i).replace(/\.pdf$/, '')} (preview ${Date.now()}).pdf`);
    fs.writeFileSync(file, pdf); await shell.openPath(file);
    return file;
  });
  handle('invoices:savePdf', async (_e, id) => {
    const i = invoices.get(id);
    const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: pdfName(i), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, await invoicePdf(i));
    log.info('invoice', `saved PDF of ${i.number || 'a draft'}`);
    return filePath;
  });
  handle('invoices:showFile', (_e, file) => shell.showItemInFolder(file));
  handle('invoices:taxSummary', (_e, period) => inv.taxSummary(invoices.data.invoices, period));
  handle('invoices:exportTax', (_e, period) => saveDatedCsv(`sales-tax-by-${period === 'quarter' ? 'quarter' : 'month'}`, inv.taxCsv(inv.taxSummary(invoices.data.invoices, period))));
  handle('invoices:settings', () => invSettings());
  handle('invoices:setSettings', (_e, s = {}) => {
    const rate = inv.parseTaxRate(s.taxRate);
    store.data.settings.invoice = { sellerName: String(s.sellerName || '').slice(0, 120), sellerContact: String(s.sellerContact || '').slice(0, 400),
      taxRate: Math.round(rate * 1000) / 1000, taxLabel: String(s.taxLabel || 'Sales tax').slice(0, 60), footer: String(s.footer || '').slice(0, 200) };
    store.save(); log.info('settings', `invoice settings saved (tax ${rate}%)`);
    return invSettings();
  });

  // ---- reconcile with Mana Pool (read only on both sides)
  const reconcileSettings = () => {
    const r = store.data.settings.reconcile || {};
    return { locations: Array.isArray(r.locations) ? r.locations : null, days: [7, 30, 90].includes(r.days) ? r.days : 30 };
  };
  handle('reconcile:settings', () => reconcileSettings());
  handle('reconcile:run', async (_e, opts = {}) => {
    const locations = Array.isArray(opts.locations) && opts.locations.length ? opts.locations.map(String) : null;
    const days = [7, 30, 90].includes(opts.days) ? opts.days : 30;
    store.data.settings.reconcile = { locations, days }; store.save();
    const progress = (p) => { if (win && !win.isDestroyed()) win.webContents.send('reconcile:progress', p); };
    const creds = { ...getCreds(), fetchImpl: loggedFetch };
    progress({ step: 'Reading your Mana Pool listings…' });
    const listings = await fetchInventory({ ...creds, onPage: (n, total) => progress({ step: `Reading your Mana Pool listings… ${n.toLocaleString()}${total ? ' of ' + total.toLocaleString() : ''}` }) });
    progress({ step: `Looking for orders from the last ${days} days that are not applied here yet…` });
    const applied = new Set(store.data.appliedOrders);
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const unsynced = await fetchOrders({ ...creds, since, only: (o) => !applied.has(String(o.id)) && o.latest_fulfillment_status !== 'refunded' });
    lastReconcile = reconcile({ cards: store.data.cards, listings, unsyncedOrders: unsynced, locations });
    lastUnsynced = unsynced;
    const g = lastReconcile.groups;
    log.info('reconcile', `${listings.length} listings, ${unsynced.length} unsynced orders, scope ${locations ? locations.length + ' location(s)' : 'all'}: ` +
      `over ${g.over.length}, missing ${g.missing.length}, under ${g.under.length}, explained ${g.explained.length}, price flags ${g.prices.length}`);
    return { ...forScreen(lastReconcile, Infinity), days, unsyncedOrders: unsyncedForScreen(unsynced) };
  });
  // The last check's unsynced orders become the Orders tab's list, so they can be picked and applied there as usual.
  handle('reconcile:openOrders', () => {
    ordersCache = lastUnsynced;
    return ordersForScreen();
  });
  handle('reconcile:export', () => {
    if (!lastReconcile) throw new Error('Run a check first.');
    return saveDatedCsv('mana-pool-reconcile', mismatchesCsv(lastReconcile));
  });

  // ---- updates. Installed Windows/AppImage builds update themselves; portable and dev builds only get a notice + download link.
  const canAuto = app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE && !process.env.GW_UPDATE_API &&
    (process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE));
  updater = new Updater({
    currentVersion: app.getVersion(), repo: REPO, log, canAuto, apiBase: process.env.GW_UPDATE_API || 'https://api.github.com', // env override: test hook
    autoUpdater: canAuto ? require('electron-updater').autoUpdater : null,
  });
  updater.on('state', (s) => { if (win && !win.isDestroyed()) win.webContents.send('update:state', s); });
  handle('update:state', () => updater.state);
  handle('update:check', () => updater.check());
  handle('update:download', () => updater.download());
  handle('update:install', () => updater.install());
  handle('update:openPage', () => {
    const url = updater.state.url || `https://github.com/${REPO}/releases/latest`;
    if (!/^https:\/\/github\.com\//.test(url) && !process.env.GW_UPDATE_API) throw new Error('Refusing to open an unexpected link.');
    return shell.openExternal(url);
  });
  if (store.data.settings.autoUpdate !== false && (app.isPackaged || process.env.GW_UPDATE_API)) setTimeout(() => updater.check(), 4000);

  // ---- diagnostics log (top-right "Log" button)
  handle('log:status', () => ({ errors: log.errorCount }));
  handle('log:recent', () => log.recent.slice(-40));
  handle('log:renderer', (_e, level, msg) => { log.write(level === 'error' ? 'error' : 'warn', 'ui', String(msg).slice(0, 2000)); return log.errorCount; });
  handle('log:save', async () => {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: `goblin-wizard-log-${stamp}.txt`, filters: [{ name: 'Text', extensions: ['txt', 'log'] }] });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, log.exportText());
    log.info('log', 'log exported');
    return filePath;
  });
  handle('log:openFolder', () => shell.openPath(log.dir));
  handle('log:copy', async () => { await clipboard.writeText(log.exportText()); log.info('log', 'report copied to clipboard'); return true; });
  // Opens a pre-filled GitHub issue in the browser. Only version info and the last few (already redacted) errors go in the URL.
  handle('log:report', () => {
    const errs = log.recent.filter((r) => r.level === 'error').slice(-5).map((r) => `- ${r.t.slice(11, 19)} [${r.scope}] ${r.msg}`.slice(0, 300));
    const body = ['**What were you doing when it went wrong?**', '', '', '**Environment**', `- Goblin Wizard ${app.getVersion()}`, `- ${process.platform} ${process.arch}, ${os.release()}`, '',
      '**Recent errors**', ...(errs.length ? errs : ['(none recorded)']), '', '**Please attach the log file** (Log, then Download log) by dragging it into this box.'].join('\n');
    const url = `https://github.com/${REPO}/issues/new?title=${encodeURIComponent('Bug: ')}&body=${encodeURIComponent(body)}`;
    log.info('log', 'opened problem report page');
    return shell.openExternal(url);
  });

  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
