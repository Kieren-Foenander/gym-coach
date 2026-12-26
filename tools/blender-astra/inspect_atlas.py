import bpy,json
p='tools/blender-astra/assets/Z-Anatomy/Startup.blend'
# Load data only. Never execute the downloaded template's scripts.
bpy.ops.wm.read_factory_settings(use_empty=True)
with bpy.data.libraries.load(p) as (src,dst):dst.objects=[n for n in src.objects if n.endswith(('.l','.r')) or '.' not in n]
result=[]
for c in bpy.data.collections:
 result.append({'collection':c.name,'objects':len(c.objects),'children':[a.name for a in c.children]})
open('renders/astra/atlas-collections.json','w').write(json.dumps(result,indent=2))
r=[]
for o in bpy.data.objects:
 if o.type=='MESH' and len(o.data.vertices):r.append({'name':o.name,'collections':[c.name for c in o.users_collection],'verts':len(o.data.vertices),'materials':[m.name if m else '' for m in o.data.materials],'bounds':[[min((o.matrix_world@v.co)[i] for v in o.data.vertices),max((o.matrix_world@v.co)[i] for v in o.data.vertices)] for i in range(3)]})
open('renders/astra/atlas-objects.json','w').write(json.dumps(r))
print('DONE',len(r))
