/**
 * Round features and connecting parts by them: shafts, bores, holes, tubes,
 * gears, the rounded ends of bars and slots cut for a pin to slide in, found
 * from the parts the bodies are built from (a motor from the library has a
 * cylinder for its shaft, a gear knows its bore). Connect lines up two of
 * them: a gear slides onto a motor shaft with its bore sized to grip it, a pin
 * goes into a hole or a slot, a pin goes through the end of a bar (joined to
 * it, or in a hole cut so the bar turns on it), and two gears are set at the
 * distance where their teeth mesh, turned so a tooth meets a gap.
 *
 * Align, below, lines up bodies by their bounding boxes: centred inside one
 * another, sides flush, or one sitting on another.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Doc, DocNode, PartNode, ShapeParams, Vec3 } from './types';
import { addPart, combine, cutInto, decompose, getNode, localMatrix, patternInstances, setWorldTransform, topLevelOf, worldMatrix } from './doc';
import { CUSTOM_HOLE, holeGeometry } from './holes';

/**
 * shaft: a pin, axle or motor shaft. bore: a round hole. gear: a gear's teeth.
 * end: the rounded end of a solid bar (a slot shape), where a pin can go through.
 * slot: a long hole (a slot shape cut away) that a pin slides along.
 */
export type FeatureKind = 'shaft' | 'bore' | 'gear' | 'end' | 'slot';

export interface RoundFeature {
  /** The part the feature belongs to, and the top-level body that moves with it. */
  node: string;
  body: string;
  kind: FeatureKind;
  /** The axis, in world space: a point on it, and its direction (the part's own +Z). */
  origin: Vec3;
  dir: Vec3;
  /** Where it starts and ends along the axis, measured from `origin`. */
  t0: number;
  t1: number;
  /** Shafts and bores: the radius. Gears: the pitch radius. Ends and slots: half the width. */
  radius: number;
  /** Slots: the straight middle a pin slides along, from origin − dir·half to origin + dir·half (world). */
  slide?: { dir: Vec3; half: number };
  /** The setting that sizes a bore, so Connect can make it fit a shaft. */
  resize?: keyof ShapeParams;
  gear?: { module: number; teeth: number };
  label: string;
}

const fmt = (v: number) => String(Math.round(v * 100) / 100);
const v3 = (v: Vector3): Vec3 => [v.x, v.y, v.z];
const V = (v: Vec3) => new Vector3(v[0], v[1], v[2]);

/** True when a part is cut away from something (an odd number of times), so its outside is a hole's wall. */
function isCutter(doc: Doc, id: string): boolean {
  let odd = false;
  let cur = doc.nodes[id];
  while (cur?.parent) {
    const p = doc.nodes[cur.parent];
    if (p?.kind === 'combine' && p.op === 'subtract' && p.children.indexOf(cur.id) > 0) odd = !odd;
    cur = p;
  }
  return odd;
}

/**
 * Where a part really is: a mirror image is on the other side of its plane from
 * the part it is drawn from. Null inside an inlay, a skin cut to the shape of
 * the part it lies on: that part's holes are not its own.
 */
function placeOf(doc: Doc, id: string): Matrix4 | null {
  let m = new Matrix4(), mirrored = false;
  for (let n = doc.nodes[id] as DocNode | undefined; n; n = n.parent ? doc.nodes[n.parent] : undefined) {
    if (n.kind === 'combine' && n.tidy) return null;
    if (n.kind === 'pattern' && n.pattern.type === 'mirror' && n.pattern.alone) { m = m.premultiply(patternInstances(n.pattern)[0]); mirrored = true; }
    m.premultiply(localMatrix(n));
  }
  return mirrored ? m : worldMatrix(doc, id);
}

