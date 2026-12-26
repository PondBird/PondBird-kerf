/**
 * The schematic: which lines are drawn for the connections, the ways they go
 * round the parts, and a tidy arrangement of the parts themselves. Grounds and
 * supplies are drawn as symbols at each pin, as schematics usually are.
 */
import type { Vec2 } from '../core/types';
import { netsOf, type Net, type Nets } from './model';
import { optsOf, partDef, valueOf } from './parts';
import { bodyBox, flips, pinSpots, symbolArt, symbolGeo, type SymbolPin } from './symbols';
import type { Circuit, CircuitPart, Turn } from './types';

export interface SchematicLine { net: string; points: Vec2[]; /** The wire it is; none for what a breadboard joins. */ wire?: string }
export interface PowerMark { net: string; kind: 'ground' | 'power' | 'name'; at: Vec2; dir: Vec2; part: string; pin: string; /** What is written on it. */ text: string }
export interface Drawing { lines: SchematicLine[]; dots: { net: string; at: Vec2 }[]; marks: PowerMark[]; nets: Nets }

const drawn = (p: CircuitPart) => p.type !== 'breadboard';
const isName = (p: CircuitPart) => p.type === 'gnd' || p.type === 'net';
interface Spot extends SymbolPin { part: string }
const key = (part: string, pin: string) => `${part}.${pin}`;

/** The pins of each net, and the pairs of them a wire was drawn between. */
function joins(c: Circuit, nets: Nets): { net: Net; spots: Spot[]; direct: [Spot, Spot, string][] }[] {
  const at = new Map<string, Spot>();
  for (const p of c.parts) if (drawn(p)) for (const s of pinSpots(p)) at.set(key(p.ref, s.id), { ...s, part: p.ref });
  return nets.list.map((net) => {
    const spots = net.pins.map((e) => at.get(key(e.part, e.pin))).filter((s): s is Spot => !!s), on = new Set(spots);
    const direct = c.wires.map((w): [Spot | undefined, Spot | undefined, string] => [at.get(key(w.a.part, w.a.pin)), at.get(key(w.b.part, w.b.pin)), w.id]).filter((w): w is [Spot, Spot, string] => !!w[0] && !!w[1] && on.has(w[0]) && on.has(w[1]));
    return { net, spots, direct };
  });
}
/** Whether a net is drawn as symbols at its pins instead of lines between them. */
const asMarks = (net: Net) => net.kind !== 'signal' && net.pins.length > 1;

