/**
 * The grid on the ground: squares that go on in every direction and get larger
 * or smaller with the zoom, always in tens (0.5, 5, 50, 500 mm …), so it is
 * there under a 5 mm clip and a 5 m car alike. It fades out into the distance.
 */
import { Color, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial, Vector2, type Vector3 } from 'three';

const VERTEX = /* glsl */ `
varying vec2 at;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  at = w.xy;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAGMENT = /* glsl */ `
varying vec2 at;
uniform float unit;
uniform vec2 middle;
uniform float reach;
uniform vec3 minor;
uniform vec3 major;
uniform vec3 axisX;
uniform vec3 axisY;

// how much of the pixel a line every "every" mm covers, along x and along y
vec2 lines(vec2 px, float every) {
  vec2 off = abs(fract(at / every - 0.5) - 0.5) * every;
  return 1.0 - clamp(off / px, 0.0, 1.0);
}

void main() {
  // millimetres to a pixel, across the lines of each direction
  vec2 px = max(vec2(length(vec2(dFdx(at.x), dFdy(at.x))), length(vec2(dFdx(at.y), dFdy(at.y)))), 1e-9);
  float a = 0.0;
  vec3 c = minor;
  float every = unit * 0.1;
  for (int i = 0; i < 4; i++) {
    // lines too close together to tell apart are left out; those far apart are the stronger ones
    vec2 gap = every / px;
    vec2 seen = smoothstep(vec2(4.0), vec2(11.0), gap), strong = smoothstep(vec2(45.0), vec2(120.0), gap);
    vec2 on = lines(px, every) * seen * mix(vec2(0.62), vec2(0.95), strong);
    float most = max(on.x, on.y);
    if (most > a) { a = most; c = mix(minor, major, on.x > on.y ? strong.x : strong.y); }
    every *= 10.0;
  }
  vec2 axis = (1.0 - clamp(abs(at) / px, 0.0, 1.0)) * 0.6;
  if (axis.y > a * 0.5 && axis.y > 0.02) { a = max(a, axis.y); c = axisX; }
  if (axis.x > a * 0.5 && axis.x > 0.02 && axis.x >= axis.y) { a = max(a, axis.x); c = axisY; }
  a *= 1.0 - smoothstep(0.45, 1.0, length(at - middle) / reach);
  if (a < 0.004) discard;
  gl_FragColor = vec4(c, a);
  #include <colorspace_fragment>
}`;

/** The spacing of the finer lines, mm: the smallest of 0.5, 5, 50 … at least 6 pixels apart. */
export function gridUnit(mmPerPixel: number): number {
  if (!(mmPerPixel > 0) || !Number.isFinite(mmPerPixel)) return 5;
  return 5 * 10 ** Math.max(-3, Math.ceil(Math.log10((6 * mmPerPixel) / 5) - 1e-9));
}

/** How far the grid goes before it has faded out, mm: well past what is seen and past the design. */
export const gridReach = (seenHeight: number, design: number) => Math.max(400, 4 * seenHeight, 1.5 * design);

export class GroundGrid extends Mesh<PlaneGeometry, ShaderMaterial> {
  /** The finer lines' spacing in the last picture drawn, mm; the stronger ones are ten times as far apart. */
  unit = 5;

  constructor(colors: { minor: Color; major: Color; axisX: Color; axisY: Color }) {
    super(new PlaneGeometry(2, 2), new ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, side: DoubleSide, toneMapped: false,
      uniforms: {
        unit: { value: 5 }, middle: { value: new Vector2() }, reach: { value: 400 },
        minor: { value: colors.minor }, major: { value: colors.major }, axisX: { value: colors.axisX }, axisY: { value: colors.axisY },
      },
    }));
    this.renderOrder = -2;
    this.frustumCulled = false;
  }

  /** Fits it to a view: what it looks at, how tall what it sees is there, and how much a pixel is. */
  fit(target: Vector3, seenHeight: number, mmPerPixel: number, design: number) {
    const u = this.material.uniforms, reach = gridReach(seenHeight, design);
    this.unit = u.unit.value = gridUnit(mmPerPixel);
    u.reach.value = reach;
    (u.middle.value as Vector2).set(target.x, target.y);
    this.position.set(target.x, target.y, 0);
    this.scale.set(reach, reach, 1);
    this.updateMatrixWorld(true);
    return reach;
  }
}
