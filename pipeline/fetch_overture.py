"""Download the Chennai part of Overture's buildings, water and places to data-cache/.

Only row groups whose bbox statistics overlap Chennai are read, with HTTP range
requests (pyarrow prunes them from the footer). Free, anonymous, no API key.

    python pipeline/fetch_overture.py [release]
"""
import re
import sys
import urllib.request

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as pafs
import pyarrow.parquet as pq

from geo import BBOX, CACHE

BUCKET = "overturemaps-us-west-2"
HTTP = f"https://{BUCKET}.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/"
SETS = {
    "buildings": ("theme=buildings/type=building", ["id", "geometry", "height", "num_floors", "subtype", "class", "bbox"]),
    "water": ("theme=base/type=water", ["id", "geometry", "subtype", "class", "bbox"]),
    "places": ("theme=places/type=place", ["id", "names", "basic_category", "confidence", "sources", "bbox"]),
}


def latest_release() -> str:
    xml = urllib.request.urlopen(HTTP, timeout=30).read().decode()
    return sorted(re.findall(r"<Prefix>release/(20[^/]+)/</Prefix>", xml))[-1]


def main():
    release = sys.argv[1] if len(sys.argv) > 1 else latest_release()
    CACHE.mkdir(exist_ok=True)
    s3 = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    w, s, e, n = BBOX
    box = (pc.field("bbox", "xmin") < e) & (pc.field("bbox", "xmax") > w) & (pc.field("bbox", "ymin") < n) & (pc.field("bbox", "ymax") > s)
    for name, (path, cols) in SETS.items():
        table = ds.dataset(f"{BUCKET}/release/{release}/{path}", filesystem=s3, format="parquet").to_table(columns=cols, filter=box)
        pq.write_table(table, CACHE / f"overture-{name}.parquet")
        print(f"{name}: {table.num_rows} rows from {release}", flush=True)
    (CACHE / "overture-release.txt").write_text(release)


if __name__ == "__main__":
    main()
