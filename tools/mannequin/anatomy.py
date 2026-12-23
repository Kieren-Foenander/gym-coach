"""Gives the figure its muscles, once, for every exercise.

The shapes come from BodyParts3D (© The Database Center for Life Science, CC BY 4.0), an atlas in
which every muscle is its own mesh. Nothing of it is posed or animated. The MakeHuman body is laid
over the atlas's own skin (joint by joint, then pulled onto the surface), and each point of the body
then looks straight inwards for the first muscle under it. That gives, in the body's own UVs:

  * a height map: how far each muscle, groove and fibre stands above the smooth shape of the body
  * which muscle lies under each point, so a worked muscle lights up in its real outline

The body keeps its own surface, skeleton and skin weights, so it bends exactly as before.
"""

import collections
import concurrent.futures
import functools
import math
import os

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

RANGE = 0.054  # the height map spans this much, in metres, with the plain skin in the middle
SIZE = 4096  # the height map's side, about 0.6 mm to a pixel on this body
STRIPS = concurrent.futures.ThreadPoolExecutor(8)  # blurs large images a strip at a time
OUTSIDE, INSIDE = 0.010, 0.050  # how far out from the skin a ray starts, and how far in it looks (m)

# The superficial muscles, and the catalogue's muscle groups each one lights up for.
# "" is a muscle that shapes the body but is not a group of its own.
MUSCLES = {
    "clavicular part of {} pectoralis major": "Chest",
    "sternocostal part of {} pectoralis major": "Chest",
    "abdominal part of {} pectoralis major": "Chest",
    "clavicular part of {} deltoid": "Shoulders",
    "acromial part of {} deltoid": "Shoulders",
    "spinal part of {} deltoid": "Shoulders",
    "long head of {} biceps brachii": "Biceps",
    "short head of {} biceps brachii": "Biceps",
    "{} brachialis": "Biceps",
    "{} coracobrachialis": "",
    "long head of {} triceps brachii": "Triceps",
    "lateral head of {} triceps brachii": "Triceps",
    "medial head of {} triceps brachii": "Triceps",
    "{} anconeus": "Forearms",
    "{} brachioradialis": "Forearms",
    "{} extensor carpi radialis longus": "Forearms",
    "{} extensor carpi radialis brevis": "Forearms",
    "{} extensor carpi ulnaris": "Forearms",
    "{} extensor digitorum": "Forearms",
    "{} extensor digiti minimi": "Forearms",
    "{} extensor pollicis brevis": "Forearms",
    "{} extensor pollicis longus": "Forearms",
    "{} abductor pollicis longus": "Forearms",
    "{} flexor carpi radialis": "Forearms",
    "{} palmaris longus": "Forearms",
    "{} flexor digitorum superficialis": "Forearms",
    "{} flexor digitorum profundus": "Forearms",
    "{} flexor pollicis longus": "Forearms",
    "humeral head of {} flexor carpi ulnaris": "Forearms",
    "ulnar head of {} flexor carpi ulnaris": "Forearms",
    "humeral head of {} pronator teres": "Forearms",
    "ulnar head of {} pronator teres": "Forearms",
    "descending part of {} trapezius": "Traps",
    "transverse part of {} trapezius": "Traps,Upper back",
    "ascending part of {} trapezius": "Traps,Upper back",
    "{} rhomboid major": "Upper back",
    "{} rhomboid minor": "Upper back",
    "{} infraspinatus muscle": "",
    "{} supraspinatus": "",
    "{} teres minor": "",
    "{} teres major": "Lats",
    "{} latissimus dorsi": "Lats",  # not in the atlas: see fibre_sheets
    "{} rectus abdominis": "Abs",  # not in the atlas: see fibre_sheets
    "{} external oblique": "Obliques",
    "{} serratus anterior": "",
    "{} serratus posterior inferior": "Lower back",
    "{} iliocostalis lumborum": "Lower back",
    "{} longissimus thoracis": "Lower back",
    "{} gluteus maximus": "Glutes",
    "{} gluteus medius": "Glutes,Abductors",
    "{} tensor fasciae latae": "Abductors",
    "{} iliotibial tract": "",
    "{} sartorius": "",
    "{} rectus femoris": "Quads",
    "{} vastus lateralis": "Quads",
    "{} vastus medialis": "Quads",
    "{} vastus intermedius": "Quads",
    "long head of {} biceps femoris": "Hamstrings",
    "short head of {} biceps femoris": "Hamstrings",
    "{} semitendinosus": "Hamstrings",
    "{} semimembranosus": "Hamstrings",
    "{} adductor longus": "Adductors",
    "{} adductor magnus": "Adductors",
    "{} adductor brevis": "Adductors",
    "{} gracilis": "Adductors",
    "{} pectineus": "Adductors",
    "medial head of {} gastrocnemius": "Calves",
    "lateral head of {} gastrocnemius": "Calves",
    "{} soleus": "Calves",
    "{} plantaris": "",
    "{} calcaneal tendon": "",
    "{} tibialis anterior": "",
    "{} fibularis longus": "",
    "{} fibularis brevis": "",
    "{} extensor digitorum longus": "",
    "{} extensor hallucis longus": "",
    "{} flexor digitorum longus": "",
    "{} popliteus": "",
    "{} sternocleidomastoid": "Neck",
    "{} splenius capitis": "Neck",
    "{} levator scapulae": "Neck",
    "{} scalenus medius": "Neck",
    "{} scalenus anterior": "Neck",
    "{} sternohyoid": "Neck",
    "{} omohyoid": "Neck",
}
# Bone shows where no muscle covers it: collarbones, shoulder blades' spines, elbows, knees, shins.
BONES = ("{} clavicle", "{} scapula", "{} humerus", "{} ulna", "{} radius", "{} femur", "{} patella", "{} tibia",
         "{} fibula", "{} hip bone")
MIDDLE = ("linea alba", "manubrium", "body of sternum", "sacrum")


# ---------------------------------------------------------------- the atlas


