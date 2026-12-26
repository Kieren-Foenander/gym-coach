# Modelling continuation — 16 November 2026

> 17 November audit: expansion paused at 54/304 registered exercises. Some prior acceptance notes below are superseded by [the audit findings](AUDIT-2026-11-17.md), especially leg extension and incline dumbbell curl. Registered coverage is not independent visual certification. Astra low is taking over repair and review before new coverage.

Fable completed the combined trainer and a first squat render before its limit. This continuation added rear and muscle-only renders, then fixed an anatomy binding defect exposed by the squat.

## Fixed: tissue stretching between the legs

The global nearest-skin search could select the opposite inner thigh. If the transferred weights contained too little permitted influence, `atlas.bind` fell back to the unrestricted weights. Some vertices in the left adductors and hamstrings therefore followed the right thigh, and vice versa, stretching triangles across the gap as the legs spread.

The search now considers only skin faces with compatible weights for the same side and limb. The forbidden-weight fallback is removed. Shared pelvis/root influences remain available. A Blender regression test reproduces the wrong-side nearest-surface case on both legs and checks the actual binding output, including retained pelvis influence.

## Available renders

- `public/exercises/squat.mp4` and `.webp`: corrected front cutaway.
- `public/exercises/squat-rear.mp4` and `.webp`: rear cutaway, with lighting turned behind the figure so the skin and glutes are not washed out.
- `public/exercises/squat-muscles.mp4` and `.webp`: front anatomy view.
- `public/exercises/deadlift.mp4`, `deadlift-rear.mp4` and `deadlift-muscles.mp4`, with matching `.webp` posters: conventional deadlift, using the corrected anatomy binding.

- `public/exercises/dumbbell-curl.mp4` and `dumbbell-curl-muscles.mp4`, with posters.

All eight clips were rendered again after the fixes under "Later fixes" below.

Curl, squat and conventional deadlift are registered in `src/domain/demos.ts`. The exercise page has a Front / Back / Muscles switch, showing whichever views a demonstration lists. Romanian deadlift is a separate exercise and has not been mapped to this demonstration.

## Deadlift

The 120-frame loop uses a narrow stance, double-overhand grip, 45 cm plates, a brief standing pause and a slower lowering phase. The bar moves vertically from floor height. The hip position is solved from the trainer's actual straight-arm grip, and the leg IK keeps the ankles fixed.

`check_deadlift.py` passes across all 120 frames: ankle drift and grip error below 0.000001 m, elbows straight, hands outside the knees, plates at floor height, loop closed, and no atlas part following both legs. Front, side and rear views were inspected. The app checks also pass (27 tests).

The first motion pass intersected the shins during the lower portion of the movement. Raising the initial hip position (66-degree trunk lean) clears the knees earlier. The regression check samples shaft-to-skin clearance at nine poses; the revised motion has positive clearance at those samples. Rear framing is slightly wider to keep the bar ends visible.

## Verified

- Inspected the standing, intermediate and deepest poses. The shorts reveal the glutes and upper thighs in the squat, using the same per-vertex mask as the skin.
- Sampled ankle positions over all 96 frames: maximum drift below 0.000001 metres. The bar is attached to `spine01`.
- Shorts reveal values span 0–1, retaining opaque coverage as well as the muscle openings.
- Corrected full mesh: zero vertices bound to opposite-side bones. Maximum sampled inner-thigh edge length fell from about 33 cm to under 7 cm (frames 1, 20, 32, 44, 60, 80 and 96).
- `test_bind.py`: failed against the original binder, passes with the fix on both sides.
- `bun run check`: lint and typecheck pass; 27 tests pass.
- The render wrapper rejects unknown options and now propagates Blender Python failures via `--python-exit-code 1`.

## Later fixes

- Resting muscle poking through the skin (dark patches on the front of the shoulders with the arms forward, and marks at the base of the neck): `paint` now stores a `shown` value on the anatomy. A vertex is drawn only if its muscle works, it lies more than 2 cm from the nearest skin vertex, or the skin over it is open. The anatomy materials read `shown` as their alpha.
- Specks: `paint` closes an opening that has closed skin all round it and removes a speck of skin left inside an opening, before softening the edges.
- Shorts: when an exercise opens most of the thighs, the shorts come off the thighs whole, leaving a waistband instead of ragged strips.
- Secondary muscles now work at 0.35 instead of 0.45, so the primary ones stand out more.

## Remaining fitting work

