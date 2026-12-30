import { BufferAttribute, BufferGeometry, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial } from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { RAIL_COLOUR, type CityLines, type LinesOn, type Roads } from "../ui/lines.ts";
import { height } from "../ui/page.ts";
import { FLAT, type Env } from "./env.ts";

/** Half the ballast under one track (m). */
const BALLAST = 2;
/** The least each kind of road shows as, highway first (pixels), then a track, which has its own line from afar. */
const LEAST = [2.6, 1.5, 0.7, 0];

/** Every bus road and local train track, seen from high up like the metro's own coloured lines, with the real track underneath. */
export class LocalLines {
  readonly group = new Group();
  on: LinesOn = { bus: true, rail: true };
  private readonly bus: LineSegments<BufferGeometry, LineBasicMaterial>;
  private readonly rail: LineSegments2[];
  private readonly mats: MeshStandardMaterial[] = [];
  private readonly screen = { value: 1 };

  constructor(data: CityLines) {
    const over = { transparent: true, depthTest: false, depthWrite: false, toneMapped: false };
    // A pixel wide, so in a stronger pink than on the dark flat map: thousands of wide lines would be too much for a phone.
    this.bus = new LineSegments(new BufferGeometry().setAttribute("position", new BufferAttribute(pairs(data.bus, 2), 3)), new LineBasicMaterial({ color: "#ff5c9e", ...over }));
    // The map sign for a railway: a line with light dashes in it.
    const track = new LineSegmentsGeometry().setPositions(pairs(data.rail, 3));
    this.rail = [new LineMaterial({ color: "#5a3ca8", linewidth: 5, ...over }), new LineMaterial({ color: RAIL_COLOUR, linewidth: 2.8, dashed: true, ...over })].map((m) => new LineSegments2(track, m));
    this.rail[0].computeLineDistances();
    // Under the metro's lines.
    [this.bus, ...this.rail].forEach((l, i) => {
      l.renderOrder = 10 + i;
      l.frustumCulled = false;
      this.group.add(l);
    });
    this.lay([{ kind: 3, half: BALLAST, lines: data.rail }], FLAT.streets + 0.7);
  }

  addRoads(roads: Roads): void {
    // Highways last, over the rest.
    this.lay([...roads].reverse(), FLAT.streets + 0.5);
  }

  private lay(roads: Roads, order: number): void {
    const mesh = ribbon(roads, order, this.screen);
    this.mats.push(mesh.material);
    this.group.add(mesh);
  }

  update(env: Env): void {
    this.group.visible = !env.underground;
    this.screen.value = height();
    const far = Math.min(1, Math.max(0, (env.range - 1200) / 2500));
    this.bus.material.opacity = far * 0.9;
    this.bus.visible = far > 0 && this.on.bus;
    for (const r of this.rail) {
      r.material.opacity = far;
      r.visible = far > 0 && this.on.rail;
    }
    // Dashes of about the same length on the screen at any height; in steps, so they don't crawl.
    const dash = 2 ** Math.round(Math.log2(env.range / 110));
    this.rail[1].material.dashSize = this.rail[1].material.gapSize = dash;
    // At night the streets glow with their lamps, as the ones near the metro do.
    for (const m of this.mats) {
      m.emissive.set("#ff9a45");
      m.emissiveIntensity = env.night * Math.min(0.35, Math.max(0, env.altitude - 600) / 12_000);
    }
  }
}

