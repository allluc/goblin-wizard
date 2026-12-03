'use strict';
const $ = (s) => document.querySelector(s);
const PAGE = 200;
let cards = [], orders = [], page = 0;
let sort = { key: 'name', dir: 1 };

const COLS = [
  ['name', 'Name'], ['setCode', 'Set'], ['number', '#'], ['finish', 'Finish'], ['rarity', 'Rarity'],
  ['condition', 'Condition'], ['language', 'Lang'], ['binder', 'Collection'], ['qty', 'Qty', true],
  ['price', 'Price', true], ['total', 'Total', true],
];
const RARITY_ORDER = { common: 1, uncommon: 2, rare: 3, mythic: 4 };
const money = (v) => (v == null ? '—' : '$' + v.toFixed(2));
const val = (c, k) => (k === 'total' ? (c.price ?? -1) * c.qty : k === 'rarity' ? RARITY_ORDER[c.rarity] || 0 : c[k]);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const status = (t) => { $('#status').textContent = t; };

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
  cards = list;
  fillSelect('#f-binder', cards.map((c) => c.binder));
  fillSelect('#f-set', cards.map((c) => c.setCode));
  fillSelect('#f-rarity', cards.map((c) => c.rarity));
  fillSelect('#f-finish', cards.map((c) => c.finish));
  fillSelect('#f-cond', cards.map((c) => c.condition));
  page = 0; render();
}

function filtered() {
  const q = $('#q').value.trim().toLowerCase();
  const f = { binder: $('#f-binder').value, setCode: $('#f-set').value, rarity: $('#f-rarity').value, finish: $('#f-finish').value, condition: $('#f-cond').value };
  return cards.filter((c) => c.qty > 0 && (!q || c.name.toLowerCase().includes(q)) && Object.entries(f).every(([k, v]) => !v || c[k] === v));
}

function render() {
  $('#grid thead').innerHTML = '<tr>' + COLS.map(([k, l, n]) =>
    `<th data-k="${k}" class="${n ? 'num ' : ''}${sort.key === k ? 'sorted' + (sort.dir < 0 ? ' desc' : '') : ''}">${l}</th>`).join('') + '</tr>';
  const rows = filtered();
  if ($('#group').checked) rows.sort((a, b) => a.binder.localeCompare(b.binder) || cmp(a, b)); else rows.sort(cmp);
  const copies = rows.reduce((n, c) => n + c.qty, 0);
  const value = rows.reduce((n, c) => n + (c.price ?? 0) * c.qty, 0);
  $('#summary').textContent = `${rows.length} unique · ${copies} cards · ${money(value)} est. market value`;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  page = Math.min(page, pages - 1);
  let html = '', lastBinder = null;
  for (const c of rows.slice(page * PAGE, page * PAGE + PAGE)) {
    if ($('#group').checked && c.binder !== lastBinder) {
      lastBinder = c.binder;
      const inB = rows.filter((r) => r.binder === c.binder);
      html += `<tr class="group"><td colspan="${COLS.length}">${esc(c.binder)} — ${inB.reduce((n, r) => n + r.qty, 0)} cards, ${money(inB.reduce((n, r) => n + (r.price ?? 0) * r.qty, 0))}</td></tr>`;
    }
    html += `<tr><td>${esc(c.name)}</td><td>${esc(c.setCode.toUpperCase())}</td><td>${esc(c.number)}</td><td>${esc(c.finish)}</td>
      <td>${esc(c.rarity)}</td><td>${esc(c.condition)}</td><td>${esc(c.language)}</td><td>${esc(c.binder)}</td>
      <td class="num"><input class="qty" type="number" min="0" value="${c.qty}" data-id="${esc(c.id)}"></td>
      <td class="num">${money(c.price)}</td><td class="num">${money(c.price == null ? null : c.price * c.qty)}</td></tr>`;
  }
  $('#grid tbody').innerHTML = html;
  $('#pager').innerHTML = `<button id="prev" ${page === 0 ? 'disabled' : ''}>‹</button> Page ${page + 1} / ${pages} <button id="next" ${page >= pages - 1 ? 'disabled' : ''}>›</button>`;
}

// ---- events
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button, .tab').forEach((e) => e.classList.remove('active'));
  b.classList.add('active'); $('#' + b.dataset.tab).classList.add('active');
}));
$('#grid').addEventListener('click', (e) => {
  const th = e.target.closest('th'); if (!th) return;
  const k = th.dataset.k; sort = { key: k, dir: sort.key === k ? -sort.dir : 1 }; render();
});
$('#grid').addEventListener('change', async (e) => {
  if (e.target.classList.contains('qty')) { setCards(await window.api.setQty(e.target.dataset.id, e.target.value)); }
});
$('#pager').addEventListener('click', (e) => { if (e.target.id === 'prev') page--; if (e.target.id === 'next') page++; render(); });
['#q', '#f-binder', '#f-set', '#f-rarity', '#f-finish', '#f-cond', '#group'].forEach((s) =>
  $(s).addEventListener('input', () => { page = 0; render(); }));

