/** The board layout: copper on both sides, pads, printed names and what is not joined yet. Parts are dragged about and the tracks laid again. */
import { silkLines } from '../../circuit/gerber';
import { boardOutline } from '../../circuit/outline';
import { airwires, checkPcb, footprint, padsOf, route, type PcbIssue } from '../../circuit/pcb';
import { partDef } from '../../circuit/parts';
import type { CircuitSession } from '../../circuit/session';
import type { Circuit, Turn } from '../../circuit/types';
import type { Vec2 } from '../../core/types';
import type { FlatView } from './schematic-view';
import { createSvgView, esc } from './svg-view';

const STEP = 0.635;
export interface PcbView extends FlatView { sides: { top: boolean; bottom: boolean; names: boolean } }

const issueMemo = new WeakMap<Circuit, PcbIssue[]>();
/** The board's rule check, worked out once for each version of the circuit. */
export const issuesOf = (c: Circuit): PcbIssue[] => issueMemo.get(c) ?? issueMemo.set(c, checkPcb(c)).get(c)!;

/** Moves a part on the board and lays the tracks again round it. */
export function placeOnPcb(session: CircuitSession, refs: string[], label: string, fn: (at: { at: Vec2; turn: Turn; locked?: boolean }, ref: string) => void, again = true) {
  session.edit(label, (c) => { for (const r of refs) if (c.pcb?.places[r]) fn(c.pcb.places[r], r); if (again && c.pcb) route(c); });
}

