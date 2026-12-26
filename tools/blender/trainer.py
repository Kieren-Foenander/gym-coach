"""
Renders exercise demonstrations with atlas-based muscle highlights.

Run with Blender, which needs the MPFB extension (the human generator) and
the MakeHuman base assets (skin, eyes, hair, shoes) in MPFB's user data
folder. tools/blender/README.md says how to get both.

    blender -b --python tools/blender/trainer.py -- <exercise> <output-dir> [--still] [--muscles]

The trainer has two layers: his skin, and under it the muscles, tendons and
bones from the Z-Anatomy atlas (see atlas.py). The default view projects muscle groups
onto skin and fabric. With --muscles the atlas itself is visible.

Each exercise produces a folder of PNG frames. tools/blender/render.sh turns
those into the looping video the app plays.
"""

import math
import os
import sys
from functools import partial

import bpy
import numpy
from mathutils import Quaternion, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import atlas  # noqa: E402  (needs the path line above)
import physique  # noqa: E402

FLEX_GAIN = 0.22  # Fraction of the added volume displacement at full contraction.
FPS = 30
WIDTH, HEIGHT = 720, 900

# Colours are linear RGB. The background matches the app's ink colour (#08090b).
INK = (0.0024, 0.0027, 0.0033)
SHORTS = (0.012, 0.013, 0.016)
VOLT = (0.68, 1.0, 0.047)
STEEL = (0.07, 0.075, 0.085)


# --------------------------------------------------------------------------- the trainer


# Extra muscle on top of the generator's general "muscular" setting, from 0 to 1.
PHYSIQUE = {
    "l-upperarm-muscle-incr": 1.0,
    "r-upperarm-muscle-incr": 1.0,
    "l-upperarm-shoulder-muscle-incr": 1.0,
    "r-upperarm-shoulder-muscle-incr": 1.0,
    "l-lowerarm-muscle-incr": 0.8,
    "r-lowerarm-muscle-incr": 0.8,
    "torso-muscle-pectoral-incr": 1.0,
    "torso-muscle-dorsi-incr": 0.8,
    "torso-vshape-incr": 0.6,
    "stomach-tone-incr": 1.0,
    "l-upperleg-muscle-incr": 0.8,
    "r-upperleg-muscle-incr": 0.8,
    "l-lowerleg-muscle-incr": 0.7,
    "r-lowerleg-muscle-incr": 0.7,
}

# What the trainer wears, as (kind, file under MPFB's user data folder).
OUTFIT = [
    ("Eyes", "eyes/high-poly/high-poly.mhclo"),
    ("Eyebrows", "eyebrows/eyebrow001/eyebrow001.mhclo"),
    ("Eyelashes", "eyelashes/eyelashes01/eyelashes01.mhclo"),
    ("Hair", "hair/short02/short02.mhclo"),
    ("Clothes", "clothes/shoes05/shoes05.mhclo"),
]
SKIN = "skins/young_caucasian_male/young_caucasian_male.mhmat"


def assets_folder():
    return os.path.join(bpy.utils.user_resource("EXTENSIONS"), ".user", "blender_org", "mpfb", "data")


def build_trainer():
    """A muscular man with skin, hair and trainers on, and a skeleton, standing in his rest pose."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.preferences.addon_enable(module="bl_ext.blender_org.mpfb")

    from bl_ext.blender_org.mpfb.services.humanservice import HumanService
    from bl_ext.blender_org.mpfb.services.targetservice import TargetService

    shape = TargetService.get_default_macro_info_dict()
    shape.update(gender=1.0, age=0.5, muscle=1.0, weight=0.6, proportions=1.0, height=0.6)
    shape["race"] = {"asian": 0.0, "caucasian": 1.0, "african": 0.0}

    body = HumanService.create_human(macro_detail_dict=shape, scale=0.1)

    for target, weight in PHYSIQUE.items():
        TargetService.load_target(body, TargetService.target_full_path(target), weight=weight, name=target)

    # The body shape is held as shape keys. Baking writes it into the vertices, so their positions can be measured.
    TargetService.bake_targets(body)
    rig = HumanService.add_builtin_rig(body, "default")

    folder = assets_folder()
    HumanService.set_character_skin(os.path.join(folder, SKIN), body, skin_type="MAKESKIN", material_instances=False)

    for kind, file in OUTFIT:
        HumanService.add_mhclo_asset(os.path.join(folder, file), body, asset_type=kind, subdiv_levels=1)

    for polygon in body.data.polygons:
        polygon.use_smooth = True

    smooth = body.modifiers.new("Smooth", "SUBSURF")
    smooth.levels = smooth.render_levels = 1

    return body, rig


def joint(rig, bone):
    """Where a bone starts, in world space, in the rest pose."""
    return rig.matrix_world @ rig.data.bones[bone].head_local


# --------------------------------------------------------------------------- muscles

def skin_weights(body, bones):
    """How strongly each vertex follows any of the given bones, from 0 to 1."""
    wanted = {group.index for group in body.vertex_groups if group.name in bones}

    return [
        sum(link.weight for link in vertex.groups if link.group in wanted)
        for vertex in body.data.vertices
    ]


def measure(thing):
    """World positions and outward directions of a mesh's vertices, as arrays."""
    count = len(thing.data.vertices)
    positions, normals = numpy.zeros(count * 3), numpy.zeros(count * 3)
    thing.data.vertices.foreach_get("co", positions)
    thing.data.vertices.foreach_get("normal", normals)
    turn = numpy.array(thing.matrix_world.to_3x3())

    return positions.reshape(-1, 3) @ turn.T + numpy.array(thing.matrix_world.translation), normals.reshape(-1, 3) @ turn.T


def store(thing, name, values):
    """Saves one number per vertex on a mesh, where a material can read it."""
    layer = thing.data.color_attributes.get(name) or thing.data.color_attributes.new(name, "FLOAT_COLOR", "POINT")
    layer.data.foreach_set("color", numpy.repeat(numpy.asarray(values, dtype=float), 4))


def posed_mesh_points(objects):
    """Measure posed props while the costly body modifiers are deferred."""
    modifiers = [(modifier, modifier.show_viewport) for obj in objects for modifier in obj.modifiers if modifier.type == "ARMATURE"]
    try:
        for modifier, _ in modifiers:
            modifier.show_viewport = True
        bpy.context.view_layer.update()
        graph = bpy.context.evaluated_depsgraph_get()
        return numpy.vstack([measure(obj.evaluated_get(graph))[0] for obj in objects])
    finally:
        for modifier, visible in modifiers:
            modifier.show_viewport = visible


def surface_contacts(body, origins, direction):
    """Ray hits on the posed skin, without evaluating the whole muscle atlas."""
    from mathutils.bvhtree import BVHTree
    modifiers = [(modifier, modifier.show_viewport) for modifier in body.modifiers if modifier.type == "ARMATURE"]
    try:
        for modifier, _ in modifiers:
            modifier.show_viewport = True
        bpy.context.view_layer.update()
        tree = BVHTree.FromObject(body, bpy.context.evaluated_depsgraph_get())
        inverse = body.matrix_world.inverted()
        contacts = []
        for origin in origins:
            hit, _, _, _ = tree.ray_cast(inverse @ Vector(origin), inverse.to_3x3() @ Vector(direction))
            if hit is not None:
                contacts.append(body.matrix_world @ hit)
        return contacts
    finally:
        for modifier, visible in modifiers:
            modifier.show_viewport = visible


def smoothed_copy(body):
    """The skin as it is rendered: subdivided and smoothed, with the generator's hidden fitting aids removed."""
    import bmesh

    copy = body.copy()
    copy.data = body.data.copy()
    bpy.context.scene.collection.objects.link(copy)
    real = skin_weights(copy, ["body"])
    mesh = bmesh.new()
    mesh.from_mesh(copy.data)
    bmesh.ops.delete(mesh, geom=[vertex for vertex in mesh.verts if real[vertex.index] <= 0], context="VERTS")
    mesh.to_mesh(copy.data)
    mesh.free()

    for modifier in list(copy.modifiers):
        copy.modifiers.remove(modifier)

    finer = copy.modifiers.new("Finer", "SUBSURF")
    finer.levels = 1
    bpy.ops.object.select_all(action="DESELECT")
    copy.select_set(True)
    bpy.context.view_layer.objects.active = copy
    bpy.ops.object.modifier_apply(modifier="Finer")

    return copy


def skin_arrays(body, rig):
    """The skin as numbers: rest positions, faces, and how much each vertex follows each bone."""
    positions, _ = measure(body)
    real = skin_weights(body, ["body"])
    names = [bone.name for bone in rig.data.bones if bone.use_deform and bone.name in body.vertex_groups]
    column = {body.vertex_groups[name].index: index for index, name in enumerate(names)}
    weights = numpy.zeros((len(positions), len(names)))

    for vertex in body.data.vertices:
        for link in vertex.groups:
            if link.group in column:
                weights[vertex.index, column[link.group]] = link.weight

    weights /= numpy.maximum(weights.sum(1, keepdims=True), 1e-9)

    faces = [
        tuple(polygon.vertices) for polygon in body.data.polygons if all(real[index] > 0 for index in polygon.vertices)
    ]

    if not faces:
        # A copy with the fitting aids already removed has lost the group that marked them.
        faces = [tuple(polygon.vertices) for polygon in body.data.polygons]

    edges = numpy.zeros(len(body.data.edges) * 2, dtype=int)
    body.data.edges.foreach_get("vertices", edges)

    return {"rest": positions, "faces": faces, "weights": weights, "bones": names, "edges": edges.reshape(-1, 2)}


def anatomy_materials():
    """Muscle with fibres that glow when it works, pale tendon, and bone."""
    muscle = bpy.data.materials.new("Muscle")
    muscle.use_nodes = True
    nodes, links = muscle.node_tree.nodes, muscle.node_tree.links
    shader = nodes["Principled BSDF"]
    shader.inputs["Roughness"].default_value = 0.45
    shader.inputs["Subsurface Weight"].default_value = 0.04

    def attribute(name, output="Fac"):
        node = nodes.new("ShaderNodeAttribute")
        node.attribute_name = name

        return node.outputs[output]

    def calc(operation, first, second=None, clamp=False):
        node = nodes.new("ShaderNodeMath")
        node.operation = operation
        node.use_clamp = clamp

        for socket, value in zip(node.inputs, (first, second)):
            if value is None:
                continue

            if isinstance(value, (int, float)):
                socket.default_value = value
            else:
                links.new(value, socket)

        return node.outputs[0]

    def mix(factor, first, second):
        node = nodes.new("ShaderNodeMix")
        node.data_type = "RGBA"

        if isinstance(factor, (int, float)):
            node.inputs["Factor"].default_value = factor
        else:
            links.new(factor, node.inputs["Factor"])

        for socket, value in ((node.inputs["A"], first), (node.inputs["B"], second)):
            if isinstance(value, tuple):
                socket.default_value = (*value, 1.0)
            else:
                links.new(value, socket)

        return node.outputs["Result"]

    def streaks(across_scale, along_scale):
        """A pattern squeezed across the fibres and stretched along them, which reads as fibres."""
        squeeze = nodes.new("ShaderNodeVectorMath")
        squeeze.operation = "SCALE"
        links.new(attribute("across", "Vector"), squeeze.inputs[0])
        squeeze.inputs["Scale"].default_value = across_scale
        noise = nodes.new("ShaderNodeTexNoise")
        noise.noise_dimensions = "4D"
        noise.inputs["Scale"].default_value = 1.0
        noise.inputs["Detail"].default_value = 2.0
        links.new(squeeze.outputs["Vector"], noise.inputs["Vector"])
        links.new(calc("MULTIPLY", attribute("along"), along_scale), noise.inputs["W"])

        return noise.outputs["Fac"]

    fine, bundles = streaks(900.0, 16.0), streaks(260.0, 7.0)
    lines = calc("ADD", calc("MULTIPLY", fine, 0.65), calc("MULTIPLY", bundles, 0.35))
    contrast = nodes.new("ShaderNodeMapRange")
    contrast.inputs["From Min"].default_value, contrast.inputs["From Max"].default_value = 0.34, 0.66
    links.new(lines, contrast.inputs["Value"])
    flesh = mix(contrast.outputs["Result"], (0.13, 0.01, 0.012), (0.5, 0.05, 0.04))

    # Working muscles keep their colour and glow. The rest are drained towards grey so the eye goes to the work.
    work = attribute("work")
    grey = nodes.new("ShaderNodeRGBToBW")
    links.new(flesh, grey.inputs["Color"])
    quiet = mix(0.6, flesh, mix(1.0, flesh, grey.outputs["Val"]))
    links.new(mix(calc("SUBTRACT", 1.0, work, clamp=True), flesh, quiet), shader.inputs["Base Color"])

    glow = nodes.new("ShaderNodeValue")
    glow.name = glow.label = "Glow"
    glow.outputs[0].default_value = 1.0
    links.new(mix(0.35, flesh, (1.0, 0.25, 0.1)), shader.inputs["Emission Color"])
    links.new(calc("MULTIPLY", work, glow.outputs[0]), shader.inputs["Emission Strength"])

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.4
    bump.inputs["Distance"].default_value = 0.0015
    links.new(contrast.outputs["Result"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], shader.inputs["Normal"])

    def plain(name, colour, roughness):
        material = bpy.data.materials.new(name)
        material.use_nodes = True
        plain_shader = material.node_tree.nodes["Principled BSDF"]
        plain_shader.inputs["Base Color"].default_value = (*colour, 1.0)
        plain_shader.inputs["Roughness"].default_value = roughness

        return material

    return {
        atlas.MUSCLE: muscle,
        atlas.TENDON: plain("Tendon", (0.47, 0.38, 0.3), 0.5),
        atlas.BONE: plain("Bone", (0.6, 0.54, 0.44), 0.6),
    }


def anatomical_pose(rig, joints, palms):
    """Stands the trainer as the atlas figure stands: arms hanging, palms forward, legs as the atlas has them."""
    def way(upper, lower, mirror):
        return (joints[lower] - joints[upper]) * numpy.array([mirror, 1.0, 1.0])

    for side, mirror in ((".L", 1.0), (".R", -1.0)):
        foot = rig.matrix_world.to_quaternion() @ rig.data.bones[f"foot{side}"].matrix_local.to_quaternion()
        ahead, across = foot @ Y(), foot @ Vector((1, 0, 0))

        pose_arm(
            rig, side,
            upper=way("shoulder", "elbow", mirror),
            fore=way("elbow", "wrist", mirror),
            palm_local=palms[side],
            palm_faces=(0, -1, 0),
        )
        orient(rig, f"upperleg01{side}", way("hip", "knee", mirror), tip=f"lowerleg01{side}")
        orient(rig, f"lowerleg01{side}", way("knee", "ankle", mirror), tip=f"foot{side}")
        # Keep the feet as they were, flat on the floor.
        orient(rig, f"foot{side}", ahead, (1, 0, 0), across)


def clear_pose(rig):
    for bone in rig.pose.bones:
        bone.rotation_mode = "QUATERNION"
        bone.rotation_quaternion = Quaternion()
        bone.location = (0, 0, 0)

    refresh()


def posed_points(arrays, rig):
    """Where a mesh's vertices are with the skeleton in its current pose. Vertices that follow no bone stay put."""
    moves = numpy.array([
        numpy.array(rig.pose.bones[name].matrix @ rig.data.bones[name].matrix_local.inverted()) for name in arrays["bones"]
    ])
    blend = (arrays["weights"] @ moves.reshape(len(moves), 16)).reshape(-1, 4, 4)
    posed = numpy.einsum("nij,nj->ni", blend[:, :3, :3], arrays["rest"]) + blend[:, :3, 3]
    loose = arrays["weights"].sum(1) < 0.5
    posed[loose] = arrays["rest"][loose]

    return posed


def move_vertices(thing, positions):
    """Sets a mesh's vertices from world positions."""
    back = numpy.array(thing.matrix_world.inverted())
    thing.data.vertices.foreach_set("co", (positions @ back[:3, :3].T + back[:3, 3]).ravel())
    thing.data.update()


def rebuild_skeleton(rig, warp):
    """Makes the skeleton's current pose, carried through the warp, its new rest pose."""
    bones = {
        bone.name: tuple(numpy.array(rig.matrix_world @ point) for point in (bone.head, bone.tail, bone.head + bone.z_axis * 0.02))
        for bone in rig.pose.bones
    }
    moved = {name: warp(numpy.array(points)) for name, points in bones.items()}

    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    for bone in rig.data.edit_bones:
        # Connected bones drag each other's ends about as they are edited.
        bone.use_connect = False

    for bone in rig.data.edit_bones:
        head, tail, side = moved[bone.name]
        bone.head, bone.tail = head, tail
        bone.align_roll(Vector(side - head))

    bpy.ops.object.mode_set(mode="OBJECT")
    clear_pose(rig)


