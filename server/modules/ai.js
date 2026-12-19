import { HttpError, badRequest } from '../core/errors.js';
import { nowIso } from '../core/ids.js';
import { toPlainText } from '../domain/document.js';
import { parseDefinition } from '../infrastructure/templates.js';

export const name = 'ai';

/**
 * AI writing assistant. The provider is any OpenAI-compatible chat-completions API (OpenAI, Ollama, LM Studio, OpenRouter...).
 * The server makes the provider call so the API key never reaches the browser. The AI never edits anything:
 * the endpoints only return text, and the UI shows it as a preview that the author accepts or discards.
 */

export const DEFAULT_SYSTEM_PROMPT = `You are a writing assistant for an author building a fantasy world and writing fiction set in it.

Follow these rules:
- Respect established lore. Material under "Context" in the user message is canon: do not contradict it and do not invent facts that conflict with it. When you must invent something new, keep it small and consistent with what is known.
- Match the author's voice, tense, point of view, spelling conventions and level of formality as shown in the supplied text.
- Do exactly what the task asks. Return only the requested text, with no preamble, no commentary, no closing remarks, no surrounding quotation marks and no code fences, unless the task asks for a report or a list.
- Write in Markdown that fits the existing document (## headings, lists, *italics* and **bold** only where they are already used).
- Use the [[Title]] link syntax only for entries that are explicitly supplied in the context, using their exact titles. Never invent links to entries you were not given.
- If the context is not enough to answer without guessing, say briefly what is missing instead of making things up.
- Never edit, or claim to have edited, the author's document: you only propose text for the author to review.`;

// ---------------------------------------------------------------- config storage
const KEY = 'ai.config';
const DEFAULTS = { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: '', temperature: 0.8, maxTokens: 1024, systemPrompt: null };
export const MAX_CONTEXT_CHARS = 24000;
const LINKED_EXCERPT = 1500;

export function loadConfig(app) {
  const row = app.globalDb.get('SELECT SettingValue FROM AppSettings WHERE SettingKey = ?', KEY);
  let stored = {};
  if (row) { try { stored = JSON.parse(row.SettingValue) || {}; } catch { stored = {}; } }
  return { ...DEFAULTS, ...stored };
}
function saveConfig(app, cfg) {
  app.globalDb.run('INSERT INTO AppSettings (SettingKey, SettingValue, UpdatedAt) VALUES (?,?,?) ON CONFLICT(SettingKey) DO UPDATE SET SettingValue=excluded.SettingValue, UpdatedAt=excluded.UpdatedAt', KEY, JSON.stringify(cfg), nowIso());
}
const keyHint = (k) => (k ? (k.length >= 8 ? `…${k.slice(-4)}` : '…') : '');
const effectivePrompt = (cfg) => (cfg.systemPrompt && cfg.systemPrompt.trim() ? cfg.systemPrompt : DEFAULT_SYSTEM_PROMPT);

/** What the browser may see: never the key itself. */
function publicConfig(cfg) {
  const sp = effectivePrompt(cfg);
  return {
    baseUrl: cfg.baseUrl, model: cfg.model, temperature: cfg.temperature, maxTokens: cfg.maxTokens,
    hasKey: !!cfg.apiKey, keyHint: keyHint(cfg.apiKey),
    systemPrompt: sp, defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT, isDefault: sp === DEFAULT_SYSTEM_PROMPT,
    configured: !!(cfg.baseUrl && cfg.model),
  };
}

