// Turns a document's simulation setup into a voxel FEA problem, solves it (in a
// worker in the browser), and maps the results back onto the body.

import { Matrix4, Triangle, Vector3 } from 'three';
import type { Doc, FaceRef, SimResolution, SimSetup, Vec3 } from '../core/types';
import type { GeometryEngine } from '../core/kernel';
import { getMaterial } from '../core/materials';
import { worldMatrix } from '../core/doc';
import { matchFace, planarFaces, type PlanarFace } from './faces';
import { components, nodeFlags, RESOLUTION_ELEMENTS, voxelize, type VoxelGrid } from './voxel';
import { solve, type FeaProblem, type FeaSolution } from './fea';

export class SimError extends Error {}

export const RESOLUTION_ELEMENTS_TEXT: Record<SimResolution, string> = {
  coarse: 'About 5,000 elements. A quick first look, a second or two.',
  medium: 'About 12,000 elements. Good for most parts, a few seconds.',
  fine: 'About 30,000 elements. Resolves thin walls and small features, slower.',
};

export const DEFAULT_SIM: SimSetup = { body: null, fixed: [], loads: [], resolution: 'medium' };

export function simSetup(doc: Doc): SimSetup {
  return doc.sim ?? DEFAULT_SIM;
}

/** Changes whenever anything that affects the result changes. */
export function simStamp(doc: Doc, engine: GeometryEngine): string {
  const sim = simSetup(doc);
  if (!sim.body || !doc.nodes[sim.body]) return JSON.stringify(sim);
  const body = doc.nodes[sim.body];
  const rot = body.rotation;
  return JSON.stringify([sim, engine.innerKey(doc, sim.body), body.material, rot]);
}

export interface PreparedSim {
  bodyId: string;
  stamp: string;
  grid: VoxelGrid;
  flags: Uint8Array;
  problem: FeaProblem;
  bodyWorld: Matrix4;
  materialName: string;
  yieldStrength: number;
  resolution: SimResolution;
  warnings: string[];
}

function nodePos(g: VoxelGrid, n: number, out = new Vector3()) {
  const NX = g.nx + 1, NY = g.ny + 1;
  const i = n % NX, j = ((n / NX) | 0) % NY, k = (n / (NX * NY)) | 0;
  return out.set(g.origin[0] + i * g.h[0], g.origin[1] + j * g.h[1], g.origin[2] + k * g.h[2]);
}

/** Grid nodes on the voxel surface that lie on a flat face of the true body. */
export function faceNodes(g: VoxelGrid, flags: Uint8Array, face: PlanarFace): number[] {
  const { h } = g;
  const n = face.normal;
  const tol = 0.5 * (Math.abs(n.x) * h[0] + Math.abs(n.y) * h[1] + Math.abs(n.z) * h[2]) * 1.02 + 1e-6;
  const reach = 0.6 * Math.max(...h);
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  const tris: Triangle[] = [];
  const t = face.tris;
  for (let i = 0; i < t.length; i += 9) {
    const tri = new Triangle(new Vector3(t[i], t[i + 1], t[i + 2]), new Vector3(t[i + 3], t[i + 4], t[i + 5]), new Vector3(t[i + 6], t[i + 7], t[i + 8]));
    tris.push(tri);
    for (const v of [tri.a, tri.b, tri.c]) { lo.min(v); hi.max(v); }
  }
  const pad = tol + reach;
  const NX = g.nx + 1, NY = g.ny + 1;
  const range = (axis: 0 | 1 | 2, count: number) => {
    const a = axis === 0 ? 'x' : axis === 1 ? 'y' : 'z';
    const i0 = Math.max(0, Math.floor((lo[a] - pad - g.origin[axis]) / h[axis]));
    const i1 = Math.min(count, Math.ceil((hi[a] + pad - g.origin[axis]) / h[axis]));
    return [i0, i1];
  };
  const [i0, i1] = range(0, g.nx), [j0, j1] = range(1, g.ny), [k0, k1] = range(2, g.nz);
  const out: number[] = [];
  const p = new Vector3(), q = new Vector3(), c = new Vector3();
  for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const id = i + NX * (j + NY * k);
    if (flags[id] !== 2) continue;
    nodePos(g, id, p);
    const dist = n.dot(p) - face.offset;
    if (Math.abs(dist) > tol) continue;
    q.copy(p).addScaledVector(n, -dist);
    for (const tri of tris) {
      tri.closestPointToPoint(q, c);
      if (c.distanceToSquared(q) <= reach * reach) { out.push(id); break; }
    }
  }
  return out;
}

function findFace(faces: PlanarFace[], ref: FaceRef, what: string): PlanarFace {
  const f = matchFace(faces, ref);
  if (!f) throw new SimError(`${what} is no longer on the body (its shape changed). Pick the face again.`);
  return f;
}

