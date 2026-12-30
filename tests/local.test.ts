import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { LocalTrains, type LocalJson, type RailJson } from "../src/sim/local.ts";
import { BUS_TYPES, busType, DEPOTS } from "../src/sim/bustype.ts";
import { Drive, readPaths } from "../src/sim/drive.ts";
import { Path } from "../src/sim/path.ts";
import { roadOf } from "../src/street/trip.ts";
import type { Leg } from "../src/sim/plan.ts";

const json = (name: string) => JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), "utf8"));
const rail = json("rail.json") as RailJson;
const trains = new LocalTrains(json("local.json") as LocalJson, rail);
/** Copies of this project shared without MTC's bus timetable (see pipeline/without_buses.py) have nothing to check here. */
const noBuses = !existsSync(new URL("../public/data/paths", import.meta.url));

test("local trains run by day and rest by night", () => {
  trains.update(9 * 3600, 2);
  const busy = trains.running.length;
  assert.ok(busy > 25 && busy < 90, `${busy} at 9 AM`);
  assert.equal(new Set(trains.running.map((t) => t.id)).size, busy);
  trains.update(2.5 * 3600, 2);
  assert.ok(trains.running.length <= 2, `${trains.running.length} at 2:30 AM`);
});

test("local trains move smoothly along the tracks, never jump and never go too fast", () => {
  const was = new Map<string, { x: number; z: number }>();
  let top = 0;
  for (let t = 8 * 3600; t < 9 * 3600; t += 5) {
    trains.update(t, 2);
    for (const r of trains.running) {
      const p = was.get(r.id);
      if (p) top = Math.max(top, Math.hypot(r.spot.x - p.x, r.spot.z - p.z) / 5);
      was.set(r.id, r.spot);
    }
  }
  assert.ok(top > 15 && top < 36, `${(top * 3.6).toFixed(0)} km/h`);
});

test("local trains take the tracks, not straight lines, and pass their stops", () => {
  trains.update(9 * 3600, 2);
  // A train that turns back, as at Chengalpattu, is on a new path from there.
  for (const r of trains.running) {
    const s = r.stops[r.next];
    assert.ok(r.path.nearest(s.x, s.z).off < 450, `${s.name} is ${r.path.nearest(s.x, s.z).off.toFixed(0)} m off`);
  }
});

test("trains the two ways never share a track, and a signal behind a train is red", () => {
  trains.update(9 * 3600, 2);
  const list = trains.running.filter((t) => t.nextIn > 0);
  for (const a of list) for (const b of list) {
    const off = Math.cos(a.spot.yaw - b.spot.yaw);
    if (a !== b && off < -0.9) assert.ok(Math.hypot(a.spot.x - b.spot.x, a.spot.z - b.spot.z) > 2.5, `${a.id} meets ${b.id}`);
  }
  const red = trains.signals.filter((s) => s.busy).length;
  assert.ok(red > 20 && red < list.length * 4, `${red} red for ${list.length} trains`);
  assert.ok(Math.max(...trains.running.map((t) => t.spot.y)) > 8, "none on the raised line");
});

test("a station's next trains come in order", () => {
  const i = trains.stops.findIndex((s) => s.name === "Guindy");
  const next = trains.leaving(i, 9 * 3600, 2);
  assert.equal(next.length, 4);
  assert.ok(next.every((n, k) => n.wait >= (next[k - 1]?.wait ?? 0)) && next[0].wait < 1200);
});

test("a path finds the place on it, and which pass along a road it is", () => {
  const p = new Path([[0, 0], [100, 0], [100, 10], [0, 10]]);
  assert.equal(p.length, 210);
  assert.deepEqual(p.nearest(50, 4), { d: 50, off: 4 });
  assert.equal(p.nearest(50, 4, 270).d, 160);
  assert.ok(Math.abs(p.spot(105).z - 5) < 1e-9);
});

