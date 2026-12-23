/**
 * Getting parts ready for the printer: each body is turned onto the face that
 * needs the least support and sits most firmly on the bed, then the parts are
 * packed onto as few build plates as they need.
 */
import type { Manifold } from 'manifold-3d';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { kernel, toMat4, type GeometryEngine } from '../kernel';
import type { AxisDir, Doc } from '../types';
import { getNode, worldMatrix } from '../doc';
import { worldTriangles } from '../analysis';
import type { Printer } from './printers';

export type Orient = 'best' | 'as-is';

export interface PrintItem {
  id: string;
  copies: number;
  orient: Orient;
}

export interface Placed {
  body: string;
  name: string;
  copy: number;
  plate: number;
  /** World coordinates of the design to plate coordinates (bed corner at 0, 0; bed surface z = 0). */
  matrix: Matrix4;
  /** Size on the plate, mm. */
  size: [number, number, number];
  /** Footprint corner on the plate. */
  x: number;
  y: number;
  /** Area that needs support underneath, mm², and area resting on the bed, mm². */
  support: number;
  base: number;
  /** How it was turned, in words: "as modelled", "on its back", … */
  how: string;
}

export interface PlateLayout {
  plates: Placed[][];
  /** Parts that do not fit the printer at all, even turned. */
  tooBig: Array<{ body: string; name: string; size: [number, number, number] }>;
  notes: string[];
}

const SPACING = 6;
const MARGIN = 6;

interface Tri { n: Vector3; c: Vector3; area: number; v: [Vector3, Vector3, Vector3] }

function triangles(m: Manifold): Tri[] {
  const t = worldTriangles(m, new Matrix4());
  const out: Tri[] = [];
  for (let i = 0; i < t.length; i += 9) {
    const a = new Vector3(t[i], t[i + 1], t[i + 2]), b = new Vector3(t[i + 3], t[i + 4], t[i + 5]), c = new Vector3(t[i + 6], t[i + 7], t[i + 8]);
    const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a));
    const area = n.length() / 2;
    if (area < 1e-9) continue;
    out.push({ n: n.normalize(), c: a.clone().add(b).add(c).divideScalar(3), area, v: [a, b, c] });
  }
  return out;
}

/** How a part prints standing on the face whose outward normal is `down`. */
export function scoreOrientation(tris: Tri[], down: Vector3) {
  const up = down.clone().negate();
  let lo = Infinity, hi = -Infinity;
  for (const t of tris) for (const v of t.v) { const h = v.dot(up); lo = Math.min(lo, h); hi = Math.max(hi, h); }
  let support = 0, base = 0;
  for (const t of tris) {
    const cz = t.n.dot(up);
    const h = Math.min(t.v[0].dot(up), t.v[1].dot(up), t.v[2].dot(up)) - lo;
    if (h < 0.05 && cz < -0.999) { base += t.area; continue; }
    if (h > 0.3 && cz < -Math.SQRT1_2) support += t.area * -cz;
  }
  const height = hi - lo;
  return { support, base, height, score: support + 4000 / (10 + base) + 0.8 * height };
}

/** Candidate faces to stand on: the six axis directions and the biggest flat faces. */
function candidates(tris: Tri[]): Vector3[] {
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(([x, y, z]) => new Vector3(x, y, z));
  const bins = new Map<string, { n: Vector3; area: number }>();
  for (const t of tris) {
    const k = `${Math.round(t.n.x * 50)},${Math.round(t.n.y * 50)},${Math.round(t.n.z * 50)}`;
    const b = bins.get(k);
    if (b) { b.area += t.area; b.n.addScaledVector(t.n, t.area); } else bins.set(k, { n: t.n.clone().multiplyScalar(t.area), area: t.area });
  }
  const big = [...bins.values()].sort((a, b) => b.area - a.area).slice(0, 8).map((b) => b.n.normalize());
  for (const n of big) if (!dirs.some((d) => d.dot(n) > 0.9999)) dirs.push(n);
  return dirs;
}

const AXIS: Record<AxisDir, Vector3> = {
  '+x': new Vector3(1, 0, 0), '-x': new Vector3(-1, 0, 0), '+y': new Vector3(0, 1, 0),
  '-y': new Vector3(0, -1, 0), '+z': new Vector3(0, 0, 1), '-z': new Vector3(0, 0, -1),
};

