/**
 * How the design's joints move in Run. `planJoints` works out what moves on
 * what, and which of it moves in step: what sits on one shaft, gears, chains
 * and belts, racks and screws, and joints told to follow others. `poseJoints`
 * puts every moving piece where it is when each such set of parts has gone a
 * given way. Where joints close a loop (a crank, a rod and a piston), what
 * nothing drives is moved so that every joint still holds.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Doc } from './types';
import { topLevelOf } from './doc';
import type { LiveJoint, RigidSets } from './joints';
import type { TrainMotion, TurningGroup } from './mechanism';

const DEG = Math.PI / 180, RPM = 60 / (2 * Math.PI);

/** A rigid piece of the design that turns or slides on a joint. */
export interface MovingPiece {
  index: number;
  name: string;
  /** Its joint's id. */
  joint: string;
  /** Top-level bodies. */
  bodies: string[];
  /** The moving piece it moves on, or -1 for what stands still. Pieces come after what they move on. */
  on: number;
  slides: boolean;
  at: Vector3;
  axis: Vector3;
  /** What it moves in step with, and how far it goes (rad or mm) for each unit of that. */
  step: number;
  ratio: number;
  /** Turned this far (rad) from where it is drawn, so its teeth meet the ones that drive it. */
  phase: number;
}

/** Things that move in step: turn one and all turn. */
export interface Step {
  index: number;
  pieces: number[];
  /** Turning groups' trains in it: rad of the train's first group for each unit of the step. */
  trains: { train: number; ratio: number }[];
  /** A joint's own drive, when no motor turns it: about that joint, rad/s or mm/s, and between which places. */
  drive?: { piece: number; mode: 'run' | 'swing' | 'to' | 'keys'; speed: number; lo: number; hi: number; to: number; pedal?: boolean };
}

interface Loop { a: number; b: number; at: Vector3; axis: Vector3; side: Vector3; slides: boolean }

export interface JointPlan {
  pieces: MovingPiece[];
  /** The moving piece each top-level body belongs to. */
  of: Map<string, number>;
  steps: Step[];
  /** Joints that close loops, held by moving what nothing drives. */
  loops: Loop[];
  /** Steps nothing drives that the loops can move. */
  free: number[];
  /** About how big the design is, mm. */
  size: number;
}

/** How fast a piece goes on its joint. */
export interface JointSpeed {
  /** rpm, or mm/s for one that slides. A swinging one: its average. */
  speed: number;
  slides: boolean;
  /** Nothing drives it, a motor or its own drive does, or it is carried round by the joints it is held by. */
  by: 'none' | 'motor' | 'drive' | 'carried';
  mode?: 'run' | 'swing' | 'to' | 'keys' | 'pedal';
}

