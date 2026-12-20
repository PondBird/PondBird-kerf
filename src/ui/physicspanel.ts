import type { App } from '../app';
import type { PhysicsBodySetting } from '../core/types';
import { getMaterial, SOFT_E } from '../core/materials';
import { componentOf } from '../core/components';
import { topLevelOf } from '../core/doc';
import { CONVEYOR_ID, DEFAULT_BELT_SPEED, EARTH_G, physicsSettings } from '../physics/model';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

/** Gravity presets, m/s². */
const PLACES: [string, number][] = [['Off', 0], ['Moon', 1.62], ['Mars', 3.71], ['Earth', EARTH_G]];
const SPEEDS: [string, number][] = [['Real time', 1], ['2× slower', 0.5], ['4× slower', 0.25], ['10× slower', 0.1], ['40× slower', 0.025]];
const DIRS = ['+x', '-x', '+y', '-y', '+z', '-z'] as const;
const DIR_NAME: Record<(typeof DIRS)[number], string> = {
  '+x': 'Along +X', '-x': 'Along −X', '+y': 'Along +Y', '-y': 'Along −Y', '+z': 'Up (+Z)', '-z': 'Down (−Z)',
};

const gText = (g: number) => `${Number(g.toFixed(2))} m/s²`;
const speedText = (mms: number) => (mms >= 1000 ? `${Number((mms / 1000).toFixed(2))} m/s` : `${Math.round(mms)} mm/s`);

