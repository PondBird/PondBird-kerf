# Kerf

Parametric 3D design, real-world physics simulation and stress testing for engineers, in the browser, with an AI design assistant that builds, checks and tests parts for you.

**Use it online:** https://kerfcreate.com (home page) or go straight to the app at https://kerfcreate.com/app/ . Until the domain is set up, the site is at https://pondbird.github.io/PondBird-kerf/ , which then sends visitors to the domain.

## Website

The site has two pages: the home page (`index.html`, styles in `src/home/`) and the app (`app/index.html`). Links like `app/?template=shelf-bracket` open the app with a template loaded; the template ids are `motor-mount`, `shelf-bracket`, `gear-drive` and `gear-pair`.

It is published with GitHub Pages. Every push to `main` runs `.github/workflows/deploy.yml`, which tests and builds both pages and puts the result on the `gh-pages` branch. Pages serves that branch (Settings → Pages → Build and deployment → Deploy from a branch → `gh-pages`, folder `/ (root)`).

**Your own domain.** The deploy workflow serves the site at the domain in its `SITE_DOMAIN` setting (`kerfcreate.com`) as soon as that domain's DNS points at GitHub Pages, and GitHub then sends the github.io address there. In the domain's DNS (for a Cloudflare domain: the domain, DNS, Records), add four `A` records for the domain itself (name `@`) with the values `185.199.108.153`, `185.199.109.153`, `185.199.110.153` and `185.199.111.153`, and a `CNAME` record named `www` with the value `pondbird.github.io`, all set to DNS only (grey cloud) rather than proxied. Then run **Deploy website**. Once GitHub has made the certificate (Settings → Pages shows it), tick **Enforce HTTPS** there. The account server must allow the domain too: it is in `ALLOWED_ORIGINS` in `worker/wrangler.toml`. Browsers keep sign-ins and saved keys per address, so people sign in again on the new one; designs saved to accounts come back with the sign-in.

The home page pictures in `src/home/img/` are real screenshots of the app.

## Run it locally

```bash
npm install
npm run dev
```

