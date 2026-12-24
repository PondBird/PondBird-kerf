/**
 * build_model: a whole model in one call, written as named sizes and parts
 * (see core/program). Sending it again with a size or a part changed rebuilds
 * only what that touches.
 */
import { z } from 'zod';
import { buildProgram, looseBodies } from '../core/program';
import { checkBuild, isMachine, type BuildReport } from '../core/clashes';
import { sayJoint } from '../core/joints';
import type { GeometryEngine } from '../core/kernel';
import { whatWorks } from '../core/powered';
import { sayLink } from '../core/links';
import { bodiesOf } from './picture-tools';
import { gapsInBuild } from './built-gaps';
import { openingsNotCut } from './sides-check';
import { facingSide } from './sides-fit';
import { fail, ok, r, worldBox, type ToolContext, type ToolOutcome } from './toolkit';
import type { Doc, Joint, ModelProgram, PartSpec } from '../core/types';

export const modelSchemas = {
  build_model: z.object({
    model: z.string().describe('A short name for it, such as "chair". The same name again changes that model').optional(),
    vars: z.record(z.string(), z.union([z.number(), z.string()])).describe('Named sizes in mm, e.g. {"W": 420, "seat_h": 450, "leg": 32, "inner": "W - 2*leg"}').optional(),
    parts: z.array(z.record(z.string(), z.unknown())).describe('The parts, each an object as described. When changing a model, only the parts that are new or different').optional(),
    joints: z.array(z.record(z.string(), z.unknown())).describe('How its parts move and what drives them, each an object as described (wheels, propellers, hinges, pistons, arms, motors, gears, chains, differentials). When changing a model, only the joints that are new or different; an empty list takes them all away').optional(),
    remove: z.array(z.string()).describe('Refs of parts or joints to take out of an existing model').optional(),
  }),
};

