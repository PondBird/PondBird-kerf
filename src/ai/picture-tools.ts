/**
 * The assistant's commands for working from pictures through the camera they
 * were taken with: look closer, find the camera, measure, take exact outlines,
 * compare the design with the picture from the same place, colour parts from it,
 * and tune sizes until the two match.
 */
import { z } from 'zod';
import { GeometryEngine } from '../core/kernel';
import { createDoc, topLevelOf, visibleBodies } from '../core/doc';
import { evalWith } from '../core/expr';
import { asBuilt, buildProgram, laidOn, makePart, resolvePart, resolveVars, withoutInlays, type Concrete, type ModelReport } from '../core/program';
import type { Doc, ModelProgram, PartSpec, Vec2, Vec3 } from '../core/types';
import { axesFor, cameraWords, drawModel, flattenFace, modelLines, onLine, onPlane, project, scaleCamera, sightLine, sizesAt, snapCorner, solveRobust, type DrawnMesh, type Mark, type ModelView, type PhotoCamera } from './camera';
import { angleFromStrokes, strokesOf, type FoundAngle } from './angle';
import { centreCamera, distanceTo, fitCamera, labOf, makeTarget, nudgeCamera, scoreMeshes, search, together, toLab, type Score, type Target } from './fit';
import { madePicture, plainPixels, type PictureRef } from './picture';
import { gapsInBuild } from './built-gaps';
import { everyPart, knobsOf, wayTo, type Knob } from './knobs';
import { missingDetails } from './missing';
import { evidenceOf } from './sides-check';
import { facingSide } from './sides-fit';
import { cropRound, drawPanels, gathered, type Path, type Rect, type Tag } from './sheet';
import { cleanFitted, fitShapes, type ShapeFit } from './shapefit';
import { canDraw, defaultPicture, meshesOf, ok, pickPicture, r, subjectNotes, withImage, type ToolContext, type ToolOutcome } from './toolkit';
import { cropPixels, findSubject, morph, regions, sideProfile, traceOutline, type Mask, type Pixels } from './vision';

const Num = z.union([z.number(), z.string()]);
const Px = z.array(z.number()).length(2);
const Image = z.number().int().min(1).describe('Which picture, counting from 1 (default: the latest)').optional();
const Region = z.array(z.number()).length(4).describe('Only this part of the picture: [left, top, right, bottom], as fractions 0–1 or in pixels').optional();
const BackgroundEnum = z.enum(['auto', 'light', 'dark']).describe('What is round the subject: auto (default), light or dark').optional();
const Plane = z.object({ x: Num.optional(), y: Num.optional(), z: Num.optional() });

export const pictureSchemas = {
  look_at_picture: z.object({
    image: Image,
    region: Region,
    design: z.boolean().describe('Also show the design there: its lines over the picture, and beside it a render from the same camera (needs match_camera first)').optional(),
    face: Plane.describe('Straighten a flat face instead of zooming: the plane it lies on, e.g. {"y": -20} or {"z": 30}. It is shown square on and becomes a new numbered picture with a known scale').optional(),
    rect: z.array(z.number()).length(4).describe('face: how much of the plane, in mm: [across from, up from, across to, up to] in world x and z (for y), y and z (for x) or x and y (for z)').optional(),
    details: z.boolean().describe('Show every place of details_missing from the last comparison large, the picture beside the design, with their letters').optional(),
  }),
  match_camera: z.object({
    image: Image,
    view: z.enum(['front', 'back', 'left', 'right', 'top', 'bottom']).describe('For a picture taken square on, or a drawing: the side it shows. The subject is put centred on x 0 (y 0 from the side), standing on z 0').optional(),
    turn: z.array(z.number()).min(2).max(3).describe('Your estimate for a picture taken at an angle, when no exact points can be marked: [degrees turned from the front toward its right side (negative: toward its left side), degrees from above, roll]. It is then fitted to the design if there is one').optional(),
    points: z.array(z.object({
      px: Px.describe('Where it is in the picture, pixels'),
      at: z.array(Num).length(3).describe('Where that point is on the object: world [x, y, z] in mm, numbers or expressions in sizes'),
    })).describe('The exact way for a picture taken at an angle: 6 or more corners or marks you can place both in the picture and on the object, spread out and not all in one plane').optional(),
    sizes: z.record(z.string(), z.number()).describe('points: named sizes used in at, e.g. {"W": 300, "H": 450, "D": 200}').optional(),
    solve: z.array(z.string()).describe('points: which of those sizes are unknown, to work out from the picture (their values are first guesses). At least one real size must be known').optional(),
    height_mm: z.number().describe('view or turn: how tall the subject is').optional(),
    width_mm: z.number().describe('view: how wide the subject is, instead of height_mm').optional(),
    lens_deg: z.number().describe('turn: field of view across the picture; default 30. 0 for a drawing without perspective').optional(),
    subject: z.array(Px).describe('Your outline round the whole subject, 8 to 40 points in pixels, when the background is busy or the green outline shown is not the subject. It is moved onto the exact edges, and every later command uses it').optional(),
    region: Region,
    background: BackgroundEnum,
    show: z.boolean().describe('Return the picture with the axes and points as the camera puts them (default true)').optional(),
  }),
  measure_in_picture: z.object({
    image: Image,
    points: z.array(z.object({
      px: Px,
      on: Plane.describe('What the point lies on: a plane ({"y": -20}), or a line ({"x": 40, "y": -20} for an upright edge)'),
      snap: z.boolean().describe('Move it to the exact corner nearby (default false)').optional(),
    })).min(1).describe('Points to measure, in pixels'),
  }),
  outline_in_picture: z.object({
    image: Image,
    save_as: z.string().describe('A short name; build_model then uses the outline as "@name"').optional(),
    on: Plane.describe('The plane the outline lies on, e.g. {"y": -20} for a front face there. Not needed for a square-on picture').optional(),
    points: z.array(Px).describe('Your outline round a part, in pixels, corner by corner; it is then moved onto the exact edges in the picture. Omit to take the whole subject').optional(),
    smooth: z.boolean().describe('points: the outline is a flowing curve through the points, not straight sides').optional(),
    seed: Px.describe('Instead of points: a pixel inside a part of one colour; the outline goes round that colour').optional(),
    profile: z.boolean().describe('For a round (turned) object standing up: give [radius, height] points for a revolve instead').optional(),
    snap: z.boolean().describe('points: false keeps your points as given').optional(),
    region: Region,
    background: BackgroundEnum,
    detail: z.enum(['low', 'medium', 'high']).optional(),
    show: z.boolean().describe('Return the picture with the outline on it (default true)').optional(),
  }),
  paint_from_image: z.object({
    image: Image,
    ids: z.array(z.string()).describe('Only these bodies (default: every one the picture shows)').optional(),
  }),
  refine_to_image: z.object({
    model: z.string().describe('The model from build_model (default: the last one built)').optional(),
    sizes: z.array(z.string()).describe('Named sizes to tune (default, with parts left out too: everything the pictures show)').optional(),
    parts: z.array(z.string()).describe('Parts (by ref; a group with all in it, or "group.part") whose own position and size numbers to tune').optional(),
    images: z.array(z.number().int().min(1)).describe('Pictures to match, all at once (default: every one with a camera)').optional(),
    camera: z.boolean().describe('Also let the cameras move a little (default true)').optional(),
    keep_within: z.number().describe('How far a size may change, in percent (default 40)').optional(),
    show: z.boolean().optional(),
  }),
};

// ---------------------------------------------------------------- shared

/** A region as fractions, given as fractions or pixels. */
export function regionOf(region: number[] | undefined, pic: { width: number; height: number }): number[] | undefined {
  if (!region) return undefined;
  if (region.every((v) => v <= 1.001)) return region;
  return [region[0] / pic.width, region[1] / pic.height, region[2] / pic.width, region[3] / pic.height].map((v) => Math.max(0, Math.min(1, v)));
}

interface Look { region?: number[]; background?: 'auto' | 'light' | 'dark'; ring?: Vec2[] }
/** How the subject was found when the camera was matched, for the commands after it. */
const looks = new WeakMap<PictureRef, Look>();

interface Found { mask: Mask; box: Rect; notes: string[]; clear: boolean }
const foundCache = new WeakMap<PictureRef, Map<string, Found>>();

/** The subject of a picture as a mask over the whole of it, `side` pixels at most. */
export async function subjectOf(pic: PictureRef, input: Look, side = 512): Promise<Found> {
  const look = { ...looks.get(pic), ...Object.fromEntries(Object.entries({ region: regionOf(input.region, pic), background: input.background }).filter(([, v]) => v)) } as Look;
  const key = JSON.stringify([look, side]);
  let cache = foundCache.get(pic);
  if (!cache) foundCache.set(pic, (cache = new Map()));
  const known = cache.get(key);
  if (known) return known;
  if (pic.subject && !input.region) {
    const out = knownSubject(pic, pic.subject, side);
    cache.set(key, out);
    return out;
  }
  const raw = await plainPixels(pic, side);
  if (look.ring && !input.region && !input.background) {
    const k = raw.width / pic.width, mask = fillRing(look.ring.map(([x, y]) => [x * k, y * k] as Vec2), raw.width, raw.height);
    const xs = look.ring.map((q) => q[0]), ys = look.ring.map((q) => q[1]);
    const out: Found = { mask, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], notes: [], clear: true };
    cache.set(key, out);
    return out;
  }
  const crop = cropPixels(raw, look.region);
  const s = findSubject(crop.px, { background: look.background ?? 'auto' });
  const data = new Uint8Array(raw.width * raw.height);
  const put = (m: Mask) => { for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.data[y * m.width + x]) data[(y + crop.y) * raw.width + x + crop.x] = 1; };
  put(s.mask);
  s.pieces.forEach(put);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < raw.height; y++) for (let x = 0; x < raw.width; x++) if (data[y * raw.width + x]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
  if (x1 - x0 < 6 || y1 - y0 < 6) throw new Error('No subject was found there. Give a region round it, or background "light" or "dark".');
  const f = pic.width / raw.width;
  const out: Found = {
    mask: { data, width: raw.width, height: raw.height }, box: [x0 * f, y0 * f, x1 * f, y1 * f], notes: subjectNotes(s),
    clear: s.separation > 0.4 && !(s.coverage > 0.93 && s.touchesEdge),
  };
  cache.set(key, out);
  return out;
}

/** The subject of a picture made here, where which pixels it covers is known. */
function knownSubject(pic: PictureRef, m: Mask, side: number): Found {
  const k = Math.min(1, side / Math.max(m.width, m.height)), w = Math.max(1, Math.round(m.width * k)), h = Math.max(1, Math.round(m.height * k)), data = new Uint8Array(w * h);
  let [x0, y0, x1, y1] = [w, h, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!m.data[Math.min(m.height - 1, Math.floor((y + 0.5) / k)) * m.width + Math.min(m.width - 1, Math.floor((x + 0.5) / k))]) continue;
    data[y * w + x] = 1; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  const f = pic.width / w;
  return { mask: { data, width: w, height: h }, box: [x0 * f, y0 * f, x1 * f, y1 * f], notes: [], clear: true };
}

/** The pixels inside an outline. */
function fillRing(ring: Vec2[], w: number, h: number): Mask {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const at: number[] = [], py = y + 0.5;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[j];
      if ((ay > py) !== (by > py)) at.push(((bx - ax) * (py - ay)) / (by - ay) + ax);
    }
    at.sort((a, b) => a - b);
    for (let i = 0; i + 1 < at.length; i += 2) for (let x = Math.max(0, Math.ceil(at[i] - 0.5)); x < Math.min(w, at[i + 1] - 0.5); x++) data[y * w + x] = 1;
  }
  return { data, width: w, height: h };
}

/** Connected patches of a mask where it equals `value`, each with its pixels. */
export function patches(m: Uint8Array, w: number, h: number, value: number): Array<{ pixels: number[]; touchesEdge: boolean }> {
  const { label, sizes, touches } = regions(m, w, h, value);
  const out = sizes.map((_, i) => ({ pixels: [] as number[], touchesEdge: touches[i] }));
  for (let i = 0; i < label.length; i++) if (label[i] >= 0) out[label[i]].pixels.push(i);
  return out;
}

const AXIS = ['x', 'y', 'z'] as const;
interface Flat { axis: 0 | 1 | 2; at: number; across: 0 | 1 | 2; up: 0 | 1 | 2 }
const flat = (axis: 0 | 1 | 2, at: number): Flat => ({ axis, at, across: axis === 0 ? 1 : 0, up: axis === 2 ? 1 : 2 });
const planeWords = (p: Flat) => `the plane ${AXIS[p.axis]} = ${r(p.at, 2)}, as [${AXIS[p.across]}, ${AXIS[p.up]}]`;

function numberOf(v: unknown, vars: Record<string, number>, what: string): number {
  if (typeof v === 'number') return v;
  try { return evalWith(String(v), vars); } catch (e) { throw new Error(`${what}: ${(e as Error).message}`); }
}

/** The named sizes of the design's models, for expressions in the picture commands. */
function knownSizes(doc: Doc): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of Object.values(doc.models ?? {})) { try { Object.assign(out, resolveVars(m.vars)); } catch { /* one of them does not work out */ } }
  return out;
}

function planeOf(on: Record<string, unknown> | undefined, cam: PhotoCamera, vars: Record<string, number>): Flat {
  const keys = AXIS.filter((k) => on?.[k] !== undefined && on?.[k] !== null);
  if (!keys.length) {
    // square on: the plane through the middle, facing the camera
    const k = [0, 1, 2].find((i) => Math.abs(cam.toward[i]) > 0.995);
    if (k === undefined) throw new Error('Say which plane it lies on with on, such as {"y": -20} for a front face at y −20 or {"z": 30} for a top at height 30: the picture is taken at an angle');
    return flat(k as 0 | 1 | 2, k === 2 ? cam.centre[2] : 0);
  }
  if (keys.length > 1) throw new Error('on must name one plane here: just x, y or z');
  return flat(AXIS.indexOf(keys[0]) as 0 | 1 | 2, numberOf(on![keys[0]], vars, `on.${keys[0]}`));
}

