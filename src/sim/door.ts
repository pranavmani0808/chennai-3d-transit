import { planTrip } from "./fares.ts";
import type { Network, Station } from "./network.ts";
import type { LineTimetable } from "./timetable.ts";
import { tripsBetween, type Ride } from "./trips.ts";

export interface Place {
  name: string;
  nameTa: string | null;
  /** The part of the city it is in. */
  near: string;
  /** What else people call it. */
  also: string;
  x: number;
  z: number;
  /** Smaller is better known. */
  rank: number;
}
export type PlaceRow = [name: string, ta: string, near: string, x: number, z: number, rank: number, also: string];

/** Streets are longer than a straight line by about this much. */
const BEND = 1.3;
/** Metres a second: on foot, and in an auto or bus through traffic. */
const WALK = 1.25;
const RIDE = 5;
/** Farther than this is not a walk (m, by street). */
export const FAR_WALK = 2000;
/** From the station's door to its platform, or back (s). */
const INSIDE = 120;
/** Stations to try at each end. */
const TRY = 4;

/** Getting to or from a station by street. */
export interface Hop {
  metres: number;
  seconds: number;
  walk: boolean;
}
export interface DoorTrip {
  from: Station;
  to: Station;
  start: Hop;
  end: Hop;
  rides: Ride[];
  fare: number;
  /** Clock times (s after midnight, past 86400 after the next one). */
  leave: number;
  arrive: number;
}
export type Answer = { direct: Hop; trip: DoorTrip | null };

type Point = { x: number; z: number };

export function hop(a: Point, b: Point): Hop {
  const metres = Math.hypot(a.x - b.x, a.z - b.z) * BEND;
  const walk = metres <= FAR_WALK;
  return { metres, seconds: metres / (walk ? WALK : RIDE), walk };
}

/** The quickest way between two places leaving at `time`: by metro if that helps, and what going straight there takes. */
export function doorToDoor(net: Network, tables: LineTimetable[], a: Point, b: Point, time: number): Answer {
  const direct = hop(a, b);
  const open = [...net.byId.values()].map((all) => all.find((s) => s.stop)).filter((s): s is Station => !!s);
  const nearest = (p: Point) => [...open].sort((s, t) => Math.hypot(s.x - p.x, s.z - p.z) - Math.hypot(t.x - p.x, t.z - p.z)).slice(0, TRY);
  let best: DoorTrip | null = null;
  let least = Infinity;
  for (const from of nearest(a))
    for (const to of nearest(b)) {
      if (from.id === to.id) continue;
      const [start, end] = [hop(a, from), hop(to, b)];
      const [rides] = tripsBetween(net, tables, from.id, to.id, time + start.seconds + INSIDE, 1);
      if (!rides) continue;
      const arrive = rides[rides.length - 1].arrive + INSIDE + end.seconds;
      // Prefer less walking and fewer paid autos when the times are close.
      const effort = [start, end].reduce((n, h) => n + (h.walk ? 0.4 * h.seconds : 600 + h.seconds), arrive);
      if (effort >= least) continue;
      least = effort;
      best = { from, to, start, end, rides, fare: planTrip(net, from.id, to.id)!.fare, leave: rides[0].leave - INSIDE - start.seconds, arrive };
    }
  // Not worth it when walking is as quick, or when the streets to and from the metro are most of the way.
  if (best && ((direct.walk && time + direct.seconds <= best.arrive) || best.start.metres + best.end.metres > direct.metres)) best = null;
  return { direct, trip: best };
}

/** Spellings of Tamil names in English letters vary, so compare them loosely. */
export const fold = (s: string): string =>
  s.toLowerCase().normalize("NFKC").replace(/[^a-z0-9\u0B80-\u0BFF ]+/g, "").replace(/([tdbkg])h/g, "$1").replace(/zh/g, "l").replace(/ee/g, "i").replace(/oo/g, "u").replace(/w/g, "v").replace(/i?y/g, "i").replace(/([a-z])\1+/g, "$1").trim();

/** The best matches for what someone typed. */
export function search<T extends Place>(places: T[], typed: string, count: number): T[] {
  const q = fold(typed).replace(/ /g, "");
  if (q.length < 2) return [];
  const score = (p: T): number => {
    let best = Infinity;
    for (const [i, name] of [p.name, p.also, p.nameTa ?? "", `${p.name} ${p.near}`].entries()) {
      const words = fold(name).split(/ +/);
      const all = words.join("");
      if (!all) continue;
      if (all === q) best = Math.min(best, i === 3 ? 2 : -1);
      else if (all.startsWith(q)) best = Math.min(best, i === 3 ? 4 : 1);
      else {
        let at = 0;
        for (const w of words) {
          if (at && all.startsWith(q, at)) best = Math.min(best, i === 3 ? 5 : 2.5);
          at += w.length;
        }
        if (q.length > 3 && all.includes(q)) best = Math.min(best, 6);
      }
    }
    return best + p.rank * 0.8;
  };
  return places.map((p) => ({ p, s: score(p) })).filter((m) => m.s < Infinity).sort((a, b) => a.s - b.s || a.p.name.length - b.p.name.length).slice(0, count).map((m) => m.p);
}
