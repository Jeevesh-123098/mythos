import { nowIso } from '../core/ids.js';
import { badRequest, notFound } from '../core/errors.js';
import { loadDate } from '../infrastructure/dates.js';
import { categoryProblem } from '../infrastructure/taxonomy.js';

export const name = 'consistency';
const IGNORE_KEY = 'consistency.ignored';
const MAX_MENTION_ISSUES = 150;
const ruleRoles = ['ruler', 'co-ruler', 'regent'];

const readIgnored = (db) => { try { return new Set(JSON.parse(db.get('SELECT StateValue v FROM UiState WHERE StateKey = ?', IGNORE_KEY)?.v || '[]')); } catch { return new Set(); } };
const writeIgnored = (db, set) => db.run('INSERT INTO UiState (StateKey, StateValue, UpdatedAt) VALUES (?,?,?) ON CONFLICT(StateKey) DO UPDATE SET StateValue=excluded.StateValue, UpdatedAt=excluded.UpdatedAt', IGNORE_KEY, JSON.stringify([...set]), nowIso());
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const simplify = (t) => t.toLowerCase().replace(/^(the|a|an)\s+/, '').replace(/[^\p{L}\p{N}]+/gu, '');

/** Runs every check against one world and returns a flat list of issues. Nothing is changed. */
export function runChecks(world) {
  const db = world.db, issues = [];
  const entries = new Map(db.all("SELECT e.EntryId id, e.Title title, e.EntryType type, e.IsDeceased dead, e.CategoryId cat, e.Status status, t.Icon icon FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE e.EntryType <> 'note'").map((e) => [e.id, e]));
  const ref = (id) => { const e = entries.get(id); return { id, title: e?.title ?? '(deleted)', icon: e?.icon ?? '' }; };
  const add = (check, severity, message, ids, extra = {}) => { const list = [...new Set(ids)]; issues.push({ key: `${check}:${[...list].sort().join('+')}${extra.suffix || ''}`, check, severity, message, entries: list.map(ref), fix: extra.fix || null }); };
  const dateMemo = new Map();
  const D = (id) => { if (!id) return null; if (!dateMemo.has(id)) dateMemo.set(id, loadDate(world, id)); return dateMemo.get(id); };
  const before = (a, b) => a && b && a.calendarId === b.calendarId && a.sortKey != null && b.sortKey != null && a.sortKey < b.sortKey;
  const birthMemo = new Map();
  const birth = (id) => {
    if (birthMemo.has(id)) return birthMemo.get(id);
    let best = null;
    for (const r of db.all("SELECT StartDateId FROM FamilyRelationships WHERE ToCharacterId = ? AND RelationshipType = 'biological_parent' AND StartDateId IS NOT NULL", id)) { const d = D(r.StartDateId); if (d?.sortKey != null && (!best || d.sortKey < best.sortKey)) best = d; }
    birthMemo.set(id, best); return best;
  };
  const T = (id) => `“${ref(id).title}”`;

  // --- family ---
  const bio = db.all("SELECT FromCharacterId p, ToCharacterId c FROM FamilyRelationships WHERE RelationshipType = 'biological_parent'");
  for (const r of bio) { const pb = birth(r.p), cb = birth(r.c); if (pb && cb && pb.calendarId === cb.calendarId && pb.sortKey >= cb.sortKey) add('parent-younger', 'warning', `${T(r.p)} (born ${pb.display}) is not older than their child ${T(r.c)} (born ${cb.display}).`, [r.p, r.c]); }
  const parentsOf = new Map(); for (const r of bio) (parentsOf.get(r.c) ?? parentsOf.set(r.c, new Set()).get(r.c)).add(r.p);
  for (const [c, ps] of parentsOf) if (ps.size > 2) add('many-parents', 'warning', `${T(c)} has ${ps.size} biological parents recorded.`, [c, ...ps]);

  // --- timeline ---
  for (const r of db.all('SELECT h.EntryId ev, h.StartDateId sd, p.EntryId who FROM HistoricalEvents h JOIN EventParticipants p ON p.EventId = h.EventId WHERE h.StartDateId IS NOT NULL')) {
    const b = birth(r.who), s = D(r.sd);
    if (before(s, b)) add('event-before-birth', 'warning', `${T(r.who)} takes part in ${T(r.ev)} (${s.display}) before being born (${b.display}).`, [r.who, r.ev]);
  }
  const succ = db.all('SELECT s.*, t.Name titleName FROM SuccessionRecords s JOIN RoyalTitles t ON t.TitleId = s.TitleId');
  for (const r of succ) {
    if (!r.CharacterEntryId) continue;
    const s = D(r.StartDateId), b = birth(r.CharacterEntryId);
    if (before(s, b)) add('rule-before-birth', 'warning', `${T(r.CharacterEntryId)} is listed as ${r.Role} of ${r.titleName} from ${s.display}, before being born (${b.display}).`, [r.CharacterEntryId], { suffix: `:${r.SuccessionRecordId}` });
    if (entries.get(r.CharacterEntryId)?.dead && !r.EndDateId && ruleRoles.includes(r.Role)) add('dead-ruler', 'warning', `${T(r.CharacterEntryId)} is marked deceased but is still the current ${r.Role} of ${r.titleName} (no end date).`, [r.CharacterEntryId], { suffix: `:${r.SuccessionRecordId}` });
  }
  const openByTitle = new Map();
  for (const r of succ) if (r.CharacterEntryId && r.Role === 'ruler' && !r.EndDateId && r.Status === 'established') (openByTitle.get(r.TitleId) ?? openByTitle.set(r.TitleId, []).get(r.TitleId)).push(r);
  for (const [, rs] of openByTitle) if (rs.length > 1) add('two-rulers', 'warning', `${rs[0].titleName} has ${rs.length} current rulers with no end date: ${rs.map((r) => T(r.CharacterEntryId)).join(', ')}.`, rs.map((r) => r.CharacterEntryId), { suffix: `:${rs[0].TitleId}` });
  for (const d of db.all('SELECT * FROM Dynasties WHERE FounderEntryId IS NOT NULL')) {
    const fb = birth(d.FounderEntryId), o = D(d.OriginDateId);
    if (before(o, fb)) add('founder-after-origin', 'warning', `The founder of ${d.Name}, ${T(d.FounderEntryId)}, was born (${fb.display}) after the dynasty began (${o.display}).`, [d.FounderEntryId], { suffix: `:${d.DynastyId}` });
    if (!db.get('SELECT 1 FROM DynastyMembers WHERE DynastyId = ? AND CharacterEntryId = ?', d.DynastyId, d.FounderEntryId)) add('founder-not-member', 'info', `${T(d.FounderEntryId)} is the founder of ${d.Name} but isn’t listed as a member.`, [d.FounderEntryId], { suffix: `:${d.DynastyId}` });
  }

  // --- names ---
  const byTitle = new Map(); for (const e of entries.values()) { const k = e.title.trim().toLowerCase(); (byTitle.get(k) ?? byTitle.set(k, []).get(k)).push(e); }
  for (const [, list] of byTitle) if (list.length > 1) add('duplicate-title', new Set(list.map((e) => e.type)).size === 1 ? 'warning' : 'info', `${list.length} entries are called “${list[0].title}”${new Set(list.map((e) => e.type)).size === 1 ? '' : ' (different types)'}.`, list.map((e) => e.id));
  const bySimple = new Map(); for (const e of entries.values()) { const k = simplify(e.title); if (k.length > 3) (bySimple.get(k) ?? bySimple.set(k, []).get(k)).push(e); }
  for (const [, list] of bySimple) if (new Set(list.map((e) => e.title.trim().toLowerCase())).size > 1) add('similar-title', 'info', `These names differ only in punctuation or a leading “the”: ${list.map((e) => `“${e.title}”`).join(', ')}.`, list.map((e) => e.id));

  // --- categories ---
  for (const e of entries.values()) if (e.cat) { const m = categoryProblem(db, e.cat, e.type); if (m) add('category-mismatch', 'info', `${T(e.id)}: ${m.replace(/^“[^”]*” /, 'its category ')}.`, [e.id], { fix: { kind: 'clearCategory', entryId: e.id, label: 'Remove category' } }); }

  // --- text: empty entries, unlinked mentions ---
  const docs = new Map(db.all('SELECT EntryId id, MarkdownCache md FROM EntryDocuments').map((d) => [d.id, d.md || '']));
  const linked = new Map(); for (const l of db.all('SELECT SourceEntryId s, TargetEntryId t FROM EntryLinks')) (linked.get(l.s) ?? linked.set(l.s, new Set()).get(l.s)).add(l.t);
  const hasRel = new Set([...db.all('SELECT SourceEntryId a, TargetEntryId b FROM Relationships'), ...db.all('SELECT FromCharacterId a, ToCharacterId b FROM FamilyRelationships')].flatMap((r) => [r.a, r.b]));
  const empty = [...entries.values()].filter((e) => e.status === 'active' && !(docs.get(e.id) || '').trim() && !hasRel.has(e.id) && !(linked.get(e.id)?.size));
  if (empty.length) add('empty-entries', 'info', `${empty.length} entr${empty.length === 1 ? 'y has' : 'ies have'} no text and no connections${empty.length > 30 ? ' (first 30 shown)' : ''}.`, empty.slice(0, 30).map((e) => e.id), { suffix: ':all' });
  const unique = [...byTitle.values()].filter((l) => l.length === 1).map((l) => l[0]).filter((e) => e.title.trim().length >= 4 && e.status === 'active');
  const patterns = unique.map((e) => ({ e, lower: e.title.trim().toLowerCase(), re: new RegExp(`(?<![\\p{L}\\p{N}])${esc(e.title.trim())}(?![\\p{L}\\p{N}])`, 'iu') }));
  let mentionIssues = 0;
  for (const [id, md] of docs) {
    if (mentionIssues >= MAX_MENTION_ISSUES) break;
    if (!entries.has(id) || md.length < 8) continue;
    const text = md.replace(/\[\[([^\]|]*)\|[0-9a-f-]{36}\]\]/gi, ' ').toLowerCase(), plain = md.replace(/\[\[([^\]|]*)\|[0-9a-f-]{36}\]\]/gi, ' ');
    const have = linked.get(id) ?? new Set(), found = [];
    for (const p of patterns) { if (p.e.id === id || have.has(p.e.id) || !text.includes(p.lower)) continue; if (p.re.test(plain)) found.push(p.e); }
    if (found.length) { mentionIssues++; add('unlinked-mention', 'info', `${T(id)} mentions ${found.slice(0, 8).map((e) => `“${e.title}”`).join(', ')}${found.length > 8 ? ` and ${found.length - 8} more` : ''} without linking.`, [id, ...found.slice(0, 8).map((e) => e.id)], { suffix: `:from-${id}`, fix: null }); }
  }
  return issues;
}