/** Every round feature in the design, or in one body. */
export function roundFeatures(doc: Doc, body?: string): RoundFeature[] {
  const out: RoundFeature[] = [];
  for (const n of Object.values(doc.nodes)) {
    if (n.kind !== 'part' || !n.visible && !n.parent) continue;
    const top = topLevelOf(doc, n.id);
    if (body && top !== body) continue;
    const m = placeOf(doc, n.id);
    if (!m) continue;
    const origin = new Vector3().setFromMatrixPosition(m);
    const dir = new Vector3(0, 0, 1).transformDirection(m).normalize();
    const base = { node: n.id, body: top, origin: v3(origin), dir: v3(dir) };
    const cut = isCutter(doc, n.id);
    const p = n.params;
    const name = doc.nodes[top]?.name ?? n.name;
    const add = (f: Omit<RoundFeature, 'node' | 'body' | 'origin' | 'dir'>) => out.push({ ...base, ...f });
    switch (n.shape) {
      case 'cylinder': {
        const h = p.height!;
        add(cut
          ? { kind: 'bore', t0: -h / 2, t1: h / 2, radius: p.diameter! / 2, resize: 'diameter', label: `Ø${fmt(p.diameter!)} mm hole in ${name}` }
          : { kind: 'shaft', t0: -h / 2, t1: h / 2, radius: p.diameter! / 2, resize: 'diameter', label: `Ø${fmt(p.diameter!)} mm ${/shaft|axle|pin/i.test(n.name) || n.rotor ? 'shaft' : 'cylinder'} of ${name}` });
        break;
      }
      case 'tube': {
        const h = p.height!;
        if (!cut) add({ kind: 'shaft', t0: -h / 2, t1: h / 2, radius: p.outer_diameter! / 2, label: `Ø${fmt(p.outer_diameter!)} mm outside of ${name}` });
        add({ kind: 'bore', t0: -h / 2, t1: h / 2, radius: p.inner_diameter! / 2, resize: 'inner_diameter', label: `Ø${fmt(p.inner_diameter!)} mm bore of ${name}` });
        break;
      }
      case 'hole': {
        let d: number;
        try { d = holeGeometry(p.size, p.fit, 'none', p.diameter).diameter; } catch { continue; }
        add({ kind: 'bore', t0: -p.depth! / 2, t1: p.depth! / 2, radius: d / 2, resize: 'diameter', label: `Ø${fmt(d)} mm ${p.size === CUSTOM_HOLE ? '' : `${p.size} `}hole in ${name}` });
        break;
      }
      case 'slot': {
        const h = p.height!, w = p.width!, half = Math.max(0, (p.length! - w) / 2);
        const along = new Vector3(1, 0, 0).transformDirection(m).normalize();
        if (cut) {
          add({ kind: 'slot', t0: -h / 2, t1: h / 2, radius: w / 2, resize: 'width', slide: { dir: v3(along), half }, label: `${fmt(w)} mm slot in ${name}` });
        } else {
          for (const sgn of [-1, 1]) {
            out.push({
              ...base, origin: v3(origin.clone().addScaledVector(along, sgn * half)),
              kind: 'end', t0: -h / 2, t1: h / 2, radius: w / 2, label: `${sgn < 0 ? 'left' : 'right'} end of ${name}`,
            });
          }
        }
        break;
      }
      case 'gear': {
        if (cut) break;
        const t = p.thickness!;
        add({ kind: 'gear', t0: -t / 2, t1: t / 2, radius: (p.module! * p.teeth!) / 2, gear: { module: p.module!, teeth: p.teeth! }, resize: 'bore_diameter', label: `${p.teeth}-tooth gear ${name}` });
        if ((p.bore_diameter ?? 0) > 0) add({ kind: 'bore', t0: -t / 2, t1: t / 2, radius: p.bore_diameter! / 2, resize: 'bore_diameter', label: `Ø${fmt(p.bore_diameter!)} mm bore of ${name}` });
        break;
      }
    }
  }
  return out;
}

/**
 * The feature of a body nearest a point clicked on it: the hole or shaft whose
 * surface the point is on, or the gear when its side or teeth are clicked.
 */
export function featureAt(features: RoundFeature[], body: string, point: Vec3): RoundFeature | null {
  let best: RoundFeature | null = null;
  let bestScore = Infinity;
  const P = V(point);
  for (const f of features) {
    if (f.body !== body) continue;
    const o = V(f.origin), d = V(f.dir);
    const rel = P.clone().sub(o);
    const t = rel.dot(d);
    const r = radialDistance(f, P);
    // level with it along its axis (a drilled hole pokes a little past the faces it goes through)
    const level = t >= Math.min(f.t0, f.t1) - 0.6 && t <= Math.max(f.t0, f.t1) + 0.6;
    let score: number;
    if (f.kind === 'gear') {
      const m = f.gear!.module;
      score = r <= f.radius + 1.5 * m ? 0.35 * m : r - (f.radius + m);
    } else if (f.kind === 'end') {
      // anywhere on the rounded end of a bar
      score = r <= f.radius ? 0.3 : r - f.radius + 0.3;
    } else {
      score = Math.abs(r - f.radius);
      // the flat end of a shaft counts as the shaft
      if (f.kind === 'shaft' && r < f.radius) score = Math.min(score, 0.2);
      // a small hole is hard to hit on its wall: the face just round it counts too
      if ((f.kind === 'bore' || f.kind === 'slot') && level && r > f.radius) score = Math.max(0, score - Math.max(0.6, Math.min(1.5, 0.6 * f.radius)));
    }
    const out = t < f.t0 ? f.t0 - t : t > f.t1 ? t - f.t1 : 0;
    score += out * 2;
    if (score < bestScore) { bestScore = score; best = f; }
  }
  return best;
}

