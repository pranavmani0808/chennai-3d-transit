import { Box3, MathUtils, PerspectiveCamera, Quaternion, Vector3 } from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import type { Env } from "./env.ts";
import { height, width } from "../ui/page.ts";
import type { TrainView } from "./trains.ts";

/** The camera never goes lower than this above the street (m), except in a cab. */
const STREET = 4;
type Mode = "free" | "follow" | "cab";
const FACING = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);

/**
 * A trackpad pinch would magnify the whole page and push the panels off the screen, so it zooms the city instead.
 * Browser zoom (Cmd or Ctrl with + and -) still enlarges the text.
 */
function pinchCityOnly(dom: HTMLElement, speed: number) {
  // Chrome and Firefox send a pinch as a wheel with Ctrl; the city handles its own.
  addEventListener("wheel", (e: WheelEvent) => e.ctrlKey && e.preventDefault(), { passive: false });
  // Safari sends its own events. Touch screens send them too, but there the city already follows the fingers.
  let last = 1;
  const pinch = (event: Event) => {
    const e = event as MouseEvent & { scale: number };
    e.preventDefault();
    if (e.type === "gesturestart") last = 1;
    const by = Math.log(e.scale / last);
    last = e.scale;
    const at = e.target as Element;
    if ((at !== dom && at.id !== "inside") || navigator.maxTouchPoints || !by) return;
    // MapControls moves by 0.95 to the power of a tenth of the wheel when Ctrl is down.
    at.dispatchEvent(new WheelEvent("wheel", { deltaY: (by * 10) / (Math.log(0.95) * speed), clientX: e.clientX, clientY: e.clientY, ctrlKey: true, cancelable: true }));
  };
  for (const name of ["gesturestart", "gesturechange", "gestureend"]) addEventListener(name, pinch, { passive: false });
}

/** The camera: free over the map, orbiting a followed train, or in its cab. */
export class View {
  readonly camera = new PerspectiveCamera(45, 1, 1, 400_000);
  mode: Mode = "free";
  train: TrainView | null = null;
  /** Called when the view jumps instead of moving. */
  onCut = () => {};
  /** Pixels to move the picture up, so a sheet at the bottom of a phone does not cover what is being watched. */
  lift = 0;
  private lifted = 0;
  private readonly controls: MapControls;
  private flight: { from: Vector3; to: Vector3; eyeFrom: Vector3; eyeTo: Vector3; t: number; time: number } | null = null;
  private readonly was = new Vector3();
  /** The view can't be dragged beyond this. */
  private readonly edge = new Box3();
  private readonly step = new Vector3();

  constructor(dom: HTMLElement, stations: { x: number; z: number }[]) {
    for (const s of stations) this.edge.expandByPoint(this.step.set(s.x, 0, s.z));
    this.edge.expandByVector(this.step.set(4000, 0, 4000));
    const c = new MapControls(this.camera, dom);
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.maxPolarAngle = 1.42;
    c.minDistance = 12;
    c.zoomToCursor = true;
    c.addEventListener("start", () => (this.flight = null));
    this.controls = c;
    pinchCityOnly(dom, c.zoomSpeed);
  }

  get target(): Vector3 {
    return this.controls.target;
  }

  flyTo(x: number, y: number, z: number, distance = 260, tilt = 1.12, turn?: number): void {
    this.release();
    this.fly(new Vector3(x, y, z), distance, tilt, turn);
  }

  /** Room to look over the local trains or Phase 2 as well, which reach much farther. */
  widen(stations: { x: number; z: number }[]): void {
    for (const s of stations) this.edge.expandByPoint(this.step.set(s.x, 0, s.z));
    this.far = 1.8;
    this.resize(this.camera.aspect);
  }
  private far = 1;

  /** The open lines and the Phase 2 lines together. */
  allLines(): void {
    const tall = this.camera.aspect < 0.9;
    this.flyTo(tall ? 600 : height() < 500 ? 9000 : -6500, 0, tall ? 7000 : 6500, tall ? (54_000 * height()) / (height() - 2 * this.lift - 160) : 50_000, tall ? 0.35 : 0.6, 0);
  }

  /** The whole network, clear of the panels on wide screens. */
  wholeCity(): void {
    const tall = this.camera.aspect < 0.9;
    this.flyTo(tall ? -900 : -7600, 0, tall ? 400 : 3200, tall ? 68_000 : 40_000, tall ? 0.42 : 0.7, tall ? 0 : -0.35);
  }

  /** Go straight to the end of the current flight. */
  arrive(): void {
    if (this.flight) this.flight.t = 1;
    this.onCut();
  }

  private fly(to: Vector3, distance: number, tilt: number, turn = this.controls.getAzimuthalAngle()) {
    const eye = new Vector3().setFromSphericalCoords(distance, tilt, turn).add(to);
    const far = this.controls.target.distanceTo(to) + Math.abs(this.camera.position.distanceTo(this.controls.target) - distance);
    this.flight = { from: this.controls.target.clone(), to, eyeFrom: this.camera.position.clone(), eyeTo: eye, t: 0, time: MathUtils.clamp(0.7 + Math.log10(1 + far / 60) * 0.75, 0.8, 3) };
  }

