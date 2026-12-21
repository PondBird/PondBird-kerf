/**
 * The designs gallery, for Kerf Pro: browse what others published (newest or most liked,
 * with a search), look at one, give it a thumbs up, open a copy or download it; publish
 * the open design with a picture, and take your own designs down.
 */
import type { App } from '../app';
import { ACCOUNTS, AccountError, account, hasPro } from '../account';
import { download } from '../core/export';
import type { Doc } from '../core/types';
import {
  browse, byline, fetchPublished, publishDesign, reportListing, setLike, takeDown, thumbUrl, type Listing,
} from '../gallery';
import { confirmDialog } from './confirm';
import { when } from './designs-dialog';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';
import { openPro } from './pro';

const fail = (e: unknown, what: string) => toast(e instanceof AccountError ? e.message : `${what} Check your connection and try again.`, 'error');
const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'design';

/** Downloads a design as a .kerf file, as File, Save to file does. */
function downloadDoc(doc: Doc) {
  const json = JSON.stringify({ format: 'kerf', version: 1, doc }, null, 1);
  download(new Blob([json], { type: 'application/json' }), `${safeName(doc.name)}.kerf`);
}

/** A 4:3 picture of the design for its listing, as a JPEG data URL. */
export function galleryPicture(app: App, view: 'iso' | 'current' = 'iso'): string {
  const src = app.viewport.capture({ view, width: 1200 });
  return src;
}

/** Crops a captured picture to 4:3 and shrinks it to 800 × 600. */
async function toCard(dataUrl: string): Promise<string> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const W = 800, H = 600;
  const scale = Math.max(W / img.width, H / img.height);
  const w = W / scale, hgt = H / scale;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  c.getContext('2d')!.drawImage(img, (img.width - w) / 2, (img.height - hgt) / 2, w, hgt, 0, 0, W, H);
  return c.toDataURL('image/jpeg', 0.82);
}

