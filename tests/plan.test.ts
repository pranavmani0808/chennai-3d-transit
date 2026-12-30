import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { busFare } from "../src/sim/busfare.ts";
import { search, type Place, type PlaceRow } from "../src/sim/door.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { BUS, METRO, RAIL, Transit, type Journey } from "../src/sim/plan.ts";
import { LineTimetable } from "../src/sim/timetable.ts";

const json = (n: string) => JSON.parse(readFileSync(new URL(`../public/data/${n}`, import.meta.url), "utf8"));
const net = buildNetwork(json("metro.json"));
const transit = new Transit(json("transit.json"), net, net.lines.map((l) => new LineTimetable(l)));
const places: Place[] = (json("places.json") as PlaceRow[]).map(([name, ta, near, x, z, rank, also]) => ({ name, nameTa: ta || null, near, x, z, rank, also }));
const find = (q: string) => search(places, q, 6)[0];
const NOON = 12 * 3600;
const WEDNESDAY = 3;
/** Copies of this project shared without MTC's bus timetable (see pipeline/without_buses.py) have nothing to check here. */
const noBuses = !transit.stops.some((s) => s.kind === BUS);

/** Everything that must hold for a way to be possible. */
function sound(j: Journey, time: number, name: string) {
  let at = j.leave;
  assert.ok(j.leave >= time - 1, `${name}: leaves before now`);
  for (const l of j.legs) {
    assert.ok(l.leave >= at + l.walk.seconds - 1, `${name}: misses ${l.name}`);
    assert.ok(l.arrive >= l.leave && l.stops.length > 1 && l.from !== l.to, `${name}: ${l.name} goes nowhere`);
    at = l.arrive;
  }
  assert.ok(Math.abs(j.arrive - at - j.end.seconds) <= 121, `${name}: arrival`);
}

test("every way can really be made, and each choice is best at what it says", { skip: noBuses }, () => {
  const some = places.filter((_, i) => i % 97 === 0);
  let found = 0;
  const used = new Set<number>();
  for (const a of some)
    for (const b of some.slice(0, 4)) {
      if (a === b) continue;
      const { fastest, easiest, direct } = transit.plan(a, b, NOON, WEDNESDAY);
      const name = `${a.name} to ${b.name}`;
      if (!fastest || !easiest) {
        assert.ok(direct.walk, `${name}: nothing found`);
        continue;
      }
      found++;
      sound(fastest, NOON, name);
      sound(easiest, NOON, name);
      for (const l of [...fastest.legs, ...easiest.legs]) used.add(l.kind);
      assert.ok(fastest.arrive <= easiest.arrive + 180 * 3, `${name}: the fastest is slower`);
      assert.ok(easiest.legs.length <= fastest.legs.length || easiest.walk < fastest.walk, `${name}: the easiest is harder`);
    }
  assert.ok(found > 70, String(found));
  assert.deepEqual([...used].sort(), [BUS, RAIL, METRO]);
});

test("a trip can keep to one way of travelling", { skip: noBuses }, () => {
  const [a, b] = [find("tambaram"), find("guindy")];
  for (const only of [BUS, RAIL, METRO] as const) {
    const { fastest } = transit.plan(a, b, NOON, WEDNESDAY, only);
    assert.ok(fastest, `kind ${only}`);
    sound(fastest, NOON, `kind ${only}`);
    assert.ok(fastest.legs.every((l) => l.kind === only));
    const [first] = fastest.legs;
    const next = transit.departures(first, first.leave, WEDNESDAY);
    assert.equal(next[0].leave, first.leave);
    assert.ok(next.every((d, i) => !i || d.leave >= next[i - 1].leave) && next.length > 1);
  }
  // The metro does not reach Tambaram, so it starts with an auto.
  assert.equal(transit.plan(a, b, NOON, WEDNESDAY, METRO).fastest!.legs[0].walk.walk, false);
});

test("trips people know", () => {
  const rail = transit.plan(find("Tambaram"), find("Chennai Fort railway station"), 7 * 3600, WEDNESDAY).easiest!;
  assert.ok(rail.legs.some((l) => l.kind === RAIL), "Tambaram to Fort by suburban train");
  const at = (id: string) => net.byId.get(id)![0];
  const metro = transit.plan(at("chennai-international-airport"), at("guindy"), NOON, WEDNESDAY).fastest!;
  assert.deepEqual(metro.legs.map((l) => l.kind), [METRO]);
  assert.ok(metro.metroFare > 0);
});

test("late at night and on Sundays", () => {
  const [a, b] = [find("Velachery"), find("Egmore")];
  for (const time of [0, 600, 3 * 3600, 23.9 * 3600]) for (const day of [0, 1, 6]) sound(transit.plan(a, b, time, day).fastest!, time, `at ${time} on day ${day}`);
  const [week, sunday] = [WEDNESDAY, 0].map((day) => json("transit.json").routes.filter((r: [number, string, number[], number[], [number, number[]][]]) => r[0] === RAIL && r[4].some(([d]) => d & (day ? 1 : 2))).length);
  assert.ok(week > 300 && sunday > 300 && week !== sunday);
});

test("a search is quick enough for a slow phone", () => {
  const [a, b] = [find("Tambaram"), find("Ennore")];
  transit.plan(a, b, NOON, WEDNESDAY);
  const t = performance.now();
  for (let i = 0; i < 10; i++) transit.plan(a, b, NOON + i, WEDNESDAY);
  const each = (performance.now() - t) / 10;
  console.log(`${each.toFixed(0)} ms a search`);
  assert.ok(each < 150, `${each} ms`);
});

test("bus fares follow MTC's table", { skip: noBuses }, () => {
  assert.deepEqual(busFare(0, 0), { ordinary: 5, deluxe: 11 });
  assert.deepEqual(busFare(0, 2), { ordinary: 5, deluxe: 11 });
  // Between stages, both the one before and the one after are paid for.
  assert.deepEqual(busFare(1, 5), { ordinary: 7, deluxe: 15 });
  assert.deepEqual(busFare(0, 200), { ordinary: 24, deluxe: 49 });
  // MTC's own list puts Tambaram seven stages after Guindy on the 21G.
  const stop = (name: string) => transit.stops.find((s) => s.name === name)!;
  const { fastest, easiest } = transit.plan(stop("Tambaram West Bus Stand"), stop("Mylapore Tank"), NOON, WEDNESDAY);
  for (const j of [fastest!, easiest!]) for (const l of j.legs) if (l.fare) assert.ok(l.fare.ordinary >= 5 && l.fare.ordinary < l.fare.deluxe);
});
