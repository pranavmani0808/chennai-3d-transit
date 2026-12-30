import { toXZ } from "./geo.ts";
import { BUS, type Route, type Stop, type Transit } from "./plan.ts";

/** One way along a bus number: every variant that ends at the same place, shown by its busiest. */
export interface Way {
  end: Stop;
  stops: Stop[];
  routes: Route[];
  /** Buses a day. */
  trips: number;
}

export interface LiveBus {
  id: string;
  plate: string;
  x: number;
  z: number;
  heading: number;
  /** Seconds since its last GPS position, when it was read. */
  age: number;
  /** MTC's id for the variant it runs. */
  work: string;
  kinds: ("AC" | "Electric" | "Low floor" | "Deluxe" | "Express" | "Small bus" | "Ladies only" | "Premium")[];
}

/** Where a bus is along its route. */
export interface Place {
  route: Route;
  stops: Stop[];
  /** The next stop, and the estimated seconds to it and those after it. */
  next: number;
  eta: number[];
}

const API = "https://api.reclaim.city/transit/v1/buses?system=mtc&limit=100&route=";
/** Farther than this from every part of its route (m), a bus is doing something else. */
const ASTRAY = 1500;
/** A bus not heard from for this long (s) is not shown. */
const SILENT = 1800;

/** Every bus number, with all its variants. */
export function numbers(t: Transit): Map<string, Route[]> {
  const out = new Map<string, Route[]>();
  for (const r of t.routes) {
    if (r.kind !== BUS) continue;
    const all = out.get(r.name);
    if (all) all.push(r);
    else out.set(r.name, [r]);
  }
  return out;
}

const count = (r: Route) => r.leaves.reduce((n, l) => n + l.at.length, 0);

export function waysOf(t: Transit, routes: Route[]): Way[] {
  const ends = new Map<string, Route[]>();
  for (const r of routes) {
    const name = t.stops[r.stops[r.stops.length - 1]].name;
    ends.set(name, [...(ends.get(name) ?? []), r]);
  }
  return [...ends.values()].map((all) => {
    // The same stops can be timed differently through the day, so count them together.
    const trips = new Map<string, number>();
    for (const r of all) trips.set(r.stops.join(), (trips.get(r.stops.join()) ?? 0) + count(r));
    const main = all.reduce((a, b) => (trips.get(b.stops.join())! > trips.get(a.stops.join())! ? b : a));
    const stops = main.stops.map((s) => t.stops[s]);
    return { end: stops[stops.length - 1], stops, routes: all, trips: all.reduce((n, r) => n + count(r), 0) };
  }).sort((a, b) => b.trips - a.trips);
}

/** When the timetable next has a bus at each stop of a way (s after midnight, past 86400 tomorrow). */
export function nextTimes(t: Transit, way: Way, time: number, day: number): number[] {
  const next = new Map<Stop, number>();
  for (const r of way.routes)
    r.stops.forEach((s, i) => {
      const at = t.run(r, i, time, day) + r.depart[i];
      if (at < (next.get(t.stops[s]) ?? Infinity)) next.set(t.stops[s], at);
    });
  return way.stops.map((s) => next.get(s) ?? Infinity);
}

interface Answer {
  buses: { bus: string; plate?: string; lat: number; lon: number; bearing?: number; fix_age_s: number; trip_id?: string; service?: string; ac?: boolean; electric?: boolean; low_floor?: boolean }[];
}

/** What the live service says, as places on our map. */
export function parse(json: Answer): LiveBus[] {
  return json.buses.filter((b) => Number.isFinite(b.lat) && Number.isFinite(b.lon) && b.fix_age_s < SILENT).map((b) => {
    const [x, z] = toXZ(b.lon, b.lat);
    // Such as "115-S-UP-166339", or "new-115-K0861-20261229" for one that is not in the timetable.
    const id = (b.trip_id ?? "").split("-");
    const service = (b.service ?? "").split(", ").filter((s): s is "Deluxe" => ["Deluxe", "Express", "Small bus", "Ladies only", "Premium"].includes(s));
    return { id: b.bus, plate: b.plate ?? "", x, z, heading: b.bearing ?? 0, age: b.fix_age_s, work: id[0] === "new" ? id[1] : id[0], kinds: [...service, ...(b.ac ? ["AC" as const] : []), ...(b.electric ? ["Electric" as const] : []), ...(b.low_floor ? ["Low floor" as const] : [])] };
  });
}

/** The buses on a route now, from Reclaim Chennai's open copy of MTC's tracking. */
export async function liveBuses(name: string): Promise<LiveBus[]> {
  const res = await fetch(API + encodeURIComponent(name), { signal: AbortSignal.timeout(10_000) });
  // It answers 400 for a number it does not know, which has no buses to show.
  if (res.status === 400) return [];
  if (!res.ok) throw new Error(`live buses: HTTP ${res.status}`);
  return parse((await res.json()) as Answer);
}

