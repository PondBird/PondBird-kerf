import { BufferAttribute, BufferGeometry, EdgesGeometry, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Doc } from '../core/types';
import { worldMatrix } from '../core/doc';
import { coilShare } from '../core/helix';
import type { MeshData, PhysicsModel } from '../physics/model';
import type { PhysicsWorld } from '../physics/world';
import { RIG_SLICE, type CircuitRig } from '../circuit/rig';
import { CHAINS } from '../core/chain';
import { chainMover, type ChainMover } from './chainmover';
import { makeDress, type Dress, type LiveOf } from './dress';

export interface PhysicsHost {
  doc(): Doc;
  body(id: string): { group: Group; mesh: Mesh; edges: LineSegments; dress?: Dress } | undefined;
  invalidate(): void;
}

/** A piece drawn rigidly with one engine body. */
interface Rigid {
  body: number;
  seg: number;
  group: Group;
  id: string;
  /** Electronics in their colours, with lights and screens that work. */
  dress?: Dress;
}

/** A soft part, bent smoothly between its pieces. */
interface Skin {
  body: number;
  id: string;
  mesh: Mesh;
  edges: LineSegments;
  /** Where each vertex starts, and the two pieces it follows with the weight of the second. */
  base: Float32Array;
  edgeBase: Float32Array;
  seg: Uint16Array;
  w: Float32Array;
  edgeSeg: Uint16Array;
  edgeW: Float32Array;
}

// stand-ins until the viewport's own materials are shared in; never disposed
const MESH_MAT = new MeshStandardMaterial({ color: '#9aa1a9' });
const EDGE_MAT = new LineBasicMaterial({ color: '#333' });

/** The most a frame advances the physics, s: after a pause or a slow frame it does not try to catch up. */
const MAX_FRAME = 1 / 20;

function geometryOf(m: MeshData): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.positions.slice(), 3));
  g.setIndex(new BufferAttribute(m.indices, 1));
  const creased = toCreasedNormals(g, Math.PI / 6);
  g.dispose();
  creased.computeBoundingSphere();
  return creased;
}

/** Physics mode in the 3D view: draws every part where the physics engine has it. */
export class PhysicsView {
  readonly root = new Group();
  model: PhysicsModel | null = null;
  world: PhysicsWorld | null = null;
  private rigid: Rigid[] = [];
  private skins: Skin[] = [];
  /** Chains, drawn going round: by index into the model's belts. */
  private chains: { belt: number; pitch: number; mover: ChainMover }[] = [];
  /** The circuits in the design, run together with the physics. */
  rig: CircuitRig | null = null;
  private busy = false;
  private owed = 0;
  playing = true;
  /** The fraction of real time it runs at. */
  speed = 1;
  active = false;
  /** A body being dragged with the mouse: the engine piece, the point on it held, and where the mouse wants it. */
  grab: { body: number; seg: number; local: Vector3; target: Vector3 } | null = null;
  /** Keep the machine that drives about in view. */
  follow = true;
  /** Called with how far the view should move to go along with it. */
  onFollow?: (by: Vector3) => void;
  /** How far the view has gone along since the start. */
  readonly went = new Vector3();
  /** Called after the physics advanced, for readouts. */
  onStep?: () => void;

  constructor(private host: PhysicsHost) {
    this.root.matrixAutoUpdate = false;
  }