/** How far a point is from a feature's axis, or for a slot from the line down its middle. */
export function radialDistance(f: RoundFeature, P: Vector3): number {
  const d = V(f.dir).normalize();
  let o = V(f.origin);
  if (f.slide) {
    const s = V(f.slide.dir).normalize();
    const along = Math.max(-f.slide.half, Math.min(f.slide.half, P.clone().sub(o).dot(s)));
    o = o.addScaledVector(s, along);
  }
  const rel = P.clone().sub(o);
  return rel.addScaledVector(d, -rel.dot(d)).length();
}

/** Signed angle from a to b about axis n (all unit, a and b at right angles to n). */
function angleAbout(a: Vector3, b: Vector3, n: Vector3): number {
  return Math.atan2(new Vector3().crossVectors(a, b).dot(n), a.dot(b));
}

/** Wraps an angle into [−period/2, period/2). */
function wrap(a: number, period: number): number {
  return a - period * Math.floor(a / period + 0.5);
}

/** Moves a top-level body by a world-space transform applied after its own. */
function moveBody(doc: Doc, body: string, by: Matrix4) {
  const t = decompose(by.clone().multiply(worldMatrix(doc, body)));
  const r = (x: number) => Math.round(x * 1e4) / 1e4;
  setWorldTransform(doc, body, t.position.map(r) as Vec3, t.rotation.map((x) => Math.round(x * 1e3) / 1e3) as Vec3);
}

/**
 * How a shaft fits its bore: `grip` makes them the same size (they turn
 * together, as a gear pressed on a motor shaft does), `free` leaves a gap so
 * the part turns on the shaft or slides in the hole, `keep` changes no sizes.
 */
export type Fit = 'grip' | 'free' | 'keep';

/** The gap for a part that turns freely: enough for 3D-printed parts, generous for machined ones. */
export const FREE_GAP = 0.3;

/** A part of a library component keeps the sizes from its datasheet. */
function canResize(doc: Doc, f: RoundFeature): boolean {
  if (!f.resize) return false;
  const top = doc.nodes[f.body];
  return !top?.component && !top?.hardware && doc.nodes[f.node]?.kind === 'part';
}

export function isRotor(doc: Doc, id: string): boolean {
  for (let cur = doc.nodes[id]; cur; cur = cur.parent ? doc.nodes[cur.parent] : undefined!) if (cur.rotor) return true;
  return false;
}

/** Something that measures a part's box in a given frame: the geometry engine. */
export interface BoxSource {
  boxIn(doc: Doc, id: string, toFrame: Matrix4): Box | null;
}

/**
 * The room along a shaft or bore's axis, measured from its origin: the stretches of a
 * shaft that stand clear of the rest of its body (a motor's shaft starts inside the
 * motor), and whether a bore is closed at its start or end (a blind hole).
 */
export interface AxisRoom {
  clear: Array<[number, number]>;
  closed0: boolean;
  closed1: boolean;
  /** The stretch of a bore inside its body: a hole cut a little longer than the plate is as long as the plate. */
  span: [number, number];
}

/** Where the rest of a feature's body lies along its axis, from the parts' boxes measured along the axis. */
export function axisRoom(doc: Doc, f: RoundFeature, boxes?: BoxSource): AxisRoom {
  const room: AxisRoom = { clear: [[f.t0, f.t1]], closed0: false, closed1: false, span: [f.t0, f.t1] };
  if (!boxes || !doc.nodes[f.node]) return room;
  const toFrame = worldMatrix(doc, f.node).invert();
  // a part blocks the axis where its box goes right round it, not where it only reaches the side
  const m = Math.max(0.01, Math.min(0.5, 0.25 * f.radius));
  const spans: Array<[number, number]> = [];
  const walk = (id: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    if (n.kind !== 'part') { n.children.forEach(walk); return; }
    if (id === f.node || isCutter(doc, id)) return;
    const b = boxes.boxIn(doc, id, toFrame);
    if (b && b.min[0] < -m && b.max[0] > m && b.min[1] < -m && b.max[1] > m) spans.push([b.min[2], b.max[2]]);
  };
  walk(f.body);
  if (f.kind === 'shaft') {
    let clear = room.clear;
    for (const [a, b] of spans) {
      clear = clear.flatMap(([c0, c1]): Array<[number, number]> => (b <= c0 + 1e-3 || a >= c1 - 1e-3 ? [[c0, c1]]
        : ([[c0, Math.min(c1, a)], [Math.max(c0, b), c1]] as Array<[number, number]>).filter(([x, y]) => y - x > 0.05)));
    }
    if (clear.length) room.clear = clear;
  } else {
    const past = 0.2;
    const over = spans.filter(([a, b]) => a < f.t1 && b > f.t0);
    if (isCutter(doc, f.node) && over.length) {
      const lo = Math.max(f.t0, Math.min(...over.map(([a]) => a))), hi = Math.min(f.t1, Math.max(...over.map(([, b]) => b)));
      if (hi - lo > 0.05) room.span = [lo, hi];
    }
    room.closed0 = spans.some(([a, b]) => a < f.t0 - past && b > f.t0 - past);
    room.closed1 = spans.some(([a, b]) => a < f.t1 + past && b > f.t1 + past);
  }
  return room;
}

