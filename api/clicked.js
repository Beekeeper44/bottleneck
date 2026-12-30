// Rows handled in the app, shared by everyone.
// GET    -> { keys, pass, fixed }   keys = opened (Pending Data Issue, Customer Support)
//                                   pass = mismatches that don't need fixing
//                                   fixed = [{ key, to }] sports changed in the last 24 hours, until Metabase catches up
// POST   { root_key, section }      section 'pass' for a mismatch
// DELETE { root_key }               put it back
import { requireUser, sql } from './_auth.js';
import { ensureStore, mark, logFix, info } from './_store.js';

export default async function handler(req, res) {
  const me = await requireUser(req, res);
  if (!me) return;
  try {
    await ensureStore();
    if (req.method === 'GET') {
      const rows = await sql`select root_key, section, to_sport from mismatch_clicked
        where section <> 'fixed' or clicked_at > now() - interval '24 hours'`;
      const of = (f) => rows.filter(f).map((r) => r.root_key);
      return res.status(200).json({
        // Cards that were only opened under the old rule are not passes, so they come back to the list.
        keys: of((r) => r.section !== 'pass' && r.section !== 'fixed' && !r.root_key.startsWith('mm-')),
        pass: of((r) => r.section === 'pass'), fixed: rows.filter((r) => r.section === 'fixed' && r.to_sport).map((r) => ({ key: r.root_key, to: r.to_sport })) });
    }
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const key = String(body.root_key || '').trim();
    if (!/^[\w-]{1,64}$/.test(key)) return res.status(400).json({ error: 'root_key is required' });
    // Passes on Mis-match Set go in the history. Opening a card on the other tabs changes nothing, so it doesn't.
    const note = async (step) => { if (key.startsWith('mm-')) await logFix({ by: me.email, step, id: key.slice(3), ok: true, ...info(body) }); };
    if (req.method === 'POST') { await mark(key, key.startsWith('mm-') ? 'pass' : 'opened', me.email); await note('pass'); return res.status(200).json({ ok: true }); }
    if (req.method === 'DELETE') { await sql`delete from mismatch_clicked where root_key = ${key}`; await note('put_back'); return res.status(200).json({ ok: true }); }
    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) { console.error('clicked', e); return res.status(500).json({ error: 'Database error' }); }
}
