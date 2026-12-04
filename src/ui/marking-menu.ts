/**
 * The marking menu: right-click in the 3D view (without dragging) for eight
 * commands around the pointer, with more in a list below. Right-click on a
 * part selects it first. Right-drag still pans.
 */
import type { App } from '../app';
import type { Commands } from './commands';
import { ICONS } from './icons';
import { closeMenu, h, svgIcon } from './dom';
import { openToolbox } from './toolbox';

/** Compass slots, starting at the top and going clockwise. */
const SLOTS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
const RADIAL = ['repeat', 'edit.undo', 'modify.presspull', 'modify.move', 'sketch.line', 'modify.hole', 'modify.fillet', 'assemble.joint'];

export function openMarkingMenu(app: App, commands: Commands, x: number, y: number) {
  closeMenu();
  document.querySelector('.marking')?.remove();
  const doc = app.store.doc;
  const sel = app.store.selection.filter((id) => doc.nodes[id]);
  const last = commands.last();
  const close = () => {
    el.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const runAnd = (fn: () => void) => () => { close(); fn(); };
  const radial = RADIAL.map((id, i) => {
    const c = id === 'repeat' ? last : commands.get(id);
    const label = id === 'repeat' ? (last ? `Repeat ${last.label}` : 'Search commands') : c!.label;
    const icon = id === 'repeat' && !last ? 'search' : c!.icon;
    const off = c?.enabled ? !c.enabled() : false;
    return h('button', {
      class: `mm-item mm-${SLOTS[i]}`, type: 'button', disabled: off,
      title: c?.key ? `${label} (${c.key})` : label,
      onclick: runAnd(() => (c ? commands.run(c.id) : openToolbox(commands, { x, y }))),
    }, svgIcon(ICONS[icon], 16), h('span', {}, label));
  });
  const visibleAll = doc.order.every((id) => doc.nodes[id]?.visible);
  const more: { label: string; key?: string; off?: boolean; run: () => void }[] = [
    { label: 'Search commands…', key: 'S', run: () => openToolbox(commands, { x, y }) },
    { label: 'Appearance…', key: 'A', off: !sel.length, run: () => commands.run('modify.appearance') },
    { label: 'Join', off: app.mode !== 'design', run: () => commands.run('modify.join') },
    { label: 'Cut', off: app.mode !== 'design', run: () => commands.run('modify.cut') },
    { label: 'Measure', key: 'I', run: () => commands.run('inspect.measure') },
    { label: 'Look at selection', key: 'Shift+F', off: !sel.length, run: () => app.viewport.fitSelection() },
    { label: sel.length && sel.every((id) => doc.nodes[id].visible) ? 'Hide' : 'Show', off: !sel.length, run: () => { for (const id of sel) if (!doc.nodes[id].parent) app.toggleVisible(id); } },
    { label: 'Show only this', off: !sel.length, run: () => app.isolate(sel) },
    { label: 'Show all', off: visibleAll, run: () => app.isolate(null) },
    { label: 'Duplicate', key: 'Ctrl+D', off: !sel.length, run: () => commands.run('edit.duplicate') },
    { label: 'Delete', key: 'Del', off: !sel.length || app.mode !== 'design', run: () => commands.run('edit.delete') },
  ];
  const list = h('div', { class: 'mm-list', role: 'menu' }, more.map((m) => h('button', {
    class: 'menu-item', role: 'menuitem', type: 'button', disabled: m.off, onclick: runAnd(m.run),
  }, h('span', {}, m.label), m.key ? h('span', { class: 'menu-hint' }, m.key) : null)));
  const el = h('div', { class: 'marking', role: 'menu', 'aria-label': 'Marking menu', style: `left:${x}px;top:${y}px` },
    h('div', { class: 'mm-hub', 'aria-hidden': 'true' }), ...radial, list);
  const outside = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.body.append(el);
  // the list goes below the ring; with no room there it goes beside it, clear of the ring
  const r = list.getBoundingClientRect();
  if (r.bottom > window.innerHeight - 8) {
    const right = x + 190 + r.width < window.innerWidth - 8;
    list.style.left = right ? '190px' : `${-190 - r.width}px`;
    list.style.top = `${Math.max(8 - y, Math.min(-r.height / 2, window.innerHeight - 8 - y - r.height))}px`;
  } else if (r.right > window.innerWidth - 8) list.style.left = `${window.innerWidth - 8 - x - r.width}px`;
  else if (r.left < 8) list.style.left = `${8 - x}px`;
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey, true);
  });
}
