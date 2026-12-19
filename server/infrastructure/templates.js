import { newId, nowIso } from '../core/ids.js';
import { badRequest } from '../core/errors.js';

export const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'boolean', 'dropdown', 'multiselect', 'entryref', 'imageref', 'url'];

/**
 * Persist a template and keep its CustomFields rows in sync.
 * definition = { sections:[{id?,heading,hint}], fields:[{id?,name,type,options?,searchable?}] }
 * Field ids are CustomFieldIds; fields removed from a template are deleted (their values go with them).
 */
export function saveTemplate(db, { templateId = null, name, entryType, isBuiltIn = false, definition }) {
  if (!name?.trim()) throw badRequest('Template name is required');
  const def = { sections: [], fields: [], ...definition };
  def.sections = (def.sections || []).map((s) => ({ id: s.id || newId(), heading: String(s.heading || '').trim(), hint: String(s.hint || '') })).filter((s) => s.heading);
  const fields = (def.fields || []).filter((f) => f.name?.trim());
  for (const f of fields) if (!FIELD_TYPES.includes(f.type)) throw badRequest(`Unknown field type "${f.type}"`);
  const now = nowIso();
  return db.tx(() => {
    const id = templateId || newId();
    const exists = templateId && db.get('SELECT 1 FROM Templates WHERE TemplateId = ?', id);
    const keepIds = [];
    def.fields = fields.map((f, i) => {
      const fid = f.id || newId();
      keepIds.push(fid);
      return { id: fid, name: f.name.trim(), type: f.type, options: f.options || [], searchable: !!f.searchable, default: f.default ?? null, _order: i };
    });
    if (exists) {
      db.run('UPDATE Templates SET Name=?, EntryType=?, TemplateDefinition=?, UpdatedAt=? WHERE TemplateId=?', name.trim(), entryType, JSON.stringify(def), now, id);
    } else {
      db.run('INSERT INTO Templates (TemplateId, Name, EntryType, IsBuiltIn, TemplateDefinition, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?)', id, name.trim(), entryType, isBuiltIn, JSON.stringify(def), now, now);
    }
    for (const f of def.fields) {
      const row = db.get('SELECT 1 FROM CustomFields WHERE CustomFieldId = ?', f.id);
      if (row) db.run('UPDATE CustomFields SET Name=?, FieldType=?, OptionsJson=?, IsSearchable=?, SortOrder=?, AppliesToEntryType=? WHERE CustomFieldId=?', f.name, f.type, JSON.stringify(f.options), f.searchable, f._order, entryType, f.id);
      else db.run('INSERT INTO CustomFields (CustomFieldId, Name, FieldType, AppliesToEntryType, TemplateId, OptionsJson, IsSearchable, SortOrder) VALUES (?,?,?,?,?,?,?,?)', f.id, f.name, f.type, entryType, id, JSON.stringify(f.options), f.searchable, f._order);
    }
    const stale = db.all('SELECT CustomFieldId FROM CustomFields WHERE TemplateId = ?', id).map((r) => r.CustomFieldId).filter((x) => !keepIds.includes(x));
    for (const s of stale) db.run('DELETE FROM CustomFields WHERE CustomFieldId = ?', s);
    return id;
  });
}

export const parseDefinition = (json) => { try { return { sections: [], fields: [], ...JSON.parse(json) }; } catch { return { sections: [], fields: [] }; } };

export function templateRow(r) {
  return { id: r.TemplateId, name: r.Name, entryType: r.EntryType, isBuiltIn: !!r.IsBuiltIn, definition: parseDefinition(r.TemplateDefinition), updatedAt: r.UpdatedAt };
}
