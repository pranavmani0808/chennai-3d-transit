import type { Engine } from "./scene.ts";
import { SimClock } from "./sim/clock.ts";
import { buildNetwork, type MetroJson } from "./sim/network.ts";
import { LineTimetable } from "./sim/timetable.ts";
import type { Quality } from "./render/env.ts";
import { setLang, tr, type Lang } from "./ui/lang.ts";
import { SimpleMap } from "./ui/map.ts";
import { keepWhole } from "./ui/page.ts";
import { Ui, type Actions, type Picked } from "./ui/ui.ts";

const BASE = `${import.meta.env.BASE_URL}data/`;
const query = new URLSearchParams(location.search);
const testing = query.has("shot");
/** Show the simple map this long after opening, if the city is not ready (ms). */
const PATIENCE = 2500;

/** What this person's device settled on last time. Private windows may refuse to keep it. */
const keep = {
  get: (k: string) => { try { return testing ? null : localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { if (!testing) localStorage.setItem(k, v); } catch { /* It is only a shortcut. */ } },
};

/** Why to start with the simple map, or nothing when the device should manage 3D. */
function tooWeak(): string {
  const { deviceMemory, connection } = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean; effectiveType?: string } };
  const gl = document.createElement("canvas").getContext("webgl2");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  if (!gl) return "This device can't show the 3D city, so here is the simple map.";
  if (deviceMemory && deviceMemory <= 1) return "Showing the simple map, which suits this phone.";
  if (connection?.saveData || /2g/.test(connection?.effectiveType ?? "")) return "Showing the simple map, to save data.";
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
  const res = await fetch(`${BASE}metro.json`);
  if (!res.ok) throw new Error(`metro.json: HTTP ${res.status}`);
  const net = buildNetwork((await res.json()) as MetroJson);
  const tables = net.lines.map((l) => new LineTimetable(l));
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
    quality: (q) => keep.set("quality", q),
    eye: () => ({ x: 0, z: 0, fx: 0, fz: 0 }),
    watching: () => map.train,
    hall: () => {},
    room: () => {},
    boards: () => {},
    lift: (px) => (map.lift = px),
    lang: (l) => keep.set("lang", l),
    view: (kind) => {
      keep.set("view", kind);
      if (kind === "simple") toSimple("");
      // Once stopped, the 3D engine can't be started again in the same page.
      else if (stopped) location.reload();
      else void load3d();
    },
  };
  // The panels talk to whichever map is showing.
  const act = { ...simple };
  const ui = new Ui(net, tables, clock, act, quality);
  const map = new SimpleMap(net, tables, (hit) => ui.tap(hit));
  setLang(firstLang());
  keepWhole(() => {});
  const why = query.get("view") === "simple" || keep.get("view") === "simple" ? " " : query.get("view") === "3d" || keep.get("view") === "3d" ? "" : tooWeak();
  const uncover = () => document.querySelector("#loading")!.classList.add("done");

  let stopped = false;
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
      stopped = true;
      last = performance.now();
      requestAnimationFrame(tick);
    }
    Object.assign(act, simple);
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
        progress: (p) => ui.progress(p),
        settled: (q) => keep.set("quality", q),
        tooSlow: (say) => {
          keep.set("view", "simple");
          toSimple(say);
        },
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

  // Lines and trains first, so everyone has something to use within a moment.
  if (query.has("debug")) document.querySelector<HTMLElement>("#debug")!.hidden = false;
  ui.simple(true, why.trim());
  requestAnimationFrame(tick);
  const at = query.get("at");
  if (why) {
    uncover();
    if (at && net.byId.has(at)) simple.flyToStation(at);
    if (testing || query.has("debug")) Object.assign(window, { __metro: { stats: { ready: true }, clock, tables, map, select: (p: Picked) => act.select(p), tap: (station: string) => ui.tap({ station }) } });
  } else {
    if (!testing) setTimeout(uncover, Math.max(0, PATIENCE - performance.now()));
    void load3d();
  }
  if (!why.trim()) void map.loadWater(BASE).catch(() => {});
  if (!at && (!testing || query.has("ask"))) ui.askWhere();
}

start().catch((e) => {
  console.error(e);
  document.querySelector("#loading")!.innerHTML = `<p>${tr("The map could not load. Check your connection, then reload.")}</p>`;
});
