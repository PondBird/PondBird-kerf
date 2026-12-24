/**
 * The sheet a person checks before anything is built: their picture with the
 * drawing laid over it, the rough shape from the front and from behind, and
 * every side drawn to one scale, laid out as on an engineering drawing, with the
 * main parts one by one as the end view stacks them. Lines that Kerf found in the
 * picture are solid blue, what is guessed is dashed orange. A drawing that does
 * not match the picture well says so at the top.
 */
import type { Vec2, Vec3 } from '../core/types';
import { axesFor, drawModel, modelLines, type PhotoCamera } from './camera';
import { distanceTo } from './fit';
import { canvas, loadImage, put, toDataUrl } from './picture';
import { OPPOSITE, partsOf, rasterSide, rgbOf, sideAxes, sideBox, sizeOf, spanAlong, type RoughSolid, type Side, type SideShape, type SideShapes } from './sides';
import { canDraw } from './toolkit';
import type { Pixels } from './vision';

const SEEN = '#1f5fd0', GUESS = '#c2570c', INK = '#1b2a44', SOFT = '#5b6880', WARN = '#b3261e';
const NAME: Record<Side, string> = { front: 'Front', back: 'Back', left: 'Left side', right: 'Right side', top: 'Top', bottom: 'Underneath' };
const FONT = '"IBM Plex Sans", "Segoe UI", sans-serif';
type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Where a number can sit on a part: as far as possible from any line. */
export function labelSpots(at: Int16Array, w: number, h: number): Map<number, { x: number; y: number; room: number }> {
  const edge = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (at[i] < 0 || x === 0 || y === 0 || x === w - 1 || y === h - 1 || at[i + 1] !== at[i] || at[i + w] !== at[i] || at[i - 1] !== at[i] || at[i - w] !== at[i]) edge[i] = 1;
  }
  const d = distanceTo(edge, w, h, 80), out = new Map<number, { x: number; y: number; room: number }>();
  for (let i = 0; i < at.length; i++) {
    const n = at[i];
    if (n < 0) continue;
    const was = out.get(n);
    if (!was || d[i] > was.room) out.set(n, { x: (i % w) + 0.5, y: Math.floor(i / w) + 0.5, room: d[i] });
  }
  return out;
}

/** The rough solid from one direction, lit from above, on white. */
function drawRough(rough: RoughSolid, turn: number, w: number, h: number): Pixels {
  const ax = axesFor(turn, 22), box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { positions: P } of rough.meshes) for (let i = 0; i < P.length; i += 3) {
    const a = P[i] * ax.right[0] + P[i + 1] * ax.right[1] + P[i + 2] * ax.right[2], b = P[i] * ax.up[0] + P[i + 1] * ax.up[1] + P[i + 2] * ax.up[2];
    box[0] = Math.min(box[0], a); box[1] = Math.min(box[1], b); box[2] = Math.max(box[2], a); box[3] = Math.max(box[3], b);
  }
  const s = Math.min((w - 24) / (box[2] - box[0]), (h - 24) / (box[3] - box[1]));
  const cam: PhotoCamera = { ...ax, centre: [0, 0, 0] as Vec3, u: w / 2 - (s * (box[0] + box[2])) / 2, v: h / 2 + (s * (box[1] + box[3])) / 2, s, k: 0, cx: w / 2, cy: h / 2, width: w, height: h };
  const v = drawModel(rough.meshes, cam), lines = modelLines(v), data = new Uint8ClampedArray(4 * w * h).fill(255);
  const colors = rough.colors.map((c) => (c ? rgbOf(c) : [206, 214, 226]));
  for (let i = 0; i < w * h; i++) {
    if (v.id[i] < 0) { if (lines[i]) data.set([60, 72, 96, 255], 4 * i); continue; }
    const light = 0.62 + 0.38 * Math.max(0, 0.25 * v.normal[3 * i] + 0.75 * v.normal[3 * i + 1] + 0.6 * v.normal[3 * i + 2]);
    // dark parts are drawn lighter than they are, so their shape shows
    const c = colors[v.id[i]].map((q) => Math.min(255, (46 + 0.82 * q) * light));
    data.set(lines[i] ? [60, 72, 96, 255] : [c[0], c[1], c[2], 255], 4 * i);
  }
  return { data, width: w, height: h };
}

