"""Lines, stations and fares -> public/data/metro.json (metres in the shared projection).

Source: chennai-metro-3d's network.json, chained from the OSM route relations
(7845610 Blue, 7845612 Green, 12824987 Yellow), plus its curated station facts.
"""
import json
import math
import os
from pathlib import Path

from geo import OUT, ROOT, to_xz

HERE = Path(__file__).parent

CM3D = Path(os.environ.get("CM3D_DIR", ROOT.parent))
EARTH = 6371008.8 * math.pi / 180  # upstream metres per degree
TAIL = 260  # track beyond each terminus, where trains change ends

LINES = [
    # id, route id, name, colour, [from, to] stretches that pass over another line
    ("blue", "line-1", "line-1-wimco-nagar-depot-airport", "Blue Line", "#2f7fd0", []),
    ("green", "line-2", "line-2-central-st-thomas-mount", "Green Line", "#3fae49", [(19300, 20700)]),
    ("yellow", "line-4", "line-4-poonamallee-vadapalani", "Yellow Line", "#f2b705", [(14450, 99999)]),
]

# CMRL's timetable from 24 November 2026: first and last trains [from the line's first station, from its last], and minutes
# between trains up to each hour. Saturdays run like weekdays; holidays run like Sundays.
# Left out: the extra weekday peak trains between Washermenpet and Alandur. Green Line trains that go on to the Airport are
# counted as ending at St. Thomas Mount, so the last one from Central is given as 23:00, though one to the Airport leaves later.
WEEK = [[8, 7], [11, 6], [17, 7], [20, 6], [22, 7], [24, 15]]
SUNDAY = [[12, 10], [20, 7], [22, 10], [24, 15]]
SERVICE = {
    "blue": {"week": {"first": ["04:56", "04:51"], "last": ["23:00", "23:00"], "every": WEEK}, "sunday": {"first": ["05:03", "05:02"], "last": ["23:00", "23:00"], "every": SUNDAY}},
    "green": {"week": {"first": ["04:55", "05:01"], "last": ["23:00", "23:00"], "every": WEEK}, "sunday": {"first": ["04:51", "04:51"], "last": ["23:00", "23:00"], "every": SUNDAY}},
    "yellow": {"week": {"first": ["07:00", "07:00"], "last": ["21:00", "21:00"], "every": [[8, 15], [11, 10], [17, 15], [20, 10], [24, 15]]}, "sunday": {"first": ["07:00", "07:00"], "last": ["21:00", "21:00"], "every": [[24, 15]]}},
}

# Tamil names the source lacks, or gives as the railway station's. Not from an official list.
TAMIL = {"Avichi School": "ஆவிச்சி பள்ளி", "Central": "சென்ட்ரல்"}


def upstream_to_lonlat(x, z, origin):
    kx = math.cos(math.radians(origin["lat"])) * EARTH
    return origin["lon"] + x / kx, origin["lat"] - z / EARTH


def extend(pts, end):
    """A point TAIL metres past one end, along its last ~50 m."""
    a, b = (pts[-6], pts[-1]) if end else (pts[5], pts[0])
    k = TAIL / math.dist(a, b)
    return [b[0] + (b[0] - a[0]) * k, b[1] + (b[1] - a[1]) * k]


def at(pts, d):
    for a, b in zip(pts, pts[1:]):
        s = math.dist(a, b)
        if d <= s:
            return [a[0] + (b[0] - a[0]) * d / s, a[1] + (b[1] - a[1]) * d / s]
        d -= s
    return pts[-1]


def main():
    src = CM3D / "src" / "data"
    net, routes, stations = (json.loads((src / f"{n}.json").read_text()) for n in ("network", "routes", "stations"))
    facts = {s["id"]: s for s in stations["stations"]}
    by_route = {r["id"]: r for r in routes["routes"]}
    platforms = json.loads((HERE / "cmrl-platforms.json").read_text())
    out = []
    for key, line_id, route_id, name, colour, over in LINES:
        raw = next(l for l in net["lines"] if l["id"] == line_id)
        ids = by_route[route_id]["stationIds"]
        found = raw["stations"][: len(ids)]
        first, last = found[0]["d"], found[-1]["d"]
        upto = min(raw["lengthM"], last + TAIL)
        pts = [list(to_xz(*upstream_to_lonlat(x, z, net["meta"]["origin"]))) for x, z in raw["track"]]
        # Upstream distances were measured in its own metres; rescale to ours.
        scale = sum(map(math.dist, pts, pts[1:])) / raw["lengthM"]
        cut, d = [pts[0]], 0.0
        for a, b in zip(pts, pts[1:]):
            d += math.dist(a, b)
            if d > upto * scale:
                break
            cut.append(b)
        shift = 0.0
        if first < TAIL:
            cut.insert(0, extend(cut, False))
            shift = TAIL
        if upto < last + TAIL:
            cut.append(extend(cut, True))
        runs = []
        for a, b, kind, layer in raw["structure"]:
            edges = sorted({a, b, *(e for r in over for e in r if a < e < b)})
            for p, q in zip(edges, edges[1:]):
                up = kind == "elevated" and any(r0 <= p and q <= r1 for r0, r1 in over)
                runs.append([p * scale + shift, q * scale + shift, kind, 2 if up else 1 if kind == "elevated" else layer])
        runs[0][0], runs[-1][1] = 0, 1e6
        out.append({
            "id": key, "name": name, "colour": colour, "service": SERVICE[key],
            "points": [[round(x, 1), round(z, 1)] for x, z in cut],
            "runs": [[round(a), round(b), k, l] for a, b, k, l in runs],
            "stations": [{
                "id": i, "name": facts[i]["name"], "nameTa": TAMIL.get(facts[i]["name"], facts[i]["nameTa"]),
                "d": round(s["d"] * scale + shift, 1),
                "stop": facts[i]["service"] == "stop",
                "lonlat": [s["lon"], s["lat"]],
                "platforms": platforms[key].get(i, [None, None]),
            } for i, s in zip(ids, found)],
        })
    fares = dict(l.split() for l in (HERE / "cmrl-fares.txt").read_text().splitlines() if not l.startswith("#"))
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "metro.json").write_text(json.dumps({
        "source": "© OpenStreetMap contributors (ODbL); station facts from chennai-metro-3d (MIT); fares, timings and platforms from chennaimetrorail.org",
        "tail": TAIL, "fares": fares, "lines": out,
    }, ensure_ascii=False, separators=(",", ":")))
    for l in out:
        print(l["id"], len(l["points"]), "points", len(l["stations"]), "stations")
    return out


if __name__ == "__main__":
    main()