async function guarded(label, fn) {
  try { status(label + '…'); await fn(); } catch (err) { status(''); alert(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
}
$('#import-locations').onclick = () => guarded('Importing', async () => {
  const r = await window.api.importLocations();
  if (!r) { status(''); return; }
  setCards(r.cards);
  const bad = r.results.filter((x) => x.error);
  status(`Imported ${r.results.length - bad.length} location(s)`);
  if (bad.length) alert('Could not import:\n' + bad.map((x) => `${x.location}: ${x.error}`).join('\n'));
});
$('#export-locations').onclick = () => guarded('Exporting', async () => {
  const r = await window.api.exportLocations(); status(r ? `Wrote ${r.files} file(s) to ${r.dir}` : '');
});
$('#export-mb').onclick = $('#export-mb2').onclick = () => guarded('Exporting', async () => {
  const p = await window.api.exportManabox(); status(p ? 'Saved ' + p : '');
});
window.api.onPriceProgress(({ done, total }) => status(`Prices ${done}/${total}`));
$('#refresh-prices').onclick = () => guarded('Fetching prices', async () => { setCards(await window.api.refreshPrices()); status('Prices updated'); });

// ---- orders
const selectedIds = () => [...document.querySelectorAll('#orders-grid input:checked')].map((i) => i.value);
function renderOrders() {
  $('#orders-grid tbody').innerHTML = orders.map((o) => `<tr><td><input type="checkbox" value="${esc(o.id)}" ${o.applied || /shipped|delivered|refunded|replaced/.test(o.status) ? '' : 'checked'}></td>
    <td>${esc(o.label || o.id)}</td><td>${esc(o.createdAt.slice(0, 10))}</td><td>${esc(o.status)}</td>
    <td>${o.items.reduce((n, i) => n + i.qty, 0)}${o.otherItems ? ` (+${o.otherItems} non-card)` : ''}</td><td>${o.applied ? '✓' : ''}</td></tr>`).join('');
  refreshPull();
}
async function refreshPull() {
  const ids = selectedIds();
  const lines = await window.api.pullList(ids);
  $('#pull-title').textContent = `Pick sheet — ${ids.length} order(s), ${lines.reduce((n, l) => n + l.qty, 0)} cards`;
  let html = '', last = null;
  for (const l of lines) {
    if (l.location !== last) {
      last = l.location;
      const total = lines.filter((x) => x.location === l.location).reduce((n, x) => n + x.qty, 0);
      html += `<tr class="group ${l.shortfall ? 'short' : ''}"><td colspan="8">${esc(l.location)} — ${total} card(s)</td></tr>`;
    }
    html += `<tr class="${l.shortfall ? 'short' : ''}"><td><input type="checkbox"></td><td>${l.qty}</td><td>${esc(l.name)}</td>
      <td>${esc(l.setCode.toUpperCase())}</td><td>${esc(l.number)}</td><td>${esc(l.finish)}</td>
      <td>${esc(l.condition)}${l.condition !== l.wantedCondition && !l.shortfall ? ` <em>(ordered ${esc(l.wantedCondition)})</em>` : ''}</td><td>${esc(l.orders)}</td></tr>`;
  }
  $('#pull-grid tbody').innerHTML = html;
}
$('#orders-grid').addEventListener('change', refreshPull);
$('#fetch-orders').onclick = () => guarded('Fetching orders', async () => {
  const s = $('#since').value; orders = await window.api.fetchOrders(s ? new Date(s).toISOString() : undefined, $('#needs-shipping').checked);
  renderOrders(); status(`${orders.length} orders`);
});
$('#print-pull').onclick = () => window.print();
$('#export-pack').onclick = () => guarded('Exporting', async () => { const p = await window.api.exportPackingList(selectedIds()); status(p ? 'Saved ' + p : ''); });
$('#export-pull').onclick = () => guarded('Exporting', async () => { const p = await window.api.exportPullList(selectedIds()); status(p ? 'Saved ' + p : ''); });
$('#apply-orders').onclick = () => {
  const ids = selectedIds(); if (!ids.length) return;
  if (!confirm(`Subtract ${ids.length} order(s) from your collection? Already-applied orders are skipped.`)) return;
  guarded('Applying', async () => {
    const r = await window.api.applyOrders(ids); setCards(r.cards);
    orders.forEach((o) => { if (ids.includes(o.id)) o.applied = true; }); renderOrders();
    status(`Applied ${r.applied} order(s)`);
    if (r.unmatched.length) alert('Not found in collection (stock not decremented):\n' + r.unmatched.map((u) => `${u.order}: ${u.name} (${u.setCode} ${u.number}) x${u.missing}`).join('\n'));
  });
};

// ---- settings
$('#save-settings').onclick = () => guarded('Saving', async () => {
  await window.api.setSettings({ email: $('#mp-email').value, token: $('#mp-token').value });
  $('#mp-token').value = ''; status('Saved'); loadSettings();
});
$('#test-settings').onclick = () => guarded('Testing', async () => {
  await window.api.testSettings(); status('Mana Pool connection OK');
});
$('#clear-token').onclick = () => guarded('Removing', async () => { await window.api.clearToken(); status('Token removed'); loadSettings(); });
async function loadSettings() {
  const s = await window.api.getSettings(); $('#mp-email').value = s.email;
  $('#settings-note').textContent = (s.hasToken ? 'A token is saved. ' : 'No token saved. ') +
    (s.encrypted ? 'It is encrypted with your OS keychain.' : 'OS encryption is unavailable; the token is stored in plain text in your user profile.');
}

(async () => { setCards(await window.api.listCards()); loadSettings(); })();
