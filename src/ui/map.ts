import type { BusType } from "../sim/bustype.ts";
import type { Heard } from "../sim/drive.ts";
import { endsLine, isFuture, stationsOf, type FutureShow } from "../sim/future.ts";
import type { Line, Network, Station } from "../sim/network.ts";
import type { LineTimetable, TrainState } from "../sim/timetable.ts";
import type { Place } from "../sim/door.ts";
import type { Journey, Leg, Stop } from "../sim/plan.ts";
import type { Room } from "./inside.ts";
import { BUS_COLOUR, RAIL_COLOUR, type CityLines, type LinesOn, type Roads } from "./lines.ts";
import { nameOf } from "./lang.ts";
import { height, spot, width } from "./page.ts";

/** What each kind of ride is drawn in; the metro has its lines' own colours. */
const COLOURS = [BUS_COLOUR, RAIL_COLOUR];
export const colourOf = (l: Leg): string => l.from.station?.line.colour ?? COLOURS[l.kind];

/** What the trip planner puts on the map. */
export interface PlanShow {
  /** Pairs of neighbouring bus stops, which together show the main streets. */
  streets: [Stop, Stop][];
  areas: Place[];
  from: Place | null;
  to: Place | null;
  journey: Journey | null;
  /** A bus route, with its buses. */
  bus?: BusShow;
}

export interface BusShow {
  stops: Stop[];
  /** The bus number, and MTC's id for the variant shown. */
  name: string;
  work: string;
  live: Heard[];
  /** When the live buses were read (ms). */
  read: number;
  /** The kind of bus being looked at, before a number is chosen. */
  kind: BusType | null;
  /** The bus being tracked. */
  picked: string | null;
  /** What to fit on the screen. */
  focus: { x: number; z: number }[];
}

export type Hit = { station: string } | { train: TrainState } | { bus: string };
type At = (x: number, z: number) => [number, number];

function pathOf(lines: number[][]): Path2D {
  const p = new Path2D();
  for (const l of lines) for (let i = 0; i < l.length; i += 2) p[i ? "lineTo" : "moveTo"](l[i], l[i + 1]);
  return p;
}

/** Roads, bus roads and local train tracks as paths in metres, ready to draw at any size. */
export class LocalPaths {
  readonly data: CityLines;
  private readonly bus: Path2D;
  private readonly rail: Path2D;
  private roads: { kind: number; half: number; path: Path2D }[] = [];

  constructor(data: CityLines) {
    this.data = data;
    this.bus = pathOf(data.bus);
    this.rail = pathOf(data.rail);
  }

  addRoads(roads: Roads): void {
    // Highways last, over the rest.
    this.roads = roads.map(({ kind, half, lines }) => ({ kind, half, path: pathOf(lines) })).reverse();
  }

  get hasRoads(): boolean {
    return this.roads.length > 0;
  }

