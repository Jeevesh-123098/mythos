/**
 * Extension points. Feature modules register themselves here; the shell never imports them directly.
 *
 *  registerView(def)                 def = { kind, title, icon, singleton?, mount(el, tab, app) -> instance }
 *      instance (all optional): { unmount(), isDirty(), flush() -> Promise, onShow(), status() -> 'saved'|'saving'|'dirty'|'failed',
 *                                 undo(), redo() }
 *  registerInspectorSection(def)     def = { id, order, appliesTo(entry) -> bool, render(entry, app) -> Node|null|Promise<Node|null> }
 *      Shown in the right inspector of the entry editor (relationships, family, dynasties, event dates...).
 *  registerCommand(def)              def = { id, title, keywords?, keys?:[ 'Ctrl+K' ], run(app), when?(app) }
 *      Appears in the Ctrl+K command palette and is bindable in Settings -> Keyboard.
 */
export const views = new Map();
export const inspectorSections = [];
export const commands = new Map();

export const registerView = (def) => { views.set(def.kind, def); return def; };
export const registerInspectorSection = (def) => { inspectorSections.push(def); inspectorSections.sort((a, b) => (a.order ?? 50) - (b.order ?? 50)); return def; };
export const registerCommand = (def) => { commands.set(def.id, def); return def; };

export function comboFromEvent(e) {
  const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return '';
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}
export const keysFor = (cmd, settings) => settings?.shortcuts?.[cmd.id] ?? cmd.keys ?? [];
