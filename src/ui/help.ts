import type { App } from '../app';
import { ACCOUNTS } from '../account';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';
import { openStart, quickGuide } from './start';
import { guideButtons } from './guide';

const MOUSE: [string, string][] = [
  ['Orbit', 'Drag with the left mouse button, or one finger'],
  ['Pan', 'Drag with the right mouse button, or two fingers'],
  ['Zoom', 'Scroll, or pinch'],
  ['Select a part', 'Click it in the view or in the Parts list'],
  ['Select several', 'Shift-click'],
  ['Zoom to a part', 'Double-click it'],
  ['Resize or extrude a face', 'Press Q, then drag the face'],
  ['Stop a tool', 'Esc, or Done in the bar at the top'],
];

const KEYS: [string, string][] = [
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z or Ctrl+Y', 'Redo'],
  ['Ctrl+S', 'Save to file'],
  ['Ctrl+O', 'Open a file'],
  ['Ctrl+P', '3D print'],
  ['Ctrl+D', 'Duplicate'],
  ['Delete', 'Delete the selection'],
  ['S', 'Search for any command by name'],
  ['Right-click', 'The marking menu: common commands around the pointer'],
  ['L', 'Line: draw an outline corner by corner'],
  ['R', 'Rectangle'],
  ['C', 'Circle'],
  ['P', 'Pipe: click a route and get a tube or rod along it'],
  ['E', 'Extrude: drag a flat face out to add material, or in to cut'],
  ['Q', 'Press Pull: drag a face to make a part longer or shorter'],
  ['F', 'Fillet: round edges, straight or curved'],
  ['H', 'Hole: click a face to drill one'],
  ['J', 'Joint: connect a gear, pin or shaft to what it goes on'],
  ['Shift+J', 'Attach automatically: put every pin, gear and shaft that is roughly in place where it goes'],
  ['A', 'Appearance: material and colour'],
  ['I', 'Measure between two points'],
  ['M or G', 'Move the selected part'],
  ['Shift+R', 'Rotate the selected part'],
  ['W', 'Route a wire, tube or hose: click where it starts, then where it ends'],
  ['X', 'See-through on or off: look inside the design with every edge still drawn'],
  ['Home', 'Go to the Home view (right-click the view cube to set it)'],
  ['Shift+F', 'Fit the selection, or everything'],
  ['Space', 'Run and Simulate: pause or play the motion'],
  ['↑ ↓ ← →', 'Simulate: drive and steer a machine on wheels'],
  ['R / F while mounting', 'Turn the component 90°, or put it on the far side of the plate'],
  ['Esc', 'Stop routing, push/pull, picking or measuring, then clear the selection'],
  ['?', 'Open this help'],
];

