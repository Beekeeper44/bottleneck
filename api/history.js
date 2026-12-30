// GET /api/history -> { rows } newest first: every sport changed, every failed try, every pass.
// Rows are only ever added. Nothing in the app edits or deletes them.
import { requireUser, sql } from './_auth.js';
import { ensureStore } from './_store.js';

export default async function handler(req, res) {
  const me = await requireUser(req, res);
  if (!me) return;
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).json({ error: 'GET only' }); }
  try {
    await ensureStore();
    // Passes saved before the history existed come from the pass list.
    const rows = await sql`
      select h.*, coalesce(u.name, h.by_email, 'unknown') as who from (
        select id::text as id, at, by_email, step, record_id, from_sport, to_sport, ok, error, label, set_name, ac_number, url
        from bn_fix_log where not (step = 'approve' and ok)
        union all
        select 'p' || root_key, clicked_at, clicked_by, 'pass', substr(root_key, 4), null, null, true, null, null, null, null, null
        from mismatch_clicked m where section = 'pass'
          and not exists (select 1 from bn_fix_log l where l.step = 'pass' and l.record_id = substr(m.root_key, 4))
      ) h left join bn_users u on u.email = h.by_email
      order by h.at desc, h.id desc limit 5000`;
    return res.status(200).json({ rows });
  } catch (e) { console.error('history', e); return res.status(500).json({ error: 'Database error' }); }
}
