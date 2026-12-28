import { Alignment } from "../vendor/cm3d/simulation/Alignment.ts";
import { buildVerticalProfile, type TrackKind, type VerticalProfile } from "../vendor/cm3d/simulation/VerticalProfile.ts";

/** Rail height on a viaduct (m). A line passing over another is 10 m higher. */
export const ELEVATED_RAIL = 14;

/** Pairs are [from the line's first station, from its last]. */
export interface Service {
  first: [string, string];
  last: [string, string];
  /** Minutes between trains, up to each hour of the day. */
  every: [number, number][];
}

export interface MetroJson {
  tail: number;
  /** Tens of rupees from each station to every other, one digit each, in the order of the keys. */
  fares: Record<string, string>;
  lines: {
    id: string;
    name: string;
    colour: string;
    service: Record<"week" | "sunday", Service>;
    points: [number, number][];
    runs: [number, number, TrackKind, number][];
    stations: { id: string; name: string; nameTa: string | null; d: number; stop: boolean; lonlat: [number, number]; platforms?: [number | null, number | null] }[];
  }[];
}

export interface Station {
  id: string;
  name: string;
  nameTa: string | null;
  line: Line;
  index: number;
  /** Distance along the line's alignment (m). */
  d: number;
  /** False where trains pass without stopping. */
  stop: boolean;
  /** Platform numbers for trains towards the line's last station and back towards its first, where known. */
  platforms: [number | null, number | null];
  x: number;
  z: number;
  rail: number;
  underground: boolean;
}

export interface Line {
  id: string;
  name: string;
  colour: string;
  service: MetroJson["lines"][number]["service"];
  alignment: Alignment;
  profile: VerticalProfile;
  stations: Station[];
}

export interface Network {
  lines: Line[];
  fares: MetroJson["fares"];
  /** Stations sharing an id are one interchange. */
  byId: Map<string, Station[]>;
}

export function buildNetwork(json: MetroJson): Network {
  const byId = new Map<string, Station[]>();
  const lines = json.lines.map((raw) => {
    const alignment = new Alignment(raw.points.map(([x, z]) => ({ x, z })));
    const runs = raw.runs.map(([from, to, kind, layer]) => ({ from, to, kind, layer }));
    const profile = buildVerticalProfile(runs, alignment.length, raw.stations.map((s) => s.d), ELEVATED_RAIL);
    const line: Line = { id: raw.id, name: raw.name, colour: raw.colour, service: raw.service, alignment, profile, stations: [] };
    line.stations = raw.stations.map((s, index) => {
      const p = alignment.point(s.d);
      const rail = profile.railAt(s.d);
      const st: Station = { id: s.id, name: s.name, nameTa: s.nameTa, line, index, d: s.d, stop: s.stop, platforms: s.platforms ?? [null, null], x: p.x, z: p.z, rail, underground: rail < 0 };
      byId.set(s.id, [...(byId.get(s.id) ?? []), st]);
      return st;
    });
    return line;
  });
  return { lines, fares: json.fares, byId };
}
