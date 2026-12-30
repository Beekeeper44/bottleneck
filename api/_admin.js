// api/_admin.js — signs in to Arena admin and changes one card, card type or set.
// Ported from Merge v1.9.7 (api/admin-merge.js + api/admin-category.js), where the
// same calls moved the Riftbound cards. Field lists are copied as they are there:
// admin rejects a save that carries a column its table doesn't have.
//
// Env: SUPERTOKENS_CONNECTION_URI, SUPERTOKENS_API_KEY, ADMIN_SESSION_MFA_DONE=true
//      (link the same shared variables Merge uses)
//      METABASE_HOST, METABASE_API_KEY (for the live card lookup)

const env = (k, d = '') => String(process.env[k] || d).trim().replace(/^["']|["']$/g, '');
export const API = env('ADMIN_API_BASE', 'https://admin-api.arenaclub.com').replace(/\/+$/, '');
const USER = () => env('ADMIN_SESSION_USER_ID', '2290bf05-5cae-4a26-89a8-1c1360166c7f');
const TENANT = () => env('ADMIN_SESSION_TENANT_ID', 'arena-admin');
export const connected = () => !!(env('SUPERTOKENS_CONNECTION_URI') && env('SUPERTOKENS_API_KEY'));

// Approvals are credited to this grader, as in Merge.
const REVIEWER = () => ({
  graderId: env('CATEGORY_REVIEW_GRADER_ID', 'bb79c574-5319-4368-88d3-67d75a73b6d2'),
  userId: env('CATEGORY_REVIEW_USER_ID', '2290bf05-5cae-4a26-89a8-1c1360166c7f'),
  name: env('CATEGORY_REVIEW_NAME', 'Alan Bailey'),
});

// ---- admin session (SuperTokens) ----
let session = null, pending = null, cdiOk = null;
async function claims(uri, headers) {
  const now = Date.now(), out = {}, q = encodeURIComponent(USER());
  try {
    let r = await fetch(`${uri}/${TENANT()}/recipe/user/roles?userId=${q}`, { headers });
    if (r.status === 404) r = await fetch(`${uri}/recipe/user/roles?userId=${q}`, { headers });
    const roles = (await r.json()).roles || [], perms = new Set();
    for (const role of roles) {
      const p = await fetch(`${uri}/recipe/role/permissions?role=${encodeURIComponent(role)}`, { headers }).then((x) => x.json()).catch(() => ({}));
      (p.permissions || []).forEach((x) => perms.add(x));
    }
    if (roles.length) { out['st-role'] = { v: roles, t: now }; out['st-perm'] = { v: [...perms], t: now }; }
  } catch { /* no roles: plain session */ }
  if (env('ADMIN_SESSION_MFA_DONE', 'false').toLowerCase() === 'true') {
    const f = env('ADMIN_SESSION_MFA_FACTORS', 'emailpassword,thirdparty,totp,otp-email,otp-phone,link-email,link-phone').split(',').map((x) => x.trim()).filter(Boolean);
    out['st-mfa'] = { c: Object.fromEntries(f.map((x) => [x, Math.floor(now / 1000) * 1000])), v: true };
  }
  return out;
}
async function signIn() {
  const uri = env('SUPERTOKENS_CONNECTION_URI').replace(/\/$/, '');
  const path = `${TENANT() === 'public' ? '' : '/' + TENANT()}/recipe/session`;
  let status = 0;
  for (const cdi of [...new Set([cdiOk, env('SUPERTOKENS_CDI_VERSION'), '3.0', '4.0', '5.0', '2.21'].filter(Boolean))]) {
    const core = { 'api-key': env('SUPERTOKENS_API_KEY'), 'cdi-version': cdi };
    const r = await fetch(uri + path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...core, rid: 'session' },
      body: JSON.stringify({ userId: USER(), userDataInJWT: await claims(uri, { ...core, rid: 'userroles' }), userDataInDatabase: {}, enableAntiCsrf: false, useDynamicSigningKey: true }),
    });
    const j = await r.json().catch(() => ({})), t = j?.accessToken?.token;
    if (r.ok && t) { cdiOk = cdi; session = { t, exp: Number(j.accessToken.expiry) || Date.now() + 18e5 }; return t; }
    status = r.status;
    if (r.status !== 404 && r.status !== 400) break;
  }
  throw new Error(`Admin sign-in failed (SuperTokens HTTP ${status}).`);
}
function token(force) {
  if (!force && session && session.exp - Date.now() > 60000) return Promise.resolve(session.t);
  pending ??= signIn().finally(() => { pending = null; });
  return pending;
}

