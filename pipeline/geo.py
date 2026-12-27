"""The one projection: constants come from config/geo.json, which the app reads too."""
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CFG = json.loads((ROOT / "config" / "geo.json").read_text())
LAT0, LON0, KY, TILE_M = CFG["LAT0"], CFG["LON0"], CFG["KY"], CFG["TILE_M"]
KX = CFG["M_PER_DEG_LON_EQUATOR"] * math.cos(math.radians(LAT0))
CACHE = ROOT / "data-cache"
OUT = ROOT / "public" / "data"
# Lon/lat window for every download (W, S, E, N).
BBOX = (80.05, 12.90, 80.36, 13.24)


def to_xz(lon, lat):
    """Three.js world x (east) and z (south). Works on numbers and numpy arrays."""
    return (lon - LON0) * KX, -(lat - LAT0) * KY
