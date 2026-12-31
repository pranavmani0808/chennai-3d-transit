import { BoxGeometry, BufferAttribute, CanvasTexture, CylinderGeometry, Color, SRGBColorSpace, Vector3, type BufferGeometry } from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { BUS_TYPES, type BusType } from "../sim/bustype.ts";

/** MTC's kinds of bus, and a grey one for a bus whose kind is not known. */
export type BusLook = BusType | "plain";
export const LOOKS: BusLook[] = [...BUS_TYPES.map((t) => t.id), "plain"];

interface Look {
  /** The low electric bus with black glass all round, or the taller city bus with a door behind each axle. */
  body: "electric" | "city";
  long: number;
  paint: string;
  /** The lowest part of the sides and front. */
  low: string;
  /** The line under the windows. */
  line: string;
  roof: string;
  /** The strip under the windscreen, and the letters on it. */
  strip: string;
  letters: string;
  /** Sealed windows and cooling units on the roof. */
  cool?: boolean;
  /** Written large on the side. */
  word?: string;
}

/**
 * Drawn after photos of MTC's buses, without their makers' names. No photo shows for sure what an ordinary or express bus
 * looks like now, so the panel says that their colours may differ.
 */
const LOOK: Record<BusLook, Look> = {
  ordinary: { body: "city", long: 11.6, paint: "#ee8a1c", low: "#c9202a", line: "#c9202a", roof: "#f09a34", strip: "#c9202a", letters: "#ffffff" },
  express: { body: "city", long: 11.6, paint: "#f1efe6", low: "#1c8a49", line: "#1c8a49", roof: "#e6e4da", strip: "#1c8a49", letters: "#ffffff" },
  deluxe: { body: "city", long: 11.6, paint: "#d0232b", low: "#b51c24", line: "#f0a030", roof: "#c4222a", strip: "#e2443c", letters: "#ffffff" },
  evdeluxe: { body: "electric", long: 12, paint: "#4fc6dc", low: "#5a35ae", line: "#f0a030", roof: "#5a35ae", strip: "#16181c", letters: "#ffffff" },
  ac: { body: "electric", long: 12, paint: "#d0202a", low: "#c01c26", line: "#f5c21c", roof: "#d8303a", strip: "#16181c", letters: "#ffffff", cool: true },
  gold: { body: "electric", long: 12, paint: "#a87a45", low: "#96693a", line: "#f0a030", roof: "#d6c3a2", strip: "#16181c", letters: "#ffffff", cool: true, word: "PREMIUM" },
  small: { body: "city", long: 8.4, paint: "#b4cbc2", low: "#a3bdb3", line: "#8fb0a4", roof: "#cddad4", strip: "#7fa294", letters: "#ffffff", word: "Small Bus" },
  pink: { body: "city", long: 11.6, paint: "#d81b80", low: "#f3a3cd", line: "#f0a030", roof: "#c71874", strip: "#f3a3cd", letters: "#b01468", word: "PINK BUS" },
  plain: { body: "city", long: 11.6, paint: "#a7adb4", low: "#8d949c", line: "#868d95", roof: "#b9bec4", strip: "#7a828b", letters: "#ffffff" },
};

/** Height and width of a bus (m), and where its axles are from its front. */
const H = 3.2;
const W = 2.55;
const TALL = 3.08;
const UNDER = 0.3;
const WHEEL = 0.5;
const axles = (l: Look) => (l.body === "electric" ? [2.72, 8.75] : [2.05, l.long * 0.7]);
/** Doors on the left, from and to (m from the front). */
const doors = (l: Look): [number, number][] => (l.body === "electric" ? [[0.72, 2.0], [5.7, 6.85]] : [[2.78, 3.78], ...(l.long > 9 ? [[l.long - 1.6, l.long - 0.65] as [number, number]] : [])]);

// Where things are in the picture, in twelfths of its side: the two sides at 1 m each, the front and back at 1.5 times that.
const FRONT_Y = 6.5;
const BACK_X = 4;
const FACE = 1.5;
const WHEEL_AT: [number, number, number] = [8, 6.5, 1.6];
const SWATCH = ["roof", "pod", "dark", "grey", "lamp"] as const;
type Swatch = (typeof SWATCH)[number];
const swatchAt = (s: Swatch): [number, number] => [10.5, 6.8 + SWATCH.indexOf(s) * 0.7];

