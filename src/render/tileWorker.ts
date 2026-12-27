/// <reference lib="webworker" />
import { Color } from "three";
import { decodeTile } from "../vendor/cm3d/three/world/tileFormat.ts";
import { packedBuffers, packTile, type PackedTile } from "../vendor/cm3d/three/world/worldGeometry.ts";
import { gunzip } from "./load.ts";

export interface TileRequest {
  key: string;
  url: string;
  trees: number;
}
export type TileReply = { key: string; tile?: PackedTile; error?: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async ({ data }: MessageEvent<TileRequest>) => {
  try {
    // The pipeline already kept the track and stations clear; the city is plain, so no shop signs.
    const tile = packTile(data.key, decodeTile(await gunzip(data.url)), { palette: [new Color("#ffffff")], keep: () => false, signCells: 0, treeDensity: data.trees });
    scope.postMessage({ key: data.key, tile } satisfies TileReply, packedBuffers(tile));
  } catch (e) {
    scope.postMessage({ key: data.key, error: String(e) } satisfies TileReply);
  }
};