  show(model: PhysicsModel, world: PhysicsWorld, rig: CircuitRig | null = null) {
    this.comeBack();
    this.clearDrawn();
    this.rig = rig;
    this.owed = 0;
    this.active = true;
    this.model = model;
    this.world = world;
    this.grab = null;
    model.bodies.forEach((b, i) => {
      if (b.soft) {
        const piece = b.pieces[0];
        if (piece) this.skins.push(this.skin(i, piece.id, piece.mesh));
        return;
      }
      for (const piece of b.pieces) {
        const group = new Group();
        group.matrixAutoUpdate = false;
        const geometry = geometryOf(piece.mesh);
        const mesh = new Mesh(geometry, MESH_MAT);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.id = piece.id;
        mesh.userData.physBody = i;
        const edges = new LineSegments(new EdgesGeometry(geometry, 24), EDGE_MAT);
        group.add(mesh, edges);
        this.root.add(group);
        const doc = this.host.doc(), node = doc.nodes[piece.node ?? piece.id];
        let dress: Dress | undefined;
        if (node?.kind === 'part' && node.shape === 'electronics' && !node.parent) {
          dress = makeDress(node.params, doc.circuits?.find((c) => c.id === node.params.circuit) ?? null);
          // the piece is in world coordinates as drawn, the dress in the body's own
          dress.group.matrixAutoUpdate = false; dress.group.matrix.copy(worldMatrix(doc, node.id));
          group.add(dress.group);
        }
        this.rigid.push({ body: i, seg: 0, group, id: piece.id, dress });
        const belt = model.belts.findIndex((t) => t.id === piece.node || t.id === piece.id);
        const mover = belt >= 0 ? chainMover(doc, model.belts[belt].id, mesh, edges) : null, n = mover && doc.nodes[model.belts[belt].id];
        if (mover && n?.kind === 'part') this.chains.push({ belt, pitch: CHAINS[n.params.chain!].pitch, mover });
      }
    });
    this.afterSync();
  }

  /** Back to the design as drawn. */
  clear() {
    this.comeBack();
    this.clearDrawn();
    this.active = false;
    this.model = null;
    this.world = null;
    this.rig = null;
    this.grab = null;
    this.host.invalidate();
  }

  /** The viewport rebuilt its bodies: hide them again and draw with their materials (so selection still shows). */
  afterSync() {
    if (!this.model) return;
    for (const b of this.model.bodies) {
      for (const id of b.bodies) {
        const hb = this.host.body(id);
        if (hb) hb.group.visible = false;
      }
    }
    const share = (id: string, mesh: Mesh, edges: LineSegments) => {
      const hb = this.host.body(id);
      mesh.material = hb?.mesh.material ?? MESH_MAT;
      edges.material = hb?.edges.material ?? EDGE_MAT;
      // glass is drawn over what is in it, and lets the light through, as in the design
      if (hb) { mesh.castShadow = hb.mesh.castShadow; mesh.renderOrder = hb.mesh.renderOrder; edges.renderOrder = hb.edges.renderOrder; }
    };
    for (const r of this.rigid) {
      share(r.id, r.group.children[0] as Mesh, r.group.children[1] as LineSegments);
      const hb = r.dress && this.host.body(r.id);
      if (hb) { r.dress!.group.visible = !!hb.dress?.group.visible; r.group.children[1].visible = hb.edges.visible; }
    }
    for (const s of this.skins) share(s.id, s.mesh, s.edges);
    this.apply();
  }

  /** Meshes that can be clicked or grabbed. */
  pickMeshes(): Mesh[] {
    return [...this.rigid.map((r) => r.group.children[0] as Mesh), ...this.skins.map((s) => s.mesh)];
  }

  /** Advances the physics by a frame. Returns true when something was drawn anew. */
  tick(dt: number): boolean {
    const world = this.world;
    if (!this.active || !world || !this.playing) return false;
    const seconds = Math.min(dt, MAX_FRAME) * this.speed;
    if (this.grab) {
      const g = this.grab;
      const step = world.dt;
      world.beforeStep = () => world.pull(g.body, g.seg, g.local, g.target, step);
    } else world.beforeStep = null;
    // up to half of a slow frame may go on the physics
    const budget = Math.max(12, Math.min(30, 500 * dt));
    if (this.rig) {
      this.owed = Math.min(this.owed + 1000 * seconds, 4 * RIG_SLICE);
      if (!this.busy) { this.busy = true; void this.together(this.rig, world, budget).finally(() => { this.busy = false; }); }
    } else world.advance(seconds, budget);
    this.apply();
    this.goAlong();
    this.onStep?.();
    return true;
  }

