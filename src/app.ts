import { Box3, Vector3 } from 'three';
import { Store } from './core/store';
import { GeometryEngine, kernel, type EvalResult } from './core/kernel';
import {
  addPart, createDoc, createPattern, deleteNodes, duplicate, getNode, setWorldTransform, topLevelOf, ungroup, updateNode, worldMatrix,
  nothingIn,
} from './core/doc';
import { applyDfmFix, checkBody, type DfmReport } from './core/dfm';
import { docFile, docFromFile } from './core/doc-text';
import { CircuitSession } from './circuit/session';
import { CircuitRig, hasCircuits } from './circuit/rig';
import { makeBoard } from './twin/board';
import { placeDialog } from './ui/circuit/place-dialog';
import { addJointsTo, removeJoints } from './core/jointing';
import { isLink } from './core/links';
import { checkBuild, isMachine } from './core/clashes';
import { listDialog } from './ui/confirm';
import type { CombineOp, Doc, DriveSetting, Joint, JointSpec, MakeSetting, PatternSpec, PhysicsBodySetting, EnvironmentId, PhysicsSettings, RunSettings, ShapeParams, ShapeType, SimResolution, Vec3 } from './core/types';
import { combineBodies, type CombineResult } from './core/join';
import { analyzeMechanism, playbackRate, type Mechanism, type RunState } from './core/mechanism';
import { pretends, strip, whatWorks, type Working } from './core/powered';
import { buildPhysicsModel, DEFAULT_PHYSICS, physicsSettings, type PhysicsModel } from './physics/model';
import { environmentInfo } from './physics/environments';
import type { PhysicsWorld } from './physics/world';
import { findInterference, toBufferGeometry } from './core/analysis';
import { dropAt, getComponent, insertComponent } from './core/components';
import {
  applySuggestion, mountComponent, mountSpecFor, rebuildComponent, unmountComponent, type MountTarget,
} from './core/mount';
import { download, fileBase, to3MF, toGLB, toOBJ, toSTL, zipStore, type ExportBody } from './core/export';
import { cableEnd, cableType, componentIsElectric, DEFAULT_CABLE, rerouteCable, routeCable, routeSummary, type RouteReport, type RouteRequest } from './core/route';
import { QUANTITIES, costCsv, estimateCost, type CostReport } from './core/cost';
import { Viewport, type RoutePoint } from './viewport/viewport';
import { createBackend } from '@backend';
import type { AssistantBackend } from './ai/types';
import { getUserSpace, saveToViewer } from './claude';
import { BrowserDesigns, ClaudeDesigns, newDesignId, type DesignMeta, type DesignStore } from './designs';
import { ACCOUNTS, account, onAccountChange } from './account';
import { AccountDesigns, accountPrefix, claimBrowserDesigns } from './account-designs';
import { loadSettings, saveSettings, type Settings } from './settings';
import { describeFace, toFaceRef, type PlanarFace } from './sim/faces';
import { DEFAULT_SIM, runSimulation, simSetup, simStamp, SimError, type SimResult } from './sim/run';
import { toast } from './ui/dom';
import { openPrint, savedPrintSettings } from './ui/print-dialog';
import { storage } from './storage';
import type { BuildTool, ToolKind } from './tools/tool';
import { createEdgesTool } from './tools/edges-tool';
import { createDrillTool } from './tools/drill-tool';
import { createDrawTool } from './tools/draw-tool';
import { createPipeTool } from './tools/pipe-tool';
import { createConnectTool } from './tools/connect-tool';
import { createCombineTool } from './tools/combine-tool';
import { createMirrorTool } from './tools/mirror-tool';
import { bendableIn, createBendTool } from './tools/bend-tool';
import { alignBodies, connect, roundFeatures, type AlignHow, type Box as AlignBox, type ConnectResult, type Fit } from './core/features';
import { addMeshingGear, attachAll, autoConnect, buildBelt, nearSnap, placeOffTip, snapFit } from './core/build';
import { VIEW_TITLE, viewAxes, workPlaneFor, worldPlaneFor, spacingText, type GridView, type WorkPlane } from './core/workplane';

const TOOLS: Record<ToolKind, (app: App) => BuildTool> = {
  edges: createEdgesTool, drill: createDrillTool, draw: createDrawTool, pipe: createPipeTool, connect: createConnectTool, combine: createCombineTool, mirror: createMirrorTool, bend: createBendTool,
};

/** Keys a drone is flown with: the arrows go along, W and S up and down, A and D turn it. */
const FLY_KEYS = new Set(['up', 'down', 'left', 'right', 'w', 's', 'a', 'd']);

export type Mode = 'design' | 'circuit' | 'run' | 'simulate' | 'physics';

interface RunView {
  mech: Mechanism | null;
  /** What was read from the geometry, before batteries were given to motors. */
  read: Mechanism | null;
  /** The design with only what can really move it, and what is missing. */
  works: Working | null;
  /** The geometry the mechanism was worked out from. */
  stamp: string;
  state: RunState | null;
  playing: boolean;
  /** Playback speed as a fraction of real time. */
  rate: number;
}

interface PhysicsView {
  /** The physics engine once it has loaded (it is loaded the first time Physics opens). */
  engine: import('./physics/world').Rapier | null;
  World: typeof PhysicsWorld | null;
  loading: boolean;
  model: PhysicsModel | null;
  world: PhysicsWorld | null;
  /** The circuits in the design, running their code. */
  rig?: CircuitRig | null;
  /** What each of their boards has sent over serial, by 'circuit/part'. */
  said?: Map<string, string>;
  /** Keys and pad buttons held down to work the machine: up, down, left, right and letters. */
  held: Set<string>;
  /** The arrow keys have been used, so the wheels do what they say instead of running by themselves. */
  driving: boolean;
  /** Asked to run with nobody at the controls, for a machine with pedals. */
  byItself?: boolean;
  /** The view goes along with a machine that drives about. */
  follow: boolean;
  /** The design and settings the world was built from. */
  stamp: string;
  playing: boolean;
  error: string | null;
}

interface SimState {
  result: SimResult | null;
  running: AbortController | null;
  progress: number;
  stage: string;
  error: string | null;
  outdated: boolean;
  deformed: boolean;
}

/** How the open design is kept, for the indicator in the top bar. */
export interface SaveInfo {
  /** 'local': saved in this browser, not yet on the Kerf account (offline, signed out). */
  state: 'saved' | 'saving' | 'pending' | 'failed' | 'off' | 'connecting' | 'local';
  /** Where designs are kept: this browser, the Kerf account, or the viewer's Claude account. */
  where: 'browser' | 'account' | 'claude';
  /** What went wrong, for 'failed', 'off' and 'local'. */
  message: string;
}

/** Saves this long after the last change, and at once when the page is hidden or closed. */
const SAVE_DELAY = 400;

export class App {
  readonly store: Store;
  readonly engine = new GeometryEngine();
  viewport!: Viewport;
  readonly assistant: AssistantBackend;
  settings: Settings = loadSettings();
  evalResult: EvalResult | null = null;
/** Opens or closes the exploded view's panel. */
  toggleExplode?: () => void;
    mode: Mode = 'design';
  sim: SimState = { result: null, running: null, progress: 0, stage: '', error: null, outdated: false, deformed: false };
  facePick: 'fixed' | 'load' | null = null;
  run: RunView = { mech: null, read: null, works: null, stamp: '', state: null, playing: true, rate: 1 };
  physics: PhysicsView = { engine: null, World: null, loading: false, model: null, world: null, held: new Set(), driving: false, follow: true, stamp: '', playing: true, error: null };
  /** A component waiting to be placed with Mount: a new one from the library, or one already in the design. */
  mounting: { component: string; options: Record<string, string>; existing: string | null; name: string } | null = null;
  /** The building tool in use: round edges, drill, draw or connect. */
  tool: BuildTool | null = null;
  /** The drawing grid on a face, from the Top, Front or Right view; Draw draws on it. */
  workPlane: WorkPlane | null = null;
  /** The flat 2D view the camera is in (a face of the view cube), or null in 3D. */
  view2d: GridView | null = null;
  /** How the view was before the 2D view, to go back to it. */
  private before2d: { ortho: boolean; ground: boolean } | null = null;
  private tools = new Map<ToolKind, BuildTool>();
  /** Picking the ends of a cable with Route. */
  routing: { cable: string; first: RoutePoint | null; back: Mode | null } | null = null;
  /** The cable type Route uses next. */
  cable = storage.get('kerf.cable') ?? DEFAULT_CABLE;
  status = '';
  /** The open circuit in 3D as a picture; the workspace sets it. */
  circuitPicture: (() => string | null) | null = null;
  /** The Circuit workspace: which circuit is open, and running it. */
  readonly circuits: CircuitSession;
  /**
   * A connection Kerf offers after a part is moved or added close to where it could
   * go: the Attach button over the view. Nothing connects until it is clicked.
   */
  attachOffer: { text: string; mover: string; run: (d: Doc) => ConnectResult } | null = null;
  /** The manufacturing issue picked in the panel, marked more strongly on the model. */
  dfmFocus: { body: string; issue: string } | null = null;
  /** True while some bodies have changed and are waiting to be checked. */
  dfmPending = false;
  showDfmMarks = storage.get('kerf.dfmMarks') !== 'off';
  /** Manufacturing check per top-level body, with a key of the design state it was made from. */
  private dfmCache = new Map<string, { key: string; report: DfmReport | null }>();
  private dfmTimer = 0;
  /** Batch size for the cost estimate, and whether its panel is open. */
  quantity = QUANTITIES.includes(Number(storage.get('kerf.qty')) as 1) ? Number(storage.get('kerf.qty')) : 1;
  costOpen = storage.get('kerf.cost') === 'open';
  private costMemo: { doc: Doc; q: number; dfm: boolean; evaluated: EvalResult | null; report: CostReport } | null = null;
  private listeners = new Set<() => void>();
  /** Where designs are saved: this browser, the Kerf account, or (inside Claude) the viewer's Claude account. */
  designs: DesignStore;
  /** This browser's copies: of the Kerf account's designs when signed in, else this browser's own. */
  private local: BrowserDesigns;
  /** The open design's id in the list. */
  designId: string;
  saveInfo: SaveInfo;
  /** The document as last saved; anything else on screen is waiting to be saved. */
  private savedDoc: Doc | null;
  /** Whether the open design is in the list yet. A blank design joins it once something is added. */
  private listed = false;
  private saveTimer = 0;
  private saving: Promise<void> | null = null;
  /** Resolves once the list of designs is known (inside Claude, after the viewer's account answers). */
  ready: Promise<void> = Promise.resolve();