/** How a part of a model is written: shared by the tool's description and the instructions. */
export const PART_GUIDE = `Any number may be an expression in the named sizes: "W/2 - t", "20*cos(i*45)" (+ - * / ^, sin cos tan atan2 sqrt abs min max round, degrees). All positions are world coordinates (x right, y back, z up, the front at −y), or the group's own inside a group.
- Every part: "ref" (its name for later changes), "shape", then the shape's settings, "at" [x,y,z], "turn" [rx,ry,rz], "color" "#rrggbb", "material", "name".
- box: "size" [x,y,z] centred at "at", or opposite corners "from" and "to"; corner_radius (upright edges), edge_radius, chamfer. Also wedge, pyramid.
- cylinder, tube (outer_diameter, inner_diameter), cone (bottom_diameter, top_diameter), polygon (sides, diameter), slot, star, hole, gear, torus (major_diameter, minor_diameter): "from" and "to" as the two ends of the axis in any direction (a leg, strut or axle), or "at" with "axis" x, y or z and "span" [from, to] along it. sphere: diameter. ellipsoid: "size" [x,y,z].
- extrude: "points" (outline), "holes", "plane" front (points are [x, z]), right ([y, z]) or top ([x, y]), "span" [from, to] through its thickness; edge_radius or chamfer softens its faces' edges, corner_radius its corners.
- revolve: "profile" [[radius, height], ...] from the bottom up at "at", "axis"; smooth; sides for flat sides. A hollow one: draw the wall as a closed outline with "to_axis": false.
- loft: "sections" [{"z": 0, "kind": "rect", "width": 40, "height": 20, "corner_radius": 5}, {"z": 60, "kind": "ellipse", "width": 30, "height": 18, "offset": [4, 0]}] (circle, ellipse, rect, polygon, points), "axis" or "turn", smooth, wall, open_top.
- sheet: metal of one thickness bent to shape (an L, U or Z bracket, clip, channel, cover, guard, flanged tray side): "line" [[x,z], ...] is it seen from its edge, "plane" and "span" [from, to] across its width as for extrude, "thickness", "bend_radius" (the inside of each bend) or "bend_radii" with one for each bend, "side" outside (default: the line is the outside of the first bend, so its sizes are the outside ones), middle or inside.
- pipe: "path" [[x,y,z], ...], diameter, wall, corners smooth, bend or sharp, bend_radius or "bend_radii" (one for each point between the ends), ends. sweep: "path" and "section" {"kind": "rect", ...}. text: text, letter_height, height, plane.
- sculpt, for organic and flowing bodies (animals, figures, handles, cushions, shoes, car bodies, mice): "items" that melt into each other over "blend" mm: {"kind": "ball", "at", "size": [x,y,z]}, {"kind": "limb", "path": [[x,y,z,thickness], ...]} (a tapered, bending arm, leg, tail, neck), box and cylinder {"size", "round", "taper"}, torus {"size": [w,h,thickness]}, {"kind": "outline", "rings": outline as [x,z], "depth", "puff": 0 to 1 (flat sheet to full round body) or "round"}, {"kind": "views", "front": outline [x,z], "side": outline [y,z], "top": outline [x,y]} (a body with those outlines from each side; squareness 0 round to 1 boxy). Each takes "turn", "stretch", "op": "cut" or "keep", its own "blend" (0 for a crisp join), "mirror": "x". "detail" sets the finest size (default 1/90 of the body).
- inlay, for what lies on another part's surface and follows its curve (a screen, grille, coloured band or panel, window, label, stripe, button plate): "on": the ref of that part (listed before it), "outline": "@name" from outline_in_picture, which lands exactly where that picture shows it, or points with "side" front or back ([x, z]), left or right ([y, z]), top or bottom ([x, y]); "raise": how far it stands out in mm.
- surface_pattern, for one detail repeated over another part's surface (scales, studs, bricks, tiles, rivets, spikes, seeds, petals, leaves, feathers, knurling, fur tufts), and inside a part's own "cut" for dimples, holes and grooves: every copy sits on the skin, faces out of it, curves with it and shrinks where the body narrows. "on": ref of that part (left out inside "cut" and "add": the part itself). "detail": a part, or a list of them each with its colour, written about [0, 0, 0] with x across, y up the surface and z out of it; its numbers may use "across" and "along", the room of each copy in mm, so {"shape": "box", "size": ["across-1", "along-1", 3], "at": [0, 0, 1.5]} makes tight bricks. One layout: rows round the body's axis ("axis" z, "at" a point it passes through, or "spine": points through the middle of a bent body) with "rows" and "columns" (they shrink with the body) or "spacing" [across, along] (all one size), "span" [from, to] along the axis, "stagger": true to shift every other row by half (interlocking diamonds reach 0.5*across and 1*along from their middle); a grid as seen from one "side", inside an "outline" if given; "scatter": how many, spread evenly at random; "path" [[x,y,z], ...] with "count" or "spacing"; or "points". Rows may change on the way up: "row_size" [0.5, 1, 1.4], "row_tilt" [20, 50, 80] (degrees leaned up the surface, for leaves, petals and feathers), "colors" ["#b5842a", "#34502b"] in bands; "vary" 0 to 1 for natural unevenness; "bend": false keeps copies flat. The result says how many there are and their room.
- component, for anything you would buy rather than make (engine, motor, clutch, sprocket, shaft or axle, bearing, wheel, tyre, screw, board): {"ref": "engine", "component": "petrol-engine", "options": {"size": "212 cc"}, "at": [x, y, z], "axis": "x"}, with an id and options from the catalogue. "at" is its origin and "axis" the way its shaft or bore points; engines, motors and pillow blocks stay upright. "spin" turns it about that axis, a keyed-shaft may take "from" and "to". Its size, weight, bore and pull are the real ones, so do not draw these from plain shapes.
- bolt_holes, only inside "cut": {"shape": "bolt_holes", "of": "engine", "slot": 24} drills the plate or frame for that component's own bolts (slot: longer holes, so a chain can be tightened; depth). List the component before the part that is drilled.
- belt, for a drive belt, chain or track: "around": the refs of two or more round parts listed before it (sprockets, pulleys, gears, rollers) on parallel axles; "thickness", "width". It wraps round them and drives them together. Round two sprocket components (or a clutch and a sprocket) it is real roller chain of their size: the notes give its links and the exact distance between the shafts, so move one of them to that. gear: module, teeth, thickness, bore_diameter; two mesh when they have the same module and their axes are module*(teeth1+teeth2)/2 apart.
- "material": "glass" (clear, its colour is its tint) or "glass_tinted" (dark, as in car windows) is see-through; so are bottles, lamps, lenses and screens made of it.
- An outline saved by outline_in_picture or trace_image, or drawn with draw_sides, is "@name", or {"trace": "name", "scale": 1, "move": [a, b], "grow": -2} moved, scaled or grown. In extrude, inlay and sweep it brings the openings it has with it (windows, slots, a trigger guard's hole); "holes": [] leaves the part whole. In a loft or revolve, cut them out yourself.
- "cut": [parts] takes shapes away, "add": [parts] joins them on, "keep": [parts] keeps only what lies inside them; each entry is written like a part, in the same coordinates. "round": 2 or {"size": 2, "which": "top"} and "bevel" work on the finished part's edges.
- "mirror": "x" (or ["x","y"]) adds the mirrored copy across x = 0 (or "mirror_at"). "repeat": 6 makes copies with i = 0 to 5 in its expressions, {"i": 4, "j": 3} a grid, {"x": [0, 30, 75]} given values; "as_one": true joins them into one body.
- A group: {"ref": "wheel", "parts": [...], "at": [...], "turn": [...], "repeat", "mirror"} places several parts together, each keeping its colour.
- "weighs": what one copy of the part (or group) really weighs in kg, for Simulate, when it is drawn solid but the real thing is hollow (a car body 900, a drone's shell 0.2).`;

