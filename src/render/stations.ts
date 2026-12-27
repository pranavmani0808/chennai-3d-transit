import { AdditiveBlending, BoxGeometry, CanvasTexture, Color, ConeGeometry, DoubleSide, Group, InstancedBufferAttribute, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace, type BufferGeometry, type Material } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { ROAD } from "../vendor/cm3d/three/layout.ts";
import { bendToTrack, buildSignBoards, buildStation, buildStationEntrances, buildUndergroundSignBoards, buildUndergroundStation, type StationDims, type StationGeometry } from "../vendor/cm3d/three/stationModel.ts";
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

/** The model a station uses, and its name in the light bake; null is the street entrance of an underground one. */
export function stationModel(s: Station | null): [key: string, geo: StationGeometry] {
  const rail = s ? Math.round(s.rail) : -14;
  const geo = !s ? buildStationEntrances(dims(rail)) : s.underground ? buildUndergroundStation(dims(rail)) : buildStation(dims(rail), false);
  for (const p of BAKED_PARTS) geo[p] = forBake(geo[p]);
  return [!s ? "entrance" : `${s.underground ? "under" : "above"}${Math.abs(rail)}`, geo];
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

  constructor(net: Network, baked: Baked) {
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
    for (const list of byRail.values()) this.instanced(this.shaded(list[0]), list, mats, this.group);

    const under = all.filter((s) => s.underground);
    this.entrances(under, mats);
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
    for (const s of under) this.hall(s, ug);
    void this.signs(all);
  }

  private shaded(s: Station | null): StationGeometry {
    const [key, geo] = stationModel(s);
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

  /** Halls follow their own stretch of curved track. */
  private hall(s: Station, mats: Mats) {
    const { alignment } = s.line;
    const frame = (x: number) => {
      const p = alignment.point(s.d + x);
      const t = alignment.tangent(s.d + x);
      return { px: p.x, pz: p.z, tx: t.x, tz: t.z };
    };
    const geo = this.shaded(s);
    for (const part of PARTS) {
      const mat = part === "tactile" ? new MeshStandardMaterial({ color: s.line.colour }) : mats[part];
      this.below.add(new Mesh(bendToTrack(geo[part], frame), mat));
    }
  }

  /** What marks an underground station on the street: plaza, four entrances and lit totems. */
  private entrances(list: Station[], mats: Mats) {
    const L = PLATFORM_LENGTH;
    this.instanced(this.shaded(null), list, { ...mats, facade: mats.concrete }, this.group);
    const out = ROAD.halfWidth + ROAD.sidewalk;
    const spots = [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (L / 2 - 1), b * out] as const));
    // A paved plaza round each pair of entrances, clear of the road between them.
    const paving = mergeGeometries([-1, 1].flatMap((a) => [-1, 1].map((b) => new PlaneGeometry(20, 9).rotateX(-Math.PI / 2).translate(a * (L / 2 - 6), 0, b * (out + 3)))))!;
    const plaza = instances(paving, new MeshStandardMaterial({ color: "#c3c1ba", roughness: 0.7, depthTest: false, depthWrite: false }), list.map((s) => place(s)), false);
    plaza.renderOrder = FLAT.plaza;
    const posts = mergeGeometries(spots.map(([x, z]) => new BoxGeometry(0.5, 5.2, 0.5).translate(x, 2.6, z)))!;
    const heads = mergeGeometries(spots.map(([x, z]) => new BoxGeometry(1.7, 1.7, 0.7).translate(x, 5.8, z)))!;
    const totem = new MeshBasicMaterial();
    const headMesh = instances(heads, totem, list.map((s) => place(s)), false);
    list.forEach((s, i) => headMesh.setColorAt(i, new Color(s.line.colour)));
    this.glow.push({ mat: totem, day: 1, night: 2.6 });
    const pool = new MeshBasicMaterial({ map: makeRadialTexture(), color: "#ffe0b0", transparent: true, opacity: 0, blending: AdditiveBlending, depthTest: false, depthWrite: false });
    this.pool = pool;
    const pools = mergeGeometries(spots.map(([x, z]) => new PlaneGeometry(16, 16).rotateX(-Math.PI / 2).translate(x, 0, z)))!;
    const poolMesh = instances(pools, pool, list.map((s) => place(s)), false);
    poolMesh.renderOrder = FLAT.pool;
    this.group.add(plaza, instances(posts, new MeshStandardMaterial({ color: "#99a1a9", roughness: 0.35, metalness: 0.7 }), list.map((s) => place(s)), true), headMesh, poolMesh);
    // Light falling from the totems.
    const cones = mergeGeometries(spots.map(([x, z]) => new ConeGeometry(2.6, 5, 20, 1, true).translate(x, 2.6, z)))!;
    this.cone = new MeshBasicMaterial({ color: "#ffe0b0", transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, side: DoubleSide });
    this.group.add(instances(cones, this.cone, list.map((s) => place(s)), false));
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
    all.forEach((s, i) => {
      const [col, row] = [i % COLS, Math.floor(i / COLS)];
      const one = makeStationSignTexture(s.name, s.nameTa, s.line.colour, s.stop);
      ctx.drawImage(one.image as HTMLCanvasElement, col * w, row * h, w, h);
      one.dispose();
      const g = s.underground ? buildUndergroundSignBoards(dims(s.rail)) : buildSignBoards(dims(Math.round(s.rail)), Math.round(s.rail));
      const uv = g.getAttribute("uv");
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (col + uv.getX(k)) / COLS, 1 - (row + 1 - uv.getY(k)) / ROWS);
      (s.underground ? under : above).push(g.applyMatrix4(place(s)));
    });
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
    // From this high a station is smaller than its marker on the line.
    this.group.visible = !env.underground && env.altitude < 7000;
    this.platform.emissiveIntensity = env.night * 0.55;
    for (const g of this.glow) g.mat.color.setScalar(g.day + (g.night - g.day) * env.night);
    this.facade.emissiveIntensity = env.night * 0.7;
    this.pool.opacity = env.night * 0.45;
    this.cone.opacity = env.night * 0.07;
  }
}