/** Simulate workspace (real-world physics): gravity, the floor, slow motion, and how each part starts. */
export function createPhysicsPanel(app: App) {
  const clock = h('span', { class: 'panel-count' });
  const body = h('div', { class: 'ph' });
  const el = h('section', { class: 'panel-section ph-section' },
    h('header', { class: 'panel-head' }, h('h2', {}, 'Simulate'), clock),
    body);
  /** Live figures for the selected part, filled in as the physics runs. */
  let live: { index: number; speed: HTMLElement; spin: HTMLElement; height: HTMLElement; belt?: { index: number; el: HTMLElement } } | null = null;
  let behind: HTMLElement | null = null;
  let lastTick = 0;

  const fig = (label: string, value: HTMLElement | string) => h('div', { class: 'rn-fig' }, h('dt', {}, label), h('dd', {}, value));

  function gravityField() {
    const set = physicsSettings(app.store.doc);
    const out = h('output', { for: 'ph-gravity', class: 'ph-value' }, gText(set.gravity));
    const range = h('input', { id: 'ph-gravity', type: 'range', min: 0, max: EARTH_G, step: 0.01, value: String(set.gravity) });
    // follows the slider straight away; the setting is kept (and can be undone) when it is let go
    range.addEventListener('input', () => {
      const g = Number(range.value);
      out.textContent = gText(g);
      app.physics.world?.setGravity(g);
    });
    range.addEventListener('change', () => app.setGravity(Number(range.value)));
    const presets = h('div', { class: 'segmented ph-presets', role: 'group', 'aria-label': 'Gravity presets' },
      PLACES.map(([name, g]) => h('button', {
        class: 'seg', type: 'button', 'aria-pressed': String(Math.abs(set.gravity - g) < 0.005),
        title: g ? `${name}: ${gText(g)}` : 'No gravity, as in space',
        onclick: () => app.setGravity(g),
      }, name)));
    return h('div', { class: 'field ph-gravity' },
      h('div', { class: 'ph-label-row' }, h('label', { for: 'ph-gravity' }, 'Gravity'), out),
      range, presets);
  }

  function worldFields() {
    const set = physicsSettings(app.store.doc);
    const floor = h('input', { type: 'checkbox', checked: set.floor, onchange: () => app.setFloor(floor.checked) });
    const speed = set.speed ?? 1;
    const sel = h('select', { id: 'ph-speed', onchange: () => app.setPhysicsSpeed(Number(sel.value)) },
      SPEEDS.map(([name, v]) => h('option', { value: String(v), selected: Math.abs(v - speed) < 1e-9 }, name)));
    return [
      h('label', { class: 'check', title: 'Parts land on the grid. Parts drawn below it start standing on it.' }, floor, 'The grid is the floor'),
      h('div', { class: 'field' }, h('label', { for: 'ph-speed' }, 'Show it at'), sel),
    ];
  }

  function holdField(id: string, s: PhysicsBodySetting, conveyor: boolean, belt: boolean) {
    if (conveyor) return h('p', { class: 'muted small' }, 'Conveyors stay where they are; their belt moves. A motor on a roller\'s axle is mounted on it.');
    if (belt) return h('p', { class: 'muted small' }, 'A belt is held by what holds its rollers, and carries what sits on it.');
    const sel = h('select', {
      id: 'ph-hold',
      onchange: () => app.setPhysicsBody(id, { hold: sel.value === 'auto' ? undefined : (sel.value as PhysicsBodySetting['hold']) }),
    },
    h('option', { value: 'auto', selected: !s.hold || s.hold === 'auto' }, 'Joined to the parts it touches'),
    h('option', { value: 'loose', selected: s.hold === 'loose' }, 'Loose: rests on and knocks into parts'),
    h('option', { value: 'fixed', selected: s.hold === 'fixed' }, 'Fixed in place, like a clamped part'));
    return h('div', { class: 'field' }, h('label', { for: 'ph-hold' }, 'Held'), sel);
  }

  function numberField(id: string, label: string, value: number, step: number, max: number, set: (v: number) => void) {
    const input = h('input', { id, class: 'num', type: 'number', step, value: String(value), inputmode: 'decimal' });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (Number.isFinite(v) && Math.abs(v) <= max) set(v);
      else input.value = String(value);
    });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  }

  function startFields(id: string, s: PhysicsBodySetting) {
    const axis = h('select', { id: 'ph-spin-axis', onchange: () => app.setPhysicsBody(id, { spinAxis: axis.value === 'z' ? undefined : (axis.value as 'x' | 'y') }) },
      (['z', 'x', 'y'] as const).map((a) => h('option', { value: a, selected: (s.spinAxis ?? 'z') === a }, `Its own ${a.toUpperCase()}`)));
    const dir = h('select', {
      id: 'ph-launch-dir',
      onchange: () => app.setPhysicsBody(id, { launch: { speed: s.launch?.speed ?? 0, dir: dir.value as (typeof DIRS)[number] } }),
    }, DIRS.map((d) => h('option', { value: d, selected: (s.launch?.dir ?? '+x') === d }, DIR_NAME[d])));
    return [
      h('div', { class: 'ph-pair' },
        numberField('ph-spin', 'Spin (rpm)', s.spin ?? 0, 100, 100000, (v) => app.setPhysicsBody(id, { spin: v || undefined })),
        h('div', { class: 'field' }, h('label', { for: 'ph-spin-axis' }, 'Spin axis'), axis)),
      h('div', { class: 'ph-pair' },
        numberField('ph-launch', 'Launch (mm/s)', s.launch?.speed ?? 0, 100, 100000,
          (v) => app.setPhysicsBody(id, { launch: v ? { speed: v, dir: s.launch?.dir ?? '+x' } : undefined })),
        h('div', { class: 'field' }, h('label', { for: 'ph-launch-dir' }, 'Direction'), dir)),
    ];
  }

  function partCard(id: string) {
    const doc = app.store.doc;
    const n = doc.nodes[id];
    const set = physicsSettings(doc).bodies[id] ?? {};
    const conveyor = componentOf(doc, id)?.def.id === CONVEYOR_ID;
    const beltPart = n.kind === 'part' && n.shape === 'belt';
    const model = app.physics.model;
    const beltIndex = model ? model.belts.findIndex((b) => b.id === id) : -1;
    const belt = beltIndex >= 0 ? model!.belts[beltIndex] : null;
    const index = model ? model.bodies.findIndex((b) => b.bodies.includes(id)) : -1;
    const mb = index >= 0 ? model!.bodies[index] : null;
    const m = getMaterial(n.material);
    const speed = h('span', {}, '–'), spin = h('span', {}, '–'), height = h('span', {}, '–');
    const beltNow = h('span', {}, '–');
    live = index >= 0 ? { index, speed, spin, height, belt: belt ? { index: beltIndex, el: beltNow } : undefined } : null;
    const driver = belt?.drive ? model!.bodies[belt.drive.body]?.name : '';
    const others = mb ? mb.bodies.filter((b) => b !== id).map((b) => doc.nodes[b]?.name ?? b) : [];
    const how = mb?.fixed ? 'Held in place.'
      : mb?.soft ? `${m.name} is soft: it bends under load as the real material would.`
        : others.length ? `Moves as one with ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}.`
          : m.E < SOFT_E ? `${m.name} is soft, but this shape is too short or held too many ways to bend here.` : '';
    return h('article', { class: 'rn-card ph-part' },
      h('div', { class: 'rn-card-head' }, h('span', { class: 'rn-name' }, n.name), h('span', { class: 'rn-kind' }, m.name)),
      mb ? h('dl', { class: 'rn-figs' },
        belt ? fig('Belt', beltNow) : fig('Speed', speed), fig('Spin', spin), fig('Centre', height),
        fig('Mass', mb.mass.mass >= 1 ? `${Number(mb.mass.mass.toFixed(2))} kg` : `${Number((mb.mass.mass * 1000).toFixed(1))} g`)) : null,
      how && !beltPart ? h('p', { class: 'rn-kind' }, how) : null,
      holdField(id, set, conveyor, beltPart),
      belt?.drive ? h('p', { class: 'muted small' }, `${driver} turns it: the belt goes as fast as that roller's rim.`)
        : conveyor || beltPart
          ? numberField('ph-belt', beltPart ? 'Belt speed with no motor (mm/s, negative runs it back)' : 'Belt speed (mm/s, negative runs it back)',
            set.beltSpeed ?? (conveyor ? DEFAULT_BELT_SPEED : 0), 10, 5000, (v) => app.setPhysicsBody(id, { beltSpeed: v }))
          : set.hold === 'fixed' ? null : h('div', { class: 'ph-start' }, h('h3', { class: 'rn-sub' }, 'At the start'), startFields(id, set)));
  }

  function render() {
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement.id : '';
    const p = app.physics;
    const doc = app.store.doc;
    live = null;
    behind = h('p', { class: 'muted small ph-behind', hidden: true });
    const parts: (HTMLElement | null)[] = [];
    if (p.error) parts.push(h('p', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, p.error)));
    else if (!p.engine) parts.push(h('p', { class: 'ph-loading' }, 'Loading the physics engine…'));
    parts.push(
      h('p', { class: 'rn-intro' }, 'Parts fall, roll, bounce, spin and knock into each other as real ones would, each with its own material\'s weight, grip and bounce. Rubber and foam bend. Motors, gears, pins, belts and conveyors work. Drag a part to pull it about.'),
      gravityField(), ...worldFields(), behind);
    if (!doc.order.length) {
      parts.push(h('p', { class: 'rn-empty' }, 'Add some parts in Design to see them move.'));
    } else {
      const sel = [...new Set(app.store.selection.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id)))];
      if (sel.length === 1) parts.push(partCard(sel[0]));
      else parts.push(h('p', { class: 'muted small' }, 'Click a part to see its speed and set how it starts: spinning, launched, loose or held in place.'));
    }
    const notes = p.model?.notes ?? [];
    if (notes.length) {
      parts.push(h('h3', { class: 'rn-sub' }, 'Check these'),
        h('ul', { class: 'rn-notes' }, notes.map((n) => h('li', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, n)))));
    }
    body.replaceChildren(...parts.filter((x): x is HTMLElement => !!x));
    if (focused) document.getElementById(focused)?.focus();
    tick(true);
  }

  /** Updates the clock and the selected part's figures, a few times a second. */
  function tick(now = false) {
    const t = performance.now();
    if (!now && t - lastTick < 200) return;
    lastTick = t;
    const w = app.physics.world;
    clock.textContent = w ? `${w.time.toFixed(1)} s` : '';
    if (behind) {
      const slow = !!w && app.physics.playing && w.keptUp < 0.9;
      behind.hidden = !slow;
      if (slow) behind.textContent = `Running at ${Math.round(w!.keptUp * 100)}% of the speed asked for: this design takes a lot of working out.`;
    }
    if (live && w) {
      const r = w.readout(live.index);
      live.speed.textContent = speedText(r.speed);
      live.spin.textContent = `${Math.round(r.rpm).toLocaleString('en')} rpm`;
      const floor = app.physics.model?.floor;
      live.height.textContent = `${Math.round(r.height - (floor ?? 0))} mm${floor !== null && floor !== undefined ? ' up' : ''}`;
      if (live.belt) live.belt.el.textContent = speedText(Math.abs(w.beltSpeed(live.belt.index)));
    }
  }

  return { el, render, tick };
}
