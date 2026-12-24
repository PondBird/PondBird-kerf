/**
 * The navigation bar along the bottom of the 3D view: what a left-drag does
 * (orbit, pan or zoom), look straight at a face, fit, see-through, and the
 * display settings (visual style, ground grid, the origin, perspective) and snaps.
 */
import { Vector3 } from 'three';
import type { App } from '../app';
import { ICONS } from './icons';
import { h, openMenuAt, svgIcon } from './dom';
import { goHome } from './viewcube';

export function createNavBar(app: App) {
  const vp = () => app.viewport;
  const btn = (icon: keyof typeof ICONS, label: string, onclick: (e: MouseEvent) => void) =>
    h('button', { class: 'nav-btn', type: 'button', title: label, 'aria-label': label, onclick }, svgIcon(ICONS[icon], 17));
  const navMode = (mode: 'orbit' | 'pan' | 'zoom') => () => {
    // orbiting leaves a flat 2D view
    if (mode === 'orbit' && app.view2d) app.hideGrid();
    vp().setNavMode(mode);
    render();
  };
  const orbit = btn('orbit', 'Orbit: drag to turn the view (the usual). Right-drag pans, scroll zooms', navMode('orbit'));
  const pan = btn('pan', 'Pan: drag to slide the view', navMode('pan'));
  const zoom = btn('zoom', 'Zoom: drag up and down to zoom', navMode('zoom'));
  let looking = false;
  const lookAt = btn('lookat', 'Look at: click a face to look straight at it', () => {
    looking = !looking;
    app.setStatus(looking ? 'Click a face to look straight at it. Esc cancels.' : '');
    render();
  });
  const fit = btn('fit', 'Fit (Shift+F): everything, or the selection', () => (app.store.selection.length ? vp().fitSelection() : vp().fitAll()));
  const home = btn('home', 'Home view (Home)', () => goHome(app));
  const seeThrough = btn('seethrough', 'See-through (X): look inside the design, with every edge still drawn', () => toggleSeeThrough(app));
  const explode = btn('explode', 'Explode (Shift+X): spread the parts out to see how they fit together', () => app.toggleExplode?.());
  const display = btn('display', 'Display settings', (e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const s = vp().visualStyle;
    const menu = openMenuAt(r.left, r.top, [
      { heading: 'Visual style' },
      { label: 'Shaded', checked: s === 'shaded', action: () => { vp().setVisualStyle('shaded'); app.emit(); } },
      { label: 'Shaded with visible edges', checked: s === 'edges', action: () => { vp().setVisualStyle('edges'); app.emit(); } },
      { label: 'Wireframe', checked: s === 'wireframe', action: () => { vp().setVisualStyle('wireframe'); app.emit(); } },
      { label: 'See-through', checked: vp().seeThrough, action: () => toggleSeeThrough(app) },
      'sep',
      { label: 'Ground grid', hint: `${vp().gridUnit} mm squares`, checked: vp().groundGridVisible, action: () => { vp().setGroundGrid(!vp().groundGridVisible); app.emit(); } },
      { label: 'Origin planes and axes', checked: vp().originShown.size > 0, action: () => {
        const on = vp().originShown.size === 0;
        for (const k of ['O', 'XY', 'XZ', 'YZ', 'X', 'Y', 'Z'] as const) vp().setOriginItem(k, on);
        app.emit();
      } },
      'sep',
      { label: 'Perspective', checked: !vp().isOrtho, action: () => { vp().setProjection(false); app.emit(); } },
      { label: 'Orthographic', checked: vp().isOrtho, action: () => { vp().setProjection(true); app.emit(); } },
    ]);
    menu.style.top = `${Math.max(4, r.top - menu.offsetHeight - 6)}px`;
  });
  const snaps = btn('grid', 'Grid and snaps', (e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const s = app.settings;
    const set = (patch: Partial<typeof s>) => app.saveSettings({ ...app.settings, ...patch });
    const menu = openMenuAt(r.left, r.top, [
      { heading: 'Moves snap to' },
      ...[0, 0.5, 1, 5, 10].map((v) => ({ label: v ? `${v} mm` : 'Off', checked: s.snapMove === v, action: () => set({ snapMove: v }) })),
      'sep',
      { heading: 'Turns snap to' },
      ...[0, 5, 15, 45, 90].map((v) => ({ label: v ? `${v}°` : 'Off', checked: s.snapAngle === v, action: () => set({ snapAngle: v }) })),
    ]);
    menu.style.top = `${Math.max(4, r.top - menu.offsetHeight - 6)}px`;
  });
  const el = h('div', { class: 'nav-bar', role: 'toolbar', 'aria-label': 'Navigation' },
    orbit, pan, zoom, lookAt, h('span', { class: 'nav-sep' }), fit, home, h('span', { class: 'nav-sep' }), seeThrough, explode, display, snaps);

  function render() {
    const m = vp().navMode;
    orbit.setAttribute('aria-pressed', String(m === 'orbit'));
    pan.setAttribute('aria-pressed', String(m === 'pan'));
    zoom.setAttribute('aria-pressed', String(m === 'zoom'));
    lookAt.setAttribute('aria-pressed', String(looking));
    seeThrough.setAttribute('aria-pressed', String(vp().seeThrough));
    explode.setAttribute('aria-pressed', String(vp().exploded));
  }

  /** A click in the view while Look at is on: true when it was used. */
  const pick = (e: PointerEvent): boolean => {
    if (!looking) return false;
    const hit = vp().toolHit(e);
    looking = false;
    render();
    app.setStatus('');
    if (!hit) return true;
    const n = hit.normal.clone().normalize();
    vp().lookFrom(new Vector3(n.x, n.y, n.z), true, vp().sceneBounds([hit.id]));
    return true;
  };
  const cancel = () => { if (!looking) return false; looking = false; render(); app.setStatus(''); return true; };
  return { el, render, pick, cancel };
}

/** Turns see-through on or off and says so in the status bar. */
export function toggleSeeThrough(app: App) {
  const on = !app.viewport.seeThrough;
  app.viewport.setSeeThrough(on);
  app.setStatus(on
    ? 'See-through: every body is faint so you can see inside; dark edges face you, light ones are behind. Press X to go back to solid.'
    : '');
  app.emit();
}
