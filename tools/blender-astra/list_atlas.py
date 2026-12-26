import bpy,json
with bpy.data.libraries.load('tools/blender-astra/assets/Z-Anatomy/Startup.blend') as (s,d):
 open('renders/astra/atlas-names.json','w').write(json.dumps({'collections':s.collections,'objects':s.objects,'materials':s.materials},indent=2))
