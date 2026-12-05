/**
 * Draw: click points on the ground or on a flat face to draw an outline, then
 * close it (click the first point, double-click or Enter) to raise it into a
 * solid or cut it into the part it was drawn on. Rectangles and circles take
 * two clicks. Points snap to the grid, along the axes, and to 15° with Shift.
 */
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial, ShapeUtils, Vector2, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import type { Vec2, Vec3 } from '../core/types';
import { buildOutline } from '../core/build';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { dot, rod } from './edges-tool';
import { numberField, segmented, setting, type BuildTool } from './tool';

const fmt = (v: number) => String(Math.round(v * 10) / 10);
export type DrawShape = 'outline' | 'rect' | 'circle';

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
  const mode = setting<'add' | 'cut'>('draw.mode', 'add');
  const height = setting('draw.height', 10);
  const radius = setting('draw.radius', 0);
  let plane: Plane | null = null;
  let pts: Vector2[] = [];
  let at: Vector2 | null = null;
  let closing = false;
  /** Where the pointer would start a drawing, before the first click. */
  let candidate: Plane | null = null;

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
    if (shape.get() === 'outline' && pts.length >= 3 && screen(pts[0]).distanceTo(mouse) < 12) {
      closing = true;
      return pts[0].clone();
    }
    const last = pts[pts.length - 1];
    if (last && shape.get() === 'outline') {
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
    if (s === 'outline') return cur && !closing ? [...pts, cur] : [...pts];
    if (!pts.length || !cur) return [...pts];
    const a = pts[0];
    if (s === 'rect') return [a, new Vector2(cur.x, a.y), cur, new Vector2(a.x, cur.y)];
    const r = a.distanceTo(cur);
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
    const closed = shape.get() !== 'outline' || closing;
    for (let i = 0; i + 1 < W.length; i++) v.toolLayer.add(rod(W[i], W[i + 1], 1.4 * wpp, COLORS.dykem, i + 2 === W.length && shape.get() === 'outline' && !closing && at ? 0.7 : 1));
    if (W.length > 2 && closed) v.toolLayer.add(rod(W[W.length - 1], W[0], 1.4 * wpp));
    if (shape.get() === 'outline') {
      pts.forEach((q, i) => v.toolLayer.add(dot(toWorld(p, q), (i === 0 && closing ? 6 : 3.5) * wpp)));
      if (at && !closing) v.toolLayer.add(dot(toWorld(p, at), 3 * wpp, COLORS.dykemSoft));
    } else if (pts[0]) v.toolLayer.add(dot(toWorld(p, pts[0]), 3.5 * wpp));
    else if (at) v.toolLayer.add(dot(toWorld(p, at), 3 * wpp, COLORS.dykemSoft));
    // a see-through fill once it has an inside
    if (ring.length >= 3) {
      const tris = ShapeUtils.triangulateShape(ring, []);
      const pos: number[] = [];
      for (const t of tris) for (const i of t) pos.push(W[i].x, W[i].y, W[i].z);
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      const fill = new Mesh(g, new MeshBasicMaterial({ color: mode.get() === 'cut' ? COLORS.cut : COLORS.dykem, transparent: true, opacity: 0.18, side: DoubleSide, depthTest: false }));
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
    if (at && last && !closing) {
      const el = document.createElement('div');
      el.className = 'dim-label tool-tag';
      const s = shape.get();
      el.textContent = s === 'rect' ? `${fmt(Math.abs(at.x - last.x))} × ${fmt(Math.abs(at.y - last.y))} mm`
        : s === 'circle' ? `Ø${fmt(2 * at.distanceTo(last))} mm`
        : `${fmt(at.distanceTo(last))} mm`;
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
    syncBar();
  };

  const finish = () => {
    const p = plane;
    const ring = shape.get() === 'outline' ? pts : outline(at);
    if (!p || ring.length < 3) {
      toast(shape.get() === 'outline' ? 'An outline needs at least three points.' : 'Click once more to finish.');
      return;
    }
    let m = mode.get();
    if (m === 'cut' && !p.body) {
      toast('A cut has to be drawn on a part. This one is raised from the ground instead.');
      m = 'add';
    }
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    const w = (x: Vector3) => [r(x.x), r(x.y), r(x.z)] as Vec3;
    const points = ring.map((q) => [r(q.x), r(q.y)] as Vec2);
    const area = ShapeUtils.area(ring);
    if (Math.abs(area) < 1e-3) {
      toast('That outline has no area. Draw around a space.', 'error');
      return;
    }
    const name = shape.get() === 'rect' ? (m === 'cut' ? 'Pocket' : 'Drawn block') : shape.get() === 'circle' ? (m === 'cut' ? 'Round pocket' : 'Drawn disc') : undefined;
    const res = app.tryApply(m === 'cut' ? 'Cut a drawn outline' : 'Raise a drawn outline', (d) => buildOutline(d, {
      origin: w(p.origin), normal: w(p.normal), xAxis: w(p.u),
      points, height: height.get(), mode: m, body: p.body ?? undefined, name,
      corner_radius: shape.get() === 'circle' ? 0 : radius.get(),
    }));
    if (!res) return;
    app.store.select([res.body ?? res.id]);
    reset();
    at = null;
    draw();
    app.setStatus(m === 'cut'
      ? `Cut ${fmt(height.get())} mm deep. Draw another, or Esc to stop. Its outline is under Parts if you want to change it.`
      : `Raised ${fmt(height.get())} mm. Drag its faces with Push/pull or change it in Properties. Draw another, or Esc to stop.`);
  };

  const shapeSeg = segmented('Shape', [['outline', 'Outline', 'Click corner after corner'], ['rect', 'Rectangle', 'Two opposite corners'], ['circle', 'Circle', 'The middle, then the edge']],
    shape.get, (v) => { shape.set(v); reset(); draw(); app.setStatus(tool.hint()); });
  const modeSeg = segmented('Then', [['add', 'Raise', 'Make a new solid from it'], ['cut', 'Cut in', 'Cut it into the part it is drawn on']],
    mode.get, (v) => { mode.set(v); draw(); app.setStatus(tool.hint()); });
  const heightField = numberField('Height', 'mm', height.get, (v) => { if (v > 0) height.set(v); app.setStatus(tool.hint()); }, { min: 0.2, step: 1, width: 58 });
  const radiusField = numberField('Round corners', 'mm', radius.get, (v) => radius.set(v), { min: 0, step: 0.5, width: 52 });
  const finishBtn = h('button', { class: 'btn small primary', type: 'button', onclick: () => finish() }, 'Finish');
  const undoBtn = h('button', { class: 'btn small', type: 'button', title: 'Remove the last point (Backspace)', onclick: () => { tool.back!(); } }, 'Undo point');
  function syncBar() {
    const isOutline = shape.get() === 'outline';
    finishBtn.hidden = undoBtn.hidden = !isOutline;
    finishBtn.disabled = pts.length < 3;
    undoBtn.disabled = !pts.length;
    radiusField.el.hidden = shape.get() === 'circle';
  }

  const tool: BuildTool & { startShape?: DrawShape } = {
    kind: 'draw',
    label: 'Draw',
    cursor: 'crosshair',
    bar: h('div', { class: 'tool-controls' }, shapeSeg.el, modeSeg.el, heightField.el, radiusField.el, undoBtn, finishBtn),
    hint() {
      const s = shape.get();
      const then = mode.get() === 'cut' ? `cut ${fmt(height.get())} mm into the part` : `raised ${fmt(height.get())} mm`;
      if (!pts.length) {
        const where = app.workPlane ? `Click on the grid on ${app.workPlane.label}` : 'Click on the ground or on a flat face';
        return s === 'outline' ? `${where} to start an outline (${then}). Esc stops.`
          : s === 'rect' ? `${where} for one corner of the rectangle. Esc stops.`
          : `${where} for the middle of the circle. Esc stops.`;
      }
      if (s !== 'outline') return `Click to finish the ${s === 'rect' ? 'rectangle' : 'circle'}; it will be ${then}. Esc starts again.`;
      return pts.length < 3
        ? 'Click the next corner. Shift keeps to 15° steps, Alt turns off the grid. Backspace undoes a point.'
        : `Click the next corner, or the first point to close (Enter or double-click also close it). It will be ${then}.`;
    },
    move(e, hit) {
      if (!plane) {
        candidate = planeFor(hit);
        const q = onPlane(candidate, e);
        at = q ? snap(candidate, q, e) : null;
      } else {
        const q = onPlane(plane, e);
        at = q ? snap(plane, q, e) : null;
      }
      draw();
    },
    click(e, hit) {
      if (!plane) {
        plane = planeFor(hit);
        const q = onPlane(plane, e);
        if (!q) { plane = null; return; }
        pts = [snap(plane, q, e)];
        at = pts[0].clone();
        syncBar();
        draw();
        app.setStatus(tool.hint());
        return;
      }
      const q = onPlane(plane, e);
      if (!q) return;
      const p = snap(plane, q, e);
      if (shape.get() !== 'outline') {
        at = p;
        if (p.distanceTo(pts[0]) < 1e-6) return;
        finish();
        return;
      }
      if (closing) { finish(); return; }
      const last = pts[pts.length - 1];
      if (last && last.distanceTo(p) < 1e-6) {
        if (pts.length >= 3) finish();
        return;
      }
      pts.push(p);
      syncBar();
      draw();
      app.setStatus(tool.hint());
    },
    dblclick() {
      if (shape.get() === 'outline' && pts.length >= 3) finish();
    },
    leave() { at = null; candidate = null; draw(); },
    back() {
      if (!pts.length) return false;
      if (shape.get() === 'outline') pts.pop(); else pts = [];
      if (!pts.length) plane = null;
      syncBar();
      draw();
      app.setStatus(tool.hint());
      return true;
    },
    key(e) {
      if (e.key === 'Enter') { finish(); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { tool.back!(); return true; }
      return false;
    },
    refresh() {
      // Line (L), Rectangle (R) and Circle (C) start the tool with that shape
      if (tool.startShape) {
        if (tool.startShape !== shape.get()) { shape.set(tool.startShape); reset(); shapeSeg.update(); }
        tool.startShape = undefined;
      }
      syncBar();
    },
    stop() { reset(); at = null; candidate = null; },
  };
  syncBar();
  return tool;
}
