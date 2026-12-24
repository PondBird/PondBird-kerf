import {
  Box3, CatmullRomCurve3, Color, CubicBezierCurve3, EdgesGeometry, Group, LineBasicMaterial, LineSegments, Material, Matrix4, Mesh,
  MeshStandardMaterial, Object3D, TubeGeometry, Vector3,
} from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { Doc, Vec3 } from '../core/types';
import type { GeometryEngine } from '../core/kernel';
import { toBufferGeometry } from '../core/analysis';
import { fmtAmps, withoutRotors, type Mechanism, type RunState } from '../core/mechanism';
import { routedWires, runWirePaths, type RunLink } from '../core/route';
import { saySpeed } from '../core/jointmotion';
import { Motion } from '../core/motion';
import { chainMover, type ChainMover } from './chainmover';

export interface RunHost {
  doc(): Doc;
  engine: GeometryEngine;
  body(id: string): { group: Group; mesh: Mesh; edges: LineSegments } | undefined;
  invalidate(): void;
}

interface DriverParts {
  still: Group | null;
  rotor: Group | null;
  group: number;
}

const WIRE_RED = new Color('#d63a2f');
const WIRE_BLACK = new Color('#26292e');
const WIRE_LINK = new Color('#9aa1a9');
const fmtRpm = (r: number) => `${Math.round(Math.abs(r)).toLocaleString('en')} rpm`;

/** Run mode in the 3D view: turns rotors and the bodies they drive, draws wires and speed labels. */
export class RunView {
  readonly root = new Group();
  private still = new Group();
  private wires = new Group();
  private labels = new Group();
  private mech: Mechanism | null = null;
  private state: RunState | null = null;
  private parts = new Map<string, DriverParts>();
  /** Chains, drawn going round: by index into the mechanism's belts. */
  private chains: { belt: number; id: string; group: Group; mover: ChainMover }[] = [];
  /** Where everything that turns is. A running board's twin can own it instead. */
  motion: Motion | null = null;
  /**
   * Set while firmware drives the design: advances the twin by this much
   * simulated time instead of turning things at steady speeds.
   */
  driver: ((simDt: number) => void) | null = null;
  private rate = 1;
  /** Wires from battery packs to motors, routed around the parts in between, for the design as it was routed. */
  private wirePaths: { key: string; paths: { plus: Vec3[] | null; minus: Vec3[] | null }[] } | null = null;
  private wireJob = 0;
  playing = true;
  active = false;

  constructor(private host: RunHost) {
    this.root.add(this.still, this.wires, this.labels);
  }

  /** Shows a mechanism and its solved state. Rebuilds geometry only when the mechanism changed. */
  show(mech: Mechanism, state: RunState, rate: number, motion?: Motion) {
    this.active = true;
    if (mech !== this.mech) {
      this.restoreBodies();
      this.disposeParts();
      this.mech = mech;
      this.buildParts();
    }
    if (motion) this.motion = motion;
    else if (this.motion?.mech !== mech) this.motion = new Motion(mech);
    this.state = state;
    this.rate = rate;
    this.motion!.setState(state);
    this.buildWires();
    this.buildLabels();
    this.afterSync();
    this.apply();
  }

  /** New speeds and currents while firmware runs: updates the labels without rebuilding the rest. */
  update(state: RunState) {
    if (!this.mech) return;
    this.state = state;
    this.buildLabels();
    this.host.invalidate();
  }

  /** Puts everything back as the design draws it. */
  clear() {
    this.active = false;
    this.restoreBodies();
    this.disposeParts();
    this.clearGroup(this.wires);
    this.clearGroup(this.labels);
    this.wireJob++;
    this.mech = null;
    this.state = null;
    this.motion = null;
    this.driver = null;
    this.host.invalidate();
  }

  /** Starts every part from its design position again. */
  restart() {
    this.motion?.restart();
    this.apply();
  }

  /** The viewport rebuilt its body objects: hide the motor bodies again and keep driven bodies under our control. */
  afterSync() {
    if (!this.mech) return;
    for (const d of this.mech.drivers) {
      const b = this.host.body(d.id);
      const p = this.parts.get(d.id);
      if (!b || !p?.still) continue;
      b.group.visible = false;
      // share the body's material so selection highlighting still shows
      for (const g of [p.still, p.rotor]) {
        for (const c of g?.children ?? []) {
          if (c instanceof LineSegments) c.material = b.edges.material;
          else if (c instanceof Mesh) c.material = b.mesh.material;
        }
      }
    }
    for (const c of this.chains) {
      const b = this.host.body(c.id);
      if (!b) continue;
      b.group.visible = false;
      (c.group.children[0] as Mesh).material = b.mesh.material;
      (c.group.children[1] as LineSegments).material = b.edges.material;
    }
    for (const id of this.movingBodies()) {
      const b = this.host.body(id);
      if (b) b.group.matrixAutoUpdate = false;
    }
    this.apply();
  }

