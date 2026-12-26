"""Build and shoot one original lifting study in a clean Blender scene."""

import math
import sys
from math import cos, exp, pi, radians, sin
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).parent))
from athlete import anatomy
from motion import STEPS, X, Y, Z, pose, unit

lift, view, folder, *stills = sys.argv[sys.argv.index("--") + 1 :]
bench = lift == "bench-press"
dead = lift == "deadlift"
rear = view == "rear" or (dead and view == "muscles")
overlay = view == "muscles"
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = 800
scene.render.resolution_y = 960
scene.render.resolution_percentage = 100
scene.eevee.taa_render_samples = 12 if stills else 20
scene.render.fps = 28
scene.render.image_settings.file_format = "PNG"
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.world = bpy.data.worlds.new("Ambient")
scene.world.color = (0.12, 0.145, 0.18)


def mat(name, rgb, rough=0.44, metal=0, texture=0, heat=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    tree = m.node_tree
    bs = tree.nodes.get("Principled BSDF")
    bs.inputs["Base Color"].default_value = (*rgb, 1)
    bs.inputs["Roughness"].default_value = rough
    bs.inputs["Metallic"].default_value = metal
    if texture:
        noise = tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = texture
        noise.inputs["Detail"].default_value = 3
        bump = tree.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.23
        bump.inputs["Distance"].default_value = 0.0008
        tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        tree.links.new(bump.outputs[0], bs.inputs["Normal"])
    if name in ("Umber", "Complexion"):
        bs.inputs["Specular IOR Level"].default_value = 0.28
        noise.inputs["Scale"].default_value = 220
        mottling = tree.nodes.new("ShaderNodeTexNoise")
        mottling.inputs["Scale"].default_value = 19
        hues = tree.nodes.new("ShaderNodeValToRGB")
        hues.color_ramp.elements[0].color = (0.218, 0.076, 0.037, 1)
        hues.color_ramp.elements[1].color = (0.292, 0.119, 0.064, 1)
        tree.links.new(mottling.outputs["Fac"], hues.inputs[0])
        tree.links.new(hues.outputs[0], bs.inputs["Base Color"])
    if heat and overlay:
        attr = tree.nodes.new("ShaderNodeAttribute")
        attr.attribute_name = "work"
        ramp = tree.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].color = (*rgb, 1)
        ramp.color_ramp.elements[1].color = (0.87, 0.037, 0.008, 1)
        ramp.color_ramp.elements.new(0.48).color = (0.83, 0.26, 0.014, 1)
        tree.links.new(attr.outputs["Fac"], ramp.inputs[0])
        tree.links.new(ramp.outputs[0], bs.inputs["Base Color"])
        bs.inputs["Emission Color"].default_value = (0.35, 0.032, 0.005, 1)
        tree.links.new(attr.outputs["Fac"], bs.inputs["Emission Strength"])
    return m


tone = (0.255, 0.094, 0.048)
skin = mat("Umber", tone, 0.53, texture=155, heat=True)
plain = mat("Complexion", tone, 0.53, texture=125)
hair = mat("Close crop", (0.012, 0.007, 0.005), 0.73, texture=75)
beard = mat("Stubble", (0.063, 0.022, 0.01), 0.67, texture=100)
lip = mat("Lips", (0.228, 0.061, 0.041), 0.5)
eye = mat("Eyes", (0.24, 0.166, 0.118), 0.34)
black = mat("Black", (0.006, 0.007, 0.009), 0.39)
cloth = mat("Deep petroleum knit", (0.012, 0.045, 0.054), 0.78, texture=145, heat=True)
waist = mat("Waistband", (0.007, 0.015, 0.021), 0.73, texture=170)
chalk = mat("Bone", (0.695, 0.677, 0.595), 0.56, texture=125)
gum = mat("Gum", (0.159, 0.071, 0.029), 0.65)
steel = mat("Brushed steel", (0.37, 0.41, 0.45), 0.25, 0.88)
iron = mat("Gunmetal", (0.045, 0.053, 0.066), 0.28, 0.68)
rubber = mat("Rubber", (0.011, 0.014, 0.019), 0.63, texture=125)
red = mat("Oxide red", (0.33, 0.024, 0.016), 0.54, texture=155)
stitch = mat("Gold", (0.92, 0.47, 0.105), 0.39, 0.22)
floor_mat = mat("Granulated floor", (0.048, 0.052, 0.056), 0.86, texture=580)
wood = mat("Ash", (0.155, 0.089, 0.041), 0.51, texture=365)
wall = mat("Plaster", (0.038, 0.046, 0.058), 0.93, texture=85)


