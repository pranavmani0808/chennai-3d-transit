"""Model the street entrance of an underground station in Blender -> public/data/entrance.glb.

An original design: a barrel canopy like the elevated stations' roofs, over stairs and an escalator.
Run `npm run entrance` (needs Blender's Python module, pip install bpy). Blender is z-up; the exporter turns it y-up.
x points out of the entrance, the stairs go down towards -x.
"""
import math
from pathlib import Path

import bpy

OUT = Path(__file__).resolve().parent.parent / "public" / "data" / "entrance.glb"
BACK, FRONT, HALF = -4.6, 4.0, 2.2  # footprint, m
DEEP = -4.2
STEPS = 24
TOP_X = 2.2  # first step down
RUN = 0.28

COLOURS = {
    "stone": (0.62, 0.61, 0.58), "steel": (0.12, 0.13, 0.15), "roof": (0.86, 0.88, 0.9), "tile": (0.70, 0.74, 0.76),
    "tread": (0.40, 0.41, 0.42), "belt": (0.06, 0.06, 0.07), "nosing": (0.85, 0.62, 0.05),
}
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
groups = {}


def mesh(name, verts, faces, group="solid", colour="stone"):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    attr = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
    rgb = COLOURS.get(colour, (1, 1, 1))
    for c in attr.data:
        c.color = (*rgb, 1)
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    groups.setdefault(group, []).append(ob)
    return ob


def prism(profile, a, b, axis, group="solid", colour="stone", name="prism"):
    """Extrude a convex outline (counter-clockwise seen from +axis) between a and b."""
    n = len(profile)
    at = (lambda p, t: (t, p[0], p[1])) if axis == "x" else (lambda p, t: (p[0], t, p[1]))
    verts = [at(p, a) for p in profile] + [at(p, b) for p in profile]
    faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))] + [(i, i + n, (i + 1) % n + n, (i + 1) % n) for i in range(n)]
    ob = mesh(name, verts, faces, group, colour)
    fix(ob)
    return ob


def fix(ob):
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")


def box(x0, x1, y0, y1, z0, z1, group="solid", colour="stone"):
    return prism([(y0, z0), (y1, z0), (y1, z1), (y0, z1)], x0, x1, "x", group, colour)


# Kerb walls round three sides, with a steel cap.
for s in (-1, 1):
    y0, y1 = sorted((s * HALF, s * (HALF - 0.18)))
    box(BACK, FRONT - 1.2, y0, y1, 0, 0.9)
    box(BACK, FRONT - 1.2, y0 - 0.02, y1 + 0.02, 0.9, 0.96, colour="steel")
box(BACK, BACK + 0.18, -HALF + 0.18, HALF - 0.18, 0, 0.9)
box(BACK, BACK + 0.18, -HALF + 0.18, HALF - 0.18, 0.9, 0.96, colour="steel")

# Posts and glass.
xs = [BACK + 0.1, -2.5, -0.4, 1.6, FRONT - 0.15]
for s in (-1, 1):
    y = s * (HALF - 0.09)
    for x in xs:
        box(x - 0.06, x + 0.06, y - 0.06, y + 0.06, 0 if x > 3 else 0.96, 3.02, colour="steel")
    for a, b in zip(xs[:3], xs[1:4]):
        box(a + 0.1, b - 0.1, y - 0.015, y + 0.015, 1.02, 2.95, "glass")
box(BACK + 0.07, BACK + 0.1, -HALF + 0.2, HALF - 0.2, 1.02, 2.95, "glass")

# Barrel canopy: a shallow arc across, longer than the walls at the front.
ARC = 12
edge = HALF + 0.35


def arc(z0, rise, half):
    return [(half * math.cos(math.pi * i / ARC), z0 + rise * math.sin(math.pi * i / ARC)) for i in range(ARC + 1)]


outer, inner = arc(3.1, 0.95, edge), arc(3.02, 0.9, edge - 0.09)
x0, x1 = BACK - 0.35, FRONT + 0.9
ring = outer + inner[::-1]
n = len(ring)
verts = [(x0, y, z) for y, z in ring] + [(x1, y, z) for y, z in ring]
faces = [(i, i + n, (i + 1) % n + n, (i + 1) % n) for i in range(n)]
m = len(outer)
for i in range(m - 1):  # end rims
    faces += [(i, i + 1, n - 2 - i, n - 1 - i), (n + i, 2 * n - 1 - i, 2 * n - 2 - i, n + i + 1)]
fix(mesh("canopy", verts, faces, colour="roof"))
# Ribs under it, a line-coloured band along both sides and the front, and a light strip.
for x in (BACK + 0.1, -2.5, -0.4, 1.6, FRONT - 0.15):
    pts = arc(2.96, 0.88, HALF)
    for (ya, za), (yb, zb) in zip(pts[:-1:2] , pts[2::2]):
        prism([(ya, za), (ya, za + 0.09), (yb, zb + 0.09), (yb, zb)], x - 0.04, x + 0.04, "x", colour="steel")
for s in (-1, 1):
    a, b = sorted((s * edge, s * (edge + 0.05)))
    box(x0, x1, a, b, 2.86, 3.16, "tint")
box(FRONT + 0.1, FRONT + 0.25, -HALF, HALF, 2.62, 3.06, colour="steel")
box(FRONT + 0.25, FRONT + 0.27, -HALF, HALF, 2.62, 2.68, "tint")
for y in (-1.0, 1.0):
    box(BACK + 0.6, FRONT - 0.4, y - 0.05, y + 0.05, 3.50, 3.54, "lights")

