import type { Station } from "./network.ts";

/** The last open station a train reaches when it leaves `from` in this direction. */
export function terminus(from: Station, dir: number): Station {
  const open = from.line.stations.filter((s) => s.stop);
  return dir > 0 ? open[open.length - 1] : open[0];
}

/** The platform a train in this direction uses, if CMRL lists just one. */
export const platformOf = (at: Station, dir: number): number | null => at.platforms[dir > 0 ? 0 : 1];
