import type { Engine } from "./scene.ts";
import { chennaiDay, SimClock } from "./sim/clock.ts";
import { buildNetwork, type MetroJson } from "./sim/network.ts";
import { LineTimetable } from "./sim/timetable.ts";
import type { Quality } from "./render/env.ts";
import { keep } from "./ui/keep.ts";
import { setLang, tr, type Lang } from "./ui/lang.ts";
import { loadLines, loadRoads } from "./ui/lines.ts";
import { LocalPaths, SimpleMap } from "./ui/map.ts";
import { keepWhole } from "./ui/page.ts";
import { Ui, type Actions, type Picked } from "./ui/ui.ts";

const BASE = `${import.meta.env.BASE_URL}data/`;
const query = new URLSearchParams(location.search);
const testing = query.has("shot");
/** The first 3D city (?view=3d) and the flat map (?view=simple) open only by a link, or the flat one where the street map can't. */
const view = query.get("view");
const why = view ? "" : tooWeak();
const street = !why && view !== "3d" && view !== "simple";
/** The street map's code and the start of its tiles, fetched beside the metro's data and not after it. */
const streetCode = street ? import("./street/street.ts") : null;
streetCode?.catch(() => {});
if (street) void import("./street/tiles.ts").catch(() => {});
/** Show the simple map this long after opening, if the city is not ready (ms). */
const PATIENCE = 2500;

/** Why to start with the simple map, or nothing when the device should manage the street map. */
function tooWeak(): string {
  const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
  const gl = document.createElement("canvas").getContext("webgl2");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  if (!gl) return "This device can't show the 3D city, so here is the simple map.";
  if (deviceMemory && deviceMemory <= 1) return "Showing the simple map, which suits this phone.";
  return "";
}

/** The language chosen last time, else the device's own. */
const firstLang = (): Lang => ((query.get("lang") ?? keep.get("lang") ?? (testing ? "en" : navigator.language)).startsWith("ta") ? "ta" : "en");

/** The quality to begin with. It steps down by itself if the picture is slow. */
function firstQuality(): Quality {
  const asked = query.get("q") ?? keep.get("quality");
  if (asked && ["high", "medium", "low", "lite"].includes(asked)) return asked as Quality;
  if (!matchMedia("(pointer: coarse)").matches && Math.min(innerWidth, innerHeight) >= 600) return "high";
  const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
  return deviceMemory && deviceMemory <= 3 ? "lite" : "low";
}

