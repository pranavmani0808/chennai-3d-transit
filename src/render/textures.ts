import { CanvasTexture, NoColorSpace, RepeatWrapping, type Texture } from "three";

/** A normal map from a texture's brightness (Sobel filter; brighter is higher). */
export function sobelNormal(source: Texture, strength = 2): Texture {
  const img = source.image as HTMLCanvasElement;
  const { width: w, height: h } = img;
  const src = img.getContext("2d")!.getImageData(0, 0, w, h).data;
  const out = new ImageData(w, h);
  const at = (x: number, y: number) => src[(((y + h) % h) * w + ((x + w) % w)) * 4 + 1] / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const [nx, ny] = [-gx * strength, gy * strength];
      const l = Math.hypot(nx, ny, 1);
      out.data.set([(nx / l + 1) * 127.5, (ny / l + 1) * 127.5, (1 / l + 1) * 127.5, 255], (y * w + x) * 4);
    }
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.putImageData(out, 0, 0);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = NoColorSpace;
  return t;
}
