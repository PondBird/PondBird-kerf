/**
 * Flying in Simulate. A machine with three or more propellers that push up
 * gets what a real drone has on board: a flight controller that keeps it level
 * and where it should be by speeding up some motors and slowing others.
 *
 * It works as those do, one loop inside another: where it should be gives how
 * fast it should go, that gives how far to lean, that how fast to turn, and
 * that the push wanted of each motor. Nothing holds it up but its propellers,
 * and the motors only pull as hard as they can, so what is too heavy stays on
 * the ground and what is lopsided flies badly or tips over.
 *
 * One or two propellers push where they point (an airboat, a model plane):
 * the arrow keys are their throttle, and two side by side also steer.
 *
 * Units: mm, kg, s.
 */
import { Matrix3, Quaternion, Vector3 } from 'three';
import type { FluidHandle, Rotor } from './fluid';
import type { M3, V3 } from './mass';

/** Bodies that joints, motors, gears and belts hold together, told by a number they share. */
export function together(n: number, fixed: (i: number) => boolean, ties: Iterable<[number, number]>): number[] {
  const link = Array.from({ length: n }, (_, i) => i);
  const top = (i: number): number => (link[i] === i ? i : (link[i] = top(link[i])));
  for (const [a, b] of ties) if (a >= 0 && b >= 0 && !fixed(a) && !fixed(b)) link[top(a)] = top(b);
  return link.map((_, i) => top(i));
}

/** A propeller with the motor that turns it. */
export interface Turner {
  rotor: Rotor;
  /** The body the motor sits in. */
  housing: number;
  /** World, at the start: the line it turns about. */
  at: V3;
  axis: V3;
  /** kg·mm² about that line. */
  inertia: number;
  /** The most it pulls with at a speed (rad/s, signed) the way it is asked (1 or -1), kg·mm²/s². */
  pull(w: number, way: 1 | -1): number;
}

export interface FlightBody { rb: FluidHandle; p0: Vector3; q0: Quaternion; mass: number; com: V3; inertia: M3; fixed: boolean }

export interface FlightControls { drive: number | null; steer: number; keys: Set<string> }

interface Lifter extends Turner {
  /** Which way it is turned so it lifts. */
  way: 1 | -1;
  /** Push and drag per (rad/s)², in this air. */
  kf: number;
  kq: number;
  most: number;
  /** Its place from the centre of mass and the way it pushes, in the craft's frame. */
  r: Vector3;
  up: Vector3;
}

export type FlightState = 'waiting' | 'flying' | 'landed' | 'too heavy' | 'upside down';

export interface Craft {
  bodies: number[];
  main: number;
  mass: number;
  lifters: Lifter[];
  state: FlightState;
  /** How many times its own weight it can lift. */
  lift: number;
  /** Shaft power it takes to hover, W. */
  hoverWatts: number;
  /** mm above where it stood. */
  height: number;
  notes: string[];
  /** @internal */
  c: Control;
}

interface Control {
  com: Vector3;
  J: Matrix3;
  mix: number[][];
  rate: number;
  lean: number;
  vel: number;
  pos: number;
  vmax: number;
  goal: Vector3;
  yaw: number;
  start: Vector3;
  hold: Vector3 | null;
  drift: Vector3;
  twist: Vector3;
  over: number;
  still: number;
  hover: number;
}

/** Pushing where they point: the propellers of a boat or a plane. */
export interface Thruster { turner: Turner; body: number; side: number; group: number }

const UP = new Vector3(0, 0, 1);

export class Flight {
  readonly crafts: Craft[] = [];
  readonly thrusters: Thruster[] = [];
  /** The speed (rad/s, signed) asked of the motor on each body a flight controller works. */
  readonly want = new Map<number, number>();
  /** Bodies of what would fly if it had a flight controller. */
  readonly brainless: number[] = [];
  private readonly every: number;
  private count = 0;

