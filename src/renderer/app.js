'use strict';
const $ = (s) => document.querySelector(s);
const PAGE = 200;
let cards = [], orders = [], page = 0, curLoc = '';
const selected = new Set();
let sort = { key: 'name', dir: 1 };

const COLS = [['name', 'Card'], ['setCode', 'Set'], ['number', '#'], ['finish', 'Finish'], ['condition', 'Cond.'], ['language', 'Lang'],
  ['binder', 'Location'], ['qty', 'Qty', 1], ['price', 'Price', 1], ['total', 'Total', 1]];
const RARITY = { common: 1, uncommon: 2, rare: 3, mythic: 4 };
const COND = { near_mint: 'NM', lightly_played: 'LP', moderately_played: 'MP', heavily_played: 'HP', damaged: 'DMG', unconditioned: 'UC' };
const money = (v) => (v == null ? '—' : '$' + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const val = (c, k) => (k === 'total' ? (c.price ?? -1) * c.qty : k === 'rarity' ? RARITY[c.rarity] || 0 : c[k]);
const condPill = (c) => `<span class="pill ${(COND[c] || '').toLowerCase()}" title="${esc(c)}">${COND[c] || esc(c)}</span>`;
const finishPill = (f) => (f === 'normal' ? '' : `<span class="pill ${esc(f)}">${esc(f.toUpperCase())}</span>`);

// ---------- feedback
function toast(msg, type = '', action) {
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg;
  if (action) { const b = document.createElement('button'); b.className = 'act'; b.textContent = action.label; b.onclick = () => { action.fn(); t.remove(); }; t.append(b); }
  $('#toasts').append(t); setTimeout(() => t.remove(), type === 'error' ? 10000 : 3500);
}
function modal(title, html) { $('#modal-title').textContent = title; $('#modal-body').innerHTML = html; $('#modal').showModal(); }
async function guarded(fn) {
  try { return await fn(); } catch (err) {
    toast(String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error', { label: 'View log', fn: openLog });
    refreshLogBadge();
  }
}

// ---------- diagnostic log (top-right)
async function refreshLogBadge() {
  const { errors } = await window.api.logStatus();
  $('#log-badge').hidden = !errors; $('#log-badge').textContent = errors;
  $('#log-btn').title = errors ? `${errors} error(s) this session. Click to view or download the log.` : 'View or download the diagnostic log';
}
async function openLog() {
  const rows = await window.api.logRecent();
  $('#log-list').innerHTML = rows.length ? rows.map((r) => `<li class="${esc(r.level)}"><span class="t">${esc(r.t.slice(11, 19))}</span>${esc(r.level.toUpperCase())} [${esc(r.scope)}] ${esc(r.msg)}</li>`).join('') : '<li>No entries yet.</li>';
  $('#logmodal').showModal(); $('#log-list').scrollTop = 1e9;
}
$('#log-btn').onclick = openLog;
$('#log-close').onclick = () => $('#logmodal').close();
$('#log-folder').onclick = () => window.api.openLogFolder();
$('#log-copy').onclick = () => guarded(async () => { await window.api.copyLog(); toast('Report copied. Paste it into a message or email.', 'good'); });
$('#log-report').onclick = () => guarded(async () => { await window.api.reportProblem(); toast('Opened the problem report in your browser. Attach the downloaded log there.', 'good'); });
$('#log-download').onclick = () => guarded(async () => { const p = await window.api.saveLog(); if (p) { toast('Log saved to ' + p, 'good'); $('#logmodal').close(); } });
// Anything the UI itself throws is recorded too.
addEventListener('error', (e) => { window.api.logRenderer('error', `${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`).then(refreshLogBadge); });
addEventListener('unhandledrejection', (e) => { window.api.logRenderer('error', 'Unhandled: ' + (e.reason && e.reason.message || e.reason)).then(refreshLogBadge); });
const status = (t) => { $('#status').textContent = t; };

// ---------- inventory
function cmp(a, b) {
  const x = val(a, sort.key), y = val(b, sort.key);
  const r = typeof x === 'number' && typeof y === 'number' ? x - y
    : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true, sensitivity: 'base' });
  return (r || a.name.localeCompare(b.name)) * sort.dir;
}
function fillSelect(sel, values) {
  const el = $(sel), cur = el.value, first = el.options[0];
  el.replaceChildren(first, ...[...new Set(values)].filter(Boolean).sort().map((v) => new Option(v, v)));
  el.value = cur;
}
function setCards(list) {
  cards = list.filter((c) => c.qty > 0);
  if (curLoc && !cards.some((c) => c.binder === curLoc)) curLoc = '';
  fillSelect('#f-set', cards.map((c) => c.setCode.toUpperCase()));
  fillSelect('#f-rarity', cards.map((c) => c.rarity));
  fillSelect('#f-finish', cards.map((c) => c.finish));
  fillSelect('#f-cond', cards.map((c) => c.condition));
  page = 0; render();
}
function filtered(ignoreLocation) {
  const q = $('#q').value.trim().toLowerCase();
  const f = { setCode: $('#f-set').value.toLowerCase(), rarity: $('#f-rarity').value, finish: $('#f-finish').value, condition: $('#f-cond').value };
  return cards.filter((c) => (ignoreLocation || !curLoc || c.binder === curLoc) && (!q || c.name.toLowerCase().includes(q)) &&
    Object.entries(f).every(([k, v]) => !v || c[k] === v));
}
function renderSidebar() {
  const by = new Map();
  for (const c of filtered(true)) by.set(c.binder, (by.get(c.binder) || 0) + c.qty);
  const all = [...by.values()].reduce((a, b) => a + b, 0);
  $('#locations').innerHTML = `<li data-loc="" class="${curLoc ? '' : 'active'}"><span>All locations</span><span class="n">${all}</span></li>` +
    [...by].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
      .map(([l, n]) => `<li data-loc="${esc(l)}" class="${l === curLoc ? 'active' : ''}"><span>${esc(l)}</span><span class="n">${n}</span></li>`).join('');
}
function render() {
  const empty = cards.length === 0;
  $('#empty').hidden = !empty; $('#inv').hidden = empty;
  renderSidebar();
  if (empty) return;
  $('#grid thead').innerHTML = '<tr>' + COLS.map(([k, l, n]) =>
    `<th data-k="${k}" class="${n ? 'num ' : ''}${sort.key === k ? 'sorted' + (sort.dir < 0 ? ' desc' : '') : ''}">${l}</th>`).join('') + '</tr>';
  const rows = filtered(false);
  const group = $('#group').checked;
  rows.sort((a, b) => (group ? a.binder.localeCompare(b.binder) : 0) || cmp(a, b));
  const copies = rows.reduce((n, c) => n + c.qty, 0), value = rows.reduce((n, c) => n + (c.price ?? 0) * c.qty, 0);
  const stat = (v, l) => `<div class="stat"><div class="v">${v}</div><div class="l">${l}</div></div>`;
  $('#stats').innerHTML = stat(copies.toLocaleString(), 'cards') + stat(rows.length.toLocaleString(), 'unique rows') +
    stat(new Set(rows.map((r) => r.binder)).size, 'locations') + stat(money(value), 'est. market value');
  const pages = Math.max(1, Math.ceil(rows.length / PAGE)); page = Math.min(page, pages - 1);
  let html = '', last = null;
  for (const c of rows.slice(page * PAGE, page * PAGE + PAGE)) {
    if (group && c.binder !== last) {
      last = c.binder; const inB = rows.filter((r) => r.binder === c.binder);
      html += `<tr class="group"><td colspan="${COLS.length}">${esc(c.binder)} · ${inB.reduce((n, r) => n + r.qty, 0)} cards · ${money(inB.reduce((n, r) => n + (r.price ?? 0) * r.qty, 0))}</td></tr>`;
    }
    html += `<tr><td class="name"><span class="dot ${esc(c.rarity)}" title="${esc(c.rarity)}"></span>${esc(c.name)}</td><td>${esc(c.setCode.toUpperCase())}</td>
      <td>${esc(c.number)}</td><td>${finishPill(c.finish)}</td><td>${condPill(c.condition)}</td><td>${esc(c.language)}</td>
      <td><span class="loc-chip">${esc(c.binder)}</span></td>
      <td class="num"><input class="qty" type="number" min="0" value="${c.qty}" data-id="${esc(c.id)}" aria-label="Quantity"></td>
      <td class="num">${money(c.price)}</td><td class="num">${money(c.price == null ? null : c.price * c.qty)}</td></tr>`;
  }
  $('#grid tbody').innerHTML = html || `<tr><td colspan="${COLS.length}" class="muted" style="text-align:center;padding:28px">No cards match these filters.</td></tr>`;
  $('#pager').innerHTML = pages > 1 ? `<button class="btn" id="prev" ${page === 0 ? 'disabled' : ''}>‹ Prev</button> Page ${page + 1} of ${pages} <button class="btn" id="next" ${page >= pages - 1 ? 'disabled' : ''}>Next ›</button>` : '';
}