  /** Runs the circuits and the physics turn by turn, for as much time as has gone by or as there is to spare. */
  private async together(rig: CircuitRig, world: PhysicsWorld, budget: number) {
    const n = Math.max(1, Math.round(RIG_SLICE / 1000 / world.dt)), ms = n * world.dt * 1000, t0 = performance.now(), asked = this.owed;
    let done = 0;
    if (!rig.loaded) return;
    while (this.owed >= ms && performance.now() - t0 < budget) {
      await rig.slice(ms);
      if (rig.disposed || this.world !== world) return;
      for (let i = 0; i < n; i++) world.step();
      this.owed -= ms; done += ms;
    }
    if (asked >= ms) world.keptUp = Math.min(1, done / (Math.floor(asked / ms) * ms));
    this.light((c, ref) => ({ live: rig.sim.live.get(`${c}/${ref}`), set: rig.controls[`${c}/${ref}`] ?? {} }));
  }

  /** Moves the view by as much as the followed machine went. */
  private goAlong() {
    const i = this.model?.driven;
    if (!this.world || i === null || i === undefined || !this.follow) return;
    const c = new Vector3(...this.model!.bodies[i].mass.com);
    const to = c.clone().applyMatrix4(this.world.moved(i)).sub(c), world = this.world;
    // up and down only with what flies, or over hills: a car's own bobbing would shake the picture
    if (!world.flight.crafts.length && !this.model!.env.ground.height) to.z = 0;
    else to.z = this.went.z + 0.12 * (to.z - this.went.z);
    const by = to.clone().sub(this.went);
    if (by.lengthSq() < 1e-12 || !Number.isFinite(by.x + by.y)) return;
    this.went.copy(to);
    this.onFollow?.(by);
  }

  /** Follow or stay: when it starts, the view goes on from where it is. */
  setFollow(on: boolean) {
    if (on === this.follow) return;
    this.follow = on;
    if (on) this.goAlong();
  }

  /** Takes the view back to where it was before it went along. */
  private comeBack() {
    if (this.went.lengthSq() > 0) this.onFollow?.(this.went.clone().negate());
    this.went.set(0, 0, 0);
  }

  /** Shows the parts as the design has them, for a picture; returns what puts the moving ones back. */
  asDrawn(): () => void {
    if (!this.active || !this.model) return () => {};
    const doc = this.host.doc(), shown: Group[] = [];
    this.root.visible = false;
    for (const b of this.model.bodies) for (const id of b.bodies) {
      const g = this.host.body(id)?.group;
      if (g) { shown.push(g); g.visible = doc.nodes[id]?.visible ?? true; }
    }
    return () => { this.root.visible = true; for (const g of shown) g.visible = false; };
  }

  /** Where a body of the design is now; null for one that is not in the simulation. */
  where(id: string): Matrix4 | null {
    const i = this.model?.bodies.findIndex((b) => b.bodies.includes(id)) ?? -1, hb = this.host.body(id);
    if (i < 0 || !this.world || !hb || this.model!.bodies[i].soft) return null;
    return this.world.moved(i).multiply(hb.group.matrixWorld);
  }

  /** Shows what the circuits are doing: lights, screens, knobs. */
  light(of: LiveOf) {
    for (const r of this.rigid) r.dress?.show(of);
  }

  // ------------------------------------------------------------------ internals

  private apply() {
    const world = this.world;
    if (!world) return;
    for (const r of this.rigid) {
      world.moved(r.body, r.seg, r.group.matrix);
      r.group.matrixWorldNeedsUpdate = true;
    }
    for (const s of this.skins) this.bend(s);
    for (const c of this.chains) c.mover.move(world.beltTravel(c.belt) / c.pitch);
    this.host.invalidate();
  }

