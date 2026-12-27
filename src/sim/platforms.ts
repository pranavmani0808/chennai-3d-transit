import type { Station } from "./network.ts";

/**
 * Platform numbers where people change lines, by line and the station the train is heading for.
 * Only numbers that at least two public guides agree on (Wikipedia, metrotrip.in, yometro.com; December 2026).
 * None is confirmed by CMRL. A station, line or direction left out is shown as "follow the signs".
 * Not sourced yet: the Yellow Line at Vadapalani. The Green Line at Central leaves from any of 1 to 4.
 */
const NUMBERS: Record<string, Record<string, Record<string, number>>> = {
  alandur: { blue: { "chennai-international-airport": 1, "wimco-nagar-depot": 2 }, green: { "st-thomas-mount": 3, central: 4 } },
  central: { blue: { "chennai-international-airport": 5, "wimco-nagar-depot": 6 } },
  vadapalani: { green: { "st-thomas-mount": 1, central: 2 } },
};

/** The last open station a train reaches when it leaves `from` in this direction. */
export function terminus(from: Station, dir: number): Station {
  const open = from.line.stations.filter((s) => s.stop);
  return dir > 0 ? open[open.length - 1] : open[0];
}

/** The platform a train in this direction uses, if known. */
export const platformOf = (at: Station, dir: number): number | null => NUMBERS[at.id]?.[at.line.id]?.[terminus(at, dir).id] ?? null;