/** Finds ways for the wires on the squares of the drawing: round the parts, with few corners, and never along another net's wire. */
export function drawing(c: Circuit, nets: Nets = netsOf(c), opts: { rough?: boolean; named?: Set<string>; pass?: number } = {}): Drawing {
  const boards = c.parts.filter((p) => partDef(p.type).runs), only = boards.length === 1 ? `${boards[0].ref}_` : '\n', label = (n: string) => (n.startsWith(only) ? n.slice(only.length) : n).replace(/_/g, ' ');
  if (!c.parts.some(drawn)) return { lines: [], dots: [], marks: [], nets };
  const out: Drawing = { lines: [], dots: [], marks: [], nets }, work: { net: string; spots: Spot[]; edges: [Spot, Spot, string?][] }[] = [];
  for (const { net, spots, direct } of joins(c, nets)) {
    const real = spots.filter((s) => !isName(c.parts.find((p) => p.ref === s.part)!)), labels = spots.filter((s) => !real.includes(s));
    if (asMarks(net)) {
      const named = new Set(direct.filter(([a, b]) => labels.includes(a) !== labels.includes(b)).flatMap(([a, b]) => [a, b]));
      for (const s of real) if (net.pins.length > 1 && !named.has(s)) out.marks.push({ net: net.name, kind: net.kind as 'ground' | 'power', at: s.at, dir: s.dir, part: s.part, pin: s.id, text: label(net.name) });
      const edges = direct.filter(([a, b]) => labels.includes(a) || labels.includes(b)); if (edges.length) work.push({ net: net.name, spots, edges });
      continue;
    }
    if (spots.length < 2) continue;
    // the wires as drawn, then the shortest joins for what a breadboard connects
    const up = new Map(spots.map((s) => [s, s])), find = (s: Spot): Spot => { let r = s; while (up.get(r) !== r) r = up.get(r)!; return r; }, edges: [Spot, Spot, string?][] = [];
    const tie = (a: Spot, b: Spot) => { const x = find(a), y = find(b); if (x === y) return false; up.set(x, y); return true; };
    for (const p of c.parts) if (drawn(p)) { const mine = spots.filter((s) => s.part === p.ref); for (const s of mine.slice(1)) if (/\.\d+$|^[12]B$|^COM2$/.test(s.id)) tie(mine[0], s); }
    for (const [a, b, id] of direct) if (tie(a, b)) edges.push([a, b, id]);
    const named = labels.filter(() => net.name); for (const s of named.slice(1)) tie(named[0], s);
    for (;;) { let best: [Spot, Spot] | null = null, d = 1e9; for (const a of spots) for (const b of spots) if (find(a) !== find(b)) { const k = Math.abs(a.at[0] - b.at[0]) + Math.abs(a.at[1] - b.at[1]); if (k < d) { d = k; best = [a, b]; } } if (!best) break; tie(...best); edges.push(best); }
    if (opts.named?.has(net.name)) { for (const s of real) out.marks.push({ net: net.name, kind: 'name', at: s.at, dir: s.dir, part: s.part, pin: s.id, text: label(net.name) }); continue; }
    if (edges.length) work.push({ net: net.name, spots, edges });
  }
  const failed = new Set<string>(), reach = (e: [Spot, Spot, string?]) => Math.abs(e[0].at[0] - e[1].at[0]) + Math.abs(e[0].at[1] - e[1].at[1]);
  if (opts.rough) { for (const w of work) for (const [a, b, wire] of w.edges) { const m = (a.at[0] + b.at[0]) / 2; out.lines.push({ net: w.net, wire, points: a.dir[0] ? [a.at, [m, a.at[1]], [m, b.at[1]], b.at] : [a.at, [a.at[0], b.at[1]], b.at] }); } return out; }
  // ---- the squares
  const parts = c.parts.filter(drawn), boxes = parts.map((p) => bodyBox(p));
  let [x0, y0, x1, y1] = [1e9, 1e9, -1e9, -1e9]; for (const b of boxes) { x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
  x0 = Math.floor(x0) - 7; y0 = Math.floor(y0) - 7; const nx = Math.min(600, Math.ceil(x1) + 8 - x0), ny = Math.min(600, Math.ceil(y1) + 8 - y0), N = nx * ny; if (!(N > 0)) return out;
  const cell = (p: Vec2) => Math.round(p[0] - x0) + Math.round(p[1] - y0) * nx, xy = (i: number): Vec2 => [(i % nx) + x0, Math.floor(i / nx) + y0];
  const wall = new Uint8Array(N), pinOf = new Map<number, string>(), across = new Array<string | undefined>(N), upward = new Array<string | undefined>(N), tight = new Uint8Array(N);
  boxes.forEach((b, k) => { const box = symbolGeo(parts[k]).kind === 'box'; for (let y = Math.max(0, Math.ceil(b[1] - y0)); y <= Math.min(ny - 1, Math.floor(b[3] - y0)); y++) for (let x = Math.max(0, Math.ceil(b[0] - x0)); x <= Math.min(nx - 1, Math.floor(b[2] - x0)); x++) wall[y * nx + x] = 1; if (box) for (let x = Math.ceil(b[0]); x <= b[2]; x++) { const q = cell([x, Math.ceil(b[3])]); if (q >= 0 && q < N) tight[q] = 1; } });
  for (const p of parts) for (const s of pinSpots(p)) { const net = nets.of.get(key(p.ref, s.id)); pinOf.set(cell(s.at), net?.name || `${p.ref}.${s.id}`); }
  for (const m of out.marks) for (let k = 0; k <= markReach(m); k++) { const q = cell([m.at[0] + m.dir[0] * k, m.at[1] + m.dir[1] * k]); if (!pinOf.has(q) || !k) pinOf.set(q, m.net); }
  // the square in front of a pin is kept clear for its own wire, and writing is kept readable
  const front = new Map<number, string>(); for (const w of work) for (const s of w.spots) front.set(cell([s.at[0] + s.dir[0], s.at[1] + s.dir[1]]), w.net);
  parts.forEach((p, k) => { if (symbolGeo(p).kind === 'box' || isName(p)) return; const b = boxes[k], put = (x: number, y: number) => { const q = cell([x, y]); if (q >= 0 && q < N) tight[q] = 1; }; if (besides(p)) for (let x = 1; x < 5; x++) { put(Math.floor(b[2]) + x, p.at[1]); put(Math.floor(b[2]) + x, p.at[1] - 1); } else for (let x = Math.ceil(b[0]) - 1; x <= b[2] + 1; x++) { put(x, Math.ceil(b[3])); put(x, Math.floor(b[1])); } });
  const cost = new Float32Array(N * 4), from = new Int32Array(N * 4), done = new Int32Array(N * 4), D = [1, nx, -1, -nx]; let stamp = 0;
  const heap: [number, number][] = [], push = (k: number, v: number) => { let i = heap.length; heap.push([k, v]); while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= k) break; heap[i] = heap[p]; i = p; } heap[i] = [k, v]; }, pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { let i = 0; for (;;) { let q = i * 2 + 1; if (q >= heap.length) break; if (q + 1 < heap.length && heap[q + 1][0] < heap[q][0]) q++; if (heap[q][0] >= last[0]) break; heap[i] = heap[q]; i = q; } heap[i] = last; } return top[1]; };
  const dirOf = (d: Vec2) => (d[0] > 0 ? 0 : d[1] > 0 ? 1 : d[0] < 0 ? 2 : 3);
  const all = work.flatMap((w) => w.edges.map((e) => ({ w, e }))).sort((a, b) => reach(a.e) - reach(b.e));
  for (const { w, e: [a, b, wire] } of all) {
    stamp++; heap.length = 0; const goal = cell(b.at), [gx, gy] = [goal % nx, Math.floor(goal / nx)], far = (i: number) => Math.abs((i % nx) - gx) + Math.abs(Math.floor(i / nx) - gy), into = (dirOf(b.dir) + 2) % 4;
    const s0 = cell(a.at) * 4 + dirOf(a.dir); cost[s0] = 0; from[s0] = -1; done[s0] = -stamp; push(far(s0 >> 2), s0); let end = -1, steps = 0;
    while (heap.length && steps++ < 160_000) {
      const s = pop(), i = s >> 2, d = s & 3; if (done[s] === stamp) continue; done[s] = stamp; if (i === goal) { end = s; break; }
      for (let q = 0; q < 4; q++) {
        if (q === (d + 2) % 4) continue; const j = i + D[q], x = i % nx; if (j < 0 || j >= N || (q === 0 && x === nx - 1) || (q === 2 && x === 0)) continue;
        if (i === s0 >> 2 && q !== d) continue; if (wall[j] && j !== goal) continue; const pin = pinOf.get(j); if (pin !== undefined && j !== goal && pin !== w.net) continue;
        const flat = q === 0 || q === 2, along = flat ? across : upward, over = flat ? upward : across; let k = 1 + (q === d ? 0 : 2.2) + (tight[j] ? 1.5 : 0) + ((front.get(j) ?? w.net) !== w.net ? 14 : 0);
        if (j === goal && q !== into) k += 3;
        const foe = (n: string | undefined) => n !== undefined && n !== w.net;
        if (foe(along[j]) || (foe(along[i]) && i !== s0 >> 2)) k += 60; else if (along[j] === w.net) k -= 0.55; if (foe(over[j])) k += 2.5; if (q !== d && foe(over[i])) k += 60;
        const t = j * 4 + q, sum = cost[s] + k; if (done[t] === stamp || (done[t] === -stamp && cost[t] <= sum)) continue; cost[t] = sum; from[t] = s; done[t] = -stamp; push(sum + far(j) * 0.45, t);
      }
    }
    const path: number[] = []; for (let s = end; s >= 0; s = from[s]) path.push(s >> 2); path.reverse();
    // no clean way through: both ends carry the net's name instead
    const shared = path.some((p, k) => k && (Math.abs(path[k - 1] - p) === 1 ? [across[p], across[path[k - 1]]] : [upward[p], upward[path[k - 1]]]).some((n) => n !== undefined && n !== w.net));
    if (end < 0 || shared || path.length > 90) { failed.add(w.net); continue; }
    for (let k = 0; k < path.length; k++) { const p = path[k]; for (const q of [path[k - 1], path[k + 1]]) if (q !== undefined) (Math.abs(q - p) === 1 ? across : upward)[p] = w.net; }
    const pts = path.map(xy); out.lines.push({ net: w.net, wire, points: pts.filter((p, i) => !i || i === pts.length - 1 || (pts[i - 1][0] - p[0]) * (pts[i + 1][1] - p[1]) !== (pts[i - 1][1] - p[1]) * (pts[i + 1][0] - p[0])) });
  }
  if (failed.size && (opts.pass ?? 0) < 4) return drawing(c, nets, { named: new Set([...(opts.named ?? []), ...failed]), pass: (opts.pass ?? 0) + 1 });
  // dots where three ways of one net meet
  const meet = new Map<string, { net: string; at: Vec2; ways: Set<string> }>();
  for (const l of out.lines) for (let i = 1; i < l.points.length; i++) { const [a, b] = [l.points[i - 1], l.points[i]], n = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])), d: Vec2 = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])]; for (let k = 0; k <= n; k++) { const at: Vec2 = [a[0] + d[0] * k, a[1] + d[1] * k], id = `${l.net}|${at}`, m = meet.get(id) ?? meet.set(id, { net: l.net, at, ways: new Set() }).get(id)!; if (k) m.ways.add(`${-d[0]},${-d[1]}`); if (k < n) m.ways.add(`${d[0]},${d[1]}`); } }
  for (const p of parts) for (const s of pinSpots(p)) { const net = nets.of.get(key(p.ref, s.id)), m = net && meet.get(`${net.name}|${s.at}`); if (m) m.ways.add(`${-s.dir[0]},${-s.dir[1]}`); }
  for (const m of meet.values()) if (m.ways.size > 2) out.dots.push({ net: m.net, at: m.at });
  return out;
}

