import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { doorToDoor, FAR_WALK, search, type Place, type PlaceRow } from "../src/sim/door.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { LineTimetable } from "../src/sim/timetable.ts";

const json = (n: string) => JSON.parse(readFileSync(new URL(`../public/data/${n}`, import.meta.url), "utf8"));
const net = buildNetwork(json("metro.json"));
const tables = net.lines.map((l) => new LineTimetable(l));
const places: Place[] = (json("places.json") as PlaceRow[]).map(([name, ta, near, x, z, rank, also]) => ({ name, nameTa: ta || null, near, x, z, rank, also }));
const find = (q: string) => search(places, q, 6)[0];
const NOON = 12 * 3600;

test("people find places however they spell them", () => {
  for (const [typed, name] of [["marina beach", "Marina Beach"], ["Marina", "Marina Beach"], ["T. Nagar", "Thiyagaraya Nagar"], ["t nagar", "Thiyagaraya Nagar"], ["thyagaraya nagar", "Thiyagaraya Nagar"], ["மயிலாப்பூர்", "Mylapore"], ["தி. நகர்", "Thiyagaraya Nagar"], ["மெரினா", "Marina Beach"], ["express avenue", "Express Avenue Mall"], ["tidel park", "TIDEL Park Taramani"], ["iit madras", "Indian Institute of Technology - Madras"], ["phoenix", "Phoenix Marketcity Chennai"], ["valluvarkottam", "Valluvar Kottam"], ["velacheri", "Velachery"], ["anna university", "Anna University"]])
    assert.equal(find(typed)?.name, name, typed);
  assert.deepEqual(search(places, "zzzzqq", 6), []);
  assert.deepEqual(search(places, "a", 6), []);
});

test("T. Nagar to Marina Beach: walk or ride to a station, trains, and on, with times that add up", () => {
  const { trip, direct } = doorToDoor(net, tables, find("T Nagar"), find("Marina Beach"), NOON);
  assert.ok(trip);
  assert.ok(trip.leave >= NOON - 1 && trip.arrive > trip.leave && trip.arrive - NOON < 5400);
  assert.ok(trip.rides[0].leave >= trip.leave + trip.start.seconds);
  assert.ok(trip.rides.at(-1)!.arrive <= trip.arrive - trip.end.seconds);
  assert.ok(direct.metres > 4000 && !direct.walk);
});

test("near places need no train, and a train never beats a shorter walk", () => {
  const p = find("Valluvar Kottam");
  assert.equal(doorToDoor(net, tables, p, { x: p.x + 300, z: p.z }, NOON).trip, null);
  for (const a of places.slice(0, 40))
    for (const b of places.slice(40, 60)) {
      const { trip, direct } = doorToDoor(net, tables, a, b, NOON);
      if (!trip) continue;
      assert.ok(!direct.walk || NOON + direct.seconds > trip.arrive, `${a.name} to ${b.name}`);
      assert.equal(trip.start.walk, trip.start.metres <= FAR_WALK);
    }
});

test("after the last train the first one in the morning is offered", () => {
  const { trip } = doorToDoor(net, tables, find("Velachery"), find("Egmore"), 23.8 * 3600);
  assert.ok(trip && trip.rides[0].leave > 86400 + 4.9 * 3600, String(trip?.rides[0].leave));
});
