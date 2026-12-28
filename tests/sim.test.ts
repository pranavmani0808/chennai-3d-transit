import { lastTrip, tripsBetween, untilTonight } from "../src/sim/trips.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SimClock, chennaiNow } from "../src/sim/clock.ts";
import { fareForKm, planTrip } from "../src/sim/fares.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { Spring } from "../src/sim/suspension.ts";
import { ACCEL, DECEL, LineTimetable, SERVICE_END, SERVICE_START, TURNAROUND, VMAX } from "../src/sim/timetable.ts";

const net = buildNetwork(JSON.parse(readFileSync(new URL("../public/data/metro.json", import.meta.url), "utf8")));
const tables = net.lines.map((l) => new LineTimetable(l));
const yellow = tables[2];

test("the last trip really is the last: it gets there, and nothing later does", () => {
  for (const [from, to] of [["guindy", "egmore"], ["poonamallee-bypass", "chennai-international-airport"], ["wimco-nagar-depot", "st-thomas-mount"], ["vadapalani", "central"]]) {
    const last = lastTrip(net, tables, from, to)!;
    assert.ok(last[0].leave > 21 * 3600 && last.at(-1)!.arrive < 26 * 3600, `${from}: ${last[0].leave / 3600}`);
    const later = tripsBetween(net, tables, from, to, last[0].leave + 1, 1)[0];
    assert.ok(later[0].leave > 86400 + 4.9 * 3600, `${from}: another at ${later[0].leave / 3600}`);
  }
  assert.equal(untilTonight(23 * 3600, 22 * 3600), 3600);
  assert.equal(untilTonight(86400 + 600, 300), 300);
  assert.equal(untilTonight(23 * 3600, 600), -4200);
});

test("trains move smoothly: no jumps, never too fast, all day and past midnight", () => {
  for (const tt of tables) {
    const was = tt.trains.map(() => ({ d: 0, v: 0, on: false }));
    for (let t = 9 * 3600; t < 12 * 3600; t += 0.5) {
      tt.update(t);
      tt.trains.forEach((tr, i) => {
        assert.ok(Math.abs(tr.v) <= VMAX + 1e-6);
        if (was[i].on && tr.running) {
          assert.ok(Math.abs(tr.d - was[i].d) <= VMAX * 0.5 + 1e-3, `${tr.id} jumped at ${t}`);
          assert.ok(Math.abs(tr.v - was[i].v) <= Math.max(ACCEL, DECEL) * 0.5 + 1e-3, `${tr.id} jerked at ${t}`);
        }
        was[i] = { d: tr.d, v: tr.v, on: tr.running };
      });
    }
  }
});

test("trains stop at open stations for 30 s and run through unopened ones", () => {
  const tr = yellow.trains[0];
  const stopped = new Map<string, number>();
  for (let t = SERVICE_START; t < SERVICE_START + yellow.runTime; t++) {
    yellow.update(t);
    if (tr.v === 0) stopped.set(tr.last.id, (stopped.get(tr.last.id) ?? 0) + 1);
  }
  assert.ok(Math.abs(stopped.get("porur-junction")! - 30) <= 1);
  assert.ok(!stopped.has("alapakkam") && !stopped.has("saligramam"));
  assert.equal(yellow.line.stations.filter((s) => !s.stop).length, 6);
});

test("same clock, same trains; none outside service hours", () => {
  const [a, b] = [new LineTimetable(net.lines[0]), new LineTimetable(net.lines[0])];
  a.update(30000);
  b.update(70000);
  b.update(30000);
  assert.deepEqual(a.trains.map((t) => t.d), b.trains.map((t) => t.d));
  a.update(3 * 3600);
  assert.equal(a.trains.filter((t) => t.running).length, 0);
  a.update(SERVICE_END + 1200);
  assert.ok(a.trains.some((t) => t.running), "the last trains finish their trips");
  a.update(10 * 60);
  assert.ok(a.trains.every((t) => !t.running || t.endIn < 3600), "past midnight only trips under way");
});

test("headways hold and turnarounds are long enough", () => {
  for (const tt of tables) {
    assert.ok(tt.turn >= TURNAROUND);
    const st = tt.line.stations.filter((s) => s.stop)[3];
    const [a, b] = tt.next(st, 1, 12 * 3600, 2);
    assert.ok(Math.abs(b - a - tt.line.headway) < 1e-6);
  }
});

