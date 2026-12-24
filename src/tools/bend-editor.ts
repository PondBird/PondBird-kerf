/**
 * Bending a line in the view, for Draw (a bent sheet), Pipe and the Bend tool.
 *
 * Click the line where it should bend and the shorter end swings round with the
 * pointer; a click (or a typed angle) sets it. Dragging the line pulls a bend out
 * of it instead, with both ends staying where they are. Every bend has two
 * handles: the one on the line moves the bend, and the ringed one at the middle of
 * its arc changes the radius. The bar shows the radius and angle of the bend that
 * is picked, to type exactly.
 */
import { Mesh, MeshBasicMaterial, RingGeometry, Vector2, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import type { Vec3 } from '../core/types';
import { shorterEnd, turnAt, withAngle, withBend, withoutBend, type BendLine } from '../core/bends';
import { fitCorners } from '../core/curves';
import { evalLength, evalNumber } from '../core/expr';
import { COLORS } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { dot, rod } from './edges-tool';
import { segmented } from './tool';

const DEG = Math.PI / 180;
const V = (v: Vec3) => new Vector3(v[0], v[1], v[2]);
const A = (v: Vector3): Vec3 => [v.x, v.y, v.z];
const fmt = (v: number) => String(Math.round(v * 10) / 10);
const fine = (v: number) => String(Math.round(v * 100) / 100);
/** The most a line can be bent at one corner. */
const MOST_ANGLE = 170;

export interface BendHost {
  app: App;
  /** The line as it is now, in world space, with the radius of each bend as it is typed. Null when there is nothing to bend yet. */
  line(): BendLine | null;
  /** The line changed. `done`: finished with, rather than still under the pointer. */
  change(line: BendLine, done: boolean): void;
  /** Draws the preview again (it calls `draw` here for the handles). */
  redraw(): void;
  /** The surface it is drawn on: a point on the line's own level, its normal and its two directions. */
  frame(): { origin: Vector3; normal: Vector3; u: Vector3; v: Vector3 };
  /** Whether every bend stays in that surface, as in a sheet seen from its edge. */
  readonly flat: boolean;
  grid(): number;
  /** The radius of a new bend, and the least there can be. */
  radius: { get(): number; set(v: number): void };
  least(): number;
  /** How much larger the drawn line's own radius is than the typed one at a corner (a sheet's inside radius and its outside line). */
  inset?(line: BendLine, corner: number): number;
  /** The radius's name in the bar, and whether it is shown while nothing is being bent. */
  word: string;
  shown(): boolean;
  /** Why the line cannot be made as it is, to show on it. */
  problem?(line: BendLine): string | null;
}

type Grip = { kind: 'run'; run: number; at: Vector3 } | { kind: 'corner' | 'radius' | 'end'; i: number };

export function createBendEditor(host: BendHost) {
  const { app } = host;
  const vp = () => app.viewport;
  let active = false;
  let picked: number | null = null;
  let hover: Grip | null = null;
  /** A bend being made: one end swings about it until it is set. `was` is the line before it. */
  let swing: { i: number; base: BendLine; was: BendLine; axis: Vector3; end: 'head' | 'tail' } | null = null;
  let drag: { grip: Grip; base: BendLine; from: Vector3 | null; r0: number; i: number } | null = null;
  /** In 3D: whether a bend turns along the surface or up off it. */
  let up = false;

  const inset = (line: BendLine, i: number) => host.inset?.(line, i) ?? 0;
  const onLine = (line: BendLine) => line.radii.map((r, k) => r + inset(line, k + 1));
  /** Where each bend's arc is: its corner, its middle, and the point of the line half way round it. */
  const arcs = (line: BendLine) => {
    const { corners } = fitCorners(line.pts, onLine(line));
    return corners.map((c) => {
      const P = V(line.pts[c.index]);
      const start = P.clone().addScaledVector(V(c.along), -c.setback);
      const centre = start.clone().addScaledVector(V(c.inward), c.radius);
      const mid = centre.clone().add(P.clone().sub(centre).normalize().multiplyScalar(c.radius));
      return { i: c.index, corner: P, centre, mid, turn: c.turn, setback: c.setback, radius: c.radius };
    });
  };
  /** The ring that changes a bend's radius: at the middle of its arc, or nearer when that is far off. */
  const ringAt = (a: ReturnType<typeof arcs>[number], share = 1) => {
    const far = 90 * vp().worldPerPixel(a.mid), d = a.centre.distanceTo(a.mid);
    const least = 22 * vp().worldPerPixel(a.mid);
    return a.mid.clone().add(a.centre.clone().sub(a.mid).normalize().multiplyScalar(Math.max(least, Math.min(far, d) * share)));
  };
  /** A ring for each bend, nearer its own bend where it would lie over another one's. */
  const rings = (all: ReturnType<typeof arcs>): Vector3[] => {
    const out: Vector3[] = [];
    for (const a of all) {
      let at = ringAt(a);
      for (const share of [0.6, 0.35]) if (out.some((q) => vp().toScreen(q).distanceTo(vp().toScreen(at)) < 34)) at = ringAt(a, share);
      out.push(at);
    }
    return out;
  };

  /** What is under the pointer: a handle first, then the line. */
  const gripAt = (e: { offsetX: number; offsetY: number }): Grip | null => {
    const line = host.line();
    if (!line || line.pts.length < 2) return null;
    const m = new Vector2(e.offsetX, e.offsetY), px = (p: Vector3) => vp().toScreen(p).distanceTo(m);
    let best: Grip | null = null, near = 13;
    const all = arcs(line), ring = rings(all);
    for (const [k, a] of all.entries()) {
      const r = px(ring[k]);
      if (r < near) { near = r; best = { kind: 'radius', i: a.i }; }
      const c = px(a.mid);
      if (c < near) { near = c; best = { kind: 'corner', i: a.i }; }
    }
    for (const i of [0, line.pts.length - 1]) {
      const d = px(V(line.pts[i]));
      if (d < near) { near = d; best = { kind: 'end', i }; }
    }
    if (best) return best;
    near = 11;
    const g = host.grid();
    for (let run = 0; run + 1 < line.pts.length; run++) {
      const a = V(line.pts[run]), b = V(line.pts[run + 1]), L = a.distanceTo(b);
      // clear of the ends and of the bends there already
      const lo = Math.max(L * 0.02, all.find((x) => x.i === run)?.setback ?? 0), hi = L - Math.max(L * 0.02, all.find((x) => x.i === run + 1)?.setback ?? 0);
      if (hi <= lo) continue;
      let t = 0, d = Infinity;
      for (let k = 0; k <= 80; k++) {
        const s = lo + ((hi - lo) * k) / 80, q = px(a.clone().lerp(b, s / L));
        if (q < d) { d = q; t = s; }
      }
      if (d >= near) continue;
      near = d;
      const alt = (e as PointerEvent).altKey, s = alt ? t : Math.round(t / g) * g;
      best = { kind: 'run', run, at: a.clone().lerp(b, Math.max(lo, Math.min(hi, s)) / L) };
    }
    return best;
  };

  /** The axis a straight line turns about when it is bent: across the surface, or lying in it to bend up. */
  const axisFor = (dir: Vector3): Vector3 => {
    const f = host.frame();
    const flatRun = Math.abs(dir.dot(f.normal)) < 0.999;
    if (host.flat || !up) return flatRun ? f.normal.clone() : f.u.clone();
    return flatRun ? new Vector3().crossVectors(dir, f.normal).normalize() : f.v.clone();
  };

  /** Where the pointer is on the plane through a point, along the surface; or straight up and down from it. */
  const pointer = (e: { offsetX: number; offsetY: number }, at: Vector3): Vector3 | null => {
    const f = host.frame();
    if (up && !host.flat) {
      const t = vp().axisParam(e, at, f.normal);
      return t === null ? null : at.clone().addScaledVector(f.normal, t);
    }
    return vp().rayOnPlane(e, at, f.normal);
  };

  /** On the grid of the surface, unless Alt is held; with Shift, in 15° steps from the point it runs from. */
  const snapped = (p: Vector3, from: Vector3 | null, e: { shiftKey?: boolean; altKey?: boolean }): Vector3 => {
    const f = host.frame(), g = host.grid();
    const d = p.clone().sub(f.origin), round = (x: number) => (e.altKey ? x : Math.round(x / g) * g);
    let a = d.dot(f.u), b = d.dot(f.v), n = d.dot(f.normal);
    if (up && !host.flat) n = round(n);
    else if (from && e.shiftKey) {
      const o = from.clone().sub(f.origin), oa = o.dot(f.u), ob = o.dot(f.v), L = round(Math.hypot(a - oa, b - ob));
      const w = Math.round(Math.atan2(b - ob, a - oa) / (15 * DEG)) * 15 * DEG;
      a = oa + L * Math.cos(w); b = ob + L * Math.sin(w);
    } else { a = round(a); b = round(b); }
    return f.origin.clone().addScaledVector(f.u, a).addScaledVector(f.v, b).addScaledVector(f.normal, n);
  };

  /** Turns the free end of the bend being made to the pointer. */
  const swingTo = (e: { offsetX: number; offsetY: number; shiftKey?: boolean; altKey?: boolean }) => {
    const s = swing;
    if (!s) return;
    const P = V(s.base.pts[s.i]);
    const w = vp().rayOnPlane(e, P, s.axis);
    if (!w || vp().toScreen(P).distanceTo(new Vector2(e.offsetX, e.offsetY)) < 10) return;
    const d = w.sub(P).normalize();
    // the way that end points when it is straight
    const flat = P.clone().sub(V(s.base.pts[s.end === 'tail' ? s.i - 1 : s.i + 1])).normalize();
    let a = Math.atan2(new Vector3().crossVectors(flat, d).dot(s.axis), flat.dot(d)) / DEG;
    if (s.end === 'head') a = -a;
    const step = e.altKey ? 0.1 : e.shiftKey ? 15 : 5;
    a = Math.max(-MOST_ANGLE, Math.min(MOST_ANGLE, Math.round(a / step) * step));
    host.change({ pts: withAngle(s.base.pts, s.i, a, A(s.axis), s.end), radii: s.base.radii }, false);
    host.redraw();
  };

  const say = () => app.setStatus(hint());

  /** Ends the bend being made: kept as it is, or put back when it was left straight. */
  const setSwing = () => {
    const s = swing, line = host.line();
    if (!s || !line) return;
    swing = null;
    hover = null;
    if (turnAt(line.pts, s.i).angle < 0.5) { picked = null; host.change(s.was, true); } else { picked = s.i; host.change(line, true); }
    sync();
    host.redraw();
    say();
  };

  const startSwing = (g: Grip & { kind: 'run' }) => {
    const was = host.line()!;
    const base = withBend(was, g.run, A(g.at), host.radius.get());
    const i = g.run + 1;
    const dir = V(base.pts[i + 1]).sub(V(base.pts[i - 1])).normalize();
    swing = { i, base, was, axis: axisFor(dir), end: shorterEnd(base.pts, i) };
    picked = i;
    hover = null;
    host.change(base, false);
    sync();
    say();
  };

  const bendNo = (i: number) => {
    const line = host.line();
    return line ? arcs(line).filter((a) => a.i <= i).length : 0;
  };

  /** Changes the picked bend's radius, or every bend's (and what a new one gets) when none is. */
  const setRadius = (r: number) => {
    const least = host.least();
    if (!(r >= least)) { toast(least > 0 ? `The radius must be at least ${fmt(least)} mm here, or the inside of the bend folds over.` : 'The radius cannot be less than 0.', 'error'); sync(); return; }
    const line = host.line();
    if (picked === null || swing) host.radius.set(r);
    if (line && line.radii.length) {
      const radii = line.radii.map((x, k) => (picked === null || k === picked - 1 ? r : x));
      if (swing) swing.base = { ...swing.base, radii };
      host.change({ pts: line.pts, radii }, !swing);
    }
    sync();
    host.redraw();
  };

  const setAngle = (deg: number) => {
    const line = host.line(), i = swing?.i ?? picked;
    if (!line || i === null) return;
    if (!(Math.abs(deg) <= MOST_ANGLE)) { toast(`A bend can be up to ${MOST_ANGLE}°. For a tighter fold, use two bends.`, 'error'); sync(); return; }
    if (swing) {
      // the way it is swinging now; a minus sign bends it the other way
      const now = V(turnAt(line.pts, i).axis ?? A(swing.axis)).dot(swing.axis) < 0 ? -1 : 1;
      host.change({ pts: withAngle(swing.base.pts, i, now * deg, A(swing.axis), swing.end), radii: swing.base.radii }, false);
      setSwing();
      return;
    }
    if (Math.abs(deg) < 0.5) { straighten(); return; }
    host.change({ pts: withAngle(line.pts, i, deg, host.frame().normal.toArray() as Vec3, shorterEnd(line.pts, i)), radii: line.radii }, true);
    sync();
    host.redraw();
  };

  const straighten = () => {
    const line = host.line();
    if (!line || picked === null || swing) return;
    const next = withoutBend(line, picked);
    picked = null;
    host.change(next, true);
    sync();
    host.redraw();
    say();
  };

  // ---------------------------------------------------------------- the bar

  const field = (unit: string, title: string, read: (s: string) => number, set: (v: number) => void) => {
    const name = h('span', {});
    const input = h('input', { type: 'text', inputmode: 'decimal', class: 'tool-num', style: 'width:52px', title, autocomplete: 'off' });
    const commit = () => {
      if (!input.dataset.typed) return;
      delete input.dataset.typed;
      let v: number;
      try { v = read(input.value); } catch { toast('Type a number, like 5 or 2*2.5.', 'error'); sync(); return; }
      set(v);
    };
    input.addEventListener('input', () => { input.dataset.typed = '1'; });
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); input.blur(); } else if (e.key === 'Escape') { e.preventDefault(); delete input.dataset.typed; input.blur(); sync(); }
    });
    const el = h('label', { class: 'tool-field', title }, name, input, h('span', { class: 'tool-unit' }, unit));
    return {
      el, input,
      show(label: string, v: string) { name.textContent = label; input.setAttribute('aria-label', label); if (!input.dataset.typed) input.value = v; },
    };
  };
  const radiusField = field('mm', `${host.word} of the bend that is picked, or of every bend`, (s) => evalLength(s), setRadius);
  const angleField = field('°', 'How far the line is bent from straight: 90 makes an L', (s) => evalNumber(s.replace('°', '')), setAngle);
  const straightBtn = h('button', { class: 'btn small', type: 'button', title: 'Take this bend out; both sides keep their length (Backspace)', onclick: straighten }, 'Straighten');
  const upSeg = segmented<'side' | 'up'>('Bend', [
    ['side', 'Along', 'Bend it along the surface it lies on'],
    ['up', 'Up', 'Bend it up off the surface, or raise a bend or an end by dragging it'],
  ], () => (up ? 'up' : 'side'), (v) => { up = v === 'up'; if (swing) { cancelSwing(); } say(); });

  function sync() {
    const line = host.line(), i = swing?.i ?? picked;
    const has = !!line && i !== null && i > 0 && i < line.pts.length - 1;
    if (!has && picked !== null && !swing) picked = null;
    radiusField.el.hidden = !active && !host.shown();
    radiusField.show(has ? `Bend ${bendNo(i!)} ${host.word.toLowerCase().replace(/^bend /, '')}` : host.word, fine(has ? line!.radii[i! - 1] : host.radius.get()));
    angleField.el.hidden = !active || !has;
    if (has) angleField.show('Angle', fmt(turnAt(line!.pts, i!).angle));
    straightBtn.hidden = !active || !has || !!swing;
    upSeg.el.hidden = !active || host.flat;
    upSeg.update();
  }

  function cancelSwing() {
    const s = swing;
    if (!s) return;
    swing = null;
    picked = null;
    host.change(s.was, true);
    sync();
    host.redraw();
  }

  function hint(): string {
    const line = host.line();
    if (!line || line.pts.length < 2) return 'Draw the line first: click where it starts and where it ends.';
    if (swing) {
      const a = turnAt(line.pts, swing.i).angle;
      return `Move the pointer to swing this end round (${fmt(a)}°, in 5° steps; Shift for 15°, Alt for any), then click to set it, or type the angle. Esc leaves it straight.`;
    }
    if (picked !== null) return `Bend ${bendNo(picked)}: drag its ring or type its radius, type its angle, or drag it to another place. Click the line to add another bend. Backspace straightens it.`;
    return 'Click the line where it should bend, then swing the end round. Or drag the line to pull a bend out of it. Drag a bend’s ring to change its radius.';
  }

  // ---------------------------------------------------------------- the view

  const ring = (at: Vector3, r: number, color: typeof COLORS.dykem) => {
    const m = new Mesh(new RingGeometry(r * 0.55, r, 24), new MeshBasicMaterial({ color, depthTest: false }));
    m.position.copy(at);
    // it faces the viewer however the view turns
    m.onBeforeRender = (_r, _s, camera) => { m.quaternion.copy(camera.quaternion); m.updateMatrixWorld(); };
    m.renderOrder = 14;
    return m;
  };
  const tag = (text: string, at: Vector3, cls = '') => {
    const el = document.createElement('div');
    el.className = `dim-label tool-tag bend-tag ${cls}`;
    el.textContent = text;
    const l = new CSS2DObject(el);
    l.position.copy(at);
    return l;
  };

  /** The handles, radii, angles and lengths, over the host's own preview. */
  const draw = (lengths?: number[]) => {
    const line = host.line();
    if (!active || !line || line.pts.length < 2) return;
    const layer = vp().toolLayer;
    const all = arcs(line), wpp = vp().worldPerPixel(V(line.pts[0]));
    const why = host.problem?.(line);
    const on = drag?.grip ?? hover;
    const places = rings(all);
    for (const [n, a] of all.entries()) {
      const mine = a.i === picked || (on && on.kind !== 'run' && on.kind !== 'end' && on.i === a.i);
      const at = places[n], r = line.radii[a.i - 1], k = inset(line, a.i);
      // the leader runs to the face the radius is measured to
      const foot = a.mid.clone().add(a.centre.clone().sub(a.mid).normalize().multiplyScalar(Math.min(k, a.radius)));
      layer.add(rod(at, foot, 0.7 * wpp, mine ? COLORS.dykem : COLORS.dykemSoft, 0.9));
      layer.add(ring(at, (on?.kind === 'radius' && on.i === a.i ? 8 : 6.5) * wpp, mine ? COLORS.dykem : COLORS.dykemSoft));
      layer.add(dot(a.mid, (on?.kind === 'corner' && on.i === a.i ? 5.5 : 4) * wpp, a.i === picked ? COLORS.cut : COLORS.dykem));
      const shown = a.radius - k < r - 0.05 ? `R${fmt(Math.max(0, a.radius - k))} (no room for ${fmt(r)})` : `R${fmt(r)}`;
      // past the ring; further when that is down the screen, as labels sit above their place
      const away = a.centre.clone().sub(a.mid).normalize();
      const down = vp().toScreen(at.clone().addScaledVector(away, 10 * wpp)).y > vp().toScreen(at).y;
      layer.add(tag(`${shown} · ${fmt(a.turn / DEG)}°`, at.clone().addScaledVector(away, (down ? 36 : 14) * wpp), a.i === picked ? 'on' : ''));
    }
    for (const i of [0, line.pts.length - 1]) layer.add(dot(V(line.pts[i]), (on?.kind === 'end' && on.i === i ? 5.5 : 4) * wpp, COLORS.dykem));
    // each side's length
    if (line.pts.length <= 12) for (let j = 0; j + 1 < line.pts.length; j++) {
      const a = V(line.pts[j]), b = V(line.pts[j + 1]);
      if (vp().toScreen(a).distanceTo(vp().toScreen(b)) < 60) continue;
      // on the outside of its bends, clear of their own labels
      const out = new Vector3();
      for (const c of all) if (c.i === j || c.i === j + 1) out.add(c.mid.clone().sub(c.centre).normalize());
      const run = b.clone().sub(a).normalize();
      out.addScaledVector(run, -out.dot(run));
      const text = `${fmt(lengths?.[j] ?? a.distanceTo(b))} mm`, mid = a.lerp(b, 0.5);
      layer.add(tag(text, out.lengthSq() > 0.01 ? mid.addScaledVector(out.normalize(), 22 * wpp) : mid));
    }
    if (hover?.kind === 'run' && !swing && !drag) {
      layer.add(dot(hover.at, 5 * wpp, COLORS.cut));
      const from = V(line.pts[hover.run]).distanceTo(hover.at);
      layer.add(tag(`Bend here · ${fmt(from)} mm along`, hover.at.clone().addScaledVector(vp().camera.up, 14 * wpp), 'on'));
    }
    if (why) layer.add(tag(why, V(line.pts[line.pts.length - 1]), 'bad'));
  };

  const editor = {
    get active() { return active; },
    get busy() { return !!swing || !!drag; },
    /** The bar's part of it: the radius and angle, and the way it bends. */
    controls: [radiusField.el, angleField.el, straightBtn, upSeg.el] as HTMLElement[],
    hint, draw, sync,
    setActive(v: boolean) {
      if (active === v) return;
      if (!v && swing) cancelSwing();
      active = v;
      picked = null; hover = null; drag = null;
      sync();
      host.redraw();
      say();
    },
    /** Forgets what was picked, as the line is new or gone. */
    reset() { picked = null; hover = null; swing = null; drag = null; sync(); },
    move(e: PointerEvent) {
      if (swing) { swingTo(e); sync(); say(); return; }
      const g = gripAt(e);
      hover = g;
      vp().setCursor(g ? (g.kind === 'run' ? 'pointer' : 'grab') : 'default');
      host.redraw();
    },
    /** A press on a handle or the line: a drag of it, or a click when it does not move. */
    down(e: PointerEvent): boolean {
      if (!active || swing) return false;
      const g = gripAt(e), line = host.line();
      if (!g || !line) return false;
      const i = g.kind === 'run' ? g.run + 1 : g.i;
      const base = line;
      let from: Vector3 | null = null;
      if (g.kind === 'radius') {
        const a = arcs(line).find((x) => x.i === i)!;
        const n = V(turnAt(line.pts, i).axis ?? A(host.frame().normal));
        from = vp().rayOnPlane(e, a.centre, n);
      } else from = pointer(e, g.kind === 'run' ? g.at : g.kind === 'end' ? V(line.pts[i]) : V(line.pts[i]));
      drag = { grip: g, base, from, r0: g.kind === 'radius' ? line.radii[i - 1] : 0, i };
      if (g.kind === 'radius' || g.kind === 'corner') { picked = i; sync(); host.redraw(); }
      return true;
    },
    drag(e: PointerEvent) {
      const d = drag;
      if (!d) return;
      vp().setCursor('grabbing');
      const { grip: g, i } = d;
      if (g.kind === 'radius') {
        const a = arcs(d.base).find((x) => x.i === i);
        const n = V(turnAt(d.base.pts, i).axis ?? A(host.frame().normal));
        const q = a && vp().rayOnPlane(e, a.centre, n);
        if (!a || !q || !d.from) return;
        // the middle of the arc is r / cos(half the angle) from the corner
        const by = q.sub(d.from).dot(a.centre.clone().sub(a.corner).normalize()) * Math.cos(a.turn / 2);
        const step = e.altKey ? 0.1 : 0.5;
        const r = Math.max(host.least(), Math.round((d.r0 + by) / step) * step);
        host.change({ pts: d.base.pts, radii: d.base.radii.map((x, k) => (k === i - 1 ? r : x)) }, false);
      } else {
        // pulling the line makes a bend where it is held
        const line = g.kind === 'run' ? withBend(d.base, g.run, A(g.at), host.radius.get()) : d.base;
        const start = V(line.pts[i]), q = pointer(e, start);
        if (!q || !d.from) return;
        const neighbour = i > 0 ? V(line.pts[i - 1]) : V(line.pts[1]);
        const p = snapped(start.clone().add(q.sub(d.from)), neighbour, e);
        const pts = line.pts.map((x, k) => (k === i ? A(p) : x));
        // on top of its neighbour there is no line between them
        if ([i - 1, i + 1].some((k) => pts[k] && V(pts[k]).distanceTo(p) < 1e-3)) return;
        host.change({ pts, radii: line.radii }, false);
        if (g.kind === 'run') picked = i;
      }
      sync();
      host.redraw();
    },
    up(e: PointerEvent, moved: boolean) {
      const d = drag;
      drag = null;
      if (!d) return;
      vp().setCursor('');
      if (moved) {
        const line = host.line()!;
        // a bend pulled out and put back again is no bend
        const flat = d.grip.kind === 'run' && turnAt(line.pts, d.i).angle < 0.5;
        if (flat) picked = null;
        host.change(flat ? d.base : line, true);
      } else if (d.grip.kind === 'run') { startSwing(d.grip); host.redraw(); return; } else if (d.grip.kind === 'end') picked = null;
      hover = gripAt(e);
      sync();
      host.redraw();
      say();
    },
    /** A click past the handles: sets the bend being made, or lets go of the picked one. */
    click(e: PointerEvent) {
      if (swing) { swingTo(e); setSwing(); return; }
      if (picked !== null) { picked = null; sync(); host.redraw(); say(); }
    },
    leave() { if (hover) { hover = null; host.redraw(); } },
    back(): boolean {
      if (drag) { host.change(drag.base, true); drag = null; picked = null; sync(); host.redraw(); return true; }
      if (swing) { cancelSwing(); say(); return true; }
      if (picked !== null) { picked = null; sync(); host.redraw(); say(); return true; }
      return false;
    },
    key(e: KeyboardEvent): boolean {
      if (!active) return false;
      if (/^[0-9.\-]$/.test(e.key) && (swing || picked !== null)) {
        const f = swing ? angleField : radiusField;
        if (e.key === '-' && !swing) return false;
        f.input.focus();
        f.input.value = e.key;
        f.input.dataset.typed = '1';
        return true;
      }
      if (e.key === 'Enter' && swing) { setSwing(); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { if (swing) { cancelSwing(); say(); } else straighten(); return true; }
      return false;
    },
  };
  sync();
  return editor;
}

export type BendEditor = ReturnType<typeof createBendEditor>;
