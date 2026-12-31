/** Top speed (m/s): 50 km/h. */
const TOP = 13.9;
/** How close to its sign a bus has to stand, and how far past it a stop is missed (m). */
const CLOSE = 15;
const PAST = 22;
/** How long the doors are open (s). */
const DOORS = 3;

export interface Halt {
  name: string;
  nameTa: string | null;
  d: number;
}

export type Said = "doors" | "leave" | "missed" | "red" | "bump" | "end";

/** The bus that someone drives in the game: its speed, its stops and what went wrong. Its route steers it. */
export class Driver {
  d: number;
  v = 0;
  go = false;
  brake = false;
  next = 1;
  /** Seconds that the doors stay open yet. */
  doors = 0;
  readonly score = { served: 0, missed: 0, reds: 0, bumps: 0 };
  readonly halts: Halt[];
  private readonly end: number;
  private crossed = "";
  private touching = false;

  constructor(halts: Halt[], length: number) {
    [this.halts, this.end, this.d] = [halts, length, halts[0].d];
  }

  /** Metres to the next stop. */
  get left(): number {
    return (this.halts[this.next]?.d ?? this.d) - this.d;
  }

  /** `room` is how far it is to what is ahead, `light` the signal ahead and how far its line is. Tells what happened, if anything did. */
  step(dt: number, room: number, light: { to: number; red: boolean; key: string } | null): Said | null {
    if (this.next >= this.halts.length) return null;
    if (this.doors > 0) {
      if ((this.doors -= dt) > 0) return null;
      this.score.served++;
      return this.on("leave");
    }
    const pull = this.brake ? -3.4 : this.go ? 1.5 * (1 - this.v / (TOP * 1.08)) : -0.35;
    this.v = Math.max(0, Math.min(TOP, this.v + pull * dt));
    let said: Said | null = null;
    const step = this.v * dt;
    if (room - step < 0.4) {
      // It stands until the one ahead goes on; only a real knock counts.
      if (this.v > 1.5 && !this.touching) [said] = ["bump" as const, this.score.bumps++];
      this.touching = true;
      this.v = 0;
    } else {
      this.d = Math.min(this.end, this.d + step);
      if (room > 3) this.touching = false;
      if (light?.red && light.to > -1 && light.to - step <= 0 && this.v > 0.3 && light.key !== this.crossed) {
        this.crossed = light.key;
        this.score.reds++;
        said = "red";
      }
    }
    if (!light || light.to > 5) this.crossed = "";
    if (this.v < 0.3 && Math.abs(this.left) < CLOSE && !this.go) {
      this.v = 0;
      this.doors = DOORS;
      return "doors";
    }
    if (this.left < -PAST || (this.d >= this.end && this.v < 0.3)) {
      this.score.missed++;
      return this.on("missed");
    }
    return said;
  }

  private on(said: Said): Said {
    return ++this.next >= this.halts.length ? "end" : said;
  }
}

/** Where each stop is along the way. Those that would lie behind the one before are left out. */
export function haltsOn(stops: { name: string; nameTa: string | null; x: number; z: number }[], way: { nearest(x: number, z: number): { d: number; off: number } }): Halt[] {
  const out: Halt[] = [];
  for (const { name, nameTa, x, z } of stops) {
    const { d, off } = way.nearest(x, z);
    if (off < 80 && d > (out[out.length - 1]?.d ?? -100) + 60) out.push({ name, nameTa, d });
  }
  return out;
}
