#!/usr/bin/env python3
"""
Generates cross-platform Bloub avatar data tables and shared test vectors from a
single analytical source of truth (based on jeremy-prt/bloub, MIT license).

Outputs:
  - app/src/bloubData.ts
  - ios/HonkKit/Sources/HonkKit/BloubData.swift
  - android/core/src/main/kotlin/dev/evumi/honk/core/BloubData.kt
  - app/src/bloub.vector.json

Pass `--check` to verify all generated files are current without writing (CI runs this).
"""
import json
import math
import pathlib
import sys

TAU = math.tau
SAMPLES = 64
ANGLES = [i / SAMPLES * TAU for i in range(SAMPLES)]
COS_A = [math.cos(a) for a in ANGLES]
SIN_A = [math.sin(a) for a in ANGLES]

# Resting gaze wander bounds (degrees), matching the live animation engine.
WANDER_YAW = 7.1
WANDER_PITCH = 5.5
FIT_MARGIN = 0.035
EYE_RING_SAMPLES = 16


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def normalize(radii: list[float], peak_target: float = 1.0) -> list[float]:
    peak = max(radii)
    if peak <= 0:
        return radii
    k = peak_target / peak
    return [r * k for r in radii]


def max_profiles(*profiles: list[float]) -> list[float]:
    return [max(p[i] for p in profiles) for i in range(SAMPLES)]


def profile_from_polygon(pts: list[tuple[float, float]], ox: float = 0.0, oy: float = 0.0) -> list[float]:
    n = len(pts)
    out = [0.0] * SAMPLES
    for a in range(SAMPLES):
        dx = COS_A[a]
        dy = SIN_A[a]
        best = 0.0
        for i in range(n):
            ax, ay = pts[i]
            bx, by = pts[(i + 1) % n]
            ex = bx - ax
            ey = by - ay
            det = dx * ey - dy * ex
            if abs(det) < 1e-9:
                continue
            px = ax - ox
            py = ay - oy
            t = (px * ey - py * ex) / det
            u = (px * dy - py * dx) / det
            if t > best and 0.0 <= u <= 1.0:
                best = t
        out[a] = best
    return out


def rect_profile(x0: float, y0: float, x1: float, y1: float) -> list[float]:
    return profile_from_polygon([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])


def hull_of_circles(x1: float, y1: float, r1: float, x2: float, y2: float, r2: float, steps: int = 96) -> list[tuple[float, float]]:
    dx = x2 - x1
    dy = y2 - y1
    dist = math.hypot(dx, dy) or 1e-6
    base = math.atan2(dy, dx)
    spread = math.acos(clamp((r1 - r2) / dist, -1.0, 1.0))
    half = steps // 2
    pts = []
    for i in range(half + 1):
        ang = base + spread + (TAU - 2 * spread) * i / half
        pts.append((x1 + math.cos(ang) * r1, y1 + math.sin(ang) * r1))
    for i in range(half + 1):
        ang = base - spread + 2 * spread * i / half
        pts.append((x2 + math.cos(ang) * r2, y2 + math.sin(ang) * r2))
    return pts


def superellipse_profile(exp: float, sx: float = 1.0, sy: float = 1.0) -> list[float]:
    return [
        (abs(COS_A[i] / sx) ** exp + abs(SIN_A[i] / sy) ** exp) ** (-1.0 / exp)
        for i in range(SAMPLES)
    ]


def union_of_circles_profile(circles: list[tuple[float, float, float]]) -> list[float]:
    out = [0.0] * SAMPLES
    for i in range(SAMPLES):
        dx = COS_A[i]
        dy = SIN_A[i]
        best = 0.0
        for cx, cy, r in circles:
            proj = dx * cx + dy * cy
            disc = proj * proj - (cx * cx + cy * cy - r * r)
            if disc < 0:
                continue
            hit = proj + math.sqrt(disc)
            if hit > best:
                best = hit
        out[i] = best
    return out


