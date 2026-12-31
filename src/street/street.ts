import type { Feature, FeatureCollection } from "geojson";
import { addProtocol, Map as MapLibre, setWorkerUrl, type ExpressionSpecification as Ex, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import type { Engine } from "../scene.ts";
import { BUS_TYPES, busType } from "../sim/bustype.ts";
import { chennaiDay, type SimClock } from "../sim/clock.ts";
import { Drive, readPaths } from "../sim/drive.ts";
import type { Body } from "../sim/flow.ts";
import { stationsOf, type FutureShow } from "../sim/future.ts";
import type { Place } from "../sim/door.ts";
import { toLonLat } from "../sim/geo.ts";
import { LocalTrains, type LocalJson, type LocalStop, type LocalTrain, type RailJson, type TrainLook } from "../sim/local.ts";
import type { Line, Network, Station } from "../sim/network.ts";
import { Path, type Point, type Spot } from "../sim/path.ts";
import { BUS as BY_BUS, type Journey } from "../sim/plan.ts";
import type { LineTimetable, TrainState } from "../sim/timetable.ts";
import { current, nameOf, onLang, tr } from "../ui/lang.ts";
import type { CityLines, LinesOn } from "../ui/lines.ts";
import type { BusShow, PlanShow } from "../ui/map.ts";
import type { Room } from "../ui/inside.ts";
import { arrivals, trainRow } from "../ui/arrivals.ts";
import { keep } from "../ui/keep.ts";
import { loadTransit } from "../ui/transit.ts";
import { height, spot, width } from "../ui/page.ts";
import { clockAt, minutes, morph, short, type Actions, type Picked, type Ui } from "../ui/ui.ts";
import type { Game } from "./game.ts";
import type { Models } from "./models.ts";
import type { StopHere } from "./near.ts";
import { RailPanel } from "./railpanel.ts";
import { RidePanel, type Only, type Riding } from "./ride.ts";
import { tiles } from "./tiles.ts";
import { wayOf } from "./trip.ts";
import { arrow, busSign, bothNames, disc, DUSTY, INK, LAND, MODELS_FROM, plate, SIGHTS, streetStyle } from "./style.ts";

export interface StreetStart {
  net: Network;
  tables: LineTimetable[];
  clock: SimClock;
  ui: Ui;
  base: string;
  /** Slow devices get fewer pixels and 3D parts only close by. */
  lite: boolean;
  testing: boolean;
  picked: () => Picked;
  lines: Promise<CityLines | void>;
  /** Its roads are drawn. */
  up(): void;
}

/** Tambaram, Avadi and Ennore: the home view reaches the suburbs all round. */
const HOME: [[number, number], [number, number]] = [[80.09, 12.92], [80.33, 13.22]];
const BOUNDS: [[number, number], [number, number]] = [[79.55, 12.55], [80.6, 13.62]];
/** The part of the screen that the buttons leave free. */
const room = () => (width() >= 900 ? { top: 30, bottom: 50, left: 350, right: 30 } : height() < 500 ? 10 : { top: 90, bottom: 110, left: 14, right: 14 });
const BUS = "#e0488a";
const RAIL = "#6a4bbf";

/** What the camera follows: a place, and the way it goes in degrees from north. */
type Chase = () => { x: number; z: number; way: number } | null;
const compass = (yaw: number) => 90 - (yaw * 180) / Math.PI;
/** The left lane of Kamarajar Salai going south, with the open beach beside it. */
const ROAD = new Path([[8852.6, -620.4], [8762.6, -45.4]]);
/** One bus of each kind on it, in two rows, to compare. */
const SHOWN = BUS_TYPES.map((t, i) => {
  const s = ROAD.spot(299 - (i % 4) * 22 - (i > 3 ? 7 : 0));
  const right = i > 3 ? 11 : 0;
  return { spot: { ...s, x: s.x + Math.sin(s.yaw) * right, z: s.z + Math.cos(s.yaw) * right }, look: t.id, front: i < 4 };
});
/** Where one bus stands when it is looked at by itself. */
const ALONE = ROAD.spot(264);
/** The map tiles number an OpenStreetMap way from here. */
const OSM_WAY = 2 ** 45;
/** How far the view leans over at most (degrees). */
const PITCH = 74;
/** Pictures farther apart than this (s) are too slow. */
const SLOW = 1 / 28;
/** One step down in sharpness. */
const LESS = 0.75;
/** Bus stops show from this close. */
const SIGNS_FROM = 12.5;
/** The middle of the metro, to start looking for a train from. */
const MIDDLE = "alandur";

const all = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });
const lineOf = (points: [number, number][], properties = {}): Feature => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates: points } });
const dot = (x: number, z: number, properties = {}): Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: toLonLat(x, z) } });
const metres = (l: number[]) => Array.from({ length: l.length / 2 }, (_, i) => toLonLat(l[i * 2], l[i * 2 + 1]));
const along = (l: Line, a: number, b: number) => {
  const out: [number, number][] = [];
  for (let d = a; ; d = Math.min(b, d + 40)) {
    const { x, z } = l.alignment.point(d);
    out.push(toLonLat(x, z));
    if (d >= b) return out;
  }
};
const grow = (...stops: number[]) => ["interpolate", ["linear"], ["zoom"], ...stops] as unknown as Ex;
/** The drawn lines of the railway give way to its 3D tracks. */
const near3d = grow(16, 1, 16.8, 0);

/** The city's engine, and the bus screen's map. */
export interface StreetEngine extends Engine {
  /** Show a bus route and its buses in the part of the screen its panel leaves free, or put the city back. */
  buses(show: BusShow | null, free?: Room): void;
  /** Show a trip in the part of the screen its panel leaves free, or take it away. */
  trip(show: PlanShow | null, free?: Room): void;
}