const normalOf = (p: Flat): Vec3 => [0, 1, 2].map((i) => (i === p.axis ? 1 : 0)) as Vec3;
function toPlane(cam: PhotoCamera, p: Flat, [x, y]: Vec2): Vec2 {
  const q = onPlane(cam, x, y, normalOf(p), p.at);
  if (!q) throw new Error(`the picture looks along ${planeWords(p)} edge on, so nothing can be measured on it. Use another picture or plane`);
  return [q[p.across], q[p.up]];
}
const fromPlane = (p: Flat, [a, b]: Vec2): Vec3 => { const q: Vec3 = [0, 0, 0]; q[p.axis] = p.at; q[p.across] = a; q[p.up] = b; return q; };

function cameraOf(pic: PictureRef): PhotoCamera {
  if (!pic.camera) throw new Error('This picture\'s camera is not known yet: run match_camera on it first (view for a square-on picture, points or turn for one taken at an angle).');
  return pic.camera;
}

export interface Bodies { ids: string[]; meshes: DrawnMesh[]; names: string[] }
export function bodiesOf(ctx: ToolContext, only?: string[]): Bodies {
  const { store, engine } = ctx;
  const want = only ? new Set(only.map((id) => topLevelOf(store.doc, id))) : null;
  const out: Bodies = { ids: [], meshes: [], names: [] };
  for (const id of visibleBodies(store.doc)) {
    if (want && !want.has(id)) continue;
    const m = meshesOf(engine, store.doc, [id]);
    if (!m.length) continue;
    out.ids.push(id); out.meshes.push(m[0]); out.names.push(store.doc.nodes[id].name);
  }
  return out;
}

function meshBox(meshes: DrawnMesh[]): { min: Vec3; max: Vec3; size: number } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { positions: P } of meshes) for (let i = 0; i < P.length; i++) { const k = i % 3; if (P[i] < min[k]) min[k] = P[i]; if (P[i] > max[k]) max[k] = P[i]; }
  return { min, max, size: Math.max(...[0, 1, 2].map((k) => max[k] - min[k])) };
}

export async function targetOf(pic: PictureRef, camera: PhotoCamera, side: number, look: Look = {}): Promise<{ target: Target; found: Found | null }> {
  const px = await pic.pixels(side);
  // looked for in more detail than it is compared in, so gaps between thin parts stay open
  const found = await subjectOf(pic, look, side > 400 ? 1000 : 512).catch(() => null);
  let mask: Mask | null = null;
  if (found?.clear) {
    const m = found.mask, data = new Uint8Array(px.width * px.height);
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
      data[y * px.width + x] = m.data[Math.min(m.height - 1, Math.floor(((y + 0.5) * m.height) / px.height)) * m.width + Math.min(m.width - 1, Math.floor(((x + 0.5) * m.width) / px.width))];
    }
    mask = { data, width: px.width, height: px.height };
  }
  return { target: makeTarget(px, mask, camera), found };
}

const drawing = (ctx: ToolContext, input: { show?: boolean }) => input.show !== false && ctx.images !== false && canDraw();
const numberFor = (ctx: ToolContext, image?: number) => image ?? defaultPicture(ctx);

/** The design's lines at a camera, as a wash over the picture. */
export function lineWash(v: ModelView, fade: number) {
  const lines = modelLines(v);
  const data = new Uint8Array(lines.length);
  for (let i = 0; i < lines.length; i++) data[i] = lines[i] ? 3 : 0;
  return { data, width: v.width, height: v.height, fade };
}

/** The axes from the origin as the camera sees them, with a tick every so many mm. */
function axisPaths(cam: PhotoCamera, reach: number): { paths: Path[]; tags: Tag[] } {
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => s >= reach / 4) ?? reach / 4;
  const paths: Path[] = [], tags: Tag[] = [];
  const at = (p: Vec3): Vec2 => { const q = project(cam, p); return [q[0], q[1]]; };
  ([['x', '#d32f2f'], ['y', '#2e7d32'], ['z', '#1565c0']] as const).forEach(([name, color], k) => {
    const end: Vec3 = [0, 0, 0];
    end[k] = 3 * step;
    paths.push({ pts: [at([0, 0, 0]), at(end)], color, width: 2.5 });
    tags.push({ at: at(end), label: `+${name} ${r(3 * step, 1)}`, color });
  });
  return { paths, tags };
}

// ---------------------------------------------------------------- looking closer

async function lookAtPicture(ctx: ToolContext, input: Record<string, any>): Promise<ToolOutcome> {
  const pic = pickPicture(ctx, input.image), n = numberFor(ctx, input.image);
  if (input.face) return straighten(ctx, pic, n, input);
  if (input.details) return lookAtDetails(ctx, pic, n);
  const region = regionOf(input.region, pic) ?? [0, 0, 1, 1];
  const crop: Rect = [region[0] * pic.width, region[1] * pic.height, region[2] * pic.width, region[3] * pic.height];
  if (crop[2] - crop[0] < 8 || crop[3] - crop[1] < 8) throw new Error('That region is only a few pixels across: give a larger one');
  const data = { picture: n, name: pic.name, shows_px: crop.map((v) => Math.round(v)), pixels: 'the rulers count the picture\'s own pixels, as the picture commands take them', camera: pic.camera ? 'known' : 'not matched yet' };
  if (ctx.images === false || !canDraw()) return ok(`Looked at ${pic.name}`, { ...data, note: 'Pictures cannot be shown here.' });
  const zoom = Math.max(1, Math.min(3000, (1300 / (crop[2] - crop[0])) * Math.max(pic.width, pic.height)));
  const px = await pic.pixels(Math.round(Math.min(3000, zoom)));
  const panels = [{ title: `Picture ${n}`, px, rulers: true }] as Parameters<typeof drawPanels>[0];
  if (input.design) {
    const cam = cameraOf(pic), b = bodiesOf(ctx);
    if (b.ids.length) {
      const k = Math.min(1, 1600 / Math.max(pic.width, pic.height)), v = drawModel(b.meshes, cam, Math.round(pic.width * k), Math.round(pic.height * k));
      panels.push({ title: 'With the design\'s lines', px, wash: lineWash(v, 0.35) });
      panels.push({ title: 'The design from there', url: ctx.capture({ camera: cam, crop, width: 700 }) });
    }
  }
  const url = await drawPanels(panels, crop, pic, input.design ? 1540 : 1100, input.design ? 620 : 860);
  return withImage(`Looked closer at ${pic.name}`, data, url, `Picture ${n}${input.region ? ', closer' : ''}, with rulers in its pixels.`);
}

/** Every detail that the last comparison found missing, large: the picture beside the design. */
async function lookAtDetails(ctx: ToolContext, pic: PictureRef, n: number): Promise<ToolOutcome> {
  const list = foundDetails.get(pic)?.now ?? [];
  if (!list.length) throw new Error('No details are missing by the last comparison of this picture. Run compare_with_image first, or give a region.');
  const data = { picture: n, details_missing: list.map((d) => `${d.letter}. ${d.text}`) };
  if (ctx.images === false || !canDraw()) return ok(`Looked at the details of ${pic.name}`, { ...data, note: 'Pictures cannot be shown here.' });
  const cam = cameraOf(pic), px = await pic.pixels(3000), cells: string[] = [];
  for (const d of list) {
    // each about square, so that long ones and small ones can be read alike
    const box = d.region as Rect, w = box[2] - box[0], h = box[3] - box[1], least = Math.max(w, h, 0.045 * Math.max(pic.width, pic.height)), mx = (box[0] + box[2]) / 2, my = (box[1] + box[3]) / 2;
    const wide = Math.max(w, 0.8 * least), high = Math.max(h, 0.62 * least);
    const crop: Rect = [Math.max(0, mx - wide / 2), Math.max(0, my - high / 2), Math.min(pic.width, mx + wide / 2), Math.min(pic.height, my + high / 2)];
    cells.push(await drawPanels([{ title: `${d.letter}. Picture`, px }, { title: 'The design there', url: ctx.capture({ camera: cam, crop, width: 420 }) }], crop, pic, 760, 300));
  }
  return withImage(`Looked at ${list.length} details of ${pic.name}`, data, await gathered(cells, list.length > 3 ? 2 : 1), 'Each place where the picture has detail and the design has none: left the picture, right the design, lettered as in details_missing.');
}

/** A picture as it is first shown to the assistant beside the user's own copy: the subject large, with rulers, so corners can be read off at once. */
export async function firstLook(ctx: ToolContext, n: number): Promise<string | null> {
  if (ctx.images === false || !canDraw()) return null;
  try {
    const pic = pickPicture(ctx, n);
    const found = await subjectOf(pic, {}).catch(() => null);
    const crop: Rect = found?.clear ? cropRound(found.box, pic, 0.05) : [0, 0, pic.width, pic.height];
    const px = await pic.pixels(Math.round(Math.max(600, Math.min(3000, (1300 / (crop[2] - crop[0])) * Math.max(pic.width, pic.height)))));
    return await drawPanels([{ title: `Picture ${n}`, px, rulers: true }], crop, pic, 1100, 860);
  } catch {
    return null;
  }
}

async function straighten(ctx: ToolContext, pic: PictureRef, n: number, input: Record<string, any>): Promise<ToolOutcome> {
  const cam = cameraOf(pic);
  const p = planeOf(input.face, cam, knownSizes(ctx.store.doc));
  // as seen from the camera's side of the plane
  const side = Math.sign(cam.toward[p.axis]) || 1;
  const flip = (p.axis === 0 ? 1 : p.axis === 1 ? -1 : 1) * side;
  const right: Vec3 = [0, 0, 0], up: Vec3 = [0, 0, 0];
  right[p.across] = flip; up[p.up] = 1;
  let rect = input.rect as [number, number, number, number] | undefined;
  if (!rect) {
    const f = await subjectOf(pic, input);
    const c = [[f.box[0], f.box[1]], [f.box[2], f.box[1]], [f.box[2], f.box[3]], [f.box[0], f.box[3]]].map((q) => toPlane(cam, p, q as Vec2));
    rect = [Math.min(...c.map((q) => q[0])), Math.min(...c.map((q) => q[1])), Math.max(...c.map((q) => q[0])), Math.max(...c.map((q) => q[1]))];
  }
  const [a0, b0, a1, b1] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  const w = a1 - a0, h = b1 - b0;
  if (!(w > 0 && h > 0) || Math.max(w, h) > 50 * Math.min(w, h)) throw new Error('rect must be [across from, up from, across to, up to] in mm');
  const mm = Math.max(w, h) / 1100;
  const px = await pic.pixels(2400);
  const lo = flip > 0 ? a0 : -a1;
  const out = flattenFace(px, cam, { origin: fromPlane(p, [0, 0]), right, up }, [lo, b0, lo + w, b1], mm);
  const toward: Vec3 = [0, 0, 0];
  toward[p.axis] = side;
  const made = madePicture(`${pic.name}, ${AXIS[p.axis]} = ${r(p.at, 1)} face`, out, {
    camera: { right, up, toward, centre: fromPlane(p, [(a0 + a1) / 2, (b0 + b1) / 2]), u: out.width / 2, v: out.height / 2, s: 1 / mm, k: 0, cx: out.width / 2, cy: out.height / 2, width: out.width, height: out.height },
    face: { of: pic.name, plane: { axis: AXIS[p.axis], at: p.at }, mm },
  });
  const number = ctx.addPicture?.(made);
  const data = {
    from_picture: n, new_picture: number ?? null, plane: planeWords(p), covers_mm: [r(a0, 1), r(b0, 1), r(a1, 1), r(b1, 1)], mm_per_px: r(mm, 4), size_px: [out.width, out.height],
    note: 'Only what lies on that plane is true to size; anything nearer or further is stretched.',
  };
  if (ctx.images === false || !canDraw()) return ok(`Straightened a face of ${pic.name}`, data);
  const url = await drawPanels([{ title: `Picture ${number ?? ''}: the plane ${AXIS[p.axis]} = ${r(p.at, 1)}, square on`, px: out, rulers: true }], [0, 0, out.width, out.height], made, 1100, 860);
  return withImage(`Straightened a face of ${pic.name}`, data, url, `Picture ${number ?? ''}: the face square on, with rulers in its pixels.`);
}

// ---------------------------------------------------------------- the camera

const VIEW_TURN: Record<string, [number, number]> = { front: [0, 0], right: [90, 0], back: [180, 0], left: [-90, 0], top: [0, 90], bottom: [0, -90] };

/** A camera that shows a box `height` mm tall (or `width` wide) filling the subject's box in the picture. */
function cameraAt(pic: PictureRef, box: Rect, turn: [number, number, number], size: { height?: number; width?: number }, lens: number): PhotoCamera {
  const ax = axesFor(turn[0], turn[1], turn[2]);
  const bw = box[2] - box[0], bh = box[3] - box[1];
  const a = (turn[1] * Math.PI) / 180;
  const flatOn = Math.abs(turn[1]) > 80;
  const H = size.height ?? (size.width ? (size.width * bh) / bw : 100);
  // a body about as deep as it is tall shows some of its top when seen from above
  const s = size.width && !size.height ? bw / size.width : flatOn ? bh / H : bh / (H * Math.cos(a) + 0.5 * H * Math.abs(Math.sin(a)));
  return {
    ...ax, centre: [0, 0, flatOn ? 0 : H / 2], u: (box[0] + box[2]) / 2, v: (box[1] + box[3]) / 2, s,
    k: lens > 0 ? (2 * s * Math.tan((lens * Math.PI) / 360)) / Math.max(pic.width, pic.height) : 0,
    cx: pic.width / 2, cy: pic.height / 2, width: pic.width, height: pic.height,
  };
}

const span = (pts: Vec3[]) => Math.max(...[0, 1, 2].map((k) => Math.max(...pts.map((q) => q[k])) - Math.min(...pts.map((q) => q[k]))));

