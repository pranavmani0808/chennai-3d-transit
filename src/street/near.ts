import { BufferAttribute, BufferGeometry, CanvasTexture, CircleGeometry, Color, DoubleSide, DynamicDrawUsage, Group, InstancedMesh, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RepeatWrapping, SRGBColorSpace, type Vector3 } from "three";
import { wireMaterial } from "../render/trackside.ts";
import { steps, type LocalStop, type RailJson, type Signal } from "../sim/local.ts";
import type { Point } from "../sim/path.ts";
import { Flow, signal, streetOf, type Body, type Street } from "../sim/flow.ts";
import { Cars } from "./cars.ts";
import type { Only } from "./ride.ts";
import { WIRE } from "./trainmodel.ts";

/** The top of the rails above the ground, or above the height that the track has (m). */
export const RAIL_TOP = 0.35;
/** A platform stands this much above the rails (m). */
const PLATFORM = 0.84;
/** Railway parts are built in squares of this size (m). */
const CELL = 400;
/** Masts stand this far apart (m). */
const SPAN = 50;
/** Tracks higher than this stand on a viaduct (m). */
const VIADUCT = 1.6;
/** Half the broad gauge, to the middle of the rail (m). */
const GAUGE = 0.838;

/** What pipeline/build_near.py writes for a square of the city. */
interface TileJson {
  /** Lanes, half the width in tenths of a metre, one-way, what is at the start and at the end (0 nothing, 1 a junction, 2 the same road going on), its points with heights, and its stop lines in fours. Those drawn first come first. */
  roads: [lanes: number, half: number, one: number, start: number, end: number, points: number[], lights?: number[]][];
  /** Where it stands and which way its buses go; its name; 2 for a known shelter, 1 for known to have none, 0 if the map does not say; its buses. */
  stops: [x: number, z: number, yaw: number, name: string, shelter: number, buses: string[]][];
  /** Kerbs in the middle of a divided road (0) and walls of a flyover (1). */
  edges: [wall: number, points: number[]][];
  /** What holds a flyover up: the height of the road on it, and half its width. */
  pillars: [x: number, z: number, yaw: number, y: number, half: number][];
  /** Zebra crossings, and traffic signals with their stop lines: the way ahead, what they span across it, and the height; for signals their set and turn. */
  marks: [x: number, z: number, yaw: number, left: number, right: number, signal: number, y: number, set?: number, turn?: number][];
}

export interface StopHere {
  x: number;
  z: number;
  /** The way its buses go. */
  yaw: number;
  name: string;
  shelter: number;
  buses: string[];
}

type V3 = [number, number, number];
/** A place and the way ahead from it, to put boxes around. */
interface Frame {
  x: number;
  z: number;
  y: number;
  yaw: number;
}

/** Many flat faces in one go. */
class Shape {
  private readonly pos: number[] = [];
  private readonly colour: number[] = [];
  private readonly uv: number[] = [];

  /** Corners in order round it. `t` places a picture on it: along and across at the first and the third corner. */
  quad(p: [V3, V3, V3, V3], c: Color, t: [number, number, number, number] = [0, 0, 0, 0]): void {
    const uv = [[t[0], t[1]], [t[2], t[1]], [t[2], t[3]], [t[0], t[3]]];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(...p[i]);
      this.colour.push(c.r, c.g, c.b);
      this.uv.push(...uv[i]);
    }
  }

  /** A box around a place: metres ahead, to the right and up from it, from one corner to the other. */
  box(f: Frame, a: V3, b: V3, c: Color): void {
    const at = (l: number, r: number, y: number): V3 => ahead(f, l, r, y);
    const [l0, r0, y0] = a;
    const [l1, r1, y1] = b;
    const ring: [number, number][] = [[l0, r0], [l1, r0], [l1, r1], [l0, r1]];
    this.quad([at(l0, r0, y1), at(l1, r0, y1), at(l1, r1, y1), at(l0, r1, y1)], c);
    this.quad([at(l0, r0, y0), at(l1, r0, y0), at(l1, r1, y0), at(l0, r1, y0)], c);
    ring.forEach(([l, r], i) => {
      const [m, s] = ring[(i + 1) % 4];
      this.quad([at(l, r, y0), at(m, s, y0), at(m, s, y1), at(l, r, y1)], c);
    });
  }

  mesh(material: MeshStandardMaterial): Mesh | null {
    if (!this.pos.length) return null;
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("color", new BufferAttribute(new Float32Array(this.colour), 3));
    g.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
    g.computeVertexNormals();
    return new Mesh(g, material);
  }
}

function ahead(f: Frame, l: number, r: number, y: number): V3 {
  const [c, s] = [Math.cos(f.yaw), Math.sin(f.yaw)];
  return [f.x + c * l + s * r, f.y + y, f.z - s * l + c * r];
}

const paint = (c: string) => new Color(c);
const C = {
  rail: paint("#8d8a86"), stone: paint("#9a948b"), white: paint("#ffffff"), concrete: paint("#c2beb4"), dark: paint("#8f8b83"), steel: paint("#9aa3aa"), brown: paint("#6b3a2a"),
  floor: paint("#bdb6aa"), wall: paint("#a39c90"), tile: paint("#b5402f"), yellow: paint("#e3b521"), roof: paint("#7e98a8"), under: paint("#c9d2d6"), column: paint("#4f6f86"), bench: paint("#4c5a63"),
  glass: paint("#a9c3cf"), blue: paint("#1f5fa8"), black: paint("#15181c"), post: paint("#d9dcde"),
};

/** One stretch of track between two masts. */
interface Piece {
  points: V3[];
  main: boolean;
  along: number;
}

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  [c.width, c.height] = [w, h];
  return [c, c.getContext("2d")!] as const;
};
const picture = (c: HTMLCanvasElement, repeat = false) => {
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = RepeatWrapping;
  return t;
};