  /** Roads as wide as they are, or as their kind should show from afar. */
  drawRoads(c: CanvasRenderingContext2D, dpr: number, k: number, [x, y]: [number, number], size: number): void {
    c.save();
    c.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);
    c.lineJoin = c.lineCap = "round";
    for (const { kind, half, path } of this.roads) {
      // From high up the small streets would only fill the map.
      if (kind === 2 && k < 0.02) continue;
      const wide = Math.max(half * 2, ([3, 1.9, 1.1][kind] * size) / k);
      c.strokeStyle = ["#7d8590", "#5b6572", "#434d59"][kind];
      c.lineWidth = wide;
      c.stroke(path);
      if (kind === 0) {
        c.strokeStyle = "#efe0a8";
        c.lineWidth = wide * 0.22;
        c.stroke(path);
      } else if (k > 0.25) {
        c.strokeStyle = "#aab4bf";
        c.lineWidth = 0.7 / k;
        c.setLineDash([4 / k, 6 / k]);
        c.stroke(path);
        c.setLineDash([]);
      }
    }
    c.restore();
  }

  /** The canvas must be at its usual scale, `dpr`; `k` is pixels per metre, and [x, y] where the middle of the world falls. */
  draw(c: CanvasRenderingContext2D, on: LinesOn, dpr: number, k: number, [x, y]: [number, number], size: number): void {
    c.save();
    c.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);
    c.lineJoin = c.lineCap = "round";
    const line = (path: Path2D, colour: string, wide: number, dash: number[] = []) => {
      c.strokeStyle = colour;
      c.lineWidth = (wide * size) / k;
      c.setLineDash(dash.map((d) => (d * size) / k));
      c.stroke(path);
    };
    // Close by, the roads themselves show the way, and these lines are not exact enough.
    const bus = 0.7 * Math.min(1, Math.max(0, (0.2 - k) / 0.1));
    if (on.bus && bus) {
      c.globalAlpha = bus;
      line(this.bus, BUS_COLOUR, 0.7);
      c.globalAlpha = 1;
    }
    if (on.rail) {
      c.lineCap = "butt";
      if (k > 0.03) {
        // Sleepers across two rails.
        line(this.rail, RAIL_COLOUR, 6, [1, 2.6]);
        line(this.rail, RAIL_COLOUR, 3.8);
        line(this.rail, "#1b222b", 2.2);
        line(this.rail, RAIL_COLOUR, 2.2, [1, 2.6]);
      } else {
        // The map sign for a railway.
        line(this.rail, RAIL_COLOUR, 2.6);
        line(this.rail, "#3a2670", 1.3, [3.5, 3.5]);
      }
    }
    c.restore();
  }
}

/** Lines, stations and trains, for the small live map and the simple one. */
export function drawNetwork(c: CanvasRenderingContext2D, net: Network, tables: LineTimetable[], at: At, size: number, picked: TrainState | null): void {
  c.lineJoin = c.lineCap = "round";
  for (const l of net.lines) {
    c.strokeStyle = l.colour;
    c.lineWidth = 3 * size;
    c.beginPath();
    for (const [x, z] of path(l)) c.lineTo(...at(x, z));
    c.stroke();
  }
  for (const l of net.lines)
    for (const s of l.stations) {
      c.fillStyle = s.stop ? "#eef2f6" : "#5d6773";
      c.beginPath();
      c.arc(...at(s.x, s.z), (net.byId.get(s.id)!.length > 1 ? 4 : 1.9) * size, 0, 7);
      c.fill();
    }
  for (const t of tables.flatMap((x) => x.trains)) {
    if (!t.running) continue;
    const p = t.line.alignment.point(t.d);
    c.fillStyle = t.line.colour;
    c.strokeStyle = t === picked ? "#ffffff" : "#0c1118";
    c.lineWidth = (t === picked ? 2.5 : 1.5) * size;
    c.beginPath();
    c.arc(...at(p.x, p.z), (t === picked ? 6 : 4.2) * size, 0, 7);
    c.fill();
    c.stroke();
  }
}

/** The Phase 2 lines: dashed until the slider reaches their opening. */
function drawFuture(c: CanvasRenderingContext2D, { data, at: year }: FutureShow, at: At, size: number): void {
  for (const s of data.sections) {
    const open = s.opens <= year;
    c.strokeStyle = s.line.colour;
    c.lineWidth = (open ? 3 : 2) * size;
    c.setLineDash(open ? [] : [5 * size, 5 * size]);
    c.beginPath();
    for (let d = s.a; ; d = Math.min(s.b, d + 100)) {
      const { x, z } = s.line.alignment.point(d);
      c.lineTo(...at(x, z));
      if (d >= s.b) break;
    }
    c.stroke();
  }
  c.setLineDash([]);
  c.lineWidth = size;
  for (const s of stationsOf(data)) {
    c.fillStyle = data.info.get(s.id)!.opens <= year ? "#eef2f6" : "#1b222b";
    c.strokeStyle = s.line.colour;
    c.beginPath();
    c.arc(...at(s.x, s.z), 1.9 * size, 0, 7);
    c.fill();
    c.stroke();
  }
}

