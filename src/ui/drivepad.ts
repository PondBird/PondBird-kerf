import type { App } from '../app';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

/** Keyboard keys that work a machine's wheels, by what they do. */
export const CONTROL_KEYS: Record<string, string> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/** Buttons under the view in Simulate that drive a machine, held down like the keys they stand for. */
export function createDrivePad(app: App) {
  const el = h('div', { class: 'drive-pad', role: 'group', 'aria-label': 'Drive the machine', hidden: true });
  const buttons = new Map<string, HTMLButtonElement[]>();
  let shown = '';

  function hold(key: string, content: Node | string, label: string, cls = '') {
    const b = h('button', { class: `drive-key ${cls}`.trim(), type: 'button', title: label, 'aria-label': label }, content);
    const up = () => app.holdControl(key, false);
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      app.holdControl(key, true);
      mark();
    });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'] as const) b.addEventListener(t, () => { up(); mark(); });
    // Enter or Space on a focused button holds it for as long as it is down
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); app.holdControl(key, true); mark(); } });
    b.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); up(); mark(); } });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    buttons.set(key, [...(buttons.get(key) ?? []), b]);
    return b;
  }

  function mark() {
    for (const [key, list] of buttons) for (const b of list) b.classList.toggle('held', app.physics.held.has(key));
  }

  const arrow = (key: string, label: string) => {
    const icon = svgIcon(ICONS.chevron, 18);
    return hold(key, icon, label, `to-${key}`);
  };

  function render() {
    const p = app.physics;
    const joints = app.mode === 'physics' ? p.model?.joints ?? [] : [];
    const flies = app.mode === 'physics' && !!p.world?.flight.crafts.length, blows = app.mode === 'physics' && !!p.world?.flight.thrusters.length;
    const rolls = app.mode === 'physics' && app.worksMachine('up') && (joints.length > 0 || flies || blows || !!p.rig?.stick), steers = app.mode === 'physics' && app.worksMachine('left');
    // joints on the same two keys (a pair of doors) share their buttons
    const moved = new Map<string, { keys: [string, string]; name: string }>();
    for (const j of joints) if (j.drive?.keys) { const k = j.drive.keys.join(''); if (!moved.has(k)) moved.set(k, { keys: j.drive.keys, name: j.name ?? '' }); }
    el.hidden = !rolls && !steers && !moved.size;
    const pedal = app.pedals();
    const now = JSON.stringify([pedal, flies, rolls, steers, [...moved.values()], p.driving, p.follow]);
    if (el.hidden || now === shown) { mark(); return; }
    shown = now;
    buttons.clear();
    const follow = h('input', { type: 'checkbox', checked: p.follow, onchange: () => app.setPhysicsFollow(follow.checked) });
    el.replaceChildren(...[
      flies ? h('div', { class: 'drive-arrows' },
        hold('a', svgIcon(ICONS.undo, 16), 'Turn left (A)', 'lettered'),
        h('div', { class: 'drive-updown' }, hold('w', 'Up', 'Climb (W)'), hold('s', 'Down', 'Come down and land (S)')),
        hold('d', svgIcon(ICONS.redo, 16), 'Turn right (D)', 'lettered')) : null,
      rolls || steers ? h('div', { class: 'drive-arrows' },
        steers ? arrow('left', flies ? 'Fly left (Left arrow)' : 'Steer left (Left arrow)') : null,
        rolls ? h('div', { class: 'drive-updown' }, pedal.up ? hold('up', 'Go', 'Press the throttle pedal (Up arrow)', 'pedal') : arrow('up', 'Forward (Up arrow)'), pedal.down ? hold('down', 'Brake', 'Press the brake pedal (Down arrow)', 'pedal') : arrow('down', 'Back (Down arrow)')) : null,
        steers ? arrow('right', flies ? 'Fly right (Right arrow)' : 'Steer right (Right arrow)') : null) : null,
      ...[...moved.values()].map((m) => h('div', { class: 'drive-joint' }, h('span', { class: 'drive-name', title: m.name }, m.name),
        hold(m.keys[0], m.keys[0].toUpperCase(), `${m.name}, one way (${m.keys[0].toUpperCase()})`), hold(m.keys[1], m.keys[1].toUpperCase(), `${m.name}, the other way (${m.keys[1].toUpperCase()})`))),
      rolls || steers ? h('div', { class: 'drive-options' },
        h('label', { class: 'check' }, follow, 'Follow it'),
        p.driving && !flies ? h('button', { class: 'btn small ghost', type: 'button', title: pedal.up ? 'Hold the throttle right down with nobody at the pedals' : 'Let the wheels run at the speeds set in the design', onclick: () => app.releaseControls(true) }, 'Run by itself') : null) : null,
    ].filter((x): x is HTMLDivElement => !!x));
    mark();
  }

  // once the app has taken the key, or the press on a pedal, in
  for (const t of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'blur']) window.addEventListener(t, () => setTimeout(mark));
  return { el, render };
}
