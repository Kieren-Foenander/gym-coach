# Atlas-based exercise trainer — revision 3

This revision replaces the procedural ellipsoids and the painted MakeHuman anatomy with real, individually named anatomical meshes from Z-Anatomy. The user's front/back reference guides the presentation: exposed anatomy, deep red muscle bellies, pale connective tissue, directional fibres, no clothes/hair/shoes, and a labelled white-background front/back sheet.

## Regenerate

Run from the worktree root with Blender 5.2 and ffmpeg:

```sh
# Once, if the cached anatomy source is absent:
bash tools/blender-astra/fetch-assets.sh

# Build the anatomical model, skin layer, skeleton, stills, 72 frames and reference sheet:
blender -b --python tools/blender-astra/build.py
ffmpeg -y -framerate 30 -i renders/astra/frame-%04d.png -frames:v 72 \
  -c:v libx264 -crf 18 -pix_fmt yuv420p -an -movflags +faststart \
  renders/astra/dumbbell-curl.mp4
```

Append `-- --stills` to the Blender command to skip animation rendering. Individual scripts can also be run with `blender -b --python PATH`: `atlas.py` prepares the model; `rig_atlas.py` adds the rig, skin and curl; `reference_plate.py` renders the labelled comparison layout. MPFB is no longer required for this build. `human_api.py` supplies only the reusable dumbbell helper to the current pipeline.

Outputs are in `renders/astra/`: `reference-match.png`, `muscles-front.png`, `muscles-back.png`, `bottom.png`, `middle.png`, `top.png`, `dumbbell-curl.mp4`, `trainer.blend`, `anatomy-neutral.blend`, `reference-plate.blend`. Old `skin.png` from the previous attempt is not evidence of this revision's skin quality.

## Model and animation

Muscles, tendon faces, skeletal structures and superficial tissue are separate geometry. Muscle bellies retain their anatomical shapes and source tendon boundaries. Custom UV fields follow the principal muscle axes, with fan-shaped fields for the pecs and diagonal fields for traps/lats/glutes. Fine stretched noise creates fibre colour variation and shallow bump. Abdominal aponeuroses are cut back to expose rectus abdominis, as in the reference. Tendinous intersections are warmed to avoid stark white stripes across the abs. Superficial tissue over hands, feet and ears preserves their silhouettes.

The custom armature has a torso, bilateral upper arms/forearms/hands, and individual finger joints. Meshes are weighted by anatomy and joint position; fingers close around the dumbbell. Biceps use a strong volt tint; selected forearm muscles use a faint tint. The loop has 72 rendered frames at 30 fps and a duplicate boundary pose at frame 73 for seamless playback.

`SKIN — toggle whole layer` is a separate hidden collection containing the registered source skin. It shares the exercise skeleton through nearest-surface weight transfer. Toggle its render/viewport visibility to inspect it. This is an anatomical skin envelope with a simple complexion material, not the previous textured MPFB human. Skin fading is not animated.

## Assets, attribution and redistribution

Downloaded only from the official source:

- **Z-Anatomy — The libre 3D atlas of anatomy — CC BY-SA 4.0.** Gauthier Kervyn and contributors. Source: https://github.com/Z-Anatomy/Models-of-human-anatomy . Archive: `Z-Anatomy.zip`, containing `Z-Anatomy/Startup.blend`. SHA-256: `e029688545627bd0214b269e1063143abb580aad72b2c2445d6d8a9a0d9da736`.
- **BodyParts3D — © The Database Center for Life Science — CC BY-SA 2.1 Japan**, the upstream anatomical geometry credited by Z-Anatomy. https://dbarchive.biosciencedbc.jp/en/bodyparts3d/ .
- Source licence/attribution files are retained as `assets/Z-Anatomy-License.txt` and `assets/Z-Anatomy-Readme.md`. Licence: https://creativecommons.org/licenses/by-sa/4.0/ .

The derived anatomical Blender models and renders produced here are distributed under **CC BY-SA 4.0**, with the above attribution. Modifications: selection of anatomy, material replacement, directional UV fields, abdominal cutaway, rigging, weight transfer, exercise animation, equipment and presentation. No kidney or inner-ear model (which the source separately lists under noncommercial terms) is selected. This attribution/licensing statement applies to the derived anatomy assets, not the gym application source.

The user reference is used for visual guidance; it is not included in these assets or used as a projected texture. The atlas's embedded application code is not executed: the scripts load data blocks only.

## Remaining differences and extension cost

This is substantially closer to an anatomical atlas than the prior attempts, but it is not an exact reconstruction of the supplied illustration. Source proportions, facial anatomy, tendon coverage and some fibre directions differ. Muscle deformation is skeletal skinning, not a biomechanical contraction simulation. Grip and wrist skinning are approximate. The registered skin layer needs an artist pass for a photorealistic trainer.

Another simple upper-body exercise can reuse this rig, usually requiring several hours of posing, contact adjustment and visual inspection. Squats or other lower-body exercises require extending the rig and weights first; allow roughly 1–2 days for that initial extension and validation.

`build_v1.py` and `build_v2.py` retain the superseded attempts for comparison. They do not generate the current result.