document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button, .tab').forEach((e) => e.classList.remove('active'));
  b.classList.add('active'); $('#' + b.dataset.tab).classList.add('active');
}));
$('#locations').addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) { curLoc = li.dataset.loc; page = 0; render(); } });
$('#grid').addEventListener('click', (e) => {
  const th = e.target.closest('th'); if (!th) return;
  sort = { key: th.dataset.k, dir: sort.key === th.dataset.k ? -sort.dir : 1 }; render();
});
$('#grid').addEventListener('change', (e) => guarded(async () => {
  if (e.target.classList.contains('qty')) setCards(await window.api.setQty(e.target.dataset.id, e.target.value));
}));
$('#pager').addEventListener('click', (e) => { if (e.target.id === 'prev') page--; if (e.target.id === 'next') page++; render(); });
['#q', '#f-set', '#f-rarity', '#f-finish', '#f-cond', '#group'].forEach((s) => $(s).addEventListener('input', () => { page = 0; render(); }));
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $('#q').focus(); }
});

// ---------- importing (button + drag & drop)
async function doImport(paths) {
  await guarded(async () => {
    const r = await window.api.importLocations(paths);
    if (!r) return;
    setCards(r.cards);
    const ok = r.results.filter((x) => !x.error), bad = r.results.filter((x) => x.error);
    if (ok.length) toast(`Imported ${ok.length} location${ok.length > 1 ? 's' : ''}: ${ok.map((x) => `${x.location} (${x.copies})`).join(', ')}`, 'good');
    if (bad.length) modal('Some files could not be imported', '<ul>' + bad.map((x) => `<li><b>${esc(x.location)}</b>: ${esc(x.error)}</li>`).join('') + '</ul>');
  });
}
$('#import-locations').onclick = $('#empty-import').onclick = () => doImport();
let dragDepth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#drop').hidden = false; });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; $('#drop').hidden = true;
  const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
  if (paths.length) doImport(paths); else toast('Drop .csv files to import', 'error');
});
$('#export-mb').onclick = $('#export-mb2').onclick = () => guarded(async () => {
  const p = await window.api.exportManabox(); if (p) toast('Saved ' + p, 'good');
});
window.api.onPriceProgress(({ done, total }) => status(`Prices ${done}/${total}…`));
$('#refresh-prices').onclick = () => guarded(async () => {
  status('Fetching prices…'); setCards(await window.api.refreshPrices()); status(''); toast('Prices updated', 'good');
}).finally(() => status(''));

