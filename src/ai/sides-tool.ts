/**
 * draw_sides: the assistant draws the sides its pictures do not show, Kerf
 * checks the drawing and holds it up to the real picture, and the user looks
 * at it before anything is built.
 */
import { z } from 'zod';
import { resolveVars } from '../core/program';
import type { Doc, SavedOutline, Vec2 } from '../core/types';
import { drawModel } from './camera';
import { madePicture } from './picture';
import { distanceTo } from './fit';
import { compareThrough, keepOutlines, lineWash, subjectOf, targetOf } from './picture-tools';
import { cropRound, drawPanels, type Rect } from './sheet';
import { drawSheet } from './sides-sheet';
import { LINES_UP, MOST_TRIES, checkLines, endInView, evidenceOf, plainBoxes } from './sides-check';
import { conform, layOnPicture, seat, type PartFit } from './sides-fit';
import { OPPOSITE, SIDES, checkSides, mergeShapes, outlinesOf, partsOf, pictureOfSide, plainName, placeAdded, readShapes, roughSolid, sizeOf, spanAlong, type DrawnSides, type RoughSolid, type Side, type SideShapes } from './sides';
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

export const SIDES_DESCRIPTION = `Draws the sides of an object that its pictures do not show, before it is built, and shows them to the user on one sheet to check. Each side is a list of flat shapes in world mm, as build_model uses them: front and back as [x, z], left and right as [y, z], top and bottom as [x, y] (never mirrored: Kerf turns the back and left round itself). Give each part its true kind of shape and about its place and size: on the side the picture shows, Kerf then moves and sizes every part to where the picture has it and takes its outline and openings from the picture itself. Parts that touch in your drawing are kept touching, so let neighbours meet (or overlap by a millimetre), and draw a knob, sight or button on the part it is fixed to: it stays there, and you are told when the picture does not clearly show it. What Kerf cannot see there (depths, sections, hidden sides) is yours to get right. Give every part whole, even where another hides it, listed from the far ones to the near ones, on every side where its size shows: at least front, top, the end the picture shows (left when match_camera says turned_deg is negative, right when it is positive), and the back with what it really has there (ports, vents, screws, straps, hinges). On the end view give each main part its true section (an octagon, a rounded outline, a circle), not its box. The side opposite one you drew has the same outline by itself. Kerf checks that each part has the same size from every side, joins the sides into a rough solid, lays that over the picture through its camera (match_camera first) and says where it differs. The user is asked to check the sheet once ${LINES_UP}% of the drawing overlaps the object in the picture and every main part fits it by itself: until then correct what is named and draw again. The angle of the picture must be measured, by match_camera with points or from its straight lines: an estimate is not accepted for an object with straight edges. Each side becomes a numbered picture with a known camera, and each part's outline is kept for build_model as "@front_body" (side, then the part's name).`;

export const ANSWERS: NonNullable<ToolOutcome['answers']> = [
  { label: 'Build from these', send: 'The sides look right. Build it from them.' },
  { label: 'Change something', hint: 'Say what to change, such as "the grip is thinner" or "the back is flat"' },
];

