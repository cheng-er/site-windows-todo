"""Thin interwoven orbits around a planet, with comet tails.

Rings start face-on in XY, then tilt, so some wrap the globe instead of
all sitting as edge-on Saturn rings.
"""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
# 候选稿输出，不覆盖生产源 icon-source.png
OUT = ROOT / 'build' / 'resources' / 'icon-proposal-planet.png'

SIZE = 2048
CX = CY = SIZE / 2
PLANET_R = 328
INK = (16, 16, 16)
STROKE = 12

# rx, ry, tilt (0=face-on), azimuth, moon t or None, moon r
ORBITS = [
    (610, 610, math.radians(24), math.radians(12),  0.08, 70),
    (690, 560, math.radians(42), math.radians(-48), 0.66, 62),
    (540, 540, math.radians(36), math.radians(88),  0.34, 56),
    (740, 420, math.radians(56), math.radians(-16), 0.80, 64),
    (500, 580, math.radians(48), math.radians(138), 0.52, 52),
    (670, 380, math.radians(60), math.radians(-78), 0.20, 54),
]


def ring_point(rx, ry, tilt, az, t):
    x = rx * math.cos(t)
    y = ry * math.sin(t)
    # tilt around X: gives depth and vertical squash
    y2 = y * math.cos(tilt)
    z2 = y * math.sin(tilt)
    # yaw in the screen plane
    x3 = x * math.cos(az) - y2 * math.sin(az)
    y3 = x * math.sin(az) + y2 * math.cos(az)
    return CX + x3, CY + y3, z2


def polyline(draw, pts, width, fill):
    if len(pts) < 2:
        return
    draw.line([(round(p[0]), round(p[1])) for p in pts], fill=fill, width=width, joint='curve')


def segments(rx, ry, tilt, az, want_front: bool, n=1200):
    out, buf = [], []
    prev = None
    for i in range(n + 1):
        t = 2 * math.pi * i / n
        x, y, z = ring_point(rx, ry, tilt, az, t)
        dist = math.hypot(x - CX, y - CY)
        ok = ((z > 0) == want_front) and dist >= PLANET_R - 1
        if ok:
            if prev is not None and math.hypot(x - prev[0], y - prev[1]) > 56:
                if buf:
                    out.append(buf)
                    buf = []
            buf.append((x, y))
            prev = (x, y)
        else:
            if buf:
                out.append(buf)
                buf = []
            prev = None
    if buf:
        out.append(buf)
    return out


def place_moon(rx, ry, tilt, az, prefer_t, mr):
    candidates = []
    for i in range(240):
        t = 2 * math.pi * i / 240
        x, y, z = ring_point(rx, ry, tilt, az, t)
        dist = math.hypot(x - CX, y - CY)
        if z <= 0:
            continue
        if dist < PLANET_R + mr + 28:
            continue
        # keep moons inside the tile with padding
        if not (120 < x < SIZE - 120 and 120 < y < SIZE - 120):
            continue
        dpref = abs((t / (2 * math.pi) - prefer_t + 0.5) % 1 - 0.5)
        # penalize crowding toward the right
        candidates.append((dpref, t, x, y, z))
    if not candidates:
        return None
    candidates.sort()
    return candidates[0][1:]


def draw_tail(draw, rx, ry, tilt, az, t0, mr):
    n = 44
    span = 1.15
    left, right = [], []
    for i in range(n):
        u = i / (n - 1)
        t = t0 - span * (1 - u)
        x, y, z = ring_point(rx, ry, tilt, az, t)
        dist = math.hypot(x - CX, y - CY)
        if dist < PLANET_R + 6:
            left, right = [], []
            continue
        x2, y2, _z2 = ring_point(rx, ry, tilt, az, t + 0.012)
        vx, vy = x2 - x, y2 - y
        leng = math.hypot(vx, vy) or 1
        nx, ny = -vy / leng, vx / leng
        half = 0.8 + 7.5 * (u ** 2.2)
        left.append((x + nx * half, y + ny * half))
        right.append((x - nx * half, y - ny * half))
    if len(left) < 4:
        return
    poly = left + list(reversed(right))
    draw.polygon([(round(p[0]), round(p[1])) for p in poly], fill=INK)


def draw_planet(canvas: Image.Image):
    px = canvas.load()
    hx = CX - PLANET_R * 0.30
    hy = CY - PLANET_R * 0.36
    r2 = PLANET_R * PLANET_R
    for y in range(int(CY - PLANET_R), int(CY + PLANET_R) + 1):
        for x in range(int(CX - PLANET_R), int(CX + PLANET_R) + 1):
            dx, dy = x - CX, y - CY
            if dx * dx + dy * dy > r2:
                continue
            nx, ny = dx / PLANET_R, dy / PLANET_R
            nz = math.sqrt(max(0.0, 1 - nx * nx - ny * ny))
            light = max(0.0, nx * -0.32 + ny * -0.42 + nz * 0.84)
            shade = 16 + 52 * light
            spec = math.exp(-((x - hx) ** 2 + (y - hy) ** 2) / (PLANET_R * 0.20) ** 2)
            v = min(210, shade + 78 * spec)
            px[x, y] = (int(v), int(v), int(v + 3))


def main():
    canvas = Image.new('RGB', (SIZE, SIZE), (255, 255, 255))
    d = ImageDraw.Draw(canvas)

    for spec in ORBITS:
        rx, ry, tilt, az = spec[:4]
        for seg in segments(rx, ry, tilt, az, want_front=False):
            polyline(d, seg, STROKE, INK)

    draw_planet(canvas)

    for spec in ORBITS:
        rx, ry, tilt, az = spec[:4]
        for seg in segments(rx, ry, tilt, az, want_front=True):
            polyline(d, seg, STROKE, INK)

    used = []
    for rx, ry, tilt, az, prefer_t, mr in ORBITS:
        if prefer_t is None or mr <= 0:
            continue
        placed = place_moon(rx, ry, tilt, az, prefer_t, mr)
        if not placed:
            continue
        t, x, y, z = placed
        if any(math.hypot(x - ux, y - uy) < mr + umr + 36 for ux, uy, umr in used):
            continue
        used.append((x, y, mr))
        draw_tail(d, rx, ry, tilt, az, t, mr)
        d.ellipse((x - mr, y - mr, x + mr, y + mr), fill=INK)
        hr = max(4, mr * 0.20)
        d.ellipse(
            (x - mr * 0.32 - hr, y - mr * 0.36 - hr, x - mr * 0.32 + hr, y - mr * 0.36 + hr),
            fill=(62, 62, 64),
        )

    out = canvas.resize((1024, 1024), Image.Resampling.LANCZOS)
    out.save(OUT, 'PNG')
    print('wrote', OUT)


if __name__ == '__main__':
    main()
