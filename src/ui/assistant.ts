import type { App } from '../app';
import { BACKEND } from '@backend';
import { AssistantError, type ChatImage } from '../ai/types';
import { isImageFile, prepareImage } from '../ai/images';
import type { ToolOutcome } from '../ai/tools';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

const TOOL_LABEL: Record<string, string> = {
  get_design: 'Reading the design',
  create_part: 'Adding a part',
  add_component: 'Adding a component',
  run_mechanism: 'Running the motors',
  mount_component: 'Mounting a component',
  change_component: 'Changing a component',
  check_manufacturing: 'Checking it can be made',
  route_cable: 'Routing a cable',
  estimate_cost: 'Estimating cost and carbon',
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
  stress_test: 'Running the stress test',
  build_model: 'Building the model',
  look_at_picture: 'Looking closer at the picture',
  match_camera: 'Finding where the camera was',
  measure_in_picture: 'Measuring in the picture',
  outline_in_picture: 'Taking an outline from the picture',
  trace_image: 'Tracing the picture',
  inspect_part: 'Looking closer at a part',
  draw_sides: 'Drawing the sides the picture does not show',
  keep_better: 'Checking which version matches your picture better',
  compare_with_image: 'Comparing with the picture',
  refine_to_image: 'Tuning the sizes to the picture',
  fit_to_image: 'Tuning the depths to the picture',
  carve_with_image: 'Carving to the picture',
  paint_from_image: 'Colouring from the picture',
  add_joints: 'Joining the moving parts',
  test_motion: 'Testing how it moves',
  circuit_parts: 'Finding circuit parts',
  build_circuit: 'Building the circuit',
  read_circuit: 'Reading the circuit',
  write_code: 'Writing code',
  run_circuit: 'Running the circuit',
  make_pcb: 'Making the circuit board',
  add_circuit_to_design: 'Adding the circuit to the design',
};

const EXAMPLES = [
  'Design a wall shelf bracket in 6061 aluminium that holds 15 kg, then check it with a stress test',
  'Add four M5 counterbored holes 8 mm in from the corners of the selected plate',
  'Make a pair of module 1.5 spur gears with a 2:1 ratio, meshed at the right centre distance',
  'Is this part strong enough? Run a stress test and suggest improvements',
];