function reason(status, text) {
  let x = String(text || ''); const pre = x.match(/<pre>([\s\S]*?)<\/pre>/i); if (pre) x = pre[1];
  x = x.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  x = x.replace(/&nbsp;/g, ' ').replace(/\s+at [\w.<>]+ \(.*$/, '').replace(/\s+/g, ' ').trim();   // no stack trace
  const cut = x.lastIndexOf(' - ');
  return `HTTP ${status}${x ? ': ' + (cut > 0 ? x.slice(cut + 3) : x).slice(0, 220) : ''}`;
}
async function call(method, path, body) {
  const go = async (force) => fetch(API + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', cookie: `sAccessToken=${await token(force)}`, 'st-auth-mode': 'cookie', rid: 'anti-csrf', origin: 'https://admin.arenaclub.com' },
  });
  let r = await go(false);
  if (r.status === 401 || r.status === 403) r = await go(true);
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!r.ok) throw new Error(`${method} ${path.split('?')[0].replace(/[0-9a-f-]{36}/g, '…')} failed. ${reason(r.status, text)}`);
  return json;
}
const unwrap = (j) => (j?.card && typeof j.card === 'object' ? j.card : j?.data && !j.id ? j.data : j);
async function read(kind, id) {
  const rec = unwrap(await call('GET', `/${kind}/${id}`));
  if (!rec || rec.id !== id) throw new Error('Admin did not return that record.');
  return rec;
}

// ---- the card's real set, card type, subset and parallel ----
// GET /cards/{id} leaves these out. Merge takes them from the card's last review, but that can be
// older than the card (moved to another set or parallel since), and approving with it would move
// the card back. So they come from the live database, through this saved question.
const LIVE_CARD = '51415', LIVE_PARAM = '9389c628-5cb5-4737-a68c-0ce8024a2ae4';
const IDS = ['setId', 'cardTypeId', 'subsetId', 'parallelId'];
const TEXT = ['year', 'endYear', 'brand', 'searchBrand', 'setName', 'setNumber', 'subset', 'insert', 'parallelName', 'parallelNumber', 'parallelTotal',
  'playerName', 'team', 'labelPlayerName', 'labelSetName', 'labelParallel', 'rarity', 'holo', 'promo', 'edition', 'isFullArt', 'isRookie', 'isRelic', 'language'];
