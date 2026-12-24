import type { App } from '../app';
import type { ShapeType, SimResolution } from '../core/types';
import { SHAPE_LABEL } from '../core/doc';
import { ICONS } from './icons';
import { h, menuButton, svgIcon } from './dom';
import { openLibrary } from './library';
import { openShapes } from './shapes';
import { openPrint } from './print-dialog';
import type { ToolKind } from '../tools/tool';
import { startCombine } from '../tools/combine-tool';
import type { AlignHow } from '../core/features';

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
  const shapes = tool('plus', 'Shapes', 'More shapes: wedges, stars, text, hollow boxes, beams and more', () => openShapes(app));
  const pattern = tool('pattern', 'Pattern', 'Repeat the selected bodies');
  menuButton(pattern, () => [
    { label: 'Linear pattern', hint: 'rows and grids', action: () => app.patternSelected('linear') },
    { label: 'Circular pattern', hint: 'bolt circles', action: () => app.patternSelected('circular') },
    { label: 'Mirror', hint: 'the other half', action: () => app.startTool('mirror') },
  ]);
  const pushPull = tool('pushpull', 'Push/pull', 'Drag a face to make a part longer, shorter, wider or narrower (the inside of a hole too), or to extrude it (Q, or E to extrude)', () => {
    app.viewport.setPushPull(!app.viewport.pushPull);
    update();
  });
  const toolBtns: Record<Exclude<ToolKind, 'combine'>, HTMLButtonElement> = {
    draw: tool('draw', 'Draw', 'Draw an outline, a smooth curve, a rectangle or a circle on the ground or a face, then add it onto the part, raise it, cut it in or spin it round (L line, R rectangle, C circle)', () => app.startTool('draw')),
    pipe: tool('pipe', 'Pipe', 'Draw a pipe or rod along a route: click points on the ground or a face, raise them for 3D, and set the diameter, wall, ends and corners (P)', () => app.startTool('pipe')),
    bend: tool('sheet', 'Bend', 'Bend a line and set the radius of each bend: draws a bent sheet of metal, or changes the bends of the selected pipe or sheet (B)', () => app.startBend()),
    drill: tool('drill', 'Drill', 'Click a face to drill a hole there: for a screw, or any size (H)', () => app.startTool('drill')),
    edges: tool('fillet', 'Round', 'Round or bevel edges: click them one by one, or all at once (F)', () => app.startTool('edges')),
    mirror: tool('mirror', 'Mirror', 'Make the other half of anything: click a flat face and the part is mirrored across it, so half a cylinder becomes a full one (Shift+M)', () => app.startTool('mirror')),
    connect: tool('connect', 'Connect', 'Put a gear on a motor shaft, a pin in a hole or a slot, a pin through the end of a bar, or mesh two gears (J)', () => app.startTool('connect')),
  };
  const attach = tool('attach', 'Attach', 'Attach parts that are roughly in place, all at once: pins into holes and slots, pins through bar ends, gears onto shafts and into mesh. Works on the selected parts, or everything (Shift+J)', () => app.attachParts());
  const belt = tool('belt', 'Belt', 'Wrap a belt round the selected rollers, pulleys or wheels: in Run turning one turns the rest, and in Simulate it carries what sits on it', () => app.beltAround());
  const align = tool('align', 'Align', 'Line the selected bodies up with the first one you selected');
  menuButton(align, () => {
    const many = app.store.selection.filter((id) => app.store.doc.order.includes(id)).length >= 2;
    const a = (label: string, hint: string, moves: Array<{ axis: number; how: AlignHow }>) => ({ label, hint, disabled: !many, action: () => app.alignSelected(moves, label) });
    return [
      a('Centre inside', 'middles in line, from above', [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }]),
      a('Centre on all axes', 'middle on middle', [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'centre' }]),
      a('Stack on top', 'centred, sitting on it', [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'after' }]),
      a('Put beside it', 'to the right, touching', [{ axis: 0, how: 'after' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'min' }]),
      'sep',
      a('Left sides flush', 'X min', [{ axis: 0, how: 'min' }]),
      a('Right sides flush', 'X max', [{ axis: 0, how: 'max' }]),
      a('Fronts flush', 'Y min', [{ axis: 1, how: 'min' }]),
      a('Backs flush', 'Y max', [{ axis: 1, how: 'max' }]),
      a('Bottoms flush', 'Z min', [{ axis: 2, how: 'min' }]),
      a('Tops flush', 'Z max', [{ axis: 2, how: 'max' }]),
      'sep',
      { label: 'Drop to the ground', hint: 'selected bodies', disabled: !app.store.selection.length, action: () => app.dropSelected() },
    ];
  });
  const move = tool('move', 'Move', 'Move the selected part (M or G)', () => setGizmo('translate'));
  const rotate = tool('rotate', 'Rotate', 'Rotate the selected part (Shift+R)', () => setGizmo('rotate'));
  const measure = tool('measure', 'Measure', 'Measure between two points (I)', () => app.viewport.setMeasuring(!measuring()));
  const setGizmo = (mode: 'translate' | 'rotate') => {
    app.viewport.setMeasuring(false);
    const was = app.viewport.pushPull || !!app.tool;
    app.stopTool();
    app.viewport.setPushPull(false);
    app.viewport.setGizmoMode(app.viewport.gizmoMode === mode && !was ? null : mode);
    update();
  };
  const measuring = () => app.viewport.measuring;
  const routeTitle = 'Route a wire, air tube or hose: click where it starts and where it ends (W)';
  const toggleRoute = () => (app.routing ? app.cancelRoute() : app.startRoute());
  const routeBtns = [tool('route', 'Route', routeTitle, toggleRoute), tool('route', 'Wire up', 'Route the wires from a battery to a motor: click the battery, then the motor (W)', toggleRoute)];
  const combineBtns = {
    union: tool('union', 'Join', 'Join bodies into one solid: select two or more, or select one and click the next (J)', () => startCombine(app, 'union')),
    subtract: tool('subtract', 'Cut', 'Cut bodies away from the first one: select them, or select one and click the cutters', () => startCombine(app, 'subtract')),
    intersect: tool('intersect', 'Intersect', 'Keep only where two bodies overlap', () => startCombine(app, 'intersect')),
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
      shapeBtn('gear', 'gear', 'Involute spur gear. With a motor selected it goes on the shaft; with a gear selected it meshes with it'),
      shapes,
      toolBtns.draw,
      toolBtns.pipe,
      toolBtns.bend,
      tool('motor', 'Components', 'Motors, bearings, screws, boards and more at their real sizes', () => openLibrary(app))),
    group('Shape', pushPull, toolBtns.drill, toolBtns.edges),
    group('Combine', combineBtns.union, combineBtns.subtract, combineBtns.intersect, toolBtns.mirror, pattern),
    group('Arrange', move, rotate, align, toolBtns.connect, attach, belt, routeBtns[0]),
    group('Edit', editBtns.duplicate, editBtns.ungroup, editBtns.del),
    group('Inspect', measure, tool('fitcheck', 'Check fit', 'Find overlaps between bodies', () => app.checkFit())),
    group('Make', tool('printer3d', '3D print', 'Lay the parts out for your 3D printer, preview the layers and download the file to print (Ctrl+P)', () => openPrint(app))),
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

  // ---- physics mode
  const physPlay = h('button', { class: 'btn primary run', type: 'button', onclick: () => app.setPhysicsPlaying(!app.physics.playing) });
  const physics = h('div', { class: 'tool-set' },
    group('Motion', physPlay, tool('restore', 'Restart', 'Put every part back where the design has it and start again', () => app.restartPhysics())),
    group('Add', tool('motor', 'Components', 'Motors, batteries, conveyor belts and more', () => openLibrary(app))),
  );

  el.append(design, sim, run, physics);

  function update() {
    const isSim = app.mode === 'simulate';
    const isRun = app.mode === 'run';
    const isPhys = app.mode === 'physics';
    design.hidden = isSim || isRun || isPhys;
    sim.hidden = !isSim;
    run.hidden = !isRun;
    physics.hidden = !isPhys;
    physPlay.replaceChildren(svgIcon(ICONS[app.physics.playing ? 'pause' : 'play'], 16), app.physics.playing ? 'Pause' : 'Play');
    physPlay.title = 'Space';
    playBtn.replaceChildren(svgIcon(ICONS[app.run.playing ? 'pause' : 'play'], 16), app.run.playing ? 'Pause' : 'Play');
    playBtn.title = 'Space';
    const sel = app.store.selection;
    for (const [op, b] of Object.entries(combineBtns)) b.setAttribute('aria-pressed', String(app.tool?.kind === 'combine' && (app.tool as { op?: string }).op === op));
    pattern.disabled = sel.length === 0;
    editBtns.duplicate.disabled = sel.length === 0;
    editBtns.del.disabled = sel.length === 0;
    const one = sel.length === 1 ? app.store.doc.nodes[sel[0]] : null;
    editBtns.ungroup.disabled = !one || one.kind === 'part';
    const plain = !!app.viewport && !app.viewport.pushPull && !measuring() && !app.tool;
    for (const [k, b] of Object.entries(toolBtns)) b.setAttribute('aria-pressed', String(app.tool?.kind === k));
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
    runBtn.replaceChildren(svgIcon(ICONS[app.sim.running ? 'stop' : 'play'], 16), app.sim.running ? 'Stop' : 'Run stress test');
    runBtn.disabled = !app.sim.running && !(hasBody && s!.fixed.length && s!.loads.length);
    runBtn.title = runBtn.disabled ? 'Choose a body, at least one fixed face and one force first' : '';
    deformBtn.disabled = !app.sim.result;
    deformBtn.setAttribute('aria-pressed', String(app.sim.deformed && !!app.sim.result));
  }

  return { el, update };
}
