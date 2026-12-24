/**
 * draw_sides: the assistant draws the sides its pictures do not show, Kerf
 * checks the drawing and holds it up to the real picture, and the user looks
 * at it before anything is built.
 */
import { z } from 'zod';
import { resolveVars } from '../core/program';
import type { Doc } from '../core/types';
import { drawModel } from './camera';
import { madePicture } from './picture';
import { compareThrough, lineWash, subjectOf } from './picture-tools';
import { cropRound, drawPanels, type Rect } from './sheet';
import { drawSheet } from './sides-sheet';
import { SIDES, checkSides, mergeShapes, outlinesOf, partsOf, pictureOfSide, placeAdded, readShapes, roughSolid, sizeOf, type DrawnSides, type RoughSolid, type Side, type SideShapes } from './sides';
import { defaultPicture, fail, ok, pickPicture, r, withImage, type ToolContext, type ToolOutcome } from './toolkit';

const Num = z.union([z.number(), z.string()]);
const Pt = z.array(Num).length(2);
const flat = {
  rect: z.array(Num).length(4).describe('[a from, b from, a to, b to]').optional(),
  round: Num.describe('rect: corner radius').optional(),
  circle: z.array(Num).length(3).describe('[a, b, diameter]').optional(),
  points: z.union([z.string(), z.array(Pt).min(3)]).describe('An outline [[a, b], ...], or "@name" from outline_in_picture').optional(),
  smooth: z.boolean().describe('points: a flowing curve through them').optional(),
};
const Shape = z.object({
  part: z.string().describe('Which part it is, in plain words the user knows: the same name on every side'),
  ...flat,
  line: z.array(Pt).min(2).describe('A line [[a, b], ...]: with width a bar, wire or tube; without, a seam or groove drawn on the part').optional(),
  width: Num.optional(),
  holes: z.array(z.object(flat)).describe('Openings right through it, each a rect, circle or points').optional(),
  mirror: z.boolean().describe('Also its mirror image, across 0 of the first axis').optional(),
  seen: z.boolean().describe('true only when this shape was measured or outlined in a picture. Default false: a guess, shown to the user as one').optional(),
  color: z.string().describe('"#rrggbb"').optional(),
});

export const sidesSchemas = {
  draw_sides: z.object({
    image: z.number().int().min(1).describe('The picture they complete (default: the latest)').optional(),
    sizes: z.record(z.string(), z.number()).describe('Named sizes in mm that the numbers may use, e.g. {"W": 230}').optional(),
    sides: z.partialRecord(z.enum(SIDES), z.array(Shape)).describe('For each side, its shapes from the farthest to the nearest. When correcting, only the parts that change').optional(),
    remove: z.array(z.string()).describe('Parts to take out of the drawing').optional(),
    start_over: z.boolean().describe('Forget the sides drawn before').optional(),
    ask: z.boolean().describe('Let the user check the sheet before you build (default true). false when the user said to go straight on').optional(),
  }),
};

export const SIDES_DESCRIPTION = `Draws the sides of an object that its pictures do not show, before it is built, and shows them to the user on one sheet to check. Each side is a list of flat shapes in world mm, as build_model uses them: front and back as [x, z], left and right as [y, z], top and bottom as [x, y] (never mirrored: Kerf turns the back and left round itself). Give every part whole, even where another hides it, listed from the far ones to the near ones, on every side where its size shows: at least front, right and top, and the back with what it really has there (ports, vents, screws, straps, hinges). The side opposite one you drew has the same outline by itself. Kerf checks that each part has the same size from every side, joins the sides into a rough solid, holds that up to the picture through its camera (match_camera first) and says where it differs. Each side becomes a numbered picture with a known camera, and each part's outline is kept for build_model as "@front_body" (side, then the part's name).`;

export const ANSWERS: NonNullable<ToolOutcome['answers']> = [
  { label: 'Build from these', send: 'The sides look right. Build it from them.' },
  { label: 'Change something', hint: 'Say what to change, such as "the grip is thinner" or "the back is flat"' },
];

