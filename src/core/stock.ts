/**
 * Metal parts that are cut from bought tube, bar, section and sheet, bent,
 * drilled and welded, as frames, brackets and rods are, rather than milled
 * from a block: what they are made of and how much work they are.
 */
import type { Doc, DocNode } from './types';
import { descendants } from './doc';
import { getMaterial } from './materials';
import { pathLength } from './curves';
import { sheetOf } from './bends';

export interface StockPiece { kind: 'tube' | 'bar' | 'section' | 'plate' | 'block'; /** Longest side, mm. */ long: number; /** Diameter or thickness, mm. */ thick: number; bends: number }
export interface Fabricated { pieces: StockPiece[]; holes: number }

/** The pieces of stock a body is made from, or null when some of it has to be milled, turned or cast. */
export function stockOf(doc: Doc, id: string): Fabricated | null {
  const n: DocNode | undefined = doc.nodes[id];
  if (!n) return null;
  if (n.kind === 'pattern') {
    const all = n.children.map((c) => stockOf(doc, c));
    if (!all.length || all.some((x) => !x)) return null;
    const p = n.pattern as unknown as { count?: number; type?: string }, times = Math.max(1, Math.min(200, p.count ?? 2));
    return { pieces: Array.from({ length: times }, () => all.flatMap((x) => x!.pieces)).flat(), holes: times * all.reduce((s, x) => s + x!.holes, 0) };
  }
  if (n.kind === 'combine') {
    if (n.op === 'intersect') return null;
    const kept = (n.op === 'subtract' ? n.children.slice(0, 1) : n.children).map((c) => stockOf(doc, c));
    if (!kept.length || kept.some((x) => !x)) return null;
    const cuts = n.op === 'subtract' ? n.children.slice(1).flatMap((c) => [c, ...descendants(doc, c)]).filter((c) => doc.nodes[c]?.kind === 'part').length : 0;
    return { pieces: kept.flatMap((x) => x!.pieces), holes: cuts + kept.reduce((s, x) => s + x!.holes, 0) };
  }
  const p = n.params, one = (kind: StockPiece['kind'], long: number, thick: number, bends = 0): Fabricated => ({ pieces: [{ kind, long, thick, bends }], holes: 0 });
  switch (n.shape) {
    case 'pipe': {
      const path = p.path ?? [], hollow = (p.wall ?? 0) > 0 && 2 * p.wall! < (p.diameter ?? 10);
      return one(hollow ? 'tube' : 'bar', pathLength(path), p.diameter ?? 10, Math.max(0, path.length - 2));
    }
    case 'tube': return one('tube', p.height ?? 10, p.outer_diameter ?? 10);
    case 'cylinder': case 'polygon': {
      const d = p.diameter ?? 10, h = p.height ?? 10;
      return h < 0.4 * d ? one('plate', d, h) : one('bar', h, d);
    }
    case 'section': return one('section', p.length ?? 100, Math.max(p.width ?? 0, p.height ?? 0));
    case 'box': {
      const [c, b, a] = [p.width ?? 10, p.depth ?? 10, p.height ?? 10].sort((x, y) => x - y);
      return one(c <= 12 && b > 2 * c ? 'plate' : 'block', a, c);
    }
    case 'extrude': case 'slot': {
      const t = p.height ?? 10, flat = n.shape === 'slot' ? [[0, 0], [p.length ?? 10, p.width ?? 10]] : p.points ?? [];
      const across = [0, 1].map((k) => Math.max(...flat.map((q) => q[k])) - Math.min(...flat.map((q) => q[k])));
      return t <= 12 && Math.max(...across) > 2 * t ? one('plate', Math.max(...across), t) : null;
    }
    case 'sheet': {
      const s = sheetOf(p);
      return one('plate', Math.max(s.flat, p.width ?? 0), p.thickness ?? 1, s.bends.length);
    }
    default: return null;
  }
}

/** Whether a body is a cable or cord, bought by the metre: thin, solid, long and of plastic. */
export function isCable(n: DocNode | undefined): boolean {
  if (n?.kind !== 'part' || (n.shape !== 'pipe' && n.shape !== 'sweep') || n.route || (n.params.wall ?? 0) > 0) return false;
  const d = n.params.diameter ?? 10;
  return d <= 8 && getMaterial(n.material).group === 'Plastic' && pathLength(n.params.path ?? []) > 20 * d;
}

/** Whether a metal body would be cut from stock, bent and welded unless someone says otherwise: frames, tubes with bends, long rods with ends, sheets too big for a mill. */
export function isFabricated(doc: Doc, id: string): boolean {
  const n = doc.nodes[id];
  if (!n || getMaterial(n.material).group !== 'Metal') return false;
  const s = stockOf(doc, id);
  if (!s) return false;
  if (s.pieces.some((p) => p.bends > 0 || (p.kind !== 'plate' && p.kind !== 'block' && p.long > 400))) return true;
  if (s.pieces.length > 1 && s.pieces.some((p) => p.kind === 'tube' || p.kind === 'section' || (p.kind === 'bar' && p.long > 8 * p.thick))) return true;
  // steel plates and bars joined into a bracket are welded; one drawn in aluminium may as well be milled
  if (s.pieces.length > 1 && /steel/.test(n.material)) return true;
  // steel plate is cut to shape with a laser or plasma torch; so is any sheet too long for a mill
  return s.pieces.length === 1 && s.pieces[0].kind === 'plate' && (/steel/.test(n.material) || (s.pieces[0].thick <= 6 && s.pieces[0].long >= 400));
}

/** What it is made of, in a few words: "bent tube and plate". */
export function sayStock(s: Fabricated): string {
  const kinds = [...new Set(s.pieces.map((p) => (p.kind === 'block' ? 'bar' : p.kind === 'plate' && p.thick <= 6 ? 'sheet' : p.kind)))];
  const bent = s.pieces.some((p) => p.bends) ? 'bent ' : '';
  return bent + (kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : kinds[0]);
}
