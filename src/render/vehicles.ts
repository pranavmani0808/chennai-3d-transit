import { AdditiveBlending, BufferAttribute, Color, DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3, Euler, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { PALETTE, vehicleGeometry, type VehicleKind } from "../vendor/cm3d/three/vehicleModel.ts";
import { makeRadialTexture } from "../vendor/cm3d/three/textures.ts";
import { placeVehicle, type Placed, type TrafficSim } from "../sim/traffic.ts";
import { FLAT, type Env } from "./env.ts";

const KINDS: VehicleKind[] = ["car", "auto", "bus", "bike"];
const REACH = 750;

export class Vehicles {
  readonly group = new Group();
  enabled = true;
  private readonly sim: TrafficSim;
  private readonly bodies = new Map<VehicleKind, { body: InstancedMesh; lights: InstancedMesh; n: number }>();
  private readonly pools: InstancedMesh;
  private readonly lightMat = new MeshBasicMaterial({ vertexColors: true });
  private readonly poolMat: MeshBasicMaterial;
  private readonly tints: Record<VehicleKind, Color[]>;
  private readonly max: number;
  private limit = 0;
  private scan = 0;

  constructor(sim: TrafficSim, max: number) {
    this.sim = sim;
    this.max = max;
    this.tints = Object.fromEntries(KINDS.map((k) => [k, PALETTE[k].map((c) => new Color(c))])) as Record<VehicleKind, Color[]>;
    const body = new MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.35 });
    const make = (g: BufferGeometry, m: MeshStandardMaterial | MeshBasicMaterial, shadow: boolean) => {
      const mesh = new InstancedMesh(g, m, max);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = shadow;
      mesh.receiveShadow = shadow;
      mesh.count = 0;
      this.group.add(mesh);
      return mesh;
    };
    for (const kind of KINDS) {
      const g = vehicleGeometry(kind);
      const shade = (geo: BufferGeometry, v: number) => geo.setAttribute("color", new BufferAttribute(new Float32Array(geo.getAttribute("position").count * 3).fill(v), 3));
      this.bodies.set(kind, { body: make(mergeGeometries([shade(g.body, 1), shade(g.dark, 0.05)])!, body, true), lights: make(g.lights, this.lightMat, false), n: 0 });
    }
    // Headlight pools on the road ahead.
    this.poolMat = new MeshBasicMaterial({ map: makeRadialTexture(), color: "#ffe9bd", transparent: true, blending: AdditiveBlending, depthTest: false, depthWrite: false });
    this.pools = make(new PlaneGeometry(13, 5.5).rotateX(-Math.PI / 2).translate(8.5, 0, 0), this.poolMat, false);
    this.pools.renderOrder = FLAT.pool;
    this.setLimit(max);
  }

  setLimit(n: number): void {
    this.limit = Math.min(n, this.max);
  }

  update(dt: number, rate: number, env: Env): void {
    const on = this.enabled && !env.underground && env.altitude < 900;
    this.group.visible = on;
    if (!on) return;
    this.scan -= dt;
    if (this.scan <= 0) {
      this.scan = 0.5;
      this.sim.focus(env.focus.x, env.focus.z, REACH);
    }
    // Fast-forward the trains, not the queues: road traffic tops out at 3x.
    this.sim.step(Math.min(dt, 0.05) * Math.min(rate, 3));
    for (const b of this.bodies.values()) b.n = 0;
    const p: Placed = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    let total = 0;
    for (const lane of this.sim.active) {
      for (const v of lane.vehicles) {
        if (total >= this.limit) break;
        placeVehicle(lane, v, p);
        const [dx, dz] = [p.x - env.focus.x, p.z - env.focus.z];
        if (dx * dx + dz * dz > REACH * REACH) continue;
        M.compose(V.set(p.x, p.y, p.z), Q.setFromEuler(EULER.set(0, p.yaw, p.pitch, "YZX")), ONE);
        const b = this.bodies.get(v.kind)!;
        b.body.setMatrixAt(b.n, M);
        const tints = this.tints[v.kind];
        b.body.setColorAt(b.n, tints[Math.floor(v.tint * tints.length)]);
        b.lights.setMatrixAt(b.n++, M);
        if (p.y < 0.5) this.pools.setMatrixAt(total, M);
        else this.pools.setMatrixAt(total, HIDDEN);
        total++;
      }
    }
    for (const b of this.bodies.values()) {
      b.body.count = b.lights.count = b.n;
      b.body.instanceMatrix.needsUpdate = b.lights.instanceMatrix.needsUpdate = true;
      if (b.body.instanceColor) b.body.instanceColor.needsUpdate = true;
    }
    const night = Math.max(env.night, env.rain * 0.4);
    this.lightMat.color.setScalar(0.5 + night * 3);
    this.poolMat.opacity = night * 0.3;
    this.pools.visible = night > 0.05;
    this.pools.count = total;
    this.pools.instanceMatrix.needsUpdate = true;
  }
}

const M = new Matrix4();
const HIDDEN = new Matrix4().makeScale(0, 0, 0);
const Q = new Quaternion();
const V = new Vector3();
const ONE = new Vector3(1, 1, 1);
const EULER = new Euler();
