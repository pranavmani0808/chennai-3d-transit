import { Color, Vector3 } from "three";
import { createSceneEnv, type SceneEnv } from "../vendor/cm3d/three/env.ts";

export type Quality = "high" | "medium" | "low" | "lite";

export interface QualityLevel {
  pixelRatio: number;
  /** Most pixels to draw (millions): a full-screen window on a sharp display has more than it needs. */
  pixels: number;
  shadowMap: number;
  bloom: boolean;
  /** Detailed tiles load within this distance of the view (m). */
  detail: number;
  /** Whole-city boxes: buildings within this distance of a line (m). */
  city: "250" | "500" | "1000";
  /** Share of the boxes drawn from high up, where each is smaller than a pixel. */
  thin: number;
  /** Rails, fastenings and wires show within this distance (m). */
  fine: number;
  trees: number;
  vehicles: number;
  rain: number;
  /** Ray-march steps through the clouds; 0 for a flat layer. */
  clouds: number;
  /** Planar reflections in water and wet streets. */
  mirror: boolean;
  /** Screen-space reflections and motion blur. */
  lens: boolean;
}

export const QUALITY: Record<Quality, QualityLevel> = {
  high: { pixelRatio: 1.75, pixels: 4.5, shadowMap: 2048, bloom: true, detail: 1100, city: "1000", thin: 1, fine: 1600, trees: 1, vehicles: 1400, rain: 9000, clouds: 18, mirror: true, lens: true },
  medium: { pixelRatio: 1.25, pixels: 3, shadowMap: 1024, bloom: true, detail: 750, city: "1000", thin: 1, fine: 1600, trees: 0.6, vehicles: 800, rain: 5000, clouds: 0, mirror: true, lens: false },
  low: { pixelRatio: 1, pixels: 2, shadowMap: 0, bloom: false, detail: 420, city: "500", thin: 0.5, fine: 900, trees: 0.3, vehicles: 300, rain: 2000, clouds: 0, mirror: false, lens: false },
  lite: { pixelRatio: 1, pixels: 1, shadowMap: 0, bloom: false, detail: 200, city: "250", thin: 0.5, fine: 350, trees: 0, vehicles: 80, rain: 700, clouds: 0, mirror: false, lens: false },
};

/** What every part of the scene reads each frame. */
export interface Env extends SceneEnv {
  /** Where the camera looks, on the ground. */
  focus: Vector3;
  /** Camera height above the street, and its distance from the focus. */
  altitude: number;
  range: number;
  underground: boolean;
  /** Seen from inside a station hall. */
  indoors: boolean;
}

export const createEnv = (): Env => ({ ...createSceneEnv(0), fogColor: new Color(), focus: new Vector3(), altitude: 500, range: 500, underground: false, indoors: false });

/** Draw order of the flat ground layers, bottom first. They ignore depth, so they can never fight. */
export const FLAT = { ground: -20, water: -19, streets: -18, tile: -17, tunnel: -16, plaza: -15, pool: -14 };