function cleanBaseUrl(v) {
  const s = String(v ?? '').trim().replace(/\/+$/, '');
  if (!s) throw badRequest('Enter the base URL of the API, for example https://api.openai.com/v1');
  let u;
  try { u = new URL(s); } catch { throw badRequest('The base URL is not a valid web address. Example: https://api.openai.com/v1 or http://localhost:11434/v1'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badRequest('The base URL must start with http:// or https://');
  return s;
}
function applyPatch(cfg, b = {}) {
  const out = { ...cfg };
  if (b.baseUrl !== undefined) out.baseUrl = cleanBaseUrl(b.baseUrl);
  if (b.model !== undefined) out.model = String(b.model ?? '').trim().slice(0, 200);
  if (b.apiKey !== undefined && b.apiKey !== null) out.apiKey = String(b.apiKey).trim().slice(0, 500);
  if (b.temperature !== undefined) {
    const t = Number(b.temperature);
    if (!Number.isFinite(t) || t < 0 || t > 2) throw badRequest('Temperature must be a number from 0 to 2');
    out.temperature = t;
  }
  if (b.maxTokens !== undefined) {
    const n = Math.round(Number(b.maxTokens));
    if (!Number.isFinite(n) || n < 16 || n > 128000) throw badRequest('Max tokens must be a number from 16 to 128000');
    out.maxTokens = n;
  }
  if (b.systemPrompt !== undefined) {
    if (b.systemPrompt === null) out.systemPrompt = null;
    else {
      const s = String(b.systemPrompt);
      if (s.length > 20000) throw badRequest('The system prompt is too long (max 20000 characters)');
      out.systemPrompt = !s.trim() || s === DEFAULT_SYSTEM_PROMPT ? null : s;
    }
  }
  return out;
}

// ---------------------------------------------------------------- provider calls
export class AiError extends Error {}

/** Turn a provider failure into a message an author can act on. */
export function friendlyProviderError(status, bodyText, cfg) {
  let detail = '';
  try { const j = JSON.parse(bodyText); detail = j?.error?.message || j?.message || (typeof j?.error === 'string' ? j.error : ''); } catch { detail = String(bodyText || '').slice(0, 200); }
  detail = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const tail = detail ? ` (Provider said: ${detail})` : '';
  if (status === 401 || status === 403) return `The provider rejected the API key (HTTP ${status}). Check the key in AI settings.${tail}`;
  if (status === 404 || /model.*(not found|does not exist|not exist)|unknown model|no such model/i.test(detail)) {
    if (/model/i.test(detail)) return `The model "${cfg.model}" was not found at this provider. Check the model name in AI settings.${tail}`;
    return `The provider has no chat endpoint at ${cfg.baseUrl}/chat/completions (HTTP 404). The base URL usually ends in /v1.${tail}`;
  }
  if (status === 429) return `The provider says you are sending too many requests or are out of quota (HTTP 429). Wait a moment and try again, or check your plan.${tail}`;
  if (status === 402) return `The provider says the account has no credit left (HTTP 402).${tail}`;
  if (status === 413 || /context.{0,20}(length|window)|maximum context|too many tokens|reduce the length/i.test(detail)) return `The request is too long for this model. Untick some context in the AI panel and try again.${tail}`;
  if (status === 400) return `The provider rejected the request (HTTP 400).${tail}`;
  if (status >= 500) return `The provider had a problem on its side (HTTP ${status}). Try again in a moment.${tail}`;
  return `The provider returned HTTP ${status}.${tail}`;
}
function friendlyNetworkError(e, cfg, timedOut) {
  if (timedOut) return 'The provider took too long to respond. Check that it is running and reachable, then try again.';
  let host = cfg.baseUrl;
  try { host = new URL(cfg.baseUrl).host; } catch { /* keep */ }
  const code = e?.cause?.code || e?.code || '';
  if (code === 'ECONNREFUSED') return `Could not connect to ${host}: connection refused. Is the server running, and is the base URL right?`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not find ${host}. Check the base URL and your internet connection.`;
  if (/CERT|SSL|TLS/i.test(code)) return `A secure connection to ${host} could not be made (${code}).`;
  return `Could not reach ${host}. Check the base URL and your connection.${e?.cause?.message ? ` (${e.cause.message})` : ''}`;
}

/** Abort controller combining a caller signal with an inactivity timeout (call ping() whenever data arrives). */
export function guard(parent, ms) {
  const ac = new AbortController();
  const g = { signal: ac.signal, timedOut: false, timer: null };
  const arm = () => { clearTimeout(g.timer); g.timer = setTimeout(() => { g.timedOut = true; ac.abort(); }, ms); };
  g.ping = arm; g.done = () => clearTimeout(g.timer); g.abort = () => { clearTimeout(g.timer); ac.abort(); };
  if (parent) { if (parent.aborted) ac.abort(); else parent.addEventListener('abort', () => ac.abort(), { once: true }); }
  arm();
  return g;
}

/** POST /chat/completions. Retries once or twice with adjusted parameters when the provider rejects max_tokens/temperature. */
export async function providerRequest(cfg, payload, g) {
  const headers = { 'Content-Type': 'application/json', Accept: payload.stream ? 'text/event-stream' : 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  let body = { ...payload };
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try { res = await fetch(`${cfg.baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: g.signal }); }
    catch (e) {
      if (g.signal.aborted && !g.timedOut) throw Object.assign(new AiError('cancelled'), { cancelled: true });
      throw new AiError(friendlyNetworkError(e, cfg, g.timedOut));
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    if (res.status === 400) {
      if (/max_completion_tokens/i.test(text) && 'max_tokens' in body) { body.max_completion_tokens = body.max_tokens; delete body.max_tokens; continue; }
      if (/temperature/i.test(text) && 'temperature' in body) { delete body.temperature; continue; }
    }
    throw new AiError(friendlyProviderError(res.status, text, cfg));
  }
  throw new AiError('The provider rejected the request.');
}

