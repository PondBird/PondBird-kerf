import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import './styles.css';
import './circuit.css';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { initKernel } from './core/kernel';
import { App } from './app';
import { createToolbar } from './ui/toolbar';
import { createTree } from './ui/tree';
import { createProperties } from './ui/properties';
import { createLegend, createSimPanel } from './ui/simpanel';
import { createRunPanel } from './ui/runpanel';
import { createPhysicsPanel } from './ui/physicspanel';
import { createExplodePanel } from './ui/explodepanel';
import { CONTROL_KEYS, createDrivePad } from './ui/drivepad';
import { costSummary, createCostPanel } from './ui/costpanel';
import { createAssistant } from './ui/assistant';
import { createCommands, type Commands } from './ui/commands';
import { openToolbox } from './ui/toolbox';
import { openMarkingMenu } from './ui/marking-menu';
import { createViewCube, designCube } from './ui/viewcube';
import { createNavBar } from './ui/navbar';
import { createCircuitWorkspace } from './ui/circuit/workspace';
import { openSettings } from './ui/settings-dialog';
import { openStart } from './ui/start';
import { mountGuide } from './ui/guide';
import { openHelp } from './ui/help';
import { openDesigns } from './ui/designs-dialog';
import { openPrint } from './ui/print-dialog';
import { BACKEND } from '@backend';
import { ACCOUNTS, account, refresh } from './account';
import { guardAccount, sendToSignIn } from './ui/account-screen';
import { createAccountButton } from './ui/account-menu';
import { createProButton, handleCheckoutReturn } from './ui/pro';
import { openGallery, openPublish } from './ui/gallery';
import { storage } from './storage';
import { TEMPLATES } from './templates';
import { nothingIn } from './core/doc';
import { ICONS } from './ui/icons';
import { h, isTyping, menuButton, svgIcon } from './ui/dom';
import { CABLES, cableType } from './core/route';

