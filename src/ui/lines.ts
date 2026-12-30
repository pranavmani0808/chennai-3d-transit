/** What pipeline/build_lines.py writes. Each line is its first point, then the steps to the next ones, in units of so many metres. */
interface LinesJson {
  unit: { bus: number; rail: number };
  bus: number[][];
  rail: number[][];
  /** `major` is 0, or its place among the ones to name from afar. */
  stations: [name: string, nameTa: string, x: number, z: number, major: number][];
}

export interface LocalStation {
  name: string;
  nameTa: string | null;
  x: number;
  z: number;
  major: number;
}
/** The roads MTC buses use and the tracks of the local trains, over the whole of Chennai. Points in metres: x, z, x, z… */
export interface CityLines {
  bus: number[][];
  rail: number[][];
  stations: LocalStation[];
}
/** Roads by kind: 0 highways, 1 main roads, 2 streets. `half` is half the width of one, in metres. */
export type Roads = { kind: number; half: number; lines: number[][] }[];
/** Which of them to show. */
export type LinesOn = { bus: boolean; rail: boolean };

export const BUS_COLOUR = "#ff8fc0";
export const RAIL_COLOUR = "#c3a2ff";

const metres = (unit: number) => (l: number[]) => {
  const sum = [0, 0];
  return l.map((v, i) => (sum[i % 2] += v * unit));
};

export function unpack(json: LinesJson): CityLines {
  return {
    bus: json.bus.map(metres(json.unit.bus)),
    rail: json.rail.map(metres(json.unit.rail)),
    stations: json.stations.map(([name, ta, x, z, major]) => ({ name, nameTa: ta || null, x, z, major })).sort((a, b) => (a.major || 99) - (b.major || 99)),
  };
}

export const unpackRoads = (json: { unit: number; roads: [kind: number, halfDm: number, lines: number[][]][] }): Roads =>
  json.roads.map(([kind, half, lines]) => ({ kind, half: half / 10, lines: lines.map(metres(json.unit)) }));

async function get(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}
export const loadLines = async (base: string): Promise<CityLines> => unpack(await get(`${base}lines.json`));
export const loadRoads = async (base: string): Promise<Roads> => unpackRoads(await get(`${base}city-roads.json`));
