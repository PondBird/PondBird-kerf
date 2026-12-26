/** A drawing that can be moved and zoomed with the mouse, a trackpad or fingers: the schematic and the board layout are both one. */
import type { Vec2 } from '../../core/types';
import { h } from '../dom';

export const esc = (s: string) => s.replace(/[&<>"]/g, (q) => `&#${q.charCodeAt(0)};`);
export type Room = [number, number, number, number];

export interface SvgView {
  el: HTMLElement;
  svg: SVGSVGElement;
  tip: HTMLElement;
  /** Pixels to one unit of the drawing. */
  scale: () => number;
  /** Where the pointer is on the drawing, y up. */
  at(e: { clientX: number; clientY: number }): Vec2;
  middle(): Vec2;
  /** Starts moving the view with the pointer; for a press on empty space. */
  pan(e: PointerEvent): void;
  readonly panning: boolean;
  fit(room: Room): void;
  say(e: PointerEvent, text: string): void;
}

export function createSvgView(cls: string, label: string, limits: [number, number], onZoom: () => void): SvgView {
  const el = h('div', { class: `ckt-view ${cls}`, tabindex: 0, 'aria-label': label }), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), tip = h('div', { class: 'ckt-tip', hidden: true });
  el.append(svg, tip);
  let k = limits[0] * 3, x = 0, y = 0, w = 0, hh = 0, waiting: Room | null = null, pan: { id: number; x: number; y: number } | null = null;
  const fingers = new Map<number, Vec2>(); let pinch: { d: number; k: number } | null = null;
  // x and y are the middle of what is seen
  const apply = () => { if (!w || !hh) return; svg.setAttribute('viewBox', `${x - w / 2 / k} ${-y - hh / 2 / k} ${w / k} ${hh / k}`); el.style.setProperty('--px', String(1 / k)); onZoom(); };
  const at = (e: { clientX: number; clientY: number }): Vec2 => { const r = svg.getBoundingClientRect(); return [x + (e.clientX - r.left - r.width / 2) / k, y - (e.clientY - r.top - r.height / 2) / k]; };
  const zoom = (e: { clientX: number; clientY: number }, to: number) => { const a = at(e); k = Math.min(limits[1], Math.max(limits[0], to)); const b = at(e); x += a[0] - b[0]; y += a[1] - b[1]; apply(); };
  const fit = (room: Room) => {
    if (!w || !hh) { waiting = room; return; }
    waiting = null; const rw = Math.max(1, room[2] - room[0]), rh = Math.max(1, room[3] - room[1]);
    k = Math.min(limits[1] * 0.6, Math.max(limits[0], Math.min(w / rw, hh / rh) * 0.94)); x = (room[0] + room[2]) / 2; y = (room[1] + room[3]) / 2; apply();
  };
  new ResizeObserver(() => { w = el.clientWidth; hh = el.clientHeight; if (waiting) fit(waiting); else apply(); }).observe(el);
  el.addEventListener('wheel', (e) => { e.preventDefault(); if (e.shiftKey) { x += e.deltaY / k; apply(); return; } zoom(e, k * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.012 : 0.0035))); }, { passive: false });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (fingers.size === 2) { const [a, b] = [...fingers.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k }; pan = null; }
    if (e.button === 1 || e.button === 2) { e.preventDefault(); start(e); }
  });
  const start = (e: PointerEvent) => { pan = { id: e.pointerId, x: e.clientX, y: e.clientY }; svg.setPointerCapture(e.pointerId); el.classList.add('panning'); };
  el.addEventListener('pointermove', (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && fingers.size === 2) { const [a, b] = [...fingers.values()]; zoom({ clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 }, (pinch.k * Math.hypot(a[0] - b[0], a[1] - b[1])) / pinch.d); return; }
    if (!pan || pan.id !== e.pointerId) return;
    x -= (e.clientX - pan.x) / k; y += (e.clientY - pan.y) / k; pan.x = e.clientX; pan.y = e.clientY; apply();
  });
  const end = (e: PointerEvent) => { fingers.delete(e.pointerId); if (fingers.size < 2) pinch = null; if (pan?.id === e.pointerId) { pan = null; el.classList.remove('panning'); } };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); el.addEventListener('pointerleave', () => { tip.hidden = true; });
  return {
    el, svg, tip, at, fit, pan: start, scale: () => k, middle: () => [x, y], get panning() { return !!pan || !!pinch; },
    say(e, text) { tip.hidden = !text; if (!text) return; tip.textContent = text; const r = el.getBoundingClientRect(); tip.style.left = `${Math.max(4, Math.min(e.clientX - r.left + 14, r.width - tip.offsetWidth - 8))}px`; tip.style.top = `${Math.min(e.clientY - r.top + 18, r.height - tip.offsetHeight - 6)}px`; },
  };
}
