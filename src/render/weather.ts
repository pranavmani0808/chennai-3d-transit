import { AdditiveBlending, BufferAttribute, BufferGeometry, Group, LineSegments, Points, ShaderMaterial, Vector3 } from "three";
import { mulberry32 } from "../vendor/cm3d/utils/random.ts";
import type { Env } from "./env.ts";

const BOX = 90;
const HEIGHT = 50;

/** GPU particles: falling streaks around the camera, and splashes where they land. */
export class Rain {
  readonly group = new Group();
  private readonly streaks: LineSegments<BufferGeometry, ShaderMaterial>;
  private readonly splashes: Points<BufferGeometry, ShaderMaterial>;
  private readonly uniforms;

  constructor(env: Env, max: number) {
    this.uniforms = { uTime: env.uniforms.uTime, uCam: { value: new Vector3() }, uRain: env.uniforms.uRain, uNight: env.uniforms.uNight };
    const rng = mulberry32(31);
    const drops = new Float32Array(max * 6);
    const ends = new Float32Array(max * 2);
    for (let i = 0; i < max; i++) {
      const d = [rng() * BOX, rng() * HEIGHT, rng() * BOX];
      drops.set([...d, ...d], i * 6);
      ends[i * 2 + 1] = 1;
    }
    const wrap = `mod(position.xz - uCam.xz + ${BOX / 2}.0, ${BOX}.0) - ${BOX / 2}.0`;
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(drops, 3));
    g.setAttribute("aEnd", new BufferAttribute(ends, 1));
    this.streaks = new LineSegments(g, new ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false,
      vertexShader: `attribute float aEnd; uniform float uTime; uniform vec3 uCam; varying float vA;
        void main() {
          vec3 w = vec3(0.0, uCam.y - ${HEIGHT * 0.45} + mod(position.y - uTime * 19.0, ${HEIGHT}.0), 0.0);
          w.xz = uCam.xz + ${wrap};
          w += aEnd * vec3(0.1, -0.7, 0.0);
          vA = (1.0 - aEnd) * smoothstep(${BOX / 2}.0, 8.0, distance(w.xz, uCam.xz)) * step(0.0, w.y);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: "uniform float uRain; uniform float uNight; varying float vA; void main() { gl_FragColor = vec4(mix(vec3(0.85, 0.9, 0.95), vec3(0.45, 0.5, 0.6), uNight), vA * uRain * 0.42); }",
    }));
    const n = Math.floor(max / 3);
    const s = new BufferGeometry();
    s.setAttribute("position", new BufferAttribute(drops.slice(0, n * 3), 3));
    this.splashes = new Points(s, new ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending: AdditiveBlending,
      vertexShader: `uniform float uTime; uniform vec3 uCam; varying float vAge;
        void main() {
          vAge = fract(uTime * 2.2 + position.y);
          vec3 w = vec3(0.0, 0.06 + vAge * 0.12, 0.0);
          w.xz = uCam.xz + ${wrap};
          vec4 p = viewMatrix * vec4(w, 1.0);
          gl_Position = projectionMatrix * p;
          gl_PointSize = clamp((30.0 + 90.0 * vAge) / -p.z, 0.0, 16.0);
        }`,
      fragmentShader: `uniform float uRain; varying float vAge;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float ring = smoothstep(0.25, 0.0, abs(r - 0.7));
          gl_FragColor = vec4(vec3(0.7, 0.78, 0.85), ring * (1.0 - vAge) * uRain * 0.35);
        }`,
    }));
    this.streaks.frustumCulled = this.splashes.frustumCulled = false;
    this.streaks.renderOrder = this.splashes.renderOrder = 10;
    this.group.add(this.streaks, this.splashes);
  }

  setCount(n: number): void {
    this.streaks.geometry.setDrawRange(0, n * 2);
    this.splashes.geometry.setDrawRange(0, Math.floor(n / 3));
  }

  update(env: Env, eye: Vector3): void {
    this.group.visible = env.rain > 0.01 && !env.underground;
    this.splashes.visible = eye.y < 60;
    this.uniforms.uCam.value.copy(eye);
  }
}