function describeDown(down: Vector3): string {
  if (down.z < -0.999) return 'as modelled';
  if (down.z > 0.999) return 'upside down';
  if (Math.abs(down.z) < 1e-3) {
    if (down.x > 0.999) return 'on its right side';
    if (down.x < -0.999) return 'on its left side';
    if (down.y > 0.999) return 'on its back';
    if (down.y < -0.999) return 'on its front';
  }
  return 'on an angled face';
}

/** The turn about Z that makes the footprint's box smallest, so square parts line up with the bed. */
function bestSpin(points: Vector3[]): number {
  let best = 0, bestArea = Infinity;
  for (let deg = 0; deg < 90; deg += 5) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of points) {
      const x = c * p.x - s * p.y, y = s * p.x + c * p.y;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (area < bestArea - 1e-6) { bestArea = area; best = a; }
  }
  return best;
}

interface Oriented {
  body: string;
  name: string;
  /** World → oriented, with its lowest point at z = 0 and footprint corner at 0, 0. */
  matrix: Matrix4;
  size: [number, number, number];
  support: number;
  base: number;
  how: string;
}

/** Turns one body for printing. */
export function orientBody(doc: Doc, engine: GeometryEngine, id: string, orient: Orient): Oriented | null {
  const solid = engine.worldSolid(doc, id);
  if (!solid) return null;
  try {
    const tris = triangles(solid);
    if (!tris.length) return null;
    const node = getNode(doc, id);
    let down: Vector3;
    let how: string;
    if (orient === 'as-is') {
      down = new Vector3(0, 0, -1);
      how = 'as modelled';
    } else if (node.make?.process === 'print' && node.make.up) {
      // the side chosen in Manufacturing, in the body's own frame
      const up = AXIS[node.make.up].clone().transformDirection(worldMatrix(doc, id));
      down = up.negate();
      how = node.make.up === '+z' ? 'as set in Manufacturing' : `${FACE_DOWN[node.make.up]} down, as set in Manufacturing`;
    } else {
      let best: { d: Vector3; score: number } | null = null;
      const asIs = scoreOrientation(tris, new Vector3(0, 0, -1)).score - 5;
      for (const d of candidates(tris)) {
        const s = d.z < -0.999 ? asIs : scoreOrientation(tris, d).score;
        if (!best || s < best.score - 1e-6) best = { d, score: s };
      }
      down = best!.d;
      how = describeDown(down);
    }
    const s = scoreOrientation(tris, down);
    const tilt = new Quaternion().setFromUnitVectors(down, new Vector3(0, 0, -1));
    const rot = new Matrix4().makeRotationFromQuaternion(tilt);
    const pts: Vector3[] = [];
    for (const t of tris) for (const v of t.v) pts.push(v.clone().applyMatrix4(rot));
    const spin = new Matrix4().makeRotationZ(bestSpin(pts));
    const m = spin.multiply(rot);
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const t of tris) for (const v of t.v) { const p = v.clone().applyMatrix4(m); min.min(p); max.max(p); }
    const matrix = new Matrix4().makeTranslation(-min.x, -min.y, -min.z).multiply(m);
    const size: [number, number, number] = [max.x - min.x, max.y - min.y, max.z - min.z];
    return { body: id, name: node.name, matrix, size, support: s.support, base: s.base, how };
  } finally {
    solid.delete();
  }
}

const FACE_DOWN: Record<AxisDir, string> = { '+z': 'bottom', '-z': 'top', '+x': 'left face', '-x': 'right face', '+y': 'front', '-y': 'back' };

/**
 * Turns each body and packs the copies onto build plates, rows from the front
 * left, each plate's parts centred on the bed.
 */
