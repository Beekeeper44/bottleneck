// POST /api/fix — changes a sport in admin. Admins only.
//   { step: 'look',      cardId }                 read the live set, card type and card sport
//   { step: 'set',       setId, from, to }             set sport
//   { step: 'card_type', cardId, from, to, set }       card type sport -> to
//   { step: 'approve',   cardId, from, to, set, task } approve the card type
//   { step: 'finish',    cardId, from, to, set }       rebuild images, approve review, confirm
// from/to = the old and new sport. set = the set's sport at that moment.
//
// The list comes from Snowflake and can be behind. So every write first reads
// admin, and stops if the set or card no longer has the sport the screen showed.
import { requireUser } from './_auth.js';
import { ensureStore, mark, logFix, info } from './_store.js';
import * as admin from './_admin.js';

// The sports admin has today. Anything else is a typo, not a sport.
const SPORTS = new Set(['baseball', 'basketball', 'boxing', 'combat', 'dc', 'digimon', 'disney', 'dragon_ball', 'football', 'game_of_thrones',
  'garbage_pail_kids', 'golf', 'hockey', 'magic', 'marvel', 'media', 'metazoo', 'multi_sport', 'olympics', 'one_piece', 'other', 'pokemon',
  'racing', 'riftbound', 'soccer', 'star_trek', 'star_wars', 'tennis', 'volleyball', 'wrestling', 'yugioh']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });

async function look(cardId) {
  const card = await admin.getCard(cardId);
  const [set, type] = await Promise.all([admin.getSet(admin.setIdOf(card)), admin.getCardType(admin.typeIdOf(card))]);
  return { card, set, type };
}

export default async function handler(req, res) {
  const me = await requireUser(req, res, 'admin');
  if (!me) return;
  let entry = null, changed = false;
  try {
    if (req.method !== 'POST') throw fail(405, 'POST only');
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw fail(415, 'Send JSON.');
    const b = (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body) || {};
    const { step, from, to } = b, id = step === 'set' ? b.setId : b.cardId;
    if (!['look', 'card_type', 'approve', 'finish', 'set'].includes(step)) throw fail(400, 'Unknown step.');
    if (!UUID.test(id || '')) throw fail(400, 'Bad ID.');
    if (!admin.connected()) throw fail(503, 'Admin is not connected. Link SUPERTOKENS_CONNECTION_URI and SUPERTOKENS_API_KEY in Vercel, like Merge, then redeploy.');

    if (step === 'look') {
      const { card, set, type } = await look(id);
      return res.status(200).json({ set: set.sport, type: type.sport, card: card.sport });
    }
    await ensureStore();   // no database, no log, no write
    entry = { by: me.email, step, id, from, to, ...info(b) };

    if (!SPORTS.has(to)) throw fail(400, 'Pick a sport from the list.');

    if (step === 'set') {
      const set = await admin.getSet(id);
      if (set.sport !== to) {
        if (set.sport !== from) throw fail(409, `This set now reads "${set.sport}" in admin. Refresh the list.`);
        await admin.saveSetSport(set, to); changed = true;
      }
      await mark('set-' + id, 'fixed', me.email, to);
    } else {
      const { card, set, type } = await look(id);
      if (set.sport !== b.set) throw fail(409, `The set now reads "${set.sport}" in admin. Refresh the list.`);
      if (card.sport !== from && card.sport !== to) throw fail(409, `This card now reads "${card.sport}" in admin. Refresh the list.`);
      if (step === 'card_type') { entry.from = type.sport; if (type.sport !== to) { await admin.saveTypeSport(type, to); changed = true; } }
      else if (type.sport !== to) throw fail(409, 'The card type has not been changed yet.');
      else if (step === 'approve') { if (card.sport !== to) { await admin.approveCardType(card, UUID.test(b.task || '') ? b.task : null, to); changed = true; } }
      else { if (card.sport !== to) { await admin.publishAndApprove(card, to); changed = true; } await mark('mm-' + id, 'fixed', me.email, to); }
    }
    // The change is already in admin, so a log problem must not read as a failed fix.
    if (changed) { try { await logFix({ ...entry, ok: true }); } catch (x) { console.error('fix log', x, entry); } }
    return res.status(200).json({ ok: true });
  } catch (e) {
    if (entry) { try { await logFix({ ...entry, ok: false, error: e.message }); } catch (x) { console.error('fix log', x); } }
    if (!e.status) console.error('fix', e);
    return res.status(e.status || 502).json({ error: e.message });
  }
}