/** Stones with two concrete sleepers across, 1.3 m of track. */
function bedPicture(): CanvasTexture {
  const [c, g] = canvas(256, 512);
  g.fillStyle = "#7d766c";
  g.fillRect(0, 0, 256, 512);
  // The same stones every time.
  let seed = 7;
  const any = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 5200; i++) {
    const v = 80 + any() * 90;
    g.fillStyle = `rgb(${v + 8},${v + 2},${v - 8})`;
    g.fillRect(any() * 256, any() * 512, 2 + any() * 5, 2 + any() * 5);
  }
  for (const x of [32, 160]) {
    g.fillStyle = "rgba(0,0,0,0.35)";
    g.fillRect(x - 3, 58, 58, 400);
    g.fillStyle = "#b9b5ab";
    g.fillRect(x, 62, 50, 388);
    g.fillStyle = "#5a4a3e";
    for (const y of [256 - 119, 256 + 119]) g.fillRect(x + 6, y - 22, 38, 44);
  }
  return picture(c, true);
}

/** Black and yellow kerb stones. */
function kerbPicture(): CanvasTexture {
  const [c, g] = canvas(64, 16);
  g.fillStyle = "#e6c21f";
  g.fillRect(0, 0, 32, 16);
  g.fillStyle = "#23262a";
  g.fillRect(32, 0, 32, 16);
  return picture(c, true);
}

/** A yellow name board as Indian railway stations have. */
function paintBoard(map: CanvasTexture, names: string[]): void {
  const g = (map.image as HTMLCanvasElement).getContext("2d")!;
  g.fillStyle = "#f3c417";
  g.fillRect(0, 0, 512, 224);
  g.lineWidth = 8;
  g.strokeStyle = "#15181c";
  g.strokeRect(8, 8, 496, 208);
  g.fillStyle = "#15181c";
  g.textAlign = "center";
  g.textBaseline = "middle";
  names.forEach((n, i) => {
    const size = names.length > 2 ? 54 : 68;
    const font = (px: number) => (g.font = `bold ${px}px "Noto Sans Tamil", "Noto Sans Devanagari", Arial, sans-serif`);
    font(size);
    // Text grows evenly with its size, so measuring once is enough; it is slow on a phone.
    const wide = g.measureText(n).width;
    if (wide > 460) font(Math.max(16, Math.floor((size * 460) / wide)));
    g.fillText(n, 256, (224 * (i + 0.5)) / names.length + (names.length > 1 ? (i - (names.length - 1) / 2) * -8 : 0));
  });
  map.needsUpdate = true;
}

/** Asphalt with lane lines, worked out for each pixel so that a road needs only two corners at every bend. */
function roadMaterial(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, side: DoubleSide, depthWrite: false });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 aRoad; attribute vec4 aEnds; varying vec4 vRoad; varying vec4 vEnds;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvRoad = aRoad; vEnds = aEnds;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vRoad; varying vec4 vEnds;")
      .replace("#include <color_fragment>", `
        // Metres across from the middle, half the width, lanes and one-way; then metres along, the length, and which ends meet other roads.
        float x = vRoad.x, half_ = vRoad.y, lanes = floor(vRoad.z + 0.5), along = vEnds.x;
        float pixel = max(fwidth(x), 0.004), close = 1.0 - smoothstep(0.1, 0.45, pixel);
        float grain = fract(sin(dot(floor(vec2(along, x) * 5.0), vec2(12.9898, 78.233))) * 43758.5453);
        diffuseColor.rgb = vec3(0.13, 0.135, 0.145) + (grain - 0.5) * 0.02 * close;
        // Tyres polish two strips in every lane.
        float lane = (2.0 * half_ - 0.8) / lanes, in_ = x + half_ - 0.4;
        float mid = abs(fract(in_ / lane) - 0.5) * lane;
        diffuseColor.rgb *= 1.0 - 0.12 * (1.0 - smoothstep(0.2, 0.55, abs(mid - 0.8)));
        float open_ = min(vEnds.z > 0.5 ? along : 1e3, vEnds.w > 0.5 ? vEnds.y - along : 1e3);
        float line = abs(in_ - floor(in_ / lane + 0.5) * lane), which = floor(in_ / lane + 0.5);
        float dash = step(fract(along / 9.0), 0.34);
        float inner = step(0.5, which) * step(which, lanes - 0.5);
        bool centre = vRoad.w < 0.5 && abs(which - lanes * 0.5) < 0.1;
        float ink = (1.0 - smoothstep(0.07, 0.07 + pixel, line)) * inner * (centre ? 1.0 : dash);
        // An arrow in each lane of a one-way road.
        float side = abs(fract(in_ / lane) - 0.5) * lane, go = mod(along, 48.0) - 30.0;
        float arrow = go > 0.0 && go < 2.4 ? 1.0 - smoothstep(0.09, 0.09 + pixel, side) : go >= 2.4 && go < 4.2 ? 1.0 - smoothstep(0.0, pixel, side - (4.2 - go) * 0.28) : 0.0;
        ink = max(ink, arrow * vRoad.w);
        float edge = 1.0 - smoothstep(0.06, 0.06 + pixel, abs(abs(x) - half_ + 0.35));
        vec3 colour = centre ? vec3(0.8, 0.6, 0.12) : vec3(0.78);
        float clear_ = smoothstep(8.0, 8.5, open_) * close;
        diffuseColor.rgb = mix(diffuseColor.rgb, colour, max(ink, edge) * clear_);`);
  };
  m.customProgramCacheKey = () => "near-road";
  return m;
}

