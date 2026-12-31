import { classifyRings, VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import {
  BackSide, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, ConeGeometry, CustomBlending, CylinderGeometry, DoubleSide, Fog, Group, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, Quaternion, type Scene, ShaderMaterial, ShapeUtils, SphereGeometry, SrcAlphaFactor, Vector2, Vector3, type Material,
} from "three";
import { toLonLat, toXZ } from "../sim/geo.ts";
import { painted, tinted } from "./cars.ts";
import type { Near } from "./near.ts";
import { tiles } from "./tiles.ts";

/** What the city looks like from the road, while someone drives: houses with windows, trees, lamps, people at the stops, sky and haze. */

/** Houses are built in squares of this size (m), a few at a time. */
const CELL = 160;
/** The deepest zoom of the map's file. */
const Z = 15;
const HAZE = new Color("#d3dfe6");
const PAINT = ["#ead9ba", "#e2c39a", "#dfe3dc", "#bfd0dc", "#e5c3b3", "#efe8d6", "#cdb592", "#e4cf7c", "#b4cba9", "#cf8f78", "#d8c7d6", "#f0dfc0"].map((c) => new Color(c));
const LEAVES = ["#4f7d3a", "#5d8a3c", "#456f3a", "#6d9444"].map((c) => new Color(c));
const SHIRTS = ["#c0392b", "#2e86c1", "#f1c40f", "#ecf0f1", "#27ae60", "#8e44ad", "#e67e22", "#d6336c"].map((c) => new Color(c));

interface House {
  /** The outline first, then its courtyards: x and z in turn. */
  rings: number[][];
  high: number;
  seed: number;
  box: [number, number, number, number];
}

/** The same number from 0 to 1 for the same place every time. */
const luck = (x: number, z: number, n = 0) => {
  const v = Math.sin(Math.round(x) * 12.9898 + Math.round(z) * 78.233 + n * 37.719) * 43758.5453;
  return v - Math.floor(v);
};

/** Things between the eye and the bus thin out dot by dot, so that a house at a corner never hides it. */
const CLEAR = `
  vec2 way_ = uBus.xz - cameraPosition.xz; vec2 here_ = vAt.xz - cameraPosition.xz;
  float along_ = dot(here_, way_) / max(dot(way_, way_), 1.0);
  float veil_ = smoothstep(3.0, 7.5, length(here_ - way_ * along_)) + smoothstep(0.86, 0.96, along_);
  // Close to the eye all of it goes.
  veil_ = min(veil_, smoothstep(6.0, 14.0, length(vAt - cameraPosition)));
  if (veil_ < 1.0 && veil_ <= fract(52.9829 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711, 0.00584))))) discard;`;

/** Walls with windows on every floor and shops below, all worked out in the shader: a house is only its outline. */
function wallMaterial(bus: { value: Vector3 }): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (s) => {
    s.uniforms.uBus = bus;
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 aWall; varying vec4 vWall; varying vec3 vAt;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvWall = aWall; vAt = position;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vWall; varying vec3 vAt; uniform vec3 uBus;\nfloat dice(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }")
      .replace("#include <color_fragment>", `#include <color_fragment>
        ${CLEAR}
        // Bays along the wall, metres up, a number for the house, and how high it is (0 on a roof).
        float up = vWall.y, seed = vWall.z, top = vWall.w;
        if (top > 0.0) {
          float floor_ = floor(up / 3.2), v = up / 3.2 - floor_, bay = floor(vWall.x), u = vWall.x - bay;
          float near_ = 1.0 - smoothstep(0.12, 0.5, fwidth(up));
          vec3 wall = diffuseColor.rgb;
          bool bays = vWall.x >= 0.0;
          float window_ = bays ? step(0.24, u) * step(u, 0.76) * step(0.3, v) * step(v, 0.78) * step(floor_ * 3.2 + 2.8, top) : 0.0;
          float frame = bays ? step(0.2, u) * step(u, 0.8) * step(0.26, v) * step(v, 0.82) * step(floor_ * 3.2 + 2.8, top) : 0.0;
          float some = dice(vec2(bay + seed * 91.0, floor_));
          vec3 glass = mix(vec3(0.06, 0.09, 0.12), vec3(0.24, 0.32, 0.38), some * 0.8 + v * 0.4 - 0.2);
          vec3 far_ = wall * (bays ? 0.84 : 0.97);
          vec3 close = mix(wall, wall * 0.62, frame);
          close = mix(close, glass, window_);
          // A sunshade over the windows and a line at every floor.
          close *= 1.0 - 0.28 * step(0.82, v) * step(v, 0.88) * step(0.16, u) * step(u, 0.84) * float(bays);
          close *= 1.0 - 0.16 * step(v, 0.035);
          if (floor_ < 0.5 && bays && seed > 0.35) {
            // Shops: rolling shutters or an open front, and a painted board above.
            float kind = dice(vec2(bay * 3.0, seed * 57.0));
            vec3 board = 0.18 + 0.72 * vec3(dice(vec2(bay, seed)), dice(vec2(bay, seed + 1.7)), dice(vec2(bay, seed + 3.1)));
            vec3 shut = kind > 0.45 ? vec3(0.07, 0.065, 0.06) + 0.1 * dice(floor(vec2(u * 9.0, v * 7.0)) + bay) : mix(vec3(0.42, 0.46, 0.5), vec3(0.2, 0.34, 0.5), step(0.25, kind)) * (0.86 + 0.14 * step(0.5, fract(up * 6.0)));
            close = u > 0.06 && u < 0.94 ? (v < 0.7 ? shut : v < 0.93 ? board : close) : wall * 0.85;
            far_ = mix(wall * 0.6, board, step(0.7, v) * 0.6);
          }
          // Dust from the road, and a dark edge on top.
          diffuseColor.rgb = mix(far_, close, near_) * mix(0.72, 1.0, smoothstep(0.0, 2.2, up)) * (up > top - 0.35 ? 0.86 : 1.0);
        }`);
  };
  m.customProgramCacheKey = () => "town-wall";
  return m;
}