/** What moves on the joints of a design. */
export function planJoints(doc: Doc, sets: RigidSets, groups: TurningGroup[]): JointPlan {
  const plan: JointPlan = { pieces: [], of: new Map(), steps: [], loops: [], free: [], size: 100 };
  if (!sets.free.length) return plan;
  const setOn = (j: LiveJoint) => (j.on === null ? -1 : sets.of.get(j.on) ?? -1);
  const mover = (j: LiveJoint) => sets.of.get(j.parts[0])!;
  // each set moves by one joint; others it has close loops
  const main = new Map<number, LiveJoint>(), rest: LiveJoint[] = [];
  const under = (s: number, of: number) => { for (let c = s, n = 0; c >= 0 && n < 1000; n++) { if (c === of) return true; const j = main.get(c); if (!j) return false; c = setOn(j); } return false; };
  const driven = (j: LiveJoint) => (j.joint.drive || j.joint.follows ? 0 : 1);
  for (const j of [...sets.free].sort((a, b) => driven(a) - driven(b))) {
    const s = mover(j);
    if (main.has(s) || sets.ground.has(s) || under(setOn(j), s)) rest.push(j); else main.set(s, j);
  }
  const indexOf = new Map<number, number>();
  const bodies = new Map<number, string[]>();
  for (const [id, s] of sets.of) bodies.set(s, [...(bodies.get(s) ?? []), id]);
  const add = (s: number): number => {
    if (indexOf.has(s)) return indexOf.get(s)!;
    const j = main.get(s);
    if (!j) return -1;
    const on = setOn(j) < 0 ? -1 : add(setOn(j)), index = plan.pieces.length;
    indexOf.set(s, index);
    plan.pieces.push({ index, name: j.joint.name, joint: j.joint.id, bodies: bodies.get(s) ?? j.parts, on, slides: j.joint.kind === 'slide', at: j.at, axis: j.axis, step: -1, ratio: 1, phase: 0 });
    for (const id of bodies.get(s) ?? j.parts) plan.of.set(id, index);
    return index;
  };
  for (const s of main.keys()) add(s);

  // ---- what moves in step with what: pieces (p) and trains of turning groups (t)
  const edges = new Map<string, { to: string; r: number }[]>();
  /** `to` goes r for each unit of `from`. */
  const tie = (from: string, to: string, r: number) => {
    if (!r || !Number.isFinite(r) || from === to) return;
    edges.set(from, [...(edges.get(from) ?? []), { to, r }]);
    edges.set(to, [...(edges.get(to) ?? []), { to: from, r: 1 / r }]);
  };
  for (const g of groups) {
    for (const i of new Set(g.bodies.map((b) => plan.of.get(b)))) {
      if (i === undefined) continue;
      const p = plan.pieces[i], along = p.axis.dot(g.axis.dir);
      if (p.slides || Math.abs(along) < 0.999) continue;
      const off = p.at.clone().sub(g.axis.origin);
      if (off.addScaledVector(g.axis.dir, -off.dot(g.axis.dir)).length() > 0.6) continue;
      tie(`t${g.train}`, `p${i}`, Math.sign(along) * g.ratio);
      p.phase = Math.sign(along) * g.phase;
    }
  }
  const node = (id: string): { key: string; r: number } | null => {
    const top = topLevelOf(doc, id), i = plan.of.get(top);
    if (i !== undefined) return { key: `p${i}`, r: 1 };
    const g = groups.find((x) => x.bodies.includes(top));
    return g ? { key: `t${g.train}`, r: g.ratio } : null;
  };
  for (const l of doc.links ?? []) {
    const on = l.parts.map((p) => (doc.nodes[p] ? node(p) : null));
    if (on.some((n) => !n)) continue;
    const r = l.kind === 'rack' || l.kind === 'screw' ? l.ratio / (2 * Math.PI) : l.ratio;
    // a differential shares its turning evenly, going straight
    for (const n of on.slice(1)) tie(on[0]!.key, n!.key, (r * on[0]!.r) / n!.r);
  }
  const byJoint = new Map(plan.pieces.map((p) => [p.joint, p]));
  const live = new Map(sets.free.map((j) => [j.joint.id, j.joint]));
  for (const p of plan.pieces) {
    const f = live.get(p.joint)?.follows, lead = f && byJoint.get(f.joint);
    if (f && lead) tie(`p${lead.index}`, `p${p.index}`, f.ratio);
  }
  const seen = new Set<string>();
  for (const start of [...groups.map((g) => `t${g.train}`), ...plan.pieces.map((p) => `p${p.index}`)]) {
    if (seen.has(start)) continue;
    const s: Step = { index: plan.steps.length, pieces: [], trains: [] };
    const queue: [string, number][] = [[start, 1]];
    seen.add(start);
    while (queue.length) {
      const [key, r] = queue.shift()!, i = Number(key.slice(1));
      if (key[0] === 't') s.trains.push({ train: i, ratio: r });
      else { s.pieces.push(i); plan.pieces[i].step = s.index; plan.pieces[i].ratio = r; }
      for (const e of edges.get(key) ?? []) if (!seen.has(e.to)) { seen.add(e.to); queue.push([e.to, r * e.r]); }
    }
    // trains with nothing on a joint are Run's own business
    if (!s.pieces.length) continue;
    plan.steps.push(s);
    const drives = s.pieces.map((i) => ({ i, j: live.get(plan.pieces[i].joint)! })).filter((x) => x.j.drive);
    const best = drives.find((x) => x.j.drive!.motor) ?? drives.find((x) => x.j.drive!.mode !== 'keys') ?? drives[0];
    if (best) {
      const d = best.j.drive!, slides = plan.pieces[best.i].slides, unit = slides ? 1 : DEG;
      s.drive = { piece: best.i, mode: d.mode, speed: slides ? d.speed : d.speed / RPM, lo: (best.j.range?.[0] ?? -Infinity) * unit, hi: (best.j.range?.[1] ?? Infinity) * unit, to: (d.to ?? 0) * unit };
    }
    // a throttle pedal is down while the engine runs: at once, as Run is slowed down
    const pedal = s.pieces.find((i) => live.get(plan.pieces[i].joint)!.pedal?.does === 'throttle');
    if (!s.drive && pedal !== undefined) {
      const to = pressed(live.get(plan.pieces[pedal].joint)!) * DEG;
      s.drive = { piece: pedal, mode: 'to', speed: to / 0.006, lo: Math.min(0, to), hi: Math.max(0, to), to, pedal: true };
    }
  }

  // ---- loops
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate();
  for (const j of sets.free) { lo.min(j.at); hi.max(j.at); }
  plan.size = Math.max(20, hi.sub(lo).length());
  const at = (s: number) => (s < 0 ? -1 : indexOf.get(s) ?? -1);
  for (const j of rest) {
    const a = at(mover(j)), b = at(setOn(j));
    if (a === b) continue;
    const u = new Vector3(Math.abs(j.axis.x) < 0.9 ? 1 : 0, Math.abs(j.axis.x) < 0.9 ? 0 : 1, 0);
    plan.loops.push({ a, b, at: j.at, axis: j.axis, side: u.cross(j.axis).normalize(), slides: j.joint.kind === 'slide' });
  }
  const chain = new Set<number>();
  for (const l of plan.loops) for (const e of [l.a, l.b]) for (let i = e; i >= 0; i = plan.pieces[i].on) chain.add(plan.pieces[i].step);
  plan.free = [...chain];
  return plan;
}

