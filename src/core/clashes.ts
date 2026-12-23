/**
 * Whether a machine could really be put together: parts that pass through each
 * other as drawn or as they move, sprockets and wheels on the wrong size of
 * shaft or on none, engines with nothing to bolt to, or that would drive it
 * backwards. Said in words, so whoever drew it can put it right.
 */
import type { Manifold } from 'manifold-3d';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Doc, Vec3 } from './types';
import { CHAINS } from './chain';
import { boltsOf, componentInfo, engineAt, getComponent, sprocketOf, type ComponentDef, type FitSpec } from './components';
import { descendants, worldMatrix } from './doc';
import { roundFeatures } from './features';
import { liveJoints, rigidSets, type LiveJoint } from './joints';
import { kernel, toMat4, type GeometryEngine } from './kernel';
import { getMaterial } from './materials';

export interface Clash { a: string; b: string; /** mm³ */ volume: number; /** Middle and size of where they overlap. */ at: Vec3; size: Vec3; /** Only when it moves: how. */ when?: string; text: string }
export interface BuildReport { clashes: Clash[]; problems: string[]; /** Ran out of time before every pair was looked at. */ cut: boolean }

const n1 = (v: number) => String(Math.round(v * 10) / 10);
interface Body { id: string; s: Manifold; min: Vec3; max: Vec3; volume: number; set: number; metal: boolean; def: ComponentDef | null }

