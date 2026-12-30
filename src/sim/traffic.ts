import type { VehicleKind } from "../vendor/cm3d/three/vehicleModel.ts";
import { mulberry32 } from "../vendor/cm3d/utils/random.ts";

export interface RoadJson {
  /** Class (0 trunk, 1 primary, 2 secondary), width (m), one-way, points x,z…, and heights where raised. */
  c: number;
  w: number;
  o: number;
  p: number[];
  h?: number[];
}

export interface Vehicle {
  kind: VehicleKind;
  tint: number;
  s: number;
  v: number;
  /** Speed it would like (m/s). */
  want: number;
  length: number;
  /** Segment of the road it was last on, so lookups are quick. */
  seg: number;
}

export interface Lane {
  road: Road;
  /** +1 with the road's points, -1 against them. */
  dir: 1 | -1;
  /** Metres to the left of travel. */
  offset: number;
  /** Front to back is increasing index's `s`; the lane closes on itself. */
  vehicles: Vehicle[];
}

interface Road {
  json: RoadJson;
  along: Float32Array;
  length: number;
  box: [number, number, number, number];
  lanes: Lane[] | null;
}

export const KINDS: Record<VehicleKind, { length: number; speed: number; share: number }> = {
  bike: { length: 2, speed: 11.5, share: 0.38 },
  auto: { length: 2.9, speed: 9, share: 0.17 },
  car: { length: 4.3, speed: 12.5, share: 0.36 },
  bus: { length: 11.3, speed: 9.5, share: 0.09 },
};
const LANE_WIDTH = 3.2;
const SPACING = 34;

/** Intelligent Driver Model: speed up to the wanted speed, keep a safe gap to the vehicle in front. */
export function follow(v: number, want: number, gap: number, closing: number): number {
  const [a, b, headway, still] = [1.6, 2.2, 1.3, 2];
  const safe = still + Math.max(0, v * headway + (v * closing) / (2 * Math.sqrt(a * b)));
  return Math.max(-7, a * (1 - (v / want) ** 4 - (safe / Math.max(0.1, gap)) ** 2));
}

/** Cars, autos, buses and two-wheelers on the main roads near the view, driving on the left. */
export class TrafficSim {
  readonly active: Lane[] = [];
  private readonly roads: Road[];

  constructor(json: RoadJson[]) {
    this.roads = json.map((r) => {
      const n = r.p.length / 2;
      const along = new Float32Array(n);
      const box: Road["box"] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < n; i++) {
        const [x, z] = [r.p[i * 2], r.p[i * 2 + 1]];
        if (i) along[i] = along[i - 1] + Math.hypot(x - r.p[i * 2 - 2], z - r.p[i * 2 - 1]);
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], z);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], z);
      }
      return { json: r, along, length: along[n - 1], box, lanes: null };
    });
  }

  /** Choose the roads within `radius` of a point; their traffic starts the first time they are seen. */
  focus(x: number, z: number, radius: number): void {
    this.active.length = 0;
    this.roads.forEach((r, i) => {
      if (x < r.box[0] - radius || z < r.box[1] - radius || x > r.box[2] + radius || z > r.box[3] + radius) return;
      r.lanes ??= fill(r, i);
      this.active.push(...r.lanes);
    });
  }

  step(dt: number): void {
    const h = Math.min(0.1, Math.max(0, dt));
    if (!h) return;
    for (const lane of this.active) {
      const list = lane.vehicles;
      const L = lane.road.length;
      for (let i = 0; i < list.length; i++) {
        const me = list[i];
        const lead = list[(i + 1) % list.length];
        const gap = lead === me ? L : (((lead.s - me.s) % L) + L) % L - (lead.length + me.length) / 2;
        me.v = Math.max(0, me.v + follow(me.v, me.want, gap, me.v - lead.v) * h);
      }
      for (const me of list) {
        me.s += me.v * h;
        if (me.s >= L) {
          me.s -= L;
          me.seg = 0;
        }
      }
    }
  }
}

function fill(road: Road, index: number): Lane[] {
  const { w, o } = road.json;
  const rng = mulberry32(index * 7919 + 17);
  const half = o ? w : w / 2;
  const count = Math.max(1, Math.floor(half / LANE_WIDTH));
  const lanes: Lane[] = [];
  for (const dir of o ? ([1] as const) : ([1, -1] as const)) {
    for (let k = 0; k < count; k++) {
      const offset = (k + 0.5) * (half / count) - (o ? w / 2 : 0);
      const vehicles: Vehicle[] = [];
      for (let s = rng() * SPACING; s < road.length - 12; s += SPACING * (0.45 + rng() * 1.3)) {
        let roll = rng();
        const kind = (Object.keys(KINDS) as VehicleKind[]).find((name) => (roll -= KINDS[name].share) <= 0) ?? "car";
        const { length, speed } = KINDS[kind];
        const want = speed * (0.85 + rng() * 0.3);
        vehicles.push({ kind, tint: rng(), s, v: want * 0.7, want, length, seg: 0 });
      }
      lanes.push({ road, dir, offset, vehicles });
    }
  }
  return lanes;
}

export interface Placed {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

export function placeVehicle(lane: Lane, me: Vehicle, out: Placed): Placed {
  const { json, along, length } = lane.road;
  const s = lane.dir === 1 ? me.s : length - me.s;
  let i = Math.min(me.seg, along.length - 2);
  while (i < along.length - 2 && along[i + 1] < s) i++;
  while (i > 0 && along[i] > s) i--;
  me.seg = i;
  const span = along[i + 1] - along[i] || 1;
  const t = (s - along[i]) / span;
  const p = json.p;
  const [ax, az, bx, bz] = [p[i * 2], p[i * 2 + 1], p[i * 2 + 2], p[i * 2 + 3]];
  const fx = ((bx - ax) / span) * lane.dir;
  const fz = ((bz - az) / span) * lane.dir;
  // Left of travel, seen from above with x east and z south, is (fz, -fx).
  out.x = ax + (bx - ax) * t + fz * lane.offset;
  out.z = az + (bz - az) * t - fx * lane.offset;
  const [h0, h1] = json.h ? [json.h[i], json.h[i + 1]] : [0, 0];
  out.y = h0 + (h1 - h0) * t;
  out.yaw = Math.atan2(-fz, fx);
  out.pitch = Math.atan2((h1 - h0) * lane.dir, span);
  return out;
}