def rounded_polygon(verts: list[tuple[float, float]], corner_r: float, arc_steps: int = 10) -> list[tuple[float, float]]:
    n = len(verts)

    def edge_normal(p0: tuple[float, float], p1: tuple[float, float]) -> float:
        ex = p1[0] - p0[0]
        ey = p1[1] - p0[1]
        length = math.hypot(ex, ey) or 1.0
        return math.atan2(-ex / length, ey / length)

    pts = []
    for i in range(n):
        prev_v = verts[(i - 1) % n]
        cur_v = verts[i]
        next_v = verts[(i + 1) % n]
        a0 = edge_normal(prev_v, cur_v)
        da = edge_normal(cur_v, next_v) - a0
        while da > math.pi:
            da -= TAU
        while da < -math.pi:
            da += TAU
        for j in range(arc_steps + 1):
            ang = a0 + da * j / arc_steps
            pts.append((cur_v[0] + math.cos(ang) * corner_r, cur_v[1] + math.sin(ang) * corner_r))
    return pts


def regular_polygon_profile(sides: int, radius: float, corner_r: float, rot_deg: float = 0.0) -> list[float]:
    rot = math.radians(rot_deg)
    verts = [
        (math.cos(rot + i / sides * TAU) * (radius - corner_r), math.sin(rot + i / sides * TAU) * (radius - corner_r))
        for i in range(sides)
    ]
    return profile_from_polygon(rounded_polygon(verts, corner_r))


def arc_lobes(count: int, span: float, y: float, r: float, arch: float = 0.0) -> list[tuple[float, float, float]]:
    out = []
    for i in range(count):
        s = i / (count - 1) * 2.0 - 1.0
        out.append((s * span, y - arch * s * s, r))
    return out


def build_shapes() -> list[tuple[str, list[float]]]:
    pebble = normalize(
        [1.0 + 0.075 * math.cos(2 * a + 0.5) + 0.035 * math.cos(3 * a + 2.1) for a in ANGLES],
        1.02,
    )
    cloud = normalize(
        union_of_circles_profile([
            (-0.44, 0.2, 0.54),
            (0.46, 0.2, 0.5),
            (0.02, 0.3, 0.6),
            (-0.24, -0.3, 0.48),
            (0.3, -0.24, 0.44),
        ]),
        1.02,
    )
    droplet = normalize(profile_from_polygon(hull_of_circles(0, 0.28, 0.66, 0, -0.96, 0.05)), 1.04)
    capsule = profile_from_polygon(hull_of_circles(-0.42, 0, 0.62, 0.42, 0, 0.62))
    ghost = normalize(
        max_profiles(
            union_of_circles_profile([(0, -0.12, 0.8)]),
            rect_profile(-0.8, -0.12, 0.8, 0.62),
            union_of_circles_profile(arc_lobes(3, 0.54, 0.66, 0.27)),
        ),
        1.1,
    )
    jelly_dome = [
        (math.cos(math.pi + i / 40 * math.pi) * 0.9, math.sin(math.pi + i / 40 * math.pi) * 0.86 + 0.18)
        for i in range(41)
    ]
    jellyfish = normalize(
        max_profiles(
            profile_from_polygon(jelly_dome),
            rect_profile(-0.9, 0.0, 0.9, 0.3),
            union_of_circles_profile(arc_lobes(6, 0.72, 0.38, 0.17, 0.08)),
        ),
        1.1,
    )
    octopus = normalize(
        max_profiles(
            union_of_circles_profile([(0, -0.18, 0.78)]),
            rect_profile(-0.66, -0.1, 0.66, 0.5),
            union_of_circles_profile(arc_lobes(4, 0.78, 0.6, 0.22, 0.16)),
        ),
        1.1,
    )
    # Ordered so the first 10 form the curated 2x5 picker grid in NewBot.
    return [
        ("ghost", ghost),
        ("circle", [1.0] * SAMPLES),
        ("cloud", cloud),
        ("squircle", normalize(superellipse_profile(4.2), 1.15)),
        ("pebble", pebble),
        ("triangle", regular_polygon_profile(3, 1.12, 0.34, -90)),
        ("hexagon", regular_polygon_profile(6, 1.04, 0.26, 0)),
        ("droplet", droplet),
        ("jellyfish", jellyfish),
        ("octopus", octopus),
        ("capsule", capsule),
        ("square", regular_polygon_profile(4, 1.2, 0.24, 45)),
        ("diamond", regular_polygon_profile(4, 1.14, 0.3, -90)),
        ("pentagon", regular_polygon_profile(5, 1.08, 0.28, -90)),
    ]