/**
 * How far to slide a bore along a shaft, both measured along the same axis as they are
 * now, so it sits on a bare stretch of the shaft (outside the rest of the shaft's body)
 * and the shaft does not go through the closed end of a blind hole. As near where it is
 * as that allows, then flush with the nearer end of the room when it is close to one.
 * `fits` is false when no bare stretch is long enough: then the bore goes against the
 * body and sticks out past the shaft's free end.
 */
export function boreSlide(S: [number, number], clear: Array<[number, number]>, B: [number, number], closed0 = false, closed1 = false): { u: number; fits: boolean } {
  const [S0, S1] = S, [B0, B1] = B;
  const options: Array<{ lo: number; hi: number; fits: boolean }> = [];
  for (const [c0, c1] of clear) {
    const lo = c0 - B0, hi = c1 - B1;
    if (lo <= hi + 1e-9) {
      // a blind hole: the shaft stops at its closed end
      const lo2 = closed1 ? Math.max(lo, S1 - B1) : lo;
      const hi2 = closed0 ? Math.min(hi, S0 - B0) : hi;
      options.push(lo2 <= hi2 + 1e-9 ? { lo: lo2, hi: hi2, fits: true } : { lo, hi, fits: true });
      continue;
    }
    const lowBlocked = c0 > S0 + 0.01, highBlocked = c1 < S1 - 0.01;
    if (lowBlocked && !highBlocked) options.push({ lo, hi: lo, fits: false });
    else if (highBlocked && !lowBlocked) options.push({ lo: hi, hi, fits: false });
    // a short pin goes all the way into a longer bore
    else if (!lowBlocked && !highBlocked) options.push({ lo: hi, hi: lo, fits: true });
    else options.push({ lo: (lo + hi) / 2, hi: (lo + hi) / 2, fits: false });
  }
  let best = options[0], at = Math.max(best.lo, Math.min(best.hi, 0));
  for (const o of options.slice(1)) {
    const v = Math.max(o.lo, Math.min(o.hi, 0));
    if (Math.abs(v) < Math.abs(at) - 1e-9) { best = o; at = v; }
  }
  // close to an end of the room: up to its own length, or a third of the room, at least 2 mm
  const snap = Math.max(2, Math.min(B1 - B0, (best.hi - best.lo) / 3));
  const toLo = at - best.lo, toHi = best.hi - at;
  if (Math.min(toLo, toHi) <= snap) at = toLo <= toHi ? best.lo : best.hi;
  return { u: at, fits: best.fits };
}

export interface ConnectResult {
  message: string;
  /** Something the person may want to check, such as a hole too small for the shaft. */
  warning?: string;
  /** The moved body afterwards, when Connect joined it to the other or cut a hole in it (it has a new id). */
  body?: string;
}

/**
 * Moves the mover's body so its feature's axis lies on the target's, turned as
 * little as possible, then slides it along the axis to where `place` says its
 * extent should start. Positions along the axis are measured from `at`, a point
 * on the target's axis; `from` is the point on the mover's axis that goes there.
 * `place` gets where the mover's extent starts now and how long it is.
 */
function lineUp(doc: Doc, mov: RoundFeature, tgt: RoundFeature, place: (start: number, length: number) => number, at = V(tgt.origin), from = V(mov.origin)): { start: number; length: number } {
  const d = V(tgt.dir).normalize();
  const md = V(mov.dir).normalize();
  const flip = md.dot(d) < 0;
  const q = new Quaternion().setFromUnitVectors(md, flip ? d.clone().negate() : d);
  const rot = new Matrix4().makeTranslation(from.x, from.y, from.z)
    .multiply(new Matrix4().makeRotationFromQuaternion(q))
    .multiply(new Matrix4().makeTranslation(-from.x, -from.y, -from.z));
  const [m0, m1] = flip ? [-mov.t1, -mov.t0] : [mov.t0, mov.t1];
  const s0 = from.clone().sub(at).dot(d);
  const start = place(s0 + m0, m1 - m0);
  const radial = at.clone().sub(from);
  radial.addScaledVector(d, -radial.dot(d));
  const shift = radial.addScaledVector(d, start - (s0 + m0));
  moveBody(doc, mov.body, new Matrix4().makeTranslation(shift.x, shift.y, shift.z).multiply(rot));
  return { start, length: m1 - m0 };
}

/** A frame whose +Z points along `dir`, at `at`, as a position and rotation. */
function frameAlong(at: Vector3, dir: Vector3): { position: Vec3; rotation: Vec3 } {
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), dir.clone().normalize());
  return decompose(new Matrix4().compose(at, q, new Vector3(1, 1, 1)));
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Where a pin goes along a bar it passes through: through all of it, sticking out on the side it is on. */
function throughBar(start: number, L: number, b0: number, b1: number): number {
  if (start <= b0 + 1e-6 && start + L >= b1 - 1e-6) return start;
  if (L < b1 - b0) return (b0 + b1) / 2 - L / 2;
  return start + L / 2 <= (b0 + b1) / 2 ? b1 - L : b0;
}