/** Checks bodies against each other. `skins`: details laid on others, which sink into them on purpose. */
export function checkBuild(doc: Doc, engine: GeometryEngine, ids: string[], o: { skins?: Set<string>; ms?: number } = {}): BuildReport {
  const until = performance.now() + (o.ms ?? 3000);
  const live = liveJoints(doc), sets = rigidSets(doc, live);
  const name = (id: string) => doc.nodes[id]?.name ?? id;
  const bodies: Body[] = [];
  const problems: string[] = [], clashes: Clash[] = [];
  let cut = false, chains = 0;
  for (const id of [...new Set(ids)]) {
    const n = doc.nodes[id];
    if (!n || n.parent !== null || !n.visible || n.hardware || n.route || n.clip || o.skins?.has(id) || (n.kind === 'part' && n.shape === 'hole')) continue;
    const s = engine.worldSolid(doc, id);
    if (!s) continue;
    const b = s.boundingBox();
    // a chain runs round by itself, past everything
    const runs = n.kind === 'part' && n.shape === 'belt';
    bodies.push({ id, s, min: [...b.min] as Vec3, max: [...b.max] as Vec3, volume: s.volume(), set: runs ? -2 - chains++ : sets.of.get(id) ?? -1, metal: getMaterial(n.material).group === 'Metal', def: componentInfo(doc, id)?.def ?? null });
  }
  const seen = new Set<string>();
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  /** What two bodies share, if it is more than a skim. */
  const shared = (a: Manifold, b: Manifold) => {
    const x = a.intersect(b);
    try {
      const v = x.volume();
      if (v < 2) return null;
      const box = x.boundingBox(), mesh = x.getMesh();
      return { v, thick: (2 * v) / Math.max(1e-6, x.surfaceArea()), at: box.min.map((q, k) => (q + box.max[k]) / 2) as Vec3, size: box.max.map((q, k) => q - box.min[k]) as Vec3, points: mesh.vertProperties, step: mesh.numProp };
    } finally { x.delete(); }
  };
  const near = (a: { min: readonly number[]; max: readonly number[] }, b: { min: readonly number[]; max: readonly number[] }) => [0, 1, 2].every((k) => a.min[k] < b.max[k] - 0.05 && b.min[k] < a.max[k] - 0.05);
  /** How far from a line the farthest point of something is. */
  const reach = (P: ArrayLike<number>, step: number, at: Vector3, axis: Vector3) => {
    let most = 0;
    const q = new Vector3();
    for (let i = 0; i < P.length; i += step) { q.set(P[i], P[i + 1], P[i + 2]).sub(at); most = Math.max(most, q.lengthSq() - q.dot(axis) ** 2); }
    return Math.sqrt(Math.max(0, most));
  };
  const jointOf = new Map<number, LiveJoint>(), holds = new Map<number, number | undefined>();
  for (const j of sets.free) { const s = sets.of.get(j.parts[0])!; if (!jointOf.has(s)) { jointOf.set(s, j); holds.set(s, j.on ? sets.of.get(j.on) : undefined); } }
  const size = new Map<string, number>();
  const radius = (j: LiveJoint) => {
    if (!size.has(j.joint.id)) { let r = 0; for (const b of bodies) if (b.set === sets.of.get(j.parts[0])) { const m = b.s.getMesh(); r = Math.max(r, reach(m.vertProperties, m.numProp, j.at, j.axis)); } size.set(j.joint.id, r); }
    return size.get(j.joint.id)!;
  };
  /** The joint one of two bodies turns or slides on the other by. */
  const between = (a: Body, b: Body) => [[a, b], [b, a]].map(([p, q]) => { const j = jointOf.get(p.set); return j && (holds.get(p.set) === q.set || q.set < 0) ? j : null; }).find((j) => j) ?? null;
  const wheels = new Map(bodies.map((b) => [b.id, sprocketOf(doc, b.id)]));
  /** A chain or belt and something it goes round. */
  const round = (belt: Body, b: Body) => {
    const n = doc.nodes[belt.id];
    if (n.kind !== 'part' || n.shape !== 'belt') return false;
    const m = worldMatrix(doc, belt.id), sp = wheels.get(b.id);
    if (n.params.chain && !sp) return false;
    return (n.params.pulleys ?? []).some(([x, y]) => {
      const p = new Vector3(x, y, 0).applyMatrix4(m);
      if (sp) return p.distanceTo(new Vector3().setFromMatrixPosition(sp.frame)) < 3;
      return [p.x, p.y, p.z].every((v, k) => v > b.min[k] - 1 && v < b.max[k] + 1);
    });
  };
  const meant = (a: Body, b: Body) => {
    const A = doc.nodes[a.id], B = doc.nodes[b.id];
    // an engine and its own covers, a screw in what it holds
    if ((A.cover && (A.cover === b.def?.id || A.cover === B.cover)) || (B.cover && B.cover === a.def?.id)) return true;
    if (a.def?.category === 'Fasteners' || b.def?.category === 'Fasteners') return true;
    return round(a, b) || round(b, a);
  };
  const where = (x: { at: Vec3; size: Vec3 }) => `${x.size.map((v) => n1(v)).join(' × ')} mm round (${x.at.map((v) => Math.round(v)).join(', ')})`;

  try {
    // ---------------------------------------------------------------- as drawn
    const pairs: [Body, Body][] = [];
    bodies.forEach((a, i) => bodies.slice(i + 1).forEach((b) => { if (near(a, b) && !meant(a, b)) pairs.push([a, b]); }));
    // what moves first, in case there is no time for all
    const apart = ([a, b]: [Body, Body]) => a.set !== b.set;
    pairs.sort((p, q) => Number(apart(q)) - Number(apart(p)));
    for (const [a, b] of pairs) {
      if (performance.now() > until) { cut = true; break; }
      const x = shared(a.s, b.s);
      if (!x) continue;
      const bought = a.def || b.def || doc.nodes[a.id].cover || doc.nodes[b.id].cover;
      if (apart([a, b])) {
        if (x.thick < 0.15) continue;
        seen.add(key(a.id, b.id));
        const j = between(a, b);
        const r = j && j.joint.kind === 'turn' ? reach(x.points, x.step, j.at, j.axis) : Infinity;
        const [part, on] = moves(a) && !(j && sets.of.get(j.parts[0]) === b.set) ? [a, b] : [b, a];
        // a shaft in what it turns in, or a wheel on its stub: the outer one needs a hole
        let text = `${name(part.id)} passes through ${name(on.id)} as it moves: ${where(x)}. Move one clear of the other, or cut room for it.`;
        if (j && r < 0.35 * radius(j)) {
          const wide = [a, b].map((q) => { const m = q.s.getMesh(); return reach(m.vertProperties, m.numProp, j.at, j.axis); });
          const [outer, inner] = wide[0] >= wide[1] ? [a, b] : [b, a];
          text = `${name(outer.id)} is solid where ${name(inner.id)} goes through it, and one turns on the other: cut a hole of Ø${n1(2 * r + 0.4)} mm in ${name(outer.id)}, or put a bearing there (${where(x)}).`;
        }
        clashes.push({ a: a.id, b: b.id, volume: x.v, at: x.at, size: x.size, text });
      } else {
        const share = x.v / Math.min(a.volume, b.volume);
        // tubes are cut to fit each other and welded; anything else has to stop where the other starts
        if (bought ? x.v < 30 || x.thick < 0.3 : x.v < 50 || x.thick < 0.2 || share < (a.metal && b.metal ? 0.25 : 0.08)) continue;
        seen.add(key(a.id, b.id));
        const [small, big] = a.volume <= b.volume ? [a, b] : [b, a];
        clashes.push({ a: a.id, b: b.id, volume: x.v, at: x.at, size: x.size, text: `${name(small.id)} and ${name(big.id)} fill the same space: ${where(x)}${share > 0.5 ? `, ${Math.round(100 * share)}% of ${name(small.id)}` : ''}. Make one stop where the other starts, or cut room for it.` });
      }
    }

    // ---------------------------------------------------------------- as it moves
    const tries = poses(doc, sets.free, sets.of, (j) => bodies.some((b) => b.set === sets.of.get(j.parts[0]) && !roundAbout(b, j)));
    const matrices = new Map<string, Manifold>();
    for (const pose of tries) {
      if (cut) break;
      const T = placed(doc, sets.free, sets.of, pose.q);
      const moved = bodies.map((b) => {
        const m = T.get(b.set);
        if (!m) return { b, s: b.s, min: b.min, max: b.max, m: null as Matrix4 | null };
        const s = b.s.transform(toMat4(m)), box = s.boundingBox();
        matrices.set(b.id, s);
        return { b, s, min: box.min as readonly number[], max: box.max as readonly number[], m };
      });
      try {
        for (let i = 0; i < moved.length && !cut; i++) for (let k = i + 1; k < moved.length; k++) {
          const p = moved[i], q = moved[k];
          if (p.b.set === q.b.set || (!p.m && !q.m) || seen.has(key(p.b.id, q.b.id)) || !near(p, q) || meant(p.b, q.b)) continue;
          if (p.b.set < -1 || q.b.set < -1) continue;
          // moving together
          if (p.m && q.m && p.m.elements.every((v, e) => Math.abs(v - q.m!.elements[e]) < 1e-6)) continue;
          if (performance.now() > until) { cut = true; break; }
          const x = shared(p.s, q.s);
          if (!x || x.v < 5 || x.thick < 0.25) continue;
          // a wheel that steers by itself, without a knuckle: the stub in its hub is drawn standing still
          const j = between(p.b, q.b);
          if (j?.joint.steer && Math.abs(j.axis.z) < 0.7 && Math.hypot(x.at[0] - j.at.x, x.at[1] - j.at.y, x.at[2] - j.at.z) < 0.6 * radius(j)) continue;
          // both moved, by a link: they meet at a pin, whose path is only near enough a straight line
          if (p.m && q.m && touches(p.b, q.b)) continue;
          seen.add(key(p.b.id, q.b.id));
          clashes.push({ a: p.b.id, b: q.b.id, volume: x.v, at: x.at, size: x.size, when: pose.when, text: `${name(p.b.id)} hits ${name(q.b.id)} ${pose.when}: they overlap ${where(x)}.` });
        }
      } finally { for (const s of matrices.values()) s.delete(); matrices.clear(); }
    }
    problems.push(...fits(doc, bodies), ...floating());
  } finally { for (const b of bodies) b.s.delete(); }
  clashes.sort((p, q) => Number(moving(q)) - Number(moving(p)) || q.volume - p.volume);
  return { clashes, problems, cut };

  function moves(b: Body) { return b.set < -1 || sets.moving.has(b.set); }
  /** What is fixed to a machine but touches nothing that could hold it. */
  function floating(): string[] {
    const out: string[] = [];
    for (const s of new Set(bodies.map((b) => b.set))) {
      const own = s < -1 ? [] : bodies.filter((b) => b.set === s);
      if (own.length < 2) continue;
      const group = own.map((_, i) => i), root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
      const gap = (a: Body, b: Body) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k])));
      // the simplest shapes first: what they join up need not be measured on the others
      const tris = own.map((b) => b.s.numTri());
      const pairs = own.flatMap((a, i) => own.slice(i + 1).flatMap((b, n) => (gap(a, b) <= 0.3 ? [[i, i + 1 + n]] : []))).sort((p, q) => tris[p[0]] * tris[p[1]] - tris[q[0]] * tris[q[1]]);
      for (const [i, k] of pairs) {
        if (root(i) === root(k)) continue;
        if (performance.now() > until + 1500) { cut = true; return out; }
        if (seen.has(key(own[i].id, own[k].id)) || own[i].s.minGap(own[k].s, 0.31) <= 0.3) group[root(i)] = root(k);
      }
      const size = new Map<number, number>();
      own.forEach((b, i) => size.set(root(i), (size.get(root(i)) ?? 0) + b.volume));
      const main = [...size].sort((a, b) => b[1] - a[1])[0][0];
      for (const g of [...size.keys()].filter((x) => x !== main)) {
        const mine = own.filter((_, i) => root(i) === g), rest = own.filter((_, i) => root(i) !== g);
        const near = rest.map((q) => ({ q, d: Math.min(...mine.map((b) => gap(b, q))) })).sort((a, b) => a.d - b.d)[0];
        const d = near.d < 25 ? Math.min(...mine.map((b) => b.s.minGap(near.q.s, 60))) : near.d;
        out.push(`${mine.slice(0, 3).map((b) => name(b.id)).join(', ')}${mine.length > 3 ? ` and ${mine.length - 3} more` : ''} ${mine.length === 1 ? 'is' : 'are'} held by nothing: ${n1(d)} mm from ${name(near.q.id)}. Move ${mine.length === 1 ? 'it' : 'them'} until ${mine.length === 1 ? 'it touches' : 'they touch'}, or add a bracket.`);
      }
    }
    return out;
  }
  function moving(c: Clash) { const [a, b] = [c.a, c.b].map((id) => bodies.find((x) => x.id === id)!.set); return a !== b; }
  function touches(a: Body, b: Body) { return a.s.minGap(b.s, 0.4) < 0.35; }
  /** Looks the same turned an eighth of a turn, near enough. */
  function roundAbout(b: Body, j: LiveJoint) {
    if (b.def?.category === 'Drivetrain' && !b.def.power && b.def.id !== 'steering-wheel') return true;
    const m = new Matrix4().makeTranslation(j.at.x, j.at.y, j.at.z).multiply(new Matrix4().makeRotationAxis(j.axis, 0.7)).multiply(new Matrix4().makeTranslation(-j.at.x, -j.at.y, -j.at.z));
    const t = b.s.transform(toMat4(m)), x = t.intersect(b.s), same = x.volume() / b.volume;
    t.delete(); x.delete();
    return same > 0.9;
  }
}

