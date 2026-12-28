import type { Line, Station } from "./network.ts";
import { DWELL, legMotion, legTime, SERVICE_END, SERVICE_START, TURNAROUND, type Direction, type LineTimetable } from "./timetable.ts";

/** Shortest time between one train leaving a platform and the next one reaching it (s). */
export const GAP = 90;
/** A late train waits only this long at a platform, to catch up (s). */
export const QUICK = 20;
/** A train this late counts as late (s). */
export const LATE = 60;

/** Keep a train at the first platform it would leave after `at`, for this much longer. */
export interface Hold {
  train: string;
  at: number;
  seconds: number;
}
/** Trains that set off towards a station between these times pass it without stopping. */
export interface Closure {
  station: string;
  from: number;
  to: number;
}
export interface Disruption {
  holds: Hold[];
  closures: Closure[];
}

export interface Stop {
  station: Station;
  arrive: number;
  depart: number;
  /** What the timetable says. */
  dueArrive: number;
  dueDepart: number;
}
export interface PlayedTrip {
  dir: Direction;
  due: number;
  stops: Stop[];
}
export interface Played {
  line: Line;
  /** Each train's trips for the day, by train id. */
  trains: Map<string, PlayedTrip[]>;
}

export interface Spot {
  id: string;
  line: Line;
  dir: Direction;
  d: number;
  /** Seconds behind the timetable. */
  late: number;
  to: Station;
  /** The station it is at, or null while it moves. */
  at: Station | null;
  next: Station;
}

/**
 * One line's whole day with these disruptions. Trains keep their order and wait at a platform until the next one is clear,
 * never leave early, and make up time by shorter stops, turning round faster or passing closed stations.
 * shortcut: the sidings beyond each end hold any number of trains, limit them when long blockages matter.
 */
export function play(table: LineTimetable, { holds, closures }: Disruption): Played {
  const { line } = table;
  const half = table.cycle / 2;
  const queue: { id: string; dir: Direction; due: number }[] = [];
  table.trains.forEach((t, i) => {
    for (let k = -1; ; k++) {
      const due = SERVICE_START + i * line.headway + k * half;
      if (due > SERVICE_END) break;
      if (due >= SERVICE_START) queue.push({ id: t.id, dir: k % 2 === 0 ? 1 : -1, due });
    }
  });
  queue.sort((a, b) => a.due - b.due);

  const trains = new Map<string, PlayedTrip[]>();
  /** When the train ahead cleared each station, by direction. */
  const clear: Record<Direction, Map<Station, number>> = { 1: new Map(), [-1]: new Map() } as Record<Direction, Map<Station, number>>;
  const waiting = new Map<string, Hold[]>();
  for (const h of [...holds].sort((a, b) => a.at - b.at)) waiting.set(h.train, [...(waiting.get(h.train) ?? []), h]);

  for (const { id, dir, due } of queue) {
    const calls = table.calls[dir];
    const mine = trains.get(id) ?? [];
    trains.set(id, mine);
    const before = mine.at(-1)?.stops.at(-1);
    const stops: Stop[] = [];
    const passed = new Map<Station, number>();
    let arrive = before ? Math.max(due - DWELL, before.arrive + TURNAROUND - DWELL) : due - DWELL;
    for (let j = 0; ; ) {
      const here = calls[j].station;
      const stop: Stop = { station: here, arrive, depart: arrive + (j ? QUICK : DWELL), dueArrive: j ? due + calls[j].arrive : due - DWELL, dueDepart: due + calls[j].depart };
      stops.push(stop);
      if (j === calls.length - 1) {
        stop.dueDepart = stop.dueArrive + DWELL;
        passed.set(here, stop.depart);
        break;
      }
      stop.depart = Math.max(stop.depart, stop.dueDepart);
      const held = waiting.get(id);
      while (held?.length && stop.depart >= held[0].at) stop.depart += held.shift()!.seconds;
      // Where it stops next, and when the way there is free.
      let to = j + 1;
      while (to < calls.length - 1 && closures.some((c) => c.station === calls[to].station.id && stop.depart >= c.from && stop.depart < c.to)) to++;
      const way = Math.abs(calls[to].station.d - here.d);
      const time = legTime(way);
      const part = (s: Station) => (time * Math.abs(s.d - here.d)) / way;
      for (let n = j + 1; n <= to; n++) stop.depart = Math.max(stop.depart, (clear[dir].get(calls[n].station) ?? -Infinity) + GAP - part(calls[n].station));
      for (let n = j + 1; n < to; n++) passed.set(calls[n].station, stop.depart + part(calls[n].station));
      passed.set(here, stop.depart);
      arrive = stop.depart + time;
      j = to;
    }
    clear[dir] = passed;
    mine.push({ dir, due, stops });
  }
  return { line, trains };
}

/** Where every train is at a time, and how late. */
export function spots({ line, trains }: Played, time: number): Spot[] {
  const out: Spot[] = [];
  for (const [id, trips] of trains) {
    const i = trips.findLastIndex((t) => time >= t.stops[0].arrive);
    if (i < 0) continue;
    const { dir, stops } = trips[i];
    const j = stops.findLastIndex((s) => time >= s.arrive);
    const [s, next] = [stops[j], stops[j + 1]];
    const to = stops[stops.length - 1].station;
    if (!next) {
      const after = trips[i + 1];
      if (!after && time > s.depart) continue;
      // Turning round. It is late once its next trip should have left.
      out.push({ id, line, dir: after && time > s.depart ? after.dir : dir, d: s.station.d, late: Math.max(0, s.arrive - s.dueArrive - (time > s.depart ? Infinity : 0), after ? time - after.due : 0), to: after && time > s.depart ? after.stops.at(-1)!.station : to, at: s.station, next: after?.stops[1].station ?? to });
    } else if (time < s.depart) out.push({ id, line, dir, d: s.station.d, late: Math.max(0, s.arrive - s.dueArrive, time - s.dueDepart), to, at: s.station, next: next.station });
    else out.push({ id, line, dir, d: s.station.d + dir * legMotion(Math.abs(next.station.d - s.station.d), time - s.depart, { s: 0, v: 0, a: 0 }).s, late: Math.max(0, s.depart - s.dueDepart), to, at: null, next: next.station });
  }
  return out;
}

/** How far the delay will spread from now on: which trains it reaches, the worst, and when the last one is back on time. */
export function outlook(days: Played[], time: number): { trains: { id: string; line: Line; late: number }[]; clear: number } {
  let clear = 0;
  const trains: { id: string; line: Line; late: number }[] = [];
  for (const { line, trains: all } of days)
    for (const [id, trips] of all) {
      let worst = 0;
      for (const { stops } of trips)
        for (const s of stops) {
          const late = Math.max(s.arrive - s.dueArrive, s.depart - s.dueDepart);
          if (s.depart < time || late < LATE) continue;
          worst = Math.max(worst, late);
          clear = Math.max(clear, s.depart);
        }
      if (worst) trains.push({ id, line, late: worst });
    }
  return { trains: trains.sort((a, b) => b.late - a.late), clear };
}