def hold_shape(points, pivot, onto, scale, turn=None, count=60):
    """
    Pairs of points that keep a part of the body rigid through the warp: a
    spread of its own points, and where each lands when the part is scaled
    about `pivot`, optionally turned, and moved so the pivot sits at `onto`.
    """
    picked = points[:: max(1, len(points) // count)]
    offset = picked - pivot

    if turn is not None:
        offset = offset @ numpy.array(turn.to_matrix()).T

    return picked, onto + scale * offset


def add_anatomy(body, rig, palms):
    """
    Brings in the atlas's muscles, tendons and bones, reshapes the trainer to
    wrap round them, and binds them to his skeleton so both layers move together.
    """
    anatomy, parts, joints = atlas.load(anatomy_materials())
    _, part, trees = atlas.survey(anatomy, parts)
    # Measure against the smoothed skin that gets rendered, which sits a little inside the coarse one.
    smooth = smoothed_copy(body)
    skin = skin_arrays(smooth, rig)
    bpy.data.objects.remove(smooth)
    clothes = [
        thing for thing in bpy.context.scene.objects
        if thing.type == "MESH" and thing is not anatomy and any(modifier.type == "ARMATURE" and modifier.object == rig for modifier in thing.modifiers)
    ]

    anatomical_pose(rig, joints, palms)
    place = lambda name: numpy.array(rig.matrix_world @ rig.pose.bones[name].head)
    posed = posed_points(skin, rig)

    trainer_joints = {
        "shoulder": place("upperarm01.L"), "elbow": place("lowerarm01.L"), "wrist": place("wrist.L"),
        "hip": place("upperleg01.L"), "knee": place("lowerleg01.L"), "ankle": place("foot.L"),
        "skull": place("head"),
    }

    # The anatomy stops at the neck, wrists and ankles. Beyond them the trainer keeps his own shape, scaled to match.
    def follows(roots):
        chosen = [bone.name for bone in rig.data.bones if any(root in [bone.name, *(parent.name for parent in bone.parent_recursive)] for root in roots)]

        return skin["weights"][:, [name in chosen for name in skin["bones"]]].sum(1)

    size = (joints["shoulder"][2] - joints["ankle"][2]) / (trainer_joints["shoulder"][2] - trainer_joints["ankle"][2])
    head = posed[follows(["head"]) > 0.9]
    # The chin is the lowest point of the front of the head. Its skin is shared with the neck, hence the looser test.
    jaw = posed[follows(["head"]) > 0.5]
    front = jaw[jaw[:, 1] < numpy.percentile(jaw[:, 1], 30)]
    chin = front[numpy.argmin(front[:, 2])] * numpy.array([0.0, 1.0, 1.0])
    hand = posed[(follows(["wrist.L"]) > 0.9)]
    knuckle = place("finger3-1.L")
    hand_way, atlas_way = knuckle - trainer_joints["wrist"], joints["hand"] - joints["wrist"]
    foot = posed[follows(["foot.L"]) > 0.9]

    held = [
        hold_shape(head, chin, joints["chin"] * numpy.array([0.0, 1.0, 1.0]) + numpy.array([0.0, -0.007, -0.007]), size * 1.02, count=120),
        hold_shape(
            hand, trainer_joints["wrist"], joints["wrist"], numpy.linalg.norm(atlas_way) / numpy.linalg.norm(hand_way),
            turn=Vector(hand_way).rotation_difference(Vector(atlas_way)),
        ),
        hold_shape(foot, trainer_joints["ankle"], joints["ankle"], size),
    ]
    extra = (numpy.vstack([pair[0] for pair in held]), numpy.vstack([pair[1] for pair in held]))
    print(f"FIT trainer is scaled by {size:.2f} to the atlas's height")

    warp = atlas.skin_warp(trees, joints, posed, skin["faces"], trainer_joints, extra)

    # Everything the trainer is made of goes through the same warp, in the pose it was measured in.
    for thing in clothes:
        move_vertices(thing, warp(posed_points(skin_arrays(thing, rig), rig)))

    rebuild_skeleton(rig, warp)

    # Draw the skin in onto the muscles, so their shapes show through it.
    coarse = skin_arrays(body, rig)
    closed = numpy.clip(follows_on(coarse, rig, ["head", "wrist.L", "wrist.R", "foot.L", "foot.R"]) * 2.5, 0.0, 1.0)
    _, normals = measure(body)
    move_vertices(body, atlas.snug(coarse["rest"], normals, trees["all"], closed, coarse["edges"]))
    coarse = skin_arrays(body, rig)

    # Bind to the skin as it now is, smoothed the way it will be rendered.
    smooth = smoothed_copy(body)
    final = skin_arrays(smooth, rig)
    bpy.data.objects.remove(smooth)
    atlas.bind(anatomy, parts, part, final["rest"], final["faces"], final["weights"], final["bones"], rig)

    return {
        "body": body,
        "anatomy": anatomy,
        "parts": parts,
        "part": part,
        "beneath": atlas.under_skin(anatomy, part, coarse["rest"]),
        # The head, hands and feet always keep their skin.
        "closed": closed,
        "edges": coarse["edges"],
        "palms": palms,
        "bare": False,
    }


def follows_on(arrays, rig, roots):
    """How much each vertex follows the named bones or any bone that hangs off them."""
    chosen = [bone.name for bone in rig.data.bones if any(root in [bone.name, *(parent.name for parent in bone.parent_recursive)] for root in roots)]

    return arrays["weights"][:, [name in chosen for name in arrays["bones"]]].sum(1)


def build_physique(model, rig):
    """Sculpt after atlas fitting so the fitting step cannot undo the new proportions."""
    body = model["body"]
    skin = skin_arrays(body, rig)
    arm = follows_on(skin, rig, ["upperarm01.L", "upperarm01.R"])
    delta = physique.sculpt(skin["rest"], arm) * (1 - model["closed"][:, None])
    move_vertices(body, skin["rest"] + delta)
    model["sculpt"] = delta
    if model["bare"]:
        anatomy = model["anatomy"]
        points, _ = measure(anatomy)
        # Keep whole arm muscles together where the skin touches the ribs.
        arm_part = numpy.array([part.limb == "arm" for part in model["parts"]])
        model["atlas_delta"] = physique.sculpt(points, arm_part[model["part"]].astype(float))
        move_vertices(anatomy, points + model["atlas_delta"])
    else:
        model["anatomy"].hide_render = True
        model["anatomy"].hide_viewport = True


def flex(obj, displacement):
    """A rest-space shape key applied before the armature bends the mesh."""
    obj.shape_key_add(name="Basis")
    key = obj.shape_key_add(name="Contraction")
    positions, _ = measure(obj)
    back = numpy.array(obj.matrix_world.inverted())
    key.data.foreach_set("co", ((positions + displacement) @ back[:3, :3].T + back[:3, 3]).ravel())
    return key


def contract(model, amount, frame):
    for key in model.get("flex", []):
        key.value = amount
        key.keyframe_insert("value", frame=frame)


def paint(model, primary, secondary):
    """Project the atlas groups onto the surface, or expose the full anatomy."""
    groups = numpy.array([part.group for part in model["parts"]] + ["none"])
    flesh = numpy.array([part.kind == atlas.MUSCLE for part in model["parts"]] + [False])
    effort = numpy.where(numpy.isin(groups, primary), 1.0, numpy.where(numpy.isin(groups, secondary), 0.35, 0.0)) * flesh

    beneath = model["beneath"]
    first, second = model["edges"][:, 0], model["edges"][:, 1]
    degree = numpy.maximum(numpy.bincount(numpy.concatenate([first, second]), minlength=len(beneath)), 1)

    def around(values):
        """The average of each vertex's neighbours."""
        total = numpy.bincount(first, weights=values[second], minlength=len(values))
        total += numpy.bincount(second, weights=values[first], minlength=len(values))

        return total / degree

    # A missing atlas hit (-1) indexes the trailing zero-effort sentinel.
    if not model["bare"]:
        active = effort[beneath]
        for _ in range(3):
            active = .5 * (active + around(active))
        active *= 1 - model["closed"]
        shorts, source, _ = model["shorts"]
        delta = model["sculpt"] * active[:, None] * FLEX_GAIN
        model["flex"] = []
        for obj, mask, motion in ((model["body"], active, delta), (shorts, .54 * active[source], delta[source])):
            store(obj, "activation", mask)
            physique.highlight(obj.data.materials[0])
            model["flex"].append(flex(obj, motion))
        return

    anatomy = model["anatomy"]
    layer = anatomy.data.attributes.get("work") or anatomy.data.attributes.new("work", "FLOAT", "POINT")
    layer.data.foreach_set("value", effort[model["part"]])

    opened = (beneath >= 0).astype(float)
    # Tidy up first: a speck of opening with closed skin all round it closes, and a speck of skin left in an opening goes.
    for _ in range(2):
        share = around(opened)
        opened = numpy.where(share < 0.34, 0.0, numpy.where(share > 0.66, 1.0, opened))

    # Soften the edge of each opening by averaging with neighbouring vertices.
    for _ in range(2):
        opened = 0.5 * opened + 0.5 * around(opened)

    opened *= 1.0 - model["closed"]
    store(model["body"], "reveal", opened)

    # Expand active tissue only. Tendons and bones retain their rest volume.
    model["flex"] = [flex(anatomy, model["atlas_delta"] * effort[model["part"], None] * FLEX_GAIN)]

    if "shorts" in model:
        shorts, source, thigh = model["shorts"]
        cloth = opened[source]

        # Leg work leaves the shorts in tatters down the thighs, so there they come off whole and a neat brief stays.
        if cloth[thigh > 0.5].mean() > 0.4:
            cloth = numpy.maximum(cloth, numpy.clip((thigh - 0.35) / 0.3, 0.0, 1.0))

        store(shorts, "reveal", cloth)


def add_reveal(material, rim=(0.1, 0.015, 0.012)):
    """Lets a surface open wherever its `reveal` value is high, with a rim of the given colour round each opening."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")

    reveal = nodes.new("ShaderNodeAttribute")
    reveal.attribute_name = "reveal"

    def ramp(low, high):
        node = nodes.new("ShaderNodeMapRange")
        node.interpolation_type = "SMOOTHSTEP"
        node.inputs["From Min"].default_value, node.inputs["From Max"].default_value = low, high
        links.new(reveal.outputs["Fac"], node.inputs["Value"])

        return node.outputs["Result"]

    solid = nodes.new("ShaderNodeMath")
    solid.operation = "SUBTRACT"
    solid.inputs[0].default_value = 1.0
    links.new(ramp(0.42, 0.58), solid.inputs[1])
    links.new(solid.outputs[0], shader.inputs["Alpha"])

    colour = shader.inputs["Base Color"]

    if rim is not None and colour.links:
        edge = nodes.new("ShaderNodeMix")
        edge.data_type = "RGBA"
        links.new(ramp(0.15, 0.42), edge.inputs["Factor"])
        links.new(colour.links[0].from_socket, edge.inputs["A"])
        edge.inputs["B"].default_value = (*rim, 1.0)
        links.new(edge.outputs["Result"], colour)

    material.surface_render_method = "DITHERED"


def fabric(name, colour):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*colour, 1.0)
    shader.inputs["Roughness"].default_value = 0.85
    shader.inputs["Sheen Weight"].default_value = 0.1

    return material


def add_shorts(body, rig, bare=False):
    """Makes a pair of fitted shorts from the skin of the hips and upper thighs, pushed out a little."""
    hip = joint(rig, "upperleg01.L").z
    knee = joint(rig, "lowerleg01.L").z
    waist, hem = hip + 0.1, hip + (knee - hip) * 0.55
    legs = skin_weights(body, [f"{bone}{side}" for bone in ("upperleg01", "upperleg02", "pelvis") for side in (".L", ".R")])
    trunk = skin_weights(body, ["root", "spine05", "spine04"])
    # The generator keeps fitting aids in the same mesh, hidden. Only real skin belongs in the shorts.
    real = skin_weights(body, ["body"])

    def covered(vertex):
        height = (body.matrix_world @ vertex.co).z
        index = vertex.index

        # Arms hang past the hips in some poses, so only skin on the legs and trunk counts.
        return real[index] > 0 and hem < height < waist and legs[index] + trunk[index] > 0.5

    keep = {vertex.index for vertex in body.data.vertices if covered(vertex)}

    # Remember which skin vertex each vertex of the shorts came from, so the shorts can open where the skin does.
    numbered = body.data.attributes.get("source") or body.data.attributes.new("source", "INT", "POINT")
    numbered.data.foreach_set("value", numpy.arange(len(body.data.vertices), dtype=numpy.int32))

    shorts = body.copy()
    shorts.data = body.data.copy()
    shorts.name = "Shorts"
    bpy.context.scene.collection.objects.link(shorts)

    import bmesh

    mesh = bmesh.new()
    mesh.from_mesh(shorts.data)
    bmesh.ops.delete(
        mesh, geom=[face for face in mesh.faces if not all(vertex.index in keep for vertex in face.verts)], context="FACES"
    )
    mesh.to_mesh(shorts.data)
    mesh.free()

    for modifier in list(shorts.modifiers):
        if modifier.type == "MASK":
            shorts.modifiers.remove(modifier)

    puff = shorts.modifiers.new("Puff", "DISPLACE")
    puff.strength = 0.012
    puff.mid_level = 0.0
    bpy.context.view_layer.objects.active = shorts
    bpy.ops.object.modifier_move_to_index(modifier="Puff", index=0)

    cloth = fabric("Shorts", SHORTS)
    if bare:
        add_reveal(cloth, rim=None)
    shorts.data.materials.clear()
    shorts.data.materials.append(cloth)
    source = numpy.zeros(len(shorts.data.vertices), dtype=numpy.int32)
    shorts.data.attributes["source"].data.foreach_get("value", source)

    thigh = numpy.array(skin_weights(body, [f"{bone}{side}" for bone in ("upperleg01", "upperleg02") for side in (".L", ".R")]))

    return shorts, source, thigh[source]


# --------------------------------------------------------------------------- posing


def refresh():
    bpy.context.view_layer.update()


def world_rotation(rig, bone):
    return (rig.matrix_world @ bone.matrix).to_quaternion()


def Y():
    return Vector((0, 1, 0))


def orient(rig, name, direction, local_side=None, world_side=None, tip=None):
    """
    Turns a bone to point along a world direction. Given a second pair of
    vectors, it also rolls the bone about its length so that `local_side`
    (in the bone's own axes) faces as close to `world_side` as it can.

    A limb is a chain of bones that is not quite straight. Naming the bone at
    its far joint as `tip` points the line between the two joints, rather
    than this one bone, along the direction.
    """
    bone = rig.pose.bones[name]
    bone.rotation_mode = "QUATERNION"
    bone.rotation_quaternion = Quaternion()
    refresh()

    direction = Vector(direction).normalized()
    frame = world_rotation(rig, bone)
    current = frame @ Y() if tip is None else rig.matrix_world.to_3x3() @ (rig.pose.bones[tip].head - bone.head)
    posed = current.normalized().rotation_difference(direction) @ frame

    if local_side is not None:
        # Compare the two side vectors flattened onto the plane the bone points out of.
        flat = lambda vector: (vector - vector.dot(direction) * direction).normalized()
        current, wanted = flat(posed @ Vector(local_side)), flat(Vector(world_side))
        angle = math.atan2(current.cross(wanted).dot(direction), current.dot(wanted))
        posed = Quaternion(direction, angle) @ posed

    bone.rotation_quaternion = frame.inverted() @ posed
    refresh()


def twist_of(bone):
    """How far a bone is rolled about its own length, in radians."""
    rotation = bone.rotation_quaternion

    return 2 * math.atan2(rotation.y, rotation.w)


def rest_palm(rig, side):
    """The direction a palm faces, in the wrist bone's own axes. Call before posing: at rest the palms face the floor."""
    index, little = joint(rig, f"finger2-1{side}"), joint(rig, f"finger5-1{side}")
    normal = (little - index).cross((index + little) / 2 - joint(rig, f"wrist{side}")).normalized()

    if normal.z > 0:
        normal.negate()

    wrist = rig.data.bones[f"wrist{side}"]

    return (rig.matrix_world.to_quaternion() @ wrist.matrix_local.to_quaternion()).inverted() @ normal


def pose_arm(rig, side, upper, fore, palm_local, palm_faces):
    """Points the upper arm and forearm, and turns the hand so its palm faces `palm_faces`."""
    orient(rig, f"upperarm01{side}", upper, tip=f"lowerarm01{side}")
    orient(rig, f"lowerarm01{side}", fore, tip=f"wrist{side}")

    twister = rig.pose.bones[f"lowerarm02{side}"]
    twister.rotation_mode = "QUATERNION"
    twister.rotation_quaternion = Quaternion()
    orient(rig, f"wrist{side}", fore, palm_local, palm_faces)

    # Real forearms twist along their length. Giving most of the hand's roll
    # to the lower forearm bone stops the wrist looking wrung out.
    twister.rotation_quaternion = Quaternion(Y(), twist_of(rig.pose.bones[f"wrist{side}"]) * 0.7)
    orient(rig, f"wrist{side}", fore, palm_local, palm_faces)


def bend_point(start, end, first, second, pole):
    """
    Where the middle joint of a two-part limb goes (the knee or elbow) when
    the limb runs from `start` to `end`. `first` and `second` are the lengths
    of its two parts, and `pole` is roughly the way the joint should point.
    """
    start, end = Vector(start), Vector(end)
    span = end - start
    # A limb cannot reach further than its own length, nor fold shorter than the difference of its parts.
    length = max(abs(first - second) + 1e-4, min(span.length, (first + second) * 0.999))
    way = span.normalized()
    along = (first * first - second * second + length * length) / (2 * length)
    out = Vector(pole) - Vector(pole).dot(way) * way

    return start + way * along + out.normalized() * math.sqrt(max(first * first - along * along, 0.0))


def reach_arm(rig, side, wrist, pole, palm_local, palm_faces):
    """Puts a hand at a point, bending the elbow towards `pole`."""
    refresh()
    shoulder = rig.matrix_world @ rig.pose.bones[f"upperarm01{side}"].head
    upper = (joint(rig, f"lowerarm01{side}") - joint(rig, f"upperarm01{side}")).length
    fore = (joint(rig, f"wrist{side}") - joint(rig, f"lowerarm01{side}")).length
    elbow = bend_point(shoulder, wrist, upper, fore, pole)
    pose_arm(rig, side, elbow - shoulder, Vector(wrist) - elbow, palm_local, palm_faces)


def reach_leg(rig, side, ankle, pole, ahead, across):
    """Puts a foot at a point, flat and pointing `ahead`, bending the knee towards `pole`."""
    refresh()
    hip = rig.matrix_world @ rig.pose.bones[f"upperleg01{side}"].head
    thigh = (joint(rig, f"lowerleg01{side}") - joint(rig, f"upperleg01{side}")).length
    shin = (joint(rig, f"foot{side}") - joint(rig, f"lowerleg01{side}")).length
    knee = bend_point(hip, ankle, thigh, shin, pole)
    orient(rig, f"upperleg01{side}", knee - hip, tip=f"lowerleg01{side}")
    orient(rig, f"lowerleg01{side}", Vector(ankle) - knee, tip=f"foot{side}")
    orient(rig, f"foot{side}", ahead, (1, 0, 0), across)


def place_hips(rig, hip, lean):
    """Leans the whole trunk forward by `lean` radians and moves it so the left hip joint sits at `hip`."""
    root = rig.pose.bones["root"]
    root.rotation_mode = "QUATERNION"
    root.rotation_quaternion = Quaternion()
    root.location = (0, 0, 0)
    turn(rig, "root", (1, 0, 0), lean)
    shift = Vector(hip) - rig.matrix_world @ rig.pose.bones["upperleg01.L"].head
    # A bone's location is measured along its own rest axes.
    root.location = (rig.matrix_world.to_3x3() @ rig.data.bones["root"].matrix_local.to_3x3()).inverted() @ shift
    refresh()


def turn(rig, name, axis, angle):
    """Rotates a bone about a world axis, on top of however it is already posed."""
    bone = rig.pose.bones[name]
    bone.rotation_mode = "QUATERNION"
    refresh()

    frame = world_rotation(rig, bone)
    local = frame.inverted() @ Quaternion(Vector(axis).normalized(), angle) @ frame
    bone.rotation_quaternion = bone.rotation_quaternion @ local
    refresh()


def hand_axes(rig, side, palm_local):
    """Three world directions for a posed hand: across the knuckles, along the hand, and out of the palm."""
    bones = rig.pose.bones
    place = lambda name: rig.matrix_world @ bones[name].head
    index, little, wrist = place(f"finger2-1{side}"), place(f"finger5-1{side}"), place(f"wrist{side}")
    palm = world_rotation(rig, bones[f"wrist{side}"]) @ Vector(palm_local)

    return (little - index).normalized(), ((index + little) / 2 - wrist).normalized(), palm


def grip(rig, side, palm_local, curl=1.0):
    """Closes the fingers of one hand around a handle."""
    refresh()
    across, along, palm = hand_axes(rig, side, palm_local)
    # Curl whichever way carries the fingertips towards the palm.
    direction = 1 if across.cross(along).dot(palm) > 0 else -1

    for finger in (2, 3, 4, 5):
        for segment in (1, 2, 3):
            turn(rig, f"finger{finger}-{segment}{side}", across, direction * curl)


def keyframe(rig, frame):
    for bone in rig.pose.bones:
        bone.keyframe_insert("rotation_quaternion", frame=frame)
        bone.keyframe_insert("location", frame=frame)


def ease(value):
    """Smooth start and stop for a value running from 0 to 1."""
    return value * value * (3 - 2 * value)


# --------------------------------------------------------------------------- equipment


def metal(name, colour, roughness):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*colour, 1.0)
    shader.inputs["Metallic"].default_value = 1.0
    shader.inputs["Roughness"].default_value = roughness

    return material


def dumbbell():
    """A dumbbell lying along its local X axis, centred on the handle."""
    parts = []

    def cylinder(radius, depth, x, sides=24):
        bpy.ops.mesh.primitive_cylinder_add(
            radius=radius, depth=depth, vertices=sides, location=(x, 0, 0), rotation=(0, math.pi / 2, 0)
        )
        parts.append(bpy.context.object)

    cylinder(0.014, 0.16, 0)

    for direction in (-1, 1):
        cylinder(0.052, 0.05, direction * 0.092, sides=6)
        cylinder(0.046, 0.012, direction * 0.062)

    bpy.ops.object.select_all(action="DESELECT")

    for part in parts:
        part.select_set(True)

    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    # Each part was made turned on its side. Applying that leaves the handle along the joined object's own X axis.
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    weight = bpy.context.object
    weight.name = "Dumbbell"
    weight.data.materials.append(metal("Steel", STEEL, 0.5))

    bevel = weight.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.004
    bevel.segments = 2

    return weight


def barbell(plate_radius=0.2):
    """An Olympic bar with a plate on each end, lying along its local X axis."""
    parts = []

    def cylinder(radius, depth, x, sides=32):
        bpy.ops.mesh.primitive_cylinder_add(
            radius=radius, depth=depth, vertices=sides, location=(x, 0, 0), rotation=(0, math.pi / 2, 0)
        )
        parts.append(bpy.context.object)

    cylinder(0.014, 2.0, 0)

    for direction in (-1, 1):
        cylinder(0.025, 0.36, direction * 0.84)
        cylinder(plate_radius, 0.05, direction * 0.7)
        cylinder(0.035, 0.03, direction * 0.74)

    bpy.ops.object.select_all(action="DESELECT")

    for part in parts:
        part.select_set(True)

    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    bar = bpy.context.object
    bar.name = "Barbell"
    # Dark and rough, like rubber-coated plates, so the big discs do not flare under the lights.
    bar.data.materials.append(metal("Bar steel", (0.02, 0.021, 0.024), 0.75))

    bevel = bar.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.004
    bevel.segments = 2

    return bar


def attach(rig, item, bone):
    """Makes an item follow a bone from where it currently is."""
    refresh()
    placed = item.matrix_world.copy()
    item.parent = rig
    item.parent_type = "BONE"
    item.parent_bone = bone
    refresh()
    item.matrix_world = placed
    refresh()


def hold(rig, item, side, palm_local):
    """Puts an item in a hand, lying across the palm, and makes it follow that hand."""
    refresh()
    bones = rig.pose.bones
    across, along, palm = hand_axes(rig, side, palm_local)
    knuckles = rig.matrix_world @ ((bones[f"finger2-1{side}"].head + bones[f"finger5-1{side}"].head) / 2)

    item.rotation_mode = "QUATERNION"
    item.rotation_quaternion = Vector((1, 0, 0)).rotation_difference(across)
    item.location = knuckles + along * 0.005 + palm * 0.032
    refresh()

    # Parent to the hand without moving the item from where it was just placed.
    placed = item.matrix_world.copy()
    item.parent = rig
    item.parent_type = "BONE"
    item.parent_bone = f"wrist{side}"
    refresh()
    item.matrix_world = placed


# --------------------------------------------------------------------------- the stage


def stage(target, distance, height, angle):
    """Background, lights and a camera looking at `target` from `angle` degrees round to the side."""
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
    scene.eevee.taa_render_samples = 32
    scene.render.fps = FPS
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"

    world = bpy.data.worlds.new("World")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (*INK, 1.0)
    scene.world = world

    def aim(thing, position):
        thing.location = position
        thing.rotation_euler = (Vector(target) - Vector(position)).to_track_quat("-Z", "Y").to_euler()

    def light(name, position, power, colour, size):
        data = bpy.data.lights.new(name, "AREA")
        data.energy, data.color, data.size = power, colour, size
        lamp = bpy.data.objects.new(name, data)
        scene.collection.objects.link(lamp)
        # Rear inspection needs its key light behind the figure too. Otherwise
        # the rim lights face the camera and wash out the glute/hamstring detail.
        lighting_turn = math.pi if math.cos(math.radians(angle)) < 0 else 0.0
        aim(lamp, Quaternion((0, 0, 1), lighting_turn) @ Vector(position))

    light("Key", (0.4, -2.3, 3.6), 115, (1.0, 0.96, 0.9), 2.5)
    light("Fill", (-2.4, -2.2, 1.0), 45, (0.8, 0.86, 1.0), 3.0)
    light("Rim left", (-2.0, 2.2, 2.4), 155, (0.84, 1.0, 0.92), 1.5)
    light("Rim right", (2.4, 2.0, 1.8), 115, (0.75, 0.84, 1.0), 1.5)

    camera = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    camera.data.lens = 70
    scene.collection.objects.link(camera)
    scene.camera = camera
    turn_angle = math.radians(angle)
    aim(camera, (math.sin(turn_angle) * distance, -math.cos(turn_angle) * distance, height))


def set_glow(amount, frame=None):
    """Sets how brightly the working muscles glow, on every material that has a glow, optionally as a keyframe."""
    for material in bpy.data.materials:
        node = material.node_tree.nodes.get("Glow") if material.node_tree else None

        if node:
            node.outputs[0].default_value = amount

            if frame is not None:
                node.outputs[0].keyframe_insert("default_value", frame=frame)


def fit_camera(scene):
    """Frame the projected silhouette across the rep, including the ends of the bar."""
    camera = scene.camera
    refresh()
    inverse = camera.matrix_world.inverted()
    low, high = numpy.full(2, numpy.inf), numpy.full(2, -numpy.inf)
    for frame in numpy.linspace(scene.frame_start, scene.frame_end, 11).round().astype(int):
        scene.frame_set(int(frame))
        graph = bpy.context.evaluated_depsgraph_get()
        for obj in scene.objects:
            if obj.type != "MESH" or obj.hide_render:
                continue
            mesh = obj.evaluated_get(graph)
            transform = numpy.array(inverse @ mesh.matrix_world)
            vertices = numpy.empty((len(mesh.data.vertices), 3), dtype=numpy.float32)
            mesh.data.vertices.foreach_get("co", vertices.ravel())
            if not len(vertices):
                continue
            eye = vertices @ transform[:3, :3].T + transform[:3, 3]
            if eye[:, 2].max() >= 0:
                raise ValueError(f"{obj.name} is behind the camera at frame {frame}")
            projected = eye[:, :2] / -eye[:, 2:]
            low = numpy.minimum(low, projected.min(0))
            high = numpy.maximum(high, projected.max(0))

    # Blender's AUTO sensor fit uses the longer image dimension for lens and shift.
    dimensions = numpy.array([scene.render.resolution_x, scene.render.resolution_y])
    scale = .92 / ((high - low) * dimensions.max() / dimensions).max()
    camera.data.lens = camera.data.sensor_width * scale
    camera.data.shift_x, camera.data.shift_y = (high + low) * .5 * scale
    print(f"FRAMING lens={camera.data.lens:.2f} mm")


# --------------------------------------------------------------------------- exercises


def dumbbell_curl(rig, model, neutral=False, alternating=False, cross_body=False, zottman=False):
    """Standing curls, with distinct neutral-grip and alternating-arm variants."""
    paint(model, primary=["biceps", "forearms"] if neutral or zottman else ["biceps"], secondary=[] if neutral or zottman else ["forearms"])

    frames = 144 if alternating else 120 if zottman else 72
    palms = model["palms"]
    weights = {side: dumbbell() for side in (".L", ".R")}

    for frame in range(frames + 1):
        # Up for the first 40%, a short squeeze at the top, then a slower way down.
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1.0 - ease(min(1.0, (beat - 0.5) / 0.5))
        working = []
        for side, out in ((".L", 1), (".R", -1)):
            if alternating:
                phase = 2 * beat - (0 if side == ".L" else 1)
                lift = 0 if phase < 0 or phase > 1 else (
                    ease(min(1.0, phase / 0.4)) if phase < 0.5 else 1 - ease((phase - 0.5) / 0.5)
                )
            working.append(lift)
            bend = math.radians(8 + 122 * lift)
            # Rotate at the top, then lower pronated for a Zottman curl.
            palm = Vector((-out, 0, 0)) if neutral else Vector((0, -math.cos(bend), math.sin(bend)))
            if zottman:
                rotation = math.pi * (ease(min(1, max(0, (beat - 0.4) / 0.1))) if beat < 0.9 else 1 - ease((beat - 0.9) / 0.1))
                palm = Quaternion(Vector((out * 0.07, -math.sin(bend), -math.cos(bend))).normalized(), rotation) @ palm
            # Palms face forward at the bottom and the shoulders at the top.
            pose_arm(
                rig, side,
                upper=(out * 0.1, 0.03, -1),
                fore=(-out * 0.65 * math.sin(bend), -0.76 * math.sin(bend), -math.cos(bend)) if cross_body else (out * 0.07, -math.sin(bend), -math.cos(bend)),
                palm_local=palms[side],
                palm_faces=palm,
            )

            if frame == 0:
                grip(rig, side, palms[side])
                hold(rig, weights[side], side, palms[side])

        keyframe(rig, frame + 1)
        set_glow(0.9 + 2.2 * max(working), frame=frame + 1)

    stage(target=(0, 0, 0.85), distance=3.6, height=1.05, angle=float(os.environ.get("TRAINER_ANGLE", "32")))

    return frames


def squat(rig, model, bodyweight=False):
    """Barbell back squat: bar across the upper back, hips down and back until the thighs are level."""
    paint(model, primary=["quads", "glutes"], secondary=["hamstrings", "adductors", "lower back"])

    frames = 96
    palms = model["palms"]
    hip, knee, ankle = (joint(rig, f"{bone}.L") for bone in ("upperleg01", "lowerleg01", "foot"))
    shoulder = joint(rig, "upperarm01.L")
    thigh, shin = (knee - hip).length, (ankle - knee).length
    toe_out = math.radians(22)
    feet = {}

    for side, mirror in ((".L", 1), (".R", -1)):
        frame = rig.matrix_world.to_quaternion() @ rig.data.bones[f"foot{side}"].matrix_local.to_quaternion()
        splay = Quaternion((0, 0, 1), mirror * toe_out)
        feet[side] = (
            Vector((mirror * (hip.x + 0.075), ankle.y, ankle.z)),
            splay @ (frame @ Y()),
            splay @ (frame @ Vector((1, 0, 0))),
            Vector((mirror * math.sin(toe_out), -math.cos(toe_out), 0)),
        )

    # Standing: legs all but straight over the feet. Bottom: hips back and down to knee height.
    spread = feet[".L"][0].x - hip.x
    standing = Vector((hip.x, ankle.y, ankle.z + math.sqrt(((thigh + shin) * 0.995) ** 2 - spread ** 2)))
    bottom = Vector((hip.x, ankle.y - 0.42 * shin + 0.9 * thigh, ankle.z + 0.92 * shin))

    # The bar rests on the muscle across the top of the back, just below the neck.
    bar = None if bodyweight else barbell()
    wrist_offsets = {}
    height = shoulder.z + 0.035
    skin, _ = measure(model["body"])
    behind = skin[(numpy.abs(skin[:, 0] - 0.06) < 0.03) & (numpy.abs(skin[:, 2] - height) < 0.02) & (numpy.arange(len(skin)) < len(model["closed"]))]
    if bar:
        bar.location = (0, behind[:, 1].max() + 0.016, height)
        attach(rig, bar, "spine01")

    for frame in range(frames + 1):
        beat = frame / frames
        depth = ease(min(1.0, beat / 0.45)) if beat < 0.5 else 1.0 - ease(min(1.0, (beat - 0.5) / 0.45))
        lean = math.radians(4 + 36 * depth)
        place_hips(rig, standing.lerp(bottom, depth), lean)
        tilt = Quaternion((1, 0, 0), lean)

        # Keep the head up as the trunk leans.
        neck = rig.pose.bones["neck01"]
        neck.rotation_mode = "QUATERNION"
        neck.rotation_quaternion = Quaternion()
        turn(rig, "neck01", (1, 0, 0), -0.6 * lean)

        for side, mirror in ((".L", 1), (".R", -1)):
            foot, ahead, across, knee_way = feet[side]
            reach_leg(rig, side, foot, knee_way, ahead, across)

            if bodyweight:
                pose_arm(rig, side, tilt @ Vector((mirror * 0.1, -1, 0.1)),
                         tilt @ Vector((mirror * 0.1, -1, 0.1)), palms[side], (0, 0, -1))
            else:
                grip_point = bar.matrix_world.translation + Vector((mirror * 0.34, 0, 0))
                # Shoulder and bar move together. Solve once in the torso frame.
                offset = wrist_offsets.get(side, Vector((0, 0.03, -0.075)))
                for _ in range(16):
                    reach_arm(rig, side, grip_point + tilt @ offset,
                              tilt @ Vector((mirror * 0.25, 0.5, -1)),
                              palms[side], tilt @ Vector((0, -1, 0.2)))
                    error = grip_point - bar_grip(rig, side, palms[side])
                    if error.length < .0003:
                        break
                    offset += tilt.inverted() @ error * .7
                if frame == 0:
                    wrist_offsets[side] = offset
                    grip(rig, side, palms[side], curl=1.15)
                    rig[f"grip_palm{side}"] = list(palms[side])
        keyframe(rig, frame + 1)
        contract(model, 1 - depth, frame + 1)
        set_glow(0.9 + 2.2 * depth, frame=frame + 1)

    stage(target=(0, 0.08, 0.78), distance=4.3, height=0.95, angle=float(os.environ.get("TRAINER_ANGLE", "40")))

    return frames


def bar_grip(rig, side, palm_local):
    """The centre of a bar held across the fingers, using the same placement as hold()."""
    _, along, palm = hand_axes(rig, side, palm_local)
    bones = rig.pose.bones
    knuckles = rig.matrix_world @ ((bones[f"finger2-1{side}"].head + bones[f"finger5-1{side}"].head) / 2)

    return knuckles + along * 0.005 + palm * 0.032


def deadlift(rig, model):
    """Conventional deadlift: straight arms, planted feet and a vertical bar path."""
    paint(model, primary=["glutes", "hamstrings"], secondary=["quads", "adductors", "lower back", "lats", "traps", "forearms"])
    frames = 120
    palms = model["palms"]
    hip, knee, ankle = (joint(rig, f"{bone}.L") for bone in ("upperleg01", "lowerleg01", "foot"))
    thigh, shin = (knee - hip).length, (ankle - knee).length
    spread = 0.025
    standing = Vector((hip.x, ankle.y, ankle.z + math.sqrt(((thigh + shin) * 0.995) ** 2 - spread ** 2)))
    feet = {}

    for side, mirror in ((".L", 1), (".R", -1)):
        foot_frame = rig.matrix_world.to_quaternion() @ rig.data.bones[f"foot{side}"].matrix_local.to_quaternion()
        splay = Quaternion((0, 0, 1), mirror * math.radians(8))
        feet[side] = (
            Vector((mirror * (hip.x + spread), ankle.y, ankle.z)),
            splay @ (foot_frame @ Y()),
            splay @ (foot_frame @ Vector((1, 0, 0))),
            Vector((mirror * 0.12, -1, 0)),
        )

    def arms(lift):
        for side, mirror in ((".L", 1), (".R", -1)):
            direction = Vector((mirror * 0.10, 0.042 - 0.30 * lift, -1))
            pose_arm(rig, side, direction, direction, palms[side], (0, 1, 0))

    # Measure lockout with this trainer's actual arm/hand lengths. This makes
    # the bar meet the hands without bending the elbows to chase a guessed path.
    place_hips(rig, standing, 0)
    arms(1)
    for side in (".L", ".R"):
        grip(rig, side, palms[side], curl=1.15)
        rig[f"grip_palm{side}"] = list(palms[side])
    lockout = bar_grip(rig, ".L", palms[".L"])
    shoes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and "shoes" in obj.name.lower()]
    floor = min(measure(obj)[0][:, 2].min() for obj in shoes)
    plate_radius = 0.225
    bar = barbell(plate_radius=plate_radius)
    bottom = floor + plate_radius

    for frame in range(frames + 1):
        beat = frame / frames
        if beat < 0.38:
            lift = ease(beat / 0.38)
        elif beat < 0.48:
            lift = 1.0
        else:
            lift = 1.0 - ease(min(1.0, (beat - 0.48) / 0.44))

        lean = math.radians(66) * (1.0 - lift ** 1.5)
        place_hips(rig, standing, lean)
        arms(lift)
        contact = bar_grip(rig, ".L", palms[".L"])
        bar.location = (0, lockout.y, bottom + (lockout.z - bottom) * lift)
        # Move the trunk so its straight-arm grip meets the bar. The legs then
        # solve back to the fixed ankles, giving coordinated hip/knee extension.
        shift = Vector((0, bar.location.y - contact.y, bar.location.z - contact.z))
        place_hips(rig, standing + shift, lean)
        arms(lift)

        neck = rig.pose.bones["neck01"]
        neck.rotation_mode = "QUATERNION"
        neck.rotation_quaternion = Quaternion()
        turn(rig, "neck01", (1, 0, 0), -0.15 * lean)

        for side in (".L", ".R"):
            foot, ahead, across, knee_way = feet[side]
            reach_leg(rig, side, foot, knee_way, ahead, across)

        keyframe(rig, frame + 1)
        bar.keyframe_insert("location", frame=frame + 1)
        contract(model, lift, frame + 1)
        set_glow(1.0 + 1.8 * math.sin(math.pi * lift), frame=frame + 1)

    bar["floor_height"] = float(floor)
    bar["plate_radius"] = plate_radius
    angle = float(os.environ.get("TRAINER_ANGLE", "50"))
    stage(target=(0, 0.06, 0.79), distance=4.6 if math.cos(math.radians(angle)) < 0 else 4.3, height=1.0, angle=angle)

    return frames


def rest(rig, model):
    """No movement: the trainer as generated, for checking the model itself."""
    paint(model, primary=sorted({part.group for part in model["parts"]}), secondary=[])
    set_glow(0.0)
    stage(target=(0, 0, 0.86), distance=4.3, height=1.0, angle=float(os.environ.get("TRAINER_ANGLE", "25")))

    return 1


def bench_press(rig, model, incline=0, dumbbells=False, grip_width=0.37, paused=False, floor=False, smith=False, setup_only=False):
    """Bench press with planted feet, a supported torso and vertical load at lockout."""
    narrow = not dumbbells and grip_width < 0.27
    if not setup_only:
        paint(model, primary=["shoulders"] if incline >= 60 else ["triceps", "chest"] if narrow or floor else ["chest"],
              secondary=["triceps", "traps"] if incline >= 60 else ["shoulders"] if narrow or floor else ["triceps", "shoulders"])
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    ankle = joint(rig, "foot.L")
    slope = math.radians(incline)
    place_hips(rig, (hip.x, 0, 0.20 if floor else 0.57), -math.pi / 2 + slope)
    shoulder = rig.matrix_world @ rig.pose.bones["upperarm01.L"].head

    padding = fabric("Bench padding", (0.026, 0.033, 0.043))
    steel = metal("Bench frame", (0.09, 0.1, 0.12), 0.7)
    beam_height = 0.12 if incline < 0 else 0.33

    def block(name, location, dimensions, material):
        bpy.ops.mesh.primitive_cube_add(size=1, location=location)
        obj = bpy.context.object
        obj.name = name
        obj.dimensions = dimensions
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        obj.data.materials.append(material)
        bevel = obj.modifiers.new("Rounded edges", "BEVEL")
        bevel.width, bevel.segments = 0.018, 3
        return obj

    if floor:
        block("Floor press mat", (0, 0.25, 0.025), (1.2, 1.7, 0.05), padding)
    else:
        if incline:
            block("Bench seat", (0, -0.13, 0.43), (0.29, 0.35, 0.09), padding)
            back = block("Bench backrest", (0, 0.5 * math.cos(slope), 0.43 + 0.5 * math.sin(slope)), (0.29, 1.05, 0.09), padding)
            back.rotation_euler.x = slope
            base = Vector((0, 0.65, beam_height))
            supported = Vector((0, 0.65 * math.cos(slope), 0.43 + 0.65 * math.sin(slope)))
            support = block("Backrest support", (base + supported) / 2, (0.06, 0.06, (supported - base).length), steel)
            support.rotation_mode = "QUATERNION"
            support.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(supported - base)
        else:
            block("Bench cushion", (0, 0.38, 0.43), (0.29, 1.35, 0.09), padding)
        block("Bench beam", (0, 0.38, beam_height), (0.08, 1.1, 0.08), steel)
        for y in (-0.1, 0.88):
            top = min(0.385, 0.385 + y * math.tan(slope)) if incline < 0 else 0.34
            block("Bench leg", (0, y, (top + 0.02) / 2), (0.07, 0.07, top - 0.02), steel)
            block("Bench foot", (0, y, 0.035), (0.55, 0.13, 0.07), steel)
    
    for side, mirror in ((".L", 1), (".R", -1)):
        foot_frame = rig.matrix_world.to_quaternion() @ rig.data.bones[f"foot{side}"].matrix_local.to_quaternion()
        foot = (mirror * 0.17, -0.52, 0.38) if incline < 0 else (mirror * 0.27, -0.48, ankle.z)
        pole = (mirror * 0.1, 0, 1) if incline < 0 else (mirror * 0.3, -1, 0)
        reach_leg(rig, side, foot, pole,
                  foot_frame @ Y(), foot_frame @ Vector((1, 0, 0)))
    if incline < 0:
        shoes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and "shoes" in obj.name.lower()]
        points = posed_mesh_points(shoes)
        insteps = points[numpy.abs(points[:, 1] + 0.60) < 0.06]
        pad_height = max(float(point[2]) + math.sqrt(0.06 ** 2 - (float(point[1]) + 0.60) ** 2) for point in insteps)
        block("Decline foot restraint support", (0, -0.60, (pad_height + 0.04) / 2), (0.055, 0.055, pad_height - 0.04), steel)
        block("Decline frame extension", (0, -0.32, 0.08), (0.06, 0.62, 0.06), steel)
        block("Decline front base", (0, -0.60, 0.035), (0.70, 0.13, 0.07), steel)
        bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.06, depth=0.56, location=(0, -0.60, pad_height), rotation=(0, math.pi / 2, 0))
        bpy.context.object.name = "Decline ankle restraint"
        bpy.context.object.data.materials.append(padding)

    # Calibrate lockout to this rig's actual arm and hand lengths at the
    # required grip width, rather than asking IK to reach a guessed height.
    # The head lies along +Y. An overhand press faces the palms toward the feet.
    palm_faces = (0, -1, 0)
    top_width = 0.21 if dumbbells else grip_width
    low, high = 0.0, 2.0
    for _ in range(14):
        outward = (low + high) / 2
        direction = (outward, 0, 1)
        pose_arm(rig, ".L", direction, direction, palms[".L"], palm_faces)
        lockout = bar_grip(rig, ".L", palms[".L"])
        if lockout.x < top_width:
            low = outward
        else:
            high = outward
    bar = None if dumbbells else barbell(plate_radius=0.16)
    if bar:
        rig["shaft_clearance"] = True
    weights = {side: dumbbell() for side in (".L", ".R")} if dumbbells else {}
    bottom_y, bottom_z = shoulder.y - 0.16, shoulder.z + 0.19
    if incline >= 60 and not dumbbells:
        bottom_y, bottom_z = shoulder.y - 0.24, shoulder.z + 0.07
    if incline < 60 or not dumbbells:
        # Fit the bottom of the press to the actual chest, including its
        # inclination, rather than leaving a fixed gap above the shoulders.
        for side, mirror in ((".L", 1), (".R", -1)):
            pose_arm(rig, side, (mirror * 0.8, -0.3, -0.3), (0, 0, 1), palms[side], palm_faces)
        origins = [(x, bottom_y, 3) if incline < 60 else (x, -3, bottom_z) for x in (-0.15, -0.08, 0, 0.08, 0.15)]
        contacts = surface_contacts(model["body"], origins, (0, 0, -1) if incline < 60 else (0, 1, 0))
        if not contacts:
            raise ValueError("Cannot locate the chest for the press")
        if incline < 60:
            bottom_z = max(contact.z for contact in contacts) + 0.018
        else:
            bottom_y = min(contact.y for contact in contacts) - 0.018
        print(f"MOTION calibrated press bottom y={bottom_y:.6f}, z={bottom_z:.6f} m")
    if floor:
        low, high = bottom_z, lockout.z - 0.02
        for _ in range(12):
            trial = (low + high) / 2
            for side, mirror in ((".L", 1), (".R", -1)):
                contact = Vector((mirror * (0.4 if dumbbells else grip_width), bottom_y, trial))
                wrist = contact + Vector((0, 0.025, -0.075))
                for _ in range(28):
                    reach_arm(rig, side, wrist, (mirror, -0.5, -0.5), palms[side], palm_faces)
                    error = contact - bar_grip(rig, side, palms[side])
                    if error.length < 0.0003:
                        break
                    wrist += error * 0.5
            elbow = rig.matrix_world @ rig.pose.bones["lowerarm01.L"].head
            contacts = surface_contacts(model["body"], [(elbow.x + dx, elbow.y + dy, -1) for dx in (-0.015, 0, 0.015) for dy in (-0.015, 0, 0.015)], (0, 0, 1))
            if not contacts:
                raise ValueError("Cannot locate floor press elbow surface")
            if min(point.z for point in contacts) < 0.052:
                low = trial
            else:
                high = trial
        bottom_z = high
        print(f"SUPPORT floor press bottom={bottom_z:.6f} m, elbow surface fitted to mat")
    sliders = []
    if smith:
        reach_squared = (lockout - shoulder).length_squared
        lockout.y = bottom_y
        lockout.z = shoulder.z + math.sqrt(reach_squared - (grip_width - shoulder.x) ** 2 - (bottom_y - shoulder.y) ** 2) - 0.004
        direction = Vector((0, lockout.y - bottom_y, lockout.z - bottom_z)).normalized()
        start = Vector((0, bottom_y, bottom_z)) - direction * 0.35
        end = Vector((0, lockout.y, lockout.z)) + direction * 0.25
        for mirror in (-1, 1):
            offset = Vector((mirror * 0.88, 0, 0))
            span = end - start
            bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.022, depth=span.length, location=(start + end) / 2 + offset)
            guide = bpy.context.object
            guide.name = "Smith guide rail"
            guide.rotation_mode = "QUATERNION"
            guide.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(span)
            guide.data.materials.append(steel)
            block("Smith upright", (mirror * 0.98, end.y, end.z / 2), (0.07, 0.08, end.z), steel)
            block("Smith lower rail bracket", (mirror * 0.93, start.y, start.z), (0.20, 0.08, 0.06), steel)
            block("Smith base", (mirror * 0.98, 0.2, 0.035), (0.15, 1.65, 0.07), steel)
            bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.04, depth=0.14)
            slider = bpy.context.object
            slider.name = "Smith sliding collar"
            slider.rotation_mode = "QUATERNION"
            slider.rotation_quaternion = guide.rotation_quaternion
            slider.data.materials.append(steel)
            sliders.append((slider, offset))
        block("Smith crossbeam", (0, end.y, end.z), (2.05, 0.08, 0.08), steel)
    frames = 120 if paused else 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        if paused:
            lift = ease(max(0, min(1, (beat - 0.18) / 0.32))) if beat < 0.58 else 1 - ease(min(1, (beat - 0.58) / 0.32))
        travel = ease(max(0, min(1, (lift - 0.55) / 0.45))) if incline >= 60 and not dumbbells and not smith else lift
        start_y = bottom_y
        if incline >= 60 and not dumbbells and not smith:
            departure = ease(min(1, lift / 0.20))
            start_y = bottom_y * (1 - departure) + (shoulder.y - 0.24) * departure
        centre = Vector((0, start_y * (1 - travel) + lockout.y * travel,
                         bottom_z + (lockout.z - bottom_z - 0.003) * lift))
        if bar:
            bar.location = centre
        for slider, offset in sliders:
            slider.location = centre + offset
            slider.keyframe_insert("location", frame=frame + 1)
        for side, mirror in ((".L", 1), (".R", -1)):
            width = 0.4 - 0.19 * lift if dumbbells else grip_width
            contact = centre + Vector((mirror * width, 0, 0))
            wrist = contact + Vector((0, 0.025, -0.075)) if frame in (0, frames) else (
                rig.matrix_world @ rig.pose.bones[f"wrist{side}"].head
                + contact - bar_grip(rig, side, palms[side])
            )
            # Solve the wrist from the actual finger contact rather than a
            # guessed offset, keeping both hands wrapped around the shaft.
            for _ in range(28):
                reach_arm(rig, side, wrist, (mirror, -0.5, -0.5), palms[side], palm_faces)
                error = contact - bar_grip(rig, side, palms[side])
                if error.length < 0.0003:
                    break
                wrist += error * 0.5
            if frame == 0:
                grip(rig, side, palms[side], curl=1.15)
                rig[f"grip_palm{side}"] = list(palms[side])
                if dumbbells:
                    hold(rig, weights[side], side, palms[side])
        keyframe(rig, frame + 1)
        if bar:
            bar.keyframe_insert("location", frame=frame + 1)
        contract(model, lift, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)

    if not setup_only:
        stage(target=(0, 0.25, 0.72), distance=3.6, height=3.6, angle=float(os.environ.get("TRAINER_ANGLE", "61")))
        for lamp in bpy.data.lights:
            lamp.energy *= 0.65
    return frames


