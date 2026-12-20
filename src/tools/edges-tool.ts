/**
 * Round edges: hover a body and the edge nearest the pointer lights up; a
 * click rounds (or bevels) it. Curved edges, like the rim of a cylinder or
 * the edge of a hole, light up all the way round. The bar also rounds every edge, the top edges
 * or the upright edges of the selected body in one go.
 */
import { CylinderGeometry, Mesh, MeshBasicMaterial, Quaternion, SphereGeometry, Vector3 } from 'three';
import type { App } from '../app';
import type { EdgeMod, Vec3 } from '../core/types';
import { curvedAnchor, curvedTooBig, findEdges, setback, sharpTooBig, type AnyEdge, type CurvedEdge, type SharpEdge } from '../core/edges';
import { addEdges, roundEdges, type EdgeRule } from '../core/build';
import type { ToolHit } from '../viewport/viewport';
import { COLORS } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { numberField, segmented, setting, type BuildTool } from './tool';

const V = (v: Vec3) => new Vector3(v[0], v[1], v[2]);
const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** A thick line between two points, drawn over everything. */
export function rod(a: Vector3, b: Vector3, radius: number, color = COLORS.dykem, opacity = 1): Mesh {
  const len = a.distanceTo(b);
  const m = new Mesh(new CylinderGeometry(radius, radius, Math.max(len, 1e-3), 10, 1), new MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity }));
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), b.clone().sub(a).normalize()));
  m.renderOrder = 12;
  return m;
}

export function dot(p: Vector3, radius: number, color = COLORS.dykem): Mesh {
  const m = new Mesh(new SphereGeometry(radius, 14, 10), new MeshBasicMaterial({ color, depthTest: false }));
  m.position.copy(p);
  m.renderOrder = 13;
  return m;
}

