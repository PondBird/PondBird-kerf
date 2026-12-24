import { Matrix4 } from 'three';
import type { BeltDrive, Mechanism, RunState } from './mechanism';
import { closeLoops, driveAt, leadOf, poseJoints } from './jointmotion';
import { linkMatrix, solveLinkage } from './linkage';

/** Turns bigger than this between solves are taken in steps, so a linkage follows smoothly (rad). */
const LINK_STEP = (4 * Math.PI) / 180;

/**
 * Where everything that turns is, over time: the angle of each gear train and
 * the position of each servo. Run mode draws from it, and the digital twin
 * steps it in simulated time without drawing anything.
 */
export class Motion {
  /** Per train: angle of its first group (rad). */
  angles: number[];
  /** Per train with a servo: the servo's angle (deg) and where it is heading. */
  readonly servo = new Map<number, { angle: number; target: number }>();
  state: RunState | null = null;
  /** Per linkage: where each link is (x, y and turn from where it is drawn), and the group angles it was solved for. */
  private links: { q: Float64Array; at: Map<number, number> }[];

  /** How far each set of things on joints that move in step has gone, for how long joints' own drives have run, and where every piece is. */
  private steps: Float64Array;
  private time = 0;
  private poses: Matrix4[] = [];

  constructor(readonly mech: Mechanism) {
    this.angles = mech.trains.map(() => 0);
    this.steps = new Float64Array(mech.joints?.steps.length ?? 0);
    if (mech.joints) poseJoints(mech.joints, this.steps, this.poses);
    this.links = (mech.linkages ?? []).map((L) => ({ q: new Float64Array(3 * L.links.length), at: new Map(L.groups.map((g) => [g, 0])) }));
  }

  /** Takes a newly solved state: its speeds, and where servos head next. */
  setState(state: RunState) {
    this.state = state;
    for (const t of state.trains) {
      if (!t.servo) continue;
      const s = this.servo.get(t.index);
      if (!s) this.servo.set(t.index, { angle: 90, target: t.servo.target });
      else if (!t.servo.sweep) s.target = t.servo.target;
    }
  }

  /** Back to where the design draws everything. */
  restart() {
    this.angles = this.angles.map(() => 0);
    for (const [k, s] of this.servo) this.servo.set(k, { angle: 90, target: this.state?.trains[k]?.servo?.target ?? s.target });
    for (const l of this.links) {
      l.q.fill(0);
      for (const g of l.at.keys()) l.at.set(g, 0);
    }
    this.time = 0;
    this.steps.fill(0);
    if (this.mech.joints) poseJoints(this.mech.joints, this.steps, this.poses);
    this.followLinks();
    this.followJoints();
  }

  /** Moves everything on joints to where the motors, or the joints' own drives, have it. Returns true when something moved. */
  private followJoints(): boolean {
    const plan = this.mech.joints, trains = this.state?.trains;
    if (!plan?.steps.length || !trains) return false;
    const want = new Map<number, number>();
    for (const s of plan.steps) {
      const lead = leadOf(s, trains);
      if (lead) want.set(s.index, this.trainAngle(lead.train) / lead.ratio);
      else if (s.drive && s.drive.mode !== 'keys') want.set(s.index, driveAt(plan, s, this.time));
    }
    const from = Float64Array.from(this.steps);
    let most = 0;
    for (const [s, q] of want) most = Math.max(most, Math.abs(q - from[s]) * (plan.loops.length ? Math.max(...plan.steps[s].pieces.map((i) => Math.abs(plan.pieces[i].ratio) * (plan.pieces[i].slides ? 1 / plan.size : 1))) : 1));
    if (!most) return false;
    const n = plan.loops.length ? Math.min(200, Math.max(1, Math.ceil(most / LINK_STEP))) : 1;
    for (let k = 1; k <= n; k++) {
      const q = Float64Array.from(this.steps);
      for (const [s, to] of want) q[s] = from[s] + (k / n) * (to - from[s]);
      // where it locks up, it stays as it was
      if (!closeLoops(plan, q, (s) => want.has(s))) break;
      this.steps.set(q);
    }
    // gears that only a joint's drive turns go with it
    for (const s of plan.steps) for (const t of s.trains) if (trains[t.train]?.byJoint) this.angles[t.train] = this.steps[s.index] * t.ratio;
    poseJoints(plan, this.steps, this.poses);
    return true;
  }

