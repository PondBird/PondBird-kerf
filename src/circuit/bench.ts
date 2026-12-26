/** Where a circuit's wires end on the bench: the tops of pins and the holes of breadboards. */
import type { Vec2, Vec3 } from '../core/types';
import { BB_TOP, holeAt } from './breadboard';
import { holesUsed, onBench, placeOf, wireHoles } from './model';
import { optsOf, partDef, pinsOf, turned } from './parts';
import type { Circuit, CircuitPart, CircuitWire, Solid } from './types';

/** Height of the top of whatever a pin comes up through, where a wire goes on. */
export function pinTop(part: CircuitPart, at: Vec2, solids: Solid[]): number {
  const def = partDef(part.type);
  if (def.plugs && !def.runs) return 1;
  let top = 0.8;
  for (const s of solids) {
    if (s.k === 't' || s.k === 's') continue;
    const e = 0.35, flat = s.k === 'c' && s.ax, w = s.k === 'b' ? s.s![0] : flat === 'x' ? 0 : s.d!, d = s.k === 'b' ? s.s![1] : flat === 'y' ? 0 : s.d!;
    const x0 = flat === 'x' ? Math.min(s.at[0], s.at[0] + s.h!) : s.at[0] - w / 2, x1 = flat === 'x' ? Math.max(s.at[0], s.at[0] + s.h!) : s.at[0] + w / 2, y0 = flat === 'y' ? Math.min(s.at[1], s.at[1] + s.h!) : s.at[1] - d / 2, y1 = flat === 'y' ? Math.max(s.at[1], s.at[1] + s.h!) : s.at[1] + d / 2;
    if (at[0] < x0 - e || at[0] > x1 + e || at[1] < y0 - e || at[1] > y1 + e) continue;
    top = Math.max(top, s.k === 'b' ? s.at[2] + s.s![2] : flat ? s.at[2] : s.at[2] + s.h!);
  }
  return top;
}

/** One end of a wire: the part it goes on (a breadboard for a hole of one) and the point, mm on the bench. */
export interface BenchEnd { ref: string; at: Vec3 }
/** Both ends of every wire of a circuit laid out on the bench. */
export function wireEnds(c: Circuit): { wire: CircuitWire; a: BenchEnd; b: BenchEnd }[] {
  const holes = wireHoles(c), solids = new Map<string, Solid[]>(), taken = new Map<string, Set<string>>();
  const put = (p: CircuitPart, at: Vec2, z: number): Vec3 => { const q = placeOf(c, p), v = turned(at, q.turn); return [q.at[0] + v[0], q.at[1] + v[1], z]; };
  const end = (id: string, side: 'a' | 'b', e: { part: string; pin: string }): BenchEnd | null => {
    const via = holes.get(`${id}.${side}`), [ref, pin] = via ? [via.slice(0, via.indexOf('.')), via.slice(via.indexOf('.') + 1)] : [e.part, e.pin], p = c.parts.find((q) => q.ref === ref);
    if (!p || !onBench(p)) return null;
    if (p.type === 'breadboard') {
      if (!taken.has(ref)) taken.set(ref, new Set(c.parts.filter((x) => x.plug?.board === ref).flatMap((x) => Object.values(holesUsed(c, x)))));
      const h = holeAt(optsOf(p).size, pin);
      return h && { ref, at: put(p, h, BB_TOP) };
    }
    const q = pinsOf(p).find((x) => x.id === pin);
    if (!q) return null;
    if (!solids.has(ref)) solids.set(ref, partDef(p.type).solids(optsOf(p)));
    return { ref, at: put(p, q.at, p.plug ? BB_TOP + 0.2 : pinTop(p, q.at, solids.get(ref)!)) };
  };
  return c.wires.flatMap((wire) => { const a = end(wire.id, 'a', wire.a), b = end(wire.id, 'b', wire.b); return a && b ? [{ wire, a, b }] : []; });
}
