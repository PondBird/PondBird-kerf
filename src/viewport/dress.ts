/**
 * How electronics look in a design: every part in its own colours, the printed faces of circuit
 * boards and breadboards, lights and screens that work in Simulate, and the wires between bodies.
 * The body's plain solid stays underneath for picking, sections and shadows on other parts.
 */
import {
  BoxGeometry, CanvasTexture, Color, DoubleSide, ExtrudeGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, Path, PlaneGeometry, Shape, SRGBColorSpace, TubeGeometry, Vector2, Vector3,
} from 'three';
import type { PartLive } from '../circuit/devices';
import { BOARD_THICK, elecPieces } from '../circuit/electronics';
import { BB_TOP } from '../circuit/breadboard';
import { boardOutline } from '../circuit/outline';
import { optsOf, sizeOf } from '../circuit/parts';
import { MASKS } from '../circuit/pcb';
import { docLeads } from '../circuit/placed';
import type { Circuit } from '../circuit/types';
import type { Doc, ShapeParams } from '../core/types';
import { boardFace, breadboardFace, wireCurve } from '../ui/circuit/faces';
import { buildPart, type Built } from '../ui/circuit/solids3d';

export type LiveOf = (circuit: string, ref: string) => { live?: PartLive; set: Record<string, number> };

/** The coloured parts of one electronics body, in its own frame. */
export interface Dress { key: string; group: Group; show(of: LiveOf): void; dispose(): void }

/** What a body's dress depends on: its shape, and its circuit's tracks and writing if it is a circuit board. */
export function dressKey(p: ShapeParams, c: Circuit | null): string {
  return JSON.stringify([p.parts, p.board, p.board && c?.pcb ? [c.pcb, c.parts.map((q) => [q.ref, q.type, q.opts, q.name]), c.name] : 0]);
}

export function makeDress(p: ShapeParams, c: Circuit | null): Dress {
  const group = new Group(), own: { dispose(): void }[] = [], parts: { ref: string; built: Built }[] = [];
  const add = (m: Mesh) => { m.castShadow = m.receiveShadow = true; m.raycast = () => {}; group.add(m); return m; };
  const b = p.board;
  if (b) {
    const shape = new Shape(boardOutline(b, 0, 10).map((q) => new Vector2(q[0], q[1])));
    for (const [x, y, d] of b.holes) shape.holes.push(new Path().absarc(x, y, d / 2, 0, Math.PI * 2, true) as Path);
    const slab = new ExtrudeGeometry(shape, { depth: BOARD_THICK, bevelEnabled: false, curveSegments: 12 }), core = new MeshStandardMaterial({ color: '#c8b98a', roughness: 0.8 }), mask = new MeshStandardMaterial({ color: MASKS[b.color] ?? MASKS.green, roughness: 0.42 });
    add(new Mesh(slab, [mask, core])); own.push(slab, core, mask);
    // its tracks and printing, while its circuit is still the one it was made from
    const pcb = c?.pcb;
    if (c && pcb && pcb.width === b.width && pcb.height === b.height) for (const side of ['top', 'bottom'] as const) {
      const tex = new CanvasTexture(boardFace(c, side)); tex.colorSpace = SRGBColorSpace; tex.anisotropy = 8;
      const geo = new PlaneGeometry(b.width, b.height), mat = new MeshStandardMaterial({ map: tex, roughness: 0.42, metalness: 0.08, alphaTest: 0.5, side: DoubleSide }), m = add(new Mesh(geo, mat));
      m.castShadow = false; m.position.z = side === 'top' ? BOARD_THICK + 0.03 : -0.03; if (side === 'bottom') m.rotation.y = Math.PI;
      own.push(tex, geo, mat);
    }
  }
  for (const q of elecPieces(p)) {
    let g: Group;
    if (q.part.type === 'breadboard') {
      const [w, d] = sizeOf({ type: q.part.type, opts: q.part.opts ?? {} }), tex = breadboardFace(optsOf({ type: q.part.type, opts: q.part.opts ?? {} }).size, w, d), side = new MeshStandardMaterial({ color: '#f1f2f0', roughness: 0.55 }), face = new MeshStandardMaterial({ map: tex, roughness: 0.6 }), geo = new BoxGeometry(w, d, BB_TOP);
      g = new Group(); const m = new Mesh(geo, [side, side, side, side, face, side]); m.position.z = BB_TOP / 2; m.castShadow = m.receiveShadow = true; m.raycast = () => {}; g.add(m); own.push(tex, side, face, geo);
    } else {
      const built = buildPart(q.solids); built.group.traverse((m) => { m.raycast = () => {}; });
      parts.push({ ref: q.part.ref, built }); own.push(built); g = built.group;
    }
    g.position.set(...q.at); g.rotation.z = (q.turn * Math.PI) / 180; group.add(g);
  }
  return {
    key: dressKey(p, c), group,
    show(of) { for (const q of parts) { const s = of(p.circuit ?? '', q.ref); q.built.show(s.live, s.set); } },
    dispose() { group.removeFromParent(); for (const o of own) o.dispose(); },
  };
}

