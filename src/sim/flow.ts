import type { VehicleKind } from "../vendor/cm3d/three/vehicleModel.ts";
import { follow, KINDS } from "./traffic.ts";

type V3 = [x: number, y: number, z: number];

/** A stretch of road between two junctions, or two squares of the map. */
export interface Street {
  p: V3[];
  at: number[];
  long: number;
  half: number;
  lanes: number;
  one: boolean;
  lights: Light[];
  from: string;
  to: string;
  /** West, north, east and south ends. */
  box: [number, number, number, number];
}

/** A stop line: how far along, whether for the way back, and which set of signals it belongs to. */
interface Light {
  d: number;
  back: boolean;
  set: number;
  turn: number;
}

export type Kind = Exclude<VehicleKind, "bus"> | "lorry";
const KIND: Record<Kind, { length: number; speed: number; share: number }> = { bike: { ...KINDS.bike, share: 0.36 }, auto: { ...KINDS.auto, share: 0.18 }, car: { ...KINDS.car, share: 0.4 }, lorry: { length: 8, speed: 10, share: 0.06 } };

export interface Car {
  kind: Kind;
  /** 0 to 1, picks its colour. */
  tint: number;
  length: number;
  want: number;
  v: number;
  d: number;
  lane: number;
  street: Street;
  back: boolean;
  next: { street: Street; back: boolean; bend: number } | null;
  /** Where it is, with what is left of a sideways step when it came onto this road. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  off: [x: number, z: number, yaw: number];
}

/** Seconds for one round of the signals; each half has green, then yellow, then red for all. */
const ROUND = 48;
/** shortcut: made-up timing, as nobody publishes when Chennai's signals change. */
export function signal(set: number, turn: number, time: number): "green" | "yellow" | "red" {
  const t = (time + set * 13 + turn * (ROUND / 2)) % ROUND;
  return t < 18 ? "green" : t < 21 ? "yellow" : "red";
}

const half = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const node = ([x, , z]: V3) => `${Math.round(x * 5)}_${Math.round(z * 5)}`;

export function streetOf(p: V3[], halfWidth: number, lanes: number, one: boolean, lights: number[] = []): Street {
  const at = [0];
  for (let i = 1; i < p.length; i++) at.push(at[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][2] - p[i - 1][2]));
  return {
    p, at, long: at[at.length - 1], half: halfWidth, lanes, one, from: node(p[0]), to: node(p[p.length - 1]),
    box: [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[2])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[2]))],
    lights: Array.from({ length: lights.length / 4 }, (_, i) => ({ d: lights[i * 4], back: !!lights[i * 4 + 1], set: lights[i * 4 + 2], turn: lights[i * 4 + 3] })),
  };
}

/** Lanes for one direction. */
const lanesOf = (s: Street) => (s.one ? s.lanes : Math.max(1, s.lanes >> 1));

/** Made-up traffic on the real roads close to the view: it keeps left, follows the car ahead, stops at red and turns at junctions.
 * shortcut: cars on roads that cross without signals do not see each other, nor the live buses. */
export class Flow {
  readonly cars: Car[] = [];
  time = 0;
  private readonly squares = new Map<string, Street[]>();
  private readonly gone = new Set<Street>();
  private readonly out = new Map<string, { street: Street; back: boolean }[]>();
  private around: Street[] = [];
  private scan = 0;
  private last: [number, number] = [Infinity, 0];
  private readonly most: number;
  private readonly reach: number;
  private readonly random: () => number;

  constructor(most: number, reach: number, random = Math.random) {
    [this.most, this.reach, this.random] = [most, reach, random];
  }

  add(key: string, streets: Street[]): void {
    this.squares.set(key, streets);
    for (const street of streets) {
      this.leave(street.from, { street, back: false });
      if (!street.one) this.leave(street.to, { street, back: true });
    }
    this.scan = 0;
  }

