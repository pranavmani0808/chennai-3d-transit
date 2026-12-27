import type { Station } from "./network.ts";
import type { TrainState } from "./timetable.ts";

/** Half a train, to the driver (m). */
const FRONT = 45;

/** The signal at the leaving end of one platform. Red by default; green once the doors have shut, until the train's front has passed. */
export class Departure {
  readonly station: Station;
  readonly dir: 1 | -1;
  private boarded: string | null = null;

  constructor(station: Station, dir: 1 | -1) {
    this.station = station;
    this.dir = dir;
  }

  update(trains: TrainState[]): boolean {
    const t = trains.find((x) => x.running && x.dir === this.dir && Math.abs(x.d - this.station.d) < FRONT);
    if (!t) {
      this.boarded = null;
      return false;
    }
    const past = (t.d - this.station.d) * this.dir;
    if (Math.abs(past) < 1 && t.phase !== "moving" && t.door > 0) this.boarded = t.id;
    return this.boarded === t.id && t.door === 0 && past < 48.5 - FRONT;
  }
}