  follow(train: TrainView): void {
    const was = this.mode;
    this.mode = "follow";
    this.train = train;
    this.was.copy(train.centre);
    this.controls.enabled = true;
    this.controls.enablePan = false;
    if (was === "cab") this.onCut();
    const heading = train.state.line.alignment.heading(train.state.d) + (train.state.dir < 0 ? Math.PI : 0);
    // Three-quarter view from behind, on the left of the train.
    this.fly(train.centre.clone().setY(train.rail < 0 ? 0 : train.rail + 2), 110, 1.2, heading - Math.PI / 2 - 0.65);
  }

  cab(train: TrainView): void {
    this.mode = "cab";
    this.train = train;
    this.flight = null;
    this.controls.enabled = false;
    this.onCut();
  }

  release(): void {
    if (this.mode === "cab" && this.train) {
      const t = this.train;
      this.controls.target.copy(t.centre).setY(Math.max(0, t.rail));
      this.camera.position.copy(this.controls.target).add(this.step.set(60, 70, 60));
      this.camera.up.set(0, 1, 0);
      this.onCut();
    }
    this.mode = "free";
    this.train = null;
    this.controls.enabled = true;
    this.controls.enablePan = true;
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    // A little past the whole network, and no higher.
    this.controls.maxDistance = (aspect < 0.9 ? 72_000 : 46_000) * this.far;
    // Phones held upright see a wider slice.
    this.camera.fov = aspect < 0.8 ? 58 : 45;
    // Sets the projection too.
    this.camera.setViewOffset(width(), height(), 0, this.lifted, width(), height());
  }

  update(dt: number, env: Env): void {
    const { camera, controls } = this;
    if (this.train && !this.train.state.running) this.release();
    if (this.mode === "cab" && this.train) {
      camera.position.copy(this.train.cab);
      camera.quaternion.copy(this.train.cabTurn).multiply(FACING);
      env.focus.set(this.train.cab.x, 0, this.train.cab.z);
      env.range = 60;
    } else {
      if (this.mode === "follow" && this.train) {
        this.step.copy(this.train.centre).sub(this.was);
        this.was.copy(this.train.centre);
        // Underground, follow from the street above, where the train shows as an outline.
        if (this.train.rail < 0) this.step.y = 0;
        const wantY = Math.max(0, this.train.rail + 2);
        this.step.y = 0;
        if (this.flight) for (const v of [this.flight.from, this.flight.to, this.flight.eyeFrom, this.flight.eyeTo]) v.add(this.step);
        else this.step.y = (wantY - controls.target.y) * Math.min(1, dt * 2);
        controls.target.add(this.step);
        camera.position.add(this.step);
      }
      if (this.flight) {
        const f = this.flight;
        f.t = Math.min(1, f.t + dt / f.time);
        const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
        controls.target.lerpVectors(f.from, f.to, e);
        // Interpolate height geometrically: long zooms feel even all the way.
        camera.position.lerpVectors(f.eyeFrom, f.eyeTo, e);
        camera.position.y = Math.exp(MathUtils.lerp(Math.log(Math.max(1, f.eyeFrom.y)), Math.log(Math.max(1, f.eyeTo.y)), e));
        if (f.t >= 1) this.flight = null;
      }
      if (this.mode === "free") {
        this.step.copy(controls.target).clamp(this.edge.min, this.edge.max).sub(controls.target).setY(0);
        controls.target.add(this.step);
        camera.position.add(this.step);
      }
      // Close up you can look along the street; from high up only down at the map.
      controls.maxPolarAngle = MathUtils.lerp(1.42, 0.92, MathUtils.smoothstep(camera.position.distanceTo(controls.target), 800, 20_000));
      controls.update(dt);
      if (camera.position.y < STREET) camera.position.y = STREET;
      env.focus.set(controls.target.x, 0, controls.target.z);
      env.range = camera.position.distanceTo(controls.target);
    }
    if (Math.abs(this.lift - this.lifted) > 0.5) {
      this.lifted += (this.lift - this.lifted) * Math.min(1, dt * 8);
      if (Math.abs(this.lift - this.lifted) <= 0.5) this.lifted = this.lift;
      camera.setViewOffset(width(), height(), 0, this.lifted, width(), height());
    }
    camera.updateMatrixWorld();
    env.altitude = Math.max(0, camera.position.y);
    env.underground = camera.position.y < -1.5;
    const near = this.mode === "cab" ? 0.3 : MathUtils.clamp(Math.min(env.altitude * 0.12, env.range * 0.05), 0.5, 120);
    if (Math.abs(near / camera.near - 1) > 0.15) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
  }
}
