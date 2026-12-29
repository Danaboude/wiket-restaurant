import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { ensureSchema, q, change } from './_db.js';
import { duePeriods, nextStart, salaryFor, addDays } from './_pay.js';

const scrypt = promisify(_scrypt);
const SESSION_DAYS = 30;

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- input checks ----------
const text = (v, max = 100) => (typeof v === 'string' ? v : '').trim().replace(/\s+/g, ' ').slice(0, max);
function money(v, { zero = false } = {}) {
  const n = v === '' || v == null ? NaN : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1e9 || (!zero && n === 0)) throw new Bad('Write a correct amount');
  return Math.round(n * 100) / 100;
}
function day(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) throw new Bad('Choose a correct date');
  const d = new Date(v + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== v) throw new Bad('Choose a correct date');
  return v;
}
function pastDay(v, today) {
  if (day(v) > today) throw new Bad('The date cannot be in the future');
  return v;
}
const int = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 2e9) throw new Bad('Not found', 404); return n; };
// The phone tells us its local date; accept it only if it is a real "today" somewhere.
function todayFrom(v) {
  const utc = new Date().toISOString().slice(0, 10);
  return day(v) >= addDays(utc, -1) && v <= addDays(utc, 1) ? v : utc;
}
const fmt = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- passwords & sessions ----------
async function hashPassword(p) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + (await scrypt(p, salt, 32)).toString('hex');
}
async function checkPassword(p, stored) {
  const [salt, hash] = (stored || '00:' + '00'.repeat(32)).split(':');
  const got = await scrypt(p, Buffer.from(salt, 'hex'), 32);
  return timingSafeEqual(got, Buffer.from(hash, 'hex')) && !!stored;
}
function newPassword(v) {
  if (typeof v !== 'string' || v.length < 4 || v.length > 200) throw new Bad('Password needs at least 4 numbers or letters');
  return v;
}
function newUsername(v) {
  const u = text(v, 40).toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw new Bad('Username: at least 3 letters or numbers, no spaces');
  return u;
}
const sha = (t) => createHash('sha256').update(t).digest('hex');
const cookieToken = (req) => /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
const setCookie = (res, token, age) =>
  res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`);

async function startSession(res, id) {
  const token = randomBytes(32).toString('hex');
  await q(`WITH old AS (DELETE FROM @sessions WHERE expires_at < now())
    INSERT INTO @sessions VALUES ($1, $2, now() + make_interval(days => $3::int))`, [sha(token), id, SESSION_DAYS]);
  setCookie(res, token, SESSION_DAYS * 86400);
}
async function currentUser(req) {
  const t = cookieToken(req);
  if (!t) return null;
  const [u] = await q(`SELECT w.id, w.name, w.role FROM @sessions s JOIN @workers w ON w.id = s.worker_id
    WHERE s.token_hash = $1 AND s.expires_at > now() AND w.active AND w.username IS NOT NULL`, [sha(t)]);
  return u || null;
}
const publicUser = (u) => u && { id: u.id, name: u.name, role: u.role };

// ---------- shared queries ----------
const WORKER = `w.id, w.name, w.role, w.username, w.salary::float8 AS salary, w.cycle, w.payday,
  w.start_date::text AS start_date, w.active,
  (SELECT max(period_end)::text FROM @entries e WHERE e.worker_id = w.id AND e.kind = 'salary') AS last_end`;
const ENTRY = `e.id, e.kind, e.worker_id, w.name AS worker, e.item, e.amount::float8 AS amount, e.day::text AS day,
  e.created_at, e.created_by, c.name AS by_name`;
const ENTRY_FROM = `@entries e LEFT JOIN @workers w ON w.id = e.worker_id LEFT JOIN @workers c ON c.id = e.created_by`;

const getWorkers = () => q(`SELECT ${WORKER} FROM @workers w ORDER BY w.active DESC, lower(w.name)`);
async function getWorker(id) {
  const [w] = await q(`SELECT ${WORKER} FROM @workers w WHERE w.id = $1`, [int(id)]);
  if (!w) throw new Bad('Worker not found', 404);
  return w;
}

async function addSalaries(list) { // [{w, start, end, amount, days, full}]
  if (!list.length) return;
  await q(`WITH d AS (
      SELECT * FROM unnest($1::int[], $2::numeric[], $3::date[], $4::text[], $5::text[]) AS t(wid, amt, pe, item, detail)
    ), x AS (
      INSERT INTO @entries (kind, worker_id, amount, day, period_end, item)
      SELECT 'salary', wid, amt, pe, pe, item FROM d
      ON CONFLICT (worker_id, period_end) WHERE kind = 'salary' DO NOTHING RETURNING worker_id, period_end
    ) INSERT INTO @log (actor, detail) SELECT 'Automatic', d.detail FROM d JOIN x ON x.worker_id = d.wid AND x.period_end = d.pe`,
  [list.map((p) => p.w.id), list.map((p) => p.amount), list.map((p) => p.end),
    list.map((p) => (p.days < p.full ? `Salary (${p.days} of ${p.full} days)` : 'Salary')),
    list.map((p) => `Salary added for ${p.w.name}: ${fmt(p.amount)} (payday ${p.end})`)]);
}
// Paydays that have passed become salary lines. Runs whenever the admin opens a page.
const accrue = (workers, today) => addSalaries(workers.flatMap((w) => duePeriods(w, today).map((p) => ({ w, ...p }))));

const KINDS = {
  store: (e) => `Bought ${e.item} for the store: ${fmt(e.amount)}`,
  worker_paid: (e) => `${e.worker} paid for ${e.item} for the store: ${fmt(e.amount)}`,
  took: (e) => `${e.worker} took ${e.item || 'money'}: ${fmt(e.amount)}`,
  paid: (e) => `Paid ${e.worker}: ${fmt(e.amount)}`,
  salary: (e) => `Salary of ${e.worker}: ${fmt(e.amount)}`,
};
const describe = (e) => `${KINDS[e.kind](e)} (${e.day})`;

async function editableEntry(id, user) {
  const [e] = await q(`SELECT ${ENTRY}, e.created_at > now() - interval '24 hours' AS fresh
    FROM ${ENTRY_FROM} WHERE e.id = $1 AND e.deleted_at IS NULL`, [int(id)]);
  if (!e || (user.role !== 'admin' && e.created_by !== user.id)) throw new Bad('Not found', 404);
  if (user.role !== 'admin' && !e.fresh) throw new Bad('This is older than one day. Ask the admin to change it.', 403);
  return e;
}

// ---------- actions ----------
const open = {
  async me({ user }) {
    if (user) return { user: publicUser(user) };
    const [r] = await q(`SELECT EXISTS (SELECT 1 FROM @workers WHERE role = 'admin') AS ok`);
    return { user: null, setup: !r.ok };
  },
  // Works once: only while there is no admin.
  async setup({ b, res, today }) {
    const name = text(b.name), username = newUsername(b.username), pw = newPassword(b.password);
    if (!name) throw new Bad('Write your name');
    const [w] = await q(`WITH x AS (
        INSERT INTO @workers (id, name, role, username, pass_hash, start_date)
        SELECT 1, $1::text, 'admin', $2::text, $3::text, $4::date WHERE NOT EXISTS (SELECT 1 FROM @workers)
        ON CONFLICT DO NOTHING RETURNING id, name, role
      ), s AS (SELECT setval(pg_get_serial_sequence('@workers', 'id'), 1) FROM x),
      l AS (INSERT INTO @log (actor_id, actor, detail) SELECT id, name, 'Created the admin account' FROM x)
      SELECT x.* FROM x, s`, [name, username, await hashPassword(pw), today]);
    if (!w) throw new Bad('The admin already exists. Please log in.', 403);
    await startSession(res, w.id);
    return { user: publicUser(w) };
  },
  async login({ b, res }) {
    const username = text(b.username, 40).toLowerCase();
    const pw = typeof b.password === 'string' ? b.password.slice(0, 200) : '';
    const [w] = await q(`SELECT id, name, role, pass_hash, coalesce(locked_until > now(), false) AS locked
      FROM @workers WHERE username = $1 AND active`, [username]);
    if (w?.locked) throw new Bad('Too many tries. Wait 10 minutes.', 429);
    if (!(await checkPassword(pw, w?.pass_hash))) {
      if (w) await q(`UPDATE @workers SET fails = CASE WHEN fails >= 7 THEN 0 ELSE fails + 1 END,
        locked_until = CASE WHEN fails >= 7 THEN now() + interval '10 minutes' END WHERE id = $1`, [w.id]);
      throw new Bad('Wrong username or password', 401);
    }
    await q(`UPDATE @workers SET fails = 0, locked_until = NULL WHERE id = $1`, [w.id]);
    await startSession(res, w.id);
    return { user: publicUser(w) };
  },
  async logout({ req, res }) {
    const t = cookieToken(req);
    if (t) await q(`DELETE FROM @sessions WHERE token_hash = $1`, [sha(t)]);
    setCookie(res, '', 0);
    return {};
  },
};

const anyUser = {
  async home({ user, b, today }) {
    const d = user.role === 'admin' && b.day ? day(b.day) : today;
    const [workers, items, entries, sales] = await Promise.all([
      q(`SELECT id, name FROM @workers WHERE active ORDER BY lower(name)`),
      q(`SELECT item FROM (SELECT DISTINCT ON (lower(item)) item, created_at FROM @entries
          WHERE item IS NOT NULL AND kind IN ('store','worker_paid','took') AND deleted_at IS NULL
          ORDER BY lower(item), created_at DESC) t ORDER BY created_at DESC LIMIT 300`),
      user.role === 'admin'
        ? q(`SELECT ${ENTRY} FROM ${ENTRY_FROM} WHERE e.deleted_at IS NULL AND e.day = $1 ORDER BY e.id DESC`, [d])
        : q(`SELECT ${ENTRY}, e.created_at > now() - interval '24 hours' AS fresh FROM ${ENTRY_FROM}
            WHERE e.deleted_at IS NULL AND e.created_by = $1 ORDER BY e.day DESC, e.id DESC LIMIT 50`, [user.id]),
      user.role === 'admin' ? q(`SELECT amount::float8 AS amount FROM @daily_sales WHERE day = $1`, [d]) : [],
    ]);
    return { workers, items: items.map((i) => i.item), entries, sales: sales[0]?.amount ?? null };
  },

  async saveEntry({ user, b, today }) {
    const admin = user.role === 'admin';
    const old = b.id ? await editableEntry(b.id, user) : null;
    const kind = old && ['salary', 'paid'].includes(old.kind) ? old.kind : b.kind;
    if (!['store', 'worker_paid', 'took'].includes(kind) && !(admin && (kind === 'paid' || (kind === 'salary' && old)))) {
      throw new Bad('Not allowed', 403);
    }
    const e = { kind, item: text(b.item) || null, amount: money(b.amount, { zero: kind === 'salary' }), worker_id: null };
    if (kind === 'salary') { e.day = old.day; e.item = old.item; } else e.day = pastDay(b.day, today);
    if ((kind === 'store' || kind === 'worker_paid') && !e.item) throw new Bad('Write the item, like meat or bread');
    if (kind !== 'store') {
      const wid = old && ['salary', 'paid'].includes(kind) ? old.worker_id : b.worker_id;
      if (!wid) throw new Bad('Choose the worker');
      const w = await getWorker(wid);
      if (!w.active && !admin && w.id !== old?.worker_id) throw new Bad('Choose the worker');
      e.worker_id = w.id; e.worker = w.name;
    }
    const vals = [e.kind, e.worker_id, e.item, e.amount, e.day];
    const rows = old
      ? await change(user, `Changed: ${describe(old)} → ${describe(e)}`,
        `UPDATE @entries SET kind = $1, worker_id = $2::int, item = $3, amount = $4, day = $5::date
         WHERE id = $6 AND deleted_at IS NULL RETURNING id`, [...vals, old.id])
      : await change(user, describe(e),
        `INSERT INTO @entries (kind, worker_id, item, amount, day, created_by) VALUES ($1, $2::int, $3, $4, $5::date, $6) RETURNING id`,
        [...vals, user.id]);
    if (!rows.length) throw new Bad('Not found', 404);
    return { id: rows[0].id };
  },

  async deleteEntry({ user, b }) {
    const e = await editableEntry(b.id, user);
    await change(user, `Deleted: ${describe(e)}`,
      `UPDATE @entries SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [e.id]);
    return {};
  },

  async password({ user, b, req }) {
    const [w] = await q(`SELECT pass_hash FROM @workers WHERE id = $1`, [user.id]);
    if (!(await checkPassword(String(b.old || '').slice(0, 200), w.pass_hash))) throw new Bad('Your old password is wrong');
    await change(user, 'Changed own password', `UPDATE @workers SET pass_hash = $1 WHERE id = $2 RETURNING id`,
      [await hashPassword(newPassword(b.password)), user.id]);
    await q(`DELETE FROM @sessions WHERE worker_id = $1 AND token_hash <> $2`, [user.id, sha(cookieToken(req))]);
    return {};
  },
};