/** Degrees a pedal goes when it is pressed right down. */
export const pressed = (j: { range?: [number, number]; pedal?: unknown }): number => {
  const [a, b] = j.range ?? [0, 18];
  return Math.abs(a) > Math.abs(b) ? a : b;
};

/** Whether a train of turning groups is moved by a motor on one of its shafts. */
const turning = (t: TrainMotion | undefined) => !!t && !t.byJoint && (t.omega !== 0 || (!!t.servo && t.servo.rate > 0));

/** The train a motor turns a step by, if one does. */
export function leadOf(s: Step, trains: TrainMotion[]): { train: number; ratio: number } | null {
  return s.trains.find((t) => turning(trains[t.train])) ?? null;
}

/** How fast every piece goes, and the trains only a joint's drive turns. */
export function jointSpeeds(m: { joints?: JointPlan; groups: TurningGroup[] }, trains: TrainMotion[], groups: { rpm: number }[]): JointSpeed[] {
  const plan = m.joints;
  if (!plan) return [];
  const rate = plan.steps.map((s) => {
    const lead = leadOf(s, trains);
    if (lead) {
      const t = trains[lead.train], w = t.servo ? t.servo.rate / m.groups[t.servo.group].ratio : t.omega;
      return { w: w / lead.ratio, by: 'motor' as const, mode: t.servo ? (t.servo.sweep ? 'swing' as const : 'to' as const) : 'run' as const };
    }
    if (!s.drive) return { w: 0, by: 'none' as const };
    const w = s.drive.mode === 'keys' ? 0 : s.drive.speed / plan.pieces[s.drive.piece].ratio;
    // jammed gears hold what the joint would turn
    for (const t of s.trains) {
      const mt = trains[t.train];
      if (!mt || mt.servo) continue;
      mt.byJoint = true;
      mt.omega = w * t.ratio;
      m.groups.forEach((g, i) => { if (g.train === t.train) groups[i].rpm = mt.omega * g.ratio * RPM; });
    }
    return { w, by: 'drive' as const, mode: s.drive.pedal ? 'pedal' as const : s.drive.mode };
  });
  const moves = rate.some((r) => r.w);
  return plan.pieces.map((p) => {
    const r = rate[p.step], v = r.w * p.ratio;
    return { speed: p.slides ? v : v * RPM, slides: p.slides, by: r.by === 'none' && moves && plan.free.includes(p.step) && plan.loops.length ? 'carried' : r.by, mode: r.mode };
  });
}

/** Where a pieces' step has gone after a time of its joint's own drive (s). */
export function driveAt(plan: JointPlan, s: Step, time: number): number {
  const d = s.drive!, r = plan.pieces[d.piece].ratio;
  if (d.mode === 'keys') return 0;
  if (d.mode === 'run') return (d.speed * time) / r;
  if (d.mode === 'to') return (Math.sign(d.to) * Math.min(Math.abs(d.to), Math.abs(d.speed) * time)) / r;
  // smoothly from end to end, starting where it is drawn, as in Simulate
  const mid = (d.lo + d.hi) / 2, half = Math.max(1e-6, (d.hi - d.lo) / 2);
  const w = (Math.abs(d.speed) * Math.PI) / (2 * half), from = Math.asin(Math.max(-1, Math.min(1, -mid / half)));
  return (mid + half * Math.sin(w * Math.sign(d.speed) * time + from)) / r;
}

