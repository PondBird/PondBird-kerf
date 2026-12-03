// Linear static finite element solver on a regular voxel grid.
// Units: mm, N, MPa. Every element is the same brick, so the element stiffness is
// computed once and the global system is solved matrix-free with preconditioned
// conjugate gradients.
//
// Elements are 8-node hexahedra with Wilson's incompatible modes (statically
// condensed), which removes the shear locking plain trilinear cubes show in
// bending, so beams and plates deflect realistically even with few elements
// through the thickness.

export interface FeaProblem {
  nx: number;
  ny: number;
  nz: number;
  /** Element edge lengths along X, Y, Z (mm). */
  h: [number, number, number];
  /** 1 where the voxel is solid; index i + nx * (j + ny * k). */
  solid: Uint8Array;
  /** Young's modulus (MPa) and Poisson's ratio. */
  E: number;
  nu: number;
  /** 1 for each grid node whose displacement is fixed. Grid nodes: (nx+1)(ny+1)(nz+1). */
  fixed: Uint8Array;
  /** Nodal forces, 3 per grid node (N). */
  forces: Float64Array;
  tolerance?: number;
  maxIterations?: number;
}

export interface FeaSolution {
  /** 3 per grid node (mm). */
  displacement: Float64Array;
  /** Von Mises stress per element (MPa), 0 for empty voxels. */
  elementStress: Float32Array;
  /** Von Mises stress averaged to grid nodes (MPa). */
  nodeStress: Float32Array;
  iterations: number;
  converged: boolean;
  relativeResidual: number;
}

// Node order in natural coordinates.
const NAT = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
];

function elasticity(nu: number): number[][] {
  const c = 1 / ((1 + nu) * (1 - 2 * nu));
  const a = c * (1 - nu), b = c * nu, s = c * (1 - 2 * nu) / 2;
  return [
    [a, b, b, 0, 0, 0],
    [b, a, b, 0, 0, 0],
    [b, b, a, 0, 0, 0],
    [0, 0, 0, s, 0, 0],
    [0, 0, 0, 0, s, 0],
    [0, 0, 0, 0, 0, s],
  ];
}

/** Strain-displacement rows for one scalar shape function's gradient (g = d/dx, d/dy, d/dz). */
function addBColumns(B: number[][], col: number, g: [number, number, number]) {
  const [gx, gy, gz] = g;
  // u_x
  B[0][col] += gx; B[3][col] += gy; B[5][col] += gz;
  // u_y
  B[1][col + 1] += gy; B[3][col + 1] += gx; B[4][col + 1] += gz;
  // u_z
  B[2][col + 2] += gz; B[4][col + 2] += gy; B[5][col + 2] += gx;
}

function zeros(r: number, c: number) {
  return Array.from({ length: r }, () => new Array(c).fill(0));
}

/** Compatible B matrix (6×24) for an hx × hy × hz brick at natural point (ξ, η, ζ). */
export function bCompatible(xi: number, eta: number, zeta: number, hx = 1, hy = 1, hz = 1): number[][] {
  const B = zeros(6, 24);
  for (let i = 0; i < 8; i++) {
    const [a, b, c] = NAT[i];
    // dN/dξ × dξ/dx, with dξ/dx = 2 / hx
    const gx = 0.125 * a * (1 + b * eta) * (1 + c * zeta) * (2 / hx);
    const gy = 0.125 * b * (1 + a * xi) * (1 + c * zeta) * (2 / hy);
    const gz = 0.125 * c * (1 + a * xi) * (1 + b * eta) * (2 / hz);
    addBColumns(B, i * 3, [gx, gy, gz]);
  }
  return B;
}

function bIncompatible(xi: number, eta: number, zeta: number, hx: number, hy: number, hz: number): number[][] {
  const B = zeros(6, 9);
  // modes 1-ξ², 1-η², 1-ζ²
  addBColumns(B, 0, [-2 * xi * (2 / hx), 0, 0]);
  addBColumns(B, 3, [0, -2 * eta * (2 / hy), 0]);
  addBColumns(B, 6, [0, 0, -2 * zeta * (2 / hz)]);
  return B;
}