/** Builds the FEA problem for the document's simulation setup. Throws SimError with a user-facing message. */
export function prepareSimulation(doc: Doc, engine: GeometryEngine): PreparedSim {
  const sim = simSetup(doc);
  if (!sim.body) throw new SimError('Choose a body to simulate.');
  const body = doc.nodes[sim.body];
  if (!body || !doc.order.includes(sim.body)) throw new SimError('The simulated body no longer exists. Choose a body again.');
  if (body.kind === 'part' && body.shape === 'hole') throw new SimError('A hole is a cutting tool, not a solid body. Simulate the body it cuts into.');
  if (!sim.fixed.length) throw new SimError('Add at least one fixed face: the places where the part is bolted, clamped or supported.');
  if (!sim.loads.length) throw new SimError('Add at least one load: a force on a face of the part.');
  const solid = engine.localSolid(doc, sim.body);
  if (!solid) throw new SimError(`${body.name} has no geometry to simulate. Fix its errors first.`);
  const mat = getMaterial(body.material);
  const faces = planarFaces(solid);
  const fixedFaces = sim.fixed.map((f, i) => findFace(faces, f, `Fixed face ${i + 1}`));
  const loadFaces = sim.loads.map((l, i) => findFace(faces, l.face, `The face of load ${i + 1}`));

  const grid = voxelize(solid, RESOLUTION_ELEMENTS[sim.resolution]);
  if (grid.count < 8) throw new SimError(`${body.name} is too thin or small to simulate at this resolution. Try Fine.`);
  const warnings: string[] = [];
  const NX = grid.nx + 1, NY = grid.ny + 1;
  const nNodes = NX * NY * (grid.nz + 1);

  // Fixed nodes, then keep only the solid that is connected to them.
  let flags = nodeFlags(grid);
  const fixedLists = fixedFaces.map((f) => faceNodes(grid, flags, f));
  fixedLists.forEach((list, i) => {
    if (list.length < 3) throw new SimError(`Fixed face ${i + 1} is too small to resolve at ${sim.resolution} resolution. Use a finer resolution or a larger face.`);
  });
  const { label, groups } = components(grid);
  if (groups > 1) {
    const keep = new Set<number>();
    for (const list of fixedLists) for (const n of list) {
      const i = n % NX, j = ((n / NX) | 0) % NY, k = (n / (NX * NY)) | 0;
      for (let c = 0; c < 8; c++) {
        const a = i - 1 + (c & 1), b = j - 1 + ((c >> 1) & 1), d = k - 1 + ((c >> 2) & 1);
        if (a < 0 || b < 0 || d < 0 || a >= grid.nx || b >= grid.ny || d >= grid.nz) continue;
        const l = label[a + grid.nx * (b + grid.ny * d)];
        if (l) keep.add(l);
      }
    }
    let dropped = 0;
    for (let v = 0; v < grid.solid.length; v++) {
      if (grid.solid[v] && !keep.has(label[v])) { grid.solid[v] = 0; dropped++; grid.count--; }
    }
    if (dropped) {
      warnings.push(`${groups - keep.size} loose piece${groups - keep.size === 1 ? ' is' : 's are'} not connected to a fixed face and ${groups - keep.size === 1 ? 'was' : 'were'} left out.`);
      flags = nodeFlags(grid);
    }
  }
  const fixed = new Uint8Array(nNodes);
  for (const list of fixedLists) for (const n of list) if (flags[n]) fixed[n] = 1;

  // Loads, rotated from world axes into the body frame.
  const bodyWorld = worldMatrix(doc, sim.body);
  const toLocal = new Matrix4().extractRotation(bodyWorld).transpose();
  const forces = new Float64Array(nNodes * 3);
  loadFaces.forEach((face, i) => {
    const nodes = faceNodes(grid, flags, face);
    if (!nodes.length) {
      throw new SimError(`Load ${i + 1} is on a face that is not connected to any fixed face, or is too small to resolve. Check the setup or use a finer resolution.`);
    }
    const f = new Vector3(...sim.loads[i].force).applyMatrix4(toLocal).divideScalar(nodes.length);
    for (const n of nodes) {
      forces[n * 3] += f.x;
      forces[n * 3 + 1] += f.y;
      forces[n * 3 + 2] += f.z;
    }
    if (nodes.some((n) => fixed[n])) warnings.push(`Part of load ${i + 1} sits on a fixed face; that share of the force goes straight into the support.`);
  });

  return {
    bodyId: sim.body,
    stamp: simStamp(doc, engine),
    grid,
    flags,
    bodyWorld,
    materialName: mat.name,
    yieldStrength: mat.yield,
    resolution: sim.resolution,
    warnings,
    problem: {
      nx: grid.nx, ny: grid.ny, nz: grid.nz, h: grid.h, solid: grid.solid,
      E: mat.E * 1000, nu: mat.nu, fixed, forces, tolerance: 1e-6, maxIterations: 6000,
    },
  };
}

