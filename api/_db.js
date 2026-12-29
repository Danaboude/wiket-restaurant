import { neon } from '@neondatabase/serverless';

// Everything lives in its own schema: this database is shared with another app.
const S = process.env.DB_SCHEMA === 'restaurant_test' ? 'restaurant_test' : 'restaurant';
let sql;
const client = () => {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return (sql ??= neon(url));
};

const DDL = [
  `CREATE SCHEMA IF NOT EXISTS ${S}`,
  // A worker is also a user. No username = no login.
  `CREATE TABLE IF NOT EXISTS ${S}.workers (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    username TEXT UNIQUE,
    pass_hash TEXT,
    salary NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (salary >= 0),
    cycle TEXT NOT NULL DEFAULT 'weekly' CHECK (cycle IN ('weekly','monthly')),
    payday INT NOT NULL DEFAULT 6 CHECK (payday BETWEEN 0 AND 6),
    start_date DATE NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    fails INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS workers_name_idx ON ${S}.workers (lower(name))`,
  `CREATE TABLE IF NOT EXISTS ${S}.sessions (
    token_hash TEXT PRIMARY KEY,
    worker_id INT NOT NULL REFERENCES ${S}.workers(id),
    expires_at TIMESTAMPTZ NOT NULL
  )`,
  // store: bought with restaurant money. worker_paid: worker's own money (+).
  // took: worker took money/items (-). salary: added on payday (+). paid: given to worker (-).
  `CREATE TABLE IF NOT EXISTS ${S}.entries (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('store','worker_paid','took','salary','paid')),
    worker_id INT REFERENCES ${S}.workers(id),
    item TEXT,
    amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
    day DATE NOT NULL,
    period_end DATE,
    created_by INT REFERENCES ${S}.workers(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ,
    CHECK ((kind = 'store') = (worker_id IS NULL))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS entries_salary_idx ON ${S}.entries (worker_id, period_end) WHERE kind = 'salary'`,
  `CREATE INDEX IF NOT EXISTS entries_day_idx ON ${S}.entries (day)`,
  `CREATE TABLE IF NOT EXISTS ${S}.daily_sales (
    day DATE PRIMARY KEY,
    amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0)
  )`,
  `CREATE TABLE IF NOT EXISTS ${S}.log (
    id SERIAL PRIMARY KEY,
    at TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor_id INT,
    actor TEXT NOT NULL,
    detail TEXT NOT NULL
  )`,
];

let ready;
export function ensureSchema() {
  ready ??= (async () => {
    const c = client();
    const [r] = await c.query(`SELECT to_regclass('${S}.log') IS NOT NULL AS ok`);
    if (!r.ok) await c.transaction(DDL.map((q) => c.query(q)));
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

// "@table" in a query means restaurant.table
const expand = (t) => t.replace(/@(workers|sessions|entries|daily_sales|log)\b/g, `${S}.$1`);
export const q = (text, params = []) => client().query(expand(text), params);

// Run one change and write its history line in the same statement, so neither can happen alone.
export function change(actor, detail, text, params = []) {
  const n = params.length;
  return q(`WITH x AS (${text}), l AS (
      INSERT INTO @log (actor_id, actor, detail)
      SELECT $${n + 1}::int, $${n + 2}::text, $${n + 3}::text WHERE EXISTS (SELECT 1 FROM x)
    ) SELECT * FROM x`, [...params, actor.id, actor.name, detail]);
}