def obj(name, mesh=None, parent=None):
    ob = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(ob)
    ob.parent = parent
    return ob


def place(ob, point, axes=(X, Y, Z)):
    ob.location = point
    ob.rotation_mode = "QUATERNION"
    ob.rotation_quaternion = Matrix(np.column_stack(axes)).to_quaternion()


def finish(m, parent, smooth=False, bevel=0):
    ob = bpy.context.object
    ob.parent = parent
    ob.data.materials.append(m)
    if smooth:
        ob.data.polygons.foreach_set("use_smooth", np.ones(len(ob.data.polygons), dtype=bool))
    if bevel:
        mod = ob.modifiers.new("Edge", "BEVEL")
        mod.width = bevel
        mod.segments = 3
        mod.harden_normals = True
    return ob


def ball(pos, r, m, parent, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=28, ring_count=16, radius=1, location=pos, rotation=rot)
    ob = finish(m, parent, True)
    ob.scale = r
    return ob


def box(pos, size, m, parent=None, bevel=0.006):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    ob = bpy.context.object
    ob.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(m, parent, bevel=bevel)


def rod(a, b, r, m, parent=None, edge=0, n=48):
    a, b = Vector(a), Vector(b)
    bpy.ops.mesh.primitive_cylinder_add(vertices=n, radius=r, depth=(a - b).length, location=(a + b) * 0.5)
    ob = finish(m, parent, bevel=edge)
    ob.rotation_mode = "QUATERNION"
    ob.rotation_quaternion = (b - a).to_track_quat("Z", "Y")
    return ob


def line(points, r, m, parent=None):
    data = bpy.data.curves.new("Filament", "CURVE")
    data.dimensions = "3D"
    data.bevel_depth = r
    data.bevel_resolution = 2
    data.resolution_u = 5
    path = data.splines.new("BEZIER")
    path.bezier_points.add(len(points) - 1)
    for point, xyz in zip(path.bezier_points, points):
        point.co = xyz
        point.handle_left_type = point.handle_right_type = "AUTO"
    data.materials.append(m)
    return obj("Filament", data, parent)


def ring(pos, major, minor, m, parent):
    bpy.ops.mesh.primitive_torus_add(
        major_segments=80,
        minor_segments=10,
        major_radius=major,
        minor_radius=minor,
        location=pos,
        rotation=(0, pi / 2, 0),
    )
    finish(m, parent, True)


def loft(rows, m, parent, relief=None, n=64):
    # Horizontal profiles, Z, half width, half depth, centre Y.
    vs = []
    fs = []
    for j, (z, w, d, y0) in enumerate(rows):
        for i in range(n):
            angle = 2 * pi * i / n
            x, y = w * cos(angle), d * sin(angle) + y0
            if relief and sin(angle) > 0:
                y += relief(x, z) * sin(angle)
            vs.append((x, y, z))
            if j:
                a = (j - 1) * n + i
                b = (j - 1) * n + (i + 1) % n
                fs.append((a, b, b + n, a + n))
    fs.extend([tuple(reversed(range(n))), tuple(range(len(vs) - n, len(vs)))])
    mesh = bpy.data.meshes.new("Contour")
    mesh.from_pydata(vs, [], fs)
    mesh.materials.append(m)
    mesh.polygons.foreach_set("use_smooth", np.ones(len(fs), dtype=bool))
    ob = obj("Contour", mesh, parent)
    sub = ob.modifiers.new("Polish", "SUBSURF")
    sub.render_levels = sub.levels = 2
    return ob


