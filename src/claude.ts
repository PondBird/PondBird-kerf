/**
 * Access to the Claude artifact runtime, for the build of Kerf that runs inside
 * Claude. Outside Claude, `window.claude` is missing and everything here
 * reports "not available".
 */
import type { ModelTier } from './ai/types';
import { toast } from './ui/dom';
import type { Db } from './designs';

export type Turn = { role: 'user' | 'assistant'; content: string };

export interface SampleTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  execute(input: Record<string, unknown>, context: { signal: AbortSignal }): unknown;
}

export interface SampleOptions {
  onText?(update: { text: string; delta: string }): void;
  signal?: AbortSignal;
  tools?: SampleTool[];
  modelTier?: ModelTier;
  cache?: boolean;
  /** Pictures shown with the last user turn (the manifest declares sample images). */
  images?: Blob[];
}

export interface SampleResult {
  text: string;
  truncated: boolean;
  modelTierApplied?: ModelTier;
}

export interface SampleLimits {
  maxPromptBytes: number;
  tools?: { maxCount: number };
  images?: { maxCount: number; maxInputBytes: number; mediaTypes: string[] };
  modelTiers?: string[];
}

export interface SampleFn {
  (input: string | Turn[], options?: SampleOptions): Promise<SampleResult>;
  json<T = unknown>(input: string | Turn[], options?: SampleOptions): Promise<T>;
  limits(): Promise<SampleLimits>;
}

/** What a failed call rejects with: a plain object, not an Error. */
export interface SampleError {
  code: string;
  message: string;
  text?: string;
  reason?: string;
}

interface Downloads {
  save(request: { filename: string; data: string | Blob | ArrayBuffer | ArrayBufferView }): Promise<{ status: string }>;
}

interface ClaudeRuntime {
  use(name: string): Promise<unknown>;
}

function runtime(): ClaudeRuntime | null {
  const c = (window as unknown as { claude?: ClaudeRuntime }).claude;
  return c && typeof c.use === 'function' ? c : null;
}

function capability<T>(name: string): Promise<T | null> {
  const c = runtime();
  if (!c) return Promise.resolve(null);
  return c.use(name).then((v) => (v ?? null) as T | null, () => null);
}

let samplePromise: Promise<SampleFn | null> | null = null;
let sampleState: 'pending' | 'ready' | 'none' = 'pending';
const sampleWaiters = new Set<() => void>();

/** The `sample` capability, or null when this view cannot ask Claude. Resolves within about ten seconds. */
export function getSample(): Promise<SampleFn | null> {
  if (!samplePromise) {
    samplePromise = capability<SampleFn>('sample').then((fn) => {
      sampleState = fn ? 'ready' : 'none';
      for (const w of sampleWaiters) w();
      sampleWaiters.clear();
      return fn;
    });
  }
  return samplePromise;
}

export function sampleStatus(): 'pending' | 'ready' | 'none' {
  getSample();
  return sampleState;
}

/** Calls fn once the sample capability has resolved, either way. */
export function whenSampleKnown(fn: () => void) {
  if (sampleStatus() !== 'pending') fn();
  else sampleWaiters.add(fn);
}

let downloadsPromise: Promise<Downloads | null> | null = null;

/** Starts resolving capabilities early so the first click does not wait. */
export function warmUp() {
  getSample();
  downloadsPromise ??= capability<Downloads>('downloads');
}

/**
 * Offers a file to the viewer through Claude, which asks them to confirm. Only a few
 * file types are allowed (zip and json among them). Returns true if it was saved.
 */
export async function saveToViewer(filename: string, data: Blob | Uint8Array | string): Promise<boolean> {
  downloadsPromise ??= capability<Downloads>('downloads');
  const downloads = await downloadsPromise;
  if (!downloads) {
    toast('Saving files is not available here. Open Kerf in Claude in a web browser to save files.', 'error');
    return false;
  }
  try {
    await downloads.save({ filename, data });
    return true;
  } catch (e) {
    const code = (e as { code?: string } | null)?.code;
    if (code === 'declined') return false;
    if (code === 'rate_limited') toast('A save is already waiting for your answer. Finish that one first.', 'error');
    else if (code === 'host_unavailable') toast('This Claude app cannot save files. Open Kerf in a web browser or on a computer to save.', 'error');
    else if (code === 'too_large') toast('The file is too large to save here.', 'error');
    else toast('The file could not be saved here.', 'error');
    return false;
  }
}

interface UserCapability {
  id(): Promise<string | null>;
}

/**
 * The viewer's own private space for designs: their Claude account is their
 * Kerf account. Null outside Claude, when they are signed out, or when this
 * view does not offer storage.
 */
export async function getUserSpace(): Promise<{ db: Db; userId: string } | null> {
  const [db, user] = await Promise.all([capability<Db>('db'), capability<UserCapability>('user')]);
  if (!db || !user) return null;
  try {
    const userId = await user.id();
    return userId ? { db, userId } : null;
  } catch {
    return null;
  }
}
