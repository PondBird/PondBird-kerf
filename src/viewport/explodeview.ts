import { BufferAttribute, BufferGeometry, EdgesGeometry, Group, LineSegments, Mesh, Vector3 } from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Doc } from '../core/types';
import type { GeometryEngine } from '../core/kernel';
import { explodePieces, type ExplodePiece } from '../core/explode';

export interface ExplodeHost {
  doc(): Doc;
  engine: GeometryEngine;
  body(id: string): { group: Group; mesh: Mesh; edges: LineSegments; see?: { depth: Mesh; hidden: LineSegments } } | undefined;
  invalidate(): void;
}

/** A body drawn as its separate pieces, inside the body's own group. */
interface Split { id: string; pieces: { group: Group; mesh: Mesh; edges: LineSegments; go: Vector3 }[] }

const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The exploded view in the 3D view: every piece of the design moved out from
 * the middle by the share asked for. The design itself stays as it is.
 */
export class ExplodeView {
  active = false;
  /** 0 to 1: how far the pieces are out now, and where they are going. */
  now = 0;
  private to = 0;
  private from = 0;
  private started = 0;
  private ms = 0;
  private joined = false;
  private list: ExplodePiece[] = [];
  private splits: Split[] = [];
  /** The design the pieces were worked out for. */
  private of: Doc | null = null;
  /** Called when a glide back together has ended. */
  onTogether?: () => void;

  constructor(private host: ExplodeHost) {}

  get pieces() { return this.list.length; }

  open(joined: boolean) {
    this.active = true;
    this.joined = joined;
    this.build();
  }

  setJoined(joined: boolean) {
    if (joined === this.joined) return;
    this.joined = joined;
    this.build();
  }

  /** Moves the pieces to a share of full spread, at once or gliding there. */
  set(t: number, glide = false) {
    this.to = Math.min(1, Math.max(0, t));
    if (!glide || calm()) { this.ms = 0; this.now = this.to; this.apply(); return; }
    this.from = this.now;
    this.started = performance.now();
    this.ms = 650;
    this.host.invalidate();
  }

  /** Everything together again and drawn as before. */
  close() {
    this.now = this.to = this.ms = 0;
    this.apply();
    this.clear();
    this.active = false;
    this.list = [];
    this.of = null;
    this.host.invalidate();
  }

  /** After the bodies were drawn again: the pieces of a changed design, or the same ones where they were. */
  afterSync() {
    if (!this.active) return;
    if (this.host.doc() !== this.of) this.build();
    else this.apply();
  }

  tick(): boolean {
    if (!this.active || !this.ms) return false;
    const k = Math.min(1, (performance.now() - this.started) / this.ms), e = 1 - (1 - k) ** 3;
    this.now = this.from + (this.to - this.from) * e;
    if (k >= 1) { this.ms = 0; this.now = this.to; }
    this.apply();
    if (k >= 1 && this.to === 0) this.onTogether?.();
    return true;
  }

  /** What stands for a body that is drawn in pieces, for picking and for measuring the scene. */
  meshesOf(id: string): Mesh[] | null {
    const s = this.splits.find((x) => x.id === id);
    return s ? s.pieces.map((p) => p.mesh) : null;
  }

  /** Puts everything back as designed for a picture, or out by `t`; returns what undoes that. */
  forPicture(t = 0): () => void {
    if (!this.active) return () => {};
    const was = this.now;
    this.now = t;
    this.apply();
    return () => { this.now = was; this.apply(); };
  }

  private build() {
    this.clear();
    const doc = this.host.doc();
    this.of = doc;
    this.list = explodePieces(doc, this.host.engine, this.joined);
    const many = new Map<string, ExplodePiece[]>();
    for (const p of this.list) if (!p.whole) many.set(p.id, [...(many.get(p.id) ?? []), p]);
    for (const [id, list] of many) {
      const b = this.host.body(id);
      if (!b) continue;
      const pieces = list.map((p) => {
        const plain = new BufferGeometry();
        plain.setAttribute('position', new BufferAttribute(p.mesh.positions, 3));
        plain.setIndex(new BufferAttribute(p.mesh.indices, 1));
        const geometry = toCreasedNormals(plain, (30 * Math.PI) / 180), lines = new EdgesGeometry(plain, 24);
        plain.dispose();
        const group = new Group(), mesh = new Mesh(geometry, b.mesh.material), edges = new LineSegments(lines, b.edges.material);
        mesh.userData.id = id;
        group.add(mesh, edges);
        b.group.add(group);
        return { group, mesh, edges, go: new Vector3(...p.offset) };
      });
      this.splits.push({ id, pieces });
    }
    this.apply();
  }

  private clear() {
    for (const s of this.splits) {
      const b = this.host.body(s.id);
      for (const p of s.pieces) { p.group.removeFromParent(); p.mesh.geometry.dispose(); p.edges.geometry.dispose(); }
      if (b) b.mesh.visible = b.edges.visible = true;
      if (b?.see) b.see.depth.visible = b.see.hidden.visible = true;
    }
    this.splits = [];
  }

  private apply() {
    const doc = this.host.doc(), t = this.now;
    for (const p of this.list) {
      const b = p.whole ? this.host.body(p.id) : undefined, n = doc.nodes[p.id];
      if (!b || !n) continue;
      b.group.position.set(n.position[0] + t * p.offset[0], n.position[1] + t * p.offset[1], n.position[2] + t * p.offset[2]);
      b.group.updateMatrixWorld(true);
    }
    for (const s of this.splits) {
      const b = this.host.body(s.id);
      if (!b) continue;
      const back = b.group.quaternion.clone().invert();
      for (const p of s.pieces) {
        p.group.position.copy(p.go).multiplyScalar(t).applyQuaternion(back);
        p.mesh.material = b.mesh.material;
        p.edges.material = b.edges.material;
        p.mesh.castShadow = b.mesh.castShadow;
        p.mesh.renderOrder = b.mesh.renderOrder;
        p.group.updateMatrixWorld(true);
      }
      b.mesh.visible = b.edges.visible = false;
      if (b.see) b.see.depth.visible = b.see.hidden.visible = false;
    }
    this.host.invalidate();
  }
}
