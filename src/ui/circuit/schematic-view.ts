/** The schematic look: symbols and wires on a grid. Parts are dragged, wires drawn from pin to pin, and while the circuit runs its wires show their voltage. */
import { getPart, netsOf } from '../../circuit/model';
import { partDef, valueOf } from '../../circuit/parts';
import { artTurn, drawing, drawingBox, markSvg, symbolText, type Drawing } from '../../circuit/schematic';
import type { CircuitSession } from '../../circuit/session';
import { bodyBox, pinSpots, symbolArt, symbolGeo } from '../../circuit/symbols';
import type { Circuit, CircuitPart, PinRef } from '../../circuit/types';
import type { Vec2 } from '../../core/types';
import { createSvgView, esc } from './svg-view';
import { amps } from './view3d';

export interface FlatView { el: HTMLElement; show(): void; hide(): void; tick(): void; fit(): void; middle(): Vec2; at(e: MouseEvent): Vec2 | null; key(e: KeyboardEvent): boolean }

/** A wire's colour for its voltage: slate at 0, through amber, to red at 5 V and over. */
export function voltColor(v: number | null): string {
  if (v === null) return '#17805a'; if (v < -0.2) return '#5b4bd6';
  const t = Math.min(1, Math.max(0, v / 5)), stops: [number, number, number][] = [[92, 107, 130], [214, 142, 32], [214, 48, 40]], k = t * 2, i = Math.min(1, Math.floor(k)), f = k - i;
  return `rgb(${stops[i].map((c, j) => Math.round(c + (stops[i + 1][j] - c) * f)).join(' ')})`;
}
/** Parts pressed or switched by clicking on them while the circuit runs. */
export const pressName = (sim: string) => (['button', 'limit', 'encoder'].includes(sim) ? 'pressed' : sim === 'joystick' ? 'sw' : null);

