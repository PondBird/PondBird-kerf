/**
 * What a circuit is as things in a design. Finished as a circuit board, everything soldered on it
 * is one body and the motors, batteries and sensors wired to it are bodies of their own. As built
 * on the bench, each breadboard with what is plugged into it is one body and every other part is
 * another. Nothing here knows about a design: see placed.ts for putting them in one.
 */
import type { ElecPart, ShapeParams, Vec2, Vec3 } from '../core/types';
import { wireEnds } from './bench';
import { BB_TOP } from './breadboard';
import { BOARD_THICK } from './electronics';
import { layOutBench, netsOf, onBench, placeOf } from './model';
import { r2 } from './part-kit';
import { optsOf, partDef, pinsOf, sizeOf, turned } from './parts';
import { canBeOn, footprint, onPcb, padsOf } from './pcb';
import type { Circuit, CircuitPart, Turn } from './types';

export type PlaceAs = 'board' | 'circuit';

export interface BodyPlan {
  /** 'board', or the designator of the breadboard or the part it is. */
  key: string;
  /** The parts of the circuit that are in it. */
  refs: string[];
  name: string;
  /** Where it stands when the circuit is set down as a whole. */
  at: Vec2;
  turn: Turn;
  params: ShapeParams;
  /** The library component that does what it does in a design: something with a shaft that turns. */
  component?: { id: string; options?: Record<string, string> };
}

const SHAFTS = new Set(['motor', 'servo', 'stepper', 'stepper5', 'fan']);
/** What turns something needs a shaft of its own, which the library's motors have. */
export const libraryPart = (p: CircuitPart) => { const d = partDef(p.type); return SHAFTS.has(d.sim) ? d.component?.(optsOf(p)) ?? undefined : undefined; };
export const partTitle = (p: CircuitPart) => p.name ?? `${partDef(p.type).name.replace(/ \(.*\)$/, '')} ${p.ref}`;

const chosen = (p: CircuitPart) => { const o = optsOf(p); return Object.keys(o).length ? { opts: o } : {}; };
const lone = (c: Circuit, p: CircuitPart, at: Vec2, turn: Turn): BodyPlan => ({ key: p.ref, refs: [p.ref], name: partTitle(p), at, turn, params: { circuit: c.id, parts: [{ ref: p.ref, type: p.type, ...chosen(p), at: [0, 0, 0] }] }, ...(libraryPart(p) ? { component: libraryPart(p) } : {}) });

/** The bodies a circuit is made of in a design. */
export function bodyPlans(circuit: Circuit, as: PlaceAs): BodyPlan[] {
  if (as === 'board') {
    const c = circuit, pcb = c.pcb;
    if (!pcb) throw new Error('This circuit has no circuit board yet. Make one first.');
    const nets = netsOf(c), on = onPcb(c).filter((p) => pcb.places[p.ref]), refs: string[] = [], away: CircuitPart[] = [];
    const parts = on.map((p): ElecPart => {
      const f = footprint(c, p, nets), q = pcb.places[p.ref], turn = q.turn ? { turn: q.turn } : {};
      if (f.kind === 'terminal' || f.kind === 'header') {
        away.push(p);
        return { ref: `J-${p.ref}`, type: f.kind === 'terminal' ? 'screw-terminal' : 'pin-header', opts: { pins: String(f.pads.length) }, at: [q.at[0], q.at[1], BOARD_THICK], ...turn };
      }
      refs.push(p.ref);
      return { ref: p.ref, type: p.type, ...chosen(p), at: [q.at[0], q.at[1], f.kind === 'shield' ? -11.4 : BOARD_THICK], ...turn };
    });
    away.push(...c.parts.filter((p) => onBench(p) && p.type !== 'breadboard' && !on.includes(p) && !away.includes(p) && (canBeOn(p) || partDef(p.type).pcb === 'header')));
    const plans: BodyPlan[] = [{ key: 'board', refs, name: `${c.name} board`, at: [0, 0], turn: 0, params: { circuit: c.id, parts, board: { width: pcb.width, height: pcb.height, corner: pcb.corner, color: pcb.color, holes: pcb.holes.map((h) => [r2(h.at[0]), r2(h.at[1]), h.d] as Vec3) } } }];
    // the rest in rows behind it
    let x = -pcb.width / 2, y = pcb.height / 2 + 18, deep = 0;
    for (const p of away) {
      const [w, d] = sizeOf(p);
      if (x > -pcb.width / 2 && x + w > Math.max(140, pcb.width) - pcb.width / 2) { x = -pcb.width / 2; y += deep + 14; deep = 0; }
      plans.push(lone(c, p, [r2(x + w / 2), r2(y + d / 2)], 0));
      x += w + 14; deep = Math.max(deep, d);
    }
    return plans;
  }
  const c = benched(circuit), plans: BodyPlan[] = [];
  for (const p of c.parts) {
    if (!onBench(p) || p.plug) continue;
    const q = placeOf(c, p);
    if (p.type !== 'breadboard') { plans.push(lone(c, p, q.at, q.turn)); continue; }
    const back = ((360 - q.turn) % 360) as Turn, held = c.parts.filter((x) => x.plug?.board === p.ref);
    const parts: ElecPart[] = [{ ref: p.ref, type: p.type, ...chosen(p), at: [0, 0, 0] }, ...held.map((x): ElecPart => {
      const at = placeOf(c, x), v = turned([at.at[0] - q.at[0], at.at[1] - q.at[1]], back), t = ((at.turn + back) % 360) as Turn;
      return { ref: x.ref, type: x.type, ...chosen(x), at: [r2(v[0]), r2(v[1]), BB_TOP], ...(t ? { turn: t } : {}) };
    })];
    plans.push({ key: p.ref, refs: [p.ref, ...held.map((x) => x.ref)], name: c.parts.filter((x) => x.type === 'breadboard').length > 1 ? `${c.name} breadboard ${p.ref}` : `${c.name} breadboard`, at: q.at, turn: q.turn, params: { circuit: c.id, parts } });
  }
  return plans;
}
/** The circuit with a place on the bench for every part. */
function benched(c: Circuit): Circuit {
  if (c.parts.every((p) => !onBench(p) || p.plug || p.bench)) return c;
  const copy = structuredClone(c); layOutBench(copy); return copy;
}

