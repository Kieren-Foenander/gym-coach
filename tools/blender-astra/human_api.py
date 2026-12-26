"""
Renders exercise demonstrations: a mannequin performing a movement, with the
working muscles lit up.

Run with Blender, which needs the MPFB extension (the human generator) and
the MakeHuman base assets (skin, eyes, hair, shoes) in MPFB's user data
folder. tools/blender/README.md says how to get both.

    blender -b --python tools/blender/trainer.py -- <exercise> <output-dir> [--still]

Each exercise produces a folder of PNG frames. tools/blender/render.sh turns
those into the looping video the app plays.
"""
import math
import os
import sys
import bpy
from mathutils import Quaternion, Vector
FPS = 30
WIDTH, HEIGHT = (720, 900)
INK = (0.0024, 0.0027, 0.0033)
SHORTS = (0.012, 0.013, 0.016)
VOLT = (0.68, 1.0, 0.047)
STEEL = (0.07, 0.075, 0.085)
PHYSIQUE = {'l-upperarm-muscle-incr': 1.0, 'r-upperarm-muscle-incr': 1.0, 'l-upperarm-shoulder-muscle-incr': 1.0, 'r-upperarm-shoulder-muscle-incr': 1.0, 'l-lowerarm-muscle-incr': 0.8, 'r-lowerarm-muscle-incr': 0.8, 'torso-muscle-pectoral-incr': 1.0, 'torso-muscle-dorsi-incr': 0.8, 'torso-vshape-incr': 0.6, 'stomach-tone-incr': 1.0, 'l-upperleg-muscle-incr': 0.8, 'r-upperleg-muscle-incr': 0.8, 'l-lowerleg-muscle-incr': 0.7, 'r-lowerleg-muscle-incr': 0.7}
OUTFIT = [('Eyes', 'eyes/high-poly/high-poly.mhclo'), ('Eyebrows', 'eyebrows/eyebrow001/eyebrow001.mhclo'), ('Eyelashes', 'eyelashes/eyelashes01/eyelashes01.mhclo'), ('Hair', 'hair/short02/short02.mhclo'), ('Clothes', 'clothes/shoes05/shoes05.mhclo')]
SKIN = 'skins/young_caucasian_male/young_caucasian_male.mhmat'

def assets_folder():
    return os.path.join(bpy.utils.user_resource('EXTENSIONS'), '.user', 'blender_org', 'mpfb', 'data')

