import { ACESFilmicToneMapping, Mesh, PCFShadowMap, Scene, Vector3, WebGLRenderer, type Object3D, type PerspectiveCamera } from "three";
import { chennaiNow, type SimClock } from "./sim/clock.ts";
import type { Network } from "./sim/network.ts";
import { stationsOf, type FutureShow } from "./sim/future.ts";
import type { LineTimetable, TrainState } from "./sim/timetable.ts";
import { TrafficSim, type RoadJson } from "./sim/traffic.ts";
import { Baked } from "./render/baked.ts";
import { City } from "./render/city.ts";
import { createEnv, QUALITY, type Quality } from "./render/env.ts";
import { Ground } from "./render/ground.ts";
import { Hall } from "./render/hall.ts";
import { Lamps } from "./render/lamps.ts";
import { PostFx } from "./render/postfx.ts";
import { Signals } from "./render/signals.ts";
import { Sky } from "./render/sky.ts";
import { loadEntrances, Stations } from "./render/stations.ts";
import { Track } from "./render/track.ts";
import type { FutureLines } from "./render/future.ts";
import { Trains, type TrainView } from "./render/trains.ts";
import { Vehicles } from "./render/vehicles.ts";
import { View } from "./render/view.ts";
import { Rain } from "./render/weather.ts";
import { MIRROR_LAYER, Wet } from "./render/wet.ts";
import { LocalLines } from "./render/lines.ts";
import { Labels } from "./ui/labels.ts";
import type { CityLines, Roads } from "./ui/lines.ts";
import { height, keepWhole, spot, width } from "./ui/page.ts";
import type { Actions, Light, Picked, Ui } from "./ui/ui.ts";

export interface Engine {
  actions: Omit<Actions, "view" | "lang" | "plan">;
  /** Take over from the simple map, showing what it showed. */
  run(picked: Picked, train: TrainState | null): void;
  stop(): void;
}

export interface Start {
  net: Network;
  tables: LineTimetable[];
  clock: SimClock;
  ui: Ui;
  act: Actions;
  base: string;
  query: URLSearchParams;
  quality: Quality;
  picked: () => Picked;
  /** Bus roads and local train tracks, or nothing if they would not load. */
  lines: Promise<CityLines | void>;
  roads: Promise<Roads | void>;
  /** Draw the flat map, which the trip planner uses. */
  flat: (dt: number) => void;
  progress: (p: number) => void;
  /** Called with the quality the device settled on. */
  settled: (q: Quality) => void;
  tooSlow: (say: string) => void;
}

/** From best to lightest. */
const LEVELS: Quality[] = ["high", "medium", "low", "lite"];
/** Let taps and the simple map through between heavy steps. */
const breathe = () => new Promise((r) => setTimeout(r));

