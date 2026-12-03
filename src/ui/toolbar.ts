import type { App } from '../app';
import type { ShapeType, SimResolution } from '../core/types';
import { SHAPE_LABEL } from '../core/doc';
import { ICONS } from './icons';
import { h, menuButton, svgIcon } from './dom';
import { openLibrary } from './library';

type IconName = keyof typeof ICONS;

function tool(icon: IconName, label: string, title: string, onclick?: () => void, cls = '') {
  return h('button', { class: `tool ${cls}`, title, onclick, type: 'button' }, svgIcon(ICONS[icon], 20), h('span', { class: 'tool-label' }, label));
}

function group(caption: string, ...items: HTMLElement[]) {
  return h('div', { class: 'tool-group', role: 'group', 'aria-label': caption },
    h('div', { class: 'tool-row' }, items),
    h('div', { class: 'tool-caption', 'aria-hidden': 'true' }, caption));
}

export function createToolbar(app: App) {
  const el = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Design tools' });

  // ---- design mode
  const shapeBtn = (shape: ShapeType, icon: IconName, title: string) => tool(icon, SHAPE_LABEL[shape].replace('Spur gear', 'Gear'), title, () => app.addShape(shape));
  const more = tool('plus', 'More', 'More shapes');
  menuButton(more, () => [
    { label: 'Cone', action: () => app.addShape('cone') },
    { label: 'Sphere', action: () => app.addShape('sphere') },
    { label: 'Torus', action: () => app.addShape('torus') },
    'sep',
    { label: 'Extrusion (custom outline)', action: () => app.addShape('extrude') },
    { label: 'Revolve (turned profile)', action: () => app.addShape('revolve') },
  ]);
  const pattern = tool('pattern', 'Pattern', 'Repeat the selected bodies');
  menuButton(pattern, () => [
    { label: 'Linear pattern', hint: 'rows and grids', action: () => app.patternSelected('linear') },
    { label: 'Circular pattern', hint: 'bolt circles', action: () => app.patternSelected('circular') },
    { label: 'Mirror', hint: 'across YZ', action: () => app.patternSelected('mirror') },
  ]);
  const pushPull = tool('pushpull', 'Push/pull', 'Drag a flat face to make a part longer or shorter, or to extrude it (P)', () => {
    app.viewport.setPushPull(!app.viewport.pushPull);
    update();
  });
  const move = tool('move', 'Move', 'Move the selected part (G)', () => setGizmo('translate'));
  const rotate = tool('rotate', 'Rotate', 'Rotate the selected part (R)', () => setGizmo('rotate'));
  const measure = tool('measure', 'Measure', 'Measure between two points (M)', () => app.viewport.setMeasuring(!measuring()));
  const setGizmo = (mode: 'translate' | 'rotate') => {
    app.viewport.setMeasuring(false);
    const was = app.viewport.pushPull;
    app.viewport.setPushPull(false);
    app.viewport.setGizmoMode(app.viewport.gizmoMode === mode && !was ? null : mode);
    update();
  };
  const measuring = () => app.viewport.measuring;
  const routeTitle = 'Route a wire, air tube or hose: click where it starts and where it ends (W)';
  const toggleRoute = () => (app.routing ? app.cancelRoute() : app.startRoute());
  const routeBtns = [tool('route', 'Route', routeTitle, toggleRoute), tool('route', 'Wire up', 'Route the wires from a battery to a motor: click the battery, then the motor (W)', toggleRoute)];
  const combineBtns = {
    union: tool('union', 'Join', 'Join the selected bodies into one', () => app.combineSelected('union')),
    subtract: tool('subtract', 'Cut', 'Cut the other selected bodies away from the first one', () => app.combineSelected('subtract')),
    intersect: tool('intersect', 'Intersect', 'Keep only where the selected bodies overlap', () => app.combineSelected('intersect')),
  };
  const editBtns = {
    duplicate: tool('copy', 'Duplicate', 'Duplicate (Ctrl+D)', () => app.duplicateSelected()),
    ungroup: tool('ungroup', 'Ungroup', 'Split a combined body or pattern back into its parts', () => app.ungroupSelected()),
    del: tool('trash', 'Delete', 'Delete (Del)', () => app.deleteSelected()),
  };
  const design = h('div', { class: 'tool-set' },
    group('Create',
      shapeBtn('box', 'box', 'Box or plate'),
      shapeBtn('cylinder', 'cylinder', 'Cylinder'),
      shapeBtn('tube', 'tube', 'Tube'),
      shapeBtn('hole', 'hole', 'Standard metric hole: select a body first to place it through that body'),
      shapeBtn('slot', 'slot', 'Slot'),
      shapeBtn('gear', 'gear', 'Involute spur gear'),
      more,
      tool('motor', 'Components', 'Motors, bearings, screws, boards and more at their real sizes', () => openLibrary(app)),
      routeBtns[0]),
    group('Combine', combineBtns.union, combineBtns.subtract, combineBtns.intersect, pattern),
    group('Edit', pushPull, move, rotate, editBtns.duplicate, editBtns.ungroup, editBtns.del),
    group('Inspect', measure, tool('fitcheck', 'Check fit', 'Find overlaps between bodies', () => app.checkFit())),
  );

  // ---- simulate mode
  const fixedBtn = tool('fixed', 'Fixed face', 'Pick faces that are bolted, clamped or supported', () => app.setFacePick(app.facePick === 'fixed' ? null : 'fixed'));
  const loadBtn = tool('force', 'Force', 'Pick a face and apply a force to it', () => app.setFacePick(app.facePick === 'load' ? null : 'load'));
  const resBtns = (['coarse', 'medium', 'fine'] as SimResolution[]).map((r) =>
    h('button', { class: 'seg', type: 'button', onclick: () => app.setResolution(r), dataset: { res: r } }, r[0].toUpperCase() + r.slice(1)));
  const runBtn = h('button', { class: 'btn primary run', type: 'button', onclick: () => (app.sim.running ? app.cancelSim() : app.runSimFromUI()) });
  const deformBtn = tool('deform', 'Deformed', 'Show the exaggerated deformed shape', () => app.setDeformed(!app.sim.deformed));
  const sim = h('div', { class: 'tool-set' },
    group('Boundary conditions', fixedBtn, loadBtn),
    group('Mesh', h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Mesh resolution' }, resBtns)),
    group('Solve', runBtn),
    group('Results', deformBtn),
  );

  // ---- run mode
  const playBtn = h('button', { class: 'btn primary run', type: 'button', onclick: () => app.setRunPlaying(!app.run.playing) });
  const restartBtn = tool('restore', 'Restart', 'Put every moving part back where it starts', () => app.viewport.restartRun());
  const run = h('div', { class: 'tool-set' },
    group('Motion', playBtn, restartBtn),
    group('Add', tool('motor', 'Components', 'Motors, servos, fans and batteries', () => openLibrary(app)), routeBtns[1]),
  );

  el.append(design, sim, run);

  function update() {
    const isSim = app.mode === 'simulate';
    const isRun = app.mode === 'run';
    design.hidden = isSim || isRun;
    sim.hidden = !isSim;
    run.hidden = !isRun;
    playBtn.replaceChildren(svgIcon(ICONS[app.run.playing ? 'pause' : 'play'], 16), app.run.playing ? 'Pause' : 'Play');
    playBtn.title = 'Space';
    const sel = app.store.selection;
    for (const b of Object.values(combineBtns)) b.disabled = sel.length < 2;
    pattern.disabled = sel.length === 0;
    editBtns.duplicate.disabled = sel.length === 0;
    editBtns.del.disabled = sel.length === 0;
    const one = sel.length === 1 ? app.store.doc.nodes[sel[0]] : null;
    editBtns.ungroup.disabled = !one || one.kind === 'part';
    const plain = !!app.viewport && !app.viewport.pushPull && !measuring();
    pushPull.setAttribute('aria-pressed', String(!!app.viewport?.pushPull));
    move.setAttribute('aria-pressed', String(plain && app.viewport.gizmoMode === 'translate'));
    rotate.setAttribute('aria-pressed', String(plain && app.viewport.gizmoMode === 'rotate'));
    measure.setAttribute('aria-pressed', String(!!app.viewport && measuring()));
    for (const b of routeBtns) b.setAttribute('aria-pressed', String(!!app.routing));

    const s = app.store.doc.sim;
    const hasBody = !!s?.body;
    fixedBtn.disabled = loadBtn.disabled = !hasBody || !!app.sim.running;
    fixedBtn.setAttribute('aria-pressed', String(app.facePick === 'fixed'));
    loadBtn.setAttribute('aria-pressed', String(app.facePick === 'load'));
    for (const b of resBtns) {
      const on = (s?.resolution ?? 'medium') === b.dataset.res;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(on));
      b.disabled = !!app.sim.running;
    }
    runBtn.replaceChildren(svgIcon(ICONS[app.sim.running ? 'stop' : 'play'], 16), app.sim.running ? 'Stop' : 'Run simulation');
    runBtn.disabled = !app.sim.running && !(hasBody && s!.fixed.length && s!.loads.length);
    runBtn.title = runBtn.disabled ? 'Choose a body, at least one fixed face and one force first' : '';
    deformBtn.disabled = !app.sim.result;
    deformBtn.setAttribute('aria-pressed', String(app.sim.deformed && !!app.sim.result));
  }

  return { el, update };
}