  /** Bodies Run moves: those that turn with a gear or shaft, what is on joints, and the links of linkages. */
  private movingBodies(): string[] {
    const m = this.mech;
    if (!m) return [];
    return [...m.groups.flatMap((g) => g.bodies), ...m.joints.of.keys(), ...(m.linkages ?? []).flatMap((L) => L.links.flatMap((l) => l.bodies))];
  }

  /** Meshes that can be clicked to select a motor. */
  pickMeshes(): Mesh[] {
    const out: Mesh[] = [];
    for (const p of this.parts.values()) {
      for (const g of [p.still, p.rotor]) for (const c of g?.children ?? []) if (c instanceof Mesh) out.push(c);
    }
    for (const c of this.chains) out.push(c.group.children[0] as Mesh);
    return out;
  }

  /** Advances the motion. Returns true when something moved. */
  tick(dt: number): boolean {
    if (!this.active || !this.playing || !this.state || !this.mech || !this.motion) return false;
    const step = Math.min(dt, 0.1) * this.rate;
    let moved: boolean;
    if (this.driver) {
      this.driver(step);
      moved = true;
    } else {
      moved = this.motion.tick(step);
    }
    if (moved) this.apply();
    return moved;
  }

  // ------------------------------------------------------------------ internals

  private apply() {
    const m = this.mech;
    const motion = this.motion;
    if (!m || !motion) return;
    const R = new Matrix4();
    const base = new Matrix4();
    const put = (id: string, T: Matrix4) => {
      const b = this.host.body(id);
      if (!b) return;
      base.compose(b.group.position, b.group.quaternion, b.group.scale);
      b.group.matrix.multiplyMatrices(T, base);
      b.group.matrixWorldNeedsUpdate = true;
    };
    // what is on joints goes where they have it, taking the motors on it and what those turn along
    const on = m.joints.of, carried = (id: string | undefined) => { const i = id === undefined ? undefined : on.get(id); return i === undefined ? null : motion.pieceTransform(i); };
    for (const [id, i] of on) put(id, motion.pieceTransform(i));
    for (const g of m.groups) {
      motion.rotation(g.index, R);
      const with_ = carried(m.trains[g.train]?.drivers[0]);
      if (with_) R.premultiply(with_);
      for (const id of g.bodies) if (!on.has(id)) put(id, R);
    }
    for (const d of m.drivers) {
      const p = this.parts.get(d.id), with_ = carried(d.id);
      if (!p?.still) continue;
      if (with_) p.still.matrix.copy(with_); else p.still.matrix.identity();
      p.still.matrixWorldNeedsUpdate = true;
      if (!p.rotor) continue;
      motion.rotation(d.group, p.rotor.matrix);
      if (with_) p.rotor.matrix.premultiply(with_);
      p.rotor.matrixWorldNeedsUpdate = true;
    }
    for (const c of this.chains) {
      const b = m.belts[c.belt];
      c.mover.move(motion.beltTravel(b) / b.pitch!);
    }
    (m.linkages ?? []).forEach((L, li) => {
      L.links.forEach((l, k) => {
        motion.linkTransform(li, k, R);
        for (const id of l.bodies) if (!on.has(id)) put(id, R);
      });
    });
    this.host.invalidate();
  }

  /** A mesh and its edges for a world-space solid, drawn with the body's own materials. */
  private meshes(solid: import('manifold-3d').Manifold, id: string): [Mesh, LineSegments] {
    const b = this.host.body(id);
    const geometry = toBufferGeometry(solid);
    const mesh = new Mesh(geometry, b?.mesh.material ?? new MeshStandardMaterial());
    mesh.castShadow = b?.mesh.castShadow ?? true;
    mesh.userData.id = id;
    const edges = new LineSegments(new EdgesGeometry(geometry, 24), b?.edges.material ?? new LineBasicMaterial());
    return [mesh, edges];
  }

