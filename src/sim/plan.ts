import { busFare, type BusFare } from "./busfare.ts";
import { FAR_WALK, hop, type Hop } from "./door.ts";
import { planTrip } from "./fares.ts";
import type { Network, Station } from "./network.ts";
import type { Direction, LineTimetable } from "./timetable.ts";

export const BUS = 0;
export const RAIL = 1;
export const METRO = 2;
export type Kind = typeof BUS | typeof RAIL | typeof METRO;

/** What pipeline/build_transit.py writes. Lists of numbers hold the steps between them. */
export interface TransitJson {
  stops: [name: string, x: number, z: number, kind: 0 | 1, nameTa?: string][];
  /** Minutes after the first stop, then for each set of days (1 Monday to Saturday, 2 Sunday, 3 all) the minutes after midnight it leaves, then MTC's ids for it, then twice the fare stages passed at each stop, where known. */
  routes: [kind: 0 | 1, name: string, stops: number[], minutes: number[], leaves: [days: number, at: number[]][], works: string[], stages?: number[]][];
}

type Point = { x: number; z: number };

export interface Stop extends Point {
  name: string;
  nameTa: string | null;
  kind: Kind;
  station: Station | null;
  /** The routes calling here, and where along each. */
  calls: [route: number, i: number][];
}
export interface Route {
  kind: Kind;
  /** A bus's number. */
  name: string;
  dir: Direction;
  stops: number[];
  /** Seconds after leaving the first stop. */
  arrive: number[];
  depart: number[];
  leaves: { days: number; at: number[] }[];
  /** MTC's ids for it, which its live buses report. */
  works: string[];
  stages: number[] | null;
}

export interface Leg {
  kind: Kind;
  name: string;
  dir: Direction;
  from: Stop;
  to: Stop;
  /** Where it ends its run. */
  end: Stop;
  /** Every stop from one to the other, both included. */
  stops: Stop[];
  /** Clock times (s after midnight, past 86400 after the next one). */
  leave: number;
  arrive: number;
  /** For a bus whose fare stages are known. */
  fare: BusFare | null;
  /** MTC's ids for a bus's route, which name its road. */
  works: string[];
  /** Getting to it, from the start or the leg before. */
  walk: Hop;
}
export interface Journey {
  legs: Leg[];
  /** From the last stop to the destination. */
  end: Hop;
  leave: number;
  arrive: number;
  /** Metres on foot. */
  walk: number;
  /** For the metro parts, or 0. */
  metroFare: number;
  /** For all the buses, or null when one of them is not known or there are none. */
  busFare: BusFare | null;
}
export interface Plan {
  direct: Hop;
  /** Null when walking is as quick, or nothing runs. */
  fastest: Journey | null;
  easiest: Journey | null;
}

const DAY = 86400;
/** From a stop's street to where people board, or back (s). */
const DOOR = [0, 60, 120];
/** Spare time wanted at every change (s). */
const SPARE = 60;
/** Straight metres someone would walk between two stops. */
const CHANGE_M = 400;
const RIDES = 4;
/** How much longer a walk counts when looking for an easy way. */
const EASY = 2.5;
/** What a change is worth on an easy way (s). */
const CHANGE_COST = 900;
const CELL = 500;

interface Step {
  route: number;
  /** When this run left its first stop. */
  start: number;
  on: number;
  off: number;
  /** The stop walked from to board, or -1 from the start. */
  before: number;
}

/** Every bus, suburban train and metro train, ready to be searched. */
export class Transit {
  readonly stops: Stop[];
  readonly routes: Route[];
  private readonly grid = new Map<string, number[]>();
  private readonly near = new Map<number, [stop: number, hop: Hop][]>();
  private readonly net: Network;