  /** A soft part's mesh, each vertex following the two pieces nearest it along the part. */
  private skin(body: number, id: string, data: MeshData): Skin {
    const soft = this.model!.bodies[body].soft!;
    const geometry = geometryOf(data);
    const edgesGeometry = new EdgesGeometry(geometry, 24);
    const weigh = (pos: Float32Array) => {
      const n = pos.length / 3;
      const seg = new Uint16Array(n), w = new Float32Array(n);
      const L = (soft.t1 - soft.t0) / soft.segments;
      if (soft.coil) {
        // a spring's wire stays round: each bit of it goes by how far along the coil it is
        const { spec, frame } = soft.coil, back = frame.clone().invert(), p = new Vector3();
        for (let i = 0; i < n; i++) {
          p.set(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]).applyMatrix4(back);
          w[i] = coilShare(spec, p.x, p.y, p.z);
        }
        return { seg, w };
      }
      for (let i = 0; i < n; i++) {
        const t = (pos[3 * i] - soft.origin[0]) * soft.axis[0] + (pos[3 * i + 1] - soft.origin[1]) * soft.axis[1] + (pos[3 * i + 2] - soft.origin[2]) * soft.axis[2];
        const u = Math.min(soft.segments - 1, Math.max(0, (t - soft.t0) / L - 0.5));
        const k = Math.min(soft.segments - 2, Math.floor(u));
        seg[i] = Math.max(0, k);
        w[i] = soft.segments > 1 ? Math.min(1, Math.max(0, u - k)) : 0;
      }
      return { seg, w };
    };
    const pos = geometry.getAttribute('position').array as Float32Array;
    const epos = edgesGeometry.getAttribute('position').array as Float32Array;
    const a = weigh(pos), e = weigh(epos);
    const mesh = new Mesh(geometry, MESH_MAT);
    mesh.castShadow = true;
    mesh.userData.id = id;
    mesh.userData.physBody = body;
    mesh.frustumCulled = false;
    const edges = new LineSegments(edgesGeometry, EDGE_MAT);
    edges.frustumCulled = false;
    this.root.add(mesh, edges);
    return { body, id, mesh, edges, base: pos.slice(), edgeBase: epos.slice(), seg: a.seg, w: a.w, edgeSeg: e.seg, edgeW: e.w };
  }

  private bend(s: Skin) {
    const world = this.world!;
    const n = this.model!.bodies[s.body].soft!.segments;
    const M: Matrix4[] = [];
    for (let k = 0; k < n; k++) M.push(world.moved(s.body, k));
    const v = new Vector3(), u = new Vector3();
    const move = (base: Float32Array, seg: Uint16Array, w: Float32Array, attr: BufferAttribute) => {
      const out = attr.array as Float32Array;
      for (let i = 0; i < seg.length; i++) {
        v.set(base[3 * i], base[3 * i + 1], base[3 * i + 2]);
        u.copy(v).applyMatrix4(M[seg[i]]);
        if (w[i] > 0 && seg[i] + 1 < n) v.applyMatrix4(M[seg[i] + 1]).sub(u).multiplyScalar(w[i]).add(u);
        else v.copy(u);
        out[3 * i] = v.x;
        out[3 * i + 1] = v.y;
        out[3 * i + 2] = v.z;
      }
      attr.needsUpdate = true;
    };
    move(s.base, s.seg, s.w, s.mesh.geometry.getAttribute('position') as BufferAttribute);
    s.mesh.geometry.computeVertexNormals();
    move(s.edgeBase, s.edgeSeg, s.edgeW, s.edges.geometry.getAttribute('position') as BufferAttribute);
  }

  private clearDrawn() {
    if (this.model) {
      const doc = this.host.doc();
      for (const b of this.model.bodies) {
        for (const id of b.bodies) {
          const hb = this.host.body(id);
          if (hb) hb.group.visible = doc.nodes[id]?.visible ?? true;
        }
      }
    }
    for (const r of this.rigid) {
      r.dress?.dispose();
      r.group.removeFromParent();
      for (const c of r.group.children) (c as Mesh | LineSegments).geometry.dispose();
    }
    for (const s of this.skins) {
      s.mesh.removeFromParent();
      s.edges.removeFromParent();
      s.mesh.geometry.dispose();
      s.edges.geometry.dispose();
    }
    this.rigid = [];
    this.skins = [];
    this.chains = [];
  }
}