/** Match a bus to the variant it runs, and work out the stops ahead from the timetable's running times. */
export function locate(t: Transit, routes: Route[], b: LiveBus): Place | null {
  const route = routes.find((r) => r.works.includes(b.work));
  if (!route) return null;
  const stops = route.stops.map((s) => t.stops[s]);
  let [least, next, part] = [Infinity, 0, 0];
  for (let i = 1; i < stops.length; i++) {
    const [p, q] = [stops[i - 1], stops[i]];
    const [dx, dz] = [q.x - p.x, q.z - p.z];
    const long = dx * dx + dz * dz;
    const f = long ? Math.max(0, Math.min(1, ((b.x - p.x) * dx + (b.z - p.z) * dz) / long)) : 1;
    let far = Math.hypot(p.x + f * dx - b.x, p.z + f * dz - b.z);
    if (far > ASTRAY) continue;
    // Where a route passes the same road twice, the way the bus faces tells which time this is.
    const turn = Math.abs(((((Math.atan2(dx, -dz) * 180) / Math.PI - b.heading) % 360) + 540) % 360 - 180);
    if (turn > 100) far += 400;
    if (far < least) [least, next, part] = [far, i, f];
  }
  if (!next) return null;
  const now = route.depart[next - 1] + part * (route.arrive[next] - route.depart[next - 1]) + b.age;
  return { route, stops, next, eta: route.arrive.slice(next).map((a) => Math.max(0, a - now)) };
}

/** A bus on its way to a stop. */
export interface Coming {
  name: string;
  start: Stop;
  end: Stop;
  /** Seconds until it is there. */
  wait: number;
  /** Seconds until it reaches the stop someone wants to go to, if that was asked. */
  reach: number | null;
  /** Seconds since its last GPS position, or null when only the timetable says it comes. */
  age: number | null;
  /** The live bus, to track it. */
  id: string | null;
}

/** Buses farther off than this (s) are left out, unless they are all there is. */
const SOON = 3600;
/** A live bus that was last heard from longer ago (s) says little about when it comes. */
const STALE = 600;

/** The buses that leave a stop next by the timetable, soonest first, or only those that go on to another stop. Those that end their run there are left out. */
export function timetabled(t: Transit, stop: number, time: number, day: number, most: number, to: number | null = null): Coming[] {
  const all: Coming[] = [];
  for (const r of t.routes) {
    const i = r.kind === BUS ? r.stops.indexOf(stop) : -1;
    if (i < 0 || i === r.stops.length - 1) continue;
    const j = to === null ? -1 : r.stops.indexOf(to, i + 1);
    if (to !== null && j < 0) continue;
    const [start, end] = [t.stops[r.stops[0]], t.stops[r.stops[r.stops.length - 1]]];
    for (let from = time, n = 0; n < most; n++) {
      const leaves = t.run(r, i, from, day) + r.depart[i];
      if (leaves === Infinity || (n && leaves - time > SOON)) break;
      all.push({ name: r.name, start, end, wait: leaves - time, reach: j < 0 ? null : leaves - time + r.arrive[j] - r.depart[i], age: null, id: null });
      from = leaves + 1;
    }
  }
  all.sort((a, b) => a.wait - b.wait);
  // The same bus can be written down twice, with other times farther on.
  const seen = new Set<string>();
  const once = all.filter((c) => {
    const key = `${c.name}|${c.end.name}|${Math.round(c.wait / 60)}`;
    return !seen.has(key) && seen.add(key);
  });
  const soon = once.filter((c) => c.wait <= SOON);
  return (soon.length ? soon : once.slice(0, 3)).slice(0, most);
}

/** The timetable's buses with the live ones in place of those they stand for. */
export function coming(t: Transit, stop: number, planned: Coming[], live: Map<string, LiveBus[]>, routes: Map<string, Route[]>, to: number | null = null): Coming[] {
  const left = [...planned];
  const found: Coming[] = [];
  for (const [name, buses] of live)
    for (const b of buses) {
      const at = b.age < STALE ? locate(t, routes.get(name) ?? [], b) : null;
      const i = at ? at.route.stops.indexOf(stop, at.next) : -1;
      if (!at || i < 0 || i === at.stops.length - 1) continue;
      const j = to === null ? -1 : at.route.stops.indexOf(to, i + 1);
      if (to !== null && j < 0) continue;
      const wait = at.eta[i - at.next];
      if (wait > SOON) continue;
      found.push({ name, start: at.stops[0], end: at.stops[at.stops.length - 1], wait, reach: j < 0 ? null : at.eta[j - at.next], age: b.age, id: b.id });
    }
  for (const c of found.sort((a, b) => a.wait - b.wait)) {
    const same = left.filter((p) => p.name === c.name && p.end.name === c.end.name).sort((a, b) => Math.abs(a.wait - c.wait) - Math.abs(b.wait - c.wait))[0];
    if (same && Math.abs(same.wait - c.wait) < 1800) left.splice(left.indexOf(same), 1);
  }
  return [...found, ...left].sort((a, b) => a.wait - b.wait);
}