def planted_stance(rig, spread=0.04):
    """Capture fixed ankle positions and foot axes before moving the pelvis."""
    feet = {}
    for side, mirror in ((".L", 1), (".R", -1)):
        foot_frame = rig.matrix_world.to_quaternion() @ rig.data.bones[f"foot{side}"].matrix_local.to_quaternion()
        ankle = joint(rig, f"foot{side}")
        ankle.x += mirror * spread
        feet[side] = (ankle, foot_frame @ Y(), foot_frame @ Vector((1, 0, 0)))
    return feet


def solve_stance(rig, feet):
    for side, mirror in ((".L", 1), (".R", -1)):
        ankle, ahead, across = feet[side]
        reach_leg(rig, side, ankle, (mirror * 0.12, -1, 0), ahead, across)


def grasp_bar(rig, palms, centre, width, pole=(0.5, 0.5, 0), palm_faces=(0, 1, 0)):
    """Solve each hand to a bar parallel to X, including the palm offset."""
    for side, mirror in ((".L", 1), (".R", -1)):
        contact = Vector(centre) + Vector((mirror * width, 0, 0))
        # Adjacent animation frames have nearly identical hand orientation.
        # Warm-start from that pose instead of discarding it every frame.
        wrist = rig.matrix_world @ rig.pose.bones[f"wrist{side}"].head
        wrist += contact - bar_grip(rig, side, palms[side])
        for _ in range(28):
            reach_arm(rig, side, wrist, (mirror * pole[0], pole[1], pole[2]), palms[side], palm_faces)
            error = contact - bar_grip(rig, side, palms[side])
            if error.length < 0.0003:
                break
            wrist += error
        if error.length > 0.005:
            raise ValueError(f"Bar contact unreachable for {side}: {error.length:.4f} m")