// ---------- orders
const DONE = /shipped|delivered|refunded|replaced/;
const selectedIds = () => orders.filter((o) => selected.has(o.id)).map((o) => o.id);
function renderOrders() {
  $('#orders-empty').hidden = orders.length > 0; $('#orders-tools').hidden = orders.length === 0;
  $('#orders-list').innerHTML = orders.map((o) => `<div class="order ${selected.has(o.id) ? 'sel' : ''} ${o.applied ? 'applied' : ''}" data-id="${esc(o.id)}">
    <input type="checkbox" ${selected.has(o.id) ? 'checked' : ''} aria-label="Select order">
    <div class="main"><div class="lab">${esc(o.label || o.id)}</div><div class="muted small">${esc(o.createdAt.slice(0, 10))} · ${o.items.reduce((n, i) => n + i.qty, 0)} cards${o.otherItems ? ` · +${o.otherItems} non-card` : ''}</div></div>
    ${o.applied ? '<span class="pill good">Removed from inventory</span>' : `<span class="pill ${DONE.test(o.status) ? '' : 'bad'}">${esc(o.status)}</span>`}</div>`).join('');
  const n = orders.filter((o) => !o.applied && !DONE.test(o.status)).length;
  $('#order-badge').hidden = !n; $('#order-badge').textContent = n;
  refreshPull();
}
async function refreshPull() {
  const ids = selectedIds();
  $('#orders-summary').textContent = `${ids.length} of ${orders.length} selected`;
  const lines = ids.length ? await window.api.pullList(ids) : [];
  const total = lines.reduce((n, l) => n + l.qty, 0), locs = new Set(lines.filter((l) => !l.shortfall).map((l) => l.location)).size;
  $('#pull-title').textContent = ids.length ? `Pick sheet · ${ids.length} order${ids.length > 1 ? 's' : ''} · ${total} cards · ${locs} location${locs === 1 ? '' : 's'}` : 'Pick sheet';
  $('#pull-empty').hidden = lines.length > 0; $('#pull-grid').hidden = lines.length === 0;
  ['#print-pull', '#export-pull', '#export-pack', '#apply-orders'].forEach((s) => { $(s).disabled = !lines.length; });
  let html = '', last = null;
  for (const l of lines) {
    if (l.location !== last) {
      last = l.location;
      const t = lines.filter((x) => x.location === l.location).reduce((n, x) => n + x.qty, 0);
      html += `<tr class="group ${l.shortfall ? 'short' : ''}"><td colspan="7">${l.shortfall ? '⚠ Not in inventory' : '📍 ' + esc(l.location)} · ${t} card${t > 1 ? 's' : ''}</td></tr>`;
    }
    const sub = l.condition !== l.wantedCondition && !l.shortfall;
    html += `<tr class="${l.shortfall ? 'short' : ''}"><td class="tick"><input type="checkbox" class="pick" aria-label="Picked"></td><td class="num"><b>${l.qty}</b></td>
      <td class="name">${esc(l.name)} ${finishPill(l.finish)}</td><td>${esc(l.setCode.toUpperCase())}</td><td>${esc(l.number)}</td>
      <td>${condPill(l.condition)}${sub ? ` <span class="pill sub" title="Order was ${esc(l.wantedCondition)}">sub</span>` : ''}</td><td>${esc(l.orders)}</td></tr>`;
  }
  $('#pull-grid tbody').innerHTML = html;
}
$('#pull-grid').addEventListener('change', (e) => { if (e.target.classList.contains('pick')) e.target.closest('tr').classList.toggle('done', e.target.checked); });
$('#orders-list').addEventListener('click', (e) => {
  const row = e.target.closest('.order'); if (!row) return;
  const id = row.dataset.id; selected.has(id) ? selected.delete(id) : selected.add(id); renderOrders();
});
$('#sel-all').onclick = (e) => { e.preventDefault(); orders.forEach((o) => selected.add(o.id)); renderOrders(); };
$('#sel-none').onclick = (e) => { e.preventDefault(); selected.clear(); renderOrders(); };
$('#fetch-orders').onclick = () => guarded(async () => {
  status('Fetching orders…'); const s = $('#since').value;
  orders = await window.api.fetchOrders(s ? new Date(s).toISOString() : undefined, $('#needs-shipping').checked);
  selected.clear(); orders.filter((o) => !o.applied && !DONE.test(o.status)).forEach((o) => selected.add(o.id));
  renderOrders(); toast(`${orders.length} order${orders.length === 1 ? '' : 's'} fetched`, 'good');
}).finally(() => status(''));
$('#print-pull').onclick = () => window.print();
$('#export-pull').onclick = () => guarded(async () => { const p = await window.api.exportPullList(selectedIds()); if (p) toast('Saved ' + p, 'good'); });
$('#export-pack').onclick = () => guarded(async () => { const p = await window.api.exportPackingList(selectedIds()); if (p) toast('Saved ' + p, 'good'); });
$('#apply-orders').onclick = () => {
  const ids = selectedIds(); if (!ids.length) return;
  if (!confirm(`Remove the cards from ${ids.length} order(s) from your inventory? Orders already removed are skipped.`)) return;
  guarded(async () => {
    const r = await window.api.applyOrders(ids); setCards(r.cards);
    orders.forEach((o) => { if (ids.includes(o.id)) { o.applied = true; selected.delete(o.id); } }); renderOrders();
    toast(`Inventory updated (${r.applied} order${r.applied === 1 ? '' : 's'}). Export for ManaBox to sync.`, 'good');
    if (r.unmatched.length) modal('Not found in inventory', '<p>These were not subtracted:</p><ul>' + r.unmatched.map((u) => `<li>${esc(u.order)}: ${esc(u.name)} (${esc(u.setCode)} ${esc(u.number)}) ×${u.missing}</li>`).join('') + '</ul>');
  });
};

