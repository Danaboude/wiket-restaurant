const $ = (s) => document.querySelector(s);
const fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let editingId = null;
let dateTouched = false; // true once the user changes the date by hand
let range = 'day';
let personFilter = '';
let people = []; // [{name,count,last}]
let lastRows = [];
const cache = new Map(); // id -> sale

// ---------- API ----------
async function api(path, opts = {}) {
  const pin = localStorage.getItem('pin') || '';
  const res = await fetch('/api/sales' + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'x-pin': pin, ...(opts.headers || {}) },
  });
  if (res.status === 401) {
    const p = prompt('Enter PIN');
    if (p === null) throw new Error('PIN required');
    localStorage.setItem('pin', p);
    return api(path, opts);
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// ---------- helpers ----------
function startOf(r) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (r === 'day') return d;
  if (r === 'week') { d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; } // Monday
  if (r === 'month') { d.setDate(1); return d; }
  return null;
}
function toLocalInput(date) {
  const d = new Date(date);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}
const timeStr = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayStr = (d) => new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2000);
}

function rowHTML(s, showTime = true) {
  cache.set(s.id, s);
  return `<li>
    <div class="info">
      <div class="name">${s.item ? esc(s.item) : '<span class="muted">Sale</span>'}</div>
      <div class="time">${s.person ? `<span class="who">${esc(s.person)}</span> · ` : ''}${showTime ? timeStr(s.sold_at) : ''}</div>
    </div>
    <span class="amt">${fmt.format(s.amount)}</span>
    <button class="icon-btn" data-edit="${s.id}" aria-label="Edit">Edit</button>
    <button class="icon-btn del" data-del="${s.id}" aria-label="Delete">Delete</button>
  </li>`;
}

// ---------- render ----------
async function loadToday() {
  const rows = await api('?from=' + encodeURIComponent(startOf('day').toISOString()));
  const total = rows.reduce((a, s) => a + s.amount, 0);
  $('#today-summary').textContent = rows.length
    ? `${rows.length} sale${rows.length > 1 ? 's' : ''} · ${fmt.format(total)}`
    : 'No sales yet today.';
  $('#today-list').innerHTML = rows.map((s) => rowHTML(s)).join('');
}