/** A traffic signal's head on its post. */
interface Post extends Frame {
  r: number;
  h: number;
  set: number;
  turn: number;
}

interface Square {
  group: Group;
  stops: StopHere[];
  poles: Mesh | null;
  roads: Street[];
  posts: Post[];
}

/** The body of a flyover under its road: a slab where it is high, and solid down to the street where it is low. */
function deck(s: Shape, p: V3[], half: number): void {
  const down = (q: V3[]) => q.map(([x, y, z]): V3 => [x, y < THICK + 2 ? 0 : y - THICK, z]);
  const [l, r] = [moved(p, -half - 0.4, -0.06), moved(p, half + 0.4, -0.06)];
  strip(s, l, r, C.concrete);
  strip(s, l, down(l), C.concrete);
  strip(s, r, down(r), C.concrete);
  if (p.some((q) => q[1] > THICK + 2)) strip(s, down(l), down(r), C.dark);
}

/** Points moved to the right of the way they run, with even width round bends. */
function moved(p: V3[], by: number, up = 0): V3[] {
  return p.map(([x, y, z], i) => {
    const [a, b] = [p[Math.max(0, i - 1)], p[Math.min(p.length - 1, i + 1)]];
    const [r, s] = [Math.hypot(x - a[0], z - a[2]) || 1, Math.hypot(b[0] - x, b[2] - z) || 1];
    // Halfway between the two directions, and farther out at a bend, or the strip would grow thin there.
    const [dx, dz] = [(x - a[0]) / r + (b[0] - x) / s, (z - a[2]) / r + (b[2] - z) / s];
    const long = Math.hypot(dx, dz) || 1;
    const far = (by / long) * (i && i < p.length - 1 ? Math.min(1.5, 2 / long) : 1);
    return [x - dz * far, y + up, z + dx * far];
  });
}

/** A strip between two lines that run side by side. */
function strip(s: Shape, a: V3[], b: V3[], c: Color, along = 0, per = 0): void {
  let d = along;
  for (let i = 1; i < a.length; i++) {
    const to = d + Math.hypot(a[i][0] - a[i - 1][0], a[i][2] - a[i - 1][2]);
    s.quad([a[i - 1], a[i], b[i], b[i - 1]], c, [d * per, 0, to * per, 1]);
    d = to;
  }
}

/** How thick a flyover is under the road (m). */
const THICK = 1.3;
/** Corners of a round road end. */
const ROUND = 14;
/** Most lit signal lamps at a time. */
const BULBS = 160;
const LAMPS = { red: new Color("#ff1a10"), yellow: new Color("#ffb300"), green: new Color("#12e060") };