interface Strand { mesh: Mesh; i: number; a: { body: string; local: Vector3 }; b: { body: string; local: Vector3 }; from: Vector3; to: Vector3 }
const shared = new Map<string, MeshStandardMaterial>();
const wireMat = (c: string) => shared.get(c) ?? shared.set(c, new MeshStandardMaterial({ color: new Color(c), roughness: 0.5 })).get(c)!;
const NONE = new Matrix4();

/** The wires of the circuits in a design: each hangs between its two ends, wherever the bodies they are on have gone. */
export class Leads {
  readonly root = new Group();
  private strands: Strand[] = [];
  private key = '';

  /** Reads the wires again after the design changed. `rest`: where each body is as drawn. */
  build(doc: Doc, rest: (id: string) => Matrix4 | null, topOf: (id: string) => string) {
    const list = doc.circuits?.some((c) => c.placed) ? docLeads(doc) : [];
    const key = JSON.stringify(list.map((l) => [l.id, l.color, l.a.body, l.b.body, l.a.at.toArray().map(Math.round), l.b.at.toArray().map(Math.round)]));
    if (key === this.key) return;
    this.clear(); this.key = key;
    list.forEach((l, i) => {
      const end = (e: { body: string; at: Vector3 }) => { const body = topOf(e.body), m = rest(body); return { body, local: e.at.clone().applyMatrix4(m ? m.clone().invert() : NONE) }; };
      const mesh = new Mesh(new BoxGeometry(0.01, 0.01, 0.01), wireMat(l.color)); mesh.castShadow = true; mesh.raycast = () => {}; mesh.frustumCulled = false;
      this.root.add(mesh); this.strands.push({ mesh, i, a: end(l.a), b: end(l.b), from: new Vector3(Infinity), to: new Vector3(Infinity) });
    });
  }
  /** Draws the wires between where the bodies are now. */
  hang(where: (id: string) => Matrix4 | null) {
    const a = new Vector3(), b = new Vector3();
    for (const s of this.strands) {
      const A = where(s.a.body), B = where(s.b.body);
      s.mesh.visible = !!A && !!B;
      if (!A || !B) continue;
      a.copy(s.a.local).applyMatrix4(A); b.copy(s.b.local).applyMatrix4(B);
      // both on one body: the wire goes along as it is
      if (s.a.body === s.b.body) {
        if (!Number.isFinite(s.from.x)) { this.shape(s, s.a.local, s.b.local); s.from.copy(s.a.local); s.mesh.matrixAutoUpdate = false; }
        s.mesh.matrix.copy(A); s.mesh.matrixWorldNeedsUpdate = true; continue;
      }
      if (a.distanceToSquared(s.from) < 0.01 && b.distanceToSquared(s.to) < 0.01) continue;
      s.from.copy(a); s.to.copy(b); this.shape(s, a, b);
    }
  }
  private shape(s: Strand, a: Vector3, b: Vector3) {
    s.mesh.geometry.dispose();
    const d = a.distanceTo(b); s.mesh.geometry = new TubeGeometry(wireCurve(a, b, s.i), Math.max(12, Math.min(28, Math.round(d / 4))), 0.62, 6);
  }
  get any() { return this.strands.length > 0; }
  clear() { for (const s of this.strands) { s.mesh.geometry.dispose(); s.mesh.removeFromParent(); } this.strands = []; this.key = ''; }
}