/** The metro's own curve between two stations of a line. */
function track(a: Station, b: Station): { x: number; z: number }[] {
  const out = [];
  const n = Math.ceil(Math.abs(b.d - a.d) / 100);
  for (let i = 0; i <= n; i++) out.push(a.line.alignment.point(a.d + ((b.d - a.d) * i) / n));
  return out;
}

const paths = new WeakMap<Line, [number, number][]>();
function path(l: Line): [number, number][] {
  let p = paths.get(l);
  if (!p) {
    p = [];
    for (let d = l.stations[0].d; d <= l.stations[l.stations.length - 1].d; d += 100) {
      const { x, z } = l.alignment.point(d);
      p.push([x, z]);
    }
    paths.set(l, p);
  }
  return p;
}

/** The home view reaches the suburbs all round: Tambaram, Avadi and Ennore. */
const SUBURBS = [{ x: -8800, z: 13_800 }, { x: -10_600, z: -7600 }, { x: 13_000, z: -18_200 }];
const NEAREST = 0.6;
/** Pixels per metre when looking at one station or train. */
const CLOSE = 0.12;

/** A flat map of the whole network. It needs no 3D, so it suits very old phones, and everyone while the city loads. */
export class SimpleMap {
  readonly canvas = document.querySelector<HTMLCanvasElement>("#simple")!;
  train: TrainState | null = null;
  /** Pixels a sheet pushes the middle of the free view up. */
  lift = 0;
  private readonly net: Network;
  private readonly tables: LineTimetable[];
  private future: FutureShow | null = null;
  private water: Path2D | null = null;
  private plan: PlanShow | null = null;
  private streets: Path2D | null = null;
  local: LocalPaths | null = null;
  private on: LinesOn = { bus: true, rail: true };
  private x = 0;
  private z = 0;
  private k = 0;
  private aim: { x: number; z: number; k: number } | null = null;
  private wide = 0;
  private readonly fingers = new Map<number, { x: number; y: number }>();
  private wait = 0;