class Atlas:
    """BodyParts3D's meshes by name, in metres. It stands in the same axes as our figure: facing -Y, left at +X."""

    def __init__(self, folder):
        self.folder = folder
        self.wall = None
        self.files = collections.defaultdict(list)
        with open(os.path.join(folder, "isa_element_parts.txt")) as table:
            next(table)
            for line in table:
                _, name, file = line.rstrip("\n").split("\t")
                self.files[name].append(file)

    def mesh(self, name):
        points, faces = [], []
        for file in self.files[name]:
            start = len(points)
            with open(os.path.join(self.folder, "obj", f"{file}.obj")) as lines:
                for line in lines:
                    if line.startswith("v "):
                        points.append([float(value) * 0.001 for value in line.split()[1:4]])
                    elif line.startswith("f "):
                        corner = [int(entry.split("/")[0]) - 1 + start for entry in line.split()[1:]]
                        faces.extend((corner[0], corner[i], corner[i + 1]) for i in range(1, len(corner) - 1))
        if not points:
            raise ValueError(f"The atlas has no {name}")
        points, faces = np.array(points), np.array(faces, dtype=np.int32)
        return points, faces

    def skin(self):
        """The outer wall of the skin, which the atlas models as a thin shell with an inside of its own.

        A line leaving the outer wall meets the shell twice for each limb it goes through, four walls in
        all. One leaving the inner wall crosses the hollow body and only then its two walls.
        """
        if self.wall is None:
            points, faces = self.mesh("skin")
            shell = tree(points, faces)
            corners = points[faces]
            normals = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
            normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
            outer = np.zeros(len(faces), dtype=bool)
            for i, (middle, normal) in enumerate(zip(corners.mean(axis=1).tolist(), normals.tolist())):
                direction, place, walls = Vector(normal), Vector(middle), 0
                while walls < 12:
                    hit, _, _, _ = shell.ray_cast(place + direction * 2e-5, direction)
                    if hit is None:
                        break
                    place, walls = hit, walls + 1
                outer[i] = walls % 4 == 0
            self.wall = points, faces[outer]
        return self.wall

    def joints(self):
        """The left limbs' joints, from the ends of the bones that meet there."""
        def end(name, low, depth, medial=False):
            points, _ = self.mesh(name)
            edge = points[:, 2].min() if low else points[:, 2].max()
            near = points[np.abs(points[:, 2] - edge) < depth]
            if medial:  # the ball of the joint, not the trochanter or tubercle beside it
                near = near[near[:, 0] < np.median(near[:, 0])]
            return Vector((near.min(axis=0) + near.max(axis=0)) / 2)

        wrist = (end("left radius", True, 0.02) + end("left ulna", True, 0.02)) / 2
        hand, _ = self.mesh("left third metacarpal bone")
        foot, _ = self.mesh("left second metatarsal bone")
        toe = Vector(foot[foot[:, 1].argmin()])
        neck, _ = self.mesh("seventh cervical vertebra")
        return {
            "LeftArm": end("left humerus", False, 0.045, True), "LeftForeArm": end("left humerus", True, 0.03),
            "LeftHand": wrist, "LeftHandMiddle1": Vector(hand[hand[:, 2].argmin()]),
            "LeftUpLeg": end("left femur", False, 0.045, True), "LeftLeg": end("left femur", True, 0.04),
            "LeftFoot": end("left tibia", True, 0.02), "LeftToeBase": toe, "Neck": Vector(neck.mean(axis=0)),
        }


def tree(points, faces):
    return BVHTree.FromPolygons(points.tolist(), faces.tolist(), all_triangles=True)


def fibre_sheets(skin):
    """The two broad muscles the atlas leaves out, laid just under its skin. Heights are the atlas's (1.64 m tall).

    Each is a sheet of fibres, given for the left side: a row of start points, a row of end points and
    how the paths between them bow. Every path is pressed onto the skin and then sunk below it, least
    along the middle of the belly and most at the edges, so it stands up like its neighbours do.
    """
    def curve(points, count):
        points = np.array(points, dtype=float)
        at = np.linspace(0, len(points) - 1, count)
        smooth = [np.interp(at, range(len(points)), points[:, axis]) for axis in range(3)]
        line = np.stack(smooth, axis=1)
        for _ in range(count // len(points)):
            line[1:-1] = (line[:-2] + 2 * line[1:-1] + line[2:]) / 4
        return line

    def sheet(rows, depth, onto):
        across, along = rows.shape[:2]
        points = np.zeros((across * along, 3))
        for i in range(across):
            for j in range(along):
                hit, normal, _, _ = onto(Vector(rows[i, j]))
                points[i * along + j] = hit - normal * depth[i, j]
        index = np.arange(across * along).reshape(across, along)
        a, b, c, d = index[:-1, :-1].ravel(), index[1:, :-1].ravel(), index[1:, 1:].ravel(), index[:-1, 1:].ravel()
        return points, np.concatenate([np.stack([a, b, c], 1), np.stack([a, c, d], 1)]).astype(np.int32)

    def fibres(count, seed, scale):
        """Bundles side by side across the sheet, running its whole length."""
        noise = np.random.default_rng(seed).normal(size=count)
        fine = np.convolve(noise, np.hanning(scale * 2 + 1), "same")
        return fine / np.abs(fine).max()

    # Latissimus dorsi: a fan from the armpit to the spine, the small of the back and the crest of the
    # hip. Its flesh stops at a slant above the lumbar fascia.
    across, along = 260, 200
    origin = curve([(.004, .05, 1.165), (.010, .05, 1.105), (.026, .05, 1.030), (.052, .05, .975), (.088, .045, .945),
                    (.134, -.005, .965)], across)
    bow = curve([(.095, .05, 1.205), (.100, .05, 1.165), (.110, .05, 1.125), (.128, .035, 1.085), (.145, .01, 1.070),
                 (.152, -.035, 1.070)], across)
    armpit = curve([(.158, .012, 1.232), (.160, .008, 1.225), (.162, .002, 1.220), (.163, -.008, 1.216), (.164, -.020, 1.214),
                    (.164, -.032, 1.214)], across)
    t = np.linspace(0, 1, along)[None, :, None]
    rows = (1 - t) ** 2 * armpit[:, None] + 2 * t * (1 - t) * (2 * bow - (armpit + origin) / 2)[:, None] + t ** 2 * origin[:, None]
    u, v = np.linspace(0, 1, across)[:, None], np.linspace(0, 1, along)[None, :]
    edge = np.minimum(np.minimum(u, 1 - u) / .10, np.minimum((1 - v) / .10, 1))
    belly = np.sqrt(np.clip(edge * (2 - edge), 0, 1))
    grain = fibres(across, 4, 2)[:, None] * .5 + fibres(across, 5, 7)[:, None]
    lat = sheet(rows, .0035 + .0075 * (1 - belly) + .00045 * grain * belly, skin.find_nearest)

    # Rectus abdominis: a strap each side of the midline, pinched by tendons into four pairs.
    heights = np.linspace(1.160, .815, 420)
    inner = np.interp(heights, [.815, .95, 1.168], [.003, .0045, .009])
    outer = np.interp(heights, [.815, .87, .95, 1.05, 1.12, 1.165], [.022, .043, .060, .068, .078, .088])
    u = np.linspace(0, 1, 120)[:, None]
    x = inner[None, :] + (outer - inner)[None, :] * u
    # The tendons sag slightly towards the middle.
    level = heights[None, :] + .006 * (u - .3)
    rows = np.stack([x, np.full_like(x, -.30), np.broadcast_to(heights, x.shape)], axis=2)
    side = np.clip(np.minimum(u, 1 - u) / .22, 0, 1)
    pack = np.ones_like(x)
    for tendon in (.968, 1.030, 1.094):
        pack = np.minimum(pack, np.clip(np.abs(level - tendon) / .015, 0, 1))
    ends = np.clip(np.minimum(heights - .815, 1.160 - heights) / .025, 0, 1)[None, :]
    pillow = np.sqrt(side * (2 - side)) * np.sqrt(pack * (2 - pack)) * np.sqrt(ends * (2 - ends))
    abs_ = sheet(rows, .0025 + .0040 * (1 - pillow) + .0003 * fibres(120, 9, 2)[:, None],
                 lambda point: skin.ray_cast(point, Vector((0, 1, 0))))

    result = {}
    for name, (points, faces) in (("latissimus dorsi", lat), ("rectus abdominis", abs_)):
        result[f"left {name}"] = points, faces
        result[f"right {name}"] = points * (-1, 1, 1), faces[:, ::-1]
    return result


def superficial(atlas, skin):
    """Every shape that can show through the skin as one mesh, and which muscle each triangle is."""
    # The torso alone, so that the lats' ends press against the ribs and not the hanging arm.
    points, faces = atlas.skin()
    middle = points[faces].mean(axis=1)
    arm = np.array([atlas.joints()[name] for name in ("LeftArm", "LeftForeArm", "LeftHand")])
    reach = np.interp(middle[:, 2], arm[::-1, 2], arm[::-1, 0]) - np.interp(middle[:, 2], [.95, 1.25, 1.33], [.045, .047, .0])
    drawn = fibre_sheets(tree(points, faces[np.abs(middle[:, 0]) < reach]))
    rectus, _ = drawn["left rectus abdominis"]
    levels = np.linspace(rectus[:, 2].min(), rectus[:, 2].max(), 60)
    edge = [rectus[np.abs(rectus[:, 2] - z) < .012, 0].max() for z in levels]
    names, points, faces, owner, count = [], [], [], [], 0
    wanted = [(name.format(side), group) for name, group in MUSCLES.items() for side in ("left", "right")]
    wanted += [(name.format(side), None) for name in BONES for side in ("left", "right")] + [(name, None) for name in MIDDLE]
    for name, group in wanted:
        if name not in drawn and name not in atlas.files:
            if group is None:
                continue
            raise ValueError(f"The atlas has no {name}")
        p, f = drawn[name] if name in drawn else atlas.mesh(name)
        if name.endswith("external oblique"):
            # Its sheath covers the rectus in the atlas. Open it there, or the straps would not show.
            middle = p[f].mean(axis=1)
            over = np.abs(middle[:, 0]) < np.interp(middle[:, 2], levels, edge, left=0, right=0) - .002
            f = f[~(over & (middle[:, 1] < -.10))]
        points.append(p)
        faces.append(f + count)
        owner.append(np.full(len(f), len(names)))
        names.append((name, group))
        count += len(p)
    return names, np.concatenate(points), np.concatenate(faces), np.concatenate(owner)


# ---------------------------------------------------------------- laying the body over the atlas


def neighbours(mesh):
    edges = np.empty(len(mesh.edges) * 2, dtype=np.int64)
    mesh.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)
    return np.concatenate([edges[:, 0], edges[:, 1]]), np.concatenate([edges[:, 1], edges[:, 0]])