  private leave(at: string, way: { street: Street; back: boolean }): void {
    const list = this.out.get(at);
    if (list) list.push(way);
    else this.out.set(at, [way]);
  }

  drop(key: string): void {
    for (const s of this.squares.get(key) ?? []) {
      this.gone.add(s);
      for (const n of [s.from, s.to]) {
        const left = this.out.get(n)?.filter((w) => w.street !== s);
        if (left?.length) this.out.set(n, left);
        else this.out.delete(n);
      }
    }
    this.squares.delete(key);
    this.scan = 0;
  }

  step(dt: number, x: number, z: number): void {
    this.time += dt;
    const jumped = Math.hypot(x - this.last[0], z - this.last[1]) > this.reach / 2;
    if (jumped) this.last = [x, z];
    if ((this.scan -= dt) <= 0 || jumped) {
      this.scan = 1;
      this.around = [...this.squares.values()].flat().filter((s) => s.long > 15 && s.p.some((p) => Math.hypot(p[0] - x, p[2] - z) < this.reach));
    }
    const keep = this.cars.filter((c) => !this.gone.has(c.street) && Math.hypot(c.x - x, c.z - z) < this.reach * 1.4);
    this.cars.splice(0, this.cars.length, ...keep);
    this.gone.clear();
    const lanes = new Map<Street, Car[][]>();
    const list = (s: Street, back: boolean, lane: number) => {
      let all = lanes.get(s);
      if (!all) lanes.set(s, (all = []));
      return (all[lane * 2 + +back] ??= []);
    };
    for (const c of this.cars) list(c.street, c.back, c.lane).push(c);
    for (const all of lanes.values()) for (const l of all) l?.sort((a, b) => b.d - a.d);
    // New ones come in far from the middle of the view, so that none appears before one's eyes; only a fresh view fills at once.
    for (let i = jumped ? this.most * 3 : 3; i > 0 && this.cars.length < this.most && this.around.length; i--) this.spawn(x, z, jumped || this.cars.length < this.most / 4 ? 0 : this.reach * 0.55, list);
    for (const all of lanes.values())
      for (const l of all)
        l?.forEach((c, i) => {
          let [gap, lead] = [1e3, c.want];
          if (i) [gap, lead] = [l[i - 1].d - c.d - (l[i - 1].length + c.length) / 2, l[i - 1].v];
          else if (c.next) {
            const there = list(c.next.street, c.next.back, Math.min(c.lane, lanesOf(c.next.street) - 1));
            const tail = there[there.length - 1];
            if (tail && tail !== c) [gap, lead] = [c.street.long - c.d + tail.d - (tail.length + c.length) / 2, tail.v];
          }
          for (const s of c.street.lights) {
            const to = s.d - c.d - c.length / 2;
            if (s.back !== c.back || to < -0.5 || to > gap) continue;
            const says = signal(s.set, s.turn, this.time);
            if (says === "red" || (says === "yellow" && (c.v * c.v) / 7 < to)) [gap, lead] = [to + 1, 0];
          }
          const slow = c.next && c.next.bend > 0.6 && c.street.long - c.d < 16 ? Math.min(c.want, 5) : c.want;
          c.v = Math.max(0, c.v + follow(c.v, slow, gap, c.v - lead) * dt);
        });
    for (const c of [...this.cars]) this.move(c, dt);
  }

