import type { Manifold } from 'manifold-3d';
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Doc, Vec3 } from './types';
import { getNode, worldMatrix } from './doc';
import { knownKg } from './components';
import { getMaterial } from './materials';
import { GeometryEngine, toMat4 } from './kernel';

export interface MassProperties {
  /** mm³ */
  volume: number;
  /** mm² */
  area: number;
  /** grams */
  mass: number;
  density: number;
  materialName: string;
  bboxMin: Vec3;
  bboxMax: Vec3;
  size: Vec3;
  centerOfMass: Vec3;
  triangles: number;
}

const r3 = (v: number, d = 3) => {
  const x = Number(v.toFixed(d));
  return Object.is(x, -0) ? 0 : x;
};

/** Centre of mass of a closed triangle mesh, in the solid's own frame. */
export function centroid(m: Manifold): Vector3 {
  const mesh = m.getMesh();
  const P = mesh.vertProperties, n = mesh.numProp, T = mesh.triVerts;
  let vol = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < T.length; i += 3) {
    const a = T[i] * n, b = T[i + 1] * n, c = T[i + 2] * n;
    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const bx = P[b], by = P[b + 1], bz = P[b + 2];
    const cxx = P[c], cyy = P[c + 1], czz = P[c + 2];
    const v = (ax * (by * czz - bz * cyy) - ay * (bx * czz - bz * cxx) + az * (bx * cyy - by * cxx)) / 6;
    vol += v;
    cx += v * (ax + bx + cxx) / 4;
    cy += v * (ay + by + cyy) / 4;
    cz += v * (az + bz + czz) / 4;
  }
  if (Math.abs(vol) < 1e-12) return new Vector3();
  return new Vector3(cx / vol, cy / vol, cz / vol);
}

export function massProperties(doc: Doc, id: string, local: Manifold): MassProperties {
  const n = getNode(doc, id);
  const mat = getMaterial(n.material), kg = knownKg(doc, id);
  const wm = worldMatrix(doc, id);
  const world = local.transform(toMat4(wm));
  try {
    const box = world.boundingBox();
    const volume = local.volume();
    const com = centroid(local).applyMatrix4(wm);
    return {
      volume: r3(volume, 2),
      area: r3(local.surfaceArea(), 2),
      mass: r3(kg !== null ? kg * 1000 : (volume / 1000) * mat.density, 3),
      density: mat.density,
      materialName: mat.name,
      bboxMin: box.min.map((v) => r3(v)) as Vec3,
      bboxMax: box.max.map((v) => r3(v)) as Vec3,
      size: [r3(box.max[0] - box.min[0]), r3(box.max[1] - box.min[1]), r3(box.max[2] - box.min[2])],
      centerOfMass: [r3(com.x), r3(com.y), r3(com.z)],
      triangles: local.numTri(),
    };
  } finally {
    world.delete();
  }
}

export interface Interference {
  a: string;
  b: string;
  /** Overlapping volume in mm³. */
  volume: number;
}

function boxesOverlap(a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }, pad = 0): boolean {
  for (let i = 0; i < 3; i++) if (a.max[i] + pad < b.min[i] || b.max[i] + pad < a.min[i]) return false;
  return true;
}

/** Pairs of bodies that overlap by more than a tiny tolerance. */
export function findInterference(doc: Doc, engine: GeometryEngine, ids: string[]): Interference[] {
  const solids = ids.map((id) => ({ id, m: engine.worldSolid(doc, id) })).filter((s) => s.m) as { id: string; m: Manifold }[];
  const out: Interference[] = [];
  try {
    const boxes = solids.map((s) => s.m.boundingBox());
    for (let i = 0; i < solids.length; i++) {
      for (let j = i + 1; j < solids.length; j++) {
        if (!boxesOverlap(boxes[i], boxes[j])) continue;
        if (joinedByRoute(doc, solids[i].id, solids[j].id)) continue;
        const x = solids[i].m.intersect(solids[j].m);
        const v = x.volume();
        x.delete();
        if (v > 1e-3) out.push({ a: solids[i].id, b: solids[j].id, volume: r3(v, 3) });
      }
    }
  } finally {
    for (const s of solids) s.m.delete();
  }
  return out;
}

/** A routed cable and a body at one of its ends are meant to touch (a wire soldered to a terminal). */
function joinedByRoute(doc: Doc, a: string, b: string): boolean {
  const ends = (id: string) => {
    const t = doc.nodes[id]?.route;
    return t ? [t.from.body, t.to.body] : [];
  };
  return ends(a).includes(b) || ends(b).includes(a);
}

/** Smallest gap between two bodies, up to searchLength (mm). Returns 0 when they touch or overlap. */
export function clearance(doc: Doc, engine: GeometryEngine, a: string, b: string, searchLength = 100): number | null {
  const A = engine.worldSolid(doc, a);
  const B = engine.worldSolid(doc, b);
  try {
    if (!A || !B) return null;
    const ov = A.intersect(B);
    const overlap = ov.volume();
    ov.delete();
    if (overlap > 1e-6) return 0;
    const g = A.minGap(B, searchLength);
    return g >= searchLength ? null : r3(g, 3);
  } finally {
    A?.delete();
    B?.delete();
  }
}

/** Converts a solid to a renderable geometry with sharp edges kept sharp. */
export function toBufferGeometry(m: Manifold, creaseAngleDeg = 30): BufferGeometry {
  const mesh = m.getMesh();
  const n = mesh.numProp;
  const P = mesh.vertProperties;
  const positions = new Float32Array((P.length / n) * 3);
  for (let i = 0, j = 0; i < P.length; i += n, j += 3) {
    positions[j] = P[i];
    positions[j + 1] = P[i + 1];
    positions[j + 2] = P[i + 2];
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  g.setIndex(new BufferAttribute(new Uint32Array(mesh.triVerts), 1));
  const creased = toCreasedNormals(g, (creaseAngleDeg * Math.PI) / 180);
  g.dispose();
  creased.computeBoundingBox();
  creased.computeBoundingSphere();
  return creased;
}

/** World-space triangle positions for export. */
export function worldTriangles(m: Manifold, world: Matrix4): Float32Array {
  const mesh = m.getMesh();
  const n = mesh.numProp, P = mesh.vertProperties, T = mesh.triVerts;
  const out = new Float32Array(T.length * 3);
  const v = new Vector3();
  for (let i = 0; i < T.length; i++) {
    const k = T[i] * n;
    v.set(P[k], P[k + 1], P[k + 2]).applyMatrix4(world);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  return out;
}