/** Main parts that an end view mostly hides behind others, the largest first. */
export function hiddenParts(all: SideShapes, side: Side): string[] {
  const shapes = (all[side] ?? []).filter((q) => q.rings.length), box = sideBox(shapes);
  if (!box) return [];
  const mm = Math.max(box[2] - box[0], box[3] - box[1]) / 260, w = Math.ceil((box[2] - box[0]) / mm), h = Math.ceil((box[3] - box[1]) / mm);
  const count = (l: SideShape[]) => { const out = new Map<string, number>(); for (const n of rasterSide(side, l, mm, box, w, h)) if (n >= 0) out.set(l[n].part, (out.get(l[n].part) ?? 0) + 1); return out; };
  const seen = count(shapes), across = sideAxes(side).through;
  // how large a part is: its area from the end times its length
  const bulk = (part: string) => { const s = spanAlong(all, across, part); return (count(shapes.filter((q) => q.part === part)).get(part) ?? 0) * (s ? s.hi - s.lo : 1); };
  const parts = [...new Set(shapes.map((q) => q.part))].map((part) => ({ part, bulk: bulk(part), hidden: 1 - (seen.get(part) ?? 0) / Math.max(1, count(shapes.filter((q) => q.part === part)).get(part) ?? 1) }));
  const most = Math.max(...parts.map((p) => p.bulk));
  return parts.filter((p) => p.hidden > 0.35 && p.bulk > 0.012 * most).sort((a, b) => b.bulk - a.bulk).slice(0, 7).map((p) => p.part);
}

/** Text over several lines, each no wider than `most`. */
function wrap(g: G, text: string, most: number): string[] {
  const out: string[] = [''];
  for (const word of text.split(' ')) { const next = `${out[out.length - 1]} ${word}`.trim(); if (g.measureText(next).width > most && out[out.length - 1]) out.push(word); else out[out.length - 1] = next; }
  return out;
}

