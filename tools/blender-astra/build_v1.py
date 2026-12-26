import bpy, math, os, sys
from mathutils import Vector
sys.path.insert(0,os.path.dirname(__file__))
import human_api as h
OUT=os.path.abspath('renders/astra'); os.makedirs(OUT,exist_ok=True)
body,rig=h.build_trainer()
# Preserve the complete skinned human as a separately switchable layer.
body.name='Skin • complete human'; body.hide_render=True
shell=body.copy(); shell.data=body.data.copy(); bpy.context.collection.objects.link(shell); shell.name='Skin • head hands feet'
import bmesh
bm=bmesh.new(); bm.from_mesh(shell.data)
# Keep skin at the head, distal hands and feet; anatomy is exposed elsewhere.
keepnames=['head','neck01','neck02']+[f'{b}{s}' for s in ['.L','.R'] for b in ['wrist','foot','toe1-1','toe2-1','toe3-1','toe4-1','toe5-1']]
keepnames += [g.name for g in shell.vertex_groups if 'finger' in g.name]
weights=h.skin_weights(shell,keepnames)
headcut=h.joint(rig,'upperarm01.L').z+.055
bmesh.ops.delete(bm,geom=[f for f in bm.faces if not all(weights[v.index]>.45 or v.co.z<.11 or (v.co.z>headcut and abs(v.co.x)<.105) for v in f.verts)],context='FACES'); bm.to_mesh(shell.data); bm.free(); shell.hide_render=False
red=h.fabric('Muscle / deep carmine',(.23,.025,.018)); fibre=h.fabric('Fascicles / satin',(.48,.085,.045)); primary=h.fabric('Primary / volt',(.68,1,.047)); pf=h.fabric('Primary fibres',(.27,.44,.025)); secondary=h.fabric('Secondary / muted ochre',(.32,.22,.06)); tendon=h.fabric('Tendon',(.58,.43,.29))
for m in [red,fibre,primary,pf,secondary]:
 p=m.node_tree.nodes.get('Principled BSDF'); p.inputs['Roughness'].default_value=.43
backing=body.copy(); backing.data=body.data.copy(); bpy.context.collection.objects.link(backing); backing.name='Continuous anatomical backing'; backing.hide_render=False; backing.data.materials.clear(); backing.data.materials.append(red)
# A subtly recessed continuous surface connects the individual muscle bellies.
mod=backing.modifiers.new('Recess anatomy','DISPLACE'); mod.strength=-.045; mod.mid_level=0
bm=bmesh.new(); bm.from_mesh(backing.data)
bmesh.ops.delete(bm,geom=[f for f in bm.faces if any(v.co.z>headcut or weights[v.index]>.45 or v.co.z<.11 for v in f.verts)],context='FACES'); bm.to_mesh(backing.data); bm.free()
muscles=[backing]
def attach(obj,bone):
 bpy.context.view_layer.update(); mat=obj.matrix_world.copy(); obj.parent=rig; obj.parent_type='BONE'; obj.parent_bone=bone; bpy.context.view_layer.update(); obj.matrix_world=mat

def muscle(name,a,b,width,depth,bone,mat=red):
 a,b=Vector(a),Vector(b); c=(a+b)/2; length=(b-a).length; rot=Vector((0,0,1)).rotation_difference((b-a).normalized())
 bpy.ops.mesh.primitive_uv_sphere_add(segments=24,ring_count=16,location=c); ob=bpy.context.object; ob.name=name; ob.rotation_mode='QUATERNION'; ob.rotation_quaternion=rot; ob.scale=(width,depth,length/2); ob.data.materials.append(mat)
 for p in ob.data.polygons:p.use_smooth=True
 attach(ob,bone); muscles.append(ob)
 # Longitudinal surface bundles, actual curve geometry, following each belly.
 cu=bpy.data.curves.new(name+' / fibre bundles','CURVE'); cu.dimensions='3D'; cu.bevel_depth=.00085; cu.bevel_resolution=1
 for j in range(28):
  phi=2*math.pi*j/28; sp=cu.splines.new('POLY'); sp.points.add(22)
  for k,pt in enumerate(sp.points):
   t=.10+(math.pi-.20)*k/22; v=Vector((width*math.sin(t)*math.cos(phi)*1.008,depth*math.sin(t)*math.sin(phi)*1.008,length/2*math.cos(t))); pt.co=(*(c+rot@v),1)
 fo=bpy.data.objects.new(name+' fibres',cu); bpy.context.collection.objects.link(fo); cu.materials.append(pf if mat==primary else fibre if mat==red else tendon); attach(fo,bone); muscles.append(fo)
 return ob
