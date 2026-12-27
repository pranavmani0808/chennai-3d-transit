import { ACESFilmicToneMapping, Mesh, PCFShadowMap, Scene, Vector3, WebGLRenderer, type Object3D, type PerspectiveCamera } from "three";
import { chennaiNow, SimClock } from "./sim/clock.ts";
import { buildNetwork, type MetroJson } from "./sim/network.ts";
import { LineTimetable, type TrainState } from "./sim/timetable.ts";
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
import { Trains, type TrainView } from "./render/trains.ts";
import { Vehicles } from "./render/vehicles.ts";
import { View } from "./render/view.ts";
import { Rain } from "./render/weather.ts";
import { MIRROR_LAYER, Wet } from "./render/wet.ts";
import { Labels } from "./ui/labels.ts";
import { height, keepWhole, spot, width } from "./ui/page.ts";
import { Ui, type Light, type Picked } from "./ui/ui.ts";

const BASE = `${import.meta.env.BASE_URL}data/`;
const query = new URLSearchParams(location.search);
const phone = matchMedia("(pointer: coarse)").matches || Math.min(innerWidth, innerHeight) < 600;

async function start() {
  const bar = document.querySelector<HTMLElement>("#loading i")!;
  const progress = (p: number) => bar.style.setProperty("--p", String(p));
  let quality = (query.get("q") as Quality | null) ?? (phone ? "low" : "high");
  if (!(quality in QUALITY)) quality = "high";

  const canvas = document.querySelector<HTMLCanvasElement>("#scene")!;
  // The other levels smooth edges in their own buffer; doing it twice costs time for nothing.
  const smooth = quality === "low";
  const renderer = new WebGLRenderer({ canvas, antialias: smooth, powerPreference: "high-performance" });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.88;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.info.autoReset = false;

  const get = <T>(name: string) => fetch(`${BASE}${name}`).then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(`${name}: HTTP ${r.status}`))));
  const [metro, roads, baked, entrances] = await Promise.all([get<MetroJson>("metro.json"), get<RoadJson[]>("traffic.json"), Baked.load(BASE), loadEntrances(BASE)]);
  progress(0.25);
  const net = buildNetwork(metro);
  const tables = net.lines.map((l) => new LineTimetable(l));

  const scene = new Scene();
  const env = createEnv();
  const wet = new Wet(env);
  const sky = new Sky(scene, env);
  const ground = new Ground(wet);
  const city = new City(BASE, env);
  wet.apply(city.street, false);
  const track = new Track(net);
  const stations = new Stations(net, baked, entrances);
  const signals = new Signals(net);
  const trains = new Trains(tables, baked);
  const vehicles = new Vehicles(new TrafficSim(roads), QUALITY.high.vehicles);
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
  const hall = new Hall(document.querySelector<HTMLElement>("#inside")!, renderer);
  // The live trains, tunnels and rails, lent to the hall while it is open.
  const lent = [trains.group, track.below, track.fastenings.group, signals.below];
  const clock = new SimClock();
  const labels = new Labels(net);
  let light: Light = "clock";
  let raining = false;
  let picked: Picked = null;
  let ratio = 1;
  let sharpest = 1;
  /** Frame rate when the picture was last made less sharp. Infinity: that did not help, so don't. */
  let before = 0;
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
    city.setQuality(level);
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
  const ui = new Ui(net, tables, clock, {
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
    labels: (on) => (labels.enabled = on),
    quality: setQuality,
    eye: () => ({ x: view.camera.position.x, z: view.camera.position.z, fx: env.focus.x, fz: env.focus.z }),
    lift: (px) => (view.lift = px),
    hall: (s, dir) => hall.open(s, dir, lent, clock.time, tables.find((t) => t.line === s.line)!.trains),
    room: (r) => hall.aim(r),
    boards: (lines) => hall.boards(lines),
    watching: () => (view.mode === "free" ? null : (view.train?.state ?? null)),
  }, quality);
  setQuality(quality);

  // A tap, not a drag, picks a station by its name, else the nearest train, else the nearest station.
  let down = { x: 0, y: 0, t: 0 };
  canvas.addEventListener("pointerdown", (e) => (down = { ...spot(e), t: e.timeStamp }));
  canvas.addEventListener("pointerup", (e) => {
    const { x, y } = spot(e);
    if (Math.hypot(x - down.x, y - down.y) > 7 || e.timeStamp - down.t > 500) return;
    const named = labels.under(x, y);
    if (named) return select({ station: named });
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
      for (const l of net.lines)
        for (const s of l.stations) {
          const d = away(new Vector3(s.x, Math.max(4, s.rail), s.z));
          if (d < best) [best, hit] = [d, { station: s.id }];
        }
    if (hit) select(hit);
  });
  addEventListener("resize", () => (resized = true));
  keepWhole(() => (resized = true));

  // Links such as ?t=12:00&at=alandur&light=22 open a set view; the screenshot checks use them too.
  const t = query.get("t")?.match(/^(\d{1,2}):(\d{2})$/);
  if (t) {
    clock.setTime(Number(t[1]) * 3600 + Number(t[2]) * 60);
    clock.setSpeed(1);
  }
  if (query.has("paused")) clock.setPaused(true);
  if (query.has("light")) light = Number(query.get("light"));
  if (query.has("rain")) document.querySelector<HTMLElement>("#rain")!.click();
  const at = query.get("at");
  view.resize(width() / height());
  if (at && net.byId.has(at)) flyToStation(at);
  else view.wholeCity();
  view.arrive();
  if (!at && (!query.has("shot") || query.has("ask"))) ui.askWhere();

  // Draw everything once behind the loading screen. The graphics card prepares each effect on first sight, which would stop the picture later.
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
  let shown = 0;

  const frame = (now: number) => {
    // The first frame can be stamped before loading ended.
    const real = Math.max(0, now - last) / 1000;
    last = now;
    const dt = Math.min(real, 0.1);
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
      slow = fps < (quality === "low" ? 28 : 50) && !document.hidden ? slow + 1 : 0;
      if (slow >= 5 && ratio > 0.8 && before < Infinity && !query.has("shot")) {
        // No faster than before the last step: the browser is holding the rate down (a low battery does), so stay sharp.
        const held = fps < before + 3;
        ratio = held ? sharpest : Math.max(0.8, ratio - 0.25);
        before = held ? Infinity : fps;
        resized = true;
        slow = 0;
      }
      Object.assign(stats, { fps, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, ratio });
      frames = since = 0;
    }
    if (++shown === 3) {
      progress(1);
      document.querySelector("#loading")!.classList.add("done");
    }
    stats.ready = shown > 3 && !city.loading;
  };
  const stats = { ready: false, fps: 0, calls: 0, triangles: 0, ratio };
  if (debug || query.has("shot")) Object.assign(window, { __metro: { stats, clock, view, hall, env, tables, trains, select, renderer, chennaiNow, QUALITY, setQuality, city, sky, vehicles, post } });
  renderer.setAnimationLoop(frame);
}

start().catch((e) => {
  console.error(e);
  document.querySelector("#loading")!.innerHTML = "<p>The map could not load. Check your connection and that your browser supports WebGL 2, then reload.</p>";
});
