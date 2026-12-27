import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, Group, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3, type Material } from "three";
import { TILE_M } from "../sim/geo.ts";
import { makeConcreteTexture } from "../vendor/cm3d/three/textures.ts";
import { unpackGeometry, type PackedInstances, type PackedTile } from "../vendor/cm3d/three/world/worldGeometry.ts";
import { FLAT, type Env, type QualityLevel } from "./env.ts";
import { blockMaterial } from "./facade.ts";
import { gunzip } from "./load.ts";
import type { TileReply, TileRequest } from "./tileWorker.ts";

interface CityIndex {
  tiles: [number, number, number][];
  /** Buildings in each band of distance from the lines. */
  boxes: Record<string, number>;
}

interface Tile {
  key: string;
  tx: number;
  tz: number;
  /** Simple boxes for this square, hidden once the detailed tile is in. */
  boxes?: InstancedMesh;
  detail?: Group;
  state: "far" | "loading" | "ready";
  packed?: PackedTile;
}

const RECORD = 15;
const MAX_LOADING = 3;
/** Tiles unload this much farther out than they load (m). */
const SLACK = 350;

/** The city: every building as an instanced box, with real footprints, streets and trees streamed in around the view. */
export class City {
  readonly group = new Group();
  private readonly base: string;
  private readonly env: Env;
  private readonly tiles = new Map<string, Tile>();
  private readonly worker = new Worker(new URL("./tileWorker.ts", import.meta.url), { type: "module" });
  private readonly unit: BufferGeometry;
  private readonly mats;
  private readonly trunk = new CylinderGeometry(0.16, 0.22, 1, 5).translate(0, 0.5, 0);
  private readonly crown = new IcosahedronGeometry(1, 1);
  private level!: QualityLevel;
  private index!: CityIndex;
  private readonly bands = new Map<string, Uint8Array>();
  private nextScan = 0;