// ---------- updates
let dismissedFor = '';
function renderUpdate(s) {
  const b = $('#update-banner'), show = (on) => { b.hidden = !on; document.documentElement.style.setProperty('--banner', on ? b.offsetHeight + 'px' : '0px'); };
  $('#upd-status').textContent = ({
    checking: 'Checking…', none: `You're up to date (version ${s.current}).`, error: s.error || 'Update check failed.',
    available: `Version ${s.version} is available.`, downloading: `Downloading… ${s.percent || 0}%`, ready: `Version ${s.version} is ready to install.`,
  })[s.status] || $('#upd-status').textContent;
  const auto = s.mode === 'auto';
  $('#update-notes').hidden = !s.notes;
  if (s.status === 'available' && s.version !== dismissedFor) {
    $('#update-text').innerHTML = `<b>Version ${esc(s.version)}</b> is available. You have ${esc(s.current)}.`;
    $('#update-go').textContent = auto ? 'Download and install' : 'Open download page'; $('#update-go').hidden = false; $('#update-later').hidden = false; show(true);
  } else if (s.status === 'downloading') {
    $('#update-text').textContent = `Downloading update… ${s.percent || 0}%`; $('#update-go').hidden = true; $('#update-later').hidden = true; show(true);
  } else if (s.status === 'ready') {
    $('#update-text').innerHTML = `<b>Version ${esc(s.version)}</b> is ready. The app restarts to finish installing.`;
    $('#update-go').textContent = 'Restart and install'; $('#update-go').hidden = false; $('#update-later').hidden = false; show(true);
  } else show(false);
}
$('#update-go').onclick = () => guarded(async () => {
  const s = await window.api.updateState();
  if (s.status === 'ready') await window.api.installUpdate();
  else if (s.mode === 'auto') await window.api.downloadUpdate();
  else await window.api.openUpdatePage();
});
$('#update-later').onclick = async () => { const s = await window.api.updateState(); dismissedFor = s.version || ''; renderUpdate(s); };
$('#update-notes').onclick = async () => { const s = await window.api.updateState(); modal(`What's new in ${s.version}`, `<pre class="notes">${esc(s.notes)}</pre>`); };
$('#check-update').onclick = () => guarded(async () => {
  dismissedFor = ''; const s = await window.api.checkUpdate();
  if (s.status === 'none') toast(`You're up to date (version ${s.current}).`, 'good');
  else if (s.status === 'error') { toast(s.error, 'error', { label: 'View log', fn: openLog }); refreshLogBadge(); }
});
$('#auto-update').onchange = (e) => guarded(() => window.api.setAutoUpdate(e.target.checked));
window.api.onUpdateState(renderUpdate);

