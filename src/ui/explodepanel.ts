/**
 * The exploded view's panel: a slider for how far every part moves out from
 * the middle, and Reset to put it all together again. The design stays as it is.
 */
import type { App } from '../app';
import { explodePieces, takeApartByDefault } from '../core/explode';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

/** How far apart it opens: everything is clear of everything else here. */
const OPEN_AT = 50;

export function createExplodePanel(app: App) {
  let value = 0, joined = false;
  const slider = h('input', { id: 'explode-value', type: 'range', min: 0, max: 100, step: 1, value: '0', oninput: () => go(Number(slider.value)) });
  const box = h('input', {
    type: 'text', inputmode: 'numeric', 'aria-label': 'Explode value, percent', value: '0',
    onchange: () => { const v = Number.parseFloat(box.value); go(Number.isFinite(v) ? v : value, true, true); },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); go(value + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)); }
      if (e.key === 'Enter') box.blur();
    },
  });
  const apart = h('input', { type: 'checkbox', onchange: () => { joined = apart.checked; app.viewport.explode(value / 100, { joined }); app.viewport.fitExploded(value / 100); say(); } });
  const note = h('p', { class: 'muted small', role: 'status' });
  const el = h('section', { class: 'explode-panel', 'aria-label': 'Explode', hidden: true },
    h('header', {}, svgIcon(ICONS.explode, 16), h('h2', {}, 'Explode'),
      h('button', { class: 'icon-btn', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close Explode', onclick: () => close() }, svgIcon(ICONS.close, 15))),
    h('label', { for: 'explode-value' }, 'Explode value'),
    h('div', { class: 'explode-row' }, slider, h('span', { class: 'explode-box' }, box, h('span', { 'aria-hidden': 'true' }, '%'))),
    h('label', { class: 'check' }, apart, h('span', {}, 'Take joined bodies apart too')),
    note,
    h('button', { class: 'btn small', type: 'button', onclick: () => go(0, true) }, 'Reset'));

  function say() {
    const n = app.viewport.explodedPieces;
    const more = n < 2 && !joined && explodePieces(app.store.doc, app.engine, true).length > 1;
    note.textContent = n < 2 ? (more ? 'This is one body. Tick the box above to take it back to the parts it is made of.' : 'There is only one part here, so nothing to take apart.') : `${n} parts. Only the view changes: your design stays together.`;
  }

  function show() {
    slider.value = String(value);
    if (document.activeElement !== box) box.value = String(Math.round(value));
    slider.setAttribute('aria-valuetext', `${Math.round(value)} percent`);
  }

  /** To a value: gliding there when asked from a button, at once when dragged. */
  function go(v: number, glide = false, fit = false) {
    value = Math.min(100, Math.max(0, v));
    app.viewport.explode(value / 100, { joined, glide });
    if (fit) app.viewport.fitExploded(value / 100);
    box.value = String(Math.round(value));
    show();
  }
  // a drag that takes parts off the screen ends with all of them in view
  slider.addEventListener('change', () => app.viewport.fitExploded(value / 100));

  function open() {
    if (app.mode !== 'design') app.setMode('design');
    if (!app.store.doc.order.length) { app.setStatus('Add some parts first: Explode spreads them out to show how they fit together.'); return; }
    app.stopTool();
    joined = apart.checked = takeApartByDefault(app.store.doc);
    el.hidden = false;
    value = 0;
    app.viewport.explode(0, { joined });
    go(OPEN_AT, true, true);
    say();
    app.setStatus('Exploded view: drag the slider to spread the parts. Click one to see its details. Esc puts it all together.');
    app.emit();
    slider.focus({ preventScroll: true });
  }

  function close() {
    app.viewport.endExplode();
  }

  // a tool, another section or an empty design ends it too
  app.viewport.onExplodeEnd = () => { el.hidden = true; value = 0; show(); app.setStatus(''); app.emit(); };

  return {
    el,
    toggle: () => (app.viewport.exploded ? close() : open()),
    /** After the design changed: the pieces were worked out again. */
    render: () => { if (app.viewport.exploded) say(); },
  };
}