/** Plants and posts: only their white parts take each one's colour, and they too let the bus be seen. */
function thingMaterial(bus: { value: Vector3 }): Material {
  const m = tinted(new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
  const first = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => {
    first.call(m, s, r);
    s.uniforms.uBus = bus;
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vAt;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvAt = (instanceMatrix * vec4(position, 1.0)).xyz;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vAt; uniform vec3 uBus;").replace("#include <color_fragment>", `#include <color_fragment>\n${CLEAR}`);
  };
  m.customProgramCacheKey = () => "town-thing";
  return m;
}

/** The sky, and haze that grows over the ground until both meet. */
function skyMaterial(from: number, to: number): ShaderMaterial {
  return new ShaderMaterial({
    // Not marked as see-through, or it would come after everything solid.
    side: BackSide, blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { uHaze: { value: HAZE }, uTop: { value: new Color("#5f9fd2") }, uHigh: { value: 10 }, uFrom: { value: from }, uTo: { value: to } },
    vertexShader: "varying vec3 vWay; void main() { vWay = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position.z = 0.0; }",
    fragmentShader: `varying vec3 vWay; uniform vec3 uHaze, uTop; uniform float uHigh, uFrom, uTo;
      void main() {
        vec3 d = normalize(vWay);
        if (d.y >= 0.0) gl_FragColor = vec4(mix(uHaze, uTop, smoothstep(0.0, 0.42, d.y)), 1.0);
        else gl_FragColor = vec4(uHaze, smoothstep(uFrom, uTo, uHigh / -d.y));
        #include <colorspace_fragment>
      }`,
  });
}

/** The soft round shadow of a tree. */
function round(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const ink = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [at, a] of [[0, 0.42], [0.55, 0.36], [1, 0]]) ink.addColorStop(at, `rgba(24,26,30,${a})`);
  g.fillStyle = ink;
  g.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

const tube = (r0: number, r1: number, h: number, sides: number, y = 0) => new CylinderGeometry(r1, r0, h, sides, 1, true).translate(0, y + h / 2, 0);

function tree(): BufferGeometry {
  const ball = (r: number, x: number, y: number, z: number) => new IcosahedronGeometry(r, 1).scale(1, 0.72, 1).translate(x, y, z);
  return painted([[tube(0.26, 0.16, 3.2, 6), "#6b513b"], [ball(2.3, 0, 4.7, 0), "#ffffff"], [ball(1.6, 1.4, 4.1, 0.7), "#ffffff"], [ball(1.7, -1.1, 4.3, -1.0), "#ffffff"], [ball(1.4, 0.2, 5.7, 0.5), "#ffffff"]]);
}

function palm(): BufferGeometry {
  const fronds = Array.from({ length: 9 }, (_, i): [BufferGeometry, string] => {
    const g = new PlaneGeometry(2.9, 0.62, 3, 1).rotateX(-Math.PI / 2).translate(1.45, 0, 0);
    const p = g.getAttribute("position");
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k);
      p.setY(k, 0.55 * Math.sin(x * 0.9) - 0.13 * x * x);
      p.setZ(k, p.getZ(k) * (1.15 - x * 0.3));
    }
    g.computeVertexNormals();
    return [g.rotateY((i / 9) * Math.PI * 2 + (i % 2) * 0.2).translate(0.35, 7.4, 0), "#ffffff"];
  });
  return painted([[tube(0.2, 0.13, 7.5, 6).applyMatrix4(new Matrix4().makeShear(0.047, 0, 0, 0, 0, 0)), "#8a7660"], [new IcosahedronGeometry(0.34, 0).translate(0.35, 7.25, 0), "#7c8a3a"], ...fronds]);
}

