"""What the street map shows in 3D close by: the railway's tracks and platforms, the roads' lanes and the bus stops.

public/data/rail.json: every track, the platforms, and the way each train takes along the tracks.
public/data/near/<x>_<z>.json: roads and bus stops in squares of 2 km, so that a phone fetches only the ones around it.
Run stops, covers and junctions.overpassql on an Overpass server into data-cache/<name>/osm.json first,
and build_paths.py.
What the map does not say is worked out and marked as typical: platforms at some stations, lanes of some roads.
"""
import heapq
import json
import math
import re
import shutil
from collections import defaultdict

from shapely import LineString, Point, Polygon, STRtree, union_all
from shapely.ops import substring

from build_lines import thin
from geo import CACHE, OUT, to_xz

# Points are kept in units of this many metres.
UNIT = 0.2
TILE = 2000
# Height of the rail on the elevated MRTS (m), and how steeply the track comes down from it.
HIGH, GRADE = 8.5, 0.02
# A row of bridges at least this long is a viaduct; shorter ones cross a canal or a road.
VIADUCT = 700
LANES = {"motorway": (3, 4), "trunk": (3, 4), "primary": (2, 2), "secondary": (2, 2), "tertiary": (2, 2)}
# Half the width of the small streets that some buses use (m).
SMALL = {"service": 2.7, "living_street": 2.7, "residential": 3, "road": 3, "unclassified": 3.2, "busway": 3.7}
LANE = 3.3
# Greater roads are drawn over lesser ones, and slip roads (0) under them all.
# Nobody publishes how high the flyovers are. This leaves room for a lorry under each, and climbs as such ramps usually do.
DECK, CLIMB = 6.5, 0.045
# A row of bridges at least this long stands high even if the map shows nothing under it.
LONG = 250
RANK = {"tertiary": 1, "secondary": 2, "primary": 3, "trunk": 4, "motorway": 5}


def elements(name):
    return json.loads((CACHE / name / "osm.json").read_text())["elements"]


def line_of(e):
    return [to_xz(p["lon"], p["lat"]) for p in e["geometry"]]


def pack(points):
    """Steps between points in units, all numbers in one row."""
    out, was = [], [0] * len(points[0])
    for p in points:
        now = [round(v / UNIT) for v in p]
        out += [a - b for a, b in zip(now, was)]
        was = now
    return out


def steps_of(ids):
    return [b - a for a, b in zip([0] + ids, ids)]


def turn(a, b, c):
    """How far the way a-b-c bends (degrees)."""
    d = math.atan2(c[1] - b[1], c[0] - b[0]) - math.atan2(b[1] - a[1], b[0] - a[0])
    return abs((math.degrees(d) + 180) % 360 - 180)


class Rails:
    def __init__(self):
        self.at, self.to, self.main, self.ways, bridges = {}, defaultdict(set), set(), [], []
        for e in elements("rail") + [e for e in elements("stops") if e["type"] == "way" and e.get("tags", {}).get("railway") == "rail"]:
            if e["tags"].get("railway") == "construction":
                continue
            ids = e["nodes"]
            self.at.update(zip(ids, line_of(e)))
            main = "service" not in e["tags"] or e["tags"]["service"] == "crossover"
            self.ways.append((ids, main))
            for a, b in zip(ids, ids[1:]):
                self.link(a, b, main)
            if e["tags"].get("bridge") and main:
                bridges.append(ids)
        self.high = self.heights(bridges)

    def link(self, a, b, main):
        self.to[a].add(b)
        self.to[b].add(a)
        if main:
            self.main |= {(a, b), (b, a)}

    def far(self, a, b):
        return math.dist(self.at[a], self.at[b])

    def heights(self, bridges):
        """0 on the ground, HIGH on a viaduct, and a slope between."""
        group = {}
        for ids in bridges:
            joined = {id(group[n]): group[n] for n in ids if n in group}
            g = [ids] + [x for old in joined.values() for x in old]
            for x in g:
                for n in x:
                    group[n] = g
        high, seen = {}, set()
        for g in group.values():
            if id(g) in seen:
                continue
            seen.add(id(g))
            long = sum(self.far(a, b) for ids in g for a, b in zip(ids, ids[1:]))
            x, z = self.at[g[0][0]]
            if long > VIADUCT:
                print(f"  bridges of {long / 1000:.1f} km near {x:.0f},{z:.0f}")
            if long > VIADUCT and math.hypot(x, z) < 16_000:
                high |= {n: 0 for ids in g for n in ids}
        todo = [(0, n) for n in high]
        heapq.heapify(todo)
        while todo:
            d, n = heapq.heappop(todo)
            if d > high.get(n, 1e9) or d > HIGH / GRADE:
                continue
            for m in self.to[n]:
                if d + self.far(n, m) < high.get(m, 1e9):
                    high[m] = d + self.far(n, m)
                    heapq.heappush(todo, (high[m], m))
        return {n: max(0, HIGH - d * GRADE) for n, d in high.items()}

    def y(self, n):
        return self.high.get(n, 0)

    def split(self, a, b, f):
        """A new node on the track between two others."""
        p, q = self.at[a], self.at[b]
        n = f"{a}/{b}/{f:.3f}"
        self.at[n] = (p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f)
        y = self.y(a) + (self.y(b) - self.y(a)) * f
        if y:
            self.high[n] = y
        for u, v in ((a, b), (b, a)):
            self.to[u].discard(v)
            self.main.discard((u, v))
        self.link(a, n, True)
        self.link(n, b, True)
        for i, (ids, main) in enumerate(self.ways):
            for k in range(len(ids) - 1):
                if {ids[k], ids[k + 1]} == {a, b}:
                    self.ways[i] = (ids[: k + 1] + [n] + ids[k + 1 :], main)
                    return n
        return n