/** Squares a mark at a pin takes up, its writing included. */
const markReach = (m: Pick<PowerMark, 'kind' | 'text' | 'dir'>) => (m.kind === 'ground' ? 1 : m.dir[0] ? Math.ceil(0.7 + m.text.length * 0.4) : 2);
/** Whether a part's name stands beside it instead of above and below. */
/** How wide the writing beside or under a part is, about. */
const wide = (p: CircuitPart) => Math.max(p.ref.length, (p.name ?? valueOf(p)).length) * 0.44;
const besides = (p: CircuitPart) => { const k = symbolGeo(p).kind; return p.turn % 180 !== (k === 'battery' ? 90 : 0) || ['npn', 'pnp', 'nmos', 'pmos'].includes(k); };

// ---------------------------------------------------------------- a tidy arrangement

/** Arranges the drawing: the board in the middle, and each part beside the pins it is wired to. */
export function tidySchematic(c: Circuit) {
  const nets = netsOf(c), parts = c.parts.filter(drawn); if (!parts.length) return;
  const wired = new Map<string, Map<string, { mine: string; other: string }[]>>();
  for (const net of nets.list) if (!asMarks(net)) for (const a of net.pins) for (const b of net.pins) if (a.part !== b.part) { const m = wired.get(a.part) ?? wired.set(a.part, new Map()).get(a.part)!; (m.get(b.part) ?? m.set(b.part, []).get(b.part)!).push({ mine: a.pin, other: b.pin }); }
  const links = (p: CircuitPart) => [...(wired.get(p.ref)?.values() ?? [])].reduce((s, l) => s + l.length, 0), placed: CircuitPart[] = [], waiting = new Set(parts); let row: { x: number; y: number } | null = null;
  const room = (p: CircuitPart): [number, number, number, number] => { const b = bodyBox(p), s = pinSpots(p).map((q) => { const n = nets.of.get(key(p.ref, q.id)), k = n && asMarks(n) ? markReach({ kind: n.kind as 'ground' | 'power', text: n.name, dir: q.dir }) : 1; return [q.at[0] + q.dir[0] * k, q.at[1] + q.dir[1] * k]; }); if (besides(p)) s.push([b[2] + 0.5 + wide(p), b[1]]); return [Math.min(b[0], ...s.map((q) => q[0])) - 0.6, Math.min(b[1], ...s.map((q) => q[1])) - 1.2, Math.max(b[2], ...s.map((q) => q[0])) + 0.6, Math.max(b[3], ...s.map((q) => q[1])) + 1.4]; };
  const free = (p: CircuitPart) => { const a = room(p); return !placed.some((q) => { const b = room(q); return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]; }); };
  const spotOf = (p: CircuitPart, pin: string) => pinSpots(p).find((s) => s.id === pin)!;
  const weight = (p: CircuitPart) => (partDef(p.type).runs ? 100 : 0) + links(p);
  while (waiting.size) {
    // the next part is the one with most wires to what is already there
    const tied = (p: CircuitPart) => placed.reduce((s, q) => s + (wired.get(p.ref)?.get(q.ref)?.length ?? 0), 0);
    const next = [...waiting].sort((a, b) => tied(b) - tied(a) || weight(b) - weight(a))[0], joined = tied(next); waiting.delete(next);
    if (!placed.length) { next.at = [0, 0]; next.turn = 0; placed.push(next); continue; }
    if (!joined) {
      // nothing to go beside: along a row underneath, or for another board, over to the right
      next.turn = 0; next.at = [0, 0]; const box = room(next);
      if (weight(next) >= 100) next.at = [Math.ceil(Math.max(...placed.map((p) => room(p)[2])) - box[0] + 8), 0];
      else {
        const left = Math.min(...placed.map((p) => bodyBox(p)[0]));
        if (!row || row.x - left > 44) row = { x: Math.floor(left), y: Math.floor(Math.min(...placed.map((p) => room(p)[1])) - 1) };
        for (let k = 0; k < 80; k++) { next.at = [Math.ceil(row.x - box[0]), Math.floor(row.y - box[3])]; if (free(next)) break; row.x += 3; }
        row.x = next.at[0] + box[2] + 1.5;
      }
      placed.push(next); continue;
    }
    const goals = placed.flatMap((q) => (wired.get(next.ref)?.get(q.ref) ?? []).map((l) => ({ mine: l.mine, spot: spotOf(q, l.other) }))).slice(0, 24);
    let best = { cost: 1e9, at: next.at, turn: 0 as Turn };
    for (const turn of (flips(next) ? [0, 180] : [0, 90, 180, 270]) as Turn[]) for (const g of goals.slice(0, 6)) for (const gap of flips(next) && goals.length > 2 ? [8, 11, 15, 20, 28] : [3, 5, 8, 12, 17, 24, 32]) for (const slide of [0, 1, -1, 2, -2, 3, -3, 5, -5, 8, -8, 12, -12, 17, -17]) {
      next.turn = turn; next.at = [0, 0]; const m = spotOf(next, g.mine), [dx, dy] = g.spot.dir;
      next.at = [g.spot.at[0] + dx * gap + (dy ? slide : 0) - m.at[0], g.spot.at[1] + dy * gap + (dx ? slide : 0) - m.at[1]];
      let cost = 0; for (const q of goals) { const s = spotOf(next, q.mine), ex = q.spot.at[0] - s.at[0], ey = q.spot.at[1] - s.at[1]; cost += Math.abs(ex) + Math.abs(ey) * 1.15 + (ex && ey ? 2 : 0) + (s.dir[0] * ex + s.dir[1] * ey < 0 ? 7 : 0) + (q.spot.dir[0] * -ex + q.spot.dir[1] * -ey < 0 ? 7 : 0); }
      cost /= goals.length; if (!flips(next) && turn % 180) cost += 1.2; if (cost < best.cost && free(next)) best = { cost, at: next.at, turn };
    }
    next.at = best.at; next.turn = best.turn;
    if (best.cost > 1e8) { const box = symbolGeo(next).box; next.turn = 0; next.at = [Math.ceil(Math.max(...placed.map((p) => room(p)[2])) + box[0] + 3), Math.round(goals[0].spot.at[1])]; for (let k = 0; k < 80 && !free(next); k++) next.at = [next.at[0], next.at[1] - 2]; }
    placed.push(next);
  }
}

