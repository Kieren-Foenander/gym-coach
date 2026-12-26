"""Retain the atlas' registered outer skin as a separate, hidden rigged layer."""
import bpy,json
from mathutils import Matrix,Vector
from mathutils.kdtree import KDTree

def add_skin(rig,anatomy):
 meta=json.load(open('tools/blender-astra/assets/atlas-metadata.json'))
 names=[o['name'] for o in meta if o['materials'] and o['materials'][0].startswith('Skin') and 'Skin-in' in o['materials']]
 with bpy.data.libraries.load('tools/blender-astra/assets/Z-Anatomy/Startup.blend') as (src,dst):dst.objects=names
 col=bpy.data.collections.new('SKIN — toggle whole layer');bpy.context.scene.collection.children.link(col)
 parts=[o for o in dst.objects if o and o.type=='MESH']
 for o in parts:col.objects.link(o);o.hide_render=False;o.hide_viewport=False;o.hide_set(False)
 bpy.context.view_layer.update();worlds={o.name:o.matrix_world.copy() for o in parts}
 records=[]
 for o in anatomy:
  groups={g.index:g.name for g in o.vertex_groups}
  for v in o.data.vertices:
   records.append((o.matrix_world@v.co,[(groups[g.group],g.weight) for g in v.groups if groups[g.group] in rig.data.bones]))
 tree=KDTree(len(records))
 for i,(p,w) in enumerate(records):tree.insert(p,i)
 tree.balance()
 m=bpy.data.materials.new('Skin — neutral warm complexion');m.use_nodes=True;p=m.node_tree.nodes['Principled BSDF'];p.inputs['Base Color'].default_value=(.46,.245,.16,1);p.inputs['Roughness'].default_value=.58;p.inputs['Subsurface Weight'].default_value=.075
 for o in parts:
  o.animation_data_clear();o.data=o.data.copy()
  for c in list(o.constraints):o.constraints.remove(c)
  # The registered source surface is already high enough resolution for the layer toggle.
  for mod in list(o.modifiers):o.modifiers.remove(mod)
  o.data.transform(worlds[o.name]);o.parent=None;o.matrix_world=Matrix.Identity(4)
  o.data.materials.clear();o.data.materials.append(m);o.vertex_groups.clear()
  for f in o.data.polygons:f.material_index=0;f.use_smooth=True
  groups={}
  for v in o.data.vertices:
   _,idx,_=tree.find(v.co);weights=records[idx][1] or [('torso',1)]
   for name,w in weights:
    if name not in groups:groups[name]=o.vertex_groups.new(name=name)
    groups[name].add([v.index],w,'REPLACE')
  mod=o.modifiers.new('Shared anatomical skeleton','ARMATURE');mod.object=rig;mod.use_deform_preserve_volume=True
 col.hide_render=True;col.hide_viewport=True
 return col
