import { DEFAULT_PHYSICS } from '../src/physics/model';
import type { Doc } from '../src/core/types';

/** A design whose joints move with nothing real to drive them, to try the joints themselves. */
export const pretend = (doc: Doc): Doc => ({ ...doc, physics: { ...DEFAULT_PHYSICS, ...doc.physics, pretend: true } });