export interface SimResult {
  bodyId: string;
  stamp: string;
  grid: Omit<VoxelGrid, 'solid'>;
  flags: Uint8Array;
  nodeStress: Float32Array;
  displacement: Float32Array;
  /** Largest element von Mises stress (MPa). */
  maxStress: number;
  /** Largest node-averaged stress (MPa): the top of the colour scale. */
  scaleMax: number;
  maxStressAt: Vec3;
  maxDisplacement: number;
  maxDisplacementAt: Vec3;
  yieldStrength: number;
  safetyFactor: number;
  materialName: string;
  resolution: SimResolution;
  elements: number;
  iterations: number;
  converged: boolean;
  seconds: number;
  warnings: string[];
}

const round = (v: number, d = 3) => Number(v.toFixed(d));
const worldVec = (p: Vector3, m: Matrix4): Vec3 => {
  const w = p.clone().applyMatrix4(m);
  return [round(w.x), round(w.y), round(w.z)];
};

export function finishResult(prep: PreparedSim, sol: FeaSolution, seconds: number): SimResult {
  const { grid } = prep;
  let maxStress = 0, maxEl = 0;
  for (let e = 0; e < sol.elementStress.length; e++) {
    if (sol.elementStress[e] > maxStress) { maxStress = sol.elementStress[e]; maxEl = e; }
  }
  let scaleMax = 0;
  for (const s of sol.nodeStress) if (s > scaleMax) scaleMax = s;
  const nNodes = sol.nodeStress.length;
  const displacement = new Float32Array(nNodes * 3);
  let maxDisp = 0, maxDispNode = 0;
  for (let n = 0; n < nNodes; n++) {
    const x = sol.displacement[n * 3], y = sol.displacement[n * 3 + 1], z = sol.displacement[n * 3 + 2];
    displacement[n * 3] = x; displacement[n * 3 + 1] = y; displacement[n * 3 + 2] = z;
    const d = Math.hypot(x, y, z);
    if (d > maxDisp) { maxDisp = d; maxDispNode = n; }
  }
  const ei = maxEl % grid.nx, ej = ((maxEl / grid.nx) | 0) % grid.ny, ek = (maxEl / (grid.nx * grid.ny)) | 0;
  const centre = new Vector3(grid.origin[0] + (ei + 0.5) * grid.h[0], grid.origin[1] + (ej + 0.5) * grid.h[1], grid.origin[2] + (ek + 0.5) * grid.h[2]);
  const warnings = [...prep.warnings];
  if (!sol.converged) warnings.push('The solver stopped before fully converging, so the numbers are approximate. Check that the fixed faces hold the part firmly.');
  const { solid: _solid, ...gridInfo } = grid;
  void _solid;
  return {
    bodyId: prep.bodyId,
    stamp: prep.stamp,
    grid: gridInfo,
    flags: prep.flags,
    nodeStress: sol.nodeStress,
    displacement,
    maxStress,
    scaleMax: scaleMax || maxStress || 1,
    maxStressAt: worldVec(centre, prep.bodyWorld),
    maxDisplacement: maxDisp,
    maxDisplacementAt: worldVec(nodePos(grid as VoxelGrid, maxDispNode), prep.bodyWorld),
    yieldStrength: prep.yieldStrength,
    safetyFactor: maxStress > 0 ? prep.yieldStrength / maxStress : Infinity,
    materialName: prep.materialName,
    resolution: prep.resolution,
    elements: grid.count,
    iterations: sol.iterations,
    converged: sol.converged,
    seconds,
    warnings,
  };
}

/** Solves on a worker thread when one is available. */
export function solveProblem(
  problem: FeaProblem,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<FeaSolution> {
  const tol = problem.tolerance ?? 1e-6;
  const fraction = (res: number) => Math.max(0, Math.min(0.99, Math.log(res) / Math.log(tol)));
  if (typeof Worker === 'undefined') {
    return Promise.resolve(solve(problem, (_, res) => onProgress?.(fraction(res))));
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./fea.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      worker.terminate();
      reject(new DOMException('Simulation cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', stop, { once: true });
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg.type === 'progress') onProgress?.(fraction(msg.residual));
      else {
        signal?.removeEventListener('abort', stop);
        worker.terminate();
        if (msg.type === 'done') resolve(msg.solution as FeaSolution);
        else reject(new SimError(msg.message));
      }
    };
    worker.onerror = (e) => {
      signal?.removeEventListener('abort', stop);
      worker.terminate();
      reject(new SimError(e.message || 'The solver failed to start.'));
    };
    worker.postMessage(problem);
  });
}

