/** Putting the open circuit into the 3D design: as its circuit board or as built, and which parts are there already. */
import type { App } from '../../app';
import { onAccountChange } from '../../account';
import { bodyPlans, libraryPart, partTitle, type PlaceAs } from '../../circuit/placing';
import { couldBe, isPlaced, missing, placeCircuit } from '../../circuit/placed';
import { makePcb } from '../../circuit/pcb';
import type { Circuit } from '../../circuit/types';
import { COMPONENTS } from '../../core/components';
import type { Doc } from '../../core/types';
import { h, toast } from '../dom';
import { componentOpen } from '../library';
import { openPro } from '../pro';

/** The motors and such that would be added to the design and come with Kerf Pro, when this account does not have it. */
const lockedParts = (doc: Doc, c: Circuit, use: Record<string, string>) => c.parts.filter((p) => { const k = libraryPart(p); return !!k && !componentOpen(k.id) && !use[p.ref] && !(p.body && doc.nodes[p.body]); });

export function placeDialog(app: App) {
  const c = app.circuits.current;
  if (!c || !c.parts.some((p) => p.type !== 'breadboard')) { toast('Add some parts to the circuit first.'); return; }
  const doc = app.store.doc, there = isPlaced(doc, c), short = there ? missing(doc, c) : [];
  let as: PlaceAs = c.placed?.as ?? (c.pcb ? 'board' : 'circuit');
  const use: Record<string, string> = {};
  const list = h('ul', { class: 'place-list' }), note = h('p', { class: 'muted small', role: 'status' }), proNote = h('p', { class: 'lib-pro-note', role: 'status' });
  const go = h('button', { class: 'btn primary', type: 'submit', value: 'yes' }, 'Add to design');
  const getPro = h('button', { class: 'btn primary', type: 'button', onclick: () => {
    const first = lockedParts(doc, c, use)[0], k = first && libraryPart(first); dlg.close();
    void openPro(k ? { kind: 'component', name: COMPONENTS.find((q) => q.id === k.id)!.name } : undefined);
  } }, 'Get Kerf Pro');
  const draw = () => {
    const locked = lockedParts(doc, c, use), them = locked.length > 1 ? 'them' : 'it', badge = (ref: string) => (locked.some((p) => p.ref === ref) ? h('span', { class: 'pro-badge', title: 'Comes with Kerf Pro' }, 'Pro') : null);
    const swap = there && c.placed!.as !== as, making = as === 'board' && !c.pcb, more = !there || swap || short.some((ref) => !locked.some((p) => p.ref === ref));
    getPro.hidden = proNote.hidden = !locked.length; go.classList.toggle('primary', !locked.length);
    proNote.textContent = `The ${locked.length > 1 ? 'parts marked Pro come' : 'part marked Pro comes'} with Kerf Pro. ${more ? `The rest can go in without ${them}, and` : 'Without it,'} the whole circuit still runs in the Circuit tab.`;
    const add = locked.length && more ? `without ${them}` : '';
    if (making) {
      list.replaceChildren(h('li', {}, 'One circuit board, with its motors, batteries and other loose parts beside it'), ...locked.map((p) => h('li', {}, h('span', {}, partTitle(p)), badge(p.ref))));
      note.hidden = false; note.textContent = 'Kerf makes the circuit board first.'; go.textContent = add ? `Make and add ${add}` : 'Make the board and add it'; return;
    }
    list.replaceChildren(...bodyPlans(c, as).map((p) => {
      const part = p.refs.length === 1 && p.key !== 'board' ? c.parts.find((q) => q.ref === p.refs[0]) : undefined, has = part ? !!part.body && !!doc.nodes[part.body] : there && !swap && !p.refs.some((ref) => short.includes(ref));
      const can = part ? couldBe(doc, c, part) : [];
      if (!part || !can.length) return h('li', {}, h('span', {}, p.name), has ? h('span', { class: 'muted' }, 'in the design') : badge(p.key));
      const chosen = use[part.ref] ?? part.body ?? '';
      return h('li', {}, h('label', {}, h('span', {}, p.name), badge(p.key), h('select', { onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v) use[part.ref] = v; else delete use[part.ref]; draw(); (list.querySelector(`[data-part="${part.ref}"]`) as HTMLElement | null)?.focus(); }, dataset: { part: part.ref } },
        has ? null : h('option', { value: '', selected: !chosen }, 'Add a new one'), ...can.map((id) => h('option', { value: id, selected: chosen === id }, `Use ${doc.nodes[id].name}`)))));
    }));
    note.textContent = swap ? `The ${c.placed!.as === 'board' ? 'circuit board' : 'breadboard'} version in the design is taken out.` : there && !short.length ? 'All of it is in the design, and follows every change you make here.' : !more ? '' : there ? 'Only what is missing is added.' : 'It goes beside what is already there. Later changes to the circuit show up in the design too.';
    note.hidden = !note.textContent;
    go.textContent = swap ? `Replace ${add || 'in design'}` : !more || (there && !short.length) ? 'Show it' : `Add ${add || 'to design'}`;
  };
  const pick = (v: PlaceAs, title: string, text: string) => h('label', { class: 'place-as' }, h('input', { type: 'radio', name: 'place-as', value: v, checked: as === v, onchange: () => { as = v; draw(); } }), h('span', {}, h('strong', {}, title), h('small', {}, text)));
  const off = onAccountChange(() => draw());
  const dlg: HTMLDialogElement = h('dialog', { class: 'dialog place-circuit', 'aria-labelledby': 'place-title', onclose: () => { off(); dlg.remove(); } },
    h('form', { method: 'dialog', onsubmit: (e: SubmitEvent) => { if ((e.submitter as HTMLButtonElement | null)?.value === 'yes') setTimeout(() => put(app, c.id, as, use), 20); } },
      h('h2', { id: 'place-title' }, there ? `${c.name} in the design` : `Add ${c.name} to the design`),
      h('div', { class: 'place-ways', role: 'radiogroup', 'aria-label': 'How it goes in' },
        pick('board', 'As a circuit board', 'Every part soldered on one board, as you would order it'),
        pick('circuit', 'As built here', 'On its breadboards, with the wires you drew')),
      list, note, proNote,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', type: 'submit', value: 'no' }, 'Cancel'), go, getPro)));
  draw(); document.body.append(dlg); dlg.showModal(); (getPro.hidden ? go : getPro).focus();
}

function put(app: App, id: string, as: PlaceAs, use: Record<string, string>) {
  const added = app.tryApply('Add circuit to design', (d) => {
    const c = d.circuits!.find((q) => q.id === id)!, skip = lockedParts(d, c, use).map((p) => p.ref);
    if (as === 'board' && !c.pcb) makePcb(c);
    return placeCircuit(d, app.engine, id, as, use, skip);
  });
  if (!added) return;
  const c = app.store.doc.circuits!.find((q) => q.id === id)!, bodies = added.length ? added : c.placed?.bodies.filter((b) => app.store.doc.nodes[b]) ?? [];
  app.circuits.stop(); app.setMode('design'); app.store.select(bodies); app.viewport.fitSelection();
  if (added.length) toast(added.length > 1 ? `Added ${added.length} parts of ${c.name}. Move them into place, then attach them.` : `Added ${c.name}. Move it into place, then attach it.`);
}
