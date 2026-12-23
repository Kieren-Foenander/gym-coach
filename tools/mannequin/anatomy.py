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
import math
import os

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

SIZE = 4096  # the height map's side, about 0.6 mm to a pixel on this body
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
    "{} infraspinatus muscle": "Upper back",
    "{} supraspinatus": "Upper back",
    "{} teres minor": "Upper back",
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
    origin = curve([(.004, .05, 1.165), (.010, .05, 1.105), (.036, .05, 1.045), (.070, .05, .995), (.104, .040, .965),
                    (.138, -.01, .975)], across)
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
    heights = np.linspace(1.190, .815, 420)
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
    ends = np.clip(np.minimum(heights - .815, 1.190 - heights) / .025, 0, 1)[None, :]
    pillow = np.sqrt(side * (2 - side)) * np.sqrt(pack * (2 - pack)) * np.sqrt(ends * (2 - ends))
    abs_ = sheet(rows, .0025 + .0070 * (1 - pillow) + .0003 * fibres(120, 9, 2)[:, None],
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
    count = np.bincount(here, minlength=len(values)).astype(float)
    shape = (-1,) + (1,) * (values.ndim - 1)
    for _ in range(rounds):
        total = np.stack([np.bincount(here, weights=column[there], minlength=len(values)) for column in np.atleast_2d(values.T)], -1)
        total = total.reshape(values.shape)
        if fixed is None:
            values = (values + total / np.maximum(count, 1).reshape(shape)) / 2
        else:
            values = (fixed.reshape(shape) * target + total) / (fixed + np.maximum(count, 1)).reshape(shape)
    return values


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
        relief = bridge(result["vertex_height"], lambda values, step: spread(values, result["links"], (160, 40, 8)[step]))
        relief = spread(limit(relief), result["links"], 4)  # the points are too few for a crisp edge; the map has those
        relief = ((relief + result["vertex_swell"]) * result["keep"]).astype(np.float32)
        os.makedirs(store, exist_ok=True)
        partial = f"{path}.{os.getpid()}.npz"
        np.savez_compressed(partial, relief=relief, height=np.round((height / .012 + .5) * 65535).astype(np.uint16),
                            sunken=np.round(sunken * 255).astype(np.uint8), **masks)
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
    jaw = bones["Head"].head_local.z + np.where(plain[:, 1] < bones["Head"].head_local.y, -.035, .0)
    keep *= 1 - smoothstep(jaw - .03, jaw + .012, plain[:, 2])
    wrist, elbow = np.array(bones["LeftHand"].head_local), np.array(bones["LeftForeArm"].head_local)
    axis = (wrist - elbow) / np.linalg.norm(wrist - elbow)
    reach = (np.abs(plain) * (1, 0, 0) + plain * (0, 1, 1) - wrist) @ axis
    near = np.linalg.norm(np.abs(plain) * (1, 0, 0) + plain * (0, 1, 1) - wrist, axis=1) < .16
    keep *= np.where(near, 1 - smoothstep(-.085, -.030, reach), 1)

    # Second look, pixel by pixel in the body's UVs, for the grooves and fibres between those points.
    scene.render.engine = "CYCLES"
    muscles = bpy.data.meshes.new("atlas")
    muscles.from_pydata(points.tolist(), [], faces.tolist())
    source = bpy.data.objects.new("atlas", muscles)
    scene.collection.objects.link(source)
    put(muscles, "place", points)
    put(surface.data, "place", at)
    put(surface.data, "outward", normal)
    swell = bellies(under, links, count)
    put(surface.data, "level", np.stack([level, keep, swell], 1))
    hit = bake(surface, source, "place", attribute_colour("place"), "hit", lookout)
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
    return {
        "names": names, "under": under, "links": links, "keep": keep,
        "height": height.astype(np.float32), "inside": inside_uv, "fade": flat[..., 1],
        "swell": flat[..., 2], "vertex_swell": swell,
        "vertex_height": np.where(known, level - depth, np.nan),
    }


def blur(values, radius):
    """Three box blurs either way, which is close to a Gaussian. Works in place of scipy, which Blender may lack."""
    for axis in (0, 1):
        for _ in range(3):
            padded = np.pad(values, [(radius + 1, radius) if a == axis else (0, 0) for a in (0, 1)], mode="edge")
            total = np.cumsum(padded, axis=axis, dtype=np.float64)
            size = 2 * radius + 1
            values = (np.take(total, range(size, total.shape[axis]), axis) - np.take(total, range(total.shape[axis] - size), axis)) / size
            values = values.astype(np.float32)
    return values


def soften(height, fibres=.45):
    """Turns hairline cracks and hard steps into rounded valleys, and keeps the fibres as a faint grain."""
    lifted = height
    for radius in (6, 3):  # close what is narrower than about 7 mm: raise it to the surface, then settle back
        lifted = extreme(extreme(lifted, radius, np.maximum), radius, np.minimum)
    lifted = height + (lifted - height) * .85
    smooth = blur(lifted, 4)
    return smooth + np.clip(lifted - smooth, -.0005, .0005) * fibres


def extreme(values, radius, choose):
    """The highest (np.maximum) or lowest (np.minimum) value within `radius` pixels, along each axis in turn."""
    for axis in (0, 1):
        best = values
        for step in range(1, radius + 1):
            best = choose(best, choose(np.roll(values, step, axis), np.roll(values, -step, axis)))
        values = best
    return values


def bellies(under, links, count):
    """A gentle swell for every muscle: highest along its middle, lowest where it meets the next one."""
    swell = np.zeros(count)
    for index in np.unique(under[under >= 0]):
        own = (under == index).astype(float)
        swell = np.where(own > 0, spread(own, links, 40), swell)
    return BELLY * (smoothstep(.35, 1, spread(swell, links, 4)) - .6)


BELLY = .0026


def limit(height):
    """Holds the relief to a few millimetres, easing into the limits so that a gap gets no hard rim."""
    return np.where(height > 0, .0032 * np.tanh(height / .0032), .0042 * np.tanh(height / .0042))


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
    """The height map, and how sunken each spot is, for the dark lines between muscles. Both reach past the seams."""
    inside = result["inside"].astype(np.float32)
    result["height"] = bridge(np.where(result["inside"], result["height"], np.nan), lambda values, step: blur(values, (40, 14, 5)[step]))
    height = np.where(result["inside"], (limit(result["height"]) + result["swell"]) * result["fade"], 0).astype(np.float32)
    # Carry the edges outwards so that filtering across a seam never picks up the empty background.
    filled = height * inside
    for radius in (24, 8, 3, 1):
        weight = blur(inside, radius)
        filled = np.where(inside > 0, height, np.where(weight > 1e-3, blur(height * inside, radius) / np.maximum(weight, 1e-3), filled))
    filled = soften(filled)
    sunken = np.zeros_like(filled)
    for radius, depth in ((6, .0011), (16, .0026)):
        sunken = np.maximum(sunken, smoothstep(0, 1, (blur(filled, radius) - filled) / depth))
    return filled, blur(sunken, 2)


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
        masks[name] = smoothstep(.30, .95, spread(inside, links, 16)) * smoothstep(.1, .8, spread(inside, links, 3))
    return masks