async function loadOverview() {
  const from = startOf(range);
  const qs = new URLSearchParams();
  if (from) qs.set('from', from.toISOString());
  if (personFilter) qs.set('person', personFilter);
  const rows = await api(qs.toString() ? '?' + qs : '');
  lastRows = rows;
  $('#rename-btn').hidden = !personFilter;
  renderByPerson(rows);
  const total = rows.reduce((a, s) => a + s.amount, 0);
  $('#s-total').textContent = fmt.format(total);
  $('#s-count').textContent = rows.length;
  $('#s-avg').textContent = fmt.format(rows.length ? total / rows.length : 0);

  if (!rows.length) { $('#ov-list').innerHTML = '<p class="empty">No sales in this period.</p>'; return; }
  const groups = new Map();
  for (const s of rows) {
    const k = new Date(s.sold_at).toDateString();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  let html = '';
  for (const [, list] of groups) {
    const sum = list.reduce((a, s) => a + s.amount, 0);
    html += `<div class="day-head"><span>${dayStr(list[0].sold_at)}</span><span>${fmt.format(sum)}</span></div>
      <ul class="list">${list.map((s) => rowHTML(s)).join('')}</ul>`;
  }
  $('#ov-list').innerHTML = html;
}

const currentView = () => ($('#view-overview').hidden ? 'add' : 'overview');
function refresh() {
  return (currentView() === 'add' ? loadToday() : loadOverview()).catch((e) => toast(e.message));
}

function personTotals(rows) {
  const m = new Map();
  for (const s of rows) {
    const k = s.person || '';
    const e = m.get(k) || { name: s.person, count: 0, total: 0 };
    e.count++; e.total += s.amount; m.set(k, e);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}
function renderByPerson(rows) {
  const box = $('#by-person');
  const list = personTotals(rows);
  if (personFilter || list.length < 2 && !(list[0] && list[0].name)) { box.innerHTML = ''; return; }
  box.innerHTML = '<h2>By person</h2><ul class="people">' + list.map((p) =>
    `<li ${p.name ? `data-person="${esc(p.name)}"` : ''}><span>${p.name ? esc(p.name) : '<span class="muted">No person</span>'}<span class="cnt">${p.count}×</span></span><span class="amt">${fmt.format(p.total)}</span></li>`).join('') + '</ul><h2>Sales</h2>';
}

// ---------- people & autocomplete ----------
async function loadPeople() {
  try { people = await api('?people=1'); } catch { people = []; }
  const sel = $('#person-filter');
  sel.innerHTML = '<option value="">All people</option>' + people.map((p) =>
    `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
  if (personFilter && !people.some((p) => p.name.toLowerCase() === personFilter.toLowerCase())) personFilter = '';
  sel.value = personFilter;
}

let sugIndex = -1;
function matches(q) {
  q = q.trim().toLowerCase();
  if (!q) return people.slice(0, 6);
  const starts = [], words = [], has = [];
  for (const p of people) {
    const n = p.name.toLowerCase();
    if (n === q) continue;
    if (n.startsWith(q)) starts.push(p);
    else if (n.split(' ').some((w) => w.startsWith(q))) words.push(p);
    else if (n.includes(q)) has.push(p);
  }
  return [...starts, ...words, ...has].slice(0, 6);
}
function showSuggest() {
  const input = $('#f-person'), box = $('#person-suggest');
  const q = input.value.trim();
  const list = matches(q);
  sugIndex = -1;
  if (!list.length) { box.hidden = true; return; }
  const hl = (name) => {
    const i = q ? name.toLowerCase().indexOf(q.toLowerCase()) : -1;
    return i < 0 ? esc(name) : esc(name.slice(0, i)) + '<b>' + esc(name.slice(i, i + q.length)) + '</b>' + esc(name.slice(i + q.length));
  };
  box.innerHTML = list.map((p, i) => `<li role="option" data-i="${i}" data-name="${esc(p.name)}"><span>${hl(p.name)}</span><span class="cnt">${p.count} sale${p.count > 1 ? 's' : ''}</span></li>`).join('');
  box.hidden = false;
}
function pickSuggest(name) {
  $('#f-person').value = name;
  $('#person-suggest').hidden = true;
  $('#f-item').focus();
}
$('#f-person').addEventListener('input', showSuggest);
$('#f-person').addEventListener('focus', showSuggest);
$('#f-person').addEventListener('blur', () => setTimeout(() => ($('#person-suggest').hidden = true), 150));
$('#f-person').addEventListener('keydown', (e) => {
  const box = $('#person-suggest');
  const items = [...box.querySelectorAll('li')];
  if (box.hidden || !items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    sugIndex = (sugIndex + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('on', i === sugIndex));
  } else if (e.key === 'Enter' && sugIndex >= 0) {
    e.preventDefault(); pickSuggest(items[sugIndex].dataset.name);
  } else if (e.key === 'Escape') { box.hidden = true; }
});
$('#person-suggest').addEventListener('pointerdown', (e) => {
  const li = e.target.closest('li[data-name]');
  if (li) { e.preventDefault(); pickSuggest(li.dataset.name); }
});

// ---------- form ----------
function resetForm() {
  editingId = null;
  $('#sale-form').reset();
  $('#person-suggest').hidden = true;
  dateTouched = false;
  $('#f-date').value = toLocalInput(new Date());
  $('#cancel-btn').hidden = true;
  $('#save-btn').textContent = 'Save';
}

function startEdit(id) {
  const s = cache.get(id);
  if (!s) return;
  showView('add');
  editingId = id;
  $('#f-person').value = s.person || '';
  $('#f-item').value = s.item || '';
  $('#f-amount').value = s.amount;
  $('#f-date').value = toLocalInput(s.sold_at);
  dateTouched = true;
  $('#cancel-btn').hidden = false;
  $('#save-btn').textContent = 'Update';
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#f-amount').focus();
}

$('#sale-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { person: $('#f-person').value, item: $('#f-item').value, amount: $('#f-amount').value };
  if (dateTouched && $('#f-date').value) body.sold_at = new Date($('#f-date').value).toISOString();
  const btn = $('#save-btn');
  btn.disabled = true;
  try {
    if (editingId) await api('?id=' + editingId, { method: 'PUT', body: JSON.stringify(body) });
    else await api('', { method: 'POST', body: JSON.stringify(body) });
    toast(editingId ? 'Updated' : 'Saved');
    resetForm();
    $('#f-person').blur();
    await Promise.all([refresh(), loadPeople()]);
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; }
});
$('#cancel-btn').addEventListener('click', resetForm);
$('#f-date').addEventListener('input', () => { dateTouched = true; });
// Keep the shown time current while the user hasn't changed it.
function tickDate() { if (!dateTouched && !editingId) $('#f-date').value = toLocalInput(new Date()); }
setInterval(tickDate, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tickDate(); });

// ---------- list actions ----------
document.addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-edit]');
  const del = e.target.closest('[data-del]');
  if (edit) return startEdit(Number(edit.dataset.edit));
  if (del) {
    const s = cache.get(Number(del.dataset.del));
    if (!confirm(`Delete ${s?.item || 'this sale'} (${fmt.format(s?.amount || 0)})?`)) return;
    try {
      await api('?id=' + del.dataset.del, { method: 'DELETE' });
      if (editingId === s?.id) resetForm();
      toast('Deleted');
      refresh(); loadPeople();
    } catch (err) { toast(err.message); }
    return;
  }
  const pl = e.target.closest('[data-person]');
  if (pl) { personFilter = pl.dataset.person; $('#person-filter').value = personFilter; loadOverview().catch((er) => toast(er.message)); }
});

// ---------- tabs & filters ----------
function showView(v) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  $('#view-add').hidden = v !== 'add';
  $('#view-overview').hidden = v !== 'overview';
  refresh();
}
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
  range = b.dataset.range;
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === b));
  loadOverview().catch((e) => toast(e.message));
}));

$('#person-filter').addEventListener('change', (e) => {
  personFilter = e.target.value;
  loadOverview().catch((er) => toast(er.message));
});
$('#rename-btn').addEventListener('click', async () => {
  const to = prompt(`Rename "${personFilter}" on all their sales to:`, personFilter);
  if (!to || !to.trim() || to.trim() === personFilter) return;
  try {
    const r = await api('?rename', { method: 'PATCH', body: JSON.stringify({ from: personFilter, to }) });
    personFilter = to.trim().replace(/\s+/g, ' ');
    toast(`Renamed on ${r.updated} sale${r.updated === 1 ? '' : 's'}`);
    await loadPeople(); await loadOverview();
  } catch (er) { toast(er.message); }
});

// ---------- print / PDF ----------
function periodLabel() {
  const today = new Date();
  const d = (x) => x.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  if (range === 'day') return 'Today, ' + d(today);
  if (range === 'week') return 'This week, ' + d(startOf('week')) + ' – ' + d(today);
  if (range === 'month') return today.toLocaleDateString([], { month: 'long', year: 'numeric' });
  return 'All time';
}
$('#print-btn').addEventListener('click', () => {
  const rows = [...lastRows].reverse(); // oldest first reads better on paper
  const total = rows.reduce((a, s) => a + s.amount, 0);
  const people = personTotals(rows);
  const showPersonCol = !personFilter;
  const dt = (x) => new Date(x).toLocaleDateString([], { day: '2-digit', month: '2-digit', year: 'numeric' });
  $('#print-area').innerHTML = `
    <div class="rp-head">
      <div><img src="/logo-header.svg" alt="Wiket"><h1>Sales report</h1></div>
      <div class="rp-meta"><div><strong>${esc(periodLabel())}</strong></div>
        <div>${personFilter ? 'Person: <strong>' + esc(personFilter) + '</strong>' : 'All people'}</div></div>
    </div>
    <div class="rp-sum">
      <div><span>Total</span><strong>${fmt.format(total)}</strong></div>
      <div><span>Sales</span><strong>${rows.length}</strong></div>
      <div><span>Average</span><strong>${fmt.format(rows.length ? total / rows.length : 0)}</strong></div>
    </div>
    ${showPersonCol && people.length > 1 ? `<h2>By person</h2><table><thead><tr><th>Person</th><th class="num">Sales</th><th class="num">Total</th></tr></thead><tbody>${
      people.map((p) => `<tr><td>${p.name ? esc(p.name) : '—'}</td><td class="num">${p.count}</td><td class="num">${fmt.format(p.total)}</td></tr>`).join('')}</tbody></table>` : ''}
    <h2>Sales</h2>
    ${rows.length ? `<table><thead><tr><th>Date</th><th>Time</th>${showPersonCol ? '<th>Person</th>' : ''}<th>Item</th><th class="num">Amount</th></tr></thead><tbody>${
      rows.map((s) => `<tr><td>${dt(s.sold_at)}</td><td>${timeStr(s.sold_at)}</td>${showPersonCol ? `<td>${s.person ? esc(s.person) : '—'}</td>` : ''}<td>${s.item ? esc(s.item) : '—'}</td><td class="num">${fmt.format(s.amount)}</td></tr>`).join('')
    }</tbody><tfoot><tr><td colspan="${showPersonCol ? 4 : 3}">Total</td><td class="num">${fmt.format(total)}</td></tr></tfoot></table>` : '<p>No sales in this period.</p>'}
    <div class="rp-foot">Printed ${new Date().toLocaleString()}</div>`;
  const img = $('#print-area img');
  const go = () => window.print();
  img.complete ? go() : (img.onload = img.onerror = go);
});

resetForm();
loadPeople();
refresh();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
