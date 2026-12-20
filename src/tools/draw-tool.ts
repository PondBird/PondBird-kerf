/**
 * Draw: click points on the ground or on a flat face to draw an outline (straight
 * sides, or a smooth curve through the points), then close it (click the first
 * point, double-click or Enter). It is raised and joined onto the part it was
 * drawn on, raised as a new part, cut into the part, or spun into a round part.
 * Or it slices: a line or curve (finished open with Enter or a double-click) or
 * a closed shape cuts the parts it crosses into two pieces. A curve or outline
 * stays an open line while its points are placed, with no inside until it is
 * closed.
 * Rectangles and circles take two clicks. Points snap to the grid, along the
 * axes, and to 15° with Shift. Sizes can be typed in the bar (or just typed:
 * the first digit goes there): a circle's diameter, a rectangle's width and
 * depth, the length and angle of an outline's next side. A drawn rectangle or
 * circle becomes a box or cylinder, so its sizes stay editable afterwards.
 */
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial, ShapeUtils, Vector2, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import type { Vec2, Vec3 } from '../core/types';
import { buildOutline, buildSpun, sliceBodies } from '../core/build';
import { combineBodies } from '../core/join';
import { topLevelOf } from '../core/doc';
import { evalLength, evalNumber } from '../core/expr';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { dot, rod } from './edges-tool';
import { numberField, segmented, setting, type BuildTool } from './tool';

const fmt = (v: number) => String(Math.round(v * 10) / 10);
export type DrawShape = 'outline' | 'curve' | 'rect' | 'circle';
/**
 * join: raised and joined onto the part drawn on. add: a new part. cut: cut into the part.
 * spin: turned into a round part. slice: the parts it crosses are cut in two along it.
 */
export type DrawMode = 'join' | 'add' | 'cut' | 'spin' | 'slice';

/** The curve between p1 and p2 of a centripetal Catmull-Rom spline through p0..p3, without p2. */
function span(p0: Vector2, p1: Vector2, p2: Vector2, p3: Vector2, out: Vector2[]) {
  const t01 = Math.max(1e-4, Math.sqrt(p0.distanceTo(p1)));
  const t12 = Math.max(1e-4, Math.sqrt(p1.distanceTo(p2)));
  const t23 = Math.max(1e-4, Math.sqrt(p2.distanceTo(p3)));
  // tangents at p1 and p2, scaled to the span
  const m1 = p2.clone().sub(p1).add(p1.clone().sub(p0).multiplyScalar(t12 / t01).sub(p2.clone().sub(p0).multiplyScalar(t12 / (t01 + t12))));
  const m2 = p2.clone().sub(p1).add(p3.clone().sub(p2).multiplyScalar(t12 / t23).sub(p3.clone().sub(p1).multiplyScalar(t12 / (t12 + t23))));
  const steps = Math.max(6, Math.min(32, Math.round(p1.distanceTo(p2) / 1.5)));
  for (let k = 0; k < steps; k++) {
    const t = k / steps, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    out.push(new Vector2(
      h00 * p1.x + h10 * m1.x + h01 * p2.x + h11 * m2.x,
      h00 * p1.y + h10 * m1.y + h01 * p2.y + h11 * m2.y,
    ));
  }
}

/** A smooth closed curve through the points (centripetal Catmull-Rom), as a ring of points. */
export function smoothRing(pts: Vector2[]): Vector2[] {
  const n = pts.length;
  if (n < 3) return pts.map((p) => p.clone());
  const out: Vector2[] = [];
  const at = (i: number) => pts[((i % n) + n) % n];
  for (let i = 0; i < n; i++) span(at(i - 1), at(i), at(i + 1), at(i + 2), out);
  return out;
}

/** A smooth open curve from the first point to the last, through every one. */
export function smoothPath(pts: Vector2[]): Vector2[] {
  const n = pts.length;
  if (n < 3) return pts.map((p) => p.clone());
  const out: Vector2[] = [];
  // past the ends, carried straight on
  const at = (i: number) => (i < 0 ? pts[0].clone().multiplyScalar(2).sub(pts[1]) : i >= n ? pts[n - 1].clone().multiplyScalar(2).sub(pts[n - 2]) : pts[i]);
  for (let i = 0; i + 1 < n; i++) span(at(i - 1), at(i), at(i + 1), at(i + 2), out);
  out.push(pts[n - 1].clone());
  return out;
}

