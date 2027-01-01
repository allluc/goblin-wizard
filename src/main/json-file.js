'use strict';
// The app's data files (collection.json, invoices.json, sales.json): how they are written, and what happens when
// one can't be read. Only a missing file counts as a first run. A file that exists but can't be used is marked
// `damaged` and left exactly where it is; the first save() moves it aside under a new name before writing, so a
// damaged file is never overwritten.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Writes the whole file under a temporary name, flushes it to disk, then swaps it in, so a crash or power cut
// leaves either the old file or the new one, never half of one.
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
}

const kindOf = (v) => (Array.isArray(v) ? 'list' : v === null ? 'null' : typeof v);

class JsonFile {
  constructor(file, defaults) {
    this.file = file;
    this.data = defaults;
    this.damaged = null; // why the existing file could not be used
    this.keptAs = null;  // where save() moved that file
    let text = null;
    try {
      text = fs.readFileSync(file, 'utf8');
      const got = JSON.parse(text);
      if (kindOf(got) !== 'object') throw new Error('it does not hold the expected data');
      for (const [k, v] of Object.entries(defaults)) {
        if (v !== null && k in got && kindOf(got[k]) !== kindOf(v)) throw new Error(`"${k}" does not hold the expected data`);
      }
      Object.assign(this.data, got);
    } catch (err) {
      if (err.code === 'ENOENT') return; // first run
      // JSON.parse quotes the file in its message, which must not reach the log.
      this.damaged = err instanceof SyntaxError ? 'it is cut off or is not valid JSON' : err.message;
      if (text !== null) this.salvage(text);
    }
  }
  // For subclasses: keep what can still be read from a damaged file's text.
  salvage() {}
  save() {
    if (this.damaged) this.setAside();
    writeAtomic(this.file, JSON.stringify(this.data));
  }
  // Throws if the file can't be moved, which also stops the save that would have replaced it.
  setAside() {
    const { dir, name, ext } = path.parse(this.file);
    const to = path.join(dir, `${name}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}${ext}`);
    try { fs.renameSync(this.file, to); this.keptAs = to; }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    this.damaged = null;
  }
}

module.exports = { JsonFile, writeAtomic };
