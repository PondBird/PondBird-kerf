/** The holes of a breadboard: where each is, and which are joined inside. */
import type { Vec2 } from '../core/types';
import { BREADBOARDS } from './parts-basic';
import { P, r2 } from './part-kit';

const ROW_Y: Record<string, number> = { a: -13.97, b: -11.43, c: -8.89, d: -6.35, e: -3.81, f: 3.81, g: 6.35, h: 8.89, i: 11.43, j: 13.97 };
const RAIL_Y: Record<string, number> = { 'b+': -20.32, 'b-': -22.86, 't-': 20.32, 't+': 22.86 };
export const RAILS = Object.keys(RAIL_Y);
export const BB_TOP = 8.5;

const spec = (size: string) => BREADBOARDS[size] ?? BREADBOARDS['Half (400 holes)'];
export const columns = (size: string) => spec(size).rows;
export const railHoles = (size: string) => (spec(size).rails ? (spec(size).rows >= 60 ? 50 : 25) : 0);
const railStart = (size: string) => { const n = railHoles(size); return Math.round((columns(size) - (n + n / 5 - 1)) / 2) + 1; };
const colX = (size: string, c: number) => r2((c - (columns(size) + 1) / 2) * P);

/** Middle of a hole, mm from the middle of the breadboard. Null when there is no such hole. */
export function holeAt(size: string, hole: string): Vec2 | null {
  const h = hole.trim().toLowerCase();
  let m = /^([a-j])(\d+)$/.exec(h);
  if (m) { const c = Number(m[2]); return c >= 1 && c <= columns(size) ? [colX(size, c), ROW_Y[m[1]]] : null; }
  m = /^([tb][+-])(\d+)$/.exec(h);
  if (m) { const k = Number(m[2]); return k >= 1 && k <= railHoles(size) ? [colX(size, railStart(size) + k - 1 + Math.floor((k - 1) / 5)), RAIL_Y[m[1]]] : null; }
  return null;
}

/** The strip of joined holes a hole is in: 'e12' → '12a' (a to e), 'g12' → '12f', 't+5' → 't+'. */
export function stripOf(size: string, hole: string): string | null {
  const h = hole.trim().toLowerCase();
  if (!holeAt(size, h)) return null;
  const m = /^([a-j])(\d+)$/.exec(h);
  return m ? `${m[2]}${m[1] <= 'e' ? 'a' : 'f'}` : h.slice(0, 2);
}

/** Every hole of a strip, nearest the middle first. */
export function holesOf(size: string, strip: string): string[] {
  const m = /^(\d+)([af])$/.exec(strip);
  if (m) return (m[2] === 'a' ? ['e', 'd', 'c', 'b', 'a'] : ['f', 'g', 'h', 'i', 'j']).map((r) => `${r}${m[1]}`);
  return Array.from({ length: railHoles(size) }, (_, i) => `${strip}${i + 1}`);
}

/** The hole nearest a point (from the middle of the breadboard), within `within` mm. */
export function nearestHole(size: string, at: Vec2, within = 1.3): string | null {
  const c = Math.round(at[0] / P + (columns(size) + 1) / 2);
  let best: string | null = null, bd = within;
  const look = (hole: string) => { const p = holeAt(size, hole); if (!p) return; const d = Math.hypot(p[0] - at[0], p[1] - at[1]); if (d < bd) { bd = d; best = hole; } };
  for (const r of Object.keys(ROW_Y)) look(`${r}${c}`);
  if (Math.abs(at[1]) > 17) for (const rail of RAILS) for (let k = 1; k <= railHoles(size); k++) look(`${rail}${k}`);
  return best;
}
export function allHoles(size: string): string[] {
  const out: string[] = [];
  for (let c = 1; c <= columns(size); c++) for (const r of Object.keys(ROW_Y)) out.push(`${r}${c}`);
  for (const rail of RAILS) for (let k = 1; k <= railHoles(size); k++) out.push(`${rail}${k}`);
  return out;
}
