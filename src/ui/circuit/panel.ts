/** The left side of the Circuit workspace: parts to add, the settings of what is selected, the board's settings, and the world around a running circuit. */
import { startCode } from '../../circuit/code-starts';
import { CONTROLS, KEYPAD_KEYS, REMOTE_KEYS, type ControlDef } from '../../circuit/devices';
import { gerberZip, bomCsv, partsCost, partsList } from '../../circuit/gerber';
import { addPart, benchSpot, cleanOptions, disconnect, freeSpot, getPart, onBench, placeOf, renamePart, WIRE_COLORS } from '../../circuit/model';
import { CIRCUIT_PARTS, optsOf, partDef, pinsOf } from '../../circuit/parts';
import { arrange, canBeOn, MASKS, route, segsOf } from '../../circuit/pcb';
import type { CircuitSession } from '../../circuit/session';
import { flips } from '../../circuit/symbols';
import { PART_CATEGORIES, type Circuit, type CircuitPart, type PartCategory, type PartDef, type Turn } from '../../circuit/types';
import type { Vec2 } from '../../core/types';
import { download, safeName } from '../../core/export';
import { h, svgIcon } from '../dom';
import { ICONS } from '../icons';
import { placeOnPcb } from './pcb-view';
import { topView } from './top-view';
import { amps } from './view3d';