def upright_row(rig, model, dumbbells=False, cable_load=False):
    """Standing upright row, with elbows leading the load out and upward."""
    paint(model, primary=["shoulders", "traps"], secondary=["biceps", "forearms"])
    palms = model["palms"]
    shoulder = joint(rig, "upperarm01.L")
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.15, -0.18, -1), (mirror * 0.1, -0.25, -1), palms[side], (0, 1, 0))
    bottom = bar_grip(rig, ".L", palms[".L"])
    if cable_load:
        steel, stack = high_cable_tower(height=2.0, y=-1.0)
        for z in (0.1, 2.0):
            bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.065, depth=0.04,
                                              location=(0, -1, z), rotation=(0, math.pi / 2, 0))
            bpy.context.object.name = "Curl cable pulley"
            bpy.context.object.data.materials.append(steel)
            equipment_box("Curl pulley axle bracket", (0, -1.05, z), (0.12, 0.12, 0.04), steel)
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.75, rotation=(0, math.pi / 2, 0))
        bar = bpy.context.object
        bar.name = "Cable curl bar"
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        bar.data.materials.append(steel)
        rig["grip_bar"] = bar.name
        cable = cable_segment("Low curl cable", steel)
        return_cable = cable_segment("Curl stack cable", steel)
        position_cable(cable_segment("Curl tower cable", steel), (0, -1, 0.1), (0, -1, 2), 1)
    else:
        bar = None if dumbbells else barbell(plate_radius=0.12)
    weights = {side: dumbbell() for side in (".L", ".R")} if dumbbells else {}
    if bar:
        rig["shaft_clearance"] = True
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        centre = Vector((0, bottom.y - 0.16 * lift, bottom.z + (shoulder.z - 0.25 - bottom.z) * lift))
        grasp_bar(rig, palms, centre, 0.25, pole=(1, 0, 0.3), palm_faces=(0, 1, 0))
        if bar:
            bar.location = centre
            bar.keyframe_insert("location", frame=frame + 1)
        if cable_load:
            position_cable(cable, (0, -1, 0.1), bar.location, frame + 1)
            stack.location.z = 0.28 + 0.35 * lift
            stack.keyframe_insert("location", frame=frame + 1)
            position_cable(return_cable, (0, -1, 2), stack.location + Vector((0, 0, 0.2)), frame + 1)
        if frame == 0:
            for side in (".L", ".R"):
                grip(rig, side, palms[side])
                if dumbbells:
                    hold(rig, weights[side], side, palms[side])
                else:
                    rig[f"grip_palm{side}"] = list(palms[side])
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, -0.3 if cable_load else 0, 0.95), distance=5.2 if cable_load else 4.8, height=1.2, angle=float(os.environ.get("TRAINER_ANGLE", "35")))
    return frames


