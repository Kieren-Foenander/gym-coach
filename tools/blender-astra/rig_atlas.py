import bpy,math,sys,os,json
from mathutils import Vector,Matrix,Quaternion
sys.path.insert(0,os.path.dirname(__file__))
import human_api as h
OUT=os.path.abspath('renders/astra')
bpy.ops.wm.open_mainfile(filepath=OUT+'/anatomy-atlas.blend')
scene=bpy.context.scene;cam=scene.camera
objects=[o for o in scene.objects if o.type=='MESH' and not o.hide_render]
worlds={o.name:o.matrix_world.copy() for o in objects}
# Bake existing transforms and atlas smoothing before adding a deformation rig.
for o in objects:
 o.data=o.data.copy()
 bpy.context.view_layer.objects.active=o
 for m in list(o.modifiers):
  try:bpy.ops.object.modifier_apply(modifier=m.name)
  except RuntimeError:o.modifiers.remove(m)
 world=worlds[o.name];o.data.transform(world);o.parent=None;o.matrix_world=Matrix.Identity(4)
for o in objects:
 if any(k in o.name.lower() for k in ['vitreous','zonular','cornea','papillary','malleus','incus','stapes']):o.hide_render=True
for side,sign in [('.l',1),('.r',-1)]:
 bpy.ops.mesh.primitive_uv_sphere_add(segments=24,ring_count=12,location=(sign*.0308,-.0783,1.591))
 eye=bpy.context.object;eye.name='Iris cap'+side;eye.scale=(.0053,.0014,.0053);eye.data.materials.append(bpy.data.materials['Iris.001'] if 'Iris.001' in bpy.data.materials else bpy.data.materials['Iris'])
 for p in eye.data.polygons:p.use_smooth=True
# Warm the tendon transitions of the abdomen; retain the pale tendons of limbs/back.
def plain(name,col):
 m=bpy.data.materials.new(name);m.use_nodes=True;p=m.node_tree.nodes['Principled BSDF'];p.inputs['Base Color'].default_value=(*col,1);p.inputs['Roughness'].default_value=.62;return m
soft=plain('Abdominal tendinous intersections',(.25,.075,.066))
for o in objects:
 if 'rectus abdominis' in o.name.lower():
  for i,m in enumerate(o.data.materials):
   if 'Tendons' in m.name:o.data.materials[i]=soft
 if o.name.lower().startswith('linea alba'):
  for v in o.data.vertices:v.co.x*=.50
# Save the neutral shape independently of the exercise.
rigdata=bpy.data.armatures.new('Trainer skeleton');rig=bpy.data.objects.new('Trainer skeleton',rigdata);scene.collection.objects.link(rig);bpy.context.view_layer.objects.active=rig;rig.select_set(True);bpy.ops.object.mode_set(mode='EDIT')
def bone(name,a,b,parent=None):
 e=rigdata.edit_bones.new(name);e.head=a;e.tail=b
 if parent:e.parent=rigdata.edit_bones[parent]
 return e
bone('torso',(0,0,.85),(0,0,1.4))
land={};fingersegs={}
for side,sign in [('.l',1),('.r',-1)]:
 S=Vector((sign*.183,.025,1.385));E=Vector((sign*.227,.025,1.095));W=Vector((sign*.263,-.014,.856));P=Vector((sign*.271,-.035,.775))
 land[side]=(S,E,W,P)
 bone('upper'+side,S,E,'torso');bone('fore'+side,E,W,'upper'+side);bone('hand'+side,W,P,'fore'+side)
 for digit in ['first','second','third','fourth','fifth']:
  segments=[]
  for seg in ['Proximal','Middle','Distal']:
   obj=bpy.data.objects.get(f'{seg} phalanx of {digit} finger of hand{side}')
   if not obj:continue
   vs=[v.co for v in obj.data.vertices];zmax=max(v.z for v in vs);zmin=min(v.z for v in vs)
   top=[v for v in vs if v.z>zmax-(zmax-zmin)*.18];bottom=[v for v in vs if v.z<zmin+(zmax-zmin)*.18]
   a=sum(top,Vector())/len(top);b=sum(bottom,Vector())/len(bottom)
   name=f'{digit}.{seg}{side}';bone(name,a,b,segments[-1][0] if segments else 'hand'+side);segments.append((name,a,b))
  fingersegs[(side,digit)]=segments