/** How a joint is written: shared by build_model, add_joints and the instructions. */
export const JOINT_GUIDE = `Each joint is an object: "part" (what moves: a ref, or a list that moves together) and one of "turns_on", "slides_on" or "fixed_to" (the ref of what carries it, or "ground"). Everything else in the model is fixed to what carries the moving parts by itself, so trim, lights and seats stay on without being merged into the body.
- turns_on: wheels, propellers, gears, cranks, doors, arms, levers. A round part (or a repeated or mirrored one, each copy getting its own joint) needs nothing more: its axle is its own axis through its own middle. Anything else needs "axis" (x, y, z, -x, -y, -z or a direction) and "at" [x, y, z], a point on its hinge line.
- slides_on: pistons, drawers, lifts, plungers. Needs "axis", the way it goes.
- fixed_to: only for a part that belongs to another than the main body (a lamp on a moving arm), or to hold a stand to the "ground". What touches only a moving part goes with it without being told.
- What drives it: "rpm" (turning) or "mm_s" (sliding), negative the other way, runs it all the time; with "swing": true it goes back and forth over its "range" [from, to] (degrees or mm from where it is drawn); with "to": 40 it goes there and stays; with "keys": ["q", "a"] the user moves it by holding those keys. No drive leaves it free. These say how it should move, but it only moves when the design holds what would really move it: a motor or engine from the catalogue with its shaft on the joint's line, or one linked to it by gears, a chain or a belt, and a battery for a motor. The speed and pull are then that motor's own.
- Wheels: "toward": "-y" (the way the vehicle goes, usually its front) with "rpm" on the driven ones: this rolls them the right way whichever way their axles point, and lets the arrow keys drive. A wheel on a gear motor's shaft needs only "toward". "steer": 30 on the ones that steer, degrees each way, with a servo in the design to turn them (or a steering wheel, where someone sits in it); or, as on the real thing, on their knuckles ("part": "knuckles", "axis": "z", "at" the kingpin, "steer": 26), with the wheels turns_on the knuckles. Speed in mm/s = rpm × π × diameter / 60, so 500 rpm on a 650 mm wheel is 17 m/s; start with 1 to 5 of its own lengths a second.
- "motor": {"torque": 10, "rpm": 4000} instead of "rpm": a real motor or engine. Put it on what its shaft turns (the pinion or sprocket, or the wheel itself for a motor in the hub), which turns_on the motor's body. "torque" is the most it pulls with in N·m, "rpm" its speed with nothing to move, "watts" its power if that is limited (an engine, or an electric motor with a controller). It counts only when that body is drawn and named for what it is ("Engine", "Hub motor"), and an electric one needs a battery in the design. Use it for what the catalogue does not have. What sits on the shaft of an engine or motor component needs none of this: {"part": "clutch", "turns_on": "engine"} gets that engine's own pull. Its speed then depends on the load, the weight and the gearing, as in the real thing, it stalls when it is too weak, and the arrow keys are its throttle when it drives wheels.
- "pedal": "throttle" or "pedal": "brake" makes a lever that turns_on its pivot ("axis" and "at" on the hinge line, "range" [0, 20], from let go to pressed; it tips toward the front) work the machine: the throttle opens the engine or motor as far as it is pressed, the brake grips what "brakes" names (the axle or the wheels; left out, every wheel on the ground) with up to "torque" N·m (a kart 200, a car 3000). The user presses them with the Up and Down arrows or by holding the mouse on them.
- Links are entries of their own, and say how one shaft drives another; each part named must itself turn on something, or be fixed_to something that does. Speeds come from the teeth or sizes, directions from where the parts sit:
  {"gears": ["pinion", "axle_gear"]} meshing gears, any number in a row, also bevel gears, ring gears and plain discs; {"chain": ["sprocket", "axle_sprocket"]} or {"belt": [...]} (a part of shape belt does this by itself); {"differential": "ring_gear", "to": ["rear_wheels"]} shares one shaft between a left and a right wheel (one ref with two copies, or two refs) so the outer one can go faster round a bend; {"rack": ["pinion", "rack"]} where the rack slides_on something; {"screw": ["leadscrew", "nut"], "lead": 5} mm for each turn. "ratio": 9 gives a gearbox or worm drive whose teeth are not drawn: 9 turns of the first for 1 of the second.
- "follows": "minute_hand", "ratio": -0.0833 turns with an earlier joint as if geared. "range" also limits a free joint. "loose": true with "part" leaves it unattached (a load, a ball). "repeat": 6 makes six joints with i = 0 to 5 for a repeated part whose copies need their own "at" or "axis".`;