  private buildParts() {
    const m = this.mech!;
    const doc = this.host.doc();
    const engine = this.host.engine;
    for (const d of m.drivers) {
      const parts: DriverParts = { still: null, rotor: null, group: d.group };
      if (d.rotors.length) {
        const still = engine.worldSolid(withoutRotors(doc, d.id, d.rotors), d.id);
        if (still) {
          parts.still = new Group();
          parts.still.matrixAutoUpdate = false;
          parts.still.add(...this.meshes(still, d.id));
          still.delete();
          const rotor = new Group();
          rotor.matrixAutoUpdate = false;
          for (const r of d.rotors) {
            const s = engine.worldSolid(doc, r);
            if (!s) continue;
            rotor.add(...this.meshes(s, d.id));
            s.delete();
          }
          parts.rotor = rotor;
          this.still.add(parts.still, rotor);
        }
      }
      this.parts.set(d.id, parts);
    }
    m.belts.forEach((b, belt) => {
      if (!b.pitch || !m.trains[b.train]) return;
      const s = engine.worldSolid(doc, b.id);
      if (!s) return;
      const [mesh, edges] = this.meshes(s, b.id);
      s.delete();
      const mover = chainMover(doc, b.id, mesh, edges);
      if (!mover) { mesh.geometry.dispose(); edges.geometry.dispose(); return; }
      const group = new Group();
      group.add(mesh, edges);
      this.still.add(group);
      this.chains.push({ belt, id: b.id, group, mover });
    });
  }

  private disposeParts() {
    for (const p of this.parts.values()) {
      for (const g of [p.still, p.rotor]) {
        if (!g) continue;
        g.removeFromParent();
        for (const c of g.children) (c as Mesh | LineSegments).geometry.dispose();
      }
    }
    this.parts.clear();
    for (const c of this.chains) {
      c.group.removeFromParent();
      for (const o of c.group.children) (o as Mesh | LineSegments).geometry.dispose();
    }
    this.chains = [];
  }

  private restoreBodies() {
    const m = this.mech;
    if (!m) return;
    const doc = this.host.doc();
    for (const { id } of [...m.drivers, ...this.chains]) {
      const b = this.host.body(id);
      if (b) b.group.visible = doc.nodes[id]?.visible ?? true;
    }
    for (const id of this.movingBodies()) {
      const b = this.host.body(id);
      if (!b) continue;
      b.group.matrixAutoUpdate = true;
      b.group.updateMatrix();
      b.group.matrixWorldNeedsUpdate = true;
    }
  }

  private clearGroup(g: Group) {
    for (const c of [...g.children]) {
      g.remove(c);
      if (c instanceof CSS2DObject) c.element.remove();
      const any = c as Object3D & { geometry?: { dispose(): void }; material?: Material };
      any.geometry?.dispose();
      any.material?.dispose();
    }
  }

  /** A wire as an arc between two points: for short links between cells, and when no way round the parts was found. */
  private wire(a: Vector3, b: Vector3, color: Color, radius: number) {
    const dist = a.distanceTo(b);
    const lift = new Vector3(0, 0, Math.min(60, Math.max(4, dist * 0.35)));
    const curve = new CubicBezierCurve3(a, a.clone().add(lift), b.clone().add(lift), b);
    this.tube(new TubeGeometry(curve, 48, radius, 8, false), color);
  }

  /** A wire along a routed path. */
  private wireAlong(path: Vec3[], color: Color, radius: number) {
    const curve = new CatmullRomCurve3(path.map((p) => new Vector3(p[0], p[1], p[2])), false, 'centripetal');
    this.tube(new TubeGeometry(curve, Math.min(600, Math.max(24, path.length * 2)), radius, 8, false), color);
  }

