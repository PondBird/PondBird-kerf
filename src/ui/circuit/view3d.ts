/**
 * The 3D look: the parts in their real colours on a desk, plugged into
 * breadboards with coloured wires between them, or soldered on the finished
 * circuit board. It is moved about like the Design view: a drag turns it,
 * wherever it starts, and a chosen part is moved by its arrows. While the
 * circuit runs its lights, motors and screens do what they would do.
 */
import {
  Box3, CanvasTexture, Color, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, HemisphereLight, LineBasicMaterial,
  LineSegments, EdgesGeometry, BoxGeometry, Mesh, MeshStandardMaterial, NeutralToneMapping, Object3D, PCFShadowMap, Plane, PlaneGeometry, PMREMGenerator, Raycaster,
  CustomBlending, OneFactor, OneMinusSrcAlphaFactor, SrcAlphaFactor, type Material, Scene, ShadowMaterial, Shape, SphereGeometry, SRGBColorSpace, TubeGeometry, Vector2, Vector3, WebGLRenderer, MeshBasicMaterial, Path,
} from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { allHoles, BB_TOP, holeAt, nearestHole } from '../../circuit/breadboard';
import { pinTop } from '../../circuit/bench';
import { boardOutline } from '../../circuit/outline';
import { fits, holesUsed, onBench, placeOf, wireHoles } from '../../circuit/model';
import { optsOf, partDef, pinsOf, sizeOf, turned } from '../../circuit/parts';
import { pcbSolids } from '../../circuit/pcb';
import type { CircuitSession } from '../../circuit/session';
import type { Circuit, CircuitPart, PinRef, Plug, Solid, Turn } from '../../circuit/types';
import type { Vec2 } from '../../core/types';
import { ViewCamera } from '../../viewport/camera';
import { GroundGrid, gridReach } from '../../viewport/groundgrid';
import { h } from '../dom';
import { createViewCube } from '../viewcube';
import { boardFace, breadboardFace, wireCurve } from './faces';
import { createViewBar, homeWay, keepHome } from './view-bar';
import { buildPart, type Built } from './solids3d';

const rad = (deg: number) => (deg * Math.PI) / 180;
interface Spot { pin: PinRef; at: Vector3 }

export interface View3D { el: HTMLElement; show(kind: 'bench' | 'pcb'): void; hide(): void; tick(): void; fit(): void; picture(): string | null; middle(): Vec2; at(e: MouseEvent): Vec2 | null; key(e: KeyboardEvent): boolean; hint(): string }