/** The angle that the straight lines of the picture agree on, near an estimate; null when there are too few. */
async function angleOf(pic: PictureRef, guess: { turn: number; above: number }): Promise<(FoundAngle & { lens_deg: number }) | null> {
  const px = await pic.pixels(900), found = await subjectOf(pic, {}).catch(() => null), f = px.width / pic.width;
  let within: Uint8Array | null = null;
  const b = found?.clear ? found.box : [0, 0, pic.width, pic.height], size = f * Math.max(b[2] - b[0], b[3] - b[1]);
  if (found?.clear) {
    const m = found.mask;
    within = new Uint8Array(px.width * px.height);
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) within[y * px.width + x] = m.data[Math.min(m.height - 1, Math.floor(((y + 0.5) * m.height) / px.height)) * m.width + Math.min(m.width - 1, Math.floor(((x + 0.5) * m.width) / px.width))];
  }
  const got = angleFromStrokes(strokesOf(toLab(px), px.width, px.height, within, 0.03 * size), px.width, px.height, guess);
  return got && { ...got, lens_deg: (2 * Math.atan((got.lens * Math.max(px.width, px.height)) / 2) * 180) / Math.PI };
}

/** A camera at the angle and with the lens the picture's lines give, laid over marked points as well as they allow: for points that do not agree among themselves. */
function atLines(cam: PhotoCamera, lines: { turn: number; above: number; roll: number; lens_deg: number }, pairs: Array<{ px: Vec2; at: Vec3 }>): PhotoCamera {
  const per = (2 * Math.tan((lines.lens_deg * Math.PI) / 360)) / Math.max(cam.width, cam.height), c: PhotoCamera = { ...cam, ...axesFor(lines.turn, lines.above, lines.roll), k: cam.s * per };
  for (let round = 0; round < 8; round++) {
    const q = pairs.map((p) => project(c, p.at)), n = pairs.length, mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / n;
    const mq = [mean(q.map((v) => v[0])), mean(q.map((v) => v[1]))], mp = [mean(pairs.map((p) => p.px[0])), mean(pairs.map((p) => p.px[1]))];
    let top = 0, low = 0;
    pairs.forEach((p, i) => { for (const j of [0, 1]) { top += (q[i][j] - mq[j]) * (p.px[j] - mp[j]); low += (q[i][j] - mq[j]) ** 2; } });
    if (low > 1e-9 && top > 0) c.s *= top / low;
    c.k = c.s * per;
    const now = pairs.map((p) => project(c, p.at));
    c.u += mp[0] - mean(now.map((v) => v[0])); c.v += mp[1] - mean(now.map((v) => v[1]));
  }
  return c;
}

/** How far marked corners may turn the camera away from the picture's own straight lines, in degrees. */
const LINES_APART = 4;

interface Corrected { camera: PhotoCamera; places: Vec3[]; off: number[]; rms: number; sizes: Record<string, number>; wrong: string[] }

/**
 * Marked points at the angle the picture's lines give: the sizes given with
 * them are what was guessed, so every named size and every number in the points
 * is found again there. A number used twice, or as + and − on one axis, stays
 * one size.
 */
function correctedSizes(cam: PhotoCamera, lines: { turn: number; above: number; roll: number; lens_deg: number }, raw: Array<{ px: Vec2; at: unknown[] }>, sizes: Record<string, number>, names: string[]): Corrected {
  const vars: Array<{ name?: string; axis?: number; value: number }> = names.map((name) => ({ name, value: sizes[name] }));
  const plain = (v: unknown): number | null => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const slot = (axis: number, v: number) => {
    let i = vars.findIndex((q) => q.axis === axis && Math.abs(q.value - Math.abs(v)) < 1e-6);
    if (i < 0) i = vars.push({ axis, value: Math.abs(v) }) - 1;
    return i;
  };
  const read = raw.map((p, i) => p.at.map((v, axis) => {
    const c = plain(v);
    // nothing is the middle or the ground: it stays
    if (c !== null) { if (!c) return () => 0; const at = slot(axis, c), sign = Math.sign(c); return (q: number[]) => sign * q[at]; }
    return (q: number[]) => numberOf(v, { ...sizes, ...Object.fromEntries(names.map((k, j) => [k, q[j]])) }, `points[${i}].at[${axis}]`);
  }));
  const given = vars.map((q) => q.value), at = (i: number) => (q: number[]) => read[i].map((f) => f(q)) as Vec3;
  const start = atLines(cam, lines, raw.map((p, i) => ({ px: p.px, at: at(i)(given) })));
  const got = sizesAt(start, raw.map((p, i) => ({ px: p.px, at: at(i) })), given);
  const wrong = vars.flatMap((q, i) => (Math.abs(got.sizes[i] - q.value) > Math.max(0.08 * Math.abs(q.value), 0.01 * span(raw.map((_, k) => at(k)(given)))) ? [`${q.name ?? `${AXIS[q.axis!]} ${r(q.value, 1)}`} is about ${r(got.sizes[i], 1)}${q.name ? `, not ${r(q.value, 1)}` : ''}`] : []));
  return { camera: got.camera, places: raw.map((_, i) => at(i)(got.sizes)), off: got.off, rms: got.rms, sizes: Object.fromEntries(names.map((k, i) => [k, got.sizes[i]])), wrong };
}

/** Below this overlap a camera and a design do not belong together yet. */
const LINED_UP = 0.55;

async function matchCamera(ctx: ToolContext, input: Record<string, any>, signal?: AbortSignal): Promise<ToolOutcome> {
  const pic = pickPicture(ctx, input.image), n = numberFor(ctx, input.image);
  if (pic.face) throw new Error(`Picture ${n} is a straightened face: its camera is already known.`);
  if (input.region || input.background) looks.set(pic, { region: regionOf(input.region, pic), background: input.background });
  if (input.subject) {
    if (input.subject.length < 3) throw new Error('subject needs at least 3 points round the subject');
    const px = await pic.pixels(1200), f = px.width / pic.width;
    const ring = snapOutline(px, (input.subject as Vec2[]).map(([x, y]) => [x * f, y * f] as Vec2), 0.012 * Math.max(px.width, px.height), true);
    looks.set(pic, { ring: ring.map(([x, y]) => [x / f, y / f] as Vec2) });
  }
  const known = knownSizes(ctx.store.doc);
  const bodies = bodiesOf(ctx);
  const notes: string[] = [];
  const tags: Tag[] = [];
  let data: Record<string, unknown>;
  let reach = bodies.ids.length ? meshBox(bodies.meshes).size : 100;

  if (input.points) {
    const sizes: Record<string, number> = { ...known, ...(input.sizes ?? {}) };
    const solve = (input.solve ?? []) as string[];
    for (const k of solve) if (!(k in sizes)) throw new Error(`solve names "${k}", which has no first guess in sizes`);
    const px = await pic.pixels(1600), f = px.width / pic.width;
    const read = (p: { px: Vec2; at: unknown[] }, i: number, at: Vec2): Mark => ({
      px: at,
      at: (s) => { const vars = { ...sizes }; solve.forEach((k, j) => { vars[k] = s[j]; }); return p.at.map((v, j) => numberOf(v, vars, `points[${i}].at[${j}]`)) as Vec3; },
    });
    const raw = (input.points as Array<{ px: Vec2; at: unknown[] }>);
    const guess = solve.map((k) => sizes[k]);
    const plain = solveRobust(raw.map((p, i) => read(p, i, p.px)), pic, { sizes: guess });
    // moved to the exact corners near them, when that agrees better
    const far = 0.012 * Math.max(pic.width, pic.height);
    const snapped = raw.map((p) => { const q = snapCorner(px, [p.px[0] * f, p.px[1] * f], far * f); return [q[0] / f, q[1] / f] as Vec2; });
    let got = plain, moved = 0;
    let fixed: (Corrected & { used: number[] }) | null = null;
    try {
      const s = solveRobust(raw.map((p, i) => read(p, i, snapped[i])), pic, { sizes: guess });
      if (s.left.length < plain.left.length || (s.left.length === plain.left.length && s.rms < plain.rms)) { got = s; moved = snapped.filter((q, i) => Math.hypot(q[0] - raw[i].px[0], q[1] - raw[i].px[1]) > 0.3).length; }
    } catch { /* the marks as given stand */ }
    // again from where the camera puts each one: a mark read some pixels off its corner still finds it
    const wide = 0.022 * Math.max(pic.width, pic.height);
    for (let round = 0; round < 3; round++) {
      const near = raw.map((p, i): Vec2 => {
        const q = project(got.camera, read(p, i, p.px).at(got.sizes));
        if (Math.hypot(q[0] - p.px[0], q[1] - p.px[1]) > 1.6 * wide) return p.px;
        const c = snapCorner(px, [q[0] * f, q[1] * f], (round ? 0.6 : 1) * far * f);
        return Math.hypot(c[0] / f - p.px[0], c[1] / f - p.px[1]) > 1.6 * wide ? p.px : [c[0] / f, c[1] / f];
      });
      let next: typeof got;
      try { next = solveRobust(raw.map((p, i) => read(p, i, near[i])), pic, { sizes: guess }); } catch { break; }
      if (next.left.length > got.left.length || (next.left.length === got.left.length && next.rms >= 0.98 * got.rms)) break;
      got = next;
      moved = near.filter((q, i) => Math.hypot(q[0] - raw[i].px[0], q[1] - raw[i].px[1]) > 0.3).length;
    }
    pic.camera = got.camera;
    pic.judged = undefined;
    pic.exact = pic.marked = raw.length - got.left.length >= 6 && got.rms <= 0.006 * Math.max(pic.width, pic.height);
    pic.cornered = true;
    pic.known = undefined;
    {
      const w = cameraWords(got.camera), lines = await angleOf(pic, { turn: w.turned_deg, above: w.from_above_deg });
      const apart = lines?.sure ? Math.max(Math.abs(lines.turn - w.turned_deg), Math.abs(lines.above - w.from_above_deg)) : 0, used = raw.flatMap((_, i) => (got.left.includes(i) ? [] : [i]));
      // corners that all lie to the pixel are right with their sizes; otherwise the sizes given with them are guesses, and wrong ones turn the camera
      const sound = pic.exact && used.length >= 7 && got.rms <= 0.001 * Math.max(pic.width, pic.height);
      if (lines?.sure && used.length >= 4 && (!pic.exact || (!sound && apart > Math.max(LINES_APART, lines.unsure)))) {
        const guessed = { ...sizes };
        solve.forEach((k, i) => { guessed[k] = got.sizes[i]; });
        const named = Object.keys(input.sizes ?? {});
        const at = (from: Vec2[]) => correctedSizes(got.camera, lines, used.map((i) => ({ px: from[i], at: raw[i].at })), guessed, named);
        const one = at(raw.map((p) => p.px)), two = at(snapped), best = two.rms < one.rms ? two : one;
        if (!pic.exact || best.rms <= 0.01 * Math.max(pic.width, pic.height)) {
          fixed = { ...best, used };
          Object.assign(sizes, best.sizes);
          got = { ...got, camera: best.camera, sizes: solve.map((k) => best.sizes[k] ?? guessed[k]), off: best.off, rms: best.rms, other: undefined, unsure: solve.map(() => 0) };
          pic.camera = best.camera;
          notes.push(`${pic.exact ? `These points agree with each other only from an angle the picture was not taken from (turned ${w.turned_deg}°, ${w.from_above_deg}° from above)` : 'The points do not agree well enough with each other to give the angle'}, so it was measured from the straight lines in the picture instead: turned ${r(lines.turn, 1)}°, ${r(lines.above, 1)}° from above. It stays so whatever you draw or build; draw_sides then finds the exact place and size.`);
          if (best.wrong.length) notes.push(`Sizes given with the points that the picture does not have: ${best.wrong.slice(0, 10).join('; ')}. Draw and build with these measured sizes, not with the ones you gave: points_at says where every point really is.`);
          pic.exact = true; pic.marked = false;
        } else notes.push(`These points give an angle of ${w.turned_deg}° turned, ${w.from_above_deg}° from above, but the picture's own straight lines run as from ${r(lines.turn, 1)}°, ${r(lines.above, 1)}°: check that no point is on the wrong corner.`);
      }
    }
    keepOutlines(ctx, n, got.camera);
    const vars = { ...sizes };
    solve.forEach((k, i) => { vars[k] = got.sizes[i]; });
    const place = (i: number): Vec3 => fixed?.places[fixed.used.indexOf(i)] ?? read(raw[i], i, raw[i].px).at(got.sizes);
    for (const i of got.left) {
      const q = project(got.camera, place(i));
      notes.push(`Point ${i + 1} at [${raw[i].px.map((v) => Math.round(v)).join(', ')}] does not agree with the others, which put it at [${Math.round(q[0])}, ${Math.round(q[1])}]. It was left out: check it was read off the rulers and is that corner.`);
    }
    const offs = raw.map((p, i) => { const q = project(got.camera, place(i)); return Math.hypot(q[0] - p.px[0], q[1] - p.px[1]); });
    const worst = [...offs.keys()].filter((i) => !got.left.includes(i)).sort((a, b) => offs[b] - offs[a])[0];
    const big = 0.012 * Math.max(pic.width, pic.height);
    if (got.rms > big && !pic.exact) notes.push(`The points do not agree well (${r(got.rms, 1)} px off on average, point ${worst + 1} by ${r(offs[worst], 1)}): one is likely placed on the wrong corner, or a size is wrong. Look closer and correct it.`);
    if (got.other) notes.push(`It could also be read as turned ${got.other.turned_deg}°, ${got.other.from_above_deg}° from above. Add a point off the plane of the others if this looks wrong.`);
    const all = raw.map((_, i) => place(i));
    all.forEach((at, i) => { const q = project(got.camera, at); tags.push({ at: [q[0], q[1]], label: String(i + 1) }); });
    const vague = solve.flatMap((k, i) => (got.unsure[i] === Infinity ? [`${k} (nothing here shows it)`] : got.unsure[i] > 0.12 * Math.max(Math.abs(got.sizes[i]), 0.1 * span(all)) ? [`${k} (±${r(got.unsure[i], 1)})`] : []));
    if (vague.length) notes.push(`Known only roughly from these points: ${vague.join(', ')}. Add a point that depends on it, or judge it from its proportions.`);
    reach = span(all);
    data = {
      ...(fixed ? { sizes: Object.fromEntries(Object.entries(fixed.sizes).map(([k, v]) => [k, r(v, 1)])), points_at: all.map((p) => p.map((v) => r(v, 1))) } : solve.length ? { sizes: Object.fromEntries(solve.map((k, i) => [k, r(got.sizes[i], 1)])) } : {}),
      average_off_px: r(got.rms, 1), points_off_px: (fixed ? offs : got.off).map((v) => r(v, 1)), ...(got.left.length ? { left_out: got.left.map((i) => i + 1) } : {}), ...(moved ? { snapped_to_corners: moved } : {}),
    };
  } else {
    const found = await subjectOf(pic, input);
    notes.push(...found.notes);
    const size = { height: input.height_mm as number | undefined, width: input.width_mm as number | undefined };
    let camera: PhotoCamera;
    const kept = !input.view && !input.turn && !!pic.exact && !!pic.camera && bodies.ids.length > 0;
    if (input.view || input.turn) { pic.exact = pic.marked = pic.cornered = false; pic.known = input.turn && (size.height || size.width) ? size : undefined; }
    if (input.view) camera = cameraAt(pic, found.box, [...VIEW_TURN[input.view], 0], size, 0);
    else if (input.turn) {
      // the picture's own lines first: an angle judged by eye is often well off
      const lines = await angleOf(pic, { turn: input.turn[0], above: input.turn[1] });
      if (lines?.sure) {
        camera = cameraAt(pic, found.box, [lines.turn, lines.above, lines.roll], size, lines.lens_deg);
        pic.exact = pic.cornered = true;
        const off = Math.max(Math.abs(lines.turn - input.turn[0]), Math.abs(lines.above - input.turn[1]));
        notes.push(`The angle was measured from the straight lines in the picture: turned ${r(lines.turn, 1)}°, ${r(lines.above, 1)}° from above${off > 2 ? ` (your estimate was ${input.turn[0]}°, ${input.turn[1]}°)` : ''}. It stays so whatever you draw or build. Only the size in mm comes from height_mm or width_mm.`);
      } else {
        camera = cameraAt(pic, found.box, [input.turn[0], input.turn[1], input.turn[2] ?? 0], size, input.lens_deg ?? 30);
        pic.cornered = !!lines && lines.share > 0.55;
      }
    }
    else if (pic.camera && bodies.ids.length) camera = pic.camera;
    else throw new Error('Say how the picture was taken: view for a square-on one, points for exact corners, or turn for your estimate of the angle.');
    if (input.view) pic.judged = undefined;
    else if (input.turn) pic.judged = pic.exact ? undefined : camera.toward;
    let fit: Score | null = null;
    if (bodies.ids.length && !(input.view && (size.height || size.width))) {
      const { target } = await targetOf(pic, camera, 220, input);
      if (!target.mask) notes.push('The subject does not stand out from the background, so the camera could not be fitted to the design: give subject, your outline round it, or points.');
      else if (kept) {
        fit = scoreMeshes(bodies.meshes, target, camera);
        notes.push(fit.overlap < LINED_UP
          ? `The measured camera was kept, but the design covers only ${r(100 * fit.overlap, 0)}% of the subject from there: its size or place does not agree with ${pic.marked ? 'the coordinates you gave the points. Move or resize the design to them, or mark the points again' : 'it. Move or resize the design'}.`
          : 'The angle was measured in the picture, which is surer than a rough design, so it was kept. Where the design is off, change the design.');
      }
      else {
        camera = centreCamera(bodies.meshes, target, camera);
        if (pic.exact) fit = scoreMeshes(bodies.meshes, target, camera);
        else if (!input.view) {
          const got = await fitCamera(bodies.meshes, target, camera, { evals: 420, ms: 9000, signal }, !!input.turn, pic.judged);
          camera = got.camera; fit = got.score;
          if (fit.overlap < LINED_UP && !input.turn) {
            // lost: from the angle it had, set over the subject afresh
            const w = cameraWords(pic.camera!), again = cameraAt(pic, found.box, [w.turned_deg, w.from_above_deg, 0], { height: meshBox(bodies.meshes).max[2] - Math.min(0, meshBox(bodies.meshes).min[2]) }, 30);
            const second = await fitCamera(bodies.meshes, target, centreCamera(bodies.meshes, target, again), { evals: 420, ms: 9000, signal }, true);
            if (second.score.total < got.score.total) { camera = second.camera; fit = second.score; }
          }
          if (fit.overlap < LINED_UP) notes.push(`The design does not line up with the picture from any angle near this one (${r(100 * fit.overlap, 0)}% overlap). Mark points, or give turn again; if the angle is right, main parts are missing or far off.`);
        }
      }
    }
    pic.camera = camera;
    keepOutlines(ctx, n, camera);
    data = { subject_px: found.box.map((v) => Math.round(v)), ...(fit ? { overlap_with_design_percent: r(100 * fit.overlap, 1) } : {}) };
    if (input.turn && !pic.exact) notes.push(pic.cornered
      ? 'This angle is only your estimate, often 5 to 20° out, which makes every length and depth wrong, and the straight lines in the picture do not settle it by themselves. Do not go on with it: the object has straight edges, so give points, 6 or more corners read off the rulers with look_at_picture.'
      : 'This angle is only your estimate. If the object has corners or marks, give points instead: read 6 or more off the rulers. Otherwise build the main shapes, then run match_camera on this picture again (no other settings) to line it up with them.');
  }
  const words = cameraWords(pic.camera!);
  const out = { picture: n, camera: words, ...data, notes };
  const summary = `Matched the camera of ${pic.name}`;
  if (!drawing(ctx, input)) return ok(summary, out);
  const px = await pic.pixels(1200);
  const ax = axisPaths(pic.camera!, reach);
  const seen = await subjectOf(pic, {}).catch(() => null);
  if (seen) {
    const f = pic.width / seen.mask.width;
    ax.paths.unshift({ pts: traceOutline(seen.mask).map(([x, y]) => [x * f, y * f] as Vec2), closed: true, color: '#00a152', width: 1.5 });
    if (!seen.clear) notes.push('The subject does not stand out clearly from the background: if the green outline is not round it, give subject, your own outline round it.');
  }
  const wash = bodies.ids.length ? lineWash(drawModel(bodies.meshes, pic.camera!, px.width, px.height), 0) : undefined;
  const url = await drawPanels([{ title: `Picture ${n} with the axes${bodies.ids.length ? ' and the design\'s lines' : ''}`, px, paths: ax.paths, tags: [...ax.tags, ...tags], wash }], [0, 0, pic.width, pic.height], pic, 1000, 760);
  return withImage(summary, out, url, 'The world axes from [0, 0, 0] as the camera sees them (+x right end, +y back, +z up), with the marked points; green: the subject as it was found. If the axes do not lie along the object, the camera is wrong.');
}