def reverse_fly(rig, model):
    """Bent-over dumbbell reverse fly with a fixed hinge and soft elbows."""
    paint(model, primary=["shoulders", "upper back"], secondary=["traps", "lower back"])
    palms = model["palms"]
    feet = planted_stance(rig)
    hip = joint(rig, "upperleg01.L")
    place_hips(rig, hip + Vector((0, 0.15, -0.04)), math.radians(55))
    solve_stance(rig, feet)
    weights = {side: dumbbell() for side in (".L", ".R")}
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        angle = math.radians(8 + 77 * lift)
        for side, mirror in ((".L", 1), (".R", -1)):
            pose_arm(rig, side,
                     (mirror * math.sin(angle), 0.10 * lift, -math.cos(angle)),
                     (mirror * math.sin(angle), -0.15, -math.cos(angle)), palms[side],
                     (-mirror * math.cos(angle), 0, -math.sin(angle)))
            if frame == 0:
                grip(rig, side, palms[side])
                hold(rig, weights[side], side, palms[side])
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, -0.1, 0.9), distance=5, height=1.8, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


def barbell_row(rig, model, dumbbells=False, underhand=False):
    """Bent-over row: hold the hip hinge while pulling to the lower ribs."""
    paint(model, primary=["lats", "upper back"], secondary=["biceps", "lower back", "forearms"])
    palms = model["palms"]
    feet = planted_stance(rig)
    hip = joint(rig, "upperleg01.L")
    place_hips(rig, hip + Vector((0, 0.15, -0.04)), math.radians(55))
    solve_stance(rig, feet)
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.15, -0.04, -1), (mirror * 0.15, -0.04, -1), palms[side], (0, -1, 0) if underhand else (0, 1, 0))
    bottom = bar_grip(rig, ".L", palms[".L"])
    bottom.z += 0.025
    top = Vector((bottom.x, hip.y - 0.10, hip.z + 0.06))
    if dumbbells:
        bar = bpy.data.objects.new("Row hand path", None)
        bpy.context.collection.objects.link(bar)
        weights = {side: dumbbell() for side in (".L", ".R")}
    else:
        bar = barbell(plate_radius=0.16)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        pull = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        centre = bottom.lerp(top, pull)
        bar.location = (0, centre.y, centre.z)
        grasp_bar(rig, palms, bar.location, 0.29, pole=(0.3, 1, 0), palm_faces=(0, -1, 0) if underhand else (0, 1, 0))
        if frame == 0:
            for side in (".L", ".R"):
                grip(rig, side, palms[side], curl=1.15)
                if dumbbells:
                    hold(rig, weights[side], side, palms[side])
                else:
                    rig[f"grip_palm{side}"] = list(palms[side])
        keyframe(rig, frame + 1)
        bar.keyframe_insert("location", frame=frame + 1)
        set_glow(0.9 + 1.8 * pull, frame=frame + 1)
    stage(target=(0, 0, 0.83), distance=5.0, height=1.8, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


def overhead_press(rig, model):
    """Standing strict press, clearing the face before finishing overhead."""
    paint(model, primary=["shoulders"], secondary=["triceps", "traps", "abs"])
    palms = model["palms"]
    feet = planted_stance(rig)
    hip = joint(rig, "upperleg01.L")
    place_hips(rig, hip + Vector((0, 0, -0.015)), 0)
    solve_stance(rig, feet)
    shoulder = rig.matrix_world @ rig.pose.bones["upperarm01.L"].head
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.18, 0, 1), (mirror * 0.18, 0, 1), palms[side], (0, 1, 0))
    lockout = bar_grip(rig, ".L", palms[".L"])
    bar = barbell(plate_radius=0.14)
    rig["shaft_clearance"] = True
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.8, -0.3, -0.3), (0, 0, 1), palms[side], (0, 1, 0))
    contacts = surface_contacts(model["body"], [(x, -3, shoulder.z + 0.07) for x in (-0.15, -0.08, 0, 0.08, 0.15)], (0, 1, 0))
    if not contacts:
        raise ValueError("Cannot locate the chest for the overhead press")
    bottom_y = min(contact.y for contact in contacts) - 0.018
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        # Keep the bar forward of the head until it clears forehead height.
        overhead = ease(max(0, min(1, (lift - 0.55) / 0.45)))
        # Move forward immediately off the chest: a delayed eased departure
        # intersects the throat near the bottom of the standing press.
        departure = min(1, lift / 0.08)
        start_y = bottom_y * (1 - departure) + (shoulder.y - 0.24) * departure
        bar.location = (0, start_y * (1 - overhead) + lockout.y * overhead,
                        shoulder.z + 0.07 + (lockout.z - shoulder.z - 0.072) * lift)
        for side, mirror in ((".L", 1), (".R", -1)):
            contact = bar.location + Vector((mirror * lockout.x, 0, 0))
            wrist = contact + Vector((0, 0.025, -0.075)) if frame in (0, frames) else (
                rig.matrix_world @ rig.pose.bones[f"wrist{side}"].head
                + contact - bar_grip(rig, side, palms[side])
            )
            for _ in range(28):
                reach_arm(rig, side, wrist, (mirror * 0.4, -1, -1), palms[side], (0, 1, 0))
                error = contact - bar_grip(rig, side, palms[side])
                if error.length < 0.0003:
                    break
                # Near a straight elbow the undamped fixed-point solve
                # oscillates between two poses. Half steps converge there.
                wrist += error * 0.5
            if frame == 0:
                grip(rig, side, palms[side], curl=1.15)
                rig[f"grip_palm{side}"] = list(palms[side])
        keyframe(rig, frame + 1)
        bar.keyframe_insert("location", frame=frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, 0, 1.12), distance=5.4, height=1.3, angle=float(os.environ.get("TRAINER_ANGLE", "45")))
    return frames


def incline_dumbbell_curl(rig, model):
    """Supported incline curl with the upper arms hanging behind the torso."""
    frames = bench_press(rig, model, incline=45, dumbbells=True, setup_only=True)
    paint(model, primary=["biceps"], secondary=["forearms"])
    palms = model["palms"]
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        bend = math.radians(8 + 122 * lift)
        for side, mirror in ((".L", 1), (".R", -1)):
            pose_arm(rig, side, (mirror * 0.14, 0.05, -1),
                     (mirror * 0.07, -math.sin(bend), -math.cos(bend)),
                     palms[side], (0, -math.cos(bend), math.sin(bend)))
        keyframe(rig, frame + 1)
        set_glow(0.9 + 2.2 * lift, frame=frame + 1)
    stage(target=(0, 0.1, 0.85), distance=4.7, height=1.35, angle=float(os.environ.get("TRAINER_ANGLE", "50")))
    return frames


def barbell_curl(rig, model, reverse=False, cable_load=False):
    """Standing supinated barbell curl with fixed upper-arm position."""
    paint(model, primary=["forearms", "biceps"] if reverse else ["biceps"], secondary=[] if reverse else ["forearms"])
    palms = model["palms"]
    if cable_load:
        steel, stack = high_cable_tower(height=2.0, y=-1.0)
        for z in (0.1, 2.0):
            bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.065, depth=0.04,
                                              location=(0, -1, z), rotation=(0, math.pi / 2, 0))
            bpy.context.object.name = "Curl cable pulley"
            bpy.context.object.data.materials.append(steel)
            equipment_box("Curl pulley axle bracket", (0, -1.05, z), (0.12, 0.12, 0.04), steel)
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.75, rotation=(0, math.pi / 2, 0))
        bar = bpy.context.object
        bar.name = "Cable curl bar"
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        bar.data.materials.append(steel)
        rig["grip_bar"] = bar.name
        cable = cable_segment("Low curl cable", steel)
        return_cable = cable_segment("Curl stack cable", steel)
        position_cable(cable_segment("Curl tower cable", steel), (0, -1, 0.1), (0, -1, 2), 1)
    else:
        bar = barbell(plate_radius=0.12)
    rig["shaft_clearance"] = True
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        bend = math.radians(22 + 108 * lift)
        for side, mirror in ((".L", 1), (".R", -1)):
            pose_arm(rig, side, (mirror * 0.1, 0.03, -1),
                     (mirror * 0.07, -math.sin(bend), -math.cos(bend)),
                     palms[side], (0, math.cos(bend), -math.sin(bend)) if reverse else (0, -math.cos(bend), math.sin(bend)))
            if frame == 0:
                grip(rig, side, palms[side])
                rig[f"grip_palm{side}"] = list(palms[side])
        contacts = [bar_grip(rig, side, palms[side]) for side in (".L", ".R")]
        bar.location = (contacts[0] + contacts[1]) / 2
        bar.keyframe_insert("location", frame=frame + 1)
        if cable_load:
            position_cable(cable, (0, -1, 0.1), bar.location, frame + 1)
            stack.location.z = 0.28 + 0.35 * lift
            stack.keyframe_insert("location", frame=frame + 1)
            position_cable(return_cable, (0, -1, 2), stack.location + Vector((0, 0, 0.2)), frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 2.2 * lift, frame=frame + 1)
    stage(target=(0, -0.3 if cable_load else 0, 0.9), distance=5.0 if cable_load else 4.5, height=1.1, angle=float(os.environ.get("TRAINER_ANGLE", "32")))
    return frames


def standing_dumbbell_press(rig, model):
    """Strict standing dumbbell press with independent weights and a braced trunk."""
    paint(model, primary=["shoulders"], secondary=["triceps", "traps", "abs"])
    palms = model["palms"]
    feet = planted_stance(rig)
    hip = joint(rig, "upperleg01.L")
    place_hips(rig, hip + Vector((0, 0, -0.015)), 0)
    solve_stance(rig, feet)
    weights = {side: dumbbell() for side in (".L", ".R")}
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        for side, mirror in ((".L", 1), (".R", -1)):
            angle = math.radians(85 * lift)
            pose_arm(rig, side,
                     (mirror * math.cos(angle), -0.12, math.sin(angle)),
                     (mirror * 0.10, 0, 1), palms[side], (0, 1, 0))
            if frame == 0:
                grip(rig, side, palms[side])
                hold(rig, weights[side], side, palms[side])
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, 0, 1.1), distance=5.2, height=1.3, angle=float(os.environ.get("TRAINER_ANGLE", "35")))
    return frames


