"""Roads by type, bus roads and suburban tracks for the home map: public/data/lines.json and city-roads.json.

Buses follow the road paths in MTC's timetable (see build_transit.py). Roads and tracks are OpenStreetMap's: run roads.overpassql and
rail.overpassql on an Overpass server into data-cache/roads/osm.json and data-cache/rail/osm.json.
"""
import csv
import heapq
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

from geo import CACHE, OUT, to_xz

# How finely points are kept (m): bus lines are only seen from afar, roads and tracks from close by too.
UNIT = {"bus": 10, "road": 4, "rail": 2}
# Kinds of road, widest first, with half the width (m) of one carriageway and of a road for both ways.
ROADS = [({"motorway", "trunk"}, 6, 8), ({"primary", "secondary"}, 4.5, 6.5), ({"tertiary"}, 3.5, 4.5)]
# Shapes that share a road were thinned separately and keep to its two sides, so lines this close (m) are one road.
BESIDE = 22
# Longer than this between two points (m), a bus path is a guess, not a road.
JUMP = 2500
# The stations named on the map from afar, by their names in the timetable.
MAJOR = ["Chennai Beach Junction", "Tambaram", "Avadi", "Ennore", "Velachery", "Chengalpattu Junction", "Tiruvallur", "Gummidipundi", "Arakkonam Junction", "Kanchipuram"]
# As people write them, and in Tamil.
NAMES = {
    "Chennai Beach Junction": ("Chennai Beach", "சென்னை கடற்கரை"), "Tambaram": ("Tambaram", "தாம்பரம்"), "Avadi": ("Avadi", "ஆவடி"), "Ennore": ("Ennore", "எண்ணூர்"),
    "Velachery": ("Velachery", "வேளச்சேரி"), "Chengalpattu Junction": ("Chengalpattu", "செங்கல்பட்டு"), "Tiruvallur": ("Tiruvallur", "திருவள்ளூர்"),
    "Gummidipundi": ("Gummidipoondi", "கும்மிடிப்பூண்டி"), "Arakkonam Junction": ("Arakkonam", "அரக்கோணம்"), "Kanchipuram": ("Kanchipuram", "காஞ்சிபுரம்"),
}
# The other stations as OpenStreetMap writes them (see railnames.overpassql). Those it has no Tamil name for are left out and stay in English.
TAMIL = json.loads((Path(__file__).parent / "rail_names.json").read_text())


def tamil(name):
    return NAMES[name][1] if name in NAMES else TAMIL.get(name, "")


def off(p, a, b):
    """How far p is from the line a-b, and how far along it."""
    dx, dz = b[0] - a[0], b[1] - a[1]
    f = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / ((dx * dx + dz * dz) or 1)))
    return math.hypot(a[0] + f * dx - p[0], a[1] + f * dz - p[1]), f


def thin(line, by):
    """Douglas-Peucker."""
    keep, todo = {0, len(line) - 1}, [(0, len(line) - 1)]
    while todo:
        a, b = todo.pop()
        far, at = max(((off(line[i], line[a], line[b])[0], i) for i in range(a + 1, b)), default=(0, 0))
        if far > by:
            keep.add(at)
            todo += [(a, at), (at, b)]
    return [line[i] for i in sorted(keep)]


