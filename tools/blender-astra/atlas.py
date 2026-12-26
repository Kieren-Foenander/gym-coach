import bpy,sys,os,json,math,bmesh,numpy as np
from mathutils import Vector
OUT=os.path.abspath('renders/astra'); ASSET='tools/blender-astra/assets/Z-Anatomy/Startup.blend'
bpy.ops.wm.read_factory_settings(use_empty=True)
metadata=json.load(open('tools/blender-astra/assets/atlas-metadata.json'))
muscletypes={'Abductor','Adductor','Biarticular','Depressor','Extension','Extension hand/foot','Extensor extremities','External rotation','Flexion','Flexion fingers','Flexion hand/foot','Internal rotator','Levator','Masticator','Orbicularis/Constrictor','Superficial','Trapezius'}
selected=[]
superficial=[]
for o in metadata:
 mats=o['materials']; name=o['name']; low=name.lower()
 if any(k in low for k in ['cochlea','vestibule','labyrinth','semicircular','utricle','saccule','kidney']):continue
 surface=any(m.startswith('Skin') for m in mats) and any(k in low for k in ['hand','digits','foot','palm','helix','tragus','auricle','auricular'])
 if surface:superficial.append(name)
 muscle=any(m in muscletypes for m in mats)
 bone=any(m.startswith('Bone') for m in mats)
 other=any(m in ['Tendon','Cartilage','Eye','Iris','Cornea'] for m in mats)
 fascia=any(k in low for k in ['linea alba','thoracolumbar fascia','iliotibial','epicranial aponeuro'])
 if muscle or bone or other or fascia or surface:
  if any(k in low for k in ['sinus','fascia','bursa']) and not fascia:continue
  if any(m.startswith(('Origin','End')) for m in mats):continue
  selected.append(name)
# Teeth and external cartilages complete the face.
with bpy.data.libraries.load(ASSET) as (src,dst):
 selected+= [n for n in src.objects if ('tooth' in n.lower() or 'teeth' in n.lower() or 'auricul' in n.lower()) and n.endswith(('.l','.r')) and not n in selected]
 dst.objects=selected
for o in dst.objects:
 if o and o.type=='MESH':bpy.context.scene.collection.objects.link(o);o.hide_render=False;o.hide_viewport=False;o.hide_set(False)
bpy.context.view_layer.update()
objects=[o for o in bpy.context.scene.objects if o.type=='MESH']
# Clear annotations, visibility drivers and non-geometric constraints from the atlas.
for o in objects:
 o.animation_data_clear()
 for c in list(o.constraints):o.constraints.remove(c)
 for mod in list(o.modifiers):
  if mod.type not in ['SUBSURF','MIRROR','SOLIDIFY']:o.modifiers.remove(mod)
 for p in o.data.polygons:p.use_smooth=True
# Remove the anterior oblique aponeurosis where the reference exposes rectus abdominis.
for o in objects:
 if any(k in o.name.lower() for k in ['abdominal oblique','transversus abdominis']):
  bm=bmesh.new();bm.from_mesh(o.data)
  cut=[]
  for f in bm.faces:
   c=o.matrix_world@f.calc_center_median()
   if abs(c.x)<.077 and c.y<-.025:cut.append(f)
  bmesh.ops.delete(bm,geom=cut,context='FACES');bm.to_mesh(o.data);bm.free()
# Record real world-space landmarks and material UV information for rigging.
info=[]
for o in objects:
 vs=[o.matrix_world@Vector(v) for v in o.bound_box]
 info.append({'name':o.name,'loc':list(o.location),'bounds':[[min(v[i] for v in vs),max(v[i] for v in vs)] for i in range(3)],'uv':list(o.data.uv_layers.keys()),'materials':[m.name if m else '' for m in o.data.materials]})
open(OUT+'/selected-atlas.json','w').write(json.dumps(info,indent=2))
# The atlas includes tendon faces as separate material slots. Preserve those boundaries.
def material(name,color,rough=.6):
 m=bpy.data.materials.new(name);m.use_nodes=True;p=m.node_tree.nodes.get('Principled BSDF');p.inputs['Base Color'].default_value=(*color,1);p.inputs['Roughness'].default_value=rough;return m
