import { BoxGeometry, BufferAttribute, Color, type BufferGeometry } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type VehicleKind = "car" | "bus" | "auto" | "bike";

function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  const g = new BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const n = g.toNonIndexed();
  n.deleteAttribute("uv");
  return n;
}

export function coloured(g: BufferGeometry, hex: string) {
  const c = new Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(arr, i * 3);
  g.setAttribute("color", new BufferAttribute(arr, 3));
  return g;
}

/** body (instance-coloured), dark (glass, tyres, roof) and lights (head/tail). */
export function vehicleGeometry(kind: VehicleKind) {
  const m = (parts: BufferGeometry[]) => mergeGeometries(parts)!;
  switch (kind) {
    case "car":
      return {
        body: m([box(-2.1, 2.1, 0.32, 1.02, -0.86, 0.86), box(-1.25, 0.95, 1.02, 1.5, -0.8, 0.8)]),
        dark: m([box(-1.2, 0.9, 1.06, 1.46, -0.82, 0.82), box(-1.9, 1.9, 0.0, 0.34, -0.8, 0.8)]),
        lights: m([
          coloured(box(2.08, 2.12, 0.72, 0.86, 0.45, 0.78), "#fff6dc"),
          coloured(box(2.08, 2.12, 0.72, 0.86, -0.78, -0.45), "#fff6dc"),
          coloured(box(-2.12, -2.08, 0.78, 0.9, 0.5, 0.82), "#ff2a1f"),
          coloured(box(-2.12, -2.08, 0.78, 0.9, -0.82, -0.5), "#ff2a1f"),
        ]),
      };
    case "bus":
      return {
        body: m([box(-5.6, 5.6, 0.42, 3.15, -1.27, 1.27)]),
        dark: m([box(-5.3, 5.62, 1.75, 2.75, -1.29, 1.29), box(-4.6, 4.6, 0.0, 0.45, -1.1, 1.1)]),
        lights: m([
          coloured(box(5.6, 5.64, 0.75, 0.95, 0.75, 1.15), "#fff6dc"),
          coloured(box(5.6, 5.64, 0.75, 0.95, -1.15, -0.75), "#fff6dc"),
          coloured(box(-5.64, -5.6, 0.85, 1.15, 0.8, 1.15), "#ff2a1f"),
          coloured(box(-5.64, -5.6, 0.85, 1.15, -1.15, -0.8), "#ff2a1f"),
        ]),
      };
    case "auto":
      return {
        body: m([box(-1.3, 1.1, 0.28, 1.2, -0.66, 0.66), box(1.1, 1.45, 0.28, 1.0, -0.4, 0.4)]),
        dark: m([box(-1.35, 1.2, 1.2, 1.78, -0.7, 0.7), box(-1.0, 1.0, 0.0, 0.3, -0.6, 0.6)]),
        lights: m([
          coloured(box(1.45, 1.49, 0.75, 0.9, -0.1, 0.1), "#fff6dc"),
          coloured(box(-1.34, -1.3, 0.55, 0.68, -0.55, 0.55), "#ff2a1f"),
        ]),
      };
    case "bike":
    default:
      return {
        body: m([box(-0.6, 0.35, 0.65, 1.55, -0.24, 0.24)]),
        dark: m([box(-0.95, 0.95, 0.0, 0.7, -0.12, 0.12), box(-0.25, 0.15, 1.55, 1.82, -0.15, 0.15)]),
        lights: m([coloured(box(0.94, 0.98, 0.72, 0.84, -0.06, 0.06), "#fff6dc"), coloured(box(-0.98, -0.94, 0.7, 0.8, -0.06, 0.06), "#ff2a1f")]),
      };
  }
}

export const PALETTE: Record<VehicleKind, string[]> = {
  car: ["#f2f2f0", "#c9ccd0", "#8a9096", "#2b2e33", "#7a1f1f", "#1f3c66", "#d9d2c3", "#2f4f3e"],
  bus: ["#2f6fa8", "#b9373a", "#3a7d4d", "#d8d3c8"],
  auto: ["#f2c230", "#e8b923", "#3b8f4a"],
  bike: ["#2e86c1", "#c0392b", "#f1c40f", "#ecf0f1", "#27ae60", "#8e44ad", "#34495e"],
};