def portrait():
    head = obj("Head")

    def relief(x, z):
        def curve(a, b, w, h):
            return exp(-(((abs(x) - a) / w) ** 2) - ((z - b) / h) ** 2)

        return (
            0.018 * curve(0.032, 0.021, 0.03, 0.015)
            - 0.009 * curve(0.033, 0.002, 0.024, 0.011)
            + 0.012 * curve(0.042, -0.021, 0.028, 0.022)
            + 0.008 * curve(0.0, -0.055, 0.034, 0.016)
            + 0.021 * curve(0.0, -0.009, 0.011, 0.033)
        )

    profile = [
        (-0.112, 0.023, 0.035, 0.04),
        (-0.103, 0.05, 0.064, 0.023),
        (-0.082, 0.064, 0.074, 0.014),
        (-0.064, 0.071, 0.078, 0.009),
        (-0.047, 0.071, 0.085, 0.005),
        (-0.03, 0.076, 0.091, 0.001),
        (-0.018, 0.081, 0.094, -0.002),
        (-0.008, 0.079, 0.094, -0.003),
        (0.002, 0.078, 0.094, -0.003),
        (0.011, 0.079, 0.094, -0.003),
        (0.022, 0.079, 0.096, -0.003),
        (0.034, 0.079, 0.097, -0.004),
        (0.061, 0.078, 0.098, -0.01),
        (0.089, 0.069, 0.085, -0.015),
        (0.115, 0.046, 0.057, -0.015),
        (0.124, 0.015, 0.019, -0.015),
    ]
    loft(profile, plain, head, relief)
    loft(
        [
            (-0.042, 0.055, 0.066, -0.026),
            (-0.017, 0.075, 0.079, -0.023),
            (0.026, 0.081, 0.092, -0.02),
            (0.052, 0.081, 0.097, -0.017),
            (0.061, 0.079, 0.103, -0.014),
            (0.084, 0.077, 0.099, -0.015),
            (0.11, 0.064, 0.076, -0.013),
            (0.124, 0.036, 0.049, -0.014),
            (0.13, 0.009, 0.014, -0.015),
        ],
        hair,
        head,
    )
    # Short boxed beard with a lower front edge and higher sideburns.
    loft(
        [
            (-0.121, 0.025, 0.025, 0.059),
            (-0.111, 0.052, 0.049, 0.046),
            (-0.091, 0.068, 0.067, 0.028),
            (-0.073, 0.071, 0.069, 0.024),
            (-0.063, 0.069, 0.065, 0.018),
            (-0.046, 0.069, 0.053, 0.009),
        ],
        beard,
        head,
    )
    for s in [-1, 1]:
        ball((s * 0.077, -0.004, -0.012), (0.013, 0.019, 0.034), plain, head, (0.16, 0, 0))
        ball((s * 0.087, 0.001, -0.011), (0.004, 0.01, 0.019), lip, head)
        ball((s * 0.075, 0.023, 0.016), (0.005, 0.018, 0.05), hair, head, (-0.28, 0, 0))
        ball((s * 0.063, 0.042, -0.056), (0.01, 0.021, 0.047), beard, head, (0.68, s * 0.14, 0))
        ball((s * 0.033, 0.086, 0.001), (0.014, 0.005, 0.004), eye, head, (0, 0, -s * 0.36))
        ball((s * 0.032, 0.091, 0.001), (0.004, 0.0025, 0.004), hair, head)
        line(
            [(s * 0.014, 0.103, 0.014), (s * 0.039, 0.098, 0.017), (s * 0.059, 0.075, 0.014)],
            0.0037,
            hair,
            head,
        )
        line(
            [(s * 0.018, 0.093, 0.002), (s * 0.033, 0.092, 0.006), (s * 0.05, 0.082, 0.001)],
            0.0019,
            beard,
            head,
        )
        ball((s * 0.011, 0.105, -0.03), (0.011, 0.009, 0.007), plain, head)
        ball((s * 0.009, 0.111, -0.034), (0.004, 0.003, 0.002), beard, head)
        ball((s * 0.012, 0.096, -0.049), (0.017, 0.005, 0.006), beard, head, (0, 0.19 * s, 0))
    ball((0, 0.104, -0.012), (0.011, 0.012, 0.027), plain, head, (0.35, 0, 0))
    ball((0, 0.114, -0.026), (0.012, 0.011, 0.01), plain, head)
    ball((0, 0.096, -0.061), (0.023, 0.005, 0.006), lip, head)
    line([(-0.024, 0.094, -0.059), (0, 0.101, -0.057), (0.024, 0.094, -0.059)], 0.0014, beard, head)
    return head


