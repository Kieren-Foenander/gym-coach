"""Regenerate the atlas-based trainer. Run from the worktree root."""
import runpy,os
root=os.path.dirname(__file__)
for script in ['atlas.py','rig_atlas.py','reference_plate.py']:
 runpy.run_path(os.path.join(root,script),run_name='__main__')
