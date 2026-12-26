/**
 * Making a design move: add_joints says which parts of an existing design turn
 * or slide on which, and test_motion runs the physics unseen and reports what
 * each joint did and how far the machine went.
 */
import { z } from 'zod';
import type { Doc, EnvironmentId, JointSpec } from '../core/types';
import { addJointsTo, removeJoints } from '../core/jointing';
import { ENVIRONMENTS, environmentInfo } from '../physics/environments';
import { buildPhysicsModel, physicsSettings } from '../physics/model';
import type { TrialStep } from '../physics/trial';
import { CircuitRig, RIG_SLICE, hasCircuits } from '../circuit/rig';
import { makeBoard } from '../twin/board';
import { actSchema, machineCircuits, type Act } from './circuit-tools';
import { buildModel, lacking, saidJoints } from './model-tool';
import { isLink, linkWords, sayLink } from '../core/links';
import { num, ok, type ToolContext, type ToolOutcome } from './toolkit';

export const motionSchemas = {
  add_joints: z.object({
    joints: z.array(z.record(z.string(), z.unknown())).describe('Each an object as described; "part" and what carries it are body ids, names, or refs of a model').optional(),
    fix_rest: z.boolean().describe('Default true: everything else that no joint names is fixed to what carries the moving parts, so nothing falls off. false leaves other parts as they are').optional(),
    remove: z.array(z.string()).describe('Joints to take away first, by id or name; ["all"] for every one').optional(),
  }),
  test_motion: z.object({
    seconds: num('How long to run it, 1 to 20. Default 4').optional(),
    controls: z.array(z.object({
      at: num('From this many seconds on'),
      drive: num('Throttle for wheels with "toward": 1 forward, 0 stop, -1 back').optional(),
      steer: num('-1 full left to 1 full right').optional(),
      keys: z.array(z.string()).describe('Letter keys held down from then on (a drone: w up, s down and land, a and d turn; "drive" and "steer" fly it along)').optional(),
    })).describe('Works the controls, e.g. [{"at": 0, "drive": 1}, {"at": 3, "steer": 1}]. Leave out to run it as the design sets it').optional(),
    environment: z.enum(ENVIRONMENTS.map((e) => e.id) as [EnvironmentId]).describe('Where to try it, if not where set_physics put it: a boat on water, a buggy in hills').optional(),
    circuit_controls: actSchema.optional(),
    wind_m_s: num('Wind to try it in, blowing to +x').optional(),
    show: z.boolean().describe('Default true: also switches the user\'s view to Simulate so they see it run').optional(),
  }),
};

export const MOTION_DESCRIPTIONS = {
  add_joints: `Makes parts of a design that is already there move: wheels on a car, a propeller, a door, a piston, an arm, with the motors, gears, chains and differentials that drive them. (A model made with build_model takes the same "joints" there.) They work in the Simulate tab. A part that has been merged into another body cannot move on it: rebuild it as its own body first. Each joint is written as for build_model.`,
  test_motion: 'Runs the design with real physics for a few seconds without showing it, and reports what happened: each joint\'s asked and actual speed or travel, each motor\'s speed, pull, gearing and the top speed that gives, how far and which way each machine went (x right, y back, so toward the front is −y), how much it turned and tipped, and problems (a wheel off the ground, a part that fell off, a motor that stalls, wheels that spin without gripping, a body dragging, no motor or no battery to move it, a hull that sinks, a drone too heavy to lift off). Nothing moves without the real parts for it. Always run it after making something that should move, fix what it reports, and run it again; never tell the user it works without it. Changes nothing in the design.',
};

export const MOTION_TOOLS: Record<string, (ctx: ToolContext, input: any, signal?: AbortSignal) => Promise<ToolOutcome>> = {
  add_joints: addJoints,
  test_motion: testMotion,
};

const words = (s: JointSpec) => isLink(s) ? linkWords(s) : [s.part ?? s.parts, s.turns_on ?? s.slides_on ?? s.fixed_to].flat().filter((x) => typeof x === 'string') as string[];
const isGround = (x: string) => /^(the )?(ground|world|floor|wall|bench)$/i.test(x.trim());