def romanian_deadlift(rig, model, dumbbells=False, stiff=False):
    """Standing-start hip hinge: soft knees, straight arms, bar kept close."""
    paint(model, primary=["hamstrings", "glutes"], secondary=["lower back", "forearms"])
    rig["hinge"] = not dumbbells
    palms = model["palms"]
    feet = planted_stance(rig, spread=0.025)
    hip = joint(rig, "upperleg01.L")
    knee = joint(rig, "lowerleg01.L")
    ankle = feet[".L"][0]
    leg_reach = ((knee - hip).length + (joint(rig, "foot.L") - knee).length) * (0.999 if stiff else 0.985)
    standing = hip + Vector((0, 0, -0.018))
    bar = None if dumbbells else barbell(plate_radius=0.2)
    weights = {side: dumbbell() for side in (".L", ".R")} if dumbbells else {}
    frames = 120

    def arms(depth):
        for side, mirror in ((".L", 1), (".R", -1)):
            direction = (mirror * 0.12, -0.32 + 0.59 * depth, -1)
            pose_arm(rig, side, direction, direction, palms[side], (-mirror, 0, 0) if dumbbells else (0, 1, 0))

    place_hips(rig, standing, 0)
    arms(0)
    forward = bar_grip(rig, ".L", palms[".L"]).y
    for frame in range(frames + 1):
        beat = frame / frames
        depth = ease(min(1.0, beat / 0.45)) if beat < 0.55 else 1 - ease(min(1.0, (beat - 0.55) / 0.4))
        lean = math.radians(65) * depth
        pelvis = standing.copy()
        place_hips(rig, pelvis, lean)
        arms(depth)
        contact = bar_grip(rig, ".L", palms[".L"])
        pelvis.y += forward - contact.y
        # Hold a small knee bend while the hips move back. A guessed vertical
        # drop can overextend the legs and pull the feet away from the floor.
        horizontal = (pelvis.x - ankle.x) ** 2 + (pelvis.y - ankle.y) ** 2
        pelvis.z = ankle.z + math.sqrt(leg_reach ** 2 - horizontal)
        place_hips(rig, pelvis, lean)
        arms(depth)
        solve_stance(rig, feet)
        contact = bar_grip(rig, ".L", palms[".L"])
        if bar:
            bar.location = (0, contact.y, contact.z)
        if frame == 0:
            for side in (".L", ".R"):
                grip(rig, side, palms[side], curl=1.15)
                if dumbbells:
                    hold(rig, weights[side], side, palms[side])
                else:
                    rig[f"grip_palm{side}"] = list(palms[side])
        keyframe(rig, frame + 1)
        if bar:
            bar.keyframe_insert("location", frame=frame + 1)
        set_glow(0.9 + 1.8 * depth, frame=frame + 1)
    stage(target=(0, 0.05, 0.83), distance=4.8, height=1.1, angle=float(os.environ.get("TRAINER_ANGLE", "50")))
    return frames


def cable_front_raise(rig, model):
    """Single-arm front raise, facing away from an offset low pulley."""
    paint(model, primary=["shoulders"], secondary=["chest"])
    palms = model["palms"]
    previous = set(bpy.context.scene.objects)
    steel, stack = high_cable_tower(height=2.0, y=0.85)
    for obj in set(bpy.context.scene.objects) - previous:
        obj.location.x -= 0.6
    for z in (0.1, 2.0):
        bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.065, depth=0.04, location=(-0.6, 0.85, z), rotation=(0, math.pi / 2, 0))
        bpy.context.object.data.materials.append(steel)
        equipment_box("Raise pulley bracket", (-0.6, 0.90, z), (0.12, 0.12, 0.04), steel)
    cable = cable_segment("Front raise cable", steel)
    returning = cable_segment("Front raise stack cable", steel)
    position_cable(cable_segment("Raise tower cable", steel), (-0.6, 0.85, 0.1), (-0.6, 0.85, 2), 1)
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.14, rotation=(0, math.pi / 2, 0))
    handle = bpy.context.object
    handle.name = "Front raise handle"
    handle.data.materials.append(steel)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        angle = math.radians(10 + 68 * lift)
        fore = angle + math.radians(12)
        pose_arm(rig, ".R", (-0.25, -math.sin(angle), -math.cos(angle)),
                 (-0.1, -math.sin(fore), -math.cos(fore)), palms[".R"], (1, 0, 0))
        pose_arm(rig, ".L", (0.12, 0, -1), (0.08, 0, -1), palms[".L"], (-1, 0, 0))
        if frame == 0:
            grip(rig, ".R", palms[".R"])
            hold(rig, handle, ".R", palms[".R"])
        contact = bar_grip(rig, ".R", palms[".R"])
        position_cable(cable, (-0.6, 0.85, 0.1), contact, frame + 1)
        stack.location.z = 0.28 + 0.3 * lift
        stack.keyframe_insert("location", frame=frame + 1)
        position_cable(returning, (-0.6, 0.85, 2), stack.location + Vector((0, 0, 0.2)), frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(-0.2, 0.15, 1), distance=5.3, height=1.5, angle=float(os.environ.get("TRAINER_ANGLE", "-45")))
    return frames


def lateral_raise(rig, model, front=False, barbell_load=False):
    """Raise dumbbells to shoulder height with a small, constant elbow bend."""
    paint(model, primary=["shoulders"], secondary=["chest"] if front else ["traps"])
    palms = model["palms"]
    weights = {} if barbell_load else {side: dumbbell() for side in (".L", ".R")}
    bar = barbell(plate_radius=0.10) if barbell_load else None
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        angle = math.radians(5 + 80 * lift)
        for side, mirror in ((".L", 1), (".R", -1)):
            if front:
                angle = math.radians(10 + 68 * lift)
                fore = angle + math.radians(12)
                pose_arm(rig, side, (mirror * 0.12, -math.sin(angle), -math.cos(angle)),
                         (mirror * 0.05, -math.sin(fore), -math.cos(fore)),
                         palms[side], (0, math.cos(fore), -math.sin(fore)))
            else:
                pose_arm(rig, side,
                         (mirror * math.sin(angle), -0.08, -math.cos(angle)),
                         (mirror * math.sin(angle), -0.28, -math.cos(angle)),
                         palms[side], (-mirror * math.cos(angle), 0, -math.sin(angle)))
            if frame == 0:
                grip(rig, side, palms[side])
                if barbell_load:
                    rig[f"grip_palm{side}"] = list(palms[side])
                else:
                    hold(rig, weights[side], side, palms[side])
        if bar:
            bar.location = (bar_grip(rig, ".L", palms[".L"]) + bar_grip(rig, ".R", palms[".R"])) / 2
            bar.keyframe_insert("location", frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, -0.10 if front else 0, 0.87), distance=4.3, height=1.15, angle=float(os.environ.get("TRAINER_ANGLE", "45" if front else "25")))
    return frames


def hanging_knee_raise(rig, model, straight_legs=False):
    """Raise bent knees or straight legs while holding a fixed overhead bar."""
    paint(model, primary=["abs"], secondary=["forearms"])
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    feet = planted_stance(rig, spread=0)
    standing = hip + Vector((0, 0, 0.18))
    place_hips(rig, standing, 0)
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.18, 0, 1), (mirror * 0.18, 0, 1), palms[side], (0, 1, 0))
    lockout = bar_grip(rig, ".L", palms[".L"])
    bar_height = lockout.z - 0.015
    steel = metal("Pull-up frame", (0.07, 0.075, 0.085), 0.6)

    def pole(name, start, end, radius):
        start, end = Vector(start), Vector(end)
        span = end - start
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=radius, depth=span.length, location=(start + end) / 2)
        obj = bpy.context.object
        obj.name = name
        obj.rotation_mode = "QUATERNION"
        obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(span)
        obj.data.materials.append(steel)
        return obj

    bar = pole("Pull-up bar", (-0.65, lockout.y, bar_height), (0.65, lockout.y, bar_height), 0.014)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    rig["grip_bar"] = bar.name
    rig["feet_planted"] = False
    for mirror in (-1, 1):
        pole("Pull-up upright", (mirror * 0.65, lockout.y, 0), (mirror * 0.65, lockout.y, bar_height), 0.035)
        pole("Pull-up base", (mirror * 0.65, -0.45, 0.035), (mirror * 0.65, 0.45, 0.035), 0.04)
    frames = 120
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        # A small posterior pelvic tilt finishes the curl, without swinging.
        place_hips(rig, standing, -math.radians(8) * lift)
        for side in (".L", ".R"):
            angle = math.radians(85) * lift
            orient(rig, f"upperleg01{side}", (0, -math.sin(angle), -math.cos(angle)), tip=f"lowerleg01{side}")
            shin_angle = -angle if straight_legs else math.radians(12) * lift
            orient(rig, f"lowerleg01{side}", (0, math.sin(shin_angle), -math.cos(shin_angle)), tip=f"foot{side}")
            foot_turn = Quaternion((1, 0, 0), shin_angle)
            orient(rig, f"foot{side}", foot_turn @ feet[side][1], (1, 0, 0), foot_turn @ feet[side][2])
        for side, mirror in ((".L", 1), (".R", -1)):
            contact = Vector((mirror * lockout.x, lockout.y, bar_height))
            wrist = contact + Vector((0, 0.025, -0.075)) if frame in (0, frames) else (
                rig.matrix_world @ rig.pose.bones[f"wrist{side}"].head
                + contact - bar_grip(rig, side, palms[side])
            )
            for _ in range(28):
                reach_arm(rig, side, wrist, (mirror * 0.5, -0.2, 0), palms[side], (0, 1, 0))
                error = contact - bar_grip(rig, side, palms[side])
                if error.length < 0.0003:
                    break
                wrist += error * 0.5
            if frame == 0:
                grip(rig, side, palms[side], curl=1.15)
                rig[f"grip_palm{side}"] = list(palms[side])
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, 0, 1.05), distance=5.3, height=1.25, angle=float(os.environ.get("TRAINER_ANGLE", "38")))
    return frames


def equipment_box(name, location, dimensions, material):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material)
    bevel = obj.modifiers.new("Rounded edges", "BEVEL")
    bevel.width, bevel.segments = 0.012, 2
    return obj


def cable_segment(name, material):
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.004, depth=1)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(material)
    obj.rotation_mode = "QUATERNION"
    return obj


def position_cable(obj, start, end, frame):
    start, end = Vector(start), Vector(end)
    obj.location = (start + end) / 2
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(end - start)
    obj.scale.z = (end - start).length
    for channel in ("location", "rotation_quaternion", "scale"):
        obj.keyframe_insert(channel, frame=frame)


def lat_pulldown(rig, model, grip_width=0.40, reverse=False, neutral=False):
    """Seated cable pulldown to the upper chest with fixed feet and thigh restraint."""
    paint(model, primary=["lats"], secondary=["biceps", "upper back"])
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    ankle = joint(rig, "foot.L")
    feet = planted_stance(rig)
    place_hips(rig, (hip.x, 0, 0.55), math.radians(-7))
    for side, mirror in ((".L", 1), (".R", -1)):
        _, ahead, across = feet[side]
        reach_leg(rig, side, (mirror * 0.19, -0.44, ankle.z), (0, -1, 0), ahead, across)
    shoulder = rig.matrix_world @ rig.pose.bones["upperarm01.L"].head
    low, high = 0.0, 2.0
    for _ in range(14):
        outward = (low + high) / 2
        direction = (outward, 0, 1)
        pose_arm(rig, ".L", direction, direction, palms[".L"], (-1, 0, 0) if neutral else (0, -1, 0) if reverse else (0, 1, 0))
        lockout = bar_grip(rig, ".L", palms[".L"])
        if lockout.x < grip_width:
            low = outward
        else:
            high = outward
    steel = metal("Cable machine steel", (0.065, 0.07, 0.08), 0.7)
    rubber = fabric("Cable machine padding", (0.026, 0.03, 0.04))
    equipment_box("Pulldown seat", (0, -0.03, 0.42), (0.4, 0.45, 0.09), rubber)
    equipment_box("Seat support", (0, 0, 0.2), (0.08, 0.08, 0.4), steel)
    equipment_box("Thigh pad", (0, -0.27, 0.57), (0.53, 0.16, 0.11), rubber)
    equipment_box("Thigh pad support", (0, -0.40, 0.39), (0.06, 0.06, 0.7), steel)
    equipment_box("Machine base", (0, -0.35, -0.035), (0.85, 1.7, 0.07), steel)
    top = shoulder.z + 0.88
    for x in (-0.38, 0.38):
        equipment_box("Tower upright", (x, -0.95, top / 2), (0.055, 0.055, top), steel)
    equipment_box("Tower crossbeam", (0, -0.95, top), (0.82, 0.08, 0.08), steel)
    equipment_box("Pulley arm", (0, -0.55, top), (0.08, 0.9, 0.08), steel)
    stack = equipment_box("Weight stack", (0, -0.95, 0.3), (0.45, 0.22, 0.35), steel)
    for x in (-0.12, 0.12):
        equipment_box("Weight guide", (x, -0.95, top / 2), (0.016, 0.016, top), steel)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.014, depth=0.75 if grip_width < 0.3 else 1.25, rotation=(0, math.pi / 2, 0))
    bar = bpy.context.object
    bar.name = "Pulldown bar"
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    bar.data.materials.append(steel)
    if neutral:
        # A U attachment with two parallel fore/aft handles.
        bar.scale.x = (2 * grip_width + 0.05) / 0.75
        bar.location.y = -0.10
        bpy.ops.object.transform_apply(location=True, rotation=False, scale=True)
        parts = [bar]
        for x in (-grip_width, 0, grip_width):
            bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.20,
                                              location=(x, 0, 0), rotation=(math.pi / 2, 0, 0))
            parts.append(bpy.context.object)
        bpy.ops.object.select_all(action="DESELECT")
        for obj in parts:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = bar
        bpy.ops.object.join()
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    rig["grip_bar"] = bar.name
    cable = cable_segment("Pulldown cable", steel)
    weight_cable = cable_segment("Weight stack cable", steel)
    frames = 120
    for frame in range(frames + 1):
        beat = frame / frames
        pull = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        forward = ease(min(1.0, pull / 0.4))
        bar.location = (0, (lockout.y - 0.04) * (1 - forward) + (shoulder.y - 0.24) * forward,
                        (lockout.z - 0.01) * (1 - pull) + (shoulder.z + 0.09) * pull)
        for side, mirror in ((".L", 1), (".R", -1)):
            contact = bar.location + Vector((mirror * grip_width, 0, 0))
            wrist = contact + Vector((0, 0.025, -0.075)) if frame in (0, frames) else (
                rig.matrix_world @ rig.pose.bones[f"wrist{side}"].head
                + contact - bar_grip(rig, side, palms[side])
            )
            for _ in range(28):
                reach_arm(rig, side, wrist, (mirror, -0.1, -1), palms[side], (-mirror, 0, 0) if neutral else (0, -1, 0) if reverse else (0, 1, 0))
                error = contact - bar_grip(rig, side, palms[side])
                if error.length < 0.0003:
                    break
                wrist += error * 0.5
            if frame == 0:
                grip(rig, side, palms[side], curl=1.15)
                rig[f"grip_palm{side}"] = list(palms[side])
        position_cable(cable, (0, shoulder.y - 0.18, top), bar.location, frame + 1)
        stack.location.z = 0.3 + 0.49 * pull
        position_cable(weight_cable, (0, -0.95, top), stack.location + Vector((0, 0, 0.175)), frame + 1)
        stack.keyframe_insert("location", frame=frame + 1)
        bar.keyframe_insert("location", frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * pull, frame=frame + 1)
    stage(target=(0, -0.25, 0.95), distance=5.3, height=1.4, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


def seated_cable_row(rig, model):
    """Seated low-cable row with a straight handle and braced feet."""
    paint(model, primary=["lats", "upper back"], secondary=["biceps", "forearms"])
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    feet = planted_stance(rig, spread=0)
    foot_turn = Quaternion((1, 0, 0), math.radians(-70))
    place_hips(rig, (hip.x, 0, 0.55), 0)
    for side, mirror in ((".L", 1), (".R", -1)):
        reach_leg(rig, side, (mirror * 0.16, -0.62, 0.20), (0, -0.3, 1), foot_turn @ feet[side][1], foot_turn @ feet[side][2])
    shoulder = rig.matrix_world @ rig.pose.bones["upperarm01.L"].head
    for side, mirror in ((".L", 1), (".R", -1)):
        direction = (mirror * 0.08, -1, -0.15)
        pose_arm(rig, side, direction, direction, palms[side], (0, 0, -1))
    extended = bar_grip(rig, ".L", palms[".L"])
    extended.y += 0.02
    steel = metal("Row machine steel", (0.065, 0.07, 0.08), 0.7)
    rubber = fabric("Row seat padding", (0.026, 0.03, 0.04))
    equipment_box("Row seat", (0, 0.10, 0.42), (0.42, 0.7, 0.09), rubber)
    equipment_box("Row seat support", (0, 0.10, 0.20), (0.10, 0.4, 0.4), steel)
    equipment_box("Row base", (0, -0.4, 0.04), (0.7, 1.8, 0.08), steel)
    shoes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and "shoes" in obj.name.lower()]
    floor = min(measure(obj)[0][:, 2].min() for obj in shoes)
    sole_normal = foot_turn @ Vector((0, 0, -1))
    sole = Vector((0, -0.62, 0.20)) + sole_normal * (feet[".L"][0].z - floor) + foot_turn @ Vector((0, -0.08, 0))
    plate = equipment_box("Row footplate", sole + sole_normal * 0.0275, (0.57, 0.055, 0.44), rubber)
    plate.rotation_euler.x = math.radians(20)
    equipment_box("Low pulley tower", (0, -1.18, 0.50), (0.55, 0.22, 1.0), steel)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.014, depth=0.65, rotation=(0, math.pi / 2, 0))
    bar = bpy.context.object
    bar.name = "Row handle"
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    bar.data.materials.append(steel)
    rig["grip_bar"] = bar.name
    cable = cable_segment("Row cable", steel)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        pull = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        bar.location = (0, extended.y * (1 - pull) + (shoulder.y - 0.17) * pull,
                        extended.z * (1 - pull) + (shoulder.z - 0.25) * pull)
        grasp_bar(rig, palms, bar.location, extended.x, pole=(0.3, 1, 0), palm_faces=(0, 0, -1))
        if frame == 0:
            for side in (".L", ".R"):
                grip(rig, side, palms[side], curl=1.15)
                rig[f"grip_palm{side}"] = list(palms[side])
        position_cable(cable, (0, -1.06, 0.6), bar.location, frame + 1)
        bar.keyframe_insert("location", frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * pull, frame=frame + 1)
    stage(target=(0, -0.3, 0.72), distance=4.6, height=1.7, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


def leg_press(rig, model):
    """A 45-degree sled press with the pelvis supported and feet on the moving platform."""
    paint(model, primary=["quads", "glutes"], secondary=["hamstrings", "adductors"])
    rig["feet_planted"] = False
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    knee = joint(rig, "lowerleg01.L")
    ankle = joint(rig, "foot.L")
    feet = planted_stance(rig, spread=0)
    foot_turn = Quaternion((1, 0, 0), math.radians(-135))
    shoes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and "shoes" in obj.name.lower()]
    floor = min(float(measure(obj)[0][:, 2].min()) for obj in shoes)
    sole_depth = ankle.z - floor
    reach = ((knee - hip).length + (ankle - knee).length) * 0.975
    pelvis = Vector((hip.x, 0.30, 0.50))
    place_hips(rig, pelvis, math.radians(-55))
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.15, -0.3, -1), (mirror * 0.15, -0.3, -1), palms[side], (-mirror, 0, 0))
    steel = metal("Leg press steel", (0.065, 0.07, 0.08), 0.7)
    rubber = fabric("Leg press padding", (0.026, 0.03, 0.04))
    for side, mirror in ((".L", 1), (".R", -1)):
        reach_arm(rig, side, (mirror * 0.30, 0.15, 0.43), (mirror * 0.5, 0.2, -1), palms[side], (-mirror, 0, 0))
        grip(rig, side, palms[side])
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.16, rotation=(0, math.pi / 2, 0))
        handle = bpy.context.object
        handle.name = "Leg press handle"
        handle.data.materials.append(steel)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        hold(rig, handle, side, palms[side])
        contact = bar_grip(rig, side, palms[side])
        equipment_box("Leg press handle support", (contact.x, contact.y, (contact.z + 0.08) / 2), (0.035, 0.035, contact.z - 0.08), steel)
    slope = math.radians(35)
    equipment_box("Leg press seat", (0, 0.24, 0.40), (0.42, 0.42, 0.10), rubber)
    back = equipment_box("Leg press backrest", (0, 0.3 + 0.5 * math.cos(slope), 0.4 + 0.5 * math.sin(slope)), (0.38, 1.05, 0.10), rubber)
    back.rotation_euler.x = slope
    equipment_box("Leg press base", (0, 0.25, 0.04), (1.15, 1.9, 0.08), steel)
    equipment_box("Backrest support", (0, 0.80, 0.35), (0.12, 0.12, 0.62), steel)
    direction = Vector((0, -1, 1)).normalized()
    toes = Vector((0, 1, 1)).normalized()
    sagittal = math.sqrt(reach ** 2 - (0.18 - hip.x) ** 2)
    extended = Vector((0, pelvis.y, pelvis.z)) + Vector((0, -0.82, 0.57)).normalized() * sagittal
    bent = extended - direction * 0.38
    for x in (-0.47, 0.47):
        centre = bent.lerp(extended, 0.5) + Vector((x, 0, 0))
        rail = equipment_box("Sled rail", centre, (0.055, 0.055, 1.0), steel)
        rail.rotation_mode = "QUATERNION"
        rail.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(direction)
        for end in (centre - direction * 0.48, centre + direction * 0.48):
            equipment_box("Sled rail support", (end.x, end.y, end.z / 2), (0.055, 0.055, end.z), steel)
            equipment_box("Sled support foot", (end.x, end.y, 0.025), (0.14, 0.32, 0.05), steel)
    platform = equipment_box("Sled platform", (0, 0, 0), (0.75, 0.07, 0.62), steel)
    platform.rotation_euler.x = math.radians(-45)
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.02, depth=1.15, rotation=(0, math.pi / 2, 0))
    axle = bpy.context.object
    axle.name = "Sled weight axle"
    axle.data.materials.append(steel)
    axle.parent = platform
    axle.location = (0, 0, 0)
    for mirror in (-1, 1):
        bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.17, depth=0.055, rotation=(0, math.pi / 2, 0))
        weight = bpy.context.object
        weight.name = "Sled plate"
        weight.data.materials.append(steel)
        weight.parent = platform
        weight.location = (mirror * 0.52, 0, 0)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        push = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        centre = bent.lerp(extended, push)
        platform.location = centre + direction * (sole_depth + 0.035) + toes * 0.08
        for side, mirror in ((".L", 1), (".R", -1)):
            target = centre + Vector((mirror * 0.18, 0, 0))
            reach_leg(rig, side, target, (mirror * 0.12, -1, 1), foot_turn @ feet[side][1], foot_turn @ feet[side][2])
            actual = rig.matrix_world @ rig.pose.bones[f"foot{side}"].head
            if (actual - target).length > 0.001:
                raise ValueError("Foot cannot reach the leg-press platform")
        platform.keyframe_insert("location", frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * push, frame=frame + 1)
    stage(target=(0, 0.25, 0.80), distance=5.1, height=1.7, angle=float(os.environ.get("TRAINER_ANGLE", "95")))
    return frames


