"""Continuous surface anatomy with regional directional fascicle shading."""
import bpy, math, os, sys
from mathutils import Vector
sys.path.insert(0,os.path.dirname(__file__))
import human_api as h
OUT=os.path.abspath('renders/astra');os.makedirs(OUT,exist_ok=True)
body,rig=h.build_trainer(); body.name='Skin • complete human'
# Surface follows the original human's skinning and silhouette exactly.
anatomy=body.copy(); anatomy.data=body.data.copy(); bpy.context.collection.objects.link(anatomy); anatomy.name='Anatomy • continuous muscle and fascia surface'
body.hide_render=True
bpy.context.view_layer.objects.active=anatomy
for modifier in list(anatomy.modifiers):
 if modifier.type=='SUBSURF':anatomy.modifiers.remove(modifier)
sub=anatomy.modifiers.new('Anatomical surface resolution','SUBSURF');sub.levels=2
bpy.ops.object.modifier_move_to_index(modifier=sub.name,index=0);bpy.ops.object.modifier_apply(modifier=sub.name)
original=body.data.materials[0]
mat=original.copy(); mat.name='Anatomy • directional fibres and regional activation'; anatomy.data.materials.clear(); anatomy.data.materials.append(mat)
n=mat.node_tree.nodes;l=mat.node_tree.links;p=next(x for x in n if x.type=='BSDF_PRINCIPLED'); skin=p.inputs['Base Color'].links[0].from_socket
p.inputs['Roughness'].default_value=.64;p.inputs['Subsurface Weight'].default_value=.035
attrs={k:anatomy.data.color_attributes.new(k,'FLOAT_COLOR','POINT') for k in ['anatomy','fascicle','activation']}
groups={g.index:g.name for g in anatomy.vertex_groups}
joints={b.name:rig.matrix_world@b.head_local for b in rig.data.bones}
J=lambda name:joints[name]
# Vertex attributes live in the undeformed surface, so fibres deform with muscles.
for v in anatomy.data.vertices:
 x,y,z=v.co; ax=abs(x); side='.L' if x>0 else '.R'
 w={groups[a.group]:a.weight for a in v.groups}; front=y<.005
 limb=max([(sum(w.get(b+side,0) for b in names),kind) for kind,names in [('arm',['upperarm01','upperarm02']),('fore',['lowerarm01','lowerarm02']),('thigh',['upperleg01','upperleg02']),('calf',['lowerleg01','lowerleg02'])]])
 strength,kind=limb
 primary=secondary=0.; seam=0.; phase=0.; cover=1.; pale=0.
 if strength>.42:
  start,end={'arm':('upperarm01','lowerarm01'),'fore':('lowerarm01','wrist'),'thigh':('upperleg01','lowerleg01'),'calf':('lowerleg01','foot')}[kind]
  a,b=J(start+side),J(end+side); axis=(b-a).normalized(); t=(v.co-a).dot(axis)/(b-a).length; radial=v.co-a-axis*(v.co-a).dot(axis)
  # Angle around limb separates longitudinal muscle groups, with subtle fascia seams.
  u=axis.cross(Vector((0,1,0))).normalized(); angle=math.atan2(radial.dot(Vector((0,1,0))),radial.dot(u)); phase=angle*.065 + .008*math.sin(t*math.pi)
  count={'arm':3,'fore':5,'thigh':4,'calf':3}[kind]; seam=math.exp(-((math.sin(angle*count/2))/.08)**2)
  pale=max(0,(abs(t-.45)-.29)/.20);pale=min(.65,pale)
  if kind=='arm':
   primary=max(0,min(1,(-radial.y-.008)/.04))*max(0,min(1,(t-.2)*8))*max(0,min(1,(.95-t)*8)); pale*=.6
  if kind=='fore':secondary=.35
 else:
  if front:
   if z>1.36:
    # Fan-shaped pectoral fibres radiate toward the humeral insertion.
    phase=math.atan2(z-1.46,ax-.24)*.07
    seam=max(math.exp(-(x/.008)**2),math.exp(-((z-(1.355+.20*ax))/.010)**2))
   elif z>1.09 and ax<.087:
    phase=x+.004*math.sin(z*35); seam=max(math.exp(-(x/.007)**2),math.exp(-(math.sin((z-1.10)/.067*math.pi)/.19)**2)); pale=.03
   else:
    phase=z*.68+ax*.72; seam=math.exp(-((ax-.09)/.007)**2)*max(0,min(1,(z-1.06)*15))
  else:
   if z>1.35:phase=z*.65-ax*.65
   elif z>1.08:phase=z*.55+ax*.8
   else:phase=math.atan2(z-1.02,ax-.05)*.085
   seam=math.exp(-(x/.012)**2); pale=max(0,1-ax/.065)*.7
  # Tendinous abdominal aponeurosis / iliac transition.
  if z<1.1 and front:pale=max(pale,.4)
 # Skin stays on face, neck, hands and feet with softly blended transitions.
 skinweight=sum(val for name,val in w.items() if 'finger' in name or name.startswith('wrist') or name.startswith('head') or name.startswith('neck'))
 cover=1-max(0,min(1,(skinweight-.15)/.60));cover*=max(0,min(1,(1.63-z)/.065));cover*=max(0,min(1,(z-.10)/.07))
 # Warm muted anatomy colours; tendons remain ivory, never glossy red.
 seam=min(1,seam); pale=min(.85,pale)
 col=[.30,.065,.055]; ivory=[.57,.39,.29]
 col=[(a*(1-pale)+b*pale)*(1-.75*seam) for a,b in zip(col,ivory)]
 attrs['anatomy'].data[v.index].color=(*col,cover)
 attrs['fascicle'].data[v.index].color=(phase+2,phase+2,phase+2,1)
 attrs['activation'].data[v.index].color=(primary,secondary,0,1)