/** The gallery: explore, or your own published designs. */
export function openGallery(app: App, start: { tab?: 'explore' | 'mine' } = {}) {
  if (!ACCOUNTS) return;
  if (!hasPro()) {
    void openPro({ kind: 'gallery' });
    return;
  }
  let tab: 'explore' | 'mine' = start.tab ?? 'explore';
  let sort: 'new' | 'top' = 'new';
  let query = '';
  let offset = 0;
  let seq = 0;
  const close = () => dlg.close();

  const tabBtn = (t: typeof tab, label: string) => h('button', {
    class: 'seg', type: 'button', role: 'tab', 'aria-selected': String(t === tab), dataset: { tab: t },
    onclick: () => { if (tab !== t) { tab = t; load(); } },
  }, label);
  const tabs = h('div', { class: 'segmented', role: 'tablist', 'aria-label': 'Gallery' }, tabBtn('explore', 'Explore'), tabBtn('mine', 'My published designs'));
  const search = h('input', { type: 'search', class: 'gal-search', placeholder: 'Search titles, descriptions and names', 'aria-label': 'Search the gallery', autocomplete: 'off' });
  const sortSel = h('select', { class: 'gal-sort', 'aria-label': 'Order' },
    h('option', { value: 'new' }, 'Newest first'), h('option', { value: 'top' }, 'Most liked first'));
  const publishBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => { close(); void openPublish(app); } },
    svgIcon(ICONS.send, 15), 'Publish this design');
  const grid = h('div', { class: 'gal-grid', 'aria-live': 'polite' });
  const moreBtn = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => load(true) }, 'Show more');
  const listView = h('div', { class: 'gal-list' },
    h('div', { class: 'gal-bar' }, tabs, search, sortSel, publishBtn),
    grid,
    h('div', { class: 'gal-more' }, moreBtn));
  const detailView = h('div', { class: 'gal-detail', hidden: true });

  const dlg = h('dialog', { class: 'dialog gallery', 'aria-labelledby': 'gal-title', onclose: () => dlg.remove() },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'gal-title' }, 'Designs gallery'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    listView, detailView);

  const card = (l: Listing) => {
    const btn = h('button', { class: 'gal-card', type: 'button', onclick: () => showDetail(l) },
      h('span', { class: 'gal-thumb' }, h('img', { src: thumbUrl(l), alt: '', loading: 'lazy', width: 400, height: 300 })),
      h('span', { class: 'gal-card-text' },
        h('strong', {}, l.title),
        h('span', { class: 'gal-meta' }, l.mine && l.hidden ? 'Taken down by Kerf' : byline(l)),
        h('span', { class: 'gal-likes', 'aria-label': count(l.likes, 'thumbs up', 'thumbs up') }, svgIcon(ICONS.like, 14), String(l.likes))));
    return btn;
  };

  async function load(more = false) {
    const mine = ++seq;
    for (const b of tabs.querySelectorAll<HTMLElement>('.seg')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    sortSel.hidden = tab === 'mine';
    search.hidden = tab === 'mine';
    if (!more) {
      offset = 0;
      grid.replaceChildren(h('p', { class: 'gal-empty' }, 'Loading…'));
    }
    moreBtn.hidden = true;
    try {
      const r = await browse({ mine: tab === 'mine', sort, q: query, offset });
      if (mine !== seq) return;
      if (!more) grid.replaceChildren();
      grid.append(...r.designs.map(card));
      offset += r.designs.length;
      moreBtn.hidden = !r.more;
      if (!grid.children.length) {
        grid.append(h('p', { class: 'gal-empty' }, tab === 'mine'
          ? 'You have not published a design yet. Open one of yours and choose Publish this design.'
          : query ? `Nothing matches "${query}". Try fewer or different words.` : 'Nothing has been published yet. Be the first: publish the design you have open.'));
      }
    } catch (e) {
      if (mine !== seq) return;
      grid.replaceChildren(h('p', { class: 'gal-empty' }, e instanceof AccountError ? e.message : 'The gallery could not be loaded. Check your connection and try again.'));
    }
  }

  function showDetail(l: Listing) {
    listView.hidden = true;
    detailView.hidden = false;
    const back = () => { detailView.hidden = true; listView.hidden = false; detailView.replaceChildren(); };
    const likeBtn = h('button', {
      class: 'btn gal-like', type: 'button', 'aria-pressed': String(l.liked),
      title: l.liked ? 'Take back your thumbs up' : 'Give it a thumbs up',
      onclick: async () => {
        likeBtn.disabled = true;
        try {
          const r = await setLike(l.id, !l.liked);
          l.liked = r.liked;
          l.likes = r.likes;
          likeBtn.setAttribute('aria-pressed', String(l.liked));
          likeBtn.title = l.liked ? 'Take back your thumbs up' : 'Give it a thumbs up';
          likeText.textContent = String(l.likes);
        } catch (e) {
          fail(e, 'The thumbs up did not go through.');
        }
        likeBtn.disabled = false;
      },
    }, svgIcon(ICONS.like, 16));
    const likeText = h('span', {}, String(l.likes));
    likeBtn.append(likeText);
    likeBtn.setAttribute('aria-label', 'Thumbs up');

    const openCopy = h('button', {
      class: 'btn primary', type: 'button',
      onclick: async () => {
        openCopy.disabled = true;
        try {
          const { doc } = await fetchPublished(l.id);
          doc.name = l.title;
          close();
          await app.newDesign(doc, { quiet: true });
          toast(l.mine ? `Opened a copy of ${l.title}.` : `Opened a copy of ${l.title}, ${byline(l)}. It is yours to change, in My designs.`);
        } catch (e) {
          fail(e, 'The design could not be opened.');
          openCopy.disabled = false;
        }
      },
    }, svgIcon(ICONS.folder, 15), 'Open a copy');
    const dl = h('button', {
      class: 'btn', type: 'button',
      onclick: async () => {
        dl.disabled = true;
        try {
          const { doc } = await fetchPublished(l.id);
          doc.name = l.title;
          downloadDoc(doc);
        } catch (e) {
          fail(e, 'The design could not be downloaded.');
        }
        dl.disabled = false;
      },
    }, svgIcon(ICONS.download, 15), 'Download file');

    const actions = h('div', { class: 'gal-actions' }, openCopy, dl);
    const extras = h('div', { class: 'gal-extras' });
    if (l.mine) {
      if (l.designId === app.designId) {
        extras.append(h('button', { class: 'btn small', type: 'button', onclick: () => { close(); void openPublish(app); } }, 'Update from the open design'));
      }
      extras.append(h('button', {
        class: 'btn small danger', type: 'button',
        onclick: async () => {
          if (!(await confirmDialog({ title: `Take down "${l.title}"?`, message: 'It leaves the gallery, with its thumbs up. Your own design is not changed, and you can publish it again later.', confirm: 'Take it down' }))) return;
          try {
            await takeDown(l.id);
            toast(`${l.title} is no longer in the gallery.`);
            back();
            void load();
          } catch (e) {
            fail(e, 'It could not be taken down.');
          }
        },
      }, 'Take it down'));
    } else {
      actions.prepend(likeBtn);
      extras.append(h('button', {
        class: 'btn small ghost', type: 'button',
        onclick: async () => {
          if (!(await confirmDialog({ title: `Report "${l.title}"?`, message: 'Report a design that is offensive, copied from someone else, or not a design at all. A person at Kerf will look at it.', confirm: 'Report it' }))) return;
          try {
            await reportListing(l.id, '');
            toast('Thanks. A person at Kerf will look at it.');
          } catch (e) {
            fail(e, 'The report did not go through.');
          }
        },
      }, 'Report'));
    }

    const facts = [
      l.mine && l.hidden ? 'Taken down by Kerf: only you can see it.' : null,
      `Published ${when(l.created)}${l.updated - l.created > 60_000 ? `, updated ${when(l.updated)}` : ''}`,
      count(l.bodies, 'body', 'bodies'),
      count(l.downloads, 'download', 'downloads'),
    ].filter(Boolean) as string[];
    detailView.replaceChildren(
      h('button', { class: 'btn ghost small gal-back', type: 'button', onclick: back }, svgIcon(ICONS.prev, 14), 'Back to the gallery'),
      h('div', { class: 'gal-detail-body' },
        h('img', { class: 'gal-big', src: thumbUrl(l), alt: `${l.title}, ${byline(l)}`, width: 800, height: 600 }),
        h('div', { class: 'gal-detail-text' },
          h('h3', {}, l.title),
          h('p', { class: 'gal-meta' }, byline(l)),
          l.description ? h('p', { class: 'gal-desc' }, l.description) : null,
          h('ul', { class: 'gal-facts' }, facts.map((f) => h('li', {}, f))),
          actions,
          extras)));
    (detailView.querySelector('.btn.primary') as HTMLElement | null)?.focus();
  }

  let typing = 0;
  search.addEventListener('input', () => {
    clearTimeout(typing);
    typing = window.setTimeout(() => { query = search.value.trim(); load(); }, 300);
  });
  sortSel.addEventListener('change', () => { sort = sortSel.value as typeof sort; load(); });

  document.body.append(dlg);
  dlg.showModal();
  void load();
  (tab === 'explore' ? search : tabs.querySelector<HTMLElement>('[aria-selected=true]'))?.focus();
}