def bulgarian_split_squat(rig, model):
    """Split squat with the rear instep supported and the front foot planted."""
    paint(model, primary=["quads", "glutes"], secondary=["hamstrings", "adductors"])
    palms = model["palms"]
    hip, knee, ankle = (joint(rig, f"{name}.L") for name in ("upperleg01", "lowerleg01", "foot"))
    thigh, shin = (knee - hip).length, (ankle - knee).length
    feet = planted_stance(rig, spread=0)
    front = Vector((0.15, ankle.y - 0.30, ankle.z))
    rear = Vector((-0.15, ankle.y + 0.50, 0.50))
    pelvis_x = hip.x + 0.03
    standing = Vector((pelvis_x, ankle.y, ankle.z + math.sqrt(((thigh + shin) * 0.985) ** 2 - 0.30 ** 2 - (pelvis_x - front.x) ** 2)))
    bottom = Vector((pelvis_x,
                     front.y - 0.06 + math.sqrt(thigh ** 2 - (pelvis_x - front.x) ** 2 - 0.02 ** 2),
                     ankle.z + math.sqrt(shin ** 2 - 0.06 ** 2) + 0.02))
    padding = fabric("Split squat bench padding", (0.026, 0.03, 0.04))
    steel = metal("Split squat bench steel", (0.065, 0.07, 0.08), 0.7)
    rear_turn = Quaternion((1, 0, 0), math.radians(150))
    shoes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and "shoes" in obj.name.lower()]
    points = numpy.vstack([measure(obj)[0] for obj in shoes])
    support_height = min((rear + rear_turn @ (Vector(point) - feet[".R"][0])).z for point in points if point[0] < 0) + 0.003
    bench = equipment_box("Rear-foot bench", (0, rear.y + 0.13, support_height - 0.04), (0.65, 0.38, 0.08), padding)
    supports = []
    for x in (-0.23, 0.23):
        supports.append(equipment_box("Rear-foot bench leg", (x, rear.y + 0.13, (support_height - 0.08) / 2), (0.06, 0.08, support_height - 0.08), steel))
        equipment_box("Rear-foot bench base", (x, rear.y + 0.13, 0.025), (0.12, 0.5, 0.05), steel)
    weights = {side: dumbbell() for side in (".L", ".R")}
    frames = 120
    for frame in range(frames + 1):
        beat = frame / frames
        depth = ease(min(1.0, beat / 0.45)) if beat < 0.55 else 1 - ease(min(1.0, (beat - 0.55) / 0.4))
        place_hips(rig, standing.lerp(bottom, depth), math.radians(5 + 15 * depth))
        reach_leg(rig, ".L", front, (0, -1, 0), feet[".L"][1], feet[".L"][2])
        reach_leg(rig, ".R", rear, (0, 0, -1), rear_turn @ feet[".R"][1], rear_turn @ feet[".R"][2])
        if frame == 0:
            posed = posed_mesh_points(shoes)
            actual_height = float(posed[posed[:, 0] < 0, 2].min()) + 0.003
            bench.location.z += actual_height - support_height
            for support in supports:
                support.location.z = (actual_height - 0.08) / 2
                support.scale.z = (actual_height - 0.08) / (support_height - 0.08)
            print(f"SUPPORT rear shoe bench top={actual_height:.6f} m (rigid estimate={support_height:.6f})")
        for side, mirror in ((".L", 1), (".R", -1)):
            pose_arm(rig, side, (mirror * 0.22, 0, -1), (mirror * 0.22, 0, -1), palms[side], (-mirror, 0, 0))
            if frame == 0:
                grip(rig, side, palms[side])
                hold(rig, weights[side], side, palms[side])
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * depth, frame=frame + 1)
    stage(target=(0, 0.1, 0.87), distance=4.9, height=1.3, angle=float(os.environ.get("TRAINER_ANGLE", "50")))
    return frames


def standing_calf_raise(rig, model, dumbbells=False):
    """Shoulder-loaded calf raise, lifting the heels about fixed forefoot contacts."""
    paint(model, primary=["calves"], secondary=[])
    rig["feet_planted"] = False
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    shoulder = joint(rig, "upperarm01.L")
    feet = planted_stance(rig, spread=0)
    shoes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and "shoes" in obj.name.lower()]
    points = numpy.vstack([measure(obj)[0] for obj in shoes])
    floor = float(points[:, 2].min())
    step = 0.08
    pivots = {}
    for side, mirror in ((".L", 1), (".R", -1)):
        half = points[points[:, 0] * mirror > 0]
        pivots[side] = Vector((feet[side][0].x, float(half[:, 1].min()), floor + step))
        pose_arm(rig, side, (mirror * 0.1, -0.1, -1),
                 (mirror * 0.1, -0.1, -1) if dumbbells else (mirror * 0.1, -0.9, 0.4),
                 palms[side], (-mirror, 0, 0))
        grip(rig, side, palms[side])
    steel = metal("Calf machine steel", (0.065, 0.07, 0.08), 0.7)
    padding = fabric("Calf machine padding", (0.026, 0.03, 0.04))
    equipment_box("Calf platform", (0, pivots[".L"].y + 0.035, floor + step / 2), (0.65, 0.16, step), steel)
    if dumbbells:
        for side in (".L", ".R"):
            hold(rig, dumbbell(), side, palms[side])
    else:
        for mirror in (-1, 1):
            equipment_box("Calf machine guide", (mirror * 0.40, 0.22, 0.95), (0.05, 0.06, 1.9), steel)
            pad = equipment_box("Shoulder pad", (mirror * 0.19, shoulder.y + 0.025, shoulder.z + 0.065), (0.18, 0.25, 0.10), padding)
            attach(rig, pad, "spine01")
        beam = equipment_box("Shoulder carriage", (0, shoulder.y + 0.17, shoulder.z + 0.10), (0.85, 0.07, 0.08), steel)
        attach(rig, beam, "spine01")
        equipment_box("Calf machine base", (0, 0.08, 0.025), (0.95, 0.65, 0.05), steel)
        for side in (".L", ".R"):
            contact = bar_grip(rig, side, palms[side])
            bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.16, rotation=(0, math.pi / 2, 0))
            handle = bpy.context.object
            handle.name = "Calf machine handle"
            bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
            handle.data.materials.append(steel)
            hold(rig, handle, side, palms[side])
            start = Vector((contact.x, shoulder.y - 0.1, shoulder.z + 0.05))
            support = equipment_box("Handle support", (start + contact) / 2, (0.025, 0.025, (contact - start).length), steel)
            support.rotation_mode = "QUATERNION"
            support.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(contact - start)
            attach(rig, support, "spine01")
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        rotation = Quaternion((1, 0, 0), math.radians(25) * lift)
        targets = {
            side: pivots[side] + rotation @ (foot + Vector((0, 0, step)) - pivots[side])
            for side, (foot, _, _) in feet.items()
        }
        place_hips(rig, hip + targets[".L"] - feet[".L"][0], 0)
        for side in (".L", ".R"):
            _, ahead, across = feet[side]
            reach_leg(rig, side, targets[side], (0, -1, 0), rotation @ ahead, rotation @ across)
        # The skinned shoe does not rotate as a perfectly rigid block. Fit its
        # actual lowest surface to the step, keeping the body and feet together.
        correction = floor + step - float(posed_mesh_points(shoes)[:, 2].min())
        shift = Vector((0, 0, correction))
        place_hips(rig, hip + targets[".L"] - feet[".L"][0] + shift, 0)
        for side in (".L", ".R"):
            _, ahead, across = feet[side]
            reach_leg(rig, side, targets[side] + shift, (0, -1, 0), rotation @ ahead, rotation @ across)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, 0, 1.0), distance=4.9, height=1.3, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


def lying_leg_raise(rig, model):
    """Supine straight-leg raise on a mat with a stable supported torso."""
    bench_press(rig, model, floor=True, setup_only=True)
    bpy.data.objects.remove(bpy.data.objects["Barbell"], do_unlink=True)
    rig["shaft_clearance"] = False
    rig["feet_planted"] = False
    mat = bpy.data.objects["Floor press mat"]
    mat.location.y = -0.25
    mat.dimensions.y = 2.6
    paint(model, primary=["abs"], secondary=[])
    palms = model["palms"]
    axes = planted_stance(rig, spread=0)
    frames = 120
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        angle = math.radians(5 + 75 * lift)
        rotation = Quaternion((1, 0, 0), -math.pi / 2 - angle)
        for side, mirror in ((".L", 1), (".R", -1)):
            direction = Vector((0, -math.cos(angle), math.sin(angle)))
            orient(rig, f"upperleg01{side}", direction, tip=f"lowerleg01{side}")
            orient(rig, f"lowerleg01{side}", direction, tip=f"foot{side}")
            orient(rig, f"foot{side}", rotation @ axes[side][1], rotation @ Vector((1, 0, 0)), rotation @ axes[side][2])
            pose_arm(rig, side, (mirror * 0.18, -1, 0), (mirror * 0.1, -1, 0), palms[side], (0, 0, -1))
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, -0.2, 0.5), distance=5.0, height=1.9, angle=float(os.environ.get("TRAINER_ANGLE", "65")))
    return frames


def leg_extension(rig, model):
    """Seated knee extension against an ankle roller on a pivoting load arm."""
    bench_press(rig, model, incline=80, dumbbells=True, setup_only=True)
    for obj in list(bpy.context.scene.objects):
        if obj.name.startswith("Dumbbell"):
            bpy.data.objects.remove(obj, do_unlink=True)
    paint(model, primary=["quads"], secondary=[])
    rig["feet_planted"] = False
    palms = model["palms"]
    steel = metal("Extension machine steel", (0.07, 0.08, 0.09), 0.7)
    rubber = fabric("Extension roller padding", (0.025, 0.03, 0.04))
    thigh_contacts = surface_contacts(model["body"], [(x, y, -1) for x in (-0.14, 0.14) for y in (-0.38, -0.28, -0.18)], (0, 0, 1))
    if not thigh_contacts:
        raise ValueError("Cannot fit extension thigh pad")
    pad_top = min(point.z for point in thigh_contacts) - 0.002
    equipment_box("Extension thigh support", (0, -0.25, pad_top - 0.045), (0.55, 0.65, 0.09), rubber)
    print(f"SUPPORT extension thigh pad top={pad_top:.6f} m")
    axes = planted_stance(rig, spread=0)
    for side, mirror in ((".L", 1), (".R", -1)):
        pose_arm(rig, side, (mirror * 0.12, 0, -1), (0, -1, 0), palms[side], (-mirror, 0, 0))
        grip(rig, side, palms[side])
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.18, rotation=(0, math.pi / 2, 0))
        handle = bpy.context.object
        handle.name = "Extension seat handle"
        handle.data.materials.append(steel)
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        hold(rig, handle, side, palms[side])
        contact = bar_grip(rig, side, palms[side])
        base = Vector((mirror * 0.2, 0, 0.43))
        support = equipment_box("Extension handle support", (base + contact) / 2, (0.025, 0.025, (contact - base).length), steel)
        support.rotation_mode = "QUATERNION"
        support.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(contact - base)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.065, depth=0.65, rotation=(0, math.pi / 2, 0))
    roller = bpy.context.object
    roller.name = "Extension ankle roller"
    roller.data.materials.append(rubber)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.14, depth=0.045, rotation=(0, math.pi / 2, 0))
    load = bpy.context.object
    load.name = "Extension load plate"
    load.data.materials.append(steel)
    arm = equipment_box("Extension load arm", (0, 0, 0), (0.045, 0.045, 1), steel)
    arm.rotation_mode = "QUATERNION"
    knee = rig.matrix_world @ rig.pose.bones["lowerleg01.L"].head
    equipment_box("Extension pivot support", (0.40, knee.y, knee.z / 2), (0.08, 0.12, knee.z), steel)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1, (beat - 0.5) / 0.5))
        angle = math.radians(85) * lift
        rotation = Quaternion((1, 0, 0), -angle)
        for side in (".L", ".R"):
            orient(rig, f"lowerleg01{side}", rotation @ Vector((0, 0, -1)), tip=f"foot{side}")
            orient(rig, f"foot{side}", rotation @ axes[side][1], rotation @ Vector((1, 0, 0)), rotation @ axes[side][2])
        ankles = [rig.matrix_world @ rig.pose.bones[f"foot{side}"].head for side in (".L", ".R")]
        centre = (ankles[0] + ankles[1]) / 2 + rotation @ Vector((0, -0.065, 0.05))
        roller.location = centre
        roller.keyframe_insert("location", frame=frame + 1)
        load.location = centre + Vector((0.40, 0, 0))
        load.keyframe_insert("location", frame=frame + 1)
        start, end = Vector((0.40, knee.y, knee.z)), Vector((0.40, centre.y, centre.z))
        arm.location = (start + end) / 2
        arm.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(end - start)
        arm.scale.z = (end - start).length
        for channel in ("location", "rotation_quaternion", "scale"):
            arm.keyframe_insert(channel, frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * lift, frame=frame + 1)
    stage(target=(0, -0.15, 0.75), distance=5, height=1.5, angle=float(os.environ.get("TRAINER_ANGLE", "55")))
    return frames