export function createPcbView(session: CircuitSession, say: (text: string) => void): PcbView {
  const view = createSvgView('ckt-layout', 'Circuit board layout', [2, 90], () => {}), { svg, el } = view, sides = { top: true, bottom: true, names: true };
  svg.setAttribute('class', 'pcb'); svg.innerHTML = '<rect class="desk" x="-3000" y="-3000" width="6000" height="6000"/><g class="art"></g><g class="hits"></g><g class="over"></g>';
  const art = svg.querySelector<SVGGElement>('.art')!, hits = svg.querySelector<SVGGElement>('.hits')!, over = svg.querySelector<SVGGElement>('.over')!;
  let shown: Circuit | null = null, was = '', drag: { ref: string; refs: string[]; from: Vec2; by: Vec2; moved: boolean; add: boolean } | null = null, press: Vec2 | null = null, look = '';
  const poly = (pts: Vec2[], close = false) => `M${pts.map((p) => `${p[0].toFixed(3)} ${(-p[1]).toFixed(3)}`).join('L')}${close ? 'Z' : ''}`;

  function paint(c: Circuit) {
    const pcb = c.pcb!, pads = padsOf(c), gap = pcb.rules.clearance, edge = poly(boardOutline(pcb, 0, 8), true); let s = `<path class="board" d="${edge}"/>`;
    for (const side of ['bottom', 'top'] as const) {
      if (!sides[side]) continue; let g = '';
      if (pcb.pour?.layers.includes(side)) {
        const net = pcb.pour.net, id = `pour-${side}`, cut = pcb.tracks.filter((t) => t.layer === side && t.net !== net).map((t) => `<path d="${poly(t.points)}" stroke-width="${t.width + gap * 2}"/>`).join('') + pads.map((p) => `<circle cx="${p.at[0]}" cy="${-p.at[1]}" r="${p.d / 2 + gap}"/>`).join('') + pcb.vias.filter((v) => v.net !== net).map((v) => `<circle cx="${v.at[0]}" cy="${-v.at[1]}" r="${v.d / 2 + gap}"/>`).join('') + pcb.holes.map((q) => `<circle cx="${q.at[0]}" cy="${-q.at[1]}" r="${q.d / 2 + 0.5}"/>`).join('');
        g += `<mask id="${id}"><path d="${poly(boardOutline(pcb, 0.5, 8), true)}" fill="#fff"/><g class="cut">${cut}</g></mask><path class="pour" mask="url(#${id})" d="${edge}"/>` + pads.filter((p) => p.net === net).map((p) => { const r = p.d / 2 + gap + 0.2; return `<path class="spoke" d="M${p.at[0] - r} ${-p.at[1]}h${2 * r}M${p.at[0]} ${-p.at[1] - r}v${2 * r}"/>`; }).join('');
      }
      g += pcb.tracks.filter((t) => t.layer === side).map((t) => `<path class="track" data-net="${esc(t.net)}" d="${poly(t.points)}" stroke-width="${t.width}"/>`).join('');
      s += `<g class="side ${side}">${g}</g>`;
    }
    if (sides.names) s += `<g class="silk">${silkLines(c).map((q) => `<path d="${q.lines.filter((l) => l.length > 1).map((l) => poly(l)).join('')}" stroke-width="${q.width}"/>`).join('')}</g>`;
    s += pads.map((p) => `<g class="pad" data-net="${esc(p.net)}">${p.square ? `<rect x="${p.at[0] - p.d / 2}" y="${-p.at[1] - p.d / 2}" width="${p.d}" height="${p.d}"/>` : `<circle cx="${p.at[0]}" cy="${-p.at[1]}" r="${p.d / 2}"/>`}<circle class="drill" cx="${p.at[0]}" cy="${-p.at[1]}" r="${p.drill / 2}"/></g>`).join('');
    s += pcb.vias.map((v) => `<circle class="via" cx="${v.at[0]}" cy="${-v.at[1]}" r="${v.d / 2}"/><circle class="drill" cx="${v.at[0]}" cy="${-v.at[1]}" r="${v.drill / 2}"/>`).join('') + pcb.holes.map((q) => `<circle class="screw" cx="${q.at[0]}" cy="${-q.at[1]}" r="${q.d / 2}"/>`).join('');
    art.innerHTML = s;
  }
  function paintHits(c: Circuit) {
    const on = new Set(session.parts), nets = session.nets;
    hits.innerHTML = c.parts.filter((p) => c.pcb!.places[p.ref] && !c.pcb!.off.includes(p.ref)).map((p) => { const at = c.pcb!.places[p.ref], [x0, y0, x1, y1] = footprint(c, p, nets).outline; return `<g class="${on.has(p.ref) ? 'chosen' : ''}${at.locked ? ' locked' : ''}" data-ref="${esc(p.ref)}" transform="translate(${at.at[0]} ${-at.at[1]}) rotate(${-at.turn})"><rect x="${x0}" y="${-y1}" width="${x1 - x0}" height="${y1 - y0}" rx=".4"/></g>`; }).join('');
    over.innerHTML = airwires(c, nets).map((a) => `<path class="air" d="M${a.a[0]} ${-a.a[1]}L${a.b[0]} ${-a.b[1]}"/>`).join('') + issuesOf(c).filter((i) => i.at && i.kind !== 'open').map((i) => `<circle class="${i.serious ? 'bad' : 'warn'}" cx="${i.at![0]}" cy="${-i.at![1]}" r="1.8"/>`).join('');
  }
  function show() {
    const c = session.current; if (!c?.pcb) { shown = c; art.innerHTML = hits.innerHTML = over.innerHTML = ''; was = ''; return; }
    if (drag?.moved) return; const how = JSON.stringify(sides);
    if (c !== shown || how !== look) { shown = c; look = how; paint(c); }
    paintHits(c); if (was !== c.id) { was = c.id; fit(); }
  }
  const fit = () => { const p = session.current?.pcb; if (p) view.fit([-p.width / 2 - 4, -p.height / 2 - 4, p.width / 2 + 4, p.height / 2 + 4]); };
  const refAt = (e: PointerEvent) => (document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-ref]') as SVGElement | null)?.dataset.ref;

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !shown?.pcb) return; el.focus({ preventScroll: true }); press = [e.clientX, e.clientY]; const ref = refAt(e);
    if (!ref) { view.pan(e); return; }
    const had = session.parts; drag = { ref, refs: had.includes(ref) ? had : [ref], from: view.at(e), by: [0, 0], moved: false, add: e.shiftKey || e.ctrlKey || e.metaKey }; svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!shown?.pcb || (view.panning && press)) return;
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - press![0], e.clientY - press![1]) < 4) return; const a = view.at(e), places = shown.pcb.places; drag.moved = true;
      drag.by = [Math.round((a[0] - drag.from[0]) / STEP) * STEP, Math.round((a[1] - drag.from[1]) / STEP) * STEP]; const moved = { ...shown, pcb: { ...shown.pcb, tracks: [], vias: [], places: { ...places, ...Object.fromEntries(drag.refs.filter((r) => places[r]).map((r) => [r, { ...places[r], at: [places[r].at[0] + drag!.by[0], places[r].at[1] + drag!.by[1]] as Vec2 }])) } } };
      art.classList.add('moving'); paintHits(moved); return;
    }
    const ref = refAt(e), t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-net]') as SVGElement | null, p = ref && shown.parts.find((q) => q.ref === ref); svg.style.cursor = ref ? 'grab' : '';
    const a = view.at(e), pad = padsOf(shown, session.nets).find((q) => Math.hypot(q.at[0] - a[0], q.at[1] - a[1]) < q.d / 2);
    view.say(e, pad ? `${pad.ref} ${pad.pin}${pad.net ? `, ${pad.net.replace(/_/g, ' ')}` : ''}` : p ? `${p.ref} ${p.name ?? partDef(p.type).name}` : t?.dataset.net ? t.dataset.net.replace(/_/g, ' ') : '');
  });
  const up = (e: PointerEvent) => {
    const from = press; press = null; art.classList.remove('moving');
    if (drag) {
      const d = drag; drag = null; if (e.type === 'pointercancel') { show(); return; }
      if (d.moved) { if (d.by[0] || d.by[1]) placeOnPcb(session, d.refs, `Move ${d.refs.join(', ')} on the board`, (q) => { q.at = [q.at[0] + d.by[0], q.at[1] + d.by[1]]; }); session.select({ kind: 'parts', refs: d.refs }); show(); const bad = session.current && issuesOf(session.current).find((i) => i.serious && i.refs?.some((r) => d.refs.includes(r))); if (bad) say(bad.text); return; }
      const had = session.parts; session.select({ kind: 'parts', refs: d.add ? (had.includes(d.ref) ? had.filter((r) => r !== d.ref) : [...had, d.ref]) : [d.ref] }); return;
    }
    if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) <= 4) session.select(null);
  };
  svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
  return { el, sides, show, tick() {}, hide() {}, fit, middle: () => view.middle(), at: () => null, key: () => false };
}