export function createEdgesTool(app: App): BuildTool {
  const kind = setting<EdgeMod['kind']>('edges.kind', 'round');
  const size = setting('edges.size', 2);
  const cache = new Map<string, { sharp: SharpEdge[]; curved: CurvedEdge[] }>();
  let hover: { id: string; edge: AnyEdge } | null = null;
  /** What this tool rounded last: typing a new radius changes it as well. */
  let last: { id: string; mods: EdgeMod[]; param?: 'edge_radius' | 'chamfer' } | null = null;
  const sameEdge = (a: EdgeMod, b: EdgeMod) => a.kind === b.kind && a.at.join() === b.at.join() && a.n1.join() === b.n1.join() && a.n2.join() === b.n2.join();
  const sizeWord = () => (kind.get() === 'round' ? 'radius' : 'bevel');

  /** Changes the edges just rounded to the new size, if they are still there. */
  const resizeLast = (v: number) => {
    const doc = app.store.doc;
    const n = last && doc.nodes[last.id];
    if (!last || !n) { last = null; return; }
    const L = last;
    if (!L.param && !(n.edges ?? []).some((e) => L.mods.some((m) => sameEdge(e, m)))) { last = null; return; }
    const ok = app.tryApply(`Change ${sizeWord()}`, (d) => {
      const x = d.nodes[L.id];
      if (L.param && x.kind === 'part') x.params = { ...x.params, [L.param]: v };
      else x.edges = (x.edges ?? []).map((e) => (L.mods.some((m) => sameEdge(e, m)) ? { ...e, size: v } : e));
      return true;
    });
    if (!ok) return;
    const err = app.evalResult?.errors.get(L.id);
    if (err) {
      app.store.undo();
      toast(`A ${fmt(v)} mm ${sizeWord()} does not fit there: ${err} Try a smaller one.`, 'error', 6000);
      return;
    }
    L.mods = L.mods.map((m) => ({ ...m, size: v }));
    const count = L.param ? 'every edge' : `${L.mods.length} edge${L.mods.length === 1 ? '' : 's'}`;
    app.setStatus(`Changed ${count} of ${n.name} to a ${fmt(v)} mm ${sizeWord()}. Click more edges, or Esc to stop.`);
  };

  const edgesOf = (id: string) => {
    const doc = app.store.doc;
    const key = app.engine.innerKey(doc, id);
    let e = cache.get(key);
    if (!e) {
      const solid = app.engine.localSolid(doc, id);
      e = solid ? findEdges(solid) : { sharp: [], curved: [] };
      if (cache.size > 6) cache.clear();
      cache.set(key, e);
    }
    return e;
  };
  /** An edge as straight pieces: one for a straight edge, one per facet for a curved one. */
  const pieces = (edge: AnyEdge): Array<[Vec3, Vec3]> => {
    if (!('curved' in edge)) return [[edge.a, edge.b]];
    return edge.normals.map((_n, i) => [edge.pts[i], edge.pts[(i + 1) % edge.pts.length]] as [Vec3, Vec3]);
  };

  const draw = () => {
    app.viewport.clearToolLayer();
    if (!hover) return;
    const m = app.viewport.bodyMatrix(hover.id);
    if (!m) return;
    const segs = pieces(hover.edge).map(([a, b]) => [V(a).applyMatrix4(m), V(b).applyMatrix4(m)]);
    const wpp = app.viewport.worldPerPixel(segs[0][0].clone().add(segs[0][1]).multiplyScalar(0.5));
    for (const [a, b] of segs) app.viewport.toolLayer.add(rod(a, b, 2.2 * wpp));
    app.viewport.invalidate();
  };

  const pick = (e: { offsetX: number; offsetY: number }, hit: ToolHit | null) => {
    if (!hit) return null;
    const wpp = app.viewport.worldPerPixel(hit.point);
    const near = 22 * wpp;
    const p = { x: e.offsetX, y: e.offsetY };
    let best: AnyEdge | null = null;
    let bestPx = 16;
    const { sharp, curved } = edgesOf(hit.id);
    for (const edge of [...sharp, ...curved]) {
      for (const [a, b] of pieces(edge)) {
        // only edges by the point on the surface, so ones behind the part are not picked
        const A = V(a), B = V(b);
        const ab = B.clone().sub(A);
        const t = Math.max(0, Math.min(1, hit.local.clone().sub(A).dot(ab) / (ab.lengthSq() || 1)));
        if (A.clone().addScaledVector(ab, t).distanceTo(hit.local) > near) continue;
        const sa = app.viewport.toScreen(A.applyMatrix4(hit.matrix)), sb = app.viewport.toScreen(B.clone().applyMatrix4(hit.matrix));
        const d = sb.clone().sub(sa);
        const u = Math.max(0, Math.min(1, ((p.x - sa.x) * d.x + (p.y - sa.y) * d.y) / (d.lengthSq() || 1)));
        const px = Math.hypot(sa.x + d.x * u - p.x, sa.y + d.y * u - p.y);
        if (px < bestPx) { bestPx = px; best = edge; }
      }
    }
    return best ? { id: hit.id, edge: best } : null;
  };

  const selected = () => {
    const doc = app.store.doc;
    const id = app.store.selection.find((s) => doc.order.includes(s));
    return id ?? null;
  };
  const byRule = (rule: EdgeRule) => {
    const id = selected();
    if (!id) {
      toast('Select a body first, or click its edges one at a time.');
      return;
    }
    let msg = '';
    const before = new Set((app.store.doc.nodes[id]?.edges ?? []).map((e) => JSON.stringify(e)));
    const ok = app.tryApply(`${kind.get() === 'round' ? 'Round' : 'Bevel'} edges`, (d) => { msg = roundEdges(d, app.engine, id, rule, kind.get(), size.get()); return true; });
    if (!ok) return;
    const n = app.store.doc.nodes[id];
    const added = (n?.edges ?? []).filter((e) => !before.has(JSON.stringify(e)));
    last = added.length ? { id, mods: added } : n?.kind === 'part' && !n.edges?.length ? { id, mods: [], param: kind.get() === 'round' ? 'edge_radius' : 'chamfer' } : null;
    app.setStatus(`${msg} Type a new ${sizeWord()} in the bar to change it.`);
  };

  const kindSeg = segmented('Edge shape', [['round', 'Round', 'A smooth curve'], ['chamfer', 'Bevel', 'A flat, angled cut']], kind.get, (v) => {
    kind.set(v);
    last = null;
    labelSize();
    app.setStatus(tool.hint());
  });
  const sizeField = numberField('Radius', 'mm', size.get, (v) => {
    if (!(v > 0)) return;
    size.set(v);
    if (last) resizeLast(v);
    else app.setStatus(tool.hint());
  }, { min: 0.1, step: 0.5 });
  sizeField.input.title = 'Type the size, then click edges. It also changes the edges you just rounded.';
  const labelSize = () => {
    const span = sizeField.el.querySelector('span');
    if (span) span.textContent = kind.get() === 'round' ? 'Radius' : 'Bevel';
    sizeField.input.setAttribute('aria-label', kind.get() === 'round' ? 'Radius' : 'Bevel size');
  };
  const ruleBtn = (rule: EdgeRule, text: string, title: string) => h('button', { class: 'btn small', type: 'button', title, onclick: () => byRule(rule) }, text);
  const rules = h('span', { class: 'tool-group-inline' }, h('span', { class: 'tool-sub' }, 'Selected body:'),
    ruleBtn('all', 'All edges', 'Round or bevel every edge of the selected body'),
    ruleBtn('top', 'Top edges', 'Only the edges around faces that face up'),
    ruleBtn('upright', 'Upright edges', 'Only the edges that stand straight up, like the corners of a box'));

  const tool: BuildTool & { startKind?: EdgeMod['kind'] } = {
    kind: 'edges',
    label: 'Round edges',
    cursor: 'pointer',
    bar: h('div', { class: 'tool-controls' }, kindSeg.el, sizeField.el, rules),
    hint: () => `Type the ${sizeWord()} in the bar (now ${fmt(size.get())} mm), then click an edge to ${kind.get() === 'round' ? 'round it' : 'bevel it'}. Esc stops.`,
    move(e, hit) {
      const next = pick(e, hit);
      if (next?.id === hover?.id && next?.edge === hover?.edge) return;
      hover = next;
      app.viewport.setCursor(hover ? 'pointer' : hit ? 'default' : '');
      draw();
    },
    click(e, hit) {
      const target = pick(e, hit) ?? hover;
      if (!target) {
        if (hit) toast('Click right on an edge: it lights up when the pointer is over it.');
        return;
      }
      const { id, edge } = target;
      const s = size.get();
      let mod: EdgeMod;
      if ('curved' in edge) {
        // a round that reaches past the middle of a round end would meet itself
        const why = curvedTooBig(edge, kind.get(), s);
        if (why) {
          toast(why, 'error', 6000);
          return;
        }
        const { at, n2 } = curvedAnchor(edge);
        mod = { kind: kind.get(), size: s, n1: edge.n1, n2, at, curve: true };
      } else {
        // a round wider than the faces beside it would eat the whole face
        if (setback(edge, kind.get(), s) > edge.length + 1e-6 && edge.length < s) {
          toast(`That edge is only ${fmt(edge.length)} mm long: try a size under ${fmt(edge.length)} mm.`, 'error');
          return;
        }
        const why = sharpTooBig(edge, kind.get(), s);
        if (why) {
          toast(why, 'error', 6000);
          return;
        }
        const at = V(edge.a).add(V(edge.b)).multiplyScalar(0.5);
        mod = { kind: kind.get(), size: s, n1: edge.n1, n2: edge.n2, at: [at.x, at.y, at.z].map((v) => Math.round(v * 1e4) / 1e4) as Vec3 };
      }
      const name = app.store.doc.nodes[id]?.name ?? 'the body';
      const ok = app.tryApply(`${kind.get() === 'round' ? 'Round' : 'Bevel'} an edge of ${name}`, (d) => { addEdges(d, id, [mod]); return true; });
      if (!ok) return;
      app.store.select([id]);
      hover = null;
      draw();
      const err = app.evalResult?.errors.get(id);
      if (err) {
        app.store.undo();
        toast(`That size does not fit there: ${err} Try a smaller size.`, 'error', 6000);
        return;
      }
      last = last && last.id === id && !last.param ? { id, mods: [...last.mods, mod] } : { id, mods: [mod] };
      const many = last.mods.length > 1;
      app.setStatus(`${kind.get() === 'round' ? 'Rounded' : 'Bevelled'} ${many ? `${last.mods.length} edges` : 'an edge'} of ${name} by ${fmt(s)} mm. Type a new ${sizeWord()} in the bar to change ${many ? 'them' : 'it'}, click more edges, or Esc to stop.`);
    },
    leave() { hover = null; draw(); },
    refresh() {
      // Fillet (F) and Chamfer start the tool on rounds or bevels
      if (tool.startKind) { kind.set(tool.startKind); tool.startKind = undefined; }
      kindSeg.update();
      sizeField.update();
      labelSize();
    },
    stop() { hover = null; last = null; },
  };
  return tool;
}
