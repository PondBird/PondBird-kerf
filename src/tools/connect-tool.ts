/**
 * Connect: click a shaft, hole or gear on the part to move, then the one to
 * connect it to. A gear goes onto a motor shaft (its bore sized to grip it, or
 * to turn freely), a pin into a hole, and two gears are set where their teeth
 * mesh. Rings show the feature under the pointer.
 */
import { Mesh, MeshBasicMaterial, Quaternion, TorusGeometry, Vector3 } from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import type { Doc, Vec3 } from '../core/types';
import { connect, featureAt, roundFeatures, type Fit, type RoundFeature } from '../core/features';
import { COLORS, type ToolHit } from '../viewport/viewport';
import { h, toast } from '../ui/dom';
import { rod } from './edges-tool';
import { segmented, setting, type BuildTool } from './tool';

const V = (v: Vec3) => new Vector3(v[0], v[1], v[2]);

export function createConnectTool(app: App): BuildTool {
  const fit = setting<Fit>('connect.fit', 'grip');
  let first: RoundFeature | null = null;
  let hover: RoundFeature | null = null;
  const cache = new WeakMap<Doc, RoundFeature[]>();

  const features = () => {
    const doc = app.store.doc;
    let f = cache.get(doc);
    if (!f) { f = roundFeatures(doc); cache.set(doc, f); }
    return f;
  };
  const featureUnder = (hit: ToolHit | null) => (hit ? featureAt(features(), hit.id, [hit.point.x, hit.point.y, hit.point.z]) : null);

  const show = (f: RoundFeature, color = COLORS.dykem, label = true) => {
    const vp = app.viewport;
    const o = V(f.origin), d = V(f.dir).normalize();
    const a = o.clone().addScaledVector(d, f.t0), b = o.clone().addScaledVector(d, f.t1);
    const wpp = vp.worldPerPixel(a.clone().add(b).multiplyScalar(0.5));
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d);
    const r = f.kind === 'gear' ? f.radius : f.radius + (f.kind === 'shaft' || f.kind === 'end' ? 0.15 : -0.15);
    // a slot gets a ring at each of its rounded ends
    const along = f.slide ? [-f.slide.half, f.slide.half].map((t) => V(f.slide!.dir).normalize().multiplyScalar(t)) : [new Vector3()];
    for (const p of [a, b]) {
      for (const off of along) {
        const ring = new Mesh(new TorusGeometry(Math.max(r, 0.3), 1.5 * wpp, 8, 64), new MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
        ring.position.copy(p).add(off);
        ring.quaternion.copy(q);
        ring.renderOrder = 12;
        vp.toolLayer.add(ring);
      }
    }
    const reach = Math.max(6, 0.4 * (f.t1 - f.t0));
    vp.toolLayer.add(rod(a.clone().addScaledVector(d, -reach), b.clone().addScaledVector(d, reach), 0.9 * wpp, color, 0.8));
    if (label) {
      const el = document.createElement('div');
      el.className = 'dim-label tool-tag';
      el.textContent = f.label;
      const tag = new CSS2DObject(el);
      tag.position.copy(b).addScaledVector(d, reach + 4 * wpp);
      vp.toolLayer.add(tag);
    }
  };

  const draw = () => {
    app.viewport.clearToolLayer();
    if (first) show(first, COLORS.fixed, !hover || hover.body === first.body);
    if (hover && hover !== first) show(hover);
    app.viewport.invalidate();
  };

  const report = (res: { message: string; warning?: string }) => {
    app.setStatus(res.message);
    if (res.warning) toast(res.warning, 'info', 8000);
    else toast(res.message, 'info', 5000);
  };

  const fitSeg = segmented('Fit', [
    ['grip', 'Grips', 'Size the hole to the shaft, so they turn together (a gear on a motor shaft). A pin through the end of a bar is joined to it'],
    ['free', 'Turns freely', 'Leave a 0.3 mm gap so it turns or slides on the shaft. A pin through the end of a bar gets a hole, so the bar turns on it'],
    ['keep', 'Keep sizes', 'Only move it; change no sizes'],
  ], fit.get, (v) => fit.set(v));
  const autoBtn = h('button', { class: 'btn small', type: 'button', title: 'Connect the two selected bodies by their best-matching shaft, hole or gear', onclick: () => app.connectSelected(fit.get()) }, 'Connect the 2 selected');
  const attachBtn = h('button', { class: 'btn small', type: 'button', title: 'Attach every pin, gear and shaft that is roughly in place, all at once (Shift+J)', onclick: () => { first = null; hover = null; draw(); app.attachParts(); } }, 'Attach all');

  const tool: BuildTool = {
    kind: 'connect',
    label: 'Connect',
    cursor: 'pointer',
    bar: h('div', { class: 'tool-controls' }, fitSeg.el, autoBtn, attachBtn),
    hint: () => first
      ? `Now click where it goes: a shaft, a hole, a slot, the end of a bar or a gear on another part. Esc picks again.`
      : 'Click the shaft, hole, slot, bar end or gear of the part to move (a pin, a gear, a wheel…). Rings show what you will pick. Esc stops.',
    move(_e, hit) {
      const f = featureUnder(hit);
      const next = f && (!first || f.body !== first.body) ? f : null;
      if (next === hover) return;
      hover = next;
      app.viewport.setCursor(hover ? 'pointer' : hit ? 'not-allowed' : '');
      draw();
    },
    click(_e, hit) {
      const f = featureUnder(hit);
      if (!f) {
        if (hit) toast(`${app.store.doc.nodes[hit.id]?.name ?? 'That part'} has no shaft, hole, slot, bar end or gear there. Click right on one: it shows a ring.`);
        return;
      }
      if (!first) {
        first = f;
        hover = null;
        draw();
        app.setStatus(tool.hint());
        return;
      }
      if (f.body === first.body) {
        first = f;
        draw();
        return;
      }
      const mover = first;
      const doc = app.store.doc;
      let res: ReturnType<typeof connect> | undefined;
      const ok = app.tryApply(`Connect ${doc.nodes[mover.body]?.name ?? 'part'}`, (d) => { res = connect(d, mover, f, fit.get(), app.engine); return true; });
      first = null;
      hover = null;
      draw();
      if (!ok || !res) return;
      const moved = (res as { body?: string }).body ?? mover.body;
      if (app.store.doc.nodes[moved]) app.store.select([moved]);
      report(res);
    },
    leave() { hover = null; draw(); },
    back() {
      if (!first) return false;
      first = null;
      draw();
      app.setStatus(tool.hint());
      return true;
    },
    refresh() {
      const doc = app.store.doc;
      autoBtn.disabled = app.store.selection.filter((s) => doc.order.includes(s)).length !== 2;
    },
    stop() { first = null; hover = null; },
  };
  return tool;
}
