/**
 * Drill: a hole follows the pointer over flat faces, snapping to the middle of
 * the face and to whole millimetres from it; a click drills it, through the
 * part or to a depth, and cuts it straight away.
 */
import { CylinderGeometry, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import type { HoleFit, HoleHead, Vec3 } from '../core/types';
import { CUSTOM_HOLE, HOLE_TABLE, holeGeometry } from '../core/holes';
import { drillHole } from '../core/build';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { numberField, segmented, setting, type BuildTool } from './tool';

const fmt = (v: number) => String(Math.round(v * 100) / 100);

interface Spot {
  id: string;
  point: Vector3;
  normal: Vector3;
  /** From the face's middle, along the face's own across and up directions. */
  offset: [number, number];
  thickness: number | null;
}

export function createDrillTool(app: App): BuildTool {
  const size = setting('drill.size', 'M3');
  const diameter = setting('drill.diameter', 5);
  const fit = setting<HoleFit>('drill.fit', 'normal');
  const head = setting<HoleHead>('drill.head', 'none');
  const through = setting('drill.through', true);
  const depth = setting('drill.depth', 10);
  let spot: Spot | null = null;

  const holeD = (): number => {
    try {
      return holeGeometry(size.get(), fit.get(), size.get() === CUSTOM_HOLE ? 'none' : head.get(), diameter.get()).diameter;
    } catch {
      return diameter.get();
    }
  };

  const spotAt = (hit: ToolHit | null, free: boolean): Spot | null => {
    if (!hit?.face) return null;
    const N = hit.normal.clone();
    const c = hit.face.centroid.clone().applyMatrix4(hit.matrix);
    // across and up on the face, from the body's own axes where they lie in it
    const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((a) => a.transformDirection(hit.matrix));
    const u = axes.map((a) => a.clone().addScaledVector(N, -a.dot(N))).sort((a, b) => b.lengthSq() - a.lengthSq())[0].normalize();
    const v = new Vector3().crossVectors(N, u);
    const d = hit.point.clone().sub(c);
    const magnet = Math.max(1.5, 10 * app.viewport.worldPerPixel(c));
    const snap = (x: number) => (free ? x : Math.abs(x) < magnet ? 0 : Math.round(x));
    const a = snap(d.dot(u)), b = snap(d.dot(v));
    const point = c.clone().addScaledVector(u, a).addScaledVector(v, b);
    return { id: hit.id, point, normal: N, offset: [a, b], thickness: app.viewport.thicknessAt(hit.id, point, N) };
  };

  const draw = () => {
    const vp = app.viewport;
    vp.clearToolLayer();
    if (!spot) return;
    const r = holeD() / 2;
    const len = through.get() ? spot.thickness ?? depth.get() : depth.get();
    const m = new Mesh(new CylinderGeometry(r, r, len + 0.2, 32, 1), new MeshBasicMaterial({ color: COLORS.cut, transparent: true, opacity: 0.55, depthTest: false }));
    m.renderOrder = 11;
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), spot.normal);
    m.applyMatrix4(new Matrix4().compose(spot.point.clone().addScaledVector(spot.normal, -len / 2 + 0.1), q, new Vector3(1, 1, 1)));
    const el = document.createElement('div');
    el.className = 'dim-label tool-tag';
    const [a, b] = spot.offset;
    el.textContent = `Ø${fmt(holeD())} mm, ${a || b ? `off the middle by ${fmt(Math.abs(a))} and ${fmt(Math.abs(b))} mm` : 'in the middle'}`;
    const label = new CSS2DObject(el);
    label.position.copy(spot.point).addScaledVector(spot.normal, 6 * vp.worldPerPixel(spot.point));
    vp.toolLayer.add(m, label);
    vp.invalidate();
  };

  const metric = HOLE_TABLE.filter((t) => ['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10', 'M12'].includes(t.size));
  const sizeSel = h('select', {
    'aria-label': 'Hole size', title: 'A screw size, or Any size for pins, shafts and cables',
    onchange: () => { size.set(sizeSel.value); sync(); },
  },
  h('option', { value: CUSTOM_HOLE }, 'Any size'),
  h('optgroup', { label: 'For a screw' }, metric.map((t) => h('option', { value: t.size }, `${t.size} screw`))));
  const diaField = numberField('Ø', 'mm', diameter.get, (v) => { if (v > 0) diameter.set(v); sync(); }, { min: 0.2, step: 0.5, width: 58 });
  const fitSel = h('select', {
    'aria-label': 'Hole type', onchange: () => { fit.set(fitSel.value as HoleFit); sync(); },
  },
  h('option', { value: 'normal', title: 'The screw passes through' }, 'Screw passes through'),
  h('option', { value: 'close' }, 'Snug clearance'),
  h('option', { value: 'tap' }, 'Threaded (tap drill)'));
  const headSel = h('select', {
    'aria-label': 'Screw head', onchange: () => { head.set(headSel.value as HoleHead); sync(); },
  },
  h('option', { value: 'none' }, 'Plain'),
  h('option', { value: 'counterbore', title: 'A step for a cap screw head, so it sits flush' }, 'Counterbore'),
  h('option', { value: 'countersink', title: 'A cone for a flat-head screw' }, 'Countersink'));
  const throughSeg = segmented('Depth', [['through', 'Through', 'Out the other side'], ['depth', 'Depth', 'A blind hole of a set depth']],
    () => (through.get() ? 'through' : 'depth'), (v) => { through.set(v === 'through'); sync(); });
  const depthField = numberField('', 'mm', depth.get, (v) => { if (v > 0) depth.set(v); sync(); }, { min: 0.2, step: 1, width: 58 });

  function sync() {
    const custom = size.get() === CUSTOM_HOLE;
    sizeSel.value = size.get();
    fitSel.value = fit.get();
    headSel.value = head.get();
    diaField.el.hidden = !custom;
    fitSel.hidden = custom;
    headSel.hidden = custom || fit.get() === 'tap';
    depthField.el.hidden = through.get();
    throughSeg.update();
    diaField.update();
    depthField.update();
    draw();
    app.setStatus(tool.hint());
  }

  const tool: BuildTool = {
    kind: 'drill',
    label: 'Drill hole',
    cursor: 'crosshair',
    bar: h('div', { class: 'tool-controls' }, sizeSel, diaField.el, fitSel, headSel, throughSeg.el, depthField.el),
    hint: () => `Click a flat face to drill a Ø${fmt(holeD())} mm hole ${through.get() ? 'through it' : `${fmt(depth.get())} mm deep`}. It snaps to the middle and to whole mm; hold Alt to place it freely. Esc stops.`,
    move(e, hit) {
      spot = spotAt(hit, e.altKey);
      app.viewport.setCursor(spot ? 'crosshair' : hit ? 'not-allowed' : '');
      draw();
    },
    click(e, hit) {
      const s = spotAt(hit, e.altKey);
      if (!s) {
        if (hit) toast('Holes go into flat faces. Click a flat face.');
        return;
      }
      const name = app.store.doc.nodes[s.id]?.name ?? 'the part';
      const r = (x: number) => Math.round(x * 1e4) / 1e4;
      const custom = size.get() === CUSTOM_HOLE;
      const res = app.tryApply(`Drill a hole in ${name}`, (d) => drillHole(d, app.engine, {
        body: s.id,
        point: [r(s.point.x), r(s.point.y), r(s.point.z)] as Vec3,
        normal: [r(s.normal.x), r(s.normal.y), r(s.normal.z)] as Vec3,
        size: size.get(),
        diameter: custom ? diameter.get() : undefined,
        fit: custom ? 'normal' : fit.get(),
        head: custom || fit.get() === 'tap' ? 'none' : head.get(),
        depth: through.get() ? 'through' : depth.get(),
      }));
      if (!res) return;
      spot = null;
      draw();
      app.store.select([res.body]);
      app.setStatus(`${res.message} Click to drill another, or Esc to stop.`);
    },
    leave() { spot = null; draw(); },
    refresh() { /* settings are kept in the bar */ },
    stop() { spot = null; },
  };
  sync();
  return tool;
}