# 16 resting expressions: (id, yaw, pitch, roll, split, (w0,h0,tilt0,open0), (w1,h1,tilt1,open1)).
# The first 10 form the curated 2x5 expression grid in NewBot.
EXPRESSIONS = [
    ("curious", 16.0, -9.0, -15.0, 16.5, (0.24, 0.46, -8.0, 1.0), (0.2, 0.38, -8.0, 1.0)),
    ("neutral", 28.49, 28.62, -13.0, 15.46, (0.186, 0.412, 0.0, 1.0), (0.186, 0.412, 0.0, 1.0)),
    ("happy", 5.0, 9.0, 0.0, 17.0, (0.27, 0.17, 14.0, 1.0), (0.27, 0.17, -14.0, 1.0)),
    ("attentive", 4.0, 5.0, -4.0, 16.0, (0.21, 0.44, 0.0, 1.0), (0.21, 0.44, 0.0, 1.0)),
    ("surprised", 3.0, -3.0, 0.0, 19.0, (0.45, 0.47, 0.0, 1.0), (0.45, 0.47, 0.0, 1.0)),
    ("excited", 6.0, -14.0, 0.0, 19.5, (0.4, 0.56, -10.0, 1.0), (0.4, 0.56, 10.0, 1.0)),
    ("wary", 12.0, 6.0, -6.0, 16.0, (0.21, 0.4, 0.0, 1.0), (0.22, 0.15, 0.0, 1.0)),
    ("confused", -14.0, 3.0, 8.0, 16.5, (0.2, 0.44, -18.0, 1.0), (0.28, 0.17, 14.0, 1.0)),
    ("angry", 3.0, 7.0, 0.0, 17.0, (0.34, 0.15, 30.0, 1.0), (0.34, 0.15, -30.0, 1.0)),
    ("sleepy", 6.0, -9.0, -3.0, 16.0, (0.2, 0.42, 0.0, 0.42), (0.2, 0.42, 0.0, 0.42)),
    ("laughing", 4.0, 14.0, 0.0, 18.0, (0.34, 0.13, 20.0, 1.0), (0.34, 0.13, -20.0, 1.0)),
    ("sad", 3.0, -13.0, 0.0, 16.0, (0.22, 0.4, -28.0, 1.0), (0.22, 0.4, 28.0, 1.0)),
    ("scared", 2.0, -20.0, 0.0, 20.5, (0.4, 0.6, 0.0, 1.0), (0.4, 0.6, 0.0, 1.0)),
    ("proud", 5.0, 17.0, 0.0, 17.0, (0.3, 0.15, 18.0, 1.0), (0.3, 0.15, -18.0, 1.0)),
    ("shy", -19.0, -14.0, -7.0, 14.0, (0.17, 0.3, 0.0, 1.0), (0.17, 0.3, 0.0, 1.0)),
    ("unimpressed", -22.0, 2.0, 0.0, 16.0, (0.3, 0.12, 0.0, 1.0), (0.3, 0.12, 0.0, 1.0)),
]

# Animated reaction poses (app-only reactions also need precomputed eyefit offsets).
REACTION_FACES = [
    ("wink", -5.37, 4.55, 6.7, 16.25, (0.236, 0.464, 0.0, 1.0), (0.447, 0.089, 0.0, 1.0)),
    ("notify", -21.94, -5.82, -12.2, 18.89, (0.505, 0.498, 0.0, 1.0), (0.505, 0.498, 0.0, 1.0)),
    ("wide", 6.92, -21.96, 11.6, 18.43, (0.356, 0.875, 0.0, 1.0), (0.356, 0.875, 0.0, 1.0)),
]


def radius_at_angle(radii: list[float], angle: float) -> float:
    n = len(radii)
    pos = ((angle / TAU) % 1.0) * n
    i = int(math.floor(pos))
    return lerp(radii[i % n], radii[(i + 1) % n], pos - i)