/** A street lamp whose arm reaches over the road on its left. */
const lamp = () => painted([[tube(0.1, 0.06, 8, 6), "#8b9298"], [new BoxGeometry(0.07, 0.07, 1.9).translate(0, 7.95, -0.9), "#8b9298"], [new BoxGeometry(0.24, 0.1, 0.62).translate(0, 7.95, -1.95), "#e9edf0"]]);
/** A black water tank, as on most roofs here. */
const tank = () => painted([[new CylinderGeometry(0.62, 0.62, 1.15, 10).translate(0, 0.85, 0), "#1f2123"], [new ConeGeometry(0.62, 0.28, 10).translate(0, 1.56, 0), "#2a2c2f"], [new BoxGeometry(1.1, 0.28, 1.1).translate(0, 0.14, 0), "#b8b2a6"]]);
const person = () => painted([
  [new BoxGeometry(0.17, 0.78, 0.15).translate(0, 0.39, 0.1), "#37404f"], [new BoxGeometry(0.17, 0.78, 0.15).translate(0, 0.39, -0.1), "#37404f"], [new BoxGeometry(0.24, 0.58, 0.42).translate(0, 1.06, 0), "#ffffff"],
  [new BoxGeometry(0.12, 0.54, 0.1).translate(0, 1.04, 0.27), "#8a5a3c"], [new BoxGeometry(0.12, 0.54, 0.1).translate(0, 1.04, -0.27), "#8a5a3c"], [new SphereGeometry(0.125, 8, 6).translate(0, 1.5, 0), "#8a5a3c"], [new SphereGeometry(0.135, 8, 5).translate(-0.025, 1.55, 0), "#17130f"],
]);

const [M, Q, V, S, UP] = [new Matrix4(), new Quaternion(), new Vector3(), new Vector3(), new Vector3(0, 1, 0)];
type Kind = "tree" | "palm" | "lamp" | "tank" | "person" | "shade";

export class Town {
  private readonly group = new Group();
  private readonly near: Near;
  private readonly scene: Scene;
  private readonly reach: number;
  private readonly bus = { value: new Vector3() };
  private readonly wall = wallMaterial(this.bus);
  private readonly sky: Mesh<SphereGeometry, ShaderMaterial>;
  private readonly things: Record<Kind, InstancedMesh>;
  /** The map's own squares that were read, and the houses in ours. */
  private readonly read = new Set<string>();
  private busy = false;
  private readonly houses = new Map<string, House[]>();
  private readonly cells = new Map<string, { mesh: Mesh | null; tanks: [number, number, number][] }>();
  private set = { x: Infinity, z: 0, key: "" };
  /** Stops whose people have got on. */
  private readonly gone = new Set<string>();
  private over = false;