cover=material('Superficial fascia of hands feet ears',(.32,.16,.13))
red=material('Muscle • warm crimson',(.32,.065,.065));ivory=material('Tendons • warm ivory',(.48,.35,.30));bone=material('Bone • ivory',(.48,.39,.32));eye=material('Eye',(.60,.54,.45));iris=material('Iris',(.055,.035,.025))
# Fine fibrillar structure uses each object's UV atlas, retained from the anatomical source.
n=red.node_tree.nodes;l=red.node_tree.links;p=n.get('Principled BSDF');p.inputs['Subsurface Weight'].default_value=.045
tex=n.new('ShaderNodeTexCoord');mapping=n.new('ShaderNodeVectorMath');mapping.operation='MULTIPLY';l.new(tex.outputs['UV'],mapping.inputs[0]);mapping.inputs[1].default_value=(2600,70,1)
noise=n.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=1;noise.inputs['Detail'].default_value=2;l.new(mapping.outputs[0],noise.inputs['Vector'])
ramp=n.new('ShaderNodeValToRGB');ramp.color_ramp.elements[0].position=.22;ramp.color_ramp.elements[0].color=(.055,.005,.008,1);ramp.color_ramp.elements[1].position=.78;ramp.color_ramp.elements[1].color=(.24,.035,.037,1);l.new(noise.outputs['Fac'],ramp.inputs[0]);l.new(ramp.outputs[0],p.inputs['Base Color'])
bump=n.new('ShaderNodeBump');bump.inputs['Strength'].default_value=.27;bump.inputs['Distance'].default_value=.00065;l.new(noise.outputs['Fac'],bump.inputs['Height']);l.new(bump.outputs[0],p.inputs['Normal'])
for o in objects:
 for i,m in enumerate(o.data.materials):
  name=m.name if m else ''
  if o.name in superficial:o.data.materials[i]=cover
  elif name in muscletypes:o.data.materials[i]=red
  elif name in ['Tendon','Fascia','Ligament','Cartilage','Articular capsule']:o.data.materials[i]=ivory
  elif name.startswith(('Bone','Suture','Teeth')):o.data.materials[i]=bone
  elif name in ['Eye','Cornea']:o.data.materials[i]=eye
  elif name=='Iris':o.data.materials[i]=iris
for o in objects:
 if red not in list(o.data.materials):continue
 uv=o.data.uv_layers.new(name='Anatomical fibre direction')
 xyz=np.array([tuple(o.matrix_world@v.co) for v in o.data.vertices]); center0=xyz.mean(axis=0)
 _,_,basis=np.linalg.svd(xyz-center0,full_matrices=False)
 axis=basis[0];cross=basis[1]
 values=[]
 for v in xyz:
  x,y,z=v;ax=abs(x);name=o.name.lower()
  if 'pectoralis' in name:u=math.atan2(z-1.365,ax-.205)*.10;along=ax
  elif 'trapezius' in name:u=z*.68-ax*.74;along=z
  elif 'latissimus' in name:u=z*.6+ax*.8;along=z
  elif 'oblique' in name:u=z*.72+ax*.69;along=z
  elif 'gluteus' in name:u=z*.65+ax*.76;along=z
  else:u=float((v-center0)@cross);along=float((v-center0)@axis)
  values.append((u,along))
 for loop in o.data.loops:uv.data[loop.index].uv=values[loop.vertex_index]
scene=bpy.context.scene;scene.render.engine='BLENDER_EEVEE';scene.render.resolution_x=720;scene.render.resolution_y=900;scene.render.resolution_percentage=100
scene.render.image_settings.file_format='PNG';scene.view_settings.view_transform='AgX'
world=bpy.data.worlds.new('Studio');world.use_nodes=True;world.node_tree.nodes['Background'].inputs[0].default_value=(.5,.5,.5,1);world.node_tree.nodes['Background'].inputs[1].default_value=.18;scene.world=world
# Bounds from physical structures only.
lo=Vector((999,999,999));hi=-lo
for o in objects:
 for v in o.bound_box:
  q=o.matrix_world@Vector(v)
  for i in range(3):lo[i]=min(lo[i],q[i]);hi[i]=max(hi[i],q[i])
print('BOUNDS',lo,hi,flush=True)
center=(lo+hi)/2;height=hi.z-lo.z
camera=bpy.data.objects.new('Camera',bpy.data.cameras.new('Camera'));scene.collection.objects.link(camera);scene.camera=camera;camera.data.type='ORTHO';camera.data.ortho_scale=height*1.12
# Source has frontal face toward -Y.
def aim(o,pos,target=center):o.location=pos;o.rotation_euler=(target-o.location).to_track_quat('-Z','Y').to_euler()
for name,pos,power,size in [('Key',(2,-3,3),180,2),('Fill',(-2,-2,2),65,2),('Back',(1,3,3),180,2)]:
 d=bpy.data.lights.new(name,'AREA');d.energy=power;d.shape='DISK';d.size=size;o=bpy.data.objects.new(name,d);scene.collection.objects.link(o);aim(o,Vector(pos))
scene.render.film_transparent=False
# White background independent of the neutral ambient lighting.
nw=world.node_tree.nodes;lw=world.node_tree.links
bg=nw.new('ShaderNodeBackground');bg.inputs[0].default_value=(1,1,1,1);bg.inputs[1].default_value=1
lp=nw.new('ShaderNodeLightPath');mx=nw.new('ShaderNodeMixShader');lw.new(lp.outputs['Is Camera Ray'],mx.inputs[0]);lw.new(nw['Background'].outputs[0],mx.inputs[1]);lw.new(bg.outputs[0],mx.inputs[2]);lw.new(mx.outputs[0],nw['World Output'].inputs[0])
for label,sign in [('muscles-front',-1),('muscles-back',1)]:
 aim(camera,center+Vector((0,sign*4,0)));scene.render.filepath=OUT+'/'+label+'.png';bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=OUT+'/anatomy-atlas.blend')
