import { Path, type Point, type Spot } from "./path.ts";

/** What pipeline/build_paths.py writes. Minutes are given as the steps between them. */
export interface LocalJson {
  stops: [name: string, x: number, z: number][];
  /** Stops, minutes after the first, then for each set of days (1 Monday to Saturday, 2 Sunday, 3 all) the minutes after midnight it leaves. */
  routes: [stops: number[], minutes: number[], leaves: [days: number, at: number[]][]][];
}

/** What pipeline/build_near.py writes about the railway. Rows of numbers are steps, in `unit` metres. */
export interface RailJson {
  unit: number;
  /** Every track: 1 for a running line, 0 for a siding; then its points with their heights. */
  tracks: [main: number, points: number[]][];
  /** One for each stop, in the same order. */
  stations: [x: number, z: number, nameTa: string, nameHi: string, code: string][];
  /** Its station, 1 if it is on the map or 0 for a usual one, its height, and cuts across it: the middle and half the width. */
  platforms: [station: number, real: number, y: number, cuts: number[]][];
  /** Ways along the tracks from one stop to the next, and for every route the ways it takes. */
  hops: number[][];
  orders: number[][];
  signals: [x: number, z: number, y: number, yaw: number][];
  /** Buildings of the map over tracks and platforms, by the steps between their OpenStreetMap numbers. */
  covers: number[];
  /** For every hop, a signal and the metres to it, and so on. */
  passed: number[][];
}

/** Points from a row of steps. */
export function steps<T extends number[]>(row: number[], each: number, unit: number): T[] {
  const at = new Array<number>(each).fill(0);
  return Array.from({ length: row.length / each }, (_, i) => at.map((_, k) => (at[k] += row[i * each + k]) * unit) as T);
}

export interface LocalStop {
  name: string;
  x: number;
  z: number;
}

/** How the trains look, after photos. The timetable does not say which kind runs. */
export const TRAIN_LOOKS = ["purple", "grey", "green", "ac"] as const;
export type TrainLook = (typeof TRAIN_LOOKS)[number];

/** A suburban train on its way, by the timetable. */
export interface LocalTrain {
  id: string;
  stops: LocalStop[];
  /** Along its track, from where it last set off or turned back. */
  path: Path;
  d: number;
  spot: Spot;
  /** The next stop, and the seconds until it gets there. 0 while it stands at one. */
  next: number;
  nextIn: number;
  /** Seconds since it left its first stop, and how long after that it is at each. */
  since: number;
  at: number[];
  coaches: number;
  look: TrainLook;
}

export interface Signal extends Spot {
  /** The one after it on the same track. */
  next: Signal | null;
  /** A train is between it and the next one. */
  busy: boolean;
}

interface Run {
  stops: LocalStop[];
  ids: number[];
  /** Seconds after the first stop. */
  at: number[];
  leaves: [days: number, at: number[]][];
  track: Track;
}

interface Track {
  /** One, or more where the train turns back on the way. */
  legs: { path: Path; from: number }[];
  /** Metres along it to each stop, and to each signal. */
  at: number[];
  signals: { signal: Signal; at: number }[];
}

const DAY = 86400;
/** The most a train averages between two stops (m/s). */
const QUICK = 26;
/** The part of each hop spent gathering speed, and again slowing down. */
const RAMP = 0.2;
/** How long a train stands at a stop; the timetable has only whole minutes (s). */
const STAND = 25;
/** Coaches are this far apart (m). Southern Railway runs 12 on the suburban lines; the raised line to Velachery has 9. */
export const PITCH = 21.3;
const RAISED = "Velachery";

/** Every suburban train, moved along the real tracks by its timetable. */
export class LocalTrains {
  readonly running: LocalTrain[] = [];
  readonly signals: Signal[];
  readonly stops: LocalStop[];
  private readonly runs: Run[];

  constructor(json: LocalJson, rail: RailJson) {
    this.stops = json.stops.map(([name, x, z]) => ({ name, x, z }));
    this.signals = rail.signals.map(([x, z, y, yaw]) => ({ x, z, y, yaw, next: null, busy: false }));
    const hops = rail.hops.map((h) => steps<[number, number, number]>(h, 3, rail.unit));
    const known = new Map<string, Track>();
    this.runs = json.routes.map(([seq, mins, leaves], r) => {
      const key = seq.join();
      let track = known.get(key);
      if (!track) known.set(key, (track = this.track(rail.orders[r], hops, rail.passed)));
      const at = sum(mins).map((m) => m * 60);
      // Whole minutes leave too little time for some hops: a train is a little late there and catches up on the next ones.
      for (let i = 1; i < at.length; i++) at[i] = Math.max(at[i], at[i - 1] + (track.at[i] - track.at[i - 1]) / QUICK + STAND);
      return { ids: seq, stops: seq.map((i) => this.stops[i]), at, track, leaves: leaves.map(([days, t]) => [days, sum(t).map((m) => m * 60)]) };
    });
  }