  constructor(private bodies: FlightBody[], group: number[], turners: Turner[], air: number, private dt: number, private g: () => number, size: number, room: number, brain = true) {
    this.every = Math.max(1, Math.round(1 / (500 * dt)));
    const rho = air * 1e-9;
    if (!rho) return;
    const sets = new Map<number, Turner[]>();
    for (const t of turners) { const k = group[t.rotor.body]; sets.set(k, [...(sets.get(k) ?? []), t]); }
    for (const [k, all] of sets) {
      const own = bodies.map((_, i) => i).filter((i) => group[i] === k);
      if (own.some((i) => bodies[i].fixed) || all.some((t) => bodies[t.housing].fixed)) continue;
      const lifting = all.filter((t) => Math.abs(t.axis[2]) > 0.8);
      const craft = lifting.length >= 3 ? this.craft(own, lifting, rho, size, room) : null;
      if (craft && !brain) {
        // nothing tells its motors how fast to turn
        this.brainless.push(craft.main);
        for (const t of lifting) this.want.set(t.rotor.body, 0);
        continue;
      }
      if (craft) { this.crafts.push(craft); continue; }
      const mid = this.centre(own);
      for (const t of all) if (Math.abs(t.axis[2]) < 0.6) {
        const u = new Vector3(...t.axis);
        // which side of the middle its push is on, seen along the way it points
        this.thrusters.push({ turner: t, body: t.rotor.body, group: k, side: new Vector3(...t.at).sub(mid).dot(new Vector3().crossVectors(u, UP).normalize()) });
      }
    }
  }

  private centre(own: number[]): Vector3 {
    const c = new Vector3();
    let m = 0;
    for (const i of own) { const b = this.bodies[i]; c.addScaledVector(new Vector3(...b.com), b.mass); m += b.mass; }
    return c.divideScalar(m || 1);
  }

