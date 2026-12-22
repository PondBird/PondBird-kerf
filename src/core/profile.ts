/**
 * Cross-sections described in a few numbers (a circle, an ellipse, a rectangle
 * with or without rounded corners, a regular polygon) turned into outlines, for
 * lofts, sweeps and the assistant.
 */
import type { Vec2 } from './types';
import { cleanOutline } from './curves';

export type ProfileKind = 'circle' | 'ellipse' | 'rect' | 'polygon' | 'points';

export interface ProfileSpec {
  kind: ProfileKind;
  /** circle, polygon (across the corners) */
  diameter?: number;
  /** ellipse, rect: size along x */
  width?: number;
  /** ellipse, rect: size along y */
  height?: number;
  /** rect: rounded corners */
  corner_radius?: number;
  /** polygon */
  sides?: number;
  /** points: the outline as given */
  points?: Vec2[];
  /** moves the section's centre */
  offset?: Vec2;
}

const round = (v: number) => Math.round(v * 1e4) / 1e4;

function need(name: string, v: number | undefined, kind: string): number {
  if (typeof v !== 'number' || !(v > 0)) throw new Error(`A ${kind} section needs ${name} greater than 0`);
  return v;
}

/** The outline of a section, anticlockwise, centred on its offset. */
export function profileOutline(spec: ProfileSpec, segments = 48): Vec2[] {
  const [ox, oy] = spec.offset ?? [0, 0];
  let pts: Vec2[];
  switch (spec.kind) {
    case 'circle': {
      const r = need('diameter', spec.diameter, 'circle') / 2;
      pts = Array.from({ length: segments }, (_, i) => [r * Math.cos((2 * Math.PI * i) / segments), r * Math.sin((2 * Math.PI * i) / segments)]);
      break;
    }
    case 'ellipse': {
      const a = need('width', spec.width, 'ellipse') / 2, b = need('height', spec.height, 'ellipse') / 2;
      pts = Array.from({ length: segments }, (_, i) => [a * Math.cos((2 * Math.PI * i) / segments), b * Math.sin((2 * Math.PI * i) / segments)]);
      break;
    }
    case 'rect': {
      const w = need('width', spec.width, 'rect') / 2, hh = need('height', spec.height, 'rect') / 2;
      const r = Math.min(Math.max(0, spec.corner_radius ?? 0), w, hh);
      if (r <= 1e-6) { pts = [[-w, -hh], [w, -hh], [w, hh], [-w, hh]]; break; }
      pts = [];
      const per = 8;
      const corners: Array<[number, number, number]> = [[w - r, -hh + r, -90], [w - r, hh - r, 0], [-w + r, hh - r, 90], [-w + r, -hh + r, 180]];
      for (const [cx, cy, start] of corners) {
        for (let k = 0; k <= per; k++) {
          const a = ((start + (90 * k) / per) * Math.PI) / 180;
          pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      }
      break;
    }
    case 'polygon': {
      const r = need('diameter', spec.diameter, 'polygon') / 2;
      const n = Math.round(spec.sides ?? 6);
      if (n < 3 || n > 200) throw new Error('A polygon section needs 3 to 200 sides');
      // flat along the bottom, as a nut or a hexagon bar is drawn
      const turn = -Math.PI / 2 + Math.PI / n;
      pts = Array.from({ length: n }, (_, i) => [r * Math.cos(turn + (2 * Math.PI * i) / n), r * Math.sin(turn + (2 * Math.PI * i) / n)]);
      break;
    }
    case 'points': {
      if (!spec.points || spec.points.length < 3) throw new Error('A points section needs at least 3 [x, y] points');
      pts = spec.points.map((p) => [p[0], p[1]]);
      break;
    }
    default:
      throw new Error(`Unknown section kind "${(spec as { kind: string }).kind}"`);
  }
  return cleanOutline(pts.map(([x, y]) => [round(x + ox), round(y + oy)] as Vec2), true);
}