test("the arrivals board agrees with the trains", () => {
  const tt = tables[0];
  const st = tt.line.stations[10];
  const [soon] = tt.next(st, 1, 12 * 3600, 1);
  tt.update(12 * 3600 + soon + 1);
  assert.ok(tt.trains.some((t) => t.running && t.last === st && t.v === 0 && t.dir === 1));
});

test("the next five trains, at any hour, are real trains in order", () => {
  for (const tt of tables)
    for (const st of tt.line.stations.filter((s) => s.stop))
      for (const dir of [1, -1] as const) {
        const end = tt.calls[dir][tt.calls[dir].length - 1].station;
        for (const time of [0, 600, 3 * 3600, 5 * 3600, 12 * 3600, 22.9 * 3600, 23.5 * 3600, 86399]) {
          const five = tt.next(st, dir, time, 5);
          if (st === end) { assert.deepEqual(five, []); continue; }
          assert.equal(five.length, 5);
          five.forEach((t, i) => assert.ok(t >= 0 && (!i || t > five[i - 1])));
          for (const t of five) {
            tt.update((time + t + 0.5) % 86400);
            assert.ok(tt.trains.some((x) => x.running && x.dir === dir && Math.abs(x.d - st.d) < 1), `${st.id} ${dir} at ${time}`);
          }
        }
      }
});

test("fares by distance, across lines", () => {
  assert.equal(fareForKm(1.9, net.fares), 10);
  assert.equal(fareForKm(40, net.fares), 50);
  const trip = planTrip(net, "poonamallee-bypass", "nandanam")!;
  assert.deepEqual(trip.legs.map((l) => l.from.line.id), ["yellow", "green", "blue"]);
  assert.equal(planTrip(net, "poonamallee-bypass", "vadapalani")!.fare, 40);
  assert.equal(planTrip(net, "nandanam", "nandanam"), null);
  assert.equal(planTrip(net, "alapakkam", "nandanam"), null, "no tickets to an unopened station");
  assert.equal(planTrip(net, "alandur", "chennai-international-airport")!.legs.length, 1);
});

test("springs settle back to level and survive any dt", () => {
  const s = new Spring();
  for (let i = 0; i < 600; i++) s.step(1.1, 1 / 60);
  assert.ok(Math.abs(s.x) <= 0.045);
  for (let i = 0; i < 1200; i++) s.step(0, 1 / 60);
  assert.ok(Math.abs(s.x) < 1e-4);
  for (const dt of [-1, 5, 1000]) s.step(1, dt);
  assert.ok(Number.isFinite(s.x) && Math.abs(s.x) <= 0.045);
});

test("Chennai time and eased speed", () => {
  assert.equal(chennaiNow(Date.UTC(2026, 0, 1, 6, 30)), 12 * 3600);
  const c = new SimClock();
  c.setTime(1000);
  c.setSpeed(10);
  c.tick(0.016);
  assert.ok(c.rate > 1 && c.rate < 10);
  for (let i = 0; i < 300; i++) c.tick(0.016);
  assert.equal(c.rate, 10);
});

test("trips between stations use real trains, in order, with time to change", () => {
  for (const [from, to] of [["poonamallee-bypass", "vadapalani"], ["mullaithottam", "nandanam"], ["wimco-nagar-depot", "mullaithottam"]])
    for (const hour of [6, 12, 22]) {
      const trips = tripsBetween(net, tables, from, to, hour * 3600, 3600);
      assert.ok(trips.length >= 1, `${from} ${to} ${hour}`);
      for (const rides of trips)
        rides.forEach((r, i) => {
          if (i) assert.ok(r.leave - rides[i - 1].arrive >= 240);
          const tt = tables.find((t) => t.line === r.from.line)!;
          for (const [at, st] of [[r.leave - 1, r.from], [r.arrive + 1, r.to]] as const) {
            tt.update(at % 86400);
            assert.ok(r.run.train.running && Math.abs(r.run.train.d - st.d) < 1, `${r.run.train.id} at ${st.id}`);
            const late = (((at - r.run.train.since - r.run.began) % 86400) + 86400) % 86400;
            if (st === r.from) assert.ok(late < 1e-3 || late > 86400 - 1e-3);
          }
        });
    }
});
