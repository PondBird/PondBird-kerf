/**
 * Tries a machine out without showing it: runs the physics for a few seconds,
 * with the controls worked as asked, and says what each joint did, how far
 * the machine went, and what went wrong (a wheel off the ground, a part that
 * fell off, a drive too weak for its load).
 */
import { Vector3 } from 'three';

import { liveJoints } from '../core/joints';
import { gearLink, mainOf, trainSpeeds, type PhysicsModel } from './model';
import type { PhysicsWorld } from './world';
import { RIG_SLICE, type CircuitRig } from '../circuit/rig';

/** What the controls do from a moment on. */
export interface TrialStep {
  from: number;
  drive?: number;
  steer?: number;
  keys?: string[];
}

export interface TrialReport {
  seconds: number;
  joints: Record<string, unknown>[];
  /** Motors with only so much pull: how fast they turn, how hard they pull, and the gearing to the wheels. */
  motors?: Record<string, unknown>[];
  machines: Record<string, unknown>[];
  /** What flies on its propellers. */
  flying?: Record<string, unknown>[];
  /** On water: how it lies in it. */
  floating?: Record<string, unknown>[];
  /** The circuits that ran: their messages, and what each part was doing at the end. */
  circuits?: Record<string, unknown>[];
  problems: string[];
}

const r = (v: number, d = 1) => Number(v.toFixed(d)) + 0;

