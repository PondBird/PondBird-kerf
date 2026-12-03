import type { App } from '../app';
import { AssistantError, MODELS } from '../ai/agent';
import type { ToolOutcome } from '../ai/tools';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

const TOOL_LABEL: Record<string, string> = {
  get_design: 'Reading the design',
  create_part: 'Adding a part',
  update_part: 'Editing a part',
  combine: 'Combining bodies',
  create_pattern: 'Making a pattern',
  duplicate_part: 'Duplicating',
  delete_parts: 'Deleting',
  ungroup: 'Ungrouping',
  get_properties: 'Measuring',
  check_fit: 'Checking fit',
  capture_view: 'Looking at the model',
  select_parts: 'Selecting',
  setup_simulation: 'Setting up the stress test',
  run_simulation: 'Running the stress test',
};

const EXAMPLES = [
  'Design a wall shelf bracket in 6061 aluminium that holds 15 kg, then check it with a stress test',
  'Add four M5 counterbored holes 8 mm in from the corners of the selected plate',
  'Make a pair of module 1.5 spur gears with a 2:1 ratio, meshed at the right centre distance',
  'Is this part strong enough? Run a stress test and suggest improvements',
];

/** Inline **bold** and `code`, built as DOM nodes (model text is never parsed as HTML). */
function inline(s: string): (Node | string)[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part) => {
    if (part.startsWith('**') && part.endsWith('**')) return h('strong', {}, part.slice(2, -2));
    if (part.startsWith('`') && part.endsWith('`')) return h('code', {}, part.slice(1, -1));
    return part;
  });
}

function markdown(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let list: HTMLElement | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length) frag.append(h('p', {}, inline(para.join(' '))));
    para = [];
  };
  for (const line of text.split('\n')) {
    const item = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    if (item) {
      flush();
      const ordered = !!item[1];
      if (!list || (list.tagName === 'OL') !== ordered) {
        list = h(ordered ? 'ol' : 'ul', {});
        frag.append(list);
      }
      list.append(h('li', {}, inline(item[2])));
      continue;
    }
    if (!line.trim()) { flush(); list = null; continue; }
    const head = line.match(/^#{1,4}\s+(.*)$/);
    if (head) { flush(); list = null; frag.append(h('p', { class: 'md-head' }, inline(head[1]))); continue; }
    list = null;
    para.push(line.trim());
  }
  flush();
  return frag;
}

