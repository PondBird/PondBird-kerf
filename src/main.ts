import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import './styles.css';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { initKernel } from './core/kernel';
import { App } from './app';
import { exampleDoc } from './examples';
import { createToolbar } from './ui/toolbar';
import { createTree } from './ui/tree';
import { createProperties } from './ui/properties';
import { createLegend, createSimPanel } from './ui/simpanel';
import { createAssistant } from './ui/assistant';
import { openSettings } from './ui/settings-dialog';
import { ICONS } from './ui/icons';
import { h, isTyping, menuButton, svgIcon, toast } from './ui/dom';
import type { ViewName } from './viewport/viewport';

async function start() {
  const root = document.getElementById('app')!;
  try {
    await initKernel(wasmUrl);
  } catch (e) {
    root.querySelector('.boot-text')!.textContent = 'The geometry kernel could not load. This browser needs WebAssembly support; try a current Chrome, Edge, Firefox or Safari.';
    root.querySelector('.boot')!.classList.add('failed');
    console.error(e);
    return;
  }

  const app = new App();

  // ---------------------------------------------------------------- top bar
  const docName = h('input', { class: 'doc-name', type: 'text', 'aria-label': 'Design name', spellcheck: false });
  docName.addEventListener('change', () => app.rename(docName.value));
  docName.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') docName.blur(); });
  const fileBtn = h('button', { class: 'top-btn', type: 'button' }, 'File', svgIcon(ICONS.chevron, 14));
  menuButton(fileBtn, () => [
    { label: 'New design', action: () => app.newDesign() },
    { label: 'Open…', hint: 'Ctrl+O', action: () => app.open() },
    { label: 'Save', hint: 'Ctrl+S', action: () => app.save() },
    { label: 'Open example design', action: () => app.openExample() },
    'sep',
    { label: 'Export STL', hint: 'printing', action: () => app.exportAs('stl') },
    { label: 'Export 3MF', hint: 'printing', action: () => app.exportAs('3mf') },
    { label: 'Export OBJ', action: () => app.exportAs('obj') },
    { label: 'Export GLB', hint: 'web, AR', action: () => app.exportAs('glb') },
  ]);
  const undoBtn = h('button', { class: 'top-icon', type: 'button', onclick: () => app.store.undo() }, svgIcon(ICONS.undo, 18));
  const redoBtn = h('button', { class: 'top-icon', type: 'button', onclick: () => app.store.redo() }, svgIcon(ICONS.redo, 18));
  const modeTabs = (['design', 'simulate'] as const).map((m) => h('button', {
    class: 'mode-tab', type: 'button', role: 'tab', dataset: { mode: m },
    onclick: () => app.setMode(m),
  }, svgIcon(ICONS[m === 'design' ? 'box' : 'stress'], 16), m === 'design' ? 'Design' : 'Simulate'));
  const assistantToggle = h('button', { class: 'top-btn accent', type: 'button', 'aria-controls': 'assistant' }, svgIcon(ICONS.sparkle, 16), 'Assistant');
  const settingsBtn = h('button', { class: 'top-icon', type: 'button', 'aria-label': 'Settings', title: 'Settings' }, svgIcon(ICONS.settings, 18));

  const topbar = h('header', { class: 'topbar' },
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Kerf'),
    h('div', { class: 'doc' }, docName, fileBtn),
    h('div', { class: 'top-history' }, undoBtn, redoBtn),
    h('nav', { class: 'mode-tabs', role: 'tablist', 'aria-label': 'Workspace' }, modeTabs),
    h('div', { class: 'top-right' }, assistantToggle, settingsBtn));

  // ---------------------------------------------------------------- panels
  const toolbar = createToolbar(app);
  const tree = createTree(app);
  const props = createProperties(app);
  const simPanel = createSimPanel(app);
  const legend = createLegend(app);
  const showSettings = () => openSettings(app, () => assistant.refresh());
  const assistant = createAssistant(app, showSettings);
  assistant.el.id = 'assistant';
  settingsBtn.addEventListener('click', showSettings);

  const left = h('div', { class: 'left-panel' }, tree.el, props.el, simPanel.el);
  const viewportEl = h('div', { class: 'viewport' });
  const status = h('div', { class: 'status-text', role: 'status' });
  const selInfo = h('div', { class: 'status-right' });
  const viewBtn = (name: ViewName, label: string) => h('button', { class: 'view-btn', type: 'button', onclick: () => app.viewport.setView(name) }, label);
  const orthoBtn = h('button', { class: 'view-btn', type: 'button', title: 'Orthographic projection', onclick: () => { app.viewport.setProjection(!app.viewport.isOrtho); render(); } }, svgIcon(ICONS.ortho, 15));
  const views = h('div', { class: 'view-bar', role: 'group', 'aria-label': 'Camera views' },
    viewBtn('iso', 'Iso'), viewBtn('top', 'Top'), viewBtn('front', 'Front'), viewBtn('right', 'Right'),
    h('button', { class: 'view-btn', type: 'button', title: 'Fit all (F)', 'aria-label': 'Fit all', onclick: () => app.viewport.fitAll() }, svgIcon(ICONS.fit, 15)),
    orthoBtn);
  const stage = h('main', { class: 'stage' }, viewportEl, views, legend.el, h('footer', { class: 'statusbar' }, status, selInfo));
  const work = h('div', { class: 'work' }, left, stage, assistant.el);
  root.replaceChildren(topbar, toolbar.el, work);

  app.mount(viewportEl);
  app.viewport.onMeasure = (text) => app.setStatus(text ?? '');

  let assistantOpen = localStorage.getItem('kerf.assistant') !== 'closed';
  const setAssistant = (open: boolean) => {
    assistantOpen = open;
    localStorage.setItem('kerf.assistant', open ? 'open' : 'closed');
    work.classList.toggle('no-assistant', !open);
    assistantToggle.setAttribute('aria-expanded', String(open));
    if (open) assistant.focus();
  };
  assistantToggle.addEventListener('click', () => setAssistant(!assistantOpen));
  setAssistant(assistantOpen);

  // ---------------------------------------------------------------- rendering
  let frame = 0;
  function render() {
    frame = 0;
    const doc = app.store.doc;
    if (document.activeElement !== docName) docName.value = doc.name;
    document.title = `${doc.name} | Kerf`;
    undoBtn.disabled = !app.store.canUndo;
    redoBtn.disabled = !app.store.canRedo;
    undoBtn.title = app.store.canUndo ? `Undo ${app.store.undoLabel} (Ctrl+Z)` : 'Nothing to undo';
    undoBtn.setAttribute('aria-label', undoBtn.title);
    redoBtn.title = app.store.canRedo ? `Redo ${app.store.redoLabel} (Ctrl+Shift+Z)` : 'Nothing to redo';
    redoBtn.setAttribute('aria-label', redoBtn.title);
    for (const t of modeTabs) t.setAttribute('aria-selected', String(t.dataset.mode === app.mode));
    const isSim = app.mode === 'simulate';
    tree.el.hidden = isSim;
    props.el.hidden = isSim;
    simPanel.el.hidden = !isSim;
    toolbar.update();
    if (isSim) simPanel.render();
    else { tree.render(); props.render(); }
    legend.render();
    orthoBtn.setAttribute('aria-pressed', String(app.viewport.isOrtho));
    status.textContent = app.status || (isSim
      ? (app.sim.result
        ? 'Colours show von Mises stress. Blue is low, red is the peak. Turn on Deformed to see how the part bends.'
        : 'Pick the fixed faces and the loaded face, then run the simulation.')
      : 'Drag to orbit, right-drag to pan, scroll to zoom. Shift-click to select several parts.');
    const sel = app.store.selection;
    selInfo.textContent = sel.length === 1 ? doc.nodes[sel[0]]?.name ?? '' : sel.length > 1 ? `${sel.length} selected` : `${doc.order.length} bod${doc.order.length === 1 ? 'y' : 'ies'}`;
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };
  app.onChange(schedule);
  render();

  // ---------------------------------------------------------------- keyboard
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); app.save(); return; }
    if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); app.open(); return; }
    if (isTyping(e)) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) app.store.redo(); else app.store.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); app.store.redo(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); app.duplicateSelected(); return; }
    if (mod || e.altKey) return;
    switch (e.key) {
      case 'Delete':
      case 'Backspace':
        if (app.mode === 'design') app.deleteSelected();
        break;
      case 'Escape':
        if (app.facePick) app.setFacePick(null);
        else if (app.viewport.measuring) app.viewport.setMeasuring(false);
        else app.store.select([]);
        break;
      case 'g': case 'G':
        if (app.mode === 'design') { app.viewport.setMeasuring(false); app.viewport.setGizmoMode(app.viewport.gizmoMode === 'translate' ? null : 'translate'); render(); }
        break;
      case 'r': case 'R':
        if (app.mode === 'design') { app.viewport.setMeasuring(false); app.viewport.setGizmoMode(app.viewport.gizmoMode === 'rotate' ? null : 'rotate'); render(); }
        break;
      case 'm': case 'M':
        if (app.mode === 'design') { app.viewport.setMeasuring(!app.viewport.measuring); render(); }
        break;
      case 'f': case 'F':
        if (app.store.selection.length) app.viewport.fitSelection(); else app.viewport.fitAll();
        break;
      default:
        return;
    }
  });

  window.addEventListener('beforeunload', () => app.cancelSim());
  if (!app.store.doc.order.length && !localStorage.getItem('kerf.seen')) {
    localStorage.setItem('kerf.seen', '1');
    app.loadDoc(exampleDoc());
    toast('Opened an example design to start with. File, New design gives you a blank one.');
  }
  (window as unknown as { kerf: App }).kerf = app;
}

start();
