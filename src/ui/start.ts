import type { App } from '../app';
import { TEMPLATES } from '../templates';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';
import { openDesigns, whereSaved } from './designs-dialog';
import { guideButtons } from './guide';
import { ACCOUNTS, hasPro } from '../account';
import { openGallery } from './gallery';

/** The four ideas a new user needs, shared by the start screen and Help. */
export function quickGuide(): HTMLElement {
  const steps: [string, string][] = [
    ['Add shapes', 'Pick a box, cylinder or gear from the toolbar, or Shapes for many more, then type exact sizes in Properties. Draw sketches your own outline.'],
    ['Shape it', 'Drill puts a hole wherever you click a face. Round softens edges. Join and Cut combine bodies; Connect puts a gear on a motor shaft.'],
    ['Test its strength', 'Open the Stress test tab, click the faces that are held and the face that is pushed, and run. You get stress colours and a safety factor.'],
    ['Or just ask', 'Describe the part to the Assistant. It builds it in front of you, checks it, and can run the stress test too.'],
  ];
  return h('ol', { class: 'guide' }, steps.map(([title, text]) => h('li', {}, h('strong', {}, title), h('span', {}, text))));
}

/**
 * Where a design starts: blank, a template, a file, or one saved before. Shown
 * on the first visit and from File, New design. A new design never replaces
 * the one on screen: that one stays in My designs.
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

  // shown once there are designs saved before
  const mine = card('designs', 'My designs', 'Carry on with a design you saved before.', choose(() => openDesigns(app)), 'mine');
  mine.hidden = true;
  void app.listDesigns().then((list) => {
    const others = list.filter((m) => m.id !== app.designId).length;
    if (!others) return;
    mine.hidden = false;
    (mine.querySelector('.start-text span') as HTMLElement).textContent = `Carry on with one of ${others === 1 ? 'the design' : `the ${others} designs`} you saved before.`;
  }, () => undefined);

  const dlg = h('dialog', { class: 'dialog start', 'aria-labelledby': 'start-title', onclose: () => dlg.remove() },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'start-title' }, opts.firstVisit ? 'Welcome to Kerf' : 'Start a design'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    h('div', { class: 'start-body' },
      h('section', { class: 'start-choices', 'aria-label': 'Ways to start' },
        h('h3', {}, 'Start from'),
        mine,
        card('blank', 'Blank design', 'An empty workspace.', choose(() => app.newDesign(null)), 'blank'),
        TEMPLATES.map((t) => card(t.icon, t.name, t.summary, choose(() => app.newDesign(t.build())))),
        ACCOUNTS ? card('gallery', hasPro() ? 'Designs gallery' : 'Designs gallery (Kerf Pro)', 'Open a copy of a design another Kerf Pro member published.', choose(() => openGallery(app)), 'gallery') : null,
        card('folder', 'Open a file', 'A design file saved from Kerf.', choose(() => app.open()))),
      h('section', { class: 'start-guide', 'aria-label': 'How Kerf works' },
        h('h3', {}, 'New to 3D design? Follow a guide'),
        h('div', { class: 'guide-picks' }, guideButtons(app, close)),
        h('h3', {}, 'How it works'),
        quickGuide(),
        h('p', { class: 'muted small' }, `${whereSaved(app)} Press ? at any time for help.`))));
  document.body.append(dlg);
  dlg.showModal();
  (dlg.querySelector('.start-card:not([hidden])') as HTMLElement | null)?.focus();
}
