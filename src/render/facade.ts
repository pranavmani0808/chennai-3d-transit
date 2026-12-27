import { CanvasTexture, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace } from "three";
import type { Env } from "./env.ts";
import { sobelNormal } from "./textures.ts";

/** One window bay and one floor, in metres. */
const BAY = 3.4;
const FLOOR = 3.3;

/** Four bays by four floors of plain white wall with recessed windows, sills and floor lines. */
function facadeTexture(): CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#f4f3ef";
  ctx.fillRect(0, 0, S, S);
  const u = S / 4;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = "#e0dfda";
    ctx.fillRect(0, i * u, S, 3);
    for (let j = 0; j < 4; j++) {
      const wide = (i * 3 + j) % 4 === 0;
      const [x, w] = wide ? [j * u + 9, 46] : [j * u + 15, 34];
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x - 3, i * u + 49, w + 6, 4);
      ctx.fillStyle = "#b9c1c8";
      ctx.fillRect(x, i * u + 17, w, 32);
      ctx.fillStyle = "#d5dade";
      ctx.fillRect(x + w / 2 - 1, i * u + 17, 2, 32);
    }
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

let shared: { map: CanvasTexture; normal: ReturnType<typeof sobelNormal> } | null = null;

/**
 * Plain white blocks whose walls are tiled in metres, with windows lit at random after dark.
 * `boxes`: unit boxes scaled per instance; otherwise merged footprints with an `aFacade` attribute.
 */
export function blockMaterial(env: Env, boxes: boolean): MeshStandardMaterial {
  if (!shared) {
    const map = facadeTexture();
    shared = { map, normal: sobelNormal(map, 1.6) };
  }
  const mat = new MeshStandardMaterial({ map: shared.map, normalMap: shared.normal, roughness: 0.82 });
  // The instance matrix is read by hand, because box walls need its scale.
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = env.uniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${boxes ? "" : "attribute vec4 aFacade; attribute float aSeed;"}\nvarying vec3 vWall; varying float vSeed;`)
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
        ${
          boxes
            ? `vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vec2 at = instanceMatrix[3].xz;
        float roof = step(0.5, normal.y);
        vec2 metres = roof > 0.5 ? position.xz * size.xz : vec2(uv.x * (abs(normal.x) > 0.5 ? size.z : size.x), position.y * size.y);
        vSeed = fract(sin(dot(floor(at), vec2(12.9898, 78.233))) * 43758.5453);`
            : `float roof = step(0.5, normal.y);
        vec2 metres = roof > 0.5 ? position.xz : aFacade.xy;
        vSeed = aSeed;`
        }
        vWall = vec3(metres, roof);
        // Roof UVs keep varying too: constant ones make the normal map divide by zero.
        vec2 tiled = metres / vec2(${(BAY * 4).toFixed(1)}, ${(FLOOR * 4).toFixed(1)});
        vMapUv = tiled;
        vNormalMapUv = tiled;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight; varying vec3 vWall; varying float vSeed;")
      .replace(
        "#include <map_fragment>",
        `vec3 wallTone = mix(vec3(0.93, 0.925, 0.91), vec3(1.0), floor(vSeed * 5.0) / 4.0);
        float isRoof = step(0.5, vWall.z);
        diffuseColor.rgb *= mix(texture2D(map, vMapUv).rgb, vec3(0.9, 0.895, 0.88), isRoof) * wallTone;
        // Ambient occlusion where walls meet the street.
        diffuseColor.rgb *= mix(mix(0.62, 1.0, smoothstep(0.0, 7.0, vWall.y)), 1.0, isRoof);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `vec3 flatNormal = normal;
        #include <normal_fragment_maps>
        normal = isRoof > 0.5 ? flatNormal : normal;`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `vec2 cell = vWall.xy / vec2(${BAY.toFixed(1)}, ${FLOOR.toFixed(1)});
        vec2 in01 = fract(cell);
        float pane = step(0.2, in01.x) * step(in01.x, 0.8) * step(0.25, in01.y) * step(in01.y, 0.74) * (1.0 - isRoof);
        float dice = fract(sin(dot(floor(cell) + floor(vSeed * 991.0), vec2(127.1, 311.7))) * 43758.5453);
        // Far off, windows are smaller than a pixel: fade to their average instead of sparkling.
        float blur = clamp(max(fwidth(cell.x), fwidth(cell.y)) * 1.6 - 0.3, 0.0, 1.0);
        float lit = mix(pane * step(0.66, dice), 0.22 * (1.0 - isRoof) + 0.035 * isRoof, blur);
        vec3 lamp = mix(vec3(1.0, 0.72, 0.4), vec3(0.8, 0.9, 1.0), step(0.93, dice) * (1.0 - blur));
        totalEmissiveRadiance += lamp * lit * uNight * (0.7 + dice * 0.9);`,
      );
  };
  mat.customProgramCacheKey = () => `block-${boxes}`;
  return mat;
}
