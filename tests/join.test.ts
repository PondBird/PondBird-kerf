import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, combine, getNode } from '../src/core/doc';
import { combineBodies, combinable, pieceCount } from '../src/core/join';

beforeAll(async () => { await initKernel(); });

const plate = (doc: ReturnType<typeof createDoc>, name: string, x: number, w = 40) =>
  addPart(doc, { shape: 'box', name, params: { width: w, depth: 30, height: 4 }, position: [x, 0, 2] });

describe('joining bodies', () => {
  it('joins two plates that touch side by side into one solid', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const a = plate(doc, 'Shelf', 0), b = plate(doc, 'Shelf end', 40);
    const r = combineBodies(doc, engine, 'union', [a, b]);
    expect(r.warning).toBeUndefined();
    expect(r.message).toMatch(/^Joined Shelf and Shelf end into/);
    expect(pieceCount(engine, doc, r.id)).toBe(1);
    expect(engine.localSolid(doc, r.id)!.volume()).toBeCloseTo(80 * 30 * 4, 0);
    engine.dispose();
  });

  it('closes a hair-wide gap before joining', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const a = plate(doc, 'Shelf', 0), b = plate(doc, 'Shelf end', 40.2);
    const r = combineBodies(doc, engine, 'union', [a, b]);
    expect(r.message).toMatch(/Shelf end was 0\.2 mm from Shelf, so it was moved to touch it/);
    expect(r.warning).toBeUndefined();
    expect(pieceCount(engine, doc, r.id)).toBe(1);
    expect(getNode(doc, b).position[0]).toBeCloseTo(40 - getNode(doc, r.id).position[0], 6);
    engine.dispose();
  });

  it('says so when the bodies are far apart', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const a = plate(doc, 'Shelf', 0), b = plate(doc, 'Shelf end', 45);
    const r = combineBodies(doc, engine, 'union', [a, b]);
    expect(r.warning).toMatch(/Shelf and Shelf end do not touch, so .* is 2 separate pieces/);
    engine.dispose();
  });

  it('joins a body inside another body with a separate one, as whole bodies', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // a bracket: an upright joined to a top plate; the shelf is picked with the top plate inside it
    const upright = addPart(doc, { shape: 'box', name: 'Upright', params: { width: 4, depth: 30, height: 60 }, position: [58, 0, -30] });
    const top = plate(doc, 'Bracket top', 50, 20);
    const bracket = combine(doc, 'union', upright, [top], 'Bracket');
    const shelf = plate(doc, 'Shelf', 20);
    expect(combinable(doc, [top, shelf])).toEqual([bracket, shelf]);
    const r = combineBodies(doc, engine, 'union', [top, shelf]);
    expect(r.message).toMatch(/whole bodies were used: Bracket and Shelf/);
    expect(pieceCount(engine, doc, r.id)).toBe(1);
    expect(doc.order).toEqual([r.id]);
    // a part and the body it is already inside
    expect(() => combineBodies(doc, engine, 'union', [top, r.id])).toThrow(/already parts of one body/);
    engine.dispose();
  });

  it('warns when a cutter misses the body', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const a = plate(doc, 'Plate', 0);
    const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 5, height: 10 }, position: [100, 0, 2] });
    const r = combineBodies(doc, engine, 'subtract', [a, pin]);
    expect(r.warning).toMatch(/Pin does not reach Plate, so it cuts nothing away/);
    engine.dispose();
  });
});
