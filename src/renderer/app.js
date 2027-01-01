'use strict';
const $ = (s) => document.querySelector(s);
const PAGE = 200;
let cards = [], orders = [], page = 0, locAnchor = '';
const locSel = new Set(); // locations picked in the sidebar; empty = all
const selected = new Set(), invSel = new Set();
let sort = { key: 'name', dir: 1 }, visibleIds = [];

const COLS = [['name', 'Card'], ['setCode', 'Set'], ['number', '#'], ['finish', 'Finish'], ['condition', 'Cond.'], ['language', 'Lang'],
  ['binder', 'Location'], ['qty', 'Qty', 1], ['price', 'Price', 1], ['total', 'Total', 1]];
const RARITY = { common: 1, uncommon: 2, rare: 3, mythic: 4 };
const { CONDITION_SHORT: COND, TREATMENT: TREAT } = CardLabels;
const money = (v) => (v == null ? '—' : '$' + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const val = (c, k) => (k === 'total' ? (c.price ?? -1) * c.qty : k === 'rarity' ? RARITY[c.rarity] || 0 : c[k]);
const condPill = (c) => `<span class="pill ${(COND[c] || '').toLowerCase()}" title="${esc(c)}">${COND[c] || esc(c)}</span>`;
// Finish pill (foil / etched) plus a pill per special treatment (showcase, borderless…) from Scryfall.
const finishPill = (f, treatment) => (f === 'normal' ? '' : `<span class="pill ${esc(f)}">${esc(f.toUpperCase())}</span>`) +
  (Array.isArray(treatment) ? treatment.filter((t) => TREAT[t]).map((t) => ` <span class="pill treat ${t}" title="${TREAT[t]}">${TREAT[t].toUpperCase()}</span>`).join('') : '');

// Segmented buttons: marks the clicked one and passes its data-<attr> to fn.
const segPick = (sel, attr, fn) => $(sel).addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  $(sel).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset[attr]);
});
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

// ---------- card picture while hovering a card name (Inventory, and the pick sheet on the Orders tab). Shift shows the back of a double-faced card.
// Pictures come from Scryfall's image CDN (URLs saved by the price refresh); Chromium's HTTP cache keeps viewed ones offline.
const peek = $('#card-peek'), peekImg = peek.querySelector('img'), peekMsg = peek.querySelector('.peek-msg');
let peekTimer = 0, peekCard = null, peekFace = 0, peekX = 0, peekY = 0;
function placePeek() {
  const w = peek.offsetWidth, h = peek.offsetHeight, gap = 18;
  peek.style.left = Math.max(8, peekX + gap + w > innerWidth - 8 ? peekX - gap - w : peekX + gap) + 'px';
  peek.style.top = Math.max(8, Math.min(peekY - h / 3, innerHeight - h - 8)) + 'px';
}
function showPeek() {
  const c = peekCard; if (!c) return;
  const imgs = Array.isArray(c.images) ? c.images : [], url = imgs[Math.min(peekFace, imgs.length - 1)];
  peek.classList.toggle('noimg', !url);
  if (url) { if (peekImg.getAttribute('src') !== url) { peek.classList.add('loading'); peekImg.src = url; } }
  else peekImg.removeAttribute('src');
  peekMsg.textContent = url ? '' : !c.scryfallId ? 'This card has no Scryfall ID, so there is no picture.'
    : Array.isArray(c.images) ? 'Scryfall has no picture for this card.' : c.imagesLoading ? 'Loading picture…' : 'No picture yet. Click Refresh prices to load card pictures.';
  peek.querySelector('.peek-hint').textContent = imgs.length > 1 ? (peekFace ? 'Back face · let go of Shift for the front' : 'Hold Shift to see the back') : '';
  peek.hidden = false; placePeek();
}
function hidePeek() { clearTimeout(peekTimer); peekCard = null; peek.hidden = true; }
peekImg.addEventListener('load', () => { peek.classList.remove('loading'); if (!peek.hidden) placePeek(); });
peekImg.addEventListener('error', () => {
  peek.classList.remove('loading'); peek.classList.add('noimg');
  peekMsg.textContent = "Couldn't load the picture. Check your internet connection.";
  peekImg.removeAttribute('src');
});
// Shows the picture while hovering a name cell in `body`; `find(td)` returns the card ({ scryfallId, images }) for a cell.
function hoverPictures(body, find) {
  body.addEventListener('mouseover', (e) => {
    const td = e.target.closest('td.name');
    const c = td && find(td);
    if (!c) { hidePeek(); return; }
    if (c === peekCard) return;
    hidePeek(); peekCard = c; peekFace = e.shiftKey ? 1 : 0; peekX = e.clientX; peekY = e.clientY;
    peekTimer = setTimeout(showPeek, 150);
  });
  body.addEventListener('mousemove', (e) => { peekX = e.clientX; peekY = e.clientY; if (!peek.hidden) placePeek(); });
  body.addEventListener('mouseleave', hidePeek);
}
hoverPictures($('#grid tbody'), (td) => td.dataset.id && cards.find((x) => x.id === td.dataset.id));
hoverPictures($('#pull-grid tbody'), (td) => { const tr = td.closest('tr[data-i]'); return tr ? pullLines[+tr.dataset.i] : null; });
document.addEventListener('scroll', hidePeek, true);
for (const type of ['keydown', 'keyup']) {
  addEventListener(type, (e) => {
    if (e.key !== 'Shift' || !peekCard || +e.shiftKey === peekFace) return;
    peekFace = +e.shiftKey; if (!peek.hidden) showPeek();
  });
}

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
  el.value = cur; if (el.selectedIndex < 0) el.selectedIndex = 0; // the chosen value no longer exists
}
function setCards(list) {
  cards = list.filter((c) => c.qty > 0);
  for (const id of [...invSel]) if (!cards.some((c) => c.id === id)) invSel.delete(id);
  for (const l of [...locSel]) if (!cards.some((c) => c.binder === l)) locSel.delete(l);
  fillSelect('#f-set', cards.map((c) => c.setCode.toUpperCase()));
  fillSelect('#f-rarity', cards.map((c) => c.rarity));
  const treat = new Set(cards.flatMap((c) => c.treatment || []));
  const ff = $('#f-finish'), keep = ff.value; // read before fillSelect, which drops the treatments
  fillSelect('#f-finish', cards.map((c) => c.finish));
  for (const t of Object.keys(TREAT)) if (treat.has(t)) ff.append(new Option(TREAT[t], 't:' + t));
  ff.value = keep; if (ff.selectedIndex < 0) ff.selectedIndex = 0;
  fillSelect('#f-cond', cards.map((c) => c.condition));
  render(); // stays on the current page (render() keeps it in range)
}
// Search form per card (the name; set code and collector number when typed exactly), prepared once per card object.
const cardPrep = (() => { const cache = new WeakMap(); return (c) => { let p = cache.get(c); if (!p) cache.set(c, p = CardSearch.prepare({ text: [c.name], codes: [c.setCode, c.number] })); return p; }; })();
let searchTier = 0; // how the shown results matched (CardSearch tiers); fallbacks get a note
function filtered(ignoreLocation) {
  const f = { setCode: $('#f-set').value.toLowerCase(), rarity: $('#f-rarity').value, finish: $('#f-finish').value, condition: $('#f-cond').value };
  const base = cards.filter((c) => (ignoreLocation || !locSel.size || locSel.has(c.binder)) &&
    Object.entries(f).every(([k, v]) => !v || (k === 'finish' && v.startsWith('t:') ? (c.treatment || []).includes(v.slice(2)) : c[k] === v)));
  const r = CardSearch.search(base, $('#q').value, cardPrep);
  if (!ignoreLocation) searchTier = r.tier;
  return r.rows;
}
function renderSidebar() {
  const by = new Map();
  for (const c of filtered(true)) by.set(c.binder, (by.get(c.binder) || 0) + c.qty);
  const all = [...by.values()].reduce((a, b) => a + b, 0);
  const html = `<li data-loc=""><span>All locations</span><span class="n">${all}</span></li>` +
    [...by].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
      .map(([l, n]) => `<li data-loc="${esc(l)}" title="Double-click to rename"><span>${esc(l)}</span><span class="n">${n}</span></li>`).join('');
  // Rebuilt only when names or counts change: a click that only changes the selection keeps the same elements,
  // so its second click still reaches the same <li> and double-click (rename) works.
  const ul = $('#locations');
  if (ul.dataset.html !== html) { ul.innerHTML = html; ul.dataset.html = html; }
  for (const li of ul.children) {
    const on = li.dataset.loc ? locSel.has(li.dataset.loc) : !locSel.size;
    li.classList.toggle('active', on); li.setAttribute('aria-selected', on);
  }
  renderLocActions();
}
function render() {
  const empty = cards.length === 0;
  hidePeek();
  $('#empty').hidden = !empty; $('#inv').hidden = empty;
  renderSidebar();
  if (empty) return;
  $('#grid thead').innerHTML = '<tr><th class="tick" data-k=""><input type="checkbox" id="sel-page" aria-label="Select all on this page"></th>' + COLS.map(([k, l, n]) =>
    `<th data-k="${k}" class="${n ? 'num ' : ''}${sort.key === k ? 'sorted' + (sort.dir < 0 ? ' desc' : '') : ''}">${l}</th>`).join('') + '</tr>';
  const rows = filtered(false);
  const note = CardSearch.tierNote(searchTier); $('#q-note').hidden = !note; $('#q-note').textContent = note;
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
      html += `<tr class="group"><td colspan="${COLS.length + 1}">${esc(c.binder)} · ${inB.reduce((n, r) => n + r.qty, 0)} cards · ${money(inB.reduce((n, r) => n + (r.price ?? 0) * r.qty, 0))}</td></tr>`;
    }
    html += `<tr class="${invSel.has(c.id) ? 'picked' : ''}"><td class="tick"><input type="checkbox" class="rowsel" data-id="${esc(c.id)}" ${invSel.has(c.id) ? 'checked' : ''} aria-label="Select card"></td><td class="name" data-id="${esc(c.id)}"><span class="dot ${esc(c.rarity)}" title="${esc(c.rarity)}"></span>${esc(c.name)}</td><td>${esc(c.setCode.toUpperCase())}</td>
      <td>${esc(c.number)}</td><td>${finishPill(c.finish, c.treatment)}</td><td>${condPill(c.condition)}</td><td>${esc(c.language)}</td>
      <td><span class="loc-chip">${esc(c.binder)}</span></td>
      <td class="num"><input class="qty" type="number" min="0" value="${c.qty}" data-id="${esc(c.id)}" aria-label="Quantity"></td>
      <td class="num">${priceCell(c)}</td><td class="num">${money(c.price == null ? null : c.price * c.qty)}</td></tr>`;
  }
  $('#grid tbody').innerHTML = html || `<tr><td colspan="${COLS.length + 1}" class="muted" style="text-align:center;padding:28px">No cards match these filters.</td></tr>`;
  const pageRows = rows.slice(page * PAGE, page * PAGE + PAGE);
  const sp = $('#sel-page'); if (sp) { const n = pageRows.filter((c) => invSel.has(c.id)).length; sp.checked = n > 0 && n === pageRows.length; sp.indeterminate = n > 0 && n < pageRows.length; }
  visibleIds = rows.map((c) => c.id); renderBulk(); renderViewExport(rows);
  $('#pager').innerHTML = pages > 1 ? `<button class="btn" id="prev" ${page === 0 ? 'disabled' : ''}>‹ Prev</button> Page ${page + 1} of ${pages} <button class="btn" id="next" ${page >= pages - 1 ? 'disabled' : ''}>Next ›</button>` : '';
}

