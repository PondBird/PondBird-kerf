/**
 * Bend: changes the bends of a pipe, rod or bent sheet that is already made. Pick
 * one and its line appears with a handle at every bend: click the line to bend it
 * somewhere new, drag a bend's ring or type its radius, type its angle, or drag
 * the bends and ends about. Each change is one step for Undo. (While a line is
 * still being drawn, the Draw and Pipe tools have the same Bend in their bars.)
 */
import { Matrix4, Vector3 } from 'three';
import type { App } from '../app';
import type { Doc, PartNode, Vec2, Vec3 } from '../core/types';
import { bentSheet, cornerRadii, turnAt, type BendLine } from '../core/bends';
import { centreLine } from '../core/curves';
import { descendants, updateNode, worldMatrix } from '../core/doc';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h } from '../ui/dom';
import { createBendEditor } from './bend-editor';
import { raisedMesh, tubeMesh } from './bend-preview';
import type { BuildTool } from './tool';

/** Whether a part is a line that can be bent: a pipe or rod that was not routed as a cable, or a bent sheet. */
export function isBendable(doc: Doc, id: string): boolean {
  const n = doc.nodes[id];
  return n?.kind === 'part' && !n.route && (n.shape === 'pipe' || n.shape === 'sheet');
}

/** The pipes and bent sheets a body is made of (often just itself). */
export function bendableIn(doc: Doc, id: string): string[] {
  return doc.nodes[id] ? [id, ...descendants(doc, id)].filter((x) => isBendable(doc, x)) : [];
}

