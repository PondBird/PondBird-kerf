import type { Manifold } from 'manifold-3d';
import { Matrix4, Vector3 } from 'three';
import type { FaceRef, Vec3 } from '../core/types';

export interface PlanarFace {
  normal: Vector3;
  offset: number;
  area: number;
  centroid: Vector3;
  /** Triangle corners in the body's local frame, 9 numbers per triangle. */
  tris: number[];
}

const NORMAL_TOL = 0.9995;
const OFFSET_TOL = 0.02;

/** Groups the solid's triangles into flat faces (curved surfaces are skipped). */
export function planarFaces(solid: Manifold): PlanarFace[] {
  const mesh = solid.getMesh();
  const P = mesh.vertProperties, n = mesh.numProp, T = mesh.triVerts;
  // faceID is only unique within one source mesh, so key by (original mesh, faceID).
  const byId = new Map<string, number[]>();
  const ids = mesh.faceID;
  const runIndex = mesh.runIndex, runOriginal = mesh.runOriginalID;
  let run = 0;
  for (let t = 0; t < T.length / 3; t++) {
    while (runIndex && run + 1 < runIndex.length && t * 3 >= runIndex[run + 1]) run++;
    const source = runOriginal && runOriginal.length ? runOriginal[Math.min(run, runOriginal.length - 1)] : 0;
    const key = `${source}:${ids && ids.length ? Number(ids[t]) : t}`;
    let list = byId.get(key);
    if (!list) byId.set(key, (list = []));
    list.push(t);
  }
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), cr = new Vector3();
  const faces: PlanarFace[] = [];
  let skippedArea = 0;
  for (const list of byId.values()) {
    const normal = new Vector3();
    const centroid = new Vector3();
    let area = 0;
    const tris: number[] = [];
    const normals: Vector3[] = [];
    for (const t of list) {
      const ia = T[t * 3] * n, ib = T[t * 3 + 1] * n, ic = T[t * 3 + 2] * n;
      a.set(P[ia], P[ia + 1], P[ia + 2]);
      b.set(P[ib], P[ib + 1], P[ib + 2]);
      c.set(P[ic], P[ic + 1], P[ic + 2]);
      cr.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
      const ar = cr.length() / 2;
      if (ar < 1e-12) continue;
      normals.push(cr.clone().normalize());
      normal.add(cr);
      area += ar;
      centroid.addScaledVector(a.clone().add(b).add(c).divideScalar(3), ar);
      tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
    if (area < 1e-9) continue;
    normal.normalize();
    if (normals.some((v) => v.dot(normal) < NORMAL_TOL)) { skippedArea += area; continue; } // curved
    centroid.divideScalar(area);
    faces.push({ normal, offset: normal.dot(centroid), area, centroid, tris });
  }
  // Manifold may split one flat face into several ids; merge coplanar ones.
  const merged: PlanarFace[] = [];
  for (const f of faces) {
    const m = merged.find((g) => g.normal.dot(f.normal) > NORMAL_TOL && Math.abs(g.offset - f.offset) < OFFSET_TOL);
    if (m) {
      m.centroid.multiplyScalar(m.area).addScaledVector(f.centroid, f.area).divideScalar(m.area + f.area);
      m.area += f.area;
      m.tris.push(...f.tris);
    } else merged.push(f);
  }
  // Curved surfaces are made of narrow flat facets; leave those out so picks and
  // side lookups only see real faces.
  const total = merged.reduce((a, f) => a + f.area, 0) + skippedArea;
  return merged.filter((f) => f.area >= total * 0.003);
}

export function matchFace(faces: PlanarFace[], ref: FaceRef): PlanarFace | undefined {
  const n = new Vector3(...ref.normal).normalize();
  return faces.find((f) => f.normal.dot(n) > NORMAL_TOL && Math.abs(f.offset - ref.offset) < OFFSET_TOL * 5);
}

const r = (v: number, d = 5) => {
  const x = Number(v.toFixed(d));
  return Object.is(x, -0) ? 0 : x;
};

export function toFaceRef(f: PlanarFace): FaceRef {
  return { normal: [r(f.normal.x), r(f.normal.y), r(f.normal.z)], offset: r(f.offset, 4) };
}

/** Face hit by a click, given the hit point and normal in the body's local frame. */
export function faceAt(faces: PlanarFace[], localPoint: Vector3, localNormal: Vector3): PlanarFace | undefined {
  let best: PlanarFace | undefined;
  let bestD = Infinity;
  for (const f of faces) {
    if (f.normal.dot(localNormal) < 0.99) continue;
    const d = Math.abs(f.normal.dot(localPoint) - f.offset);
    if (d < bestD) { bestD = d; best = f; }
  }
  return bestD < 0.05 ? best : undefined;
}

export type Side = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

/**
 * Finds the flat face whose outward normal points along a world direction.
 * Without `at`, picks the outermost such face; with `at`, the one whose plane
 * is closest to that world coordinate along the direction's axis.
 */
export function faceBySide(faces: PlanarFace[], bodyWorld: Matrix4, side: Side, at?: number): PlanarFace {
  const axis = side[1] as 'x' | 'y' | 'z';
  const sign = side[0] === '+' ? 1 : -1;
  const dir = new Vector3(axis === 'x' ? sign : 0, axis === 'y' ? sign : 0, axis === 'z' ? sign : 0);
  const rot = new Matrix4().extractRotation(bodyWorld);
  const candidates = faces
    .map((f) => ({ f, wn: f.normal.clone().applyMatrix4(rot), wc: f.centroid.clone().applyMatrix4(bodyWorld) }))
    .filter((c) => c.wn.dot(dir) > 0.999);
  if (!candidates.length) throw new Error(`The body has no flat face facing ${side}`);
  if (at === undefined) {
    candidates.sort((p, q) => q.wc.dot(dir) - p.wc.dot(dir) || q.f.area - p.f.area);
    return candidates[0].f;
  }
  candidates.sort((p, q) => Math.abs(p.wc[axis] - at) - Math.abs(q.wc[axis] - at) || q.f.area - p.f.area);
  const best = candidates[0];
  if (Math.abs(best.wc[axis] - at) > 0.5) {
    const options = [...new Set(candidates.map((c) => r(c.wc[axis], 3)))].join(', ');
    throw new Error(`No ${side} face at ${axis} = ${at}. Faces facing ${side} are at ${axis} = ${options}`);
  }
  return best.f;
}

export function describeFace(f: PlanarFace, bodyWorld: Matrix4): { normal: Vec3; center: Vec3; area_mm2: number } {
  const rot = new Matrix4().extractRotation(bodyWorld);
  const n = f.normal.clone().applyMatrix4(rot);
  const c = f.centroid.clone().applyMatrix4(bodyWorld);
  return { normal: [r(n.x, 3), r(n.y, 3), r(n.z, 3)], center: [r(c.x, 3), r(c.y, 3), r(c.z, 3)], area_mm2: r(f.area, 2) };
}