// ---------- export a selection or the current view (location / set / any filter) to ManaBox
const viewLabel = () => [[...locSel].sort().join(' + '), $('#f-set').value, $('#f-rarity').value, $('#f-finish').value, $('#f-cond').value, $('#q').value.trim()].filter(Boolean).join(' ');
function renderViewExport(rows) {
  const on = viewLabel() !== '', b = $('#export-view'); b.hidden = !on;
  if (on) b.textContent = `Export this view (${rows.length} row${rows.length === 1 ? '' : 's'})`;
  b.title = on ? 'Exports only the cards matching the location, set and filters you have chosen' : '';
}
async function exportSubset(ids, label) {
  const p = await window.api.exportManabox(ids, label);
  if (p) toast(`Saved ${ids.length} row${ids.length === 1 ? '' : 's'} to ${p}`, 'good');
}
$('#export-view').onclick = () => guarded(() => exportSubset(filtered(false).map((c) => c.id), viewLabel()));
$('#bulk-export').onclick = () => guarded(() => exportSubset([...invSel], 'selected'));
// One CSV per location (ids: only those rows, or everything).
async function exportLocations(ids) {
  const r = await window.api.exportByLocation(ids);
  if (!r) return;
  const rows = r.files.reduce((n, f) => n + f.rows, 0);
  toast(`Saved ${r.files.length} location file${r.files.length === 1 ? '' : 's'} (${rows.toLocaleString()} rows) in "${r.dir.split(/[\\/]/).pop()}"`, 'good', { label: 'Show folder', fn: () => window.api.showFolder(r.dir) });
}
$('#export-locs').onclick = () => guarded(() => exportLocations());
$('#bulk-export-locs').onclick = () => guarded(() => exportLocations([...invSel]));

// ---------- bulk select / move / delete
function renderBulk() {
  const n = invSel.size, bar = $('#bulkbar'); bar.hidden = n === 0;
  if (!n) return;
  $('#bulk-count').textContent = `${n} row${n === 1 ? '' : 's'} selected`;
  const more = visibleIds.length - visibleIds.filter((id) => invSel.has(id)).length;
  $('#bulk-all').textContent = more > 0 ? `Select all ${visibleIds.length} matching the current filters` : '';
}
$('#grid').addEventListener('change', (e) => {
  if (e.target.id === 'sel-page') {
    const ids = [...document.querySelectorAll('.rowsel')].map((x) => x.dataset.id);
    ids.forEach((id) => (e.target.checked ? invSel.add(id) : invSel.delete(id))); render();
  } else if (e.target.classList.contains('rowsel')) {
    e.target.checked ? invSel.add(e.target.dataset.id) : invSel.delete(e.target.dataset.id); render();
  }
});
$('#bulk-all').onclick = (e) => { e.preventDefault(); visibleIds.forEach((id) => invSel.add(id)); render(); };
$('#bulk-clear').onclick = () => { invSel.clear(); render(); };
$('#bulk-move').onclick = () => {
  const locs = [...new Set(cards.map((c) => c.binder))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  $('#move-locs').innerHTML = locs.map((l) => `<option value="${esc(l)}">`).join('');
  $('#move-sub').textContent = `${invSel.size} row${invSel.size === 1 ? '' : 's'} will move. Matching cards already in the destination are merged.`;
  $('#move-to').value = ''; $('#movemodal').showModal(); $('#move-to').focus();
};
$('#move-cancel').onclick = () => $('#movemodal').close();
$('#move-ok').onclick = () => {
  const to = $('#move-to').value.trim(); if (!to) { $('#move-to').focus(); return; }
  const n = invSel.size; $('#movemodal').close();
  guarded(async () => { setCards(await window.api.moveCards([...invSel], to)); loadSnapshots(); invSel.clear(); render(); toast(`Moved ${n} row${n === 1 ? '' : 's'} to ${to}. Export for ManaBox to sync.`, 'good'); });
};
$('#move-to').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#move-ok').click(); });
$('#bulk-delete').onclick = () => {
  const n = invSel.size;
  if (!confirm(`Delete ${n} row${n === 1 ? '' : 's'} from your inventory? This removes them from Goblin Wizard (your CSV files and ManaBox are not touched). A snapshot is saved first, so you can undo this from Snapshots.`)) return;
  guarded(async () => { setCards(await window.api.removeCards([...invSel])); loadSnapshots(); invSel.clear(); render(); toast(`Deleted ${n} row${n === 1 ? '' : 's'}.`, 'good'); });
};

// ---------- locations: pick several (Ctrl/⌘-click toggles one, Shift-click picks a range), rename, merge
const MOD = /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl';
$('#loc-hint').textContent = `${MOD}-click or Shift-click to pick several. Double-click one to rename it.`;
const locNames = () => [...document.querySelectorAll('#locations li[data-loc]')].map((li) => li.dataset.loc).filter(Boolean);
const copiesIn = (l) => cards.filter((c) => c.binder === l).reduce((n, c) => n + c.qty, 0);
$('#locations').addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); }); // no text selection on Shift-click
$('#locations').addEventListener('click', (e) => {
  const li = e.target.closest('li'); if (!li) return;
  const l = li.dataset.loc, add = e.metaKey || e.ctrlKey;
  if (!l) { locSel.clear(); locAnchor = ''; }
  else if (e.shiftKey && locAnchor) {
    const names = locNames(), a = names.indexOf(locAnchor), b = names.indexOf(l);
    if (!add) locSel.clear();
    if (a < 0) locSel.add(l); else names.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((n) => locSel.add(n));
  } else if (add) { locSel.has(l) ? locSel.delete(l) : locSel.add(l); locAnchor = l; }
  else { locSel.clear(); locSel.add(l); locAnchor = l; }
  page = 0; render();
});
$('#locations').addEventListener('dblclick', (e) => { const li = e.target.closest('li[data-loc]'); if (li && li.dataset.loc) openLocEdit([li.dataset.loc]); });
function renderLocActions() {
  const n = locSel.size;
  $('#loc-actions').hidden = n === 0;
  $('#loc-rename').hidden = n !== 1;
  $('#loc-merge').hidden = n < 2;
  $('#loc-merge').textContent = `Merge ${n} locations…`;
  $('#loc-hint').hidden = locNames().length < 2;
}
let locEdit = []; // the locations the open dialog renames or merges
function openLocEdit(names) {
  locEdit = names;
  const merge = names.length > 1, total = names.reduce((n, l) => n + copiesIn(l), 0);
  $('#loc-title').textContent = merge ? `Merge ${names.length} locations` : 'Rename location';
  $('#loc-sub').textContent = merge
    ? `All ${total.toLocaleString()} cards in ${names.join(', ')} go into one location, named below. Identical cards are combined into one row. A snapshot is saved first, so you can undo this from Snapshots.`
    : `${total.toLocaleString()} card${total === 1 ? '' : 's'}. Typing the name of another location merges the two.`;
  const options = merge ? names : [...new Set(cards.map((c) => c.binder))].filter((l) => l !== names[0]).sort();
  $('#loc-names').innerHTML = options.map((l) => `<option value="${esc(l)}">`).join('');
  $('#loc-to').value = merge ? [...names].sort((a, b) => copiesIn(b) - copiesIn(a))[0] : names[0];
  $('#loc-ok').textContent = merge ? 'Merge' : 'Rename';
  $('#locmodal').showModal(); $('#loc-to').select();
}
$('#loc-rename').onclick = () => openLocEdit([...locSel]);
$('#loc-merge').onclick = () => openLocEdit(locNames().filter((l) => locSel.has(l)));
$('#loc-cancel').onclick = () => $('#locmodal').close();
$('#loc-to').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#loc-ok').click(); } });
$('#loc-ok').onclick = () => {
  const names = locEdit, to = $('#loc-to').value.trim();
  if (!to) { $('#loc-to').focus(); return; }
  if (names.length === 1 && to === names[0]) { $('#locmodal').close(); return; }
  const into = names.length === 1 && cards.some((c) => c.binder === to);
  if (into && !confirm(`"${to}" already exists. Merge "${names[0]}" into it?\n\nIdentical cards are combined into one row. A snapshot is saved first, so you can undo this from Snapshots.`)) return;
  $('#locmodal').close();
  guarded(async () => {
    const r = await window.api.renameLocations(names, to);
    locSel.clear(); locSel.add(to); locAnchor = to;
    if (recSel && names.some((l) => recSel.has(l))) { names.forEach((l) => recSel.delete(l)); recSel.add(to); }
    setCards(r.cards); loadSnapshots();
    toast(names.length > 1 || into ? `Merged ${names.join(', ')} into ${to}. Export for ManaBox to sync.` : `Renamed ${names[0]} to ${to}. Export for ManaBox to sync.`, 'good');
  });
};

