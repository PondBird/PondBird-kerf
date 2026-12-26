import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import { routeOf, type GeometryEngine } from '../core/kernel';
import type { Doc, EdgeCut, EdgeCuts, LoftProfile, PartNode, PatternSpec, ShapeParams, ShapeType, Vec2, Vec3 } from '../core/types';
import { SHAPE_TYPES, isGroup } from '../core/types';
import {
  addPart, combine as combineNodes, createPattern, deleteNodes, duplicate, getNode, normalizeParams, ungroup, updateNode, worldTransform, SHAPE_KEYS,
} from '../core/doc';
import { sheetOf } from '../core/bends';
import { cleanOutline, pathLength } from '../core/curves';
import { drawQuad } from './sheet';
import { drawComparison, drawInspect, drawParts, drawTrace, plainPixels } from './picture';
import { banded, erodeAlong, evenRunsAt, farness, reshapePart, splitParts, type Band, type PicturePart, type Side as BandSide } from './parts';
import { compareSilhouettes, cropPixels, depthDirection, findSubject, fitForOverlap, maskBox, quickOverlap, sideProfile, silhouette, simplifyTo, subjectTilt, traceOutline, transpose, turnedView, unturnPixels, viewBasis, type FittedMask, type Mask, type Pixels } from './vision';
import { MODEL_DESCRIPTION, buildModel, describeModels, modelSchemas, saidCheck, saidJoints } from './model-tool';
import { checkBuild, isMachine } from '../core/clashes';
import { sayLink } from '../core/links';
import { MOTION_DESCRIPTIONS, MOTION_TOOLS, motionSchemas } from './motion-tools';
import { CIRCUIT_DESCRIPTIONS, CIRCUIT_TOOLS, circuitSchemas, describeCircuits } from './circuit-tools';
import { SIDES_DESCRIPTION, drawSides, heldBack, sidesSchemas } from './sides-tool';
import { PICTURE_TOOLS, compareThrough, pictureSchemas, regionOf } from './picture-tools';
import { checkBuilds, colorOf } from '../core/program';
import { canDraw, defaultPicture, fail, meshesOf, num, ok, pickPicture, r, subjectNotes, vec2, vec3, withImage, worldBox, type ToolContext, type ToolOutcome } from './toolkit';
import { cleanFitted, fitEdge, fitProfile, fitShapes, type FittedLine, type ProfileFit, type ShapeFit } from './shapefit';
import { profileOutline, type ProfileSpec } from '../core/profile';
import { MATERIALS } from '../core/materials';
import { combineBodies, type CombineResult } from '../core/join';
import { clearance, findInterference, massProperties } from '../core/analysis';
import { HOLE_SIZES } from '../core/holes';
import { getMaterial } from '../core/materials';
import { worldMatrix } from '../core/doc';
import { mirrorBodies, sidePlane, SIDES, type MirrorResult } from '../core/mirror';
import { describeFace, faceBySide, planarFaces, toFaceRef, type Side } from '../sim/faces';
import { COMPONENTS, getComponent, insertComponent } from '../core/components';
import {
  applySuggestion, mountComponent, rebuildComponent, suggestionsFor, unmountComponent, type MountReport, type SuggestionResult,
} from '../core/mount';
import { verdict } from '../sim/run';
import { analyzeMechanism, beltSpeed } from '../core/mechanism';
import { whatWorks } from '../core/powered';
import { saySpeed } from '../core/jointmotion';
import { applyDfmFix, checkBody, makeOf, turnedMake, type DfmReport } from '../core/dfm';
import { topLevelOf } from '../core/doc';
import { CABLES, DEFAULT_CABLE, cableType, describeCable, rerouteCable, routeCable, routeSummary, type RouteReport } from '../core/route';
import { QUANTITIES, estimateCost, formatMoney, stockSearchUrl } from '../core/cost';
import { addMeshingGear, attachAll, autoConnect, buildBelt, drillHole, roundEdges, sliceBodies } from '../core/build';
import { ENVIRONMENTS, environmentInfo } from '../physics/environments';
import { buildPhysicsModel, physicsSettings } from '../physics/model';
import type { EnvironmentId, PhysicsBodySetting } from '../core/types';
import { alignBodies, type AlignHow, type Box as AlignBox } from '../core/features';
import { DEFAULT_PRINT, FILAMENTS, PRINTERS, QUALITIES, type PrintSettings } from '../core/print/printers';
import { defaultItems, preparePrint } from '../core/print/job';
import { printableBodies, type PrintItem } from '../core/print/layout';
import { durationText } from '../core/print/gcode';

export type { ToolContext, ToolOutcome } from './toolkit';

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const ParamsSchema = z.strictObject({
  width: num('sheet: size along Z, along its bends; box, wedge, pyramid: size along X; slot: width (also the end radius × 2); section: outline width').optional(),
  depth: num('box, wedge, pyramid: size along Y; hole: length of the hole along its axis').optional(),
  height: num('box, cylinder, tube, cone, slot, extrude, wedge, pyramid, polygon, star: size along Z; text: how far the letters stand up; section: outline height').optional(),
  corner_radius: num('box: radius of the 4 vertical edges (plate corners); extrude, polygon: rounds every corner of the outline; section: inside corner radius. 0 for sharp').optional(),
  edge_radius: num('box: radius applied to all 12 edges; extrude: rounds the edges round its two flat faces (the front and back of an outline stood up), less than half its height. 0 for sharp').optional(),
  diameter: num('cylinder, sphere; polygon: across the corners; hole: the diameter when size is CUSTOM; pipe: outside diameter').optional(),
  outer_diameter: num('tube; star: across the tips').optional(),
  inner_diameter: num('tube; star: across the notches').optional(),
  bottom_diameter: num('cone: diameter at -Z end (0 for a point)').optional(),
  top_diameter: num('cone: diameter at +Z end (0 for a point)').optional(),
  major_diameter: num('torus: diameter of the ring centreline').optional(),
  minor_diameter: num('torus: diameter of the ring cross-section').optional(),
  length: num('slot: overall end-to-end length along X; section: length along X').optional(),
  size: z.enum(HOLE_SIZES as [string, ...string[]]).describe('hole: metric fastener size, or CUSTOM for a plain hole of any diameter').optional(),
  fit: z.enum(['close', 'normal', 'loose', 'tap']).describe('hole: ISO 273 clearance fit, or tap for a tap-drill hole').optional(),
  head: z.enum(['none', 'counterbore', 'countersink']).describe('hole: recess at the +Z end').optional(),
  module: num('gear: module in mm (pitch diameter = module × teeth)').optional(),
  teeth: z.number().int().describe('gear: number of teeth').optional(),
  thickness: num('gear: face width along Z; section: wall thickness; sheet: how thick the metal is').optional(),
  pressure_angle: num('gear: pressure angle in degrees, usually 20').optional(),
  bore_diameter: num('gear: centre bore, 0 for none').optional(),
  points: z.array(vec2).describe('extrude: [x, y] outline in the part\'s XY plane. revolve: [radius, z] outline, radius ≥ 0. profile_sweep: the [x, y] section seen looking along the route where it starts (x to the right, y up)').optional(),
  holes: z.array(z.array(vec2)).describe('extrude, profile_sweep: inner [x, y] outlines to leave open').optional(),
  angle: num('revolve: sweep in degrees, default 360').optional(),
  smooth: z.boolean().describe('revolve: a smooth curve through the profile points (straight where it meets the axis). loft: a smooth surface through the sections, else straight between them').optional(),
  path: z.array(vec3('')).describe('pipe, profile_sweep: the route as [x, y, z] points relative to the part\'s position (start at [0, 0, 0])').optional(),
  corners: z.enum(['smooth', 'bend', 'sharp']).describe('pipe, profile_sweep: a smooth curve through the route points, straight runs joined by bends of bend_radius, or sharp mitred corners').optional(),
  bend_radius: num('pipe, profile_sweep with corners "bend": radius of each bend on the centre line; sheet: inside radius of each bend').optional(),
  bend_radii: z.array(z.number().min(0)).describe('sheet, and pipe or profile_sweep with corners "bend": a radius for each point between the ends, in order, when they differ').optional(),
  line: z.array(vec2).describe('sheet: the metal seen from its edge, as an open line of [x, y] points in the part\'s XY plane with a bend at each point between the ends').optional(),
  side: z.enum(['left', 'middle', 'right']).describe('sheet: which side of the line its thickness is on, going along it from its start: left makes the line the outside of a bend to the left').optional(),
  ends: z.enum(['open', 'closed', 'round']).describe('pipe: open ends, ends sealed by a disc as thick as the wall, or domed ends').optional(),
  profiles: z.array(z.object({ z: z.number(), points: z.array(vec2) })).describe('loft: sections from the bottom up, each an [x, y] outline at height z in the part\'s frame').optional(),
  sides: z.number().int().describe('polygon: number of sides (6 for a hexagon); star: number of points').optional(),
  text: z.string().describe('text: the words, set in capitals (A-Z, 0-9 and common punctuation)').optional(),
  letter_height: num('text: height of the capital letters').optional(),
  section: z.enum(['angle', 'channel', 'box', 'tee', 'ibeam']).describe('section: L angle, U channel, box (square tube), T or I beam. Its outline is width (Y) × height (Z), run along X for length').optional(),
  chamfer: num('box: bevel on all 12 edges; cylinder: bevel on both end edges; extrude: bevel round its two flat faces. 0 for none').optional(),
  wall: num('box, cylinder, polygon, extrude, loft: make it hollow with walls this thick; pipe: wall thickness. 0 for solid').optional(),
  open_top: z.boolean().describe('with wall > 0: leave the +Z end open, like a tray, cup or enclosure').optional(),
});

const FaceSel = z.object({
  side: z.enum(['+x', '-x', '+y', '-y', '+z', '-z']).describe('World direction the face\'s outward normal points, e.g. -z for a bottom face, +x for the right-hand end'),
  at: num('World coordinate of the face along that axis (z for ±z faces, and so on). Needed when several faces point the same way, e.g. a step or a pocket floor. Omit to take the outermost face.').optional(),
});

const MaterialEnum = z.enum(MATERIALS.map((m) => m.id) as [string, ...string[]]);
const ColorField = z.string().describe('Its colour, "#rrggbb"').optional();

const Section = z.object({
  kind: z.enum(['circle', 'ellipse', 'rect', 'polygon', 'points']).describe('circle (diameter), ellipse (width, height), rect (width, height, corner_radius), polygon (diameter across corners, sides), or points (an [x, y] outline as given)'),
  diameter: num('circle; polygon: across the corners').optional(),
  width: num('ellipse, rect: size along x').optional(),
  height: num('ellipse, rect: size along y').optional(),
  corner_radius: num('rect: rounded corners').optional(),
  sides: z.number().int().describe('polygon: number of sides').optional(),
  points: z.array(vec2).describe('points: the outline, at least 3 [x, y] points, in order round it').optional(),
  offset: z.array(z.number()).length(2).describe('Moves the section\'s centre by [x, y]').optional(),
});
const Route = z.array(vec3('')).min(2).describe('The route as world [x, y, z] points in mm, in order');