/** The sheet as an image, with the user's picture (made when needed) at the top; null where nothing can be drawn. */
export async function drawSheet(all: SideShapes, rough: RoughSolid, photo: () => Promise<string | null>, say: { end?: 'left' | 'right' | null; warning?: string | null } = {}): Promise<string | null> {
  if (!canDraw()) return null;
  const above = await photo().catch(() => null);
  const size = sizeOf(all), span = (k: 0 | 1 | 2) => (size[k] ? size[k]!.hi - size[k]!.lo : 0);
  const has = (s: Side) => !!all[s]?.some((q) => q.rings.length);
  // the back is always there to check: at least its outline, which is the front's
  const outline = (['back'] as Side[]).filter((s) => !has(s) && has(OPPOSITE[s]));
  const row = (['left', 'front', 'right', 'back'] as Side[]).filter((s) => has(s) || outline.includes(s));
  const wide = (s: Side) => span(sideAxes(s).across), tall = (s: Side) => span(sideAxes(s).up);
  const W = 1600, M = 28, GAP = 70, HEAD = 30, DIM = 34;
  const under = has('front') || !row.length ? 'front' : row[0];
  const rowH = Math.max(1, ...row.map(tall)), sum = row.reduce((n, s) => n + wide(s), 0) || Math.max(1, wide('top'), wide('bottom'));
  const stack = [has('top') ? tall('top') : 0, row.length ? rowH : 0, has('bottom') ? tall('bottom') : 0], levels = stack.filter(Boolean).length;
  const s = Math.min((W - 2 * M - DIM - GAP * Math.max(0, row.length - 1)) / sum, 820 / Math.max(1, stack.reduce((a, b) => a + b, 0)));

  const strip = above ? await loadImage(above).catch(() => null) : null;
  const views: Array<{ title: string; px: Pixels }> = rough.meshes.length ? [{ title: 'Rough shape, from the front', px: drawRough(rough, 35, 300, 280) }, { title: 'Rough shape, from behind', px: drawRough(rough, 215, 300, 280) }] : [];
  const fit = strip ? Math.min(380 / strip.height, (views.length ? 900 : W - 2 * M) / strip.width) : 0;
  const top = Math.max(strip ? strip.height * fit : 0, views.length ? 306 : 0) + 16;
  const parts = partsOf(all), perRow = 5, legend = 26 * Math.ceil(parts.length / perRow) + 52;
  const bodyH = stack.reduce((n, v) => n + v * s, 0) + levels * (HEAD + DIM + 14);
  // the main parts that the end view hides, one by one, all to one scale of their own
  const endSide = (say.end && has(say.end) ? say.end : (['left', 'right'] as Side[]).find(has)) ?? null;
  const each = endSide ? hiddenParts(all, endSide).map((part) => { const shapes = all[endSide]!.filter((q) => q.part === part); return { part, shapes, box: sideBox(shapes)! }; }) : [];
  const eachW = each.reduce((n, q) => n + q.box[2] - q.box[0], 0), eachH = Math.max(1, ...each.map((q) => q.box[3] - q.box[1]));
  const es = each.length ? Math.min(3 * s, 150 / eachH, (W - 2 * M - 60 * each.length) / eachW) : 0;
  const strip2 = each.length ? eachH * es + HEAD + 44 : 0;
  // a warning over everything, as wide as the sheet
  const probe = canvas(4, 4).g;
  probe.font = `600 19px ${FONT}`;
  const warned = say.warning ? wrap(probe, say.warning, W - 2 * M - 40) : [], bar = warned.length ? 26 * warned.length + 34 : 0;
  const { el, g } = canvas(W, Math.ceil(M + bar + top + bodyH + strip2 + legend + M));
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, el.width, el.height);
  g.imageSmoothingQuality = 'high';
  if (warned.length) {
    g.fillStyle = '#fdecea'; g.fillRect(M, M, W - 2 * M, bar - 16);
    g.fillStyle = WARN; g.fillRect(M, M, 6, bar - 16);
    g.font = `600 19px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'middle';
    warned.forEach((t, i) => g.fillText(t, M + 22, M + 22 + 26 * i));
    g.textBaseline = 'alphabetic';
  }
  const TOP = M + bar;

  // the picture and the rough shape
  let x = M;
  if (strip) {
    g.drawImage(strip, x, TOP, strip.width * fit, strip.height * fit);
    x += strip.width * fit + 28;
    strip.close();
  }
  for (const v of views) {
    g.font = `15px ${FONT}`; g.fillStyle = INK; g.fillText(v.title, x + 2, TOP + 15);
    g.drawImage(put(v.px) as CanvasImageSource, x, TOP + 20);
    x += v.px.width + 14;
  }

  // the sides, each lined up with the one it folds out from
  const Y0 = TOP + top;
  const colX = new Map<Side, number>();
  let cx = M + DIM + Math.max(0, (W - 2 * M - DIM - sum * s - GAP * Math.max(0, row.length - 1)) / 2);
  for (const side of row) { colX.set(side, cx); cx += wide(side) * s + GAP; }
  const spots: Array<{ n: number; x: number; y: number; room: number; score: number }> = [];
  let y = Y0;
  const level = (list: Side[], h: number) => {
    for (const side of list) panel(side, colX.get(side) ?? colX.get(under) ?? M + DIM, y + HEAD, outline.includes(side));
    y += HEAD + h * s + DIM + 14;
  };
  /** A shape's lines, each stretch by whether it lies on the picture. */
  const trace = (q: SideShape, at: (p: Vec2) => Vec2, width: number) => {
    const lines = q.seam ? [q.seam] : q.rings;
    for (const seen of [false, true]) {
      g.beginPath();
      let any = false;
      lines.forEach((line, k) => {
        const n = line.length, m = q.seam ? n - 1 : n, flag = (i: number) => (q.checked ? !!q.checked[k]?.[i] : q.seen) === seen;
        const from = q.seam ? 0 : Math.max(0, Array.from({ length: m }, (_, i) => i).findIndex((i) => flag(i) && !flag((i + m - 1) % m)));
        let on = false;
        for (let j = 0; j < m; j++) {
          const i = (from + j) % m;
          if (!flag(i)) { on = false; continue; }
          const a = at(line[i]), b = at(line[(i + 1) % n]);
          if (!on) g.moveTo(a[0], a[1]);
          g.lineTo(b[0], b[1]); on = any = true;
        }
      });
      if (!any) continue;
      g.strokeStyle = seen ? SEEN : GUESS; g.lineWidth = width; g.setLineDash(seen ? [] : [7, 4]); g.stroke(); g.setLineDash([]);
    }
  };
  const panel = (side: Side, X: number, Y: number, only: boolean) => {
    const { across, up, flipA, flipB } = sideAxes(side), A = size[across]!, B = size[up]!;
    const shapes: SideShape[] = only ? all[OPPOSITE[side]]!.filter((q) => q.rings.length).map((q) => ({ ...q, seen: false })) : all[side]!;
    const at = ([a, b]: Vec2): Vec2 => [X + (flipA > 0 ? a - A.lo : A.hi - a) * s, Y + (flipB > 0 ? B.hi - b : b - B.lo) * s];
    g.font = `600 16px ${FONT}`; g.fillStyle = INK; g.textAlign = 'left';
    g.fillText(only ? `${NAME[side]} (outline only)` : NAME[side], X, Y - 10);
    const path = (rings: Vec2[][]) => { g.beginPath(); for (const ring of rings) { ring.forEach((q, i) => { const p = at(q); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.closePath(); } };
    g.lineJoin = 'round';
    if (only) for (const q of shapes) { path(q.rings); g.strokeStyle = GUESS; g.lineWidth = 3.4; g.setLineDash([9, 5]); g.stroke(); g.setLineDash([]); }
    for (const q of shapes) {
      if (!q.seam) {
        path(q.rings);
        const c = q.color && !only ? rgbOf(q.color) : [222, 228, 237];
        g.fillStyle = `rgb(${c.map((v) => Math.round(255 - 0.55 * (255 - v))).join(',')})`;
        g.fill('evenodd');
      }
      if (only) continue;
      trace(q, at, q.seam ? 1.4 : 2);
    }
    // what nearer parts hide shows through as a thin line, as on a drawing
    if (!only && sideAxes(side).through !== 1) for (const q of shapes) if (q.rings.length) { path(q.rings); g.strokeStyle = 'rgba(27,42,68,0.38)'; g.lineWidth = 1; g.setLineDash([2, 3]); g.stroke(); g.setLineDash([]); }
    // sizes: across below, up on the left of the first of the row
    const dim = (p: Vec2, q: Vec2, span: { lo: number; hi: number; seen: boolean }, upright: boolean) => {
      g.strokeStyle = g.fillStyle = span.seen ? SEEN : GUESS; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]);
      for (const e of [p, q]) if (upright) { g.moveTo(e[0] - 5, e[1]); g.lineTo(e[0] + 5, e[1]); } else { g.moveTo(e[0], e[1] - 5); g.lineTo(e[0], e[1] + 5); }
      g.stroke();
      const mm = span.hi - span.lo, text = `${mm < 20 ? Math.round(mm * 10) / 10 : Math.round(mm)} mm`;
      g.save(); g.font = `14px ${FONT}`; g.textAlign = 'center';
      g.translate((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      if (upright) g.rotate(-Math.PI / 2);
      const tw = g.measureText(text).width + 8; g.fillStyle = '#ffffff'; g.fillRect(-tw / 2, -9, tw, 18);
      g.fillStyle = span.seen ? SEEN : GUESS; g.textBaseline = 'middle'; g.fillText(text, 0, 1);
      g.restore();
    };
    const w = (A.hi - A.lo) * s, h = (B.hi - B.lo) * s;
    if (side !== 'back') dim([X, Y + h + 18], [X + w, Y + h + 18], A, false);
    if (side === row[0] || ((side === 'top' || side === 'bottom') && !row.some((q) => q === 'left' || q === 'right'))) dim([X - 20, Y], [X - 20, Y + h], B, true);
    if (only) return;
    const pw = Math.max(4, Math.round(w)), ph = Math.max(4, Math.round(h));
    const seenAt = rasterSide(side, shapes, 1 / s, [A.lo, B.lo, A.hi, B.hi], pw, ph);
    const area = new Map<number, number>();
    for (const n of seenAt) if (n >= 0) area.set(n, (area.get(n) ?? 0) + 1);
    for (const [n, spot] of labelSpots(seenAt, pw, ph)) spots.push({ n: parts.indexOf(shapes[n].part), x: X + spot.x, y: Y + spot.y, room: spot.room, score: (shapes[n].mirrored ? 0.4 : 1) * Math.min(spot.room, 14) + Math.sqrt(area.get(n)!) / 200 });
  };
  if (has('top')) level(['top'], tall('top'));
  if (row.length) level(row, rowH);
  if (has('bottom')) level(['bottom'], tall('bottom'));
  if (each.length) {
    const { flipA } = sideAxes(endSide!), floor = y + HEAD + eachH * es;
    g.font = `600 16px ${FONT}`; g.fillStyle = INK; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(`Main parts one by one, from the ${endSide}`, M, y + 14);
    let ex = M + 6;
    for (const q of each) {
      const [a0, b0, a1, b1] = q.box, at = ([a, b]: Vec2): Vec2 => [ex + 30 + (flipA > 0 ? a - a0 : a1 - a) * es, floor - (b - b0) * es];
      for (const p of q.shapes) {
        if (p.rings.length) {
          g.beginPath(); for (const ring of p.rings) { ring.forEach((v, i) => { const c = at(v); if (i) g.lineTo(c[0], c[1]); else g.moveTo(c[0], c[1]); }); g.closePath(); }
          g.fillStyle = `rgb(${(p.color ? rgbOf(p.color) : [222, 228, 237]).map((v) => Math.round(255 - 0.55 * (255 - v))).join(',')})`; g.fill('evenodd');
        }
        trace(p, at, p.seam ? 1.4 : 2);
      }
      badge(g, ex + 12, floor - 11, parts.indexOf(q.part) + 1);
      const mm = (v: number) => (v < 20 ? Math.round(v * 10) / 10 : Math.round(v));
      g.font = `14px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = SOFT;
      g.fillText(`${mm(a1 - a0)} × ${mm(b1 - b0)} mm`, ex + 30, floor + 20);
      ex += 60 + Math.max((a1 - a0) * es, g.measureText(`${mm(a1 - a0)} × ${mm(b1 - b0)} mm`).width - 10);
    }
  }
  const sidesEnd = y;
  y += strip2;

  numbers(g, spots, W, Y0, sidesEnd);

  // what the numbers and the colours mean
  const L = y + 12;
  g.font = `15px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = 'left';
  const line = (X: number, ink: string, dash: boolean, text: string) => {
    g.strokeStyle = ink; g.lineWidth = 2.6; g.setLineDash(dash ? [7, 4] : []); g.beginPath(); g.moveTo(X, L); g.lineTo(X + 44, L); g.stroke(); g.setLineDash([]);
    g.fillStyle = INK; g.fillText(text, X + 54, L);
    return X + 54 + g.measureText(text).width + 44;
  };
  line(line(M, SEEN, false, 'Checked: this line is in your picture'), GUESS, true, 'Guessed: please check these');
  parts.forEach((p, i) => {
    const X = M + (i % perRow) * ((W - 2 * M) / perRow), Y = L + 32 + 26 * Math.floor(i / perRow);
    badge(g, X + 11, Y, i + 1);
    g.fillStyle = INK; g.font = `15px ${FONT}`; g.textAlign = 'left'; g.fillText(p, X + 30, Y + 1, (W - 2 * M) / perRow - 40);
  });
  return toDataUrl(el);
}

function badge(g: G, x: number, y: number, n: number) {
  g.beginPath(); g.arc(x, y, 11, 0, 7); g.fillStyle = '#ffffff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 1.4; g.stroke();
  g.fillStyle = INK; g.font = `600 12px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(n), x, y + 0.5);
}

