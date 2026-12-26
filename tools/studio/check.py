"""Validate the articulated path, then assemble the two phases from the same sampled poses."""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from athlete import anatomy
from motion import HUMERUS, LOWER, SHIN, STEPS, THIGH, pose, timeline

lift, folder = sys.argv[sys.argv.index("--") + 1 :]
folder = Path(folder)
feet = []
loads = []
clearance = []
norm = np.linalg.norm
for i in range(STEPS[lift] + 1):
    assert (folder / f"{i:03}.png").stat().st_size > 0
    state = pose(lift, i / STEPS[lift])
    hip, u, f, bar, joints, p = state
    feet.append([limb[3] for limb in joints])
    loads.append(bar)
    for out, socket, knee, ankle, shoulder, elbow, hand in joints:
        lengths = [norm(socket - knee), norm(knee - ankle), norm(shoulder - elbow), norm(hand - elbow)]
        np.testing.assert_allclose(lengths, [THIGH, SHIN, HUMERUS, LOWER], atol=1e-6)
        assert norm(hand[1:] - bar[1:]) < 1e-7
        if lift == "deadlift":
            assert abs(norm(shoulder - hand) - HUMERUS - LOWER) < 1e-6
            assert abs(hand[0]) > abs(knee[0])
    # Both sides are symmetric. Exclude the intended hand contact.
    volumes = anatomy(lift, state)
    for volume in volumes[1:3] if lift == "deadlift" else volumes[:1]:
        vertices = volume.build(0.0055 if lift == "deadlift" else 0.0047)[0][:, :3]
        points = vertices[np.abs(vertices[:, 0]) < 0.207]
        clearance.append(norm(points[:, 1:] - bar[1:], axis=1).min() - 0.0145)
assert np.ptp(feet, axis=0).max() < 1e-7
assert min(clearance) > -0.002, min(clearance)
assert min(clearance) < 0.009, min(clearance)
if lift == "deadlift":
    assert abs(loads[0][2] - 0.225) < 1e-7 and np.ptp(loads, axis=0)[1] < 1e-7
if lift == "squat":
    assert hip[2] <= joints[0][2][2]
sequence = timeline(lift)
assert sequence[0] == sequence[-1] and set(sequence) == set(range(STEPS[lift] + 1))
dest = folder / "rep"
dest.mkdir(exist_ok=True)
for target in dest.glob("*.png"):
    if target.is_symlink():
        target.unlink()
for i, source in enumerate(sequence):
    (dest / f"{i:03}.png").symlink_to(f"../{source:03}.png")
print(f"{lift} passed, {len(sequence)} frames, minimum shaft clearance {min(clearance) * 1000:.2f} mm")