/** Where a bar goes along the pin it sits on: where it is if it is on the pin, else flush with the nearer end. */
function onPin(start: number, L: number, p0: number, p1: number): number {
  if (start >= p0 - 1e-6 && start + L <= p1 + 1e-6) return start;
  if (L > p1 - p0) return (p0 + p1) / 2 - L / 2;
  const mid = start + L / 2;
  return Math.abs(mid - p1) < Math.abs(mid - p0) ? p1 - L : p0;
}

/**
 * A pin through the rounded end of a bar. Gripped, they are joined into one
 * part; turning freely, a hole is cut through the end with a gap round the pin,
 * so the bar turns on it; with sizes kept, the pin is only moved there.
 */
function pinThroughEnd(doc: Doc, mover: RoundFeature, target: RoundFeature, fit: Fit | undefined): ConnectResult {
  const end = mover.kind === 'end' ? mover : target;
  const pin = end === mover ? target : mover;
  if (pin.kind !== 'shaft' || end.kind !== 'end') {
    throw new Error('The rounded end of a bar takes a pin: pick a cylinder (a pin or a shaft) and the end of the bar.');
  }
  const barName = doc.nodes[end.body].name, pinName = doc.nodes[pin.body].name;
  const sd = pin.radius * 2, bw = end.radius * 2;
  const how = fit ?? 'grip';
  if (how === 'free' && sd + FREE_GAP >= bw - 0.2) {
    throw new Error(`The pin (Ø${fmt(sd)} mm) is about as wide as ${barName} (${fmt(bw)} mm), so there is no room for a hole round it. Use a thinner pin or a wider bar.`);
  }
  const d = V(target.dir).normalize();
  const placed = lineUp(doc, mover, target, (start, L) => (mover === pin ? throughBar(start, L, target.t0, target.t1) : onPin(start, L, target.t0, target.t1)));
  // the middle of the bar along the axis, now that they line up
  const barMid = end === target
    ? V(end.origin).addScaledVector(d, (end.t0 + end.t1) / 2)
    : V(pin.origin).addScaledVector(d, placed.start + placed.length / 2);
  let warning: string | undefined;
  if (sd > bw) warning = `The pin (Ø${fmt(sd)} mm) is wider than ${barName} (${fmt(bw)} mm), so it sticks out of the sides.`;
  if (how === 'keep') {
    return { message: `${pinName} goes through the ${end.label}. It is not joined to it: in Run it stays in place in ${barName}.`, warning };
  }
  if (how === 'grip') {
    const id = combine(doc, 'union', end.body, [pin.body], `${barName} and ${pinName}`);
    return { message: `${pinName} goes through the ${end.label}. They are joined into one part, ${doc.nodes[id].name}, so they move together.`, warning, body: id };
  }
  const D = sd + FREE_GAP;
  const thick = end.t1 - end.t0;
  const hole = addPart(doc, { shape: 'hole', name: 'Pin hole', params: { size: CUSTOM_HOLE, fit: 'normal', head: 'none', diameter: r4(D), depth: r4(thick + 1) } });
  const f = frameAlong(barMid, d);
  setWorldTransform(doc, hole, f.position.map(r4) as Vec3, f.rotation);
  const bar = cutInto(doc, end.body, [hole]);
  const wall = (bw - D) / 2;
  if (wall < 0.8) warning = `That leaves only ${fmt(wall)} mm of ${barName} round the hole, which may break. Use a wider bar or a thinner pin.`;
  return {
    message: `${pinName} goes through the ${end.label}, in a Ø${fmt(D)} mm hole cut so ${barName} turns freely on it (${fmt(FREE_GAP)} mm gap).`,
    warning, body: end === mover ? bar : undefined,
  };
}

