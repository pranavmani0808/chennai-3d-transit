import { endsLine, isFuture, stationsOf, type FutureShow } from "../sim/future.ts";
import type { Line, Network, Station } from "../sim/network.ts";
import type { LineTimetable, TrainState } from "../sim/timetable.ts";
import { nameOf } from "./lang.ts";
import { height, spot, width } from "./page.ts";

type At = (x: number, z: number) => [number, number];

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
  private x = 0;
  private z = 0;
  private k = 0;
  private aim: { x: number; z: number; k: number } | null = null;
  private wide = 0;
  private readonly fingers = new Map<number, { x: number; y: number }>();
  private wait = 0;

  constructor(net: Network, tables: LineTimetable[], tap: (hit: { station: string } | { train: TrainState }) => void) {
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
    for (const rings of polys)
      for (const r of rings) {
        for (let i = 0; i < r.length; i += 2) p[i ? "lineTo" : "moveTo"](r[i], r[i + 1]);
        p.closePath();
      }
    // The sea stops at the edge of the map data; carry it on.
    const sea = Math.max(...polys.flatMap(([o]) => o.filter((_, i) => !(i % 2))));
    p.rect(sea, -2e5, 4e5, 4e5);
    this.water = p;
  }

  setFuture(show: FutureShow | null): void {
    const was = this.future;
    this.future = show;
    this.wait = 0;
    // Make room for the longer lines, then go back.
    if (!was !== !show) this.wholeCity();
  }

  /** Every station on show. */
  private stations(): Station[] {
    return [...this.net.lines.flatMap((l) => l.stations), ...(this.future ? stationsOf(this.future.data) : [])];
  }

  private zoom(by: number, sx: number, sy: number): void {
    const k = Math.max(this.fit().k * 0.7, Math.min(NEAREST, this.k * by));
    const [dx, dy] = [sx - width() / 2, sy - this.middle()];
    this.x += dx / this.k - dx / k;
    this.z += dy / this.k - dy / k;
    this.k = k;
    this.wait = 0;
  }

  private middle = () => height() / 2 - this.lift;

  private fit() {
    const all = this.stations();
    const [x0, x1, z0, z1] = [Math.min(...all.map((s) => s.x)), Math.max(...all.map((s) => s.x)), Math.min(...all.map((s) => s.z)), Math.max(...all.map((s) => s.z))];
    return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, k: Math.min((width() - 50) / (x1 - x0), (height() - (this.lift ? 2 * this.lift + 190 : 260)) / (z1 - z0)) };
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

  private under(sx: number, sy: number): { station: string } | { train: TrainState } | null {
    let near = 26;
    let hit: { station: string } | { train: TrainState } | null = null;
    const look = (x: number, z: number, h: typeof hit, bias = 0) => {
      const [px, py] = this.at(x, z);
      const d = Math.hypot(px - sx, py - sy) - bias;
      if (d < near) [near, hit] = [d, h];
    };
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
    if (this.future) drawFuture(c, this.future, this.at, this.k > 0.05 ? 1.8 : 1.35);
    drawNetwork(c, this.net, this.tables, this.at, this.k > 0.05 ? 1.8 : 1.35, picked);
    if (labels) this.names(c, w, h);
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
  }
}
