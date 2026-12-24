import type { App } from '../app';
import type { DocNode } from '../core/types';
import { isGroup } from '../core/types';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';
import { openStart } from './start';

function iconFor(n: DocNode): string {
  if (n.kind === 'part') return ICONS[n.shape === 'extrude' ? 'extrude' : n.shape === 'revolve' ? 'revolve' : n.shape];
  if (n.kind === 'combine') return ICONS[n.op === 'union' ? 'union' : n.op === 'subtract' ? 'subtract' : 'intersect'];
  return n.pattern.type === 'mirror' ? ICONS.mirror : ICONS.pattern;
}

function roleOf(app: App, n: DocNode): string | null {
  if (!n.parent) return null;
  const p = app.store.doc.nodes[n.parent];
  if (p?.kind === 'combine') {
    if (p.children[0] === n.id) return null;
    return p.op === 'subtract' ? 'cut' : p.op === 'intersect' ? 'overlap' : null;
  }
  return null;
}

/** The feature tree: top-level bodies with their inputs nested underneath. */
export function createTree(app: App) {
  // groups start open, except library components and fasteners, whose insides are rarely edited
  const collapsed = new Set<string>();
  const expanded = new Set<string>();
  const foldedAtFirst = (n: DocNode) => !!(n.component || n.hardware);
  const isOpen = (n: DocNode) => (foldedAtFirst(n) ? expanded.has(n.id) : !collapsed.has(n.id));
  const setOpen = (n: DocNode, open: boolean) => {
    if (foldedAtFirst(n)) { if (open) expanded.add(n.id); else expanded.delete(n.id); }
    else if (open) collapsed.delete(n.id);
    else collapsed.add(n.id);
  };
  const list = h('div', { class: 'tree', role: 'tree', 'aria-label': 'Parts' });
  const count = h('span', { class: 'panel-count' });
  const el = h('section', { class: 'panel-section tree-section' },
    h('header', { class: 'panel-head' }, h('h2', {}, 'Parts'), count),
    list);

  function row(n: DocNode, depth: number): HTMLElement[] {
    const doc = app.store.doc;
    const selected = app.store.selection.includes(n.id);
    const error = app.evalResult?.errors.get(n.id);
    const group = isGroup(n);
    const open = group && isOpen(n);
    const role = roleOf(app, n);
    const item = h('div', {
      class: `tree-row${selected ? ' selected' : ''}${n.visible ? '' : ' hidden-part'}`,
      role: 'treeitem',
      'aria-selected': String(selected),
      'aria-expanded': group ? String(open) : undefined,
      'aria-level': String(depth + 1),
      tabindex: '-1',
      dataset: { id: n.id },
      style: `--depth:${depth}`,
      onclick: (e: MouseEvent) => {
        if (e.shiftKey || e.ctrlKey || e.metaKey) app.store.toggleSelect(n.id);
        else app.store.select([n.id]);
      },
      ondblclick: () => app.viewport.fitSelection(),
    },
    group
      ? h('button', {
        class: 'twisty', type: 'button', 'aria-label': open ? 'Collapse' : 'Expand', tabindex: '-1',
        onclick: (e: MouseEvent) => { e.stopPropagation(); setOpen(n, !open); render(); },
      }, svgIcon(ICONS.chevron, 14))
      : h('span', { class: 'twisty-space' }),
    h('span', { class: `tree-icon${role === 'cut' ? ' cut' : ''}` }, svgIcon(iconFor(n), 16)),
    h('span', { class: 'tree-name' }, n.name),
    role ? h('span', { class: `tag ${role}` }, role) : null,
    error ? h('span', { class: 'tree-error', title: error }, svgIcon(ICONS.alert, 14)) : null,
    !n.parent ? h('button', {
      class: 'icon-btn eye', type: 'button', tabindex: '-1',
      'aria-label': n.visible ? `Hide ${n.name}` : `Show ${n.name}`,
      title: n.visible ? 'Hide' : 'Show',
      onclick: (e: MouseEvent) => { e.stopPropagation(); app.toggleVisible(n.id); },
    }, svgIcon(n.visible ? ICONS.eye : ICONS.eyeOff, 15)) : null);
    const rows: HTMLElement[] = [item];
    if (group && open) for (const c of n.children) if (doc.nodes[c]) rows.push(...row(doc.nodes[c], depth + 1));
    return rows;
  }

  function render() {
    const doc = app.store.doc;
    const focusedId = (document.activeElement as HTMLElement | null)?.closest?.('.tree-row')?.getAttribute('data-id');
    list.replaceChildren();
    count.textContent = doc.order.length ? String(doc.order.length) : '';
    if (!doc.order.length) {
      list.append(h('div', { class: 'empty' },
        h('p', {}, 'No parts yet.'),
        h('p', {}, 'Add a shape from the toolbar, start from a template, or ask the assistant to build something.'),
        h('button', { class: 'btn', type: 'button', onclick: () => openStart(app) }, 'Browse templates')));
      return;
    }
    for (const id of doc.order) if (doc.nodes[id]) list.append(...row(doc.nodes[id], 0));
    // keep keyboard focus on the same row after a re-render
    const rows = [...list.querySelectorAll<HTMLElement>('.tree-row')];
    const target = rows.find((r) => r.dataset.id === focusedId) ?? rows.find((r) => r.classList.contains('selected')) ?? rows[0];
    if (target) target.tabIndex = 0;
    if (focusedId && target?.dataset.id === focusedId) target.focus();
    list.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'nearest' });
  }

  list.addEventListener('keydown', (e) => {
    const rows = [...list.querySelectorAll<HTMLElement>('.tree-row')];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const go = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      rows.forEach((x) => (x.tabIndex = -1));
      r.tabIndex = 0;
      r.focus();
    };
    const id = rows[i].dataset.id!;
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); app.store.select([id]); }
    else if (e.key === 'ArrowLeft' && rows[i].getAttribute('aria-expanded') === 'true') { setOpen(app.store.doc.nodes[id], false); render(); }
    else if (e.key === 'ArrowRight' && rows[i].getAttribute('aria-expanded') === 'false') { setOpen(app.store.doc.nodes[id], true); render(); }
  });

  return { el, render };
}