export const MODEL_DESCRIPTION = `Builds a whole model in one call from named sizes and a list of parts, each its own body with its colour. The best way to make anything with more than two or three parts, and anything copied from a picture: write every part you can see, with the sizes named, so later corrections are one number. Calling it again with the same model name and only the vars, parts (by ref) or remove that differ rebuilds just those and keeps the rest (send a part with only the settings that change; null drops one). Returns each part's ids and box, parts that failed (the rest are still made), cuts that miss, and bodies left floating. For a machine it also lists what stops it being built: "clashes" (parts passing through each other, as drawn or as they move) and "cannot_be_built" (a sprocket on the wrong size of shaft, an engine with nothing to bolt to, a part held by nothing). It is not finished until neither is there.

${PART_GUIDE}

"joints" make a machine of it: which parts move, on what, and what drives them. They work in Simulate, and test_motion tries them out.
${JOINT_GUIDE}

Example: {"model": "stool", "vars": {"H": 450, "R": 160, "t": 30, "splay": 40}, "parts": [{"ref": "seat", "shape": "revolve", "profile": [["R-8", 0], ["R", 8], ["R", "t-8"], ["R-10", "t"], [0, "t-6"]], "at": [0, 0, "H-t"], "color": "#b07a45"}, {"ref": "legs", "shape": "cone", "bottom_diameter": 22, "top_diameter": 32, "from": ["(R-40+splay)*cos(i*90+45)", "(R-40+splay)*sin(i*90+45)", 0], "to": ["(R-40)*cos(i*90+45)", "(R-40)*sin(i*90+45)", "H-t+2"], "repeat": 4, "name": "Leg {i+1}", "color": "#8a5a30"}, {"ref": "ring", "shape": "torus", "major_diameter": "2*(R-40+splay*0.6)", "minor_diameter": 10, "at": [0, 0, "H*0.4"], "color": "#888888"}]}
Example, the drive of a petrol kart from real parts (front toward −y; its frame, floor, seat and steering left out): "vars": {"ex": -60, "ey": 353.5, "ez": 218, "cx": 50, "ay": 600, "az": 147.5}, "parts": [{"ref": "engine", "component": "petrol-engine", "options": {"size": "212 cc"}, "at": ["ex", "ey", "ez"], "axis": "x"}, {"ref": "clutch", "component": "centrifugal-clutch", "at": ["cx", "ey", "ez"], "axis": "-x"}, {"ref": "axle", "component": "keyed-shaft", "options": {"diameter": "1 in", "length": 1016}, "at": [0, "ay", "az"], "axis": "x"}, {"ref": "axle_sprocket", "component": "sprocket", "options": {"chain": "#35", "teeth": 60, "bore": "1 in"}, "at": ["cx", "ay", "az"], "axis": "x"}, {"ref": "chain", "shape": "belt", "around": ["clutch", "axle_sprocket"]}, {"ref": "bearings", "component": "pillow-block", "options": {"bore": "1 in"}, "at": [270, "ay", "az"], "axis": "x", "mirror": "x"}, {"ref": "rear_wheels", "component": "kart-wheel", "options": {"size": "11x7.10-5", "bore": "1 in, keyed"}, "at": [410, "ay", "az"], "axis": "x", "mirror": "x"}, {"ref": "rear_tyres", "component": "kart-tyre", "options": {"size": "11x7.10-5"}, "at": [410, "ay", "az"], "axis": "x", "mirror": "x"}, {"ref": "engine_plate", "shape": "box", "from": ["ex-76", "ey-104", "ez-112"], "to": ["ex+72", "ey+104", "ez-106"], "material": "steel", "cut": [{"shape": "bolt_holes", "of": "engine", "slot": 24}]}], "joints": [{"part": "axle", "turns_on": "frame", "toward": "-y"}, {"part": ["axle_sprocket", "rear_wheels", "rear_tyres"], "fixed_to": "axle"}, {"part": "clutch", "turns_on": "engine"}, {"part": "knuckles", "turns_on": "frame", "axis": "z", "at": ["335*(1-2*i)", -640, 130], "steer": 26, "repeat": 2}, {"part": ["front_wheels", "front_tyres"], "turns_on": "knuckles"}, {"part": "throttle_pedal", "turns_on": "pedal_tube", "axis": "x", "at": [-120, -700, 90], "range": [0, 20], "pedal": "throttle"}, {"part": "brake_pedal", "turns_on": "pedal_tube", "axis": "x", "at": [120, -700, 90], "range": [0, 20], "pedal": "brake", "brakes": "axle"}]`;

