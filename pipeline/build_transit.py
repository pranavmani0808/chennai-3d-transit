"""Buses and suburban trains for the trip planner: public/data/transit.json.

Unpack these into data-cache/transit/mtc-official and data-cache/transit/srr:
- buses: tamil-nadu/chennai/mtc-bus.zip from github.com/reclaimchennai/India_GTFS (MTC's own timetable, 27 December 2026)
- suburban trains: data/srr-gtfs.zip from github.com/ungalsoththu/ChennaiGTFS
Metro times are not taken from there: that feed is from 2021, and the app has the official ones.
"""
import csv
import json
import math
import re
from collections import defaultdict

from build_fares import Stages
from build_lines import tamil
from geo import CACHE, OUT, to_xz

SRC = CACHE / "transit"
BUS, RAIL = 0, 1
# Bits for the days a trip runs.
WEEK, SUNDAY = 1, 2
DAYS = {"Regular": WEEK | SUNDAY, "HSC": WEEK, "service_1111111": WEEK | SUNDAY, "service_1111110": WEEK, "service_0000001": SUNDAY}
SMALL = {"Jn": "Junction", "Jn.": "Junction", "Halt": ""}


def rows(name):
    with open(SRC / name, encoding="utf-8-sig") as f:
        yield from csv.DictReader(f)


def seconds(t):
    h, m, s = map(int, t.split(":"))
    return h * 3600 + m * 60 + s


def bus_name(short):
    """What MTC's list of routes may call it: "102CT" is a shortened run of the 102."""
    return re.sub(r"(CT)+$", "", short)


def rail_name(name):
    words = [SMALL.get(w, w) for w in name.strip(" .").title().split()]
    return " ".join(w for w in words if w)


def main():
    stops, index = [], {}
    fares = Stages()

    def stop(kind, key, name, lon, lat):
        if (kind, key) not in index:
            x, z = to_xz(float(lon), float(lat))
            index[kind, key] = len(stops)
            stops.append([name, round(x), round(z), kind, *([tamil(name)] if kind == RAIL and tamil(name) else [])])
        return index[kind, key]

    def strays(calls):
        """Without stops far off the way that no bus could reach in the time: another stop's name or place got in."""
        gap = lambda a, b: math.hypot(stops[a[0]][1] - stops[b[0]][1], stops[a[0]][2] - stops[b[0]][2])
        out = calls[:1]
        for i in range(1, len(calls)):
            a, b, c = out[-1], calls[i], calls[i + 1] if i + 1 < len(calls) else None
            way = gap(a, b) + (gap(b, c) if c else 0)
            time = (c or b)[1] - a[1] + 120
            if way - (gap(a, c) if c else 0) > 4000 and way / time > 14 and (c or gap(a, b) > 5000):
                continue
            out.append(b)
        return out

    # (kind, name, stops, minutes after the first stop) -> departures for each set of days
    routes = defaultdict(lambda: defaultdict(set))

    # MTC's ids for the variants of a route, which live buses report.
    works = defaultdict(set)

    def add(kind, name, days, calls, work):
        """Times that go backwards have passed midnight."""
        out, late = [], 0
        for s, t in calls:
            if out and t + late < out[-1][1]:
                late += 86400
            out.append((s, t + late))
        if kind == BUS:
            out = strays(out)
        start = out[0][1]
        if len(out) < 2 or out[-1][1] - start > 6 * 3600:
            return 1
        key = kind, name, tuple(s for s, _ in out), tuple(round((t - start) / 60) for _, t in out)
        routes[key][days].add(round(start / 60))
        if work:
            works[key].add(work)
        return 0

    bad = 0
    for kind, src in ((BUS, "mtc-official"), (RAIL, "srr")):
        place = {s["stop_id"]: s for s in rows(f"{src}/stops.txt")}
        line = {r["route_id"]: r for r in rows(f"{src}/routes.txt")}
        times = defaultdict(list)
        for r in rows(f"{src}/stop_times.txt"):
            times[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], seconds(r["departure_time"])))
        for trip in rows(f"{src}/trips.txt"):
            days = DAYS[trip["service_id"]]
            calls = []
            for _, key, t in sorted(times[trip["trip_id"]]):
                s = place[key]
                s = place.get(s.get("parent_station") or key, s)
                name = re.sub(r"\s+Or\s+", " / ", s["stop_name"].strip()) if kind == BUS else rail_name(s["stop_name"])
                calls.append((stop(kind, s["stop_id"], name, s["stop_lon"], s["stop_lat"]), t))
            if kind == BUS:
                short = line[trip["route_id"]]["route_short_name"]
            # A bus is known by its number, a train by where it ends.
            bad += add(kind, short if kind == BUS else "", days, calls, trip["trip_id"].split("-")[0] if kind == BUS else "")

    out = []
    for (kind, name, seq, mins), by_days in routes.items():
        flat = lambda v: [b - a for a, b in zip((0, *v), v)]
        row = [kind, name, flat(seq), flat(mins), [[d, flat(sorted(t))] for d, t in sorted(by_days.items())], sorted(works[kind, name, seq, mins])]
        along = kind == BUS and fares.along([name, bus_name(name)], [stops[s] for s in seq])
        if along:
            row.append(flat(along))
        out.append(row)
    out.sort(key=lambda r: (r[0], r[1], r[2]))
    priced = sum(len(t) for r in out if len(r) > 6 for _, t in r[4])
    text = json.dumps({"stops": stops, "routes": out}, ensure_ascii=False, separators=(",", ":"))
    (OUT / "transit.json").write_text(text)
    print(f"{len(stops)} stops, {len(out)} routes, {sum(len(t) for r in routes.values() for t in r.values())} trips, {bad} left out, {priced} with fare stages, {len(text) // 1024} KB")


if __name__ == "__main__":
    main()