The overall trainer is still a modelling preview. A thin mark can remain at the base of the neck, and in close-up the lats' tendons stretch into straight strands at the armpit when the arms reach forward. The rear camera is now at 130 degrees, matching the front view's foreshortening so the bar fits better.

Keep the atlas as the anatomical reference and fit the skin and rig around it, as requested. Note that `atlas.bind` still tucks protruding anatomy vertices under the skin; it does not preserve every atlas vertex exactly. That inherited tuck step remains, now using the compatible surface. Review it when improving the skin fit.

The rest of the exercise library, including Romanian deadlift, has not been modelled yet.

## Shared-library rendering pass — 17 November 2026

Scope is every exercise in the shared search library (304 entries), with program exercises first. Use `bun tools/blender/inventory.ts` for current coverage; an entry in the catalog or Blender registry does not mean it has a finished demonstration.

Completed and registered in this pass:

- Bench press: front cutaway, 96 frames, MP4 and WebP. Refreshed with chest-calibrated depth and automatic framing; sampled shaft clearance 3.0 mm. Pose review and planted-foot/bar-contact/loop/encoding checks passed.
- Barbell row: rear cutaway, 96 frames, MP4 and WebP. Corrected the knee bend, camera framing and grip convergence; review contact error below 0.3 mm.
- Overhead press: front cutaway, 96 frames, MP4 and WebP. Refreshed with a chest-calibrated start and immediate forward departure to clear the throat. Sampled shaft clearance is positive (minimum 0.15 mm at the chest). Bottom, transition and lockout poses, grip, feet, loop and encoding checks pass.
- Romanian deadlift: front and rear cutaways, 120 frames each, MP4 and WebP. Fixed soft-knee geometry and bar clearance. Sampled shaft clearance at least 20 mm, straight elbows, planted feet, grip and loop checks pass.
- Incline dumbbell press: front cutaway, 96 frames, MP4 and WebP. Thirty-degree bench, supported torso and planted feet. Refreshed with chest-calibrated depth; review, loop and encoding checks pass.
- Lateral raise: front cutaway, 96 frames, MP4 and WebP. Inspected both ends of the movement and camera coverage; planted-foot and loop checks pass.
- Dumbbell shoulder press: front cutaway, 96 frames, MP4 and WebP. Upright bench with a connected backrest brace; pose, feet, loop and encoding checks pass.
- Lat pulldown: rear cutaway, 120 frames, MP4 and WebP. Reach calibrated to the trainer, front tower keeps the back visible, and the weight stack has guides and cable. Grip error below 0.3 mm; feet and loop checks pass.
- Seated cable row: rear cutaway, 96 frames, MP4 and WebP. Corrected shoe orientation and fitted the footplate to the soles; extension and contraction poses and encoding verified.
- Hanging knee raise: front cutaway, 120 frames, MP4 and WebP. Hanging and raised-knee poses inspected; fixed bar contact below 0.3 mm, exact loop closure and encoding verified.
- Triceps pushdown: rear cutaway, 96 frames, MP4 and WebP. Corrected bar/thigh intersection; sampled shaft clearance now at least 11 mm. Grip, planted feet, loop, pose review and encoding pass.
- Face pull: rear cutaway, 96 frames, MP4 and WebP. Rope follows both hands; extended/contracted poses, equipment, planted feet, loop and encoding verified.
- Leg press: side cutaway (default view), 96 frames, MP4 and WebP. Fitted platform to the soles, added frame/axle/handles and changed camera to expose knee motion. Foot-to-platform reach, loop, end poses and encoding verified.
- Bulgarian split squat: front cutaway, 120 frames, MP4 and WebP. Bench top fitted to the deformed rear shoe (0.444699 m); standing and deepest poses, fixed ankles, loop and encoding pass. Two foreground attempts received termination signals; a single tracked background job completed and cleaned its scratch files.
- Leg curl and lying leg curl: share the verified prone-machine movement, rear cutaway, 96 frames, MP4 and WebP. Added connected handles/roller axle/load plate and widened the camera to include the axle. Both end poses, loop and encoding verified; the explicit lying entry receives identical assets.
- Standing calf raise: rear cutaway at 165 degrees, 96 frames, MP4 and WebP. Corrected forefoot contact from the posed shoe mesh and moved the view clear of the guides. Both end poses, loop and encoding pass. All 19 built-in program movements now have registered demonstrations; total library coverage is 20/304 at this point.
- Incline barbell bench press: front cutaway, 96 frames, MP4 and WebP. Chest-calibrated depth removes a 96 mm floating-bar gap; sampled shaft clearance is now 3.9 mm. Grip, feet, loop, end poses and encoding pass. Automatic framing includes the entire bar.
- Dumbbell bench press: front cutaway, 96 frames, MP4 and WebP. Flat supported bench, chest-calibrated depth and converging dumbbell path. Both end poses, planted feet, loop and encoding verified.
- Decline barbell bench press: front cutaway, 96 frames, MP4 and WebP. Fifteen-degree decline with a lowered support frame and ankle restraint fitted to the posed shoes. Chest-calibrated depth, 3.9 mm sampled shaft clearance, grip, fixed ankles, loop, end poses and encoding pass.
- Decline dumbbell press: front cutaway, 96 frames, MP4 and WebP. Uses the fitted decline bench with a converging dumbbell path. Both end poses, fixed ankles, loop and encoding verified.
- Seated barbell press: front cutaway, 96 frames, MP4 and WebP. Corrected the starting position to the upper chest, with a forward then overhead path past the face. Grip, feet, loop, sampled shaft contact (within the 3 mm skin tolerance), bottom/transition/lockout poses and encoding pass.

