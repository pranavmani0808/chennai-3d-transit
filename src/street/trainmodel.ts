import { BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CylinderGeometry, SRGBColorSpace } from "three";
import { mergeGeometries, toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import type { TrainLook } from "../sim/local.ts";

/** Length and width of a coach, its floor edge, eaves and roof above the rail (m). */
const L = 20.7;
const W = 3.66;
const SKIRT = 0.92;
const EAVES = 3.32;
const ROOF = 4.02;
/** The driver's end reaches this much further. */
const NOSE = 1.1;
/** Height of the overhead wire above the rail (m). */
export const WIRE = 5.55;

interface Look {
  upper: string;
  lower: string;
  /** Height of the lower colour (m), and the line above it. */
  low: number;
  line: string;
  door: string;
  roof: string;
  /** Sealed windows, shut doors and cooling units on the roof. */
  cool?: boolean;
}

/** Drawn after photos of trains in Chennai, without makers' names or numbers. */
const LOOK: Record<TrainLook, Look> = {
  purple: { upper: "#eceaf0", lower: "#7a3f94", low: 0.62, line: "#7a3f94", door: "#7a3f94", roof: "#b9bcc0" },
  grey: { upper: "#8f999f", lower: "#79848b", low: 0.5, line: "#2456a8", door: "#6d777d", roof: "#7e888e" },
  green: { upper: "#e8dfae", lower: "#23483a", low: 1.0, line: "#23483a", door: "#d8cf9f", roof: "#c4c8c6" },
  ac: { upper: "#c3c8cc", lower: "#b2b8bd", low: 0.5, line: "#c0323c", door: "#aab1b7", roof: "#aeb4b9", cool: true },
};

// The picture: the side across the top at K pixels a metre, below it the front, and one square for every plain colour.
const SIZE: [number, number] = [2048, 1024];
const K = SIZE[0] / L;
const FRONT = { y: 330, k: 180 };
const SWATCH = { roof: "", cab: "", dark: "#24272b", grey: "#6f757a", steel: "#a9afb4", red: "#8c3b34", lamp: "#fff3d0", rubber: "#141518" };
type Swatch = keyof typeof SWATCH;
const swatchAt = (s: Swatch): [number, number] => [(900 + Object.keys(SWATCH).indexOf(s) * 120 + 50) / SIZE[0], 1 - 700 / SIZE[1]];

const DOORS = [2.75, 7.8, 12.9, 17.95];

/** The paint of one kind of train. */
export function trainSkin(look: TrainLook, size: number): CanvasTexture {
  const l = LOOK[look];
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [size, size / 2];
  const g = canvas.getContext("2d")!;
  const s = size / SIZE[0];
  const box = (c: string, x: number, y: number, w: number, h: number, r = 0) => {
    g.fillStyle = c;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  };

  // The side, in metres down from the eaves.
  const tall = EAVES - SKIRT;
  g.setTransform(K * s, 0, 0, K * s, 0, 0);
  box(l.upper, 0, 0, L, tall);
  box(l.lower, 0, tall - l.low, L, l.low);
  box(l.line, 0, tall - l.low - 0.09, L, 0.07);
  if (look === "purple") box(l.line, 0, 0.02, L, 0.16);
  if (look === "ac") for (const [c, y] of [["#2a4f9c", 0.5], ["#c0323c", 0.62]] as const) box(c, 0, tall - y - 0.16, L, 0.06);
  const glass = (x: number, y: number, w: number, h: number) => {
    box("#d9dcdf", x - 0.05, y - 0.05, w + 0.1, h + 0.1, 0.06);
    const shine = g.createLinearGradient(x, y, x + w * 0.6, y + h);
    shine.addColorStop(0, "#5b6d78");
    shine.addColorStop(1, "#1f2a31");
    g.fillStyle = shine;
    g.beginPath();
    g.roundRect(x, y, w, h, 0.04);
    g.fill();
  };
  for (const c of DOORS) {
    if (l.cool) {
      box("#565d63", c - 0.72, 0.1, 1.44, 2.06, 0.03);
      for (const x of [c - 0.67, c + 0.02]) {
        box(l.door, x, 0.14, 0.65, 1.98, 0.02);
        glass(x + 0.13, 0.35, 0.38, 0.85);
      }
    } else {
      // Sliding doors stand open, so the inside shows, with a pole to hold.
      box(l.door, c - 0.82, 0.08, 1.64, 2.08, 0.03);
      box("#17191c", c - 0.62, 0.14, 1.24, 2.02);
      box("#2c3136", c - 0.62, 1.2, 1.24, 0.96);
      box("#d8b23a", c - 0.025, 0.14, 0.05, 2.02);
      box("#8a9197", c - 0.62, 2.1, 1.24, 0.08);
    }
  }
  const gaps = [0, ...DOORS, L];
  for (let i = 1; i < gaps.length; i++) {
    const [a, b] = [gaps[i - 1] + (i > 1 ? 1.0 : 1.15), gaps[i] - (i < gaps.length - 1 ? 1.0 : 1.15)];
    const n = Math.max(1, Math.floor((b - a) / (l.cool ? 1.4 : 0.98)));
    const each = (b - a) / n;
    for (let k = 0; k < n; k++) {
      const [x, w] = [a + k * each + 0.08, each - 0.16];
      if (w < 0.3) continue;
      glass(x, 0.38, w, 0.88);
      if (!l.cool) for (let y = 0.52; y < 1.2; y += 0.14) box("#aeb4b8", x, y, w, 0.025);
    }
  }
  // Panel joints.
  g.fillStyle = "rgba(0,0,0,0.12)";
  for (let x = 0.55; x < L; x += 5.05) g.fillRect(x, 0, 0.02, tall);

  // The front, from the roof down: 3.66 m wide.
  const T = ROOF + 0.05;
  g.setTransform(FRONT.k * s, 0, 0, FRONT.k * s, 0, FRONT.y * s);
  const high = (y: number) => T - y;
  g.save();
  g.beginPath();
  g.rect(0, 0, W, T - 0.7);
  g.clip();
  const lamps = (y: number, x: number, r: number) => {
    for (const c of [x, W - x]) {
      box("#2a2d31", c - r * 1.5, high(y) - r * 1.15, r * 3, r * 2.3, r);
      for (const d of [-0.6, 0.6]) {
        g.fillStyle = "#fff8e6";
        g.beginPath();
        g.arc(c + d * r, high(y), r * 0.55, 0, 7);
        g.fill();
      }
    }
  };
  const board = (x: number, w: number, y: number, colour: string, word: string) => {
    box("#101215", x, high(y), w, 0.27, 0.03);
    g.fillStyle = colour;
    g.font = "bold 0.2px Arial, Helvetica, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    // Canvas text smaller than a pixel is unreliable, so it is drawn large and shrunk.
    g.save();
    g.translate(x + w / 2, high(y) + 0.145);
    g.scale(0.01, 0.01);
    g.font = "bold 19px Arial, Helvetica, sans-serif";
    g.fillText(word, 0, 0);
    g.restore();
  };
  const screens = (x: number, w: number, y: number, h: number) => {
    for (const at of [x, W - x - w]) {
      box("#15181b", at - 0.06, high(y) - 0.06, w + 0.12, h + 0.12, 0.08);
      glass(at, high(y), w, h);
      g.strokeStyle = "#0c0e10";
      g.lineWidth = 0.03;
      g.beginPath();
      g.moveTo(at + w * 0.5, high(y) + h);
      g.lineTo(at + w * 0.3, high(y) + h * 0.35);
      g.stroke();
    }
  };
  if (look === "purple") {
    box("#eceaf0", 0, 0, W, T);
    box("#7a3f94", 0, high(1.95), W, 2);
    box("#eceaf0", 0.45, high(1.72), W - 0.9, 0.34, 0.12);
    box("#7a3f94", 0, high(3.62), W, 0.13);
    board(1.03, 1.6, 3.56, "#ff9d3c", "LOCAL");
    screens(0.42, 1.24, 3.1, 0.86);
    lamps(1.55, 0.85, 0.17);
  } else if (look === "grey") {
    box("#8f999f", 0, 0, W, T);
    box("#f2b51d", 0.22, high(3.72), W - 0.44, 2.3, 0.3);
    box("#2456a8", 0, high(1.4), W, 0.14);
    board(0.95, 1.76, 3.6, "#f4f1e4", "LOCAL");
    screens(0.42, 1.28, 3.16, 0.84);
    // Bars over the glass.
    for (const x of [0.42, W - 1.7]) for (let i = 0; i <= 8; i++) box("#e6e8ea", x + i * 0.158, high(3.18), 0.02, 0.88);
    box("#1d2023", 0.3, high(2.12), W - 0.6, 0.36, 0.1);
    lamps(1.95, 0.62, 0.15);
  } else if (look === "green") {
    box("#e8dfae", 0, 0, W, T);
    g.fillStyle = "#23483a";
    g.beginPath();
    g.moveTo(0, high(2.2));
    g.quadraticCurveTo(W * 0.32, high(2.1), W / 2, high(1.42));
    g.quadraticCurveTo(W * 0.68, high(2.1), W, high(2.2));
    g.lineTo(W, T);
    g.lineTo(0, T);
    g.fill();
    box("#f4ecc2", 0.34, high(3.44), W - 0.68, 1.02, 0.1);
    glass(0.44, high(3.36), W - 0.88, 0.86);
    board(0.95, 1.76, 3.3, "#ff3b2f", "LOCAL");
    lamps(1.36, 0.8, 0.15);
  } else {
    box("#2a55a5", 0, 0, W, T);
    box("#c3c8cc", 0.3, high(3.66), W - 0.6, 2.2, 0.22);
    board(0.5, 1.2, 3.58, "#ff8a2a", "LOCAL");
    board(W - 1.7, 1.2, 3.58, "#ff8a2a", "LOCAL");
    screens(0.42, 1.14, 3.12, 0.8);
    for (const y of [3.02, 2.86]) box("#d0343c", 1.62, high(y), 0.42, 0.06);
    lamps(1.84, 0.66, 0.17);
  }
  g.restore();
  g.setTransform(s, 0, 0, s, 0, 0);
  Object.entries({ ...SWATCH, roof: l.roof, cab: look === "ac" ? "#2a55a5" : l.upper }).forEach(([, c], i) => box(c, 900 + i * 120, 650, 100, 100));
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

type P = [x: number, y: number, z: number];
type UV = [number, number];

class Parts {
  private readonly all: BufferGeometry[] = [];
  private readonly pos: number[] = [];
  private readonly uv: number[] = [];

  quad(p: [P, P, P, P], t: [UV, UV, UV, UV] | Swatch): void {
    const uv = typeof t === "string" ? Array<UV>(4).fill(swatchAt(t)) : t;
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(...p[i]);
      this.uv.push(...uv[i]);
    }
  }

  add(g: BufferGeometry, s: Swatch): void {
    const out = g.index ? g.toNonIndexed() : g;
    const [u, v] = swatchAt(s);
    out.setAttribute("uv", new BufferAttribute(new Float32Array(Array.from({ length: out.getAttribute("position").count }, () => [u, v]).flat()), 2));
    this.all.push(out);
  }

  box(s: Swatch, long: number, tall: number, wide: number, x: number, y: number, z = 0): void {
    this.add(new BoxGeometry(long, tall, wide).translate(x, y + tall / 2, z), s);
  }

  done(): BufferGeometry {
    if (this.pos.length) {
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
      g.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
      g.computeVertexNormals();
      this.all.push(toCreasedNormals(g, 0.55));
    }
    return mergeGeometries(this.all)!;
  }
}

/** Half the outline from the eaves over the roof, as seen from the front. */
const ARCH: [z: number, y: number][] = [[W / 2, EAVES], [W / 2 - 0.13, EAVES + 0.28], [W / 2 - 0.5, EAVES + 0.52], [W / 2 - 1.1, ROOF - 0.05], [0, ROOF]];
const RING = [...ARCH, ...ARCH.slice(0, -1).reverse().map(([z, y]): [number, number] => [-z, y])];
const side = (x: number, y: number): UV => [Math.max(0, Math.min(1, x / L)), 1 - ((EAVES - y) * K) / SIZE[1]];

/** Any coach: painted sides, a roof with vents, and what hangs below. */
export function coachGeometry(look: TrainLook): BufferGeometry {
  const g = new Parts();
  const [a, b] = [-L / 2, L / 2];
  for (const z of [W / 2, -W / 2]) g.quad([[a, SKIRT, z], [b, SKIRT, z], [b, EAVES, z], [a, EAVES, z]].map((p) => p as P) as [P, P, P, P], [side(0, SKIRT), side(L, SKIRT), side(L, EAVES), side(0, EAVES)]);
  for (let i = 1; i < RING.length; i++) {
    const [[z0, y0], [z1, y1]] = [RING[i - 1], RING[i]];
    g.quad([[a, y0, z0], [b, y0, z0], [b, y1, z1], [a, y1, z1]], "roof");
  }
  // The ends, and the bellows between coaches.
  for (const x of [a, b]) {
    g.box("dark", 0.04, EAVES - SKIRT + 0.45, W - 0.35, x, SKIRT);
    g.box("rubber", 0.6, 2.1, 1.3, x + Math.sign(x) * 0.15, 1.1);
  }
  g.box("dark", L - 0.2, 0.16, W - 0.1, 0, SKIRT - 0.1);
  for (const [x, long] of [[-3, 2.6], [0.5, 2.2], [3.4, 1.8]]) g.box("grey", long, 0.5, 2.3, x, 0.36);
  for (const c of [-7.2, 7.2]) {
    g.box("dark", 3.3, 0.26, 0.2, c, 0.46, 1.06);
    g.box("dark", 3.3, 0.26, 0.2, c, 0.46, -1.06);
    g.box("dark", 0.5, 0.3, 2.3, c, 0.5);
    for (const x of [c - 1.45, c + 1.45]) for (const z of [-0.84, 0.84]) g.add(new CylinderGeometry(0.47, 0.47, 0.13, 14).rotateX(Math.PI / 2).translate(x, 0.47, z), "steel");
  }
  if (LOOK[look].cool) for (const x of [-5.2, 5.2]) {
    g.box("steel", 3.6, 0.42, 2.1, x, ROOF - 0.12);
    for (const d of [-0.9, 0.9]) g.add(new CylinderGeometry(0.42, 0.42, 0.05, 14).translate(x + d, ROOF + 0.32, 0), "dark");
  } else for (let x = -9; x <= 9; x += 3) g.box("steel", 0.5, 0.13, 0.5, x, ROOF - 0.03);
  return g.done();
}

/** What makes a coach a driver's coach, at its +x end. */
export function cabGeometry(look: TrainLook): BufferGeometry {
  const g = new Parts();
  const [x0, x1] = [L / 2, L / 2 + NOSE];
  // A little narrower and lower in front.
  const nose = (z: number, y: number): [number, number] => [z * 0.94, y > EAVES ? EAVES + (y - EAVES) * 0.8 - 0.05 : y];
  const loop: [number, number][] = [[W / 2, 0.7], ...RING, [-W / 2, 0.7]];
  for (let i = 1; i < loop.length; i++) {
    const [p, q] = [loop[i - 1], loop[i]];
    const [p1, q1] = [nose(...p), nose(...q)];
    const wall = i === 1 || i === loop.length - 1;
    const u = (y: number): [UV, UV] => [side(0.05, Math.max(SKIRT, y)), side(0.5, Math.max(SKIRT, y))];
    g.quad([[x0, p[1], p[0]], [x1, p1[1], p1[0]], [x1, q1[1], q1[0]], [x0, q[1], q[0]]], wall && look !== "ac" ? [u(p[1])[0], u(p[1])[1], u(q[1])[1], u(q[1])[0]] : wall ? "cab" : "roof");
  }
  const face = (z: number, y: number): UV => [((W / 2 - z) * FRONT.k) / SIZE[0], 1 - (FRONT.y + (ROOF + 0.05 - y) * FRONT.k) / SIZE[1]];
  const front = loop.map(([z, y]) => nose(z, y));
  for (let i = 1; i < front.length - 1; i++) {
    const [a, b, c] = [front[0], front[i], front[i + 1]];
    g.quad([[x1, a[1], a[0]], [x1, b[1], b[0]], [x1, c[1], c[0]], [x1, a[1], a[0]]], [face(...a), face(...b), face(...c), face(...a)]);
  }
  // Buffers, coupler, the guard before the wheels, horns and the big lamp on top.
  for (const z of [-0.98, 0.98]) {
    g.add(new CylinderGeometry(0.1, 0.12, 0.5, 10).rotateZ(Math.PI / 2).translate(x1 + 0.2, 1.08, z), "dark");
    g.add(new CylinderGeometry(0.25, 0.25, 0.06, 18).rotateZ(Math.PI / 2).translate(x1 + 0.46, 1.08, z), "steel");
  }
  g.box("dark", 0.7, 0.32, 0.36, x1 + 0.2, 0.92);
  g.box("dark", 0.25, 0.3, W - 0.6, x1 - 0.1, 0.62);
  g.box("steel", 0.08, 0.06, W - 0.7, x1 + 0.12, 0.62);
  g.box("steel", 0.08, 0.06, W - 0.7, x1 + 0.12, 0.24);
  for (let z = -1.4; z <= 1.41; z += 0.2) g.box("steel", 0.05, 0.4, 0.05, x1 + 0.12, 0.24, z);
  g.add(new CylinderGeometry(0.2, 0.2, 0.3, 16).rotateZ(Math.PI / 2).translate(x1 - 0.05, ROOF + 0.02, 0), "dark");
  g.add(new CylinderGeometry(0.16, 0.16, 0.04, 16).rotateZ(Math.PI / 2).translate(x1 + 0.11, ROOF + 0.02, 0), "lamp");
  for (const z of [-0.75, 0.75]) g.add(new CylinderGeometry(0.12, 0.05, 0.36, 10).rotateZ(-Math.PI / 2).translate(x1 - 0.25, ROOF + 0.05, z), "dark");
  if (look === "ac") g.box("steel", 1.5, 0.45, 2.1, x0 - 0.6, ROOF - 0.1);
  return g.done();
}

/** The raised arm that takes power from the wire, on every third coach. */
export function armGeometry(): BufferGeometry {
  const g = new Parts();
  const bar = (x0: number, y0: number, x1: number, y1: number, z: number, r = 0.035) => g.add(new CylinderGeometry(r, r, Math.hypot(x1 - x0, y1 - y0), 6).rotateZ(-Math.atan2(x1 - x0, y1 - y0)).translate((x0 + x1) / 2, (y0 + y1) / 2, z), "red");
  const at = 6;
  for (const x of [at - 0.8, at + 0.8]) for (const z of [-0.6, 0.6]) g.add(new CylinderGeometry(0.07, 0.11, 0.3, 8).translate(x, ROOF + 0.05, z), "red");
  g.box("dark", 2, 0.06, 1.4, at, ROOF + 0.2);
  const [low, knee, top] = [ROOF + 0.25, ROOF + 0.85, WIRE - 0.06];
  for (const s of [-1, 1]) {
    bar(at + 0.7, low, at - 0.75, knee, s * 0.4);
    bar(at - 0.75, knee, at + 0.25, top, s * 0.3);
    g.add(new CylinderGeometry(0.03, 0.03, 0.4, 6).rotateX(s * 0.9).translate(at + 0.25, top - 0.1, s * 0.95), "dark");
  }
  g.box("dark", 0.1, 0.05, 1.7, at + 0.15, top - 0.02);
  g.box("dark", 0.1, 0.05, 1.7, at + 0.4, top - 0.02);
  return g.done();
}
