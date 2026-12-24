/**
 * Looks for daylight in a model built from drawn sides: parts that touch in the
 * drawing and stand apart in the model, and parts that came out in separate
 * pieces. Both are easy to miss in one picture and plain to see when it is turned.
 */
import { visibleBodies } from '../core/doc';
import type { GeometryEngine } from '../core/kernel';
import type { Doc } from '../core/types';
import { partsOf, plainName, sideAxes, spanAlong, type Side, type SideShapes } from './sides';
import { apart, gapOn, jointsOf, outlineOn } from './sides-join';

type Solid = NonNullable<ReturnType<GeometryEngine['worldSolid']>>;
interface Body { id: string; name: string; s: Solid; min: number[]; max: number[] }
const r = (v: number) => Math.round(10 * v) / 10;

/** The bodies that a drawn part was built as: those with its name, else the one that fills its place. */
function bodiesFor(part: string, all: SideShapes, list: Body[]): Body[] {
  const own = plainName(part), words = (n: string) => plainName(n).replace(/_?\d+$/, '');
  const named = list.filter((b) => words(b.name) === own || words(b.name) === own.replace(/_?\d+$/, ''));
  const span = ([0, 1, 2] as const).map((k) => spanAlong(all, k, part));
  const inside = (b: Body) => span.every((s, k) => !s || (Math.min(b.max[k], s.hi) - Math.max(b.min[k], s.lo)) >= 0.8 * (b.max[k] - b.min[k]));
  const fills = (b: Body) => span.reduce((v, s, k) => (s ? v * Math.min(1, Math.max(0, Math.min(b.max[k], s.hi) - Math.max(b.min[k], s.lo)) / Math.max(1e-6, s.hi - s.lo)) : v), 1);
  if (named.length) return named;
  return list.filter((b) => inside(b) && fills(b) > 0.4);
}

/** What stands apart, in words, the widest gap first; nothing when it all holds together. `side`: the one the picture shows best. */
export function gapsInBuild(doc: Doc, engine: GeometryEngine, drawn: { shapes: SideShapes; side: Side } | null): string[] {
  const list: Body[] = visibleBodies(doc).flatMap((id) => { const s = engine.worldSolid(doc, id); if (!s) return []; const b = s.boundingBox(); return [{ id, name: doc.nodes[id].name, s, min: [...b.min], max: [...b.max] }]; });
  try {
    if (!list.length || list.length > 150) return [];
    const size = Math.max(...[0, 1, 2].map((k) => Math.max(...list.map((b) => b.max[k])) - Math.min(...list.map((b) => b.min[k])))), least = Math.max(0.3, 0.0008 * size), most = 0.08 * size;
    const close = (a: Pick<Body, 'min' | 'max'>, b: Pick<Body, 'min' | 'max'>, by: number) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] + by && b.min[k] <= a.max[k] + by);
    const gapOf = (a: Solid, b: Solid) => (a.numTri() * b.numTri() < 4e7 ? a.minGap(b, most) : 0);
    const out: Array<{ d: number; text: string }> = [];
    // a part in pieces that all but touch, or with a piece that nothing holds
    for (const b of list) {
      const pieces = b.s.decompose().map((s) => ({ s, v: s.volume(), box: s.boundingBox() })).sort((p, q) => q.v - p.v);
      try {
        if (pieces.length < 2 || pieces.length > 40) continue;
        const main = pieces[0], loose = pieces.slice(1).flatMap((p) => {
          const box = { min: [...p.box.min], max: [...p.box.max] };
          const d = close(box, { min: [...main.box.min], max: [...main.box.max] }, most) ? gapOf(main.s, p.s) : most;
          const held = list.some((o) => o !== b && close(box, o, 0.1) && gapOf(o.s, p.s) < 0.06);
          return !held || d < 0.012 * size ? [{ d, box }] : [];
        }).sort((p, q) => p.d - q.d);
        if (loose.length) { const m = [0, 1, 2].map((k) => r((loose[0].box.min[k] + loose[0].box.max[k]) / 2)); out.push({ d: loose[0].d, text: `${b.name} (${b.id}) is in ${pieces.length} separate pieces, one near ${JSON.stringify(m)}${loose[0].d < most ? `, ${r(loose[0].d)} mm from the rest` : ''}: make its shapes overlap by 1 mm, or take the stray piece out.` }); }
      } finally { pieces.forEach((p) => p.s.delete()); }
    }
    if (drawn) {
      const { shapes, side } = drawn, whole = Math.max(...[0, 1, 2].map((k) => { const s = spanAlong(shapes, k as 0 | 1 | 2); return s ? s.hi - s.lo : 0; })), at = new Map(partsOf(shapes).map((p) => [p, bodiesFor(p, shapes, list)]));
      const { across, up } = sideAxes(side);
      for (const j of jointsOf(shapes, side, whole)) {
        const A = at.get(j.part) ?? [], B = at.get(j.to) ?? [];
        if (!A.length || !B.length || A.some((a) => B.includes(a))) continue;
        let d = Infinity;
        for (const a of A) for (const b of B) if (d > least) d = Math.min(d, close(a, b, most) ? gapOf(a.s, b.s) : most);
        if (d <= least || bridged(A, B, list, (a, b) => close(a, b, least) && gapOf(a.s, b.s) <= least)) continue;
        const near = gapOn(shapes, side, j.part, j.to), m = near.d > 0 ? near.to : middle(outlineOn(shapes, side, j.part)[0], outlineOn(shapes, side, j.to)[0]);
        out.push({ d, text: `${j.part} and ${j.to} touch in the drawing, but in the model there is a gap of ${d < most ? `${r(d)} mm` : `more than ${r(most)} mm`} between them (near ${'xyz'[across]} ${r(m[0])}, ${'xyz'[up]} ${r(m[1])}): make one reach the other, overlapping by about 1 mm.` });
      }
    }
    return out.sort((p, q) => q.d - p.d).map((o) => o.text);
  } finally { list.forEach((b) => b.s.delete()); }
}

