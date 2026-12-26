/**
 * The 3D look: the parts in their real colours on a desk, plugged into
 * breadboards with coloured wires between them, or soldered on the finished
 * circuit board. Parts can be moved and wires drawn here too, and while the
 * circuit runs its lights, motors and screens do what they would do.
 */
import {
  Box3, CanvasTexture, Color, CubicBezierCurve3, DirectionalLight, DoubleSide, ExtrudeGeometry, Group, HemisphereLight, LineBasicMaterial,
  LineSegments, EdgesGeometry, BoxGeometry, Mesh, MeshStandardMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator, Raycaster,
  CustomBlending, OneFactor, OneMinusSrcAlphaFactor, SrcAlphaFactor, type Material, Scene, ShadowMaterial, Shape, SphereGeometry, SRGBColorSpace, TubeGeometry, Vector2, Vector3, WebGLRenderer, MeshBasicMaterial, Path,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { allHoles, BB_TOP, columns, holeAt, nearestHole, railHoles, RAILS } from '../../circuit/breadboard';
import { boardOutline, silkLines } from '../../circuit/gerber';
import { fits, holesUsed, onBench, placeOf, wireHoles } from '../../circuit/model';
import { optsOf, partDef, pinsOf, sizeOf, turned } from '../../circuit/parts';
import { MASKS, padsOf, pcbSolids } from '../../circuit/pcb';
import type { CircuitSession } from '../../circuit/session';
import type { Circuit, CircuitPart, PinRef, Plug, Solid, Turn } from '../../circuit/types';
import type { Vec2 } from '../../core/types';
import { GroundGrid } from '../../viewport/groundgrid';
import { h } from '../dom';
import { buildPart, type Built } from './solids3d';

const rad = (deg: number) => (deg * Math.PI) / 180;
interface Spot { pin: PinRef; at: Vector3 }

/** Height of the top of whatever a pin comes up through, where a wire goes on. */
function pinTop(part: CircuitPart, at: Vec2, solids: Solid[]): number {
  const def = partDef(part.type);
  if (def.plugs && !def.runs) return 1;
  let top = 0.8;
  for (const s of solids) {
    if (s.k === 't' || s.k === 's') continue;
    const e = 0.35, flat = s.k === 'c' && s.ax, w = s.k === 'b' ? s.s![0] : flat === 'x' ? 0 : s.d!, d = s.k === 'b' ? s.s![1] : flat === 'y' ? 0 : s.d!;
    const x0 = flat === 'x' ? Math.min(s.at[0], s.at[0] + s.h!) : s.at[0] - w / 2, x1 = flat === 'x' ? Math.max(s.at[0], s.at[0] + s.h!) : s.at[0] + w / 2, y0 = flat === 'y' ? Math.min(s.at[1], s.at[1] + s.h!) : s.at[1] - d / 2, y1 = flat === 'y' ? Math.max(s.at[1], s.at[1] + s.h!) : s.at[1] + d / 2;
    if (at[0] < x0 - e || at[0] > x1 + e || at[1] < y0 - e || at[1] > y1 + e) continue;
    top = Math.max(top, s.k === 'b' ? s.at[2] + s.s![2] : flat ? s.at[2] : s.at[2] + s.h!);
  }
  return top;
}

/** The top of a breadboard: its holes, rails, letters and numbers. */
function breadboardFace(size: string, w: number, d: number): CanvasTexture {
  const k = Math.min(14, 2400 / w), canvas = document.createElement('canvas'), g = (canvas.width = w * k, canvas.height = d * k, canvas.getContext('2d')!);
  const X = (x: number) => (x + w / 2) * k, Y = (y: number) => (d / 2 - y) * k, n = columns(size);
  g.fillStyle = '#f4f5f3'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#d9dcd8'; g.fillRect(0, Y(1.6), canvas.width, 3.2 * k);
  if (railHoles(size)) for (const r of RAILS) { const [x0, y] = holeAt(size, `${r}1`)!, x1 = holeAt(size, `${r}${railHoles(size)}`)![0], out = r[0] === 't' ? 1 : -1; g.strokeStyle = r[1] === '+' ? '#d8342a' : '#2b6fd6'; g.lineWidth = 0.4 * k; g.beginPath(); const at = y + (r[1] === '+' ? 1 : -1) * out * (r[0] === 't' ? 1.5 : -1.5); g.moveTo(X(x0 - 2), Y(at)); g.lineTo(X(x1 + 2), Y(at)); g.stroke(); g.fillStyle = g.strokeStyle; g.font = `600 ${2.6 * k}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; for (const x of [x0 - 3.6, x1 + 3.6]) g.fillText(r[1] === '+' ? '+' : '−', X(x), Y(y)); }
  g.fillStyle = '#8b9196'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `500 ${1.5 * k}px system-ui`;
  for (let c = 1; c <= n; c++) if (c === 1 || c % 5 === 0) { const x = holeAt(size, `a${c}`)![0]; g.fillText(String(c), X(x), Y(16.3)); g.fillText(String(c), X(x), Y(-16.3)); }
  for (const r of 'abcdefghij') { const y = holeAt(size, `${r}1`)![1]; g.fillText(r, X(holeAt(size, 'a1')![0] - 2.6), Y(y)); g.fillText(r, X(holeAt(size, `a${n}`)![0] + 2.6), Y(y)); }
  for (const q of allHoles(size)) { const [x, y] = holeAt(size, q)!; g.fillStyle = '#c4c8c4'; g.fillRect(X(x - 0.75), Y(y + 0.75), 1.5 * k, 1.5 * k); g.fillStyle = '#23272b'; g.fillRect(X(x - 0.5), Y(y + 0.5), k, k); }
  const t = new CanvasTexture(canvas); t.colorSpace = SRGBColorSpace; t.anisotropy = 8; return t;
}

const shade = (hex: string, by: number) => { const c = new Color(hex); c.offsetHSL(0, 0, by); return `#${c.getHexString()}`; };
/** One face of a finished board: mask over the copper, gold pads, printed names. */
export function boardFace(c: Circuit, side: 'top' | 'bottom'): HTMLCanvasElement {
  const pcb = c.pcb!, { width: w, height: d } = pcb, k = Math.min(26, 2600 / Math.max(w, d)), canvas = document.createElement('canvas'), g = (canvas.width = Math.round(w * k), canvas.height = Math.round(d * k), canvas.getContext('2d')!), flip = side === 'bottom' ? -1 : 1;
  const X = (x: number) => (x * flip + w / 2) * k, Y = (y: number) => (d / 2 - y) * k, mask = MASKS[pcb.color] ?? MASKS.green, pale = pcb.color === 'white', copper = shade(mask, pale ? -0.06 : 0.055), ink = pale || pcb.color === 'yellow' ? '#15181c' : '#f3f5f2';
  const trace = (pts: Vec2[], width: number, close = false) => { g.lineWidth = width * k; g.lineCap = g.lineJoin = 'round'; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); if (close) g.closePath(); g.stroke(); }, disc = (at: Vec2, r: number) => { g.beginPath(); g.arc(X(at[0]), Y(at[1]), r * k, 0, Math.PI * 2); g.fill(); };
  const outline = (inset: number) => { g.beginPath(); boardOutline(pcb, inset, 10).forEach((p, i) => (i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])))); g.closePath(); g.fill(); };
  g.fillStyle = mask; outline(0);
  const pads = padsOf(c), gap = pcb.rules.clearance, pour = pcb.pour?.layers.includes(side) ? pcb.pour.net : null;
  if (pour) { g.fillStyle = copper; outline(0.5); g.strokeStyle = g.fillStyle = mask; for (const t of pcb.tracks) if (t.layer === side && t.net !== pour) trace(t.points, t.width + gap * 2); for (const p of pads) disc(p.at, p.d / 2 + gap); for (const v of pcb.vias) if (v.net !== pour) disc(v.at, v.d / 2 + gap); for (const q of pcb.holes) disc(q.at, q.d / 2 + 0.5); g.strokeStyle = copper; for (const p of pads) if (p.net === pour) for (const s of [[1, 0], [0, 1]]) { const r = p.d / 2 + gap + 0.2; trace([[p.at[0] - s[0] * r, p.at[1] - s[1] * r], [p.at[0] + s[0] * r, p.at[1] + s[1] * r]], 0.5); } }
  g.strokeStyle = g.fillStyle = copper; for (const t of pcb.tracks) if (t.layer === side) trace(t.points, t.width); for (const v of pcb.vias) disc(v.at, v.d / 2);
  if (side === 'top') { g.strokeStyle = ink; for (const s of silkLines(c)) for (const l of s.lines) if (l.length > 1) trace(l, s.width); }
  for (const p of pads) { g.fillStyle = '#d6b04c'; if (p.square) g.fillRect(X(p.at[0]) - (p.d / 2) * k, Y(p.at[1]) - (p.d / 2) * k, p.d * k, p.d * k); else disc(p.at, p.d / 2); g.fillStyle = '#2a2620'; disc(p.at, p.drill / 2); }
  g.fillStyle = '#2a2620'; for (const v of pcb.vias) disc(v.at, v.drill / 2);
  // the screw holes go right through
  g.globalCompositeOperation = 'destination-out'; for (const q of pcb.holes) disc(q.at, q.d / 2);
  return canvas;
}