export const schemas = {
  get_design: z.object({}),
  create_part: z.object({
    shape: z.enum(SHAPE_TYPES as [string, ...string[]]),
    params: ParamsSchema.describe('Dimensions in mm for this shape. Omitted values use defaults.'),
    name: z.string().describe('Short, descriptive part name, e.g. "Base plate"').optional(),
    position: vec3('World position of the part\'s local origin, in mm. Default [0, 0, 0].').optional(),
    rotation: vec3('Rotation in degrees about X, Y, Z (XYZ Euler order). Default [0, 0, 0].').optional(),
    material: MaterialEnum.describe('Material id').optional(),
    color: ColorField,
  }),
  add_component: z.object({
    component: z.enum(COMPONENTS.map((c) => c.id) as [string, ...string[]]).describe('Component id from the catalogue'),
    options: z.record(z.string(), z.union([z.string(), z.number()])).describe('Option values, e.g. {"length": "40"} or {"size": "M3", "length": "12"}. Omitted options use the defaults.').optional(),
    position: vec3('World position of the component\'s origin (see the catalogue). Default [0, 0, 0].').optional(),
    rotation: vec3('Rotation in degrees about X, Y, Z (XYZ Euler order), about the component\'s origin. Default [0, 0, 0].').optional(),
    name: z.string().optional(),
  }),
  update_part: z.object({
    id: z.string(),
    name: z.string().optional(),
    params: ParamsSchema.describe('Only the parameters to change').optional(),
    position: vec3('New world position (mm)').optional(),
    rotation: vec3('New world rotation (degrees, XYZ)').optional(),
    material: MaterialEnum.optional(),
    color: ColorField,
    visible: z.boolean().optional(),
    operation: z.enum(['union', 'subtract', 'intersect']).describe('Combined bodies only: change the operation').optional(),
    pattern: z.strictObject({
      count: z.number().int().optional(),
      step: vec3('linear: offset between copies').optional(),
      count2: z.number().int().optional(),
      step2: vec3('linear: offset for the second direction').optional(),
      axis: z.enum(['x', 'y', 'z']).optional(),
      angle: z.number().optional(),
      plane: z.enum(['xy', 'yz', 'xz']).optional(),
    }).describe('Patterns only: settings to change').optional(),
  }),
  combine: z.object({
    operation: z.enum(['union', 'subtract', 'intersect']),
    target_id: z.string().describe('Body to keep (for subtract: the body that gets cut)'),
    tool_ids: z.array(z.string()).min(1).describe('Bodies to join, cut away, or intersect with'),
    name: z.string().optional(),
  }),
  create_pattern: z.object({
    type: z.enum(['linear', 'circular', 'mirror']),
    source_ids: z.array(z.string()).min(1),
    count: z.number().int().describe('linear/circular: number of instances including the original').optional(),
    step: vec3('linear: offset between neighbouring instances (mm)').optional(),
    count2: z.number().int().describe('linear: instances in a second direction (grid)').optional(),
    step2: vec3('linear: offset in the second direction (mm)').optional(),
    axis: z.enum(['x', 'y', 'z']).describe('circular: axis direction').optional(),
    angle: num('circular: total sweep in degrees. 360 spaces instances evenly around a full circle').optional(),
    across: z.enum(SIDES).describe('mirror: across this side of the bodies themselves, so a half becomes a whole in one piece: half a cylinder whose flat face is on its left takes "left"').optional(),
    plane: z.enum(['xy', 'yz', 'xz']).describe('mirror: plane to mirror across instead, through origin').optional(),
    normal: vec3('mirror: for a plane at any angle, the direction it faces, through origin').optional(),
    separate: z.boolean().describe('mirror: keep the other half as a body of its own. Otherwise the halves become one body where they meet').optional(),
    origin: vec3('circular: point the axis passes through; mirror: point the plane passes through. Default [0,0,0].').optional(),
    name: z.string().optional(),
  }),
  duplicate_part: z.object({
    id: z.string(),
    offset: vec3('Offset from the original in mm').optional(),
    name: z.string().optional(),
  }),
  delete_parts: z.object({ ids: z.array(z.string()).min(1) }),
  ungroup: z.object({ id: z.string() }),
  get_properties: z.object({
    ids: z.array(z.string()).describe('Parts to analyse. Omit for every top-level body.').optional(),
  }),
  check_fit: z.object({
    ids: z.array(z.string()).describe('Top-level bodies to check against each other. Omit for all.').optional(),
    max_gap: num('Report clearances smaller than this (mm). Default 5.').optional(),
  }),
  capture_view: z.object({
    view: z.enum(['iso', 'top', 'bottom', 'front', 'back', 'left', 'right', 'all']).describe('front looks along +Y, top looks down -Z, right looks along -X; all: front, right, top and iso in one picture'),
    focus_ids: z.array(z.string()).describe('Frame only these bodies. Omit to frame everything.').optional(),
  }),
  select_parts: z.object({ ids: z.array(z.string()).describe('Parts to select and frame for the user. Empty to clear.') }),
  setup_simulation: z.object({
    body_id: z.string().describe('Top-level body to analyse'),
    fixed_faces: z.array(FaceSel).min(1).describe('Flat faces held rigidly: bolted, clamped, welded or resting on a support'),
    loads: z.array(FaceSel.extend({
      force: vec3('Total force on the face in newtons along world X, Y, Z, e.g. [0, 0, -500] pushes down with 500 N (about 51 kg)'),
    })).min(1).describe('Forces, each spread evenly over one flat face'),
    resolution: z.enum(['coarse', 'medium', 'fine']).describe('Mesh density. medium (default) takes a few seconds; fine is slower and resolves thin walls and small features better').optional(),
  }),
  run_simulation: z.object({}),
  mount_component: z.object({
    component: z.enum(COMPONENTS.map((c) => c.id) as [string, ...string[]]).describe('A new component to add and mount. Give this or id.').optional(),
    options: z.record(z.string(), z.union([z.string(), z.number()])).describe('Options for a new component, as for add_component').optional(),
    id: z.string().describe('A component already in the design to mount, or to move to another face. Give this or component.').optional(),
    on: z.string().describe('Top-level body to fasten it to: a plate, panel, bracket or enclosure wall'),
    side: FaceSel.shape.side.describe('Which face of that body, by the world direction its outward normal points. The component goes on that side, square to the face; a motor\'s shaft points through the plate.'),
    at: FaceSel.shape.at,
    point: vec3('Where on that face the component\'s centre goes, world mm (projected onto the face). Omit for the middle of the face.').optional(),
    spin: num('Turn about the face normal in degrees, usually a multiple of 90. Default 0: the component\'s X axis follows world X (world Y on faces that face ±x).').optional(),
  }),
  check_manufacturing: z.object({
    ids: z.array(z.string()).describe('Bodies to check (a part inside a body checks that body). Omit for every body that is not a library component.').optional(),
    process: z.enum(['print', 'cnc', 'fab', 'mould', 'none']).describe('First set how these bodies will be made: print (FDM 3D printing), cnc (CNC machining), fab (cut from tube, bar and sheet, bent, drilled and welded, the default for frames), mould (injection moulding) or none (not checked).').optional(),
    up: z.enum(['+x', '-x', '+y', '-y', '+z', '-z']).describe('Printing: which of the body\'s own directions points up on the printer (the opposite face goes on the bed). Moulding: the direction the mould opens along.').optional(),
    fix: z.array(z.string()).describe('Ids of issues to fix, from an earlier check of this design. Their fixes are applied in order and the bodies checked again.').optional(),
  }),
  change_component: z.object({
    id: z.string().describe('A library component in the design'),
    options: z.record(z.string(), z.union([z.string(), z.number()])).describe('New option values, e.g. {"gearbox": "13.73:1"} or {"size": "6202"}. A mounted component is mounted again with screws to suit.').optional(),
    add: z.string().describe('Id of a suggestion to apply (from mount_component\'s or change_component\'s suggestions): a gearbox, a coupling or a gear stage').optional(),
    remove_mount: z.boolean().describe('Take the mount off: delete its screws, washers and nuts and the holes it cut. The component stays where it is.').optional(),
  }),
  route_cable: z.object({
    from: z.string().describe('Top-level body the cable starts at. With a wire, a battery uses its pack\'s + and − terminals and a motor, fan or servo its own terminals.').optional(),
    to: z.string().describe('Top-level body it ends at').optional(),
    cable: z.enum(CABLES.map((c) => c.id) as [string, ...string[]]).describe(`Cable type. Default ${DEFAULT_CABLE}. ${CABLES.map((c) => `${c.id}: ${describeCable(c)}`).join('; ')}`).optional(),
    from_point: vec3('Where on the from body it leaves, world mm: a port or fitting on a plain part. Omit for a battery or motor terminal, or the side facing the other end.').optional(),
    to_point: vec3('Where on the to body it arrives, world mm').optional(),
    id: z.string().describe('A cable made by route_cable to route again after parts moved, or with another cable type; from and to are then not needed').optional(),
  }),
  estimate_cost: z.object({
    quantity: z.number().int().min(1).max(1_000_000).describe('Batch size: how many assemblies are made together. One-off costs (CNC programming and setups, a mould tool) are shared across the batch and bought parts get quantity price breaks. Default 1.').optional(),
    show: z.boolean().describe('Also open the Cost and carbon panel in the user\'s view, at the nearest of 1, 10, 100 or 1000. Use it when the user asks what the design costs.').optional(),
  }),
  prepare_print: z.object({
    ids: z.array(z.string()).describe('Top-level bodies to print. Default: the plastic bodies, or every body when none is plastic. Library components and screws are never printed.').optional(),
    copies: z.number().int().min(1).max(50).describe('How many of each body. Default 1.').optional(),
    printer: z.enum(PRINTERS.map((p) => p.id) as [string, ...string[]]).describe('The user\'s printer. Default: the last one chosen in Kerf, or a Bambu Lab A1 (256 mm). generic is a 220 mm Marlin printer.').optional(),
    filament: z.enum(FILAMENTS.map((f) => f.id) as [string, ...string[]]).describe('Default: from the bodies\' plastic, or PLA.').optional(),
    quality: z.enum(QUALITIES.map((q) => q.id) as [string, ...string[]]).describe('Layer height: draft 0.28, standard 0.2, fine 0.12 mm').optional(),
    infill: z.number().min(0).max(1).describe('Infill, 0 to 1. Default 0.15; 0.25 to 0.4 for parts that take load, 1 for solid.').optional(),
    walls: z.number().int().min(1).max(6).describe('Wall loops. Default 2; 3 or 4 for strength.').optional(),
    supports: z.enum(['auto', 'none']).optional(),
    adhesion: z.enum(['skirt', 'brim']).describe('brim helps tall or small-footed parts stay down').optional(),
    orient: z.enum(['best', 'as-is']).describe('best (default): Kerf turns each part onto the face that needs the least support and grips the bed best; as-is: print as modelled').optional(),
    show: z.boolean().describe('Open the 3D print window in the user\'s view with these settings, where they can preview layers and download the G-code or 3MF. Default true.').optional(),
  }),
  drill_hole: z.object({
    body: z.string().describe('Top-level body to drill (a part inside a body drills that body)'),
    side: FaceSel.shape.side.describe('Which flat face to drill into, by the world direction its outward normal points'),
    at: FaceSel.shape.at,
    point: vec3('Where on that face, world mm (projected onto the face). Omit for the middle of the face.').optional(),
    size: z.enum(HOLE_SIZES as [string, ...string[]]).describe('A metric screw size (M3 is a clearance hole for an M3 screw), or CUSTOM with diameter for a pin, shaft, cable or bearing hole'),
    diameter: num('CUSTOM holes: the diameter in mm').optional(),
    fit: z.enum(['close', 'normal', 'loose', 'tap']).describe('Screw sizes: clearance fit, or tap for a hole to thread. Default normal.').optional(),
    head: z.enum(['none', 'counterbore', 'countersink']).describe('Screw sizes: a recess for the screw head. Default none.').optional(),
    depth: num('Blind hole depth in mm. Omit to go right through (to where the drill comes out of the part).').optional(),
  }),
  round_edges: z.object({
    id: z.string().describe('Top-level body'),
    which: z.enum(['all', 'top', 'bottom', 'upright', 'outside']).describe('all: every edge, straight or curved; top/bottom: edges around faces that face up/down in the world; upright: vertical edges (a box\'s corners); outside: convex edges only, leaving inside corners sharp'),
    size: num('Round: radius in mm. Bevel: how far it cuts across each face.'),
    kind: z.enum(['round', 'chamfer']).describe('round (default) or chamfer (a flat bevel)').optional(),
    clear: z.boolean().describe('Remove every rounded or bevelled edge from the body first').optional(),
  }),
  connect_parts: z.object({
    mover: z.string().describe('Top-level body to move: a gear, pulley, wheel, pin or anything with a bore or shaft'),
    target: z.string().describe('Top-level body it connects to: a motor (its shaft), a part with a hole, or another gear'),
    fit: z.enum(['grip', 'free', 'keep']).describe('grip (default): size the bore to the shaft so they turn together; free: leave a 0.3 mm gap so it turns or slides on the shaft; keep: change no sizes').optional(),
  }),
  attach_parts: z.object({
    ids: z.array(z.string()).describe('Top-level bodies to attach (and whatever they go with). Leave out to attach everything in the design that is roughly in place.').optional(),
  }),
  add_belt: z.object({
    ids: z.array(z.string()).min(2).describe('Top-level bodies the belt goes round: rollers, pulleys, wheels, gears or a motor (its shaft). Their axles must be parallel, side by side along them, and not touching each other.'),
    name: z.string().optional(),
    width: num('Belt width in mm. Default: as wide as the rollers overlap along their axles.').optional(),
    thickness: num('Belt thickness in mm. Default 2.').optional(),
    material: z.string().describe('Material id. Default rubber.').optional(),
  }),
  slice_parts: z.object({
    plane: z.enum(['xy', 'xz', 'yz']).describe('The view the cut is drawn in; it goes straight through along the third axis. xy: seen from above (points are [x, y], cuts upright); xz: from the front ([x, z]); yz: from the side ([y, z])'),
    points: z.array(z.array(z.number()).length(2)).min(2).describe('The cut line in that view, mm: two points for a straight cut, more for a bent one. An open line is carried straight on past its ends, so it cuts right across'),
    closed: z.boolean().describe('true: the points are a closed outline, and what is inside it is cut out of what is outside (a disc out of a plate). Default false: an open line').optional(),
    ids: z.array(z.string()).describe('Top-level bodies to cut. Leave out to cut every visible body the line crosses').optional(),
  }),
  set_physics: z.object({
    gravity: num('Down along -Z in m/s²: 9.81 Earth, 1.62 Moon, 0 none').optional(),
    floor: z.boolean().describe('The ground grid is a floor parts land on').optional(),
    environment: z.enum(ENVIRONMENTS.map((e) => e.id) as [EnvironmentId]).describe('Where it is: grid (the plain floor, default), water (things float or sink), road (asphalt, kerbs, a speed bump), house (a furnished room with walls), hills (bumpy grass), ice (hardly any grip), moon (no air, 1.62 m/s²), mars (very thin air, 3.71 m/s²). Brings its own gravity unless gravity is given').optional(),
    air: z.boolean().describe('Default true: air slows what moves and lifts wings and propellers').optional(),
    wind_m_s: num('Wind speed, 0 to 40').optional(),
    wind_to: z.enum(['+x', '-x', '+y', '-y']).describe('Which way it blows. Default +x').optional(),
    pretend: z.boolean().describe('true: joints move as they say with no motor, battery or steering behind them. Only when the user asks to see the movement without the parts that would drive it; otherwise put the parts in').optional(),
    bodies: z.array(z.object({
      id: z.string().describe('Top-level body'),
      hold: z.enum(['auto', 'loose', 'fixed']).describe('auto (default): joined to the parts it touches as if glued or bolted; loose: rests on and knocks into parts (parcels on a belt, balls, blocks); fixed: clamped where it is drawn (a frame, a stand, a motor\'s mount)').optional(),
      weighs_kg: num('What it really weighs, kg, when it is drawn solid but would be hollow (0: from its material again)').optional(),
      spin_rpm: num('Spin at the start, rpm (0 removes it)').optional(),
      spin_axis: z.enum(['x', 'y', 'z']).describe('The body\'s own axis to spin about. Default z.').optional(),
      launch_mm_s: num('Speed at the start, mm/s (0 removes it)').optional(),
      launch_dir: z.enum(['+x', '-x', '+y', '-y', '+z', '-z']).describe('World direction of the launch. Default +x.').optional(),
      belt_speed_mm_s: num('Conveyors and belts that no motor drives: surface speed in mm/s, negative runs it back').optional(),
    })).optional(),
    show: z.boolean().describe('Switch the user\'s view to the Simulate tab and play it. Default true.').optional(),
  }),
  align_bodies: z.object({
    reference: z.string().describe('Top-level body to line up with; it does not move'),
    ids: z.array(z.string()).min(1).describe('Top-level bodies to move'),
    x: z.enum(['min', 'centre', 'max', 'after', 'before']).describe('Along X: min/max put those sides flush, centre lines up the middles, after/before puts it just past the reference\'s +X/−X side, touching').optional(),
    y: z.enum(['min', 'centre', 'max', 'after', 'before']).describe('Along Y, the same way').optional(),
    z: z.enum(['min', 'centre', 'max', 'after', 'before']).describe('Along Z: after stacks it on top, before puts it underneath').optional(),
  }),
  add_meshing_gear: z.object({
    gear: z.string().describe('A spur gear body in the design'),
    teeth: z.number().int().min(6).max(300).describe('Teeth on the new gear; same module and face width, so they mesh'),
    side: z.enum(['+x', '-x', '+y', '-y', '+z', '-z']).describe('Which way from the gear to put it. Default: away from the rest of the design.').optional(),
  }),
  run_mechanism: z.object({
    drives: z.array(z.object({
      id: z.string().describe('Body id of a motor, stepper, servo or fan from the component catalogue'),
      power: z.string().describe('"supply" (a bench supply at its rated voltage), "off", or the id of any battery: the pack that battery belongs to powers it').optional(),
      reverse: z.boolean().describe('DC motors: swap the wires so it turns the other way').optional(),
      rpm: num('Steppers: speed in rpm, negative turns the other way').optional(),
      angle: num('Servos: target angle, 0 to 180 degrees').optional(),
      sweep: z.boolean().describe('Servos: swing between 0 and 180 degrees').optional(),
    })).describe('Changes to how motors are powered and driven. Omit to keep the current settings.').optional(),
    loads: z.array(z.object({
      id: z.string().describe('A turning body: something on a motor shaft or a gear it drives'),
      torque_nm: num('Resisting torque on it in N·m, for example the weight it lifts times the radius. 0 removes the load.'),
    })).optional(),
    show: z.boolean().describe('Switch the user\'s view to Run mode to watch it move. Default true.').optional(),
  }),
  trace_image: z.object({
    image: z.number().int().min(1).describe('Which picture in this conversation, counting from 1 (default: the latest)').optional(),
    mode: z.enum(['outline', 'revolve', 'parts']).describe('outline (default): the subject\'s outline as seen, with openings through it, for a flat part (extrude) seen square on. revolve: the [radius, height] side profile of a round object standing upright, for revolve. parts: the subject split into the parts it is made of (by colour, and where it narrows), each measured and named round, flat or bar, for an object with depth seen from the side (a tool, a gun, a toy, a vehicle, an appliance)').optional(),
    region: z.array(z.number()).length(4).describe('Look only inside this part of the picture: [left, top, right, bottom] as fractions 0–1 of its width and height, e.g. [0.5, 0, 1, 1] for the right half. Use it when the picture shows several things or a busy background').optional(),
    background: z.enum(['auto', 'light', 'dark']).describe('auto (default): whatever colour is round the picture\'s edge is background. light: a dark subject on a light background. dark: a light subject on a dark background').optional(),
    width_mm: num('Scale so the subject is this wide (outline), or this largest diameter (revolve)').optional(),
    height_mm: num('Scale so the subject is this tall. Default 100 when neither is given').optional(),
    holes: z.boolean().describe('outline: trace openings through the subject too (default true)').optional(),
    detail: z.enum(['low', 'medium', 'high']).describe('How closely to follow the edge: low gives fewer points, high follows small features (default medium)').optional(),
    axis: z.enum(['vertical', 'horizontal']).describe('revolve: the object\'s axis in the picture (default vertical, standing up)').optional(),
    sides: z.number().int().min(0).max(64).describe('revolve: flat sides round it instead of round, e.g. 6 for a hexagonal bar or 8 for an octagonal barrel (bands of even shading with sharp lines between them show flat sides). A flat faces the viewer').optional(),
    join: z.array(z.array(z.number().int().min(1)).min(2)).describe('parts: join parts by number into one before measuring and building, e.g. [[2, 6, 8]] when the split cut one thing into pieces (the faces of an octagonal barrel, split by their shading). The joined part keeps the first number; the others keep theirs').optional(),
    by_shape: z.boolean().describe('parts: also tell apart pieces of one colour by their shape (default true): cut where the outline narrows between inside corners (a grip under a body, a magazine in a grip), likelier along a seam or crease in the shading; faces of one piece in light and shade stay one part. false splits by colour only').optional(),
    turned: z.array(z.number()).min(1).max(2).describe('When the picture is not square on but taken at an angle: [degrees turned round from square on, degrees seen from above]: positive turn shows the right-hand end, negative the left-hand end; e.g. [-35, 15] when the object is turned to show its left end and a little of its top. With [turn] alone, how far from above is worked out from how much its long edges slope (tilt_deg, which a trace without turned reports). The picture is brought back to square on (the squeeze and the slope undone), and each flat part loses the end and top it shows at that angle, by its depth, so set depth and depths as for a square-on picture. Follow with fit_to_image with the same turn to check the angle and the depths').optional(),
    create: z.object({
      thickness: num('outline: how thick to make the part (its extrude height)').optional(),
      depth: num('parts: how deep the main flat part is, front to back. Default: about a third of its height. Other flat parts are made no deeper, in proportion to their size').optional(),
      depths: z.record(z.string(), z.number()).describe('parts: depths in mm for particular parts by number, e.g. {"3": 25}').optional(),
      grooves: z.boolean().describe('parts: cut the grooves, slots and ribs seen on the parts into them, shallow, front and back (default true)').optional(),
      recesses: z.boolean().describe('parts: cut the pockets and slots seen on flat parts (dark patches inside them that the background does not show through) into their front and back faces, as deep as each is narrow (default true)').optional(),
      round_edges: z.record(z.string(), z.number()).describe('parts: round the edges of flat parts\' front and back faces, radius in mm by part number, e.g. {"1": 3, "5": 1.5}, or {"all": 2} for every flat part. Made things are rarely sharp-edged: moulded plastic about 1–3 mm, machined metal about 0.5–1 mm').optional(),
      bevel_edges: z.record(z.string(), z.number()).describe('parts: bevel (chamfer) the edges of flat parts\' front and back faces instead, in mm by part number, or "all"').optional(),
      sides: z.record(z.string(), z.number()).describe('parts: flat sides round a round part by number, e.g. {"2": 8} for an octagonal barrel or {"2": 6} for a hexagonal one, {"2": 0} to make it plain round. Found from the shading when not given.').optional(),
      sections: z.record(z.string(), z.unknown()).describe('parts: the shape across a part by number, when the shading did not find it or found it wrong (check with inspect_part): "octagon" or "hexagon" (regular, a flat facing the viewer, as deep as it is across unless depths says otherwise), "round", "box" (square edges); or the cuts along its long edges in mm, e.g. {"up": {"kind": "bevel", "size": 6, "depth": 4}, "down": {"kind": "round", "size": 3}, "depth": 30} (up and down for a part lying along the picture, left and right for one standing up; a bare number is a 45° bevel that size); or its outline across as points, {"points": [[depth, up], ...]} in mm from its centre line (front to back, then up or across), e.g. a rail that narrows on top. E.g. {"2": "octagon", "5": {"up": 8, "down": 2}}').optional(),
      sections_from_shading: z.boolean().describe('parts: cut flat parts\' long edges as the bands of shade along them show (a bevel, a rounded edge, the angled corners of a box), and make bars with flat faces round them as deep as they are across (default true). false: square edges unless asked').optional(),
      as: z.enum(['auto', 'outline']).describe('auto (default): when shape_fit finds a simple shape that matches (a circle, rectangle, regular polygon; a cylinder or cone for revolve), make that exact shape; otherwise the traced outline. outline: always the traced outline or profile').optional(),
      smooth: z.boolean().describe('revolve: a curve through the profile points (default false: the traced profile already follows its curves, and keeps sharp steps sharp)').optional(),
      position: vec3('World position of the new part (outline: its centre; revolve: the bottom of its axis; parts: where the picture\'s centre goes, default so it stands on the grid)').optional(),
      rotation: vec3('Rotation in degrees, e.g. [90, 0, 0] to stand a traced outline up facing the front').optional(),
      name: z.string().optional(),
      material: MaterialEnum.optional(),
    }).describe('Make the part straight away from the trace (an extrude for outline, a revolve for revolve), without copying the points back').optional(),
    save_as: z.string().describe('outline, revolve: keep it under this name, for build_model to use as "@name"').optional(),
    show: z.boolean().describe('Also return the picture with the trace drawn on it, to check it found the right edge (default false)').optional(),
  }),
  compare_with_image: z.object({
    image: z.number().int().min(1).describe('Which picture in this conversation, counting from 1 (default: the latest)').optional(),
    view: z.enum(['auto', 'front', 'back', 'left', 'right', 'top', 'bottom', 'iso']).describe('The view of the design that matches the picture\'s angle. auto (default): tries each and uses the one that matches best').optional(),
    focus_ids: z.array(z.string()).describe('Compare only these bodies (default: every visible body)').optional(),
    region: z.array(z.number()).length(4).describe('Look only inside this part of the picture: [left, top, right, bottom] as fractions 0–1').optional(),
    background: z.enum(['auto', 'light', 'dark']).describe('As for trace_image (default auto)').optional(),
    show: z.boolean().describe('Also return the picture with the differences coloured and numbered over it, beside a render of the design (default true)').optional(),
    leave_out: z.array(z.object({ detail: z.string().describe('Its letter in details_missing of the last comparison'), why: z.string().min(8).describe('What it is instead: a shadow, a reflection, dirt, print, or something the user does not want') })).describe('Details you looked at closely and that are nothing to build. They are not asked for again. Everything else in details_missing is added to the design').optional(),
    differs_on_purpose: z.boolean().describe('true when the user asked for something the picture does not show, so that the design should differ from it. Otherwise Kerf puts an earlier version back at the end of your reply if that one matched the picture clearly better').optional(),
  }),
  fit_to_image: z.object({
    image: z.number().int().min(1).describe('Which picture in this conversation, counting from 1 (default: the latest)').optional(),
    turn: z.array(z.number()).length(2).describe('Where to start looking: [degrees turned round from the front toward the right end (negative: toward the left end), degrees seen from above], as you judge it from the picture. Default: it searches all the way round').optional(),
    ids: z.array(z.string()).describe('Fit only these bodies (default: every visible body)').optional(),
    depths: z.boolean().describe('Also change how deep each flat part is (an extrude stood up, or a box) until the design\'s outline from that angle matches the picture (default true). false: only find the angle and report the overlap').optional(),
    region: z.array(z.number()).length(4).describe('Look only inside this part of the picture: [left, top, right, bottom] as fractions 0–1').optional(),
    background: z.enum(['auto', 'light', 'dark']).describe('As for trace_image (default auto)').optional(),
    show: z.boolean().describe('Also return the picture with the design\'s outline from that angle over it, beside a render from the same angle (default true)').optional(),
  }),
  inspect_part: z.object({
    part: z.number().int().min(1).describe('The part number, as trace_image mode "parts" listed it'),
    image: z.number().int().min(1).describe('Which picture in this conversation, counting from 1 (default: the latest)').optional(),
    region: z.array(z.number()).length(4).describe('As for trace_image (default: as in the last trace_image parts call on this picture, so the parts are numbered the same)').optional(),
    background: z.enum(['auto', 'light', 'dark']).describe('As for trace_image (default: as last traced)').optional(),
    detail: z.enum(['low', 'medium', 'high']).describe('As for trace_image (default: as last traced)').optional(),
    turned: z.array(z.number()).min(1).max(2).describe('As for trace_image (default: as last traced)').optional(),
    join: z.array(z.array(z.number().int().min(1)).min(2)).describe('As for trace_image (default: as last traced)').optional(),
    width_mm: num('As for trace_image (default: as last traced)').optional(),
    height_mm: num('As for trace_image (default: as last traced)').optional(),
    show: z.boolean().describe('Also return the close-up picture (default true)').optional(),
  }),
  carve_with_image: z.object({
    image: z.number().int().min(1).describe('Which picture in this conversation, counting from 1 (default: the latest)').optional(),
    view: z.enum(['top', 'bottom', 'front', 'back', 'left', 'right']).describe('Which side of the object the picture shows: top (looking down on it: x across, y up the picture), bottom, front (the side the design was built from: x across, z up), back, left (its left end: y across, z up) or right'),
    ids: z.array(z.string()).describe('Carve only these bodies (default: every visible body)').optional(),
    region: z.array(z.number()).length(4).describe('Look only inside this part of the picture: [left, top, right, bottom] as fractions 0–1').optional(),
    background: z.enum(['auto', 'light', 'dark']).describe('As for trace_image (default auto)').optional(),
    holes: z.boolean().describe('Openings through the subject in the picture are cut right through too (default true)').optional(),
    fill: z.boolean().describe('First make each flat part (an extrude stood up, its depth front to back) as deep as the picture allows, so the picture sets its depth rather than only trimming it. Default true for top, bottom, left and right views, which show depth').optional(),
  }),
  revolve: z.object({
    profile: z.array(vec2).min(2).describe('The side view to spin, as [radius, height] points from the bottom up: radius out from the axis (≥ 0), height along it. Trace the outside of the object, e.g. a vase [[0,0],[30,0],[34,20],[22,70],[26,110]]'),
    to_axis: z.boolean().describe('Default true: the ends are joined to the axis, so it is solid (a knob, a vase\'s outside, a chess piece). false: profile is a closed outline as given that does not touch the axis (a ring\'s section, the wall of a hollow vessel)').optional(),
    smooth: z.boolean().describe('A smooth curve through the profile points, for organic shapes (default false: straight lines between them)').optional(),
    angle: num('Degrees to spin, default 360').optional(),
    sides: z.number().int().min(0).max(64).describe('Flat sides round it instead of round: 6 for a hexagonal bar or nut, 8 for an octagonal barrel. A flat faces the front (up for axis y); the profile\'s radius is to the corners, so across the flats is radius × cos(180° / sides). Default 0: round').optional(),
    axis: z.enum(['x', 'y', 'z']).describe('World axis it turns about, default z (standing up)').optional(),
    position: vec3('World position of the bottom of the axis. Default [0, 0, 0].').optional(),
    name: z.string().optional(),
    material: MaterialEnum.optional(),
    color: ColorField,
  }),
  loft: z.object({
    sections: z.array(z.object({
      z: num('Height of this section above the part\'s position, along its Z'),
      section: Section,
    })).min(2).describe('Cross-sections from the bottom up, with z increasing. Each may be a different shape and size; offset moves one sideways'),
    smooth: z.boolean().describe('Default true: a smooth surface through all the sections (bottles, handles, organic forms). false: straight between them (a frustum, a hopper, a duct transition)').optional(),
    wall: num('Make it hollow with this wall thickness; 0 or omitted for solid').optional(),
    open_top: z.boolean().describe('With a wall: leave the top open, like a cup or a funnel').optional(),
    position: vec3('World position of the part\'s origin (the sections\' centre at z = 0). Default [0, 0, 0].').optional(),
    rotation: vec3('Rotation in degrees about X, Y, Z, to lay it on its side (e.g. [0, 90, 0] runs it along X)').optional(),
    name: z.string().optional(),
    material: MaterialEnum.optional(),
    color: ColorField,
  }),
  sweep: z.object({
    path: Route,
    section: Section.describe('The cross-section, seen looking along the route where it starts: x to the right, y up (for a route starting along +X, x is -Y and y is +Z)'),
    holes: z.array(z.array(vec2)).describe('[x, y] outlines inside the section to leave open (a hollow rail)').optional(),
    corners: z.enum(['smooth', 'bend', 'sharp']).describe('smooth (default): a smooth curve through the route points; bend: straight runs with bends of bend_radius; sharp: mitred corners').optional(),
    bend_radius: num('With corners "bend": the radius of each bend on the centre line. Default 1.5 × the section size').optional(),
    bend_radii: z.array(z.number().min(0)).describe('With corners "bend": a radius for each point between the ends, in order, when they differ').optional(),
    name: z.string().optional(),
    material: MaterialEnum.optional(),
    color: ColorField,
  }),
  pipe: z.object({
    path: Route,
    diameter: num('Outside diameter in mm'),
    wall: num('Wall thickness; omit or 0 for a solid rod (a handle, rail, wire frame, spring). A tube or hose needs a wall').optional(),
    ends: z.enum(['open', 'closed', 'round']).describe('open (default), closed (sealed by a disc as thick as the wall) or round (domed)').optional(),
    corners: z.enum(['smooth', 'bend', 'sharp']).describe('smooth (default): a smooth curve through every point (a spline); bend: straight runs joined by bends of bend_radius (bent tube, plumbing); sharp: mitred corners (welded frame)').optional(),
    bend_radius: num('With corners "bend": the radius of each bend on the centre line, at least diameter / 2. Default 1.5 × diameter').optional(),
    bend_radii: z.array(z.number().min(0)).describe('With corners "bend": a radius for each point between the ends, in order, when they differ').optional(),
    name: z.string().optional(),
    material: MaterialEnum.optional(),
    color: ColorField,
  }),
  ...modelSchemas,
  ...motionSchemas,
  ...circuitSchemas,
  ...pictureSchemas,
  ...sidesSchemas,
};

export type ToolName = keyof typeof schemas;


