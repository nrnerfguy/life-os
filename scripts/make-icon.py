#!/usr/bin/env python3
"""Draws the Life OS app icon. Uses only the Python standard library.

The icon is a dark rounded tile with the Life OS leaf mark: a leaf with a
rounded base, a short stem and a cut-out vein. It matches the leaf in the
sidebar, the favicon and the startup page.

Writes:
  desktop/build/icon.png   1024 x 1024
  desktop/build/icon.icns  Mac icon with all sizes (16 to 1024)
"""

import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'desktop', 'build')

BODY_TOP = (0x25, 0x2D, 0x28)
BODY_BOT = (0x0C, 0x10, 0x0E)
GREEN_TOP = (0x72, 0xDC, 0xAC)
GREEN_BOT = (0x2B, 0x8C, 0x62)

# Shapes in a 1024 x 1024 space.
BODY = (512.0, 512.0, 412.0, 412.0, 186.0)  # center x, center y, half width, half height, corner radius

# Leaf in a 24 x 24 design space. The same shape is the brand mark in the app.
LEAF_CX = 10.98  # local center of the leaf, mapped to LEAF_ORIGIN
LEAF_CY = 12.75
LEAF_ORIGIN = (512.0, 506.0)
LEAF_SCALE = 31.0
LEAF_ARC_A = (25.1, 24.9, 21.4)  # circle for the upper-left edge: center x, center y, radius
LEAF_ARC_B = (6.05, 6.03, 14.0)  # circle for the lower-right edge
LEAF_BASE = (6.9, 18.8, 1.8)  # circle that rounds the base
LEAF_BASE_BLEND = 1.4
STEM_A = (4.6, 19.6)
STEM_B = (2.7, 21.4)
STEM_HALF = 0.85
VEIN = (36.391, 36.889, 36.07, -150.8, -126.0)  # arc: center x, center y, radius, start angle, end angle
VEIN_A = (4.9, 19.3)
VEIN_B = (15.2, 7.7)
VEIN_HALF = 0.625
SHADOW_DY = 14.0
SHADOW_BLUR = 26.0
SHADOW_ALPHA = 0.34


def mix(a, b, t):
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return (
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    )


def sd_round_box(px, py, cx, cy, hx, hy, r):
    qx = abs(px - cx) - (hx - r)
    qy = abs(py - cy) - (hy - r)
    ax = qx if qx > 0.0 else 0.0
    ay = qy if qy > 0.0 else 0.0
    m = qx if qx > qy else qy
    return math.hypot(ax, ay) + (m if m < 0.0 else 0.0) - r


def sd_segment(px, py, ax, ay, bx, by):
    pax = px - ax
    pay = py - ay
    bax = bx - ax
    bay = by - ay
    h = (pax * bax + pay * bay) / (bax * bax + bay * bay)
    if h < 0.0:
        h = 0.0
    elif h > 1.0:
        h = 1.0
    return math.hypot(pax - bax * h, pay - bay * h)


def smooth_min(a, b, k):
    h = k - abs(a - b)
    if h <= 0.0:
        return a if a < b else b
    h /= k
    return (a if a < b else b) - h * h * k * 0.25


def leaf_sdf(x, y):
    # The blade is the overlap of two circles, with a rounded base and a stem.
    d_a = math.hypot(x - LEAF_ARC_A[0], y - LEAF_ARC_A[1]) - LEAF_ARC_A[2]
    d_b = math.hypot(x - LEAF_ARC_B[0], y - LEAF_ARC_B[1]) - LEAF_ARC_B[2]
    d = d_a if d_a > d_b else d_b
    base = math.hypot(x - LEAF_BASE[0], y - LEAF_BASE[1]) - LEAF_BASE[2]
    d = smooth_min(d, base, LEAF_BASE_BLEND)
    stem = sd_segment(x, y, STEM_A[0], STEM_A[1], STEM_B[0], STEM_B[1]) - STEM_HALF
    return d if d < stem else stem


def vein_sdf(x, y):
    vx, vy, radius, start_deg, end_deg = VEIN
    dx = x - vx
    dy = y - vy
    angle = math.degrees(math.atan2(dy, dx))
    if start_deg <= angle <= end_deg:
        d = abs(math.hypot(dx, dy) - radius)
    else:
        d_a = math.hypot(x - VEIN_A[0], y - VEIN_A[1])
        d_b = math.hypot(x - VEIN_B[0], y - VEIN_B[1])
        d = d_a if d_a < d_b else d_b
    return d - VEIN_HALF