export interface View3D { el: HTMLElement; show(kind: 'bench' | 'pcb'): void; hide(): void; tick(): void; fit(): void; picture(): string | null; middle(): Vec2; at(e: MouseEvent): Vec2 | null; key(e: KeyboardEvent): boolean }

export function createView3D(session: CircuitSession, say: (text: string) => void): View3D {
  const el = h('div', { class: 'ckt-view ckt-3d', tabindex: 0, 'aria-label': 'The circuit in 3D' }), tip = h('div', { class: 'ckt-tip', hidden: true });
  let renderer: WebGLRenderer;
  try { renderer = new WebGLRenderer({ antialias: true, alpha: true }); } catch {
    el.append(h('p', { class: 'ckt-empty' }, 'This browser cannot show 3D here. The schematic and the layout still work.'));
    return { el, show() {}, hide() {}, tick() {}, fit() {}, picture: () => null, middle: () => [0, 0], at: () => null, key: () => false };
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); renderer.setClearColor(0, 0); renderer.toneMapping = NeutralToneMapping; renderer.outputColorSpace = SRGBColorSpace; renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap;
  const canvas = renderer.domElement; el.append(canvas, tip);
  const scene = new Scene(), camera = new PerspectiveCamera(32, 1, 1, 6000), controls = new OrbitControls(camera, canvas), things = new Group(), wires = new Group(), marks = new Group();
  camera.up.set(0, 0, 1); camera.position.set(60, -260, 230); controls.enableDamping = true; controls.dampingFactor = 0.14; controls.maxPolarAngle = Math.PI * 0.62; controls.screenSpacePanning = true;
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
  const invalidate = () => { dirty = true; if (!frame && kind) frame = requestAnimationFrame(draw); };
  function draw() {
    frame = 0; if (!kind) return;
    const moving = controls.update();
    if (dirty || moving) {
      dirty = false; const dist = camera.position.distanceTo(controls.target), tall = 2 * dist * Math.tan(rad(camera.fov / 2)); grid.fit(controls.target, tall, tall / Math.max(1, canvas.clientHeight), 400);
      renderer.render(scene, camera);
    }
    if (moving) invalidate();
  }
  controls.addEventListener('change', invalidate);
  new ResizeObserver(() => { const w = el.clientWidth, hh = el.clientHeight; if (!w || !hh) return; renderer.setSize(w, hh); camera.aspect = w / hh; camera.updateProjectionMatrix(); if (unfitted && kind) fit(); invalidate(); }).observe(el);
  let unfitted = true;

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
    const d = a.distanceTo(b), up = Math.min(42, 7 + d * 0.3) + (i % 5) * 1.6, side = new Vector3(b.y - a.y, a.x - b.x, 0).normalize().multiplyScalar(((i % 3) - 1) * Math.min(6, d * 0.06));
    const curve = new CubicBezierCurve3(a.clone(), a.clone().add(side).add(new Vector3((b.x - a.x) * 0.12, (b.y - a.y) * 0.12, up)), b.clone().add(side).add(new Vector3((a.x - b.x) * 0.12, (a.y - b.y) * 0.12, up)), b.clone());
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
  const ray = new Raycaster(), from = (e: PointerEvent | MouseEvent) => { const r = canvas.getBoundingClientRect(); ray.setFromCamera(new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const onPlane = (z: number): Vec2 | null => { const v = ray.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), -z), new Vector3()); return v ? [v.x, v.y] : null; };
  function pinNear(x: number, y: number, within: number): Spot | null {
    const w = canvas.clientWidth, hh = canvas.clientHeight, v = new Vector3(); let best: Spot | null = null, bd = within;
    // pins are only for the taking once they can be told apart
    const mm = (2 * camera.position.distanceTo(controls.target) * Math.tan(rad(camera.fov / 2))) / hh; if (2.54 / mm < 5.5 && !session.wiring) return null;
    for (const s of spots) { v.copy(s.at).project(camera); if (v.z > 1) continue; const d = Math.hypot(((v.x + 1) / 2) * w - x, ((1 - v.y) / 2) * hh - y) - (partDef(shown!.parts.find((p) => p.ref === s.pin.part)!.type).id === 'breadboard' ? 0 : 1); if (d < bd) { bd = d; best = s; } }
    return best;
  }
  const refOf = (o: { parent: unknown; userData: Record<string, unknown> } | null): string | null => { for (let q = o; q; q = q.parent as typeof o) if (q.userData.ref) return q.userData.ref as string; return null; };
  function under(): { ref?: string; wire?: string; live?: string; z: number } | null {
    const hit = ray.intersectObjects([...things.children, ...wires.children], true)[0]; if (!hit) return null;
    return { ref: refOf(hit.object as never) ?? undefined, wire: hit.object.userData.wire as string | undefined, live: hit.object.userData.live as string | undefined, z: hit.point.z };
  }
  let drag: { ref: string; off: Vec2; z: number; start: Vec2; to?: { bench: Vec2 } | { plug: Plug }; with: string[]; moved: boolean } | null = null, held: { ref: string; name: string; rest: number } | null = null, wire: { from: Spot; mesh: Mesh | null; went: boolean } | null = null, down: { x: number; y: number } | null = null;
  const showTip = (e: PointerEvent, text: string) => { const r = el.getBoundingClientRect(); tip.textContent = text; tip.hidden = !text; tip.style.left = `${Math.min(e.clientX - r.left + 14, r.width - tip.offsetWidth - 8)}px`; tip.style.top = `${e.clientY - r.top + 16}px`; };
  const nameOf = (p: PinRef) => { const part = shown?.parts.find((q) => q.ref === p.part); if (!part) return ''; const net = session.nets.of.get(part.type === 'breadboard' ? '' : `${p.part}.${p.pin}`), v = net ? session.volts(net.name) : null; return `${p.part} ${part.type === 'breadboard' ? 'hole ' : ''}${p.pin}${v !== null ? `, ${v.toFixed(2)} V` : ''}`; };
  function draft(to: Vector3) { if (!wire && !session.wiring) return; const a = wire?.from.at ?? spots.find((s) => s.pin.part === session.wiring!.part && s.pin.pin === session.wiring!.pin)?.at; if (!a) return; dropDraft(); const m = wireMesh(a, to, '#1f6fff'); m.name = 'draft'; marks.add(m); invalidate(); }
  function dropDraft() { const m = marks.children.find((c) => c.name === 'draft') as Mesh | undefined; if (m) { m.geometry.dispose(); marks.remove(m); } }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !shown) return; const { x, y } = from(e); down = { x, y }; el.focus({ preventScroll: true });
    const hit = under(), c = shown;
    if (session.running && hit?.ref) {
      const p = c.parts.find((q) => q.ref === hit.ref)!, sim = partDef(p.type).sim, name = ['button', 'limit', 'encoder'].includes(sim) ? 'pressed' : sim === 'joystick' ? 'sw' : sim === 'keypad' ? 'key' : null;
      if (sim === 'spdt') { session.setControl(p.ref, 'to', session.control(p.ref, 'to', 0) ? 0 : 1); controls.enabled = false; return; }
      if (name) { const k = sim === 'keypad' ? '123A456B789C*0#D'.indexOf((hit.live ?? '').replace('key', '') || '?') : 1; if (k >= 0) { held = { ref: p.ref, name, rest: sim === 'keypad' ? -1 : 0 }; session.setControl(p.ref, name, k); controls.enabled = false; canvas.setPointerCapture(e.pointerId); return; } }
    }
    if (kind !== 'bench') return;
    const pin = pinNear(x, y, 9);
    if (pin) { controls.enabled = false; canvas.setPointerCapture(e.pointerId); wire = { from: pin, mesh: null, went: false }; return; }
    if (hit?.ref) {
      const p = c.parts.find((q) => q.ref === hit.ref)!, q = placeOf(c, p), at = onPlane(hit.z); if (!at) return;
      controls.enabled = false; canvas.setPointerCapture(e.pointerId);
      drag = { ref: p.ref, off: [q.at[0] - at[0], q.at[1] - at[1]], z: hit.z, start: q.at, with: p.type === 'breadboard' ? c.parts.filter((o) => o.plug?.board === p.ref).map((o) => o.ref) : [], moved: false };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!shown) return; const { x, y } = from(e), c = shown, went = !!down && Math.hypot(x - down.x, y - down.y) > 4;
    if (drag && went) {
      const p = c.parts.find((q) => q.ref === drag!.ref)!, at = onPlane(drag.z), g = parts.get(p.ref)!.group; if (!at) return; drag.moved = true;
      const mid: Vec2 = [at[0] + drag.off[0], at[1] + drag.off[1]]; drag.to = { bench: [Math.round(mid[0]), Math.round(mid[1])] };
      let place = { at: drag.to.bench, z: 0, turn: placeOf(c, p).turn };
      if (partDef(p.type).plugs) for (const bb of c.parts) {
        if (bb.type !== 'breadboard') continue; const b = placeOf(c, bb), turn = ((place.turn - b.turn + 360) % 360) as Turn, first = turned(pinsOf(p)[0].at, turn), rel = turned([mid[0] - b.at[0], mid[1] - b.at[1]], ((360 - b.turn) % 360) as Turn), hole = nearestHole(optsOf(bb).size, [rel[0] + first[0], rel[1] + first[1]], 6);
        if (!hole) continue; const plug: Plug = { board: bb.ref, hole, turn }; if (!fits(c, p, plug, true)) { place.z = BB_TOP + 6; continue; }
        drag.to = { plug }; place = placeOf(c, { ...p, plug }); break;
      }
      g.position.set(place.at[0], place.at[1], place.z);
      for (const r of drag.with) { const o = parts.get(r)!, home = placeOf(c, o.part); o.group.position.set(home.at[0] + place.at[0] - drag.start[0], home.at[1] + place.at[1] - drag.start[1], home.z); }
      showTip(e, 'plug' in drag.to ? `${p.ref} in hole ${drag.to.plug.hole}` : p.ref); invalidate(); return;
    }
    if (held) return;
    const pin = kind === 'bench' ? pinNear(x, y, wire || session.wiring ? 13 : 9) : null;
    if (wire && went) wire.went = true;
    if (wire?.went || (session.wiring && !down)) { const at = pin?.at ?? (() => { const q = onPlane(10); return q ? new Vector3(q[0], q[1], 10) : null; })(); if (at) draft(at); }
    if (down && !wire) return void (tip.hidden = true);
    if (pin) { canvas.style.cursor = 'crosshair'; showTip(e, nameOf(pin.pin)); return; }
    const hit = under(), p = hit?.ref ? c.parts.find((q) => q.ref === hit.ref) : null; canvas.style.cursor = p ? (session.running ? 'pointer' : 'grab') : '';
    if (p) { const live = session.live(p.ref); showTip(e, `${p.ref} ${p.name ?? partDef(p.type).name}${live?.amps !== undefined ? `, ${amps(live.amps)}` : ''}${live?.burnt ? '. Damaged' : ''}`); }
    else if (hit?.wire) { const w = c.wires.find((q) => q.id === hit.wire); showTip(e, w ? `${nameOf(w.a)} to ${nameOf(w.b)}` : ''); } else tip.hidden = true;
  });
  const up = (e: PointerEvent) => {
    controls.enabled = true; const c = shown, was = down; down = null; if (held) { session.setControl(held.ref, held.name, held.rest); held = null; return; }
    if (!c || e.type === 'pointercancel') { drag = null; wire = null; dropDraft(); invalidate(); return; }
    const { x, y } = from(e), click = !!was && Math.hypot(x - was.x, y - was.y) <= 4;
    if (wire) { const w = wire; wire = null; dropDraft(); if (w.went) { const to = pinNear(x, y, 13); if (to && to !== w.from) { session.wiring = w.from.pin; session.touchPin(to.pin); } else if (!to) say('Let go on a pin or a breadboard hole to join a wire there.'); invalidate(); } else session.touchPin(w.from.pin); return; }
    if (drag) {
      const d = drag; drag = null; tip.hidden = true;
      if (d.moved && d.to) { const to = d.to; session.edit(`Move ${d.ref}`, (k) => { const p = k.parts.find((q) => q.ref === d.ref)!; if ('plug' in to) { p.plug = to.plug; delete p.bench; } else { p.bench = { at: to.bench, turn: placeOf(k, p).turn }; delete p.plug; } }); session.select({ kind: 'parts', refs: [d.ref] }); return; }
      if (click) { const had = session.parts; session.select({ kind: 'parts', refs: e.shiftKey ? (had.includes(d.ref) ? had.filter((r) => r !== d.ref) : [...had, d.ref]) : [d.ref] }); }
      return;
    }
    if (click) { const hit = under(); if (session.cancelWiring()) { dropDraft(); return; } session.select(hit?.wire ? { kind: 'wire', id: hit.wire } : hit?.ref ? { kind: 'parts', refs: [hit.ref] } : null); }
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('pointerleave', () => { tip.hidden = true; });

  function fit() {
    unfitted = !el.clientWidth;
    const box = new Box3().setFromObject(things); if (box.isEmpty()) box.set(new Vector3(-90, -60, 0), new Vector3(90, 60, 30));
    const mid = box.getCenter(new Vector3()), r = Math.max(30, box.getSize(new Vector3()).length() / 2), away = new Vector3(0, kind === 'pcb' ? -0.72 : -0.6, 0.9).normalize(), right = new Vector3(1, 0, 0), up = away.clone().cross(right), t = Math.tan(rad(camera.fov) / 2);
    // as near as shows every corner
    let dist = 40; for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) { const v = new Vector3(x, y, z).sub(mid); dist = Math.max(dist, v.dot(away) + Math.max(Math.abs(v.dot(right)) / camera.aspect, Math.abs(v.dot(up))) / t / 0.94); }
    controls.target.copy(mid); camera.position.copy(mid).addScaledVector(away, dist); camera.near = dist / 60; camera.far = dist * 12; camera.updateProjectionMatrix(); controls.update();
    const s = r * 1.5; Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 10, far: 1200 + r * 4 }); sun.position.set(mid.x - r * 0.5, mid.y - r * 0.7, 300 + r * 2); sun.target.position.copy(mid); sun.shadow.camera.updateProjectionMatrix(); invalidate();
  }
  function show(next: 'bench' | 'pcb') {
    const c = session.current, id = `${next}|${c?.id}`, changed = id !== shownKind; kind = next;
    if (c !== shown || changed) { shown = c; clearAll(); if (c && (next === 'bench' || c.pcb)) (next === 'bench' ? buildBench : buildPcb)(c); }
    else if (c && next === 'bench') buildWires(c);
    outline(); if (changed) { shownKind = id; fit(); } tick(); invalidate();
  }
  function tick() {
    if (!kind || !shown) return; const on = session.running;
    for (const [ref, p] of parts) p.show(on ? session.live(ref) : undefined, session.controls[session.key(ref)] ?? {});
    invalidate();
  }
  return {
    el, show, tick, fit, hide() { kind = null; session.cancelWiring(); },
    picture() { if (!kind) return null; renderer.render(scene, camera); return canvas.toDataURL('image/jpeg', 0.85); },
    middle: () => [Math.round(controls.target.x), Math.round(controls.target.y)],
    at(e) { from(e); const p = onPlane(0); return p && [Math.round(p[0]), Math.round(p[1])]; },
    key(e) { if (e.key === 'Escape') { if (session.wiring) { dropDraft(); session.cancelWiring(); invalidate(); return true; } } return false; },
  };
}
export const amps = (a: number) => { const v = Math.abs(a); return v < 1e-6 ? '0 mA' : v < 1e-3 ? `${(v * 1e6).toFixed(0)} µA` : v < 1 ? `${(v * 1e3).toFixed(v < 0.1 ? 1 : 0)} mA` : `${v.toFixed(2)} A`; };
