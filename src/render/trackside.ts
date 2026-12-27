import { BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DynamicDrawUsage, Group, InstancedMesh, LineBasicMaterial, LineSegments, Matrix4, MeshStandardMaterial, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { TRAIN, VIADUCT } from "../vendor/cm3d/three/layout.ts";
import { composeMatrix } from "../vendor/cm3d/utils/geometry.ts";
import type { Line, Network } from "../sim/network.ts";
import type { Env } from "./env.ts";

/** Height of the contact wire above the rail: where the trains' pantographs reach. */
export const CONTACT = TRAIN.roof + 2.06;
/** Height of the wire that carries it, at a mast and under a station roof. */
const CARRIER = { mast: 6.95, roof: 6.8 };
/** Distance between fastenings along a rail (m), and where the first falls on the track bed's texture. */
const SEAT = 0.65;
const SEAT_AT = 0.41;

export const painted = (g: BufferGeometry, colour: string): BufferGeometry => {
  const out = g.index ? g.toNonIndexed() : g;
  const n = out.getAttribute("position").count;
  const c = new Color(colour);
  out.setAttribute("color", new BufferAttribute(new Float32Array(Array.from({ length: n }, () => c.toArray()).flat()), 3));
  return out;
};

/** A straight tube between two points across the track (z, y). */
function tube(z0: number, y0: number, z1: number, y1: number, r: number, colour: string): BufferGeometry {
  const long = Math.hypot(z1 - z0, y1 - y0);
  return painted(new CylinderGeometry(r, r, long, 8).rotateX(Math.atan2(z1 - z0, y1 - y0)).translate(0, (y0 + y1) / 2, (z0 + z1) / 2), colour);
}

/** Ribbed porcelain insulator between two points. */
function insulator(z0: number, y0: number, z1: number, y1: number): BufferGeometry[] {
  const turn = Math.atan2(z1 - z0, y1 - y0);
  return [0, 1, 2, 3, 4].map((i) => {
    const k = (i + 0.5) / 5;
    return painted(new CylinderGeometry(0.05, 0.095, Math.hypot(z1 - z0, y1 - y0) / 5, 10).rotateX(turn).translate(0, y0 + (y1 - y0) * k, z0 + (z1 - z0) * k), "#6b3a2a");
  });
}

/** A mast at each side with its bracket, insulators and the arm that holds the contact wire. */
export function mast(half: number): BufferGeometry {
  const grey = "#8a939b";
  return mergeGeometries([-1, 1].flatMap((s) => {
    const [pole, wire] = [s * 4.55, s * half];
    const at = (k: number) => pole + (wire - pole) * k;
    return [
      painted(new CylinderGeometry(0.1, 0.15, 7.75, 10).translate(0, 7.3 - 7.75 / 2, pole), grey),
      painted(new BoxGeometry(0.5, 0.12, 0.46).translate(0, VIADUCT.deckTop + 0.06, pole), "#6c747b"),
      ...insulator(at(0.06), 7, at(0.24), 6.99),
      tube(at(0.24), 6.99, wire, CARRIER.mast, 0.03, grey),
      ...insulator(at(0.05), 6.1, at(0.2), 6.22),
      tube(at(0.2), 6.22, at(0.86), 6.95, 0.035, grey),
      tube(at(0.42), 6.45, at(0.94), CONTACT + 0.22, 0.02, grey),
      tube(at(0.94), CONTACT + 0.22, wire, CONTACT, 0.015, grey),
    ];
  }))!;
}

/** Drops from a station roof or a hall ceiling to the wires. */
export const hanger = (half: number, top: number): BufferGeometry =>
  mergeGeometries([-1, 1].flatMap((s) => [tube(s * half, CONTACT + 0.36, s * half, top, 0.03, "#8a939b"), ...insulator(s * half, CONTACT + 0.08, s * half, CONTACT + 0.36)]))!;

export interface Support {
  d: number;
  roof: boolean;
}

/** The wires over both tracks between supports: a sagging carrier, the level contact wire and the droppers between them. */
export function wires(line: Line, supports: Support[], half: number): BufferGeometry {
  const out: number[] = [];
  const spot = { x: 0, z: 0 };
  const put = (d: number, lateral: number, y: number) => {
    line.alignment.offsetPoint(d, lateral, spot);
    out.push(spot.x, line.profile.railAt(d) + y, spot.z);
  };
  for (let i = 1; i < supports.length; i++) {
    const [a, b] = [supports[i - 1], supports[i]];
    const span = b.d - a.d;
    if (span > 45) continue;
    const n = 6;
    const carrier = (k: number) => {
      const [ya, yb] = [a, b].map((s) => (s.roof ? CARRIER.roof : CARRIER.mast));
      return ya + (yb - ya) * k - 4 * k * (1 - k) * 0.55 * (span / PIER) ** 2;
    };
    for (const l of [-half, half])
      for (let j = 0; j < n; j++) {
        const [p, q] = [j / n, (j + 1) / n];
        put(a.d + span * p, l, carrier(p));
        put(a.d + span * q, l, carrier(q));
        put(a.d + span * p, l, CONTACT);
        put(a.d + span * q, l, CONTACT);
        if (j) {
          put(a.d + span * p, l, carrier(p));
          put(a.d + span * p, l, CONTACT);
        }
      }
  }
  return new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(out), 3));
}
const PIER = 30;