// ---------- settings
async function loadSettings() {
  const s = await window.api.getSettings(); $('#mp-email').value = s.email || '';
  $('#app-version').textContent = 'v' + s.version; $('#auto-update').checked = s.autoUpdate;
  $('#conn').textContent = s.hasToken ? 'Token saved' : 'Not connected'; $('#conn').className = 'pill ' + (s.hasToken ? 'good' : '');
  $('#settings-note').textContent = s.hasToken ? (s.encrypted ? 'Your token is encrypted with your system keychain.' : 'System encryption is unavailable, so the token is stored unencrypted in your user profile.') : 'Create an access token in your Mana Pool seller settings and paste it here.';
}
$('#save-settings').onclick = () => guarded(async () => {
  await window.api.setSettings({ email: $('#mp-email').value, token: $('#mp-token').value });
  $('#mp-token').value = ''; toast('Saved', 'good'); loadSettings();
});
$('#test-settings').onclick = () => guarded(async () => { await window.api.testSettings(); toast('Connected to Mana Pool', 'good'); });
$('#clear-token').onclick = () => guarded(async () => { await window.api.clearToken(); toast('Token removed'); loadSettings(); });

(async () => { setCards(await window.api.listCards()); loadSettings(); refreshLogBadge(); renderUpdate(await window.api.updateState()); })();