function btdb(Ba: number[][], D: number[][], Bb: number[][], w: number, out: number[][]) {
  const DB = zeros(6, Bb[0].length);
  for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) {
    const d = D[i][k];
    if (d === 0) continue;
    for (let j = 0; j < Bb[0].length; j++) DB[i][j] += d * Bb[k][j];
  }
  for (let i = 0; i < Ba[0].length; i++) for (let j = 0; j < Bb[0].length; j++) {
    let s = 0;
    for (let k = 0; k < 6; k++) s += Ba[k][i] * DB[k][j];
    out[i][j] += s * w;
  }
}

function invert(M: number[][]): number[][] {
  const n = M.length;
  const A = M.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((row) => row.slice(n));
}

/** Element stiffness of an hx × hy × hz brick with E = 1 (24×24, row-major). Scale by E. */
export function elementStiffness(nu: number, hx: number, hy: number, hz: number): Float64Array {
  const D = elasticity(nu);
  const g = 1 / Math.sqrt(3);
  const Kcc = zeros(24, 24), Kci = zeros(24, 9), Kii = zeros(9, 9);
  const w = (hx * hy * hz) / 8; // det J (the natural cube has volume 8)
  for (const xi of [-g, g]) for (const eta of [-g, g]) for (const zeta of [-g, g]) {
    const Bc = bCompatible(xi, eta, zeta, hx, hy, hz);
    const Bi = bIncompatible(xi, eta, zeta, hx, hy, hz);
    btdb(Bc, D, Bc, w, Kcc);
    btdb(Bc, D, Bi, w, Kci);
    btdb(Bi, D, Bi, w, Kii);
  }
  const Kinv = invert(Kii);
  const K = new Float64Array(576);
  for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) {
    let s = 0;
    for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) s += Kci[i][a] * Kinv[a][b] * Kci[j][b];
    K[i * 24 + j] = Kcc[i][j] - s;
  }
  return K;
}

/** Element stiffness of a unit cube with E = 1. */
export function unitStiffness(nu: number): Float64Array {
  return elementStiffness(nu, 1, 1, 1);
}

export function vonMises(s: number[]): number {
  const [sx, sy, sz, txy, tyz, tzx] = s;
  return Math.sqrt(0.5 * ((sx - sy) ** 2 + (sy - sz) ** 2 + (sz - sx) ** 2) + 3 * (txy ** 2 + tyz ** 2 + tzx ** 2));
}