/** The numbers given as text in a list, put right: a whole model or its parts may arrive as JSON text. */
function asParts(v: unknown): PartSpec[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new Error('parts must be a list of part objects');
  return v as PartSpec[];
}

/** What stands in the way of building it, as the assistant reads it. */
export function saidCheck(c: BuildReport): Record<string, unknown> {
  const most = 14;
  return {
    ...(c.clashes.length ? { clashes: [...c.clashes.slice(0, most).map((x) => x.text), ...(c.clashes.length > most ? [`and ${c.clashes.length - most} more`] : [])] } : {}),
    ...(c.problems.length ? { cannot_be_built: c.problems } : {}),
    ...(c.clashes.length || c.problems.length ? { not_finished: 'Put these right with build_model before you say that it is done.' } : { build_check: `No part passes through another${c.cut ? ' in what there was time to check' : ''}, and everything fits its shaft.` }),
  };
}

export async function buildModel(ctx: ToolContext, input: Record<string, any>): Promise<ToolOutcome> {
  const { store, engine } = ctx;
  const models = Object.keys(store.doc.models ?? {});
  const name = input.model ?? (input.parts?.some((p: PartSpec) => p.shape || p.parts) ? (models.length ? models[models.length - 1] : 'model') : models[models.length - 1]);
  if (!name) return fail('Could not build', 'The model has no parts yet: give parts.');
  const jointsOnly = input.joints !== undefined && !input.parts?.length;
  if (!store.doc.models?.[name] && !input.parts?.length) return fail('Could not build', `There is no model "${name}" yet${models.length ? ` (there is ${models.join(', ')})` : ''}: give its parts.`);
  const was = !!store.doc.models?.[name];
  // outlines of the sides drawn for it, kept with the design once a part uses them
  const text = JSON.stringify(input.parts ?? []), drawn = Object.entries(ctx.sides?.now?.outlines ?? {}).filter(([k]) => text.includes(`"@${k}"`) || text.includes(`"trace":"${k}"`));
  const rep = store.apply(`${was ? 'Change' : 'Build'} ${name}`, (d: Doc) => {
    if (drawn.length) d.outlines = { ...(d.outlines ?? {}), ...Object.fromEntries(drawn) };
    return buildProgram(d, engine, name, { vars: input.vars, parts: asParts(input.parts), joints: input.joints, remove: input.remove });
  });
  const doc = store.doc;
  const ids = rep.made.flatMap((m) => m.ids).filter((id) => doc.nodes[id]);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const boxes = new Map(ids.map((id) => [id, worldBox(doc, engine, id)]));
  for (const b of boxes.values()) if (b) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b.min[k]); hi[k] = Math.max(hi[k], b.max[k]); }
  const size = Math.max(...hi.map((v, k) => v - lo[k]));
  const warnings = [...rep.warnings];
  if (ids.length > 1 && ids.length <= 400) {
    // what joints hold need not touch: a wheel stands clear of its arch
    const held = new Set((doc.joints ?? []).flatMap((j) => [...j.parts, ...(j.on ? [j.on] : [])]));
    const loose = looseBodies(doc, engine, ids, Math.max(2, 0.02 * size)).filter((l) => !held.has(l.id));
    for (const l of loose.slice(0, 12)) warnings.push(`${doc.nodes[l.id].name} (${l.id}) touches nothing${l.near ? `: ${r(l.gap, 1)} mm from ${doc.nodes[l.near].name}` : ''}.`);
    if (loose.length > 12) warnings.push(`${loose.length - 12} more bodies touch nothing.`);
  }
  // whether a machine could be put together: parts through each other, wrong bores, nothing to bolt to
  const skins = new Set(Object.entries(doc.models?.[name]?.made ?? {}).flatMap(([ref, m]) => (/^(inlay|surface_pattern)$/.test(String(doc.models![name].parts.find((p) => p.ref === ref)?.shape)) ? m.ids : [])));
  const check = isMachine(doc, ids) && ids.length <= 400 ? checkBuild(doc, engine, ids, { skins }) : null;
  // the openings of the drawing it is built from
  const shut = ctx.sides?.now && ids.length ? openingsNotCut(ctx.sides.now.shapes, bodiesOf(ctx)) : [];
  // parts that touch in the drawing and stand apart in the model, and parts in pieces
  const now = ctx.sides?.now, facing = now ? (now.camera && facingSide(now.shapes, now.camera)) ?? (now.shapes.front ? 'front' : null) : null;
  const gaps = now && facing && ids.length ? gapsInBuild(doc, engine, { shapes: now.shapes, side: facing }) : [];
  const box = (id: string) => { const b = boxes.get(id); return b ? { from: b.min.map((v) => r(v, 1)), to: b.max.map((v) => r(v, 1)) } : { error: 'no geometry' }; };
  const parts = rep.made.map((m) => ({
    ref: m.ref, ...(m.ids.length === 1 ? { id: m.ids[0], ...box(m.ids[0]) } : { ids: m.ids.length > 12 ? [...m.ids.slice(0, 11), `and ${m.ids.length - 11} more`] : m.ids, first: m.ids.length ? box(m.ids[0]) : null }),
    ...(was && m.changed ? { rebuilt: true } : {}),
  }));
  const changed = rep.made.filter((m) => m.changed).length;
  if (ids.length) ctx.focus(ids);
  const data = {
    model: name, id: ids[0], size_mm: hi.map((v, k) => r(v - lo[k], 1)), from: lo.map((v) => r(v, 1)), to: hi.map((v) => r(v, 1)),
    bodies: ids.length, parts: was && parts.length > 30 ? parts.filter((p) => 'rebuilt' in p) : parts,
    ...lacking(doc, engine),
    ...(rep.joints.length ? { moves: saidJoints(doc, rep.joints), ...(rep.links.length ? { drives: rep.links.map((l) => `${sayLink(doc, l)} (${l.id})`) } : {}), try_it: 'Run test_motion to see that it really moves.' } : {}),
    ...(rep.notes.length ? { laid_out: rep.notes } : {}), ...(rep.errors.length ? { failed: rep.errors } : {}),
    ...(shut.length ? { openings_missing: shut.slice(0, 12), put_right: 'The drawing the user checked has these openings. Cut them with build_model before you say that it is done.' } : {}),
    ...(gaps.length ? { gaps_to_close: gaps.slice(0, 12), join_them: 'These parts belong together: close every gap with build_model before you say that it is done.' } : {}),
    ...(check ? saidCheck(check) : {}), ...(warnings.length ? { warnings } : {}),
  };
  const moving = rep.joints.filter((j) => j.kind !== 'fixed').length;
  const what = was && jointsOnly && !changed ? `${name}: ${moving} moving joint${moving === 1 ? '' : 's'}` : was ? `Changed ${name}: ${changed} part${changed === 1 ? '' : 's'} rebuilt` : `Built ${name}: ${ids.length} bod${ids.length === 1 ? 'y' : 'ies'}`;
  const wrong = (check ? check.clashes.length + check.problems.length : 0) + shut.length + gaps.length;
  return ok(`${what}${rep.errors.length ? `, ${rep.errors.length} failed` : ''}${wrong ? `, ${wrong} thing${wrong === 1 ? '' : 's'} to put right` : ''}`, data);
}