/** A pin in a slot: on the line down its middle, at the point nearest where it is, so it can slide along it. */
function pinInSlot(doc: Doc, mover: RoundFeature, target: RoundFeature, fit: Fit | undefined): ConnectResult {
  const slot = mover.kind === 'slot' ? mover : target;
  const pin = slot === mover ? target : mover;
  if (pin.kind !== 'shaft' || slot.kind !== 'slot' || !slot.slide) throw new Error('A slot takes a pin: pick a cylinder (a pin or a shaft) and the slot.');
  const pinName = doc.nodes[pin.body].name;
  const sd = pin.radius * 2, w = slot.radius * 2;
  const how = fit ?? 'free';
  const want = how === 'grip' ? sd + 0.05 : how === 'free' ? sd + FREE_GAP : w;
  const node = doc.nodes[slot.node] as PartNode;
  let warning: string | undefined;
  // size the slot first: a wider slot has its rounded ends' centres closer together
  let resized = false;
  if (how !== 'keep' && Math.abs(w - want) > 0.005) {
    if (!canResize(doc, slot)) warning = `The slot is ${fmt(w)} mm wide and the pin ${fmt(sd)} mm, and the slot belongs to a component, so it was not resized.`;
    else if (want >= (node.params.length ?? 0)) warning = `The slot is too short to widen to ${fmt(want)} mm. Make it longer first.`;
    else resized = true;
  } else if (w < sd - 0.005) {
    warning = `The pin (Ø${fmt(sd)} mm) is wider than the slot (${fmt(w)} mm), so it will not go in. Choose a fit to size them.`;
  }
  const half = Math.max(0, slot.slide.half - (resized ? (want - w) / 2 : 0));
  const s = V(slot.slide.dir).normalize(), so = V(slot.origin);
  const pd = V(pin.dir).normalize();
  const pinMid = V(pin.origin).addScaledVector(pd, (pin.t0 + pin.t1) / 2);
  const along = Math.max(-half, Math.min(half, pinMid.clone().sub(so).dot(s)));
  const onLine = so.clone().addScaledVector(s, along);
  if (mover === pin) {
    lineUp(doc, pin, slot, (start, L) => (start <= slot.t0 + 1e-6 && start + L >= slot.t1 - 1e-6 ? start : throughBar(start, L, slot.t0, slot.t1)), onLine);
  } else {
    lineUp(doc, slot, pin, (start, L) => onPin(start, L, pin.t0, pin.t1), V(pin.origin), onLine);
  }
  let message = `${pinName} is in the ${slot.label}. It can slide ${fmt(2 * half)} mm along it.`;
  if (resized) {
    node.params = { ...node.params, width: r4(want) };
    message += ` The slot went from ${fmt(w)} to ${fmt(want)} mm wide ${how === 'grip' ? 'for a snug fit' : `so it slides freely (${fmt(FREE_GAP)} mm gap)`}.`;
  }
  return { message, warning };
}

/**
 * Moves the body that `mover` belongs to so it connects to `target`. Runs
 * inside an edit (it changes the document). A part going onto a shaft goes to
 * the nearer end of the shaft's bare stretch, never into the body the shaft
 * comes out of; `boxes` (the geometry engine) measures where that body is.
 */
