/** The printed faces of breadboards and circuit boards, and the wires between parts, for every 3D view that shows them. */
import { CanvasTexture, Color, CubicBezierCurve3, SRGBColorSpace, Vector3 } from 'three';
import { allHoles, columns, holeAt, railHoles, RAILS } from '../../circuit/breadboard';
import { silkLines } from '../../circuit/gerber';
import { boardOutline } from '../../circuit/outline';
import { MASKS, padsOf } from '../../circuit/pcb';
import type { Circuit } from '../../circuit/types';
import type { Vec2 } from '../../core/types';

/** The top of a breadboard: its holes, rails, letters and numbers. */
export function breadboardFace(size: string, w: number, d: number): CanvasTexture {
  const k = Math.min(14, 2400 / w), canvas = document.createElement('canvas'), g = (canvas.width = w * k, canvas.height = d * k, canvas.getContext('2d')!);
  const X = (x: number) => (x + w / 2) * k, Y = (y: number) => (d / 2 - y) * k, n = columns(size);
  g.fillStyle = '#f4f5f3'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#d9dcd8'; g.fillRect(0, Y(1.6), canvas.width, 3.2 * k);
  if (railHoles(size)) for (const r of RAILS) { const [x0, y] = holeAt(size, `${r}1`)!, x1 = holeAt(size, `${r}${railHoles(size)}`)![0], out = r[0] === 't' ? 1 : -1; g.strokeStyle = r[1] === '+' ? '#d8342a' : '#2b6fd6'; g.lineWidth = 0.4 * k; g.beginPath(); const at = y + (r[1] === '+' ? 1 : -1) * out * (r[0] === 't' ? 1.5 : -1.5); g.moveTo(X(x0 - 2), Y(at)); g.lineTo(X(x1 + 2), Y(at)); g.stroke(); g.fillStyle = g.strokeStyle; g.font = `600 ${2.6 * k}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; for (const x of [x0 - 3.6, x1 + 3.6]) g.fillText(r[1] === '+' ? '+' : '−', X(x), Y(y)); }
  g.fillStyle = '#8b9196'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `500 ${1.5 * k}px system-ui`;
  for (let c = 1; c <= n; c++) if (c === 1 || c % 5 === 0) { const x = holeAt(size, `a${c}`)![0]; g.fillText(String(c), X(x), Y(16.3)); g.fillText(String(c), X(x), Y(-16.3)); }
  for (const r of 'abcdefghij') { const y = holeAt(size, `${r}1`)![1]; g.fillText(r, X(holeAt(size, 'a1')![0] - 2.6), Y(y)); g.fillText(r, X(holeAt(size, `a${n}`)![0] + 2.6), Y(y)); }
  for (const q of allHoles(size)) { const [x, y] = holeAt(size, q)!; g.fillStyle = '#c4c8c4'; g.fillRect(X(x - 0.75), Y(y + 0.75), 1.5 * k, 1.5 * k); g.fillStyle = '#23272b'; g.fillRect(X(x - 0.5), Y(y + 0.5), k, k); }
  const t = new CanvasTexture(canvas); t.colorSpace = SRGBColorSpace; t.anisotropy = 8; return t;
}

const shade = (hex: string, by: number) => { const c = new Color(hex); c.offsetHSL(0, 0, by); return `#${c.getHexString()}`; };
/** One face of a finished board: mask over the copper, gold pads, printed names. */
export function boardFace(c: Circuit, side: 'top' | 'bottom'): HTMLCanvasElement {
  const pcb = c.pcb!, { width: w, height: d } = pcb, k = Math.min(26, 2600 / Math.max(w, d)), canvas = document.createElement('canvas'), g = (canvas.width = Math.round(w * k), canvas.height = Math.round(d * k), canvas.getContext('2d')!), flip = side === 'bottom' ? -1 : 1;
  const X = (x: number) => (x * flip + w / 2) * k, Y = (y: number) => (d / 2 - y) * k, mask = MASKS[pcb.color] ?? MASKS.green, pale = pcb.color === 'white', copper = shade(mask, pale ? -0.06 : 0.055), ink = pale || pcb.color === 'yellow' ? '#15181c' : '#f3f5f2';
  const trace = (pts: Vec2[], width: number, close = false) => { g.lineWidth = width * k; g.lineCap = g.lineJoin = 'round'; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); if (close) g.closePath(); g.stroke(); }, disc = (at: Vec2, r: number) => { g.beginPath(); g.arc(X(at[0]), Y(at[1]), r * k, 0, Math.PI * 2); g.fill(); };
  const outline = (inset: number) => { g.beginPath(); boardOutline(pcb, inset, 10).forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.closePath(); g.fill(); };
  g.fillStyle = mask; outline(0);
  const pads = padsOf(c), gap = pcb.rules.clearance, pour = pcb.pour?.layers.includes(side) ? pcb.pour.net : null;
  if (pour) { g.fillStyle = copper; outline(0.5); g.strokeStyle = g.fillStyle = mask; for (const t of pcb.tracks) if (t.layer === side && t.net !== pour) trace(t.points, t.width + gap * 2); for (const p of pads) disc(p.at, p.d / 2 + gap); for (const v of pcb.vias) if (v.net !== pour) disc(v.at, v.d / 2 + gap); for (const q of pcb.holes) disc(q.at, q.d / 2 + 0.5); g.strokeStyle = copper; for (const p of pads) if (p.net === pour) for (const s of [[1, 0], [0, 1]]) { const r = p.d / 2 + gap + 0.2; trace([[p.at[0] - s[0] * r, p.at[1] - s[1] * r], [p.at[0] + s[0] * r, p.at[1] + s[1] * r]], 0.5); } }
  g.strokeStyle = g.fillStyle = copper; for (const t of pcb.tracks) if (t.layer === side) trace(t.points, t.width); for (const v of pcb.vias) disc(v.at, v.d / 2);
  if (side === 'top') { g.strokeStyle = ink; for (const s of silkLines(c)) for (const l of s.lines) if (l.length > 1) trace(l, s.width); }
  for (const p of pads) { g.fillStyle = '#d6b04c'; if (p.square) g.fillRect(X(p.at[0]) - (p.d / 2) * k, Y(p.at[1]) - (p.d / 2) * k, p.d * k, p.d * k); else disc(p.at, p.d / 2); g.fillStyle = '#2a2620'; disc(p.at, p.drill / 2); }
  g.fillStyle = '#2a2620'; for (const v of pcb.vias) disc(v.at, v.drill / 2);
  // the screw holes go right through
  g.globalCompositeOperation = 'destination-out'; for (const q of pcb.holes) disc(q.at, q.d / 2);
  return canvas;
}

/** The way a wire arches between two points; `i` keeps neighbours apart. */
export function wireCurve(a: Vector3, b: Vector3, i = 0): CubicBezierCurve3 {
  const d = a.distanceTo(b), up = Math.min(42, 7 + d * 0.3) + (i % 5) * 1.6, side = new Vector3(b.y - a.y, a.x - b.x, 0).normalize().multiplyScalar(((i % 3) - 1) * Math.min(6, d * 0.06));
  return new CubicBezierCurve3(a.clone(), a.clone().add(side).add(new Vector3((b.x - a.x) * 0.12, (b.y - a.y) * 0.12, up)), b.clone().add(side).add(new Vector3((a.x - b.x) * 0.12, (a.y - b.y) * 0.12, up)), b.clone());
}