const adminOnly = {
  async saveSales({ user, b, today }) {
    const d = pastDay(b.day, today), amount = money(b.amount, { zero: true });
    const [old] = await q(`SELECT amount::float8 AS amount FROM @daily_sales WHERE day = $1`, [d]);
    await change(user, old ? `Changed sales of ${d}: ${fmt(old.amount)} → ${fmt(amount)}` : `Sales of ${d}: ${fmt(amount)}`,
      `INSERT INTO @daily_sales (day, amount) VALUES ($1::date, $2) ON CONFLICT (day) DO UPDATE SET amount = $2 RETURNING day`, [d, amount]);
    return {};
  },
  async deleteSales({ user, b }) {
    const d = day(b.day);
    await change(user, `Deleted sales of ${d}`, `DELETE FROM @daily_sales WHERE day = $1::date RETURNING day`, [d]);
    return {};
  },

  async overview({ b, today }) {
    const from = day(b.from), to = day(b.to);
    if (from > to) throw new Bad('Choose correct dates');
    let workers = await getWorkers();
    if (workers.some((w) => duePeriods(w, today).length)) { await accrue(workers, today); workers = await getWorkers(); }
    const [entries, before, sales] = await Promise.all([
      q(`SELECT ${ENTRY} FROM ${ENTRY_FROM} WHERE e.deleted_at IS NULL AND e.day BETWEEN $1 AND $2 ORDER BY e.day DESC, e.id DESC`, [from, to]),
      q(`SELECT worker_id, sum(CASE WHEN kind IN ('salary','worker_paid') THEN amount ELSE -amount END)::float8 AS bal
         FROM @entries WHERE deleted_at IS NULL AND worker_id IS NOT NULL AND day < $1 GROUP BY worker_id`, [from]),
      q(`SELECT day::text AS day, amount::float8 AS amount FROM @daily_sales WHERE day BETWEEN $1 AND $2 ORDER BY day DESC`, [from, to]),
    ]);
    const bal = new Map(before.map((r) => [r.worker_id, r.bal]));
    return {
      entries, sales,
      workers: workers.map((w) => ({
        id: w.id, name: w.name, active: w.active, salary: w.salary, before: bal.get(w.id) || 0,
        // Paydays still to come inside this range (e.g. this Saturday).
        coming: duePeriods(w, to).filter((p) => p.end > today && p.end >= from).map((p) => ({ day: p.end, amount: p.amount, days: p.days, full: p.full })),
      })),
    };
  },

  async workers() { return { workers: (await getWorkers()).map(({ last_end, ...w }) => w) }; },

  async saveWorker({ user, b, today }) {
    const old = b.id ? await getWorker(b.id) : null;
    const w = {
      name: text(b.name), role: b.role === 'admin' ? 'admin' : 'user',
      salary: money(b.salary || 0, { zero: true }), cycle: b.cycle === 'monthly' ? 'monthly' : 'weekly',
      payday: Number(b.payday ?? 6), start_date: day(b.start_date),
      username: b.login ? newUsername(b.username) : null,
    };
    if (!w.name) throw new Bad('Write the name');
    if (!Number.isInteger(w.payday) || w.payday < 0 || w.payday > 6) throw new Bad('Choose the payday');
    if (w.start_date < addDays(today, -400) && w.start_date !== old?.start_date) throw new Bad('The start date is too old');
    if (w.role === 'admin' && !w.username) throw new Bad('An admin needs a login');
    if (old?.id === user.id && (w.role !== 'admin' || !w.username)) throw new Bad('You cannot remove your own admin access');
    if (w.username && !old?.username && !b.password) throw new Bad('Write a password for the login');
    const hash = w.username && b.password ? await hashPassword(newPassword(b.password)) : null;

    if (old) {
      await accrue([old], today); // past paydays keep the old salary
      if (old.start_date !== w.start_date) {
        const [p] = await q(`SELECT EXISTS (SELECT 1 FROM @entries WHERE worker_id = $1 AND kind = 'paid' AND deleted_at IS NULL) AS yes`, [old.id]);
        if (p.yes) throw new Bad('You already paid this worker, so the start date cannot change');
        await q(`DELETE FROM @entries WHERE worker_id = $1 AND kind = 'salary'`, [old.id]);
      }
    }
    const pay = (x) => (x.salary ? `${fmt(x.salary)} ${x.cycle}` : 'no salary');
    const vals = [w.name, w.role, w.username, w.salary, w.cycle, w.payday, w.start_date, hash];
    if (!old) {
      const [r] = await change(user, `Added worker ${w.name} (${pay(w)}${w.username ? ', login ' + w.username : ', no login'}${w.role === 'admin' ? ', admin' : ''})`,
        `INSERT INTO @workers (name, role, username, salary, cycle, payday, start_date, pass_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8) RETURNING id`, vals);
      return { id: r.id };
    }
    const diffs = [];
    if (old.name !== w.name) diffs.push(`name ${old.name} → ${w.name}`);
    if (pay(old) !== pay(w)) diffs.push(`salary ${pay(old)} → ${pay(w)}`);
    if (old.payday !== w.payday) diffs.push('payday');
    if (old.start_date !== w.start_date) diffs.push(`start date ${old.start_date} → ${w.start_date}`);
    if (old.role !== w.role) diffs.push(`now ${w.role}`);
    if (old.username !== w.username) diffs.push(w.username ? `login ${w.username}` : 'login removed');
    if (hash) diffs.push('new password');
    if (!diffs.length) return { id: old.id };
    await change(user, `Changed worker ${old.name}: ${diffs.join(', ')}`,
      `UPDATE @workers SET name=$1, role=$2, username=$3, salary=$4, cycle=$5, payday=$6, start_date=$7::date,
         pass_hash = CASE WHEN $3::text IS NULL THEN NULL ELSE coalesce($8, pass_hash) END, fails = 0, locked_until = NULL
       WHERE id = $9 RETURNING id`, [...vals, old.id]);
    if ((hash || !w.username) && old.id !== user.id) await q(`DELETE FROM @sessions WHERE worker_id = $1`, [old.id]);
    return { id: old.id };
  },

  async setActive({ user, b, today }) {
    const w = await getWorker(b.id);
    if (w.id === user.id) throw new Bad('You cannot stop yourself');
    if (w.active === !!b.active) return {};
    if (w.active) { // leaving: add salary for the days since the last payday
      await accrue([w], today);
      const fresh = await getWorker(w.id), start = nextStart(fresh);
      if (fresh.salary > 0 && start <= today) await addSalaries([{ w: fresh, end: today, ...salaryFor(fresh, start, today) }]);
      await q(`DELETE FROM @sessions WHERE worker_id = $1`, [w.id]);
      await change(user, `${w.name} stopped working`, `UPDATE @workers SET active = false WHERE id = $1 RETURNING id`, [w.id]);
    } else {
      await change(user, `${w.name} is working again`, `UPDATE @workers SET active = true, start_date = $2::date WHERE id = $1 RETURNING id`, [w.id, today]);
    }
    return {};
  },

  async log({ b }) {
    const rows = await q(`SELECT id, at, actor, detail FROM @log
      WHERE ($1::int IS NULL OR id < $1::int) AND ($2::int IS NULL OR actor_id = $2::int) ORDER BY id DESC LIMIT 51`,
    [b.before ? int(b.before) : null, b.actor ? int(b.actor) : null]);
    return { rows: rows.slice(0, 50), more: rows.length > 50 };
  },
};

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') throw new Bad('Method not allowed', 405);
    const site = req.headers['sec-fetch-site'];
    if (!/^application\/json/.test(req.headers['content-type'] || '') || (site && site !== 'same-origin')) throw new Bad('Not allowed', 403);
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const a = String(b.a || '');
    await ensureSchema();
    const user = await currentUser(req);
    const ctx = { req, res, b, user, today: todayFrom(b.today) };
    if (has(open, a)) return res.status(200).json(await open[a](ctx));
    if (!user) throw new Bad('Please log in', 401);
    if (has(anyUser, a)) return res.status(200).json(await anyUser[a](ctx));
    if (has(adminOnly, a)) {
      if (user.role !== 'admin') throw new Bad('Only the admin can do this', 403);
      return res.status(200).json(await adminOnly[a](ctx));
    }
    throw new Bad('Not found', 404);
  } catch (e) {
    if (e instanceof Bad) return res.status(e.status).json({ error: e.message });
    if (e.code === '23505') return res.status(400).json({ error: 'This name or username is already used' });
    console.error(e);
    return res.status(500).json({ error: 'Something went wrong. Try again.' });
  }
}
