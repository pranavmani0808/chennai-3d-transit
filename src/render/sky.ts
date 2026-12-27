import { BackSide, Color, DirectionalLight, Fog, HemisphereLight, MathUtils, Mesh, Scene, ShaderMaterial, SphereGeometry, Vector3, type PerspectiveCamera } from "three";
import type { Env } from "./env.ts";

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = (projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.0)).xyww;
}`;

const FRAG = /* glsl */ `
uniform vec3 uTop, uHorizon, uGround, uSun, uSunColor;
uniform float uNight, uCloud, uTime;
varying vec3 vDir;
float h21(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
  return v;
}
void main() {
  vec3 d = normalize(vDir);
  vec3 col = mix(uHorizon, uTop, pow(clamp(d.y, 0.0, 1.0), 0.5));
  col = mix(col, uGround, smoothstep(0.0, -0.08, d.y));
  float s = max(dot(d, uSun), 0.0);
  col += uSunColor * (pow(s, 900.0) * 7.0 + pow(s, 14.0) * 0.25) * (1.0 - uCloud * 0.9);
  if (d.y > 0.0) {
    float n = fbm(d.xz / (d.y + 0.12) * 1.6 + uTime * vec2(0.004, 0.002));
    float cover = mix(0.6, 0.28, uCloud);
    float c = smoothstep(cover, cover + 0.28, n) * smoothstep(0.0, 0.25, d.y);
    col = mix(col, mix(mix(vec3(1.0), uHorizon, 0.4 + uCloud * 0.4), vec3(0.07, 0.09, 0.13), uNight * 0.93), c * (0.5 + uCloud * 0.4));
    vec2 sp = vec2(atan(d.z, d.x), asin(d.y)) * 260.0;
    float star = step(0.9965, h21(floor(sp))) * smoothstep(0.5, 0.0, length(fract(sp) - 0.5));
    col += vec3(0.85, 0.9, 1.0) * star * uNight * (1.0 - uCloud) * smoothstep(0.05, 0.3, d.y);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const C = {
  dayTop: new Color("#3f7fc0"), dayHorizon: new Color("#d3e0e6"),
  duskTop: new Color("#36507f"), duskHorizon: new Color("#f0a878"),
  nightTop: new Color("#04070e"), nightHorizon: new Color("#182236"),
  rainTop: new Color("#6d7985"), rainHorizon: new Color("#a5adb3"),
  dayGround: new Color("#a39f92"), nightGround: new Color("#0b0e14"),
  noonSun: new Color("#fff3e0"), lowSun: new Color("#ffae70"), moon: new Color("#9db3ff"),
  skyDay: new Color("#d6e7ff"), skyNight: new Color("#2b3d61"), earthDay: new Color("#968a77"), earthNight: new Color("#1a1713"),
};

/** Sky, sun or moon, fog and shadows, all from the hour of the day. */
export class Sky {
  readonly sun = new DirectionalLight("#ffffff", 3);
  private readonly hemi = new HemisphereLight("#d6e7ff", "#968a77", 1);
  private readonly fog = new Fog("#d3e0e6", 300, 5000);
  private readonly mat: ShaderMaterial;
  private readonly env: Env;
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly at = new Vector3();
  private shadowRadius = 0;

  constructor(scene: Scene, env: Env) {
    this.env = env;
    this.mat = new ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, side: BackSide, depthWrite: false, fog: false,
      uniforms: {
        uTop: { value: new Color() }, uHorizon: { value: new Color() }, uGround: { value: new Color() },
        uSun: { value: env.sunDirection }, uSunColor: { value: new Color() },
        uNight: env.uniforms.uNight, uCloud: { value: 0 }, uTime: env.uniforms.uTime,
      },
    });
    const dome = new Mesh(new SphereGeometry(1, 32, 16), this.mat);
    dome.frustumCulled = false;
    dome.renderOrder = -30;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.08;
    scene.fog = this.fog;
    scene.add(dome, this.hemi, this.sun, this.sun.target);
  }

  setShadows(size: number): void {
    this.sun.castShadow = size > 0;
    if (size > 0) this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  update(dt: number, hour: number, raining: boolean, camera: PerspectiveCamera): void {
    const { env, mat } = this;
    // Sun up at 6, overhead (tilted south) at 12, down at 18.
    const arc = ((hour - 6) / 12) * Math.PI;
    const height = Math.sin(arc);
    const night = 1 - MathUtils.smoothstep(height, -0.14, 0.16);
    const low = Math.max(0, 1 - Math.abs(height - 0.06) / 0.3) * (1 - night * 0.6);
    const ease = 1 - Math.exp(-dt * 2.5);
    env.rain += ((raining ? 1 : 0) - env.rain) * ease;
    env.cloud = env.rain;
    env.night += (night - env.night) * (1 - Math.exp(-dt * 6));
    env.uniforms.uNight.value = env.night;
    env.uniforms.uRain.value = env.rain;
    env.uniforms.uTime.value += dt;
    const n = env.night;
    const r = env.rain;
    if (height > -0.05) env.sunDirection.set(Math.cos(arc), Math.max(0.12, height * 0.95), 0.32).normalize();
    else env.sunDirection.set(0.35, 0.8, -0.45).normalize();

    const u = mat.uniforms;
    (u.uTop.value as Color).copy(C.dayTop).lerp(C.duskTop, low).lerp(C.rainTop, r).lerp(C.nightTop, n);
    (u.uHorizon.value as Color).copy(C.dayHorizon).lerp(C.duskHorizon, low * 0.8).lerp(C.rainHorizon, r).lerp(C.nightHorizon, n);
    (u.uGround.value as Color).copy(u.uHorizon.value as Color).lerp(n > 0.5 ? C.nightGround : C.dayGround, 0.3);
    (u.uSunColor.value as Color).copy(C.noonSun).lerp(C.lowSun, low).lerp(C.moon, n).multiplyScalar(1 - n * 0.75);
    u.uCloud.value = env.cloud;

    env.fogColor.copy(u.uHorizon.value as Color);
    this.fog.color.copy(env.fogColor);
    // Seen from high up the haze moves back, so the whole city stays visible.
    const lift = env.altitude * 5 + env.range * 1.6;
    this.fog.near = MathUtils.lerp(500, 80, r) + lift * MathUtils.lerp(0.9, 0.5, r);
    this.fog.far = MathUtils.lerp(5200, 1700, r) + lift * 3;

    this.sun.color.copy(C.noonSun).lerp(C.lowSun, low).lerp(C.moon, n);
    this.sun.intensity = MathUtils.lerp(MathUtils.lerp(3.1, 0.8, r), 0.45, n);
    this.hemi.intensity = MathUtils.lerp(MathUtils.lerp(1.15, 1.5, r), 0.7, n);
    this.hemi.color.copy(C.skyDay).lerp(C.skyNight, n);
    this.hemi.groundColor.copy(C.earthDay).lerp(C.earthNight, n);
    this.follow(camera);
  }

  /** Centre the shadow map on the view, moving in whole texels so edges don't crawl. */
  private follow(camera: PerspectiveCamera): void {
    const { sun, env } = this;
    const radius = 2 ** Math.ceil(Math.log2(MathUtils.clamp(env.range * 0.8, 90, 800)));
    if (radius !== this.shadowRadius) {
      this.shadowRadius = radius;
      const c = sun.shadow.camera;
      c.left = c.bottom = -radius;
      c.right = c.top = radius;
      c.near = 1;
      c.far = radius * 2 + 1200;
      c.updateProjectionMatrix();
    }
    const dir = env.sunDirection;
    const texel = (radius * 2) / sun.shadow.mapSize.x;
    this.right.set(0, 1, 0).cross(dir).normalize();
    this.up.copy(dir).cross(this.right);
    this.at.copy(env.range > 700 ? env.focus : this.at.copy(camera.position).lerp(env.focus, 0.8).setY(0));
    const a = Math.round(this.at.dot(this.right) / texel) * texel;
    const b = Math.round(this.at.dot(this.up) / texel) * texel;
    const c = this.at.dot(dir);
    this.at.copy(this.right).multiplyScalar(a).addScaledVector(this.up, b).addScaledVector(dir, c);
    sun.target.position.copy(this.at);
    sun.position.copy(this.at).addScaledVector(dir, radius + 600);
    sun.target.updateMatrixWorld();
  }
}
