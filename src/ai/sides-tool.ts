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
import { distanceTo } from './fit';
import { compareThrough, keepOutlines, lineWash, subjectOf, targetOf } from './picture-tools';
import { cropRound, drawPanels, type Rect } from './sheet';
import { drawSheet } from './sides-sheet';
import { LINES_UP, MOST_TRIES, checkLines, endInView, evidenceOf, lineUp, plainBoxes } from './sides-check';
import { OPPOSITE, SIDES, checkSides, mergeShapes, outlinesOf, partsOf, pictureOfSide, placeAdded, readShapes, roughSolid, sizeOf, type DrawnSides, type RoughSolid, type Side, type SideShapes } from './sides';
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
  seen: z.boolean().describe('true when this shape was measured or outlined in a picture. Kerf checks each line against the picture itself, and shows the user every line that is not there as a guess').optional(),
  color: z.string().describe('"#rrggbb"').optional(),
});

export const sidesSchemas = {
  draw_sides: z.object({
    image: z.number().int().min(1).describe('The picture they complete (default: the latest)').optional(),
    sizes: z.record(z.string(), z.number()).describe('Named sizes in mm that the numbers may use, e.g. {"W": 230}').optional(),
    sides: z.partialRecord(z.enum(SIDES), z.array(Shape)).describe('For each side, its shapes from the farthest to the nearest. When correcting, only the parts that change; leave out to check the drawing again, after match_camera').optional(),
    remove: z.array(z.string()).describe('Parts to take out of the drawing').optional(),
    start_over: z.boolean().describe('Forget the sides drawn before').optional(),
    ask: z.boolean().describe('Let the user check the sheet before you build (default true). false when the user said to go straight on').optional(),
  }),
};

export const SIDES_DESCRIPTION = `Draws the sides of an object that its pictures do not show, before it is built, and shows them to the user on one sheet to check. Each side is a list of flat shapes in world mm, as build_model uses them: front and back as [x, z], left and right as [y, z], top and bottom as [x, y] (never mirrored: Kerf turns the back and left round itself). Give every part whole, even where another hides it, listed from the far ones to the near ones, on every side where its size shows: at least front, top, the end the picture shows (left when match_camera says turned_deg is negative, right when it is positive), and the back with what it really has there (ports, vents, screws, straps, hinges). On the end view give each main part its true section (an octagon, a rounded outline, a circle), not its box. The side opposite one you drew has the same outline by itself. Kerf checks that each part has the same size from every side, joins the sides into a rough solid, lays that over the picture through its camera (match_camera first) and says where it differs. The user is asked to check the sheet once ${LINES_UP}% of the drawing overlaps the object in the picture: until then correct the camera or the drawing and draw again. Each side becomes a numbered picture with a known camera, and each part's outline is kept for build_model as "@front_body" (side, then the part's name).`;

export const ANSWERS: NonNullable<ToolOutcome['answers']> = [
  { label: 'Build from these', send: 'The sides look right. Build it from them.' },
  { label: 'Change something', hint: 'Say what to change, such as "the grip is thinner" or "the back is flat"' },
];

/** Where the drawing and the picture differ, in words. */
async function differences(ctx: ToolContext, image: number, rough: RoughSolid): Promise<{ overlap: number | null; list: string[] }> {
  const o = await compareThrough({ ...ctx, images: false }, { image }, { ids: rough.names.map(() => ''), names: rough.names, meshes: rough.meshes });
  const d = JSON.parse(String(o.content)) as { overlap_percent?: number; differences: string[] };
  return { overlap: d.overlap_percent ?? null, list: d.differences.slice(0, 7).map((t) => t.replace('that the design lacks', 'that the drawing lacks')) };
}

/** The picture beside itself with the drawing's lines on it, and in red where the two differ. */
async function overPicture(ctx: ToolContext, image: number, rough: RoughSolid, overlap: number | null): Promise<string | null> {
  const pic = pickPicture(ctx, image), px = await pic.pixels(1200), found = await subjectOf(pic, {}).catch(() => null);
  const crop: Rect = found?.clear ? cropRound(found.box, pic, 0.08) : [0, 0, pic.width, pic.height];
  const panels: Parameters<typeof drawPanels>[0] = [{ title: 'Your picture', px }];
  if (pic.camera && rough.meshes.length) {
    const { target: t } = await targetOf(pic, pic.camera, 1200), v = drawModel(rough.meshes, pic.camera, t.w, t.h), wash = lineWash(v, 0.4);
    if (t.mask) {
      // not the pixel or two along every edge
      const near = Math.max(2, 0.005 * Math.max(t.w, t.h)), drawn = Uint8Array.from(v.id, (q) => (q >= 0 ? 1 : 0));
      const toDrawn = distanceTo(drawn, t.w, t.h, near + 1), toSubject = distanceTo(t.mask, t.w, t.h, near + 1);
      for (let i = 0; i < drawn.length; i++) if (!wash.data[i] && (drawn[i] ? !t.mask[i] && toSubject[i] > near : t.mask[i] && toDrawn[i] > near)) wash.data[i] = 1;
    }
    panels.push({ title: overlap === null ? 'The drawing laid over it' : `The drawing laid over it: ${Math.round(overlap)}% overlaps (red: where they differ)`, px, wash });
  }
  return drawPanels(panels, crop, pic, 1100, 420);
}

