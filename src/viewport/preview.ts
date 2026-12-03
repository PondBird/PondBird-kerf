import {
  AmbientLight, Box3, Color, DirectionalLight, EdgesGeometry, HemisphereLight, LineBasicMaterial, LineSegments, Mesh,
  MeshStandardMaterial, NeutralToneMapping, PerspectiveCamera, Scene, SRGBColorSpace, Vector3, WebGLRenderer,
} from 'three';
import type { Manifold } from 'manifold-3d';
import { toBufferGeometry } from '../core/analysis';

/** A small still picture of one solid, drawn on demand (no animation loop). */
export class SolidPreview {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(30, 1, 0.1, 100000);
  private object: { mesh: Mesh; edges: LineSegments } | null = null;

  /** Throws when WebGL is not available. */
  constructor(width: number, height: number) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.camera.aspect = width / height;
    this.camera.up.set(0, 0, 1);
    this.scene.add(new HemisphereLight(0xffffff, 0x9aa3aa, 1.1), new AmbientLight(0xffffff, 0.25));
    const sun = new DirectionalLight(0xffffff, 1.5);
    sun.position.set(1, -1.3, 2);
    const fill = new DirectionalLight(0xdfe6ff, 0.5);
    fill.position.set(-2, 1.5, 0.6);
    this.scene.add(sun, fill);
  }

  show(solid: Manifold, color: string) {
    this.clear();
    const geometry = toBufferGeometry(solid);
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: new Color(color), metalness: 0.25, roughness: 0.55 }));
    const edges = new LineSegments(new EdgesGeometry(geometry, 28), new LineBasicMaterial({ color: 0x1b2a44, transparent: true, opacity: 0.55 }));
    this.scene.add(mesh, edges);
    this.object = { mesh, edges };
    const box = new Box3().setFromObject(mesh);
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 1);
    const dir = new Vector3(1, -1.25, 0.9).normalize();
    const dist = radius / Math.sin((this.camera.fov * Math.PI) / 360) * 1.02;
    this.camera.position.copy(centre).addScaledVector(dir, dist);
    this.camera.near = dist / 100;
    this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(centre);
    this.renderer.render(this.scene, this.camera);
  }

  private clear() {
    if (!this.object) return;
    const { mesh, edges } = this.object;
    this.scene.remove(mesh, edges);
    mesh.geometry.dispose();
    (mesh.material as MeshStandardMaterial).dispose();
    edges.geometry.dispose();
    (edges.material as LineBasicMaterial).dispose();
    this.object = null;
  }

  dispose() {
    this.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
