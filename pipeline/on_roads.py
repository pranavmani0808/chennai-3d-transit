"""Puts the bus paths of MTC's timetable onto the real roads.

MTC's own paths have a point every hundred metres or so and cut across blocks and medians between them. This finds the roads
that each one means (a hidden Markov model, as map matching usually does), keeps to one-way streets, and then runs along the
middle of the kerb lane, where the buses drive and stop. Run minor.overpassql into data-cache/minor/osm.json first.
"""
import heapq
import math
from collections import defaultdict
from functools import cache

import numpy as np
from shapely import LineString, STRtree, box, points

import build_near as near
from build_lines import thin

# Points are put this close together (m), and roads are looked for this far around them.
STEP, REACH = 60, 70
# How far off a road a point usually is (m), and how much a detour costs.
SPREAD, DETOUR = 12, 25
# Buses keep to the greater roads: how much longer a metre of each other kind counts.
SLOW = {"service": 1.6, "living_street": 1.5, "residential": 1.25, "road": 1.25, "unclassified": 1.1}
# A way between two points is looked for this far (m), and then farther if there is none.
CLOSE, FAR = 700, 2500
# Against a one-way street only where nothing else leads on: it counts this many times as long, and this much more (m).
AGAINST = (4, 200)
# Where a bus turns from one road into another, its curve starts this far before the corner (m).
CORNER = 8


def beside(pts, by):
    """The line moved to the left of the way it runs."""
    out = []
    for i, (x, z) in enumerate(pts):
        a, b = pts[max(0, i - 1)], pts[min(len(pts) - 1, i + 1)]
        r, s = math.dist(a, (x, z)) or 1, math.dist(b, (x, z)) or 1
        dx, dz = (x - a[0]) / r + (b[0] - x) / s, (z - a[1]) / r + (b[1] - z) / s
        long = math.hypot(dx, dz) or 1
        far = by / long * (min(1.5, 2 / long) if 0 < i < len(pts) - 1 else 1)
        out.append((x + dz * far, z - dx * far))
    return out


