"""How far along MTC's fare stages each bus stop is, for build_transit.py.

MTC charges by the stages passed. data-cache/mtc/stages.json holds each route's stages in order, as {route: [names]}, from
https://mtcbus.tn.gov.in/Home/routewiseinfo (updated 7 August 2026). The fare for each number of stages is in src/sim/busfare.ts.
The site does not say which stop a stage is, so names are matched, in order, and stops between two stages are placed by distance.
"""
import json
import math
import re
from difflib import SequenceMatcher
from functools import lru_cache

from geo import CACHE

WORDS = {"rs": "railway station", "r.s": "railway station", "bs": "bus stand", "b.s": "bus stand", "bt": "bus terminus", "b.t": "bus terminus", "jn": "junction", "rd": "road", "eng": "engineering", "po": "post office", "p.o": "post office", "hosp": "hospital", "stn": "station", "ps": "police station", "nr": "near"}
# Words too common to tell two stops apart.
COMMON = {"bus", "stand", "terminus", "road", "junction", "station", "railway", "stop", "of", "the", "and", "near", "nagar", "depot"}
SAME = 0.72


def words(name):
    out = []
    for w in re.findall(r"[a-z0-9][a-z0-9.']*", name.lower().replace("jn.of", "jn of").replace("rd.jn", "rd jn")):
        w = w.strip(".'")
        out += WORDS.get(w, w.replace(".", "")).split()
    return out


@lru_cache(None)
def alike(stage, stop):
    """0 to 1. A stop can have two names, joined by a slash."""
    best = 0
    for name in stop.split(" / "):
        a, b = words(stage), words(name)
        whole = SequenceMatcher(None, "".join(a), "".join(b)).ratio()
        a, b = ["".join(w for w in x if w not in COMMON) for x in (a, b)]
        best = max(best, whole, min(0.95, SequenceMatcher(None, a, b).ratio()) if len(a) > 3 and len(b) > 3 else 0)
    return best


def match(stages, names):
    """Pairs (stage, stop), both in order, that agree best."""
    n, m = len(stages), len(names)
    table = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            s = alike(stages[i], names[j])
            table[i][j] = max(table[i + 1][j], table[i][j + 1], s + table[i + 1][j + 1] if s >= SAME else 0)
    out, i, j = [], 0, 0
    while i < n and j < m:
        s = alike(stages[i], names[j])
        if s >= SAME and table[i][j] == s + table[i + 1][j + 1]:
            out.append((i, j))
            i, j = i + 1, j + 1
        elif table[i][j] == table[i + 1][j]:
            i += 1
        else:
            j += 1
    return table[0][0], out


class Stages:
    def __init__(self):
        path = CACHE / "mtc/stages.json"
        self.routes = {re.sub(r"\s", "", k).upper(): v for k, v in json.loads(path.read_text()).items() if len(v) > 1} if path.exists() else {}

    def along(self, names, stops):
        """Twice the number of stages passed at each stop (odd between two stages), or None when too few names agree.

        `names` are what the route may be called; `stops` are (name, x, z)."""
        stages = next((self.routes[n] for n in (re.sub(r"\s", "", x).upper() for x in names) if n in self.routes), None)
        if not stages:
            return None
        called = [s[0] for s in stops]
        _, found = max((match(way, called) for way in (stages, stages[::-1])), key=lambda m: m[0])
        if len(found) < 3:
            return None
        far = [0.0]
        for a, b in zip(stops, stops[1:]):
            far.append(far[-1] + math.hypot(a[1] - b[1], a[2] - b[2]))
        (i0, j0), (i1, j1) = found[0], found[-1]
        # Too little of the run lies between known stages to judge the rest.
        if far[j1] - far[j0] < 0.6 * far[-1] or i1 == i0:
            return None
        each = (far[j1] - far[j0]) / (i1 - i0)
        out = []
        for j in range(len(stops)):
            if j < j0:
                at = i0 - (far[j0] - far[j]) / each
            elif j > j1:
                at = i1 + (far[j] - far[j1]) / each
            else:
                (a, p), (b, q) = next(((x, y) for x, y in zip(found, found[1:]) if x[1] <= j <= y[1]))
                at = a if j == p else b if j == q else a + (b - a) * (far[j] - far[p]) / max(1, far[q] - far[p])
            out.append(at)
        low = math.floor(out[0])
        twice = [round(2 * (x - low)) if x == int(x) else 2 * math.floor(x - low) + 1 for x in out]
        return [max(twice[: k + 1]) for k in range(len(twice))]
