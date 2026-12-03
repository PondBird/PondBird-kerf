import type { ToolOutcome } from './tools';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh';

/** Model choice when Kerf runs inside Claude: the viewer's plan decides which model serves each tier. */
export type ModelTier = 'default' | 'complex' | 'quick';

/** What the chat panel hears while the assistant works. */
export interface AgentEvents {
  /** Text the assistant writes to the user. */
  onText(delta: string): void;
  /** A short progress note between tool calls. */
  onProgress(text: string): void;
  onToolStart(id: string, name: string): void;
  onToolDone(id: string, name: string, outcome: ToolOutcome): void;
  /** Called when a new assistant message starts, so the UI can open a new text block. */
  onStep(): void;
  /** Claude withdrew what it had written so far: clear the text of this reply. */
  onRetract?(): void;
}

export type AssistantErrorKind =
  | 'auth' | 'billing' | 'rate' | 'usage' | 'overloaded' | 'refusal' | 'network'
  /** The assistant cannot run in this view at all (not allowed, not available). */
  | 'unavailable'
  | 'other';

export class AssistantError extends Error {
  constructor(message: string, readonly kind: AssistantErrorKind) {
    super(message);
  }
}

/** One way of running the assistant: the Anthropic API with the user's key, or the viewer's Claude account. */
export interface AssistantBackend {
  send(text: string, events: AgentEvents, signal: AbortSignal): Promise<void>;
  reset(): void;
}
