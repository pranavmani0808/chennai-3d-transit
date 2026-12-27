/** Longest step a spring takes: a slow or resumed tab must not blow it up. */
export const MAX_DT = 0.05;
const clamp = (x: number, lim: number) => Math.max(-lim, Math.min(lim, x));

/** Damped spring for one body angle (rad). Always pulled back to level, and clamped. */
export class Spring {
  x = 0;
  private v = 0;
  private readonly k: number;
  private readonly c: number;
  private readonly limit: number;

  constructor(k = 38, c = 5.5, limit = 0.045) {
    this.k = k;
    this.c = c;
    this.limit = limit;
  }

  step(push: number, dt: number): number {
    const h = Math.min(MAX_DT, Math.max(0, dt));
    this.v = clamp(this.v + (push - this.k * this.x - this.c * this.v) * h, 1);
    this.x = clamp(this.x + this.v * h, this.limit);
    return this.x;
  }
}