def sneaker(s):
    shoe = obj("Court shoe")
    loft(
        [
            (0.006, 0.053, 0.14, 0.062),
            (0.009, 0.059, 0.15, 0.063),
            (0.025, 0.059, 0.15, 0.063),
            (0.032, 0.056, 0.146, 0.062),
        ],
        gum,
        shoe,
    )
    loft(
        [
            (0.019, 0.06, 0.15, 0.063),
            (0.035, 0.061, 0.151, 0.063),
            (0.045, 0.059, 0.15, 0.063),
            (0.046, 0.057, 0.149, 0.063),
        ],
        chalk,
        shoe,
    )
    loft(
        [
            (0.041, 0.057, 0.145, 0.063),
            (0.064, 0.058, 0.145, 0.064),
            (0.079, 0.056, 0.134, 0.06),
            (0.089, 0.052, 0.106, 0.035),
            (0.109, 0.05, 0.077, 0.008),
            (0.119, 0.046, 0.059, -0.002),
        ],
        waist,
        shoe,
    )
    for i in range(5):
        line(
            [
                (-0.024, 0.062 + i * 0.014, 0.118 - i * 0.006),
                (0, 0.069 + i * 0.014, 0.122 - i * 0.006),
                (0.024, 0.062 + i * 0.014, 0.118 - i * 0.006),
            ],
            0.0023,
            chalk,
            shoe,
        )
    line(
        [(s * 0.047, -0.015, 0.056), (s * 0.058, 0.055, 0.074), (s * 0.051, 0.122, 0.062)],
        0.004,
        stitch,
        shoe,
    )
    for j in range(3):
        line(
            [(s * 0.056, -0.024 + j * 0.021, 0.054), (s * 0.053, 0.009 + j * 0.021, 0.09)],
            0.0023,
            chalk,
            shoe,
        )
    return shoe


def grip(s):
    hand = obj("Hand")
    ball((0, -0.024, -0.042), (0.048, 0.025, 0.052), plain, hand)
    for j in range(4):
        x = s * (j - 1.5) * 0.021
        line(
            [
                (x, -0.023, -0.028),
                (x, -0.022, 0.003),
                (x, -0.013, 0.021),
                (x, 0.009, 0.022),
                (x, 0.021, 0.006),
                (x, 0.017, -0.008),
            ],
            0.0103 - 0.0004 * j,
            plain,
            hand,
        )
        ball((x, -0.02, 0.008), (0.011, 0.011, 0.014), plain, hand)
    line(
        [
            (-s * 0.034, -0.015, -0.053),
            (-s * 0.047, 0.009, -0.022),
            (-s * 0.038, 0.022, 0.001),
            (-s * 0.022, 0.025, 0.008),
        ],
        0.013,
        plain,
        hand,
    )
    ball((0, -0.012, -0.059), (0.039, 0.028, 0.033), plain, hand)
    return hand


def olympic():
    bar = obj("Power bar")
    rod(-1.095 * X, 1.095 * X, 0.0145, steel, bar, 0.001)
    for s in [-1, 1]:
        v = s * X
        rod(v * 0.656, v * 1.10, 0.025, steel, bar, 0.002)
        rod(v * 0.65, v * 0.69, 0.039, iron, bar, 0.003)
        for i in range(4):
            ring(v * (1.07 + i * 0.006), 0.025, 0.0008, iron, bar)
        count = 2 if dead else 1
        for i in range(count):
            start = 0.691 + 0.058 * i
            rod(v * start, v * (start + 0.056), 0.225, rubber, bar, 0.005, 96)
            for d in [start, start + 0.056]:
                ring(v * d, 0.206, 0.004, rubber, bar)
                ring(v * d, 0.085, 0.0035, iron, bar)
            if i == count - 1:
                d = start + 0.056
                rod(v * d, v * (d + 0.005), 0.064, steel, bar, 0.002)
                rod(v * (d + 0.005), v * (d + 0.041), 0.046, red, bar, 0.004)
                for j in range(2):
                    data = bpy.data.curves.new("Mark", "FONT")
                    data.body = "20"
                    data.size = 0.049
                    data.align_x = data.align_y = "CENTER"
                    data.extrude = 0.00025
                    data.materials.append(chalk)
                    mark = obj("Mass", data, bar)
                    place(mark, v * (d + 0.001) + Z * (0.158 * (-1) ** j), (s * Y, Z, v))
                for k in [-1, 1]:
                    for n in range(3):
                        box(
                            v * (d + 0.001) + k * Y * 0.151 + Z * ((n - 1) * 0.016),
                            (0.002, 0.04, 0.006),
                            stitch,
                            bar,
                            0.0008,
                        )
        for d in [0.298, 0.32, 0.41, 0.414, 0.59]:
            ring(v * d, 0.0145, 0.0006, iron, bar)
    return bar