def cross(rails, tree, edges, a, b, reach=14):
    """The tracks beside the middle of one, as metres to the right of someone going from a to b."""
    p, q = rails.at[a], rails.at[b]
    long = math.dist(p, q) or 1
    ux, uz = (q[0] - p[0]) / long, (q[1] - p[1]) / long
    m = ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
    # Looking along x east, right is south, which is +z.
    cut = LineString([(m[0] + uz * reach, m[1] - ux * reach), (m[0] - uz * reach, m[1] + ux * reach)])
    out = []
    for i in tree.query(cut, "intersects"):
        c, d = edges[i]
        r, s = rails.at[c], rails.at[d]
        side = math.dist(r, s) or 1
        if abs((s[0] - r[0]) * ux + (s[1] - r[1]) * uz) / side < 0.94:
            continue
        x = cut.intersection(LineString([r, s]))
        if x.geom_type == "Point":
            off = (x.x - m[0]) * -uz + (x.y - m[1]) * ux
            if all(abs(off - o) > 1.5 for o in out):
                out.append(off)
    return sorted(out)


def routed(rails, local, platforms):
    """The way along the tracks for every order of stops the trains have."""
    nodes = [(to_xz(e["lon"], e["lat"]), e["tags"]) for e in elements("stops") if e["type"] == "node" and e.get("tags", {}).get("railway") in ("station", "halt") and "subway" not in e["tags"]]
    homes, halts = [], []
    for name, x, z in local["stops"]:
        near = min(nodes, key=lambda n: math.dist(n[0], (x, z)))
        tags = near[1] if math.dist(near[0], (x, z)) < 600 else {}
        homes.append(near[0] if tags else (x, z))
        halts.append(tags)
    # The middle of the real platforms is where trains stop.
    shapes = [LineString([(s[0], s[1]) for s in p]) for p in platforms]
    broad = []
    for i, h in enumerate(homes):
        mids = [s.interpolate(0.5, normalized=True) for s in shapes if s.length > 120 and s.distance(Point(h)) < 60]
        broad.append(len(mids) > 3)
        if mids:
            homes[i] = (sum(m.x for m in mids) / len(mids), sum(m.y for m in mids) / len(mids))
    spots = []
    for i, h in enumerate(homes):
        found = []
        for reach in (130, 400, 900) if broad[i] else (80, 400, 900):
            for a, b in {tuple(sorted(e, key=str)) for e in rails.main}:
                p, q = rails.at[a], rails.at[b]
                dx, dz = q[0] - p[0], q[1] - p[1]
                f = ((h[0] - p[0]) * dx + (h[1] - p[1]) * dz) / ((dx * dx + dz * dz) or 1)
                off = math.hypot(p[0] + f * dx - h[0], p[1] + f * dz - h[1])
                if 0 <= f <= 1 and off < reach:
                    found.append((off, a, b, f))
            if found:
                break
        # Splitting changes edges, so one at a time.
        ids = []
        for _, a, b, f in found:
            if b in rails.to[a]:
                ids.append(a if f < 0.002 else b if f > 0.998 else rails.split(a, b, f))
        spots.append(sorted(set(ids), key=str))
    lone = [local["stops"][i][0] for i, s in enumerate(spots) if not s]
    print("  stations without a track:", lone)

    edges = [e for e in rails.main if str(e[0]) < str(e[1])]
    tree = STRtree([LineString([rails.at[a], rails.at[b]]) for a, b in edges])
    price = {}

    def cost(a, b):
        """Longer for a track that trains the other way would use: they keep to the left of each pair."""
        if (a, b) not in price:
            row = cross(rails, tree, edges, a, b)
            i = min(range(len(row)), key=lambda k: abs(row[k])) if row else 0
            n = max(1, len(row))
            good = n == 1 or (i % 2 == 0 and i < n - 1)
            price[a, b] = rails.far(a, b) * (1 if good else 1.8) * (1 if (a, b) in rails.main else 2.5)
        return price[a, b]

    beside = STRtree(shapes)
    halves = [max(s[2] for s in p) for p in platforms]

    def stand(n):
        p = Point(rails.at[n])
        return 0 if any(shapes[k].distance(p) < halves[k] + 3.5 for k in beside.query(p.buffer(15))) else 400

    def hop(start, goals, limit, sharp, loose=False):
        """From states (node, node before) to every goal: the cheapest way, never doubling back."""
        best, came, todo, done, k = dict(start), {}, [], {}, 0
        for s, c in start.items():
            heapq.heappush(todo, (c, k, s))
            k += 1
        base = min(start.values())
        while todo:
            c, _, s = heapq.heappop(todo)
            if c > best[s] or c > base + limit:
                continue
            n, was = s
            if n in goals and s not in start:
                done.setdefault(n, (c, s))
            for m in rails.to[n]:
                if (not loose and (n, m) not in rails.main) or m == was or (was is not None and turn(rails.at[was], rails.at[n], rails.at[m]) > sharp):
                    continue
                t = (m, n)
                v = c + cost(n, m)
                if v < best.get(t, 1e18):
                    best[t], came[t] = v, s
                    k += 1
                    heapq.heappush(todo, (v, k, t))
        return done, came

    hops, index, orders = [], {}, {}
    for seq in sorted({tuple(r[0]) for r in local["routes"]}):
        states = {(n, None): stand(n) for n in spots[seq[0]]}
        steps = []
        for a, b in zip(seq, seq[1:]):
            goals, far = set(spots[b]), math.dist(homes[a], homes[b])
            back = {}
            done, came = hop(states, goals, far * 2.2 + 2500, 35)
            if not done:
                # It leaves the way it came, as at Chengalpattu for Kanchipuram.
                for t in states:
                    if t[0] not in back or states[t] < states[back[t[0]]]:
                        back[t[0]] = t
                states = {(n, None): states[t] for n, t in back.items()}
                # Some through tracks are marked as sidings, and some points are drawn sharper than they are.
                for sharp, loose, more in ((35, False, 6000), (80, True, 6000), (181, True, 40_000)):
                    done, came = hop(states, goals, far * 2.2 + more, sharp, loose)
                    if done:
                        break
            if not done:
                raise SystemExit(f"No way along the tracks from {local['stops'][a][0]} to {local['stops'][b][0]}")
            steps.append((came, states, back))
            states = {s: c + stand(n) for n, (c, s) in done.items()}
        # Back from the cheapest end.
        s, rows = min(states, key=states.get), []
        for came, start, back in steps[::-1]:
            row = [s[0]]
            while s not in start:
                s = came[s]
                row.append(s[0])
            rows.append(row[::-1])
            s = back.get(s[0], s)
        ids = []
        for row in rows[::-1]:
            key = tuple(row)
            if key not in index:
                index[key] = len(hops)
                hops.append(row)
            ids.append(index[key])
        orders[seq] = ids
    print(f"  {len(orders)} orders of stops, {len(hops)} hops between stations")
    return hops, orders, halts, homes, (tree, edges)


