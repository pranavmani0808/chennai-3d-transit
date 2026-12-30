import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Flow, signal, streetOf, type Street } from "../src/sim/flow.ts";
import { steps } from "../src/sim/local.ts";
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
