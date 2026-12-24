import { BufferAttribute, LineSegments, Matrix4, Mesh } from 'three';
import { linkOver, linksAt } from '../core/chain';
import { worldMatrix } from '../core/doc';
import type { Doc, Vec2 } from '../core/types';

/** A mover for a chain in the design, drawn with these in world coordinates. Null for anything else. */
export function chainMover(doc: Doc, id: string, mesh: Mesh, edges: LineSegments): ChainMover | null {
  const n = doc.nodes[id];
  if (n?.kind !== 'part' || !n.params.chain || !n.params.rollers?.length) return null;
  return new ChainMover(mesh, edges, n.params.chain, n.params.rollers, worldMatrix(doc, id));
}

/** A roller chain drawn going round its sprockets: every link keeps its shape and goes where its two pins go. */
export class ChainMover {
  private parts: { attr: BufferAttribute; base: Float32Array; link: Uint16Array; turnOnly: boolean }[] = [];
  private back: Matrix4;
  private last = 0;
  /** -1 for a mirrored one, which goes round the other way seen from the same side. */
  private way = 1;

  /**
   * `mesh` and `edges` as drawn, in a frame that `frame` takes the chain's own
   * into (its rollers' middles in its XY plane, anticlockwise about its Z).
   */
  constructor(mesh: Mesh, edges: LineSegments, private chain: string, private rollers: Vec2[], private frame: Matrix4) {
    this.back = frame.clone().invert();
    if (frame.determinant() < 0) this.way = -1;
    const pos = mesh.geometry.getAttribute('position') as BufferAttribute, normal = mesh.geometry.getAttribute('normal') as BufferAttribute | undefined;
    const link = this.sort(pos, 3);
    this.parts.push({ attr: pos, base: (pos.array as Float32Array).slice(), link, turnOnly: false });
    if (normal) this.parts.push({ attr: normal, base: (normal.array as Float32Array).slice(), link, turnOnly: true });
    const e = edges.geometry.getAttribute('position') as BufferAttribute;
    this.parts.push({ attr: e, base: (e.array as Float32Array).slice(), link: this.sort(e, 2), turnOnly: false });
    // it stays about where it was, so its bounds do
    mesh.frustumCulled = false;
    edges.frustumCulled = false;
  }

  /** The link each corner belongs to: all corners of one triangle, or both ends of one edge, go together. */
  private sort(attr: BufferAttribute, per: number): Uint16Array {
    const a = attr.array as Float32Array, m = this.back.elements, out = new Uint16Array(attr.count);
    const near = linkOver(this.chain, this.rollers);
    for (let i = 0; i + per <= attr.count; i += per) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < per; k++) { x += a[3 * (i + k)]; y += a[3 * (i + k) + 1]; z += a[3 * (i + k) + 2]; }
      x /= per; y /= per; z /= per;
      out.fill(near(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]), i, i + per);
    }
    return out;
  }

  /** Draws the chain after it has gone so many links round, anticlockwise about its own Z. */
  move(links: number): boolean {
    links *= this.way;
    if (links === this.last) return false;
    this.last = links;
    const at = linksAt(this.rollers, links), M = new Matrix4(), T = new Float32Array(at.length * 12);
    at.forEach(([c, s, x, y], k) => {
      M.set(c, -s, 0, x, s, c, 0, y, 0, 0, 1, 0, 0, 0, 0, 1).premultiply(this.frame).multiply(this.back);
      const e = M.elements;
      T.set([e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]], 12 * k);
    });
    for (const { attr, base, link, turnOnly } of this.parts) {
      const out = attr.array as Float32Array, w = turnOnly ? 0 : 1;
      for (let i = 0, j = 0; i < link.length; i++, j += 3) {
        const t = 12 * link[i], x = base[j], y = base[j + 1], z = base[j + 2];
        out[j] = T[t] * x + T[t + 1] * y + T[t + 2] * z + w * T[t + 3];
        out[j + 1] = T[t + 4] * x + T[t + 5] * y + T[t + 6] * z + w * T[t + 7];
        out[j + 2] = T[t + 8] * x + T[t + 9] * y + T[t + 10] * z + w * T[t + 11];
      }
      attr.needsUpdate = true;
    }
    return true;
  }
}