/** One pixel wide, so they fade away before they would look too thick. */
export function wireMaterial(): LineBasicMaterial {
  const m = new LineBasicMaterial({ color: "#2c3138", transparent: true });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying float vFar;").replace("#include <project_vertex>", "#include <project_vertex>\nvFar = -mvPosition.z;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vFar;").replace("#include <opaque_fragment>", "diffuseColor.a *= smoothstep(520.0, 60.0, vFar) * 0.9;\n#include <opaque_fragment>");
  };
  m.customProgramCacheKey = () => "wire";
  return m;
}

export const wireMesh = (g: BufferGeometry, m: LineBasicMaterial): LineSegments => {
  const l = new LineSegments(g, m);
  l.renderOrder = 3;
  return l;
};

const REACH = 170;
const PIECE = 26;

/** Sleeper blocks, base plates, clips and bolts under the rails, laid only around the view. */
export class Fastenings {
  readonly group = new Group();
  private readonly mesh: InstancedMesh;
  private readonly pieces: { line: Line; d: number; x: number; z: number; below: boolean }[] = [];
  private readonly at = new Vector3(Infinity, 0, 0);
  private wasBelow = false;

  constructor(net: Network, centres: number, gauge: number, isTunnel: (rail: number) => boolean) {
    const parts: BufferGeometry[] = [];
    for (const c of [-centres / 2, centres / 2]) {
      parts.push(painted(new BoxGeometry(0.2, 0.05, gauge).translate(0, -0.365, c), "#6f706d"));
      for (const r of [-1, 1]) {
        const z = c + r * (gauge / 2 + 0.035);
        parts.push(painted(new BoxGeometry(0.27, 0.14, 0.72).translate(0, -0.3, z), "#a5a49e"), painted(new BoxGeometry(0.17, 0.03, 0.4).translate(0, -0.215, z), "#3b3f44"));
        for (const s of [-1, 1])
          parts.push(
            painted(new BoxGeometry(0.11, 0.035, 0.07).rotateX(s * 0.45).translate(0, -0.182, z + s * 0.095), "#7a4a2c"),
            painted(new BoxGeometry(0.035, 0.07, 0.035).translate(0, -0.17, z + s * 0.155), "#5b6168"),
          );
      }
    }
    for (const line of net.lines)
      for (let d = PIECE / 2; d < line.alignment.length; d += PIECE) this.pieces.push({ line, d, ...line.alignment.point(d), below: isTunnel(line.profile.railAt(d)) });
    // Room for two lines crossing in view.
    this.mesh = new InstancedMesh(mergeGeometries(parts)!, new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.15 }), Math.ceil((REACH * 5) / SEAT));
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    this.group.add(this.mesh);
  }

  update(env: Env, eye: Vector3): void {
    const on = env.underground || (env.altitude < 130 && env.range < 400);
    this.group.visible = on;
    if (!on) return;
    const at = env.indoors || env.range < 80 ? eye : env.focus;
    if (Math.hypot(at.x - this.at.x, at.z - this.at.z) < PIECE && this.wasBelow === env.underground) return;
    this.at.copy(at);
    this.wasBelow = env.underground;
    const near = this.pieces
      .filter((p) => p.below === env.underground)
      .map((p) => ({ p, far: Math.hypot(p.x - at.x, p.z - at.z) }))
      .filter((x) => x.far < REACH)
      .sort((a, b) => a.far - b.far);
    const max = this.mesh.instanceMatrix.count;
    const m = new Matrix4();
    const spot = { x: 0, z: 0 };
    let n = 0;
    for (const { p } of near)
      for (let k = Math.ceil((p.d - PIECE / 2) / SEAT - SEAT_AT); (k + SEAT_AT) * SEAT < p.d + PIECE / 2 && n < max; k++) {
        const d = (k + SEAT_AT) * SEAT;
        p.line.alignment.point(d, spot);
        this.mesh.setMatrixAt(n++, composeMatrix(m, spot.x, p.line.profile.railAt(d), spot.z, p.line.alignment.heading(d)));
      }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