const TAMIL = '"Noto Sans Tamil", "Tamil Sangam MN", sans-serif';
const LATIN = "Arial, Helvetica, sans-serif";

/** The picture wrapped round one kind of bus. `number` is the route on its boards. */
export class Skin {
  readonly map: CanvasTexture;
  private readonly g: CanvasRenderingContext2D;
  private readonly look: BusLook;
  private number: string | null = null;

  constructor(look: BusLook, size: number) {
    this.look = look;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    this.g = canvas.getContext("2d")!;
    this.map = new CanvasTexture(canvas);
    this.map.colorSpace = SRGBColorSpace;
    this.map.anisotropy = 8;
  }

  draw(number: string): void {
    if (number === this.number) return;
    this.number = number;
    const l = LOOK[this.look];
    const { g } = this;
    const k = g.canvas.width / 12;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = l.paint;
    g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    // The short bus fills its strip too.
    const wide = 12 / l.long;
    for (const left of [true, false]) {
      g.setTransform(k * wide, 0, 0, k, 0, left ? 0 : H * k);
      this.side(l, left, wide);
    }
    const f = k * FACE * (H / H);
    g.setTransform(f, 0, 0, f, 0, FRONT_Y * k);
    this.clip(W, H, () => this.front(l, number));
    g.setTransform(f, 0, 0, f, BACK_X * k, FRONT_Y * k);
    this.clip(W, H, () => this.back(l, number));
    g.setTransform((k * WHEEL_AT[2]) / 2, 0, 0, (k * WHEEL_AT[2]) / 2, (WHEEL_AT[0] + WHEEL_AT[2] / 2) * k, (WHEEL_AT[1] + WHEEL_AT[2] / 2) * k);
    this.wheel();
    g.setTransform(k, 0, 0, k, 0, 0);
    const pod = `#${new Color(l.roof).multiplyScalar(0.8).getHexString()}`;
    for (const [s, c] of Object.entries({ roof: l.roof, pod, dark: "#1b1d20", grey: "#777c82", lamp: "#fff6dc" })) {
      const [x, y] = swatchAt(s as Swatch);
      this.rect(c, x - 0.4, y - 0.35, x + 0.4, y + 0.35);
    }
    this.map.needsUpdate = true;
  }

  private clip(w: number, h: number, draw: () => void): void {
    const { g } = this;
    g.save();
    g.beginPath();
    g.rect(0, 0, w, h);
    g.clip();
    draw();
    g.restore();
  }

