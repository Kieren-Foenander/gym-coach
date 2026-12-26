"""Muscle bellies and bony landmarks in the local frames of the moving skeleton."""

import ctypes as c
import os

import numpy as np
from motion import X, Y, Z, unit

lib = c.CDLL(os.environ["STUDIO_SURFACE"])
ptr = c.c_void_p
lib.surface.argtypes = [
    ptr,
    c.c_int,
    c.c_float,
    c.POINTER(ptr),
    c.POINTER(c.c_int),
    c.POINTER(ptr),
    c.POINTER(c.c_int),
]
lib.surface.restype = None


class Tissue:
    def __init__(self):
        self.rows = []

    def add(self, centre, radii, axes=(X, Y, Z), blend=0.014, work=0):
        self.rows.append([*centre, *axes[0], *axes[1], *axes[2], *radii, blend, work])

    def span(self, a, b, width, depth, guide, blend=0.014, work=0):
        axis = unit(b - a)
        side = unit(np.cross(guide, axis))
        self.add(
            (a + b) * 0.5,
            (width, depth, np.linalg.norm(a - b) * 0.5),
            (side, np.cross(axis, side), axis),
            blend,
            work,
        )

    def build(self, step):
        data = np.ascontiguousarray(self.rows, dtype=np.float32)
        v, q = ptr(), ptr()
        nv, nq = c.c_int(), c.c_int()
        lib.surface(data.ctypes.data, len(data), step, c.byref(v), c.byref(nv), c.byref(q), c.byref(nq))
        vertices = (
            np.ctypeslib.as_array((c.c_float * (nv.value * 4)).from_address(v.value)).reshape(-1, 4).copy()
        )
        faces = (
            np.ctypeslib.as_array((c.c_int * (nq.value * 4)).from_address(q.value)).reshape(-1, 4).copy()
        )
        return vertices, faces