async function start() {
  // On a weak connection a download can hang for good; a new one often gets through.
  const ask = (ms: number) => fetch(`${BASE}metro.json`, { signal: AbortSignal.timeout(ms) });
  const res = await ask(12_000).catch(() => ask(30_000));
  if (!res.ok) throw new Error(`metro.json: HTTP ${res.status}`);
  const net = buildNetwork((await res.json()) as MetroJson);
  const tables = net.lines.map((l) => new LineTimetable(l, chennaiDay() === 0 ? "sunday" : "week"));
  const clock = new SimClock();
  // Links such as ?t=12:00&at=alandur&light=22 open a set view; the screenshot checks use them too.
  const t = query.get("t")?.match(/^(\d{1,2}):(\d{2})$/);
  if (t) {
    clock.setTime(Number(t[1]) * 3600 + Number(t[2]) * 60);
    clock.setSpeed(1);
  }
  if (query.has("paused")) clock.setPaused(true);

  let picked: Picked = null;
  let names = true;
  let engine: Engine | null = null;
  const quality = firstQuality();
  const simple: Actions = {
    select: (p) => {
      picked = p;
      if (!p) map.train = null;
      ui.show(p);
    },
    follow: (t) => map.follow(t),
    cab: (t) => map.follow(t),
    release: () => (map.train = null),
    flyTo: (x, z) => map.flyTo(x, z),
    flyToStation: (id) => map.flyTo(net.byId.get(id)![0].x, net.byId.get(id)![0].z),
    wholeCity: () => map.wholeCity(),
    light: () => {},
    rain: () => {},
    traffic: () => {},
    future: (show) => map.setFuture(show),
    labels: (on) => (names = on),
    lines: (on) => map.setLines(on),
    quality: (q) => keep.set("quality", q),
    eye: () => ({ x: 0, z: 0, fx: 0, fz: 0 }),
    watching: () => map.train,
    hall: () => {},
    room: () => {},
    boards: () => {},
    lift: (px) => (map.lift = px),
    plan: (show, free) => map.setPlan(show, free),
    lang: (l) => keep.set("lang", l),
    view: (kind) => {
      // With a fresh page only one map holds the graphics card.
      const to = new URL(location.href);
      to.searchParams.set("view", kind);
      location.replace(to);
    },
  };
  // The panels talk to whichever map is showing.
  const act = { ...simple };
  const ui = new Ui(net, tables, clock, act, quality);
  const map = new SimpleMap(net, tables, (hit) => ui.tap(hit));
  setLang(firstLang());
  // The metro still works without them.
  /** The street map draws the roads first, and asks for these after them. */
  let wanted = () => {};
  const lines = new Promise<void>((done) => (street ? (wanted = done) : done())).then(() => loadLines(BASE)).catch((e) => void console.warn(e));
  void lines.then((data) => {
    if (!data) return;
    map.local = ui.local = new LocalPaths(data);
    document.querySelector<HTMLElement>("#key")!.classList.add("ready");
  });
  const getRoads = () => lines.then(() => loadRoads(BASE)).catch((e) => void console.warn(e));
  // The street map brings its own roads and water, so the flat map's would only hold it up.
  const roads = street ? null : getRoads();
  let filled = false;
  const fill = () => {
    if (filled) return;
    filled = true;
    void (roads ?? getRoads()).then((data) => data && map.local?.addRoads(data));
    void map.loadWater(BASE).catch(() => {});
  };
  keepWhole(() => {});
  const at = query.get("at");
  const uncover = () => document.querySelector("#loading")!.classList.add("done");

  let last = performance.now();
  const tick = (now: number) => {
    if (engine) return;
    const real = Math.max(0, now - last) / 1000;
    last = now;
    clock.tick(real);
    for (const x of tables) x.update(clock.time);
    if (!ui.inside) map.update(Math.min(real, 0.1), picked && "train" in picked ? picked.train : map.train, names);
    ui.update(real);
    requestAnimationFrame(tick);
  };

  const toSimple = (say: string) => {
    if (engine) {
      engine.stop();
      engine = null;
      last = performance.now();
      requestAnimationFrame(tick);
    }
    Object.assign(act, simple);
    wanted();
    fill();
    ui.settle();
    ui.simple(true, say.trim());
    uncover();
  };

  const load3d = async () => {
    ui.loading(true);
    try {
      const { start3d } = await import("./scene.ts");
      const ready = await start3d({
        net, tables, clock, ui, act, base: BASE, query, quality,
        picked: () => picked,
        lines,
        roads: roads ?? getRoads(),
        flat: (dt) => map.update(dt, null, names),
        progress: (p) => ui.progress(p),
        settled: (q) => keep.set("quality", q),
        tooSlow: toSimple,
      });
      engine = ready;
      Object.assign(act, ready.actions, { view: simple.view, lang: simple.lang });
      ui.simple(false, "");
      ui.settle();
      ready.run(picked, map.train);
    } catch (e) {
      console.error(e);
      toSimple("The 3D city could not load, so here is the simple map.");
    }
    ui.loading(false);
  };

  const loadStreet = async () => {
    ui.loading(true, "Loading the street map…");
    const slow = setTimeout(() => ui.stuck(), 12_000);
    try {
      const { startStreet } = await streetCode!;
      const ready = await startStreet({ net, tables, clock, ui, base: BASE, lite: quality === "low" || quality === "lite", testing, picked: () => picked, lines, up: () => wanted() });
      const { select } = ready.actions;
      engine = ready;
      Object.assign(act, ready.actions, { view: simple.view, lang: simple.lang, plan: (show: Parameters<Actions["plan"]>[0], free: Parameters<Actions["plan"]>[1]) => {
        ready.buses(show?.bus ?? null, free);
        ready.trip(show?.bus ? null : show, free);
      }, select: (p: Picked) => select((picked = p)) });
      ui.simple(true, "", "street");
      ui.settle();
      ready.run(picked, map.train);
      if (at && net.byId.has(at)) act.flyToStation(at);
      const offline = () => ui.offline(!navigator.onLine);
      for (const change of ["online", "offline"]) addEventListener(change, offline);
      if (!navigator.onLine) offline();
      // Once the opening is over, so that nothing slows it.
      setTimeout(() => void import("./offline.ts").then((m) => m.keepForOffline(BASE)), 6000);
    } catch (e) {
      console.error(e);
      toSimple("The street map could not load, so here is the simple map.");
    }
    clearTimeout(slow);
    uncover();
    ui.loading(false);
  };

  // Lines and trains first, so everyone has something to use within a moment.
  if (query.has("debug")) document.querySelector<HTMLElement>("#debug")!.hidden = false;
  ui.simple(true, why);
  requestAnimationFrame(tick);
  if (street) {
    if (!testing) setTimeout(uncover, Math.max(0, PATIENCE - performance.now()));
    void loadStreet();
  } else if (view !== "3d") {
    uncover();
    if (at && net.byId.has(at)) simple.flyToStation(at);
    if (testing || query.has("debug")) Object.assign(window, { __metro: { stats: { ready: true }, clock, tables, map, select: (p: Picked) => act.select(p), tap: (station: string) => ui.tap({ station }) } });
  } else {
    if (!testing) setTimeout(uncover, Math.max(0, PATIENCE - performance.now()));
    void load3d();
  }
  if (!street) fill();
  if (!at && (!testing || query.has("ask"))) ui.askWhere();
}

start().catch((e) => {
  console.error(e);
  document.querySelector("#loading")!.innerHTML = `<p>${tr("The map could not load. Check your connection, then reload.")}</p>`;
});