  private rect(c: string | CanvasGradient, x0: number, y0: number, x1: number, y1: number, r = 0): void {
    const { g } = this;
    g.fillStyle = c;
    g.beginPath();
    g.roundRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0), r);
    g.fill();
  }

  private write(s: string, x: number, y: number, size: number, c: string, font = TAMIL, most = 9, squash = 1): void {
    const { g } = this;
    g.save();
    // Letters are set big and shrunk, since a font of less than a pixel is refused.
    g.translate(x, y);
    g.scale(size / 100 / squash, size / 100);
    g.fillStyle = c;
    g.font = `bold 100px ${font}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(s, 0, 6, (most * 100 * squash) / size);
    g.restore();
  }

  /** Glass with the sky in it, and seats behind it. */
  private glass(x0: number, y0: number, x1: number, y1: number, seats: boolean, tint: number): void {
    const { g } = this;
    const sky = g.createLinearGradient(0, y0, 0, y1);
    const at = (a: string, b: string) => `#${new Color(a).lerp(new Color(b), tint).getHexString()}`;
    sky.addColorStop(0, at("#a9bfcb", "#39424a"));
    sky.addColorStop(0.5, at("#5f737f", "#262d33"));
    sky.addColorStop(1, at("#2c383f", "#14181b"));
    this.rect(sky, x0, y0, x1, y1, 0.04);
    this.clipTo(x0, y0, x1, y1, () => {
      if (seats)
        for (let x = Math.ceil(Math.min(x0, x1) / 0.8) * 0.8 - 0.8; x < Math.max(x0, x1); x += 0.8) {
          this.rect(at("#27568f", "#1c2f4a"), x + 0.12, y1 - 0.42, x + 0.55, y1 + 0.1, 0.1);
          this.rect(at("#d8b128", "#6d5c22"), x + 0.68, y0, x + 0.71, y1);
        }
      g.fillStyle = "rgba(255,255,255,0.13)";
      g.beginPath();
      const w = (y1 - y0) * 0.7;
      for (let x = x0 - 0.3; x < x1; x += 2.3) g.moveTo(x + w, y0), g.lineTo(x + w + 0.45, y0), g.lineTo(x + 0.45, y1), g.lineTo(x, y1);
      g.fill();
    });
  }

  private clipTo(x0: number, y0: number, x1: number, y1: number, draw: () => void): void {
    const { g } = this;
    g.save();
    g.beginPath();
    g.rect(x0, y0, x1 - x0, y1 - y0);
    g.clip();
    draw();
    g.restore();
  }

  private side(l: Look, left: boolean, wide: number): void {
    const { g } = this;
    const L = l.long;
    const ev = l.body === "electric";
    // From the front to the back, whichever way round this side is.
    const box = (c: string | CanvasGradient, s0: number, y0: number, s1: number, y1: number, r = 0) => this.rect(c, left ? s0 : L - s0, H - y0, left ? s1 : L - s1, H - y1, r);
    const pane = (s0: number, y0: number, s1: number, y1: number, seats: boolean) => this.glass(left ? s0 : L - s1, H - y1, left ? s1 : L - s0, H - y0, seats, l.cool ? 0.75 : 0.25);
    const say = (s: string, at: number, y: number, size: number, c: string, font = TAMIL, most = 9) => this.write(s, left ? at : L - at, H - y, size, c, font, most, wide);
    box(l.paint, 0, 0, L, H);
    box(l.low, 0, 0, L, ev ? 0.62 : 0.55);
    box(l.roof, 0, 2.9, L, H);
    const sill = ev ? 1.24 : 1.36;
    const top = ev ? 2.84 : 2.72;
    const open = left ? doors(l) : [];
    if (ev) {
      // Black all round the windows, swept down to nothing at the back.
      g.fillStyle = "#17191c";
      g.beginPath();
      const p = (s: number, y: number) => g.lineTo(left ? s : L - s, H - y);
      p(0, 0.95), p(0.72, 0.95), p(0.72, sill), p(L - 0.95, sill), p(L - 0.3, 1.75), p(L - 0.12, 2.86), p(0, 2.86);
      g.fill();
      box("#17191c", 0, 0.62, 0.62, 1.3);
      // Two white strokes behind the back wheel.
      g.strokeStyle = "#ffffff";
      g.lineWidth = 0.05;
      g.beginPath();
      for (const d of [0, 0.13]) p2(g, left, L, H, [[L - 2.1, 0.86 + d], [L - 1.1, 0.92 + d], [L - 0.62, 1.32 + d]]);
      g.stroke();
    } else {
      box("#22262a", 0.95, sill - 0.04, L - 0.15, top + 0.04, 0.05);
      box("#22262a", 0.12, 1.0, 0.9, top + 0.04, 0.08);
      pane(0.18, 1.45, 0.84, top - 0.02, false);
      box("#3a4147", 0.2, 1.05, 0.84, 1.4, 0.04);
    }
    box(l.line, ev ? 2.0 : 0.95, sill - (ev ? 0.02 : 0.15), L - (ev ? 0.95 : 0.12), sill - (ev ? 0.09 : 0.21));
    // Windows, between the doors.
    const from = ev ? 2.12 : 1.02;
    const n = Math.round((L - from - (ev ? 0.9 : 0.25)) / (l.cool ? 1.62 : 1.18));
    const step = (L - from - (ev ? 0.9 : 0.25)) / n;
    for (let i = 0; i < n; i++) {
      const [a, b] = [from + i * step, from + (i + 1) * step - 0.07];
      if (open.some(([d0, d1]) => a > d0 - 0.2 && b < d1 + 0.2)) continue;
      pane(a, sill + 0.06, b, top - (ev ? 0.12 : 0), true);
      if (l.cool) continue;
      // Windows that slide or lift open, with bars.
      const mid = ev ? 2.28 : 2.2;
      box("#1b1e21", a, mid, b, mid + 0.05);
      if (ev) box("#1b1e21", (a + b) / 2 - 0.025, sill + 0.06, (a + b) / 2 + 0.025, mid);
      else for (const y of [1.6, 1.8]) box("#b9bdbf", a, y, b, y + 0.03);
    }
    // The driver's side window and door.
    if (ev && !left) {
      box("#2b3035", 0.75, 0.55, 1.95, 2.7, 0.06);
      pane(0.85, 1.35, 1.85, 2.55, false);
    } else if (ev) pane(0.12, 1.35, 0.6, 2.55, false);
    for (const [a, b] of open) {
      box("#131517", a - 0.05, UNDER + 0.05, b + 0.05, ev ? 2.62 : top + 0.02, 0.04);
      const m = (a + b) / 2;
      for (const [c, d] of [[a, m - 0.02], [m + 0.02, b]]) {
        box("#30353a", c, UNDER + 0.12, d, ev ? 2.56 : top - 0.06, 0.03);
        pane(c + 0.07, 0.62, d - 0.07, ev ? 2.46 : top - 0.16, false);
      }
      // Yellow rails, and a yellow edge to the step.
      g.strokeStyle = "#f2bf1d";
      g.lineWidth = 0.045;
      g.beginPath();
      p2(g, left, L, H, [[a + 0.12, 1.5], [m - 0.1, 0.85]]);
      p2(g, left, L, H, [[b - 0.12, 1.5], [m + 0.1, 0.85]]);
      g.stroke();
      box("#f2bf1d", a, UNDER + 0.05, b, UNDER + 0.12);
      if (ev) box("#0c0d0e", a, 2.64, b, 2.82);
    }
    // Letters: the corporation's name, the round badge and the kind.
    const [w0, w1] = axles(l);
    const ink = this.look === "small" ? "#2f6b52" : this.look === "express" ? "#1c7a42" : "#ffffff";
    const middle = ev ? (left ? 4.45 : 5.6) : left ? (w0 + 1.8 + w1 - 0.7) / 2 : (w0 + w1) / 2;
    // The short bus has room for one or the other beside its door.
    const short = l.long < 9;
    if (!short || !left) {
      say("மாநகர் போக்குவரத்துக் கழகம்", middle, 0.99, 0.2, ink, TAMIL, 2.3);
      if (ev || !l.word) say("சென்னை", middle, 0.74, 0.17, ink, TAMIL);
    }
    if (!short) this.badge(left ? (ev ? 7.6 : w1 - 0.95) : L - (ev ? 7.6 : w1 - 0.95), H - 0.86, 0.17, wide);
    if (l.word) {
      if (ev) say(l.word, L - 2.2, 1.55, 0.42, "#ffffff", `"Arial Black", ${LATIN}`, 2.1);
      else if (short) say(l.word, left ? 4.5 : L - 1.1, 0.95, 0.27, ink, LATIN, 1.25);
      else say(l.word, middle, 0.72, 0.25, ink, LATIN);
    }
    // A board by the first door, and lamps along the bottom.
    if (left) this.board(open[0][0], H - (ev ? 2.83 : 2.9), open[0][1] - open[0][0], 0.19, this.number!, wide);
    for (let s = 3.6; s < L - 0.5; s += 2.3) box("#ff9d2e", s, 0.62, s + 0.12, 0.67);
    // Shade under the wheel arches.
    for (const s of [w0, w1]) {
      const [x, y] = [left ? s : L - s, H - WHEEL];
      g.fillStyle = l.low;
      g.beginPath(), g.ellipse(x, y, 0.72, 0.72, 0, Math.PI, 0), g.fill();
      g.fillStyle = "#0d0e10";
      g.beginPath(), g.ellipse(x, y, 0.64, 0.64, 0, 0, Math.PI * 2), g.fill();
      box("#0d0e10", s - 0.64, 0, s + 0.64, WHEEL);
    }
  }

  /** MTC's round badge, in short. */
  private badge(x: number, y: number, r: number, squash = 1): void {
    const { g } = this;
    for (const [c, k] of [["#ffffff", 1], ["#2a78c0", 0.88]] as const) {
      g.fillStyle = c;
      g.beginPath(), g.ellipse(x, y, (r * k) / squash, r * k, 0, 0, Math.PI * 2), g.fill();
    }
    this.write("MTC", x, y, r * 0.75, "#ffffff", LATIN, 9, squash);
  }

  private board(x: number, y: number, w: number, h: number, s: string, squash = 1): void {
    const t = BUS_TYPES.find((b) => b.id === this.look);
    this.rect(t?.board ?? "#5d646c", x, y, x + w, y + h, 0.02);
    this.write(s, x + w / 2, y + h / 2, h * 0.8, t?.ink ?? "#ffffff", LATIN, w * 0.92, squash);
  }

  private front(l: Look, number: string): void {
    const { g } = this;
    const M = W / 2;
    const box = (c: string | CanvasGradient, x0: number, y0: number, x1: number, y1: number, r = 0) => this.rect(c, x0, H - y0, x1, H - y1, r);
    const both = (draw: (m: (x: number) => number) => void) => (draw((x) => x), draw((x) => W - x));
    box(l.paint, 0, 0, W, H);
    if (l.body === "electric") {
      box(l.roof, 0, 2.78, W, H);
      box("#16181c", 0, 0.62, W, 2.82, 0.12);
      this.glass(0.12, H - 2.42, W - 0.12, H - 1.32, false, 0.35);
      this.board(0.22, H - 2.76, W - 0.44, 0.3, number);
      // The painted nose, with a pale line along it.
      g.fillStyle = l.paint;
      g.beginPath();
      for (const [x, y] of [[0.42, 0.98], [W - 0.42, 0.98], [W - 0.2, 0.68], [W, 0.62], [W, 0], [0, 0], [0, 0.62], [0.2, 0.68]]) g.lineTo(x, H - y);
      g.fill();
      box(l.low, 0, 0, W, 0.42);
      box("#ffffff", 0.24, 0.66, W - 0.24, 0.7);
      this.write("மின்", 0.72, H - 1.15, 0.17, "#ffffff");
      this.badge(M, H - 1.14, 0.13);
      this.write("பேருந்து", W - 0.68, H - 1.15, 0.17, "#ffffff");
      both((m) => {
        box("#ffffff", m(0.12), 0.72, m(0.18), 1.2, 0.02);
        box("#e9f3ff", m(0.22), 0.52, m(0.44), 0.6, 0.03);
        box("#ff9d2e", m(0.05), 0.5, m(0.14), 0.58);
      });
      box("#2fae4c", M - 0.27, 0.42, M + 0.27, 0.54, 0.02);
      this.write("TN 01", M, H - 0.48, 0.1, "#ffffff", LATIN);
    } else {
      box(l.roof, 0, 2.95, W, H);
      box("#15171a", 0.1, 1.22, W - 0.1, 2.93, 0.16);
      this.glass(0.18, H - 2.86, W - 0.18, H - 1.52, false, 0);
      // Seats and the wheel seen through the windscreen.
      box("rgba(20,28,34,0.45)", 0.3, 1.52, W - 0.3, 1.86, 0.1);
      this.board(M - 0.7, H - 2.8, 1.4, 0.32, number);
      box(l.strip, 0.18, 1.28, W - 0.18, 1.52, 0.03);
      this.write("மாநகரப் பேருந்து", M, H - 1.4, 0.19, l.letters, TAMIL, 1.25);
      both((m) => {
        g.strokeStyle = l.letters;
        g.lineWidth = 0.018;
        g.beginPath(), g.ellipse(m(0.42), H - 1.4, 0.17, 0.085, 0, 0, Math.PI * 2), g.stroke();
        this.write("MTC", m(0.42), H - 1.4, 0.1, l.letters, LATIN);
      });
      box("#1b1d20", 0.6, 1.04, W - 0.6, 1.13, 0.03);
      box("#ffffff", 0, 1.155, W, 1.185);
      box(l.low, 0, 0, W, 0.62);
      box("#1b1d20", 0.55, 0.66, W - 0.55, 0.78, 0.03);
      for (let y = 0.4; y < 0.56; y += 0.06) box("#1b1d20", 0.62, y, W - 0.62, y + 0.03);
      box("#ffffff", 0, 0.335, W, 0.375);
      both((m) => {
        // Two round lamps in a black slanting frame.
        g.fillStyle = "#15171a";
        g.beginPath();
        for (const [x, y] of [[0.06, 1.12], [0.24, 1.04], [0.52, 0.7], [0.4, 0.6], [0.1, 0.66]]) g.lineTo(m(x), H - y);
        g.fill();
        for (const [x, y] of [[0.19, 0.92], [0.34, 0.74]]) {
          g.fillStyle = "#cfd6db";
          g.beginPath(), g.arc(m(x), H - y, 0.085, 0, Math.PI * 2), g.fill();
          g.fillStyle = "#fffdf2";
          g.beginPath(), g.arc(m(x), H - y, 0.058, 0, Math.PI * 2), g.fill();
        }
        box("#ff9d2e", m(0.04), 0.5, m(0.18), 0.56);
      });
      box("#f0b81c", M - 0.26, 0.42, M + 0.26, 0.55, 0.02);
      this.write("TN 01", M, H - 0.485, 0.11, "#1b1d20", LATIN);
    }
    // Wipers.
    g.strokeStyle = "#0b0c0d";
    g.lineWidth = 0.03;
    g.beginPath();
    const y = l.body === "electric" ? 1.34 : 1.54;
    g.moveTo(M - 0.05, H - y), g.lineTo(M - 0.75, H - y - 0.32), g.moveTo(M + 0.75, H - y), g.lineTo(M + 0.1, H - y - 0.32);
    g.stroke();
  }

  private back(l: Look, number: string): void {
    const ev = l.body === "electric";
    const box = (c: string, x0: number, y0: number, x1: number, y1: number, r = 0) => this.rect(c, x0, H - y0, x1, H - y1, r);
    box(l.paint, 0, 0, W, H);
    box(l.roof, 0, 2.9, W, H);
    box(l.low, 0, 0, W, 0.6);
    box("#17191c", 0.2, 1.62, W - 0.2, 2.86, 0.1);
    // Dark glass and big red lamps, so that nobody takes it for the front.
    this.glass(0.3, H - 2.42, W - 0.3, H - 1.86, false, 0.9);
    this.board(W / 2 - 0.6, H - 2.78, 1.2, 0.28, number);
    for (let y = 0.78; y < 1.4; y += 0.1) box("#24272b", 0.55, y, W - 0.55, y + 0.045);
    for (const x of [0.08, W - 0.32]) {
      box("#15171a", x - 0.05, 0.68, x + 0.29, 1.58, 0.06);
      box("#ff2a24", x, 1.12, x + 0.24, 1.52, 0.05);
      box("#ff9d2e", x, 0.9, x + 0.24, 1.08, 0.05);
      box("#f3f3ee", x, 0.74, x + 0.24, 0.86, 0.05);
    }
    box(ev ? "#2fae4c" : "#f0b81c", W / 2 - 0.26, 0.42, W / 2 + 0.26, 0.55, 0.02);
    this.write("TN 01", W / 2, H - 0.485, 0.11, ev ? "#ffffff" : "#1b1d20", LATIN);
  }

  /** A wheel seen from its side, one across. */
  private wheel(): void {
    const { g } = this;
    const ring = (c: string, r: number, x = 0, y = 0) => ((g.fillStyle = c), g.beginPath(), g.arc(x, y, r, 0, Math.PI * 2), g.fill());
    g.fillStyle = "#1a1b1d";
    g.fillRect(-1, -1, 2, 2);
    ring("#26282a", 0.95);
    ring("#1a1b1d", 0.86);
    ring("#c3c8cc", 0.6);
    ring("#8b9197", 0.5);
    ring("#b4babf", 0.44);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      ring("#565b60", 0.045, Math.cos(a) * 0.53, Math.sin(a) * 0.53);
      ring("#33373b", 0.055, Math.cos(a + 0.3) * 0.34, Math.sin(a + 0.3) * 0.34);
    }
    ring("#7a8086", 0.2);
    ring("#d5d9dc", 0.12);
  }
}

