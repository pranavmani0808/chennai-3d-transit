import { AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, DoubleSide, DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Points, PointsMaterial, Quaternion, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { TRAIN } from "../vendor/cm3d/three/layout.ts";
import { makeRadialTexture } from "../vendor/cm3d/three/textures.ts";
import { BOGIE_OFFSET, buildCar, NOSE_TIP, type CarGeometry, type CarKind } from "../vendor/cm3d/three/trainModel.ts";
import { Spring } from "../sim/suspension.ts";
import { CROSSOVER, type Direction, type LineTimetable, type TrainState } from "../sim/timetable.ts";
import { forBake, type Baked } from "./baked.ts";
import type { Env } from "./env.ts";
import { TRACK_CENTRES } from "./track.ts";

export const CARS = 4;
/** Coaches farther than this are drawn without doors, seats and glass (m). */
const DETAIL = 700;
const PART_COLOUR = { dark: "#23272d", under: "#5d636b", steel: "#b4bcc5", seats: "#5d7891", floor: "#545d68", ceiling: "#eef1f3" } as const;
const UP = new Vector3(0, 1, 0);

export interface TrainView {
  state: TrainState;
  /** Middle of the train, and the leading cab. */
  centre: Vector3;
  cab: Vector3;
  cabTurn: Quaternion;
  rail: number;
}

interface Body extends TrainView {
  roll: Spring;
  pitch: Spring;
  cars: Matrix4[];
  yawWas: number;
}

/** Vertex colours only, so the parts of a coach merge into one instanced mesh. */
function painted(g: BufferGeometry, colour?: string): BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g.clone();
  for (const k of Object.keys(out.attributes)) if (k !== "position" && k !== "normal" && (k !== "color" || colour)) out.deleteAttribute(k);
  if (colour) {
    const c = new Color(colour);
    const n = out.getAttribute("position").count;
    out.setAttribute("color", new BufferAttribute(new Float32Array(Array.from({ length: n }, () => c.toArray()).flat()), 3));
  }
  return out;
}

/** Single-arm pantograph, raised to the overhead wire. */
function pantograph(): BufferGeometry {
  const arm = (len: number, turn: number, x: number, y: number) => new BoxGeometry(len, 0.07, 0.07).rotateZ(turn).translate(x, y, 0);
  return painted(
    mergeGeometries([
      new BoxGeometry(1.7, 0.12, 1.3).translate(0, TRAIN.roof + 0.1, 0),
      arm(1.9, 0.5, -0.1, TRAIN.roof + 0.6),
      arm(2, -0.55, -0.1, TRAIN.roof + 1.5),
      new BoxGeometry(0.4, 0.06, 1.7).translate(-0.9, TRAIN.roof + 2.02, 0),
    ])!,
    "#3b4148",
  );
}

/** Everything solid on a coach as one painted geometry. */
export function coach(kind: CarKind, g = buildCar(kind)): BufferGeometry {
  const wheels = g.wheelPositions.map(([x, y, z]) => painted(g.wheel.clone().translate(x, y, z), "#4a4f55"));
  const inside = (["steel", "seats", "floor", "ceiling"] as const).map((k) => painted(g[k], PART_COLOUR[k]));
  return forBake(mergeGeometries([painted(g.body), ...(g.nose ? [painted(g.nose)] : []), painted(g.dark, PART_COLOUR.dark), painted(g.under, PART_COLOUR.under), ...wheels, ...(kind === "TC" ? [pantograph()] : []), ...inside])!, 3);
}

/** Coaches that are ready: their parts, and the solid ones as one. */
type Made = Partial<Record<CarKind, [CarGeometry, BufferGeometry]>>;