  constructor(scene: Scene, near: Near, lite: boolean) {
    [this.scene, this.near, this.reach] = [scene, near, lite ? 330 : 620];
    const thing = thingMaterial(this.bus);
    const make = (g: BufferGeometry, most: number, m: Material = thing) => {
      const mesh = new InstancedMesh(g, m, most);
      mesh.count = 0;
      mesh.frustumCulled = false;
      if (m === thing) mesh.setColorAt(0, LEAVES[0]);
      this.group.add(mesh);
      return mesh;
    };
    const n = lite ? 1 : 3;
    this.things = {
      tree: make(tree(), 70 * n), palm: make(palm(), 30 * n), lamp: make(lamp(), 50 * n), tank: make(tank(), 70 * n), person: make(person(), 40 * n),
      shade: make(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), 150 * n, new MeshBasicMaterial({ map: round(), transparent: true, depthWrite: false })),
    };
    this.sky = new Mesh(new SphereGeometry(50, 24, 16), skyMaterial(this.reach * 0.45, this.reach * 0.95));
    this.sky.frustumCulled = false;
    // Over the map's ground, and under all that stands on it.
    this.sky.renderOrder = -100;
    this.group.add(this.sky);
    scene.add(this.group);
    scene.fog = new Fog(HAZE, this.reach * 0.45, this.reach * 0.97);
  }

  /** The people at a stop get on. */
  board(x: number, z: number): void {
    const s = this.near.stops.reduce<{ x: number; z: number } | null>((a, b) => (Math.hypot(b.x - x, b.z - z) < Math.hypot((a?.x ?? 1e9) - x, (a?.z ?? 1e9) - z) ? b : a), null);
    if (!s || Math.hypot(s.x - x, s.z - z) > 40 || this.gone.has(`${s.x}_${s.z}`)) return;
    this.gone.add(`${s.x}_${s.z}`);
    this.set.key = "";
  }

  /** `bus` is what the view follows. One piece of work in each picture, so that a slow phone keeps moving. */
  update(bus: { x: number; y: number; z: number }, eye: Vector3): void {
    this.bus.value.set(bus.x, bus.y, bus.z);
    this.sky.position.copy(eye);
    this.sky.material.uniforms.uHigh.value = eye.y;
    this.load(bus.x, bus.z);
    if (this.build(bus.x, bus.z)) return;
    const key = `${this.near.changed}/${this.cells.size}`;
    if (Math.hypot(bus.x - this.set.x, bus.z - this.set.z) > 45 || key !== this.set.key) {
      this.set = { x: bus.x, z: bus.z, key };
      this.plant(bus.x, bus.z);
    }
  }

  /** Read the next of the map's squares around. */
  private load(x: number, z: number): void {
    if (this.busy) return;
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const [lon, lat] = toLonLat(x + dx * this.reach, z + dz * this.reach);
      const [i, j] = [Math.floor(((lon + 180) / 360) * 2 ** Z), Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** Z)];
      const key = `${i}_${j}`;
      if (this.read.has(key)) continue;
      this.read.add(key);
      this.busy = true;
      tiles.getZxy(Z, i, j).then((t) => t && !this.over && this.sort(new Uint8Array(t.data), i, j))
        // It is asked for again a little later.
        .catch((e) => (console.warn(e), setTimeout(() => this.read.delete(key), 8000)))
        .finally(() => (this.busy = false));
      return;
    }
  }

  private sort(data: Uint8Array, i: number, j: number): void {
    const layer = new VectorTile(new PbfReader(data)).layers.buildings;
    if (!layer) return;
    const corner = (a: number, b: number) => toXZ((a / 2 ** Z) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * b) / 2 ** Z))) * 180) / Math.PI);
    const [[x0, z0], [x1, z1]] = [corner(i, j), corner(i + 1, j + 1)];
    const [kx, kz] = [(x1 - x0) / layer.extent, (z1 - z0) / layer.extent];
    const touched = new Set<string>();
    for (let n = 0; n < layer.length; n++) {
      const f = layer.feature(n);
      if (f.type !== 3) continue;
      for (const poly of classifyRings(f.loadGeometry())) {
        const rings = poly.map((r) => r.slice(0, -1).flatMap((p) => [x0 + p.x * kx, z0 + p.y * kz]));
        const at = rings[0];
        if (at.length < 6) continue;
        const [xs, zs] = [at.filter((_, k) => !(k % 2)), at.filter((_, k) => k % 2)];
        const box: House["box"] = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
        const seed = luck((box[0] + box[2]) / 2, (box[1] + box[3]) / 2);
        const known = Number(f.properties.height);
        const size = (box[2] - box[0]) * (box[3] - box[1]);
        // shortcut: made-up floors where the map has no height, one to four by its size; take real ones once a source has them.
        const high = known > 2 && known < 200 ? known : 3.4 + 3.2 * Math.floor(seed * (size < 60 ? 1.6 : size < 250 ? 2.7 : 3.6)) + 0.5;
        const key = `${Math.floor((box[0] + box[2]) / 2 / CELL)}_${Math.floor((box[1] + box[3]) / 2 / CELL)}`;
        const list = this.houses.get(key);
        if (list) list.push({ rings, high, seed, box });
        else this.houses.set(key, [{ rings, high, seed, box }]);
        touched.add(key);
      }
    }
    // A square on the edge of two of the map's gets the rest of its houses.
    for (const key of touched) this.drop(key);
  }

  private drop(key: string): void {
    const c = this.cells.get(key);
    c?.mesh?.removeFromParent();
    c?.mesh?.geometry.dispose();
    this.cells.delete(key);
  }

  /** Build the nearest square that is not there yet. */
  private build(x: number, z: number): boolean {
    const far = (k: string) => {
      const [i, j] = k.split("_").map(Number);
      return Math.hypot((i + 0.5) * CELL - x, (j + 0.5) * CELL - z);
    };
    for (const k of this.cells.keys()) if (far(k) > this.reach * 1.5 + CELL) this.drop(k);
    let [best, least] = ["", this.reach + CELL * 0.5];
    for (const k of this.houses.keys()) {
      if (this.cells.has(k)) continue;
      const d = far(k);
      if (d < least) [best, least] = [k, d];
    }
    if (!best) return false;
    this.cells.set(best, this.cell(this.houses.get(best)!));
    return true;
  }

  private cell(houses: House[]): { mesh: Mesh; tanks: [number, number, number][] } {
    const [pos, nor, col, wall]: number[][] = [[], [], [], []];
    const tanks: [number, number, number][] = [];
    for (const { rings, high, seed, box } of houses) {
      const c = PAINT[Math.floor(seed * 997) % PAINT.length];
      const point = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, top: number, k = 1) => {
        pos.push(x, y, z);
        nor.push(nx, ny, nz);
        col.push(c.r * k, c.g * k, c.b * k);
        wall.push(u, v, seed, top);
      };
      for (const r of rings)
        for (let i = 0; i < r.length; i += 2) {
          const j = (i + 2) % r.length;
          const [ax, az, bx, bz] = [r[i], r[i + 1], r[j], r[j + 1]];
          const long = Math.hypot(bx - ax, bz - az);
          if (long < 0.05) continue;
          const [nx, nz] = [(bz - az) / long, (ax - bx) / long];
          const bays = long < 2.2 ? -1 : Math.max(1, Math.round(long / 3.1));
          const [u0, u1] = bays < 0 ? [-1, -1] : [0.001, bays - 0.001];
          for (const [x, z, y, u] of [[ax, az, 0, u0], [ax, az, high, u0], [bx, bz, high, u1], [ax, az, 0, u0], [bx, bz, high, u1], [bx, bz, 0, u1]]) point(x, y, z, nx, 0, nz, u, y, high);
        }
      const flat = rings.map((r) => Array.from({ length: r.length / 2 }, (_, i) => new Vector2(r[i * 2], r[i * 2 + 1])));
      const all = flat.flat();
      for (const t of ShapeUtils.triangulateShape(flat[0], flat.slice(1))) {
        const [a, b, d] = t.map((i) => all[i]);
        const turned = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x) > 0;
        // Roofs are bare concrete, a little like the walls.
        for (const p of turned ? [a, d, b] : [a, b, d]) point(p.x, high, p.y, 0, 1, 0, 0, 0, 0, 0.8);
      }
      if (seed > 0.45 && box[2] - box[0] > 7 && box[3] - box[1] > 7 && high < 16) {
        // On a corner of the outline, a step inwards.
        const [mx, mz] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
        tanks.push([rings[0][0] + (mx - rings[0][0]) * 0.3, high, rings[0][1] + (mz - rings[0][1]) * 0.3]);
      }
    }
    const g = new BufferGeometry();
    for (const [name, list, n] of [["position", pos, 3], ["normal", nor, 3], ["color", col, 3], ["aWall", wall, 4]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(list), n));
    const mesh = new Mesh(g, this.wall);
    this.group.add(mesh);
    return { mesh, tanks };
  }

  /** Is there a house or another road here? */
  private taken(x: number, z: number, room: number): boolean {
    const [i, j] = [Math.floor(x / CELL), Math.floor(z / CELL)];
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (const { box } of this.houses.get(`${a}_${b}`) ?? []) if (x > box[0] - room && x < box[2] + room && z > box[1] - room && z < box[3] + room) return true;
    return this.near.onRoad(x, z, room);
  }

  /** Trees and lamps beside the roads, tanks on the roofs and people at the stops. Trees, lamps and people are made up: the map has none. */
  private plant(x: number, z: number): void {
    const { things } = this;
    for (const m of Object.values(things)) m.count = 0;
    const put = (kind: Kind, px: number, y: number, pz: number, yaw: number, size: number, colour?: Color, wide = 1) => {
      const m = things[kind];
      if (m.count >= m.instanceMatrix.count) return;
      m.setMatrixAt(m.count, M.compose(V.set(px, y, pz), Q.setFromAxisAngle(UP, yaw), S.set(size * wide, size, size)));
      if (colour) m.setColorAt(m.count, colour);
      m.count++;
    };
    const spots: { d: number; act: () => void }[] = [];
    const add = (px: number, pz: number, act: () => void) => {
      const d = Math.hypot(px - x, pz - z);
      if (d < this.reach) spots.push({ d, act });
    };
    for (const { p, at, long, half, one, lanes, box } of this.near.streets) {
      if (long < 14 || Math.hypot(Math.max(box[0] - x, x - box[2], 0), Math.max(box[1] - z, z - box[3], 0)) > this.reach) continue;
      for (let d = 7; d < long - 5; d += 14) {
        let i = 1;
        while (i < at.length - 1 && at[i] < d) i++;
        const [a, b] = [p[i - 1], p[i]];
        const part = at[i] - at[i - 1] || 1;
        const f = (d - at[i - 1]) / part;
        const [ux, uz, mx, mz, y] = [(b[0] - a[0]) / part, (b[2] - a[2]) / part, a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f, a[1] + (b[1] - a[1]) * f];
        if (y > 0.4 || Math.hypot(mx - x, mz - z) > this.reach) continue;
        const roll = luck(mx, mz);
        const yaw = Math.atan2(-uz, ux);
        for (const s of [-1, 1]) {
          const r = luck(mx, mz, s + 2);
          const off = half + 2.6 + r * 1.6;
          const [tx, tz] = [mx - uz * s * off, mz + ux * s * off];
          if (r < 0.5) add(tx, tz, () => {
            if (this.taken(tx, tz, 1.2) || this.near.stops.some((h) => Math.hypot(h.x - tx, h.z - tz) < 9)) return;
            const kind = r < 0.13 ? "palm" : "tree";
            const size = 0.8 + luck(tx, tz) * 0.5;
            put(kind, tx, 0, tz, r * 40, size, LEAVES[Math.floor(roll * 97) % LEAVES.length]);
            put("shade", tx + 0.5, 0.05, tz + 0.3, 0, size * (kind === "palm" ? 5 : 6.4));
          });
        }
        // Lamps every second time, on the right of a one-way road, which is its middle, and else on the left.
        if (Math.floor(d / 14) % 2 && lanes > 1) {
          const off = (one ? 1 : -1) * (half + 0.7);
          const [tx, tz] = [mx - uz * off, mz + ux * off];
          add(tx, tz, () => !this.near.onRoad(tx, tz, 0.2) && put("lamp", tx, 0, tz, one ? yaw : yaw + Math.PI, 1));
        }
      }
    }
    for (const c of this.cells.values()) for (const [tx, y, tz] of c.tanks) add(tx, tz, () => put("tank", tx, y, tz, 0, 1.15));
    for (const s of this.near.stops) {
      if (this.gone.has(`${s.x}_${s.z}`)) continue;
      const [c, sn] = [Math.cos(s.yaw), Math.sin(s.yaw)];
      for (let i = 0; i < 2 + Math.floor(luck(s.x, s.z) * 5); i++) {
        const [l, r] = [-2.6 + luck(s.x, s.z, i + 1) * 5.6, -0.95 + luck(s.x, s.z, i + 11) * 0.9];
        const [tx, tz] = [s.x + c * l + sn * r, s.z - sn * l + c * r];
        add(tx, tz, () => {
          put("person", tx, 0.16, tz, s.yaw - Math.PI / 2 + (luck(tx, tz, i) - 0.5) * 1.6, 0.94 + luck(tx, tz) * 0.14, SHIRTS[Math.floor(luck(s.x, s.z, i + 31) * SHIRTS.length)]);
          put("shade", tx, 0.18, tz, 0, 0.9);
        });
      }
    }
    // The nearest ones first, as there is only room for so many.
    spots.sort((a, b) => a.d - b.d).forEach((s) => s.act());
    for (const m of Object.values(things)) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  stop(): void {
    this.over = true;
    this.scene.fog = null;
    this.group.removeFromParent();
    this.group.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      if (m.isMesh) (m.material as Material).dispose();
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    });
  }
}
