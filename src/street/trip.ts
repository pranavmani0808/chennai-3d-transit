import type { LocalTrains } from "../sim/local.ts";
import { Path, type Point } from "../sim/path.ts";
import { BUS, RAIL, type Leg } from "../sim/plan.ts";

/** The way along a bus's road from its first stop to its last, or null if the road does not fit those stops. */
export function roadOf({ stops }: Leg, road: Path | undefined): Point[] | null {
  if (!road) return null;
  const [a, b] = [stops[0], stops[stops.length - 1]].map((s) => road.nearest(s.x, s.z));
  const straight = stops.slice(1).reduce((n, s, i) => n + Math.hypot(s.x - stops[i].x, s.z - stops[i].z), 0);
  // A road that passes a stop twice can give the wrong one of the two.
  const long = b.d - a.d;
  return a.off < 150 && b.off < 150 && long > straight * 0.8 && long < straight * 1.6 + 300 ? road.cut(a.d, b.d) : null;
}

/** Where a leg goes on the ground: along its road or track where known, else from stop to stop. The metro's comes from its line. */
export async function wayOf(leg: Leg, paths: (name: string) => Promise<Map<string, Path>>, locals: Promise<LocalTrains | null>): Promise<Point[]> {
  let way: Point[] | null = null;
  if (leg.kind === BUS) {
    const known = await paths(leg.name);
    for (const w of leg.works) way ??= roadOf(leg, known.get(w));
  } else if (leg.kind === RAIL) way = (await locals)?.way(leg.stops) ?? null;
  return way ?? leg.stops.map((s): Point => [s.x, s.z]);
}