export class Trains {
  readonly group = new Group();
  readonly views: Body[];
  private readonly solid: InstancedMesh[] = [];
  private readonly rough: InstancedMesh[] = [];
  private readonly fine: InstancedMesh[] = [];
  private readonly leaves: { mesh: InstancedMesh; geo: CarGeometry }[] = [];
  private readonly lamps: InstancedMesh;
  private readonly beams: InstancedMesh;
  private readonly ghost: InstancedMesh;
  private readonly dots: Points<BufferGeometry, PointsMaterial>;
  private readonly saloon = new MeshBasicMaterial({ color: "#fff4df" });
  private readonly bodyMat = new MeshStandardMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.32 });
  private readonly m = new Matrix4();
  private readonly local = new Matrix4();
  private readonly q = new Quaternion();
  private readonly tilt = new Quaternion();
  private readonly v = new Vector3();
  private readonly one = new Vector3(1, 1, 1);
  private readonly front = { x: 0, z: 0 };
  private readonly rear = { x: 0, z: 0 };

  /** The same, with a rest between the coaches, for a page that must keep moving meanwhile. */
  static async slowly(tables: LineTimetable[], baked: Baked, rest: () => Promise<void>): Promise<Trains> {
    const made: Made = {};
    for (const kind of ["DMC", "TC"] as const) {
      const car = buildCar(kind);
      await rest();
      made[kind] = [car, coach(kind, car)];
      await rest();
    }
    return new Trains(tables, baked, made);
  }

  constructor(tables: LineTimetable[], baked: Baked, made: Made = {}) {
    this.views = tables.flatMap((t) => t.trains).map((state) => ({
      state, centre: new Vector3(), cab: new Vector3(), cabTurn: new Quaternion(), rail: 0, yawWas: NaN,
      roll: new Spring(), pitch: new Spring(38, 5.5, 0.02), cars: Array.from({ length: CARS }, () => new Matrix4()),
    }));
    const max = this.views.length * 2;
    const mesh = (g: BufferGeometry, m: MeshStandardMaterial | MeshBasicMaterial, count: number, shadow = false) => {
      const i = new InstancedMesh(g, m, count);
      i.instanceMatrix.setUsage(DynamicDrawUsage);
      i.frustumCulled = false;
      i.castShadow = i.receiveShadow = shadow;
      i.count = 0;
      this.group.add(i);
      return i;
    };
    const glass = new MeshStandardMaterial({ color: "#0c1620", metalness: 0.6, roughness: 0.05, transparent: true, opacity: 0.42, depthWrite: false, side: DoubleSide });
    const shield = new MeshStandardMaterial({ color: "#26384a", metalness: 0.6, roughness: 0.06 });
    const stripe = new MeshStandardMaterial({ roughness: 0.4 });
    const leaf = new MeshStandardMaterial({ vertexColors: true, metalness: 0.3, roughness: 0.32 });
    for (const kind of ["DMC", "TC"] as const) {
      const [g, body] = made[kind] ?? [buildCar(kind)];
      this.solid.push(mesh(baked.shade(`${kind}.coach`, body ?? coach(kind, g)), this.bodyMat, max, true));
      // From afar: the painted shell with closed sides instead of see-through windows.
      const sides = painted(new BoxGeometry(TRAIN.carLength - 2.4, 1.1, TRAIN.width - 0.06).translate(kind === "DMC" ? -0.8 : 0, 2.3, 0), "#1b2530");
      const plain = painted(new BoxGeometry(TRAIN.carLength - 1.4, 2.7, TRAIN.width).translate(kind === "DMC" ? -0.7 : 0, 2.45, 0), "#aab0b6");
      const roof = painted(new BoxGeometry(TRAIN.carLength - 1.4, 0.35, TRAIN.width + 0.02).translate(kind === "DMC" ? -0.7 : 0, 3.6, 0), "#2864ec");
      this.rough.push(mesh(mergeGeometries([plain, roof, sides.scale(1, 1, 1.04)])!, this.bodyMat, max));
      this.fine.push(mesh(g.lights, this.saloon, max), mesh(g.glass, glass, max), mesh(g.stripe, stripe, max), mesh(g.windshield ?? new BufferGeometry(), shield, max));
      this.leaves.push({ mesh: mesh(mergeGeometries([painted(g.doorLeaf), painted(g.doorGlass, "#1a2632")])!, leaf, max * g.leaves.length), geo: g });
    }
    const cab = this.leaves[0].geo;
    this.lamps = mesh(painted(cab.headlights!, "#ffffff"), new MeshBasicMaterial({ vertexColors: true }), max);
    const cone = new ConeGeometry(7, 60, 20, 1, true).rotateZ(Math.PI / 2).translate(30 + NOSE_TIP, 1.2, 0);
    // Fade the beam out along its length.
    const p = cone.getAttribute("position");
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) col.fill(Math.max(0, 1 - (p.getX(i) - NOSE_TIP) / 60) ** 2, i * 3, i * 3 + 3);
    cone.setAttribute("color", new BufferAttribute(col, 3));
    this.beams = mesh(cone, new MeshBasicMaterial({ color: "#fff2d0", vertexColors: true, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false }), this.views.length);
    this.ghost = mesh(outline(), new MeshBasicMaterial({ transparent: true, opacity: 0.8, depthTest: false, depthWrite: false }), this.views.length * CARS);
    this.ghost.renderOrder = 20;
    const dots = new BufferGeometry();
    dots.setAttribute("position", new BufferAttribute(new Float32Array(this.views.length * 3), 3));
    dots.setAttribute("color", new BufferAttribute(new Float32Array(this.views.length * 3), 3));
    this.dots = new Points(dots, new PointsMaterial({ size: 13, sizeAttenuation: false, map: disc(), alphaTest: 0.3, vertexColors: true, transparent: true, depthTest: false, fog: false }));
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 21;
    this.group.add(this.dots);
  }

  update(dt: number, env: Env, eye: Vector3): void {
    for (const b of this.views) if (b.state.running) this.pose(b, dt);
    const solid = [0, 0];
    const rough = [0, 0];
    const doors = [0, 0];
    let lamps = 0;
    let beams = 0;
    let ghosts = 0;
    let dots = 0;
    const colour = new Color();
    const dotPos = this.dots.geometry.getAttribute("position") as BufferAttribute;
    const dotCol = this.dots.geometry.getAttribute("color") as BufferAttribute;
    for (const b of this.views) {
      if (!b.state.running) continue;
      colour.set(b.state.line.colour);
      dotPos.setXYZ(dots, b.centre.x, b.centre.y + 3, b.centre.z);
      dotCol.setXYZ(dots++, colour.r, colour.g, colour.b);
      const below = b.centre.y < -2;
      if (below && !env.underground) {
        for (const c of b.cars) {
          this.ghost.setMatrixAt(ghosts, c);
          this.ghost.setColorAt(ghosts++, colour);
        }
        continue;
      }
      const near = b.centre.distanceToSquared(eye) < DETAIL * DETAIL;
      b.cars.forEach((c, i) => {
        const kind = i === 0 || i === CARS - 1 ? 0 : 1;
        if (kind === 0) {
          this.lamps.setMatrixAt(lamps, c);
          this.lamps.setColorAt(lamps++, i === 0 ? HEAD : TAIL);
        }
        if (!near) {
          this.rough[kind].setMatrixAt(rough[kind]++, c);
          return;
        }
        const n = solid[kind]++;
        this.solid[kind].setMatrixAt(n, c);
        for (let k = 0; k < 4; k++) this.fine[kind * 4 + k].setMatrixAt(n, c);
        this.fine[kind * 4 + 2].setColorAt(n, colour);
        // Doors open on the platform side: the left of travel (the last coach faces backwards).
        const { mesh, geo } = this.leaves[kind];
        const side = i === CARS - 1 ? 1 : -1;
        for (const l of geo.leaves) {
          const open = l.side === side ? b.state.door : 0;
          this.v.set(l.x + l.slide * 0.7 * open, 0, l.side * (TRAIN.width / 2 + 0.03 + 0.04 * Math.min(1, open * 4)));
          this.q.setFromAxisAngle(UP, l.side > 0 ? 0 : Math.PI);
          mesh.setMatrixAt(doors[kind]++, this.m.multiplyMatrices(c, this.local.compose(this.v, this.q, this.one)));
        }
      });
      // From inside the cab the beam would only be a haze over the view.
      if (near && !env.indoors && b.cab.distanceToSquared(eye) > 4) this.beams.setMatrixAt(beams++, b.cars[0]);
    }
    for (const k of [0, 1]) {
      flush(this.solid[k], solid[k]);
      flush(this.rough[k], rough[k]);
      for (let i = 0; i < 4; i++) flush(this.fine[k * 4 + i], solid[k]);
      flush(this.leaves[k].mesh, doors[k]);
    }
    this.fine[7].count = 0; // middle coaches have no windscreen
    flush(this.lamps, lamps);
    flush(this.beams, beams);
    flush(this.ghost, ghosts);
    (this.beams.material as MeshBasicMaterial).opacity = Math.max(env.night, env.underground ? 1 : 0, env.rain * 0.3) * 0.16;
    this.saloon.color.set("#fff4df").multiplyScalar(0.9 + env.night * 1.8);
    this.bodyMat.emissive.set("#ffffff");
    this.bodyMat.emissiveIntensity = env.underground ? 0.12 : env.night * 0.05;
    dotPos.needsUpdate = dotCol.needsUpdate = true;
    this.dots.geometry.setDrawRange(0, dots);
    this.dots.material.opacity = Math.min(1, Math.max(0, (env.range - 900) / 900));
    this.dots.visible = this.dots.material.opacity > 0;
  }

  /** Sit each coach on the track by its two bogies, then lean it with the suspension. */
  private pose(b: Body, dt: number) {
    const { state: s } = b;
    const { alignment, profile } = s.line;
    // Heading for the siding the train still leads with the same cab.
    const dir = s.dir;
    const yaw = alignment.heading(s.d);
    let bend = Number.isFinite(b.yawWas) ? alignment.heading(s.d + 20) - alignment.heading(s.d - 20) : 0;
    b.yawWas = yaw;
    if (bend > Math.PI) bend -= 2 * Math.PI;
    if (bend < -Math.PI) bend += 2 * Math.PI;
    const roll = b.roll.step(dir * (bend / 40) * s.v * s.v * 1.6, dt);
    const pitch = b.pitch.step(s.a * 0.55, dt);
    for (let i = 0; i < CARS; i++) {
      const centre = s.d + dir * ((CARS - 1) / 2 - i) * TRAIN.pitch;
      const [df, dr] = [centre + dir * BOGIE_OFFSET, centre - dir * BOGIE_OFFSET];
      alignment.offsetPoint(df, lateral(s, df), this.front);
      alignment.offsetPoint(dr, lateral(s, dr), this.rear);
      const [hf, hr] = [profile.railAt(df), profile.railAt(dr)];
      const flip = i === CARS - 1 ? -1 : 1;
      const heading = Math.atan2(-(this.front.z - this.rear.z), this.front.x - this.rear.x) + (flip < 0 ? Math.PI : 0);
      this.v.set((this.front.x + this.rear.x) / 2, (hf + hr) / 2, (this.front.z + this.rear.z) / 2);
      this.q.setFromAxisAngle(UP, heading);
      this.q.multiply(this.tilt.setFromAxisAngle(Z, flip * (Math.atan2(hf - hr, 2 * BOGIE_OFFSET) + pitch)));
      this.q.multiply(this.tilt.setFromAxisAngle(X, flip * roll));
      b.cars[i].compose(this.v, this.q, this.one);
      if (i === 0) {
        b.cab.set(NOSE_TIP + 0.25, 2.5, 0).applyMatrix4(b.cars[0]);
        b.cabTurn.copy(this.q);
      }
    }
    alignment.offsetPoint(s.d, lateral(s, s.d), this.front);
    b.rail = profile.railAt(s.d);
    b.centre.set(this.front.x, b.rail, this.front.z);
  }
}