/** Read an upstream response (SSE or plain JSON) and call onDelta(text) for each piece. Returns the finish reason. */
export async function consumeCompletion(res, g, onDelta) {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('event-stream')) {
    const text = await res.text();
    g.ping();
    let j; try { j = JSON.parse(text); } catch { throw new AiError('The provider sent a reply that is not in the OpenAI format. Check the base URL.'); }
    if (j?.error) throw new AiError(friendlyProviderError(res.status, text, {}));
    const c = j?.choices?.[0];
    const msg = c?.message?.content ?? c?.text ?? '';
    if (msg) onDelta(String(msg));
    return c?.finish_reason || null;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', finish = null;
  const handle = (line) => {
    if (!line.startsWith('data:')) return false;
    const data = line.slice(5).trim();
    if (!data) return false;
    if (data === '[DONE]') return true;
    let j; try { j = JSON.parse(data); } catch { return false; }
    if (j.error) throw new AiError(friendlyProviderError(j.error.code && Number.isInteger(j.error.code) ? j.error.code : 500, JSON.stringify(j), {}));
    const c = j.choices?.[0];
    const t = c?.delta?.content ?? c?.text;
    if (t) onDelta(String(t));
    if (c?.finish_reason) finish = c.finish_reason;
    return false;
  };
  let stop = false;
  try {
    while (!stop) {
      const { value, done } = await reader.read();
      if (done) break;
      g.ping();
      buf += dec.decode(value, { stream: true });
      let nl;
      while (!stop && (nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl).replace(/\r$/, ''); buf = buf.slice(nl + 1); stop = handle(line); }
    }
    if (!stop && buf.trim()) handle(buf.replace(/\r$/, ''));
  } catch (e) {
    if (g.signal.aborted && !g.timedOut) throw Object.assign(new AiError('cancelled'), { cancelled: true });
    if (e instanceof AiError) throw e;
    throw new AiError(g.timedOut ? 'The provider stopped responding mid-reply.' : 'The connection to the provider was interrupted.');
  } finally { try { await reader.cancel(); } catch { /* already closed */ } }
  return finish;
}

export function requireConfigured(cfg) {
  if (!cfg.baseUrl || !cfg.model) throw new HttpError(400, 'ai_not_configured', 'AI is not set up yet. Open AI settings and enter the API base URL and a model name.');
}

// ---------------------------------------------------------------- prompt building
const TONES = {
  vivid: 'more vivid, with concrete sensory detail',
  formal: 'more formal and elevated in register',
  darker: 'darker, more ominous and tense',
  lighter: 'lighter, warmer and more hopeful',
  simpler: 'simpler and plainer, with shorter sentences and easier words',
  shorter: 'shorter and tighter, keeping every essential fact',
  longer: 'longer and richer, adding detail without changing any established fact',
  expand: 'expanded: develop it with more detail, depth and description, without changing any established fact',
};
export const ACTIONS = ['continue', 'rewrite', 'summarize', 'ideas', 'section', 'draft', 'contradictions', 'names', 'custom'];

const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) : s; };
const LENGTHS = { short: 'about 80 words', medium: 'about 200 words', long: 'about 450 words' };

function getTemplate(db, templateId) {
  if (!templateId) return null;
  const t = db.get('SELECT * FROM Templates WHERE TemplateId = ?', templateId);
  return t ? { name: t.Name, def: parseDefinition(t.TemplateDefinition) } : null;
}