def spine(shape, step=10):
    """A platform as cuts across it: [x, z, half its width] every few metres."""
    box = shape.minimum_rotated_rectangle.exterior.coords
    a, b, c = box[0], box[1], box[2]
    (p, q) = ((a, b), (b, c)) if math.dist(a, b) > math.dist(b, c) else ((b, c), (a, b))
    long = math.dist(*p)
    if long < 30:
        return []
    ux, uz = (p[1][0] - p[0][0]) / long, (p[1][1] - p[0][1]) / long
    wide = math.dist(*q)
    side = 1 if ((q[1][0] - q[0][0]) * -uz + (q[1][1] - q[0][1]) * ux) > 0 else -1
    # The far side of the box is on the side that the second edge goes to, or on the other when that edge comes first.
    mid = shape.minimum_rotated_rectangle.centroid
    out, n = [], max(2, round(long / step))
    for i in range(n + 1):
        d = (i / n - 0.5) * (long - 1)
        x, z = mid.x + ux * d, mid.y + uz * d
        cut = shape.intersection(LineString([(x + uz * wide, z - ux * wide), (x - uz * wide, z + ux * wide)]))
        parts = [g for g in getattr(cut, "geoms", [cut]) if g.geom_type == "LineString" and g.length > 1.2]
        if parts:
            g = max(parts, key=lambda g: g.length)
            m = g.interpolate(0.5, normalized=True)
            out.append((m.x, m.y, min(9, g.length / 2)))
    return out if len(out) > 2 else []


def mapped():
    """Railway platforms on the map; the metro's own are drawn already."""
    metro = [Point(to_xz(e["lon"], e["lat"])) for e in elements("stops") if e["type"] == "node" and e.get("tags", {}).get("subway") == "yes" and e["tags"].get("railway") == "station"]
    out = []
    for e in elements("stops"):
        t = e.get("tags", {})
        if e["type"] != "way" or "highway" in t or t.get("subway") == "yes" or t.get("bus") == "yes" or (t.get("railway") != "platform" and not (t.get("public_transport") == "platform" and t.get("train") == "yes")):
            continue
        pts = line_of(e)
        shape = Polygon(pts).buffer(0) if len(pts) > 3 and pts[0] == pts[-1] else LineString(pts).buffer(2.5, cap_style="flat")
        s = spine(shape)
        if s and not (t.get("train") != "yes" and any(m.distance(shape) < 12 for m in metro) and "ref" not in t):
            out.append(s)
    return out


def beside(rails, tree, edges, hops, orders, real, rail_lines):
    """A usual platform for every track where trains stop and the map has none: as long as 12 coaches."""
    shapes = [LineString([(s[0], s[1]) for s in p]) for p in real]
    halves = [max(s[2] for s in p) for p in real]
    out = []
    seen = []
    for seq, ids in orders.items():
        for k, station in enumerate(seq):
            row = hops[ids[k]] if k < len(ids) else hops[ids[k - 1]][::-1]
            n = row[0]
            here = Point(rails.at[n])
            if any(shapes[i].distance(here) < halves[i] + 3.5 for i in range(len(shapes))) or any(s == station and math.dist(p, rails.at[n]) < 1.5 for s, p in seen):
                continue
            seen.append((station, rails.at[n]))
            ahead = hops[ids[k]] if k < len(ids) else []
            behind = hops[ids[k - 1]] if k else []
            line = [rails.at[m] for m in behind[:-1]] + [rails.at[n]] + [rails.at[m] for m in ahead[1:]]
            line = LineString([p for i, p in enumerate(line) if not i or math.dist(p, line[i - 1]) > 0.01])
            mid = line.project(here)
            row_ = cross(rails, tree, edges, *(ahead[:2] if ahead else behind[-2:]))
            own = min(row_, key=abs) if row_ else 0
            right = min((o - own for o in row_ if o - own > 1), default=99)
            left = min((own - o for o in row_ if own - o > 1), default=99)
            side = -1 if left >= 7 else 1 if right >= 7 else 0
            if not side:
                continue
            half = min(3, ((left if side < 0 else right) - 3.6) / 2)
            cuts = []
            for d in range(-130, 131, 13):
                at = mid + d
                if not 1 < at < line.length - 1:
                    # Past the end of the line, straight on.
                    a, b = (line.interpolate(0), line.interpolate(3)) if at <= 1 else (line.interpolate(line.length - 3), line.interpolate(line.length))
                    over = at if at <= 1 else at - line.length
                    base = a if at <= 1 else b
                else:
                    a, b, over = line.interpolate(at - 1), line.interpolate(at + 1), 0
                    base = line.interpolate(at)
                long = math.hypot(b.x - a.x, b.y - a.y) or 1
                ux, uz = (b.x - a.x) / long, (b.y - a.y) / long
                off = side * (1.7 + half)
                cuts.append((base.x + ux * over - uz * off, base.y + uz * over + ux * off, half))
            spot = LineString([(c[0], c[1]) for c in cuts])
            # Never over another track.
            if rail_lines.query(spot.buffer(half + 1), "intersects").size:
                hit = [i for i in rail_lines.query(spot.buffer(half + 1), "intersects")]
                if hit:
                    cuts = [c for c in cuts if not rail_lines.query(Point(c[0], c[1]).buffer(half + 0.9), "intersects").size]
            if len(cuts) > 6 and not any(shapes[i].distance(spot) < halves[i] + half for i in range(len(real))):
                out.append(cuts)
                shapes.append(LineString([(c[0], c[1]) for c in cuts]))
                halves.append(half)
    return out