  private tube(geometry: TubeGeometry, color: Color) {
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.5, metalness: 0 }));
    mesh.castShadow = true;
    this.wires.add(mesh);
  }

  private buildWires() {
    this.clearGroup(this.wires);
    const m = this.mech!;
    const s = this.state!;
    const used = new Set<number>();
    const r = 0.7;
    // wires that were routed are already in the design; the rest are drawn here, around the parts
    const links: (RunLink & { d: Mechanism['drivers'][number]; pack: Mechanism['packs'][number] })[] = [];
    for (const d of m.drivers) {
      const st = s.drivers.get(d.id);
      if (st?.pack === null || st?.pack === undefined) continue;
      const p = m.packs[st.pack];
      used.add(p.index);
      const routed = routedWires(this.host.doc(), d.id, p.batteries);
      if (d.terminals && (!routed.plus || !routed.minus)) links.push({ driver: d.id, battery: p.batteries[0], plus: !routed.plus, minus: !routed.minus, d, pack: p });
    }
    for (const pi of used) {
      const ids = m.packs[pi].batteries;
      for (let i = 0; i + 1 < ids.length; i++) {
        const a = m.batteries.find((b) => b.id === ids[i])!;
        const b = m.batteries.find((x) => x.id === ids[i + 1])!;
        this.wire(a.terminals[0], b.terminals[1], WIRE_LINK, r * 0.8);
      }
    }
    if (!links.length) return;
    const doc = this.host.doc();
    const key = JSON.stringify([links.map((l) => [l.driver, l.battery, l.plus, l.minus]), doc.order, doc.nodes]);
    if (this.wirePaths?.key === key) {
      links.forEach((l, i) => {
        const p = this.wirePaths!.paths[i];
        if (l.plus) { if (p?.plus) this.wireAlong(p.plus, WIRE_RED, r); else this.wire(l.pack.plus, l.d.terminals![0], WIRE_RED, r); }
        if (l.minus) { if (p?.minus) this.wireAlong(p.minus, WIRE_BLACK, r); else this.wire(l.pack.minus, l.d.terminals![1], WIRE_BLACK, r); }
      });
      return;
    }
    // finding a way round the parts takes a moment: draw the rest first
    const job = ++this.wireJob;
    setTimeout(() => {
      if (job !== this.wireJob || !this.active || this.mech !== m) return;
      let paths: { plus: Vec3[] | null; minus: Vec3[] | null }[];
      try {
        paths = runWirePaths(doc, this.host.engine, links.map(({ driver, battery, plus, minus }) => ({ driver, battery, plus, minus })));
      } catch {
        paths = links.map(() => ({ plus: null, minus: null }));
      }
      this.wirePaths = { key, paths };
      if (this.host.doc() === doc) {
        this.buildWires();
        this.host.invalidate();
      }
    }, 30);
  }

  private label(text: string, at: Vector3, kind = '') {
    const el = document.createElement('div');
    el.className = `run-label${kind ? ` ${kind}` : ''}`;
    el.textContent = text;
    const obj = new CSS2DObject(el);
    obj.position.copy(at);
    this.labels.add(obj);
  }

  private buildLabels() {
    this.clearGroup(this.labels);
    const m = this.mech!;
    const s = this.state!;
    for (const d of m.drivers) {
      const st = s.drivers.get(d.id);
      if (!st) continue;
      const box = new Box3();
      const b = this.host.body(d.id);
      if (b) box.setFromObject(b.mesh);
      const top = box.isEmpty() ? d.axis.origin : new Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.max.z);
      const text = st.status === 'servo' ? `${st.servo?.sweep ? 'Sweeping' : `To ${st.servo?.target}°`} · ${fmtAmps(st.amps)}`
        : d.spec.kind === 'engine' ? (st.status === 'running' ? fmtRpm(st.rpm) : st.status === 'off' ? 'Off' : st.status === 'jammed' ? 'Jammed' : 'Stalled')
        : st.status === 'running' ? `${fmtRpm(st.rpm)} · ${fmtAmps(st.amps)}`
          : st.status === 'off' ? (st.looseWires?.length ? 'Wires not connected' : 'Off') : st.status === 'low-voltage' ? 'Voltage too low' : st.status === 'jammed' ? 'Jammed' : `Stalled · ${fmtAmps(st.amps)}`;
      this.label(text, top, st.status === 'running' || st.status === 'servo' ? '' : 'stopped');
    }
    // one label for each thing that turns: like wheels made together share the first one's,
    // on whichever of its parts is clearest of the labels there already
    const taken = this.labels.children.map((c) => c.position.clone());
    const said = new Set<string>();
    m.joints.pieces.forEach((p, i) => {
      const v = s.joints[i];
      if (!v || (v.by !== 'motor' && v.by !== 'drive') || (v.mode !== 'run' && v.mode !== 'swing') || !v.speed) return;
      const key = `${p.name.replace(/ \d+$/, '')} ${Math.round(Math.abs(v.speed))}`;
      if (said.has(key) || m.groups.some((g) => g.drivers.length && g.bodies.some((b) => p.bodies.includes(b)))) return;
      said.add(key);
      const spots = p.bodies.flatMap((id) => {
        const b = this.host.body(id), box = b && new Box3().setFromObject(b.mesh);
        return box && !box.isEmpty() ? [new Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.max.z)] : [];
      });
      const clear = (q: Vector3) => Math.min(...taken.map((t) => t.distanceTo(q)), Infinity);
      const at = spots.sort((a, b) => clear(b) - clear(a))[0];
      if (!at) return;
      taken.push(at);
      this.label(saySpeed(v), at, 'quiet');
    });
    for (const g of m.groups) {
      if (!g.bodies.length || !g.gears.length || g.bodies.some((id) => m.joints.of.has(id))) continue;
      const st = s.groups[g.index];
      const box = new Box3();
      for (const id of g.bodies) {
        const b = this.host.body(id);
        if (b) box.expandByObject(b.mesh);
      }
      if (box.isEmpty()) continue;
      this.label(fmtRpm(st.rpm), new Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.max.z), 'quiet');
    }
  }
}
