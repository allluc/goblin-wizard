'use strict';
const path = require('node:path');
const { JsonFile } = require('./json-file');

class Store extends JsonFile {
  constructor(dir) {
    super(path.join(dir, 'collection.json'), { cards: [], appliedOrders: [], settings: { email: '', token: '', encrypted: false } });
  }
}
module.exports = { Store };