const TIPS: [string, string][] = [
  ['Saving', __ARTIFACT__
    ? 'Kerf saves each design to your Claude account as you work, private to you, so it is there whenever you open Kerf in Claude on any device. File, My designs lists them; a template or file opens as a new design and the one you were on stays in the list.'
    : ACCOUNTS
      ? 'Kerf saves each design to your Kerf account as you work, so it is there when you sign in on another device. File, My designs lists them; a template or file opens as a new design and the one you were on stays in the list. To keep a copy of your own, use File, Save to file.'
      : 'Kerf saves each design in this browser as you work. File, My designs lists them; a template or file opens as a new design and the one you were on stays in the list. To move a design to another computer, use File, Save to file.'],
  ['Cutting', 'Select the body you want to keep first, then shift-click the parts to cut away, and choose Cut. Holes and slots stay editable inside the result.'],
  ['Push/pull', 'Press Q (or E to extrude), then drag a face. The ends of boxes, cylinders, slots, gears and holes change that part\'s size and the opposite face stays put. Round faces work too: drag the inside of a hole to make it wider or narrower, the side of a cylinder, tube, cone or ball to change its diameter, or the round end of a slot to make it longer. Any other flat face grows a new extrusion, or cuts a pocket if you push it in. Cuts that come out through the face move with it: a hole drilled through stays through, and a sliced piece grows in its own shape. Hold Alt to always extrude, Shift for 0.1 mm steps.'],
  ['See-through', 'Press X, or the see-through button under the view, to make every body faint so you can see inside it: holes, bores, pockets and parts behind others. Edges that face you are drawn dark and edges behind a surface are drawn lighter. You can still pick, move and push/pull while it is on. Press X again to go back to solid.'],
  ['Components', `Components in the toolbar adds motors, steppers, servos, bearings, screws, nuts, T-slot extrusion, boards, fans and batteries at their datasheet sizes. With a body selected, the component goes on top of it. Its parts stay editable in the Parts list.${ACCOUNTS ? ' The basics are free; the ones marked Pro come with Kerf Pro.' : ''}`],
  ['Mounting', 'Motors, servos, bearings, fans and boards have Mount on a face. Click a flat face of a plate and Kerf cuts the holes and openings, picks screws long enough for the plate (with washers, nuts or standoffs) and suggests gearboxes and shaft couplings that fit. Change its size later in Properties and it mounts again with the right screws.'],
  ['Manufacturing', 'Kerf checks each body as you model, for the way it will be made: 3D printing for plastics and CNC machining for metals, or injection moulding if you choose it in Properties. It flags walls too thin, holes too deep to drill, inside corners a cutter cannot make, faces a cutter or mould cannot reach, and overhangs that need support. Problems are marked on the part you select; click one in Properties to see why, and use its fix where there is one.'],
  ['Wires and hoses', 'Route (W) lays a cable for you. Click a battery and then a motor to wire them: the red and black wires run side by side, and Run powers that motor from the battery. For an air tube or hydraulic hose, pick it in the bar at the top, then click its two ports. The cable keeps 10 mm from hot motors and 5 mm from anything that turns, never bends tighter than it allows, and gets nylon clips on nearby flat faces. Move a part later and choose Route again in Properties.'],
  ['Cost and carbon', 'The price at the bottom right is an estimate of what one assembly costs to make, and its carbon footprint. Click it for the breakdown: pick a batch size, see what each part costs and why, how long until it can be built, and where the carbon comes from. Change a part\'s material or how it is made and the figures update. These are typical prices, not quotes: Check stock opens Octopart for current stock and prices.'],
  ['Run', 'The Run tab turns your motors, servos and fans. A part touching a motor shaft turns with it, gears that mesh turn each other, and a part centred on a turning axle turns with the axle. A pin that turns freely in a hole near the edge of a gear carries a bar round with it, so cranks, four-bar linkages and pins in slots move as they would for real; if the lengths make the linkage lock up, Run stops the motor and says where it sticks. Batteries that touch form a pack wired in series; pick a pack as a motor\'s power to see how its voltage and the load change the speed and current. Wires laid with Route have to touch both terminals: move the battery or the motor afterwards and it stops until you route the wires again.'],
  ['Simulate', 'The Simulate tab runs your design with real-world physics: parts fall, roll, bounce, spin and knock into each other, each with its material\'s weight, grip and bounce, and rubber, silicone, TPU and foam bend. Set gravity anywhere from 0 (space) to 9.81 m/s² (Earth), or pick Moon or Mars. The grid is the floor: parts land on it, and loose parts drawn below it start standing on it. Click a part to hold it in place, let it rest loose, or start it spinning or launched; touching parts are joined unless you set one loose. Motors, gears, pins and conveyor belts work. Drag a part to pull it about, and Restart to start again.'],
  ['Making things move', 'In Simulate, click a part and choose Make it turn or slide: pick what it turns or slides on and about which line, and it becomes a wheel, a door, a drawer or a piston. Everything else stays fixed to what carries it. Moving parts lists what moves: set what drives it (all the time, back and forth, to a place, or keys you hold down), its speed, how far it goes and whether it steers. Wheels that drive a machine along are worked with the arrow keys or the buttons under the view, and Follow it keeps the machine in sight. A part that has been joined into another body cannot move on it, so keep wheels as parts of their own. The assistant can do all of this: ask for "a car I can drive" or "a crane with a hook that goes up and down", and it builds the joints and test-drives the result. The Car you can drive template is ready to go.'],
  ['Motors, gears and chains', 'A part that turns can be driven by a motor or engine that is only as strong as you say: under Moving parts in Simulate, set Driven by to a motor, then its pull (N·m), its top speed and, if you like, its power. It speeds up as fast as the weight allows, slows under load and stalls when it is too weak. Connect two turning parts links them by gears, a chain or a belt; the ratio comes from their teeth or sizes, and What drives what lets you change it. A low ratio gives a high top speed and slow starts, a high one the opposite, and too much pull spins the wheels. The assistant builds whole drivetrains (gears, chains, belts, differentials for cars, racks and lead screws) and checks them in a test drive: ask for "a go-kart with an engine and a chain". The Go-kart with an engine template shows one. Motors from Components drive wheels too, through gears that mesh.'],
  ['Drilling', 'Drill (H) shows the hole before you click: it snaps to the middle of the face and to whole millimetres, and says how far it is from the middle. Pick a screw size for a clearance, tapped, counterbored or countersunk hole, or Any size for a pin, shaft or cable. It goes right through unless you set a depth, and you can change it later in Properties.'],
  ['Rounding edges', 'Round (F): type the radius in the Radius box (Bevel for a bevel), then click edges. Typing a new radius afterwards changes the edges you just rounded, and every rounded edge\'s radius can be changed later under Edges in Properties. Round highlights the edge under the mouse; click to round it, or use All edges, Top edges or Upright edges for the selected body. Curved edges work too: the rim of a cylinder or tube, the edge of a hole, and rounded corners light up all the way round and are rounded in one click, and where a peg or boss meets a plate the inside corner is filled. Switch to Bevel for a flat chamfer. Rounded edges are listed in Properties, where you can change their size or remove them.'],
  ['Drawing', 'Draw (L, R or C) works on the ground or on any flat face. Type sizes as you draw: just type a number and it goes into the bar, Tab moves to the next box and Enter uses it. A circle takes a diameter, a rectangle a width and depth (type them before the first click to place it with one click), and an outline the length and angle of each side (0° along X, 90° along Y). Drawn rectangles and circles become boxes and cylinders, so their sizes stay editable in Properties. Click points for an outline (Shift keeps lines at 15° steps; click the first point, double-click or press Enter to finish), or drag a rectangle or circle. Curve draws a smooth free-form shape through the points you click; it stays an open line until you click the first point to close it. Then choose what it does: Add on raises it from the face and joins it to that part as one solid (draw again to keep building), New part makes a separate block, Cut in makes a pocket or a hole through, Spin turns it about its left edge into a round part, like a lathe, and Slice cuts the parts it crosses into two separate pieces: draw a line or curve across and press Enter to cut along it (it carries on past its ends), or close a shape, or use a rectangle or circle, to cut out what is inside it.'],
  ['Flat 2D views', 'Click Top, Front, Right or another face of the view cube for a flat view straight at it, with no perspective, and a grid to draw and measure on. With nothing selected the grid covers the view and its stronger lines are numbered in mm from the origin (the blue lines are the axes). With a part selected the grid goes on that face of the part, with squares sized to it and distances from its corner. Drag to pan and scroll to zoom; the view does not turn. Line, Rectangle and Circle (L, R, C) draw on the grid and snap to it. Esc, Home, a corner of the cube or Back to 3D returns to the 3D view.'],
  ['Pipes', 'Pipe (P) makes a tube or a solid rod along a route you click, with no profile to draw. Set the diameter and the wall (0 for a solid rod) in the bar at the top, then click points on the ground or on any face: each point sits on the surface, and ↑ ↓ (or the Height box) raise the next one, so a route can climb and go over things. Shift keeps to 15° steps and Alt turns off the grid. Corners can curve smoothly through every point, be bent to a bend radius like real tube, or be sharp mitred joints; ends can be open, sealed or domed. Press Enter or double-click to finish. The preview turns red where a bend is too tight for the diameter. Change any of it later in Properties, including the route as a list of points.'],
  ['Turned, lofted and swept shapes', 'Shapes, Your own outline has four more: Smooth turned spins a curved side profile round an axis (a vase, a knob, a bottle), Loft blends from one cross-section to another up its height (a square base to a round top), Sweep runs any flat outline along a route (a handrail, a frame, a gasket), and Pipe. Edit their points, sections and routes in Properties.'],
  ['Pictures for the assistant', 'Attach a photo, sketch or drawing with the picture button in the assistant, or paste or drop it there. Then say what to make: the whole thing, or one part of it ("just the lid"). You can attach several pictures of the same object, and more pictures give a closer copy. The assistant looks at the picture closely, lists the object\'s parts, and works out where the camera was: how far the object is turned, how far from above it is seen, and how near it was. From then on it can measure in mm on the picture, take exact outlines off it, straighten a face that is seen at an angle, and look at its model through the same camera. It builds the object part by part, each with its own shape and colour: turned parts from their real profile, bars, pipes and frames along their path, panels from their outline, and soft shapes such as animals, cushions and shoes as one flowing body. Screens, labels and coloured panels follow the surface they are on. Then it lays the design over your picture. The chat shows both side by side, with red where the design is missing something and blue where it has too much. The assistant fixes the shapes and tunes the sizes until the two match closely, or says what still differs. The measuring and tuning run in your browser. Tuning can take up to half a minute. Tips: give one size you know, such as the overall height, or the assistant picks a sensible one and tells you. The best single picture is turned to show the front, one side and a little of the top, on a plain background. One picture cannot show the back or the exact depth, so those are the assistant\'s judgement; a second picture from the side, the back or above settles them. If a model comes out wrong somewhere, say which part and how, or attach a closer picture of it. Printed text and logos are left out unless you ask for them.'],
  ['Joining and cutting', 'Join makes bodies into one solid with no seam. Select two or more and click Join, or select one, click Join, then click each body to add. Bodies a hair apart (up to 0.5 mm) are moved to touch first, and Kerf says so if the bodies do not touch at all. A part picked inside another body joins as that whole body. Cut works the same way: the first body is cut, the ones you click are cut away from it.'],
  ['Centring and stacking', 'Select the body to line up with first, then Shift-click the others and open Align: Centre inside, Stack on top, Put beside it, or make sides flush. Drop to the ground puts parts back on the grid.'],
  ['Connecting', 'Connect (J) shows rings on round features under the mouse. Click a gear, pulley or pin, then a motor shaft, a hole, a slot, the rounded end of a bar or another gear: it lines them up, sizes the hole to grip (or to turn freely), and meshes gears at the right distance. A pin pushed through the end of a solid bar becomes part of the bar if it grips, or gets a hole cut so the bar turns on it. A pin in a slot can slide along it. A selected gear also has Add a meshing gear in Properties.'],
  ['Belts and conveyors', 'Belt (in the Arrange group) wraps a rubber belt round the rollers, pulleys or wheels you select: put them on parallel axles, side by side, then Shift-click them all and choose Belt. Put one roller on a motor shaft. In Run, turning one roller turns the rest the same way, faster or slower by their sizes. In Simulate the belt also carries whatever sits on it at its rollers\' rim speed. For a ready-made conveyor, insert Conveyor belt from Components and put a motor\'s shaft on the end of a roller axle.'],
  ['Attaching automatically', 'Attach (Shift+J, in the Arrange group) does Connect for every pair that is roughly in place: a pin near a hole or slot goes into it, a pin sticking out of a bar end is joined to the bar, and gears close to each other mesh. Select parts to attach only those, or nothing to attach everything. It says what it did, and one Ctrl+Z puts it all back.'],
  ['Attaching parts', 'Move a gear near another gear, or a gear, pulley or pin near a shaft or hole it fits, and an Attach button appears over the view. Nothing moves until you click it: then the gear meshes, or the part goes on the shaft at the end nearer where you left it, against the outside of the part the shaft comes out of, never inside it. Add a Gear with a motor selected and it waits just past the end of the shaft, with the same button; add a Gear with a gear selected and the new one meshes with it. Moving parts never changes the parts round them. Ctrl+Z undoes an attach; Settings turns the button off.'],
  ['3D printing', '3D print, at the right of the toolbar, gets the design ready for your printer. Choose the printer and filament; Kerf turns each part onto its best face, lays the parts out on the bed and says if one is too big. Layers shows what the printer will do layer by layer, with the time, grams of filament and cost. Download G-code to print straight away, or a 3MF to open in Bambu Studio, PrusaSlicer, Orca or Cura. Library parts and screws are left out, since you buy those.'],
  ['Exact positions', 'Every number field takes sums and units: 25.4*2, 1in, 40 + 2*3. Sizes are in millimetres.'],
  ['Patterns', 'Pattern repeats the selection in a row, a grid, a circle (bolt circles) or a mirror image. For scales, bricks, studs, leaves or dimples over a curved surface, ask the assistant: it lays them on the skin, tightly packed.'],
  ['Glass', 'Press A and pick Glass (clear) or Glass (tinted, toughened): you see through it, and any colour you add becomes its tint. A solid part shows through clear glass laid on it, so for a window you can look into, cut the opening first.'],
  ['Stress tests', 'In the Stress test tab, fix the faces that are bolted or resting on something, push on the face that carries the load, and run. Red is the highest stress. A safety factor under 1.5 means the part is close to yielding.'],
  ['Assistant', 'Be specific about sizes, material and loads. Each reply is one undo step, so you can always step back. Besides boxes, holes and joins it can turn a profile, loft between sections, sweep an outline along a path and run pipes along a route, so round and flowing shapes come out smooth.'],
  ...(!ACCOUNTS ? [] : [
    ['Kerf Pro', 'Kerf Pro, $20 a month, adds the design assistant, on Claude Sonnet 5.5 unless you choose Haiku or Opus in Settings (up to $2 of use a day and $15 a month, the month starting on the day you pay: about 40 to 75 replies a month on Sonnet), every component and the designs gallery. Get Pro at the top of Kerf pays for it through Stripe. Kerf Pro in the account menu shows when it renews, and Manage subscription there changes your card, shows invoices or cancels it. Cancelled, it lasts until the end of the month you paid for.'],
    ['Designs gallery', 'Gallery, at the top right, shows designs Kerf Pro members have published. Search them, sort by newest or most thumbs up, and open one to see it larger, give it a thumbs up, open a copy to change, or download the file. To share the design you are working on, choose File, Publish to the gallery: pick the picture, add a title and a description, and choose the name it shows (your email is never shown). Publishing the same design again updates it, and My published designs is where you take one down.'],
  ] as [string, string][]),
  ...(!ACCOUNTS ? [] : [['Your account', 'The round button at the top right shows your account and how much of today\'s assistant allowance is used. Change your password, sign out or delete the account there. Forgot your password? On the Kerf home page choose Sign in, then Forgot your password?: Kerf emails you a link to set a new one, or asks for the recovery code you saved when you signed up.'] as [string, string]]),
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
      h('section', {}, h('h3', {}, 'Guides'), h('p', { class: 'muted small' }, 'Short step-by-step builds. Each step ticks itself off when you do it, and has Show me and Do it for me if you get stuck.'),
        h('div', { class: 'guide-picks' }, guideButtons(app, () => dlg.close()))),
      h('section', {}, h('h3', {}, 'Moving around'), table(MOUSE, 'mouse')),
      h('section', {}, h('h3', {}, 'Keyboard shortcuts'), table(KEYS, 'keys')),
      h('section', {}, h('h3', {}, 'Tips'), h('dl', { class: 'tips' }, TIPS.flatMap(([t, d]) => [h('dt', {}, t), h('dd', {}, d)])))));
  document.body.append(dlg);
  dlg.showModal();
}
