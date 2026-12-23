"""Equipment from gym3d (https://github.com/devteamdrew/gym3d, MIT): built once, then loaded from the cache.

gym3d draws its pieces in code with three.js. gym3d/export.mjs runs that code and writes a GLB with
one node per moving part, and a JSON file with the points and lengths a mechanism needs. Both are in
metres and in Blender's axes. A piece's front (where the user stands or sits) faces -Y.
"""

import hashlib
import json
import os
import subprocess
import tempfile

import bpy
from mathutils import Vector

REPOSITORY = "https://github.com/devteamdrew/gym3d"
COMMIT = "6d4d3183bb5e8739a1fef5063fe048bd7049dfdf"
HERE = os.path.dirname(os.path.abspath(__file__))
# The pieces are the size of real ones, made for a man of about 1.80 m. The figure is 1.62 m.
SCALE = 0.9


def cache():
    data = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.environ.get("MANNEQUIN_CACHE") or os.path.join(data, "gym-trainer")


def checkout():
    """gym3d at the pinned commit, with three.js installed beside it."""
    folder = os.path.join(cache(), "gym3d", COMMIT[:12])
    if not os.path.isdir(folder):
        os.makedirs(os.path.dirname(folder), exist_ok=True)
        with tempfile.TemporaryDirectory(dir=os.path.dirname(folder)) as work:
            for command in (["git", "init", "-q"], ["git", "fetch", "-q", "--depth", "1", REPOSITORY, COMMIT],
                            ["git", "checkout", "-q", "FETCH_HEAD"],
                            ["bun", "install", "--production", "--ignore-scripts", "--silent"]):
                subprocess.run(command, cwd=work, check=True)
            os.chmod(work, 0o755)
            try:
                os.rename(work, folder)
            except OSError:  # another render finished the same checkout first
                if not os.path.isdir(folder):
                    raise
            os.makedirs(work, exist_ok=True)  # for the context manager to remove
    return folder


def exported(piece, options):
    """The folder with the piece's GLB and JSON, building them the first time these options are asked for."""
    exporter = os.path.join(HERE, "gym3d", "export.mjs")
    with open(exporter, "rb") as code:
        key = hashlib.sha256(code.read() + json.dumps([COMMIT, piece, options], sort_keys=True).encode()).hexdigest()[:16]
    folder = os.path.join(cache(), "gym3d", f"{piece}-{key}")
    if not os.path.exists(os.path.join(folder, f"{piece}.json")):  # written last
        subprocess.run(["bun", exporter, checkout(), piece, folder, json.dumps(options)], check=True)
    return folder


class Model:
    """A loaded piece: `root` places and scales it, `parts` holds an empty for each moving part."""

    def __init__(self, piece, options, finish, scale=SCALE):
        folder = exported(piece, options)
        with open(os.path.join(folder, f"{piece}.json")) as file:
            self.data = json.load(file)
        self.scale = scale
        bpy.ops.object.select_all(action="DESELECT")
        bpy.ops.import_scene.gltf(filepath=os.path.join(folder, f"{piece}.glb"))
        meshes = [thing for thing in bpy.context.selected_objects if thing.type == "MESH"]
        self.root = self.empty(piece, None)
        self.root.scale = (scale,) * 3
        self.parts, self.meshes = {}, {}
        for mesh in meshes:
            part = mesh["part"]
            if part not in self.parts:
                self.parts[part] = self.empty(f"{piece} {part}", self.root)
                self.meshes[part] = []
            mesh.parent = self.parts[part]
            mesh.matrix_parent_inverse.identity()
            mesh["visual"] = True  # shown, but collisions are checked against simpler stand-ins
            mesh.data.materials.clear()
            mesh.data.materials.append(finish(mesh["slot"]))
            self.meshes[part].append(mesh)

    @staticmethod
    def empty(name, parent):
        thing = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(thing)
        thing.parent = parent
        return thing

    def hang(self, part, point):
        """Moves a part's origin to a point of the piece, so it can turn about it."""
        point = Vector(point)
        self.parts[part].location = point
        for mesh in self.meshes[part]:
            mesh.location = -point

    def world(self, point):
        return self.root.matrix_world @ Vector(point)

    def triangles(self, *parts):
        """The parts' points in the world and their triangles, for a collision tree."""
        points, faces = [], []
        for part in parts:
            for mesh in self.meshes[part]:
                start = len(points)
                points.extend(mesh.matrix_world @ vertex.co for vertex in mesh.data.vertices)
                mesh.data.calc_loop_triangles()
                faces.extend(tuple(start + v for v in triangle.vertices) for triangle in mesh.data.loop_triangles)
        return points, faces
