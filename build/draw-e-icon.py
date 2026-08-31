"""Capital E, Grok blade: heavy mass, slash exits through the top bar."""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
# 候选稿输出，不覆盖生产源 icon-source.png
OUT = ROOT / 'build' / 'resources' / 'icon-proposal-e.png'

SIZE = 2048
INK = (8, 8, 8)
PAPER = (255, 255, 255)


def rect(d, x, y, w, h, fill):
    d.rectangle((round(x), round(y), round(x + w), round(y + h)), fill=fill)


def main():
    im = Image.new('RGB', (SIZE, SIZE), PAPER)
    d = ImageDraw.Draw(im)

    x0, y0 = 500, 340
    W, H = 1040, 1368
    T = 296
    gap = (H - 3 * T) / 2

    rect(d, x0, y0, T, H, INK)
    rect(d, x0, y0, W, T, INK)
    rect(d, x0, y0 + T + gap, W * 0.70, T, INK)
    rect(d, x0, y0 + H - T, W, T, INK)

    # Blade through lower-left stem → upper-right of the top bar, then past the letter
    pL = (x0 - 28, y0 + H * 0.76)
    pR = (x0 + W + 36, y0 - 8)
    dx, dy = pR[0] - pL[0], pR[1] - pL[1]
    leng = math.hypot(dx, dy)
    ux, uy = dx / leng, dy / leng
    nx, ny = -uy, ux
    half_w = 46
    extra = 160
    a = (pL[0] - ux * extra, pL[1] - uy * extra)
    b = (pR[0] + ux * extra, pR[1] + uy * extra)
    pts = [
        (a[0] + nx * half_w, a[1] + ny * half_w),
        (a[0] - nx * half_w, a[1] - ny * half_w),
        (b[0] - nx * half_w, b[1] - ny * half_w),
        (b[0] + nx * half_w, b[1] + ny * half_w),
    ]
    # pointed tips: diamond, not a parallelogram strip
    tip_a = (a[0] - ux * 90, a[1] - uy * 90)
    tip_b = (b[0] + ux * 90, b[1] + uy * 90)
    blade = [
        tip_a,
        (a[0] + nx * half_w, a[1] + ny * half_w),
        (b[0] + nx * half_w, b[1] + ny * half_w),
        tip_b,
        (b[0] - nx * half_w, b[1] - ny * half_w),
        (a[0] - nx * half_w, a[1] - ny * half_w),
    ]
    d.polygon([(round(p[0]), round(p[1])) for p in blade], fill=PAPER)
    # Anything to the right of the blade in the top bar is a leftover chip.
    d.rectangle((x0 + W * 0.74, y0 - 2, x0 + W + 8, y0 + T + 8), fill=PAPER)

    out = im.resize((1024, 1024), Image.Resampling.LANCZOS)
    out.save(OUT, 'PNG')
    print('wrote', OUT)


if __name__ == '__main__':
    main()
