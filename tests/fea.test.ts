import { describe, expect, it } from 'vitest';
import { solve, unitStiffness } from '../src/sim/fea';

function cantilever(nx: number, ny: number, nz: number, h: number, F: number) {
  const solid = new Uint8Array(nx * ny * nz).fill(1);
  const NX = nx + 1, NY = ny + 1, NZ = nz + 1;
  const fixed = new Uint8Array(NX * NY * NZ);
  const forces = new Float64Array(NX * NY * NZ * 3);
  // weights for a consistent load on the tip face
  let wsum = 0;
  const tip: [number, number][] = [];
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) {
    fixed[0 + NX * (j + NY * k)] = 1;
    const w = (j === 0 || j === ny ? 0.5 : 1) * (k === 0 || k === nz ? 0.5 : 1);
    tip.push([nx + NX * (j + NY * k), w]);
    wsum += w;
  }
  for (const [n, w] of tip) forces[n * 3 + 2] = (-F * w) / wsum;
  return { nx, ny, nz, h: [h, h, h] as [number, number, number], solid, fixed, forces };
}

describe('voxel FEA', () => {
  it('element stiffness is symmetric with rigid-body null space', () => {
    const K = unitStiffness(0.3);
    for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) expect(K[i * 24 + j]).toBeCloseTo(K[j * 24 + i], 10);
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < 24; i++) {
        let s = 0;
        for (let a = 0; a < 8; a++) s += K[i * 24 + a * 3 + c];
        expect(Math.abs(s)).toBeLessThan(1e-10);
      }
    }
  });

  it('cantilever tip deflection matches beam theory', () => {
    const L = 100, b = 10, E = 200000, F = 100;
    const p = cantilever(40, 4, 4, 2.5, F);
    const sol = solve({ ...p, E, nu: 0.3 });
    expect(sol.converged).toBe(true);
    const I = (b * b ** 3) / 12;
    const theory = (F * L ** 3) / (3 * E * I); // 0.2 mm
    const NX = 41, NY = 5;
    const tipNode = 40 + NX * (2 + NY * 2);
    const w = -sol.displacement[tipNode * 3 + 2];
    expect(w / theory).toBeGreaterThan(0.93);
    expect(w / theory).toBeLessThan(1.08);
    // bending stress near the root: M*c/I at the first element centre is about 44 MPa
    const peak = Math.max(...sol.elementStress);
    expect(peak).toBeGreaterThan(35);
    expect(peak).toBeLessThan(80);
  });

  it('brick elements give the same answer as cubes', () => {
    // same 100 × 10 × 10 beam meshed with 2.5 × 5 × 2.5 bricks
    const nx = 40, ny = 2, nz = 4;
    const NX = nx + 1, NY = ny + 1, NZ = nz + 1;
    const solid = new Uint8Array(nx * ny * nz).fill(1);
    const fixed = new Uint8Array(NX * NY * NZ);
    const forces = new Float64Array(NX * NY * NZ * 3);
    let ws = 0;
    const tip: [number, number][] = [];
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) {
      fixed[NX * (j + NY * k)] = 1;
      const w = (j === 0 || j === ny ? 0.5 : 1) * (k === 0 || k === nz ? 0.5 : 1);
      tip.push([nx + NX * (j + NY * k), w]);
      ws += w;
    }
    for (const [n, w] of tip) forces[n * 3 + 2] = (-100 * w) / ws;
    const sol = solve({ nx, ny, nz, h: [2.5, 5, 2.5], solid, fixed, forces, E: 200000, nu: 0.3 });
    const w = -sol.displacement[(nx + NX * (1 + NY * 2)) * 3 + 2];
    expect(w / 0.2).toBeGreaterThan(0.95);
    expect(w / 0.2).toBeLessThan(1.05);
  });

  it('coarse cantilever (2 elements through thickness) still bends realistically', () => {
    const p = cantilever(20, 2, 2, 5, 100);
    const sol = solve({ ...p, E: 200000, nu: 0.3 });
    const theory = 0.2;
    const tipNode = 20 + 21 * (1 + 3 * 1);
    const w = -sol.displacement[tipNode * 3 + 2];
    expect(w / theory).toBeGreaterThan(0.85);
    expect(w / theory).toBeLessThan(1.1);
  });
});
