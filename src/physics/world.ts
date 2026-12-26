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
import { gearLink, trainSpeeds, type CoilRun, type PhysicsModel, type PhysMotor, type PhysBelt, type PhysBody, type PhysDrive, type PhysJoint, type PhysPiece } from './model';
import { aboutAxis, principal, quatOf, type V3 } from './mass';
import { motorPull } from '../core/mechanism';
import { AIR, type Environment, type Prop } from './environments';
import { Flight, together, type Turner } from './flight';
import type { Lack } from '../core/powered';
import { Fluid, type FluidPart } from './fluid';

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
/** What the ground is to the collisions: the slab most things rest on, and the plane wheels roll on. */
const SLAB = 0x2000, PLANE = 0x4000;
const tmpV = new Vector3();
const tmpQ = new Quaternion();
const tmpM = new Matrix4();
const ONE = new Vector3(1, 1, 1);
const ORIGIN = { x: 0, y: 0, z: 0 };

interface Seg {
  rb: RigidBody;
  /** Where it started. */
  p0: Vector3;
  q0: Quaternion;
  /** Another body's: a spring's end, which goes where what holds it goes. */
  shared?: boolean;
}

/** A link between shafts as it runs. */
interface LinkRun {
  terms: {
    rb: RigidBody;
    support: RigidBody | null;
    axis0: Vector3;
    c: number;
    slides: boolean;
    /** The axle point in the body's own frame. */
    p: Vector3;
    /** 1 / its inertia about its own axle (not its centre of mass: a pointer on a wheel moves that off), or 1 / its mass for a slide. */
    inv: number;
    /** How far it has turned (or slid) in what holds it: how far they are off the tooth ratio is made up for a little each step. */
    gone: number;
    /** The joint it moves by, for how far that goes. */
    run?: JointRun;
  }[];
  /** What the teeth press with, evened out over a few steps: each step starts from it, so a car's whole weight can be pushed through a light gear. */
  push: number;
  /** What they pressed with in this step. */
  now: number;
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
  /** What it pulls with now, N·m. */
  pull?: number;
  /** Servos that sweep: which end they are heading for. */
  sweepTo: number;
  /** How far it has turned in its housing, rad, for motors a circuit works. */
  turned?: number;
}

/** What a circuit gives a motor for the next piece of time. */
export interface MotorFeed {
  /** DC motors: the current, A, at the speed it was worked out for (rad/s), and the share of the time its coil was joined to something. */
  amps?: number;
  at?: number;
  tied?: number;
  /** Fans: the volts it gets. */
  volts?: number;
  /** Servos and steppers: whether it has power, where the shaft should be (rad from the start), and how fast it goes there (rad/s). */
  on?: boolean;
  shaft?: number;
  speed?: number;
}

/** The hinge and slide joints of the engine can be driven and stopped at limits. */
type UnitJoint = Joint & {
  setLimits(min: number, max: number): void;
  configureMotorModel(model: number): void; configureMotorVelocity(v: number, f: number): void;
  configureMotor(p: number, v: number, k: number, c: number): void; setMotorMaxForce(f: number): void;
};

/** One of the design's joints as it runs. */
interface JointRun {
  joint: PhysJoint;
  a: RigidBody;
  b: RigidBody;
  engine: UnitJoint;
  drive?: PhysDrive;
  /** Where a drive that heads for a place wants it now, rad or mm. */
  command: number;
  /** Its turning so far, rad (a hinge may go round many times), or how far it has slid, mm. */
  travelled: number;
  /** How fast it went over the last step, rad/s or mm/s. */
  rate: number;
  /** What its motor pulls with now, N·m, about its axis. */
  pull?: number;
  /** A knuckle or a pedal: the inertia that has to swing. */
  load?: number;
  /** The upright pin a steering wheel turns about, and where it points now. */
  steer?: { engine: UnitJoint; knuckle: RigidBody; max: number; now: number };
}

/** What the person at the controls asks for. */
export interface Controls {
  /** -1 (back) to 1 (forward). null: nobody has touched the controls, so the wheels run as the design sets them. */
  drive: number | null;
  /** -1 (left) to 1 (right). */
  steer: number;
  /** Letters held down. */
  keys: Set<string>;
}

export interface JointReadout {
  /** rpm or mm/s, about or along its axis. */
  speed: number;
  /** Degrees or mm from where it started. */
  place: number;
  /** mm between the two sides of the joint: more than a hair means it is being torn apart. */
  gap: number;
  /** What its motor pulls with now, N·m. */
  pull?: number;
}

export interface BodyReadout {
  /** mm/s of its centre of mass. */
  speed: number;
  /** rpm, its fastest turning. */
  rpm: number;
  /** Height of its centre of mass, mm. */
  height: number;
}

/** The points that stick out furthest, looking from about `n` directions all round. */
function outermost(points: Float32Array, n: number): Float32Array {
  const keep = new Set<number>();
  const look = (x: number, y: number, z: number) => {
    let best = -Infinity, at = 0;
    for (let i = 0; i < points.length; i += 3) {
      const d = points[i] * x + points[i + 1] * y + points[i + 2] * z;
      if (d > best) { best = d; at = i; }
    }
    keep.add(at);
  };
  // along the axes and the corners of a box between them, so a flat bottom stays flat and square
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
    if (x || y || z) for (const lean of [0.02, -0.02]) look(x + lean, y + 1.3 * lean, z + 0.7 * lean);
  }
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5));
    look(r * Math.cos(a), r * Math.sin(a), z);
  }
  return Float32Array.from([...keep].flatMap((i) => [points[i], points[i + 1], points[i + 2]]));
}

/** What a motor pulls with at a speed (rad/s) and throttle (-1 to 1), N·m, about its axis. */
export function motorTorque(d: PhysDrive, w: number, throttle: number): number {
  const T = d.motor!.torque, top = Math.max(Math.abs(d.speed), 1e-3), want = d.speed * throttle;
  // let go, it only drags a little
  if (!throttle) return (-0.12 * T * Math.max(-top, Math.min(top, w))) / top;
  return motorPull({ torque: T, watts: d.motor!.power, droop: d.motor!.droop }, w, top, want);
}

export class PhysicsWorld {
  readonly world: World;
  /** Simulated seconds since the start. */
  time = 0;
  /** Seconds per step. */
  readonly dt: number;
  /** Per model body: its engine bodies (one, or a soft part's pieces). */
  readonly segs: Seg[][] = [];
  private links: LinkRun[] = [];
  /** Run before each step: a mouse pulling a part. */
  beforeStep: (() => void) | null = null;
  private motorRuns: MotorRun[] = [];
  private jointRuns: JointRun[] = [];
  readonly controls: Controls = { drive: null, steer: 0, keys: new Set() };
  private belts: { belt: PhysBelt; host: RigidBody; drive: RigidBody | null; support: RigidBody | null; runs: RigidBody[] }[] = [];
  private beltGone: number[] = [];
  private noContact = new Set<string>();
  /** Rapier only runs the contact filter (hooks) when stepping with an event queue. */
  private events: InstanceType<Rapier['EventQueue']>;
  private hooks: { filterContactPair: (c1: number, c2: number, b1: number, b2: number) => number | null; filterIntersectionPair: () => boolean };
  private floorBody: RigidBody | null = null;
  /** The flat floor only wheels touch. */
  private plane: number | null = null;
  /** What stands in the environment: kerbs, walls, furniture. */
  private standing: RigidBody | null = null;
  /** Ground that is not flat: the piece of it round the design now, and where its middle is. */
  private terrain: { handle: number; x: number; y: number; reach: number } | null = null;
  /** The air, and the water, round what moves. */
  readonly fluid: Fluid;
  /** Drones' flight controllers, and the throttle of what propellers push along. */
  readonly flight: Flight;
  private floorReach = 0;
  private steps = 0;
  /** Engine body handle to model body index. */
  private owner = new Map<number, number>();
  /** Average time one step took, ms, to keep up with real time without freezing the page. */
  private stepMs = 0.05;
  /** Fraction of the asked-for time the last `advance` managed (1 when it kept up). */
  keptUp = 1;

