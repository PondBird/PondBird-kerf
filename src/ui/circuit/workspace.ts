/** The Circuit workspace: parts and settings on the left, the circuit or its board in the middle, code along the bottom. */
import type { App } from '../../app';
import { makePcb } from '../../circuit/pcb';
import { STARTERS, type Starter } from '../../circuit/starters';
import { tidySchematic } from '../../circuit/schematic';
import { layOutBench } from '../../circuit/model';
import { confirmDialog } from '../confirm';
import { clear, h, menuButton, openMenuAt, svgIcon, toast } from '../dom';
import { ICONS } from '../icons';
import { createDock } from './dock';
import { addToCircuit, createCircuitPanel, deleteSelected, turnSelected } from './panel';
import { createPcbView, issuesOf } from './pcb-view';
import { createSchematicView } from './schematic-view';
import { topView } from './top-view';
import { createView3D, type View3D } from './view3d';

export interface CircuitWorkspace { el: HTMLElement; render(): void; hide(): void; key(e: KeyboardEvent): boolean; hint(): string; picture(): string | null }

/** How the 3D view is moved about, with a mouse or with fingers. */
const about = () => (window.matchMedia('(pointer: coarse)').matches ? 'One finger turns the view, two slide and zoom it.' : 'Drag to turn the view, right-drag to slide it, scroll to zoom.');

