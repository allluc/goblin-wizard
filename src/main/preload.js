'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('api', {
  listCards: call('cards:list'),
  importManabox: call('cards:importManabox'),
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
  exportPullList: call('orders:exportPullList'),
  applyOrders: call('orders:apply'),
});
