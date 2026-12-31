import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Flow, inWay, signal, streetOf, type Body, type Street } from "../src/sim/flow.ts";
import { Drive } from "../src/sim/drive.ts";
import { Driver, haltsOn } from "../src/sim/driver.ts";
import { steps } from "../src/sim/local.ts";
import { Path } from "../src/sim/path.ts";
import { mulberry32 } from "../src/vendor/cm3d/utils/random.ts";

const square = (k: string): Street[] => {
  const t = JSON.parse(readFileSync(new URL(`../public/data/near/${k}.json`, import.meta.url), "utf8"));
  return t.roads.map(([lanes, half, one, , , row, lights]: [number, number, number, number, number, number[], number[]?]) => streetOf(steps<[number, number, number]>(row, 3, 0.2).map(([x, z, y]) => [x, y, z]), half / 10, lanes, !!one, lights));
};

test("traffic around Kathipara keeps moving, never jumps, and climbs the flyovers", () => {
  const flow = new Flow(120, 480, mulberry32(3));
  for (const k of ["0_2", "0_1", "-1_2", "1_2"]) flow.add(k, square(k));
  let [far, high, sum, n] = [0, 0, 0, 0];
  for (let i = 0; i < 60 * 60; i++) {
    const was = new Map(flow.cars.map((c) => [c, [c.x, c.y, c.z]]));
    flow.step(1 / 60, 434, 4699);
    for (const c of flow.cars) {
      const w = was.get(c);
      if (w) far = Math.max(far, Math.hypot(c.x - w[0], c.z - w[2]));
      high = Math.max(high, c.y);
      sum += c.v;
      n++;
    }
  }
  assert.ok(flow.cars.length > 60, `${flow.cars.length} cars`);
  assert.ok(far < 1.4, `${far} m in one picture`);
  assert.ok(high > 6, `${high} m up`);
  assert.ok(sum / n > 4, `${sum / n} m/s`);
});

test("cars wait at red, go at green, and do not run into each other", () => {
  const road = streetOf([[0, 0, 0], [400, 0, 0]], 3.7, 2, true, [300, 0, 0, 0]);
  const on = streetOf([[400, 0, 0], [900, 0, 0]], 3.7, 2, true);
  const flow = new Flow(30, 600, mulberry32(5));
  flow.add("a", [road, on]);
  let [ran, crossed] = [0, 0];
  for (let i = 0; i < 60 * 150; i++) {
    const was = new Map(flow.cars.map((c) => [c, c.d]));
    flow.step(1 / 60, 300, 0);
    for (const c of flow.cars) {
      const before = was.get(c);
      if (c.street !== road || before === undefined || before + c.length / 2 > 300 || c.d + c.length / 2 <= 300) continue;
      crossed++;
      if (signal(0, 0, flow.time) === "red") ran++;
    }
    for (const lane of [0, 1]) {
      const l = flow.cars.filter((c) => c.street === road && c.lane === lane).sort((a, b) => a.d - b.d);
      for (let k = 1; k < l.length; k++) assert.ok(l[k].d - l[k - 1].d > (l[k].length + l[k - 1].length) / 2 - 0.3, "touching");
    }
  }
  assert.ok(crossed > 10, `${crossed} crossed`);
  assert.equal(ran, 0);
});

test("both ways at a junction are never green together", () => {
  for (let t = 0; t < 96; t += 0.5) assert.ok(signal(4, 0, t) === "red" || signal(4, 1, t) === "red");
});

const body = (x: number, z: number, way: number, more: Partial<Body> = {}): Body => ({ x, y: 0, z, yaw: (way * Math.PI) / 180, length: 4, wide: 2, v: 8, ...more });

test("a car sees what is in its way or about to cross it, and nothing else", () => {
  const me = body(0, 0, 0);
  assert.equal(inWay(me, body(12, 0, 0)), 8);
  assert.equal(inWay(me, body(12, 3.2, 0)), null, "the next lane");
  assert.equal(inWay(me, body(-12, 0, 0)), null, "behind");
  assert.equal(inWay(me, body(12, 0, 180)), null, "the other side of a bend");
  assert.equal(inWay(me, body(12, 0, 0, { y: 6 })), null, "on the flyover above");
  assert.ok(inWay(me, body(12, 9, 90)) !== null, "coming across");
  assert.equal(inWay(me, body(12, 9, -90)), null, "gone across");
});

