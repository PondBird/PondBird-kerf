/** Putting the open circuit into the 3D design: as its circuit board or as built, and which parts are there already. */
import type { App } from '../../app';
import { bodyPlans, type PlaceAs } from '../../circuit/placing';
import { couldBe, isPlaced, missing, placeCircuit } from '../../circuit/placed';
import { makePcb } from '../../circuit/pcb';
import { h, toast } from '../dom';

export function placeDialog(app: App) {
  const c = app.circuits.current;
  if (!c || !c.parts.some((p) => p.type !== 'breadboard')) { toast('Add some parts to the circuit first.'); return; }
  const doc = app.store.doc, there = isPlaced(doc, c), short = there ? missing(doc, c) : [];
  let as: PlaceAs = c.placed?.as ?? (c.pcb ? 'board' : 'circuit');
  const use: Record<string, string> = {};
  const list = h('ul', { class: 'place-list' }), note = h('p', { class: 'muted small', role: 'status' });
  const go = h('button', { class: 'btn primary', type: 'submit', value: 'yes' }, 'Add to design');
  const draw = () => {
    if (as === 'board' && !c.pcb) {
      list.replaceChildren(h('li', {}, 'One circuit board, with its motors, batteries and other loose parts beside it'));
      note.textContent = 'Kerf makes the circuit board first.'; go.textContent = 'Make the board and add it'; return;
    }
    const plans = bodyPlans(c, as);
    list.replaceChildren(...plans.map((p) => {
      const part = p.refs.length === 1 && p.key !== 'board' ? c.parts.find((q) => q.ref === p.refs[0]) : undefined;
      const can = part ? couldBe(doc, c, part) : [];
      if (!part || !can.length) return h('li', {}, h('span', {}, p.name), part?.body && doc.nodes[part.body] ? h('span', { class: 'muted' }, 'in the design') : null);
      const chosen = use[part.ref] ?? part.body ?? '';
      return h('li', {}, h('label', {}, h('span', {}, p.name), h('select', { onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v) use[part.ref] = v; else delete use[part.ref]; } },
        h('option', { value: '', selected: !chosen }, 'Add a new one'), ...can.map((id) => h('option', { value: id, selected: chosen === id }, `Use ${doc.nodes[id].name}`)))));
    }));
    const swap = there && c.placed!.as !== as;
    note.textContent = swap ? `The ${c.placed!.as === 'board' ? 'circuit board' : 'breadboard'} version in the design is taken out.` : there && !short.length ? 'All of it is in the design, and follows every change you make here.' : there ? 'Only what is missing is added.' : 'It goes beside what is already there. Later changes to the circuit show up in the design too.';
    go.textContent = swap ? 'Replace in design' : there && !short.length ? 'Show it' : 'Add to design';
  };
  const pick = (v: PlaceAs, title: string, text: string) => h('label', { class: 'place-as' }, h('input', { type: 'radio', name: 'place-as', value: v, checked: as === v, onchange: () => { as = v; draw(); } }), h('span', {}, h('strong', {}, title), h('small', {}, text)));
  const dlg = h('dialog', { class: 'dialog place-circuit', 'aria-labelledby': 'place-title', onclose: () => dlg.remove() },
    h('form', { method: 'dialog', onsubmit: (e: SubmitEvent) => { if ((e.submitter as HTMLButtonElement | null)?.value === 'yes') setTimeout(() => put(app, c.id, as, use), 20); } },
      h('h2', { id: 'place-title' }, there ? `${c.name} in the design` : `Add ${c.name} to the design`),
      h('div', { class: 'place-ways', role: 'radiogroup', 'aria-label': 'How it goes in' },
        pick('board', 'As a circuit board', 'Every part soldered on one board, as you would order it'),
        pick('circuit', 'As built here', 'On its breadboards, with the wires you drew')),
      list, note,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', type: 'submit', value: 'no' }, 'Cancel'), go)));
  draw(); document.body.append(dlg); dlg.showModal(); go.focus();
}

function put(app: App, id: string, as: PlaceAs, use: Record<string, string>) {
  const added = app.tryApply('Add circuit to design', (d) => {
    const c = d.circuits!.find((q) => q.id === id)!;
    if (as === 'board' && !c.pcb) makePcb(c);
    return placeCircuit(d, app.engine, id, as, use);
  });
  if (!added) return;
  const c = app.store.doc.circuits!.find((q) => q.id === id)!, bodies = added.length ? added : c.placed?.bodies.filter((b) => app.store.doc.nodes[b]) ?? [];
  app.circuits.stop(); app.setMode('design'); app.store.select(bodies); app.viewport.fitSelection();
  if (added.length) toast(added.length > 1 ? `Added ${added.length} parts of ${c.name}. Move them into place, then attach them.` : `Added ${c.name}. Move it into place, then attach it.`);
}
