/**
 * Physics mode, step 2: runs the model in the Rapier physics engine.
 *
 * Units are mm, kg and s throughout (gravity 9810 mm/s², torques in
 * kg·mm²/s², a millionth of a N·m). Time is stepped finely enough for the
 * fastest thing in the design: a top spinning at 3000 rpm needs about 2000
 * steps a second to precess and stay up, as a real one does.
 *
 * Rapier does the rigid bodies, contacts with friction and bounce, hinges,
 * slides and the springy joints of soft parts. On top of it:
 * - DC motors push with the torque their speed allows (back-EMF), and push
 *   their housing the other way.
 * - Gears in mesh are coupled so their speeds keep their tooth ratio, passing
 *   torque both ways; their teeth do not collide.
 * - Conveyor belts carry what sits on them along at the belt's speed.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { PhysicsModel, PhysBelt, PhysBody, PhysJoint } from './model';
import { aboutAxis, principal, quatOf, type V3 } from './mass';

export type Rapier = typeof RAPIER_NS;
type World = InstanceType<Rapier['World']>;
type RigidBody = ReturnType<World['createRigidBody']>;
type Joint = ReturnType<World['createImpulseJoint']>;

let loading: Promise<Rapier> | null = null;

/** Loads the physics engine (about 1.6 MB) the first time Physics opens. */
export function loadRapier(): Promise<Rapier> {
  loading ??= import('@dimforge/rapier3d-compat').then(async (m) => {
    const R = (m.default ?? m) as Rapier;
    await R.init();
    return R;
  });
  return loading;
}

/** N·m to the engine's kg·mm²/s². */
const NM = 1e6;
const tmpV = new Vector3();
const tmpQ = new Quaternion();
const tmpM = new Matrix4();
const ONE = new Vector3(1, 1, 1);

interface Seg {
  rb: RigidBody;
  /** Where it started. */
  p0: Vector3;
  q0: Quaternion;
}

interface GearLink {
  a: RigidBody;
  b: RigidBody;
  sa: RigidBody | null;
  sb: RigidBody | null;
  ratio: number;
  axisA: Vector3;
  axisB: Vector3;
  /** The axle points, in each body's own frame. */
  pa: Vector3;
  pb: Vector3;
  /** Inertia about each gear's own axle (not its centre of mass: a pointer on a wheel moves it off). */
  invIA: number;
  invIB: number;
  /** Angle the pair has slipped from the tooth ratio, rad (made up for a little each step). */
  slip: number;
}

interface MotorRun {
  index: number;
  rotor: RigidBody;
  housing: RigidBody;
  axis0: Vector3;
  q0: Quaternion;
  joint: Joint | null;
  /** Servos: the angle it is heading for now (rad), moved toward the target at the servo's speed. */
  command: number;
  /** Servos that sweep: which end they are heading for. */
  sweepTo: number;
}

export interface BodyReadout {
  /** mm/s of its centre of mass. */
  speed: number;
  /** rpm, its fastest turning. */
  rpm: number;
  /** Height of its centre of mass, mm. */
  height: number;
}

export class PhysicsWorld {
  readonly world: World;
  /** Simulated seconds since the start. */
  time = 0;
  /** Seconds per step. */
  readonly dt: number;
  /** Per model body: its engine bodies (one, or a soft part's pieces). */
  readonly segs: Seg[][] = [];
  private gearLinks: GearLink[] = [];
  /** Run before each step: a mouse pulling a part. */
  beforeStep: (() => void) | null = null;
  private motorRuns: MotorRun[] = [];
  private belts: { belt: PhysBelt; host: RigidBody; drive: RigidBody | null; support: RigidBody | null; runs: RigidBody[] }[] = [];
  private noContact = new Set<string>();
  /** Rapier only runs the contact filter (hooks) when stepping with an event queue. */
  private events: InstanceType<Rapier['EventQueue']>;
  private hooks: { filterContactPair: (c1: number, c2: number, b1: number, b2: number) => number | null; filterIntersectionPair: () => boolean };
  /** Engine body handle to model body index. */
  private owner = new Map<number, number>();
  /** Average time one step took, ms, to keep up with real time without freezing the page. */
  private stepMs = 0.05;
  /** Fraction of the asked-for time the last `advance` managed (1 when it kept up). */
  keptUp = 1;

