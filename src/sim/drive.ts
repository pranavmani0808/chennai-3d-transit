import type { LiveBus } from "./bus.ts";
import { busType, type BusType } from "./bustype.ts";
import { Path, type Spot } from "./path.ts";

/** A live bus as last heard from. */
export interface Heard {
  id: string;
  x: number;
  z: number;
  /** Degrees from north. */
  heading: number;
  /** Seconds since its GPS position when it was read. */
  age: number;
  /** MTC's id for the variant it runs. */
  work: string;
  /** How long its whole run takes by the timetable (s), or 0. */
  run: number;
  /** What its data says about it. */
  kinds: LiveBus["kinds"];
}

/** Between reports a bus is moved on for no longer than this (s): after that it waits to be heard from. */
const GUESS = 90;
/** Farther than this from its road (m), a bus is shown just where it said it was. */
const ASTRAY = 120;

interface Driven {
  type: BusType | null;
  spot: Spot;
  road: { path: Path; from: number; speed: number } | null;
  d: number;
  /** When its GPS position was taken (ms). */
  at: number;
}

/** What pipeline/build_paths.py writes for one bus number, by MTC's id for each variant. */
export type PathsJson = Record<string, number[]>;

export function readPaths(json: PathsJson): Map<string, Path> {
  return new Map(Object.entries(json).map(([work, l]) => {
    const sum = [0, 0];
    const flat = l.map((v, i) => (sum[i % 2] += v * 5));
    return [work, new Path(Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]))];
  }));
}

/** Moves live buses along their roads between one GPS report and the next. */
export class Drive {
  readonly buses = new Map<string, Driven>();

  /** New reports, read at `read` (ms). */
  hear(all: Heard[], paths: Map<string, Path>, read: number): void {
    for (const id of this.buses.keys()) if (!all.some((b) => b.id === id)) this.buses.delete(id);
    for (const b of all) {
      const path = paths.get(b.work);
      const near = path?.nearest(b.x, b.z, b.heading);
      const road = path && near && near.off < ASTRAY ? { path, from: near.d, speed: b.run ? Math.min(14, path.length / b.run) : 0 } : null;
      const was = this.buses.get(b.id);
      const at = read - b.age * 1000;
      const spot = { x: b.x, z: b.z, y: 0, yaw: ((90 - b.heading) * Math.PI) / 180 };
      // The same road: carry on from where it is shown.
      const d = was?.road && road && was.road.path === path ? was.d : NaN;
      this.buses.set(b.id, { type: busType(b), spot: was?.spot ?? spot, road, d, at });
      if (!road) this.buses.get(b.id)!.spot = spot;
    }
  }

  step(dt: number, now: number): void {
    for (const b of this.buses.values()) {
      if (!b.road) continue;
      const { path, from, speed } = b.road;
      const aim = Math.min(path.length, from + speed * Math.max(0, Math.min(GUESS, (now - b.at) / 1000)));
      const gap = aim - b.d;
      // A little ahead of the report, it waits; far off, or new here, it goes there at once.
      if (!(Math.abs(gap) < 600)) b.d = aim;
      else if (gap > 0) b.d += Math.min(gap, Math.max(speed, gap / 6) * dt);
      b.spot = path.spot(b.d);
    }
  }
}
