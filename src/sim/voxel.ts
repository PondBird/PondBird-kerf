import type { Manifold } from 'manifold-3d';
import type { SimResolution } from '../core/types';

export interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  /** Voxel edge lengths along X, Y, Z. */
  h: [number, number, number];
  /** Position of grid node (0, 0, 0) in the body's local frame. */
  origin: [number, number, number];
  /** 1 where the voxel centre is inside the solid; index i + nx * (j + ny * k). */
  solid: Uint8Array;
  count: number;
}

/** Target number of solid elements for each resolution. */
export const RESOLUTION_ELEMENTS: Record<SimResolution, number> = {
  coarse: 5000,
  medium: 12000,
  fine: 30000,
};

/**
 * Samples the solid on a regular grid by casting rays along Z through each column of
 * voxel centres. The grid spans the bounding box exactly (voxels are bricks rather
 * than cubes), so outer dimensions such as plate thickness are captured without
 * rounding. Sized for roughly `target` elements, with at least three voxels across
 * the thinnest overall dimension.
 */
export function voxelize(solid: Manifold, target: number): VoxelGrid {
  const box = solid.boundingBox();
  const min = box.min, max = box.max;
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const volume = solid.volume();
  let h0 = Math.cbrt(volume / target);
  const thinnest = Math.min(...size);
  if (thinnest / h0 < 3 && volume / (thinnest / 3) ** 3 < target * 3) h0 = thinnest / 3;
  const n = size.map((s) => Math.max(1, Math.round(s / h0)));
  const [nx, ny, nz] = n;
  const h: [number, number, number] = [size[0] / nx, size[1] / ny, size[2] / nz];
  const origin: [number, number, number] = [min[0], min[1], min[2]];
  const grid = new Uint8Array(nx * ny * nz);
  const z0 = min[2] - h[2], z1 = max[2] + h[2];
  // a small irrational offset keeps rays off edges and vertices of the mesh
  const jx = h[0] * 1e-3 * Math.SQRT2, jy = h[1] * 1e-3 * Math.PI / 3;
  let count = 0;
  for (let j = 0; j < ny; j++) {
    const y = origin[1] + (j + 0.5) * h[1] + jy;
    for (let i = 0; i < nx; i++) {
      const x = origin[0] + (i + 0.5) * h[0] + jx;
      const hits = solid.rayCast([x, y, z0], [x, y, z1]);
      if (!hits.length) continue;
      // crossings sorted by height, with duplicate hits on shared edges removed
      const zs: { z: number; enter: boolean }[] = [];
      for (const hit of hits) {
        const z = hit.position[2];
        const enter = hit.normal[2] < 0;
        const last = zs[zs.length - 1];
        if (last && Math.abs(last.z - z) < 1e-7 && last.enter === enter) continue;
        zs.push({ z, enter });
      }
      zs.sort((a, b) => a.z - b.z);
      let depth = 0;
      let start = 0;
      for (const c of zs) {
        if (c.enter) {
          if (depth === 0) start = c.z;
          depth++;
        } else if (depth > 0) {
          depth--;
          if (depth === 0) count += fill(grid, nx, ny, nz, i, j, origin[2], h[2], start, c.z);
        }
      }
    }
  }
  return { nx, ny, nz, h, origin, solid: grid, count };
}

function fill(grid: Uint8Array, nx: number, ny: number, nz: number, i: number, j: number, oz: number, h: number, za: number, zb: number) {
  const k0 = Math.max(0, Math.ceil((za - oz) / h - 0.5));
  const k1 = Math.min(nz - 1, Math.floor((zb - oz) / h - 0.5));
  let n = 0;
  for (let k = k0; k <= k1; k++) {
    const idx = i + nx * (j + ny * k);
    if (!grid[idx]) { grid[idx] = 1; n++; }
  }
  return n;
}

/**
 * Labels face-connected groups of solid voxels. Returns the label per voxel (0 for
 * empty) and the number of groups.
 */
export function components(g: VoxelGrid): { label: Int32Array; groups: number } {
  const { nx, ny, nz, solid } = g;
  const label = new Int32Array(nx * ny * nz);
  let groups = 0;
  const stack: number[] = [];
  for (let start = 0; start < solid.length; start++) {
    if (!solid[start] || label[start]) continue;
    groups++;
    label[start] = groups;
    stack.push(start);
    while (stack.length) {
      const v = stack.pop()!;
      const i = v % nx, j = ((v / nx) | 0) % ny, k = (v / (nx * ny)) | 0;
      const visit = (w: number) => {
        if (solid[w] && !label[w]) { label[w] = groups; stack.push(w); }
      };
      if (i > 0) visit(v - 1);
      if (i < nx - 1) visit(v + 1);
      if (j > 0) visit(v - nx);
      if (j < ny - 1) visit(v + nx);
      if (k > 0) visit(v - nx * ny);
      if (k < nz - 1) visit(v + nx * ny);
    }
  }
  return { label, groups };
}

/** For each grid node: 1 if it touches a solid voxel, 2 if it is also on the voxel surface. */
export function nodeFlags(g: VoxelGrid): Uint8Array {
  const { nx, ny, nz, solid } = g;
  const NX = nx + 1, NY = ny + 1;
  const flags = new Uint8Array(NX * NY * (nz + 1));
  const at = (i: number, j: number, k: number) =>
    i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz ? solid[i + nx * (j + ny * k)] : 0;
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    let filled = 0;
    for (let c = 0; c < 8; c++) filled += at(i - 1 + (c & 1), j - 1 + ((c >> 1) & 1), k - 1 + ((c >> 2) & 1));
    if (filled) flags[i + NX * (j + NY * k)] = filled < 8 ? 2 : 1;
  }
  return flags;
}
