import type { App } from '../app';
import type { Doc, DocNode, PartNode } from '../core/types';
import { analyzeMechanism, type Mechanism } from '../core/mechanism';
import { drillHole, roundEdges } from '../core/build';
import { nothingIn, worldMatrix } from '../core/doc';
import { Vector3 } from 'three';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

/**
 * Guided first builds: a card over the view that walks a beginner through a
 * small project one step at a time. Each step ticks itself off by looking at
 * the design, so it does not matter how the step was done (toolbar, keys,
 * Properties or the assistant), and "Do it for me" is there for anyone stuck.
 */

interface Step {
  title: string;
  /** What to do, in the user's words. */
  text: string;
  done(c: Check): boolean;
  /** CSS selector of the control to point at with "Show me"; alternatives split by ' || ', the first found wins. */
  point?: string;
  /** What "Do it for me" does. */
  doIt?(app: App, c: Check): void;
}

export interface Guide {
  id: string;
  title: string;
  summary: string;
  icon: keyof typeof ICONS;
  steps: Step[];
  /** Said when every step is done. */
  finish: string;
}

/** What the steps look at, worked out once per change of the design. */
class Check {
  private mech: Mechanism | null = null;
  constructor(readonly app: App, readonly doc: Doc) {}
  /** Every node under the top-level bodies, with the body it belongs to. */
  nodes(): Array<{ node: DocNode; top: string }> {
    const out: Array<{ node: DocNode; top: string }> = [];
    const walk = (id: string, top: string) => {
      const n = this.doc.nodes[id];
      if (!n) return;
      out.push({ node: n, top });
      if (n.kind !== 'part') for (const c of n.children) walk(c, top);
    };
    for (const id of this.doc.order) walk(id, id);
    return out;
  }
  parts(shape: PartNode['shape']): Array<{ node: PartNode; top: string }> {
    return this.nodes().filter((x): x is { node: PartNode; top: string } => x.node.kind === 'part' && x.node.shape === shape);
  }
  /** Top-level bodies that are not library components. */
  made(): string[] {
    return this.doc.order.filter((id) => !this.doc.nodes[id]?.component);
  }
  motors(): string[] {
    return this.doc.order.filter((id) => /motor/.test(this.doc.nodes[id]?.component?.id ?? ''));
  }
  mechanism(): Mechanism {
    this.mech ??= analyzeMechanism(this.doc, this.app.engine);
    return this.mech;
  }
}

const tagBox = (c: Check) => c.parts('box').find((b) => !c.doc.nodes[b.top]?.component);

/** The tag's top face, the direction it is longest in, and where its hole is (if it has one). */
function tagLayout(app: App, c: Check) {
  const t = tagBox(c);
  if (!t) return null;
  const box = app.worldBox(t.top);
  if (!box) return null;
  const size = box.getSize(new Vector3());
  const along = size.x >= size.y ? 0 : 1;
  const hole = c.parts('hole').find((x) => x.top === t.top);
  const holeAt = hole ? new Vector3().setFromMatrixPosition(worldMatrix(c.doc, hole.node.id)) : null;
  return { top: t.top, box, along, hole: hole?.node, holeAt };
}