def set_design():
    box((0, 0, -0.051), (12, 12, 0.095), floor_mat, bevel=0.001)
    for i in range(-5, 6):
        box((0, i, -0.003), (10, 0.004, 0.002), rubber, bevel=0)
        box((i, 0, -0.003), (0.004, 10, 0.002), rubber, bevel=0)
    box((0, 0, -0.016), (2.82, 2.29, 0.03), black)
    for i in range(-3, 4):
        box((i * 0.16, 0, -0.01), (0.159, 2.22, 0.02), wood, bevel=0.001)
    for s in [-1, 1]:
        box((s * 0.966, 0, -0.01), (0.8, 2.22, 0.02), rubber, bevel=0.002)
        box((s * 0.57, 0, 0), (0.012, 2.2, 0.001), stitch, bevel=0)
        box((0, s * 4.4, 2.3), (12, 0.08, 4.6), wall)
        box((s * 4.4, 0, 2.3), (0.08, 9, 4.6), wall)
        for i in range(-5, 6):
            box((i * 0.62, s * 4.348, 2.3), (0.012, 0.02, 4.6), iron, bevel=0.001)
            box((s * 4.348, i * 0.62, 2.3), (0.02, 0.012, 4.6), iron, bevel=0.001)
        box((0, s * 4.32, 0.09), (9, 0.06, 0.18), iron)
        box((s * 4.32, 0, 0.09), (0.06, 9, 0.18), iron)
    if bench:
        box((0, -0.343, 0.396), (0.31, 1.354, 0.094), rubber, bevel=0.027)
        box((0, -0.343, 0.32), (0.094, 1.267, 0.075), iron)
        for y in [-0.863, 0.14]:
            box((0, y, 0.175), (0.092, 0.09, 0.292), iron)
            box((0, y, 0.038), (0.56, 0.092, 0.073), iron)
            for s in [-1, 1]:
                box((s * 0.258, y, 0.04), (0.061, 0.101, 0.08), rubber)
                rod((s * 0.041, y, 0.297), (s * 0.054, y, 0.297), 0.014, steel, n=6)
    for name, pos, power, size, tint in [
        ("Softbox", (-1.65, 2.35, 3.45), 225, 2.45, (1, 0.83, 0.67)),
        ("Window", (1.65, -1.6, 2.95), 330, 1.9, (0.7, 0.83, 1)),
        ("Bounce", (2.1, 2.15, 1.65), 73, 2.4, (1, 0.95, 0.86)),
        ("Strip", (-1.8, -1.8, 2.55), 162, 1.55, (1, 0.89, 0.75)),
    ]:
        data = bpy.data.lights.new(name, "AREA")
        data.energy = power
        data.color = tint
        data.shape = "DISK"
        data.size = size
        lamp = obj(name, data)
        lamp.location = pos
        lamp.rotation_euler = (Vector((0, 0, 1)) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
    cam = obj("Camera", bpy.data.cameras.new("Lens"))
    scene.camera = cam
    angle = radians(139 if rear else 54 if bench else 47 if dead else 40)
    height = 3.48 if bench else 1.12
    target = (0, -0.22, 0.6) if bench else (0, 0, 0.93)
    cam.location = (4.45 * sin(angle), 4.45 * cos(angle), height)
    cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.shift_x = 0.023 if rear else -0.02
    cam.data.lens = 64 if bench else 56 if rear else 60 if dead else 59
    cam.data.dof.use_dof = True
    cam.data.dof.focus_distance = (Vector(target) - cam.location).length
    cam.data.dof.aperture_fstop = 3.6


def shell(ob, volume, step):
    vertices, faces = volume.build(step)
    mesh = ob.data
    mesh.clear_geometry()
    mesh.vertices.add(len(vertices))
    mesh.vertices.foreach_set("co", vertices[:, :3].ravel())
    mesh.loops.add(faces.size)
    mesh.loops.foreach_set("vertex_index", faces.ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set("loop_start", np.arange(0, faces.size, 4, dtype=np.int32))
    mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=bool))
    if overlay:
        attr = mesh.attributes.get("work") or mesh.attributes.new("work", "FLOAT", "POINT")
        attr.data.foreach_set("value", vertices[:, 3].copy())
    mesh.update()