def render(size):
    scale = 1024.0 / size
    buf = bytearray(size * size * 4)
    cx, cy, hx, hy, br = BODY
    origin_x, origin_y = LEAF_ORIGIN

    for y in range(size):
        py = (y + 0.5) * scale
        if py < 70.0 or py > 968.0:
            continue
        row = y * size * 4
        for x in range(size):
            px = (x + 0.5) * scale
            if px < 70.0 or px > 952.0:
                continue

            cr = cg = cb = 0.0
            a = 0.0

            # Soft shadow under the icon.
            d = sd_round_box(px, py - SHADOW_DY, cx, cy, hx, hy, br)
            t = (SHADOW_BLUR - d) / (2.0 * SHADOW_BLUR)
            if t > 0.0:
                if t > 1.0:
                    t = 1.0
                a = SHADOW_ALPHA * t * t * (3.0 - 2.0 * t)

            # Body: dark rounded square with a soft top-to-bottom gradient.
            d = sd_round_box(px, py, cx, cy, hx, hy, br)
            sa = 0.5 - d / scale
            if sa > 1.0:
                sa = 1.0
            if sa > 0.0:
                col = mix(BODY_TOP, BODY_BOT, (py - 100.0) / 824.0)
                inv = 1.0 - sa
                cr = col[0] * sa + cr * inv
                cg = col[1] * sa + cg * inv
                cb = col[2] * sa + cb * inv
                a = sa + a * inv

            # Leaf mark in the middle.
            lx = (px - origin_x) / LEAF_SCALE + LEAF_CX
            ly = (py - origin_y) / LEAF_SCALE + LEAF_CY
            d = leaf_sdf(lx, ly) * LEAF_SCALE
            sa = 0.5 - d / scale
            if sa > 1.0:
                sa = 1.0
            if sa > 0.0:
                col = mix(GREEN_TOP, GREEN_BOT, (py - 240.0) / 560.0)

                # Vein: cut out of the leaf so the dark tile shows through.
                dv = vein_sdf(lx, ly) * LEAF_SCALE
                vc = 0.5 - dv / scale
                if vc > 1.0:
                    vc = 1.0
                if vc > 0.0:
                    cut = mix(BODY_TOP, BODY_BOT, (py - 100.0) / 824.0)
                    col = (
                        col[0] + (cut[0] - col[0]) * vc,
                        col[1] + (cut[1] - col[1]) * vc,
                        col[2] + (cut[2] - col[2]) * vc,
                    )

                inv = 1.0 - sa
                cr = col[0] * sa + cr * inv
                cg = col[1] * sa + cg * inv
                cb = col[2] * sa + cb * inv
                a = sa + a * inv

            if a > 0.0:
                inv = 1.0 / a
                idx = row + x * 4
                r = int(cr * inv + 0.5)
                g = int(cg * inv + 0.5)
                b = int(cb * inv + 0.5)
                buf[idx] = 255 if r > 255 else r
                buf[idx + 1] = 255 if g > 255 else g
                buf[idx + 2] = 255 if b > 255 else b
                al = int(a * 255.0 + 0.5)
                buf[idx + 3] = 255 if al > 255 else al

    return buf


def png_bytes(width, height, pixels):
    def chunk(tag, data):
        body = tag + data
        return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body) & 0xFFFFFFFF)

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw += pixels[y * stride:(y + 1) * stride]
    header = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', header)
        + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
        + chunk(b'IEND', b'')
    )


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    sizes = (16, 32, 64, 128, 256, 512, 1024)
    renders = {}
    for size in sizes:
        renders[size] = render(size)
        print(f'rendered {size}x{size}')

    with open(os.path.join(OUT_DIR, 'icon.png'), 'wb') as f:
        f.write(png_bytes(1024, 1024, renders[1024]))

    entries = [
        (b'icp4', 16),
        (b'icp5', 32),
        (b'icp6', 64),
        (b'ic07', 128),
        (b'ic08', 256),
        (b'ic09', 512),
        (b'ic10', 1024),
        (b'ic11', 32),
        (b'ic12', 64),
        (b'ic13', 256),
        (b'ic14', 512),
    ]
    body = b''
    for tag, size in entries:
        data = png_bytes(size, size, renders[size])
        body += tag + struct.pack('>I', len(data) + 8) + data
    icns = b'icns' + struct.pack('>I', len(body) + 8) + body
    with open(os.path.join(OUT_DIR, 'icon.icns'), 'wb') as f:
        f.write(icns)

    print('wrote desktop/build/icon.png and desktop/build/icon.icns')


if __name__ == '__main__':
    main()
