import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshStandardMaterial, PlaneGeometry, ShapeUtils, Vector2 } from "three";
import { makeGroundTexture } from "../vendor/cm3d/three/textures.ts";
import { FLAT, type Env } from "./env.ts";
import { gunzip } from "./load.ts";
import type { Wet } from "./wet.ts";

const STREET = ["#54585e", "#54585e", "#595d62", "#63666a", "#6d6f71"].map((c) => new Color(c));

const HORIZON = 300_000;
const SHORE = 400;

const flat = (color: string, extra = {}) => new MeshStandardMaterial({ color, roughness: 0.95, depthTest: false, depthWrite: false, ...extra });

/** The street-level layers: ground, water and every street, painted in order. */
export class Ground {
  readonly group = new Group();
  private readonly streets = flat("#ffffff", { vertexColors: true });
  private readonly water = flat("#4f8296", { roughness: 0.25, metalness: 0.1 });
  private readonly base: MeshStandardMaterial;
  /** Squares with a shore in them. */
  private readonly shores = new Set<string>();

  constructor(wet: Wet) {
    wet.apply(this.water, true);
    wet.apply(this.streets, false);
    const map = makeGroundTexture();
    map.repeat.set(15_000, 15_000);
    this.base = flat("#c6cbc6", { map });
    // Subdivided: one huge quad loses precision up close.
    const plane = new PlaneGeometry(600_000, 600_000, 240, 240).rotateX(-Math.PI / 2);
    this.add(plane, this.base, FLAT.ground);
  }

  private add(geo: BufferGeometry, mat: MeshStandardMaterial, order: number) {
    const m = new Mesh(geo, mat);
    m.renderOrder = order;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return m;
  }

  async load(base: string): Promise<void> {
    const [water, roads] = await Promise.all([
      fetch(`${base}water.json`).then((r) => r.json() as Promise<number[][][]>),
      gunzip(`${base}roads.bin`),
    ]);
    for (const [o] of water)
      for (let i = 0; i < o.length; i += 2) {
        const [bx, bz] = [o[(i + 2) % o.length], o[(i + 3) % o.length]];
        const n = Math.ceil(Math.hypot(bx - o[i], bz - o[i + 1]) / (SHORE / 2)) || 1;
        for (let k = 0; k < n; k++) this.shores.add(`${Math.floor((o[i] + ((bx - o[i]) * k) / n) / SHORE)}_${Math.floor((o[i + 1] + ((bz - o[i + 1]) * k) / n) / SHORE)}`);
      }
    this.add(waterGeometry(water), this.water, FLAT.water);
    this.add(streetGeometry(roads), this.streets, FLAT.streets);
  }

  private future: Mesh | null = null;

  /** Streets along the Phase 2 lines. */
  async showFuture(base: string, on: boolean): Promise<void> {
    if (!this.future && on) this.future = this.add(streetGeometry(await gunzip(`${base}roads-future.bin`)), this.streets, FLAT.streets);
    if (this.future) this.future.visible = on;
  }

  /** Is there water close enough to see reflections in? */
  nearWater(x: number, z: number): boolean {
    for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) if (this.shores.has(`${Math.floor(x / SHORE) + i}_${Math.floor(z / SHORE) + j}`)) return true;
    return false;
  }

  update(env: Env): void {
    this.group.visible = !env.underground;
    this.streets.roughness = 0.95 - env.rain * 0.55;
    this.streets.color.setScalar(1 - env.rain * 0.3);
    this.base.color.set("#c6cbc6").multiplyScalar(1 - env.rain * 0.25);
    // From high up, ripples too small to see scatter the glint of the moon and sun.
    this.water.roughness = Math.min(0.75, 0.25 + env.altitude / 4000);
    this.water.color.set("#4f8296").multiplyScalar(1 - env.night * 0.55);
    // From above at night the streets glow with their lamps.
    this.streets.emissive.set("#ff9a45");
    this.streets.emissiveIntensity = env.night * Math.min(0.5, Math.max(0, env.altitude - 600) / 9000);
  }
}