const DESCRIPTIONS: Record<ToolName, string> = {
  build_model: MODEL_DESCRIPTION,
  ...MOTION_DESCRIPTIONS,
  ...CIRCUIT_DESCRIPTIONS,
  draw_sides: SIDES_DESCRIPTION,
  look_at_picture: 'Shows an attached picture close up with rulers in its pixels, sharper than the copy in the conversation. Use it to see details ("details": true shows every place of details_missing at once) and to read exact pixel places for the other picture commands. With design it also shows the design there: its lines over the picture and a render from the same camera. With face it straightens a flat face of the object, square on and to a known scale, as a new numbered picture to look at, trace or outline.',
  match_camera: 'Finds the camera a picture was taken with, so the picture can be measured and the design compared with it exactly, perspective included. Do this first for every picture. Square-on picture or drawing: view and the subject\'s height_mm or width_mm. Picture taken at an angle, of an object with corners: points, each a pixel and where it is on the object, with sizes you do not know listed in solve (6 or more points, at least one real size; read the pixels with look_at_picture). Kerf moves each marked point to the exact corner beside it. Without points, turn is your estimate, with height_mm: Kerf then measures the angle itself from the long straight lines of the picture and uses that instead of your estimate; where the picture has too few of them it says so, and an object with corners needs points. Only something round or organic keeps an estimate; build its main shapes and call it again with only the image to line the camera up with them. A measured angle is never turned to suit a drawing or a build. Shows the world axes on the picture: check they lie along the object.',
  measure_in_picture: 'Measures places in a picture whose camera is matched: each pixel is put on a plane of the object ({"y": -20}, the front face there) or a line ({"x": 40, "y": -20}, an upright edge), and given back in mm, with the distances between them. Use it for where details sit and how big they are.',
  outline_in_picture: 'Takes an exact outline from a picture whose camera is matched, in mm on a plane of the object, with perspective taken out, and saves it for build_model ("@name"). Of the whole subject; of a part you outline roughly with pixel points, which are moved onto the real edges; or of the part of one colour round a seed pixel. With profile it gives the [radius, height] profile of a round object. Says when the outline is a plain circle, rectangle or slot, with its size.',
  paint_from_image: 'Colours each body as the picture shows it, from the camera matched to the picture.',
  refine_to_image: 'Tunes a build_model model to its pictures: tries many values for its sizes until the outline, the lines inside it and the colour areas match best, over every matched picture at once, and rebuilds the model with them. With nothing named it tunes everything the pictures show; or name sizes, and parts by ref (a group with all in it, or "group.part"). Centred and square parts stay so, and the overall height holds unless its size is named. Run it once the parts are roughly right; it cannot add parts that are missing.',
  get_design: 'Returns the full feature tree with every part\'s id, parameters, world position and rotation, material, and world bounding box. Call this when you need details that the model state in the latest message does not show, or after several changes to re-check positions.',
  create_part: 'Adds a new solid part. Use it for every new feature, including cutting tools (holes, pockets, slots) that you will subtract afterwards. Returns the new id and its world bounding box. Shapes are centred on their local origin except extrude and revolve, whose outline coordinates are used as given.',
  add_component: 'Inserts a ready-made component (DC motor, stepper, servo, bearing, screw, spring, nut, washer, T-slot extrusion, Arduino, Raspberry Pi, fan, battery) at its datasheet size, as one combined body whose parts stay editable. The catalogue in your instructions lists the ids, options and where each component\'s origin is. Returns the new body\'s id and world bounding box.',
  update_part: 'Changes an existing part, combined body or pattern: rename, edit dimensions, move or rotate (world coordinates, even for parts inside a group), change material, show or hide, switch a combined body\'s operation, or edit a pattern. Use this instead of deleting and re-creating, so the user keeps a clean history.',
  combine: 'Joins, cuts or intersects bodies into one combined body. The inputs stay editable inside it. Use subtract to make holes, pockets and slots: target_id is the body being cut, tool_ids are the cutters. Bodies at different levels of the tree are combined as the whole top-level bodies they belong to. A union closes gaps under 0.5 mm along x, y or z by moving the tools to touch, and the result has a warning when the bodies do not touch (the body is then several separate pieces) or a cutter misses the target.',
  create_pattern: 'Repeats bodies: linear (rows/grids), circular (bolt circles, spokes) or mirror. Create the single source feature in its first position first. A linear or circular result is one body that can be used as a tool in combine. mirror makes the other half of any body, or of a part inside one, across a side of it (across), a main plane or a plane at any angle: draw half of a symmetric part and mirror it. Halves that meet become one body; a body clear of the plane, and any library component, gets a second one on the other side.',
  duplicate_part: 'Copies a part or group, optionally offset. Prefer create_pattern for regular arrays.',
  delete_parts: 'Deletes parts and everything inside them. Only delete what the user asked for or what you created in this conversation and no longer need.',
  ungroup: 'Dissolves a combined body (its inputs become separate bodies again) or turns a linear/circular pattern into separate copies.',
  get_properties: 'Measures parts: volume (mm³), mass (g) from the material density, surface area, bounding box, overall size and centre of mass. Call after building something to report its mass and size, or when the user asks about weight, size or material.',
  check_fit: 'Checks top-level bodies for overlaps (interference volume) and small clearances. Call it for assemblies of separate parts, before telling the user that parts fit together. For a machine it also lists what passes through what as it moves, sprockets and wheels on the wrong size of shaft, and parts held by nothing.',
  capture_view: 'Renders the current design from a standard view and returns the image. Call it after building or changing geometry to check visually that it matches the intent, and whenever the user asks you to look at or review the design.',
  select_parts: 'Selects and frames parts in the user\'s viewport. Use it to point the user at the part you are talking about.',
  setup_simulation: 'Sets up a linear static stress analysis of one body, replacing any previous setup: which flat faces are fixed and which forces act on which flat faces. Faces are chosen by the world direction they face. Returns the faces it picked (centre, normal, area) so you can confirm they are the intended ones. Only flat faces can be picked; curved faces such as hole bores cannot.',
  prepare_print: 'Gets the design ready to 3D print, as a slicer would: turns each body onto the face that needs the least support and grips the bed best, packs the copies onto the build plate of the chosen printer (more plates if they do not fit; bodies bigger than the printer are reported), slices every plate into walls, top and bottom skins, infill, supports and a skirt or brim, and works out print time, filament (grams and metres) and filament cost. Returns per part how it is turned, its support area and footprint, per plate the time and filament, and warnings (a part too big, overhangs with supports off, a small footprint on a tall part, a material that warps on an open printer). With show it opens the 3D print window, where the user previews the layers and downloads G-code (Marlin, Prusa and Klipper printers) or a 3MF of the plate (Bambu Studio, PrusaSlicer, Orca, Cura). Times are estimates; a slicer tuned for the printer will differ a little.',
  drill_hole: 'Drills a hole into a flat face of a body and cuts it in one step: a clearance, tapped, counterbored or countersunk hole for a metric screw, or a plain hole of any diameter. Goes right through to where it comes out of the part unless a depth is given, and the hole is square to the face. A body that is already a Cut gets the hole added to it (its id stays); a plain part becomes a Cut with a new id, which is returned. Prefer this to creating a hole part and combining it by hand.',
  round_edges: 'Rounds (fillets) or bevels (chamfers) edges of a body by a rule, straight ones and curved ones where a flat face meets a round side (the rim of a cylinder or boss, the edge of a hole, rounded corners, the foot of a peg on a plate): all of them, the top or bottom ones, the upright ones, or only the outside ones. A plain box or cylinder with every edge rounded uses its own setting, which also rounds the corners. The rounds follow the body when its sizes change. Returns how many edges were changed. Round edges after cutting holes and pockets, so the pocket edges are rounded too, or before, to round only the outside.',
  connect_parts: 'Connects one body to another by their round features, as a person would assemble them: a gear or pulley onto a motor shaft (the bore resized to grip the shaft, or to turn freely on it), a pin or shaft into a hole, or two gears of the same module set at the right centre distance with a tooth in a gap so they mesh. The mover is turned and moved onto the target\'s axis; a part going onto a shaft goes to the end of the shaft nearer where it is, on the bare part outside the body the shaft comes out of, so place it near the end you want first. Returns what it connected and any warning (a bore too small, a short shaft). Run mode then turns what a motor drives.',
  attach_parts: 'Attaches every pair of parts that is roughly in place, in one go, as the Attach button does: a pin over or partly in a hole or slot goes into it (kept as it is when it already fits, else with a 0.3 mm gap so it turns or slides freely), a pin pushed through the rounded end of a bar (a slot shape) is joined to the bar so they move as one, a gear\'s bore near a shaft goes onto it, and gears about the right distance apart are set to mesh. Parts already connected stay put. Returns what it attached. In Run, a part on a pin turning freely in a hole of a turning gear away from its axis is carried round with it (a crank), a bar pinned to a fixed post as well swings about it (a four-bar linkage), and a pin in a slot slides along it.',
  add_belt: 'Wraps a belt round two or more round bodies on parallel axles, as the Belt button does: a band hugging their outsides (the convex hull of the rollers, so bodies inside the loop are left out), as wide as they overlap along their axles, 2 mm thick rubber. Put the drive roller on a motor shaft first (connect_parts), and the others on axles or pins held by a frame, all side by side along their axles. In Run, turning one roller turns the others the same way round at speeds set by their sizes (rim speed is the same); in Simulate (set_physics) the belt\'s upward-facing runs carry whatever rests on them at that rim speed. A belt with a roller that cannot turn cannot move. Returns the new id, its bounding box and the turning speeds. For a ready-made conveyor, add_component conveyor-belt and put a motor\'s shaft on the end of a roller axle (axles end 8 mm beyond each side of the belt at the roller centres).',
  slice_parts: 'Cuts bodies into two separate pieces along a line, as Draw with Slice does: the cut goes straight through them at right angles to the view it is drawn in. An open line or bent line is carried on past its ends and splits each body it crosses into the part on one side and the part on the other; a closed outline cuts out what is inside it. Each piece is a combined body (the original and a cutter), so it stays editable; pieces are named "<name> (piece 1)" and "(piece 2)". Returns each body cut, its pieces\' ids and volumes. Use it to split a part to print in halves, cut a shape out of a plate as a separate part, or make a part from a slice of another.',
  set_physics: 'Sets up the Simulate tab (real-world physics: gravity, mass, friction, bounce, motors turning, belts carrying) and switches the user\'s view to it so they can watch. Changes where it is (on water, a road, in a house, hills, ice, the Moon, Mars), gravity, the air and wind, the floor, and how bodies are held or start moving (parcels on a conveyor should be loose; a stand or the motor\'s mount can be fixed). Returns how the physics sees the design: which bodies move as one, which are held, each belt\'s speed and what drives it, and notes (unpowered motors, things below the grid, jammed belts). Run (run_mechanism) only turns things; use this for anything that falls, rolls, rides on a belt or is thrown.',
  align_bodies: 'Lines bodies up with a reference body by their bounding boxes: centred inside it (x and y centre), flush on a side, stacked on top (z after, with x and y centre), or put beside it. Use it to centre one object within another or line parts up before joining them.',
  add_meshing_gear: 'Adds a spur gear that meshes with a gear in the design: the same module and face width, the given number of teeth, at the right centre distance and turned so the teeth mesh. Returns its id and the ratio.',
  run_mechanism: 'Runs the design\'s motors, servos and fans: works out which bodies turn with which shaft (bodies touching a motor shaft, gears meshing with those, parts centred on a turning axle), which batteries form packs (batteries that touch are wired in series), and the speed, torque and current of everything from the power and loads. Optionally changes the wiring, stepper speeds, servo angles and loads first. Returns per motor: status (running, stalled, off, low-voltage, jammed), rpm, torque, current and the voltage at the motor; per turning body: rpm and the most load it can turn; per battery pack: voltage under load, current and how long it lasts; and notes about gears that nearly mesh or are too close. Use it to answer how fast or how strong a drive is, or to check a gear train after building it.',
  trace_image: 'Measures a shape from a picture the user attached, exactly, so you do not have to estimate coordinates or guess a shape by eye: finds the subject against its background and returns its outline as [x, y] points in mm (centred, y up, with openings through it), or with mode "revolve" the [radius, height] side profile of a round object standing upright (a vase, bottle, knob, chess piece), scaled to the size you give. The outline keeps sharp corners sharp and follows curves smoothly. shape_fit says whether a simple shape really matches (for example "a rectangle 120 × 60 mm with r 8 mm rounded corners matches within 0.4 mm") or that none does, with how far the closest is off: use a box, cylinder or other simple shape only when it fits. features lists the sharp corners and the curves with their radii; hole_shapes says which openings are round holes or slots. Works best on a plain background and a picture taken square on (a silhouette, a drawing, a part on paper, a product shot); use region to pick one thing out of a busy picture. With create it makes the part at once: the matching simple shape when one fits, otherwise an extrude or revolve of the trace. Mode "parts" is for an object with depth seen from the side (a tool, gun, toy, vehicle, appliance), which one traced outline would make a flat cut-out of: it splits the subject into the parts it is made of, by colour and where it narrows, and says which look round (shaded across their width, like a barrel or a handle: a revolve), which are thin bars (struts, rails, handles: a rod along the centre line) and which are flat (an extrude with a depth of its own), with each part\'s size, position, colour and the numbers to build it. With create it builds every part at once, each its own body in the colour it has in the picture. Each part\'s shape across is read from its shading: the long edges of flat parts are bevelled or rounded as the bands of shade along them show, and a bar with flat faces round it (an octagonal handguard) is told from a round one; inspect_part looks at one part closer, and create.sections sets a part\'s shape across. Notes say when the result may be unreliable (the subject cut off by the edge, a weak background, one side sticking out such as a handle). Free to run: it reads the picture in the page.',
  fit_to_image: 'Measures depth from a picture taken at an angle (turned to show an end, or from above as well as the side). Finds the angle the picture was taken from by turning the design until its outline matches the picture\'s, then changes how deep each flat part is (an extrude stood up, or a box) until the outlines match from that angle too, and reports the angle, the overlap before and after, and each depth it changed. Grooves cut in a part\'s faces move with them. Build from a square-on side picture first (or trace the turned picture with trace_image\'s turned option), then fit. A picture almost square on to the side shows no depth, and it says so. Parts hidden from that angle keep their depth. Photos in strong perspective (close up, wide angle) fit less well.',
  inspect_part: 'Looks closely at one part found by trace_image mode "parts", to work out its shape across (end on), which one side view hides: an octagonal barrel and a round one look alike in outline, and only the shading tells them apart. Returns the bands of even shade across it from each edge in to its main face (each one a face at an angle: a bevel, the angled corner of a box, a side of an octagon; one that shades off gradually is a rounded edge), with their widths in mm and how much lighter or darker each is; the shapes that would shade like that, ranked by how well each fits (round, a regular octagon or hexagon, a box with its edges cut as the bands show, a plain box), with what to give create.sections for each; what trace_image would build from it; and in a picture taken at an angle, its depth and section read off the end and top it shows. With show, a close-up of the part with dashed lines where the bands meet and its lightness across drawn beside it, lined up. Use it when a part came out a plain slab or a plain cylinder and the picture shows more, then build it with create.sections. Free to run: it reads the picture in the page.',
  carve_with_image: 'Carves the design with a second picture of the same object from another side (a top view, an end view), for the depth one side view cannot show: traces that picture\'s outline, scales it to the design by the size they share (the length for a top view, the height for an end view), pushes it straight through the design and keeps only what lies inside it, body by body. It sets how deep each part really is from above and gives end-on shapes (an octagonal barrel, a rounded or tapered top) from an end view. Openings in the picture are cut through. With fill (the default for top, bottom and end views) flat parts are first made as deep as the picture allows, so their depth comes from the picture. A body the picture does not cover is left alone and said so. Use it when the user has, or can give, a picture from above or from one end; then compare_with_image with that view.',
  compare_with_image: 'Checks the design against a picture the user attached. When the picture\'s camera is matched (match_camera), it compares through that camera: the picture, the design from the same place, and the differences side by side, with how thick and where (world mm) each difference in the outline is, parts whose edges sit elsewhere in the picture, colours that differ, gaps_to_close (parts that touch in the drawn sides and stand apart in the design, or a body in pieces) and details_missing (places where the picture has lines that nothing in the design explains, lettered). Otherwise it draws the design\'s silhouette from the view that matches best (or the one you give), scales it to the height of the subject in the picture and reports how much they overlap, whether it passes (98% overlap and no real difference left), and each place they differ, numbered and in words: a corner rounded in the picture and square in the design (with the radius), a side sticking out further over a stretch (by how many mm), an opening one has and the other does not. With show (default) it also returns the picture with the differences coloured over it (red: material the picture has and the design lacks; blue: the other way) and numbered, beside a render of the design. Use it after building from a picture and fix the numbered differences until it passes. A picture has no scale and some perspective, so a percent or two is normal.',
  revolve: 'Makes a round part by spinning a side view about an axis, as on a lathe: vases, bottles, cups, knobs, wheels, chess pieces, lamp bases, turned handles. Give the outline of one side as [radius, height] points from the bottom up; the ends are joined to the axis unless to_axis is false. smooth runs a curve through the points, so a few points make an organic shape. For a replica of something round in a photo, trace_image with mode "revolve" measures this profile for you. Returns the id, bounding box, height and largest diameter.',
  loft: 'Makes a solid that blends through cross-sections stacked up its height: a square base to a round top, a bottle or a vase with a changing section, a funnel, a duct transition, a tapered handle, the body of a mouse or a boat hull standing up. Each section is a circle, ellipse, rectangle (with rounded corners), regular polygon or any outline, at its own height and offset. smooth (default) curves through them. Optionally hollow with an open top. Rotate it to lay it along another axis. Returns the id, bounding box and volume.',
  sweep: 'Carries a cross-section along a route: a picture frame moulding, a handrail with a flat or shaped section, a gasket, a curved bracket, a C-channel bent round a corner, a rim. The section is drawn looking along the route where it starts (x to the right, y up) and does not twist along the way. The route is world points; corners can be smooth, bent to a radius or mitred. Fails with a reason if the route bends tighter than the section reaches. Returns the id, bounding box and route length.',
  pipe: 'Makes a round pipe, tube, hose or solid rod along a route of world points, in one step: set the outside diameter, the wall (omit for a solid rod), the ends (open, sealed or domed) and how it turns at the points (a smooth spline, bends of a set radius, or mitred corners). Use it for plumbing, handlebars, chair and table frames, handles, hooks, springs and coils (a helix of points), cables and wire forms. The route may climb and turn in 3D. Fails with a reason if a bend is tighter than the pipe. Returns the id, bounding box, route length and tightest bend.',
  mount_component: 'Fastens a library component (motor, servo, bearing, fan, board, extrusion) to a flat face of a plate the way it would really be fixed: places it square on the face, measures the plate thickness, cuts the clearance holes, openings, cut-outs and bearing pockets into the plate, picks stock screw lengths for the plate and the thread depth (counterboring when the plate is too thick), and adds the screws, washers, nuts and standoffs as bodies. Returns the plate\'s id afterwards (a plain plate becomes a cut body with a new id), the fasteners, what was cut, warnings (holes off the edge, a plate thinner than a bearing) and suggestions that fit it (gearboxes, couplings, gear stages) to apply with change_component. Prefer this to placing a component and cutting holes by hand.',
  check_manufacturing: 'Checks bodies for problems with the way each will be made: FDM 3D printing, CNC machining or injection moulding (plastics default to printing, everything else to machining; library components and fasteners are not checked). Finds walls thinner than the process allows (and, for moulding, too thick), holes deeper than a drill or a mould\'s core pin reaches, sharp inside corners a round milling cutter cannot make, faces a 3-axis mill or a mould cannot reach (undercuts, closed cavities), walls with no draft for moulding, overhangs that need support when printing, and parts too big for a printer. Returns per body a summary, the thinnest wall, machining setups or print support area, and issues with an id, severity, explanation and, where Kerf can make the change, a fix (shrink a cutting tool, move a hole, round corners, shorten a hole, turn the part for printing or the mould). Can set the process and direction first, and apply fixes by issue id. The same checks run live in the app.',
  change_component: 'Changes a library component where it is: new options (size, length, gearbox), applying a suggestion by id (a gearbox, a shaft coupling, or a gear stage with pinion, gear and axle), or removing its mount. Keeps its id, so Run settings still apply. Returns what changed and fresh suggestions.',
  route_cable: 'Lays a flexible wire, air tube or hydraulic hose between two bodies the way it would really be run: it finds a path through the free space of the design that keeps 10 mm from hot parts (motors) and 5 mm from anything that turns (gears, shafts and the space they sweep), stays a little off every other part, hugs surfaces and runs beside other cables, and bends no tighter than the cable allows (hoses leave their fitting straight). It adds nylon P-clips on flat faces at the cable\'s support spacing. Battery to motor with a wire routes the red (+) and black (−) wires together, sharing clips, and sets Run to power that motor from the battery. Returns each cable\'s id, length, tightest bend radius against its limit, clip count, and notes on anything it could not avoid (a bend tighter than allowed, passing close to a hot or moving part, a long span with nowhere to clip). Cables move with nothing: after moving parts, route again by id.',
  estimate_cost: 'Estimates what one assembly of the design costs to make at a batch size, how many working days until it can be built, and its carbon footprint. Made parts are priced by how they are made: FDM printing by filament and printer time; CNC machining by stock, machine time, programming and a setup per side cut; injection moulding by the mould tool and cycle time; rubber and silicone nobody set a process for as cast by hand in a printed mould, until there are enough pieces to pay for a metal mould; plain rods, tubes and plates as saw-cut stock. Parts of the same shape are one line and share their setup or mould. Bought parts (library components, screws, nuts, cables, clips) use typical distributor prices with quantity breaks. Carbon is cradle to gate: the material\'s embodied carbon, electricity to make each part, and typical figures for bought parts. Returns cost per assembly and for the batch, the one-off setup, the lead time and what it waits on, kg CO2e by source, notes on what drives the cost, a line per part, and the cost each at 1, 10, 100 and 1000. These are estimates from typical prices, not quotes: Kerf cannot see live stock, prices or lead times, so bought parts carry a link to search distributors\' current stock.',
  run_simulation: 'Runs the stress analysis that setup_simulation defined and shows a colour stress map in the user\'s viewport. Returns peak von Mises stress, where it occurs, maximum displacement, the material\'s yield strength and the safety factor (yield / peak stress). Takes a few seconds to a minute.',
};

export function toolDefinitions(): Anthropic.Beta.BetaTool[] {
  return (Object.keys(schemas) as ToolName[]).map((name) => {
    const { $schema: _, ...input_schema } = z.toJSONSchema(schemas[name]) as Record<string, unknown>;
    return {
      name,
      description: DESCRIPTIONS[name],
      input_schema: input_schema as Anthropic.Beta.BetaTool['input_schema'],
      eager_input_streaming: true,
    };
  });
}

// ---------------------------------------------------------------------------
// Describing the design for the model
// ---------------------------------------------------------------------------

