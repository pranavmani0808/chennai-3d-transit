import type { Line, Service, Station } from "./network.ts";

export const VMAX = 22.2;
export const ACCEL = 1.0;
export const DECEL = 1.1;
export const DWELL = 30;
export const TURNAROUND = 130;
/** The hours most trains run, for the clock and the control room. Each line has its own first and last trains. */
export const SERVICE_START = 5 * 3600;
export const SERVICE_END = 23 * 3600;
const DAY = 86400;

/** Reversing beyond a terminus: how far the train's centre goes, and where it changes track. */
export const REVERSE_M = 185;
export const CROSSOVER: readonly [number, number] = [60, 135];
const REVERSE_VMAX = 8;

interface Motion {
  s: number;
  v: number;
  a: number;
}

/** Time to cover `length` from rest to rest. */
export function legTime(length: number, vmax = VMAX): number {
  const v = Math.min(vmax, Math.sqrt((2 * length * ACCEL * DECEL) / (ACCEL + DECEL)));
  return length / v + v / (2 * ACCEL) + v / (2 * DECEL);
}

/** Position, speed and acceleration t seconds into a rest-to-rest run. */
export function legMotion(length: number, t: number, out: Motion, vmax = VMAX): Motion {
  const v = Math.min(vmax, Math.sqrt((2 * length * ACCEL * DECEL) / (ACCEL + DECEL)));
  const total = length / v + v / (2 * ACCEL) + v / (2 * DECEL);
  const left = total - t;
  if (t <= 0 || left <= 0) {
    out.s = t <= 0 ? 0 : length;
    out.v = out.a = 0;
  } else if (t < v / ACCEL) {
    out.s = (ACCEL * t * t) / 2;
    out.v = ACCEL * t;
    out.a = ACCEL;
  } else if (left < v / DECEL) {
    out.s = length - (DECEL * left * left) / 2;
    out.v = DECEL * left;
    out.a = -DECEL;
  } else {
    out.s = (v * v) / (2 * ACCEL) + v * (t - v / ACCEL);
    out.v = v;
    out.a = 0;
  }
  return out;
}

export type Direction = 1 | -1;

export interface Call {
  station: Station;
  /** Seconds after leaving the first station. */
  arrive: number;
  depart: number;
}

/** One train's trip, as seen from a station. Times are seconds after midnight. */
export interface Run {
  /** When it leaves its first station. */
  began: number;
  arrive: number;
  depart: number;
  train: TrainState;
}

export interface TrainState {
  id: string;
  line: Line;
  running: boolean;
  dir: Direction;
  /** Alignment distance of the train's centre (m). */
  d: number;
  /** m/s along the direction of increasing distance (negative when heading back). */
  v: number;
  /** m/s² along the direction of travel. */
  a: number;
  phase: "moving" | "stopped" | "turning";
  /** 0 closed, 1 open. */
  door: number;
  /** Changing tracks beyond the last station. */
  crossing: boolean;
  from: Station;
  to: Station;
  /** Station it is at or last left, and the next one it stops at. */
  last: Station;
  next: Station;
  nextIn: number;
  endIn: number;
  /** Seconds since this trip left its first station; negative before it does. */
  since: number;
}

export interface Trip {
  dir: Direction;
  /** When it leaves its first station (s after midnight). */
  dep: number;
  /** The train waits in the depot, not beyond the platform, until this trip. */
  parked: boolean;
}

const clock = (s: string): number => Number(s.slice(0, 2)) * 3600 + Number(s.slice(3)) * 60;

/** One direction's departures: the first train, then every so many minutes for that hour, then the last train. */
function departures({ first, last, every }: Service, side: 0 | 1): number[] {
  const end = clock(last[side]);
  const out: number[] = [];
  for (let t = clock(first[side]); t < end - 60; t += every.find(([hour]) => t < hour * 3600)![1] * 60) out.push(t);
  return [...out, end];
}