export function createSchematicView(session: CircuitSession, say: (text: string) => void): FlatView {
  const view = createSvgView('ckt-schematic', 'Schematic', [5, 60], () => { view?.el.classList.toggle('far', view.scale() < 9); }), { svg, el } = view;
  svg.setAttribute('class', 'sch');
  svg.innerHTML = '<defs><pattern id="ckt-grid" width="1" height="1" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r=".05"/><circle cx="1" cy="0" r=".05"/><circle cx="0" cy="1" r=".05"/><circle cx="1" cy="1" r=".05"/></pattern></defs><rect class="paper" x="-2000" y="-2000" width="4000" height="4000"/><g class="lines"></g><g class="marks"></g><g class="parts"></g><g class="over"></g>';
  const layer = (c: string) => svg.querySelector<SVGGElement>(`.${c}`)!, lines = layer('lines'), marks = layer('marks'), parts = layer('parts'), over = layer('over');
  let shown: Circuit | null = null, was = '', drag: { from: Vec2; refs: string[]; by: Vec2; moved: boolean; click: string; add: boolean } | null = null, box: { from: Vec2; to: Vec2 } | null = null, wire: { from: PinRef; at: Vec2; went: boolean } | null = null, held: { ref: string; name: string } | null = null, press: Vec2 | null = null;

  const path = (pts: Vec2[]) => `M${pts.map((p) => `${p[0]} ${-p[1]}`).join('L')}`;
  function paintLines(d: Drawing) {
    const chosen = session.wire?.id;
    lines.innerHTML = d.lines.map((l) => { const p = path(l.points), id = l.wire ? ` data-wire="${esc(l.wire)}"` : ''; return `<g data-net="${esc(l.net)}"${id} class="${l.wire && l.wire === chosen ? 'chosen' : ''}"><path class="hit" d="${p}"/><path class="wire" d="${p}"/></g>`; }).join('') + d.dots.map((p) => `<circle class="dot" data-net="${esc(p.net)}" cx="${p.at[0]}" cy="${-p.at[1]}" r=".22"/>`).join('');
    marks.innerHTML = d.marks.map((m) => `<g class="mark ${m.kind}" data-net="${esc(m.net)}">${markSvg(m)}</g>`).join('');
  }
  const partSvg = (p: CircuitPart, on: Set<string>) => {
    const b = bodyBox({ ...p, at: [0, 0] }), wired = shown!.wires, joined = new Set(wired.flatMap((w) => [w.a, w.b]).filter((e) => e.part === p.ref).map((e) => e.pin));
    return `<g class="part${on.has(p.ref) ? ' chosen' : ''}" data-ref="${esc(p.ref)}" transform="translate(${p.at[0]} ${-p.at[1]})"><rect class="grab" x="${b[0] - 0.2}" y="${-b[3] - 0.2}" width="${b[2] - b[0] + 0.4}" height="${b[3] - b[1] + 0.4}" rx=".3"/><g transform="${artTurn(p)}">${symbolArt(p)}</g>${symbolText(p)}` +
      pinSpots({ ...p, at: [0, 0] }).map((q) => `<g class="pin-end${joined.has(q.id) || session.nets.of.get(`${p.ref}.${q.id}`)?.pins.length! > 1 ? '' : ' loose'}" data-pin="${esc(q.id)}"><circle class="hit" cx="${q.at[0]}" cy="${-q.at[1]}" r=".62"/><circle class="pin-dot" cx="${q.at[0]}" cy="${-q.at[1]}" r=".2"/></g>`).join('') + '</g>';
  };
  function paintParts() { const on = new Set(session.parts); parts.innerHTML = shown!.parts.filter((p) => p.type !== 'breadboard').map((p) => partSvg(p, on)).join(''); }
  /** The parts moved by a drag that is not finished, with quick lines. */
  function preview(c: Circuit, refs: string[], by: Vec2) { const moved = { ...c, parts: c.parts.map((p) => (refs.includes(p.ref) ? { ...p, at: [p.at[0] + by[0], p.at[1] + by[1]] as Vec2 } : p)) }; paintLines(drawing(moved, netsOf(moved), { rough: true })); for (const g of parts.children as unknown as SVGGElement[]) { const p = moved.parts.find((q) => q.ref === g.dataset.ref); if (p) g.setAttribute('transform', `translate(${p.at[0]} ${-p.at[1]})`); } }

  function show() {
    const c = session.current, id = c?.id ?? ''; shown = c;
    if (!c) { lines.innerHTML = marks.innerHTML = parts.innerHTML = over.innerHTML = ''; was = ''; return; }
    if (drag?.moved) return;
    paintParts(); paintLines(session.drawing); paintOver();
    if (id !== was) { was = id; view.fit(drawingBox(c)); }
    tick();
  }
  function paintOver(to?: Vec2) {
    let s = '';
    const from = wire?.from ?? session.wiring, start = from && spotOf(from);
    if (start) s += `<circle class="start" cx="${start[0]}" cy="${-start[1]}" r=".34"/>` + (to ? `<path class="draft" d="M${start[0]} ${-start[1]}L${to[0]} ${-to[1]}"/>` : '');
    if (box) s += `<rect class="marquee" x="${Math.min(box.from[0], box.to[0])}" y="${-Math.max(box.from[1], box.to[1])}" width="${Math.abs(box.from[0] - box.to[0])}" height="${Math.abs(box.from[1] - box.to[1])}"/>`;
    over.innerHTML = s;
  }
  const spotOf = (p: PinRef): Vec2 | null => { const part = shown?.parts.find((q) => q.ref === p.part); return part ? pinSpots(part).find((q) => q.id === p.pin)?.at ?? null : null; };
  function under(e: { clientX: number; clientY: number }): { pin?: PinRef; ref?: string; wire?: string; net?: string } {
    const a = view.at(e); let best: PinRef | null = null, d = 0.75;
    for (const p of shown?.parts ?? []) if (p.type !== 'breadboard') for (const q of pinSpots(p)) { const k = Math.hypot(q.at[0] - a[0], q.at[1] - a[1]); if (k < d) { d = k; best = { part: p.ref, pin: q.id }; } }
    if (best) return { pin: best, ref: best.part };
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-ref],[data-net]') as SVGElement | null;
    return t && svg.contains(t) ? { ref: t.dataset.ref, wire: t.dataset.wire, net: t.dataset.net } : {};
  }

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !shown) return; el.focus({ preventScroll: true }); press = [e.clientX, e.clientY];
    const hit = under(e), a = view.at(e), part = hit.ref ? getPart(shown, hit.ref) : null;
    if (session.running && part && !hit.pin) {
      const sim = partDef(part.type).sim, name = pressName(sim);
      if (sim === 'spdt') { session.setControl(part.ref, 'to', session.control(part.ref, 'to', 0) ? 0 : 1); return; }
      if (name) { held = { ref: part.ref, name }; session.setControl(part.ref, name, 1); svg.setPointerCapture(e.pointerId); tick(); return; }
    }
    if (hit.pin) { wire = { from: hit.pin, at: a, went: false }; svg.setPointerCapture(e.pointerId); return; }
    if (part) {
      const had = session.parts, refs = had.includes(part.ref) ? had : [part.ref]; drag = { from: a, refs, by: [0, 0], moved: false, click: part.ref, add: e.shiftKey || e.ctrlKey || e.metaKey }; svg.setPointerCapture(e.pointerId); return;
    }
    if (hit.wire) { session.select({ kind: 'wire', id: hit.wire }); return; }
    if (e.shiftKey) { box = { from: a, to: a }; svg.setPointerCapture(e.pointerId); return; }
    view.pan(e);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!shown || held) return; const a = view.at(e), far = !!press && Math.hypot(e.clientX - press[0], e.clientY - press[1]) > 4;
    if (drag) {
      if (!far && !drag.moved) return; const by: Vec2 = [Math.round(a[0] - drag.from[0]), Math.round(a[1] - drag.from[1])];
      if (!drag.moved || by[0] !== drag.by[0] || by[1] !== drag.by[1]) { drag.moved = true; drag.by = by; preview(shown, drag.refs, by); } return;
    }
    if (box) { box.to = a; paintOver(); return; }
    if (view.panning && press) return;
    const hit = under(e);
    if (wire && far) wire.went = true;
    if (wire?.went || session.wiring) { const at = hit.pin ? spotOf(hit.pin)! : a; paintOver(at); }
    svg.style.cursor = hit.pin ? 'crosshair' : hit.ref ? (session.running && pressName(partDef(getPart(shown, hit.ref).type).sim) ? 'pointer' : 'grab') : hit.wire ? 'pointer' : '';
    view.say(e, hit.pin ? pinText(hit.pin) : hit.ref ? partText(getPart(shown, hit.ref)) : hit.net ? netText(hit.net) : '');
  });
  const up = (e: PointerEvent) => {
    const was = press; press = null; if (held) { session.setControl(held.ref, held.name, 0); held = null; tick(); return; }
    const click = !!was && Math.hypot(e.clientX - was[0], e.clientY - was[1]) <= 4;
    if (e.type === 'pointercancel') { drag = null; box = null; wire = null; show(); return; }
    if (drag) {
      const d = drag; drag = null;
      if (d.moved) { if (d.by[0] || d.by[1]) session.edit(d.refs.length > 1 ? 'Move parts' : `Move ${d.refs[0]}`, (c) => { for (const p of c.parts) if (d.refs.includes(p.ref)) p.at = [p.at[0] + d.by[0], p.at[1] + d.by[1]]; }); if (!session.parts.includes(d.click)) session.select({ kind: 'parts', refs: [d.click] }); show(); return; }
      const had = session.parts; session.select({ kind: 'parts', refs: d.add ? (had.includes(d.click) ? had.filter((r) => r !== d.click) : [...had, d.click]) : [d.click] }); return;
    }
    if (box) { const b = box; box = null; const x = [b.from[0], b.to[0]].sort((p, q) => p - q), y = [b.from[1], b.to[1]].sort((p, q) => p - q); session.select({ kind: 'parts', refs: shown!.parts.filter((p) => p.type !== 'breadboard' && p.at[0] > x[0] && p.at[0] < x[1] && p.at[1] > y[0] && p.at[1] < y[1]).map((p) => p.ref) }); paintOver(); return; }
    if (wire) {
      const w = wire; wire = null; paintOver(); if (!w.went) { session.touchPin(w.from); return; }
      const hit = under(e), to = hit.pin ?? (hit.net ? session.nets.list.find((n) => n.name === hit.net)?.pins.find((p) => p.part !== w.from.part || p.pin !== w.from.pin) : undefined);
      if (to) { session.wiring = w.from; session.touchPin(to); } else say('Let go on a pin or a wire to join it.'); return;
    }
    if (click && !view.panning) {
      const hit = under(e); if (hit.ref || hit.wire) return;
      if (session.wiring && hit.net) { const to = session.nets.list.find((n) => n.name === hit.net)?.pins[0]; if (to) { session.touchPin(to); return; } }
      if (!session.cancelWiring() && !e.shiftKey) session.select(null); paintOver();
    }
  };
  svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);

  const volts = (net: string) => { const v = session.volts(net); return v === null ? '' : `, ${v.toFixed(2)} V`; };
  const pinText = (p: PinRef) => { const n = session.nets.of.get(`${p.part}.${p.pin}`); return `${p.part} ${p.pin}${n && n.pins.length > 1 ? volts(n.name) : ', not joined to anything'}`; };
  const netText = (net: string) => `${net.replace(/_/g, ' ')}${volts(net)}`;
  const partText = (p: CircuitPart) => { const l = session.live(p.ref), v = valueOf(p); return `${p.ref} ${p.name ?? partDef(p.type).name}${v ? `, ${v}` : ''}${l?.amps !== undefined ? `, ${amps(l.amps)}` : ''}${l?.rpm ? `, ${Math.round(l.rpm)} rpm` : ''}${l?.burnt ? '. Damaged' : ''}`; };

  function tick() {
    const on = session.running; el.classList.toggle('live', on); if (!shown) return;
    for (const g of [...lines.children, ...marks.children] as SVGElement[]) { const v = on ? session.volts(g.dataset.net ?? '') : null; g.style.setProperty('--v', on ? voltColor(v) : ''); if (!on) g.style.removeProperty('--v'); }
    for (const g of parts.children as unknown as SVGGElement[]) {
      const ref = g.dataset.ref!, p = shown.parts.find((q) => q.ref === ref); if (!p) continue; const l = on ? session.live(ref) : undefined, kind = symbolGeo(p).kind;
      g.classList.toggle('burnt', !!l?.burnt);
      const lamp = g.querySelector<SVGElement>('.lamp'); if (lamp) { const q = l?.glow?.lens; lamp.style.fill = q ? q.c : 'none'; lamp.style.opacity = String(q ? Math.min(0.75, q.a) : 0); }
      const spin = g.querySelector('.spin'); if (spin) spin.setAttribute('transform', l?.shaft ? `rotate(${((-l.shaft * 180) / Math.PI) % 360})` : '');
      const wave = g.querySelector<SVGElement>('.wave'); if (wave) wave.style.opacity = l?.on || l?.tone ? '1' : '';
      const sim = partDef(p.type).sim; if (kind === 'button') g.querySelector('.press')?.setAttribute('transform', on && session.control(ref, 'pressed', 0) ? 'translate(0 .36)' : ''); if (kind === 'spdt') g.querySelector('.swing')?.setAttribute('transform', (sim === 'spdt' && on && session.control(ref, 'to', 0)) || (sim === 'limit' && on && !session.control(ref, 'pressed', 0)) ? 'scale(1 -1)' : '');
    }
  }
  return { el, show, tick, hide() { session.cancelWiring(); }, fit() { const c = session.current; if (c) view.fit(drawingBox(c)); }, middle: () => view.middle().map(Math.round) as Vec2, at: (e) => view.at(e).map(Math.round) as Vec2, key(e) { if (e.key === 'Escape' && session.wiring) { session.cancelWiring(); paintOver(); return true; } return false; } };
}