J=lambda n:h.joint(rig,n)
for s,sign in [('.L',1),('.R',-1)]:
 sh=J('upperarm01'+s); el=J('lowerarm01'+s); wr=J('wrist'+s); hip=J('upperleg01'+s); kn=J('lowerleg01'+s); an=J('foot'+s)
 def limb(name,a,b,lo,hi,w,d,off,bone,mat=red):
  muscle(name+s,a.lerp(b,lo)+Vector(off),a.lerp(b,hi)+Vector(off),w,d,bone+s,mat)
 limb('Deltoid',sh,el,-.12,.40,.075,.075,(0,0,0),'upperarm01')
 limb('Biceps',sh,el,.22,.90,.052,.039,(0,-.046,0),'upperarm01',primary)
 limb('Triceps',sh,el,.18,.95,.053,.043,(0,.04,0),'upperarm01')
 for x in [-.023,.023]:limb('Forearm flexor',el,wr,.04,.96,.028,.032,(x,-.022,0),'lowerarm01',secondary)
 limb('Forearm extensor',el,wr,.05,.92,.038,.027,(0,.028,0),'lowerarm01',secondary)
 for x in [-.045,.025]:limb('Quadriceps',hip,kn,.05,.96,.058,.065,(x,-.065,0),'upperleg01')
 for x in [-.035,.03]:limb('Hamstrings',hip,kn,.13,.95,.047,.051,(x,.065,0),'upperleg01')
 for x in [-.025,.025]:limb('Calf',kn,an,.08,.76,.041,.049,(x,.047,0),'lowerleg01')
 limb('Tibialis',kn,an,.12,.93,.029,.026,(0,-.037,0),'lowerleg01')
 muscle('Glute'+s,hip+Vector((0,.055,.10)),hip+Vector((0,.075,-.12)),.092,.075,'pelvis'+s)
 muscle('Pectoralis'+s,(sign*.025,-.16,sh.z-.045),(sign*.19,-.13,sh.z-.09),.087,.047,'spine03')
 muscle('Latissimus'+s,(sign*.11,.065,hip.z+.1),(sign*.18,.068,sh.z-.14),.067,.035,'spine03')
 muscle('Trapezius'+s,(sign*.035,.067,sh.z+.12),(sign*.17,.07,sh.z-.09),.065,.032,'spine03')
 for i in range(4):
  z=sh.z-.19-i*.066
  muscle('Rectus abdominis'+s,(sign*.044,-.135,z),(sign*.044,-.135,z-.055),.039,.026,'spine04')
 for i in range(3):
  z=sh.z-.22-i*.065
  muscle('Oblique'+s,(sign*.095,-.065,z-.07),(sign*.15,-.055,z),.029,.025,'spine04')
shorts=h.add_shorts(body,rig); shorts.hide_render=False
# Use established skeleton helpers; primary emphasis comes from separate anatomy.
h.paint(body,rig,'primary',[]); h.paint(body,rig,'secondary',[]); h.add_glow(body.data.materials[0])
h.dumbbell_curl(body,rig)
scene=bpy.context.scene; scene.render.resolution_percentage=100; scene.render.engine='BLENDER_EEVEE'; scene.render.fps=30
scene.world.node_tree.nodes['Background'].inputs[0].default_value=(.0024,.0027,.0033,1)
scene.view_settings.view_transform='AgX'
scene.frame_start=1; scene.frame_end=72
# More frontal portrait than reference.
cam=scene.camera; cam.location=(1.3,-4.4,1.22); cam.rotation_euler=(Vector((0,0,.96))-cam.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.wm.save_as_mainfile(filepath=OUT+'/trainer.blend')
for label,frame in [('bottom',1),('middle',15),('top',33)]:
 scene.frame_set(frame); scene.render.filepath=OUT+'/'+label+'.png'; bpy.ops.render.render(write_still=True)
for ob in bpy.data.objects:
 if ob.name.startswith('Dumbbell'):ob.hide_render=True
rig.animation_data_clear()
for pb in rig.pose.bones:pb.rotation_quaternion=(1,0,0,0)
for s,sign in [('.L',1),('.R',-1)]:
 h.orient(rig,'upperarm01'+s,(sign*.25,0,-1)); h.orient(rig,'lowerarm01'+s,(sign*.25,0,-1))
for label,y in [('muscles-front',-4.5),('muscles-back',4.5)]:
 cam.location=(0,y,1.1); cam.rotation_euler=(Vector((0,0,.95))-cam.location).to_track_quat('-Z','Y').to_euler(); scene.render.filepath=OUT+'/'+label+'.png'; bpy.ops.render.render(write_still=True)
# Skin proof uses identical human and skeleton.
for ob in muscles:ob.hide_render=True
shell.hide_render=True; body.hide_render=False
cam.location=(1.3,-4.4,1.22); cam.rotation_euler=(Vector((0,0,.96))-cam.location).to_track_quat('-Z','Y').to_euler(); scene.render.filepath=OUT+'/skin.png'; bpy.ops.render.render(write_still=True)
bpy.ops.wm.open_mainfile(filepath=OUT+'/trainer.blend'); scene=bpy.context.scene; scene.render.filepath=OUT+'/frame-'; bpy.ops.render.render(animation=True)