def lane(r):
    """How far left of the middle of a road its kerb lane is."""
    each = (2 * r["half"] - 0.8) / r["lanes"] if r["one"] else (r["half"] - 0.4) / max(1, r["lanes"] // 2)
    return r["half"] - 0.4 - each / 2


class Net:
    def __init__(self, shapes):
        main, *_ = near.roads()
        ramps = near.shaped(near.ramps())
        # Only the small streets that some bus comes close to.
        way = STRtree([LineString(s) for s in shapes if len(s) > 1])
        minor = near.lanes(main + ramps, lambda e: way.query(LineString(near.line_of(e)), "dwithin", REACH).size)
        self.ways = main + ramps + minor
        self.pieces = [p for p in near.pieces(self.ways) if len(p["pts"]) > 1 and LineString(p["pts"]).length > 0.01]
        self.lines = [LineString(p["pts"]) for p in self.pieces]
        self.tree = STRtree(self.lines)
        self.slow = [SLOW.get(p["kind"], 1) for p in self.pieces]
        self.out = defaultdict(list)
        for i, p in enumerate(self.pieces):
            cost = self.lines[i].length * self.slow[i]
            self.out[p["ids"][0]].append((p["ids"][-1], cost, i, 0))
            self.out[p["ids"][-1]].append((p["ids"][0], cost * AGAINST[0] + AGAINST[1] if p["one"] else cost, i, 1))
        self.known = {}
        print(f"  {len(main)} main roads, {len(ramps)} slip roads, {len(minor)} small streets near a bus")

    def reach(self, start, far):
        """Every junction within reach: how far, and the piece that leads there."""
        if (start, far) in self.known:
            return self.known[start, far]
        best, came, todo, done = {start: 0}, {}, [(0, 0, start)], set()
        k = 0
        while todo:
            c, _, n = heapq.heappop(todo)
            if n in done:
                continue
            done.add(n)
            for m, d, i, back in self.out[n]:
                if c + d < best.get(m, far):
                    best[m], came[m] = c + d, (n, i, back)
                    k += 1
                    heapq.heappush(todo, (c + d, k, m))
        self.known[start, far] = best, came
        return best, came

    @cache
    def near(self, p, ux, uz):
        """Where on the roads a point may be: (piece, back, how far along that way, cost)."""
        pt = points(p)
        out = []
        for i in self.tree.query(pt, "dwithin", REACH):
            l = self.lines[i]
            d = l.project(pt)
            off = l.distance(pt)
            a, b = l.interpolate(max(0, d - 1)), l.interpolate(min(l.length, d + 1))
            long = math.hypot(b.x - a.x, b.y - a.y) or 1
            same = ((b.x - a.x) * ux + (b.y - a.y) * uz) / long
            for back in (0,) if self.pieces[i]["one"] else (0, 1):
                cos = -same if back else same
                out.append((int(i), back, l.length - d if back else d, (off / SPREAD) ** 2 / 2 + (1 - cos) * 2.5 + (self.slow[i] - 1) * 1.5))
        out.sort(key=lambda s: s[3])
        return out[:10]

    def match(self, shape, step=STEP):
        """Runs of road for a path: lists of [piece, back, from, to]. Between two lists no road leads on."""
        pts = [shape[0]]
        for a, b in zip(shape, shape[1:]):
            n = math.ceil(math.dist(a, b) / step)
            pts += [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(1, n + 1)]
        rows, runs = [], []

        def close():
            if len(rows) > 1:
                runs.append(self.trace(rows))
            rows.clear()

        for k, p in enumerate(pts):
            a, b = pts[max(0, k - 1)], pts[min(len(pts) - 1, k + 1)]
            long = math.dist(a, b) or 1
            here = self.near(p, (b[0] - a[0]) / long, (b[1] - a[1]) / long)
            if not here:
                close()
                continue
            if not rows:
                rows.append([(s, s[3], None) for s in here])
                continue
            gap = math.dist(pts[k - 1], p)
            row = []
            for far in (CLOSE, FAR):
                for s in here:
                    best = (math.inf, None)
                    for j, (t, c, _) in enumerate(rows[-1]):
                        if c < best[0]:
                            w = c + self.step(t, s, gap, far)
                            if w < best[0]:
                                best = (w, (j, far))
                    if best[1] is not None:
                        row.append((s, best[0] + s[3], best[1]))
                if row:
                    break
            if row:
                rows.append(row)
            else:
                close()
                rows.append([(s, s[3], None) for s in here])
        close()
        return runs

    def step(self, t, s, gap, far):
        i, back, d, _ = t
        j, there, e, _ = s
        if i == j and back == there and e >= d - 3:
            return abs(max(0, e - d) - gap) / DETOUR
        p, q = self.pieces[i], self.pieces[j]
        best, came = self.reach(p["ids"][0 if back else -1], far)
        goal = q["ids"][-1 if there else 0]
        if goal not in best:
            return math.inf
        long = (self.lines[i].length - d) * self.slow[i] + best[goal] + e * self.slow[j]
        # Nobody turns a bus round in the road if there is another way.
        turn = 6 if i == j and back != there else 0
        return abs(long - gap) / DETOUR + turn

    def trace(self, rows):
        k = min(range(len(rows[-1])), key=lambda k: rows[-1][k][1])
        path = []
        for row in rows[::-1]:
            s, _, before = row[k]
            k, far = before or (0, 0)
            path.append((*s[:3], far))
        path.reverse()
        i, back, d, _ = path[0]
        out = [[i, back, d, d]]
        for j, there, e, far in path[1:]:
            i, back, _, to = out[-1]
            if i == j and back == there and e >= to - 3:
                out[-1][3] = max(to, e)
                continue
            out[-1][3] = self.lines[i].length
            _, came = self.reach(self.pieces[i]["ids"][0 if back else -1], far)
            n, mid = self.pieces[j]["ids"][-1 if there else 0], []
            while n in came and n != self.pieces[i]["ids"][0 if back else -1]:
                n, m, b = came[n]
                mid.append([m, b, 0, self.lines[m].length])
            out += mid[::-1]
            out.append([j, there, 0, e])
        return out

    def drive(self, run):
        """The kerb lane along the roads of a run, with a curve wherever it turns from one into another."""
        parts = []
        for i, back, a, b in run:
            if b - a < 0.5:
                continue
            r, l = self.pieces[i], self.lines[i]
            pts = r["pts"][::-1] if back else r["pts"]
            at, row = 0, []
            for p, q in zip(pts, pts[1:]):
                far = math.dist(p, q)
                lo, hi = max(a, at), min(b, at + far)
                if hi > lo and far:
                    for d in (lo, hi):
                        v = (p[0] + (q[0] - p[0]) * (d - at) / far, p[1] + (q[1] - p[1]) * (d - at) / far)
                        if not row or math.dist(v, row[-1]) > 0.05:
                            row.append(v)
                at += far
            if len(row) > 1:
                parts.append(LineString(beside(row, lane(r))))
        if not parts:
            return []
        out = []
        for k, l in enumerate(parts):
            cut = lambda o: min(CORNER, l.length * 0.45, o.length * 0.45)
            a = cut(parts[k - 1]) if k else 0
            b = l.length - (cut(parts[k + 1]) if k + 1 < len(parts) else 0)
            mid = [(c.x, c.y) for c in (l.interpolate(a), l.interpolate(b))]
            at, inner = 0, []
            cs = list(l.coords)
            for p, q in zip(cs, cs[1:]):
                at += math.dist(p, q)
                if a < at < b:
                    inner.append(q)
            here = [mid[0], *inner, mid[1]]
            if out:
                out += curve(out[-2:], here[:2])
            out += here
        return [p for i, p in enumerate(out) if not i or math.dist(p, out[i - 1]) > 0.05]


def curve(a, b):
    """A bend from the end of one line to the start of the next that keeps both directions."""
    p, q = a[-1], b[0]
    far = math.dist(p, q)
    if far < 0.5:
        return []
    unit = lambda u, v: ((v[0] - u[0]) / (math.dist(u, v) or 1), (v[1] - u[1]) / (math.dist(u, v) or 1))
    u, v = unit(a[0], p), unit(q, b[1])
    h = far * 0.4
    c, d = (p[0] + u[0] * h, p[1] + u[1] * h), (q[0] - v[0] * h, q[1] - v[1] * h)
    n = max(2, math.ceil(far / 1.5))
    out = []
    for k in range(1, n):
        t = k / n
        w = ((1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t**3)
        out.append(tuple(sum(f * o[i] for f, o in zip(w, (p, c, d, q))) for i in (0, 1)))
    return out