const GRADES = ['overall', 'centering', 'corners', 'edges', 'surface', 'signature'];
const FROM_LIVE = new Set([...IDS, ...TEXT, ...GRADES]);
const grade = (v) => (v == null || v === '' ? null : Number(v));
const gradesOf = (r) => Object.fromEntries(GRADES.map((k) => [k, grade(r[k])]));
const camel = (k) => k.toLowerCase().replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
async function liveRow(id) {
  const stop = (why) => new Error(`Could not look up this card's set (${why}). Nothing was changed.`);
  const host = env('METABASE_HOST').replace(/\/+$/, ''), key = env('METABASE_API_KEY');
  if (!host || !key) throw stop('METABASE_HOST or METABASE_API_KEY is missing');
  const auth = { 'x-api-key': key }, url = `${host}/api/card/${LIVE_CARD}`;
  // Metabase needs the filter's own ID with the value. With a wrong ID it silently runs the question's
  // default card, and saving the question in Metabase can change the ID. So read it every time, from every
  // place Metabase keeps it, and only accept a row that is this card.
  let q;
  try {
    const r = await fetch(url, { headers: auth });
    if (!r.ok) throw stop(`Metabase question ${LIVE_CARD}: HTTP ${r.status}${r.status === 403 ? ', the API key cannot open it' : ''}`);
    q = await r.json();
  } catch (e) { throw /Nothing was changed/.test(e.message) ? e : stop('Metabase did not answer'); }
  const dq = q.dataset_query || {}, tags = [dq.native, ...(dq.stages || [])].flatMap((s) => Object.values(s?.['template-tags'] || {}));
  const ids = [...new Set([...tags.filter((x) => x?.name === 'card_id'),
    ...(q.parameters || []).filter((x) => x.slug === 'card_id' || JSON.stringify(x.target || '').includes('"card_id"'))].map((x) => x.id).filter(Boolean))];
  if (!ids.length) ids.push(LIVE_PARAM);
  const target = ['variable', ['template-tag', 'card_id']];
  const asForm = (p) => ({ path: '/query/json', type: 'application/x-www-form-urlencoded', body: new URLSearchParams({ parameters: JSON.stringify([p]), format_rows: 'false' }).toString() });
  const asJson = (p) => ({ path: '/query', type: 'application/json', body: JSON.stringify({ parameters: [p] }) });
  let row = null, said = '';
  tries: for (const pid of ids) {
    const listed = { id: pid, type: 'string/=', target, value: [id] }, single = { id: pid, type: 'category', target, value: id };
    for (const t of [asForm(listed), asForm(single), asJson(listed), asJson(single)]) {   // reads only, so trying again is safe
      try {
        const r = await fetch(url + t.path, { method: 'POST', headers: { ...auth, 'Content-Type': t.type }, body: t.body });
        const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
        if (r.ok && j?.data?.rows && j.data.cols) j = j.data.rows.map((v) => Object.fromEntries(v.map((x, n) => [j.data.cols[n].name, x])));
        if (r.ok && Array.isArray(j)) {
          const got = j[0] && Object.fromEntries(Object.entries(j[0]).map(([k, v]) => [camel(k), v]));
          if (got?.id === id) { row = got; break tries; }   // never act on another card's row
          said ||= got ? 'it returned a different card' : 'it returned no card';
        } else said ||= `HTTP ${r.status} ${String(j?.error || j?.message || text).replace(/\s+/g, ' ').slice(0, 200)}`;
      } catch { said ||= 'no answer'; }
    }
  }
  if (!row) throw stop(`Metabase question ${LIVE_CARD}: ${said}`);
  if (!row.setId || !row.cardTypeId) throw stop('the card has no set or no card type');
  if (GRADES.some((k) => !(k in row))) throw stop('the grades are missing from the lookup');
  return row;
}
export async function getCard(id) {
  const [card, live] = await Promise.all([read('cards', id), liveRow(id)]);
  for (const k of IDS) if (live[k]) card[k] = live[k];
  // Grades are locked to what the card has right now. If the two sources disagree, stop.
  for (const k of GRADES) {
    if (card[k] !== undefined && grade(card[k]) !== grade(live[k])) throw new Error(`This card's ${k} grade reads ${card[k]} in one place and ${live[k]} in another. Nothing was changed.`);
    card[k] = grade(live[k]);
  }
  for (const k of TEXT) if (card[k] == null && live[k] != null) card[k] = live[k];
  return card;
}
export const getCardType = (id) => read('card_types', id);
export const getSet = (id) => read('sets', id);

// ---- set / card type: admin's own edit form with only the sport changed ----
const SET_FORM = ['brand', 'endYear', 'isVerified', 'labelName', 'name', 'note', 'searchBrand', 'setId', 'sport', 'url', 'year'];
const TYPE_FORM = ['cardSetId', 'edition', 'isFullArt', 'isVerified', 'labelPlayerName', 'language', 'note', 'playerName', 'rarity', 'relic', 'rookie', 'setNumber', 'sport', 'team', 'total'];
async function saveSport(kind, rec, form, sport) {
  const body = Object.fromEntries(form.map((k) => [k, k in rec ? rec[k] : null])); body.sport = sport;
  await call('PATCH', `/${kind}/${rec.id}`, body);
  const now = await read(kind, rec.id);
  if (now.sport !== sport) throw new Error(`Admin saved it, but the sport still reads "${now.sport}".`);
}
export const saveSetSport = (rec, sport) => saveSport('sets', rec, SET_FORM, sport);
export const saveTypeSport = (rec, sport) => saveSport('card_types', rec, TYPE_FORM, sport);

