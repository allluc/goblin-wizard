'use strict';
const path = require('node:path');
const { JsonFile } = require('./json-file');

// takenByOrder: { [orderId]: { label, at, cards } }, what each applied order took out (see inventory.js).
class Store extends JsonFile {
  constructor(dir) {
    super(path.join(dir, 'collection.json'), { cards: [], appliedOrders: [], takenByOrder: {}, settings: { email: '', token: '', encrypted: false } });
  }
  // The part of the data a snapshot holds: the cards, and which orders have been taken out of them.
  get inventory() { const { cards, appliedOrders, takenByOrder } = this.data; return { cards, appliedOrders, takenByOrder }; }
  set inventory({ cards, appliedOrders, takenByOrder = {} }) { Object.assign(this.data, { cards, appliedOrders, takenByOrder }); }
}
module.exports = { Store };
