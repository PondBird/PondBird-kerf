import type { App } from '../app';
import type { Joint, JointSpec, PhysicsBodySetting } from '../core/types';
import { sayJoint } from '../core/joints';
import { sayLink } from '../core/links';
import { getMaterial, SOFT_E } from '../core/materials';
import { componentOf, knownKg } from '../core/components';
import { topLevelOf } from '../core/doc';
import { BRAKE_TORQUE, CONVEYOR_ID, DEFAULT_BELT_SPEED, EARTH_G, physicsSettings, type CoilRun, type PhysicsModel } from '../physics/model';
import { environmentInfo } from '../physics/environments';
import { ICONS } from './icons';
import { lackNotice } from './lacks';
import { placePicker } from './places';
import { createControls } from './circuit/controls';
import { partDef } from '../circuit/parts';
import { isPlaced } from '../circuit/placed';
import { SENSED } from '../circuit/rig';
import type { Circuit } from '../circuit/types';
import { h, svgIcon } from './dom';

/** What a spring is held by, and how stiff it is. */
function springHow(c: CoilRun, model: PhysicsModel): string {
  const [a, b] = c.ends.map((e) => (e >= 0 ? model.bodies[e].name : ''));
  const how = `It pushes back ${Number(c.rate.toPrecision(2))} N for each mm.`;
  if (a && b) return a === b ? `Both ends are on ${a}, so nothing squashes it.` : `Between ${a} and ${b}. ${how}`;
  return a || b ? `Held by ${a || b} at one end, free at the other. ${how}` : `Held by nothing: put it between two parts, touching both. ${how}`;
}

/** Gravity presets, m/s². */
const PLACES: [string, number][] = [['Off', 0], ['Moon', 1.62], ['Mars', 3.71], ['Earth', EARTH_G]];
const SPEEDS: [string, number][] = [['Real time', 1], ['2× slower', 0.5], ['4× slower', 0.25], ['10× slower', 0.1], ['40× slower', 0.025]];
const DIRS = ['+x', '-x', '+y', '-y', '+z', '-z'] as const;
const DIR_NAME: Record<(typeof DIRS)[number], string> = {
  '+x': 'Along +X', '-x': 'Along −X', '+y': 'Along +Y', '-y': 'Along −Y', '+z': 'Up (+Z)', '-z': 'Down (−Z)',
};