function upward(pos: Float32Array | number[]): BufferGeometry {
  const g = new BufferGeometry();
  const p = pos instanceof Float32Array ? pos : new Float32Array(pos);
  const n = new Float32Array(p.length);
  for (let i = 1; i < n.length; i += 3) n[i] = 1;
  g.setAttribute("position", new BufferAttribute(p, 3));
  g.setAttribute("normal", new BufferAttribute(n, 3));
  return g;
}

function waterGeometry(polys: number[][][]): BufferGeometry {
  const out: number[] = [];
  // The sea stops at the edge of the map data; carry it on to the horizon.
  const zs = polys.flatMap(([o]) => o.filter((_, i) => i % 2));
  const [north, south] = zs.reduce(([a, b], z) => [Math.min(a, z), Math.max(b, z)], [Infinity, -Infinity]);
  for (const [o] of polys) {
    const rows = o.filter((_, i) => i % 2);
    if (!rows.includes(north) || !rows.includes(south)) continue;
    const east = o.reduce((m, v, i) => (i % 2 ? m : Math.max(m, v)), -Infinity);
    for (let i = 0; i < o.length; i += 2) {
      if (o[i] === east) o[i] = HORIZON;
      if (o[i + 1] === north) o[i + 1] = -HORIZON;
      if (o[i + 1] === south) o[i + 1] = HORIZON;
    }
  }
  for (const rings of polys) {
    const [outer, ...holes] = rings.map((r) => {
      const pts: Vector2[] = [];
      for (let i = 0; i < r.length; i += 2) pts.push(new Vector2(r[i], r[i + 1]));
      return pts;
    });
    // triangulateShape wants the outer ring one way round and holes the other.
    if (ShapeUtils.isClockWise(outer)) outer.reverse();
    for (const h of holes) if (!ShapeUtils.isClockWise(h)) h.reverse();
    const all = [outer, ...holes].flat();
    for (const [a, b, c] of ShapeUtils.triangulateShape(outer, holes)) for (const i of [a, c, b]) out.push(all[i].x, 0, all[i].y);
  }
  return upward(out);
}

/** Every street as one ribbon mesh: a quad per segment. */
function streetGeometry(buf: ArrayBuffer): BufferGeometry {
  const v = new DataView(buf);
  let o = 4;
  let segs = 0;
  for (let i = v.getUint32(0, true); i > 0; i--) {
    const n = v.getUint16(o + 2, true);
    segs += n - 1;
    o += 4 + n * 8;
  }
  const pos = new Float32Array(segs * 18);
  const col = new Float32Array(segs * 18);
  let w = 0;
  o = 4;
  while (o < buf.byteLength) {
    const c = STREET[v.getUint8(o)];
    const half = v.getUint8(o + 1) / 8;
    const n = v.getUint16(o + 2, true);
    o += 4;
    for (let i = 0; i < n - 1; i++, o += 8) {
      const [ax, az, bx, bz] = [0, 4, 8, 12].map((k) => v.getInt32(o + k, true) / 10);
      const l = Math.hypot(bx - ax, bz - az) || 1;
      const dx = ((bx - ax) / l) * half;
      const dz = ((bz - az) / l) * half;
      // Run on by a third of the width so bends close up.
      const [ex, ez] = [dx * 0.35, dz * 0.35];
      const q = [ax - ex + dz, az - ez - dx, ax - ex - dz, az - ez + dx, bx + ex - dz, bz + ez + dx, bx + ex + dz, bz + ez - dx];
      for (const k of [0, 1, 2, 0, 2, 3]) {
        pos[w] = q[k * 2];
        pos[w + 2] = q[k * 2 + 1];
        col[w] = c.r;
        col[w + 1] = c.g;
        col[w + 2] = c.b;
        w += 3;
      }
    }
    o += 8;
  }
  const g = upward(pos);
  g.setAttribute("color", new BufferAttribute(col, 3));
  return g;
}
