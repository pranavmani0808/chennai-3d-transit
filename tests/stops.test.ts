import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("every bus stop has a name, a place and known buses, and says how sure it is", () => {
  const { buses, stops } = JSON.parse(readFileSync(new URL("../public/data/stops.json", import.meta.url), "utf8")) as { buses: string[]; stops: [string, number, number, number, number[]][] };
  // A copy shared without MTC's timetable has only the stops from the open maps.
  if (buses.length) assert.ok(stops.length > 5400);
  for (const [name, x, z, sure, b] of stops) {
    assert.ok(name && Number.isFinite(x) && Number.isFinite(z) && [0, 1, 2].includes(sure), name);
    // Only those that are on OpenStreetMap alone have no buses.
    assert.equal(b.length === 0, sure === 2, name);
    assert.ok(b.every((i) => buses[i]), name);
  }
  if (buses.length) assert.ok(stops.filter((s) => s[3] === 1).length > 1200);
});
