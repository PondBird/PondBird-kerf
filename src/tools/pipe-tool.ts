/**
 * Pipe: click points to lay a route (on the ground, a face or the work grid), and
 * a round pipe follows it: a smooth curve through the points, straight runs with
 * bends of a set radius, or sharp mitred corners. The bar sets its diameter, wall
 * (0 makes a solid rod), ends (open, sealed or domed) and the height of the next
 * point above the surface, so a route can climb and turn in 3D. Enter, a
 * double-click or Finish makes it; it stays editable in Properties. With Bend on,
 * the line that is drawn is bent instead (see bend-editor.ts), each bend with its
 * own radius and angle.
 */
import { Vector2, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import type { PathCorners, PipeEnds, Vec3 } from '../core/types';
import { addPart, normalizeParams } from '../core/doc';
import type { BendLine } from '../core/bends';
import { centreLine, pathLength, sharpestTurn } from '../core/curves';
import { pipeSolid } from '../core/kernel';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { createBendEditor } from './bend-editor';
import { tubeMesh } from './bend-preview';
import { dot, rod } from './edges-tool';
import { numberField, segmented, setting, type BuildTool } from './tool';

const fmt = (v: number) => String(Math.round(v * 10) / 10);

interface Plane {
  origin: Vector3;
  normal: Vector3;
  u: Vector3;
  v: Vector3;
  step?: number;
}

export function createPipeTool(app: App): BuildTool {
  const diameter = setting('pipe.diameter', 10);
  const wall = setting('pipe.wall', 1.5);
  const ends = setting<PipeEnds>('pipe.ends', 'open');
  const corners = setting<PathCorners>('pipe.corners', 'smooth');
  const bendRadius = setting('pipe.bend', 20);
  /** Height of the next point's underside above the surface the route started on. */
  let lift = 0;
  let plane: Plane | null = null;
  let candidate: Plane | null = null;
  /** The route so far, in world space: centre-line points. */
  let pts: Vector3[] = [];
  /** The radius of the bend at each point between the ends. */
  let radii: number[] = [];
  let at: Vector3 | null = null;
  /** The pointer's last place on the plane, before the height is added. */
  let flat: Vector2 | null = null;

  const vp = () => app.viewport;
  const R = () => diameter.get() / 2;
  const grid = (p: Plane) => p.step ?? Math.max(0.5, app.viewport.snap.move || 1);

  const planeFor = (hit: ToolHit | null): Plane => {
    const wp = app.workPlane;
    if (wp) return { origin: new Vector3(...wp.origin), normal: new Vector3(...wp.normal), u: new Vector3(...wp.u), v: new Vector3(...wp.v), step: wp.step };
    if (hit?.face) {
      const N = hit.normal.clone();
      const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((a) => a.transformDirection(hit.matrix));
      const u = axes.map((a) => a.clone().addScaledVector(N, -a.dot(N))).sort((a, b) => b.lengthSq() - a.lengthSq())[0].normalize();
      return { origin: hit.point.clone(), normal: N, u, v: new Vector3().crossVectors(N, u) };
    }
    return { origin: new Vector3(), normal: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0) };
  };

  /** Where the pointer is on the plane, snapped: to the grid (Alt frees it), and to 15° steps from the last point with Shift. */
  const pointer = (p: Plane, e: { offsetX: number; offsetY: number; shiftKey?: boolean; altKey?: boolean }): Vector2 | null => {
    const w = vp().rayOnPlane(e, p.origin, p.normal);
    if (!w) return null;
    const d = w.sub(p.origin);
    const q = new Vector2(d.dot(p.u), d.dot(p.v));
    const g = grid(p);
    const last = pts[pts.length - 1];
    if (last && e.shiftKey) {
      const l = last.clone().sub(p.origin);
      const from = new Vector2(l.dot(p.u), l.dot(p.v));
      const dd = q.clone().sub(from);
      if (dd.length() > 1e-6) {
        const step = Math.PI / 12;
        const a = Math.round(Math.atan2(dd.y, dd.x) / step) * step;
        const len = e.altKey ? dd.length() : Math.round(dd.length() / g) * g;
        return new Vector2(from.x + len * Math.cos(a), from.y + len * Math.sin(a));
      }
    }
    if (e.altKey) return q;
    return new Vector2(Math.round(q.x / g) * g, Math.round(q.y / g) * g);
  };

  /** The centre-line point over a place on the plane: the pipe's underside `lift` above it. */
  const lifted = (p: Plane, q: Vector2) => p.origin.clone().addScaledVector(p.u, q.x).addScaledVector(p.v, q.y).addScaledVector(p.normal, R() + lift);

  const params = (route: Vector3[]) => {
    const o = route[0];
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    return {
      path: route.map((q) => [r(q.x - o.x), r(q.y - o.y), r(q.z - o.z)] as Vec3),
      diameter: diameter.get(), wall: wall.get(), ends: ends.get(), corners: corners.get(), bend_radius: bendRadius.get(),
      ...(corners.get() === 'bend' ? { bend_radii: [...radii] } : {}),
    };
  };

  /** Whether the route bends tighter than the pipe can (its inside would fold over). */
  const tooTight = (route: Vec3[]) => {
    if (route.length < 3) return false;
    if (corners.get() === 'sharp') return sharpestTurn(route) > 120;
    return centreLine(route, corners.get(), eachRadius(route.length), diameter.get()).tightest < R() * 0.999;
  };
  /** A radius for every corner of a route of n points, with the pointer's next point among them. */
  const eachRadius = (n: number) => Array.from({ length: Math.max(1, n - 2) }, (_, i) => radii[i] ?? bendRadius.get());
  const fillRadii = () => { radii = pts.length > 2 ? eachRadius(pts.length) : []; };

  const bends = createBendEditor({
    app,
    line: () => (plane && pts.length >= 2 ? { pts: pts.map((q) => q.toArray() as Vec3), radii: [...radii] } : null),
    change(line: BendLine) { pts = line.pts.map((q) => new Vector3(...q)); radii = [...line.radii]; },
    redraw: () => draw(),
    frame() {
      const p = plane ?? { origin: new Vector3(), normal: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0) };
      return { ...p, origin: p.origin.clone().addScaledVector(p.normal, R()) };
    },
    flat: false,
    grid: () => (plane ? grid(plane) : 1),
    radius: bendRadius,
    least: () => R(),
    word: 'Bend radius',
    shown: () => corners.get() === 'bend',
  });
  /** The route is there to be bent: the pointer works on it rather than adding to it. */
  const bending = () => bends.active && pts.length >= 2;

  const draw = () => {
    const v = vp();
    v.clearToolLayer();
    const p = plane ?? candidate;
    if (!p) return;
    const route = at ? [...pts, at] : [...pts];
    const ref = route[0] ?? at ?? p.origin;
    const wpp = v.worldPerPixel(ref);
    const raw = route.map((q) => [q.x, q.y, q.z] as Vec3);
    if (raw.length >= 2) {
      const tight = tooTight(raw);
      const { path } = centreLine(raw, corners.get(), eachRadius(raw.length), diameter.get());
      const mesh = tubeMesh(path, R(), tight ? COLORS.cut : COLORS.dykem);
      if (mesh) v.toolLayer.add(mesh);
      for (let i = 0; i + 1 < path.length; i++) {
        const a = new Vector3(...path[i]), b = new Vector3(...path[i + 1]);
        v.toolLayer.add(rod(a, b, 0.7 * wpp, tight ? COLORS.cut : COLORS.dykem, i + 1 >= path.length - 1 && at ? 0.6 : 0.9));
      }
    }
    // the route's points, each with a stalk down to the surface when it is raised
    route.forEach((q, i) => {
      const last = i === route.length - 1 && at;
      if (!bending()) v.toolLayer.add(dot(q, (last ? 3 : 3.5) * wpp, last ? COLORS.dykemSoft : COLORS.dykem));
      const h0 = q.clone().sub(p.origin).dot(p.normal) - R();
      if (Math.abs(h0) > 1e-3) v.toolLayer.add(rod(q, q.clone().addScaledVector(p.normal, -(h0 + R())), 0.6 * wpp, COLORS.dykemSoft, 0.7));
    });
    if (bending()) bends.draw();
    if (at) {
      const el = document.createElement('div');
      el.className = 'dim-label tool-tag';
      const last = pts[pts.length - 1];
      const bits = [`Ø${fmt(diameter.get())}`];
      if (last) bits.push(`${fmt(at.distanceTo(last))} mm`, `route ${fmt(pathLength(raw))} mm`);
      if (lift) bits.push(`${lift > 0 ? '↑' : '↓'}${fmt(Math.abs(lift))} mm`);
      if (raw.length >= 3 && tooTight(raw)) bits.push(corners.get() === 'sharp' ? 'corner too sharp' : 'bend too tight');
      el.textContent = bits.join(' · ');
      const label = new CSS2DObject(el);
      label.position.copy(at).addScaledVector(p.normal, R() + 4 * wpp);
      label.center.set(-0.1, 1.3);
      v.toolLayer.add(label);
    }
    v.invalidate();
  };

  const reset = () => {
    plane = null;
    pts = [];
    radii = [];
    bends.reset();
    syncBar();
  };

  const finish = () => {
    if (pts.length < 2) { toast('Click at least two points for the pipe to run between.'); return; }
    const p = params(pts);
    // build it first, so a route it cannot follow is explained before anything is added
    try {
      const m = pipeSolid(normalizeParams('pipe', p));
      m.delete();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
      return;
    }
    const o = pts[0];
    const r = (x: number) => Math.round(x * 1e4) / 1e4;
    const solid = !(wall.get() > 0);
    const id = app.tryApply(solid ? 'Draw a rod' : 'Draw a pipe', (d) => addPart(d, {
      shape: 'pipe', name: solid ? 'Rod' : 'Pipe', params: p, position: [r(o.x), r(o.y), r(o.z)],
    }));
    if (!id) return;
    const length = pathLength(centreLine(p.path, corners.get(), eachRadius(pts.length), diameter.get()).path);
    app.store.select([id]);
    reset();
    at = null;
    lift = 0;
    liftField.update();
    draw();
    app.setStatus(`Made a ${fmt(length)} mm ${solid ? 'rod' : 'pipe'}. Change its size, wall, ends, corners or route in Properties. Draw another, or Esc to stop.`);
  };

  const setLift = (v: number) => {
    lift = v;
    liftField.update();
    if (plane && flat) at = lifted(plane, flat);
    draw();
  };

  const diaField = numberField('Diameter', 'mm', diameter.get, (v) => {
    if (!(v > 0)) return;
    diameter.set(v);
    // no bend tighter than the pipe can take
    if (bendRadius.get() < v / 2) bendRadius.set(v / 2);
    radii = radii.map((r) => Math.max(r, v / 2));
    bends.sync();
    if (wall.get() * 2 >= v) { wall.set(Math.round(v * 0.15 * 10) / 10); wallField.update(); }
    draw();
  }, { min: 0.5, step: 1, width: 56 });
  const wallField = numberField('Wall', 'mm', wall.get, (v) => {
    if (v * 2 >= diameter.get()) { toast(`The wall must be less than half the diameter (${fmt(diameter.get() / 2)} mm). 0 makes a solid rod.`, 'error'); wallField.update(); return; }
    wall.set(v);
    app.setStatus(tool.hint());
  }, { min: 0, step: 0.5, width: 50 });
  wallField.el.title = 'Wall thickness. 0 makes a solid rod';
  const endsSeg = segmented('Ends', [
    ['open', 'Open', 'Open ends, like a length of tube'],
    ['closed', 'Sealed', 'Ends closed by a disc as thick as the wall'],
    ['round', 'Domed', 'Rounded ends, like a capsule'],
  ], ends.get, (v) => { ends.set(v); draw(); });
  const cornersSeg = segmented('Corners', [
    ['smooth', 'Smooth', 'A smooth curve through every point (a spline)'],
    ['bend', 'Bends', 'Straight runs between the points, joined by bends of the radius you set'],
    ['sharp', 'Sharp', 'Straight runs meeting at mitred corners'],
  ], corners.get, (v) => { corners.set(v); if (v !== 'bend') { bends.setActive(false); lineSeg.update(); } syncBar(); draw(); app.setStatus(tool.hint()); });
  const lineSeg = segmented<'draw' | 'bend'>('Line', [
    ['draw', 'Draw line', 'Click point after point along the route'],
    ['bend', 'Bend', 'Click the line where it should bend and swing the end round, or drag a bend to change it (B)'],
  ], () => (bends.active ? 'bend' : 'draw'), (v) => setBending(v === 'bend'));
  const setBending = (on: boolean) => {
    if (on && corners.get() !== 'bend') { corners.set('bend'); cornersSeg.update(); }
    if (on) { at = null; fillRadii(); }
    bends.setActive(on);
    lineSeg.update();
    syncBar();
    draw();
    app.setStatus(tool.hint());
  };
  const liftField = numberField('Height', 'mm', () => lift, (v) => setLift(v), { min: -10000, step: 1, width: 56 });
  liftField.el.title = 'How far the next point is above the surface the route starts on (0 lies on it). Change it between clicks, or press ↑ and ↓, to climb or drop in 3D';
  const undoBtn = h('button', { class: 'btn small', type: 'button', title: 'Remove the last point (Backspace)', onclick: () => { tool.back!(); } }, 'Undo point');
  const finishBtn = h('button', { class: 'btn small primary', type: 'button', title: 'Make the pipe along the route (Enter)', onclick: () => finish() }, 'Finish');
  function syncBar() {
    bends.sync();
    liftField.el.hidden = undoBtn.hidden = bending();
    undoBtn.disabled = !pts.length;
    finishBtn.disabled = pts.length < 2;
  }

  const tool: BuildTool & { startBend?: boolean } = {
    kind: 'pipe',
    label: 'Pipe',
    cursor: 'crosshair',
    bar: h('div', { class: 'tool-controls' }, diaField.el, wallField.el, endsSeg.el, cornersSeg.el, lineSeg.el, ...bends.controls, liftField.el, undoBtn, finishBtn),
    hint() {
      const what = wall.get() > 0 ? `a Ø${fmt(diameter.get())} mm pipe with a ${fmt(wall.get())} mm wall` : `a Ø${fmt(diameter.get())} mm solid rod`;
      if (!pts.length) {
        const where = app.workPlane ? `Click on the grid on ${app.workPlane.label}` : 'Click on the ground or on a face';
        return `${where} where the route starts, for ${what}. Esc stops.`;
      }
      if (bending()) return `${bends.hint()} Enter makes the ${wall.get() > 0 ? 'pipe' : 'rod'}.`;
      const how = corners.get() === 'smooth' ? 'it curves smoothly through every point' : corners.get() === 'bend' ? `corners get ${fmt(bendRadius.get())} mm bends` : 'corners are mitred';
      return pts.length < 2
        ? `Click the next point (${bends.active ? 'then bend the line between them' : how}). Set Height, or press ↑ ↓, to raise the next point off the surface. Shift keeps to 15°, Alt turns off the grid.`
        : `Click more points, press B to bend the line, or press Enter or double-click to make ${what}. ↑ ↓ change the next point's height. Backspace undoes a point.`;
    },
    move(e, hit) {
      if (bending()) { at = null; bends.move(e); return; }
      if (!plane) {
        candidate = planeFor(hit);
        const q = pointer(candidate, e);
        flat = q;
        at = q ? lifted(candidate, q) : null;
      } else {
        const q = pointer(plane, e);
        if (q) flat = q;
        at = q ? lifted(plane, q) : at;
      }
      draw();
    },
    down: (e) => bending() && bends.down(e),
    drag: (e) => bends.drag(e),
    up(e, moved) { bends.up(e, moved); syncBar(); },
    click(e, hit) {
      if (bending()) { bends.click(e); syncBar(); return; }
      if (!plane) {
        plane = planeFor(hit);
        const q = pointer(plane, e);
        if (!q) { plane = null; return; }
        pts = [lifted(plane, q)];
        flat = q;
        at = pts[0].clone();
        syncBar();
        draw();
        app.setStatus(tool.hint());
        return;
      }
      const q = pointer(plane, e);
      if (!q) return;
      const p = lifted(plane, q);
      const last = pts[pts.length - 1];
      if (last && last.distanceTo(p) < 1e-6) {
        if (pts.length >= 2) finish();
        return;
      }
      pts.push(p);
      fillRadii();
      if (bends.active) at = null;
      syncBar();
      draw();
      app.setStatus(tool.hint());
    },
    dblclick() {
      if (pts.length >= 2 && !bending()) finish();
    },
    leave() {
      if (bending()) { bends.leave(); return; }
      if (!plane) { at = null; candidate = null; }
      draw();
    },
    back() {
      if (bending()) { if (bends.back()) syncBar(); else setBending(false); return true; }
      if (!pts.length) return false;
      pts.pop();
      radii.length = Math.max(0, pts.length - 2);
      if (!pts.length) plane = null;
      syncBar();
      draw();
      app.setStatus(tool.hint());
      return true;
    },
    /** The Bend command, while a route is being drawn: bends that route. */
    bend() { setBending(!bends.active); },
    key(e) {
      if (bending() && bends.key(e)) { syncBar(); return true; }
      if (e.key.toLowerCase() === 'b' && !e.ctrlKey && !e.metaKey) { setBending(!bends.active); return true; }
      if (e.key === 'Enter') { if (pts.length) finish(); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { tool.back!(); return true; }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const g = plane ? grid(plane) : Math.max(0.5, app.viewport.snap.move || 1);
        setLift(Math.round((lift + (e.key === 'ArrowUp' ? 1 : -1) * Math.max(g, 1)) * 100) / 100);
        app.setStatus(`The next point is ${fmt(Math.abs(lift))} mm ${lift >= 0 ? 'above' : 'below'} the surface.`);
        return true;
      }
      return false;
    },
    refresh() {
      diaField.update();
      wallField.update();
      liftField.update();
      endsSeg.update();
      cornersSeg.update();
      syncBar();
    },
    stop() { bends.setActive(false); lineSeg.update(); reset(); at = null; candidate = null; vp().clearToolLayer(); },
  };
  syncBar();
  return tool;
}
