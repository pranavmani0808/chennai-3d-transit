import type { InstancedMesh, Object3D } from "three";

/** Repeated things all over the city, such as piers and stations: the graphics card would go through every one of them for each picture. */
interface Crowd {
  mesh: InstancedMesh;
  all: Float32Array;
}

/** Keeps in each crowd only those that can be on the screen. */
export class Crowds {
  private readonly crowds: Crowd[] = [];
  private last = { x: Infinity, z: 0, reach: 0 };

  constructor(...groups: Object3D[]) {
    for (const g of groups)
      g.traverse((o) => {
        const mesh = o as InstancedMesh;
        if (!mesh.isInstancedMesh || mesh.count < 4 || mesh.instanceColor) return;
        // The sphere around all of them was made for skipping the whole crowd, and stays right for a part.
        if (!mesh.boundingSphere) mesh.computeBoundingSphere();
        this.crowds.push({ mesh, all: (mesh.instanceMatrix.array as Float32Array).slice(0, mesh.count * 16) });
      });
  }

  /** `reach` is how far from (x, z) something can still be seen (m). */
  update(x: number, z: number, reach: number): void {
    const { last } = this;
    // They are chosen with room to spare, so that it need not be done again for every picture.
    if (Math.hypot(x - last.x, z - last.z) < last.reach * 0.1 && reach < last.reach && reach > last.reach * 0.6) return;
    this.last = { x, z, reach: reach * 1.15 };
    for (const { mesh, all } of this.crowds) {
      const to = mesh.instanceMatrix.array as Float32Array;
      let n = 0;
      for (let i = 0; i < all.length; i += 16) if (Math.hypot(all[i + 12] - x, all[i + 14] - z) < reach * 1.3) to.set(all.subarray(i, i + 16), 16 * n++);
      if (n !== mesh.count || n) mesh.instanceMatrix.needsUpdate = true;
      mesh.count = n;
    }
  }
}

/** How far from below the camera the farthest ground on the screen is (m): `pitch` from straight down, both angles in radians. */
export function horizon(height: number, pitch: number, fov: number, aspect: number): number {
  const up = Math.min(pitch + fov / 2, 1.5);
  // The corners are farther than the middle of the edge.
  return height * Math.hypot(Math.tan(up), (Math.tan(fov / 2) * aspect) / Math.cos(up)) + 200;
}