export async function runSimulation(
  doc: Doc,
  engine: GeometryEngine,
  onProgress?: (fraction: number, stage: string) => void,
  signal?: AbortSignal,
): Promise<SimResult> {
  const t0 = performance.now();
  onProgress?.(0, 'Meshing');
  const prep = prepareSimulation(doc, engine);
  onProgress?.(0, `Solving ${prep.grid.count.toLocaleString()} elements`);
  const sol = await solveProblem(prep.problem, (f) => onProgress?.(f, `Solving ${prep.grid.count.toLocaleString()} elements`), signal);
  return finishResult(prep, sol, (performance.now() - t0) / 1000);
}

/**
 * Interpolates node stress and displacement at points in the body's local frame,
 * using only nodes that belong to the solid.
 */
export function sampleField(r: SimResult, points: ArrayLike<number>): { stress: Float32Array; displacement: Float32Array } {
  const { nx, ny, nz, h, origin } = r.grid;
  const NX = nx + 1, NY = ny + 1;
  const count = points.length / 3;
  const stress = new Float32Array(count);
  const displacement = new Float32Array(count * 3);
  for (let p = 0; p < count; p++) {
    const fx = (points[p * 3] - origin[0]) / h[0], fy = (points[p * 3 + 1] - origin[1]) / h[1], fz = (points[p * 3 + 2] - origin[2]) / h[2];
    const i = Math.min(nx - 1, Math.max(0, Math.floor(fx)));
    const j = Math.min(ny - 1, Math.max(0, Math.floor(fy)));
    const k = Math.min(nz - 1, Math.max(0, Math.floor(fz)));
    const tx = Math.min(1, Math.max(0, fx - i)), ty = Math.min(1, Math.max(0, fy - j)), tz = Math.min(1, Math.max(0, fz - k));
    let ws = 0, s = 0, dx = 0, dy = 0, dz = 0;
    for (let c = 0; c < 8; c++) {
      const a = c & 1, b = (c >> 1) & 1, d = (c >> 2) & 1;
      const n = i + a + NX * (j + b + NY * (k + d));
      if (!r.flags[n]) continue;
      const w = (a ? tx : 1 - tx) * (b ? ty : 1 - ty) * (d ? tz : 1 - tz) + 1e-6;
      ws += w;
      s += w * r.nodeStress[n];
      dx += w * r.displacement[n * 3]; dy += w * r.displacement[n * 3 + 1]; dz += w * r.displacement[n * 3 + 2];
    }
    if (ws === 0) {
      // nearest solid node within two cells
      let best = -1, bestD = Infinity;
      for (let dk = -1; dk <= 2; dk++) for (let dj = -1; dj <= 2; dj++) for (let di = -1; di <= 2; di++) {
        const a = i + di, b = j + dj, d = k + dk;
        if (a < 0 || b < 0 || d < 0 || a > nx || b > ny || d > nz) continue;
        const n = a + NX * (b + NY * d);
        if (!r.flags[n]) continue;
        const dist = (a - fx) ** 2 + (b - fy) ** 2 + (d - fz) ** 2;
        if (dist < bestD) { bestD = dist; best = n; }
      }
      if (best >= 0) {
        ws = 1; s = r.nodeStress[best];
        dx = r.displacement[best * 3]; dy = r.displacement[best * 3 + 1]; dz = r.displacement[best * 3 + 2];
      } else continue;
    }
    stress[p] = s / ws;
    displacement[p * 3] = dx / ws; displacement[p * 3 + 1] = dy / ws; displacement[p * 3 + 2] = dz / ws;
  }
  return { stress, displacement };
}

/** Stress colour map, blue (low) to red (high). */
const STOPS: [number, number, number][] = [
  [0x1e, 0x3a, 0xd6], [0x1f, 0xb6, 0xe6], [0x3f, 0xca, 0x5a], [0xf1, 0xd2, 0x3a], [0xe2, 0x3b, 0x2e],
];
export const COLORMAP_CSS = `linear-gradient(to top, ${STOPS.map((s) => `rgb(${s.join(',')})`).join(', ')})`;

export function colormap(t: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  for (let c = 0; c < 3; c++) out[c] = (STOPS[i][c] + (STOPS[i + 1][c] - STOPS[i][c]) * f) / 255;
  return out;
}

/** Plain-language verdict for a safety factor. */
export function verdict(sf: number): { level: 'fail' | 'marginal' | 'ok'; text: string } {
  if (sf < 1) return { level: 'fail', text: 'Yields: the peak stress is above the material\'s yield strength.' };
  if (sf < 1.5) return { level: 'marginal', text: 'Marginal: little margin for shock loads, fatigue or material variation.' };
  return { level: 'ok', text: 'Holds with margin for a static load.' };
}
