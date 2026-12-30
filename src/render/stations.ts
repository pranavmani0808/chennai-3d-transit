import { pacer } from "../sim/pause.ts";
import { AdditiveBlending, BoxGeometry, CanvasTexture, Color, ConeGeometry, DoubleSide, Group, InstancedBufferAttribute, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace, type BufferGeometry, type Material } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { bendInto, buildSignBoards, subdivideAlongX, buildStation, buildUndergroundSignBoards, buildUndergroundStation, type StationDims, type StationGeometry } from "../vendor/cm3d/three/stationModel.ts";
import { ensureFontsLoaded, makeConcreteTexture, makeRadialTexture, makeStationSignTexture } from "../vendor/cm3d/three/textures.ts";
import { composeMatrix } from "../vendor/cm3d/utils/geometry.ts";
import type { Network, Station } from "../sim/network.ts";
import { BAKED_PARTS, forBake, type Baked } from "./baked.ts";
import { FLAT, type Env } from "./env.ts";
import { sobelNormal } from "./textures.ts";
import { instances, PLATFORM_LENGTH, TRACK_CENTRES } from "./track.ts";

const PLATFORM_HEIGHT = 1.1;
const COLS = 4;
const ROWS = 16;
const PARTS = ["concrete", "platformTop", "tactile", "roof", "steel", "glass", "facade", "lights"] as const;
type Mats = Record<(typeof PARTS)[number], Material>;

const dims = (rail: number): StationDims => ({ rail, platformLength: PLATFORM_LENGTH, platformHeight: PLATFORM_HEIGHT, trackCentres: TRACK_CENTRES, upperDeck: 10 });
const place = (s: Station, y = 0) => composeMatrix(new Matrix4(), s.x, y, s.z, s.line.alignment.heading(s.d));

/** The model a station uses, and its name in the light bake. */
export function stationModel(s: Station): [key: string, geo: StationGeometry] {
  const rail = Math.round(s.rail);
  const geo = s.underground ? buildUndergroundStation(dims(rail)) : buildStation(dims(rail), false);
  for (const p of BAKED_PARTS) geo[p] = forBake(geo[p]);
  return [`${s.underground ? "under" : "above"}${Math.abs(rail)}`, geo];
}

/** Models of elevated stations that are ready, by the height of their rails. */
type Made = Map<number, ReturnType<typeof stationModel>>;

/** The street entrance modelled in Blender (pipeline/entrance.py), by part. */
export type Entrance = Record<"solid" | "pit" | "glass" | "tint" | "lights", BufferGeometry>;

export interface Entrances {
  model: Entrance;
  /** Clear spots by the street (pipeline/place_entrances.mjs): x, z and heading. */
  doors: Record<string, [number, number, number][]>;
}

export async function loadEntrances(base: string): Promise<Entrances> {
  const [{ scene }, doors] = await Promise.all([new GLTFLoader().loadAsync(`${base}entrance.glb`), fetch(`${base}doors.json`).then((r) => r.json())]);
  return { model: Object.fromEntries(scene.children.map((o) => [o.name, (o as Mesh).geometry])) as Entrance, doors };
}

/** The ground writes no depth, so draw what is below it only where it is seen through the opening of the stairwell. */
function inWell(mat: Material) {
  const before = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vAt, vEye;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvAt = position; vEye = transpose(mat3(instanceMatrix)) * (cameraPosition - instanceMatrix[3].xyz);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vAt, vEye;")
      .replace("void main() {", `void main() {
        if (vAt.y < -0.01) {
          vec3 door = mix(vEye, vAt, vEye.y / (vEye.y - vAt.y));
          if (door.x < -4.42 || door.x > 2.2 || abs(door.z) > 2.02) discard;
        }`);
  };
  mat.customProgramCacheKey = () => "stairwell";
}

/** Elevated stations (one instanced model per rail height) and underground ones with their street entrances. */
export class Stations {
  readonly group = new Group();
  readonly below = new Group();
  private readonly glow: { mat: MeshBasicMaterial; day: number; night: number }[] = [];
  private readonly facade: MeshStandardMaterial;
  private readonly baked: Baked;
  /** Lit by the platform lamps at night. */
  private readonly platform = new MeshStandardMaterial({ vertexColors: true, color: "#c9cbcd", roughness: 0.45, emissive: "#ffe6bd", emissiveIntensity: 0 });
  private readonly boards = new MeshBasicMaterial({ side: DoubleSide });

  /** The same, with a rest after each kind of station, for a page that must keep moving meanwhile. */
  static async slowly(net: Network, baked: Baked, entrances: Entrances, rest: () => Promise<void>): Promise<Stations> {
    const made: Made = new Map();
    for (const s of net.lines.flatMap((l) => l.stations)) {
      if (s.underground || made.has(Math.round(s.rail))) continue;
      made.set(Math.round(s.rail), stationModel(s));
      await rest();
    }
    return new Stations(net, baked, entrances, made);
  }

