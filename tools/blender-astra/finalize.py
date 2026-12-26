import bpy,os
OUT=os.path.abspath('renders/astra')
for name in ['anatomy-atlas','anatomy-neutral','trainer']:
 path=OUT+'/'+name+'.blend';bpy.ops.wm.open_mainfile(filepath=path)
 for o in list(bpy.data.objects):
  if any(k in o.name.lower() for k in ['cochlea','vestibule','labyrinth','semicircular','utricle','saccule','kidney']):bpy.data.objects.remove(o,do_unlink=True)
 bpy.data.orphans_purge(do_recursive=True)
 bpy.ops.wm.save_as_mainfile(filepath=path)