/** One line's timetable. Every position is a pure function of the time of day. */
export class LineTimetable {
  readonly line: Line;
  /** Calls in each direction: [towards the last station, back to the first]. */
  readonly calls: Record<Direction, Call[]>;
  readonly runTime: number;
  readonly trains: TrainState[];
  /** Each train's trips for the day, in the order of `trains`. */
  readonly trips: Trip[][] = [];
  private readonly leaves: Record<Direction, { dep: number; train: number }[]> = { 1: [], [-1]: [] } as unknown as Record<Direction, { dep: number; train: number }[]>;
  private readonly m: Motion = { s: 0, v: 0, a: 0 };
  private readonly reverseTime = legTime(REVERSE_M, REVERSE_VMAX);

  constructor(line: Line, day: "week" | "sunday" = "week") {
    this.line = line;
    const stops = line.stations.filter((s) => s.stop);
    this.calls = { 1: callsFor(stops), [-1]: callsFor([...stops].reverse()) } as Record<Direction, Call[]>;
    this.runTime = this.calls[1][stops.length - 1].arrive;
    const due = ([1, -1] as const).flatMap((dir) => departures(line.service[day], dir === 1 ? 0 : 1).map((dep) => ({ dep, dir }))).sort((a, b) => a.dep - b.dep);
    for (const { dep, dir } of due) {
      // The train that came in last goes out again. Any that were ready before it go to the depot until they are needed.
      const ready = this.trips.map((t, train) => ({ train, at: t.at(-1)!.dep + this.runTime, dir: t.at(-1)!.dir })).filter((t) => t.dir !== dir && t.at + TURNAROUND <= dep).sort((a, b) => b.at - a.at);
      const before = this.leaves[dir].at(-1)?.dep ?? -Infinity;
      const train = ready[0]?.train ?? this.trips.push([]) - 1;
      this.trips[train].push({ dir, dep, parked: !ready.length || ready[0].at + TURNAROUND <= before });
      this.leaves[dir].push({ dep, train });
    }
    const first = stops[0];
    const last = stops[stops.length - 1];
    this.trains = this.trips.map((_, i) => ({
      id: `${line.name.split(" ")[0]} ${String(i + 1).padStart(2, "0")}`,
      line, running: false, dir: 1, d: first.d, v: 0, a: 0, phase: "stopped", door: 0, crossing: false,
      from: first, to: last, last: first, next: last, nextIn: 0, endIn: 0, since: 0,
    }));
  }

  /** Move every train to its place at `time` seconds after midnight. */
  update(time: number): void {
    for (let i = 0; i < this.trains.length; i++) {
      const t = this.trains[i];
      // Trips that left before midnight are still on the previous day's timetable.
      t.running = this.place(t, i, time) || this.place(t, i, time + DAY);
    }
  }

  private place(t: TrainState, i: number, time: number): boolean {
    const trips = this.trips[i];
    const k = trips.findLastIndex((x) => x.dep <= time);
    const now = trips[k];
    if (now && time - now.dep < this.runTime) {
      this.onRun(t, now.dir, time - now.dep);
      return true;
    }
    // Turning round: always shown on the way to the siding and back, and in it unless the train goes to the depot.
    const next = trips[k + 1];
    const w = now ? time - now.dep - this.runTime : Infinity;
    const wait = next ? next.dep - time : Infinity;
    const reach = DWELL + this.reverseTime;
    if (w > reach && wait > reach && (!next || next.parked)) return false;
    this.onTurn(t, now?.dir ?? (-next.dir as Direction), w, next && (!next.parked || wait <= reach) ? wait : Infinity);
    return true;
  }

  private onRun(t: TrainState, dir: Direction, u: number) {
    const calls = this.calls[dir];
    let i = 0;
    while (i < calls.length - 2 && u >= calls[i + 1].arrive) i++;
    // Between call i's arrival and call i+1's arrival.
    const here = calls[i];
    const next = calls[i + 1];
    this.route(t, dir);
    t.last = here.station;
    t.next = next.station;
    t.nextIn = next.arrive - u;
    t.endIn = this.runTime - u;
    t.since = u;
    t.crossing = false;
    const moving = u - here.depart;
    if (moving < 0) {
      this.halt(t, here.station.d, "stopped", doorAt(u - here.arrive, DWELL));
      return;
    }
    const m = legMotion(Math.abs(next.station.d - here.station.d), moving, this.m);
    t.phase = "moving";
    t.door = 0;
    t.d = here.station.d + dir * m.s;
    t.v = dir * m.v;
    t.a = m.a;
  }