/** The rough solid against the picture it completes, through that picture's camera. */
async function againstPicture(ctx: ToolContext, image: number, rough: RoughSolid): Promise<Record<string, unknown>> {
  const pic = pickPicture(ctx, image);
  if (!pic.camera) return { note: `Picture ${image} has no camera yet, so the drawing could not be held up to it: run match_camera on it, then draw_sides again.` };
  if (!rough.meshes.length) return { note: 'No part is drawn from two directions yet, so there is nothing solid to hold up to the picture.' };
  const o = await compareThrough({ ...ctx, images: false }, { image }, { ids: rough.names.map(() => ''), names: rough.names, meshes: rough.meshes });
  const d = JSON.parse(String(o.content)) as { overlap_percent?: number; differences: string[] };
  return { ...(d.overlap_percent !== undefined ? { overlap_percent: d.overlap_percent } : { note: 'The subject does not stand out from its background: go by the sheet.' }), differences: d.differences.slice(0, 6).map((t) => t.replace('that the design lacks', 'that the drawing lacks')) };
}

/** The picture beside itself with the drawing's lines on it. */
async function overPicture(ctx: ToolContext, image: number, rough: RoughSolid): Promise<string | null> {
  const pic = pickPicture(ctx, image), px = await pic.pixels(1200), found = await subjectOf(pic, {}).catch(() => null);
  const crop: Rect = found?.clear ? cropRound(found.box, pic, 0.08) : [0, 0, pic.width, pic.height];
  const panels: Parameters<typeof drawPanels>[0] = [{ title: 'Your picture', px }];
  if (pic.camera && rough.meshes.length) panels.push({ title: 'The drawing laid over it', px, wash: lineWash(drawModel(rough.meshes, pic.camera, px.width, px.height), 0.4) });
  return drawPanels(panels, crop, pic, 1100, 420);
}

function knownSizes(doc: Doc): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of Object.values(doc.models ?? {})) { try { Object.assign(out, resolveVars(m.vars)); } catch { /* one of them does not work out */ } }
  return out;
}

