import { beforeAll, describe, expect, it } from 'vitest';
import { docFile, docFrom, docFromFile, docText } from '../src/core/doc-text';
import { addPart, createDoc } from '../src/core/doc';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { pack, unpack } from '../src/designs';

beforeAll(async () => { await initKernel(); });

/** 14 × 12 scales on a body, as the assistant models a pineapple. */
async function scales() {
  const store = new Store(), engine = new GeometryEngine();
  const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) } as unknown as ToolContext;
  const out = await executeTool(ctx, 'build_model', { model: 'fruit', parts: [
    { ref: 'body', shape: 'cylinder', diameter: 140, height: 190 },
    { ref: 'eyes', shape: 'ellipsoid', size: [8, 20, 15], repeat: { i: 14, j: 12 }, at: ['70*cos(i*360/14)', '70*sin(i*360/14)', '12+j*15'], turn: [0, 0, 'i*360/14'] },
  ] });
  expect(out.isError).toBeFalsy();
  return store.doc;
}

describe('designs as text', () => {
  it('writes a shape used many times once, so the design still fits a Claude account', async () => {
    const doc = await scales(), plain = JSON.stringify(doc);
    expect(plain.length).toBeGreaterThan(1_000_000);
    const text = docText(doc);
    expect(text.length).toBeLessThan(0.1 * plain.length);
    expect((await pack(text)).length).toBeLessThan(100 * 1024);
    expect(JSON.stringify(docFrom(await unpack(await pack(text))))).toBe(plain);
  }, 30000);

  it('gives each part its own copy back', async () => {
    const back = docFrom(docText(await scales()))!;
    const [a, b] = Object.values(back.nodes).filter((n) => n.name.startsWith('eyes') || /eyes/i.test(n.name)) as unknown as { params: { profiles: unknown[] } }[];
    expect(a.params.profiles).toEqual(b.params.profiles);
    expect(a.params.profiles).not.toBe(b.params.profiles);
  }, 30000);

  it('keeps small designs plain, and reads files of both kinds', async () => {
    const doc = createDoc();
    addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 10 } } as never);
    expect(docText(doc)).toBe(JSON.stringify(doc));
    expect(docFromFile(docFile(doc))).toEqual(doc);
    expect(docFromFile(JSON.stringify(doc))).toEqual(doc);
    const big = await scales();
    expect(JSON.stringify(docFromFile(docFile(big)))).toBe(JSON.stringify(big));
    for (const bad of ['', 'null', '{}', '[1]', '{"format":"kerf"}', '{"shared":[],"packed":{}}']) expect(docFromFile(bad)).toBeNull();
  }, 30000);
});
