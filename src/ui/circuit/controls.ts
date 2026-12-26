/** What a person can press, turn and read on a running circuit: its buttons, knobs, sliders for its sensors, and screens. */
import { CONTROLS, KEYPAD_KEYS, REMOTE_KEYS, type ControlDef, type PartLive } from '../../circuit/devices';
import { partDef } from '../../circuit/parts';
import type { Circuit, CircuitPart } from '../../circuit/types';
import { h } from '../dom';

export interface ControlHost {
  get(c: Circuit, p: CircuitPart, key: string, fallback: number): number;
  set(c: Circuit, p: CircuitPart, key: string, value: number): void;
  live(c: Circuit, p: CircuitPart): PartLive | undefined;
  /** What a phone paired with a Bluetooth module has received, and sending from it. */
  phone(c: Circuit, p: CircuitPart): string;
  send(c: Circuit, p: CircuitPart, text: string): void;
}
export const partTitle = (p: CircuitPart) => p.name ?? partDef(p.type).name.replace(/ \(.*\)$/, '');

export function createControls(host: ControlHost) {
  let ticks: (() => void)[] = [];
  function control(c: Circuit, p: CircuitPart, d: ControlDef): HTMLElement {
    const get = () => host.get(c, p, d.key, d.default), set = (v: number) => host.set(c, p, d.key, v), id = `ckt-${c.id}-${p.ref}-${d.key}`;
    if (d.kind === 'press') { const b = h('button', { class: 'btn small', type: 'button' }, d.key === 'sw' ? 'Press the stick' : 'Press'); const go = (on: boolean) => (e: Event) => { if ('key' in e && ![' ', 'Enter'].includes((e as KeyboardEvent).key)) return; e.preventDefault(); set(on ? 1 : 0); }; b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); set(1); }); b.addEventListener('pointerup', go(false)); b.addEventListener('pointercancel', go(false)); b.addEventListener('keydown', go(true)); b.addEventListener('keyup', go(false)); ticks.push(() => b.classList.toggle('active', !!get())); return b; }
    if (d.kind === 'toggle') { const box = h('input', { type: 'checkbox', id, checked: !!get(), onchange: () => set(box.checked ? 1 : 0) }); ticks.push(() => { box.checked = !!get(); }); return h('label', { class: 'ckt-check' }, box, d.label); }
    if (d.kind === 'keys') { const keys = partDef(p.type).sim === 'keypad' ? KEYPAD_KEYS.map((k, i) => [k, i] as const) : REMOTE_KEYS.map(([k], i) => [k, i] as const); return h('div', { class: `ckt-keys${keys.length > 16 ? ' remote' : ''}`, role: 'group', 'aria-label': d.label }, keys.map(([k, i]) => { const b = h('button', { class: 'btn small', type: 'button' }, k); b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); set(i); }); for (const n of ['pointerup', 'pointercancel']) b.addEventListener(n, () => set(-1)); b.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(i); } }); b.addEventListener('keyup', () => set(-1)); return b; })); }
    const out = h('output', { for: id }), slide = h('input', { type: 'range', id, min: String(d.min), max: String(d.max), step: String(d.step), oninput: () => { set(Number(slide.value)); say(); } }), say = () => { const v = get(); if (document.activeElement !== slide || Number(slide.value) !== v) slide.value = String(v); out.textContent = `${v}${d.unit && !/^[%°]/.test(d.unit) ? ' ' : ''}${d.unit ?? ''}`; };
    say(); ticks.push(say); const back = d.key === 'x' || d.key === 'y'; if (back) for (const n of ['pointerup', 'keyup']) slide.addEventListener(n, () => { if (n === 'pointerup') { set(0); say(); } });
    return h('div', { class: 'ckt-slide' }, h('label', { for: id }, d.label), slide, out);
  }
  function screen(c: Circuit, p: CircuitPart): HTMLElement | null {
    const sim = partDef(p.type).sim;
    if (sim === 'lcd' || sim === 'lcd-i2c') { const pre = h('pre', { class: `ckt-lcd${sim === 'lcd-i2c' ? ' blue' : ''}` }); ticks.push(() => { const t = (host.live(c, p)?.text ?? '').split('\n'); pre.textContent = `${(t[0] ?? '').padEnd(16)}\n${(t[1] ?? '').padEnd(16)}`; }); return pre; }
    if (sim === 'oled') { const cv = h('canvas', { class: 'ckt-oled', width: 128, height: 64, role: 'img', 'aria-label': `What ${p.ref} shows` }); let had = '-'; ticks.push(() => { const b = host.live(c, p)?.bitmap ?? ''; if (b === had) return; had = b; const g = cv.getContext('2d')!; g.fillStyle = '#05080c'; g.fillRect(0, 0, 128, 64); g.fillStyle = '#cfe9ff'; for (let i = 0; i < b.length; i++) { const v = parseInt(b[i], 16); for (let k = 0; k < 4; k++) if (v & (8 >> k)) g.fillRect(((i % 32) * 4) + k, Math.floor(i / 32), 1, 1); } }); return cv; }
    if (sim === 'hc05') { const log = h('pre', { class: 'ckt-phone', 'aria-label': 'Received on the phone' }), text = h('input', { type: 'text', placeholder: 'Send from a phone', 'aria-label': `Send to ${p.ref} from a phone` }); ticks.push(() => { log.textContent = host.phone(c, p); }); return h('form', { class: 'ckt-send', onsubmit: (e: Event) => { e.preventDefault(); host.send(c, p, text.value); text.value = ''; } }, log, h('div', { class: 'ckt-send-row' }, text, h('button', { class: 'btn small', type: 'submit' }, 'Send'))); }
    return null;
  }
  /** A row for each part with something to work or read. `skip`: controls something else works, by part and key. */
  function rows(c: Circuit, skip: (p: CircuitPart, key: string) => boolean = () => false): HTMLElement[] {
    return c.parts.flatMap((p) => {
      const defs = (CONTROLS[partDef(p.type).sim] ?? []).filter((d) => !skip(p, d.key)), s = screen(c, p);
      return defs.length || s ? [h('div', { class: 'ckt-control' }, h('div', { class: 'ckt-control-name' }, h('strong', {}, p.ref), h('span', {}, partTitle(p))), s, defs.map((d) => control(c, p, d)))] : [];
    });
  }
  return { rows, clear() { ticks = []; }, tick() { for (const f of ticks) f(); } };
}
