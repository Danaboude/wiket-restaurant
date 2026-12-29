const $ = (s, root = document) => root.querySelector(s);
const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (n) => nf.format(Math.abs(n) < 0.005 ? 0 : n);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sum = (list) => Math.round(list.reduce((a, e) => a + e.amount, 0) * 100) / 100;

// ---------- dates ('YYYY-MM-DD', the phone's local day) ----------
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const today = () => iso(new Date());
const plus = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const nice = (s) => parse(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const niceY = (s) => parse(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ---------- state ----------
let me = null, tab = 'add', kind = 'store', addDay = today();
let range = 'week', at = today(), openWorker = null; // overview
let home = { workers: [], items: [], entries: [] }, ov = null, team = [], entriesById = new Map();
const isAdmin = () => me?.role === 'admin';

async function api(a, data = {}) {
  let res;
  try {
    res = await fetch('/api/app', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, a, today: today() }) });
  } catch { throw new Error('No internet. Try again.'); }
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && me) { me = null; $('#dlg').close(); showLogin(false); }
  if (!res.ok) throw new Error(out.error || 'Something went wrong. Try again.');
  return out;
}
function toast(msg) {
  const t = $('#toast'), d = $('#dlg');
  (d.open ? d : document.body).append(t); // stay visible above an open dialog
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3000);
}

// ---------- login ----------
function showLogin(setup) {
  $('#top').hidden = true;
  $('#main').innerHTML = `<form class="card login" data-form="${setup ? 'setup' : 'login'}">
    <img src="/logo-header.svg" alt="Wiket" class="logo big">
    ${setup ? `<p class="hint">First time: create the admin account. Do this now, it works only once.</p>
      <label>Your name<input name="name" required maxlength="100"></label>` : ''}
    <label>Username<input name="username" required autocapitalize="none" autocomplete="username" spellcheck="false"></label>
    <label>Password<input name="password" type="password" required ${setup ? 'minlength="6" autocomplete="new-password"' : 'autocomplete="current-password"'}></label>
    <button class="primary">${setup ? 'Create admin' : 'Log in'}</button></form>`;
}
function enter(user) {
  me = user; tab = 'add'; kind = 'store'; openWorker = null; addDay = today();
  $('#top').hidden = false;
  $('#who').textContent = user.name;
  $('#tabs').hidden = !isAdmin();
  show('add');
}
const TABS = { add: 'Add', overview: 'Overview', workers: 'Workers', history: 'History' };
async function show(t = tab) {
  tab = t;
  $('#tabs').innerHTML = isAdmin() ? Object.entries(TABS).map(([k, v]) => `<button class="tab ${k === t ? 'active' : ''}" data-tab="${k}">${v}</button>`).join('') : '';
  try { await { add: showAdd, overview: showOverview, workers: showWorkers, history: showHistory }[t](); }
  catch (e) { toast(e.message); }
}

// ---------- entries ----------
const LABEL = { store: 'Bought for store', worker_paid: 'Paid for store', took: 'Took', salary: 'Salary', paid: 'Paid to worker' };
const signOf = (e) => (e.kind === 'salary' || e.kind === 'worker_paid' ? 1 : -1);
function canEdit(e) { return isAdmin() || e.fresh; }
function row(e, inWorker = false) {
  entriesById.set(e.id, e);
  const title = e.kind === 'salary' ? e.item || 'Salary' : e.kind === 'paid' ? 'Paid' : e.item || 'Money';
  const what = inWorker ? (e.kind === 'worker_paid' ? 'paid for the store' : e.kind === 'took' ? 'took' : '')
    : e.kind === 'store' ? 'Restaurant money' : e.kind === 'worker_paid' ? `${e.worker} paid` : e.kind === 'took' ? `${e.worker} took` : e.worker;
  const meta = [what, nice(e.day), e.kind === 'salary' ? 'automatic' : e.by_name && `by ${e.by_name}`].filter(Boolean).map(esc).join(' · ');
  const s = signOf(e);
  return `<li><div class="info"><div class="name">${esc(title)}</div><div class="time">${meta}</div></div>
    <span class="amt ${inWorker ? (s > 0 ? 'plus' : 'minus') : ''}">${inWorker ? (s > 0 ? '+' : '−') : ''}${fmt(e.amount)}</span>
    ${canEdit(e) ? `<span class="acts"><button class="icon-btn" data-act="edit" data-id="${e.id}">Edit</button><button class="icon-btn del" data-act="delete" data-id="${e.id}">Delete</button></span>` : ''}</li>`;
}
const listOf = (rows, inWorker) => (rows.length ? `<ul class="list">${rows.map((e) => row(e, inWorker)).join('')}</ul>` : '<p class="empty">Nothing here yet.</p>');