export function createAssistant(app: App, openSettings: () => void) {
  const log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
  const input = h('textarea', {
    class: 'composer-input', rows: 1, placeholder: 'Describe what to build or change',
    'aria-label': 'Message the design assistant',
  });
  const sendBtn = h('button', { class: 'send', type: 'button', 'aria-label': 'Send' }, svgIcon(ICONS.send, 18));
  const modelLabel = h('button', { class: 'model-chip', type: 'button', title: 'Change model in Settings', onclick: openSettings });
  const newChat = h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'New conversation', title: 'New conversation',
    onclick: () => {
      if (running) return;
      app.assistant.reset();
      log.replaceChildren();
      renderEmpty();
    },
  }, svgIcon(ICONS.newchat, 17));
  const el = h('aside', { class: 'assistant', 'aria-label': 'Design assistant' },
    h('header', { class: 'assistant-head' },
      h('div', { class: 'assistant-title' }, svgIcon(ICONS.sparkle, 17), h('h2', {}, 'Assistant')),
      modelLabel, newChat),
    log,
    h('div', { class: 'composer' }, input, sendBtn),
    h('p', { class: 'composer-note' }, 'The assistant edits your design directly. Every reply is one undo step.'));

  let running: AbortController | null = null;

  function renderModel() {
    const m = MODELS.find((x) => x.id === app.settings.model);
    modelLabel.textContent = m ? m.label.replace('Claude ', '') : app.settings.model;
  }

  function keyCard(): HTMLElement {
    const id = 'key-inline';
    const keyInput = h('input', { id, type: 'password', autocomplete: 'off', placeholder: 'sk-ant-…', spellcheck: false });
    const save = () => {
      const v = keyInput.value.trim();
      if (!v) return;
      app.saveSettings({ ...app.settings, apiKey: v });
      toast('API key saved in this browser.');
      log.replaceChildren();
      renderEmpty();
    };
    keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    return h('div', { class: 'key-card' },
      h('h3', {}, 'Connect Claude'),
      h('p', {}, 'Paste an Anthropic API key to use the assistant. It is stored only in this browser and sent only to api.anthropic.com.'),
      h('label', { for: id, class: 'visually-hidden' }, 'Anthropic API key'),
      h('div', { class: 'key-row' }, keyInput, h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save key')),
      h('p', { class: 'muted small' }, 'Create a key in the Claude Console under Settings, API keys.'));
  }

  function renderEmpty() {
    if (log.childElementCount) return;
    if (!app.settings.apiKey) {
      log.append(keyCard());
      return;
    }
    log.append(h('div', { class: 'chat-empty' },
      h('p', {}, 'Ask for a part, a change, or a check. The assistant builds in the viewport, looks at the result, and can run a stress test.'),
      h('div', { class: 'examples' }, EXAMPLES.map((ex) => h('button', {
        class: 'example', type: 'button', onclick: () => { input.value = ex; autosize(); input.focus(); },
      }, ex)))));
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(180, input.scrollHeight)}px`;
  }

  const scroll = () => {
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    if (near) log.scrollTop = log.scrollHeight;
  };

  async function send() {
    const text = input.value.trim();
    if (!text || running) return;
    if (!app.settings.apiKey) {
      log.replaceChildren(keyCard());
      return;
    }
    log.querySelector('.chat-empty')?.remove();
    input.value = '';
    autosize();
    log.append(h('div', { class: 'msg user' }, text));
    const turn = h('div', { class: 'msg assistant' });
    log.append(turn);
    log.scrollTop = log.scrollHeight;

    let textEl: HTMLElement | null = null;
    let textBuf = '';
    let noteEl: HTMLElement | null = null;
    let pending = 0;
    const tools = new Map<string, HTMLElement>();
    const thinking = h('div', { class: 'working' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'Working');
    turn.append(thinking);
    const docBefore = app.store.doc;
    const flushText = () => {
      pending = 0;
      if (textEl) textEl.replaceChildren(markdown(textBuf));
      scroll();
    };

    running = new AbortController();
    setRunning(true);
    try {
      await app.assistant.send(text, {
        onStep: () => { textEl = null; textBuf = ''; noteEl = null; },
        onText: (d) => {
          if (!textEl) {
            textEl = h('div', { class: 'md' });
            turn.insertBefore(textEl, thinking);
          }
          textBuf += d;
          if (!pending) pending = requestAnimationFrame(flushText);
        },
        onProgress: (d) => {
          if (!d) {
            noteEl = h('p', { class: 'note' });
            turn.insertBefore(noteEl, thinking);
            return;
          }
          if (!noteEl) { noteEl = h('p', { class: 'note' }); turn.insertBefore(noteEl, thinking); }
          noteEl.textContent += d;
          scroll();
        },
        onToolStart: (id, name) => {
          textEl = null;
          textBuf = '';
          const row = h('div', { class: 'tool-call running' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { class: 'tool-text' }, TOOL_LABEL[name] ?? name));
          tools.set(id, row);
          turn.insertBefore(row, thinking);
          scroll();
        },
        onToolDone: (id, _name, outcome: ToolOutcome) => {
          const row = tools.get(id);
          if (!row) return;
          row.className = `tool-call ${outcome.isError ? 'failed' : 'ok'}`;
          row.replaceChildren(svgIcon(outcome.isError ? ICONS.alert : ICONS.check, 14), h('span', { class: 'tool-text' }, outcome.summary));
          if (outcome.image) {
            const img = h('img', { src: outcome.image, alt: outcome.summary, class: 'thumb' });
            const btn = h('button', { class: 'thumb-btn', type: 'button', 'aria-label': 'Enlarge image', onclick: () => showImage(outcome.image!) }, img);
            row.after(btn);
          }
          scroll();
        },
      }, running.signal);
    } catch (e) {
      const err = e instanceof AssistantError ? e : new AssistantError(e instanceof Error ? e.message : String(e), 'other');
      turn.insertBefore(h('div', { class: 'error-note', role: 'alert' }, err.message,
        err.kind === 'auth' ? h('button', { class: 'btn small', type: 'button', onclick: openSettings }, 'Open settings') : null), thinking);
    } finally {
      if (pending) cancelAnimationFrame(pending);
      flushText();
      thinking.remove();
      const stopped = running?.signal.aborted;
      running = null;
      setRunning(false);
      if (stopped) turn.append(h('p', { class: 'note' }, 'Stopped.'));
      if (app.store.doc !== docBefore && app.store.undoLabel === 'Assistant changes') {
        const undo = h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: () => {
            if (app.store.undoLabel === 'Assistant changes') { app.store.undo(); undo.replaceWith(h('span', { class: 'muted small' }, 'Changes undone.')); }
            else toast('Other changes were made after this reply. Use Undo in the top bar instead.');
          },
        }, svgIcon(ICONS.undo, 14), 'Undo these changes');
        turn.append(undo);
      }
      scroll();
    }
  }

  function setRunning(on: boolean) {
    sendBtn.replaceChildren(svgIcon(on ? ICONS.stop : ICONS.send, 18));
    sendBtn.setAttribute('aria-label', on ? 'Stop' : 'Send');
    sendBtn.classList.toggle('stop', on);
    el.classList.toggle('busy', on);
  }

  function showImage(src: string) {
    const dlg = h('dialog', { class: 'dialog image-dialog', onclose: () => dlg.remove() },
      h('img', { src, alt: 'What the assistant saw' }),
      h('form', { method: 'dialog' }, h('button', { class: 'btn', type: 'submit' }, 'Close')));
    document.body.append(dlg);
    dlg.showModal();
  }

  sendBtn.addEventListener('click', () => (running ? running.abort() : send()));
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  renderModel();
  renderEmpty();
  return {
    el,
    focus: () => input.focus(),
    refresh: () => {
      renderModel();
      if (!running && app.settings.apiKey && log.querySelector('.key-card')) {
        log.replaceChildren();
        renderEmpty();
      }
    },
  };
}
