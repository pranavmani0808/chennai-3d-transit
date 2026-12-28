import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GAP, outlook, play, spots, type Disruption } from "../src/sim/disrupt.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { LineTimetable } from "../src/sim/timetable.ts";

const net = buildNetwork(JSON.parse(readFileSync(new URL("../public/data/metro.json", import.meta.url), "utf8")));
const tables = net.lines.map((l) => new LineTimetable(l));
const [blue] = tables;
const NONE: Disruption = { holds: [], closures: [] };
const NOON = 12 * 3600;
const hold = (minutes: number, at = NOON): Disruption => ({ holds: [{ train: blue.trains[3].id, at, seconds: minutes * 60 }], closures: [] });

test("with nothing wrong, the control room matches the timetable", () => {
  for (const table of tables) {
    const day = play(table, NONE);
    for (const time of [5.2, 8, 12.01, 17.33, 22.9, 23.4].map((h) => h * 3600)) {
      table.update(time);
      const now = new Map(spots(day, time).map((s) => [s.id, s]));
      for (const t of table.trains) {
        if (!t.running || t.phase === "turning") continue;
        const s = now.get(t.id)!;
        assert.ok(Math.abs(s.d - t.d) < 1, `${t.id} at ${time}: ${s.d} and ${t.d}`);
        assert.ok(s.late < 1e-6);
      }
    }
    assert.deepEqual(outlook([day], 0).trains, []);
  }
});

test("a long delay spreads to the trains behind, then clears, and trains never bunch closer than the signals allow", () => {
  const day = play(blue, hold(15));
  const { trains, clear } = outlook([day], NOON);
  assert.ok(trains.length > 1, `${trains.length} trains late`);
  assert.ok(trains[0].late >= 14 * 60);
  assert.ok(clear > NOON && clear < 23.9 * 3600, `clears at ${clear / 3600}`);
  assert.ok(outlook([play(blue, hold(5))], NOON).trains.length <= trains.length);
  for (const dir of [1, -1]) {
    const at = new Map<string, { arrive: number; depart: number }[]>();
    for (const trips of day.trains.values()) for (const t of trips) if (t.dir === dir) for (const s of t.stops) at.set(s.station.id, [...(at.get(s.station.id) ?? []), s]);
    for (const [id, all] of at) {
      if (id === blue.calls[dir as 1 | -1][0].station.id) continue;
      all.sort((a, b) => a.arrive - b.arrive);
      all.slice(1).forEach((s, i) => assert.ok(s.arrive - all[i].depart > GAP - 1, `${id}: ${s.arrive - all[i].depart}`));
    }
  }
});

test("a disruption never changes what already happened, nor another line", () => {
  const plain = play(blue, NONE);
  // Which stop comes next may change for a train still at a platform; where it is and how late must not.
  const seen = (day: ReturnType<typeof play>, time: number) => spots(day, time).map((s) => [s.id, s.d, s.late]);
  for (const d of [hold(15), { holds: [], closures: [{ station: "guindy", from: NOON, to: Infinity }] }])
    for (const time of [NOON - 3600, NOON - 60, NOON - 1]) assert.deepEqual(seen(play(blue, d), time), seen(plain, time));
  assert.deepEqual(outlook([play(tables[1], hold(15))], NOON).trains, []);
});

test("a closed station is passed without stopping, until it opens again", () => {
  const day = play(blue, { holds: [], closures: [{ station: "guindy", from: NOON, to: NOON + 3600 }] });
  const calls = [...day.trains.values()].flat().flatMap((t) => t.stops).filter((s) => s.station.id === "guindy");
  assert.ok(!calls.some((s) => s.arrive > NOON + 300 && s.arrive < NOON + 3600));
  assert.ok(calls.some((s) => s.arrive > NOON + 4000));
  assert.deepEqual(outlook([day], NOON).trains, []);
});