// ---------------------------------------------------------------- measuring

async function measureInPicture(ctx: ToolContext, input: Record<string, any>): Promise<ToolOutcome> {
  const pic = pickPicture(ctx, input.image), cam = cameraOf(pic), vars = knownSizes(ctx.store.doc);
  const px = await pic.pixels(1600), f = px.width / pic.width;
  const got = (input.points as Array<{ px: Vec2; on: Record<string, unknown>; snap?: boolean }>).map((p, i) => {
    let at = p.px;
    if (p.snap) { const q = snapCorner(px, [at[0] * f, at[1] * f], 0.012 * Math.max(px.width, px.height)); at = [q[0] / f, q[1] / f]; }
    const keys = AXIS.filter((k) => p.on[k] !== undefined);
    const val = (k: string) => numberOf(p.on[k], vars, `points[${i}].on.${k}`);
    if (keys.length === 1) {
      const a = AXIS.indexOf(keys[0]) as 0 | 1 | 2, fl = flat(a, val(keys[0]));
      return { px: at.map((v) => r(v, 1)), at: fromPlane(fl, toPlane(cam, fl, at)).map((v) => r(v, 1)) as Vec3 };
    }
    if (keys.length === 2) {
      const free = [0, 1, 2].find((k) => !keys.includes(AXIS[k]))!;
      const base: Vec3 = [0, 0, 0], dir: Vec3 = [0, 0, 0];
      keys.forEach((k) => { base[AXIS.indexOf(k)] = val(k); });
      dir[free] = 1;
      const q = onLine(cam, at[0], at[1], base, dir);
      return { px: at.map((v) => r(v, 1)), at: q.point.map((v) => r(v, 1)) as Vec3, off_the_line_px: r(q.off, 1) };
    }
    throw new Error(`points[${i}].on must give one of x, y, z (a plane) or two (a line)`);
  });
  const between = got.slice(1).map((p, i) => ({ from: i + 1, to: i + 2, mm: r(Math.hypot(...[0, 1, 2].map((k) => p.at[k] - got[i].at[k])), 1), by: [0, 1, 2].map((k) => r(p.at[k] - got[i].at[k], 1)) }));
  return ok(`Measured ${got.length} point${got.length === 1 ? '' : 's'} in ${pic.name}`, { points: got, ...(between.length ? { between } : {}) });
}

// ---------------------------------------------------------------- outlines

/** The area of one colour round a pixel, stopping at edges. */
export function floodRegion(px: Pixels, seed: Vec2): Mask {
  const { width: w, height: h } = px, lab = toLab(px);
  // a little smoothing, so grain does not stop it
  const soft = new Float32Array(lab.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0, k = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s += lab[3 * (yy * w + xx) + c]; k++; } }
    soft[3 * (y * w + x) + c] = s / k;
  }
  const at = Math.min(h - 1, Math.max(0, Math.round(seed[1] - 0.5))) * w + Math.min(w - 1, Math.max(0, Math.round(seed[0] - 0.5)));
  const out = new Uint8Array(w * h), queue = [at], mean = [soft[3 * at], soft[3 * at + 1], soft[3 * at + 2]];
  out[at] = 1;
  const gap = (i: number, a: ArrayLike<number>, j: number) => Math.hypot(0.7 * (soft[3 * i] - a[3 * j]), soft[3 * i + 1] - a[3 * j + 1], soft[3 * i + 2] - a[3 * j + 2]);
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q], x = i % w, y = (i - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy, j = yy * w + xx;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h || out[j]) continue;
      if (gap(j, soft, i) > 3.2 || gap(j, mean, 0) > 24) continue;
      out[j] = 1;
      queue.push(j);
      const k = 1 / Math.min(queue.length, 4000);
      for (let c = 0; c < 3; c++) mean[c] += k * (soft[3 * j + c] - mean[c]);
    }
  }
  // the edge pixels it stopped short of, then small gaps closed and openings filled
  const grown = morph(morph(out, w, h, 2, true), w, h, 1, false);
  const filled = Uint8Array.from(grown);
  for (const reg of patches(grown, w, h, 0)) if (!reg.touchesEdge) for (const i of reg.pixels) filled[i] = 1;
  return { data: filled, width: w, height: h };
}

/**
 * An outline drawn roughly round something, moved onto the edges in the
 * picture: each side is laid along the strongest edge near it, and the corners
 * go where the sides now cross.
 */
export function snapOutline(px: Pixels, ring: Vec2[], reach: number, smooth: boolean): Vec2[] {
  const { width: w, height: h } = px, lab = toLab(px);
  const look = (x: number, y: number, c: number) => {
    const fx = Math.max(0, Math.min(w - 1.001, x - 0.5)), fy = Math.max(0, Math.min(h - 1.001, y - 0.5));
    const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy, i = 3 * (iy * w + ix) + c, dx = ix + 1 < w ? 3 : 0, dy = iy + 1 < h ? 3 * w : 0;
    return (lab[i] * (1 - tx) + lab[i + dx] * tx) * (1 - ty) + (lab[i + dy] * (1 - tx) + lab[i + dx + dy] * tx) * ty;
  };
  let line = ring;
  if (smooth) {
    // a flowing curve through the points
    line = ring.flatMap((p1, i) => {
      const n = ring.length, p0 = ring[(i + n - 1) % n], p2 = ring[(i + 1) % n], p3 = ring[(i + 2) % n];
      const steps = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / Math.max(3, reach / 2)));
      return Array.from({ length: steps }, (_, k) => {
        const t = k / steps, q = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
        return [q(p0[0], p1[0], p2[0], p3[0]), q(p0[1], p1[1], p2[1], p3[1])] as Vec2;
      });
    });
  }
  const R = Math.max(2, reach), step = 0.5;
  /** The strongest edge along the normal at a point: how far out, and how strong. */
  const edgeAt = (x: number, y: number, nx: number, ny: number) => {
    let best = 0, off = 0;
    for (let d = -R; d <= R; d += step) {
      let g = 0;
      for (let c = 0; c < 3; c++) g = Math.max(g, Math.abs(look(x + (d + 1) * nx, y + (d + 1) * ny, c) - look(x + (d - 1) * nx, y + (d - 1) * ny, c)));
      const m = g * (1 - 0.45 * (d / R) ** 2);
      if (m > best) { best = m; off = d; }
    }
    return { off, strength: best };
  };
  const n = line.length;
  if (smooth) {
    const off = line.map((p, i) => {
      const a = line[(i + n - 1) % n], b = line[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = (b[1] - a[1]) / l, ny = -(b[0] - a[0]) / l, e = edgeAt(p[0], p[1], nx, ny);
      return { nx, ny, d: e.strength > 5 ? e.off : NaN };
    });
    // each move is the middle one of its neighbours', so one stray edge does not make a spike
    const mid = off.map((_, i) => { const near = [-3, -2, -1, 0, 1, 2, 3].map((k) => off[(i + k + n) % n].d).filter((d) => !Number.isNaN(d)).sort((a, b) => a - b); return near.length > 2 ? near[near.length >> 1] : 0; });
    const even = mid.map((_, i) => (mid[(i + n - 1) % n] + 2 * mid[i] + mid[(i + 1) % n]) / 4);
    return line.map((p, i) => [p[0] + even[i] * off[i].nx, p[1] + even[i] * off[i].ny] as Vec2);
  }
  const sides = line.map((a, i) => {
    const b = line[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / (L || 1), uy = (b[1] - a[1]) / (L || 1), nx = uy, ny = -ux;
    const hits: Array<[number, number, number]> = [];
    const m = Math.max(5, Math.min(60, Math.round(L / 3)));
    // not too near its ends, where the next side's edge is
    for (let k = 0; k < m; k++) { const t = L * (0.1 + (0.8 * (k + 0.5)) / m), e = edgeAt(a[0] + t * ux, a[1] + t * uy, nx, ny); if (e.strength > 5) hits.push([t, e.off, e.strength]); }
    let d0 = 0, d1 = 0, good = 0;
    // the straight line most of the hits agree on
    for (let i0 = 0; i0 < hits.length; i0 += Math.max(1, hits.length >> 4)) for (let j0 = i0 + 1; j0 < hits.length; j0 += Math.max(1, hits.length >> 4)) {
      const [t1, o1] = hits[i0], [t2, o2] = hits[j0];
      if (t2 - t1 < 0.2 * L) continue;
      const g = (o2 - o1) / (t2 - t1), c = o1 - g * t1;
      if (Math.abs(g) > 0.2) continue;
      const w0 = hits.reduce((s, [t, o, z]) => s + (Math.abs(c + g * t - o) < 1.3 ? Math.min(z, 25) : 0), 0);
      if (w0 > good) { good = w0; d0 = c; d1 = g; }
    }
    const inl = hits.filter(([t, o]) => Math.abs(d0 + d1 * t - o) < 1.5);
    if (good && inl.length >= 0.4 * m) {
      let sw = 0, st = 0, so = 0, stt = 0, sto = 0;
      for (const [t, o] of inl) { sw++; st += t; so += o; stt += t * t; sto += t * o; }
      const den = sw * stt - st * st;
      if (Math.abs(den) > 1e-6) { d1 = (sw * sto - st * so) / den; d0 = (so - d1 * st) / sw; }
    } else { d0 = 0; d1 = 0; }
    return { p: [a[0] + d0 * nx, a[1] + d0 * ny] as Vec2, q: [b[0] + (d0 + d1 * L) * nx, b[1] + (d0 + d1 * L) * ny] as Vec2 };
  });
  return line.map((c, i) => {
    const s = sides[(i + n - 1) % n], t = sides[i];
    const [ax, ay] = s.p, [bx, by] = s.q, [cx, cy] = t.p, [dx, dy] = t.q;
    const den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
    const l = Math.hypot(bx - ax, by - ay) * Math.hypot(dx - cx, dy - cy);
    const mid: Vec2 = [(bx + cx) / 2, (by + cy) / 2];
    if (Math.abs(den) < 0.12 * l) return mid;
    const k = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den;
    const q: Vec2 = [ax + k * (bx - ax), ay + k * (by - ay)];
    return Math.hypot(q[0] - c[0], q[1] - c[1]) < 2.2 * R ? q : mid;
  });
}

const signedArea = (p: Vec2[]) => p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) / 2;