test("two roads that cross without signals: cars and a standing bus are not driven through", () => {
  const flow = new Flow(24, 400, mulberry32(9));
  // Both are one road each, so nobody turns.
  flow.add("a", [streetOf([[-300, 0, 0], [300, 0, 0]], 1.9, 1, true), streetOf([[0, 0, -300], [0, 0, 300]], 1.9, 1, true)]);
  const bus = body(150, 0, 0, { length: 11.3, wide: 2.5, v: 0 });
  let [through, hits] = [0, 0];
  for (let i = 0; i < 60 * 60; i++) {
    flow.buses = i < 60 * 8 ? [bus] : [];
    const was = new Map(flow.cars.map((c) => [c, c.x]));
    flow.step(1 / 60, 0, 0);
    for (const c of flow.cars) if (flow.buses.length && Math.abs(c.z) < 2 && was.get(c)! < 140 && c.x > 146) through++;
    const [a, b] = [flow.cars.filter((c) => c.street.box[1] === 0), flow.cars.filter((c) => c.street.box[1] !== 0)];
    for (const c of a) for (const d of b) if (Math.abs(c.x - d.x) < (c.length + d.wide) / 2 - 0.3 && Math.abs(c.z - d.z) < (d.length + c.wide) / 2 - 0.3) hits++;
  }
  assert.equal(through, 0);
  assert.ok(hits < 60, `${hits} pictures with two cars in one place`);
});

test("a live bus waits for the car ahead, but not for ever", () => {
  const drive = new Drive();
  const road = new Path([[0, 0], [2000, 0]]);
  drive.hear([{ id: "a", x: 100, z: 0, heading: 90, age: 0, work: "w", run: 200, kinds: [] }], new Map([["w", road]]), 0);
  drive.step(0, 0);
  const at = () => drive.buses.get("a")!.d;
  assert.equal(at(), 100);
  for (let t = 0; t < 30_000; t += 100) drive.step(0.1, t, () => 1);
  assert.ok(at() < 101, `${at()}`);
  for (let t = 30_000; t < 60_000; t += 100) drive.step(0.1, t, () => 1);
  assert.ok(at() > 200, `${at()}`);
});

test("the driving game: stops served and missed, a red signal, a bump, and the end", () => {
  const halts = haltsOn([[0, "A"], [300, "B"], [600, "C"], [610, "too close"], [900, "D"], [20, "behind"]].map(([x, name]) => ({ name: String(name), nameTa: null, x: Number(x), z: 5 })), new Path([[0, 0], [1200, 0]]));
  assert.deepEqual(halts.map((s) => s.name), ["A", "B", "C", "D"]);
  const me = new Driver(halts, 1200);
  const said: string[] = [];
  /** Go until `till`, then brake to a stand, and wait for the doors. */
  const to = (till: number, room = () => Infinity, light: (d: number) => Parameters<Driver["step"]>[2] = () => null) => {
    for (let i = 0; i < 60 * 90; i++) {
      [me.go, me.brake] = [me.d < till, me.d >= till];
      const s = me.step(1 / 60, room(), light(me.d));
      if (s) said.push(s);
      if (s === "leave" || s === "end") return;
      if (me.d >= till && me.v === 0 && !me.doors) return;
    }
  };
  to(275);
  assert.deepEqual(said.splice(0), ["doors", "leave"]);
  assert.ok(Math.abs(me.d - 300) < 15);
  // Past C without stopping, over a red line on the way.
  to(700, undefined, (d) => ({ to: 450 - d, red: true, key: "1/0" }));
  assert.deepEqual(said.splice(0), ["red", "missed"]);
  // Something stands in the way: one bump, however long it stands.
  let n = 0;
  to(872, () => (n++ > 200 && n < 600 ? 0 : 1e3));
  assert.deepEqual(said.splice(0), ["bump", "doors", "end"]);
  assert.deepEqual(me.score, { served: 2, missed: 1, reds: 1, bumps: 1 });
});

test("a bus sees the signals ahead on its own way only", () => {
  const flow = new Flow(1, 600, mulberry32(1));
  flow.add("a", [streetOf([[0, 0, 0], [400, 0, 0]], 3.7, 2, false, [100, 0, 7, 0, 60, 1, 8, 0])]);
  flow.step(0.1, 100, 0);
  const near = flow.light(body(50, -2, 0, { length: 10 }))!;
  assert.equal(near.key, "7/0");
  assert.ok(Math.abs(near.to - 45) < 0.1);
  assert.equal(flow.light(body(100, 2, 180, { length: 10 }))!.key, "8/0");
  assert.equal(flow.light(body(150, -2, 0)), null);
});
