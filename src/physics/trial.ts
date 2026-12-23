/**
 * Tries a machine out without showing it: runs the physics for a few seconds,
 * with the controls worked as asked, and says what each joint did, how far
 * the machine went, and what went wrong (a wheel off the ground, a part that
 * fell off, a drive too weak for its load).
 */
import { Vector3 } from 'three';
import type { Doc } from '../core/types';
import { liveJoints } from '../core/joints';
import { mainOf, type PhysicsModel } from './model';
import type { PhysicsWorld } from './world';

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
  machines: Record<string, unknown>[];
  problems: string[];
}

const r = (v: number, d = 1) => Number(v.toFixed(d)) + 0;

export async function tryOut(doc: Doc, model: PhysicsModel, world: PhysicsWorld, seconds: number, steps: TrialStep[] = [], signal?: AbortSignal): Promise<TrialReport> {
  const problems: string[] = [];
  const told = model.joints.filter((j) => j.id);
  const by = new Map((doc.joints ?? []).map((j) => [j.id, j]));
  const seen = new Map(told.map((j) => [j.id!, { lo: 0, hi: 0, gap: 0, from: 0, half: 0, end: 0 }]));
  const wheels = told.filter((j) => j.drive?.rolls || j.steer);
  const down = new Map(wheels.map((j) => [j.a, 0]));
  const scrape = new Map<number, number>();
  const wheelBodies = new Set([...wheels.map((j) => j.a), ...told.filter((j) => j.kind === 'hinge' && model.bodies[j.a].round).map((j) => j.a)]);
  const total = Math.max(1, Math.round(seconds / world.dt)), every = Math.max(1, Math.round(1 / 60 / world.dt));
  const queue = [...steps].sort((a, b) => a.from - b.from);
  let samples = 0, clock = performance.now(), jumped = false;
  for (let i = 0; i < total; i++) {
    while (queue.length && queue[0].from <= world.time + 1e-9) {
      const s = queue.shift()!;
      if (s.drive !== undefined) world.controls.drive = s.drive;
      if (s.steer !== undefined) world.controls.steer = s.steer;
      if (s.keys) { world.controls.keys.clear(); for (const k of s.keys) world.controls.keys.add(k.toLowerCase()); }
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
      if (asked && rate / asked < 0.5) problems.push(`${j.name} ${Math.abs(rate / asked) < 0.05 ? 'does not turn' : `only reaches ${r(rate)} of ${r(asked)} ${unit.replace('_', '/')}`}${d.force ? ': its torque is too little for the load' : ': something holds it back'}.`);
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
  for (const j of wheels) if (model.floor !== null && down.get(j.a)! < 0.3 * checks) problems.push(`${j.name} is off the ground most of the time, so it cannot ${j.drive?.rolls ? 'push' : 'steer'}. Put the undersides of all the wheels level.`);
  for (const [b, n] of scrape) if (n > 0.3 * checks) problems.push(`${model.bodies[b].name} drags along the ground. Raise it, or make the wheels bigger.`);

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
    const rolls = told.some((j) => j.drive?.rolls && m.includes(j.a));
    const far = Math.hypot(go.x, go.y);
    if (rolls && far < 0.05 * model.size && !steps.some((s) => s.drive !== undefined)) problems.push(`${body.name} hardly moves along, though its wheels are driven.`);
    return {
      machine: body.name, mass_kg: r(m.reduce((s, i) => s + model.bodies[i].mass.mass, 0), 3), moved_mm: [r(go.x, 0), r(go.y, 0), r(go.z, 1)],
      ...(rolls ? { average_mm_s: r(far / seconds, 0) } : {}), ...(Math.abs(turned) > 1 ? { turned: `${r(Math.abs(turned), 0)}° to its ${turned < 0 ? 'right' : 'left'} (seen from above, ${turned < 0 ? '' : 'anti'}clockwise)` } : {}), tilt_deg: r(tilt),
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
  return { seconds: r(world.time, 2), joints, machines, problems: [...new Set(problems)] };
}
