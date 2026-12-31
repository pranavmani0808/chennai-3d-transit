import type { CustomLayerInterface, Map as MapLibre } from "maplibre-gl";
import { ACESFilmicToneMapping, DirectionalLight, Group, HemisphereLight, Matrix4, type Mesh, PerspectiveCamera, Scene, ShaderChunk, Vector3, WebGLRenderer } from "three";
import { Baked } from "../render/baked.ts";
import { createEnv } from "../render/env.ts";
import { loadEntrances, Stations } from "../render/stations.ts";
import { Track } from "../render/track.ts";
import { Trains } from "../render/trains.ts";
import { pacer } from "../sim/pause.ts";
import { toLonLat, toXZ } from "../sim/geo.ts";
import type { LocalTrain, LocalTrains, RailJson } from "../sim/local.ts";
import type { Point } from "../sim/path.ts";
import type { Network } from "../sim/network.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import { Crowds, horizon } from "./crowd.ts";
import { Fleet, type BusHere } from "./fleet.ts";
import { Near } from "./near.ts";
import type { Only } from "./ride.ts";
import type { Town } from "./town.ts";
import { MODELS_FROM } from "./style.ts";

// This camera only stands somewhere and does not turn (see render), so haze goes by the distance and not by the depth.
ShaderChunk.fog_vertex = ShaderChunk.fog_vertex.replace("- mvPosition.z", "length(mvPosition.xyz)");

const EARTH = 6_371_008.8;
const RAD = Math.PI / 180;

export interface Models extends CustomLayerInterface {
  /** Make one more kind of bus or train ready, while nothing moves. False once all are. */
  warm(): boolean;
  /** What the last picture took to draw. */
  drawn(): { calls: number; triangles: number };
  /** Move the metro trains on. */
  step(dt: number): void;
  /** Show only one way of travelling, or all with null. The others are neither moved, drawn nor made. */
  show(only: Only): void;
  /** Where a place stands on the screen, or null behind the view. As of the last picture. */
  screen(x: number, y: number, z: number): [number, number] | null;
  /** Is the metro made yet? */
  readonly metro: boolean;
  /** Buses and local trains to draw, wherever they are now. */
  local: { trains: LocalTrain[]; buses: BusHere[]; route: string; way: Point[] | null };
  /** Tracks, stations, roads and bus stops close by. */
  near: Near | null;
  /** The city as it looks from the road, for a drive: what the view follows, or none. */
  drive(bus: { x: number; y: number; z: number } | null): Town | null;
}