document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button, .tab').forEach((e) => e.classList.remove('active'));
  b.classList.add('active'); $('#' + b.dataset.tab).classList.add('active');
}));
$('#grid').addEventListener('click', (e) => {
  const th = e.target.closest('th'); if (!th || !th.dataset.k) return;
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

// Prices are Mana Pool's market price; a card Mana Pool has none for falls back to TCGplayer's, marked with a dagger.
function priceCell(c) {
  if (c.price == null) return money(null);
  if (c.priceSource === 'tcgplayer') return `<span class="price-alt" title="TCGplayer market price: Mana Pool has no market price for this card">${money(c.price)}<sup>†</sup></span>`;
  if (c.priceSource === 'manapool') return `<span title="Mana Pool market price">${money(c.price)}</span>`;
  return `<span class="price-alt" title="Old TCGplayer price: click Refresh prices for Mana Pool's">${money(c.price)}</span>`;
}

// ---------- importing (button + drag & drop)
async function doImport(paths) {
  await guarded(async () => {
    const r = await window.api.importLocations(paths);
    if (!r) return;
    setCards(r.cards); loadSnapshots();
    if (r.snapshotWarning) toast(r.snapshotWarning, 'error', { label: 'View log', fn: openLog });
    const ok = r.results.filter((x) => !x.error), bad = r.results.filter((x) => x.error);
    if (ok.length) toast(`Imported ${ok.length} location${ok.length > 1 ? 's' : ''}: ${ok.map((x) => `${x.location} (${x.copies}${x.files.length > 1 ? ` from ${x.files.length} files` : ''})`).join(', ')}`, 'good');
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
  status('Fetching prices…'); const r = await window.api.refreshPrices(); setCards(r.cards); status('');
  if (r.warning) { toast(`${r.updated.toLocaleString()} prices were updated and saved, then the refresh stopped: ${r.warning} Click Refresh prices to continue.`, 'error', { label: 'View log', fn: openLog }); refreshLogBadge(); }
  else toast('Prices updated', 'good');
}).finally(() => status(''));

// ---------- orders
const DONE = /shipped|delivered|refunded|replaced/;
const isRefunded = (o) => /refunded/.test(o.status); // its cards usually stay with you, so it is only picked by hand
const selectedIds = () => orders.filter((o) => selected.has(o.id)).map((o) => o.id);
const orderText = (o) => [o.label, o.id, o.customer, ...o.items.map((i) => i.name)].join(' ').toLowerCase();
function cardHits(o) {
  const terms = $('#oq').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return '';
  const hit = o.items.filter((i) => terms.some((w) => i.name.toLowerCase().includes(w)));
  return hit.length ? `<div class="small" style="color:var(--acc)">${hit.slice(0, 4).map((i) => `${i.qty}× ${esc(i.name)}`).join(', ')}${hit.length > 4 ? ` +${hit.length - 4} more` : ''}</div>` : '';
}
function visibleOrders() {
  const terms = $('#oq').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length ? orders.filter((o) => { const t = orderText(o); return terms.every((w) => t.includes(w)); }) : orders;
}
function renderOrders() { renderOrderList(); refreshPull(); }
function renderOrderList() {
  $('#orders-empty').hidden = orders.length > 0; $('#orders-tools').hidden = orders.length === 0; $('#orders-search-row').hidden = orders.length === 0;
  const shown = visibleOrders();
  $('#oq-count').textContent = shown.length === orders.length ? '' : `${shown.length} of ${orders.length} orders`;
  $('#orders-list').innerHTML = (shown.length ? shown : []).map((o) => `<div class="order ${selected.has(o.id) ? 'sel' : ''} ${o.applied ? 'applied' : ''}" data-id="${esc(o.id)}">
    <input type="checkbox" ${selected.has(o.id) ? 'checked' : ''} aria-label="Select order">
    <div class="main"><div class="lab">${esc(o.label || o.id)}</div>${cardHits(o)}<div class="muted small">${o.customer ? esc(o.customer) + ' · ' : ''}${esc(o.createdAt.slice(0, 10))} · ${o.items.reduce((n, i) => n + i.qty, 0)} cards${o.otherItems ? ` · +${o.otherItems} non-card` : ''}</div></div>
    ${o.applied ? `<div class="tags">${isRefunded(o) ? '<span class="pill bad">refunded</span>' : ''}<span class="pill good">Removed from inventory</span>${o.canPutBack ? '<button class="btn put-back" type="button" title="Put this order’s cards back into your inventory">Put back</button>' : ''}</div>` : `<span class="pill ${DONE.test(o.status) ? '' : 'bad'}">${esc(o.status)}</span>`}</div>`).join('');
  const n = orders.filter((o) => !o.applied && !DONE.test(o.status)).length;
  $('#order-badge').hidden = !n; $('#order-badge').textContent = n;
  if (!shown.length && orders.length) $('#orders-list').innerHTML = '<div class="muted small" style="padding:14px">No orders match that search.</div>';
}
$('#oq').addEventListener('input', renderOrderList);
// Ticked pick-sheet lines, remembered by what the line says, so a rebuilt sheet keeps its ticks. A line whose copies or
// orders changed is a different line and comes back unticked.
const pickedLines = new Set();
const lineKey = (l) => JSON.stringify([l.location, l.scryfallId, l.name, l.setCode, l.number, l.finish, l.condition, l.wantedCondition, l.orders]);
let pullSeq = 0;
async function refreshPull() {
  const ids = selectedIds(), seq = ++pullSeq;
  $('#orders-summary').textContent = `${ids.length} of ${orders.length} selected`;
  const lines = ids.length ? await window.api.pullList(ids) : [];
  if (seq !== pullSeq) return; // the selection changed while this was on its way
  const total = lines.reduce((n, l) => n + l.qty, 0), locs = new Set(lines.filter((l) => !l.shortfall).map((l) => l.location)).size;
  $('#pull-title').textContent = ids.length ? `Pick sheet · ${ids.length} order${ids.length > 1 ? 's' : ''} · ${total} cards · ${locs} location${locs === 1 ? '' : 's'}` : 'Pick sheet';
  $('#pull-empty').hidden = lines.length > 0; $('#pull-grid').hidden = lines.length === 0;
  ['#print-pull', '#export-pull', '#export-pack', '#apply-orders'].forEach((s) => { $(s).disabled = !lines.length; });
  pullLines = lines; $('#pull-search-row').hidden = !lines.length;
  let html = '', last = null, g = -1;
  lines.forEach((l, i) => {
    if (l.location !== last) {
      last = l.location; g++;
      const t = lines.filter((x) => x.location === l.location).reduce((n, x) => n + x.qty, 0);
      html += `<tr class="group ${l.shortfall ? 'short' : ''}" data-g="${g}"><td colspan="7">${l.shortfall ? '⚠ Not in inventory' : '📍 ' + esc(l.location)} · ${t} card${t > 1 ? 's' : ''}</td></tr>`;
    }
    const sub = l.condition !== l.wantedCondition && !l.shortfall;
    const done = pickedLines.has(lineKey(l));
    html += `<tr class="${l.shortfall ? 'short' : ''}${done ? ' done' : ''}" data-i="${i}" data-g="${g}"><td class="tick"><input type="checkbox" class="pick" ${done ? 'checked' : ''} aria-label="Picked"></td><td class="num"><b>${l.qty}</b></td>
      <td class="name">${esc(l.name)} ${finishPill(l.finish)}</td><td>${esc(l.setCode.toUpperCase())}</td><td>${esc(l.number)}</td>
      <td>${condPill(l.condition)}${sub ? ` <span class="pill sub" title="Order was ${esc(l.wantedCondition)}">sub</span>` : ''}</td><td>${esc(l.orders)}</td></tr>`;
  });
  $('#pull-grid tbody').innerHTML = html;
  applyPullSearch();
  loadPullPictures(lines);
}
// Pick-sheet lines come from orders, so they carry only the Scryfall id: their pictures are looked up in the background.
async function loadPullPictures(lines) {
  const need = lines.filter((l) => l.scryfallId && !Array.isArray(l.images));
  if (!need.length) return;
  need.forEach((l) => { l.imagesLoading = true; });
  try {
    const got = await window.api.cardImages([...new Set(need.map((l) => l.scryfallId))]);
    for (const l of need) l.images = got[l.scryfallId] || [];
  } catch (err) {
    for (const l of need) l.images = undefined;
    window.api.logRenderer('warn', 'card pictures for the pick sheet: ' + err.message);
  } finally {
    need.forEach((l) => { l.imagesLoading = false; });
    if (peekCard && need.includes(peekCard) && !peek.hidden) showPeek();
  }
}
// Pick sheet search: hides the lines that don't match (card, set, number, location or order) without rebuilding the
// table, so ticked boxes stay ticked. Printing and the CSVs always include the whole sheet.
let pullLines = [];
function applyPullSearch() {
  const q = $('#pq').value, idx = pullLines.map((l, i) => i);
  const r = CardSearch.search(idx, q, (i) => { const l = pullLines[i]; return CardSearch.prepare({ text: [l.name, l.location, l.orders], codes: [l.setCode, l.number] }); });
  const show = new Set(r.rows), groups = new Set();
  for (const tr of $('#pull-grid tbody').querySelectorAll('tr[data-i]')) {
    const on = show.has(+tr.dataset.i); tr.classList.toggle('search-hidden', !on); if (on) groups.add(tr.dataset.g);
  }
  for (const tr of $('#pull-grid tbody').querySelectorAll('tr.group')) tr.classList.toggle('search-hidden', !groups.has(tr.dataset.g));
  $('#pq-count').textContent = !q.trim() ? '' : !show.size ? 'No lines match.' : `${show.size} of ${pullLines.length} lines${CardSearch.tierNote(r.tier) ? ' · ' + CardSearch.tierNote(r.tier) : ''}`;
}
$('#pq').addEventListener('input', applyPullSearch);
$('#pull-grid').addEventListener('change', (e) => {
  if (!e.target.classList.contains('pick')) return;
  const tr = e.target.closest('tr'), k = lineKey(pullLines[+tr.dataset.i]);
  tr.classList.toggle('done', e.target.checked);
  if (e.target.checked) pickedLines.add(k); else pickedLines.delete(k);
});
$('#orders-list').addEventListener('click', (e) => {
  const row = e.target.closest('.order'); if (!row) return;
  const id = row.dataset.id;
  if (e.target.closest('.put-back')) { const o = orders.find((x) => x.id === id); putOrderBack(id, o.label || o.id); return; }
  selected.has(id) ? selected.delete(id) : selected.add(id); renderOrders();
});
$('#sel-all').onclick = (e) => { e.preventDefault(); visibleOrders().filter((o) => !o.applied && !isRefunded(o)).forEach((o) => selected.add(o.id)); renderOrders(); };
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
  const back = orders.filter((o) => ids.includes(o.id) && !o.applied && isRefunded(o)).length;
  const warn = back ? `\n\n${back} of them ${back === 1 ? 'was' : 'were'} refunded. Only continue if those cards really left your stock.` : '';
  if (!confirm(`Remove the cards from ${ids.length} order(s) from your inventory?${warn}\n\nOrders already removed are skipped. A snapshot is saved first, so you can undo this from Snapshots.`)) return;
  guarded(async () => {
    const r = await window.api.applyOrders(ids); setCards(r.cards); loadSnapshots();
    pickedLines.clear();
    orders.forEach((o) => { if (ids.includes(o.id)) { if (!o.applied) o.canPutBack = true; o.applied = true; selected.delete(o.id); } }); renderOrders();
    toast(`Inventory updated (${r.applied} order${r.applied === 1 ? '' : 's'}). Export for ManaBox to sync.`, 'good');
    if (r.unmatched.length) modal('Not found in inventory', '<p>These were not subtracted:</p><ul>' + r.unmatched.map((u) => `<li>${esc(u.order)}: ${esc(u.name)} (${esc(u.setCode)} ${esc(u.number)}) ×${u.missing}</li>`).join('') + '</ul>');
  });
};

// Putting one removed order's cards back, from its row in the list or from the dialog (which needs no fetch: a cancelled
// order may no longer be in Mana Pool's list).
const cardLine = (c) => `${c.qty}× ${esc(c.name)} (${esc(String(c.setCode).toUpperCase())} ${esc(c.number)}) ${finishPill(c.finish)} ${condPill(c.condition)}`;
let removedOrders = [];
function renderRemoved() {
  const terms = $('#removed-q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = removedOrders.filter((o) => { const t = [o.label, o.id, ...o.cards.map((c) => c.name)].join(' ').toLowerCase(); return terms.every((w) => t.includes(w)); });
  $('#removed-list').innerHTML = shown.map((o) => `<li data-id="${esc(o.id)}"><div class="main"><b>${esc(o.label)}</b> <span class="muted small">removed ${esc(when(o.at))}</span>
    <div class="small">${o.cards.slice(0, 6).map((c) => `${c.qty}× ${esc(c.name)}`).join(', ') || 'None of its cards were in your inventory'}${o.cards.length > 6 ? ` +${o.cards.length - 6} more` : ''}</div></div>
    <button class="btn" type="button">Put back</button></li>`).join('') || `<li class="muted small">${removedOrders.length ? 'No orders match that search.' : 'Nothing to put back yet. Orders you remove from now on are listed here. For older ones, edit the quantities in the Inventory.'}</li>`;
}
function putOrderBack(id, label) {
  if (!confirm(`Put the cards from order ${label} back into your inventory?\n\nThe order will count as not removed. A snapshot is saved first, so you can undo this from Snapshots.`)) return;
  return guarded(async () => {
    const r = await window.api.putBackOrder(id);
    setCards(r.cards); loadSnapshots(); removedOrders = r.removed;
    const o = orders.find((x) => x.id === id); if (o) { o.applied = false; o.canPutBack = false; }
    pickedLines.clear(); renderOrders(); $('#removedmodal').close();
    if (r.back.length) modal(`Order ${label} was put back`, `<p>Return these cards to their locations, then export for ManaBox to sync:</p><ul>${r.back.map((c) => `<li>${cardLine(c)} → <b>${esc(c.location)}</b></li>`).join('')}</ul>`);
    else toast(`Order ${label} counts as not removed. None of its cards had been in your inventory.`, 'good');
  });
}
$('#removed-open').onclick = () => guarded(async () => { removedOrders = await window.api.removedOrders(); $('#removed-q').value = ''; renderRemoved(); $('#removedmodal').showModal(); });
$('#removed-close').onclick = () => $('#removedmodal').close();
$('#removed-q').addEventListener('input', renderRemoved);
$('#removed-list').addEventListener('click', (e) => { const li = e.target.closest('li[data-id]'); if (li && e.target.closest('button')) putOrderBack(li.dataset.id, removedOrders.find((o) => o.id === li.dataset.id).label); });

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

// ---------- snapshots (sidebar block + Snapshots tab)
let snaps = [], snapSel = null;
const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const showTab = (name) => document.querySelector(`nav button[data-tab="${name}"]`).click();
async function loadSnapshots() { snaps = await window.api.listSnapshots(); renderSnapSide(); renderSnapList(); }
function renderSnapSide() {
  const l = snaps[0];
  $('#snap-side-note').textContent = l ? `Last saved ${ago(l.createdAt)} · ${snaps.length} kept` : 'None yet. One is saved after each upload.';
}
function renderSnapList() {
  const groups = [['manual', 'Saved by you'], ['import', 'Uploads (last 5 kept)'], ['orders', 'Before removing orders or putting one back (last 10 kept)'], ['edit', 'Before uploads, moves, deletes and merges (last 10 kept)'], ['invoice', 'Before finishing or voiding an invoice (last 10 kept)'], ['restore', 'Before the last restore']];
  const html = groups.map(([kind, title]) => {
    const items = snaps.filter((x) => x.kind === kind);
    return items.length ? `<li class="snap-head"><h5>${title}</h5></li>` + items.map((x) => `<li class="snap-item ${x.id === snapSel ? 'active' : ''}" data-id="${esc(x.id)}" tabindex="0" role="button" aria-pressed="${x.id === snapSel}">
      <span class="when">${esc(when(x.createdAt))}</span><button class="del" data-del="${esc(x.id)}" type="button" aria-label="Delete this snapshot">Delete</button>
      <span class="what" title="${esc(x.label)}">${esc(x.label)} · ${x.copies.toLocaleString()} card${x.copies === 1 ? '' : 's'} · ${x.locations} location${x.locations === 1 ? '' : 's'} · ${money(x.value)}</span></li>`).join('') : '';
  }).join('');
  $('#snap-list').innerHTML = html || '<li class="muted small">No snapshots yet. One is saved automatically after each CSV upload, or save one now.</li>';
}
const SUMMARY = [['copies', 'cards'], ['rows', 'unique rows'], ['locations', 'locations'], ['value', 'est. value']];
function renderDiff(meta, d, applied, undoId) {
  $('#snap-diff-empty').hidden = true; $('#snap-diff').hidden = false;
  $('#snap-diff-title').textContent = (applied ? 'Restored: ' : '') + when(meta.createdAt);
  $('#snap-diff-sub').textContent = applied
    ? `"${meta.label}" is now your inventory. These changes were applied. Your previous inventory was saved first, so you can undo this.`
    : d.same ? `"${meta.label}" is identical to your current inventory. Nothing would change.`
      : `"${meta.label}". If you replace your current inventory with this snapshot, these are the changes.`;
  $('#snap-restore').hidden = applied || d.same;
  $('#snap-undo').hidden = !(applied && undoId); $('#snap-undo').dataset.id = undoId || '';
  const fmt = (k, v) => (k === 'value' ? money(v) : v.toLocaleString());
  $('#snap-totals').innerHTML = SUMMARY.map(([k, l]) => {
    const from = d.current[k], to = d.target[k], delta = Math.round((to - from) * 100) / 100;
    const dz = delta ? `<span class="delta ${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : '−'}${fmt(k, Math.abs(delta))}</span>` : '';
    return `<div class="stat"><div class="v">${fmt(k, to)}${dz}</div><div class="l">${l} · ${applied ? 'was' : 'now'} ${fmt(k, from)}</div></div>`;
  }).join('');
  const group = (g, tag, cls, title) => !g.total ? '' : `<div class="diff-group"><h4><span class="diff-tag ${cls}">${tag}</span>${title} (${g.total.toLocaleString()})</h4>
    <div class="table-wrap"><table><thead><tr><th>Card</th><th>Set</th><th>#</th><th>Finish</th><th>Cond.</th><th>Location</th><th class="num">Qty</th></tr></thead><tbody>${
    g.items.map((r) => `<tr><td class="name">${esc(r.name)}</td><td>${esc(String(r.setCode).toUpperCase())}</td><td>${esc(r.number)}</td><td>${finishPill(r.finish)}</td><td>${condPill(r.condition)}</td><td><span class="loc-chip">${esc(r.location)}</span></td><td class="qty">${r.from} → ${r.to}</td></tr>`).join('')
    }</tbody></table></div>${g.total > g.items.length ? `<p class="muted small">Showing the first ${g.items.length} of ${g.total.toLocaleString()}.</p>` : ''}</div>`;
  const verb = applied ? ['Added back', 'Removed', 'Quantity changed'] : ['Would be added back', 'Would be removed', 'Quantity would change'];
  $('#snap-changes').innerHTML = (applied ? '<div class="snap-done">Restore complete.</div>' : '') +
    group(d.added, '+', 'add', verb[0]) + group(d.removed, '−', 'rem', verb[1]) + group(d.changed, '±', 'chg', verb[2]);
}
async function selectSnapshot(id) {
  snapSel = id; renderSnapList();
  await guarded(async () => { const r = await window.api.snapshotDiff(id); renderDiff(r.meta, r.diff, false); });
}
async function restoreSnapshot(id, isUndo) {
  const meta = snaps.find((x) => x.id === id);
  const cur = cards.reduce((n, c) => n + c.qty, 0);
  const msg = isUndo
    ? `Undo the restore and put back the inventory you had before it (${meta ? meta.copies.toLocaleString() : '?'} cards)?`
    : `Replace your current inventory (${cur.toLocaleString()} cards) with the snapshot from ${meta ? when(meta.createdAt) : 'this date'} (${meta ? meta.copies.toLocaleString() : '?'} cards)?\n\nYour current inventory is saved first, so you can undo this.`;
  if (!confirm(msg)) return;
  await guarded(async () => {
    const r = await window.api.restoreSnapshot(id);
    orders = r.orders; renderOrders(); // which orders count as removed comes from the snapshot too
    setCards(r.cards); snaps = r.snapshots; snapSel = null; renderSnapSide(); renderSnapList();
    renderDiff(r.restored, r.diff, true, r.undoId);
    toast(isUndo ? 'Restore undone.' : `Inventory replaced with the snapshot from ${when(r.restored.createdAt)}.`, 'good');
  });
}
$('#snap-list').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    const m = snaps.find((x) => x.id === del.dataset.del);
    if (!confirm(`Delete the snapshot from ${m ? when(m.createdAt) : 'this date'}? This cannot be undone.`)) return;
    guarded(async () => { snaps = await window.api.deleteSnapshot(del.dataset.del); if (snapSel === del.dataset.del) { snapSel = null; $('#snap-diff').hidden = true; $('#snap-diff-empty').hidden = false; } renderSnapSide(); renderSnapList(); });
    return;
  }
  const li = e.target.closest('.snap-item'); if (li) selectSnapshot(li.dataset.id);
});
$('#snap-list').addEventListener('keydown', (e) => { const li = e.target.closest('.snap-item'); if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectSnapshot(li.dataset.id); } });
$('#snap-restore').onclick = () => snapSel && restoreSnapshot(snapSel, false);
$('#snap-undo').onclick = () => $('#snap-undo').dataset.id && restoreSnapshot($('#snap-undo').dataset.id, true);
const saveSnapshot = (name) => guarded(async () => { snaps = await window.api.createSnapshot(name); renderSnapSide(); renderSnapList(); toast('Snapshot saved.', 'good'); });
$('#snap-save').onclick = async () => { await saveSnapshot($('#snap-name').value); $('#snap-name').value = ''; };
$('#snap-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#snap-save').click(); });
$('#snap-quick').onclick = () => saveSnapshot('');
$('#snap-open').onclick = () => showTab('snapshots');
$('#snap-folder').onclick = () => window.api.openSnapshotFolder();
document.querySelector('nav button[data-tab="snapshots"]').addEventListener('click', () => guarded(async () => {
  await loadSnapshots();
  if (snapSel && snaps.some((x) => x.id === snapSel)) selectSnapshot(snapSel);
}));