  constructor(net: Network, tables: LineTimetable[], tap: (hit: Hit) => void) {
    this.net = net;
    this.tables = tables;
    const c = this.canvas;
    let moved = 0;
    c.addEventListener("pointerdown", (e) => {
      if (!this.fingers.size) moved = 0;
      this.fingers.set(e.pointerId, spot(e));
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointermove", (e) => {
      const was = this.fingers.get(e.pointerId);
      if (!was) return;
      const now = spot(e);
      const other = [...this.fingers].find(([id]) => id !== e.pointerId)?.[1];
      moved += Math.hypot(now.x - was.x, now.y - was.y);
      if (moved > 6 || other) this.train = this.aim = null;
      if (other) this.zoom(Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(was.x - other.x, was.y - other.y)), (now.x + other.x) / 2, (now.y + other.y) / 2);
      this.x -= (now.x - was.x) / this.k / this.fingers.size;
      this.z -= (now.y - was.y) / this.k / this.fingers.size;
      this.fingers.set(e.pointerId, now);
      this.wait = 0;
    });
    const up = (e: PointerEvent) => {
      if (this.fingers.delete(e.pointerId) && e.type === "pointerup" && moved < 7 && !this.fingers.size) {
        const hit = this.under(spot(e).x, spot(e).y);
        if (hit) tap(hit);
      }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener("wheel", (e) => {
      this.aim = null;
      this.zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), spot(e).x, spot(e).y);
    }, { passive: true });
  }

  async loadWater(base: string): Promise<void> {
    const polys = (await fetch(`${base}water.json`).then((r) => r.json())) as number[][][];
    const p = new Path2D();
    // The sea stops at the edge of the map data; carry it on north, south and east.
    const rows = polys.map(([o]) => o.filter((_, i) => i % 2));
    const [north, south] = [Math.min(...rows.map((r) => Math.min(...r))), Math.max(...rows.map((r) => Math.max(...r)))];
    polys.forEach(([o], n) => {
      if (rows[n].includes(north) && rows[n].includes(south)) for (let i = 1; i < o.length; i += 2) o[i] = o[i] === north ? -2e5 : o[i] === south ? 2e5 : o[i];
    });
    for (const rings of polys)
      for (const r of rings) {
        for (let i = 0; i < r.length; i += 2) p[i ? "lineTo" : "moveTo"](r[i], r[i + 1]);
        p.closePath();
      }
    const sea = Math.max(...polys.flatMap(([o]) => o.filter((_, i) => !(i % 2))));
    p.rect(sea, -2e5, 4e5, 4e5);
    this.water = p;
  }

  setLines(on: LinesOn): void {
    this.on = on;
    this.wait = 0;
  }

  setFuture(show: FutureShow | null): void {
    const was = this.future;
    this.future = show;
    this.wait = 0;
    // Make room for the longer lines, then go back.
    if (!was !== !show) this.wholeCity();
  }

  /** Show the trip planner's map, with its trip fitted into the free part of the screen. */
  setPlan(show: PlanShow | null, free?: Room): void {
    const was = this.plan;
    this.plan = show;
    this.wait = 0;
    if (!show) return void (was && this.wholeCity());
    if (!free) return;
    if (!this.streets) {
      this.streets = new Path2D();
      for (const [a, b] of show.streets) {
        this.streets.moveTo(a.x, a.z);
        this.streets.lineTo(b.x, b.z);
      }
    }
    const { from, to, journey } = show;
    const all = show.bus ? show.bus.focus : from && to ? [from, to, ...(journey?.legs.flatMap((l) => l.stops) ?? [])] : this.stations();
    const [xs, zs] = [all.map((p) => p.x), all.map((p) => p.z)];
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const k = Math.min(0.25, Math.max(40, free.w - 90) / (x1 - x0 + 1), Math.max(30, free.h - 96) / (z1 - z0 + 1));
    this.train = null;
    this.aim = { x: (x0 + x1) / 2 - (free.x + free.w / 2 - width() / 2) / k, z: (z0 + z1) / 2 - (free.y + free.h / 2 - this.middle()) / k, k };
  }

  /** Every station on show. */
  private stations(): Station[] {
    return [...this.net.lines.flatMap((l) => l.stations), ...(this.future ? stationsOf(this.future.data) : [])];
  }

  private zoom(by: number, sx: number, sy: number): void {
    const k = Math.max(this.fit().k * 0.3, Math.min(NEAREST, this.k * by));
    const [dx, dy] = [sx - width() / 2, sy - this.middle()];
    this.x += dx / this.k - dx / k;
    this.z += dy / this.k - dy / k;
    this.k = k;
    this.wait = 0;
  }

  private middle = () => height() / 2 - this.lift;

  private fit() {
    const all = [...this.stations(), ...SUBURBS];
    const [x0, x1, z0, z1] = [Math.min(...all.map((s) => s.x)), Math.max(...all.map((s) => s.x)), Math.min(...all.map((s) => s.z)), Math.max(...all.map((s) => s.z))];
    return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, k: Math.min((width() - 50) / (x1 - x0), (height() - (this.lift ? 2 * this.lift + 190 : height() < 500 ? 200 : 260)) / (z1 - z0)) };
  }

  wholeCity(): void {
    this.train = null;
    this.aim = this.fit();
  }

  flyTo(x: number, z: number): void {
    this.train = null;
    this.aim = { x, z, k: Math.max(this.k, CLOSE) };
  }

  follow(t: TrainState): void {
    this.train = t;
    this.aim = null;
    this.k = Math.max(this.k, CLOSE);
  }

  private at: At = (x, z) => [(x - this.x) * this.k + width() / 2, (z - this.z) * this.k + this.middle()];

  private under(sx: number, sy: number): Hit | null {
    let near = 26;
    let hit: Hit | null = null;
    const look = (x: number, z: number, h: typeof hit, bias = 0) => {
      const [px, py] = this.at(x, z);
      const d = Math.hypot(px - sx, py - sy) - bias;
      if (d < near) [near, hit] = [d, h];
    };
    if (this.plan?.bus) {
      for (const b of this.plan.bus.live) look(b.x, b.z, { bus: b.id });
      return hit;
    }
    for (const s of this.stations()) look(s.x, s.z, { station: s.id });
    // Close up, a train is easier to hit than the station it stands at.
    if (this.k > 0.03) for (const t of this.tables.flatMap((x) => x.trains)) if (t.running) look(t.line.alignment.point(t.d).x, t.line.alignment.point(t.d).z, { train: t }, 4);
    return hit;
  }

  update(dt: number, picked: TrainState | null, labels: boolean): void {
    const { canvas } = this;
    const [w, h] = [width(), height()];
    if (this.wide !== w) {
      const f = this.fit();
      if (!this.wide) Object.assign(this, f);
      this.wide = w;
      this.wait = 0;
    }
    if (this.train && !this.train.running) this.train = null;
    if (this.train) {
      const p = this.train.line.alignment.point(this.train.d);
      const e = 1 - Math.exp(-dt * 5);
      this.x += (p.x - this.x) * e;
      this.z += (p.z - this.z) * e;
    } else if (this.aim) {
      const e = 1 - Math.exp(-dt * 6);
      this.x += (this.aim.x - this.x) * e;
      this.z += (this.aim.z - this.z) * e;
      this.k *= (this.aim.k / this.k) ** e;
      if (Math.abs(this.aim.k / this.k - 1) < 0.002 && Math.hypot(this.aim.x - this.x, this.aim.z - this.z) * this.k < 0.5) this.aim = null;
      this.wait = 0;
    }
    // Trains move slowly at this scale, so an old phone can rest between pictures.
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = this.train ? 0.05 : 0.15;
    const dpr = Math.min(2, devicePixelRatio);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) [canvas.width, canvas.height] = [Math.round(w * dpr), Math.round(h * dpr)];
    const c = canvas.getContext("2d")!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#1b222b";
    c.fillRect(0, 0, w, h);
    if (this.water) {
      const [ox, oz] = this.at(0, 0);
      c.setTransform(dpr * this.k, 0, 0, dpr * this.k, dpr * ox, dpr * oz);
      c.fillStyle = "#16384a";
      c.fill(this.water, "evenodd");
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (this.plan) return this.drawPlan(c, this.plan, dpr, w, h);
    this.local?.drawRoads(c, dpr, this.k, this.at(0, 0), 1);
    this.local?.draw(c, this.on, dpr, this.k, this.at(0, 0), this.k > 0.05 ? 1.8 : 1.35);
    if (this.future) drawFuture(c, this.future, this.at, this.k > 0.05 ? 1.8 : 1.35);
    drawNetwork(c, this.net, this.tables, this.at, this.k > 0.05 ? 1.8 : 1.35, picked);
    if (labels) this.names(c, w, h);
  }

  private drawPlan(c: CanvasRenderingContext2D, { areas, from, to, journey, bus }: PlanShow, dpr: number, w: number, h: number): void {
    const { at } = this;
    const line = (points: { x: number; z: number }[], colour: string, wide: number, dash: number[] = []) => {
      c.beginPath();
      for (const p of points) c.lineTo(...at(p.x, p.z));
      c.setLineDash([]);
      c.strokeStyle = "#0c1118";
      c.lineWidth = wide + 3;
      if (!dash.length) c.stroke();
      c.setLineDash(dash);
      c.strokeStyle = colour;
      c.lineWidth = wide;
      c.stroke();
      c.setLineDash([]);
    };
    c.lineJoin = c.lineCap = "round";
    if (this.local?.hasRoads) this.local.drawRoads(c, dpr, this.k, at(0, 0), 0.8);
    else if (this.streets) {
      const [ox, oz] = at(0, 0);
      c.setTransform(dpr * this.k, 0, 0, dpr * this.k, dpr * ox, dpr * oz);
      c.strokeStyle = "#39434f";
      c.lineWidth = 1.2 / this.k;
      c.stroke(this.streets);
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    c.globalAlpha = journey || bus?.stops.length ? 0.4 : 1;
    drawNetwork(c, this.net, [], at, this.k > 0.05 ? 1.8 : 1.35, null);
    c.globalAlpha = 1;

    const taken: [x0: number, y0: number, x1: number, y1: number][] = [];
    /** Write something unless it would cover what is already written. */
    const label = (s: string, x: number, y: number, ink: string, box?: string, must = false) => {
      const wide = c.measureText(s).width;
      const left = Math.max(4, Math.min(w - wide - 4, x - wide / 2));
      const r: (typeof taken)[number] = [left - 6, y - 11, left + wide + 6, y + 11];
      if (r[2] < 0 || r[0] > w || r[3] < 0 || r[1] > h || (!must && taken.some((t) => r[0] < t[2] && t[0] < r[2] && r[1] < t[3] && t[1] < r[3]))) return;
      taken.push(r);
      if (box) {
        c.fillStyle = box;
        c.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
      } else {
        c.lineWidth = 4;
        c.strokeStyle = "#0c1118";
        c.strokeText(s, left, y);
      }
      c.fillStyle = ink;
      c.fillText(s, left, y);
    };
    c.textBaseline = "middle";
    c.font = '700 14px system-ui, "Noto Sans Tamil", sans-serif';
    if (bus) {
      for (const b of bus.live) {
        const [x, y] = at(b.x, b.z);
        taken.push([x - 11, y - 11, x + 11, y + 11]);
      }
      this.drawBuses(c, bus, line, label);
    }
    if (from && to) {
      const legs = journey?.legs ?? [];
      const feet = [from, ...legs.flatMap((l) => [l.from, l.to]), to];
      for (let i = 0; i < feet.length; i += 2) line([feet[i], feet[i + 1]], "#e8edf2", 3, [1, 7]);
      for (const l of legs) line(l.from.station ? track(l.from.station, l.to.station!) : l.stops, colourOf(l), 6);
      const dot = (p: { x: number; z: number }, r: number, fill: string, edge: string) => {
        const [x, y] = at(p.x, p.z);
        taken.push([x - r, y - r, x + r, y + r]);
        c.beginPath();
        c.arc(x, y, r, 0, 7);
        c.fillStyle = fill;
        c.fill();
        c.lineWidth = 2.5;
        c.strokeStyle = edge;
        c.stroke();
      };
      for (const l of legs) for (const s of [l.from, l.to]) dot(s, 5, "#ffffff", "#0c1118");
      for (const [p, colour] of [[from, "#7be0a0"], [to, "#f2b705"]] as const) {
        dot(p, 8, colour, "#0c1118");
        const [x, y] = at(p.x, p.z);
        label(nameOf(p), x, y + (p.z > (p === from ? to : from).z ? 22 : -22), "#0b0e13", colour, true);
      }
      for (const l of legs) {
        const mid = l.stops[l.stops.length >> 1];
        if (!l.from.station && l.name) label(l.name, ...at(mid.x, mid.z), "#0b0e13", colourOf(l));
      }
      c.font = '600 13px system-ui, "Noto Sans Tamil", sans-serif';
      for (const l of legs) for (const s of [l.from, l.to]) label(nameOf(s), at(s.x, s.z)[0], at(s.x, s.z)[1] + 18, "#eef2f6");
    }
    c.font = '500 12px system-ui, "Noto Sans Tamil", sans-serif';
    const pinned = [from?.name, to?.name];
    for (const p of areas) if (!pinned.includes(p.name)) label(nameOf(p), ...at(p.x, p.z), "#9aa6b2");
  }

  private drawBuses(c: CanvasRenderingContext2D, { stops, live, picked }: BusShow, line: (points: { x: number; z: number }[], colour: string, wide: number) => void, label: (s: string, x: number, y: number, ink: string, box?: string, must?: boolean) => void): void {
    if (!stops.length) return;
    line(stops, COLOURS[0], 5);
    c.fillStyle = "#ffffff";
    c.beginPath();
    for (const s of stops) {
      const [x, y] = this.at(s.x, s.z);
      c.moveTo(x + 2.5, y);
      c.arc(x, y, 2.5, 0, 7);
    }
    c.fill();
    for (const b of [...live].sort((a, z) => Number(a.id === picked) - Number(z.id === picked))) {
      const on = b.id === picked;
      const size = on ? 1.4 : 1;
      c.save();
      c.translate(...this.at(b.x, b.z));
      // An arrowhead: the way the bus is facing.
      c.rotate((b.heading * Math.PI) / 180);
      c.beginPath();
      for (const [x, y] of [[0, -11], [8, 8], [0, 4], [-8, 8]]) c.lineTo(x * size, y * size);
      c.closePath();
      c.fillStyle = on ? "#ffffff" : "#f2b705";
      c.strokeStyle = "#0c1118";
      c.lineWidth = 2.5;
      c.stroke();
      c.fill();
      c.restore();
    }
    const [a, z] = [stops[0], stops[stops.length - 1]];
    for (const s of [a, z]) label(nameOf(s), this.at(s.x, s.z)[0], this.at(s.x, s.z)[1] + (s.z >= (s === a ? z : a).z ? 20 : -20), "#0b0e13", "#eef2f6", true);
    c.font = '600 13px system-ui, "Noto Sans Tamil", sans-serif';
    if (this.k > 0.03) for (const s of stops) label(nameOf(s), this.at(s.x, s.z)[0], this.at(s.x, s.z)[1] + 16, "#eef2f6");
  }

  private names(c: CanvasRenderingContext2D, w: number, h: number): void {
    c.font = '600 13px system-ui, "Noto Sans Tamil", sans-serif';
    c.textBaseline = "middle";
    const taken: [number, number, number][] = [];
    const major = (s: Station) => (this.net.byId.get(s.id)?.length ?? 1) > 1 || endsLine(s);
    const all = this.stations().sort((a, b) => Number(major(b)) - Number(major(a)));
    const named = new Set<string>();
    for (const s of all) {
      if (named.has(s.name)) continue;
      named.add(s.name);
      if (this.k < 0.02 && !major(s)) continue;
      const [x, y] = this.at(s.x, s.z);
      const wide = c.measureText(nameOf(s)).width;
      const left = x + wide + 18 > w ? x - wide - 12 : x + 12;
      if (left < -wide || x > w || y < 0 || y > h || taken.some(([a, b, n]) => Math.abs(b - y) < 17 && left < a + n + 6 && a < left + wide + 6)) continue;
      taken.push([left, y, wide]);
      c.lineWidth = 4;
      c.strokeStyle = "#0c1118";
      c.strokeText(nameOf(s), left, y);
      c.fillStyle = s.stop && !isFuture(s.id) ? "#eef2f6" : "#b3bdc7";
      c.fillText(nameOf(s), left, y);
    }
    if (!this.local || !this.on.rail) return;
    for (const s of this.local.data.stations) {
      if (this.k < 0.02 && !s.major) continue;
      const [x, y] = this.at(s.x, s.z);
      if (x < -20 || x > w || y < 0 || y > h) continue;
      c.fillStyle = "#1b222b";
      c.strokeStyle = RAIL_COLOUR;
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, 3.5, 0, 7);
      c.fill();
      c.stroke();
      const wide = c.measureText(nameOf(s)).width;
      const left = x + wide + 18 > w ? x - wide - 12 : x + 12;
      if (named.has(s.name) || taken.some(([a, b, n]) => Math.abs(b - y) < 17 && left < a + n + 6 && a < left + wide + 6)) continue;
      taken.push([left, y, wide]);
      c.lineWidth = 4;
      c.strokeStyle = "#0c1118";
      c.strokeText(nameOf(s), left, y);
      c.fillStyle = "#dccbff";
      c.fillText(nameOf(s), left, y);
    }
  }
}
