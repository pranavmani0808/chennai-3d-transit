import { BufferAttribute, BufferGeometry, Color, CylinderGeometry, ExtrudeGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Shape, type LineSegments, type Material, type Vector3 } from "three";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { PIER, VIADUCT } from "../vendor/cm3d/three/layout.ts";
import { makeConcreteTexture, makeTrackBedTexture } from "../vendor/cm3d/three/textures.ts";
import { outsideHalls, UG_HALL_END } from "../vendor/cm3d/three/tunnelLayout.ts";
import { chunkRanges, composeMatrix, rectProfile, sweepProfile, type ProfilePoint } from "../vendor/cm3d/utils/geometry.ts";
import type { Line, Network } from "../sim/network.ts";
import { FLAT, type Env } from "./env.ts";
import { CONTACT, Fastenings, hanger, mast, wireMaterial, wireMesh, wires, type Support } from "./trackside.ts";
import { sobelNormal } from "./textures.ts";

export const TRACK_CENTRES = 4.2;
export const PLATFORM_LENGTH = 92;
const GAUGE = 1.435;
const CHUNK = 1500;
const PIER_EVERY = 30;
const VIADUCT_MIN = 4;
const TUNNEL_MAX = -7;
const TUNNEL_HALF = 5.4;
const TUNNEL_ROOF = 6;
const WALL = 0.6;

const DECK: ProfilePoint[] = [
  { l: -2.6, y: VIADUCT.girderBottom }, { l: 2.6, y: VIADUCT.girderBottom }, { l: 4, y: -0.98 },
  { l: VIADUCT.halfWidth, y: -0.78 }, { l: VIADUCT.halfWidth, y: VIADUCT.parapet }, { l: VIADUCT.halfWidth - 0.24, y: VIADUCT.parapet },
  { l: VIADUCT.halfWidth - 0.24, y: VIADUCT.deckTop }, { l: -(VIADUCT.halfWidth - 0.24), y: VIADUCT.deckTop },
  { l: -(VIADUCT.halfWidth - 0.24), y: VIADUCT.parapet }, { l: -VIADUCT.halfWidth, y: VIADUCT.parapet }, { l: -VIADUCT.halfWidth, y: -0.78 }, { l: -4, y: -0.98 },
];

/** A flat-bottomed rail: head, web and foot. */
const RAIL: ProfilePoint[] = [
  { l: -0.075, y: -0.2 }, { l: 0.075, y: -0.2 }, { l: 0.075, y: -0.187 }, { l: 0.012, y: -0.165 }, { l: 0.012, y: -0.05 }, { l: 0.036, y: -0.035 }, { l: 0.036, y: 0 },
  { l: -0.036, y: 0 }, { l: -0.036, y: -0.035 }, { l: -0.012, y: -0.05 }, { l: -0.012, y: -0.165 }, { l: -0.075, y: -0.187 },
];

type Kind = "viaduct" | "trough" | "tunnel";

function spans(line: Line): { kind: Kind; a: number; b: number }[] {
  const out: { kind: Kind; a: number; b: number }[] = [];
  const end = line.alignment.length;
  for (let d = 0; d < end; d += 5) {
    const y = line.profile.railAt(d);
    const kind: Kind = y >= VIADUCT_MIN ? "viaduct" : y <= TUNNEL_MAX ? "tunnel" : "trough";
    const last = out[out.length - 1];
    if (last?.kind === kind) last.b = Math.min(end, d + 5);
    else out.push({ kind, a: d, b: Math.min(end, d + 5) });
  }
  return out;
}

/** Open cut between viaduct and tunnel: walls up to 1 m above the street. */
function trough(y: number): ProfilePoint[] {
  const bottom = Math.min(-1.2, -y);
  const top = y < 0 ? 1 - y : 1;
  const o = TUNNEL_HALF + WALL;
  return [
    { l: -o, y: bottom }, { l: o, y: bottom }, { l: o, y: top }, { l: TUNNEL_HALF, y: top }, { l: TUNNEL_HALF, y: VIADUCT.deckTop },
    { l: -TUNNEL_HALF, y: VIADUCT.deckTop }, { l: -TUNNEL_HALF, y: top }, { l: -o, y: top },
  ];
}

