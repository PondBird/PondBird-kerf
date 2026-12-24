/**
 * Mirror: click a flat face and the selected bodies get their other half
 * across it, so half a cylinder becomes a full one. With nothing selected, the
 * body whose face is clicked is the one mirrored. The bar mirrors across any
 * side of what is selected, for bodies with no flat face to click, or across the
 * middle of the grid. Whatever it would make is shown before the click.
 */
import { BufferAttribute, BufferGeometry, DoubleSide, EdgesGeometry, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial } from 'three';
import type { App } from '../app';
import type { Vec3 } from '../core/types';
import type { PlanarFace } from '../sim/faces';
import { mirrorBodies, planeCorners, reflection, sidePlane, type MirrorPlane, type MirrorResult, type MirrorWay, type Side } from '../core/mirror';
import { topLevelOf } from '../core/doc';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { rod } from './edges-tool';
import { segmented, setting, type BuildTool } from './tool';

const SIDE_LABEL: [Side, string][] = [['left', 'Left'], ['right', 'Right'], ['front', 'Front'], ['back', 'Back'], ['bottom', 'Bottom'], ['top', 'Top']];

/** One of the many narrow flats a round wall is made of, not a flat face. */
const isFacet = (face: PlanarFace, all: PlanarFace[]) => all.filter((f) => { const c = f.normal.dot(face.normal); return f !== face && c < 0.99999 && c > 0.97; }).length >= 2;

