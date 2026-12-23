import type { Doc } from './types';
import { createDoc } from './doc';
import { pruneJoints } from './joints';

export interface StoreEvent {
  doc: boolean;
  selection: boolean;
  label?: string;
}

type Listener = (e: StoreEvent) => void;

const MAX_HISTORY = 200;

/**
 * Holds the document, selection and undo history. Every change goes through
 * apply(), which edits a copy and only commits it if the edit succeeds, so a
 * failed edit never leaves the document half-changed.
 */
export class Store {
  doc: Doc;
  selection: string[] = [];
  private undoStack: { doc: Doc; label: string }[] = [];
  private redoStack: { doc: Doc; label: string }[] = [];
  private listeners = new Set<Listener>();
  private batch: { depth: number; start: Doc; label: string; changed: boolean } | null = null;

  constructor(doc: Doc = createDoc()) {
    this.doc = doc;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: StoreEvent) {
    for (const l of this.listeners) l(e);
  }

  apply<T>(label: string, fn: (draft: Doc) => T): T {
    const draft = structuredClone(this.doc);
    const result = fn(draft);
    if (draft.joints || draft.physics) pruneJoints(draft);
    const prev = this.doc;
    this.doc = draft;
    if (this.batch) {
      this.batch.changed = true;
    } else {
      this.pushUndo(prev, label);
    }
    this.pruneSelection();
    this.emit({ doc: true, selection: false, label });
    return result;
  }

  private pushUndo(doc: Doc, label: string) {
    this.undoStack.push({ doc, label });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Groups several apply() calls into one undo step. */
  beginBatch(label: string) {
    if (this.batch) {
      this.batch.depth++;
      return;
    }
    this.batch = { depth: 1, start: this.doc, label, changed: false };
  }

  endBatch() {
    if (!this.batch) return;
    if (--this.batch.depth > 0) return;
    const b = this.batch;
    this.batch = null;
    if (b.changed) this.pushUndo(b.start, b.label);
    this.emit({ doc: false, selection: false });
  }

  /** Ends the batch and puts the document back as it was when the batch began. */
  cancelBatch() {
    if (!this.batch) return;
    if (--this.batch.depth > 0) return;
    const b = this.batch;
    this.batch = null;
    if (b.changed) {
      this.doc = b.start;
      this.pruneSelection();
      this.emit({ doc: true, selection: false, label: `Cancel ${b.label}` });
    } else {
      this.emit({ doc: false, selection: false });
    }
  }

  /** True while a batch is open (for example, while the assistant is replying). */
  get inBatch() { return !!this.batch; }

  get canUndo() { return this.undoStack.length > 0 && !this.batch; }
  get canRedo() { return this.redoStack.length > 0 && !this.batch; }
  get undoLabel() { return this.undoStack.at(-1)?.label; }
  get redoLabel() { return this.redoStack.at(-1)?.label; }

  undo() {
    if (!this.canUndo) return;
    const entry = this.undoStack.pop()!;
    this.redoStack.push({ doc: this.doc, label: entry.label });
    this.doc = entry.doc;
    this.pruneSelection();
    this.emit({ doc: true, selection: true, label: `Undo ${entry.label}` });
  }

  redo() {
    if (!this.canRedo) return;
    const entry = this.redoStack.pop()!;
    this.undoStack.push({ doc: this.doc, label: entry.label });
    this.doc = entry.doc;
    this.pruneSelection();
    this.emit({ doc: true, selection: true, label: `Redo ${entry.label}` });
  }

  /** Replaces the document (open or new). Clears history. */
  load(doc: Doc) {
    this.doc = doc;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = [];
    this.emit({ doc: true, selection: true, label: 'Open' });
  }

  select(ids: string[]) {
    const next = [...new Set(ids)].filter((id) => this.doc.nodes[id]);
    if (next.length === this.selection.length && next.every((id, i) => id === this.selection[i])) return;
    this.selection = next;
    this.emit({ doc: false, selection: true });
  }

  toggleSelect(id: string) {
    this.select(this.selection.includes(id) ? this.selection.filter((s) => s !== id) : [...this.selection, id]);
  }

  private pruneSelection() {
    const before = this.selection.length;
    this.selection = this.selection.filter((id) => this.doc.nodes[id]);
    if (before !== this.selection.length) this.emit({ doc: false, selection: true });
  }
}
