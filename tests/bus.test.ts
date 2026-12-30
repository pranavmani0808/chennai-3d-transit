import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { coming, locate, nextTimes, numbers, parse, timetabled, waysOf } from "../src/sim/bus.ts";
import { toXZ } from "../src/sim/geo.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { Transit } from "../src/sim/plan.ts";
import { LineTimetable } from "../src/sim/timetable.ts";

const json = (n: string) => JSON.parse(readFileSync(new URL(`../public/data/${n}`, import.meta.url), "utf8"));
const net = buildNetwork(json("metro.json"));
const transit = new Transit(json("transit.json"), net, net.lines.map((l) => new LineTimetable(l)));
const all = numbers(transit);
/** Copies of this project shared without MTC's bus timetable (see pipeline/without_buses.py) have nothing to check here. */
const noBuses = !all.size;

test("every bus number has ways to go, busiest first, with times that move forward", { skip: noBuses }, () => {
  assert.ok(all.size > 600, String(all.size));
  for (const [name, routes] of all) {
    const ways = waysOf(transit, routes);
    assert.ok(ways.length && ways.every((w, i) => w.stops.length > 1 && w.trips > 0 && (!i || w.trips <= ways[i - 1].trips)), name);
    assert.ok(routes.every((r) => r.works.length), `${name}: no MTC id`);
  }
  const way = waysOf(transit, all.get("21G")!)[0];
  const times = nextTimes(transit, way, 9 * 3600, 3);
  assert.ok(times.every((t) => t >= 9 * 3600 && t < 11 * 3600), "a 21G soon at every stop");
});

test("a live bus is put on its route, between the right stops", { skip: noBuses }, () => {
  const route = all.get("21G")!.find((r) => r.stops.length > 40)!;
  const [a, b] = [route.stops[10], route.stops[11]].map((i) => transit.stops[i]);
  const bus = { id: "K1", plate: "", x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, heading: (Math.atan2(b.x - a.x, a.z - b.z) * 180) / Math.PI, age: 0, work: route.works[0], kinds: [] };
  const spot = locate(transit, all.get("21G")!, bus)!;
  assert.equal(spot.stops[spot.next], transit.stops[spot.route.stops[11]]);
  assert.ok(spot.eta.every((s, i) => s >= 0 && (!i || s >= spot.eta[i - 1])));
  assert.equal(locate(transit, all.get("21G")!, { ...bus, x: 90000 }), null, "far from its route");
  assert.equal(locate(transit, all.get("21G")!, { ...bus, work: "nope" }), null, "a variant we do not have");
});

test("the live service's answer is read, and silent or broken buses are left out", () => {
  const bus = { bus: "J1727", plate: "TN01AN3603", lat: 13.02155, lon: 80.0154, bearing: 56, fix_age_s: 219, service: "Express, Small bus", ac: true };
  const got = parse({ buses: [{ ...bus, trip_id: "3577-SE-DOWN-97931" }, { ...bus, trip_id: "new-115-K0861-20261229" }, { ...bus, fix_age_s: 9000 }, { ...bus, lat: NaN }] });
  assert.deepEqual(got.map((b) => b.work), ["3577", "115"]);
  assert.deepEqual([got[0].x, got[0].z], toXZ(80.0154, 13.02155));
  assert.deepEqual(got[0].kinds, ["Express", "Small bus", "AC"]);
});

test("a stop's list has the buses that go on from it, soonest first, and a live bus stands for its own row", { skip: noBuses }, () => {
  const route = all.get("21G")!.find((r) => r.stops.length > 40)!;
  const stop = route.stops[14];
  const now = 9 * 3600;
  const planned = timetabled(transit, stop, now, 3, 20);
  assert.ok(planned.length > 3 && planned.length <= 20);
  assert.ok(planned.every((c, i) => c.age === null && c.wait >= 0 && c.wait <= 3600 && (!i || c.wait >= planned[i - 1].wait)));
  assert.ok(planned.every((c) => c.end !== transit.stops[stop]));
  // None at 3 at night, so the first ones of the morning are given.
  assert.ok(timetabled(transit, route.stops[0], 2.5 * 3600, 3, 20).length > 0);
  // Its last stop has none of its own to go on with.
  const last = route.stops[route.stops.length - 1];
  assert.ok(timetabled(transit, last, now, 3, 20).every((c) => c.end !== transit.stops[last]));
  const [a, b] = [route.stops[10], route.stops[11]].map((i) => transit.stops[i]);
  const bus = { id: "K1", plate: "", x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, heading: (Math.atan2(b.x - a.x, a.z - b.z) * 180) / Math.PI, age: 30, work: route.works[0], kinds: [] };
  const end = transit.stops[last];
  const mine = [{ name: "21G", start: transit.stops[route.stops[0]], end, wait: 300, reach: null, age: null, id: null }, { name: "21G", start: transit.stops[route.stops[0]], end, wait: 3000, reach: null, age: null, id: null }];
  const list = coming(transit, stop, mine, new Map([["21G", [bus]]]), all);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, "K1");
  // Only those that go on to where someone wants to get off, with the time there.
  const off = route.stops[25];
  const mineTo = timetabled(transit, stop, now, 3, 20, off);
  assert.ok(mineTo.length > 1 && mineTo.every((c) => c.reach! > c.wait));
  const liveTo = coming(transit, stop, [], new Map([["21G", [bus]]]), all, off);
  assert.ok(liveTo.length === 1 && liveTo[0].reach! > liveTo[0].wait);
  assert.deepEqual(coming(transit, stop, [], new Map([["21G", [bus]]]), all, route.stops[3]), []);
  assert.ok(list[0].age === 30 && list[0].wait > 0 && list[1].wait === 3000);
  // One that has passed the stop, or was last heard from long ago, is not coming.
  assert.deepEqual(coming(transit, route.stops[8], mine, new Map([["21G", [bus]]]), all), mine);
  assert.deepEqual(coming(transit, stop, mine, new Map([["21G", [{ ...bus, age: 900 }]]]), all), mine);
});
