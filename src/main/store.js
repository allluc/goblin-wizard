'use strict';
const fs = require('node:fs');
const path = require('node:path');

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'collection.json');
    this.data = { cards: [], appliedOrders: [], settings: { email: '', token: '', encrypted: false } };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { /* first run */ }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
module.exports = { Store };
