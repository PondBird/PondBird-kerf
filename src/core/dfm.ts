/**
 * Design for manufacturing checks, run while you model: walls too thin (or, for
 * moulding, too thick), holes too deep to drill, inside corners a round cutter
 * cannot make, faces a cutter or a mould cannot reach, overhangs that need
 * support, and parts too big for a printer. Everything is measured on the body's
 * mesh in its own frame. Where Kerf can make the change itself, an issue comes
 * with a fix.
 */
import { Matrix4, Vector3 } from 'three';
import { kernel, type GeometryEngine } from './kernel';
import { TriangleBVH } from './bvh';
import { descendants, getNode, localMatrix, patternInstances, worldMatrix } from './doc';
import { getMaterial } from './materials';
import { holeGeometry } from './holes';
import { isCable, isFabricated } from './stock';
import { sheetOf } from './bends';
import { findResize, MIN_SIZE } from './pushpull';
import type { AxisDir, Doc, DocNode, MakeSetting, PartNode, Process, ShapeParams, Vec2, Vec3 } from './types';

export const PROCESSES: Process[] = ['print', 'cnc', 'fab', 'mould', 'none'];
export const PROCESS_LABEL: Record<Process, string> = {
  print: '3D printing (FDM)', cnc: 'CNC machining', fab: 'Cut, bent and welded from stock', mould: 'Injection moulding', none: 'Not checked',
};
const PROCESS_NOUN: Record<Process, string> = { print: 'printing', cnc: 'machining', fab: 'cutting and welding', mould: 'moulding', none: '' };
const READY: Record<Process, string> = { print: 'Ready to print', cnc: 'Ready to machine', fab: 'Ready to cut and weld', mould: 'Ready to mould', none: 'Not checked' };

export const AXIS_DIRS: AxisDir[] = ['+z', '-z', '+x', '-x', '+y', '-y'];
const DIR: Record<AxisDir, Vec3> = {
  '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1],
};
export const OPPOSITE: Record<AxisDir, AxisDir> = { '+x': '-x', '-x': '+x', '+y': '-y', '-y': '+y', '+z': '-z', '-z': '+z' };
/** What each of a body's own sides is called (for a body that is not turned, its sides in the view). */
export const FACE_NAME: Record<AxisDir, string> = { '+z': 'top', '-z': 'bottom', '+x': 'right', '-x': 'left', '+y': 'back', '-y': 'front' };

/** A typical desktop printer's build volume, mm. */
export const PRINT_VOLUME = 256;

export type Severity = 'error' | 'warning' | 'info';
export type DfmRule =
  | 'thin-wall' | 'thick-wall' | 'deep-hole' | 'small-hole' | 'sharp-corner' | 'unreachable' | 'setups' | 'tube-stock' | 'sheet-stock' | 'tight-bend' | 'short-side'
  | 'overhang' | 'too-big' | 'undercut' | 'no-draft';

export interface DfmFix {
  /** Button text, such as "Thicken to 0.8 mm". */
  label: string;
  /** What changes, such as "Pocket: height 4 → 3.7 mm". */
  change: string;
  /** New parameters for a part, and where it moves to (in its parent's frame) so the right faces stay put. */
  part?: { id: string; params: ShapeParams; position?: Vec3 };
  /** A new direction for printing or for the mould to open. */
  make?: { body: string; up: AxisDir };
}

export interface DfmIssue {
  /** Stable while the design does not change. */
  id: string;
  rule: DfmRule;
  severity: Severity;
  title: string;
  detail: string;
  /** Where to mark it, in the body's own frame. */
  at?: Vec3;
  /** Dots over the problem area in the body's own frame, 3 numbers each. */
  points?: number[];
  /** Whole triangles of the problem area in the body's own frame, 9 numbers each. */
  tris?: number[];
  /** The part it is about (a hole, a pocket), when there is one. */
  part?: string;
  fix?: DfmFix;
}

