import { BoxGeometry, BufferAttribute, CanvasTexture, Color, CylinderGeometry, DynamicDrawUsage, Euler, ExtrudeGeometry, Group, InstancedMesh, type Material, Matrix4, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, Shape, SphereGeometry, Vector2, Vector3, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Car, Kind } from "../sim/flow.ts";
import { PALETTE } from "../vendor/cm3d/three/vehicleModel.ts";

/** The parts of a vehicle in one shape. White parts take the colour of each one. */
export function painted(parts: [g: BufferGeometry, colour: string][]): BufferGeometry {
  return mergeGeometries(parts.map(([g, colour]) => {
    const flat = g.index ? g.toNonIndexed() : g.clone();
    for (const name of Object.keys(flat.attributes)) if (name !== "position" && name !== "normal") flat.deleteAttribute(name);
    const c = new Color(colour);
    flat.setAttribute("color", new BufferAttribute(new Float32Array(flat.getAttribute("position").count * 3).map((_, i) => [c.r, c.g, c.b][i % 3]), 3));
    return flat;
  }))!;
}

const box = (l: number, h: number, w: number, x: number, y: number, z = 0) => new BoxGeometry(l, h, w).translate(x, y, z);
const [BLACK, GLASS, LAMP, TAIL, STEEL, SKIN] = ["#14171b", "#26333d", "#fff3cf", "#e0201a", "#8d9499", "#8a5a3c"];

/** A side view given a width, with its middle over the ground. */
function cut(side: [x: number, y: number][], wide: number, bevel = 0): BufferGeometry {
  const s = new Shape(side.map(([x, y]) => new Vector2(x, y)));
  return new ExtrudeGeometry(s, { depth: wide - 2 * bevel, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, steps: 1, curveSegments: 1 }).translate(0, 0, bevel - wide / 2);
}

const wheel = (r: number, w: number, x: number, z: number): [BufferGeometry, string][] => [
  [new CylinderGeometry(r, r, w, 12).rotateX(Math.PI / 2).translate(x, r, z), BLACK],
  [new CylinderGeometry(r * 0.55, r * 0.55, w + 0.03, 8).rotateX(Math.PI / 2).translate(x, r, z), STEEL],
];
/** The same on both sides. */
const pair = (make: (z: number) => [BufferGeometry, string][], z: number) => [...make(z), ...make(-z)];

