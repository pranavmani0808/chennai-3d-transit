import { HalfFloatType, Matrix4, NearestFilter, PlaneGeometry, RepeatWrapping, ShaderMaterial, Vector4, WebGLRenderTarget, type MeshStandardMaterial, type PerspectiveCamera, type Scene, type WebGLRenderer } from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import type { Env } from "./env.ts";

/** Objects on this layer appear in the planar reflection: trains, stations, viaducts and the sky. */
export const MIRROR_LAYER = 1;
const RIPPLES = 256;
/** One tile of the ripple simulation covers this many metres. */
const RIPPLE_M = 28;

/**
 * Water that moves and reflects. A small fluid simulation (the shallow-water wave
 * equation on a height field) makes ripples where drops land; lakes and wet streets
 * bend a planar reflection by its slope.
 */
export class Wet {
  private readonly env: Env;
  private readonly reflector: Reflector;
  private readonly toLocal = new Matrix4();
  private a: WebGLRenderTarget;
  private b: WebGLRenderTarget;
  private readonly wave: ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly uniforms = {
    uMirror: { value: null as unknown },
    uMirrorM: { value: new Matrix4() },
    uRipple: { value: null as unknown },
    uMirrorOn: { value: 0 },
    uWet: { value: 0 },
  };
  private carry = 0;

  constructor(env: Env) {
    this.env = env;
    this.reflector = new Reflector(new PlaneGeometry(1, 1), { textureWidth: 1024, textureHeight: 512, multisample: 0, clipBias: 0 });
    this.reflector.rotation.x = -Math.PI / 2;
    this.reflector.updateMatrixWorld();
    this.toLocal.copy(this.reflector.matrixWorld).invert();
    const target = () => {
      const t = new WebGLRenderTarget(RIPPLES, RIPPLES, { type: HalfFloatType, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false });
      t.texture.wrapS = t.texture.wrapT = RepeatWrapping;
      return t;
    };
    this.a = target();
    this.b = target();
    this.wave = new ShaderMaterial({
      uniforms: { uPrev: { value: null }, uDrops: { value: [new Vector4(), new Vector4(), new Vector4(), new Vector4()] } },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `uniform sampler2D uPrev; uniform vec4 uDrops[4]; varying vec2 vUv;
        void main() {
          const float px = 1.0 / ${RIPPLES}.0;
          vec2 c = texture2D(uPrev, vUv).xy; // height, velocity
          float around = texture2D(uPrev, vUv + vec2(px, 0.0)).x + texture2D(uPrev, vUv - vec2(px, 0.0)).x
                       + texture2D(uPrev, vUv + vec2(0.0, px)).x + texture2D(uPrev, vUv - vec2(0.0, px)).x;
          float v = (c.y + (around * 0.25 - c.x) * 1.1) * 0.985;
          float h = (c.x + v) * 0.998;
          for (int i = 0; i < 4; i++) {
            vec2 d = abs(vUv - uDrops[i].xy);
            d = min(d, 1.0 - d);
            h -= uDrops[i].w * exp(-dot(d, d) * uDrops[i].z);
          }
          gl_FragColor = vec4(clamp(h, -1.0, 1.0), clamp(v, -1.0, 1.0), 0.0, 1.0);
        }`,
    });
    this.quad = new FullScreenQuad(this.wave);
  }

