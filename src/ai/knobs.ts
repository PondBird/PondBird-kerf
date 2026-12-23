/**
 * Which numbers of a build_model model can be tuned to a picture, and how each
 * is written back. What the model says on purpose is kept: a part centred on an
 * axis stays centred, a square one stays square, a number given as a named size
 * keeps that name, and the overall height the pictures were scaled by holds.
 */
import { evalWith } from '../core/expr';
import type { ModelProgram, PartSpec } from '../core/types';

export interface Knob { name: string; /** The top-level part it belongs to; none for a named size. */ part?: string; start: number; step: number; lo: number; hi: number; put: (p: ModelProgram, v: number) => void }

type Path = (string | number)[];
type Kind = 'size' | 'place' | 'angle' | 'share';
interface Slot { path: Path; written: number | string; start: number; kind: Kind }

const PLACES = new Set(['at', 'position', 'from', 'to', 'span', 'path', 'z']);
const TUNED = ['at', 'position', 'from', 'to', 'size', 'span', 'diameter', 'radius', 'width', 'depth', 'height', 'length', 'outer_diameter', 'inner_diameter', 'bottom_diameter', 'top_diameter', 'major_diameter', 'minor_diameter', 'path', 'items', 'sections', 'turn', 'rotation'];
/** Of a surface pattern, how large and how leaned its rows are: how many there are and where is said on purpose. */
const LAID: Record<string, Kind> = { row_size: 'share', row_tilt: 'angle' };
/** The numbers inside a list of forms (sculpt's items) or of cross-sections (a loft's). */
const INSIDE: Record<string, string[]> = { items: ['at', 'size', 'path', 'depth', 'round'], sections: ['z', 'width', 'height', 'depth', 'diameter', 'radius', 'size'] };

const nameOf = (path: Path) => path.map((k) => (typeof k === 'number' ? `[${k}]` : k)).join('.').replace(/\.\[/g, '[');
const same = (a: number, b: number) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a));
const two = (v: number) => Math.round(v * 100) / 100;

/** The part with this ref, at any depth, as the way to it: `lantern.roof`, or just `roof` when only one is called that. */
export function wayTo(parts: PartSpec[], ref: string): { top: PartSpec; path: Path; part: PartSpec } | null {
  const found: { top: PartSpec; path: Path; part: PartSpec; full: string }[] = [];
  const visit = (list: PartSpec[], top: PartSpec | null, path: Path, full: string) => list.forEach((p, i) => {
    const here = full ? `${full}.${p.ref}` : String(p.ref);
    if (p.ref !== undefined && (here === ref || p.ref === ref)) found.push({ top: top ?? p, path: top ? [...path, i] : [], part: p, full: here });
    if (Array.isArray(p.parts)) visit(p.parts as PartSpec[], top ?? p, [...(top ? [...path, i] : []), 'parts'], here);
  });
  visit(parts, null, [], '');
  return found.find((f) => f.full === ref) ?? (found.length === 1 ? found[0] : null);
}

/** Writes `x` where `was` stood: a number, or the same expression moved along. */
function written(was: number | string, start: number, x: number): number | string {
  if (typeof was === 'number') return two(x);
  const m = /^(.*\S)\s*([+-])\s*(\d+(?:\.\d+)?)$/.exec(was);
  const off = two((m ? (m[2] === '-' ? -1 : 1) * Number(m[3]) : 0) + x - start), body = m ? m[1] : was;
  return off === 0 ? body : `${body} ${off > 0 ? '+' : '-'} ${Math.abs(off)}`;
}

export interface KnobRoom {
  /** The whole design's largest side: how far places may move. */
  size: number;
  /** How much of itself a size may change by. */
  share: number;
  vars: Record<string, number>;
  /** The top of the whole design, which holds. */
  top?: number;
}

