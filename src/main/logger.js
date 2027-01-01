'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Anything that looks like a secret is removed before it is written or exported.
const SECRET_KEY = /token|authorization|password|secret|email|api[-_]?key/i;
const PATTERNS = [
  [/mpat_[A-Za-z0-9_\-]+/g, '[token]'],
  [/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, '[email]'],
  [/(bearer|token)\s+[A-Za-z0-9._\-]{12,}/gi, '$1 [token]'],
];
function redactString(s) {
  let out = String(s);
  const home = os.homedir();
  if (home && home.length > 3) out = out.split(home).join('~');
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}
function redact(v, depth = 0) {
  if (v == null) return v;
  if (typeof v === 'string') return redactString(v);
  if (typeof v !== 'object') return v;
  if (depth > 4) return '[…]';
  if (v instanceof Error) return { name: v.name, message: redactString(v.message), stack: redactString(v.stack || '') };
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(x, depth + 1)]));
}

// A request's address for the log. Card ids are only counted: a price refresh asks for 100 at a time, which would
// fill the log, and the log holds no card data.
function describeUrl(url) {
  const u = new URL(url), q = new Map();
  for (const [k, v] of u.searchParams) q.set(k, [...(q.get(k) || []), v]);
  const parts = [...q].map(([k, v]) => (k === 'scryfall_ids' || v.length > 1 ? `${k}=(${v.length})` : `${k}=${v[0]}`));
  return u.host + u.pathname + (parts.length ? '?' + parts.join('&') : '');
}

class Logger {
  constructor({ dir, maxBytes = 1_000_000, keep = 3, meta = () => ({}) }) {
    this.dir = dir; this.file = path.join(dir, 'goblin-wizard.log');
    this.maxBytes = maxBytes; this.keep = keep; this.meta = meta;
    this.recent = []; this.errorCount = 0; this.startedAt = new Date().toISOString();
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* logging must never crash the app */ }
  }

  write(level, scope, msg, data) {
    const t = new Date().toISOString();
    const text = redactString(msg instanceof Error ? msg.message : msg);
    const extra = data === undefined ? '' : ' ' + JSON.stringify(redact(data));
    const stack = msg instanceof Error && msg.stack ? '\n    ' + redactString(msg.stack).split('\n').slice(0, 8).join('\n    ') : '';
    const line = `${t} ${level.toUpperCase().padEnd(5)} [${scope}] ${text}${extra}${stack}\n`;
    this.recent.push({ t, level, scope, msg: text }); if (this.recent.length > 200) this.recent.shift();
    if (level === 'error') this.errorCount++;
    try { this.rotate(); fs.appendFileSync(this.file, line); } catch { /* ignore */ }
  }
  info(scope, msg, data) { this.write('info', scope, msg, data); }
  warn(scope, msg, data) { this.write('warn', scope, msg, data); }
  error(scope, msg, data) { this.write('error', scope, msg, data); }

  rotate() {
    let size = 0; try { size = fs.statSync(this.file).size; } catch { return; }
    if (size < this.maxBytes) return;
    for (let i = this.keep - 1; i >= 1; i--) { try { fs.renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`); } catch { /* missing */ } }
    try { fs.renameSync(this.file, `${this.file}.1`); } catch { /* ignore */ }
    try { fs.rmSync(`${this.file}.${this.keep}`, { force: true }); } catch { /* ignore */ }
  }

  // Plain-text report: diagnostics header, then the log (older rotated file first). No secrets, no card data.
  exportText() {
    const m = this.meta();
    const head = [
      'Goblin Wizard diagnostic log',
      '============================',
      `Generated:   ${new Date().toISOString()}`,
      `Session:     started ${this.startedAt}, ${this.errorCount} error(s)`,
      ...Object.entries(m).map(([k, v]) => `${(k + ':').padEnd(12)} ${redactString(v)}`),
      '', 'Entries are newest last. Tokens, emails and your user folder are removed automatically.', '',
    ].join('\n');
    const parts = [];
    for (const f of [`${this.file}.1`, this.file]) { try { parts.push(fs.readFileSync(f, 'utf8')); } catch { /* missing */ } }
    const lines = parts.join('').split('\n');
    return head + '\n' + lines.slice(-4000).join('\n');
  }
}

module.exports = { Logger, describeUrl, redact, redactString };