/** Whether small bodies between two others join them, one touching the next: a collar and a sleeve between a tube and what it goes into. */
function bridged(A: Body[], B: Body[], list: Body[], touch: (a: Body, b: Body) => boolean): boolean {
  const box = (L: Body[], k: number): [number, number] => [Math.min(...L.map((b) => b.min[k])), Math.max(...L.map((b) => b.max[k]))];
  const a = [0, 1, 2].map((k) => box(A, k)), b = [0, 1, 2].map((k) => box(B, k)), free = [0, 1, 2].map((k) => Math.max(a[k][0] - b[k][1], b[k][0] - a[k][1])), k = free.indexOf(Math.max(...free));
  if (free[k] <= 0) return false;
  const from = Math.min(a[k][1], b[k][1]), to = Math.max(a[k][0], b[k][0]), small = Math.max(...[...A, ...B].map((o) => o.s.volume()));
  // in the way from one to the other, not beside it: a rail that runs over the gap closes nothing
  const inLine = (o: Body) => [0, 1, 2].every((q) => { const m = (o.min[q] + o.max[q]) / 2; return q === k || (m >= Math.max(a[q][0], b[q][0]) - 0.5 && m <= Math.min(a[q][1], b[q][1]) + 0.5); });
  const left = new Set(list.filter((o) => !A.includes(o) && !B.includes(o) && o.min[k] < to && o.max[k] > from && o.s.volume() < small && inLine(o)));
  let edge = A;
  while (edge.length) {
    if (edge !== A && edge.some((o) => B.some((q) => touch(o, q)))) return true;
    const next = [...left].filter((o) => edge.some((q) => touch(o, q)));
    next.forEach((o) => left.delete(o));
    edge = next;
  }
  return false;
}

/** About where two outlines that cover each other meet. */
function middle(a: Array<[number, number]>, b: Array<[number, number]>): [number, number] {
  const n = apart(a, b);
  return [(n.from[0] + n.to[0]) / 2, (n.from[1] + n.to[1]) / 2];
}