/** Flat strips as wide as the real thing, or a few pixels when that is more. */
export function ribbon(roads: Roads, order: number, screen = { value: 1 }): Mesh<BufferGeometry, MeshStandardMaterial> {
  const mat = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, side: DoubleSide, depthTest: false, depthWrite: false });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uScreen = screen;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec4 aRoad; attribute vec2 aSide; attribute float aKind;
        uniform float uScreen; varying vec3 vRoad; varying float vKind;`)
      .replace("#include <begin_vertex>", `vec3 transformed = position;
        float least = aKind < 0.5 ? ${LEAST[0]} : aKind < 1.5 ? ${LEAST[1]} : aKind < 2.5 ? ${LEAST[2]} : 0.0;
        float away = (projectionMatrix * modelViewMatrix * vec4(position, 1.0)).w;
        float half_ = max(aRoad.z, least * max(away, 0.0) / (uScreen * projectionMatrix[1][1]));
        // Run on a little so bends close up.
        vec2 run = vec2(aSide.y, -aSide.x) * aRoad.x * aRoad.y * 0.35;
        transformed.xz += (aSide + run) * half_;
        vRoad = vec3(aRoad.x * half_, aRoad.w + aRoad.y * half_ * 0.35, half_); vKind = aKind;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRoad; varying float vKind;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        float x = abs(vRoad.x), pixel = max(fwidth(vRoad.x), 0.001);
        float close = 1.0 - smoothstep(0.12, 0.5, pixel);
        if (vKind > 2.5) {
          // Stones, then sleepers every 0.65 m, then the two rails of the broad gauge.
          diffuseColor.rgb = vec3(0.23, 0.21, 0.19);
          float tie = step(fract(vRoad.y / 0.65), 0.4) * step(x, 1.37);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.48, 0.45), tie * close);
          float rail = 1.0 - smoothstep(0.04, 0.04 + pixel, abs(x - 0.838));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.6, 0.6), rail * (1.0 - smoothstep(0.3, 1.2, pixel)));
        } else {
          diffuseColor.rgb = vKind < 0.5 ? vec3(0.13) : vKind < 1.5 ? vec3(0.16) : vec3(0.2);
          float edge = smoothstep(vRoad.z - 0.45 - pixel, vRoad.z - 0.45, x) * step(x, vRoad.z - 0.25);
          float dashes = step(x, 0.09) * step(fract(vRoad.y / 9.0), 0.35);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75), max(edge * step(vKind, 1.5), dashes) * close);
          // From afar a highway has a light stripe down the middle.
          if (vKind < 0.5) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.66, 0.4), step(x, vRoad.z * 0.3) * smoothstep(3.0, 8.0, pixel));
        }`);
  };
  const mesh = new Mesh(strips(roads), mat);
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

/** Both ends of every piece. */
function pairs(lines: number[][], y: number): Float32Array {
  const out: number[] = [];
  for (const l of lines) for (let i = 2; i < l.length; i += 2) out.push(l[i - 2], y, l[i - 1], l[i], y, l[i + 1]);
  return new Float32Array(out);
}

/** Four corners for every piece, still on its middle line; the shader moves them apart. */
function strips(roads: Roads): BufferGeometry {
  const n = roads.reduce((a, r) => a + r.lines.reduce((b, l) => b + l.length / 2 - 1, 0), 0);
  const pos = new Float32Array(n * 12);
  const up = new Float32Array(n * 12);
  const side = new Float32Array(n * 8);
  // Which side, which end, half the width, and metres along.
  const road = new Float32Array(n * 16);
  const kinds = new Float32Array(n * 4);
  const index = new Uint32Array(n * 6);
  let v = 0;
  let f = 0;
  for (const { kind, half, lines } of roads)
    for (const l of lines) {
      let along = 0;
      for (let i = 2; i < l.length; i += 2) {
        const [dx, dz] = [l[i] - l[i - 2], l[i + 1] - l[i - 1]];
        const long = Math.hypot(dx, dz) || 1;
        for (const [k, s, e] of [[0, 1, -1], [1, -1, -1], [2, 1, 1], [3, -1, 1]]) {
          const at = e < 0 ? i - 2 : i;
          pos.set([l[at], 0, l[at + 1]], (v + k) * 3);
          up[(v + k) * 3 + 1] = 1;
          side.set([(-dz / long) * s, (dx / long) * s], (v + k) * 2);
          road.set([s, e, half, e < 0 ? along : along + long], (v + k) * 4);
          kinds[v + k] = kind;
        }
        index.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], f);
        v += 4;
        f += 6;
        along += long;
      }
    }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("normal", new BufferAttribute(up, 3));
  g.setAttribute("aSide", new BufferAttribute(side, 2));
  g.setAttribute("aRoad", new BufferAttribute(road, 4));
  g.setAttribute("aKind", new BufferAttribute(kinds, 1));
  return g.setIndex(new BufferAttribute(index, 1));
}