def rotate_pair(u: list[float], v: list[float], rad: float) -> tuple[list[float], list[float]]:
    c = math.cos(rad)
    s = math.sin(rad)
    return (
        [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
        [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
    )


def eye_alpha(depth: float) -> float:
    return clamp((depth - 0.02) / 0.1)


def eye_open_scale(open_val: float) -> float:
    return 0.06 + 0.94 * clamp(open_val)


def project_eyes(
    yaw: float,
    pitch: float,
    roll: float,
    split: float,
    eyes_cfg: tuple[tuple[float, float, float, float], tuple[float, float, float, float]],
    radii: list[float],
    scale: float = 1.0,
    rot: float = 0.0,
) -> list[dict]:
    fwd = [0.0, 0.0, 1.0]
    right = [1.0, 0.0, 0.0]
    down = [0.0, 1.0, 0.0]
    fwd, right = rotate_pair(fwd, right, math.radians(yaw))
    down, fwd = rotate_pair(down, fwd, math.radians(pitch))
    right, down = rotate_pair(right, down, math.radians(roll))

    step = TAU / len(radii)
    poses = []
    span_sum = 0.0
    for idx, side in enumerate((-1.0, 1.0)):
        pos, tangent_x = rotate_pair(fwd, right, math.radians(split * side))
        w, h, tilt_deg, open_val = eyes_cfg[idx]
        tilt = math.radians(tilt_deg)
        ct = math.cos(tilt)
        st = math.sin(tilt)
        a = tangent_x[0] * ct + down[0] * st
        b = tangent_x[1] * ct + down[1] * st
        c = -tangent_x[0] * st + down[0] * ct
        d = -tangent_x[1] * st + down[1] * ct
        ex = pos[0] * scale
        ey = pos[1] * scale
        ang = math.atan2(ey, ex) - rot
        fit = (
            radius_at_angle(radii, ang - step)
            + 2.0 * radius_at_angle(radii, ang)
            + radius_at_angle(radii, ang + step)
        ) / 4.0
        ex *= fit
        ey *= fit
        short_s = min(w, h)
        span_sum += abs(a) * (w - short_s) + abs(c) * (h - short_s) + short_s * math.hypot(a, c)
        poses.append({
            "x": ex,
            "y": ey,
            "a": a,
            "b": b,
            "c": c,
            "d": d,
            "depth": pos[2],
            "w": w,
            "h": h,
            "open": open_val,
        })

    sep_alpha = eye_alpha(min(poses[0]["depth"], poses[1]["depth"]))
    push = max(0.0, ((span_sum / 2.0 + 0.02) * scale - (poses[1]["x"] - poses[0]["x"])) / 2.0) * sep_alpha
    poses[0]["x"] -= push
    poses[1]["x"] += push
    return poses


def solve_eyefit(
    radii: list[float],
    yaw: float,
    pitch: float,
    roll: float,
    split: float,
    eyes_cfg: tuple[tuple[float, float, float, float], tuple[float, float, float, float]],
    margin: float = FIT_MARGIN,
) -> tuple[float, float]:
    pts: list[tuple[float, float]] = []
    for dy in (-WANDER_YAW, 0.0, WANDER_YAW):
        for dp in (-WANDER_PITCH, 0.0, WANDER_PITCH):
            poses = project_eyes(yaw + dy, pitch + dp, roll, split, eyes_cfg, radii, 1.0)
            for p in poses:
                if eye_alpha(p["depth"]) <= 0.0:
                    continue
                w, h = p["w"], p["h"]
                r = min(w, h) / 2.0
                hx = w / 2.0 - r
                hy = h / 2.0 - r
                for k in range(EYE_RING_SAMPLES):
                    ang = TAU * (k + 0.5) / EYE_RING_SAMPLES
                    ca = math.cos(ang)
                    sa = math.sin(ang)
                    sx = (1.0 if ca > 0 else -1.0 if ca < 0 else 0.0)
                    sy = (1.0 if sa > 0 else -1.0 if sa < 0 else 0.0)
                    lx = r * ca + sx * hx
                    ly = r * sa + sy * hy
                    pts.append((p["x"] + p["a"] * lx + p["c"] * ly, p["y"] + p["b"] * lx + p["d"] * ly))

    ox = 0.0
    oy = 0.0
    for _ in range(8):
        moved = False
        for px, py in pts:
            tx = px + ox
            ty = py + oy
            dist = math.hypot(tx, ty)
            limit = max(0.0, radius_at_angle(radii, math.atan2(ty, tx)) - margin)
            if dist > limit + 1e-5:
                shrink = (dist - limit) / dist
                ox -= tx * shrink
                oy -= ty * shrink
                moved = True
        if not moved:
            break
    return (round(ox, 4), round(oy, 4))


def fmt_num(v: float) -> str:
    s = f"{round(v, 4):.4f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


def fmt_kt(v: float) -> str:
    s = fmt_num(v)
    return f"{s}.0" if "." not in s else s


def generate_ts(shapes, expressions, offsets) -> str:
    lines = [
        "// Generated by scripts/gen-bloub-data.py. Do not edit by hand.",
        "// Analytical Bloub silhouettes, expressions, and precomputed eye-fit offsets",
        "// (adapted from jeremy-prt/bloub, MIT license).",
        "",
        "export const BLOUB_SHAPES = [",
        "  " + ", ".join(f'"{name}"' for name, _ in shapes) + ",",
        "] as const;",
        "export type BloubShapeId = (typeof BLOUB_SHAPES)[number];",
        "",
        "export const BLOUB_PLUSH_SHAPES = [",
        "  " + ", ".join(f'"{name}"' for name, _ in shapes[:10]) + ",",
        "] as const;",
        "export type BloubPlushShapeId = (typeof BLOUB_PLUSH_SHAPES)[number];",
        "",
        "export const BLOUB_EXPRESSIONS = [",
        "  " + ", ".join(f'"{e[0]}"' for e in expressions) + ",",
        "] as const;",
        "export type BloubExpressionId = (typeof BLOUB_EXPRESSIONS)[number];",
        "",
        "export interface BloubEyeSpec {",
        "  readonly w: number;",
        "  readonly h: number;",
        "  readonly tilt: number;",
        "  readonly open: number;",
        "}",
        "",
        "export interface BloubFaceSpec {",
        "  readonly yaw: number;",
        "  readonly pitch: number;",
        "  readonly roll: number;",
        "  readonly split: number;",
        "  readonly eyes: readonly [BloubEyeSpec, BloubEyeSpec];",
        "}",
        "",
        "export const BLOUB_RADII: Record<BloubShapeId, readonly number[]> = {",
    ]
    for name, radii in shapes:
        vals = ", ".join(fmt_num(r) for r in radii)
        lines.append(f'  {name}: [{vals}],')
    lines.append("};")
    lines.append("")
    lines.append("export const BLOUB_FACES: Record<BloubExpressionId, BloubFaceSpec> = {")
    for eid, yaw, pitch, roll, split, e0, e1 in expressions:
        lines.append(
            f"  {eid}: {{ yaw: {fmt_num(yaw)}, pitch: {fmt_num(pitch)}, roll: {fmt_num(roll)}, split: {fmt_num(split)}, "
            f"eyes: [{{ w: {fmt_num(e0[0])}, h: {fmt_num(e0[1])}, tilt: {fmt_num(e0[2])}, open: {fmt_num(e0[3])} }}, "
            f"{{ w: {fmt_num(e1[0])}, h: {fmt_num(e1[1])}, tilt: {fmt_num(e1[2])}, open: {fmt_num(e1[3])} }}] }},"
        )
    lines.append("};")
    lines.append("")
    lines.append("export const BLOUB_REACTIONS: Record<\"wink\" | \"notify\" | \"wide\", BloubFaceSpec> = {")
    for rid, yaw, pitch, roll, split, e0, e1 in REACTION_FACES:
        lines.append(
            f"  {rid}: {{ yaw: {fmt_num(yaw)}, pitch: {fmt_num(pitch)}, roll: {fmt_num(roll)}, split: {fmt_num(split)}, "
            f"eyes: [{{ w: {fmt_num(e0[0])}, h: {fmt_num(e0[1])}, tilt: {fmt_num(e0[2])}, open: {fmt_num(e0[3])} }}, "
            f"{{ w: {fmt_num(e1[0])}, h: {fmt_num(e1[1])}, tilt: {fmt_num(e1[2])}, open: {fmt_num(e1[3])} }}] }},"
        )
    lines.append("};")
    lines.append("")
    lines.append("/** Precomputed [offsetX, offsetY] per shape and expression/reaction id (in unit blob radii). */")
    lines.append("export const BLOUB_EYE_FIT: Record<BloubShapeId, Record<string, readonly [number, number]>> = {")
    for name, _ in shapes:
        entries = []
        for fid, (ox, oy) in offsets[name].items():
            if ox != 0.0 or oy != 0.0:
                entries.append(f"{fid}: [{fmt_num(ox)}, {fmt_num(oy)}]")
        lines.append(f"  {name}: {{ {', '.join(entries)} }},")
    lines.append("};")
    lines.append("")
    return "\n".join(lines)


def generate_swift(shapes, expressions, offsets) -> str:
    lines = [
        "// Generated by scripts/gen-bloub-data.py. Do not edit by hand.",
        "// Analytical Bloub silhouettes, expressions, and precomputed eye-fit offsets",
        "// (adapted from jeremy-prt/bloub, MIT license).",
        "",
        "import Foundation",
        "",
        "public enum BloubData {",
        "    public struct EyeSpec: Equatable, Sendable {",
        "        public let w: Double",
        "        public let h: Double",
        "        public let tilt: Double",
        "        public let open: Double",
        "    }",
        "",
        "    public struct FaceSpec: Equatable, Sendable {",
        "        public let yaw: Double",
        "        public let pitch: Double",
        "        public let roll: Double",
        "        public let split: Double",
        "        public let left: EyeSpec",
        "        public let right: EyeSpec",
        "    }",
        "",
        "    public static let shapes: [String] = [" + ", ".join(f'"{name}"' for name, _ in shapes) + "]",
        "    public static let plushShapes: Set<String> = [" + ", ".join(f'"{name}"' for name, _ in shapes[:10]) + "]",
        "    public static let expressions: [String] = [" + ", ".join(f'"{e[0]}"' for e in expressions) + "]",
        "",
        "    public static let radii: [String: [Double]] = [",
    ]
    for name, radii in shapes:
        vals = ", ".join(fmt_num(r) for r in radii)
        lines.append(f'        "{name}": [{vals}],')
    lines.append("    ]")
    lines.append("")
    lines.append("    public static let faces: [String: FaceSpec] = [")
    for eid, yaw, pitch, roll, split, e0, e1 in expressions:
        lines.append(
            f'        "{eid}": FaceSpec(yaw: {fmt_num(yaw)}, pitch: {fmt_num(pitch)}, roll: {fmt_num(roll)}, split: {fmt_num(split)}, '
            f'left: EyeSpec(w: {fmt_num(e0[0])}, h: {fmt_num(e0[1])}, tilt: {fmt_num(e0[2])}, open: {fmt_num(e0[3])}), '
            f'right: EyeSpec(w: {fmt_num(e1[0])}, h: {fmt_num(e1[1])}, tilt: {fmt_num(e1[2])}, open: {fmt_num(e1[3])})),'
        )
    lines.append("    ]")
    lines.append("")
    lines.append("    /// Non-zero (dx, dy) eye-fit offsets in unit blob radii, keyed by `<shape>:<expression>`.")
    lines.append("    public static let eyeFit: [String: (Double, Double)] = [")
    for name, _ in shapes:
        for eid, *_ in expressions:
            ox, oy = offsets[name][eid]
            if ox != 0.0 or oy != 0.0:
                lines.append(f'        "{name}:{eid}": ({fmt_num(ox)}, {fmt_num(oy)}),')
    lines.append("    ]")
    lines.append("}")
    lines.append("")
    return "\n".join(lines)


def generate_kotlin(shapes, expressions, offsets) -> str:
    lines = [
        "package dev.evumi.honk.core",
        "",
        "// Generated by scripts/gen-bloub-data.py. Do not edit by hand.",
        "// Analytical Bloub silhouettes, expressions, and precomputed eye-fit offsets",
        "// (adapted from jeremy-prt/bloub, MIT license).",
        "",
        "object BloubData {",
        "    data class EyeSpec(val w: Double, val h: Double, val tilt: Double, val open: Double)",
        "    data class FaceSpec(val yaw: Double, val pitch: Double, val roll: Double, val split: Double, val left: EyeSpec, val right: EyeSpec)",
        "",
        "    val SHAPES: Set<String> = linkedSetOf(" + ", ".join(f'"{name}"' for name, _ in shapes) + ")",
        "    val PLUSH_SHAPES: Set<String> = linkedSetOf(" + ", ".join(f'"{name}"' for name, _ in shapes[:10]) + ")",
        "    val EXPRESSIONS: Set<String> = linkedSetOf(" + ", ".join(f'"{e[0]}"' for e in expressions) + ")",
        "",
        "    val RADII: Map<String, DoubleArray> = mapOf(",
    ]
    for name, radii in shapes:
        vals = ", ".join(fmt_kt(r) for r in radii)
        lines.append(f'        "{name}" to doubleArrayOf({vals}),')
    lines.append("    )")
    lines.append("")
    lines.append("    val FACES: Map<String, FaceSpec> = mapOf(")
    for eid, yaw, pitch, roll, split, e0, e1 in expressions:
        lines.append(
            f'        "{eid}" to FaceSpec({fmt_kt(yaw)}, {fmt_kt(pitch)}, {fmt_kt(roll)}, {fmt_kt(split)}, '
            f'EyeSpec({fmt_kt(e0[0])}, {fmt_kt(e0[1])}, {fmt_kt(e0[2])}, {fmt_kt(e0[3])}), '
            f'EyeSpec({fmt_kt(e1[0])}, {fmt_kt(e1[1])}, {fmt_kt(e1[2])}, {fmt_kt(e1[3])})),'
        )
    lines.append("    )")
    lines.append("")
    lines.append("    /** Non-zero (dx, dy) eye-fit offsets in unit blob radii, keyed by `<shape>:<expression>`. */")
    lines.append("    val EYE_FIT: Map<String, Pair<Double, Double>> = mapOf(")
    for name, _ in shapes:
        for eid, *_ in expressions:
            ox, oy = offsets[name][eid]
            if ox != 0.0 or oy != 0.0:
                lines.append(f'        "{name}:{eid}" to ({fmt_kt(ox)} to {fmt_kt(oy)}),')
    lines.append("    )")
    lines.append("}")
    lines.append("")
    return "\n".join(lines)


def hex_to_rgb(h: str) -> tuple[int, int, int]:
    v = int(h[1:], 16)
    return ((v >> 16) & 255, (v >> 8) & 255, v & 255)


def bloub_colors(body_hex: str) -> tuple[str, str]:
    r, g, b = hex_to_rgb(body_hex)
    lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
    if lum > 0.82:
        return ("#2c2c2e", "#1c1c1e")
    t = 0.14
    dr = round(255 + (r - 255) * t)
    dg = round(255 + (g - 255) * t)
    db = round(255 + (b - 255) * t)
    return (f"#{dr:02x}{dg:02x}{db:02x}", "#ffffff")


def srgb_to_lin(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def lin_to_srgb(c: float) -> float:
    return c * 12.92 if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055


def plush_tint_sample(body_hex: str, gray_byte: int) -> list[int]:
    r, g, b = hex_to_rgb(body_hex)
    mid = srgb_to_lin(0.55)
    f = gray_byte / 255.0
    shade = (srgb_to_lin(f) / mid) ** 0.6
    sheen = 0.08 * (max(0.0, (f - 0.55) / 0.45) ** 2)
    out = []
    for ch in (r, g, b):
        n = min(1.0, srgb_to_lin(ch / 255.0) * shade)
        out.append(max(0, min(255, round(lin_to_srgb(n + (1.0 - n) * sheen) * 255.0))))
    return out


def generate_vectors(shapes_map, expr_map, offsets) -> str:
    cases = []
    for shape, expr, color, size in [
        ("ghost", "curious", "#6741d9", 120.0),
        ("triangle", "surprised", "#e5484d", 192.0),
        ("circle", "sleepy", "#1c1c1e", 120.0),
        ("cloud", "happy", "#f1efe9", 100.0),
    ]:
        # Re-read quantized radii so all three languages match the exact stored table.
        radii = [float(fmt_num(r)) for r in shapes_map[shape]]
        yaw, pitch, roll, split, e0, e1 = expr_map[expr]
        ox, oy = offsets[shape][expr]
        scale = size * 0.36
        cx = size / 2.0
        cy = size / 2.0
        poses = project_eyes(yaw, pitch, roll, split, (e0, e1), radii, scale)
        eyes = []
        for p in poses:
            alpha = eye_alpha(p["depth"])
            if alpha <= 0.0:
                continue
            op = eye_open_scale(p["open"])
            eyes.append({
                "a": round(p["a"], 4),
                "b": round(p["b"] * op, 4),
                "c": round(p["c"], 4),
                "d": round(p["d"] * op, 4),
                "tx": round(cx + p["x"] + ox * scale, 4),
                "ty": round(cy + p["y"] + oy * scale, 4),
                "w": round(p["w"] * scale, 4),
                "h": round(p["h"] * scale, 4),
                "alpha": round(alpha, 4),
            })
        disc, eye_col = bloub_colors(color)
        p0x = round(cx + radii[0] * scale, 4)
        p0y = round(cy, 4)
        p16x = round(cx, 4)
        p16y = round(cy + radii[16] * scale, 4)
        cases.append({
            "shape": shape,
            "expression": expr,
            "color": color,
            "size": size,
            "discColor": disc,
            "eyeColor": eye_col,
            "p0": [p0x, p0y],
            "p16": [p16x, p16y],
            "eyes": eyes,
        })
    linkage = [
        {"base": "curious", "level": "active", "silenced": False, "expected": "curious"},
        {"base": "curious", "level": "timeSensitive", "silenced": False, "expected": "surprised"},
        {"base": "curious", "level": "timeSensitive", "silenced": True, "expected": "sleepy"},
        {"base": "happy", "level": "passive", "silenced": False, "expected": "sleepy"},
        {"base": "happy", "level": "active", "silenced": True, "expected": "sleepy"},
        {"base": "neutral", "level": "", "silenced": False, "expected": "neutral"},
    ]
    tint = [
        {"color": color, "gray": gray, "rgb": plush_tint_sample(color, gray)}
        for color in ("#6741d9", "#f08a24", "#1c1c1e")
        for gray in (0, 64, 140, 224)
    ]
    return json.dumps({"cases": cases, "linkage": linkage, "tint": tint}, indent=2) + "\n"


def main() -> None:
    root = pathlib.Path(__file__).resolve().parent.parent
    shapes = build_shapes()
    shapes_map = {name: radii for name, radii in shapes}
    expr_map = {e[0]: e[1:] for e in EXPRESSIONS}

    all_faces = list(EXPRESSIONS) + list(REACTION_FACES)
    offsets: dict[str, dict[str, tuple[float, float]]] = {}
    for name, radii in shapes:
        q_radii = [float(fmt_num(r)) for r in radii]
        offsets[name] = {}
        for fid, yaw, pitch, roll, split, e0, e1 in all_faces:
            offsets[name][fid] = solve_eyefit(q_radii, yaw, pitch, roll, split, (e0, e1))

    targets = [
        (root / "app/src/bloubData.ts", generate_ts(shapes, EXPRESSIONS, offsets)),
        (root / "ios/HonkKit/Sources/HonkKit/BloubData.swift", generate_swift(shapes, EXPRESSIONS, offsets)),
        (root / "android/core/src/main/kotlin/dev/evumi/honk/core/BloubData.kt", generate_kotlin(shapes, EXPRESSIONS, offsets)),
        (root / "app/src/bloub.vector.json", generate_vectors(shapes_map, expr_map, offsets)),
    ]

    check = "--check" in sys.argv
    for path, content in targets:
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != content:
                sys.exit(f"gen-bloub-data: {path.relative_to(root)} is out of date; run `python3 scripts/gen-bloub-data.py`")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
            print(f"wrote {path.relative_to(root)} ({len(content)} B)")

    # Keep the 10 original plush PNGs in sync across app, iOS HonkKit, and Android :core.
    plush_src = root / "app/src/plush"
    plush_mirrors = [
        root / "ios/HonkKit/Sources/HonkKit/Resources/Plush",
        root / "android/core/src/main/resources/plush",
    ]
    for name, _ in shapes[:10]:
        src_file = plush_src / f"{name}.png"
        if not src_file.exists():
            sys.exit(f"gen-bloub-data: missing plush texture {src_file.relative_to(root)}")
        raw = src_file.read_bytes()
        for dst_dir in plush_mirrors:
            dst_file = dst_dir / f"{name}.png"
            if check:
                if not dst_file.exists() or dst_file.read_bytes() != raw:
                    sys.exit(f"gen-bloub-data: {dst_file.relative_to(root)} differs from {src_file.relative_to(root)}; run `python3 scripts/gen-bloub-data.py`")
            else:
                dst_dir.mkdir(parents=True, exist_ok=True)
                if not dst_file.exists() or dst_file.read_bytes() != raw:
                    dst_file.write_bytes(raw)
                    print(f"synced {dst_file.relative_to(root)} ({len(raw)} B)")


if __name__ == "__main__":
    main()