set_design()
head = portrait()
detail = mat("Areola", (0.127, 0.041, 0.021), 0.54)
pecs = [ball((0, 0, 0), (0.013, 0.003, 0.011), detail, None) for _ in range(2)]
navel = ball((0, 0, 0), (0.005, 0.003, 0.007), beard, None)
bar = olympic()
shoes = [sneaker(s) for s in [-1, 1]]
hands = [grip(s) for s in [-1, 1]]
bands = []
for _ in hands:
    band = obj("Wrist wrap")
    rod(-Z * 0.027, Z * 0.027, 0.044, waist, band, 0.003)
    rod(-Z * 0.021, -Z * 0.017, 0.0445, stitch, band, 0.0006)
    bands.append(band)
belt = loft(
    [(-0.027, 0.18, 0.14, 0), (-0.024, 0.182, 0.142, 0), (0.016, 0.172, 0.133, 0), (0.021, 0.17, 0.133, 0)],
    waist,
    None,
)
bodies = []
for name, m in [("Athlete", skin), ("Trunks", cloth), ("Right leg", skin), ("Left leg", skin)]:
    ob = obj(name, bpy.data.meshes.new(name))
    ob.data.materials.append(m)
    smooth = ob.modifiers.new("Dermis", "SMOOTH")
    smooth.factor = 0.67
    smooth.iterations = 4
    bodies.append(ob)
socks = []
for i in range(2):
    sock = loft(
        [
            (-0.029, 0.047, 0.051, 0),
            (0.022, 0.045, 0.047, 0),
            (0.082, 0.05, 0.054, 0),
            (0.105, 0.052, 0.055, 0),
            (0.11, 0.054, 0.057, 0),
            (0.113, 0.054, 0.057, 0),
        ],
        chalk,
        None,
    )
    socks.append(sock)


def update(frame):
    state = pose(lift, frame / STEPS[lift])
    h, u, f, load, joints, _p = state
    for i, (body, vol) in enumerate(zip(bodies, anatomy(lift, state))):
        shell(body, vol, 0.0047 if i == 0 else 0.0055)
    # Locate surface details on the actual moving skin.
    verts = np.empty((len(bodies[0].data.vertices), 3), dtype=np.float32)
    bodies[0].data.vertices.foreach_get("co", verts.ravel())
    local = (verts - h) @ np.column_stack((X, f, u))
    for ob, x, z in [(pecs[0], -0.119, 0.457), (pecs[1], 0.119, 0.457), (navel, 0, 0.205)]:
        near = (np.abs(local[:, 0] - x) < 0.006) & (np.abs(local[:, 2] - z) < 0.006)
        depth = local[near, 1].max()
        place(ob, h + x * X + u * z + f * (depth - 0.001), (X, f, u))
    place(belt, h + 0.136 * u + f * (0.02 if bench else 0), (X, f, u))
    bar.location = load
    neck = math.atan2(u[1], u[2]) * (1 if bench else 0.72 if dead else 0.48)
    hu = Z * cos(neck) + Y * sin(neck)
    hf = Y * cos(neck) - Z * sin(neck)
    place(head, h + 0.69 * u + 0.127 * hu + 0.019 * hf, (X, hf, hu))
    for k, (out, socket, knee, ankle, shoulder, elbow, hand) in enumerate(joints):
        yaw = unit(Y + out * (0.36 if lift == "squat" else 0.13))
        place(shoes[k], ankle - Z * 0.096, (np.cross(yaw, Z), yaw, Z))
        shaft = unit(knee - ankle)
        sideways = unit(np.cross(yaw, shaft))
        place(socks[k], ankle, (sideways, np.cross(shaft, sideways), shaft))
        z = unit((hand - elbow) * np.array([0, 1, 1]))
        fore = unit(hand - elbow)
        cross = unit(np.cross(fore, X))
        place(bands[k], hand - 0.087 * fore, (np.cross(cross, fore), cross, fore))
        place(hands[k], hand, (X, np.cross(z, X), z))


scene.frame_start = 0
scene.frame_end = STEPS[lift]
if stills:
    scene.frame_end = len(stills) - 1


def pre(s, *_):
    update(int(stills[s.frame_current]) if stills else s.frame_current)


bpy.app.handlers.frame_change_pre.append(pre)
scene.render.filepath = folder + "/###"
bpy.ops.render.render(animation=True)