/** The railway, the roads and the bus stops around the view, built as it moves and dropped again behind it. */
export class Near {
  readonly group = new Group();
  /** Tracks, platforms and railway signals. */
  private readonly rails = new Group();
  /** The bus stops in the squares that are loaded, and how often that list has changed. */
  stops: StopHere[] = [];
  changed = 0;
  private readonly reach: number;
  private readonly base: string;
  private readonly rail: RailJson;
  private readonly names: LocalStop[];
  private readonly signals: Signal[];
  private readonly pieces = new Map<string, Piece[]>();
  private readonly platforms = new Map<string, { station: number; y: number; cuts: V3[] }[]>();
  private readonly posts = new Map<string, Signal[]>();
  private readonly cells = new Map<string, Group>();
  private readonly tiles = new Map<string, Square | null>();
  private readonly boards = new Map<number, MeshStandardMaterial>();
  private readonly lamps: InstancedMesh;
  private readonly bulbs: InstancedMesh;
  private readonly flow: Flow;
  private readonly cars: Cars;
  /** Show only the metro's, the buses' or the railway's things? */
  only: Only = null;
  /** Show traffic? */
  traffic = true;
  private index: { unit: number; tile: number; tiles: Set<string> } | null = null;
  private wait = 0;
  /** Pictures and streets still to make. */
  private readonly later: (() => void)[] = [];
  private readonly mats = {
    plain: new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05, side: DoubleSide }),
    // Pushed back a little, so that the road on it always wins.
    slab: new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 6 }),
    bed: new MeshStandardMaterial({ map: bedPicture(), vertexColors: true, roughness: 1, side: DoubleSide }),
    kerb: new MeshStandardMaterial({ map: kerbPicture(), roughness: 0.9, side: DoubleSide }),
    road: roadMaterial(),
    wire: wireMaterial(),
  };

  constructor(base: string, rail: RailJson, names: LocalStop[], signals: Signal[], lite: boolean) {
    [this.base, this.rail, this.names, this.signals] = [base, rail, names, signals];
    this.reach = lite ? 420 : 950;
    this.mats.wire.color.set("#454b52");
    for (const [main, row] of rail.tracks) this.cut(steps<V3>(row, 3, rail.unit).map(([x, z, y]) => [x, y, z]), !!main);
    for (const [station, , y, row] of rail.platforms) {
      const cuts = steps<V3>(row, 3, rail.unit);
      const [x, z] = cuts[cuts.length >> 1];
      put(this.platforms, key(x, z, CELL), { station, y: y * rail.unit, cuts });
    }
    for (const s of signals) put(this.posts, key(s.x, s.z, CELL), s);
    this.lamps = new InstancedMesh(new CircleGeometry(0.17, 14).rotateY(-Math.PI / 2), new MeshBasicMaterial({ side: DoubleSide }), 400);
    this.lamps.instanceMatrix.setUsage(DynamicDrawUsage);
    this.lamps.frustumCulled = false;
    this.lamps.count = 0;
    this.lamps.setColorAt(0, LAMPS.red);
    this.rails.add(this.lamps);
    this.bulbs = new InstancedMesh(new CircleGeometry(0.15, 12).rotateY(-Math.PI / 2), new MeshBasicMaterial({ side: DoubleSide }), BULBS);
    this.bulbs.instanceMatrix.setUsage(DynamicDrawUsage);
    this.bulbs.frustumCulled = false;
    this.bulbs.count = 0;
    this.bulbs.setColorAt(0, LAMPS.red);
    const most = lite ? 45 : 150;
    this.flow = new Flow(most, lite ? 300 : 480);
    this.cars = new Cars(most);
    this.group.add(this.rails, this.bulbs, this.cars.group);
    void fetch(`${base}near/index.json`).then((r) => r.json()).then((j: { unit: number; tile: number; tiles: string[] }) => (this.index = { ...j, tiles: new Set(j.tiles) })).catch((e) => console.warn(e));
  }

  /** Live buses, for the traffic to keep clear of. */
  set buses(all: Body[]) {
    this.flow.buses = all;
  }

  /** Metres that a bus can go on before it comes up to a car. */
  room(bus: Body): number {
    return this.group.visible && this.cars.group.visible ? this.flow.room(bus) : Infinity;
  }

  /** The signal ahead of a bus. */
  ahead(bus: Body): ReturnType<Flow["light"]> {
    return this.flow.light(bus);
  }

  /** `focus` is what the view looks at. */
  update(focus: Vector3, eye: Vector3, dt: number): void {
    const on = eye.y < 1500;
    this.group.visible = on;
    if (!on) return;
    this.rails.visible = this.has("rail");
    // One new thing in a picture, the nearest square first, so that a slow phone keeps moving.
    const next = this.later.shift();
    if (next) next();
    else if (!(this.rails.visible && this.around(focus, CELL, this.reach, this.cells, () => true, (k) => this.cells.set(k, this.cell(k)), (k, g) => (drop(g), this.cells.delete(k)))) && this.index)
      this.around(focus, this.index.tile, this.reach * 0.8, this.tiles, (k) => this.index!.tiles.has(k), (k) => this.fetch(k), (k, t) => {
        if (!t) return;
        drop(t.group);
        this.tiles.delete(k);
        this.flow.drop(k);
        this.gather();
      });
    // From higher up a car is too small to see.
    const busy = (this.cars.group.visible = this.traffic && eye.y < 900);
    if (busy) {
      this.flow.step(Math.min(dt, 0.1), focus.x, focus.z);
      this.cars.update(this.flow.cars);
    } else this.flow.time += dt;
    if ((this.wait -= dt) <= 0) {
      this.wait = 0.4;
      for (const t of this.tiles.values()) if (t?.poles) t.poles.visible = this.has("bus");
      this.light(focus);
    }
  }

  private has(mode: Only): boolean {
    return !this.only || this.only === mode;
  }

  private around<T>(focus: Vector3, size: number, reach: number, have: Map<string, T>, is: (k: string) => boolean, make: (k: string) => void, end: (k: string, t: T) => void): boolean {
    const off = (i: number, v: number) => Math.max(0, i * size - v, v - (i + 1) * size);
    const far = (k: string) => {
      const [i, j] = k.split("_").map(Number);
      return Math.hypot(off(i, focus.x), off(j, focus.z));
    };
    for (const [k, t] of have) if (far(k) > reach * 1.4) end(k, t);
    let best = "";
    let least = reach;
    const n = Math.ceil(reach / size);
    const [ci, cj] = [Math.floor(focus.x / size), Math.floor(focus.z / size)];
    for (let i = ci - n; i <= ci + n; i++)
      for (let j = cj - n; j <= cj + n; j++) {
        const k = `${i}_${j}`;
        const d = far(k);
        if (d < least && !have.has(k) && is(k)) [best, least] = [k, d];
      }
    if (best) make(best);
    return !!best;
  }

  /** Cut a track at its masts. */
  private cut(points: V3[], main: boolean): void {
    let piece: V3[] = [points[0]];
    let [along, start] = [0, 0];
    const end = () => {
      const [x, , z] = piece[piece.length >> 1];
      put(this.pieces, key(x, z, CELL), { points: piece, main, along: start });
    };
    for (let i = 1; i < points.length; i++) {
      let p = points[i - 1];
      const q = points[i];
      for (let left = Math.hypot(q[0] - p[0], q[2] - p[2]); left > 0; ) {
        const room = start + SPAN - along;
        if (left <= room) {
          piece.push(q);
          along += left;
          break;
        }
        const f = room / left;
        p = [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f];
        piece.push(p);
        end();
        [piece, along, left] = [[p], start + SPAN, left - room];
        start = along;
      }
    }
    if (piece.length > 1) end();
  }

  private cell(k: string): Group {
    const [group, solid, bed] = [new Group(), new Shape(), new Shape()];
    const wires: number[] = [];
    const [i, j] = k.split("_").map(Number);
    const beside = [-1, 0, 1].flatMap((a) => [-1, 0, 1].flatMap((b) => this.pieces.get(`${i + a}_${j + b}`) ?? []));
    const floors = [-1, 0, 1].flatMap((a) => [-1, 0, 1].flatMap((b) => this.platforms.get(`${i + a}_${j + b}`) ?? []));
    /** Is another track or a platform there? */
    const taken = (x: number, z: number, room: number, own: Piece) =>
      beside.some((p) => p !== own && p.points.some((q, n) => n && away(x, z, p.points[n - 1], q) < room)) || floors.some((f) => f.cuts.some(([cx, cz, half], n) => n && away(x, z, [f.cuts[n - 1][0], 0, f.cuts[n - 1][1]], [cx, 0, cz]) < half + 0.2));
    for (const p of this.pieces.get(k) ?? []) this.track(p, solid, bed, wires, taken);
    for (const f of this.platforms.get(k) ?? []) this.platform(f, solid, group);
    for (const s of this.posts.get(k) ?? []) {
      const f = { x: s.x, z: s.z, y: s.y + RAIL_TOP, yaw: s.yaw };
      solid.box(f, [-0.07, -2.57, -0.4], [0.07, -2.43, 4.2], C.steel);
      solid.box(f, [-0.06, -2.78, 3.0], [0.1, -2.22, 5.3], C.black);
      solid.box(f, [-0.09, -2.7, 2.2], [-0.05, -2.3, 2.6], C.white);
      // The ladder behind it.
      solid.box(f, [0.35, -2.72, -0.3], [0.4, -2.68, 4.9], C.steel);
      solid.box(f, [0.35, -2.32, -0.3], [0.4, -2.28, 4.9], C.steel);
      for (let y = 0; y < 4.8; y += 0.4) solid.box(f, [0.35, -2.7, y], [0.39, -2.3, y + 0.04], C.steel);
    }
    for (const m of [solid.mesh(this.mats.plain), bed.mesh(this.mats.bed)]) if (m) group.add(m);
    if (wires.length) {
      const l = new LineSegments(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(wires), 3)), this.mats.wire);
      group.add(l);
    }
    this.rails.add(group);
    return group;
  }

  private track(piece: Piece, own: Shape, bed: Shape, wires: number[], taken: (x: number, z: number, room: number, own: Piece) => boolean): void {
    const { points, main, along } = piece;
    const high = points.some((p) => p[1] > VIADUCT);
    strip(bed, moved(points, -1.75, 0.18), moved(points, 1.75, 0.18), C.white, along, 1 / 1.3);
    for (const s of [-1, 1]) {
      // The stones slope down beside the sleepers; a low bank reaches the ground.
      const foot = moved(points, s * (high ? 2.1 : 2.5)).map(([x, y, z]): V3 => [x, high ? y - 0.1 : 0.03, z]);
      strip(own, moved(points, s * 1.75, 0.18), foot, C.stone);
      for (const [a, b, y0, y1] of [[-0.036, 0.036, RAIL_TOP, RAIL_TOP], [-0.036, -0.036, 0.2, RAIL_TOP], [0.036, 0.036, 0.2, RAIL_TOP]]) strip(own, moved(points, s * GAUGE + a, y0), moved(points, s * GAUGE + b, y1), C.rail);
    }
    const [p, q] = [points[0], points[points.length - 1]];
    const f: Frame = { x: p[0], y: p[1], z: p[2], yaw: Math.atan2(-(points[1][2] - p[2]), points[1][0] - p[0]) };
    if (high) {
      // The deck under each track, a wall where the viaduct ends, and a pillar.
      const deck = (y: number, w: number) => [moved(points, -w, y), moved(points, w, y)] as const;
      const [top, low] = [deck(-0.1, 2.35), deck(-1.15, 2.0)];
      strip(own, low[0], low[1], C.dark);
      for (const n of [0, 1] as const) {
        strip(own, top[n], low[n], C.concrete);
        const s = n ? 1 : -1;
        const [x, , z] = ahead(f, 1, s * 3.4, 0);
        if (taken(x, z, 1.9, piece)) strip(own, top[n], moved(points, s * 2.9, -0.1), C.dark);
        else for (const w of [2.3, 2.5]) strip(own, moved(points, s * w, -0.2), moved(points, s * w, 1.15), C.concrete);
      }
      const g = { ...f, y: 0 };
      own.box(g, [-0.9, -0.8, 0], [0.9, 0.8, Math.max(0.1, p[1] - 1.9)], C.concrete);
      own.box(g, [-1.1, -2.1, Math.max(0, p[1] - 1.9)], [1.1, 2.1, Math.max(0.2, p[1] - 1.1)], C.concrete);
    }
    if (!main) return;
    // A mast on the free side, the left one first, that carries the wire over the middle of the track.
    const s = [-1, 1].find((v) => {
      const [x, , z] = ahead(f, 0, v * 2.75, 0);
      return !taken(x, z, 2.1, piece);
    });
    if (s) {
      const r = (a: number, b: number) => (s < 0 ? [-b, -a] : [a, b]);
      const bar = (a: number, b: number, y0: number, y1: number, c: Color, l = 0.05) => {
        const [m, n] = r(a, b);
        own.box(f, [-l, m, y0], [l, n, y1], c);
      };
      bar(2.62, 2.88, high ? -0.1 : -p[1], 7.6, C.steel, 0.13);
      bar(2.3, 2.62, 6.95, 7.07, C.brown, 0.07);
      bar(-0.1, 2.3, 6.98, 7.04, C.steel, 0.03);
      bar(2.3, 2.62, 6.0, 6.12, C.brown, 0.07);
      bar(0.2, 2.3, 6.03, 6.08, C.steel, 0.03);
      bar(-0.03, 0.03, RAIL_TOP + WIRE, 7.0, C.steel, 0.02);
    }
    const n = 6;
    const long = Math.hypot(q[0] - p[0], q[2] - p[2]);
    // Between masts the wire hangs straight.
    const at = (v: number, y: number): V3 => [p[0] + (q[0] - p[0]) * v, p[1] + (q[1] - p[1]) * v + y, p[2] + (q[2] - p[2]) * v];
    const carrier = (v: number) => 7 - 4 * v * (1 - v) * 0.75 * (long / SPAN) ** 2;
    for (let v = 0; v < n; v++) {
      const [a, b] = [v / n, (v + 1) / n];
      wires.push(...at(a, carrier(a)), ...at(b, carrier(b)), ...at(a, RAIL_TOP + WIRE), ...at(b, RAIL_TOP + WIRE));
      if (v) wires.push(...at(a, carrier(a)), ...at(a, RAIL_TOP + WIRE));
    }
  }

  private platform({ station, y, cuts }: { station: number; y: number; cuts: V3[] }, own: Shape, group: Group): void {
    const top = y + RAIL_TOP + PLATFORM;
    const middle = cuts.map(([x, z]): V3 => [x, top, z]);
    const line = (part: number, inset: number, up: number) => {
      const out = moved(middle, 1);
      return middle.map(([x, , z], i): V3 => {
        const w = (cuts[i][2] - inset) * part;
        return [x + (out[i][0] - x) * w, top + up, z + (out[i][2] - z) * w];
      });
    };
    strip(own, line(-1, 0, 0), line(1, 0, 0), C.floor);
    for (const s of [-1, 1]) {
      strip(own, line(s, 0, 0), line(s, 0, y > VIADUCT ? -1.9 : -top), C.wall);
      strip(own, line(s, 0, 0.012), line(s, 0.75, 0.012), C.tile);
      strip(own, line(s, 0.95, 0.012), line(s, 1.1, 0.012), C.yellow);
    }
    const n = cuts.length;
    const frame = (i: number): Frame => {
      const [a, b] = [middle[Math.max(0, i - 1)], middle[Math.min(n - 1, i + 1)]];
      return { x: middle[i][0], y: top, z: middle[i][2], yaw: Math.atan2(-(b[2] - a[2]), b[0] - a[0]) };
    };
    // A roof over the middle part, on pillars, higher at its edges.
    const [from, to] = [Math.round(n * 0.18), Math.round(n * 0.82)];
    for (let i = from; i < to; i++) {
      for (const s of [-1, 1]) {
        const [a, b] = [line(s, 0.35, 3.75), line(0, 0, 3.4)];
        own.quad([a[i], a[i + 1] ?? a[i], b[i + 1] ?? b[i], b[i]], C.roof);
        own.quad([a[i], a[i + 1] ?? a[i], [...(a[i + 1] ?? a[i])].map((v, k) => (k === 1 ? v - 0.22 : v)) as V3, [a[i][0], a[i][1] - 0.22, a[i][2]]], C.under);
      }
      const f = frame(i);
      const wide = cuts[i][2];
      for (const r of wide > 3.4 ? [-wide * 0.45, wide * 0.45] : [0]) own.box(f, [-0.11, r - 0.11, 0], [0.11, r + 0.11, 3.5], C.column);
      own.box(f, [-0.06, -wide + 0.5, 3.3], [0.06, wide - 0.5, 3.4], C.column);
      if (i % 2) {
        own.box(f, [2.5, -0.25, 0.4], [4.6, 0.25, 0.47], C.bench);
        for (const l of [2.7, 4.3]) own.box(f, [l, -0.2, 0], [l + 0.08, 0.2, 0.4], C.bench);
      }
    }
    if (y > VIADUCT) for (let i = 1; i < n; i += 3) own.box({ ...frame(i), y: 0 }, [-0.7, -0.7, 0], [0.7, 0.7, y - 0.4], C.concrete);
    // Name boards across the platform, near both ends and in the middle.
    const marks = n > 14 ? [2, n >> 1, n - 3] : [1, n - 2];
    for (const i of marks) {
      const f = frame(i);
      const wide = Math.min(3.2, cuts[i][2] * 1.1);
      const low = i === n >> 1 && n > 14 ? 2.35 : 1.5;
      const m = new Mesh(new PlaneGeometry(wide, wide * 0.4375), this.board(station));
      const [x, h, z] = ahead(f, 0.6, 0, low + wide * 0.22);
      m.position.set(x, h, z);
      m.rotation.y = f.yaw - Math.PI / 2;
      const back = m.clone();
      back.rotation.y += Math.PI;
      const [bx, , bz] = ahead(f, 0.55, 0, 0);
      back.position.set(bx, h, bz);
      group.add(m, back);
      if (low < 2) for (const r of [-wide * 0.42, wide * 0.42]) own.box(f, [0.52, r - 0.05, 0], [0.62, r + 0.05, low + wide * 0.44], C.steel);
    }
  }

  private board(station: number): MeshStandardMaterial {
    let m = this.boards.get(station);
    if (!m) {
      const [, , ta, hi] = this.rail.stations[station];
      const map = picture(canvas(512, 224)[0]);
      this.later.push(() => paintBoard(map, [ta, hi, this.names[station].name.replace(" Junction", " Jn")].filter(Boolean)));
      this.boards.set(station, (m = new MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.6 })));
    }
    return m;
  }

  private fetch(k: string): void {
    this.tiles.set(k, null);
    void fetch(`${this.base}near/${k}.json`)
      .then((r) => r.json())
      .then((t: TileJson) => {
        this.later.push(() => {
          const square = this.square(t);
          this.tiles.set(k, square);
          this.flow.add(k, square.roads);
          this.gather();
        });
      })
      .catch((e) => (console.warn(e), setTimeout(() => this.tiles.delete(k), 10_000)));
  }

  /** How high the road is that something drives on, going by its place and its way ahead. */
  height(x: number, z: number, yaw: number): number {
    let [best, y] = [12, 0];
    const [ux, uz] = [Math.cos(yaw), -Math.sin(yaw)];
    for (const t of this.tiles.values())
      for (const { p, at, one, box } of t?.roads ?? []) {
        if (x < box[0] - 12 || x > box[2] + 12 || z < box[1] - 12 || z > box[3] + 12) continue;
        for (let i = 1; i < p.length; i++) {
          const [a, b] = [p[i - 1], p[i]];
          const long = at[i] - at[i - 1] || 1;
          const same = ((b[0] - a[0]) * ux + (b[2] - a[2]) * uz) / long;
          if ((one ? same : Math.abs(same)) < 0.85) continue;
          const f = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (z - a[2]) * (b[2] - a[2])) / (long * long)));
          const d = Math.hypot(a[0] + f * (b[0] - a[0]) - x, a[2] + f * (b[2] - a[2]) - z);
          if (d < best) [best, y] = [d, a[1] + (b[1] - a[1]) * f];
        }
      }
    return y;
  }

  /** All roads that are loaded. */
  streets: Street[] = [];

  /** Is this on a road, or closer to its edge than `room`? */
  onRoad(x: number, z: number, room: number): boolean {
    return this.streets.some(({ p, half, box }) => {
      const wide = half + room;
      return x > box[0] - wide && x < box[2] + wide && z > box[1] - wide && z < box[3] + wide && p.some((q, i) => i && away(x, z, p[i - 1], q) < wide);
    });
  }

  private gather(): void {
    this.streets = [...this.tiles.values()].flatMap((t) => t?.roads ?? []);
    this.stops = [...this.tiles.values()].flatMap((t) => t?.stops ?? []);
    this.changed++;
  }

  private square(t: TileJson): Square {
    const [group, solid, kerb] = [new Group(), new Shape(), new Shape()];
    const [pos, road, ends, index]: number[][] = [[], [], [], []];
    const [slab, streets]: [Shape, Street[]] = [new Shape(), []];
    for (const [lanes, tenths, one, start, end, row, lights] of t.roads) {
      const half = tenths / 10;
      const p = steps<V3>(row, 3, this.index!.unit).map(([x, z, y]): V3 => [x, y + 0.03, z]);
      const street = streetOf(p, half, lanes, !!one, lights);
      streets.push(street);
      if (p.some((q) => q[1] > 0.5)) deck(slab, p, half);
      // A round end wherever it meets another road, so that no gap is left at any angle. All of these first, under every lane line.
      for (const [x, y, z] of [start && p[0], end && p[p.length - 1]].filter((v) => !!v)) {
        const hub = pos.length / 3;
        for (let i = 0; i <= ROUND; i++) {
          const a = (i / ROUND) * 2 * Math.PI;
          pos.push(x + (i && Math.cos(a) * half), y, z + (i && Math.sin(a) * half));
          road.push(0, half, lanes, one);
          ends.push(0, 0, 1, 1);
          if (i) index.push(hub, hub + (i % ROUND) + 1, hub + i);
        }
      }
    }
    t.roads.forEach(([lanes, , one, start, end], n) => {
      const { p, half, at, long } = streets[n];
      const [l, r] = [moved(p, -half), moved(p, half)];
      const first = pos.length / 3;
      p.forEach((_, i) => {
        pos.push(...l[i], ...r[i]);
        for (const x of [-half, half]) {
          road.push(x, half, lanes, one);
          ends.push(at[i], long, +(start === 1), +(end === 1));
        }
        if (i) index.push(...[-2, -1, 0, -1, 1, 0].map((d) => first + i * 2 + d));
      });
    });
    // A flyover has a wall on both sides, a divided street a kerb in the middle.
    for (const [wall, row] of t.edges) {
      const p = steps<V3>(row, 3, this.index!.unit).map(([x, z, y]): V3 => [x, y + 0.03, z]);
      const [w, h] = wall ? [0.15, 0.95] : [0.22, 0.32];
      for (const s of [-w, w]) strip(wall ? solid : kerb, moved(p, s), moved(p, s, h), wall ? C.post : C.white, 0, 1 / 2.4);
      strip(solid, moved(p, -w, h), moved(p, w, h), C.concrete);
    }
    for (const [x, z, yaw, y, half] of t.pillars) {
      const f = { x, z, yaw, y: 0 };
      slab.box(f, [-0.8, -0.9, 0], [0.8, 0.9, y - THICK - 0.9], C.concrete);
      slab.box(f, [-1, -Math.min(half, 5), y - THICK - 0.9], [1, Math.min(half, 5), y - THICK], C.dark);
    }
    const posts: Post[] = [];
    for (const [x, z, yaw, left, right, signal, y, set, turn] of t.marks) {
      const f = { x, z, yaw, y: 0.06 + y };
      const bar = (l0: number, l1: number, r0: number, r1: number) => solid.quad([ahead(f, l0, r0, 0), ahead(f, l1, r0, 0), ahead(f, l1, r1, 0), ahead(f, l0, r1, 0)], C.white);
      if (signal) {
        bar(0, 0.4, left + 0.3, right - 0.3);
        // A post at the kerb with an arm over the road, as at the greater junctions.
        solid.box(f, [0, left - 0.8, 0], [0.16, left - 0.64, 5.4], C.steel);
        solid.box(f, [0.02, left - 0.7, 5.26], [0.14, left + 2.4, 5.38], C.steel);
        for (const [r, h] of [[left - 0.72, 2.5], [left + 2.2, 4.5]]) {
          solid.box(f, [-0.14, r - 0.2, h], [0.16, r + 0.2, h + 1.15], C.black);
          posts.push({ ...f, r, h, set: set!, turn: turn! });
        }
      } else for (let r = left + 0.4; r + 0.5 < right; r += 1) bar(-1.5, 1.5, r, r + 0.5);
    }
    if (pos.length) {
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute("normal", new BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
      g.setAttribute("aRoad", new BufferAttribute(new Float32Array(road), 4));
      g.setAttribute("aEnds", new BufferAttribute(new Float32Array(ends), 4));
      g.setIndex(index);
      const mesh = new Mesh(g, this.mats.road);
      // Roads lie flat in each other, so they are painted in order, before all that stands on them, and after the flyovers' own bodies.
      mesh.renderOrder = -1;
      group.add(mesh);
    }
    const halts = new Shape();
    for (const [x, z, yaw, , shelter] of t.stops) busStop(halts, { x, z, y: 0, yaw }, shelter);
    const poles = halts.mesh(this.mats.plain);
    if (poles) {
      poles.visible = this.has("bus");
      group.add(poles);
    }
    for (const m of [solid.mesh(this.mats.plain), kerb.mesh(this.mats.kerb)]) if (m) group.add(m);
    const body = slab.mesh(this.mats.slab);
    if (body) {
      body.renderOrder = -2;
      group.add(body);
    }
    this.group.add(group);
    return { group, roads: streets, posts, poles, stops: t.stops.map(([x, z, yaw, name, shelter, buses]) => ({ x, z, yaw, name, shelter, buses })) };
  }

  /** Signals close by: red behind a train, then one yellow, two yellows and green. */
  private light(focus: Vector3): void {
    let n = 0;
    const m = new Matrix4();
    let lit = 0;
    for (const t of this.tiles.values())
      for (const p of t?.posts ?? []) {
        if (lit >= BULBS || Math.hypot(p.x - focus.x, p.z - focus.z) > this.reach) continue;
        const says = signal(p.set, p.turn, this.flow.time);
        const [x, y, z] = ahead(p, -0.16, p.r, p.h + { green: 0.22, yellow: 0.57, red: 0.92 }[says]);
        this.bulbs.setMatrixAt(lit, m.makeRotationY(p.yaw).setPosition(x, y, z));
        this.bulbs.setColorAt(lit++, LAMPS[says]);
      }
    this.bulbs.count = lit;
    this.bulbs.instanceMatrix.needsUpdate = this.bulbs.instanceColor!.needsUpdate = true;
    if (!this.rails.visible) return;
    const lamp = (s: Signal, y: number, c: Color) => {
      if (n >= 400) return;
      const [x, h, z] = ahead({ ...s, y: s.y + RAIL_TOP }, -0.075, -2.5, y);
      this.lamps.setMatrixAt(n, m.makeRotationY(s.yaw).setPosition(x, h, z));
      this.lamps.setColorAt(n++, c);
    };
    for (const s of this.signals) {
      if (Math.abs(s.x - focus.x) > this.reach * 1.4 || Math.abs(s.z - focus.z) > this.reach * 1.4) continue;
      if (s.busy) lamp(s, 3.3, LAMPS.red);
      else if (s.next?.busy) lamp(s, 3.85, LAMPS.yellow);
      else if (s.next?.next?.busy) {
        lamp(s, 3.85, LAMPS.yellow);
        lamp(s, 4.95, LAMPS.yellow);
      } else lamp(s, 4.4, LAMPS.green);
    }
    this.lamps.count = n;
    this.lamps.instanceMatrix.needsUpdate = true;
    this.lamps.instanceColor!.needsUpdate = true;
  }
}

