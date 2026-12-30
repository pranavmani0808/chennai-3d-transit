import { BoxGeometry, BufferAttribute, Color, DynamicDrawUsage, Euler, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Car, Kind } from "../sim/flow.ts";
import { PALETTE, vehicleGeometry } from "../vendor/cm3d/three/vehicleModel.ts";

/** The parts of a vehicle in one shape. White parts take the colour of each one. */
function painted(parts: [g: BufferGeometry, colour: string][]): BufferGeometry {
  return mergeGeometries(parts.map(([g, colour]) => {
    const flat = g.index ? g.toNonIndexed() : g.clone();
    for (const name of Object.keys(flat.attributes)) if (name !== "position" && name !== "normal") flat.deleteAttribute(name);
    const c = new Color(colour);
    flat.setAttribute("color", new BufferAttribute(new Float32Array(flat.getAttribute("position").count * 3).map((_, i) => [c.r, c.g, c.b][i % 3]), 3));
    return flat;
  }))!;
}

const box = (l: number, h: number, w: number, x: number, y: number, z = 0) => new BoxGeometry(l, h, w).translate(x, y, z);

function shape(kind: Kind): BufferGeometry {
  if (kind !== "lorry") {
    const g = vehicleGeometry(kind);
    return painted([[g.body, "#ffffff"], [g.dark, "#14171b"]]);
  }
  const wheels = [-2.9, -1.9, 2.6].flatMap((x) => [-0.95, 0.95].map((z): [BufferGeometry, string] => [box(0.9, 0.9, 0.3, x, 0.45, z), "#14171b"]));
  return painted([[box(5.6, 1.9, 2.3, -1.1, 1.95), "#ffffff"], [box(1.7, 2.1, 2.2, 2.95, 1.65), "#e8a22a"], [box(0.06, 0.8, 1.9, 3.82, 2.1), "#1d2832"], [box(7.6, 0.3, 1.1, -0.1, 0.8), "#23272c"], ...wheels]);
}

const COLOURS: Record<Kind, Color[]> = {
  car: PALETTE.car.map((c) => new Color(c)), auto: PALETTE.auto.map((c) => new Color(c)), bike: PALETTE.bike.map((c) => new Color(c)),
  lorry: ["#7a3b22", "#2f5d8a", "#b5542b", "#5c6b3a"].map((c) => new Color(c)),
};

const [M, Q, V, ONE, E] = [new Matrix4(), new Quaternion(), new Vector3(), new Vector3(1, 1, 1), new Euler()];

/** Draws the traffic. */
export class Cars {
  readonly group = new Group();
  private readonly meshes: Record<Kind, InstancedMesh>;

  constructor(most: number) {
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.2 });
    const make = (kind: Kind) => {
      const m = new InstancedMesh(shape(kind), material, most);
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      m.setColorAt(0, COLOURS[kind][0]);
      this.group.add(m);
      return m;
    };
    this.meshes = { car: make("car"), auto: make("auto"), bike: make("bike"), lorry: make("lorry") };
  }

  update(cars: Car[]): void {
    for (const m of Object.values(this.meshes)) m.count = 0;
    for (const c of cars) {
      const m = this.meshes[c.kind];
      m.setMatrixAt(m.count, M.compose(V.set(c.x, c.y + 0.04, c.z), Q.setFromEuler(E.set(0, c.yaw, c.pitch, "YZX")), ONE));
      m.setColorAt(m.count++, COLOURS[c.kind][Math.floor(c.tint * COLOURS[c.kind].length)]);
    }
    for (const m of Object.values(this.meshes)) m.instanceMatrix.needsUpdate = m.instanceColor!.needsUpdate = true;
  }
}
