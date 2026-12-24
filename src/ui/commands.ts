/**
 * Every command in one list, with its key: the keyboard, the toolbox search
 * (S) and the right-click marking menu all work from it. The keys follow the
 * usual CAD ones: L line, R rectangle, C circle, E extrude, Q press pull,
 * F fillet, H hole, J joint, A appearance, I measure, M move, S search.
 */
import type { App } from '../app';
import type { ShapeType } from '../core/types';
import { ICONS } from './icons';
import { openLibrary } from './library';
import { openShapes } from './shapes';
import { openPrint } from './print-dialog';
import { openHelp } from './help';
import { openAppearance } from './appearance';
import { goHome } from './viewcube';
import { toggleSeeThrough } from './navbar';
import { startCombine } from '../tools/combine-tool';
import { toast } from './dom';
import { Vector3 } from 'three';

export type CommandGroup = 'Sketch' | 'Create' | 'Modify' | 'Assemble' | 'Inspect' | 'View' | 'Edit' | 'File';

export interface Command {
  id: string;
  label: string;
  /** The key that runs it, as shown: "L", "Shift+F". */
  key?: string;
  icon: keyof typeof ICONS;
  group: CommandGroup;
  /** What it does, in a few words. */
  hint: string;
  /** Other words people search for it by. */
  also?: string;
  run(): void;
  /** False when it cannot run now (nothing selected, the wrong workspace). */
  enabled?(): boolean;
}

export interface Commands {
  list: Command[];
  get(id: string): Command | undefined;
  /** Runs a command by id and remembers it as the last one. */
  run(id: string): void;
  /** The command a key press runs, if any. */
  forKey(e: KeyboardEvent): Command | undefined;
  last(): Command | undefined;
}

