import {
  BoxGeometry, BufferAttribute, CanvasTexture, CapsuleGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide, Fog, HemisphereLight, InstancedMesh, MathUtils, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Quaternion, RepeatWrapping, Scene, SphereGeometry, SRGBColorSpace, Vector3, type BufferGeometry, type Material, type Object3D, type WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { bendInto, subdivideAlongX } from "../vendor/cm3d/three/stationModel.ts";
import { ensureFontsLoaded, makeStationSignTexture } from "../vendor/cm3d/three/textures.ts";
import type { Station } from "../sim/network.ts";
import { Crowd, ESCALATOR, type Person } from "../sim/crowd.ts";
import { DOORS, HALL } from "../sim/hallPlan.ts";
import type { TrainState } from "../sim/timetable.ts";
import { height, width } from "../ui/page.ts";

const { floor: P, edge: EDGE, wall: WALL, ceiling: TOP, half: L, end: END } = HALL;
const SIDES = [-1, 1] as const;
const UP = new Vector3(0, 1, 0);
const DOOR = 1.7;

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) =>
  new BoxGeometry(x1 - x0, y1 - y0, Math.abs(z1 - z0)).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).toNonIndexed();

/** Lay a texture over the surfaces by their size, `m` metres to a repeat. */
function tiled(g: BufferGeometry, m: number): BufferGeometry {
  const [p, n, uv] = [g.getAttribute("position"), g.getAttribute("normal"), g.getAttribute("uv") as BufferAttribute];
  for (let i = 0; i < p.count; i++) {
    const [nx, ny] = [Math.abs(n.getX(i)), Math.abs(n.getY(i))];
    uv.setXY(i, (nx > 0.5 ? p.getZ(i) : p.getX(i)) / m, (ny > 0.5 ? p.getZ(i) : p.getY(i)) / m);
  }
  return g;
}