export const partTitle = (p: CircuitPart) => p.name ?? partDef(p.type).name.replace(/ \(.*\)$/, '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const POPULAR = ['arduino-nano', 'esp32', 'pi-pico', 'resistor', 'led', 'button', 'potentiometer', 'battery', 'dc-motor', 'servo', 'breadboard'];

/** Adds a part where the view is looking, wired to nothing yet. */
export function addToCircuit(session: CircuitSession, type: string, at: { flat?: Vec2; bench?: Vec2 }) {
  const def = partDef(type);
  const p = session.edit(`Add ${def.name.toLowerCase()}`, (c) => {
    const part = addPart(c, { type, ...(at.flat ? { at: freeSpot(c, type, at.flat) } : {}) });
    if (at.bench && onBench(part) && !def.plugs) part.bench = { at: benchSpot(c, part, at.bench), turn: 0 };
    if (def.runs) c.code[part.ref] = startCode(def.runs);
    return part;
  });
  if (p) { session.select({ kind: 'parts', refs: [p.ref] }); if (def.runs) { session.board = p.ref; session.dock ??= 'code'; } }
  return p;
}
/** A quarter turn; boxes on the schematic are flipped instead. */
export function turnSelected(session: CircuitSession, pcb: boolean, flat: boolean) {
  const refs = session.parts; if (!refs.length) return;
  if (pcb) { placeOnPcb(session, refs, `Turn ${refs.join(', ')} on the board`, (q) => { q.turn = ((q.turn + 90) % 360) as Turn; }); return; }
  session.edit(`Turn ${refs.join(', ')}`, (c) => {
    for (const r of refs) { const p = getPart(c, r); if (flat) p.turn = ((p.turn + (flips(p) ? 180 : 90)) % 360) as Turn; else if (p.plug) p.plug = { ...p.plug, turn: ((p.plug.turn + 90) % 360) as Turn }; else p.bench = { at: placeOf(c, p).at, turn: (((p.bench?.turn ?? 0) + 90) % 360) as Turn }; }
  });
}

export interface CircuitPanel { el: HTMLElement; render(): void; tick(): void; focusSearch(): void }
export function createCircuitPanel(session: CircuitSession, where: () => { flat?: Vec2; bench?: Vec2 }): CircuitPanel {
  const top = h('section', { class: 'ckt-top' }), props = h('section', { class: 'ckt-props' }), el = h('div', { class: 'ckt-panel' }, top, props);
  let category: PartCategory | 'Common' = 'Common', query = '', stampTop = '', stampProps = '', readouts: (() => void)[] = [], controls: (() => void)[] = [];

  // ------------------------------------------------------------ parts to add
  const search = h('input', { type: 'search', class: 'lib-search', placeholder: 'Search parts, such as "sonar" or "5V"', 'aria-label': 'Search circuit parts', autocomplete: 'off' });
  const cats = h('select', { 'aria-label': 'Kind of part', onchange: () => { category = cats.value as typeof category; renderList(); } }, ['Common', ...PART_CATEGORIES].map((c) => h('option', { value: c }, c === 'Common' ? 'Common parts' : c)));
  const list = h('div', { class: 'ckt-list' });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); renderList(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') (list.querySelector('button') as HTMLButtonElement | null)?.click(); if (e.key === 'Escape') { search.value = ''; query = ''; renderList(); search.blur(); } });
  const matches = (d: PartDef) => { const hay = `${d.name} ${d.id} ${d.words ?? ''} ${d.category} ${d.summary} ${d.options?.flatMap((o) => o.values ?? []).join(' ') ?? ''}`.toLowerCase(); return query.split(/\s+/).every((w) => hay.includes(w)); };
  const rank = (d: PartDef) => { const n = d.name.toLowerCase(); return n.startsWith(query) ? 0 : n.includes(query) ? 1 : (d.words ?? '').includes(query) ? 2 : 3; };
  function renderList() {
    const all = CIRCUIT_PARTS, shown = query ? all.filter(matches).sort((a, b) => rank(a) - rank(b)) : category === 'Common' ? POPULAR.map((id) => all.find((d) => d.id === id)).filter((d): d is PartDef => !!d) : all.filter((d) => d.category === category);
    cats.disabled = !!query;
    list.replaceChildren(...(shown.length ? shown.map((d) => {
      const pic = h('span', { class: 'ckt-pic' }); pic.innerHTML = topView(d.id);
      return h('button', { class: 'ckt-item', type: 'button', draggable: 'true', title: `${d.summary} Click to add it, or drag it to where it goes.`, onclick: () => addToCircuit(session, d.id, where()), ondragstart: (e: DragEvent) => { e.dataTransfer?.setData('text/kerf-circuit-part', d.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'; } }, pic, h('span', { class: 'ckt-item-text' }, h('strong', {}, d.name), h('span', {}, d.summary)));
    }) : [h('p', { class: 'hint' }, `No part matches "${query}". Try what it does, such as light, distance or turning.`)]));
  }
  const library = h('div', { class: 'ckt-library' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Parts')), h('div', { class: 'ckt-find' }, search, cats), list);
  renderList();

  // ------------------------------------------------------------ the world around it, while it runs
  function control(c: Circuit, p: CircuitPart, d: ControlDef): HTMLElement {
    const get = () => session.control(p.ref, d.key, d.default), set = (v: number) => session.setControl(p.ref, d.key, v), id = `ckt-${c.id}-${p.ref}-${d.key}`;
    if (d.kind === 'press') { const b = h('button', { class: 'btn small', type: 'button' }, d.key === 'sw' ? 'Press the stick' : 'Press'); const go = (on: boolean) => (e: Event) => { if ('key' in e && ![' ', 'Enter'].includes((e as KeyboardEvent).key)) return; e.preventDefault(); set(on ? 1 : 0); }; b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); set(1); }); b.addEventListener('pointerup', go(false)); b.addEventListener('pointercancel', go(false)); b.addEventListener('keydown', go(true)); b.addEventListener('keyup', go(false)); controls.push(() => b.classList.toggle('active', !!get())); return b; }
    if (d.kind === 'toggle') { const box = h('input', { type: 'checkbox', id, checked: !!get(), onchange: () => set(box.checked ? 1 : 0) }); controls.push(() => { box.checked = !!get(); }); return h('label', { class: 'ckt-check' }, box, d.label); }
    if (d.kind === 'keys') { const keys = partDef(p.type).sim === 'keypad' ? KEYPAD_KEYS.map((k, i) => [k, i] as const) : REMOTE_KEYS.map(([k], i) => [k, i] as const); return h('div', { class: `ckt-keys${keys.length > 16 ? ' remote' : ''}`, role: 'group', 'aria-label': d.label }, keys.map(([k, i]) => { const b = h('button', { class: 'btn small', type: 'button' }, k); b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); set(i); }); for (const n of ['pointerup', 'pointercancel']) b.addEventListener(n, () => set(-1)); b.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(i); } }); b.addEventListener('keyup', () => set(-1)); return b; })); }
    const out = h('output', { for: id }), slide = h('input', { type: 'range', id, min: String(d.min), max: String(d.max), step: String(d.step), oninput: () => { set(Number(slide.value)); say(); } }), say = () => { const v = get(); if (document.activeElement !== slide || Number(slide.value) !== v) slide.value = String(v); out.textContent = `${v}${d.unit && !/^[%°]/.test(d.unit) ? ' ' : ''}${d.unit ?? ''}`; };
    say(); controls.push(say); const back = d.key === 'x' || d.key === 'y'; if (back) for (const n of ['pointerup', 'keyup']) slide.addEventListener(n, () => { if (n === 'pointerup') { set(0); say(); } });
    return h('div', { class: 'ckt-slide' }, h('label', { for: id }, d.label), slide, out);
  }
  function screen(p: CircuitPart): HTMLElement | null {
    const sim = partDef(p.type).sim;
    if (sim === 'lcd' || sim === 'lcd-i2c') { const pre = h('pre', { class: `ckt-lcd${sim === 'lcd-i2c' ? ' blue' : ''}` }); readouts.push(() => { const t = (session.live(p.ref)?.text ?? '').split('\n'); pre.textContent = `${(t[0] ?? '').padEnd(16)}\n${(t[1] ?? '').padEnd(16)}`; }); return pre; }
    if (sim === 'oled') { const cv = h('canvas', { class: 'ckt-oled', width: 128, height: 64, role: 'img', 'aria-label': `What ${p.ref} shows` }); let had = '-'; readouts.push(() => { const b = session.live(p.ref)?.bitmap ?? ''; if (b === had) return; had = b; const g = cv.getContext('2d')!; g.fillStyle = '#05080c'; g.fillRect(0, 0, 128, 64); g.fillStyle = '#cfe9ff'; for (let i = 0; i < b.length; i++) { const v = parseInt(b[i], 16); for (let k = 0; k < 4; k++) if (v & (8 >> k)) g.fillRect(((i % 32) * 4) + k, Math.floor(i / 32), 1, 1); } }); return cv; }
    if (sim === 'hc05') { const log = h('pre', { class: 'ckt-phone', 'aria-label': 'Received on the phone' }), text = h('input', { type: 'text', placeholder: 'Send from a phone', 'aria-label': `Send to ${p.ref} from a phone` }); readouts.push(() => { log.textContent = session.sim?.phone.get(session.key(p.ref)) ?? ''; }); return h('form', { class: 'ckt-send', onsubmit: (e: Event) => { e.preventDefault(); session.sim?.phoneSend(session.key(p.ref), text.value); text.value = ''; } }, log, h('div', { class: 'ckt-send-row' }, text, h('button', { class: 'btn small', type: 'submit' }, 'Send'))); }
    return null;
  }
  function around(c: Circuit): HTMLElement {
    const rows = c.parts.map((p) => { const defs = CONTROLS[partDef(p.type).sim] ?? [], s = screen(p); return defs.length || s ? h('div', { class: 'ckt-control' }, h('div', { class: 'ckt-control-name' }, h('strong', {}, p.ref), h('span', {}, partTitle(p))), s, defs.map((d) => control(c, p, d))) : null; }).filter(Boolean) as HTMLElement[];
    return h('div', { class: 'ckt-library' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Controls')), h('div', { class: 'ckt-controls' }, rows.length ? rows : h('p', { class: 'hint' }, 'Nothing here to press or turn. Add a button, a knob or a sensor to give the circuit something to react to.')));
  }

  // ------------------------------------------------------------ the board's own settings
  const field = (label: string, input: HTMLElement) => { const id = `ckt-f-${label.replace(/\W+/g, '-').toLowerCase()}`; (input.querySelector('input,select') ?? input).id = id; return h('div', { class: 'field' }, h('label', { for: id }, label), input); };
  const number = (v: number, set: (v: number) => void, min: number, max: number, step = 0.05) => { const i = h('input', { type: 'number', value: String(v), min: String(min), max: String(max), step: String(step), onchange: () => { const n = Number(i.value); if (Number.isFinite(n) && n >= min && n <= max) set(n); else i.value = String(v); } }); return h('span', { class: 'ckt-num' }, i, h('span', { class: 'tool-unit' }, 'mm')); };
  function boardSettings(c: Circuit): HTMLElement {
    const pcb = c.pcb!, change = (label: string, fn: (p: NonNullable<Circuit['pcb']>) => void, again = false) => session.edit(label, (k) => { fn(k.pcb!); if (again) route(k); }), segs = segsOf(pcb.tracks), length = segs.reduce((s, q) => s + Math.hypot(q.a[0] - q.b[0], q.a[1] - q.b[1]), 0), joined = pcb.tracks.length;
    const colors = h('div', { class: 'ckt-colors', role: 'radiogroup', 'aria-label': 'Board colour' }, Object.entries(MASKS).map(([name, hex]) => h('button', { class: 'ckt-swatch', type: 'button', role: 'radio', 'aria-checked': String(pcb.color === name), title: name[0].toUpperCase() + name.slice(1), 'aria-label': name, style: `background:${hex}`, onclick: () => change('Board colour', (p) => { p.color = name; }) })));
    const pour = h('input', { type: 'checkbox', checked: !!pcb.pour, onchange: () => { const g = session.nets.list.filter((n) => n.kind === 'ground').sort((a, b) => b.pins.length - a.pins.length)[0]; change('Ground fill', (p) => { if (pour.checked && g) p.pour = { net: g.name, layers: ['top', 'bottom'] }; else delete p.pour; }, true); } });
    const bom = partsList(c);
    return h('div', { class: 'ckt-library' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Circuit board')), h('div', { class: 'ckt-controls' },
      h('div', { class: 'ckt-pair' }, field('Width', number(pcb.width, (v) => change('Board width', (p) => { p.width = v; }, true), 10, 400, 0.5)), field('Height', number(pcb.height, (v) => change('Board height', (p) => { p.height = v; }, true), 10, 400, 0.5))),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Colour'), colors),
      h('div', { class: 'ckt-pair' }, field('Signal tracks', number(pcb.rules.signal, (v) => change('Signal track width', (p) => { p.rules.signal = v; }, true), 0.15, 3)), field('Power tracks', number(pcb.rules.power, (v) => change('Power track width', (p) => { p.rules.power = v; }, true), 0.2, 6)), field('Smallest gap', number(pcb.rules.clearance, (v) => change('Smallest gap', (p) => { p.rules.clearance = v; }, true), 0.13, 1.5))),
      h('label', { class: 'ckt-check' }, pour, 'Fill empty space with ground copper'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', title: 'Finds new places for every part that is not fixed, then lays the tracks', onclick: () => session.edit('Arrange the board', (k) => { arrange(k, 3 + Math.floor(Math.random() * 1e6)); route(k); }) }, 'Arrange again'), h('button', { class: 'btn small', type: 'button', onclick: () => session.edit('Lay the tracks', (k) => route(k)) }, 'Lay tracks again')),
      h('p', { class: 'hint' }, `${plural(bom.reduce((s, b) => s + b.count, 0), 'part')}, ${plural(joined, 'track')} (${(length / 1000).toFixed(2)} m) and ${plural(pcb.vias.length, 'via')} on 2 layers.`),
      h('h3', { class: 'ckt-sub' }, 'Have it made'),
      h('p', { class: 'hint' }, `Any board maker takes these files. The parts come to about $${partsCost(c).toFixed(2)}.`),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => download(new Blob([gerberZip(c) as BlobPart], { type: 'application/zip' }), `${safeName(c.name)}-gerber.zip`) }, svgIcon(ICONS.download, 14), 'Gerber files'), h('button', { class: 'btn small', type: 'button', onclick: () => download(new Blob([bomCsv(c)], { type: 'text/csv' }), `${safeName(c.name)}-parts.csv`) }, svgIcon(ICONS.download, 14), 'Parts list'))));
  }

  // ------------------------------------------------------------ what is selected
  function option(p: CircuitPart, key: string): HTMLElement {
    const o = partDef(p.type).options!.find((q) => q.key === key)!, v = optsOf(p)[key], set = (to: string) => { const r = session.edit(`${p.ref} ${o.label.toLowerCase()}`, (c) => { const q = getPart(c, p.ref); Object.assign(q.opts, cleanOptions(q.type, { [key]: to })); const pins = new Set(pinsOf(q).map((n) => n.id)); c.wires = c.wires.filter((w) => [w.a, w.b].every((e) => e.part !== q.ref || pins.has(e.pin))); return true; }); if (!r) { stampProps = ''; render(); } };
    if (o.values && !o.free) return field(o.label, h('select', { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, o.values.map((q) => h('option', { value: q, selected: q === v }, q))));
    const id = `ckt-dl-${p.ref}-${key}`, input = h('input', { type: 'text', value: v, spellcheck: false, ...(o.values ? { list: id } : {}), onchange: () => set(input.value) });
    return field(o.label, h('span', { class: 'ckt-num' }, input, o.unit ? h('span', { class: 'tool-unit' }, o.unit) : null, o.values ? h('datalist', { id }, o.values.map((q) => h('option', { value: q }))) : null));
  }
  function partProps(c: Circuit, p: CircuitPart): HTMLElement[] {
    const def = partDef(p.type), pcb = session.view === 'pcb', live = h('p', { class: 'ckt-live', hidden: true }), pins = pinsOf(p);
    readouts.push(() => { const l = session.running ? session.live(p.ref) : undefined, bits = l ? [l.burnt ? `Damaged: ${l.burnt}` : '', l.volts !== undefined ? `${l.volts.toFixed(2)} V` : '', l.amps !== undefined ? amps(l.amps) : '', l.volts !== undefined && l.amps !== undefined ? `${(Math.abs(l.volts * l.amps) * 1000).toFixed(0)} mW` : '', l.rpm ? `${Math.round(l.rpm)} rpm` : '', l.angle !== undefined ? `${Math.round(l.angle)}°` : '', l.note ?? ''].filter(Boolean) : []; live.hidden = !bits.length; live.textContent = bits.join('   '); live.classList.toggle('bad', !!l?.burnt); });
    const place = c.pcb?.places[p.ref], others = (pin: string) => (session.nets.of.get(`${p.ref}.${pin}`)?.pins ?? []).filter((e) => e.part !== p.ref || e.pin !== pin);
    return [
      h('div', { class: 'panel-head' }, h('h2', {}, def.name), h('button', { class: 'icon-btn', type: 'button', title: 'Turn (R)', 'aria-label': 'Turn', onclick: () => turnSelected(session, pcb, session.look === 'flat') }, svgIcon(ICONS.rotate, 16)), h('button', { class: 'icon-btn', type: 'button', title: 'Delete (Del)', 'aria-label': 'Delete', onclick: () => deleteSelected(session) }, svgIcon(ICONS.trash, 16))),
      h('div', { class: 'ckt-controls' }, live, h('p', { class: 'hint' }, def.summary),
        h('div', { class: 'ckt-pair' }, field('Name in the circuit', h('input', { type: 'text', value: p.ref, spellcheck: false, onchange: (e: Event) => { const to = (e.target as HTMLInputElement).value; if (session.edit(`Rename ${p.ref}`, (k) => { renamePart(k, p.ref, to); return true; })) session.select({ kind: 'parts', refs: [to.trim().replace(/[^\w]+/g, '_') || p.ref] }); else { stampProps = ''; render(); } } })),
          field('What it is for', h('input', { type: 'text', value: p.name ?? '', placeholder: 'Left motor', onchange: (e: Event) => { const to = (e.target as HTMLInputElement).value.trim().slice(0, 80); session.edit(`Label ${p.ref}`, (k) => { const q = getPart(k, p.ref); if (to) q.name = to; else delete q.name; }); } }))),
        ...(def.options ?? []).map((o) => option(p, o.key)),
        pcb && canBeOn(p) ? h('label', { class: 'ckt-check' }, h('input', { type: 'checkbox', checked: !!place?.locked, disabled: !place, onchange: (e: Event) => placeOnPcb(session, [p.ref], `Fix ${p.ref} in place`, (q) => { q.locked = (e.target as HTMLInputElement).checked; }, false) }), 'Keep it here when arranging') : null,
        pcb && canBeOn(p) ? h('label', { class: 'ckt-check' }, h('input', { type: 'checkbox', checked: !c.pcb!.off.includes(p.ref), onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; session.edit(on ? `Put ${p.ref} on the board` : `Take ${p.ref} off the board`, (k) => { const b = k.pcb!; b.off = b.off.filter((r) => r !== p.ref); if (!on) b.off.push(p.ref); if (on) { for (const q of Object.values(b.places)) q.locked ??= false; } arrange(k); route(k); }); } }), 'On this board') : null,
        pins.length ? h('div', { class: 'ckt-pins' }, h('span', { class: 'field-label' }, 'Pins'), h('table', {}, h('tbody', {}, pins.map((q) => { const to = others(q.id), first = to.slice(0, 2).map((e) => `${e.part} ${e.pin}`).join(', '); return h('tr', {}, h('th', { scope: 'row' }, q.id), h('td', { class: to.length ? '' : 'none' }, to.length ? `${first}${to.length > 2 ? ` and ${to.length - 2} more` : ''}` : 'not joined'), h('td', {}, session.wires(p.ref, q.id) ? h('button', { class: 'icon-btn', type: 'button', title: `Take the wires off ${q.id}`, 'aria-label': `Take the wires off ${q.id}`, onclick: () => session.edit(`Take the wires off ${p.ref} ${q.id}`, (k) => disconnect(k, { part: p.ref, pin: q.id })) }, svgIcon(ICONS.close, 13)) : null)); })))) : null),
    ].filter(Boolean) as HTMLElement[];
  }
  function selected(c: Circuit | null): HTMLElement[] {
    const refs = session.parts, w = session.wire;
    if (c && refs.length === 1) return partProps(c, getPart(c, refs[0]));
    if (c && refs.length > 1) return [h('div', { class: 'panel-head' }, h('h2', {}, `${refs.length} parts selected`)), h('div', { class: 'ckt-controls' }, h('p', { class: 'hint' }, refs.join(', ')), h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => turnSelected(session, session.view === 'pcb', session.look === 'flat') }, svgIcon(ICONS.rotate, 14), 'Turn'), h('button', { class: 'btn small danger', type: 'button', onclick: () => deleteSelected(session) }, svgIcon(ICONS.trash, 14), 'Delete')))];
    if (c && w) { const v = h('p', { class: 'ckt-live', hidden: true }), net = session.nets.of.get(`${w.a.part}.${w.a.pin}`) ?? session.nets.of.get(`${w.b.part}.${w.b.pin}`); readouts.push(() => { const q = net ? session.volts(net.name) : null; v.hidden = q === null; v.textContent = q === null ? '' : `${q.toFixed(2)} V`; }); return [h('div', { class: 'panel-head' }, h('h2', {}, 'Wire'), h('button', { class: 'icon-btn', type: 'button', title: 'Delete (Del)', 'aria-label': 'Delete', onclick: () => deleteSelected(session) }, svgIcon(ICONS.trash, 16))), h('div', { class: 'ckt-controls' }, v, h('p', { class: 'hint' }, `From ${w.a.part} ${w.a.pin} to ${w.b.part} ${w.b.pin}.`), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Colour'), h('div', { class: 'ckt-colors', role: 'radiogroup', 'aria-label': 'Wire colour' }, ['#d8342a', '#23262b', ...WIRE_COLORS].map((hex) => h('button', { class: 'ckt-swatch', type: 'button', role: 'radio', 'aria-checked': String(w.color === hex), 'aria-label': hex, style: `background:${hex}`, onclick: () => session.edit('Wire colour', (k) => { k.wires.find((q) => q.id === w.id)!.color = hex; }) })))))]; }
    const n = c?.parts.filter((p) => p.type !== 'breadboard').length ?? 0;
    return [h('div', { class: 'panel-head' }, h('h2', {}, 'Nothing selected')), h('div', { class: 'ckt-controls' }, h('p', { class: 'hint' }, !n ? 'Add a part from the list above to begin.' : session.view === 'pcb' ? 'Drag a part to move it and the tracks follow. Click one to turn it or fix it in place.' : `${plural(n, 'part')} and ${plural(c!.wires.length, 'wire')}. Drag from one pin to another to join them. Click a part to change it.`))];
  }

  function render() {
    const c = session.current, mode = session.running ? 'run' : session.view === 'pcb' && c?.pcb ? 'pcb' : 'parts';
    const now = JSON.stringify([mode, c?.id, mode === 'run' ? c?.parts.map((p) => [p.ref, p.type, p.name]) : mode === 'pcb' ? [c?.pcb, c?.parts.map((p) => [p.type, p.opts])] : '']);
    if (now !== stampTop) { stampTop = now; controls = []; readoutsTop = []; const keep = readouts; readouts = []; top.replaceChildren(mode === 'run' ? around(c!) : mode === 'pcb' ? boardSettings(c!) : library); readoutsTop = readouts; readouts = keep; }
    const at = JSON.stringify([c?.id, session.view, session.selected, session.parts.map((r) => c?.parts.find((p) => p.ref === r)), session.wire, c?.wires.length, c?.parts.length, session.look, session.parts.length === 1 ? [c?.pcb?.places[session.parts[0]], c?.pcb?.off, [...session.nets.list.map((q) => q.pins.length)]] : 0]);
    if (at !== stampProps) { stampProps = at; readouts = []; const scroll = props.scrollTop; props.replaceChildren(...selected(c)); props.scrollTop = scroll; }
    tick();
  }
  let readoutsTop: (() => void)[] = [];
  function tick() { for (const f of readoutsTop) f(); for (const f of readouts) f(); for (const f of controls) f(); }
  return { el, render, tick, focusSearch: () => { search.focus(); search.select(); } };
}

export function deleteSelected(session: CircuitSession) {
  const refs = session.parts, w = session.wire;
  if (w) session.edit('Delete wire', (c) => { c.wires = c.wires.filter((q) => q.id !== w.id); });
  else if (refs.length) session.deleteParts(refs);
  session.select(null);
}