/** Where the drawing and the picture differ, in words. */
async function differences(ctx: ToolContext, image: number, rough: RoughSolid): Promise<{ overlap: number | null; list: string[]; details: string[] }> {
  const o = await compareThrough({ ...ctx, images: false }, { image }, { ids: rough.names.map(() => ''), names: rough.names, meshes: rough.meshes });
  const d = JSON.parse(String(o.content)) as { overlap_percent?: number; differences: string[]; details_missing?: string[] };
  return { overlap: d.overlap_percent ?? null, list: d.differences.slice(0, 7).map((t) => t.replace('that the design lacks', 'that the drawing lacks')), details: (d.details_missing ?? []).slice(0, 7).map((t) => t.replace(/^[A-Z]\. /, '')) };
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
function warningOf(d: DrawnSides, pic: { camera?: unknown; exact?: boolean; cornered?: boolean }): string | null {
  if (!pic.camera) return 'Kerf could not check this drawing against your picture, because the direction your picture was taken from is not known. Every line is a guess.';
  if (d.overlap === null) return 'Kerf could not measure how well this drawing matches your picture, because the object does not stand out from its background.';
  const parts = d.poor.length ? `${d.poor.slice(0, 4).join(', ')}${d.poor.length > 4 ? ` and ${d.poor.length - 4} more` : ''}` : '';
  if (d.overlap < LINES_UP) return `This drawing does not line up well with your picture: only ${Math.round(d.overlap)}% of it overlaps${parts ? `, and these parts do not fit it: ${parts}` : ''}. A model built from it will be off in the same places (red in the second picture). Say what is wrong, or try again with a clearer picture.`;
  if (pic.cornered && !pic.exact) return 'The angle your picture was taken from could not be measured, only estimated, so lengths and depths may be off. Check them on the sheet.';
  const small = d.unsure.length ? `Your picture does not clearly show where ${d.unsure.slice(0, 4).join(', ')} ${d.unsure.length > 1 ? 'sit' : 'sits'}, so check ${d.unsure.length > 1 ? 'their places' : 'its place'}.` : '';
  if (parts) return `Most of this drawing matches your picture, but these parts do not fit it well: ${parts}. Check them, or say what is wrong with them.${small ? ` ${small}` : ''}`;
  if (small) return small;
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

export async function drawSides(ctx: ToolContext, input: Record<string, any>, signal?: AbortSignal): Promise<ToolOutcome> {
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
  for (const part of before?.changed ?? []) {
    const on = new Set(SIDES.filter((s) => sent[s]?.some((q) => String(q?.part ?? '') === part && !q.line)));
    if (on.size) Object.assign(shapes, conform(shapes, part, on));
  }
  const drawn = SIDES.filter((s) => shapes[s]?.some((q) => q.rings.length));
  if (!drawn.length) throw new Error('Nothing is drawn yet: give sides, each a list of shapes');
  // once the user has seen it, what they say counts for more than the picture does
  const shown = !!before?.ready, tries = !before || shown ? 1 : before.tries + 1;
  const estimate = !!pic.camera && !pic.exact && !!pic.cornered;

  // brought to the picture: each part where it shows, with its outline there. Not through an angle that is only a guess, which would bend it
  const match: Record<string, unknown> = {};
  let overlap: number | null = null, boxes: ReturnType<typeof plainBoxes> = [], fits: PartFit[] = [], traced = 0, unsure: Array<{ part: string; text: string }> = [];
  let changed = before?.changed ?? [], laidNow = false;
  const openings: Array<{ part: string; text: string; saved: Record<string, SavedOutline> }> = [];
  if (pic.camera && roughSolid(shapes).meshes.length) {
    const given = new Set([...Object.values(sent).flat().map((q) => String(q?.part ?? ''))]);
    const stay = new Set(before && before.camera === pic.camera ? before.settled.filter((p) => !given.has(p)) : []);
    if (shown && !before!.faults.length) fits = (await layOnPicture(pic, pic.camera, shapes, { ms: 0, move: false, signal }))?.fits ?? [];
    else if (!estimate || tries >= MOST_TRIES) {
      const got = await seat(pic, shapes, { ms: 6500, stay, signal });
      if (got) {
        laidNow = true;
        for (const side of SIDES) if (got.shapes[side]) shapes[side] = got.shapes[side];
        if (got.camera !== pic.camera) { pic.camera = got.camera; keepOutlines(ctx, image, got.camera); }
        const { laid } = got, small = (l: string[]) => (l.length ? l : undefined);
        fits = laid?.fits ?? [];
        traced = laid?.traced.length ?? 0;
        if (got.resized) changed = partsOf(shapes);
        else if (laid) changed = [...new Set([...changed, ...laid.parts])];
        if (got.moved || laid?.said.length || traced || laid?.openings.length) match.put_on_the_picture = {
          overlap_as_drawn_percent: got.before, ...(got.moved ? { all_of_it: `${got.moved}: put right.` } : {}),
          parts_moved: small(laid?.said.slice(0, 14) ?? []), outlines_taken_from_picture: small(laid?.traced ?? []), openings_taken_from_picture: small(laid?.openings ?? []),
          now_at: Object.fromEntries(partsOf(shapes).slice(0, 40).map((p) => [p, ([0, 1, 2] as const).flatMap((k) => { const s = spanAlong(shapes, k, p); return s ? [`${'xyz'[k]} ${r(s.lo, 1)} to ${r(s.hi, 1)}`] : []; }).join(', ')])),
          note: 'Kerf changed the numbers you sent to these. Build from the saved outlines (@names) and these places, never from the numbers you sent.',
        };
        unsure = (laid?.unsure ?? []).map((u) => ({ part: u.part, text: `${u.part} (drawn on ${u.on}): the picture shows no clear edge of it where it is drawn. Look with look_at_picture at region ${JSON.stringify(u.region.map((v, k) => Math.round(v * (k % 2 ? pic.height : pic.width))))}` }));
        if (unsure.length) match.small_parts_not_clearly_found = { list: unsure.map((u) => u.text), note: 'Kerf left these where you drew them. Put each where the picture has it, or take it out.' };
        for (const m of laid?.more ?? []) {
          const kept = Object.fromEntries(m.rings.map((ring, k) => [`${plainName(m.part)}_opening_${k + 1}`, { points: ring.map(([a, b]) => [r(a, 2), r(b, 2)] as Vec2), holes: [] }]));
          const at = Object.entries(kept).map(([k, o]) => { const a = o.points.map((q) => q[0]), b = o.points.map((q) => q[1]); return `@${k} from [${r(Math.min(...a), 0)}, ${r(Math.min(...b), 0)}] to [${r(Math.max(...a), 0)}, ${r(Math.max(...b), 0)}]`; });
          openings.push({ part: m.part, saved: kept, text: `${m.part}: ${at.join('; ')}` });
        }
        if (openings.length) match.dark_patches_that_are_not_drawn = { ...Object.fromEntries(openings.slice(0, 6).map((o) => [o.part, o.text.slice(o.part.length + 2)])), note: 'Slots, vents or windows, most likely, traced from the picture on the face they are in, with their slant, and saved. Where they are cut in, give the part again with "holes": [{"points": "@..."}, ...]; where it is another part or only dark paint, draw that instead or leave it. They are dark, so nobody can see through them: build such a part hollow with something dark inside it (a barrel, a liner, a dark core), or cut pockets, rather than holes that show the background.' };
      }
    }
  }
  const check = checkSides(shapes), rough = roughSolid(shapes);
  if (pic.camera && rough.meshes.length) {
    const d = await differences(ctx, image, rough);
    overlap = d.overlap;
    Object.assign(match, overlap === null ? { note: 'The subject does not stand out from its background: go by the sheet, or give match_camera subject, your outline round it.' } : { overlap_percent: overlap }, { differences: d.list });
    if (d.details.length && overlap !== null && overlap >= LINES_UP) match.details_not_drawn = { list: d.details, note: 'The picture has lines there that nothing you drew explains: ribs, teeth, screws, seams, mounts, steps, vents. They need not all be on the sheet, but look at each (look_at_picture with its region) and build what is really there.' };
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
  const poor = overlap === null ? [] : fits.filter((f) => !f.ok).sort((a, b) => b.area - a.area);
  if (poor.length) match.parts_that_do_not_fit = poor.map((f) => f.text);
  const told = before?.told ?? [], news = boxes.filter((b) => !told.includes(b.part)), slots = openings.filter((o) => !told.includes(`${o.part}: openings`)), lost = unsure.filter((u) => !told.includes(`${u.part}: place`));
  const faults = [
    ...(!pic.camera ? ['the camera of the picture is not matched yet'] : []),
    ...(estimate ? ['the angle of the picture is only your estimate, and the object has straight edges to measure it from: run match_camera with points, 6 or more corners read off the rulers'] : []),
    ...(overlap !== null && overlap < LINES_UP ? [`only ${overlap}% of it overlaps the object in the picture (${LINES_UP}% or more is needed)`] : []),
    ...(poor.length ? [`main parts that do not fit the picture: ${poor.map((f) => f.part).join(', ')}`] : []),
    ...(lacking.length ? [`not drawn: ${lacking.map((s) => (s === end ? `${s} (the end the picture shows)` : s)).join(', ')}`] : []),
    ...(wrong.length ? ['parts that differ from side to side'] : []),
    ...(news.length ? ['plain boxes where the picture shows more'] : []),
    ...(lost.length ? [`small parts that the picture does not clearly show where they are drawn: ${lost.map((u) => u.part).join(', ')}`] : []),
    ...(slots.length ? [`dark patches in the picture that are not drawn, on ${slots.map((o) => o.part).join(', ')}`] : []),
  ];
  // looked at only when the drawing was laid on the picture again: else as it was
  const unclear = laidNow ? unsure.map((u) => u.part) : (before?.unsure ?? []).filter((p) => partsOf(shapes).includes(p));
  const waiting = input.ask !== false, ready = !waiting || shown || !faults.length || tries >= MOST_TRIES;

  // each side as a picture the other commands can read, keeping its number when it is drawn again
  const pictures: DrawnSides['pictures'] = {};
  for (const side of drawn) {
    const made = pictureOfSide(side, shapes[side]!);
    if (!made || !ctx.addPicture) continue;
    pictures[side] = ctx.addPicture(madePicture(`${side} side, drawn`, made.px, { camera: made.camera, exact: true, drawn: true, subject: made.mask }), numbers[side]);
  }
  const now: DrawnSides = { image, shapes, pictures, outlines: Object.assign({}, ...openings.map((o) => o.saved), outlinesOf(shapes)), waiting, ready, tries, settled: fits.filter((f) => f.ok && (f.main || f.edge >= 0.55) && !unclear.includes(f.part)).map((f) => f.part), camera: pic.camera ?? null, changed, poor: poor.map((f) => f.part), unsure: unclear, overlap, faults, told: [...told, ...news.map((b) => b.part), ...slots.map((o) => `${o.part}: openings`), ...lost.map((u) => `${u.part}: place`)], sheet: null };
  ctx.sides.now = now;
  now.sheet = await sheetOf(ctx, now, rough);

  const off = overlap !== null && overlap < LINES_UP;
  const how = off || poor.length || !pic.camera
    ? ' First look at the drawing laid over the picture. Kerf has already moved and sized the parts to it, so a part that still does not fit has the wrong shape, or stands for something else: look at it in the picture (look_at_picture) and draw what is there. If all of it is off in one way (turned, tilted), the angle is wrong: run match_camera again with points read closer, then draw_sides again without sides.' : '';
  const data = {
    completes_picture: image, size_mm: size.map((s) => (s ? r(s.hi - s.lo, 1) : null)),
    ...(turned ? { seen_from: `the ${end}: that is the end the picture shows, so the end view you gave as ${far} is drawn from the ${end} (same numbers). Give it as ${end} from now on.` } : {}),
    ...(wanted.length ? { not_drawn: wanted.map((s) => (s === 'back' ? 'back (only its outline, from the front: draw it if it has anything on it)' : s)) } : {}),
    ...(wrong.length ? { does_not_add_up: wrong } : {}), against_the_picture: match, ...(boxes.length ? { too_plain: boxes.map((b) => b.text) } : {}),
    next: !waiting ? `${faults.length ? `Not right yet: ${faults.join('; ')}. Correct this with draw_sides, then ` : ''}build it from these with build_model, then compare with the real picture first.`
      : !ready ? `The user has not been shown this yet, because it is not right: ${faults.join('; ')}.${how} Correct it with draw_sides, giving only the parts that change (drawing ${tries} of ${MOST_TRIES}; the last one is shown to them as it is, with a warning). Do not end your reply with a question to the user yet.`
        : `${faults.length ? `The user sees this as it is${off ? `, with a warning that it does not line up well with their picture (${overlap}%)` : ''}. ` : ''}Look at the sheet; if a side is wrong, correct it with draw_sides. When it is right, end your reply: say in two or three short sentences which guesses matter most${off ? ', and that the drawing does not match their picture well and where' : ''}, and ask the user to check the sheet. Nothing can be built until they answer.`,
    drawn: Object.fromEntries(drawn.map((s) => [s, pictures[s] ? `picture ${pictures[s]}` : 'drawn'])),
    parts: partsOf(shapes), outlines: Object.keys(now.outlines).map((k) => `@${k}`).slice(0, 60),
  };
  const touched = before ? [...new Set([...SIDES.flatMap((s) => (Array.isArray(input.sides?.[s]) ? input.sides[s].map((q: { part?: unknown }) => String(q?.part ?? '')) : [])), ...gone])].filter(Boolean) : [];
  const did = touched.length ? `Corrected the drawn sides: ${touched.length > 4 ? `${touched.length} parts` : touched.join(', ')}` : before && !input.sides ? 'Checked the drawn sides again' : `Drew ${drawn.length} side${drawn.length === 1 ? '' : 's'}: ${drawn.join(', ')}`;
  const took = traced ? `, ${traced} outline${traced === 1 ? '' : 's'} traced from it` : '';
  const summary = overlap === null ? did : `${did} (${Math.round(overlap)}% overlaps your picture${took}${!ready && (off || poor.length || estimate) ? ', not good enough yet' : ''})`;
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
  return `The sides you drew are not right yet, and the user has not been shown them: ${d.faults.join('; ')}. Hold the sheet against the user's picture. If the whole drawing is off in one way (turned, tilted), the angle is wrong: run match_camera again with points read closer. Kerf has already moved and sized single parts to the picture, so one that still does not fit has the wrong shape: look at it in the picture and draw what is there, and give the end view its true sections. (Drawing ${d.tries} of ${MOST_TRIES}.)`;
}

/**
 * Shows the user a drawing that the assistant stopped correcting before it lined
 * up, with a warning on it: at the end of a reply they always have something to
 * answer. Null when there is nothing to show.
 */
export async function showAsItIs(ctx: ToolContext): Promise<ToolOutcome | null> {
  const d = ctx.sides?.now;
  if (!d || !d.waiting || d.ready) return null;
  const pic = pickPicture(ctx, d.image);
  if (pic.camera && !pic.exact && pic.cornered && d.tries < MOST_TRIES) {
    // never put on the picture, for want of a measured angle: better through the estimate than not at all
    d.tries = MOST_TRIES - 1;
    return drawSides(ctx, { image: d.image });
  }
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
