import { AdditiveBlending, BoxGeometry, BufferAttribute, ConeGeometry, CylinderGeometry, DoubleSide, Group, Matrix4, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { makeRadialTexture } from "../vendor/cm3d/three/textures.ts";
import { composeMatrix } from "../vendor/cm3d/utils/geometry.ts";
import type { Network } from "../sim/network.ts";
import { FLAT, type Env } from "./env.ts";
import { instances } from "./track.ts";

const EVERY = 42;
const SIDE = 9;

/** Street lamps either side of the viaducts, with soft cones of light under them. */
export class Lamps {
  readonly group = new Group();
  private readonly head = new MeshBasicMaterial({ color: "#ffd9a0" });
  private readonly cone = new MeshBasicMaterial({ color: "#ffcf8a", vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide });
  private readonly pool = new MeshBasicMaterial({ map: makeRadialTexture(), color: "#ffcf8a", transparent: true, blending: AdditiveBlending, depthTest: false, depthWrite: false });

  constructor(net: Network) {
    const at: Matrix4[] = [];
    for (const { alignment, profile, stations } of net.lines) {
      for (let d = 20; d < alignment.length; d += EVERY) {
        if (profile.railAt(d) < 6 || stations.some((s) => Math.abs(s.d - d) < 60)) continue;
        const side = Math.round(d / EVERY) % 2 ? 1 : -1;
        const p = alignment.offsetPoint(d, side * SIDE);
        at.push(composeMatrix(new Matrix4(), p.x, 0, p.z, alignment.heading(d) + (side > 0 ? -Math.PI / 2 : Math.PI / 2)));
      }
    }
    // Local +x points away from the viaduct, over the road.
    const pole = mergeGeometries([new CylinderGeometry(0.08, 0.12, 8, 6).translate(0, 4, 0), new BoxGeometry(2.2, 0.08, 0.08).translate(1, 8, 0)])!;
    const cone = new ConeGeometry(3.6, 7.6, 20, 1, true).translate(1.9, 4, 0);
    const y = cone.getAttribute("position");
    cone.setAttribute("color", new BufferAttribute(new Float32Array(Array.from({ length: y.count }, (_, i) => Array(3).fill(Math.max(0, y.getY(i) / 8) ** 1.5)).flat()), 3));
    const pools = instances(new PlaneGeometry(15, 15).rotateX(-Math.PI / 2).translate(1.9, 0, 0), this.pool, at, false);
    pools.renderOrder = FLAT.pool;
    this.group.add(
      instances(pole, new MeshStandardMaterial({ color: "#7d848c", roughness: 0.5, metalness: 0.5 }), at, false),
      instances(new BoxGeometry(0.8, 0.12, 0.3).translate(1.9, 7.95, 0), this.head, at, false),
      instances(cone, this.cone, at, false),
      pools,
    );
  }

  update(env: Env): void {
    this.group.visible = !env.underground && env.altitude < 1500;
    this.head.color.set("#ffd9a0").multiplyScalar(0.6 + env.night * 3);
    this.cone.opacity = env.night * (0.1 + env.rain * 0.08);
    this.pool.opacity = env.night * 0.4;
  }
}
