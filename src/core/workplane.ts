/**
 * A drawing grid on a face of a body, seen straight on from one of the
 * standard views: the top of a part from Top, its front from Front. The grid's
 * across and up directions are the screen's in that view, it starts at the
 * face's lower-left corner so squares count from the edge, and its spacing
 * suits the part's size.
 */
import { Vector3 } from 'three';
import type { GeometryEngine } from './kernel';
import type { Doc, Vec3 } from './types';
import { getNode } from './doc';
import { planarFaces } from '../sim/faces';

export type GridView = 'top' | 'bottom' | 'front' | 'back' | 'right' | 'left';

/** Outward normal of the face each view looks at, and the screen's right and up in that view. */
const AXES: Record<GridView, { n: Vec3; u: Vec3; v: Vec3; face: string }> = {
  top: { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], face: 'top' },
  bottom: { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0], face: 'bottom' },
  front: { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], face: 'front' },
  back: { n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1], face: 'back' },
  right: { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], face: 'right side' },
  left: { n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1], face: 'left side' },
};

export interface WorkPlane {
  view: GridView;
  body: string;
  /** "the top of Box", for messages. */
  label: string;
  /** World point at the face's lower-left corner: grid coordinates (0, 0). */
  origin: Vec3;
  normal: Vec3;
  /** Screen right and up, in the plane. */
  u: Vec3;
  v: Vec3;
  /** The face's extent in grid coordinates: [0, width] × [0, height]. */
  width: number;
  height: number;
  /** Where the grid lines run, in grid coordinates (multiples of step). */
  extent: { u0: number; u1: number; v0: number; v1: number };
  /** Spacing of the fine lines and of the stronger, labelled lines, mm. */
  step: number;
  major: number;
  /** True when the grid lies on a real flat face; false on a curved side, where it touches the part. */
  flat: boolean;
  /** The face's triangles in world space, for tinting it. */
  tris: number[];
}

const STEPS = [0.5, 1, 2, 5, 10, 20, 50, 100];

/** Fine spacing so the part spans at most about 50 squares, and the labelled spacing that goes with it. */
export function gridSpacing(size: number): { step: number; major: number } {
  const step = STEPS.find((s) => size / s <= 50) ?? 100;
  const major = step === 0.5 ? 5 : step <= 2 ? 10 : step <= 10 ? 50 : step * 5;
  return { step, major };
}

/** The drawing grid for a body seen from a view, or null when the body has no solid. */
export function workPlaneFor(doc: Doc, engine: GeometryEngine, body: string, view: GridView): WorkPlane | null {
  const solid = engine.worldSolid(doc, body);
  if (!solid) return null;
  try {
    const ax = AXES[view];
    const N = new Vector3(...ax.n), U = new Vector3(...ax.u), V = new Vector3(...ax.v);
    const bb = solid.boundingBox();
    // the body's outline along the grid's directions
    let bu0 = Infinity, bu1 = -Infinity, bv0 = Infinity, bv1 = -Infinity, top = -Infinity;
    for (const x of [bb.min[0], bb.max[0]]) for (const y of [bb.min[1], bb.max[1]]) for (const z of [bb.min[2], bb.max[2]]) {
      const c = new Vector3(x, y, z);
      bu0 = Math.min(bu0, c.dot(U)); bu1 = Math.max(bu1, c.dot(U));
      bv0 = Math.min(bv0, c.dot(V)); bv1 = Math.max(bv1, c.dot(V));
      top = Math.max(top, c.dot(N));
    }
    // the face: the biggest flat face looking this way, or the outermost when it is not much smaller;
    // not one of the thin facets a round side is made of
    const bounds = (tris: number[]) => {
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      const p = new Vector3();
      for (let i = 0; i < tris.length; i += 3) {
        p.set(tris[i], tris[i + 1], tris[i + 2]);
        u0 = Math.min(u0, p.dot(U)); u1 = Math.max(u1, p.dot(U));
        v0 = Math.min(v0, p.dot(V)); v1 = Math.max(v1, p.dot(V));
      }
      return { u0, u1, v0, v1 };
    };
    const facing = planarFaces(solid).filter((f) => f.normal.dot(N) > 0.999)
      .map((f) => ({ f, b: bounds(f.tris) }))
      .filter(({ b }) => b.u1 - b.u0 >= 0.15 * (bu1 - bu0) && b.v1 - b.v0 >= 0.15 * (bv1 - bv0));
    let face = facing[0];
    if (facing.length) {
      const biggest = facing.reduce((a, b) => (b.f.area > a.f.area ? b : a));
      const outer = facing.reduce((a, b) => (b.f.offset > a.f.offset + 1e-6 || (Math.abs(b.f.offset - a.f.offset) <= 1e-6 && b.f.area > a.f.area) ? b : a));
      face = outer.f.area >= 0.4 * biggest.f.area ? outer : biggest;
    }
    const offset = face ? face.f.offset : top;
    const { u0: fu0, u1: fu1, v0: fv0, v1: fv1 } = face ? face.b : { u0: bu0, u1: bu1, v0: bv0, v1: bv1 };
    const size = Math.max(bu1 - bu0, bv1 - bv0, 1);
    const { step, major } = gridSpacing(size);
    const margin = Math.max(2 * step, 0.12 * size);
    const down = (x: number) => Math.floor(x / step) * step, up = (x: number) => Math.ceil(x / step) * step;
    const origin = U.clone().multiplyScalar(fu0).addScaledVector(V, fv0).addScaledVector(N, offset);
    const r = (x: number) => Math.round(x * 1e6) / 1e6;
    const vec = (x: Vector3) => [r(x.x), r(x.y), r(x.z)] as Vec3;
    return {
      view, body,
      label: `the ${ax.face} of ${getNode(doc, body).name}`,
      origin: vec(origin), normal: ax.n, u: ax.u, v: ax.v,
      width: r(fu1 - fu0), height: r(fv1 - fv0),
      extent: { u0: down(bu0 - fu0 - margin), u1: up(bu1 - fu0 + margin), v0: down(bv0 - fv0 - margin), v1: up(bv1 - fv0 + margin) },
      step, major, flat: !!face,
      tris: face ? face.f.tris.slice() : [],
    };
  } finally {
    solid.delete();
  }
}

/** A short description of the spacing: "1 mm squares, a stronger line every 10 mm". */
export function spacingText(p: Pick<WorkPlane, 'step' | 'major'>): string {
  return `${p.step} mm squares, a stronger line every ${p.major} mm`;
}