export interface DfmReport {
  body: string;
  name: string;
  process: Process;
  up: AxisDir;
  issues: DfmIssue[];
  /** One line, such as "Ready to print" or "2 problems for machining". */
  summary: string;
  /** Thinnest wall found, mm. */
  minWall?: number;
  /** Machining: the sides it is cut from, one setup each. */
  setups?: AxisDir[];
  /** Printing: overhang area that needs support, mm². */
  supportArea?: number;
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** How a body is made when nobody has said: bought parts and glass are not checked, plastics are printed, the rest machined. */
export function defaultProcess(n: DocNode): Process {
  if (n.component || n.cover || n.hardware || n.route || n.clip || (n.kind === 'part' && (n.params.chain || n.shape === 'electronics')) || isCable(n)) return 'none';
  const m = getMaterial(n.material);
  // blown, pressed or cut by a glazier
  if (m.group === 'Glass') return 'none';
  // TPU prints; rubber and silicone are moulded; foam is cut from sheet
  if (m.group === 'Plastic' || m.id === 'tpu') return 'print';
  if (m.id === 'rubber' || m.id === 'silicone') return 'mould';
  return 'cnc';
}

/**
 * The setting for a body with another way up. Rubber nobody has said how to make stays that way:
 * turning its mould is not asking for a metal one, and a few pieces are cast by hand (see cost.ts).
 */
export function turnedMake(doc: Doc, id: string, up: AxisDir): MakeSetting {
  const { process } = makeOf(doc, id);
  return process === 'mould' && !getNode(doc, id).make?.process ? { up } : { process, up };
}

export function makeOf(doc: Doc, id: string): { process: Process; up: AxisDir } {
  const n = getNode(doc, id);
  const own = n.make?.process ?? defaultProcess(n);
  // a frame of bent tube is not milled from a block
  return { process: !n.make?.process && own === 'cnc' && isFabricated(doc, id) ? 'fab' : own, up: n.make?.up ?? '+z' };
}

/** Changes `doc`: applies a fix from a report made from the same design. */
export function applyDfmFix(doc: Doc, fix: DfmFix): void {
  if (fix.part) {
    const n = getNode(doc, fix.part.id);
    if (n.kind !== 'part') throw new Error(`${n.name} is not a simple part`);
    n.params = { ...n.params, ...fix.part.params };
    if (fix.part.position) n.position = fix.part.position;
  }
  if (fix.make) {
    getNode(doc, fix.make.body).make = turnedMake(doc, fix.make.body, fix.make.up);
  }
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Recommended wall thickness for injection moulding, mm (typical supplier guidance). */
const MOULD_WALL: Record<string, [number, number]> = {
  abs: [1.1, 3.6], polycarbonate: [1.0, 3.8], nylon_pa12: [0.8, 2.9], acetal_pom: [0.8, 3.0], pla: [0.8, 3.8], petg: [0.8, 3.8],
  tpu: [1.0, 5.0], rubber: [1.0, 8.0], silicone: [1.0, 10.0],
};

function wallLimits(process: Process, material: string): { min: number; max?: number; why: string } {
  const m = getMaterial(material);
  if (process === 'print') return { min: 0.8, why: 'two line widths of a 0.4 mm nozzle, the least that prints as a solid wall' };
  if (process === 'mould') {
    const [min, max] = MOULD_WALL[material] ?? [1.0, 4.0];
    return { min, max, why: `the thinnest ${m.name} reliably fills in a mould` };
  }
  if (m.group === 'Metal') return { min: 0.8, why: 'thinner metal walls bend away from the cutter and chatter' };
  if (m.group === 'Plastic') return { min: 1.5, why: 'thinner plastic walls flex, melt and warp as they are cut' };
  if (m.group === 'Glass') return { min: 2, why: 'thinner glass cracks as it is cut and ground' };
  return { min: 2, why: `thinner ${m.name} splits as it is cut` };
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

interface Samples {
  p: Float32Array;
  n: Float32Array;
  /** The triangle each sample lies on. */
  tri: Int32Array;
  /** The flat face (or, on curved surfaces, the single triangle) each triangle belongs to, and the samples on each. */
  face: Int32Array;
  perFace: Map<number, number>;
  bvh: TriangleBVH;
  count: number;
  /** Surface area each sample stands for, mm². */
  cell: number;
  spacing: number;
}

interface Placement {
  id: string;
  node: PartNode;
  /** Part frame to body frame. */
  M: Matrix4;
  /** True for a cutting tool (it removes material from the body). */
  cut: boolean;
}

interface Ctx {
  doc: Doc;
  engine: GeometryEngine;
  id: string;
  bvh: TriangleBVH;
  S: Samples;
  process: Process;
  up: AxisDir;
  material: string;
  issues: DfmIssue[];
  places: Placement[];
  report: DfmReport;
}

/** Checks one top-level body for the way it will be made. Returns null for a nested node or a body with no geometry. */
export function checkBody(doc: Doc, engine: GeometryEngine, id: string, opts: { samples?: number; timing?: Record<string, number> } = {}): DfmReport | null {
  const n = doc.nodes[id];
  if (!n || n.parent) return null;
  const { process, up } = makeOf(doc, id);
  const report: DfmReport = { body: id, name: n.name, process, up, issues: [], summary: READY[process] };
  if (process === 'none') return report;
  const solid = engine.localSolid(doc, id);
  if (!solid) return null;
  let t0 = performance.now();
  const bvh = TriangleBVH.fromSolid(solid);
  if (!bvh.count) return null;
  if (opts.timing) opts.timing.bvh = performance.now() - t0;
  t0 = performance.now();
  const S = sampleSurface(bvh, opts.samples ?? 4000);
  if (opts.timing) { opts.timing.sample = performance.now() - t0; opts.timing.tris = bvh.count; opts.timing.samples = S.count; }
  const ctx: Ctx = { doc, engine, id, bvh, S, process, up, material: n.material, issues: report.issues, places: placements(doc, id), report };

  const steps: [string, (c: Ctx) => void][] = process === 'fab' ? [['tube', tubeStock], ['sheet', sheetStock]] : [['walls', walls], ['holes', holes]];
  // a pipe on its own is bent from tube or rod, not cut from a block
  if (process === 'cnc') steps.push(['corners', corners], n.kind === 'part' && n.shape === 'pipe' ? ['tube', tubeStock] : ['reach', reach]);
  else if (process === 'print') steps.push(['overhangs', overhangs], ['size', printSize]);
  else if (process === 'mould') steps.push(['undercuts', undercuts], ['draft', draft]);
  for (const [name, step] of steps) {
    const t0 = performance.now();
    step(ctx);
    if (opts.timing) opts.timing[name] = performance.now() - t0;
  }

  report.issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  // unique across the design
  for (const i of report.issues) i.id = `${id}/${i.id}`;
  const problems = report.issues.filter((i) => i.severity !== 'info').length;
  const notes = report.issues.length - problems;
  if (problems) {
    report.summary = `${problems} ${problems === 1 ? 'problem' : 'problems'} for ${PROCESS_NOUN[process]}`;
  } else {
    const k = report.setups?.length ?? 0;
    report.summary = READY[process] + (k ? ` in ${k === 1 ? 'one setup' : `${k} setups`}` : '') +
      (notes ? `, with ${notes === 1 ? 'a note' : `${notes} notes`}` : '');
  }
  return report;
}

// ---------------------------------------------------------------------------
// Walls
// ---------------------------------------------------------------------------

function walls(c: Ctx) {
  const { bvh, S } = c;
  const lim = wallLimits(c.process, c.material);
  const ray = new Float32Array(S.count).fill(NaN);
  const hitN = new Float32Array(S.count * 3);
  const thickIdx: number[] = [];
  let thickMax = 0;
  for (let i = 0; i < S.count; i++) {
    const p = pt(S.p, i), n = pt(S.n, i);
    const o: Vec3 = [p[0] - n[0] * 1e-4, p[1] - n[1] * 1e-4, p[2] - n[2] * 1e-4];
    const hit = bvh.raycast(o, [-n[0], -n[1], -n[2]], 1e-5);
    if (!hit) continue;
    const nh = pt(bvh.normal, hit.tri);
    // only walls with a face on the far side (a ray glancing off a neighbouring face is not a thickness)
    if (dot(nh, n) > -0.2) continue;
    const t = hit.t + 1e-4;
    ray[i] = t;
    hitN.set(nh, i * 3);
    if (lim.max !== undefined && t > lim.max) {
      // a ray from the side of a plate runs along it; the largest ball at its middle is the real thickness
      const m: Vec3 = [p[0] - n[0] * t / 2, p[1] - n[1] * t / 2, p[2] - n[2] * t / 2];
      const real = Math.min(t, 2 * bvh.nearest(m, t / 2));
      if (real > lim.max) { thickIdx.push(i); thickMax = Math.max(thickMax, real); }
    }
  }
  let minWall = Infinity;
  for (let i = 0; i < S.count; i++) if (ray[i] < minWall) minWall = ray[i];
  if (Number.isFinite(minWall)) c.report.minWall = r2(minWall);

  const thin: number[] = [];
  for (let i = 0; i < S.count; i++) if (ray[i] < lim.min - 1e-3) thin.push(i);
  const groups = regions(S, thin).sort((a, b) => minOf(a, ray) - minOf(b, ray)).slice(0, 6);
  for (const g of groups) {
    const worst = g.reduce((a, b) => (ray[b] < ray[a] ? b : a));
    const t = ray[worst];
    const severity: Severity = c.process === 'print' && t < 0.4 ? 'error' : 'warning';
    const consequence = c.process === 'print'
      ? (t < 0.4 ? 'It is thinner than the nozzle, so it will not print at all.' : 'It may print with gaps or break off.')
      : c.process === 'mould' ? 'Plastic freezes before it fills a section this thin, so the part comes out short.' : '';
    c.issues.push({
      id: `thin-wall:${key(pt(S.p, worst))}`,
      rule: 'thin-wall', severity,
      title: `Wall ${fmt(t)} mm thick`,
      detail: `The thinnest wall for ${PROCESS_NOUN[c.process]} is about ${fmt(lim.min)} mm: ${lim.why}. ${consequence}`.trim(),
      at: pt(S.p, worst), ...marksOf(S, g),
      fix: thinFix(c, worst, t, lim.min, pt(hitN, worst)),
    });
  }

  if (thickIdx.length && lim.max !== undefined) {
    const g = thickIdx;
    c.issues.push({
      id: 'thick-wall',
      rule: 'thick-wall', severity: 'warning',
      title: `Sections up to ${fmt(thickMax)} mm thick`,
      detail: `Keep walls under about ${fmt(lim.max)} mm for ${getMaterial(c.material).name}. Thick sections cool last and shrink, leaving sink marks and voids, and they lengthen every cycle. Hollow them out and add ribs for stiffness, keeping walls an even thickness.`,
      at: pt(S.p, g[0]), ...marksOf(S, g),
    });
  }
}

/** A change that thickens the wall at sample i to `need`: shrink a cutting tool, move a hole, or grow the part. */
function thinFix(c: Ctx, i: number, t: number, need: number, nHit: Vec3): DfmFix | undefined {
  const { doc, engine, id, S } = c;
  const d = Math.ceil((need - t) / 0.05 - 1e-6) * 0.05 || 0.05;
  const p = pt(S.p, i), n = pt(S.n, i);
  const q: Vec3 = [p[0] - n[0] * t, p[1] - n[1] * t, p[2] - n[2] * t];
  const W = worldMatrix(doc, id);
  const toW = (v: Vec3) => new Vector3(...v).applyMatrix4(W);
  const dirW = (v: Vec3) => new Vector3(...v).transformDirection(W);
  // growing a part, it grows up (or towards +x, +y) rather than down
  const sides = [
    { pp: findResize(doc, engine, id, dirW(n), toW(p)), n },
    { pp: findResize(doc, engine, id, dirW(nHit), toW(q)), n: nHit },
  ].sort((a, b) => (b.n[2] - a.n[2]) || (b.n[0] - a.n[0]) || (b.n[1] - a.n[1]));
  const resize = (pp: NonNullable<ReturnType<typeof findResize>>): DfmFix | undefined => {
    const value = round(pp.start + pp.sign * d);
    if (value < MIN_SIZE + 0.05) return undefined;
    const grow = value - pp.start;
    const position = pp.startPos.map((v, k) => round(v + pp.shift[k] * grow / 2)) as Vec3;
    return {
      label: `Thicken to ${fmt(t + d)} mm`,
      change: `${pp.partName}: ${pp.label.toLowerCase()} ${fmt(pp.start)} → ${fmt(value)} mm`,
      part: { id: pp.partId, params: { [pp.param]: value }, position },
    };
  };
  // a cutting tool first: the outside of the part keeps its size
  for (const s of sides) if (s.pp && s.pp.sign < 0) { const f = resize(s.pp); if (f) return f; }
  // a hole near an edge moves away from it, when it is a single hole
  for (const [pnt, away] of [[q, n], [p, nHit]] as [Vec3, Vec3][]) {
    const hole = c.places.filter((pl) => pl.cut && (pl.node.shape === 'hole' || pl.node.shape === 'cylinder') && onCylinderWall(pl, pnt));
    if (hole.length !== 1) continue;
    const pl = hole[0];
    if (c.places.filter((x) => x.id === pl.id).length !== 1) continue;
    // body-frame direction into the parent's frame
    const parentInBody = pl.M.clone().multiply(localMatrix(pl.node).invert());
    const dir = new Vector3(-away[0], -away[1], -away[2]).transformDirection(parentInBody.clone().invert());
    const position = pl.node.position.map((v, k) => round(v + dir.getComponent(k) * d)) as Vec3;
    return {
      label: `Move the hole ${fmt(d)} mm`,
      change: `${pl.node.name} moves ${fmt(d)} mm away from the edge, leaving a ${fmt(t + d)} mm wall`,
      part: { id: pl.id, params: {}, position },
    };
  }
  for (const s of sides) if (s.pp && s.pp.sign > 0) { const f = resize(s.pp); if (f) return f; }
  // a tube's wall: make the bore smaller
  for (const pl of c.places) {
    if (pl.cut || pl.node.shape !== 'tube') continue;
    const P = pl.node.params, local = new Vector3(...p).applyMatrix4(pl.M.clone().invert());
    const r = Math.hypot(local.x, local.y);
    if (Math.abs(local.z) > P.height! / 2 + 0.05) continue;
    if (Math.abs(r - P.inner_diameter! / 2) > 0.05 && Math.abs(r - P.outer_diameter! / 2) > 0.05) continue;
    const inner = round(P.outer_diameter! - 2 * need);
    if (inner < 0.2) return undefined;
    return {
      label: `Thicken to ${fmt(need)} mm`,
      change: `${pl.node.name}: inner diameter ${fmt(P.inner_diameter!)} → ${fmt(inner)} mm`,
      part: { id: pl.id, params: { inner_diameter: inner } },
    };
  }
  return undefined;
}

/** True when the body-frame point lies on the round wall of a hole or cylinder placement. */
function onCylinderWall(pl: Placement, p: Vec3): boolean {
  const P = pl.node.params;
  const D = pl.node.shape === 'hole' ? holeDiameter(P) : P.diameter!;
  const L = pl.node.shape === 'hole' ? P.depth! : P.height!;
  const local = new Vector3(...p).applyMatrix4(pl.M.clone().invert());
  return Math.abs(local.z) <= L / 2 + 0.05 && Math.abs(Math.hypot(local.x, local.y) - D / 2) < Math.max(0.05, D * 0.02);
}

// ---------------------------------------------------------------------------
// Holes
// ---------------------------------------------------------------------------

function holeDiameter(P: ShapeParams): number {
  try {
    return holeGeometry(P.size, P.fit, P.head, P.diameter).diameter;
  } catch {
    return 0;
  }
}

function holes(c: Ctx) {
  const { bvh } = c;
  interface Found { pl: Placement; D: number; L: number; depth: number; blind: boolean; closedEnd: 1 | -1 | 0; centre: Vec3 }
  const byPart = new Map<string, Found[]>();
  for (const pl of c.places) {
    if (!pl.cut || (pl.node.shape !== 'hole' && pl.node.shape !== 'cylinder')) continue;
    const P = pl.node.params;
    const D = pl.node.shape === 'hole' ? holeDiameter(P) : P.diameter!;
    const L = pl.node.shape === 'hole' ? P.depth! : P.height!;
    if (!(D > 0) || D > 30) continue;
    const { centre, a, u, v } = axes(pl.M);
    // material along the hole's wall, just outside it
    const off = D / 2 + Math.max(0.3, 0.15 * D);
    let depth = 0;
    for (const w of [u, v, neg(u), neg(v)]) {
      const s: Vec3 = [centre[0] + w[0] * off, centre[1] + w[1] * off, centre[2] + w[2] * off];
      depth = Math.max(depth, bvh.insideRanges(s, a, -L / 2, L / 2).reduce((sum, [x, y]) => sum + y - x, 0));
    }
    if (depth < 0.3) continue;
    const end = (k: 1 | -1) => bvh.inside(add(centre, a, k * (L / 2 + 0.05)));
    const lo = end(-1), hi = end(1);
    if (lo && hi) continue; // a closed void: the reach check reports it
    const list = byPart.get(pl.id) ?? [];
    list.push({ pl, D, L, depth, blind: lo !== hi, closedEnd: lo ? -1 : hi ? 1 : 0, centre });
    byPart.set(pl.id, list);
  }

  for (const [partId, list] of byPart) {
    const worst = list.reduce((a, b) => (b.depth / b.D > a.depth / a.D ? b : a));
    const name = worst.pl.node.name;
    const ratio = worst.depth / worst.D;
    const many = list.length > 1 ? `${list.length} holes` : 'The hole';
    if (c.process === 'print') {
      if (worst.D < 2) {
        c.issues.push({
          id: `small-hole:${partId}`, rule: 'small-hole', severity: 'info', part: partId, at: worst.centre,
          title: `${name}: Ø${fmt(worst.D)} mm is small to print`,
          detail: `${many} under 2 mm across print undersized or close up. Print them as pilot holes and drill them to size afterwards.`,
        });
      }
      continue;
    }
    const limit = c.process === 'cnc' ? 10 : worst.blind ? 3 : 6;
    if (ratio <= limit) continue;
    const detail = c.process === 'cnc'
      ? `Standard drills reach about 10 × their diameter. Deeper needs a long-series drill or gun drilling, which costs more, and the hole wanders off line.${worst.blind ? '' : ' Drilling from both ends halves the depth.'}`
      : worst.blind
        ? 'A blind hole is moulded around a steel pin fixed at one end. Longer than about 3 × its diameter, the pin bends under the injection pressure and the hole comes out off line.'
        : 'A through hole is moulded around a pin held at both ends; longer than about 6 × its diameter, it bends under the injection pressure.';
    let fix: DfmFix | undefined;
    if (worst.blind && worst.closedEnd) {
      const cutBy = worst.depth - limit * worst.D;
      const newL = round(worst.L - cutBy);
      if (newL > MIN_SIZE) {
        // the closed end comes up; the open end stays where it is
        const aParent = new Vector3(0, 0, 1).applyMatrix4(new Matrix4().extractRotation(localMatrix(worst.pl.node)));
        const shift = -worst.closedEnd * cutBy / 2;
        const position = worst.pl.node.position.map((v, k) => round(v + aParent.getComponent(k) * shift)) as Vec3;
        const param = worst.pl.node.shape === 'hole' ? 'depth' : 'height';
        fix = {
          label: `Shorten to ${fmt(limit * worst.D)} mm deep`,
          change: `${name}: ${param} ${fmt(worst.L)} → ${fmt(newL)} mm`,
          part: { id: partId, params: { [param]: newL }, position },
        };
      }
    }
    c.issues.push({
      id: `deep-hole:${partId}`, rule: 'deep-hole', severity: 'warning', part: partId, at: worst.centre,
      title: `${name}: ${fmt(worst.depth)} mm deep is ${fmt(ratio)} × its diameter`,
      detail, fix,
    });
  }
}

// ---------------------------------------------------------------------------
// Inside corners (machining)
// ---------------------------------------------------------------------------

/** The smallest inside-corner radius for a pocket this deep: a third of the depth, in 0.5 mm steps. */
export function cornerRadiusFor(depth: number): number {
  return Math.max(0.5, Math.ceil(depth / 3 / 0.5 - 1e-6) * 0.5);
}

function corners(c: Ctx) {
  for (const pl of c.places) {
    const n = pl.node, P = n.params;
    if (n.shape === 'box' && pl.cut && !(P.edge_radius! > 0)) boxCorners(c, pl);
    else if (n.shape === 'extrude') profileCorners(c, pl);
  }
}

/**
 * Whether a cutter coming in from an open side makes this corner of a cut box
 * as it is, sharp: the end of the cutter makes one wall and its side the other,
 * as when a step is milled along an edge. The corner runs along the box's Z.
 */
function cutFromSide(c: Ctx, pl: Placement, sx: number, sy: number): boolean {
  const P = pl.node.params, half = [P.width! / 2, P.depth! / 2, P.height! / 2], sign = [sx, sy];
  const inside = (p: number[], k: number, s: number, far: number) => {
    const from = new Vector3(...(p as Vec3)).applyMatrix4(pl.M);
    const way = new Vector3().setComponent(k, s).transformDirection(pl.M);
    return c.bvh.insideRanges([from.x, from.y, from.z], [way.x, way.y, way.z], 0, far).reduce((t, [x, y]) => t + y - x, 0);
  };
  const spread = [-0.9, 0, 0.9];
  // nothing of the part may stand in front of a side the cutter comes in by
  const open = (k: number, s: number) => {
    const [u, v] = [0, 1, 2].filter((x) => x !== k);
    return spread.every((i) => spread.every((j) => { const p = [0, 0, 0]; p[k] = s * half[k]; p[u] = i * half[u]; p[v] = j * half[v]; return inside(p, k, s, 1e4) < 0.05; }));
  };
  return [0, 1].some((k) => {
    const o = 1 - k;
    if (!open(k, -sign[k])) return false;
    // an end that is closed leaves a corner of its own there
    const closed = [-1, 1].some((s) => spread.some((i) => { const p = [0, 0, s * half[2]]; p[k] = i * half[k]; p[o] = sign[o] * (half[o] - 0.1); return inside(p, 2, s, 0.3) > 0.1; }));
    if (closed) return false;
    // between two walls the cutter is no thicker than the gap, and bends if it reaches in too far
    if (open(o, -sign[o])) return true;
    const p = [0, 0, 0]; p[k] = sign[k] * (half[k] - 0.01); p[o] = sign[o] * (half[o] + 0.1);
    return inside(p, k, -sign[k], 2 * half[k]) <= 4 * 2 * half[o];
  });
}

function boxCorners(c: Ctx, pl: Placement) {
  const n = pl.node, P = n.params;
  const w = P.width!, d = P.depth!, h = P.height!, cr = P.corner_radius ?? 0;
  if (cr >= Math.min(w, d) / 2 - 0.01) return;
  const { a } = axes(pl.M);
  let depth = 0;
  let at: Vec3 | undefined;
  const line: number[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const k = (cr + 0.1) / Math.SQRT2;
    const local = new Vector3(sx * (w / 2 - cr + k), sy * (d / 2 - cr + k), 0).applyMatrix4(pl.M);
    const ranges = c.bvh.insideRanges([local.x, local.y, local.z], a, -h / 2, h / 2);
    const here = ranges.reduce((s, [x, y]) => s + y - x, 0);
    if (here > 0.3 && cutFromSide(c, pl, sx, sy)) continue;
    if (here > 0.3) {
      // dots down the corner itself
      const edge = new Vector3(sx * (w / 2 - cr + cr / Math.SQRT2), sy * (d / 2 - cr + cr / Math.SQRT2), 0).applyMatrix4(pl.M);
      line.push(...dotsAlong([edge.x, edge.y, edge.z], a, ranges));
    }
    if (here > depth) {
      depth = here;
      const mid = (ranges[0][0] + ranges[ranges.length - 1][1]) / 2;
      at = [local.x + a[0] * mid, local.y + a[1] * mid, local.z + a[2] * mid];
    }
  }
  if (depth < 0.3) return;
  const need = cornerRadiusFor(depth);
  if (cr >= need - 1e-6) return;
  const most = Math.floor((Math.min(w, d) / 2 - 0.01) * 10) / 10;
  const r = Math.min(need, most);
  c.issues.push({
    id: `sharp-corner:${pl.id}`, rule: 'sharp-corner', severity: 'warning', part: pl.id, at, points: line,
    title: cr > 0 ? `${n.name}: R${fmt(cr)} corners are tight for ${fmt(depth)} mm deep` : `${n.name}: sharp inside corners`,
    detail: cornerDetail(depth, need, r, Math.min(w, d)),
    fix: r > cr ? {
      label: `Round the corners to R${fmt(r)}`,
      change: `${n.name}: corner radius ${fmt(cr)} → ${fmt(r)} mm`,
      part: { id: pl.id, params: { corner_radius: r } },
    } : undefined,
  });
}

function cornerDetail(depth: number, need: number, r: number, width: number): string {
  let s = `A milling cutter is round, so it leaves a radius in every inside corner, and a cutter that reaches ${fmt(depth)} mm down without bending needs a radius of about a third of that. Use R${fmt(need)} or more.`;
  if (r < need) s += ` This pocket is only ${fmt(width)} mm wide, so R${fmt(r)} is the most it takes, and it needs a long, thin cutter that costs more and cuts slowly.`;
  return s;
}

/** Inside corners of an extruded profile: corners of a pocket, or notches in a profile cut around its outside. */
function profileCorners(c: Ctx, pl: Placement) {
  const n = pl.node, P = n.params;
  const contours = [P.points!, ...(P.holes ?? [])];
  const h = P.height!;
  const { a } = axes(pl.M);
  let worstDepth = 0, count = 0, smallest = Infinity;
  let at: Vec3 | undefined;
  const line: number[] = [];
  const found: { depth: number; r: number }[] = [];
  for (const ring of contours) {
    const m = ring.length;
    for (let i = 0; i < m; i++) {
      const v = ring[i], prev = ring[(i + m - 1) % m], next = ring[(i + 1) % m];
      const e1 = unit2([prev[0] - v[0], prev[1] - v[1]]), e2 = unit2([next[0] - v[0], next[1] - v[1]]);
      if (!e1 || !e2) continue;
      const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, e1[0] * e2[0] + e1[1] * e2[1])));
      if (turn < 0.02) continue;
      const bis = unit2([e1[0] + e2[0], e1[1] + e2[1]]);
      if (!bis) continue;
      // the narrower side of the corner must be empty, and the other side solid
      const small = inProfile(contours, [v[0] + bis[0] * 0.05, v[1] + bis[1] * 0.05]);
      if (pl.cut ? !small : small) continue;
      const solidPt = new Vector3(v[0] - bis[0] * 0.1, v[1] - bis[1] * 0.1, 0).applyMatrix4(pl.M);
      const ranges = c.bvh.insideRanges([solidPt.x, solidPt.y, solidPt.z], a, -h / 2, h / 2);
      const depth = ranges.reduce((s, [x, y]) => s + y - x, 0);
      if (depth < 0.3) continue;
      const mid = (ranges[0][0] + ranges[ranges.length - 1][1]) / 2;
      const emptyPt = new Vector3(v[0] + bis[0] * 0.1, v[1] + bis[1] * 0.1, mid).applyMatrix4(pl.M);
      if (c.bvh.inside([emptyPt.x, emptyPt.y, emptyPt.z])) continue;
      // a corner made of several short edges is an arc: estimate its radius
      const l = Math.min(Math.hypot(prev[0] - v[0], prev[1] - v[1]), Math.hypot(next[0] - v[0], next[1] - v[1]));
      const r = turn > Math.PI / 6 ? 0 : l / (2 * Math.sin(turn / 2));
      found.push({ depth, r });
      if (r < cornerRadiusFor(depth) * 0.9) {
        count++;
        const corner = new Vector3(v[0], v[1], 0).applyMatrix4(pl.M);
        line.push(...dotsAlong([corner.x, corner.y, corner.z], a, ranges));
        smallest = Math.min(smallest, r);
        if (depth > worstDepth) {
          worstDepth = depth;
          const p = new Vector3(v[0], v[1], mid).applyMatrix4(pl.M);
          at = [p.x, p.y, p.z];
        }
      }
    }
  }
  if (!count) return;
  const need = cornerRadiusFor(worstDepth);
  const fixed = roundProfile(contours, need, pl.cut);
  c.issues.push({
    id: `sharp-corner:${pl.id}`, rule: 'sharp-corner', severity: 'warning', part: pl.id, at, points: line,
    title: smallest > 0
      ? `${n.name}: ${count} inside ${count === 1 ? 'corner is' : 'corners are'} tight for ${fmt(worstDepth)} mm deep`
      : `${n.name}: ${count} sharp inside ${count === 1 ? 'corner' : 'corners'}`,
    detail: cornerDetail(worstDepth, need, need, Infinity),
    fix: fixed ? {
      label: `Round the corners to R${fmt(need)}`,
      change: `${n.name}: inside corners rounded to R${fmt(need)} mm`,
      part: { id: pl.id, params: { points: fixed.points, holes: fixed.holes.length ? fixed.holes : undefined } },
    } : undefined,
  });
}

