const $ = (s) => document.querySelector(s);
const fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let editingId = null;
let dateTouched = false; // true once the user changes the date by hand
let range = 'day';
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
      ${showTime ? `<div class="time">${timeStr(s.sold_at)}</div>` : ''}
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
  const rows = await api(from ? '?from=' + encodeURIComponent(from.toISOString()) : '');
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

// ---------- form ----------
function resetForm() {
  editingId = null;
  $('#sale-form').reset();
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
  const body = { item: $('#f-item').value, amount: $('#f-amount').value };
  if (dateTouched && $('#f-date').value) body.sold_at = new Date($('#f-date').value).toISOString();
  const btn = $('#save-btn');
  btn.disabled = true;
  try {
    if (editingId) await api('?id=' + editingId, { method: 'PUT', body: JSON.stringify(body) });
    else await api('', { method: 'POST', body: JSON.stringify(body) });
    toast(editingId ? 'Updated' : 'Saved');
    resetForm();
    $('#f-item').focus();
    await refresh();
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
      refresh();
    } catch (err) { toast(err.message); }
  }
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

resetForm();
refresh();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