/** Places to try a machine in: steered both ways, arms and slides at their ends, and odd shapes part way round. */
function poses(doc: Doc, free: LiveJoint[], of: Map<string, number>, odd: (j: LiveJoint) => boolean): { when: string; q: Map<string, number> }[] {
  const out: { when: string; q: Map<string, number> }[] = [];
  const steers = free.filter((j) => j.joint.steer);
  for (const way of steers.length ? [1, -1] : []) out.push({ when: `steered fully ${way > 0 ? 'left' : 'right'}`, q: new Map(steers.map((j) => [j.joint.id, way * j.joint.steer! * (Math.abs(j.axis.z) > 0.7 ? Math.sign(j.axis.z) : 1)])) });
  // what follows something else is moved with it, and what the steering moves only goes as far as that
  const linked = new Set((doc.joints ?? []).flatMap((j) => (j.follows ? [j.id] : [])));
  const same = (part: string, j: LiveJoint) => j.parts.includes(part) || of.get(part) === of.get(j.parts[0]);
  const steered = new Set(steers.map((j) => j.joint.id));
  for (let again = true; again;) {
    again = false;
    for (const l of doc.links ?? []) {
      if (l.kind !== 'rack' && l.kind !== 'screw' && l.kind !== 'gears') continue;
      const js = l.parts.map((p) => free.find((j) => same(p, j))?.joint.id).filter((x): x is string => !!x);
      if (js.some((x) => steered.has(x))) for (const x of js) if (!steered.has(x)) { steered.add(x); linked.add(x); again = true; }
    }
  }
  for (const j of free) {
    if (j.joint.steer || linked.has(j.joint.id)) continue;
    const g = j.joint.range, unit = j.joint.kind === 'slide' ? ' mm' : '°', to = j.joint.drive?.mode === 'to' ? j.joint.drive.to : undefined;
    const at = g ? [...g, ...(g[1] - g[0] > 60 ? [(g[0] + g[1]) / 2] : [])] : to ? [to] : j.joint.kind === 'turn' && odd(j) ? [45, 90, 135, 180, 225, 270, 315] : [];
    for (const v of at) if (Math.abs(v) > 0.01) out.push({ when: `with ${j.joint.name} ${j.joint.kind === 'slide' ? 'moved' : 'turned'} ${n1(v)}${unit}`, q: new Map([[j.joint.id, v]]) });
  }
  return out.slice(0, 40);
}

