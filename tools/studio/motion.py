"""World metres. +Y points toward the toes. All grip targets are shaft centres."""

from math import cos, pi, radians, sin, sqrt

import numpy as np

X, Y, Z = np.eye(3)
THIGH, SHIN, SPINE = 0.465, 0.438, 0.595
HUMERUS, LOWER = 0.335, 0.365
STEPS = {"squat": 42, "deadlift": 47, "bench-press": 39}


def unit(v):
    return v / np.linalg.norm(v)


def hinge(a, b, l1, l2, pole):
    axis = unit(b - a)
    d = np.linalg.norm(b - a)
    if not abs(l1 - l2) < d <= l1 + l2 + 1e-6:
        raise ValueError(f"Unreachable limb: {d} vs {l1 + l2}")
    along = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
    return a + axis * along + unit(pole - axis * np.dot(axis, pole)) * sqrt(max(0, l1 * l1 - along * along))


def ease(t):
    return 0.5 - 0.5 * cos(pi * max(0, min(1, t)))


def pose(lift, t):
    squat = lift == "squat"
    bench = lift == "bench-press"
    if squat:
        p = 1 - ease(t)
        tilt = radians(39 - 29 * p)
        width = 0.208
    elif bench:
        p = ease(t)
        tilt = -pi / 2
        width = 0.295
    else:
        p = ease(t)
        tilt = radians(68) * (1 - p**1.55)
        width = 0.125
    up = Z * cos(tilt) + Y * sin(tilt)
    front = Y * cos(tilt) - Z * sin(tilt)
    if squat:
        offset = 0.616 * up - 0.122 * front
        hip = (0.044 - offset[1]) * Y + (0.474 + 0.506 * p) * Z
        bar = hip + offset
        grip = 0.404
    elif bench:
        hip = 0.56 * Z
        bar = (-0.435 - 0.143 * p**0.78) * Y + (0.737 + 0.479 * p) * Z
        grip = 0.456
    else:
        grip = 0.276
        bar = 0.149 * Y + (0.225 + 0.684 * p) * Z
        reach = sqrt((HUMERUS + LOWER) ** 2 - (grip - 0.216) ** 2)
        dy = 0.031 - 0.19 * p
        shoulder = bar + Y * dy + Z * sqrt(reach**2 - dy**2)
        hip = shoulder - up * SPINE
    shoulders = hip + SPINE * up
    joints = []
    for side in (-1, 1):
        out = X * side
        socket = hip + 0.098 * out
        ankle = 0.096 * Z + width * out + (0.47 * Y if bench else 0 * Y if squat else 0.061 * Y)
        pole = Z - 0.05 * out if bench else Y + (0.47 if squat else 0.13) * out
        knee = hinge(socket, ankle, THIGH, SHIN, pole)
        shoulder = shoulders + 0.216 * out
        hand = bar + grip * out
        elbow = hinge(
            shoulder,
            hand,
            HUMERUS,
            LOWER,
            0.98 * out + 0.55 * Y - 0.7 * Z if bench else -up - 0.27 * front + 0.25 * out,
        )
        joints.append((out, socket, knee, ankle, shoulder, elbow, hand))
    return hip, up, front, bar, joints, p


def timeline(lift):
    """One rep at 28 fps. Both directions trace the same joint path."""
    n = STEPS[lift]
    pause, reset = {"bench-press": (8, 2), "deadlift": (10, 8), "squat": (4, 8)}[lift]
    return [*range(n), *([n] * pause), *range(n, 0, -1), *([0] * reset)]
