"""Takes MTC's bus timetable, stops and routes out of a copy of public/data, for sharing the code: MTC's data states no licence.

python pipeline/without_buses.py <folder with the copy>/public/data
What is left comes from open sources: the metro, the suburban trains, the roads and the map.
"""
import json
import shutil
import sys
from pathlib import Path

from geo import OUT

BUS = 0


def main(data):
    if data.resolve() == OUT.resolve():
        sys.exit("This is the working copy: give the folder of another one.")
    read = lambda name: json.loads((data / name).read_text())
    write = lambda name, what: (data / name).write_text(json.dumps(what, ensure_ascii=False, separators=(",", ":")))
    transit = read("transit.json")
    index, stops, routes = {}, [], []
    for r in transit["routes"]:
        if r[0] == BUS:
            continue
        at, was, steps = 0, 0, []
        for step in r[2]:
            at += step
            if at not in index:
                index[at] = len(stops)
                stops.append(transit["stops"][at])
            steps.append(index[at] - was)
            was = index[at]
        routes.append([*r[:2], steps, *r[3:]])
    write("transit.json", {**transit, "stops": stops, "routes": routes})
    write("lines.json", {**read("lines.json"), "bus": []})
    # Those that MTC does not list were found on the open maps.
    write("stops.json", {"buses": [], "stops": [s for s in read("stops.json")["stops"] if s[3] == 2]})
    for f in (data / "near").glob("*_*.json"):
        write(f"near/{f.name}", {**read(f"near/{f.name}"), "stops": []})
    shutil.rmtree(data / "paths", ignore_errors=True)
    print(f"{len(routes)} train runs and {len(stops)} stations left in transit.json; no buses")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
