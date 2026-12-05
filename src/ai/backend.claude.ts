/**
 * The assistant for the build of Kerf that runs inside Claude: Claude through the
 * viewer's own Claude account, with no API key. Replaces backend.ts in that build
 * (see vite.config.ts).
 */
import type { App } from '../app';
import type { Settings } from '../settings';
import type { BACKEND as WebBackend } from './backend';
import { sampleStatus, warmUp, whenSampleKnown } from '../claude';
import { SampleAssistant, TIER_LABEL } from './sample-agent';
import type { ToolContext } from './tools';
import type { AssistantBackend, ModelTier } from './types';
import { h } from '../ui/dom';

export function createBackend(ctx: ToolContext, settings: () => Settings): AssistantBackend {
  warmUp();
  return new SampleAssistant(ctx, () => settings().tier);
}

const TIERS: [ModelTier, string][] = [
  ['default', 'Balanced: good for most requests (default)'],
  ['complex', 'Most capable: best for whole parts and stress checks, slower'],
  ['quick', 'Quick: small edits and questions'],
];

export const BACKEND: typeof WebBackend = {
  settingsTitle: 'Settings',
  intro: 'Ask for a part, a change, or a check. The assistant builds in the viewport and can run a stress test. It uses your Claude account: the first time you send a message, Claude asks you to allow it.',

  composerNote(): string {
    return 'Uses your Claude account. Every reply is one undo step.';
  },

  onChange(fn: () => void): void {
    whenSampleKnown(fn);
  },

  chipLabel(s: Settings): string {
    return TIER_LABEL[s.tier] ?? TIER_LABEL.default;
  },

  ready(): boolean {
    return sampleStatus() === 'ready' && !SampleAssistant.blocked;
  },

  setupCard(_app: App, onReady: () => void): HTMLElement {
    if (SampleAssistant.blocked) {
      return h('div', { class: 'key-card' }, h('h3', {}, 'The assistant is off'), h('p', {}, SampleAssistant.blocked.message));
    }
    if (sampleStatus() === 'pending') {
      whenSampleKnown(onReady);
      return h('div', { class: 'key-card' },
        h('p', { class: 'key-status pending' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Connecting to Claude…'));
    }
    return h('div', { class: 'key-card' },
      h('h3', {}, 'The assistant needs Claude'),
      h('p', {}, 'The assistant works when Kerf is open in Claude and you are signed in. Designing, stress tests and exports all work here without it.'));
  },

  errorAction(): HTMLElement | null {
    return null;
  },

  settingsFields(app: App): { fieldsets: HTMLElement[]; read(): Partial<Settings> } {
    const tier = h('select', { id: 'set-tier' }, TIERS.map(([v, l]) => h('option', { value: v, selected: v === app.settings.tier }, l)));
    return {
      fieldsets: [
        h('fieldset', {}, h('legend', {}, 'Assistant'),
          h('div', { class: 'field wide' }, h('label', { for: 'set-tier' }, 'Model'), tier,
            h('p', { class: 'hint' }, 'Replies use your Claude account and count toward your plan\'s usage. If your plan does not include the model you pick, Claude uses the nearest one.'))),
      ],
      read: () => ({ tier: tier.value as ModelTier }),
    };
  },
};