/** Goes with a message that has pictures: whether the user wants to check the sides they do not show. */
const SIDES_NOTE = {
  on: '[Kerf: the user wants to check the missing sides before you build. When the camera is matched and you know the parts, draw the sides with draw_sides, then stop and let the user check the sheet. Build without it only when the object is plainly the same all round (a ball, a vase, a bottle), when the pictures already show every side that matters, or when the request is a small change to what is there.]',
  off: '[Kerf: the user does not want to check drawn sides first: build without waiting for them.]',
};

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
  // pictures: attach, paste or drop a photo, sketch or drawing, then ask for all of it or a part
  const fileInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif', multiple: true, hidden: true, 'aria-hidden': 'true', tabindex: -1 });
  const attachBtn = h('button', {
    class: 'attach', type: 'button', 'aria-label': 'Attach a picture', title: 'Attach a photo, sketch or drawing (or paste or drop one here)',
    onclick: () => fileInput.click(),
  }, svgIcon(ICONS.image, 18));
  const attachRow = h('div', { class: 'attachments', hidden: true, 'aria-label': 'Pictures to send' });
  let attached: ChatImage[] = [];
  let preparing = 0;
  const modelLabel = h('button', { class: 'model-chip', type: 'button', title: 'Change model in Settings', onclick: openSettings });
  const newChat = h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'New conversation', title: 'New conversation',
    onclick: () => {
      if (running) return;
      app.assistant.reset();
      for (const img of attached) URL.revokeObjectURL(img.url);
      attached = [];
      renderAttached();
      log.replaceChildren();
      renderEmpty();
    },
  }, svgIcon(ICONS.newchat, 17));
  const note = h('p', { class: 'composer-note' });
  const el = h('aside', { class: 'assistant', 'aria-label': 'Design assistant' },
    h('header', { class: 'assistant-head' },
      h('div', { class: 'assistant-title' }, svgIcon(ICONS.sparkle, 17), h('h2', {}, 'Assistant')),
      modelLabel, newChat),
    log,
    attachRow,
    h('div', { class: 'composer' }, attachBtn, input, sendBtn, fileInput),
    note);

  let running: AbortController | null = null;

  function renderModel() {
    modelLabel.textContent = BACKEND.chipLabel(app.settings);
    note.textContent = BACKEND.composerNote(app);
  }

  function setupCard(): HTMLElement {
    return BACKEND.setupCard(app, () => {
      if (running || !log.querySelector('.key-card')) return;
      log.replaceChildren();
      renderEmpty();
      if (BACKEND.ready(app)) input.focus();
    });
  }

  function renderEmpty() {
    if (log.childElementCount) return;
    if (!BACKEND.ready(app)) {
      log.append(setupCard());
      return;
    }
    log.append(h('div', { class: 'chat-empty' },
      h('p', {}, BACKEND.intro),
      h('p', { class: 'chat-tip' }, svgIcon(ICONS.image, 15), 'Have a photo or sketch? Attach, paste or drop it here and ask for the whole thing or just one part of it.'),
      h('div', { class: 'examples' }, EXAMPLES.map((ex) => h('button', {
        class: 'example', type: 'button', onclick: () => { input.value = ex; autosize(); input.focus(); },
      }, ex)))));
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(180, input.scrollHeight)}px`;
  }

  // The chat follows its end until the person scrolls up, and again once they are back
  // down. Measuring after something was added is too late: a tall picture alone is more
  // than any margin.
  let following = true, lastTop = 0;
  log.addEventListener('scroll', () => {
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    if (near) following = true;
    else if (log.scrollTop < lastTop - 2) following = false;
    lastTop = log.scrollTop;
  });
  const scroll = () => { if (following) log.scrollTop = log.scrollHeight; };
  // the message box growing takes room from the chat
  new ResizeObserver(scroll).observe(log);

  /** Sends what is in the box, or a given answer (leaving the box as it is). */
  async function send(given?: string) {
    if (running) return;
    if (preparing) { toast('The picture is still loading. Send again in a moment.'); return; }
    const images = given ? [] : attached;
    const text = given ?? (input.value.trim() || (images.length ? `Make the object in ${images.length === 1 ? 'this picture' : 'these pictures'}.` : ''));
    if (!text) return;
    if (!BACKEND.ready(app)) {
      log.replaceChildren(setupCard());
      return;
    }
    log.querySelector('.chat-empty')?.remove();
    log.querySelectorAll('.answers').forEach((a) => a.remove());
    if (!given) {
      input.value = '';
      attached = [];
    }
    renderAttached();
    autosize();
    log.append(h('div', { class: 'msg user' },
      images.length ? h('div', { class: 'msg-images' }, images.map((img) => h('button', {
        class: 'msg-image', type: 'button', 'aria-label': `Enlarge ${img.name}`, onclick: () => showImage(img.url, img.name),
      }, h('img', { src: img.url, alt: img.name })))) : null,
      text));
    const turn = h('div', { class: 'msg reply' });
    log.append(turn);
    following = true;
    scroll();

    let textEl: HTMLElement | null = null;
    let textBuf = '';
    let noteEl: HTMLElement | null = null;
    let pending = 0;
    let answers: ToolOutcome['answers'];
    const tools = new Map<string, HTMLElement>();
    const thinking = h('div', { class: 'working' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'Working');
    turn.append(thinking);
    const docBefore = app.store.doc;
    const flushText = () => {
      pending = 0;
      if (textEl) textEl.replaceChildren(markdown(textBuf));
      scroll();
    };
    // Text is drawn once per frame; draw what is waiting before starting a new block,
    // or the end of a sentence written just before a tool call would be lost.
    const endText = () => {
      if (pending) { cancelAnimationFrame(pending); flushText(); }
      textEl = null;
      textBuf = '';
    };

    running = new AbortController();
    setRunning(true);
    try {
      await app.assistant.send(images.length ? `${text}\n\n${app.settings.sidesFirst ? SIDES_NOTE.on : SIDES_NOTE.off}` : text, {
        onStep: () => { endText(); noteEl = null; },
        onText: (d) => {
          if (!textEl) {
            textEl = h('div', { class: 'md' });
            turn.insertBefore(textEl, thinking);
          }
          textBuf += d;
          if (!pending) pending = requestAnimationFrame(flushText);
        },
        onRetract: () => {
          endText();
          turn.querySelectorAll('.md').forEach((m) => m.remove());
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
          endText();
          const row = h('div', { class: 'tool-call running' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { class: 'tool-text' }, TOOL_LABEL[name] ?? name));
          tools.set(id, row);
          turn.insertBefore(row, thinking);
          scroll();
        },
        onToolDone: (id, _name, outcome: ToolOutcome) => {
          const row = tools.get(id);
          if (!row) return;
          row.className = `tool-call ${outcome.isError ? 'failed' : 'ok'}${outcome.whole ? ' whole' : ''}`;
          row.replaceChildren(svgIcon(outcome.isError ? ICONS.alert : ICONS.check, 14), h('span', { class: 'tool-text' }, outcome.summary));
          if (outcome.image) {
            const img = h('img', { src: outcome.image, alt: outcome.summary, class: 'thumb', onload: scroll });
            if (outcome.large) turn.querySelectorAll('.thumb-btn.large').forEach((b) => b.classList.remove('large'));
            const btn = h('button', { class: `thumb-btn${outcome.large ? ' large' : ''}`, type: 'button', 'aria-label': 'Enlarge image', onclick: () => showImage(outcome.image!) }, img);
            row.after(btn);
          }
          if (outcome.answers) answers = outcome.answers;
          scroll();
        },
      }, running.signal, images);
    } catch (e) {
      const err = e instanceof AssistantError ? e : new AssistantError(e instanceof Error ? e.message : String(e), 'other');
      turn.insertBefore(h('div', { class: 'error-note', role: 'alert' }, err.message, BACKEND.errorAction(err, openSettings)), thinking);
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
      if (answers) {
        turn.append(h('div', { class: 'answers' }, answers.map((a, i) => h('button', {
          class: `btn small${i ? '' : ' primary'}`, type: 'button',
          onclick: () => {
            if ('send' in a) { void send(a.send); return; }
            input.placeholder = a.hint;
            autosize();
            input.focus();
          },
        }, a.label))));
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

  function showImage(src: string, alt = 'What the assistant saw') {
    const dlg = h('dialog', { class: 'dialog image-dialog', onclose: () => dlg.remove() },
      h('img', { src, alt }),
      h('form', { method: 'dialog' }, h('button', { class: 'btn', type: 'submit' }, 'Close')));
    document.body.append(dlg);
    dlg.showModal();
  }

  function renderAttached() {
    attachRow.hidden = !attached.length && !preparing;
    attachRow.replaceChildren(
      ...attached.map((img, i) => h('div', { class: 'attachment' },
        h('img', { src: img.url, alt: img.name }),
        h('button', {
          class: 'attachment-remove', type: 'button', 'aria-label': `Remove ${img.name}`, title: 'Remove',
          onclick: () => { URL.revokeObjectURL(img.url); attached.splice(i, 1); renderAttached(); input.focus(); },
        }, svgIcon(ICONS.close, 12)))),
      ...(preparing ? [h('div', { class: 'attachment loading' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }))] : []),
      ...(attached.length ? [h('label', { class: 'sides-first', title: 'The assistant draws the sides your picture does not show and waits for you to check them. Untick it to build straight away.' },
        h('input', { type: 'checkbox', checked: app.settings.sidesFirst, onchange: (e: Event) => { app.saveSettings({ ...app.settings, sidesFirst: (e.target as HTMLInputElement).checked }); } }),
        'Check the missing sides before building')] : []));
    input.placeholder = attached.length
      ? 'Say what to make: all of it, or a part (like just the bracket), and any sizes you know'
      : 'Describe what to build or change';
    autosize();
  }

  async function addFiles(files: Iterable<File>) {
    const pics = [...files].filter(isImageFile);
    if (!pics.length) return;
    const max = await app.assistant.maxImages().catch(() => 0);
    if (!max) {
      toast('Pictures cannot be sent to Claude here. Describe the part in words instead.', 'error');
      return;
    }
    const room = max - attached.length;
    if (room <= 0) { toast(`Up to ${max} pictures per message.`); return; }
    if (pics.length > room) toast(`Up to ${max} pictures per message: added the first ${room}.`);
    for (const f of pics.slice(0, room)) {
      preparing++;
      renderAttached();
      try {
        attached.push(await prepareImage(f, f.name || 'pasted picture'));
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        preparing--;
        renderAttached();
      }
    }
    input.focus();
  }

  fileInput.addEventListener('change', () => {
    const files = [...(fileInput.files ?? [])];
    fileInput.value = '';
    void addFiles(files);
  });
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])].filter(isImageFile);
    if (!files.length) return;
    e.preventDefault();
    void addFiles(files);
  });
  // The sign that a picture can be dropped stays up only while the browser keeps saying that one is held over the
  // panel. Counting enters and leaves does not do: a cancelled drag, or a message drawn again under it, loses one.
  let dropTimer: ReturnType<typeof setTimeout> | undefined;
  const dropSign = (ms: number) => {
    clearTimeout(dropTimer);
    el.classList.toggle('dropping', ms > 0);
    if (ms > 0) dropTimer = setTimeout(() => el.classList.remove('dropping'), ms);
  };
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  el.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dropSign(1000); });
  el.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; dropSign(1000); });
  el.addEventListener('dragleave', (e) => {
    // only on to another part of the panel: it stays
    const to = e.relatedTarget;
    if (el.classList.contains('dropping') && !(to instanceof Node && el.contains(to))) dropSign(120);
  });
  el.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dropSign(0);
    void addFiles(e.dataTransfer!.files);
  });

  sendBtn.addEventListener('click', () => (running ? running.abort() : void send()));
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  const refresh = () => {
    renderModel();
    if (!running && BACKEND.ready(app) && log.querySelector('.key-card')) {
      log.replaceChildren();
      renderEmpty();
    }
  };
  BACKEND.onChange(refresh);
  renderModel();
  renderEmpty();
  return {
    el,
    focus: () => input.focus(),
    refresh,
  };
}