/** What the user must know about a drawing that does not match their picture well, or could not be checked. */
function warningOf(d: DrawnSides, pic: { camera?: unknown }): string | null {
  if (!pic.camera) return 'Kerf could not check this drawing against your picture, because the direction your picture was taken from is not known. Every line is a guess.';
  if (d.overlap === null) return 'Kerf could not measure how well this drawing matches your picture, because the object does not stand out from its background.';
  if (d.overlap < LINES_UP) return `This drawing does not line up well with your picture: only ${Math.round(d.overlap)}% of it overlaps. A model built from it will be off in the same places (red in the second picture). Say what is wrong, or try again with a clearer picture.`;
  return null;
}

const sheetOf = (ctx: ToolContext, d: DrawnSides, rough: RoughSolid) => {
  const pic = pickPicture(ctx, d.image);
  return drawSheet(d.shapes, rough, () => overPicture(ctx, d.image, rough, d.overlap), { end: pic.camera ? endInView(pic.camera) : null, warning: d.ready ? warningOf(d, pic) : null });
};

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
  // the end the picture shows is the one that can be checked: an end view given as the other one is seen from there
  const end = pic.camera ? endInView(pic.camera) : null, far = end && OPPOSITE[end];
  const sent: Partial<Record<Side, any[]>> = { ...(input.sides ?? {}) };
  let turned = false;
  if (end && far && sent[far] && !sent[end] && !before?.shapes[far]) { sent[end] = sent[far]; delete sent[far]; turned = true; }
  const shapes: SideShapes = {}, added = new Map<Side, Set<string>>(), numbers = { ...before?.pictures };
  for (const side of SIDES) {
    const old = (before?.shapes[side] ?? []).filter((s) => !gone.has(s.part));
    const given = sent[side] ? readShapes(sent[side]!, side, vars, saved) : [];
    const all = mergeShapes(old, given);
    if (all.length) shapes[side] = all;
    const known = new Set(old.map((s) => s.part));
    if (old.length || (turned && side === end)) added.set(side, new Set(given.map((s) => s.part).filter((p) => !known.has(p))));
  }
  if (end && far && shapes[far] && !shapes[end]) {
    // drawn before the camera was known
    shapes[end] = shapes[far]; numbers[end] = numbers[far]; delete shapes[far]; delete numbers[far];
    added.set(end, new Set(shapes[end]!.map((s) => s.part)));
    turned = true;
  }
  for (const [side, parts] of added) if (parts.size) shapes[side] = placeAdded(shapes, side, parts);
  const drawn = SIDES.filter((s) => shapes[s]?.some((q) => q.rings.length));
  if (!drawn.length) throw new Error('Nothing is drawn yet: give sides, each a list of shapes');
  const check = checkSides(shapes), rough = roughSolid(shapes);

  // laid over the picture: the camera first, then what still differs, then line by line
  const match: Record<string, unknown> = {};
  let overlap: number | null = null, boxes: ReturnType<typeof plainBoxes> = [];
  if (pic.camera && rough.meshes.length) {
    const lined = await lineUp(pic, rough);
    if (lined?.moved) {
      pic.camera = lined.camera;
      keepOutlines(ctx, image, lined.camera);
      Object.assign(match, { overlap_before_percent: lined.before, camera_moved: lined.moved });
    }
    const d = await differences(ctx, image, rough);
    overlap = d.overlap;
    Object.assign(match, overlap === null ? { note: 'The subject does not stand out from its background: go by the sheet, or give match_camera subject, your outline round it.' } : { overlap_percent: overlap }, { differences: d.list });
    const evidence = await evidenceOf(pic, pic.camera, rough), wrong = checkLines(shapes, evidence, overlap === null || overlap >= LINES_UP);
    if (wrong.length) match.not_where_the_picture_has_lines = wrong.slice(0, 10);
    if (overlap === null || overlap >= 70) boxes = plainBoxes(shapes, evidence);
  } else {
    checkLines(shapes, null);
    match.note = pic.camera ? 'No part is drawn from two directions yet, so there is nothing solid to hold up to the picture.' : `Picture ${image} has no camera yet, so the drawing could not be held up to it: run match_camera on it, then draw_sides again (it needs no sides to check the same drawing).`;
  }
  const size = sizeOf(shapes);

  // what must be put right before the user is asked
  const wanted = ([end ?? (shapes.left ? 'left' : 'right'), 'front', 'top', 'back'] as Side[]).filter((s) => !drawn.includes(s));
  const lacking = wanted.filter((s) => s !== 'back' && !(s === 'front' && drawn.includes('back')) && !(s === 'top' && drawn.includes('bottom')));
  const wrong = [...check.disagree, ...(check.open.length ? [`Drawn from one direction only, so their other size is open: ${check.open.join(', ')}. Draw them from another side too.`] : [])];
  const told = before?.told ?? [], news = boxes.filter((b) => !told.includes(b.part));
  const faults = [
    ...(!pic.camera ? ['the camera of the picture is not matched yet'] : []),
    ...(overlap !== null && overlap < LINES_UP ? [`only ${overlap}% of it overlaps the object in the picture (${LINES_UP}% or more is needed)`] : []),
    ...(lacking.length ? [`not drawn: ${lacking.map((s) => (s === end ? `${s} (the end the picture shows)` : s)).join(', ')}`] : []),
    ...(wrong.length ? ['parts that differ from side to side'] : []),
    ...(news.length ? ['plain boxes where the picture shows more'] : []),
  ];
  // once the user has seen it, what they say counts for more than the picture does
  const shown = !!before?.ready, tries = !before || shown ? 1 : before.tries + 1;
  const waiting = input.ask !== false, ready = !waiting || shown || !faults.length || tries >= MOST_TRIES;

  // each side as a picture the other commands can read, keeping its number when it is drawn again
  const pictures: DrawnSides['pictures'] = {};
  for (const side of drawn) {
    const made = pictureOfSide(side, shapes[side]!);
    if (!made || !ctx.addPicture) continue;
    pictures[side] = ctx.addPicture(madePicture(`${side} side, drawn`, made.px, { camera: made.camera, exact: true, drawn: true, subject: made.mask }), numbers[side]);
  }
  const now: DrawnSides = { image, shapes, pictures, outlines: outlinesOf(shapes), waiting, ready, tries, overlap, faults, told: [...told, ...news.map((b) => b.part)], sheet: null };
  ctx.sides.now = now;
  now.sheet = await sheetOf(ctx, now, rough);

  const poor = overlap !== null && overlap < LINES_UP;
  const how = poor || !pic.camera
    ? ' First look at the drawing laid over the picture. If all of it is off in one way (turned, tilted, too long), the camera is wrong: run match_camera again with points read closer, then draw_sides again without sides. If single parts are off, correct those from the differences, measuring them in the picture.' : '';
  const data = {
    completes_picture: image, size_mm: size.map((s) => (s ? r(s.hi - s.lo, 1) : null)),
    ...(turned ? { seen_from: `the ${end}: that is the end the picture shows, so the end view you gave as ${far} is drawn from the ${end} (same numbers). Give it as ${end} from now on.` } : {}),
    ...(wanted.length ? { not_drawn: wanted.map((s) => (s === 'back' ? 'back (only its outline, from the front: draw it if it has anything on it)' : s)) } : {}),
    ...(wrong.length ? { does_not_add_up: wrong } : {}), against_the_picture: match, ...(boxes.length ? { too_plain: boxes.map((b) => b.text) } : {}),
    next: !waiting ? `${faults.length ? `Not right yet: ${faults.join('; ')}. Correct this with draw_sides, then ` : ''}build it from these with build_model, then compare with the real picture first.`
      : !ready ? `The user has not been shown this yet, because it is not right: ${faults.join('; ')}.${how} Correct it with draw_sides, giving only the parts that change (drawing ${tries} of ${MOST_TRIES}; the last one is shown to them as it is, with a warning). Do not end your reply with a question to the user yet.`
        : `${faults.length ? `The user sees this as it is${poor ? `, with a warning that it does not line up well with their picture (${overlap}%)` : ''}. ` : ''}Look at the sheet; if a side is wrong, correct it with draw_sides. When it is right, end your reply: say in two or three short sentences which guesses matter most${poor ? ', and that the drawing does not match their picture well and where' : ''}, and ask the user to check the sheet. Nothing can be built until they answer.`,
    drawn: Object.fromEntries(drawn.map((s) => [s, pictures[s] ? `picture ${pictures[s]}` : 'drawn'])),
    parts: partsOf(shapes), outlines: Object.keys(now.outlines).map((k) => `@${k}`).slice(0, 60),
  };
  const touched = before ? [...new Set([...SIDES.flatMap((s) => (Array.isArray(input.sides?.[s]) ? input.sides[s].map((q: { part?: unknown }) => String(q?.part ?? '')) : [])), ...gone])].filter(Boolean) : [];
  const did = touched.length ? `Corrected the drawn sides: ${touched.length > 4 ? `${touched.length} parts` : touched.join(', ')}` : before && !input.sides ? 'Checked the drawn sides again' : `Drew ${drawn.length} side${drawn.length === 1 ? '' : 's'}: ${drawn.join(', ')}`;
  const summary = overlap === null ? did : `${did} (${Math.round(overlap)}% overlaps your picture${!ready && poor ? ', not good enough yet' : ''})`;
  return sheetOutcome(ctx, now, summary, data);
}

