import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Crowd } from "../src/sim/crowd.ts";
import { HALL } from "../src/sim/hallPlan.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { Departure } from "../src/sim/signals.ts";
import type { TrainState } from "../src/sim/timetable.ts";

const net = buildNetwork(JSON.parse(readFileSync(new URL("../public/data/metro.json", import.meta.url), "utf8")));
const station = net.lines[0].stations.find((s) => s.underground)!;

for (const [name, dt] of [["real time", 1 / 60], ["60x", 1]] as const)
  test(`passengers wait, let others off, board and go up, at ${name}`, () => {
    const crowd = new Crowd();
    crowd.reset(station, 43200, [{ running: true } as TrainState]);
    const start = crowd.people.length;
    assert.ok(start > 20);
    let [on, off, most] = [0, 0, 0];
    // Six trains, one every 6 minutes, doors open for 25 s.
    for (let t = 0; t < 2160; t += dt) {
      const at = t % 360;
      const open = at > 60 && at < 85 ? 1 : 0;
      crowd.update(dt, [open, open]);
      most = Math.max(most, crowd.people.length);
      on = Math.max(on, crowd.people.filter((p) => p.doing === "boarding").length);
      off = Math.max(off, crowd.people.filter((p) => p.doing === "leaving").length);
      for (const p of crowd.people) {
        assert.ok(Number.isFinite(p.x + p.y + p.z) && Math.abs(p.x) < HALL.end && Math.abs(p.z) < HALL.wall);
        if (!open && !p.hidden && at > 1 && !(at >= 85 && at < 90)) assert.ok(Math.abs(p.z) > HALL.edge - 0.1, `${p.doing} past the shut doors at ${at.toFixed(1)} s`);
      }
    }
    assert.ok(on > 20 && off > 20 && most < 170, `${on} on, ${off} off, ${most} at once`);
  });

test("a platform signal is red while people board, green when the doors have shut, and red again behind the train", () => {
  const s = station;
  const signal = new Departure(s, 1);
  const at = (d: number, door: number, phase: "moving" | "stopped") => signal.update([{ id: "a", running: true, dir: 1, d: s.d + d, door, phase } as TrainState]);
  assert.deepEqual([at(-30, 0, "moving"), at(0, 0, "stopped"), at(0, 1, "stopped"), at(0, 0, "stopped"), at(2, 0, "moving"), at(20, 0, "moving")], [false, false, false, true, true, false]);
  assert.equal(signal.update([]), false);
});
