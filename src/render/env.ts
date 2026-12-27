import { Color, Vector3 } from "three";
import { createSceneEnv, type SceneEnv } from "../vendor/cm3d/three/env.ts";

export type Quality = "high" | "medium" | "low";

export interface QualityLevel {
  pixelRatio: number;
  shadowMap: number;
  bloom: boolean;
  /** Detailed tiles load within this distance of the view (m). */
  detail: number;
  /** Whole-city boxes: buildings within this distance of a line (m). */
  city: "500" | "1000";
  trees: number;
  vehicles: number;
  rain: number;
}

export const QUALITY: Record<Quality, QualityLevel> = {
  high: { pixelRatio: 2, shadowMap: 2048, bloom: true, detail: 1100, city: "1000", trees: 1, vehicles: 1400, rain: 9000 },
  medium: { pixelRatio: 1.25, shadowMap: 1024, bloom: true, detail: 750, city: "1000", trees: 0.6, vehicles: 800, rain: 5000 },
  low: { pixelRatio: 1, shadowMap: 0, bloom: false, detail: 420, city: "500", trees: 0.3, vehicles: 300, rain: 2000 },
};

/** What every part of the scene reads each frame. */
export interface Env extends SceneEnv {
  /** Where the camera looks, on the ground. */
  focus: Vector3;
  /** Camera height above the street, and its distance from the focus. */
  altitude: number;
  range: number;
  underground: boolean;
}

export const createEnv = (): Env => ({ ...createSceneEnv(0), fogColor: new Color(), focus: new Vector3(), altitude: 500, range: 500, underground: false });

/** Draw order of the flat ground layers, bottom first. They ignore depth, so they can never fight. */
export const FLAT = { ground: -20, water: -19, streets: -18, tile: -17, tunnel: -16, plaza: -15, pool: -14 };