/** Joints in words, those that say the same told once. */
/** What a design made to move does not move without, for the assistant to put in before it says that it is done. */
export function lacking(doc: Doc, engine: GeometryEngine): { cannot_move_until?: string[] } {
  if (!doc.joints?.some((j) => j.drive || j.steer || j.way)) return {};
  const { lacks } = whatWorks(doc, engine);
  return lacks.length ? { cannot_move_until: lacks.map((l) => l.text) } : {};
}

export function saidJoints(doc: Doc, joints: Joint[]): string[] {
  const lines = new Map<string, string[]>();
  for (const j of joints) {
    const say = sayJoint(doc, j);
    lines.set(say, [...(lines.get(say) ?? []), j.kind === 'fixed' ? (j.parts.length > 3 ? `${j.parts.length} parts` : j.parts.map((p) => doc.nodes[p]?.name ?? p).join(', ')) : `${j.name} (${j.id})`]);
  }
  const all = [...lines].map(([say, who]) => `${who.length > 8 ? `${who.slice(0, 7).join(', ')} and ${who.length - 7} more` : who.join(', ')}: ${say}`);
  return all.length > 40 ? [...all.slice(0, 40), `${all.length - 40} more`] : all;
}

/** The models in a design, short enough to go with every message. */
export function describeModels(doc: Doc): string {
  const kept = Object.entries(doc.outlines ?? {}).map(([k, o]) => {
    const span = (i: number) => r(Math.max(...o.points.map((p) => p[i])) - Math.min(...o.points.map((p) => p[i])), 1);
    return `@${k} (${o.points.length} points, ${span(0)} × ${span(1)} mm${o.holes?.length ? `, ${o.holes.length} openings` : ''})`;
  });
  const outlines = kept.length ? `\nOutlines kept for build_model: ${kept.join(', ')}` : '';
  const list = Object.entries(doc.models ?? {}).filter(([, m]) => Object.values(m.made).some((x) => x.ids.some((id) => doc.nodes[id])));
  const loose = (doc.joints ?? []).filter((j) => !j.from), links = (doc.links ?? []).filter((l) => !l.from);
  const moves = (loose.length ? `\nJoints: ${saidJoints(doc, loose).join('; ')}` : '') + (links.length ? `\nDrives: ${links.map((l) => `${sayLink(doc, l)} (${l.id})`).join('; ')}` : '');
  if (!list.length) return moves + outlines;
  const short = (m: ModelProgram) => ({ vars: m.vars, ...(m.joints ? { joints: m.joints } : {}), parts: m.parts.map((p) => ({ ref: p.ref, ids: (m.made[p.ref as string]?.ids ?? []).slice(0, 4), ...(JSON.stringify(p).length < 260 ? { spec: Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'ref')) } : { shape: p.shape ?? 'group' }) })) });
  const text = JSON.stringify(Object.fromEntries(list.map(([k, m]) => [k, short(m)])));
  return `\nModels made with build_model (change them there by ref or size): ${text.length > 9000 ? JSON.stringify(Object.fromEntries(list.map(([k, m]) => [k, { vars: m.vars, refs: m.parts.map((p) => p.ref), ...(m.joints ? { joints: m.joints } : {}) }]))) : text}${moves}${outlines}`;
}