def build_trainer():
    """A muscular man with skin, hair and trainers on, and a skeleton, standing in his rest pose."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.preferences.addon_enable(module='bl_ext.blender_org.mpfb')
    from bl_ext.blender_org.mpfb.services.humanservice import HumanService
    from bl_ext.blender_org.mpfb.services.targetservice import TargetService
    shape = TargetService.get_default_macro_info_dict()
    shape.update(gender=1.0, age=0.5, muscle=1.0, weight=0.6, proportions=1.0, height=0.6)
    shape['race'] = {'asian': 0.0, 'caucasian': 1.0, 'african': 0.0}
    body = HumanService.create_human(macro_detail_dict=shape, scale=0.1)
    for target, weight in PHYSIQUE.items():
        TargetService.load_target(body, TargetService.target_full_path(target), weight=weight, name=target)
    TargetService.bake_targets(body)
    rig = HumanService.add_builtin_rig(body, 'default')
    folder = assets_folder()
    HumanService.set_character_skin(os.path.join(folder, SKIN), body, skin_type='MAKESKIN', material_instances=False)
    for kind, file in OUTFIT:
        HumanService.add_mhclo_asset(os.path.join(folder, file), body, asset_type=kind, subdiv_levels=1)
    for polygon in body.data.polygons:
        polygon.use_smooth = True
    smooth = body.modifiers.new('Smooth', 'SUBSURF')
    smooth.levels = smooth.render_levels = 1
    return (body, rig)

def joint(rig, bone):
    """Where a bone starts, in world space, in the rest pose."""
    return rig.matrix_world @ rig.data.bones[bone].head_local
MUSCLES = {'biceps': [{'from': 'upperarm01', 'to': 'lowerarm01', 'at': 0.56, 'long': 0.4, 'wide': 0.07, 'push': (0, -0.055, 0.02), 'bones': ('upperarm01', 'upperarm02')}], 'forearms': [{'from': 'lowerarm01', 'to': 'wrist', 'at': 0.3, 'long': 0.42, 'wide': 0.085, 'push': (0, 0, 0), 'bones': ('lowerarm01', 'lowerarm02')}]}

def skin_weights(body, bones):
    """How strongly each vertex follows any of the given bones, from 0 to 1."""
    wanted = {group.index for group in body.vertex_groups if group.name in bones}
    return [sum((link.weight for link in vertex.groups if link.group in wanted)) for vertex in body.data.vertices]

def paint(body, rig, attribute, muscles):
    """Stores how much each vertex belongs to the named muscles, as a colour attribute the material reads."""
    values = [0.0] * len(body.data.vertices)
    for muscle in muscles:
        for part in MUSCLES[muscle]:
            for side in ('.L', '.R'):
                start = joint(rig, part['from'] + side)
                end = joint(rig, part['to'] + side)
                axis = (end - start).normalized()
                length = (end - start).length
                centre = start.lerp(end, part['at']) + Vector(part['push'])
                follows = skin_weights(body, [name + side for name in part['bones']])
                for vertex in body.data.vertices:
                    offset = body.matrix_world @ vertex.co - centre
                    along = offset.dot(axis)
                    across = (offset - along * axis).length
                    distance = math.hypot(along / (part['long'] * length), across / part['wide'])
                    inside = max(0.0, min(1.0, (1.0 - distance) / 0.55))
                    strength = inside * inside * (3 - 2 * inside) * min(1.0, follows[vertex.index] * 1.5)
                    values[vertex.index] = max(values[vertex.index], strength)
    layer = body.data.color_attributes.new(attribute, 'FLOAT_COLOR', 'POINT')
    for index, value in enumerate(values):
        layer.data[index].color = (value, value, value, 1.0)

def fabric(name, colour):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes['Principled BSDF']
    shader.inputs['Base Color'].default_value = (*colour, 1.0)
    shader.inputs['Roughness'].default_value = 0.85
    shader.inputs['Sheen Weight'].default_value = 0.1
    return material

def add_shorts(body, rig):
    """Makes a pair of fitted shorts from the skin of the hips and upper thighs, pushed out a little."""
    hip = joint(rig, 'upperleg01.L').z
    knee = joint(rig, 'lowerleg01.L').z
    waist, hem = (hip + 0.1, hip + (knee - hip) * 0.55)
    legs = skin_weights(body, [f'{bone}{side}' for bone in ('upperleg01', 'upperleg02', 'pelvis') for side in ('.L', '.R')])
    trunk = skin_weights(body, ['root', 'spine05', 'spine04'])
    real = skin_weights(body, ['body'])

    def covered(vertex):
        height = (body.matrix_world @ vertex.co).z
        index = vertex.index
        return real[index] > 0 and hem < height < waist and (legs[index] + trunk[index] > 0.5)
    keep = {vertex.index for vertex in body.data.vertices if covered(vertex)}
    shorts = body.copy()
    shorts.data = body.data.copy()
    shorts.name = 'Shorts'
    bpy.context.scene.collection.objects.link(shorts)
    import bmesh
    mesh = bmesh.new()
    mesh.from_mesh(shorts.data)
    bmesh.ops.delete(mesh, geom=[face for face in mesh.faces if not all((vertex.index in keep for vertex in face.verts))], context='FACES')
    mesh.to_mesh(shorts.data)
    mesh.free()
    for modifier in list(shorts.modifiers):
        if modifier.type == 'MASK':
            shorts.modifiers.remove(modifier)
    puff = shorts.modifiers.new('Puff', 'DISPLACE')
    puff.strength = 0.012
    puff.mid_level = 0.0
    bpy.context.view_layer.objects.active = shorts
    bpy.ops.object.modifier_move_to_index(modifier='Puff', index=0)
    shorts.data.materials.clear()
    shorts.data.materials.append(fabric('Shorts', SHORTS))
    return shorts

def add_glow(material):
    """Adds the muscle highlight to the skin: a tint and a glow, by an amount that can be animated."""
    nodes, links = (material.node_tree.nodes, material.node_tree.links)
    shader = next((node for node in nodes if node.type == 'BSDF_PRINCIPLED'))
    shader.inputs['Subsurface Weight'].default_value = 0.06
    shader.inputs['Roughness'].default_value = 0.55

    def attribute(name):
        node = nodes.new('ShaderNodeAttribute')
        node.attribute_name = name
        return node.outputs['Fac']
    primary, secondary = (attribute('primary'), attribute('secondary'))
    colour = shader.inputs['Base Color']
    skin = colour.links[0].from_socket
    tint = nodes.new('ShaderNodeMix')
    tint.data_type = 'RGBA'
    links.new(skin, tint.inputs['A'])
    tint.inputs['B'].default_value = (*VOLT, 1.0)
    share = nodes.new('ShaderNodeMath')
    share.operation = 'MULTIPLY_ADD'
    links.new(secondary, share.inputs[0])
    share.inputs[1].default_value = 0.12
    links.new(primary, share.inputs[2])
    cover = nodes.new('ShaderNodeMath')
    cover.operation = 'MULTIPLY'
    links.new(share.outputs[0], cover.inputs[0])
    cover.inputs[1].default_value = 0.85
    cover.use_clamp = True
    links.new(cover.outputs[0], tint.inputs['Factor'])
    links.new(tint.outputs['Result'], colour)
    glow = nodes.new('ShaderNodeValue')
    glow.name = glow.label = 'Glow'
    glow.outputs[0].default_value = 1.0
    strength = nodes.new('ShaderNodeMath')
    strength.operation = 'MULTIPLY'
    links.new(share.outputs[0], strength.inputs[0])
    links.new(glow.outputs[0], strength.inputs[1])
    shader.inputs['Emission Color'].default_value = (*VOLT, 1.0)
    links.new(strength.outputs[0], shader.inputs['Emission Strength'])
    material.name = 'Skin'

def refresh():
    bpy.context.view_layer.update()

def world_rotation(rig, bone):
    return (rig.matrix_world @ bone.matrix).to_quaternion()

def Y():
    return Vector((0, 1, 0))

def orient(rig, name, direction, local_side=None, world_side=None):
    """
    Turns a bone to point along a world direction. Given a second pair of
    vectors, it also rolls the bone about its length so that `local_side`
    (in the bone's own axes) faces as close to `world_side` as it can.
    """
    bone = rig.pose.bones[name]
    bone.rotation_mode = 'QUATERNION'
    bone.rotation_quaternion = Quaternion()
    refresh()
    direction = Vector(direction).normalized()
    frame = world_rotation(rig, bone)
    posed = (frame @ Y()).rotation_difference(direction) @ frame
    if local_side is not None:
        flat = lambda vector: (vector - vector.dot(direction) * direction).normalized()
        current, wanted = (flat(posed @ Vector(local_side)), flat(Vector(world_side)))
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
    index, little = (joint(rig, f'finger2-1{side}'), joint(rig, f'finger5-1{side}'))
    normal = (little - index).cross((index + little) / 2 - joint(rig, f'wrist{side}')).normalized()
    if normal.z > 0:
        normal.negate()
    wrist = rig.data.bones[f'wrist{side}']
    return (rig.matrix_world.to_quaternion() @ wrist.matrix_local.to_quaternion()).inverted() @ normal

def pose_arm(rig, side, upper, fore, palm_local, palm_faces):
    """Points the upper arm and forearm, and turns the hand so its palm faces `palm_faces`."""
    orient(rig, f'upperarm01{side}', upper)
    orient(rig, f'lowerarm01{side}', fore)
    twister = rig.pose.bones[f'lowerarm02{side}']
    twister.rotation_mode = 'QUATERNION'
    twister.rotation_quaternion = Quaternion()
    orient(rig, f'wrist{side}', fore, palm_local, palm_faces)
    twister.rotation_quaternion = Quaternion(Y(), twist_of(rig.pose.bones[f'wrist{side}']) * 0.7)
    orient(rig, f'wrist{side}', fore, palm_local, palm_faces)

def turn(rig, name, axis, angle):
    """Rotates a bone about a world axis, on top of however it is already posed."""
    bone = rig.pose.bones[name]
    bone.rotation_mode = 'QUATERNION'
    refresh()
    frame = world_rotation(rig, bone)
    local = frame.inverted() @ Quaternion(Vector(axis).normalized(), angle) @ frame
    bone.rotation_quaternion = bone.rotation_quaternion @ local
    refresh()

def hand_axes(rig, side, palm_local):
    """Three world directions for a posed hand: across the knuckles, along the hand, and out of the palm."""
    bones = rig.pose.bones
    place = lambda name: rig.matrix_world @ bones[name].head
    index, little, wrist = (place(f'finger2-1{side}'), place(f'finger5-1{side}'), place(f'wrist{side}'))
    palm = world_rotation(rig, bones[f'wrist{side}']) @ Vector(palm_local)
    return ((little - index).normalized(), ((index + little) / 2 - wrist).normalized(), palm)

def grip(rig, side, palm_local, curl=1.0):
    """Closes the fingers of one hand around a handle."""
    refresh()
    across, along, palm = hand_axes(rig, side, palm_local)
    direction = 1 if across.cross(along).dot(palm) > 0 else -1
    for finger in (2, 3, 4, 5):
        for segment in (1, 2, 3):
            turn(rig, f'finger{finger}-{segment}{side}', across, direction * curl)

def keyframe(rig, frame):
    for bone in rig.pose.bones:
        bone.keyframe_insert('rotation_quaternion', frame=frame)
        bone.keyframe_insert('location', frame=frame)

def ease(value):
    """Smooth start and stop for a value running from 0 to 1."""
    return value * value * (3 - 2 * value)

def metal(name, colour, roughness):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes['Principled BSDF']
    shader.inputs['Base Color'].default_value = (*colour, 1.0)
    shader.inputs['Metallic'].default_value = 1.0
    shader.inputs['Roughness'].default_value = roughness
    return material

def dumbbell():
    """A dumbbell lying along its local X axis, centred on the handle."""
    parts = []

    def cylinder(radius, depth, x, sides=24):
        bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=depth, vertices=sides, location=(x, 0, 0), rotation=(0, math.pi / 2, 0))
        parts.append(bpy.context.object)
    cylinder(0.014, 0.16, 0)
    for direction in (-1, 1):
        cylinder(0.052, 0.05, direction * 0.092, sides=6)
        cylinder(0.046, 0.012, direction * 0.062)
    bpy.ops.object.select_all(action='DESELECT')
    for part in parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    weight = bpy.context.object
    weight.name = 'Dumbbell'
    weight.data.materials.append(metal('Steel', STEEL, 0.5))
    bevel = weight.modifiers.new('Bevel', 'BEVEL')
    bevel.width = 0.004
    bevel.segments = 2
    return weight

def hold(rig, item, side, palm_local):
    """Puts an item in a hand, lying across the palm, and makes it follow that hand."""
    refresh()
    bones = rig.pose.bones
    across, along, palm = hand_axes(rig, side, palm_local)
    knuckles = rig.matrix_world @ ((bones[f'finger2-1{side}'].head + bones[f'finger5-1{side}'].head) / 2)
    item.rotation_mode = 'QUATERNION'
    item.rotation_quaternion = Vector((1, 0, 0)).rotation_difference(across)
    item.location = knuckles + along * 0.005 + palm * 0.032
    refresh()
    placed = item.matrix_world.copy()
    item.parent = rig
    item.parent_type = 'BONE'
    item.parent_bone = f'wrist{side}'
    refresh()
    item.matrix_world = placed

def stage(target, distance, height, angle):
    """Background, lights and a camera looking at `target` from `angle` degrees round to the side."""
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.render.resolution_x, scene.render.resolution_y = (WIDTH, HEIGHT)
    scene.render.fps = FPS
    scene.view_settings.view_transform = 'Standard'
    scene.render.image_settings.file_format = 'PNG'
    world = bpy.data.worlds.new('World')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs[0].default_value = (*INK, 1.0)
    scene.world = world

    def aim(thing, position):
        thing.location = position
        thing.rotation_euler = (Vector(target) - Vector(position)).to_track_quat('-Z', 'Y').to_euler()

    def light(name, position, power, colour, size):
        data = bpy.data.lights.new(name, 'AREA')
        data.energy, data.color, data.size = (power, colour, size)
        lamp = bpy.data.objects.new(name, data)
        scene.collection.objects.link(lamp)
        aim(lamp, position)
    light('Key', (1.8, -3.0, 2.6), 160, (1.0, 0.96, 0.9), 2.5)
    light('Fill', (-2.4, -2.2, 1.0), 45, (0.8, 0.86, 1.0), 3.0)
    light('Rim left', (-2.0, 2.2, 2.4), 360, (0.84, 1.0, 0.45), 1.5)
    light('Rim right', (2.4, 2.0, 1.8), 300, (0.75, 0.84, 1.0), 1.5)
    camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
    camera.data.lens = 70
    scene.collection.objects.link(camera)
    scene.camera = camera
    turn_angle = math.radians(angle)
    aim(camera, (math.sin(turn_angle) * distance, -math.cos(turn_angle) * distance, height))

def glow_node():
    return bpy.data.materials['Skin'].node_tree.nodes['Glow'].outputs[0]

def dumbbell_curl(body, rig):
    """Standing dumbbell curl: both arms together, palms turning up as they rise."""
    paint(body, rig, 'primary', ['biceps'])
    paint(body, rig, 'secondary', ['forearms'])
    frames = 72
    palms = {side: rest_palm(rig, side) for side in ('.L', '.R')}
    weights = {side: dumbbell() for side in ('.L', '.R')}
    for frame in range(frames + 1):
        beat = frame / frames
        lift = ease(min(1.0, beat / 0.4)) if beat < 0.5 else 1.0 - ease(min(1.0, (beat - 0.5) / 0.5))
        bend = math.radians(8 + 122 * lift)
        for side, out in (('.L', 1), ('.R', -1)):
            pose_arm(rig, side, upper=(out * 0.1, 0.03, -1), fore=(out * 0.07, -math.sin(bend), -math.cos(bend)), palm_local=palms[side], palm_faces=(-out * (1-lift), -math.cos(bend)*lift, math.sin(bend)*lift))
            if frame == 0:
                grip(rig, side, palms[side])
                hold(rig, weights[side], side, palms[side])
        keyframe(rig, frame + 1)
        glow_node().default_value = 0.9 + 2.2 * lift
        glow_node().keyframe_insert('default_value', frame=frame + 1)
    stage(target=(0, 0, 0.94), distance=4.35, height=1.15, angle=32)
    return frames

def rest(body, rig):
    """No movement: the trainer as generated, for checking the model itself."""
    paint(body, rig, 'primary', [])
    paint(body, rig, 'secondary', [])
    glow_node().default_value = 0.0
    stage(target=(0, 0, 0.9), distance=4.6, height=1.1, angle=25)
    return 1
EXERCISES = {'dumbbell-curl': dumbbell_curl, 'rest': rest}

def main():
    arguments = sys.argv[sys.argv.index('--') + 1:]
    name, output = (arguments[0], arguments[1])
    still = '--still' in arguments
    body, rig = build_trainer()
    add_shorts(body, rig)
    add_glow(body.data.materials[0])
    frames = EXERCISES[name](body, rig)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = (1, frames)
    if still:
        for label, frame in (('bottom', 1), ('mid', round(frames * 0.2)), ('top', round(frames * 0.45))):
            scene.frame_set(frame)
            scene.render.filepath = f'{output}/{name}-{label}.png'
            bpy.ops.render.render(write_still=True)
    else:
        scene.render.filepath = f'{output}/frame-'
        bpy.ops.render.render(animation=True)
    bpy.ops.wm.save_as_mainfile(filepath=f'{output}/{name}.blend')