// ---------------------------------------------------------------- as a picture

const esc = (s: string) => s.replace(/[&<>"]/g, (q) => `&#${q.charCodeAt(0)};`);
/** What is written in and round a part: its name, its value and its pins. */
export function symbolText(p: CircuitPart): string {
  const g = symbolGeo(p), b = bodyBox({ ...p, at: [0, 0] }), def = partDef(p.type), v = valueOf(p); let s = '';
  if (g.kind === 'ground') return '';
  if (g.kind === 'label') { const up = p.turn === 180 ? 1.25 : -0.85; return `<text class="net" x="0" y="${up}">${esc(optsOf(p).name)}</text>`; }
  if (g.kind === 'box') {
    const top = g.pins.some((q) => q.dir[1] > 0), name = p.name ?? shortName(def.name);
    s += `<text class="ref l" x="${b[0]}" y="${-b[3] - (top ? 2.4 : 0.4)}">${esc(p.ref)}<tspan class="name" dx=".4">${esc(name)}</tspan></text>`;
    for (const q of pinSpots({ ...p, at: [0, 0] })) { const x = q.at[0] - q.dir[0] * 1.2, y = -(q.at[1] - q.dir[1] * 1.2); s += q.dir[0] ? `<text class="pin ${q.dir[0] < 0 ? 'l' : 'r'}" x="${x}" y="${y + 0.24}">${esc(q.id.replace(/\.\d+$/, ''))}</text>` : `<text class="pin m" x="${x}" y="${y + (q.dir[1] > 0 ? 0.55 : -0.1)}">${esc(q.id.replace(/\.\d+$/, ''))}</text>`; }
    return s;
  }
  const side = besides(p) ? b[2] + 0.3 : null, label = p.name ?? '';
  const words = [p.ref, label || v].filter(Boolean), m = p.type === 'dc-motor' ? '<text class="in" y=".38" font-size="1.1">M</text>' : '';
  if (side !== null) return m + words.map((w, i) => `<text class="${i ? 'val' : 'ref'} l" x="${side}" y="${0.25 + (i - (words.length - 1) / 2) * 0.95}">${esc(w)}</text>`).join('');
  return m + `<text class="ref" x="0" y="${-b[3] - 0.4}">${esc(p.ref)}</text>` + (words[1] ? `<text class="val" x="0" y="${-b[1] + 0.95}">${esc(words[1])}</text>` : '');
}
const shortName = (n: string) => n.replace(/ \(.*\)$/, '').replace(/,.*$/, '');
export const artTurn = (p: CircuitPart) => (flips(p) ? (p.turn >= 180 ? 'scale(-1 1)' : '') : p.turn ? `rotate(${-p.turn})` : '');
export function markSvg(m: PowerMark): string {
  const name = m.text, [x, y] = [m.at[0], -m.at[1]], turn = m.kind === 'ground' ? (m.dir[0] < 0 ? 90 : m.dir[0] > 0 ? -90 : m.dir[1] > 0 ? 180 : 0) : m.dir[0] < 0 ? -90 : m.dir[0] > 0 ? 90 : m.dir[1] > 0 ? 0 : 180;
  if (m.kind === 'ground') return `<g transform="translate(${x} ${y}) rotate(${turn})"><path d="M0 0V.45M-.55 .45H.55M-.33 .68H.33M-.12 .91H.12"/></g>`;
  const t = m.dir[0] ? `<text class="net ${m.dir[0] < 0 ? 'r' : 'l'}" x="${x + m.dir[0] * 0.72}" y="${y + 0.24}">${esc(name)}</text>` : `<text class="net" x="${x}" y="${y - m.dir[1] * 0.95 + 0.2}">${esc(name)}</text>`;
  return `<g transform="translate(${x} ${y}) rotate(${turn})"><path d="${m.kind === 'name' ? 'M0 0V-.5' : 'M0 0V-.5M-.4 -.5H.4'}"/></g>${t}`;
}
export const SCHEMATIC_CSS = `
.sch text{font-family:'IBM Plex Sans',system-ui,sans-serif;stroke:none;fill:#14213d;text-anchor:middle;font-size:.8px}
.sch text.l{text-anchor:start}.sch text.r{text-anchor:end}
.sch .part path,.sch .part rect,.sch .part circle{fill:none;stroke:#22406f;stroke-width:.1;stroke-linecap:round;stroke-linejoin:round}
.sch .part .body{fill:#f1f6ff}.sch .part .ink{fill:#22406f}.sch .part .thick{stroke-width:.2}.sch .part .lamp{stroke:none}.sch .part .wave{opacity:0}.sch .part .flag{stroke-width:.14}
.sch .ref{font-weight:600;font-size:.86px}.sch .val{fill:#5b6b82}.sch .name{fill:#5b6b82;font-size:.74px;font-weight:400}.sch .pin{font-size:.66px;fill:#3b4c68}.sch .in{fill:#22406f;font-weight:600}
.sch .wire{fill:none;stroke:#17805a;stroke-width:.13;stroke-linecap:round;stroke-linejoin:round}.sch .dot{fill:#17805a;stroke:none}
.sch .mark path{fill:none;stroke:#46566f;stroke-width:.11;stroke-linecap:round}.sch .mark.power path{stroke:#c0392b}.sch .mark.name path{stroke:#17805a}.sch .mark .net{font-size:.66px;fill:#c0392b;font-weight:500}.sch .mark.name .net{fill:#17805a}.sch .part .net{fill:#c0392b;font-weight:600}`;

/** Room the whole drawing takes, in squares: left, bottom, right, top. */
export function drawingBox(c: Circuit): [number, number, number, number] {
  let b: [number, number, number, number] = [1e9, 1e9, -1e9, -1e9];
  for (const p of c.parts) if (drawn(p)) { const q = bodyBox(p), t = symbolGeo(p).kind === 'box' ? (p.ref.length + (p.name ?? shortName(partDef(p.type).name)).length + 1) * 0.5 - (q[2] - q[0]) : besides(p) ? wide(p) : 0; b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2] + Math.max(0, t)), Math.max(b[3], q[3])]; }
  return b[0] > b[2] ? [-15, -10, 15, 10] : [b[0] - 4, b[1] - 3, b[2] + 4, b[3] + 3];
}
/** The whole schematic as an SVG picture. */
export function schematicSvg(c: Circuit, px = 16): string {
  const d = drawing(c), [x0, y0, x1, y1] = drawingBox(c), w = x1 - x0, h = y1 - y0;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="sch" width="${Math.round(w * px)}" height="${Math.round(h * px)}" viewBox="${x0} ${-y1} ${w} ${h}"><style>${SCHEMATIC_CSS}</style><rect x="${x0}" y="${-y1}" width="${w}" height="${h}" fill="#fff"/>` +
    d.lines.map((l) => `<path class="wire" d="M${l.points.map((p) => `${p[0]} ${-p[1]}`).join('L')}"/>`).join('') + d.dots.map((p) => `<circle class="dot" cx="${p.at[0]}" cy="${-p.at[1]}" r=".22"/>`).join('') +
    d.marks.map((m) => `<g class="mark ${m.kind}">${markSvg(m)}</g>`).join('') +
    c.parts.filter(drawn).map((p) => `<g class="part" transform="translate(${p.at[0]} ${-p.at[1]})"><g transform="${artTurn(p)}">${symbolArt(p)}</g>${symbolText(p)}</g>`).join('') + '</svg>';
}