function shape(kind: Kind): BufferGeometry {
  if (kind === "car")
    return painted([
      [cut([[-1.95, 0.35], [1.95, 0.35], [2.0, 0.62], [1.86, 0.86], [0.95, 0.98], [-1.75, 1.02], [-2.0, 0.8]], 1.7, 0.06), "#ffffff"],
      [cut([[1.0, 0.95], [0.3, 1.46], [-1.15, 1.48], [-1.75, 1.0]], 1.44, 0.05), GLASS],
      [cut([[0.28, 1.44], [0.18, 1.52], [-1.05, 1.54], [-1.2, 1.45]], 1.42, 0.04), "#ffffff"],
      [box(0.09, 0.5, 1.5, -0.42, 1.22), "#ffffff"],
      ...pair((z) => [...wheel(0.31, 0.2, 1.25, z), ...wheel(0.31, 0.2, -1.25, z)], 0.77),
      ...pair((z) => [[box(0.08, 0.14, 0.36, 1.97, 0.72, z), LAMP], [box(0.08, 0.16, 0.32, -1.99, 0.82, z), TAIL], [box(0.12, 0.1, 0.16, 0.72, 1.02, z * 1.5), "#ffffff"]], 0.6),
      [box(0.04, 0.12, 0.5, -2.03, 0.55), "#f2f2ee"], [box(0.04, 0.12, 0.5, 2.03, 0.48), "#f2f2ee"],
    ]);
  if (kind === "auto")
    return painted([
      [cut([[-1.3, 0.32], [1.0, 0.32], [1.38, 0.62], [1.2, 1.02], [0.75, 1.05], [0.7, 0.55], [-0.35, 0.55], [-0.4, 1.05], [-1.3, 1.05]], 1.24, 0.05), "#ffffff"],
      [cut([[-1.34, 1.02], [-1.3, 1.62], [-1.0, 1.76], [0.45, 1.76], [0.66, 1.66], [0.6, 1.6], [-0.42, 1.6], [-0.46, 1.02]], 1.3, 0.03), "#1c1d1f"],
      [box(0.04, 0.62, 1.1, 0.88, 1.34).rotateZ(0.12).translate(0.12, -0.1, 0), GLASS],
      [box(0.35, 0.5, 0.42, 0.25, 0.85), "#7a6a4a"], [new SphereGeometry(0.13, 7, 5).translate(0.25, 1.3, 0), SKIN], [box(0.35, 0.35, 1.0, -0.55, 0.75), "#3a2c26"],
      ...pair((z) => wheel(0.22, 0.13, -0.85, z), 0.52), ...wheel(0.22, 0.13, 1.08, 0),
      [new CylinderGeometry(0.09, 0.09, 0.06, 8).rotateZ(Math.PI / 2).translate(1.36, 0.8, 0), LAMP],
      ...pair((z) => [[box(0.05, 0.14, 0.12, -1.36, 0.62, z), TAIL]], 0.5), [box(0.04, 0.12, 0.4, -1.36, 0.45), "#f0b81c"],
    ]);
  if (kind === "bike")
    return painted([
      ...wheel(0.3, 0.1, 0.66, 0), ...wheel(0.3, 0.1, -0.64, 0),
      [cut([[-0.75, 0.62], [-0.2, 0.42], [0.3, 0.4], [0.5, 0.78], [0.12, 0.92], [-0.3, 0.78], [-0.8, 0.8]], 0.24, 0.03), "#30343a"],
      [box(0.05, 0.05, 0.62, 0.44, 1.02), BLACK], [box(0.06, 0.14, 0.16, 0.62, 0.86), LAMP], [box(0.05, 0.08, 0.14, -0.84, 0.76), TAIL],
      // The rider: shirt in a colour of their own, legs, arms and a helmet.
      [box(0.26, 0.56, 0.4, -0.2, 1.14).rotateZ(-0.08), "#ffffff"],
      ...pair((z): [BufferGeometry, string][] => [[box(0.46, 0.15, 0.14, 0.0, 0.84, z), "#2b3345"], [box(0.13, 0.45, 0.13, 0.2, 0.58, z), "#2b3345"], [box(0.5, 0.09, 0.09, 0.16, 1.18, z * 1.35).rotateZ(-0.08), SKIN]], 0.17),
      [new SphereGeometry(0.16, 8, 6).translate(-0.08, 1.6, 0), "#1d2126"],
    ]);
  const wheels = [-2.9, -1.9, 2.6].flatMap((x) => pair((z) => wheel(0.47, 0.3, x, z), 0.95));
  return painted([
    [box(5.6, 1.5, 2.3, -1.1, 1.85), "#ffffff"], ...[-3.6, -2.35, -1.1, 0.15, 1.4].flatMap((x) => pair((z) => [[box(0.1, 1.5, 0.06, x, 1.85, z), "#c9a227"]], 1.17)),
    [cut([[2.1, 0.7], [3.75, 0.7], [3.8, 1.7], [3.55, 2.7], [2.1, 2.75]], 2.2, 0.06), "#e8a22a"], [cut([[3.6, 1.72], [3.86, 1.72], [3.63, 2.5], [3.4, 2.5]], 1.9), GLASS],
    [box(7.2, 0.3, 1.1, -0.1, 0.8), "#23272c"], ...wheels,
    ...pair((z) => [[box(0.06, 0.2, 0.3, 3.82, 0.98, z), LAMP], [box(0.06, 0.2, 0.3, -3.92, 1.0, z), TAIL]], 0.85), [box(0.05, 0.16, 1.2, -3.93, 1.35), "#f0b81c"],
  ]);
}

