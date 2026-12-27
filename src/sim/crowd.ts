import type { Station } from "./network.ts";
import type { TrainState } from "./timetable.ts";
import { DOORS, HALL } from "./hallPlan.ts";

/** Foot of each escalator from the middle of the hall, how far it runs and rises, and half the width of the pair (m). */
export const ESCALATOR = { x: 38, z: 10.3, run: 10.6, rise: 6.4, half: 1.5 };
const WALK = 1.35;
/** People who wait for each train, and who get off it. */
const WAITING = 28;
const LEAVING = 22;

export interface Person {
  /** Along the platform, height, and across the tracks. */
  x: number;
  y: number;
  z: number;
  turn: number;
  moving: boolean;
  /** Not yet out of the train. */
  hidden: boolean;
  /** Stride so far (radians). */
  step: number;
  tall: number;
  look: number;
  side: 0 | 1;
  doing: "coming" | "waiting" | "boarding" | "leaving";
  door: number;
  path: { x: number; y: number; z: number }[];
  /** Seconds before setting off. */
  pause: number;
}

/** Sample passengers: down the escalator, wait by a door, get on; others get off and go up. */
export class Crowd {
  people: Person[] = [];
  private readonly wasOpen = [false, false];
  private readonly nextIn = [0, 0];
  private count = 0;
  private seed = 1;

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  /** Start with the people who would be there already. */
  reset(s: Station, time: number, trains: TrainState[]): void {
    this.people = [];
    this.seed = 1 + Math.floor(time) + s.index * 97;
    for (const side of [0, 1] as const) {
      this.wasOpen[side] = false;
      this.nextIn[side] = 4;
      if (!trains.some((t) => t.running)) continue;
      for (let i = 0; i < WAITING - 6; i++) {
        const p = this.add(side, "waiting");
        Object.assign(p, this.stand(p), { y: HALL.floor });
      }
    }
  }

  /** `open`: how far the doors of the train at each platform are open, 0 to 1. */
  update(dt: number, open: number[]): void {
    for (const side of [0, 1] as const) {
      const ready = open[side] > 0.9;
      if (ready && !this.wasOpen[side]) {
        for (const p of this.people) if (p.side === side && p.doing === "waiting") this.board(p);
        for (let i = 0; i < LEAVING; i++) this.alight(side);
      }
      this.wasOpen[side] = ready;
      this.nextIn[side] -= dt;
      if (this.nextIn[side] <= 0 && dt > 0) {
        this.nextIn[side] = 7 + this.random() * 9;
        if (this.people.filter((p) => p.side === side && (p.doing === "waiting" || p.doing === "coming")).length < WAITING) this.arrive(side);
      }
    }
    for (const p of this.people) {
      // Doors shut before they got on: step back and wait for the next one.
      if (p.doing === "boarding" && open[p.side] < 0.5 && Math.abs(p.z) > HALL.edge) {
        p.doing = "waiting";
        p.path = [{ ...this.stand(p), y: HALL.floor }];
      }
      this.walk(p, dt);
      if (p.doing === "coming" && !p.path.length) p.doing = "waiting";
    }
    this.people = this.people.filter((p) => p.path.length || p.doing === "waiting" || p.doing === "coming");
  }

  private add(side: 0 | 1, doing: Person["doing"]): Person {
    const p: Person = {
      x: 0, y: HALL.floor, z: 0, turn: 0, moving: false, hidden: false, step: this.random() * 6, tall: 0.9 + this.random() * 0.16, look: Math.floor(this.random() * 1000),
      side, doing, door: DOORS[Math.floor(this.random() * DOORS.length)], path: [], pause: 0,
    };
    // Facing the track.
    p.turn = side ? Math.PI / 2 : -Math.PI / 2;
    this.people.push(p);
    this.count++;
    return p;
  }

  /** A free place beside the person's door. */
  private stand(p: Person): { x: number; z: number } {
    const sign = p.side ? 1 : -1;
    let best = { x: 0, z: 0 };
    let room = -1;
    for (let i = 0; i < 8; i++) {
      const at = { x: p.door + (this.random() < 0.5 ? -1 : 1) * (0.95 + this.random() * 1.1), z: sign * (HALL.edge + 1.15 + this.random() * 2) };
      const near = Math.min(9, ...this.people.filter((o) => o !== p && o.side === p.side).map((o) => Math.hypot(o.x - at.x, o.z - at.z)));
      if (near > room) [best, room] = [at, near];
      if (near > 0.9) break;
    }
    return best;
  }

  /** The way between the platform and the ticket hall, bottom first. `lane` picks the up or the down escalator. */
  private stairs(p: Person, lane: 1 | -1): { x: number; y: number; z: number }[] {
    const { x, z, run, rise } = ESCALATOR;
    const end = p.door < 0 ? -1 : 1;
    const across = (p.side ? 1 : -1) * z + lane * 0.72;
    return [{ x: end * (x - 0.6), y: HALL.floor, z: across }, { x: end * x, y: HALL.floor + 0.1, z: across }, { x: end * (x + run), y: HALL.floor + rise, z: across }];
  }

  private arrive(side: 0 | 1) {
    const p = this.add(side, "coming");
    const [foot, low, high] = this.stairs(p, -1);
    Object.assign(p, high);
    p.path = [low, foot, { ...this.stand(p), y: HALL.floor }];
  }

  private board(p: Person) {
    const sign = p.side ? 1 : -1;
    p.doing = "boarding";
    // Let people off first.
    p.pause = 5 + this.random() * 9;
    p.path = [{ x: p.door + (this.random() - 0.5) * 0.5, y: HALL.floor, z: sign * (HALL.edge + 0.7) }, { x: p.door, y: HALL.floor, z: sign * 1.9 }];
  }

  private alight(side: 0 | 1) {
    const sign = side ? 1 : -1;
    const p = this.add(side, "leaving");
    const x = p.door + (this.random() - 0.5) * 0.6;
    Object.assign(p, { x, z: sign * 2, pause: this.random() * 7, hidden: true });
    p.path = [{ x, y: HALL.floor, z: sign * (HALL.edge + 1.1) }, { x: x + Math.sign(p.door) * 1.5, y: HALL.floor, z: sign * (6 + this.random() * 0.9) }, ...this.stairs(p, 1)];
  }

  private walk(p: Person, dt: number) {
    p.moving = false;
    if (p.pause > 0) {
      p.pause -= dt;
      if (p.pause > 0) return;
      dt = -p.pause;
    }
    p.hidden = false;
    let left = WALK * p.tall * dt;
    while (left > 0 && p.path.length) {
      const to = p.path[0];
      const [dx, dy, dz] = [to.x - p.x, to.y - p.y, to.z - p.z];
      const far = Math.hypot(dx, dy, dz);
      const riding = Math.abs(dy) > 0.3;
      if (Math.hypot(dx, dz) > 0.01) p.turn = Math.atan2(-dz, dx);
      p.moving = !riding;
      if (far <= left) {
        Object.assign(p, { x: to.x, y: to.y, z: to.z });
        p.path.shift();
        left -= far;
      } else {
        const k = left / far;
        p.x += dx * k;
        p.y += dy * k;
        p.z += dz * k;
        if (!riding) p.step += (left / 0.72) * Math.PI;
        left = 0;
      }
    }
    if (!p.path.length && (p.doing === "coming" || p.doing === "waiting")) p.turn = p.side ? Math.PI / 2 : -Math.PI / 2;
  }
}