  constructor() {
    const signedIn = ACCOUNTS && !__ARTIFACT__ ? account() : null;
    if (signedIn) {
      // the account's designs, with copies here so the page opens at once and works offline
      this.local = new BrowserDesigns(accountPrefix(signedIn.email));
      const store = new AccountDesigns(this.local, undefined, claimBrowserDesigns(this.local, signedIn.email));
      store.onProblem = (problem) => this.setSave(problem ? 'local' : 'saved', problem ?? '');
      this.designs = store;
      onAccountChange(() => { if (!account()) store.leave(); });
    } else {
      this.local = new BrowserDesigns();
      this.designs = this.local;
    }
    // inside Claude the list comes from the viewer's account, once it answers
    const last = __ARTIFACT__ ? null : this.local.current();
    const doc = last ? this.local.loadNow(last) : null;
    this.designId = doc ? last! : newDesignId();
    this.listed = !!doc;
    this.store = new Store(doc ?? createDoc());
    this.circuits = new CircuitSession(this);
    this.savedDoc = this.store.doc;
    this.saveInfo = {
      state: __ARTIFACT__ ? 'connecting' : this.local.works ? 'saved' : 'off',
      where: __ARTIFACT__ ? 'browser' : this.designs.where,
      message: this.local.works ? '' : 'This browser is not letting Kerf store anything (private browsing, or storage switched off), so designs are lost when the page closes. Use File, Save to file to keep a copy.',
    };
    if (!__ARTIFACT__) this.local.watch((id) => this.changedElsewhere(id));
    window.addEventListener('pagehide', () => {
      void this.flushSave();
      if (this.designs instanceof AccountDesigns) this.designs.flush();
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.flushSave(); });
    this.assistant = createBackend(
      {
        store: this.store,
        engine: this.engine,
        capture: (view, ids) => (typeof view === 'object' && 'camera' in view
          ? this.viewport.capturePhoto(view.camera, view.crop, view.width, ids)
          : this.viewport.capture({ view: view as never, ids })),
        gridUnit: () => this.viewport.gridUnit,
        focus: (ids) => {
          this.store.select(ids);
          if (ids.length) this.viewport.fitSelection();
        },
        simulate: (signal) => {
          this.setMode('simulate');
          return this.runSim(signal);
        },
        showRun: () => this.setMode('run'),
        showPhysics: () => {
          this.setMode('physics');
          if (!this.physics.playing) this.setPhysicsPlaying(true);
        },
        showCircuit: (id, view, board) => {
          this.circuits.show(id, view, board);
          this.setMode('circuit');
        },
        circuitPicture: () => this.circuitPicture?.() ?? null,
        showDesign: () => this.setMode('design'),
        showCost: (q) => {
          if (this.mode === 'simulate') this.setMode('design');
          this.setQuantity(q);
          this.setCostOpen(true);
        },
        showPrint: (settings, items) => openPrint(this, { settings, items }),
        printDefaults: () => savedPrintSettings(),
      },
      () => this.settings,
    );
  }

