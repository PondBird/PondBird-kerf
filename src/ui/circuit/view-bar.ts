/** The navigation bar of the circuit's 3D view, as in the Design view, and the view its Home goes to. */
import { Vector3, type Box3 } from 'three';
import { storage } from '../../storage';
import type { ViewCamera } from '../../viewport/camera';
import { h, openMenuAt, svgIcon } from '../dom';
import { ICONS } from '../icons';
import type { CubeView } from '../viewcube';

const HOME_KEY = 'kerf.view.circuit';
/** From the front and well above, where the names on the parts read the right way up. */
const HOME: [number, number, number] = [0, -0.62, 0.9];

export function homeWay(): Vector3 {
  try { const v = JSON.parse(storage.get(HOME_KEY) ?? 'null'); if (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) return new Vector3(...v).normalize(); } catch { /* the usual one */ }
  return new Vector3(...HOME).normalize();
}
export const keepHome = (dir: Vector3 | null) => storage.set(HOME_KEY, JSON.stringify(dir ? dir.toArray() : HOME));

export function createViewBar(cam: ViewCamera, view: CubeView, on: { fit(): void; grid: { on: boolean }; looking(): void }) {
  let looking = false;
  const btn = (icon: keyof typeof ICONS, label: string, onclick: (e: MouseEvent) => void) => h('button', { class: 'nav-btn', type: 'button', title: label, 'aria-label': label, onclick }, svgIcon(ICONS[icon], 17));
  // turning leaves a flat view
  const mode = (m: 'orbit' | 'pan' | 'zoom') => () => { if (m === 'orbit') view.hideGrid(); cam.setNavMode(m); render(); };
  const orbit = btn('orbit', 'Orbit: drag to turn the view (the usual). Right-drag pans, scroll zooms', mode('orbit')), pan = btn('pan', 'Pan: drag to slide the view', mode('pan')), zoom = btn('zoom', 'Zoom: drag up and down to zoom', mode('zoom'));
  const lookAt = btn('lookat', 'Look at: click a face to look straight at it', () => set(!looking));
  const display = btn('display', 'Display settings', (e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect(), menu = openMenuAt(r.left, r.top, [
      { label: 'Ground grid', checked: on.grid.on, action: () => { on.grid.on = !on.grid.on; } }, 'sep',
      { label: 'Perspective', checked: !cam.isOrtho, action: () => cam.setProjection(false) }, { label: 'Orthographic', checked: cam.isOrtho, action: () => cam.setProjection(true) }]);
    menu.style.top = `${Math.max(4, r.top - menu.offsetHeight - 6)}px`;
  });
  const sep = () => h('span', { class: 'nav-sep' });
  const el = h('div', { class: 'nav-bar', role: 'toolbar', 'aria-label': 'Navigation' }, orbit, pan, zoom, lookAt, sep(), btn('fit', 'Fit (Shift+F): everything, or the selection', on.fit), btn('home', 'Home view (Home)', () => view.goHome()), sep(), display);
  function render() { for (const [b, m] of [[orbit, 'orbit'], [pan, 'pan'], [zoom, 'zoom']] as const) b.setAttribute('aria-pressed', String(cam.navMode === m)); lookAt.setAttribute('aria-pressed', String(looking)); }
  function set(to: boolean) { if (looking === to) return false; looking = to; render(); on.looking(); return true; }
  render();
  return {
    el, render, get looking() { return looking; }, cancel: () => set(false),
    /** The face clicked while Look at is on. */
    look(face: Vector3 | null, box?: Box3) { set(false); if (face && box) cam.lookFrom(face, box); },
  };
}