/** The 3D viaducts, stations and trains of the city view, drawn by three.js inside the street map. */
export async function loadModels(base: string, net: Network, tables: LineTimetable[], railway: { rail: RailJson; locals: LocalTrains } | null, lite: boolean, first: Only): Promise<Models> {
  const scene = new Scene();
  const env = createEnv();
  // Built one at a time, so that a slow phone can answer a touch in between.
  const breath = () => new Promise<void>((done) => setTimeout(done, 30));
  let only = first;
  const hasMetro = () => !only || only === "metro";
  // The letters on the buses need their font; without it they fall back to the phone's own.
  await document.fonts.load('bold 20px "Noto Sans Tamil"', "மா").catch(() => []);
  await breath();
  const fleet = new Fleet(lite);
  await breath();
  const near = railway && new Near(base, railway.rail, railway.locals.stops, railway.locals.signals, lite);
  scene.add(fleet.group);
  if (near) scene.add(near.group);

  /** Shapes the graphics card has not had yet. It gets them a few at a time from above, not all at once on the way down. */
  const unseen: Mesh[] = [];
  const bench = new Scene();
  const present = (r: WebGLRenderer) => {
    const from = performance.now();
    r.resetState();
    // One pixel in the corner, below the credits.
    r.setViewport(0, 0, 1, 1);
    while (unseen.length && performance.now() - from < 4) {
      const mesh = unseen.pop()!;
      const culled = mesh.frustumCulled;
      mesh.frustumCulled = false;
      bench.children = [mesh, ...lights];
      r.render(bench, camera);
      mesh.frustumCulled = culled;
    }
    bench.children = [];
    r.resetState();
  };

  /** The viaducts, stations and trains of the metro, once they are made. */
  let metro: { group: Group; update(eye: Vector3, reach: number): void; step(dt: number): void } | null = null;
  /** Making them stops halfway when another way of travelling is chosen, and goes on from there later. */
  const making = makeMetro();
  let busy: Promise<void> | null = null;
  const makeOn = () => (busy ??= (async () => {
    while (!metro && hasMetro()) {
      const { value, done } = await making.next();
      if (value) metro = value;
      // It failed before, and would again.
      else if (done) return;
      else await breath();
    }
  })().finally(() => (busy = null)));
  async function* makeMetro() {
    const [baked, entrances] = await Promise.all([Baked.load(base), loadEntrances(base)]);
    yield;
    const track = await Track.slowly(net, pacer());
    yield;
    const stations = await Stations.slowly(net, baked, entrances, breath);
    yield;
    const trains = await Trains.slowly(tables, baked, breath);
    yield;
    track.detail = lite ? 350 : 1200;
    const group = new Group();
    group.add(track.group, track.fastenings.group, stations.group, trains.group);
    // The city's own ground markings would lie over this map's houses, and the map marks trains below ground itself.
    group.traverse((o) => (o.renderOrder < 0 || o.renderOrder >= 20) && (o.visible = false));
    const crowds = new Crowds(track.group, stations.group);
    scene.add(group);
    if (renderer) {
      await renderer.compileAsync(group, camera, scene).catch((e) => console.warn(e));
      renderer.resetState();
    }
    group.traverse((o) => (o as Mesh).isMesh && unseen.push(o as Mesh));
    return {
      group,
      update(eye: Vector3, reach: number) {
        track.update(env, eye);
        crowds.update(eye.x, eye.z, reach);
        stations.update(env);
      },
      step: (dt: number) => trains.update(dt, env, eye),
    };
  }

  const sun = new DirectionalLight("#fff3e0", 2.6);
  sun.position.copy(env.sunDirection).multiplyScalar(1000);
  const lights = [sun, new HemisphereLight("#eaf3ff", "#b9b2a4", 2.4)];
  scene.add(...lights);
  const camera = new PerspectiveCamera();
  camera.matrixAutoUpdate = false;
  camera.matrixWorldAutoUpdate = false;
  const [world, look, eye, spot] = [new Matrix4(), new Matrix4(), new Vector3(), new Vector3()];
  let renderer: WebGLRenderer | null = null;
  let map: MapLibre;
  /** The route's line climbs the flyovers with its road, as far as those are loaded. */
  let made: { way: Point[] | null; at: number; line: Point[] | null } = { way: null, at: -1, line: null };
  const raised = (way: Point[] | null) => {
    if (!near || !way || (made.way === way && made.at === near.changed)) return made.way === way ? made.line : way;
    const line: Point[] = [];
    for (let i = 1; i < way.length; i++) {
      const [a, b] = [way[i - 1], way[i]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const yaw = Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
      // Only close to the view; elsewhere no road is loaded.
      const n = Math.hypot(a[0] - env.focus.x, a[1] - env.focus.z) < 1500 + long ? Math.ceil(long / 15) : 1;
      for (let k = 0; k < n; k++) {
        const [x, z] = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
        line.push([x, z, near.height(x, z, yaw)]);
      }
    }
    if (way.length) line.push(way[way.length - 1]);
    made = { way, at: near.changed, line };
    return line;
  };
  /** Its code comes with the first drive. */
  let town: Town | null = null;
  let bus: { x: number; y: number; z: number } | null = null;
  let asked = false;
  const models: Models = {
    id: "models",
    type: "custom",
    renderingMode: "3d",
    onAdd(m, gl) {
      map = m;
      const r = (renderer = new WebGLRenderer({ canvas: m.getCanvas(), context: gl as WebGL2RenderingContext }));
      r.autoClear = false;
      r.toneMapping = ACESFilmicToneMapping;
      r.toneMappingExposure = 0.88;
      // Asking after errors makes the page wait for the graphics card at each new material.
      r.debug.checkShaderErrors = false;
      // Ready before the first flight, not during it.
      void r.compileAsync(scene, camera).catch((e) => console.warn(e));
      r.resetState();
    },
    local: { trains: [], buses: [], route: "", way: null },
    near,
    get metro() {
      return !!metro;
    },
    drive(at) {
      bus = at;
      if (!bus) {
        town?.stop();
        town = null;
      } else if (!town && !asked && near) {
        asked = true;
        void import("./town.ts").then(({ Town }) => bus && (town = new Town(scene, near, lite))).catch((e) => console.warn(e)).finally(() => (asked = false));
      }
      return town;
    },
    show(mode) {
      only = mode;
      if (near) near.only = mode;
      if (metro) metro.group.visible = hasMetro();
      else if (hasMetro()) void makeOn().catch((e) => console.warn(e));
    },
    screen(x, y, z) {
      const p = spot.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      const w = camera.projectionMatrix.elements[3] * p.x + camera.projectionMatrix.elements[7] * p.y + camera.projectionMatrix.elements[11] * p.z + camera.projectionMatrix.elements[15];
      if (w <= 0) return null;
      p.applyMatrix4(camera.projectionMatrix);
      const { clientWidth, clientHeight } = map.getCanvas();
      return [((p.x + 1) / 2) * clientWidth, ((1 - p.y) / 2) * clientHeight];
    },
    drawn: () => ({ calls: renderer!.info.render.calls, triangles: renderer!.info.render.triangles }),
    warm() {
      const map = fleet.warm(only);
      if (map) renderer!.initTexture(map);
      renderer!.resetState();
      return !!map;
    },
    step(dt) {
      near?.update(env.focus, eye, dt);
      if (hasMetro()) metro?.step(dt);
    },
    render(_gl, { defaultProjectionData, fov }) {
      if (!renderer) return;
      if (map.getZoom() < MODELS_FROM) {
        if (unseen.length && !map.isMoving()) {
          present(renderer);
          map.triggerRepaint();
        }
        return;
      }
      const { lng, lat } = map.getCenter();
      const [x, z] = toXZ(lng, lat);
      const canvas = map.getCanvas();
      // Where the camera is, from how the map frames its middle.
      const perPixel = (2 * Math.PI * EARTH * Math.cos(lat * RAD)) / (512 * 2 ** map.getZoom());
      const far = (canvas.clientHeight / 2 / Math.tan(fov / 2)) * perPixel;
      const [pitch, bearing] = [map.getPitch() * RAD, map.getBearing() * RAD];
      eye.set(x - far * Math.sin(pitch) * Math.sin(bearing), far * Math.cos(pitch), z + far * Math.sin(pitch) * Math.cos(bearing));
      env.focus.set(x, 0, z);
      env.altitude = eye.y;
      // The map draws the lines itself, so the thick coloured ones stay hidden.
      env.range = Math.min(far, 1200);
      if (hasMetro()) metro?.update(eye, horizon(eye.y, pitch, fov, canvas.clientWidth / canvas.clientHeight));
      if (bus) town?.update(bus, eye);
      fleet.route = models.local.route;
      fleet.follow(raised(models.local.way), !!bus);
      fleet.update(models.local.trains, models.local.buses, eye, perPixel);
      // World metres to the map's own square, exact at the middle of the view, where a metre has the size it has on this map.
      const [lon0, lat0] = toLonLat(0, 0);
      const [sx, sz, sy] = [toLonLat(1, 0)[0] - lon0, (lat0 - toLonLat(0, 1)[1]) / Math.cos(lat * RAD), 1 / (2 * Math.PI * EARTH * Math.cos(lat * RAD))].map((v, i) => (i < 2 ? v / 360 : v));
      const [mx, my] = [(lng + 180) / 360, (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2];
      world.set(sx, 0, 0, mx - x * sx, 0, 0, sz, my - z * sz, 0, sy, 0, 0, 0, 0, 0, 1);
      // Split into a camera and a lens, so that shine and distance come out right.
      camera.matrixWorld.makeTranslation(eye.x, eye.y, eye.z);
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      camera.projectionMatrix.fromArray(defaultProjectionData.mainMatrix as unknown as number[]).multiply(world).multiply(look.copy(camera.matrixWorld));
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      renderer.resetState();
      renderer.setViewport(0, 0, canvas.width, canvas.height);
      renderer.render(scene, camera);
      renderer.resetState();
    },
    onRemove() {
      renderer?.dispose();
    },
  };
  if (near) near.only = only;
  // The metro comes first where it can be seen, so that the first flight finds it there.
  if (hasMetro()) await makeOn();
  return models;
}
