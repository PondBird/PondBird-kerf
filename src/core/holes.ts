import type { HoleFit, HoleHead } from './types';

// Metric hole data.
// Clearance: ISO 273 fine / medium / coarse series.
// Tap drill: ISO coarse thread.
// Counterbore: typical for ISO 4762 socket head cap screws.
// Countersink: 90° for ISO 10642 countersunk screws (head diameter).
export interface HoleSpec {
  size: string;
  close: number;
  normal: number;
  loose: number;
  tap: number;
  cboreDiameter: number;
  cboreDepth: number;
  csinkDiameter: number;
}

export const HOLE_TABLE: HoleSpec[] = [
  { size: 'M1.6', close: 1.7, normal: 1.8, loose: 2, tap: 1.25, cboreDiameter: 3.5, cboreDepth: 1.9, csinkDiameter: 3.4 },
  { size: 'M2', close: 2.2, normal: 2.4, loose: 2.6, tap: 1.6, cboreDiameter: 4.4, cboreDepth: 2.3, csinkDiameter: 4.4 },
  { size: 'M2.5', close: 2.7, normal: 2.9, loose: 3.1, tap: 2.05, cboreDiameter: 5.5, cboreDepth: 2.8, csinkDiameter: 5.5 },
  { size: 'M3', close: 3.2, normal: 3.4, loose: 3.6, tap: 2.5, cboreDiameter: 6.5, cboreDepth: 3.3, csinkDiameter: 6.72 },
  { size: 'M4', close: 4.3, normal: 4.5, loose: 4.8, tap: 3.3, cboreDiameter: 8, cboreDepth: 4.4, csinkDiameter: 8.96 },
  { size: 'M5', close: 5.3, normal: 5.5, loose: 5.8, tap: 4.2, cboreDiameter: 9.5, cboreDepth: 5.4, csinkDiameter: 11.2 },
  { size: 'M6', close: 6.4, normal: 6.6, loose: 7, tap: 5, cboreDiameter: 11, cboreDepth: 6.5, csinkDiameter: 13.44 },
  { size: 'M8', close: 8.4, normal: 9, loose: 10, tap: 6.8, cboreDiameter: 14, cboreDepth: 8.6, csinkDiameter: 17.92 },
  { size: 'M10', close: 10.5, normal: 11, loose: 12, tap: 8.5, cboreDiameter: 17.5, cboreDepth: 10.8, csinkDiameter: 22.4 },
  { size: 'M12', close: 13, normal: 13.5, loose: 14.5, tap: 10.2, cboreDiameter: 20, cboreDepth: 13, csinkDiameter: 26.88 },
  { size: 'M16', close: 17, normal: 17.5, loose: 18.5, tap: 14, cboreDiameter: 26, cboreDepth: 17.5, csinkDiameter: 33.6 },
  { size: 'M20', close: 21, normal: 22, loose: 24, tap: 17.5, cboreDiameter: 33, cboreDepth: 21.5, csinkDiameter: 40.32 },
  { size: 'M24', close: 25, normal: 26, loose: 28, tap: 21, cboreDiameter: 40, cboreDepth: 25.5, csinkDiameter: 48 },
];

/** A plain hole of any diameter, for pins, shafts, cables and anything that is not a metric screw. */
export const CUSTOM_HOLE = 'CUSTOM';
export const HOLE_SIZES = [...HOLE_TABLE.map((h) => h.size), CUSTOM_HOLE];

export function holeSpec(size: string | undefined): HoleSpec | undefined {
  const s = (size ?? '').trim().toUpperCase();
  return HOLE_TABLE.find((h) => h.size === s);
}

export interface HoleGeometry {
  diameter: number;
  headDiameter: number;
  headDepth: number;
  head: HoleHead;
}

export function holeGeometry(size: string | undefined, fit: HoleFit = 'normal', head: HoleHead = 'none', customDiameter?: number): HoleGeometry {
  if ((size ?? '').trim().toUpperCase() === CUSTOM_HOLE) {
    const d = customDiameter ?? 0;
    if (!(d > 0)) throw new Error('A custom hole needs a diameter greater than 0.');
    if (head !== 'none') throw new Error('Custom holes are plain. Choose a screw size (M3, M4…) for a counterbore or countersink.');
    return { diameter: d, headDiameter: d, headDepth: 0, head: 'none' };
  }
  const spec = holeSpec(size);
  if (!spec) throw new Error(`Unknown hole size "${size}". Use one of ${HOLE_SIZES.join(', ')}.`);
  const diameter = spec[fit];
  if (fit === 'tap' && head !== 'none') {
    throw new Error('Tapped holes cannot have a counterbore or countersink.');
  }
  if (head === 'counterbore') return { diameter, headDiameter: spec.cboreDiameter, headDepth: spec.cboreDepth, head };
  if (head === 'countersink') {
    // 90° countersink: depth equals the radial step.
    return { diameter, headDiameter: spec.csinkDiameter, headDepth: (spec.csinkDiameter - diameter) / 2, head };
  }
  return { diameter, headDiameter: diameter, headDepth: 0, head };
}