// ---------- invoices (Invoices tab). Prices typed here are what the buyer pays, sales tax included.
let invList = [], invCur = null, invSaveTimer = 0, invSaving = null;
const c$ = (c) => (c == null ? '—' : money(c / 100));
const plainCents = (c) => (c == null ? '' : (c / 100).toFixed(2));
const invDraft = () => invCur && invCur.invoice.status === 'draft';
const invRate = () => (invCur.invoice.status === 'draft' ? invCur.settings.taxRate : invCur.invoice.taxRate);
const invTotals = () => (invDraft() ? InvoiceMath.compute(invCur.invoice, invCur.settings.taxRate) : invCur.invoice.totals);
const invWhen = (i) => when(i.finalizedAt || i.createdAt);

async function loadInvoices() { invList = await window.api.listInvoices(); renderInvList(); }
function renderInvList() {
  const groups = [['draft', 'Drafts'], ['final', 'Finished'], ['void', 'Voided']];
  const sel = invCur && invCur.invoice.id;
  $('#inv-list').innerHTML = groups.map(([st, title]) => {
    const items = invList.filter((i) => i.status === st);
    return items.length ? `<li class="snap-head"><h5>${title}</h5></li>` + items.map((i) => `<li class="snap-item inv-item ${i.id === sel ? 'active' : ''}" data-id="${esc(i.id)}" tabindex="0" role="button">
      <span class="when">${esc(i.number || 'Draft')}${i.buyer ? ' · ' + esc(i.buyer) : ''}</span><span class="muted small">${c$(i.total)}</span>
      <span class="what">${esc(invWhen(i))} · ${i.lines} card line${i.lines === 1 ? '' : 's'}</span></li>`).join('') : '';
  }).join('') || '<li class="muted small">No invoices yet.</li>';
}
$('#inv-list').addEventListener('click', (e) => { const li = e.target.closest('.inv-item'); if (li) guarded(() => openInvoice(li.dataset.id)); });
$('#inv-list').addEventListener('keydown', (e) => { const li = e.target.closest('.inv-item'); if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); guarded(() => openInvoice(li.dataset.id)); } });

