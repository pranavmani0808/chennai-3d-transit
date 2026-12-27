import { BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, Group, InstancedBufferAttribute, Matrix4, Mesh, MeshStandardMaterial, Points, PointsMaterial, type Material } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { stationsOf, type Future, type Section } from "../sim/future.ts";
import type { Station } from "../sim/network.ts";
import { PIER, VIADUCT } from "../vendor/cm3d/three/layout.ts";
import { chunkRanges, composeMatrix, rectProfile, sweepProfile } from "../vendor/cm3d/utils/geometry.ts";
import { FLAT, type Env } from "./env.ts";
import { instances, PLATFORM_LENGTH } from "./track.ts";
import { disc } from "./trains.ts";

const CHUNK = 4000;
const PIER_EVERY = 30;
/** Below this rail height the line is shown as a band on the street. */
const LOWEST = 3;
/** Seconds for a section to build up along its length. */
const BUILD = 2.2;

interface Part {
  section: Section;
  /** How much of the section stands, from 0 to 1. */
  built: number;
  /** Distance along the line up to which it is open (m). */
  front: { value: number };
  moving: { value: number };
  open: Line2;
  waiting: Line2;
  pieces: number;
}

/** The Phase 2 lines: see-through while not open, solid in the line's colour once the slider reaches them. */
export class FutureLines {
  readonly group = new Group();
  private readonly parts: Part[];
  private readonly dots: Points<BufferGeometry, PointsMaterial>;
  private readonly calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private at = 0;

