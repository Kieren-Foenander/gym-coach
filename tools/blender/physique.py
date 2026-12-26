"""Post-fit sculpt in atlas metres. Keep joint centres, hands and shoes fixed."""
import numpy as np


def sculpt(points, arm):
    """Blend radial limb profiles and paired muscle bellies across the shoulder girdle."""
    x, y, z = points.T
    side, u = np.sign(x), np.abs(x)

    def bell(distance, width):
        return np.exp(-np.square(distance / width))

    def profile(*samples):
        height, value = zip(*samples)
        return np.interp(z, height, value)

    # Forearm, elbow, upper arm and shoulder. Offset the outer deltoid
    # separately so a thicker arm still clears the ribs in adduction.
    radius = profile((.87, 0), (.96, .25), (1.02, .34), (1.10, .13), (1.17, .44),
                     (1.24, .56), (1.30, .37), (1.37, .48), (1.46, 0))
    axis = profile((.86, .26), (1.10, .223), (1.25, .19), (1.40, .18))
    depth = profile((.86, -.015), (1.1, .031), (1.35, .038))
    cap = bell(z - 1.36, .085) * np.clip((u - .12) / .07, 0, 1)
    arm_x = (u - axis) * radius + .016 * bell(z - 1.24, .14) + .015 * cap
    arm_y = (y - depth) * radius + .009 * np.tanh((y - depth) * 50) * bell(z - 1.225, .065)

    # Taper into the waist. Separate the pecs at the sternum and
    # the rectus abdominis along the linea alba.
    lat = bell(z - 1.255, .125)
    trunk_x = u * (.17 * lat - .045 * bell(z - 1.04, .085)) + .014 * cap
    front = np.clip(-y / .055, 0, 1)
    pec = np.exp(-((u - .083) / .085) ** 4 - ((z - 1.31) / .077) ** 4) * (1 - bell(u, .018))
    abs_relief = sum(bell(z - h, .026) for h in (1.006, 1.067, 1.128, 1.189))
    trunk_y = (.023 * lat * np.clip(y / .09, 0, 1)
               - front * (.026 * pec + .019 * abs_relief * bell(u - .041, .034)))
    trunk_y += .022 * bell(z - .847, .082) * np.clip(y / .085, 0, 1)

    # Add most of the thigh width laterally, preserving the inner seam.
    leg = profile((.12, 0), (.29, .29), (.34, .30), (.44, .04), (.54, .24),
                  (.65, .36), (.74, .30), (.81, .12), (.91, 0))
    trunk_x += (u - .075) * leg * np.clip(u / .075, 0, 1)
    trunk_y += (y - profile((.3, .04), (.44, .03), (.65, .01))) * leg
    return np.column_stack((side * (arm * arm_x + (1 - arm) * trunk_x),
                            arm * arm_y + (1 - arm) * trunk_y, .023 * cap))


def highlight(material):
    """Use the atlas projection on opaque skin and fabric, retaining shading and texture."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
    base = shader.inputs["Base Color"]
    mask = nodes.new("ShaderNodeAttribute")
    mask.attribute_name = "activation"
    mix = nodes.new("ShaderNodeMixRGB")
    links.new(mask.outputs["Fac"], mix.inputs[0])
    if base.links:
        tone = nodes.new("ShaderNodeMixRGB")
        tone.blend_type = "MULTIPLY"
        tone.inputs[0].default_value = 1
        tone.inputs[2].default_value = (.79, .63, .54, 1)
        links.new(base.links[0].from_socket, tone.inputs[1])
        links.new(tone.outputs[0], mix.inputs[1])
    else:
        mix.inputs[1].default_value = base.default_value
    mix.inputs[2].default_value = (.63, .032, .009, 1)
    links.new(mix.outputs[0], base)
    glow = nodes.new("ShaderNodeValue")
    glow.name = "Glow"
    strength = nodes.new("ShaderNodeMath")
    strength.operation = "MULTIPLY"
    links.new(glow.outputs[0], strength.inputs[0])
    links.new(mask.outputs["Fac"], strength.inputs[1])
    shader.inputs["Emission Color"].default_value = (.115, .009, .002, 1)
    links.new(strength.outputs[0], shader.inputs["Emission Strength"])