  constructor(json: TransitJson, net: Network, tables: LineTimetable[]) {
    this.net = net;
    const sum = (steps: number[], by = 1) => {
      let n = 0;
      return steps.map((s) => (n += s) * by);
    };
    this.stops = json.stops.map(([name, x, z, kind, ta]) => ({ name, nameTa: ta ?? null, x, z, kind, station: null, calls: [] }));
    this.routes = json.routes.map(([kind, name, stops, minutes, leaves, works, stages]) => {
      const depart = sum(minutes, 60);
      return { kind, name, dir: 1, stops: sum(stops), arrive: depart, depart, leaves: leaves.map(([days, at]) => ({ days, at: sum(at, 60) })), works, stages: stages ? sum(stages) : null };
    });
    for (const t of tables) {
      const at = new Map(t.calls[1].map(({ station: s }) => [s, this.stops.push({ name: s.name, nameTa: s.nameTa, x: s.x, z: s.z, kind: METRO, station: s, calls: [] }) - 1]));
      for (const dir of [1, -1] as const) {
        const calls = t.calls[dir];
        const leaves = t.trips.flat().filter((r) => r.dir === dir).map((r) => r.dep).sort((a, b) => a - b);
        this.routes.push({ kind: METRO, name: t.line.name, dir, stops: calls.map((c) => at.get(c.station)!), arrive: calls.map((c) => c.arrive), depart: calls.map((c) => c.depart), leaves: [{ days: 3, at: leaves }], works: [], stages: null });
      }
    }
    this.routes.forEach((r, n) => r.stops.forEach((s, i) => this.stops[s].calls.push([n, i])));
    this.stops.forEach((s, i) => {
      const key = `${Math.floor(s.x / CELL)},${Math.floor(s.z / CELL)}`;
      const cell = this.grid.get(key);
      if (cell) cell.push(i);
      else this.grid.set(key, [i]);
    });
  }

  /** Each pair of close neighbours on a bus route, once: together they show the main streets. */
  streets(): [Stop, Stop][] {
    const seen = new Set<number>();
    const out: [Stop, Stop][] = [];
    for (const r of this.routes) {
      if (r.kind !== BUS) continue;
      for (let i = 1; i < r.stops.length; i++) {
        const [a, b] = [r.stops[i - 1], r.stops[i]].sort((x, y) => x - y);
        const key = a * this.stops.length + b;
        if (seen.has(key)) continue;
        seen.add(key);
        // Farther apart, the straight line would cross places with no street.
        if (Math.hypot(this.stops[a].x - this.stops[b].x, this.stops[a].z - this.stops[b].z) > 1500) continue;
        out.push([this.stops[a], this.stops[b]]);
      }
    }
    return out;
  }

  private around(p: Point, metres: number): [number, Hop][] {
    const out: [number, Hop][] = [];
    for (let i = Math.floor((p.x - metres) / CELL); i <= Math.floor((p.x + metres) / CELL); i++)
      for (let j = Math.floor((p.z - metres) / CELL); j <= Math.floor((p.z + metres) / CELL); j++)
        for (const s of this.grid.get(`${i},${j}`) ?? []) if (Math.hypot(this.stops[s].x - p.x, this.stops[s].z - p.z) <= metres) out.push([s, hop(p, this.stops[s])]);
    return out;
  }

  /** Stops within a walk of a place, or else the nearest few, by auto. Those of one kind only, if asked. */
  private reach(p: Point, only: Kind | null): [number, Hop][] {
    const fits = (i: number) => only === null || this.stops[i].kind === only;
    const all = this.around(p, FAR_WALK).filter(([i, h]) => h.walk && fits(i));
    if (all.length) return all;
    return this.stops.map((s, i): [number, Hop] => [i, hop(p, s)]).filter(([i]) => fits(i)).sort((a, b) => a[1].metres - b[1].metres).slice(0, 5);
  }

  private changes(s: number): [number, Hop][] {
    let all = this.near.get(s);
    if (!all) this.near.set(s, (all = this.around(this.stops[s], CHANGE_M).filter(([o]) => o !== s)));
    return all;
  }

  /** The start time of the first run that leaves stop i of a route at or after `time`; or, looking back, of the last that reaches it by then. */
  run(r: Route, i: number, time: number, day: number, back = false): number {
    let best = back ? -Infinity : Infinity;
    // Yesterday's late buses are still out after midnight, and tomorrow's early ones may be next.
    for (const d of [-1, 0, 1]) {
      const bit = (day + d + 7) % 7 === 0 ? 2 : 1;
      const want = time - (back ? r.arrive : r.depart)[i] - d * DAY;
      for (const { days, at } of r.leaves) {
        if (!(days & bit)) continue;
        let [a, b] = [0, at.length];
        while (a < b) {
          const m = (a + b) >> 1;
          if (back ? at[m] <= want : at[m] < want) a = m + 1;
          else b = m;
        }
        if (back ? a > 0 : a < at.length) best = back ? Math.max(best, at[a - 1] + d * DAY) : Math.min(best, at[a] + d * DAY);
      }
    }
    return best;
  }