const amountField = (v = '') => `<label>Amount<input name="amount" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" required value="${v}"></label>`;
const dayField = (v) => `<label>Date<input name="day" type="date" required max="${today()}" value="${v}"></label>`;
function itemField(v, label, required) {
  return `<label>${label}<div class="ac"><input name="item" maxlength="100" autocomplete="off" ${required ? 'required' : ''} placeholder="${required ? 'e.g. Meat' : 'Empty = money'}" value="${esc(v)}"><ul class="suggest" hidden></ul></div></label>`;
}
function workerSelect(sel, first) {
  const list = [...home.workers];
  if (sel && !list.some((w) => w.id === sel.id)) list.push(sel);
  return `<select name="worker_id" ${first ? '' : 'required'}><option value="">${first || 'Choose the worker'}</option>${list.map((w) => `<option value="${w.id}" ${w.id === sel?.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>`;
}
function entryFields(k, e = {}) {
  const w = e.worker_id ? { id: e.worker_id, name: e.worker } : null;
  const d = e.day || addDay;
  if (k === 'salary') return amountField(e.amount);
  if (k === 'paid') return amountField(e.amount) + dayField(d);
  if (k === 'took') return `<label>Who took it?${workerSelect(w)}</label>` + itemField(e.item, 'What? <span class="muted">(leave empty for money)</span>', false) + amountField(e.amount) + dayField(d);
  return itemField(e.item, 'Item', true) + amountField(e.amount) + `<label>Who paid?${workerSelect(w, 'Restaurant money')}</label>` + dayField(d);
}
function readEntry(form, k) {
  const f = Object.fromEntries(new FormData(form));
  return { kind: k === 'store' && f.worker_id ? 'worker_paid' : k, item: f.item, amount: f.amount, day: f.day, worker_id: f.worker_id || undefined };
}
const formKind = (e) => (e.kind === 'worker_paid' ? 'store' : e.kind);

// ---------- Add ----------
async function showAdd() {
  const d = isAdmin() ? addDay : undefined;
  home = await api('home', { day: d });
  drawAdd();
}
function drawAdd() {
  const kinds = [['store', 'Bought for store'], ['took', 'Worker took']];
  if (isAdmin()) kinds.push(['sales', 'Day sales']);
  const fields = kind === 'sales'
    ? dayField(addDay) + `<label>Total sales of the day<input name="amount" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" required value="${home.sales ?? ''}"></label>`
    : entryFields(kind);
  $('#main').innerHTML = `<div class="kinds">${kinds.map(([k, v]) => `<button class="chip ${k === kind ? 'active' : ''}" data-kind="${k}">${v}</button>`).join('')}</div>
    <form class="card" data-form="${kind === 'sales' ? 'sales' : 'add'}" autocomplete="off">${fields}
      <div class="row"><button class="primary">${kind === 'sales' && home.sales != null ? 'Update' : 'Save'}</button>
      ${kind === 'sales' && home.sales != null ? '<button type="button" class="ghost" data-act="delete-sales">Delete</button>' : ''}</div></form>
    <h2>${isAdmin() ? (addDay === today() ? 'Today' : nice(addDay)) : 'What you added'}</h2>
    ${isAdmin() && home.sales != null ? `<p class="summary">Sales of the day: <strong>${fmt(home.sales)}</strong></p>` : ''}
    ${listOf(home.entries)}`;
}

// ---------- Overview ----------
function period() {
  if (range === 'day') return [at, at];
  if (range === 'week') { const s = plus(at, -parse(at).getDay()); return [s, plus(s, 6)]; } // Sunday to Saturday
  const d = parse(at);
  return [iso(new Date(d.getFullYear(), d.getMonth(), 1)), iso(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
}
function periodLabel() {
  const [a, b] = period();
  if (range === 'day') return (a === today() ? 'Today, ' : '') + nice(a);
  if (range === 'month') return parse(a).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  return `${b >= today() ? 'This week, ' : ''}${nice(a)} – ${nice(b)}`;
}
const isNow = () => period()[1] >= today();
function account(w) {
  const list = ov.entries.filter((e) => e.worker_id === w.id);
  const of = (k) => sum(list.filter((e) => e.kind === k));
  const r = { ...w, list, salaryIn: of('salary') + sum(w.coming), spent: of('worker_paid'), took: of('took'), paid: of('paid') };
  r.give = Math.round((w.before + r.salaryIn + r.spent - r.took - r.paid) * 100) / 100;
  return r;
}
const visible = (r) => r.list.length || r.give || r.before || (r.active && r.salary > 0);
async function showOverview() {
  const [from, to] = period();
  const key = from + to;
  const data = await api('overview', { from, to });
  if (tab !== 'overview' || key !== period().join('')) return; // moved on meanwhile
  ov = data;
  drawOverview();
}
const giveText = (r) => (r.give < 0 ? `<span class="minus">Owes you ${fmt(-r.give)}</span>` : r.give > 0 ? `<span class="plus">Give ${fmt(r.give)}</span>` : '<span class="muted">Nothing to give</span>');
function totals() {
  const sales = sum(ov.sales), bought = sum(ov.entries.filter((e) => e.kind === 'store' || e.kind === 'worker_paid')), salaries = sum(ov.entries.filter((e) => e.kind === 'salary')) + sum(ov.workers.flatMap((w) => w.coming)); // with paydays still to come
  return { sales, bought, salaries, left: sales - bought - salaries };
}
function lines(r) {
  const c = r.coming.map((p) => `${nice(p.day)}${p.days < p.full ? `, ${p.days} of ${p.full} days` : ''}`).join('; ');
  return [
    r.before && [r.before > 0 ? 'Left from before' : 'Owed you from before', r.before],
    r.salaryIn && [`Salary${c ? ` (${c})` : ''}`, r.salaryIn],
    r.spent && ['Paid for the store', r.spent],
    r.took && ['Took', -r.took],
    r.paid && ['Already paid', -r.paid],
  ].filter(Boolean);
}
const lineHTML = (r) => lines(r).map(([k, v]) => `<div class="ln"><span>${esc(k)}</span><span>${v < 0 ? '−' : '+'}${fmt(Math.abs(v))}</span></div>`).join('');

function drawOverview() {
  const nav = `<div class="chips">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([k, v]) => `<button class="chip ${k === range ? 'active' : ''}" data-range="${k}">${v}</button>`).join('')}</div>
    <div class="step"><button class="ghost small" data-step="-1" aria-label="Before">‹</button><strong>${periodLabel()}</strong><button class="ghost small" data-step="1" aria-label="After" ${isNow() ? 'disabled' : ''}>›</button></div>`;
  const w = openWorker && ov.workers.find((x) => x.id === openWorker);
  if (w) {
    const r = account(w);
    $('#main').innerHTML = `<button class="link back" data-act="back">‹ All workers</button><h1 class="page">${esc(r.name)}</h1>${nav}
      <div class="card">${lineHTML(r) || '<p class="muted">Nothing in this period.</p>'}<div class="ln total">${giveText(r)}</div></div>
      <div class="row gap">${isNow() ? `<button class="primary" data-act="pay">Pay</button><button class="ghost" data-act="took">Took something</button>` : ''}<button class="ghost" data-act="print">Print / PDF</button></div>
      <h2>Details</h2>${listOf(r.list, true)}`;
    return;
  }
  const t = totals(), rs = ov.workers.map(account).filter(visible);
  $('#main').innerHTML = `${nav}
    <div class="stats four"><div><span>Sales</span><strong>${fmt(t.sales)}</strong></div><div><span>Bought for store</span><strong>${fmt(t.bought)}</strong></div>
      <div><span>Salaries</span><strong>${fmt(t.salaries)}</strong></div><div><span>Left</span><strong class="${t.left < 0 ? 'minus' : ''}">${t.left < 0 ? '−' : ''}${fmt(Math.abs(t.left))}</strong></div></div>
    <div class="row gap"><button class="ghost" data-act="print">Print / PDF</button></div>
    <h2>Workers</h2>
    ${rs.map((r) => `<button class="card worker" data-worker="${r.id}"><div class="ln head"><strong>${esc(r.name)}</strong><strong>${giveText(r)}</strong></div>${lineHTML(r)}</button>`).join('') || '<p class="empty">No workers with a salary yet. Add them in Workers.</p>'}
    <h2>Bought for store</h2>${listOf(ov.entries.filter((e) => e.kind === 'store' || e.kind === 'worker_paid'))}
    ${ov.sales.length ? `<h2>Sales by day</h2><ul class="list">${ov.sales.map((s) => `<li><div class="info">${nice(s.day)}</div><span class="amt">${fmt(s.amount)}</span><button class="icon-btn" data-act="open-sales" data-day="${s.day}">Edit</button></li>`).join('')}</ul>` : ''}`;
}

// ---------- Workers ----------
async function showWorkers() {
  team = (await api('workers')).workers;
  const payText = (w) => (w.salary ? `${fmt(w.salary)} ${w.cycle === 'monthly' ? 'every month' : `every ${DAYS[w.payday]}`}` : 'No salary');
  $('#main').innerHTML = `<button class="primary wide" data-act="new-worker">Add worker</button>
    <ul class="list top">${team.map((w) => `<li class="${w.active ? '' : 'off'}"><div class="info"><div class="name">${esc(w.name)}</div>
      <div class="time">${[w.active ? payText(w) : 'Stopped', w.role === 'admin' ? 'admin' : '', w.username ? `login: ${esc(w.username)}` : 'no login'].filter(Boolean).join(' · ')}</div></div>
      <button class="icon-btn" data-act="edit-worker" data-id="${w.id}">Edit</button></li>`).join('')}</ul>`;
}
const defaultStart = (cycle, payday) => {
  const t = today();
  if (cycle === 'monthly') return t.slice(0, 8) + '01';
  return plus(t, -((parse(t).getDay() - payday + 6 + 7) % 7)); // the day after the last payday
};
function workerDialog(w) {
  const v = w || { name: '', role: 'user', salary: '', cycle: 'weekly', payday: 6, start_date: defaultStart('weekly', 6), active: true };
  openDialog(`<form data-form="worker" data-id="${w?.id || ''}" autocomplete="off"><h3>${w ? 'Edit worker' : 'Add worker'}</h3>
    <label>Name<input name="name" required maxlength="100" value="${esc(v.name)}"></label>
    <label>Salary <span class="muted">(empty = no salary)</span><input name="salary" type="number" inputmode="decimal" step="0.01" min="0" value="${v.salary || ''}"></label>
    <div class="two"><label>Paid every<select name="cycle"><option value="weekly">Week</option><option value="monthly" ${v.cycle === 'monthly' ? 'selected' : ''}>Month</option></select></label>
      <label id="payday-box" ${v.cycle === 'monthly' ? 'hidden' : ''}>Payday<select name="payday">${DAYS.map((d, i) => `<option value="${i}" ${i === v.payday ? 'selected' : ''}>${d}</option>`).join('')}</select></label></div>
    <label>Count salary from<input name="start_date" type="date" required value="${v.start_date}"></label>
    <p class="hint">The salary is added by itself on every payday (monthly: last day of the month). If they start in the middle, only those days are counted.</p>
    <label class="check"><input type="checkbox" name="login" ${v.username ? 'checked' : ''}> Can log in</label>
    <div id="login-box" ${v.username ? '' : 'hidden'}>
      <label>Username<input name="username" autocapitalize="none" spellcheck="false" autocomplete="off" value="${esc(v.username || '')}"></label>
      <label>${v.username ? 'New password <span class="muted">(empty = keep)</span>' : 'Password'}<input name="password" type="password" minlength="6" autocomplete="new-password"></label>
      <label class="check"><input type="checkbox" name="admin" ${v.role === 'admin' ? 'checked' : ''}> Is admin (sees everything)</label></div>
    <div class="row"><button class="primary">Save</button><button type="button" class="ghost" data-act="close">Cancel</button></div>
    ${w && w.id !== me.id ? `<button type="button" class="link ${w.active ? 'del' : ''}" data-act="active" data-id="${w.id}" data-on="${w.active ? '' : 1}">${w.active ? 'Stopped working here' : 'Working here again'}</button>` : ''}</form>`);
}

// ---------- History ----------
let logRows = [], logActor = '';
async function showHistory(more = false) {
  if (!more) { logRows = []; team = (await api('workers')).workers; }
  const r = await api('log', { actor: logActor || undefined, before: more ? logRows.at(-1)?.id : undefined });
  logRows.push(...r.rows);
  if (tab !== 'history') return;
  let last = '', html = '';
  for (const l of logRows) {
    const d = iso(new Date(l.at));
    if (d !== last) { html += `${last ? '</ul>' : ''}<h2>${d === today() ? 'Today' : niceY(d)}</h2><ul class="list">`; last = d; }
    html += `<li><div class="info"><div>${esc(l.detail)}</div><div class="time"><span class="who">${esc(l.actor)}</span> · ${new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div></div></li>`;
  }
  $('#main').innerHTML = `<select id="log-actor" aria-label="Who"><option value="">Everyone</option>${team.filter((w) => w.username || String(w.id) === logActor).map((w) => `<option value="${w.id}" ${String(w.id) === logActor ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
    ${html ? html + '</ul>' : '<p class="empty">Nothing here yet.</p>'}${r.more ? '<button class="ghost wide" data-act="more-log">Show older</button>' : ''}`;
}

// ---------- print / PDF ----------
function printReport() {
  const one = openWorker && ov.workers.find((x) => x.id === openWorker);
  const num = (v) => `<td class="num">${v < 0 ? '−' : ''}${fmt(Math.abs(v))}</td>`;
  const head = `<div class="rp-head"><div><img src="/logo-header.svg" alt="Wiket"><h1>${one ? esc(one.name) : 'Restaurant report'}</h1></div><div class="rp-meta"><strong>${niceY(period()[0])} – ${niceY(period()[1])}</strong></div></div>`;
  let body;
  if (one) {
    const r = account(one);
    body = `<table><tbody>${lines(r).map(([k, v]) => `<tr><td>${esc(k)}</td>${num(v)}</tr>`).join('')}</tbody><tfoot><tr><td>${r.give < 0 ? 'Owes the restaurant' : 'To give'}</td>${num(Math.abs(r.give))}</tr></tfoot></table>
      <h2>Details</h2><table><thead><tr><th>Date</th><th>What</th><th>Item</th><th class="num">Amount</th></tr></thead><tbody>${[...r.list].reverse().map((e) => `<tr><td>${nice(e.day)}</td><td>${LABEL[e.kind]}</td><td>${esc(e.kind === 'took' ? e.item || 'Money' : e.kind === 'worker_paid' ? e.item : '')}</td>${num(signOf(e) * e.amount)}</tr>`).join('')}</tbody></table>`;
  } else {
    const t = totals(), rs = ov.workers.map(account).filter(visible), bought = ov.entries.filter((e) => e.kind === 'store' || e.kind === 'worker_paid').reverse();
    body = `<div class="rp-sum">${[['Sales', t.sales], ['Bought for store', t.bought], ['Salaries', t.salaries], ['Left', t.left]].map(([k, v]) => `<div><span>${k}</span><strong>${v < 0 ? '−' : ''}${fmt(Math.abs(v))}</strong></div>`).join('')}</div>
      <h2>Workers</h2><table><thead><tr><th>Name</th>${['Before', 'Salary', 'Paid for store', 'Took', 'Already paid', 'To give'].map((h) => `<th class="num">${h}</th>`).join('')}</tr></thead><tbody>${rs.map((r) => `<tr><td>${esc(r.name)}</td>${[r.before, r.salaryIn, r.spent, -r.took, -r.paid, r.give].map(num).join('')}</tr>`).join('')}</tbody></table>
      <h2>Bought for store</h2><table><thead><tr><th>Date</th><th>Item</th><th>Who paid</th><th class="num">Amount</th></tr></thead><tbody>${bought.map((e) => `<tr><td>${nice(e.day)}</td><td>${esc(e.item)}</td><td>${esc(e.worker || 'Restaurant')}</td>${num(e.amount)}</tr>`).join('')}</tbody><tfoot><tr><td colspan="3">Total</td>${num(t.bought)}</tr></tfoot></table>`;
  }
  $('#print-area').innerHTML = head + body + `<div class="rp-foot">Printed ${new Date().toLocaleString()}</div>`;
  $('#print-area img').decode().catch(() => {}).then(() => window.print());
}

// ---------- dialog ----------
function openDialog(html) { $('#dlg').innerHTML = html; if (!$('#dlg').open) $('#dlg').showModal(); }
function entryDialog(title, k, e = {}, id = '') {
  openDialog(`<form data-form="entry" data-id="${id}" data-k="${k}" data-worker-id="${e.worker_id || ''}" autocomplete="off"><h3>${esc(title)}</h3>${entryFields(k, e)}
    <div class="row"><button class="primary">Save</button><button type="button" class="ghost" data-act="close">Cancel</button></div></form>`);
}

// ---------- item suggestions ----------
function suggest(input) {
  const box = input.parentElement.querySelector('.suggest'), s = input.value.trim().toLowerCase();
  const found = home.items.filter((n) => n.toLowerCase() !== s && n.toLowerCase().includes(s))
    .sort((a, b) => b.toLowerCase().startsWith(s) - a.toLowerCase().startsWith(s)).slice(0, 5);
  box.innerHTML = found.map((n) => `<li>${esc(n)}</li>`).join('');
  box.hidden = !found.length;
}
document.addEventListener('focusin', (e) => { if (e.target.name === 'item') suggest(e.target); });
document.addEventListener('input', (e) => { if (e.target.name === 'item') suggest(e.target); });
document.addEventListener('focusout', (e) => { if (e.target.name === 'item') $('.suggest', e.target.parentElement).hidden = true; });
document.addEventListener('pointerdown', (e) => {
  const li = e.target.closest('.suggest li');
  if (!li) return;
  e.preventDefault();
  const box = li.parentElement;
  box.parentElement.querySelector('input').value = li.textContent;
  box.hidden = true;
});

// ---------- events ----------
const FORMS = {
  async login(f) { enter((await api('login', Object.fromEntries(new FormData(f)))).user); },
  async setup(f) { enter((await api('setup', Object.fromEntries(new FormData(f)))).user); },
  async add(f) {
    const e = readEntry(f, kind);
    await api('saveEntry', e);
    addDay = isAdmin() ? e.day : today();
    toast('Saved'); await showAdd();
  },
  async sales(f) {
    const d = Object.fromEntries(new FormData(f));
    await api('saveSales', d);
    addDay = d.day; toast('Saved'); await showAdd();
  },
  async entry(f) {
    const e = readEntry(f, f.dataset.k);
    await api('saveEntry', { ...e, id: f.dataset.id || undefined, worker_id: e.worker_id || (['paid', 'salary'].includes(e.kind) ? f.dataset.workerId : undefined) });
    $('#dlg').close(); toast('Saved'); await show();
  },
  async worker(f) {
    const d = Object.fromEntries(new FormData(f));
    await api('saveWorker', { ...d, id: f.dataset.id || undefined, login: !!d.login, role: d.login && d.admin ? 'admin' : 'user', payday: Number(d.payday) });
    $('#dlg').close(); toast('Saved'); await show();
  },
  async password(f) {
    await api('password', Object.fromEntries(new FormData(f)));
    $('#dlg').close(); toast('Password changed');
  },
};
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, btn = $('button.primary', f);
  if (btn.disabled) return;
  btn.disabled = true;
  try { await FORMS[f.dataset.form](f); } catch (err) { toast(err.message); } finally { btn.disabled = false; }
});

const ACTS = {
  async logout() { await api('logout'); me = null; home = { workers: [], items: [], entries: [] }; ov = null; $('#print-area').innerHTML = ''; showLogin(false); },
  password() {
    openDialog(`<form data-form="password"><h3>Change password</h3><label>Old password<input name="old" type="password" required autocomplete="current-password"></label>
      <label>New password<input name="password" type="password" minlength="6" required autocomplete="new-password"></label>
      <div class="row"><button class="primary">Save</button><button type="button" class="ghost" data-act="close">Cancel</button></div></form>`);
  },
  close() { $('#dlg').close(); },
  async edit(b) {
    if (tab !== 'add') home = await api('home');
    const e = entriesById.get(+b.dataset.id);
    entryDialog(`Edit: ${LABEL[e.kind]}`, formKind(e), e, e.id);
  },
  async delete(b) {
    const e = entriesById.get(+b.dataset.id);
    if (!confirm(`Delete ${e.item || LABEL[e.kind]} ${fmt(e.amount)}?`)) return;
    await api('deleteEntry', { id: e.id }); toast('Deleted'); await show();
  },
  async 'delete-sales'() {
    if (!confirm(`Delete the sales of ${nice(addDay)}?`)) return;
    await api('deleteSales', { day: addDay }); toast('Deleted'); await showAdd();
  },
  async 'open-sales'(b) { kind = 'sales'; addDay = b.dataset.day; await show('add'); window.scrollTo(0, 0); },
  back() { openWorker = null; drawOverview(); },
  pay() {
    const r = account(ov.workers.find((w) => w.id === openWorker));
    entryDialog(`Pay ${r.name}`, 'paid', { worker_id: r.id, amount: r.give > 0 ? r.give : '', day: today() });
  },
  async took() {
    home = await api('home');
    const w = ov.workers.find((x) => x.id === openWorker);
    entryDialog(`${w.name} took`, 'took', { worker_id: w.id, worker: w.name, day: today() });
  },
  print: printReport,
  'new-worker'() { workerDialog(null); },
  'edit-worker'(b) { workerDialog(team.find((w) => w.id === +b.dataset.id)); },
  async active(b) {
    const w = team.find((x) => x.id === +b.dataset.id), on = !!b.dataset.on;
    if (!confirm(on ? `${w.name} works here again from today?` : `${w.name} stopped working? The salary is counted up to today and the login is closed. The history stays.`)) return;
    await api('setActive', { id: w.id, active: on }); $('#dlg').close(); await show();
  },
  'more-log': () => showHistory(true),
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const d = b.dataset;
  try {
    if (d.act) await ACTS[d.act](b);
    else if (d.tab) { openWorker = null; if (d.tab === 'add') addDay = today(); await show(d.tab); }
    else if (d.kind) { kind = d.kind; drawAdd(); }
    else if (d.range) { range = d.range; at = today(); await showOverview(); }
    else if (d.step) {
      const [a, z] = period();
      at = +d.step < 0 ? plus(a, -1) : plus(z, 1);
      if (at > today()) at = today();
      await showOverview();
    } else if (d.worker) { openWorker = +d.worker; drawOverview(); window.scrollTo(0, 0); }
  } catch (err) { toast(err.message); }
});
document.addEventListener('change', async (e) => {
  const t = e.target, f = t.form;
  try {
    if (t.id === 'log-actor') { logActor = t.value; await showHistory(); }
    else if (f?.dataset.form === 'sales' && t.name === 'day' && t.value) { addDay = t.value; await showAdd(); }
    else if (f?.dataset.form === 'worker') {
      $('#login-box').hidden = !f.login.checked;
      $('#payday-box').hidden = f.cycle.value === 'monthly';
      if (t.name === 'start_date') f.dataset.touched = 1;
      if (!f.dataset.id && !f.dataset.touched) f.start_date.value = defaultStart(f.cycle.value, +f.payday.value);
    }
  } catch (err) { toast(err.message); }
});

// ---------- start ----------
// Phones with the old installed version: drop its offline copy.
navigator.serviceWorker?.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
(async () => {
  try { const r = await api('me'); r.user ? enter(r.user) : showLogin(r.setup); }
  catch (e) { $('#main').innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
})();