/** Letters for joints moved by hand: above and below each other on a keyboard. */
const KEY_PAIRS: [string, string][] = [['q', 'a'], ['w', 's'], ['e', 'd'], ['r', 'f'], ['t', 'g'], ['y', 'h'], ['u', 'j'], ['i', 'k'], ['o', 'l']];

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
  let live: { index: number; speed: HTMLElement; spin: HTMLElement; height: HTMLElement; coil?: { squash: HTMLElement; push: HTMLElement }; belt?: { index: number; el: HTMLElement } } | null = null;
  let behind: HTMLElement | null = null;
  /** The figures of what flies. */
  let flying: { state: HTMLElement; up: HTMLElement; pace: HTMLElement } | null = null;
  /** What each joint is doing, filled in as the physics runs. */
  let liveJoints: { id: string; turn: boolean; driven: boolean; pedal?: 'throttle' | 'brake'; el: HTMLElement; motor?: { most: number; el: HTMLElement } }[] = [];
  /** The "connect two turning parts" form being filled in. */
  let linking: { how: 'gears' | 'chain' | 'belt'; from: string; to: string } | null = null;
  /** The "make it move" form being filled in, for one part. */
  let making: { id: string; how: 'turns_on' | 'slides_on' | 'fixed_to'; on: string; axis: string; at: string } | null = null;
  let lastTick = 0;
  // ---- the circuits in the design, while their code runs
  const keyOf = (c: Circuit, ref: string) => `${c.id}/${ref}`;
  const around = createControls({
    get: (c, p, key, d) => app.physics.rig?.controls[keyOf(c, p.ref)]?.[key] ?? d, set: (c, p, key, v) => app.physics.rig?.sim.setControl(keyOf(c, p.ref), key, v),
    live: (c, p) => app.physics.rig?.sim.live.get(keyOf(c, p.ref)), phone: (c, p) => app.physics.rig?.sim.phone.get(keyOf(c, p.ref)) ?? '', send: (c, p, text) => app.physics.rig?.sim.phoneSend(keyOf(c, p.ref), text),
  });
  let boards: { key: string; el: HTMLElement; log: HTMLElement }[] = [], faults: HTMLElement | null = null, said = 0;
  function circuitCards(): HTMLElement[] {
    around.clear(); boards = []; faults = null;
    const rig = app.physics.rig, doc = app.store.doc;
    if (!rig) return [];
    const cards = (doc.circuits ?? []).map((c) => {
      const here = isPlaced(doc, c), rows = around.rows(c, (p, key) => (here && (SENSED[partDef(p.type).sim] ?? []).includes(key)) || (here && key === 'load'));
      const runs = c.parts.filter((p) => partDef(p.type).runs).map((p) => {
        const state = h('span', { class: 'rn-kind' }), log = h('pre', { class: 'ph-serial', 'aria-label': `Messages from ${p.ref}`, hidden: true });
        boards.push({ key: keyOf(c, p.ref), el: state, log });
        return h('div', { class: 'ph-board' }, h('div', { class: 'rn-card-head' }, h('span', { class: 'rn-name' }, `${partDef(p.type).name.replace(/ \(.*\)$/, '')} ${p.ref}`), state), log);
      });
      return h('article', { class: 'rn-card ph-circuit' }, h('div', { class: 'rn-card-head' }, h('span', { class: 'rn-name' }, c.name), h('button', { class: 'btn small ghost', type: 'button', onclick: () => { app.circuits.open(c.id); app.setMode('circuit'); } }, 'Open')),
        here ? null : h('p', { class: 'muted small' }, 'Not in the design: held in your hand.'), ...runs, ...rows);
    });
    faults = h('div', { 'aria-live': 'polite' });
    return [h('h3', { class: 'rn-sub' }, 'Circuits'), ...(rig.stick ? [h('p', { class: 'muted small' }, 'The arrow keys move the joystick.')] : []), faults, ...cards];
  }
  function circuitTick() {
    const rig = app.physics.rig;
    if (!rig) return;
    around.tick();
    for (const b of boards) {
      const s = rig.sim.boards.find((x) => x.key === b.key)?.status, text = app.physics.said?.get(b.key) ?? '';
      b.el.textContent = !rig.loaded ? 'Starting' : s?.state === 'running' ? 'Running' : s?.state === 'no code' ? 'No code' : s?.state === 'no power' ? 'No power' : 'Stopped';
      b.el.title = s?.error?.message ?? s?.errors?.[0]?.message ?? '';
      const tail = text.split('\n').slice(-5).join('\n').trimEnd();
      b.log.hidden = !tail; if (b.log.textContent !== tail) b.log.textContent = tail;
    }
    if (faults && said !== rig.problems.length) { said = rig.problems.length; faults.replaceChildren(...[checks([...new Set(rig.problems.map((x) => x.text))])].filter((x): x is HTMLUListElement => !!x)); }
  }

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

  /** The air things move through, and the wind. */
  function airFields(): HTMLElement[] {
    const set = physicsSettings(app.store.doc), place = environmentInfo(set.environment);
    if (!place.air) return [h('p', { class: 'muted small' }, `There is no air ${place.where}: nothing slows down as it falls, and propellers push on nothing.`)];
    const air = h('input', { id: 'ph-air', type: 'checkbox', checked: set.air !== false, onchange: () => app.setAir(air.checked) });
    const to = h('select', { id: 'ph-wind-to', onchange: () => app.setWind(set.wind?.speed ?? 0, to.value as '+x') },
      (['+x', '-x', '+y', '-y'] as const).map((d) => h('option', { value: d, selected: (set.wind?.to ?? '+x') === d }, DIR_NAME[d])));
    return [
      h('label', { class: 'check', title: 'Air pushes back on everything that moves, and is what wings and propellers push against' }, air, place.air < 0.1 ? 'Air, though very thin' : 'Air resistance'),
      ...(set.air === false ? [] : [h('div', { class: 'ph-pair' }, numberField('ph-wind', 'Wind (m/s)', set.wind?.speed ?? 0, 1, 40, (v) => app.setWind(Math.abs(v))), h('div', { class: 'field' }, h('label', { for: 'ph-wind-to' }, 'It blows'), to))]),
    ];
  }

  /** What flies: how high, and how hard it works for it. */
  function flightCard(): HTMLElement | null {
    const w = app.physics.world, craft = w?.flight.crafts[0];
    if (!craft) return null;
    const state = h('span', { class: 'rn-speed' }, ''), up = h('span', {}, '–'), pace = h('span', {}, '–');
    flying = { state, up, pace };
    return h('article', { class: 'rn-card' },
      h('div', { class: 'rn-card-head' }, h('span', { class: 'rn-name' }, app.store.doc.name), state),
      h('dl', { class: 'rn-figs' }, fig('Height', up), fig('Speed', pace), fig('Lifts', `${craft.lift.toFixed(1)}× its weight`), fig('Hovers on', `${Math.round(craft.hoverWatts)} W`)));
  }

  function worldFields() {
    const set = physicsSettings(app.store.doc);
    const floor = h('input', { type: 'checkbox', checked: set.floor, onchange: () => app.setFloor(floor.checked) });
    const speed = set.speed ?? 1;
    const sel = h('select', { id: 'ph-speed', onchange: () => app.setPhysicsSpeed(Number(sel.value)) },
      SPEEDS.map(([name, v]) => h('option', { value: String(v), selected: Math.abs(v - speed) < 1e-9 }, name)));
    return [
      ...airFields(),
      (set.environment ?? 'grid') === 'grid' ? h('label', { class: 'check', title: 'Parts land on the grid. Parts drawn below it start standing on it.' }, floor, 'The grid is the floor') : null,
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
    h('option', { value: 'auto', selected: !s.hold || s.hold === 'auto' }, (app.store.doc.joints ?? []).some((j) => j.parts.includes(id) || j.on === id) ? 'By its joints' : 'Joined to the parts it touches'),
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

  /** Joints made together (the four wheels of a car) are shown and set together. */
  function jointGroups(): Joint[][] {
    const groups = new Map<string, Joint[]>();
    for (const j of app.store.doc.joints ?? []) {
      if (j.kind === 'fixed') continue;
      const key = j.from ? `${j.from.model}/${j.from.ref}` : j.id.replace(/:\d+$/, '');
      groups.set(key, [...(groups.get(key) ?? []), j]);
    }
    return [...groups.values()];
  }

  /** Two letters no other joint is moved with. */
  function freeKeys(): [string, string] {
    const used = new Set((app.store.doc.joints ?? []).flatMap((j) => j.drive?.keys ?? []));
    return KEY_PAIRS.find((p) => !p.some((k) => used.has(k))) ?? KEY_PAIRS[0];
  }

  function jointCard(group: Joint[], i: number) {
    const doc = app.store.doc, j = group[0], turn = j.kind === 'turn', d = j.drive;
    const ids = group.map((x) => x.id);
    const name = group.length > 1 ? `${j.name.replace(/ \d+$/, '')} (${group.length})` : j.name;
    const now = h('span', { class: 'rn-speed' }, '–');
    const pull = h('span', {}, '–');
    liveJoints.push({ id: j.id, turn, driven: d?.mode === 'run' || !d, ...(j.pedal ? { pedal: j.pedal.does } : {}), el: now, ...(d?.motor ? { motor: { most: d.motor.torque, el: pull } } : {}) });
    // turned by another part, through gears, a chain or a belt
    const pm = app.physics.model, at = pm?.joints.find((x) => x.id === j.id)?.a;
    // turned by a motor that a circuit's code works
    const coded = !d && at !== undefined ? pm!.motors.find((m) => m.rotor === at && m.wired)?.wired : undefined;
    const geared = !d && at !== undefined && !!pm!.links.some((l) => l.terms.some((t) => t.body === at));
    const unit = turn ? 'rpm' : 'mm/s', place = turn ? '°' : 'mm';
    const span: [number, number] = turn ? [-45, 45] : [0, 50];
    const mode = h('select', {
      id: `ph-drive-${i}`,
      onchange: () => app.setJoints(ids, `Change what drives ${j.name}`, (x) => {
        const m = mode.value;
        if (m === 'free') { delete x.drive; return; }
        if (m === 'motor') {
          // strong enough to start with for its size, to be set to the real one's figures
          x.drive = { mode: 'run', speed: x.drive?.speed ?? 300 * (x.way ?? 1), ...(x.way ? { rolls: true } : {}), motor: { torque: x.drive?.force ? Number(x.drive.force.toPrecision(2)) : startTorque(x) } };
          return;
        }
        const keys = m === 'keys' ? x.drive?.keys ?? freeKeys() : undefined;
        x.drive = { speed: x.drive?.speed ?? (turn ? 30 : 50) * (x.way ?? 1), ...(x.drive?.force ? { force: x.drive.force } : {}), mode: m as 'run', ...(m === 'run' && (x.way || x.drive?.rolls) ? { rolls: true } : {}), ...(keys ? { keys } : {}), ...(m === 'to' ? { to: x.drive?.to ?? x.range?.[1] ?? span[1] } : {}) };
        if (m === 'swing') x.range ??= [...span];
      }),
    },
    ([['free', coded ? `Motor ${coded.ref}, by the circuit` : geared ? 'What it is connected to' : j.steer ? 'The steering' : 'Nothing: it moves freely'], ...(turn ? [['motor', 'A motor or engine']] : []), ['run', j.way ? 'A set speed, or the arrow keys' : 'A set speed, all the time'], ['swing', 'Goes back and forth'], ['to', 'Goes to a place and stays'], ['keys', 'Keys you hold down']] as [string, string][])
      .map(([v, label]) => h('option', { value: v, selected: (d?.motor ? 'motor' : d?.mode ?? 'free') === v }, label)));
    const pedal = h('select', {
      id: `ph-pedal-${i}`,
      onchange: () => app.setJoints(ids, `Change what ${j.name} does`, (x) => {
        if (pedal.value === 'none') { delete x.pedal; return; }
        x.pedal = { ...x.pedal, does: pedal.value as 'throttle' };
        delete x.drive;
        x.range ??= [0, 20];
      }),
    }, ([['none', 'Not a pedal'], ['throttle', 'The throttle: Up arrow'], ['brake', 'The brake: Down arrow']] as [string, string][])
      .map(([v, label]) => h('option', { value: v, selected: (j.pedal?.does ?? 'none') === v }, label)));
    const ranged = d?.mode === 'swing' || !!j.range;
    const range = j.range ?? span;
    return h('article', { class: 'rn-card ph-joint', 'aria-current': String(group.some((x) => x.parts.some((p) => app.store.selection.includes(p)))) },
      h('div', { class: 'rn-card-head' },
        h('button', { class: 'rn-name', type: 'button', title: 'Select it', onclick: () => app.store.select(group.flatMap((x) => x.parts)) }, name), now),
      h('p', { class: 'rn-kind' }, `${sayJoint(doc, j).replace(/^./, (c) => c.toUpperCase())}.`),
      j.pedal ? h('p', { class: 'rn-kind' }, j.pedal.does === 'throttle' ? 'Hold it with the mouse, or hold the Up arrow: the engine pulls as hard as it is pressed.' : 'Hold it with the mouse, or hold the Down arrow: it stops the wheels.')
        : h('div', { class: 'field' }, h('label', { for: `ph-drive-${i}` }, 'Driven by'), mode),
      j.pedal || (turn && !d && !j.way && !j.steer && !geared && group.length === 1) ? h('div', { class: 'field' }, h('label', { for: `ph-pedal-${i}` }, 'Pedal'), pedal) : null,
      j.pedal?.does === 'brake' ? numberField(`ph-brake-${i}`, 'Holds with (N·m)', j.pedal.torque ?? BRAKE_TORQUE, 20, 1e6, (v) => app.setJoints(ids, `Change how hard ${j.name} holds`, (x) => { if (x.pedal && v) x.pedal.torque = Math.abs(v); })) : null,
      d ? h('div', { class: 'ph-pair' },
        numberField(`ph-jspeed-${i}`, d.motor ? 'Top speed (rpm)' : `Speed (${unit})`, Number(Math.abs(d.speed).toFixed(2)), turn ? 10 : 5, 100000, (v) => {
          if (v) app.setJoints(ids, `Change the speed of ${j.name}`, (x) => { if (x.drive) x.drive.speed = Math.sign(x.drive.speed || 1) * v; });
        }),
        d.mode === 'to' ? numberField(`ph-jto-${i}`, `Goes to (${place})`, d.to ?? 0, turn ? 5 : 1, 100000, (v) => app.setJoints(ids, `Change where ${j.name} goes`, (x) => { if (x.drive) x.drive.to = v; }))
          : h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Direction'), h('button', { class: 'btn small', type: 'button', onclick: () => app.setJoints(ids, `Turn ${j.name} the other way`, (x) => { if (x.drive) x.drive.speed *= -1; }) }, 'Reverse'))) : null,
      d?.motor ? h('div', { class: 'ph-pair' },
        numberField(`ph-jtorque-${i}`, 'Pull (N·m)', d.motor.torque, 1, 1e6, (v) => app.setJoints(ids, `Change the pull of ${j.name}`, (x) => { if (x.drive?.motor && v) x.drive.motor.torque = Math.abs(v); })),
        numberField(`ph-jpower-${i}`, 'Power (W, 0 no limit)', d.motor.power ?? 0, 100, 1e8, (v) => app.setJoints(ids, `Change the power of ${j.name}`, (x) => { if (x.drive?.motor) { if (v) x.drive.motor.power = Math.abs(v); else delete x.drive.motor.power; } }))) : null,
      d?.motor ? h('p', { class: 'rn-kind ph-pull' }, 'Pulling with ', pull, ` of ${Number(d.motor.torque.toPrecision(3)).toLocaleString('en')} N·m. It slows under load and stalls when that is not enough.`) : null,
      ranged ? h('div', { class: 'ph-pair' },
        ([0, 1] as const).map((k) => numberField(`ph-jrange-${i}-${k}`, `${k ? 'To' : 'From'} (${place})`, range[k], turn ? 5 : 1, turn ? 175 : 100000, (v) => app.setJoints(ids, `Change how far ${j.name} goes`, (x) => {
          const r = [...(x.range ?? range)] as [number, number];
          r[k] = v;
          x.range = [Math.min(...r), Math.max(...r)];
        })))) : null,
      j.steer ? numberField(`ph-jsteer-${i}`, 'Steers (degrees each way)', j.steer, 5, 60, (v) => app.setJoints(ids, `Change how far ${j.name} steers`, (x) => { if (Math.abs(v) >= 1) x.steer = Math.abs(v); })) : null,
      h('div', { class: 'btn-row' },
        ranged ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => app.setJoints(ids, `Let ${j.name} go all the way`, (x) => { delete x.range; if (x.drive?.mode === 'swing') x.drive.mode = 'run'; }) }, 'No limits')
          : h('button', { class: 'btn small ghost', type: 'button', onclick: () => app.setJoints(ids, `Limit ${j.name}`, (x) => { x.range = [...span]; }) }, 'Limit how far'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => app.removeJoints(ids) }, 'Remove')));
  }

  /** A motor's pull to begin with, N·m: what turns this part's machine about as hard as its weight on that radius. */
  function startTorque(j: Joint): number {
    const m = app.physics.model, at = m?.joints.find((x) => x.id === j.id);
    const all = m && at ? m.machines.find((g) => g.includes(at.a)) ?? [at.a] : [];
    const kg = all.reduce((s, i) => s + (m!.bodies[i].fixed ? 0 : m!.bodies[i].mass.mass), 0);
    const b = app.viewport.sceneBounds([j.parts[0]]);
    const r = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z) / 2000;
    return Number(Math.max(0.001, 0.3 * 9.81 * (kg || 1) * r).toPrecision(2));
  }

  /** Gears, chains and the rest: what drives what, and how much faster or slower. */
  function linkCards(): HTMLElement[] {
    const doc = app.store.doc, links = doc.links ?? [];
    return links.map((l, i) => {
      const say = sayLink(doc, l), turns = l.kind !== 'rack' && l.kind !== 'screw';
      return h('article', { class: 'rn-card ph-joint', 'aria-current': String(l.parts.some((p) => app.store.selection.includes(p))) },
        h('button', { class: 'rn-name ph-link', type: 'button', title: 'Select both', onclick: () => app.store.select(l.parts.filter((p) => doc.nodes[p])) }, say),
        l.kind === 'differential' ? null : numberField(`ph-ratio-${i}`, turns ? 'Turns of the first for one of the second' : 'Travel for each turn (mm)',
          Number((turns ? 1 / Math.abs(l.ratio) : Math.abs(l.ratio)).toFixed(3)), turns ? 0.5 : 1, 10000, (v) => { if (v) app.setLinkRatio(l.id, turns ? 1 / Math.abs(v) : Math.abs(v)); }),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn small ghost', type: 'button', onclick: () => app.removeJoints([l.id]) }, 'Remove')));
    });
  }

  /** Connects two parts that turn, so one drives the other. */
  function linkForm(groups: Joint[][]): HTMLElement | null {
    const doc = app.store.doc;
    const turning = groups.filter((g) => g[0].kind === 'turn').map((g): [string, string] => [g[0].parts[0], g.length > 1 ? `${g[0].name.replace(/ \d+$/, '')} (first)` : g[0].name]);
    if (turning.length < 2) return null;
    if (linking && ![linking.from, linking.to].every((id) => turning.some(([t]) => t === id))) linking = null;
    if (!linking) {
      return h('button', { class: 'btn small', type: 'button', onclick: () => {
        const motor = groups.find((g) => g[0].drive?.motor)?.[0].parts[0] ?? turning[0][0];
        const sel = app.store.selection.map((id) => topLevelOf(doc, id));
        const to = turning.find(([id]) => id !== motor && sel.includes(id)) ?? turning.find(([id]) => id !== motor)!;
        linking = { how: 'gears', from: motor, to: to[0] };
        render();
      } }, 'Connect two turning parts');
    }
    const m = linking;
    const pick = (key: 'how' | 'from' | 'to', label: string, options: [string, string][]) => {
      const sel = h('select', { id: `ph-link-${key}`, onchange: () => { (m as Record<string, string>)[key] = sel.value; } },
        options.map(([v, text]) => h('option', { value: v, selected: m[key] === v }, text)));
      return h('div', { class: 'field' }, h('label', { for: `ph-link-${key}` }, label), sel);
    };
    return h('div', { class: 'ph-make' },
      pick('from', 'What drives', turning),
      pick('how', 'Through', [['gears', 'gears: they turn opposite ways'], ['chain', 'a chain: the same way'], ['belt', 'a belt: the same way']]),
      pick('to', 'What it drives', turning),
      h('p', { class: 'muted small' }, 'The ratio comes from their teeth, or their sizes. You can change it after.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn small primary', type: 'button', onclick: () => { const spec = { [m.how]: [m.from, m.to] } as JointSpec; linking = null; app.addJoint(spec); render(); } }, 'Connect them'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { linking = null; render(); } }, 'Cancel')));
  }

  /** Makes the selected part turn or slide on another. */
  function moveForm(id: string) {
    const doc = app.store.doc, n = doc.nodes[id];
    const others = doc.order.filter((o) => o !== id && doc.nodes[o].visible);
    if (making?.id !== id) {
      if (!others.length) return null;
      return h('button', { class: 'btn', type: 'button', onclick: () => { making = { id, how: 'turns_on', on: nearestTo(id, others), axis: 'own', at: 'centre' }; render(); } }, svgIcon(ICONS.orbit, 14), 'Make it turn or slide');
    }
    const m = making;
    const pick = (key: 'how' | 'on' | 'axis' | 'at', label: string, options: [string, string][]) => {
      const sel = h('select', { id: `ph-make-${key}`, onchange: () => { (m as Record<string, string>)[key] = sel.value; if (key === 'how' && m.how === 'slides_on' && m.axis === 'own') m.axis = 'z'; render(); } },
        options.map(([v, text]) => h('option', { value: v, selected: m[key] === v }, text)));
      return h('div', { class: 'field' }, h('label', { for: `ph-make-${key}` }, label), sel);
    };
    const add = () => {
      const spec: JointSpec = { part: id, [m.how]: m.on };
      if (m.how !== 'fixed_to') {
        if (m.axis !== 'own') spec.axis = m.axis;
        if (m.how === 'turns_on' && m.at !== 'centre') {
          const b = app.viewport.sceneBounds([id]);
          const c = [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2];
          const k = 'xyz'.indexOf(m.at[1]);
          c[k] = m.at[0] === '-' ? b.min.getComponent(k) : b.max.getComponent(k);
          spec.at = c;
        } else if (m.how === 'turns_on' && m.axis !== 'own') {
          const b = app.viewport.sceneBounds([id]);
          spec.at = [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2];
        }
        if (m.how === 'turns_on') spec.rpm = 30; else Object.assign(spec, { mm_s: 50, swing: true, range: [0, 50] });
      }
      making = null;
      app.addJoint(spec);
      render();
    };
    return h('div', { class: 'ph-make' },
      h('h3', { class: 'rn-sub' }, `How ${n.name} moves`),
      pick('how', 'It', [['turns_on', 'turns, like a wheel or a door'], ['slides_on', 'slides, like a drawer or a piston'], ['fixed_to', 'is fixed, like a lamp on a car']]),
      pick('on', 'On', [...others.map((o): [string, string] => [o, doc.nodes[o].name]), ['ground', 'The ground']]),
      m.how === 'fixed_to' ? null : pick('axis', m.how === 'turns_on' ? 'About' : 'Along',
        [...(m.how === 'turns_on' ? [['own', 'its own axle (round parts)'] as [string, string]] : []), ['x', 'X, left to right'], ['y', 'Y, front to back'], ['z', 'Z, straight up']]),
      m.how === 'turns_on' && m.axis !== 'own' ? pick('at', 'Hinged at', [['centre', 'its middle'], ['-x', 'its left side'], ['+x', 'its right side'], ['-y', 'its front'], ['+y', 'its back'], ['-z', 'its bottom'], ['+z', 'its top']]) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn small primary', type: 'button', onclick: add }, 'Make it move'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { making = null; render(); } }, 'Cancel')));
  }

  /** The body a part most likely moves on: the biggest of those whose box meets its own. */
  function nearestTo(id: string, others: string[]): string {
    const mine = app.viewport.sceneBounds([id]);
    const near = mine.clone().expandByScalar(0.05 * mine.max.distanceTo(mine.min));
    const size = (o: string) => { const b = app.viewport.sceneBounds([o]); return (b.max.x - b.min.x) * (b.max.y - b.min.y) * (b.max.z - b.min.z); };
    const touching = others.filter((o) => app.viewport.sceneBounds([o]).intersectsBox(near));
    return (touching.length ? touching : others).sort((a, b) => size(b) - size(a))[0];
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
    const jointed = !!model && (doc.joints ?? []).some((j) => j.kind !== 'fixed' && (j.parts[0] === id || j.parts.includes(id)));
    const m = getMaterial(n.material);
    const speed = h('span', {}, '–'), spin = h('span', {}, '–'), height = h('span', {}, '–');
    const beltNow = h('span', {}, '–'), squash = h('span', {}, '–'), push = h('span', {}, '–');
    live = index >= 0 ? { index, speed, spin, height, ...(mb?.soft?.coil ? { coil: { squash, push } } : {}), belt: belt ? { index: beltIndex, el: beltNow } : undefined } : null;
    const driver = belt?.drive ? model!.bodies[belt.drive.body]?.name : '';
    const others = mb ? mb.bodies.filter((b) => b !== id).map((b) => doc.nodes[b]?.name ?? b) : [];
    const how = mb?.fixed ? 'Held in place.'
      : mb?.soft?.coil ? springHow(mb.soft.coil, model!)
      : mb?.soft ? `${m.name} is soft: it bends under load as the real material would.`
        : others.length ? `Moves as one with ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}.`
          : m.E < SOFT_E ? `${m.name} is soft, but this shape is too short or held too many ways to bend here.` : '';
    return h('article', { class: 'rn-card ph-part' },
      h('div', { class: 'rn-card-head' }, h('span', { class: 'rn-name' }, n.name), h('span', { class: 'rn-kind' }, m.name)),
      mb ? h('dl', { class: 'rn-figs' },
        ...(mb.soft?.coil ? [fig('Squashed', squash), fig('Pushing', push)] : [belt ? fig('Belt', beltNow) : fig('Speed', speed), fig('Spin', spin), fig('Centre', height)]),
        fig('Mass', mb.mass.mass >= 1 ? `${Number(mb.mass.mass.toFixed(2))} kg` : `${Number((mb.mass.mass * 1000).toFixed(1))} g`)) : null,
      how && !beltPart ? h('p', { class: 'rn-kind' }, how) : null,
      holdField(id, set, conveyor, beltPart),
      conveyor || beltPart ? null : numberField('ph-mass', 'Really weighs (kg, 0 for solid)', Number((set.mass ?? knownKg(app.store.doc, id) ?? 0).toFixed(3)), 0.1, 1e6, (v) => app.setPhysicsBody(id, { mass: v > 0 ? v : undefined })),
      conveyor || beltPart || jointed ? null : moveForm(id),
      belt?.drive ? h('p', { class: 'muted small' }, `${driver} turns it: the belt goes as fast as that roller's rim.`)
        : conveyor || beltPart
          ? numberField('ph-belt', beltPart ? 'Belt speed with no motor (mm/s, negative runs it back)' : 'Belt speed (mm/s, negative runs it back)',
            set.beltSpeed ?? (conveyor ? DEFAULT_BELT_SPEED : 0), 10, 5000, (v) => app.setPhysicsBody(id, { beltSpeed: v }))
          : set.hold === 'fixed' ? null : h('div', { class: 'ph-start' }, h('h3', { class: 'rn-sub' }, 'At the start'), startFields(id, set)));
  }

  const checks = (notes: string[]) => (notes.length ? h('ul', { class: 'rn-notes' }, notes.map((n) => h('li', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, n)))) : null);

  function render() {
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement.id : '';
    const p = app.physics;
    const doc = app.store.doc;
    live = null;
    flying = null;
    liveJoints = [];
    behind = h('p', { class: 'muted small ph-behind', hidden: true });
    const parts: (HTMLElement | null)[] = [];
    if (p.error) parts.push(h('p', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, p.error)));
    else if (!p.engine) parts.push(h('p', { class: 'ph-loading' }, 'Loading the physics engine…'));
    parts.push(
      h('p', { class: 'rn-intro' }, 'Parts fall, roll, bounce, spin and knock into each other as real ones would, each with its own material\'s weight, grip and bounce. Air slows them and water holds them up. What has a motor and a battery drives or flies. Drag a part to pull it about.'),
      placePicker(app), lackNotice(app, p.world?.lacks ?? []), flightCard(), checks(p.world?.remarks ?? []));
    said = -1;
    parts.push(...circuitCards());
    const groups = jointGroups();
    const world = [gravityField(), ...worldFields(), behind];
    // a machine is worked by its moving parts, so they come before the world they are in
    if (!groups.length) parts.push(...world);
    if (!doc.order.length) {
      parts.push(h('p', { class: 'rn-empty' }, 'Add some parts in Design to see them move.'));
    } else {
      const sel = [...new Set(app.store.selection.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id)))];
      if (sel.length === 1) parts.push(partCard(sel[0]));
      else parts.push(h('p', { class: 'muted small' }, 'Click a part to see its speed, make it turn or slide on another, and set how it starts: spinning, launched, loose or held in place.'));
    }
    if (groups.length) parts.push(h('h3', { class: 'rn-sub' }, 'Moving parts'), ...groups.map(jointCard),
      ...((doc.links ?? []).length ? [h('h3', { class: 'rn-sub' }, 'What drives what')] : []), ...linkCards(), linkForm(groups), h('h3', { class: 'rn-sub' }, 'The world'), ...world);
    const notes = p.model?.notes ?? [];
    if (notes.length) parts.push(h('h3', { class: 'rn-sub' }, 'Check these'), checks(notes));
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
    circuitTick();
    if (behind) {
      const slow = !!w && app.physics.playing && w.keptUp < 0.9;
      behind.hidden = !slow;
      if (slow) behind.textContent = `Running at ${Math.round(w!.keptUp * 100)}% of the speed asked for: this design takes a lot of working out.`;
    }
    const craft = w?.flight.crafts[0];
    if (flying && w && craft) {
      const say = { waiting: 'Starting', flying: 'Flying', landed: 'Landed', 'too heavy': 'Cannot lift off', 'upside down': 'Upside down' }[craft.state];
      flying.state.textContent = say;
      flying.up.textContent = `${Math.max(0, craft.height / 1000).toFixed(2)} m`;
      flying.pace.textContent = speedText(w.speedOf(craft.main));
    }
    if (w) for (const j of liveJoints) {
      const r = w.jointReadout(j.id);
      if (!r) continue;
      if (j.motor) j.motor.el.textContent = `${Number(Math.abs(r.pull ?? 0).toPrecision(2)).toLocaleString('en')} N·m`;
      if (j.pedal) { const f = w.pedal(j.pedal) ?? 0; j.el.textContent = f < 0.02 ? 'Up' : `${Math.round(f * 100)}% pressed`; continue; }
      j.el.textContent = j.driven ? (j.turn ? `${Math.round(Math.abs(r.speed)).toLocaleString('en')} rpm` : speedText(Math.abs(r.speed))) : `${Math.round(r.place)}${j.turn ? '°' : ' mm'}`;
    }
    if (live && w) {
      const r = w.readout(live.index);
      live.speed.textContent = speedText(r.speed);
      live.spin.textContent = `${Math.round(r.rpm).toLocaleString('en')} rpm`;
      const floor = app.physics.model?.floor;
      live.height.textContent = `${Math.round(r.height - (floor ?? 0))} mm${floor !== null && floor !== undefined ? ' up' : ''}`;
      const c = live.coil && w.coilReadout(live.index);
      if (c) {
        live.coil!.squash.textContent = `${c.squash.toFixed(1).replace('-0.0', '0.0')} mm`;
        live.coil!.push.textContent = `${Math.abs(c.push) < 10 ? c.push.toFixed(1).replace('-0.0', '0.0') : Math.round(c.push)} N`;
      }
      if (live.belt) live.belt.el.textContent = speedText(Math.abs(w.beltSpeed(live.belt.index)));
    }
  }

  return { el, render, tick };
}