/** The task instruction (appended to the user message) for each action. */
function buildTask(spec, { entry, template, hasSelection, hasDoc }) {
  const ins = clip(spec.instruction, 2000).trim();
  const title = clip(spec.title || entry?.Title || '', 300);
  const kind = spec.ownerKind === 'chapter' ? 'chapter' : 'entry';
  switch (spec.action) {
    case 'continue':
      if (!hasDoc) throw badRequest('There is no text to continue yet. Write a few lines first, or tick "current text".');
      return `Continue the text from exactly where it ends, in the same voice. Write ${LENGTHS[spec.length] || LENGTHS.medium}. Do not repeat what is already written; output only the new text.${ins ? ` Direction from the author: ${ins}` : ''}`;
    case 'rewrite': {
      if (!hasSelection) throw badRequest('Select the passage you want rewritten first.');
      const tone = spec.tone === 'custom' ? ins : TONES[spec.tone];
      if (!tone) throw badRequest(spec.tone === 'custom' ? 'Describe how the passage should be rewritten.' : 'Choose a tone for the rewrite.');
      return `Rewrite the passage below so that it is ${spec.tone === 'custom' ? `changed as follows: ${tone}` : tone}. Keep the meaning, names and established facts. Output only the rewritten passage.${spec.tone !== 'custom' && ins ? ` Extra direction: ${ins}` : ''}`;
    }
    case 'summarize':
      if (!hasSelection && !hasDoc) throw badRequest('There is nothing to summarize. Write some text or tick "current text".');
      return `Summarize ${hasSelection ? 'the "Selected text" in the context' : `this ${kind} (see "Current text")`} in a short paragraph (or at most 5 bullet points if it covers many separate topics). Do not add anything that is not in the text.${ins ? ` Focus: ${ins}` : ''}`;
    case 'ideas':
      return `Suggest ${clip(spec.count, 3) || '8'} ideas${ins ? ` for: ${ins}` : title ? ` for "${title}"` : ''}. Give a bulleted list; each bullet is a short name or title followed by a one-sentence explanation. Keep every idea compatible with the established lore.`;
    case 'section': {
      const heading = ins || clip(spec.sectionHeading, 200);
      if (!heading) throw badRequest('Say which section to draft, for example "History" or "Appearance".');
      const hint = template?.def.sections.find((s) => s.heading.toLowerCase() === heading.toLowerCase())?.hint;
      return `Draft the section "${heading}" for ${title ? `"${title}"` : `this ${kind}`}${entry ? ` (${spec.typeLabel || entry.EntryType})` : ''}. Output the section body only, in Markdown, without repeating the heading.${hint ? ` Template guidance for this section: ${hint}` : ''}`;
    }
    case 'draft': {
      if (!title) throw badRequest('This entry needs a title before a draft can be written.');
      const heads = (spec.headings?.length ? spec.headings : template?.def.sections.map((s) => s.heading) || []).map((x) => clip(x, 120)).slice(0, 30);
      const hints = (template?.def.sections || []).filter((s) => s.hint && heads.includes(s.heading)).map((s) => `${s.heading}: ${s.hint}`);
      return `Draft a complete entry for "${title}"${spec.typeLabel ? ` (a ${spec.typeLabel})` : ''}.${heads.length ? ` Use exactly these Markdown "##" section headings, in this order: ${heads.join('; ')}.` : ' Organize it with short "##" headings that suit the subject.'}${hints.length ? ` Guidance per section: ${hints.join(' | ')}.` : ''} Write 1-3 paragraphs per section, grounded in the context. Where the context gives no information, keep it brief and plausible rather than elaborate.${ins ? ` Author's notes: ${ins}` : ''}`;
    }
    case 'contradictions':
      return `Check the ${hasSelection ? '"Selected text"' : `"Current text" of this ${kind}`} against the linked entries, relationships and family details in the context, and report every place where they appear to conflict (names, dates, ages, family ties, titles, locations, abilities, events). Output a bulleted report. For each item give: what the text says, what the context says (name the entry), and why they may conflict. If you find no conflicts, say so in one sentence and mention what you could not verify. This is a report only: do not rewrite or correct the text.`;
    case 'custom':
      if (!ins) throw badRequest('Type an instruction first.');
      return ins;
    default:
      throw badRequest('Unknown AI action');
  }
}

/** Plain-text excerpt of an entry body for context. */
function bodyOf(db, id) {
  const row = db.get('SELECT DocumentJson, MarkdownCache FROM EntryDocuments WHERE EntryId = ?', id);
  if (!row) return '';
  let md = row.MarkdownCache || '';
  if (!md) { try { md = JSON.parse(row.DocumentJson).content || ''; } catch { md = ''; } }
  return md;
}