export function createCommands(app: App, more: { openToolbox: () => void }): Commands {
  const design = () => app.mode === 'design';
  const selected = () => design() && app.store.selection.some((id) => app.store.doc.nodes[id]);
  const draw = (shape: 'outline' | 'curve' | 'rect' | 'circle' | 'sheet', mode?: 'spin') => () => app.startTool('draw', { startShape: shape, startMode: mode });
  const gizmo = (mode: 'translate' | 'rotate') => () => {
    app.stopTool();
    app.viewport.setMeasuring(false);
    app.viewport.setPushPull(false);
    app.viewport.setGizmoMode(mode);
    if (!app.store.selection.length) app.setStatus(`Select a part to ${mode === 'translate' ? 'move' : 'rotate'} it with the arrows.`);
    app.emit();
  };
  const pushPull = () => {
    app.stopTool();
    app.viewport.setPushPull(true);
    app.emit();
  };
  const shape = (s: ShapeType, label: string, also = ''): Command => ({
    id: `shape.${s}`, label, icon: s as keyof typeof ICONS, group: 'Create', hint: `Add a ${label.toLowerCase()}`, also, enabled: design,
    run: () => app.addShape(s),
  });
  const look = (name: 'top' | 'front' | 'right' | 'back' | 'left' | 'bottom', label: string): Command => ({
    id: `view.${name}`, label: `Look from the ${label}`, icon: 'views', group: 'View', hint: `A flat 2D view of the ${label}, with a grid; with a part selected, the grid goes on its face`,
    also: '2d orthographic flat plan elevation',
    run: () => app.showGrid(name),
  });
  const style = (s: 'shaded' | 'edges' | 'wireframe', label: string): Command => ({
    id: `display.${s}`, label, icon: 'display', group: 'View', hint: 'Visual style', also: 'visual style display',
    run: () => { app.viewport.setVisualStyle(s); app.emit(); },
  });

  const list: Command[] = [
    // sketch
    { id: 'sketch.line', label: 'Line', key: 'L', icon: 'draw', group: 'Sketch', hint: 'Draw an outline corner by corner, then raise or cut it', also: 'sketch outline polyline polygon', enabled: design, run: draw('outline') },
    { id: 'sketch.rect', label: 'Rectangle', key: 'R', icon: 'profile', group: 'Sketch', hint: 'Draw a rectangle by two corners', also: 'sketch square', enabled: design, run: draw('rect') },
    { id: 'sketch.curve', label: 'Curve', icon: 'draw', group: 'Sketch', hint: 'Draw a smooth curved outline through the points you click', also: 'sketch spline freeform irregular organic blob', enabled: design, run: draw('curve') },
    { id: 'sketch.spin', label: 'Spin a side view', icon: 'revolve', group: 'Sketch', hint: 'Draw half a side view and turn it into a round part, like on a lathe', also: 'revolve lathe turn vase knob chess piece', enabled: design, run: draw('outline', 'spin') },
    { id: 'sketch.circle', label: 'Circle', key: 'C', icon: 'hole', group: 'Sketch', hint: 'Draw a circle: the middle, then the edge', also: 'sketch round', enabled: design, run: draw('circle') },
    { id: 'sketch.sheet', label: 'Bent sheet', icon: 'sheet', group: 'Sketch', hint: 'Draw a line that becomes sheet metal with a round bend at every corner: brackets, clips, channels, covers', also: 'sheet metal bend flange fold bracket l shape radius thickness strip plate', enabled: design, run: draw('sheet') },
    // create
    { id: 'create.extrude', label: 'Extrude', key: 'E', icon: 'extrude', group: 'Create', hint: 'Drag a flat face out to add material, or in to cut', also: 'push pull pad boss', enabled: design, run: pushPull },
    shape('box', 'Box'), shape('cylinder', 'Cylinder'), shape('tube', 'Tube', 'pipe'), shape('sphere', 'Sphere', 'ball'),
    shape('cone', 'Cone'), shape('torus', 'Torus', 'ring donut'), shape('gear', 'Gear', 'spur'),
    { id: 'create.pipe', label: 'Pipe', key: 'P', icon: 'pipe', group: 'Create', hint: 'Draw a pipe or rod along a route of points, with its diameter, wall, ends and corners', also: 'tube hose spline route bend sweep rod handrail cable conduit', enabled: design, run: () => app.startTool('pipe') },
    { id: 'create.shapes', label: 'More shapes…', icon: 'plus', group: 'Create', hint: 'Wedges, polygons, text and more', also: 'gallery primitives', enabled: design, run: () => openShapes(app) },
    { id: 'create.pattern', label: 'Pattern in a row', icon: 'pattern', group: 'Create', hint: 'Repeat the selected parts', also: 'array copy linear', enabled: selected, run: () => app.patternSelected('linear') },
    { id: 'create.circular', label: 'Pattern around', icon: 'pattern', group: 'Create', hint: 'Repeat the selected parts in a circle', also: 'array circular polar', enabled: selected, run: () => app.patternSelected('circular') },
    { id: 'create.mirror', label: 'Mirror', key: 'Shift+M', icon: 'mirror', group: 'Create', hint: 'Make the other half of a part across any flat face: half a cylinder becomes a full one', also: 'symmetry reflect flip half other side copy', enabled: design, run: () => app.startTool('mirror') },
    // modify
    { id: 'modify.presspull', label: 'Press Pull', key: 'Q', icon: 'pushpull', group: 'Modify', hint: 'Drag a face to make a part longer, shorter or wider, or a hole bigger', also: 'push pull offset face diameter hole wall', enabled: design, run: pushPull },
    { id: 'modify.bend', label: 'Bend', key: 'B', icon: 'sheet', group: 'Modify', hint: 'Bend the line being drawn, or the selected pipe or bent sheet, and set the radius and angle of each bend', also: 'fold flange sheet metal pipe rod radius angle curve', enabled: design, run: () => app.startBend() },
    { id: 'modify.fillet', label: 'Fillet', key: 'F', icon: 'fillet', group: 'Modify', hint: 'Round edges, straight or curved', also: 'round edge radius', enabled: design, run: () => app.startTool('edges', { startKind: 'round' }) },
    { id: 'modify.chamfer', label: 'Chamfer', icon: 'fillet', group: 'Modify', hint: 'Bevel edges with a flat cut', also: 'bevel edge', enabled: design, run: () => app.startTool('edges', { startKind: 'chamfer' }) },
    { id: 'modify.hole', label: 'Hole', key: 'H', icon: 'drill', group: 'Modify', hint: 'Drill a clearance, tapped, counterbored or countersunk hole', also: 'drill tapped counterbore countersink screw', enabled: design, run: () => app.startTool('drill') },
    { id: 'modify.join', label: 'Join', icon: 'union', group: 'Modify', hint: 'Make bodies one solid', also: 'combine union merge boolean', enabled: design, run: () => startCombine(app, 'union') },
    { id: 'modify.cut', label: 'Cut', icon: 'subtract', group: 'Modify', hint: 'Cut bodies away from another', also: 'combine subtract boolean', enabled: design, run: () => startCombine(app, 'subtract') },
    { id: 'modify.intersect', label: 'Intersect', icon: 'intersect', group: 'Modify', hint: 'Keep where bodies overlap', also: 'combine common boolean', enabled: design, run: () => startCombine(app, 'intersect') },
    { id: 'modify.move', label: 'Move', key: 'M', icon: 'move', group: 'Modify', hint: 'Move the selected part with arrows (G also works)', also: 'translate drag', enabled: design, run: gizmo('translate') },
    { id: 'modify.rotate', label: 'Rotate', key: 'Shift+R', icon: 'rotate', group: 'Modify', hint: 'Turn the selected part with rings', also: 'turn spin', enabled: design, run: gizmo('rotate') },
    { id: 'modify.appearance', label: 'Appearance', key: 'A', icon: 'palette', group: 'Modify', hint: 'Material and colour of the selected parts', also: 'material colour color paint', enabled: selected, run: () => openAppearance(app) },
    { id: 'modify.drop', label: 'Drop to the ground', icon: 'align', group: 'Modify', hint: 'Put the selected parts down on the grid', enabled: selected, run: () => app.dropSelected() },
    // assemble
    { id: 'assemble.joint', label: 'Joint', key: 'J', icon: 'connect', group: 'Assemble', hint: 'Connect parts: a gear on a shaft, a pin in a hole or slot, a pin through a bar end, gears meshing', also: 'connect mate shaft gear pin slot', enabled: design, run: () => app.startTool('connect') },
    { id: 'assemble.attach', label: 'Attach automatically', key: 'Shift+J', icon: 'attach', group: 'Assemble', hint: 'Attach every pin, gear and shaft that is roughly in place: the selected parts, or all', also: 'auto snap connect fit pin hole slot mate join', enabled: () => app.mode !== 'simulate', run: () => app.attachParts() },
    { id: 'assemble.belt', label: 'Belt', icon: 'belt', group: 'Assemble', hint: 'Wrap a belt round the selected rollers, pulleys or wheels: they turn together, and it carries things in Simulate', also: 'belt pulley roller conveyor drive band loop', enabled: design, run: () => app.beltAround() },
    { id: 'assemble.components', label: 'Insert component…', icon: 'motor', group: 'Assemble', hint: 'Motors, fans, batteries, sensors, screws', also: 'library part motor fan battery', run: () => openLibrary(app) },
    { id: 'assemble.wire', label: 'Route wire', key: 'W', icon: 'route', group: 'Assemble', hint: 'Run a wire, tube or hose between two parts', also: 'cable hose tube', enabled: () => app.mode !== 'simulate', run: () => (app.routing ? app.cancelRoute() : app.startRoute()) },
    // inspect
    { id: 'inspect.measure', label: 'Measure', key: 'I', icon: 'measure', group: 'Inspect', hint: 'Distance between two points', also: 'distance dimension inspect', enabled: design, run: () => { app.stopTool(); app.viewport.setMeasuring(!app.viewport.measuring); app.emit(); } },
    // view
    { id: 'view.home', label: 'Home view', key: 'Home', icon: 'home', group: 'View', hint: 'The view saved as Home', run: () => goHome(app) },
    { id: 'view.fit', label: 'Fit to view', key: 'Shift+F', icon: 'fit', group: 'View', hint: 'Zoom so everything, or the selection, fits', also: 'zoom all extents', run: () => (app.store.selection.length ? app.viewport.fitSelection() : app.viewport.fitAll()) },
    { id: 'view.iso', label: 'Look from an angle', icon: 'views', group: 'View', hint: 'The isometric view', also: 'iso isometric', run: () => { app.hideGrid(); app.viewport.lookFrom(new Vector3(1, -1, 1)); } },
    look('top', 'top'), look('front', 'front'), look('right', 'right'), look('back', 'back'), look('left', 'left'), look('bottom', 'bottom'),
    { id: 'view.ortho', label: 'Orthographic / perspective', icon: 'ortho', group: 'View', hint: 'Switch the camera projection', also: 'parallel projection', run: () => { app.viewport.setProjection(!app.viewport.isOrtho); app.emit(); } },
    style('shaded', 'Shaded'), style('edges', 'Shaded with visible edges'), style('wireframe', 'Wireframe'),
    { id: 'display.seethrough', label: 'See-through', key: 'X', icon: 'seethrough', group: 'View', hint: 'Make every body see-through to look inside it, with its edges still drawn', also: 'transparent x-ray xray ghost inside hidden lines', run: () => toggleSeeThrough(app) },
    { id: 'view.explode', label: 'Explode', key: 'Shift+X', icon: 'explode', group: 'View', hint: 'Spread the parts out to see how they fit together; the design stays as it is', also: 'exploded view apart assembly spread separate zoom parts out', run: () => app.toggleExplode?.() },
    { id: 'view.grid', label: 'Ground grid on or off', icon: 'grid', group: 'View', hint: 'The grid on the ground', run: () => { app.viewport.setGroundGrid(!app.viewport.groundGridVisible); app.emit(); } },
    // edit
    { id: 'edit.undo', label: 'Undo', key: 'Ctrl+Z', icon: 'undo', group: 'Edit', hint: 'Undo the last change', enabled: () => app.store.canUndo, run: () => app.store.undo() },
    { id: 'edit.redo', label: 'Redo', key: 'Ctrl+Shift+Z', icon: 'redo', group: 'Edit', hint: 'Redo', enabled: () => app.store.canRedo, run: () => app.store.redo() },
    { id: 'edit.duplicate', label: 'Duplicate', key: 'Ctrl+D', icon: 'copy', group: 'Edit', hint: 'Copy the selected parts', also: 'copy clone', enabled: selected, run: () => app.duplicateSelected() },
    { id: 'edit.delete', label: 'Delete', key: 'Delete', icon: 'trash', group: 'Edit', hint: 'Delete the selected parts', also: 'remove', enabled: selected, run: () => app.deleteSelected() },
    { id: 'edit.ungroup', label: 'Ungroup', icon: 'ungroup', group: 'Edit', hint: 'Split a joined body or pattern into its parts', also: 'split explode', enabled: selected, run: () => app.ungroupSelected() },
    // file
    { id: 'file.print', label: '3D print…', key: 'Ctrl+P', icon: 'printer3d', group: 'File', hint: 'Slice for your printer: G-code or 3MF', also: 'slice gcode 3mf printer', run: () => openPrint(app) },
    { id: 'file.stl', label: 'Export STL', icon: 'download', group: 'File', hint: 'For printing', also: 'download save', run: () => app.exportAs('stl') },
    { id: 'file.save', label: 'Save to file', key: 'Ctrl+S', icon: 'download', group: 'File', hint: 'Download the design', run: () => app.save() },
    { id: 'help', label: 'Help and keys', key: '?', icon: 'help', group: 'File', hint: 'How Kerf works, and every key', also: 'shortcuts keyboard', run: () => openHelp(app) },
    { id: 'toolbox', label: 'Search commands', key: 'S', icon: 'search', group: 'File', hint: 'Find any command by name', also: 'toolbox find', run: () => more.openToolbox() },
  ];

  const byId = new Map(list.map((c) => [c.id, c]));
  let lastId: string | null = null;
  const keyOf = (e: KeyboardEvent) => {
    const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    return `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.shiftKey && k !== '?' ? 'Shift+' : ''}${k}`;
  };
  return {
    list,
    get: (id) => byId.get(id),
    run(id) {
      const c = byId.get(id);
      if (!c) return;
      if (c.enabled && !c.enabled()) {
        toast(app.mode !== 'design' ? `${c.label} works in the Design workspace.` : `Select a part first, then ${c.label}.`);
        return;
      }
      if (id !== 'toolbox' && !id.startsWith('edit.')) lastId = id;
      c.run();
    },
    forKey(e) {
      const k = keyOf(e);
      return list.find((c) => c.key === k);
    },
    last: () => (lastId ? byId.get(lastId) : undefined),
  };
}