  constructor(private R: Rapier, readonly model: PhysicsModel) {
    this.world = new R.World({ x: 0, y: 0, z: -model.gravity * 1000 });
    const soft = model.bodies.some((b) => b.soft && (!b.soft.coil || b.soft.coil.ends.some((e) => e < 0)));
    // fine enough to follow the fastest spin (about 3° a step), and soft parts' springs
    const fastest = Math.max(model.maxOmega, 1);
    let dt = Math.min(1 / 480, 0.05 / fastest);
    if (soft) dt = Math.min(dt, 1 / 1500);
    // (the engine turns nothing by more than an eighth of a turn a step: a small drone's propellers need finer ones)
    this.dt = Math.max(dt, Math.min(1 / 3000, Math.max(1 / 8000, 0.7 / fastest)));
    const ip = this.world.integrationParameters;
    ip.dt = this.dt;
    // the engine lets nothing go faster than 400 of these a second, so it is large, and the closeness it works to is kept to the design's size
    const near = Math.max(5, Math.min(200, model.size / 4)) / 200;
    ip.lengthUnit = 200;
    ip.normalizedAllowedLinearError *= near;
    ip.normalizedPredictionDistance *= near;
    // sweeping every shape along its path keeps small fast things from passing through walls. What drives along has
    // steps short enough without it, and it takes most of the time of a machine of many parts
    if (model.joints.some((j) => j.way) || (!soft && 1 / this.dt > 1200 && model.bodies.some((b) => b.whirls))) ip.maxCcdSubsteps = 0;
    // the light free end of a spring carries all that is on it: firmer ground, so it does not sink in
    if (model.bodies.some((b) => b.soft?.coil?.ends.some((e) => e < 0))) ip.contact_natural_frequency = 80;
    ip.numSolverIterations = soft || model.joints.length > 4 ? 8 : 4;
    this.events = new R.EventQueue(false);
    this.hooks = {
      filterContactPair: (_c1, _c2, b1, b2) => (this.noContact.has(pairKey(b1, b2)) ? null : R.SolverFlags.COMPUTE_IMPULSE),
      filterIntersectionPair: () => true,
    };
    model.bodies.forEach((b) => this.segs.push(b.soft?.coil ? [] : this.addBody(b)));
    for (const b of model.bodies) if (b.soft?.coil) this.segs[b.index] = this.addCoil(b, b.soft.coil);
    const env = model.env;
    if (env.ground.height) {
      this.floorBody = this.world.createRigidBody(R.RigidBodyDesc.fixed());
      this.layGround(env.centre[0], env.centre[1]);
    } else if (model.floor !== null) {
      const { friction, restitution } = env.ground;
      const lay = (cd: InstanceType<Rapier['ColliderDesc']>) => { cd.setFriction(friction).setRestitution(restitution); if (env.ground.slippery) cd.setFrictionCombineRule(R.CoefficientCombineRule.Min); return cd; };
      // a slab with its top on the grid, as deep as it is wide, so anything below the grid is inside it and pushed up
      const S = Math.max(2000, model.size * 20);
      const floor = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 0, model.floor - S));
      this.world.createCollider(lay(R.ColliderDesc.cuboid(S, S, S)), floor);
      // wheels roll on an exact plane instead: now and then the engine takes a rolling cylinder on a big slab for one hit from the side
      if (model.bodies.some((b) => b.round)) this.plane = this.world.createCollider(lay(new R.ColliderDesc(new R.HalfSpace({ x: 0, y: 0, z: 1 })).setTranslation(0, 0, S)), floor).handle;
      this.floorBody = floor;
      this.floorReach = S;
    }
    this.furnish(env);
    for (const j of model.joints) this.addJoint(j);
    this.settleMachines();
    this.addMotors();
    this.addGears();
    this.addBelts();
    this.addSoftSprings();
    this.addCoilSprings();
    this.sortContacts();
    // assemblies drawn partly below the grid start standing on it: every part of one raised together, so joints still line up
    model.bodies.forEach((b, i) => {
      if (!b.lift) return;
      for (const seg of this.segs[i]) {
        if (seg.shared) continue;
        const t = seg.rb.translation();
        seg.rb.setTranslation({ x: t.x, y: t.y, z: t.z + b.lift }, true);
      }
    });
    const pull = () => -this.world.gravity.z;
    const group = this.groups();
    this.fluid = new Fluid(env, this.fluidParts(group), this.dt, pull);
    this.flight = new Flight(model.bodies.map((b, i) => {
      const s = this.segs[i][0];
      return { rb: s.rb, p0: s.p0, q0: s.q0, mass: b.mass.mass, com: b.mass.com, inertia: b.mass.inertia, fixed: b.fixed };
    }), group, this.turners(), env.air, this.dt, pull, model.size, env.room?.height ?? 0, model.brain);
    this.findSides();
  }

  /** The body the camera goes along with, of what flies or is blown along. */
  get leader(): number | null {
    return this.flight.crafts[0]?.main ?? this.flight.thrusters[0]?.turner.housing ?? null;
  }

  /** Whether it turns by driving one side faster than the other, as a tank or a two-wheeled robot does. */
  get turnsBySides(): boolean {
    return this.sides.size > 0;
  }

  /**
   * What drives the wheels on each side of a machine that has nothing to steer
   * with: motors by their number, joints by theirs after them. 1 is the right.
   */
  private readonly sides = new Map<string, 1 | -1>();

  private findSides() {
    const { model } = this;
    if (model.joints.some((j) => j.steer || j.knuckle)) return;
    const all: { key: string; side: number }[] = [];
    const add = (key: string, body: number, axis: V3, way: number) => {
      const wheels = model.joints.filter((j) => j.kind === 'hinge' && j.way && (j.a === body || trainSpeeds([...model.links, ...model.gears.map(gearLink)], j.a, j.axis).has(body)));
      const main = model.driven !== null ? model.bodies[model.driven].mass.com : null;
      if (!wheels.length || !main) return;
      const at = [0, 1, 2].map((k) => wheels.reduce((s, j) => s + j.at[k], 0) / wheels.length);
      const ahead = new Vector3(...axis).cross(new Vector3(0, 0, 1)).multiplyScalar(way).normalize(), right = ahead.cross(new Vector3(0, 0, 1));
      all.push({ key, side: right.dot(new Vector3(at[0] - main[0], at[1] - main[1], 0)) });
    };
    model.motors.forEach((m, i) => { if (m.way && !m.wired) add(`m${i}`, m.rotor, m.axis, m.way); });
    model.joints.forEach((j, i) => { if (j.drive?.rolls && j.drive.mode === 'run') add(`j${i}`, j.a, j.axis, Math.sign(j.drive.speed)); });
    const far = Math.max(0, ...all.map((x) => Math.abs(x.side)));
    if (!all.some((x) => x.side > 0.3 * far) || !all.some((x) => x.side < -0.3 * far)) return;
    for (const x of all) if (Math.abs(x.side) > 0.3 * far) this.sides.set(x.key, x.side > 0 ? 1 : -1);
  }

  /** The throttle of what drives one side: less on the side it turns to. */
  private sideThrottle(key: string, throttle: number | null): number | null {
    const side = this.sides.get(key), steer = Math.max(-1, Math.min(1, this.controls.steer));
    if (!side || !steer) return throttle;
    const base = throttle ?? 1;
    return Math.max(-1, Math.min(1, base * (1 - 0.5 * Math.abs(steer)) - side * 0.5 * steer));
  }

  /** What does not move, and what it needs. */
  get lacks(): Lack[] {
    const { model, flight } = this;
    if (!flight.brainless.length) return model.lacks;
    return [...model.lacks, { kind: 'controller', bodies: flight.brainless.flatMap((i) => model.bodies[i].bodies.slice(0, 1)), text: 'Nothing keeps it level in the air or tells its motors how fast to turn. Add a flight controller.' }];
  }

  /** What is worth knowing about how it flies, or why it does not. */
  get remarks(): string[] {
    const { flight, model } = this, out = [...new Set(flight.crafts.flatMap((c) => c.notes))];
    const idle = this.fluid.idle.length;
    if (idle) out.push(`There is no air ${model.env.id === 'moon' ? 'on the Moon' : 'here'}, so ${idle > 1 ? 'the propellers have' : 'the propeller has'} nothing to push on.`);
    if (flight.crafts.some((c) => c.state === 'upside down')) out.push('It is upside down, so its motors have stopped. Restart puts it back.');
    return out;
  }

  // ---------------------------------------------------------------- building

  /** Which bodies are held together: the same number for each of them. */
  private groups(): number[] {
    const { model } = this;
    const ties: [number, number][] = [...model.joints.map((j) => [j.a, j.b] as [number, number]), ...model.motors.map((m) => [m.rotor, m.housing] as [number, number])];
    for (const l of [...model.links, ...model.gears.map(gearLink)]) for (const t of l.terms) ties.push([t.body, t.support], [t.body, l.terms[0].body]);
    return together(model.bodies.length, (i) => model.bodies[i].fixed, ties);
  }

  /** The propellers a motor turns, and what that motor can do. */
  private turners(): Turner[] {
    const { model } = this, out: Turner[] = [];
    for (const rotor of this.fluid.rotors) {
      const b = model.bodies[rotor.body];
      const m = model.motors.find((x) => x.rotor === rotor.body && x.kind !== 'fan' && (x.engine || x.dc) && x.volts);
      const j = m ? undefined : model.joints.find((x) => x.a === rotor.body && x.kind === 'hinge' && x.drive?.mode === 'run' && !x.drive.rolls);
      const axis = m?.axis ?? j?.axis;
      if (!axis) continue;
      const d = m?.engine ?? j?.drive;
      const drive = d?.motor ? { ...d, speed: Math.abs(d.speed) } : null;
      out.push({
        rotor, housing: m ? m.housing : j!.b, at: m ? m.at : j!.at, axis, inertia: aboutAxis(b.mass.inertia, axis),
        pull: (w, way) => {
          if (drive) return way * motorTorque(drive, w * way, 1) * NM;
          if (m) return ((m.dc!.kt * (way * Math.abs(m.volts) - m.dc!.ke * w)) / m.dc!.R) * NM;
          return Math.abs(w) < Math.abs(d!.speed) || w * way < 0 ? way * d!.force : 0;
        },
      });
    }
    return out;
  }

  /** What a flight controller has a motor pull with, kg·mm²/s², to get to the speed it asks for. Null: none has a say in it. */
  private flown(body: number, w: number, dt: number): number | null {
    const want = this.flight.want.get(body);
    if (want === undefined) return null;
    const t = this.flight.crafts.flatMap((c) => c.lifters).find((l) => l.rotor.body === body);
    if (!t) return 0;
    const hold = t.kq * want * want * Math.sign(want), tau = hold + ((want - w) * t.inertia) / Math.max(0.02, 4 * dt);
    const most = Math.abs(t.pull(w, t.way)), brake = 0.6 * Math.abs(t.pull(0, t.way));
    return t.way > 0 ? Math.max(-brake, Math.min(most, tau)) : Math.max(-most, Math.min(brake, tau));
  }

  /** What the air and water push on: everything that moves. */
  private fluidParts(group: number[]): FluidPart[] {
    const { model } = this, out: FluidPart[] = [];
    model.bodies.forEach((b, i) => {
      if (b.fixed || b.soft?.coil) return;
      if (b.soft) {
        b.soft.pieces.forEach((p, k) => out.push({ body: i, seg: k, rb: this.segs[i][k].rb, meshes: [p.mesh], p0: this.segs[i][k].p0, q0: this.segs[i][k].q0, mass: p.mass.mass, inertia: p.mass.inertia, group: group[i] }));
        return;
      }
      const motor = model.motors.find((m) => m.rotor === i), joint = model.joints.find((j) => j.kind === 'hinge' && j.a === i && !j.steer && (j.id || j.drive));
      const spins = b.gears ? undefined : motor ? { at: motor.at, axis: motor.axis } : joint ? { at: joint.at, axis: joint.axis } : undefined;
      out.push({
        body: i, seg: 0, rb: this.segs[i][0].rb, meshes: b.pieces.filter((p) => !p.ghost).map((p) => p.mesh), p0: this.segs[i][0].p0, q0: this.segs[i][0].q0,
        mass: b.mass.mass, inertia: b.mass.inertia, group: group[i], ...(spins ? { spins } : {}), ...(motor?.kind === 'fan' ? { calm: true } : {}),
      });
    });
    return out;
  }

  /** The piece of uneven ground round a place. */
  private layGround(x: number, y: number) {
    const R = this.R, g = this.model.env.ground, c = g.cell!, half = 56;
    const cx = Math.round(x / c) * c, cy = Math.round(y / c) * c, n = 2 * half, P = new Float32Array(3 * (n + 1) * (n + 1)), T = new Uint32Array(6 * n * n);
    for (let i = 0, o = 0; i <= n; i++) for (let j = 0; j <= n; j++) { P[o++] = (i - half) * c; P[o++] = (j - half) * c; P[o++] = g.height!(cx + (i - half) * c, cy + (j - half) * c); }
    for (let i = 0, o = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = i * (n + 1) + j, b = a + n + 1; T[o++] = a; T[o++] = b; T[o++] = b + 1; T[o++] = a; T[o++] = b + 1; T[o++] = a + 1; }
    if (this.terrain) this.world.removeCollider(this.world.getCollider(this.terrain.handle), false);
    const cd = R.ColliderDesc.trimesh(P, T, R.TriMeshFlags.FIX_INTERNAL_EDGES).setTranslation(cx, cy, 0).setFriction(g.friction).setRestitution(g.restitution).setCollisionGroups(((SLAB << 16) | 0xffff) >>> 0);
    if (g.slippery) cd.setFrictionCombineRule(R.CoefficientCombineRule.Min);
    this.terrain = { handle: this.world.createCollider(cd, this.floorBody!).handle, x: cx, y: cy, reach: half * c };
  }

  /** The walls, kerbs and furniture. */
  private furnish(env: Environment) {
    const R = this.R, real = env.props.filter((p) => !p.seen);
    if (!real.length) return;
    this.standing = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    const shape = (p: Prop) => {
      const [x, y, z] = p.size;
      if (p.shape === 'box') return R.ColliderDesc.cuboid(x / 2, y / 2, z / 2);
      if (p.shape === 'ball') return R.ColliderDesc.ball((x + y + z) / 6);
      if (p.shape === 'drum') return R.ColliderDesc.cylinder(z / 2, (x + y) / 4);
      const pts: number[] = [];
      for (let i = 0; i <= 10; i++) { const a = -0.5 + i / 10; for (const s of [-0.5, 0.5]) pts.push(s * x, a * y, z * Math.cos(a * Math.PI) ** 2); }
      return R.ColliderDesc.convexHull(Float32Array.from(pts));
    };
    for (const p of real) {
      const cd = shape(p);
      if (!cd) continue;
      const q = tmpQ.setFromAxisAngle(tmpV.set(0, 0, 1), p.turn ?? 0);
      // the engine's cylinders stand along Y
      if (p.shape === 'drum') q.multiply(new Quaternion().setFromAxisAngle(tmpV.set(1, 0, 0), Math.PI / 2));
      cd.setTranslation(...p.at).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(p.shape === 'hump' ? env.ground.friction : 0.5).setRestitution(0.3);
      this.world.createCollider(cd, this.standing);
    }
  }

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
    // trim on a large body (a lamp, a window, a badge) is one plain shape each: it is rarely what is knocked into
    const span = (pieces: PhysPiece[]) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const p of pieces) for (let i = 0; i < p.mesh.positions.length; i++) { const k = i % 3, v = p.mesh.positions[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
      return Math.max(0, hi[0] - lo[0]) * Math.max(0, hi[1] - lo[1]) * Math.max(0, hi[2] - lo[2]);
    };
    const whole = b.pieces.length > 4 ? span(b.pieces) : 0;
    const hulls: Float32Array[] = [], easy: { hull: Float32Array; slip: number }[] = [];
    for (const piece of b.pieces) {
      if (piece.ghost) continue;
      if (piece.hulls && !b.fixed) { for (const h of piece.hulls) hulls.push(h.map((v, i) => v - (i % 3 === 0 ? com.x : i % 3 === 1 ? com.y : com.z))); continue; }
      const local = new Float32Array(piece.mesh.positions.length);
      for (let i = 0; i < local.length; i += 3) {
        local[i] = piece.mesh.positions[i] - com.x;
        local[i + 1] = piece.mesh.positions[i + 1] - com.y;
        local[i + 2] = piece.mesh.positions[i + 2] - com.z;
      }
      if (b.fixed) this.addShape(R.ColliderDesc.trimesh(local, piece.mesh.indices), rb, b);
      else if (b.round) continue;
      else if (piece.slip !== undefined) for (const hull of this.chunks(local, piece.mesh.indices)) easy.push({ hull, slip: piece.slip });
      else if (piece.convex || b.whirls || span([piece]) < 0.02 * whole) hulls.push(local);
      else hulls.push(...this.chunks(local, piece.mesh.indices));
    }
    this.addHulls(hulls, rb, b);
    for (const e of easy) { const cd = R.ColliderDesc.convexHull(e.hull); if (cd) this.addShape(cd, rb, b, e.slip); }
    if (b.round && !b.fixed) {
      // round about its axle: smooth discs, which roll without the bumps of a many-sided shape
      const axis = new Vector3(...b.round.axis).normalize();
      const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis);
      const at = new Vector3(...b.round.at).sub(com);
      const discs = b.round.discs.map((d) => ({ d, c: at.clone().addScaledVector(axis, (d.t0 + d.t1) / 2) }));
      // as one shape that sits square on the body: a turned one of its own makes the engine
      // work the body's inertia out again, and it may then put it on the wrong axis
      this.addShape(R.ColliderDesc.compound(
        discs.map(({ d }) => new R.Cylinder(Math.max(1e-3, (d.t1 - d.t0) / 2), d.r)),
        discs.map(({ c }) => ({ x: c.x, y: c.y, z: c.z })),
        discs.map(() => ({ x: q.x, y: q.y, z: q.z, w: q.w })),
      ), rb, b);
    }
    return [{ rb, p0: com.clone(), q0: new Quaternion() }];
  }

  private addShape(cd: InstanceType<Rapier['ColliderDesc']>, rb: RigidBody, b: PhysBody, slip?: number) {
    // the body has its mass already
    cd.setMassProperties(0, ORIGIN, ORIGIN, { x: 0, y: 0, z: 0, w: 1 });
    cd.setFriction(b.friction).setRestitution(b.restitution).setActiveHooks(this.R.ActiveHooks.FILTER_CONTACT_PAIRS);
    if (slip !== undefined) cd.setFriction(slip).setFrictionCombineRule(this.R.CoefficientCombineRule.Min);
    this.world.createCollider(cd, rb);
  }

  /**
   * Says once and for all which bodies pass through each other, where the
   * engine can keep it (13 bodies of the kind): asking about every pair at
   * every step is slow.
   */
  private sortContacts() {
    const R = this.R;
    const partners = new Map<number, number[]>();
    for (const key of this.noContact) {
      const [a, b] = key.split('|').map(Number);
      partners.set(a, [...(partners.get(a) ?? []), b]);
      partners.set(b, [...(partners.get(b) ?? []), a]);
    }
    const bit = new Map([...partners].sort((a, b) => b[1].length - a[1].length).slice(0, 13).map(([h], i) => [h, 1 << i]));
    this.world.forEachCollider((c) => {
      const h = c.parent()?.handle;
      const list = h === undefined ? undefined : partners.get(h);
      // a pair is settled when both have a place; the rest are asked about as they meet
      c.setActiveHooks(list?.some((o) => !bit.has(o) || !bit.has(h!)) ? R.ActiveHooks.FILTER_CONTACT_PAIRS : R.ActiveHooks.NONE);
      const floor = h !== undefined && h === this.floorBody?.handle;
      const mine = floor ? (c.handle === this.plane ? PLANE : SLAB) : h !== undefined ? bit.get(h) ?? 0x8000 : 0x8000;
      const wheel = this.plane !== null && h !== undefined && !!this.model.bodies[this.owner.get(h) ?? -1]?.round;
      let filter = floor ? 0xffff : 0xffff & ~(wheel ? SLAB : PLANE);
      if (h !== undefined && bit.has(h)) for (const o of list!) filter &= ~(bit.get(o) ?? 0);
      c.setCollisionGroups(((mine << 16) | filter) >>> 0);
    });
  }

  /** Convex shapes round sets of points. A flat sliver has none, and is left out: it stops nothing. */
  private addHulls(hulls: Float32Array[], rb: RigidBody, b: PhysBody) {
    const R = this.R;
    // the engine goes over every corner of a turning body at every step, and a car's body has thousands
    const most = this.model.machines.some((m) => m.length > 1 && m.includes(b.index)) ? 110 : 1200;
    const round = (points: Float32Array) => (points.length > 3 * most ? outermost(points, most) : points);
    if (hulls.length > 4) {
      // many shapes as one: the engine files each of its colliders again at every step a body moves fast
      const shapes: RAPIER_NS.Shape[] = [];
      for (const h of hulls) {
        try {
          const shape = R.ColliderDesc.convexHull(round(h))?.shape;
          const raw = shape?.intoRaw();
          if (shape && raw) { raw.free(); shapes.push(shape); }
        } catch { /* too flat or too small to be a shape */ }
      }
      try {
        if (shapes.length) { this.addShape(R.ColliderDesc.compound(shapes, shapes.map(() => ({ x: 0, y: 0, z: 0 })), shapes.map(() => ({ x: 0, y: 0, z: 0, w: 1 }))), rb, b); return; }
      } catch { /* one by one instead */ }
    }
    for (const h of hulls) {
      try {
        const cd = R.ColliderDesc.convexHull(round(h));
        if (cd) this.addShape(cd, rb, b);
      } catch { /* too flat or too small to be a shape */ }
    }
  }

  /** A shape with hollows as convex chunks: their corner points. */
  private chunks(points: Float32Array, indices: Uint32Array): Float32Array[] {
    try {
      const shape = this.R.ColliderDesc.convexDecomposition(points, indices)?.shape as { shapes?: { vertices?: Float32Array }[] } | undefined;
      const parts = (shape?.shapes ?? []).map((s) => s?.vertices).filter((v): v is Float32Array => !!v && v.length >= 12);
      if (parts.length) return parts;
    } catch { /* falls back to one shape round it all */ }
    return [points];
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
    } else if (j.kind === 'hinge' && j.steer) {
      // a wheel that steers: the car holds a small upright pin, and the wheel turns on that
      const mass = Math.max(1e-6, 0.15 * this.model.bodies[j.a].mass.mass), size = Math.max(...principal(this.model.bodies[j.a].mass.inertia).moments, 1e-6);
      const knuckle = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z)
        .setAdditionalMassProperties(mass, { x: 0, y: 0, z: 0 }, { x: size * 0.3, y: size * 0.3, z: size * 0.3 }, { x: 0, y: 0, z: 0, w: 1 }).setCanSleep(false));
      const pin = this.world.createImpulseJoint(R.JointData.revolute(this.local(rb, at), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }), rb, knuckle, true) as UnitJoint;
      pin.setContactsEnabled(false);
      pin.setLimits(-j.steer - 0.02, j.steer + 0.02);
      pin.configureMotorModel(R.MotorModel.ForceBased);
      joint = this.world.createImpulseJoint(R.JointData.revolute({ x: 0, y: 0, z: 0 }, this.local(ra, at), axis), knuckle, ra, true);
      this.jointRuns.push(this.jointRun(j, ra, knuckle, joint as UnitJoint, { engine: pin, knuckle, max: j.steer, now: 0 }));
    } else if (j.kind === 'hinge') {
      // b holds a: the hinge turns a relative to b
      joint = this.world.createImpulseJoint(R.JointData.revolute(this.local(rb, at), this.local(ra, at), axis), rb, ra, true);
      if (j.limits) (joint as UnitJoint).setLimits(...j.limits);
      if (j.id) this.jointRuns.push(this.jointRun(j, ra, rb, joint as UnitJoint));
    } else if (j.kind === 'slide') {
      const jd = R.JointData.prismatic(this.local(rb, at), this.local(ra, at), axis);
      if (j.limits) { jd.limitsEnabled = true; jd.limits = [...j.limits]; }
      joint = this.world.createImpulseJoint(jd, rb, ra, true);
      this.jointRuns.push(this.jointRun(j, ra, rb, joint as UnitJoint));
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

  private jointRun(joint: PhysJoint, a: RigidBody, b: RigidBody, engine: UnitJoint, steer?: JointRun['steer']): JointRun {
    if (joint.drive) {
      engine.configureMotorModel(this.R.MotorModel.ForceBased);
      engine.setMotorMaxForce(joint.drive.force);
    }
    return { joint, a, b, engine, drive: joint.drive, command: 0, travelled: 0, rate: 0, steer };
  }

  /**
   * Parts of one machine that touch or overlap as drawn do not push each other
   * apart: the chunks a car's body is made of here fill its wheel arches, and a
   * bolt sits in its hole. Parts drawn clear of each other still collide.
   */
  private settleMachines() {
    for (const m of this.model.machines) {
      this.world.propagateModifiedBodyPositionsToColliders();
      for (let i = 0; i < m.length; i++) for (let j = i + 1; j < m.length; j++) {
        const a = this.segs[m[i]]?.[0]?.rb, b = this.segs[m[j]]?.[0]?.rb;
        if (!a || !b || a.handle === b.handle || this.noContact.has(pairKey(a.handle, b.handle))) continue;
        if (this.overlap(a, b)) this.noContact.add(pairKey(a.handle, b.handle));
      }
    }
  }

  private overlap(a: RigidBody, b: RigidBody): boolean {
    for (let i = 0; i < a.numColliders(); i++) for (let j = 0; j < b.numColliders(); j++) {
      const A = a.collider(i), B = b.collider(j);
      try {
        if (A.contactCollider(B, 0.05)) return true;
      } catch { /* shapes it cannot compare count as clear */ }
    }
    return false;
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
    for (const l of [...this.model.links, ...this.model.gears.map(gearLink)]) {
      const terms = l.terms.map((t) => {
        const rb = this.segs[t.body][0].rb, body = this.model.bodies[t.body];
        const axis0 = new Vector3(...t.axis), r = new Vector3(...body.mass.com).sub(new Vector3(...t.at));
        const d = r.addScaledVector(axis0, -r.dot(axis0));
        const I = t.slides ? body.mass.mass : aboutAxis(body.mass.inertia, t.axis) + body.mass.mass * d.lengthSq();
        return {
          rb, axis0, c: t.c, slides: !!t.slides, support: t.support >= 0 ? this.segs[t.support][0].rb : null,
          p: new Vector3(...t.at).sub(new Vector3(...body.mass.com)), inv: body.fixed || I <= 0 ? 0 : 1 / I, gone: 0,
          run: this.jointRuns.find((r) => r.a === rb && r.joint.limits),
        };
      });
      for (const a of terms) for (const b of terms) if (a !== b) this.noContact.add(pairKey(a.rb.handle, b.rb.handle));
      this.links.push({ terms, push: 0, now: 0 });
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
      // a chain on a machine drives it, and carries nothing of it along
      const own = this.model.machines.filter((m) => m.includes(belt.body)).flat().map((i) => this.segs[i]?.[0]?.rb).filter((rb): rb is RigidBody => !!rb);
      const runs = belt.runs.map((run) => {
        const [x, y, z, w] = run.rotation;
        const kb = this.world.createRigidBody(R.RigidBodyDesc.kinematicVelocityBased().setTranslation(...run.centre).setRotation({ x, y, z, w }));
        const cd = R.ColliderDesc.cuboid(...run.half).setFriction(0.9).setRestitution(0.1);
        cd.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
        this.world.createCollider(cd, kb);
        this.owner.set(kb.handle, belt.body);
        for (const t of [host, ...through, ...own]) this.noContact.add(pairKey(kb.handle, t.handle));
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

  /** How far a belt or chain has gone round since the start, mm. */
  beltTravel(i: number): number {
    return this.beltGone[i] ?? 0;
  }

  /** The belts' runs follow their belt's body and move at the belt's speed. */
  private moveBelts() {
    const M = new Matrix4(), q = new Quaternion(), p = new Vector3(), dir = new Vector3(), arm = new Vector3();
    this.belts.forEach((b, i) => {
      const speed = this.beltSpeed(i);
      this.beltGone[i] = (this.beltGone[i] ?? 0) + speed * this.dt;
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
      if (!s || s.coil) continue;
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

  /** A coil spring's two ends: what each is held by, or a small ring of its own where it is free. */
  private addCoil(b: PhysBody, coil: CoilRun): Seg[] {
    const R = this.R, soft = b.soft!, axis = new Vector3(...soft.axis), { outer, wire, length } = coil.spec;
    return coil.ends.map((held, e): Seg => {
      const end = new Vector3(...soft.origin).addScaledVector(axis, (e ? 1 : -1) * length / 2);
      const seg = held >= 0 && !this.model.bodies[held].soft ? this.segs[held][0] : null;
      if (seg) return { ...seg, shared: true };
      const { mass, com, inertia } = soft.pieces[e].mass, { moments, axes } = principal(inertia), [x, y, z, w] = quatOf(axes);
      // a few grams of wire under kilograms: the engine only holds that up when the ring is as slow to move as a
      // good part of what it carries. Its weight stays its own
      const other = coil.ends[1 - e], load = other >= 0 && !this.model.bodies[other].fixed ? 0.5 * this.model.bodies[other].mass.mass : 0, more = Math.max(1, load / Math.max(mass, 1e-7));
      const desc = R.RigidBodyDesc.dynamic().setTranslation(...com).setCanSleep(false).setLinearDamping(0.01).setAngularDamping(0.05).setGravityScale(1 / more)
        .setAdditionalMassProperties(Math.max(mass, 1e-7) * more, ORIGIN, { x: Math.max(moments[0] * more, 1e-10), y: Math.max(moments[1] * more, 1e-10), z: Math.max(moments[2] * more, 1e-10) }, { x, y, z, w });
      if (b.velocity) desc.setLinvel(...b.velocity);
      const rb = this.world.createRigidBody(desc);
      this.owner.set(rb.handle, b.index);
      // open in the middle, so a rod can go through it
      const N = 10, r = (outer - wire) / 2, q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), axis), mid = end.clone().addScaledVector(axis, (e ? -1 : 1) * wire).sub(new Vector3(...com));
      const places = Array.from({ length: N }, (_, i) => {
        const a = (2 * Math.PI * i) / N, turn = q.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), a));
        return { at: mid.clone().add(new Vector3(r, 0, 0).applyQuaternion(turn)), turn };
      });
      const half = (outer / 2) * Math.tan(Math.PI / N);
      this.addShape(R.ColliderDesc.compound(places.map(() => new R.Cuboid(wire / 2, half, wire)), places.map(({ at }) => ({ x: at.x, y: at.y, z: at.z })), places.map(({ turn: t }) => ({ x: t.x, y: t.y, z: t.z, w: t.w }))), rb, b);
      const own: Seg = { rb, p0: new Vector3(...com), q0: new Quaternion() };
      if (held >= 0) {
        // on a soft part, the ring is fixed to the piece it sits on
        const on = this.nearest(held, end), t = on.rotation();
        this.world.createImpulseJoint(R.JointData.fixed(this.local(rb, end), { x: 0, y: 0, z: 0, w: 1 }, this.local(on, end), { x: -t.x, y: -t.y, z: -t.z, w: t.w }), rb, on, true).setContactsEnabled(false);
      }
      return own;
    });
  }

  /** What pushes between a spring's two ends: along it, sideways, bent and twisted, each as stiff as its wire and coils make it. */
  private addCoilSprings() {
    const R = this.R;
    for (const b of this.model.bodies) {
      const s = b.soft, coil = s?.coil;
      if (!s || !coil) continue;
      const [A, B] = this.segs[b.index];
      if (A.rb.handle === B.rb.handle || (A.rb.isFixed() && B.rb.isFixed())) continue;
      const mid = new Vector3(...s.origin), D = coil.spec.outer - coil.spec.wire, L = coil.spec.length;
      const j0 = this.world.createImpulseJoint(R.JointData.generic(this.local(A.rb, mid), this.local(B.rb, mid), { x: s.axis[0], y: s.axis[1], z: s.axis[2] }, 0 as never), A.rb, B.rb, true) as unknown as { rawSet: { jointSetLimits(h: number, axis: number, lo: number, hi: number): void }; bodySet: never; handle: number };
      const joint = new R.SphericalImpulseJoint(j0.rawSet as never, j0.bodySet, j0.handle);
      // two bodies on one spring still meet when it is squashed that far
      joint.setContactsEnabled(true);
      // the engine only knows a new body's mass once it has taken a step
      const weights = [A.rb, B.rb].flatMap((rb, e) => (rb.isFixed() ? [] : [coil.ends[e] >= 0 ? this.model.bodies[coil.ends[e]].mass.mass : s.pieces[e].mass.mass]));
      const m = 1 / weights.reduce((sum, w) => sum + 1 / Math.max(w, 1e-7), 0);
      const along = coil.rate * 1000, side = (along * 0.696 * D * D) / (0.204 * L * L + 0.265 * D * D);
      // a steel spring loses little each time it goes back and forth
      const push = (axis: number, k: number, weight: number) => {
        joint.configureMotorModel(axis, R.MotorModel.ForceBased);
        joint.configureMotorPosition(axis, 0, k, 2 * 0.05 * Math.sqrt(k * weight));
      };
      push(R.JointAxis.LinX, along, m);
      push(R.JointAxis.LinY, side, m);
      push(R.JointAxis.LinZ, side, m);
      push(R.JointAxis.AngX, coil.twist * 1000, m * D * D);
      push(R.JointAxis.AngY, coil.bend * 1000, m * L * L);
      push(R.JointAxis.AngZ, coil.bend * 1000, m * L * L);
      // until its coils touch
      j0.rawSet.jointSetLimits(j0.handle, 0, -coil.travel, L);
    }
  }

  /** How much shorter than drawn a spring is now, mm (less than 0 when it is pulled longer), and how hard it pushes, N. */
  coilReadout(i: number): { squash: number; push: number } | null {
    const s = this.model.bodies[i]?.soft;
    if (!s?.coil || this.segs[i].length < 2) return null;
    const half = new Vector3(...s.axis).multiplyScalar(s.coil.spec.length / 2), o = new Vector3(...s.origin);
    const a = o.clone().sub(half).applyMatrix4(this.moved(i, 0)), b = o.clone().add(half).applyMatrix4(this.moved(i, 1));
    const squash = s.coil.spec.length - a.distanceTo(b);
    return { squash, push: squash * s.coil.rate };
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
    this.flight.step(this.time, this.controls);
    this.driveMotors(dt);
    this.driveJoints(dt);
    // the teeth go on pressing as they did, and are corrected after
    for (const l of this.links) {
      if (l.terms.some((t) => this.atEnd(t, l.push * t.c))) l.push = 0;
      l.now = l.push;
      if (l.push) this.press(l, this.axesOf(l), l.push);
    }
    this.fluid.step(this.time);
    this.beforeStep?.();
    this.world.step(this.events, this.hooks as never);
    this.events.clear();
    for (let pass = 0; pass < (this.links.length > 3 ? 4 : 2); pass++) for (const l of this.links) this.couple(l, dt, pass === 0);
    // one blow (a rack at the end of its travel) is not a steady push
    for (const l of this.links) l.push += 0.3 * (l.now - l.push);
    this.followJoints(dt);
    this.time += dt;
    if (++this.steps % 200 === 0) this.moveFloor();
  }

  /** The slab under the grid stays under what drives along it: it looks the same everywhere, so nothing on it notices. */
  private moveFloor() {
    const f = this.floorBody, env = this.model.env;
    if (!f || env.room) return;
    const at = this.terrain ?? f.translation();
    let x = 0, y = 0, n = 0, far = 0;
    this.model.bodies.forEach((b, i) => {
      if (b.fixed) return;
      const t = this.segs[i][0].rb.translation();
      x += t.x; y += t.y; n++;
      far = Math.max(far, Math.abs(t.x - at.x), Math.abs(t.y - at.y));
    });
    if (!n) return;
    x /= n; y /= n;
    if (this.terrain) { if (far > 0.35 * this.terrain.reach) this.layGround(x, y); return; }
    if (far > this.floorReach / 2) f.setTranslation({ x, y, z: f.translation().z }, false);
    // the road is the same again every so often: what stands along it keeps up with what drives on it
    if (env.repeat && this.standing) {
      const [dx, dy] = this.alongRoad(x, y), s = this.standing.translation();
      if (Math.abs(dx - s.x) + Math.abs(dy - s.y) > 1) this.standing.setTranslation({ x: dx, y: dy, z: 0 }, false);
    }
  }

  /** How far a road has gone along to be round a place: a whole number of its repeats. */
  alongRoad(x: number, y: number): [number, number] {
    const env = this.model.env, along = [-Math.sin(env.heading), Math.cos(env.heading)];
    const d = env.repeat ? Math.round(((x - env.centre[0]) * along[0] + (y - env.centre[1]) * along[1]) / env.repeat) * env.repeat : 0;
    return [d * along[0], d * along[1]];
  }

  /** Drives the design's joints: wheels at their speed, arms back and forth, or as the person at the controls asks. */
  private driveJoints(dt: number) {
    const c = this.controls, throttle = this.throttle();
    this.brake(dt);
    for (const run of this.jointRuns) {
      const { joint: j, drive: d, engine } = run;
      if (j.pedal) {
        // a foot goes down in about a sixth of a second, and the pedal comes back as fast
        const want = this.asked(j.pedal.does) * j.pedal.to, most = (Math.abs(j.pedal.to) / 0.16) * dt;
        run.command += Math.max(-most, Math.min(most, want - run.command));
        this.hold(run, 14);
        continue;
      }
      if (run.steer) {
        // turns to where it is asked at a hand's pace
        const s = run.steer, want = -s.max * Math.max(-1, Math.min(1, c.steer)), most = 1.6 * dt;
        s.now += Math.max(-most, Math.min(most, want - s.now));
        const I = Math.max(1, ...principal(this.model.bodies[j.a].mass.inertia).moments);
        const k = I * 1.3 * (2 * Math.PI * 8) ** 2;
        s.engine.configureMotor(s.now, 0, k, 2 * Math.sqrt(k * I * 1.3));
      }
      if (j.knuckle) {
        const want = -j.knuckle * Math.sign(j.axis[2]) * Math.max(-1, Math.min(1, c.steer)), most = 1.6 * dt;
        run.command += Math.max(-most, Math.min(most, want - run.command));
        // stiff enough for it and the wheel it carries
        this.hold(run, 20);
        continue;
      }
      if (!d) continue;
      if (d.mode === 'run') {
        const push = this.flight.throttle(j.a, c), mine = d.rolls ? this.sideThrottle(`j${this.model.joints.indexOf(j)}`, throttle) : null;
        if (d.motor) { this.runMotor(run, mine ?? push ?? 1, dt); continue; }
        const speed = this.flight.want.get(j.a) ?? d.speed * (mine ?? push ?? 1);
        // full force until it is within a tenth of its speed, then only what keeps it there
        engine.configureMotorVelocity(speed, d.force / Math.max(0.1 * Math.abs(d.speed), 1e-3));
        continue;
      }
      const lo = j.limits?.[0] ?? -Infinity, hi = j.limits?.[1] ?? Infinity;
      const pace = Math.abs(d.speed);
      if (d.mode === 'swing') {
        // smoothly from end to end, starting where it is drawn; its speed is the average
        const mid = (lo + hi) / 2, half = Math.max(1e-6, (hi - lo) / 2);
        const w = (pace * Math.PI) / (2 * half), from = Math.asin(Math.max(-1, Math.min(1, -mid / half)));
        run.command = mid + half * Math.sin(w * Math.sign(d.speed) * this.time + from);
      } else {
        const way = d.mode === 'to' ? Math.sign(d.to - run.command) : ((c.keys.has(d.keys![0]) ? 1 : 0) - (c.keys.has(d.keys![1]) ? 1 : 0)) * Math.sign(d.speed);
        const next = run.command + way * pace * dt;
        run.command = d.mode === 'to' && (d.to - run.command) * (d.to - next) <= 0 ? d.to : Math.max(lo, Math.min(hi, next));
        // a hinge may go right round: the engine only knows its place within half a turn
        if (j.kind === 'hinge' && d.mode === 'keys' && !j.limits) {
          engine.configureMotorVelocity(way * pace, d.force / Math.max(0.1 * pace, 1e-3));
          run.command = 0;
          continue;
        }
      }
      // a spring to that place, stiff enough to hold it to about a degree or a millimetre at full force
      const k = d.force / (j.kind === 'hinge' ? 0.02 : 1);
      const I = Math.max(1e-6, d.force / Math.max(j.kind === 'hinge' ? 60 : 2e4, 1e-6));
      engine.configureMotor(run.command, 0, k, 2 * Math.sqrt(k * I));
    }
  }

  /** Holds a joint where it is wanted, stiffly enough for it and what it carries to swing at so many times a second. */
  private hold(run: JointRun, hertz: number) {
    const j = run.joint, moment = (i: number) => Math.max(...principal(this.model.bodies[i].mass.inertia).moments);
    run.load ??= this.model.joints.reduce((s, k) => (k.b === j.a ? s + moment(k.a) : s), Math.max(1, moment(j.a)));
    const k = run.load * 1.3 * (2 * Math.PI * hertz) ** 2;
    run.engine.configureMotorModel(this.R.MotorModel.ForceBased);
    run.engine.configureMotor(run.command, 0, k, 2 * Math.sqrt(k * run.load * 1.3));
  }

  /** How far whoever is at the controls wants a pedal pressed, 0 to 1. With nobody there, the machine runs by itself. */
  private asked(does: 'throttle' | 'brake'): number {
    const drive = this.controls.drive;
    return Math.max(0, Math.min(1, does === 'throttle' ? drive ?? 1 : -(drive ?? 0)));
  }

  /** How far a pedal is pressed now, 0 to 1, from where it really is. Null when the design has none. */
  pedal(does: 'throttle' | 'brake'): number | null {
    let most: number | null = null;
    for (const r of this.jointRuns) if (r.joint.pedal?.does === does) most = Math.max(most ?? 0, Math.min(1, Math.max(0, r.travelled / r.joint.pedal.to)));
    return most;
  }

  /** What the motors that move the machine are asked for, -1 to 1: by the throttle pedal if there is one, else by the arrow keys. Null: nobody asks, so they run as the design sets them. */
  private throttle(): number | null {
    const drive = this.controls.drive, pedal = this.pedal('throttle'), stops = this.pedal('brake') !== null;
    if (drive !== null && drive < 0) return stops ? pedal ?? 0 : drive;
    return pedal ?? drive;
  }

  /** The brake pedals: pads that grip what they are on as hard as they are pressed, and never turn it back. */
  private brake(dt: number) {
    for (const p of this.jointRuns) {
      const pedal = p.joint.pedal;
      if (pedal?.does !== 'brake') continue;
      const share = Math.min(1, Math.max(0, p.travelled / pedal.to));
      if (share < 0.02) continue;
      const on = this.jointRuns.filter((r) => r.joint.kind === 'hinge' && (pedal.on ? pedal.on.includes(r.joint.id ?? '') : !!r.joint.way));
      for (const r of on) {
        const w = this.jointSpeed(r), I = aboutAxis(this.model.bodies[r.joint.a].mass.inertia, r.joint.axis);
        const J = -Math.sign(w) * Math.min((share * pedal.torque * NM * dt) / on.length, Math.abs(w) * I);
        const v = this.axisOf(r.b, new Vector3(...r.joint.axis), new Vector3()).multiplyScalar(J);
        r.a.applyTorqueImpulse({ x: v.x, y: v.y, z: v.z }, true);
        r.b.applyTorqueImpulse({ x: -v.x, y: -v.y, z: -v.z }, true);
      }
    }
  }

  /**
   * A motor pulls as hard as it can at the speed it has: an electric one less
   * and less up to its top speed, one of limited power as hard as that allows.
   * What it is bolted to feels it the other way.
   */
  private runMotor(run: JointRun, throttle: number, dt: number) {
    const d = run.drive!, top = Math.abs(d.speed), w = this.jointSpeed(run);
    const flown = this.flown(run.joint.a, w, dt);
    const tau = flown !== null ? flown / NM : motorTorque(d, w, throttle);
    run.pull = tau;
    if (!top) return;
    const J = this.axisOf(run.b, new Vector3(...run.joint.axis), new Vector3()).multiplyScalar(tau * NM * dt);
    run.a.applyTorqueImpulse({ x: J.x, y: J.y, z: J.z }, true);
    run.b.applyTorqueImpulse({ x: -J.x, y: -J.y, z: -J.z }, true);
  }

  /** Keeps count of how far each joint has gone. */
  private followJoints(dt: number) {
    for (const run of this.jointRuns) {
      const was = run.travelled;
      if (run.joint.kind === 'hinge') {
        run.travelled = this.turned(run.a, run.b, new Vector3(...run.joint.axis), run.travelled + this.jointSpeed(run) * dt);
      } else {
        const at = new Vector3(...run.joint.at);
        run.travelled = this.pointNow(run.joint.a, at).sub(this.pointNow(run.joint.b, at)).dot(this.axisOf(run.b, new Vector3(...run.joint.axis), new Vector3()));
      }
      run.rate = (run.travelled - was) / dt;
    }
  }

  /** How far a body has turned against what carries it, about an axis as they started, counted on past whole turns from about `guess`. */
  private turned(a: RigidBody, on: RigidBody | null, axis: Vector3, guess: number): number {
    const ra = a.rotation();
    const q = new Quaternion(ra.x, ra.y, ra.z, ra.w);
    if (on) { const rb = on.rotation(); q.premultiply(tmpQ.set(rb.x, rb.y, rb.z, rb.w).invert()); }
    const angle = 2 * Math.atan2(q.x * axis.x + q.y * axis.y + q.z * axis.z, q.w);
    return angle + 2 * Math.PI * Math.round((guess - angle) / (2 * Math.PI));
  }

  /** Where a point of a model body (as the physics started it) is now. */
  private pointNow(i: number, p: Vector3): Vector3 {
    const s = this.segs[i][0], t = s.rb.translation(), r = s.rb.rotation();
    return p.clone().sub(s.p0).applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w)).add(new Vector3(t.x, t.y, t.z));
  }

  private jointSpeed(run: JointRun): number {
    const axis = this.axisOf(run.b, new Vector3(...run.joint.axis), new Vector3());
    if (run.joint.kind === 'hinge') return this.spinAbout(run.a, axis) - this.spinAbout(run.b, axis);
    // against the point of what carries it that is there now, which swings with it
    const va = run.a.linvel(), vb = run.b.linvel(), w = run.b.angvel(), pa = run.a.translation(), pb = run.b.translation();
    const carried = new Vector3(w.x, w.y, w.z).cross(new Vector3(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z));
    return (va.x - vb.x - carried.x) * axis.x + (va.y - vb.y - carried.y) * axis.y + (va.z - vb.z - carried.z) * axis.z;
  }

  /** How one of the design's joints is doing: by its id. */
  jointReadout(id: string): JointReadout | null {
    const run = this.jointRuns.find((r) => r.joint.id === id);
    if (!run) return null;
    const turn = run.joint.kind === 'hinge', speed = run.rate;
    const at = new Vector3(...run.joint.at);
    const gap = this.pointNow(run.joint.a, at).sub(this.pointNow(run.joint.b, at));
    if (!turn) { const axis = this.axisOf(run.b, new Vector3(...run.joint.axis), new Vector3()); gap.addScaledVector(axis, -gap.dot(axis)); }
    return { speed: turn ? speed * 30 / Math.PI : speed, place: turn ? run.travelled * 180 / Math.PI : run.travelled, gap: gap.length(), ...(run.pull !== undefined ? { pull: run.pull } : {}) };
  }

  /** Bodies a model body is pressing on now: model bodies, -1 for the ground, and -3 for what stands on it (a wall, a kerb). */
  touching(i: number): Set<number> {
    const out = new Set<number>();
    for (const seg of this.segs[i] ?? []) for (let k = 0; k < seg.rb.numColliders(); k++) {
      const c = seg.rb.collider(k);
      this.world.contactPairsWith(c, (o) => {
        const h = o.parent()?.handle;
        if (h === undefined || this.noContact.has(pairKey(h, seg.rb.handle))) return;
        let pressed = false;
        this.world.contactPair(c, o, (m) => { if (m.numContacts() > 0) for (let n = 0; n < m.numContacts(); n++) if (m.contactDist(n) < 0.05) pressed = true; });
        if (pressed) out.add(h === this.floorBody?.handle ? -1 : h === this.standing?.handle ? -3 : this.owner.get(h) ?? -2);
      });
    }
    return out;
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

  /** What a library motor pulls with now, N·m. */
  motorPull(i: number): number {
    return this.motorRuns[i]?.pull ?? 0;
  }

  /** What circuits give the motors they work, by index into the model's motors. Set again after every piece of time. */
  readonly feeds = new Map<number, MotorFeed>();

  /** A motor worked by a circuit: it pulls with the current it is given, or goes where it is told. */
  private feedMotor(run: MotorRun, m: PhysMotor, dt: number) {
    const feed = this.feeds.get(run.index);
    const axis = this.axisOf(run.housing, run.axis0, new Vector3()), w = this.spinAbout(run.rotor, axis) - this.spinAbout(run.housing, axis);
    run.turned = (run.turned ?? 0) + w * dt;
    if (m.dc) {
      const { R, ke, kt, friction, air = 0 } = m.dc;
      // between two looks at the circuit, a motor that turns faster draws less
      const amps = feed?.volts !== undefined ? (feed.volts - ke * w) / R : (feed?.amps ?? 0) - (feed?.tied ?? 0) * (ke / R) * (w - (feed?.at ?? w));
      const tau = kt * amps - friction * Math.max(-1, Math.min(1, w / 2)) - air * w * Math.abs(w);
      run.pull = tau;
      const J = axis.clone().multiplyScalar(tau * NM * dt);
      run.rotor.applyTorqueImpulse({ x: J.x, y: J.y, z: J.z }, true);
      run.housing.applyTorqueImpulse({ x: -J.x, y: -J.y, z: -J.z }, true);
      if (m.wind) {
        const F = axis.multiplyScalar(m.wind * (this.model.env.air / AIR) * w * Math.abs(w) * dt);
        run.housing.applyImpulseAtPoint({ x: F.x, y: F.y, z: F.z }, run.rotor.translation(), true);
      }
      return;
    }
    if (!run.joint) return;
    const joint = run.joint as never as UnitJoint & { setMotorMaxForce(f: number): void };
    if (m.stepper) {
      // each step pulls the rotor to the next tooth, as long as its coils have current
      const on = feed?.on ?? false, tau = m.stepper.torque * NM * (on ? 1 : 0.03);
      joint.setMotorMaxForce(tau);
      joint.configureMotorVelocity(on ? (feed!.speed ?? 0) + 12 * ((feed!.shaft ?? 0) - run.turned) : 0, tau / 0.2);
    } else if (m.servo) {
      const on = feed?.on ?? false;
      joint.setMotorMaxForce(m.servo.torque * NM * (on ? 1 : 0.05));
      if (on) run.command = feed!.shaft ?? run.command;
      const k = (m.servo.torque * NM * (on ? 1 : 0.05)) / 0.05, I = Math.max(aboutAxis(this.model.bodies[m.rotor].mass.inertia, m.axis), 1e-6);
      if (on) joint.configureMotor(run.command, 0, k, 2 * Math.sqrt(k * I)); else joint.configureMotorVelocity(0, k * 0.05);
    }
  }

  /**
   * What is in a direction from a point that goes with a body: how far, or null for nothing within `far`.
   * The machine it is on does not count, nor does a surface so slanted that nothing comes back from it.
   */
  look(body: number, from: Vector3, way: Vector3, far: number, graze = 0): number | null {
    const mine = new Set(this.model.machines.find((m) => m.includes(body)) ?? [body]), M = this.moved(body);
    const o = from.clone().applyMatrix4(M), d = way.clone().transformDirection(M);
    const hit = this.world.castRayAndGetNormal(new this.R.Ray({ x: o.x, y: o.y, z: o.z }, { x: d.x, y: d.y, z: d.z }), far, true, undefined, undefined, undefined, undefined, (c) => { const i = this.owner.get(c.parent()?.handle ?? -1); return i === undefined || !mine.has(i); });
    if (!hit || (graze && Math.abs(hit.normal.x * d.x + hit.normal.y * d.y + hit.normal.z * d.z) < graze)) return null;
    return hit.timeOfImpact;
  }

  /** Whether anything off its own body is within `r` of a point that goes with it. */
  near(body: number, at: Vector3, r: number): boolean {
    const p = at.clone().applyMatrix4(this.moved(body));
    return !!this.world.intersectionWithShape({ x: p.x, y: p.y, z: p.z }, { x: 0, y: 0, z: 0, w: 1 }, new this.R.Ball(r), undefined, undefined, undefined, undefined, (c) => this.owner.get(c.parent()?.handle ?? -1) !== body);
  }

  /** How fast a body goes and turns now, in the world: mm/s and rad/s. */
  motion(body: number): { v: Vector3; w: Vector3 } {
    const rb = this.segs[body][0].rb, v = rb.linvel(), w = rb.angvel();
    return { v: new Vector3(v.x, v.y, v.z), w: new Vector3(w.x, w.y, w.z) };
  }

  private driveMotors(dt: number) {
    const throttle = this.throttle();
    for (const run of this.motorRuns) {
      const m = this.model.motors[run.index];
      if (m.wired) { this.feedMotor(run, m, dt); continue; }
      if (m.dc || m.engine) {
        const axis = this.axisOf(run.housing, run.axis0, new Vector3());
        const w = this.spinAbout(run.rotor, axis) - this.spinAbout(run.housing, axis);
        // at the controls, the arrow keys are its throttle
        const drive = m.way ? this.sideThrottle(`m${run.index}`, throttle) : this.flight.throttle(m.rotor, this.controls);
        const flown = this.flown(m.rotor, w, dt);
        let tau: number;
        if (flown !== null) tau = flown / NM;
        else if (m.engine) tau = m.volts ? motorTorque(m.way ? { ...m.engine, speed: Math.abs(m.engine.speed) * m.way } : m.engine, w, drive ?? 1) : 0;
        else {
          const { R, ke, kt, friction, air = 0 } = m.dc!, volts = drive !== null ? (m.way ? Math.abs(m.volts) * m.way : m.volts) * drive : m.volts;
          tau = (kt * (volts - ke * w)) / R - friction * Math.max(-1, Math.min(1, w / 2)) - air * w * Math.abs(w);
        }
        run.pull = tau;
        const J = axis.multiplyScalar(tau * NM * dt);
        run.rotor.applyTorqueImpulse({ x: J.x, y: J.y, z: J.z }, true);
        run.housing.applyTorqueImpulse({ x: -J.x, y: -J.y, z: -J.z }, true);
        if (m.wind) {
          // the air a fan throws one way pushes it the other
          const F = this.axisOf(run.housing, run.axis0, new Vector3()).multiplyScalar(m.wind * (this.model.env.air / AIR) * w * Math.abs(w) * dt);
          run.housing.applyImpulseAtPoint({ x: F.x, y: F.y, z: F.z }, run.rotor.translation(), true);
        }
      } else if (m.stepper && run.joint && m.way) {
        const drive = throttle;
        (run.joint as never as UnitJoint).configureMotorVelocity(drive === null ? m.stepper.omega : Math.abs(m.stepper.omega) * m.way * drive, (m.stepper.torque * NM) / 0.2);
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

  /** What a link's shafts turn about now (what its slides go along), in the world. */
  private axesOf(l: LinkRun): Vector3[] {
    return l.terms.map((t) => this.axisOf(t.slides && t.support ? t.support : t.rb, t.axis0, new Vector3()));
  }

  /** Speed of one of a link's bodies in what holds it. */
  private termSpeed(t: LinkRun['terms'][number], axis: Vector3): number {
    if (!t.slides) return this.spinAbout(t.rb, axis) - this.spinAbout(t.support, axis);
    const v = t.rb.linvel(), out = v.x * axis.x + v.y * axis.y + v.z * axis.z;
    if (!t.support) return out;
    const s = t.support.linvel(), w = t.support.angvel(), a = t.rb.translation(), b = t.support.translation();
    const carried = new Vector3(w.x, w.y, w.z).cross(new Vector3(a.x - b.x, a.y - b.y, a.z - b.z));
    return out - (s.x + carried.x) * axis.x - (s.y + carried.y) * axis.y - (s.z + carried.z) * axis.z;
  }

  /** Whether one of a link's bodies is at the end of its travel and pushed against it. */
  private atEnd(t: LinkRun['terms'][number], way: number): boolean {
    const lim = t.run?.joint.limits, eps = t.slides ? 0.05 : 0.002;
    return !!lim && (way > 0 ? t.run!.travelled >= lim[1] - eps : t.run!.travelled <= lim[0] + eps);
  }

  /** Teeth (or a chain, or a thread) pressing with an impulse: each shaft gets its share, and what it turns in takes the reaction. */
  private press(l: LinkRun, axes: Vector3[], push: number) {
    l.terms.forEach((t, i) => {
      const J = axes[i].clone().multiplyScalar(t.c * push);
      if (this.atEnd(t, t.c * push)) return;
      if (t.slides) {
        const at = t.rb.translation();
        if (t.inv) t.rb.applyImpulse({ x: J.x, y: J.y, z: J.z }, true);
        t.support?.applyImpulseAtPoint({ x: -J.x, y: -J.y, z: -J.z }, at, true);
        return;
      }
      this.turnAbout(t.rb, axes[i], t.p, t.c * push * t.inv, t.support);
      t.support?.applyTorqueImpulse({ x: -J.x, y: -J.y, z: -J.z }, true);
    });
  }

  /** Keeps what a link ties together at its ratio, passing the torque between them. */
  private couple(l: LinkRun, dt: number, first: boolean) {
    const axes = this.axesOf(l);
    let off = 0, slip = 0, soft = 0;
    l.terms.forEach((t, i) => {
      const w = this.termSpeed(t, axes[i]);
      if (first) t.gone = t.slides ? t.gone + w * dt : this.turned(t.rb, t.support, t.axis0, t.gone + w * dt);
      off += t.c * w;
      slip += t.c * t.gone;
      soft += t.c * t.c * t.inv;
    });
    // the frames they turn in give a little too
    const seen = new Set<RigidBody>();
    l.terms.forEach((t) => {
      const s = t.support;
      if (!s || seen.has(s) || !s.isDynamic()) return;
      seen.add(s);
      const turn = new Vector3(), go = new Vector3(), c = s.translation();
      l.terms.forEach((q, i) => {
        if (q.support !== s) return;
        if (!q.slides) { turn.addScaledVector(axes[i], q.c); return; }
        const a = q.rb.translation();
        go.addScaledVector(axes[i], q.c);
        turn.add(new Vector3(a.x - c.x, a.y - c.y, a.z - c.z).cross(axes[i]).multiplyScalar(q.c));
      });
      soft += this.invInertiaAlong(s, turn) + go.lengthSq() / s.mass();
    });
    if (soft <= 0) return;
    // one at the end of its travel does not give at all, so what drives it stops there
    const want = -(off + (0.1 * slip) / dt);
    for (const t of l.terms) if (this.atEnd(t, want * t.c)) soft -= t.c * t.c * t.inv;
    if (soft <= 0) return;
    // the teeth do not let them slip: what has slipped is made up a little at a time
    const push = want / soft;
    l.now += push;
    this.press(l, axes, push);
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

  /** How fast a body goes along the ground, mm/s. */
  speedOf(i: number): number {
    const v = this.segs[i]?.[0]?.rb.linvel();
    return v ? Math.hypot(v.x, v.y) : 0;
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