  /** Arrive, run into the siding on the other track, change ends, come back and board. */
  private onTurn(t: TrainState, dir: Direction, w: number, wait: number) {
    const back = -dir as Direction;
    const end = this.calls[dir][this.calls[dir].length - 1].station;
    const R = this.reverseTime;
    t.crossing = false;
    // At the platform, or on the way to the depot: this trip has ended and no other is due.
    if (w < DWELL || wait === Infinity) {
      this.route(t, dir);
      if (w < DWELL) this.halt(t, end.d, "stopped", doorAt(w, DWELL));
      t.last = t.next = end;
      t.nextIn = t.endIn = 0;
      t.since = this.runTime + w;
      if (w < DWELL) return;
    } else {
      this.route(t, back);
      t.last = end;
      t.next = this.calls[back][1].station;
      t.nextIn = wait + this.calls[back][1].arrive;
      t.endIn = wait + this.runTime;
      t.since = -wait;
    }
    if (w < DWELL + R) {
      const m = legMotion(REVERSE_M, w - DWELL, this.m, REVERSE_VMAX);
      t.dir = dir;
      t.crossing = true;
      t.phase = "turning";
      t.door = 0;
      t.d = end.d + dir * m.s;
      t.v = dir * m.v;
      t.a = m.a;
    } else if (wait > DWELL + R) {
      this.halt(t, end.d + dir * REVERSE_M, "turning", 0);
    } else if (wait > DWELL) {
      const m = legMotion(REVERSE_M, DWELL + R - wait, this.m, REVERSE_VMAX);
      t.phase = "turning";
      t.door = 0;
      t.d = end.d + dir * (REVERSE_M - m.s);
      t.v = back * m.v;
      t.a = m.a;
    } else this.halt(t, end.d, "stopped", doorAt(DWELL - wait, DWELL));
  }

  private route(t: TrainState, dir: Direction) {
    const calls = this.calls[dir];
    t.dir = dir;
    t.from = calls[0].station;
    t.to = calls[calls.length - 1].station;
  }

  private halt(t: TrainState, d: number, phase: TrainState["phase"], door: number) {
    t.d = d;
    t.v = t.a = 0;
    t.phase = phase;
    t.door = door;
  }

  /** The next trains to leave a station in one direction, soonest first. Past closing time the next day's follow. */
  runs(station: Station, dir: Direction, time: number, count: number): Run[] {
    const calls = this.calls[dir];
    const call = calls.find((c) => c.station === station);
    const out: Run[] = [];
    if (!call || call === calls[calls.length - 1]) return out;
    // Last night's trains can still be running after midnight.
    for (const day of [-DAY, 0, DAY])
      for (const { dep, train } of this.leaves[dir]) {
        if (out.length === count) return out;
        if (day + dep + call.depart >= time) out.push({ began: day + dep, arrive: day + dep + call.arrive, depart: day + dep + call.depart, train: this.trains[train] });
      }
    return out;
  }

  /** Seconds until the next trains reach a station. Zero for one standing there. */
  next(station: Station, dir: Direction, time: number, count: number): number[] {
    return this.runs(station, dir, time, count).map((r) => Math.max(0, r.arrive - time));
  }
}

/** Doors open over 2 s after stopping and close 3 s before leaving. */
function doorAt(since: number, dwell: number): number {
  return Math.max(0, Math.min(1, (since - 1) / 2, (dwell - 1 - since) / 2));
}

function callsFor(stops: Station[]): Call[] {
  const out: Call[] = [{ station: stops[0], arrive: 0, depart: 0 }];
  for (let i = 1; i < stops.length; i++) {
    const arrive = out[i - 1].depart + legTime(Math.abs(stops[i].d - stops[i - 1].d));
    out.push({ station: stops[i], arrive, depart: arrive + DWELL });
  }
  return out;
}