  /** Attaches the viewport and starts listening for changes. */
  mount(viewportEl: HTMLElement) {
    this.viewport = new Viewport(viewportEl, this.store, this.engine);
    this.viewport.snap = { move: this.settings.snapMove, angle: this.settings.snapAngle };
    this.viewport.applySnap();
    this.viewport.onFacePick = (kind, face) => (kind === 'fixed' ? this.addFixed(face) : this.addLoad(face));
    this.viewport.onMoved = (id) => this.offerSnap(id);
    // a click on a pedal presses it for as long as it is held
    this.viewport.onPress = (body, down) => {
      const does = this.physics.model?.joints.find((j) => j.a === body && j.pedal)?.pedal?.does;
      if (!does) return false;
      this.holdControl(does === 'throttle' ? 'up' : 'down', down);
      return true;
    };
    this.store.subscribe((e) => {
      if (e.doc) this.circuits.changed();
      if (e.doc && !this.facePick && !this.viewport.measuring && !this.viewport.pushPull) this.status = '';
      // an offer is for the design as it was: any change takes it away
      if (e.doc) this.attachOffer = null;
      if (e.doc || e.selection) this.tool?.refresh?.();
      if (e.doc) this.evaluate();
      if (e.doc) this.refreshWorkPlane();
      if (e.doc) this.refreshRun();
      if (e.doc) this.refreshPhysics();
      if (e.doc || e.selection) this.refreshSimView();
      if (e.doc) this.scheduleSave();
      if (e.doc) this.scheduleDfm();
      if (e.doc || e.selection) this.refreshDfmMarks();
      this.emit();
    });
    this.evaluate();
    this.viewport.fitAll();
    this.scheduleDfm();
    if (__ARTIFACT__) this.ready = this.connectAccount();
    else if (this.designs instanceof AccountDesigns) this.ready = this.connectKerfAccount(this.designs);
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const l of this.listeners) l();
  }

  setStatus(text: string) {
    this.status = text;
    this.emit();
  }

  private evaluate() {
    this.evalResult = this.engine.evaluate(this.store.doc);
    this.viewport.sync(this.evalResult);
    const r = this.sim.result;
    if (r && simStamp(this.store.doc, this.engine) !== r.stamp) {
      this.sim.result = null;
      this.sim.outdated = true;
      this.viewport.showResults(null);
    }
  }

  // ------------------------------------------------------------------ saving

  /** Changed since the last save, and worth keeping: a blank design is not added to the list. */
  private get unsaved(): boolean {
    return this.store.doc !== this.savedDoc && (this.listed || this.hasWork);
  }

  private scheduleSave() {
    if (!this.unsaved) return;
    clearTimeout(this.saveTimer);
    if (this.saveInfo.state !== 'off' && this.saveInfo.state !== 'connecting') this.setSave('pending');
    this.saveTimer = window.setTimeout(() => void this.flushSave(), SAVE_DELAY);
  }

  private setSave(state: SaveInfo['state'], message = '') {
    if (this.saveInfo.state === state && this.saveInfo.message === message && this.saveInfo.where === this.designs.where) return;
    this.saveInfo = { state, where: this.designs.where, message };
    this.emit();
  }

  /** Saves the open design now if it changed. Inside Claude it also keeps a copy in this browser while the save is under way. */
  flushSave(): Promise<void> {
    clearTimeout(this.saveTimer);
    // while the account is connecting, what changes is saved as soon as it answers
    if (this.saveInfo.state === 'off' || this.saveInfo.state === 'connecting') return Promise.resolve();
    if (!this.unsaved) {
      if (this.saveInfo.state === 'pending') this.setSave('saved');
      return this.saving ?? Promise.resolve();
    }
    const doc = this.store.doc;
    const id = this.designId;
    const store = this.designs;
    if (store === this.local || store instanceof AccountDesigns) {
      // synchronous, so it finishes even while the page is closing; the account gets it a moment later
      try {
        if (store instanceof AccountDesigns) store.saveNow(id, doc);
        else this.local.saveNow(id, doc);
        this.local.setCurrent(id);
        this.savedDoc = doc;
        this.listed = true;
        const problem = store instanceof AccountDesigns ? store.problem : null;
        this.setSave(problem ? 'local' : 'saved', problem ?? '');
      } catch (e) {
        this.setSave('failed', e instanceof Error ? e.message : String(e));
      }
      return Promise.resolve();
    }
    this.setSave('saving');
    const run = (async () => {
      if (this.saving) await this.saving.catch(() => undefined);
      try {
        await store.save(id, doc);
        if (id === this.designId) {
          this.savedDoc = doc;
          this.listed = true;
          this.setSave(this.store.doc === doc ? 'saved' : 'pending');
        }
      } catch (e) {
        if (id === this.designId) this.setSave('failed', e instanceof Error ? e.message : String(e));
      }
    })();
    this.saving = run;
    void run.finally(() => { if (this.saving === run) this.saving = null; });
    return run;
  }

  /** Inside Claude: the viewer's Claude account holds their designs, so they follow them to any device. */
  private async connectAccount(): Promise<void> {
    const blank = this.store.doc;
    const space = await getUserSpace();
    // nothing was done while waiting: open the design they had open last, or the latest
    const reopen = async (store: DesignStore, list: DesignMeta[]) => {
      if (this.store.doc !== blank) return;
      const want = list.find((m) => m.id === store.current()) ?? list[0];
      const doc = want ? await store.load(want.id).catch(() => null) : null;
      if (!doc || this.store.doc !== blank) return;
      this.designId = want!.id;
      this.listed = true;
      this.savedDoc = doc;
      this.loadDoc(doc);
    };
    if (!space) {
      // signed out, or this view has no storage: this browser, if it will keep anything
      this.saveInfo = this.local.works
        ? { state: 'saved', where: 'browser', message: '' }
        : { state: 'off', where: 'browser', message: 'Designs cannot be saved in this view. Open Kerf in Claude in a web browser while signed in, or use File, Save to file to keep a copy.' };
      if (this.local.works) await reopen(this.local, await this.local.list());
      this.emit();
      this.scheduleSave();
      return;
    }
    const cloud = new ClaudeDesigns(space.db, space.userId);
    let list: DesignMeta[];
    try {
      list = await cloud.list();
    } catch {
      this.designs = cloud;
      this.saveInfo = { state: 'failed', where: 'claude', message: 'Your saved designs could not be loaded just now. Reload the page to try again; until then, changes are not saved.' };
      this.emit();
      return;
    }
    this.designs = cloud;
    cloud.watch((id) => this.changedElsewhere(id));
    await reopen(cloud, list);
    cloud.setCurrent(this.designId);
    this.saveInfo = { state: 'saved', where: 'claude', message: '' };
    this.emit();
    // anything done while the account was answering
    this.scheduleSave();
  }

  /**
   * On the website with Kerf accounts: brings this browser and the account into step. On a
   * new device, or with nothing open, it opens the latest design from the account; if the
   * open design changed on another device, it shows that version.
   */
  private async connectKerfAccount(store: AccountDesigns): Promise<void> {
    const before = this.store.doc;
    const list = await store.list();
    if (this.store.doc === before && !this.listed && nothingIn(before)) {
      const want = list[0];
      const doc = want ? await store.load(want.id).catch(() => null) : null;
      if (doc && this.store.doc === before) {
        this.designId = want!.id;
        this.listed = true;
        this.savedDoc = doc;
        this.loadDoc(doc);
      }
    } else if (store.newerThere(this.designId)) {
      await this.changedElsewhere(this.designId);
    }
    store.setCurrent(this.designId);
    store.watch((id) => this.changedElsewhere(id));
    this.emit();
  }

  /** Another tab or device saved a design. If it is the open one and nothing here is waiting to be saved, show their version. */
  private async changedElsewhere(id: string) {
    if (id !== this.designId || this.store.doc !== this.savedDoc) return;
    const doc = await this.designs.load(id).catch(() => null);
    if (!doc || id !== this.designId || this.store.doc !== this.savedDoc) return;
    this.savedDoc = doc;
    const keep = this.store.selection.filter((s) => doc.nodes[s]);
    this.resetResults();
    this.store.load(doc);
    this.store.select(keep);
    toast('This design was changed in another window or on another device, so it now shows those changes.');
  }

  listDesigns(): Promise<DesignMeta[]> {
    return this.designs.list();
  }

  /** Opens a new design, leaving the one on screen saved in the list. Templates, files and blank designs all start this way. */
  async newDesign(doc: Doc | null, opts: { quiet?: boolean } = {}) {
    const leaving = this.hasWork ? this.store.doc.name : null;
    await this.flushSave();
    this.setMode('design');
    this.designId = newDesignId();
    this.listed = false;
    const next = doc ?? createDoc();
    // a template or file is saved straight away; a blank design once something is added
    this.savedDoc = doc ? null : next;
    this.loadDoc(next);
    this.designs.setCurrent(this.designId);
    if (doc) void this.flushSave();
    else if (this.saveInfo.state === 'pending' || this.saveInfo.state === 'failed') this.setSave('saved');
    if (leaving && !opts.quiet && this.saveInfo.state !== 'off') toast(`"${leaving}" is saved. Find it again in File, My designs.`);
  }

  async openDesign(id: string): Promise<boolean> {
    if (id === this.designId) return true;
    await this.flushSave();
    const doc = await this.designs.load(id).catch(() => null);
    if (!doc) {
      toast('That design could not be opened. It may have been deleted in another window.', 'error');
      return false;
    }
    this.setMode('design');
    this.designId = id;
    this.listed = true;
    this.savedDoc = doc;
    this.loadDoc(doc);
    this.designs.setCurrent(id);
    this.setSave('saved');
    return true;
  }

  async deleteDesign(id: string) {
    await this.designs.remove(id);
    if (id === this.designId) {
      this.designId = newDesignId();
      this.listed = false;
      const blank = createDoc();
      this.savedDoc = blank;
      this.loadDoc(blank);
      this.designs.setCurrent(this.designId);
      this.setSave('saved');
    }
  }

  /** Returns false if the browser would not store them (they still apply for this visit). */
  saveSettings(s: Settings): boolean {
    this.settings = s;
    const stored = saveSettings(s);
    this.viewport.snap = { move: s.snapMove, angle: s.snapAngle };
    this.viewport.applySnap();
    this.emit();
    return stored;
  }

  /** Runs an edit and shows a readable message if it fails. */
  tryApply<T>(label: string, fn: (d: Doc) => T): T | undefined {
    try {
      return this.store.apply(label, fn);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
      return undefined;
    }
  }

  // ------------------------------------------------------------------ modes

  /** Puts the open circuit, or its board, in the 3D design. */
  placeCircuit() { placeDialog(this); }

  setMode(mode: Mode) {
    if (this.mode === mode) return;
    this.attachOffer = null;
    this.cancelMount();
    this.stopTool();
    this.hideGrid();
    if (mode === 'simulate') this.cancelRoute();
    if (this.mode === 'circuit') this.circuits.stop();
    this.mode = mode;
    this.setFacePick(null);
    if (mode === 'simulate') {
      this.viewport.setMeasuring(false);
      const sim = simSetup(this.store.doc);
      if (!sim.body || !this.store.doc.nodes[sim.body]) {
        const doc = this.store.doc;
        const sel = this.store.selection.find((id) => doc.order.includes(id));
        const candidates = doc.order.filter((id) => {
          const n = doc.nodes[id];
          return n.visible && !(n.kind === 'part' && n.shape === 'hole');
        });
        const body = sel ?? (candidates.length === 1 ? candidates[0] : null);
        if (body) this.store.apply('Choose body to test', (d) => { d.sim = { ...DEFAULT_SIM, ...d.sim, body, fixed: [], loads: [] }; });
      }
    }
    this.refreshSimView();
    this.refreshRun();
    this.refreshPhysics();
    this.refreshDfmMarks();
    this.emit();
  }

  // ------------------------------------------------------------------ manufacturing checks

  private dfmKey(id: string): string {
    const doc = this.store.doc;
    const n = doc.nodes[id];
    return `${this.engine.innerKey(doc, id)}|${n.material}|${JSON.stringify(n.make ?? null)}|${n.component ? 'c' : ''}${n.hardware ? 'h' : ''}`;
  }

  private scheduleDfm() {
    clearTimeout(this.dfmTimer);
    this.dfmPending = true;
    this.dfmTimer = window.setTimeout(() => this.runDfm(), 350);
  }

  /** Checks the bodies that changed since the last check, a few at a time so the app stays responsive. */
  private runDfm() {
    const doc = this.store.doc;
    for (const id of [...this.dfmCache.keys()]) if (!doc.nodes[id] || doc.nodes[id].parent) this.dfmCache.delete(id);
    const start = performance.now();
    for (const id of doc.order) {
      const key = this.dfmKey(id);
      if (this.dfmCache.get(id)?.key === key) continue;
      if (performance.now() - start > 50) {
        this.dfmTimer = window.setTimeout(() => this.runDfm(), 0);
        return;
      }
      let report: DfmReport | null = null;
      try {
        report = checkBody(doc, this.engine, id);
      } catch (e) {
        console.warn('Manufacturing check failed', e);
      }
      this.dfmCache.set(id, { key, report });
    }
    this.dfmPending = false;
    const f = this.dfmFocus;
    if (f && !this.dfmReport(f.body)?.issues.some((i) => i.id === f.issue)) this.dfmFocus = null;
    this.refreshDfmMarks();
    this.emit();
  }

  dfmReport(id: string): DfmReport | null {
    return this.dfmCache.get(id)?.report ?? null;
  }

  dfmReports(): DfmReport[] {
    return this.store.doc.order.map((id) => this.dfmReport(id)).filter((r): r is DfmReport => !!r);
  }

  /** Problems (not notes) across the design. */
  dfmProblems(): { body: string; issue: string; severity: 'error' | 'warning' }[] {
    return this.dfmReports().flatMap((r) => r.issues
      .filter((i) => i.severity !== 'info')
      .map((i) => ({ body: r.body, issue: i.id, severity: i.severity as 'error' | 'warning' })));
  }

  /** Sets how a body is made; with nothing given, its material decides. */
  setMake(id: string, make?: MakeSetting) {
    this.tryApply('Change how it is made', (d) => { if (make) getNode(d, id).make = make; else delete getNode(d, id).make; });
  }

  fixDfm(body: string, issueId: string) {
    const fix = this.dfmReport(body)?.issues.find((i) => i.id === issueId)?.fix;
    if (!fix) return;
    if (this.tryApply(fix.label, (d) => { applyDfmFix(d, fix); return true; })) {
      this.dfmFocus = null;
      this.setStatus(`${fix.label}: ${fix.change}`);
    }
  }

  focusDfm(body: string, issue: string | null) {
    this.dfmFocus = issue ? { body, issue } : null;
    this.refreshDfmMarks();
    this.emit();
  }

  setDfmMarksShown(on: boolean) {
    this.showDfmMarks = on;
    storage.set('kerf.dfmMarks', on ? 'on' : 'off');
    this.refreshDfmMarks();
    this.emit();
  }

  /** Marks problems on the model: the picked one, or the selected body's. The rest keep their own colours. */
  private refreshDfmMarks() {
    if (!this.viewport) return;
    const doc = this.store.doc;
    if (this.mode !== 'design' || !this.showDfmMarks) return this.viewport.setDfmMarks([]);
    const selected = this.store.selection.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id))[0];
    const colour = { error: '#d93a3a', warning: '#e08a00', info: '#1f6fff' };
    const marks: { points: number[]; tris: number[]; color: string; size: number; opacity: number }[] = [];
    for (const r of this.dfmReports()) {
      if (!doc.nodes[r.body]?.visible) continue;
      const W = worldMatrix(doc, r.body);
      for (const i of r.issues) {
        const focused = this.dfmFocus?.body === r.body && this.dfmFocus.issue === i.id;
        if (!focused && (i.severity === 'info' || this.dfmFocus || r.body !== selected)) continue;
        const v = new Vector3();
        const toWorld = (local: number[]) => {
          const out: number[] = [];
          for (let k = 0; k + 2 < local.length; k += 3) {
            v.set(local[k], local[k + 1], local[k + 2]).applyMatrix4(W);
            out.push(v.x, v.y, v.z);
          }
          return out;
        };
        const spot = !i.points?.length && !i.tris?.length;
        marks.push({
          points: toWorld(spot ? i.at ?? [] : i.points ?? []), tris: toWorld(i.tris ?? []), color: colour[i.severity],
          size: spot ? (focused ? 16 : 12) : focused ? 7 : 5,
          opacity: focused ? 1 : 0.85,
        });
      }
    }
    this.viewport.setDfmMarks(marks);
  }

  // ------------------------------------------------------------------ run mode

  /** Works out what moves, at what speed, and shows it. Re-reads the geometry only when it changed. */
  refreshRun() {
    if (this.mode !== 'run') {
      this.viewport.setRunMode(false);
      return;
    }
    const doc = this.store.doc;
    const stamp = JSON.stringify([doc.order, doc.nodes, doc.joints ?? null, doc.links ?? null, pretends(doc)]);
    if (!this.run.read || stamp !== this.run.stamp) {
      this.run.read = analyzeMechanism(strip(doc).doc, this.engine);
      this.run.stamp = stamp;
    }
    const works = whatWorks(doc, this.engine, this.run.read);
    this.run.mech = works.mech;
    this.run.state = works.state;
    this.run.works = works;
    this.run.rate = playbackRate(doc.run?.playback, this.run.state);
    this.viewport.setRunMode(true);
    this.viewport.showRun(this.run.mech, this.run.state, this.run.rate, this.run.playing);
  }

  private editRun(label: string, fn: (r: RunSettings) => void) {
    this.tryApply(label, (d) => {
      d.run ??= { drives: {}, loads: {} };
      d.run.drives ??= {};
      d.run.loads ??= {};
      fn(d.run);
    });
  }

  /** Changes how a motor, fan or servo is driven. */
  setDrive(id: string, patch: Partial<DriveSetting>) {
    const name = this.store.doc.nodes[id]?.name ?? 'motor';
    const label = patch.power !== undefined ? `Wire ${name}` : `Set ${name}`;
    this.editRun(label, (r) => {
      r.drives[id] = { ...r.drives[id], ...patch };
    });
  }

  /** Sets the resisting torque on a turning body, N·m. */
  setLoad(id: string, nm: number) {
    this.editRun(`Load on ${this.store.doc.nodes[id]?.name ?? 'part'}`, (r) => {
      if (nm > 0) r.loads[id] = nm;
      else delete r.loads[id];
    });
  }

  setPlayback(v: 'auto' | number) {
    this.editRun('Playback speed', (r) => { r.playback = v; });
  }

  setRunPlaying(on: boolean) {
    this.run.playing = on;
    this.refreshRun();
    this.emit();
  }

  // ------------------------------------------------------------------ physics mode

  /** Builds the physics world for the design, or keeps the one running when only gravity or slow motion changed. */
  refreshPhysics() {
    const p = this.physics;
    if (this.mode !== 'physics') {
      this.viewport.setPhysicsMode(false);
      p.rig?.dispose();
      p.rig = null;
      p.world?.dispose();
      p.world = null;
      p.model = null;
      p.stamp = '';
      return;
    }
    this.viewport.setPhysicsMode(true);
    if (!p.engine) {
      if (!p.loading) {
        p.loading = true;
        import('./physics/world')
          .then(async (m) => {
            const R = await m.loadRapier();
            p.World = m.PhysicsWorld;
            p.engine = R;
            p.loading = false;
            p.error = null;
            this.refreshPhysics();
            this.emit();
          })
          .catch((e) => {
            p.loading = false;
            p.error = `The physics engine did not load (${e instanceof Error ? e.message : String(e)}). Check the connection and open Simulate again.`;
            console.error(e);
            this.emit();
          });
      }
      return;
    }
    const doc = this.store.doc;
    const set = physicsSettings(doc);
    const stamp = JSON.stringify([doc.order, doc.nodes, doc.run ?? null, set.floor, set.bodies, doc.joints ?? null, doc.links ?? null, pretends(doc), set.environment ?? 'grid', set.air ?? true, set.wind ?? null, hasCircuits(doc) ? doc.circuits!.map((c) => [c.id, c.parts, c.wires, c.code]) : 0]);
    if (!p.world || stamp !== p.stamp) this.buildPhysics(stamp);
    p.world?.setGravity(set.gravity);
    this.viewport.setPhysicsPlayback(p.playing, set.speed ?? 1);
  }

  private buildPhysics(stamp: string) {
    const p = this.physics;
    // stop drawing the old world before it is freed
    this.viewport.setPhysicsMode(false);
    this.viewport.setPhysicsMode(true);
    p.world?.dispose();
    p.world = null;
    p.model = null;
    p.stamp = stamp;
    p.rig?.dispose();
    p.rig = null;
    if (!p.engine || !p.World) return;
    try {
      p.model = buildPhysicsModel(this.store.doc, this.engine);
      p.world = new p.World(p.engine, p.model);
      p.world.setGravity(physicsSettings(this.store.doc).gravity);
      p.error = null;
      // the camera goes along with what flies or is blown along too
      p.model.driven ??= p.world.leader;
      p.rig = this.startCircuits(p.model, p.world);
      this.viewport.showPhysics(p.model, p.world, p.rig);
      // a machine with a throttle pedal waits for a foot on it
      if (this.pedals().up && !p.byItself) p.driving = true;
      this.viewport.setPhysicsFollow(p.follow);
      this.workControls();
    } catch (e) {
      p.error = `This design could not be set up for physics: ${e instanceof Error ? e.message : String(e)}`;
      console.error(e);
    }
  }

  /** Switches on the circuits that are in the design, so their code works its motors. */
  private startCircuits(model: PhysicsModel, world: PhysicsWorld): CircuitRig | null {
    const doc = this.store.doc;
    if (!hasCircuits(doc)) return null;
    const said = this.physics.said = new Map<string, string>();
    const rig = new CircuitRig(doc, model, world, { makeBoard, controls: this.circuits.controls, onSerial: (key, text) => { said.set(key, ((said.get(key) ?? '') + text).slice(-4000)); } });
    rig.load().then(() => { if (!rig.disposed) this.emit(); }).catch((e) => { console.error(e); this.physics.error = `The circuits could not start: ${e instanceof Error ? e.message : String(e)}`; this.emit(); });
    return rig;
  }

  /** The arrow key that presses a pedal of the machine, and what each pedal does. */
  pedals(): { up: boolean; down: boolean } {
    const does = (d: string) => !!this.physics.model?.joints.some((j) => j.pedal?.does === d);
    return { up: does('throttle'), down: does('brake') };
  }

  /** Starts again from the design's own pose. */
  restartPhysics() {
    if (this.mode !== 'physics' || !this.physics.engine) return;
    this.physics.driving = false;
    this.physics.byItself = false;
    this.buildPhysics(this.physics.stamp);
    this.emit();
  }

  setPhysicsPlaying(on: boolean) {
    this.physics.playing = on;
    this.viewport.setPhysicsPlayback(on, physicsSettings(this.store.doc).speed ?? 1);
    this.emit();
  }

  /** Whether a key works the machine that is running: an arrow for wheels, or a letter a joint is moved with. */
  worksMachine(key: string): boolean {
    const joints = this.physics.model?.joints ?? [], world = this.physics.world;
    if (world?.flight.crafts.length && FLY_KEYS.has(key)) return true;
    if (world?.flight.thrusters.length && (key === 'up' || key === 'down')) return true;
    if (this.physics.rig?.stick && ['up', 'down', 'left', 'right'].includes(key)) return true;
    if (key === 'left' || key === 'right') { if (world?.turnsBySides) return true; }
    if (key === 'up' || key === 'down') return this.pedals()[key] || joints.some((j) => j.drive?.rolls) || !!this.physics.model?.motors.some((m) => m.way && !m.wired);
    if (key === 'left' || key === 'right') return joints.some((j) => j.steer || j.knuckle);
    return joints.some((j) => j.drive?.keys?.includes(key));
  }

  /** Holds or lets go of a key or pad button that works the machine. */
  holdControl(key: string, down: boolean) {
    const p = this.physics;
    if (down === p.held.has(key)) return;
    if (down) p.held.add(key); else p.held.delete(key);
    const before = p.driving;
    if (down && (key === 'up' || key === 'down')) p.driving = true;
    if (down && !p.playing) this.setPhysicsPlaying(true);
    this.workControls();
    if (before !== p.driving) this.emit();
  }

  /** Lets go of everything, and with `byItself` hands the wheels back to the speeds set in the design. */
  releaseControls(byItself = false) {
    this.physics.held.clear();
    if (byItself) { this.physics.driving = false; this.physics.byItself = true; }
    this.workControls();
    if (byItself) this.emit();
  }

  private workControls() {
    const p = this.physics, c = p.world?.controls;
    if (!c) return;
    const on = (k: string) => (p.held.has(k) ? 1 : 0);
    c.drive = p.driving ? on('up') - on('down') : null;
    c.steer = on('right') - on('left');
    p.rig?.push(c.steer, on('up') - on('down'));
    c.keys.clear();
    for (const k of p.held) c.keys.add(k);
  }

  setPhysicsFollow(on: boolean) {
    this.physics.follow = on;
    this.viewport.setPhysicsFollow(on);
    this.emit();
  }

  /** Makes a part turn or slide on another, or fixes it there. */
  addJoint(spec: JointSpec) {
    const made = this.tryApply(isLink(spec) ? 'Connect moving parts' : 'Make a part move', (d) => addJointsTo(d, this.engine, [spec], true));
    if (!made) return;
    if (made.errors.length) toast(made.errors[0], 'error');
    else if (made.notes.length) this.setStatus(made.notes[0]);
  }

  /** Changes what joints do: their speed, drive, range or steering. */
  setJoints(ids: string[], label: string, fn: (j: Joint) => void) {
    this.tryApply(label, (d) => { for (const j of d.joints ?? []) if (ids.includes(j.id)) fn(j); });
  }

  /** Changes how fast one shaft turns another. */
  setLinkRatio(id: string, ratio: number) {
    this.tryApply('Change a ratio', (d) => {
      const l = d.links?.find((x) => x.id === id);
      if (l && ratio) { l.ratio = Math.sign(l.ratio || 1) * Math.abs(ratio); delete l.teeth; }
    });
  }

  removeJoints(ids: string[]) {
    this.tryApply('Remove a joint', (d) => { removeJoints(d, ids); });
  }

  private editPhysics(label: string, fn: (p: PhysicsSettings) => void) {
    this.tryApply(label, (d) => {
      d.physics = { ...DEFAULT_PHYSICS, ...d.physics, bodies: { ...(d.physics?.bodies ?? {}) } };
      fn(d.physics);
    });
  }

  /** Gravity in m/s², 0 (space) to 9.81 (Earth). */
  setGravity(g: number) {
    const v = Math.max(0, Math.min(30, g));
    this.editPhysics(v === 0 ? 'Turn gravity off' : 'Set gravity', (p) => { p.gravity = v; });
  }

  /** Lets parts move as their joints say with nothing in the design to drive them. */
  setPretend(on: boolean) {
    this.editPhysics(on ? 'Show the movement without the parts' : 'Move only what has a motor', (p) => { if (on) p.pretend = true; else delete p.pretend; });
  }

  /** Where it is tried out. The Moon and Mars bring their own gravity, and leaving them brings Earth's back. */
  setEnvironment(id: EnvironmentId) {
    this.editPhysics(`Simulate ${environmentInfo(id).where}`, (p) => {
      const was = environmentInfo(p.environment ?? 'grid'), now = environmentInfo(id);
      if (now.gravity !== was.gravity && Math.abs(p.gravity - was.gravity) < 0.005) p.gravity = now.gravity;
      if (id === 'grid') delete p.environment; else { p.environment = id; p.floor = true; }
    });
    if (this.mode === 'physics' && this.physics.world) this.viewport.lookAbout();
  }

  setAir(on: boolean) {
    this.editPhysics(on ? 'Let the air back in' : 'Take the air away', (p) => { if (on) delete p.air; else p.air = false; });
  }

  /** Wind in m/s, and which way it blows. */
  setWind(speed: number, to?: '+x' | '-x' | '+y' | '-y') {
    this.editPhysics(speed ? 'Set the wind' : 'Still the wind', (p) => {
      const way = to ?? p.wind?.to ?? '+x';
      if (speed > 0) p.wind = { speed: Math.min(40, speed), to: way }; else delete p.wind;
    });
  }

  setFloor(on: boolean) {
    this.editPhysics(on ? 'Add a floor' : 'Remove the floor', (p) => { p.floor = on; });
  }

  /** Slow motion: the fraction of real time it runs at. */
  setPhysicsSpeed(speed: number) {
    this.editPhysics('Slow motion', (p) => { p.speed = speed; });
  }

  /** How one body behaves in Physics. */
  setPhysicsBody(id: string, patch: Partial<PhysicsBodySetting>) {
    const name = this.store.doc.nodes[id]?.name ?? 'part';
    this.editPhysics(`Physics for ${name}`, (p) => {
      const next: PhysicsBodySetting = { ...p.bodies[id], ...patch };
      for (const k of Object.keys(next) as (keyof PhysicsBodySetting)[]) if (next[k] === undefined) delete next[k];
      if (Object.keys(next).length) p.bodies[id] = next;
      else delete p.bodies[id];
    });
  }

  private refreshSimView() {
    const sim = this.mode === 'simulate' ? simSetup(this.store.doc) : null;
    this.viewport.setSimMode(this.mode === 'simulate', sim?.body ?? null);
    this.viewport.showSimSetup(sim, { tint: !this.sim.result });
    if (this.mode !== 'simulate') this.viewport.showResults(null);
    else if (this.sim.result) this.showResult();
  }

  private showResult() {
    const r = this.sim.result;
    if (!r) return this.viewport.showResults(null);
    this.viewport.showResults(r, this.sim.deformed ? this.viewport.autoDeformScale(r) : 0);
  }

  // ------------------------------------------------------------------ modelling

  /** Adds a shape next to the existing parts, on top of the selected body, or through it for a hole. */
  addShape(shape: ShapeType, preset?: { params?: ShapeParams; name?: string }) {
    const doc = this.store.doc;
    const sel = this.store.selection.filter((id) => doc.order.includes(id));
    const target = sel.length === 1 ? sel[0] : null;
    // a gear added to a gear meshes with it; one added to a motor goes on its shaft
    const targetFeatures = shape === 'gear' && target && !preset ? roundFeatures(doc, target) : [];
    const targetGear = targetFeatures.find((f) => f.kind === 'gear');
    if (targetGear && !doc.nodes[target!].parent) {
      const z = targetGear.gear!.teeth;
      this.addMeshingGear(target!, z < 30 ? 2 * z : Math.max(10, Math.round(z / 2)));
      return;
    }
    const shaft = targetFeatures.find((f) => f.kind === 'shaft' && /shaft/i.test(f.label));
    const onShaft = !!shaft && !doc.nodes[target!].parent;
    const targetBox = target ? this.worldBox(target) : null;
    const scene = this.viewport.sceneBounds();
    let selectAfter: string[] = [];
    const id = this.tryApply(`Add ${shape}`, (d) => {
      // a gear for a small motor: finer teeth, so it suits the shaft
      const params = shape === 'hole' && targetBox ? { ...preset?.params, depth: Math.ceil(targetBox.getSize(new Vector3()).z + 2) }
        : onShaft ? { module: 1, teeth: 15, thickness: 6, ...preset?.params } : preset?.params;
      const nid = addPart(d, { shape, params, name: preset?.name });
      const local = this.engine.localSolid(d, nid);
      if (!local) return nid;
      const b = local.boundingBox();
      const half = new Vector3((b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2, (b.max[2] - b.min[2]) / 2);
      const centre = new Vector3((b.max[0] + b.min[0]) / 2, (b.max[1] + b.min[1]) / 2, (b.max[2] + b.min[2]) / 2);
      let pos: Vector3;
      if (targetBox && shape === 'hole') {
        pos = targetBox.getCenter(new Vector3()).sub(centre);
        selectAfter = [target!, nid];
      } else if (targetBox) {
        const c = targetBox.getCenter(new Vector3());
        pos = new Vector3(c.x, c.y, targetBox.max.z + half.z).sub(centre);
        selectAfter = [nid];
      } else {
        const x = scene.isEmpty() ? 0 : scene.max.x + 10 + half.x;
        pos = new Vector3(x, 0, half.z).sub(centre);
        selectAfter = [nid];
      }
      const r = (v: number) => Number(v.toFixed(3));
      setWorldTransform(d, nid, [r(pos.x), r(pos.y), r(pos.z)]);
      // a gear for a motor waits just past the end of its shaft, for Attach
      if (onShaft) placeOffTip(d, nid, shaft!, this.engine);
      return nid;
    });
    if (!id) return;
    this.store.select(selectAfter);
    if (shape === 'hole' && selectAfter.length === 2) {
      this.setStatus(`Hole placed through ${doc.nodes[target!]?.name}. Move it into place, then choose Cut.`);
    }
    if (onShaft) {
      const name = this.store.doc.nodes[id]?.name ?? 'the gear';
      this.attachOffer = { text: `Attach ${name} to the ${shaft!.label}?`, mover: id, run: (d) => autoConnect(d, id, target!, 'grip', this.engine) };
      this.setStatus(`${name} is ready to go on the shaft: click Attach to put it on, at the end of the shaft.`);
    }
  }

  /**
   * Adds a ready-made component: on top of the selected body, or beside the
   * design, standing on the ground.
   */
  addComponent(id: string, options: Record<string, string> = {}) {
    const doc = this.store.doc;
    const sel = this.store.selection.filter((s) => doc.order.includes(s));
    const targetBox = sel.length === 1 ? this.worldBox(sel[0]) : null;
    const scene = this.viewport.sceneBounds();
    // a motor added with a gear, pulley or wheel selected: its shaft goes into the selected part's bore
    const targetBore = sel.length === 1 && !doc.nodes[sel[0]].component
      && roundFeatures(doc, sel[0]).some((f) => f.kind === 'bore' || f.kind === 'gear');
    let offer = false;
    const nid = this.tryApply('Add component', (d) => {
      const top = insertComponent(d, id, options);
      const m = this.engine.worldSolid(d, top);
      if (!m) return top;
      const b = m.boundingBox();
      m.delete();
      // a motor for a gear: on top of it, offered to Attach
      offer = targetBore && roundFeatures(d, top).some((f) => f.kind === 'shaft' && /shaft/i.test(f.label));
      if (targetBox) {
        const c = targetBox.getCenter(new Vector3());
        dropAt(d, top, b, c.x, c.y, targetBox.max.z);
      } else {
        const half = (b.max[0] - b.min[0]) / 2;
        dropAt(d, top, b, scene.isEmpty() ? 0 : scene.max.x + 10 + half, 0, 0);
      }
      return top;
    });
    if (!nid) return;
    this.store.select([nid]);
    this.viewport.fitAll();
    if (offer) {
      const doc2 = this.store.doc;
      const name = doc2.nodes[nid]?.name ?? 'the motor', other = doc2.nodes[sel[0]]?.name ?? 'the part';
      this.attachOffer = { text: `Attach the shaft of ${name} to ${other}?`, mover: nid, run: (d) => autoConnect(d, nid, sel[0], 'grip', this.engine) };
      this.setStatus(`Added ${name}. Click Attach to put ${other} on its shaft.`);
      return;
    }
    this.setStatus(`Added ${this.store.doc.nodes[nid].name}. Its parts are listed under it in Parts: select one to change its size.`);
  }

  // ------------------------------------------------------------------ drawing grid

  /**
   * A flat 2D view from one of the standard views, with a grid for drawing and measuring:
   * an orthographic camera looking straight at it, which pans and zooms but does not turn.
   * With a part selected (in Design) the grid goes on the face of the part that looks back,
   * framed to fill the view; otherwise it covers the whole view, measured from the origin.
   */
  showGrid(view: GridView) {
    const doc = this.store.doc;
    const sel = this.store.selection.filter((id) => doc.nodes[id]);
    const body = sel.length && this.mode === 'design' ? topLevelOf(doc, sel[0]) : null;
    const bounds = this.viewport.sceneBounds();
    const plane = (body ? workPlaneFor(doc, this.engine, body, view) : null)
      ?? worldPlaneFor(view, bounds.isEmpty() ? null : { min: bounds.min.toArray(), max: bounds.max.toArray() });
    if (!this.view2d) this.before2d = { ortho: this.viewport.isOrtho, ground: this.viewport.groundGridVisible };
    this.view2d = view;
    this.viewport.setProjection(true);
    this.viewport.set2D(true);
    // the view's own grid replaces the ground grid, which would not line up with it
    this.viewport.setGroundGrid(false);
    this.workPlane = plane;
    this.viewport.setWorkGrid(plane);
    const box = plane.body ? this.worldBox(plane.body) : null;
    this.viewport.setView(view, true, box ?? undefined);
    const draw = this.mode === 'design' && !this.tool ? ' Line (L), Rectangle (R) and Circle (C) draw on it.' : '';
    if (plane.body) {
      this.setStatus(`${VIEW_TITLE[view]} view, flat, with a grid on ${plane.label}: ${spacingText(plane)}.${draw} Drag to pan, scroll to zoom; Esc or Home goes back to 3D.`);
    } else {
      this.setStatus(`${VIEW_TITLE[view]} view, flat: ${spacingText(plane)}, numbered in mm along ${viewAxes(view)} from the origin.${draw} Drag to pan, scroll to zoom; Esc or Home goes back to 3D.`);
    }
    this.emit();
  }

  /** Takes the grid away and goes back to the 3D view, if the view was flat. */
  hideGrid() {
    const was2d = this.view2d;
    if (was2d) {
      const before = this.before2d;
      this.view2d = null;
      this.before2d = null;
      this.viewport.set2D(false);
      if (before) {
        this.viewport.setProjection(before.ortho);
        this.viewport.setGroundGrid(before.ground);
      }
    }
    if (!this.workPlane && !was2d) return;
    this.workPlane = null;
    this.viewport.setWorkGrid(null);
    this.emit();
  }

  /** Keeps the grid on its face when the part changes, moves or becomes part of a cut. */
  private refreshWorkPlane() {
    const wp = this.workPlane;
    // a grid on a whole view stays where it is while the design changes
    if (!wp || !wp.body) return;
    const doc = this.store.doc;
    const body = doc.nodes[wp.body] ? topLevelOf(doc, wp.body) : null;
    const next = body && this.mode === 'design' ? workPlaneFor(doc, this.engine, body, wp.view) : null;
    this.workPlane = next;
    this.viewport.setWorkGrid(next);
  }

  // ------------------------------------------------------------------ building tools

  /** Starts a building tool, or stops it when it is already on. */
  startTool(kind: ToolKind, opts?: Record<string, unknown>) {
    if (this.tool?.kind === kind && !opts) return this.stopTool();
    if (this.mode !== 'design') this.setMode('design');
    this.stopTool();
    this.cancelRoute();
    this.cancelMount();
    let tool = this.tools.get(kind);
    if (!tool) {
      tool = TOOLS[kind](this);
      tool.ended = () => {
        if (this.tool !== tool) return;
        tool!.stop();
        this.tool = null;
        this.setStatus('');
      };
      this.tools.set(kind, tool);
    }
    if (opts) Object.assign(tool, opts);
    this.tool = tool;
    this.viewport.setTool(tool);
    tool.refresh?.();
    this.setStatus(tool.hint());
  }

  stopTool() {
    const t = this.tool;
    if (!t) return;
    this.tool = null;
    t.stop();
    this.viewport.setTool(null);
    this.setStatus('');
  }

  /**
   * Bend: the line being drawn in Draw or Pipe, the selected pipe or bent sheet, or
   * with neither, a new bent sheet to draw.
   */
  startBend() {
    if (this.tool?.bend) return this.tool.bend();
    if (this.tool?.kind === 'bend') return this.stopTool();
    if (this.store.selection.some((id) => bendableIn(this.store.doc, id).length)) return this.startTool('bend');
    this.startTool('draw', { startShape: 'sheet', startBend: false });
  }

  /** Esc while a tool is on: steps back, or ends the tool. */
  toolEscape() {
    if (!this.tool) return;
    if (!this.tool.back?.()) this.stopTool();
  }

  /**
   * Lines up the selected bodies with the first one selected: centred on it,
   * sides flush, or stacked on top. `axes` are 0, 1, 2 for X, Y, Z.
   */
  alignSelected(moves: Array<{ axis: number; how: AlignHow }>, label = 'Align') {
    const doc = this.store.doc;
    const sel = this.store.selection.filter((id) => doc.order.includes(id));
    if (sel.length < 2) {
      toast('Select the body to line up with first, then Shift-click the ones to move.');
      return;
    }
    const boxes = new Map<string, AlignBox>();
    for (const id of sel) {
      const b = this.worldBox(id);
      if (b) boxes.set(id, { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] });
    }
    let moved = 0;
    const ok = this.tryApply(label, (d) => { moved = alignBodies(d, boxes, sel[0], sel.slice(1), moves); return true; });
    if (!ok) return;
    const ref = doc.nodes[sel[0]]?.name ?? 'the first body';
    this.setStatus(moved ? `Lined ${moved === 1 ? this.store.doc.nodes[sel[1]].name : `${moved} bodies`} up with ${ref}.` : `Already lined up with ${ref}.`);
  }

  /** Connects the second selected body to the first by their best-matching shaft, hole or gear. */
  connectSelected(fit: Fit) {
    const doc = this.store.doc;
    const sel = this.store.selection.filter((id) => doc.order.includes(id));
    if (sel.length !== 2) {
      toast('Select two bodies: first the one that stays put, then (Shift-click) the one to move.');
      return;
    }
    let res: ReturnType<typeof autoConnect> | undefined;
    const ok = this.tryApply('Connect', (d) => { res = autoConnect(d, sel[1], sel[0], fit, this.engine); return true; });
    if (!ok || !res) return;
    this.setStatus(res.message);
    toast(res.warning ?? res.message, 'info', res.warning ? 8000 : 5000);
  }

  /**
   * Attach: connects every pair of parts that is roughly in place, among the
   * selected bodies (and what they go with) or in the whole design: pins into
   * holes and slots, pins through bar ends, gears onto shafts and into mesh.
   */
  attachParts() {
    const doc = this.store.doc;
    const scope = [...new Set(this.store.selection.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id)))];
    // a trial first, so nothing goes into the undo history when nothing is close
    let trial: ReturnType<typeof attachAll>;
    try {
      trial = attachAll(structuredClone(doc), this.engine, scope);
    } catch (e) {
      toast(`Could not attach them: ${(e as Error).message}`, 'error');
      return;
    }
    if (!trial.made.length) {
      const where = scope.length ? 'the selected parts' : 'the design';
      const msg = trial.already
        ? `Everything in ${where} that goes together is already attached (${trial.already}).`
        : `Nothing to attach in ${where}. Put a pin roughly over or in a hole, a slot or the end of a bar, a gear near a shaft or another gear, then try again.`;
      this.setStatus(msg);
      toast(trial.warnings[0] ?? msg, 'info', 7000);
      return;
    }
    const res = this.tryApply('Attach parts', (d) => attachAll(d, this.engine, scope));
    if (!res) return;
    const live = res.bodies.filter((id) => this.store.doc.nodes[id]);
    if (live.length) this.store.select(live);
    const head = `Attached ${res.made.length} ${res.made.length === 1 ? 'pair' : 'pairs'}.`;
    this.setStatus(`${head} ${res.made.join(' ')} Ctrl+Z undoes it.`);
    toast(res.warnings.length ? `${head} ${res.warnings.join(' ')}` : `${head} ${res.made.join(' ')}`, 'info', res.warnings.length ? 10000 : 7000);
  }

  /** Wraps a belt round the selected rollers, pulleys, wheels or motor shafts. */
  beltAround() {
    const doc = this.store.doc;
    const bodies = [...new Set(this.store.selection.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id)))];
    if (bodies.length < 2) {
      const msg = 'Select two or more rollers, pulleys or wheels on parallel axles (Shift+click to add), then choose Belt.';
      this.setStatus(msg);
      toast(msg, 'info', 7000);
      return;
    }
    const res = this.tryApply('Add belt', (d) => buildBelt(d, { bodies }));
    if (!res) return;
    this.store.select([res.id]);
    const name = (id: string) => this.store.doc.nodes[id]?.name ?? id;
    const inside = res.left.length ? ` ${res.left.map(name).join(', ')} ${res.left.length === 1 ? 'is' : 'are'} inside the loop, so the belt does not touch ${res.left.length === 1 ? 'it' : 'them'}.` : '';
    const msg = `Wrapped a belt round ${bodies.length - res.left.length} parts. In Run, turning one turns the rest; in Simulate it also carries what sits on it.${inside}`;
    this.setStatus(`${msg} Ctrl+Z undoes it.`);
    toast(msg, 'info', inside ? 10000 : 7000);
  }

  /**
   * After a body is moved: if it is close to a gear it could mesh with, or a shaft or
   * hole it could go on, offer to attach them with a button. Nothing moves until it is
   * clicked, so moving parts never changes the parts round them.
   */
  offerSnap(id: string) {
    this.attachOffer = null;
    if (this.settings.autoConnect && this.mode === 'design' && this.store.doc.nodes[id]) {
      const doc = this.store.doc;
      let snap: ReturnType<typeof nearSnap> = null;
      try { snap = nearSnap(doc, id); } catch { snap = null; }
      if (snap) {
        const s = snap;
        const name = doc.nodes[s.mover.body]?.name ?? 'the part';
        const text = s.kind === 'mesh' ? `Mesh ${name} with ${doc.nodes[s.target.body]?.name ?? 'the gear'}?` : `Attach ${name} to the ${s.target.label}?`;
        this.attachOffer = { text, mover: s.mover.body, run: (d) => connect(d, s.mover, s.target, snapFit(s), this.engine) };
      }
    }
    this.emit();
  }

  /** Attaches what the Attach button offers, in one undo step. */
  acceptAttach() {
    const offer = this.attachOffer;
    if (!offer) return;
    this.attachOffer = null;
    let res: ConnectResult | undefined;
    this.tryApply('Attach', (d) => { res = offer.run(d); return true; });
    if (!res) return this.emit();
    const r = res as ConnectResult;
    const body = r.body ?? offer.mover;
    if (this.store.doc.nodes[body]) this.store.select([body]);
    this.setStatus(`${r.message} Ctrl+Z undoes it.`);
    toast(r.warning ?? r.message, 'info', r.warning ? 8000 : 5000);
  }

  dismissAttach() {
    if (!this.attachOffer) return;
    this.attachOffer = null;
    this.emit();
  }

  /** Adds a gear that meshes with the selected one. */
  addMeshingGear(gear: string, teeth: number) {
    let res: ReturnType<typeof addMeshingGear> | undefined;
    const ok = this.tryApply('Add a meshing gear', (d) => { res = addMeshingGear(d, gear, teeth, { side: this.freeSide(gear) }); return true; });
    if (!ok || !res) return;
    this.store.select([res.id]);
    this.setStatus(`${res.result.message} Ratio ${teeth}:${(this.store.doc.nodes[gear] as { params?: { teeth?: number } }).params?.teeth ?? '?'}.`);
    if (res.result.warning) toast(res.result.warning, 'info', 7000);
  }

  /** The direction from a body towards the emptiest side of the design, for placing something beside it. */
  private freeSide(id: string): Vec3 {
    const box = this.worldBox(id);
    const all = this.viewport.sceneBounds();
    if (!box || all.isEmpty()) return [1, 0, 0];
    const c = box.getCenter(new Vector3()), sc = all.getCenter(new Vector3());
    const d = c.clone().sub(sc);
    d.z = 0;
    if (d.lengthSq() < 1) return [1, 0, 0];
    return Math.abs(d.x) >= Math.abs(d.y) ? [Math.sign(d.x), 0, 0] : [0, Math.sign(d.y), 0];
  }

  // ------------------------------------------------------------------ mount

  /**
   * Starts placing a component with Mount: it follows the pointer over flat
   * faces, and a click fastens it there. `existing` re-mounts a component that
   * is already in the design.
   */
  startMount(component: string, options: Record<string, string> = {}, existing: string | null = null) {
    const def = getComponent(component);
    const spec = mountSpecFor(component, options);
    if (!def || !spec) return;
    if (this.mode !== 'design') this.setMode('design');
    this.stopTool();
    this.cancelRoute();
    const engine = new GeometryEngine();
    let geometry;
    try {
      const doc = createDoc();
      const id = insertComponent(doc, component, options);
      const solid = engine.worldSolid(doc, id);
      if (!solid) return;
      geometry = toBufferGeometry(solid);
      solid.delete();
    } finally {
      engine.dispose();
    }
    const doc = this.store.doc;
    const exclude = existing ? [existing, ...(doc.nodes[existing]?.mount?.hardware ?? [])] : [];
    this.mounting = { component, options, existing, name: existing ? doc.nodes[existing].name : def.name };
    this.viewport.setMountPick({ spec, geometry, exclude, onPick: (t) => this.mountAt(t) });
    this.setStatus(`Click a flat face to mount the ${this.mounting.name} on. R turns it, F puts it on the far side of the plate, Esc stops.`);
  }

  cancelMount() {
    if (!this.mounting) return;
    this.mounting = null;
    this.viewport.setMountPick(null);
    this.setStatus('');
  }

  /** Mounts the component being placed at a face. Stays in placing mode when it cannot go there. */
  mountAt(target: MountTarget) {
    const m = this.mounting;
    if (!m) return;
    let report: ReturnType<typeof mountComponent> | undefined;
    const id = this.tryApply(`Mount ${m.name}`, (d) => {
      const cid = m.existing ?? insertComponent(d, m.component, m.options);
      report = mountComponent(d, this.engine, cid, target);
      return cid;
    });
    if (!id || !report) return;
    this.cancelMount();
    this.store.select([id]);
    this.setStatus(report.summary);
    for (const w of report.warnings) toast(w, 'info', 7000);
  }

  /** Takes a component's mount off: removes its screws and the holes Mount cut. */
  unmount(id: string) {
    const n = this.store.doc.nodes[id];
    if (!n?.mount) return;
    if (this.tryApply(`Remove mount of ${n.name}`, (d) => { unmountComponent(d, id); return true; })) {
      this.setStatus(`Removed the screws and holes that held ${n.name}. It stays where it was.`);
    }
  }

  /** Changes a component's options (size, gearbox...) where it is. A mounted one is mounted again with screws to suit. */
  changeComponent(id: string, options: Record<string, string>) {
    const n = this.store.doc.nodes[id];
    if (!n?.component) return;
    let report: ReturnType<typeof rebuildComponent> = null;
    const ok = this.tryApply(`Change ${n.name}`, (d) => { report = rebuildComponent(d, this.engine, id, options); return true; });
    if (!ok) return;
    const r = report as ReturnType<typeof rebuildComponent>;
    this.setStatus(r ? r.summary : `Changed to ${this.store.doc.nodes[id].name}.`);
    for (const w of r?.warnings ?? []) toast(w, 'info', 7000);
  }

  // ------------------------------------------------------------------ cost

  /** The cost, lead time and carbon estimate for the design as it is, worked out again only when something changed. */
  costReport(): CostReport {
    const doc = this.store.doc;
    const m = this.costMemo;
    if (m && m.doc === doc && m.q === this.quantity && m.dfm === this.dfmPending && m.evaluated === this.evalResult) return m.report;
    const report = estimateCost(doc, this.engine, this.quantity, {
      solids: this.evalResult?.bodies,
      dfm: (id) => this.dfmReport(id),
    });
    this.costMemo = { doc, q: this.quantity, dfm: this.dfmPending, evaluated: this.evalResult, report };
    return report;
  }

  setQuantity(q: number) {
    if (q === this.quantity) return;
    this.quantity = q;
    storage.set('kerf.qty', String(q));
    this.emit();
  }

  setCostOpen(open: boolean) {
    this.costOpen = open;
    storage.set('kerf.cost', open ? 'open' : 'closed');
    this.emit();
  }

  /** The bill of materials with the estimate, as a CSV file. */
  exportCostCsv() {
    const r = this.costReport();
    void this.saveFile(`${fileBase(this.store.doc)}-bom-${r.quantity}.csv`, new Blob([costCsv(r)], { type: 'text/csv' }));
  }

  // ------------------------------------------------------------------ route

  /** Starts Route: the next two clicks on bodies are the cable's ends. */
  startRoute() {
    if (this.routing) return;
    // cables are picked on the parts where they stand, so Run steps back to Design until the cable is in
    const back = this.mode === 'run' ? 'run' : null;
    if (this.mode !== 'design') this.setMode('design');
    this.cancelMount();
    this.stopTool();
    this.routing = { cable: this.cable, first: null, back };
    this.viewport.setRoutePick((p) => this.routePick(p));
    this.setStatus(this.routeHint());
  }

  cancelRoute() {
    if (!this.routing) return;
    const back = this.routing.back;
    this.routing = null;
    this.viewport.setRoutePick(null);
    this.setStatus('');
    if (back && this.mode === 'design') this.setMode(back);
  }

  /** What to click next while routing. */
  routeHint(): string {
    const r = this.routing;
    if (!r) return '';
    const c = cableType(r.cable);
    if (!r.first) {
      return c.kind === 'wire'
        ? 'Route: click a battery, then the motor it powers (or any two parts). Esc stops.'
        : `Route: click the port the ${c.name} starts from. Esc stops.`;
    }
    const n = this.store.doc.nodes[r.first.body]?.name ?? 'the first part';
    return `Route from ${n}: now click where it ends. Esc stops.`;
  }

  setRouteCable(id: string) {
    cableType(id);
    this.cable = id;
    storage.set('kerf.cable', id);
    if (this.routing) {
      this.routing.cable = id;
      this.setStatus(this.routeHint());
    } else this.emit();
  }

  private routePick(pick: RoutePoint) {
    const r = this.routing;
    if (!r) return;
    // a part that turns cannot hold a cable: a wire goes to its motor, anything else picks again
    let p = pick;
    try {
      const end = cableEnd(this.store.doc, this.engine, pick.body, r.cable);
      if (end.body !== pick.body) {
        p = { ...pick, body: end.body };
        toast(end.note!, 'info');
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'info');
      return;
    }
    if (!r.first) {
      r.first = p;
      this.viewport.setRouteMarker(p.point);
      this.setStatus(this.routeHint());
      return;
    }
    if (p.body === r.first.body) {
      toast('Click a different part for the other end.', 'info');
      return;
    }
    const a = r.first;
    const cable = cableType(r.cable);
    const doc = this.store.doc;
    // wires snap to battery and motor terminals; anything else starts where it was clicked
    const snaps = (id: string) => cable.kind === 'wire' && componentIsElectric(doc, id);
    const req: RouteRequest = {
      from: a.body, to: p.body, cable: cable.id,
      ...(snaps(a.body) ? {} : { fromPoint: a.point, fromDir: a.normal }),
      ...(snaps(p.body) ? {} : { toPoint: p.point, toDir: p.normal }),
    };
    this.cancelRoute();
    this.setStatus(`Routing the ${cable.name}…`);
    // let the status show before the search, which takes a moment
    setTimeout(() => this.applyRoute(`Route ${cable.name}`, (d) => routeCable(d, this.engine, req)), 30);
  }

  /** Routes a cable again (after its ends moved), or with another cable type. */
  reroute(id: string, cable?: string) {
    const n = this.store.doc.nodes[id];
    if (!n?.route) return;
    this.setStatus(`Routing ${n.name} again…`);
    setTimeout(() => this.applyRoute(cable ? `Change ${n.name} to ${cableType(cable).name}` : `Route ${n.name} again`, (d) => rerouteCable(d, this.engine, id, cable)), 30);
  }

  private applyRoute(label: string, fn: (d: Doc) => RouteReport) {
    let report: RouteReport | undefined;
    const ok = this.tryApply(label, (d) => { report = fn(d); return true; });
    if (!ok || !report) {
      this.setStatus('');
      return;
    }
    // the first cable: its Properties describe the pair
    this.store.select(report.routes.slice(0, 1).map((r) => r.id));
    const notes = report.routes.some((r) => r.notes.length);
    this.setStatus(routeSummary(this.store.doc, report) + (notes ? ' The notes are in Properties.' : ''));
    for (const r of report.routes) for (const note of r.notes) toast(`${r.name}: ${note}`, 'info', 8000);
  }

  /** Applies a suggested gearbox, coupling or gear stage. */
  applySuggestion(id: string, suggestion: string) {
    const n = this.store.doc.nodes[id];
    if (!n) return;
    let res: ReturnType<typeof applySuggestion> | undefined;
    const ok = this.tryApply(`Add to ${n.name}`, (d) => { res = applySuggestion(d, this.engine, id, suggestion); return true; });
    if (!ok || !res) return;
    if (res.added.length) this.store.select(res.added);
    this.setStatus(res.summary);
    for (const w of res.warnings) toast(w, 'info', 7000);
  }

  worldBox(id: string): Box3 | null {
    const m = this.engine.worldSolid(this.store.doc, id);
    if (!m) return null;
    try {
      const b = m.boundingBox();
      return new Box3(new Vector3(...b.min), new Vector3(...b.max));
    } finally {
      m.delete();
    }
  }

  combineSelected(op: CombineOp) {
    const sel = this.store.selection;
    if (sel.length < 2) {
      toast(op === 'subtract'
        ? 'Select the body to cut first, then shift-click the cutting tools.'
        : 'Select two or more bodies (shift-click to add to the selection).');
      return;
    }
    this.combineBodies(op, sel);
  }

  /** Joins, cuts or intersects bodies (the first is the one cut from) and says how it went. */
  combineBodies(op: CombineOp, ids: string[]): string | null {
    const doc = this.store.doc;
    const label = op === 'union' ? 'Join' : op === 'subtract' ? `Cut ${getNode(doc, ids[0]).name}` : 'Intersect';
    let res: CombineResult | undefined;
    const id = this.tryApply(label, (d) => { res = combineBodies(d, this.engine, op, ids); return res.id; });
    if (!id || !res) return null;
    this.store.select([id]);
    this.setStatus(res.message);
    if (res.warning) toast(res.warning, 'info', 9000);
    else toast(res.message, 'info', 4000);
    return id;
  }

  patternSelected(type: 'linear' | 'circular') {
    const sel = this.store.selection;
    if (!sel.length) {
      toast('Select the bodies to pattern first.');
      return;
    }
    const box = this.selectionBox();
    const size = box ? box.getSize(new Vector3()) : new Vector3(20, 20, 20);
    const spec: PatternSpec = type === 'linear'
      ? { type, count: 3, step: [Number((size.x + 10).toFixed(2)), 0, 0] }
      : { type, count: 6, axis: 'z', angle: 360 };
    const id = this.tryApply('Pattern', (d) => createPattern(d, sel, spec, type === 'linear' ? undefined : [0, 0, 0]));
    if (id) this.store.select([id]);
  }

  private selectionBox(): Box3 | null {
    const box = new Box3();
    for (const id of this.store.selection) {
      const b = this.worldBox(id);
      if (b) box.union(b);
    }
    return box.isEmpty() ? null : box;
  }

  /** Moves the selected bodies straight down (or up) so they stand on the ground. */
  dropSelected() {
    const doc = this.store.doc;
    const sel = this.store.selection.filter((id) => doc.order.includes(id));
    if (!sel.length) return;
    const lifts = new Map<string, number>();
    for (const id of sel) {
      const b = this.worldBox(id);
      if (b && Math.abs(b.min.z) > 1e-6) lifts.set(id, -b.min.z);
    }
    if (!lifts.size) {
      this.setStatus('Already on the ground.');
      return;
    }
    this.tryApply('Drop to the ground', (d) => {
      for (const [id, dz] of lifts) {
        const n = d.nodes[id];
        n.position = [n.position[0], n.position[1], Math.round((n.position[2] + dz) * 1e4) / 1e4];
      }
      return true;
    });
  }

  deleteSelected() {
    const sel = this.store.selection;
    if (!sel.length) return;
    const doc = this.store.doc;
    const label = sel.length === 1 ? getNode(doc, sel[0]).name : `${sel.length} items`;
    this.tryApply(`Delete ${label}`, (d) => deleteNodes(d, sel));
  }

  duplicateSelected() {
    const sel = this.store.selection;
    if (!sel.length) return;
    const ids = this.tryApply('Duplicate', (d) => sel.map((id) => duplicate(d, id, [10, 0, 0])));
    if (ids) this.store.select(ids);
  }

  ungroupSelected() {
    const sel = this.store.selection;
    if (sel.length !== 1) {
      toast('Select one combined body or pattern to ungroup.');
      return;
    }
    const ids = this.tryApply(`Ungroup ${getNode(this.store.doc, sel[0]).name}`, (d) => ungroup(d, sel[0]));
    if (ids) this.store.select(ids);
  }

  toggleVisible(id: string) {
    const n = this.store.doc.nodes[id];
    if (n) this.tryApply(n.visible ? `Hide ${n.name}` : `Show ${n.name}`, (d) => updateNode(d, id, { visible: !n.visible }));
  }

  /** Shows only these bodies (the whole bodies they are part of), or every body again with null. */
  isolate(ids: string[] | null) {
    const doc = this.store.doc;
    const keep = ids ? new Set(ids.filter((id) => doc.nodes[id]).map((id) => topLevelOf(doc, id))) : null;
    this.tryApply(keep ? 'Show only the selection' : 'Show all', (d) => {
      for (const id of d.order) d.nodes[id].visible = keep ? keep.has(id) : true;
      return true;
    });
  }

  /** Shows or hides several top-level bodies at once (a browser folder's eye). */
  setVisible(ids: string[], visible: boolean) {
    if (!ids.length) return;
    this.tryApply(visible ? 'Show' : 'Hide', (d) => {
      for (const id of ids) if (d.nodes[id] && !d.nodes[id].parent) d.nodes[id].visible = visible;
      return true;
    });
  }

  /** Checks the visible bodies against each other, once the page has said so: a big machine takes a few seconds. */
  checkFit() {
    toast('Checking what touches what…', 'info', 1500);
    requestAnimationFrame(() => window.setTimeout(() => this.runCheckFit(), 20));
  }

  /** Highlights overlaps between visible bodies. */
  private runCheckFit() {
    const doc = this.store.doc;
    const ids = doc.order.filter((id) => {
      const n = doc.nodes[id];
      return n.visible && !(n.kind === 'part' && n.shape === 'hole');
    });
    if (ids.length < 2) {
      toast('Check fit needs at least two separate bodies.');
      return;
    }
    // a machine: what hits as it moves, and whether its parts fit their shafts, count too
    const machine = isMachine(doc, ids) ? checkBuild(doc, this.engine, ids, { ms: 5000 }) : null;
    const hits: { a: string; b: string; volume: number }[] = machine ? machine.clashes.filter((c) => !c.when) : findInterference(doc, this.engine, ids);
    const { Manifold } = kernel();
    const shapes = hits.map((hit) => {
      const a = this.engine.worldSolid(doc, hit.a)!, b = this.engine.worldSolid(doc, hit.b)!;
      const both = Manifold.intersection([a, b]);
      const geometry = toBufferGeometry(both);
      a.delete(); b.delete(); both.delete();
      return { geometry };
    });
    this.viewport.showHighlights(shapes);
    if (machine) {
      const found = [...machine.clashes.map((c) => c.text), ...machine.problems];
      const rest = machine.cut ? ' There are too many parts to look at all of them in one go: hide some and check again.' : '';
      if (!found.length) toast(`Nothing passes through anything else, as drawn or as it moves, and everything fits its shaft.${rest}`, 'info', 7000);
      else listDialog({ title: `${found.length} ${found.length === 1 ? 'thing stops' : 'things stop'} this being built`, items: found, note: `${shapes.length ? 'Close this to see the overlaps marked in the view.' : ''}${rest}`.trim() }).then(() => window.setTimeout(() => this.viewport.showHighlights([]), 7000));
      if (found.length) return;
    } else if (!hits.length) toast('No overlaps between visible bodies.');
    else {
      const list = hits.map((x) => `${doc.nodes[x.a].name} and ${doc.nodes[x.b].name} (${x.volume.toFixed(1)} mm³)`).join('; ');
      toast(`Overlap: ${list}`, 'error', 7000);
    }
    window.setTimeout(() => this.viewport.showHighlights([]), 7000);
  }

  // ------------------------------------------------------------------ files

  private exportBodies(): ExportBody[] {
    const doc = this.store.doc;
    const isHole = (id: string) => doc.nodes[id].kind === 'part' && (doc.nodes[id] as { shape?: string }).shape === 'hole';
    const sel = this.store.selection.filter((id) => doc.order.includes(id) && !isHole(id));
    const ids = sel.length ? sel : doc.order.filter((id) => doc.nodes[id].visible && !isHole(id));
    const out: ExportBody[] = [];
    for (const id of ids) {
      const solid = this.evalResult?.bodies.get(id);
      if (solid) out.push({ id, name: doc.nodes[id].name, solid });
    }
    return out;
  }

  async exportAs(format: 'stl' | '3mf' | 'obj' | 'glb') {
    const bodies = this.exportBodies();
    if (!bodies.length) {
      toast('Nothing to export yet.');
      return;
    }
    const doc = this.store.doc;
    const blob = format === 'stl' ? toSTL(doc, bodies) : format === '3mf' ? to3MF(doc, bodies) : format === 'obj' ? toOBJ(doc, bodies) : await toGLB(doc, bodies);
    const name = `${fileBase(doc)}.${format}`;
    if (__ARTIFACT__) {
      // Inside Claude only some file types may be saved, so the model goes in a zip.
      const zip = zipStore([{ name, data: new Uint8Array(await blob.arrayBuffer()) }]);
      if (!(await saveToViewer(`${fileBase(doc)}-${format}.zip`, zip))) return;
    } else {
      download(blob, name);
    }
    toast(`Exported ${bodies.length} bod${bodies.length === 1 ? 'y' : 'ies'} as ${format.toUpperCase()}.`);
  }

  /** Saves a file the user made: a download on the website; inside Claude, one they confirm, in a zip unless Claude takes its type. */
  async saveFile(name: string, blob: Blob): Promise<boolean> {
    if (__ARTIFACT__) {
      if (/\.(csv|zip)$/.test(name)) return saveToViewer(name, blob);
      const zip = zipStore([{ name, data: new Uint8Array(await blob.arrayBuffer()) }]);
      return saveToViewer(`${name.replace(/\.[^.]+$/, '')}.zip`, zip);
    }
    download(blob, name);
    return true;
  }

  async save() {
    const json = docFile(this.store.doc);
    if (__ARTIFACT__) {
      // .kerf is not among the file types Claude lets a page save; the file is the same JSON.
      if (await saveToViewer(`${fileBase(this.store.doc)}.kerf.json`, json)) toast('Design saved.');
      return;
    }
    download(new Blob([json], { type: 'application/json' }), `${fileBase(this.store.doc)}.kerf`);
  }

  open() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.kerf,.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const doc = docFromFile(await file.text());
        if (!doc) throw new Error('bad');
        await this.newDesign(doc, { quiet: true });
        toast(`Opened ${doc.name}. It is now in My designs.`);
      } catch {
        toast('That file is not a Kerf design.', 'error');
      }
    };
    input.click();
  }

  private resetResults() {
    this.sim.result = null;
    this.sim.outdated = false;
    this.sim.error = null;
    this.viewport.showResults(null);
  }

  /** Shows a document in place of the current one. Use newDesign or openDesign, which also keep the list of designs. */
  private loadDoc(doc: Doc) {
    this.circuits.reset();
    this.resetResults();
    this.store.load(doc);
    this.assistant.reset();
    this.viewport.fitAll();
  }

  /** True when there is something on screen. */
  get hasWork(): boolean {
    return Object.keys(this.store.doc.nodes).length > 0 || !!this.store.doc.circuits?.length;
  }

  rename(name: string) {
    const n = name.trim();
    if (n && n !== this.store.doc.name) this.store.apply('Rename design', (d) => { d.name = n; });
  }

  // ------------------------------------------------------------------ simulation

  private editSim(label: string, fn: (sim: NonNullable<Doc['sim']>) => void) {
    this.tryApply(label, (d) => {
      const sim = structuredClone(d.sim ?? DEFAULT_SIM);
      fn(sim);
      d.sim = sim;
    });
  }

  setSimBody(id: string | null) {
    this.editSim('Choose body to test', (s) => {
      if (s.body !== id) { s.fixed = []; s.loads = []; }
      s.body = id;
    });
  }

  setFacePick(kind: 'fixed' | 'load' | null) {
    this.facePick = kind;
    this.viewport.setFacePick(kind);
    if (kind) this.setStatus(kind === 'fixed' ? 'Click flat faces that are bolted, clamped or supported. Press Esc when done.' : 'Click the flat face the force acts on. Press Esc when done.');
    else this.setStatus('');
  }

  private addFixed(face: PlanarFace) {
    const ref = toFaceRef(face);
    const sim = simSetup(this.store.doc);
    if (sim.fixed.some((f) => f.normal.join() === ref.normal.join() && Math.abs(f.offset - ref.offset) < 1e-3)) return;
    this.editSim('Add fixed face', (s) => s.fixed.push(ref));
  }

  private addLoad(face: PlanarFace) {
    const sim = simSetup(this.store.doc);
    if (!sim.body) return;
    const w = describeFace(face, worldMatrix(this.store.doc, sim.body));
    const r = (v: number) => (Math.abs(v) < 1e-6 ? 0 : Number(v.toFixed(1)));
    const force: Vec3 = [r(-w.normal[0] * 100), r(-w.normal[1] * 100), r(-w.normal[2] * 100)];
    this.editSim('Add load', (s) => s.loads.push({ face: toFaceRef(face), force }));
  }

  removeFixed(i: number) { this.editSim('Remove fixed face', (s) => s.fixed.splice(i, 1)); }
  removeLoad(i: number) { this.editSim('Remove load', (s) => s.loads.splice(i, 1)); }
  setLoadForce(i: number, force: Vec3) { this.editSim('Change load', (s) => { s.loads[i].force = force; }); }
  setResolution(r: SimResolution) { this.editSim('Change mesh resolution', (s) => { s.resolution = r; }); }

  setDeformed(on: boolean) {
    this.sim.deformed = on;
    this.showResult();
    this.emit();
  }

  async runSim(signal?: AbortSignal): Promise<SimResult> {
    if (this.sim.running) throw new SimError('A stress test is already running.');
    const ctrl = new AbortController();
    signal?.addEventListener('abort', () => ctrl.abort(), { once: true });
    this.setFacePick(null);
    this.sim = { ...this.sim, running: ctrl, progress: 0, stage: 'Meshing', error: null, outdated: false };
    this.emit();
    try {
      // let the UI paint the running state before meshing blocks the thread briefly
      await new Promise((r) => setTimeout(r, 30));
      const result = await runSimulation(this.store.doc, this.engine, (p, stage) => {
        this.sim.progress = p;
        this.sim.stage = stage;
        this.emit();
      }, ctrl.signal);
      this.sim.result = result;
      this.refreshSimView();
      return result;
    } catch (e) {
      const msg = e instanceof DOMException && e.name === 'AbortError' ? 'Stress test stopped.' : e instanceof Error ? e.message : String(e);
      this.sim.error = msg;
      throw e instanceof SimError ? e : new SimError(msg);
    } finally {
      this.sim.running = null;
      this.emit();
    }
  }

  runSimFromUI() {
    this.runSim().catch(() => { /* shown in the panel */ });
  }

  cancelSim() {
    this.sim.running?.abort();
  }
}