export const GUIDES: Guide[] = [
  {
    id: 'key-tag',
    title: 'Make a key tag',
    summary: 'A first part in five steps: a shape, its size, a hole, rounded edges and your name.',
    icon: 'learn',
    finish: 'That is a real part: 3D print, at the right of the toolbar, lays it out for your printer and gives you the file to print. Try the next guide to make something move.',
    steps: [
      {
        title: 'Add a box',
        text: 'Click Box in the toolbar at the top. It appears in the middle of the view.',
        point: '.toolbar .tool[title^="Box"]',
        done: (c) => !!tagBox(c),
        doIt: (app) => app.addShape('box'),
      },
      {
        title: 'Make it tag-sized',
        text: 'With the box selected, type 50 in Width, 20 in Depth and 4 in Height in Properties on the left. Or press Q and drag its top face down.',
        point: '.props .field',
        done: (c) => {
          const b = tagBox(c)?.node;
          if (!b) return false;
          const w = Number(b.params.width), d = Number(b.params.depth), ht = Number(b.params.height);
          return ht <= 8 && Math.max(w, d) >= 2.5 * ht && Math.max(w, d) >= 25;
        },
        doIt: (app, c) => {
          const b = tagBox(c);
          if (!b) return;
          app.tryApply('Make it tag-sized', (d) => {
            const n = d.nodes[b.node.id] as PartNode;
            n.params = { ...n.params, width: 50, depth: 20, height: 4 };
            // sit on the ground again
            if (n.id === b.top) n.position = [n.position[0], n.position[1], 2];
          });
          app.store.select([b.top]);
        },
      },
      {
        title: 'Drill a hole for the ring',
        text: 'Choose Drill, pick Any size and type 5 in Ø, then click near one end of the tag. The hole goes straight through.',
        point: '.toolbar .tool[title^="Click a face to drill"]',
        done: (c) => c.nodes().some(({ node }) => node.kind === 'combine' && node.op === 'subtract'
          && node.children.slice(1).some((k) => c.doc.nodes[k]?.kind === 'part' && (c.doc.nodes[k] as PartNode).shape === 'hole')),
        doIt: (app, c) => {
          const t = tagLayout(app, c);
          if (!t) return;
          const p = t.box.getCenter(new Vector3());
          p.setComponent(t.along, t.box.min.getComponent(t.along) + 7);
          app.stopTool();
          const body = app.tryApply('Drill a hole for the ring', (d) => drillHole(d, app.engine, {
            body: t.top, point: [p.x, p.y, t.box.max.z], normal: [0, 0, 1], size: 'CUSTOM', diameter: 5, depth: 'through',
          }).body);
          if (body) app.store.select([body]);
        },
      },
      {
        title: 'Round the edges',
        text: 'Choose Round, set the size to 1.5 mm and click Top edges, or click edges one at a time. Hover shows which edge you will get.',
        point: '.toolbar .tool[title^="Round or bevel"]',
        done: (c) => c.nodes().some(({ node }) => (node.edges?.length ?? 0) > 0
          || (node.kind === 'part' && (Number(node.params.edge_radius) > 0 || Number(node.params.chamfer) > 0))),
        doIt: (app, c) => {
          const t = tagLayout(app, c);
          if (!t) return;
          app.stopTool();
          app.tryApply('Round the edges', (d) => roundEdges(d, app.engine, t.top, 'top', 'round', 1.5));
          app.store.select([t.top]);
        },
      },
      {
        title: 'Put your name on it',
        text: 'Select the tag, then Shapes, Text: it sits on top. Type your name in Properties, then shift-click the tag and choose Join.',
        point: '.toolbar .tool[title^="More shapes"]',
        done: (c) => c.nodes().some(({ node }) => node.kind === 'combine' && node.op === 'union'
          && node.children.some((k) => c.doc.nodes[k]?.kind === 'part' && (c.doc.nodes[k] as PartNode).shape === 'text')),
        doIt: (app, c) => {
          const t = tagLayout(app, c);
          if (!t) return;
          let text = c.parts('text').find((x) => x.top === x.node.id)?.top;
          if (!text) {
            // in the space beside the hole, sized to fit it
            const a = t.along;
            let lo = t.box.min.getComponent(a) + 2, hi = t.box.max.getComponent(a) - 2;
            if (t.holeAt && t.hole) {
              const r = (Number(t.hole.params.diameter) || 5) / 2 + 2;
              const hx = t.holeAt.getComponent(a);
              if (hx - lo < hi - hx) lo = hx + r; else hi = hx - r;
            }
            const across = t.box.getSize(new Vector3()).getComponent(1 - a);
            const letters = Math.max(4, Math.min(8, (hi - lo) / 3.6, across * 0.55));
            app.store.select([t.top]);
            app.addShape('text', { params: { text: 'KEYS', letter_height: Math.round(letters * 2) / 2, height: 1.5 }, name: 'Name' });
            text = app.store.selection[0];
            if (!text || text === t.top) return;
            const mid = (lo + hi) / 2;
            app.tryApply('Move the name', (d) => {
              const n = d.nodes[text!];
              const pos = [...n.position] as [number, number, number];
              pos[a] = mid;
              n.position = pos;
              if (a === 1) n.rotation = [0, 0, 90];
            });
          }
          app.store.select([t.top, text]);
          app.combineSelected('union');
        },
      },
    ],
  },
  {
    id: 'gear-motor',
    title: 'Put a gear on a motor',
    summary: 'Connect parts and make them move: a motor, two gears that mesh, a battery, and Run.',
    icon: 'gear',
    finish: 'The motor drives both gears, and the big one turns slower with more force. Change the teeth in Properties and run it again to see the speeds change.',
    steps: [
      {
        title: 'Add a motor',
        text: 'Choose Components, then DC motor. Its parts stay editable, but it moves as one body.',
        point: '.toolbar .tool[title^="Motors, "]',
        done: (c) => c.motors().length > 0,
        doIt: (app) => { app.store.select([]); app.addComponent('dc-motor-130'); },
      },
      {
        title: 'Add a gear',
        text: 'With the motor selected, click Gear in the toolbar. Kerf picks a gear that suits the motor and puts it just past the end of the shaft.',
        point: '.toolbar .tool[title^="Involute spur gear"]',
        done: (c) => c.parts('gear').some((g) => !c.doc.nodes[g.top]?.component),
        doIt: (app, c) => {
          const motor = c.motors()[0];
          app.store.select(motor ? [motor] : []);
          app.addShape('gear');
        },
      },
      {
        title: 'Connect the gear to the shaft',
        text: 'Click Attach in the bar over the view: the gear goes on the end of the shaft, outside the motor, with its hole sized to grip the shaft. If the bar has gone, drag the gear close to the shaft and it comes back. Or choose Connect, click the gear, then the shaft.',
        point: '.attach-bar:not([hidden]) .btn.primary || .toolbar .tool[title^="Put a gear on a motor"]',
        done: (c) => {
          const motors = c.motors();
          return motors.length > 0 && c.mechanism().groups.some((g) => g.drivers.some((d) => motors.includes(d))
            && g.bodies.some((b) => c.parts('gear').some((p) => p.top === b)));
        },
        doIt: (app, c) => {
          const gear = c.parts('gear').find((g) => g.top === g.node.id);
          const motor = c.motors()[0];
          if (!gear || !motor) return;
          app.store.select([motor, gear.top]);
          app.connectSelected('grip');
        },
      },
      {
        title: 'Add a gear that meshes',
        text: 'Select the gear and click Gear again: the new one meshes with it, with twice the teeth so it turns at half the speed. Or drag any gear near it and click Attach.',
        point: '.toolbar .tool[title^="Involute spur gear"]',
        done: (c) => c.mechanism().meshes.length > 0,
        doIt: (app, c) => {
          const gear = c.parts('gear').find((g) => g.top === g.node.id);
          if (gear) app.addMeshingGear(gear.top, 2 * (Number(gear.node.params.teeth) || 20));
        },
      },
      {
        title: 'Add a battery',
        text: 'A motor only turns with something to run it. Choose Components, then Battery: Kerf runs the motor from it.',
        point: '.toolbar .tool[title^="Motors, "]',
        done: (c) => c.mechanism().batteries.length > 0,
        doIt: (app) => { app.store.select([]); app.addComponent('battery', { type: '18650' }); },
      },
      {
        title: 'Run it',
        text: 'Open the Run tab at the top. The motor spins the first gear, and that turns the second. Press Space to pause.',
        point: '.mode-tab[data-mode="run"]',
        done: (c) => c.app.mode === 'run',
        doIt: (app) => app.setMode('run'),
      },
    ],
  },
];