function pier(height: number): BufferGeometry {
  const col = new CylinderGeometry(1, 1, height, 14).scale(PIER.depth / 2, 1, PIER.width / 2).translate(0, height / 2, 0);
  const hw = PIER.capWidth / 2;
  const cap = new Shape();
  cap.moveTo(-1.6, 0).lineTo(1.6, 0).lineTo(hw, PIER.capHeight * 0.55).lineTo(hw, PIER.capHeight).lineTo(-hw, PIER.capHeight).lineTo(-hw, PIER.capHeight * 0.55).closePath();
  const head = new ExtrudeGeometry(cap, { depth: 2.2, bevelEnabled: false }).translate(0, 0, -1.1).rotateY(Math.PI / 2).translate(0, height, 0);
  return mergeGeometries([col.toNonIndexed(), head])!;
}

export class Track {
  readonly group = new Group();
  /** Tunnel insides, shown only when the camera is down there. */
  readonly below = new Group();
  private readonly fine: { mesh: Mesh; x: number; z: number }[] = [];
  /** Each line drawn a few pixels wide, for views too far out to see a viaduct. */
  private readonly routes: Line2[] = [];
  private readonly deck: MeshStandardMaterial;

  /** Everything at once, or with `paced` in pieces by `slowly`. */
  constructor(net: Network, paced = false) {
    this.fastenings = new Fastenings(net, TRACK_CENTRES, GAUGE, (rail) => rail <= TUNNEL_MAX);
    const concrete = makeConcreteTexture();
    const bed = makeTrackBedTexture();
    this.deck = new MeshStandardMaterial({ color: "#dcdad4", map: concrete, normalMap: sobelNormal(concrete, 1.2), roughness: 0.88 });
    const mats = {
      deck: this.deck,
      bed: new MeshStandardMaterial({ map: bed, normalMap: sobelNormal(bed, 1.5), roughness: 0.95 }),
      rail: new MeshStandardMaterial({ color: "#a2a9b0", metalness: 0.9, roughness: 0.28 }),
      steel: new MeshStandardMaterial({ metalness: 0.2, roughness: 0.5, vertexColors: true }),
      tunnel: new MeshStandardMaterial({ color: "#a9a8a2", map: concrete, roughness: 0.95, emissive: "#8a8780", emissiveMap: concrete, emissiveIntensity: 0.4 }),
      light: new MeshBasicMaterial({ color: "#fff1d0" }),
    };
    const band = new MeshBasicMaterial({ color: "#20242b", transparent: true, opacity: 0.86, depthTest: false, depthWrite: false });
    const edge = new MeshBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false });
    this.pieces = this.build(net, mats, band, edge);
    if (!paced) for (const _ of this.pieces);
  }

  /** The same, with a rest after each piece, for a page that must keep moving meanwhile. */
  static async slowly(net: Network, rest: () => Promise<void>): Promise<Track> {
    const t = new Track(net, true);
    for (const _ of t.pieces) await rest();
    return t;
  }

  private readonly pieces: Generator<void>;

  private *build(net: Network, mats: Record<"deck" | "bed" | "rail" | "steel" | "tunnel", MeshStandardMaterial> & { light: Material }, band: Material, edge: Material): Generator<void> {
    const piers = new Map<number, Matrix4[]>();
    const post = mast(TRACK_CENTRES / 2);
    const drop = hanger(TRACK_CENTRES / 2, 7.4);
    const ceilings: Matrix4[] = [];
    const wire = wireMaterial();
    const half = TRACK_CENTRES / 2;
    /** Small things in short groups, so only those near the view are drawn. */
    const nearby = (g: BufferGeometry, at: Matrix4[]) => {
      for (let i = 0; i < at.length; i += 20) {
        const mesh = instances(g, mats.steel, at.slice(i, i + 20), false);
        this.small.push({ mesh, x: mesh.boundingSphere!.center.x, z: mesh.boundingSphere!.center.z });
        this.group.add(mesh);
      }
    };
    const bands: BufferGeometry[] = [];
    const edges: BufferGeometry[] = [];
    for (const line of net.lines) {
      const { alignment, profile } = line;
      const height = { heightAt: profile.railAt };
      const uv = { uPerMetre: 1 / 8, vPerMetre: 1 / 4 };
      const halls = line.stations.filter((s) => s.underground).map((s) => [s.d - PLATFORM_LENGTH / 2 - UG_HALL_END, s.d + PLATFORM_LENGTH / 2 + UG_HALL_END] as [number, number]);
      for (const span of spans(line)) {
        for (const [a, b] of chunkRanges(span.a, span.b, CHUNK)) {
          const mid = alignment.point((a + b) / 2);
          const under = span.kind === "tunnel";
          const parent = under ? this.below : this.group;
          const add = (g: BufferGeometry, m: Material, fine: boolean, shadow = false) => {
            const mesh = new Mesh(g, m);
            mesh.matrixAutoUpdate = false;
            mesh.receiveShadow = !under;
            mesh.castShadow = shadow;
            parent.add(mesh);
            if (fine && !under) this.fine.push({ mesh, ...mid });
          };
          if (span.kind === "viaduct") add(sweepProfile(alignment, a, b, 6, DECK, { ...height, ...uv, closed: true }), mats.deck, false, true);
          else if (span.kind === "trough") add(sweepProfile(alignment, a, b, 5, trough(0), { ...height, ...uv, closed: true, profileAt: (d) => trough(profile.railAt(d)) }), mats.deck, false, true);
          else {
            const o = TUNNEL_HALF + WALL;
            const shell: BufferGeometry[] = [];
            const lamps: BufferGeometry[] = [];
            const sweep = (p: number, q: number, l0: number, l1: number, y0: number, y1: number) => sweepProfile(alignment, p, q, 6, rectProfile(l0, l1, y0, y1), { ...height, ...uv, closed: true });
            for (const [p, q] of outsideHalls(a, b, halls)) {
              shell.push(sweep(p, q, -o, o, -1.2, VIADUCT.deckTop), sweep(p, q, TUNNEL_HALF, o, VIADUCT.deckTop, TUNNEL_ROOF), sweep(p, q, -o, -TUNNEL_HALF, VIADUCT.deckTop, TUNNEL_ROOF), sweep(p, q, -o, o, TUNNEL_ROOF, TUNNEL_ROOF + 0.8));
              lamps.push(sweep(p, q, TUNNEL_HALF - 0.08, TUNNEL_HALF, 3.6, 3.75), sweep(p, q, -TUNNEL_HALF, -TUNNEL_HALF + 0.08, 3.6, 3.75));
            }
            if (shell.length) {
              add(mergeGeometries(shell)!, mats.tunnel, false);
              add(mergeGeometries(lamps)!, mats.light, false);
            }
            // At street level: a dark band with edges in the line's colour.
            bands.push(ribbon(line, a, b, -7, 7, () => 0));
            for (const s of [-1, 1]) edges.push(tinted(ribbon(line, a, b, s * 7 - 0.5, s * 7 + 0.5, () => 0), line.colour));
          }
          const beds: BufferGeometry[] = [];
          const rails: BufferGeometry[] = [];
          const plinths: BufferGeometry[] = [];
          for (const c of [-TRACK_CENTRES / 2, TRACK_CENTRES / 2]) {
            beds.push(sweepProfile(alignment, a, b, 6, [{ l: c + 1.5, y: VIADUCT.deckTop + 0.04 }, { l: c - 1.5, y: VIADUCT.deckTop + 0.04 }], { ...height, uPerMetre: 1 / 0.65, vPerMetre: 1 / 3 }));
            for (const r of [-1, 1]) {
              const l = c + r * (GAUGE / 2 + 0.035);
              rails.push(sweepProfile(alignment, a, b, 6, RAIL, { ...height, lateral: l, closed: true }));
              // Concrete plinth the fastenings sit on.
              plinths.push(sweepProfile(alignment, a, b, 6, rectProfile(l - 0.3, l + 0.3, VIADUCT.deckTop, -0.31), { ...height, ...uv, closed: true }));
            }
          }
          add(mergeGeometries(beds)!, mats.bed, true);
          add(mergeGeometries(rails)!, mats.rail, true);
          // Covered cable troughs along both sides, and in tunnels the stiff bar that takes the wire's place.
          for (const s of [-1, 1]) {
            plinths.push(sweepProfile(alignment, a, b, 6, rectProfile(s * 4.12 - 0.17, s * 4.12 + 0.17, VIADUCT.deckTop, -0.2), { ...height, ...uv, closed: true }));
            if (under) plinths.push(sweepProfile(alignment, a, b, 6, rectProfile((s * TRACK_CENTRES) / 2 - 0.04, (s * TRACK_CENTRES) / 2 + 0.04, CONTACT, CONTACT + 0.11), { ...height, ...uv, closed: true }));
          }
          add(mergeGeometries(plinths)!, under ? mats.tunnel : mats.deck, true);
          yield;
        }
      }
      const supports: Support[] = [];
      const masts: Matrix4[] = [];
      const drops: Matrix4[] = [];
      for (const s of line.stations)
        for (let k = -45; k <= 45; k += s.underground ? 9 : 15) {
          const p = alignment.point(s.d + k);
          (s.underground ? ceilings : drops).push(composeMatrix(new Matrix4(), p.x, s.rail, p.z, alignment.heading(s.d + k)));
          if (!s.underground) supports.push({ d: s.d + k, roof: true });
        }
      const route: number[] = [];
      for (let d = line.stations[0].d; d <= line.stations[line.stations.length - 1].d; d += 40) {
        const p = alignment.point(d);
        route.push(p.x, Math.max(1, profile.railAt(d) + 5), p.z);
      }
      const fat = new Line2(new LineGeometry().setPositions(route), new LineMaterial({ color: line.colour, linewidth: 5, transparent: true, depthTest: false, depthWrite: false }));
      fat.renderOrder = 15;
      fat.frustumCulled = false;
      this.routes.push(fat);
      this.group.add(fat);
      for (let d = PIER_EVERY / 2; d < alignment.length; d += PIER_EVERY) {
        const y = profile.railAt(d);
        if (y <= TUNNEL_MAX) continue;
        const p = alignment.point(d);
        const yaw = alignment.heading(d);
        if (line.stations.some((s) => Math.abs(s.d - d) < PLATFORM_LENGTH / 2 + 4)) continue;
        masts.push(composeMatrix(new Matrix4(), p.x, y, p.z, yaw));
        supports.push({ d, roof: false });
        if (y < VIADUCT_MIN) continue;
        const h = Math.round((y + VIADUCT.girderBottom - PIER.capHeight) / 1.5) * 1.5;
        if (h > 1) piers.set(h, [...(piers.get(h) ?? []), composeMatrix(new Matrix4(), p.x, 0, p.z, yaw)]);
      }
      nearby(post, masts);
      nearby(drop, drops);
      supports.sort((a, b) => a.d - b.d);
      // In lengths, so those out of view are skipped.
      for (let i = 0; i < supports.length - 1; i += 40) this.wired.push(wireMesh(wires(line, supports.slice(i, i + 41), half), wire));
      yield;
    }
    for (const l of this.wired) this.group.add(l);
    this.below.add(instances(hanger(half, 8), mats.steel, ceilings, false));
    for (const [h, ms] of piers) this.group.add(instances(pier(h), mats.deck, ms, true));
    const flat = (g: BufferGeometry[], m: Material, order: number) => {
      const mesh = new Mesh(mergeGeometries(g)!, m);
      mesh.renderOrder = order;
      this.group.add(mesh);
    };
    flat(bands, band, FLAT.tunnel);
    flat(edges, edge, FLAT.tunnel + 0.5);
  }

  private readonly small: { mesh: InstancedMesh; x: number; z: number }[] = [];
  private readonly wired: LineSegments[] = [];
  readonly fastenings: Fastenings;

  /** Rails, track beds and masts are too thin to see beyond this (m). */
  detail = 1600;

  update(env: Env, camera: Vector3): void {
    if (this.detail > 500) this.fastenings.update(env, camera);
    else this.fastenings.group.visible = false;
    this.below.visible = env.underground;
    this.group.visible = !env.underground;
    const near = this.detail + CHUNK / 2;
    for (const f of this.fine) f.mesh.visible = env.altitude < this.detail && Math.hypot(f.x - camera.x, f.z - camera.z) < near;
    for (const s of this.small) s.mesh.visible = env.altitude < 700 && Math.hypot(s.x - camera.x, s.z - camera.z) < this.detail * 0.8;
    for (const l of this.wired) l.visible = env.altitude < 500 && this.detail > 500;
    // The line's colour takes over from the viaduct as the view climbs.
    for (const r of this.routes) {
      r.material.opacity = Math.min(1, Math.max(0, (env.range - 1200) / 2500));
      r.visible = r.material.opacity > 0;
    }
    this.deck.roughness = 0.88 - env.rain * 0.4;
  }
}

function ribbon(line: Line, a: number, b: number, l0: number, l1: number, y: (d: number) => number): BufferGeometry {
  return sweepProfile(line.alignment, a, b, 12, [{ l: l1, y: 0 }, { l: l0, y: 0 }], { heightAt: y });
}

function tinted(g: BufferGeometry, colour: string): BufferGeometry {
  const c = new Color(colour);
  const n = g.getAttribute("position").count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(col, i * 3);
  g.setAttribute("color", new BufferAttribute(col, 3));
  return g;
}

export function instances(geo: BufferGeometry, mat: Material, at: Matrix4[], shadow: boolean): InstancedMesh {
  const mesh = new InstancedMesh(geo, mat, at.length);
  at.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