export function layoutPlates(doc: Doc, engine: GeometryEngine, items: PrintItem[], printer: Printer, opts: { brim?: boolean } = {}): PlateLayout {
  const [W, D, H] = printer.bed;
  const gap = SPACING + (opts.brim ? 10 : 0);
  const usableW = W - 2 * MARGIN, usableD = D - 2 * MARGIN;
  const notes: string[] = [];
  const tooBig: PlateLayout['tooBig'] = [];
  const pieces: Array<Oriented & { copy: number; turned: boolean }> = [];
  for (const item of items) {
    const o = orientBody(doc, engine, item.id, item.orient);
    if (!o) continue;
    let turned = false;
    if (o.size[2] > H || (Math.min(o.size[0], o.size[1]) > Math.min(usableW, usableD)) || (Math.max(o.size[0], o.size[1]) > Math.max(usableW, usableD))) {
      tooBig.push({ body: o.body, name: o.name, size: o.size });
      continue;
    }
    // turn it a quarter so it fits the bed's long way
    if (o.size[0] > usableW || (o.size[1] > usableD)) turned = true;
    for (let c = 0; c < Math.max(1, Math.round(item.copies)); c++) pieces.push({ ...o, copy: c, turned });
  }
  // tallest rows first pack best
  pieces.sort((a, b) => Math.max(b.size[0], b.size[1]) - Math.max(a.size[0], a.size[1]));
  const plates: Placed[][] = [];
  let plate: Placed[] = [];
  let x = 0, y = 0, rowD = 0;
  const flush = () => { if (plate.length) plates.push(plate); plate = []; x = 0; y = 0; rowD = 0; };
  for (const p of pieces) {
    let w = p.size[0], d = p.size[1];
    let m = p.matrix.clone();
    if (p.turned) {
      m = new Matrix4().makeTranslation(d, 0, 0).multiply(new Matrix4().makeRotationZ(Math.PI / 2)).multiply(m);
      [w, d] = [d, w];
    }
    if (x > 0 && x + w > usableW) { x = 0; y += rowD + gap; rowD = 0; }
    if (y + d > usableD) flush();
    plate.push({
      body: p.body, name: p.name, copy: p.copy, plate: plates.length, matrix: m, size: [w, d, p.size[2]],
      x, y, support: p.support, base: p.base, how: p.how,
    });
    x += w + gap;
    rowD = Math.max(rowD, d);
  }
  flush();
  // centre each plate's parts on the bed
  for (const pl of plates) {
    const x1 = Math.max(...pl.map((p) => p.x + p.size[0])), y1 = Math.max(...pl.map((p) => p.y + p.size[1]));
    const ox = (W - x1) / 2, oy = (D - y1) / 2;
    for (const p of pl) {
      p.x += ox;
      p.y += oy;
      p.matrix = new Matrix4().makeTranslation(p.x, p.y, 0).multiply(p.matrix);
    }
  }
  for (const t of tooBig) {
    notes.push(`${t.name} is ${t.size.map((v) => Math.round(v)).join(' × ')} mm even turned its best way, more than the ${printer.name} builds (${printer.bed.join(' × ')} mm). Split it into pieces that join with pins or screws, or choose a bigger printer.`);
  }
  if (plates.length > 1) notes.push(`The parts need ${plates.length} build plates on the ${printer.name}.`);
  return { plates, tooBig, notes };
}

/** The parts of one plate, as one solid in plate coordinates. The caller deletes it. */
export function plateSolid(doc: Doc, engine: GeometryEngine, plate: Placed[]): Manifold | null {
  const parts: Manifold[] = [];
  for (const p of plate) {
    const s = engine.worldSolid(doc, p.body);
    if (!s) continue;
    parts.push(s.transform(toMat4(p.matrix)));
    s.delete();
  }
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  const u = kernel().Manifold.union(parts);
  for (const p of parts) p.delete();
  return u;
}

/** One solid per placed part, in plate coordinates, for a 3MF. The caller deletes them. */
export function plateParts(doc: Doc, engine: GeometryEngine, plate: Placed[]): Array<{ body: string; name: string; solid: Manifold }> {
  const out: Array<{ body: string; name: string; solid: Manifold }> = [];
  for (const p of plate) {
    const s = engine.worldSolid(doc, p.body);
    if (!s) continue;
    out.push({ body: p.body, name: p.copy ? `${p.name} (${p.copy + 1})` : p.name, solid: s.transform(toMat4(p.matrix)) });
    s.delete();
  }
  return out;
}

/** Bodies that are made by printing or can be: not library components, screws, cables or cutting tools. */
export function printableBodies(doc: Doc): string[] {
  return doc.order.filter((id) => {
    const n = doc.nodes[id];
    if (!n || !n.visible || n.component || n.cover || n.hardware) return false;
    if (n.kind === 'part' && (n.shape === 'hole' || n.shape === 'sweep')) return false;
    return true;
  });
}