The overhead press pose review now passes after damping the hand solver near lockout. Remaining new movement functions are still awaiting review and rendering; they must not be registered in the app until their assets are verified.

Bench depth correction: incline barbell bench press exposed a 96 mm bottom-position gap. Bench motions below 60 degrees now calibrate their depth from the chest surface. Flat and incline barbell presses and incline dumbbell press have all been refreshed and reviewed with this correction.

Standing overhead press has also been refreshed with a chest-calibrated starting position. Its immediate forward departure clears the throat on the way up and down.

Resource handling: the render wrapper serializes jobs with `.render.lock`, uses disk-backed `~/.cache/gym-renders` rather than RAM-backed `/tmp`, limits worker pools to four threads, reaps its child on interruption and cleans scratch files on every exit. Both encodes must succeed before replacing assets. Full renders skip the unused `.blend` save. Failure/cancellation/serialization behavior was exercised with controlled subprocess stand-ins. New render processes have typically used about 2–3 GB RSS and exited before the next job.

`check_motion.py` now runs before rendering supported bar movements. It checks shaft contact, planted feet where applicable, and loop closure. Numerical checks supplement visual checks of poses, equipment and framing. The existing armpit/tendon fitting limitation above is still visible in raised-arm poses.

Library identity follow-up: https://github.com/Kieren-Foenander/gym-coach/issues/2 records replacing free-text plan/log identities with canonical library references, resolving aliases, and preserving history. Search already uses the shared catalog, but aliases and arbitrary names can currently create separate rows.

Latest app verification: lint, typecheck and 49 tests pass, including asset-presence coverage. Keep unrelated pre-existing application changes intact; this pass has not deployed or committed them.

- Wide-grip bench press: front cutaway accepted after poster and lockout review. Supported torso, planted feet, full bar framing and wide grip verified. H264 yuv420p, 720x900, 30 fps, 96 frames; prior motion checks: grip 0.269 mm, zero ankle drift/loop error, minimum sampled clearance 3.044 mm. Coverage 26/304.

- Paused bench press: front cutaway, 120 frames. Chest pause and lockout PNGs reviewed during rendering; supported torso, feet and bar framing pass. Motion: zero ankle travel/loop error, grip 0.298 mm, sampled shaft clearance 3.044 mm. Encoding verified. Coverage 27/304.

- Close-grip bench press: front cutaway, 96 frames. Bottom/lockout PNGs reviewed during rendering; narrow grip, supported torso and full framing pass. Zero ankle drift/loop error, grip 0.291 mm, minimum sampled shaft clearance 3.053 mm; encoding verified. Coverage 28/304.
- Standing dumbbell shoulder press motion added for review; not rendered/registered yet.

- Hammer curl: front cutaway, 72 frames. Bottom/top PNG review verifies neutral grip, weight contact and stable torso; feet/loop checks pass, encoding verified. Coverage 29/304. App checks after the three preceding bench registrations: lint/types and 49 tests pass.

- Alternating dumbbell curl: front cutaway, 144 frames. Both arm contractions reviewed in actual PNGs, with the other arm extended and torso stable. Feet/loop checks and encoding pass. Coverage 30/304. Barbell curl added as an unverified motion awaiting render/check/review.