/** A pole with the bus sign, and a steel shelter with a bench unless there is known to be none. */
function busStop(own: Shape, f: Frame, shelter: number): void {
  own.box(f, [4.0, -0.05, 0], [4.1, 0.05, 2.9], C.steel);
  own.box(f, [3.98, -0.38, 2.1], [4.12, 0.38, 2.9], C.blue);
  own.box(f, [3.96, -0.26, 2.42], [4.14, 0.26, 2.74], C.white);
  own.box(f, [3.95, -0.2, 2.5], [4.15, 0.2, 2.62], C.black);
  own.box(f, [3.98, -0.38, 1.9], [4.12, 0.38, 2.06], C.yellow);
  own.box(f, [-3.3, -2.0, 0], [3.3, 0.3, 0.16], C.floor);
  if (shelter === 1) return;
  for (const l of [-2.9, 2.8]) for (const r of [-1.75, -0.35]) own.box(f, [l, r, 0.16], [l + 0.1, r + 0.1, 2.6], C.post);
  own.box(f, [-3.2, -2.0, 2.6], [3.2, 0.15, 2.74], C.roof);
  own.box(f, [-3.2, 0.12, 2.5], [3.2, 0.18, 2.86], C.blue);
  own.box(f, [-2.8, -1.74, 0.6], [1.2, -1.68, 2.3], C.glass);
  own.box(f, [1.4, -1.8, 0.4], [2.8, -1.62, 2.4], C.white);
  own.box(f, [1.5, -1.82, 0.5], [2.7, -1.6, 2.3], C.blue);
  own.box(f, [-2.5, -1.5, 0.58], [1.0, -1.05, 0.65], C.post);
  for (const l of [-2.3, 0.7]) own.box(f, [l, -1.45, 0.16], [l + 0.08, -1.1, 0.58], C.steel);
}

/** A flat line along a road, on top of its asphalt. */
export function along(points: Point[], half: number, material: MeshStandardMaterial): Mesh | null {
  const s = new Shape();
  const p = points.map(([x, z, y]): V3 => [x, (y ?? 0) + 0.14, z]);
  strip(s, moved(p, -half), moved(p, half), C.white);
  return s.mesh(material);
}

function away(x: number, z: number, a: V3, b: V3): number {
  const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
  const f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(a[0] + f * dx - x, a[2] + f * dz - z);
}

const key = (x: number, z: number, size: number) => `${Math.floor(x / size)}_${Math.floor(z / size)}`;

function put<T>(to: Map<string, T[]>, k: string, v: T): void {
  const list = to.get(k);
  if (list) list.push(v);
  else to.set(k, [v]);
}

function drop(g: Group): void {
  g.removeFromParent();
  g.traverse((o) => (o as Mesh).geometry?.dispose());
}
