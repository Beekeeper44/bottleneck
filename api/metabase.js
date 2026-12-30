// GET /api/metabase?q=<questionId>   (signed-in users)
// Runs one of this app's Metabase questions and returns its rows.
// Env: METABASE_HOST, METABASE_API_KEY.
// Tries the export endpoint first (no 2,000-row cap), then the standard query endpoint.
import { requireUser } from './_auth.js';

// Only these. The API key can read far more than this app should hand out.
const QUESTIONS = new Set(['51382', '6310', '7527']);

export default async function handler(req, res) {
  if (!(await requireUser(req, res))) return;
  const host = (process.env.METABASE_HOST || '').trim().replace(/\/+$/, '');
  const key = (process.env.METABASE_API_KEY || '').trim();
  if (!host || !key) return res.status(500).json({ error: 'METABASE_HOST or METABASE_API_KEY is not set in Vercel' });

  const q = String(req.query.q || '');
  if (!QUESTIONS.has(q)) return res.status(403).json({ error: 'That question is not part of BottleNeck' });

  const tries = [];
  try {
    // 1) Export endpoint — form-encoded body, returns an array of row objects
    const r1 = await fetch(`${host}/api/card/${q}/query/json`, {
      method: 'POST',
      headers: { 'x-api-key': key, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'format_rows=false&parameters=%5B%5D',
    });
    const t1 = await r1.text();
    tries.push({ endpoint: 'query/json', status: r1.status, sample: t1.slice(0, 300) });
    if (r1.ok) {
      try { const d = JSON.parse(t1); if (Array.isArray(d)) return send(res, d); } catch {}
    }

    // 2) Standard query endpoint — returns { data: { cols, rows } }
    const r2 = await fetch(`${host}/api/card/${q}/query`, {
      method: 'POST',
      headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parameters: [] }),
    });
    const t2 = await r2.text();
    tries.push({ endpoint: 'query', status: r2.status, sample: t2.slice(0, 300) });
    if (r2.ok) {
      const d = JSON.parse(t2);
      if (d?.data?.rows && d?.data?.cols) {
        const names = d.data.cols.map(c => c.name || c.display_name);
        return send(res, d.data.rows.map(row => Object.fromEntries(row.map((v, i) => [names[i], v]))));
      }
      if (d?.error) tries[tries.length - 1].metabase_error = d.error;
    }
  } catch (e) {
    return res.status(502).json({ error: `Could not reach ${host}`, detail: String(e) });
  }
  const last = tries[tries.length - 1] || {};
  const hint = [401, 403].includes(last.status) ? 'API key rejected or no access to this question\'s collection'
             : last.status === 404 ? `question ${q} not found on ${host}` : 'Metabase returned an error';
  return res.status(502).json({ error: hint, tries });
}

function send(res, rows) {
  return res.status(200).json(rows);
}
