import type { Place, PlaceRow } from "../sim/door.ts";
import type { Network } from "../sim/network.ts";
import { Transit, type TransitJson } from "../sim/plan.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import type { PlanShow } from "./map.ts";

export interface Loaded {
  transit: Transit;
  places: Place[];
  /** The streets and area names for the flat map. */
  base: Pick<PlanShow, "streets" | "areas">;
}

let loaded: Promise<Loaded> | null = null;

/** The places and timetables that the trip planner and the bus screen share, fetched once. */
export function loadTransit(base: string, net: Network, tables: LineTimetable[]): Promise<Loaded> {
  const get = async (name: string) => {
    const res = await fetch(`${base}${name}`);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    return res.json();
  };
  loaded ??= (async () => {
    const [rows, json] = (await Promise.all([get("places.json"), get("transit.json")])) as [PlaceRow[], TransitJson];
    const places = rows.map(([name, ta, near, x, z, rank, also]) => ({ name, nameTa: ta || null, near, x, z, rank, also }));
    const transit = new Transit(json, net, tables);
    const near = new Set(places.map((p) => p.near));
    return { transit, places, base: { streets: transit.streets(), areas: places.filter((p) => near.has(p.name)) } };
  })();
  loaded.catch(() => (loaded = null));
  return loaded;
}