/** Rounds a profile's inside corners (convex ones when it is a cut) to radius r, or null if that loses a feature. */
function roundProfile(contours: Vec2[][], r: number, cut: boolean): { points: Vec2[]; holes: Vec2[][] } | null {
  const { CrossSection: CS } = kernel();
  const cs = new CS(contours as [number, number][][], 'EvenOdd');
  const a = cs.offset(cut ? -r : r, 'Round');
  const b = a.offset(cut ? r : -r, 'Round');
  try {
    const before = cs.area(), after = b.area();
    // rounding a corner moves (1 - π/4)·r² of area; much more than that means a narrow part vanished
    if (!(after > 0) || Math.abs(after - before) > Math.max(0.05 * before, 2 * r * r * contours.reduce((s, l) => s + l.length, 0))) return null;
    const polys = b.toPolygons().map((poly) => poly.map(([x, y]) => [round(x, 3), round(y, 3)] as Vec2));
    const outer = polys.filter((poly) => signedArea(poly) > 0);
    if (outer.length !== 1) return null;
    return { points: outer[0], holes: polys.filter((poly) => signedArea(poly) < 0) };
  } finally {
    cs.delete();
    a.delete();
    b.delete();
  }
}

// ---------------------------------------------------------------------------
// Pipes: bent from stock
// ---------------------------------------------------------------------------

