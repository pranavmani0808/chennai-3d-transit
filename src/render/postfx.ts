import { DepthTexture, FloatType, HalfFloatType, Matrix4, ShaderMaterial, Vector2, Vector3, Vector4, WebGLRenderTarget, type PerspectiveCamera, type Scene, type WebGLRenderer } from "three";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import type { Env } from "./env.ts";

/**
 * One pass between the scene and bloom. It always drops NaN and Inf pixels, which
 * bloom would smear into a black screen. With LENS it also adds screen-space
 * reflections on wet ground and blurs along the camera's movement.
 */
const FRAG = /* glsl */ `
uniform sampler2D tScene, tDepth;
uniform mat4 uFromClip, uToClip, uWasClip;
uniform vec3 uEye;
uniform vec4 uSharp;
uniform float uWet, uShutter;
varying vec2 vUv;

vec3 scene(vec2 uv) {
  vec4 c = texture2D(tScene, uv);
  return any(isnan(c)) || any(isinf(c)) ? vec3(0.0) : clamp(c.rgb, 0.0, 40.0);
}
#ifdef LENS
vec3 world(vec2 uv, float depth) {
  vec4 p = uFromClip * vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float dice(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec3 reflection(vec3 at, vec3 ray, vec3 base) {
  float step = 0.7;
  vec3 p = at + ray * 0.3;
  p += ray * step * dice(gl_FragCoord.xy);
  for (int i = 0; i < 22; i++) {
    p += ray * step;
    step *= 1.22;
    vec4 c = uToClip * vec4(p, 1.0);
    if (c.w <= 0.0) break;
    vec2 uv = c.xy / c.w * 0.5 + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) break;
    vec3 hit = world(uv, texture2D(tDepth, uv).x);
    float behind = distance(uEye, p) - distance(uEye, hit);
    if (behind > 0.0 && behind < step * 1.6 + 0.4 && hit.y > at.y + 0.25) {
      vec2 edge = smoothstep(vec2(0.0), vec2(0.12), uv) * smoothstep(vec2(1.0), vec2(0.88), uv);
      return mix(base, scene(uv), edge.x * edge.y);
    }
  }
  return base;
}
#endif

void main() {
  vec3 col = scene(vUv);
  #ifdef LENS
  float depth = texture2D(tDepth, vUv).x;
  vec3 at = world(vUv, depth);
  vec3 view = normalize(at - uEye);
  // The street layers write no depth, so meet the ground plane by hand.
  float ground = view.y < -0.004 ? -uEye.y / view.y : 1e9;
  if (uWet > 0.02 && uEye.y > 0.5 && ground < 160.0 && ground < distance(uEye, at) + 0.15) {
    vec3 g = uEye + view * ground;
    float fres = 0.05 + 0.95 * pow(1.0 + view.y, 4.0);
    float puddle = 0.35 + 0.65 * smoothstep(0.3, 0.7, 0.5 + 0.5 * sin(g.x * 0.31 + sin(g.z * 0.23) * 2.0) * sin(g.z * 0.27));
    vec3 ray = normalize(vec3(view.x, -view.y, view.z) + 0.02 * (dice(vUv + g.xz) - 0.5));
    col = mix(col, reflection(g, ray, col), clamp(fres * puddle * uWet * smoothstep(160.0, 60.0, ground), 0.0, 0.85));
  }
  vec4 was = uWasClip * vec4(at, 1.0);
  vec2 move = (vUv - (was.xy / was.w * 0.5 + 0.5)) * uShutter;
  // The train being followed stays sharp while the city streams past.
  move *= smoothstep(uSharp.w, uSharp.w * 1.4, distance(at, uSharp.xyz));
  move *= min(1.0, 0.035 / max(length(move), 1e-5));
  if (length(move) > 0.0008) {
    float jitter = dice(gl_FragCoord.xy) - 0.5;
    for (int i = 1; i < 8; i++) col += scene(clamp(vUv - move * ((float(i) + jitter) / 7.0), 0.0, 1.0));
    col /= 8.0;
  }
  #endif
  gl_FragColor = vec4(col, 1.0);
}`;

export class PostFx {
  /** Centre and radius of what motion blur leaves sharp. */
  readonly sharp = new Vector4(0, 0, 0, 0);
  private readonly renderer: WebGLRenderer;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private readonly target: WebGLRenderTarget;
  private readonly clean: WebGLRenderTarget;
  private readonly lens: ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly bloom = new UnrealBloomPass(new Vector2(256, 256), 0.2, 0.5, 1);
  private readonly output = new OutputPass();
  private readonly wasView = new Matrix4();
  private fresh = true;

  constructor(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.target = new WebGLRenderTarget(4, 4, { type: HalfFloatType, samples: 2, depthTexture: new DepthTexture(4, 4, FloatType) });
    this.clean = new WebGLRenderTarget(4, 4, { type: HalfFloatType, depthBuffer: false });
    this.lens = new ShaderMaterial({
      uniforms: {
        tScene: { value: this.target.texture }, tDepth: { value: this.target.depthTexture },
        uFromClip: { value: new Matrix4() }, uToClip: { value: new Matrix4() }, uWasClip: { value: this.wasView },
        uEye: { value: new Vector3() }, uSharp: { value: this.sharp }, uWet: { value: 0 }, uShutter: { value: 0 },
      },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.lens);
    this.output.renderToScreen = true;
  }

  setLens(on: boolean): void {
    this.lens.defines = on ? { LENS: 1 } : {};
    this.lens.needsUpdate = true;
  }

  resize(w: number, h: number): void {
    this.target.setSize(w, h);
    this.clean.setSize(w, h);
    // Half-resolution bloom: the blur hides the difference. Any smaller and the glow spreads into a haze.
    this.bloom.setSize(w / 2, h / 2);
    this.output.setSize(w, h);
  }

  /** Forget the last view, so a jump cut isn't blurred. */
  cut(): void {
    this.fresh = true;
  }

  /** Any scene with smooth edges and no effects. */
  plain(scene: Scene, camera: PerspectiveCamera): void {
    const { renderer } = this;
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    this.output.render(renderer, this.target, this.target, 0, false);
    renderer.setRenderTarget(null);
  }

  render(dt: number, env: Env): void {
    const { renderer, camera, lens, bloom } = this;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, camera);
    const u = lens.uniforms;
    const to = (u.uToClip.value as Matrix4).multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    (u.uFromClip.value as Matrix4).copy(to).invert();
    (u.uEye.value as Vector3).copy(camera.position);
    u.uWet.value = env.underground ? 0 : env.rain;
    // A 180° shutter at 60 fps, whatever the frame rate.
    u.uShutter.value = this.fresh ? 0 : Math.min(1, 0.0083 / Math.max(dt, 0.004));
    renderer.setRenderTarget(this.clean);
    this.quad.render(renderer);
    this.wasView.copy(to);
    this.fresh = false;
    bloom.strength = 0.1 + Math.max(env.night, env.underground ? 0.5 : 0) * 0.35;
    bloom.render(renderer, this.clean, this.clean, dt, false);
    this.output.render(renderer, this.clean, this.clean, dt, false);
    renderer.setRenderTarget(null);
  }
}