- Front raise: front cutaway, 96 frames. Poster/raised frame reviewed; shoulder-height dumbbell path, stable torso, feet and framing pass. Loop and encoding verified. Coverage 31/304. Barbell front raise prepared but unverified.

- Hanging leg raise: front cutaway, 120 frames. Hanging/raised PNGs reviewed, legs extended to horizontal with soft knees, fixed grip and complete frame visible. Grip 0.283 mm, loop zero; encoding verified. Coverage 32/304. Bodyweight squat prepared with forward arms; unverified.

- Standing dumbbell shoulder press: new independent-weight motion, front cutaway, 96 frames. Bottom/lockout PNGs reviewed: vertical forearms, overhead reach, weight clearance, stable trunk and full framing pass. Zero ankle drift/loop error, encoding verified. Known armpit tendon fitting limitation remains. Coverage 33/304.

- Barbell curl first render rejected: shaft overlaps shorts at bottom. Revised bottom elbow bend to move hands forward and enabled sampled shaft/body clearance; rerender pending. Dumbbell calf raise prepared using the measured-shoe step contact solver, without machine apparatus; unverified.

- Barbell curl revised render accepted: bottom shaft now clears shorts; top contraction reviewed in first render with identical top pose. Front 96 frames, grip 0.001 mm, sampled skin clearance 8.341 mm, feet/loop/encoding pass. Coverage 34/304.

- Barbell front raise: front cutaway, 96 frames. Bottom/raised PNGs reviewed; overhand grip, shoulder-height path, full bar and stable torso pass. Grip 0.001 mm, feet/loop/encoding pass. Coverage 35/304.

- Bodyweight squat: front cutaway, 96 frames. Standing/deepest PNGs reviewed, forward arms, planted feet, knee alignment and full framing pass. Zero ankle drift/loop error; encoding verified. Coverage 36/304. Reverse barbell curl prepared with pronated palms; unverified.

- Dumbbell calf raise: rear cutaway at 165 degrees, 96 frames. Poster/raised frame verify forefoot step support, heel lift, hand-held weights and full framing; measured-shoe support solver retained. Loop and encoding pass. Coverage 37/304. Reverse fly prepared with fixed hinge; unverified.

- Reverse curl: front cutaway, 96 frames. Poster/top frame verify pronated grip, shaft/body separation and stable torso. Grip 0.001 mm, sampled clearance positive 0.211 mm, feet/loop/encoding pass. Coverage 38/304. Dumbbell RDL prepared with independent neutral-grip weights; unverified.

- Reverse fly: rear cutaway, 96 frames. Poster/top frame verify fixed hip hinge, soft knees, lateral dumbbell sweep and complete framing. Feet/loop/encoding pass. Coverage 39/304. Two-dumbbell row option is not registered in the motion registry: catalog Dumbbell Row specifically means bench-supported single-arm row and still needs that model.

- Dumbbell Romanian deadlift: front cutaway, 120 frames. Standing/deep-hinge PNGs reviewed, independent weights, straight arms, soft knees and close leg path pass. Feet/loop/encoding pass. Bar-specific hinge checker not applied to independent weights. Coverage 40/304. Cross-body hammer curl prepared; unverified.

- Cross-body hammer curl: front cutaway, 144 frames. Both cross-body contractions reviewed in PNGs; neutral grips, held weights and stable torso pass. Feet/loop/encoding pass. Coverage 41/304. Zottman curl prepared with top grip rotation and pronated eccentric; unverified.

- Zottman curl: front cutaway, 120 frames. Supinated top, rotated top and pronated lowering frames reviewed; stable torso/held weights pass. Feet/loop/encoding pass. Coverage 42/304. Underhand barbell row prepared; unverified.

- Underhand barbell row: rear cutaway, 96 frames. Extended/contracted PNGs reviewed; supinated grip, fixed hinge and full bar framing pass. Grip 0.288 mm, feet/loop/encoding pass. Coverage 43/304. Incline dumbbell curl prepared; unverified.

- Incline dumbbell curl: front cutaway, 96 frames. Bottom/top PNGs reviewed: 45-degree supported torso, planted feet, hanging upper arms and supinated curl pass. Feet/loop/encoding pass. Coverage 44/304. Upright row and dumbbell upright row prepared; unverified.

- Upright row first render rejected for shaft/chest overlap at top. Revised path forward and slightly lower, enabled shaft clearance; rerender pending. Latest app checks: lint, types, 49 tests pass.