/** Where each rigid set goes when joints are moved by so many degrees or mm, with what follows them. */
function placed(doc: Doc, free: LiveJoint[], of: Map<string, number>, q: Map<string, number>): Map<number, Matrix4> {
  const all = new Map(q), joint = new Map(free.map((j) => [j.joint.id, j]));
  const shaftOf = (part: string) => free.find((j) => of.get(j.parts[0]) === of.get(part))?.joint.id;
  for (let again = true, n = 0; again && n < 6; n++) {
    again = false;
    const set = (id: string | undefined, v: number) => { if (id && joint.has(id) && !all.has(id)) { all.set(id, v); again = true; } };
    for (const j of free) if (j.joint.follows && all.has(j.joint.follows.joint)) set(j.joint.id, all.get(j.joint.follows.joint)! * j.joint.follows.ratio);
    for (const l of doc.links ?? []) {
      if (l.kind === 'differential') continue;
      const a = shaftOf(l.parts[0]), b = shaftOf(l.parts[1]), per = l.kind === 'rack' || l.kind === 'screw' ? l.ratio / 360 : l.ratio;
      if (a && all.has(a)) set(b, all.get(a)! * per);
      else if (b && all.has(b)) set(a, all.get(b)! / per);
    }
  }
  const out = new Map<number, Matrix4>(), busy = new Set<number>();
  const place = (s: number): Matrix4 | null => {
    if (out.has(s)) return out.get(s)!;
    if (busy.has(s)) return null;
    busy.add(s);
    const j = free.find((x) => of.get(x.parts[0]) === s);
    if (!j) return null;
    const under = j.on === null ? null : place(of.get(j.on)!), v = all.get(j.joint.id) ?? 0;
    if (!under && !v) return null;
    const m = new Matrix4();
    if (v) {
      if (j.joint.kind === 'slide') m.makeTranslation(j.axis.x * v, j.axis.y * v, j.axis.z * v);
      else {
        const axis = j.joint.steer && Math.abs(j.axis.z) < 0.7 ? new Vector3(0, 0, 1) : j.axis;
        m.makeTranslation(j.at.x, j.at.y, j.at.z).multiply(new Matrix4().makeRotationAxis(axis, (v * Math.PI) / 180)).multiply(new Matrix4().makeTranslation(-j.at.x, -j.at.y, -j.at.z));
      }
    }
    if (under) m.premultiply(under);
    out.set(s, m);
    return m;
  };
  for (const j of free) place(of.get(j.parts[0])!);
  return out;
}