  private craft(own: number[], turners: Turner[], rho: number, size: number, room: number): Craft | null {
    const mass = own.reduce((s, i) => s + this.bodies[i].mass, 0), com = this.centre(own), g = Math.max(this.g(), 1);
    const main = own.filter((i) => !turners.some((t) => t.rotor.body === i)).sort((a, b) => this.bodies[b].mass - this.bodies[a].mass)[0];
    if (main === undefined) return null;
    const lifters: Lifter[] = [];
    for (const t of turners) {
      const z = Math.sign(t.axis[2]), a = t.rotor;
      const f = a.ahead.push * z, b = a.astern.push * z, way = f >= b ? 1 : -1, coef = way > 0 ? a.ahead : a.astern;
      if (!(Math.max(f, b) > 0)) continue;
      const kf = rho * Math.max(f, b), kq = rho * Math.max(coef.drag, 1e-9);
      // the fastest its motor gets it round
      let lo = 0, hi = 1e5;
      for (let i = 0; i < 50; i++) { const w = (lo + hi) / 2; if (t.pull(way * w, way) * way > kq * w * w) lo = w; else hi = w; }
      lifters.push({ ...t, way, kf, kq, most: lo, r: new Vector3(...t.at).sub(com), up: new Vector3(...t.axis).multiplyScalar(z) });
    }
    if (lifters.length < 3) return null;
    // three in a line cannot keep it level
    const spread = this.flatness(lifters);
    if (spread < 0.05) return null;
    const J = new Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0), e = J.elements;
    for (const i of own) {
      const b = this.bodies[i], d = new Vector3(...b.com).sub(com), I = b.inertia, dd = d.lengthSq(), v = [d.x, d.y, d.z];
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) e[c * 3 + r] += I[r * 3 + c] + b.mass * ((r === c ? dd : 0) - v[r] * v[c]);
    }
    const lift = lifters.reduce((s, l) => s + l.kf * l.most ** 2 * l.up.z, 0) / (mass * g);
    const each = (mass * g) / lifters.length;
    // how long a motor takes to give what it is asked: the loops round it are slower than that
    const lag = 0.015 + Math.max(...lifters.map((l) => { const w = Math.sqrt(each / l.kf); return (0.12 * l.inertia * w) / Math.max(Math.abs(l.pull(l.way * w, l.way)), 1e-6); }));
    const rate = Math.max(4, Math.min(28, 0.42 / lag)), lean = rate / 2.6, vel = lean / 2.6, pos = vel / 2.6;
    const hoverWatts = lifters.reduce((s, l) => { const w = Math.sqrt(each / l.kf); return s + l.kq * w ** 3; }, 0) * 1e-6;
    const spin = lifters.reduce((s, l) => s + l.way * Math.sign(l.axis[2]), 0);
    const notes: string[] = [];
    if (Math.abs(spin) === lifters.length) notes.push('All its propellers turn the same way, so it spins round. Make every other one the clockwise kind.');
    if (lift < 1.02 && rho < 0.5e-9) notes.push(`The air here is too thin to lift it: its propellers push with ${lift.toFixed(2)} times its weight at most, so it stays on the ground.`);
    else if (lift < 1.02) notes.push(`Its propellers lift ${lift.toFixed(2)} times its weight at most, so it stays on the ground. Make it lighter, or give it larger propellers or stronger motors.`);
    else if (lift < 1.4) notes.push(`Its propellers lift only ${lift.toFixed(1)} times its weight, which leaves little to steer with. Drones have 2 or more.`);
    const off = lifters.reduce((s, l) => s.addScaledVector(l.r, 1 / lifters.length), new Vector3());
    if (Math.hypot(off.x, off.y) > 0.25 * spread) notes.push('Its weight is well off the middle of its propellers, so some of them work much harder than others.');
    return {
      bodies: own, main, mass, lifters, lift, hoverWatts, height: 0, notes, state: lift < 1.02 ? 'too heavy' : 'waiting',
      c: {
        com: com.clone().sub(this.bodies[main].p0).applyQuaternion(this.bodies[main].q0.clone().invert()), J, mix: this.mixer(lifters), rate, lean, vel, pos,
        vmax: Math.max(700, Math.min(8000, 3000 * Math.sqrt(size / 500))) * (room ? 0.4 : 1), goal: com.clone(), yaw: 0, start: com.clone(), hold: null, drift: new Vector3(), twist: new Vector3(), over: 0, still: 0,
        hover: Math.max(300, Math.min(1500, 1.6 * size, room ? 0.45 * room : Infinity)),
      },
    };
  }

  /** How far the propellers are spread the narrow way, mm. */
  private flatness(list: Lifter[]): number {
    const mid = list.reduce((s, l) => s.addScaledVector(l.r, 1 / list.length), new Vector3());
    let least = Infinity;
    for (let k = 0; k < 12; k++) { const a = (k * Math.PI) / 12; least = Math.min(least, Math.max(...list.map((l) => Math.abs((l.r.x - mid.x) * Math.cos(a) + (l.r.y - mid.y) * Math.sin(a))))); }
    return least;
  }

  /** What each propeller has to push with for a lift and a turning about x, y and z: the smallest pushes that do it. */
  private mixer(list: Lifter[]): number[][] {
    const arm = Math.max(...list.map((l) => Math.hypot(l.r.x, l.r.y)), 1);
    const B = [0, 1, 2, 3].map(() => list.map(() => 0));
    list.forEach((l, i) => {
      const t = new Vector3().crossVectors(l.r, l.up), spin = -l.way * Math.sign(l.axis[2]) * (l.kq / l.kf);
      B[0][i] = l.up.z; B[1][i] = (t.x + spin * l.up.x) / arm; B[2][i] = (t.y + spin * l.up.y) / arm; B[3][i] = (t.z + spin * l.up.z) / arm;
    });
    // B Bᵀ + a little, turned round. What it can hardly do (turning about the upright) is not forced
    const A = B.map((p, i) => B.map((q, j) => p.reduce((s, v, k) => s + v * q[k], 0) + (i === j ? (i === 3 ? 4e-5 : 1e-6) * list.length : 0)));
    const inv = invert(A);
    return list.map((_, k) => [0, 1, 2, 3].map((j) => { let s = 0; for (let i = 0; i < 4; i++) s += B[i][k] * inv[i][j]; return j ? s / arm : s; }));
  }

  /** How hard a boat's or plane's propeller is asked to work: the arrow keys, and with two side by side the steering too. */
  throttle(body: number, controls: FlightControls): number | null {
    const t = this.thrusters.find((x) => x.body === body);
    if (!t) return null;
    const pair = this.thrusters.filter((x) => x.group === t.group), wide = Math.max(...pair.map((x) => Math.abs(x.side)));
    const turn = pair.length > 1 && wide > 5 ? (-0.8 * controls.steer * t.side) / wide : 0;
    return Math.max(-1, Math.min(1, (controls.drive ?? 1) + turn));
  }

  step(time: number, controls: FlightControls) {
    if (!this.crafts.length || this.count++ % this.every) return;
    const dt = this.every * this.dt;
    for (const c of this.crafts) this.fly(c, time, dt, controls);
  }

  private fly(craft: Craft, time: number, dt: number, keys: FlightControls) {
    const { c, lifters } = craft, b = this.bodies[craft.main], g = this.g();
    const o = b.rb.rotation(), q = new Quaternion(o.x, o.y, o.z, o.w).multiply(b.q0.clone().invert()), back = q.clone().invert();
    const arm = c.com.clone().applyQuaternion(new Quaternion(o.x, o.y, o.z, o.w)), t = b.rb.translation(), lv = b.rb.linvel(), av = b.rb.angvel();
    const w = new Vector3(av.x, av.y, av.z), at = new Vector3(t.x, t.y, t.z).add(arm), v = new Vector3(lv.x, lv.y, lv.z).add(new Vector3().crossVectors(w, arm));
    const up = UP.clone().applyQuaternion(q);
    craft.height = at.z - c.start.z;
    const stop = () => { for (const l of lifters) this.want.set(l.rotor.body, 0); };

    // on its back for a while: the motors stop, as a real one's do
    c.over = up.z < -0.1 ? c.over + dt : 0;
    if (c.over > 0.7) craft.state = 'upside down';
    if (craft.state === 'upside down') { stop(); return; }
    const key = (a: string, z: string) => (keys.keys.has(a) ? 1 : 0) - (keys.keys.has(z) ? 1 : 0);
    const climb = key('w', 's'), turn = key('a', 'd'), ahead = key('up', 'down') || (keys.drive ?? 0), aside = key('right', 'left') || keys.steer;
    if (time < 0.4) { for (const l of lifters) this.want.set(l.rotor.body, l.way * 0.12 * l.most); return; }
    if (craft.state === 'waiting') { craft.state = 'flying'; c.start.copy(at); c.goal.copy(at); c.hold = at.clone(); c.hold.z += c.hover; }
    if (craft.state === 'landed') {
      if (climb <= 0) { for (const l of lifters) this.want.set(l.rotor.body, l.way * 0.1 * l.most); return; }
      craft.state = 'flying'; c.goal.copy(at); c.hold = null; c.drift.set(0, 0, 0); c.twist.set(0, 0, 0);
    }

    // ---- where it should be, and how fast it should go to get there
    const heading = Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
    c.yaw += turn * 1.5 * dt;
    c.yaw = heading + Math.max(-0.6, Math.min(0.6, wrap(c.yaw - heading)));
    const go = new Vector3(0, 0, climb * 0.5 * c.vmax);
    // its front is where the design's is, at −Y
    go.x = (Math.sin(heading) * ahead - Math.cos(heading) * aside) * c.vmax; go.y = (-Math.cos(heading) * ahead - Math.sin(heading) * aside) * c.vmax;
    if (climb) c.hold = null;
    if (c.hold) go.z = Math.max(-0.35 * c.vmax, Math.min(0.35 * c.vmax, 1.6 * (c.hold.z - c.goal.z)));
    c.goal.addScaledVector(go, dt);
    // sideways it is told how fast, and stops where it can when it is let go
    if (ahead || aside) { c.goal.x = at.x + v.x / (1.6 * c.vel); c.goal.y = at.y + v.y / (1.6 * c.vel); }
    // it does not run away from what cannot follow
    const lead = c.vmax / Math.max(c.pos, 0.5) / 2.5, off = c.goal.clone().sub(at);
    for (const k of ['x', 'y', 'z'] as const) c.goal[k] = at[k] + Math.max(-lead, Math.min(lead, off[k]));
    const reach = c.goal.clone().sub(at).multiplyScalar(c.pos);
    if (ahead || aside) { reach.x = 0; reach.y = 0; }
    const want = reach.add(go).clampLength(0, 1.4 * c.vmax);
    const miss = want.sub(v), acc = miss.clone().multiplyScalar(c.vel);
    const airborne = craft.height > 0.01 * c.hover + 3;
    // wind and a push that is not quite what was reckoned are learnt from what is left when it has settled
    const settled = Math.hypot(miss.x, miss.y) < 0.35 * c.vmax;
    if (airborne) { c.drift.addScaledVector(settled ? miss : new Vector3(0, 0, Math.abs(miss.z) < 0.3 * c.vmax ? miss.z : 0), 0.5 * c.vel * c.pos * dt).clampLength(0, 0.6 * g + 500); }
    else c.drift.multiplyScalar(1 - Math.min(1, 2 * dt));
    // the push of the ground is not a climb: it is down when it is told to sink and does not
    c.still = climb < 0 && Math.abs(v.z) < 25 ? c.still + dt : 0;
    if (c.still > 0.35) { craft.state = 'landed'; return; }

    // ---- how far to lean for that
    const F = acc.add(c.drift); F.z += g; F.multiplyScalar(craft.mass);
    F.z = Math.max(F.z, 0.25 * craft.mass * g);
    const flat = Math.hypot(F.x, F.y), most = 0.55 * F.z;
    if (flat > most) { F.x *= most / flat; F.y *= most / flat; }
    const aim = F.clone().normalize().applyQuaternion(back);
    const e = new Vector3().crossVectors(UP, aim);
    if (aim.z < 0) e.setLength(1);
    e.z = wrap(c.yaw - heading) * 0.5;
    const spin = w.clone().applyQuaternion(back), slew = e.multiplyScalar(c.lean).clampLength(0, 5).sub(spin);
    slew.z = Math.max(-1.5, Math.min(1.5, slew.z));
    if (airborne) c.twist.addScaledVector(slew, 0.6 * c.lean * dt).clampLength(0, 40);
    const alpha = slew.multiplyScalar(c.rate).add(airborne ? c.twist : new Vector3());
    const T = alpha.applyMatrix3(c.J), H = spin.clone().applyMatrix3(c.J);
    T.add(new Vector3().crossVectors(spin, H));
    const lift = F.dot(up);

    // ---- which each propeller does its share of
    const part = lifters.map((_, i) => c.mix[i][0] * lift);
    const lean = lifters.map((_, i) => c.mix[i][1] * T.x + c.mix[i][2] * T.y), yaw = lifters.map((_, i) => c.mix[i][3] * T.z);
    const top = lifters.map((l) => l.kf * l.most ** 2);
    // keeping level comes first, then turning about the upright, then height
    const fit = (add: number[], share: number) => { let s = 1; add.forEach((a, i) => { const room = share * top[i]; if (Math.abs(a) > room) s = Math.min(s, room / Math.abs(a)); }); return s; };
    const s1 = fit(lean, 0.45), s2 = fit(yaw, 0.15);
    const ask = lifters.map((_, i) => s1 * lean[i] + s2 * yaw[i]);
    let lower = 0, raise = 0;
    ask.forEach((a, i) => { lower = Math.max(lower, part[i] + a - 0.98 * top[i]); raise = Math.max(raise, 0.01 * top[i] - part[i] - a); });
    const shift = lower > 0 ? -lower : raise;
    lifters.forEach((l, i) => {
      const f = Math.max(0.004 * top[i], Math.min(top[i], part[i] + ask[i] + shift));
      this.want.set(l.rotor.body, l.way * Math.sqrt(f / l.kf));
    });
  }
}

function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

function invert(A: number[][]): number[][] {
  const n = A.length, M = A.map((r, i) => [...r, ...r.map((_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let k = 0; k < 2 * n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c]; if (f) for (let k = 0; k < 2 * n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r) => r.slice(n));
}
