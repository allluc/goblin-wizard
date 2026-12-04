'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Store } = require('./store');
const { importManaboxCsv, exportManaboxCsv, cardKey } = require('./manabox');
const { fetchOrders, testConnection } = require('./manapool');
const { buildPullList, pullListCsv, packingListCsv, applyOrders } = require('./inventory');
const { fetchPrices } = require('./scryfall');

let store, win, ordersCache = [];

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
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

async function saveCsv(defaultName, content) {
  const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, content);
  return filePath;
}

const selectedOrders = (ids) => ordersCache.filter((o) => ids.includes(o.id));

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));

  ipcMain.handle('cards:list', () => store.data.cards);

  // Imports only: each CSV's filename is stored as the Location of every card in it.
  // Re-importing a file replaces just that location.
  // `paths` comes from drag-and-drop; without it we show the file picker.
  ipcMain.handle('cards:importLocations', async (_e, paths) => {
    let filePaths = (paths || []).filter((p) => /\.csv$/i.test(p));
    if (!filePaths.length) {
      const r = await dialog.showOpenDialog(win, { filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile', 'multiSelections'] });
      if (r.canceled || !r.filePaths.length) return null;
      filePaths = r.filePaths;
    }
    const results = [];
    for (const fp of filePaths) {
      const location = path.basename(fp, path.extname(fp));
      try {
        const incoming = importManaboxCsv(fs.readFileSync(fp, 'utf8'), { location });
        store.data.cards = store.data.cards.filter((c) => c.binder !== location).concat(incoming);
        results.push({ location, rows: incoming.length, copies: incoming.reduce((n, c) => n + c.qty, 0) });
      } catch (err) { results.push({ location, error: err.message }); }
    }
    store.save();
    return { results, cards: store.data.cards };
  });

  ipcMain.handle('cards:exportManabox', () => saveCsv('manabox-collection.csv', exportManaboxCsv(store.data.cards)));

  ipcMain.handle('cards:setQty', (_e, id, qty) => {
    const c = store.data.cards.find((x) => x.id === id);
    if (c) { c.qty = Math.max(0, Math.floor(Number(qty) || 0)); store.save(); }
    return store.data.cards;
  });

  ipcMain.handle('cards:refreshPrices', async () => {
    const prices = await fetchPrices(store.data.cards.map((c) => c.scryfallId), {
      onProgress: (done, total) => win.webContents.send('prices:progress', { done, total }),
    });
    const now = new Date().toISOString();
    for (const c of store.data.cards) {
      const p = prices[c.scryfallId];
      if (p) { c.price = p[c.finish] ?? p.normal ?? null; c.priceUpdated = now; }
    }
    store.save();
    return store.data.cards;
  });

  ipcMain.handle('settings:get', () => ({ email: store.data.settings.email, hasToken: !!store.data.settings.token, encrypted: safeStorage.isEncryptionAvailable() }));
  ipcMain.handle('settings:set', (_e, { email, token }) => {
    const s = store.data.settings;
    s.email = (email || '').trim();
    if (token) {
      if (safeStorage.isEncryptionAvailable()) { s.token = safeStorage.encryptString(token).toString('base64'); s.encrypted = true; }
      else { s.token = token; s.encrypted = false; }
    }
    store.save();
    return true;
  });

  ipcMain.handle('settings:clearToken', () => { store.data.settings.token = ''; store.save(); return true; });
  ipcMain.handle('settings:test', async () => {
    return testConnection(getCreds());
  });

  ipcMain.handle('orders:fetch', async (_e, since, needsShipping) => {
    ordersCache = await fetchOrders({ ...getCreds(), since, needsShipping });
    return ordersCache.map((o) => ({ ...o, applied: store.data.appliedOrders.includes(o.id) }));
  });

  ipcMain.handle('orders:pullList', (_e, ids) => buildPullList(selectedOrders(ids), store.data.cards));

  ipcMain.handle('orders:exportPullList', (_e, ids) =>
    saveCsv(`pull-list-${new Date().toISOString().slice(0, 10)}.csv`, pullListCsv(buildPullList(selectedOrders(ids), store.data.cards))));

  ipcMain.handle('orders:exportPackingList', (_e, ids) =>
    saveCsv(`packing-list-${new Date().toISOString().slice(0, 10)}.csv`, packingListCsv(buildPullList(selectedOrders(ids), store.data.cards))));

  ipcMain.handle('orders:apply', (_e, ids) => {
    const orders = selectedOrders(ids.filter((id) => !store.data.appliedOrders.includes(id)));
    const { unmatched } = applyOrders(orders, store.data.cards);
    store.data.appliedOrders.push(...orders.map((o) => o.id));
    store.save();
    return { applied: orders.length, unmatched, cards: store.data.cards };
  });

  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