// ---- grading tasks ----
async function tasksOf(cardId) {
  const j = await call('GET', `/grading_tasks?limit=100&offset=0&search=&where=card_id=${cardId}`);
  const list = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
  return list.filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
const isKind = (t, k) => t.kind === k || t.skill === k;
const lastGrade = (tasks) => tasks.flatMap((t) => t.grades || []).sort((a, b) => String(b.finishedAt || b.createdAt).localeCompare(String(a.finishedAt || a.createdAt)))[0] || {};
let grader = null;
async function graderId() {
  if (env('CATEGORY_REVIEW_GRADER_ID')) return REVIEWER().graderId;
  if (!grader) { try { grader = (await call('GET', `/users/${REVIEWER().userId}/grader`))?.id; } catch { /* use the default */ } }
  return grader || REVIEWER().graderId;
}
async function stamp(cardId, taskId) {
  const R = REVIEWER(), now = Date.now();
  return { status: 'approved', kind: 'review', name: R.name, graderId: await graderId(), userId: R.userId, gradingTaskId: taskId, cardId,
    startedAt: new Date(now - 8000).toISOString(), finishedAt: new Date(now).toISOString(), duration: 8 };
}
const NOT_FROM_GRADE = new Set(['id', 'createdAt', 'updatedAt', 'status', 'kind', 'name', 'graderId', 'userId', 'gradingTaskId', 'cardId', 'startedAt', 'finishedAt', 'duration',
  'isVerified', 'verificationDuration', 'notes', 'tags', 'overall', 'centering', 'corners', 'edges', 'surface']);
function fillFromGrade(card, last) {
  for (const [k, v] of Object.entries(last)) if (!NOT_FROM_GRADE.has(k) && !FROM_LIVE.has(k) && card[k] == null && v != null) card[k] = v;
}

// Columns of admin's card_type_grades table.
const TYPE_GRADE = ['graderId', 'gradingTaskId', 'startedAt', 'finishedAt', 'tags', 'duration', 'kind', 'expectedScore', 'cardTypeId', 'setId', 'subsetId', 'isRookie', 'isRelic', 'isShortPrint', 'isSuperShortPrint', 'subset', 'insert', 'searchBrand', 'labelPlayerName', 'labelSetName', 'labelParallel', 'brand', 'endYear', 'gradingCompany', 'parallelName', 'parallelNumber', 'parallelTotal', 'playerName', 'setName', 'setNumber', 'sport', 'team', 'year', 'parallelId', 'overall', 'surface', 'corners', 'edges', 'centering', 'signature', 'rarity', 'isFullArt', 'design', 'holo', 'promo', 'edition', 'isVerified', 'isSetVerified', 'isInsertVerified', 'isCardTypeVerified', 'isParallelVerified', 'cardSetId', 'notes', 'status', 'verificationDuration', 'name', 'userId', 'cardId', 'expectedAccuracy', 'side', 'frontPictureId', 'backPictureId', 'language', 'parallelid'];
export async function approveCardType(card, taskHint, sport) {
  const tasks = await tasksOf(card.id);
  const mine = tasks.filter((t) => isKind(t, 'card_type'));
  const task = (mine.find((t) => t.id === taskHint) || mine[0] || {}).id || taskHint;
  if (!task) throw new Error('This card has no card type task to approve.');
  const c = { ...card }; fillFromGrade(c, lastGrade(tasks.filter((t) => isKind(t, 'review'))));
  const body = await stamp(card.id, task);
  for (const k of TYPE_GRADE) if (!(k in body)) if (c[k] !== undefined) body[k] = c[k];
  body.side ??= 'none';
  Object.assign(body, { isSetVerified: true, isInsertVerified: true, isCardTypeVerified: true, isParallelVerified: true, sport });
  body.cardSetId = (await getCardType(body.cardTypeId)).cardSetId ?? null;
  approved(await call('POST', '/grades/card_type', body));
}
const approved = (out) => { if (out?.status && out.status !== 'approved') throw new Error(`Admin saved the approval as "${out.status}".`); };

// Fields the review page sends when you press Approve.
const REVIEW_GRADE = ['backAutoLabelPictureUrl', 'backLabelPictureUrl', 'backPictureId', 'backPictureUrl', 'backPrintLabelPictureUrl', 'backSlabPictureUrl',
  'backTrimmedPictureUrl', 'backV2LabelPictureUrl', 'backV2SlabPictureUrl', 'brand', 'cardId', 'cardTypeId', 'centering', 'corners', 'duration',
  'edges', 'edition', 'finishedAt', 'frontAutoLabelPictureUrl', 'frontLabelPictureUrl', 'frontPictureId', 'frontPictureUrl',
  'frontPrintLabelPictureUrl', 'frontSlabPictureUrl', 'frontTrimmedPictureUrl', 'frontV2LabelPictureUrl', 'frontV2SlabPictureUrl', 'graderId',
  'gradingCompany', 'gradingReport', 'gradingTaskId', 'holo', 'insert', 'isFullArt', 'isRelic', 'isRookie', 'kind', 'labelParallel',
  'labelPlayerName', 'labelSetName', 'labelVersion', 'language', 'name', 'overall', 'parallelId', 'parallelName', 'parallelNumber',
  'parallelTotal', 'playerName', 'rarity', 'searchBrand', 'setId', 'setName', 'setNumber', 'side', 'signature', 'slabKind', 'sport',
  'startedAt', 'status', 'subsetId', 'surface', 'team', 'userId', 'year'];
const asset = (u) => { const m = typeof u === 'string' && u.match(/^https:\/\/storage\.googleapis\.com\/arenaxlab\/(.+)$/); return m ? `https://assets.arenaclub.com/${m[1]}${m[1].includes('?') ? '' : '?ixlib=react-9.7.0'}` : u; };

// Rebuild the images, then approve the review. The review approval is the step
// that saves the new sport on the card.
export async function publishAndApprove(card, sport) {
  const id = card.id, kept = gradesOf(card), reviews = (await tasksOf(id)).filter((t) => isKind(t, 'review')), last = lastGrade(reviews);
  if (!reviews[0]) throw new Error('This card has no review task to approve.');
  const c = { ...card, }; fillFromGrade(c, last); c.sport = sport;
  const links = {};
  // Slabs made with the first label design keep their pictures: a rebuild would draw today's design,
  // which is not what the slab in the vault looks like. The label does not show the sport anyway.
  const ver = c.labelVersion ?? (c.frontLabelPictureUrl && !/_v2_/.test(c.frontLabelPictureUrl) ? 1 : 2);
  const oldLabel = c.gradingCompany === 'arena_club' && Number(ver) < 2 && !!c.frontSlabPictureUrl;
  if (c.gradingCompany === 'arena_club' && !oldLabel) {          // other companies' slabs carry their own label
    const l = await call('PATCH', '/cards/generate_label_images', c) || {};
    for (const k of ['frontLabelPictureUrl', 'backLabelPictureUrl', 'frontPrintLabelPictureUrl', 'backPrintLabelPictureUrl']) if (l[k]) links[k] = asset(l[k]);
    if (!links.frontLabelPictureUrl) throw new Error('Admin did not return a new label.');
    links.frontV2LabelPictureUrl = links.frontLabelPictureUrl;
    if (links.backLabelPictureUrl) links.backV2LabelPictureUrl = links.backLabelPictureUrl;
    if (l.labelVersion != null) links.labelVersion = l.labelVersion;
    Object.assign(c, links);
  }
  const s = oldLabel ? {} : await call('PATCH', '/cards/generate_slab_images', c) || {};
  for (const side of ['front', 'back']) if (s[`${side}SlabPictureUrl`]) links[`${side}SlabPictureUrl`] = links[`${side}V2SlabPictureUrl`] = asset(s[`${side}SlabPictureUrl`]);
  if (Object.keys(links).length) { try { await call('PATCH', `/cards/${id}`, links); } catch { /* the approval below carries the links too */ } }

  const fixed = await stamp(id, reviews[0].id), body = {};
  for (const k of REVIEW_GRADE) body[k] = k in fixed ? fixed[k] : k in links ? links[k] : c[k] !== undefined ? c[k] : last[k] !== undefined && !FROM_LIVE.has(k) ? last[k] : null;
  Object.assign(body, kept);          // the same grades the card had, never recalculated
  body.side ??= 'none'; body.sport = sport;
  approved(await call('POST', '/grades/review', body));

  let now;
  for (const wait of [250, 1000, 2500, 4000]) { await new Promise((z) => setTimeout(z, wait)); now = await read('cards', id); if (now.sport === sport) break; }
  if (now?.sport === sport) {
    const live = await liveRow(id).catch(() => ({}));
    const off = GRADES.filter((k) => { const v = now[k] !== undefined ? now[k] : live[k]; return v !== undefined && grade(v) !== kept[k]; });
    if (off.length) throw new Error(`Check this card: its grades changed (${off.map((k) => `${k} was ${kept[k] ?? 'blank'}, now ${now[k] ?? live[k] ?? 'blank'}`).join(', ')}).`);
    return now;
  }
  throw new Error(`The review was approved, but the card still reads "${now?.sport}".`);
}