async function openInvoice(id) { await flushInvoiceSave(); invCur = await window.api.getInvoice(id); showInvoice(); renderInvList(); }
function showInvoice() {
  const inv = invCur.invoice, draft = invDraft();
  $('#inv-empty').hidden = true; $('#inv-tax').hidden = true; $('#inv-edit').hidden = false;
  $('#inv-title').textContent = inv.number || 'Draft invoice';
  $('#inv-status').textContent = { draft: 'Draft', final: 'Finished', void: 'Voided' }[inv.status];
  $('#inv-status').className = 'pill ' + (inv.status === 'final' ? 'good' : inv.status === 'void' ? 'bad' : '');
  $('#inv-sub').textContent = draft ? `Started ${when(inv.createdAt)}. Finishing it takes the cards out of your inventory (a snapshot is saved first).`
    : inv.status === 'final' ? `Finished ${when(inv.finalizedAt)}. Its cards were taken out of your inventory. Void it to put them back.`
      : `Voided ${when(inv.voidedAt)}. Its cards were put back in your inventory.`;
  for (const [id, show] of [['#inv-delete', inv.status !== 'final'], ['#inv-void', inv.status === 'final'], ['#inv-finish', draft], ['#inv-save-pdf', !draft]]) $(id).hidden = !show;
  $('#inv-rule').hidden = !draft;
  $('#inv-pct').value = inv.rule.pct; $('#inv-step').value = String(inv.rule.step); $('#inv-min').value = plainCents(inv.rule.min);
  $('#inv-tax-name').textContent = draft ? invCur.settings.taxLabel : inv.taxLabel;
  $('#inv-buyer').value = inv.buyer.name; $('#inv-contact').value = inv.buyer.contact; $('#inv-payment').value = inv.payment; $('#inv-note').value = inv.note;
  for (const id of ['#inv-buyer', '#inv-contact', '#inv-payment', '#inv-note']) $(id).disabled = !draft;
  renderInvLines(); renderInvTotals(true);
}
function renderInvLines() {
  const inv = invCur.invoice, draft = invDraft();
  $('#inv-lines').innerHTML = `<thead><tr><th>Card</th><th>Set</th><th>Cond.</th><th>From</th><th class="num">Qty</th><th class="num">Market</th><th class="num">Your price</th><th class="num">Before tax</th><th class="num">vs market</th><th></th></tr></thead><tbody>${
    inv.lines.map((l) => `<tr data-line="${esc(l.lineId)}"><td class="name">${esc(l.name)} ${finishPill(l.finish, l.treatment)}</td><td>${esc(String(l.setCode).toUpperCase())} ${esc(l.number)}</td>
      <td>${condPill(l.condition)}</td><td><span class="loc-chip">${esc(l.binder)}</span></td>
      <td class="num">${draft ? `<input class="qty" type="number" min="1" step="1" value="${l.qty}" aria-label="Quantity"><span class="warn-text stock"></span>` : l.qty}</td>
      <td class="num">${c$(l.marketCents)}</td>
      <td class="num">${draft ? `<input class="price ${l.priceCents != null ? 'set' : ''}" type="text" inputmode="decimal" value="${plainCents(l.priceCents)}" aria-label="Your price, tax included"><button class="reset" type="button" title="Go back to the rule's price" ${l.priceCents == null ? 'hidden' : ''}>↺</button>` : '<span class="unit"></span>'}</td>
      <td class="num pre"></td><td class="num vs muted"></td><td>${draft ? '<button class="x" type="button" title="Take this card off the invoice" aria-label="Remove">✕</button>' : ''}</td></tr>`).join('')
  }</tbody>`;
}
function renderInvTotals(rebuild) {
  const t = invTotals(), draft = invDraft(), inv = invCur.invoice;
  const byLine = new Map(t.lines.map((l) => [l.lineId, l]));
  for (const tr of document.querySelectorAll('#inv-lines tbody tr')) {
    const l = inv.lines.find((x) => x.lineId === tr.dataset.line), m = byLine.get(tr.dataset.line);
    if (!l || !m) continue;
    tr.classList.toggle('missing', m.missing);
    const price = tr.querySelector('input.price');
    if (price) price.placeholder = m.missing ? 'Type a price' : (InvoiceMath.rulePrice(l.marketCents, inv.rule) / 100).toFixed(2);
    const unit = tr.querySelector('.unit'); if (unit) unit.textContent = c$(m.unit);
    tr.querySelector('.pre').textContent = m.missing ? '—' : c$(m.preEach) + (m.qty > 1 ? ` ×${m.qty}` : '');
    tr.querySelector('.vs').textContent = m.missing || !l.marketCents ? '—' : Math.round((m.preEach / l.marketCents) * 100) + '%';
    const stock = tr.querySelector('.stock');
    if (stock) { const have = invCur.stock[l.lineId]; stock.textContent = have == null ? 'not in inventory' : m.qty > have ? `only ${have} in stock` : ''; }
  }
  if (rebuild) {
    $('#inv-totals').innerHTML = `<div class="r"><span>Cards</span><span id="it-cards"></span></div>
      <div class="r"><span>Your prices</span><span id="it-gross"></span></div>
      <div class="r"><span class="disc">Discount ${draft ? `<input id="it-disc" type="text" inputmode="decimal" aria-label="Discount"><select id="it-disc-type" aria-label="Discount type"><option value="percent">%</option><option value="amount">$</option></select>` : ''}</span><span id="it-disc-v"></span></div>
      <div class="r grand"><span>Buyer pays</span><span id="it-total"></span></div>
      <div class="sep"></div>
      <div class="r muted"><span>Before tax</span><span id="it-sub"></span></div>
      <div class="r muted"><span id="it-tax-l"></span><span id="it-tax"></span></div>
      <div class="r muted small" id="it-missing"></div>`;
    if (draft) { $('#it-disc').value = inv.discount.value || ''; $('#it-disc-type').value = inv.discount.type; }
  }
  $('#it-cards').textContent = t.cards; $('#it-gross').textContent = c$(t.gross);
  $('#it-disc-v').textContent = t.discount ? '−' + c$(t.discount) : '—';
  $('#it-total').textContent = c$(t.total); $('#it-sub').textContent = c$(t.subtotal);
  $('#it-tax-l').textContent = `${draft ? invCur.settings.taxLabel : inv.taxLabel} (${invRate()}%)`; $('#it-tax').textContent = c$(t.tax);
  $('#it-missing').textContent = t.missing ? `${t.missing} card${t.missing === 1 ? ' needs' : 's need'} a price (no market price to start from).` : '';
  $('#inv-finish').disabled = !inv.lines.length || t.missing > 0;
}

// Edits update the totals at once and save shortly after typing stops.
function invEdited() {
  renderInvTotals(false);
  clearTimeout(invSaveTimer); invSaveTimer = setTimeout(() => { flushInvoiceSave(); }, 350);
}
async function flushInvoiceSave() {
  clearTimeout(invSaveTimer);
  if (!invDraft()) return;
  const inv = invCur.invoice;
  invSaving = window.api.saveInvoice(inv.id, { buyer: inv.buyer, payment: inv.payment, note: inv.note, rule: inv.rule, discount: inv.discount, lines: inv.lines.map(({ lineId, qty, priceCents }) => ({ lineId, qty, priceCents })) });
  try { const r = await invSaving; invCur.stock = r.stock; const li = invList.find((x) => x.id === inv.id); if (li) { li.total = InvoiceMath.compute(inv, invCur.settings.taxRate).total; li.lines = inv.lines.length; li.buyer = inv.buyer.name; renderInvList(); } }
  finally { invSaving = null; }
}
$('#inv-lines').addEventListener('input', (e) => {
  if (!invDraft()) return;
  const tr = e.target.closest('tr[data-line]'), l = tr && invCur.invoice.lines.find((x) => x.lineId === tr.dataset.line);
  if (!l) return;
  if (e.target.classList.contains('qty')) l.qty = Math.max(1, Math.floor(+e.target.value || 1));
  if (e.target.classList.contains('price')) {
    const v = e.target.value.trim(), c = v === '' ? null : InvoiceMath.toCents(v);
    e.target.classList.toggle('bad', v !== '' && c == null);
    if (v !== '' && c == null) return;
    l.priceCents = c; e.target.classList.toggle('set', c != null); tr.querySelector('.reset').hidden = c == null;
  }
  invEdited();
});
$('#inv-lines').addEventListener('click', (e) => {
  if (!invDraft()) return;
  const tr = e.target.closest('tr[data-line]'); if (!tr) return;
  const inv = invCur.invoice, l = inv.lines.find((x) => x.lineId === tr.dataset.line);
  if (e.target.closest('.x')) { inv.lines = inv.lines.filter((x) => x !== l); tr.remove(); invEdited(); }
  if (e.target.closest('.reset')) { l.priceCents = null; const i = tr.querySelector('input.price'); i.value = ''; i.classList.remove('set'); e.target.closest('.reset').hidden = true; invEdited(); }
});
const ruleFrom = () => ({ pct: Math.max(1, +$('#inv-pct').value || 100), step: +$('#inv-step').value, min: InvoiceMath.toCents($('#inv-min').value || 0) || 0 });
for (const id of ['#inv-pct', '#inv-step', '#inv-min']) $(id).addEventListener('input', () => { if (invDraft()) { invCur.invoice.rule = ruleFrom(); invEdited(); } });
$('#inv-reset-all').onclick = () => { if (!invDraft()) return; invCur.invoice.lines.forEach((l) => { l.priceCents = null; }); renderInvLines(); invEdited(); };
$('#inv-totals').addEventListener('input', () => {
  if (!invDraft()) return;
  invCur.invoice.discount = { type: $('#it-disc-type').value, value: Math.max(0, +String($('#it-disc').value).replace(/[$,%\s]/g, '') || 0) };
  invEdited();
});
$('#inv-buyer').addEventListener('input', (e) => { invCur.invoice.buyer.name = e.target.value; invEdited(); });
$('#inv-contact').addEventListener('input', (e) => { invCur.invoice.buyer.contact = e.target.value; invEdited(); });
$('#inv-payment').addEventListener('input', (e) => { invCur.invoice.payment = e.target.value; invEdited(); });
$('#inv-note').addEventListener('input', (e) => { invCur.invoice.note = e.target.value; invEdited(); });

$('#inv-finish').onclick = () => guarded(async () => {
  await flushInvoiceSave();
  const t = invTotals();
  if (!confirm(`Finish this invoice?\n\nBuyer pays ${c$(t.total)} (${c$(t.subtotal)} + ${c$(t.tax)} tax) for ${t.cards} card${t.cards === 1 ? '' : 's'}.\nThose cards come out of your inventory. A snapshot is saved first, and you can void the invoice later to put them back.`)) return;
  const r = await window.api.finalizeInvoice(invCur.invoice.id);
  setCards(r.cards); invCur = r; showInvoice(); await loadInvoices();
  toast(`${r.invoice.number} finished. ${t.cards} card${t.cards === 1 ? '' : 's'} taken out of your inventory.`, 'good', { label: 'Save PDF', fn: () => $('#inv-save-pdf').click() });
});
$('#inv-void').onclick = () => guarded(async () => {
  const i = invCur.invoice;
  if (!confirm(`Void ${i.number}? Its ${i.totals.cards} card${i.totals.cards === 1 ? '' : 's'} go back into your inventory and it leaves the sales tax summary. This cannot be undone, but a snapshot is saved first.`)) return;
  const r = await window.api.voidInvoice(i.id);
  setCards(r.cards); invCur = r; showInvoice(); await loadInvoices();
  toast(`${i.number} voided. ${r.restored} card${r.restored === 1 ? '' : 's'} put back.`, 'good');
});
$('#inv-delete').onclick = () => guarded(async () => {
  if (!confirm('Delete this draft? Your inventory is not changed.')) return;
  clearTimeout(invSaveTimer);
  await window.api.deleteInvoice(invCur.invoice.id); invCur = null;
  $('#inv-edit').hidden = true; $('#inv-empty').hidden = false; await loadInvoices();
});
$('#inv-preview').onclick = () => guarded(async () => { await flushInvoiceSave(); await window.api.previewInvoicePdf(invCur.invoice.id); });
$('#inv-save-pdf').onclick = () => guarded(async () => { const p = await window.api.saveInvoicePdf(invCur.invoice.id); if (p) toast('Saved ' + p, 'good', { label: 'Show file', fn: () => window.api.showFile(p) }); });
$('#inv-refresh').onclick = () => guarded(async () => {
  await flushInvoiceSave();
  $('#inv-refresh').disabled = true;
  try { const r = await window.api.refreshInvoiceMarket(invCur.invoice.id); setCards(r.cards); invCur = r; showInvoice(); toast(`Market prices updated for ${r.updated} card${r.updated === 1 ? '' : 's'}.${r.warning ? ' The rest could not be fetched: ' + r.warning : ''}`, r.warning ? 'error' : 'good'); }
  finally { $('#inv-refresh').disabled = false; }
});

