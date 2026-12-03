type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: string };

/** Small element builder: h('button', { class: 'btn', onclick }, 'Label'). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function svgIcon(path: string, size = 18): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  return t.content.firstElementChild as SVGSVGElement;
}

export function clear(el: Element) {
  while (el.firstChild) el.firstChild.remove();
}

let toastHost: HTMLElement | null = null;
export function toast(message: string, kind: 'info' | 'error' = 'info', ms = 3800) {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const t = h('div', { class: `toast ${kind}` }, message);
  toastHost.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 300);
}

export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

/** A dropdown menu anchored to a button. */
export function menuButton(button: HTMLButtonElement, items: () => ({ label: string; hint?: string; disabled?: boolean; action: () => void } | 'sep')[]) {
  let open: HTMLElement | null = null;
  const close = () => {
    open?.remove();
    open = null;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
  };
  const outside = (e: Event) => {
    if (open && !open.contains(e.target as Node) && !button.contains(e.target as Node)) close();
  };
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => {
    if (open) return close();
    const r = button.getBoundingClientRect();
    open = h('div', { class: 'menu', role: 'menu', style: `left:${Math.min(r.left, window.innerWidth - 240)}px;top:${r.bottom + 4}px` },
      items().map((it) => it === 'sep'
        ? h('div', { class: 'menu-sep', role: 'separator' })
        : h('button', {
          class: 'menu-item', role: 'menuitem', disabled: it.disabled,
          onclick: () => { close(); it.action(); },
        }, h('span', {}, it.label), it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null)));
    document.body.append(open);
    button.setAttribute('aria-expanded', 'true');
    (open.querySelector('button:not([disabled])') as HTMLElement | null)?.focus();
    open.addEventListener('keydown', (e) => {
      const items = [...open!.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') { close(); button.focus(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    });
    setTimeout(() => document.addEventListener('pointerdown', outside, true));
  });
}
