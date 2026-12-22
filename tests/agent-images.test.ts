import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { DesignAssistant } from '../src/ai/agent';
import { fitScale } from '../src/ai/images';
import type { AgentEvents } from '../src/ai/types';

beforeAll(async () => {
  await initKernel();
});

describe('pictures for the assistant with an API key', () => {
  it('puts the pictures before the words in the user message', async () => {
    const sent: any[] = [];
    const client = {
      beta: {
        messages: {
          stream(params: any) {
            sent.push(structuredClone(params.messages));
            return {
              on() {},
              finalMessage: async () => ({
                content: [{ type: 'text', text: 'Built it.' }], stop_reason: 'end_turn',
                usage: { input_tokens: 1, output_tokens: 1 },
              }),
            };
          },
        },
      },
    };
    const store = new Store();
    const engine = new GeometryEngine();
    const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: async () => null as any };
    const agent = new DesignAssistant(ctx as any, () => ({ apiKey: 'test', model: 'claude-opus-5-5', effort: 'medium' }), () => client as any);
    const events: AgentEvents = { onText() {}, onProgress() {}, onStep() {}, onToolStart() {}, onToolDone() {} };
    const img = { blob: new Blob(['x']), mediaType: 'image/jpeg' as const, base64: 'eA==', url: '', name: 'lid.jpg', width: 10, height: 10 };
    expect(await agent.maxImages()).toBeGreaterThan(0);
    await agent.send('Make only the lid', events, new AbortController().signal, [img]);
    const content = sent[0][0].content;
    expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'eA==' } });
    // then its number, for the image tools, then the words
    expect(content[1].text).toMatch(/picture 1 \(lid\.jpg, 10×10 px\)/);
    expect(content[2]).toEqual({ type: 'text', text: 'Make only the lid' });
    // a second picture later in the conversation is picture 2
    await agent.send('And the base', events, new AbortController().signal, [{ ...img, name: 'base.jpg' }]);
    expect(sent[1][2].content[1].text).toMatch(/picture 2 \(base\.jpg/);
  });

  it('shrinks big pictures to the size Claude reads best', () => {
    const s = fitScale(4032, 3024);
    expect(4032 * s).toBeLessThanOrEqual(1568);
    expect(4032 * s * 3024 * s).toBeLessThanOrEqual(1_150_001);
    expect(fitScale(800, 600)).toBe(1);
  });
});
