import type { App } from '../app';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';
import { openStart, quickGuide } from './start';

const MOUSE: [string, string][] = [
  ['Orbit', 'Drag with the left mouse button, or one finger'],
  ['Pan', 'Drag with the right mouse button, or two fingers'],
  ['Zoom', 'Scroll, or pinch'],
  ['Select a part', 'Click it in the view or in the Parts list'],
  ['Select several', 'Shift-click'],
  ['Zoom to a part', 'Double-click it'],
  ['Resize or extrude a face', 'Press P, then drag the face'],
];

const KEYS: [string, string][] = [
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z or Ctrl+Y', 'Redo'],
  ['Ctrl+S', 'Save to file'],
  ['Ctrl+O', 'Open a file'],
  ['Ctrl+D', 'Duplicate'],
  ['Delete', 'Delete the selection'],
  ['G', 'Move the selected part'],
  ['R', 'Rotate the selected part'],
  ['P', 'Push/pull: drag a flat face to resize or extrude it'],
  ['M', 'Measure between two points'],
  ['W', 'Route a wire, tube or hose: click where it starts, then where it ends'],
  ['Space', 'Run mode: pause or play the motion'],
  ['R / F while mounting', 'Turn the component 90°, or put it on the far side of the plate'],
  ['F', 'Fit the selection, or everything'],
  ['Esc', 'Stop routing, push/pull, picking or measuring, then clear the selection'],
  ['?', 'Open this help'],
];

const TIPS: [string, string][] = [
  ['Saving', __ARTIFACT__
    ? 'Kerf saves each design to your Claude account as you work, private to you, so it is there whenever you open Kerf in Claude on any device. File, My designs lists them; a template or file opens as a new design and the one you were on stays in the list.'
    : 'Kerf saves each design in this browser as you work. File, My designs lists them; a template or file opens as a new design and the one you were on stays in the list. To move a design to another computer, use File, Save to file.'],
  ['Cutting', 'Select the body you want to keep first, then shift-click the parts to cut away, and choose Cut. Holes and slots stay editable inside the result.'],
  ['Push/pull', 'Press P, then drag a flat face. The ends of boxes, cylinders, slots, gears and holes change that part\'s size and the opposite face stays put. Any other flat face grows a new extrusion, or cuts a pocket if you push it in. Hold Alt to always extrude, Shift for 0.1 mm steps.'],
  ['Components', 'Components in the toolbar adds motors, steppers, servos, bearings, screws, nuts, T-slot extrusion, boards, fans and batteries at their datasheet sizes. With a body selected, the component goes on top of it. Its parts stay editable in the Parts list.'],
  ['Mounting', 'Motors, servos, bearings, fans and boards have Mount on a face. Click a flat face of a plate and Kerf cuts the holes and openings, picks screws long enough for the plate (with washers, nuts or standoffs) and suggests gearboxes and shaft couplings that fit. Change its size later in Properties and it mounts again with the right screws.'],
  ['Manufacturing', 'Kerf checks each body as you model, for the way it will be made: 3D printing for plastics and CNC machining for metals, or injection moulding if you choose it in Properties. It flags walls too thin, holes too deep to drill, inside corners a cutter cannot make, faces a cutter or mould cannot reach, and overhangs that need support. Problems are marked on the model; click one in Properties to see why, and use its fix where there is one.'],
  ['Wires and hoses', 'Route (W) lays a cable for you. Click a battery and then a motor to wire them: the red and black wires run side by side, and Run powers that motor from the battery. For an air tube or hydraulic hose, pick it in the bar at the top, then click its two ports. The cable keeps 10 mm from hot motors and 5 mm from anything that turns, never bends tighter than it allows, and gets nylon clips on nearby flat faces. Move a part later and choose Route again in Properties.'],
  ['Cost and carbon', 'The price at the bottom right is an estimate of what one assembly costs to make, and its carbon footprint. Click it for the breakdown: pick a batch size, see what each part costs and why, how long until it can be built, and where the carbon comes from. Change a part\'s material or how it is made and the figures update. These are typical prices, not quotes: Check stock opens Octopart for current stock and prices.'],
  ['Run', 'The Run tab turns your motors, servos and fans. A part touching a motor shaft turns with it, gears that mesh turn each other, and a part centred on a turning axle turns with the axle. Batteries that touch form a pack wired in series; pick a pack as a motor\'s power to see how its voltage and the load change the speed and current.'],
  ['Exact positions', 'Every number field takes sums and units: 25.4*2, 1in, 40 + 2*3. Sizes are in millimetres.'],
  ['Patterns', 'Pattern repeats the selection in a row, a grid, a circle (bolt circles) or a mirror image.'],
  ['Stress tests', 'Fix the faces that are bolted or resting on something, push on the face that carries the load, and run. Red is the highest stress. A safety factor under 1.5 means the part is close to yielding.'],
  ['Assistant', 'Be specific about sizes, material and loads. Each reply is one undo step, so you can always step back.'],
];

export function openHelp(app: App) {
  const table = (rows: [string, string][], cls: string) =>
    h('table', { class: `help-table ${cls}` }, h('tbody', {}, rows.map(([a, b]) => h('tr', {}, h('th', { scope: 'row' }, a), h('td', {}, b)))));
  const dlg = h('dialog', { class: 'dialog help', 'aria-labelledby': 'help-title', onclose: () => dlg.remove() },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'help-title' }, 'Help'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, svgIcon(ICONS.close, 16))),
    h('div', { class: 'help-body' },
      h('section', {}, h('h3', {}, 'Getting started'), quickGuide(),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn small', type: 'button', onclick: () => { dlg.close(); openStart(app); } }, svgIcon(ICONS.template, 15), 'Templates and new design'),
          __ARTIFACT__ ? null : h('a', { class: 'btn small', href: '../' }, svgIcon(ICONS.home, 15), 'Kerf home page'))),
      h('section', {}, h('h3', {}, 'Moving around'), table(MOUSE, 'mouse')),
      h('section', {}, h('h3', {}, 'Keyboard shortcuts'), table(KEYS, 'keys')),
      h('section', {}, h('h3', {}, 'Tips'), h('dl', { class: 'tips' }, TIPS.flatMap(([t, d]) => [h('dt', {}, t), h('dd', {}, d)])))));
  document.body.append(dlg);
  dlg.showModal();
}
