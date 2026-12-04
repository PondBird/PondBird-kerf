import { describe, expect, it } from 'vitest';
import { createCommands } from '../src/ui/commands';
import type { App } from '../src/app';

const key = (k: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
  ({ key: k, ctrlKey: !!mods.ctrl, metaKey: false, shiftKey: !!mods.shift, altKey: false }) as KeyboardEvent;

describe('commands', () => {
  const cmds = createCommands({} as App, { openToolbox: () => {} });

  it('gives every key to one command only', () => {
    const keys = cmds.list.filter((c) => c.key).map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('uses the Fusion keys', () => {
    const want: Record<string, string> = {
      L: 'sketch.line', R: 'sketch.rect', C: 'sketch.circle', E: 'create.extrude', Q: 'modify.presspull',
      F: 'modify.fillet', H: 'modify.hole', J: 'assemble.joint', A: 'modify.appearance', I: 'inspect.measure', S: 'toolbox',
    };
    for (const [k, id] of Object.entries(want)) {
      expect(cmds.forKey(key(k.toLowerCase()))?.id, k).toBe(id);
    }
    expect(cmds.forKey(key('R', { shift: true }))?.id).toBe('modify.rotate');
    expect(cmds.forKey(key('F', { shift: true }))?.id).toBe('view.fit');
    expect(cmds.forKey(key('z', { ctrl: true }))?.id).toBe('edit.undo');
    expect(cmds.forKey(key('?', { shift: true }))?.id).toBe('help');
  });

  it('has unique ids', () => {
    const ids = cmds.list.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