  /** Give a ground-level material reflections. `lake` is always wet; streets only in rain. */
  apply(mat: MeshStandardMaterial, lake: boolean): void {
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms, { uTime: this.env.uniforms.uTime });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform mat4 uMirrorM; varying vec4 vMirror; varying vec3 vAt;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvec4 wetAt = modelMatrix * vec4(transformed, 1.0); vAt = wetAt.xyz; vMirror = uMirrorM * wetAt;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D uMirror, uRipple; uniform float uWet, uMirrorOn, uTime; varying vec4 vMirror; varying vec3 vAt;")
        .replace(
          "#include <opaque_fragment>",
          `{
            float wet = ${lake ? "1.0" : "uWet * smoothstep(0.25, 0.75, 0.5 + 0.5 * sin(vAt.x * 0.21 + sin(vAt.z * 0.13) * 2.0) * sin(vAt.z * 0.17)) * 0.75 + uWet * 0.2"};
            float far = distance(cameraPosition, vAt);
            const float px = 1.0 / ${RIPPLES}.0;
            vec2 ru = vAt.xz / ${RIPPLE_M}.0;
            float h = texture2D(uRipple, ru).x;
            vec2 slope = vec2(texture2D(uRipple, ru + vec2(px, 0.0)).x - h, texture2D(uRipple, ru + vec2(0.0, px)).x - h) * exp(-far * 0.012);
            ${lake ? "slope += 0.02 * vec2(sin(vAt.x * 0.35 + uTime * 1.1 + sin(vAt.z * 0.2)), cos(vAt.z * 0.4 - uTime * 0.9 + sin(vAt.x * 0.17))) * exp(-far * 0.0012);" : ""}
            vec3 eye = normalize(cameraPosition - vAt);
            float fres = 0.04 + 0.96 * pow(1.0 - clamp(eye.y, 0.0, 1.0), 4.0);
            vec2 muv = vMirror.xy / max(vMirror.w, 1e-4) + slope * 0.9;
            vec3 seen = mix(${lake ? "fogColor" : "fogColor * 0.8"}, texture2D(uMirror, clamp(muv, 0.0, 1.0)).rgb, uMirrorOn);
            outgoingLight = mix(outgoingLight, seen, clamp(wet * fres * 1.15, 0.0, 0.92));
            outgoingLight += wet * max(0.0, slope.x + slope.y) * 0.35 * fogColor;
          }
          #include <opaque_fragment>`,
        );
    };
    mat.customProgramCacheKey = () => (lake ? "lake" : "wet-street");
  }

  /** Draw one reflection, so its effects are ready. */
  warm(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera): void {
    const { env } = this;
    const was = env.altitude;
    env.altitude = 0;
    this.uniforms.uMirrorOn.value = 1;
    this.update(1 / 60, renderer, scene, camera, true, true);
    this.uniforms.uMirrorOn.value = 0;
    env.altitude = was;
  }

  /** Step the ripples and draw the mirrored scene. Call before the main render. */
  update(dt: number, renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, mirror: boolean, water: boolean): void {
    const { env } = this;
    this.uniforms.uWet.value = env.rain;
    const near = env.altitude < 350 && !env.underground;
    if (near) {
      this.carry = Math.min(this.carry + dt, 0.05);
      const was = renderer.getRenderTarget();
      while (this.carry >= 1 / 60) {
        this.carry -= 1 / 60;
        const drops = this.wave.uniforms.uDrops.value as Vector4[];
        for (const d of drops) d.set(Math.random(), Math.random(), 9000 + Math.random() * 12000, Math.random() < 0.06 + env.rain ? 0.25 + env.rain * 0.3 : 0);
        this.wave.uniforms.uPrev.value = this.a.texture;
        renderer.setRenderTarget(this.b);
        this.quad.render(renderer);
        [this.a, this.b] = [this.b, this.a];
      }
      renderer.setRenderTarget(was);
    }
    this.uniforms.uRipple.value = this.a.texture;
    // Drawing the scene twice is dear, so only where something wet shows it.
    const want = mirror && near && (water || env.rain > 0.02) ? 1 : 0;
    const shown = this.uniforms.uMirrorOn;
    shown.value = near ? shown.value + Math.sign(want - shown.value) * Math.min(Math.abs(want - shown.value), dt * 2) : 0;
    const on = shown.value > 0;
    this.uniforms.uMirror.value = this.reflector.getRenderTarget().texture;
    if (!on) return;
    // Reflector draws the mirrored view when asked to render; nothing here is drawn on screen itself.
    const mirrorView = this.reflector as unknown as {
      getReflectionCamera(c: PerspectiveCamera): PerspectiveCamera;
      onBeforeRender(r: WebGLRenderer, s: Scene, c: PerspectiveCamera): void;
    };
    mirrorView.getReflectionCamera(camera).layers.set(MIRROR_LAYER);
    mirrorView.onBeforeRender(renderer, scene, camera);
    const m = (this.reflector.material as ShaderMaterial).uniforms.textureMatrix.value as Matrix4;
    this.uniforms.uMirrorM.value.multiplyMatrices(m, this.toLocal);
  }
}