const shapeWords = (f: ShapeFit, mm: number) => (f.shape === 'circle' ? `a circle ⌀${r(2 * f.r! * mm, 1)}`
  : f.shape === 'rectangle' ? `a rectangle ${r(f.w! * mm, 1)} × ${r(f.h! * mm, 1)}`
    : f.shape === 'rounded rectangle' ? `a rectangle ${r(f.w! * mm, 1)} × ${r(f.h! * mm, 1)} with corners of radius ${r(f.r! * mm, 1)}`
      : f.shape === 'slot' ? `a slot ${r(f.w! * mm, 1)} × ${r(f.h! * mm, 1)}`
        : f.shape === 'regular polygon' ? `${f.sides} equal sides, ⌀${r(2 * f.r! * mm, 1)} across corners` : f.shape);

/** The part of a camera that projecting through it needs, to keep with an outline. */
const eyeOf = (c: PhotoCamera) => ({ right: c.right, up: c.up, toward: c.toward, centre: c.centre, u: c.u, v: c.v, s: c.s, k: c.k, cx: c.cx, cy: c.cy });

/** Outlines taken from a picture go with its camera when that is found better. */
export function keepOutlines(ctx: ToolContext, n: number, cam: PhotoCamera): void {
  const of = Object.entries(ctx.store.doc.outlines ?? {}).filter(([, o]) => o.seen?.picture === n);
  if (!of.length) return;
  ctx.store.apply('Line up outlines with their picture', (d) => { for (const [k, o] of of) d.outlines![k] = { ...o, seen: { ...o.seen!, ...eyeOf(cam) } }; });
}

async function outlineInPicture(ctx: ToolContext, input: Record<string, any>): Promise<ToolOutcome> {
  const pic = pickPicture(ctx, input.image), cam = cameraOf(pic), n = numberFor(ctx, input.image);
  const notes: string[] = [];
  const angled = ![0, 1, 2].some((i) => Math.abs(cam.toward[i]) > 0.995);
  if (!input.on && angled && !input.save_as) throw new Error('The picture is taken at an angle: say which plane the outline lies on with on, such as {"y": -20} for a front face there, or give save_as to use it as an inlay\'s outline on a curved surface');
  let p: Flat;
  if (!input.on && angled) {
    // only how the picture sees it matters then: any plane that faces it does for the numbers
    const k = [0, 1, 2].reduce((m, i) => (Math.abs(cam.toward[i]) > Math.abs(cam.toward[m]) ? i : m), 0) as 0 | 1 | 2;
    p = flat(k, cam.centre[k]);
    notes.push(`No plane was given, so the sizes in mm are only right on ${planeWords(p)}. As the outline of an inlay ("on" a part) it lands exactly where this picture shows it.`);
  } else if (!input.on && pic.face) p = flat(AXIS.indexOf(pic.face.plane.axis) as 0 | 1 | 2, pic.face.plane.at);
  else p = planeOf(input.on, cam, knownSizes(ctx.store.doc));
  const loose = { low: 2.2, medium: 1, high: 0.6 }[(input.detail ?? 'medium') as 'low' | 'medium' | 'high'];
  let outer: Vec2[], holes: Vec2[][] = [], mask: Mask | null = null, f = 1;
  if (input.points) {
    if (input.points.length < 3) throw new Error('points must go round the part: at least 3');
    const px = await pic.pixels(1600);
    f = px.width / pic.width;
    const ring = (input.points as Vec2[]).map(([x, y]) => [x * f, y * f] as Vec2);
    const got = input.snap === false ? ring : snapOutline(px, ring, 0.011 * Math.max(px.width, px.height), !!input.smooth);
    outer = got.map(([x, y]) => [x / f, y / f] as Vec2);
    if (input.snap !== false) { const by = got.map((q, i) => (input.smooth ? 0 : Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]) / f)); if (Math.max(...by) > 0) notes.push(`Your points were moved onto the edges by up to ${r(Math.max(...by), 1)} px.`); }
  } else {
    if (input.seed) {
      const px = await pic.pixels(900);
      f = px.width / pic.width;
      mask = floodRegion(px, [input.seed[0] * f, input.seed[1] * f]);
      const share = mask.data.reduce((s, v) => s + v, 0) / mask.data.length;
      if (share < 0.0004) throw new Error('Only a few pixels round that seed have its colour: pick a pixel further inside the part, or give points');
      if (share > 0.6) notes.push('That colour spreads over most of the picture, so the outline is probably not the part. Give points round it instead.');
    } else {
      const found = await subjectOf(pic, input, 900);
      mask = found.mask; f = mask.width / pic.width;
      notes.push(...found.notes);
    }
    const tol = Math.max(0.5, Math.min(3, 0.0045 * Math.max(...mask ? [mask.width, mask.height] : [1])) * loose);
    outer = cleanFitted(traceOutline(mask), { closed: true, tol }).points.map(([x, y]) => [x / f, y / f] as Vec2);
    // openings right through it
    const m = mask;
    const box = { x0: 0, y0: 0, x1: m.width, y1: m.height };
    for (const reg of patches(m.data, m.width, m.height, 0)) {
      if (reg.touchesEdge || reg.pixels.length < 0.0006 * (box.x1 * box.y1)) continue;
      const hm: Mask = { data: new Uint8Array(m.data.length), width: m.width, height: m.height };
      for (const i of reg.pixels) hm.data[i] = 1;
      holes.push(cleanFitted(traceOutline(hm), { closed: true, tol: Math.min(tol, 1.5) }).points.map(([x, y]) => [x / f, y / f] as Vec2));
    }
  }
  const mmOf = (ring: Vec2[]) => ring.map((q) => toPlane(cam, p, q).map((v) => r(v, 2)) as Vec2);
  let points: Vec2[], axisAt = 0;
  if (input.profile) {
    if (p.up !== 2) throw new Error('profile is for a round object standing up, seen from the side: use a plane x or y through its axis');
    let m = mask;
    if (!m) {
      // the points as a filled shape
      const W = 700, k = W / pic.width;
      m = fillRing(outer.map(([x, y]) => [x * k, y * k] as Vec2), W, Math.round(pic.height * k)); f = k;
    }
    const prof = sideProfile(m);
    let bottom = 0;
    for (let y = m.height - 1; y >= 0 && !bottom; y--) for (let x = 0; x < m.width; x++) if (m.data[y * m.width + x]) { bottom = y + 1; break; }
    axisAt = toPlane(cam, p, [prof.axis / f, bottom / f])[0];
    const half = prof.points.map(([rad, up]) => {
      const a = toPlane(cam, p, [(prof.axis - rad) / f, (bottom - up) / f]), b = toPlane(cam, p, [(prof.axis + rad) / f, (bottom - up) / f]);
      return [Math.abs(b[0] - a[0]) / 2, (a[1] + b[1]) / 2] as Vec2;
    });
    // seen from above, its round ends reach past the true ends by the part of the circle that shows
    const tilt = Math.abs(cam.toward[2]) / Math.max(0.2, Math.hypot(cam.toward[0], cam.toward[1]));
    let lo = 0, hi = half.length - 1;
    const z0 = half[0][1], z1 = half[hi][1];
    if (tilt > 0.05) {
      while (lo < hi && half[lo][1] - z0 < half[lo][0] * tilt) lo++;
      while (hi > lo && z1 - half[hi][1] < half[hi][0] * tilt) hi--;
      if (hi - lo < 3) { lo = 0; hi = half.length - 1; } else notes.push('The round ends that show because it is seen from above were taken off.');
    }
    const kept = half.slice(lo, hi + 1);
    const size = Math.max(...kept.map((q) => q[0])) * 2;
    points = cleanFitted(kept, { closed: false, tol: Math.max(0.0035 * size * loose, 0.4 / cam.s) }).points.map(([a, b]) => [r(Math.max(0, a), 2), r(b, 2)] as Vec2);
    if (prof.lopsided > 0.12) notes.push('One side reaches out further than the other over part of its height (a handle or spout); the profile follows the nearer side, so make the extra piece as its own part.');
    holes = [];
  } else points = mmOf(outer);
  const openings = input.profile ? [] : holes.map(mmOf);
  if (!input.profile && signedArea(points) < 0) points.reverse();
  const xs = points.map((q) => q[0]), ys = points.map((q) => q[1]);
  const lo: Vec2 = [Math.min(...xs), Math.min(...ys)], hi: Vec2 = [Math.max(...xs), Math.max(...ys)];
  // the plain shape it is, if it is one, measured on the plane
  let is: string | undefined;
  if (!input.profile) {
    const W = 260 / Math.max(hi[0] - lo[0], hi[1] - lo[1]);
    const ring = points.map(([a, b]) => [(a - lo[0]) * W + 4, (hi[1] - b) * W + 4] as Vec2);
    const mw = Math.ceil((hi[0] - lo[0]) * W) + 8, mh = Math.ceil((hi[1] - lo[1]) * W) + 8;
    const m: Mask = { data: new Uint8Array(mw * mh), width: mw, height: mh };
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [ax, ay] = ring[i], [bx, by] = ring[j]; if ((ay > y + 0.5) !== (by > y + 0.5) && x + 0.5 < ((bx - ax) * (y + 0.5 - ay)) / (by - ay) + ax) c = !c; } if (c) m.data[y * mw + x] = 1; }
    try {
      const fit = fitShapes(m, cleanFitted(traceOutline(m), { closed: true, tol: 1 }));
      if (fit.best) is = `${shapeWords(fit.best, 1 / W)}, centred at [${r((fit.best.cx - 4) / W + lo[0], 1)}, ${r(hi[1] - (fit.best.cy - 4) / W, 1)}]${fit.best.angle && Math.abs(fit.best.angle) > 0.5 ? `, turned ${r(-fit.best.angle, 1)}°` : ''}`;
    } catch { /* no plain shape */ }
  }
  const name = input.save_as as string | undefined;
  if (name) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw new Error('save_as must be a short name of letters, digits, _ or -');
    ctx.store.apply(`Save the outline ${name}`, (d) => { d.outlines = { ...(d.outlines ?? {}), [name]: { points, holes: openings, ...(input.profile ? {} : { seen: { picture: n, rings: [outer, ...holes].map((ring) => ring.map(([x, y]) => [r(x, 1), r(y, 1)] as Vec2)), ...eyeOf(cam) } }) } }; });
  }
  const data = {
    picture: n, ...(name ? { saved_as: `@${name}` } : {}), measured_on: input.profile ? 'the plane through its axis, as [radius, height]' : planeWords(p),
    ...(input.profile ? { axis_at: r(axisAt, 1) } : {}), from_mm: lo.map((v) => r(v, 1)), to_mm: hi.map((v) => r(v, 1)), size_mm: [r(hi[0] - lo[0], 1), r(hi[1] - lo[1], 1)],
    ...(is ? { matches: is } : {}), point_count: points.length, ...(openings.length ? { openings: openings.length } : {}),
    ...(name && points.length > 24 ? {} : { points: points.length > 60 ? points.filter((_, i) => i % Math.ceil(points.length / 60) === 0) : points }), notes,
  };
  const summary = `Took ${input.profile ? 'the profile' : 'an outline'} from ${pic.name}`;
  if (!drawing(ctx, input)) return ok(summary, data);
  const back = (q: Vec2): Vec2 => { const s = project(cam, fromPlane(p, q)); return [s[0], s[1]]; };
  const rings = input.profile ? [[...points.map(([a, b]) => back([axisAt + a, b])), ...[...points].reverse().map(([a, b]) => back([axisAt - a, b]))]] : [points, ...openings].map((q) => q.map(back));
  const all = rings.flat();
  const crop = cropRound([Math.min(...all.map((q) => q[0])), Math.min(...all.map((q) => q[1])), Math.max(...all.map((q) => q[0])), Math.max(...all.map((q) => q[1]))], pic, 0.12, 60);
  const url = await drawPanels([{ title: `Picture ${n}: the outline${name ? ` @${name}` : ''}`, px: await pic.pixels(2000), paths: rings.map((pts) => ({ pts, color: '#1f6fff', closed: true })), rulers: true }], crop, pic, 900, 700);
  return withImage(summary, data, url, 'The picture with the outline taken, in blue, and rulers in its pixels.');
}