function p2(g: CanvasRenderingContext2D, left: boolean, L: number, h: number, points: [number, number][]): void {
  points.forEach(([s, y], i) => (i ? g.lineTo(left ? s : L - s, h - y) : g.moveTo(left ? s : L - s, h - y)));
}

const uvOf = (x: number, y: number): [number, number] => [x / 12, 1 - y / 12];

/** One plain colour from the picture all over a shape. */
function tint(g: BufferGeometry, s: Swatch): BufferGeometry {
  const [u, v] = uvOf(...swatchAt(s));
  const uv = g.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u, v);
  return g.index ? g.toNonIndexed() : g;
}

/** A bus facing +x with its doors on its left, as in India, and its middle over the origin. */
export function busGeometry(look: BusLook): BufferGeometry {
  const l = LOOK[look];
  const ev = l.body === "electric";
  const X = l.long / 2;
  const parts = [shell(l)];
  const box = (s: Swatch, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => parts.push(tint(new BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), s));
  // Wheels, standing out a little from the dark arches.
  for (const s of axles(l))
    for (const z of [-1, 1]) {
      const w = new CylinderGeometry(WHEEL, WHEEL, 0.3, 20).rotateX(Math.PI / 2);
      const [p, n, uv] = [w.getAttribute("position"), w.getAttribute("normal"), w.getAttribute("uv")];
      for (let i = 0; i < p.count; i++) {
        const face = Math.abs(n.getZ(i)) > 0.5;
        const [a, b] = face ? [p.getX(i) / WHEEL, p.getY(i) / WHEEL] : [0.97, 0];
        uv.setXY(i, ...uvOf(WHEEL_AT[0] + ((a + 1) / 2) * WHEEL_AT[2], WHEEL_AT[1] + ((1 - b) / 2) * WHEEL_AT[2]));
      }
      parts.push(w.translate(X - s, WHEEL, z * (W / 2 - 0.11)).toNonIndexed());
    }
  // Mirrors on arms.
  for (const z of [-1, 1]) {
    const y = ev ? 2.35 : 2.3;
    box("dark", X - 0.4, X + 0.2, y + 0.32, y + 0.37, z * 1.17 - 0.03, z * 1.17 + 0.03);
    box("dark", X + 0.15, X + 0.2, y + 0.32, y + 0.37, z * 1.25 - 0.11, z * 1.25 + 0.11);
    box("dark", X + 0.14, X + 0.26, y - 0.12, y + 0.36, z * 1.36 - 0.11, z * 1.36 + 0.11);
  }
  // Under the floor.
  box("dark", -X + 0.5, X - 0.5, 0.2, 0.45, -0.95, 0.95);
  const pod = (a: number, b: number, h: number, half: number, s: Swatch) => {
    const g = new BoxGeometry(b - a, h, half * 2, 1, 1, 1).translate((a + b) / 2, TALL + h / 2 - 0.03, 0);
    const p = g.getAttribute("position");
    // Sloping sides.
    for (let i = 0; i < p.count; i++) if (p.getY(i) > TALL) p.setX(i, p.getX(i) + (p.getX(i) > (a + b) / 2 ? -0.35 : 0.2)), p.setZ(i, p.getZ(i) * 0.85);
    g.computeVertexNormals();
    parts.push(tint(g, s));
  };
  if (l.cool) {
    pod(-0.4, 3, 0.3, 0.95, "roof");
    pod(-X + 0.7, -1.2, 0.34, 1, look === "gold" ? "roof" : "pod");
    for (const x of [0.4, 1.3, 2.1]) box("dark", x, x + 0.5, TALL + 0.26, TALL + 0.285, -0.35, 0.35);
  } else if (ev) pod(-X + 0.7, -1.5, 0.2, 1, "pod");
  else for (const x of [-X / 2, X / 3]) box("pod", x - 0.4, x + 0.4, TALL - 0.02, TALL + 0.08, -0.35, 0.35);
  return mergeGeometries(parts.map((p) => (p.deleteAttribute("tangent"), p)))!;
}

