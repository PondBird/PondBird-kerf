/** Along the bottom of the Circuit workspace: the code of each board, what the boards print, and what is wrong. */
import { LANGUAGE_NAME, startCode } from '../../circuit/code-starts';
import { boardsOf } from '../../circuit/model';
import { partDef } from '../../circuit/parts';
import type { CircuitSession } from '../../circuit/session';
import type { Circuit, CircuitPart, Language } from '../../circuit/types';
import { profileOf } from '../../twin/profiles';
import { confirmDialog } from '../confirm';
import { h, svgIcon } from '../dom';
import { ICONS } from '../icons';
import { issuesOf } from './pcb-view';
import { esc } from './svg-view';

const WORDS: Record<string, string> = {
  arduino: 'void int long float double bool boolean byte char unsigned short const static struct class enum if else for while do switch case break continue return true false HIGH LOW INPUT OUTPUT INPUT_PULLUP String include define uint8_t uint16_t uint32_t int8_t int16_t int32_t volatile new delete this public private',
  python: 'def class if elif else for while in not and or is return import from as with try except finally raise pass break continue lambda True False None global yield',
  verilog: 'module endmodule input output inout wire reg logic assign always initial begin end if else case casez endcase default for posedge negedge parameter localparam integer signed function endfunction generate endgenerate genvar or always_ff always_comb',
};
/** Colours for code: words of the language, numbers, text and notes. */
export function paintCode(code: string, language: string): string {
  if (language === 'hex') return esc(code);
  const note = language === 'python' ? '#[^\\n]*|"""[\\s\\S]*?(?:"""|$)|\'\'\'[\\s\\S]*?(?:\'\'\'|$)' : '//[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)';
  const words = new Set((WORDS[language] ?? '').split(' ')), re = new RegExp(`(${note})|("(?:\\\\.|[^"\\\\\\n])*"?|'(?:\\\\.|[^'\\\\\\n])*'?(?![a-zA-Z0-9_]))|(\\b\\d+'[bdhoBDHO][\\da-fA-FxXzZ_]+|\\b0[xXbB][\\da-fA-F]+|\\b\\d[\\d_]*(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)`, 'g');
  let out = '', at = 0;
  for (const m of code.matchAll(re)) {
    out += esc(code.slice(at, m.index)); at = m.index + m[0].length;
    out += m[1] ? `<i class="note">${esc(m[1])}</i>` : m[2] ? `<i class="str">${esc(m[2])}</i>` : m[3] ? `<i class="num">${esc(m[3])}</i>` : words.has(m[4]) ? `<i class="key">${m[4]}</i>` : esc(m[4]);
  }
  return out + esc(code.slice(at));
}