  constructor(base: string, env: Env) {
    this.base = base;
    this.env = env;
    // Unit box standing on the ground, without its underside.
    this.unit = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0).toNonIndexed();
    const keep = [...Array(36).keys()].filter((i) => Math.floor(i / 6) !== 3);
    for (const name of ["position", "normal", "uv"]) {
      const a = this.unit.getAttribute(name);
      const out = new Float32Array(keep.flatMap((i) => Array.from({ length: a.itemSize }, (_, k) => a.getComponent(i, k))));
      this.unit.setAttribute(name, new BufferAttribute(out, a.itemSize));
    }
    const concrete = makeConcreteTexture();
    this.mats = {
      box: blockMaterial(env, true),
      footprint: blockMaterial(env, false),
      street: new MeshStandardMaterial({ vertexColors: true, roughness: 0.93, depthTest: false, depthWrite: false }),
      deck: new MeshStandardMaterial({ color: "#d9d7d1", map: concrete, roughness: 0.9 }),
      trunk: new MeshStandardMaterial({ color: "#8a7a68", roughness: 0.95 }),
      leaf: new MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, flatShading: true }),
    };
    this.worker.onmessage = ({ data }: MessageEvent<TileReply>) => {
      const t = this.tiles.get(data.key)!;
      if (data.tile) t.packed = data.tile;
      else {
        console.warn(`City tile ${data.key} failed; keeping its simple blocks`, data.error);
        t.state = "ready";
      }
    };
  }

  /** Street material, so rain effects can reach it. */
  get street(): MeshStandardMaterial {
    return this.mats.street;
  }

  async load(level: QualityLevel): Promise<void> {
    this.index = await fetch(`${this.base}city.json`).then((r) => r.json());
    for (const [tx, tz] of this.index.tiles) this.tiles.set(`${tx}_${tz}`, { key: `${tx}_${tz}`, tx, tz, state: "far" });
    await this.setQuality(level);
  }

  async setQuality(level: QualityLevel): Promise<void> {
    const same = this.level?.city === level.city;
    const trees = this.level?.trees !== level.trees;
    this.level = level;
    if (trees) for (const t of this.tiles.values()) this.unload(t);
    this.nextScan = 0;
    if (same) return;
    const need = Object.keys(this.index.boxes).filter((m) => Number(m) <= Number(level.city));
    await Promise.all(need.map(async (m) => this.bands.has(m) || this.bands.set(m, new Uint8Array(await gunzip(`${this.base}city-${m}.bin`)))));
    // Another change may have come in while these loaded.
    if (this.level === level) this.buildBoxes(need);
  }

  /** A lighter city leaves out the bands farther from the lines. */
  private buildBoxes(bands: string[]) {
    for (const t of this.tiles.values()) {
      if (t.boxes) {
        this.group.remove(t.boxes);
        t.boxes.dispose();
        t.boxes = undefined;
      }
    }
    for (const [key, mesh] of this.squares(bands)) {
      // A box can fall in a square with no tile of its own (its box centre is just over the edge).
      let t = this.tiles.get(key);
      if (!t) {
        const [tx, tz] = key.split("_").map(Number);
        t = { key, tx, tz, state: "ready" };
        this.tiles.set(key, t);
      }
      mesh.visible = !t.detail;
      t.boxes = mesh;
      this.group.add(mesh);
    }
  }

  private future: Group | null = null;

  /** Simple blocks along the Phase 2 lines, fetched the first time they are wanted. */
  async showFuture(on: boolean): Promise<void> {
    if (!this.future) {
      if (!on) return;
      this.future = new Group();
      this.group.add(this.future);
      this.bands.set("future", new Uint8Array(await gunzip(`${this.base}city-future.bin`)));
      for (const mesh of this.squares(["future"], 4 * TILE_M).values()) this.future.add(mesh);
      this.nextScan = 0;
    }
    this.future.visible = on;
  }

  /** One mesh of boxes for each square of the city. */
  private squares(bands: string[], size = TILE_M): Map<string, InstancedMesh> {
    const count = bands.reduce((n, m) => n + this.bands.get(m)!.length / RECORD, 0);
    const rows = new Uint8Array(count * RECORD);
    let from = 0;
    for (const m of bands) {
      const b = this.bands.get(m)!;
      const n = b.length / RECORD;
      for (let c = 0; c < RECORD; c++) for (let i = 0; i < n; i++) rows[(from + i) * RECORD + c] = b[c * n + i];
      from += n;
    }
    const v = new DataView(rows.buffer);
    const per = new Map<string, number[]>();
    for (let i = 0; i < count; i++) {
      const key = `${Math.floor(v.getInt32(i * RECORD, true) / 10 / size)}_${Math.floor(-v.getInt32(i * RECORD + 4, true) / 10 / size)}`;
      const list = per.get(key);
      if (list) list.push(i);
      else per.set(key, [i]);
    }
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const s = new Vector3();
    const up = new Vector3(0, 1, 0);
    const out = new Map<string, InstancedMesh>();
    for (const [key, list] of per) {
      const mesh = new InstancedMesh(this.unit, this.mats.box, list.length);
      // Every other one first, so drawing part of the list thins the city evenly.
      [...list.filter((_, n) => !(n % 2)), ...list.filter((_, n) => n % 2)].forEach((i, n) => {
        const o = i * RECORD;
        p.set(v.getInt32(o, true) / 10, 0, -v.getInt32(o + 4, true) / 10);
        s.set(v.getUint16(o + 8, true) / 10, v.getUint8(o + 13), v.getUint16(o + 10, true) / 10);
        q.setFromAxisAngle(up, (v.getUint8(o + 12) / 256) * Math.PI);
        mesh.setMatrixAt(n, m.compose(p, q, s));
      });
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.matrixAutoUpdate = false;
      out.set(key, mesh);
    }
    return out;
  }

  private unload(t: Tile) {
    if (!t.detail) return;
    this.group.remove(t.detail);
    t.detail.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      if (o instanceof InstancedMesh) o.dispose();
      else o.geometry.dispose();
    });
    t.detail = undefined;
    t.state = "far";
    if (t.boxes) t.boxes.visible = true;
  }

  private show(t: Tile, p: PackedTile) {
    const g = new Group();
    const add = (geo: BufferGeometry, mat: Material, shadow: boolean, order = 0) => {
      const m = new Mesh(geo, mat);
      m.castShadow = shadow;
      m.receiveShadow = true;
      m.renderOrder = order;
      m.matrixAutoUpdate = false;
      g.add(m);
    };
    if (p.flat) add(unpackGeometry(p.flat), this.mats.street, false, FLAT.tile);
    if (p.decks) {
      const deck = unpackGeometry(p.decks);
      deck.setAttribute("uv", new BufferAttribute(new Float32Array(deck.getAttribute("position").count * 2), 2));
      add(deck, this.mats.deck, true);
    }
    for (const b of p.buildings) add(unpackGeometry(b.geometry), this.mats.footprint, true);
    const trees = (geo: BufferGeometry, mat: Material, list: PackedInstances, tint: boolean) => {
      const n = list.matrices.length / 16;
      if (!n) return;
      const m = new InstancedMesh(geo, mat, n);
      m.instanceMatrix.array.set(list.matrices);
      if (tint) m.instanceColor = new InstancedBufferAttribute(list.colors, 3);
      m.castShadow = m.receiveShadow = true;
      m.computeBoundingSphere();
      m.matrixAutoUpdate = false;
      g.add(m);
    };
    trees(this.trunk, this.mats.trunk, p.trunks, false);
    trees(this.crown, this.mats.leaf, p.crowns, true);
    trees(this.crown, this.mats.leaf, p.palms, true);
    t.detail = g;
    t.state = "ready";
    if (t.boxes) t.boxes.visible = false;
    this.group.add(g);
  }

  /** Stream tiles around the view. At most one tile is put in place per frame. */
  update(dt: number, eye: Vector3): void {
    const { env } = this;
    this.group.visible = !env.underground;
    this.mats.street.roughness = 0.93 - env.rain * 0.55;
    this.mats.street.color.setScalar(1 - env.rain * 0.3);
    for (const t of this.tiles.values()) {
      if (!t.packed) continue;
      const p = t.packed;
      t.packed = undefined;
      this.show(t, p);
      break;
    }
    this.nextScan -= dt;
    if (this.nextScan > 0) return;
    this.nextScan = 0.3;
    // From very high up a phone draws only a hint of the city.
    const thin = env.altitude < 5000 ? 1 : env.altitude > 30_000 ? this.level.thin ** 2 : this.level.thin;
    for (const m of [...[...this.tiles.values()].flatMap((t) => t.boxes ?? []), ...((this.future?.children ?? []) as InstancedMesh[])]) m.count = Math.ceil(m.instanceMatrix.count * thin);
    // From high up only the simple blocks are needed.
    const reach = env.altitude > 900 ? -SLACK - 1 : this.level.detail;
    const away = (t: Tile) => {
      const to = (x: number, z: number) => Math.hypot(Math.max(t.tx * TILE_M - x, 0, x - (t.tx + 1) * TILE_M), Math.max(t.tz * TILE_M - z, 0, z - (t.tz + 1) * TILE_M));
      return Math.min(to(eye.x, eye.z), to(env.focus.x, env.focus.z));
    };
    let loading = 0;
    const want: [number, Tile][] = [];
    for (const t of this.tiles.values()) {
      if (t.state === "loading") loading++;
      const d = away(t);
      if (t.detail && d > reach + SLACK) this.unload(t);
      if (t.state === "far" && d <= reach) want.push([d, t]);
    }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, t] of want.slice(0, MAX_LOADING - loading)) this.fetch(t);
  }

  /** Bring in one detailed square, so its materials are ready before anyone flies down to it. */
  async sample(): Promise<void> {
    const t = this.tiles.get("0_0") ?? [...this.tiles.values()].find((x) => x.state === "far");
    if (t?.state !== "far") return;
    this.fetch(t);
    for (let i = 0; i < 100 && this.loading && !t.packed; i++) await new Promise((r) => setTimeout(r, 30));
    if (t.packed) this.show(t, t.packed);
    t.packed = undefined;
  }

  private fetch(t: Tile) {
    t.state = "loading";
    this.worker.postMessage({ key: t.key, url: new URL(`${this.base}tiles/${t.key}.bin`, location.href).href, trees: this.level.trees } satisfies TileRequest);
  }

  get loading(): boolean {
    return [...this.tiles.values()].some((t) => t.state === "loading");
  }
}