/** Build the 3D city behind the simple map. */
export async function start3d({ net, tables, clock, ui, base: BASE, query, quality, lines, roads: cityRoads, flat, progress, settled, tooSlow }: Start): Promise<Engine> {
  const canvas = document.querySelector<HTMLCanvasElement>("#scene")!;
  // The other levels smooth edges in their own buffer; doing it twice costs time for nothing.
  const smooth = quality === "low" || quality === "lite";
  const renderer = new WebGLRenderer({ canvas, antialias: quality === "low", powerPreference: "high-performance" });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.88;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.info.autoReset = false;

  const get = <T>(name: string) => fetch(`${BASE}${name}`).then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(`${name}: HTTP ${r.status}`))));
  const [roads, baked, entrances] = await Promise.all([get<RoadJson[]>("traffic.json"), Baked.load(BASE), loadEntrances(BASE)]);
  progress(0.25);

  const scene = new Scene();
  const env = createEnv();
  const wet = new Wet(env);
  const sky = new Sky(scene, env);
  const ground = new Ground(wet);
  const city = new City(BASE, env);
  wet.apply(city.street, false);
  await breathe();
  const track = new Track(net);
  await breathe();
  const stations = new Stations(net, baked, entrances);
  const signals = new Signals(net);
  await breathe();
  const trains = new Trains(tables, baked);
  const vehicles = new Vehicles(new TrafficSim(roads), QUALITY.high.vehicles);
  await breathe();
  const lamps = new Lamps(net);
  const rain = new Rain(env, QUALITY.high.rain);
  scene.add(ground.group, city.group, track.group, track.below, stations.group, stations.below, signals.group, signals.below, track.fastenings.group, trains.group, vehicles.group, lamps.group, rain.group);
  for (const g of [track.group, stations.group, trains.group]) g.traverse((o) => o instanceof Mesh && o.renderOrder >= 0 && o.layers.enable(MIRROR_LAYER));
  progress(0.4);
  await Promise.all([ground.load(BASE), city.load(QUALITY[quality])]);
  progress(0.8);

  const view = new View(canvas, net.lines.flatMap((l) => l.stations));
  const post = new PostFx(renderer, scene, view.camera);
  view.onCut = () => post.cut();
  await breathe();
  const hall = new Hall(document.querySelector<HTMLElement>("#inside")!, renderer);
  // The live trains, tunnels and rails, lent to the hall while it is open.
  const lent = [trains.group, track.below, track.fastenings.group, signals.below];
  const labels = new Labels(net);
  let light: Light = "clock";
  let raining = false;
  let picked: Picked = null;
  let ratio = 1;
  let sharpest = 1;
  /** Frame rate when the picture was last made less sharp. Infinity: that did not help, so don't. */
  let before = 0;
  let stopped = false;
  let resized = true;

  const viewOf = (t: TrainState): TrainView => trains.views.find((v) => v.state === t)!;
  const sharp = () => Math.min(devicePixelRatio, QUALITY[quality].pixelRatio, Math.sqrt((QUALITY[quality].pixels * 1e6) / (width() * height())));
  const setQuality = (q: Quality) => {
    quality = q;
    const level = QUALITY[q];
    ratio = sharpest = sharp();
    before = 0;
    resized = true;
    sky.setShadows(level.shadowMap);
    hall.shadows(level.shadowMap > 0);
    sky.setClouds(level.clouds);
    post.setLens(level.lens);
    vehicles.setLimit(level.vehicles);
    rain.setCount(level.rain);
    track.detail = level.fine;
    void city.setQuality(level);
  };
  let local: LocalLines | null = null;
  let shownLines = { bus: true, rail: true };
  void lines.then((data) => {
    if (!data || stopped) return;
    local = new LocalLines(data);
    local.on = shownLines;
    scene.add(local.group);
    labels.addLocal(data.stations.filter((s) => s.major));
    view.widen(data.stations);
    void cityRoads.then((r) => r && !stopped && local!.addRoads(r));
  });
  let future: { lines: FutureLines; show: FutureShow } | null = null;
  const showFuture = async (show: FutureShow | null) => {
    labels.future(show);
    if (show && !future) {
      const { FutureLines } = await import("./render/future.ts");
      if (!future) {
        future = { lines: new FutureLines(show.data, env), show };
        scene.add(future.lines.group);
        view.widen(stationsOf(show.data));
      }
    }
    if (!future) return;
    if (show) {
      if (!future.lines.group.visible || future.show === show) view.allLines();
      future.show = show;
      future.lines.setStep(show.at);
    }
    future.lines.group.visible = !!show;
    await Promise.all([city.showFuture(!!show), ground.showFuture(BASE, !!show)]);
  };
  const select = (p: Picked) => {
    picked = p;
    if (!p) view.release();
    ui.show(p);
  };
  const flyToStation = (id: string) => {
    const s = net.byId.get(id)![0];
    view.flyTo(s.x, Math.max(0, s.rail), s.z, s.underground ? 210 : 170, 1.15, s.line.alignment.heading(s.d) - Math.PI / 2 - 0.75);
  };
  const actions: Engine["actions"] = {
    select,
    flyToStation,
    follow: (t) => view.follow(viewOf(t)),
    cab: (t) => view.cab(viewOf(t)),
    release: () => view.release(),
    flyTo: (x, z) => view.flyTo(x, 0, z, 420),
    wholeCity: () => view.wholeCity(),
    light: (l) => (light = l),
    rain: (on) => (raining = on),
    traffic: (on) => (vehicles.enabled = on),
    future: (show) => void showFuture(show).catch((e) => console.error(e)),
    labels: (on) => (labels.enabled = on),
    lines: (on) => {
      shownLines = on;
      if (local) local.on = on;
      labels.localOn = on.rail;
    },
    quality: (q) => {
      setQuality(q);
      settled(q);
    },
    eye: () => ({ x: view.camera.position.x, z: view.camera.position.z, fx: env.focus.x, fz: env.focus.z }),
    lift: (px) => (view.lift = px),
    hall: (s, dir) => hall.open(s, dir, lent, clock.time, tables.find((t) => t.line === s.line)!.trains),
    room: (r) => hall.aim(r),
    boards: (lines) => hall.boards(lines),
    watching: () => (view.mode === "free" ? null : (view.train?.state ?? null)),
  };
  setQuality(quality);

  // A tap, not a drag, picks a station by its name, else the nearest train, else the nearest station.
  let down = { x: 0, y: 0, t: 0 };
  canvas.addEventListener("pointerdown", (e) => (down = { ...spot(e), t: e.timeStamp }));
  canvas.addEventListener("pointerup", (e) => {
    const { x, y } = spot(e);
    if (Math.hypot(x - down.x, y - down.y) > 7 || e.timeStamp - down.t > 500) return;
    const named = labels.under(x, y);
    if (named) return ui.tap({ station: named });
    const p = new Vector3();
    const away = (at: Vector3) => {
      p.copy(at).project(view.camera);
      return p.z > 1 ? Infinity : Math.hypot(((p.x + 1) / 2) * width() - x, ((1 - p.y) / 2) * height() - y);
    };
    // Close up a train is long: test each coach.
    const reach = e.pointerType === "touch" ? 34 : 22;
    let best = reach;
    let hit: Picked = null;
    for (const v of trains.views) {
      if (!v.state.running) continue;
      const near = v.centre.distanceTo(view.camera.position);
      const size = Math.min(160, (12 / near) * height());
      for (const c of [v.centre, ...v.cars.map((m) => new Vector3().setFromMatrixPosition(m))]) {
        const d = away(c) - size;
        if (d < best) [best, hit] = [d, { train: v.state }];
      }
    }
    if (!hit)
      for (const l of [...net.lines, ...(future?.lines.group.visible ? future.show.data.net.lines : [])])
        for (const s of l.stations) {
          const d = away(new Vector3(s.x, Math.max(4, s.rail), s.z));
          if (d < best) [best, hit] = [d, { station: s.id }];
        }
    if (hit) ui.tap(hit);
  });
  addEventListener("resize", () => (resized = true));
  keepWhole(() => (resized = true));

  if (query.has("light")) light = Number(query.get("light"));
  if (query.has("rain")) document.querySelector<HTMLElement>("#rain")!.click();
  const at = query.get("at");
  view.resize(width() / height());
  if (at && net.byId.has(at)) flyToStation(at);
  else view.wholeCity();
  view.arrive();

  // Draw everything once behind the loading screen. The graphics card prepares each effect on first sight, which would stop the picture later.
  await breathe();
  await city.sample();
  renderer.setPixelRatio(ratio);
  renderer.setSize(width(), height(), false);
  post.resize(Math.round(width() * ratio), Math.round(height() * ratio));
  const draw = (s: Scene, c: PerspectiveCamera) => (smooth ? renderer.render(s, c) : post.plain(s, c));
  for (const x of tables) x.update(clock.time);
  view.update(0, env);
  sky.update(0, clock.time / 3600, raining, view.camera);
  sky.relight(renderer);
  const hidden: [Object3D, boolean, boolean][] = [];
  scene.traverse((o) => {
    hidden.push([o, o.visible, o.frustumCulled]);
    o.visible = true;
    o.frustumCulled = false;
  });
  if (QUALITY[quality].mirror) wet.warm(renderer, scene, view.camera);
  draw(scene, view.camera);
  if (QUALITY[quality].bloom) post.render(0, env);
  for (const [o, v, c] of hidden) [o.visible, o.frustumCulled] = [v, c];
  progress(0.9);
  const deep = net.lines[0].stations.find((s) => s.underground)!;
  await hall.warm(deep, clock.time, tables[0].trains, lent, draw);
  renderer.debug.checkShaderErrors = false;

  const debug = query.has("debug") ? document.querySelector<HTMLElement>("#debug")! : null;
  if (debug) debug.hidden = false;
  let frames = 0;
  let since = 0;
  let slow = 0;
  let last = performance.now();

  const frame = (now: number) => {
    if (stopped) return;
    // The first frame can be stamped before loading ended.
    const real = Math.max(0, now - last) / 1000;
    last = now;
    const dt = Math.min(real, 0.1);
    // The planner's flat map covers the city, so a slow device can put all its effort there.
    if (ui.planning && shown > 3) {
      clock.tick(real);
      for (const x of tables) x.update(clock.time);
      flat(dt);
      ui.update(dt);
      frames = since = 0;
      return;
    }
    const was = clock.time;
    clock.tick(real);
    const indoors = ui.inside === "hall";
    env.indoors = indoors;
    if (indoors) Object.assign(env, { underground: true, altitude: 0, range: 60 });
    else if (trains.group.parent !== scene) {
      hall.close();
      scene.add(...lent);
      post.cut();
    }
    for (const x of tables) x.update(clock.time);
    trains.update(dt, env, indoors ? hall.camera.position : view.camera.position);
    if (resized) {
      resized = false;
      // A bigger window may need fewer pixels per point. Keep any step down made for speed.
      const now = sharp();
      ratio = Math.min(now, ratio === sharpest ? now : ratio);
      sharpest = now;
      renderer.setPixelRatio(ratio);
      renderer.setSize(width(), height(), false);
      post.resize(Math.round(width() * ratio), Math.round(height() * ratio));
      view.resize(width() / height());
    }
    if (!indoors) view.update(dt, env);
    const hour = light === "clock" ? clock.time / 3600 : light;
    sky.update(dt, hour, raining, view.camera);
    sky.relight(renderer);
    ground.update(env);
    city.update(dt, view.camera.position);
    track.update(env, indoors ? hall.camera.position : view.camera.position);
    signals.update(env, tables);
    stations.update(env);
    if (future?.lines.group.visible) future.lines.update(dt, env);
    local?.update(env);
    vehicles.update(dt, clock.rate, env);
    lamps.update(env);
    rain.update(env, view.camera.position);
    // A station covers the city, so save the work.
    if (indoors) {
      const time = clock.time - was;
      hall.update(dt, time < 0 || time > 30 ? 0 : time, tables.flatMap((t) => t.trains));
      renderer.info.reset();
      if (smooth) renderer.render(hall.scene, hall.camera);
      else post.plain(hall.scene, hall.camera);
    } else if (!ui.inside) {
      renderer.info.reset();
      const level = QUALITY[quality];
      wet.update(dt, renderer, scene, view.camera, level.mirror, ground.nearWater(env.focus.x, env.focus.z) || ground.nearWater(view.camera.position.x, view.camera.position.z));
      if (view.mode === "free") post.sharp.set(0, 0, 0, 0);
      else if (view.train) post.sharp.set(view.train.centre.x, view.train.centre.y, view.train.centre.z, 52);
      if (level.bloom) post.render(real, env);
      else if (smooth) renderer.render(scene, view.camera);
      else post.plain(scene, view.camera);
      labels.update(env, view.camera, width(), height(), picked && "train" in picked ? viewOf(picked.train) : null);
    }
    ui.update(dt);

    frames++;
    since += real;
    if (since >= 0.5) {
      const fps = frames / since;
      if (debug) debug.textContent = `${fps.toFixed(0)} fps  ${quality} @${ratio.toFixed(2)}\n${renderer.info.render.calls} draws  ${(renderer.info.render.triangles / 1e6).toFixed(2)}M tris\n${renderer.info.memory.geometries} geometries  ${renderer.info.memory.textures} textures\nview ${env.range.toFixed(0)} m`;
      // Trade sharpness for speed when a device can't keep up.
      const enough = quality === "low" || quality === "lite" ? 28 : 50;
      const floor = quality === "low" || quality === "lite" ? 0.6 : 0.8;
      slow = fps < enough && !document.hidden ? slow + 1 : 0;
      if (slow >= 5 && before < Infinity && !query.has("shot")) {
        slow = 0;
        // No faster than before the last step: the browser is holding the rate down (a low battery does), so stay sharp.
        const held = before > 0 && fps > 20 && fps < before + 3;
        const lighter = LEVELS[LEVELS.indexOf(quality) + 1];
        if (held) {
          ratio = sharpest;
          before = Infinity;
          resized = true;
        } else if (ratio > floor && fps > enough / 2) {
          ratio = Math.max(floor, ratio - 0.25);
          before = fps;
          resized = true;
        } else if (lighter) {
          setQuality(lighter);
          settled(lighter);
          ui.showQuality(lighter);
        } else if (fps < 12) return tooSlow("3D was too slow on this device, so here is the simple map.");
      }
      Object.assign(stats, { fps, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, ratio });
      frames = since = 0;
    }
    if (++shown === 3) {
      progress(1);
      canvas.classList.add("ready");
      document.querySelector("#loading")!.classList.add("done");
    }
    stats.ready = shown > 3 && !city.loading;
  };
  let shown = 0;
  const stats = { ready: false, fps: 0, calls: 0, triangles: 0, ratio };
  if (debug || query.has("shot")) Object.assign(window, { __metro: { stats, clock, view, hall, env, tables, trains, select, renderer, chennaiNow, QUALITY, setQuality, city, sky, vehicles, post, tap: (station: string) => ui.tap({ station }) } });
  // Phones short of memory take the 3D away; carry on without it.
  canvas.addEventListener("webglcontextlost", () => !stopped && tooSlow("This device ran out of room for 3D, so here is the simple map."));
  return {
    actions,
    run(p, train) {
      // The person may have picked something while the city was loading.
      if (p) {
        select(p);
        if ("station" in p) flyToStation(p.station);
        if (train) view.follow(viewOf(train));
        ui.update(1);
      }
      last = performance.now();
      renderer.setAnimationLoop(frame);
    },
    stop() {
      stopped = true;
      canvas.classList.remove("ready");
      renderer.setAnimationLoop(null);
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