// ---------------------------------------------------------------- comparing through the camera

interface Spot { kind: 'picture' | 'model'; x: number; y: number; thick: number; area: number }

/** Where the design and the subject differ by more than a hair: the thickest places. */
function spotsOf(v: ModelView, mask: Uint8Array, least: number): { spots: Spot[]; both: number; either: number } {
  const { width: w, height: h } = v;
  let both = 0, either = 0;
  const spots: Spot[] = [];
  for (const kind of ['picture', 'model'] as const) {
    const m = new Uint8Array(w * h), off = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) {
      const a = v.id[i] >= 0, b = !!mask[i];
      if (kind === 'picture') { if (a && b) both++; if (a || b) either++; }
      m[i] = (kind === 'picture' ? b && !a : a && !b) ? 1 : 0;
      off[i] = m[i] ? 0 : 1;
    }
    const d = distanceTo(off, w, h, 1e4);
    for (const reg of patches(m, w, h, 1)) {
      let deep = 0, at = -1;
      for (const i of reg.pixels) if (d[i] > deep) { deep = d[i]; at = i; }
      const thick = 2 * deep - 1;
      if (thick >= least) spots.push({ kind, x: (at % w) + 0.5, y: Math.floor(at / w) + 0.5, thick, area: reg.pixels.length });
    }
  }
  spots.sort((a, b) => b.thick * Math.sqrt(b.area) - a.thick * Math.sqrt(a.area));
  return { spots, both, either };
}

/** The part of the design showing nearest a pixel. */
function nearestPart(v: ModelView, x: number, y: number): number {
  for (let R = 0; R < Math.max(v.width, v.height); R++) for (let k = -R; k <= R; k++) for (const [dx, dy] of [[k, -R], [k, R], [-R, k], [R, k]]) {
    const xx = Math.floor(x) + dx, yy = Math.floor(y) + dy;
    if (xx >= 0 && yy >= 0 && xx < v.width && yy < v.height && v.id[yy * v.width + xx] >= 0) return yy * v.width + xx;
  }
  return -1;
}