async function start() {
  const root = document.getElementById('app')!;
  // on the website the app opens for a signed-in account: anyone else signs in on the home page
  if (ACCOUNTS) {
    if (!account()) return sendToSignIn();
    guardAccount();
    void refresh();
  }
  const kernel = initKernel(wasmUrl);
  kernel.catch(() => {});
  try {
    await kernel;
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
    { label: 'New design or template…', action: () => openStart(app) },
    { label: 'My designs…', action: () => openDesigns(app) },
    ...(ACCOUNTS ? [
      'sep' as const,
      { label: 'Designs gallery…', hint: 'Pro', action: () => openGallery(app) },
      { label: 'Publish to the gallery…', hint: 'Pro', action: () => void openPublish(app) },
    ] : []),
    'sep',
    { label: 'Open file…', hint: 'Ctrl+O', action: () => app.open() },
    { label: 'Save to file', hint: 'Ctrl+S', action: () => app.save() },
    'sep',
    { label: '3D print…', hint: 'Ctrl+P', action: () => openPrint(app) },
    { label: 'Export STL', hint: 'printing', action: () => app.exportAs('stl') },
    { label: 'Export 3MF', hint: 'printing', action: () => app.exportAs('3mf') },
    { label: 'Export OBJ', action: () => app.exportAs('obj') },
    { label: 'Export GLB', hint: 'web, AR', action: () => app.exportAs('glb') },
  ]);
  // whether the design is saved; it opens My designs
  const saveText = h('span', { class: 'save-text' });
  const saveBadge = h('button', { class: 'save-badge', type: 'button', onclick: () => openDesigns(app) }, svgIcon(ICONS.cloud, 15), saveText);
  const undoBtn = h('button', { class: 'top-icon', type: 'button', onclick: () => app.store.undo() }, svgIcon(ICONS.undo, 18));
  const redoBtn = h('button', { class: 'top-icon', type: 'button', onclick: () => app.store.redo() }, svgIcon(ICONS.redo, 18));
  const MODE_TAB = {
    design: ['box', 'Design', 'Model the parts'],
    circuit: ['circuit', 'Circuit', 'Build circuits, write their code, run them and turn them into circuit boards'],
    run: ['motor', 'Run', 'Motors, gears and linkages at their steady speeds'],
    physics: ['physics', 'Simulate', 'Run your design with real-world physics: gravity, materials, collisions, spinning and sliding'],
    simulate: ['stress', 'Stress test', 'Stress in a part under a load'],
  } as const;
  const modeTabs = (['design', 'circuit', 'run', 'physics', 'simulate'] as const).map((m) => h('button', {
    class: 'mode-tab', type: 'button', role: 'tab', dataset: { mode: m }, title: MODE_TAB[m][2],
    onclick: () => app.setMode(m),
  }, svgIcon(ICONS[MODE_TAB[m][0]], 16), MODE_TAB[m][1]));
  const assistantToggle = h('button', { class: 'top-btn accent', type: 'button', 'aria-controls': 'assistant' }, svgIcon(ICONS.sparkle, 16), 'Assistant');
  const settingsBtn = h('button', { class: 'top-icon', type: 'button', 'aria-label': 'Settings', title: BACKEND.settingsTitle }, svgIcon(ICONS.settings, 18));
  const helpBtn = h('button', { class: 'top-icon', type: 'button', 'aria-label': 'Help', title: 'Help (?)', onclick: () => openHelp(app) }, svgIcon(ICONS.help, 18));
  const galleryBtn = ACCOUNTS
    ? h('button', { class: 'top-btn gallery-btn', type: 'button', title: 'Designs gallery: what Kerf Pro members publish', onclick: () => openGallery(app) }, svgIcon(ICONS.gallery, 16), 'Gallery')
    : null;

  const topbar = h('header', { class: 'topbar' },
    // inside Claude there is no home page to go back to
    __ARTIFACT__
      ? h('span', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Kerf')
      : h('a', { class: 'brand', href: '../', title: 'Kerf home page' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Kerf'),
    h('div', { class: 'doc' }, docName, fileBtn, saveBadge),
    h('div', { class: 'top-history' }, undoBtn, redoBtn),
    h('nav', { class: 'mode-tabs', role: 'tablist', 'aria-label': 'Workspace' }, modeTabs),
    h('div', { class: 'top-right' }, galleryBtn, createProButton(), assistantToggle, helpBtn, settingsBtn,
      createAccountButton(() => showSettings(), { openGallery: () => openGallery(app) })));

  // ---------------------------------------------------------------- panels
  const toolbar = createToolbar(app);
  const tree = createTree(app);
  const props = createProperties(app);
  const simPanel = createSimPanel(app);
  const runPanel = createRunPanel(app);
  const physicsPanel = createPhysicsPanel(app);
  const legend = createLegend(app);
  const showSettings = () => openSettings(app, () => assistant.refresh());
  const assistant = createAssistant(app, showSettings);
  assistant.el.id = 'assistant';
  settingsBtn.addEventListener('click', showSettings);

  const left = h('div', { class: 'left-panel' }, tree.el, props.el, simPanel.el, runPanel.el, physicsPanel.el);
  const viewportEl = h('div', { class: 'viewport' });
  const status = h('div', { class: 'status-text', role: 'status' });
  const selInfo = h('div', { class: 'status-right' });
  // the count of manufacturing problems; it takes you to the first one
  const dfmBtn = h('button', {
    class: 'dfm-status', type: 'button', hidden: true,
    onclick: () => {
      const first = app.dfmProblems()[0];
      if (!first) return;
      app.store.select([first.body]);
      app.focusDfm(first.body, first.issue);
    },
  });
  // the live cost and carbon estimate; it opens the breakdown
  const costPanel = createCostPanel(app);
  const costBtn = h('button', {
    class: 'cost-status', type: 'button', hidden: true, 'aria-controls': 'cost-panel',
    title: 'Cost, lead time and carbon footprint (estimates)',
    onclick: () => app.setCostOpen(!app.costOpen),
  });
  costPanel.el.id = 'cost-panel';
  // Fusion-style navigation: the ViewCube, the navigation bar, every command by key,
  // the toolbox (S) and the marking menu (right-click)
  const commands: Commands = createCommands(app, { openToolbox: () => openToolbox(commands) });
  const viewcube = createViewCube(designCube(app));
  const navbar = createNavBar(app);
  const emptyCard = h('div', { class: 'stage-empty', hidden: true },
    h('h2', {}, 'Your design is empty'),
    h('p', {}, 'Add a first shape, start from a template, or describe what you need to the assistant.'),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => app.addShape('box') }, svgIcon(ICONS.box, 16), 'Add a box'),
      h('button', { class: 'btn', type: 'button', onclick: () => openStart(app) }, svgIcon(ICONS.template, 16), 'Browse templates'),
      h('button', { class: 'btn', type: 'button', onclick: () => setAssistant(true) }, svgIcon(ICONS.sparkle, 16), 'Ask the assistant')));
  // the cable Route lays next, shown while the ends are being picked
  const KIND_LABEL = { wire: 'Wires', tube: 'Air tubes', hose: 'Hydraulic hoses' } as const;
  const cableSelect = h('select', { 'aria-label': 'Cable', onchange: () => app.setRouteCable(cableSelect.value) },
    (Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => h('optgroup', { label: KIND_LABEL[k] },
      CABLES.filter((c) => c.kind === k).map((c) => h('option', { value: c.id }, c.name)))));
  const routeInfo = h('span', { class: 'route-info' });
  const routeBar = h('div', { class: 'route-bar', role: 'group', 'aria-label': 'Route', hidden: true },
    svgIcon(ICONS.route, 16), h('strong', {}, 'Route'), cableSelect, routeInfo,
    h('button', { class: 'btn small', type: 'button', onclick: () => app.cancelRoute() }, 'Cancel'));
  // the settings of the building tool in use (round edges, drill, draw, connect)
  const TOOL_ICON = { edges: 'fillet', drill: 'drill', draw: 'draw', pipe: 'pipe', connect: 'connect', combine: 'union', mirror: 'mirror', bend: 'sheet' } as const;
  let shownLabel = '';
  const toolHost = h('div', { class: 'tool-bar-slot' });
  const toolTitle = h('strong', {});
  const toolIcon = h('span', { class: 'tool-bar-icon' });
  const toolBar = h('div', { class: 'route-bar tool-bar', role: 'group', 'aria-label': 'Tool settings', hidden: true },
    toolIcon, toolTitle, toolHost,
    h('button', { class: 'btn small', type: 'button', title: 'Esc', onclick: () => app.stopTool() }, 'Done'));
  // the flat 2D view and its grid, from a face of the view cube or the Top, Front or Right view
  const gridText = h('span', { class: 'route-info' });
  const drawOnGrid = h('button', { class: 'btn small primary', type: 'button', onclick: () => app.startTool('draw') }, svgIcon(ICONS.draw, 14), 'Draw on it');
  const gridClose = h('button', { class: 'btn small', type: 'button', title: 'Esc', onclick: () => app.hideGrid() }, 'Back to 3D');
  const gridBar = h('div', { class: 'route-bar grid-bar', role: 'group', 'aria-label': 'Drawing grid', hidden: true },
    svgIcon(ICONS.grid, 16), gridText,
    drawOnGrid,
    gridClose);
  // what a moved or added part could attach to: nothing connects until Attach is clicked
  const attachText = h('span', { class: 'attach-text' });
  const attachBar = h('div', { class: 'route-bar attach-bar', role: 'group', 'aria-label': 'Attach', hidden: true },
    svgIcon(ICONS.attach, 16), attachText,
    h('button', { class: 'btn small primary', type: 'button', onclick: () => app.acceptAttach() }, 'Attach'),
    h('button', { class: 'btn small', type: 'button', title: 'Esc', onclick: () => app.dismissAttach() }, 'Not now'));
  const drivePad = createDrivePad(app);
  let shownTool: unknown = null;
  const explodeSlot = h('div', { class: 'explode-slot' });
  const stage = h('main', { class: 'stage' }, viewportEl, emptyCard, viewcube.el, navbar.el, routeBar, toolBar, gridBar, attachBar, drivePad.el, explodeSlot, legend.el, costPanel.el, h('footer', { class: 'statusbar' }, status, dfmBtn, costBtn, selInfo));
  const circuit = createCircuitWorkspace(app);
  app.circuitPicture = () => circuit.picture();
  const circuitStatus = h('div', { class: 'status-text', role: 'status' });
  circuit.el.append(h('footer', { class: 'statusbar ckt-status' }, circuitStatus));
  const work = h('div', { class: 'work' }, left, stage, circuit.el, assistant.el);
  root.replaceChildren(topbar, toolbar.el, work);

  app.mount(viewportEl);
  app.viewport.onPhysicsStep = () => { if (app.mode === 'physics') physicsPanel.tick(); };
  app.viewport.onFrame = viewcube.update;
  app.viewport.onClickPick = (e) => navbar.pick(e);
  app.viewport.onContextClick = (e, id) => {
    if (id && !app.store.selection.includes(id) && app.mode === 'design' && !app.tool) app.store.select([id]);
    openMarkingMenu(app, commands, e.clientX, e.clientY);
  };
  mountGuide(app, stage);
  const explodePanel = createExplodePanel(app);
  explodeSlot.replaceChildren(explodePanel.el);
  app.toggleExplode = explodePanel.toggle;
  app.viewport.onMeasure = (text) => app.setStatus(text ?? '');

  let assistantOpen = storage.get('kerf.assistant') !== 'closed';
  const setAssistant = (open: boolean) => {
    assistantOpen = open;
    storage.set('kerf.assistant', open ? 'open' : 'closed');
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
    renderSave();
    for (const t of modeTabs) t.setAttribute('aria-selected', String(t.dataset.mode === app.mode));
    const isSim = app.mode === 'simulate';
    const isRun = app.mode === 'run';
    const isPhys = app.mode === 'physics';
    tree.el.hidden = isSim || isRun || isPhys;
    props.el.hidden = isSim || isRun || isPhys;
    simPanel.el.hidden = !isSim;
    runPanel.el.hidden = !isRun;
    physicsPanel.el.hidden = !isPhys;
    const isCircuit = app.mode === 'circuit';
    toolbar.el.hidden = left.hidden = stage.hidden = isCircuit;
    work.classList.toggle('in-circuit', isCircuit);
    if (isCircuit) { circuit.render(); renderCircuitHint(); return; }
    circuit.hide();
    toolbar.update();
    if (isSim) simPanel.render();
    else if (isRun) runPanel.render();
    else if (isPhys) physicsPanel.render();
    else { tree.render(); props.render(); }
    legend.render();
    drivePad.render();
    navbar.render();
    routeBar.hidden = !app.routing;
    const wp = app.workPlane;
    gridBar.hidden = !wp || !!app.tool || !!app.routing || !!app.mounting;
    if (wp) {
      const view = app.view2d ? `${app.view2d[0].toUpperCase()}${app.view2d.slice(1)} view, flat. ` : '';
      gridText.textContent = wp.body ? `${view}Grid on ${wp.label}, ${wp.step} mm squares` : `${view}${wp.step} mm squares, numbered in mm from the origin`;
      drawOnGrid.hidden = app.mode !== 'design';
      gridClose.textContent = app.view2d ? 'Back to 3D' : 'Hide grid';
    }
    attachBar.hidden = !app.attachOffer || app.mode !== 'design' || !!app.tool || !!app.routing || !!app.mounting;
    attachText.textContent = app.attachOffer?.text ?? '';
    toolBar.hidden = !app.tool;
    if (app.tool && (shownTool !== app.tool || shownLabel !== app.tool.label)) {
      const op = app.tool.kind === 'combine' ? (app.tool as { op?: 'union' | 'subtract' | 'intersect' }).op : undefined;
      toolIcon.replaceChildren(svgIcon(ICONS[op ?? TOOL_ICON[app.tool.kind]], 16));
      toolTitle.textContent = app.tool.label;
      toolHost.replaceChildren(app.tool.bar);
      shownLabel = app.tool.label;
    }
    shownTool = app.tool;
    if (app.routing) {
      const c = cableType(app.routing.cable);
      if (cableSelect.value !== c.id) cableSelect.value = c.id;
      routeInfo.textContent = `bends to ${c.bend} mm${c.amps ? `, ${c.amps} A` : c.bar ? `, ${c.bar} bar` : ''}`;
    }
    const sel = app.store.selection;
    // a building tool needs the whole view to click in
    emptyCard.hidden = isSim || isRun || isPhys || doc.order.length > 0 || !!app.tool;
    status.textContent = app.status || app.tool?.hint() || (isSim ? simHint() : isRun ? runHint() : isPhys ? physicsHint() : designHint(sel.length, doc.order.length));
    const problems = app.dfmProblems();
    dfmBtn.hidden = !problems.length || isSim || isRun || isPhys;
    dfmBtn.classList.toggle('bad', problems.some((p) => p.severity === 'error'));
    dfmBtn.replaceChildren(svgIcon(ICONS.alert, 14), `${problems.length} manufacturing ${problems.length === 1 ? 'problem' : 'problems'}`);
    dfmBtn.title = 'Show the first one';
    costBtn.hidden = isSim || !doc.order.length;
    if (!costBtn.hidden) {
      costBtn.replaceChildren(svgIcon(ICONS.tag, 13), costSummary(app.costReport()));
      costBtn.setAttribute('aria-expanded', String(app.costOpen));
    }
    costPanel.render();
    selInfo.textContent = sel.length === 1 ? doc.nodes[sel[0]]?.name ?? '' : sel.length > 1 ? `${sel.length} selected` : `${doc.order.length} bod${doc.order.length === 1 ? 'y' : 'ies'}`;
  }
  function renderCircuitHint() { circuitStatus.textContent = app.status || circuit.hint(); }
  function renderSave() {
    const { state, where, message } = app.saveInfo;
    const place = where === 'claude' ? 'your Claude account' : where === 'account' ? 'your Kerf account' : 'this browser';
    const [text, title] = {
      saved: ['Saved', `Saved to ${place}. Click to see all your designs.`],
      local: ['Saved here', `${message} Click to see your designs.`],
      pending: ['Saving…', `Saving to ${place} in a moment.`],
      saving: ['Saving…', `Saving to ${place}.`],
      connecting: ['Loading…', 'Loading your designs from your Claude account.'],
      failed: ['Not saved', `${message} Click to see your designs.`],
      off: ['Not saved', message],
    }[state];
    saveBadge.className = `save-badge ${state}`;
    saveText.textContent = text;
    saveBadge.title = title;
    saveBadge.setAttribute('aria-label', `${text}. ${title}`);
  }
  function simHint() {
    const sim = app.store.doc.sim;
    if (app.sim.result) return 'Colours show von Mises stress: blue is low, red is the peak. Turn on Deformed to see how the part bends.';
    if (!sim?.body) return 'Step 1: choose the body to test in the panel on the left.';
    if (!sim.fixed.length) return 'Step 3: choose Pick fixed faces, then click the faces that are bolted, clamped or resting on something.';
    if (!sim.loads.length) return 'Step 4: choose Pick a loaded face, then click the face the force pushes on. Set the force in newtons.';
    return 'Ready. Choose Run stress test.';
  }
  function physicsHint() {
    const p = app.physics;
    if (p.error) return p.error;
    if (!p.engine) return 'Loading the physics engine…';
    if (!p.playing) return 'Paused. Press Space or Play to carry on.';
    if (p.world?.lacks.length) return p.world.lacks[0].text;
    if (p.world?.flight.crafts.some((c) => c.state !== 'too heavy')) return 'W climbs and S comes down, A and D turn it, and the arrow keys fly it along. Let go and it holds still in the air.';
    if (p.rig?.stick) return 'The arrow keys move the joystick. Drag a part to pull it; drag empty space to turn the view.';
    if (p.model?.motors.some((m) => m.wired) && !app.worksMachine('up')) return 'Its circuit is running its own code. Drag a part to pull it; drag empty space to turn the view.';
    if (p.model?.driven !== null && p.model?.driven !== undefined) return app.pedals().up ? `Hold the Up arrow, or the throttle pedal itself, to go${app.pedals().down ? '; the Down arrow or the brake pedal to stop' : ''}. Left and Right steer.` : 'Drive with the arrow keys. Drag a part to pull it; drag empty space to turn the view.';
    if (p.model?.joints.some((j) => j.drive?.keys)) return 'Hold the keys shown to move its parts. Drag a part to pull it; drag empty space to turn the view.';
    return 'Drag a part to pull it; drag empty space to turn the view. Restart puts everything back.';
  }
  function runHint() {
    const m = app.run.mech;
    if (!m?.drivers.length && !app.run.state?.joints.some((j) => j.speed)) return 'Add a motor, engine, servo or fan from Components to see it run.';
    if (!app.run.playing) return 'Paused. Press Space or Play to carry on.';
    const rate = app.run.rate;
    return `${rate === 1 ? 'Shown at real speed' : `Shown ${Math.round(1 / rate).toLocaleString('en')} times slower than real life so you can follow it`}. Choose power, speeds and loads on the left.`;
  }
  function designHint(selected: number, bodies: number) {
    if (!bodies) return 'Add a shape from the toolbar to begin. Drag to orbit, right-drag to pan, scroll to zoom.';
    if (selected === 1) return 'Edit sizes and position on the left. M moves, Shift+R rotates, F rounds edges, A sets the material. Right-click for more, or press S to search.';
    if (selected > 1) return 'Join merges the selected bodies. Cut keeps the first one you selected and removes the others from it.';
    return 'Click a part to select it. Drag to orbit, right-drag to pan, scroll to zoom. Right-click for commands, S to search, ? for help.';
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };
  app.onChange(schedule);
  render();

  // ---------------------------------------------------------------- keyboard
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); app.save(); return; }
    if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); app.open(); return; }
    if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); if (!document.querySelector('dialog[open]')) openPrint(app); return; }
    if (isTyping(e) || document.querySelector('dialog[open]')) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) app.store.redo(); else app.store.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); app.store.redo(); return; }
    if (app.mode === 'circuit') { if (circuit.key(e)) e.preventDefault(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); app.duplicateSelected(); return; }
    if (mod || e.altKey) return;
    // a machine in Simulate is worked with the arrow keys and the letters its joints are given
    if (app.mode === 'physics') {
      const key = CONTROL_KEYS[e.key] ?? e.key.toLowerCase();
      if (app.worksMachine(key)) { e.preventDefault(); app.holdControl(key, true); return; }
    }
    if (app.tool && e.key !== 'Escape' && app.tool.key?.(e)) { e.preventDefault(); return; }
    const k = e.key.toLowerCase();
    // while a component is being placed, R turns it and F flips it
    if (app.mounting && (k === 'r' || k === 'f')) {
      e.preventDefault();
      if (k === 'r') app.viewport.mountTurn(); else app.viewport.mountFlip();
      return;
    }
    switch (e.key) {
      case 'Delete':
      case 'Backspace':
        if (app.mode === 'design') app.deleteSelected();
        return;
      case 'Escape':
        if (navbar.cancel()) { /* Look at is off */ }
        else if (app.tool) app.toolEscape();
        else if (app.viewport.exploded) app.viewport.endExplode();
        else if (app.routing) app.cancelRoute();
        else if (app.mounting) app.cancelMount();
        else if (app.facePick) app.setFacePick(null);
        else if (app.attachOffer) app.dismissAttach();
        else if (app.viewport.cancelPushPull()) { /* the drag is undone; push/pull stays on */ }
        else if (app.viewport.pushPull) app.viewport.setPushPull(false);
        else if (app.viewport.measuring) app.viewport.setMeasuring(false);
        else if (app.viewport.gizmoMode) app.viewport.setGizmoMode(null);
        else if (app.workPlane) app.hideGrid();
        else app.store.select([]);
        render();
        return;
      case ' ':
        if (app.mode === 'physics') {
          e.preventDefault();
          app.setPhysicsPlaying(!app.physics.playing);
          return;
        }
        if (app.mode !== 'run') return;
        e.preventDefault();
        app.setRunPlaying(!app.run.playing);
        return;
      case 'g': case 'G':
        // G moves too, as before
        if (app.mode === 'design') { e.preventDefault(); commands.run('modify.move'); }
        return;
    }
    const c = commands.forKey(e);
    if (!c) return;
    e.preventDefault();
    commands.run(c.id);
  });

  window.addEventListener('keyup', (e) => app.holdControl(CONTROL_KEYS[e.key] ?? e.key.toLowerCase(), false));
  window.addEventListener('blur', () => app.releaseControls());

  window.addEventListener('beforeunload', () => app.cancelSim());
  // Links from the home page can name a template: app/?template=shelf-bracket. It opens as a
  // new design; the one that was open stays in My designs. Otherwise a first visit gets the
  // welcome screen and later visits reopen the design that was open last.
  // (Inside Claude the page address belongs to the viewer, so it is left alone.)
  const wanted = __ARTIFACT__ ? undefined : TEMPLATES.find((t) => t.id === new URLSearchParams(location.search).get('template'));
  if (wanted) history.replaceState(null, '', location.pathname + location.hash);
  // back from Stripe Checkout
  void handleCheckoutReturn();
  // with Kerf accounts the assistant runs through Kerf's server: a key saved here before is not used
  if (ACCOUNTS && app.settings.apiKey) app.saveSettings({ ...app.settings, apiKey: '' });
  void app.ready.then(async () => {
    if (wanted) {
      storage.set('kerf.seen', '1');
      await app.newDesign(wanted.build());
      return;
    }
    if (!nothingIn(app.store.doc) || storage.get('kerf.seen')) return;
    // inside Claude this browser may forget; designs in the account say they have been here
    if ((__ARTIFACT__ || app.designs.where === 'account') && (await app.listDesigns().catch(() => [])).length) return;
    storage.set('kerf.seen', '1');
    if (!document.querySelector('dialog[open]')) openStart(app, { firstVisit: true });
  });
  (window as unknown as { kerf: App }).kerf = app;
}

start();