  constructor(data: Future, env: Env) {
    this.parts = data.sections.map((s) => this.build(s, env));
    const all = stationsOf(data);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(all.flatMap((s) => [s.x, Math.max(1, s.rail + 5), s.z])), 3));
    this.dots = new Points(g, new PointsMaterial({ size: 7, sizeAttenuation: false, map: disc(), alphaTest: 0.3, color: "#ffffff", transparent: true, depthTest: false, fog: false }));
    this.dots.renderOrder = 16;
    this.dots.frustumCulled = false;
    this.group.add(this.dots);
  }

  private build(section: Section, env: Env): Part {
    const { line, a, b } = section;
    const { alignment, profile } = line;
    const colour = new Color(line.colour);
    const front = { value: a };
    const moving = { value: 0 };
    const mats = [false, true].map((flat) => {
      const mat = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.8, side: DoubleSide, ...(flat && { depthTest: false, depthWrite: false }) });
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { uFront: front, uMoving: moving, uLine: { value: colour }, uNight: env.uniforms.uNight });
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\n#ifdef USE_INSTANCING\nattribute float aAlong;\n#endif\nvarying float vAlong;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\n#ifdef USE_INSTANCING\nvAlong = aAlong;\n#else\nvAlong = uv.x;\n#endif");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying float vAlong; uniform float uFront, uMoving, uNight; uniform vec3 uLine;")
          .replace("#include <color_fragment>", `#include <color_fragment>
            bool standing = vAlong < uFront;
            // Not open yet: every other pixel, so the city shows through without the cost of blending.
            if (!standing && mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 2.0) < 0.5) discard;
            diffuseColor.rgb = standing ? mix(vec3(0.45), uLine, 0.9) : mix(vec3(0.6), uLine, 0.4);`)
          .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
            totalEmissiveRadiance += uLine * (uMoving * 1.6 * exp(-abs(vAlong - uFront) / 90.0) + uNight * (standing ? 0.3 : 0.1));`);
      };
      mat.customProgramCacheKey = () => "future";
      return mat;
    });
    const [solid, painted] = mats;
    const add = (g: BufferGeometry, m: Material, order = 0) => {
      const mesh = new Mesh(g, m);
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = order;
      mesh.castShadow = m === solid;
      this.group.add(mesh);
    };
    const uv = { uPerMetre: 1, heightAt: profile.railAt };
    for (const [high, p, q] of spans(profile.railAt, a, b))
      for (const [c, d] of chunkRanges(p, q, CHUNK))
        if (high) add(sweepProfile(alignment, c, d, 15, rectProfile(-VIADUCT.halfWidth, VIADUCT.halfWidth, VIADUCT.girderBottom, VIADUCT.deckTop), { ...uv, closed: true }), solid);
        else add(sweepProfile(alignment, c, d, 20, [{ l: 7, y: 0 }, { l: -7, y: 0 }], { uPerMetre: 1 }), painted, FLAT.tunnel + 0.7);

    const along = (geo: BufferGeometry, list: { d: number; m: Matrix4 }[]) => {
      if (!list.length) return;
      const g = geo.clone().setAttribute("aAlong", new InstancedBufferAttribute(new Float32Array(list.map((x) => x.d)), 1));
      this.group.add(instances(g, solid, list.map((x) => x.m), true));
    };
    const here = (s: Station) => s.d >= a - 1 && s.d <= b + 1;
    const piers = [];
    for (let d = a + PIER_EVERY / 2; d < b; d += PIER_EVERY) {
      const top = profile.railAt(d) + VIADUCT.girderBottom;
      if (top < 1) continue;
      const p = alignment.point(d);
      piers.push({ d, m: composeMatrix(new Matrix4(), p.x, 0, p.z, alignment.heading(d), 1, top, 1) });
    }
    along(new CylinderGeometry(PIER.width / 2, PIER.width / 2, 1, 8, 1, true).translate(0, 0.5, 0), piers);
    // Simple stations: two platforms and a canopy. The real designs are not published in the map data.
    const stops = line.stations.filter((s) => here(s) && !s.underground).map((s) => ({ d: s.d, m: composeMatrix(new Matrix4(), s.x, s.rail, s.z, alignment.heading(s.d)) }));
    const box = (w: number, h: number, l: number, y: number, z: number) => new BoxGeometry(w, h, l).translate(0, y, z);
    along(mergeGeometries([box(PLATFORM_LENGTH, 1.6, 4.4, 0.3, 7), box(PLATFORM_LENGTH, 1.6, 4.4, 0.3, -7), box(PLATFORM_LENGTH, 0.5, 20, 7.5, 0), ...[-36, -12, 12, 36].flatMap((x) => [8.6, -8.6].map((z) => box(0.6, 6.4, 0.6, 4.2, z).translate(x, 0, 0)))])!, stops);
    // Underground: a block on the street over the station.
    along(new BoxGeometry(60, 1.2, 16).translate(0, 0.6, 0), line.stations.filter((s) => here(s) && s.underground).map((s) => ({ d: s.d, m: composeMatrix(new Matrix4(), s.x, 0, s.z, alignment.heading(s.d)) })));

    // From afar: a dashed line, and a solid one that grows over it.
    const route: number[] = [];
    for (let d = a; ; d = Math.min(b, d + 60)) {
      const p = alignment.point(d);
      route.push(p.x, Math.max(1, profile.railAt(d) + 5), p.z);
      if (d >= b) break;
    }
    const far = (dashed: boolean) => {
      const l = new Line2(new LineGeometry().setPositions(route), new LineMaterial({ color: line.colour, linewidth: dashed ? 3 : 5, dashed, dashSize: 320, gapSize: 240, transparent: true, depthTest: false, depthWrite: false }));
      if (dashed) l.computeLineDistances();
      l.renderOrder = dashed ? 13 : 14;
      l.frustumCulled = false;
      this.group.add(l);
      return l;
    };
    return { section, built: 0, front, moving, open: far(false), waiting: far(true), pieces: route.length / 3 - 1 };
  }

  setStep(at: number): void {
    this.at = at;
  }

  update(dt: number, env: Env): void {
    if (env.underground) return;
    const far = Math.min(1, Math.max(0, (env.range - 1200) / 2500));
    this.dots.material.opacity = far;
    // Higher up they would run into each other.
    this.dots.visible = far > 0 && env.range < 30_000;
    for (const p of this.parts) {
      const want = p.section.opens <= this.at ? 1 : 0;
      const step = this.calm ? 1 : dt / BUILD;
      p.moving.value = p.built === want ? 0 : 1;
      p.built += Math.max(-step * 2, Math.min(step, want - p.built));
      p.front.value = p.built <= 0 ? -1e9 : p.built >= 1 ? 1e9 : p.section.a + (p.section.b - p.section.a) * p.built;
      p.open.geometry.instanceCount = Math.ceil(p.pieces * p.built);
      p.open.material.opacity = far;
      p.waiting.material.opacity = far * 0.9;
      p.open.visible = far > 0 && p.built > 0;
      p.waiting.visible = far > 0 && p.built < 1;
    }
  }
}

/** Stretches of the section on a viaduct, and those at or below the street. */
function spans(railAt: (d: number) => number, a: number, b: number): [boolean, number, number][] {
  const out: [boolean, number, number][] = [];
  for (let d = a; d < b; d += 10) {
    const high = railAt(d) >= LOWEST;
    const last = out[out.length - 1];
    if (last?.[0] === high) last[2] = Math.min(b, d + 10);
    else out.push([high, d, Math.min(b, d + 10)]);
  }
  return out;
}