/** Plain-text for the model: link markup [[Title|id]] becomes [[Title]]. */
const forModel = (md) => String(md || '').replace(/\[\[([^\]|]*)\|[0-9a-fA-F-]{36}\]\]/g, '[[$1]]');

function entryBlock(db, id) {
  const e = db.get('SELECT e.EntryId, e.Title, e.EntryType, t.Label FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE e.EntryId = ?', id);
  if (!e) return null;
  const body = toPlainText(bodyOf(db, id));
  const excerpt = body.length > LINKED_EXCERPT ? `${body.slice(0, LINKED_EXCERPT)}…` : body;
  return { title: e.Title, text: `Linked entry: ${e.Title} (${e.Label})\n${excerpt || '(no text yet)'}` };
}

function relationshipLines(db, id) {
  const lines = [];
  const rows = db.all(
    `SELECT r.SourceEntryId, r.TargetEntryId, r.Description, t.Name, t.InverseName, t.IsSymmetric, s.Title AS STitle, g.Title AS GTitle
     FROM Relationships r JOIN RelationshipTypes t ON t.RelationshipTypeId = r.RelationshipTypeId
     JOIN Entries s ON s.EntryId = r.SourceEntryId JOIN Entries g ON g.EntryId = r.TargetEntryId
     WHERE r.SourceEntryId = ? OR r.TargetEntryId = ? ORDER BY t.Name LIMIT 80`, id, id);
  for (const r of rows) {
    const out = r.SourceEntryId === id;
    const label = out || r.IsSymmetric ? r.Name : r.InverseName;
    lines.push(`- ${label} ${out ? r.GTitle : r.STitle}${r.Description ? ` (${clip(r.Description, 200)})` : ''}`);
  }
  return lines;
}
const FAMILY_OUT = { biological_parent: 'parent of', adoptive_parent: 'adoptive parent of', guardian: 'guardian of', spouse: 'spouse of', former_spouse: 'former spouse of' };
const FAMILY_IN = { biological_parent: 'child of', adoptive_parent: 'adopted child of', guardian: 'ward of', spouse: 'spouse of', former_spouse: 'former spouse of' };
function familyLines(db, id) {
  const rows = db.all(
    `SELECT f.FromCharacterId, f.ToCharacterId, f.RelationshipType, f.Notes, a.Title AS ATitle, b.Title AS BTitle
     FROM FamilyRelationships f JOIN Entries a ON a.EntryId = f.FromCharacterId JOIN Entries b ON b.EntryId = f.ToCharacterId
     WHERE f.FromCharacterId = ? OR f.ToCharacterId = ? LIMIT 80`, id, id);
  return rows.map((r) => {
    const out = r.FromCharacterId === id;
    return `- ${out ? FAMILY_OUT[r.RelationshipType] : FAMILY_IN[r.RelationshipType]} ${out ? r.BTitle : r.ATitle}${r.Notes ? ` (${clip(r.Notes, 200)})` : ''}`;
  });
}
function fieldLines(db, entry) {
  const rows = db.all(
    `SELECT cf.Name, cf.FieldType, v.ValueText, v.ValueNumber, v.ValueJson FROM CustomFieldValues v JOIN CustomFields cf ON cf.CustomFieldId = v.CustomFieldId WHERE v.EntryId = ? ORDER BY cf.SortOrder, cf.Name`, entry.EntryId);
  const out = [];
  for (const r of rows) {
    let val = r.ValueText ?? r.ValueNumber;
    if (r.FieldType === 'boolean') val = r.ValueNumber ? 'yes' : 'no';
    else if (r.FieldType === 'multiselect') { try { val = JSON.parse(r.ValueJson).join(', '); } catch { val = ''; } }
    else if (r.FieldType === 'date') { try { val = JSON.parse(r.ValueJson).display; } catch { val = ''; } }
    else if (r.FieldType === 'entryref' && val) { val = db_title(db, val) || val; }
    else if (r.FieldType === 'imageref') continue;
    if (val != null && val !== '') out.push(`- ${r.Name}: ${clip(val, 400)}`);
  }
  return out;
}
const db_title = (db, id) => db.get('SELECT Title FROM Entries WHERE EntryId = ?', id)?.Title;