/** Each part's number once, where it shows best; beside it with a line when there is no room on it. */
function numbers(g: G, spots: Array<{ n: number; x: number; y: number; room: number; score: number }>, W: number, y0: number, y1: number) {
  const best = new Map<number, (typeof spots)[number]>();
  for (const s of spots) if (!best.has(s.n) || s.score > best.get(s.n)!.score) best.set(s.n, s);
  const put: Vec2[] = [], free = (x: number, y: number) => x > 14 && x < W - 14 && y > y0 + 8 && y < y1 - 8 && put.every((q) => Math.hypot(q[0] - x, q[1] - y) > 25);
  for (const s of [...best.values()].sort((a, b) => b.room - a.room)) {
    let at: Vec2 = [s.x, s.y];
    if (s.room < 9 || !free(s.x, s.y)) {
      search: for (const far of [30, 44, 60, 80]) for (let k = 0; k < 12; k++) {
        const t = -Math.PI / 2 + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * (Math.PI / 6), q: Vec2 = [s.x + far * Math.cos(t), s.y + far * Math.sin(t)];
        if (free(q[0], q[1])) { at = q; break search; }
      }
      g.strokeStyle = SOFT; g.lineWidth = 1.1; g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(at[0], at[1]); g.stroke();
      g.fillStyle = SOFT; g.beginPath(); g.arc(s.x, s.y, 2.2, 0, 7); g.fill();
    }
    put.push(at);
    badge(g, at[0], at[1], s.n + 1);
  }
}