bpy.ops.object.mode_set(mode='OBJECT');bpy.context.view_layer.update()
# Anatomical mesh names separate arm muscles from the torso, preventing chest/lat distortion.
armterms=['hand','digits','palm','capitate','hamate','lunate','pisiform','scaphoid','trapezium','trapezoid','triquetrum','biceps brachii','triceps brachii','deltoid','brachialis','brachioradialis','coracobrachialis','humerus','radius','ulna','carp','phalanx','pollic','digitor','digiti','interosse','lumbrical','retinacul','palmar','pronator','supinator','anconeus','flexor','extensor']
for o in objects:
 vs=o.data.vertices
 if not vs:continue
 center=sum((v.co for v in vs),Vector())/len(vs);name=o.name.lower();side='.l' if center.x>0 else '.r';S,E,W,P=land[side]
 isarm=abs(center.x)>.17 and center.z>.68 and center.z<1.48 and any(t in name for t in armterms)
 groups={n:o.vertex_groups.new(name=n) for n in ['torso','upper'+side,'fore'+side,'hand'+side]}
 if not isarm:groups['torso'].add(list(range(len(vs))),1,'REPLACE');continue
 # Specific phalanges follow their own joint exactly; tendons use proximity to phalange segments.
 exact=None
 for digit in ['first','second','third','fourth','fifth']:
  for bn,a,b in fingersegs[(side,digit)]:
   if name==f'{bn.split(".")[1].lower()} phalanx of {digit} finger of hand{side}':exact=bn
 if exact:
  g=o.vertex_groups.new(name=exact);g.add(list(range(len(vs))),1,'REPLACE')
 else:
  for v in vs:
   z=v.co.z
   if z<W.z-.04:
    # Tendons and intrinsic hand muscles follow nearby phalanges below the knuckles.
    candidates=[]
    for (ss,digit),segs in fingersegs.items():
     if ss!=side:continue
     for bn,a,b in segs:
      ab=b-a;t=max(0,min(1,(v.co-a).dot(ab)/ab.length_squared));dist=(v.co-(a+ab*t)).length;candidates.append((dist,bn,a.z))
    dist,bn,headz=min(candidates)
    if z<headz+.006 and dist<.022:
     g=o.vertex_groups.get(bn) or o.vertex_groups.new(name=bn);g.add([v.index],1,'REPLACE');continue
   if z<E.z-.045:
    hand=max(0,min(1,(W.z+.025-z)/.05));weights={'fore'+side:1-hand,'hand'+side:hand}
   else:
    fore=max(0,min(1,(E.z+.045-z)/.09));weights={'upper'+side:1-fore,'fore'+side:fore}
   for bn,w in weights.items():
    if w>0:groups[bn].add([v.index],w,'REPLACE')
 mod=o.modifiers.new('Anatomical skeleton','ARMATURE');mod.object=rig;mod.use_deform_preserve_volume=True
from skin_layer import add_skin
skin_collection=add_skin(rig,objects)
# Non-arm surfaces are stationary; rig modifier is only necessary on arms.
primary=bpy.data.materials['Muscle • warm crimson'].copy();primary.name='Biceps • primary';secondary=primary.copy();secondary.name='Forearm • secondary'
for mat,amount in [(primary,.78),(secondary,.16)]:
 p=mat.node_tree.nodes['Principled BSDF'];nodes=mat.node_tree.nodes;links=mat.node_tree.links;old=p.inputs['Base Color'].links[0].from_socket
 tint=nodes.new('ShaderNodeMixRGB');tint.name='Exercise highlight';tint.inputs[0].default_value=0;links.new(old,tint.inputs[1]);tint.inputs[2].default_value=(.60,.85,.035,1);links.new(tint.outputs[0],p.inputs['Base Color'])
 mat['exercise_strength']=amount