/** Tiles with thin joints and a little variation, or speckled stone slabs. */
function tileTexture(cells: number, base: string, joint: string, speckle: number): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const ctx = c.getContext("2d")!;
  const w = 512 / cells;
  ctx.fillStyle = joint;
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < cells * cells; i++) {
    const [x, y] = [(i % cells) * w, Math.floor(i / cells) * w];
    ctx.fillStyle = base;
    ctx.fillRect(x + 1, y + 1, w - 2, w - 2);
    ctx.fillStyle = `rgba(20,30,45,${MathUtils.seededRandom(i + 1) * 0.07})`;
    ctx.fillRect(x + 1, y + 1, w - 2, w - 2);
  }
  for (let i = 0; i < speckle; i++) {
    ctx.fillStyle = MathUtils.seededRandom(i + 900) > 0.5 ? "rgba(255,255,255,.2)" : "rgba(20,25,35,.2)";
    ctx.fillRect(MathUtils.seededRandom(i + 7000) * 512, MathUtils.seededRandom(i + 21000) * 512, 2, 2);
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const SHIRTS = ["#c8553d", "#2f6f8f", "#e0a63a", "#4f7d4a", "#7a5296", "#e8e4da", "#3c4a63", "#c9788f", "#5aa39b", "#a33f4f"];
const TROUSERS = ["#2b3040", "#4a4f5c", "#6b5a48", "#1f2530", "#7c8496"];
const SKIN = ["#8d5a3b", "#7a4a30", "#a87150", "#c08a64"];
const MAX_PEOPLE = 170;

/**
 * An underground platform hall seen from inside. The trains are the live ones, borrowed from the city while the hall is open.
 * An original design; real stations differ in layout and finish.
 */
export class Hall {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(52, 1, 0.2, 900);
  private readonly controls: OrbitControls;
  private readonly shapes: { straight: BufferGeometry; mesh: Mesh }[] = [];
  private readonly name = new MeshBasicMaterial();
  private named: Promise<void> = Promise.resolve();
  private readonly sun = new DirectionalLight("#fff6e6", 1.5);
  private readonly mats;
  readonly crowd = new Crowd();
  private readonly body: Record<"top" | "skirt" | "left" | "right" | "skin" | "hair", InstancedMesh>;
  private readonly leafGlass: InstancedMesh;
  private readonly leafFrame: InstancedMesh;
  private readonly signs = SIDES.map(() => {
    const c = document.createElement("canvas");
    c.width = 1024;
    c.height = 176;
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 8;
    return { ctx: c.getContext("2d")!, map: t, said: "" };
  });
  private station: Station | null = null;
  private readonly inverse = new Matrix4();
  private readonly frame = new Matrix4();
  private flight: { eye: Vector3; target: Vector3 } | null = null;
  private readonly v = new Vector3();
  private readonly q = new Quaternion();
  private readonly m = new Matrix4();
  private readonly one = new Vector3(1, 1, 1);
  private readonly spot = { x: 0, z: 0 };

  constructor(dom: HTMLElement, renderer: WebGLRenderer) {
    const pmrem = new PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    this.scene.environmentIntensity = 0.42;
    pmrem.dispose();
    this.scene.background = new Color("#0b0e13");
    this.scene.fog = new Fog("#0b0e13", 70, 260);
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -62, right: 62, top: 62, bottom: -62, near: 1, far: 60 });
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(new HemisphereLight("#ffffff", "#8c8a86", 1.15), this.sun, this.sun.target);
    this.mats = {
      floor: new MeshStandardMaterial({ map: tileTexture(4, "#a9a9a6", "#7f7f7c", 9000), roughness: 0.22, metalness: 0.05 }),
      wall: new MeshStandardMaterial({ map: tileTexture(8, "#efece2", "#c4c0b4", 0), roughness: 0.25 }),
      colour: new MeshStandardMaterial({ map: tileTexture(8, "#ffffff", "#c9c9c9", 0), roughness: 0.25 }),
      dark: new MeshStandardMaterial({ color: "#262b32", roughness: 0.55, metalness: 0.2 }),
      concrete: new MeshStandardMaterial({ color: "#6e6d69", roughness: 0.95 }),
      ceiling: new MeshStandardMaterial({ color: "#eceeee", roughness: 0.8, emissive: "#ffffff", emissiveIntensity: 0.12 }),
      steel: new MeshStandardMaterial({ color: "#c3c9ce", roughness: 0.28, metalness: 0.85 }),
      yellow: new MeshStandardMaterial({ color: "#eab308", roughness: 0.6 }),
      wood: new MeshStandardMaterial({ color: "#a06b3c", roughness: 0.6 }),
      light: new MeshBasicMaterial({ color: new Color("#fff8ea").multiplyScalar(1.5) }),
      strip: new MeshBasicMaterial(),
      glass: new MeshStandardMaterial({ color: "#b9d3dc", roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.16, depthWrite: false, side: DoubleSide }),
    };
    const many = (g: BufferGeometry, m: Material, n: number, shadow = true) => {
      const i = new InstancedMesh(g, m, n);
      i.frustumCulled = false;
      i.castShadow = shadow;
      i.count = 0;
      this.scene.add(i);
      return i;
    };
    const cloth = () => new MeshStandardMaterial({ roughness: 0.85 });
    const arm = (s: number) => new CapsuleGeometry(0.05, 0.46, 3, 8).rotateX(s * -0.1).translate(0.02, 1.13, s * 0.245);
    const leg = () => new CapsuleGeometry(0.078, 0.66, 3, 8).translate(0, -0.36, 0);
    this.body = {
      top: many(mergeGeometries([new CapsuleGeometry(0.17, 0.36, 4, 12).scale(0.72, 1, 1.05).translate(0, 1.13, 0), arm(-1), arm(1)])!, cloth(), MAX_PEOPLE),
      skirt: many(new CylinderGeometry(0.13, 0.25, 0.92, 14, 1).scale(0.85, 1, 1).translate(0, 0.5, 0), cloth(), MAX_PEOPLE),
      left: many(leg(), cloth(), MAX_PEOPLE),
      right: many(leg(), cloth(), MAX_PEOPLE),
      skin: many(mergeGeometries([new SphereGeometry(0.112, 14, 12).scale(0.95, 1.15, 0.9).translate(0.01, 1.61, 0), new CylinderGeometry(0.05, 0.055, 0.14, 8).translate(0, 1.47, 0), ...SIDES.map((s) => new SphereGeometry(0.05, 8, 6).translate(0.02, 0.84, s * 0.275))])!, new MeshStandardMaterial({ roughness: 0.7 }), MAX_PEOPLE),
      hair: many(new SphereGeometry(0.122, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).rotateZ(0.35).scale(1, 1.12, 0.95).translate(-0.012, 1.625, 0), new MeshStandardMaterial({ color: "#17130f", roughness: 0.8 }), MAX_PEOPLE),
    };
    const [w, h] = [DOOR / 2, 2.2];
    this.leafGlass = many(new BoxGeometry(w - 0.1, h - 0.1, 0.02).translate(0, h / 2, 0), this.mats.glass, DOORS.length * 4, false);
    this.leafFrame = many(mergeGeometries([box(-w / 2, -w / 2 + 0.05, 0, h, -0.02, 0.02), box(w / 2 - 0.05, w / 2, 0, h, -0.02, 0.02), box(-w / 2, w / 2, 0, 0.12, -0.02, 0.02), box(-w / 2, w / 2, h - 0.06, h, -0.02, 0.02)])!, this.mats.steel, DOORS.length * 4, false);
    const c = new OrbitControls(this.camera, dom);
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.minDistance = 3;
    c.maxDistance = 60;
    c.minPolarAngle = 0.6;
    c.maxPolarAngle = 1.62;
    c.enabled = false;
    c.addEventListener("start", () => (this.flight = null));
    this.controls = c;
    this.build();
  }

  /** Build the hall for a station if it isn't up already, and stand on the platform for trains in this direction. */
  open(s: Station, dir: 1 | -1, borrowed: Object3D[], time: number, trains: TrainState[]): void {
    this.scene.add(...borrowed);
    this.controls.enabled = true;
    const fresh = this.station !== s;
    if (fresh) {
      this.station = s;
      const turn = s.line.alignment.heading(s.d);
      this.frame.makeRotationY(turn).setPosition(s.x, s.rail, s.z);
      this.inverse.copy(this.frame).invert();
      this.bend(s);
      this.crowd.reset(s, time, trains);
    }
    // Trains going up the line keep left, and people stand on that side.
    const z = -dir;
    // Looking towards the tunnel they come out of.
    const flight = { eye: new Vector3(dir * 25, 3.7, z * 7), target: new Vector3(-dir * 6, 1.9, z * 3.7) };
    for (const p of Object.values(flight)) p.applyMatrix4(this.frame);
    if (fresh) {
      this.camera.position.copy(flight.eye);
      this.controls.target.copy(flight.target);
      this.flight = null;
    } else this.flight = flight;
  }

  /** Get everything ready while the app loads, so the first visit doesn't stop the picture. */
  async warm(s: Station, time: number, trains: TrainState[], borrowed: Object3D[], draw: (scene: Scene, camera: PerspectiveCamera) => void): Promise<void> {
    const home = borrowed.map((o) => o.parent!);
    this.open(s, 1, borrowed, time, trains);
    this.update(0, 0, trains);
    await this.named;
    draw(this.scene, this.camera);
    this.close();
    borrowed.forEach((o, i) => home[i].add(o));
  }

  close(): void {
    this.controls.enabled = false;
  }

  /** Keep the middle of the picture in the middle of the part the panels leave free. */
  aim(room: { x: number; y: number; w: number; h: number }): void {
    const [W, H] = [width(), height()];
    this.camera.aspect = W / H;
    this.camera.fov = MathUtils.clamp(52 * Math.sqrt(1.35 / Math.max(0.45, room.w / room.h)) * Math.min(1.6, H / room.h) ** 0.6, 46, 84);
    this.camera.setViewOffset(W, H, W / 2 - room.x - room.w / 2, H / 2 - room.y - room.h / 2, W, H);
  }

  shadows(on: boolean): void {
    this.sun.castShadow = on;
  }

  update(dt: number, simDt: number, trains: TrainState[]): void {
    const s = this.station!;
    if (this.flight) {
      const k = 1 - Math.exp(-dt * 4.5);
      this.camera.position.lerp(this.flight.eye, k);
      this.controls.target.lerp(this.flight.target, k);
      if (this.camera.position.distanceTo(this.flight.eye) < 0.05) this.flight = null;
    }
    // Look around freely, but stay in the hall.
    this.keep(this.controls.target, 44, 1.2, 4, 11);
    this.controls.update(dt);
    this.keep(this.camera.position, 50, P + 0.9, TOP - 0.5, WALL - 0.7);
    this.camera.lookAt(this.controls.target);
    this.camera.updateMatrixWorld();

    const here = SIDES.map((z) => trains.find((t) => t.line === s.line && t.running && t.phase !== "moving" && t.dir === -z && Math.abs(t.d - s.d) < 1));
    const open = here.map((t) => t?.door ?? 0);
    this.crowd.update(simDt, open);
    this.people(this.crowd.people);
    let n = 0;
    SIDES.forEach((z, i) => {
      for (const x of DOORS)
        for (const way of SIDES) {
          this.place(x + way * (DOOR / 4 + (DOOR / 2 - 0.08) * open[i]), P, z * (EDGE + 0.1 + (open[i] > 0 ? 0.05 : 0)), 0);
          this.leafGlass.setMatrixAt(n, this.m);
          this.leafFrame.setMatrixAt(n++, this.m);
        }
    });
    for (const l of [this.leafGlass, this.leafFrame]) {
      l.count = n;
      l.instanceMatrix.needsUpdate = true;
    }
  }

  /** What the boards over each platform say, up-line platform (z < 0) first. */
  boards(lines: { to: string; platform: number | null; times: string }[]): void {
    this.signs.forEach((sign, i) => {
      // Side z = -1 serves trains going up the line, direction 1.
      const { to, platform, times } = lines[i];
      const said = JSON.stringify(lines[i]) + this.station!.id;
      if (said === sign.said) return;
      sign.said = said;
      const { ctx } = sign;
      ctx.fillStyle = "#10161f";
      ctx.fillRect(0, 0, 1024, 176);
      ctx.fillStyle = this.station!.line.colour;
      ctx.fillRect(0, 0, 1024, 14);
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#ffffff";
      let x = 34;
      if (platform) {
        ctx.fillStyle = this.station!.line.colour;
        ctx.beginPath();
        ctx.roundRect(26, 40, 108, 108, 16);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 84px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(String(platform), 80, 98);
        x = 162;
      }
      ctx.textAlign = "left";
      ctx.font = '600 62px system-ui, "Noto Sans Tamil", sans-serif';
      ctx.fillText(to, x, 70, 1024 - x - 24);
      ctx.fillStyle = "#ffd257";
      ctx.font = '600 44px system-ui, "Noto Sans Tamil", sans-serif';
      ctx.fillText(times, x, 134, 1024 - x - 24);
      sign.map.needsUpdate = true;
    });
  }

  private keep(p: Vector3, x: number, y0: number, y1: number, z: number) {
    p.applyMatrix4(this.inverse);
    p.set(MathUtils.clamp(p.x, -x, x), MathUtils.clamp(p.y, y0, y1), MathUtils.clamp(p.z, -z, z)).applyMatrix4(this.frame);
  }

  /** Matrix for something at hall position x, y, z, facing `turn`, along the curve of the track. */
  private place(x: number, y: number, z: number, turn: number): Matrix4 {
    const { alignment } = this.station!.line;
    const d = this.station!.d + x;
    alignment.offsetPoint(d, z, this.spot);
    return this.m.compose(this.v.set(this.spot.x, this.station!.rail + y, this.spot.z), this.q.setFromAxisAngle(UP, alignment.heading(d) + turn), this.one);
  }

  private people(list: Person[]) {
    const c = new Color();
    const legs = new Matrix4();
    const swing = new Matrix4();
    let n = 0;
    for (const p of list) {
      if (n >= MAX_PEOPLE || p.hidden) continue;
      const bob = p.moving ? Math.abs(Math.sin(p.step)) * 0.025 : 0;
      const m = this.place(p.x, p.y + bob, p.z, p.turn).scale(this.v.setScalar(p.tall));
      const { top, skirt, left, right, skin, hair } = this.body;
      for (const b of [top, skin, hair]) b.setMatrixAt(n, m);
      const dress = p.look % 5 < 2;
      skirt.setMatrixAt(n, dress ? m : swing.makeScale(0, 0, 0));
      // A long skirt or saree hides the legs.
      const stride = p.moving ? Math.sin(p.step) * 0.5 : 0;
      for (const [b, way] of [[left, -1], [right, 1]] as const) b.setMatrixAt(n, dress ? swing.makeScale(0, 0, 0) : legs.multiplyMatrices(m, swing.makeRotationZ(-way * stride).setPosition(0, 0.84, way * 0.09)));
      top.setColorAt(n, c.set(SHIRTS[p.look % SHIRTS.length]));
      skirt.setColorAt(n, c);
      for (const b of [left, right]) b.setColorAt(n, c.set(TROUSERS[p.look % TROUSERS.length]));
      skin.setColorAt(n, c.set(SKIN[(p.look >> 2) % SKIN.length]));
      n++;
    }
    for (const b of Object.values(this.body)) {
      b.count = n;
      b.instanceMatrix.needsUpdate = true;
      if (b.instanceColor) b.instanceColor.needsUpdate = true;
    }
  }

  /** The hall, built straight once; `bend` lays it along each station's track. */
  private build() {
    const add = (parts: BufferGeometry[], mat: Material, { cast = false, order = 0 } = {}) => {
      const straight = subdivideAlongX(mergeGeometries(parts)!, 3);
      const mesh = new Mesh(straight.clone(), mat);
      mesh.castShadow = cast;
      mesh.receiveShadow = !(mat instanceof MeshBasicMaterial);
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      this.shapes.push({ straight, mesh });
      this.scene.add(mesh);
    };
    const m = this.mats;
    const both = (f: (z: 1 | -1) => BufferGeometry[]) => SIDES.flatMap(f);

    const LONG = L + 6;
    add(both((z) => [tiled(box(-LONG, LONG, P - 0.2, P, z * EDGE, z * WALL), 2.4)]), m.floor);
    add([box(-END, END, -1.4, -0.42, -WALL, WALL), ...both((z) => [box(-LONG, LONG, -0.42, P - 0.2, z * EDGE, z * (EDGE + 0.3)), ...SIDES.map((e) => box(e * LONG - 0.1, e * LONG + 0.1, -0.42, P, z * EDGE, z * WALL))])], m.concrete);
    add(both((z) => [box(-L, L, P, P + 0.012, z * (EDGE + 0.3), z * (EDGE + 0.75))]), m.yellow);
    add([
      ...both((z) => [tiled(box(-END, END, -1.4, TOP, z * WALL, z * (WALL + 0.4)), 2), ...SIDES.map((e) => tiled(box(e * END - 0.2, e * END + 0.2, -1.4, TOP, z * 5.4, z * WALL), 2))]),
      ...SIDES.map((e) => tiled(box(e * END - 0.2, e * END + 0.2, 6, TOP, -5.4, 5.4), 2)),
    ], m.wall);
    add(both((z) => [tiled(box(-END, END, P, P + 1.15, z * (WALL - 0.04), z * WALL), 2), tiled(box(-END, END, P + 3.55, P + 3.85, z * (WALL - 0.04), z * WALL), 2)]), m.colour);
    // The ceiling is open over the escalators.
    const { x: ex, z: ez, half: eh } = ESCALATOR;
    const hole = ex + 3;
    add([
      box(-END, END, TOP, TOP + 0.3, -(ez - eh), ez - eh),
      ...both((z) => [box(-hole, hole, TOP, TOP + 0.3, z * (ez - eh), z * (ez + eh)), box(-END, END, TOP, TOP + 0.3, z * (ez + eh), z * (WALL + 0.4)),
        ...SIDES.flatMap((e) => [box(Math.min(e * hole, e * END), Math.max(e * hole, e * END), TOP + 3, TOP + 3.2, z * (ez - eh), z * (ez + eh)), ...[ez - eh, ez + eh].map((k) => box(Math.min(e * hole, e * END), Math.max(e * hole, e * END), TOP, TOP + 3, z * k - 0.05, z * k + 0.05))])]),
    ], m.ceiling);
    // Dark slats between rows of lamps.
    const slats: BufferGeometry[] = [];
    for (let x = -END + 2; x < END; x += 2.4) slats.push(box(x - 0.07, x + 0.07, TOP - 0.22, TOP, -(ez - eh) + 0.1, ez - eh - 0.1));
    slats.push(...both((z) => [box(-L, L, P + 2.3, P + 2.85, z * (EDGE - 0.02), z * (EDGE + 0.28)), box(-END, END, P, P + 0.14, z * (WALL - 0.07), z * WALL)]));
    add(slats, m.dark);
    add(both((z) => [box(-L, L, TOP - 0.12, TOP - 0.04, z * 5.3 - 0.14, z * 5.3 + 0.14), box(-L, L, TOP - 0.12, TOP - 0.04, z * 8 - 0.14, z * 8 + 0.14), ...SIDES.map((e) => box(e * (hole + 6) - 2, e * (hole + 6) + 2, TOP + 2.9, TOP + 2.98, z * ez - 0.6, z * ez + 0.6))]), m.light);
    add(both((z) => [box(-L, L, P + 2.4, P + 2.48, z * (EDGE + 0.28), z * (EDGE + 0.3)), box(-L, L, P + 0.004, P + 0.016, z * (EDGE + 0.8), z * (EDGE + 0.86))]), m.strip);

    // Glass wall along the edge, with a sliding door opposite every train door.
    const gaps = [-L, ...DOORS.flatMap((x) => [x - DOOR / 2, x + DOOR / 2]), L];
    const panes: BufferGeometry[] = [];
    const posts: BufferGeometry[] = [];
    for (const z of SIDES)
      for (let i = 0; i < gaps.length; i += 2) {
        const [a, b] = [gaps[i], gaps[i + 1]];
        if (b - a < 0.2) continue;
        panes.push(box(a, b, P + 0.1, P + 2.3, z * (EDGE + 0.03), z * (EDGE + 0.05)));
        posts.push(box(a, b, P, P + 0.1, z * EDGE, z * (EDGE + 0.1)), ...[a, b].map((x) => box(x - 0.05, x + 0.05, P, P + 2.3, z * (EDGE - 0.01), z * (EDGE + 0.1))));
      }
    add(panes, m.glass, { order: 4 });

    const wood: BufferGeometry[] = [];
    const rings: BufferGeometry[] = [];
    const black: BufferGeometry[] = [];
    const sides: BufferGeometry[] = [];
    for (const z of SIDES) {
      for (let x = -36, i = 0; x <= 36.1; x += 9, i++) {
        const cyl = (r: number, y0: number, y1: number) => new CylinderGeometry(r, r, y1 - y0, 24).translate(x, (y0 + y1) / 2, z * 8).toNonIndexed();
        posts.push(cyl(0.36, P, TOP));
        rings.push(cyl(0.375, P + 1.9, P + 2.5));
        black.push(cyl(0.4, P, P + 0.2));
        if (i % 2 === 0 && x < 36) {
          // Bench between two columns.
          const bx = x + 4.5;
          for (const k of [-0.18, 0, 0.18]) wood.push(box(bx - 1.4, bx + 1.4, P + 0.43, P + 0.47, z * 8 + k - 0.075, z * 8 + k + 0.075));
          for (const k of [-1.1, 1.1]) posts.push(box(bx + k - 0.04, bx + k + 0.04, P, P + 0.43, z * 8 - 0.22, z * 8 + 0.22));
        }
      }
      // Escalators up to the ticket hall at both ends, one each way.
      for (const e of SIDES)
        for (const lane of SIDES) {
          const zc = z * ez + lane * 0.72;
          const { run, rise } = ESCALATOR;
          const steps = Math.round(rise / 0.2);
          for (let i = 0; i < steps; i++) {
            const x = e * (ex + (run * i) / steps);
            const [xa, xb] = [Math.min(x, x + (e * run) / steps), Math.max(x, x + (e * run) / steps)];
            black.push(box(xa, xb, P + (rise * i) / steps - 0.35, P + (rise * (i + 1)) / steps, zc - 0.48, zc + 0.48));
            posts.push(box(e > 0 ? xa : xb - 0.05, e > 0 ? xa + 0.05 : xb, P + (rise * (i + 1)) / steps - 0.02, P + (rise * (i + 1)) / steps + 0.006, zc - 0.48, zc + 0.48));
          }
          const [len, tilt] = [Math.hypot(run, rise), Math.atan2(rise, run)];
          for (const k of [-0.58, 0.58]) {
            const bar = (h: number, t: number, up: number) => new BoxGeometry(len + 0.6, h, t).rotateZ(e * tilt).translate(e * (ex + run / 2), P + rise / 2 + up, zc + k).toNonIndexed();
            sides.push(bar(0.75, 0.03, 0.55));
            black.push(bar(0.08, 0.1, 0.98));
            posts.push(bar(0.42, 0.12, 0));
          }
        }
    }
    add(posts, m.steel, { cast: true });
    add(rings, m.colour);
    add(black, m.dark, { cast: true });
    add(wood, m.wood, { cast: true });
    add(sides, m.glass, { order: 4 });

    // Boards hanging over the platforms, readable from both ends.
    SIDES.forEach((z, i) => {
      const planes: BufferGeometry[] = [];
      const cases: BufferGeometry[] = [];
      for (const x of [-14, 13]) {
        for (const e of SIDES) planes.push(new PlaneGeometry(4.4, 0.756).rotateY((e * Math.PI) / 2).translate(x + e * 0.09, P + 3.35, z * 6.6).toNonIndexed());
        cases.push(box(x - 0.08, x + 0.08, P + 2.94, P + 3.76, z * 6.6 - 2.24, z * 6.6 + 2.24), ...[-1.8, 1.8].map((k) => box(x - 0.03, x + 0.03, P + 3.76, TOP, z * 6.6 + k - 0.03, z * 6.6 + k + 0.03)));
      }
      add(planes, new MeshBasicMaterial({ map: this.signs[i].map }));
      add(cases, m.dark);
    });
    // Station name in English and Tamil along both walls.
    add(SIDES.flatMap((z) => [-31, -11, 9, 29].map((x) => new PlaneGeometry(5.6, 1.4).rotateY(z > 0 ? Math.PI : 0).translate(x, P + 2.35, z * (WALL - 0.06)).toNonIndexed())), this.name);
  }

  private bend(s: Station) {
    const { alignment } = s.line;
    const frame = (x: number) => {
      const p = alignment.point(s.d + x);
      const t = alignment.tangent(s.d + x);
      return { px: p.x, pz: p.z, tx: t.x, tz: t.z };
    };
    for (const { straight, mesh } of this.shapes) bendInto(mesh.geometry, straight, frame, s.rail);
    this.mats.colour.color.set(s.line.colour);
    this.mats.strip.color.set(s.line.colour).multiplyScalar(1.3);
    this.named = this.write(s);
    this.sun.position.set(4, 26, 3).applyMatrix4(this.frame);
    this.sun.target.position.set(0, 0, 0).applyMatrix4(this.frame);
  }

  private async write(s: Station) {
    this.name.visible = false;
    await ensureFontsLoaded();
    if (this.station !== s) return;
    this.name.map?.dispose();
    this.name.map = makeStationSignTexture(s.name, s.nameTa, s.line.colour, true);
    this.name.needsUpdate = this.name.visible = true;
  }
}
