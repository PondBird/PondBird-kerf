/**
 * What the assistant's tools share: the context they run in, how they answer,
 * and small helpers for numbers, pictures and meshes.
 */
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import type { Store } from '../core/store';
import type { GeometryEngine } from '../core/kernel';
import type { Doc, Vec3 } from '../core/types';
import type { SimResult } from '../sim/run';
import type { PrintSettings } from '../core/print/printers';
import type { PrintItem } from '../core/print/layout';
import type { Manifold } from 'manifold-3d';
import type { DrawnMesh, PhotoCamera } from './camera';
import type { PictureRef } from './picture';
import type { DrawnSides } from './sides';
import type { Subject } from './vision';

/** The design as a photo's camera sees it: the part of the picture to show, in its pixels. */
export interface PhotoShot { camera: PhotoCamera; crop: [number, number, number, number]; width?: number }

export interface ToolContext {
  store: Store;
  engine: GeometryEngine;
  /** A render of the design (a JPEG data URL) from a named view, from a direction [x, y, z] toward the camera, or as a photo's camera sees it. */
  capture(view: string | Vec3 | PhotoShot, ids?: string[]): string;
  /** The spacing of the ground grid's finer lines in the last picture, mm; the stronger ones are ten times as far apart. */
  gridUnit?(): number;
  /** Selects and frames parts so the user can see them. */
  focus(ids: string[]): void;
  /** Runs the document's simulation setup and shows the result in the viewport. */
  simulate(signal?: AbortSignal): Promise<SimResult>;
  /** Switches the user's view to Run mode, where the motors turn what they drive. */
  showRun?(): void;
  /** Switches the user's view to the Simulate tab (real-world physics) and plays it. */
  showPhysics?(): void;
  /** Opens a circuit in Circuit Build: its schematic, or its printed board; and the code of one of its boards. */
  showCircuit?(id: string, view: 'circuit' | 'pcb', board?: string): void;
  /** The open circuit or board in 3D as a picture, a data URL. */
  circuitPicture?(): string | null;
  /** Switches the user's view to the 3D design. */
  showDesign?(): void;
  /** Opens the Cost and carbon panel at a batch size. */
  showCost?(quantity: number): void;
  /** Opens the 3D print window with these settings and parts. */
  showPrint?(settings: PrintSettings, items: PrintItem[]): void;
  /** The print settings the user last chose. */
  printDefaults?(): Partial<PrintSettings>;
  /** The pictures attached so far in this conversation, oldest first. */
  pictures?(): PictureRef[];
  /** Adds a picture made from one of them (a face straightened, a side drawn), in place of picture `instead` if given, and returns its number. */
  addPicture?(ref: PictureRef, instead?: number): number;
  /** The sides the assistant drew in this conversation, for the user to check before it builds. */
  sides?: { now: DrawnSides | null };
  /** Whether tool results may carry images back to Claude (not in the Claude view's steps). */
  images?: boolean;
}

type ToolResultContent = Anthropic.Beta.BetaToolResultBlockParam['content'];

export interface ToolOutcome {
  content: ToolResultContent;
  isError: boolean;
  /** One line for the chat transcript. */
  summary: string;
  /** The summary is for the user to read, so it is shown whole, over several lines if need be. */
  whole?: boolean;
  /** Data URL of an image the assistant looked at, for the transcript. */
  image?: string;
  /** The image is for the user to read, so it is shown large. */
  large?: boolean;
  /** Answers offered as buttons under the reply: one that is sent, or one that leaves the user to write (with a hint). */
  answers?: Array<{ label: string; send: string } | { label: string; hint: string }>;
}

export const num = (d: string) => z.number().describe(d);
export const vec3 = (d: string) => z.array(z.number()).length(3).describe(d);
export const vec2 = z.array(z.number()).length(2);

export const r = (v: number, d = 3) => {
  const x = Number(v.toFixed(d));
  return Object.is(x, -0) ? 0 : x;
};
export const rv = (v: number[]) => v.map((x) => r(x)) as Vec3;

export function worldBox(doc: Doc, engine: GeometryEngine, id: string) {
  const m = engine.worldSolid(doc, id);
  if (!m) return null;
  try {
    const b = m.boundingBox();
    return { min: rv(b.min), max: rv(b.max), size: rv([b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]) };
  } finally {
    m.delete();
  }
}

export function ok(summary: string, data: unknown, image?: string): ToolOutcome {
  return { content: JSON.stringify(data), isError: false, summary, image };
}

export function fail(summary: string, message: string): ToolOutcome {
  return { content: message, isError: true, summary };
}

/** A solid's triangles, for drawing it as a picture sees it. */
export function meshOfSolid(m: Manifold): DrawnMesh {
  const mesh = m.getMesh(), n = mesh.numProp, P = mesh.vertProperties, positions = new Float32Array((P.length / n) * 3);
  for (let i = 0, j = 0; i < P.length; i += n, j += 3) { positions[j] = P[i]; positions[j + 1] = P[i + 1]; positions[j + 2] = P[i + 2]; }
  return { positions, indices: mesh.triVerts };
}

export function meshesOf(engine: GeometryEngine, doc: Doc, ids: string[]) {
  return ids.flatMap((id) => {
    const m = engine.worldSolid(doc, id);
    if (!m) return [];
    try {
      return [meshOfSolid(m)];
    } finally {
      m.delete();
    }
  });
}

/** The picture meant when none is named: the latest real one, not a side the assistant drew. */
export function defaultPicture(ctx: ToolContext): number {
  const list = ctx.pictures?.() ?? [];
  for (let i = list.length; i > 0; i--) if (!list[i - 1].drawn) return i;
  return Math.max(1, list.length);
}

export function pickPicture(ctx: ToolContext, index?: number): PictureRef {
  const list = ctx.pictures?.() ?? [];
  if (!list.length) throw new Error('No picture has been attached in this conversation. Ask the user to attach one.');
  const i = index ?? defaultPicture(ctx);
  if (i < 1 || i > list.length) throw new Error(`There ${list.length === 1 ? 'is 1 picture' : `are ${list.length} pictures`} in this conversation; image must be 1 to ${list.length}.`);
  return list[i - 1];
}

/** Warnings about how far a trace can be trusted. */
export function subjectNotes(s: Subject): string[] {
  const out: string[] = [];
  if (s.coverage > 0.85) out.push('The subject fills almost the whole picture, so the background may not have been found. Give a region round the subject, or background "light" or "dark".');
  if (s.touchesEdge) out.push('The subject reaches the edge of the picture (or region), so part of it may be cut off.');
  if (s.separation < 0.55) out.push('The subject does not stand out clearly from the background: check the trace with show, or give a region or background.');
  return out;
}
export const canDraw = () => typeof document !== 'undefined' && typeof createImageBitmap === 'function';

export function withImage(summary: string, data: unknown, url: string, caption: string): ToolOutcome {
  return {
    content: [
      { type: 'text', text: JSON.stringify(data) },
      { type: 'text', text: caption },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) } },
    ],
    isError: false,
    summary,
    image: url,
  };
}