  private track(order: number[], hops: Point[][], passed: number[][]): Track {
    const at = [0];
    const legs: Track["legs"] = [];
    const signals: Track["signals"] = [];
    let points: Point[] = [hops[order[0]][0]];
    let [far, from] = [0, 0];
    for (const h of order) {
      const start = far;
      for (const q of hops[h].slice(1)) {
        const [o, p] = [points[points.length - 2], points[points.length - 1]];
        const long = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!long) continue;
        if (o && (p[0] - o[0]) * (q[0] - p[0]) + (p[1] - o[1]) * (q[1] - p[1]) < 0) {
          // It turns back here.
          legs.push({ path: new Path(points), from });
          [points, from] = [[p], far];
        }
        points.push(q);
        far += long;
      }
      at.push(far);
      for (let i = 0; i < passed[h].length; i += 2) signals.push({ signal: this.signals[passed[h][i]], at: start + passed[h][i + 1] });
    }
    legs.push({ path: new Path(points), from });
    signals.forEach((s, i) => i && (signals[i - 1].signal.next = s.signal));
    return { legs, at, signals };
  }

  /** Put every train where it is at this time of a day of the week, 0 for Sunday. */
  update(time: number, day: number): void {
    this.running.length = 0;
    for (const s of this.signals) s.busy = false;
    this.each(time, day, (run, r, leave, now) => {
      if (now >= 0 && now < run.at[run.at.length - 1]) this.running.push(this.place(run, `${r}-${leave}`, now));
    });
  }

  /** The way along the tracks through these stops, if a train calls at them one after another. */
  way(stops: { x: number; z: number }[]): Point[] | null {
    const want = stops.map((s) => this.stops.findIndex((o) => o.x === s.x && o.z === s.z)).join();
    for (const { ids, track } of this.runs)
      for (let i = 0; i + stops.length <= ids.length; i++) {
        if (ids.slice(i, i + stops.length).join() !== want) continue;
        const [a, b] = [track.at[i], track.at[i + stops.length - 1]];
        return track.legs.flatMap(({ path, from }) => (from < b && from + path.length > a ? path.cut(Math.max(0, a - from), Math.min(path.length, b - from)) : []));
      }
    return null;
  }

  /** The next trains to leave a stop: where from and to, and in how many seconds. */
  leaving(stop: number, time: number, day: number, most = 4): { from: LocalStop; to: LocalStop; wait: number }[] {
    const out: { from: LocalStop; to: LocalStop; wait: number }[] = [];
    this.each(time, day, (run, _r, _leave, now) => {
      const i = run.ids.indexOf(stop);
      if (i < 0 || i === run.ids.length - 1) return;
      const wait = run.at[i] - now;
      if (wait >= 0 && wait < 3 * 3600) out.push({ from: run.stops[0], to: run.stops[run.stops.length - 1], wait });
    });
    return out.sort((a, b) => a.wait - b.wait).slice(0, most);
  }

  private each(time: number, day: number, see: (run: Run, r: number, leave: number, now: number) => void): void {
    this.runs.forEach((run, r) => {
      for (const [days, at] of run.leaves)
        for (const leave of at) {
          // One that left before midnight is still on yesterday's timetable.
          if (days & (day === 0 ? 2 : 1)) see(run, r, leave, time - leave);
          if (days & (day === 1 ? 2 : 1)) see(run, r, leave, time + DAY - leave);
        }
    });
  }

  private place(run: Run, id: string, now: number): LocalTrain {
    const { track } = run;
    let i = 1;
    while (i < run.at.length - 1 && run.at[i] <= now) i++;
    const [leave, due] = [run.at[i - 1], run.at[i]];
    const travel = Math.max(1, (due - leave) * 0.6, due - leave - STAND);
    const u = Math.min(1, (now - leave) / travel);
    const d = track.at[i - 1] + (track.at[i] - track.at[i - 1]) * ease(u);
    const leg = track.legs.findLast((l) => l.from <= d)!;
    const coaches = run.stops.some((s) => s.name === RAISED) ? 9 : 12;
    // From the signal behind its last coach to the one it passed last.
    const half = (coaches * PITCH) / 2;
    const { signals } = track;
    const passed = (at: number) => signals.findLastIndex((s) => s.at <= at);
    for (let k = Math.max(0, passed(d - half)); k <= passed(d + half); k++) signals[k].signal.busy = true;
    let hash = 0;
    for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    return { id, stops: run.stops, path: leg.path, d: d - leg.from, spot: leg.path.spot(d - leg.from), next: i, nextIn: Math.max(0, travel - (now - leave)), since: now, at: run.at, coaches, look: TRAIN_LOOKS[hash % 3] };
  }
}

function ease(u: number): number {
  const v = 1 / (1 - RAMP);
  return u < RAMP ? (v * u * u) / (2 * RAMP) : u > 1 - RAMP ? 1 - (v * (1 - u) ** 2) / (2 * RAMP) : v * (u - RAMP / 2);
}

function sum(steps: number[]): number[] {
  let n = 0;
  return steps.map((s) => (n += s));
}