# The name over the way in.
curve = bpy.data.curves.new("word", "FONT")
curve.body = "METRO"
curve.size = 0.4
curve.align_x, curve.align_y = "CENTER", "CENTER"
curve.resolution_u = 4
word = bpy.data.objects.new("word", curve)
word.location = (FRONT + 0.262, 0, 2.86)
word.rotation_euler = (math.pi / 2, 0, math.pi / 2)
scene.collection.objects.link(word)
bpy.context.view_layer.update()
flat = bpy.data.meshes.new_from_object(word.evaluated_get(bpy.context.evaluated_depsgraph_get()))
flat.transform(word.matrix_world)
bpy.data.objects.remove(word)
mesh("letters", [tuple(v.co) for v in flat.vertices], [tuple(p.vertices) for p in flat.polygons], "lights")

# The well: only its inner faces, so it is a hole and not a box.
w = HALF - 0.18
b = BACK + 0.18
end = TOP_X - STEPS * RUN
f = "pit"
mesh("side1", [(b, w, 0), (TOP_X, w, 0), (TOP_X, w, DEEP), (b, w, DEEP)], [(3, 2, 1, 0)][::1], f, "tile")
mesh("side2", [(b, -w, 0), (TOP_X, -w, 0), (TOP_X, -w, DEEP), (b, -w, DEEP)], [(0, 1, 2, 3)], f, "tile")
mesh("floor", [(b, -w, DEEP), (TOP_X, -w, DEEP), (TOP_X, w, DEEP), (b, w, DEEP)], [(0, 1, 2, 3)], f, "tread")
mesh("back", [(b, -w, 0), (b, w, 0), (b, w, DEEP), (b, -w, DEEP)], [(0, 3, 2, 1)], f, "tile")
rise = -DEEP / STEPS
split = 0.35  # stairs on one side, escalator on the other
for i in range(STEPS):
    x, z = TOP_X - i * RUN, -(i + 1) * rise
    mesh("step", [(x, -w, z + rise), (x, split, z + rise), (x, split, z), (x, -w, z), (x - RUN, -w, z), (x - RUN, split, z)], [(0, 3, 2, 1), (3, 4, 5, 2)], f, "tread")
    mesh("nosing", [(x - RUN, -w, z + 0.004), (x - RUN, split, z + 0.004), (x - RUN + 0.05, split, z + 0.004), (x - RUN + 0.05, -w, z + 0.004)], [(0, 3, 2, 1)], f, "nosing")
    mesh("belt", [(x, split + 0.3, z + rise), (x, w - 0.25, z + rise), (x, w - 0.25, z), (x, split + 0.3, z), (x - RUN, split + 0.3, z), (x - RUN, w - 0.25, z)], [(0, 3, 2, 1), (3, 4, 5, 2)], f, "belt")
# Escalator sides with rubber handrails, level at the top.
for y in (split + 0.2, w - 0.2):
    low, high = (end, DEEP), (TOP_X, 0)
    side = [(end, DEEP), (TOP_X, 0), (TOP_X + 0.7, 0), (TOP_X + 0.7, 0.85), (TOP_X, 0.95), (end, DEEP + 0.95)]
    prism(side, y - 0.05, y + 0.05, "y", f, "stone")
    rail = [(end, DEEP + 0.95), (TOP_X, 0.95), (TOP_X + 0.75, 0.88), (TOP_X + 0.75, 0.96), (TOP_X, 1.04), (end, DEEP + 1.04)]
    prism(rail, y - 0.07, y + 0.07, "y", f, "belt")
box(TOP_X, FRONT, -w, w, 0, 0.03, colour="tread")

# Join each group, bake the shade between the parts, and export.
joined = {}
for name, obs in groups.items():
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    if len(obs) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = ob.data.name = name
    ob.data.materials.append(bpy.data.materials.new(name))
    joined[name] = ob
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 96
scene.world = bpy.data.worlds.new("w")
scene.world.light_settings.distance = 4
for name in ("glass", "lights"):
    joined[name].hide_render = True
for name in ("solid", "pit"):
    ob = joined[name]
    me = ob.data
    me.color_attributes.new("ao", "FLOAT_COLOR", "CORNER")
    me.color_attributes.active_color = me.color_attributes["ao"]
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.bake(type="AO", target="VERTEX_COLORS")
    for c, a in zip(me.color_attributes["Color"].data, me.color_attributes["ao"].data):
        k = 0.4 + 0.6 * min(1, a.color[0])
        c.color = (c.color[0] * k, c.color[1] * k, c.color[2] * k, 1)
    me.color_attributes.remove(me.color_attributes["ao"])
    me.color_attributes.active_color = me.color_attributes["Color"]
bpy.ops.object.select_all(action="SELECT")
bpy.ops.export_scene.gltf(filepath=str(OUT), export_format="GLB", export_yup=True, export_vertex_color="ACTIVE", export_all_vertex_colors=False, export_active_vertex_color_when_no_material=True, export_materials="PLACEHOLDER", export_texcoords=False, export_apply=True)
for name, ob in joined.items():
    ob.data.calc_loop_triangles()
    print("PART", name, len(ob.data.loop_triangles), "triangles")
