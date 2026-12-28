import { structure } from '../../lib/storyKinds.js';
import { h, clear } from '../../lib/dom.js';
import { formDialog, toast } from '../../lib/dialogs.js';
import { chronology, moveCard, threads } from '../../lib/storyPlan.js';

const palette = ['#b37638', '#488781', '#9263a5', '#ae535c', '#557ebb', '#779148'];
const colour = name => palette[Array.from(name).reduce((n, ch) => (n * 31 + ch.codePointAt(0)) >>> 0, 0) % palette.length];
const button = (text, onclick, extra = {}) => h('button', { class: 'btn', onclick, ...extra }, text);
const label = (text, value) => value ? h('div', { class: 'plan-detail' }, h('strong', {}, text + ' '), value) : null;

export function storyBoard({ root, app, story, rows, statuses, reload, write }) {
  const { top, child } = structure(story);
  const base = '/stories/' + story.id + '/chapters';
  const body = h('div', { class: 'plan-body' });
  const header = h('header', { class: 'plan-head' });
  let timeline = false, thread = '', status = '', busy = false, drag = null;
  root.append(header, body);

  async function change(save) {
    if (busy) return;
    busy = true;
    root.inert = true;
    try {
      await save();
      rows = await reload();
      draw();
    } catch (e) { toast(e.message, 'error'); }
    finally { root.inert = false; busy = false; }
  }
  async function add(parentId = null) {
    const kind = parentId ? child : top;
    const v = await formDialog({ title: 'New ' + kind.toLowerCase(), fields: [
      { name: 'title', label: 'Title', required: true, value: kind + ' ' + (rows.filter(c => c.parentId === parentId).length + 1) },
    ], submitLabel: 'Add to manuscript' });
    if (!v) return;
    let created;
    await change(async () => {
      created = await app.api.post(base, { title: v.title, parentId });
      status = thread = '';
    });
    body.querySelector('[data-card="' + created?.id + '"]')?.scrollIntoView({ block: 'nearest' });
  }
  async function edit(c) {
    const field = (name, title, type = 'text', hint) => ({ name, label: title, type, hint, value: c.plan[name] ?? '', rows: 2 });
    const result = await formDialog({ title: 'Plan ' + ((c.parentId ? child : top).toLowerCase()), wide: true, fields: [
      { name: 'title', label: 'Title', required: true, value: c.title },
      { name: 'status', label: 'Writing status', type: 'select', value: c.status, options: Object.entries(statuses).map(([value, s]) => ({ value, label: s.label })) },
      field('pov', 'Point of view'), field('location', 'Location'), field('date', 'In-world date'),
      field('day', 'Story day', 'number', 'Optional whole number for timeline order. Use negative days for flashbacks.'),
      field('threads', 'Plot threads', 'text', 'Separate story arcs and subplots with commas.'),
      field('objective', 'Objective', 'textarea'), field('conflict', 'Conflict', 'textarea'), field('outcome', 'Outcome', 'textarea'),
    ], validate: v => {
      if (v.day != null && !Number.isSafeInteger(v.day)) return 'Enter a whole story day.';
      if (v.title.trim().length > 300) return 'Use at most 300 characters for the title.';
      if (Object.values(v).some(x => x?.length > 3000)) return 'Use at most 3,000 characters per field.';
    } });
    if (!result) return;
    const { title, status: next, ...plan } = result;
    await change(() => app.api.patch('/chapters/' + c.id, { title, status: next, plan }));
  }
  function move(id, targetId, after) {
    const order = moveCard(rows, id, targetId, after);
    if (order) change(() => app.api.post(base + '/reorder', { order }));
  }
  function card(c) {
    const p = c.plan, tags = threads(c), s = statuses[c.status];
    const siblings = rows.filter(x => x.parentId === c.parentId);
    const i = siblings.indexOf(c);
    const reorder = !timeline && !thread && !status;
    const node = h('article', { class: 'plan-card', dataset: { card: c.id }, draggable: reorder,
      ondragstart: e => { drag = c; e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; },
      ondragend: () => { drag = null; },
      ondragover: e => {
        if (!drag || drag === c || (!drag.parentId && c.parentId)) return;
        e.preventDefault();
        node.dataset.drop = e.clientY > node.getBoundingClientRect().top + node.offsetHeight / 2 ? 'after' : 'before';
      },
      ondragleave: e => { if (!node.contains(e.relatedTarget)) delete node.dataset.drop; },
      ondrop: e => {
        e.preventDefault();
        if (drag) move(drag.id, c.id, node.dataset.drop === 'after');
        delete node.dataset.drop;
      },
    },
    h('div', { class: 'plan-kicker' }, (c.parentId ? child : top) + ' ' + (i + 1), h('span', {}, s.dot + ' ' + s.label)),
    h('h3', {}, c.title),
    h('div', { class: 'muted' }, [p.pov, p.location, p.date, p.day != null ? 'Day ' + p.day : ''].filter(Boolean).join(' · ')),
    tags.length ? h('div', { class: 'row wrap' }, tags.map(t => h('span', { class: 'plan-tag', style: { borderColor: colour(t) } }, t))) : null,
    label('Objective', p.objective), label('Conflict', p.conflict), label('Outcome', p.outcome),
    h('div', { class: 'muted' }, c.wordCount.toLocaleString() + ' words'),
    h('div', { class: 'row wrap plan-actions' }, button('Plan', () => edit(c)), button('Write', () => write(c.id), { class: 'btn primary' }),
      reorder ? [-1, 1].map(d => button(d < 0 ? '←' : '→', () => move(c.id, siblings[i + d].id, d > 0),
        { disabled: !siblings[i + d], 'aria-label': 'Move ' + c.title + (d < 0 ? ' earlier' : ' later') })) : null));
    if (tags.length) node.style.borderTopColor = colour(tags[0]);
    return node;
  }
  function filter(title, current, options, set) {
    return h('select', { 'aria-label': title, onchange: e => { set(e.target.value); draw(); } },
      h('option', { value: '' }, title), options.map(([value, text]) => h('option', { value, selected: current === value }, text)));
  }
  function draw() {
    const arcs = [...new Set(rows.flatMap(threads))].sort();
    if (!arcs.includes(thread)) thread = '';
    const match = c => (!thread || threads(c).includes(thread)) && (!status || c.status === status);
    const visible = rows.filter(match);
    const parents = rows.filter(c => !c.parentId);
    const final = rows.filter(c => c.status === 'final').length;
    clear(header).append(h('div', { class: 'row wrap' },
      button('← Manuscript', () => write()), h('h2', { class: 'grow' }, story.title),
      h('span', { class: 'muted' }, final + ' of ' + rows.length + ' final'),
      button('＋ ' + top, () => add(), { class: 'btn primary' })),
    h('div', { class: 'row wrap' },
      ...['Corkboard', 'Timeline'].map((text, i) => button(text, () => { timeline = !!i; draw(); },
        { class: 'btn' + (timeline === !!i ? ' active' : ''), 'aria-pressed': String(timeline === !!i) })),
      filter('All threads', thread, arcs.map(a => [a, a]), v => { thread = v; }),
      filter('All statuses', status, Object.entries(statuses).map(([k, v]) => [k, v.label]), v => { status = v; }),
      h('span', { class: 'muted' }, timeline ? 'Ordered by story day. Undated cards appear last.' :
        thread || status ? 'Clear filters to reorder cards.' : child ? `Drag a ${child.toLowerCase()} onto a ${top.toLowerCase()} to move it.` : 'Drag chapters to reorder them.')));
    const scroll = body.scrollTop;
    clear(body);
    if (!visible.length) body.append(h('p', { class: 'muted' }, rows.length ? 'No cards match these filters.' : 'Add your first ' + top.toLowerCase() + ' to start planning.'));
    if (timeline) {
      let previous;
      for (const c of chronology(visible)) {
        const day = c.plan.day ?? null;
        if (day !== previous) body.append(h('h3', { class: 'plan-day' }, day == null ? 'Undated' : 'Day ' + day));
        previous = day;
        body.append(h('div', { class: 'plan-event' }, h('span', { class: 'muted' }, parents.find(x => x.id === c.parentId)?.title || top), card(c)));
      }
    } else for (const parent of parents) {
      const children = visible.filter(c => c.parentId === parent.id);
      if (!children.length && !match(parent)) continue;
      body.append(h('section', { class: 'plan-group' },
        match(parent) ? card(parent) : h('h3', {}, parent.title), children.map(card),
        child && button('＋ ' + child, () => add(parent.id), { class: 'btn plan-add', 'aria-label': 'Add ' + child.toLowerCase() + ' to ' + parent.title })));
    }
    body.scrollTop = scroll;
  }
  draw();
}
