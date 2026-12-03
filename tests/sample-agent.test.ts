import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { runSimulation } from '../src/sim/run';
import { SampleAssistant } from '../src/ai/sample-agent';
import type { AgentEvents } from '../src/ai/types';
import type { SampleTool } from '../src/claude';

beforeAll(async () => {
  await initKernel();
});

type Call = { input: { role: string; content: string }[]; opts: { tools?: SampleTool[]; modelTier?: string; cache?: boolean } };

/**
 * A stand-in for the Claude runtime whose `sample` runs the given steps through run_steps.
 * Kerf looks the capability up once, so one stand-in is installed and each test swaps its script.
 */
let current: { rounds: unknown[][]; tools?: boolean; error?: unknown; calls: Call[]; results: string[] };
const sample = Object.assign(async (input: Call['input'], o: Call['opts'] & { onText?: (u: { text: string; delta: string }) => void }) => {
  current.calls.push({ input, opts: o });
  if (current.error) throw current.error;
  for (const steps of current.rounds) {
    const tool = o.tools!.find((t) => t.name === 'run_steps')!;
    try {
      current.results.push(String(await tool.execute({ steps }, { signal: new AbortController().signal })));
    } catch (e) {
      current.results.push(`Error: ${(e as Error).message}`);
    }
  }
  o.onText?.({ text: 'Done.', delta: 'Done.' });
  return { text: 'Done.', truncated: false, modelTierApplied: o.modelTier };
}, {
  json: async () => ({ reply: 'Made it.', steps: current.rounds[0] ?? [] }),
  limits: async () => ({ maxPromptBytes: 262144, ...(current.tools === false ? {} : { tools: { maxCount: 8 } }) }),
});
(globalThis as { window?: unknown }).window = { claude: { use: async (name: string) => (name === 'sample' ? sample : null) } };

function fakeClaude(rounds: unknown[][], opts: { tools?: boolean; error?: unknown } = {}) {
  current = { rounds, ...opts, calls: [], results: [] };
  return current;
}

function setup() {
  const store = new Store();
  const engine = new GeometryEngine();
  const events: AgentEvents & { rows: string[]; text: string } = {
    rows: [], text: '',
    onText(d) { this.text += d; }, onProgress() {}, onStep() {},
    onToolStart() {}, onToolDone(_id, name, o) { this.rows.push(`${name}: ${o.summary}`); },
  };
  const ctx = {
    store, engine,
    capture: () => '',
    focus: (ids: string[]) => store.select(ids),
    simulate: (signal?: AbortSignal) => runSimulation(store.doc, engine, undefined, signal),
  };
  return { store, engine, events, assistant: new SampleAssistant(ctx, () => 'default') };
}

const PLATE = [
  { op: 'create_part', shape: 'box', name: 'Plate', params: { width: 80, depth: 60, height: 6 }, position: [0, 0, 3], material: 'aluminum_6061' },
  { op: 'create_part', shape: 'hole', name: 'Hole', params: { size: 'M5', depth: 10 }, position: [30, 20, 3] },
  { op: 'create_pattern', type: 'linear', source_ids: ['$2'], count: 2, step: [-60, 0, 0], count2: 2, step2: [0, -40, 0] },
  { op: 'combine', operation: 'subtract', target_id: '$1', tool_ids: ['$3'], name: 'Drilled plate' },
];

