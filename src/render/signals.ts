import { BoxGeometry, Color, CylinderGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { composeMatrix } from "../vendor/cm3d/utils/geometry.ts";
import type { Network } from "../sim/network.ts";
import { Departure } from "../sim/signals.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import type { Env } from "./env.ts";
import { painted } from "./trackside.ts";

/** Past the driver of a stopped train, beside the track. */
const ALONG = 48.5;
const ACROSS = 4.2;
const LAMPS = [{ y: 3.95, on: new Color("#ff0a08").multiplyScalar(1.5), off: new Color("#3a0a08") }, { y: 3.55, on: new Color("#00e050").multiplyScalar(1.4), off: new Color("#06301a") }];

/** The post and head, facing trains that come from -x. An original, simple design. */
function post(): BufferGeometry {
  const parts = [
    painted(new CylinderGeometry(0.055, 0.07, 3.7, 10).translate(0.12, 1.42, 0), "#8a939b"),
    painted(new BoxGeometry(0.36, 0.08, 0.36).translate(0.12, -0.38, 0), "#6c747b"),
    painted(new BoxGeometry(0.03, 1.12, 0.56).translate(0.02, 3.75, 0), "#0c0e11"),
    painted(new BoxGeometry(0.2, 0.92, 0.36).translate(0.02, 3.75, 0), "#15181c"),
    painted(new BoxGeometry(0.03, 0.2, 0.34).translate(-0.02, 2.95, 0), "#e9e7df"),
  ];
  for (const { y } of LAMPS) parts.push(painted(new CylinderGeometry(0.15, 0.15, 0.2, 16, 1, true, -Math.PI * 0.62, Math.PI * 1.24).rotateZ(Math.PI / 2).translate(-0.17, y, 0), "#0c0e11"));
  return mergeGeometries(parts)!;
}

/** A signal at the leaving end of every platform: red while a train stands there, green when it may go. */
export class Signals {
  readonly group = new Group();
  readonly below = new Group();
  private readonly all: { state: Departure; mesh: InstancedMesh; at: number; green: boolean | null }[] = [];

  constructor(net: Network) {
    const metal = new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3, side: 2 });
    const glow = new MeshBasicMaterial();
    const lens = mergeGeometries(LAMPS.map(({ y }) => new CylinderGeometry(0.115, 0.115, 0.02, 20).rotateZ(Math.PI / 2).translate(-0.09, y, 0)))!;
    // Which lamp a corner belongs to picks its colour.
    glow.onBeforeCompile = (s) => {
      s.uniforms.uLamps = { value: LAMPS.flatMap((l) => [l.on, l.off]) };
      s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float aGreen; uniform vec3 uLamps[4]; varying vec3 vLamp;")
        .replace("#include <begin_vertex>", `#include <begin_vertex>\nbool top = position.y > ${((LAMPS[0].y + LAMPS[1].y) / 2).toFixed(2)}; vLamp = top ? mix(uLamps[0], uLamps[1], aGreen) : mix(uLamps[3], uLamps[2], aGreen);`);
      s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vLamp;").replace("#include <color_fragment>", "diffuseColor.rgb = vLamp;");
    };
    glow.customProgramCacheKey = () => "signal";
    for (const [under, group] of [[false, this.group], [true, this.below]] as const) {
      const spots = net.lines.flatMap((l) => l.stations).filter((s) => s.underground === under && s.stop).flatMap((s) => ([1, -1] as const).map((dir) => ({ s, dir })));
      const posts = new InstancedMesh(post(), metal, spots.length);
      const lamps = new InstancedMesh(lens.clone(), glow, spots.length);
      lamps.geometry.setAttribute("aGreen", new InstancedBufferAttribute(new Float32Array(spots.length), 1));
      spots.forEach(({ s, dir }, i) => {
        const { alignment, profile } = s.line;
        const d = Math.max(1, Math.min(alignment.length - 1, s.d + dir * ALONG));
        const p = { x: 0, z: 0 };
        alignment.offsetPoint(d, -dir * ACROSS, p);
        const m = composeMatrix(new Matrix4(), p.x, profile.railAt(d), p.z, alignment.heading(d) + (dir < 0 ? Math.PI : 0));
        posts.setMatrixAt(i, m);
        lamps.setMatrixAt(i, m);
        this.all.push({ state: new Departure(s, dir), mesh: lamps, at: i, green: null });
      });
      posts.castShadow = !under;
      for (const mesh of [posts, lamps]) {
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
    }
  }

  update(env: Env, tables: LineTimetable[]): void {
    this.below.visible = env.underground;
    this.group.visible = !env.underground && env.altitude < 500;
    for (const x of this.all) {
      const green = x.state.update(tables.find((t) => t.line === x.state.station.line)!.trains);
      if (green === x.green) continue;
      x.green = green;
      const a = x.mesh.geometry.getAttribute("aGreen");
      a.setX(x.at, green ? 1 : 0);
      a.needsUpdate = true;
    }
  }
}