def signals(ways):
    """Usual places for signals, as the map has only a few: where a train leaves a platform, then every kilometre.

    Gives [x, z, y, heading] for each, and for every hop its signals and how far along it they are."""
    out, of = [], [None] * len(ways)
    for i in sorted(range(len(ways)), key=lambda i: LineString([p[:2] for p in ways[i]]).length):
        pts = [p for k, p in enumerate(ways[i]) if not k or p[:2] != ways[i][k - 1][:2]]
        line = LineString([p[:2] for p in pts])
        near = line.buffer(1)
        row = []
        for k, (x, z, _, yaw) in enumerate(out):
            if near.contains(Point(x, z)):
                d = line.project(Point(x, z))
                a, b = line.interpolate(max(0, d - 2)), line.interpolate(d + 2)
                if math.cos(math.atan2(-(b.y - a.y), b.x - a.x) - yaw) > 0.7:
                    row.append((d, k))
        row.sort()
        first = 146 if line.length > 300 else line.length * 0.6
        marks = [first] if not any(abs(d - first) < 250 for d, _ in row) else []
        ends = sorted(marks + [d for d, _ in row]) + [line.length - 150]
        for a, b in zip(ends, ends[1:]):
            n = int((b - a) // 1000)
            marks += [a + (b - a) * (j + 1) / (n + 1) for j in range(n)]
        for d in marks:
            a, b, m = line.interpolate(max(0, d - 2)), line.interpolate(d + 2), line.interpolate(d)
            at, y = 0, 0
            for p, q in zip(pts, pts[1:]):
                far = math.dist(p[:2], q[:2])
                if at + far >= d:
                    y = p[2] + (q[2] - p[2]) * (d - at) / (far or 1)
                    break
                at += far
            row.append((d, len(out)))
            out.append((m.x, m.y, y, math.atan2(-(b.y - a.y), b.x - a.x)))
        of[i] = [v for d, k in sorted(row) for v in (k, round(d))]
    return [[round(x, 1), round(z, 1), round(y, 1), round(a, 3)] for x, z, y, a in out], of


def over(tracks, platforms):
    """OSM ids of buildings that stand over tracks or platforms: station roofs, which the map draws as solid blocks."""
    lines = STRtree(tracks + [LineString([(c[0], c[1]) for c in p]) for p in platforms])
    shapes = {e["id"]: Polygon(line_of(e)) for e in elements("covers") if len(e["geometry"]) > 3}
    out = []
    for i, s in shapes.items():
        s = s.buffer(0)
        if any(lines.geometries[k].intersection(s).length > 6 for k in lines.query(s, "intersects")):
            out.append(i)
    return sorted(out)


def shaped(ways):
    out = []
    for e in ways:
        t = e["tags"]
        one = t.get("oneway") in ("yes", "1", "-1", "true") or t.get("junction") == "roundabout"
        try:
            lanes, sure = max(1, min(8, int(t["lanes"]))), 1
        except (KeyError, ValueError):
            lanes, sure = LANES.get(t["highway"], (1, 2))[0 if one else 1], 0
        pts, ids = line_of(e), e["nodes"]
        if t.get("oneway") == "-1":
            pts, ids = pts[::-1], ids[::-1]
        out.append({"pts": pts, "ids": ids, "rank": RANK.get(t["highway"], 0), "median": 0, "lanes": lanes, "one": int(one), "level": max(0, int(t.get("layer", "1")) if t.get("layer", "1").lstrip("-").isdigit() else 1) if t.get("bridge", "no") != "no" else 0, "half": max(2.6, lanes * LANE / 2 + 0.4) if sure or t["highway"] not in SMALL else SMALL[t["highway"]], "kind": t["highway"], "way": e["id"], "name": t.get("name", ""), "sure": sure})
    return out


def ramps():
    return [e for e in elements("junctions") if e["type"] == "way" and e["tags"].get("tunnel") != "yes"]


def lanes(ways, chosen):
    """The small streets that are chosen. They were fetched later than the greater roads, so where they meet they take those roads' points."""
    at = {n: p for r in ways for n, p in zip(r["ids"], r["pts"])}
    out = shaped([e for e in elements("minor") if chosen(e)])
    for r in out:
        r["pts"] = [at.get(n, p) for n, p in zip(r["ids"], r["pts"])]
    return out


def pieces(ways):
    """Roads cut where three or more ways meet. `ends` says what is at each end: 0 nothing, 1 a junction, 2 the same road going on."""
    arms = defaultdict(int)
    for r in ways:
        for i, n in enumerate(r["ids"]):
            arms[n] += 2 if 0 < i < len(r["ids"]) - 1 else 1
    kind = lambda n: 1 if arms[n] > 2 else arms[n] - 1 and 2
    out = []
    for r in ways:
        ids = r["ids"]
        cuts = [0, *(i for i in range(1, len(ids) - 1) if arms[ids[i]] > 2), len(ids) - 1]
        out += [{**r, "pts": r["pts"][a : b + 1], "ids": ids[a : b + 1], "ends": [kind(ids[a]), kind(ids[b])]} for a, b in zip(cuts, cuts[1:])]
    return out


def densified(r, step=10):
    pts, ids = [r["pts"][0]], [r["ids"][0]]
    for (p, a), (q, b) in zip(zip(r["pts"], r["ids"]), zip(r["pts"][1:], r["ids"][1:])):
        n = math.ceil(math.dist(p, q) / step)
        for k in range(1, n):
            pts.append((p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n))
            ids.append((a, b, k))
        pts.append(q)
        ids.append(b)
    r["pts"], r["ids"] = pts, ids


def raised(roads, rails):
    """Gives every point of a road its height: flyovers rise over what they cross, with a ramp at each end."""
    lines = [LineString(r["pts"]) for r in roads]
    tree, up = STRtree(lines), [i for i, r in enumerate(roads) if r["level"]]
    for i in {k for b in up for k in tree.query(lines[b].buffer(DECK * 2 / CLIMB), "intersects")}:
        densified(roads[i])
    at, to, bridge, ground = {}, defaultdict(dict), defaultdict(dict), set()
    for r in roads:
        at.update(zip(r["ids"], r["pts"]))
        for a, b in zip(r["ids"], r["ids"][1:]):
            for net in (to, bridge) if r["level"] else (to,):
                net[a][b] = net[b][a] = math.dist(at[a], at[b])
        if not r["level"]:
            ground.update(r["ids"])
    # What each bridge goes over.
    over = defaultdict(list)
    rtree = STRtree(rails)
    for i in up:
        near = [lines[k] for k in tree.query(lines[i], "crosses") if roads[k]["level"] < roads[i]["level"]] + [rails[k] for k in rtree.query(lines[i], "crosses")]
        for l in near:
            x = lines[i].intersection(l)
            over[i] += [lines[i].project(Point(p.coords[0])) for p in getattr(x, "geoms", [x])]
    # Bridges that run on into each other.
    home, groups = {}, []
    for n in bridge:
        if n in home:
            continue
        home[n], todo = len(groups), [n]
        for m in todo:
            for k in bridge[m]:
                if k not in home:
                    home[k] = len(groups)
                    todo.append(k)
        groups.append(sum(bridge[m][k] for m in todo for k in bridge[m]) / 2)
    high = {home[roads[i]["ids"][0]] for i in over if over[i]} | {g for g, long in enumerate(groups) if long > LONG}
    top = defaultdict(int)
    for i in up:
        if home[roads[i]["ids"][0]] in high:
            for n in roads[i]["ids"]:
                top[n] = max(top[n], roads[i]["level"] * DECK)

    def spread(start, net, step):
        best, todo = dict(start), [(v, str(n), n) for n, v in start.items()]
        heapq.heapify(todo)
        while todo:
            v, _, n = heapq.heappop(todo)
            if v > best[n]:
                continue
            for m, d in net[n].items():
                w = v + d * step
                if w < best.get(m, 1e9) and w < (0 if step is CLIMB and net is to else 1e8):
                    best[m] = w
                    heapq.heappush(todo, (w, str(m), m))
        return best

    # Up from the ground at both ends of the bridge.
    rise = spread({n: 0 for n in top if n in ground}, bridge, CLIMB)
    y = {n: min(t, rise.get(n, t)) for n, t in top.items()}
    # Where something passes under too near the end, the ramp starts before the bridge. Heights are negative here, the highest first.
    need = {}
    for i, spots in over.items():
        r = roads[i]
        along = [0]
        for a, b in zip(r["pts"], r["pts"][1:]):
            along.append(along[-1] + math.dist(a, b))
        for d in spots:
            n = r["ids"][min(range(len(along)), key=lambda k: abs(along[k] - d))]
            if y.get(n, 0) < r["level"] * DECK - 0.7:
                need[n] = min(need.get(n, 0), -r["level"] * DECK)
    # All of it together, so that no road climbs faster, also from one level of a bridge to the next.
    y = {n: -v for n, v in spread({n: min(-y.get(n, 0), need.get(n, 0)) for n in y.keys() | need.keys()}, to, CLIMB).items()}

    def eased(v):
        n, f = divmod(v / DECK, 1)
        return DECK * (n + f * f * (3 - 2 * f))

    for r in roads:
        r["pts"] = [(*p, eased(y.get(n, 0))) for p, n in zip(r["pts"], r["ids"])]
    print(f"  {len(high)} flyovers and bridges raised, {len(need)} with longer ramps, the highest {max(p[2] for r in roads for p in r['pts']):.1f} m")


def height(r, line, p):
    """How high a road is beside a place."""
    d, far = line.project(p), 0
    for a, b in zip(r["pts"], r["pts"][1:]):
        long = math.dist(a[:2], b[:2])
        if far + long >= d:
            return a[2] + (b[2] - a[2]) * (d - far) / (long or 1)
        far += long
    return r["pts"][-1][2]


def lean(pts):
    """Straight parts lose their middle points, in plan and in height."""
    keep, out = set(thin([p[:2] for p in pts], 0.25)), [pts[0]]
    for a, p, b in zip(pts, pts[1:], pts[2:]):
        if p[:2] in keep or abs(p[2] - (a[2] + b[2]) / 2) > 0.02:
            out.append(p)
    return [*out, pts[-1]]


def borders(roads):
    """Kerbs in the middle of divided roads (0) and walls along flyovers and ramps (1), open wherever another road joins: kind, points."""
    lines = [LineString([p[:2] for p in r["pts"]]) for r in roads]
    room = [l.buffer(r["half"] - 0.1, cap_style="flat") for r, l in zip(roads, lines)]
    tree = STRtree(room)
    out = []
    for i, (r, l) in enumerate(zip(roads, lines)):
        up = r["level"] or max(p[2] for p in r["pts"]) > 1
        if l.length < (4 if up else 24) or not (up or r["median"]):
            continue
        for side in (1, -1) if up else (1,):
            # A street's kerb leaves room to turn at a junction.
            a, b = (0 if up or end != 1 else 12 for end in r["ends"])
            e = (substring(l, a, l.length - b) if l.length > a + b + 2 else LineString()).offset_curve(side * (r["half"] + 0.25))
            joins = []
            for k in tree.query(e, "intersects"):
                x = room[k].intersection(e).centroid if k != i else None
                if x and not x.is_empty and abs(height(roads[k], lines[k], x) - height(r, l, x)) < 2:
                    joins.append(room[k])
            e = e.difference(union_all(joins)) if joins else e
            for p in getattr(e, "geoms", [e]):
                if p.length > 4:
                    pts = [(*c, height(r, l, Point(c))) for c in (p.segmentize(10) if up else p).coords]
                    out.append((int(bool(up)), lean(pts)))
    return out, lines, room, tree


def pillars(roads, lines, room, tree, rails):
    """What holds the flyovers up: x, z, the way ahead, the height of the road and half its width. None stands on a road or a railway."""
    rtree, out = STRtree(rails), []
    for i, (r, l) in enumerate(zip(roads, lines)):
        if max(p[2] for p in r["pts"]) < 4:
            continue
        d = 12
        while d < l.length - 4:
            for by in (0, 5, -5, 9, -9):
                p = l.interpolate(d + by)
                y = height(r, l, p)
                spot = p.buffer(1.4)
                if y < 4 or any(height(roads[k], lines[k], p) < y - 3 for k in tree.query(spot, "intersects") if k != i) or rtree.query(p.buffer(3.5), "intersects").size:
                    continue
                q = l.interpolate(d + by + 1)
                out.append([round(p.x, 1), round(p.y, 1), round(math.atan2(-(q.y - p.y), q.x - p.x), 3), round(y, 1), round(r["half"], 1)])
                break
            d += 32
    return out


def together(signals):
    """Signals within 70 m work together: which set each belongs to, and whether it is green first (0) or second (1), by the way it faces."""
    out, sets = {}, []
    for i, (x, z, yaw) in enumerate(signals):
        k = next((k for k, s in enumerate(sets) if math.dist(s[:2], (x, z)) < 70), None)
        if k is None:
            k = len(sets)
            sets.append((x, z, yaw))
        out[i] = k, int(abs(math.sin(yaw - sets[k][2])) > 0.7)
    return out


def marks(roads):
    """Zebra crossings and traffic signals on the roads: x, z, the way ahead, what they span from left to right, 1 for signals, the height, the set and turn of signals; roads get theirs in `lights` too: how far along, and 1 for the way back."""
    found = {e["id"]: e["tags"] for e in elements("junctions") if e["type"] == "node"}
    out, done = [], set()
    for r in roads:
        pts, ids, half = [p[:2] for p in r["pts"]], r["ids"], r["half"]
        flat = LineString(pts)
        r["lights"] = []
        for i, n in enumerate(ids):
            t = found.get(n)
            if not t:
                continue
            way = t.get("traffic_signals:direction", t.get("direction", ""))
            lit = t["highway"] == "traffic_signals"
            if not lit and (n in done or t.get("crossing") == "unmarked" or r["rank"] == 0):
                continue
            done.add(n)
            # Traffic comes to a signal along the road, and against it too if it is not one-way.
            for back in (False, True) if lit and not r["one"] else (False,):
                if lit and way in ("forward", "backward") and (way == "backward") != back:
                    continue
                p, k = (pts[::-1], len(pts) - 1 - i) if back else (pts, i)
                if lit and k == 0:
                    continue
                l = LineString(p)
                at = LineString(p[: k + 1]).length if k else 0
                # Where roads cross, the stop line is before the junction.
                at = max(l.length * 0.3, at - 11) if lit and k == len(p) - 1 and r["ends"][0 if back else 1] == 1 else at
                a, b = l.interpolate(max(0, at - 1)), l.interpolate(min(l.length, at + 1))
                m = l.interpolate(at)
                out.append([round(m.x, 1), round(m.y, 1), round(math.atan2(-(b.y - a.y), b.x - a.x), 3), round(-half, 1), round(half if r["one"] or not lit else 0, 1), int(lit), round(height(r, flat, m), 1)])
                if lit:
                    r["lights"].append([l.length - at if back else at, int(back), len(out) - 1])
    signals = [i for i, m in enumerate(out) if m[5]]
    sets = together([out[i][:3] for i in signals])
    for n, i in enumerate(signals):
        out[i] += sets[n]
    for r in roads:
        r["lights"] = [[d, back, *out[i][7:]] for d, back, i in r["lights"]]
    return out


def roads():
    out = shaped([e for e in elements("roads") if e["tags"]["highway"] in LANES and e["tags"].get("tunnel") != "yes"])
    lines = [LineString(r["pts"]) for r in out]
    tree = STRtree(lines)
    for r, l in zip(out, lines):
        if not r["one"] or l.length < 25:
            continue
        a, b = l.interpolate(l.length / 2 - 1), l.interpolate(l.length / 2 + 1)
        ux, uz = (b.x - a.x) / 2, (b.y - a.y) / 2
        ray = LineString([(a.x - uz * 2, a.y + ux * 2), (a.x - uz * 24, a.y + ux * 24)])
        for i in tree.query(ray, "intersects"):
            o = out[i]
            if o is r or not o["one"] or o["level"] != r["level"]:
                continue
            hit = lines[i].intersection(ray)
            if hit.is_empty:
                continue
            at = lines[i].project(hit.centroid)
            c, d = lines[i].interpolate(max(0, at - 1)), lines[i].interpolate(at + 1)
            if (d.x - c.x) * ux + (d.y - c.y) * uz < 0:
                r["median"] = 1
                # Two carriageways never overlap in the middle.
                gap = Point(l.interpolate(l.length / 2)).distance(lines[i])
                r["half"] = min(r["half"], max(3, gap / 2 - 0.25)) if gap < r["half"] + o["half"] else r["half"]
                break
    return out, lines, tree


def passing(transit):
    """The lines that buses drive past each stop."""
    out, files = defaultdict(list), {}
    for kind, name, seq, _, _, works, *_ in transit["routes"]:
        if kind:
            continue
        if name not in files:
            rows = json.loads((OUT / "ways" / f"{re.sub(r'[^A-Za-z0-9]', '_', name)}.json").read_text())
            files[name] = {}
            for w, row in rows.items():
                x, z, pts = 0, 0, []
                for dx, dz in zip(row[::2], row[1::2]):
                    x, z = x + dx, z + dz
                    pts.append((x / 2, z / 2))
                files[name][w] = LineString(pts)
        at = 0
        for step in seq:
            at += step
            out[at] += [files[name][w] for w in works if w in files[name]]
    return out


def halts_by_road(ways, lines, tree):
    """Bus stops moved to the left edge of their road, and what the map knows about them."""
    transit = json.loads((OUT / "transit.json").read_text())
    checked = json.loads((CACHE / "stops/checked.json").read_text())
    known = [(Point(to_xz(e["lon"], e["lat"])), e["tags"]) for e in elements("stops") if e["type"] == "node" and e.get("tags", {}).get("highway") == "bus_stop"]
    ktree = STRtree([k[0] for k in known])
    shelters = STRtree([Polygon(line_of(e)).centroid for e in elements("stops") if e["type"] == "way" and e.get("tags", {}).get("amenity") == "shelter" and len(e["geometry"]) > 3 and e["tags"].get("shelter_type", "public_transport") == "public_transport"])
    after, serving = {}, defaultdict(set)
    for kind, name, seq, *_ in transit["routes"]:
        if kind:
            continue
        at, row = 0, []
        for s in seq:
            at += s
            row.append(at)
            serving[at].add(name)
        for a, b in zip(row, row[1:]):
            after.setdefault(a, b)
    out, moved, driven = [], 0, passing(transit)
    for i in serving:
        _, x, z, *_ = transit["stops"][i]
        x, z = checked["stops"][str(i)][1] or (x, z)
        p = Point(x, z)
        # On the side where most of its buses drive.
        here = defaultdict(list)
        for l in driven[i]:
            far = l.distance(p)
            if far < 60:
                at = l.project(p)
                a, b = l.interpolate(max(0, at - 2)), l.interpolate(min(l.length, at + 2))
                here[round(math.atan2(-(b.y - a.y), b.x - a.x) / (math.pi / 4)) % 8].append((far, at, l, math.atan2(-(b.y - a.y), b.x - a.x)))
        flag = 0
        if here:
            _, at, l, yaw = min(max(here.values(), key=lambda v: (len(v), -min(o[0] for o in v))), key=lambda v: v[0])
            m = l.interpolate(at)
            ux, uz = math.cos(yaw), -math.sin(yaw)
            # The road there: the nearest one that goes the same way.
            best, half, off = 9, 3.2, 1.2
            for k in tree.query(m.buffer(12)):
                d = lines[k].project(m)
                c, e = lines[k].interpolate(max(0, d - 1)), lines[k].interpolate(d + 1)
                same = ((e.x - c.x) * ux + (e.y - c.y) * uz) / (math.dist((c.x, c.y), (e.x, e.y)) or 1)
                gap = lines[k].distance(m)
                if (same if ways[k]["one"] else abs(same)) > 0.8 and gap < best:
                    best, half, off = gap, ways[k]["half"], gap
            x, z = m.x + uz * (half - off + 1.7), m.y - ux * (half - off + 1.7)
            moved += 1
        elif i in after:
            n = transit["stops"][after[i]]
            long = math.dist((x, z), (n[1], n[2])) or 1
            ux, uz = (n[1] - x) / long, (n[2] - z) / long
            x, z = x + uz * 5, z - ux * 5
        else:
            continue
        tags = min(((known[k][0].distance(p), known[k][1].get("shelter", "")) for k in ktree.query(p.buffer(45))), default=(0, ""))[1]
        if tags == "yes" or shelters.query(p.buffer(30), "intersects").size:
            flag = 2
        elif tags == "no":
            flag = 1
        out.append((x, z, math.atan2(-uz, ux), i, flag))
    print(f"  {len(out)} bus stops, {moved} beside the way of their buses; shelter: {sum(o[4] == 2 for o in out)} yes, {sum(o[4] == 1 for o in out)} no, the rest not known")
    order = lambda n: (int(re.match(r"\d*", n)[0] or 9999), n)
    buses = {i: sorted(s, key=order) for i, s in serving.items()}
    # All of them in one small list too, for the map to show from higher up. 0 is on MTC's list only, 1 is confirmed by another source, 2 is on the map only.
    names = sorted({n for s in buses.values() for n in s}, key=order)
    at = {n: k for k, n in enumerate(names)}
    rows = [[transit["stops"][i][0], round(x), round(z), int(checked["stops"][str(i)][0] != "unsure"), [at[n] for n in buses[i]], i] for x, z, _, i, _ in out]
    rows += [[n, x, z, 2, []] for n, x, z in checked["added"]]
    (OUT / "stops.json").write_text(json.dumps({"buses": names, "stops": rows}, ensure_ascii=False, separators=(",", ":")))
    # The planner and the driving game use the same places as the signs.
    for x, z, _, i, _ in out:
        transit["stops"][i][1:3] = round(x), round(z)
    (OUT / "transit.json").write_text(json.dumps(transit, ensure_ascii=False, separators=(",", ":")))
    print(f"  stops.json: {len(rows)}, {(OUT / 'stops.json').stat().st_size // 1024} KB")
    return out, lambda i: transit["stops"][i][0], buses


def main():
    rails = Rails()
    local = json.loads((OUT / "local.json").read_text())
    real = mapped()
    hops, orders, halts, homes, (tree, edges) = routed(rails, local, real)
    lines = [LineString([rails.at[n] for n in ids]) for ids, _ in rails.ways]
    usual = beside(rails, tree, edges, hops, orders, real, STRtree(lines))

    def points(ids):
        """Straight parts lose their middle points, in plan and in height."""
        pts = [(*rails.at[n], rails.y(n)) for n in ids]
        flat = {p[:2]: p for p in pts}
        keep = {p for p in thin([p[:2] for p in pts], 0.12)}
        return [p for i, p in enumerate(pts) if p[:2] in keep or (0 < i < len(pts) - 1 and abs(p[2] - (pts[i - 1][2] + pts[i + 1][2]) / 2) > 0.05)] if len(flat) > 1 else pts

    allp = [(p, 1) for p in real] + [(p, 0) for p in usual]
    where = STRtree([LineString([rails.at[a], rails.at[b]]) for a, b in edges])
    platforms = []
    for p, sure in allp:
        mid = Point(p[len(p) // 2][:2])
        k = min(range(len(homes)), key=lambda i: math.dist(homes[i], (mid.x, mid.y)))
        if math.dist(homes[k], (mid.x, mid.y)) > 450:
            continue
        a, b = edges[where.nearest(mid)]
        y = max(rails.y(a), rails.y(b))
        platforms.append([k, sure, round(y / UNIT), pack(p)])
    stations = []
    for i, (name, _, _) in enumerate(local["stops"]):
        t = halts[i]
        stations.append([round(homes[i][0]), round(homes[i][1]), t.get("name:ta", ""), t.get("name:hi", ""), t.get("ref", "")])
    ways = [points(h) for h in hops]
    posts, by_hop = signals(ways)
    data = {
        "unit": UNIT,
        "tracks": [[int(main), pack(points(ids))] for ids, main in rails.ways if len(ids) > 1],
        "stations": stations,
        "platforms": platforms,
        "hops": [pack(w) for w in ways],
        "signals": posts,
        "covers": steps_of(over(lines, real + usual)),
        "passed": by_hop,
        "orders": [orders[tuple(r[0])] for r in local["routes"]],
    }
    (OUT / "rail.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    print(f"rail.json {(OUT / 'rail.json').stat().st_size // 1024} KB; {len(real)} platforms on the map, {len(usual)} usual ones; {len({p[0] for p in platforms if p[1]})} stations with real ones, {len({p[0] for p in platforms})} of {len(stations)} with any")

    ways, *_ = roads()
    # The small streets that buses use are drawn too.
    used = set(json.loads((CACHE / "minor/used.json").read_text()))
    slips = shaped(ramps())
    small = lanes(ways + slips, lambda e: e["id"] in used)
    everything = ways + slips + small
    every = [LineString(r["pts"]) for r in everything]
    stops, transit_name, buses = halts_by_road(everything, every, STRtree(every))
    drawn = pieces(ways + slips + small)
    tracks = [LineString([rails.at[n] for n in ids]) for ids, _ in rails.ways if len(ids) > 1 and max(rails.y(n) for n in ids) < 2]
    raised(drawn, tracks)
    drawn.sort(key=lambda r: (max(p[2] for p in r["pts"]), r["rank"]))
    spots = marks(drawn)
    tiles = defaultdict(lambda: {"roads": [], "stops": [], "marks": [], "edges": [], "pillars": []})
    square = lambda p: tiles[int(p[0] // TILE), int(p[1] // TILE)]
    # Long ways are cut, so that each piece lies near its square.
    cut = lambda pts: [pts[i : i + 25] for i in range(0, len(pts) - 1, 24)]
    middle = lambda part: part[len(part) // 2]
    for r in drawn:
        parts, far = cut(lean(r["pts"])), 0
        for i, part in enumerate(parts):
            ends = [r["ends"][0] if i == 0 else 2, r["ends"][1] if i == len(parts) - 1 else 2]
            long = LineString([p[:2] for p in part]).length
            lights = [v for d, *rest in r["lights"] if far <= d < far + long or (i == len(parts) - 1 and d >= far + long) for v in (round(d - far, 1), *rest)]
            square(middle(part))["roads"].append([r["lanes"], round(r["half"] * 10), r["one"], *ends, pack(part), *([lights] if lights else [])])
            far += long
    sides, lines, room, rtree = borders(drawn)
    for kind, pts in sides:
        for part in cut(pts):
            square(middle(part))["edges"].append([kind, pack(part)])
    posts = pillars(drawn, lines, room, rtree, tracks)
    for p in posts:
        square(p)["pillars"].append(p)
    for m in spots:
        square(m)["marks"].append(m)
    for x, z, yaw, i, flag in stops:
        tiles[int(x // TILE), int(z // TILE)]["stops"].append([round(x, 1), round(z, 1), round(yaw, 3), transit_name(i), flag, buses[i]])
    out = OUT / "near"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir()
    size = []
    for (x, z), t in tiles.items():
        text = json.dumps(t, separators=(",", ":"))
        size.append(len(text))
        (out / f"{x}_{z}.json").write_text(text)
    (out / "index.json").write_text(json.dumps({"unit": UNIT, "tile": TILE, "tiles": [f"{x}_{z}" for x, z in tiles]}, separators=(",", ":")))
    print(f"{len(tiles)} squares, {sum(size) // 1024} KB, the largest {max(size) // 1024} KB; lanes known for {sum(r['sure'] for r in ways)} of {len(ways)} roads; {len(slips)} slip roads, {len(small)} small streets, {len(drawn)} pieces, {sum(m[5] for m in spots)} signals, {sum(not m[5] for m in spots)} crossings, {len(posts)} pillars")


if __name__ == "__main__":
    main()
