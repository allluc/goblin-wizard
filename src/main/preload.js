'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('api', {
  logStatus: call('log:status'),
  logRecent: call('log:recent'),
  logRenderer: call('log:renderer'),
  saveLog: call('log:save'),
  openLogFolder: call('log:openFolder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  listCards: call('cards:list'),
  importLocations: call('cards:importLocations'),
  exportManabox: call('cards:exportManabox'),
  setQty: call('cards:setQty'),
  refreshPrices: call('cards:refreshPrices'),
  onPriceProgress: (cb) => ipcRenderer.on('prices:progress', (_e, p) => cb(p)),
  getSettings: call('settings:get'),
  setSettings: call('settings:set'),
  clearToken: call('settings:clearToken'),
  testSettings: call('settings:test'),
  fetchOrders: call('orders:fetch'),
  pullList: call('orders:pullList'),
  exportPackingList: call('orders:exportPackingList'),
  exportPullList: call('orders:exportPullList'),
  applyOrders: call('orders:apply'),
});