export function solve(p: FeaProblem, onProgress?: (iteration: number, residual: number) => void): FeaSolution {
  const { nx, ny, nz, h, solid, E, nu } = p;
  const NX = nx + 1, NY = ny + 1;
  const nNodes = NX * NY * (nz + 1);
  const nDof = nNodes * 3;
  const elems: number[] = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (solid[i + nx * (j + ny * k)]) elems.push(i, j, k);
  }
  const nE = elems.length / 3;
  const conn = new Int32Array(nE * 8);
  for (let e = 0; e < nE; e++) {
    const i = elems[e * 3], j = elems[e * 3 + 1], k = elems[e * 3 + 2];
    const n0 = i + NX * (j + NY * k);
    const up = NX * NY;
    conn.set([n0, n0 + 1, n0 + 1 + NX, n0 + NX, n0 + up, n0 + up + 1, n0 + up + 1 + NX, n0 + up + NX], e * 8);
  }
  const [hx, hy, hz] = h;
  const K = elementStiffness(nu, hx, hy, hz);
  for (let i = 0; i < 576; i++) K[i] *= E;

  const active = new Uint8Array(nDof);
  const diag = new Float64Array(nDof);
  for (let e = 0; e < nE; e++) {
    for (let a = 0; a < 8; a++) {
      const n = conn[e * 8 + a];
      for (let c = 0; c < 3; c++) {
        active[n * 3 + c] = 1;
        diag[n * 3 + c] += K[(a * 3 + c) * 25];
      }
    }
  }
  const free = new Uint8Array(nDof);
  for (let n = 0; n < nNodes; n++) {
    for (let c = 0; c < 3; c++) free[n * 3 + c] = active[n * 3 + c] && !p.fixed[n] ? 1 : 0;
  }

  const ue = new Float64Array(24);
  const multiply = (x: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let e = 0; e < nE; e++) {
      const base = e * 8;
      for (let a = 0; a < 8; a++) {
        const d = conn[base + a] * 3;
        ue[a * 3] = x[d]; ue[a * 3 + 1] = x[d + 1]; ue[a * 3 + 2] = x[d + 2];
      }
      for (let r = 0; r < 24; r++) {
        let s = 0;
        const row = r * 24;
        for (let c = 0; c < 24; c++) s += K[row + c] * ue[c];
        out[conn[base + (r / 3 | 0)] * 3 + (r % 3)] += s;
      }
    }
    for (let i = 0; i < nDof; i++) if (!free[i]) out[i] = 0;
  };

  // Preconditioned conjugate gradients
  const u = new Float64Array(nDof);
  const r = new Float64Array(nDof);
  const z = new Float64Array(nDof);
  const d = new Float64Array(nDof);
  const q = new Float64Array(nDof);
  let fNorm = 0;
  for (let i = 0; i < nDof; i++) {
    r[i] = free[i] ? p.forces[i] : 0;
    fNorm += r[i] * r[i];
  }
  fNorm = Math.sqrt(fNorm);
  const tol = p.tolerance ?? 1e-7;
  const maxIt = p.maxIterations ?? 20000;
  let iterations = 0;
  let rel = fNorm > 0 ? 1 : 0;
  if (fNorm > 0) {
    let rz = 0;
    for (let i = 0; i < nDof; i++) {
      z[i] = free[i] ? r[i] / diag[i] : 0;
      d[i] = z[i];
      rz += r[i] * z[i];
    }
    for (iterations = 1; iterations <= maxIt; iterations++) {
      multiply(d, q);
      let dq = 0;
      for (let i = 0; i < nDof; i++) dq += d[i] * q[i];
      if (dq <= 0) break;
      const alpha = rz / dq;
      let rr = 0;
      for (let i = 0; i < nDof; i++) {
        u[i] += alpha * d[i];
        r[i] -= alpha * q[i];
        rr += r[i] * r[i];
      }
      rel = Math.sqrt(rr) / fNorm;
      if (onProgress && iterations % 25 === 0) onProgress(iterations, rel);
      if (rel < tol) break;
      let rzNew = 0;
      for (let i = 0; i < nDof; i++) {
        z[i] = free[i] ? r[i] / diag[i] : 0;
        rzNew += r[i] * z[i];
      }
      const beta = rzNew / rz;
      rz = rzNew;
      for (let i = 0; i < nDof; i++) d[i] = z[i] + beta * d[i];
    }
  }

  // Stresses at element centres
  const Bc = bCompatible(0, 0, 0, hx, hy, hz);
  const D = elasticity(nu);
  const elementStress = new Float32Array(nx * ny * nz);
  const nodeSum = new Float64Array(nNodes);
  const nodeCount = new Uint16Array(nNodes);
  const strain = new Array(6).fill(0);
  for (let e = 0; e < nE; e++) {
    const base = e * 8;
    for (let a = 0; a < 8; a++) {
      const dd = conn[base + a] * 3;
      ue[a * 3] = u[dd]; ue[a * 3 + 1] = u[dd + 1]; ue[a * 3 + 2] = u[dd + 2];
    }
    for (let s = 0; s < 6; s++) {
      let v = 0;
      for (let c = 0; c < 24; c++) v += Bc[s][c] * ue[c];
      strain[s] = v;
    }
    const stress = D.map((row) => E * row.reduce((acc, dv, k) => acc + dv * strain[k], 0));
    const vm = vonMises(stress);
    const i = elems[e * 3], j = elems[e * 3 + 1], k = elems[e * 3 + 2];
    elementStress[i + nx * (j + ny * k)] = vm;
    for (let a = 0; a < 8; a++) {
      nodeSum[conn[base + a]] += vm;
      nodeCount[conn[base + a]]++;
    }
  }
  const nodeStress = new Float32Array(nNodes);
  for (let n = 0; n < nNodes; n++) nodeStress[n] = nodeCount[n] ? nodeSum[n] / nodeCount[n] : 0;
  return { displacement: u, elementStress, nodeStress, iterations, converged: rel < tol || fNorm === 0, relativeResidual: rel };
}