def spread(values, links, rounds, fixed=None, target=None):
    """Averages each point with its neighbours, over and over. `fixed` weighs how hard a point holds to `target`."""
    here, there = links
    size = len(values)
    order = np.argsort(here, kind="stable")
    start = here[order]
    slot = np.arange(len(start)) - np.searchsorted(start, start)
    ring = np.full((slot.max() + 1, size), size)  # every point's neighbours, a row for each; `size` stands for none
    ring[slot, start] = there[order]
    shape = (-1,) + (1,) * (values.ndim - 1)
    count = np.maximum((ring < size).sum(axis=0), 1).astype(float).reshape(shape)
    held = np.concatenate([values.astype(float), np.zeros((1, *values.shape[1:]))])
    for _ in range(rounds):
        total = held.take(ring[0], axis=0)
        for row in ring[1:]:
            total += held.take(row, axis=0)
        held[:size] = (held[:size] + total / count) / 2 if fixed is None else (fixed.reshape(shape) * target + total) / (fixed.reshape(shape) + count)
    return held[:size]


def stand_like(body, rig, atlas):
    """The body's points once each bone lies along the atlas's. Arms come down, palms turn forward."""
    bones = rig.data.bones
    target = atlas.joints()
    head = {bone.name: bone.head_local.copy() for bone in bones}
    head["LeftHandMiddle1"] = bones["LeftHand"].tail_local.copy()
    # The trunk keeps its own curve, stretched between the hips and the base of the neck.
    low, high = head["LeftUpLeg"], head["Neck"]
    to_low, to_high = target["LeftUpLeg"], target["Neck"]
    for name in ("Hips", "Spine", "Spine1", "Spine2"):
        f = (head[name].z - low.z) / (high.z - low.z)
        shift = (to_low.y - low.y) * (1 - f) + (to_high.y - high.y) * f
        target[name] = Vector((0, head[name].y + shift, to_low.z + f * (to_high.z - to_low.z)))
    neck_shift = to_high - high
    neck_shift.x = 0
    target["Neck"] = head["Neck"] + neck_shift
    target["Head"] = head["Head"] + neck_shift
    target["LeftShoulder"] = Vector((.02, target["LeftArm"].y - .01, target["LeftArm"].z + (head["LeftShoulder"].z - head["LeftArm"].z)))

    def along(start, end, to_start, to_end, turn=None):
        """Maps one bone onto another: stretched along its length, unchanged across it."""
        before, after = end - start, to_end - to_start
        stretch = after.length / before.length
        d = before.normalized()
        scale = Matrix.Identity(3)
        for r in range(3):
            for c in range(3):
                scale[r][c] += (stretch - 1) * d[r] * d[c]
        rotation = before.rotation_difference(after).to_matrix()
        if turn is not None:
            rotation = turn(rotation, after.normalized()) @ rotation
        linear = rotation @ scale
        return linear, to_start - linear @ start

    def turn_palm(rotation, axis):
        palm = rotation @ Vector(rig["palm_rest.Left"])
        flat = lambda v: (v - axis * v.dot(axis)).normalized()  # noqa: E731
        now, wanted = flat(palm), flat(Vector((0, -1, 0)))
        return Matrix.Rotation(math.atan2(axis.dot(now.cross(wanted)), now.dot(wanted)), 3, axis)

    chain = {"LeftShoulder": "LeftArm", "LeftArm": "LeftForeArm", "LeftForeArm": "LeftHand", "LeftHand": "LeftHandMiddle1",
             "LeftUpLeg": "LeftLeg", "LeftLeg": "LeftFoot", "LeftFoot": "LeftToeBase"}
    maps = {}
    for name, child in chain.items():
        maps[name] = along(head[name], head[child], target[name], target[child], turn_palm if name == "LeftHand" else None)
    maps["LeftForeArmRoll"] = along(head["LeftForeArm"], head["LeftHand"], target["LeftForeArm"], target["LeftHand"], turn_palm)
    maps["LeftArmSwing"] = maps["LeftArm"]
    linear, _ = maps["LeftFoot"]
    maps["LeftToeBase"] = linear, target["LeftToeBase"] - linear @ head["LeftToeBase"]
    for a, b in (("Hips", "Spine"), ("Spine", "Spine1"), ("Spine1", "Spine2"), ("Spine2", "Neck"), ("Neck", "Head")):
        maps[a] = along(head[a], head[b], target[a], target[b])
    maps["Head"] = Matrix.Identity(3), neck_shift
    flip = Matrix.Diagonal((-1, 1, 1))
    for name in [name for name in maps if name.startswith("Left")]:
        linear, offset = maps[name]
        maps["Right" + name[4:]] = flip @ linear @ flip, flip @ offset

    points = np.array([v.co[:] for v in body.data.vertices])
    result, total = np.zeros_like(points), np.zeros(len(points))
    names = {group.index: group.name for group in body.vertex_groups}
    weights = {name: np.zeros(len(points)) for name in maps}
    for vertex in body.data.vertices:
        for group in vertex.groups:
            if names[group.group] in weights:
                weights[names[group.group]][vertex.index] = group.weight
    for name, (linear, offset) in maps.items():
        moved = points @ np.array(linear).T + np.array(offset)
        result += weights[name][:, None] * moved
        total += weights[name]
    return result / total[:, None]


