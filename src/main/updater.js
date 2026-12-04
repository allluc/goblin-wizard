'use strict';
const { EventEmitter } = require('node:events');

// ---- helpers (pure, unit-tested)
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v).trim());
  if (!m) return null;
  return { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] };
}
// >0 when a is newer than b. A release outranks its own pre-releases (1.0.0 > 1.0.0-beta.2).
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1; if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { if (+p !== +q) return +p - +q; } else if (pn !== qn) return pn ? -1 : 1; else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}
// Release notes arrive as markdown or HTML. We only ever show them as plain text.
function plainNotes(notes) {
  if (Array.isArray(notes)) notes = notes.map((n) => n.note || '').join('\n\n');
  return String(notes || '')
    .replace(/<\s*(br|\/p|\/li|\/h\d)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, 6000);
}

class Updater extends EventEmitter {
  // canAuto: installed build that electron-updater can replace. Otherwise we only check GitHub and link to the download.
  constructor({ currentVersion, repo, log, autoUpdater = null, canAuto = false, fetchImpl = fetch, apiBase = 'https://api.github.com' }) {
    super();
    Object.assign(this, { currentVersion, repo, log, autoUpdater, canAuto, fetchImpl, apiBase });
    this.state = { status: 'idle', current: currentVersion, mode: canAuto ? 'auto' : 'manual' };
    if (canAuto && autoUpdater) this.wire();
  }
  set(patch) { this.state = { ...this.state, ...patch }; this.emit('state', this.state); }

  wire() {
    const u = this.autoUpdater;
    u.autoDownload = false; u.autoInstallOnAppQuit = true; u.allowPrerelease = false;
    u.on('update-available', (i) => { this.log.info('update', `version ${i.version} available`); this.set({ status: 'available', version: i.version, notes: plainNotes(i.releaseNotes) }); });
    u.on('update-not-available', () => { this.log.info('update', 'up to date'); this.set({ status: 'none' }); });
    u.on('download-progress', (p) => this.set({ status: 'downloading', percent: Math.round(p.percent || 0) }));
    u.on('update-downloaded', (i) => { this.log.info('update', `version ${i.version} downloaded`); this.set({ status: 'ready', version: i.version }); });
    u.on('error', (e) => { this.log.error('update', e); this.set({ status: 'error', error: e.message }); });
  }

  async check() {
    this.set({ status: 'checking', error: undefined });
    try {
      if (this.canAuto && this.autoUpdater) { await this.autoUpdater.checkForUpdates(); return this.state; }
      const res = await this.fetchImpl(`${this.apiBase}/repos/${this.repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'GoblinWizard-updater' } });
      this.log.info('update', `GET ${this.apiBase}/repos/${this.repo}/releases/latest -> ${res.status}`);
      if (res.status === 404) { this.set({ status: 'none' }); return this.state; }           // no release published yet
      if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} when checking for updates.`);
      const rel = await res.json();
      if (compareVersions(rel.tag_name, this.currentVersion) > 0) {
        this.log.info('update', `version ${rel.tag_name} available (manual install)`);
        this.set({ status: 'available', version: String(rel.tag_name).replace(/^v/, ''), notes: plainNotes(rel.body), url: rel.html_url });
      } else this.set({ status: 'none' });
    } catch (err) {
      const why = (err.cause && err.cause.code) || err.message;
      this.log.error('update', err);
      this.set({ status: 'error', error: `Couldn't check for updates (${why}).` });
    }
    return this.state;
  }
  async download() {
    if (!(this.canAuto && this.autoUpdater)) throw new Error('This copy cannot update itself. Use the download page.');
    this.set({ status: 'downloading', percent: 0 });
    await this.autoUpdater.downloadUpdate();
  }
  install() {
    if (this.state.status !== 'ready') throw new Error('No downloaded update to install.');
    this.log.info('update', 'restarting to install update');
    this.autoUpdater.quitAndInstall(false, true);
  }
}

module.exports = { Updater, compareVersions, plainNotes, parseVersion };