  /** Earliest arrival with one ride, two, and so on (the RAPTOR method). `care` makes every walk count as longer. */
  private search(from: [number, Hop][], to: Map<number, Hop>, time: number, day: number, care: number, only: Kind | null): Step[][] {
    const n = this.stops.length;
    const cost = (h: Hop, a: number, b: number) => h.seconds * care + DOOR[a] + DOOR[b];
    /** When someone can be standing at each stop, ready to board. */
    let ready = new Float64Array(n).fill(Infinity);
    /** The same, over any number of rides so far. */
    const best = new Float64Array(n).fill(Infinity);
    const off = new Float64Array(n).fill(Infinity);
    let goal = Infinity;
    let marked = new Set<number>();
    for (const [s, h] of from) {
      ready[s] = best[s] = time + cost(h, 0, this.stops[s].kind);
      marked.add(s);
    }
    const rides: (Step | undefined)[][] = [];
    /** The stop each boarding stop was walked to from, per round. */
    const walked: Int32Array[] = [new Int32Array(n).fill(-1)];
    const found: Step[][] = [];
    for (let k = 0; k < RIDES && marked.size; k++) {
      const queue = new Map<number, number>();
      for (const s of marked) for (const [r, i] of this.stops[s].calls) if ((only === null || this.routes[r].kind === only) && i < (queue.get(r) ?? Infinity)) queue.set(r, i);
      const ride: (Step | undefined)[] = [];
      const got = new Set<number>();
      for (const [n, first] of queue) {
        const r = this.routes[n];
        let start = Infinity;
        let on = -1;
        for (let i = first; i < r.stops.length; i++) {
          const s = r.stops[i];
          const t = start + r.arrive[i];
          if (t < Math.min(off[s], goal)) {
            off[s] = t;
            ride[s] = { route: n, start, on, off: i, before: walked[k][r.stops[on]] };
            got.add(s);
          }
          if (marked.has(s) && ready[s] < start + r.depart[i]) {
            const next = this.run(r, i, ready[s], day);
            if (next < start) [start, on] = [next, i];
          }
        }
      }
      rides.push(ride);
      const next = new Float64Array(n).fill(Infinity);
      const foot = new Int32Array(n).fill(-1);
      const onto = new Set<number>();
      let last = -1;
      for (const s of got) {
        const h = to.get(s);
        const t = h ? off[s] + cost(h, this.stops[s].kind, 0) : Infinity;
        if (t < goal) [goal, last] = [t, s];
        const stand = (o: number, at: number) => {
          if (at >= Math.min(best[o], goal)) return;
          best[o] = next[o] = at;
          foot[o] = s;
          onto.add(o);
        };
        stand(s, off[s] + SPARE);
        for (const [o, w] of this.changes(s)) stand(o, off[s] + SPARE + cost(w, this.stops[s].kind, this.stops[o].kind));
      }
      if (last >= 0) {
        const steps: Step[] = [];
        for (let [s, i] = [last, k]; i >= 0; i--) {
          const step = rides[i][s]!;
          steps.unshift(step);
          s = step.before;
        }
        found.push(steps);
      }
      walked.push(foot);
      ready = next;
      marked = onto;
    }
    return found;
  }