  private spawn(x: number, z: number, from: number, list: (s: Street, back: boolean, lane: number) => Car[]): void {
    const { random } = this;
    const street = this.around[Math.floor(random() * this.around.length)];
    // Longer and wider roads get more.
    if (random() > (street.long * street.lanes) / 400) return;
    const back = !street.one && random() < 0.5;
    const lane = Math.floor(random() * lanesOf(street));
    const d = random() * street.long;
    const others = list(street, back, lane);
    let roll = random();
    const kind = (Object.keys(KIND) as Kind[]).find((k) => (roll -= KIND[k].share) <= 0) ?? "car";
    const { length, speed } = KIND[kind];
    if (others.some((o) => Math.abs(o.d - d) < (o.length + length) / 2 + 4)) return;
    const want = speed * (0.85 + random() * 0.3);
    const c: Car = { kind, tint: random(), length, want, v: want * 0.6, d, lane, street, back, next: this.choose(street, back), x: 0, y: 0, z: 0, yaw: 0, pitch: 0, off: [0, 0, 0] };
    this.place(c);
    const far = Math.hypot(c.x - x, c.z - z);
    if (far > this.reach || far < from) return;
    this.cars.push(c);
    others.push(c);
    others.sort((a, b) => b.d - a.d);
  }

  /** Where to go at the end of a road, mostly straight on. */
  private choose(street: Street, back: boolean): Car["next"] {
    const p = street.p;
    const n = p.length;
    const into = back ? Math.atan2(p[0][2] - p[1][2], p[0][0] - p[1][0]) : Math.atan2(p[n - 1][2] - p[n - 2][2], p[n - 1][0] - p[n - 2][0]);
    let [best, most]: [Car["next"], number] = [null, 0];
    for (const w of this.out.get(back ? street.from : street.to) ?? []) {
      if (w.street === street) continue;
      const q = w.street.p;
      const m = q.length;
      const on = w.back ? Math.atan2(q[m - 2][2] - q[m - 1][2], q[m - 2][0] - q[m - 1][0]) : Math.atan2(q[1][2] - q[0][2], q[1][0] - q[0][0]);
      const bend = Math.abs(half(on - into));
      const luck = this.random() * (0.25 + Math.cos(bend / 2) ** 4) * w.street.lanes;
      if (bend < 2.3 && luck > most) [best, most] = [{ ...w, bend }, luck];
    }
    return best;
  }

  private move(c: Car, dt: number): void {
    const left = Math.exp(-dt * 1.6);
    c.off = [c.off[0] * left, c.off[1] * left, c.off[2] * left];
    c.d += c.v * dt;
    for (let i = 0; i < 4 && c.d >= c.street.long; i++) {
      if (!c.next || this.gone.has(c.next.street)) return void this.cars.splice(this.cars.indexOf(c), 1);
      const was = [c.x, c.z, c.yaw];
      const over = c.d - c.street.long;
      [c.street, c.back] = [c.next.street, c.next.back];
      c.lane = Math.min(c.lane, lanesOf(c.street) - 1);
      c.next = this.choose(c.street, c.back);
      c.off = [0, 0, 0];
      c.d = 0;
      this.place(c);
      // It glides over to its new lane.
      c.off = [was[0] - c.x, was[1] - c.z, half(was[2] - c.yaw)];
      c.d = over;
    }
    this.place(c);
  }

  private place(c: Car): void {
    const { p, at, long, half: h, one, lanes } = c.street;
    const d = c.back ? long - c.d : c.d;
    let i = 1;
    while (i < at.length - 1 && at[i] < d) i++;
    const f = (d - at[i - 1]) / (at[i] - at[i - 1] || 1);
    const [a, b] = [p[i - 1], p[i]];
    const run = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    const way = c.back ? -1 : 1;
    const [dx, dz] = [((b[0] - a[0]) / run) * way, ((b[2] - a[2]) / run) * way];
    const wide = one ? (2 * h - 0.8) / lanes : (h - 0.4) / lanesOf(c.street);
    const side = -h + 0.4 + wide * (c.lane + 0.5);
    c.x = a[0] + (b[0] - a[0]) * f - dz * side + c.off[0];
    c.z = a[2] + (b[2] - a[2]) * f + dx * side + c.off[1];
    c.y = a[1] + (b[1] - a[1]) * f;
    c.yaw = Math.atan2(-dz, dx) + c.off[2];
    c.pitch = Math.atan2((b[1] - a[1]) * way, run);
  }
}