export async function tryOut(model: PhysicsModel, world: PhysicsWorld, seconds: number, steps: TrialStep[] = [], signal?: AbortSignal, rig?: CircuitRig | null): Promise<TrialReport> {
  const doc = model.doc, problems = world.lacks.map((l) => l.text);
  const told = model.joints.filter((j) => j.id);
  const by = new Map((doc.joints ?? []).map((j) => [j.id, j]));
  const seen = new Map(told.map((j) => [j.id!, { lo: 0, hi: 0, gap: 0, from: 0, half: 0, end: 0 }]));
  const wheels = told.filter((j) => j.way || j.steer);
  // the motors that have only so much pull, with what they turn
  const links = [...model.links, ...model.gears.map(gearLink)];
  const radius = (j: (typeof told)[number]) => Math.max(0, ...(model.bodies[j.a].round?.discs ?? []).map((d) => d.r));
  const motors = [
    ...told.filter((j) => j.drive?.motor).map((j) => ({ name: j.name ?? 'Motor', body: j.a, axis: j.axis, top: Math.abs(j.drive!.speed), sign: Math.sign(j.drive!.speed), most: j.drive!.motor!.torque, rolls: j.drive!.rolls, now: () => { const q = world.jointReadout(j.id!); return { w: (q?.speed ?? 0) / 9.5493, pull: q?.pull ?? 0 }; } })),
    ...model.motors.flatMap((m, i) => (m.dc && m.kind === 'dc' ? [{ name: m.name, body: m.rotor, axis: m.axis, top: Math.abs(m.wired?.volts ?? m.volts) / m.dc.ke, sign: m.wired ? 1 : Math.sign(m.volts), most: (m.dc.kt * Math.abs(m.wired?.volts ?? m.volts)) / m.dc.R, rolls: !!m.way, now: () => ({ w: world.motorSpeed(i), pull: world.motorPull(i) }) }] : [])),
  ].map((m) => {
    const train = trainSpeeds(links, m.body, m.axis);
    const wheel = model.joints.find((j) => j.way && train.has(j.a));
    return { ...m, wheel, ratio: wheel ? 1 / Math.abs(train.get(wheel.a)!.speed) : 1, spun: 0, pulls: 0, last: { w: 0, pull: 0 } };
  });
  const down = new Map(wheels.map((j) => [j.a, 0]));
  const scrape = new Map<number, number>();
  // what slides on a ball is meant to touch the ground
  const wheelBodies = new Set([...model.bodies.flatMap((b, i) => (b.pieces.some((p) => p.slip !== undefined) ? [i] : [])), ...wheels.map((j) => j.a), ...told.filter((j) => j.kind === 'hinge' && model.bodies[j.a].round).map((j) => j.a)]);
  const total = Math.max(1, Math.round(seconds / world.dt)), every = Math.max(1, Math.round(1 / 60 / world.dt));
  const queue = [...steps].sort((a, b) => a.from - b.from);
  let samples = 0, clock = performance.now(), jumped = false;
  const turn = Math.max(1, Math.round(RIG_SLICE / 1000 / world.dt));
  for (let i = 0; i < total; i++) {
    while (queue.length && queue[0].from <= world.time + 1e-9) {
      const s = queue.shift()!;
      if (s.drive !== undefined) world.controls.drive = s.drive;
      if (s.steer !== undefined) world.controls.steer = s.steer;
      if (s.keys) { world.controls.keys.clear(); for (const k of s.keys) world.controls.keys.add(k.toLowerCase()); }
    }
    if (rig && i % turn === 0) {
      rig.push(world.controls.steer, world.controls.drive ?? 0);
      await rig.slice(turn * world.dt * 1000);
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    }
    world.step();
    if (i % every && i !== total - 1) continue;
    samples++;
    for (const j of told) {
      const now = world.jointReadout(j.id!), s = seen.get(j.id!)!;
      if (!now) continue;
      s.lo = Math.min(s.lo, now.place); s.hi = Math.max(s.hi, now.place); s.gap = Math.max(s.gap, now.gap); s.end = now.place;
      if (world.time < 0.75 * seconds) s.half = now.place;
    }
    if (samples % 6 === 0) {
      for (const m of motors) {
        m.last = m.now();
        const drive = m.rolls && world.controls.drive !== null ? world.controls.drive : 1;
        if (!m.wheel || !drive) continue;
        m.pulls++;
        // the rim goes faster than the ground under it
        const q = world.jointReadout(m.wheel.id ?? ''), v = world.speedOf(m.wheel.b);
        if (q && Math.abs(q.speed / 9.5493) * radius(m.wheel) > 1.3 * v + 0.05 * model.size) m.spun++;
      }
    }
    if (samples % 6 === 0 && wheels.length) {
      for (const j of wheels) if (world.touching(j.a).has(-1)) down.set(j.a, down.get(j.a)! + 1);
      for (const m of model.machines) for (const b of m) if (!wheelBodies.has(b) && world.touching(b).has(-1)) scrape.set(b, (scrape.get(b) ?? 0) + 1);
    }
    if (model.bodies.some((_, k) => !Number.isFinite(world.segs[k][0].rb.translation().z))) { jumped = true; break; }
    if (performance.now() - clock > 25) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      await new Promise((ok) => setTimeout(ok));
      clock = performance.now();
    }
  }
  if (jumped) problems.push('The simulation blew up: parts that overlap a lot, or a joint whose two sides are far apart, push each other away. Check the joints\' positions.');
  const checks = Math.max(1, Math.floor(samples / 6));

  // ---------------------------------------------------------------- the joints
  const joints = told.map((j) => {
    const s = seen.get(j.id!)!, spec = by.get(j.id!), turn = j.kind === 'hinge';
    const rate = ((s.end - s.half) / Math.max(1e-6, 0.25 * seconds)) / (turn ? 6 : 1);
    const unit = turn ? 'rpm' : 'mm_s', place = turn ? 'deg' : 'mm';
    const d = spec?.drive;
    const out: Record<string, unknown> = { joint: j.name, id: j.id };
    const used = d && (d.mode !== 'keys' || steps.some((q) => q.keys?.some((k) => d.keys!.includes(k.toLowerCase()))));
    if (d && d.mode === 'run') {
      const asked = d.speed * (d.rolls && world.controls.drive !== null ? world.controls.drive : 1);
      out[`asked_${unit}`] = r(asked); out[unit] = r(rate);
      if (asked && !d.motor && rate / asked < 0.5) problems.push(`${j.name} ${Math.abs(rate / asked) < 0.05 ? 'does not turn' : `only reaches ${r(rate)} of ${r(asked)} ${unit.replace('_', '/')}`}${d.force ? ': its torque is too little for the load' : ': something holds it back'}.`);
    } else if (turn && !d && !spec?.range && (Math.abs(s.end) > 360 || j.way || j.steer || links.some((l) => l.terms.some((t) => t.body === j.a)))) {
      out[unit] = r(rate);
    } else {
      out[`from_${place}`] = r(s.lo); out[`to_${place}`] = r(s.hi);
      const span = s.hi - s.lo;
      if (d?.mode === 'swing' && spec?.range) {
        const asked = Math.min(spec.range[1] - spec.range[0], Math.abs(d.speed) * (turn ? 6 : 1) * seconds);
        if (span < 0.6 * asked) problems.push(`${j.name} swings over ${r(span)} of ${r(asked)} ${place}: something holds it back.`);
      } else if (d?.mode === 'to') {
        const asked = Math.sign(d.to!) * Math.min(Math.abs(d.to!), Math.abs(d.speed) * (turn ? 6 : 1) * seconds);
        if (Math.abs(s.end - asked) > Math.max(turn ? 4 : 2, 0.15 * Math.abs(asked))) problems.push(`${j.name} is at ${r(s.end)} ${place}, not ${r(asked)}: something holds it back.`);
      } else if (used && span < (turn ? 2 : 0.5)) problems.push(`${j.name} hardly moves when its keys are held.`);
    }
    if (s.gap > Math.max(0.5, 0.01 * model.size)) problems.push(`${j.name} is pulled ${r(s.gap)} mm off its joint: its load is too great, or two joints on it disagree.`);
    return out;
  });
  const flies = world.flight.crafts.length > 0;
  for (const j of wheels) if (model.floor !== null && !model.env.water && !flies && down.get(j.a)! < 0.3 * checks) problems.push(`${j.name} is off the ground most of the time, so it cannot ${j.way ? 'push' : 'steer'}. Put the undersides of all the wheels level.`);
  for (const [b, n] of scrape) if (n > 0.3 * checks) problems.push(`${model.bodies[b].name} drags along the ground. Raise it, or make the wheels bigger.`);

  // ---------------------------------------------------------------- the motors
  const power = motors.map((m) => {
    const { w, pull } = m.last, drive = m.rolls && world.controls.drive !== null ? world.controls.drive : 1;
    const held = drive && Math.abs(w) < 0.03 * m.top && Math.abs(pull) > 0.8 * m.most * Math.abs(drive);
    const parts = [...trainSpeeds(links, m.body, m.axis).keys()];
    const atEnd = told.some((j) => j.limits && parts.includes(j.a) && (() => { const s = seen.get(j.id!)!, u = j.kind === 'hinge' ? 180 / Math.PI : 1; return s.end <= j.limits![0] * u + 1 || s.end >= j.limits![1] * u - 1; })());
    if (held && !atEnd) problems.push(`${m.name} is stalled: its load needs more than the ${r(m.most, 2)} N·m it has. Gear it down (more teeth, or a bigger wheel, on the driven side) or give it more torque.`);
    if (m.pulls > 3 && m.spun > 0.4 * m.pulls) problems.push(`${m.wheel!.name ?? 'The driven wheel'} spins on the ground instead of gripping it: ${r(m.most, 1)} N·m through ${r(m.ratio, 1)} to 1 is more than the weight on it can hold. Use less torque, less gearing, more weight over the driven wheels, or drive more wheels. If someone rides it, their weight counts: it grips better with them on it.`);
    return {
      motor: m.name, rpm_now: r(w * m.sign * 9.5493, 0), rpm_no_load: r(m.top * 9.5493, 0), pulls_nm: r(pull * m.sign, 3), most_nm: r(m.most, 3), watts: r(Math.abs(w * pull), 0),
      ...(m.wheel ? { motor_turns_per_wheel_turn: r(m.ratio, 2), wheel_nm_at_most: r(m.most * m.ratio, 2), top_speed_mm_s: r((m.top / m.ratio) * radius(m.wheel), 0) } : {}),
    };
  });

  // ---------------------------------------------------------------- the machines
  const machines = model.machines.map((m) => {
    // told by its heaviest part that is not a wheel
    const main = mainOf(model.bodies, model.joints, m);
    const body = model.bodies[main], M = world.moved(main), com = new Vector3(...body.mass.com);
    const go = com.clone().applyMatrix4(M).sub(com);
    if (body.lift) go.z -= body.lift;
    const up = new Vector3(0, 0, 1).transformDirection(M), front = new Vector3(0, -1, 0).transformDirection(M);
    const tilt = Math.acos(Math.max(-1, Math.min(1, up.z))) * 180 / Math.PI, turned = Math.atan2(front.x, -front.y) * 180 / Math.PI;
    if (tilt > 40) problems.push(`${body.name} tipped over (${r(tilt, 0)}°).`);
    const rolls = told.some((j) => j.way && m.includes(j.a));
    const far = Math.hypot(go.x, go.y);
    if (rolls && far < 0.05 * model.size && !steps.some((s) => s.drive !== undefined)) problems.push(`${body.name} hardly moves along, though its wheels are driven.`);
    return {
      machine: body.name, mass_kg: r(m.reduce((s, i) => s + model.bodies[i].mass.mass, 0), 3), moved_mm: [r(go.x, 0), r(go.y, 0), r(go.z, 1)],
      ...(rolls ? { average_mm_s: r(far / seconds, 0), end_mm_s: r(world.speedOf(main), 0) } : {}), ...(Math.abs(turned) > 1 ? { turned: `${r(Math.abs(turned), 0)}° to its ${turned < 0 ? 'right' : 'left'} (seen from above, ${turned < 0 ? '' : 'anti'}clockwise)` } : {}), tilt_deg: r(tilt),
    };
  });

  // ---------------------------------------------------------------- parts left behind
  const inMachine = new Set(model.machines.flat());
  const named = new Set(liveJoints(doc).flatMap((j) => [...j.parts, ...(j.on ? [j.on] : [])]));
  if (told.length) model.bodies.forEach((b, i) => {
    if (b.fixed || inMachine.has(i) || !b.bodies.length || b.bodies.every((id) => doc.physics?.bodies?.[id]?.hold === 'loose')) return;
    const com = new Vector3(...b.mass.com), go = com.clone().applyMatrix4(world.moved(i)).sub(com);
    if (!b.bodies.some((id) => named.has(id)) && go.length() > Math.max(2, 0.01 * model.size)) problems.push(`${b.name} is not held by anything and ${go.z < -1 ? 'falls' : 'moves away'}. Fix it to a part with a joint (fixed_to).`);
  });
  // ---------------------------------------------------------------- in the air and on water
  problems.push(...world.remarks);
  const flying = world.flight.crafts.map((c) => ({
    machine: model.bodies[c.main].name, state: c.state, height_mm: r(c.height, 0), weighs_kg: r(c.mass, 3), lifts_times_its_weight: r(c.lift, 2), watts_to_hover: r(c.hoverWatts, 0),
  }));
  const bed = model.env.water?.bed;
  const floating = bed === undefined ? [] : [...model.machines.map((m) => mainOf(model.bodies, model.joints, m)), ...model.bodies.map((_, i) => i).filter((i) => !inMachine.has(i) && !model.bodies[i].fixed && model.bodies[i].bodies.length)].slice(0, 12).map((i) => {
    const z = new Vector3(...model.bodies[i].mass.com).applyMatrix4(world.moved(i)).z, sank = z < 0.4 * bed;
    if (sank) problems.push(`${model.bodies[i].name} sinks. A hull floats when it is hollow, open only at the top, and weighs less than the water it pushes aside.`);
    return { body: model.bodies[i].name, floats: !sank, middle_above_water_mm: r(z, 0) };
  });
  return {
    ...(flying.length ? { flying } : {}), ...(floating.length ? { floating } : {}), seconds: r(world.time, 2), joints, ...(power.length ? { motors: power } : {}), machines, problems: [...new Set(problems)],
  };
}
