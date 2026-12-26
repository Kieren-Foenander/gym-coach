"""Check a standing-start barbell hinge, including sampled leg clearance."""
import math
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

scene = bpy.context.scene
rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
bar = bpy.data.objects["Barbell"]
body = next(obj for obj in scene.objects if obj.type == "MESH" and "body" in obj.vertex_groups and obj.name != "Shorts")
minimum_clearance = float("inf")
clearance_at = None
minimum_elbow = 180.0
bar_y = []

for frame in range(scene.frame_start, scene.frame_end + 1):
    scene.frame_set(frame)
    bar_y.append(bar.location.y)
    for side in (".L", ".R"):
        shoulder, elbow, wrist = [rig.matrix_world @ rig.pose.bones[name + side].head for name in ("upperarm01", "lowerarm01", "wrist")]
        minimum_elbow = min(minimum_elbow, math.degrees((shoulder - elbow).angle(wrist - elbow)))
    if frame == 1 or frame % 10 == 0:
        tree = BVHTree.FromObject(body, bpy.context.evaluated_depsgraph_get())
        inverse = body.matrix_world.inverted()
        normal_matrix = body.matrix_world.to_3x3().inverted().transposed()
        for x in (-0.16, -0.12, -0.08, 0, 0.08, 0.12, 0.16):
            sample = Vector((x, bar.location.y, bar.location.z))
            nearest, normal, _, _ = tree.find_nearest(inverse @ sample)
            separation = (sample - body.matrix_world @ nearest).dot((normal_matrix @ normal).normalized())
            if separation - 0.014 < minimum_clearance:
                minimum_clearance = separation - 0.014
                clearance_at = (frame, x)

print(f"HINGE minimum sampled shaft clearance={minimum_clearance:.6f} m at {clearance_at}, minimum elbow angle={minimum_elbow:.3f} degrees")
assert minimum_elbow > 175, "Elbows bend during the hinge"
assert max(bar_y) - min(bar_y) < 0.002, "Bar drifts away from its vertical path"
assert minimum_clearance > -0.003, "Shaft intersects the legs"