test("a live bus drives on along its road between reports, and never backwards", () => {
  const road = new Path([[0, 0], [1000, 0], [1000, 1000]]);
  const heard = (x: number, age: number) => [{ id: "a", x, z: 5, heading: 90, age, work: "w", run: 200, kinds: [] }];
  const drive = new Drive();
  drive.hear(heard(500, 10), new Map([["w", road]]), 0);
  drive.step(0.1, 0);
  const bus = () => drive.buses.get("a")!;
  // 10 m/s for the 10 s since its position.
  assert.ok(Math.abs(bus().spot.x - 600) < 1 && bus().spot.z === 0);
  for (let t = 0; t < 20_000; t += 100) drive.step(0.1, t);
  const far = bus().d;
  assert.ok(far > 780 && far < 805, String(far));
  // The next report is behind where it was shown, so it waits.
  drive.hear(heard(700, 0), new Map([["w", road]]), 20_000);
  drive.step(0.1, 20_000);
  assert.equal(bus().d, far);
  // Unheard of for long, it stops; gone from the reports, it goes.
  for (let t = 20_000; t < 400_000; t += 100) drive.step(0.1, t);
  assert.ok(bus().d <= 700 + 90 * 10 + 1);
  drive.hear([], new Map(), 400_000);
  assert.equal(drive.buses.size, 0);
});

test("every bus number has its paths along the roads", { skip: noBuses }, () => {
  const transit = json("transit.json") as { routes: [number, string, number[], number[], unknown, string[]][] };
  const paths = readPaths(json("paths/21G.json"));
  const works = transit.routes.filter((r) => r[0] === 0 && r[1] === "21G").flatMap((r) => r[5]);
  assert.ok(works.some((w) => paths.get(w)!.length > 15_000));
});

test("a live bus's kind comes only from its own data, and MTC's figures add up", () => {
  assert.equal(busType({ kinds: [] }), null);
  assert.equal(busType({ kinds: ["Electric"] }), null);
  assert.equal(busType({ kinds: ["Low floor"] }), "deluxe");
  assert.equal(busType({ kinds: ["Deluxe", "AC", "Electric"] }), "ac");
  assert.equal(busType({ kinds: ["Deluxe", "Premium"] }), "gold");
  assert.equal(busType({ kinds: ["Express", "Small bus"] }), "small");
  assert.equal(busType({ kinds: ["Low floor", "Electric"] }), "evdeluxe");
  // MTC's total leaves out its 9 premium services.
  assert.equal(BUS_TYPES.reduce((n, t) => n + t.services, 0), 3988 + 9);
  assert.equal(DEPOTS.reduce((n, d) => n + d[2], 0), 4304);
  assert.equal(DEPOTS.reduce((n, d) => n + d[3], 0), 3988);
});

test("a trip by local train follows the tracks from its first stop to its last", () => {
  trains.update(9 * 3600, 2);
  for (const t of trains.running) {
    const part = t.stops.slice(1, 6);
    const way = trains.way(part)!;
    assert.ok(way, part.map((s) => s.name).join());
    const far = (p: readonly (number | undefined)[], s: { x: number; z: number }) => Math.hypot(p[0]! - s.x, p[1]! - s.z);
    assert.ok(far(way[0], part[0]) < 300 && far(way[way.length - 1], part[part.length - 1]) < 300, part[0].name);
    const straight = part.slice(1).reduce((n, s, i) => n + far([s.x, s.z], part[i]), 0);
    assert.ok(new Path(way).length < straight * 1.5 + 500);
  }
  assert.equal(trains.way([trains.stops[0], trains.stops[50]]), null);
});

test("a trip by bus follows its road, unless the road does not fit", () => {
  const road = new Path([[0, 0], [1000, 0], [1000, 1000]]);
  const leg = (...at: number[][]) => ({ stops: at.map(([x, z]) => ({ x, z })) }) as unknown as Leg;
  assert.deepEqual(roadOf(leg([500, 10], [990, 500]), road), [[500, 0], [1000, 0], [1000, 500]]);
  assert.equal(roadOf(leg([990, 500], [500, 10]), road), null, "the other way");
  assert.equal(roadOf(leg([500, 900], [990, 500]), road), null, "too far off");
});
