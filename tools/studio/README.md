# Lifting studies

This is the source for the bench press, squat and conventional deadlift in the exercise library. The build starts in an empty Blender scene. It generates all geometry, materials, poses and lighting locally.

Run from the project root on Linux with Python 3, Blender 5.2, g++ with C++17 support and FFmpeg with libx264 and WebP. Blender supplies NumPy.

```sh
python tools/studio/render.py all
python tools/studio/render.py bench-press --view front --out /tmp/press-review
python tools/studio/render.py squat --view rear
python tools/studio/render.py deadlift --view muscles
```

The default destination is the app's public exercise directory. Choose an alternate output folder to inspect new work before replacing a clip. Each render includes a poster and a silent looping MP4 at 800 × 960 and 28 fps.

- **Motion.** The joint solver uses metres, with X across the bar, Y toward the toes and Z up. It constructs a fixed-length chain from shoulder to grip and another from hip to planted ankle. Both phases of the rep follow the same path with holds at the endpoints.
- **Anatomy.** Local muscle volumes follow the limb frames. A C++ surface nets implementation joins overlapping volumes and emits a new mesh for each pose. The head, fingers, footwear, clothing and equipment use custom profiles and curves.
- **Views.** Front and rear show the athlete under studio lighting. Muscles uses red for primary groups and amber for assisting groups. The deadlift overlay uses the rear camera to show glutes and hamstrings. The colours and deformations illustrate the movement. They do not measure individual muscle forces.
- **Verification.** The encoder checks each sampled pose for reach, ankle drift, grip alignment and shaft clearance against the generated surface before smoothing. It checks squat depth, deadlift floor height, straight arms, vertical travel and loop closure. It also decodes the finished video. Inspect the finished shots for shading, framing and soft tissue intersections.