  /** A way found, with its real walking times and no needless waiting. */
  private journey(steps: Step[], from: Map<number, Hop>, to: Map<number, Hop>, day: number): Journey {
    const legs: Leg[] = [];
    let last = Infinity;
    for (let i = steps.length - 1; i >= 0; i--) {
      const { route, on, off, start } = steps[i];
      const r = this.routes[route];
      // Leave as late as still catches what comes next.
      const begin = last === Infinity ? start : Math.max(start, this.run(r, off, last, day, true));
      const [a, b] = [r.stops[on], r.stops[off]];
      const before = steps[i - 1] && this.routes[steps[i - 1].route].stops[steps[i - 1].off];
      const walk = before === undefined ? from.get(a)! : hop(this.stops[before], this.stops[a]);
      const leave = begin + r.depart[on];
      legs.unshift({ kind: r.kind, name: r.name, dir: r.dir, from: this.stops[a], to: this.stops[b], end: this.stops[r.stops[r.stops.length - 1]], stops: r.stops.slice(on, off + 1).map((s) => this.stops[s]), leave, arrive: begin + r.arrive[off], fare: r.stages && busFare(r.stages[on], r.stages[off]), works: r.works, walk });
      if (before !== undefined) last = leave - SPARE - (before === a ? 0 : walk.seconds + DOOR[this.stops[before].kind] + DOOR[r.kind]);
    }
    const [first, final] = [legs[0], legs[legs.length - 1]];
    const end = to.get(this.stops.indexOf(final.to))!;
    let metroFare = 0;
    for (let i = 0; i < legs.length; i++) {
      if (legs[i].kind !== METRO) continue;
      // One ticket covers a change between lines at the same station.
      let j = i;
      while (legs[j + 1]?.kind === METRO && legs[j + 1].from.station!.id === legs[j].to.station!.id) j++;
      metroFare += planTrip(this.net, legs[i].from.station!.id, legs[j].to.station!.id)?.fare ?? 0;
      i = j;
    }
    const buses = legs.filter((l) => l.kind === BUS).map((l) => l.fare);
    const total = (kind: keyof BusFare) => buses.reduce((n, f) => n + f![kind], 0);
    return {
      legs, end, metroFare,
      busFare: buses.length && buses.every((f) => f) ? { ordinary: total("ordinary"), deluxe: total("deluxe") } : null,
      leave: first.leave - first.walk.seconds - DOOR[first.kind],
      arrive: final.arrive + end.seconds + DOOR[final.kind],
      walk: [...legs.map((l) => l.walk), end].reduce((n, h) => n + (h.walk ? h.metres : 0), 0),
    };
  }

  /** The next runs between the two stops of a leg, by any route of its kind that calls at both. */
  departures({ kind, from, to }: Leg, time: number, day: number, most = 4): { name: string; leave: number }[] {
    const b = this.stops.indexOf(to);
    const out = from.calls.flatMap(([n, i]) => {
      const r = this.routes[n];
      if (r.kind !== kind || r.stops.indexOf(b, i + 1) < 0) return [];
      const found: { name: string; leave: number }[] = [];
      for (let t = time; found.length < most; ) {
        const leave = this.run(r, i, t, day) + r.depart[i];
        if (leave === Infinity) break;
        found.push({ name: r.name, leave });
        t = leave + 1;
      }
      return found;
    });
    const seen = new Set<string>();
    return out.sort((x, y) => x.leave - y.leave).filter((d) => !seen.has(`${d.name}${d.leave}`) && seen.add(`${d.name}${d.leave}`)).slice(0, most);
  }

  /** The quickest way between two places, and the one with the fewest changes and least walking. `day` is 0 for Sunday. `only` keeps to one kind of travel. */
  plan(a: Point, b: Point, time: number, day: number, only: Kind | null = null): Plan {
    const direct = hop(a, b);
    const [from, to] = [this.reach(a, only), this.reach(b, only)];
    const [starts, ends] = [new Map(from), new Map(to)];
    const all = [1, EASY].flatMap((care) => this.search(from, ends, time, day, care, only)).map((s) => this.journey(s, starts, ends, day));
    const least = (cost: (j: Journey) => number) => all.reduce<Journey | null>((m, j) => (!m || cost(j) < cost(m) ? j : m), null);
    const autos = (j: Journey) => [j.legs[0].walk, j.end].filter((h) => !h.walk).length;
    // Three minutes sooner is not worth another change.
    const fastest = least((j) => j.arrive + 180 * j.legs.length);
    const easiest = least((j) => j.arrive + CHANGE_COST * (j.legs.length + autos(j)) + 1.5 * (j.walk / 1.25));
    if (!fastest || (direct.walk && time + direct.seconds <= fastest.arrive)) return { direct, fastest: null, easiest: null };
    return { direct, fastest, easiest };
  }
}
