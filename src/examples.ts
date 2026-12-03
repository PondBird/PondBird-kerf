import { addPart, combine, createDoc, createPattern } from './core/doc';
import type { Doc } from './core/types';

/**
 * NEMA 17 stepper motor mount: a base plate with adjustment slots, an upright
 * with the motor pilot bore and screw pattern, and two gussets. The stress test
 * fixes the underside and pulls the motor face forward like a tensioned belt.
 */
export function exampleDoc(): Doc {
  const doc = createDoc('NEMA 17 motor mount');
  const material = 'aluminum_6061';
  const base = addPart(doc, { shape: 'box', name: 'Base plate', params: { width: 80, depth: 60, height: 6, corner_radius: 4 }, position: [0, 0, 3], material });
  const upright = addPart(doc, { shape: 'box', name: 'Upright', params: { width: 60, depth: 6, height: 60 }, position: [0, 27, 36], material });
  const gusset = (x: number, name: string) => addPart(doc, {
    shape: 'extrude', name, params: { points: [[0, 0], [22, 0], [0, 22]], height: 6 }, position: [x, 24, 6], rotation: [90, -90, 0], material,
  });
  const g1 = gusset(-27, 'Left gusset');
  const g2 = gusset(27, 'Right gusset');
  const body = combine(doc, 'union', base, [upright, g1, g2], 'Bracket');

  const bore = addPart(doc, { shape: 'cylinder', name: 'Pilot bore', params: { diameter: 23, height: 8 }, position: [0, 27, 36], rotation: [90, 0, 0] });
  const screw = addPart(doc, { shape: 'hole', name: 'M3 motor screw', params: { size: 'M3', fit: 'normal', depth: 8 }, position: [-15.5, 27, 20.5], rotation: [90, 0, 0] });
  const screws = createPattern(doc, [screw], { type: 'linear', count: 2, step: [31, 0, 0], count2: 2, step2: [0, 0, 31] }, undefined, 'Motor screw pattern');
  const slot = addPart(doc, { shape: 'slot', name: 'Mounting slot', params: { length: 16, width: 5.5, height: 8 }, position: [28, -12, 3], rotation: [0, 0, 90] });
  const slots = createPattern(doc, [slot], { type: 'mirror', plane: 'yz' }, [0, 0, 0], 'Mounting slots');
  combine(doc, 'subtract', body, [bore, screws, slots], 'Motor mount');

  const mount = doc.order[0];
  doc.sim = {
    body: mount,
    // body frame origin is at world z = 3, so the underside (world z = 0) is local z = -3
    fixed: [{ normal: [0, 0, -1], offset: 3 }],
    // the motor face of the upright at world y = 24
    loads: [{ face: { normal: [0, -1, 0], offset: -24 }, force: [0, -200, 0] }],
    resolution: 'medium',
  };
  return doc;
}