def leg_curl(rig, model):
    """Prone machine leg curl, with a padded lever following the backs of the ankles."""
    paint(model, primary=["hamstrings"], secondary=["calves"])
    rig["feet_planted"] = False
    palms = model["palms"]
    hip = joint(rig, "upperleg01.L")
    feet = planted_stance(rig, spread=0)
    place_hips(rig, (hip.x, 0.20, 0.65), math.pi / 2)
    steel = metal("Leg curl steel", (0.065, 0.07, 0.08), 0.7)
    rubber = fabric("Leg curl padding", (0.026, 0.03, 0.04))
    equipment_box("Prone bench", (0, -0.025, 0.50), (0.48, 1.15, 0.10), rubber)
    for y in (-0.42, 0.38):
        equipment_box("Prone bench leg", (0, y, 0.24), (0.09, 0.09, 0.48), steel)
        equipment_box("Prone bench foot", (0, y, 0.03), (0.8, 0.18, 0.06), steel)
    for side, mirror in ((".L", 1), (".R", -1)):
        reach_arm(rig, side, (mirror * 0.30, -0.65, 0.45), (mirror * 0.5, 0, -1), palms[side], (0, 0, -1))
        grip(rig, side, palms[side])
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.014, depth=0.16, rotation=(0, math.pi / 2, 0))
        handle = bpy.context.object
        handle.name = "Leg curl handle"
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        handle.data.materials.append(steel)
        hold(rig, handle, side, palms[side])
        contact = bar_grip(rig, side, palms[side])
        start = Vector((mirror * 0.20, -0.55, 0.46))
        support = equipment_box("Leg curl handle bracket", (start + contact) / 2, (0.025, 0.025, (contact - start).length), steel)
        support.rotation_mode = "QUATERNION"
        support.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(contact - start)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.065, depth=0.65, rotation=(0, math.pi / 2, 0))
    roller = bpy.context.object
    roller.name = "Ankle roller"
    roller.data.materials.append(rubber)
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.018, depth=1.1)
    axle = bpy.context.object
    axle.name = "Ankle roller axle"
    axle.data.materials.append(steel)
    axle.parent = roller
    axle.location = (0, 0, 0)
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.14, depth=0.045)
    load = bpy.context.object
    load.name = "Leg curl load plate"
    load.data.materials.append(steel)
    load.parent = roller
    load.location = (0, 0, 0.50)
    lever = equipment_box("Curl lever", (0, 0, 0), (0.04, 0.04, 1.0), steel)
    lever.rotation_mode = "QUATERNION"
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        curl = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        angle = math.radians(-5 + 110 * curl)
        rotation = Quaternion((1, 0, 0), angle)
        for side in (".L", ".R"):
            orient(rig, f"upperleg01{side}", (0, 1, -0.08), tip=f"lowerleg01{side}")
            orient(rig, f"lowerleg01{side}", (0, math.cos(angle), math.sin(angle)), tip=f"foot{side}")
            foot_turn = Quaternion((1, 0, 0), angle + math.pi / 2)
            orient(rig, f"foot{side}", foot_turn @ feet[side][1], (1, 0, 0), foot_turn @ feet[side][2])
        ankles = [rig.matrix_world @ rig.pose.bones[f"foot{side}"].head for side in (".L", ".R")]
        centre = (ankles[0] + ankles[1]) / 2 + rotation @ Vector((0, 0, 0.085))
        roller.location = centre
        knee = rig.matrix_world @ rig.pose.bones["lowerleg01.L"].head
        start, end = Vector((0.42, knee.y, knee.z)), Vector((0.42, centre.y, centre.z))
        lever.location = (start + end) / 2
        lever.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(end - start)
        lever.scale.z = (end - start).length
        if frame == 0:
            equipment_box("Curl pivot support", (0.42, knee.y, knee.z / 2), (0.08, 0.12, knee.z), steel)
        roller.keyframe_insert("location", frame=frame + 1)
        for channel in ("location", "rotation_quaternion", "scale"):
            lever.keyframe_insert(channel, frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * curl, frame=frame + 1)
    stage(target=(0, 0.05, 0.58), distance=5.4, height=2.5, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


def high_cable_tower(height=2.1, y=-0.8):
    steel = metal("Cable station steel", (0.065, 0.07, 0.08), 0.7)
    for x in (-0.40, 0.40):
        equipment_box("Station upright", (x, y, height / 2), (0.055, 0.055, height), steel)
    equipment_box("Station crossbeam", (0, y, height), (0.85, 0.08, 0.08), steel)
    equipment_box("Station base", (0, y, 0.04), (1.0, 0.7, 0.08), steel)
    for x in (-0.12, 0.12):
        equipment_box("Station weight guide", (x, y, height / 2), (0.016, 0.016, height), steel)
    stack = equipment_box("Station weight stack", (0, y, 0.28), (0.45, 0.22, 0.4), steel)
    return steel, stack


def triceps_pushdown(rig, model):
    """Straight-bar cable pushdown with the upper arms held at the sides."""
    paint(model, primary=["triceps"], secondary=[])
    palms = model["palms"]
    steel, stack = high_cable_tower()
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.014, depth=0.6, rotation=(0, math.pi / 2, 0))
    bar = bpy.context.object
    bar.name = "Pushdown bar"
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    bar.data.materials.append(steel)
    rig["grip_bar"] = bar.name
    rig["shaft_clearance"] = True
    cable = cable_segment("Pushdown cable", steel)
    weight_cable = cable_segment("Pushdown weight cable", steel)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        push = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        bend = math.radians(85 - 68 * push)
        for side, mirror in ((".L", 1), (".R", -1)):
            pose_arm(rig, side, (mirror * 0.12, -0.25, -1),
                     (mirror * 0.07, -math.sin(bend), -math.cos(bend)),
                     palms[side], (0, math.cos(bend), -math.sin(bend)))
            if frame == 0:
                grip(rig, side, palms[side], curl=1.15)
                rig[f"grip_palm{side}"] = list(palms[side])
        contact = bar_grip(rig, ".L", palms[".L"])
        bar.location = (0, contact.y, contact.z)
        position_cable(cable, (0, -0.8, 2.1), bar.location, frame + 1)
        stack.location.z = 0.28 + 0.25 * push
        position_cable(weight_cable, (0, -0.8, 2.1), stack.location + Vector((0, 0, 0.2)), frame + 1)
        stack.keyframe_insert("location", frame=frame + 1)
        bar.keyframe_insert("location", frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * push, frame=frame + 1)
    stage(target=(0, -0.28, 1.0), distance=5.5, height=1.4, angle=float(os.environ.get("TRAINER_ANGLE", "55")))
    return frames


def face_pull(rig, model):
    """Rope face pull: separate the hands beside the face, elbows kept high."""
    paint(model, primary=["shoulders", "upper back"], secondary=["traps"])
    palms = model["palms"]
    shoulder = joint(rig, "upperarm01.L")
    anchor = Vector((0, -0.85, shoulder.z + 0.20))
    steel, stack = high_cable_tower(height=anchor.z, y=anchor.y)
    cable = cable_segment("Face pull cable", steel)
    weight_cable = cable_segment("Face pull weight cable", steel)
    ropes = {side: cable_segment("Rope end", steel) for side in (".L", ".R")}
    stops = {}
    for side in ropes:
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=0.025)
        stops[side] = bpy.context.object
        stops[side].name = "Rope stopper"
        stops[side].data.materials.append(steel)
    frames = 96
    for frame in range(frames + 1):
        beat = frame / frames
        pull = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1 - ease(min(1.0, (beat - 0.5) / 0.5))
        contacts = {}
        for side, mirror in ((".L", 1), (".R", -1)):
            wrist = (mirror * (0.12 + 0.14 * pull), shoulder.y - 0.52 + 0.48 * pull, shoulder.z + 0.02 + 0.22 * pull)
            reach_arm(rig, side, wrist, (mirror * 0.7, 0.7, 0.2), palms[side], (-mirror, 0, 0))
            if frame == 0:
                grip(rig, side, palms[side])
            contacts[side] = bar_grip(rig, side, palms[side])
        split = (contacts[".L"] + contacts[".R"]) / 2 + Vector((0, -0.22, 0))
        position_cable(cable, anchor, split, frame + 1)
        for side in ropes:
            position_cable(ropes[side], split, contacts[side], frame + 1)
            stops[side].location = contacts[side]
            stops[side].keyframe_insert("location", frame=frame + 1)
        stack.location.z = 0.28 + 0.25 * pull
        position_cable(weight_cable, anchor, stack.location + Vector((0, 0, 0.2)), frame + 1)
        stack.keyframe_insert("location", frame=frame + 1)
        keyframe(rig, frame + 1)
        set_glow(0.9 + 1.8 * pull, frame=frame + 1)
    stage(target=(0, -0.25, 0.87), distance=5.2, height=1.4, angle=float(os.environ.get("TRAINER_ANGLE", "130")))
    return frames


EXERCISES = {
    "dumbbell-curl": dumbbell_curl,
    "hammer-curl": partial(dumbbell_curl, neutral=True),
    "zottman-curl": partial(dumbbell_curl, zottman=True),
    "barbell-curl": barbell_curl,
    "cable-curl": partial(barbell_curl, cable_load=True),
    "incline-dumbbell-curl": incline_dumbbell_curl,
    "reverse-curl": partial(barbell_curl, reverse=True),
    "alternating-dumbbell-curl": partial(dumbbell_curl, alternating=True),
    "cross-body-hammer-curl": partial(dumbbell_curl, neutral=True, alternating=True, cross_body=True),
    "squat": squat,
    "bodyweight-squat": partial(squat, bodyweight=True),
    "deadlift": deadlift,
    "bench-press": bench_press,
    "smith-machine-bench-press": partial(bench_press, smith=True),
    "smith-machine-incline-press": partial(bench_press, incline=30, smith=True),
    "smith-machine-shoulder-press": partial(bench_press, incline=80, smith=True),
    "floor-press": partial(bench_press, floor=True),
    "dumbbell-floor-press": partial(bench_press, floor=True, dumbbells=True),
    "incline-dumbbell-press": partial(bench_press, incline=30, dumbbells=True),
    "dumbbell-shoulder-press": partial(bench_press, incline=80, dumbbells=True),
    "dumbbell-bench-press": partial(bench_press, dumbbells=True),
    "incline-bench-press": partial(bench_press, incline=30),
    "decline-bench-press": partial(bench_press, incline=-15),
    "decline-dumbbell-press": partial(bench_press, incline=-15, dumbbells=True),
    "wide-grip-bench-press": partial(bench_press, grip_width=0.49),
    "close-grip-bench-press": partial(bench_press, grip_width=0.22),
    "paused-bench-press": partial(bench_press, paused=True),
    "seated-barbell-press": partial(bench_press, incline=80),
    "barbell-row": barbell_row,
    "underhand-barbell-row": partial(barbell_row, underhand=True),
    "reverse-fly": reverse_fly,
    "upright-row": upright_row,
    "cable-upright-row": partial(upright_row, cable_load=True),
    "dumbbell-upright-row": partial(upright_row, dumbbells=True),
    "overhead-press": overhead_press,
    "standing-dumbbell-shoulder-press": standing_dumbbell_press,
    "romanian-deadlift": romanian_deadlift,
    "stiff-leg-deadlift": partial(romanian_deadlift, stiff=True),
    "dumbbell-romanian-deadlift": partial(romanian_deadlift, dumbbells=True),
    "lateral-raise": lateral_raise,
    "front-raise": partial(lateral_raise, front=True),
    "cable-front-raise": cable_front_raise,
    "barbell-front-raise": partial(lateral_raise, front=True, barbell_load=True),
    "hanging-knee-raise": hanging_knee_raise,
    "hanging-leg-raise": partial(hanging_knee_raise, straight_legs=True),
    "lying-leg-raise": lying_leg_raise,
    "lat-pulldown": lat_pulldown,
    "close-grip-lat-pulldown": partial(lat_pulldown, grip_width=0.22),
    "neutral-grip-lat-pulldown": partial(lat_pulldown, grip_width=0.15, neutral=True),
    "reverse-grip-lat-pulldown": partial(lat_pulldown, grip_width=0.26, reverse=True),
    "seated-cable-row": seated_cable_row,
    "triceps-pushdown": triceps_pushdown,
    "leg-press": leg_press,
    "face-pull": face_pull,
    "standing-calf-raise": standing_calf_raise,
    "dumbbell-calf-raise": partial(standing_calf_raise, dumbbells=True),
    "bulgarian-split-squat": bulgarian_split_squat,
    "leg-curl": leg_curl,
    "leg-extension": leg_extension,
    "lying-leg-curl": leg_curl,
    "rest": rest,
}


def main():
    arguments = sys.argv[sys.argv.index("--") + 1 :]
    name, output = arguments[0], arguments[1]
    still = "--still" in arguments
    if name not in EXERCISES:
        raise ValueError(f"No animation modelled for {name!r}; available: {', '.join(EXERCISES)}")

    body, rig = build_trainer()
    palms = {side: rest_palm(rig, side) for side in (".L", ".R")}
    model = add_anatomy(body, rig, palms)
    model["bare"] = "--muscles" in arguments
    build_physique(model, rig)
    model["shorts"] = add_shorts(body, rig, model["bare"])
    skin = body.data.materials[0]
    skin.name = "Skin"
    skin_shader = next(node for node in skin.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    skin_shader.inputs["Subsurface Weight"].default_value = 0.06
    skin_shader.inputs["Roughness"].default_value = 0.55
    if model["bare"]:
        add_reveal(skin)

    # Pose solvers need bone transforms, not a full skin/anatomy deformation
    # on each IK iteration. Restore viewport evaluation before review/render.
    deferred = [
        (modifier, modifier.show_viewport)
        for obj in bpy.context.scene.objects if obj.type == "MESH"
        for modifier in obj.modifiers if modifier.type in {"ARMATURE", "SUBSURF"}
    ]
    try:
        for modifier, _ in deferred:
            modifier.show_viewport = False
        frames = EXERCISES[name](rig, model)
    finally:
        for modifier, visible in deferred:
            modifier.show_viewport = visible
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, frames
    # Fail before rendering or publishing if a movement breaks its loop,
    # moves planted feet, or loses a straight-bar grip when one is specified.
    import check_motion  # noqa: F401
    if name == "deadlift":
        import check_deadlift  # noqa: F401
    if rig.get("hinge", False):
        import check_hinge  # noqa: F401
    if "--check-only" in arguments:
        return
    fit_camera(scene)

    if still:
        for label, frame in (("bottom", 1), ("mid", round(frames * 0.2)), ("top", round(frames * 0.45))):
            scene.frame_set(frame)
            scene.render.filepath = f"{output}/{name}-{label}.png"
            bpy.ops.render.render(write_still=True)
    else:
        scene.render.filepath = f"{output}/frame-"
        bpy.ops.render.render(animation=True)

    if still or "--save-scene" in arguments:
        bpy.ops.wm.save_as_mainfile(filepath=f"{output}/{name}.blend")


if __name__ == "__main__":
    main()