def anatomy(lift, state):
    hip, u, f, _bar, joints, p = state
    bench = lift == "bench-press"
    dead = lift == "deadlift"
    chest = 1 if bench else 0
    back = 0.48 if dead else 0
    glute = 0 if bench else 1
    quad = 0 if bench else 0.55 if dead else 1
    ham = 0.92 if dead else 0
    skin, kit = Tissue(), Tissue()
    axes = X, f, u

    def centre(h, d=0):
        return hip + u * h + f * (d + (0.031 * np.sin(h * 5.2) if bench else 0))

    # Pelvic girdle, diaphragm, ribcage and cervical column.
    skin.add(centre(0.137), (0.154, 0.113, 0.185), axes)
    skin.add(centre(0.304), (0.161, 0.12, 0.22), axes, 0.033)
    skin.add(centre(0.433), (0.202, 0.135, 0.183), axes, 0.027)
    skin.add(centre(0.535), (0.218, 0.116, 0.101), axes, 0.035)
    skin.add(centre(0.652, 0.002), (0.081, 0.083, 0.139), axes, 0.027)
    kit.add(centre(0.003, -0.012), (0.191, 0.139, 0.152), axes)
    kit.add(centre(0.067), (0.173, 0.13, 0.099), axes, 0.028)
    legs = []
    for out, socket, knee, ankle, shoulder, elbow, hand in joints:

        def at(x, h, d=0, out=out):
            return centre(h, d) + out * x

        # Traps to acromion, posterior delts, lats, lumbar columns.
        skin.span(at(0.017, 0.685, -0.029), at(0.245, 0.558, -0.026), 0.055, 0.073, f, 0.022, back)
        skin.span(at(0.076, 0.625, -0.082), at(0.079, 0.295, -0.083), 0.086, 0.055, f, 0.021, back)
        skin.span(at(0.176, 0.543, -0.038), at(0.087, 0.195, -0.056), 0.082, 0.077, f, 0.019, back)
        skin.span(at(0.045, 0.44, -0.092), at(0.044, 0.079, -0.093), 0.046, 0.038, f, 0.015, 0.55 * glute)
        skin.add(at(0.147, 0.486, -0.088), (0.084, 0.049, 0.092), axes, 0.022, back)
        # Pectoral fan and clavicular head. Shortening increases thickness.
        squeeze = p if bench else 0
        skin.add(
            at(0.098 - 0.006 * squeeze, 0.484, 0.104),
            (0.105, 0.045 + 0.009 * squeeze, 0.082),
            axes,
            0.022,
            chest,
        )
        skin.span(at(0.018, 0.526, 0.115), at(0.224, 0.553, 0.045), 0.047, 0.039, f, 0.018, chest)
        skin.span(at(0.014, 0.577, 0.108), at(0.197, 0.591, 0.038), 0.012, 0.015, f, 0.009)
        skin.add(at(0.133, 0.256, 0.032), (0.042, 0.075, 0.119), axes, 0.018)
        for h, w, d in [
            (0.165, 0.046, 0.104),
            (0.231, 0.048, 0.115),
            (0.298, 0.049, 0.123),
            (0.364, 0.052, 0.133),
        ]:
            skin.add(at(w * 0.96, h, d - 0.005), (w, 0.018, 0.046), axes, 0.017)
        for j in range(3):
            skin.span(
                at(0.106, 0.319 + j * 0.035, 0.098),
                at(0.176, 0.38 + j * 0.034, 0.045),
                0.023,
                0.026,
                f,
                0.013,
            )
        # Shoulder cap, upper arm and brachioradialis. Bend plane follows the load.
        arm = unit(elbow - shoulder)
        fore = unit(hand - elbow)
        guide = f if abs(arm @ f) < 0.94 else u
        bend = unit(guide - arm * (guide @ arm))
        if bench:
            bend = unit(Z - arm * (Z @ arm) + 0.01 * Y)
        skin.add(shoulder + 0.025 * arm, (0.089, 0.09, 0.091), axes, 0.027, 0.46 * chest)
        skin.span(
            shoulder - 0.045 * arm + 0.028 * out,
            shoulder + 0.15 * arm + 0.035 * out,
            0.07,
            0.072,
            bend,
            0.021,
            0.47 * chest,
        )
        skin.span(shoulder, elbow + 0.035 * arm, 0.058, 0.058, bend, 0.021)
        skin.span(
            shoulder + 0.066 * arm + 0.024 * bend,
            elbow - 0.025 * arm + 0.027 * bend,
            0.056,
            0.049,
            bend,
            0.014,
        )
        skin.span(
            shoulder + 0.03 * arm - 0.033 * bend,
            elbow - 0.007 * arm - 0.021 * bend,
            0.062,
            0.05 + 0.009 * squeeze,
            bend,
            0.014,
            0.67 * chest,
        )
        skin.add(elbow, (0.049, 0.046, 0.047), axes, 0.015)
        wrist = hand - 0.076 * fore
        lateral = unit(out - fore * (out @ fore))
        skin.span(elbow - 0.031 * fore, wrist + 0.055 * fore, 0.048, 0.047, lateral, 0.017, 0.32 * dead)
        skin.span(
            elbow - 0.023 * fore + 0.023 * lateral,
            wrist - 0.05 * fore + 0.011 * lateral,
            0.054,
            0.039,
            lateral,
            0.013,
            0.37 * dead,
        )
        skin.span(elbow + 0.072 * fore, wrist + 0.037 * fore, 0.035, 0.036, lateral, 0.014, 0.3 * dead)
        skin.add(wrist, (0.038, 0.033, 0.034), axes, 0.017)
        # Shorts follow the pelvis and upper femur. Cloth and skin are separate shells.
        thigh = unit(knee - socket)
        shin = unit(ankle - knee)
        ahead = unit(Y + out * (0.38 if lift == "squat" else 0.1))
        a = unit(ahead - thigh * (ahead @ thigh))
        b = unit(ahead - shin * (ahead @ shin))
        kit.add(at(0.085, 0.001, -0.072), (0.111, 0.098 + 0.006 * glute * p, 0.137), axes, 0.024, glute)
        kit.span(socket - 0.084 * thigh, socket + 0.287 * thigh, 0.117, 0.128, a, 0.026, quad * 0.76)
        leg = Tissue()
        leg.span(socket - 0.035 * thigh, knee + 0.053 * thigh, 0.095, 0.097, a, 0.015, quad * 0.45)
        leg.span(
            socket + 0.056 * thigh + 0.054 * a,
            knee + 0.001 * thigh + 0.025 * a,
            0.079,
            0.049 + 0.009 * quad * p,
            a,
            0.014,
            quad,
        )
        leg.span(
            socket + 0.071 * thigh + 0.046 * out,
            knee - 0.036 * thigh + 0.023 * out,
            0.064,
            0.078,
            a,
            0.014,
            quad,
        )
        leg.span(
            socket + 0.16 * thigh - 0.025 * out + 0.025 * a,
            knee - 0.013 * thigh - 0.04 * out + 0.02 * a,
            0.047,
            0.063,
            a,
            0.011,
            quad,
        )
        leg.span(
            socket - 0.018 * thigh - 0.049 * a,
            knee - 0.021 * thigh - 0.028 * a,
            0.081,
            0.062,
            a,
            0.014,
            ham,
        )
        leg.add(knee, (0.059, 0.06, 0.069), axes, 0.017)
        leg.add(knee + 0.041 * b, (0.043, 0.027, 0.044), axes, 0.011)
        leg.span(knee - 0.086 * shin, ankle + 0.032 * shin, 0.052, 0.058, b, 0.016)
        leg.span(knee - 0.001 * shin - 0.023 * b, ankle - 0.071 * shin - 0.026 * b, 0.068, 0.067, b, 0.013)
        leg.span(
            knee + 0.042 * shin - 0.033 * b - 0.018 * out,
            ankle - 0.168 * shin - 0.04 * b - 0.021 * out,
            0.05,
            0.052,
            b,
            0.012,
        )
        leg.span(knee + 0.16 * shin, ankle + 0.045 * shin, 0.036, 0.037, b, 0.012)
        legs.append(leg)
    return skin, kit, *legs
