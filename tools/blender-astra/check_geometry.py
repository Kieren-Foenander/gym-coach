import bpy
from mathutils import Vector
bpy.ops.wm.open_mainfile(filepath='renders/astra/anatomy-neutral.blend')
for o in bpy.context.scene.objects:
 if o.type!='MESH' or not len(o.data.vertices):continue
 p=sum((o.matrix_world@v.co for v in o.data.vertices),Vector())/len(o.data.vertices)
 if (abs(p.x)<.05 and p.z<.05) or (abs(p.x)>.20 and .82<p.z<.89) or 'sclera' in o.name.lower():print(o.name,list(p))
