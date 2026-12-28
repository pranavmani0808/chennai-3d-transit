import type { Network, Station } from "./network.ts";
import { planTrip } from "./fares.ts";
import type { Direction, LineTimetable, Run } from "./timetable.ts";

/** Walking time allowed between two lines (s). */
const WALK = 4 * 60;
/** A longer wait than this for the next line means the last one has gone. */
const PATIENCE = 3600;

export interface Ride {
  from: Station;
  to: Station;
  dir: Direction;
  run: Run;
  /** Clock times (s after midnight, past 86400 after the next one). */
  leave: number;
  arrive: number;
}

/** Every way to go from one station to another that leaves in [start, start + span), or else the next one after. One ride per line. */
export function tripsBetween(net: Network, tables: LineTimetable[], from: string, to: string, start: number, span: number): Ride[][] {
  const legs = planTrip(net, from, to)?.legs;
  if (!legs) return [];
  const table = (s: Station) => tables.find((t) => t.line === s.line)!;
  const way = (l: { from: Station; to: Station }): Direction => (l.to.index > l.from.index ? 1 : -1);
  const ride = (leg: (typeof legs)[number], run: Run): Ride => {
    const call = table(leg.to).calls[way(leg)].find((c) => c.station === leg.to)!;
    return { from: leg.from, to: leg.to, dir: way(leg), run, leave: run.depart, arrive: run.began + call.arrive };
  };
  const out: Ride[][] = [];
  for (const run of table(legs[0].from).runs(legs[0].from, way(legs[0]), start, 200)) {
    if (run.depart >= start + span && out.length) break;
    const trip = [ride(legs[0], run)];
    for (const leg of legs.slice(1)) {
      const ready = trip[trip.length - 1].arrive + WALK;
      const [next] = table(leg.from).runs(leg.from, way(leg), ready, 1);
      if (!next || next.depart - ready > PATIENCE) break;
      trip.push(ride(leg, next));
    }
    if (trip.length === legs.length) out.push(trip);
  }
  return out;
}

/** The night's last trip between two stations, changes included. Times may pass midnight (86400). */
export function lastTrip(net: Network, tables: LineTimetable[], from: string, to: string): Ride[] | null {
  return tripsBetween(net, tables, from, to, 20 * 3600, 6 * 3600).filter((t) => t[0].leave < 26 * 3600).at(-1) ?? null;
}

/** Seconds from now until a time in tonight's service, which runs past midnight. Negative once it has gone. */
export const untilTonight = (at: number, now: number): number => at - (now < 3 * 3600 ? now + 86400 : now);