export async function drawSides(ctx: ToolContext, input: Record<string, any>): Promise<ToolOutcome> {
  if (!ctx.sides) return fail('Could not draw the sides', 'Sides cannot be drawn here.');
  const image = input.image ?? defaultPicture(ctx), pic = pickPicture(ctx, image);
  if (pic.drawn) throw new Error(`Picture ${image} is a side you drew: image is the user's own picture that the sides complete`);
  const before = ctx.sides.now && ctx.sides.now.image === image && !input.start_over ? ctx.sides.now : null;
  const vars = { ...knownSizes(ctx.store.doc), ...(input.sizes ?? {}) }, saved = { ...(before?.outlines ?? {}), ...(ctx.store.doc.outlines ?? {}) };
  const gone = new Set((input.remove as string[] | undefined) ?? []);
  const shapes: SideShapes = {}, added = new Map<Side, Set<string>>();
  for (const side of SIDES) {
    const old = (before?.shapes[side] ?? []).filter((s) => !gone.has(s.part));
    const given = input.sides?.[side] ? readShapes(input.sides[side], side, vars, saved) : [];
    const all = mergeShapes(old, given);
    if (all.length) shapes[side] = all;
    const known = new Set(old.map((s) => s.part));
    if (old.length) added.set(side, new Set(given.map((s) => s.part).filter((p) => !known.has(p))));
  }
  for (const [side, parts] of added) if (parts.size) shapes[side] = placeAdded(shapes, side, parts);
  const drawn = SIDES.filter((s) => shapes[s]?.some((q) => q.rings.length));
  if (!drawn.length) throw new Error('Nothing is drawn yet: give sides, each a list of shapes');
  const check = checkSides(shapes), rough = roughSolid(shapes), size = sizeOf(shapes);
  const match = await againstPicture(ctx, image, rough);

  // each side as a picture the other commands can read, keeping its number when it is drawn again
  const pictures: DrawnSides['pictures'] = {};
  for (const side of drawn) {
    const made = pictureOfSide(side, shapes[side]!);
    if (!made || !ctx.addPicture) continue;
    pictures[side] = ctx.addPicture(madePicture(`${side} side, drawn`, made.px, { camera: made.camera, exact: true, drawn: true, subject: made.mask }), before?.pictures[side]);
  }
  const waiting = input.ask !== false;
  const now: DrawnSides = { image, shapes, pictures, outlines: outlinesOf(shapes), waiting, sheet: null };
  ctx.sides.now = now;
  now.sheet = await drawSheet(shapes, rough, () => overPicture(ctx, image, rough));

  const missing = (['front', 'right', 'top', 'back'] as const).filter((s) => !drawn.includes(s) && !(s === 'right' && drawn.includes('left')) && !(s === 'front' && drawn.includes('back')));
  const wrong = [...check.disagree, ...(check.open.length ? [`Drawn from one direction only, so their other size is open: ${check.open.join(', ')}. Draw them from another side too.`] : [])];
  const poor = typeof match.overlap_percent === 'number' && match.overlap_percent < 85;
  const data = {
    completes_picture: image, size_mm: size.map((s) => (s ? r(s.hi - s.lo, 1) : null)),
    ...(missing.length ? { not_drawn: missing.map((s) => (s === 'back' ? 'back (only its outline, from the front: draw it if it has anything on it)' : s)) } : {}),
    ...(wrong.length ? { does_not_add_up: wrong } : {}), against_the_picture: match,
    next: `${wrong.length || poor ? 'Correct this with draw_sides, giving only the parts that change. Then ' : ''}${waiting
      ? `${wrong.length || poor ? '' : 'Look at the sheet; if a side is wrong, correct it with draw_sides. When it is right, '}end your reply: say in two or three short sentences which guesses matter most, and ask the user to check the sheet. Nothing can be built until they answer.`
      : 'build it from these with build_model, then compare with the real picture first.'}`,
    drawn: Object.fromEntries(drawn.map((s) => [s, pictures[s] ? `picture ${pictures[s]}` : 'drawn'])),
    parts: partsOf(shapes), outlines: Object.keys(now.outlines).map((k) => `@${k}`).slice(0, 60),
  };
  const touched = before ? [...new Set([...SIDES.flatMap((s) => (Array.isArray(input.sides?.[s]) ? input.sides[s].map((q: { part?: unknown }) => String(q?.part ?? '')) : [])), ...gone])].filter(Boolean) : [];
  const summary = touched.length ? `Corrected the drawn sides: ${touched.length > 4 ? `${touched.length} parts` : touched.join(', ')}` : `Drew ${drawn.length} side${drawn.length === 1 ? '' : 's'}: ${drawn.join(', ')}`;
  const answers = waiting ? { answers: ANSWERS } : {};
  if (!now.sheet) return { ...ok(summary, data), ...answers };
  if (ctx.images === false) return { ...ok(summary, data, now.sheet), large: true, ...answers };
  return { ...withImage(summary, data, now.sheet, 'The sheet as the user sees it. Top: the picture, the drawing laid over it, and the rough shape its sides make. Below: every side to one scale; solid blue was measured in the picture, dashed orange is guessed.'), large: true, ...answers };
}

/** Commands that only look, measure or draw: the rest wait while the user checks the drawn sides. */
const LOOKS = new Set([
  'draw_sides', 'look_at_picture', 'match_camera', 'measure_in_picture', 'outline_in_picture', 'compare_with_image', 'inspect_part',
  'get_design', 'get_properties', 'check_fit', 'capture_view', 'select_parts', 'estimate_cost', 'check_manufacturing',
]);

/** Why a command may not run yet, or null when it may. */
export function heldBack(ctx: ToolContext, name: string, input: Record<string, any>): string | null {
  if (!ctx.sides?.now?.waiting || LOOKS.has(name) || (name === 'trace_image' && !input.create)) return null;
  return 'The user has not checked the sides you drew yet, so nothing is built. End your reply now with a short message asking them to look at the sheet: they answer with a button or say what to change. (If they already told you to build without asking, run draw_sides again with "ask": false.)';
}