export function register(router) {
  const base = '/api/worlds/:wid/consistency';
  router.get(base, (ctx) => {
    const ignored = readIgnored(ctx.db), all = runChecks(ctx.world);
    const showIgnored = ctx.query.ignored === '1';
    const items = all.map((i) => ({ ...i, ignored: ignored.has(i.key) })).filter((i) => showIgnored || !i.ignored);
    const order = { warning: 0, info: 1 };
    items.sort((a, b) => order[a.severity] - order[b.severity] || a.check.localeCompare(b.check));
    return { checkedAt: nowIso(), items, counts: { warning: items.filter((i) => i.severity === 'warning' && !i.ignored).length, info: items.filter((i) => i.severity === 'info' && !i.ignored).length, ignored: all.filter((i) => ignored.has(i.key)).length } };
  });
  router.post(`${base}/ignore`, (ctx) => {
    const key = ctx.body?.key; if (typeof key !== 'string' || !key || key.length > 2000) throw badRequest('Missing issue key');
    const set = readIgnored(ctx.db); if (ctx.body.ignore === false) set.delete(key); else set.add(key);
    writeIgnored(ctx.db, set); return { ok: true };
  });
  router.post(`${base}/ignore-all`, (ctx) => { const set = readIgnored(ctx.db); set.clear(); writeIgnored(ctx.db, set); return { ok: true }; });
  router.post(`${base}/fix`, (ctx) => {
    const b = ctx.body || {};
    if (b.kind !== 'clearCategory') throw badRequest('Unknown fix');
    if (!ctx.db.get('SELECT 1 FROM Entries WHERE EntryId = ?', b.entryId)) throw notFound('Entry');
    ctx.db.run('UPDATE Entries SET CategoryId = NULL, UpdatedAt = ? WHERE EntryId = ?', nowIso(), b.entryId);
    return { ok: true };
  });
}
