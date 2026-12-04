/**
 * Round features and connecting parts by them: shafts, bores, holes, tubes
 * and gears, found from the parts the bodies are built from (a motor from the
 * library has a cylinder for its shaft, a gear knows its bore). Connect lines
 * up two of them: a gear slides onto a motor shaft with its bore sized to
 * grip it, a pin goes into a hole, and two gears are set at the distance
 * where their teeth mesh, turned so a tooth meets a gap.
 *
 * Align, below, lines up bodies by their bounding boxes: centred inside one
 * another, sides flush, or one sitting on another.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Doc, PartNode, ShapeParams, Vec3 } from './types';
import { decompose, getNode, setWorldTransform, topLevelOf, worldMatrix } from './doc';
import { CUSTOM_HOLE, holeGeometry } from './holes';

export type FeatureKind = 'shaft' | 'bore' | 'gear';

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
  /** Shafts and bores: the radius. Gears: the pitch radius. */
  radius: number;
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

/** Every round feature in the design, or in one body. */
export function roundFeatures(doc: Doc, body?: string): RoundFeature[] {
  const out: RoundFeature[] = [];
  for (const n of Object.values(doc.nodes)) {
    if (n.kind !== 'part' || !n.visible && !n.parent) continue;
    const top = topLevelOf(doc, n.id);
    if (body && top !== body) continue;
    const m = worldMatrix(doc, n.id);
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
    const r = rel.clone().addScaledVector(d, -t).length();
    let score: number;
    if (f.kind === 'gear') {
      const m = f.gear!.module;
      score = r <= f.radius + 1.5 * m ? 0.35 * m : r - (f.radius + m);
    } else {
      score = Math.abs(r - f.radius);
      // the flat end of a shaft counts as the shaft
      if (f.kind === 'shaft' && r < f.radius) score = Math.min(score, 0.2);
    }
    const out = t < f.t0 ? f.t0 - t : t > f.t1 ? t - f.t1 : 0;
    score += out * 2;
    if (score < bestScore) { bestScore = score; best = f; }
  }
  return best;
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

function isRotor(doc: Doc, id: string): boolean {
  for (let cur = doc.nodes[id]; cur; cur = cur.parent ? doc.nodes[cur.parent] : undefined!) if (cur.rotor) return true;
  return false;
}

export interface ConnectResult {
  message: string;
  /** Something the person may want to check, such as a hole too small for the shaft. */
  warning?: string;
}

/**
 * Moves the body that `mover` belongs to so it connects to `target`. Runs
 * inside an edit (it changes the document).
 */
export function connect(doc: Doc, mover: RoundFeature, target: RoundFeature, fit?: Fit): ConnectResult {
  if (mover.body === target.body) throw new Error('Those are on the same part. Pick a round feature on another part to connect to.');
  if (getNode(doc, mover.body).parent) throw new Error('That part is inside a group. Ungroup it first.');
  const moverName = doc.nodes[mover.body].name, targetName = doc.nodes[target.body].name;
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
  // where along the axis it goes
  let from: number;
  const shaftTip = () => {
    // the free end of a shaft is the one farther from the middle of its part
    const box = bodyCentre(doc, tgt.body);
    const mid = box.clone().sub(to).dot(d);
    return mid < (tgt.t0 + tgt.t1) / 2 ? 'end' : 'start';
  };
  let warning: string | undefined;
  if (tgt.kind === 'shaft' && mov.kind === 'bore') {
    // onto the shaft, flush with its tip
    from = shaftTip() === 'end' ? tgt.t1 - L : tgt.t0;
    if (L > (tgt.t1 - tgt.t0) * 0.8) warning = `${moverName} is about as long as the shaft or longer, so it may run into ${targetName}. Move it along the shaft if it does.`;
  } else if (tgt.kind === 'shaft' && mov.kind === 'shaft') {
    // end to end, at the tip
    from = shaftTip() === 'end' ? tgt.t1 : tgt.t0 - L;
  } else {
    // into the hole or bore, centred along it
    from = (tgt.t0 + tgt.t1) / 2 - L / 2;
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

/** The middle of a body's parts, from their placements (used to tell which end of a shaft is free). */
function bodyCentre(doc: Doc, body: string): Vector3 {
  const pts: Vector3[] = [];
  const walk = (id: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    pts.push(new Vector3().setFromMatrixPosition(worldMatrix(doc, id)));
    if (n.kind !== 'part') n.children.forEach(walk);
  };
  walk(body);
  const c = new Vector3();
  for (const p of pts) c.add(p);
  return c.multiplyScalar(1 / Math.max(1, pts.length));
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