  /** How far a train's first group has turned, rad. */
  private trainAngle(t: number): number {
    const m = this.state?.trains[t];
    if (!m?.servo) return this.angles[t] ?? 0;
    const s = this.servo.get(t);
    return s ? ((s.angle - 90) * Math.PI) / 180 / this.mech.groups[m.servo.group].ratio : 0;
  }

  /** The world transform that moves a piece on a joint from where the design draws it. */
  pieceTransform(i: number): Matrix4 {
    return this.poses[i];
  }

  /** How far a belt or chain has gone round, mm, anticlockwise about its axis. */
  beltTravel(b: BeltDrive): number {
    return b.train >= 0 ? this.trainAngle(b.train) * b.speedPerOmega : 0;
  }

  /** Moves every linkage to follow the gears that drive it, in small steps from where it was. */
  followLinks() {
    (this.mech.linkages ?? []).forEach((L, i) => {
      const l = this.links[i];
      const want = new Map(L.groups.map((g) => [g, this.groupAngle(g)]));
      let most = 0;
      for (const [g, a] of want) most = Math.max(most, Math.abs(a - (l.at.get(g) ?? 0)));
      const steps = Math.min(200, Math.max(1, Math.ceil(most / LINK_STEP)));
      const from = new Map(l.at);
      for (let k = 1; k <= steps; k++) {
        const f = k / steps;
        const q = Float64Array.from(l.q);
        // a step where it cannot be put together (it locks up) leaves it where it was
        if (!solveLinkage(L, (g) => (from.get(g) ?? 0) + f * ((want.get(g) ?? 0) - (from.get(g) ?? 0)), q)) break;
        l.q.set(q);
        for (const [g, a] of want) l.at.set(g, (from.get(g) ?? 0) + f * (a - (from.get(g) ?? 0)));
      }
    });
  }

  /** The world transform that moves a link's bodies from where the design draws them. */
  linkTransform(linkage: number, link: number, out = new Matrix4()): Matrix4 {
    const L = this.mech.linkages[linkage];
    return linkMatrix(L, link, this.links[linkage].q, out);
  }

  /** Advances by dt seconds of simulated time. Returns true when something moved. */
  tick(dt: number): boolean {
    const state = this.state;
    if (!state || dt <= 0) return false;
    let moved = false;
    for (const t of state.trains) {
      if (t.servo) {
        const s = this.servo.get(t.index);
        if (!s || t.servo.rate <= 0) continue;
        let left = dt;
        // a sweeping servo can turn round more than once in a long step
        for (let k = 0; k < 4 && left > 1e-9; k++) {
          if (t.servo.sweep && Math.abs(s.angle - s.target) < 1e-3) s.target = s.target >= 90 ? 0 : 180;
          const rate = t.servo.rate * (180 / Math.PI);
          const delta = Math.max(-rate * left, Math.min(rate * left, s.target - s.angle));
          if (Math.abs(delta) <= 1e-6) break;
          s.angle += delta;
          left -= Math.abs(delta) / rate;
          moved = true;
          if (!t.servo.sweep) break;
        }
      } else if (t.omega !== 0 && !t.byJoint) {
        this.angles[t.index] = (this.angles[t.index] + t.omega * dt) % (Math.PI * 2 * 1e6);
        moved = true;
      }
    }
    this.time += dt;
    if (this.followJoints()) moved = true;
    if (moved) this.followLinks();
    return moved;
  }

  /** Angle of a turning group about its own axis (rad). */
  groupAngle(gi: number): number {
    const g = this.mech.groups[gi];
    const t = this.state?.trains[g.train];
    if (t?.servo) {
      const s = this.servo.get(t.index);
      const servoRatio = this.mech.groups[t.servo.group].ratio;
      return (s ? ((s.angle - 90) * Math.PI / 180) * (g.ratio / servoRatio) : 0) + (g.phase ?? 0);
    }
    return (this.angles[g.train] ?? 0) * g.ratio + (g.phase ?? 0);
  }

  /** The world transform that turns a group's bodies from where the design draws them. */
  rotation(gi: number, out = new Matrix4()): Matrix4 {
    const { origin, dir } = this.mech.groups[gi].axis;
    out.makeRotationAxis(dir, this.groupAngle(gi));
    const shift = origin.clone().sub(origin.clone().applyMatrix4(out));
    out.setPosition(shift);
    return out;
  }

  /** The group a top-level body turns with, if it turns. */
  groupOf(id: string): number | null {
    for (const g of this.mech.groups) if (g.bodies.includes(id)) return g.index;
    return null;
  }
}
