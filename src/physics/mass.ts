/**
 * Mass, centre of mass and inertia of closed triangle meshes, for Physics.
 *
 * Volume integrals over the mesh by the divergence theorem (Eberly,
 * "Polyhedral Mass Properties"), so a part's mass and how it spins come from
 * its real shape: a gear is lighter than its outline, a hollow wheel spins up
 * faster than a solid one. Lengths in mm, density in kg/mm³, inertia in kg·mm².
 */

export type V3 = [number, number, number];
/** Row-major 3×3. */
export type M3 = [number, number, number, number, number, number, number, number, number];

/**
 * Density-weighted volume integrals about a reference point: ∫1, ∫x, ∫y, ∫z,
 * ∫x², ∫y², ∫z², ∫xy, ∫yz, ∫zx. They add up across meshes.
 */
export type Integrals = number[];

export interface MassProps {
  mass: number;
  com: V3;
  /** About the centre of mass, world axes. */
  inertia: M3;
}

/** Integrals of one mesh (world mm), about `ref`, times `density`. */
export function meshIntegrals(positions: ArrayLike<number>, indices: ArrayLike<number>, density: number, ref: V3): Integrals {
  const I = new Array(10).fill(0);
  const sub = (w0: number, w1: number, w2: number) => {
    const t0 = w0 + w1;
    const f1 = t0 + w2;
    const t1 = w0 * w0;
    const t2 = t1 + w1 * t0;
    const f2 = t2 + w2 * f1;
    const f3 = w0 * t1 + w1 * t2 + w2 * f2;
    return { f1, f2, f3, g0: f2 + w0 * (f1 + w0), g1: f2 + w1 * (f1 + w1), g2: f2 + w2 * (f1 + w2) };
  };
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const x0 = positions[a] - ref[0], y0 = positions[a + 1] - ref[1], z0 = positions[a + 2] - ref[2];
    const x1 = positions[b] - ref[0], y1 = positions[b + 1] - ref[1], z1 = positions[b + 2] - ref[2];
    const x2 = positions[c] - ref[0], y2 = positions[c + 1] - ref[1], z2 = positions[c + 2] - ref[2];
    const a1 = x1 - x0, b1 = y1 - y0, c1 = z1 - z0;
    const a2 = x2 - x0, b2 = y2 - y0, c2 = z2 - z0;
    const d0 = b1 * c2 - b2 * c1, d1 = a2 * c1 - a1 * c2, d2 = a1 * b2 - a2 * b1;
    const X = sub(x0, x1, x2), Y = sub(y0, y1, y2), Z = sub(z0, z1, z2);
    I[0] += d0 * X.f1;
    I[1] += d0 * X.f2;
    I[2] += d1 * Y.f2;
    I[3] += d2 * Z.f2;
    I[4] += d0 * X.f3;
    I[5] += d1 * Y.f3;
    I[6] += d2 * Z.f3;
    I[7] += d0 * (y0 * X.g0 + y1 * X.g1 + y2 * X.g2);
    I[8] += d1 * (z0 * Y.g0 + z1 * Y.g1 + z2 * Y.g2);
    I[9] += d2 * (x0 * Z.g0 + x1 * Z.g1 + x2 * Z.g2);
  }
  const mult = [1 / 6, 1 / 24, 1 / 24, 1 / 24, 1 / 60, 1 / 60, 1 / 60, 1 / 120, 1 / 120, 1 / 120];
  return I.map((v, i) => v * mult[i] * density);
}

export function addIntegrals(a: Integrals, b: Integrals): Integrals {
  return a.map((v, i) => v + b[i]);
}

/** Mass properties from integrals taken about `ref`. */
export function massFrom(I: Integrals, ref: V3): MassProps {
  const mass = I[0];
  if (!(mass > 0)) return { mass: 0, com: [...ref] as V3, inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] };
  const cx = I[1] / mass, cy = I[2] / mass, cz = I[3] / mass;
  const xx = I[5] + I[6] - mass * (cy * cy + cz * cz);
  const yy = I[4] + I[6] - mass * (cz * cz + cx * cx);
  const zz = I[4] + I[5] - mass * (cx * cx + cy * cy);
  const xy = -(I[7] - mass * cx * cy);
  const yz = -(I[8] - mass * cy * cz);
  const xz = -(I[9] - mass * cz * cx);
  return { mass, com: [cx + ref[0], cy + ref[1], cz + ref[2]], inertia: [xx, xy, xz, xy, yy, yz, xz, yz, zz] };
}

/** Mass properties of one mesh. */
export function meshMass(positions: ArrayLike<number>, indices: ArrayLike<number>, density: number): MassProps {
  const ref = centreOf(positions);
  return massFrom(meshIntegrals(positions, indices, density, ref), ref);
}

/** The middle of a point list's bounding box. */
export function centreOf(positions: ArrayLike<number>): V3 {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], positions[i + k]);
      hi[k] = Math.max(hi[k], positions[i + k]);
    }
  }
  return lo[0] === Infinity ? [0, 0, 0] : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
}

/** Moment of inertia about a unit axis through the centre of mass. */
export function aboutAxis(I: M3, a: V3): number {
  return a[0] * (I[0] * a[0] + I[1] * a[1] + I[2] * a[2])
    + a[1] * (I[3] * a[0] + I[4] * a[1] + I[5] * a[2])
    + a[2] * (I[6] * a[0] + I[7] * a[1] + I[8] * a[2]);
}

/**
 * Principal moments and axes of a symmetric 3×3 (Jacobi rotations). The axes are
 * the columns of `axes`, a proper rotation (determinant +1).
 */
export function principal(I: M3): { moments: V3; axes: M3 } {
  const a = [[I[0], I[1], I[2]], [I[3], I[4], I[5]], [I[6], I[7], I[8]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    const scale = Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]);
    if (off <= 1e-14 * Math.max(scale, 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const det = v[0][0] * (v[1][1] * v[2][2] - v[1][2] * v[2][1]) - v[0][1] * (v[1][0] * v[2][2] - v[1][2] * v[2][0]) + v[0][2] * (v[1][0] * v[2][1] - v[1][1] * v[2][0]);
  if (det < 0) for (let k = 0; k < 3; k++) v[k][2] = -v[k][2];
  return {
    moments: [Math.max(a[0][0], 0), Math.max(a[1][1], 0), Math.max(a[2][2], 0)],
    axes: [v[0][0], v[0][1], v[0][2], v[1][0], v[1][1], v[1][2], v[2][0], v[2][1], v[2][2]],
  };
}

/** Quaternion [x, y, z, w] of a rotation matrix (row-major). */
export function quatOf(m: M3): [number, number, number, number] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = m;
  const tr = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

/** Adds a thin spinning disc's inertia (moment `J` about unit axis `a`), for a motor's armature. */
export function addDisc(I: M3, a: V3, J: number): M3 {
  const out = [...I] as M3;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[r * 3 + c] += J * a[r] * a[c] + (J / 2) * ((r === c ? 1 : 0) - a[r] * a[c]);
  }
  return out;
}
