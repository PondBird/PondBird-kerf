/**
 * The shape gallery: every shape with a picture and what it is for. A click
 * adds it next to the design (or on top of the selected body).
 */
import type { App } from '../app';
import type { ShapeParams, ShapeType } from '../core/types';
import { addPart, createDoc } from '../core/doc';
import { GeometryEngine } from '../core/kernel';
import { SolidPreview } from '../viewport/preview';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

interface Item {
  shape: ShapeType;
  name: string;
  about: string;
  params?: ShapeParams;
  icon: keyof typeof ICONS;
}

const GROUPS: Array<{ title: string; items: Item[] }> = [
  {
    title: 'Basic shapes',
    items: [
      { shape: 'box', name: 'Box', about: 'Blocks, plates and bases. Round its corners or edges in Properties.', icon: 'box' },
      { shape: 'cylinder', name: 'Cylinder', about: 'Rods, pins, discs and bosses.', icon: 'cylinder' },
      { shape: 'tube', name: 'Tube', about: 'Pipes, spacers and bushings.', icon: 'tube' },
      { shape: 'cone', name: 'Cone', about: 'Tapers, funnels and feet.', icon: 'cone' },
      { shape: 'sphere', name: 'Sphere', about: 'Balls, knobs and domes.', icon: 'sphere' },
      { shape: 'torus', name: 'Ring', about: 'O-rings, handles and tyres.', icon: 'torus' },
      { shape: 'wedge', name: 'Wedge', about: 'Ramps, gussets and corner supports.', icon: 'wedge' },
      { shape: 'pyramid', name: 'Pyramid', about: 'Pointed tops and tapered feet.', icon: 'pyramid' },
      { shape: 'polygon', name: 'Hexagon', about: 'Nut shapes, or any flat-sided prism: change the number of sides.', icon: 'polygon' },
      { shape: 'star', name: 'Star', about: 'Grip knobs, badges and decorations.', icon: 'star' },
      { shape: 'slot', name: 'Slot', about: 'A rounded slot, for mounting that can slide to adjust.', icon: 'slot' },
    ],
  },
  {
    title: 'Hollow',
    items: [
      { shape: 'box', name: 'Open box', about: 'A tray or enclosure with 2 mm walls, open at the top.', params: { width: 60, depth: 40, height: 25, corner_radius: 3, wall: 2, open_top: true }, icon: 'box' },
      { shape: 'cylinder', name: 'Cup', about: 'A round pot or cap with 2 mm walls, open at the top.', params: { diameter: 40, height: 30, wall: 2, open_top: true }, icon: 'cylinder' },
      { shape: 'box', name: 'Closed hollow box', about: 'A sealed box with 2 mm walls: light, and quick to print.', params: { width: 40, depth: 40, height: 30, wall: 2 }, icon: 'box' },
    ],
  },
  {
    title: 'Mechanical',
    items: [
      { shape: 'gear', name: 'Spur gear', about: 'An involute gear. Use Connect to put it on a shaft or mesh it with another.', icon: 'gear' },
      { shape: 'hole', name: 'Hole to cut with', about: 'A screw hole as a part: place it, then Cut. Drill does both in one click.', icon: 'hole' },
      { shape: 'text', name: 'Text', about: 'Raised lettering. Cut it into a face to engrave it.', icon: 'text' },
    ],
  },
  {
    title: 'Beams and profiles',
    items: [
      { shape: 'section', name: 'L angle', about: 'Brackets and frame corners.', params: { section: 'angle' }, icon: 'section' },
      { shape: 'section', name: 'U channel', about: 'Rails, guides and stiffeners.', params: { section: 'channel', width: 30, height: 20 }, icon: 'section' },
      { shape: 'section', name: 'Box section', about: 'Square tube for strong, light frames.', params: { section: 'box', width: 25, height: 25, thickness: 2 }, icon: 'section' },
      { shape: 'section', name: 'T section', about: 'Ribs and stiffening bars.', params: { section: 'tee', width: 30, height: 25 }, icon: 'section' },
      { shape: 'section', name: 'I beam', about: 'The stiffest shape for its weight when bending.', params: { section: 'ibeam', width: 30, height: 40, thickness: 3 }, icon: 'section' },
    ],
  },
  {
    title: 'Your own outline',
    items: [
      { shape: 'extrude', name: 'Outline', about: 'A flat outline raised to a height. The Draw tool makes these by clicking.', icon: 'extrude' },
      { shape: 'revolve', name: 'Turned profile', about: 'A profile spun round, like a part made on a lathe.', icon: 'revolve' },
      { shape: 'revolve', name: 'Smooth turned', about: 'A profile spun round with a smooth curve through its points: vases, knobs, bottles.', icon: 'revolve',
        params: { points: [[0, 0], [16, 0], [18, 8], [11, 24], [13, 36], [8, 44], [0, 44]], angle: 360, smooth: true } },
      { shape: 'pipe', name: 'Pipe', about: 'A round pipe or rod along a route, with its wall, ends and corners. The Pipe tool draws these by clicking (P).', icon: 'pipe' },
      { shape: 'sheet', name: 'Bent sheet', about: 'Sheet metal with round bends: an L bracket to start from. Draw makes these from a line, and Bend changes the radius and angle of each bend (B).', icon: 'sheet' },
      { shape: 'loft', name: 'Loft', about: 'A solid that blends from one cross-section to the next up its height: a square base to a round top, a bottle, a duct.', icon: 'loft' },
      { shape: 'profile_sweep', name: 'Sweep', about: 'Any outline carried along a route: a rail, a frame, a gasket, a handle.', icon: 'profile_sweep' },
      { shape: 'sculpt', name: 'Sculpt', about: 'Balls, limbs and puffed outlines melted into one smooth body: animals, characters, grips. The assistant makes these from a description or a picture.', icon: 'sculpt' },
    ],
  },
];