function tubeStock(c: Ctx) {
  const n = [c.id, ...descendants(c.doc, c.id)].map((id) => c.doc.nodes[id]).find((x) => x.kind === 'part' && x.shape === 'pipe');
  if (n?.kind !== 'part') return;
  const p = n.params;
  const d = p.diameter ?? 10, w = p.wall ?? 0;
  const stock = w > 0 && w * 2 < d ? `Ø${fmt(d, 1)} × ${fmt(w, 1)} mm wall tube` : `Ø${fmt(d, 1)} mm rod`;
  const turns = (p.path?.length ?? 2) > 2;
  const radii = [...new Set(p.bend_radii?.length ? p.bend_radii : [p.bend_radius ?? d * 1.5])].map((r) => fmt(r, 0));
  const bend = p.corners === 'bend' ? (radii.length > 1 ? `bend its corners to ${radii.join(', ')} mm radius in turn` : `bend it to ${radii[0]} mm radius at each corner`) : p.corners === 'sharp' ? 'cut the straight lengths at the corner angles and weld them' : 'bend it along the curve';
  c.issues.push({
    id: 'tube-stock', rule: 'tube-stock', severity: 'info',
    title: `Made from ${stock}`,
    detail: `Buy ${stock}${turns ? ` and ${bend}` : ', cut to length'}. A bend radius of at least ${fmt(d * 1.5, 0)} mm (1.5 × the diameter) keeps tube from kinking; tighter needs a mandrel bender.`,
  });
}