export function connect(doc: Doc, mover: RoundFeature, target: RoundFeature, fit?: Fit, boxes?: BoxSource): ConnectResult {
  if (mover.body === target.body) throw new Error('Those are on the same part. Pick a round feature on another part to connect to.');
  if (getNode(doc, mover.body).parent) throw new Error('That part is inside a group. Ungroup it first.');
  const moverName = doc.nodes[mover.body].name, targetName = doc.nodes[target.body].name;
  // the end of a bar that already has a hole there: the pin goes in the hole
  const holeAt = (f: RoundFeature) => (f.kind !== 'end' ? f : roundFeatures(doc, f.body).find((b) => b.kind === 'bore'
    && Math.abs(V(b.dir).normalize().dot(V(f.dir).normalize())) > 0.999 && radialDistance(b, V(f.origin)) < Math.max(0.5, 0.5 * f.radius)) ?? f);
  mover = holeAt(mover);
  target = holeAt(target);
  if (mover.kind === 'end' || target.kind === 'end') return pinThroughEnd(doc, mover, target, fit);
  if (mover.kind === 'slot' || target.kind === 'slot') return pinInSlot(doc, mover, target, fit);
  const d = V(target.dir).normalize();
  const md = V(mover.dir).normalize();

  // ---- two gears: side by side, teeth in mesh
  if (mover.kind === 'gear' && target.kind === 'gear') {
    const g1 = target.gear!, g2 = mover.gear!;
    if (Math.abs(g1.module - g2.module) > 1e-6) {
      throw new Error(`These gears have different modules (${fmt(g1.module)} and ${fmt(g2.module)}), so their teeth cannot mesh. Give them the same module.`);
    }
    const a = (g1.module * (g1.teeth + g2.teeth)) / 2;
    const c1 = V(target.origin).addScaledVector(d, (target.t0 + target.t1) / 2);
    const c2 = V(mover.origin).addScaledVector(md, (mover.t0 + mover.t1) / 2);
    // keep the gear on the side it is already on
    let u = c2.clone().sub(c1);
    u.addScaledVector(d, -u.dot(d));
    if (u.length() < 1e-6) u = new Vector3(1, 0, 0).transformDirection(worldMatrix(doc, target.node));
    u.addScaledVector(d, -u.dot(d)).normalize();
    const align = new Quaternion().setFromUnitVectors(md, md.dot(d) >= 0 ? d : d.clone().negate());
    // where tooth 0 of each gear points
    const x1 = new Vector3(1, 0, 0).transformDirection(worldMatrix(doc, target.node));
    const x2 = new Vector3(1, 0, 0).transformDirection(worldMatrix(doc, mover.node)).applyQuaternion(align);
    // a tooth of one gear meets a gap of the other: z1·β1 + z2·β2 = π (β: from the nearest tooth to the line of centres)
    const b1 = wrap(angleAbout(x1, u, d), (2 * Math.PI) / g1.teeth);
    const b2 = wrap((Math.PI - g1.teeth * b1) / g2.teeth, (2 * Math.PI) / g2.teeth);
    const tooth = u.clone().negate().applyAxisAngle(d, -b2);
    const spin = new Quaternion().setFromAxisAngle(d, angleAbout(x2, tooth, d));
    const q = spin.multiply(align);
    const to = c1.clone().addScaledVector(u, a);
    const by = new Matrix4().makeTranslation(to.x, to.y, to.z)
      .multiply(new Matrix4().makeRotationFromQuaternion(q))
      .multiply(new Matrix4().makeTranslation(-c2.x, -c2.y, -c2.z));
    moveBody(doc, mover.body, by);
    return { message: `${moverName} now meshes with ${targetName}: centres ${fmt(a)} mm apart, a ${g1.teeth}:${g2.teeth} pair.` };
  }

  // a gear clicked on its teeth goes onto a shaft by its bore (which Connect sizes); a shaft into a gear, by the gear's bore
  const asBore = (f: RoundFeature): RoundFeature =>
    f.kind === 'gear' ? { ...f, kind: 'bore', radius: (Number((doc.nodes[f.node] as PartNode).params.bore_diameter) || 0) / 2, resize: 'bore_diameter' } : f;
  const mov = asBore(mover);
  const tgt = asBore(target);

  // ---- line the axes up, turning the mover as little as possible
  const flip = md.dot(d) < 0;
  const q = new Quaternion().setFromUnitVectors(md, flip ? d.clone().negate() : d);
  const mo = V(mov.origin);
  const rot = new Matrix4().makeTranslation(mo.x, mo.y, mo.z)
    .multiply(new Matrix4().makeRotationFromQuaternion(q))
    .multiply(new Matrix4().makeTranslation(-mo.x, -mo.y, -mo.z));
  // the mover's extent along the target's axis, from its own origin
  const [m0, m1] = flip ? [-mov.t1, -mov.t0] : [mov.t0, mov.t1];
  const L = m1 - m0;
  const to = V(tgt.origin);
  const s0 = mo.clone().sub(to).dot(d);
  // where along the axis it goes, measured from the target's origin
  const at = s0 + m0;
  let from = (tgt.t0 + tgt.t1) / 2 - L / 2;
  let warning: string | undefined;
  if (mov.kind === 'shaft' || tgt.kind === 'shaft') {
    // the room round each axis, with the mover's put on the target's axis as it lies now
    const rt = axisRoom(doc, tgt, boxes);
    const rm = axisRoom(doc, mov, boxes);
    const onAxis = ([a, b]: [number, number]): [number, number] => (flip ? [s0 - b, s0 - a] : [s0 + a, s0 + b]);
    const mClosed0 = flip ? rm.closed1 : rm.closed0, mClosed1 = flip ? rm.closed0 : rm.closed1;
    if (tgt.kind === 'shaft' && mov.kind === 'bore') {
      // onto the shaft: on its bare stretch, at the end nearer where it is
      const r = boreSlide([tgt.t0, tgt.t1], rt.clear, onAxis(rm.span), mClosed0, mClosed1);
      from = at + r.u;
      if (!r.fits) warning = `${moverName} is longer than the bare part of the shaft, so it sticks out past the end. Use a thinner part or a longer shaft if that is not what you want.`;
    } else if (tgt.kind === 'bore' && mov.kind === 'shaft') {
      // the shaft into the hole from the side it is on: the bore slides along the shaft by u, so the shaft moves by −u
      const r = boreSlide([at, at + L], rm.clear.map(onAxis), rt.span, rt.closed0, rt.closed1);
      from = at - r.u;
      if (!r.fits) warning = `The hole in ${targetName} is longer than the bare part of the shaft, so the shaft does not go all the way in.`;
    } else if (tgt.kind === 'shaft' && mov.kind === 'shaft') {
      // end to end, at the free end nearer the mover
      const free = [tgt.t0, tgt.t1].filter((t) => rt.clear.some(([c0, c1]) => Math.abs(c0 - t) < 1e-3 || Math.abs(c1 - t) < 1e-3));
      const ends = free.length ? free : [tgt.t0, tgt.t1];
      const mid = at + L / 2;
      const end = ends.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
      from = end === tgt.t1 ? tgt.t1 : tgt.t0 - L;
    }
  }
  const radial = to.clone().sub(mo);
  radial.addScaledVector(d, -radial.dot(d));
  const slide = from - (s0 + m0);
  const shift = radial.addScaledVector(d, slide);
  const by = new Matrix4().makeTranslation(shift.x, shift.y, shift.z).multiply(rot);
  moveBody(doc, mover.body, by);

  // ---- make the fit
  let message = mov.kind === 'shaft' && tgt.kind === 'bore' ? `${moverName} is in the ${target.label}.` : `${moverName} is on the ${target.label}.`;
  const shaft = tgt.kind === 'shaft' ? tgt : mov.kind === 'shaft' ? mov : null;
  const bore = tgt.kind === 'bore' ? tgt : mov.kind === 'bore' ? mov : null;
  if (shaft && bore) {
    // onto a shaft, or a motor's output shaft into anything: they turn together. A pin in a hole turns freely.
    const how = fit ?? (tgt.kind === 'shaft' || isRotor(doc, shaft.node) ? 'grip' : 'free');
    const gap = how === 'grip' ? 0 : FREE_GAP;
    const sd = shaft.radius * 2, bd = bore.radius * 2;
    const ok = Math.abs(bd - (sd + gap)) <= 0.005;
    const fitText = how === 'grip' ? 'so it grips the shaft' : `so it turns freely (${fmt(gap)} mm gap)`;
    if (how === 'keep' || ok) {
      const g = bd - sd;
      if (g < -0.005) warning = `The shaft is ${fmt(-g)} mm wider than the hole, so it will not go in. Choose a fit to size them.`;
      else message += g < 0.02 ? ' A snug fit.' : ` ${fmt(g)} mm of clearance.`;
    } else if (canResize(doc, bore)) {
      const node = doc.nodes[bore.node] as PartNode;
      const want = sd + gap;
      if (node.shape === 'hole') node.params = { ...node.params, size: CUSTOM_HOLE, head: 'none', diameter: want };
      else node.params = { ...node.params, [bore.resize!]: want };
      message += bd > 0 ? ` The bore went from ${fmt(bd)} to ${fmt(want)} mm ${fitText}.` : ` It has a ${fmt(want)} mm bore ${fitText}.`;
    } else if (canResize(doc, shaft) && bd - gap > 0) {
      const node = doc.nodes[shaft.node] as PartNode;
      const want = bd - gap;
      node.params = { ...node.params, [shaft.resize!]: want };
      message += ` The shaft went from ${fmt(sd)} to ${fmt(want)} mm ${fitText}, since the bore belongs to a component.`;
    } else {
      warning = `The bore is ${fmt(bd)} mm and the shaft ${fmt(sd)} mm, and neither can be resized here (they belong to components).`;
    }
  }
  return { message, warning };
}

