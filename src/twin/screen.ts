/** A small one-colour screen, as the graphics libraries draw on it: dots, lines, boxes, circles and 5 x 7 letters. */
const FONT = `0000000000 00005F0000 0007000700 147F147F14 242A7F2A12 2313086462 3649562050 0008070300 001C224100 0041221C00 2A1C7F1C2A 08083E0808 0080703000 0808080808 0000606000 2010080402
3E5149453E 00427F4000 7249494946 2141494D33 1814127F10 2745454539 3C4A494931 4121110907 3649494936 464949291E 0000140000 0040340000 0008142241 1414141414 0041221408 0201590906
3E415D594E 7C1211127C 7F49494936 3E41414122 7F4141413E 7F49494941 7F09090901 3E41415173 7F0808087F 00417F4100 2040413F01 7F08142241 7F40404040 7F021C027F 7F0408107F 3E4141413E
7F09090906 3E4151215E 7F09192946 2649494932 03017F0103 3F4040403F 1F2040201F 3F4038403F 6314081463 0304780403 6159494D43 007F414141 0204081020 004141417F 0402010204 4040404040
0003070800 2054547840 7F28444438 3844444428 384444287F 3854545418 00087E0902 18A4A49C78 7F08040478 00447D4000 2040403D00 7F10284400 00417F4000 7C04780478 7C08040478 3844444438
FC18242418 18242418FC 7C08040408 4854545424 04043F4424 3C4040207C 1C2040201C 3C4030403C 4428102844 4C9090907C 4464544C44 0008364100 0000770000 0041360800 0201020402`.split(/\s+/).map((g) => g.match(/../g)!.map((h) => parseInt(h, 16)));

export class Screen {
  readonly dots: Uint8Array;
  x = 0; y = 0; size = 1; ink = 1; paper: number | null = null; wrap = true; inverted = false;
  constructor(readonly w = 128, readonly h = 64) { this.dots = new Uint8Array(w * h); }
  dot(x: number, y: number, c = 1) {
    const a = Math.round(x), b = Math.round(y);
    if (a < 0 || b < 0 || a >= this.w || b >= this.h) return;
    const i = b * this.w + a;
    this.dots[i] = c === 2 ? 1 - this.dots[i] : c ? 1 : 0;
  }
  clear(c = 0) { this.dots.fill(c); }
  line(x0: number, y0: number, x1: number, y1: number, c = 1) { const n = Math.max(1, Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)))); for (let k = 0; k <= n; k++) this.dot(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, c); }
  box(x: number, y: number, w: number, h: number, c = 1, fill = false) {
    if (fill) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j, c);
    else if (w > 0 && h > 0) { this.line(x, y, x + w - 1, y, c); this.line(x, y + h - 1, x + w - 1, y + h - 1, c); this.line(x, y, x, y + h - 1, c); this.line(x + w - 1, y, x + w - 1, y + h - 1, c); }
  }
  circle(x: number, y: number, r: number, c = 1, fill = false) {
    if (fill) { for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r + r * 0.6) this.dot(x + i, y + j, c); }
    else for (let k = 0, n = Math.max(12, Math.ceil(r * 7)); k < n; k++) this.dot(x + r * Math.cos((k / n) * Math.PI * 2), y + r * Math.sin((k / n) * Math.PI * 2), c);
  }
  triangle(a: number[], c = 1) {
    const [x0, y0, x1, y1, x2, y2] = a, side = (px: number, py: number, qx: number, qy: number, x: number, y: number) => (qx - px) * (y - py) - (qy - py) * (x - px);
    for (let y = Math.min(y0, y1, y2); y <= Math.max(y0, y1, y2); y++) for (let x = Math.min(x0, x1, x2); x <= Math.max(x0, x1, x2); x++) { const p = side(x0, y0, x1, y1, x, y), q = side(x1, y1, x2, y2, x, y), r = side(x2, y2, x0, y0, x, y); if ((p >= 0 && q >= 0 && r >= 0) || (p <= 0 && q <= 0 && r <= 0)) this.dot(x, y, c); }
  }
  letter(ch: number, x: number, y: number, c = 1, size = 1) {
    const g = FONT[ch - 32] ?? FONT[31];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 8; j++) { const on = i < 5 && (g[i] >> j) & 1; if (on) this.box(x + i * size, y + j * size, size, size, c, true); else if (this.paper !== null) this.box(x + i * size, y + j * size, size, size, this.paper, true); }
  }
  print(text: string) {
    for (const ch of text) {
      if (ch === '\n') { this.x = 0; this.y += 8 * this.size; continue; }
      if (ch === '\r') continue;
      if (this.wrap && this.x + 6 * this.size > this.w) { this.x = 0; this.y += 8 * this.size; }
      this.letter(ch.charCodeAt(0), this.x, this.y, this.ink, this.size);
      this.x += 6 * this.size;
    }
  }
  /** Rows of hex, a bit a dot, 128 across. */
  hex(): string {
    let out = '';
    for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x += 4) { let v = 0; for (let k = 0; k < 4; k++) v = (v << 1) | (x + k < this.w && y < this.h ? this.dots[y * this.w + x + k] ^ (this.inverted ? 1 : 0) : 0); out += v.toString(16); }
    return out;
  }
}
/** Lines of characters on a text LCD. */
export class TextLcd {
  x = 0; y = 0; on = true; back = false; shift = 0;
  rows: string[][];
  constructor(public cols = 16, public lines = 2) { this.rows = Array.from({ length: lines }, () => Array(40).fill(' ')); }
  clear() { for (const r of this.rows) r.fill(' '); this.x = this.y = this.shift = 0; }
  put(text: string) { for (const ch of text) { if (ch === '\r' || ch === '\n') continue; if (this.rows[this.y] && this.x >= 0 && this.x < 40) this.rows[this.y][this.x] = ch.charCodeAt(0) < 8 ? '■' : ch; this.x++; } }
  text(): string[] { return this.on ? this.rows.map((r) => r.slice(this.shift, this.shift + this.cols).join('')) : this.rows.map(() => ''); }
}