def attribute(name):
 a=n.new('ShaderNodeAttribute');a.attribute_name=name;return a
color=attribute('anatomy');f=attribute('fascicle');act=attribute('activation')
def mathnode(op,a,b):
 o=n.new('ShaderNodeMath');o.operation=op
 for i,v in enumerate([a,b]):
  if isinstance(v,(int,float)):o.inputs[i].default_value=v
  else:l.new(v,o.inputs[i])
 return o.outputs[0]
# Fine parallel fascicles modulate colour and shallow bump. No raised spaghetti strands.
wave=mathnode('SINE',mathnode('MULTIPLY',f.outputs['Fac'],1400),0); tone=mathnode('MULTIPLY_ADD',wave,.27)
# MULTIPLY_ADD defaults its third operand to zero: explicitly centre the modulation.
tone.node.inputs[2].default_value=.78
mix=n.new('ShaderNodeMixRGB');mix.blend_type='MULTIPLY';mix.inputs[0].default_value=1;l.new(color.outputs['Color'],mix.inputs[1]);l.new(tone,mix.inputs[2])
sep=n.new('ShaderNodeSeparateColor');l.new(act.outputs['Color'],sep.inputs[0])
value=n.new('ShaderNodeValue');value.name='Activation amount';value.outputs[0].default_value=.8
amount=mathnode('MULTIPLY',mathnode('ADD',sep.outputs[0],mathnode('MULTIPLY',sep.outputs[1],.28)),value.outputs[0])
high=n.new('ShaderNodeMixRGB');l.new(amount,high.inputs[0]);l.new(mix.outputs[0],high.inputs[1]);high.inputs[2].default_value=(.55,.78,.035,1)
finish=n.new('ShaderNodeMixRGB');l.new(color.outputs['Alpha'],finish.inputs[0]);l.new(skin,finish.inputs[1]);l.new(high.outputs[0],finish.inputs[2]);l.new(finish.outputs[0],p.inputs['Base Color'])
bump=n.new('ShaderNodeBump');bump.inputs['Strength'].default_value=.18;bump.inputs['Distance'].default_value=.0012;l.new(wave,bump.inputs['Height']);l.new(bump.outputs[0],p.inputs['Normal'])
shorts=h.add_shorts(body,rig);shorts.hide_render=False
h.paint(body,rig,'primary',[]);h.paint(body,rig,'secondary',[]);h.add_glow(body.data.materials[0]);h.dumbbell_curl(body,rig)
for lamp in bpy.data.objects:
 if lamp.type=='LIGHT' and 'Rim' in lamp.name:lamp.data.energy*=.35;lamp.data.color=(.85,.9,1)
scene=bpy.context.scene;scene.view_settings.view_transform='AgX';scene.frame_start=1;scene.frame_end=72
cam=scene.camera;cam.location=(1.0,-4.5,1.15);cam.rotation_euler=(Vector((0,0,.95))-cam.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.wm.save_as_mainfile(filepath=OUT+'/trainer.blend')
for name,frame in [('bottom',1),('middle',15),('top',33)]:
 scene.frame_set(frame);scene.render.filepath=OUT+'/'+name+'.png';bpy.ops.render.render(write_still=True)
rig.animation_data_clear()
for b in rig.pose.bones:b.rotation_quaternion=(1,0,0,0)
for side,sign in [('.L',1),('.R',-1)]:
 h.orient(rig,'upperarm01'+side,(sign*.22,0,-1));h.orient(rig,'lowerarm01'+side,(sign*.22,0,-1))
for o in bpy.data.objects:
 if o.name.startswith('Dumbbell'):o.hide_render=True
value.outputs[0].default_value=0
for name,y in [('muscles-front',-4.5),('muscles-back',4.5)]:
 cam.location=(0,y,1.1);cam.rotation_euler=(Vector((0,0,.95))-cam.location).to_track_quat('-Z','Y').to_euler();scene.render.filepath=OUT+'/'+name+'.png';bpy.ops.render.render(write_still=True)
anatomy.hide_render=True;body.hide_render=False
cam.location=(1,-4.5,1.15);cam.rotation_euler=(Vector((0,0,.95))-cam.location).to_track_quat('-Z','Y').to_euler();scene.render.filepath=OUT+'/skin.png';bpy.ops.render.render(write_still=True)
if '--stills' not in sys.argv:
 bpy.ops.wm.open_mainfile(filepath=OUT+'/trainer.blend');bpy.context.scene.render.filepath=OUT+'/frame-';bpy.ops.render.render(animation=True)