const COLOURS: Record<Kind, Color[]> = {
  car: ["#f4f4f1", "#f4f4f1", "#c9ccd0", "#8a9096", "#33373d", "#a02323", "#24508a", "#d9cfb8", "#4a6b52"].map((c) => new Color(c)),
  auto: ["#f5c518", "#f2bd14", "#f7cc2e"].map((c) => new Color(c)), bike: PALETTE.bike.map((c) => new Color(c)),
  lorry: ["#7a3b22", "#2f5d8a", "#b5542b", "#5c6b3a"].map((c) => new Color(c)),
};

/** For shapes from `painted`: only their white parts take the colour of each one. */
export function tinted<T extends Material>(m: T): T {
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <color_vertex>", `vColor = vec4(color, 1.0);
      #ifdef USE_INSTANCING_COLOR
        if (min(color.r, min(color.g, color.b)) > 0.99) vColor.rgb = instanceColor.rgb;
      #endif`);
  };
  m.customProgramCacheKey = () => "tinted";
  return m;
}

/** A soft shadow to stand on. */
export function shade(): CanvasTexture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [128, 48];
  const g = canvas.getContext("2d")!;
  // Only the blurred shadow of a box drawn out of sight; Safari has no blur filter.
  [g.shadowColor, g.shadowBlur, g.shadowOffsetX] = ["rgba(20,24,30,0.6)", 12, 500];
  g.fillRect(9 - 500, 9, 110, 30);
  return new CanvasTexture(canvas);
}

const [M, Q, V, S, ONE, E] = [new Matrix4(), new Quaternion(), new Vector3(), new Vector3(), new Vector3(1, 1, 1), new Euler()];

/** Draws the traffic. */
export class Cars {
  readonly group = new Group();
  private readonly meshes: Record<Kind, InstancedMesh>;
  private readonly shade: InstancedMesh;

  constructor(most: number) {
    const material = tinted(new MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.1 }));
    const make = (kind: Kind) => {
      const m = new InstancedMesh(shape(kind), material, most);
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      m.setColorAt(0, COLOURS[kind][0]);
      this.group.add(m);
      return m;
    };
    // A soft shadow, so that each one stands on the road.
    this.shade = new InstancedMesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new MeshBasicMaterial({ map: shade(), transparent: true, depthWrite: false }), most);
    this.shade.instanceMatrix.setUsage(DynamicDrawUsage);
    this.shade.frustumCulled = false;
    this.group.add(this.shade);
    this.meshes = { car: make("car"), auto: make("auto"), bike: make("bike"), lorry: make("lorry") };
  }

  update(cars: Car[]): void {
    for (const m of Object.values(this.meshes)) m.count = 0;
    this.shade.count = cars.length;
    cars.forEach((c, i) => this.shade.setMatrixAt(i, M.compose(V.set(c.x, c.y + 0.07, c.z), Q.setFromEuler(E.set(0, c.yaw, c.pitch, "YZX")), S.set(c.length * 1.25, 1, c.wide * 1.6))));
    this.shade.instanceMatrix.needsUpdate = true;
    for (const c of cars) {
      const m = this.meshes[c.kind];
      m.setMatrixAt(m.count, M.compose(V.set(c.x, c.y + 0.04, c.z), Q.setFromEuler(E.set(0, c.yaw, c.pitch, "YZX")), ONE));
      m.setColorAt(m.count++, COLOURS[c.kind][Math.floor(c.tint * COLOURS[c.kind].length)]);
    }
    for (const m of Object.values(this.meshes)) m.instanceMatrix.needsUpdate = m.instanceColor!.needsUpdate = true;
  }
}
