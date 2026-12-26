import type { App } from '../app';
import { beltSpeed, fmtAmps, fmtBeltSpeed, fmtTorque, fmtTorqueOf, type Driver, type DriverState, type Mechanism, type RunState, type TurningGroup } from '../core/mechanism';
import { saySpeed } from '../core/jointmotion';
import { lackNotice } from './lacks';
import { openLibrary } from './library';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

const STATUS: Record<DriverState['status'], [string, string]> = {
  running: ['Running', 'ok'],
  servo: ['Running', 'ok'],
  stalled: ['Stalled', 'bad'],
  jammed: ['Jammed', 'bad'],
  off: ['Off', 'idle'],
  'low-voltage': ['Voltage too low', 'bad'],
};

const KIND_NAME: Record<Driver['spec']['kind'], string> = { dc: 'DC motor', stepper: 'Stepper', servo: 'Servo', fan: 'Fan', engine: 'Engine' };
const kindName = (d: Driver) => (d.spec.kind === 'engine' && !d.spec.petrol ? 'Electric motor with a speed controller' : d.spec.kind === 'engine' ? 'Petrol engine' : KIND_NAME[d.spec.kind]);
const rpmText = (r: number) => `${Math.round(Math.abs(r)).toLocaleString('en')} rpm`;
const volts = (v: number) => `${Number(v.toFixed(2))} V`;

function hoursText(h: number): string {
  if (h >= 48) return `about ${Math.round(h / 24)} days`;
  if (h >= 1) return `about ${Number(h.toFixed(h < 10 ? 1 : 0))} h`;
  return `about ${Math.max(1, Math.round(h * 60))} min`;
}