  constructor(private R: Rapier, readonly model: PhysicsModel) {
    this.world = new R.World({ x: 0, y: 0, z: -model.gravity * 1000 });
    const soft = model.bodies.some((b) => b.soft);
    // fine enough to follow the fastest spin (about 3° a step), and soft parts' springs
    const fastest = Math.max(model.maxOmega, 1);
    let dt = Math.min(1 / 480, 0.05 / fastest);
    if (soft) dt = Math.min(dt, 1 / 1500);
    this.dt = Math.max(dt, 1 / 3000);
    const ip = this.world.integrationParameters;
    ip.dt = this.dt;
    ip.lengthUnit = Math.max(5, Math.min(200, model.size / 4));
    ip.numSolverIterations = soft || model.joints.length > 4 ? 8 : 4;
    this.events = new R.EventQueue(false);
    this.hooks = {
      filterContactPair: (_c1, _c2, b1, b2) => (this.noContact.has(pairKey(b1, b2)) ? null : R.SolverFlags.COMPUTE_IMPULSE),
      filterIntersectionPair: () => true,
    };
    model.bodies.forEach((b) => this.segs.push(this.addBody(b)));
    if (model.floor !== null) {
      // a slab with its top on the grid, as deep as it is wide, so anything below the grid is inside it and pushed up
      const S = Math.max(2000, model.size * 20);
      const floor = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 0, model.floor - S));
      this.world.createCollider(R.ColliderDesc.cuboid(S, S, S).setFriction(0.6).setRestitution(0.3), floor);
    }
    for (const j of model.joints) this.addJoint(j);
    this.addMotors();
    this.addGears();
    this.addBelts();
    this.addSoftSprings();
    // assemblies drawn partly below the grid start standing on it: every part of one raised together, so joints still line up
    model.bodies.forEach((b, i) => {
      if (!b.lift) return;
      for (const seg of this.segs[i]) {
        const t = seg.rb.translation();
        seg.rb.setTranslation({ x: t.x, y: t.y, z: t.z + b.lift }, true);
      }
    });
  }

  // ---------------------------------------------------------------- building

  private addBody(b: PhysBody): Seg[] {
    const R = this.R;
    if (b.soft) return this.addSoft(b);
    const com = new Vector3(...b.mass.com);
    const desc = b.fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic();
    desc.setTranslation(com.x, com.y, com.z);
    if (!b.fixed) {
      const { moments, axes } = principal(b.mass.inertia);
      const [x, y, z, w] = quatOf(axes);
      desc.setAdditionalMassProperties(Math.max(b.mass.mass, 1e-6), { x: 0, y: 0, z: 0 }, { x: Math.max(moments[0], 1e-9), y: Math.max(moments[1], 1e-9), z: Math.max(moments[2], 1e-9) }, { x, y, z, w });
      desc.setCanSleep(false).setCcdEnabled(true).setLinearDamping(0.005).setAngularDamping(0.01);
      if (b.velocity) desc.setLinvel(...b.velocity);
      if (b.spin) desc.setAngvel({ x: b.spin.axis[0] * b.spin.omega, y: b.spin.axis[1] * b.spin.omega, z: b.spin.axis[2] * b.spin.omega });
    }
    const rb = this.world.createRigidBody(desc);
    this.owner.set(rb.handle, b.index);
    for (const piece of b.pieces) {
      if (piece.ghost) continue;
      const local = new Float32Array(piece.mesh.positions.length);
      for (let i = 0; i < local.length; i += 3) {
        local[i] = piece.mesh.positions[i] - com.x;
        local[i + 1] = piece.mesh.positions[i + 1] - com.y;
        local[i + 2] = piece.mesh.positions[i + 2] - com.z;
      }
      let cd = null;
      if (b.fixed) cd = R.ColliderDesc.trimesh(local, piece.mesh.indices);
      else if (piece.convex) cd = R.ColliderDesc.convexHull(local);
      else {
        try {
          cd = R.ColliderDesc.convexDecomposition(local, piece.mesh.indices);
        } catch {
          cd = null;
        }
        cd ??= R.ColliderDesc.convexHull(local);
      }
      if (!cd) continue;
      cd.setDensity(0).setFriction(b.friction).setRestitution(b.restitution);
      cd.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
      this.world.createCollider(cd, rb);
    }
    return [{ rb, p0: com.clone(), q0: new Quaternion() }];
  }

  /** A soft part: its pieces, each a body turned so its X runs along the part. */
  private addSoft(b: PhysBody): Seg[] {
    const R = this.R;
    const s = b.soft!;
    const q = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), new Vector3(...s.axis));
    const inv = q.clone().invert();
    const out: Seg[] = [];
    for (const piece of s.pieces) {
      const com = new Vector3(...piece.mass.com);
      const desc = R.RigidBodyDesc.dynamic().setTranslation(com.x, com.y, com.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
      // inertia in the piece's own (turned) frame
      const I = piece.mass.inertia;
      const M = new Matrix4().makeRotationFromQuaternion(inv);
      const e = M.elements;
      const Rm = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
      const local = mul3(mul3(Rm, I), transpose3(Rm));
      const { moments, axes } = principal(local as never);
      const [x, y, z, w] = quatOf(axes);
      desc.setAdditionalMassProperties(Math.max(piece.mass.mass, 1e-7), { x: 0, y: 0, z: 0 }, { x: Math.max(moments[0], 1e-10), y: Math.max(moments[1], 1e-10), z: Math.max(moments[2], 1e-10) }, { x, y, z, w });
      desc.setCanSleep(false).setLinearDamping(0.01).setAngularDamping(0.05);
      if (b.velocity) desc.setLinvel(...b.velocity);
      const rb = this.world.createRigidBody(desc);
      this.owner.set(rb.handle, b.index);
      const pts = new Float32Array(piece.mesh.positions.length);
      for (let i = 0; i < pts.length; i += 3) {
        tmpV.set(piece.mesh.positions[i] - com.x, piece.mesh.positions[i + 1] - com.y, piece.mesh.positions[i + 2] - com.z).applyQuaternion(inv);
        pts[i] = tmpV.x;
        pts[i + 1] = tmpV.y;
        pts[i + 2] = tmpV.z;
      }
      const cd = R.ColliderDesc.convexHull(pts);
      if (cd) {
        cd.setDensity(0).setFriction(b.friction).setRestitution(b.restitution).setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
        this.world.createCollider(cd, rb);
      }
      out.push({ rb, p0: com.clone(), q0: q.clone() });
    }
    // neighbouring pieces overlap a little at their cut faces: they must not push apart
    for (let i = 0; i + 1 < out.length; i++) this.noContact.add(pairKey(out[i].rb.handle, out[i + 1].rb.handle));
    return out;
  }

  /** The engine body of model body `i` nearest a world point (a soft part's piece, or the body). */
  private nearest(i: number, at: Vector3): RigidBody {
    const segs = this.segs[i];
    if (segs.length === 1) return segs[0].rb;
    let best = segs[0], d = Infinity;
    for (const s of segs) {
      const k = s.p0.distanceToSquared(at);
      if (k < d) { d = k; best = s; }
    }
    return best.rb;
  }

  private local(rb: RigidBody, world: Vector3): { x: number; y: number; z: number } {
    const t = rb.translation(), r = rb.rotation();
    tmpQ.set(r.x, r.y, r.z, r.w).invert();
    const v = world.clone().sub(new Vector3(t.x, t.y, t.z)).applyQuaternion(tmpQ);
    return { x: v.x, y: v.y, z: v.z };
  }

  private addJoint(j: PhysJoint): Joint | null {
    const R = this.R;
    const at = new Vector3(...j.at);
    const ra = this.nearest(j.a, at), rb = this.nearest(j.b, at);
    const axis = { x: j.axis[0], y: j.axis[1], z: j.axis[2] };
    let joint: Joint | null = null;
    if (j.kind === 'weld') {
      const qa = ra.rotation(), qb = rb.rotation();
      joint = this.world.createImpulseJoint(R.JointData.fixed(this.local(ra, at), { x: -qa.x, y: -qa.y, z: -qa.z, w: qa.w }, this.local(rb, at), { x: -qb.x, y: -qb.y, z: -qb.z, w: qb.w }), ra, rb, true);
    } else if (j.kind === 'hinge') {
      // b holds a: the hinge turns a relative to b
      joint = this.world.createImpulseJoint(R.JointData.revolute(this.local(rb, at), this.local(ra, at), axis), rb, ra, true);
    } else if (j.slide) {
      // a pin in a slot: the slot's body holds a small slider that runs along it, and the pin turns in the slider
      const mA = this.model.bodies[j.a].mass.mass, mB = this.model.bodies[j.b].mass.mass;
      const m = Math.max(1e-6, 0.05 * Math.min(mA || 1, mB || 1));
      const slider = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z)
        .setAdditionalMassProperties(m, { x: 0, y: 0, z: 0 }, { x: m * 4, y: m * 4, z: m * 4 }, { x: 0, y: 0, z: 0, w: 1 }).setCanSleep(false));
      const sd = R.JointData.prismatic(this.local(rb, at), { x: 0, y: 0, z: 0 }, { x: j.slide.dir[0], y: j.slide.dir[1], z: j.slide.dir[2] });
      sd.limitsEnabled = true;
      sd.limits = [Math.min(j.slide.lo, 0), Math.max(j.slide.hi, 0)];
      this.world.createImpulseJoint(sd, rb, slider, true);
      joint = this.world.createImpulseJoint(R.JointData.revolute({ x: 0, y: 0, z: 0 }, this.local(ra, at), axis), slider, ra, true);
    }
    joint?.setContactsEnabled(false);
    this.noContact.add(pairKey(ra.handle, rb.handle));
    return joint;
  }

  private addMotors() {
    const R = this.R;
    this.model.motors.forEach((m, index) => {
      const rotor = this.segs[m.rotor][0].rb, housing = this.segs[m.housing][0].rb;
      const run: MotorRun = { index, rotor, housing, axis0: new Vector3(...m.axis).normalize(), q0: new Quaternion(), joint: null, command: 0, sweepTo: -Math.PI / 2 };
      if (m.stepper || m.servo) {
        // the motor drives through a second hinge on the same axis, with its own motor
        const at = new Vector3(...m.at);
        const jd = R.JointData.revolute(this.local(housing, at), this.local(rotor, at), { x: m.axis[0], y: m.axis[1], z: m.axis[2] });
        const joint = this.world.createImpulseJoint(jd, housing, rotor, true) as Joint & {
          configureMotorModel(model: number): void; configureMotorVelocity(v: number, f: number): void;
          configureMotor(p: number, v: number, k: number, c: number): void; setMotorMaxForce(f: number): void;
        };
        joint.setContactsEnabled(false);
        joint.configureMotorModel(R.MotorModel.ForceBased);
        if (m.stepper) {
          const tau = m.stepper.torque * NM;
          joint.setMotorMaxForce(tau);
          joint.configureMotorVelocity(m.stepper.omega, tau / 0.2);
        } else if (m.servo) {
          joint.setMotorMaxForce(m.servo.torque * NM);
        }
        run.joint = joint;
      }
      this.motorRuns.push(run);
    });
  }

  private addGears() {
    for (const g of this.model.gears) {
      const a = this.segs[g.a][0].rb, b = this.segs[g.b][0].rb;
      const A = this.model.bodies[g.a], B = this.model.bodies[g.b];
      const onAxle = (body: PhysBody, axis: V3, at: V3) => {
        const r = new Vector3(...body.mass.com).sub(new Vector3(...at));
        const d = r.addScaledVector(new Vector3(...axis), -r.dot(new Vector3(...axis)));
        const I = aboutAxis(body.mass.inertia, axis) + body.mass.mass * d.lengthSq();
        return body.fixed || I <= 0 ? 0 : 1 / I;
      };
      this.gearLinks.push({
        a, b, ratio: g.ratio,
        sa: g.supportA >= 0 ? this.segs[g.supportA][0].rb : null,
        sb: g.supportB >= 0 ? this.segs[g.supportB][0].rb : null,
        axisA: new Vector3(...g.axisA), axisB: new Vector3(...g.axisB),
        pa: new Vector3(...g.atA).sub(new Vector3(...A.mass.com)), pb: new Vector3(...g.atB).sub(new Vector3(...B.mass.com)),
        invIA: onAxle(A, g.axisA, g.atA), invIB: onAxle(B, g.axisB, g.atB), slip: 0,
      });
      this.noContact.add(pairKey(a.handle, b.handle));
    }
  }

  /** Belts: they pass through their rollers; their runs that face up are boxes that move things along. */
  private addBelts() {
    const R = this.R;
    for (const belt of this.model.belts) {
      const host = this.segs[belt.body]?.[0]?.rb;
      if (!host) continue;
      const through = belt.through.map((i) => this.segs[i]?.[0]?.rb).filter((rb): rb is RigidBody => !!rb);
      for (const t of through) this.noContact.add(pairKey(host.handle, t.handle));
      const runs = belt.runs.map((run) => {
        const [x, y, z, w] = run.rotation;
        const kb = this.world.createRigidBody(R.RigidBodyDesc.kinematicVelocityBased().setTranslation(...run.centre).setRotation({ x, y, z, w }));
        const cd = R.ColliderDesc.cuboid(...run.half).setFriction(0.9).setRestitution(0.1);
        cd.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
        this.world.createCollider(cd, kb);
        this.owner.set(kb.handle, belt.body);
        for (const t of [host, ...through]) this.noContact.add(pairKey(kb.handle, t.handle));
        return kb;
      });
      const d = belt.drive;
      this.belts.push({
        belt, host, runs,
        drive: d ? this.segs[d.body]?.[0]?.rb ?? null : null,
        support: d && d.support >= 0 ? this.segs[d.support]?.[0]?.rb ?? null : null,
      });
    }
  }

  /** How fast a belt goes now, mm/s along its runs: its driving roller's spin (relative to what holds it) × radius. */
  beltSpeed(i: number): number {
    const b = this.belts[i];
    if (!b) return 0;
    const d = b.belt.drive;
    if (!d || !b.drive) return b.belt.speed;
    // the belt's axis turns with the belt's body
    const r = b.host.rotation();
    const q0 = this.segs[b.belt.body][0].q0;
    const axis = new Vector3(...d.axis).applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w).multiply(q0.clone().invert()));
    return (this.spinAbout(b.drive, axis) - this.spinAbout(b.support, axis)) * d.radius;
  }

  /** The belts' runs follow their belt's body and move at the belt's speed. */
  private moveBelts() {
    const M = new Matrix4(), q = new Quaternion(), p = new Vector3(), dir = new Vector3(), arm = new Vector3();
    this.belts.forEach((b, i) => {
      const speed = this.beltSpeed(i);
      this.delta(b.belt.body, 0, M);
      M.decompose(p, q, tmpV);
      const t = b.host.translation(), w = b.host.angvel(), v = b.host.linvel();
      b.belt.runs.forEach((run, k) => {
        const kb = b.runs[k];
        p.set(...run.centre).applyMatrix4(M);
        const [x, y, z, ww] = run.rotation;
        const rq = new Quaternion(x, y, z, ww).premultiply(q);
        kb.setTranslation({ x: p.x, y: p.y, z: p.z }, false);
        kb.setRotation({ x: rq.x, y: rq.y, z: rq.z, w: rq.w }, false);
        // along the run, plus how the belt's body carries that point
        dir.set(...run.dir).applyQuaternion(q).multiplyScalar(speed);
        arm.set(p.x - t.x, p.y - t.y, p.z - t.z);
        const carry = new Vector3(w.x, w.y, w.z).cross(arm);
        kb.setLinvel({ x: dir.x + v.x + carry.x, y: dir.y + v.y + carry.y, z: dir.z + v.z + carry.z }, true);
        kb.setAngvel({ x: w.x, y: w.y, z: w.z }, true);
      });
    });
  }

  /** The springs between a soft part's pieces: as stiff in bending and twist as the material and section. */
  private addSoftSprings() {
    const R = this.R;
    for (const b of this.model.bodies) {
      const s = b.soft;
      if (!s) continue;
      const segs = this.segs[b.index];
      const len = (s.t1 - s.t0) / s.segments;
      const axis = new Vector3(...s.axis);
      const q = segs[0].q0;
      const Y = new Vector3(0, 1, 0).applyQuaternion(q), Z = new Vector3(0, 0, 1).applyQuaternion(q);
      for (let i = 0; i + 1 < segs.length; i++) {
        const A = segs[i], B = segs[i + 1];
        const at = new Vector3(...s.origin).addScaledVector(axis, s.t0 + (i + 1) * len);
        const pa = s.pieces[i].mass, pb = s.pieces[i + 1].mass;
        // area moments of the section from the pieces' inertia: I = ρℓ·J + mℓ²/12
        const area = (m: typeof pa, dir: Vector3) => Math.max(1e-6, (aboutAxis(m.inertia, [dir.x, dir.y, dir.z] as V3) - (m.mass * len * len) / 12) / (s.density * len));
        const Jy = (area(pa, Y) + area(pb, Y)) / 2, Jz = (area(pa, Z) + area(pb, Z)) / 2;
        const Jt = (0.85 * 4 * Jy * Jz) / (Jy + Jz);
        // E·J/ℓ in N·m/rad, from mm⁴ and mm
        const k = (E: number, J: number) => (E * J * 1e-12) / (len * 1e-3) * NM;
        const kb = [k(s.G, Jt), k(s.E, Jy), k(s.E, Jz)];
        const Ib = Math.max(aboutAxis(pa.inertia, [Y.x, Y.y, Y.z]), 1e-9);
        const jd = R.JointData.spherical(this.local(A.rb, at), this.local(B.rb, at));
        const j0 = this.world.createImpulseJoint(jd, A.rb, B.rb, true);
        const joint = new R.SphericalImpulseJoint((j0 as never as { rawSet: never }).rawSet, (j0 as never as { bodySet: never }).bodySet, j0.handle);
        joint.setContactsEnabled(false);
        const axes = [R.JointAxis.AngX, R.JointAxis.AngY, R.JointAxis.AngZ];
        axes.forEach((ax, n) => {
          joint.configureMotorModel(ax, R.MotorModel.ForceBased);
          joint.configureMotorPosition(ax, 0, kb[n], 0.4 * Math.sqrt(kb[n] * Ib));
        });
      }
    }
  }

  // ---------------------------------------------------------------- running

  setGravity(g: number) {
    this.world.gravity = { x: 0, y: 0, z: -g * 1000 };
  }

  /**
   * Advances by `seconds` of simulated time, or as much of it as fits in about
   * `budgetMs` of computing (then `keptUp` drops below 1).
   */
  advance(seconds: number, budgetMs = 12): number {
    const want = Math.max(0, Math.round(seconds / this.dt));
    const can = Math.max(1, Math.floor(budgetMs / Math.max(this.stepMs, 0.005)));
    const n = Math.min(want, can);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) this.step();
    if (n) this.stepMs = 0.8 * this.stepMs + 0.2 * ((performance.now() - t0) / n);
    this.keptUp = want ? n / want : 1;
    return n;
  }

  /** One step of `dt`. */
  step() {
    const dt = this.dt;
    this.moveBelts();
    this.driveMotors(dt);
    this.beforeStep?.();
    this.world.step(this.events, this.hooks as never);
    this.events.clear();
    for (let pass = 0; pass < 2; pass++) for (const g of this.gearLinks) this.couple(g, dt, pass === 0);
    this.time += dt;
  }

  private axisOf(rb: RigidBody, axis0: Vector3, out: Vector3): Vector3 {
    const r = rb.rotation();
    return out.copy(axis0).applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w));
  }

  private spinAbout(rb: RigidBody | null, axis: Vector3): number {
    if (!rb) return 0;
    const w = rb.angvel();
    return w.x * axis.x + w.y * axis.y + w.z * axis.z;
  }

  /** Rotor speed relative to its housing about the motor's axis, rad/s. */
  motorSpeed(i: number): number {
    const run = this.motorRuns[i];
    if (!run) return 0;
    const axis = this.axisOf(run.housing, run.axis0, new Vector3());
    return this.spinAbout(run.rotor, axis) - this.spinAbout(run.housing, axis);
  }

  private driveMotors(dt: number) {
    for (const run of this.motorRuns) {
      const m = this.model.motors[run.index];
      if (m.dc) {
        const axis = this.axisOf(run.housing, run.axis0, new Vector3());
        const w = this.spinAbout(run.rotor, axis) - this.spinAbout(run.housing, axis);
        const { R, ke, kt, friction } = m.dc;
        const tau = (kt * (m.volts - ke * w)) / R - friction * Math.max(-1, Math.min(1, w / 2));
        const J = axis.multiplyScalar(tau * NM * dt);
        run.rotor.applyTorqueImpulse({ x: J.x, y: J.y, z: J.z }, true);
        run.housing.applyTorqueImpulse({ x: -J.x, y: -J.y, z: -J.z }, true);
      } else if (m.servo && run.joint && m.servo.torque > 0) {
        // heads for its angle no faster than the servo turns; a sweeping one swings end to end
        const goal = m.servo.sweep ? run.sweepTo : m.servo.target;
        const stepMax = m.servo.omega * dt;
        run.command += Math.max(-stepMax, Math.min(stepMax, goal - run.command));
        if (m.servo.sweep && Math.abs(run.command - run.sweepTo) < 1e-4) run.sweepTo = -run.sweepTo;
        const k = m.servo.torque * NM / 0.05;
        const I = Math.max(aboutAxis(this.model.bodies[m.rotor].mass.inertia, m.axis), 1e-6);
        (run.joint as never as { configureMotor(p: number, v: number, k: number, c: number): void }).configureMotor(run.command, 0, k, 2 * Math.sqrt(k * I));
      }
    }
  }

  /** Keeps two meshing gears at their tooth ratio, passing the torque between them. */
  private couple(g: GearLink, dt: number, first: boolean) {
    const aA = this.axisOf(g.a, g.axisA, new Vector3());
    const aB = this.axisOf(g.b, g.axisB, new Vector3());
    const wA = this.spinAbout(g.a, aA) - this.spinAbout(g.sa, aA);
    const wB = this.spinAbout(g.b, aB) - this.spinAbout(g.sb, aB);
    const C = wB - g.ratio * wA;
    if (first) g.slip += C * dt;
    // how hard each side is to turn, the frames they turn in included
    let denom = g.invIB + g.ratio * g.ratio * g.invIA;
    if (g.sa && g.sa === g.sb) denom += this.invInertiaAlong(g.sa, aA.clone().multiplyScalar(g.ratio).sub(aB));
    else {
      if (g.sb) denom += this.invInertiaAlong(g.sb, aB);
      if (g.sa) denom += g.ratio * g.ratio * this.invInertiaAlong(g.sa, aA);
    }
    if (denom <= 0) return;
    // the teeth do not let them slip: what has slipped is made up a little at a time
    const lambda = -(C + (0.1 * g.slip) / dt) / denom;
    this.turnAbout(g.b, aB, g.pb, lambda * g.invIB, g.sb);
    this.turnAbout(g.a, aA, g.pa, -g.ratio * lambda * g.invIA, g.sa);
    // what they turn in takes the reaction
    const PB = aB.clone().multiplyScalar(lambda), PA = aA.clone().multiplyScalar(-g.ratio * lambda);
    g.sb?.applyTorqueImpulse({ x: -PB.x, y: -PB.y, z: -PB.z }, true);
    g.sa?.applyTorqueImpulse({ x: -PA.x, y: -PA.y, z: -PA.z }, true);
  }

  /** u · I⁻¹ · u for a body's world inverse inertia (0 for a fixed one). */
  private invInertiaAlong(rb: RigidBody, u: Vector3): number {
    if (!rb.isDynamic()) return 0;
    const m = rb.effectiveWorldInvInertia();
    return (
      m.m11 * u.x * u.x + m.m22 * u.y * u.y + m.m33 * u.z * u.z +
      2 * (m.m12 * u.x * u.y + m.m13 * u.x * u.z + m.m23 * u.y * u.z)
    );
  }

  /** Adds a turn of `dw` rad/s about a body's axle (a line through `pLocal`, its own frame, along `axis`, world).
   *  The axle's bearing, in `support`, takes the push that swings an off-centre body round. */
  private turnAbout(rb: RigidBody, axis: Vector3, pLocal: Vector3, dw: number, support: RigidBody | null) {
    if (!dw) return;
    const r = rb.rotation(), t = rb.translation();
    const p = pLocal.clone().applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w)).add(new Vector3(t.x, t.y, t.z));
    const w = rb.angvel(), v = rb.linvel();
    // the centre of mass swings round the axle with it
    const dv = new Vector3().crossVectors(axis, new Vector3(t.x, t.y, t.z).sub(p)).multiplyScalar(dw);
    rb.setAngvel({ x: w.x + axis.x * dw, y: w.y + axis.y * dw, z: w.z + axis.z * dw }, true);
    rb.setLinvel({ x: v.x + dv.x, y: v.y + dv.y, z: v.z + dv.z }, true);
    if (support && support.isDynamic() && dv.lengthSq() > 0) {
      const m = rb.mass();
      support.applyImpulseAtPoint({ x: -m * dv.x, y: -m * dv.y, z: -m * dv.z }, { x: p.x, y: p.y, z: p.z }, true);
    }
  }


  // ---------------------------------------------------------------- reading

  /** World transform from where the design draws model body `i` (piece `seg`) to where it is now. */
  delta(i: number, seg = 0, out = new Matrix4()): Matrix4 {
    return this.moved(i, seg, out).multiply(this.model.bodies[i].start);
  }

  /** World transform from where the physics started model body `i` (piece `seg`, as its meshes are) to where it is now. */
  moved(i: number, seg = 0, out = new Matrix4()): Matrix4 {
    const s = this.segs[i][seg];
    const t = s.rb.translation(), r = s.rb.rotation();
    out.compose(tmpV.set(t.x, t.y, t.z), tmpQ.set(r.x, r.y, r.z, r.w), ONE);
    return out.multiply(tmpM.compose(s.p0, s.q0, ONE).invert());
  }

  readout(i: number): BodyReadout {
    let speed = 0, rpm = 0, height = 0, mass = 0;
    for (const s of this.segs[i]) {
      const m = s.rb.mass();
      const v = s.rb.linvel(), w = s.rb.angvel(), t = s.rb.translation();
      speed += Math.hypot(v.x, v.y, v.z) * m;
      height += t.z * m;
      mass += m;
      rpm = Math.max(rpm, Math.hypot(w.x, w.y, w.z) * 30 / Math.PI);
    }
    if (!(mass > 0)) {
      const t = this.segs[i][0].rb.translation();
      return { speed: 0, rpm: 0, height: t.z };
    }
    return { speed: speed / mass, rpm, height: height / mass };
  }

  /** The model body an engine body belongs to. */
  bodyOfHandle(handle: number): number | undefined {
    return this.owner.get(handle);
  }

  /** Where a mouse grabs model body `i` at a world point: the engine piece and the point in its own frame. */
  grabAt(i: number, at: Vector3): { seg: number; local: Vector3 } | null {
    if (!this.segs[i] || this.model.bodies[i].fixed) return null;
    const rb = this.nearest(i, at);
    const seg = this.segs[i].findIndex((s) => s.rb === rb);
    const l = this.local(rb, at);
    return { seg, local: new Vector3(l.x, l.y, l.z) };
  }

  /** Where a grabbed point is now, world. */
  grabbed(i: number, seg: number, local: Vector3, out = new Vector3()): Vector3 {
    const rb = this.segs[i][seg].rb;
    const t = rb.translation(), r = rb.rotation();
    return out.copy(local).applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w)).add(tmpV.set(t.x, t.y, t.z));
  }

  /** Pulls a body toward a point (a mouse drag): a spring with damping, mm and s. */
  pull(i: number, seg: number, local: Vector3, target: Vector3, dt: number) {
    const s = this.segs[i]?.[seg];
    if (!s || this.model.bodies[i].fixed) return;
    const p = this.grabbed(i, seg, local, new Vector3());
    const v = s.rb.linvel();
    // as if the whole part hung on it: critically damped at about 6 Hz
    const m = this.model.bodies[i].mass.mass;
    const k = m * (2 * Math.PI * 6) ** 2, c = 2 * m * 2 * Math.PI * 6;
    const F = target.clone().sub(p).multiplyScalar(k).sub(new Vector3(v.x, v.y, v.z).multiplyScalar(c));
    s.rb.applyImpulseAtPoint({ x: F.x * dt, y: F.y * dt, z: F.z * dt }, { x: p.x, y: p.y, z: p.z }, true);
  }

  dispose() {
    this.events.free();
    this.world.free();
  }
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function mul3(a: number[], b: number[]): number[] {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
}

function transpose3(a: number[]): number[] {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}
