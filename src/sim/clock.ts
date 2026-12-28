const DAY = 86400;
const wrap = (t: number) => ((t % DAY) + DAY) % DAY;

/** Seconds after midnight in Chennai (India has one time zone, UTC+5:30, and no daylight saving). */
export const chennaiNow = (ms = Date.now()) => wrap(ms / 1000 + 5.5 * 3600);

/** Day of the week in Chennai, 0 for Sunday. */
export const chennaiDay = (ms = Date.now()) => new Date(ms + 5.5 * 3600_000).getUTCDay();

/** Simulation time of day. Speed changes ease in; "live" follows the real clock. */
export class SimClock {
  time = chennaiNow();
  speed = 1;
  paused = false;
  live = true;
  /** Current eased rate. */
  rate = 1;

  tick(dt: number): void {
    if (this.live) {
      this.time = chennaiNow();
      this.rate = 1;
      return;
    }
    const target = this.paused ? 0 : this.speed;
    this.rate += (target - this.rate) * (1 - Math.exp(-dt * 5));
    if (Math.abs(this.rate - target) < 0.002) this.rate = target;
    this.time = wrap(this.time + dt * this.rate);
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.paused = this.live = false;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.live = false;
  }

  setTime(time: number): void {
    this.time = wrap(time);
    this.live = false;
  }

  goLive(): void {
    this.live = true;
    this.paused = false;
    this.speed = 1;
  }
}