/** Example names for the Name Generator. Collected from entries tied to the culture and/or of the given types. */
export function collectNameExamples(db, { cultureId = null, types = [], limit = 60 } = {}) {
  const found = new Map();
  const add = (rows) => { for (const r of rows) if (r.EntryId !== cultureId && !found.has(r.EntryId)) found.set(r.EntryId, { id: r.EntryId, title: r.Title, type: r.EntryType }); };
  const typeOk = types.length ? ` AND e.EntryType IN (${types.map(() => '?').join(',')})` : '';
  const q = (sql, ...p) => db.all(sql + typeOk + ' ORDER BY e.Title COLLATE NOCASE LIMIT 400', ...p, ...types);
  if (cultureId) {
    add(q(`SELECT e.EntryId, e.Title, e.EntryType FROM Relationships r JOIN Entries e ON e.EntryId = CASE WHEN r.SourceEntryId = ? THEN r.TargetEntryId ELSE r.SourceEntryId END WHERE (r.SourceEntryId = ? OR r.TargetEntryId = ?) AND e.Status = 'active'`, cultureId, cultureId, cultureId));
    add(q(`SELECT e.EntryId, e.Title, e.EntryType FROM EntryLinks l JOIN Entries e ON e.EntryId = l.SourceEntryId WHERE l.TargetEntryId = ? AND e.Status = 'active'`, cultureId));
    add(q(`SELECT e.EntryId, e.Title, e.EntryType FROM EntryLinks l JOIN Entries e ON e.EntryId = l.TargetEntryId WHERE l.SourceEntryId = ? AND e.Status = 'active'`, cultureId));
  } else if (types.length) {
    add(q(`SELECT e.EntryId, e.Title, e.EntryType FROM Entries e WHERE e.Status = 'active'`));
  }
  return [...found.values()].sort((a, b) => a.title.localeCompare(b.title)).slice(0, limit);
}

/**
 * Build the exact messages that are sent to the provider. /api/ai/preview and /api/ai/chat both call this,
 * so what the author inspects is what is sent.
 */
export function buildMessages(app, spec = {}) {
  const cfg = loadConfig(app);
  const notes = [];
  const ctx = spec.context || {};
  const system = effectivePrompt(cfg);
  if (!ACTIONS.includes(spec.action)) throw badRequest('Unknown AI action');
  const db = spec.worldId ? app.openWorld(String(spec.worldId)).db : null;
  const entry = db && spec.entryId ? db.get('SELECT * FROM Entries WHERE EntryId = ?', String(spec.entryId)) : null;
  const typeLabel = entry ? db.get('SELECT Label FROM EntryTypes WHERE TypeKey = ?', entry.EntryType)?.Label : null;
  const template = db && entry ? getTemplate(db, entry.TemplateId) : null;
  const selection = clip(spec.selection, 12000);
  if (String(spec.selection || '').length > 12000) notes.push('The selected passage was cut to 12,000 characters.');
  const docText = forModel(String(spec.text ?? ''));
  const textMode = ['document', 'selection', 'none'].includes(ctx.text) ? ctx.text : (ctx.text === false ? 'none' : 'document');

  const sections = []; // {label, text, kind}
  let used = 0;
  const addSection = (label, text, { keep = 'start', max = Infinity } = {}) => {
    if (!text) return;
    const room = Math.min(MAX_CONTEXT_CHARS - used, max);
    if (room < 200) { notes.push(`${label} was left out because the ${MAX_CONTEXT_CHARS.toLocaleString('en-US')}-character context limit was reached.`); return; }
    let body = text;
    if (body.length > room) {
      body = keep === 'end' ? `…${body.slice(body.length - room)}` : `${body.slice(0, room)}…`;
      notes.push(`${label} was shortened to fit the ${MAX_CONTEXT_CHARS.toLocaleString('en-US')}-character context limit.`);
    }
    used += body.length;
    sections.push(`### ${label}\n${body}`);
  };

  if (entry || spec.title) {
    const head = [`Title: ${spec.title || entry?.Title}`];
    if (typeLabel) head.push(`Type: ${typeLabel}`);
    if (template) head.push(`Template: ${template.name}`);
    if (spec.ownerKind === 'chapter') head.push('This is a chapter of a story.');
    if (ctx.fields !== false || spec.action === 'draft') addSection('About this ' + (spec.ownerKind === 'chapter' ? 'chapter' : 'entry'), head.join('\n'));
  }
  // A selection only counts when the author chose it as context (or for a rewrite, which always needs one).
  const hasSelection = !!selection.trim() && (spec.action === 'rewrite' || textMode === 'selection');
  const hasDoc = (textMode === 'document' && !!docText.trim()) || hasSelection;
  if (textMode === 'document' && docText.trim()) addSection('Current text', docText, { keep: spec.action === 'continue' ? 'end' : 'start', max: 14000 });
  else if (textMode === 'selection' && hasSelection && spec.action !== 'rewrite') addSection('Selected text', forModel(selection));
  if (entry && ctx.fields) {
    const lines = fieldLines(db, entry);
    if (lines.length) addSection('Details (fields)', lines.join('\n'));
  }
  if (entry && ctx.relationships) {
    const lines = relationshipLines(db, entry.EntryId);
    if (lines.length) addSection('Relationships', `${entry.Title}:\n${lines.join('\n')}`);
  }
  if (entry && ctx.family) {
    const lines = familyLines(db, entry.EntryId);
    if (lines.length) addSection('Family', `${entry.Title}:\n${lines.join('\n')}`);
  }
  if (db && Array.isArray(ctx.linkedIds)) {
    for (const id of [...new Set(ctx.linkedIds.map(String))].slice(0, 30)) {
      const b = entryBlock(db, id);
      if (b) addSection(b.text.split('\n')[0], b.text.split('\n').slice(1).join('\n'));
    }
  }
  if (spec.extra) addSection('Additional notes', clip(spec.extra, 6000));

  // action-specific extras that are not "context": names (collected on the server)
  let task;
  if (spec.action === 'names') {
    task = buildNamesTask(db, spec.names || {}, addSection, notes);
  } else {
    task = buildTask({ ...spec, typeLabel }, { entry, template, hasSelection, hasDoc });
    if (spec.action === 'rewrite') task += `\n\nPassage to rewrite:\n"""\n${forModel(selection)}\n"""`;
  }
  const user = `${sections.length ? `## Context (canon; for reference only)\n\n${sections.join('\n\n')}\n\n` : ''}## Task\n${task}`;
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const chars = system.length + user.length;
  return { messages, system, user, chars, contextChars: used, approxTokens: Math.ceil(chars / 4), truncated: notes, contextLimit: MAX_CONTEXT_CHARS };
}

