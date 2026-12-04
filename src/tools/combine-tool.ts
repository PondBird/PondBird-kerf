/**
 * Join, Cut and Intersect by clicking: with one body selected (or none), the
 * button waits for a click on the body to combine with. Join and Cut carry on,
 * so more bodies can be added or cut away one click at a time.
 */
import type { App } from '../app';
import type { CombineOp } from '../core/types';
import { topLevelOf } from '../core/doc';
import { h, toast } from '../ui/dom';
import type { BuildTool } from './tool';

const VERB: Record<CombineOp, string> = { union: 'Join', subtract: 'Cut', intersect: 'Intersect' };

export function createCombineTool(app: App): BuildTool & { op: CombineOp; first: string | null } {
  const doc = () => app.store.doc;
  const name = (id: string) => doc().nodes[id]?.name ?? 'the body';
  const label = h('span', { class: 'tool-note' });
  const tool: BuildTool & { op: CombineOp; first: string | null } = {
    kind: 'combine',
    label: 'Join',
    op: 'union',
    first: null,
    cursor: 'pointer',
    bar: h('div', { class: 'tool-controls' }, label),
    hint() {
      const f = tool.first && doc().nodes[tool.first] ? tool.first : null;
      if (!f) return tool.op === 'subtract' ? 'Click the body to cut from. Esc stops.' : `Click the first body to ${VERB[tool.op].toLowerCase()}. Esc stops.`;
      return tool.op === 'union' ? `Click a body to join to ${name(f)}. Esc stops.`
        : tool.op === 'subtract' ? `Click a body to cut away from ${name(f)}. Esc stops.`
        : `Click the body to intersect with ${name(f)}. Esc stops.`;
    },
    accepts: (id) => id !== tool.first,
    move(_e, hit) {
      app.viewport.hoverBody(hit ? hit.id : null);
    },
    click(_e, hit) {
      if (!hit) return;
      const id = topLevelOf(doc(), hit.id);
      if (!tool.first || !doc().nodes[tool.first]) {
        tool.first = id;
        app.store.select([id]);
        app.setStatus(tool.hint());
        return;
      }
      if (id === tool.first) return;
      const made = app.combineBodies(tool.op, [tool.first, id]);
      if (!made) return;
      if (tool.op === 'intersect') { tool.ended?.(); app.stopTool(); return; }
      tool.first = made;
      app.viewport.hoverBody(null);
      label.textContent = tool.op === 'union' ? 'Click more bodies to join them too.' : 'Click more bodies to cut them away too.';
    },
    leave() { app.viewport.hoverBody(null); },
    refresh() {
      tool.label = VERB[tool.op];
      label.textContent = tool.op === 'union' ? 'Joined bodies become one solid. Bodies a hair apart are closed up first.'
        : tool.op === 'subtract' ? 'The bodies you click are cut away from the first one.'
        : 'Only the part where the two bodies overlap is kept.';
    },
    stop() { tool.first = null; app.viewport.hoverBody(null); },
  };
  return tool;
}

/** Starts Join, Cut or Intersect: at once with two or more selected, else by clicking. */
export function startCombine(app: App, op: CombineOp) {
  const sel = app.store.selection.filter((id) => app.store.doc.nodes[id]);
  if (sel.length >= 2) { app.combineSelected(op); return; }
  app.startTool('combine', { op, first: sel.length ? topLevelOf(app.store.doc, sel[0]) : null });
  if (!sel.length) toast(`Click the ${op === 'subtract' ? 'body to cut from' : 'first body'}, then the ${op === 'subtract' ? 'bodies to cut away' : 'body to combine it with'}.`, 'info', 5000);
}
