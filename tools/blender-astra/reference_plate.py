"""Render the actual Blender geometry in a front/back reference layout."""
import bpy,math,os
from mathutils import Vector,Matrix
OUT=os.path.abspath('renders/astra')
bpy.ops.wm.open_mainfile(filepath=OUT+'/anatomy-neutral.blend');scene=bpy.context.scene
# Duplicate baked neutral objects so each view is the actual model, not a generated mockup.
meshes=[o for o in scene.objects if o.type=='MESH' and not o.hide_render and not any(c.hide_render for c in o.users_collection)]
for o in meshes:
 bpy.context.view_layer.objects.active=o
 for m in list(o.modifiers):
  try:bpy.ops.object.modifier_apply(modifier=m.name)
  except RuntimeError:pass
 world=o.matrix_world.copy();dup=o.copy();dup.data=o.data;scene.collection.objects.link(dup)
 o.matrix_world=Matrix.Translation((-.43,0,0))@world
 dup.matrix_world=Matrix.Translation((.43,0,0))@Matrix.Rotation(math.pi,4,'Z')@world
scene.render.resolution_x=1400;scene.render.resolution_y=1000
cam=scene.camera;cam.data.sensor_fit='VERTICAL';cam.data.ortho_scale=1.95;cam.location=(0,-5,.86);cam.rotation_euler=(Vector((0,0,.86))-cam.location).to_track_quat('-Z','Y').to_euler()
def ink(name,col):
 m=bpy.data.materials.new(name);m.use_nodes=True;n=m.node_tree.nodes;n.clear();out=n.new('ShaderNodeOutputMaterial');e=n.new('ShaderNodeEmission');e.inputs[0].default_value=(*col,1);m.node_tree.links.new(e.outputs[0],out.inputs[0]);return m
blue=ink('Label blue',(.02,.07,.28));black=ink('Leader ink',(.005,.008,.012))
def label(text,z,target,left=True):
 x=-1.16 if left else .96
 c=bpy.data.curves.new(text,'FONT');c.body=text;c.size=.044;c.align_x='LEFT';o=bpy.data.objects.new(text,c);scene.collection.objects.link(o);o.location=(x,-.25,z);o.rotation_euler=(math.pi/2,0,0);c.materials.append(blue)
 cu=bpy.data.curves.new(text+' leader','CURVE');cu.dimensions='3D';cu.bevel_depth=.0015;sp=cu.splines.new('POLY');sp.points.add(1)
 start=(x+.18,-.24,z-.007) if left else (x-.02,-.24,z+.01)
 sp.points[0].co=(*start,1);sp.points[1].co=(target[0],-.24,target[1],1);line=bpy.data.objects.new(text+' leader',cu);scene.collection.objects.link(line);cu.materials.append(black)
for text,z,target in [('Neck',1.68,(-.47,1.49)),('Traps',1.54,(-.55,1.42)),('Shoulders',1.40,(-.64,1.34)),('Chest',1.27,(-.53,1.29)),('Biceps',1.14,(-.66,1.22)),('Forearms',1.00,(-.69,1.00)),('Abs',.84,(-.47,1.10)),('Quadriceps',.67,(-.53,.61)),('Calves',.49,(-.54,.32))]:label(text,z,target)
for text,z,target in [('Traps',1.68,(.46,1.45)),('Shoulders',1.53,(.63,1.35)),('Upper back',1.38,(.52,1.28)),('Triceps',1.23,(.66,1.20)),('Forearms',1.08,(.69,1.00)),('Lower back',.93,(.46,1.06)),('Glutes',.78,(.51,.88)),('Hamstrings',.63,(.53,.63)),('Calves',.48,(.54,.36))]:label(text,z,target,False)
scene.render.filepath=OUT+'/reference-match.png';bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=OUT+'/reference-plate.blend')