def pull_onto(body, points, skin):
    """Moves the standing body onto the atlas's skin, stiffly at first so parts settle before details."""
    links = neighbours(body.data)
    mesh = body.data.copy()
    # The groin of the atlas is not our figure's, and the wrists end where its hands begin.
    groin = (np.abs(points[:, 0]) < .055) & (np.abs(points[:, 2] - .80) < .075) & (points[:, 1] < -.03)
    for hold, rounds in ((.05, 150), (.2, 120), (.5, 80), (1.0, 60), (2.0, 60), (3.0, 40), (3.0, 40), (3.0, 40)):
        mesh.vertices.foreach_set("co", points.ravel())
        mesh.update()
        normals = np.empty(len(points) * 3)
        mesh.vertex_normals.foreach_get("vector", normals)
        normals = normals.reshape(-1, 3)
        goal, weight = np.zeros_like(points), np.zeros(len(points))
        for i, point in enumerate(points):
            hit, normal, _, distance = skin.find_nearest(Vector(point), .07)
            if hit is not None and normal.dot(Vector(normals[i])) > .5 and not groin[i]:
                goal[i], weight[i] = np.array(hit) - point, hold
        points = points + spread(goal * (weight > 0)[:, None], links, rounds, weight, goal)
    bpy.data.meshes.remove(mesh)
    distance = np.array([skin.find_nearest(Vector(p))[3] for p in points])
    print(f"anatomy: body lies {np.median(distance) * 1000:.1f} mm from the atlas's skin, 95% within {np.percentile(distance, 95) * 1000:.1f} mm")
    return points


def smooth_surface(body, points, name):
    """The body subdivided as the finished skin is, standing where `points` puts it."""
    data = body.data.copy()
    data.vertices.foreach_set("co", np.asarray(points, dtype=np.float32).ravel())
    thing = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(thing)
    smooth = thing.modifiers.new("smooth", "SUBSURF")
    smooth.levels = smooth.render_levels = body.modifiers["smooth"].render_levels
    bpy.context.view_layer.objects.active = thing
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    return thing


# ---------------------------------------------------------------- reading the muscles through the skin