describe('assistant inside Claude', () => {
  it('runs a whole build in one round, resolving $N to the ids made earlier', async () => {
    const { results, calls } = fakeClaude([[...PLATE, { op: 'get_properties', ids: ['$4'] }]]);
    const { store, events, assistant } = setup();
    await assistant.send('Make a plate', events, new AbortController().signal);
    const out = JSON.parse(results[0]);
    expect(out.steps).toHaveLength(5);
    const plate = out.steps[3].id as string;
    expect(store.doc.order).toEqual([plate]);
    expect(store.doc.nodes[plate].name).toBe('Drilled plate');
    // four Ø5.5 mm holes through 6 mm take about 4 × 143 mm³ out of the 80 × 60 × 6 plate
    const vol = out.steps[4].result[0].volume_mm3;
    expect(vol).toBeGreaterThan(28800 - 4 * 160);
    expect(vol).toBeLessThan(28800 - 4 * 120);
    // the whole reply is one undo step
    expect(store.undoLabel).toBe('Assistant changes');
    // instructions first, then the message with the design summary
    expect(calls[0].input[0].content).toContain('run_steps');
    expect(calls[0].input.at(-1)!.content).toContain('<model_state>');
    expect(calls[0].opts.cache).toBe(false);
    expect(calls[0].opts.modelTier).toBe('default');
    expect(events.rows.at(-1)).toMatch(/^get_properties: /);
  });

  it('keeps the conversation for the next message', async () => {
    const { calls } = fakeClaude([[PLATE[0]]]);
    const { events, assistant } = setup();
    await assistant.send('First', events, new AbortController().signal);
    await assistant.send('Second', events, new AbortController().signal);
    const turns = calls[1].input;
    expect(turns.map((t) => t.role)).toEqual(['user', 'user', 'assistant', 'user']);
    expect(turns[2].content).toContain('Added Plate');
    expect(turns[3].content.startsWith('Second')).toBe(true);
  });

  it('stops at a failed step, keeps what was applied, and names the ids', async () => {
    const { results } = fakeClaude([[PLATE[0], PLATE[1], { op: 'combine', operation: 'subtract', target_id: '$1', tool_ids: ['$7'] }]]);
    const { store, events, assistant } = setup();
    await assistant.send('Try', events, new AbortController().signal);
    expect(results[0]).toMatch(/^Error: Step 3 failed: "\$7" must refer to an earlier step/);
    expect(results[0]).toContain('"id":"');
    expect(store.doc.order).toHaveLength(2);
  });

  it('rejects unknown ops and malformed input without changing anything', async () => {
    const { results } = fakeClaude([[{ op: 'fillet', id: 'x' }], []]);
    const { store, events, assistant } = setup();
    await assistant.send('Try', events, new AbortController().signal);
    expect(results[0]).toMatch(/unknown op "fillet"/);
    expect(results[0]).toContain('Nothing was changed');
    expect(results[1]).toMatch(/non-empty array/);
    expect(store.doc.order).toHaveLength(0);
  });

  it('inserts a component from the catalogue and builds a mount around it', async () => {
    const { results } = fakeClaude([[
      { op: 'add_component', component: 'nema-17', options: { length: 48 }, position: [0, 0, 60], rotation: [90, 0, 0] },
      { op: 'create_part', shape: 'box', name: 'Mount plate', params: { width: 60, depth: 5, height: 60 }, position: [0, 2.5, 60] },
      { op: 'check_fit', ids: ['$1', '$2'] },
    ]]);
    const { store, events, assistant } = setup();
    await assistant.send('Add a NEMA 17 and a plate', events, new AbortController().signal);
    const out = JSON.parse(results[0]);
    const motor = out.steps[0];
    expect(store.doc.nodes[motor.id].name).toBe('NEMA 17 stepper, 48 mm');
    // shaft along -Y after turning +Z by 90° about X; body behind it toward +Y
    expect(motor.result.bbox.min[1]).toBeCloseTo(-24, 0);
    expect(motor.result.bbox.max[1]).toBeCloseTo(48, 0);
    expect(events.rows[0]).toMatch(/^add_component: Added NEMA 17 stepper/);
  });

  it('builds a battery-driven gear pair and runs it', async () => {
    const { results } = fakeClaude([[
      { op: 'add_component', component: 'dc-motor-130' },
      { op: 'create_part', shape: 'gear', name: 'Pinion', params: { module: 0.5, teeth: 20, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] },
      { op: 'create_part', shape: 'gear', name: 'Wheel', params: { module: 0.5, teeth: 40, thickness: 4 }, position: [15, 0, 6] },
      { op: 'add_component', component: 'battery', options: { type: '18650' }, position: [40, 0, -26.5] },
      { op: 'run_mechanism', drives: [{ id: '$1', power: '$4' }], loads: [{ id: '$3', torque_nm: 0.002 }] },
    ]]);
    const { events, assistant } = setup();
    await assistant.send('Make a gear drive on a battery', events, new AbortController().signal);
    const out = JSON.parse(results[0]);
    const run = out.steps[4].result;
    expect(run.motors[0]).toMatchObject({ status: 'running', power: '18650' });
    expect(run.motors[0].volts_at_motor).toBeGreaterThan(3.6);
    const [pinion, wheel] = run.turning_bodies;
    expect(wheel.speed_rpm / pinion.speed_rpm).toBeCloseTo(-0.5);
    expect(wheel.load_nm).toBe(0.002);
    expect(run.battery_packs[0]).toMatchObject({ name: '18650', nominal_v: 3.7 });
    expect(events.rows[4]).toMatch(/^run_mechanism: Ran the design: 1 of 1 motor turning/);
  });

  it('sets up and runs a stress test as one step', async () => {
    const { results } = fakeClaude([[...PLATE, {
      op: 'stress_test', body_id: '$4', fixed_faces: [{ side: '-z' }], loads: [{ side: '+z', force: [0, 0, -300] }], resolution: 'coarse',
    }]]);
    const { events, assistant } = setup();
    await assistant.send('Test it', events, new AbortController().signal);
    const out = JSON.parse(results[0]);
    const st = out.steps[4].result;
    expect(st.setup.fixed_faces).toHaveLength(1);
    expect(st.result.safety_factor).toBeGreaterThan(1);
  }, 60000);

  it('without page tools, asks for JSON and runs the steps afterwards', async () => {
    const { calls } = fakeClaude([[PLATE[0]]], { tools: false });
    const { store, events, assistant } = setup();
    await assistant.send('Make a plate', events, new AbortController().signal);
    expect(calls).toHaveLength(0); // the JSON path does not call sample() itself
    expect(events.text).toBe('Made it.');
    expect(store.doc.order).toHaveLength(1);
  });

  it('turns a refusal of access into a lasting "off" state', async () => {
    fakeClaude([], { error: { code: 'not_granted', message: 'no' } });
    const { events, assistant } = setup();
    await expect(assistant.send('Hi', events, new AbortController().signal)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(SampleAssistant.blocked).not.toBeNull();
    SampleAssistant.blocked = null;
  });

  it('treats Stop as a normal end', async () => {
    fakeClaude([], { error: { code: 'cancelled', message: 'stopped' } });
    const { events, assistant } = setup();
    await expect(assistant.send('Hi', events, new AbortController().signal)).resolves.toBeUndefined();
  });
});
