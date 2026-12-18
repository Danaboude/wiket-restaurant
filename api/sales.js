import { sql, ensureTable, checkPin } from './_db.js';

function parseBody(req) {
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Amount must be a positive number');
  const item = (b.item ?? '').toString().trim().slice(0, 200) || null;
  const soldAt = b.sold_at ? new Date(b.sold_at) : null;
  if (soldAt && isNaN(soldAt)) throw new Error('Invalid date');
  return { item, amount: Math.round(amount * 100) / 100, soldAt: soldAt ? soldAt.toISOString() : null };
}

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  try {
    await ensureTable();
    const id = req.query.id ? Number(req.query.id) : null;

    if (req.method === 'GET') {
      const from = req.query.from ? new Date(req.query.from) : null;
      const rows = from && !isNaN(from)
        ? await sql`SELECT id, item, amount::float AS amount, sold_at FROM sales_entries WHERE sold_at >= ${from.toISOString()} ORDER BY sold_at DESC LIMIT 2000`
        : await sql`SELECT id, item, amount::float AS amount, sold_at FROM sales_entries ORDER BY sold_at DESC LIMIT 2000`;
      return res.status(200).json(rows);
    }

    if (req.method === 'POST') {
      const { item, amount, soldAt } = parseBody(req);
      const [row] = await sql`INSERT INTO sales_entries (item, amount, sold_at) VALUES (${item}, ${amount}, COALESCE(${soldAt}::timestamptz, now()))
        RETURNING id, item, amount::float AS amount, sold_at`;
      return res.status(201).json(row);
    }

    if (req.method === 'PUT') {
      if (!id) return res.status(400).json({ error: 'Missing id' });
      const { item, amount, soldAt } = parseBody(req);
      const [row] = await sql`UPDATE sales_entries SET item = ${item}, amount = ${amount}, sold_at = COALESCE(${soldAt}::timestamptz, sold_at)
        WHERE id = ${id} RETURNING id, item, amount::float AS amount, sold_at`;
      return row ? res.status(200).json(row) : res.status(404).json({ error: 'Not found' });
    }

    if (req.method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'Missing id' });
      await sql`DELETE FROM sales_entries WHERE id = ${id}`;
      return res.status(204).end();
    }

    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    const bad = /Amount|date|JSON/.test(e.message);
    return res.status(bad ? 400 : 500).json({ error: e.message });
  }
}
