import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { DesignAssistant } from '../src/ai/agent';
import { SampleAssistant } from '../src/ai/sample-agent';
import type { AgentEvents, ChatImage } from '../src/ai/types';
import type { ToolOutcome } from '../src/ai/tools';

// no canvas here: the sheet is a stand-in, so what is done with it can be followed
vi.mock('../src/ai/sides-sheet', () => ({ drawSheet: async () => 'data:image/jpeg;base64,c2hlZXQ=' }));

beforeAll(async () => { await initKernel(); });

const CUBE = { front: [{ part: 'body', rect: [-20, 0, 20, 40], seen: true }], right: [{ part: 'body', rect: [-20, 0, 20, 40] }], top: [{ part: 'body', rect: [-20, -20, 20, 20] }] };
const BUILD = { model: 'cube', parts: [{ ref: 'body', shape: 'box', from: [-20, -20, 0], to: [20, 20, 40] }] };
const picture = (): ChatImage => ({ blob: new Blob(['x'], { type: 'image/jpeg' }), mediaType: 'image/jpeg', base64: 'eA==', url: '', name: 'cube.jpg', width: 10, height: 10 });

function setup() {
  const store = new Store(), engine = new GeometryEngine(), done: Array<{ name: string; o: ToolOutcome }> = [];
  const events: AgentEvents = { onText() {}, onProgress() {}, onStep() {}, onToolStart() {}, onToolDone(_id, name, o) { done.push({ name, o }); } };
  const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: async () => null as any };
  return { store, events, done, ctx: ctx as any, stop: new AbortController().signal };
}

describe('drawn sides in the assistant inside Claude', () => {
  type Call = { input: { role: string; content: string }[]; images?: Blob[] };
  let calls: Call[] = [], steps: unknown[][] = [], results: string[] = [];
  const sample = Object.assign(async (input: Call['input'], o: any) => {
    calls.push({ input: [...input], images: o.images }); // the list goes on growing
    const list = steps[calls.length - 1];
    if (list) {
      try { results.push(String(await o.tools.find((t: any) => t.name === 'run_steps').execute({ steps: list }, { signal: new AbortController().signal }))); } catch (e) { results.push(`Error: ${(e as Error).message}`); }
    }
    o.onText?.({ text: 'Please check the sheet.', delta: 'Please check the sheet.' });
    return { text: 'Please check the sheet.', truncated: false, modelTierApplied: o.modelTier };
  }, { json: async () => ({}), limits: async () => ({ maxPromptBytes: 262144, tools: { maxCount: 8 }, images: { maxCount: 4 } }) });
  (globalThis as { window?: unknown }).window = { claude: { use: async (n: string) => (n === 'sample' ? sample : null) } };
  beforeEach(() => { calls = []; results = []; steps = []; });

  it('shows Claude its sheet, asks the user, and builds only after the answer', async () => {
    const { store, events, done, ctx, stop } = setup();
    const agent = new SampleAssistant(ctx, () => 'default'), img = picture();
    // it tries to build in the same breath as it draws
    steps = [[{ op: 'draw_sides', sides: CUBE }, { op: 'build_model', ...BUILD }]];
    await agent.send('Make this', events, stop, [img]);
    expect(results[0]).toContain('has not checked the sides');
    expect(store.doc.order).toHaveLength(0);
    const drew = done.find((d) => d.name === 'draw_sides')!.o;
    expect(drew.large).toBe(true);
    expect(drew.answers!.map((a) => a.label)).toEqual(['Build from these', 'Change something']);
    // the sheet comes back with the user's picture, and it is told to ask, not to build
    expect(calls).toHaveLength(2);
    expect(calls[1].images).toHaveLength(2);
    expect(calls[1].images![0]).toBe(img.blob);
    expect(calls[1].input.at(-1)!.content).toContain('ask the user to check the sheet');
    expect(calls[1].input.at(-1)!.content).toContain('- draw_sides: {"completes_picture":1');

    // the answer: Claude remembers nothing, so the pictures and the drawing go with it
    calls = []; results = [];
    steps = [[{ op: 'build_model', ...BUILD }]];
    await agent.send('The sides look right. Build it from them.', events, stop);
    expect(calls[0].images).toHaveLength(2);
    expect(calls[0].images![0]).toBe(img.blob);
    const said = calls[0].input.at(-1)!.content;
    expect(said).toContain('the user answers the sheet of sides you drew for picture 1');
    expect(said).toContain('body (measured, @front_body): x -20 to 20, z 0 to 40');
    expect(said).toContain('Build it from them.');
    expect(store.doc.order).toHaveLength(1);
    // built from a picture, so it is compared with it even though none came with this message
    expect(done.some((d) => d.name === 'compare_with_image')).toBe(true);

    // later the drawing is still known, without the pictures
    calls = []; steps = [];
    await agent.send('Make it blue', events, stop);
    expect(calls[0].images).toBeUndefined();
    expect(calls[0].input.at(-1)!.content).toContain('the sides you drew earlier for picture 1');
  });

  it('lets it correct the sheet a few times, then has it ask', async () => {
    const { events, ctx, stop } = setup();
    const again = [{ op: 'draw_sides', sides: { right: CUBE.right } }];
    steps = [[{ op: 'draw_sides', sides: CUBE }], again, again, again];
    await new SampleAssistant(ctx, () => 'default').send('Make this', events, stop, [picture()]);
    expect(calls[1].input.at(-1)!.content).toContain('correct it with one draw_sides step');
    expect(calls[3].input.at(-1)!.content).toContain('draw no more');
    // one sheet at a time, the newest
    expect(calls[2].images).toHaveLength(2);
  });

  it('forgets the drawing with a new conversation', async () => {
    const { events, ctx, stop } = setup();
    const agent = new SampleAssistant(ctx, () => 'default');
    steps = [[{ op: 'draw_sides', sides: CUBE }]];
    await agent.send('Make this', events, stop, [picture()]);
    agent.reset();
    calls = []; steps = [];
    await agent.send('Hello', events, stop);
    expect(calls[0].input.at(-1)!.content).not.toContain('sides you drew');
  });
});

describe('drawn sides in the assistant on the website', () => {
  it('sends the sheet back as a picture, and holds the build until the user writes', async () => {
    const { store, events, done, ctx, stop } = setup();
    const sent: any[] = [];
    const tool = (id: string, name: string, input: unknown) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', usage: {} });
    const text = (t: string) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: {} });
    const script: any[] = [tool('a', 'draw_sides', { sides: CUBE }), tool('b', 'build_model', BUILD), text('Please check.'), tool('c', 'build_model', BUILD), text('Built.')];
    const client = { beta: { messages: { stream(params: any) { sent.push(structuredClone(params.messages)); return { on() {}, finalMessage: async () => script.shift() ?? text('Done.') }; } } } };
    const agent = new DesignAssistant(ctx, () => ({ apiKey: 'test', model: 'claude-opus-5-5', effort: 'medium' }), () => client as any);
    await agent.send('Make this', events, stop, [picture()]);
    const back = sent[1].at(-1).content[0];
    expect(back.content.some((b: any) => b.type === 'image' && b.source.data === 'c2hlZXQ=')).toBe(true);
    expect(done.map((d) => [d.name, !!d.o.isError])).toEqual([['draw_sides', false], ['build_model', true]]);
    expect(store.doc.order).toHaveLength(0);
    await agent.send('Build it from these.', events, stop);
    expect(store.doc.order).toHaveLength(1);
  });
});