/** The street map of all Chennai, with the metro, buses and local trains on it, and the 3D trains and stations close by. */
export async function startStreet({ net, tables, clock, ui, base, lite, testing, picked, lines, up }: StreetStart): Promise<StreetEngine> {
  setWorkerUrl(new URL(workerUrl, location.href).href);
  const protocol = new Protocol();
  protocol.add(tiles);
  addProtocol("pmtiles", protocol.tile);
  const root = new URL(base, location.href).href;
  const box = document.querySelector<HTMLElement>("#street")!;
  /** Sharpness (screen pixels for each of the page's). It goes down by itself where pictures come slowly. The next visit starts one step sharper, so that one busy moment does not blur the map for good. */
  let sharp = Math.min(devicePixelRatio, lite ? 1.5 : 2, Number(keep.get("sharp")) / LESS || 9);
  keep.set("sharp", String(sharp));
  const map = new MapLibre({
    container: box, style: streetStyle(root, current()), bounds: HOME, fitBoundsOptions: { padding: room() }, maxBounds: BOUNDS, minZoom: 8, maxZoom: 22.5, maxPitch: PITCH,
    // A click that slips a little is still a click, and doesn't stop the view from following.
    clickTolerance: 8,
    attributionControl: false, pixelRatio: sharp, canvasContextAttributes: { antialias: !lite, powerPreference: "high-performance" }, fadeDuration: lite ? 0 : 200,
  });
  map.getCanvas().setAttribute("aria-label", box.dataset.label ?? "");
  const nh = plate("#f4c430", "#f4c430");
  const sh = plate("#3f9a5a", "#ffffff");
  map.once("style.load", () => {
    map.addImage("nh", nh.image, nh);
    map.addImage("arrow", arrow(), { pixelRatio: 2 });
    map.addImage("bus-stop", busSign(), { pixelRatio: 2 });
    for (const [id, colour] of SIGHTS) map.addImage(`sight-${id}`, disc(colour), { pixelRatio: 2 });
    map.addImage("sh", sh.image, sh);
  });
  /** The map with its roads comes first. What only adds to it waits, but not for long. */
  const settled = Promise.race([new Promise((done) => map.once("load", done)), new Promise((done) => setTimeout(done, 5000))]).then(up);
  const places = settled.then(() => fetch(`${base}street-places.json`)).then((r) => r.json() as Promise<[string, string, number, number, number][]>);
  await new Promise<void>((done, fail) => {
    // Our own lines can go on at once; the tiles fill in below them.
    map.once("style.load", () => done());
    // Tiles may fail one by one later; only a map that never starts is a failure.
    // A tab in the background draws nothing, so its wait begins once it is looked at.
    const limit = () => setTimeout(() => (document.hidden ? document.addEventListener("visibilitychange", limit, { once: true }) : fail(new Error("The street map took too long"))), 30_000);
    limit();
  });
  void places.then((rows) =>
    map.getSource<GeoJSONSource>("places")!.setData(all(rows.map(([name, ta, lon, lat, kind], rank) => ({ type: "Feature", properties: { name, ta, kind, rank }, geometry: { type: "Point", coordinates: [lon, lat] } })))),
  ).catch((e) => console.warn(e));

  // Everything of ours goes under the place names, buses lowest.
  const under = "road-names";
  const source = (id: string, features: Feature[]) => map.addSource(id, { type: "geojson", data: all(features) });
  const round = { "line-cap": "round", "line-join": "round" } as const;
  let on: LinesOn = { bus: true, rail: true };
  /** The way of travelling that was chosen; the other two are hidden and rest. */
  let only: Only = null;
  let named = true;
  const show = (ids: string[], yes: boolean) => ids.forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", yes ? "visible" : "none"));
  const showLines = () => {
    const has = (m: Only) => !only || only === m;
    // All the bus roads together would hide the one to take.
    show(["bus"], on.bus && has("bus") && !trip);
    show(["rail-edge", "rail", "rail-dots"], on.rail && has("rail"));
    show(["rail-names"], on.rail && has("rail") && named);
    show(["metro-edge", "metro-deep", "metro", "stations-dots"], has("metro"));
    show(["stations-names"], has("metro") && named);
    // While buses are looked at, every stop has a sign from higher up already.
    const signs = ride.mode === "bus" && !way && !trip;
    if (signs) void stopSigns();
    show(["bus-stops"], signs);
    show(["halts"], has("bus") && !way && !(signs && everyStop.length));
  };

  source("metro", net.lines.flatMap((l) => {
    // The parts below ground are dashed.
    const [a, b] = [l.stations[0].d, l.stations[l.stations.length - 1].d];
    const parts: Feature[] = [];
    for (let from = a, d = a; d <= b; d += 40) {
      const deep = l.profile.railAt(from + 1) < -2;
      const next = Math.min(b, d + 40);
      if (next === b || l.profile.railAt(next) < -2 !== deep) {
        parts.push(lineOf(along(l, from, next), { colour: l.colour, deep }));
        from = next;
      }
    }
    return parts;
  }));
  const colour = ["get", "colour"] as unknown as Ex;
  const wide = grow(9, 2.6, 12, 4.5, 15, 6, 17, 8);
  map.addLayer({ id: "metro-edge", type: "line", source: "metro", layout: round, paint: { "line-color": "#ffffff", "line-width": grow(9, 4.6, 12, 7.5, 15, 9, 17, 11) } }, "buildings");
  map.addLayer({ id: "metro-deep", type: "line", source: "metro", filter: ["get", "deep"] as unknown as Ex, layout: round, paint: { "line-color": colour, "line-width": wide, "line-opacity": 0.55 } }, "buildings");
  map.addLayer({ id: "metro", type: "line", source: "metro", filter: ["!", ["get", "deep"]] as unknown as Ex, layout: round, paint: { "line-color": colour, "line-width": wide, "line-opacity": grow(14.8, 1, 16, 0.35) } }, "buildings");

  /** Dots and names of stations; names give way to each other, the most useful first. */
  const stops = (id: string, before?: string) => {
    map.addLayer({ id: `${id}-dots`, type: "circle", source: id, minzoom: 9.5, paint: { "circle-color": "#ffffff", "circle-stroke-color": colour, "circle-stroke-width": grow(10, 1.4, 14, 3), "circle-radius": grow(10, 1.8, 14, 5) } }, before);
    map.addLayer({
      id: `${id}-names`, type: "symbol", source: id, minzoom: 9.5,
      filter: [">=", ["zoom"], ["get", "from"]] as unknown as Ex,
      layout: { "text-field": bothNames(current()), "text-font": ["Noto Sans Bold"], "text-size": grow(10, 11.5, 15, 14), "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 0.8, "text-justify": "auto", "symbol-sort-key": ["get", "from"], "text-line-height": 1.15, "text-max-width": 12 },
      paint: { "text-color": ["get", "ink"] as unknown as Ex, "text-halo-color": "#ffffff", "text-halo-width": 2 },
    });
  };
  const stop = (s: { x: number; z: number; name: string; nameTa: string | null }, more: object) => dot(s.x, s.z, { name: s.name, ta: s.nameTa ?? "", ...more });
  const busy = (s: Station) => net.byId.get(s.id)!.length > 1 || s.index === 0 || s.index === s.line.stations.length - 1;
  source("stations", [...net.byId.values()].map(([s]) => stop(s, { colour: s.line.colour, ink: INK, from: busy(s) ? 9.5 : 12.3 })));
  stops("stations");
  // The city's own name comes before any station's.
  map.moveLayer("cities");

  void lines.then((data) => {
    if (!data || stopped) return;
    source("bus", [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: data.bus.map(metres) } }]);
    source("tracks", [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: data.rail.map(metres) } }]);
    // Close by, the roads themselves show the way.
    map.addLayer({ id: "bus", type: "line", source: "bus", maxzoom: 15.5, layout: round, paint: { "line-color": BUS, "line-width": grow(9, 0.5, 12, 1, 15, 1.6), "line-opacity": grow(9, 0.3, 11, 0.42, 12.5, 0.6, 14.5, 0.5, 15.5, 0) } }, "metro-edge");
    map.addLayer({ id: "rail-edge", type: "line", source: "tracks", paint: { "line-color": RAIL, "line-width": grow(9, 2.4, 12, 4, 16, 7), "line-opacity": near3d } }, "metro-edge");
    map.addLayer({ id: "rail", type: "line", source: "tracks", paint: { "line-color": "#ffffff", "line-width": grow(9, 1, 12, 2, 16, 4), "line-dasharray": [3, 3], "line-opacity": near3d } }, "metro-edge");
    const metro = new Set([...net.byId.values()].map(([s]) => s.name));
    source("rail", data.stations.filter((s) => !metro.has(s.name)).map((s) => stop(s, { colour: RAIL, ink: "#4b3392", from: s.major ? 10.2 : 12.8 })));
    stops("rail", "stations-dots");
    showLines();
    localNames = data.stations;
  });
  const get = <T>(file: string) => fetch(base + file).then((r) => r.json() as Promise<T>);
  const railway = settled.then(() => Promise.all([get<LocalJson>("local.json"), get<RailJson>("rail.json")]).then(([json, rail]) => ({ rail, locals: (locals = new LocalTrains(json, rail)) }))).catch((e) => (console.warn(e), null));
  let locals: LocalTrains | null = null;
  let localNames: CityLines["stations"] = [];
  const nameOfStop = (s: LocalStop) => {
    const known = localNames.find((n) => Math.hypot(n.x - s.x, n.z - s.z) < 300);
    return known ? nameOf(known) : s.name;
  };

  /** Every bus stop, fetched when buses are first looked at. */
  let everyStop: { name: string; x: number; z: number; sure: number; buses: number[]; at?: number }[] = [];
  let busNames: string[] = [];
  let asking: Promise<void> | null = null;
  const stopSigns = () => (asking ??= get<{ buses: string[]; stops: [string, number, number, number, number[], number?][] }>("stops.json").then((j) => {
    if (stopped) return;
    busNames = j.buses;
    everyStop = j.stops.map(([name, x, z, sure, buses, at]) => ({ name, x, z, sure, buses, at }));
    source("bus-stops", everyStop.map((s) => dot(s.x, s.z, { name: s.name, n: -s.buses.length })));
    map.addLayer({
      id: "bus-stops", type: "symbol", source: "bus-stops", minzoom: SIGNS_FROM,
      // Where they do not all fit, those with the most buses come first.
      layout: { "icon-image": "bus-stop", "icon-size": grow(SIGNS_FROM, 0.6, 16, 1), "icon-padding": 3, "symbol-sort-key": ["get", "n"], "text-field": ["step", ["zoom"], "", 15, ["get", "name"]] as unknown as Ex, "text-font": ["Noto Sans Bold"], "text-size": 11.5, "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 1, "text-justify": "auto", "text-max-width": 9, "text-optional": true },
      paint: { "text-color": "#1b4f8c", "text-halo-color": "#ffffff", "text-halo-width": 1.8 },
    }, "buses");
    showLines();
  }).catch((e) => {
    console.warn(e);
    asking = null;
  }));

  // Names of the bus stops that stand there in 3D.
  source("halts", []);
  map.addLayer({
    id: "halts", type: "symbol", source: "halts", minzoom: 17.2,
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 11.5, "text-offset": [0, -1.8], "text-max-width": 9 },
    paint: { "text-color": "#1b4f8c", "text-halo-color": "#ffffff", "text-halo-width": 1.8 },
  });
  source("trains", []);
  map.addLayer({
    id: "trains", type: "circle", source: "trains",
    paint: { "circle-color": colour, "circle-radius": ["case", ["get", "picked"], 8.5, ["get", "local"], 3.8, 6] as unknown as Ex, "circle-stroke-color": ["case", ["get", "picked"], INK, "#ffffff"] as unknown as Ex, "circle-stroke-width": ["case", ["get", "local"], 1.4, 2] as unknown as Ex },
  }, "stations-names");
  source("buses", []);
  map.addLayer({ id: "buses", type: "circle", source: "buses", filter: ["!", ["get", "close"]] as unknown as Ex, paint: { "circle-color": BUS, "circle-radius": 7, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 } });
  map.addLayer({
    id: "bus-tags", type: "symbol", source: "buses",
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-offset": ["case", ["to-boolean", ["get", "front"]], ["literal", [0, 2.4]], ["literal", [0, -2.4]]] as unknown as Ex, "text-allow-overlap": true, "text-ignore-placement": true },
    paint: { "text-color": "#ffffff", "text-halo-color": BUS, "text-halo-width": 5 },
  });
  const at = (t: TrainState) => t.line.alignment.point(t.d);
  /** The way a train is going, in degrees from north. */
  const ahead = (t: TrainState) => {
    const [a, b] = [t.line.alignment.point(t.d - 5 * t.dir), t.line.alignment.point(t.d + 5 * t.dir)];
    return (Math.atan2(b.x - a.x, a.z - b.z) * 180) / Math.PI;
  };
  /** Below ground, where the 3D parts don't show it. */
  const deep = (t: TrainState) => t.line.profile.railAt(t.d) < -2;
  const running = () => tables.flatMap((t) => t.trains).filter((t) => t.running);

  /** New places for the dots, but only when they differ: each time the map draws all its names again. */
  const put = (id: string, data: ReturnType<typeof all>) => {
    const text = JSON.stringify(data);
    if (text === dots[id]) return;
    dots[id] = text;
    map.getSource<GeoJSONSource>(id)!.setData(data);
  };
  const dots: Record<string, string> = {};

  let models: Models | null = null;
  let halts = -1;
  let asked = false;
  /** Fetch the 3D parts on the way down to them, or `ahead` of that so that the flight is smooth. */
  const near = (ahead = false) => {
    if (asked || stopped || (!ahead && map.getZoom() < MODELS_FROM - 0.4)) return;
    asked = true;
    void import("./models.ts").then(async ({ loadModels }) => loadModels(base, net, tables, await railway, lite, only)).then(async (m) => {
      if (stopped) return;
      map.addLayer((models = m), under);
      m.show(only);
      if (m.near) m.near.traffic = traffic;
      const r = await railway;
      if (!r || stopped) return;
      // Station roofs would stand as solid blocks over the platforms and trains.
      let id = OSM_WAY;
      map.setFilter("buildings", ["all", ["==", ["geometry-type"], "Polygon"], ["!", ["in", ["id"], ["literal", r.rail.covers.map((step) => (id += step))]]]] as Ex);
    }).catch((e) => console.warn(e));
  };

  let train: TrainState | null = null;
  let stopped = false;
  const saving = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  if (!saving) setTimeout(() => near(true), 1200);
  let lift = 0;
  let last = performance.now();
  let wait = 0;
  let chase: Chase | null = null;
  /** How far round from the way it goes to look at it, or null to leave the view as it is. */
  let turn: number | null = null;
  /** The person moved the map, so it no longer flies anywhere by itself. */
  let touched = false;
  const release = () => (train = chase = turn = null);
  map.on("dragstart", () => {
    release();
    touched = true;
  });
  map.on("rotatestart", (e) => e.originalEvent && (turn = null));
  map.on("click", (e) => {
    if (game) return;
    hush();
    const { x, y } = spot(e.originalEvent);
    let best = 26;
    let hit: Parameters<Ui["tap"]>[0] = null;
    let local: LocalTrain | null = null;
    const look = (px: number, pz: number, h: typeof hit, bias = 0) => {
      const p = map.project(toLonLat(px, pz));
      const d = Math.hypot(p.x - x, p.y - y) - bias;
      if (d < best) [best, hit] = [d, h];
    };
    const has = (m: Only) => !only || only === m;
    if (has("metro")) for (const s of [...net.byId.values()].map(([s]) => s)) look(s.x, s.z, { station: s.id });
    if (future) for (const s of stationsOf(future.data)) look(s.x, s.z, { station: s.id });
    for (const [id, b] of drive.buses) look(b.spot.x, b.spot.z, { bus: id }, 6);
    /** How far the tap is from a train: from its dot, or once it is drawn in 3D from its whole length. */
    const away = (mid: { x: number; z: number }, body: { x: number; y: number; z: number }[] | null) => {
      if (!body || !models || map.getZoom() < MODELS_FROM) {
        const p = map.project(toLonLat(mid.x, mid.z));
        return Math.hypot(p.x - x, p.y - y) - 4;
      }
      let d = Infinity;
      const middle = body.map((b) => models!.screen(b.x, b.y + 2.2, b.z));
      for (let i = 1; i < body.length; i++) {
        const [a, b, top] = [middle[i - 1], middle[i], models.screen(body[i].x, body[i].y + 4.4, body[i].z)];
        if (!a || !b || !top) continue;
        const [w, h] = [b[0] - a[0], b[1] - a[1]];
        const k = Math.max(0, Math.min(1, ((x - a[0]) * w + (y - a[1]) * h) / (w * w + h * h || 1)));
        d = Math.min(d, Math.hypot(a[0] + w * k - x, a[1] + h * k - y) - 4 - Math.hypot(top[0] - b[0], top[1] - b[1]));
      }
      return d;
    };
    /** The stop whose sign was tapped. */
    const sign = () => {
      if (ride.mode !== "bus" || way || map.getZoom() < SIGNS_FROM) return null;
      let [found, near]: [(typeof everyStop)[number] | null, number] = [null, 26];
      for (const s of everyStop) {
        const p = map.project(toLonLat(s.x, s.z));
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < near) [found, near] = [s, d];
      }
      return found;
    };
    const halt = hit ? null : sign();
    if (halt && document.body.dataset.tab === "plan") return ui.tapStop(halt);
    // While a trip is planned, only stations and bus stops can be tapped.
    if (document.body.dataset.tab === "plan") return void (hit && ui.tap(hit));
    // Bus stops and railway stations tell about themselves.
    let place: (() => void) | null = null;
    const about = (px: number, pz: number, show: () => void) => {
      const p = map.project(toLonLat(px, pz));
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < best) [best, hit, place] = [d, null, show];
    };
    if (halt) return aboutHalt({ ...halt, buses: halt.buses.map((b) => busNames[b]), shelter: models?.near?.stops.find((o) => Math.hypot(o.x - halt.x, o.z - halt.z) < 3)?.shelter ?? null });
    if (has("bus") && map.getZoom() > 16.8) for (const s of models?.near?.stops ?? []) about(s.x, s.z, () => void stopSigns().then(() => {
      const known = everyStop.find((o) => Math.hypot(o.x - s.x, o.z - s.z) < 3);
      aboutHalt({ ...s, sure: known?.sure, at: known?.at });
    }));
    if (on.rail && has("rail") && map.getZoom() > 11.5 && !(bus && map.getZoom() < 14.5)) for (const s of localNames) about(s.x, s.z, () => aboutStation(s));
    if (bus) return hit ? void ui.tap(hit) : void (place as (() => void) | null)?.();
    if (on.rail && has("rail") && map.getZoom() > 11.5)
      for (const t of locals?.running ?? []) {
        const d = away(t.spot, [-1, -0.5, 0, 0.5, 1].map((k) => t.path.spot(t.d + (k * t.coaches * 22) / 2, true)));
        if (d < best) [best, hit, place, local] = [d, null, null, t];
      }
    if (has("metro") && map.getZoom() > 11.5) for (const t of running()) {
        const rail = t.line.profile.railAt;
        const d = away(at(t), deep(t) ? null : [-1, 0, 1].map((k) => ({ ...t.line.alignment.point(t.d + k * 44), y: rail(t.d + k * 44) })));
        if (d < best) [best, hit, place, local] = [d, { train: t }, null, null];
      }
    if (!hit && local) return rideLocal(local);
    if (hit && "train" in hit) return rideMetro(hit.train);
    if (!hit && place) return (place as () => void)();
    // A name can be tapped too.
    const name = hit || !has("metro") ? undefined : map.queryRenderedFeatures([x, y], { layers: ["stations-names"] })[0]?.properties.name;
    if (name) hit = { station: [...net.byId].find(([, [s]]) => s.name === name)![0] };
    if (hit) ui.tap(hit);
  });

  const card = document.querySelector<HTMLElement>("#about")!;
  /** What the top says while the card of a bus stop or railway station is open. */
  let halted = "";
  const list = document.querySelector<HTMLElement>("#about-buses")!;
  /** Stops keeping the list of buses up to date. */
  let quiet: (() => void) | null = null;
  const hush = () => {
    card.hidden = true;
    quiet?.();
    quiet = null;
    halted = "";
    youAt();
  };
  const pull = document.querySelector<HTMLElement>("#about-pull")!;
  const tall = (yes: boolean) => {
    card.classList.toggle("tall", yes);
    pull.setAttribute("aria-expanded", String(yes));
  };
  pull.onclick = () => tall(!card.classList.contains("tall"));
  document.querySelector<HTMLElement>("#about-close")!.onclick = hush;
  /** Tell about the place that was tapped, below the map. */
  const say = (rows: [tag: string, text: string][]) => {
    document.querySelector("#about-say")!.replaceChildren(...rows.map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: text })));
    acts.hidden = list.hidden = pull.hidden = true;
    card.classList.remove("halt", "tall");
    card.hidden = false;
  };
  const acts = document.querySelector<HTMLElement>("#about-acts")!;
  /** Move the card to the side, with room for what is on its way there. */
  const halt = (where: string) => {
    halted = where;
    card.classList.add("halt");
    tall(false);
    card.scrollTop = 0;
    youAt();
  };
  const aboutHalt = (s: Omit<StopHere, "shelter" | "yaw"> & { shelter: number | null; sure?: number; at?: number }) => {
    hush();
    const shelter = s.shelter === null ? "" : tr(["Shelter not on the map; a usual one is drawn", "No shelter", "Has a shelter"][s.shelter]);
    const more = s.buses.length - 24;
    const sure = s.sure === undefined ? "" : tr(["Place from MTC's list, not yet checked with a second source.", "Place checked with a second source.", "Only on OpenStreetMap. Its buses are not known."][s.sure]);
    const rows: [string, string][] = [["b", s.name], ["p", tr("MTC bus stop")], ["p", s.at !== undefined ? "" : s.buses.length ? tr("Buses: {list}", { list: s.buses.slice(0, 24).join(", ") + (more > 0 ? ` +${more}` : "") }) : ""], ["small", shelter], ["small", sure]];
    say(rows.filter(([, text]) => text));
    acts.hidden = false;
    // Some have it in their name already.
    halt(tr(/\bbus (stop|stand|depot|terminus|station)/i.test(s.name) ? "You are at {s}" : "You are at {s} bus stop", { s: s.name }));
    if (s.at !== undefined) {
      list.hidden = pull.hidden = false;
      const { at } = s;
      let shut = false;
      quiet = () => (shut = true);
      morph(list, `<p>${tr("Loading…")}</p>`);
      loadTransit(base, net, tables).then(({ transit }) => {
        if (shut) return;
        quiet = arrivals(list, transit, {
          stop: at, title: tr("Buses coming"), now: () => clock.time, day: chennaiDay, live: () => clock.live,
          track: (name, id) => {
            hush();
            void ui.trackBus(name, id);
          },
        });
      }).catch((e) => {
        console.warn(e);
        if (!shut) morph(list, `<p>${tr("The bus times could not load. Check your connection, then tap the stop again.")}</p>`);
      });
    }
    acts.querySelectorAll<HTMLElement>("[data-end]").forEach((b) => (b.onclick = () => {
      hush();
      void ui.openPlan(b.dataset.end as "from" | "to", s);
    }));
  };
  const aboutStation = async (s: CityLines["stations"][number]) => {
    const r = await railway;
    if (!r || stopped) return;
    const i = r.locals.stops.reduce((a, b, k) => (Math.hypot(b.x - s.x, b.z - s.z) < Math.hypot(r.locals.stops[a].x - s.x, r.locals.stops[a].z - s.z) ? k : a), 0);
    if (rail) rail.at = i;
    const real = r.rail.platforms.filter((p) => p[0] === i && p[1]).length;
    hush();
    say([
      ["b", nameOf(s)],
      ["p", tr("Local train station")],
      ["small", real ? tr("Platforms are drawn from the map.") : tr("Its platforms are not on the map; usual ones are drawn.")],
    ]);
    const name = nameOf(s);
    halt(/\bstation\b/i.test(name) ? tr("You are at {s}", { s: name }) : tr("You are at {s} Station", { s: name }));
    const fill = () => {
      const next = r.locals.leaving(i, clock.time, chennaiDay(), 20);
      morph(list, `<h3>${tr("Trains coming")}</h3>${next.length ? `<ol>${next.map((n) => trainRow(nameOfStop(n.from), nameOfStop(n.to), n.wait, clock.time)).join("")}</ol>` : `<p>${tr("No local trains in the next 3 hours.")}</p>`}<p class="note">${tr("Timetable estimate, not live tracking.")}</p>`);
    };
    fill();
    const again = setInterval(fill, 10_000);
    quiet = () => clearInterval(again);
    list.hidden = pull.hidden = false;
  };

  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** Show the made-up cars? */
  let traffic = !calm;
  /** The move under way, to start again if a panel opens meanwhile. */
  let going: (() => void) | null = null;
  /** The part of the screen left free by the bus panel. */
  let free: Room | null = null;
  const NONE = { top: 0, left: 0, right: 0, bottom: 0 };
  const padding = () => {
    // The bus stands low on the screen, with the road ahead above it.
    if (game) return { ...NONE, top: Math.round(height() * 0.36), bottom: 90 };
    if (bus && free) return { left: free.x, top: Math.max(free.y, ...["#modes", "#ask"].map((id) => document.querySelector(id)!.getBoundingClientRect()).filter((r) => r.left < free!.x + free!.w && r.right > free!.x).map((r) => r.bottom)), right: Math.max(0, width() - free.x - free.w), bottom: Math.max(0, height() - free.y - free.h) };
    return { ...NONE, bottom: Math.min(Math.max(2 * lift, width() < 900 && ride.mode === "metro" ? 190 : width() < 900 && ride.mode === "rail" ? 230 : 0), height() * 0.6) };
  };
  const go = (center: [number, number], zoom: number, pitch: number, bearing = map.getBearing()) => {
    going = () => map.easeTo({ center, zoom, pitch, bearing, padding: padding(), duration: calm ? 0 : 1100 });
    going();
  };
  /** Swoop from wherever the view is down to something, and then keep it in view. */
  const dive = (to: Chase, zoom: number, pitch: number, round: number | null) => {
    const s = to();
    if (!s) return;
    going = () => {
      const at = to() ?? s;
      map.flyTo({ center: toLonLat(at.x, at.z), zoom, pitch, bearing: round === null ? map.getBearing() : at.way + round, padding: padding(), duration: calm ? 0 : 2600, curve: 1.35, essential: true });
    };
    going();
    [chase, turn] = [to, calm ? null : round];
  };
  /** Fit a box into the screen less some padding, looking straight down. */
  const above = (bounds: [[number, number], [number, number]], room: Parameters<typeof map.fitBounds>[1] & object, duration: number) => {
    going = null;
    // Padding left by a panel would count twice.
    const was = map.getPadding();
    map.setPadding(NONE);
    const to = map.cameraForBounds(bounds, { ...room, bearing: 0, pitch: 0 });
    map.setPadding(was);
    if (to) map.easeTo({ ...to, pitch: 0, bearing: 0, padding: NONE, duration: calm ? 0 : duration });
  };
  map.on("moveend", () => (going = null));
  const wholeCity = () => {
    release();
    above(HOME, { padding: room() }, 1600);
  };
  const flyTo = (x: number, z: number) => {
    release();
    go(toLonLat(x, z), Math.max(15.2, map.getZoom()), 45);
  };
  const metro = (t: TrainState): Chase => () => (t.running ? { ...at(t), way: ahead(t) } : null);
  const follow = (t: TrainState, zoom: number, pitch: number, bearing?: number) => {
    [train, chase, turn] = [t, metro(t), bearing === undefined || calm ? null : 0];
    go(toLonLat(at(t).x, at(t).z), zoom, pitch, bearing);
  };

  // Flying down into one way of travelling.
  let riding: { metro: TrainState } | { local: string } | null = null;
  const localNow = () => (riding && "local" in riding ? locals?.running.find((t) => t.id === (riding as { local: string }).local) : undefined);
  const rideMetro = (t: TrainState) => {
    if (ui.shown) ui.show(null);
    ride.set("metro");
    riding = { metro: t };
    dive(metro(t), 17.9, 62, 32);
    train = t;
  };
  const rideLocal = (t: LocalTrain) => {
    if (ui.shown) ui.show(null);
    ride.set("rail");
    riding = { local: t.id };
    const { id } = t;
    dive(() => {
      const now = locals?.running.find((x) => x.id === id);
      return now ? { x: now.spot.x, z: now.spot.z, way: compass(now.spot.yaw) } : null;
    }, width() < 900 ? 18.5 : 19, 64, 32);
  };
  const { x: mx, z: mz } = net.byId.get(MIDDLE)![0];
  const byDistance = <T>(list: T[], spot: (t: T) => { x: number; z: number }) => list.sort((a, b) => Math.hypot(spot(a).x - mx, spot(a).z - mz) - Math.hypot(spot(b).x - mx, spot(b).z - mz));
  /** Trains to look at: the ones in the open and on the move, from the middle of the city outwards. */
  const nextRide = () => {
    if (ride.mode === "metro") {
      const list = byDistance(running().filter((t) => !deep(t) && t.phase === "moving"), at);
      const seen = riding && "metro" in riding ? riding.metro : null;
      const t = list.find((x) => x !== seen && x.line !== seen?.line) ?? list.find((x) => x !== seen);
      if (t) return rideMetro(t);
      riding = null;
      if (!seen) dive(() => ({ x: mx, z: mz, way: 0 }), 16.4, 60, 25);
    } else {
      const list = byDistance((locals?.running ?? []).filter((t) => t.nextIn > 15), (t) => t.spot);
      const i = list.findIndex((t) => t.id === (riding && "local" in riding ? riding.local : ""));
      if (list.length) return rideLocal(list[(i + 1) % list.length]);
      riding = null;
      const s = localNames.find((n) => n.major) ?? { x: mx, z: mz };
      dive(() => ({ x: s.x, z: s.z, way: 0 }), 15.8, 58, 25);
    }
  };
  const ride = new RidePanel((m) => {
    if (m === "bus") return document.querySelector<HTMLElement>("#bus-open")!.click();
    if (bus) document.querySelector<HTMLElement>("#bus-close")!.click();
    // A list of the old mode's trains goes with it.
    const { tab } = document.body.dataset;
    if (tab === "rail" || tab === "track" || tab === "next") document.querySelector<HTMLElement>(`#${tab}-close`)!.click();
    ui.show(null);
    hush();
    riding = null;
    ride.set(m);
    // Those that rested are where they were when they stopped.
    locals?.update(clock.time, chennaiDay());
    for (const x of tables) x.update(clock.time);
    if (m === "city") wholeCity();
    else nextRide();
  }, () => nextRide(), () => {
    const t = localNow();
    if (t) rideLocal(t);
    else if (riding && "metro" in riding) rideMetro(riding.metro);
  }, () => {
    if (riding && "metro" in riding) return ui.show({ train: riding.metro });
    const t = localNow();
    if (t) localStops(t.id);
  }, (l) => (look = l));
  let rail: RailPanel | null = null;
  void railway.then((r) => {
    if (!r) return;
    const middle = () => r.locals.stops.reduce((a, s, i, all) => (Math.hypot(s.x - mx, s.z - mz) < Math.hypot(all[a].x - mx, all[a].z - mz) ? i : a), 0);
    rail = new RailPanel(r.locals, { now: () => clock.time, day: chennaiDay, name: nameOfStop, start: middle, follow: rideLocal });
  });
  /** Every stop of a local train at the side, while the view stays with it. */
  const localStops = (id: string) => {
    hush();
    const fill = () => {
      const t = locals?.running.find((x) => x.id === id);
      if (!t) return hush();
      morph(list, `<ol class="stops" style="--c:#9a7cf0">${t.stops.map((s, i) => {
        const here = i === t.next && !t.nextIn;
        const left = i === t.next ? t.nextIn : t.at[i] - t.since;
        return `<li class="${here ? "here" : i < t.next ? "past" : i === t.next ? "soon" : ""}"><span>${text(nameOfStop(s))}</span><i>${here ? tr("Here now") : i < t.next ? tr("Passed") : minutes(left)}</i><b>${clockAt(clock.time + 86400 + left)}</b></li>`;
      }).join("")}</ol><p class="note">${tr("Timetable estimate, not live tracking.")}</p>`);
    };
    const t = localNow()!;
    say([["b", tr("{a} to {b}", { a: nameOfStop(t.stops[0]), b: nameOfStop(t.stops[t.stops.length - 1]) })], ["p", tr("All stops and times")]]);
    halt("");
    list.hidden = pull.hidden = false;
    fill();
    // Where it is now, below the ones it has passed.
    const now = list.querySelector<HTMLElement>(".here, .soon");
    if (now) card.scrollTop += now.getBoundingClientRect().top - card.getBoundingClientRect().top - 110;
    const again = setInterval(fill, 5000);
    quiet = () => clearInterval(again);
  };
  ui.locals = () => (ride.mode === "rail" ? (locals?.running.length ?? 0) : null);
  /** The kind of train that the one being followed is shown as, if the person chose one. */
  let look: TrainLook | null = null;
  const says = (): Riding | string => {
    if (ride.mode === "metro") {
      const t = riding && "metro" in riding && riding.metro.running ? riding.metro : null;
      if (!t) return tr(!running().length ? "No metro trains are running now." : riding ? "This train has finished its trip." : "Tap a train to follow it.");
      const brief = (s: typeof t.next) => short(nameOf(s));
      const when = (s: number) => clockAt(clock.time + 86400 + s);
      const stops: Riding["stops"] = [[tr("From"), brief(t.from), when(-t.since)]];
      if (t.next !== t.to) stops.push([tr("Next stop"), brief(t.next), `${when(t.nextIn)}, ${minutes(t.nextIn)}`]);
      stops.push([tr("Last stop"), brief(t.to), t.next === t.to && t.nextIn ? `${when(t.endIn)}, ${minutes(t.endIn)}` : when(t.endIn)]);
      return { colour: t.line.colour, title: tr(t.line.name), say: t.phase === "stopped" ? tr("At {s}", { s: nameOf(t.last) }) : t.phase === "turning" ? tr("Turning round for its next trip") : "", stops, lost: !chase, count: tr("{n} metro trains running", { n: running().length }) };
    }
    const t = localNow();
    if (!t) return tr(locals?.running.length ? "This train has finished its trip." : "No local trains are running now.");
    const name = (i: number) => nameOfStop(t.stops[i]);
    const end = t.stops.length - 1;
    const when = (s: number) => clockAt(clock.time + 86400 + s);
    const due = (i: number) => (i === t.next ? t.nextIn : t.at[i] - t.since);
    const stops: Riding["stops"] = [[tr("From"), name(0), when(-t.since)]];
    if (t.nextIn && t.next < end) stops.push([tr("Next stop"), name(t.next), `${when(due(t.next))}, ${minutes(due(t.next))}`]);
    stops.push([tr("Last stop"), name(end), `${when(due(end))}${t.next === end && t.nextIn ? `, ${minutes(due(end))}` : ""}`]);
    return { colour: RAIL, title: tr("Local train to {s}", { s: name(end) }), say: t.nextIn ? "" : tr("At {s}", { s: name(t.next) }), stops, coaches: t.coaches, look: look ?? t.look, lost: !chase };
  };

  // MTC buses: the route along its roads, and its buses.
  const drive = new Drive();
  let bodies = new Map<string, Body>();
  const known = new Map<string, Promise<Map<string, Path>>>();
  const pathsOf = (name: string) => {
    let p = known.get(name);
    if (!p) known.set(name, (p = fetch(`${base}ways/${name.replace(/[^A-Za-z0-9]/g, "_")}.json`).then((r) => r.json()).then(readPaths).catch((e) => (known.delete(name), console.warn(e), new Map()))));
    return p;
  };
  let bus: BusShow | null = null;
  const routeLayers = () => {
    if (map.getSource("route")) return;
    source("route", []);
    source("route-stops", []);
    map.addLayer({ id: "route-edge", type: "line", source: "route", layout: round, paint: { "line-color": "#ffffff", "line-width": grow(9, 5, 14, 8, 17, 14) } }, "metro-edge");
    map.addLayer({ id: "route", type: "line", source: "route", layout: round, paint: { "line-color": BUS, "line-width": grow(9, 3, 14, 5, 17, 9), "line-opacity": grow(15, 1, 17, 0.6) } }, "metro-edge");
    stops("route-stops", "stations-dots");
  };
  /** Which route is drawn, and whether the view has gone down to one of its buses yet. */
  const shown = () => (bus?.kind ? [{ spot: ALONE, look: bus.kind }] : SHOWN);
  let drawn = { key: "", low: false };
  let down = 0;
  let way: Point[] | null = null;
  const busAt = (id: string): Chase => () => {
    const b = drive.buses.get(id);
    return b ? { x: b.spot.x, z: b.spot.z, way: compass(b.spot.yaw) } : null;
  };
  /** Down to the road: at the bus halfway along, or where the route begins. */
  const toRoad = () => {
    if (!bus || touched || bus.picked) return;
    // One whose kind is known, if there is one.
    const sure = bus.live.filter((l) => busType(l));
    const b = (sure.length ? sure : bus.live)[Math.floor((sure.length || bus.live.length) / 2)];
    if (b) {
      drawn.low = true;
      return dive(busAt(b.id), 17.7, 60, 35);
    }
    const [s, n] = bus.stops;
    if (s) dive(() => ({ x: s.x, z: s.z, way: n ? compass(Math.atan2(s.z - n.z, n.x - s.x)) : 0 }), 16.6, 58, 15);
  };
  const noRoute = () => {
    way = null;
    showLines();
  };
  const buses = (b: BusShow | null, room?: Room) => {
    if (game) return;
    if (!b) {
      if (!bus) return;
      clearTimeout(down);
      bus = free = null;
      drawn = { key: "", low: false };
      drive.hear([], new Map(), 0);
      noRoute();
      for (const id of ["route", "route-stops"]) map.getSource<GeoJSONSource>(id)?.setData(all([]));
      // Filters and the planner only cover the buses, which come back after them.
      if (document.body.dataset.tab !== "none") return;
      ride.set("city");
      return wholeCity();
    }
    const opened = !bus;
    const was = bus;
    bus = b;
    // Its place on the screen is known only once it has been laid out.
    const placed = !!room && !free;
    if (room) free = room;
    routeLayers();
    if (opened) {
      riding = null;
      ride.set("bus");
    }
    if (!b.name) {
      if (opened || was?.name) {
        drawn = { key: "", low: false };
        noRoute();
      for (const id of ["route", "route-stops"]) map.getSource<GeoJSONSource>(id)!.setData(all([]));
        drive.hear([], new Map(), 0);
        touched = false;
      }
      // All five from their door side, or the one asked about.
      if (opened || placed || was?.name || b.kind !== was?.kind) {
        const [from, way] = [performance.now(), compass(ALONE.yaw)];
        // By itself a bus is walked round slowly.
        dive(() => ({ x: ALONE.x, z: ALONE.z, way: b.kind ? way + Math.max(0, (performance.now() - from) / 1000 - 4) * 9 : way }), b.kind ? (width() < 900 ? 21 : 22) : width() < 900 ? 18.2 : 19.5, b.kind ? 74 : 62, b.kind ? 145 : 118);
      }
      return;
    }
    void pathsOf(b.name).then((paths) => {
      if (bus !== b || stopped) return;
      drive.hear(b.live, paths, b.read);
      drive.step(0, Date.now());
      const key = `${b.name}/${b.work}/${b.stops.length}`;
      if (key !== drawn.key) {
        drawn = { key, low: false };
        const path = paths.get(b.work)?.points ?? b.stops.map((s): [number, number] => [s.x, s.z]);
        way = path;
        // The route names its own stops.
        showLines();
        map.getSource<GeoJSONSource>("route")!.setData(all([lineOf(path.map(([x, z]) => toLonLat(x, z)))]));
        map.getSource<GeoJSONSource>("route-stops")!.setData(all(b.stops.map((s, i) => stop(s, { colour: BUS, ink: "#a02860", from: i && i < b.stops.length - 1 ? 14.2 : 9.5 }))));
        if (!b.picked) {
          // The whole route from above first, then down to the road.
          touched = false;
          release();
          const [xs, zs] = [path.map((p) => p[0]), path.map((p) => p[1])];
          const p = padding();
          above([toLonLat(Math.min(...xs), Math.max(...zs)), toLonLat(Math.max(...xs), Math.min(...zs))], { padding: { top: p.top + 30, left: p.left + 30, right: p.right + 30, bottom: p.bottom + 30 } }, 1300);
          clearTimeout(down);
          down = window.setTimeout(toRoad, calm ? 0 : 2400);
        }
      } else if (!drawn.low && b.live.length && !map.isMoving()) toRoad();
      if (b.picked && b.picked !== was?.picked) {
        clearTimeout(down);
        touched = false;
        drawn.low = true;
        dive(busAt(b.picked), 18.6, 62, 40);
      }
    });
  };

  // The driving game: a mode of its own, whose code comes only when it is asked for.
  let game: Game | null = null;
  const hands = () => [map.dragPan, map.dragRotate, map.scrollZoom, map.touchZoomRotate, map.touchPitch, map.doubleClickZoom, map.boxZoom, map.keyboard];
  /** From the road the city has its own colours and houses, and no names of its own on the map. */
  const dressed = (yes: boolean) => {
    show(["buildings", "houses", "one-way", "road-names", "road-numbers", "sights", "footways", "route-edge", "route"], !yes);
    if (!yes) show(["sights"], named);
    for (const id of ["ground", "land"]) map.setPaintProperty(id, id === "ground" ? "background-color" : "fill-color", yes ? "#cfc6b2" : LAND);
    for (const [id, dust, was] of DUSTY) map.setPaintProperty(id, "fill-color", yes ? dust : was);
    map.setMaxPitch(yes ? 80 : PITCH);
  };
  const driven = (): Body | null => {
    if (!game) return null;
    const { x, z, yaw } = game.spot;
    return { x, z, y: models?.near?.height(x, z, yaw) ?? 0, yaw, v: game.v, length: 11.3, wide: 2.5 };
  };
  const play: NonNullable<Actions["play"]> = async ({ name, work, stops: list }, look, done) => {
    const [{ Game, haltsOn }, paths] = await Promise.all([import("./game.ts"), pathsOf(name)]);
    const path = paths.get(work);
    // Without its road (the file did not come) it would drive through houses.
    const halts = path ? haltsOn(list, path) : [];
    if (!path || game || stopped || halts.length < 2) return;
    clearTimeout(down);
    hush();
    release();
    near(true);
    drive.hear([], new Map(), 0);
    routeLayers();
    way = path.points;
    showLines();
    map.getSource<GeoJSONSource>("route")!.setData(all([lineOf(path.points.map(([x, z]) => toLonLat(x, z)))]));
    map.getSource<GeoJSONSource>("route-stops")!.setData(all(list.map((s) => stop(s, { colour: BUS, ink: "#a02860", from: 9.5 }))));
    game = new Game(name, look, path, halts, () => {
      game?.stop();
      game = bus = null;
      models?.drive(null);
      dressed(false);
      release();
      noRoute();
      for (const id of ["route", "route-stops"]) map.getSource<GeoJSONSource>(id)!.setData(all([]));
      drawn = { key: "", low: false };
      for (const by of hands()) by.enable();
      done();
    });
    for (const by of hands()) by.disable();
    dressed(true);
    dive(() => (game ? { x: game.spot.x, z: game.spot.z, way: compass(game.spot.yaw) } : null), width() < 900 ? 20.7 : 20.4, 78, 0);
    // The view has to turn with the bus, whatever else is kept still.
    turn = 0;
  };

  // A planned trip.
  let trip: Journey | null = null;
  const tripShow = (s: PlanShow | null, free?: Room) => {
    const { journey, from, to } = s ?? {};
    // Set only while a trip is shown.
    const was = !map.getMaxBounds();
    trip = journey ?? null;
    show(["trip-edge", "trip", "trip-walk", "trip-dots", "trip-names", "trip-tags"], false);
    // A route near the edge of the map must still fit above a phone's panel.
    if (from && to) map.setMaxBounds(null);
    else if (was) map.setMaxBounds(BOUNDS);
    if (from && to) {
      hush();
      release();
      const at = [from, to, ...(journey?.legs.flatMap((l) => l.stops) ?? [])];
      const [xs, zs] = [at.map((p) => p.x), at.map((p) => p.z)];
      const { x, y, w, h } = free ?? { x: 0, y: 0, w: width(), h: height() };
      const spare = Math.min(44, w / 6, h / 5);
      // From above, and not so close that the 3D parts would stand on the route.
      above([toLonLat(Math.min(...xs), Math.max(...zs)), toLonLat(Math.max(...xs), Math.min(...zs))], { maxZoom: MODELS_FROM - 0.2, padding: { left: x + spare, top: y + spare, right: Math.max(0, width() - x - w) + spare, bottom: Math.max(0, height() - y - h) + spare } }, 1300);
      void drawTrip(from, to, trip);
    } else showLines();
    // Back to the train that was being followed.
    if (!s && was && riding) {
      if ("metro" in riding) rideMetro(riding.metro);
      else {
        const t = localNow();
        if (t) rideLocal(t);
      }
    }
  };
  const drawTrip = async (from: Place, to: Place, j: Journey | null) => {
    const legs = j?.legs ?? [];
    const ways = await Promise.all(legs.map(async (l) => (l.from.station && l.to.station ? null : wayOf(l, pathsOf, railway.then((r) => r?.locals ?? null)))));
    if (stopped || trip !== j || document.body.dataset.tab !== "plan") return;
    const colours = legs.map((l) => l.from.station?.line.colour ?? (l.kind === BY_BUS ? BUS : RAIL));
    const rides = legs.map((l, i) => {
      const [a, b] = [l.from.station, l.to.station];
      if (!a || !b) return lineOf(ways[i]!.map(([x, z]) => toLonLat(x, z)), { colour: colours[i] });
      return lineOf(along(a.line, Math.min(a.d, b.d), Math.max(a.d, b.d)), { colour: colours[i] });
    });
    const ends = [from, ...legs.flatMap((l) => [l.from, l.to]), to];
    const walks = Array.from({ length: ends.length / 2 }, (_, i) => lineOf([ends[i * 2], ends[i * 2 + 1]].map((p) => toLonLat(p.x, p.z))));
    const marks = [
      ...legs.flatMap((l, i) => [l.from, l.to].map((s) => dot(s.x, s.z, { kind: "stop", name: nameOf(s), colour: colours[i] }))),
      dot(from.x, from.z, { kind: "end", name: nameOf(from), colour: "#1f9d57" }), dot(to.x, to.z, { kind: "end", name: nameOf(to), colour: "#d13b2f" }),
    ];
    // A bus's number stands halfway along its road.
    const tags = legs.flatMap((l, i) => {
      if (l.kind !== BY_BUS) return [];
      const road = new Path(ways[i]!);
      const { x, z } = road.spot(road.length / 2);
      return [dot(x, z, { name: l.name, colour: BUS })];
    });
    if (!map.getSource("trip")) {
      for (const id of ["trip", "trip-walk", "trip-marks", "trip-tags"]) source(id, []);
      const is = (kind: string) => ["==", ["get", "kind"], kind] as unknown as Ex;
      map.addLayer({ id: "trip-edge", type: "line", source: "trip", layout: round, paint: { "line-color": "#ffffff", "line-width": grow(9, 8, 14, 13) } });
      map.addLayer({ id: "trip-walk", type: "line", source: "trip-walk", layout: { "line-cap": "round" }, paint: { "line-color": INK, "line-width": 4, "line-dasharray": [0.1, 1.8] } });
      map.addLayer({ id: "trip", type: "line", source: "trip", layout: round, paint: { "line-color": colour, "line-width": grow(9, 5, 14, 8) } });
      map.addLayer({ id: "trip-dots", type: "circle", source: "trip-marks", paint: { "circle-color": ["case", is("end"), colour, "#ffffff"] as unknown as Ex, "circle-radius": ["case", is("end"), 9, 5.5] as unknown as Ex, "circle-stroke-color": ["case", is("end"), "#ffffff", colour] as unknown as Ex, "circle-stroke-width": 3 } });
      map.addLayer({
        id: "trip-tags", type: "symbol", source: "trip-tags",
        layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-allow-overlap": true },
        paint: { "text-color": "#ffffff", "text-halo-color": colour, "text-halo-width": 5 },
      });
      map.addLayer({
        id: "trip-names", type: "symbol", source: "trip-marks",
        layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": ["case", is("end"), 15, 13] as unknown as Ex, "symbol-sort-key": ["case", is("end"), 0, 1] as unknown as Ex, "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 1, "text-justify": "auto", "text-max-width": 11 },
        paint: { "text-color": INK, "text-halo-color": "#ffffff", "text-halo-width": 2.5 },
      });
    }
    const put = (id: string, f: Feature[]) => map.getSource<GeoJSONSource>(id)!.setData(all(f));
    put("trip", rides);
    put("trip-walk", walks);
    put("trip-marks", marks);
    put("trip-tags", tags);
    show(["trip-edge", "trip", "trip-walk", "trip-dots", "trip-names", "trip-tags"], true);
    showLines();
  };

  let future: FutureShow | null = null;
  const setFuture = (f: FutureShow | null) => {
    const was = future;
    future = f;
    if (f && !map.getSource("future")) {
      source("future", []);
      source("soon", []);
      map.addLayer({ id: "future", type: "line", source: "future", filter: ["get", "open"] as unknown as Ex, layout: round, paint: { "line-color": colour, "line-width": wide } }, "metro-edge");
      map.addLayer({ id: "future-soon", type: "line", source: "future", filter: ["!", ["get", "open"]] as unknown as Ex, paint: { "line-color": colour, "line-width": grow(9, 1.8, 15, 4), "line-dasharray": [2, 1.6] } }, "metro-edge");
      stops("soon", "stations-dots");
    }
    show(["future", "future-soon", "soon-dots", "soon-names"], !!f);
    if (f) {
      map.getSource<GeoJSONSource>("future")!.setData(all(f.data.sections.map((s) => lineOf(along(s.line, s.a, s.b), { colour: s.line.colour, open: s.opens <= f.at }))));
      map.getSource<GeoJSONSource>("soon")!.setData(all(stationsOf(f.data).map((s) => stop(s, { colour: s.line.colour, ink: "#46515d", from: 12.3 }))));
    }
    if (!was !== !f) wholeCity();
  };
  onLang(() => {
    if (stopped) return;
    hush();
    for (const l of map.getStyle().layers) if (l.type === "symbol" && !["one-way", "sights", "road-names", "road-numbers", "bus-tags", "halts", "trip-names", "trip-tags"].includes(l.id)) map.setLayoutProperty(l.id, "text-field", bothNames(current()));
  });

  let times: number[] = [];
  /** Watch how long pictures take while the view moves. */
  const pace = (real: number) => {
    // A long gap is a hidden page or one piece of work, not the graphics.
    if (sharp <= 1 || real > 0.4 || !(map.isMoving() || chase)) return;
    if (times.push(real) < 60) return;
    const middle = times.sort((a, b) => a - b)[30];
    times = [];
    if (middle < SLOW) return;
    sharp = Math.max(1, sharp * LESS);
    keep.set("sharp", String(sharp));
    map.setPixelRatio(sharp);
  };
  /** On a phone with little memory, buses and trains are made only once they are looked at. */
  const roomy = ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) > 2;
  let warming = roomy;
  /** Until the metro's trains move on while they are hidden (s); the panels only need their number. */
  let tablesWait = 0;
  const choose = () => {
    // A trip shows the ways it uses.
    const kinds = [...new Set(trip?.legs.map((l) => l.kind))];
    const now: Only = trip ? (kinds.length === 1 ? (["bus", "rail", "metro"] as const)[kinds[0]] : null) : ride.mode === "city" ? null : ride.mode;
    if (now === only) return;
    only = now;
    showLines();
    models?.show(only);
    [warming, wait, tablesWait] = [roomy, 0, 0];
  };
  let rest = 1;

  const frame = (now: number) => {
    if (stopped) return;
    requestAnimationFrame(frame);
    const real = Math.max(0, now - last) / 1000;
    last = now;
    const dt = Math.min(real, 0.1);
    pace(real);
    if (warming && models && !chase && !map.isMoving() && !ui.inside && (rest -= real) < 0) {
      warming = models.warm();
      rest = 0.3;
    }
    clock.tick(real);
    choose();
    if (!only || only === "metro" || (tablesWait -= real) <= 0) {
      tablesWait = 1;
      for (const x of tables) x.update(clock.time);
    }
    if (!ui.inside) {
      near();
      const close = !!models && map.getZoom() >= MODELS_FROM;
      if (train && !train.running) release();
      const trainsToo = on.rail && (!only || only === "rail");
      if (trainsToo || only === "rail") locals?.update(clock.time, chennaiDay());
      if (!only || only === "bus") drive.step(dt, Date.now(), (id) => { const b = close && bodies.get(id); return b ? models!.near!.room(b) : Infinity; });
      if (game) {
        const me = driven()!;
        const here = close ? models!.near : null;
        game.step(Math.min(dt, 0.1), { room: here?.room(me) ?? Infinity, light: here?.ahead(me) ?? null });
      }
      if (chase && !map.isMoving()) {
        const s = chase();
        if (!s) release();
        else {
          // Catching up gently hides how far it went while the view was flying to it.
          const c = map.getCenter();
          const [lng, lat] = toLonLat(s.x, s.z);
          const e = 1 - Math.exp(-dt * 4);
          const b = map.getBearing();
          const off = turn === null ? 0 : ((((s.way + turn - b) % 360) + 540) % 360) - 180;
          map.jumpTo({ center: [c.lng + (lng - c.lng) * e, c.lat + (lat - c.lat) * e], bearing: b + off * (1 - Math.exp(-dt * 0.7)) });
        }
      }
      ride.update(dt, says, () => (ride.mode === "metro" ? running() : (locals?.running ?? [])).length > 0);
      rail?.update(dt);
      if (close) {
        const mine = look && localNow();
        if (mine) mine.look = look!;
        if (models!.near && halts !== models!.near.changed) {
          halts = models!.near.changed;
          map.getSource<GeoJSONSource>("halts")!.setData(all(models!.near.stops.map((s) => dot(s.x, s.z, { name: s.name }))));
        }
        const high = (s: Spot) => models!.near?.height(s.x, s.z, s.yaw) ?? 0;
        const posing = !game && !!bus && !bus.name;
        const me = driven();
        const town = me && models!.drive(me);
        if (town && game!.open) town.board(me.x, me.z);
        const live = me ? [{ id: "me", v: me.v, spot: { ...game!.spot, y: me.y }, look: game!.look }] : posing ? [] : [...drive.buses].map(([id, b]) => ({ id, v: b.v, spot: { ...b.spot, y: high(b.spot) }, look: b.type ?? ("plain" as const) }));
        bodies = new Map(live.map(({ id, v, spot }) => [id, { ...spot, v, length: 11.3, wide: 2.5 }]));
        if (models!.near) {
          models!.near.buses = [...bodies.values()];
          // The buses to compare stand across the whole road.
          models!.near.traffic = !!game || (traffic && !posing);
        }
        models!.local = { trains: trainsToo ? (locals?.running ?? []) : [], route: game?.name ?? bus?.name ?? "", way, buses: posing ? shown() : live };
        models!.step(dt);
        map.triggerRepaint();
      }
      if ((wait -= dt) <= 0) {
        // Trains move slowly at this size, so an old phone can rest between pictures.
        wait = close ? 0.1 : lite ? 0.5 : 0.25;
        const p = picked();
        const mine = p && "train" in p ? p.train : train;
        put("trains", all([
          ...(close || !trainsToo ? [] : (locals?.running ?? [])).map((t) => dot(t.spot.x, t.spot.z, { colour: RAIL, picked: false, local: true })),
          ...(only && only !== "metro" ? [] : running()).filter((t) => !close || !models!.metro || deep(t)).map((t) => dot(at(t).x, at(t).z, { colour: t.line.colour, picked: t === mine, local: false })),
        ]));
        put("buses", all(game ? [] : bus && !bus.name ? (bus.kind ? [] : SHOWN).map((b) => dot(b.spot.x, b.spot.z, { name: tr(BUS_TYPES.find((t) => t.id === b.look)!.name), front: b.front, close: true })) : [...drive.buses.values()].map((b) => dot(b.spot.x, b.spot.z, { name: bus?.name ?? "", close }))));
      }
    }
    ui.update(dt);
  };
  if (testing) Object.assign(window, { __metro: { stats: { ready: true }, clock, tables, street: map, chasing: () => chase?.(), following: () => (chase ? train : null), riding: () => localNow()?.id, onRail: (id: string, back: number) => { const t = locals?.running.find((x) => x.id === id); const p = t?.path.spot(t.d + back, true); return p && models?.screen(p.x, p.y + 2, p.z); }, onScreen: (t: TrainState, back = 0) => { const d = t.d + back; const p = t.line.alignment.point(d); return models?.screen(p.x, t.line.profile.railAt(d) + 2, p.z); }, locals: () => locals, drive, drawn: () => models?.drawn(), sharp: () => sharp, tap: (station: string) => ui.tap({ station }) } });

  const text = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  /** Name the station or bus stop that was tapped at the top, for as long as its card is open. */
  const youAt = () => {
    const p = picked();
    const at = document.querySelector<HTMLElement>("#you-at")!;
    const station = p && "station" in p;
    at.hidden = !station && !halted;
    if (station) at.textContent = tr("You are at {s} Station", { s: nameOf(net.byId.get(p.station)![0]) });
    else if (halted) at.textContent = halted;
  };

  const nothing = () => {};
  const actions: Engine["actions"] = {
    select(p) {
      // Its card opened from the note about it, or shut again: the view stays with it.
      const mine = riding && "metro" in riding && (!p || ("train" in p && p.train === riding.metro));
      if (!mine) {
        release();
        riding = null;
        if (p && "train" in p) {
          // On a phone this shuts the list it was chosen from.
          ui.show(p);
          return rideMetro(p.train);
        }
      }
      // Metro things are looked at in Metro.
      if (!bus && !mine) ride.set("metro");
      ui.show(p);
      youAt();
      wait = 0;
    },
    follow: (t) => train === t || follow(t, Math.max(15.8, map.getZoom()), 50),
    cab: (t) => follow(t, 17.6, 68, ahead(t)),
    release,
    flyTo,
    flyToStation: (id) => {
      const s = net.byId.get(id)![0];
      release();
      go(toLonLat(s.x, s.z), 16.4, 55, 25);
    },
    wholeCity,
    labels: (yes) => {
      named = yes;
      showLines();
      show(["cities", "towns", "suburbs", "villages", "areas", "hamlets", "sights"], yes);
    },
    lines: (l) => {
      on = l;
      showLines();
    },
    future: setFuture,
    play,
    lift: (px) => {
      if (px === lift) return;
      lift = px;
      // Starting again ends the first move, which clears `going`.
      const again = going;
      if (again) {
        again();
        going = again;
      } else if (!map.isMoving()) map.setPadding(padding());
    },
    eye: () => ({ x: 0, z: 0, fx: 0, fz: 0 }),
    watching: () => train,
    quality: nothing,
    light: nothing,
    rain: nothing,
    traffic: (yes) => {
      traffic = yes && !calm;
      if (models?.near) models.near.traffic = traffic;
    },
    hall: nothing,
    room: nothing,
    boards: nothing,
  };
  return {
    actions,
    buses,
    trip: tripShow,
    run(p, t) {
      if (p) {
        ride.set("metro");
        ui.show(p);
        if ("station" in p) actions.flyToStation(p.station);
        if (t) actions.follow(t);
      }
      box.classList.add("ready");
      last = performance.now();
      requestAnimationFrame(frame);
      if (width() < 1) map.resize();
    },
    stop() {
      stopped = true;
      hush();
      map.remove();
    },
  };
}
