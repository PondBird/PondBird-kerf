import type { Vec2 } from '../core/types';
import type { Pcb } from './types';

/** The board's edge, anticlockwise, with its rounded corners. */
export function boardOutline(p: Pick<Pcb, 'width' | 'height' | 'corner'>, inset = 0, steps = 8): Vec2[] {
  const w = p.width / 2 - inset, h = p.height / 2 - inset, r = Math.max(0, Math.min(p.corner - inset, w, h)), out: Vec2[] = [];
  for (const [cx, cy, a] of [[w - r, h - r, 0], [-w + r, h - r, 90], [-w + r, -h + r, 180], [w - r, -h + r, 270]] as const) {
    if (r < 0.01) { out.push([cx, cy]); continue; }
    for (let i = 0; i <= steps; i++) { const t = ((a + (90 * i) / steps) * Math.PI) / 180; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  }
  return out;
}