export function createBendTool(app: App): BuildTool {
  let id: string | null = null;
  /** The line while it is still being changed, before it goes into the design. */
  let live: BendLine | null = null;
  /** The radius a new bend gets. */
  let fresh = 0;
  /** Which edge of a sheet the handles are on: the one nearer the viewer, 1 or -1. */
  let face = 1;
  const node = () => { const n = id ? app.store.doc.nodes[id] : null; return n && isBendable(app.store.doc, n.id) ? (n as PartNode) : null; };
  const nearFace = () => {
    const n = node();
    if (n?.shape !== 'sheet' || live) return false;
    const M = matrix(), z = new Vector3().setFromMatrixColumn(M, 2);
    const now = app.viewport.camera.position.clone().sub(new Vector3().setFromMatrixPosition(M)).dot(z) >= 0 ? 1 : -1;
    const turned = now !== face;
    face = now;
    return turned;
  };
  const matrix = () => (id ? worldMatrix(app.store.doc, id) : new Matrix4());
  const r4 = (x: number) => Math.round(x * 1e4) / 1e4 + 0;

  /** The part's own line, in world space. */
  const own = (): BendLine | null => {
    const n = node();
    if (!n) return null;
    const M = matrix(), p = n.params;
    const pts = n.shape === 'sheet' ? (p.line ?? []).map(([x, y]) => [x, y, (face * (p.width ?? 0)) / 2] as Vec3) : p.path ?? [];
    return { pts: pts.map((q) => new Vector3(...q).applyMatrix4(M).toArray() as Vec3), radii: cornerRadii(pts.length, p.bend_radius ?? 0, p.corners === 'bend' || n.shape === 'sheet' ? p.bend_radii : undefined) };
  };
  const local = (line: BendLine): Vec3[] => { const inv = matrix().invert(); return line.pts.map((q) => new Vector3(...q).applyMatrix4(inv).toArray().map(r4) as Vec3); };
  const same = (a: BendLine, b: BendLine) => a.pts.length === b.pts.length && a.pts.every((q, i) => q.every((c, k) => Math.abs(c - b.pts[i][k]) < 1e-4)) && a.radii.every((r, i) => Math.abs(r - b.radii[i]) < 1e-6);
  const sheetAs = (line: BendLine) => { const n = node()!; return bentSheet(local(line).map(([x, y]) => [x, y] as Vec2), n.params.thickness ?? 1, n.params.side ?? 'left', line.radii); };

  const bends = createBendEditor({
    app,
    line: () => live ?? own(),
    change(line, done) {
      live = line;
      const n = node(), before = own();
      if (!done || !n || !before) return;
      live = null;
      if (same(line, before)) return;
      const pts = local(line);
      app.tryApply(`Bend ${n.name}`, (d) => {
        updateNode(d, n.id, {
          params: n.shape === 'sheet'
            ? { line: pts.map(([x, y]) => [x, y] as Vec2), bend_radii: line.radii }
            : { path: pts, corners: 'bend', bend_radius: Math.max(n.params.bend_radius ?? 0, (n.params.diameter ?? 0) / 2), bend_radii: line.radii },
        });
        return true;
      });
    },
    redraw: () => draw(),
    frame() {
      const M = matrix(), at = (x: number, y: number, z: number) => new Vector3(x, y, z).transformDirection(M);
      if (node()?.shape === 'sheet') return { origin: new Vector3().setFromMatrixPosition(M), normal: at(0, 0, 1), u: at(1, 0, 0), v: at(0, 1, 0) };
      const o = own()?.pts[0];
      return { origin: o ? new Vector3(...o) : new Vector3(), normal: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0) };
    },
    get flat() { return node()?.shape === 'sheet'; },
    grid: () => Math.max(0.5, app.viewport.snap.move || 1),
    radius: { get: () => fresh, set: (v) => { fresh = v; } },
    least: () => { const n = node(); return n?.shape === 'pipe' ? (n.params.diameter ?? 0) / 2 : 0; },
    inset(line, i) {
      const n = node();
      if (n?.shape !== 'sheet') return 0;
      const t = n.params.thickness ?? 1, side = n.params.side ?? 'left';
      if (side === 'middle') return t / 2;
      const ax = turnAt(line.pts, i).axis;
      return (side === 'left') === (!ax || new Vector3(...ax).dot(new Vector3(0, 0, 1).transformDirection(matrix())) > 0) ? t : 0;
    },
    word: 'Radius',
    shown: () => true,
    problem: (line) => (node()?.shape === 'sheet' ? sheetAs(line).problem : null),
  });

  const draw = () => {
    nearFace();
    const v = app.viewport, n = node(), line = live ?? own();
    v.clearToolLayer();
    if (!n || !line) return;
    const M = matrix();
    if (n.shape === 'sheet') {
      const s = sheetAs(line);
      if (live) {
        const w = (n.params.width ?? 1) / 2, m = raisedMesh(s.outline, -w, w, (x, y, z) => new Vector3(x, y, z).applyMatrix4(M), s.problem ? COLORS.cut : COLORS.dykem);
        if (m) v.toolLayer.add(m);
      }
      bends.draw(s.sides.length === line.pts.length - 1 ? s.sides : undefined);
    } else {
      if (live) {
        const r = (n.params.diameter ?? 1) / 2, c = centreLine(live.pts, 'bend', live.radii.length ? live.radii : fresh, 2 * r);
        const m = tubeMesh(c.path, r * 1.01, c.tightest < r * 0.999 ? COLORS.cut : COLORS.dykem);
        if (m) v.toolLayer.add(m);
      }
      bends.draw();
    }
    v.invalidate();
  };

  const name = h('span', { class: 'tool-field' });
  const pick = (next: string | null) => {
    id = next;
    live = null;
    const n = node();
    fresh = n ? Math.max(n.params.bend_radius ?? 0, n.shape === 'pipe' ? (n.params.diameter ?? 0) / 2 : 0) : 0;
    name.textContent = n ? n.name : 'Click a pipe or a bent sheet';
    bends.reset();
    bends.setActive(!!n);
    draw();
  };
  /** The pipe or sheet of a body nearest where it was clicked. */
  const nearest = (hit: ToolHit): string | null => {
    const doc = app.store.doc;
    let best: string | null = null, d = Infinity;
    for (const x of bendableIn(doc, hit.id)) {
      const n = doc.nodes[x] as PartNode, M = worldMatrix(doc, x);
      const P = (n.shape === 'sheet' ? (n.params.line ?? []).map(([a, b]) => [a, b, 0] as Vec3) : n.params.path ?? []).map((q) => new Vector3(...q).applyMatrix4(M));
      for (let i = 0; i + 1 < P.length; i++) {
        const ab = P[i + 1].clone().sub(P[i]), t = Math.max(0, Math.min(1, hit.point.clone().sub(P[i]).dot(ab) / Math.max(1e-9, ab.lengthSq())));
        const q = P[i].clone().addScaledVector(ab, t).distanceTo(hit.point);
        if (q < d) { d = q; best = x; }
      }
    }
    return best;
  };

  const tool: BuildTool = {
    kind: 'bend',
    label: 'Bend',
    cursor: 'default',
    bar: h('div', { class: 'tool-controls' }, name, ...bends.controls),
    hint() {
      const n = node();
      if (!n) return 'Click a pipe, a rod or a bent sheet to change its bends. To draw a new one, use Pipe, or Bent sheet in Draw. Esc stops.';
      return bends.hint();
    },
    accepts: (x) => bendableIn(app.store.doc, x).length > 0,
    move(e) { if (!id) return; if (!bends.busy) nearFace(); bends.move(e); },
    down: (e) => !!id && bends.down(e),
    drag: (e) => bends.drag(e),
    up: (e, moved) => bends.up(e, moved),
    click(e, hit) {
      if (bends.busy) { bends.click(e); return; }
      const other = hit ? nearest(hit) : null;
      if (other && other !== id) { pick(other); app.store.select([hit!.id]); app.setStatus(tool.hint()); return; }
      bends.click(e);
    },
    leave: () => bends.leave(),
    back: () => bends.back(),
    key: (e) => bends.key(e),
    refresh() {
      // what is selected when the tool starts, and the line again when the design changed (an undo, a size in Properties)
      if (!node()) {
        const doc = app.store.doc, sel = app.store.selection.flatMap((x) => bendableIn(doc, x));
        pick(sel[0] ?? null);
        return;
      }
      if (bends.busy) return;
      live = null;
      bends.sync();
      draw();
    },
    stop() { bends.setActive(false); id = null; live = null; bends.reset(); app.viewport.clearToolLayer(); },
  };
  return tool;
}