/** The colours each part covers in the picture: its main one, and a second when a good share is clearly another. */
function partColours(v: ModelView, px: Pixels, mask: Uint8Array | null, parts: number) {
  const { width: w, height: h } = v;
  const list: number[][] = Array.from({ length: parts }, () => []);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = v.id[i];
    if (m < 0 || (mask && !mask[i]) || v.id[i - 1] !== m || v.id[i + 1] !== m || v.id[i - w] !== m || v.id[i + w] !== m) continue;
    list[m].push(i);
  }
  const rgb = (i: number) => [px.data[4 * i], px.data[4 * i + 1], px.data[4 * i + 2]];
  return list.map((at) => {
    if (at.length < 12) return null;
    const main = (from: number[]) => {
      // the lit side of it, without its highlights
      const by = from.map((i) => { const c = rgb(i); return [0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2], i]; }).sort((a, b) => a[0] - b[0]);
      const some = by.slice(Math.floor(0.45 * by.length), Math.ceil(0.85 * by.length)).map((q) => rgb(q[1]));
      return [0, 1, 2].map((c) => { const s = some.map((q) => q[c]).sort((a, b) => a - b); return s[s.length >> 1]; });
    };
    // two groups by hue, so a shadow is not a second colour
    const labs = at.map((i) => { const c = rgb(i); return labOf(c[0], c[1], c[2]); });
    let a = labs[0], b = labs[0], best = -1;
    const mean = [0, 1, 2].map((c) => labs.reduce((s, q) => s + q[c], 0) / labs.length);
    for (const q of labs) { const d = Math.hypot(0.4 * (q[0] - mean[0]), q[1] - mean[1], q[2] - mean[2]); if (d > best) { best = d; a = q; } }
    best = -1;
    for (const q of labs) { const d = Math.hypot(0.4 * (q[0] - a[0]), q[1] - a[1], q[2] - a[2]); if (d > best) { best = d; b = q; } }
    let ca = [...a], cb = [...b], side: boolean[] = [];
    for (let it = 0; it < 6; it++) {
      side = labs.map((q) => Math.hypot(0.4 * (q[0] - ca[0]), q[1] - ca[1], q[2] - ca[2]) <= Math.hypot(0.4 * (q[0] - cb[0]), q[1] - cb[1], q[2] - cb[2]));
      const sum = (t: boolean) => { const l = labs.filter((_, i) => side[i] === t); return l.length ? [0, 1, 2].map((c) => l.reduce((s, q) => s + q[c], 0) / l.length) : null; };
      ca = sum(true) ?? ca; cb = sum(false) ?? cb;
    }
    const nA = side.filter(Boolean).length, share = Math.min(nA, at.length - nA) / at.length;
    const gap = Math.hypot(0.4 * (ca[0] - cb[0]), ca[1] - cb[1], ca[2] - cb[2]);
    const bigA = nA >= at.length / 2;
    const group = at.filter((_, i) => side[i] === bigA), other = at.filter((_, i) => side[i] !== bigA);
    const hex = (c: number[]) => `#${c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
    const two = gap > 22 && share > 0.12;
    return { pixels: at.length, color: hex(main(two ? group : at)), ...(two ? { second: { color: hex(main(other)), share, at: other[other.length >> 1] } } : {}) };
  });
}

/** How far each part's inside edges are from the picture's: the small move that lines them up best. */
function partShifts(v: ModelView, t: Target, parts: number): Array<{ part: number; dx: number; dy: number; gain: number } | null> {
  const { width: w, height: h } = v, R = 7;
  const edges: number[][] = Array.from({ length: parts }, () => []);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = v.id[i];
    if (m < 0) continue;
    // where this part passes in front of another one
    if ([i - 1, i + 1, i - w, i + w].some((j) => v.id[j] >= 0 && v.id[j] !== m && v.depth[j] < v.depth[i] - 1e-3)) edges[m].push(i);
  }
  return edges.map((e, part) => {
    if (e.length < 24) return null;
    const cost = (dx: number, dy: number) => {
      let s = 0;
      for (const i of e) { const x = (i % w) + dx, y = Math.floor(i / w) + dy; s += x < 0 || y < 0 || x >= w || y >= h ? t.far : Math.min(5, t.lines[y * w + x]); }
      return s / e.length;
    };
    const now = cost(0, 0);
    let best = { v: now, dx: 0, dy: 0 };
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const c = cost(dx, dy) + 0.03 * Math.hypot(dx, dy); if (c < best.v) best = { v: c, dx, dy }; }
    return Math.hypot(best.dx, best.dy) >= 3 && best.v < 0.62 * now && best.v < 1.6 ? { part, dx: best.dx, dy: best.dy, gain: now - best.v } : null;
  });
}

function whereWords(x: number, y: number, box: Rect): string {
  const a = (x - box[0]) / Math.max(1, box[2] - box[0]), b = (y - box[1]) / Math.max(1, box[3] - box[1]);
  const v = b < 0.3 ? 'top' : b > 0.7 ? 'bottom' : '', s = a < 0.3 ? 'left' : a > 0.7 ? 'right' : '';
  return v && s ? `${v} ${s}` : v || s || 'middle';
}

/** Compares the design with a picture through the picture's own camera. */
export async function compareThrough(ctx: ToolContext, input: Record<string, any>, given?: Bodies): Promise<ToolOutcome> {
  const pic = pickPicture(ctx, input.image), cam = cameraOf(pic), n = numberFor(ctx, input.image);
  const b = given ?? bodiesOf(ctx, input.focus_ids);
  if (!b.ids.length) throw new Error('The design has no visible bodies to compare.');
  const called = (k: number) => (b.ids[k] ? `${b.names[k]} (${b.ids[k]})` : b.names[k]);
  const { target: t, found } = await targetOf(pic, cam, 560, { region: input.region, background: input.background });
  const v = drawModel(b.meshes, cam, t.w, t.h);
  const score = scoreMeshes(b.meshes, t);
  const f = pic.width / t.w;
  const size = meshBox(b.meshes).size;
  const differences: string[] = [], inside: string[] = [], notes: string[] = [...(found?.notes ?? [])];
  const doc = ctx.store.doc;
  const world = (i: number, x: number, y: number): Vec3 => {
    // at the depth of the design there
    const c = scaleCamera(cam, t.w, t.h), Z = i >= 0 ? v.depth[i] : 0, { from, dir } = sightLine(c, x, y);
    const k = dirDot(dir, c.toward), z0 = dirDot([from[0] - c.centre[0], from[1] - c.centre[1], from[2] - c.centre[2]], c.toward);
    const s = Math.abs(k) > 1e-6 ? (Z - z0) / k : 0;
    return [0, 1, 2].map((q) => r(from[q] + s * dir[q], 1)) as Vec3;
  };
  const mmAt = (i: number) => { const c = scaleCamera(cam, t.w, t.h); return (1 - c.k * (i >= 0 ? v.depth[i] : 0)) / c.s; };
  let overlap = 0, close = 0, pass = true;
  const tags: Tag[] = [];
  const wash = lineWash(v, 0.45);
  const box = (found?.box ?? [0, 0, pic.width, pic.height]).map((q) => q / f) as Rect;
  const sub = Math.max(box[2] - box[0], box[3] - box[1]);
  if (t.mask) {
    for (let i = 0; i < wash.data.length; i++) if (!wash.data[i] && (v.id[i] >= 0) !== !!t.mask[i]) wash.data[i] = v.id[i] >= 0 ? 2 : 1;
    const { spots, both, either } = spotsOf(v, t.mask, Math.max(3, 0.011 * sub));
    overlap = either ? both / either : 0;
    spots.slice(0, 9).forEach((s, k) => {
      const i = s.kind === 'model' ? Math.floor(s.y) * t.w + Math.floor(s.x) : nearestPart(v, s.x, s.y);
      const mm = r(s.thick * mmAt(i), 1), part = i >= 0 ? called(v.id[i]) : 'the design', at = world(i, s.x, s.y);
      differences.push(`${k + 1}. ${whereWords(s.x, s.y, box)}: ${s.kind === 'model' ? `${part} is outside the picture's outline by up to ${mm} mm` : `the picture has something up to ${mm} mm thick, next to ${part}, that the design lacks`}, near ${JSON.stringify(at)} (pixel [${Math.round(s.x * f)}, ${Math.round(s.y * f)}]).`);
      tags.push({ at: [s.x * f, s.y * f], label: String(k + 1), color: '#111111' });
    });
    // thin objects are mostly edge: what lies within a pixel or so of the outline counts as matching
    const drawn = Uint8Array.from(v.id, (q) => (q >= 0 ? 1 : 0)), near = Math.max(1.5, 0.004 * sub);
    const toDrawn = distanceTo(drawn, t.w, t.h, near + 1), toSubject = distanceTo(t.mask, t.w, t.h, near + 1);
    let off = 0;
    for (let i = 0; i < drawn.length; i++) if (drawn[i] ? !t.mask[i] && toSubject[i] > near : t.mask[i] && toDrawn[i] > near) off++;
    close = either ? 1 - off / either : 0;
    pass = close >= 0.98 && overlap >= 0.9 && !spots.some((s) => s.thick > 0.022 * sub);
  } else notes.push('The subject does not stand out from the background, so outlines could not be compared: go by the picture beside the render.');
  for (const s of partShifts(v, t, b.ids.length)) {
    if (!s) continue;
    const mm = mmAt(v.id.indexOf(s.part));
    const dirs = [Math.abs(s.dx) >= 1 ? `${r(Math.abs(s.dx) * mm, 1)} mm to the ${s.dx > 0 ? 'right' : 'left'}` : '', Math.abs(s.dy) >= 1 ? `${r(Math.abs(s.dy) * mm, 1)} mm ${s.dy > 0 ? 'lower' : 'higher'}` : ''].filter(Boolean).join(' and ');
    inside.push(`${called(s.part)}: its edges are about ${dirs} in the picture.`);
  }
  const px = await pic.pixels(560);
  const cols = partColours(v, px, t.mask, b.ids.length);
  if (!pic.drawn) cols.forEach((c, k) => {
    if (!c) return;
    if (c.second) inside.push(`${called(k)} covers two colours in the picture, ${c.color} and ${c.second.color} (${Math.round(100 * c.second.share)}%, round pixel [${Math.round((c.second.at % t.w) * f)}, ${Math.round(Math.floor(c.second.at / t.w) * f)}]): there may be another part or detail there.`);
    const own = colourNow(doc, b.ids[k]);
    if (own) { const p = rgbOf(own), q = rgbOf(c.color), A = labOf(p[0], p[1], p[2]), B = labOf(q[0], q[1], q[2]); if (Math.hypot(0.6 * (A[0] - B[0]), A[1] - B[1], A[2] - B[2]) > 26) inside.push(`${called(k)} is ${own}, and the picture shows ${c.color}: paint_from_image colours the parts.`); }
  });
  // what the picture has inside the outline and the design has nothing for; and daylight between parts that belong together
  if (input.leave_out?.length) notes.push(...leaveOut(pic, input.leave_out));
  // the largest are listed; the rest are counted, so that working through the list shows
  const unbuilt = pic.drawn || (input.region as unknown) || t.mask === null || overlap < 0.6 ? [] : (await detailsMissing(pic, cam, { ids: b.ids, names: b.names.map((_, k) => called(k)), meshes: b.meshes }, 40)).filter((d) => !isLeft(pic, d.region)), details = unbuilt.slice(0, 8);
  if (!given && !input.region && !input.focus_ids) foundDetails.set(pic, { now: details.map((d, k) => ({ ...d, letter: LETTERS[k] })), left: foundDetails.get(pic)?.left ?? [] });
  const leftOut = pic.drawn ? [] : foundDetails.get(pic)?.left ?? [];
  const side = given || pic.drawn || input.focus_ids || !ctx.sides?.now ? null : facingSide(ctx.sides.now.shapes, cam);
  const gaps = given || pic.drawn || input.focus_ids ? [] : gapsInBuild(doc, ctx.engine, side ? { shapes: ctx.sides!.now!.shapes, side } : null).slice(0, 8);
  if (gaps.length) pass = false;
  for (const [k, d] of details.entries()) tags.push({ at: d.at, label: LETTERS[k], color: '#a30d6d' });
  const hidden = b.ids.flatMap((_, k) => (v.id.includes(k) ? [] : [called(k)]));
  const closer = pass ? [] : worstPlaces(v, t, wash.data, sub, f, pic);
  const data = {
    picture: n, ...(pic.drawn ? { drawn: 'a side you drew, partly guessed: the user\'s own pictures count for more' } : {}), through: 'the picture\'s own camera', camera: cameraWords(cam),
    ...(gaps.length ? { gaps_to_close: gaps } : {}),
    ...(t.mask ? { overlap_percent: r(100 * overlap, 1), matching_within_a_pixel_percent: r(100 * close, 1) } : {}), pass, differences,
    ...(closer.length ? { look_closer: closer.map((region) => ({ image: n, region, design: true })) } : {}),
    ...(inside.length ? { inside } : {}), ...(details.length ? { details_missing: details.map((d, k) => `${LETTERS[k]}. ${d.text}`), ...(unbuilt.length > details.length ? { smaller_details_not_listed: unbuilt.length - details.length } : {}), about_the_details: 'The picture has lines there that nothing in the design explains: ribs, teeth, screws, seams, mounts, vents, steps. Look at them all (look_at_picture with "details": true) and add what is really there, as shapes of the right kind and size. What is only shadow, dirt or shine goes in leave_out of the next compare_with_image, with its letter and why.' } : {}), ...(leftOut.length ? { left_out: leftOut.map((q) => q.why) } : {}), ...(hidden.length ? { not_seen_from_here: hidden.slice(0, 12) } : {}),
    lines_match_percent: r(100 * (1 - score.lines), 0), notes, design_size_mm: r(size, 1),
  };
  const summary = `Compared with ${pic.name}: ${t.mask ? `${r(100 * overlap, 0)}% overlap` : 'side by side'}`;
  if (!drawing(ctx, input)) return ok(summary, data);
  const big = await pic.pixels(1600);
  // the subject and the design both in the frame
  let [x0, y0, x1, y1] = [box[0], box[1], box[2], box[3]];
  for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) if (v.id[y * t.w + x] >= 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  const crop = cropRound([x0 * f, y0 * f, x1 * f, y1 * f], pic);
  const url = await drawPanels([
    { title: `Picture ${n}`, px: big },
    { title: 'Design, same camera', url: ctx.capture({ camera: cam, crop, width: 760 }, input.focus_ids) },
    { title: 'Red: missing, blue: too much', px: big, wash, tags },
  ], crop, pic, 1540, 640);
  return withImage(summary, data, url, 'Left: the picture. Middle: the design from the same camera. Right: the picture with the design\'s lines over it; red is in the picture only, blue in the design only, numbered as in differences; the letters are details_missing. Look for missing details and wrong shapes inside the outline too.');
}

const LETTERS = 'ABCDEFGHIJ';

/** For each picture, the details its last comparison found missing, and those the assistant looked at and left out, with why. */
interface FoundDetail { letter: string; text: string; at: Vec2; region: number[] }
const foundDetails = new WeakMap<PictureRef, { now: FoundDetail[]; left: Array<{ region: number[]; why: string }> }>();

/** Puts away the details that the assistant says are nothing to build; returns a word on letters that were not there. */
function leaveOut(pic: PictureRef, list: Array<{ detail: string; why: string }>): string[] {
  const at = foundDetails.get(pic) ?? { now: [], left: [] }, notes: string[] = [];
  for (const { detail, why } of list) {
    const letter = detail.trim().charAt(0).toUpperCase(), d = at.now.find((q) => q.letter === letter);
    if (!d) notes.push(`There was no detail ${letter} in the last comparison, so leave_out did nothing for it.`);
    else at.left.push({ region: d.region, why });
  }
  foundDetails.set(pic, at);
  return notes;
}

/** Whether a detail lies in a place that was looked at and left out. */
const isLeft = (pic: PictureRef, region: number[]) => (foundDetails.get(pic)?.left ?? []).some((q) => {
  const [a, b, c, d] = region, w = Math.min(c, q.region[2]) - Math.max(a, q.region[0]), h = Math.min(d, q.region[3]) - Math.max(b, q.region[1]);
  // the same place and about the same size: one inside a larger one is another detail
  return w > 0 && h > 0 && w * h > 0.45 * ((c - a) * (d - b) + (q.region[2] - q.region[0]) * (q.region[3] - q.region[1]) - w * h);
});

/** The details of a picture that the design has nothing for, in words, with the place of each. */
export async function detailsMissing(pic: PictureRef, cam: PhotoCamera, b: Bodies, most = 8): Promise<Array<{ text: string; at: Vec2; region: number[] }>> {
  const e = await evidenceOf(pic, cam, b), f = pic.width / e.w;
  return missingDetails(e, most).map((m) => {
    const region = m.region.map((v, k) => Math.round(v * (k % 2 ? pic.height : pic.width))), i = Math.floor(m.at[1]) * e.w + Math.floor(m.at[0]);
    const { from, dir } = sightLine(e.cam, m.at[0], m.at[1]), Z = e.view.id[i] >= 0 ? e.view.depth[i] : 0, k = (Z - dirDot([0, 1, 2].map((q) => from[q] - e.cam.centre[q]), e.cam.toward)) / dirDot(dir, e.cam.toward), mm = (1 - e.cam.k * Z) / e.cam.s;
    return { at: [m.at[0] * f, m.at[1] * f] as Vec2, region, text: `on ${b.names[m.part]}: about ${r(m.size[0] * mm, 0)} × ${r(m.size[1] * mm, 0)} mm of detail round ${JSON.stringify([0, 1, 2].map((q) => r(from[q] + k * dir[q], 0)))}, region ${JSON.stringify(region)}` };
  });
}

/** Up to two parts of the picture, in its pixels, where the design differs most from it for their size: places to look at closer. */
function worstPlaces(v: ModelView, t: Target, wash: Uint8Array, sub: number, f: number, pic: { width: number; height: number }): number[][] {
  const { w, h } = t, sum = new Float64Array((w + 1) * (h + 1)), lines = modelLines(v);
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      // outside or missing counts in full; a line of the design with none near it in the picture, half
      row += wash[i] === 1 || wash[i] === 2 ? 1 : lines[i] && (!t.mask || t.mask[i]) && t.lines[i] > 2.5 ? 0.5 : 0;
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  const side = Math.max(24, Math.round(0.3 * sub)), step = Math.max(2, Math.round(side / 8)), W = Math.min(side, w), H = Math.min(side, h);
  const all: { x: number; y: number; n: number }[] = [];
  for (let y = 0; y <= h - H; y += step) for (let x = 0; x <= w - W; x += step) all.push({ x, y, n: sum[(y + H) * (w + 1) + x + W] - sum[y * (w + 1) + x + W] - sum[(y + H) * (w + 1) + x] + sum[y * (w + 1) + x] });
  all.sort((a, b) => b.n - a.n);
  // of the windows that hold about as much, the one with it in the middle
  const count = (x: number, y: number) => sum[(y + 1) * (w + 1) + x + 1] - sum[y * (w + 1) + x + 1] - sum[(y + 1) * (w + 1) + x] + sum[y * (w + 1) + x];
  const offCentre = (p: { x: number; y: number }) => {
    let n = 0, cx = 0, cy = 0;
    for (let y = p.y; y < p.y + H; y++) for (let x = p.x; x < p.x + W; x++) { const c = count(x, y); if (c) { n += c; cx += c * x; cy += c * y; } }
    return n ? Math.hypot(cx / n - p.x - W / 2, cy / n - p.y - H / 2) : Infinity;
  };
  const out: typeof all = [];
  while (out.length < 2) {
    const free = all.filter((p) => out.every((q) => Math.abs(q.x - p.x) >= 0.8 * W || Math.abs(q.y - p.y) >= 0.8 * H));
    if (!free.length || free[0].n < 0.01 * W * H) break;
    const near = free.filter((p) => p.n >= 0.75 * free[0].n).slice(0, 60).map((p) => ({ p, off: offCentre(p) })).sort((a, b) => a.off - b.off);
    out.push(near[0].p);
  }
  return out.map((p) => [Math.max(0, Math.round(p.x * f)), Math.max(0, Math.round(p.y * f)), Math.min(pic.width, Math.round((p.x + W) * f)), Math.min(pic.height, Math.round((p.y + H) * f))]);
}

const dirDot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function colourNow(doc: Doc, id: string): string | null { const c = doc.nodes[id]?.color; return c && /^#[0-9a-f]{6}$/i.test(c) ? c : null; }

async function paintFromImage(ctx: ToolContext, input: Record<string, any>): Promise<ToolOutcome> {
  const pic = pickPicture(ctx, input.image), cam = cameraOf(pic);
  const all = bodiesOf(ctx), only = input.ids ? new Set((input.ids as string[]).map((id) => topLevelOf(ctx.store.doc, id))) : null;
  const { target: t } = await targetOf(pic, cam, 700);
  const v = drawModel(all.meshes, cam, t.w, t.h);
  const cols = partColours(v, await pic.pixels(700), t.mask, all.ids.length);
  const set = all.ids.flatMap((id, k) => (cols[k] && (!only || only.has(id)) ? [{ id, name: all.names[k], color: cols[k]!.color }] : []));
  if (!set.length) throw new Error('None of those bodies shows in the picture from its camera.');
  ctx.store.apply('Colour parts from the picture', (d) => {
    for (const s of set) d.nodes[s.id].color = s.color;
    // the models keep the colour too, so a rebuild does not lose it
    for (const m of Object.values(d.models ?? {})) for (const p of m.parts) {
      const mine = m.made[p.ref as string]?.ids ?? [];
      const hit = set.find((s) => mine.includes(s.id));
      if (hit && mine.length === 1 && !p.parts) { p.color = hit.color; asBuilt(d, m, p.ref as string); }
    }
  });
  const left = all.ids.filter((id) => !set.some((s) => s.id === id) && (!only || only.has(id))).map((id) => all.names[all.ids.indexOf(id)]);
  return ok(`Coloured ${set.length} part${set.length === 1 ? '' : 's'} from ${pic.name}`, { painted: set, ...(left.length ? { not_seen: left } : {}) });
}

// ---------------------------------------------------------------- tuning sizes

/** What moving a size to its limit must be worth in the match: the model's own sizes count for something where the picture is unclear. */
const SIZE_PULL = 0.05;
/** How many numbers are tuned at once. */
const MOST_KNOBS = 30;

async function refineToImage(ctx: ToolContext, input: Record<string, any>, signal?: AbortSignal): Promise<ToolOutcome> {
  const { store } = ctx, doc = store.doc;
  const names = Object.keys(doc.models ?? {});
  const name = input.model ?? names[names.length - 1];
  const program = doc.models?.[name];
  if (!program) throw new Error(names.length ? `There is no model "${name}": use ${names.join(', ')}` : 'refine_to_image tunes a model made with build_model: build one first');
  const list = ctx.pictures?.() ?? [];
  const nums = (input.images as number[] | undefined) ?? list.map((_, i) => i + 1).filter((i) => list[i - 1].camera && !list[i - 1].face);
  const pics = nums.map((i) => pickPicture(ctx, i));
  if (!pics.length) throw new Error('No picture has its camera matched yet: run match_camera first');
  const vars0 = resolveVars(program.vars);
  const whole = meshBox(bodiesOf(ctx).meshes), size = whole.size;
  const share = Math.max(0.02, Math.min(3, (input.keep_within ?? 40) / 100));
  const askedSizes = input.sizes as string[] | undefined, askedParts = input.parts as string[] | undefined;
  // nothing named: everything, except the sizes the whole design was given
  const anything = !askedSizes?.length && !askedParts?.length;
  const given = (v: number) => [0, 1, 2].some((i) => Math.abs(whole.max[i] - whole.min[i] - v) < 0.002 * size);
  let knobs: Knob[] = [];
  for (const k of askedSizes ?? (anything ? Object.keys(program.vars) : [])) {
    const v = program.vars[k];
    if (v === undefined) throw new Error(`The model has no size called "${k}" (it has ${Object.keys(program.vars).join(', ') || 'none'})`);
    if (typeof v !== 'number') { if (anything) continue; throw new Error(`"${k}" is worked out from other sizes: tune those instead`); }
    if (anything && given(v)) continue;
    const reach = Math.max(share * Math.abs(v), v === 0 ? 0.08 * size : 0.008 * size);
    knobs.push({ name: k, start: v, step: reach / 6, lo: v > 0 ? Math.max(0.03 * v, v - reach) : v - reach, hi: v + reach, put: (p, x) => { p.vars[k] = r(x, 2); } });
  }
  const refs = anything ? everyPart(program.parts) : [...new Set((askedParts ?? []).flatMap((ref) => {
    // a group stands for itself and what is in it
    const got = wayTo(program.parts, ref);
    return got ? [ref, ...everyPart((got.part.parts as PartSpec[] | undefined) ?? []).map((q) => `${ref}.${q}`)] : [ref];
  }))];
  for (const ref of refs) {
    const got = wayTo(program.parts, ref);
    if (!got) { if (anything) continue; throw new Error(`The model has no part "${ref}" (it has ${everyPart(program.parts).join(', ')})`); }
    const top = String(got.top.ref), inGroup = got.path.length > 0;
    const own = inGroup && program.made[top]?.ids.length ? meshBox(meshesOf(ctx.engine, doc, program.made[top].ids)).size : size;
    knobs.push(...knobsOf(got.part, top, got.path, ref, { size: own, share, vars: vars0, top: whole.max[2] }));
  }
  knobs = knobs.filter((k, i) => knobs.findIndex((q) => q.name === k.name) === i);
  if (!knobs.length) throw new Error('Nothing here can be tuned: name sizes that are plain numbers, or parts with their own numbers');

  // everything else in the design stays as it is
  const mine = new Set(Object.values(program.made).flatMap((m) => m.ids));
  const others = bodiesOf(ctx).ids.filter((id) => !mine.has(id));
  const fixed = others.flatMap((id) => meshesOf(ctx.engine, doc, [id]));
  const engine = new GeometryEngine();
  const cache = new Map<string, DrawnMesh[] | null>();
  const below = new Map<string, Set<string>>();
  let builds = 0;
  // parts that do not build as they are stay out of it
  const broken = new Set(program.parts.map((p) => p.ref as string).filter((ref) => !program.made[ref]?.ids.length));
  const meshesFor = (x: number[]): DrawnMesh[] | null => {
    const p: ModelProgram = { vars: { ...program.vars }, parts: structuredClone(program.parts), made: {} };
    knobs.forEach((k, i) => k.put(p, x[i]));
    let vars: Record<string, number>;
    try { vars = resolveVars(p.vars); } catch { return null; }
    const out: DrawnMesh[] = [...fixed];
    const lists = new Map<string, Concrete[]>(), order: string[] = [];
    for (const whole of p.parts) {
      const part = withoutInlays(whole);
      if (!part) continue;
      let list2: Concrete[];
      try { list2 = resolvePart(part, vars, doc.outlines ?? {}); } catch { continue; }
      // what is laid on another part is made on that part as it is now
      const under = new Set(laidOn(part).filter((ref) => lists.has(ref)).flatMap((ref) => [...(below.get(ref) ?? []), ref]));
      below.set(part.ref as string, under);
      lists.set(part.ref as string, list2); order.push(part.ref as string);
      const bases = order.filter((ref) => under.has(ref));
      const key = JSON.stringify([list2, ...bases.map((ref) => lists.get(ref))]);
      let got = cache.get(key);
      if (got === undefined) {
        try {
          const d = createDoc(), have = new Map<string, string[]>();
          const m = { engine, warnings: [], coarse: true, bodies: (ref: string) => have.get(ref) };
          for (const ref of bases) have.set(ref, lists.get(ref)!.flatMap((c) => makePart(d, m, c)));
          const ids = list2.flatMap((c) => makePart(d, m, c));
          got = meshesOf(engine, d, ids);
        } catch { got = null; }
        if (++builds % 60 === 0) engine.evaluate(createDoc());
        if (cache.size > 700) cache.clear();
        cache.set(key, got);
      }
      if (!got) { if (broken.has(part.ref as string)) continue; return null; }
      out.push(...got);
    }
    return out;
  };
  // sides the assistant drew hold what the user's own pictures leave open, and never outweigh them
  const real = pics.filter((p) => !p.drawn).length, judged = pics.flatMap((p, j) => (!real || !p.drawn ? [j] : []));
  const weights = pics.map((p) => (p.drawn && real ? Math.min(0.4, (0.5 * real) / (pics.length - real)) : 1)), weighed = weights.reduce((a, b) => a + b, 0);
  const targetsAt = async (side: number) => Promise.all(pics.map(async (p, j) => ({ ...(await targetOf(p, p.camera!, side)).target, weight: weights[j] })));
  const rough = await targetsAt(170), fine = await targetsAt(300);
  if (rough.every((t) => !t.mask)) throw new Error('The subject does not stand out from the background in these pictures, so sizes cannot be tuned to them. Give match_camera subject, your outline round it.');
  const before = meshesFor(knobs.map((k) => k.start));
  if (!before) throw new Error('The model does not build with its sizes as they are');
  const was = fine.map((t) => scoreMeshes(before, t));
  const mean = (l: Score[], k: keyof Score) => judged.reduce((s, j) => s + l[j][k], 0) / judged.length;
  const total = (l: Score[]) => l.reduce((s, q, j) => s + weights[j] * q.total, 0) / weighed;
  if (mean(was, 'overlap') < LINED_UP && rough.some((t) => t.mask)) throw new Error(`The design covers only ${r(100 * mean(was, 'overlap'), 0)}% of the subject from the camera as matched, so tuning would bend it out of shape. Match the camera again (points are surest), or build the missing main parts, then tune.`);
  // the better it matches already, the less any one size is likely to be off: a good model is not bent to small errors in the picture
  if (anything && fine.some((t) => t.mask)) {
    const tight = Math.max(0.15, Math.min(1, (1 - mean(was, 'overlap')) / 0.2));
    knobs = knobs.map((k) => ({ ...k, step: k.step * tight, lo: k.start - (k.start - k.lo) * tight, hi: k.start + (k.hi - k.start) * tight }));
  }
  // too many to turn at once: those that change the pictures most
  const left: string[] = [];
  if (knobs.length > MOST_KNOBS) {
    const start = knobs.map((k) => k.start);
    const view = (m: DrawnMesh[]) => pics.map((p) => drawModel(m, p.camera!, 200, Math.max(1, Math.round((200 * p.height) / p.width))).id);
    const plain = view(before), shows = new Map<Knob, number>();
    for (const [i, k] of knobs.entries()) {
      if (signal?.aborted) throw new Error('Stopped');
      if (i % 8 === 7) await new Promise((done) => setTimeout(done, 0));
      const x = [...start]; x[i] += k.step;
      const m = meshesFor(x);
      let n = 0;
      if (m) view(m).forEach((id, j) => { for (let q = 0; q < id.length; q++) if (id[q] !== plain[j][q]) n++; });
      shows.set(k, n);
    }
    const kept = new Set([...knobs].sort((a, b) => shows.get(b)! - shows.get(a)!).slice(0, MOST_KNOBS));
    left.push(...knobs.filter((k) => !kept.has(k)).map((k) => k.name));
    knobs = knobs.filter((k) => kept.has(k));
  }
  const free = input.camera !== false;
  // a square-on view may only slide; a photo may also turn a little (its scale is tied to the sizes)
  const camKeys = pics.map((p) => (!free || p.drawn ? [] : p.camera!.k === 0 && [0, 1, 2].some((i) => Math.abs(p.camera!.toward[i]) > 0.999) ? [3, 4] : [0, 1, 2, 3, 4]));
  const x0 = knobs.map((k) => k.start), step = knobs.map((k) => k.step);
  const camStep = [1.5, 1.5, 0.6, 0.005, 0.005];
  // what turning (per degree, squared) or sliding the camera must be worth, against sizes that could explain the same
  const camPull = [0.0005, 0.0005, 0.004, 3, 3];
  camKeys.forEach((keys) => keys.forEach((k) => { x0.push(0); step.push(camStep[k]); }));
  const camsAt = (x: number[]) => { let i = knobs.length; return pics.map((p, j) => { const d = [0, 0, 0, 0, 0]; camKeys[j].forEach((k) => { d[k] = x[i++]; }); return { cam: nudgeCamera(p.camera!, d), pull: camPull.reduce((s, p, i) => s + p * d[i] ** 2, 0) }; }); };
  const makeCost = (targets: Target[]) => (x: number[]) => {
    let out = 0;
    knobs.forEach((k, i) => { if (x[i] < k.lo) out += 0.4 + (k.lo - x[i]) / (k.hi - k.lo); else if (x[i] > k.hi) out += 0.4 + (x[i] - k.hi) / (k.hi - k.lo); });
    if (out) return 5 + out;
    const m = meshesFor(x);
    if (!m) return 5;
    const cams = camsAt(x);
    let s = 0;
    targets.forEach((t, j) => { s += t.weight * (scoreMeshes(m, t, cams[j].cam).total + cams[j].pull); });
    // a slight pull to where they were, for what the pictures do not show
    knobs.forEach((k, i) => { s += SIZE_PULL * weighed * ((x[i] - k.start) / (k.hi - k.start || 1)) ** 2; });
    return s / weighed;
  };
  const pull = [...knobs.map((k) => (SIZE_PULL * weighed) / Math.max(1e-6, k.hi - k.start) ** 2), ...camKeys.flatMap((keys) => keys.map((k) => camPull[k]))];
  const effort = Math.min(1, 0.35 + knobs.length / 12);
  const costFine = makeCost(fine), costRough = makeCost(rough);
  // every size and camera together first, then one at a time to finish
  const lo = [...knobs.map((k) => k.lo), ...camKeys.flatMap((keys) => keys.map((k) => [-20, -20, -8, -0.2, -0.2][k]))], hi = [...knobs.map((k) => k.hi), ...camKeys.flatMap((keys) => keys.map((k) => [20, 20, 8, 0.2, 0.2][k]))];
  const draws = (targets: Target[]) => (x: number[]) => { const m = meshesFor(x); return m && camsAt(x).map((c, j) => drawModel(m, c.cam, targets[j].w, targets[j].h)); };
  const all = await together({ targets: rough, draw: draws(rough), lo, hi, pull }, x0, step.map((s, i) => (i < knobs.length ? 0.8 * s : s)), [0.05, 0.025, 0.013], { evals: Math.round(700 * effort), ms: 22000 * effort, signal });
  const from = costRough(all.x) < costRough(x0) ? all.x : x0;
  const one = await search(costRough, from, step.map((s) => (from === x0 ? s : 0.4 * s)), { evals: Math.round(400 * effort), ms: 10000 * effort, signal });
  const two = await search(costFine, one.x, step.map((s) => s / 5), { evals: Math.round(300 * effort), ms: 11000 * effort, signal });
  let x = two.x;
  if (signal?.aborted) throw new Error('Stopped');
  // sizes the pictures say nothing about go back to what they were
  const unseen: string[] = [];
  let value = costFine(x);
  knobs.forEach((k, i) => {
    const y = [...x];
    y[i] = k.start;
    const back = costFine(y);
    const d = Math.max(0.05 * (k.hi - k.lo), 1e-3), wiggle = [x[i] - d, x[i] + d].map((q) => { const w = [...x]; w[i] = Math.max(k.lo, Math.min(k.hi, q)); return Math.abs(costFine(w) - value); });
    if (Math.max(...wiggle) < 0.0012) { unseen.push(k.name); }
    if (back <= value + 0.0006) { x = y; value = Math.min(value, back); }
  });
  const after = meshesFor(x)!, cams = camsAt(x);
  const now = fine.map((t, j) => scoreMeshes(after, t, cams[j].cam));
  const better = total(now) < total(was) - 0.0005;
  const changed: Record<string, { from: number; to: number }> = {};
  let report: ModelReport | null = null;
  if (better) {
    pics.forEach((p, j) => { p.camera = cams[j].cam; keepOutlines(ctx, nums[j], cams[j].cam); });
    const p: ModelProgram = structuredClone(program);
    knobs.forEach((k, i) => { if (Math.abs(x[i] - k.start) > 0.004 * Math.max(1, Math.abs(k.start))) { k.put(p, x[i]); changed[k.name] = { from: r(k.start, 2), to: r(x[i], 2) }; } });
    if (Object.keys(changed).length) {
      const refs = new Set(knobs.filter((k) => changed[k.name] && k.part).map((k) => k.part!));
      report = store.apply(`Fit ${name} to the picture`, (d) => buildProgram(d, ctx.engine, name, { vars: p.vars, parts: p.parts.filter((q) => refs.has(q.ref as string)) }));
    }
  }
  const limits = knobs.filter((k, i) => better && (x[i] <= k.lo + 0.02 * (k.hi - k.lo) || x[i] >= k.hi - 0.02 * (k.hi - k.lo))).map((k) => k.name);
  const data = {
    model: name, pictures: judged.map((j) => nums[j]), ...(judged.length < pics.length ? { held_to_your_drawn_sides: nums.filter((_, j) => !judged.includes(j)) } : {}),
    overlap_percent: { before: r(100 * mean(was, 'overlap'), 1), after: r(100 * mean(better ? now : was, 'overlap'), 1) },
    lines_match_percent: { before: r(100 * (1 - mean(was, 'lines')), 0), after: r(100 * (1 - mean(better ? now : was, 'lines')), 0) },
    changed: Object.keys(changed).length ? changed : 'nothing: the sizes already matched as well as they can',
    ...(left.length ? { not_tuned_this_time: left.length > 14 ? [...left.slice(0, 14), `and ${left.length - 14} more`] : left } : {}),
    ...(unseen.length ? { not_shown_by_the_pictures: unseen } : {}),
    ...(limits.length ? { at_their_limit: limits, note: 'Those went as far as keep_within allows: the shape itself is probably wrong there, so look closer.' } : {}),
    ...(report?.errors.length ? { errors: report.errors } : {}), tries: all.evals + one.evals + two.evals,
  };
  const summary = better && Object.keys(changed).length ? `Tuned ${Object.keys(changed).length} size${Object.keys(changed).length === 1 ? '' : 's'} to ${judged.length === 1 ? pics[judged[0]].name : `${judged.length} pictures`}: ${r(100 * mean(now, 'overlap'), 0)}% overlap` : 'The sizes already match as well as they can';
  if (!drawing(ctx, input) || !Object.keys(changed).length) return ok(summary, data);
  const shown = await compareThrough(ctx, { image: nums[judged[0]], show: true });
  return shown.image ? withImage(summary, { ...data, compared: undefined }, shown.image, `The design after tuning, against picture ${nums[judged[0]]}: the picture, the design from the same camera, and the differences (red missing, blue too much).`) : ok(summary, data);
}

// ---------------------------------------------------------------- the commands

export const PICTURE_TOOLS: Record<string, (ctx: ToolContext, input: Record<string, any>, signal?: AbortSignal) => Promise<ToolOutcome>> = {
  look_at_picture: lookAtPicture,
  match_camera: matchCamera,
  measure_in_picture: measureInPicture,
  outline_in_picture: outlineInPicture,
  paint_from_image: paintFromImage,
  refine_to_image: refineToImage,
};
