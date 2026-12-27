"""Bake soft shading (ambient occlusion) for the coaches and stations with Blender's Cycles.

Run `npm run bake`. Needs Blender's Python module (pip install bpy).
Reads data-cache/bake/, writes public/data/bake.bin (one byte per vertex) and bake.json.
"""
import json
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data-cache" / "bake"
OUT = ROOT / "public" / "data"
SAMPLES = 96
PULL = 0.3  # m: sample this far inside each corner, clear of touching boxes
LIFT = 0.01  # m: and just off the surface


def add(name, verts):
    mesh = bpy.data.meshes.new(name)
    n = len(verts)
    mesh.vertices.add(n)
    mesh.vertices.foreach_set("co", verts.astype(np.float32).ravel())
    mesh.loops.add(n)
    mesh.loops.foreach_set("vertex_index", np.arange(n, dtype=np.int32))
    mesh.polygons.add(n // 3)
    mesh.polygons.foreach_set("loop_start", np.arange(0, n, 3, dtype=np.int32))
    mesh.update(calc_edges=True)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def probes(tri):
    """The same triangles, corners pulled in and lifted off the surface."""
    t = tri.reshape(-1, 3, 3)
    mid = t.mean(axis=1, keepdims=True)
    to = mid - t
    dist = np.linalg.norm(to, axis=2, keepdims=True)
    t2 = t + to * np.minimum(0.4, PULL / np.maximum(dist, 1e-6))
    normal = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
    return (t2 + normal[:, None] * LIFT).reshape(-1, 3)


def main():
    items = json.loads((SRC / "list.json").read_text())
    index, blobs, offset = {}, [], 0
    for model in dict.fromkeys(i["model"] for i in items):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        scene = bpy.context.scene
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = SAMPLES
        scene.world = bpy.data.worlds.new("w")
        coach = model in ("DMC", "TC")
        scene.world.light_settings.distance = 1.6 if coach else 7
        parts = [i for i in items if i["model"] == model]
        tris = {}
        for i in parts:
            p = np.fromfile(SRC / f"{i['key']}.bin", dtype=np.float32).reshape(-1, 3)
            tris[i["key"]] = np.stack([p[:, 0], -p[:, 2], p[:, 1]], axis=1)  # y up to z up
        solid = add("solid", np.concatenate(list(tris.values())))
        solid.visible_camera = False
        for i in parts:
            obj = add(i["key"], probes(tris[i["key"]]))
            obj.data.materials.append(bpy.data.materials.new("m"))
            obj.data.color_attributes.new("ao", "FLOAT_COLOR", "CORNER")
            obj.data.color_attributes.active_color_index = 0
            # Probes must not shade each other.
            for flag in ("diffuse", "glossy", "transmission", "shadow"):
                setattr(obj, f"visible_{flag}", False)
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.bake(type="AO", target="VERTEX_COLORS")
            rgba = np.empty(i["count"] * 4, dtype=np.float32)
            obj.data.color_attributes["ao"].data.foreach_get("color", rgba)
            ao = np.clip(rgba.reshape(-1, 4)[:, 0], 0, 1)
            blobs.append((ao * 255).round().astype(np.uint8))
            index[i["key"]] = [offset, i["count"]]
            offset += i["count"]
            print(f"{i['key']}: mean {ao.mean():.2f}, dark {(ao < 0.1).mean():.0%}, open {(ao > 0.9).mean():.0%}")
            obj.hide_render = True
    (OUT / "bake.bin").write_bytes(np.concatenate(blobs).tobytes())
    (OUT / "bake.json").write_text(json.dumps(index))
    print(f"{offset} vertices")


if __name__ == "__main__":
    main()
