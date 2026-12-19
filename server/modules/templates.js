import { newId } from '../core/ids.js';
import { badRequest, notFound, conflict } from '../core/errors.js';
import { saveTemplate, templateRow, parseDefinition, FIELD_TYPES } from '../infrastructure/templates.js';
import { parseDocumentJson } from '../domain/document.js';

export const name = 'templates';

export function register(router) {
  const base = '/api/worlds/:wid';
  router.get(`${base}/templates`, (ctx) => {
    const rows = ctx.query.type ? ctx.db.all('SELECT * FROM Templates WHERE EntryType = ? ORDER BY IsBuiltIn DESC, Name COLLATE NOCASE', ctx.query.type) : ctx.db.all('SELECT * FROM Templates ORDER BY EntryType, IsBuiltIn DESC, Name COLLATE NOCASE');
    return { items: rows.map(templateRow) };
  });
  router.get(`${base}/templates/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM Templates WHERE TemplateId = ?', ctx.params.id);
    if (!r) throw notFound('Template');
    return templateRow(r);
  });
  router.post(`${base}/templates`, (ctx) => {
    const { name: n, entryType, definition } = ctx.body;
    if (!ctx.db.get('SELECT 1 FROM EntryTypes WHERE TypeKey = ?', entryType)) throw badRequest('Choose an entry type');
    return { id: saveTemplate(ctx.db, { name: n, entryType, definition: definition || {} }) };
  });
  router.put(`${base}/templates/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM Templates WHERE TemplateId = ?', ctx.params.id);
    if (!r) throw notFound('Template');
    // Built-in templates can be edited in place only through duplication, keeping the originals pristine.
    if (r.IsBuiltIn) throw conflict('Built-in templates cannot be edited. Duplicate it to make your own version.');
    saveTemplate(ctx.db, { templateId: r.TemplateId, name: ctx.body.name ?? r.Name, entryType: r.EntryType, definition: ctx.body.definition ?? parseDefinition(r.TemplateDefinition) });
    return {};
  });
  router.post(`${base}/templates/:id/duplicate`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM Templates WHERE TemplateId = ?', ctx.params.id);
    if (!r) throw notFound('Template');
    const def = parseDefinition(r.TemplateDefinition);
    def.fields = def.fields.map((f) => ({ ...f, id: undefined })); // new field definitions for the copy
    return { id: saveTemplate(ctx.db, { name: ctx.body.name || `${r.Name} (copy)`, entryType: r.EntryType, definition: def }) };
  });
  router.delete(`${base}/templates/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM Templates WHERE TemplateId = ?', ctx.params.id);
    if (!r) throw notFound('Template');
    if (r.IsBuiltIn) throw conflict('Built-in templates cannot be deleted');
    ctx.db.run('DELETE FROM Templates WHERE TemplateId = ?', r.TemplateId); // entries keep their content; they simply lose the template link
    return {};
  });
  // Build a reusable template from an existing entry (its headings become sections, its template fields are copied).
  router.post(`${base}/templates/from-entry/:entryId`, (ctx) => {
    const db = ctx.db;
    const e = db.get('SELECT * FROM Entries WHERE EntryId = ?', ctx.params.entryId);
    if (!e) throw notFound('Entry');
    const doc = db.get('SELECT DocumentJson FROM EntryDocuments WHERE EntryId = ?', e.EntryId);
    const md = parseDocumentJson(doc?.DocumentJson || '');
    const sections = [...md.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => ({ heading: m[1].trim() }));
    const tpl = e.TemplateId ? db.get('SELECT TemplateDefinition FROM Templates WHERE TemplateId = ?', e.TemplateId) : null;
    const fields = tpl ? parseDefinition(tpl.TemplateDefinition).fields.map((f) => ({ ...f, id: undefined })) : [];
    return { id: saveTemplate(db, { name: ctx.body.name || `${e.Title} template`, entryType: e.EntryType, definition: { sections, fields } }) };
  });

  // Global (template-independent) custom fields.
  const fieldRow = (r) => ({ id: r.CustomFieldId, name: r.Name, type: r.FieldType, appliesToEntryType: r.AppliesToEntryType, options: JSON.parse(r.OptionsJson || '[]'), searchable: !!r.IsSearchable });
  router.get(`${base}/custom-fields`, (ctx) => ({ items: ctx.db.all('SELECT * FROM CustomFields WHERE TemplateId IS NULL ORDER BY SortOrder, Name').map(fieldRow) }));
  router.post(`${base}/custom-fields`, (ctx) => {
    const b = ctx.body;
    if (!b.name?.trim()) throw badRequest('A field name is required');
    if (!FIELD_TYPES.includes(b.type)) throw badRequest('Unknown field type');
    const id = newId();
    ctx.db.run('INSERT INTO CustomFields (CustomFieldId, Name, FieldType, AppliesToEntryType, OptionsJson, IsSearchable) VALUES (?,?,?,?,?,?)', id, b.name.trim(), b.type, b.appliesToEntryType || null, JSON.stringify(b.options || []), b.searchable ? 1 : 0);
    return { id };
  });
  router.patch(`${base}/custom-fields/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM CustomFields WHERE CustomFieldId = ? AND TemplateId IS NULL', ctx.params.id);
    if (!r) throw notFound('Custom field');
    const b = ctx.body;
    ctx.db.run('UPDATE CustomFields SET Name = ?, AppliesToEntryType = ?, OptionsJson = ?, IsSearchable = ? WHERE CustomFieldId = ?', b.name?.trim() || r.Name, 'appliesToEntryType' in b ? b.appliesToEntryType || null : r.AppliesToEntryType, 'options' in b ? JSON.stringify(b.options) : r.OptionsJson, 'searchable' in b ? (b.searchable ? 1 : 0) : r.IsSearchable, r.CustomFieldId);
    return {};
  });
  router.delete(`${base}/custom-fields/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM CustomFields WHERE CustomFieldId = ? AND TemplateId IS NULL', ctx.params.id);
    if (!r) throw notFound('Custom field');
    ctx.db.run('DELETE FROM CustomFields WHERE CustomFieldId = ?', r.CustomFieldId);
    return {};
  });
}
