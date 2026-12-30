import { CanvasTexture, DoubleSide, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3, type BufferGeometry, type Material } from "three";
import { busGeometry, LOOKS, Skin, type BusLook } from "./busmodel.ts";
import { along, RAIL_TOP } from "./near.ts";
import type { Only } from "./ride.ts";
import { armGeometry, cabGeometry, coachGeometry, trainSkin } from "./trainmodel.ts";
import { BUS_TYPES } from "../sim/bustype.ts";
import { PITCH, TRAIN_LOOKS, type LocalTrain, type TrainLook } from "../sim/local.ts";
import type { Point, Spot } from "../sim/path.ts";

/** A soft shadow to stand on. */
function shade(): CanvasTexture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [128, 48];
  const g = canvas.getContext("2d")!;
  // Only the blurred shadow of a box drawn out of sight; Safari has no blur filter.
  [g.shadowColor, g.shadowBlur, g.shadowOffsetX] = ["rgba(20,24,30,0.6)", 12, 500];
  g.fillRect(9 - 500, 9, 110, 30);
  return new CanvasTexture(canvas);
}

/** Most coaches of one kind of train at a time. */
const COACHES = 12 * 14;
const BUS_LONG = 12;
/** A bus is drawn at least this long (pixels), so that it can be found among the houses. */
const BUS_SEEN = 40;
/** Most buses of one look at a time. */
const BUSES = 100;

export interface BusHere {
  spot: Spot;
  look: BusLook;
}

const [UP, SIDE, T] = [new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Quaternion()];
const [M, Q, V, S] = [new Matrix4(), new Quaternion(), new Vector3(), new Vector3()];

const PINK = new MeshStandardMaterial({ color: "#e0488a", emissive: "#e0488a", emissiveIntensity: 0.35, side: DoubleSide });

/** The buses and local trains in 3D. */
export class Fleet {
  readonly group = new Group();
  private readonly trains = new Map<TrainLook, Record<"coach" | "cab" | "arm", InstancedMesh>>();
  private readonly buses = new Map<BusLook, { mesh: InstancedMesh; skin: Skin }>();
  private readonly shade: InstancedMesh;
  private readonly size: number;
  /** How far away trains are still drawn (m). */
  private readonly reach: number;
  /** The route on the buses' boards, or none to show each one's kind. */
  route = "";
  private way: Point[] | null = null;
  private line: Mesh | null = null;

  constructor(lite: boolean) {
    this.reach = lite ? 1100 : 3000;
    this.size = lite ? 1024 : 2048;
    this.shade = this.mesh(new PlaneGeometry(BUS_LONG + 1.6, 4.2).rotateX(-Math.PI / 2), new MeshBasicMaterial({ map: shade(), transparent: true, depthWrite: false }), BUSES);
  }

  /** The way of the route on the road, or none. */
  follow(way: Point[] | null): void {
    if (way === this.way) return;
    this.way = way;
    this.line?.removeFromParent();
    this.line?.geometry.dispose();
    this.line = way && along(way, 0.7, PINK);
    if (this.line) this.group.add(this.line);
  }

  private mesh(g: BufferGeometry, material: Material, most: number): InstancedMesh {
    const m = new InstancedMesh(g, material, most);
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.frustumCulled = false;
    m.count = 0;
    this.group.add(m);
    return m;
  }

  /** One kind that is not made yet, for its picture to go to the graphics card. */
  warm(only: Only): CanvasTexture | null {
    this.fresh = false;
    const bus = !(only && only !== "bus") && LOOKS.find((l) => !this.buses.has(l));
    if (bus) return this.bus(bus), this.buses.get(bus)!.skin.map;
    const train = !(only && only !== "rail") && TRAIN_LOOKS.find((l) => !this.trains.has(l));
    return train ? ((this.train(train)!.coach.material as MeshStandardMaterial).map as CanvasTexture) : null;
  }

  /** One was made for this picture already; the next can wait for the next picture. */
  private fresh = false;

