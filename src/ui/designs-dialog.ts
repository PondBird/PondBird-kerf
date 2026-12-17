import type { App } from '../app';
import type { DesignMeta } from '../designs';
import { confirmDialog } from './confirm';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';
import { openStart } from './start';

/** "2 minutes ago", "yesterday", "12 Mar". */
export function when(ms: number): string {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 50) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** Where designs are kept, in a sentence. */
export function whereSaved(app: App): string {
  if (app.saveInfo.state === 'off') return app.saveInfo.message;
  if (app.saveInfo.where === 'account') {
    return `Designs save to your Kerf account as you work, so they are here whenever you sign in, on any device. Only you can see them.${app.saveInfo.state === 'local' ? ` ${app.saveInfo.message}` : ''}`;
  }
  return app.saveInfo.where === 'claude'
    ? 'Designs save to your Claude account as you work, so they are here whenever you open Kerf in Claude, on any device. Only you can see them.'
    : 'Designs save in this browser as you work. To move one to another computer, use File, Save to file there and Open file here.';
}

/** Every saved design: open one, delete one, or start another. */
export async function openDesigns(app: App) {
  const close = () => dlg.close();
  const listEl = h('ul', { class: 'design-list', 'aria-label': 'Saved designs' });
  const note = h('p', { class: 'muted small designs-where' }, whereSaved(app));
  const dlg = h('dialog', { class: 'dialog designs', 'aria-labelledby': 'designs-title', onclose: () => dlg.remove() },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'designs-title' }, 'My designs'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    note,
    listEl,
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => { close(); app.open(); } }, svgIcon(ICONS.folder, 16), 'Open a file'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { close(); openStart(app); } }, svgIcon(ICONS.plus, 16), 'New design')));
  document.body.append(dlg);
  dlg.showModal();

  const show = async () => {
    listEl.replaceChildren(h('li', { class: 'design-empty' }, 'Loading your designs…'));
    await app.flushSave();
    let list: DesignMeta[];
    try {
      list = await app.listDesigns();
    } catch {
      listEl.replaceChildren(h('li', { class: 'design-empty' }, 'Your designs could not be loaded just now. Close this and try again in a moment.'));
      return;
    }
    // the open design, even before anything is in it
    if (!list.some((m) => m.id === app.designId)) list.unshift({ id: app.designId, name: app.store.doc.name, updated: 0, bodies: app.store.doc.order.length });
    listEl.replaceChildren(...list.map((m) => row(m)));
    (listEl.querySelector('.design-open:not([disabled])') as HTMLElement | null)?.focus();
  };

  const row = (m: DesignMeta) => {
    const open = m.id === app.designId;
    const bodies = m.bodies === 1 ? '1 body' : `${m.bodies} bodies`;
    const details = open ? (m.updated ? `Open now. ${bodies}, saved ${when(m.updated)}` : 'Open now. Not saved yet: it is kept once something is in it') : `${bodies}, saved ${when(m.updated)}`;
    return h('li', { class: `design-row${open ? ' current' : ''}` },
      h('button', {
        class: 'design-open', type: 'button', disabled: open,
        onclick: async () => {
          if (await app.openDesign(m.id)) close();
        },
      },
      h('span', { class: 'design-icon' }, svgIcon(ICONS.box, 18)),
      h('span', { class: 'design-text' }, h('strong', {}, m.name), h('span', {}, details))),
      h('button', {
        class: 'icon-btn', type: 'button', title: `Delete ${m.name}`, 'aria-label': `Delete ${m.name}`, hidden: open && !m.updated,
        onclick: async () => {
          if (!(await confirmDialog({ title: `Delete "${m.name}"?`, message: 'It is removed from My designs for good. Save it to a file first if you might want it again.', confirm: 'Delete it' }))) return;
          try {
            await app.deleteDesign(m.id);
            toast(`Deleted ${m.name}.`);
          } catch {
            toast('That design could not be deleted just now.', 'error');
          }
          if (dlg.open) void show();
        },
      }, svgIcon(ICONS.trash, 16)));
  };
  await show();
}
