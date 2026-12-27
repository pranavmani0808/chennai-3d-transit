import type { Line, Station } from "./network.ts";

export const VMAX = 22.2;
export const ACCEL = 1.0;
export const DECEL = 1.1;
export const DWELL = 30;
export const TURNAROUND = 150;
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

/** One line's timetable. Every position is a pure function of the time of day. */
export class LineTimetable {
  readonly line: Line;
  /** Calls in each direction: [towards the last station, back to the first]. */
  readonly calls: Record<Direction, Call[]>;
  readonly runTime: number;
  readonly cycle: number;
  readonly fleet: number;
  readonly turn: number;
  readonly trains: TrainState[];
  private readonly m: Motion = { s: 0, v: 0, a: 0 };
  private readonly reverseTime = legTime(REVERSE_M, REVERSE_VMAX);

  constructor(line: Line) {
    this.line = line;
    const stops = line.stations.filter((s) => s.stop);
    this.calls = { 1: callsFor(stops), [-1]: callsFor([...stops].reverse()) } as Record<Direction, Call[]>;
    this.runTime = this.calls[1][stops.length - 1].arrive;
    // Round the round trip up to whole headways; the slack is spent turning round.
    this.fleet = Math.ceil((2 * (this.runTime + TURNAROUND)) / line.headway);
    this.cycle = this.fleet * line.headway;
    this.turn = this.cycle / 2 - this.runTime;
    const first = stops[0];
    const last = stops[stops.length - 1];
    this.trains = Array.from({ length: this.fleet }, (_, i) => ({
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
    const half = this.cycle / 2;
    const since = time - SERVICE_START - i * this.line.headway;
    const k = Math.floor(since / half);
    const u = since - k * half;
    const departed = time - u;
    const inService = (dep: number) => dep >= SERVICE_START - 1e-6 && dep <= SERVICE_END + 1e-6;
    const dir: Direction = k % 2 === 0 ? 1 : -1;
    if (u < this.runTime) {
      if (!inService(departed)) return false;
      this.onRun(t, dir, u);
      return true;
    }
    // Turning round: shown until it reaches the siding, and again once a next trip is due.
    const w = u - this.runTime;
    const leaving = departed + half;
    if (w < this.turn / 2 ? !inService(departed) : !inService(leaving)) return false;
    this.onTurn(t, dir, w);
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
  private onTurn(t: TrainState, dir: Direction, w: number) {
    const back = -dir as Direction;
    const end = this.calls[dir][this.calls[dir].length - 1].station;
    const wait = this.turn - w;
    const R = this.reverseTime;
    t.crossing = false;
    if (w < DWELL) {
      this.route(t, dir);
      this.halt(t, end.d, "stopped", doorAt(w, DWELL));
      t.last = t.next = end;
      t.nextIn = t.endIn = 0;
      t.since = this.runTime + w;
      return;
    }
    this.route(t, back);
    t.last = end;
    t.next = this.calls[back][1].station;
    t.nextIn = wait + this.calls[back][1].arrive;
    t.endIn = wait + this.runTime;
    t.since = -wait;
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
    const h = this.line.headway;
    const first = dir === 1 ? 0 : this.cycle / 2;
    const n0 = -Math.floor(first / h);
    // Last night's trains can still be running after midnight.
    for (const day of [-DAY, 0, DAY])
      for (let n = Math.max(n0, Math.ceil((time - day - call.depart - SERVICE_START - first) / h)); out.length < count; n++) {
        const dep = SERVICE_START + first + n * h;
        if (dep > SERVICE_END) break;
        out.push({ began: day + dep, arrive: day + dep + call.arrive, depart: day + dep + call.depart, train: this.trains[((n % this.fleet) + this.fleet) % this.fleet] });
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