/** The sheet as a result: large and with buttons to answer once it is the user's turn. */
function sheetOutcome(ctx: ToolContext, d: DrawnSides, summary: string, data: Record<string, unknown>): ToolOutcome {
  // a drawing that does not match is better changed than built
  const answers = d.overlap !== null && d.overlap < LINES_UP ? [...ANSWERS!].reverse() : ANSWERS;
  const shown = d.ready ? { large: true, ...(d.waiting ? { answers } : {}) } : {};
  if (!d.sheet) return { ...ok(summary, data), ...(d.ready && d.waiting ? { answers } : {}) };
  if (ctx.images === false) return { ...ok(summary, data, d.sheet), ...shown };
  return { ...withImage(summary, data, d.sheet, `The sheet${d.ready ? ' as the user sees it' : ', not shown to the user yet'}. Top: the picture, the drawing laid over it (red where they differ), and the rough shape its sides make. Below: every side to one scale; solid blue lines lie on lines of the picture, dashed orange ones are guesses.`), ...shown };
}

/** What the assistant must still put right in its drawing before the user is asked, or null when it may ask. */
export function drawnToFix(ctx: ToolContext): string | null {
  const d = ctx.sides?.now;
  if (!d?.waiting || d.ready) return null;
  return `The sides you drew are not right yet, and the user has not been shown them: ${d.faults.join('; ')}. Hold the sheet against the user's picture. If the whole drawing is off in one way (turned, tilted, too long), the camera is wrong: run match_camera again with points read closer. If single parts are off, correct those: measure where they are in the picture (measure_in_picture, outline_in_picture), and give the end view its true sections. (Drawing ${d.tries} of ${MOST_TRIES}.)`;
}