async function addJoints(ctx: ToolContext, input: { joints?: JointSpec[]; fix_rest?: boolean; remove?: string[] }): Promise<ToolOutcome> {
  const { store, engine } = ctx;
  const specs = input.joints ?? [];
  if (!specs.length && !input.remove?.length) throw new Error('Give joints to add, or remove to take some away.');
  // joints between the parts of one model belong to it, so they last when it is built again
  const names = specs.flatMap(words).filter((w) => !isGround(w));
  const home = specs.length && !input.remove?.length && input.fix_rest !== false
    ? Object.entries(store.doc.models ?? {}).find(([, m]) => names.every((w) => m.made[w] && !store.doc.nodes[w]))?.[0] : undefined;
  if (home) return buildModel(ctx, { model: home, joints: specs });
  const { made, links, errors, notes } = store.apply(specs.length ? 'Add joints' : 'Remove joints', (d: Doc) => {
    if (input.remove?.length) removeJoints(d, input.remove);
    return specs.length ? addJointsTo(d, engine, specs, input.fix_rest !== false) : { made: [], links: [], errors: [], notes: [] };
  });
  const doc = store.doc;
  const ids = made.filter((j) => j.kind !== 'fixed').flatMap((j) => j.parts).filter((id) => doc.nodes[id]);
  if (ids.length) ctx.focus([...new Set(ids)]);
  const moving = made.filter((j) => j.kind !== 'fixed').length;
  const drives = specs.length ? links : doc.links ?? [];
  return ok(specs.length ? `Added ${moving} moving joint${moving === 1 ? '' : 's'}${links.length ? ` and ${links.length} drive${links.length === 1 ? '' : 's'}` : ''}${errors.length ? `, ${errors.length} failed` : ''}` : 'Took joints away', {
    joints: saidJoints(doc, specs.length ? made : doc.joints ?? []), ...(drives.length ? { drives: drives.map((l) => `${sayLink(doc, l)} (${l.id})`) } : {}), ...(errors.length ? { failed: errors } : {}), ...(notes.length ? { notes } : {}),
    ...lacking(doc, engine), ...(moving || links.length ? { try_it: 'Run test_motion to see that it really moves.' } : {}),
  });
}

async function testMotion(ctx: ToolContext, input: { seconds?: number; controls?: { at: number; drive?: number; steer?: number; keys?: string[] }[]; environment?: EnvironmentId; circuit_controls?: Act[]; wind_m_s?: number; show?: boolean }, signal?: AbortSignal): Promise<ToolOutcome> {
  const { store, engine } = ctx;
  if (!store.doc.order.length) throw new Error('The design is empty.');
  const seconds = Math.max(0.5, Math.min(20, input.seconds ?? 4));
  const steps: TrialStep[] = (input.controls ?? []).map((c) => ({ from: c.at, drive: c.drive, steer: c.steer, keys: c.keys }));
  const [{ loadRapier, PhysicsWorld }, { tryOut }] = await Promise.all([import('../physics/world'), import('../physics/trial')]);
  const R = await loadRapier();
  const set = physicsSettings(store.doc), place = input.environment;
  // tried elsewhere, the design itself stays where it is set
  const doc: Doc = place || input.wind_m_s !== undefined ? { ...store.doc, physics: { ...set, ...(place ? { environment: place, floor: true, gravity: environmentInfo(place).gravity } : {}), ...(input.wind_m_s !== undefined ? { wind: { speed: Math.max(0, Math.min(40, input.wind_m_s)), to: '+x' } } : {}) } } : store.doc;
  const model = buildPhysicsModel(doc, engine);
  const world = new PhysicsWorld(R, model);
  // the circuits in the design run their code, and drive its motors
  const rig = hasCircuits(doc) ? new CircuitRig(doc, model, world, { makeBoard }) : null;
  try {
    const run = rig ? machineCircuits(doc, rig.sim, input.circuit_controls) : null;
    if (rig && run) { rig.after = () => run.step(RIG_SLICE); await rig.load(); }
    const report = await tryOut(model, world, seconds, steps, signal, rig);
    if (run) {
      report.circuits = run.report();
      for (const c of report.circuits as { circuit: string; problems: string[]; boards?: Record<string, { state: string; errors?: string[]; stopped_at?: string }> }[]) {
        for (const [ref, b] of Object.entries(c.boards ?? {})) if (b.state !== 'running') report.problems.push(`${ref} in ${c.circuit} is not running: ${b.errors?.[0] ?? b.stopped_at ?? b.state}.`);
        report.problems.push(...c.problems); c.problems = [];
      }
    }
    if (input.show !== false) ctx.showPhysics?.();
    if (!report.joints.length && !model.motors.length && !world.lacks.length && !report.floating) report.problems.unshift('Nothing in this design is made to move: it has no joints and no motors. Give build_model "joints", or use add_joints.');
    const notes = model.notes;
    const went = report.machines.find((m) => m.average_mm_s !== undefined) as { moved_mm: number[] } | undefined;
    const how = report.problems.length ? `${report.problems.length} problem${report.problems.length === 1 ? '' : 's'}` : went ? `it went ${Math.round(Math.hypot(went.moved_mm[0], went.moved_mm[1])).toLocaleString('en')} mm` : 'it moves as it should';
    return ok(`Test run, ${report.seconds} s: ${how}`, {
      ...report, joints: report.joints.length > 40 ? [...report.joints.slice(0, 40), { more: report.joints.length - 40 }] : report.joints, ...(notes.length ? { notes } : {}),
    });
  } finally {
    rig?.dispose();
    world.dispose();
  }
}