// ---------------------------------------------------------------------------
// Align by bounding boxes
// ---------------------------------------------------------------------------

export interface Box {
  min: Vec3;
  max: Vec3;
}

/**
 * Where to put a body along one axis, against a reference body:
 * min/max line up those sides, centre the middles, after/before put it just
 * past the reference's far or near side (on top, or underneath, along Z).
 */
export type AlignHow = 'min' | 'centre' | 'max' | 'after' | 'before';

/** How far a body has to move along an axis (0, 1, 2) to line up as asked. */
export function alignShift(moving: Box, ref: Box, axis: number, how: AlignHow): number {
  const mid = (b: Box) => (b.min[axis] + b.max[axis]) / 2;
  switch (how) {
    case 'min': return ref.min[axis] - moving.min[axis];
    case 'max': return ref.max[axis] - moving.max[axis];
    case 'centre': return mid(ref) - mid(moving);
    case 'after': return ref.max[axis] - moving.min[axis];
    case 'before': return ref.min[axis] - moving.max[axis];
  }
}

/** Moves top-level bodies to line them up with a reference; runs inside an edit. */
export function alignBodies(doc: Doc, boxes: Map<string, Box>, ref: string, ids: string[], moves: Array<{ axis: number; how: AlignHow }>): number {
  const r = boxes.get(ref);
  if (!r) throw new Error('The reference body has no shape to line up with.');
  let moved = 0;
  for (const id of ids) {
    if (id === ref) continue;
    const b = boxes.get(id);
    if (!b) continue;
    const delta: Vec3 = [0, 0, 0];
    for (const m of moves) delta[m.axis] += alignShift(b, r, m.axis, m.how);
    if (Math.hypot(...delta) < 1e-9) continue;
    const n = getNode(doc, id);
    const round = (x: number) => Math.round(x * 1e4) / 1e4;
    if (n.parent) {
      const w = worldMatrix(doc, id);
      const t = decompose(new Matrix4().makeTranslation(delta[0], delta[1], delta[2]).multiply(w));
      setWorldTransform(doc, id, t.position.map(round) as Vec3);
    } else {
      n.position = n.position.map((v, i) => round(v + delta[i])) as Vec3;
    }
    moved++;
  }
  return moved;
}