/** The card over the view while a guide is open. */
export function createGuideCard(app: App) {
  let guide: Guide | null = null;
  let viewing = 0;
  let check: { doc: Doc; mode: string; marks: boolean[] } | null = null;
  const el = h('section', { class: 'guide-card', 'aria-label': 'Guide', hidden: true });

  const marks = (): boolean[] => {
    if (!guide) return [];
    const doc = app.store.doc;
    if (check?.doc !== doc || check.mode !== app.mode) {
      const c = new Check(app, doc);
      check = { doc, mode: app.mode, marks: guide.steps.map((s) => { try { return s.done(c); } catch { return false; } }) };
    }
    return check.marks;
  };
  /** The first step not done yet; a step done out of order still counts. */
  const current = (m: boolean[]) => { const i = m.findIndex((d) => !d); return i < 0 ? m.length : i; };
  let lastCurrent = -1;

  const pointAt = (sel?: string) => {
    if (!sel) return;
    const target = sel.split(' || ').map((q) => document.querySelector<HTMLElement>(q)).find((t) => t);
    if (!target) return;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    target.classList.remove('guide-pulse');
    void target.offsetWidth;
    target.classList.add('guide-pulse');
    setTimeout(() => target.classList.remove('guide-pulse'), 2600);
  };

  function render() {
    if (!guide) { el.hidden = true; return; }
    const m = marks();
    const cur = current(m);
    // follow along as steps get done
    if (cur !== lastCurrent) { viewing = cur; lastCurrent = cur; }
    const g = guide;
    el.hidden = false;
    const finished = cur >= g.steps.length;
    el.replaceChildren(
      h('div', { class: 'guide-head' },
        h('span', { class: 'guide-icon' }, svgIcon(ICONS[g.icon], 16)),
        h('h2', {}, g.title),
        h('span', { class: 'guide-count' }, finished ? 'Done' : `Step ${cur + 1} of ${g.steps.length}`),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close the guide', title: 'Close the guide', onclick: () => close() }, svgIcon(ICONS.close, 14))),
      h('ol', { class: 'guide-steps' }, g.steps.map((s, i) => {
        const open = i === viewing && !finished;
        return h('li', { class: `guide-step${m[i] ? ' done' : ''}${open ? ' open' : ''}`, 'aria-current': i === cur ? 'step' : undefined },
          h('button', { class: 'guide-step-title', type: 'button', 'aria-expanded': String(open), onclick: () => { viewing = i; render(); } },
            h('span', { class: 'guide-mark', 'aria-hidden': 'true' }, m[i] ? svgIcon(ICONS.check, 12) : String(i + 1)),
            h('span', {}, s.title),
            m[i] ? h('span', { class: 'sr-only' }, ' (done)') : null),
          open ? h('div', { class: 'guide-step-body' },
            h('p', {}, s.text),
            h('div', { class: 'btn-row' },
              s.point ? h('button', { class: 'btn small', type: 'button', onclick: () => pointAt(s.point) }, 'Show me') : null,
              s.doIt && !m[i] ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => { s.doIt!(app, new Check(app, app.store.doc)); app.viewport.fitAll(); } }, 'Do it for me') : null)) : null);
      })),
      finished ? h('div', { class: 'guide-finish' },
        h('p', {}, g.finish),
        h('div', { class: 'btn-row' },
          next(g) ? h('button', { class: 'btn small primary', type: 'button', onclick: () => void openGuide(app, next(g)!) }, `Next: ${next(g)!.title}`) : null,
          h('button', { class: 'btn small', type: 'button', onclick: () => close() }, 'Close'))) : '');
  }

  const next = (g: Guide) => GUIDES[GUIDES.indexOf(g) + 1];
  function close() {
    guide = null;
    check = null;
    render();
  }
  function start(g: Guide) {
    guide = g;
    check = null;
    lastCurrent = -1;
    render();
  }
  app.onChange(render);
  return { el, render, start, close, get guide() { return guide; } };
}

let card: ReturnType<typeof createGuideCard> | null = null;
export function mountGuide(app: App, host: HTMLElement) {
  card = createGuideCard(app);
  host.append(card.el);
}

/** Starts a guide on a fresh design, keeping the one on screen in My designs. */
export async function openGuide(app: App, g: Guide) {
  if (!nothingIn(app.store.doc)) await app.newDesign(null);
  app.setMode('design');
  card?.start(g);
}

/** Buttons for the start screen and Help. */
export function guideButtons(app: App, before?: () => void): HTMLElement[] {
  return GUIDES.map((g) => h('button', { class: 'start-card guide-pick', type: 'button', onclick: () => { before?.(); void openGuide(app, g); } },
    h('span', { class: 'start-icon' }, svgIcon(ICONS[g.icon], 22)),
    h('span', { class: 'start-text' }, h('strong', {}, g.title), h('span', {}, g.summary))));
}
