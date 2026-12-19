import { Matrix4 } from 'three';
import type { Mechanism, RunState } from './mechanism';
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

  constructor(readonly mech: Mechanism) {
    this.angles = mech.trains.map(() => 0);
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
    this.followLinks();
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
      } else if (t.omega !== 0) {
        this.angles[t.index] = (this.angles[t.index] + t.omega * dt) % (Math.PI * 2 * 1e6);
        moved = true;
      }
    }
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