export function createCircuitWorkspace(app: App): CircuitWorkspace {
  const s = app.circuits, say = (text: string) => toast(text);
  const flat = createSchematicView(s, say), layout = createPcbView(s, say); let solid: View3D | null = null;
  const threeD = () => (solid ??= createView3D(s, () => app.emit()));
  const where = () => (s.view === 'circuit' ? (s.look === 'flat' ? { flat: flat.middle() } : { bench: threeD().middle() }) : {});
  const panel = createCircuitPanel(s, where, (name, blob) => app.saveFile(name, blob)), dock = createDock(s, (refs) => s.select({ kind: 'parts', refs }));

  // ------------------------------------------------------------ the bar along the top
  const seg = <T extends string>(label: string, items: [T, string, string][], get: () => T, set: (v: T) => void) => {
    const buttons = items.map(([id, text, title]) => h('button', { class: 'seg', type: 'button', role: 'radio', title, dataset: { id }, onclick: () => set(id) }, text));
    return { el: h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, buttons), render: () => { for (const b of buttons) b.setAttribute('aria-checked', String(b.dataset.id === get())); } };
  };
  const btn = (icon: keyof typeof ICONS, text: string, title: string, run: () => void, cls = '') => h('button', { class: `btn small ${cls}`, type: 'button', title, onclick: run }, svgIcon(ICONS[icon], 15), h('span', {}, text));
  const chooserName = h('span', { class: 'ckt-name' }), chooser = h('button', { class: 'btn small ghost ckt-choose', type: 'button', title: 'Circuits in this design' }, chooserName, svgIcon(ICONS.chevron, 13));
  menuButton(chooser, () => [
    ...s.list.map((c) => ({ label: c.name, hint: c.id === s.current?.id ? 'open' : `${c.parts.length} parts`, action: () => s.open(c.id) })),
    ...(s.list.length ? ['sep' as const] : []),
    { label: 'New circuit', action: () => { s.ensure(s.freeName('Circuit 1')); } },
    { label: 'Ready-made circuits…', action: () => browse() },
    ...(s.current ? ['sep' as const, { label: 'Rename…', action: rename }, { label: 'Duplicate', action: () => s.duplicate() }, { label: 'Delete', action: () => void remove() }] : []),
  ]);
  const nameInput = h('input', { type: 'text', class: 'ckt-rename', 'aria-label': 'Circuit name', hidden: true, spellcheck: false });
  function rename() { const c = s.current; if (!c) return; nameInput.value = c.name; nameInput.hidden = false; chooser.hidden = true; nameInput.focus(); nameInput.select(); }
  nameInput.addEventListener('blur', () => { nameInput.hidden = true; chooser.hidden = false; const to = nameInput.value.trim().slice(0, 80); if (to && s.current && to !== s.current.name) s.edit('Rename circuit', (c) => { c.name = to; }); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); if (e.key === 'Escape') { nameInput.value = ''; nameInput.blur(); } });
  async function remove() { const c = s.current; if (c && (await confirmDialog({ title: `Delete ${c.name}?`, message: 'Its parts, wires, code and board go too. Undo brings them back.', confirm: 'Delete circuit' }))) s.remove(); }

  const what = seg('Show', [['circuit', 'Circuit', 'The parts and wires'], ['pcb', 'Circuit board', 'A printed circuit board of this circuit']], () => s.view, (v) => { if (v === 'pcb' && !s.current?.pcb) { void toBoard(); return; } s.view = v; app.emit(); });
  const lookFlat = () => (s.view === 'pcb' ? 'Layout' : 'Schematic');
  const look = seg('Look', [['flat', 'Schematic', 'A flat drawing (Tab)'], ['3d', '3D', 'In 3D and colour, as it really looks (Tab)']], () => s.look, (v) => { s.look = v; app.emit(); });
  const runBtn = btn('play', 'Run', 'Run every circuit in this design (Space)', () => run(), 'primary'), pauseBtn = btn('pause', 'Pause', 'Pause (Space)', () => s.pause()), stopBtn = btn('stop', 'Stop', 'Stop', () => s.stop());
  const rate = h('span', { class: 'ckt-rate' });
  const tidy = btn('grid', 'Tidy', 'Lays the parts out again, neatly', () => s.edit('Tidy the circuit', (c) => { if (s.look === 'flat') tidySchematic(c); else layOutBench(c, true); }));
  const fit = btn('fit', 'Fit', 'Shows all of it (F)', () => view()?.fit());
  const sides = h('div', { class: 'ckt-sides' }, ([['top', 'Top copper'], ['bottom', 'Bottom copper'], ['names', 'Names']] as const).map(([k, label]) => { const box = h('input', { type: 'checkbox', checked: true, onchange: () => { layout.sides[k] = box.checked; render(); } }); return h('label', { class: `ckt-check ${k}` }, box, label); }));
  const make = btn('pcb', 'Make a circuit board', 'Places the parts on a board and lays the tracks', () => void toBoard(true));
  const place = btn('box', 'Add to design', 'Puts this in the 3D design, with everything that moves working in Simulate', () => app.placeCircuit(), 'primary');
  const bar = h('div', { class: 'ckt-bar', role: 'toolbar', 'aria-label': 'Circuit' }, chooser, nameInput, what.el, look.el, h('div', { class: 'ckt-run' }, runBtn, pauseBtn, stopBtn, rate), tidy, fit, sides, h('span', { class: 'ckt-gap' }), make, place);

  function run() { dock.flush(); if (s.run === 'paused') s.pause(false); else if (!s.running) void s.start(); }
  /** Makes the board, or makes it again, and shows it. */
  async function toBoard(again = false) {
    const c = s.current; if (!c) return;
    if (!c.parts.some((p) => p.type !== 'breadboard')) { say('Add some parts first: the board is made from the circuit.'); return; }
    if (c.pcb && again && !(await confirmDialog({ title: 'Make the board again?', message: 'Every part gets a new place, except those you fixed in place, and the tracks are laid again. Undo brings this board back.', confirm: 'Make it again' }))) return;
    make.setAttribute('disabled', ''); el.classList.add('busy'); await new Promise((r) => setTimeout(r, 30));
    const made = s.edit('Make a circuit board', (k) => makePcb(k, { keep: !!k.pcb }));
    make.removeAttribute('disabled'); el.classList.remove('busy'); if (!made) return;
    s.view = 'pcb'; const bad = made.issues.filter((i) => i.serious).length, left = made.state.left.length; app.emit();
    if (bad || left) { s.dock = 'checks'; render(); } else toast('Board made: every wire has its track.');
  }

  // ------------------------------------------------------------ starting out
  const card = (st: Starter) => {
    const types = [...new Set(st.make().flatMap((c) => c.parts.map((p) => p.type)))].filter((t) => !['resistor', 'breadboard', 'electrolytic', 'gnd'].includes(t)).slice(0, 5), pics = h('span', { class: 'ckt-start-pics' }); pics.innerHTML = types.map(topView).join('');
    return h('button', { class: 'ckt-start', type: 'button', onclick: () => { const made = st.make(); app.store.beginBatch(`Add ${st.name}`); try { for (const c of made) { c.name = s.freeName(c.name); s.add(c); } } finally { app.store.endBatch(); } s.open(made[0].id); browsing = false; s.look = 'flat'; render(); } }, pics, h('strong', {}, st.name), h('span', {}, st.about));
  };
  let browsing = false, cards: HTMLElement[] | null = null; const startGrid = h('div', { class: 'ckt-starts' }), startBack = h('button', { class: 'btn small', type: 'button', onclick: () => { browsing = false; render(); } }, 'Back to the circuit');
  const start = h('div', { class: 'ckt-begin', hidden: true }, h('div', { class: 'ckt-begin-in' }, h('h2', {}, 'Build a circuit'), h('p', {}, 'Start with one that works and change it, or begin from nothing. The assistant can build one too: tell it what it should do.'), startGrid, h('div', { class: 'btn-row' }, h('button', { class: 'btn', type: 'button', onclick: () => { browsing = false; s.ensure(s.freeName('Circuit 1')); render(); panel.focusSearch(); } }, svgIcon(ICONS.plus, 15), 'Empty circuit'), startBack)));
  function browse() { browsing = true; render(); }

  // ------------------------------------------------------------ the middle
  const slot = h('div', { class: 'ckt-slot' }), note = h('div', { class: 'ckt-note', role: 'status', hidden: true });
  const stage = h('div', { class: 'ckt-stage' }, slot, note, start), el = h('div', { class: 'circuit', hidden: true }, bar, h('div', { class: 'ckt-body' }, panel.el, h('div', { class: 'ckt-main' }, stage, dock.el)));
  const view = () => (!s.current ? null : s.look === '3d' ? threeD() : s.view === 'pcb' ? layout : flat);
  stage.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('text/kerf-circuit-part')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  stage.addEventListener('drop', (e) => { const type = e.dataTransfer?.getData('text/kerf-circuit-part'); if (!type) return; e.preventDefault(); browsing = false; if (!s.current) { s.ensure(); render(); } const at = view()?.at(e) ?? undefined; addToCircuit(s, type, s.view === 'circuit' && at ? (s.look === 'flat' ? { flat: at } : { bench: at }) : {}); });
  // a right-drag slides the view, so the menu waits for the button to come up without one; a long press or the menu key opens it at once
  let right: { x: number; y: number } | null = null;
  slot.addEventListener('pointerdown', (e) => { right = e.button === 2 ? { x: e.clientX, y: e.clientY } : null; }, true);
  slot.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!right) menu(e); });
  slot.addEventListener('pointerup', (e) => { const r = right; if (e.button !== 2 || !r) return; if (Math.hypot(e.clientX - r.x, e.clientY - r.y) <= 4) menu(e); setTimeout(() => { if (right === r) right = null; }, 50); });
  const menu = (e: MouseEvent) => {
    const refs = s.parts, w = s.wire; if (!refs.length && !w) return;
    openMenuAt(e.clientX, e.clientY, [...(refs.length ? [{ label: 'Turn', hint: 'R', action: () => turn() }, ...(s.view === 'circuit' ? [{ label: 'Duplicate', hint: 'Ctrl+D', action: () => s.copyParts(refs) }] : [])] : []), { label: 'Delete', hint: 'Del', action: () => deleteSelected(s) }]);
  };
  const turn = () => turnSelected(s, s.view === 'pcb', s.look === 'flat');
  s.onTick = () => { if (el.hidden) return; view()?.tick(); panel.tick(); dock.tick(); tickBar(); };
  function tickBar() { const slow = s.run === 'on' && s.rate < 0.93; rate.textContent = s.run === 'starting' ? 'Starting…' : s.run === 'paused' ? 'Paused' : slow ? `${Math.max(1, Math.round(s.rate * 100))}% of real speed` : ''; }

  let shown: ReturnType<typeof view> = null;
  function render() {
    if (el.hidden) el.hidden = false;
    const c = s.current, begin = browsing || !c; start.hidden = !begin; startBack.hidden = !browsing || !c;
    if (begin && !cards) { cards = STARTERS.map(card); startGrid.replaceChildren(...cards); }
    if (s.view === 'pcb' && c && !c.pcb) s.view = 'circuit';
    chooserName.textContent = c?.name ?? 'No circuit yet'; what.render(); look.render(); (look.el.firstChild as HTMLElement).textContent = lookFlat();
    for (const q of [what.el, look.el, runBtn, tidy, fit, make, place]) q.toggleAttribute('inert', !c || begin);
    bar.classList.toggle('empty', !c || begin); el.classList.toggle('choosing', begin);
    runBtn.hidden = s.running && s.run !== 'paused'; (runBtn.lastChild as HTMLElement).textContent = s.run === 'paused' ? 'Carry on' : 'Run'; pauseBtn.hidden = s.run !== 'on' && s.run !== 'starting'; stopBtn.hidden = !s.running;
    tidy.hidden = s.view === 'pcb'; sides.hidden = s.view !== 'pcb' || s.look !== 'flat'; (make.lastChild as HTMLElement).textContent = c?.pcb ? 'Make the board again' : 'Make a circuit board'; make.hidden = !!c?.pcb && s.view !== 'pcb';
    (place.lastChild as HTMLElement).textContent = c?.placed ? 'Update in design' : 'Add to design';
    const v = view();
    if (v !== shown) { shown?.hide(); shown = v; if (v) slot.replaceChildren(v.el); else clear(slot); }
    if (v) { if (v === solid) solid!.show(s.view === 'pcb' ? 'pcb' : 'bench'); else (v as typeof flat).show(); }
    const empty = !!c && !begin && !c.parts.some((p) => p.type !== 'breadboard'); note.hidden = !empty && !s.wiring; note.textContent = s.wiring ? `Wire from ${s.wiring.part} ${s.wiring.pin}: click the pin it goes to. Esc cancels.` : 'Click a part on the left to add it, or drag it here.';
    panel.render(); dock.render(); tickBar();
  }
  return {
    el, render,
    hide() { if (el.hidden) return; dock.flush(); shown?.hide(); el.hidden = true; },
    picture: () => (s.current ? threeD().picture() : null),
    hint() {
      const c = s.current; if (!c) return 'Choose a ready-made circuit or an empty one.';
      const flatView = s.look === '3d' ? solid?.hint() : ''; if (flatView) return flatView;
      if (s.running) return s.stale ? 'The code changed. Restart to run the new code.' : 'Running. Press its buttons and move the sliders on the left. Hover over a wire for its voltage.';
      if (s.view === 'pcb') { const n = issuesOf(c).filter((i) => i.serious).length; return n ? `${n} ${n === 1 ? 'thing' : 'things'} to fix before this board is made. See Problems below.` : s.look === '3d' ? `${about()} Parts are moved in Layout.` : 'Drag a part to move it: its tracks are laid again. R turns it.'; }
      return s.look === 'flat' ? 'Drag from pin to pin to wire. R turns a part, Delete removes it. Shift-drag selects several.' : `${about()} Click a part for the arrows that move it. Click two pins or holes to wire them.`;
    },
    key(e) {
      if (view()?.key(e)) return true; const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'd') { if (s.parts.length && s.view === 'circuit') s.copyParts(s.parts); return true; }
      if ((e.ctrlKey || e.metaKey) && k === 'a') { const c = s.current; if (c) s.select({ kind: 'parts', refs: c.parts.filter((p) => p.type !== 'breadboard').map((p) => p.ref) }); return true; }
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (k === 'delete' || k === 'backspace') { deleteSelected(s); return true; }
      if (k === 'escape') { if (browsing) { browsing = false; render(); } else s.select(null); return true; }
      if (k === ' ') { if (s.run === 'on') s.pause(); else run(); return true; }
      if (k === 'tab' && !e.shiftKey && document.activeElement && stage.contains(document.activeElement)) { s.look = s.look === 'flat' ? '3d' : 'flat'; render(); app.emit(); view()?.el.focus(); return true; }
      if (k === 'r') { turn(); return true; } if (k === 'f') { view()?.fit(); return true; } if (k === 's' || k === '/') { panel.focusSearch(); return true; }
      return false;
    },
  };
}