export interface CircuitDock { el: HTMLElement; render(): void; tick(): void; flush(): void }
export function createDock(session: CircuitSession, locate: (refs: string[]) => void): CircuitDock {
  const TABS = [['code', 'Code'], ['serial', 'Serial monitor'], ['checks', 'Problems']] as const;
  const count = h('span', { class: 'ckt-count', hidden: true });
  const tabs = TABS.map(([id, label]) => h('button', { class: 'ckt-tab', type: 'button', role: 'tab', dataset: { id }, onclick: () => { session.dock = session.dock === id ? null : id; render(); } }, label, id === 'checks' ? count : null));
  const boards = h('select', { 'aria-label': 'Board', onchange: () => { flush(); session.board = boards.value; render(); } }), language = h('select', { 'aria-label': 'Language', onchange: () => void switchLanguage(language.value as Language) });
  const hexInput = h('input', { type: 'file', accept: '.hex', hidden: true, onchange: () => void loadHex() }), hexBtn = h('button', { class: 'btn small', type: 'button', onclick: () => hexInput.click() }, 'Open a .hex file');
  const state = h('span', { class: 'ckt-state', role: 'status' }), restart = h('button', { class: 'btn small primary', type: 'button', hidden: true, onclick: () => { flush(); void session.start(); } }, 'Restart with the new code');
  const close = h('button', { class: 'icon-btn', type: 'button', onclick: () => { session.dock = session.dock ? null : 'code'; render(); } }, svgIcon(ICONS.chevron, 16));
  const grip = h('div', { class: 'ckt-grip', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Height of the code panel', tabindex: 0 });
  const nums = h('div', { class: 'ckt-nums', 'aria-hidden': 'true' }), under = h('pre', { class: 'ckt-under', 'aria-hidden': 'true' }), code = h('textarea', { class: 'ckt-code', spellcheck: false, autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'Code' }), wrong = h('div', { class: 'ckt-wrong', role: 'alert' });
  const editor = h('div', { class: 'ckt-editor' }, h('div', { class: 'ckt-scroll' }, nums, h('div', { class: 'ckt-sheet' }, under, code))), codePane = h('div', { class: 'ckt-pane' }, editor, wrong);
  const out = h('pre', { class: 'ckt-serial', tabindex: 0, 'aria-label': 'What the board prints' }), line = h('input', { type: 'text', placeholder: 'Send to the board', 'aria-label': 'Send to the board' });
  const serialPane = h('div', { class: 'ckt-pane' }, out, h('form', { class: 'ckt-send-row', onsubmit: (e: Event) => { e.preventDefault(); const b = part(); if (b) session.sim?.type(session.key(b.ref), `${line.value}\n`); line.value = ''; } }, line, h('button', { class: 'btn small', type: 'submit' }, 'Send'), h('button', { class: 'btn small ghost', type: 'button', onclick: () => { const b = part(); if (b) session.serial.delete(session.key(b.ref)); tick(); } }, 'Clear')));
  const checks = h('ul', { class: 'ckt-checks' }), checksPane = h('div', { class: 'ckt-pane' }, checks), none = h('div', { class: 'ckt-pane ckt-none' });
  const body = h('div', { class: 'ckt-dock-body' }), el = h('section', { class: 'ckt-dock', 'aria-label': 'Code and messages' }, grip, h('div', { class: 'ckt-dock-head', role: 'tablist' }, tabs, h('span', { class: 'ckt-dock-tools' }, state, restart, boards, language, hexBtn, hexInput), close), body);
  let height = 250, editing: { circuit: string; ref: string; code: string } | null = null, timer = 0, painted = '', badLine = 0;

  const part = (): CircuitPart | null => { const c = session.current; if (!c) return null; const all = boardsOf(c); return all.find((p) => p.ref === session.board) ?? all[0] ?? null; };
  const status = () => { const p = part(); return p ? session.sim?.boards.find((b) => b.key === session.key(p.ref))?.status : undefined; };

  // ------------------------------------------------------------ the editor
  /** Puts what was typed into the design. */
  function flush() {
    clearTimeout(timer); timer = 0; const e = editing; if (!e || session.current?.id !== e.circuit || !session.current.parts.some((p) => p.ref === e.ref)) return;
    if ((session.current.code[e.ref]?.code ?? '') === e.code) return;
    session.edit(`Edit the code of ${e.ref}`, (c) => { c.code[e.ref] = { ...(c.code[e.ref] ?? { language: 'arduino' as Language }), code: e.code }; });
  }
  function paint() {
    const p = part(), lang = (p && session.current?.code[p.ref]?.language) ?? 'arduino', id = `${lang}|${badLine}|${code.value}`; if (id === painted) return; painted = id;
    const n = code.value.split('\n').length; nums.innerHTML = Array.from({ length: n }, (_, i) => `<span${i + 1 === badLine ? ' class="bad"' : ''}>${i + 1}</span>`).join(''); under.innerHTML = paintCode(code.value, lang) + '\n'; code.style.height = `${n * 19 + 12}px`; code.style.width = `${Math.max(...code.value.split('\n').map((l) => l.length)) + 4}ch`;
  }
  code.addEventListener('input', () => { const p = part(); if (!p) return; editing = { circuit: session.current!.id, ref: p.ref, code: code.value }; badLine = 0; paint(); clearTimeout(timer); timer = setTimeout(flush, 700) as unknown as number; });
  code.addEventListener('blur', flush);
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { code.blur(); return; } const [a, b] = [code.selectionStart, code.selectionEnd], put = (t: string) => { e.preventDefault(); document.execCommand('insertText', false, t); };
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
      const from = code.value.lastIndexOf('\n', a - 1) + 1;
      if (a !== b || e.shiftKey) { e.preventDefault(); const block = code.value.slice(from, b), next = block.split('\n').map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : `  ${l}`)).join('\n'); code.setSelectionRange(from, b); document.execCommand('insertText', false, next); code.setSelectionRange(from, from + next.length); } else put('  ');
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { const l = code.value.slice(code.value.lastIndexOf('\n', a - 1) + 1, a), pad = /^\s*/.exec(l)![0]; put(`\n${pad}${/[{:(]\s*$/.test(l) && !/^\s*(#|\/\/)/.test(l) ? '  ' : ''}`); }
    else if (e.key === 'Enter') { e.preventDefault(); flush(); void session.start(); }
  });
  async function switchLanguage(to: Language) {
    const p = part(), c = session.current; if (!p || !c) return; flush(); const had = c.code[p.ref];
    if (had?.code.trim() && had.code !== startCode(partDef(p.type).runs!, had.language as 'arduino').code && !(await confirmDialog({ title: `Write ${p.ref} in ${LANGUAGE_NAME[to]}?`, message: `This replaces its ${LANGUAGE_NAME[had.language]} code with a new start. Undo brings it back.`, confirm: 'Replace the code' }))) { language.value = had.language; return; }
    editing = null; session.edit(`Write ${p.ref} in ${LANGUAGE_NAME[to]}`, (k) => { k.code[p.ref] = startCode(partDef(p.type).runs!, to); });
  }
  async function loadHex() { const f = hexInput.files?.[0], p = part(); hexInput.value = ''; if (!f || !p) return; const text = await f.text(); editing = null; session.edit(`Load ${f.name}`, (c) => { c.code[p.ref] = { language: 'hex', code: text, file: f.name }; }); }

  // ------------------------------------------------------------ what is wrong
  function problems(c: Circuit): { text: string; serious: boolean; refs: string[] }[] {
    const list = (session.sim?.problems ?? []).filter((p) => !p.circuit || p.circuit === c.id).map((p) => ({ text: p.text, serious: p.serious, refs: p.ref ? [p.ref] : [] }));
    for (const b of session.sim?.boards ?? []) if (b.status.circuit === c.id) { for (const e of b.status.errors ?? []) list.unshift({ text: `${b.status.ref}, line ${e.line}: ${e.message}`, serious: true, refs: [b.status.ref] }); if (b.status.error) list.unshift({ text: `${b.status.ref} stopped: ${b.status.error.message}`, serious: true, refs: [b.status.ref] }); }
    if (c.pcb && session.view === 'pcb') list.push(...issuesOf(c).map((i) => ({ text: i.text, serious: i.serious, refs: i.refs ?? [] })));
    return list;
  }

  let stamp = '', checkStamp = '';
  function render() {
    const c = session.current, list = c ? boardsOf(c) : [], p = part(), prog = p && c ? c.code[p.ref] : undefined, open = session.dock;
    el.classList.toggle('closed', !open); el.style.height = open ? `${height}px` : ''; close.classList.toggle('up', !open); close.setAttribute('aria-label', open ? 'Close this panel' : 'Open this panel');
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.id === open));
    boards.hidden = list.length < 2 || open === 'checks' || !open; const names = list.map((b) => `${b.ref}${b.name ? ` ${b.name}` : ''}`).join('|');
    if (stamp !== names) { stamp = names; boards.replaceChildren(...list.map((b) => h('option', { value: b.ref }, `${b.ref}${b.name ? `, ${b.name}` : ''}`))); } if (p) boards.value = p.ref;
    const langs = p ? profileOf(partDef(p.type).runs).languages : []; language.hidden = open !== 'code' || langs.length < 2; if (p && !language.hidden) { language.replaceChildren(...langs.map((l) => h('option', { value: l }, LANGUAGE_NAME[l]))); language.value = prog?.language ?? langs[0]; }
    hexBtn.hidden = open !== 'code' || prog?.language !== 'hex';
    const found = c ? problems(c) : []; count.hidden = !found.length; count.textContent = String(found.length); count.classList.toggle('bad', found.some((q) => q.serious));
    const pane = !open ? null : open === 'checks' ? checksPane : !p ? none : open === 'serial' ? serialPane : codePane; if (body.firstChild !== pane) { if (pane) body.replaceChildren(pane); else body.replaceChildren(); }
    if (pane === none) none.replaceChildren(h('p', { class: 'hint' }, 'Boards that run code show it here. Add an Arduino, ESP32, Pico, Raspberry Pi or FPGA from the parts list.'));
    if (pane === codePane && p) {
      const s = status(), errs = s?.errors ?? [], err = errs[0] ?? (s?.error ? { line: s.error.line ?? 0, message: s.error.message } : null);
      badLine = session.stale ? 0 : err?.line ?? 0; wrong.hidden = !err || session.stale; wrong.textContent = err ? `${err.line ? `Line ${err.line}: ` : ''}${err.message}` : '';
      const text = prog?.code ?? '', mine = editing && editing.circuit === c!.id && editing.ref === p.ref ? editing : null;
      if (prog?.language === 'hex') { const say = text ? `${prog.file ?? 'Compiled program'}, ${text.split('\n').length} lines` : 'Open the .hex file the Arduino program makes (Sketch, Export compiled Binary).'; if (code.value !== say) code.value = say; code.readOnly = true; } else { code.readOnly = false; if (!mine || !timer) { if (code.value !== text) { const at = code.selectionStart; code.value = text; if (document.activeElement === code) code.setSelectionRange(at, at); } editing = null; } }
      paint();
    }
    if (pane === checksPane) { const id = JSON.stringify(found); if (id !== checkStamp) { checkStamp = id; checks.replaceChildren(...(found.length ? found.map((q) => h('li', { class: q.serious ? 'bad' : '' }, svgIcon(ICONS.alert, 15), q.refs.length ? h('button', { type: 'button', onclick: () => locate(q.refs) }, q.text) : h('span', {}, q.text))) : [h('li', { class: 'fine' }, session.running ? 'Nothing wrong so far.' : session.view === 'pcb' && c?.pcb ? 'The board passes every check.' : 'Run the circuit to see whether anything is wrong with it.')])); } }
    tick();
  }
  let printed = '';
  function tick() {
    const p = part(), s = status(); restart.hidden = !session.stale || !session.running;
    state.textContent = !session.running || !p || !s || session.dock === 'checks' ? '' : { 'no code': 'No code', 'no power': `${p.ref} has no power`, running: `${p.ref} running`, stopped: `${p.ref} stopped` }[s.state]; state.className = `ckt-state ${s?.state === 'running' ? 'on' : s ? 'off' : ''}`;
    if (session.dock === 'serial' && p) { const text = session.serial.get(session.key(p.ref)) ?? '', id = `${p.ref}|${text.length}|${text.slice(-40)}`; if (id !== printed) { printed = id; const low = out.scrollHeight - out.scrollTop - out.clientHeight < 30; out.textContent = text || (session.running ? 'Nothing printed yet.' : 'What the board prints appears here while the circuit runs.'); if (low) out.scrollTop = out.scrollHeight; } }
  }
  const resize = (to: number) => { height = Math.max(120, Math.min(window.innerHeight * 0.65, to)); el.style.height = `${height}px`; };
  grip.addEventListener('pointerdown', (e) => { if (!session.dock) return; const y = e.clientY, was = height; grip.setPointerCapture(e.pointerId); const move = (q: PointerEvent) => resize(was + y - q.clientY); grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', () => grip.removeEventListener('pointermove', move), { once: true }); });
  grip.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); resize(height + (e.key === 'ArrowUp' ? 24 : -24)); } });
  return { el, render, tick, flush };
}
