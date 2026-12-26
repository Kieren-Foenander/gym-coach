"""Check a saved exercise scene: planted ankles, optional bar contact and loop closure.

blender -b path/to/exercise.blend --python-exit-code 1 --python tools/blender/check_motion.py
Bar contact uses grip metadata when present. Set rig["feet_planted"] = False
for hanging movements, where ankle travel is intentional.
"""
import os
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from trainer import bar_grip

scene = bpy.context.scene
rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
bar = bpy.data.objects.get(rig.get("grip_bar", "Barbell")) if "grip_palm.L" in rig else None
feet = {}
initial = {}
max_drift = 0.0
max_contact = 0.0
contact_frame = 0
clearance = float("inf")
clearance_at = None
check_clearance = rig.get("shaft_clearance", bar is not None and bar.name == "Pushdown bar")
body = next((obj for obj in scene.objects if obj.type == "MESH" and "body" in obj.vertex_groups and obj.name != "Shorts"), None)

for frame in range(scene.frame_start, scene.frame_end + 2):
    scene.frame_set(frame)
    for side in (".L", ".R"):
        foot = rig.matrix_world @ rig.pose.bones[f"foot{side}"].head
        feet.setdefault(side, foot.copy())
        max_drift = max(max_drift, (foot - feet[side]).length)
        if bar is not None:
            contact = bar_grip(rig, side, Vector(rig[f"grip_palm{side}"]))
            relative = bar.matrix_world.inverted() @ contact
            error = Vector((0, relative.y, relative.z)).length
            if error > max_contact:
                max_contact, contact_frame = error, frame
    for bone in rig.pose.bones:
        initial.setdefault(bone.name, bone.matrix.copy())
    if bar is not None and check_clearance and (frame == 1 or frame % 10 == 0):
        tree = BVHTree.FromObject(body, bpy.context.evaluated_depsgraph_get())
        inverse = body.matrix_world.inverted()
        normal_matrix = body.matrix_world.to_3x3().inverted().transposed()
        for x in (-0.16, -0.12, -0.08, 0, 0.08, 0.12, 0.16):
            sample = bar.matrix_world @ Vector((x, 0, 0))
            nearest, normal, _, _ = tree.find_nearest(inverse @ sample)
            separation = (sample - body.matrix_world @ nearest).dot((normal_matrix @ normal).normalized())
            if separation - 0.014 < clearance:
                clearance = separation - 0.014
                clearance_at = (frame, x)

max_loop = max(
    abs(rig.pose.bones[name].matrix[row][col] - matrix[row][col])
    for name, matrix in initial.items() for row in range(4) for col in range(4)
)
contact_report = f"{max_contact:.6f} m at frame {contact_frame}" if bar is not None else "not applicable"
print(f"MOTION ankle travel={max_drift:.6f} m, bar contact={contact_report}, loop error={max_loop:.6f}")
if check_clearance:
    print(f"MOTION minimum sampled shaft clearance={clearance:.6f} m at {clearance_at}")
    assert clearance > -0.003, "Shaft intersects the body"
if rig.get("feet_planted", True):
    assert max_drift < 0.001, "Feet move during a planted exercise"
assert max_contact < 0.005, "Hand leaves the bar"
assert max_loop < 0.001, "Pose does not close its loop"