def gathered(edges):
    """Points closer than BESIDE become one."""
    grid, to = defaultdict(list), {}
    for p in sorted({p for e in edges for p in e}):
        cell = int(p[0] // BESIDE), int(p[1] // BESIDE)
        close = min((q for u in (-1, 0, 1) for v in (-1, 0, 1) for q in grid[cell[0] + u, cell[1] + v]), key=lambda q: math.dist(p, q), default=None)
        if close and math.dist(p, close) < BESIDE:
            to[p] = close
        else:
            to[p] = p
            grid[cell].append(p)
    return {tuple(sorted((to[a], to[b]))) for a, b in edges if to[a] != to[b]}


def merged(edges):
    """The same roads with each stretch once: edges are cut at every point beside them, so copies become equal."""
    grid = defaultdict(list)
    for p in {p for e in edges for p in e}:
        grid[int(p[0] // 50), int(p[1] // 50)].append(p)
    out = set()
    for a, b in edges:
        n = int(math.dist(a, b) // 25) + 1
        cells = {(int((a[0] + (b[0] - a[0]) * i / n) // 50) + u, int((a[1] + (b[1] - a[1]) * i / n) // 50) + v) for i in range(n + 1) for u in (-1, 0, 1) for v in (-1, 0, 1)}
        cuts = sorted((f, p) for c in cells for p in grid.get(c, ()) for d, f in [off(p, a, b)] if d <= BESIDE and 0 < f < 1)
        way = [a, *(p for _, p in cuts), b]
        out |= {tuple(sorted(e)) for e in zip(way, way[1:]) if e[0] != e[1]}
    return out


def chains(edges):
    """Join edges end to end between junctions."""
    near = defaultdict(set)
    for a, b in edges:
        near[a].add(b)
        near[b].add(a)
    left = set(edges)
    key = lambda a, b: (a, b) if a < b else (b, a)
    out = []
    for start in [*(p for p in near if len(near[p]) != 2), *near]:
        for nxt in near[start]:
            if key(start, nxt) not in left:
                continue
            line = [start, nxt]
            left.discard(key(start, nxt))
            while len(near[line[-1]]) == 2:
                on = next((p for p in near[line[-1]] if key(line[-1], p) in left), None)
                if on is None:
                    break
                left.discard(key(line[-1], on))
                line.append(on)
            out.append(line)
    return out


def pack(lines, unit):
    out = []
    for l in lines:
        pts = [(round(x / unit), round(z / unit)) for x, z in l]
        pts = [p for i, p in enumerate(pts) if not i or p != pts[i - 1]]
        if len(pts) > 1:
            out.append([v for i, p in enumerate(pts) for v in ((p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) if i else p)])
    return out


def buses():
    shapes = defaultdict(list)
    with open(CACHE / "transit/mtc-official/shapes.txt", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            shapes[r["shape_id"]].append((int(r["shape_pt_sequence"]), to_xz(float(r["shape_pt_lon"]), float(r["shape_pt_lat"]))))
    edges = set()
    for pts in shapes.values():
        way = [(round(x), round(z)) for _, (x, z) in sorted(pts)]
        edges |= {tuple(sorted(e)) for e in zip(way, way[1:]) if e[0] != e[1] and math.dist(*e) < JUMP}
    # A second pass cuts along the points the first one brought in.
    return [thin(l, 12) for l in chains(merged(merged(gathered(edges))))]


def roads():
    """[kind, half width in dm, lines] for each kind of road, one-way and not."""
    groups = defaultdict(set)
    for w in json.loads((CACHE / "roads/osm.json").read_text())["elements"]:
        kind = next(i for i, (names, *_) in enumerate(ROADS) if w["tags"]["highway"] in names)
        way = [to_xz(p["lon"], p["lat"]) for p in w["geometry"]]
        half = ROADS[kind][1 if w["tags"].get("oneway") == "yes" else 2]
        groups[kind, half] |= {tuple(sorted(e)) for e in zip(way, way[1:]) if e[0] != e[1]}
    return [[kind, round(half * 10), pack([thin(l, 5) for l in chains(e)], UNIT["road"])] for (kind, half), e in sorted(groups.items())]


def eased(way, to):
    """The way with its start moved to a point beside it, over a quarter of a kilometre, so that no train would notice."""
    dx, dz = to[0] - way[0][0], to[1] - way[0][1]
    fine, gone = [way[0]], 0
    for a, b in zip(way, way[1:]):
        n = int(math.dist(a, b) // 20) + 1 if gone < 250 else 1
        fine += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]
        gone += math.dist(a, b)
    out, gone = [], 0
    for i, p in enumerate(fine):
        gone += math.dist(p, fine[i - 1]) if i else 0
        f = max(0, 1 - gone / 250)
        f = f * f * (3 - 2 * f)
        out.append((p[0] + dx * f, p[1] + dz * f))
    return out


def rails():
    """The way along the tracks between stations that trains call at one after the other."""
    near = defaultdict(dict)
    for w in json.loads((CACHE / "rail/osm.json").read_text())["elements"]:
        way = [to_xz(p["lon"], p["lat"]) for p in w["geometry"]]
        for a, b in zip(way, way[1:]):
            near[a][b] = near[b][a] = math.dist(a, b)
    data = json.loads((OUT / "transit.json").read_text())
    stops = data["stops"]
    links = Counter()
    for r in data["routes"]:
        if r[0] == 1:
            seq = [sum(r[2][: i + 1]) for i in range(len(r[2]))]
            links.update(tuple(sorted(e)) for e in zip(seq, seq[1:]))
    # Where a train can stand at each station, dearer the farther it is, so that one link ends where the next begins.
    foot = {s: {p: d * 3 for d, p in heapq.nsmallest(12, ((math.dist(p, stops[s][1:3]), p) for p in near))} for s in {s for e in links for s in e}}
    ways, missing = {}, []
    for a, b in links:
        best, came, done = dict(foot[a]), {}, None
        todo = [(d, p) for p, d in best.items()]
        heapq.heapify(todo)
        limit = math.dist(stops[a][1:3], stops[b][1:3]) * 1.5 + 1500
        while todo:
            d, p = heapq.heappop(todo)
            if done and d >= done[0] or d > limit:
                break
            if d > best[p]:
                continue
            if p in foot[b] and (not done or d + foot[b][p] < done[0]):
                done = d + foot[b][p], p
            for q, w in near[p].items():
                if d + w < best.get(q, math.inf):
                    best[q], came[q] = d + w, p
                    heapq.heappush(todo, (d + w, q))
        if not done:
            # Not mapped as a track; a straight line will do.
            missing.append((stops[a][0], stops[b][0]))
            ways[a, b] = [min(foot[s], key=foot[s].get) for s in (a, b)]
            continue
        way = [done[1]]
        while way[-1] in came:
            way.append(came[way[-1]])
        ways[a, b] = way[::-1]
    # Neighbouring links can end on different tracks of a station: bring them to the one most of them use.
    ends = defaultdict(Counter)
    for (a, b), way in ways.items():
        ends[a][way[0]] += 1
        ends[b][way[-1]] += 1
    at = {s: c.most_common(1)[0][0] for s, c in ends.items()}
    edges = set()
    for (a, b), way in ways.items():
        way = eased(eased(way, at[a])[::-1], at[b])
        edges |= {tuple(sorted(e)) for e in zip(way, way[1:]) if e[0] != e[1]}
    print("no track found between", missing)
    return [thin(l, 3) for l in chains(edges)], [stops[s] for s in sorted(foot)]


def main():
    bus = pack(buses(), UNIT["bus"])
    road = roads()
    rail, stations = rails()
    rail = pack(rail, UNIT["rail"])
    rows = [[*NAMES.get(n, (n, tamil(n))), x, z, MAJOR.index(n) + 1 if n in MAJOR else 0] for n, x, z, _ in stations]
    text = json.dumps({"unit": UNIT, "bus": bus, "rail": rail, "stations": rows}, ensure_ascii=False, separators=(",", ":"))
    (OUT / "lines.json").write_text(text)
    # On its own, so that a slow phone has the lines first.
    (OUT / "city-roads.json").write_text(json.dumps({"unit": UNIT["road"], "roads": road}, separators=(",", ":")))
    print("road points", [(k, h, len(l), sum(len(x) // 2 for x in l)) for k, h, l in road])
    print(f"{len(bus)} bus roads, {sum(len(l) // 2 for l in bus)} points; {len(rail)} tracks, {sum(len(l) // 2 for l in rail)} points; {len(rows)} stations, {len(text) // 1024} KB")


if __name__ == "__main__":
    main()
