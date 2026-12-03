import type { App } from '../app';
import { TEMPLATES } from '../templates';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

/** The four ideas a new user needs, shared by the start screen and Help. */
export function quickGuide(): HTMLElement {
  const steps: [string, string][] = [
    ['Add shapes', 'Pick a box, cylinder, hole or gear from the toolbar, then type exact sizes in Properties. Fields take sums and units: 25.4*2, 1in.'],
    ['Build the part', 'Select bodies and use Join or Cut. A hole added while a body is selected goes straight through it; move it, then Cut.'],
    ['Test its strength', 'Open the Simulate tab, click the faces that are held and the face that is pushed, and run. You get stress colours and a safety factor.'],
    ['Or just ask', 'Describe the part to the Assistant. It builds it in front of you, checks it, and can run the stress test too.'],
  ];
  return h('ol', { class: 'guide' }, steps.map(([title, text]) => h('li', {}, h('strong', {}, title), h('span', {}, text))));
}

/**
 * Where a design starts: blank, a template, or a file. Shown on the first visit
 * and from File, New design.
 */
export function openStart(app: App, opts: { firstVisit?: boolean } = {}) {
  const close = () => dlg.close();
  const choose = (fn: () => void | Promise<unknown>) => async () => {
    close();
    await fn();
  };
  const card = (icon: keyof typeof ICONS, title: string, text: string, onclick: () => void, cls = '') =>
    h('button', { class: `start-card ${cls}`, type: 'button', onclick },
      h('span', { class: 'start-icon' }, svgIcon(ICONS[icon], 22)),
      h('span', { class: 'start-text' }, h('strong', {}, title), h('span', {}, text)));

  const dlg = h('dialog', { class: 'dialog start', 'aria-labelledby': 'start-title', onclose: () => dlg.remove() },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'start-title' }, opts.firstVisit ? 'Welcome to Kerf' : 'Start a design'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    h('div', { class: 'start-body' },
      h('section', { class: 'start-choices', 'aria-label': 'Ways to start' },
        h('h3', {}, 'Start from'),
        card('blank', 'Blank design', 'An empty workspace.', choose(() => app.startDesign(null)), 'blank'),
        TEMPLATES.map((t) => card(t.icon, t.name, t.summary, choose(() => app.startDesign(t.build())))),
        card('folder', 'Open a file', 'A .kerf design saved from Kerf.', choose(() => app.open()))),
      h('section', { class: 'start-guide', 'aria-label': 'How Kerf works' },
        h('h3', {}, 'How it works'),
        quickGuide(),
        h('p', { class: 'muted small' }, 'Designs save automatically in this browser. Use File, Save to file to keep a copy. Press ? at any time for help.'))));
  document.body.append(dlg);
  dlg.showModal();
  (dlg.querySelector('.start-card') as HTMLElement | null)?.focus();
}
