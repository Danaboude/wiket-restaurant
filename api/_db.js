import { neon } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
export const sql = url ? neon(url) : null;

let ready;
export function ensureTable() {
  if (!sql) throw new Error('DATABASE_URL is not set');
  ready ??= sql`
    CREATE TABLE IF NOT EXISTS sales_entries (
      id      SERIAL PRIMARY KEY,
      item    TEXT,
      amount  NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
      sold_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`.then(() => sql`CREATE INDEX IF NOT EXISTS sales_entries_sold_at_idx ON sales_entries (sold_at DESC)`)
    .then(() => sql`ALTER TABLE sales_entries ADD COLUMN IF NOT EXISTS person TEXT`)
    .then(() => sql`CREATE INDEX IF NOT EXISTS sales_entries_person_idx ON sales_entries (lower(person))`);
  return ready;
}

// Optional PIN: set APP_PIN in Vercel env vars to lock the app.
export function checkPin(req, res) {
  const pin = process.env.APP_PIN;
  if (pin && req.headers['x-pin'] !== pin) {
    res.status(401).json({ error: 'Wrong PIN' });
    return false;
  }
  return true;
}