export function createMirrorTool(app: App): BuildTool {
  const way = setting<MirrorWay>('mirror.way', 'join');
  const doc = () => app.store.doc;
  const selected = () => app.store.selection.filter((id) => doc().nodes[id]);
  let shown = '';

  const faceOf = (hit: ToolHit | null): MirrorPlane | null => {
    if (!hit?.face || isFacet(hit.face, app.viewport.facesOf(hit.id))) return null;
    const at = hit.face.centroid.clone().addScaledVector(hit.face.normal, hit.face.offset - hit.face.normal.dot(hit.face.centroid)).applyMatrix4(hit.matrix);
    // turned faces are a hair off the axes they line up with
    const n = hit.normal.clone(), k = [0, 1, 2].find((i) => Math.abs(n.getComponent(i)) > 1 - 1e-8);
    if (k !== undefined) n.set(0, 0, 0).setComponent(k, Math.sign(hit.normal.getComponent(k)));
    return { at: at.toArray() as Vec3, normal: n.toArray() as Vec3 };
  };

  /** Shows the plane and what would be on its other side. */
  const preview = (ids: string[], plane: MirrorPlane | null) => {
    const key = plane && ids.length ? JSON.stringify([ids, plane]) : '';
    if (key === shown) return;
    shown = key;
    app.viewport.clearToolLayer();
    if (!plane || !ids.length) return;
    const layer = app.viewport.toolLayer, R = reflection(plane);
    for (const id of ids) {
      const solid = app.engine.worldSolid(doc(), id);
      if (!solid) continue;
      const over = solid.transform([...R.elements] as never), m = over.getMesh(), g = new BufferGeometry();
      const pos = new Float32Array((m.vertProperties.length / m.numProp) * 3);
      for (let i = 0; i < pos.length / 3; i++) for (let k = 0; k < 3; k++) pos[3 * i + k] = m.vertProperties[m.numProp * i + k];
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setIndex(new BufferAttribute(new Uint32Array(m.triVerts), 1));
      solid.delete(); over.delete();
      const skin = new Mesh(g, new MeshBasicMaterial({ color: COLORS.dykem, transparent: true, opacity: 0.22, depthWrite: false, side: DoubleSide }));
      skin.renderOrder = 4;
      const edges = new LineSegments(new EdgesGeometry(g, 24), new LineBasicMaterial({ color: COLORS.dykem, transparent: true, opacity: 0.8 }));
      edges.renderOrder = 5;
      layer.add(skin, edges);
    }
    const c = planeCorners(doc(), app.engine, ids, plane);
    if (c.length) {
      const g = new BufferGeometry().setFromPoints([c[0], c[1], c[2], c[0], c[2], c[3]]);
      const sheet = new Mesh(g, new MeshBasicMaterial({ color: COLORS.dykem, transparent: true, opacity: 0.12, depthWrite: false, side: DoubleSide }));
      sheet.renderOrder = 4;
      layer.add(sheet);
      c.forEach((p, i) => layer.add(rod(p, c[(i + 1) % 4], 1.1 * app.viewport.worldPerPixel(p))));
    }
    app.viewport.invalidate();
  };

  const mirror = (ids: string[], plane: MirrorPlane | null) => {
    if (!plane) return;
    const names = ids.length === 1 ? doc().nodes[ids[0]].name : `${ids.length} bodies`;
    let res: MirrorResult | undefined;
    if (!app.tryApply(`Mirror ${names}`, (d) => { res = mirrorBodies(d, app.engine, ids, plane, way.get()); return true; }) || !res) return;
    const err = res.ids.map((id) => app.evalResult?.errors.get(id)).find(Boolean);
    if (err) {
      app.store.undo();
      toast(`That could not be mirrored: ${err}`, 'error', 7000);
      return;
    }
    shown = '';
    app.viewport.clearToolLayer();
    app.store.select(res.ids);
    app.setStatus(`${res.message} Click another face to mirror again, or Esc to stop.`);
    if (res.warning) toast(res.warning, 'info', 7000);
  };

  const across = (what: string, title: string, plane: (ids: string[]) => MirrorPlane | null) => {
    const go = (fn: (ids: string[], p: MirrorPlane | null) => void) => () => { const ids = selected(); if (ids.length) fn(ids, plane(ids)); };
    return h('button', {
      class: 'btn small', type: 'button', title,
      onmouseenter: go(preview), onfocus: go(preview), onmouseleave: () => preview([], null), onblur: () => preview([], null),
      onclick: () => { if (!selected().length) return void toast('Click a body first, then the side to mirror it across.'); go(mirror)(); },
    }, what);
  };
  const sides = SIDE_LABEL.map(([side, label]) => across(label, `Across the ${label.toLowerCase()} side of what is selected`, (ids) => sidePlane(doc(), app.engine, ids, side)));
  const middle = [
    across('X', 'Across the middle of the grid, left to right (the YZ plane)', () => ({ at: [0, 0, 0], normal: [1, 0, 0] })),
    across('Y', 'Across the middle of the grid, front to back (the XZ plane)', () => ({ at: [0, 0, 0], normal: [0, 1, 0] })),
  ];
  const result = segmented<MirrorWay>('What to make', [
    ['join', 'One body', 'Where the two halves meet they become one body. A body that does not reach the plane gets a second one'],
    ['copy', 'Two bodies', 'The other half is always a body of its own'],
  ], way.get, (v) => { way.set(v); app.setStatus(tool.hint()); });

  const targets = (hit: ToolHit | null) => { const s = selected(); return s.length ? s : hit ? [topLevelOf(doc(), hit.id)] : []; };
  const tool: BuildTool = {
    kind: 'mirror',
    label: 'Mirror',
    cursor: 'default',
    bar: h('div', { class: 'tool-controls' },
      h('span', { class: 'tool-sub' }, 'Click a flat face, or a side:'), ...sides,
      h('span', { class: 'tool-group-inline' }, h('span', { class: 'tool-sub' }, 'Grid middle:'), ...middle),
      h('span', { class: 'tool-group-inline' }, result.el)),
    hint() {
      const s = selected();
      if (!s.length) return 'Click the flat face to mirror a body across: a half becomes a whole. Click a round face to select its body. Esc stops.';
      const what = s.length === 1 ? doc().nodes[s[0]].name : `the ${s.length} selected bodies`;
      return `Click any flat face, or a side in the bar, to mirror ${what} across it. Shift-click selects another body. Esc stops.`;
    },
    move(_e, hit) {
      const p = faceOf(hit);
      preview(p ? targets(hit) : [], p);
      app.viewport.hoverBody(p ? null : hit?.id ?? null);
      app.viewport.setCursor(hit ? 'pointer' : 'default');
    },
    click(e, hit) {
      if (!hit) { app.store.select([]); app.setStatus(tool.hint()); return; }
      const p = faceOf(hit);
      if (e.shiftKey) { app.store.toggleSelect(hit.id); app.setStatus(tool.hint()); return; }
      if (p) return mirror(targets(hit), p);
      app.store.select([hit.id]);
      app.setStatus(tool.hint());
    },
    back() {
      if (!selected().length) return false;
      app.store.select([]);
      app.setStatus(tool.hint());
      return true;
    },
    leave() { preview([], null); app.viewport.hoverBody(null); },
    refresh() { result.update(); },
    stop() { shown = ''; app.viewport.clearToolLayer(); app.viewport.hoverBody(null); },
  };
  return tool;
}