/** Where every piece is, as a move from where it is drawn, for how far each step has gone. */
export function poseJoints(plan: JointPlan, q: ArrayLike<number>, out: Matrix4[] = [], phases = true): Matrix4[] {
  const R = new Matrix4(), turn = new Quaternion(), p = new Vector3(), one = new Vector3(1, 1, 1);
  for (const m of plan.pieces) {
    const by = q[m.step] * m.ratio;
    if (m.slides) R.makeTranslation(m.axis.x * by, m.axis.y * by, m.axis.z * by);
    else {
      turn.setFromAxisAngle(m.axis, by);
      R.compose(p.copy(m.at).applyQuaternion(turn).negate().add(m.at), turn, one);
    }
    const T = (out[m.index] ??= new Matrix4());
    if (m.on >= 0) T.multiplyMatrices(out[m.on], R); else T.copy(R);
  }
  if (phases) for (const m of plan.pieces) if (m.phase) {
    turn.setFromAxisAngle(m.axis, m.phase);
    out[m.index].multiply(R.compose(p.copy(m.at).applyQuaternion(turn).negate().add(m.at), turn, one));
  }
  return out;
}

/** How far each joint that closes a loop is from holding, mm. */
function gaps(plan: JointPlan, T: Matrix4[]): number[] {
  const out: number[] = [], a = new Vector3(), b = new Vector3(), n = new Vector3();
  const of = (i: number, v: Vector3, p: Vector3) => (i < 0 ? v.copy(p) : v.copy(p).applyMatrix4(T[i]));
  const way = (i: number, v: Vector3, d: Vector3) => (i < 0 ? v.copy(d) : v.copy(d).transformDirection(T[i]));
  for (const l of plan.loops) {
    of(l.a, a, l.at).sub(of(l.b, b, l.at));
    if (l.slides) { way(l.b, n, l.axis); a.addScaledVector(n, -a.dot(n)); }
    out.push(a.x, a.y, a.z);
    way(l.a, a, l.axis).sub(way(l.b, b, l.axis)).multiplyScalar(plan.size);
    out.push(a.x, a.y, a.z);
    if (l.slides) { way(l.a, a, l.side).sub(way(l.b, b, l.side)).multiplyScalar(plan.size); out.push(a.x, a.y, a.z); }
  }
  return out;
}

/**
 * Moves the steps nothing drives so every joint that closes a loop holds,
 * from where they were. False when it cannot be put together there: it locks up.
 */
export function closeLoops(plan: JointPlan, q: Float64Array, fixed: (step: number) => boolean): boolean {
  if (!plan.loops.length) return true;
  const free = plan.free.filter((s) => !fixed(s));
  const T: Matrix4[] = [], at = () => gaps(plan, poseJoints(plan, q, T, false));
  const tol = 0.02 + 2e-4 * plan.size, norm = (g: number[]) => Math.sqrt(g.reduce((s, x) => s + x * x, 0));
  let g = at(), e = norm(g), damp = 1e-6;
  // a step of a slide is a millimetre, one of a hinge about as far as it moves things
  const scale = free.map((s) => (plan.pieces[plan.steps[s].pieces[0]].slides ? 1 : 1 / plan.size));
  for (let n = 0; n < 40 && e > 1e-4 * tol && free.length; n++) {
    const J = free.map((s, k) => {
      const h = 1e-3 * scale[k], was = q[s];
      q[s] = was + h;
      const d = at().map((x, i) => (x - g[i]) / 1e-3);
      q[s] = was;
      return d;
    });
    const A = J.map((a) => J.map((b) => a.reduce((s, x, i) => s + x * b[i], 0))), rhs = J.map((a) => -a.reduce((s, x, i) => s + x * g[i], 0));
    const was = free.map((s) => q[s]);
    let better = false;
    for (let t = 0; t < 8 && !better; t++) {
      const dx = solve(A.map((r, i) => r.map((x, j) => (i === j ? x + damp * (1 + x) : x))), rhs);
      if (!dx) { damp *= 10; continue; }
      free.forEach((s, k) => { q[s] = was[k] + dx[k] * scale[k]; });
      const g1 = at(), e1 = norm(g1);
      if (e1 < e) { g = g1; e = e1; damp = Math.max(1e-9, damp / 10); better = true; } else damp *= 10;
    }
    if (!better) { free.forEach((s, k) => { q[s] = was[k]; }); break; }
  }
  return e <= tol;
}

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** What a design moves on its joints, in words: "Rear axle, 770 rpm". */
export function saySpeed(s: JointSpeed): string {
  const v = Math.abs(s.speed), n = (x: number) => (x >= 100 ? Math.round(x).toLocaleString('en') : String(Number(x.toFixed(1))));
  if (s.by === 'carried') return 'moves with them';
  if (s.mode === 'keys') return 'by keys in Simulate';
  if (s.mode === 'pedal') return 'pressed';
  if (s.mode === 'to') return 'goes to its place';
  return s.slides ? `${n(v)} mm/s` : `${n(v)} rpm`;
}