function errorOf(doc: Doc, engine: GeometryEngine, id: string): string | undefined {
  try {
    const m = engine.localSolid(doc, id);
    return m ? undefined : 'no geometry (the part failed to build or the result is empty)';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** A long list of points, shortened for the model state sent with every message (get_design has them all). */
function brief(key: string, v: unknown): unknown {
  if (key === 'items' && Array.isArray(v) && JSON.stringify(v).length > 400) return `${v.length} items (get_design lists them)`;
  if (!Array.isArray(v) || v.length <= 16) {
    if (key === 'profiles' && Array.isArray(v) && (v as LoftProfile[]).some((q) => q.points.length > 16)) {
      return (v as LoftProfile[]).map((q) => ({ z: q.z, points: brief('points', q.points) }));
    }
    if (key === 'holes' && Array.isArray(v) && (v as Vec2[][]).some((q) => q.length > 16)) return `${v.length} openings (get_design lists them)`;
    return v;
  }
  if (key === 'holes') return `${v.length} openings (get_design lists them)`;
  if (key === 'profiles') return `${v.length} sections at z ${(v as LoftProfile[]).map((q) => r(q.z, 1)).join(', ')} (get_design lists them)`;
  const pts = v as number[][];
  const span = (i: number) => `${r(Math.min(...pts.map((p) => p[i])), 1)} to ${r(Math.max(...pts.map((p) => p[i])), 1)}`;
  const axes = pts[0]?.length === 3 ? ['x', 'y', 'z'] : ['x', 'y'];
  return `${v.length} points, ${axes.map((a, i) => `${a} ${span(i)}`).join(', ')} (get_design lists them)`;
}

export function describeNode(doc: Doc, engine: GeometryEngine, id: string, withBox: boolean, compact = false) {
  const n = getNode(doc, id);
  const t = worldTransform(doc, id);
  const out: Record<string, unknown> = { id: n.id, name: n.name };
  if (n.kind === 'part') {
    out.shape = n.shape;
    const params: Record<string, unknown> = {};
    for (const k of SHAPE_KEYS[n.shape]) if (n.params[k] !== undefined) params[k] = compact ? brief(k, n.params[k]) : n.params[k];
    out.params = params;
    if (n.shape === 'sheet' && !compact) {
      const s = sheetOf(n.params);
      Object.assign(out, { sides_mm: s.sides.map((x) => r(x, 2)), bend_angles: s.bends.map((b) => r(b.angle, 1)), flat_length_mm: r(s.flat, 1) });
    }
  } else if (n.kind === 'combine') {
    out.combine = n.op;
    out.target = n.children[0];
    out.tools = n.children.slice(1);
  } else {
    out.pattern = n.pattern.type === 'places' ? { type: 'on a surface', copies: n.pattern.places.length } : n.pattern;
    out.sources = n.children;
  }
  if (n.parent) out.inside = n.parent;
  out.position = t.position;
  if (t.rotation.some((v) => v !== 0)) out.rotation = t.rotation;
  if (!n.parent) out.material = n.material;
  if (!n.parent && n.color) out.color = n.color;
  if (!n.visible) out.hidden = true;
  if (n.kind === 'part' && n.shape === 'hole' && !n.parent) out.note = 'cutting tool not yet subtracted from anything';
  if (withBox) {
    const box = worldBox(doc, engine, id);
    if (box) out.bbox = box;
    else out.error = errorOf(doc, engine, id) ?? 'no geometry';
  }
  return out;
}

export function describeDesign(doc: Doc, engine: GeometryEngine, opts: { boxes: 'all' | 'top'; compact?: boolean } = { boxes: 'all' }) {
  const nodes: unknown[] = [];
  // in short, a body made by build_model is told by its model and ref: its sizes are listed with the model
  const madeBy = new Map<string, string>();
  if (opts.compact) for (const [model, m] of Object.entries(doc.models ?? {})) for (const [ref, x] of Object.entries(m.made)) x.ids.forEach((id) => madeBy.set(id, `${model}: ${ref}`));
  const walk = (id: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    if (madeBy.has(id) && !n.parent) {
      const box = opts.boxes === 'all' || !n.parent ? worldBox(doc, engine, id) : null;
      nodes.push({ id, name: n.name, made_by: madeBy.get(id), ...(n.color ? { color: n.color } : {}), material: n.material, ...(n.visible ? {} : { hidden: true }), ...(box ? { bbox: [box.min.map((v) => r(v, 1)), box.max.map((v) => r(v, 1))] } : {}) });
      return;
    }
    nodes.push(describeNode(doc, engine, id, opts.boxes === 'all' || !n.parent, !!opts.compact));
    if (isGroup(n)) n.children.forEach(walk);
  };
  doc.order.forEach(walk);
  return { name: doc.name, units: 'mm', up: 'Z', parts: nodes };
}

/** Compact snapshot attached to each user message. */
export function modelState(doc: Doc, engine: GeometryEngine, selection: string[]): string {
  const count = Object.keys(doc.nodes).length;
  if (count === 0) return doc.circuits?.length ? `<model_state>\nThe design has no parts yet.${describeCircuits(doc)}\n</model_state>` : '<model_state>The design is empty.</model_state>';
  const design = count > 120
    ? { name: doc.name, note: `${count} parts; showing top-level bodies only. Call get_design for the rest.`, parts: doc.order.map((id) => describeNode(doc, engine, id, true, true)) }
    : describeDesign(doc, engine, { boxes: 'top', compact: true });
  const sel = selection.length ? `\nSelected by the user: ${selection.map((id) => `${id} (${doc.nodes[id]?.name})`).join(', ')}` : '';
  const sim = doc.sim?.body && doc.nodes[doc.sim.body]
    ? `\nStress test setup: body ${doc.sim.body}, ${doc.sim.fixed.length} fixed face(s), loads ${JSON.stringify(doc.sim.loads.map((l) => l.force))} N, ${doc.sim.resolution} resolution`
    : '';
  return `<model_state>\n${JSON.stringify(design)}${describeModels(doc)}${describeCircuits(doc)}${sel}${sim}\n</model_state>`;
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/** Builds a shape on its own first, so a shape that cannot be made is explained and nothing is added. */
function builds(shape: ShapeType, params: ShapeParams): boolean {
  try { checkBuilds(shape, params); return true; } catch { return false; }
}

/**
 * What to make of each part found in a picture, and what to say about it: a round
 * part turned about its axis, a bar as a rod along its centre line, a flat part as
 * its outline given a depth of its own. All are centred front to back on one plane.
 */
/** How deep the flat parts are: the main one as given, or a third of its height; the rest no deeper than it, and in proportion to their own size. */
function depthPlan(found: PicturePart[], s: number, create?: Record<string, any>, view?: Vec2) {
  const flats = found.filter((p) => p.look === 'flat');
  const main = flats[0] ?? found[0];
  // what the picture shows: the depth read from a top, side or end seen at an angle, or a bar with
  // flat faces as deep as it is across (less the top or side the angle shows)
  const shown = (p: PicturePart): number | undefined => {
    if (p.depthSeen) return r(Math.max(1, p.depthSeen * s), 1);
    if (p.prism && p.bands) {
      const sides: BandSide[] = p.bands.across === 'up-down' ? ['up', 'down'] : ['left', 'right'];
      const f = Math.max(...sides.map((x) => farness(view, x)));
      return r(Math.max(1, (p.bands.extent / (1 + f)) * s), 1);
    }
    return undefined;
  };
  const base = (create?.depth as number | undefined) ?? shown(main) ?? Math.max(1, r(0.35 * main.short * s, 1));
  const asked = (create?.depths ?? {}) as Record<string, number>;
  const depthOf = (p: PicturePart) => asked[String(p.n)] ?? (p === main ? base : shown(p) ?? r(Math.max(1, Math.min(base, 0.6 * p.short * s, 1.2 * p.thick * s)), 1));
  return { flats, main, base, depthOf, shown };
}

/**
 * A flat part's edges bevelled or rounded as its bands of shade show (see
 * readBands): each band along an edge is a face at an angle there, so that
 * edge is cut in by the band's width; a band that shades off gradually is a
 * rounded edge. In a picture taken at an angle, the band on the side the depth
 * lies toward is the top or side shown, and the bevel is what lies inside it;
 * on the other side a bevel looks narrower than it is. An end the picture shows
 * gives the section straight off: how deep the part is at each point across.
 */
export function sectionCuts(p: PicturePart, s: number, depth: number, view?: Vec2): { cuts: EdgeCuts; from: string } | null {
  const b = p.bands;
  if (!b) return null;
  const cuts: EdgeCuts = {};
  const across: BandSide[] = b.across === 'up-down' ? ['up', 'down'] : ['left', 'right'];
  const Dpx = depth / s;
  let from = 'the bands of shade along its edges';
  const put = (side: BandSide, kind: 'flat' | 'ramp', px: number, deepPx?: number) => {
    const size = r(Math.min(px, 0.45 * b.extent) * s, 2);
    if (size < 0.5) return;
    const deep = r(Math.min(deepPx !== undefined ? deepPx * s : size, 0.45 * depth), 2);
    if (deep < 0.3) return;
    cuts[side] = { kind: kind === 'ramp' ? 'round' : 'bevel', size, depth: deep };
  };
  for (const side of across) {
    const list = b.sides[side];
    if (!list?.length) continue;
    const f = farness(view, side), g = farness(view, across.find((x) => x !== side)!);
    if (f >= 0.12) {
      if (list.length >= 2) put(side, list[1].kind, list[1].px / (1 + f));
      else {
        // one band: the top it shows and the bevel together, (D − 2a)·f + a(1 + f) = D·f + a(1 − f)
        const over = list[0].px - Dpx * f;
        if (over > Math.max(2, 0.15 * list[0].px)) put(side, 'flat', over / (1 - f));
      }
    } else put(side, list[0].kind, list[0].px / Math.max(0.5, 1 - g));
  }
  // an end it shows: the depth at each point across, read straight off. A bevel or a rounded edge
  // there makes it shallower toward that edge; how much shallower at the very edge is how far the cut
  // runs into the depth (front and back alike), and the depth missing over it how far in from the edge.
  const ends: BandSide[] = b.across === 'up-down' ? ['left', 'right'] : ['up', 'down'];
  const fe = Math.max(...ends.map((x) => farness(view, x)));
  if (b.endSection && b.endSection.length >= 8 && fe >= 0.25) {
    const pts = b.endSection;
    const n = pts.length, top = pts[n - 1][0];
    const dep = pts.map((_, i) => { const q = pts.slice(Math.max(0, i - 2), i + 3).map(([, d]) => d).sort((u, v) => u - v); return q[q.length >> 1]; });
    const mid = dep.filter((_, i) => pts[i][0] >= 0.3 * top && pts[i][0] <= 0.7 * top).sort((u, v) => u - v);
    if (mid.length >= 3) {
      const Dmid = mid[mid.length >> 1];
      const fromEnd: Record<string, { kind: 'flat' | 'ramp'; a: number; b: number }> = {};
      for (const [side, order] of [[across[0], dep.map((_, i) => i)], [across[1], dep.map((_, i) => n - 1 - i)]] as Array<[BandSide, number[]]>) {
        const k = order.findIndex((i) => dep[i] >= 0.97 * Dmid);
        if (k < 2) continue;
        const edge = order.slice(0, 3).map((i) => pts[i][1]).sort((u, v) => u - v)[1];
        const bPx = (Dmid - edge) / 2;
        let missing = 0;
        for (let q = 0; q < k; q++) missing += Math.max(0, Dmid - dep[order[q]]);
        // a bevel's two triangles (front and back) take a·b of the end; two rounded corners about 2(1 − π/4)·r²:
        // how much is missing against how far in it reaches tells them apart
        const reach = Math.abs(pts[order[k]][0] - pts[order[0]][0]);
        const kind: 'flat' | 'ramp' = missing / Math.max(1e-6, reach * bPx) < 0.68 ? 'ramp' : 'flat';
        const aPx = missing / Math.max(1e-6, kind === 'ramp' ? 2 * (1 - Math.PI / 4) * bPx : bPx);
        if (aPx >= 2 && bPx >= 1 && aPx <= 0.45 * top) fromEnd[side] = { kind, a: aPx, b: bPx };
      }
      if (Object.keys(fromEnd).length) {
        const scaleD = Dpx / Dmid;
        for (const [side, c] of Object.entries(fromEnd)) put(side as BandSide, c.kind, c.a, c.b * scaleD);
        from = 'the end it shows';
      }
    }
  }
  return Object.keys(cuts).length ? { cuts, from } : null;
}

/**
 * Parts traced from a picture brought back to square on (unturnPixels) with
 * what each shows of its depth taken off: a flat part loses the end and top it
 * shows, along its depth (where it meets the subject's edge, not another part);
 * a round part along the picture loses the bulge of its round ends; a round
 * part standing up is as wide as it looked before the picture was stretched.
 * Returns the parts and the box round them all.
 */
function unturnParts(found: PicturePart[], all: Mask, s: number, create: Record<string, any> | undefined, turned: [number, number], fine: number) {
  const { width: w, height: h } = all;
  const [dx, dy] = depthDirection(turned[0], turned[1]);
  const { depthOf } = depthPlan(found, s, create, [dx, dy]);
  const tanT = Math.abs(dx), cosT = Math.cos((Math.max(-70, Math.min(70, turned[0])) * Math.PI) / 180);
  const out = found.map((p): PicturePart => {
    if (p.look === 'flat') {
      const D = depthOf(p) / s;
      // an edge bevelled or rounded on the side its depth lies toward stands out less than a square one,
      // by how far the cut runs into the depth: take that much less off there
      const sec = create?.sections_from_shading !== false ? sectionCuts(p, s, depthOf(p), [dx, dy]) : null;
      const less = (a?: EdgeCut, b?: EdgeCut) => ((a?.depth ?? 0) + (b?.depth ?? 0)) / s;
      let ex = D * dx, ey = D * dy;
      if (sec && p.bands?.across === 'up-down') ey = Math.max(0, D - less(sec.cuts.up, sec.cuts.down)) * dy;
      if (sec && p.bands?.across === 'left-right') ex = Math.max(0, D - less(sec.cuts.left, sec.cuts.right)) * dx;
      return reshapePart(p, erodeAlong(p.mask.data, all.data, w, h, ex, ey), w, h, fine) ?? p;
    }
    if (p.look === 'round' && p.profile && p.profile.length >= 2) {
      if (p.axis === 'horizontal') {
        const prof = p.profile, len = prof[prof.length - 1][1];
        const cutA = prof[0][0] * tanT, cutB = prof[prof.length - 1][0] * tanT;
        if (cutA + cutB > 0.6 * len) return p;
        const at = (z: number) => {
          for (let k = 1; k < prof.length; k++) if (prof[k][1] >= z) { const [r0, z0] = prof[k - 1], [r1, z1] = prof[k]; return z1 > z0 ? r0 + ((r1 - r0) * (z - z0)) / (z1 - z0) : r1; }
          return prof[prof.length - 1][0];
        };
        const kept = prof.filter((q) => q[1] > cutA && q[1] < len - cutB);
        const profile: Vec2[] = [[at(cutA), 0], ...kept.map((q) => [q[0], q[1] - cutA] as Vec2), [at(len - cutB), len - cutA - cutB]];
        return { ...p, profile, from: p.from! + cutA, to: p.to! - cutB, box: { ...p.box, x0: p.box.x0 + cutA, x1: p.box.x1 - cutB } };
      }
      // standing up: the stretch across made it wider than it is
      return { ...p, profile: p.profile.map(([rad, z]) => [rad * cosT, z] as Vec2), box: { ...p.box, x0: p.axisAt! - (p.axisAt! - p.box.x0) * cosT, x1: p.axisAt! + (p.box.x1 - p.axisAt!) * cosT } };
    }
    return p;
  });
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of out) { box.x0 = Math.min(box.x0, p.box.x0); box.y0 = Math.min(box.y0, p.box.y0); box.x1 = Math.max(box.x1, p.box.x1); box.y1 = Math.max(box.y1, p.box.y1); }
  return { parts: out, box };
}

/** A picture made ready to trace: cropped to the region, brought back to square on when taken at an angle, and its subject found. */
async function preparePicture(ctx: ToolContext, input: Record<string, any>, mode: string) {
  const pic = pickPicture(ctx, input.image);
  const raw = await plainPixels(pic, 512);
  const findIn = (q: Pixels) => findSubject(q, { background: input.background ?? 'auto', holes: mode !== 'revolve' && input.holes !== false });
  // a picture taken at an angle is brought back to square on, cropped first so the region is the picture's own
  let turned: [number, number] | undefined;
  let tilt: number | null = null;
  let full: Pixels, px: Pixels, ox = 0, oy = 0;
  if (input.turned) {
    const crop = cropPixels(raw, input.region);
    const turn = Math.max(-70, Math.min(70, input.turned[0]));
    let above = input.turned[1];
    if (above === undefined) {
      // from how much its long edges slope: tan(slope) = −tan(turn) · sin(above)
      tilt = subjectTilt(findIn(crop.px).mask);
      const t = Math.tan((turn * Math.PI) / 180);
      above = tilt === null || Math.abs(t) < 0.05 ? 0 : r((Math.asin(Math.max(-0.95, Math.min(0.95, -Math.tan((tilt * Math.PI) / 180) / t))) * 180) / Math.PI, 1);
    }
    turned = [turn, Math.max(-60, Math.min(60, above))];
    full = px = unturnPixels(crop.px, turned[0], turned[1]);
  } else {
    full = raw;
    ({ px, x: ox, y: oy } = cropPixels(raw, input.region));
  }
  const subject = findIn(px);
  const b = subject.box;
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  if (bw < 8 || bh < 8) throw new Error('The subject found is only a few pixels across. Give a region round it, or background "light" or "dark".');
  const notes = subjectNotes(subject);
  if (turned) notes.push(`The picture was brought back to square on from ${Math.abs(turned[0])}° turned toward the ${turned[0] < 0 ? 'left' : 'right'}-hand end and ${Math.abs(turned[1])}° from ${turned[1] < 0 ? 'below' : 'above'}${input.turned?.length === 1 ? ` (worked out from its long edges sloping ${tilt}°)` : ''}: the squeeze across and the slope undone${mode === 'parts' ? ', and the end and top each flat part shows taken off its outline by its depth' : ''}. fit_to_image with turn [${turned[0]}, ${turned[1]}] then checks the angle and the depths from the same picture.`);
  else {
    tilt = subjectTilt(subject.mask);
    if (tilt !== null && Math.abs(tilt) >= 4) notes.push(`The subject's long edges slope ${tilt}° in the picture: it was probably taken at an angle (turned round and from above or below), which puts its end and top into the outline. If so, trace it with turned [turn, above] (or turned [turn] alone: the slope then sets how far from above).`);
  }
  if (Math.max(bw, bh) < 120) notes.push(`The subject is only ${Math.max(bw, bh)} pixels across here, so small details and radii are approximate; a picture where it fills more of the frame, or a region round it, measures closer.`);
  const detail = (input.detail ?? 'medium') as 'low' | 'medium' | 'high';
  const tol = { low: 0.8, medium: 0.35, high: 0.2 }[detail];
  const most = { low: 120, medium: 300, high: 400 }[detail];
  return { pic, raw, full, px, ox, oy, turned, tilt, subject, b, bw, bh, notes, detail, tol, most };
}

/** A picture's subject split into its parts, and brought back to square on part by part when taken at an angle (see trace_image). */
function partsOfPicture(px: Pixels, subject: ReturnType<typeof findSubject>, input: Record<string, any>, turned: [number, number] | undefined, tol: number, detail: 'low' | 'medium' | 'high') {
  // the main subject and the pieces beside it, split into the parts it is made of
  const all = { ...subject.mask, data: Uint8Array.from(subject.mask.data) };
  for (const pm of subject.pieces) for (let i = 0; i < pm.data.length; i++) if (pm.data[i]) all.data[i] = 1;
  let ab = maskBox(all);
  const scaleOf = (b: typeof ab) => input.width_mm ? input.width_mm / (b.x1 - b.x0) : input.height_mm ? input.height_mm / (b.y1 - b.y0) : 100 / (b.y1 - b.y0);
  let s = scaleOf(ab);
  const view = turned ? depthDirection(turned[0], turned[1]) : undefined;
  let found = splitParts(px, all, { tol, most: { low: 40, medium: 80, high: 140 }[detail], join: input.join, byShape: input.by_shape !== false, view });
  if (!found.length) throw new Error('No parts were found in the subject. Give a region round it, or background "light" or "dark".');
  const traced = found;
  if (turned) {
    // the depth each part shows taken off, and the size measured again without it, twice over
    for (let it = 0; it < 2; it++) {
      const got = unturnParts(traced, all, s, input.create, turned, tol / 0.35);
      found = got.parts;
      ab = got.box;
      s = scaleOf(ab);
    }
  }
  return { all, found, traced, ab, s, view };
}

/**
 * The section asked for a part (create.sections): "box" (square edges), "round", "octagon" or "hexagon"
 * (a regular one, a flat facing the viewer, as deep as it is across unless its depth is given), the cuts
 * along its edges in mm ({"up": {"kind": "bevel", "size": 4, "depth": 4}, "down": 3, "depth": 30}, a bare
 * number a 45° bevel), or its outline across as points ({"points": [[depth, up], ...]}, in mm from its
 * centre line and centre plane: up for a part lying along the picture, across for one standing up).
 */
function askedSection(p: PicturePart, want: unknown, s: number, depth: number, depthGiven: boolean): { cuts?: EdgeCuts; depth?: number; points?: Vec2[]; across: 'up-down' | 'left-right'; word: string } | null {
  if (want === undefined || want === null) return null;
  const across = p.bands?.across ?? (p.box.x1 - p.box.x0 >= p.box.y1 - p.box.y0 ? 'up-down' : 'left-right');
  const [lo, hi]: BandSide[] = across === 'up-down' ? ['up', 'down'] : ['left', 'right'];
  const E = r((p.bands?.extent ?? p.short) * s, 2);
  if (want === 'box' || want === 'square') return { cuts: {}, across, word: 'square edges, as asked' };
  if (want === 'round' || want === 'octagon' || want === 'hexagon') {
    const D = depthGiven ? depth : r(want === 'hexagon' ? 0.866 * E : E, 1);
    const [a, b] = want === 'round' ? [0.5, 0.49] : want === 'octagon' ? [0.2929, 0.2929] : [0.25, 0.49];
    const cut: EdgeCut = { kind: want === 'round' ? 'round' : 'bevel', size: r(a * E, 2), depth: r(Math.min(b * (want === 'octagon' ? D : D), 0.49 * D), 2) };
    return { cuts: { [lo]: cut, [hi]: { ...cut } }, depth: D, across, word: `${want === 'round' ? 'round' : `a regular ${want}, a flat facing the viewer`}, ${D} mm deep, as asked` };
  }
  if (typeof want === 'object') {
    const w = want as Record<string, any>;
    if (Array.isArray(w.points)) {
      const pts = (w.points as unknown[]).filter((q): q is Vec2 => Array.isArray(q) && q.length === 2 && q.every((v) => typeof v === 'number' && Number.isFinite(v)));
      if (pts.length < 3) throw new Error(`create.sections["${p.n}"].points needs at least three [depth, ${across === 'up-down' ? 'up' : 'across'}] points in mm`);
      const D = depthGiven ? depth : r(2 * Math.max(...pts.map((q) => Math.abs(q[0]))) + 1, 1);
      return { points: pts, depth: D, across, word: `its section as the points given, ${D} mm deep at most` };
    }
    const cuts: EdgeCuts = {};
    for (const side of ['up', 'down', 'left', 'right'] as const) {
      const c = w[side];
      if (typeof c === 'number' && c > 0) cuts[side] = { kind: 'bevel', size: c, depth: c };
      else if (c && typeof c === 'object' && Number(c.size) > 0) cuts[side] = { kind: c.kind === 'round' ? 'round' : 'bevel', size: Number(c.size), depth: Number(c.depth ?? c.size) };
    }
    const D = typeof w.depth === 'number' && w.depth > 0 ? w.depth : depth;
    for (const c of Object.values(cuts)) c!.depth = Math.min(c!.depth ?? c!.size, 0.49 * D);
    return { cuts, depth: D, across, word: `edges cut as asked (${Object.keys(cuts).join(', ') || 'none'}), ${D} mm deep` };
  }
  throw new Error(`create.sections["${p.n}"] must be "box", "round", "octagon" or "hexagon", edge cuts such as {"up": 4, "down": {"kind": "round", "size": 3}}, or {"points": [[depth, up], ...]}`);
}

/** The last trace_image parts call on each picture, so inspect_part looks at the same parts. */
const lastParts = new Map<number, Record<string, any>>();

function buildFromParts(found: PicturePart[], s: number, ab: { x0: number; y0: number; x1: number; y1: number }, create?: Record<string, any>, view?: Vec2) {
  const cx = (ab.x0 + ab.x1) / 2, cy = (ab.y0 + ab.y1) / 2;
  const mmPt = ([x, y]: Vec2): Vec2 => [r((x - cx) * s, 2), r((cy - y) * s, 2)];
  const mm = (v: number) => r(v * s, 1);
  // where the picture's centre goes: by default, so the subject stands on the grid
  const at: Vec3 = (create?.position as Vec3 | undefined) ?? [0, 0, r(((ab.y1 - ab.y0) * s) / 2, 2)];
  const world = ([x, z]: Vec2): Vec3 => [r(at[0] + x, 2), r(at[1], 2), r(at[2] + z, 2)];
  const { flats, base, depthOf } = depthPlan(found, s, create, view);
  // rounded or bevelled edges round a flat part's front and back faces, as asked
  const roundAsk = (create?.round_edges ?? {}) as Record<string, number>, bevelAsk = (create?.bevel_edges ?? {}) as Record<string, number>;
  const edgesOf = (p: PicturePart, depth: number): { edge_radius?: number; chamfer?: number } => {
    const round = roundAsk[String(p.n)] ?? roundAsk.all, bevel = bevelAsk[String(p.n)] ?? bevelAsk.all;
    const size = round > 0 ? round : bevel > 0 ? bevel : 0;
    if (!size) return {};
    // less than half the depth, and no more than a quarter of how thick the part is in the picture
    const most = r(Math.min(0.45 * depth, Math.max(0.3, 0.25 * p.thick * s)), 2);
    const v = Math.min(size, most);
    return round > 0 ? { edge_radius: v } : { chamfer: v };
  };
  const prefix = (create?.name as string | undefined) ?? 'Traced part';
  const report: Record<string, unknown>[] = [];
  const specs: Array<{ n: number; as: string; spec: Parameters<typeof addPart>[1]; cuts?: Array<Parameters<typeof addPart>[1]>; keep?: Array<Parameters<typeof addPart>[1]> }> = [];
  // sections asked for by part number: a name, edge cuts, or points
  const sectionAsk = (create?.sections ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  let grooveBudget = create?.grooves === false ? 0 : 40;
  for (const p of found) {
    const bw = p.box.x1 - p.box.x0, bh = p.box.y1 - p.box.y0;
    const centre = mmPt([(p.box.x0 + p.box.x1) / 2, (p.box.y0 + p.box.y1) / 2]);
    const info: Record<string, unknown> = { n: p.n, look: p.look, colour: p.colour, size_mm: [mm(bw), mm(bh)], centre_mm: centre };
    const name = `${prefix} ${p.n}`;
    const common = { material: create?.material, color: p.colour };
    // the flat way: its outline, stood up and given a depth
    const flat = () => {
      const pts = cleanOutline(p.edge.points.map(mmPt).map(([x, y]) => [r(x - centre[0], 2), r(y - centre[1], 2)] as Vec2), true);
      const holes = p.holes.map((h) => cleanOutline(h.points.map(mmPt).map(([x, y]) => [r(x - centre[0], 2), r(y - centre[1], 2)] as Vec2), false)).filter((h) => h.length >= 3);
      let depth = depthOf(p);
      const want = sectionAsk[String(p.n)];
      const asked = askedSection(p, want, s, depth, (create?.depths ?? {})[String(p.n)] !== undefined);
      if (asked?.depth) depth = asked.depth;
      const edges = asked ? {} : edgesOf(p, depth);
      // its edges cut as its bands of shade show, unless rounded or bevelled all round, or a section given, as asked
      const sec = asked ? (asked.cuts && Object.keys(asked.cuts).length ? { cuts: asked.cuts, from: 'as asked' } : null)
        : p.look === 'flat' && !edges.edge_radius && !edges.chamfer && create?.sections_from_shading !== false ? sectionCuts(p, s, depth, view) : null;
      // a section given by its points: the part is cut to it along its length
      let keep: Parameters<typeof addPart>[1] | undefined;
      if (asked?.points) {
        const horizontal = asked.across === 'up-down';
        const len = r(((horizontal ? p.box.x1 - p.box.x0 : p.box.y1 - p.box.y0) * s) + 2, 2);
        const secPts = horizontal ? asked.points : asked.points.map(([d, a]) => [a, d] as Vec2);
        keep = { shape: 'extrude', params: normalizeParams('extrude', { points: secPts, height: len }), name: `${name} section`, position: world(centre), rotation: horizontal ? [0, 90, 90] : [0, 0, 0] };
      }
      return { pts, holes, depth, edges, sec, keep, word: asked?.word, params: normalizeParams('extrude', { points: pts, holes, height: depth, ...edges, ...(sec ? { edge_cuts: sec.cuts } : {}) }) };
    };
    let spec: Parameters<typeof addPart>[1] | undefined;
    let keepers: Array<Parameters<typeof addPart>[1]> = [];
    let as = '';
    const wantSec = sectionAsk[String(p.n)];
    const roundWant = wantSec === undefined || wantSec === 'round' || wantSec === 'octagon' || wantSec === 'hexagon';
    if (p.look === 'round' && p.profile && roundWant) {
      const horizontal = p.axis === 'horizontal';
      // flat sides (a hexagonal or octagonal barrel) as found from its shading, or as asked
      const askedSides = (create?.sides ?? {}) as Record<string, number>;
      const named = wantSec === 'octagon' ? 8 : wantSec === 'hexagon' ? 6 : wantSec === 'round' ? 0 : undefined;
      const sides = named !== undefined ? named : askedSides[String(p.n)] !== undefined ? Math.round(askedSides[String(p.n)]) : p.sides ?? 0;
      const faceOn = named !== undefined ? true : p.faceOn ?? true;
      // a corner at 90° (toward the viewer), or half a side on so a flat faces the viewer;
      // the side view shows the corners' reach across it, so the profile is scaled out to the corners
      const turn = sides >= 3 ? 90 + (faceOn ? 180 / sides : 0) : 0;
      const reach = sides >= 3 ? Math.max(...Array.from({ length: sides }, (_, k) => Math.abs(Math.cos(((turn + (360 * k) / sides) * Math.PI) / 180)))) : 1;
      const prof = p.profile.map(([rad, z]) => [r((Math.max(0, rad) * s) / reach, 2), r(z * s, 2)] as Vec2);
      const start = world(mmPt(horizontal ? [p.from!, p.axisAt!] : [p.axisAt!, p.from!]));
      const pts: Vec2[] = [[0, prof[0][1]], ...prof, [0, prof[prof.length - 1][1]]];
      const params = normalizeParams('revolve', { points: pts, angle: 360, smooth: false, ...(sides >= 3 ? { sides, sides_turn: r(turn % (360 / sides), 3) } : {}) });
      const largest = 2 * reach * Math.max(...prof.map((q) => q[0]));
      const shapeWord = sides >= 3 ? `${sides} flat sides (${({ 6: 'hexagonal', 8: 'octagonal', 10: 'ten-sided', 12: 'twelve-sided' } as Record<number, string>)[sides] ?? `${sides}-sided`}), ${faceOn ? 'a flat' : 'a corner'} facing the viewer, from the even bands of shading across it` : 'round';
      Object.assign(info, {
        build: `revolve about a ${horizontal ? 'horizontal (x)' : 'vertical (z)'} axis: ${shapeWord}, as deep as it is tall`,
        ...(sides >= 3 ? { sides } : {}),
        axis: horizontal ? 'x' : 'z', axis_start_mm: start, length_mm: r(prof[prof.length - 1][1], 1), largest_diameter_mm: r(largest, 1),
        ...(create ? {} : { profile: prof }),
      });
      if (builds('revolve', params)) {
        spec = { shape: 'revolve', params, name, position: start, rotation: horizontal ? [0, 90, 0] : [0, 0, 0], ...common };
        as = `a revolve about ${horizontal ? 'x' : 'z'}${sides >= 3 ? ` with ${sides} flat sides` : ''}, ${r(largest, 1)} mm across at most`;
      }
    } else if (p.look === 'bar' && p.line) {
      const d = Math.max(1, r(p.thickness! * s, 1));
      const route = p.line.map((q) => world(mmPt(q)));
      Object.assign(info, { build: 'pipe (a solid rod) along its centre line', diameter_mm: d, ...(create ? {} : { path_mm: route }) });
      const { position, path } = relativeRoute(route);
      for (const corners of (path.length > 2 ? ['smooth', 'sharp'] : ['sharp']) as Array<'smooth' | 'sharp'>) {
        const params = normalizeParams('pipe', { path, diameter: d, wall: 0, ends: 'closed', corners, bend_radius: 1.5 * d });
        if (builds('pipe', params)) {
          spec = { shape: 'pipe', params, name, position, ...common };
          as = `a rod ${d} mm thick along its centre line`;
          break;
        }
      }
    }
    if (!spec) {
      const f = flat();
      if (f.sec && !builds('extrude', f.params)) {
        if (f.word) notes.push(`Part ${p.n} could not be given the ${f.word} section asked for (its outline is too small or thin for those cuts), so its edges are square.`);
        f.params = normalizeParams('extrude', { points: f.pts, holes: f.holes, height: f.depth });
        f.sec = null;
      }
      if (p.look === 'flat' || f.word) {
        Object.assign(info, {
          build: 'extrude of its outline, stood up ([90, 0, 0])', depth_mm: f.depth,
          ...(f.word ? { section: f.word } : p.prism ? { section: 'flat faces round it (bands of even shade with sharp steps between, not a round shading): as deep as it is across' } : {}),
          ...(p.depthSeen && !(create?.depths ?? {})[String(p.n)] ? { depth_seen_mm: r(p.depthSeen * s, 1) } : {}),
          ...(f.sec ? { edges_cut: Object.fromEntries((Object.entries(f.sec.cuts) as Array<[string, EdgeCut]>).map(([k, c]) => [k, `${c.kind === 'round' ? 'rounded' : 'bevelled'} ${c.size} mm in, ${c.depth} mm deep`])), edges_from: f.sec.from } : {}),
          ...(f.edges.edge_radius ? { front_back_edges_rounded_mm: f.edges.edge_radius } : f.edges.chamfer ? { front_back_edges_bevelled_mm: f.edges.chamfer } : {}),
          ...(create ? {} : { points: f.pts, holes: f.holes }),
        });
      } else if (create) notes.push(`Part ${p.n} would not build as a ${p.look === 'round' ? 'revolve' : 'rod'}, so it is a flat part ${f.depth} mm deep.`);
      if ((f.edges.edge_radius || f.edges.chamfer) && !builds('extrude', f.params)) {
        notes.push(`Part ${p.n}'s face edges could not be ${f.edges.edge_radius ? 'rounded' : 'bevelled'}, so they are square.`);
        f.params = normalizeParams('extrude', { points: f.pts, holes: f.holes, height: f.depth });
        f.edges = {};
      }
      if (builds('extrude', f.params)) {
        spec = { shape: 'extrude', params: f.params, name, position: world(centre), rotation: [90, 0, 0], ...common };
        if (f.keep) keepers = [f.keep];
        as = `an extrude of its outline, ${f.depth} mm deep${f.edges.edge_radius ? `, its front and back edges rounded ${f.edges.edge_radius} mm` : f.edges.chamfer ? `, its front and back edges bevelled ${f.edges.chamfer} mm` : f.sec ? `, its ${Object.keys(f.sec.cuts).join(' and ')} edges ${(Object.values(f.sec.cuts) as EdgeCut[]).every((c) => c.kind === 'round') ? 'rounded' : 'bevelled'} as its shading shows` : ''}`;
      } else if (create) notes.push(`Part ${p.n} could not be made: its outline is too thin or tangled. Trace it alone with a region, or draw it.`);
    }
    // grooves, slots and ribs seen on it, cut in shallow
    const cuts: Array<Parameters<typeof addPart>[1]> = [];
    if (p.grooves?.length) {
      info.grooves = p.grooves.slice(0, 8).map((g) => ({ at_mm: mmPt(g.at), length_mm: mm(g.length), width_mm: mm(g.width), angle_deg: r(g.angle, 0) }));
      if (spec && grooveBudget > 0) {
        const made = grooveCuts(p, p.grooves.slice(0, grooveBudget), spec, s, mmPt, world, at, `${name} groove`);
        grooveBudget -= p.grooves.length;
        cuts.push(...made);
        if (made.length) {
          const cutN = new Set(made.map((c) => Math.ceil(Number(c.name!.split(' ').pop()) / 2))).size;
          as += `, with ${cutN} groove${cutN === 1 ? '' : 's'} cut in`;
          info.grooves_cut = spec.shape === 'extrude' ? 'into its front and back faces' : 'into its surface (all round where one crosses it)';
        }
      }
    }
    // pockets and slots seen on its face (dark, but the background does not show through), cut in a little way front and back
    if (p.recesses?.length) {
      info.recesses = p.recesses.length;
      if (spec?.shape === 'extrude' && create?.recesses !== false) {
        const D = (spec.params as { height: number }).height;
        let made = 0;
        p.recesses.forEach((rc, k) => {
          const b = rc.points.reduce((q, [x, y]) => ({ x0: Math.min(q.x0, x), y0: Math.min(q.y0, y), x1: Math.max(q.x1, x), y1: Math.max(q.y1, y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
          const c = mmPt([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
          const pts = cleanOutline(rc.points.map(mmPt).map(([x, y]) => [r(x - c[0], 2), r(y - c[1], 2)] as Vec2), true);
          // about as deep as it is narrow, and no more than a quarter of the part's depth
          const narrow = Math.min(b.x1 - b.x0, b.y1 - b.y0) * s;
          const cut = r(Math.min(0.25 * D, Math.max(0.5, 0.6 * narrow)), 2);
          const params = normalizeParams('extrude', { points: pts, holes: [], height: cut + 1 });
          if (pts.length < 3 || !builds('extrude', params)) return;
          const wc = world(c);
          for (const side of [-1, 1]) {
            cuts.push({ shape: 'extrude', name: `${name} recess ${2 * k + (side < 0 ? 1 : 2)}`, params, position: [wc[0], r(at[1] + side * (D / 2 - (cut - 1) / 2), 2), wc[2]], rotation: [90, 0, 0] });
          }
          made++;
        });
        if (made) {
          as += `, with ${made} recess${made === 1 ? '' : 'es'} cut in`;
          info.recesses_cut = 'into its front and back faces, as deep as each is narrow (at most a quarter of its depth)';
        }
      }
    }
    report.push(info);
    if (spec) specs.push({ n: p.n, as, spec, ...(cuts.length ? { cuts } : {}), ...(keepers.length ? { keep: keepers } : {}) });
    // bumps a round part or rod leaves out (rails, fins, a lopsided side) come back as a thin fin of its outline through its middle
    if (spec && spec.shape !== 'extrude' && (p.covered ?? 1) < 0.95) {
      const f = flat();
      const thick = r(Math.max(1, 0.35 * (spec.shape === 'pipe' ? (spec.params as { diameter: number }).diameter : Number(info.largest_diameter_mm))), 1);
      const params = normalizeParams('extrude', { points: f.pts, holes: f.holes, height: thick });
      if (builds('extrude', params)) {
        specs.push({ n: p.n, as: `a fin of its outline ${thick} mm thick, for what the ${spec.shape === 'pipe' ? 'rod' : 'round shape'} leaves out`, spec: { shape: 'extrude', params, name: `${name} outline`, position: world(centre), rotation: [90, 0, 0], ...common } });
        info.fin = `the ${spec.shape === 'pipe' ? 'rod' : 'round shape'} covers ${Math.round((p.covered ?? 1) * 100)}% of it from the side, so a thin fin of its outline fills in the rest`;
      }
    }
  }
  notes.push(`From one side view the depths are estimates: round parts are as deep as they are tall, rods as thick as they look, and flat parts ${base} mm deep for the main one${flats.length > 1 ? ', the rest no deeper and in proportion to their size' : ''}. Set create.depth to the main part's real depth, or depths for particular parts by number, when you know them.`);
  return { report, specs, notes };
}

/**
 * Cutters for a part's grooves: shallow slots in a flat part's front and back
 * faces, and in a round part's surface at the depth it has there (a ring all
 * round where a groove crosses the whole of it, like the grooves on a barrel).
 * The back is taken to match the front.
 */
function grooveCuts(
  p: PicturePart, grooves: NonNullable<PicturePart['grooves']>, spec: Parameters<typeof addPart>[1], s: number,
  mmPt: (q: Vec2) => Vec2, world: (q: Vec2) => Vec3, at: Vec3, name: string,
): Array<Parameters<typeof addPart>[1]> {
  const out: Array<Parameters<typeof addPart>[1]> = [];
  const slot = (g: NonNullable<PicturePart['grooves']>[number], y: number, deep: number, k: number) => {
    const c = world(mmPt(g.at));
    out.push({
      shape: 'box', name: `${name} ${k}`,
      params: normalizeParams('box', { width: r(Math.max(1, g.length * s), 2), depth: r(deep, 2), height: r(Math.max(0.6, g.width * s), 2) }),
      position: [c[0], r(y, 2), c[2]], rotation: [0, r(g.angle, 1), 0],
    });
  };
  const depthFor = (g: NonNullable<PicturePart['grooves']>[number], limit: number) => Math.min(0.25 * limit, Math.max(0.4, Math.min(2.5, 0.8 * g.width * s)));
  grooves.forEach((g, k) => {
    if (spec.shape === 'extrude') {
      const D = (spec.params as { height: number }).height;
      const cut = depthFor(g, D);
      // from just outside each face to the groove's depth
      slot(g, at[1] - D / 2 + (cut - 1) / 2, cut + 1, 2 * k + 1);
      slot(g, at[1] + D / 2 - (cut - 1) / 2, cut + 1, 2 * k + 2);
      return;
    }
    if (spec.shape !== 'revolve' || !p.profile || p.axisAt === undefined || p.from === undefined) return;
    const horizontal = p.axis === 'horizontal';
    // along the axis from its start, and off it, in pixels
    const along = horizontal ? g.at[0] - p.from : p.from - g.at[1];
    const off = horizontal ? g.at[1] - p.axisAt : g.at[0] - p.axisAt;
    const prof = [...p.profile].sort((a, b) => a[1] - b[1]);
    let rad = prof[0][0];
    for (let i = 1; i < prof.length; i++) {
      if (prof[i][1] >= along) {
        const [r0, z0] = prof[i - 1], [r1, z1] = prof[i];
        rad = z1 > z0 ? r0 + ((r1 - r0) * (along - z0)) / (z1 - z0) : r1;
        break;
      }
      rad = prof[i][0];
    }
    const R = rad * s;
    if (R <= 1) return;
    const cut = depthFor(g, R);
    const rel = horizontal ? Math.min(g.angle, 180 - g.angle) : Math.abs(g.angle - 90);
    if (rel >= 70 && g.length >= 1.2 * rad) {
      // across the whole of it: a ring cut all round
      const c = world(mmPt(horizontal ? [g.at[0], p.axisAt] : [p.axisAt, g.at[1]]));
      out.push({
        shape: 'tube', name: `${name} ${2 * k + 1}`,
        params: normalizeParams('tube', { outer_diameter: r(2 * R + 4, 2), inner_diameter: r(2 * (R - cut), 2), height: r(Math.max(0.6, g.width * s), 2) }),
        position: [c[0], at[1], c[2]], rotation: horizontal ? [0, 90, 0] : [0, 0, 0],
      });
      return;
    }
    // how far its surface stands out toward the viewer there
    const ys = Math.sqrt(Math.max(0, R * R - (off * s) ** 2));
    if (ys < cut + 0.5) return;
    slot(g, at[1] - ys + (cut - 1) / 2, cut + 1, 2 * k + 1);
    slot(g, at[1] + ys - (cut - 1) / 2, cut + 1, 2 * k + 2);
  });
  return out;
}

/** Each body's mesh in world space, as silhouette() takes them. */
/** How deep a part is front to back, for the kinds whose depth one number sets: an extrude stood up, or a box. */
function depthParam(doc: Doc, id: string): 'height' | 'depth' | null {
  const n = doc.nodes[id];
  if (!n || n.kind !== 'part') return null;
  // only when nothing it sits in is turned, so its depth runs front to back
  for (let p = n.parent; p; p = doc.nodes[p].parent) if (doc.nodes[p].rotation.some((a) => Math.abs(a) > 0.5)) return null;
  const [rx, ry, rz] = n.rotation;
  if (n.shape === 'extrude' && Math.abs(Math.abs(rx) - 90) < 1 && Math.abs(ry) < 1 && Math.abs(rz) < 1) return 'height';
  if (n.shape === 'box' && n.rotation.every((a) => Math.abs(a) < 1)) return 'depth';
  return null;
}

/**
 * Sets a flat part's depth, keeping it centred. Grooves cut in its faces (box
 * cutters in the cut it is the target of) move out or in with the faces, and
 * rounded or bevelled face edges stay less than half the depth.
 */
function setPartDepth(doc: Doc, id: string, depth: number) {
  const n = doc.nodes[id] as PartNode;
  const key = depthParam(doc, id);
  if (!key) return;
  const was = n.params[key] as number;
  const params: ShapeParams = { ...n.params, [key]: depth };
  if (key === 'height') {
    if ((params.edge_radius ?? 0) * 2 >= depth) params.edge_radius = r(0.45 * depth, 2);
    if ((params.chamfer ?? 0) * 2 >= depth) params.chamfer = r(0.45 * depth, 2);
  }
  n.params = params;
  const parent = n.parent ? doc.nodes[n.parent] : null;
  if (parent?.kind === 'combine' && parent.op === 'subtract' && parent.children[0] === id) {
    for (const t of parent.children.slice(1)) {
      const tool = doc.nodes[t];
      if (tool.kind !== 'part' || tool.shape !== 'box' || !/groove/.test(tool.name)) continue;
      const dy = tool.position[1] - n.position[1];
      if (Math.abs(dy) > 1e-6) tool.position = [tool.position[0], tool.position[1] + (Math.sign(dy) * (depth - was)) / 2, tool.position[2]];
    }
  }
}

/**
 * Finds the angle a picture of the design was taken from, and the depths of
 * its flat parts, by turning the design and changing the depths until its
 * outline overlaps the picture's subject the most. Turning further and making
 * parts shallower look much alike in outline, so the search also moves along
 * that valley (the angle and every depth together), and starts from the best
 * few angles of a coarse search. Grooves are left out while fitting: they
 * hardly change an outline.
 */
function fitTurned(
  engine: GeometryEngine, doc: Doc, ids: string[], photo: FittedMask,
  opts: { turn?: [number, number]; depths: boolean },
) {
  const notes: string[] = [];
  // what is drawn: each body, or for a body with cuts in it, the part that is cut
  const units: string[] = [];
  const expand = (id: string) => {
    const n = doc.nodes[id];
    if (n?.kind === 'combine' && n.op === 'subtract') expand(n.children[0]);
    else if (n) units.push(id);
  };
  ids.forEach(expand);
  // the flat parts whose depth can change, biggest first
  const parts: Array<{ id: string; name: string; from: number; most: number; unit: string }> = [];
  const walk = (id: string, unit: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    const key = depthParam(doc, id);
    if (key) {
      const p = (n as PartNode).params;
      const size = key === 'height' ? Math.max(...(p.points ?? [[0, 0]]).flatMap((q) => q.map(Math.abs))) * 2 : Math.max(p.width ?? 0, p.height ?? 0);
      // a part traced flat is no deeper than it is across
      parts.push({ id, name: n.name, from: p[key] as number, most: Math.max(10, 1.2 * size), unit });
    }
    if ('children' in n) for (const c of n.children) walk(c, unit);
  };
  for (const u of units) walk(u, u);
  parts.sort((a, b) => b.most - a.most);
  const fitting = parts.slice(0, 10);
  // near: how big the design is (half across) over the camera's distance, 0 for no perspective
  type State = { turn: number; above: number; near: number; depth: number[] };
  // meshes by unit and the depths of the parts in it
  const cache = new Map<string, ReturnType<typeof meshesOf>>();
  const meshFor = (unit: string, st: State) => {
    const mine = fitting.map((p, k) => (p.unit === unit ? k : -1)).filter((k) => k >= 0);
    const key = `${unit}|${mine.map((k) => st.depth[k].toFixed(2)).join(',')}`;
    let m = cache.get(key);
    if (!m) {
      let d = doc;
      if (mine.some((k) => Math.abs(st.depth[k] - fitting[k].from) > 1e-6)) {
        d = structuredClone(doc) as Doc;
        for (const k of mine) setPartDepth(d, fitting[k].id, st.depth[k]);
      }
      m = meshesOf(engine, d, [unit]);
      if (cache.size > 600) cache.clear();
      cache.set(key, m);
    }
    return m;
  };
  const scored = new Map<string, number>();
  const score = (st: State) => {
    const key = `${st.turn},${st.above},${st.near.toFixed(3)},${st.depth.map((v) => v.toFixed(2)).join(',')}`;
    const known = scored.get(key);
    if (known !== undefined) return known;
    const meshes = units.flatMap((u) => meshFor(u, st));
    const v = meshes.length ? quickOverlap(photo, silhouette(meshes, turnedView(st.turn, st.above), 110, st.near).mask) : 0;
    scored.set(key, v);
    return v;
  };
  const clampDepth = (k: number, v: number) => Math.max(1, Math.min(fitting[k].most, v));
  const start: number[] = fitting.map((p) => p.from);
  // a coarse search for the angle
  const turns = opts.turn ? Array.from({ length: 9 }, (_, k) => opts.turn![0] - 24 + 6 * k) : Array.from({ length: 36 }, (_, k) => -180 + 10 * k);
  const aboves = opts.turn ? Array.from({ length: 7 }, (_, k) => opts.turn![1] - 18 + 6 * k).filter((a) => a >= -60 && a <= 80) : [-10, 0, 10, 20, 30, 45, 60];
  const grid: Array<State & { s: number }> = [];
  for (const t of turns) for (const a of aboves) { const st = { turn: t, above: a, near: 0, depth: start }; grid.push({ ...st, s: score(st) }); }
  grid.sort((a, b) => b.s - a.s);
  const starts: State[] = [];
  for (const g of grid) {
    if (starts.length >= (opts.depths && fitting.length ? 3 : 1)) break;
    const far = starts.every((q) => { const dt = Math.abs((((g.turn - q.turn) % 360) + 540) % 360 - 180); return dt >= 20 || Math.abs(g.above - q.above) >= 15; });
    if (far) starts.push(g);
  }
  const climb = (from: State, withDepths: boolean): State & { s: number } => {
    let cur = { ...from, s: score(from) };
    const sinOf = (t: number) => Math.max(0.05, Math.abs(Math.sin((t * Math.PI) / 180)));
    for (const [step, f, dn] of [[6, 0.35, 0.1], [3, 0.18, 0.05], [1, 0.07, 0.025]] as Array<[number, number, number]>) {
      for (let guard = 0; guard < 25; guard++) {
        const cands: State[] = [];
        for (const [dt, da] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
          const t = cur.turn + dt, a = Math.max(-60, Math.min(80, cur.above + da));
          cands.push({ ...cur, turn: t, above: a });
          // along the valley: turned further, every part shallower in step
          if (withDepths && dt) { const k = sinOf(cur.turn) / sinOf(t); cands.push({ ...cur, turn: t, above: a, depth: cur.depth.map((v, i) => clampDepth(i, v * k)) }); }
        }
        // more or less perspective
        for (const n of [cur.near - dn, cur.near + dn]) if (n >= 0 && n <= 0.6) cands.push({ ...cur, near: r(n, 3) });
        if (withDepths) {
          for (const g of [1 - f, 1 + f]) {
            cands.push({ ...cur, depth: cur.depth.map((v, i) => clampDepth(i, v * g)) });
            cur.depth.forEach((v, i) => cands.push({ ...cur, depth: cur.depth.map((w, j) => (j === i ? clampDepth(j, v * g) : w)) }));
          }
        }
        let best = cur;
        for (const c of cands) { const s = score(c); if (s > best.s + 1e-4) best = { ...c, s }; }
        if (best === cur) break;
        cur = best;
      }
    }
    return cur;
  };
  const first = starts[0] ?? { turn: 0, above: 0, near: 0, depth: start };
  const before = score(first);
  // the angle alone first: a picture square on shows no depth to fit
  const angleOnly = climb(first, false);
  const sideOn = Math.abs(Math.sin((angleOnly.turn * Math.PI) / 180)) < 0.14 && Math.abs(angleOnly.above) < 8;
  let best = angleOnly;
  if (opts.depths && fitting.length && !sideOn) {
    for (const st of starts) {
      const got = climb(st, true);
      if (got.s > best.s) best = got;
    }
  }
  // a depth that does not change the outline (a part hidden from that angle) goes back to what it was
  if (best.depth.some((v, k) => v !== start[k])) {
    for (let k = 0; k < best.depth.length; k++) {
      if (best.depth[k] === start[k]) continue;
      const back = { ...best, depth: best.depth.map((v, j) => (j === k ? start[k] : v)) };
      const s = score(back);
      if (s >= best.s - 0.002) best = { ...back, s: Math.max(s, best.s) };
    }
  }
  // a design the same front and back looks the same from (turn, above) and (-turn, -above): say the one from above
  if (best.above < 0) {
    const flipped = { ...best, turn: -best.turn, above: -best.above };
    const s = score(flipped);
    if (s >= best.s - 0.005) best = { ...flipped, s };
  }
  best.turn = ((((best.turn + 180) % 360) + 360) % 360) - 180;
  if (best.near > 0.05) notes.push(`The picture is in perspective, as from a camera about ${r(1 / (2 * best.near), 1)} times the object's size away; the fit allows for it.`);
  if (sideOn) notes.push(`The picture is almost square on to the ${Math.abs(best.turn) > 90 ? 'back' : 'front'} (${best.turn}° round, ${best.above}° above), so it shows next to nothing of the depth. A picture turned 30–45° to show one end, and a little from above, measures it.`);
  if (!sideOn && Math.abs(best.turn) >= 15 && Math.abs(best.turn) <= 70) notes.push(`If the parts were traced from this same picture without turned, their outlines take in the end and top it shows: trace it again with turned [${best.turn}, ${best.above}] and create.depths set to these depths by part number, so each outline is cut back to its side alone.`);
  if (!parts.length) notes.push('No part here has one depth to change (flat parts stood up, or boxes), so only the angle was found.');
  if (parts.length > fitting.length) notes.push(`Only the ${fitting.length} largest flat parts were fitted.`);
  notes.push('The fit uses outlines only: a part hidden behind others from that angle keeps its depth, and parts are kept centred front to back.');
  return {
    turn: best.turn, above: best.above, near: best.near, before, after: best.s,
    depths: fitting.map((p, k) => ({ id: p.id, name: p.name, from: p.from, to: r(best.depth[k], 1) })),
    notes,
  };
}

/** Sharp corners and curves along a traced edge, in mm, for the assistant. */
function features(edge: FittedLine, s: number, mmPt: (p: Vec2) => Vec2) {
  return {
    sharp_corners: edge.corners.length,
    straight_sided: edge.straight,
    curves: edge.curves.slice(0, 8).map((c) => ({ at_mm: mmPt(c.at), radius_mm: r(c.radius * s, 1), turn_deg: c.turn })),
  };
}

const ARTICLE = (w: string) => (/^[aeiou]/.test(w) ? 'an' : 'a');

/** A fitted simple shape in words and mm. */
function fitWords(f: ShapeFit, s: number): string {
  const mm = (v: number) => r(v * s, 1);
  const turned = f.angle !== undefined && Math.abs(f.angle) >= 0.5 && f.shape !== 'circle' && f.shape !== 'regular polygon' ? `, turned ${r(-f.angle, 1)}°` : '';
  switch (f.shape) {
    case 'circle': return `a circle Ø${mm(2 * f.r!)} mm`;
    case 'rectangle': return `a rectangle ${mm(f.w!)} × ${mm(f.h!)} mm${turned}`;
    case 'rounded rectangle': return `a rectangle ${mm(f.w!)} × ${mm(f.h!)} mm with r ${mm(f.r!)} mm rounded corners${turned}`;
    case 'slot': return `a slot ${mm(f.w!)} × ${mm(f.h!)} mm with round ends${turned}`;
    case 'ellipse': return `an ellipse ${mm(2 * f.a!)} × ${mm(2 * f.b!)} mm${turned}`;
    case 'regular polygon': return `a regular ${f.sides}-sided polygon ${mm(2 * f.r!)} mm across its corners`;
    default: return `${ARTICLE(String(f.sides))} ${f.sides}-sided outline with straight sides`;
  }
}

function outlineFitReport(fit: { all: ShapeFit[]; best: ShapeFit | null }, s: number, mmPt: (p: Vec2) => Vec2) {
  const b = fit.best, top = fit.all[0];
  return {
    matches: b ? fitWords(b, s) : null,
    fits: !!b,
    ...(b ? { centre_mm: mmPt([b.cx, b.cy]) } : {}),
    advice: b
      ? `${fitWords(b, s)} matches the outline within ${r(b.off * s, 1)} mm (${r(b.fit * 100, 1)}% overlap), so it can be used for it.`
      : top
        ? `No simple shape matches: the closest, ${fitWords(top, s)}, is off by up to ${r(top.off * s, 1)} mm (${r(top.fit * 100, 1)}% overlap). Build from the traced points, not a box or cylinder.`
        : 'Build from the traced points.',
    candidates: fit.all.slice(0, 4).map((f) => ({ shape: f.shape, fit_percent: r(f.fit * 100, 1), max_off_mm: r(f.off * s, 1), fits: f.fits })),
  };
}

function holeReport(fit: { all: ShapeFit[]; best: ShapeFit | null }, edge: FittedLine, s: number, mmPt: (p: Vec2) => Vec2) {
  const b = fit.best;
  if (b) return { shape: b.shape, is: fitWords(b, s), centre_mm: mmPt([b.cx, b.cy]), ...(b.shape === 'circle' ? { diameter_mm: r(2 * b.r! * s, 2) } : {}) };
  let x = 0, y = 0;
  for (const p of edge.points) { x += p[0]; y += p[1]; }
  return { shape: 'outline', is: 'an irregular opening (traced)', centre_mm: mmPt([x / edge.points.length, y / edge.points.length]) };
}

function profileFitReport(fit: { all: ProfileFit[]; best: ProfileFit | null }, s: number, height: number) {
  const words = (f: ProfileFit) => (f.shape === 'cylinder'
    ? `a cylinder Ø${r(2 * f.bottom * s, 1)} × ${r(height, 1)} mm`
    : `a cone from Ø${r(2 * f.bottom * s, 1)} at the bottom to Ø${r(2 * f.top * s, 1)} at the top, ${r(height, 1)} mm tall`);
  const b = fit.best, top = fit.all[0];
  return {
    matches: b ? words(b) : null,
    fits: !!b,
    advice: b
      ? `${words(b)} matches the profile within ${r(b.off * s, 1)} mm, so it can be used for it.`
      : top
        ? `No straight-sided shape matches: the closest, ${words(top)}, is off by up to ${r(top.off * s, 1)} mm. Build from the traced profile (a revolve), not a cylinder or cone.`
        : 'Build from the traced profile.',
    candidates: fit.all.map((f) => ({ shape: f.shape, fit_percent: r(f.fit * 100, 1), max_off_mm: r(f.off * s, 1), fits: f.fits })),
  };
}

/** A world route as a position (its first point) and the points relative to it. */
function relativeRoute(route: Vec3[]): { position: Vec3; path: Vec3[] } {
  const o = route[0];
  return { position: [o[0], o[1], o[2]], path: route.map((q) => [r(q[0] - o[0], 4), r(q[1] - o[1], 4), r(q[2] - o[2], 4)] as Vec3) };
}

/** Keeps an outline in the design for build_model, and says how to refer to it. */
function saveOutline(store: ToolContext['store'], name: string, points: Vec2[], holes: Vec2[][]): string {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw new Error('save_as must be a short name of letters, digits, _ or -');
  store.apply(`Save the outline ${name}`, (d) => { d.outlines = { ...(d.outlines ?? {}), [name]: { points, holes } }; });
  return `@${name}`;
}

function names(doc: Doc, ids: string[]) {
  return ids.map((id) => doc.nodes[id]?.name ?? id).join(', ');
}

export async function executeTool(ctx: ToolContext, name: string, rawInput: unknown, signal?: AbortSignal): Promise<ToolOutcome> {
  const schema = (schemas as Record<string, z.ZodType>)[name];
  if (!schema) return fail(`Unknown tool ${name}`, `Unknown tool "${name}"`);
  const parsed = schema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return {
      content: JSON.stringify({ INVALID_INPUT: z.prettifyError(parsed.error), received: rawInput }),
      isError: true,
      summary: `Rejected ${name}: invalid input`,
    };
  }
  const input = parsed.data as any;
  // a region may be given in pixels as well as in fractions
  if (Array.isArray(input.region) && ctx.pictures?.().length && !(name in PICTURE_TOOLS)) {
    const list = ctx.pictures();
    const pic = list[(input.image ?? defaultPicture(ctx)) - 1];
    if (pic) input.region = regionOf(input.region, pic);
  }
  const { store, engine } = ctx;
  /** The new part's description, with its volume. */
  const madeInfo = (id: string) => {
    const info = describeNode(store.doc, engine, id, true);
    const local = engine.localSolid(store.doc, id);
    if (local) info.volume_mm3 = r(local.volume(), 1);
    return info;
  };
  const held = heldBack(ctx, name, input);
  if (held) return fail(ctx.sides?.now?.ready ? 'Waiting for you to check the drawn sides' : 'Not built yet: the drawn sides do not fit your picture', held);
  try {
    if (name === 'draw_sides') return await drawSides(ctx, input, signal);
    if (name === 'build_model') return await buildModel(ctx, input);
    if (name in CIRCUIT_TOOLS) return await CIRCUIT_TOOLS[name](ctx, input, signal);
    if (name in MOTION_TOOLS) return await MOTION_TOOLS[name](ctx, input, signal);
    if (name in PICTURE_TOOLS) return await PICTURE_TOOLS[name](ctx, input, signal);
    switch (name as ToolName) {
      case 'get_design':
        return ok('Read the design', describeDesign(store.doc, engine));

      case 'create_part': {
        const id = store.apply(`Add ${input.name ?? input.shape}`, (d) => addPart(d, {
          shape: input.shape, params: input.params as ShapeParams, name: input.name,
          position: input.position as Vec3, rotation: input.rotation as Vec3, material: input.material, color: colorOf(input.color),
        }));
        const info = describeNode(store.doc, engine, id, true);
        return ok(`Added ${store.doc.nodes[id].name}`, info);
      }

      case 'add_component': {
        const label = getComponent(input.component)?.name ?? input.component;
        const id = store.apply(`Add ${label}`, (d) => insertComponent(d, input.component, input.options ?? {}, {
          position: input.position as Vec3, rotation: input.rotation as Vec3, name: input.name,
        }));
        return ok(`Added ${store.doc.nodes[id].name}`, describeNode(store.doc, engine, id, true));
      }

      case 'update_part': {
        const before = getNode(store.doc, input.id).name;
        store.apply(`Edit ${before}`, (d) => updateNode(d, input.id, {
          name: input.name, params: input.params, position: input.position, rotation: input.rotation,
          material: input.material, visible: input.visible, op: input.operation, pattern: input.pattern as Partial<PatternSpec>,
          ...(input.color !== undefined ? { color: colorOf(input.color) } : {}),
        }));
        return ok(`Changed ${store.doc.nodes[input.id].name}`, describeNode(store.doc, engine, input.id, true));
      }

      case 'combine': {
        const doc = store.doc;
        const verb = input.operation === 'union' ? 'Join' : input.operation === 'subtract' ? 'Cut' : 'Intersect';
        let res: CombineResult | undefined;
        const id = store.apply(`${verb} ${getNode(doc, input.target_id).name}`, (d) => {
          res = combineBodies(d, engine, input.operation, [input.target_id, ...(input.tool_ids ?? [])], input.name);
          return res.id;
        });
        const info = describeNode(store.doc, engine, id, true);
        const local = engine.localSolid(store.doc, id);
        if (local) info.volume_mm3 = r(local.volume(), 1);
        if (res!.warning) info.warning = res!.warning;
        return ok(res!.message, info);
      }

      case 'create_pattern': {
        let spec: PatternSpec;
        if (input.type === 'linear') {
          if (!input.step) throw new Error('A linear pattern needs step: the [x, y, z] offset between copies');
          spec = { type: 'linear', count: input.count ?? 2, step: input.step, count2: input.count2, step2: input.step2 };
        } else if (input.type === 'circular') {
          spec = { type: 'circular', count: input.count ?? 4, axis: input.axis ?? 'z', angle: input.angle ?? 360 };
        } else {
          const k = ['yz', 'xz', 'xy'].indexOf(input.plane ?? 'yz'), normal = input.normal ?? ([0, 1, 2].map((i) => (i === k ? 1 : 0)) as Vec3);
          const p = input.across ? sidePlane(store.doc, engine, input.source_ids, input.across) : { at: input.origin ?? ([0, 0, 0] as Vec3), normal };
          if (!p) throw new Error('Those bodies have no shape to mirror');
          let res!: MirrorResult;
          store.apply(`Mirror ${names(store.doc, input.source_ids)}`, (d) => {
            res = mirrorBodies(d, engine, input.source_ids, p, input.separate ? 'copy' : 'join');
            if (input.name) getNode(d, res.ids[0]).name = input.name;
            return true;
          });
          const [first, ...rest] = res.ids.map((x) => describeNode(store.doc, engine, x, true));
          return ok(res.message, { ...first, ...(rest.length ? { others: rest } : {}), ...(res.warning ? { warning: res.warning } : {}) });
        }
        const id = store.apply(`Pattern ${names(store.doc, input.source_ids)}`, (d) => createPattern(d, input.source_ids, spec, input.origin, input.name));
        return ok(`Made ${store.doc.nodes[id].name}`, describeNode(store.doc, engine, id, true));
      }

      case 'duplicate_part': {
        const id = store.apply(`Duplicate ${getNode(store.doc, input.id).name}`, (d) => duplicate(d, input.id, input.offset, input.name));
        return ok(`Copied ${getNode(store.doc, input.id).name}`, describeNode(store.doc, engine, id, true));
      }

      case 'delete_parts': {
        const label = names(store.doc, input.ids);
        for (const id of input.ids) getNode(store.doc, id);
        store.apply(`Delete ${label}`, (d) => deleteNodes(d, input.ids));
        return ok(`Deleted ${label}`, { deleted: input.ids });
      }

      case 'ungroup': {
        const label = getNode(store.doc, input.id).name;
        const ids = store.apply(`Ungroup ${label}`, (d) => ungroup(d, input.id));
        return ok(`Ungrouped ${label}`, { released: ids.map((id) => describeNode(store.doc, engine, id, true)) });
      }

      case 'get_properties': {
        const doc = store.doc;
        const ids: string[] = input.ids ?? doc.order.filter((id) => doc.nodes[id].visible);
        const out = ids.map((id) => {
          const local = engine.localSolid(doc, id);
          if (!local) return { id, name: getNode(doc, id).name, error: 'no geometry' };
          const mp = massProperties(doc, id, local);
          return {
            id, name: getNode(doc, id).name, material: mp.materialName, density_g_cm3: mp.density,
            volume_mm3: r(mp.volume, 1), mass_g: r(mp.mass, 2), surface_area_mm2: r(mp.area, 1),
            size: mp.size, bbox_min: mp.bboxMin, bbox_max: mp.bboxMax, center_of_mass: mp.centerOfMass,
          };
        });
        return ok(`Measured ${names(doc, ids)}`, out);
      }

      case 'check_fit': {
        const doc = store.doc;
        const ids: string[] = input.ids ?? doc.order.filter((id) => doc.nodes[id].visible && !(doc.nodes[id].kind === 'part' && (doc.nodes[id] as any).shape === 'hole'));
        // a machine: also what hits as it moves, and whether its parts fit their shafts and are held
        const machine = isMachine(doc, ids) ? checkBuild(doc, engine, ids, { ms: 6000 }) : null;
        const maxGap = input.max_gap ?? 5;
        if (machine && ids.length > 14) {
          const n = machine.clashes.length + machine.problems.length;
          return ok(n ? `Found ${n} thing${n > 1 ? 's' : ''} to put right` : 'Nothing passes through anything else', { checked: ids.length, ...saidCheck(machine), note: 'For the small clearances too, give the ids of up to 14 bodies.' });
        }
        const overlaps = findInterference(doc, engine, ids).map((h) => ({ a: h.a, b: h.b, overlap_mm3: h.volume }));
        const gaps: { a: string; b: string; clearance_mm: number }[] = [];
        for (let i = 0; i < ids.length; i++) {
          for (let j = i + 1; j < ids.length; j++) {
            if (overlaps.some((o) => (o.a === ids[i] && o.b === ids[j]) || (o.a === ids[j] && o.b === ids[i]))) continue;
            const g = clearance(doc, engine, ids[i], ids[j], maxGap);
            if (g !== null) gaps.push({ a: ids[i], b: ids[j], clearance_mm: g });
          }
        }
        const summary = overlaps.length ? `Found ${overlaps.length} overlap${overlaps.length > 1 ? 's' : ''}` : 'No overlaps found';
        return ok(summary, { checked: ids, overlaps, small_clearances: gaps, ...(machine ? saidCheck(machine) : {}) });
      }

      case 'capture_view': {
        const url = input.view === 'all' && canDraw()
          ? await drawQuad(['front', 'right', 'top', 'iso'].map((v) => ({ title: v, url: ctx.capture(v, input.focus_ids) })))
          : ctx.capture(input.view === 'all' ? 'iso' : input.view, input.focus_ids);
        const data = url.slice(url.indexOf(',') + 1);
        return {
          content: [
            { type: 'text', text: `View: ${input.view}. X red, Y green, Z blue on the grid; its finer lines are ${r(ctx.gridUnit?.() ?? 5, 3)} mm apart, the stronger ones ${r(10 * (ctx.gridUnit?.() ?? 5), 2)} mm. Holes not yet subtracted show as translucent red.` },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
          ],
          isError: false,
          summary: `Looked at the ${input.view} view`,
          image: url,
        };
      }

      case 'select_parts': {
        for (const id of input.ids) getNode(store.doc, id);
        ctx.focus(input.ids);
        return ok(input.ids.length ? `Selected ${names(store.doc, input.ids)}` : 'Cleared the selection', { selected: input.ids });
      }

      case 'setup_simulation': {
        const doc = store.doc;
        const body = getNode(doc, input.body_id);
        if (body.parent) throw new Error(`${body.id} is inside ${body.parent}. Stress test the top-level body ${body.parent} instead.`);
        const solid = engine.localSolid(doc, body.id);
        if (!solid) throw new Error(`${body.name} has no geometry`);
        const faces = planarFaces(solid);
        const W = worldMatrix(doc, body.id);
        const pick = (f: { side: Side; at?: number }) => faceBySide(faces, W, f.side, f.at);
        const fixed = (input.fixed_faces as { side: Side; at?: number }[]).map(pick);
        const loads = (input.loads as { side: Side; at?: number; force: Vec3 }[]).map((l) => ({ face: pick(l), force: l.force }));
        store.apply('Set up stress test', (d) => {
          d.sim = {
            body: body.id,
            fixed: fixed.map(toFaceRef),
            loads: loads.map((l) => ({ face: toFaceRef(l.face), force: l.force })),
            resolution: input.resolution ?? d.sim?.resolution ?? 'medium',
          };
        });
        const mat = getMaterial(body.material);
        return ok(`Set up a stress test of ${body.name}`, {
          body: body.id,
          material: mat.name,
          yield_strength_MPa: mat.yield,
          fixed_faces: fixed.map((f) => describeFace(f, W)),
          loads: loads.map((l) => ({ ...describeFace(l.face, W), force_N: l.force })),
          resolution: store.doc.sim!.resolution,
        });
      }

      case 'drill_hole': {
        const doc = store.doc;
        const on = topLevelOf(doc, input.body);
        const solid = engine.localSolid(doc, on);
        if (!solid) throw new Error(`${getNode(doc, on).name} has no geometry`);
        const W = worldMatrix(doc, on);
        const face = describeFace(faceBySide(planarFaces(solid), W, input.side as Side, input.at), W);
        let point = face.center;
        if (input.point) {
          const [px, py, pz] = input.point as Vec3;
          const [nx, ny, nz] = face.normal;
          const k = (px - face.center[0]) * nx + (py - face.center[1]) * ny + (pz - face.center[2]) * nz;
          point = [px - k * nx, py - k * ny, pz - k * nz];
        }
        const res = store.apply(`Drill a hole in ${getNode(doc, on).name}`, (d) => drillHole(d, engine, {
          body: on, point, normal: face.normal, size: input.size, diameter: input.diameter,
          fit: input.fit, head: input.head, depth: input.depth ?? 'through',
        }));
        return ok(res.message, { id: res.body, body_id: res.body, hole_id: res.hole, depth_mm: r(res.depth, 3), at: point.map((v) => r(v, 3)), body: describeNode(store.doc, engine, res.body, true) });
      }

      case 'round_edges': {
        const id = topLevelOf(store.doc, input.id);
        const msg = store.apply(`${(input.kind ?? 'round') === 'round' ? 'Round' : 'Bevel'} edges of ${getNode(store.doc, id).name}`, (d) => {
          if (input.clear) {
            delete d.nodes[id].edges;
            const n = d.nodes[id];
            if (n.kind === 'part') n.params = { ...n.params, ...(n.params.edge_radius ? { edge_radius: 0 } : {}), ...(n.params.chamfer ? { chamfer: 0 } : {}) };
          }
          return roundEdges(d, engine, id, input.which, input.kind ?? 'round', input.size);
        });
        const err = errorOf(store.doc, engine, id);
        if (err) {
          store.undo();
          throw new Error(`${err} Try a smaller size.`);
        }
        return ok(msg, { id, body: describeNode(store.doc, engine, id, true) });
      }

      case 'connect_parts': {
        const doc = store.doc;
        const mover = topLevelOf(doc, input.mover), target = topLevelOf(doc, input.target);
        const res = store.apply(`Connect ${getNode(doc, mover).name}`, (d) => autoConnect(d, mover, target, input.fit ?? 'grip', engine));
        return ok(res.message, { ...res, mover: describeNode(store.doc, engine, mover, true) });
      }

      case 'attach_parts': {
        const doc = store.doc;
        const scope = ((input.ids as string[] | undefined) ?? []).map((i) => topLevelOf(doc, i));
        const trial = attachAll(structuredClone(doc), engine, scope);
        if (!trial.made.length) return ok(trial.already ? `Everything that goes together is already attached (${trial.already}).` : 'Nothing is roughly in place to attach. Move the parts close first (a pin over its hole, a gear near its shaft).', { attached: [], warnings: trial.warnings });
        const res = store.apply('Attach parts', (d) => attachAll(d, engine, scope));
        return ok(`Attached ${res.made.length}: ${res.made.join(' ')}`, { attached: res.made, warnings: res.warnings, bodies: res.bodies });
      }

      case 'add_belt': {
        const doc = store.doc;
        const bodies = [...new Set((input.ids as string[]).map((i) => topLevelOf(doc, i)))];
        if (input.material && !MATERIALS.some((m) => m.id === input.material)) throw new Error(`Unknown material ${input.material}. Use one of: ${MATERIALS.map((m) => m.id).join(', ')}.`);
        const res = store.apply('Add belt', (d) => buildBelt(d, { bodies, name: input.name, width: input.width, thickness: input.thickness, material: input.material }));
        ctx.focus([res.id]);
        const { mech: m, state: st } = whatWorks(store.doc, engine);
        const b = m.belts.find((x) => x.id === res.id);
        const report = {
          id: res.id, body: describeNode(store.doc, engine, res.id, true),
          ...(res.left.length ? { inside_the_loop: res.left } : {}),
          rollers: b?.pulleys.map((p) => ({ bodies: p.group >= 0 ? m.groups[p.group].bodies : [], turns: p.group >= 0, radius_mm: r(p.radius, 2), ...(p.group >= 0 ? { speed_rpm: r(st.groups[p.group].rpm, 1) } : {}) })) ?? [],
          belt_speed_mm_s: b ? r(Math.abs(beltSpeed(b, st)), 1) : 0,
          notes: [...m.notes, ...(b && b.train >= 0 && m.trains[b.train]?.jammed ? [m.trains[b.train].jammed!] : [])],
        };
        return ok(`Added ${getNode(store.doc, res.id).name} round ${bodies.length - res.left.length} bodies`, report);
      }

      case 'slice_parts': {
        const doc = store.doc;
        for (const i of input.ids ?? []) getNode(doc, i);
        const asked = ((input.ids ?? []) as string[]).map((i) => getNode(doc, topLevelOf(doc, i)).name);
        const frames: Record<string, { normal: Vec3; xAxis: Vec3 }> = {
          xy: { normal: [0, 0, 1], xAxis: [1, 0, 0] }, xz: { normal: [0, -1, 0], xAxis: [1, 0, 0] }, yz: { normal: [1, 0, 0], xAxis: [0, 1, 0] },
        };
        const f = frames[input.plane as string];
        const res = store.apply('Slice', (d) => sliceBodies(d, engine, {
          origin: [0, 0, 0], ...f, points: (input.points as number[][]).map((q) => [q[0], q[1]] as [number, number]),
          closed: !!input.closed, ...(input.ids?.length ? { bodies: input.ids as string[] } : {}),
        }));
        const vol = (id: string) => { const m = engine.worldSolid(store.doc, id); const v = m ? r(m.volume(), 1) : 0; m?.delete(); return v; };
        ctx.focus(res.sliced.flatMap((x) => x.pieces));
        return ok(`Sliced ${res.sliced.map((x) => x.name).join(', ')} into two pieces each`, {
          sliced: res.sliced.map((x) => ({ body: x.name, pieces: x.pieces.map((id) => ({ id, name: getNode(store.doc, id).name, volume_mm3: vol(id) })) })),
          ...(asked.length && !res.sliced.some((x) => asked.includes(x.name)) ? { note: 'The line missed the bodies given in ids, so it cut the bodies it does cross.' } : {}),
        });
      }

      case 'set_physics': {
        const doc = store.doc;
        for (const b of input.bodies ?? []) getNode(doc, b.id);
        const ids = (input.bodies ?? []).map((b: { id: string }) => topLevelOf(doc, b.id));
        if (ids.length || [input.gravity, input.floor, input.environment, input.air, input.wind_m_s, input.wind_to, input.pretend].some((v) => v !== undefined)) {
          store.apply('Set up Simulate', (d) => {
            d.physics = { ...physicsSettings(d), bodies: { ...(d.physics?.bodies ?? {}) } };
            if (input.environment !== undefined) {
              const place = environmentInfo(input.environment);
              if (place.id === 'grid') delete d.physics.environment; else { d.physics.environment = place.id; d.physics.floor = true; }
              d.physics.gravity = place.gravity;
            }
            if (input.air !== undefined) { if (input.air) delete d.physics.air; else d.physics.air = false; }
            if (input.wind_m_s !== undefined || input.wind_to !== undefined) {
              const speed = Math.max(0, Math.min(40, input.wind_m_s ?? d.physics.wind?.speed ?? 0));
              if (speed) d.physics.wind = { speed, to: input.wind_to ?? d.physics.wind?.to ?? '+x' }; else delete d.physics.wind;
            }
            if (input.pretend !== undefined) { if (input.pretend) d.physics.pretend = true; else delete d.physics.pretend; }
            if (input.gravity !== undefined) d.physics.gravity = Math.max(0, Math.min(30, input.gravity));
            if (input.floor !== undefined) d.physics.floor = input.floor;
            (input.bodies ?? []).forEach((b: Record<string, unknown>, i: number) => {
              const id = ids[i];
              const next: PhysicsBodySetting = { ...d.physics!.bodies[id] };
              if (b.hold !== undefined) next.hold = b.hold === 'auto' ? undefined : (b.hold as PhysicsBodySetting['hold']);
              if (b.weighs_kg !== undefined) next.mass = (b.weighs_kg as number) > 0 ? (b.weighs_kg as number) : undefined;
              if (b.spin_rpm !== undefined) next.spin = (b.spin_rpm as number) || undefined;
              if (b.spin_axis !== undefined) next.spinAxis = b.spin_axis === 'z' ? undefined : (b.spin_axis as 'x' | 'y');
              if (b.launch_mm_s !== undefined) next.launch = b.launch_mm_s ? { speed: b.launch_mm_s as number, dir: (b.launch_dir as NonNullable<PhysicsBodySetting['launch']>['dir']) ?? next.launch?.dir ?? '+x' } : undefined;
              else if (b.launch_dir !== undefined && next.launch) next.launch = { ...next.launch, dir: b.launch_dir as NonNullable<PhysicsBodySetting['launch']>['dir'] };
              if (b.belt_speed_mm_s !== undefined) next.beltSpeed = b.belt_speed_mm_s as number;
              for (const k of Object.keys(next) as (keyof PhysicsBodySetting)[]) if (next[k] === undefined) delete next[k];
              if (Object.keys(next).length) d.physics!.bodies[id] = next;
              else delete d.physics!.bodies[id];
            });
          });
        }
        const model = buildPhysicsModel(store.doc, engine);
        if (input.show !== false) ctx.showPhysics?.();
        const set = physicsSettings(store.doc);
        const report = {
          where: model.env.name, gravity_m_s2: set.gravity, floor: set.floor, ...(set.wind ? { wind: `${set.wind.speed} m/s to ${set.wind.to}` } : {}), ...(set.air === false ? { air: false } : {}),
          ...(model.lacks.length ? { cannot_move_until: model.lacks.map((l) => l.text) } : {}), ...(set.pretend ? { pretending: 'Joints move with nothing real to drive them.' } : {}),
          bodies: model.bodies.map((b) => ({ bodies: b.bodies, held: b.fixed, ...(b.soft ? { bends: true } : {}), mass_g: r(b.mass.mass * 1000, 1) })),
          hinges: model.joints.filter((j) => j.kind !== 'weld').length,
          ...(store.doc.joints?.length ? { joints: saidJoints(store.doc, store.doc.joints) } : {}),
          ...(store.doc.links?.length ? { drives: store.doc.links.map((l) => sayLink(store.doc, l)) } : {}),
          motors: model.motors.map((m) => ({ id: m.driver, volts: r(m.volts, 2) })),
          belts: model.belts.map((b) => ({
            id: b.id, name: b.name,
            ...(b.drive ? { driven_by: model.bodies[b.drive.body].bodies.join(', ') || model.bodies[b.drive.body].name } : { speed_mm_s: b.speed }),
            carrying_runs: b.runs.length,
          })),
          notes: model.notes,
        };
        return ok(`Simulate: ${model.bodies.length} moving or held bodies, gravity ${set.gravity} m/s²`, report);
      }

      case 'align_bodies': {
        const doc = store.doc;
        const ref = topLevelOf(doc, input.reference);
        const ids = (input.ids as string[]).map((i) => topLevelOf(doc, i));
        const moves = (['x', 'y', 'z'] as const).flatMap((a, axis) => (input[a] ? [{ axis, how: input[a] as AlignHow }] : []));
        if (!moves.length) throw new Error('Say how to line them up along at least one of x, y and z.');
        const boxes = new Map<string, AlignBox>();
        for (const id of [ref, ...ids]) {
          const b = worldBox(doc, engine, id);
          if (b) boxes.set(id, { min: b.min, max: b.max });
        }
        const moved = store.apply('Align', (d) => alignBodies(d, boxes, ref, ids, moves));
        return ok(`Lined ${moved} bod${moved === 1 ? 'y' : 'ies'} up with ${getNode(doc, ref).name}.`, { moved: ids.map((id) => describeNode(store.doc, engine, id, true)) });
      }

      case 'add_meshing_gear': {
        const doc = store.doc;
        const gear = topLevelOf(doc, input.gear);
        const sideVec: Record<string, Vec3> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
        const res = store.apply('Add a meshing gear', (d) => addMeshingGear(d, gear, input.teeth, { side: input.side ? sideVec[input.side] : undefined }));
        return ok(res.result.message, { id: res.id, ...res.result, gear: describeNode(store.doc, engine, res.id, true) });
      }

      case 'trace_image': {
        const mode = input.mode ?? 'outline';
        const { pic, full, px, ox, oy, turned, tilt, subject, b, bw, bh, notes, detail, tol, most } = await preparePicture(ctx, input, mode);
        lastParts.set(input.image ?? defaultPicture(ctx), { ...input });
        const as = input.create?.as ?? 'auto';
        const picture = { number: input.image ?? defaultPicture(ctx), name: pic.name };
        let shown: Array<[number, number]>[] = [];
        let line: Array<[number, number]> | undefined;
        let data: Record<string, unknown>;
        let summary: string;
        if (mode === 'parts') {
          const { found, ab, s, view } = partsOfPicture(px, subject, input, turned, tol, detail);
          const aw = ab.x1 - ab.x0, ah = ab.y1 - ab.y0;
          const built = buildFromParts(found, s, ab, input.create, view);
          shown = found.map((p) => p.edge.points.map(([x, y]) => [ox + x, oy + y] as [number, number]));
          data = {
            picture, mode, size_mm: [r(aw * s, 1), r(ah * s, 1)],
            ...(turned ? { turned } : tilt !== null ? { tilt_deg: tilt } : {}),
            frame: 'x across the picture, z up, y front to back; the picture\'s centre at x 0, z 0; every part centred front to back on y 0',
            parts: built.report,
            notes: [...notes, ...built.notes],
          };
          summary = `Found ${found.length} parts in ${pic.name}`;
          if (input.create) {
            const made = built.specs;
            const ids = store.apply(`Add ${input.create.name ?? 'traced parts'}`, (d) => made.map((m) => {
              let id = addPart(d, m.spec);
              if (m.keep?.length) id = combineNodes(d, 'intersect', id, m.keep.map((c) => addPart(d, c)), m.spec.name);
              if (!m.cuts?.length) return id;
              return combineNodes(d, 'subtract', id, m.cuts.map((c) => addPart(d, c)), m.spec.name);
            }));
            ctx.focus(ids);
            data = {
              ...data,
              made: made.map((m, i) => ({ part: m.n, id: ids[i], name: store.doc.nodes[ids[i]].name, made_as: m.as })),
              next: 'Look at it from the side and from above: give any part a different depth with update_part (an extrude\'s height is its depth), then compare_with_image.',
            };
            summary = `Found ${found.length} parts in ${pic.name} and made each one`;
          }
          if (input.show && ctx.images !== false && canDraw()) {
            const url = await drawParts(full, found.map((p) => ({
              n: p.n,
              ring: p.edge.points.map(([x, y]) => [ox + x, oy + y] as Vec2),
              label: [ox + p.inner[0], oy + p.inner[1]] as Vec2,
              line: p.line ? p.line.map(([x, y]) => [ox + x, oy + y] as Vec2)
                : p.axis === 'horizontal' ? [[ox + p.from!, oy + p.axisAt!], [ox + p.to!, oy + p.axisAt!]] as Vec2[]
                  : p.axis === 'vertical' ? [[ox + p.axisAt!, oy + p.from!], [ox + p.axisAt!, oy + p.to!]] as Vec2[] : undefined,
            })));
            return withImage(summary, data, url, 'The parts found, numbered as in the list, each in a colour of its own; a dashed line is a bar\'s centre line or a round part\'s axis.');
          }
          return ok(summary, data);
        } else if (mode === 'revolve') {
          const flip = input.axis === 'horizontal';
          const prof = sideProfile(flip ? transpose(subject.mask) : subject.mask);
          const tall = prof.points[prof.points.length - 1][1];
          const widest = 2 * Math.max(...prof.points.map((p) => p[0]));
          const s = input.height_mm ? input.height_mm / tall : input.width_mm ? input.width_mm / widest : 100 / tall;
          // sharp steps kept sharp, curves followed closely
          // drawn as clean lines and arcs: steps square, straight lengths straight
          const edge = cleanFitted(prof.points, { closed: false, tol: Math.max(0.4, Math.min(1.5, 0.01 * widest * (tol / 0.35))) });
          const profile = edge.points.map(([rad, z]) => [r(Math.max(0, rad) * s, 2), r(z * s, 2)] as Vec2);
          const pf = fitProfile(prof.points);
          if (prof.lopsided > 0.12) notes.push(`One side reaches out further than the other over ${Math.round(prof.lopsided * 100)}% of the height (a handle or spout, or the picture is not square on). The profile follows the nearer side, so add the handle separately: a pipe suits a mug's handle.`);
          const shapeFit = profileFitReport(pf, s, tall * s);
          // the axis and the profile, drawn back on the picture
          if (!flip) {
            const bottom = b.y1;
            line = [[ox + prof.axis, oy + b.y0], [ox + prof.axis, oy + b.y1]];
            shown = [[...edge.points.map(([rad, z]) => [ox + prof.axis + rad, oy + bottom - z] as [number, number]), ...[...edge.points].reverse().map(([rad, z]) => [ox + prof.axis - rad, oy + bottom - z] as [number, number])]];
          }
          data = {
            picture, mode, height_mm: r(tall * s, 1), largest_diameter_mm: r(widest * s, 1),
            shape_fit: shapeFit,
            profile, points: profile.length,
            features: features(edge, s, (p) => [r(p[0] * s, 1), r(p[1] * s, 1)]),
            notes,
          };
          summary = `Traced the side profile in ${pic.name}`;
          if (input.save_as) data.saved_as = saveOutline(store, input.save_as, profile, []);
          if (input.create) {
            const name = input.create.name ?? 'Traced turned part';
            const base = (input.create.position as Vec3 | undefined) ?? [0, 0, 0];
            let made: Record<string, unknown>;
            const sides = input.sides ?? 0;
            if (sides >= 3) {
              // flat sides, a flat facing the viewer: the side view shows the corners' reach across it
              const turn = 90 + 180 / sides;
              const reach = Math.max(...Array.from({ length: sides }, (_, k) => Math.abs(Math.cos(((turn + (360 * k) / sides) * Math.PI) / 180))));
              const pts: Vec2[] = [[0, profile[0][1]], ...profile.map(([rad, z]) => [r(rad / reach, 2), z] as Vec2), [0, profile[profile.length - 1][1]]];
              const params = normalizeParams('revolve', { points: pts, angle: 360, smooth: false, sides, sides_turn: r(turn % (360 / sides), 3) });
              checkBuilds('revolve', params);
              const id = store.apply(`Add ${name}`, (d) => addPart(d, { shape: 'revolve', params, name, position: base, material: input.create!.material }));
              made = { ...madeInfo(id), made_as: `a revolve of the traced profile with ${sides} flat sides, a flat facing the front` };
            } else if (as === 'auto' && pf.best) {
              const h = tall * s;
              const shape: ShapeType = pf.best.shape === 'cylinder' ? 'cylinder' : 'cone';
              const params = normalizeParams(shape, pf.best.shape === 'cylinder'
                ? { diameter: r(2 * pf.best.bottom * s, 2), height: r(h, 2) }
                : { bottom_diameter: r(2 * pf.best.bottom * s, 2), top_diameter: r(2 * pf.best.top * s, 2), height: r(h, 2) });
              checkBuilds(shape, params);
              // centred on its position: raised by half its height so its bottom is where the profile's is
              const id = store.apply(`Add ${name}`, (d) => addPart(d, {
                shape, params, name, position: [base[0], base[1], base[2] + h / 2], material: input.create.material,
              }));
              made = { ...madeInfo(id), made_as: `a ${shape}, because it matches the picture` };
            } else {
              const res = await executeTool({ ...ctx, pictures: undefined }, 'revolve', {
                profile, smooth: input.create.smooth ?? false, position: base, name, material: input.create.material, axis: 'z',
              }, signal);
              if (res.isError) return res;
              made = { ...JSON.parse(res.content as string), made_as: 'a revolve of the traced profile' };
            }
            data = { id: made.id, ...data, profile: `${profile.length} points (now in the part)`, made };
            summary = `Traced ${pic.name} and made ${made.name as string}`;
          }
        } else {
          const s = input.width_mm ? input.width_mm / bw : input.height_mm ? input.height_mm / bh : 100 / bh;
          if (input.width_mm && input.height_mm && Math.abs((input.height_mm / bh) / s - 1) > 0.03) {
            notes.push(`The picture's proportions give a height of ${r(bh * s, 1)} mm at that width, not ${input.height_mm} mm; scaled by the width.`);
          }
          const outerEdge = fitEdge(traceOutline(subject.mask), { closed: true, tol, most });
          // the subject with its openings filled in, to fit a shape to its outline
          const filled = { ...subject.mask, data: Uint8Array.from(subject.mask.data) };
          for (const hm of subject.holes) for (let i = 0; i < hm.data.length; i++) if (hm.data[i]) filled.data[i] = 1;
          const fit = fitShapes(filled, outerEdge);
          const holeEdges = subject.holes.map((hm) => fitEdge(traceOutline(hm), { closed: true, tol, most: Math.max(24, most >> 1) }));
          // what gets built when no simple shape fits: the outline as clean lines and arcs, so
          // pixel steps, specks and wobble are gone and straight edges are straight
          const ct = Math.max(0.5, Math.min(3, 0.005 * Math.max(bw, bh) * (tol / 0.35)));
          const cleanOuter = cleanFitted(traceOutline(subject.mask), { closed: true, tol: ct });
          const cleanHoles = subject.holes.map((hm) => cleanFitted(traceOutline(hm), { closed: true, tol: Math.min(ct, 1.5) }));
          const holeFits = subject.holes.map((hm, i) => fitShapes(hm, holeEdges[i]));
          const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
          const mmPt = ([x, y]: Vec2): Vec2 => [r((x - cx) * s, 2), r((cy - y) * s, 2)];
          const toMm = (ring: Vec2[], ccw: boolean) => cleanOutline(ring.map(mmPt), ccw);
          const exact = as === 'auto' && !!fit.best;
          const outerPx = exact ? fit.best!.outline : cleanOuter.points;
          const holesPx = holeFits.map((hf, i) => (hf.best ? hf.best.outline : cleanHoles[i].points));
          const points = toMm(outerPx, true);
          const openings = holesPx.map((h) => toMm(h, false)).filter((h) => h.length >= 3);
          shown = [outerPx, ...holesPx].map((ring) => ring.map(([x, y]) => [ox + x, oy + y] as [number, number]));
          data = {
            picture, mode, size_mm: [r(bw * s, 1), r(bh * s, 1)],
            shape_fit: outlineFitReport(fit, s, mmPt),
            points, points_are: exact ? `the exact ${fit.best!.shape} that matches` : 'the traced outline',
            holes: openings,
            hole_shapes: holeFits.map((hf, i) => holeReport(hf, holeEdges[i], s, mmPt)),
            features: features(cleanOuter, s, mmPt),
            point_count: points.length, notes,
            next: 'An extrude with params.points = points and params.holes = holes is centred on its position, with this outline in its XY plane; rotate it [90, 0, 0] to stand it up facing the front.',
          };
          summary = `Traced the outline in ${pic.name}`;
          if (input.save_as) data.saved_as = saveOutline(store, input.save_as, points, openings);
          if (input.create) {
            const thickness = input.create.thickness;
            if (!(thickness > 0)) throw new Error('create needs thickness: how thick to make the traced part');
            let shape: ShapeType = 'extrude';
            let params: ShapeParams = { points, holes: openings, height: thickness };
            const f = fit.best;
            if (exact && f && !openings.length) {
              // a plain shape stays a plain, editable part when it sits on the centre
              const [dx, dy] = mmPt([f.cx, f.cy]);
              const centred = Math.hypot(dx, dy) <= 0.005 * Math.max(bw, bh) * s;
              const turned = (step: number) => { const a = (((-(f.angle ?? 0)) % step) + step) % step; return Math.min(a, step - a); };
              if (centred && f.shape === 'circle') { shape = 'cylinder'; params = { diameter: r(2 * f.r! * s, 2), height: thickness }; }
              else if (centred && f.shape === 'rectangle' && turned(180) < 0.5) { shape = 'box'; params = { width: r(f.w! * s, 2), depth: r(f.h! * s, 2), height: thickness }; }
              else if (centred && f.shape === 'regular polygon' && turned(360 / f.sides!) < 0.5) { shape = 'polygon'; params = { sides: f.sides, diameter: r(2 * f.r! * s, 2), height: thickness }; }
              else if (centred && f.shape === 'rounded rectangle' && turned(180) < 0.5 && 2 * f.r! < Math.min(f.w!, f.h!) - 0.02 / s) {
                shape = 'box'; params = { width: r(f.w! * s, 2), depth: r(f.h! * s, 2), height: thickness, corner_radius: r(f.r! * s, 2) };
              } else if (centred && f.shape === 'slot' && turned(180) < 0.5 && f.w! > f.h! * 1.02) {
                shape = 'slot'; params = { length: r(f.w! * s, 2), width: r(f.h! * s, 2), height: thickness };
              }
            }
            params = normalizeParams(shape, params);
            checkBuilds(shape, params);
            const id = store.apply(`Add ${input.create.name ?? 'traced part'}`, (d) => addPart(d, {
              shape, params, name: input.create.name ?? 'Traced part', position: input.create.position as Vec3,
              rotation: input.create.rotation as Vec3, material: input.create.material,
            }));
            data = {
              id, ...data, points: `${points.length} points (now in the part)`, holes: `${openings.length} openings`, next: undefined,
              made: { ...madeInfo(id), made_as: shape === 'extrude' ? (exact ? `an extrude of the exact ${f!.shape}` : 'an extrude of the traced outline') : `a ${shape}, because it matches the picture` },
            };
            summary = `Traced ${pic.name} and made ${store.doc.nodes[id].name}`;
          }
        }
        if (input.show && ctx.images !== false && canDraw()) {
          const url = await drawTrace(full, shown, line);
          return withImage(summary, data, url, 'The picture with the trace in blue' + (line ? ' and the axis in red' : '') + '.');
        }
        return ok(summary, data);
      }

      case 'fit_to_image': {
        const pic = pickPicture(ctx, input.image);
        const full = await plainPixels(pic, 512);
        const { px, x: ox, y: oy } = cropPixels(full, input.region);
        const subject = findSubject(px, { background: input.background ?? 'auto', holes: true });
        const photo = fitForOverlap(subject.mask, 120);
        const doc = store.doc;
        const ids: string[] = (input.ids as string[] | undefined) ?? doc.order.filter((id) => {
          const n = doc.nodes[id];
          return n.visible && !(n.kind === 'part' && n.shape === 'hole');
        });
        if (!ids.length) throw new Error('There is nothing in the design to fit yet: build it first (trace_image mode parts), then fit it to the turned picture.');
        const fitted = fitTurned(engine, doc, ids, photo, {
          turn: input.turn as [number, number] | undefined,
          depths: input.depths !== false,
        });
        const angle = { turned_deg: fitted.turn, from_above_deg: fitted.above };
        const changed = fitted.depths.filter((d) => Math.abs(d.to - d.from) > 0.05);
        if (changed.length) {
          store.apply(`Fit depths to ${pic.name}`, (d) => { for (const c of changed) setPartDepth(d, c.id, c.to); });
        }
        const pct = (v: number) => Math.round(v * 1000) / 10;
        const notes = [...subjectNotes(subject), ...fitted.notes];
        const data: Record<string, unknown> = {
          picture: { number: input.image ?? defaultPicture(ctx), name: pic.name },
          angle,
          overlap_percent_before: pct(fitted.before), overlap_percent_after: pct(fitted.after),
          depths: fitted.depths.map((d) => ({ id: d.id, name: d.name, from_mm: r(d.from, 1), to_mm: r(d.to, 1), ...(Math.abs(d.to - d.from) <= 0.05 ? { unchanged: true } : {}) })),
          notes,
          next: changed.length
            ? 'Look at the design from that angle and from above. Then compare_with_image with view front against the side picture, if there is one, to check the outline is unchanged.'
            : 'Nothing changed: check the angle, or set depths by hand with update_part.',
        };
        const summary = `Fitted the design to ${pic.name} seen ${Math.abs(fitted.turn)}° round${fitted.above ? ` and ${fitted.above}° from above` : ''}: ${pct(fitted.before)}% → ${pct(fitted.after)}% overlap${changed.length ? `, ${changed.length} depth${changed.length === 1 ? '' : 's'} changed` : ''}`;
        if (input.show !== false && ctx.images !== false && canDraw()) {
          // the design's outline from that angle over the picture, beside a render from the same angle
          const dir = turnedView(fitted.turn, fitted.above);
          const sil = silhouette(meshesOf(engine, store.doc, ids), dir, 512, fitted.near);
          const mb = maskBox(sil.mask), pb = subject.box;
          const k = (pb.y1 - pb.y0) / Math.max(1, mb.y1 - mb.y0);
          const mcx = (mb.x0 + mb.x1) / 2, pcx = (pb.x0 + pb.x1) / 2;
          const ring = simplifyTo(traceOutline(sil.mask), 0.8, 400).map(([x, y]) => [ox + pcx + (x - mcx) * k, oy + pb.y1 + (y - mb.y1) * k] as [number, number]);
          const xs = [ox + pb.x0, ox + pb.x1, ...ring.map((q) => q[0])], ys = [oy + pb.y0, oy + pb.y1, ...ring.map((q) => q[1])];
          const pad = Math.round(0.06 * Math.max(pb.x1 - pb.x0, pb.y1 - pb.y0));
          const crop = {
            x0: Math.max(0, Math.floor(Math.min(...xs)) - pad), y0: Math.max(0, Math.floor(Math.min(...ys)) - pad),
            x1: Math.min(full.width, Math.ceil(Math.max(...xs)) + pad), y1: Math.min(full.height, Math.ceil(Math.max(...ys)) + pad),
          };
          const url = await drawComparison(full, crop, [ring], ctx.capture(dir, input.ids), `turned ${fitted.turn}°, ${fitted.above}° from above`);
          return withImage(summary, data, url, 'Left: the picture with the design\'s outline from the angle found, in dark blue. Right: the design rendered from that angle.');
        }
        return ok(summary, data);
      }

      case 'carve_with_image': {
        const pic = pickPicture(ctx, input.image);
        const full = await plainPixels(pic, 512);
        const { px } = cropPixels(full, input.region);
        const subject = findSubject(px, { background: input.background ?? 'auto', holes: input.holes !== false });
        const doc = store.doc;
        const ids: string[] = (input.ids as string[] | undefined) ?? doc.order.filter((id) => {
          const n = doc.nodes[id];
          return n.visible && !(n.kind === 'part' && n.shape === 'hole');
        });
        if (!ids.length) throw new Error('There is nothing in the design to carve yet: build it from the side view first (trace_image mode parts or outline), then carve it with the second picture.');
        for (const id of ids) {
          const n = getNode(doc, id);
          if (n.parent) throw new Error(`${n.name} is inside another body: carve the whole body, ${getNode(doc, topLevelOf(doc, id)).name}.`);
        }
        // the design's box
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        const before = new Map<string, number>();
        for (const id of ids) {
          const m = engine.worldSolid(doc, id);
          if (!m) continue;
          try {
            const bb = m.boundingBox();
            for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], bb.min[k]); hi[k] = Math.max(hi[k], bb.max[k]); }
            before.set(id, m.volume());
          } finally { m.delete(); }
        }
        if (!Number.isFinite(lo[0])) throw new Error('None of those bodies is solid yet, so there is nothing to carve.');
        const view = input.view as string;
        const { right, up } = viewBasis(view);
        const axisOf = (v: Vec3) => { const k = [0, 1, 2].reduce((a, c) => (Math.abs(v[c]) > Math.abs(v[a]) ? c : a), 0); return { k, sign: Math.sign(v[k]) }; };
        const R = axisOf(right), U = axisOf(up);
        const D = 3 - R.k - U.k;
        const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
        const mid: Vec3 = [r((lo[0] + hi[0]) / 2, 2), r((lo[1] + hi[1]) / 2, 2), r((lo[2] + hi[2]) / 2, 2)];
        const sb = subject.box;
        const pw = sb.x1 - sb.x0, ph = sb.y1 - sb.y0;
        // scaled by a size the picture shares with the design as built from the side (its length or height);
        // front to back (y) is what the picture adds
        const useRight = R.k !== 1 && (U.k === 1 || ext[R.k] >= ext[U.k]);
        const s = useRight ? ext[R.k] / pw : ext[U.k] / ph;
        const axisName = ['length (x)', 'depth front to back (y)', 'height (z)'];
        const notes = subjectNotes(subject);
        const otherK = useRight ? U.k : R.k, otherMm = (useRight ? ph : pw) * s;
        if (otherK !== 1 && Math.abs(otherMm - ext[otherK]) > Math.max(2, 0.05 * ext[otherK])) {
          notes.push(`At that scale the picture's ${axisName[otherK]} is ${r(otherMm, 1)} mm where the design's is ${r(ext[otherK], 1)} mm: the picture may be in perspective, or not square on from the ${view}.`);
        }
        // the picture's outline (and openings) as clean lines and arcs, in mm about the design's middle
        const cx = (sb.x0 + sb.x1) / 2, cy = (sb.y0 + sb.y1) / 2;
        const ct = Math.max(0.5, Math.min(3, 0.005 * Math.max(pw, ph)));
        const toLocal = ([x, y]: Vec2): Vec2 => {
          const u = (x - cx) * s, v = (cy - y) * s;
          const wv = [0, 0, 0];
          wv[R.k] += R.sign * u; wv[U.k] += U.sign * v;
          // the prism is an extrude pushed along the depth axis: [0,0,0] along z, [90,0,0] along y, [0,90,0] along x
          return D === 2 ? [r(wv[0], 2), r(wv[1], 2)] : D === 1 ? [r(wv[0], 2), r(wv[2], 2)] : [r(-wv[2], 2), r(wv[1], 2)];
        };
        const rotation: Vec3 = D === 2 ? [0, 0, 0] : D === 1 ? [90, 0, 0] : [0, 90, 0];
        const outer = cleanOutline(cleanFitted(traceOutline(subject.mask), { closed: true, tol: ct }).points.map(toLocal), true);
        const openings = (input.holes === false ? [] : subject.holes)
          .map((hm) => cleanOutline(cleanFitted(traceOutline(hm), { closed: true, tol: Math.min(ct, 1.5) }).points.map(toLocal), false))
          .filter((h) => h.length >= 3);
        const prism = normalizeParams('extrude', { points: outer, holes: openings, height: r(ext[D] + 4, 2) });
        checkBuilds('extrude', prism);
        // flat parts made as deep as the picture allows first, when the picture shows depth (y)
        const fill = (input.fill ?? D !== 1) && D !== 1;
        const depthMm = R.k === 1 ? pw * s : U.k === 1 ? ph * s : 0;
        const fills = (d: Doc, id: string) => {
          const n = d.nodes[id];
          if (!fill || n.kind !== 'part' || n.shape !== 'extrude') return false;
          const [rx, ry, rz] = n.rotation;
          if (Math.abs(Math.abs(rx) - 90) > 1 || Math.abs(ry) > 1 || Math.abs(rz) > 1) return false;
          return (n.params.height ?? 0) < depthMm + 2;
        };
        const carve = (d: Doc, which: string[]) => {
          const out = new Map<string, string>();
          for (const id of which) {
            const n = getNode(d, id);
            if (fills(d, id)) updateNode(d, id, { params: { ...(n as PartNode).params, height: r(depthMm + 2, 2) } });
            const pid = addPart(d, { shape: 'extrude', params: prism, name: `${n.name} carving`, position: mid, rotation });
            out.set(id, combineNodes(d, 'intersect', id, [pid], `${n.name} carved`));
          }
          return out;
        };
        // tried on a copy first: a body the picture misses would vanish, one it does not touch is left as it is
        const trial = structuredClone(doc) as Doc;
        const tried = carve(trial, ids);
        const chosen: string[] = [], skipped: Array<{ id: string; name: string; why: string }> = [];
        const after = new Map<string, number>();
        for (const id of ids) {
          const was = before.get(id) ?? 0;
          const m = engine.worldSolid(trial, tried.get(id)!);
          const now = m ? m.volume() : 0;
          m?.delete();
          after.set(id, now);
          const name = getNode(doc, id).name;
          if (was <= 0) skipped.push({ id, name, why: 'not solid' });
          else if (now < 0.02 * was) skipped.push({ id, name, why: 'the picture does not cover it, so carving would remove it all: it may be hidden from that side, or the picture is not lined up with it' });
          else if (Math.abs(now - was) < 0.003 * was && !fills(doc, id)) skipped.push({ id, name, why: 'already inside the picture\'s outline' });
          else chosen.push(id);
        }
        if (!chosen.length) {
          return ok('Nothing to carve', { picture: { number: input.image ?? defaultPicture(ctx), name: pic.name }, view, carved: [], skipped, notes });
        }
        const filled = new Set(chosen.filter((id) => fills(doc, id)));
        let made = new Map<string, string>();
        store.apply(`Carve with ${pic.name}`, (d) => { made = carve(d, chosen); });
        const carved = chosen.map((id) => {
          const cid = made.get(id)!;
          const m = engine.worldSolid(store.doc, cid);
          let size: number[] = [];
          if (m) { const bb = m.boundingBox(); size = [0, 1, 2].map((k) => r(bb.max[k] - bb.min[k], 1)); m.delete(); }
          const was = before.get(id) ?? 0, now = after.get(id) ?? 0;
          return { id: cid, name: getNode(store.doc, cid).name, size_mm: size, volume_change_percent: r(((now - was) / was) * 100, 1), ...(filled.has(id) ? { depth_set_from_picture: true } : {}) };
        });
        ctx.focus?.(carved.map((c) => c.id));
        const pictureSize = [r(pw * s, 1), r(ph * s, 1)];
        return ok(`Carved ${carved.length} bod${carved.length === 1 ? 'y' : 'ies'} with ${pic.name}`, {
          picture: { number: input.image ?? defaultPicture(ctx), name: pic.name }, view,
          scale: `the picture's ${useRight ? 'width' : 'height'} matched to the design's ${axisName[useRight ? R.k : U.k]}, ${r(useRight ? ext[R.k] : ext[U.k], 1)} mm`,
          picture_size_mm: pictureSize,
          ...(depthMm ? { depth_mm: r(depthMm, 1) } : {}),
          carved, skipped, notes,
          next: `compare_with_image with view ${view} and image ${input.image ?? defaultPicture(ctx)} to check it, and with view front for the side picture.`,
        });
      }

      case 'inspect_part': {
        const imageNo = input.image ?? defaultPicture(ctx);
        const last = lastParts.get(imageNo);
        const given = Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== undefined && k !== 'part' && k !== 'show'));
        const opts: Record<string, any> = { ...(last ?? {}), ...given, mode: 'parts' };
        const { pic, px, turned, subject, detail, tol } = await preparePicture(ctx, opts, 'parts');
        const { found, traced, s, view } = partsOfPicture(px, subject, opts, turned, tol, detail);
        const p = found.find((q) => q.n === input.part), seen = traced.find((q) => q.n === input.part);
        if (!p || !seen) throw new Error(`There is no part ${input.part}: ${pic.name} has parts 1 to ${found.length}${last ? ' as the last trace_image parts call split it' : ''}. Run trace_image with mode "parts" first to see them numbered.`);
        const b = p.bands;
        const mmOf = (px1: number) => r(px1 * s, 1);
        const data: Record<string, unknown> = {
          picture: { number: imageNo, name: pic.name }, part: p.n, look: p.look, colour: p.colour,
          size_mm: [mmOf(p.box.x1 - p.box.x0), mmOf(p.box.y1 - p.box.y0)],
          ...(turned ? { turned } : {}),
          ...(last ? {} : { note: 'No trace_image parts call on this picture yet, so this used the default options: number the parts with trace_image first if these are not the ones you meant.' }),
        };
        if (!b) {
          data.bands = 'none read: the part is too small, or neither lies along the picture nor stands up in it, so its shading across cannot be read';
          return ok(`Part ${p.n} of ${pic.name}: no bands of shade to read`, data);
        }
        const v = b.profile.map(([, x]) => x), B = v.length;
        const mean = v.reduce((a, x) => a + x, 0) / B;
        const sst = v.reduce((a, x) => a + (x - mean) ** 2, 0);
        const fit = (sse: number, k: number) => (sst < 4 * B ? (k === 1 ? 1 : 0) : 1 - (sse / Math.max(1, B - k)) / (sst / (B - 1)));
        const sideWords = b.across === 'up-down' ? ['top', 'bottom'] : ['left', 'right'];
        const runs = b.cuts.length + 1;
        type Cand = { shape: string; fit: number; use: unknown; meaning: string };
        const cands: Cand[] = [
          { shape: 'plain box', fit: fit(sst, 1), use: 'box', meaning: 'one even face: flat, square edges' },
          { shape: 'round', fit: fit(b.fitSmooth * B, 4), use: 'round', meaning: 'the shade changes smoothly across it: a round surface' },
          { shape: 'box with its edges cut as the bands show', fit: fit(b.fitBands * B, 2 * runs - 1), use: 'leave it to the shading (the default)', meaning: `${runs} bands of even shade with sharp steps between: flat faces at angles` },
        ];
        if (!turned) {
          cands.push(
            { shape: 'regular octagon, a flat facing you', fit: fit(evenRunsAt(v, [0.2929, 0.7071]), 3), use: 'octagon', meaning: 'three bands across, the middle one widest (0.29 : 0.41 : 0.29)' },
            { shape: 'regular octagon, a corner facing you', fit: fit(evenRunsAt(v, [0.1464, 0.5, 0.8536]), 4), use: 'create.sides 8 on a round part, or points', meaning: 'four bands across, the middle two widest (0.15 : 0.35 : 0.35 : 0.15)' },
            { shape: 'regular hexagon, a flat facing you', fit: fit(evenRunsAt(v, [0.25, 0.75]), 3), use: 'hexagon', meaning: 'three bands across, the middle one half of it (0.25 : 0.5 : 0.25)' },
            { shape: 'regular hexagon, a corner facing you', fit: fit(evenRunsAt(v, [0.5]), 2), use: 'create.sides 6 on a round part, or points', meaning: 'two even halves' },
          );
        }
        cands.sort((x, y) => y.fit - x.fit);
        // most of the change in a few sharp steps between even stretches: flat faces, whatever a smooth curve manages
        // and shading off all the way across, without them: round, however many bands could be cut out of it
        const ri = () => cands.findIndex((c) => c.shape === 'round'), bi = () => cands.findIndex((c) => c.shape.startsWith('box with'));
        if (banded(b) && bi() > ri()) cands.splice(bi(), 0, ...cands.splice(ri(), 1));
        else if (!banded(b) && b.range >= 12 && b.sharp < 0.62 && ri() > bi()) cands.splice(bi(), 0, ...cands.splice(ri(), 1));
        const depth = depthPlan(found, s, opts.create, view).depthOf(p);
        const sec = sectionCuts(p, s, depth, view);
        const band = (x: Band) => ({ width_mm: mmOf(x.px), shade: `${Math.abs(Math.round(x.step))} ${x.step > 0 ? 'lighter' : 'darker'} than its main face`, kind: x.kind === 'ramp' ? 'shading off (a rounded edge)' : 'even (a flat face at an angle)' });
        Object.assign(data, {
          across: b.across === 'up-down' ? 'read from top to bottom (it lies along the picture)' : 'read from left to right (it stands up in the picture)',
          across_mm: mmOf(b.extent),
          bands: Object.fromEntries((Object.entries(b.sides) as Array<[string, Band[]]>).map(([side, list]) => [side, list.map(band)])),
          lightness_across: v.map((x) => Math.round(x)).join(' '),
          sharp_steps_percent: Math.round(b.sharp * 100),
          even_percent: Math.round(b.evenShare * 100),
          reading: banded(b) ? 'even bands with sharp steps between: flat faces round it' : b.range < 12 ? 'little change across it' : b.sharp < 0.62 ? 'shading off all the way across: a round surface' : 'between the two: check the picture',
          ...(sst < 4 * B ? { even: 'its shade hardly changes across it: one flat face, seen square on' } : {}),
          likely_shapes: cands.map((c) => ({ shape: c.shape, fit_percent: Math.max(0, Math.round(c.fit * 100)), means: c.meaning, sections: c.use })),
          would_build: {
            as: p.look === 'round' ? (p.sides ? `a revolve with ${p.sides} flat sides` : 'a round revolve') : p.look === 'bar' ? 'a rod' : `an extrude ${depth} mm deep${p.prism ? ', a bar with flat faces round it' : ''}`,
            ...(p.look === 'flat' && sec ? { edges_cut: Object.fromEntries((Object.entries(sec.cuts) as Array<[string, EdgeCut]>).map(([k, c]) => [k, `${c.kind === 'round' ? 'rounded' : 'bevelled'} ${c.size} mm in, ${c.depth} mm deep`])), from: sec.from } : {}),
            ...(p.depthSeen ? { depth_seen_mm: mmOf(p.depthSeen) } : {}),
          },
          ...(b.endSection && b.endSection.length >= 6 ? { end_seen: { depth_mm_across: [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => { const top = b.endSection![b.endSection!.length - 1][0]; const q = b.endSection!.reduce((best, x) => (Math.abs(x[0] - f * top) < Math.abs(best[0] - f * top) ? x : best)); return mmOf(q[1]); }), reads: `how deep it is at points from its ${sideWords[0]} to its ${sideWords[1]}, from the end the picture shows` } } : {}),
          next: `If the best fit is not what it builds, trace_image again with create.sections {"${p.n}": …} as listed. A part shaded unevenly (a highlight, a label, dirt) or lit from straight in front reads less surely: trust a clear lead in fit_percent, not a near tie.`,
        });
        const best = cands[0];
        const summary = `Part ${p.n} of ${pic.name}: most like a ${best.shape} (${Math.max(0, Math.round(best.fit * 100))}% fit)`;
        if (input.show !== false && ctx.images !== false && canDraw()) {
          const url = await drawInspect(px, seen.box, seen.edge.points, b.across, b.span, b.cuts, b.profile);
          return withImage(summary, data, url, `Part ${p.n} close up${turned ? ' (the picture brought back to square on)' : ''}: its outline in blue, red dashes where its bands of shade meet (the edges between faces), and beside it how light it is across, lined up with the picture, the grey line its main face.`);
        }
        return ok(summary, data);
      }

      case 'compare_with_image': {
        const pic = pickPicture(ctx, input.image);
        if (pic.camera && (input.view ?? 'auto') === 'auto') return await compareThrough(ctx, input);
        const full = await pic.pixels(512);
        const { x: ox, y: oy } = cropPixels(full, input.region);
        // openings through the subject count: a missing hole is a difference
        const subject = findSubject(cropPixels(await plainPixels(pic, 512), input.region).px, { background: input.background ?? 'auto', holes: true });
        const doc = store.doc;
        const ids: string[] = (input.focus_ids as string[] | undefined) ?? doc.order.filter((id) => {
          const n = doc.nodes[id];
          return n.visible && !(n.kind === 'part' && n.shape === 'hole');
        });
        if (!ids.length) throw new Error('There is nothing in the design to compare with the picture yet.');
        const meshes = ids.flatMap((id) => {
          const m = engine.worldSolid(doc, getNode(doc, id).id);
          if (!m) return [];
          try {
            const mesh = m.getMesh();
            const n = mesh.numProp, P = mesh.vertProperties;
            const positions = new Float32Array((P.length / n) * 3);
            for (let i = 0, j = 0; i < P.length; i += n, j += 3) { positions[j] = P[i]; positions[j + 1] = P[i + 1]; positions[j + 2] = P[i + 2]; }
            return [{ positions, indices: mesh.triVerts }];
          } finally {
            m.delete();
          }
        });
        // with no view given, the one that matches the picture best
        const asked = input.view ?? 'auto';
        const views = asked === 'auto' ? ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'] : [asked];
        const tried = views.map((v) => {
          const sil = silhouette(meshes, v);
          return { view: v, sil, cmp: compareSilhouettes(subject.mask, sil) };
        });
        const best = tried.reduce((a, c) => (c.cmp.overlap > a.cmp.overlap + 1e-9 ? c : a));
        // the view chosen, drawn again as finely as the picture, so thin parts' edges are not doubled
        const view = best.view;
        const sil = silhouette(meshes, view, 512);
        const cmp = compareSilhouettes(subject.mask, sil);
        best.cmp.overlap = cmp.overlap;
        const mb = maskBox(sil.mask);
        const overlap = Math.round(cmp.overlap * 1000) / 10;
        const size = Math.max(mb.x1 - mb.x0, mb.y1 - mb.y0) * sil.mm;
        const differs = (bands: typeof cmp.rows) => bands.filter((x) => Math.abs(x.photo_mm - x.model_mm) > Math.max(0.6, 0.03 * size));
        const data = {
          picture: { number: input.image ?? defaultPicture(ctx), name: pic.name }, view,
          ...(asked === 'auto' ? { views_tried: tried.map((t) => ({ view: t.view, overlap_percent: Math.round(t.cmp.overlap * 1000) / 10 })) } : {}),
          overlap_percent: overlap,
          pass: cmp.pass,
          verdict: cmp.pass ? (overlap >= 98 ? 'a close match' : 'a close match: what overlap is missing is the edge, a pixel either way, on an outline this detailed') : overlap >= 90 ? 'close, but fix the numbered differences' : overlap >= 75 ? 'similar, with the differences below' : 'quite different: check that the view matches the picture\'s angle, then the differences below',
          differences: cmp.differences,
          photo_aspect: cmp.photo_aspect, model_aspect: cmp.model_aspect,
          model_size_mm: [r((mb.x1 - mb.x0) * sil.mm, 1), r((mb.y1 - mb.y0) * sil.mm, 1)],
          widths_that_differ: differs(cmp.rows),
          heights_that_differ: differs(cmp.columns),
          notes: subjectNotes(subject),
          next: cmp.pass
            ? 'It matches from this view. Compare from another view if the user gave another picture.'
            : 'Fix each numbered difference, largest first, then compare again. Red in the picture is material the picture has and the design lacks; blue is material the design has and the picture does not.',
          note: 'Both silhouettes are scaled to the same height, so this compares shape and proportion, not size. The design is drawn without perspective; a close photo of a deep object can differ by a few percent for that alone.',
        };
        const summary = `Compared the design with ${pic.name}: ${overlap}% overlap${cmp.pass ? ', a close match' : `, ${cmp.spots.length} difference${cmp.spots.length === 1 ? '' : 's'}`}`;
        if (input.show !== false && ctx.images !== false && canDraw()) {
          // the compared frame placed back over the picture: the subject's box matches its place there
          const pb = subject.box;
          const kx = (pb.x1 - pb.x0) / cmp.frame.photoWidth, ky = (pb.y1 - pb.y0) / cmp.diff.height;
          const fx = (x: number) => ox + pb.x0 + (x - cmp.frame.photoLeft) * kx, fy = (y: number) => oy + pb.y0 + y * ky;
          const k = (pb.y1 - pb.y0) / (mb.y1 - mb.y0);
          const mcx = (mb.x0 + mb.x1) / 2, pcx = (pb.x0 + pb.x1) / 2;
          const ring = simplifyTo(traceOutline(sil.mask), 0.8, 400).map(([x, y]) => [ox + pcx + (x - mcx) * k, oy + pb.y1 + (y - mb.y1) * k] as [number, number]);
          const xs = [ox + pb.x0, ox + pb.x1, ...ring.map((q) => q[0])], ys = [oy + pb.y0, oy + pb.y1, ...ring.map((q) => q[1])];
          const pad = Math.round(0.06 * Math.max(pb.x1 - pb.x0, pb.y1 - pb.y0));
          const crop = {
            x0: Math.max(0, Math.floor(Math.min(...xs)) - pad), y0: Math.max(0, Math.floor(Math.min(...ys)) - pad),
            x1: Math.min(full.width, Math.ceil(Math.max(...xs)) + pad), y1: Math.min(full.height, Math.ceil(Math.max(...ys)) + pad),
          };
          const overlay = {
            data: cmp.diff.data, width: cmp.diff.width, height: cmp.diff.height,
            x0: fx(0), y0: fy(0), x1: fx(cmp.diff.width), y1: fy(cmp.diff.height),
            labels: cmp.spots.map((sp) => ({ n: sp.n, x: fx(sp.cx), y: fy(sp.cy) })),
          };
          const url = await drawComparison(full, crop, [ring], ctx.capture(view, input.focus_ids), view, overlay);
          return withImage(summary, data, url, 'Left: the picture, red where it has material the design lacks, blue where the design has material it does not, numbered as in the differences, with the design\'s outline in dark blue. Right: the design rendered from the same view.');
        }
        return ok(summary, data);
      }

      case 'revolve': {
        let pts = (input.profile as Vec2[]).map(([rad, z]) => [Math.max(0, rad), z] as Vec2);
        if (input.to_axis !== false) {
          if (pts[0][0] > 0) pts = [[0, pts[0][1]], ...pts];
          if (pts[pts.length - 1][0] > 0) pts = [...pts, [0, pts[pts.length - 1][1]]];
        }
        if (pts.length < 3) throw new Error('The profile needs at least two points off the axis, or three points round a closed outline');
        const sides = input.sides && input.sides >= 3 ? (input.sides as number) : 0;
        const params = normalizeParams('revolve', {
          points: pts, angle: input.angle ?? 360, smooth: !!input.smooth,
          // a flat square to local y, which faces the front (or up when turned to y)
          ...(sides ? { sides, sides_turn: r((90 + 180 / sides) % (360 / sides), 3) } : {}),
        });
        checkBuilds('revolve', params);
        const rotation: Vec3 = input.axis === 'x' ? [0, 90, 0] : input.axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
        const id = store.apply(`Add ${input.name ?? 'turned part'}`, (d) => addPart(d, {
          shape: 'revolve', params, name: input.name ?? 'Turned part', position: input.position as Vec3, rotation, material: input.material, color: colorOf(input.color),
        }));
        const info = madeInfo(id);
        const zs = pts.map((p) => p[1]);
        info.height_mm = r(Math.max(...zs) - Math.min(...zs), 2);
        info.largest_diameter_mm = r(2 * Math.max(...pts.map((p) => p[0])), 2);
        if (sides) {
          info.sides = sides;
          info.across_flats_mm = r(2 * Math.max(...pts.map((p) => p[0])) * Math.cos(Math.PI / sides), 2);
        }
        return ok(`Added ${store.doc.nodes[id].name}`, info);
      }

      case 'loft': {
        const profiles = (input.sections as Array<{ z: number; section: ProfileSpec }>).map((s) => ({ z: s.z, points: profileOutline(s.section) }));
        const params = normalizeParams('loft', { profiles, smooth: input.smooth ?? true, wall: input.wall ?? 0, open_top: !!input.open_top });
        checkBuilds('loft', params);
        const id = store.apply(`Add ${input.name ?? 'loft'}`, (d) => addPart(d, {
          shape: 'loft', params, name: input.name ?? 'Loft', position: input.position as Vec3, rotation: input.rotation as Vec3, material: input.material, color: colorOf(input.color),
        }));
        return ok(`Added ${store.doc.nodes[id].name}`, madeInfo(id));
      }

      case 'sweep': {
        const { position, path } = relativeRoute(input.path as Vec3[]);
        const points = profileOutline(input.section as ProfileSpec);
        const size = 2 * Math.max(...points.map(([x, y]) => Math.hypot(x, y)));
        const params = normalizeParams('profile_sweep', {
          points, holes: input.holes ?? [], path, corners: input.corners ?? (input.bend_radii ? 'bend' : 'smooth'), bend_radius: input.bend_radius ?? Math.max(1, 1.5 * size), bend_radii: input.bend_radii,
        });
        checkBuilds('profile_sweep', params);
        const id = store.apply(`Add ${input.name ?? 'sweep'}`, (d) => addPart(d, {
          shape: 'profile_sweep', params, name: input.name ?? 'Sweep', position, material: input.material, color: colorOf(input.color),
        }));
        const info = madeInfo(id);
        info.route_length_mm = r(pathLength(routeOf(params, size).path), 1);
        return ok(`Added ${store.doc.nodes[id].name}`, info);
      }

      case 'pipe': {
        const { position, path } = relativeRoute(input.path as Vec3[]);
        const d0 = input.diameter as number;
        const solid = !((input.wall ?? 0) > 0);
        const params = normalizeParams('pipe', {
          path, diameter: d0, wall: input.wall ?? 0, ends: input.ends ?? 'open', corners: input.corners ?? (input.bend_radii ? 'bend' : 'smooth'), bend_radius: input.bend_radius ?? 1.5 * d0, bend_radii: input.bend_radii,
        });
        checkBuilds('pipe', params);
        const id = store.apply(`Add ${input.name ?? (solid ? 'rod' : 'pipe')}`, (d) => addPart(d, {
          shape: 'pipe', params, name: input.name ?? (solid ? 'Rod' : 'Pipe'), position, material: input.material, color: colorOf(input.color),
        }));
        const info = madeInfo(id);
        const line = routeOf(params, d0);
        info.route_length_mm = r(pathLength(line.path), 1);
        if (Number.isFinite(line.tightest)) info.tightest_bend_radius_mm = r(line.tightest, 1);
        return ok(`Added ${store.doc.nodes[id].name}`, info);
      }

      case 'run_mechanism': {
        const before = analyzeMechanism(store.doc, engine);
        const driverIds = new Set(before.drivers.map((d) => d.id));
        const batteryIds = new Set(before.batteries.map((b) => b.id));
        for (const d of input.drives ?? []) {
          if (!driverIds.has(d.id)) {
            const known = before.drivers.map((x) => `${x.id} (${x.name})`).join(', ');
            return fail('Could not change the drive', `${d.id} is not a motor, servo or fan that can run.${known ? ` These can: ${known}.` : ' The design has none; add one with add_component.'}`);
          }
          if (d.power && !['supply', 'off'].includes(d.power) && !batteryIds.has(d.power)) {
            return fail('Could not wire the motor', `${d.power} is not a battery. Use "supply", "off" or one of: ${[...batteryIds].join(', ') || '(no batteries in the design)'}.`);
          }
        }
        if (input.drives?.length || input.loads?.length) {
          store.apply('Change how the design runs', (doc) => {
            doc.run ??= { drives: {}, loads: {} };
            for (const d of input.drives ?? []) {
              const { id, ...patch } = d;
              doc.run.drives[id] = { ...doc.run.drives[id], ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
            }
            for (const l of input.loads ?? []) {
              getNode(doc, l.id);
              if (l.torque_nm > 0) doc.run.loads[l.id] = l.torque_nm;
              else delete doc.run.loads[l.id];
            }
          });
        }
        const doc = store.doc;
        const { mech: m, state: s, lacks } = whatWorks(doc, engine);
        if (input.show !== false) ctx.showRun?.();
        const nm = (v: number) => r(v, 5);
        const report = {
          motors: m.drivers.map((d) => {
            const st = s.drivers.get(d.id)!;
            return {
              id: d.id, name: d.name, kind: d.spec.kind, status: st.status, power: st.source,
              ...(d.spec.kind === 'engine' ? { power_w: r(st.watts ?? 0, 0) } : { volts_at_motor: r(st.volts, 2), current_a: r(st.amps, 3) }), speed_rpm: r(st.rpm, 1),
              torque_nm: nm(st.torque), max_torque_nm: nm(st.maxTorque),
              ...(st.airflow !== undefined ? { airflow_m3_per_h: r(st.airflow, 1) } : {}),
              ...(st.servo ? { servo: { target_deg: st.servo.target, sweep: st.servo.sweep, moving_rpm: r(st.servo.rpm, 1), moving_current_a: r(st.servo.moveAmps, 3), holding_current_a: r(st.servo.holdAmps, 3) } } : {}),
              ...(st.message ? { message: st.message } : {}),
              ...(st.warning ? { warning: st.warning } : {}),
            };
          }),
          ...(m.joints.pieces.length ? { on_joints: m.joints.pieces.map((p, i) => ({ name: p.name, bodies: p.bodies, moves: s.joints[i].by === 'none' ? 'no: nothing drives it' : saySpeed(s.joints[i]), driven_by: s.joints[i].by })) } : {}),
          turning_bodies: m.groups.filter((g) => g.bodies.length).map((g) => ({
            bodies: g.bodies,
            speed_rpm: r(s.groups[g.index].rpm, 1),
            driven_by: g.drivers.length ? `shaft of ${g.drivers.join(', ')}` : m.meshes.filter((x) => x.a === g.index || x.b === g.index).map((x) => `${x.gearA.name} meshing with ${x.gearB.name}`).join('; ') || 'nothing',
            load_nm: s.groups[g.index].load,
            ...(s.groups[g.index].maxLoad !== null ? { max_load_nm: nm(s.groups[g.index].maxLoad!) } : {}),
          })),
          battery_packs: m.packs.map((p) => ({
            batteries: p.batteries, name: p.name, nominal_v: p.volts,
            under_load_v: r(s.packs[p.index].volts, 3), current_a: r(s.packs[p.index].amps, 3),
            ...(s.packs[p.index].hours ? { lasts_hours: r(s.packs[p.index].hours!, 1) } : {}),
            ...(s.packs[p.index].warning ? { warning: s.packs[p.index].warning } : {}),
          })),
          belts: m.belts.map((b) => ({ id: b.id, name: b.name, kind: b.kind, speed_mm_s: r(Math.abs(beltSpeed(b, s)), 1), rollers: b.pulleys.map((p) => (p.group >= 0 ? m.groups[p.group].bodies : [])) })),
          ...(lacks.length ? { cannot_move_until: lacks.map((l) => l.text) } : {}),
          notes: [...m.notes, ...m.trains.filter((t) => t.jammed).map((t) => t.jammed!)],
        };
        const running = report.motors.filter((x) => x.status === 'running' || x.status === 'servo').length;
        return ok(m.drivers.length ? `Ran the design: ${running} of ${m.drivers.length} motor${m.drivers.length > 1 ? 's' : ''} turning` : s.joints.some((j) => j.speed) ? 'Ran the design: its joints move by their own drives' : lacks.length ? `It does not move: ${lacks[0].text}` : 'Nothing in the design can run', report);
      }

      case 'mount_component': {
        if (!input.component === !input.id) throw new Error('Give either component (a new one from the catalogue) or id (one already in the design).');
        const doc = store.doc;
        // A plate that an earlier mount cut is now inside the cut body: mount on that body instead.
        let on: string = input.on;
        while (getNode(doc, on).parent) on = getNode(doc, on).parent!;
        const plate = getNode(doc, on);
        const solid = engine.localSolid(doc, on);
        if (!solid) throw new Error(`${plate.name} has no geometry`);
        const W = worldMatrix(doc, on);
        const face = describeFace(faceBySide(planarFaces(solid), W, input.side as Side, input.at), W);
        let point = face.center;
        if (input.point) {
          const [px, py, pz] = input.point as Vec3;
          const [nx, ny, nz] = face.normal;
          const k = (px - face.center[0]) * nx + (py - face.center[1]) * ny + (pz - face.center[2]) * nz;
          point = [px - k * nx, py - k * ny, pz - k * nz];
        }
        const name = input.id ? getNode(doc, input.id).name : getComponent(input.component)!.name;
        let report: MountReport | undefined;
        const id = store.apply(`Mount ${name}`, (d) => {
          const cid: string = input.id ?? insertComponent(d, input.component, input.options ?? {});
          report = mountComponent(d, engine, cid, { body: on, point, normal: face.normal, spin: input.spin ?? 0 });
          return cid;
        });
        const rep = report!;
        return ok(rep.summary, {
          id,
          component: describeNode(store.doc, engine, id, true),
          plate_id: rep.plate,
          plate_thickness_mm: rep.thickness,
          fasteners: rep.hardware,
          cut: rep.holes,
          ...(rep.warnings.length ? { warnings: rep.warnings } : {}),
          suggestions: suggestionsFor(store.doc, id).map(({ id: sid, title, detail }) => ({ id: sid, title, detail })),
        });
      }

      case 'route_cable': {
        let report: RouteReport | undefined;
        if (input.id) {
          const n = getNode(store.doc, input.id);
          if (!n.route) throw new Error(`${n.name} was not made by route_cable. Give from and to to route a new cable.`);
          if (input.cable) cableType(input.cable);
          store.apply(input.cable ? `Change ${n.name} to ${cableType(input.cable).name}` : `Route ${n.name} again`, (d) => { report = rerouteCable(d, engine, input.id, input.cable); });
        } else {
          if (!input.from || !input.to) throw new Error('Give from and to (body ids), or the id of a cable to route again.');
          const top = (id: string) => topLevelOf(store.doc, getNode(store.doc, id).id);
          const cable = cableType(input.cable ?? DEFAULT_CABLE);
          store.apply(`Route ${cable.name}`, (d) => {
            report = routeCable(d, engine, {
              from: top(input.from), to: top(input.to), cable: cable.id,
              ...(input.from_point ? { fromPoint: input.from_point as Vec3 } : {}),
              ...(input.to_point ? { toPoint: input.to_point as Vec3 } : {}),
            });
          });
        }
        const rep = report!;
        const cable = cableType(store.doc.nodes[rep.routes[0]?.id]?.route?.cable ?? DEFAULT_CABLE);
        return ok(routeSummary(store.doc, rep), {
          id: rep.routes[0]?.id,
          cable: describeCable(cable),
          cables: rep.routes.map((x) => ({
            id: x.id, name: x.name, from: x.from, to: x.to, length_mm: x.length,
            tightest_bend_mm: x.minBend, bend_limit_mm: cable.bend, clips: x.clips,
            ...(x.notes.length ? { notes: x.notes } : {}),
          })),
          clip_ids: rep.clips,
          ...(rep.connected ? { run: `${store.doc.nodes[rep.connected.driver]?.name} is now powered by the pack of ${store.doc.nodes[rep.connected.battery]?.name}` } : {}),
        });
      }

      case 'check_manufacturing': {
        const doc0 = store.doc;
        const ids = [...new Set<string>((input.ids as string[] | undefined)?.length
          ? (input.ids as string[]).map((id) => topLevelOf(doc0, getNode(doc0, id).id))
          : doc0.order.filter((id) => !doc0.nodes[id].component && !doc0.nodes[id].hardware))];
        if (input.process || input.up) {
          store.apply('Set how it is made', (d) => {
            for (const id of ids) {
              const cur = makeOf(d, id);
              const up = input.up ?? (cur.up !== '+z' ? cur.up : undefined);
              getNode(d, id).make = input.process ? { process: input.process, ...(up ? { up } : {}) } : turnedMake(d, id, input.up);
            }
          });
        }
        const fixed: string[] = [];
        const missing: string[] = [];
        for (const fid of (input.fix as string[] | undefined) ?? []) {
          const body = fid.split('/')[0];
          const issue = store.doc.nodes[body] ? checkBody(store.doc, engine, body)?.issues.find((i) => i.id === fid) : undefined;
          if (!issue?.fix) { missing.push(fid); continue; }
          const fix = issue.fix;
          store.apply(fix.label, (d) => applyDfmFix(d, fix));
          fixed.push(`${fix.label}: ${fix.change}`);
        }
        const reports = ids.map((id) => checkBody(store.doc, engine, id)).filter((r): r is DfmReport => !!r);
        const r1 = (v: number) => Math.round(v * 10) / 10;
        const said = [
          ...fixed.map((f) => `${f}.`),
          ...reports.map((r) => `${r.name}: ${r.summary}.`),
        ].join(' ');
        return ok(said || 'Nothing to check.', {
          ...(fixed.length ? { fixed } : {}),
          ...(missing.length ? { not_fixed: missing.map((m) => `${m}: no such issue with a fix in the current design. Check again and use the new ids.`) } : {}),
          bodies: reports.map((r) => ({
            id: r.body, name: r.name, process: r.process,
            ...(r.process === 'print' || r.process === 'mould' ? { up: r.up } : {}),
            summary: r.summary,
            ...(r.minWall !== undefined ? { thinnest_wall_mm: r.minWall } : {}),
            ...(r.setups ? { setups_cut_from: r.setups } : {}),
            ...(r.supportArea !== undefined ? { support_area_mm2: r.supportArea } : {}),
            issues: r.issues.map((i) => ({
              id: i.id, severity: i.severity, title: i.title, detail: i.detail,
              ...(i.part ? { part: i.part } : {}),
              ...(i.at ? { at_in_body_frame: i.at.map(r1) } : {}),
              ...(i.fix ? { fix: `${i.fix.label}: ${i.fix.change}` } : {}),
            })),
          })),
        });
      }

      case 'prepare_print': {
        const doc = store.doc;
        const printable = printableBodies(doc);
        if (!printable.length) return fail('Nothing to print', 'The design has no bodies that can be printed. Library components, screws and cables are bought, not printed.');
        const def = defaultItems(doc);
        const ids = input.ids ? [...new Set((input.ids as string[]).map((i) => topLevelOf(doc, i)))] : def.items.map((i) => i.id);
        const skipped = ids.filter((id) => !printable.includes(id));
        const items: PrintItem[] = ids.filter((id) => printable.includes(id)).map((id) => ({ id, copies: input.copies ?? 1, orient: input.orient ?? 'best' }));
        if (!items.length) return fail('Nothing to print', `${skipped.map((id) => getNode(doc, id).name).join(', ')} cannot be printed: library components, screws and cables are bought, and cutting tools are not parts.`);
        const settings: PrintSettings = {
          ...DEFAULT_PRINT, ...ctx.printDefaults?.(),
          ...(def.filament ? { filament: def.filament } : {}),
          ...Object.fromEntries(Object.entries({
            printer: input.printer, filament: input.filament, quality: input.quality, infill: input.infill,
            walls: input.walls, supports: input.supports, adhesion: input.adhesion,
          }).filter(([, v]) => v !== undefined)),
        };
        const job = await preparePrint(doc, engine, items, settings, { signal });
        if (input.show !== false) ctx.showPrint?.(settings, items);
        const t = job.total;
        const said = job.layout.plates.length
          ? `${job.layout.plates.flat().length} part${job.layout.plates.flat().length === 1 ? '' : 's'} on ${job.layout.plates.length} plate${job.layout.plates.length === 1 ? '' : 's'} of the ${job.printer.name}: about ${durationText(t.seconds)} and ${Math.round(t.grams)} g of ${job.filament.name} (${formatMoney(t.cost)}).`
          : `Nothing fits on the ${job.printer.name}.`;
        return ok(said, {
          printer: { id: job.printer.id, name: job.printer.name, build_volume_mm: job.printer.bed, files: job.printer.flavor === 'bambu' ? '3MF for Bambu Studio' : 'G-code, or a 3MF for its slicer', how_to_print: job.printer.howToPrint },
          filament: job.filament.name,
          settings: { layer_mm: QUALITIES.find((q) => q.id === settings.quality)?.layer, infill: settings.infill, walls: settings.walls, supports: settings.supports, adhesion: settings.adhesion },
          plates: job.layout.plates.map((pl, i) => ({
            parts: pl.map((p) => ({
              id: p.body, name: p.copy ? `${p.name} (${p.copy + 1})` : p.name, turned: p.how,
              size_mm: p.size.map((v) => r(v, 1)), support_mm2: Math.round(p.support), on_bed_mm2: Math.round(p.base),
            })),
            ...(job.plates[i] ? {
              time: durationText(job.plates[i].stats.seconds), minutes: Math.round(job.plates[i].stats.seconds / 60),
              filament_g: r(job.plates[i].stats.grams, 1), filament_m: r(job.plates[i].stats.filament / 1000, 2), layers: job.plates[i].stats.layers,
            } : {}),
          })),
          total: { time: durationText(t.seconds), minutes: Math.round(t.seconds / 60), filament_g: r(t.grams, 1), filament_m: r(t.filament / 1000, 2), filament_cost_usd: r(t.cost, 2) },
          too_big: job.layout.tooBig.map((b) => ({ id: b.body, name: b.name, size_mm: b.size.map((v) => r(v, 1)) })),
          ...(skipped.length ? { not_printed: skipped.map((id) => getNode(doc, id).name) } : {}),
          warnings: job.warnings,
        });
      }

      case 'estimate_cost': {
        const doc = store.doc;
        if (!doc.order.length) return ok('The design is empty: there is nothing to cost.', { lines: [] });
        const q = input.quantity ?? 1;
        const memo = new Map<string, DfmReport | null>();
        const dfm = (id: string) => {
          if (!memo.has(id)) memo.set(id, checkBody(doc, engine, id));
          return memo.get(id) ?? null;
        };
        const r = estimateCost(doc, engine, q, { dfm });
        const m2 = (v: number) => Math.round(v * 100) / 100;
        const kg3 = (v: number) => Math.round(v * 1000) / 1000;
        const eachAt = Object.fromEntries(QUANTITIES.map((n) => [String(n), m2(n === r.quantity ? r.perUnit : estimateCost(doc, engine, n, { dfm }).perUnit)]));
        if (input.show) ctx.showCost?.(QUANTITIES.reduce((a, b) => (Math.abs(Math.log(b / q)) < Math.abs(Math.log(a / q)) ? b : a)));
        const said = `About ${formatMoney(r.perUnit)} each in a batch of ${r.quantity.toLocaleString('en')} (${formatMoney(r.batch)} in all), ready in about ${r.lead.days} working day${r.lead.days === 1 ? '' : 's'}, ${kg3(r.co2.total)} kg CO2e each.`;
        return ok(said, {
          quantity: r.quantity,
          usd_each: m2(r.perUnit),
          usd_batch: m2(r.batch),
          usd_one_off_setup: m2(r.setup),
          usd_each_at: eachAt,
          working_days: r.lead.days,
          ...(r.lead.what ? { waiting_on: r.lead.what } : {}),
          kg_co2e_each: { materials: kg3(r.co2.material), making: kg3(r.co2.making), bought_parts: kg3(r.co2.bought), total: kg3(r.co2.total) },
          mass_g: Math.round(r.mass * 10) / 10,
          ...(r.notes.length ? { notes: r.notes } : {}),
          lines: r.lines.map((l) => ({
            name: l.name, ids: l.ids, made_or_bought: l.kind, how: l.how, qty: l.qty,
            usd_each_piece: m2(l.unit), ...(l.setup > 0 ? { usd_one_off: m2(l.setup) } : {}),
            usd_per_assembly: m2(l.unit * l.qty + l.setup / r.quantity),
            kg_co2e_per_assembly: kg3((l.co2Material + l.co2Making + l.co2Bought) * l.qty),
            working_days: l.lead, basis: l.detail,
            ...(l.search ? { stock_search: stockSearchUrl(l.search) } : {}),
          })),
          about: 'Estimates from typical US prices, not quotes. No live stock or lead times. Carbon is cradle to gate.',
        });
      }

      case 'change_component': {
        const n = getNode(store.doc, input.id);
        if (!n.component) throw new Error(`${n.name} is not a library component.`);
        if (!input.options && !input.add && !input.remove_mount) throw new Error('Give options, add or remove_mount.');
        const said: string[] = [];
        const warnings: string[] = [];
        let added: string[] = [];
        if (input.remove_mount) {
          if (!n.mount) throw new Error(`${n.name} is not mounted.`);
          store.apply(`Remove mount of ${n.name}`, (d) => unmountComponent(d, input.id));
          said.push(`Removed the mount of ${n.name}.`);
        }
        if (input.options) {
          const opts = Object.fromEntries(Object.entries(input.options as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
          let report: MountReport | null = null;
          store.apply(`Change ${n.name}`, (d) => { report = rebuildComponent(d, engine, input.id, opts); });
          const r2 = report as MountReport | null;
          said.push(`Changed to ${store.doc.nodes[input.id].name}.`, ...(r2 ? [r2.summary] : []));
          warnings.push(...(r2?.warnings ?? []));
        }
        if (input.add) {
          let res: SuggestionResult | undefined;
          store.apply(`Add to ${n.name}`, (d) => { res = applySuggestion(d, engine, input.id, input.add); });
          said.push(res!.summary);
          warnings.push(...res!.warnings);
          added = res!.added;
        }
        const now = store.doc.nodes[input.id];
        return ok(said.join(' '), {
          id: input.id, name: now.name, options: now.component!.options,
          ...(now.mount ? { mounted_on: now.mount.plate, fasteners: now.mount.hardware.map((h) => store.doc.nodes[h]?.hardware).filter(Boolean) } : {}),
          ...(added.length ? { added: added.map((a) => describeNode(store.doc, engine, a, true)) } : {}),
          ...(warnings.length ? { warnings } : {}),
          suggestions: suggestionsFor(store.doc, input.id).map(({ id: sid, title, detail }) => ({ id: sid, title, detail })),
        });
      }

      case 'run_simulation': {
        const res = await ctx.simulate(signal);
        const v = verdict(res.safetyFactor);
        return ok(`Stress test: safety factor ${fmtSf(res.safetyFactor)}`, {
          body: res.bodyId,
          material: res.materialName,
          max_von_mises_MPa: r(res.maxStress, 2),
          max_stress_near: res.maxStressAt,
          max_displacement_mm: r(res.maxDisplacement, 4),
          max_displacement_at: res.maxDisplacementAt,
          yield_strength_MPa: res.yieldStrength,
          safety_factor: Number.isFinite(res.safetyFactor) ? r(res.safetyFactor, 2) : null,
          verdict: v.text,
          elements: res.elements,
          resolution: res.resolution,
          warnings: res.warnings,
          note: 'Linear elastic voxel estimate. Peak stresses at sharp inside corners and at the edges of fixed faces are mesh-dependent; treat them as indicative. The stress map is now shown in the viewport.',
        });
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(`${name.replace(/_/g, ' ')} failed: ${msg}`, msg);
  }
  return fail(`Unknown tool ${name}`, `Unknown tool "${name}"`);
}

function fmtSf(sf: number) {
  return Number.isFinite(sf) ? sf.toFixed(2) : 'not loaded';
}

export function materialList(): string {
  return MATERIALS.map((m) => `${m.id} (${m.name}, ${m.density} g/cm³)`).join('; ');
}