function buildNamesTask(db, n, addSection, notes) {
  const kind = clip(n.kind || 'person', 60);
  const count = Math.min(Math.max(Math.round(Number(n.count) || 10), 1), 50);
  let style = clip(n.style, 600).trim();
  let culture = null;
  if (db && n.cultureId) {
    culture = db.get('SELECT e.EntryId, e.Title, e.EntryType, t.Label FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE e.EntryId = ?', String(n.cultureId));
    if (culture) {
      const body = toPlainText(bodyOf(db, culture.EntryId));
      addSection(`Culture: ${culture.Title} (${culture.Label})`, body.length > 3000 ? `${body.slice(0, 3000)}…` : body || '(no description yet)');
    }
  }
  let examples = [];
  if (db) {
    const types = Array.isArray(n.types) ? n.types.map(String) : [];
    examples = Array.isArray(n.exampleIds)
      ? n.exampleIds.slice(0, 80).map((id) => db.get('SELECT EntryId AS id, Title AS title, EntryType AS type FROM Entries WHERE EntryId = ?', String(id))).filter(Boolean)
      : collectNameExamples(db, { cultureId: culture?.EntryId, types, limit: 60 });
    const avoidTypes = types.length ? types : [...new Set(examples.map((e) => e.type))];
    const avoid = avoidTypes.length ? db.all(`SELECT Title FROM Entries WHERE EntryType IN (${avoidTypes.map(() => '?').join(',')}) ORDER BY Title COLLATE NOCASE LIMIT 300`, ...avoidTypes).map((r) => r.Title) : [];
    if (avoid.length) addSection('Existing names to avoid', avoid.join(', '), { max: 4000 });
  }
  if (examples.length) addSection('Example names in this style', examples.map((e) => e.title).join('\n'), { max: 4000 });
  else if (!style && !culture) notes.push('No example names were found; the names will be based on the description only.');
  return `Invent ${count} new ${kind} names${culture ? ` that fit the culture "${culture.Title}"` : ''}${style ? ` in this style: ${style}` : ''}. Match the sound, length and naming patterns of the example names (if any), but do not copy or lightly alter any existing name. Output one name per line, with no numbering, no bullets and no explanations.${n.instruction ? ` Extra direction: ${clip(n.instruction, 500)}` : ''}`;
}

