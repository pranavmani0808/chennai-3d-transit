export interface Spot {
  x: number;
  z: number;
  /** Above the street (m). */
  y: number;
  /** The way it goes, in radians from east towards north, as three.js turns things. */
  yaw: number;
}

/** East, south and, if it is not on the ground, height (m). */
export type Point = [x: number, z: number, y?: number];

/** A line that something moves along, by distance from its start (m). */
export class Path {
  readonly length: number;
  private readonly at: number[] = [0];
  readonly points: Point[];

  constructor(points: Point[]) {
    this.points = points;
    for (let i = 1; i < points.length; i++) this.at.push(this.at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    this.length = this.at[this.at.length - 1];
  }

  /** Where it is after so many metres. `on` goes straight on past the ends, for the coaches of a train that stands there. */
  spot(d: number, on = false): Spot {
    let [a, b] = [0, this.at.length - 1];
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (this.at[m] <= d) a = m;
      else b = m;
    }
    const [p, q] = [this.points[a], this.points[b]];
    const part = (d - this.at[a]) / (this.at[b] - this.at[a] || 1);
    const inside = Math.max(0, Math.min(1, part));
    const f = on ? part : inside;
    const [y0, y1] = [p[2] ?? 0, q[2] ?? 0];
    return { x: p[0] + (q[0] - p[0]) * f, z: p[1] + (q[1] - p[1]) * f, y: y0 + (y1 - y0) * inside, yaw: Math.atan2(-(q[1] - p[1]), q[0] - p[0]) };
  }

  /** The part between two places on it. */
  cut(from: number, to: number): Point[] {
    const end = (d: number): Point => { const { x, z } = this.spot(d); return [x, z]; };
    return [end(from), ...this.points.filter((_, i) => this.at[i] > from && this.at[i] < to), end(to)];
  }

  /** The place on it nearest to a point, and how far off that is. Going `compass` degrees from north tells two passes along the same road apart. */
  nearest(x: number, z: number, compass?: number): { d: number; off: number } {
    let best = { d: 0, off: Infinity };
    let least = Infinity;
    for (let i = 1; i < this.points.length; i++) {
      const [p, q] = [this.points[i - 1], this.points[i]];
      const [dx, dz] = [q[0] - p[0], q[1] - p[1]];
      const f = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1)));
      const off = Math.hypot(p[0] + f * dx - x, p[1] + f * dz - z);
      const turn = compass === undefined ? 0 : Math.abs(((((Math.atan2(dx, -dz) * 180) / Math.PI - compass) % 360) + 540) % 360 - 180);
      const cost = off + (turn > 100 ? 200 : 0);
      if (cost < least) [least, best] = [cost, { d: this.at[i - 1] + f * (this.at[i] - this.at[i - 1]), off }];
    }
    return best;
  }
}