  /** Each kind of bus is made when the first one is seen. */
  private bus(look: BusLook) {
    let b = this.buses.get(look);
    if (!b) {
      if (this.fresh) return null;
      this.fresh = true;
      const skin = new Skin(look, this.size);
      // Lit a little from within, so that the shaded side can still be read.
      const mesh = this.mesh(busGeometry(look), new MeshStandardMaterial({ map: skin.map, emissiveMap: skin.map, emissive: 0xffffff, emissiveIntensity: 0.28, roughness: 0.38, metalness: 0.05 }), BUSES);
      this.buses.set(look, (b = { mesh, skin }));
    }
    b.skin.draw(this.route || (BUS_TYPES.find((t) => t.id === look)?.name.toUpperCase() ?? "MTC"));
    return b.mesh;
  }

  /** Each kind of train is made when the first one is seen. */
  private train(look: TrainLook) {
    let t = this.trains.get(look);
    if (!t) {
      if (this.fresh) return null;
      this.fresh = true;
      const map = trainSkin(look, this.size);
      const paint = new MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.22, roughness: 0.45, metalness: 0.1, side: DoubleSide });
      this.trains.set(look, (t = { coach: this.mesh(coachGeometry(look), paint, COACHES), cab: this.mesh(cabGeometry(look), paint, COACHES / 4), arm: this.mesh(armGeometry(), paint, COACHES / 2) }));
    }
    return t;
  }

  update(trains: LocalTrain[], buses: Iterable<BusHere>, eye: Vector3, perPixel: number): void {
    this.fresh = false;
    const n = new Map<TrainLook, number>();
    for (const t of this.trains.values()) t.cab.count = t.arm.count = 0;
    for (const t of trains) {
      const at = n.get(t.look) ?? 0;
      if (Math.hypot(t.spot.x - eye.x, t.spot.z - eye.z) > this.reach || at + t.coaches > COACHES) continue;
      const parts = this.train(t.look);
      if (!parts) continue;
      const { coach, cab, arm } = parts;
      const spot = (d: number) => t.path.spot(d, true);
      for (let i = 0; i < t.coaches; i++) {
        const d = t.d + ((t.coaches - 1) / 2 - i) * PITCH;
        // It rests on its two sets of wheels, so it cuts the corners of a curve.
        const [p, q] = [spot(d - 7.2), spot(d + 7.2)];
        const long = Math.hypot(q.x - p.x, q.z - p.z) || 1;
        V.set((p.x + q.x) / 2, (p.y + q.y) / 2 + RAIL_TOP, (p.z + q.z) / 2);
        Q.setFromAxisAngle(UP, Math.atan2(p.z - q.z, q.x - p.x)).multiply(T.setFromAxisAngle(SIDE, Math.atan2(q.y - p.y, long)));
        M.compose(V, Q, S.set(1, 1, 1));
        coach.setMatrixAt(at + i, M);
        if (i % 3 === 1) arm.setMatrixAt(arm.count++, M);
        if (i === 0) cab.setMatrixAt(cab.count++, M);
        if (i === t.coaches - 1) cab.setMatrixAt(cab.count++, M.compose(V, Q.multiply(T.setFromAxisAngle(UP, Math.PI)), S));
      }
      n.set(t.look, at + t.coaches);
    }
    for (const [look, parts] of this.trains) {
      parts.coach.count = n.get(look) ?? 0;
      for (const m of Object.values(parts)) m.instanceMatrix.needsUpdate = true;
    }
    const scale = Math.max(1, (BUS_SEEN * perPixel) / BUS_LONG);
    let all = 0;
    const count = new Map(LOOKS.map((l) => [l, 0]));
    for (const { spot, look } of buses) {
      const i = count.get(look)!;
      if (i === BUSES) continue;
      const mesh = this.bus(look);
      if (!mesh) continue;
      count.set(look, i + 1);
      this.put(mesh, i, spot, 2.6, scale, 0.1);
      if (all < BUSES) this.put(this.shade, all++, spot, 2.6, scale, 0.09, look === "small" ? 0.72 : 1);
    }
    this.done(this.shade, all);
    for (const [l, { mesh }] of this.buses) this.done(mesh, count.get(l)!);
  }

  private put(mesh: InstancedMesh, n: number, s: Spot, left: number, scale: number, y: number, long = 1): void {
    const [c, sn] = [Math.cos(s.yaw), Math.sin(s.yaw)];
    V.set(s.x - sn * left, y + s.y, s.z - c * left);
    mesh.setMatrixAt(n, M.compose(V, Q.setFromAxisAngle(UP, s.yaw), S.set(scale * long, scale, scale)));
  }

  private done(mesh: InstancedMesh, n: number): void {
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
  }
}