- Upright row revised render accepted: shaft clears torso, elbows finish near shoulder height. Front 96 frames; top PNG and prior bottom reviewed. Grip 0.270 mm, sampled clearance 7.684 mm, feet/loop/encoding pass. Coverage 45/304. Cable curl prepared; unverified.

- Dumbbell upright row: front cutaway, 96 frames. Bottom/top PNGs reviewed; independent weights, wrist contact, elbow-led path and full framing pass. Feet/loop/encoding pass. Coverage 46/304.

- Cable curl first render rejected: front tower upright occludes an arm and low cable turn lacks pulley geometry. Added pulley/axle supports; rerender from rear pending. Floor/barbell and dumbbell press models prepared on floor mat with reduced depth; unverified.

- Cable curl revised rear render accepted: visible low/high pulleys and axle supports, unobstructed near arm and cable path. 96 frames, grip 0.001 mm, sampled clearance 8.341 mm, feet/loop/encoding pass. Coverage 47/304. Stiff-leg deadlift prepared with straighter knees; unverified.

- Floor press first render held unregistered: replaced provisional depth offset with posed-skin elbow surface calibration to mat top (52 mm), widened mat to support both upper arms. Rerender pending.

- Floor press revised render accepted: front 96 frames. Bottom elbow skin fitted to 52 mm mat surface (bar bottom 0.407649 m); bottom contact and prior lockout inspected. Supported torso, feet and full framing pass. Grip 0.297 mm, sampled clearance 59.361 mm, loop/encoding pass. Coverage 48/304.

- Dumbbell floor press: front 96 frames. Bottom elbow skin fitted to mat (hand height 0.411412 m); bottom/lockout PNGs reviewed, held weights, supported torso and framing pass. Feet/loop/encoding pass. Coverage 49/304.

- Stiff-leg deadlift: front 120 frames. Standing/hinged PNGs reviewed with nearly straight knees and straight arms; feet fixed. Grip 0.002 mm, minimum sampled shaft clearance 20.511 mm, elbows 180 degrees, vertical bar path/loop/encoding pass. Coverage 50/304. Smith flat/incline bench prepared with rails and sliding collars; unverified.

- Smith bench first render rejected: excessive rail inclination inherited from free-bar path. Revised Smith path to vertical and recalibrated reachable lockout height; added lower rail brackets. Rerender pending.

- Smith rerender caught a guide endpoint coordinate bug: lockout.x is a hand offset, not rail centre. Removed that offset so both guides are vertical and collars track them; second rerender pending. Leg extension prepared with connected handles, roller/pivot/load plate; unverified.

- Smith machine bench press corrected render accepted: vertical rails, connected lower brackets and tracked sliding collars. Bottom/top PNGs reviewed. Front 96 frames, grip 0.291 mm, sampled clearance 3.044 mm, feet/loop/encoding pass. Coverage 51/304. Cable upright row prepared; unverified.

- Smith machine incline press: front 96 frames. Poster/top frame verify 30-degree bench, vertical rails/collar contact, supported torso and full framing. Grip 0.267 mm, sampled clearance 3.947 mm, feet/loop/encoding pass. Coverage 52/304. Smith shoulder press prepared with fixed vertical path; unverified.

- Leg extension first render held unregistered: roller/lever motion reviewed, but thigh seat support too short. Added full thigh pad; rerender pending.

- Leg extension wider pad intersects thighs at guessed height; replaced with skin-ray-fitted underside support. Rerender pending; remains unregistered.

- Leg extension revised render accepted: thigh pad fitted to posed underside at 0.416065 m, connected handles, ankle roller/load arm and plate. Bottom/top PNGs reviewed, knee extension and support pass. Front 96 frames, loop/encoding pass. Coverage 53/304. Lying leg raise prepared on extended mat; unverified.

- Cable upright row: rear 96 frames. Poster/top frame verify low pulley/load path, elbow-led lift and stable torso. Grip 0.270 mm, clearance 7.684 mm, feet/loop/encoding pass. Coverage 54/304. Close-grip and reverse-grip pulldowns prepared with calibrated grip widths/palm orientation; unverified.

Repair follow-up: source fixes landed locally, but assets and independent review remain pending. Coverage stays 54/304; this follow-up clears 0/29. See [incomplete follow-up](AUDIT-FOLLOWUP-2026-11-17.md).