export function createView3D(session: CircuitSession, hinted: () => void): View3D {
  const el = h('div', { class: 'ckt-view ckt-3d', tabindex: 0, 'aria-label': 'The circuit in 3D' }), tip = h('div', { class: 'ckt-tip', hidden: true });
  let renderer: WebGLRenderer;
  try { renderer = new WebGLRenderer({ antialias: true, alpha: true }); } catch {
    el.append(h('p', { class: 'ckt-empty' }, 'This browser cannot show 3D here. The schematic and the layout still work.'));
    return { el, show() {}, hide() {}, tick() {}, fit() {}, picture: () => null, middle: () => [0, 0], at: () => null, key: () => false, hint: () => '' };
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); renderer.setClearColor(0, 0); renderer.toneMapping = NeutralToneMapping; renderer.outputColorSpace = SRGBColorSpace; renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap;
  const canvas = renderer.domElement; el.append(canvas, tip);
  const scene = new Scene(), cam = new ViewCamera(canvas, () => invalidate()), controls = cam.controls, things = new Group(), wires = new Group(), marks = new Group();
  const pmrem = new PMREMGenerator(renderer); scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.32;
  const sun = new DirectionalLight(0xffffff, 1.55); sun.position.set(-120, -160, 320); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.radius = 4;
  const ground = new Mesh(new PlaneGeometry(4000, 4000), new ShadowMaterial({ opacity: 0.17 })); ground.receiveShadow = true; ground.position.z = -0.05;
  const grid = new GroundGrid({ minor: new Color('#c3ccd9'), major: new Color('#9fadbf'), axisX: new Color('#9fadbf'), axisY: new Color('#9fadbf') });
  // the ground is painted first and everything else over it, so its lines never show through a part
  for (const m of [grid, ground]) { const t = m.material as Material; t.transparent = false; t.blending = CustomBlending; t.blendSrc = SrcAlphaFactor; t.blendDst = t.blendDstAlpha = OneMinusSrcAlphaFactor; t.blendSrcAlpha = OneFactor; t.depthTest = t.depthWrite = false; }
  grid.renderOrder = -10; ground.renderOrder = -9;
  scene.add(new HemisphereLight(0xffffff, 0x9aa3aa, 0.62), sun, sun.target, ground, grid, things, wires, marks);

  let kind: 'bench' | 'pcb' | null = null, shown: Circuit | null = null, shownKind = '', dirty = true, frame = 0, raise = 0;
  const parts = new Map<string, Built & { part: CircuitPart; z: number }>(); let spots: Spot[] = [], solidsOf = new Map<string, Solid[]>(), extra: { dispose(): void }[] = [];
  function invalidate() { dirty = true; if (!frame && kind) frame = requestAnimationFrame(draw); }
  function draw() {
    frame = 0; if (!kind) return;
    const moving = cam.update(gridReach(cam.seen, 400));
    if (dirty || moving) {
      dirty = false; grid.fit(cam.target, cam.seen, perPixel(), 400); arrows.camera = cam.camera;
      renderer.render(scene, cam.camera); cube.update();
    }
    if (moving) invalidate();
  }
  const perPixel = () => cam.seen / Math.max(1, canvas.clientHeight);
  let size = '';
  /** Fits the picture to the room it has. False when it has none yet. */
  function measure() { const w = el.clientWidth, hh = el.clientHeight; if (!w || !hh) return false; if (size !== `${w}x${hh}`) { size = `${w}x${hh}`; renderer.setSize(w, hh); cam.resize(w, hh); el.classList.toggle('low', hh < 230); invalidate(); } return true; }
  new ResizeObserver(() => { if (measure() && unfitted && kind) home(false); }).observe(el);
  let unfitted = true;

  // ------------------------------------------------------------ getting about, as in the Design view
  /** The box round everything, or round these parts. */
  const room = (refs: string[] = []): Box3 => { const box = new Box3(); for (const r of refs) { const g = parts.get(r)?.group; if (g) box.expandByObject(g); } if (box.isEmpty()) box.setFromObject(things); return box.isEmpty() ? new Box3(new Vector3(-90, -60, 0), new Vector3(90, 60, 30)) : box; };
  function home(animate = true) { const flat = !!cam.view2d; unfitted = !measure(); cam.leaveFace(); cam.lookFrom(homeWay(), room(), animate); if (flat) hinted(); }
  function fit() { cam.lookFrom(cam.viewDirection(), room(session.parts)); }
  const view = {
    get camera() { return cam.camera; }, get isOrtho() { return cam.isOrtho; }, get view2d() { return cam.view2d; }, flat: 'flat',
    showGrid(face: Parameters<ViewCamera['showFace']>[0]) { cam.showFace(face, room()); bar.render(); hinted(); }, hideGrid() { if (!cam.view2d) return; cam.leaveFace(); bar.render(); hinted(); },
    lookFrom: (dir: Vector3) => cam.lookFrom(dir, room(session.parts)), orbitBy: (a: number, e: number) => cam.orbitBy(a, e), viewDirection: () => cam.viewDirection(), setProjection: (on: boolean) => cam.setProjection(on),
    fitAll: () => cam.lookFrom(cam.viewDirection(), room()), goHome: () => home(), setHome: keepHome,
  };
  const cube = createViewCube(view), bar = createViewBar(cam, view, { fit, grid: { get on() { return grid.visible; }, set on(v) { grid.visible = v; invalidate(); } }, looking: hinted });
  el.append(cube.el, bar.el);

  // ------------------------------------------------------------ what is there
  const world = (c: Circuit, p: CircuitPart, at: Vec2, z: number): Vector3 => { const q = placeOf(c, p), v = turned(at, q.turn); return new Vector3(q.at[0] + v[0], q.at[1] + v[1], z); };
  function clearAll() {
    for (const p of parts.values()) p.dispose(); for (const e of extra) e.dispose();
    parts.clear(); extra = []; spots = []; things.clear(); clearWires();
  }
  function clearWires() { for (const w of [...wires.children, ...marks.children] as Mesh[]) { w.geometry?.dispose(); (w.material as MeshStandardMaterial)?.dispose?.(); } wires.clear(); marks.clear(); }

  function buildBench(c: Circuit) {
    solidsOf = new Map();
    for (const p of c.parts) {
      if (!onBench(p)) continue;
      const q = placeOf(c, p), def = partDef(p.type); let built: Built;
      if (p.type === 'breadboard') {
        const [w, d] = sizeOf(p), tex = breadboardFace(optsOf(p).size, w, d), side = new MeshStandardMaterial({ color: '#f1f2f0', roughness: 0.55 }), face = new MeshStandardMaterial({ map: tex, roughness: 0.6 }), geo = new BoxGeometry(w, d, BB_TOP);
        const m = new Mesh(geo, [side, side, side, side, face, side]), group = new Group(); m.position.z = BB_TOP / 2; m.castShadow = m.receiveShadow = true; group.add(m);
        built = { group, show() {}, dispose() { tex.dispose(); side.dispose(); face.dispose(); geo.dispose(); } };
        const taken = new Set(c.parts.filter((x) => x.plug?.board === p.ref).flatMap((x) => Object.values(holesUsed(c, x))));
        for (const hole of allHoles(optsOf(p).size)) if (!taken.has(hole)) spots.push({ pin: { part: p.ref, pin: hole }, at: world(c, p, holeAt(optsOf(p).size, hole)!, BB_TOP) });
      } else {
        const solids = def.solids(optsOf(p)); solidsOf.set(p.ref, solids); built = buildPart(solids);
        for (const pin of pinsOf(p)) spots.push({ pin: { part: p.ref, pin: pin.id }, at: world(c, p, pin.at, p.plug ? BB_TOP + 0.2 : pinTop(p, pin.at, solids)) });
      }
      built.group.position.set(q.at[0], q.at[1], q.z); built.group.rotation.z = rad(q.turn); built.group.userData.ref = p.ref; things.add(built.group); parts.set(p.ref, { ...built, part: p, z: q.z });
    }
    buildWires(c);
  }
  function buildWires(c: Circuit) {
    clearWires();
    const holes = wireHoles(c), at = new Map(spots.map((s) => [`${s.pin.part}.${s.pin.pin}`, s.at])), chosen = session.wire?.id;
    c.wires.forEach((w, i) => {
      const a = at.get(holes.get(`${w.id}.a`) ?? `${w.a.part}.${w.a.pin}`) ?? at.get(`${w.a.part}.${w.a.pin}`), b = at.get(holes.get(`${w.id}.b`) ?? `${w.b.part}.${w.b.pin}`) ?? at.get(`${w.b.part}.${w.b.pin}`);
      if (!a || !b) return;
      const m = wireMesh(a, b, w.color ?? '#35a853', i, w.id === chosen); m.userData.wire = w.id; wires.add(m);
    });
  }
  function wireMesh(a: Vector3, b: Vector3, color: string, i = 0, chosen = false): Mesh {
    const d = a.distanceTo(b), curve = wireCurve(a, b, i);
    const m = new Mesh(new TubeGeometry(curve, Math.max(16, Math.min(48, Math.round(d / 3))), chosen ? 0.95 : 0.62, 8), new MeshStandardMaterial({ color: new Color(color), roughness: 0.5, ...(chosen ? { emissive: new Color('#1f6fff'), emissiveIntensity: 0.75 } : {}) }));
    m.castShadow = true; return m;
  }

  function buildPcb(c: Circuit) {
    const pcb = c.pcb!, T = 1.6, hosts = c.parts.filter((p) => pcb.places[p.ref] && !pcb.off.includes(p.ref)), below = hosts.some((p) => pcbSolids(c, p).below); raise = below ? 12.6 : 3;
    const shape = new Shape(boardOutline(pcb, 0, 10).map((p) => new Vector2(p[0], p[1]))); for (const q of pcb.holes) shape.holes.push(new Path().absarc(q.at[0], q.at[1], q.d / 2, 0, Math.PI * 2, true) as Path);
    const slab = new ExtrudeGeometry(shape, { depth: T, bevelEnabled: false, curveSegments: 12 }), core = new MeshStandardMaterial({ color: '#c8b98a', roughness: 0.8 }), board = new Mesh(slab, core); board.position.z = raise; board.castShadow = board.receiveShadow = true; things.add(board); extra.push(slab, core);
    for (const side of ['top', 'bottom'] as const) {
      const tex = new CanvasTexture(boardFace(c, side)); tex.colorSpace = SRGBColorSpace; tex.anisotropy = 8;
      const geo = new PlaneGeometry(pcb.width, pcb.height), mat = new MeshStandardMaterial({ map: tex, roughness: 0.42, metalness: 0.08, alphaTest: 0.5, transparent: false, side: DoubleSide }), m = new Mesh(geo, mat);
      m.position.z = raise + (side === 'top' ? T + 0.02 : -0.02); if (side === 'bottom') m.rotation.y = Math.PI; m.receiveShadow = true; things.add(m); extra.push(tex, geo, mat);
    }
    for (const p of hosts) {
      const at = pcb.places[p.ref], s = pcbSolids(c, p), built = buildPart(s.solids), z = s.below ? raise - 11.4 : raise + T;
      built.group.position.set(at.at[0], at.at[1], z); built.group.rotation.z = rad(at.turn); built.group.userData.ref = p.ref; things.add(built.group); parts.set(p.ref, { ...built, part: p, z });
    }
  }

  function outline() {
    marks.clear();
    for (const ref of session.parts) { const g = parts.get(ref)?.group; if (!g) continue; const b = new Box3().setFromObject(g), s = b.getSize(new Vector3()).addScalar(1.2), geo = new EdgesGeometry(new BoxGeometry(s.x, s.y, s.z)), m = new LineSegments(geo, new LineBasicMaterial({ color: '#1f6fff' })); b.getCenter(m.position); marks.add(m); }
    if (session.wiring && kind === 'bench') { const s = spots.find((q) => q.pin.part === session.wiring!.part && q.pin.pin === session.wiring!.pin); if (s) marks.add(ring(s.at)); }
  }
  const ring = (at: Vector3) => { const m = new Mesh(new SphereGeometry(1.1, 16, 12), new MeshBasicMaterial({ color: '#1f6fff' })); m.position.copy(at); return m; };

  // ------------------------------------------------------------ the pointer
  const ray = new Raycaster(), from = (e: PointerEvent | MouseEvent) => { const r = canvas.getBoundingClientRect(); ray.setFromCamera(new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), cam.camera); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const onPlane = (z: number): Vec2 | null => { const v = ray.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), -z), new Vector3()); return v ? [v.x, v.y] : null; };
  function pinNear(x: number, y: number, within: number): Spot | null {
    const w = canvas.clientWidth, hh = canvas.clientHeight, v = new Vector3(), close: { s: Spot; d: number }[] = [];
    // pins are only for the taking once they can be told apart
    if (2.54 / perPixel() < 5.5 && !session.wiring) return null;
    for (const s of spots) { v.copy(s.at).project(cam.camera); if (v.z > 1) continue; const d = Math.hypot(((v.x + 1) / 2) * w - x, ((1 - v.y) / 2) * hh - y) - (partDef(shown!.parts.find((p) => p.ref === s.pin.part)!.type).id === 'breadboard' ? 0 : 1); if (d < within) close.push({ s, d }); }
    return close.sort((a, b) => a.d - b.d).find(({ s }) => !covered(s))?.s ?? null;
  }
  /** A breadboard hole with a part over it: there is no getting a wire in, and the pointer means the part. */
  function covered(s: Spot): boolean {
    if (shown!.parts.find((p) => p.ref === s.pin.part)?.type !== 'breadboard') return false;
    const eye = cam.isOrtho ? s.at.clone().addScaledVector(cam.viewDirection(), 2000) : cam.camera.position, way = s.at.clone().sub(eye), far = way.length(), look = new Raycaster(eye, way.normalize(), 0, far - 0.5);
    return look.intersectObjects(things.children.filter((o) => o.userData.ref !== s.pin.part), true).length > 0;
  }
  const refOf = (o: { parent: unknown; userData: Record<string, unknown> } | null): string | null => { for (let q = o; q; q = q.parent as typeof o) if (q.userData.ref) return q.userData.ref as string; return null; };
  function under(): { ref?: string; wire?: string; live?: string; z: number } | null {
    const hit = ray.intersectObjects([...things.children, ...wires.children], true)[0]; if (!hit) return null;
    return { ref: refOf(hit.object as never) ?? undefined, wire: hit.object.userData.wire as string | undefined, live: hit.object.userData.live as string | undefined, z: hit.point.z };
  }
  let held: { ref: string; name: string; rest: number } | null = null, down: { x: number; y: number; button: number } | null = null;
  const showTip = (e: PointerEvent, text: string) => { const r = el.getBoundingClientRect(); tip.textContent = text; tip.hidden = !text; tip.style.left = `${Math.min(e.clientX - r.left + 14, r.width - tip.offsetWidth - 8)}px`; tip.style.top = `${e.clientY - r.top + 16}px`; };
  const nameOf = (p: PinRef) => { const part = shown?.parts.find((q) => q.ref === p.part); if (!part) return ''; const net = session.nets.of.get(part.type === 'breadboard' ? '' : `${p.part}.${p.pin}`), v = net ? session.volts(net.name) : null; return `${p.part} ${part.type === 'breadboard' ? 'hole ' : ''}${p.pin}${v !== null ? `, ${v.toFixed(2)} V` : ''}`; };
  function draft(to: Vector3) { if (!session.wiring) return; const a = spots.find((s) => s.pin.part === session.wiring!.part && s.pin.pin === session.wiring!.pin)?.at; if (!a) return; dropDraft(); const m = wireMesh(a, to, '#1f6fff'); m.name = 'draft'; marks.add(m); invalidate(); }
  function dropDraft() { const m = marks.children.find((c) => c.name === 'draft') as Mesh | undefined; if (m) { m.geometry.dispose(); marks.remove(m); } }

  // the arrows on a chosen part, as in the Design view: they slide it over the desk, and it drops into a breadboard's holes
  const arrows = new TransformControls(cam.camera, canvas), grip = new Object3D(); arrows.setSize(1.05); arrows.showZ = false; scene.add(arrows.getHelper(), grip);
  let move: { ref: string; off: Vec2; start: Vec2; with: string[]; to?: { bench: Vec2 } | { plug: Plug } } | null = null;
  function holdArrows() {
    const p = kind === 'bench' && !session.running && !session.wiring && session.parts.length === 1 ? parts.get(session.parts[0]) : undefined;
    if (!p) { arrows.detach(); return; }
    new Box3().setFromObject(p.group).getCenter(grip.position); grip.updateMatrixWorld(true); arrows.attach(grip);
  }
  arrows.addEventListener('change', invalidate);
  arrows.addEventListener('dragging-changed', (e) => {
    controls.enabled = !e.value; const c = shown, ref = session.parts[0], p = c?.parts.find((q) => q.ref === ref);
    if (e.value && c && p) { const q = placeOf(c, p); move = { ref, off: [q.at[0] - grip.position.x, q.at[1] - grip.position.y], start: q.at, with: p.type === 'breadboard' ? c.parts.filter((o) => o.plug?.board === ref).map((o) => o.ref) : [] }; return; }
    const m = move, to = m?.to; move = null; tip.hidden = true; if (!to || !m) return;
    session.edit(`Move ${m.ref}`, (k) => { const q = k.parts.find((o) => o.ref === m.ref)!; if ('plug' in to) { q.plug = to.plug; delete q.bench; } else { q.bench = { at: to.bench, turn: placeOf(k, q).turn }; delete q.plug; } }); session.select({ kind: 'parts', refs: [m.ref] });
  });
  arrows.addEventListener('objectChange', () => {
    const c = shown, p = c?.parts.find((q) => q.ref === move?.ref); if (!c || !p || !move) return;
    const mid: Vec2 = [grip.position.x + move.off[0], grip.position.y + move.off[1]]; move.to = { bench: [Math.round(mid[0]), Math.round(mid[1])] };
    let place = { at: move.to.bench, z: 0, turn: placeOf(c, p).turn };
    if (partDef(p.type).plugs) for (const bb of c.parts) {
      if (bb.type !== 'breadboard') continue; const b = placeOf(c, bb), turn = ((place.turn - b.turn + 360) % 360) as Turn, first = turned(pinsOf(p)[0].at, turn), rel = turned([mid[0] - b.at[0], mid[1] - b.at[1]], ((360 - b.turn) % 360) as Turn), hole = nearestHole(optsOf(bb).size, [rel[0] + first[0], rel[1] + first[1]], 6);
      if (!hole) continue; const plug: Plug = { board: bb.ref, hole, turn }; if (!fits(c, p, plug, true)) { place.z = BB_TOP + 6; continue; }
      move.to = { plug }; place = placeOf(c, { ...p, plug }); break;
    }
    parts.get(p.ref)!.group.position.set(place.at[0], place.at[1], place.z);
    for (const r of move.with) { const o = parts.get(r)!, was = placeOf(c, o.part); o.group.position.set(was.at[0] + place.at[0] - move.start[0], was.at[1] + place.at[1] - move.start[1], was.z); }
    outline(); invalidate();
  });

  canvas.addEventListener('pointerdown', (e) => {
    el.focus({ preventScroll: true }); if (!shown || arrows.dragging) return; const { x, y } = from(e); down = { x, y, button: e.button }; tip.hidden = true; if (e.button !== 0 || bar.looking) return;
    const hit = session.running ? under() : null; if (!hit?.ref) return;
    const p = shown.parts.find((q) => q.ref === hit.ref)!, sim = partDef(p.type).sim, name = ['button', 'limit', 'encoder'].includes(sim) ? 'pressed' : sim === 'joystick' ? 'sw' : sim === 'keypad' ? 'key' : null;
    if (sim === 'spdt') { session.setControl(p.ref, 'to', session.control(p.ref, 'to', 0) ? 0 : 1); controls.enabled = false; return; }
    if (name) { const k = sim === 'keypad' ? '123A456B789C*0#D'.indexOf((hit.live ?? '').replace('key', '') || '?') : 1; if (k >= 0) { held = { ref: p.ref, name, rest: sim === 'keypad' ? -1 : 0 }; session.setControl(p.ref, name, k); controls.enabled = false; canvas.setPointerCapture(e.pointerId); } }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!shown || held) return; const { x, y } = from(e), c = shown;
    if (arrows.dragging) { const m = move; if (m) showTip(e, m.to && 'plug' in m.to ? `${m.ref} in hole ${m.to.plug.hole}` : m.ref); return; }
    // the view is being turned, slid or zoomed
    if (down) { tip.hidden = true; return; }
    if (arrows.axis) { canvas.style.cursor = 'move'; tip.hidden = true; return; }
    const pin = kind === 'bench' && !bar.looking ? pinNear(x, y, session.wiring ? 13 : 9) : null;
    if (session.wiring) { const at = pin?.at ?? (() => { const q = onPlane(10); return q ? new Vector3(q[0], q[1], 10) : null; })(); if (at) draft(at); }
    if (pin) { canvas.style.cursor = 'crosshair'; showTip(e, nameOf(pin.pin)); return; }
    const hit = under(), p = hit?.ref ? c.parts.find((q) => q.ref === hit.ref) : null; canvas.style.cursor = hit?.ref || hit?.wire ? 'pointer' : '';
    if (p) { const live = session.live(p.ref); showTip(e, `${p.ref} ${p.name ?? partDef(p.type).name}${live?.amps !== undefined ? `, ${amps(live.amps)}` : ''}${live?.burnt ? '. Damaged' : ''}`); }
    else if (hit?.wire) { const w = c.wires.find((q) => q.id === hit.wire); showTip(e, w ? `${nameOf(w.a)} to ${nameOf(w.b)}` : ''); } else tip.hidden = true;
  });
  const pick = (hit: ReturnType<typeof under>, more = false) => session.select(hit?.wire ? { kind: 'wire', id: hit.wire } : !hit?.ref ? null : { kind: 'parts', refs: !more ? [hit.ref] : session.parts.includes(hit.ref) ? session.parts.filter((r) => r !== hit.ref) : [...session.parts, hit.ref] });
  const up = (e: PointerEvent) => {
    const was = down; down = null; if (held) { session.setControl(held.ref, held.name, held.rest); held = null; controls.enabled = true; return; }
    if (!arrows.dragging) controls.enabled = true;
    if (!shown || !was || e.type === 'pointercancel') return;
    const { x, y } = from(e); if (Math.hypot(x - was.x, y - was.y) > 4) return;
    // the menu a right-click opens is for what was clicked
    if (was.button === 2) { const hit = under(); if (hit?.ref ? !session.parts.includes(hit.ref) : hit?.wire) pick(hit); return; }
    if (was.button !== 0) return;
    if (bar.looking) { const hit = ray.intersectObjects(things.children, true)[0]; bar.look(hit?.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null, hit && room([refOf(hit.object as never) ?? ''])); return; }
    const pin = kind === 'bench' ? pinNear(x, y, session.wiring ? 13 : 9) : null; if (pin) { session.touchPin(pin.pin); return; }
    if (session.cancelWiring()) { dropDraft(); return; }
    pick(under(), e.shiftKey);
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
  canvas.addEventListener('dblclick', (e) => { from(e); if (!session.wiring && !session.running) cam.lookFrom(cam.viewDirection(), room([under()?.ref ?? ''])); });

  function light() {
    const box = room(), mid = box.getCenter(new Vector3()), r = Math.max(30, box.getSize(new Vector3()).length() / 2), s = r * 1.5;
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 10, far: 1200 + r * 4 }); sun.position.set(mid.x - r * 0.5, mid.y - r * 0.7, 300 + r * 2); sun.target.position.copy(mid); sun.shadow.camera.updateProjectionMatrix();
  }
  function show(next: 'bench' | 'pcb') {
    const c = session.current, id = `${next}|${c?.id}`, changed = id !== shownKind; kind = next;
    if (c !== shown || changed) { shown = c; clearAll(); if (c && (next === 'bench' || c.pcb)) (next === 'bench' ? buildBench : buildPcb)(c); light(); }
    else if (c && next === 'bench') buildWires(c);
    outline(); holdArrows(); if (changed) { shownKind = id; home(false); } bar.render(); tick(); invalidate();
  }
  function tick() {
    if (!kind || !shown) return; const on = session.running;
    for (const [ref, p] of parts) p.show(on ? session.live(ref) : undefined, session.controls[session.key(ref)] ?? {});
    invalidate();
  }
  return {
    el, show, tick, fit, hide() { kind = null; bar.cancel(); session.cancelWiring(); },
    picture() { if (!kind) return null; const had = arrows.object; arrows.detach(); renderer.render(scene, cam.camera); if (had) arrows.attach(had); return canvas.toDataURL('image/jpeg', 0.85); },
    middle: () => [Math.round(controls.target.x), Math.round(controls.target.y)],
    at(e) { from(e); const p = onPlane(0); return p && [Math.round(p[0]), Math.round(p[1])]; },
    key(e) {
      if (e.key === 'Home') { home(); return true; } if (e.shiftKey && e.key.toLowerCase() === 'f') { fit(); return true; }
      if (e.key !== 'Escape') return false;
      if (session.wiring) { dropDraft(); session.cancelWiring(); invalidate(); return true; }
      if (bar.cancel()) return true; if (cam.view2d) { view.hideGrid(); return true; } return false;
    },
    hint: () => (bar.looking ? 'Click a face to look straight at it. Esc cancels.' : cam.view2d ? `${cam.view2d[0].toUpperCase()}${cam.view2d.slice(1)} view, flat. Drag to slide, scroll to zoom. Esc or Home goes back to 3D.` : ''),
  };
}
export const amps = (a: number) => { const v = Math.abs(a); return v < 1e-6 ? '0 mA' : v < 1e-3 ? `${(v * 1e6).toFixed(0)} µA` : v < 1 ? `${(v * 1e3).toFixed(v < 0.1 ? 1 : 0)} mA` : `${v.toFixed(2)} A`; };