/** The numbers of one part's own place and size (not of the parts inside it), each as something to turn. */
export function knobsOf(part: PartSpec, top: string, way: Path, label: string, room: KnobRoom): Knob[] {
  const slots: Slot[] = [];
  const visit = (v: unknown, path: Path, kind: Kind) => {
    if (Array.isArray(v)) { v.forEach((x, i) => visit(x, [...path, i], kind)); return; }
    if (v && typeof v === 'object') {
      const list = INSIDE[String(path[0])] ?? [];
      for (const k of list) { const x = (v as Record<string, unknown>)[k]; if (x !== undefined) visit(x, [...path, k], PLACES.has(k) ? 'place' : 'size'); }
      return;
    }
    let start: number;
    if (typeof v === 'number') start = v;
    else if (typeof v === 'string') {
      // a named size alone is meant to be that size
      if (/^\s*[A-Za-z_]\w*\s*$/.test(v)) return;
      try { start = evalWith(v, room.vars); } catch { return; }
    } else return;
    // a place at exactly 0 is usually the middle on purpose
    if (!Number.isFinite(start) || (kind === 'place' && start === 0)) return;
    if (kind === 'place' && !way.length && room.top !== undefined && same(start, room.top) && path[path.length - 1] === 2) return;
    slots.push({ path, written: v as number | string, start, kind });
  };
  if (part.shape === 'surface_pattern') { for (const k of Object.keys(LAID)) if (part[k] !== undefined) visit(part[k], [k], LAID[k]); }
  else for (const k of TUNED) if (part[k] !== undefined) visit(part[k], [k], k === 'turn' || k === 'rotation' ? 'angle' : PLACES.has(k) ? 'place' : 'size');

  // numbers that belong together turn as one
  const at = (...path: Path) => slots.find((s) => s.path.length === path.length && s.path.every((k, i) => k === path[i]));
  const lead = new Map<Slot, Slot>();
  const tie = (a?: Slot, b?: Slot) => { if (a && b && a !== b) lead.set(b, lead.get(a) ?? a); };
  const middle = (a?: Slot, b?: Slot) => !!a && !!b && same(a.start, -b.start);
  const centred: Slot[] = [];
  const both = (a: Slot | undefined, b: Slot | undefined) => { if (!middle(a, b)) return false; tie(a, b); centred.push(a!); return true; };
  both(at('span', 0), at('span', 1));
  const sides = [0, 1, 2].map((i) => both(at('from', i), at('to', i)));
  const square = (a?: Slot, b?: Slot) => { if (a && b && same(Math.abs(a.start), Math.abs(b.start))) tie(a, b); };
  if (sides[0] && sides[1] && same(Math.abs(at('from', 0)!.start), Math.abs(at('from', 1)!.start))) { tie(at('from', 0), at('from', 1)); lead.set(at('to', 1)!, at('from', 0)!); }
  square(at('size', 0), at('size', 1));
  square(at('width'), at('depth'));
  (Array.isArray(part.sections) ? part.sections : []).forEach((_, i) => { square(at('sections', i, 'width'), at('sections', i, 'height')); square(at('sections', i, 'width'), at('sections', i, 'depth')); });

  return slots.filter((s) => !lead.has(s)).map((s) => {
    const group = [s, ...slots.filter((q) => lead.get(q) === s)];
    // half a size, not a place, when the two ends mirror each other
    const kind = centred.includes(s) ? 'size' : s.kind, start = centred.includes(s) ? Math.abs(s.start) : s.start;
    const reach = kind === 'angle' ? 25 : kind === 'place' ? 0.12 * room.size : kind === 'share' ? room.share * Math.abs(start) : Math.max(room.share * Math.abs(start), 0.01 * room.size);
    const lo = kind === 'size' || kind === 'share' ? Math.max(0.05 * Math.abs(start), start - reach) : start - reach;
    const put = (p: ModelProgram, x: number) => {
      let on: any = p.parts.find((q) => q.ref === top);
      for (const k of way) on = on[k];
      for (const q of group) {
        let into = on;
        for (const k of q.path.slice(0, -1)) into = into[k];
        into[q.path[q.path.length - 1]] = written(q.written, q.start, same(q.start, start) ? x : same(q.start, -start) ? -x : q.start + x - start);
      }
    };
    return { name: `${label}.${nameOf(s.path)}`, part: top, start, step: reach / 6, lo, hi: start + reach, put };
  });
}

/** Every part of a model with its ref, groups and what is in them alike. */
export function everyPart(parts: PartSpec[]): string[] {
  const out: string[] = [];
  const visit = (list: PartSpec[], full: string) => { for (const p of list) { if (p.ref === undefined) continue; const here = full ? `${full}.${p.ref}` : String(p.ref); out.push(here); if (Array.isArray(p.parts)) visit(p.parts as PartSpec[], here); } };
  visit(parts, '');
  return out;
}
