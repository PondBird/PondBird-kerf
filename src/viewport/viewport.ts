import {
  AmbientLight, Box3, BufferGeometry, Camera, Color, DirectionalLight, EdgesGeometry, Float32BufferAttribute, Group, HemisphereLight,
  LineBasicMaterial, LineSegments, Material, Matrix4, Mesh, MeshStandardMaterial, NeutralToneMapping, Object3D,
  OrthographicCamera, PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Raycaster, Scene, ShadowMaterial,
  SphereGeometry, Vector2, Vector3, WebGLRenderer, MeshBasicMaterial, Euler, MathUtils, SRGBColorSpace,
  CylinderGeometry, ConeGeometry, Quaternion, Points, PointsMaterial, DoubleSide, FrontSide, MOUSE, Plane,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Store } from '../core/store';
import type { EvalResult, GeometryEngine } from '../core/kernel';
import type { DocNode, Vec3 } from '../core/types';
import { getMaterial } from '../core/materials';
import { descendants, worldMatrix, worldTransform, setWorldTransform, getNode, topLevelOf } from '../core/doc';
import { applyPushPull, findPushPull, findRound, pushPullLabel, resetDoc, snapPushPull, type PushPull } from '../core/pushpull';
import type { Doc } from '../core/types';
import { toBufferGeometry } from '../core/analysis';
import { fmt } from '../core/expr';
import type { SimSetup } from '../core/types';
import { faceAt, matchFace, planarFaces, type PlanarFace } from '../sim/faces';
import { colormap, sampleField, type SimResult } from '../sim/run';
import { Scenery } from './scenery';
import { GroundGrid } from './groundgrid';
import { subdivide } from './subdivide';
import { RunView } from './runview';
import { Leads, dressKey, makeDress, type Dress } from './dress';
import type { CircuitRig } from '../circuit/rig';
import { PhysicsView } from './physicsview';
import { ExplodeView } from './explodeview';
import type { PhysicsModel } from '../physics/model';
import type { PhysicsWorld } from '../physics/world';
import type { WorkPlane } from '../core/workplane';
import type { PhotoCamera } from '../ai/camera';

/** A point clicked on a body while routing a cable, with the face's outward normal (world space). */
export interface RoutePoint {
  body: string;
  point: Vec3;
  normal: Vec3;
}
import type { Mechanism, RunState } from '../core/mechanism';
import { mountFrame, type MountTarget } from '../core/mount';
import type { MountSpec } from '../core/components';

export type ViewName = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'right' | 'left';
export type GizmoMode = 'translate' | 'rotate' | null;

export const COLORS = {
  ink: new Color('#1b2a44'),
  dykem: new Color('#1f6fff'),
  dykemSoft: new Color('#7aa7ff'),
  cut: new Color('#d93a3a'),
  fixed: new Color('#0f9d84'),
  load: new Color('#f0741a'),
  gridMinor: new Color('#c9ced2'),
  gridMajor: new Color('#a7afb6'),
  axisX: new Color('#c2352b'),
  axisY: new Color('#2f8a4a'),
};

