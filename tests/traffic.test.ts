import assert from "node:assert/strict";
import test from "node:test";
import { placeVehicle, TrafficSim } from "../src/sim/traffic.ts";

const road = (o: number) => new TrafficSim([{ c: 0, w: 14, o, p: [0, 0, 600, 0, 1200, 0] }]);

test("vehicles keep left on a two-way road", () => {
  const sim = road(0);
  sim.focus(600, 0, 100);
  for (const lane of sim.active) {
    const p = placeVehicle(lane, lane.vehicles[0], { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    // Heading east (+x), left is north (-z); heading west, left is south.
    assert.ok(lane.dir === 1 ? p.z < 0 : p.z > 0);
  }
  assert.ok(sim.active.some((l) => l.dir === -1));
});

test("nobody drives through the vehicle in front", () => {
  const sim = road(1);
  sim.focus(600, 0, 100);
  for (let i = 0; i < 6000; i++) sim.step(1 / 30);
  for (const { vehicles, road: r } of sim.active) {
    vehicles.forEach((me, i) => {
      const lead = vehicles[(i + 1) % vehicles.length];
      const gap = (lead.s - me.s + r.length) % r.length;
      assert.ok(gap > (lead.length + me.length) / 2, `${me.kind} into ${lead.kind}`);
    });
    assert.ok(vehicles.some((v) => v.v > 3), "traffic keeps moving");
  }
});
