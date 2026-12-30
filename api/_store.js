// api/_store.js — which rows are passed, opened or just fixed, and a log of every fix.
import { sql } from './_auth.js';
let ready = null;
export function ensureStore() {
  ready ??= (async () => {
    await sql`create table if not exists mismatch_clicked (
      root_key text primary key, section text not null default 'mismatch', clicked_at timestamptz not null default now())`;
    await sql`alter table mismatch_clicked add column if not exists clicked_by text`;
    await sql`alter table mismatch_clicked add column if not exists to_sport text`;
    await sql`create table if not exists bn_fix_log (
      id bigserial primary key, at timestamptz not null default now(), by_email text not null,
      step text not null, record_id text not null, from_sport text, to_sport text, ok boolean not null, error text)`;
    await sql`alter table bn_fix_log add column if not exists label text`;
    await sql`alter table bn_fix_log add column if not exists set_name text`;
    await sql`alter table bn_fix_log add column if not exists ac_number text`;
    await sql`alter table bn_fix_log add column if not exists url text`;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}
// to = the new sport, for a row that was just fixed
export const mark = (key, section, email, to = null) => sql`insert into mismatch_clicked (root_key, section, clicked_by, to_sport) values (${key}, ${section}, ${email}, ${to})
  on conflict (root_key) do update set section = excluded.section, clicked_by = excluded.clicked_by, to_sport = excluded.to_sport, clicked_at = now()`;
// step: set | card_type | approve | finish | pass | put_back
export const logFix = (r) => sql`insert into bn_fix_log (by_email, step, record_id, from_sport, to_sport, ok, error, label, set_name, ac_number, url)
  values (${r.by}, ${r.step}, ${r.id}, ${r.from ?? null}, ${r.to ?? null}, ${r.ok}, ${r.error ?? null},
    ${r.player ?? null}, ${r.setName ?? null}, ${r.ac ?? null}, ${r.url ?? null})`;
// What the screen was showing, so the history can name the card later.
export function info(b) {
  const x = b && typeof b.info === 'object' && b.info || {}, s = (v, n) => (v == null || v === '' ? null : String(v).slice(0, n));
  return { player: s(x.player, 200), setName: s(x.set, 300), ac: s(x.ac, 40),
    url: /^https:\/\/admin\.arenaclub\.com\//.test(x.url || '') ? s(x.url, 500) : null };
}
