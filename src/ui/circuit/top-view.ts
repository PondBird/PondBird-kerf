/** A part's own colours from above, as a small picture for the parts list. */
import { optsOf, partDef, sizeOf } from '../../circuit/parts';

const memo = new Map<string, string>();
export function topView(type: string): string {
  const had = memo.get(type); if (had) return had;
  const part = { type, opts: {} }, def = partDef(type), [w, d] = sizeOf(part), top = (s: { at: number[]; s?: number[]; h?: number; ax?: string; d?: number }) => s.at[2] + (s.s ? s.s[2] ?? 0 : s.ax ? s.d! / 2 : s.h ?? 0);
  let x0 = -w / 2, y0 = -d / 2, x1 = w / 2, y1 = d / 2, body = '';
  if (type === 'breadboard') {
    body = `<rect x="${x0}" y="${y0}" width="${w}" height="${d}" rx="2" fill="#f1f2f0" stroke="#c4cad2" stroke-width=".8"/><path d="M${x0 + 4} -22.6H${x1 - 4}M${x0 + 4} 20H${x1 - 4}" stroke="#d8342a" stroke-width="1"/><path d="M${x0 + 4} -20H${x1 - 4}M${x0 + 4} 22.6H${x1 - 4}" stroke="#2b6fd6" stroke-width="1"/><path d="M${x0 + 4} -14H${x1 - 4}M${x0 + 4} -10H${x1 - 4}M${x0 + 4} -6H${x1 - 4}M${x0 + 4} 6H${x1 - 4}M${x0 + 4} 10H${x1 - 4}M${x0 + 4} 14H${x1 - 4}" stroke="#7d858e" stroke-width="1.6" stroke-dasharray="1.6 2.4"/>`;
  } else {
    const list = def.solids(optsOf(part)).filter((s) => s.k !== 't' && top(s) > 0.2).sort((a, b) => top(a) - top(b)), op = (o?: number) => (o ? ` opacity="${Math.max(0.55, o)}"` : '');
    for (const s of list) {
      const f = `fill="${s.c}"${op(s.o)}`; let b: [number, number, number, number];
      if (s.k === 'b') b = [s.at[0] - s.s![0] / 2, s.at[1] - s.s![1] / 2, s.at[0] + s.s![0] / 2, s.at[1] + s.s![1] / 2];
      else if (s.ax === 'x') b = [Math.min(s.at[0], s.at[0] + s.h!), s.at[1] - s.d! / 2, Math.max(s.at[0], s.at[0] + s.h!), s.at[1] + s.d! / 2];
      else if (s.ax === 'y') b = [s.at[0] - s.d! / 2, Math.min(s.at[1], s.at[1] + s.h!), s.at[0] + s.d! / 2, Math.max(s.at[1], s.at[1] + s.h!)];
      else { const r = Math.max(s.d!, s.d2 ?? 0) / 2; b = [s.at[0] - r, s.at[1] - r, s.at[0] + r, s.at[1] + r]; body += `<circle cx="${s.at[0]}" cy="${-s.at[1]}" r="${r}" ${f}/>`; }
      if (s.k === 'b' || s.ax) body += `<rect x="${b[0]}" y="${-b[3]}" width="${b[2] - b[0]}" height="${b[3] - b[1]}" ${f}/>`;
      x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
    }
    if (!list.length) body = type === 'gnd' ? '<path d="M0 -4V1M-5 1H5M-3 3.4H3M-1 5.8H1" stroke="#46566f" stroke-width="1" fill="none" stroke-linecap="round"/>' : '<path d="M-6 -3H3L6 0L3 3H-6Z" fill="none" stroke="#c0392b" stroke-width="1" stroke-linejoin="round"/>';
    if (!list.length) [x0, y0, x1, y1] = [-7, -7, 7, 7];
  }
  const m = Math.max(x1 - x0, y1 - y0) * 0.05, svg = `<svg viewBox="${x0 - m} ${-y1 - m} ${x1 - x0 + 2 * m} ${y1 - y0 + 2 * m}" aria-hidden="true">${body}</svg>`;
  memo.set(type, svg); return svg;
}