/** Publishes the open design to the gallery, or updates it there. */
export async function openPublish(app: App) {
  if (!ACCOUNTS) return;
  if (!hasPro()) {
    void openPro({ kind: 'publish' });
    return;
  }
  const doc = app.store.doc;
  if (!doc.order.length) {
    toast('Add something to the design before publishing it.');
    return;
  }
  // was it published before? then this updates it
  let before: Listing | undefined;
  try {
    before = (await browse({ mine: true })).designs.find((l) => l.designId === app.designId);
  } catch {
    before = undefined;
  }
  let picture = '';
  const close = () => dlg.close();
  const img = h('img', { class: 'pub-pic', alt: 'The picture that will show in the gallery', width: 400, height: 300 });
  const snap = async (view: 'iso' | 'current') => {
    try {
      picture = await toCard(galleryPicture(app, view));
      img.src = picture;
    } catch {
      picture = '';
    }
  };
  const title = h('input', { id: 'pub-title', type: 'text', required: true, maxlength: 80, value: before?.title ?? doc.name });
  const desc = h('textarea', { id: 'pub-desc', rows: 4, maxlength: 1000, placeholder: 'What it is, what it is for, and anything worth knowing to make it' });
  desc.value = before?.description ?? '';
  const author = h('input', { id: 'pub-author', type: 'text', maxlength: 60, value: before?.author ?? account()?.name ?? '', placeholder: 'Leave empty to stay anonymous' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, before ? 'Update in the gallery' : 'Publish');
  const form = h('form', { method: 'dialog', class: 'pub-form' },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'pub-heading' }, before ? 'Update in the gallery' : 'Publish to the gallery'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    h('div', { class: 'pub-body' },
      h('div', { class: 'pub-side' }, img,
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn small', type: 'button', onclick: () => snap('current') }, 'Use the current view'),
          h('button', { class: 'btn small ghost', type: 'button', onclick: () => snap('iso') }, 'Angled view'))),
      h('div', { class: 'pub-fields' },
        h('div', { class: 'field wide' }, h('label', { for: 'pub-title' }, 'Title'), title),
        h('div', { class: 'field wide' }, h('label', { for: 'pub-desc' }, 'Description'), desc),
        h('div', { class: 'field wide' }, h('label', { for: 'pub-author' }, 'Show it as by'), author))),
    h('p', { class: 'muted small' }, before
      ? 'The gallery copy is replaced with the design as it is now. Its thumbs up stay.'
      : 'Every Kerf Pro member can see it, open a copy and download it. Publishing it again later updates it, and you can take it down at any time from the gallery.'),
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), go));
  const dlg = h('dialog', { class: 'dialog publish', 'aria-labelledby': 'pub-heading', onclose: () => dlg.remove() }, form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = title.value.trim();
    if (!t) {
      title.focus();
      return;
    }
    if (!picture) await snap('iso');
    go.disabled = true;
    go.textContent = before ? 'Updating…' : 'Publishing…';
    try {
      await app.flushSave();
      const r = await publishDesign({ designId: app.designId, title: t, description: desc.value.trim(), author: author.value.trim(), doc: app.store.doc, thumb: picture });
      close();
      toast(r.updated ? `${t} is updated in the gallery.` : `${t} is in the gallery now. Find it under My published designs.`);
    } catch (err) {
      fail(err, 'It could not be published.');
      go.disabled = false;
      go.textContent = before ? 'Update in the gallery' : 'Publish';
    }
  });

  document.body.append(dlg);
  dlg.showModal();
  await snap('iso');
  title.select();
}