const keyOf = (it: Item) => `${it.shape}:${JSON.stringify(it.params ?? {})}`;
const pictures = new Map<string, string>();

/** Pictures of the shapes, drawn once and kept. */
function drawPictures(): void {
  const missing = GROUPS.flatMap((g) => g.items).filter((it) => !pictures.has(keyOf(it)));
  if (!missing.length) return;
  let preview: SolidPreview;
  try {
    preview = new SolidPreview(150, 104);
  } catch {
    return; // no WebGL: the icons stand in
  }
  const engine = new GeometryEngine();
  try {
    for (const it of missing) {
      try {
        const doc = createDoc();
        const id = addPart(doc, { shape: it.shape, params: it.params });
        const solid = engine.localSolid(doc, id);
        if (!solid) continue;
        preview.show(solid, it.shape === 'hole' ? '#e2a3a3' : '#9fb3cc');
        pictures.set(keyOf(it), preview.canvas.toDataURL('image/png'));
      } catch {
        /* the icon stands in */
      }
    }
  } finally {
    engine.dispose();
    preview.dispose();
  }
}

export function openShapes(app: App) {
  drawPictures();
  const close = () => dlg.close();
  const card = (it: Item) => {
    const pic = pictures.get(keyOf(it));
    return h('button', {
      class: 'shape-card', type: 'button', title: it.about,
      onclick: () => { close(); app.addShape(it.shape, { params: it.params, name: it.params ? it.name : undefined }); },
    },
    pic ? h('img', { src: pic, alt: '', width: 150, height: 104 }) : h('span', { class: 'shape-icon' }, svgIcon(ICONS[it.icon], 40)),
    h('strong', {}, it.name),
    h('span', {}, it.about));
  };
  const dlg = h('dialog', { class: 'dialog shapes', 'aria-label': 'Shapes' },
    h('div', { class: 'dialog-head' },
      h('h2', {}, 'Add a shape'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    h('p', { class: 'shapes-tip' }, app.store.selection.length === 1
      ? 'It goes on top of the selected body. Change its sizes in Properties, or drag its faces with Push/pull.'
      : 'It goes beside your design. Change its sizes in Properties, or drag its faces with Push/pull.'),
    GROUPS.map((g) => h('section', { class: 'shapes-group' }, h('h3', {}, g.title), h('div', { class: 'shapes-grid' }, g.items.map(card)))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