  constructor(net: Network, baked: Baked, entrances: Entrances, made: Made = new Map()) {
    this.baked = baked;
    const concrete = makeConcreteTexture();
    const bump = sobelNormal(concrete, 1);
    this.facade = new MeshStandardMaterial({ vertexColors: true, color: "#3f5265", roughness: 0.18, metalness: 0.55, emissive: "#ffe2b0", emissiveIntensity: 0 });
    const mats: Mats = {
      concrete: new MeshStandardMaterial({ vertexColors: true, color: "#e4e2dc", map: concrete, normalMap: bump, roughness: 0.85 }),
      platformTop: this.platform,
      tactile: new MeshStandardMaterial({ roughness: 0.6 }),
      roof: new MeshStandardMaterial({ vertexColors: true, color: "#f2f4f6", roughness: 0.35, metalness: 0.35, side: DoubleSide }),
      steel: new MeshStandardMaterial({ vertexColors: true, color: "#99a1a9", roughness: 0.35, metalness: 0.7 }),
      glass: new MeshStandardMaterial({ color: "#9fb9cc", roughness: 0.05, metalness: 0.4, transparent: true, opacity: 0.3, depthWrite: false }),
      facade: this.facade,
      lights: new MeshBasicMaterial(),
    };
    const all = net.lines.flatMap((l) => l.stations);

    const byRail = new Map<number, Station[]>();
    for (const s of all) if (!s.underground) byRail.set(Math.round(s.rail), [...(byRail.get(Math.round(s.rail)) ?? []), s]);
    for (const list of byRail.values()) this.instanced(this.shaded(list[0], made.get(Math.round(list[0].rail))), list, mats, this.group);

    const under = all.filter((s) => s.underground);
    const lit = (m: Material, k: number) => {
      const c = (m as MeshStandardMaterial).clone();
      c.emissive = c.color.clone();
      c.emissiveIntensity = k;
      // The glow stands in for bounced light, so it takes the baked shade too.
      c.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vColor.rgb;");
      };
      c.customProgramCacheKey = () => "shaded-glow";
      return c;
    };
    const ug: Mats = { ...mats, concrete: lit(mats.concrete, 0.4), platformTop: lit(mats.platformTop, 0.35), roof: lit(mats.roof, 0.5), facade: lit(mats.facade, 0.3), steel: lit(mats.steel, 0.3) };
    this.entrances(under, entrances, lit);
    this.unbuilt = new Set(under);
    this.ug = ug;
    void this.signs(all);
  }

  private shaded(s: Station, made = stationModel(s)): StationGeometry {
    const [key, geo] = made;
    for (const p of BAKED_PARTS) this.baked.shade(`${key}.${p}`, geo[p]);
    return geo;
  }

  private instanced(geo: StationGeometry, list: Station[], mats: Mats, parent: Group) {
    for (const part of PARTS) {
      const mesh = instances(geo[part], mats[part], list.map((s) => place(s)), part !== "glass" && part !== "lights" && part !== "tactile");
      const tint = part === "tactile" ? (s: Station) => new Color(s.line.colour) : part === "lights" ? (s: Station) => new Color(s.stop ? "#fff1d6" : "#2a2d31") : null;
      if (tint) mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(list.flatMap((s) => tint(s).toArray())), 3);
      if (part === "glass") mesh.renderOrder = 4;
      parent.add(mesh);
    }
  }

  /** Halls seen from a train in the tunnels. Few people go there, so each is built as a train nears it. */
  private readonly unbuilt: Set<Station>;
  private readonly ug: Mats;
  private readonly straight = new Map<number, StationGeometry>();

  /** Halls follow their own stretch of curved track. */
  private hall(s: Station, mats: Mats) {
    const { alignment } = s.line;
    const frame = (x: number) => {
      const p = alignment.point(s.d + x);
      const t = alignment.tangent(s.d + x);
      return { px: p.x, pz: p.z, tx: t.x, tz: t.z };
    };
    const rail = Math.round(s.rail);
    let geo = this.straight.get(rail);
    if (!geo) {
      geo = this.shaded(s);
      for (const part of PARTS) geo[part] = subdivideAlongX(geo[part], 3);
      this.straight.set(rail, geo);
    }
    for (const part of PARTS) {
      const mat = part === "tactile" ? new MeshStandardMaterial({ color: s.line.colour }) : mats[part];
      const g = geo[part].clone();
      bendInto(g, geo[part], frame, 0);
      this.below.add(new Mesh(g, mat));
    }
  }

  /** What marks an underground station on the street: entrances modelled in Blender, on paving, each with a lit totem. */
  private entrances(list: Station[], { model, doors }: Entrances, lit: (m: Material, k: number) => Material) {
    const spots = list.flatMap((s) => (doors[`${s.line.id}/${s.id}`] ?? []).map(([x, z, turn]) => ({ at: new Matrix4().makeRotationY(turn).setPosition(x, 0, z), colour: new Color(s.line.colour) })));
    const at = spots.map((d) => d.at);
    const add = (geo: BufferGeometry, mat: Material, order = 0, shadow = false, tinted = false) => {
      const mesh = instances(geo, mat, at, shadow);
      if (tinted) spots.forEach((d, i) => mesh.setColorAt(i, d.colour));
      mesh.renderOrder = order;
      this.group.add(mesh);
    };
    const painted = new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.15 });
    const well = lit(painted, 0.3);
    inWell(well);
    const band = new MeshBasicMaterial();
    const totem = new MeshBasicMaterial();
    this.glow.push({ mat: band, day: 1, night: 2.2 }, { mat: totem, day: 1, night: 2.6 });
    add(new PlaneGeometry(13.4, 6).rotateX(-Math.PI / 2).translate(1.1, 0, 0), new MeshStandardMaterial({ color: "#c3c1ba", roughness: 0.7, depthTest: false, depthWrite: false }), FLAT.plaza);
    add(model.solid, painted, 0, true);
    add(model.pit, well);
    add(model.lights, new MeshBasicMaterial({ color: "#fff1d6" }));
    add(model.tint, band, 0, false, true);
    add(model.glass, new MeshStandardMaterial({ color: "#9fb9cc", roughness: 0.05, metalness: 0.4, transparent: true, opacity: 0.28, depthWrite: false }), 4);
    const [x, z] = [7, 2.3];
    add(new BoxGeometry(0.4, 5.2, 0.4).translate(x, 2.6, z), new MeshStandardMaterial({ color: "#99a1a9", roughness: 0.35, metalness: 0.7 }), 0, true);
    add(new BoxGeometry(0.6, 1.5, 1.5).translate(x, 5.7, z), totem, 0, false, true);
    this.pool = new MeshBasicMaterial({ map: makeRadialTexture(), color: "#ffe0b0", transparent: true, opacity: 0, blending: AdditiveBlending, depthTest: false, depthWrite: false });
    add(new PlaneGeometry(16, 16).rotateX(-Math.PI / 2).translate(x, 0, z), this.pool, FLAT.pool);
    // Light falling from the totems.
    this.cone = new MeshBasicMaterial({ color: "#ffe0b0", transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, side: DoubleSide });
    add(new ConeGeometry(2.6, 5, 20, 1, true).translate(x, 2.6, z), this.cone);
  }

  private pool!: MeshBasicMaterial;
  private cone!: MeshBasicMaterial;

  /** Name boards in English and Tamil: one atlas and one mesh above ground, one below. */
  private async signs(all: Station[]) {
    await ensureFontsLoaded();
    const c = document.createElement("canvas");
    c.width = 2048;
    c.height = 2048;
    const ctx = c.getContext("2d")!;
    const [w, h] = [c.width / COLS, c.height / ROWS];
    const above: BufferGeometry[] = [];
    const under: BufferGeometry[] = [];
    const rest = pacer();
    for (const [i, s] of all.entries()) {
      await rest();
      const [col, row] = [i % COLS, Math.floor(i / COLS)];
      const one = makeStationSignTexture(s.name, s.nameTa, s.line.colour, s.stop);
      ctx.drawImage(one.image as HTMLCanvasElement, col * w, row * h, w, h);
      one.dispose();
      const g = s.underground ? buildUndergroundSignBoards(dims(s.rail)) : buildSignBoards(dims(Math.round(s.rail)), Math.round(s.rail));
      const uv = g.getAttribute("uv");
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (col + uv.getX(k)) / COLS, 1 - (row + 1 - uv.getY(k)) / ROWS);
      (s.underground ? under : above).push(g.applyMatrix4(place(s)));
    }
    const tex = new CanvasTexture(c);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 8;
    this.boards.map = tex;
    this.boards.needsUpdate = true;
    this.group.add(new Mesh(mergeGeometries(above)!, this.boards));
    this.below.add(new Mesh(mergeGeometries(under)!, this.boards));
  }

  update(env: Env): void {
    this.below.visible = env.underground;
    if (env.underground && !env.indoors)
      for (const s of this.unbuilt)
        if (Math.hypot(s.x - env.focus.x, s.z - env.focus.z) < 1400) {
          this.unbuilt.delete(s);
          this.hall(s, this.ug);
          break;
        }
    // From this high a station is smaller than its marker on the line.
    this.group.visible = !env.underground && env.altitude < 7000;
    this.platform.emissiveIntensity = env.night * 0.55;
    for (const g of this.glow) g.mat.color.setScalar(g.day + (g.night - g.day) * env.night);
    this.facade.emissiveIntensity = env.night * 0.7;
    this.pool.opacity = env.night * 0.45;
    this.cone.opacity = env.night * 0.07;
  }
}