// ---------------------------------------------------------------- routes
export function register(router, app) {
  router.get('/api/ai/config', () => publicConfig(loadConfig(app)));

  router.put('/api/ai/config', (ctx) => {
    const next = applyPatch(loadConfig(app), ctx.body);
    saveConfig(app, next);
    return publicConfig(next);
  });

  router.post('/api/ai/config/reset-prompt', () => {
    const next = { ...loadConfig(app), systemPrompt: null };
    saveConfig(app, next);
    return publicConfig(next);
  });

  // Test connection. Accepts unsaved form values; an omitted apiKey means "use the saved key".
  router.post('/api/ai/test', async (ctx) => {
    let cfg;
    try { cfg = applyPatch(loadConfig(app), { baseUrl: ctx.body.baseUrl ?? undefined, model: ctx.body.model ?? undefined, apiKey: ctx.body.apiKey }); } catch (e) { return { ok: false, error: e.message }; }
    if (!cfg.model) return { ok: false, error: 'Enter a model name first (for example gpt-4o-mini or llama3.1).' };
    const t0 = Date.now();
    const g = guard(null, 30000);
    try {
      const res = await providerRequest(cfg, { model: cfg.model, messages: [{ role: 'user', content: 'Reply with the single word: ready' }], max_tokens: 20, temperature: 0, stream: false }, g);
      let reply = '';
      await consumeCompletion(res, g, (t) => { reply += t; });
      return { ok: true, model: cfg.model, reply: reply.trim().slice(0, 100), ms: Date.now() - t0 };
    } catch (e) { return { ok: false, error: e.message }; } finally { g.done(); }
  });

  // List models the provider offers (best effort; used for suggestions in settings).
  router.post('/api/ai/models', async (ctx) => {
    let cfg;
    try { cfg = applyPatch(loadConfig(app), { baseUrl: ctx.body.baseUrl ?? undefined, apiKey: ctx.body.apiKey }); } catch (e) { return { ok: false, error: e.message, models: [] }; }
    const g = guard(null, 15000);
    try {
      const res = await fetch(`${cfg.baseUrl}/models`, { headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}, signal: g.signal });
      if (!res.ok) return { ok: false, error: friendlyProviderError(res.status, await res.text().catch(() => ''), cfg), models: [] };
      const j = await res.json();
      return { ok: true, models: (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean).sort().slice(0, 500) };
    } catch (e) { return { ok: false, error: friendlyNetworkError(e, cfg, g.timedOut), models: [] }; } finally { g.done(); }
  });

  router.post('/api/ai/preview', (ctx) => {
    const r = buildMessages(app, ctx.body);
    return { ...r, configured: publicConfig(loadConfig(app)).configured };
  });

  router.post('/api/ai/chat', (ctx) => {
    const cfg = loadConfig(app);
    requireConfigured(cfg);
    const { messages } = buildMessages(app, ctx.body);
    return {
      __stream: async (res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
        const send = (o) => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(o)}\n\n`); };
        const g = guard(null, 90000);
        res.on('close', () => { if (!res.writableFinished) g.abort(); });
        try {
          const up = await providerRequest(cfg, { model: cfg.model, messages, temperature: cfg.temperature, max_tokens: cfg.maxTokens, stream: true }, g);
          const finish = await consumeCompletion(up, g, (t) => send({ delta: t }));
          send({ done: true, finishReason: finish });
        } catch (e) {
          if (!e.cancelled) { if (!(e instanceof AiError)) app.logger.error('ai chat failed', { message: e.message }); send({ error: e instanceof AiError ? e.message : 'Something went wrong while talking to the AI provider.' }); }
        } finally { g.done(); }
      },
    };
  });

  router.post('/api/worlds/:wid/ai/name-examples', (ctx) => {
    const db = ctx.db, b = ctx.body || {};
    const types = Array.isArray(b.types) ? b.types.map(String) : [];
    const examples = collectNameExamples(db, { cultureId: b.cultureId ? String(b.cultureId) : null, types, limit: Math.min(Number(b.limit) || 60, 200) });
    return { items: examples.map((e) => ({ ...e })) };
  });
}