/**
 * Shows the user a drawing that the assistant stopped correcting before it lined
 * up, with a warning on it: at the end of a reply they always have something to
 * answer. Null when there is nothing to show.
 */
export async function showAsItIs(ctx: ToolContext): Promise<ToolOutcome | null> {
  const d = ctx.sides?.now;
  if (!d || !d.waiting || d.ready) return null;
  d.ready = true;
  d.sheet = await sheetOf(ctx, d, roughSolid(d.shapes));
  return sheetOutcome(ctx, d, `The drawn sides${d.overlap === null ? '' : ` (${Math.round(d.overlap)}% overlaps your picture)`}`, { completes_picture: d.image, still_wrong: d.faults });
}

/** Commands that only look, measure or draw: the rest wait while the user checks the drawn sides. */
const LOOKS = new Set([
  'draw_sides', 'look_at_picture', 'match_camera', 'measure_in_picture', 'outline_in_picture', 'compare_with_image', 'inspect_part',
  'get_design', 'get_properties', 'check_fit', 'capture_view', 'select_parts', 'estimate_cost', 'check_manufacturing',
]);

/** Why a command may not run yet, or null when it may. */
export function heldBack(ctx: ToolContext, name: string, input: Record<string, any>): string | null {
  const d = ctx.sides?.now;
  if (!d?.waiting || LOOKS.has(name) || (name === 'trace_image' && !input.create)) return null;
  if (!d.ready) return `Nothing is built yet: the sides you drew are not right (${d.faults.join('; ')}). Correct the camera with match_camera or the drawing with draw_sides; then the user checks the sheet. (If they already told you to build without asking, run draw_sides again with "ask": false.)`;
  return 'The user has not checked the sides you drew yet, so nothing is built. End your reply now with a short message asking them to look at the sheet: they answer with a button or say what to change. (If they already told you to build without asking, run draw_sides again with "ask": false.)';
}