/** The body: a box with its corners, roof edges and windscreen shaped, and the picture laid on from each side. */
function shell(l: Look): BufferGeometry {
  const ev = l.body === "electric";
  const X = l.long / 2;
  const Z = W / 2;
  const near = [0, 0.04, 0.12, 0.24, 0.4, 0.62];
  const xs = [...near.map((d) => -X + d), -X * 0.5, 0, X * 0.5, ...near.map((d) => X - d).reverse()];
  const zs = [...near.map((d) => -Z + d), 0, ...near.map((d) => Z - d).reverse()];
  const ys = [UNDER, 0.62, 1.0, 1.3, 1.7, 2.1, 2.45, 2.68, 2.84, 2.96, 3.04, TALL];
  let g: BufferGeometry = new BoxGeometry(1, 1, 1, xs.length - 1, ys.length - 1, zs.length - 1);
  const p = g.getAttribute("position");
  const [corner, tail, edge] = [ev ? 0.34 : 0.28, 0.16, 0.2];
  for (let i = 0; i < p.count; i++) {
    let [x, y, z] = [xs[Math.round((p.getX(i) + 0.5) * (xs.length - 1))], ys[Math.round((p.getY(i) + 0.5) * (ys.length - 1))], zs[Math.round((p.getZ(i) + 0.5) * (zs.length - 1))]];
    // Round the edges of the roof, then the corners seen from above.
    [z, y] = round2(z, y, Z, TALL, edge);
    const r = x > 0 ? corner : tail;
    const [ax, az] = round2(Math.abs(x), Math.abs(z), X, Z, r);
    [x, z] = [Math.sign(x) * ax, Math.sign(z) * az];
    // The front leans back, more so on the electric bus, whose roof curves down to it.
    if (x > X - 1.2) {
      const k = (x - (X - 1.2)) / 1.2;
      const up = Math.max(0, y - 1.15);
      x -= k * (ev ? 0.055 * up + 0.1 * Math.max(0, y - 2.45) ** 1.2 * 3 : 0.075 * up);
      if (ev && y > 2.6) y -= k * k * (y - 2.6) * 0.3;
      if (y < 0.7) x -= k * (0.7 - y) * 0.12;
      // A slightly bowed face.
      x -= k * 0.07 * (z / Z) ** 2;
    }
    p.setXYZ(i, x, y, z);
  }
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g, 1e-4);
  g.computeVertexNormals();
  g = g.toNonIndexed();
  const q = g.getAttribute("position");
  const uv = new Float32Array(q.count * 2);
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  for (let i = 0; i < q.count; i += 3) {
    a.fromBufferAttribute(q, i), b.fromBufferAttribute(q, i + 1), c.fromBufferAttribute(q, i + 2);
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    [a, b, c].forEach((v, j) => {
      let at: [number, number];
      if (n.y > 0.8) at = swatchAt("roof");
      else if (n.y < -0.8) at = swatchAt("dark");
      else if (Math.abs(n.x) > Math.abs(n.z)) at = [(n.x > 0 ? 0 : BACK_X) + (n.x > 0 ? Z - v.z : v.z + Z) * FACE, FRONT_Y + (H - v.y) * FACE];
      else at = [((n.z < 0 ? X - v.x : v.x + X) / l.long) * 12, (n.z < 0 ? 0 : H) + H - v.y];
      uv.set(uvOf(...at), (i + j) * 2);
    });
  }
  g.setAttribute("uv", new BufferAttribute(uv, 2));
  return g;
}

/** Bring a point in the square corner at (a, b) onto a round one. */
function round2(x: number, y: number, a: number, b: number, r: number): [number, number] {
  const [dx, dy] = [Math.abs(x) - (a - r), y - (b - r)];
  if (dx <= 0 || dy <= 0) return [x, y];
  const k = Math.max(dx, dy) / Math.hypot(dx, dy);
  return [Math.sign(x) * (a - r + dx * k), b - r + dy * k];
}
