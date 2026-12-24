import type { App } from '../app';
import type { Lack } from '../core/powered';
import { pretends } from '../core/powered';
import { openLibrary } from './library';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

/** Says what a design needs before it can move, with a way to see the movement without it. Null when it lacks nothing. */
export function lackNotice(app: App, lacks: Lack[]): HTMLElement | null {
  const pretend = pretends(app.store.doc);
  if (!lacks.length && !pretend) return null;
  const box = h('input', { type: 'checkbox', checked: pretend, onchange: () => app.setPretend(box.checked) });
  const choice = h('label', { class: 'check', title: 'Turn and slide what the design says should move, as if something drove it' }, box, 'Show the movement without the parts');
  if (pretend) return h('div', { class: 'lacks quiet' }, h('p', {}, 'Parts move here with nothing real to drive them.'), choice);
  return h('div', { class: 'lacks', role: 'status' },
    h('h3', {}, lacks.some((l) => l.kind !== 'steering') ? 'It needs more parts to move' : 'It needs something to steer it'),
    h('ul', {}, lacks.map((l) => h('li', {}, svgIcon(ICONS.alert, 14),
      h('button', { type: 'button', title: 'Show which parts', onclick: () => app.store.select(l.bodies.filter((b) => app.store.doc.nodes[b])) }, l.text)))),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => openLibrary(app) }, svgIcon(ICONS.motor, 14), 'Add a component')),
    choice);
}