/** Run workspace: power, speed and load settings for each motor, and what everything is doing. */
export function createRunPanel(app: App) {
  const count = h('span', { class: 'panel-count' });
  const body = h('div', { class: 'rn' });
  const el = h('section', { class: 'panel-section rn-section' },
    h('header', { class: 'panel-head' }, h('h2', {}, 'Run'), count),
    body);

  const fig = (label: string, value: string) => h('div', { class: 'rn-fig' }, h('dt', {}, label), h('dd', {}, value));

  function select(id: string) {
    app.store.select([id]);
  }

  function powerControl(m: Mechanism, d: Driver) {
    const works = app.run.works, own = app.store.doc.run?.drives[d.id]?.power;
    const setting = own ?? works?.doc.run?.drives[d.id]?.power ?? 'supply';
    if (d.spec.kind === 'engine' && d.spec.petrol) {
      const box = h('input', { type: 'checkbox', checked: setting !== 'off', onchange: () => app.setDrive(d.id, { power: box.checked ? 'supply' : 'off' }) });
      return h('label', { class: 'check' }, box, 'Switched on, at full throttle');
    }
    const battery = m.batteries.find((b) => b.id === setting);
    const value = battery ? m.packs[battery.pack].batteries[0] : setting === 'supply' ? 'supply' : 'off';
    const id = `rn-power-${d.id}`;
    const sel = h('select', {
      id, onchange: () => app.setDrive(d.id, { power: sel.value }),
    },
    h('option', { value: 'supply', selected: value === 'supply' }, d.spec.volts ? `Bench supply, ${volts(d.spec.volts)}` : 'Bench supply'),
    m.packs.map((p) => h('option', { value: p.batteries[0], selected: value === p.batteries[0] }, `${p.name} battery pack, ${volts(p.volts)}`)),
    h('option', { value: 'off', selected: value === 'off' }, 'Not connected'));
    return h('div', { class: 'field' }, h('label', { for: id }, 'Power'), sel);
  }

  function driverControls(d: Driver) {
    const set = app.store.doc.run?.drives[d.id] ?? {};
    if (d.spec.kind === 'dc' || (d.spec.kind === 'engine' && !d.spec.petrol)) {
      const box = h('input', { type: 'checkbox', checked: !!set.reverse, onchange: () => app.setDrive(d.id, { reverse: box.checked }) });
      return h('label', { class: 'check' }, box, d.spec.kind === 'dc' ? 'Reverse (swap the wires)' : 'Reverse');
    }
    if (d.spec.kind === 'stepper') {
      const id = `rn-rpm-${d.id}`;
      const input = h('input', { id, class: 'num', type: 'number', step: 10, value: String(set.rpm ?? 60), inputmode: 'decimal' });
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (Number.isFinite(v) && Math.abs(v) <= 5000) app.setDrive(d.id, { rpm: v });
        else input.value = String(set.rpm ?? 60);
      });
      return h('div', { class: 'field' }, h('label', { for: id }, 'Speed (rpm, negative turns back)'), input);
    }
    if (d.spec.kind === 'servo') {
      const id = `rn-angle-${d.id}`;
      const angle = set.angle ?? 90;
      const out = h('output', { for: id, class: 'rn-angle' }, `${angle}°`);
      const range = h('input', { id, type: 'range', min: 0, max: 180, step: 1, value: String(angle), disabled: !!set.sweep });
      range.addEventListener('input', () => { out.textContent = `${range.value}°`; });
      range.addEventListener('change', () => app.setDrive(d.id, { angle: Number(range.value) }));
      const sweep = h('input', { type: 'checkbox', checked: !!set.sweep, onchange: () => app.setDrive(d.id, { sweep: sweep.checked }) });
      return h('div', { class: 'rn-servo' },
        h('div', { class: 'field' }, h('label', { for: id }, 'Angle'), h('div', { class: 'rn-range' }, range, out)),
        h('label', { class: 'check' }, sweep, 'Sweep from 0° to 180° and back'));
    }
    return null;
  }

  function driverCard(m: Mechanism, s: RunState, d: Driver) {
    const st = s.drivers.get(d.id);
    if (!st) return null;
    const [label, tone] = STATUS[st.status];
    const figs: HTMLElement[] = [];
    if (st.status === 'servo' && st.servo) {
      figs.push(fig('Moves at', st.servo.canMove ? rpmText(st.servo.rpm) : 'Cannot move'));
      figs.push(fig(st.servo.sweep ? 'Current' : 'Holding', fmtAmps(st.amps)));
      figs.push(fig('Torque', fmtTorqueOf(st.torque, st.maxTorque)));
    } else {
      figs.push(fig('Speed', rpmText(st.rpm)));
      if (d.spec.kind === 'engine') figs.push(fig('Power', `${Math.round(st.watts ?? 0).toLocaleString('en')} W`));
      else figs.push(fig('Current', fmtAmps(st.amps)));
      if (d.spec.kind === 'fan') figs.push(fig('Air flow', st.airflow ? `${Number(st.airflow.toFixed(1))} m³/h` : '0'));
      else figs.push(fig('Torque', st.maxTorque > 0 ? fmtTorqueOf(st.torque, st.maxTorque) : fmtTorque(st.torque)));
    }
    if (st.status !== 'off' && d.spec.kind !== 'engine') figs.push(fig('At the motor', volts(st.volts)));
    const current = app.store.selection.includes(d.id);
    return h('article', { class: 'rn-card', 'aria-current': current ? 'true' : undefined },
      h('div', { class: 'rn-card-head' },
        h('button', { class: 'rn-name', type: 'button', onclick: () => select(d.id) }, d.name),
        h('span', { class: `rn-pill ${tone}` }, label)),
      h('p', { class: 'rn-kind' }, kindName(d)),
      h('dl', { class: 'rn-figs' }, figs),
      powerControl(m, d),
      app.run.works?.held.has(d.id) ? h('p', { class: 'rn-kind' }, `It moves ${app.run.works.held.get(d.id)}, set under Moving parts in Simulate.`) : null,
      driverControls(d),
      st.message ? h('p', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, st.message)) : null,
      st.looseWires?.length
        ? h('button', { class: 'btn small', type: 'button', onclick: () => app.reroute(st.looseWires![0]) }, 'Route the wires again')
        : null,
      st.warning ? h('p', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, st.warning)) : null);
  }

  function groupWhy(m: Mechanism, g: TurningGroup): string {
    if (g.drivers.length) return `On the shaft of ${g.drivers.map((id) => m.drivers.find((d) => d.id === id)?.name).join(' and ')}`;
    const mesh = m.meshes.find((x) => x.a === g.index || x.b === g.index);
    if (!mesh) {
      // on a belt: it turns as much faster than the other pulleys as it is smaller
      for (const b of m.belts ?? []) {
        const mine = b.pulleys.find((p) => p.group === g.index);
        const other = b.pulleys.find((p) => p.group >= 0 && p.group !== g.index);
        if (!mine || !other) continue;
        const f = other.radius / mine.radius;
        const how = Math.abs(f - 1) < 0.005 ? 'same speed' : f > 1 ? `${Number(f.toFixed(2))}× faster` : `${Number((1 / f).toFixed(2))}× slower, ${Number((1 / f).toFixed(2))}× the torque`;
        const by = app.store.doc.nodes[m.groups[other.group].bodies[0] ?? '']?.name ?? 'the drive';
        return `On ${b.name} from ${by}: ${how}`;
      }
      return 'Not driven';
    }
    const [mine, other] = mesh.a === g.index ? [mesh.gearA, mesh.gearB] : [mesh.gearB, mesh.gearA];
    const ratio = mine.teeth / other.teeth;
    const how = ratio > 1 ? `${Number(ratio.toFixed(2))}× slower, ${Number(ratio.toFixed(2))}× the torque` : ratio < 1 ? `${Number((1 / ratio).toFixed(2))}× faster` : 'same speed';
    return `Meshes with ${other.name}: ${other.teeth} to ${mine.teeth} teeth, ${how}`;
  }

  function groupCard(m: Mechanism, s: RunState, g: TurningGroup) {
    const doc = app.store.doc;
    const st = s.groups[g.index];
    const names = g.bodies.map((id) => doc.nodes[id]?.name ?? id);
    const loadId = `rn-load-${g.bodies[0]}`;
    const load = doc.run?.loads[g.bodies[0]] ?? 0;
    const input = h('input', { id: loadId, class: 'num', type: 'number', min: 0, step: 0.001, value: String(load), inputmode: 'decimal' });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (Number.isFinite(v) && v >= 0) {
        // the load sits on the group's first body; clear any on the others
        for (const id of g.bodies.slice(1)) if (doc.run?.loads[id]) app.setLoad(id, 0);
        app.setLoad(g.bodies[0], v);
      } else input.value = String(load);
    });
    const current = g.bodies.some((id) => app.store.selection.includes(id));
    return h('article', { class: 'rn-card quiet', 'aria-current': current ? 'true' : undefined },
      h('div', { class: 'rn-card-head' },
        h('button', { class: 'rn-name', type: 'button', onclick: () => app.store.select(g.bodies) }, names.join(', ')),
        h('span', { class: 'rn-speed' }, rpmText(st.rpm))),
      h('p', { class: 'rn-kind' }, groupWhy(m, g)),
      h('div', { class: 'rn-load' },
        h('div', { class: 'field' }, h('label', { for: loadId }, 'Load torque (N·m)'), input),
        st.maxLoad === null ? null
          : st.maxLoad > 1e-9 ? h('p', { class: 'muted small' }, `Turns against up to ${fmtTorque(st.maxLoad)} before the motor stalls.`)
            : h('p', { class: 'muted small' }, 'Cannot turn: the loads set now are more than the motor can drive.')));
  }

  /** What moves on joints: the wheels, cranks and arms, each with its speed. */
  function jointList(m: Mechanism, s: RunState): (HTMLElement | null)[] {
    const doc = app.store.doc, groups = new Map<string, { name: string; ids: string[]; n: number; say: string; why: string }>();
    m.joints.pieces.forEach((p, i) => {
      const v = s.joints[i], still = v.by === 'none' || (!v.speed && v.by !== 'carried' && v.mode !== 'keys');
      const why = v.by === 'motor' ? 'Turned by the motor' : v.by === 'carried' ? 'Carried round by what it is held by' : v.mode === 'keys' ? 'Moved with keys in Simulate' : v.mode === 'pedal' ? 'Right down, as the engine runs at full throttle' : v.by === 'drive' ? 'At the speed its joint is set to' : 'Free: nothing drives it';
      const say = still ? 'Still' : saySpeed(v), name = p.name.replace(/ \d+$/, ''), key = `${name}/${say}/${why}`;
      const g = groups.get(key) ?? { name, ids: [], n: 0, say, why };
      g.ids.push(...p.bodies.filter((id) => doc.nodes[id])); g.n++;
      groups.set(key, g);
    });
    if (!groups.size) return [];
    return [h('h3', { class: 'rn-sub' }, 'On joints'), ...[...groups.values()].map((g) => h('article', { class: 'rn-card quiet', 'aria-current': g.ids.some((id) => app.store.selection.includes(id)) ? 'true' : undefined },
      h('div', { class: 'rn-card-head' },
        h('button', { class: 'rn-name', type: 'button', onclick: () => app.store.select(g.ids) }, g.n > 1 ? `${g.name} (${g.n})` : g.name),
        h('span', { class: 'rn-speed' }, g.say)),
      h('p', { class: 'rn-kind' }, `${g.why}.`)))];
  }

  function packCard(m: Mechanism, s: RunState, pi: number) {
    const p = m.packs[pi];
    const st = s.packs[pi];
    const used = [...s.drivers.values()].filter((d) => d.pack === pi);
    return h('article', { class: 'rn-card quiet' },
      h('div', { class: 'rn-card-head' },
        h('button', { class: 'rn-name', type: 'button', onclick: () => app.store.select(p.batteries) }, `${p.name} pack`),
        h('span', { class: 'rn-speed' }, volts(p.volts))),
      used.length
        ? h('dl', { class: 'rn-figs' },
          fig('Under load', volts(st.volts)),
          fig('Current', fmtAmps(st.amps)),
          fig('Lasts', st.hours ? hoursText(st.hours) : 'No drain'))
        : h('p', { class: 'rn-kind' }, 'Not wired to anything. Choose it as the power for a motor above.'),
      st.warning ? h('p', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, st.warning)) : null);
  }

  function playbackField() {
    const setting = app.store.doc.run?.playback ?? 'auto';
    const rate = app.run.rate;
    const label = (f: number) => (f === 1 ? 'Real speed' : `${Math.round(1 / f).toLocaleString('en')}× slower`);
    const sel = h('select', { id: 'rn-playback', onchange: () => app.setPlayback(sel.value === 'auto' ? 'auto' : Number(sel.value)) },
      h('option', { value: 'auto', selected: setting === 'auto' }, `Automatic (${label(rate).toLowerCase()})`),
      [1, 0.1, 0.01, 0.001].map((f) => h('option', { value: String(f), selected: setting === f }, label(f))));
    return h('div', { class: 'field rn-playback' }, h('label', { for: 'rn-playback' }, 'Show motion at'), sel);
  }

  function render() {
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement.id : '';
    const m = app.run.mech;
    const s = app.run.state;
    if (!m || !s) {
      body.replaceChildren();
      return;
    }
    count.textContent = m.drivers.length ? `${m.drivers.length} motor${m.drivers.length === 1 ? '' : 's'}` : '';
    const jointed = jointList(m, s);
    const lacks = lackNotice(app, app.run.works?.lacks ?? []);
    if (!m.drivers.length && !jointed.length) {
      body.replaceChildren(h('div', { class: 'rn-empty' },
        h('p', {}, 'Nothing in this design can move yet. Add a motor, engine, servo or fan and put a gear or wheel on its shaft, or make a part turn or slide in the Simulate tab.'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => openLibrary(app) }, svgIcon(ICONS.motor, 16), 'Add a component')));
      return;
    }
    const turning = m.groups.filter((g) => g.bodies.length && (g.drivers.length || m.trains[g.train].drivers.length));
    // motors wired in a circuit are switched by its code, which only Simulate runs
    const coded = (app.store.doc.circuits ?? []).filter((c) => c.parts.some((p) => m.drivers.some((d) => d.id === p.body)));
    const parts: (HTMLElement | null)[] = [
      coded.length ? h('p', { class: 'rn-intro' }, `${coded.map((c) => c.name).join(' and ')} ${coded.length > 1 ? 'have' : 'has'} code of ${coded.length > 1 ? 'their' : 'its'} own that works these motors. Run shows the gearing at a steady speed; go to Simulate to see the code drive them.`) : lacks,
      h('p', { class: 'rn-intro' }, 'Parts touching a motor shaft turn with it, gears that mesh turn each other, and a belt turns every roller it goes round. Wheels, cranks and arms on joints move with whatever drives them. Batteries that touch form a pack, wired in series.'),
      ...m.drivers.map((d) => driverCard(m, s, d)),
    ];
    if (turning.length) parts.push(h('h3', { class: 'rn-sub' }, 'Turning parts'), ...turning.map((g) => groupCard(m, s, g)));
    parts.push(...jointed);
    const linked = (m.linkages ?? []).filter((L) => L.links.length);
    if (linked.length) {
      const doc = app.store.doc;
      parts.push(h('h3', { class: 'rn-sub' }, 'Links'),
        h('ul', { class: 'rn-notes' }, linked.map((L) => {
          const by = [...new Set(L.groups.flatMap((g) => m.groups[g].bodies).map((id) => doc.nodes[id]?.name ?? id))].join(', ');
          const what = L.links.map((l) => l.name).join(', ');
          return h('li', { class: L.jammed ? 'warn' : '' }, svgIcon(ICONS[L.jammed ? 'alert' : 'connect'], 14),
            h('span', {}, L.jammed ? `${what}: locked up.` : `${what} ${L.links.length === 1 ? 'moves' : 'move'} with ${by}, on ${L.joints.length === 1 ? 'a pin' : `${L.joints.length} pins`}.`));
        })));
    }
    const running = (m.belts ?? []).filter((b) => b.train >= 0 && m.trains[b.train]?.drivers.length);
    if (running.length) {
      parts.push(h('h3', { class: 'rn-sub' }, running.every((b) => b.pitch) ? 'Chains' : running.some((b) => b.pitch) ? 'Belts and chains' : 'Belts'),
        ...running.map((b) => h('article', { class: 'rn-card quiet' },
          h('div', { class: 'rn-card-head' },
            h('button', { class: 'rn-name', type: 'button', onclick: () => app.store.select([b.id]) }, b.name),
            h('span', { class: 'rn-speed' }, fmtBeltSpeed(beltSpeed(b, s)))),
          h('p', { class: 'rn-kind' }, b.kind === 'conveyor'
            ? 'Its belt runs at this speed. In Simulate it carries what sits on it.'
            : b.pitch ? `Goes round ${b.pulleys.length} sprockets, a link for each tooth.`
              : `Goes round ${b.pulleys.length} pulleys. In Simulate its top carries what sits on it.`))));
    }
    if (m.packs.length) parts.push(h('h3', { class: 'rn-sub' }, 'Batteries'), ...m.packs.map((p) => packCard(m, s, p.index)));
    const notes = [...m.notes, ...m.trains.filter((t) => t.jammed && t.drivers.length).map((t) => t.jammed!)];
    if (notes.length) {
      parts.push(h('h3', { class: 'rn-sub' }, 'Check these'),
        h('ul', { class: 'rn-notes' }, notes.map((n) => h('li', { class: 'warn' }, svgIcon(ICONS.alert, 14), h('span', {}, n)))));
      if (notes.some((n) => /Use Attach|Connect them/.test(n))) {
        parts.push(h('button', { class: 'btn small', type: 'button', title: 'Attach every pin, gear and shaft that is roughly in place (Shift+J)', onclick: () => app.attachParts() }, svgIcon(ICONS.attach, 14), 'Attach parts'));
      }
    }
    parts.push(playbackField());
    body.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
    if (focused) document.getElementById(focused)?.focus();
  }

  return { el, render };
}