const VIEW_DIRS: Record<ViewName, Vec3> = {
  iso: [1, -1.15, 0.85],
  top: [0, -0.0001, 1],
  bottom: [0, 0.0001, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  right: [1, 0, 0],
  left: [-1, 0, 0],
};

interface BodyObj {
  group: Group;
  mesh: Mesh;
  edges: LineSegments;
  key: string;
  isCutter: boolean;
  /** See-through mode: a depth-only copy (so front edges are drawn strong) and the hidden edges, drawn faint. */
  see?: { depth: Mesh; hidden: LineSegments };
  /** Electronics in their own colours, drawn in place of the plain solid. */
  dress?: Dress;
}

/** How solid a body looks in see-through mode. */
const SEE_THROUGH_OPACITY = 0.22;

interface GeoEntry { geometry: BufferGeometry; edges: BufferGeometry; used: boolean }

const PUSH_PULL_HINT = 'Drag a face. The end faces of boxes, cylinders, gears and holes change that part\'s size, and the round wall of a hole, cylinder, tube or ball changes its diameter; other flat faces grow an extrusion. Hold Alt to always extrude, Shift for 0.1 mm steps.';

/** What push/pull would grab under the pointer. */
type PushPullTarget = { id: string; point: Vector3 } & (
  | { face: PlanarFace; round: null }
  | { face: null; round: (PushPull & { kind: 'resize' }) | null }
);

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A body under the pointer, for a building tool. */
export interface ToolHit {
  /** The top-level body. */
  id: string;
  /** World space. */
  point: Vector3;
  normal: Vector3;
  /** The body's own frame. */
  local: Vector3;
  localNormal: Vector3;
  /** The flat face under the pointer, in the body's own frame. */
  face: PlanarFace | null;
  /** The body's world matrix. */
  matrix: Matrix4;
}

/** A building tool: it gets the view's clicks and pointer moves while it is on. */
export interface PickTool {
  cursor: string;
  move(e: PointerEvent, hit: ToolHit | null): void;
  click(e: PointerEvent, hit: ToolHit | null): void;
  dblclick?(e: MouseEvent): void;
  leave?(): void;
  /** A press on something the tool can drag: true takes it, so the view does not turn, and `drag` and `up` follow. No click comes after it. */
  down?(e: PointerEvent): boolean;
  drag?(e: PointerEvent): void;
  /** `moved`: false when it was let go where it was pressed, as in a click. */
  up?(e: PointerEvent, moved: boolean): void;
  /** Bodies the tool can pick; the rest are looked through. */
  accepts?(id: string): boolean;
  /** Called when another mode (measure, push/pull) took over. */
  ended?(): void;
}

export class Viewport {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  private persp = new PerspectiveCamera(35, 1, 0.5, 200000);
  private ortho = new OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
  camera: PerspectiveCamera | OrthographicCamera = this.persp;
  readonly controls: OrbitControls;
  private gizmo: TransformControls;
  private gizmoProxy = new Object3D();
  private gizmoTarget: string | null = null;
  private gizmoStart = new Matrix4();
  gizmoMode: GizmoMode = 'translate';
  private labels: CSS2DRenderer;
  private bodies = new Map<string, BodyObj>();
  private geoCache = new Map<string, GeoEntry>();
  private ghost: Group | null = null;
  private dims = new Group();
  private measureGroup = new Group();
  private highlightGroup = new Group();
  /** Manufacturing problems marked on the model. */
  private dfmGroup = new Group();
  private world = new Group();
  private ground: Mesh;
  private sun: DirectionalLight;
  /** The place Simulate is set in. */
  private scenery: Scenery;
  private raycaster = new Raycaster();
  private needsRender = true;
  private hovered: string | null = null;
  private pointerDown: { x: number; y: number; t: number } | null = null;
  private tween: { from: [Vector3, Vector3, Vector3]; to: [Vector3, Vector3, Vector3]; t0: number; ms: number } | null = null;
  private grid = new GroundGrid({ minor: COLORS.gridMinor, major: COLORS.gridMajor, axisX: COLORS.axisX, axisY: COLORS.axisY });
  /** The visible bodies' box from corner to corner, mm. */
  private designSize = 0;
  private axesTriad: SVGSVGElement;
  measuring = false;
  private measurePts: Vector3[] = [];
  onMeasure?: (text: string | null) => void;
  onHover?: (id: string | null) => void;
  snap = { move: 1, angle: 15 };
  private cutterMat = new MeshStandardMaterial({ color: COLORS.cut, transparent: true, opacity: 0.28, depthWrite: false, roughness: 0.6 });

  constructor(private container: HTMLElement, private store: Store, private engine: GeometryEngine) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.domElement.className = 'viewport-canvas';
    container.append(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'viewport-labels';
    container.append(this.labels.domElement);

    for (const cam of [this.persp, this.ortho]) cam.up.set(0, 0, 1);
    this.persp.position.set(160, -190, 140);

    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    const dome = new HemisphereLight(0xffffff, 0x9aa3aa, 0.9), even = new AmbientLight(0xffffff, 0.15);
    this.scene.add(dome, even);
    this.sun = new DirectionalLight(0xffffff, 1.6);
    this.sun.position.set(120, -160, 300);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.radius = 4;
    this.scene.add(this.sun, this.sun.target);
    const fill = new DirectionalLight(0xdfe6ff, 0.5);
    fill.position.set(-200, 150, 80);
    this.scene.add(fill);
    const scene = this.scene;
    this.scenery = new Scenery(scene, { sun: this.sun, around: [dome, even, fill, { get intensity() { return scene.environmentIntensity; }, set intensity(v) { scene.environmentIntensity = v; } }] });

    this.ground = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.14 }));
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this.scene.add(this.grid, this.world, this.leads.root, this.dims, this.measureGroup, this.highlightGroup, this.dfmGroup, this.toolLayer, this.gridGroup);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.invalidate());

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.85);
    this.scene.add(this.gizmo.getHelper());
    this.scene.add(this.gizmoProxy);
    this.gizmo.addEventListener('dragging-changed', (e: any) => {
      this.controls.enabled = !e.value;
      if (e.value) this.gizmoStart.copy(this.gizmoProxy.matrixWorld);
      else this.commitGizmo();
    });
    this.gizmo.addEventListener('objectChange', () => this.previewGizmo());
    this.gizmo.addEventListener('change', () => this.invalidate());
    this.applySnap();

    this.axesTriad = this.buildTriad();
    container.append(this.axesTriad);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => { this.pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    el.addEventListener('pointerup', (e) => this.onPointerUp(e));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointermove', (e) => this.onPointerMove(e));
    el.addEventListener('pointerleave', () => {
      this.tool?.leave?.();
      this.setHover(null);
      if (this.mountPick) {
        this.mountPick.last = null;
        this.updateMountGhost();
      }
    });
    el.addEventListener('dblclick', (e) => {
      if (this.tool) this.tool.dblclick?.(e);
      else if (!this.pushPull) this.fitSelection();
    });
    // push/pull listens on the container in the capture phase, so a drag on a face
    // starts before the orbit controls see the pointer
    container.addEventListener('pointerdown', (e) => this.onPushPullDown(e), true);
    container.addEventListener('pointermove', (e) => this.onPushPullMove(e), true);
    container.addEventListener('pointerup', (e) => this.onPushPullUp(e), true);
    container.addEventListener('pointercancel', (e) => { if (this.ppDrag?.pointerId === e.pointerId) this.cancelPushPull(); }, true);
    // a building tool's own handles
    container.addEventListener('pointerdown', (e) => this.onToolDown(e), true);
    container.addEventListener('pointermove', (e) => this.onToolDrag(e), true);
    container.addEventListener('pointerup', (e) => this.onToolUp(e), true);
    container.addEventListener('pointercancel', (e) => this.onToolUp(e), true);
    // in Physics, dragging a part pulls it about
    container.addEventListener('pointerdown', (e) => this.onGrabDown(e), true);
    container.addEventListener('pointermove', (e) => this.onGrabMove(e), true);
    container.addEventListener('pointerup', (e) => this.onGrabUp(e), true);
    container.addEventListener('pointercancel', (e) => this.onGrabUp(e), true);
    this.scene.add(this.ppGroup);

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.setView('iso', false);
    this.loop();
  }

  // ---------------------------------------------------------------- scene sync

  /** Draws the place round what the camera looks at, instead of the grid. Returns how far must be seen. */
  private showPlace(target: Vector3): number {
    const w = this.physicsMode ? this.physicsView?.world : null, place = this.scenery.on && this.scenery.root.visible;
    this.grid.visible = this.ground.visible = !place;
    this.container.classList.toggle('outdoors', place && this.scenery.outdoors);
    const at = w && this.physicsView!.went;
    return this.scenery.update(this.camera, target, w?.time ?? 0, w && at ? w.alongRoad(at.x + w.model.env.centre[0], at.y + w.model.env.centre[1]) : [0, 0]);
  }

  /** Fits the ground grid to what the camera looks at, so it is there at any size and zoom. */
  private fitGrid(target: Vector3) {
    const seen = this.isOrtho ? (this.ortho.top - this.ortho.bottom) / this.ortho.zoom
      : 2 * this.persp.position.distanceTo(target) * Math.tan(MathUtils.degToRad(this.persp.fov / 2));
    const reach = this.grid.fit(target, seen, seen / Math.max(1, this.container.clientHeight), this.designSize);
    // zoomed far out of a view fitted to something small, neither it nor the design is cut off
    const far = Math.max(this.persp.position.distanceTo(target) + 2 * reach, this.showPlace(target));
    if (!this.isOrtho && this.persp.far < far) { this.persp.far = far; this.persp.updateProjectionMatrix(); }
  }

  private geometryFor(key: string, solid: import('manifold-3d').Manifold, soft = false): GeoEntry {
    let e = this.geoCache.get(key);
    if (!e) {
      const geometry = toBufferGeometry(solid);
      const edges = new EdgesGeometry(geometry, soft ? 55 : 24);
      e = { geometry, edges, used: true };
      this.geoCache.set(key, e);
    }
    e.used = true;
    return e;
  }

  private bodyMaterial(n: DocNode): MeshStandardMaterial {
    const m = getMaterial(n.material);
    const mat = new MeshStandardMaterial({
      color: new Color(n.color ?? m.color),
      metalness: m.metalness,
      roughness: m.roughness,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    if (m.opacity) {
      mat.userData.clear = m.opacity;
      mat.envMapIntensity = 1.6;
      // clear glass lying on another part: its underside gives way to that part's skin. Dark glass shows its outside only, over the skin
      mat.polygonOffsetFactor = mat.polygonOffsetUnits = m.opacity < 0.5 ? 2 : 0.4;
      // glass is clearest looked straight through, and mirrors the light at a glance and in its highlights
      mat.onBeforeCompile = (s) => {
        s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', `
          float glance = pow(1.0 - abs(dot(normalize(vViewPosition), normal)), 3.0);
          diffuseColor.a = clamp(diffuseColor.a + (1.0 - diffuseColor.a) * 0.5 * glance + 0.6 * dot(totalSpecular, vec3(0.3, 0.6, 0.1)), 0.0, 1.0);
          #include <opaque_fragment>`);
      };
      mat.customProgramCacheKey = () => 'glass';
    }
    return mat;
  }

  /** Rebuilds what is drawn from an evaluation result. */
  sync(result: EvalResult) {
    const doc = this.store.doc;
    for (const e of this.geoCache.values()) e.used = false;
    const seen = new Set<string>();
    for (const id of doc.order) {
      const n = doc.nodes[id];
      const solid = result.bodies.get(id);
      if (!n || !solid) continue;
      seen.add(id);
      const key = result.keys.get(id)!;
      // the surface of a sculpted body is many small facets: only its real creases get a line
      const soft = [id, ...descendants(doc, id)].some((k) => { const q = doc.nodes[k]; return q.kind === 'part' && q.shape === 'sculpt'; });
      const geo = this.geometryFor(key, solid, soft);
      const isCutter = n.kind === 'part' && n.shape === 'hole';
      let b = this.bodies.get(id);
      if (!b) {
        const group = new Group();
        const mesh = new Mesh(geo.geometry, isCutter ? this.cutterMat : this.bodyMaterial(n));
        mesh.castShadow = !isCutter;
        mesh.userData.id = id;
        const edges = new LineSegments(geo.edges, new LineBasicMaterial({ color: isCutter ? COLORS.cut : COLORS.ink, transparent: true, opacity: 0.9 }));
        group.add(mesh, edges);
        this.world.add(group);
        b = { group, mesh, edges, key, isCutter };
        this.bodies.set(id, b);
      } else {
        b.mesh.geometry = geo.geometry;
        b.edges.geometry = geo.edges;
        b.key = key;
        const wasGlass = !!(b.mesh.material as Material).userData.clear, glass = !!getMaterial(n.material).opacity;
        if (isCutter !== b.isCutter || (!isCutter && glass !== wasGlass)) {
          b.isCutter = isCutter;
          if (b.mesh.material !== this.cutterMat) (b.mesh.material as Material).dispose();
          b.mesh.material = isCutter ? this.cutterMat : this.bodyMaterial(n);
          b.mesh.castShadow = !isCutter;
        } else if (!isCutter) {
          const mat = b.mesh.material as MeshStandardMaterial;
          const m = getMaterial(n.material);
          mat.color.set(n.color ?? m.color);
          mat.metalness = m.metalness;
          mat.roughness = m.roughness;
          if (m.opacity) mat.userData.clear = m.opacity;
        }
      }
      this.dressBody(n, b);
      b.group.visible = n.visible;
      this.styleBody(id, b);
      this.placeGroup(b.group, n);
    }
    for (const [id, b] of this.bodies) {
      if (seen.has(id)) continue;
      this.world.remove(b.group);
      if (b.mesh.material !== this.cutterMat) (b.mesh.material as Material).dispose();
      (b.edges.material as Material).dispose();
      if (b.see) {
        (b.see.depth.material as Material).dispose();
        (b.see.hidden.material as Material).dispose();
      }
      b.dress?.dispose();
      this.bodies.delete(id);
    }
    for (const [k, e] of this.geoCache) {
      if (!e.used) {
        e.geometry.dispose();
        e.edges.dispose();
        this.geoCache.delete(k);
      }
    }
    this.leads.build(doc, (id) => this.bodies.get(id)?.group.matrixWorld ?? null, (id) => topLevelOf(doc, id));
    this.explodeView?.afterSync();
    this.updateGround();
    this.runView?.afterSync();
    this.physicsView?.afterSync();
    this.refreshSelection();
  }

  /** The wires of circuits that are in the design. */
  private leads = new Leads();
  /** A body of electronics gets its own colours, and a circuit board its tracks. */
  private dressBody(n: DocNode, b: BodyObj) {
    const c = n.kind === 'part' && n.shape === 'electronics' ? this.store.doc.circuits?.find((q) => q.id === n.params.circuit) ?? null : undefined;
    if (n.kind !== 'part' || c === undefined) { b.dress?.dispose(); b.dress = undefined; return; }
    if (b.dress?.key === dressKey(n.params, c)) return;
    b.dress?.dispose();
    b.dress = makeDress(n.params, c);
    b.group.add(b.dress.group);
  }

  private placeGroup(g: Object3D, n: DocNode) {
    g.position.set(...n.position);
    g.rotation.set(n.rotation[0] * MathUtils.DEG2RAD, n.rotation[1] * MathUtils.DEG2RAD, n.rotation[2] * MathUtils.DEG2RAD, 'XYZ');
    g.updateMatrixWorld(true);
  }

  private hangLeads() {
    if (!this.leads.any) return;
    this.world.updateMatrixWorld();
    this.leads.root.visible = this.visualStyle !== 'wireframe' && !this.simMode;
    this.leads.hang((id) => (this.physicsMode && this.physicsView?.active ? this.physicsView.where(id) : this.store.doc.nodes[id]?.visible ? this.bodies.get(id)?.group.matrixWorld ?? null : null));
  }

  private updateGround() {
    const box = this.sceneBounds();
    this.designSize = box.isEmpty() ? 0 : box.getSize(new Vector3()).length();
    const size = Math.max(200, 3 * this.designSize);
    const c = box.isEmpty() ? new Vector3() : box.getCenter(new Vector3());
    if (this.physicsMode && this.physicsView) c.add(this.physicsView.went);
    // in Physics with a floor, parts stand on the grid: shadows fall there
    const floor = this.physicsMode ? this.physicsView?.world?.model.floor : null;
    const z = floor !== null && floor !== undefined ? floor : box.isEmpty() ? 0 : Math.min(0, box.min.z);
    this.ground.scale.set(size, size, 1);
    this.ground.position.set(c.x, c.y, z - 0.02);
    const s = this.sun.shadow.camera as OrthographicCamera;
    const half = size / 3;
    s.left = -half; s.right = half; s.top = half; s.bottom = -half;
    // the light stands further off from a large design, and its shadows must still reach the ground
    s.near = 1; s.far = Math.max(4000, 2.5 * size);
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).add(new Vector3(120, -160, 300).normalize().multiplyScalar(Math.max(400, size)));
    s.updateProjectionMatrix();
    this.invalidate();
  }

  /** Bounds of all visible bodies, where they are drawn. */
  sceneBounds(ids?: string[]): Box3 {
    const box = new Box3();
    for (const [id, b] of this.bodies) {
      // a motor body is hidden in Run mode while its moving and still parts are drawn instead
      if (!this.store.doc.nodes[id]?.visible || (ids && !ids.includes(id))) continue;
      for (const m of this.explodeView?.meshesOf(id) ?? [b.mesh]) box.expandByObject(m, true);
    }
    return box;
  }

  // ---------------------------------------------------------------- selection

  /** Takes the selection's tint and outlines off for a picture of the design; returns what puts them back. */
  private withoutTint(): () => void {
    const back: Array<() => void> = [];
    for (const b of this.bodies.values()) {
      if (b.isCutter) continue;
      const line = b.edges.material as LineBasicMaterial, m = b.mesh.material as MeshStandardMaterial;
      const color = line.color.clone(), opacity = line.opacity, glow = m.emissiveIntensity;
      line.color.copy(COLORS.ink);
      line.opacity = 0.85;
      if (!this.simMode) m.emissiveIntensity = 0;
      back.push(() => { line.color.copy(color); line.opacity = opacity; m.emissiveIntensity = glow; });
      if (b.dress?.group.visible) { const seen = b.edges.visible; b.edges.visible = false; back.push(() => { b.edges.visible = seen; }); }
    }
    // pictures show the design as drawn, its wires too
    if (this.leads.any) this.leads.hang((id) => (this.store.doc.nodes[id]?.visible ? this.bodies.get(id)?.group.matrixWorld ?? null : null));
    if (this.ghost) { const g = this.ghost, was = g.visible; g.visible = false; back.push(() => { g.visible = was; }); }
    return () => back.forEach((f) => f());
  }

  refreshSelection() {
    const doc = this.store.doc;
    const sel = this.store.selection;
    for (const [id, b] of this.bodies) {
      const selected = sel.includes(id);
      const mat = b.edges.material as LineBasicMaterial;
      mat.color.copy(b.isCutter ? COLORS.cut : selected ? COLORS.dykem : this.hovered === id ? COLORS.dykemSoft : COLORS.ink);
      mat.opacity = selected || this.hovered === id ? 1 : 0.85;
      if (b.dress?.group.visible) b.edges.visible = selected || this.hovered === id;
      if (!b.isCutter) {
        const m = b.mesh.material as MeshStandardMaterial;
        m.emissive.copy(selected ? COLORS.dykem : COLORS.ink);
        m.emissiveIntensity = selected ? 0.16 : 0;
      } else {
        this.cutterMat.opacity = 0.28;
      }
    }
    // ghost for a selected nested node
    if (this.ghost) {
      this.scene.remove(this.ghost);
      this.ghost.traverse((o) => { if ((o as Mesh).material) ((o as Mesh).material as Material).dispose(); });
      this.ghost.userData.dispose?.();
      this.ghost = null;
    }
    const single = sel.length === 1 ? doc.nodes[sel[0]] : null;
    if (single && single.parent) {
      const solid = this.engine.localSolid(doc, single.id);
      if (solid) {
        const parent = getNode(doc, single.parent);
        const isTool = parent.kind === 'combine' && parent.op === 'subtract' && parent.children[0] !== single.id;
        const color = isTool ? COLORS.cut : COLORS.dykem;
        const geometry = toBufferGeometry(solid);
        const g = new Group();
        const mesh = new Mesh(geometry, new MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthWrite: false }));
        const edges = new LineSegments(new EdgesGeometry(geometry, 24), new LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false }));
        edges.renderOrder = 5;
        g.add(mesh, edges);
        g.matrixAutoUpdate = false;
        g.matrix.copy(worldMatrix(doc, single.id));
        g.matrixWorldNeedsUpdate = true;
        g.userData.dispose = () => { geometry.dispose(); edges.geometry.dispose(); };
        this.ghost = g;
        this.scene.add(g);
      }
    }
    this.applySimLook();
    this.attachGizmo();
    this.updateDimensions();
    this.invalidate();
  }

  private attachGizmo() {
    const doc = this.store.doc;
    const sel = this.store.selection;
    const id = sel.length === 1 && doc.nodes[sel[0]] ? sel[0] : null;
    if (!id || !this.gizmoMode || this.measuring || this.pushPull || this.simMode || this.runMode || this.physicsMode || this.mountPick || this.routePick || this.tool || this.explodeView?.active) {
      this.gizmo.detach();
      this.gizmoTarget = null;
      return;
    }
    const t = worldTransform(doc, id);
    this.gizmoProxy.position.set(...t.position);
    this.gizmoProxy.rotation.set(t.rotation[0] * MathUtils.DEG2RAD, t.rotation[1] * MathUtils.DEG2RAD, t.rotation[2] * MathUtils.DEG2RAD, 'XYZ');
    this.gizmoProxy.updateMatrixWorld(true);
    this.gizmoTarget = id;
    this.gizmo.setMode(this.gizmoMode);
    this.gizmo.setSpace(this.gizmoMode === 'rotate' ? 'local' : 'world');
    this.gizmo.attach(this.gizmoProxy);
  }

  private previewGizmo() {
    const id = this.gizmoTarget;
    if (!id) return;
    this.gizmoProxy.updateMatrixWorld(true);
    const n = this.store.doc.nodes[id];
    if (!n) return;
    if (!n.parent) {
      const b = this.bodies.get(id);
      if (b) {
        b.group.position.copy(this.gizmoProxy.position);
        b.group.quaternion.copy(this.gizmoProxy.quaternion);
        b.group.updateMatrixWorld(true);
      }
    } else if (this.ghost) {
      this.ghost.matrix.copy(this.gizmoProxy.matrixWorld);
      this.ghost.matrixWorldNeedsUpdate = true;
    }
    this.updateDimensions();
    this.invalidate();
  }

  private commitGizmo() {
    const id = this.gizmoTarget;
    if (!id) return;
    if (this.gizmoProxy.matrixWorld.equals(this.gizmoStart)) return;
    const p = this.gizmoProxy.position;
    const e = new Euler().setFromQuaternion(this.gizmoProxy.quaternion, 'XYZ');
    const r = (v: number) => Number(v.toFixed(4));
    const position: Vec3 = [r(p.x), r(p.y), r(p.z)];
    const rotation: Vec3 = [r(e.x * MathUtils.RAD2DEG), r(e.y * MathUtils.RAD2DEG), r(e.z * MathUtils.RAD2DEG)];
    this.store.apply(this.gizmoMode === 'rotate' ? 'Rotate' : 'Move', (d) => setWorldTransform(d, id, position, rotation));
    this.onMoved?.(id);
  }

  setGizmoMode(mode: GizmoMode) {
    if (mode) this.endExplode();
    this.gizmoMode = mode;
    this.attachGizmo();
    this.invalidate();
  }

  applySnap() {
    this.gizmo.setTranslationSnap(this.snap.move > 0 ? this.snap.move : null);
    this.gizmo.setRotationSnap(this.snap.angle > 0 ? this.snap.angle * MathUtils.DEG2RAD : null);
  }

  // ---------------------------------------------------------------- dimensions

  private clearGroup(g: Group) {
    for (const c of [...g.children]) {
      g.remove(c);
      if (c instanceof CSS2DObject) c.element.remove();
      const anyC = c as any;
      anyC.geometry?.dispose?.();
      anyC.material?.dispose?.();
    }
  }

  private updateDimensions() {
    this.clearGroup(this.dims);
    const sel = this.store.selection;
    if (sel.length !== 1 || this.measuring || this.ppDrag || this.simMode || this.runMode || this.physicsMode || this.explodeView?.active) return;
    let box = new Box3();
    const b = this.bodies.get(sel[0]);
    if (b && b.group.visible) box.expandByObject(b.mesh, true);
    else if (this.ghost) box = new Box3().expandByObject(this.ghost.children[0], true);
    if (box.isEmpty()) return;
    const size = box.getSize(new Vector3());
    const off = Math.max(size.x, size.y, size.z) * 0.12 + 4;
    const ext = off * 0.35;
    const arrow = MathUtils.clamp(Math.max(size.x, size.y, size.z) * 0.035, 0.8, 4);
    const pts: number[] = [];
    const line = (a: Vector3, c: Vector3) => pts.push(a.x, a.y, a.z, c.x, c.y, c.z);
    const dim = (a: Vector3, c: Vector3, perp: Vector3, extFrom: [Vector3, Vector3], value: number) => {
      // extension lines
      line(extFrom[0], a.clone().addScaledVector(perp, ext));
      line(extFrom[1], c.clone().addScaledVector(perp, ext));
      // dimension line + arrowheads
      line(a, c);
      const d = c.clone().sub(a).normalize();
      for (const [p, s] of [[a, 1], [c, -1]] as [Vector3, number][]) {
        line(p, p.clone().addScaledVector(d, arrow * s).addScaledVector(perp, arrow * 0.32));
        line(p, p.clone().addScaledVector(d, arrow * s).addScaledVector(perp, -arrow * 0.32));
      }
      const el = document.createElement('div');
      el.className = 'dim-label';
      el.textContent = fmt(value, 2);
      const label = new CSS2DObject(el);
      label.position.copy(a).add(c).multiplyScalar(0.5);
      this.dims.add(label);
    };
    const { min, max } = box;
    const negY = new Vector3(0, -1, 0), posX = new Vector3(1, 0, 0);
    // X along the front bottom edge
    dim(new Vector3(min.x, min.y - off, min.z), new Vector3(max.x, min.y - off, min.z), negY,
      [new Vector3(min.x, min.y, min.z), new Vector3(max.x, min.y, min.z)], size.x);
    // Y along the right bottom edge
    dim(new Vector3(max.x + off, min.y, min.z), new Vector3(max.x + off, max.y, min.z), posX,
      [new Vector3(max.x, min.y, min.z), new Vector3(max.x, max.y, min.z)], size.y);
    // Z up the front right corner
    const diag = new Vector3(1, -1, 0).normalize();
    dim(new Vector3(max.x, min.y, min.z).addScaledVector(diag, off), new Vector3(max.x, min.y, max.z).addScaledVector(diag, off), diag,
      [new Vector3(max.x, min.y, min.z), new Vector3(max.x, min.y, max.z)], size.z);
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pts, 3));
    const lines = new LineSegments(g, new LineBasicMaterial({ color: COLORS.dykem, transparent: true, opacity: 0.9, depthTest: false }));
    lines.renderOrder = 10;
    this.dims.add(lines);
  }

  // ---------------------------------------------------------------- measure

  setMeasuring(on: boolean) {
    if (on) { this.endExplode(); this.endTool(); }
    if (on && this.pushPull) this.setPushPull(false);
    this.measuring = on;
    this.measurePts = [];
    this.clearGroup(this.measureGroup);
    this.onMeasure?.(on ? 'Click a point on a part' : null);
    this.renderer.domElement.style.cursor = on ? 'crosshair' : '';
    this.attachGizmo();
    this.updateDimensions();
    this.invalidate();
  }

  private pickPoint(e: PointerEvent): Vector3 | null {
    const hit = this.raycast(e)[0];
    if (!hit) return null;
    const p = hit.point.clone();
    // snap to the nearest corner of the hit triangle when the pointer is close to it
    const mesh = hit.object as Mesh;
    const pos = (mesh.geometry as BufferGeometry).getAttribute('position');
    if (hit.face) {
      let best: Vector3 | null = null;
      let bestD = 9; // px
      for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
        const v = new Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const d = this.toScreen(v).distanceTo(new Vector2(e.offsetX, e.offsetY));
        if (d < bestD) { bestD = d; best = v; }
      }
      if (best) return best;
    }
    return p;
  }

  private onMeasureClick(e: PointerEvent) {
    const p = this.pickPoint(e);
    if (!p) return;
    if (this.measurePts.length >= 2) {
      this.measurePts = [];
      this.clearGroup(this.measureGroup);
    }
    this.measurePts.push(p);
    const size = this.worldPerPixel(p) * 5;
    const dot = new Mesh(new SphereGeometry(1, 16, 12), new MeshBasicMaterial({ color: COLORS.dykem, depthTest: false }));
    dot.scale.setScalar(size);
    dot.position.copy(p);
    dot.renderOrder = 12;
    this.measureGroup.add(dot);
    if (this.measurePts.length === 2) {
      const [a, b] = this.measurePts;
      const g = new BufferGeometry().setFromPoints([a, b]);
      const l = new LineSegments(g, new LineBasicMaterial({ color: COLORS.dykem, depthTest: false }));
      l.renderOrder = 11;
      this.measureGroup.add(l);
      const d = b.clone().sub(a);
      const el = document.createElement('div');
      el.className = 'dim-label measure';
      el.textContent = `${fmt(d.length(), 3)} mm`;
      const label = new CSS2DObject(el);
      label.position.copy(a).add(b).multiplyScalar(0.5);
      this.measureGroup.add(label);
      this.onMeasure?.(`Distance ${fmt(d.length(), 3)} mm   ΔX ${fmt(Math.abs(d.x), 3)}   ΔY ${fmt(Math.abs(d.y), 3)}   ΔZ ${fmt(Math.abs(d.z), 3)}`);
    } else {
      this.onMeasure?.(`Point at (${fmt(p.x)}, ${fmt(p.y)}, ${fmt(p.z)}). Click a second point.`);
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- interference highlight

  showHighlights(solids: { geometry: BufferGeometry }[]) {
    this.clearGroup(this.highlightGroup);
    for (const s of solids) {
      const m = new Mesh(s.geometry, new MeshBasicMaterial({ color: COLORS.cut, transparent: true, opacity: 0.65, depthTest: false }));
      m.renderOrder = 8;
      this.highlightGroup.add(m);
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- picking

  private ndc(e: { offsetX: number; offsetY: number }): Vector2 {
    const r = this.renderer.domElement;
    return new Vector2((e.offsetX / r.clientWidth) * 2 - 1, -(e.offsetY / r.clientHeight) * 2 + 1);
  }

  private raycast(e: { offsetX: number; offsetY: number }) {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const meshes = [...this.bodies.entries()]
      .filter(([id, b]) => b.group.visible && (!this.facePick || id === this.simBody))
      .flatMap(([id, b]) => (this.result?.id === id ? [this.result.mesh] : this.explodeView?.meshesOf(id) ?? [b.mesh]));
    if (this.runView?.active) meshes.push(...this.runView.pickMeshes());
    if (this.physicsView?.active) meshes.push(...this.physicsView.pickMeshes());
    return this.raycaster.intersectObjects(meshes, false);
  }

  private onPointerUp(e: PointerEvent) {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down) return;
    const dragged = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
    if (e.button === 2) {
      // a right-click without a drag (a right-drag pans)
      if (!dragged && this.onContextClick) {
        const hit = this.raycast(e)[0];
        this.onContextClick(e, hit ? (hit.object.userData.id as string) : null);
      }
      return;
    }
    if (e.button !== 0 || dragged) return;
    if (this.onClickPick?.(e)) return;
    if ((this.gizmo as any).dragging || (this.gizmo as any).axis) return;
    if (this.tool) {
      this.tool.click(e, this.toolHit(e));
      return;
    }
    if (this.mountPick) {
      const t = this.mountTargetAt(e);
      if (t) this.mountPick.onPick(t.target);
      return;
    }
    if (this.routePick) {
      const hit = this.raycast(e).find((x) => {
        const id = x.object.userData.id as string | undefined;
        return id && this.bodies.has(id) && !this.bodies.get(id)!.isCutter;
      });
      if (hit?.face) {
        const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
        const r = (x: number) => Number(x.toFixed(3));
        this.routePick.onPick({ body: hit.object.userData.id as string, point: [r(hit.point.x), r(hit.point.y), r(hit.point.z)], normal: [r(n.x), r(n.y), r(n.z)] });
      }
      return;
    }
    if (this.measuring) return this.onMeasureClick(e);
    if (this.facePick) {
      const face = this.faceUnder(e);
      if (face && this.simBody) this.onFacePick?.(this.facePick, face);
      return;
    }
    const hit = this.raycast(e)[0];
    const id = hit ? (hit.object.userData.id as string) : null;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (id) this.store.toggleSelect(id);
    } else {
      this.store.select(id ? [id] : []);
    }
  }

  private lastMove = 0;
  private onPointerMove(e: PointerEvent) {
    if (this.pointerDown || (this.gizmo as any).dragging) return;
    const now = performance.now();
    if (now - this.lastMove < 40) return;
    this.lastMove = now;
    if (this.tool) {
      this.tool.move(e, this.toolHit(e));
      return;
    }
    if (this.facePick) {
      this.showHoverFace(this.faceUnder(e));
      return;
    }
    if (this.mountPick) {
      this.mountPick.last = { offsetX: e.offsetX, offsetY: e.offsetY };
      this.updateMountGhost();
      return;
    }
    if (this.pushPull) {
      const under = this.pushPullTarget(e);
      this.showPushPullFace(under);
      this.renderer.domElement.style.cursor = under && (under.face || under.round) ? 'grab' : '';
      return;
    }
    const hit = this.raycast(e)[0];
    this.setHover(hit ? (hit.object.userData.id as string) : null);
  }

  /** Lights up a body's outline, as when the pointer is over it; for tools that pick whole bodies. */
  hoverBody(id: string | null) {
    this.setHover(id);
    this.renderer.domElement.style.cursor = this.tool ? (id ? 'pointer' : 'default') : this.renderer.domElement.style.cursor;
  }

  private setHover(id: string | null) {
    if (this.hovered === id) return;
    this.hovered = id;
    if (!this.measuring && !this.pushPull) this.renderer.domElement.style.cursor = id ? 'pointer' : '';
    this.onHover?.(id);
    for (const [bid, b] of this.bodies) {
      if (b.isCutter || this.store.selection.includes(bid)) continue;
      const mat = b.edges.material as LineBasicMaterial;
      mat.color.copy(bid === id ? COLORS.dykemSoft : COLORS.ink);
      if (b.dress?.group.visible) b.edges.visible = bid === id;
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- push/pull

  pushPull = false;
  private ppGroup = new Group();
  private ppFace: { id: string; key: PlanarFace | string; mesh: Mesh } | null = null;
  private ppDrag: {
    pp: PushPull; label: string; start: Doc; pointerId: number;
    origin: Vector3; normal: Vector3; t0: number | null; y0: number;
    x: number; y: number; fine: boolean; applied: number; frame: number;
  } | null = null;

  /** Push/pull mode: drag a flat face to resize the part it belongs to, or extrude it. */
  setPushPull(on: boolean) {
    if (on) { this.endExplode(); this.endTool(); }
    if (on && this.measuring) this.setMeasuring(false);
    this.cancelPushPull();
    this.pushPull = on;
    this.showPushPullFace(null);
    this.renderer.domElement.style.cursor = '';
    this.onMeasure?.(on ? PUSH_PULL_HINT : null);
    this.attachGizmo();
    this.updateDimensions();
    this.invalidate();
  }

  /** Stops a push/pull drag and puts the design back. Returns false when no drag was under way. */
  cancelPushPull(): boolean {
    const d = this.ppDrag;
    if (!d) return false;
    this.ppDrag = null;
    if (d.frame) cancelAnimationFrame(d.frame);
    if (this.renderer.domElement.hasPointerCapture(d.pointerId)) this.renderer.domElement.releasePointerCapture(d.pointerId);
    this.controls.enabled = true;
    this.clearGroup(this.ppGroup);
    this.store.cancelBatch();
    this.onMeasure?.(PUSH_PULL_HINT);
    this.updateDimensions();
    this.invalidate();
    return true;
  }

  /**
   * The face under the pointer, in its top-level body: a flat face, or a round face of
   * a simple part (a hole wall, a cylinder side) as a ready-made resize. Both are null
   * over a curved face that cannot be pushed or pulled.
   */
  private pushPullTarget(e: { offsetX: number; offsetY: number }): PushPullTarget | null {
    const hit = this.raycast(e)[0];
    if (!hit || !hit.face) return null;
    const id = hit.object.userData.id as string;
    const b = this.bodies.get(id);
    if (!b) return null;
    const local = hit.point.clone().applyMatrix4(b.group.matrixWorld.clone().invert());
    const face = faceAt(this.facesOf(id), local, hit.face.normal) ?? null;
    if (face) return { id, face, round: null, point: hit.point.clone() };
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    const round = findRound(this.store.doc, this.engine, id, hit.point, normal);
    return { id, face: null, round, point: hit.point.clone() };
  }

  private showPushPullFace(t: PushPullTarget | null) {
    const key = t?.face ?? t?.round?.round?.key ?? null;
    if (this.ppFace && t && key && this.ppFace.id === t.id && this.ppFace.key === key) return;
    if (this.ppFace) {
      this.ppFace.mesh.removeFromParent();
      this.ppFace.mesh.geometry.dispose();
      (this.ppFace.mesh.material as Material).dispose();
      this.ppFace = null;
    }
    const b = t ? this.bodies.get(t.id) : null;
    if (t && b && key) {
      const mesh = t.face
        ? this.faceMesh(t.face, COLORS.dykem, 0.32)
        : this.trisMesh(t.round!.round!.tris, COLORS.dykem, 0.32, true);
      b.group.add(mesh);
      this.ppFace = { id: t.id, key, mesh };
    }
    this.invalidate();
  }

  /** Where the pointer's ray passes closest to the line through `origin` along `normal`, as a distance along it. */
  axisParam(e: { offsetX: number; offsetY: number }, origin: Vector3, normal: Vector3): number | null {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const { origin: c, direction: dir } = this.raycaster.ray;
    const b = normal.dot(dir);
    const denom = 1 - b * b;
    if (denom < 0.02) return null; // looking straight down the line
    const w = origin.clone().sub(c);
    return (b * dir.dot(w) - normal.dot(w)) / denom;
  }

  private onPushPullDown(e: PointerEvent) {
    if (!this.pushPull || this.simMode || this.ppDrag || e.button !== 0 || e.target !== this.renderer.domElement) return;
    const t = this.pushPullTarget(e);
    if (!t) return; // empty space: orbit as usual
    e.stopPropagation();
    e.preventDefault();
    if (this.store.inBatch) {
      this.onMeasure?.('Wait for the assistant to finish its reply before changing the design.');
      return;
    }
    const doc = this.store.doc;
    const pp = t.face ? findPushPull(doc, this.engine, t.id, t.face, t.point, { extrude: e.altKey || e.ctrlKey || e.metaKey }) : t.round;
    if (!pp) {
      this.onMeasure?.(t.face
        ? 'That face cannot be pushed or pulled. Try another face.'
        : 'Only the round walls of holes, cylinders, tubes, cones, balls, gear bores and slot ends can be pushed or pulled. This curved face is not one of those.');
      return;
    }
    const b = this.bodies.get(t.id)!;
    const normal = pp.kind === 'resize' && pp.axis
      ? new Vector3(...pp.axis).normalize()
      : t.face!.normal.clone().transformDirection(b.group.matrixWorld);
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.renderer.domElement.style.cursor = 'grabbing';
    const label = pp.kind === 'resize' ? `Resize ${pp.partName}` : 'Extrude face';
    this.store.beginBatch(label);
    this.ppDrag = {
      pp, label, start: doc, pointerId: e.pointerId, origin: t.point, normal,
      t0: this.axisParam(e, t.point, normal), y0: e.offsetY,
      x: e.offsetX, y: e.offsetY, fine: e.shiftKey, applied: 0, frame: 0,
    };
    this.showPushPullFace(null);
    this.drawPushPull();
  }

  private onPushPullMove(e: PointerEvent) {
    const d = this.ppDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    e.stopPropagation();
    d.x = e.offsetX;
    d.y = e.offsetY;
    d.fine = e.shiftKey;
    if (!d.frame) d.frame = requestAnimationFrame(() => { d.frame = 0; this.stepPushPull(); });
  }

  private onPushPullUp(e: PointerEvent) {
    const d = this.ppDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    e.stopPropagation();
    if (d.frame) cancelAnimationFrame(d.frame);
    d.x = e.offsetX;
    d.y = e.offsetY;
    this.stepPushPull();
    if (d.applied === 0) { this.cancelPushPull(); return; }
    this.ppDrag = null;
    if (this.renderer.domElement.hasPointerCapture(d.pointerId)) this.renderer.domElement.releasePointerCapture(d.pointerId);
    this.controls.enabled = true;
    this.renderer.domElement.style.cursor = '';
    this.clearGroup(this.ppGroup);
    this.store.endBatch();
    const doc = this.store.doc;
    if (doc.nodes[d.pp.bodyId]) this.store.select([topLevelOf(doc, d.pp.bodyId)]);
    this.onMeasure?.(`${pushPullLabel(d.pp, d.applied, true)}. Ctrl+Z undoes it. Press Esc to stop push/pull.`);
    this.updateDimensions();
    this.invalidate();
  }

  /** Distance the face has been dragged, snapped. */
  private pushPullDistance(d: NonNullable<typeof this.ppDrag>): number | null {
    let raw: number | null;
    if (d.t0 !== null) {
      const t = this.axisParam({ offsetX: d.x, offsetY: d.y }, d.origin, d.normal);
      raw = t === null ? null : t - d.t0;
    } else {
      // looking straight along the face's normal: dragging up pulls the face toward the camera
      const toCam = this.camera.position.clone().sub(d.origin).dot(d.normal) >= 0 ? 1 : -1;
      raw = (d.y0 - d.y) * this.worldPerPixel(d.origin) * toCam;
    }
    if (raw === null || !Number.isFinite(raw)) return null;
    const step = d.fine || !(this.snap.move > 0) ? 0.1 : this.snap.move;
    return snapPushPull(d.pp, raw, step);
  }

  private stepPushPull() {
    const d = this.ppDrag;
    if (!d) return;
    const dist = this.pushPullDistance(d);
    if (dist === null || dist === d.applied) return;
    try {
      this.store.apply(d.label, (doc) => {
        resetDoc(doc, d.start);
        if (dist !== 0) applyPushPull(doc, d.pp, dist);
      });
      d.applied = dist;
    } catch {
      // a size the shape cannot take (a slot narrower than it is long, a hole shallower than its counterbore): keep the last one
    }
    this.onMeasure?.(pushPullLabel(d.pp, d.applied));
    this.drawPushPull();
  }

  /** A line from where the face started to where it is now, with the size. */
  private drawPushPull() {
    const d = this.ppDrag;
    this.clearGroup(this.ppGroup);
    if (!d) return;
    const end = d.origin.clone().addScaledVector(d.normal, d.applied);
    const tick = this.worldPerPixel(d.origin) * 4;
    const pts = [d.origin, end];
    if (d.applied !== 0) {
      const side = new Vector3().crossVectors(d.normal, this.camera.up).normalize();
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      pts.push(end.clone().addScaledVector(side, -tick), end.clone().addScaledVector(side, tick));
    }
    const line = new LineSegments(new BufferGeometry().setFromPoints(pts), new LineBasicMaterial({ color: COLORS.dykem, depthTest: false }));
    line.renderOrder = 11;
    const el = document.createElement('div');
    el.className = 'dim-label measure';
    el.textContent = pushPullLabel(d.pp, d.applied);
    const label = new CSS2DObject(el);
    label.position.copy(end).addScaledVector(d.normal, tick * 5);
    this.ppGroup.add(line, label);
    this.invalidate();
  }

  // ---------------------------------------------------------------- building tools

  /** The building tool in use (round edges, drill, draw, connect), which gets every click and move. */
  tool: PickTool | null = null;
  /** Where a tool draws its highlights and previews; cleared when the tool ends. */
  readonly toolLayer = new Group();

  private toolDrag: { id: number; x: number; y: number; moved: boolean } | null = null;

  private onToolDown(e: PointerEvent) {
    if (!this.tool?.down || this.toolDrag || e.button !== 0 || e.target !== this.renderer.domElement) return;
    // a size being typed in the bar counts before the press does
    const typing = document.activeElement;
    if (typing instanceof HTMLInputElement) typing.blur();
    if (!this.tool.down(e)) return;
    e.stopPropagation();
    e.preventDefault();
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.toolDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  }

  private onToolDrag(e: PointerEvent) {
    const d = this.toolDrag;
    if (!d || e.pointerId !== d.id) return;
    e.stopPropagation();
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 4) return;
    d.moved = true;
    this.tool?.drag?.(e);
  }

  private onToolUp(e: PointerEvent) {
    const d = this.toolDrag;
    if (!d || e.pointerId !== d.id) return;
    e.stopPropagation();
    this.endToolDrag();
    this.tool?.up?.(e, d.moved);
  }

  private endToolDrag() {
    const d = this.toolDrag;
    if (!d) return;
    this.toolDrag = null;
    this.controls.enabled = true;
    if (this.renderer.domElement.hasPointerCapture(d.id)) this.renderer.domElement.releasePointerCapture(d.id);
  }

  setTool(tool: PickTool | null) {
    if (this.tool === tool) return;
    this.endToolDrag();
    this.tool = null;
    this.clearGroup(this.toolLayer);
    if (tool) {
      this.endExplode();
      if (this.pushPull) this.setPushPull(false);
      if (this.measuring) this.setMeasuring(false);
      this.setHover(null);
    }
    this.tool = tool;
    this.renderer.domElement.style.cursor = tool?.cursor ?? '';
    this.attachGizmo();
    this.updateDimensions();
    this.invalidate();
  }

  /** Ends the tool because something else started. */
  endTool() {
    const t = this.tool;
    if (!t) return;
    this.setTool(null);
    t.ended?.();
  }

  setCursor(c: string) {
    this.renderer.domElement.style.cursor = c;
  }

  clearToolLayer() {
    this.clearGroup(this.toolLayer);
    this.invalidate();
  }

  /** What is under the pointer for a building tool: the body, the point and the face there. */
  toolHit(e: { offsetX: number; offsetY: number }): ToolHit | null {
    const t = this.tool;
    const hit = this.raycast(e).find((x) => {
      const id = x.object.userData.id as string | undefined;
      return id && this.bodies.has(id) && !this.bodies.get(id)!.isCutter && (!t?.accepts || t.accepts(id));
    });
    if (!hit?.face) return null;
    const id = hit.object.userData.id as string;
    const b = this.bodies.get(id)!;
    const matrix = b.group.matrixWorld.clone();
    const inv = matrix.clone().invert();
    const local = hit.point.clone().applyMatrix4(inv);
    const localNormal = hit.face.normal.clone().normalize();
    const face = faceAt(this.facesOf(id), local, localNormal) ?? null;
    const normal = (face ? face.normal : localNormal).clone().transformDirection(matrix).normalize();
    return { id, point: hit.point.clone(), normal, local, localNormal: face ? face.normal.clone() : localNormal, face, matrix };
  }

  /** Where the pointer's ray meets a plane, or null when it runs along it or points away. */
  rayOnPlane(e: { offsetX: number; offsetY: number }, origin: Vector3, normal: Vector3): Vector3 | null {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const { origin: o, direction: d } = this.raycaster.ray;
    const den = d.dot(normal);
    if (Math.abs(den) < 1e-6) return null;
    const t = origin.clone().sub(o).dot(normal) / den;
    return t > 0 || this.camera instanceof OrthographicCamera ? o.clone().addScaledVector(d, t) : null;
  }

  /** How thick a body is under a point on its surface, going straight in against the normal (world space). */
  thicknessAt(id: string, point: Vector3, normal: Vector3): number | null {
    const b = this.bodies.get(id);
    if (!b) return null;
    const mat = b.mesh.material as Material;
    const side = mat.side;
    mat.side = DoubleSide;
    try {
      const dir = normal.clone().normalize().negate();
      const rc = new Raycaster(point.clone().addScaledVector(dir, -0.02), dir);
      for (const x of rc.intersectObject(b.mesh, false)) {
        if (x.distance < 0.1 || !x.face) continue;
        const fn = x.face.normal.clone().transformDirection(b.mesh.matrixWorld);
        if (fn.dot(dir) > 0.05) return x.distance - 0.02;
      }
      return null;
    } finally {
      mat.side = side;
    }
  }

  /** A body's world matrix as drawn. */
  bodyMatrix(id: string): Matrix4 | null {
    const b = this.bodies.get(id);
    return b ? b.group.matrixWorld.clone() : null;
  }

  // ---------------------------------------------------------------- route picking

  private routePick: { onPick: (p: RoutePoint) => void; marker: Mesh | null } | null = null;

  get routing(): boolean {
    return !!this.routePick;
  }

  /** Picking the two ends of a cable: each click on a body calls `onPick`. Pass null to stop. */
  setRoutePick(onPick: ((p: RoutePoint) => void) | null) {
    this.setRouteMarker(null);
    this.routePick = null;
    if (onPick) {
      this.endExplode();
      if (this.pushPull) this.setPushPull(false);
      if (this.measuring) this.setMeasuring(false);
      this.routePick = { onPick, marker: null };
    }
    this.renderer.domElement.style.cursor = onPick ? 'crosshair' : '';
    this.attachGizmo();
    this.invalidate();
  }

  /** Marks where the cable starts while the other end is picked. */
  setRouteMarker(p: Vec3 | null) {
    const rp = this.routePick;
    if (rp?.marker) {
      rp.marker.removeFromParent();
      rp.marker.geometry.dispose();
      (rp.marker.material as Material).dispose();
      rp.marker = null;
    }
    if (rp && p) {
      const size = Math.max(1, 6 * this.worldPerPixel(new Vector3(...p)));
      const dot = new Mesh(new SphereGeometry(size, 16, 12), new MeshBasicMaterial({ color: COLORS.dykem, depthTest: false, transparent: true, opacity: 0.9 }));
      dot.position.set(...p);
      dot.renderOrder = 5;
      this.scene.add(dot);
      rp.marker = dot;
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- mount placing

  private mountPick: {
    spec: MountSpec;
    ghost: Group;
    spin: number;
    flip: boolean;
    exclude: string[];
    onPick: (t: MountTarget) => void;
    last: { offsetX: number; offsetY: number } | null;
    face: { id: string; mesh: Mesh } | null;
  } | null = null;

  get mounting(): boolean {
    return !!this.mountPick;
  }

  /**
   * Placing mode for Mount: a see-through copy of the component follows the
   * pointer over flat faces, and a click calls `onPick`. `geometry` is the
   * component in its own frame. Pass null to stop.
   */
  setMountPick(opts: { spec: MountSpec; geometry: BufferGeometry; exclude: string[]; onPick: (t: MountTarget) => void } | null) {
    if (opts) this.endExplode();
    const old = this.mountPick;
    if (old) {
      old.ghost.removeFromParent();
      old.ghost.traverse((o) => {
        if (o instanceof Mesh || o instanceof LineSegments) {
          o.geometry.dispose();
          (o.material as Material).dispose();
        }
      });
      this.clearMountFace();
      this.mountPick = null;
    }
    this.renderer.domElement.style.cursor = '';
    if (opts) {
      if (this.pushPull) this.setPushPull(false);
      if (this.measuring) this.setMeasuring(false);
      const mesh = new Mesh(opts.geometry, new MeshStandardMaterial({
        color: COLORS.dykem, transparent: true, opacity: 0.5, depthWrite: false, roughness: 0.6,
      }));
      const edges = new LineSegments(new EdgesGeometry(opts.geometry, 30), new LineBasicMaterial({ color: COLORS.dykem, transparent: true, opacity: 0.9 }));
      mesh.renderOrder = edges.renderOrder = 4;
      const ghost = new Group();
      ghost.add(mesh, edges);
      ghost.matrixAutoUpdate = false;
      ghost.visible = false;
      this.scene.add(ghost);
      this.mountPick = { ...opts, ghost, spin: 0, flip: false, last: null, face: null };
      this.renderer.domElement.style.cursor = 'crosshair';
    }
    this.attachGizmo();
    this.invalidate();
  }

  /** Turns the component a quarter turn about the face's normal while placing. */
  mountTurn() {
    if (!this.mountPick) return;
    this.mountPick.spin = (this.mountPick.spin + 90) % 360;
    this.updateMountGhost();
  }

  /** Puts the component on the far side of the plate while placing. */
  mountFlip() {
    if (!this.mountPick) return;
    this.mountPick.flip = !this.mountPick.flip;
    this.updateMountGhost();
  }

  private clearMountFace() {
    const f = this.mountPick?.face;
    if (!f) return;
    f.mesh.removeFromParent();
    f.mesh.geometry.dispose();
    (f.mesh.material as Material).dispose();
    this.mountPick!.face = null;
  }

  /** Where a click would mount the component: the flat face under the pointer, snapped to whole millimetres from its centre. */
  private mountTargetAt(e: { offsetX: number; offsetY: number }): { target: MountTarget; face: PlanarFace; id: string } | null {
    const mp = this.mountPick;
    if (!mp) return null;
    const hit = this.raycast(e).find((x) => {
      const id = x.object.userData.id as string | undefined;
      return id && !mp.exclude.includes(id) && this.bodies.has(id) && !this.bodies.get(id)!.isCutter;
    });
    if (!hit?.face) return null;
    const id = hit.object.userData.id as string;
    const b = this.bodies.get(id)!;
    const local = hit.point.clone().applyMatrix4(b.group.matrixWorld.clone().invert());
    const face = faceAt(this.facesOf(id), local, hit.face.normal);
    if (!face) return null;
    const N = face.normal.clone().transformDirection(b.group.matrixWorld).normalize();
    const c = face.centroid.clone().applyMatrix4(b.group.matrixWorld);
    const ref = Math.abs(N.x) > 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    const u = ref.addScaledVector(N, -ref.dot(N)).normalize();
    const v = new Vector3().crossVectors(N, u);
    const d = hit.point.clone().sub(c);
    const magnet = Math.max(2, 10 * this.worldPerPixel(c));
    const snap = (x: number) => (Math.abs(x) < magnet ? 0 : Math.round(x));
    let p = c.clone().addScaledVector(u, snap(d.dot(u))).addScaledVector(v, snap(d.dot(v)));
    let n = N;
    if (mp.flip) {
      const through = new Raycaster(p.clone().addScaledVector(N, 0.01), N.clone().negate()).intersectObject(b.mesh, false).find((x) => x.distance > 0.06);
      if (!through) return null;
      p = p.addScaledVector(N, -(through.distance - 0.01));
      n = N.clone().negate();
    }
    const r = (x: number) => Number(x.toFixed(3));
    return { target: { body: id, point: [r(p.x), r(p.y), r(p.z)], normal: [r(n.x), r(n.y), r(n.z)], spin: mp.spin }, face, id };
  }

  private updateMountGhost() {
    const mp = this.mountPick;
    if (!mp) return;
    const t = mp.last ? this.mountTargetAt(mp.last) : null;
    if (!t) {
      mp.ghost.visible = false;
      this.clearMountFace();
      this.renderer.domElement.style.cursor = mp.last ? 'not-allowed' : 'crosshair';
      this.invalidate();
      return;
    }
    this.renderer.domElement.style.cursor = 'crosshair';
    mp.ghost.matrix.copy(mountFrame(mp.spec, t.target.point, t.target.normal, t.target.spin));
    mp.ghost.matrixWorldNeedsUpdate = true;
    mp.ghost.visible = true;
    if (mp.face?.id !== t.id || (mp.face.mesh.userData.face !== t.face)) {
      this.clearMountFace();
      const b = this.bodies.get(t.id);
      if (b) {
        const mesh = this.faceMesh(t.face, COLORS.dykem, 0.22);
        mesh.userData.face = t.face;
        b.group.add(mesh);
        mp.face = { id: t.id, mesh };
      }
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- run mode

  runMode = false;
  private runView: RunView | null = null;
  private lastFrame = 0;

  /** Run workspace: motors turn what they drive. Turns off editing tools while it is on. */
  setRunMode(on: boolean) {
    if (on === this.runMode) return;
    if (on) {
      this.endExplode();
      if (this.pushPull) this.setPushPull(false);
      if (this.measuring) this.setMeasuring(false);
    }
    this.runMode = on;
    if (!on) this.runView?.clear();
    this.refreshSelection();
  }

  showRun(mech: Mechanism, state: RunState, rate: number, playing: boolean) {
    if (!this.runView) {
      this.runView = new RunView({
        doc: () => this.store.doc,
        engine: this.engine,
        body: (id) => this.bodies.get(id),
        invalidate: () => this.invalidate(),
      });
      this.scene.add(this.runView.root);
    }
    this.runView.playing = playing;
    this.runView.show(mech, state, rate);
  }

  /** Puts every moving part back to where it starts. */
  restartRun() {
    this.runView?.restart();
  }

  // ---------------------------------------------------------------- physics mode

  physicsMode = false;
  private physicsView: PhysicsView | null = null;
  private grabDrag: { pointerId: number; plane: Plane; /** A part held down instead of dragged. */ pressed?: number } | null = null;
  /** Called after the physics advanced, for readouts. */
  onPhysicsStep?: () => void;

  /** Physics workspace: parts fall, roll, spin and knock into each other. Turns off editing tools while it is on. */
  setPhysicsMode(on: boolean) {
    if (on === this.physicsMode) return;
    if (on) {
      this.endExplode();
      if (this.pushPull) this.setPushPull(false);
      if (this.measuring) this.setMeasuring(false);
    }
    this.physicsMode = on;
    if (!on) { this.physicsView?.clear(); this.scenery.show(null); }
    this.updateGround();
    this.refreshSelection();
  }

  showPhysics(model: PhysicsModel, world: PhysicsWorld, rig: CircuitRig | null = null) {
    if (!this.physicsView) {
      this.physicsView = new PhysicsView({
        doc: () => this.store.doc,
        body: (id) => this.bodies.get(id),
        invalidate: () => this.invalidate(),
      });
      this.physicsView.onStep = () => this.onPhysicsStep?.();
      this.physicsView.onFollow = (by) => {
        // the ground and its shadows go along too
        for (const p of [this.camera.position, this.controls.target, this.sun.position, this.sun.target.position]) p.add(by);
        this.ground.position.add(by.clone().setZ(0));
        if (this.tween) for (const p of [this.tween.from[0], this.tween.from[1], this.tween.to[0], this.tween.to[1]]) p.add(by);
      };
      this.scene.add(this.physicsView.root);
    }
    this.physicsView.show(model, world, rig);
    this.scenery.show(model.env, model.size);
    this.updateGround();
    this.invalidate();
  }

  /** Pauses or plays, and sets slow motion. */
  setPhysicsPlayback(playing: boolean, speed: number) {
    if (!this.physicsView) return;
    this.physicsView.playing = playing;
    this.physicsView.speed = speed;
  }

  /** Whether the view goes along with a machine that drives about. */
  setPhysicsFollow(on: boolean) {
    this.physicsView?.setFollow(on);
    this.invalidate();
  }

  /** The pointer goes down on a part in Simulate, or lets it go: true for one that is pressed, like a pedal, not dragged. */
  onPress?: (body: number, down: boolean) => boolean;

  private onGrabDown(e: PointerEvent) {
    const view = this.physicsView;
    if (!this.physicsMode || !view?.active || !view.world || !view.playing || e.button !== 0 || e.target !== this.renderer.domElement) return;
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const hit = this.raycaster.intersectObjects(view.pickMeshes(), false)[0];
    const body = hit?.object.userData.physBody as number | undefined;
    if (!hit || body === undefined) return;
    if (this.onPress?.(body, true)) {
      e.stopPropagation();
      this.controls.enabled = false;
      this.renderer.domElement.setPointerCapture(e.pointerId);
      this.grabDrag = { pointerId: e.pointerId, plane: new Plane(), pressed: body };
      this.pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() };
      return;
    }
    const g = view.world.grabAt(body, hit.point);
    if (!g) return; // held in place: orbit as usual
    e.stopPropagation();
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.renderer.domElement.style.cursor = 'grabbing';
    const normal = this.camera.getWorldDirection(new Vector3()).negate();
    this.grabDrag = { pointerId: e.pointerId, plane: new Plane().setFromNormalAndCoplanarPoint(normal, hit.point) };
    view.grab = { body, seg: g.seg, local: g.local, target: hit.point.clone() };
    // a click without a drag still selects the part (the canvas sees the pointer up)
    this.pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() };
  }

  private onGrabMove(e: PointerEvent) {
    const d = this.grabDrag;
    const grab = this.physicsView?.grab;
    if (!d || e.pointerId !== d.pointerId || !grab) return;
    e.stopPropagation();
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    this.raycaster.ray.intersectPlane(d.plane, grab.target);
  }

  private onGrabUp(e: PointerEvent) {
    const d = this.grabDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.grabDrag = null;
    if (d.pressed !== undefined) this.onPress?.(d.pressed, false);
    if (this.physicsView) this.physicsView.grab = null;
    if (this.renderer.domElement.hasPointerCapture(d.pointerId)) this.renderer.domElement.releasePointerCapture(d.pointerId);
    this.controls.enabled = true;
    this.renderer.domElement.style.cursor = '';
  }

  // ---------------------------------------------------------------- simulation

  private simMode = false;
  private simBody: string | null = null;
  private simGroup = new Group();
  private hoverFace: Mesh | null = null;
  private faceCache = new Map<string, PlanarFace[]>();
  private result: { id: string; mesh: Mesh; source: SimResult; scale: number } | null = null;
  facePick: 'fixed' | 'load' | null = null;
  onFacePick?: (kind: 'fixed' | 'load', face: PlanarFace) => void;
  /** After a body is dropped with the move or rotate handles. */
  onMoved?: (id: string) => void;

  /** Flat faces of a top-level body in its local frame, cached by geometry. */
  facesOf(id: string): PlanarFace[] {
    const b = this.bodies.get(id);
    const solid = this.engine.localSolid(this.store.doc, id);
    if (!b || !solid) return [];
    let faces = this.faceCache.get(b.key);
    if (!faces) {
      faces = planarFaces(solid);
      if (this.faceCache.size > 8) this.faceCache.clear();
      this.faceCache.set(b.key, faces);
    }
    return faces;
  }

  /** Simulation workspace: hides dimensions and the move gizmo and fades other bodies. */
  setSimMode(on: boolean, body: string | null) {
    if (on) this.endExplode();
    if (on && this.pushPull) this.setPushPull(false);
    this.simMode = on;
    this.simBody = on ? body : null;
    if (!on) this.setFacePick(null);
    if (!this.simGroup.parent) this.scene.add(this.simGroup);
    this.refreshSelection();
  }

  setFacePick(kind: 'fixed' | 'load' | null) {
    this.facePick = kind;
    this.showHoverFace(null);
    this.renderer.domElement.style.cursor = kind ? 'crosshair' : '';
    this.invalidate();
  }

  private applySimLook() {
    for (const [id, b] of this.bodies) {
      if (b.isCutter) continue;
      this.styleBody(id, b);
      if (this.simMode) (b.mesh.material as MeshStandardMaterial).emissiveIntensity = 0;
    }
  }

  private faceUnder(e: { offsetX: number; offsetY: number }): PlanarFace | null {
    if (!this.simBody) return null;
    const hit = this.raycast(e)[0];
    const b = this.bodies.get(this.simBody);
    if (!hit || !hit.face || !b) return null;
    const inv = b.group.matrixWorld.clone().invert();
    const local = hit.point.clone().applyMatrix4(inv);
    return faceAt(this.facesOf(this.simBody), local, hit.face.normal) ?? null;
  }

  faceMesh(face: PlanarFace, color: Color, opacity: number): Mesh {
    return this.trisMesh(face.tris, color, opacity);
  }

  /** A see-through tint over triangles in a body's frame (9 numbers per triangle). */
  private trisMesh(tris: number[], color: Color, opacity: number, bothSides = false): Mesh {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(tris, 3));
    const m = new Mesh(g, new MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, side: bothSides ? DoubleSide : FrontSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    m.renderOrder = 3;
    return m;
  }

  private showHoverFace(face: PlanarFace | null) {
    if (this.hoverFace) {
      this.hoverFace.removeFromParent();
      this.hoverFace.geometry.dispose();
      (this.hoverFace.material as Material).dispose();
      this.hoverFace = null;
    }
    const b = this.simBody ? this.bodies.get(this.simBody) : null;
    if (face && b && this.facePick) {
      this.hoverFace = this.faceMesh(face, this.facePick === 'fixed' ? COLORS.fixed : COLORS.load, 0.35);
      b.group.add(this.hoverFace);
    }
    this.invalidate();
  }

  /** Draws fixed faces and load arrows for the setup. */
  showSimSetup(setup: SimSetup | null, opts: { tint: boolean } = { tint: true }) {
    this.clearGroup(this.simGroup);
    this.simGroup.matrixAutoUpdate = false;
    if (!setup?.body || !this.simMode) return this.invalidate();
    const b = this.bodies.get(setup.body);
    if (!b) return this.invalidate();
    b.group.updateMatrixWorld(true);
    this.simGroup.matrix.copy(b.group.matrixWorld);
    this.simGroup.matrixWorldNeedsUpdate = true;
    const faces = this.facesOf(setup.body);
    const size = new Box3().setFromObject(b.mesh).getSize(new Vector3()).length();
    const toLocal = new Matrix4().extractRotation(b.group.matrixWorld).invert();
    if (opts.tint) {
      for (const ref of setup.fixed) {
        const f = matchFace(faces, ref);
        if (f) this.simGroup.add(this.faceMesh(f, COLORS.fixed, 0.55));
      }
    }
    setup.loads.forEach((load, i) => {
      const f = matchFace(faces, load.face);
      if (!f) return;
      if (opts.tint) this.simGroup.add(this.faceMesh(f, COLORS.load, 0.45));
      const F = new Vector3(...load.force);
      const mag = F.length();
      if (mag === 0) return;
      const dir = F.clone().applyMatrix4(toLocal).normalize();
      const len = Math.max(8, size * 0.22);
      const pushing = dir.dot(f.normal) < 0;
      const tail = pushing ? f.centroid.clone().addScaledVector(dir, -len) : f.centroid.clone();
      this.simGroup.add(this.arrow(tail, dir, len, COLORS.load));
      const el = document.createElement('div');
      el.className = 'sim-label';
      el.textContent = `${setup.loads.length > 1 ? `Load ${i + 1}: ` : ''}${fmt(mag, 1)} N`;
      const label = new CSS2DObject(el);
      label.position.copy(pushing ? tail : tail.clone().addScaledVector(dir, len));
      this.simGroup.add(label);
    });
    this.invalidate();
  }

  private arrow(from: Vector3, dir: Vector3, len: number, color: Color): Group {
    const g = new Group();
    const head = len * 0.28, r = len * 0.035;
    const mat = new MeshBasicMaterial({ color, depthTest: false });
    const shaft = new Mesh(new CylinderGeometry(r, r, len - head, 12), mat);
    shaft.position.y = (len - head) / 2;
    const tip = new Mesh(new ConeGeometry(r * 3, head, 20), mat.clone());
    tip.position.y = len - head / 2;
    for (const m of [shaft, tip]) m.renderOrder = 9;
    g.add(shaft, tip);
    g.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir));
    g.position.copy(from);
    return g;
  }

  /** Paints the stress result onto its body, optionally with exaggerated deformation. */
  showResults(r: SimResult | null, deformScale = 0) {
    const cur = this.result;
    if (r && cur && cur.source === r && cur.scale === deformScale && cur.mesh.parent === this.bodies.get(r.bodyId)?.group) return;
    if (this.result) {
      const old = this.bodies.get(this.result.id);
      this.result.mesh.removeFromParent();
      this.result.mesh.geometry.dispose();
      (this.result.mesh.material as Material).dispose();
      if (old) { old.mesh.visible = true; old.edges.visible = true; }
      this.result = null;
    }
    const b = r ? this.bodies.get(r.bodyId) : null;
    if (!r || !b) return this.invalidate();
    const geo = subdivide(b.mesh.geometry as BufferGeometry, Math.min(...r.grid.h));
    const pos = geo.getAttribute('position');
    const { stress, displacement } = sampleField(r, pos.array as ArrayLike<number>);
    const colors = new Float32Array(pos.count * 3);
    const c: [number, number, number] = [0, 0, 0];
    const lin = new Color();
    for (let i = 0; i < pos.count; i++) {
      colormap(stress[i] / r.scaleMax, c);
      lin.setRGB(c[0], c[1], c[2], SRGBColorSpace);
      colors[i * 3] = lin.r; colors[i * 3 + 1] = lin.g; colors[i * 3 + 2] = lin.b;
      if (deformScale) pos.setXYZ(i, pos.getX(i) + displacement[i * 3] * deformScale, pos.getY(i) + displacement[i * 3 + 1] * deformScale, pos.getZ(i) + displacement[i * 3 + 2] * deformScale);
    }
    geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
    const mesh = new Mesh(geo, new MeshStandardMaterial({
      vertexColors: true, roughness: 0.7, metalness: 0, envMapIntensity: 0.6,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }));
    mesh.castShadow = true;
    mesh.userData.id = r.bodyId;
    b.group.add(mesh);
    b.mesh.visible = false;
    b.edges.visible = deformScale === 0;
    this.result = { id: r.bodyId, mesh, source: r, scale: deformScale };
    this.invalidate();
  }

  /** Default deformation exaggeration: the largest displacement shows as 6% of the body size. */
  autoDeformScale(r: SimResult): number {
    const b = this.bodies.get(r.bodyId);
    if (!b || r.maxDisplacement <= 0) return 0;
    const size = new Box3().setFromObject(b.mesh).getSize(new Vector3()).length();
    return (size * 0.06) / r.maxDisplacement;
  }

  // ---------------------------------------------------------------- camera

  toScreen(v: Vector3): Vector2 {
    const p = v.clone().project(this.camera);
    const r = this.renderer.domElement;
    return new Vector2((p.x + 1) / 2 * r.clientWidth, (1 - p.y) / 2 * r.clientHeight);
  }

  worldPerPixel(at: Vector3): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.camera instanceof OrthographicCamera) return (this.camera.top - this.camera.bottom) / this.camera.zoom / h;
    const dist = this.camera.position.distanceTo(at);
    return (2 * dist * Math.tan(MathUtils.degToRad(this.persp.fov / 2))) / h;
  }

  get isOrtho() { return this.camera === this.ortho; }

  setProjection(ortho: boolean) {
    if (ortho === this.isOrtho) return;
    const target = this.controls.target.clone();
    const from = this.camera;
    const dir = from.position.clone().sub(target).normalize();
    const visibleH = from === this.persp
      ? 2 * from.position.distanceTo(target) * Math.tan(MathUtils.degToRad(this.persp.fov / 2))
      : (this.ortho.top - this.ortho.bottom) / this.ortho.zoom;
    if (ortho) {
      this.ortho.position.copy(target).addScaledVector(dir, Math.max(2000, visibleH * 4));
      this.ortho.zoom = (this.ortho.top - this.ortho.bottom) / visibleH;
      this.ortho.up.copy(from.up);
      this.camera = this.ortho;
    } else {
      const dist = visibleH / (2 * Math.tan(MathUtils.degToRad(this.persp.fov / 2)));
      this.persp.position.copy(target).addScaledVector(dir, dist);
      this.persp.up.copy(from.up);
      this.camera = this.persp;
    }
    this.camera.updateProjectionMatrix();
    this.controls.object = this.camera;
    this.gizmo.camera = this.camera;
    this.controls.update();
    this.invalidate();
  }

  /** Returns camera position, target and up for viewing a box from a direction. */
  private framing(dirName: ViewName | Vector3, box: Box3) {
    const dir = (dirName instanceof Vector3 ? dirName.clone() : new Vector3(...VIEW_DIRS[dirName])).normalize();
    const b = box.isEmpty() ? new Box3(new Vector3(-50, -50, 0), new Vector3(50, 50, 40)) : box;
    const center = b.getCenter(new Vector3());
    const radius = Math.max(b.getSize(new Vector3()).length() / 2, 5);
    const aspect = this.renderer.domElement.clientWidth / Math.max(1, this.renderer.domElement.clientHeight);
    const fov = MathUtils.degToRad(this.persp.fov);
    const fitH = radius / Math.sin(fov / 2);
    const fitW = radius / Math.sin(Math.atan(Math.tan(fov / 2) * aspect));
    const dist = Math.max(fitH, fitW) * 1.1;
    const up = Math.abs(dir.z) > 0.99 ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
    return { position: center.clone().addScaledVector(dir, dist), target: center, up, radius, dist };
  }

  setView(name: ViewName, animate = true, box?: Box3) {
    const f = this.framing(name, box ?? this.sceneBounds());
    this.moveCamera(f.position, f.target, f.up, animate, f.radius);
  }

  /** Steps back and lower, still on the side it is seen from, so the place round the design shows. */
  lookAbout() {
    if (this.isOrtho || !this.scenery.on) return;
    const box = this.sceneBounds(), went = this.physicsView?.went ?? new Vector3(), way = this.camera.position.clone().sub(this.controls.target).setZ(0);
    if (box.isEmpty()) return;
    box.translate(went);
    if (way.lengthSq() < 1e-6) way.set(1, -1, 0);
    way.normalize().setZ(this.scenery.outdoors ? 0.2 : 0.42);
    const f = this.framing(way, box);
    this.moveCamera(f.target.clone().addScaledVector(way.normalize(), 1.7 * f.dist), f.target, new Vector3(0, 0, 1), true, f.radius);
  }

  fitAll() {
    const dir = this.camera.position.clone().sub(this.controls.target);
    const f = this.framing(dir, this.sceneBounds());
    this.moveCamera(f.position, f.target, this.camera.up.clone(), true, f.radius);
  }

  fitSelection() {
    const sel = this.store.selection;
    if (!sel.length) return this.fitAll();
    const box = this.sceneBounds(sel);
    if (box.isEmpty() && this.ghost) box.expandByObject(this.ghost.children[0], true);
    const dir = this.camera.position.clone().sub(this.controls.target);
    const f = this.framing(dir, box);
    this.moveCamera(f.position, f.target, this.camera.up.clone(), true, f.radius);
  }

  private moveCamera(position: Vector3, target: Vector3, up: Vector3, animate: boolean, radius: number) {
    if (this.isOrtho) {
      const dir = position.clone().sub(target).normalize();
      const dist = position.distanceTo(target);
      position = target.clone().addScaledVector(dir, Math.max(2000, dist * 4));
      const visibleH = 2 * dist * Math.tan(MathUtils.degToRad(this.persp.fov / 2));
      this.ortho.zoom = (this.ortho.top - this.ortho.bottom) / visibleH;
      this.ortho.updateProjectionMatrix();
    }
    this.persp.near = Math.max(0.05, radius / 200);
    this.persp.far = Math.max(5000, radius * 400);
    this.persp.updateProjectionMatrix();
    if (!animate || reducedMotion()) {
      this.camera.position.copy(position);
      this.camera.up.copy(up);
      this.controls.target.copy(target);
      this.controls.update();
      this.invalidate();
      return;
    }
    this.tween = {
      from: [this.camera.position.clone(), this.controls.target.clone(), this.camera.up.clone()],
      to: [position, target, up],
      t0: performance.now(),
      ms: 380,
    };
    this.invalidate();
  }

  // ---------------------------------------------------------------- exploded view
  private explodeView: ExplodeView | null = null;
  /** Called when the exploded view ended, whoever ended it. */
  onExplodeEnd?: () => void;

  get exploded(): boolean { return !!this.explodeView?.active; }

  /** Takes the design apart to a share (0 to 1) of full spread. `joined` also takes bodies back to the parts they were made of. */
  explode(t: number, opts: { joined?: boolean; glide?: boolean } = {}) {
    if (!this.explodeView) {
      this.explodeView = new ExplodeView({ doc: () => this.store.doc, engine: this.engine, body: (id) => this.bodies.get(id), invalidate: () => this.invalidate() });
      this.explodeView.onTogether = () => this.updateGround();
    }
    const v = this.explodeView;
    if (!v.active) {
      this.endTool();
      if (this.pushPull) this.setPushPull(false);
      if (this.measuring) this.setMeasuring(false);
      v.open(!!opts.joined);
      this.refreshSelection();
    } else if (opts.joined !== undefined) v.setJoined(opts.joined);
    v.set(t, opts.glide);
    // the ground and its shadows reach as far as the pieces will
    const back = v.forPicture(t);
    this.updateGround();
    back();
  }

  /** How many pieces it came apart into. */
  get explodedPieces(): number { return this.explodeView?.pieces ?? 0; }

  /** Brings the pieces into view when they are, or will be, off the screen. */
  fitExploded(t: number) {
    const v = this.explodeView;
    if (!v?.active) return;
    const back = v.forPicture(t), box = this.sceneBounds();
    back();
    if (box.isEmpty()) return;
    const at = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    const corners = at.map((c) => c.clone().project(this.camera));
    const out = corners.some((c) => Math.abs(c.x) > 1 || Math.abs(c.y) > 0.92), small = corners.every((c) => Math.abs(c.x) < 0.45 && Math.abs(c.y) < 0.45);
    if (!out && !small) return;
    // as near as shows it all, with room for the bars at the top and bottom
    const back2 = this.camera.position.clone().sub(this.controls.target).normalize(), f = this.framing(back2, box);
    const right = this.camera.up.clone().cross(back2).normalize(), up = back2.clone().cross(right);
    const v2 = Math.tan(MathUtils.degToRad(this.persp.fov / 2)), w = v2 * (this.renderer.domElement.clientWidth / Math.max(1, this.renderer.domElement.clientHeight));
    const dist = Math.max(...at.map((c) => { const r = c.clone().sub(f.target); return r.dot(back2) + Math.max(Math.abs(r.dot(right)) / (0.92 * w), Math.abs(r.dot(up)) / (0.8 * v2)); }));
    this.moveCamera(f.target.clone().addScaledVector(back2, Math.min(dist, f.dist)), f.target, this.camera.up.clone(), true, f.radius);
  }

  /** Puts everything together again, because it was closed or something else started. */
  endExplode() {
    if (!this.explodeView?.active) return;
    this.explodeView.close();
    for (const [id, b] of this.bodies) this.styleBody(id, b);
    this.updateGround();
    this.refreshSelection();
    this.onExplodeEnd?.();
  }

  // ---------------------------------------------------------------- drawing grid

  private gridGroup = new Group();

  /** Shows a drawing grid on a face (see core/workplane), or hides it. */
  setWorkGrid(p: WorkPlane | null) {
    this.clearGroup(this.gridGroup);
    if (p) {
      const O = new Vector3(...p.origin), N = new Vector3(...p.normal), U = new Vector3(...p.u), V = new Vector3(...p.v);
      // just off the face, so the lines are not lost in it
      const lift = Math.max(0.02, Math.max(p.extent.u1 - p.extent.u0, p.extent.v1 - p.extent.v0) * 0.0015);
      const at = (a: number, b: number) => O.clone().addScaledVector(U, a).addScaledVector(V, b).addScaledVector(N, lift);
      const { u0, u1, v0, v1 } = p.extent;
      const isMajor = (x: number) => Math.abs(x / p.major - Math.round(x / p.major)) < 1e-6;
      const minor: number[] = [], major: number[] = [];
      const push = (arr: number[], a: Vector3, b: Vector3) => arr.push(a.x, a.y, a.z, b.x, b.y, b.z);
      for (let k = Math.round(u0 / p.step); k <= Math.round(u1 / p.step); k++) {
        const x = k * p.step;
        push(isMajor(x) ? major : minor, at(x, v0), at(x, v1));
      }
      for (let k = Math.round(v0 / p.step); k <= Math.round(v1 / p.step); k++) {
        const y = k * p.step;
        push(isMajor(y) ? major : minor, at(u0, y), at(u1, y));
      }
      const lines = (pts: number[], color: Color, opacity: number, order: number) => {
        const g = new BufferGeometry();
        g.setAttribute('position', new Float32BufferAttribute(pts, 3));
        const l = new LineSegments(g, new LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
        l.renderOrder = order;
        return l;
      };
      // the face lightened, so the grid reads on any colour
      if (p.tris.length) {
        const g = new BufferGeometry();
        g.setAttribute('position', new Float32BufferAttribute(p.tris, 3));
        const tint = new Mesh(g, new MeshBasicMaterial({
          color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, side: DoubleSide,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        }));
        tint.renderOrder = 3;
        this.gridGroup.add(tint);
      }
      // centre lines of the face, to centre things on it
      const centre: number[] = [];
      push(centre, at(p.width / 2, v0), at(p.width / 2, v1));
      push(centre, at(u0, p.height / 2), at(u1, p.height / 2));
      this.gridGroup.add(lines(minor, COLORS.ink, 0.16, 4), lines(major, COLORS.ink, 0.42, 4), lines(centre, COLORS.dykem, 0.55, 5));
      // distances from the face's corner along its bottom and left edges
      const label = (text: string, pos: Vector3, cx: number, cy: number) => {
        const el = document.createElement('div');
        el.className = 'grid-label';
        el.textContent = text;
        const o = new CSS2DObject(el);
        o.position.copy(pos);
        o.center.set(cx, cy);
        this.gridGroup.add(o);
      };
      if (p.body) {
        for (let x = 0; x <= p.width + 1e-6; x += p.major) label(fmt(x), at(x, 0), 0.5, -0.35);
        for (let y = p.major; y <= p.height + 1e-6; y += p.major) label(fmt(y), at(0, y), 1.25, 0.5);
      } else {
        // a grid on a whole view: the coordinate of each stronger line, along the two axes
        for (let k = Math.ceil(u0 / p.major); k <= Math.floor(u1 / p.major); k++) label(fmt(k * p.major), at(k * p.major, 0), 0.5, -0.35);
        for (let k = Math.ceil(v0 / p.major); k <= Math.floor(v1 / p.major); k++) if (k) label(fmt(k * p.major), at(0, k * p.major), 1.25, 0.5);
      }
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- manufacturing marks

  /** Draws manufacturing problems as dots on the model's surface (world coordinates). */
  setDfmMarks(marks: { points: number[]; tris?: number[]; color: string; size: number; opacity: number }[]) {
    this.clearGroup(this.dfmGroup);
    for (const m of marks) {
      if (m.tris?.length) {
        const tg = new BufferGeometry();
        tg.setAttribute('position', new Float32BufferAttribute(m.tris, 3));
        const tint = new Mesh(tg, new MeshBasicMaterial({
          color: m.color, transparent: true, opacity: 0.12 + 0.33 * m.opacity, depthWrite: false, side: DoubleSide,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        }));
        tint.renderOrder = 2;
        this.dfmGroup.add(tint);
      }
      if (!m.points.length) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(m.points, 3));
      const pts = new Points(g, new PointsMaterial({
        color: m.color, size: m.size, sizeAttenuation: false, transparent: m.opacity < 1, opacity: m.opacity, depthWrite: false,
      }));
      pts.renderOrder = 3;
      this.dfmGroup.add(pts);
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- capture for the assistant

  /** Renders a view to a JPEG data URL without disturbing the user's camera. */
  capture(opts: { view?: ViewName | 'current' | [number, number, number]; ids?: string[]; width?: number; explode?: { share: number; joined: boolean } } = {}): string {
    if (opts.explode && opts.explode.share > 0) {
      const open = this.exploded;
      if (!open) this.explode(opts.explode.share, { joined: opts.explode.joined });
      try { return this.capture({ ...opts, explode: { share: 0, joined: false }, view: opts.view ?? 'current' }); } finally { if (!open) this.endExplode(); }
    }
    const width = opts.width ?? 1024;
    const el = this.renderer.domElement;
    const aspect = el.width / Math.max(1, el.height);
    const height = Math.round(width / aspect);
    const saved = { pos: this.camera.position.clone(), target: this.controls.target.clone(), up: this.camera.up.clone(), zoom: this.ortho.zoom };
    const gizmoVisible = this.gizmo.getHelper().visible;
    this.gizmo.getHelper().visible = false;
    const marksVisible = this.dfmGroup.visible;
    this.dfmGroup.visible = false;
    const tint = this.withoutTint(), drawn = this.physicsView?.asDrawn(), place = this.scenery.forPicture(), together = opts.explode ? undefined : this.explodeView?.forPicture();
    let looksAt = saved.target;
    try {
      if (opts.view && opts.view !== 'current') {
        const box = opts.ids?.length ? this.sceneBounds(opts.ids) : this.sceneBounds();
        const f = this.framing(Array.isArray(opts.view) ? new Vector3(...opts.view) : opts.view, box);
        if (this.isOrtho) {
          const dir = f.position.clone().sub(f.target).normalize();
          this.camera.position.copy(f.target).addScaledVector(dir, Math.max(2000, f.dist * 4));
          this.ortho.zoom = (this.ortho.top - this.ortho.bottom) / (2 * f.dist * Math.tan(MathUtils.degToRad(this.persp.fov / 2)));
          this.ortho.updateProjectionMatrix();
        } else this.camera.position.copy(f.position);
        this.camera.up.copy(f.up);
        this.camera.lookAt(f.target);
        this.camera.updateMatrixWorld();
        looksAt = f.target;
      }
      this.fitGrid(looksAt);
      this.renderer.render(this.scene, this.camera);
      const out = document.createElement('canvas');
      out.width = width;
      out.height = height;
      const ctx = out.getContext('2d')!;
      const grad = ctx.createLinearGradient(0, 0, 0, height);
      grad.addColorStop(0, '#dce3ee');
      grad.addColorStop(1, '#f5f7fa');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(el, 0, 0, width, height);
      return out.toDataURL('image/jpeg', 0.86);
    } finally {
      tint();
      drawn?.();
      place();
      together?.();
      this.gizmo.getHelper().visible = gizmoVisible;
      this.dfmGroup.visible = marksVisible;
      this.camera.position.copy(saved.pos);
      this.camera.up.copy(saved.up);
      this.ortho.zoom = saved.zoom;
      this.ortho.updateProjectionMatrix();
      this.controls.target.copy(saved.target);
      this.camera.lookAt(saved.target);
      this.controls.update();
      this.invalidate();
    }
  }

  /**
   * The bodies as a photo's camera sees them, over the part `crop` ([x0, y0, x1, y1], its pixels) of
   * its picture, on plain white: no grid, marks or shadows, so it can be set beside the picture.
   */
  capturePhoto(cam: PhotoCamera, crop: [number, number, number, number], width = 900, ids?: string[]): string {
    const [x0, y0, x1, y1] = crop;
    const el = this.renderer.domElement;
    const aspect = el.width / Math.max(1, el.height), want = (x1 - x0) / (y1 - y0);
    // the whole canvas shows the crop with room beside it; the crop is cut out of it after
    const w = want > aspect ? x1 - x0 : (y1 - y0) * aspect, h = w / aspect;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const L = mx - w / 2, R = mx + w / 2, T = my - h / 2, B = my + h / 2;
    const [r, u, t] = [cam.right, cam.up, cam.toward].map((v) => new Vector3(...v));
    const box = this.sceneBounds(ids);
    const reach = box.isEmpty() ? 500 : box.getSize(new Vector3()).length() + box.getCenter(new Vector3()).distanceTo(new Vector3(...cam.centre));
    const view = new Camera();
    const c = new Vector3(...cam.centre);
    if (cam.k > 1e-7) {
      const D = 1 / cam.k, f = cam.s * D;
      view.position.copy(c).addScaledVector(r, -(cam.u - cam.cx) / cam.s).addScaledVector(u, (cam.v - cam.cy) / cam.s).addScaledVector(t, D);
      const near = Math.max(0.02 * D, D - reach), far = D + reach;
      view.projectionMatrix.makePerspective(((L - cam.cx) * near) / f, ((R - cam.cx) * near) / f, (-(T - cam.cy) * near) / f, (-(B - cam.cy) * near) / f, near, far);
    } else {
      view.position.copy(c).addScaledVector(t, 2 * reach);
      view.projectionMatrix.makeOrthographic((L - cam.u) / cam.s, (R - cam.u) / cam.s, -(T - cam.v) / cam.s, -(B - cam.v) / cam.s, 0.01 * reach, 4 * reach);
    }
    view.projectionMatrixInverse.copy(view.projectionMatrix).invert();
    view.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(r, u, t));
    view.updateMatrixWorld(true);
    const hide = [this.gizmo.getHelper(), this.ground, this.grid, this.dims, this.measureGroup, this.highlightGroup, this.dfmGroup, this.toolLayer, this.gridGroup,
      ...[...this.bodies].filter(([id]) => ids && !ids.includes(id)).map(([, b]) => b.mesh)];
    const shown = hide.map((o) => o.visible);
    hide.forEach((o) => { o.visible = false; });
    const tint = this.withoutTint(), drawn = this.physicsView?.asDrawn(), place = this.scenery.forPicture();
    try {
      this.renderer.render(this.scene, view);
      const out = document.createElement('canvas');
      out.width = Math.round(width);
      out.height = Math.max(1, Math.round((width * (y1 - y0)) / (x1 - x0)));
      const g = out.getContext('2d')!;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, out.width, out.height);
      g.drawImage(el, ((x0 - L) / w) * el.width, ((y0 - T) / h) * el.height, ((x1 - x0) / w) * el.width, ((y1 - y0) / h) * el.height, 0, 0, out.width, out.height);
      return out.toDataURL('image/jpeg', 0.88);
    } finally {
      tint();
      drawn?.();
      place();
      hide.forEach((o, i) => { o.visible = shown[i]; });
      this.invalidate();
    }
  }

  // ---------------------------------------------------------------- axis triad

  private buildTriad(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'axis-triad');
    svg.setAttribute('viewBox', '-40 -40 80 80');
    svg.setAttribute('aria-hidden', 'true');
    for (const [axis, color] of [['x', '#c2352b'], ['y', '#2f8a4a'], ['z', '#1f6fff']]) {
      const l = document.createElementNS(ns, 'line');
      l.setAttribute('x1', '0'); l.setAttribute('y1', '0');
      l.setAttribute('stroke', color); l.setAttribute('stroke-width', '2.2');
      l.setAttribute('stroke-linecap', 'round');
      l.dataset.axis = axis;
      const t = document.createElementNS(ns, 'text');
      t.textContent = axis.toUpperCase();
      t.setAttribute('fill', color);
      t.dataset.axis = axis;
      svg.append(l, t);
    }
    return svg;
  }

  private updateTriad() {
    const inv = new Matrix4().extractRotation(this.camera.matrixWorldInverse);
    for (const [axis, v] of [['x', new Vector3(1, 0, 0)], ['y', new Vector3(0, 1, 0)], ['z', new Vector3(0, 0, 1)]] as [string, Vector3][]) {
      const s = v.clone().applyMatrix4(inv);
      const line = this.axesTriad.querySelector(`line[data-axis="${axis}"]`)!;
      const text = this.axesTriad.querySelector(`text[data-axis="${axis}"]`)!;
      line.setAttribute('x2', String(s.x * 24));
      line.setAttribute('y2', String(-s.y * 24));
      text.setAttribute('x', String(s.x * 32 - 3.5));
      text.setAttribute('y', String(-s.y * 32 + 4));
    }
  }

  // ---------------------------------------------------------------- views and display

  /** Called after each frame is drawn, so the view cube can follow the camera. */
  onFrame?: () => void;
  /** A left click in the view, before anything else sees it; true when it was used. */
  onClickPick?: (e: PointerEvent) => boolean;
  /** A right-click without a drag, with the body under the pointer. */
  onContextClick?: (e: PointerEvent, id: string | null) => void;

  /** Looks at the design (or the selection) from a direction: a face, edge or corner of the view cube. */
  lookFrom(dir: Vector3, animate = true, box?: Box3) {
    const sel = this.store.selection.filter((id) => this.bodies.has(id));
    const f = this.framing(dir, box ?? (sel.length ? this.sceneBounds(sel) : this.sceneBounds()));
    this.moveCamera(f.position, f.target, f.up, animate, f.radius);
  }

  /** Turns the view about what it looks at: around the world's up, and up or down. Radians. */
  orbitBy(azimuth: number, elevation: number) {
    this.tween = null;
    const t = this.controls.target;
    const off = this.camera.position.clone().sub(t);
    off.applyAxisAngle(new Vector3(0, 0, 1), azimuth);
    const len = off.length();
    const el = Math.asin(Math.max(-1, Math.min(1, off.z / len)));
    const next = Math.max(-Math.PI / 2 + 0.02, Math.min(Math.PI / 2 - 0.02, el + elevation));
    const right = new Vector3().crossVectors(off, new Vector3(0, 0, 1));
    if (right.lengthSq() < 1e-9) right.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    off.applyAxisAngle(right.normalize(), next - el);
    this.camera.position.copy(t).add(off);
    this.camera.up.set(0, 0, 1);
    this.camera.lookAt(t);
    this.controls.update();
    this.invalidate();
  }

  /** The way the camera looks, from the target out to the camera. */
  viewDirection(): Vector3 {
    return this.camera.position.clone().sub(this.controls.target).normalize();
  }

  /** How surfaces and edges are drawn. */
  visualStyle: 'shaded' | 'edges' | 'wireframe' = 'edges';

  setVisualStyle(style: 'shaded' | 'edges' | 'wireframe') {
    this.visualStyle = style;
    for (const [id, b] of this.bodies) this.styleBody(id, b);
    this.invalidate();
  }

  /**
   * See-through: every body is drawn faint so what is inside shows (holes, bores,
   * pockets, parts hidden behind others), while its edges stay sharp. Edges you
   * could see anyway are drawn dark; edges behind a surface are drawn lighter.
   */
  seeThrough = false;

  setSeeThrough(on: boolean) {
    this.seeThrough = on;
    for (const [id, b] of this.bodies) this.styleBody(id, b);
    this.invalidate();
  }

  private styleBody(id: string, b: BodyObj) {
    if (b.isCutter) return;
    const m = b.mesh.material as MeshStandardMaterial;
    const wire = this.visualStyle === 'wireframe';
    // in the simulation workspace, bodies other than the one tested are faded
    const dim = this.simMode && this.simBody !== null && id !== this.simBody;
    const see = this.seeThrough && !dim && !wire;
    const clear = !dim && !see && !wire ? (m.userData.clear as number | undefined) : undefined;
    const transparent = dim || see || !!clear;
    // clear glass shows its far side too, and lets light through; dark glass hides what is behind it from its own edges
    const dark = !!clear && clear >= 0.5;
    const side = see || (clear && !dark) ? DoubleSide : FrontSide;
    if (m.transparent !== transparent || m.side !== side) {
      m.transparent = transparent;
      m.side = side;
      m.needsUpdate = true;
    }
    m.opacity = dim ? 0.18 : see ? SEE_THROUGH_OPACITY : clear ?? 1;
    // a wireframe body still answers clicks: its faces are there, just not drawn
    const dressed = !!b.dress && !wire && !see && !dim;
    if (b.dress) b.dress.group.visible = dressed;
    m.colorWrite = !wire && !dressed;
    m.depthWrite = !wire && !dressed && (!transparent || dark);
    // see-through surfaces show every layer, the inside walls too
    m.depthTest = !see;
    b.mesh.renderOrder = see || clear ? 1 : 0;
    b.mesh.castShadow = !wire && !dressed && (!transparent || dark);
    const edgeMat = b.edges.material as LineBasicMaterial;
    if (dim) edgeMat.opacity = 0.18;
    b.edges.visible = see || (dressed ? this.store.selection.includes(id) || this.hovered === id : this.visualStyle !== 'shaded');
    b.edges.renderOrder = see ? 3 : clear ? 2 : 0;
    if (see && !b.see) {
      const depth = new Mesh(b.mesh.geometry, new MeshBasicMaterial({
        colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }));
      depth.raycast = () => {};
      const hidden = new LineSegments(b.edges.geometry, new LineBasicMaterial({
        color: COLORS.ink, transparent: true, opacity: 0.32, depthTest: false, depthWrite: false,
      }));
      hidden.raycast = () => {};
      hidden.renderOrder = 2;
      b.group.add(depth, hidden);
      b.see = { depth, hidden };
    }
    if (b.see) {
      b.see.depth.visible = b.see.hidden.visible = see;
      b.see.depth.geometry = b.mesh.geometry;
      b.see.hidden.geometry = b.edges.geometry;
      (b.see.hidden.material as LineBasicMaterial).color.copy(edgeMat.color);
    }
  }

  /** What a left-drag does: orbit (the usual), pan or zoom. In a flat 2D view it pans instead of orbiting. */
  setNavMode(mode: 'orbit' | 'pan' | 'zoom') {
    this.controls.mouseButtons.LEFT = mode === 'zoom' ? MOUSE.DOLLY : mode === 'pan' || this.flat ? MOUSE.PAN : MOUSE.ROTATE;
    this.navMode = mode;
  }

  /** True in a flat 2D view: the view pans and zooms but does not turn. */
  flat = false;

  set2D(on: boolean) {
    this.flat = on;
    this.controls.enableRotate = !on;
    // shadows on the ground make no sense looking straight down or across
    this.ground.visible = !on;
    this.setNavMode(this.navMode);
    this.invalidate();
  }
  navMode: 'orbit' | 'pan' | 'zoom' = 'orbit';

  /** The ground grid and its axes. */
  get groundGridVisible() { return this.grid.visible; }
  /** The spacing of its finer lines as last drawn, mm; the stronger ones are ten times as far apart. */
  get gridUnit() { return this.grid.unit; }
  setGroundGrid(on: boolean) {
    this.grid.visible = on;
    this.invalidate();
  }

  // the origin: its point, planes and axes, which the browser can show
  private originGroup = new Group();
  readonly originShown = new Set<string>();

  setOriginItem(item: 'O' | 'XY' | 'XZ' | 'YZ' | 'X' | 'Y' | 'Z', on: boolean) {
    if (on) this.originShown.add(item); else this.originShown.delete(item);
    this.buildOrigin();
  }

  private buildOrigin() {
    this.clearGroup(this.originGroup);
    if (!this.originGroup.parent) this.scene.add(this.originGroup);
    const box = this.sceneBounds();
    const size = box.isEmpty() ? 60 : Math.max(30, box.getSize(new Vector3()).length() * 0.45);
    const plane = (normal: Vector3, color: Color) => {
      const g = new PlaneGeometry(size, size);
      const m = new Mesh(g, new MeshBasicMaterial({ color, transparent: true, opacity: 0.12, side: DoubleSide, depthWrite: false }));
      m.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), normal);
      m.position.copy(new Vector3(size / 2, size / 2, 0).applyQuaternion(m.quaternion));
      const border = new LineSegments(new EdgesGeometry(g), new LineBasicMaterial({ color, transparent: true, opacity: 0.7 }));
      border.quaternion.copy(m.quaternion);
      border.position.copy(m.position);
      m.raycast = () => {};
      this.originGroup.add(m, border);
    };
    const axis = (d: Vector3, color: Color) => {
      const g = new BufferGeometry().setFromPoints([d.clone().multiplyScalar(-size), d.clone().multiplyScalar(size)]);
      const l = new LineSegments(g, new LineBasicMaterial({ color, depthTest: false, transparent: true }));
      l.renderOrder = 5;
      this.originGroup.add(l);
    };
    const tint = new Color('#e7a33e');
    if (this.originShown.has('XY')) plane(new Vector3(0, 0, 1), tint);
    if (this.originShown.has('XZ')) plane(new Vector3(0, -1, 0), tint);
    if (this.originShown.has('YZ')) plane(new Vector3(1, 0, 0), tint);
    if (this.originShown.has('X')) axis(new Vector3(1, 0, 0), COLORS.axisX);
    if (this.originShown.has('Y')) axis(new Vector3(0, 1, 0), COLORS.axisY);
    if (this.originShown.has('Z')) axis(new Vector3(0, 0, 1), COLORS.dykem);
    if (this.originShown.has('O')) {
      const dotM = new Mesh(new SphereGeometry(Math.max(0.6, size * 0.012), 16, 12), new MeshBasicMaterial({ color: COLORS.ink, depthTest: false }));
      dotM.renderOrder = 6;
      dotM.raycast = () => {};
      this.originGroup.add(dotM);
    }
    this.invalidate();
  }

  // ---------------------------------------------------------------- render loop

  invalidate() {
    this.needsRender = true;
  }

  private resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.labels.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    const H = 500;
    this.ortho.left = (-H * w) / h / 2;
    this.ortho.right = (H * w) / h / 2;
    this.ortho.top = H / 2;
    this.ortho.bottom = -H / 2;
    this.ortho.updateProjectionMatrix();
    this.invalidate();
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = this.lastFrame ? (now - this.lastFrame) / 1000 : 0;
    this.lastFrame = now;
    if (this.runMode && this.runView?.tick(dt)) this.needsRender = true;
    if (this.physicsMode && this.physicsView?.tick(dt)) this.needsRender = true;
    if (this.explodeView?.tick()) this.needsRender = true;
    if (this.tween) {
      const k = Math.min(1, (performance.now() - this.tween.t0) / this.tween.ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const [p0, t0, u0] = this.tween.from;
      const [p1, t1, u1] = this.tween.to;
      this.camera.position.lerpVectors(p0, p1, e);
      this.controls.target.lerpVectors(t0, t1, e);
      this.camera.up.lerpVectors(u0, u1, e).normalize();
      if (k >= 1) this.tween = null;
      this.needsRender = true;
    }
    if (this.controls.update()) this.needsRender = true;
    if (!this.needsRender) return;
    this.needsRender = false;
    // keep measure markers a constant size on screen
    for (const c of this.measureGroup.children) {
      if (c instanceof Mesh) c.scale.setScalar(this.worldPerPixel(c.position) * 5);
    }
    this.fitGrid(this.controls.target);
    this.hangLeads();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
    this.updateTriad();
    this.onFrame?.();
  };
}