// Sales tax summary
let taxPeriod = 'month';
async function showTaxSummary() {
  await flushInvoiceSave();
  $('#inv-empty').hidden = true; $('#inv-edit').hidden = true; $('#inv-tax').hidden = false;
  const rows = await window.api.taxSummary(taxPeriod);
  const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
  $('#inv-tax-table').innerHTML = rows.length ? `<table><thead><tr><th>${taxPeriod === 'quarter' ? 'Quarter' : 'Month'}</th><th class="num">Invoices</th><th class="num">Cards</th><th class="num">Collected</th><th class="num">Sales before tax</th><th class="num">Tax collected</th></tr></thead><tbody>${
    rows.map((r) => `<tr><td>${esc(r.period)}</td><td class="num">${r.invoices}</td><td class="num">${r.cards}</td><td class="num">${c$(r.collected)}</td><td class="num">${c$(r.taxable)}</td><td class="num">${c$(r.tax)}</td></tr>`).join('')
  }<tr><td><b>All</b></td><td class="num"><b>${sum('invoices')}</b></td><td class="num"><b>${sum('cards')}</b></td><td class="num"><b>${c$(sum('collected'))}</b></td><td class="num"><b>${c$(sum('taxable'))}</b></td><td class="num"><b>${c$(sum('tax'))}</b></td></tr></tbody></table>`
    : '<p class="muted small pad">No finished invoices yet.</p>';
}
$('#inv-tax-open').onclick = () => guarded(showTaxSummary);
segPick('#inv-tax-period', 'period', (p) => { taxPeriod = p; guarded(showTaxSummary); });
$('#inv-tax-export').onclick = () => guarded(async () => { const p = await window.api.exportTaxSummary(taxPeriod); if (p) toast('Saved ' + p, 'good'); });

// Create invoice from the inventory selection: a new draft, or add to an open draft.
function pickInvoice(drafts, n) {
  return new Promise((resolve) => {
    const dlg = $('#invpick');
    $('#invpick-sub').textContent = `${n} selected row${n === 1 ? '' : 's'}. Start a new invoice, or add them to a draft.`;
    $('#invpick-list').innerHTML = `<li><label><input type="radio" name="invpick" value="new" checked> New invoice</label></li>` +
      drafts.map((d) => `<li><label><input type="radio" name="invpick" value="${esc(d.id)}"> Draft from ${esc(invWhen(d))}${d.buyer ? ' · ' + esc(d.buyer) : ''} · ${d.lines} card line${d.lines === 1 ? '' : 's'}</label></li>`).join('');
    const done = (v) => { dlg.close(); resolve(v); };
    $('#invpick-ok').onclick = () => done(dlg.querySelector('input[name=invpick]:checked').value);
    $('#invpick-cancel').onclick = () => done(null);
    dlg.onclose = () => resolve(null);
    dlg.showModal();
  });
}
$('#bulk-invoice').onclick = () => guarded(async () => {
  const ids = [...invSel];
  const drafts = (await window.api.listInvoices()).filter((i) => i.status === 'draft');
  const target = drafts.length ? await pickInvoice(drafts, ids.length) : 'new';
  if (!target) return;
  await flushInvoiceSave();
  const r = target === 'new' ? await window.api.createInvoice(ids) : await window.api.addToInvoice(target, ids);
  invSel.clear(); render();
  invCur = r; showTab('invoices');
  if (r.added === 0) toast('Those cards are already on that invoice.');
});
document.querySelector('nav button[data-tab="invoices"]').addEventListener('click', () => guarded(async () => {
  await loadInvoices();
  if (invCur && invList.some((i) => i.id === invCur.invoice.id)) { invCur = await window.api.getInvoice(invCur.invoice.id); showInvoice(); renderInvList(); }
}));

// Invoice settings (Settings tab)
async function loadInvoiceSettings() {
  const s = await window.api.invoiceSettings();
  $('#is-name').value = s.sellerName; $('#is-contact').value = s.sellerContact; $('#is-rate').value = s.taxRate; $('#is-label').value = s.taxLabel; $('#is-footer').value = s.footer;
}
$('#is-save').onclick = () => guarded(async () => {
  const s = await window.api.setInvoiceSettings({ sellerName: $('#is-name').value, sellerContact: $('#is-contact').value, taxRate: String($('#is-rate').value).replace('%', ''), taxLabel: $('#is-label').value, footer: $('#is-footer').value });
  if (invCur) invCur.settings = s;
  toast('Invoice settings saved', 'good');
});

// ---------- sales (Sales tab)
let salesRange = '30d', salesMetric = 'revenue', salesData = null;
const cash = (c) => money((c || 0) / 100);
const cashShort = (c) => { const d = (c || 0) / 100; return d >= 1e6 ? '$' + (d / 1e6).toFixed(1) + 'M' : d >= 1e4 ? '$' + Math.round(d / 1e3) + 'k' : d >= 1e3 ? '$' + (d / 1e3).toFixed(1) + 'k' : '$' + Math.round(d); };
const num = (n) => (n || 0).toLocaleString();
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
const metricVal = (e) => (salesMetric === 'revenue' ? e.revenue : e.cards);
const metricFmt = (v) => (salesMetric === 'revenue' ? cash(v) : num(v) + ' card' + (v === 1 ? '' : 's'));
const tipRows = (title, rows) => `<b>${esc(title)}</b>` + rows.map(([l, v]) => `<div class="r"><span>${esc(l)}</span><span>${esc(v)}</span></div>`).join('');

// One tooltip for every chart: any element with data-tip shows it while hovered.
const vizTip = $('#viz-tip');
$('#sales').addEventListener('mousemove', (e) => {
  const t = e.target.closest('[data-tip]');
  if (!t) { vizTip.hidden = true; return; }
  if (vizTip.dataset.for !== t.dataset.tip) { vizTip.innerHTML = t.dataset.tip; vizTip.dataset.for = t.dataset.tip; }
  vizTip.hidden = false;
  const w = vizTip.offsetWidth, h = vizTip.offsetHeight;
  vizTip.style.left = Math.min(e.clientX + 14, innerWidth - w - 8) + 'px';
  vizTip.style.top = (e.clientY + 16 + h > innerHeight ? e.clientY - h - 12 : e.clientY + 16) + 'px';
});
$('#sales').addEventListener('mouseleave', () => { vizTip.hidden = true; });

