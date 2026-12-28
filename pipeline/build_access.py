"""Lifts, entrances, platform numbers and phones from CMRL's station pages -> public/data/access.json and cmrl-platforms.json.

Run it before build_metro.py, which reads the platform numbers.

Input: data-cache/access/cmrl/<slug>.html, each saved from chennaimetrorail.org/station-information/<slug>/.
Only what a page lists is kept. Anything it leaves out is shown as not confirmed.
"""
import html
import json
import re
from pathlib import Path

from geo import CACHE, OUT

READ = "2026-12-28"
# Our station ids where CMRL's page name is not the same.
SLUG = {
    "alandur": "arignar-anna-alandur-metro", "central": "puratchi-thalaivar-dr-m-g-ramachandran-central-metro",
    "cmbt": "puratchi-thalaivi-dr-j-jayalalithaa-cmbt-metro", "high-court": "highcourt", "nanganallur-road": "ota-nanganallur-road",
    "pachaiyappa-s-college": "pachaiyappas-college", "sir-theagaraya-college": "sir-thiyagaraya-college-metro",
    "washermanpet": "washermenpet-metro", "new-washermanpet": "new-washermenpet-metro", "thiruvottriyur": "thiruvotriyur-metro",
    "thiruvottiyur-theradi": "thiruvottriyur-theradi-metro", "iyyappanthangal": "iyyapanthangal-metro-station",
    # The second and third Yellow Line stations, by their order on the line.
    "poonamallee": "poonamallee-bus-stand-metro-station", "mullaithottam": "poonamallee-government-hospital",
}
# Words in a platform's "Towards ..." for each line, going up and back down the line.
WAYS = {"blue": ("Airport", "Wimco"), "green": ("Thomas|Airport", "Central"), "yellow": ("Light House", "Poonamallee Bypass")}


def clean(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def page(sid):
    folder = CACHE / "access" / "cmrl"
    for slug in (SLUG.get(sid, sid), f"{sid}-metro", f"{sid}-metro-station"):
        if (folder / f"{slug}.html").exists():
            return (folder / f"{slug}.html").read_text()
    raise SystemExit(f"no CMRL page for {sid}")


def read(sid):
    s = page(sid)
    cut = lambda a, b: s[s.index(f'id="{a}"'):s.index(b)]
    platforms = [(int(re.search(r"\d+", clean(n))[0]), clean(to)) for n, to in re.findall(r"<h5>(.*?)</h5>\s*<p>(.*?)</p>", cut("platforms", 'id="lift"'), re.S)]
    rows = [[clean(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)] for r in re.findall(r"<tr>(.*?)</tr>", s[s.index('id="lift"'):], re.S)]
    street, doors, up = False, set(), set()
    for name, floors, where in (r for r in rows if len(r) == 3 and re.match("lift", r[0], re.I)):
        if re.search("street", floors, re.I) and re.search("concourse|platform|link bridge", floors, re.I):
            street = True
            doors |= set(re.findall(r"\b[A-E]\d?\b", where))
        if re.search(r"platform|\bPF\b|\bPl-", floors, re.I):
            up |= {int(n) for n in re.findall(r"\d+", floors)} or {0}
    phone = re.search(r"Station No\s*:?\s*(?:<[^>]+>\s*)*([\d -]{10,14})", s)
    # 0 stands for "the platform", with no number given.
    return platforms, {"street": street, "doors": sorted(doors), "platforms": [0] if 0 in up else sorted(up), "phone": re.sub(r"\D", "", phone[1]) if phone else None}


def main():
    metro = json.loads((OUT / "metro.json").read_text())
    access, numbers = {}, {}
    for line in metro["lines"]:
        for st in (s for s in line["stations"] if s["stop"]):
            sid = st["id"]
            platforms, access[sid] = read(sid)
            shared = sid in ("alandur", "central")
            got = []
            for way in WAYS[line["id"]]:
                hit = [n for n, to in platforms if re.search(way, to, re.I) and not (shared and (line["id"] == "blue") == bool(re.search("Thomas", to)) and way != "Central" and way != "Wimco")]
                got.append(hit[0] if len(hit) == 1 else None)
            numbers.setdefault(line["id"], {})[sid] = got
    # Two stations with one number: one of them must be wrong, so use neither.
    every = [a["phone"] for a in access.values()]
    for a in access.values():
        if every.count(a["phone"]) > 1:
            a["phone"] = None
    # CMRL's Vadapalani page covers the Green Line only.
    access["vadapalani"]["only"] = "green"
    (OUT / "access.json").write_text(json.dumps({"read": READ, "stations": access}, separators=(",", ":")))
    (Path(__file__).parent / "cmrl-platforms.json").write_text(json.dumps(numbers, indent=1) + "\n")
    print(len(access), "stations; no lift listed to the street:", [k for k, v in access.items() if not v["street"]], "to a platform:", [k for k, v in access.items() if not v["platforms"]], "no phone:", [k for k, v in access.items() if not v["phone"]])


if __name__ == "__main__":
    main()