interface Plane {
  origin: Vector3;
  normal: Vector3;
  u: Vector3;
  v: Vector3;
  body: string | null;
  /** On the drawing grid: its spacing, and the face's edges and centre lines to snap to. */
  step?: number;
  guides?: { u: number[]; v: number[] };
}

export function createDrawTool(app: App): BuildTool {
  const shape = setting<DrawShape>('draw.shape', 'outline');
  const mode = setting<DrawMode>('draw.mode', 'join');
  // click-by-click shapes (the others take two clicks)
  const multi = () => shape.get() === 'outline' || shape.get() === 'curve';
  const height = setting('draw.height', 10);
  const radius = setting('draw.radius', 0);
  let plane: Plane | null = null;
  let pts: Vector2[] = [];
  let at: Vector2 | null = null;
  let closing = false;
  /** Where the pointer would start a drawing, before the first click. */
  let candidate: Plane | null = null;
  /** Sizes typed in the bar for the shape being drawn (0, or NaN for the angle: follow the pointer). */
  const typed = { d: 0, w: 0, dep: 0, len: 0, ang: NaN };
  /** The pointer's last place on the drawing plane, kept while it is over the bar typing a size. */
  let aim: Vector2 | null = null;
  /** A rectangle or circle whose sizes are all typed: it can be placed with one click. */
  const locked = () => (shape.get() === 'circle' ? typed.d > 0 : shape.get() === 'rect' ? typed.w > 0 && typed.dep > 0 : false);

  /** Holds the point being drawn to the sizes typed in the bar, pointing the way the pointer is. */
  const constrain = (q: Vector2 | null): Vector2 | null => {
    const s = shape.get();
    const a = pts[pts.length - 1];
    if (!a) return q;
    const toward = q ?? aim;
    if (s === 'circle' && typed.d > 0) {
      const dir = toward && toward.distanceTo(a) > 1e-6 ? toward.clone().sub(a).normalize() : new Vector2(1, 0);
      return a.clone().addScaledVector(dir, typed.d / 2);
    }
    if (s === 'rect' && (typed.w > 0 || typed.dep > 0)) {
      const t = toward ?? a.clone().add(new Vector2(1, 1));
      const dx = t.x - a.x, dy = t.y - a.y;
      return new Vector2(a.x + (typed.w > 0 ? (Math.sign(dx) || 1) * typed.w : dx), a.y + (typed.dep > 0 ? (Math.sign(dy) || 1) * typed.dep : dy));
    }
    if (s === 'outline' && (typed.len > 0 || Number.isFinite(typed.ang))) {
      closing = false;
      const t = toward ?? a.clone().add(new Vector2(1, 0));
      const d = t.clone().sub(a);
      const dir = Number.isFinite(typed.ang) ? new Vector2(Math.cos((typed.ang * Math.PI) / 180), Math.sin((typed.ang * Math.PI) / 180))
        : d.length() > 1e-6 ? d.clone().normalize() : new Vector2(1, 0);
      const L = typed.len > 0 ? typed.len : Math.max(0, d.dot(dir));
      return a.clone().addScaledVector(dir, L);
    }
    return q;
  };

  const vp = () => app.viewport;
  const toWorld = (p: Plane, q: Vector2) => p.origin.clone().addScaledVector(p.u, q.x).addScaledVector(p.v, q.y);
  const grid = (p: Plane) => p.step ?? Math.max(0.5, app.viewport.snap.move || 1);

  const planeFor = (hit: ToolHit | null): Plane => {
    const wp = app.workPlane;
    if (wp) {
      return {
        origin: new Vector3(...wp.origin), normal: new Vector3(...wp.normal), u: new Vector3(...wp.u), v: new Vector3(...wp.v),
        body: wp.body || null, step: wp.step,
        guides: { u: [0, wp.width / 2, wp.width], v: [0, wp.height / 2, wp.height] },
      };
    }
    if (hit?.face) {
      const N = hit.normal.clone();
      const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((a) => a.transformDirection(hit.matrix));
      const u = axes.map((a) => a.clone().addScaledVector(N, -a.dot(N))).sort((a, b) => b.lengthSq() - a.lengthSq())[0].normalize();
      return { origin: hit.face.centroid.clone().applyMatrix4(hit.matrix), normal: N, u, v: new Vector3().crossVectors(N, u), body: hit.id };
    }
    return { origin: new Vector3(), normal: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), body: null };
  };

  const onPlane = (p: Plane, e: { offsetX: number; offsetY: number }): Vector2 | null => {
    const w = vp().rayOnPlane(e, p.origin, p.normal);
    if (!w) return null;
    const d = w.sub(p.origin);
    return new Vector2(d.dot(p.u), d.dot(p.v));
  };

  /** Snaps a point: to the first point to close, along the axes from the last one, to 15° with Shift, to the grid. */
  const snap = (p: Plane, q: Vector2, e: { offsetX: number; offsetY: number; shiftKey?: boolean; altKey?: boolean }): Vector2 => {
    closing = false;
    const g = grid(p);
    const screen = (a: Vector2) => vp().toScreen(toWorld(p, a));
    const mouse = new Vector2(e.offsetX, e.offsetY);
    // on the grid, the face's edges and centre lines pull points onto them
    const near = (x: number, guides: number[], along: (t: number) => Vector2) => {
      const here = screen(along(x));
      for (const t of guides) if (screen(along(t)).distanceTo(here) < 8) return t;
      return x;
    };
    const round = (x: number, axis: 'u' | 'v' = 'u') => {
      if (e.altKey) return x;
      const r = Math.round(x / g) * g;
      if (!p.guides) return r;
      return axis === 'u' ? near(r, p.guides.u, (t) => new Vector2(t, 0)) : near(r, p.guides.v, (t) => new Vector2(0, t));
    };
    if (multi() && pts.length >= 3 && screen(pts[0]).distanceTo(mouse) < 12) {
      closing = true;
      return pts[0].clone();
    }
    const last = pts[pts.length - 1];
    if (last && multi()) {
      const d = q.clone().sub(last);
      if (e.shiftKey && d.length() > 1e-6) {
        const step = Math.PI / 12;
        const a = Math.round(Math.atan2(d.y, d.x) / step) * step;
        const len = e.altKey ? d.length() : Math.round(d.length() / g) * g;
        return new Vector2(last.x + len * Math.cos(a), last.y + len * Math.sin(a));
      }
      const out = new Vector2(round(q.x), round(q.y, 'v'));
      // in line with the last point or the first, when nearly so on screen
      const here = screen(out);
      for (const ref of [last, pts[0]]) {
        if (screen(new Vector2(out.x, ref.y)).distanceTo(here) < 8) out.y = ref.y;
        if (screen(new Vector2(ref.x, out.y)).distanceTo(here) < 8) out.x = ref.x;
      }
      return out;
    }
    return new Vector2(round(q.x), round(q.y, 'v'));
  };

  /** The outline the clicks so far (and the pointer) make. */
  const outline = (cur: Vector2 | null): Vector2[] => {
    const s = shape.get();
    // open while the points go down; closed once the pointer is on the first point
    if (s === 'outline') return cur && !closing ? [...pts, cur] : [...pts];
    if (s === 'curve') return closing ? smoothRing(pts) : smoothPath(cur ? [...pts, cur] : [...pts]);
    // all its sizes typed: it follows the pointer, ready to be placed with a click
    if (!pts.length && cur && locked()) {
      if (s === 'rect') return [cur.clone(), cur.clone().add(new Vector2(typed.w, 0)), cur.clone().add(new Vector2(typed.w, typed.dep)), cur.clone().add(new Vector2(0, typed.dep))];
      return ring(cur, typed.d / 2);
    }
    if (!pts.length || !cur) return [...pts];
    const a = pts[0];
    if (s === 'rect') return [a, new Vector2(cur.x, a.y), cur, new Vector2(a.x, cur.y)];
    return ring(a, a.distanceTo(cur));
  };
  const ring = (a: Vector2, r: number) => {
    const n = Math.max(24, Math.min(96, Math.round(r * 2)));
    return Array.from({ length: n }, (_, i) => new Vector2(a.x + r * Math.cos((2 * Math.PI * i) / n), a.y + r * Math.sin((2 * Math.PI * i) / n)));
  };

  const draw = () => {
    const v = vp();
    v.clearToolLayer();
    const p = plane ?? candidate;
    if (!p) return;
    const ring = outline(at);
    const mid = toWorld(p, ring[0] ?? at ?? new Vector2());
    const wpp = v.worldPerPixel(mid);
    const W = ring.map((q) => toWorld(p, q));
    const curve = shape.get() === 'curve';
    const closed = !multi() || closing;
    const slicing = mode.get() === 'slice';
    const ink = slicing ? COLORS.cut : COLORS.dykem;
    for (let i = 0; i + 1 < W.length; i++) v.toolLayer.add(rod(W[i], W[i + 1], 1.4 * wpp, ink, i + 2 === W.length && shape.get() === 'outline' && !closing && at ? 0.7 : 1));
    if (W.length > 2 && closed) v.toolLayer.add(rod(W[W.length - 1], W[0], 1.4 * wpp, ink));
    // an open slice line carries straight on past its ends
    if (slicing && !closed && ring.length >= 2) {
      const n = ring.length, far = 160 * wpp;
      const ends: [Vector2, Vector2][] = [[ring[0], ring[1]], [ring[n - 1], ring[n - 2]]];
      for (const [e, inner] of ends) {
        const dir = e.clone().sub(inner);
        if (dir.length() < 1e-9) continue;
        dir.normalize();
        v.toolLayer.add(rod(toWorld(p, e), toWorld(p, e.clone().addScaledVector(dir, far)), 0.8 * wpp, COLORS.cut, 0.35));
      }
    }
    // spinning: where it turns
    if (mode.get() === 'spin' && ring.length >= 2) {
      const left = Math.min(...ring.map((q) => q.x)), lo = Math.min(...ring.map((q) => q.y)), hi = Math.max(...ring.map((q) => q.y));
      const pad = (hi - lo) * 0.15 + 4 * wpp;
      v.toolLayer.add(rod(toWorld(p, new Vector2(left, lo - pad)), toWorld(p, new Vector2(left, hi + pad)), 1 * wpp, COLORS.dykemSoft));
    }
    if (multi()) {
      pts.forEach((q, i) => v.toolLayer.add(dot(toWorld(p, q), (i === 0 && closing ? 6 : 3.5) * wpp)));
      if (at && !closing) v.toolLayer.add(dot(toWorld(p, at), 3 * wpp, COLORS.dykemSoft));
    } else if (pts[0]) v.toolLayer.add(dot(toWorld(p, pts[0]), 3.5 * wpp));
    else if (at) v.toolLayer.add(dot(toWorld(p, at), 3 * wpp, COLORS.dykemSoft));
    // a see-through fill once it has an inside: a curve or outline only once it is closed
    if (ring.length >= 3 && closed) {
      const tris = ShapeUtils.triangulateShape(ring, []);
      const pos: number[] = [];
      for (const t of tris) for (const i of t) pos.push(W[i].x, W[i].y, W[i].z);
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      const fill = new Mesh(g, new MeshBasicMaterial({ color: mode.get() === 'cut' || slicing ? COLORS.cut : COLORS.dykem, transparent: true, opacity: slicing ? 0.1 : 0.18, side: DoubleSide, depthTest: false }));
      fill.renderOrder = 10;
      v.toolLayer.add(fill);
    }
    // on the grid, where the pointer is from the face's corner
    if (!pts.length && at && p.step) {
      const el = document.createElement('div');
      el.className = 'dim-label tool-tag';
      el.textContent = `${fmt(at.x)}, ${fmt(at.y)} mm`;
      const label = new CSS2DObject(el);
      label.position.copy(toWorld(p, at)).addScaledVector(p.normal, 4 * wpp);
      label.center.set(-0.15, 1.3);
      v.toolLayer.add(label);
    }
    // the length of the side being drawn
    const last = pts[pts.length - 1];
    if (at && last && !closing && !curve) {
      const el = document.createElement('div');
      el.className = 'dim-label tool-tag';
      const s = shape.get();
      el.textContent = s === 'rect' ? `${fmt(Math.abs(at.x - last.x))} × ${fmt(Math.abs(at.y - last.y))} mm`
        : s === 'circle' ? `Ø${fmt(2 * at.distanceTo(last))} mm`
        : `${fmt(at.distanceTo(last))} mm, ${fmt(((Math.atan2(at.y - last.y, at.x - last.x) * 180) / Math.PI + 360) % 360)}°`;
      const label = new CSS2DObject(el);
      label.position.copy(s === 'outline' ? toWorld(p, last.clone().add(at).multiplyScalar(0.5)) : toWorld(p, at)).addScaledVector(p.normal, 4 * wpp);
      v.toolLayer.add(label);
    }
    v.invalidate();
  };

  const reset = () => {
    plane = null;
    pts = [];
    closing = false;
    aim = null;
    clearTyped();
    syncBar();
  };

  /** Cuts the parts the drawing crosses in two: along an open line or curve, or round a closed shape. */
  const slice = () => {
    const p = plane;
    const s = shape.get();
    const open = multi() && !closing;
    const line = s === 'outline' ? pts : s === 'curve' ? (open ? smoothPath(pts) : smoothRing(pts)) : outline(at);
    if (!p || line.length < (open ? 2 : 3)) {
      toast(multi() ? 'Click at least two points to slice along.' : 'Click once more to finish.');
      return;
    }
    if (!open && Math.abs(ShapeUtils.area(line)) < 1e-3) {
      toast('That shape has no area. Draw around a space, or press Enter to slice along an open line.', 'error');
      return;
    }
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    const w = (x: Vector3) => [r(x.x), r(x.y), r(x.z)] as Vec3;
    // the selected parts, or the part it is drawn on; if it crosses neither, whatever it crosses
    const sel = app.store.selection.filter((id) => app.store.doc.nodes[id]);
    const prefer = sel.length ? sel : p.body ? [p.body] : [];
    const res = app.tryApply('Slice', (d) => sliceBodies(d, app.engine, {
      origin: w(p.origin), normal: w(p.normal), xAxis: w(p.u),
      points: line.map((q) => [r(q.x), r(q.y)] as Vec2), closed: !open, bodies: prefer,
    }));
    if (!res) return;
    app.store.select(res.sliced.flatMap((x) => x.pieces));
    reset();
    at = null;
    draw();
    const names = res.sliced.map((x) => x.name);
    const what = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.length} parts`;
    app.setStatus(`Sliced ${what} into two pieces${names.length > 1 ? ' each' : ''}. Move them apart with the Move tool, or draw another slice. Esc stops.`);
  };

  const finish = () => {
    if (mode.get() === 'slice') { slice(); return; }
    const p = plane;
    const s = shape.get();
    const ring = s === 'outline' ? pts : s === 'curve' ? smoothRing(pts) : outline(at);
    if (!p || ring.length < 3) {
      toast(multi() ? 'An outline needs at least three points.' : 'Click once more to finish.');
      return;
    }
    let m = mode.get();
    if (m === 'cut' && !p.body) {
      toast('A cut has to be drawn on a part. This one is raised from the ground instead.');
      m = 'add';
    }
    // on the ground there is nothing to add it to
    if (m === 'join' && !p.body) m = 'add';
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    const w = (x: Vector3) => [r(x.x), r(x.y), r(x.z)] as Vec3;
    let points = ring.map((q) => [r(q.x), r(q.y)] as Vec2);
    // a circle as the square round it: the cylinder made from it is centred and sized exactly
    if (s === 'circle' && m !== 'spin' && pts[0] && at) {
      const c = pts[0], rad = c.distanceTo(at);
      points = [[r(c.x - rad), r(c.y - rad)], [r(c.x + rad), r(c.y - rad)], [r(c.x + rad), r(c.y + rad)], [r(c.x - rad), r(c.y + rad)]];
    }
    const area = ShapeUtils.area(ring);
    if (Math.abs(area) < 1e-3) {
      toast('That outline has no area. Draw around a space.', 'error');
      return;
    }
    const name = s === 'rect' ? (m === 'cut' ? 'Pocket' : 'Drawn block') : s === 'circle' ? (m === 'cut' ? 'Round pocket' : 'Drawn disc') : undefined;
    const label = m === 'cut' ? 'Cut a drawn outline' : m === 'spin' ? 'Spin a drawn side view' : m === 'join' ? 'Add a drawn outline' : 'Raise a drawn outline';
    let joined = '';
    const res = app.tryApply(label, (d) => {
      if (m === 'spin') return { id: buildSpun(d, { origin: w(p.origin), normal: w(p.normal), xAxis: w(p.u), points, name: s === 'circle' ? 'Spun ring' : undefined }).id, body: null };
      const made = buildOutline(d, {
        origin: w(p.origin), normal: w(p.normal), xAxis: w(p.u),
        points, height: height.get(), mode: m === 'cut' ? 'cut' : 'add', body: p.body ?? undefined, name,
        corner_radius: s === 'circle' || s === 'curve' ? 0 : radius.get(),
        as: s === 'rect' ? 'rect' : s === 'circle' ? 'circle' : undefined,
      });
      if (m !== 'join' || !p.body || !d.nodes[p.body]) return made;
      const target = topLevelOf(d, p.body);
      joined = d.nodes[target].name;
      return { id: made.id, body: combineBodies(d, app.engine, 'union', [target, made.id]).id };
    });
    if (!res) return;
    app.store.select([res.body ?? res.id]);
    reset();
    at = null;
    draw();
    app.setStatus(m === 'cut'
      ? `Cut ${fmt(height.get())} mm deep. Draw another, or Esc to stop. Its outline is under Parts if you want to change it.`
      : m === 'spin' ? 'Spun into a round part. Change its outline in Properties, or draw another. Esc stops.'
        : joined ? `Added ${fmt(height.get())} mm onto ${joined}, as one solid. Draw another, or Esc to stop. Its outline is under Parts if you want to change it.`
          : `Raised ${fmt(height.get())} mm. Drag its faces with Push/pull or change its sizes in Properties. Draw another, or Esc to stop.`);
  };

  /** Enter in a size box: finishes the rectangle or circle, or puts down the outline's next corner. */
  const commitTyped = () => {
    const s = shape.get();
    (document.activeElement as HTMLElement | null)?.blur();
    if (s === 'outline') {
      const last = pts[pts.length - 1];
      if (!last) { app.setStatus('Click where the outline starts, then type the length of each side.'); return; }
      const p = constrain(null);
      if (p && p.distanceTo(last) > 1e-6) {
        pts.push(p);
        clearTyped();
        syncBar();
      }
      at = aim ? constrain(aim) : null;
      draw();
      app.setStatus(tool.hint());
      return;
    }
    if (!pts.length) {
      draw();
      app.setStatus(locked() ? `Click where the ${s === 'rect' ? 'corner' : 'middle'} goes.` : tool.hint());
      return;
    }
    at = constrain(null);
    if (!at || at.distanceTo(pts[0]) < 1e-6) { app.setStatus(tool.hint()); return; }
    finish();
  };

  /** A box in the bar for a size: empty follows the pointer. Takes sums and units (2*12.5, 1in). */
  const dimField = (label: string, unit: string, title: string, set: (v: number | null) => void, angle = false) => {
    const input = h('input', { type: 'text', inputmode: 'decimal', class: 'tool-num', placeholder: '–', style: 'width:58px', 'aria-label': label, title, autocomplete: 'off' });
    const read = (): number | null | undefined => {
      if (!input.value.trim()) return null;
      try { return angle ? evalNumber(input.value) : evalLength(input.value); } catch { return undefined; }
    };
    input.addEventListener('input', () => {
      const v = read();
      if (v === undefined) return;
      set(v);
      at = plane ? constrain(aim) : at;
      draw();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const v = read();
        if (v === undefined) { toast(`Type a number for the ${label.toLowerCase()}, like 25 or 2*12.5.`, 'error'); return; }
        set(v);
        commitTyped();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        input.blur();
      }
    });
    const el = h('label', { class: 'tool-field' }, h('span', {}, label), input, h('span', { class: 'tool-unit' }, unit));
    return { el, input, clear: () => { input.value = ''; } };
  };
  const pos = (v: number | null) => (v !== null && v > 0 ? v : 0);
  const diaField = dimField('Diameter', 'mm', 'Type the circle\'s diameter and press Enter, or leave it empty to drag it', (v) => { typed.d = pos(v); });
  const widthField = dimField('Width', 'mm', 'Along the drawing\'s X. Empty follows the pointer', (v) => { typed.w = pos(v); });
  const depthField = dimField('Depth', 'mm', 'Along the drawing\'s Y. Empty follows the pointer', (v) => { typed.dep = pos(v); });
  const lengthField = dimField('Length', 'mm', 'The next side\'s length; Enter puts the corner down', (v) => { typed.len = pos(v); });
  const angleField = dimField('Angle', '°', 'The next side\'s direction: 0 along X, 90 along Y. Empty follows the pointer', (v) => { typed.ang = v === null ? NaN : v; }, true);
  function clearTyped() {
    typed.d = typed.w = typed.dep = typed.len = 0;
    typed.ang = NaN;
    for (const f of [diaField, widthField, depthField, lengthField, angleField]) f?.clear();
  }

  const shapeSeg = segmented('Shape', [
    ['outline', 'Outline', 'Straight sides: click corner after corner'],
    ['curve', 'Curve', 'A smooth curve through the points you click, for rounded and irregular shapes'],
    ['rect', 'Rectangle', 'Two opposite corners'], ['circle', 'Circle', 'The middle, then the edge']],
    shape.get, (v) => { shape.set(v); reset(); draw(); app.setStatus(tool.hint()); });
  const modeSeg = segmented('Then', [
    ['join', 'Add on', 'Raise it and join it onto the part it is drawn on, as one solid (on the ground it is a new part)'],
    ['add', 'New part', 'Raise it as a separate part'],
    ['cut', 'Cut in', 'Cut it into the part it is drawn on'],
    ['spin', 'Spin', 'Draw half a side view; it is turned about its left-most edge into a round part, like on a lathe'],
    ['slice', 'Slice', 'Cut the parts it crosses into two pieces: along a line or curve (press Enter to finish it open), or round a closed shape']],
    mode.get, (v) => { mode.set(v); syncBar(); draw(); app.setStatus(tool.hint()); });
  const heightField = numberField('Height', 'mm', height.get, (v) => { if (v > 0) height.set(v); app.setStatus(tool.hint()); }, { min: 0.2, step: 1, width: 58 });
  const radiusField = numberField('Round corners', 'mm', radius.get, (v) => radius.set(v), { min: 0, step: 0.5, width: 52 });
  const finishBtn = h('button', { class: 'btn small primary', type: 'button', onclick: () => finish() }, 'Finish');
  const undoBtn = h('button', { class: 'btn small', type: 'button', title: 'Remove the last point (Backspace)', onclick: () => { tool.back!(); } }, 'Undo point');
  function syncBar() {
    const s = shape.get();
    diaField.el.hidden = s !== 'circle';
    widthField.el.hidden = depthField.el.hidden = s !== 'rect';
    lengthField.el.hidden = angleField.el.hidden = s !== 'outline';
    finishBtn.hidden = undoBtn.hidden = !multi();
    const slicing = mode.get() === 'slice';
    finishBtn.disabled = pts.length < (slicing ? 2 : 3);
    finishBtn.textContent = slicing ? 'Slice' : 'Finish';
    finishBtn.title = slicing ? 'Slice along the line as drawn (Enter)' : 'Close the outline and make it (Enter)';
    undoBtn.disabled = !pts.length;
    const flat = mode.get() === 'spin' || slicing;
    heightField.el.hidden = flat;
    radiusField.el.hidden = flat || shape.get() === 'circle' || shape.get() === 'curve';
  }

  const tool: BuildTool & { startShape?: DrawShape; startMode?: DrawMode } = {
    kind: 'draw',
    label: 'Draw',
    cursor: 'crosshair',
    bar: h('div', { class: 'tool-controls' }, shapeSeg.el, diaField.el, widthField.el, depthField.el, lengthField.el, angleField.el, modeSeg.el, heightField.el, radiusField.el, undoBtn, finishBtn),
    hint() {
      const s = shape.get();
      const m = mode.get();
      const then = m === 'slice' ? 'cut out of the parts it crosses, as separate pieces'
        : m === 'cut' ? `cut ${fmt(height.get())} mm into the part`
        : m === 'spin' ? 'spun about its left-most edge into a round part'
          : m === 'join' ? `raised ${fmt(height.get())} mm and joined onto the part it is on`
            : `raised ${fmt(height.get())} mm`;
      if (!pts.length) {
        const where = app.workPlane ? `Click on the grid on ${app.workPlane.label}` : 'Click on the ground or on a flat face';
        if (m === 'slice' && multi()) return `${where} to start a slice line across the part. Click along where it should cut, then press Enter or double-click to cut along it; or click the first point again to cut round a closed shape. Esc stops.`;
        if (m === 'spin' && multi()) return `${where} to start half a side view, with the axis it turns about on its left. On the ground or a top face it stands up: the drawing's far edge becomes its top. Esc stops.`;
        return s === 'outline' ? `${where} to start an outline (${then}). Esc stops.`
          : s === 'curve' ? `${where} for the first point of a curve (${then}). Esc stops.`
          : s === 'rect' ? (locked() ? `${where} to put the ${fmt(typed.w)} × ${fmt(typed.dep)} mm rectangle there by its corner. Esc stops.` : `${where} for one corner of the rectangle, or type its width and depth first. Esc stops.`)
          : locked() ? `${where} to put the Ø${fmt(typed.d)} mm circle there. Esc stops.` : `${where} for the middle of the circle, or type its diameter first. Esc stops.`;
      }
      if (!multi()) return `Click to finish the ${s === 'rect' ? 'rectangle' : 'circle'}, or type its ${s === 'rect' ? 'width and depth (Tab between them)' : 'diameter'} and press Enter; it will be ${then}. Esc starts again.`;
      if (m === 'slice') {
        return pts.length < 2
          ? `Click the next point of the ${s === 'curve' ? 'curve' : 'line'}. Backspace undoes a point.`
          : `Press Enter or double-click to cut along it: it carries straight on past its ends, so it cuts right across. Or click more points, or the first point to cut round a closed shape.`;
      }
      if (s === 'curve') {
        return pts.length < 3
          ? 'Click the next point: the curve passes smoothly through every one. Backspace undoes a point.'
          : `Click more points to shape the curve, or the first point to close it (Enter or double-click also close it). It will be ${then}.`;
      }
      return pts.length < 3
        ? 'Click the next corner, or type the side\'s length (and Tab to its angle) and press Enter. Shift keeps to 15° steps, Alt turns off the grid. Backspace undoes a point.'
        : `Click the next corner or type a length, or click the first point to close (Enter or double-click also close it). It will be ${then}.`;
    },
    move(e, hit) {
      if (!plane) {
        candidate = planeFor(hit);
        const q = onPlane(candidate, e);
        at = q ? snap(candidate, q, e) : null;
        aim = at;
      } else {
        const q = onPlane(plane, e);
        const p = q ? snap(plane, q, e) : null;
        if (p) aim = p;
        at = constrain(p);
      }
      draw();
    },
    click(e, hit) {
      if (!plane) {
        plane = planeFor(hit);
        const q = onPlane(plane, e);
        if (!q) { plane = null; return; }
        pts = [snap(plane, q, e)];
        // its sizes all typed: one click puts it there
        if (locked()) {
          if (shape.get() === 'rect') aim = pts[0].clone().add(new Vector2(1, 1));
          at = constrain(null);
          finish();
          return;
        }
        at = constrain(pts[0].clone());
        syncBar();
        draw();
        app.setStatus(tool.hint());
        return;
      }
      const q = onPlane(plane, e);
      if (!q) return;
      const snapped = snap(plane, q, e);
      const p = constrain(snapped) ?? snapped;
      if (!multi()) {
        at = p;
        if (p.distanceTo(pts[0]) < 1e-6) return;
        finish();
        return;
      }
      if (closing) { finish(); return; }
      const last = pts[pts.length - 1];
      if (last && last.distanceTo(p) < 1e-6) {
        if (pts.length >= (mode.get() === 'slice' ? 2 : 3)) finish();
        return;
      }
      pts.push(p);
      clearTyped();
      syncBar();
      draw();
      app.setStatus(tool.hint());
    },
    dblclick() {
      if (multi() && pts.length >= (mode.get() === 'slice' ? 2 : 3)) finish();
    },
    leave() {
      // the drawing stays, held where the pointer last was, while a size is typed in the bar
      if (plane) at = constrain(aim);
      else { at = null; candidate = null; }
      draw();
    },
    back() {
      if (!pts.length) return false;
      if (multi()) pts.pop(); else pts = [];
      if (!pts.length) plane = null;
      syncBar();
      draw();
      app.setStatus(tool.hint());
      return true;
    },
    key(e) {
      // typing a number goes to the size box for what is being drawn
      if (/^[0-9.]$/.test(e.key)) {
        const s = shape.get();
        const f = s === 'circle' ? diaField : s === 'rect' ? widthField : s === 'outline' && pts.length ? lengthField : null;
        if (f) {
          f.input.focus();
          f.input.value = e.key;
          f.input.dispatchEvent(new Event('input'));
          return true;
        }
      }
      if (e.key === 'Enter') { if (pts.length) finish(); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { tool.back!(); return true; }
      return false;
    },
    refresh() {
      // Line (L), Rectangle (R) and Circle (C) start the tool with that shape
      if (tool.startShape) {
        if (tool.startShape !== shape.get()) { shape.set(tool.startShape); reset(); shapeSeg.update(); }
        tool.startShape = undefined;
      }
      if (tool.startMode) {
        if (tool.startMode !== mode.get()) { mode.set(tool.startMode); modeSeg.update(); }
        tool.startMode = undefined;
      }
      syncBar();
    },
    stop() { reset(); at = null; candidate = null; },
  };
  syncBar();
  return tool;
}
