/**
 * Appearance (A): the material and colour of the selected parts. A material
 * also sets the weight, strength and cost; a colour only changes the look.
 */
import type { App } from '../app';
import { MATERIALS, getMaterial } from '../core/materials';
import { topLevelOf, updateNode } from '../core/doc';
import { h, toast } from './dom';

const COLOURS = ['#e8ebee', '#9aa4ad', '#2b2f36', '#c23b33', '#e8742a', '#e9b730', '#3f9a54', '#1f6fff', '#6d4bc4', '#d0569c', '#8a5a3c', '#f4efe2'];

export function openAppearance(app: App) {
  const doc = app.store.doc;
  const ids = [...new Set(app.store.selection.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id)))]
    .filter((id) => { const n = doc.nodes[id]; return !n.route && !(n.kind === 'part' && n.shape === 'hole'); });
  if (!ids.length) {
    toast('Select the parts to change first, then choose Appearance (A).');
    return;
  }
  document.querySelector<HTMLDialogElement>('dialog.appearance')?.close();
  const first = doc.nodes[ids[0]];
  const name = ids.length === 1 ? first.name : `${ids.length} parts`;
  const apply = (label: string, patch: { material?: string; color?: string | null }) => {
    app.tryApply(label, (d) => { for (const id of ids) updateNode(d, id, patch); return true; });
    render();
  };
  const body = h('div', { class: 'appearance-body' });
  const dlg = h('dialog', { class: 'dialog appearance', 'aria-label': `Appearance of ${name}` },
    h('div', { class: 'appearance-head' },
      h('h2', {}, `Appearance of ${name}`),
      h('button', { class: 'btn small', type: 'button', onclick: () => dlg.close() }, 'Done')),
    body);

  function render() {
    const n = app.store.doc.nodes[ids[0]];
    if (!n) { dlg.close(); return; }
    const mat = getMaterial(n.material);
    const groups = [...new Set(MATERIALS.map((m) => m.group))];
    body.replaceChildren(
      h('p', { class: 'hint' }, 'A material sets the colour, weight, strength and cost. A colour on top only changes how it looks.'),
      ...groups.map((g) => h('fieldset', { class: 'swatch-group' }, h('legend', {}, g),
        h('div', { class: 'swatches' }, MATERIALS.filter((m) => m.group === g).map((m) => h('button', {
          class: 'swatch material', type: 'button', 'aria-pressed': String(m.id === n.material),
          title: `${m.name}: ${m.density} g/cm³`,
          onclick: () => apply(`Material: ${m.name}`, { material: m.id, color: null }),
        }, h('span', { class: 'chip', style: `background:${m.color}` }), h('span', {}, m.name)))))),
      h('fieldset', { class: 'swatch-group' }, h('legend', {}, 'Colour'),
        h('div', { class: 'swatches colours' },
          h('button', {
            class: 'swatch colour', type: 'button', 'aria-pressed': String(!n.color), title: `The colour of ${mat.name}`,
            onclick: () => apply('Material colour', { color: null }),
          }, h('span', { class: 'chip', style: `background:${mat.color}` }), h('span', {}, 'Material')),
          COLOURS.map((c) => h('button', {
            class: 'swatch colour', type: 'button', 'aria-pressed': String(n.color === c), 'aria-label': `Colour ${c}`, title: c,
            onclick: () => apply('Colour', { color: c }),
          }, h('span', { class: 'chip', style: `background:${c}` }))),
          h('label', { class: 'swatch colour custom', title: 'Any colour' },
            h('input', { type: 'color', value: n.color ?? mat.color, onchange: (e: Event) => apply('Colour', { color: (e.target as HTMLInputElement).value }) }),
            h('span', {}, 'Other…')))));
  }
  render();
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