for o in objects:
 mat=primary if 'biceps brachii' in o.name.lower() else secondary if any(k in o.name.lower() for k in ['brachioradialis','flexor carpi','pronator teres']) else None
 if mat:
  for i,m in enumerate(o.data.materials):
   if m.name=='Muscle • warm crimson':o.data.materials[i]=mat
# Neutral inspection views on a white field.
scene.world.node_tree.nodes.get('Background.001').inputs[1].default_value=8
cam.data.ortho_scale=1.88
for label,y in [('muscles-front',-4),('muscles-back',4)]:
 cam.location=(0,y,.86);cam.rotation_euler=(Vector((0,0,.86))-cam.location).to_track_quat('-Z','Y').to_euler();scene.render.filepath=OUT+'/'+label+'.png';bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=OUT+'/anatomy-neutral.blend')
# Pose rigid anatomical finger bones into a cylindrical grip.
for (side,digit),segs in fingersegs.items():
 for i,(bn,a,b) in enumerate(segs):
  pb=rig.pose.bones[bn];pb.rotation_mode='QUATERNION';axis=pb.bone.matrix_local.to_quaternion().inverted()@Vector((1,0,0))
  angle=(-.50 if digit=='first' else -.85) if i==0 else -.95
  pb.rotation_quaternion=Quaternion(axis,angle)
# Equipment follows the hand; scale sized to the anatomical palm.
for side,sign in [('.l',1),('.r',-1)]:
 weight=h.dumbbell();weight.scale=(.85,.85,.85);weight.location=(sign*.273,-.075,.786)
 bpy.context.view_layer.update();world=weight.matrix_world.copy();weight.parent=rig;weight.parent_type='BONE';weight.parent_bone='hand'+side;bpy.context.view_layer.update();weight.matrix_world=world
for frame in range(73):
 lift=(1-math.cos(2*math.pi*frame/72))/2
 for side,sign in [('.l',1),('.r',-1)]:
  upper=rig.pose.bones['upper'+side];fore=rig.pose.bones['fore'+side];hand=rig.pose.bones['hand'+side]
  # Rest atlas has palms anterior. Forearm supination blends neutral to palm-up.
  for pb in [upper,fore,hand]:pb.rotation_mode='QUATERNION'
  upper.rotation_quaternion=Quaternion((0,0,1),sign*-.045)
  axis=fore.bone.matrix_local.to_quaternion().inverted()@Vector((1,0,0));fore.rotation_quaternion=Quaternion(axis,math.radians(-8-115*lift))
  hand.rotation_quaternion=Quaternion((0,1,0),sign*math.radians(75)*(1-lift))
  for pb in [upper,fore,hand]:pb.keyframe_insert('rotation_quaternion',frame=frame+1)
 for m in [primary,secondary]:
  socket=m.node_tree.nodes['Exercise highlight'].inputs[0];socket.default_value=m['exercise_strength']*(.72+.28*lift);socket.keyframe_insert('default_value',frame=frame+1)
scene.render.fps=30;scene.frame_start=1;scene.frame_end=72
scene.world.node_tree.nodes.get('Background.001').inputs[0].default_value=(.0024,.0027,.0033,1);scene.world.node_tree.nodes.get('Background.001').inputs[1].default_value=1
cam.location=(.9,-4,.92);cam.rotation_euler=(Vector((0,0,.85))-cam.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.wm.save_as_mainfile(filepath=OUT+'/trainer.blend')
for label,frame in [('bottom',1),('middle',19),('top',37)]:
 scene.frame_set(frame);scene.render.filepath=OUT+'/'+label+'.png';bpy.ops.render.render(write_still=True)
if '--stills' not in sys.argv:
 scene.render.filepath=OUT+'/frame-';bpy.ops.render.render(animation=True)