function renderSalesKpis(d) {
  const k = d.kpis, p = d.payoutTotals;
  const tile = (v, l, sub) => `<div class="stat"><div class="v">${v}</div><div class="l">${l}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
  $('#sales-kpis').innerHTML =
    tile(cash(k.subtotal), 'card sales', `+ ${cash(k.shipping)} shipping paid by buyers`) +
    tile(cash(k.net), 'yours after fees', `with shipping · fees ${cash(k.fee)} (${pct(k.fee, k.total)})`) +
    tile(num(k.orders), 'orders', k.refundedOrders ? `${num(k.refundedOrders)} refunded (${cash(k.refundedCents)}), not counted` : 'none refunded') +
    tile(num(k.cards), 'cards sold', k.orders ? `${(k.cards / k.orders).toFixed(1)} per order` : '') +
    tile(cash(k.orders ? k.total / k.orders : 0), 'average order', 'what the buyer paid, with shipping') +
    tile(cash(k.cards ? k.subtotal / k.cards : 0), 'average card price', '') +
    tile(num(k.buyers), 'buyers', `${num(k.repeatBuyers)} bought more than once`) +
    tile(cash(p.paid), 'paid out', `${cash(p.pending)} pending in the next payout`);
}

const roundTop = (x, y, w, h, r) => { r = Math.max(0, Math.min(r, w / 2, h)); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; };
function niceMax(v) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
function renderSalesTimeline(d) {
  const W = 1000, H = 230, L = 56, R = 8, T = 10, B = 26, pw = W - L - R, ph = H - T - B;
  const t = d.timeline, n = Math.max(t.length, 1), vals = t.map(metricVal), max = niceMax(Math.max(...vals, 0));
  const unitWord = { day: 'day', week: 'week', month: 'month' }[d.unit];
  $('#sales-time-title').textContent = `${salesMetric === 'revenue' ? 'Card sales' : 'Cards sold'} by ${unitWord}`;
  const best = t.reduce((b, x) => (metricVal(x) > metricVal(b || x) ? x : b || x), null);
  const label = (iso) => { const x = new Date(iso); return d.unit === 'month' ? x.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }) : x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
  $('#sales-time-note').textContent = best && metricVal(best) ? `Best ${unitWord}: ${d.unit === 'week' ? 'week of ' : ''}${label(best.start)}, ${metricFmt(metricVal(best))}` : '';
  const fmtAxis = (v) => (salesMetric === 'revenue' ? cashShort(v) : num(v));
  let g = '<g class="grid axis">';
  for (let i = 0; i <= 4; i++) { const v = (max / 4) * i, y = T + ph - (ph * v) / max; g += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text x="${L - 8}" y="${y + 4}" text-anchor="end">${fmtAxis(v)}</text>`; }
  g += '</g>';
  const bw = pw / n, w = Math.max(2, Math.min(28, bw - 2)), every = Math.ceil(n / 8);
  let bars = '', xl = '<g class="axis">';
  t.forEach((x, i) => {
    const v = metricVal(x), h = (ph * v) / max, cx = L + bw * i + bw / 2;
    const title = d.unit === 'week' ? 'Week of ' + label(x.start) : d.unit === 'month' ? new Date(x.start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : new Date(x.start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const tip = tipRows(title, [['Card sales', cash(x.revenue)], ['Yours after fees, with shipping', cash(x.net)], ['Cards sold', num(x.cards)], ['Orders', num(x.orders)]]);
    bars += `<rect class="hit" x="${L + bw * i}" y="${T}" width="${bw}" height="${ph}" data-tip="${esc(tip)}"/>` + (v > 0 ? `<path class="bar" d="${roundTop(cx - w / 2, T + ph - h, w, h, 4)}"/>` : '');
    if (i % every === 0) xl += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${esc(label(x.start))}</text>`;
  });
  xl += '</g>';
  $('#sales-time').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc($('#sales-time-title').textContent)}">${g}${bars}<line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="var(--mute)"/>${xl}</svg>`;
}

// US tile map: one square per state (plus DC and PR), laid out roughly where the state sits.
const US_TILES = { AK: [0, 0], ME: [11, 0], VT: [10, 1], NH: [11, 1], WA: [1, 2], ID: [2, 2], MT: [3, 2], ND: [4, 2], MN: [5, 2], IL: [6, 2], WI: [7, 2], MI: [8, 2], NY: [9, 2], RI: [10, 2], MA: [11, 2],
  OR: [1, 3], NV: [2, 3], WY: [3, 3], SD: [4, 3], IA: [5, 3], IN: [6, 3], OH: [7, 3], PA: [8, 3], NJ: [9, 3], CT: [10, 3], CA: [1, 4], UT: [2, 4], CO: [3, 4], NE: [4, 4], MO: [5, 4], KY: [6, 4], WV: [7, 4], VA: [8, 4], MD: [9, 4], DE: [10, 4],
  AZ: [2, 5], NM: [3, 5], KS: [4, 5], AR: [5, 5], TN: [6, 5], NC: [7, 5], SC: [8, 5], DC: [9, 5], OK: [4, 6], LA: [5, 6], MS: [6, 6], AL: [7, 6], GA: [8, 6], HI: [0, 7], TX: [4, 7], FL: [9, 7], PR: [11, 7] };
const STATE_NAME = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'Washington, DC', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico' };
function renderSalesMap(d) {
  const by = Object.fromEntries(d.states.map((s) => [s.key, s]));
  // Five color steps, split so each holds about the same number of states (quantiles), so one big state doesn't wash out the rest.
  const vals = d.states.filter((s) => US_TILES[s.key]).map(metricVal).filter((v) => v > 0).sort((a, b) => a - b);
  const cuts = [1, 2, 3, 4].map((i) => vals[Math.min(vals.length - 1, Math.floor((vals.length * i) / 5))]);
  const step = (v) => (!(v > 0) ? 0 : 1 + cuts.filter((c) => v > c).length);
  const S = 46, colors = ['var(--panel2)', 'var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)'];
  let tiles = '';
  for (const [st, [cx, cy]] of Object.entries(US_TILES)) {
    const e = by[st], v = e ? metricVal(e) : 0, k = step(v);
    const tip = e ? tipRows(STATE_NAME[st] || st, [['Card sales', cash(e.revenue)], ['Cards', num(e.cards)], ['Orders', num(e.orders)], ['Share of sales', pct(e.revenue, d.kpis.subtotal)]]) : tipRows(STATE_NAME[st] || st, [['Orders', 'none']]);
    tiles += `<g data-tip="${esc(tip)}"><rect class="tile" x="${cx * S}" y="${cy * S}" width="${S}" height="${S}" rx="5" fill="${colors[k]}"/><text class="${k === 0 ? 'none' : k >= 4 ? 'on-light' : 'on-dark'}" x="${cx * S + S / 2}" y="${cy * S + S / 2 + 4}" text-anchor="middle">${st}</text></g>`;
  }
  $('#sales-map').innerHTML = `<svg class="map" viewBox="-2 -2 ${12 * S + 4} ${8 * S + 4}" role="img" aria-label="Map of sales by US state">${tiles}</svg>`;
  $('#sales-map').classList.add('map');
  const f = (v) => (salesMetric === 'revenue' ? cashShort(v) : num(v));
  const lo = [vals[0], ...cuts.map((c) => c)], hi = [...cuts, vals[vals.length - 1]];
  $('#sales-map-legend').innerHTML = `<span><i class="sw s0"></i>No orders</span>` + (vals.length ? [1, 2, 3, 4, 5].map((k) => (lo[k - 1] == null ? '' : `<span><i class="sw s${k}"></i>${k === 1 ? f(lo[0]) + '–' : 'up to '}${f(hi[k - 1])}</span>`)).filter((x, i, a) => x && a.indexOf(x) === i).join('') : '');
  const intl = d.countries;
  const unknown = by['??'];
  $('#sales-map-note').textContent = [salesMetric === 'revenue' ? 'Color shows card sales' : 'Color shows cards sold',
    intl.length ? `${num(intl.reduce((n, c) => n + c.orders, 0))} order(s) outside the US: ${intl.slice(0, 4).map((c) => c.key).join(', ')}${intl.length > 4 ? '…' : ''}` : '',
    unknown ? `${num(unknown.orders)} with no state` : ''].filter(Boolean).join(' · ');
  const top = d.states.filter((s) => s.key !== '??').slice(0, 12);
  $('#sales-states').innerHTML = hbars(top.map((s) => ({ ...s, label: STATE_NAME[s.key] || s.key })), d.kpis, 12);
}

// Horizontal bar list: label, bar scaled to the biggest row, value and share.
function hbars(list, k, limit = 12) {
  if (!list.length) return '<p class="muted small">No sales in this range.</p>';
  const shown = list.slice(0, limit), max = Math.max(...shown.map(metricVal), 1), total = salesMetric === 'revenue' ? k.subtotal : k.cards;
  return `<div class="hbars">${shown.map((e) => {
    const v = metricVal(e), name = e.label ? `${e.key} · ${e.label}` : e.key;
    const tip = tipRows(name, [['Card sales', cash(e.revenue)], ['Cards sold', num(e.cards)], ['Share', pct(v, total)]].concat(e.orders != null ? [['Orders', num(e.orders)]] : []));
    return `<div class="row-hit" data-tip="${esc(tip)}"><span class="lab" title="${esc(name)}">${esc(e.label && e.key.length <= 5 ? e.label : name)}</span><span class="track"><span class="fill" data-w="${((v / max) * 100).toFixed(2)}"></span></span><span class="val">${metricFmt(v)}<small>${pct(v, total)}</small></span></div>`;
  }).join('')}${list.length > limit ? `<span class="more muted small">and ${list.length - limit} more</span>` : ''}</div>`;
}
const BREAKDOWNS = [['type', 'Card type'], ['color', 'Color'], ['rarity', 'Rarity'], ['set', 'Set'], ['price', 'Price per card'], ['finish', 'Finish'], ['treatment', 'Showcase & special art'], ['condition', 'Condition'], ['language', 'Language']];
function renderSalesBreakdowns(d) {
  $('#sales-breakdowns').innerHTML = BREAKDOWNS.map(([key, title]) => {
    const list = salesMetric === 'cards' && (key === 'set') ? [...d.breakdowns[key]].sort((a, b) => b.cards - a.cards) : d.breakdowns[key];
    return `<section class="panel sales-card"><div class="panel-head"><h3>${title}</h3><span class="spacer"></span><span class="muted small">${list.length} group${list.length === 1 ? '' : 's'}</span></div>${hbars(list, d.kpis, key === 'set' ? 10 : 12)}</section>`;
  }).join('');
}
function renderSalesTables(d) {
  $('#sales-top').innerHTML = d.topCards.length ? `<table><thead><tr><th>Card</th><th>Set</th><th>Finish</th><th class="num">Sold</th><th class="num">Orders</th><th class="num">Sales</th></tr></thead><tbody>${
    d.topCards.slice(0, 25).map((c) => `<tr><td class="name">${esc(c.name)}</td><td>${esc(String(c.setCode).toUpperCase())} ${esc(c.number)}</td><td>${finishPill(c.finish, c.treatment)}</td><td class="num">${num(c.cards)}</td><td class="num">${num(c.orders)}</td><td class="num">${cash(c.revenue)}</td></tr>`).join('')
  }</tbody></table>` : '<p class="muted small">No sales in this range.</p>';
  const STATUS = { completed: 'Paid', pending: 'On its way', attempting_transfer: 'Sending', uninitiated: 'Next payout (estimate)', failed: 'Failed' };
  $('#sales-payouts').innerHTML = d.payouts.length ? `<table><thead><tr><th>Date</th><th>Status</th><th class="num">Orders</th><th class="num">Gross</th><th class="num">Fees</th><th class="num">Net</th></tr></thead><tbody>${
    d.payouts.map((p) => `<tr><td>${esc(new Date(p.completedAt || p.createdAt).toLocaleDateString())}</td><td><span class="pill ${p.status === 'completed' ? 'good' : p.status === 'failed' ? 'bad' : ''}">${esc(STATUS[p.status] || p.status)}</span></td><td class="num">${num(p.orders)}</td><td class="num">${cash(p.gross)}</td><td class="num">${cash(p.fees + (p.deductions || 0))}</td><td class="num">${cash(p.net)}</td></tr>`).join('')
  }</tbody></table>` : '<p class="muted small">No payouts in this range.</p>';
  $('#sales-payout-note').textContent = `${cash(d.payoutTotals.paid)} paid in this range`;
}
function renderSales() {
  const d = salesData; if (!d) return;
  const has = d.totalOrdersStored > 0;
  $('#sales-empty').hidden = has; $('#sales-body').hidden = !has;
  $('#sales-synced').textContent = d.syncedAt ? `Synced ${ago(d.syncedAt)} · ${num(d.totalOrdersStored)} orders stored` : '';
  if (!has) return;
  renderSalesKpis(d); renderSalesTimeline(d); renderSalesMap(d); renderSalesBreakdowns(d); renderSalesTables(d);
  document.querySelectorAll('#sales .fill[data-w]').forEach((el) => { el.style.width = el.dataset.w + '%'; });
}
async function loadSales() { salesData = await window.api.salesSummary(salesRange); renderSales(); }

segPick('#sales-range', 'range', (r) => { salesRange = r; guarded(loadSales); });
segPick('#sales-metric', 'metric', (m) => { salesMetric = m; renderSales(); });
window.api.onSalesProgress((p) => { $('#sales-progress').textContent = p.step; });
$('#sales-sync').onclick = () => guarded(async () => {
  $('#sales-sync').disabled = true; $('#sales-progress').textContent = 'Starting…';
  try {
    const r = await window.api.syncSales();
    toast(r.newOrders ? `Synced: ${num(r.newOrders)} new order${r.newOrders === 1 ? '' : 's'}.` : 'Synced: no new orders.', 'good');
    await loadSales();
  } finally { $('#sales-sync').disabled = false; $('#sales-progress').textContent = ''; }
});
$('#sales-export').onclick = () => guarded(async () => { const p = await window.api.exportSales(salesRange); if (p) toast('Saved ' + p, 'good'); });
document.querySelector('nav button[data-tab="sales"]').addEventListener('click', () => guarded(loadSales));

// ---------- reconcile with Mana Pool (Reconcile tab)
let recSel = null; // Set of location names to check
const recLocations = () => {
  const m = new Map();
  for (const c of cards) if (c.qty > 0) m.set(c.binder, (m.get(c.binder) || 0) + c.qty);
  return [...m].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
};
function renderRecLocs() {
  const all = recLocations(), q = $('#rec-loc-q').value.trim().toLowerCase();
  if (!recSel) recSel = new Set(all.map(([l]) => l));
  $('#rec-locs').innerHTML = all.filter(([l]) => !q || l.toLowerCase().includes(q)).map(([l, n]) =>
    `<li><label><input type="checkbox" data-loc="${esc(l)}" ${recSel.has(l) ? 'checked' : ''}> ${esc(l)}<span class="n">${n.toLocaleString()}</span></label></li>`).join('') ||
    `<li class="muted small">${all.length ? 'No location matches.' : 'Import your inventory first.'}</li>`;
  const picked = all.filter(([l]) => recSel.has(l));
  $('#rec-loc-note').textContent = `${picked.length} of ${all.length} locations · ${picked.reduce((n, [, c]) => n + c, 0).toLocaleString()} cards checked`;
  $('#rec-run').disabled = !picked.length;
}
$('#rec-locs').addEventListener('change', (e) => { const l = e.target.dataset.loc; if (l == null) return; e.target.checked ? recSel.add(l) : recSel.delete(l); renderRecLocs(); });
$('#rec-loc-q').addEventListener('input', renderRecLocs);
$('#rec-loc-all').onclick = () => { recLocations().forEach(([l]) => recSel.add(l)); renderRecLocs(); };
$('#rec-loc-none').onclick = () => { recSel.clear(); renderRecLocs(); };
window.api.onReconcileProgress((p) => { $('#rec-progress').textContent = p.step; });

const whereText = (o) => Object.entries(o || {}).map(([l, n]) => `${l} ×${n}`).join(', ');
function recNote(r) {
  const bits = [];
  if (Object.keys(r.locations).length) bits.push('Here: ' + whereText(r.locations));
  if (Object.keys(r.otherLocations).length) bits.push('In unchecked locations: ' + whereText(r.otherLocations));
  if (r.orders.length) bits.push('Unsynced orders: ' + r.orders.join(', '));
  return bits.join(' · ');
}
const REC_GROUPS = [
  ['over', '!', 'rem', 'Mana Pool lists more than you have', 'You could sell copies you can’t ship. Lower the Mana Pool quantity, or find the missing cards and fix the count here.'],
  ['missing', '!', 'rem', 'Listed on Mana Pool, none in the checked locations', 'Sold out here, or stored in a location you didn’t check (see the last column).'],
  ['under', '+', 'chg', 'You have more than Mana Pool lists', 'Stock you haven’t listed, or listed lower on purpose. No risk of overselling.'],
  ['explained', '✓', 'info', 'Explained by orders not applied here yet', 'These match once those orders are applied on the Orders tab.'],
];
// Each group's table sorts on its own; the default puts the biggest difference first.
const REC_LIMIT = 500;
let recResult = null;
const recSort = {};
const REC_DEFAULT = { over: ['diff', -1], missing: ['diff', -1], under: ['diff', -1], explained: ['diff', -1], prices: ['ratio', -1] };
const REC_COLS = [['name', 'Card'], ['setCode', 'Set'], ['number', '#'], ['finish', 'Finish'], ['condition', 'Cond.'], ['language', 'Lang']];
const REC_QTY_COLS = [['have', 'Here', 1], ['unsynced', 'Unsynced', 1], ['listed', 'Mana Pool', 1], ['diff', 'Diff', 1], ['where', 'Where']];
const REC_PRICE_COLS = [['listed', 'Listed', 1], ['priceCents', 'Your price', 1], ['marketCents', 'Market', 1], ['ratio', 'Flag']];
const COND_RANK = { near_mint: 1, lightly_played: 2, moderately_played: 3, heavily_played: 4, damaged: 5 };
// Diff sorts by size, so "biggest first" works for both directions; Flag sorts by how far from market the price is.
const recVal = (r, k) => k === 'diff' ? Math.abs(r.diff) : k === 'ratio' ? (r.ratio == null ? -1 : Math.abs(Math.log(r.ratio)))
  : k === 'where' ? recNote(r) : k === 'condition' ? COND_RANK[r.condition] || 9 : r[k] ?? -1;
function recSorted(k, items) {
  const [key, dir] = recSort[k] || REC_DEFAULT[k];
  return [...items].sort((a, b) => {
    const x = recVal(a, key), y = recVal(b, key);
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
    return c * dir || a.name.localeCompare(b.name);
  });
}
function recHead(k, cols) {
  const [key, dir] = recSort[k] || REC_DEFAULT[k];
  return cols.map(([c, label, num]) => `<th data-sort="${c}" class="${num ? 'num' : ''} ${c === key ? 'sorted' + (dir < 0 ? ' desc' : '') : ''}" ` +
    `aria-sort="${c === key ? (dir < 0 ? 'descending' : 'ascending') : 'none'}" title="Sort by ${esc(label)}">${label}</th>`).join('');
}
function renderReconcile(r) {
  recResult = r;
  $('#rec-empty').hidden = true; $('#rec-out').hidden = false; $('#rec-export').disabled = false;
  const g = r.groups, problems = g.over.total + g.missing.total;
  $('#rec-title').textContent = problems ? `${problems.toLocaleString()} card${problems === 1 ? '' : 's'} could oversell` : 'Nothing listed beyond what you have';
  $('#rec-sub').textContent = `Checked ${new Date(r.checkedAt).toLocaleString()} · ${r.scope ? r.scope.length + ' location' + (r.scope.length === 1 ? '' : 's') : 'all locations'} · ` +
    `${r.totals.mpListings.toLocaleString()} Mana Pool listings · orders from the last ${r.days} days not applied here: ${r.totals.unsyncedOrders}`;
  const stat = (v, l) => `<div class="stat"><div class="v">${v.toLocaleString()}</div><div class="l">${l}</div></div>`;
  $('#rec-stats').innerHTML = stat(r.totals.gwCopies, 'cards here (checked)') + stat(r.totals.mpCopies, 'cards listed on Mana Pool') +
    stat(r.totals.matched, 'cards that match') + stat(problems, 'could oversell');
  const more = (x) => (x.total > REC_LIMIT ? `<p class="muted small">Showing the first ${REC_LIMIT} of ${x.total.toLocaleString()} in this order. Export the CSV for all of them.</p>` : '');
  const cardCells = (x) => `<td class="name">${esc(x.name)}</td><td>${esc(String(x.setCode).toUpperCase())}</td><td>${esc(x.number)}</td><td>${finishPill(x.finish)}</td><td>${condPill(x.condition)}</td><td>${esc(x.language)}</td>`;
  let html = problems ? '' : '<div class="rec-ok">Mana Pool never lists more copies than you have in the checked locations.</div>';
  for (const [k, tag, cls, title, why] of REC_GROUPS) {
    const x = g[k]; if (!x.total) continue;
    html += `<div class="diff-group" data-group="${k}"><h4><span class="diff-tag ${cls}">${tag}</span>${title} (${x.total.toLocaleString()})</h4><p class="muted small why">${why}</p>
      <div class="table-wrap"><table><thead><tr>${recHead(k, REC_COLS.concat(REC_QTY_COLS))}</tr></thead><tbody>${
      recSorted(k, x.items).slice(0, REC_LIMIT).map((r) => `<tr>${cardCells(r)}<td class="qty">${r.have}</td><td class="qty">${r.unsynced ? '−' + r.unsynced : ''}</td><td class="qty">${r.listed}</td>` +
        `<td class="qty ${r.diff > 0 ? 'bad' : ''}">${r.diff > 0 ? '+' : r.diff < 0 ? '−' : ''}${Math.abs(r.diff) || ''}</td><td class="note">${esc(recNote(r))}</td></tr>`).join('')
      }</tbody></table></div>${more(x)}</div>`;
  }
  if (g.prices.total) {
    html += `<div class="diff-group" data-group="prices"><h4><span class="diff-tag info">$</span>Prices Mana Pool flags (${g.prices.total.toLocaleString()})</h4><p class="muted small why">Listings Mana Pool marks as far above or below the market price.</p>
      <div class="table-wrap"><table><thead><tr>${recHead('prices', REC_COLS.concat(REC_PRICE_COLS))}</tr></thead><tbody>${
      recSorted('prices', g.prices.items).slice(0, REC_LIMIT).map((r) => `<tr>${cardCells(r)}<td class="qty">${r.listed}</td><td class="qty">${money(r.priceCents == null ? null : r.priceCents / 100)}</td>` +
        `<td class="qty">${money(r.marketCents == null ? null : r.marketCents / 100)}</td><td>${esc(r.anomaly)}${r.ratio ? ` (${Math.round(r.ratio * 100)}% of market)` : ''}</td></tr>`).join('')
      }</tbody></table></div>${more(g.prices)}</div>`;
  }
  $('#rec-groups').innerHTML = unsyncedHtml(r) + html;
}
// Orders sold on Mana Pool that haven't come off the inventory here yet. Shipped ones count too: until an order is
// applied on the Orders tab, its cards are still counted here.
function unsyncedHtml(r) {
  const list = r.unsyncedOrders || [];
  if (!list.length) return `<div class="rec-ok">Every Mana Pool order from the last ${r.days} days has been applied here.</div>`;
  const copies = list.reduce((n, o) => n + o.copies, 0);
  const cards = (o) => o.items.map((i) => `${i.qty}× ${i.name}`).join(', ') + (o.otherItems ? ` · +${o.otherItems} non-card` : '');
  return `<div class="diff-group" data-group="unsynced"><h4><span class="diff-tag info">⟳</span>Orders not applied here yet (${list.length.toLocaleString()} · ${copies.toLocaleString()} card${copies === 1 ? '' : 's'})
      <span class="spacer"></span><button id="rec-open-orders" class="btn" type="button">Open on Orders tab</button></h4>
    <p class="muted small why">Sold on Mana Pool in the last ${r.days} days, but their cards are still counted in your inventory. Apply them on the Orders tab to take the cards off.</p>
    <div class="table-wrap"><table><thead><tr><th>Order</th><th>Date</th><th>Status</th><th class="num">Cards</th><th class="num">Total</th><th>What’s in it</th></tr></thead><tbody>${
    list.map((o) => `<tr><td class="name">${esc(o.label || o.id)}${o.customer ? `<div class="muted small">${esc(o.customer)}</div>` : ''}</td><td>${esc(String(o.createdAt).slice(0, 10))}</td>` +
      `<td><span class="pill ${DONE.test(o.status) ? '' : 'bad'}">${esc(o.status)}</span></td><td class="qty">${o.copies}</td>` +
      `<td class="qty">${money(o.totalCents == null ? null : o.totalCents / 100)}</td><td class="note" title="${esc(cards(o))}">${esc(cards(o))}</td></tr>`).join('')
    }</tbody></table></div></div>`;
}
// Click a header to sort that group by it; click again to flip. Numbers start biggest first, text A to Z.
$('#rec-groups').addEventListener('click', (e) => {
  if (e.target.id === 'rec-open-orders') return void guarded(async () => {
    orders = await window.api.openUnsyncedOrders();
    selected.clear(); orders.forEach((o) => selected.add(o.id));
    showTab('orders'); renderOrders();
  });
  const th = e.target.closest('th[data-sort]'), grp = th && th.closest('[data-group]');
  if (!th || !recResult) return;
  const k = grp.dataset.group, key = th.dataset.sort, [cur, dir] = recSort[k] || REC_DEFAULT[k];
  recSort[k] = [key, key === cur ? -dir : th.classList.contains('num') || key === 'ratio' ? -1 : 1];
  const y = grp.getBoundingClientRect().top;
  renderReconcile(recResult);
  const again = $(`#rec-groups [data-group="${k}"]`); if (again) window.scrollBy(0, again.getBoundingClientRect().top - y);
});
$('#rec-run').onclick = () => guarded(async () => {
  const all = recLocations(), locations = all.length === recSel.size && all.every(([l]) => recSel.has(l)) ? null : [...recSel];
  $('#rec-run').disabled = true; $('#rec-progress').textContent = 'Starting…';
  try {
    const r = await window.api.runReconcile({ locations, days: Number($('#rec-days').value) });
    renderReconcile(r); $('#rec-progress').textContent = '';
  } catch (err) { $('#rec-progress').textContent = ''; throw err; } finally { $('#rec-run').disabled = false; }
});
$('#rec-export').onclick = () => guarded(async () => { const p = await window.api.exportReconcile(); if (p) toast('Saved ' + p, 'good'); });
document.querySelector('nav button[data-tab="reconcile"]').addEventListener('click', () => guarded(async () => {
  if (!recSel) {
    const s = await window.api.reconcileSettings();
    $('#rec-days').value = String(s.days);
    const have = new Set(recLocations().map(([l]) => l));
    if (s.locations) recSel = new Set(s.locations.filter((l) => have.has(l)));
  }
  renderRecLocs();
}));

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

(async () => { setCards(await window.api.listCards()); loadSettings(); loadInvoiceSettings(); refreshLogBadge(); loadSnapshots(); renderUpdate(await window.api.updateState()); })();