const Z = new Vector3(0, 0, 1);
const X = new Vector3(1, 0, 0);
const HEAD = new Color("#fffbea").multiplyScalar(3);
const TAIL = new Color("#ff2b2b").multiplyScalar(1.6);

/** Trains keep left; heading into the siding they cross to the other track. */
function lateral(s: TrainState, d: number): number {
  const keep = (dir: Direction) => (-dir * TRACK_CENTRES) / 2;
  if (!s.crossing && s.phase !== "turning") return keep(s.dir);
  const end = s.last;
  const out = end.index === 0 ? -1 : 1;
  const past = (d - end.d) * out;
  const u = Math.max(0, Math.min(1, (past - CROSSOVER[0]) / (CROSSOVER[1] - CROSSOVER[0])));
  // Coming back it is already on the departure track.
  const from = s.crossing ? keep(out) : keep(-out as Direction);
  return from + (keep(-out as Direction) - from) * u * u * (3 - 2 * u);
}

function flush(mesh: InstancedMesh, count: number) {
  mesh.count = count;
  if (!count) return;
  mesh.instanceMatrix.clearUpdateRanges();
  mesh.instanceMatrix.addUpdateRange(0, count * 16);
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/** Twelve thin bars along a coach's edges. */
function outline(): BufferGeometry {
  const [L, H, W, t] = [TRAIN.carLength, 3.4, TRAIN.width, 0.28];
  const parts: BufferGeometry[] = [];
  for (const a of [-1, 1])
    for (const b of [-1, 1]) {
      parts.push(new BoxGeometry(L, t, t).translate(0, 2.1 + (a * H) / 2, (b * W) / 2));
      parts.push(new BoxGeometry(t, H, t).translate((a * L) / 2, 2.1, (b * W) / 2));
      parts.push(new BoxGeometry(t, t, W).translate((a * L) / 2, 2.1 + (b * H) / 2, 0));
    }
  return mergeGeometries(parts)!;
}

export function disc() {
  const t = makeRadialTexture();
  const c = t.image as HTMLCanvasElement;
  const ctx = c.getContext("2d")!;
  const r = c.width / 2;
  ctx.clearRect(0, 0, c.width, c.height);
  for (const [f, size] of [["#ffffff", 0.95], ["#c8c8c8", 0.72]] as const) {
    ctx.fillStyle = f;
    ctx.beginPath();
    ctx.arc(r, r, r * size, 0, Math.PI * 2);
    ctx.fill();
  }
  t.needsUpdate = true;
  return t;
}
