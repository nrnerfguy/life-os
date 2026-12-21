#!/usr/bin/env python3
"""Draws the Life OS app icon. Uses only the Python standard library.

Writes:
  desktop/build/icon.png        1024 x 1024
  desktop/build/icon.icns       Mac icon with all sizes (16 to 1024)
  public/apple-touch-icon.png   180 x 180 home screen icon for the website
"""

import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'desktop', 'build')

BODY_TOP = (0x25, 0x2D, 0x28)
BODY_BOT = (0x0C, 0x10, 0x0E)
TRACK = (0x22, 0x35, 0x2C)
GREEN_TOP = (0x72, 0xDC, 0xAC)
GREEN_BOT = (0x2B, 0x8C, 0x62)
CHECK = (0xF7, 0xF7, 0xF4)

# Shapes in a 1024 x 1024 space. The tile, ring, green arc and check mark
# match the sidebar mark in src/App.jsx and public/favicon.svg.
BODY = (512.0, 512.0, 412.0, 412.0, 186.0)  # center x, center y, half width, half height, corner radius
RING = (512.0, 512.0, 238.0, 38.0)  # center x, center y, radius, half stroke width
RING_START = -90.0  # arc starts at the top and goes clockwise to the left (180)
CHECK_W = 28.0
CHECK_A = (422.0, 512.0)
CHECK_B = (492.0, 582.0)
CHECK_C = (612.0, 452.0)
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


def arc_sdf(dx, dy, length, radius=RING[2], hw=RING[3]):
    if math.degrees(math.atan2(dy, dx)) >= RING_START:
        return abs(length - radius) - hw
    # Round caps at both ends of the arc.
    d_start = math.hypot(dx, dy + radius)
    d_end = math.hypot(dx + radius, dy)
    return (d_start if d_start < d_end else d_end) - hw


def render(size):
    scale = 1024.0 / size
    buf = bytearray(size * size * 4)
    cx, cy, hx, hy, br = BODY
    rcx, rcy, rr, rhw = RING
    band = rhw + scale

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

            dx = px - rcx
            dy = py - rcy
            length = math.hypot(dx, dy)

            # Full ring track.
            sa = 0.5 - (abs(length - rr) - rhw) / scale
            if sa > 1.0:
                sa = 1.0
            if sa > 0.0:
                inv = 1.0 - sa
                cr = TRACK[0] * sa + cr * inv
                cg = TRACK[1] * sa + cg * inv
                cb = TRACK[2] * sa + cb * inv
                a = sa + a * inv

                # Green progress arc.
                sa = 0.5 - arc_sdf(dx, dy, length) / scale
                if sa > 1.0:
                    sa = 1.0
                if sa > 0.0:
                    col = mix(GREEN_TOP, GREEN_BOT, (py - 274.0) / 476.0)
                    inv = 1.0 - sa
                    cr = col[0] * sa + cr * inv
                    cg = col[1] * sa + cg * inv
                    cb = col[2] * sa + cb * inv
                    a = sa + a * inv

            # White check mark in the middle.
            if 384.0 < px < 648.0 and 414.0 < py < 622.0:
                d1 = sd_segment(px, py, CHECK_A[0], CHECK_A[1], CHECK_B[0], CHECK_B[1])
                d2 = sd_segment(px, py, CHECK_B[0], CHECK_B[1], CHECK_C[0], CHECK_C[1])
                d = (d1 if d1 < d2 else d2) - CHECK_W
                sa = 0.5 - d / scale
                if sa > 1.0:
                    sa = 1.0
                if sa > 0.0:
                    inv = 1.0 - sa
                    cr = CHECK[0] * sa + cr * inv
                    cg = CHECK[1] * sa + cg * inv
                    cb = CHECK[2] * sa + cb * inv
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


# Home screen icon: the same dark tile, ring and check as the app icon, edge
# to edge and with no shadow. iOS and Android round the corners themselves.
# The app icon half width is BODY[2] (412), so this scales the shapes up to
# fill the 1024 x 1024 tile.
TOUCH_K = 512.0 / BODY[2]


def render_touch(size):
    scale = 1024.0 / size
    buf = bytearray(size * size * 4)
    center = 512.0
    rr = RING[2] * TOUCH_K
    rhw = RING[3] * TOUCH_K
    check_w = CHECK_W * TOUCH_K
    ax = center + (CHECK_A[0] - center) * TOUCH_K
    ay = center + (CHECK_A[1] - center) * TOUCH_K
    bx = center + (CHECK_B[0] - center) * TOUCH_K
    by = center + (CHECK_B[1] - center) * TOUCH_K
    cx = center + (CHECK_C[0] - center) * TOUCH_K
    cy = center + (CHECK_C[1] - center) * TOUCH_K
    ring_top = center - rr
    ring_span = 2.0 * rr

    for y in range(size):
        py = (y + 0.5) * scale
        row = y * size * 4
        for x in range(size):
            px = (x + 0.5) * scale
            cr, cg, cb = mix(BODY_TOP, BODY_BOT, py / 1024.0)
            dx = px - center
            dy = py - center
            length = math.hypot(dx, dy)

            # Full ring track.
            sa = 0.5 - (abs(length - rr) - rhw) / scale
            if sa > 1.0:
                sa = 1.0
            if sa > 0.0:
                inv = 1.0 - sa
                cr = TRACK[0] * sa + cr * inv
                cg = TRACK[1] * sa + cg * inv
                cb = TRACK[2] * sa + cb * inv

                # Green progress arc.
                sa = 0.5 - arc_sdf(dx, dy, length, rr, rhw) / scale
                if sa > 1.0:
                    sa = 1.0
                if sa > 0.0:
                    col = mix(GREEN_TOP, GREEN_BOT, (py - ring_top) / ring_span)
                    inv = 1.0 - sa
                    cr = col[0] * sa + cr * inv
                    cg = col[1] * sa + cg * inv
                    cb = col[2] * sa + cb * inv

            # White check mark in the middle.
            d1 = sd_segment(px, py, ax, ay, bx, by)
            d2 = sd_segment(px, py, bx, by, cx, cy)
            d = (d1 if d1 < d2 else d2) - check_w
            sa = 0.5 - d / scale
            if sa > 1.0:
                sa = 1.0
            if sa > 0.0:
                inv = 1.0 - sa
                cr = CHECK[0] * sa + cr * inv
                cg = CHECK[1] * sa + cg * inv
                cb = CHECK[2] * sa + cb * inv

            idx = row + x * 4
            buf[idx] = int(cr + 0.5)
            buf[idx + 1] = int(cg + 0.5)
            buf[idx + 2] = int(cb + 0.5)
            buf[idx + 3] = 255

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

    public_dir = os.path.join(ROOT, 'public')
    os.makedirs(public_dir, exist_ok=True)
    with open(os.path.join(public_dir, 'apple-touch-icon.png'), 'wb') as f:
        f.write(png_bytes(180, 180, render_touch(180)))
    print('rendered 180x180 home screen icon')

    print('wrote desktop/build/icon.png, desktop/build/icon.icns and public/apple-touch-icon.png')


if __name__ == '__main__':
    main()