/** A wire's end on a body, in that body's own frame, and the pin of the part it goes to. */
export interface LeadEnd { key: string; at: Vec3; ref: string; pin: string }
export interface Lead { id: string; color: string; a: LeadEnd; b: LeadEnd }

/** The wires between the bodies of a circuit and across each of them. */
export function leadsOf(circuit: Circuit, as: PlaceAs, plans = bodyPlans(circuit, as)): Lead[] {
  const keyOf = new Map(plans.flatMap((p) => p.refs.map((r) => [r, p] as const)));
  if (as === 'circuit') {
    const c = benched(circuit);
    const local = (e: { ref: string; at: Vec3 }, pin: string, ref: string): LeadEnd | null => {
      const p = keyOf.get(e.ref);
      if (!p) return null;
      const v = turned([e.at[0] - p.at[0], e.at[1] - p.at[1]], ((360 - p.turn) % 360) as Turn);
      return { key: p.key, at: [r2(v[0]), r2(v[1]), e.at[2]], ref, pin };
    };
    return wireEnds(c).flatMap(({ wire, a, b }) => { const x = local(a, wire.a.pin, wire.a.part), y = local(b, wire.b.pin, wire.b.part); return x && y ? [{ id: wire.id, color: wire.color ?? '#35a853', a: x, b: y }] : []; });
  }
  // from the board's connector to each pin of the part it is for
  const c = circuit, nets = netsOf(c), pads = padsOf(c, nets), out: Lead[] = [];
  const color = (ref: string, pin: string) => c.wires.find((w) => (w.a.part === ref && w.a.pin === pin) || (w.b.part === ref && w.b.pin === pin))?.color ?? { ground: '#23262b', power: '#d8342a', signal: '#35a853' }[nets.of.get(`${ref}.${pin}`)?.kind ?? 'signal'];
  for (const plan of plans) {
    if (plan.key === 'board') continue;
    const p = c.parts.find((q) => q.ref === plan.key)!, tops = new Map(pinsOf(p).map((q) => [q.id, q.at]));
    for (const [pin, at] of tops) {
      const net = nets.of.get(`${p.ref}.${pin}`); if (!net || net.pins.length < 2) continue;
      const own = pads.find((q) => q.ref === p.ref && q.pin === pin), near = own ?? pads.find((q) => q.net === net.name);
      if (!near) continue;
      const place = c.pcb!.places[near.ref], out1 = own ? turned([0, own.d > 2 ? -4 : 0], place.turn) : [0, 0];
      out.push({ id: `${p.ref}.${pin}`, color: color(p.ref, pin), a: { key: 'board', at: [r2(near.at[0] + out1[0]), r2(near.at[1] + out1[1]), own ? (own.d > 2 ? 5 : 10) : BOARD_THICK + 0.4], ref: p.ref, pin }, b: { key: p.ref, at: [at[0], at[1], 3], ref: p.ref, pin } });
    }
  }
  return out;
}