Open the address Vite prints (usually http://localhost:5173 for the home page, http://localhost:5173/app/ for the app). A production build goes to `dist/` with `npm run build`; it is a static site you can host anywhere.

**Kerf accounts.** The website can require an account (an email and a password) before the app opens: Open Kerf on the home page asks people to sign in or create one, over the home page. Designs are saved to the account and open on any device signed in to it, and a forgotten password can be reset with an emailed link once emails are set up. That needs the small account server in `worker/`, on Cloudflare's free plan; `worker/README.md` has the setup steps. Without it, the app opens for anyone.

**Kerf Pro.** With accounts on, Kerf Pro is a $20 a month subscription, paid through Stripe, that adds three things: the design assistant (up to $2 of use a day and $15 a month per member, on your Anthropic key, through the account server), every component (free accounts have nine basic ones: a small DC motor, ball bearings, screws, nuts, washers, standoffs, a battery, an LED and a push button), and the designs gallery, where members publish designs, open and download other people's and give them a thumbs up. The assistant and the gallery are checked by the server; the component lock is in the app. `worker/README.md` has the Stripe setup. Builds without accounts (local development, the Claude version) have everything unlocked.

Without accounts, to use the assistant on the website, each person connects their own Anthropic API key (or opens Kerf inside Claude, where the assistant uses their Claude account with no key). The assistant panel walks through it: sign in to the Claude Console, add credit if the account is new, create a key, paste it in. Kerf checks the key with Anthropic before saving it. The key is kept in that browser's local storage and sent only to `api.anthropic.com`; change or remove it in **Settings**.

## What it does

**Design**
- Solid modelling on the Manifold kernel: box/plate, cylinder, tube, cone, sphere, torus, slot, standard metric holes (M1.6 to M24, ISO 273 close/normal/loose clearance, tap drill, counterbore, countersink), involute spur gears, custom extrusions and revolves.
- Pipe (`P`): click a route on the ground or over any faces (↑ ↓ raise the next point, so it can climb and cross things) and get a tube or solid rod along it, with no profile sketch. Set the diameter, wall thickness, ends (open, sealed or domed) and corners (a smooth curve through every point, tube bends at a bend radius, or sharp mitred joints) in the bar; the preview turns red where a bend is too tight. The route stays editable in Properties as a list of points, and the manufacturing check gives the tube or rod stock to buy.
- Turned, lofted and swept shapes: Smooth turned spins a curved side profile (a vase, a knob), Loft blends between cross-sections up its height (a square base to a round top, optionally hollow with an open top), and Sweep runs any flat outline along a 3D route.
- More shapes in a picture gallery (Shapes): wedge, pyramid, hexagon and other polygons, star, raised text, L angle, U channel, box section, T and I beams, and hollow boxes, cups, trays and tubes with a wall thickness and an open top.
- Draw (`L`, `R` or `C`): click an outline, or drag a rectangle or circle, on the ground or on any flat face, with grid, axis and 15° snapping. Type exact sizes as you draw (a circle's diameter, a rectangle's width and depth, each side's length and angle); drawn rectangles and circles become boxes and cylinders whose sizes stay editable. Pick what it does with the shape:
  - Add on (the default on a face): it is raised from that face and joined to the part as one solid. Draw again to keep building up an odd shape.
  - New part: it becomes a separate block.
  - Cut in: it becomes a pocket or a hole through.
  - Spin: it is half a side view, turned about its left edge into a round part, like a lathe. Use it for knobs, bottles, wheels and vases.
  - Slice: it cuts the parts it crosses into two separate pieces, straight through. Draw a line or curve across a part and press Enter (or double-click) to cut along it; the line carries on past its ends, so it always cuts right across. Or close the shape, or use a rectangle or circle, to cut out what is inside it (a disc out of a plate). It cuts the selected parts, or the part it is drawn on, or else whatever it crosses. Each piece stays editable.

  Choose Curve to draw a free-form shape: it runs a smooth curve through the points you click. A curve or outline stays an open line while you place its points; it gets an inside only when you click the first point to close it. Straight outlines can have rounded corners.
- Drill (`H`): click a face and the hole is cut there, square to the face: clearance, tapped, counterbored or countersunk holes for M2 to M12 screws, or any diameter. It previews the hole, snaps to the face's middle and to whole millimetres, says how far it is from the middle, and goes right through unless you set a depth.
- Round (`F`): round or bevel any straight edge of any body to the radius you type; typing a new radius changes the edges just rounded, and each one's radius stays editable in Properties. Hover highlights the edge; click it, or round all, the top or the upright edges at once. The rounds are found again when the part changes size, and are listed in Properties to resize or remove.
- Align: centre one part inside another, stack it on top, put it beside, make sides flush, or drop parts to the ground.
- Connect (`J`) and the Attach button: put a gear, pulley or wheel on a motor shaft (its bore is sized to grip the shaft, or to turn freely), a pin into a hole or a slot or through the end of a bar, or mesh two gears of the same module at the right centre distance with a tooth in a gap. A part going on a shaft goes to the end nearer where it was, on the bare part of the shaft, against the outside of the part the shaft comes out of and never inside it; a pin goes through a hole from the side it is on and stops at the bottom of a blind hole. Move a gear or pin close to where it fits, or add a Gear with a motor selected (it waits just past the shaft's end), and an **Attach** button appears: nothing moves until you click it, so moving parts never changes the parts round them. Add a Gear with a gear selected and it meshes; a selected gear also has Add a meshing gear, for any ratio. **Attach automatically** (`Shift+J`) attaches every pin, gear and shaft that is roughly in place, in one undo step. A thin rod lying in a wide tube is never put in it.
- Join, cut and intersect (pick a body, then click the next; parts a hair apart are closed up so the join has no seam); linear, grid, circular and mirror patterns. Everything stays editable in the parts tree.
- Push/pull (`Q`, or `E` to extrude): drag a face to make a part longer or shorter. The ends of boxes, cylinders, tubes, slots, gears, extrusions and holes change that part's size while the opposite face stays put; any other flat face grows a new extrusion, or cuts a pocket when pushed in. Round faces work too: the inside of a hole (a plain hole takes any diameter, one with a counterbore or countersink steps through screw sizes), the side of a cylinder, tube, cone or ball, a gear's bore and the round end of a slot. Cuts that come out through the face move with it, so a hole drilled through stays through, a pocket stays open and a sliced piece grows in its own shape.
- See-through (`X`, or the button under the view): every body turns faint so you can see inside it, with the edges that face you drawn dark and the ones behind drawn lighter.
- A component library with real datasheet sizes: DC motors (130, N20 gear motor, 540, 775), NEMA 17 and 23 steppers, SG90 servo, ball bearings (623 to 6203), socket head screws, nuts and washers (M2 to M8), 2020 T-slot extrusion, Arduino Uno, Raspberry Pi 4, cooling fans, batteries, shaft couplings and standoffs. Each is inserted as editable parts.
- Mount on a face: drop a motor, servo, bearing, fan, board or extrusion onto a plate and Kerf squares it on the face, measures the plate, cuts the clearance holes, shaft openings, servo cut-outs and bearing pockets, and adds stock-length screws with washers, nuts or standoffs (counterbored when the plate is thicker than the screws allow). It warns about holes off the edge and suggests parts that fit: planetary gearheads for steppers, shaft couplings for the shaft size, and gear stages for DC motors. Change a component's size or gearbox and it mounts again with screws to suit; Remove mount puts the plate back as it was.
- Manufacturing checks as you model, for FDM 3D printing, CNC machining or injection moulding (plastics default to printing, metals to machining). Kerf casts rays through each body's mesh to find walls thinner than the process allows (and sections too thick to mould), holes deeper than 10 × their diameter for a drill (3 × for a blind moulded hole), sharp inside corners a round cutter cannot make (it asks for a radius of a third of the pocket's depth), faces a 3-axis mill cannot reach and the setups it needs, undercuts and walls without draft for moulding, overhangs steeper than 45° that need support, and parts bigger than a 256 mm printer. Problems are marked on the model and listed in Properties, and most come with a one-click fix: shrink the cutting tool or move the hole to thicken a wall, round the pocket's corners, shorten a blind hole, turn the part over for printing, or open the mould along another axis.
- Type dimensions as expressions with units: `25.4*2`, `1in`, `40 + 2*3`.
- Wire, tube and hose routing: click a battery and a motor, or two ports, and Kerf lays the cable through the free space with an A* search on a clearance field, keeping 10 mm from hot motors and 5 mm from the space turning parts sweep, hugging surfaces and running beside other cables. The path is filleted and relaxed so it never bends tighter than the cable allows (from 4 mm for 26 AWG wire to 130 mm for 3/8" hydraulic hose), and nylon P-clips go on flat faces at the cable's support spacing. Battery-to-motor wiring lays the red and black wires as a pair with shared clips and powers the motor in Run. Properties shows the length, tightest bend against the limit, resistance or pressure rating, and anything it could not avoid.
- Cost, lead time and carbon as you model, in the status bar and the Cost and carbon panel, for a batch of 1, 10, 100 or 1000. Printed parts are priced by filament and printer time, machined parts by stock, mill time, programming and a setup per side cut, moulded parts by the mould tool and cycle time, and plain rods and plates as saw-cut stock. Components, screws, cables and clips use typical distributor prices with quantity breaks. Carbon is cradle to gate: the material's embodied carbon, electricity to make each part at 0.4 kg CO₂e/kWh, and typical figures for bought parts. Notes point out setups that dominate a small batch and blocks that are mostly machined away. Download the parts list as CSV. These are estimates, not quotes: live stock and lead times need a distributor's API key, which a public web page cannot keep secret, so each bought part links to an Octopart search instead.
- Move and rotate gizmo with snapping, measure tool, check fit for overlaps, mass properties for 20 engineering materials, from steel and aluminium to PLA, TPU, rubber, silicone and EVA foam.
- My designs: every design is kept as you work (each change is saved within half a second, and at once when the tab is hidden or closed). Starting a template or opening a file adds a new design instead of replacing the one on screen. With Kerf accounts on, the website saves them to your Kerf account (a copy stays in the browser, so it works offline) and they open on any device where you sign in; without accounts they live in your browser. In the Claude version they are saved to your Claude account, private to you, and follow you to any device.
- Flat 2D views: click a face of the view cube (or Top, Front, Right) for an orthographic view straight at it that pans and zooms but does not turn, with a grid to draw and measure on. With nothing selected the grid covers the view, numbered in mm from the origin; with a part selected it goes on that face of the part, sized to it (0.5 to 20 mm squares, a stronger labelled line every 5 to 100 mm) and measured from the face's corner. Draw draws on the grid, snapping to its squares and to the face's edges and centre lines. Esc, Home or a corner of the cube returns to 3D.
- 3D printing (Ctrl+P): pick one of ten common printers (Bambu Lab, Prusa, Creality, Anycubic, Voron or a generic 220 mm machine) and a filament, and Kerf turns each part onto the face that needs the least support and grips the bed best, packs the copies onto as many plates as it takes, and says which parts are too big. A small slicer in the browser makes walls, top and bottom skins, infill, supports under anything past 45°, and a skirt or brim, then estimates time, grams and filament cost. Step through the layers in the preview, download G-code (Marlin, Prusa or Klipper) or a 3MF of the laid-out plate for Bambu Studio, PrusaSlicer, Orca or Cura. Warnings cover warping plastics on open printers, overhangs with supports off and tall parts on small footprints.
- Undo and redo, `.kerf` files, and export to STL, 3MF, OBJ and GLB.
- A start screen with templates, a Help panel (press `?`) and step-by-step hints in the status bar.
- Guided first builds for beginners: make a key tag (a shape, its size, a hole, rounded edges and your name), and put a gear on a motor and run it. Each step ticks itself off when you do it, however you do it, with Show me and Do it for me if you are stuck.

**Run**
- Motors, steppers, servos and fans from the library move. Parts touching a motor shaft turn with it, gears that mesh drive each other (with the right ratio and direction), and parts centred on a turning axle turn with it. A pin turning freely in a hole off a gear's axis carries a bar round with it: cranks, four-bar linkages and slider-cranks move with the right geometry (solved each frame), pins slide along slots, and a linkage whose lengths make it lock up stops the motor with a note saying where it sticks.
- Wire motors to batteries: batteries that touch form a series pack. Speed and current follow from the pack voltage, its internal resistance and the load, using a standard DC motor model; steppers turn at the speed you set until the load is too much, servos turn to an angle or sweep, fans spin up with voltage.
- Belts: select two or more rollers, pulleys or wheels on parallel axles and choose Belt (Arrange group) to wrap a rubber belt round them. Turning one roller turns the rest the same way round, each at the belt's speed over its radius, and the Run panel shows the belt speed. A belt that bends round something that cannot turn stops, with a note saying why. A motor whose shaft is on the end of a conveyor component's roller axle drives that conveyor.
- Shows speed, torque, current, voltage at the motor and battery life, and flags stalls, gears that nearly mesh, gears that lock each other, and batteries pushed past their rating. Motion is slowed down automatically so you can follow it.

**Simulate**
- Real-world physics for the whole design, run live in the browser on the Rapier engine. Parts fall, slide, roll, bounce, spin and knock into each other, each with its own material's weight, friction and bounciness, and the mass and inertia of its exact shape.
- Gravity from 0 (space) to 9.81 m/s² (Earth), with Moon and Mars presets, changed live while it runs. The grid is the floor: parts drawn up in the air fall onto it, and loose parts drawn below it start standing on it. You can turn the floor off. Slow motion down to 40× slower.
- Rubber, silicone, TPU and foam parts bend: a long soft part is split into pieces joined by springs as stiff as the material and its section, so a rubber strip droops and a foam pad gives as they would.
- Motors drive what they turn with the same DC motor, stepper and servo models as Run, through real hinges, so a motor reaches its loaded speed and the base it sits on feels the reaction. Meshing gears keep their tooth ratio, pins turn in holes and slide in slots, and touching parts are joined unless set loose.
- Per part: hold it in place, let it rest loose, or start it spinning (a top at 3000 rpm stays up and precesses; one that is not spinning falls over) or launched at a speed. Belts and the conveyor component carry what sits on them at their driving roller's rim speed (or a speed you set when no motor drives them), and keep their rollers turning together. The Belt conveyor template shows two parcels riding off the end.
- Drag any part to pull it about. Restart puts everything back where the design has it.

**Stress test**
- Linear static stress analysis of one body: pick fixed faces, apply forces to faces, run.
- Shows a von Mises stress map, the deformed shape, peak stress, maximum displacement and the safety factor against yield.
- Solved in a Web Worker so the app stays responsive.
- Fusion-style controls: a ViewCube (click a face, edge or corner; drag to orbit; set Home), a navigation bar (orbit, pan, zoom, look at, display style, snaps), a right-click marking menu, S to search every command, and the usual keys: L line, R rectangle, C circle, E extrude, Q press pull, F fillet, H hole, J joint, Shift+J attach, A appearance, I measure, M move.

**Assistant**
- Claude works directly on the model through 37 tools: create and edit parts, turn profiles, loft between cross-sections, sweep outlines and run pipes along routes, drill holes, round edges, line parts up, connect gears to shafts and mesh gears, attach pins to holes, slots and bars, insert and mount library components with their screws, gearboxes and couplings, check that parts can be made and apply the fixes, route wires and hoses, estimate cost and carbon, get the parts ready to 3D print, combine, pattern, measure, check fit, look at the model from any view, run motors and gear trains, and set up and run stress tests.
- It sees what it built (rendered images), checks its work, and explains engineering trade-offs.
- **Copying an object from one or more pictures** works through each picture's own camera. `match_camera` finds it from marked corners (sizes can be unknowns, and a misread corner is found and left out), from an estimate of the angle, or by lining the picture up with the design. With the camera known, `look_at_picture` enlarges a region with rulers or straightens a face seen at an angle, `measure_in_picture` gives places and sizes in mm, `outline_in_picture` takes outlines and turned profiles and keeps them by name, `paint_from_image` takes each part's colour, `compare_with_image` lays the design over the picture (red missing, blue too much, plus what differs inside the outline), and `refine_to_image` tunes named sizes and the camera together. All of it runs in the browser.
- `build_model` makes a whole object in one step from named sizes and a list of parts whose numbers can be expressions (`"W/2 - t"`). Parts can repeat, mirror, group, cut and use the kept outlines. Changing one size rebuilds only the parts that use it and keeps their ids. Two shapes are new: `sculpt`, one smooth body from balls, limbs, boxes, puffed outlines or the outlines seen from the front, side and top, melted together (also in Shapes for hand use); and `inlay`, a thin coloured region that follows the surface of the part it lies on.
- In both versions the assistant sees its own renders and comparisons as it works and goes on until the match is close or stops improving. In the Claude version Kerf sends the drawn pictures back with further calls.
- For flat-sided objects and side views there are quicker tools as well. Attach, paste or drop a photo, sketch or drawing and ask it to make the whole thing or one part of it. It works out the shape, sets the scale from any size you give (or a sensible one it states), builds it, and compares its model with the picture. It measures every time rather than guessing: `trace_image` finds the subject in the picture and traces its outline with its holes, or the side profile of a round object, scaled to millimetres, and redraws it as clean straight lines and arcs, the way it would be drawn by hand: pixel steps, specks and one-pixel spikes go, level and upright edges come out exactly so, sharp corners stay sharp and curves keep their radii. A picture cut out on a "transparent" checkerboard background is recognised, so the squares do not bite into a light subject's edge. A shape-fit check says whether a circle, rectangle, rounded rectangle, slot, ellipse or regular polygon (a cylinder or cone for a profile) really matches, so a simple shape is used only when it does; otherwise the part is built from the trace. For an object with depth seen from the side (a tool, a toy, a vehicle, an appliance), mode `parts` splits the subject into its parts by colour and by shape, and builds each with a depth of its own: parts shaded across their width are turned about their axis, thin struts and rails become rods along their centre line, and the rest are flat outlines given a depth in proportion (the main body's depth can be given). Each part is its own body in its colour from the picture, and a round part or rod that leaves out a bump on one side gets a thin fin of its exact outline, so the side view still matches. A round part with flat sides (an octagonal barrel, a hexagonal bar) is found from the even bands of shade across it and made as an n-sided revolve; the assistant can also set the sides itself, and join parts the colours split apart. Grooves, slots and ribs seen on a part (straight thin dark lines that repeat at even spacing, or run along it) are cut in shallow, front and back, while paint streaks and camouflage are left alone. One-colour objects are also cut where the outline narrows between two inside corners (a grip under a body, a magazine below the grip), preferring cuts along a seam or crease in the shading, and only where both sides are a real piece wider than the cut; a narrow band in shade beside a lit face (a top or side seen at an angle) joins that face, and a level part lit evenly across its middle stays flat instead of being turned. Dark pockets and slots wholly inside a flat part are cut in as recesses front and back, as deep as each is narrow, while only openings the background shows through go right through. A backdrop that shades across the picture, like a studio render's, is fitted as a smooth surface from the picture's edges and then corrected locally, so each pixel is judged against the backdrop next to it and dark parts on the dark side are kept. `carve_with_image` adds a second picture from above or from one end: its outline is scaled to the model by the size they share, pushed straight through and intersected with each body, so parts get their real depth and end-on shape (a body the picture misses is left alone). `fit_to_image` reads depth from a picture taken at an angle: it turns the design until its outline matches the picture's (a coarse search all the way round, then finer steps), then changes each flat part's depth, moving along the valley where turning further and making parts shallower look alike, until the outlines match from that angle too; grooves move with the faces. `trace_image` with `turned` [turn, above] brings a picture taken at an angle back to square on (the squeeze across and the slope along it undone), then takes off each flat part's outline the end and top it shows, by its depth, where it meets the picture's edge (not another part), shortens round parts by the bulge of their round ends, and measures the scale again without them. Given only the turn, it works out how far from above from how much the subject's long edges slope; a trace without `turned` reports that slope and says when the picture looks angled. Each part's shape across is read from its shading too: the lightness across it, taken line by line where it is its usual width and against background on both sides, is cut into bands of even shade (least squares over every way of cutting it into up to five), and a band along an edge is a face at an angle there, a bevel or a rounded edge if it shades off. Flat parts get those edges cut, and a part that looked round but whose shading changes in a few sharp steps between even stretches (a round surface shades off all the way across) becomes a bar with flat faces round it, as deep as it is across: an octagonal handguard is no longer a cylinder. In a picture taken at an angle, the top or side a part shows gives its depth, and an end it shows gives its section directly: every pixel of the end face is moved back by the slant the angle gives it, so its depth at each point across is read off, with the bevels or rounds that make it shallower toward an edge. `inspect_part` shows one part close up with its bands marked and its lightness across drawn beside it, and ranks the shapes that would shade like it (round, a regular octagon or hexagon either way round, a box with its edges cut, a plain box) by how well each fits; `create.sections` then sets any part's shape across by name, by edge cuts in mm, or by points. Extrusions take `edge_cuts`: their outline's edges bevelled or rounded into the two faces by which way they face (up, down, left, right, and a share of each in between), each with its own size and depth, built as layers like the edges below. Flat parts can have the edges of their front and back faces rounded or bevelled (`edge_radius` / `chamfer` on an extrusion, built as layers of the outline drawn in toward each face, so curves and openings keep their shape). `compare_with_image` then checks the design from the best-matching view: it passes at 98% overlap with no real difference left, and otherwise names each difference (a corner rounded in the picture and square in the design, with the radius; a side sticking out by so many mm; a missing opening) and colours them on the picture, red for material only in the picture and blue for material only in the design. The assistant fixes them and compares again; in the Claude version Kerf runs the check itself after the reply and, if it fails, sends Claude the coloured picture for one more round. Tracing and comparing run in the browser, so they cost nothing beyond the reply's steps.
- Each reply is one undo step. Choose Opus 5.5 (the default with your own API key; Kerf Pro uses Sonnet 5.5 unless you choose another), Sonnet 5.5 or Haiku 5.5 and the effort level in Settings.

## How the stress test works, and its limits

The body is meshed on a regular grid of brick elements that spans its bounding box exactly, so plate and beam thicknesses are captured without rounding. The solver uses 8-node hexahedra with incompatible modes (they bend correctly with only a few elements through the thickness) and a matrix-free preconditioned conjugate gradient solve. Tests check it against cantilever beam theory to within a few percent.

Limits to keep in mind:
- Linear elastic, small deflection, static loads only. No contact, plasticity, buckling, fatigue or thermal loads.
- Curved and slanted surfaces are approximated by the grid, so stresses right at holes and fillets are estimates. Peaks at sharp inside corners and at the edges of fixed faces depend on the mesh.
- Only flat faces can be fixed or loaded. To hold a part at its bolt holes, fix the face the bolts clamp against.
- Use it to compare designs and catch weak spots early, not to sign off safety-critical parts.

## Keyboard

| Key | Action |
| --- | --- |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z or Ctrl+Y | Redo |
| Ctrl+S, Ctrl+O | Save to a file, open a file |
| Ctrl+P | 3D print |
| Ctrl+D | Duplicate |
| Delete or Backspace | Delete the selection |
| S | Search for any command by name |
| L, R, C | Draw a line outline, a rectangle or a circle |
| P | Pipe: click a route for a tube or rod (↑ ↓ raise the next point, Enter finishes) |
| E | Extrude: drag a flat face out to add material, or in to cut |
| Q | Press pull: drag a face to make a part longer or shorter (hold Alt to always extrude, Shift for 0.1 mm steps) |
| F | Fillet: round or bevel edges |
| H | Drill a hole where you click |
| J | Connect a gear, pin or shaft to what it goes on |
| Shift+J | Attach every pin, gear and shaft that is roughly in place |
| A | Appearance: material and colour |
| I | Measure between two points |
| M or G | Move the selected part |
| Shift+R | Rotate the selected part |
| W | Route a wire, tube or hose |
| Home | Go to the Home view |
| Shift+F | Fit the selection (or everything) |
| R, F while mounting | Turn the component 90°, or put it on the far side of the plate |
| X | See-through on or off |
| Esc | Cancel a push/pull drag; stop a tool, routing, mounting, picking or measuring; leave the flat 2D view; then clear the selection |
| Space | Pause or play the motion (Run and Simulate tabs) |
| ? | Help |

## Project layout

```
src/core       document model, geometry kernel wrapper, analysis, export, undo store,
               push/pull, component library, mounting and fasteners, manufacturing checks (with a
               ray-casting BVH), mechanism and motor models (Run tab), cable routing,
               cost and carbon estimates
src/physics    Simulate tab (real-world physics): mass properties from meshes, the physics model of a design
               (bodies, hinges, slots, welds, motors, gears, soft parts, belts) and the
               Rapier world that runs it
src/sim        face detection, voxel mesher, FEA solver and worker, result sampling
src/ai         Claude tool definitions, system prompt, conversation loop
src/viewport   three.js viewport: rendering, picking, gizmo, dimensions, results overlay,
               Run mode motion and wires, Simulate mode drawing and dragging
src/ui         toolbar, parts tree, properties, stress test workflow, Run and Simulate panels, assistant, key setup,
               settings, start screen, help
src/home       home page styles and screenshots
src/templates.ts  the starter designs (motor mount, shelf bracket, battery gear drive, gear pair)
tests          geometry, solver and end-to-end simulation tests (npm test)
```

The assistant uses the Claude Messages API from the browser with tools that run locally against the open design. With your own key it talks to Anthropic directly; with Kerf accounts on it goes through the account server (`worker/`), which checks the sign-in and the Kerf Pro plan, applies the daily limits and adds the server's key.

```
worker/        the account server (Cloudflare Worker and D1): accounts, sessions, designs, the capped
               assistant proxy, Kerf Pro billing through Stripe and the designs gallery; deployed by
               .github/workflows/account-server.yml
```
