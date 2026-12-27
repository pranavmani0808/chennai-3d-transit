import { BufferAttribute, type BufferGeometry } from "three";
import { subdivideAlongX } from "../vendor/cm3d/three/stationModel.ts";

/** Station parts whose soft shading is baked in Blender (pipeline/bake_light.py). */
export const BAKED_PARTS = ["concrete", "platformTop", "roof", "steel", "facade"] as const;

/** Baked light sits on vertices, so long faces need a few along their length. */
export const forBake = (g: BufferGeometry, step = 12): BufferGeometry => subdivideAlongX(g, step);

type Index = Record<string, [offset: number, count: number]>;

/** Ambient occlusion per vertex: 255 is open sky, 0 fully enclosed. */
export class Baked {
  private readonly index: Index;
  private readonly data: Uint8Array;

  constructor(index: Index, data: Uint8Array) {
    this.index = index;
    this.data = data;
  }

  static async load(base: string): Promise<Baked> {
    const [index, data] = await Promise.all([
      fetch(`${base}bake.json`).then((r) => r.json() as Promise<Index>),
      fetch(`${base}bake.bin`).then((r) => r.arrayBuffer()),
    ]);
    return new Baked(index, new Uint8Array(data));
  }

  /** Multiply the baked shade into the vertex colours. `geo` must be what the bake was made from. */
  shade(key: string, geo: BufferGeometry, floor = 0.35): BufferGeometry {
    const n = geo.getAttribute("position").count;
    const [offset, count] = this.index[key] ?? [0, -1];
    if (count !== n) throw new Error(`Baked light for ${key} is out of date: run npm run bake`);
    const had = geo.getAttribute("color");
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const k = floor + ((1 - floor) * this.data[offset + i]) / 255;
      for (let c = 0; c < 3; c++) col[i * 3 + c] = k * (had ? had.getComponent(i, c) : 1);
    }
    geo.setAttribute("color", new BufferAttribute(col, 3));
    return geo;
  }
}
