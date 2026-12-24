/** See-through previews of what a line becomes: a round pipe along it, or a sheet of metal seen from its edge. */
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshStandardMaterial, ShapeUtils, Vector2, Vector3 } from 'three';
import type { Vec2, Vec3 } from '../core/types';
import { pathFrames } from '../core/curves';
import type { COLORS } from '../viewport/viewport';

type Ink = typeof COLORS.dykem;

const see = (color: Ink, opacity: number) => new MeshStandardMaterial({ color, transparent: true, opacity, roughness: 0.5, depthWrite: false, side: DoubleSide });

function mesh(pos: number[], idx: number[], color: Ink, opacity: number): Mesh {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new Mesh(g, see(color, opacity));
  m.renderOrder = 9;
  return m;
}

/** A tube round a centre line. */
export function tubeMesh(path: Vec3[], r: number, color: Ink): Mesh | null {
  if (path.length < 2) return null;
  const { T, U } = pathFrames(path);
  const sides = 18;
  const pos: number[] = [];
  const idx: number[] = [];
  path.forEach((p, i) => {
    const t = T[i], u = U[i];
    const w: Vec3 = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
    for (let k = 0; k < sides; k++) {
      const a = (2 * Math.PI * k) / sides, c = Math.cos(a) * r, s = Math.sin(a) * r;
      pos.push(p[0] + w[0] * c + u[0] * s, p[1] + w[1] * c + u[1] * s, p[2] + w[2] * c + u[2] * s);
    }
  });
  for (let i = 0; i + 1 < path.length; i++) {
    for (let k = 0; k < sides; k++) {
      const a = i * sides + k, b = i * sides + ((k + 1) % sides);
      idx.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
  return mesh(pos, idx, color, 0.55);
}

/** An outline raised from z0 to z1; `at` puts its points in the world. */
export function raisedMesh(outline: Vec2[], z0: number, z1: number, at: (x: number, y: number, z: number) => Vector3, color: Ink): Mesh | null {
  const n = outline.length;
  if (n < 3) return null;
  const pos: number[] = [], idx: number[] = [];
  const put = (p: Vector3) => { pos.push(p.x, p.y, p.z); return pos.length / 3 - 1; };
  for (const z of [z0, z1]) {
    const first = pos.length / 3;
    for (const [x, y] of outline) put(at(x, y, z));
    for (const t of ShapeUtils.triangulateShape(outline.map(([x, y]) => new Vector2(x, y)), [])) idx.push(...t.map((k) => first + k));
  }
  for (let i = 0; i < n; i++) {
    const [a, b] = [outline[i], outline[(i + 1) % n]];
    const q = [at(a[0], a[1], z0), at(b[0], b[1], z0), at(b[0], b[1], z1), at(a[0], a[1], z1)].map(put);
    idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }
  return mesh(pos, idx, color, 0.4);
}