// ---------------------------------------------------------------------------
// Bent sheet: cut flat, then bent
// ---------------------------------------------------------------------------

/** The tightest inside radius each metal is usually bent to, in thicknesses; tighter tends to crack on the outside. */
const BEND_MIN: Record<string, number> = {
  steel_1018: 1, steel_4140: 2, stainless_304: 1, stainless_316: 1, copper_c110: 0.5, brass_c360: 2, aluminum_6061: 3, aluminum_7075: 4, titanium_ti64: 4,
};

function sheetStock(c: Ctx) {
  const all = [c.id, ...descendants(c.doc, c.id)].map((id) => c.doc.nodes[id]).filter((n) => n.kind === 'part' && n.shape === 'sheet');
  for (const n of all) {
    if (n.kind !== 'part') continue;
    const s = sheetOf(n.params), t = n.params.thickness ?? 1, w = n.params.width ?? 10;
    if (!s.bends.length) continue;
    const key = all.length > 1 ? `-${n.id}` : '', metal = getMaterial(n.material).name;
    const angles = [...new Set(s.bends.map((b) => fmt(b.angle, 1)))], radii = [...new Set(s.bends.map((b) => fmt(b.radius, 1)))];
    c.issues.push({
      id: `sheet-stock${key}`, rule: 'sheet-stock', severity: 'info',
      title: `Bent from ${fmt(t, 1)} mm sheet, ${fmt(s.flat, 1)} × ${fmt(w, 1)} mm flat`,
      detail: `Cut a flat piece ${fmt(s.flat, 1)} × ${fmt(w, 1)} mm, then bend it ${s.bends.length === 1 ? 'once' : `${s.bends.length} times`}: ${angles.join('°, ')}° with ${radii.join(', ')} mm inside radius. The flat length is measured where the metal neither stretches nor shrinks, ${fmt(s.bends[0].neutral, 2)} mm from the inside of the bend.`,
    });
    const least = (BEND_MIN[n.material] ?? 1) * t;
    const tight = s.bends.filter((b) => b.radius < least - 1e-6);
    if (tight.length) {
      const r = Math.ceil(least * 2) / 2, room = s.bends.every((b) => b.most >= r) && !sheetOf({ ...n.params, bend_radius: r, bend_radii: [] }).problem;
      c.issues.push({
        id: `tight-bend${key}`, rule: 'tight-bend', severity: 'warning',
        title: `${tight.length === 1 ? 'A bend' : `${tight.length} bends`} tight enough to crack`,
        detail: `${metal} ${fmt(t, 1)} mm thick is usually bent to an inside radius of at least ${fmt(least, 1)} mm (${fmt(least / t, 1)} × its thickness); the ${tight.length === 1 ? 'bend here is' : 'tightest here is'} ${fmt(Math.min(...tight.map((b) => b.radius)), 1)} mm. ${/aluminum/.test(n.material) ? 'Mild steel bends to 1 × its thickness.' : 'Use a larger radius or thinner sheet.'}`,
        ...(room ? { fix: { label: `Bend to ${fmt(r, 1)} mm radius`, change: `${n.name}: inside radius of every bend ${radii.join(', ')} → ${fmt(r, 1)} mm`, part: { id: n.id, params: { bend_radius: r, bend_radii: undefined } } } } : {}),
      });
    }
    // the machine holds each side across the gap of its lower tool
    const short = s.sides.map((L, i) => ({ L, i, need: 3 * t + Math.max(...s.bends.filter((b) => b.corner === i || b.corner === i + 1).map((b) => b.radius)) })).filter((x) => x.L < x.need - 1e-6);
    if (short.length) {
      const x = short[0];
      c.issues.push({
        id: `short-side${key}`, rule: 'short-side', severity: 'warning',
        title: `A side too short to hold while it is bent`,
        detail: `Side ${x.i + 1} is ${fmt(x.L, 1)} mm long. A bending machine needs about ${fmt(x.need, 1)} mm (3 × the thickness plus the inside radius) to hold on to. Make it longer, or bend it longer and trim it afterwards.`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Reach (machining)
// ---------------------------------------------------------------------------

function reach(c: Ctx) {
  const { bvh, S } = c;
  const masks = new Uint8Array(S.count);
  for (let i = 0; i < S.count; i++) {
    const p = pt(S.p, i), n = pt(S.n, i);
    const o = add(p, n, 0.02);
    AXIS_DIRS.forEach((k, bit) => {
      const d = DIR[k];
      if (dot(n, d) < -0.02) return;
      if (!bvh.blocked(o, d, 1e-4)) masks[i] |= 1 << bit;
    });
  }
  const none: number[] = [];
  for (let i = 0; i < S.count; i++) if (!masks[i]) none.push(i);
  for (const g of regions(S, none).filter((g) => g.length * S.cell > 1).slice(0, 4)) {
    c.issues.push({
      id: `unreachable:${key(pt(S.p, g[0]))}`, rule: 'unreachable', severity: 'error',
      title: `${fmt(g.length * S.cell, 0)} mm² a 3-axis mill cannot reach`,
      detail: 'No straight cutter can get to these faces from any side: they are under an overhang or inside a closed space. Open them up to one side, split the part in two and join the halves, or plan for 5-axis machining or EDM.',
      at: pt(S.p, g[0]), ...marksOf(S, g),
    });
  }
  // the fewest sides to cut from so every face that can be reached is
  const need = [...new Set(Array.from(masks).filter((m) => m))];
  let best: number[] = [];
  for (let k = 1; k <= 6 && !best.length && need.length; k++) {
    for (let set = 0; set < 64; set++) {
      if (popcount(set) !== k) continue;
      if (need.every((m) => m & set)) { best = AXIS_DIRS.map((_, b) => b).filter((b) => set & (1 << b)); break; }
    }
  }
  const setups = best.map((b) => AXIS_DIRS[b]);
  c.report.setups = setups;
  if (setups.length >= 3) {
    c.issues.push({
      id: 'setups', rule: 'setups', severity: 'info',
      title: `Needs ${setups.length} setups`,
      detail: `The part has to be clamped ${setups.length} times, to cut from the ${listOf(setups.map((s) => FACE_NAME[s]))}. Each setup adds time and a chance of misalignment; features that face the same way are cut in one.`,
    });
  }
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

/** Overhang that needs support when printed with `up` pointing up: area, mm², and the samples. */
function supportFor(c: Ctx, up: AxisDir): { area: number; idx: number[]; bed: number } {
  const { S, bvh } = c;
  const u = DIR[up];
  let floor = Infinity;
  for (let i = 0; i < bvh.tri.length; i += 3) floor = Math.min(floor, bvh.tri[i] * u[0] + bvh.tri[i + 1] * u[1] + bvh.tri[i + 2] * u[2]);
  const over: number[] = [];
  let bed = 0;
  for (let i = 0; i < S.count; i++) {
    const n = pt(S.n, i);
    const cz = dot(n, u);
    const hgt = dot(pt(S.p, i), u) - floor;
    if (hgt < 0.3) { if (cz < -0.999) bed++; continue; }
    if (cz < -Math.SQRT1_2) over.push(i);
  }
  // small overhangs (the top of a hole, a short bridge) print without support
  const kept = regions(S, over).filter((g) => extent(S, g) >= 6).flat();
  return { area: kept.length * S.cell, idx: kept, bed: bed * S.cell };
}

function overhangs(c: Ctx) {
  const cur = supportFor(c, c.up);
  c.report.supportArea = Math.round(cur.area);
  if (cur.area < 25) return;
  let best: { dir: AxisDir; area: number; bed: number } = { dir: c.up, area: cur.area, bed: cur.bed };
  for (const dir of AXIS_DIRS) {
    if (dir === c.up) continue;
    const s = supportFor(c, dir);
    if (s.area < best.area - 2 * c.S.cell || (Math.abs(s.area - best.area) <= 2 * c.S.cell && s.bed > best.bed)) best = { dir, area: s.area, bed: s.bed };
  }
  c.issues.push({
    id: 'overhang', rule: 'overhang', severity: 'warning',
    title: `Needs support under ${fmt(cur.area, 0)} mm²`,
    detail: 'These faces lean out more than 45° with nothing under them, so the printer has to build support material there, which uses more filament and leaves a rough surface where it is broken off.',
    at: pt(c.S.p, cur.idx[0]), ...marksOf(c.S, cur.idx),
    fix: best.dir !== c.up && best.area < cur.area * 0.5 ? {
      label: `Print it ${FACE_NAME[OPPOSITE[best.dir]]} face down`,
      change: `Support ${fmt(cur.area, 0)} → ${fmt(best.area, 0)} mm². The part itself does not change.`,
      make: { body: c.id, up: best.dir },
    } : undefined,
  });
}

function printSize(c: Ctx) {
  const size = [0, 1, 2].map((k) => c.bvh.max[k] - c.bvh.min[k]);
  const biggest = Math.max(...size);
  if (biggest <= PRINT_VOLUME) return;
  c.issues.push({
    id: 'too-big', rule: 'too-big', severity: 'error',
    title: `${fmt(biggest, 0)} mm long: too big for a printer`,
    detail: `A typical desktop printer builds up to ${PRINT_VOLUME} × ${PRINT_VOLUME} × ${PRINT_VOLUME} mm. Split the part and join the pieces with pins, screws or glue, or have it printed on a large-format machine.`,
  });
}

// ---------------------------------------------------------------------------
// Moulding
// ---------------------------------------------------------------------------

/** Samples hidden from both halves of a mould that opens along `axis`. */
function hiddenFrom(c: Ctx, axis: Vec3): number[] {
  const { S, bvh } = c;
  const out: number[] = [];
  const back = neg(axis);
  for (let i = 0; i < S.count; i++) {
    const p = pt(S.p, i), n = pt(S.n, i);
    const o = add(p, n, 0.02);
    const fromTop = dot(n, axis) >= -0.02 && !bvh.blocked(o, axis, 1e-4);
    if (fromTop) continue;
    const fromBottom = dot(n, back) >= -0.02 && !bvh.blocked(o, back, 1e-4);
    if (!fromBottom) out.push(i);
  }
  return out;
}

function undercuts(c: Ctx) {
  const hidden = hiddenFrom(c, DIR[c.up]);
  const area = hidden.length * c.S.cell;
  if (area < 1) return;
  const axisName = (d: AxisDir) => d[1].toUpperCase();
  let better: { dir: AxisDir; area: number } | null = null;
  for (const dir of ['+z', '+x', '+y'] as AxisDir[]) {
    if (dir[1] === c.up[1]) continue;
    const a = hiddenFrom(c, DIR[dir]).length * c.S.cell;
    if (a < area * 0.2 && (!better || a < better.area)) better = { dir, area: a };
  }
  const groups = regions(c.S, hidden).filter((g) => g.length * c.S.cell > 1).slice(0, 4);
  groups.forEach((g, k) => {
    c.issues.push({
      id: `undercut:${key(pt(c.S.p, g[0]))}`, rule: 'undercut', severity: 'warning',
      title: `Undercut: ${fmt(g.length * c.S.cell, 0)} mm² hidden from the mould`,
      detail: `Neither half of the mould can pull away from these faces as it opens along ${axisName(c.up)}, so the tool needs a side action or a lifter, which adds to its cost. Reshape them so every face can be seen from above or below${better ? ', or open the mould along another axis' : ''}.`,
      at: pt(c.S.p, g[0]), ...marksOf(c.S, g),
      fix: k === 0 && better ? {
        label: `Open the mould along ${axisName(better.dir)}`,
        change: `Undercut area ${fmt(area, 0)} → ${fmt(better.area, 0)} mm². The part itself does not change.`,
        make: { body: c.id, up: better.dir },
      } : undefined,
    });
  });
}

function draft(c: Ctx) {
  const { S } = c;
  const u = DIR[c.up];
  const flat: number[] = [];
  // less than half a degree off the direction the mould opens
  for (let i = 0; i < S.count; i++) if (Math.abs(dot(pt(S.n, i), u)) < 0.0087) flat.push(i);
  const area = flat.length * S.cell;
  if (area < 5) return;
  c.issues.push({
    id: 'no-draft', rule: 'no-draft', severity: 'warning',
    title: `No draft on ${fmt(area, 0)} mm² of walls`,
    detail: 'These walls run straight along the direction the mould opens, so the part drags on the steel and scuffs as it is pushed out. Taper them by 1 to 2° (3° or more for a textured finish). Kerf cannot taper faces yet, so change them in the part\'s shape.',
    at: pt(S.p, flat[0]), ...marksOf(S, flat),
  });
}

// ---------------------------------------------------------------------------
// Sampling, regions and helpers
// ---------------------------------------------------------------------------

const G1 = 0.7548776662466927, G2 = 0.5698402909980532;

/** About `target` points spread evenly over the surface, each standing for the same area. */
function sampleSurface(bvh: TriangleBVH, target: number): Samples {
  let total = 0;
  for (let i = 0; i < bvh.count; i++) total += bvh.area[i];
  const cell = total / target;
  const P: number[] = [], N: number[] = [], TI: number[] = [];
  const T = bvh.tri;
  // triangles on the same plane form one face
  const face = new Int32Array(bvh.count);
  const planes = new Map<string, number>();
  for (let i = 0; i < bvh.count; i++) {
    const nx = bvh.normal[i * 3], ny = bvh.normal[i * 3 + 1], nz = bvh.normal[i * 3 + 2];
    const d = nx * T[i * 9] + ny * T[i * 9 + 1] + nz * T[i * 9 + 2];
    const k = `${nx.toFixed(3)},${ny.toFixed(3)},${nz.toFixed(3)},${d.toFixed(2)}`;
    let f = planes.get(k);
    if (f === undefined) planes.set(k, (f = i));
    face[i] = f;
  }
  const perFace = new Map<number, number>();
  for (let i = 0; i < bvh.count; i++) {
    const k = bvh.area[i] / cell;
    let m = Math.floor(k);
    if (k - m > hash01(i)) m++;
    const o = i * 9;
    for (let j = 0; j < m; j++) {
      let u = frac(1 / 3 + G1 * j), v = frac(1 / 3 + G2 * j);
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      for (let q = 0; q < 3; q++) P.push(T[o + q] + u * (T[o + 3 + q] - T[o + q]) + v * (T[o + 6 + q] - T[o + q]));
      N.push(bvh.normal[i * 3], bvh.normal[i * 3 + 1], bvh.normal[i * 3 + 2]);
      TI.push(i);
    }
    if (m) perFace.set(face[i], (perFace.get(face[i]) ?? 0) + m);
  }
  return {
    p: Float32Array.from(P), n: Float32Array.from(N), tri: Int32Array.from(TI), face, perFace, bvh,
    count: P.length / 3, cell, spacing: Math.sqrt(cell),
  };
}

/** Groups samples that lie close together. */
function regions(S: Samples, idx: number[]): number[][] {
  if (!idx.length) return [];
  const link = S.spacing * 2.5;
  const parent = idx.map((_, k) => k);
  const find = (k: number): number => { while (parent[k] !== k) k = parent[k] = parent[parent[k]]; return k; };
  const grid = new Map<string, number[]>();
  const cellOf = (i: number) => [0, 1, 2].map((q) => Math.floor(S.p[i * 3 + q] / link));
  idx.forEach((i, k) => {
    const cl = cellOf(i).join(',');
    const list = grid.get(cl) ?? [];
    list.push(k);
    grid.set(cl, list);
  });
  idx.forEach((i, k) => {
    const [x, y, z] = cellOf(i);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of grid.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
        if (j <= k) continue;
        const a = idx[j];
        const d = Math.hypot(S.p[i * 3] - S.p[a * 3], S.p[i * 3 + 1] - S.p[a * 3 + 1], S.p[i * 3 + 2] - S.p[a * 3 + 2]);
        if (d <= link) parent[find(j)] = find(k);
      }
    }
  });
  const out = new Map<number, number[]>();
  idx.forEach((i, k) => {
    const r = find(k);
    const list = out.get(r) ?? [];
    list.push(i);
    out.set(r, list);
  });
  return [...out.values()].sort((a, b) => b.length - a.length);
}

/** Dots every half millimetre or so along a line, over the given stretches of it. */
function dotsAlong(p: Vec3, d: Vec3, ranges: [number, number][]): number[] {
  const out: number[] = [];
  for (const [a, b] of ranges) {
    const n = Math.min(40, Math.max(2, Math.round((b - a) / 0.5)));
    for (let k = 0; k <= n; k++) {
      const s = a + ((b - a) * k) / n;
      out.push(round(p[0] + d[0] * s, 3), round(p[1] + d[1] * s, 3), round(p[2] + d[2] * s, 3));
    }
  }
  return out;
}

/** Largest side of the box around a group of samples. */
function extent(S: Samples, g: number[]): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of g) for (let q = 0; q < 3; q++) { lo[q] = Math.min(lo[q], S.p[i * 3 + q]); hi[q] = Math.max(hi[q], S.p[i * 3 + q]); }
  return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * How to show a group of samples: faces most of whose samples are in the group are
 * tinted whole; on the rest, the samples are shown as dots.
 */
function marksOf(S: Samples, g: number[], maxDots = 800, maxTris = 6000): { points: number[]; tris: number[] } {
  const hits = new Map<number, number>();
  for (const i of g) {
    const f = S.face[S.tri[i]];
    hits.set(f, (hits.get(f) ?? 0) + 1);
  }
  const whole = new Set<number>();
  for (const [f, k] of hits) if (k >= 0.6 * (S.perFace.get(f) ?? 1)) whole.add(f);
  const tris: number[] = [];
  const T = S.bvh.tri, N = S.bvh.normal;
  if (whole.size) {
    for (let t = 0; t < S.bvh.count && tris.length < maxTris * 9; t++) {
      if (!whole.has(S.face[t])) continue;
      // a hair off the surface along its normal, so the tint is not hidden in it
      for (let v = 0; v < 3; v++) for (let q = 0; q < 3; q++) tris.push(round(T[t * 9 + v * 3 + q] + N[t * 3 + q] * 0.03, 3));
    }
  }
  const loose = g.filter((i) => !whole.has(S.face[S.tri[i]]));
  const step = Math.max(1, Math.ceil(loose.length / maxDots));
  const points: number[] = [];
  for (let k = 0; k < loose.length; k += step) {
    const i = loose[k];
    for (let q = 0; q < 3; q++) points.push(round(S.p[i * 3 + q] + S.n[i * 3 + q] * 0.05, 3));
  }
  return { points, tris };
}

/** Every simple part in the body, with its frame in the body and whether it cuts. */
function placements(doc: Doc, bodyId: string, limit = 3000): Placement[] {
  const out: Placement[] = [];
  const walk = (id: string, M: Matrix4, cut: boolean) => {
    const n = doc.nodes[id];
    if (!n || out.length >= limit) return;
    if (n.kind === 'part') { out.push({ id, node: n, M, cut }); return; }
    if (n.kind === 'combine') {
      n.children.forEach((ch, k) => walk(ch, M.clone().multiply(localMatrix(getNode(doc, ch))), n.op === 'subtract' && k > 0 ? !cut : cut));
      return;
    }
    for (const inst of patternInstances(n.pattern)) for (const ch of n.children) walk(ch, M.clone().multiply(inst).multiply(localMatrix(getNode(doc, ch))), cut);
  };
  walk(bodyId, new Matrix4(), false);
  return out;
}

function axes(M: Matrix4): { centre: Vec3; a: Vec3; u: Vec3; v: Vec3 } {
  const e = M.elements;
  const a = unit([e[8], e[9], e[10]]), u = unit([e[0], e[1], e[2]]);
  const v: Vec3 = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
  return { centre: [e[12], e[13], e[14]], a, u, v };
}

function inProfile(contours: Vec2[][], p: Vec2): boolean {
  let inside = false;
  for (const ring of contours) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function signedArea(l: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) s += (l[j][0] - l[i][0]) * (l[j][1] + l[i][1]);
  return s / 2;
}

const pt = (a: Float32Array, i: number): Vec3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const add = (p: Vec3, d: Vec3, s: number): Vec3 => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
function unit(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function unit2(v: Vec2): Vec2 | null {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-9 ? [v[0] / l, v[1] / l] : null;
}
const minOf = (g: number[], a: Float32Array) => g.reduce((m, i) => Math.min(m, a[i]), Infinity);
const frac = (x: number) => x - Math.floor(x);
const hash01 = (i: number) => frac(Math.sin(i * 12.9898 + 78.233) * 43758.5453);
const popcount = (x: number) => { let n = 0; while (x) { n += x & 1; x >>= 1; } return n; };
const key = (p: Vec3) => p.map((v) => Math.round(v)).join(',');
const round = (v: number, digits = 4) => {
  const x = Number(v.toFixed(digits));
  return Object.is(x, -0) ? 0 : x;
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: number, digits = 2) => {
  const x = Number(v.toFixed(digits));
  return Math.abs(x) >= 1000 ? x.toLocaleString('en-GB') : String(x);
};
function listOf(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
