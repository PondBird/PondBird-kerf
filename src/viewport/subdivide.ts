import { BufferGeometry, Float32BufferAttribute } from 'three';

/**
 * Refines a non-indexed triangle geometry until no edge is longer than about
 * `maxEdge`, so result fields can be painted smoothly on large flat faces.
 *
 * Each edge is split at its midpoint whenever it is too long. That decision depends
 * only on the edge itself, so the two triangles sharing an edge always split it the
 * same way and the refined surface has no cracks. The edge length grows if the result
 * would exceed roughly `budget` triangles.
 */
export function subdivide(geo: BufferGeometry, maxEdge: number, budget = 300000): BufferGeometry {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const tris = pos.count / 3;
  let area = 0;
  for (let t = 0; t < tris; t++) {
    const ax = pos.getX(t * 3), ay = pos.getY(t * 3), az = pos.getZ(t * 3);
    const ux = pos.getX(t * 3 + 1) - ax, uy = pos.getY(t * 3 + 1) - ay, uz = pos.getZ(t * 3 + 1) - az;
    const vx = pos.getX(t * 3 + 2) - ax, vy = pos.getY(t * 3 + 2) - ay, vz = pos.getZ(t * 3 + 2) - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  let L = Math.max(maxEdge, 1e-6);
  const estimate = (3 * area) / (L * L) + tris;
  if (estimate > budget) L *= Math.sqrt(estimate / budget);
  const L2 = L * L;

  const P: number[] = [];
  const N: number[] = [];
  // a vertex is [x, y, z, nx, ny, nz]
  type V = number[];
  const mid = (a: V, b: V): V => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, (a[3] + b[3]) / 2, (a[4] + b[4]) / 2, (a[5] + b[5]) / 2];
  const long = (a: V, b: V) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > L2;
  const emit = (a: V, b: V, c: V) => {
    for (const v of [a, b, c]) { P.push(v[0], v[1], v[2]); N.push(v[3], v[4], v[5]); }
  };
  const stack: [V, V, V, number][] = [];
  const vert = (i: number): V => [pos.getX(i), pos.getY(i), pos.getZ(i), nor ? nor.getX(i) : 0, nor ? nor.getY(i) : 0, nor ? nor.getZ(i) : 0];
  for (let t = 0; t < tris; t++) {
    stack.push([vert(t * 3), vert(t * 3 + 1), vert(t * 3 + 2), 0]);
    while (stack.length) {
      const [a, b, c, depth] = stack.pop()!;
      const sab = long(a, b), sbc = long(b, c), sca = long(c, a);
      const splits = +sab + +sbc + +sca;
      if (splits === 0 || depth > 12) { emit(a, b, c); continue; }
      const d = depth + 1;
      if (splits === 3) {
        const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
        stack.push([a, ab, ca, d], [ab, b, bc, d], [ca, bc, c, d], [ab, bc, ca, d]);
      } else if (splits === 1) {
        // rotate so the split edge is a→b
        const [p, q, r] = sab ? [a, b, c] : sbc ? [b, c, a] : [c, a, b];
        const m = mid(p, q);
        stack.push([p, m, r, d], [m, q, r, d]);
      } else {
        // two split edges; rotate so they are a→b and b→c (c→a stays whole)
        const [p, q, r] = !sca ? [a, b, c] : !sab ? [b, c, a] : [c, a, b];
        const m1 = mid(p, q), m2 = mid(q, r);
        stack.push([m1, q, m2, d], [p, m1, m2, d], [p, m2, r, d]);
      }
    }
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new Float32BufferAttribute(P, 3));
  if (nor) out.setAttribute('normal', new Float32BufferAttribute(N, 3));
  else out.computeVertexNormals();
  return out;
}
