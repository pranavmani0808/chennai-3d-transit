"""Save the fare stages of every MTC bus route to data-cache/mtc/stages.json. Slow on purpose: about 15 minutes, one page at a time."""
import html
import json
import re
import subprocess
import time
import urllib.parse

from geo import CACHE

PAGE = "https://mtcbus.tn.gov.in/Home/routewiseinfo"


def get(url):
    return subprocess.run(["curl", "-sSfL", "-m", "40", url], check=True, capture_output=True).stdout.decode("utf-8", "replace")


def main():
    folder = CACHE / "mtc"
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / "stages.json"
    out = json.loads(file.read_text()) if file.exists() else {}
    choices = get(PAGE).split('id="selroute"')[1].split("</select>")[0]
    for route in [html.unescape(v) for v in re.findall(r'<option value="([^"]+)"', choices)][1:]:
        if route in out:
            continue
        page = get(f"{PAGE}?{urllib.parse.urlencode({'selroute': route, 'submit': ''})}")
        out[route] = [html.unescape(s).strip() for s in re.findall(r"<li><span>\d+</span>([^<]*)</li>", page)]
        file.write_text(json.dumps(out, ensure_ascii=False))
        time.sleep(0.2)
    print(f"{len(out)} routes")


if __name__ == "__main__":
    main()
