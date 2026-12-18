import { sql, ensureTable, checkPin } from './_db.js';

const COLS = 'id, item, person, amount::float AS amount, sold_at';
const clean = (v, max = 200) => (v ?? '').toString().trim().replace(/\s+/g, ' ').slice(0, max) || null;

function parseBody(req) {
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Amount must be a positive number');
  const soldAt = b.sold_at ? new Date(b.sold_at) : null;
  if (soldAt && isNaN(soldAt)) throw new Error('Invalid date');
  return {
    item: clean(b.item),
    person: clean(b.person, 100),
    amount: Math.round(amount * 100) / 100,
    soldAt: soldAt ? soldAt.toISOString() : null,
  };
}

// Reuse the spelling already saved for a name ("abdul" -> "Abdul").
const PERSON_SQL = (n) => `COALESCE((SELECT person FROM sales_entries WHERE lower(person) = lower($${n}) ORDER BY sold_at DESC LIMIT 1), $${n})`;

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  try {
    await ensureTable();
    const q = req.query;
    const id = q.id ? Number(q.id) : null;

    if (req.method === 'GET' && q.people) {
      const rows = await sql`SELECT person AS name, count(*)::int AS count, max(sold_at) AS last
        FROM sales_entries WHERE person IS NOT NULL GROUP BY person ORDER BY max(sold_at) DESC`;
      return res.status(200).json(rows);
    }

    if (req.method === 'GET') {
      const where = [], params = [];
      const from = q.from ? new Date(q.from) : null;
      if (from && !isNaN(from)) { params.push(from.toISOString()); where.push(`sold_at >= $${params.length}`); }
      if (q.person) { params.push(q.person); where.push(`lower(person) = lower($${params.length})`); }
      const rows = await sql.query(
        `SELECT ${COLS} FROM sales_entries ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sold_at DESC LIMIT 5000`,
        params);
      return res.status(200).json(rows);
    }

    if (req.method === 'POST') {
      const { item, person, amount, soldAt } = parseBody(req);
      const [row] = await sql.query(
        `INSERT INTO sales_entries (item, person, amount, sold_at)
         VALUES ($1, ${PERSON_SQL(2)}, $3, COALESCE($4::timestamptz, now())) RETURNING ${COLS}`,
        [item, person, amount, soldAt]);
      return res.status(201).json(row);
    }

    if (req.method === 'PUT') {
      if (!id) return res.status(400).json({ error: 'Missing id' });
      const { item, person, amount, soldAt } = parseBody(req);
      const [row] = await sql.query(
        `UPDATE sales_entries SET item = $1, person = ${PERSON_SQL(2)}, amount = $3,
           sold_at = COALESCE($4::timestamptz, sold_at) WHERE id = $5 RETURNING ${COLS}`,
        [item, person, amount, soldAt, id]);
      return row ? res.status(200).json(row) : res.status(404).json({ error: 'Not found' });
    }

    // Rename a person on all their sales: PATCH ?rename  { from, to }
    if (req.method === 'PATCH' && q.rename !== undefined) {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const from = clean(b.from, 100), to = clean(b.to, 100);
      if (!from || !to) return res.status(400).json({ error: 'Name is required' });
      const rows = await sql`UPDATE sales_entries SET person = ${to} WHERE lower(person) = lower(${from}) RETURNING id`;
      return res.status(200).json({ updated: rows.length });
    }

    if (req.method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'Missing id' });
      await sql`DELETE FROM sales_entries WHERE id = ${id}`;
      return res.status(204).end();
    }

    res.setHeader('Allow', 'GET, POST, PUT, PATCH, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    const bad = /Amount|date|JSON|Name/.test(e.message);
    return res.status(bad ? 400 : 500).json({ error: e.message });
  }
}
