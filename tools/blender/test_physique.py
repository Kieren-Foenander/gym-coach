"""Run with blender -b --python-exit-code 1 -P tools/blender/test_physique.py."""
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import physique
from trainer import contract, flex, measure

# Corresponding points on the lateral arm, thigh, chest and waist of the atlas.
points = np.array([[.232, .035, 1.24], [.16, .01, .65], [.08, -.13, 1.30], [.13, 0, 1.04]])
arm = np.array([1., 0., 0., 0.])
mirror = np.array([-1., 1., 1.])
delta = physique.sculpt(points, arm)
np.testing.assert_allclose(physique.sculpt(points * mirror, arm), delta * mirror)
assert delta[0, 0] > .02 and delta[1, 0] > .015
assert delta[2, 1] < -.015 and delta[3, 0] < 0

# Check that the key respects object transforms and that only selected vertices
# move, even when the skin and cloth use separate shape-key tracks.
scene = bpy.context.scene
objects = []
keys = []
movement = delta * np.array([.08, 0., .22, 0.])[:, None]
for name in ("Test skin", "Test shorts"):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points.tolist(), [], [(0, 1, 2), (1, 2, 3)])
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    obj.location = (1, -2, 0)
    obj.scale = (.9, .9, .9)
    bpy.context.view_layer.update()
    objects.append((obj, measure(obj)[0]))
    keys.append(flex(obj, movement))

for frame, value in ((1, 0.), (16, 1.), (31, 0.)):
    contract({"flex": keys}, value, frame)
for frame, value in ((1, 0.), (16, 1.), (31, 0.)):
    scene.frame_set(frame)
    graph = bpy.context.evaluated_depsgraph_get()
    for obj, rest in objects:
        posed, _ = measure(obj.evaluated_get(graph))
        np.testing.assert_allclose(posed, rest + movement * value, atol=1e-6)
print("PASS: symmetric sculpt, regional contraction, cloth tracking and loop closure")