def bake(target, source, kind, colour, image_name, cage=None, size=SIZE, margin=0):
    """Bakes one colour (a node socket made by `colour(nodes, links)`) into the target's UVs."""
    scene = bpy.context.scene
    image = bpy.data.images.new(image_name, size, size, alpha=True, float_buffer=True)
    image.colorspace_settings.name = "Non-Color"
    # Alpha stays 0 where nothing is hit, so a miss can be told from a black hit.
    image.pixels.foreach_set(np.zeros(size * size * 4, dtype=np.float32))
    shown = bpy.data.materials.new(kind)
    shown.use_nodes = True
    nodes, links = shown.node_tree.nodes, shown.node_tree.links
    nodes.clear()
    emission, output = nodes.new("ShaderNodeEmission"), nodes.new("ShaderNodeOutputMaterial")
    links.new(colour(nodes), emission.inputs["Color"])
    links.new(emission.outputs[0], output.inputs["Surface"])
    canvas = bpy.data.materials.new("canvas")
    canvas.use_nodes = True
    texture = canvas.node_tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    canvas.node_tree.nodes.active = texture
    painted = source or target
    painted.data.materials.clear()
    painted.data.materials.append(shown)
    if source:
        target.data.materials.clear()
        target.data.materials.append(canvas)
    else:
        texture = nodes.new("ShaderNodeTexImage")
        texture.image = image
        nodes.active = texture
    bpy.ops.object.select_all(action="DESELECT")
    painted.select_set(True)
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    scene.cycles.samples = 1
    bpy.ops.object.bake(type="EMIT", use_selected_to_active=bool(source), use_cage=bool(cage), cage_object=cage.name if cage else "",
                        max_ray_distance=OUTSIDE + INSIDE if source else 0, margin=margin, use_clear=False)
    pixels = np.empty(size * size * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    bpy.data.images.remove(image)
    return pixels.reshape(size, size, 4)


def attribute_colour(name, vector=True):
    def make(nodes):
        node = nodes.new("ShaderNodeAttribute")
        node.attribute_name = name
        return node.outputs["Vector" if vector else "Fac"]
    return make


def put(mesh, name, values, domain="POINT"):
    vector = values.ndim == 2
    attribute = mesh.attributes.new(name, "FLOAT_VECTOR" if vector else "FLOAT", domain)
    attribute.data.foreach_set("vector" if vector else "value", np.asarray(values, dtype=np.float32).ravel())


def smoothstep(low, high, values):
    t = np.clip((values - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def cached(body, rig, folder, store):
    """carve() and what is made from it, kept in `store` under a name that changes with the body and this file."""
    import hashlib
    points = np.array([v.co[:] for v in body.data.vertices], dtype=np.float32)
    with open(__file__, "rb") as code:
        key = hashlib.sha256(code.read() + np.round(points, 5).tobytes() + bpy.app.version_string.encode()).hexdigest()[:20]
    path = os.path.join(store, f"{key}.npz")
    if not os.path.exists(path):
        result = carve(body, rig, folder)
        height, sunken = maps(result)
        masks = {f"muscle:{name}": mask.astype(np.float32) for name, mask in outlines(result).items()}
        depth = bridge(result["vertex_height"], lambda values, step: spread(values, result["links"], (160, 40, 8)[step]))
        relief = spread(SHAPE * limit(depth), result["links"], 12) + BELLY * (result["vertex_swell"] - .4) + trunk(result["at"], spread(result["vertex_flank"], result["links"], 10))
        relief = (relief * result["keep"]).astype(np.float32)
        os.makedirs(store, exist_ok=True)
        partial = f"{path}.{os.getpid()}.npz"
        np.savez_compressed(partial, relief=relief, height=np.round(np.clip(height / RANGE + .5, 0, 1) * 65535).astype(np.uint16),
                            sunken=np.round(sunken * 255).astype(np.uint8), shape=result["shape"].astype(np.int16), **masks)
        os.replace(partial, path)
    with np.load(path) as saved:
        return {name: saved[name] for name in saved.files}


def carve(body, rig, folder):
    """Returns the height map, what each point of the smooth skin adds to it, and each muscle group's outline."""
    atlas = Atlas(folder)
    skin_points, skin_faces = atlas.skin()
    skin = tree(skin_points, skin_faces)
    names, points, faces, owner = superficial(atlas, skin)
    print(f"anatomy: {len(names)} shapes, {len(faces)} triangles")

    fitted = pull_onto(body, stand_like(body, rig, atlas), skin)
    surface = smooth_surface(body, fitted, "over the atlas")
    rest = smooth_surface(body, np.array([v.co[:] for v in body.data.vertices]), "at rest")
    count = len(surface.data.vertices)
    links = neighbours(surface.data)
    at, normal = np.empty(count * 3), np.empty(count * 3)
    surface.data.vertices.foreach_get("co", at)
    surface.data.vertex_normals.foreach_get("vector", normal)
    # Look from a slightly eased surface: a nipple or a crease of the body's own must not turn a ray aside.
    at, normal = spread(at.reshape(-1, 3), links, 3), spread(normal.reshape(-1, 3), links, 30)
    normal /= np.linalg.norm(normal, axis=1, keepdims=True)
    surface.data.vertices.foreach_set("co", at.astype(np.float32).ravel())
    surface.data.update()
    lookout = surface.copy()
    lookout.data = surface.data.copy()
    lookout.data.vertices.foreach_set("co", (at + normal * OUTSIDE).astype(np.float32).ravel())
    scene = bpy.context.scene
    scene.collection.objects.link(lookout)

    # First look: how deep the muscles lie under every point of the skin, and whose they are.
    inside = tree(points, faces)
    depth, under = np.full(count, np.nan), np.full(count, -1)
    for i in range(count):
        n = Vector(normal[i])
        hit, _, face, distance = inside.ray_cast(Vector(at[i]) + n * OUTSIDE, -n, OUTSIDE + INSIDE)
        if hit is not None:
            depth[i], under[i] = distance - OUTSIDE, owner[face]

    # The smooth shape the muscles stand on: an even skin stretched over their high points.
    known = ~np.isnan(depth)
    level = np.where(known, depth, np.nanmedian(depth))
    level = spread(level, links, 200, known * 1.0, level)
    for _ in range(6):
        # Points far below the sheet (gaps between muscles) must not drag it down.
        level = spread(np.minimum(np.where(known, depth, level), level + .0015), links, 45)

    # Hands, feet and head keep their plain surface. The relief fades out towards them.
    bones = rig.data.bones
    plain = np.empty(count * 3)
    rest.data.vertices.foreach_get("co", plain)
    plain = plain.reshape(-1, 3)
    keep = smoothstep(bones["LeftFoot"].head_local.z - .035, bones["LeftFoot"].head_local.z + .02, plain[:, 2])
    jaw = bones["Head"].head_local.z - .06 * smoothstep(.02, -.03, plain[:, 1] - bones["Head"].head_local.y)
    keep *= 1 - smoothstep(jaw - .03, jaw + .012, plain[:, 2])
    wrist, elbow = np.array(bones["LeftHand"].head_local), np.array(bones["LeftForeArm"].head_local)
    axis = (wrist - elbow) / np.linalg.norm(wrist - elbow)
    reach = (np.abs(plain) * (1, 0, 0) + plain * (0, 1, 1) - wrist) @ axis
    near = np.linalg.norm(np.abs(plain) * (1, 0, 0) + plain * (0, 1, 1) - wrist, axis=1) < .16
    keep *= np.where(near, 1 - smoothstep(-.110, -.048, reach), 1)

    # Second look, pixel by pixel in the body's UVs, for the grooves and fibres between those points.
    scene.render.engine = "CYCLES"
    muscles = bpy.data.meshes.new("atlas")
    muscles.from_pydata(points.tolist(), [], faces.tolist())
    source = bpy.data.objects.new("atlas", muscles)
    scene.collection.objects.link(source)
    put(muscles, "place", points)
    put(muscles, "owner", owner.astype(np.float32), "FACE")
    put(surface.data, "place", at)
    put(surface.data, "outward", normal)
    whole, joined = parts(names)
    packs = list(joined)
    shape = split(np.where(under >= 0, whole[under], -1), at, packs)
    shape = settle(shape, links, len(packs))
    swell = bellies(shape, links, packs, at)
    print("anatomy: numbers", dict(enumerate(packs)))
    put(surface.data, "level", np.stack([level, keep, swell], 1))
    hit = bake(surface, source, "place", attribute_colour("place"), "hit", lookout)
    whose = bake(surface, source, "owner", attribute_colour("owner", False), "whose", lookout)
    seen = bake(surface, None, "own place", attribute_colour("place"), "own")
    outward = bake(surface, None, "own normal", attribute_colour("outward"), "outward")
    flat = bake(surface, None, "level", attribute_colour("level"), "level")
    inside_uv = seen[..., 3] > 0
    found = inside_uv & (hit[..., 3] > 0)
    direction = outward[..., :3] / np.maximum(np.linalg.norm(outward[..., :3], axis=2, keepdims=True), 1e-6)
    deep = np.einsum("ijk,ijk->ij", seen[..., :3] - hit[..., :3], direction)
    height = np.where(found, flat[..., 0] - deep, np.nan)
    for unused in (surface, rest, source, lookout):
        bpy.data.objects.remove(unused)
    owned = np.where(found, whole[np.clip(np.round(whose[..., 0]).astype(int), 0, len(names) - 1)], -1)
    owned = split(owned, hit, joined)
    side = [index for index, name in enumerate(joined) if "oblique" in name or "serratus anterior" in name]
    line, crease, fibre = grooves(owned, hit, inside_uv, joined, names, whole, points, faces, owner)
    line, crease = line * calm(seen[..., :3]), crease * calm(seen[..., :3])
    return {
        "names": names, "under": under, "links": links, "keep": keep, "shape": shape, "line": line, "crease": crease, "fibre": fibre,
        "height": height.astype(np.float32), "inside": inside_uv, "fade": flat[..., 1],
        "swell": flat[..., 2], "vertex_swell": swell, "own": seen[..., :3], "at": at,
        "flank": np.isin(owned, side).astype(np.float32), "vertex_flank": np.isin(shape, side).astype(float),
        "vertex_height": np.where(known, level - depth, np.nan),
    }


def blur(values, radius):
    """Three box blurs either way, which is close to a Gaussian. Works in place of scipy, which Blender may lack."""
    values, size = np.asarray(values, np.float32), 2 * radius + 1

    def strip(source, cells, axis):
        part = np.ascontiguousarray(source[cells].T if axis == 0 else source[cells])
        for _ in range(3):
            total = np.empty((part.shape[0], part.shape[1] + size), np.float64)
            total[:, :radius + 1], total[:, radius + 1:-radius], total[:, -radius:] = part[:, :1], part, part[:, -1:]
            np.cumsum(total, axis=1, out=total)
            part = ((total[:, size:] - total[:, :-size]) / size).astype(np.float32)
        return cells, part.T if axis == 0 else part

    for axis in (0, 1):
        cuts = [slice(start, start + 128) for start in range(0, values.shape[1 - axis], 128)]
        cells = [(slice(None), cut) if axis == 0 else (cut, slice(None)) for cut in cuts]
        jobs = [functools.partial(strip, values, where, axis) for where in cells]
        result = np.empty_like(values)
        for where, part in STRIPS.map(lambda job: job(), jobs) if len(jobs) > 8 else (job() for job in jobs):
            result[where] = part
        values = result
    return values


# ---------------------------------------------------------------- the sculpture


# Neighbours that read as one muscle on a living body: no groove is cut between them.
JOINED = (
    ("descending part of {} trapezius", "transverse part of {} trapezius", "ascending part of {} trapezius"),
    ("{} rhomboid major", "{} rhomboid minor"),
    ("{} infraspinatus muscle", "{} supraspinatus", "{} teres minor"),
    ("{} latissimus dorsi", "{} teres major"),
    ("{} scalenus medius", "{} scalenus anterior", "{} omohyoid", "{} sternohyoid", "{} levator scapulae", "{} splenius capitis"),
    ("humeral head of {} flexor carpi ulnaris", "ulnar head of {} flexor carpi ulnaris"),
    ("humeral head of {} pronator teres", "ulnar head of {} pronator teres"),
    ("{} flexor digitorum superficialis", "{} flexor digitorum profundus", "{} flexor pollicis longus"),
    ("{} extensor digitorum", "{} extensor digiti minimi"),
    ("{} abductor pollicis longus", "{} extensor pollicis brevis", "{} extensor pollicis longus"),
    ("{} extensor carpi radialis longus", "{} extensor carpi radialis brevis"),
    ("{} vastus intermedius", "{} rectus femoris"),
    ("{} fibularis longus", "{} fibularis brevis", "{} extensor digitorum longus", "{} extensor hallucis longus"),
    ("{} iliocostalis lumborum", "{} longissimus thoracis", "{} serratus posterior inferior"),
    ("{} adductor longus", "{} adductor brevis", "{} pectineus"),
    ("{} semitendinosus", "{} semimembranosus"),
    ("{} tibia", "{} fibula"),
    ("{} external oblique", "{} serratus anterior"),
    ("{} vastus lateralis", "{} iliotibial tract"),
    ("manubrium", "body of sternum", "linea alba"),
)
# Bones that never show as themselves on a muscular man: what surrounds them closes over.
HIDDEN = ("{} humerus", "{} radius", "{} femur", "{} hip bone", "{} scapula", "sacrum", "{} popliteus", "abdominal part of {} pectoralis major", "{} plantaris", "{} patella",
          "{} coracobrachialis")

# Where a fan's fibres run together, on the left, in the atlas's metres.
POLES = {
    "clavicular part of {} pectoralis major": (.190, -.035, 1.215), "sternocostal part of {} pectoralis major": (.195, -.030, 1.215),
    "{} latissimus dorsi": (.170, -.005, 1.235), "descending part of {} trapezius": (.200, .020, 1.330),
    "{} gluteus maximus": (.190, .030, .790), "{} gluteus medius": (.150, .010, .830),
    "acromial part of {} deltoid": (.215, .010, 1.120), "clavicular part of {} deltoid": (.205, .000, 1.110),
    "spinal part of {} deltoid": (.205, .015, 1.110),
}
# Fibres that do not run along their muscle's length.
RUNS = {"{} external oblique": (-.55, -.45, -.75), "{} serratus anterior": (.25, -.90, -.35), "{} rectus abdominis": (0, 0, 1)}


# How two neighbours meet, as (line, crease) next to 1 for the rest. Some muscles run into each other
# without a hard line; the chest hangs over what lies below it. The first pair that fits counts.
MEETINGS = (
    ("pectoralis", "abdominis", .25, 1.5), ("pectoralis", "oblique", .30, 1.8), ("pectoralis", "pectoralis", .45, .5),
    ("latissimus", "oblique", .25, .8), ("latissimus", "longissimus", .45, .9), ("latissimus", "iliocostalis", .45, .9),
    ("oblique", "abdominis", .35, 1.3), ("abdominis", "abdominis", .12, .9), ("abdominis", "linea alba", .20, .8), ("deltoid", "deltoid", .60, .8),
    ("deltoid", "trapezius", .55, .9), ("trapezius", "infraspinatus", .80, 1.3), ("trapezius", "latissimus", .60, 1.0),
    ("latissimus", "biceps", .20, .5), ("latissimus", "triceps", .35, .7),
    ("biceps brachii", "biceps brachii", .25, .4), ("triceps", "triceps", .60, .8), ("biceps brachii", "triceps", .50, .9),
    ("gluteus", "", .25, .55), ("longissimus", "", .35, .6), ("trapezius", "", .55, .9),
)


def meeting(joined):
    """The strength of the line and of the crease for every two shapes."""
    line, crease = np.ones((len(joined) + 1,) * 2, np.float32), np.ones((len(joined) + 1,) * 2, np.float32)
    for one, other, thin, deep in reversed(MEETINGS):
        a = [i for i, name in enumerate(joined) if one in name]
        b = [i for i, name in enumerate(joined) if other in name]
        for pair in (np.ix_(a, b), np.ix_(b, a)):
            line[pair], crease[pair] = thin, deep
    return line, crease


# Where small muscles crowd round a joint their lines would tangle. (centre on the left, in the atlas's metres; reach; how much stays)
CALM = (((.185, .000, 1.185), .050, .30), ((.095, .010, .435), .090, .30), ((.0, -.06, .800), .050, .20), ((.0, .09, .915), .060, .25))


def calm(place):
    """How much of the lines stays at each place: 1 nearly everywhere, less in the armpits, round the knees, in the groin and above the seat."""
    result = np.ones(place.shape[:-1], np.float32)
    for centre, reach, left in CALM:
        gap = np.abs(place[..., :1]) - centre[0], place[..., 1:2] - centre[1], place[..., 2:3] - centre[2]
        result *= 1 - (1 - left) * np.exp(-((np.concatenate(gap, axis=-1) / reach) ** 2).sum(axis=-1))
    return result


def trunk(place, flank):
    """What the bones add to the torso, in metres: the furrow of the spine between its two long muscles, and the ribs.

    `flank` is 1 where the muscles of the side lie, the only place where ribs show."""
    x, y, z = np.abs(place[..., 0]), place[..., 1], place[..., 2]
    back = smoothstep(.0, .03, y) * smoothstep(.90, .96, z) * (1 - smoothstep(1.27, 1.36, z))
    spine = .0024 * np.exp(-((x - .034) / .017) ** 2) - .0052 * np.exp(-(x / .011) ** 2)
    side = flank * smoothstep(.095, .115, x) * smoothstep(-.105, -.075, y) * (1 - smoothstep(.005, .035, y))
    side = side * smoothstep(1.00, 1.04, z) * (1 - smoothstep(1.13, 1.17, z))
    ribs = .0017 * np.sin(2 * np.pi * (z - .6 * y) / .031)
    return (back * spine + side * ribs).astype(np.float32)


def parts(names):
    """Numbers the shapes that get a groove round them. Returns each atlas shape's number (-1: hidden), and their names."""
    at = {name: index for index, (name, _) in enumerate(names)}
    whole = np.arange(len(names))
    for group in JOINED:
        for side in ("left", "right"):
            members = [at[name.format(side)] for name in group if name.format(side) in at]
            whole[members] = members[0] if members else 0
    for name in HIDDEN:
        for side in ("left", "right"):
            if name.format(side) in at:
                whole[at[name.format(side)]] = -1
    return whole, [name for name, _ in names]


def settle(owner, links, count):
    """Cleans the shapes on the skin's points: gaps go to their neighbours and slivers disappear."""
    best, result = np.zeros(len(owner)), np.full(len(owner), -1)
    for index in range(count):
        if (owner == index).any():
            share = spread((owner == index).astype(float), links, 6)
            result, best = np.where(share > best, index, result), np.maximum(best, share)
    for _ in range(80):  # points no muscle was found under
        if (result >= 0).all():
            break
        here, there = links
        empty = (result[here] < 0) & (result[there] >= 0)
        result[here[empty]] = result[there[empty]]
    return result


def split(owned, hit, joined):
    """Cuts the rectus into its packs."""
    result, extra = owned.copy(), len(joined)
    for side in ("left", "right"):
        for name, value, cuts in (("rectus abdominis", hit[..., 2] - .10 * np.abs(hit[..., 0]), np.array([.960, 1.022, 1.086])),):
            index = joined.index(f"{side} {name}")
            mine = owned == index
            result[mine] = extra + np.searchsorted(cuts, value[mine])
            joined += [f"{side} {name}"] * (len(cuts) + 1)
            extra = len(joined)
    return result


def grooves(owned, hit, inside, joined, names, whole, points, faces, owner):
    """The clean line between muscles, the wider crease it lies in, and the fibres, each from 0 (skin) to 1 (deepest)."""
    def borders(owned, radius):
        """Which shape rules each pixel, which comes next, and how clearly: 0 where two shapes meet, 1 well inside one."""
        first, second = np.zeros(owned.shape, np.float32), np.zeros(owned.shape, np.float32)
        ruler, rival, pad = np.full(owned.shape, -1), np.full(owned.shape, -1), radius * 4
        order = np.argsort(owned, axis=None, kind="stable")
        ranks = owned.ravel()[order]

        def share_of(index):
            cells = order[np.searchsorted(ranks, index):np.searchsorted(ranks, index, "right")]
            y, x = np.divmod(cells, owned.shape[1])
            box = (slice(max(0, y.min() - pad), y.max() + pad), slice(max(0, x.min() - pad), x.max() + pad))
            known = blur((owned[box] >= 0).astype(np.float32), radius)
            return index, box, blur((owned[box] == index).astype(np.float32), radius) / np.maximum(known, 1e-3)

        with concurrent.futures.ThreadPoolExecutor(6) as pool:
            for index, box, share in pool.map(share_of, np.unique(ranks[ranks >= 0])):
                a, b = first[box], second[box]
                won, next_best = share > a, share > b
                rival[box] = np.where(won, ruler[box], np.where(next_best, index, rival[box]))
                second[box] = np.where(won, a, np.maximum(b, share))
                first[box] = np.where(won, share, a)
                ruler[box] = np.where(won, index, ruler[box])
        clear = np.where(first > 0, (first - second) / np.maximum(first + second, 1e-3), 1)
        return ruler, rival, clear

    owned = np.where(inside, owned, -1)
    tidy, _, _ = borders(owned, 10)
    tidy = np.where(inside, tidy, -1)
    tidy, close, sharp = borders(tidy, 3)
    ruler, far, wide = borders(np.where(inside, tidy, -1), 10)
    thin, deep = meeting(joined)
    # The lines come and go a little, as if drawn by hand.
    x, y, z = np.moveaxis(hit[..., :3], -1, 0)
    pressure = .10 + .90 * smoothstep(-.55, .45, np.sin(x * 43 + 1.7 * np.sin(z * 31)) * np.sin(z * 38 + 1.3 * np.sin(y * 41)))
    line = (1 - np.clip(sharp / .85, 0, 1)) ** 1.5 * np.where(hit[..., 3] > 0, pressure, .6) * blur(thin[tidy, close], 4)
    crease = (1 - np.clip(wide, 0, 1)) ** 1.6 * blur(deep[ruler, far], 6) * (.45 + .55 * pressure)

    fibre = np.zeros(owned.shape, np.float32)
    random = np.random.default_rng(11)
    order = np.argsort(tidy, axis=None, kind="stable")
    ranks = tidy.ravel()[order]
    found = hit[..., 3].ravel() > 0
    place = hit[..., :3].reshape(-1, 3)
    for index in np.unique(ranks[ranks >= 0]):
        cells = order[np.searchsorted(ranks, index):np.searchsorted(ranks, index, "right")]
        cells = cells[found[cells]]
        name = joined[index]
        plain = name.replace("left", "{}").replace("right", "{}")
        if len(cells) < 400 or index < len(names) and names[index][1] is None:
            continue
        flip = -1 if name.startswith("right") or " right " in name else 1
        here = place[cells] * (flip, 1, 1)
        if plain in POLES:
            pole = np.array(POLES[plain])
            offset = here - pole
            middle = offset.mean(axis=0)
            axis = middle / np.linalg.norm(middle)
            _, _, turn = np.linalg.svd(offset[::max(1, len(offset) // 3000)], full_matrices=False)
            across = np.cross(turn[2], axis)
            across /= np.linalg.norm(across)
            angle = np.arctan2(offset @ across, offset @ axis)
            over, along = angle * np.linalg.norm(middle), np.linalg.norm(offset, axis=1)
        else:
            source = joined.index(name)
            shape = np.unique(faces[np.isin(owner, np.flatnonzero(whole == whole[source])) if whole[source] >= 0 else owner == source])
            shape = points[shape] * (flip, 1, 1)
            shape = shape[::max(1, len(shape) // 4000)]
            centre = shape.mean(axis=0)
            _, _, turn = np.linalg.svd(shape - centre, full_matrices=False)
            axis = turn[0]
            if plain in RUNS:
                axis = np.array(RUNS[plain]) / np.linalg.norm(RUNS[plain])
            broad = turn[1] - axis * (turn[1] @ axis)
            if np.linalg.norm(broad) < .3:
                broad = turn[0] - axis * (turn[0] @ axis)
            broad /= np.linalg.norm(broad)
            along, over = (here - centre) @ axis, (here - centre) @ broad
            if plain not in RUNS:  # fibres close up towards both ends, as the muscle does
                t, u = (shape - centre) @ axis, (shape - centre) @ broad
                stops = np.linspace(t.min(), t.max(), 17)
                bands = [u[np.abs(t - s) < (stops[1] - stops[0])] for s in stops]
                low, high = (np.convolve(np.pad([np.percentile(b, q) if len(b) else 0 for b in bands], 1, "edge"), [.25, .5, .25], "valid") for q in (4, 96))
                width = np.maximum(np.interp(along, stops, high - low), .008)
                over = (over - np.interp(along, stops, (low + high) / 2)) / width * (high - low).max()
        total = np.zeros(len(cells), np.float32)
        for gap, thick, depth in ((.0085, .0011, 1.0), (.0042, .0007, .55)):
            spots = np.cumsum(random.uniform(.6, 1.4, int(np.ptp(over) / gap) + 4) * gap) + over.min() - gap
            near = np.clip(np.searchsorted(spots, over), 1, len(spots) - 1)
            near = np.where(over - spots[near - 1] < spots[near] - over, near - 1, near)
            # Every line comes and goes along the muscle.
            wave = np.sin(along / random.uniform(.035, .09, len(spots))[near] + random.uniform(0, 6.3, len(spots))[near])
            weight = random.uniform(.45, 1, len(spots))[near] * smoothstep(-.7, .5, wave)
            total = np.maximum(total, depth * weight * np.exp(-((over - spots[near]) / thick) ** 2))
        fibre.ravel()[cells] = total * (.6 if "gluteus" in plain or "trapezius" in plain else 1)
    return line.astype(np.float32), crease.astype(np.float32), blur(fibre, 1)


# How much rounder some muscles stand than the rest.
FULLER = {"pectoralis": 4.2, "latissimus": 1.7, "deltoid": .75, "triceps": .75, "gluteus maximus": .35, "trapezius": .8, "abdominis": .6, "oblique": .9, "vastus": 1.45, "rectus femoris": 1.45, "gastrocnemius": 1.35,
          "extensor": .85, "flexor": .85, "sternocleidomastoid": .7}


def bellies(shape, links, joined, place):
    """How far each point stands on its muscle's belly: about 0 where muscles meet, 1 in the middle of a broad one."""
    near, far, gain = np.zeros(len(shape)), np.zeros(len(shape)), np.ones(len(shape))

    def belly(index):
        # Only the points within reach of the muscle matter to it.
        own = place[shape == index]
        near = np.flatnonzero(((place > own.min(axis=0) - .09) & (place < own.max(axis=0) + .09)).all(axis=1))
        number = np.full(len(shape), -1)
        number[near] = np.arange(len(near))
        here, there = number[links[0]], number[links[1]]
        both = (here >= 0) & (there >= 0)
        local = here[both], there[both]
        close = spread((shape[near] == index).astype(float), local, 24)
        return index, near, close, spread(close, local, 170)

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        for index, around, close, wide in pool.map(belly, np.unique(shape[shape >= 0])):
            mine = shape[around] == index
            own = around[mine]
            near[own], far[own] = close[mine], wide[mine]
            gain[own] = next((more for part, more in FULLER.items() if part in joined[index]), 1)
    return spread(gain * (.5 * smoothstep(.4, 1, near) + .5 * smoothstep(.15, 1, far)), links, 12)


BELLY, CREASE, LINE, FIBRE, SHAPE = .0060, .0018, .0009, .0006, .55  # metres; SHAPE is how much of the atlas's own depth is used


def limit(height):
    """Holds the relief to a few millimetres, easing into the limits so that a gap gets no hard rim."""
    return np.where(height > 0, .0032 * np.tanh(height / .0032), .0042 * np.tanh(height / .0042))


EVEN = .35  # plain skin's value in the map of hollows and ridges
GAP = .0065  # deeper than this is a place the atlas leaves empty, not a groove


def bridge(height, average):
    """Lays skin over the atlas's gaps, level with what surrounds them. `average(values, step)` blurs a field."""
    whole = np.nan_to_num(height, nan=-1) > -GAP
    values = np.where(whole, height, 0)
    filled = np.where(whole, values, -.001)
    for step in range(3):  # from wide to narrow, each better informed
        weight = average(whole.astype(np.float32), step)
        near = average(values, step) / np.maximum(weight, 1e-3)
        filled = np.where(whole, values, np.where(weight > .04, near, filled))
    return filled


def maps(result):
    """The height map, and how dark each spot is: EVEN on plain skin, more in a hollow, less on a ridge. Both reach past the seams."""
    inside = result["inside"].astype(np.float32)
    depth = bridge(np.where(result["inside"], result["height"], np.nan), lambda values, step: blur(values, (40, 14, 5)[step]))
    base = SHAPE * limit(depth) + BELLY * (result["swell"] - .4) + trunk(result["own"], blur(result["flank"], 14))
    # Carry the edges outwards so that filtering across a seam never picks up the empty background.
    filled = base * inside
    for radius in (24, 8, 3, 1):
        weight = blur(inside, radius)
        filled = np.where(inside > 0, base, np.where(weight > 1e-3, blur(base * inside, radius) / np.maximum(weight, 1e-3), filled))
    fade = np.where(inside > 0, result["fade"], blur(result["fade"] * inside, 3) / np.maximum(blur(inside, 3), 1e-3))
    height = blur(filled.astype(np.float32), 7) - CREASE * result["crease"] - LINE * result["line"] - FIBRE * result["fibre"]
    dark = np.clip(.38 * result["line"] + .34 * result["crease"] + .30 * result["fibre"], 0, 1)
    height = (height * fade).astype(np.float32)
    hollow = np.clip((blur(height, 26) - height) / .0022, -1, 1)
    return height, np.clip(EVEN + .55 * dark * fade + .25 * hollow, 0, 1).astype(np.float32)


def mainland(values, links, share=.12):
    """Drops patches much smaller than the largest one: slivers of a muscle showing between others."""
    here, there = links
    label = np.where(values > .3, np.arange(len(values)), len(values))
    joined = (values[here] > .3) & (values[there] > .3)
    here, there = here[joined], there[joined]
    while True:
        lowest = label.copy()
        np.minimum.at(lowest, here, label[there])
        lowest = np.where(lowest < len(values), lowest[np.minimum(lowest, len(values) - 1)], lowest)
        if (lowest == label).all():
            break
        label = lowest
    size = np.bincount(label, minlength=len(values) + 1)
    size[len(values)] = 0
    small = (label < len(values)) & (size[label] < share * size.max())
    return np.where(small, 0, values)


def outlines(result):
    """Each muscle group as a value from 0 to 1 at every point: full on the belly, soft at the edge."""
    names, under, links = result["names"], result["under"], result["links"]
    groups = {}
    for index, (_, group) in enumerate(names):
        for name in (group or "").split(","):
            if name:
                groups.setdefault(name, set()).add(index)
    masks = {}
    for name, owners in groups.items():
        inside = np.isin(under, list(owners)).astype(float)
        # Close pinholes and drop strays, then soften the edge without spilling far onto the next muscle.
        inside = mainland(smoothstep(.35, .65, spread(inside, links, 10)), links)
        # Brightest on the belly, and running out softly towards the edge.
        near, deep = spread(inside, links, 85), spread(inside, links, 220)
        masks[name] = smoothstep(.05, .86, near) * (.55 + .45 * smoothstep(.25, .85, deep / max(deep.max(), 1e-6)))
        if name == "Upper back":  # it works between the shoulder blades, not up the neck, and the spine stays bare
            x, _, z = result["at"].T
            masks[name] *= (1 - .85 * smoothstep(1.25, 1.33, z)) * (1 - .6 * np.exp(-(x / .012) ** 2))
    return masks