/** What a component goes on or into, its bolts, and which way an engine drives. */
function fits(doc: Doc, bodies: Body[]): string[] {
  const out: string[] = [];
  const name = (id: string) => doc.nodes[id]?.name ?? id;
  type Line = { id: string; at: Vector3; dir: Vector3; fit: FitSpec; def: ComponentDef };
  const lines: Line[] = [];
  for (const b of bodies) {
    const c = componentInfo(doc, b.id), fit = c?.def.fit?.(c.options);
    if (!c || !fit) continue;
    lines.push({ id: b.id, at: new Vector3().setFromMatrixPosition(c.frame), dir: new Vector3(c.def.along === 'x' ? 1 : 0, 0, c.def.along === 'x' ? 0 : 1).transformDirection(c.frame), fit, def: c.def });
  }
  /** Where a stretch of one line falls on another, if they are one line. */
  const span = (at: Vector3, dir: Vector3, from: number, to: number, l: Line): [number, number] | null => {
    if (Math.abs(dir.dot(l.dir)) < 0.999) return null;
    const ends = [from, to].map((v) => at.clone().addScaledVector(dir, v).sub(l.at));
    if (ends.some((e) => e.clone().addScaledVector(l.dir, -e.dot(l.dir)).length() > 0.6)) return null;
    const v = ends.map((e) => e.dot(l.dir));
    return [Math.min(...v), Math.max(...v)];
  };
  /** How much of a small cylinder is filled by one other body: is there anything at a place, or a hole? */
  const probe = (m: Matrix4, d: number, long: number, not: string) => {
    const cyl = kernel().Manifold.cylinder(long, d / 2, d / 2, 24, true), at = cyl.transform(toMat4(m)), most = at.volume(), box = at.boundingBox();
    let fill = 0;
    for (const q of bodies) if (q.id !== not && !(doc.nodes[q.id].cover && doc.nodes[q.id].cover === doc.nodes[not].component?.id) && [0, 1, 2].every((k) => box.min[k] < q.max[k] && box.max[k] > q.min[k])) { const x = at.intersect(q.s); fill = Math.max(fill, x.volume() / most); x.delete(); }
    cyl.delete(); at.delete();
    return fill;
  };
  const shafts = lines.filter((l) => l.fit.shaft);
  for (const l of lines) {
    if (!l.fit.bore) continue;
    const covers = (s: [number, number] | null) => s && s[0] < l.fit.to - 1 && s[1] > l.fit.from + 1 && Math.min(s[1], l.fit.to) - Math.max(s[0], l.fit.from) > 0.3 * (l.fit.to - l.fit.from);
    const real = shafts.find((s) => covers(span(s.at, s.dir, s.fit.from, s.fit.to, l)));
    if (real) {
      if (Math.abs(real.fit.shaft! - l.fit.bore) > 0.15) out.push(`${name(l.id)} has a ${l.fit.size} bore, but ${name(real.id)} there is ${real.fit.size}: give both the same size.`);
      continue;
    }
    // or a round bar somebody drew
    let drawn: { d: number; id: string } | null = null;
    for (const b of bodies) {
      if (b.id === l.id || (b.def && !b.def.fit)) continue;
      for (const f of roundFeatures(doc, b.id)) {
        if (f.kind !== 'shaft') continue;
        if (covers(span(new Vector3(...f.origin), new Vector3(...f.dir), f.t0, f.t1, l)) && 2 * f.radius < l.fit.bore * 1.6 && (!drawn || Math.abs(2 * f.radius - l.fit.bore) < Math.abs(drawn.d - l.fit.bore))) drawn = { d: 2 * f.radius, id: b.id };
      }
    }
    if (!drawn) {
      // a bar that is part of something bigger: is its bore full?
      const mid = (l.fit.from + l.fit.to) / 2, m = new Matrix4().compose(l.at.clone().addScaledVector(l.dir, mid), new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), l.dir), new Vector3(1, 1, 1));
      if (probe(m, l.fit.bore * 0.9, 0.5 * (l.fit.to - l.fit.from), l.id) > 0.5) continue;
    }
    if (!drawn) out.push(`${name(l.id)} is on no shaft: put its ${l.fit.size} bore on one (its middle at ${[l.at.x, l.at.y, l.at.z].map((v) => Math.round(v)).join(', ')}).`);
    else if (Math.abs(drawn.d - l.fit.bore) > 0.25) out.push(`${name(l.id)} has a ${l.fit.size} bore (Ø${n1(l.fit.bore)} mm), but ${name(drawn.id)} there is Ø${n1(drawn.d)} mm: make them match.`);
  }
  // ---------------------------------------------------------------- bolted down?
  for (const b of bodies) {
    const c = componentInfo(doc, b.id), bolts = c && boltsOf(c.def, c.options);
    if (!c || !bolts || c.def.category === 'Electronics') continue;
    const under = bolts.at.map(([x, y]) => {
      const m = c.frame.clone().multiply(new Matrix4().makeTranslation(x, y, bolts.face + bolts.into * 2));
      return { hole: probe(m, bolts.d * 0.8, 3, b.id), round: probe(m, bolts.d * 2.6, 3, b.id) };
    });
    const bare = under.filter((u) => u.round < 0.3).length, blind = under.filter((u) => u.round >= 0.3 && u.hole > 0.3).length;
    if (bare === under.length) out.push(`${name(b.id)} stands on nothing where its ${bolts.size} bolts go: put a plate or bracket under its foot, fixed to the frame, with {"shape": "bolt_holes", "of": its ref} in its cut.`);
    else if (blind) out.push(`${name(b.id)}'s ${bolts.size} bolts have no holes in what it stands on: add {"shape": "bolt_holes", "of": its ref} to the "cut" of that part.`);
    else if (bare) out.push(`${bare} of ${name(b.id)}'s ${under.length} bolts miss what it stands on: make its plate bigger.`);
  }
  // ---------------------------------------------------------------- what an engine drives
  const live = liveJoints(doc), of = rigidSets(doc, live).of;
  for (const j of live) {
    if (j.joint.kind !== 'turn') continue;
    const e = engineAt(doc, j.at, j.axis);
    if (!e) continue;
    const mine = bodies.filter((b) => of.get(b.id) === of.get(j.parts[0]) && of.get(b.id) !== undefined);
    if (e.power.needsClutch && mine.length && !mine.some((b) => b.def?.id === 'centrifugal-clutch')) {
      out.push(`${j.joint.name} is straight on ${e.name}'s shaft: a petrol engine stalls when it starts against a load, so put a "centrifugal-clutch" there and run the chain from that.`);
    }
    // along the chain to wheels that roll one way
    const turn = new Map([[j.joint.id, Math.sign(e.sign)]]);
    for (let k = 0; k < 6; k++) for (const l of doc.links ?? []) {
      if (l.kind === 'rack' || l.kind === 'screw') continue;
      const at = l.parts.map((p) => live.find((x) => x.joint.kind === 'turn' && of.get(x.parts[0]) === of.get(p))?.joint.id);
      for (const t of at.slice(1)) if (at[0] && t) {
        if (turn.has(at[0]) && !turn.has(t)) turn.set(t, turn.get(at[0])! * Math.sign(l.ratio));
        else if (turn.has(t) && !turn.has(at[0])) turn.set(at[0], turn.get(t)! * Math.sign(l.ratio));
      }
    }
    if (e.power.turns) for (const w of live) if (w.joint.way && turn.has(w.joint.id) && turn.get(w.joint.id) !== w.joint.way) {
      out.push(`${e.name} only turns one way, and set up like this it drives ${w.joint.name} backwards: turn the engine round so its shaft points to the other side.`);
      break;
    }
    // the pull on its chain
    for (const b of mine) {
      const s = sprocketOf(doc, b.id);
      if (!s) continue;
      const pull = (e.power.torque * 1000) / s.r, safe = CHAINS[s.chain].breaks / 6;
      if (pull > safe) out.push(`${e.name} pulls its chain with ${Math.round(pull)} N, too much for ${s.chain} chain in use (about ${Math.round(safe)} N): use ${s.chain === '#25' ? '#35' : s.chain === '#50' ? 'more teeth on the small sprocket' : '#40 or #50'}, or more teeth on the small sprocket.`);
    }
  }
  return [...new Set(out)];
}

/** Whether a design is meant as a machine: something in it moves on a joint, or is a ready-made part of a drive. */
export function isMachine(doc: Doc, ids: string[]): boolean {
  if ((doc.joints ?? []).some((j) => j.kind !== 'fixed' && j.parts.some((p) => ids.includes(p)))) return true;
  return ids.some((id) => [id, ...descendants(doc, id)].some((x) => { const c = doc.nodes[x]?.component; const cat = c && getComponent(c.id)?.category; return cat === 'Drivetrain' || cat === 'Motors' || cat === 'Bearings'; }));
}
