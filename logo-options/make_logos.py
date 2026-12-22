#!/usr/bin/env python3
"""Draw four HeliWatch app icon options and phone/store preview sheets.

Run with the venv that has Pillow:
  /tmp/logo-venv/bin/python logo-options/make_logos.py
"""
from __future__ import annotations

import math
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.abspath(__file__))
FONT_PATH = os.path.join(ROOT, "fonts", "Inter.ttf")

SIZE = 1024  # final icon size
S = 4  # supersample factor for icon drawing
W = SIZE * S

WHITE = (248, 250, 252, 255)
PURE_WHITE = (255, 255, 255, 255)
RED = (244, 63, 94, 255)
CYAN = (56, 189, 248, 255)
DEEP_CYAN = (34, 211, 238, 255)
NAVY = (10, 30, 58, 255)


def font(size: float, weight: str = "Regular") -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(FONT_PATH, int(round(size)))
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f


def P(v: float) -> int:
    return int(round(v * S))


def bb(x0: float, y0: float, x1: float, y1: float) -> list[int]:
    return [P(x0), P(y0), P(x1), P(y1)]


def grad(size: int, c1, c2, diag: bool = True) -> Image.Image:
    n = 96
    low = Image.new("RGB", (n, n))
    p = low.load()
    for y in range(n):
        for x in range(n):
            t = ((x + y) / (2 * (n - 1))) if diag else (y / (n - 1))
            p[x, y] = tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(3))
    return low.resize((size, size), Image.BICUBIC).convert("RGBA")


def vgrad(w: int, h: int, stops: list[tuple[float, tuple[int, int, int]]]) -> Image.Image:
    """Vertical multi-stop gradient."""
    low_h = 128
    low = Image.new("RGB", (1, low_h))
    p = low.load()
    for y in range(low_h):
        t = y / (low_h - 1)
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            if t <= t1 or i == len(stops) - 2:
                u = 0 if t1 == t0 else max(0.0, min(1.0, (t - t0) / (t1 - t0)))
                p[0, y] = tuple(int(round(c0[k] + (c1[k] - c0[k]) * u)) for k in range(3))
                break
    return low.resize((w, h), Image.BICUBIC).convert("RGBA")


def add_glow(base: Image.Image, cx: float, cy: float, radius: float, color, max_alpha: int) -> None:
    low = 256
    sc = low / SIZE
    g = Image.new("RGBA", (low, low), (0, 0, 0, 0))
    gp = g.load()
    lcx, lcy, lr = cx * sc, cy * sc, radius * sc
    for y in range(low):
        for x in range(low):
            d = math.hypot(x - lcx, y - lcy) / lr
            if d < 1:
                a = int(max_alpha * (1 - d) ** 2)
                gp[x, y] = (color[0], color[1], color[2], a)
    base.alpha_composite(g.resize((base.width, base.height), Image.BICUBIC))


def arc_round(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, width: float,
              a0: float, a1: float, fill) -> None:
    pad = width / 2
    d.arc(bb(cx - r - pad, cy - r - pad, cx + r + pad, cy + r + pad), a0, a1, fill=fill, width=P(width))
    for a in (a0, a1):
        ex = cx + r * math.cos(math.radians(a))
        ey = cy + r * math.sin(math.radians(a))
        d.ellipse(bb(ex - pad, ey - pad, ex + pad, ey + pad), fill=fill)


def line_round(d: ImageDraw.ImageDraw, x0: float, y0: float, x1: float, y1: float,
               width: float, fill) -> None:
    d.line([P(x0), P(y0), P(x1), P(y1)], fill=fill, width=P(width))
    for x, y in ((x0, y0), (x1, y1)):
        d.ellipse(bb(x - width / 2, y - width / 2, x + width / 2, y + width / 2), fill=fill)


def finish(img: Image.Image) -> Image.Image:
    return img.resize((SIZE, SIZE), Image.LANCZOS).convert("RGB")


# ---------------------------------------------------------------------------
# Option 1: Speed Dial
# ---------------------------------------------------------------------------
def icon_speed_dial() -> Image.Image:
    img = grad(W, (10, 28, 56), (13, 72, 125))
    add_glow(img, 512, 520, 470, (56, 189, 248), 80)
    d = ImageDraw.Draw(img)
    cx, cy, r = 512, 520, 296

    arc_round(d, cx, cy, r, 64, 140, 336, WHITE)
    arc_round(d, cx, cy, r, 64, 336, 400, RED)

    ang = 325
    length = 206
    nx = cx + length * math.cos(math.radians(ang))
    ny = cy + length * math.sin(math.radians(ang))
    line_round(d, cx, cy, nx, ny, 38, WHITE)

    d.ellipse(bb(cx - 62, cy - 62, cx + 62, cy + 62), fill=CYAN)
    d.ellipse(bb(cx - 26, cy - 26, cx + 26, cy + 26), fill=(10, 30, 58, 255))
    return finish(img)


# ---------------------------------------------------------------------------
# Option 2: Speed H
# ---------------------------------------------------------------------------
def icon_speed_h() -> Image.Image:
    img = grad(W, (24, 110, 226), (8, 47, 104))
    add_glow(img, 380, 280, 560, (125, 211, 252), 70)

    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    bar_w = 126
    top, bot = 252, 772
    left_x, right_x = 244, 678
    d.rounded_rectangle(bb(left_x, top, left_x + bar_w, bot), radius=P(26), fill=PURE_WHITE)
    d.rounded_rectangle(bb(right_x, top, right_x + bar_w, bot), radius=P(26), fill=PURE_WHITE)
    d.rectangle(bb(left_x, 447, right_x + bar_w, 577), fill=PURE_WHITE)

    k = 0.12
    cy = 512
    layer = layer.transform(
        (W, W), Image.AFFINE, (1, k, -k * cy * S, 0, 1, 0), resample=Image.BICUBIC
    )
    img.alpha_composite(layer)

    d = ImageDraw.Draw(img)
    # Speed lines trailing to the left.
    for x0, y, length, width, alpha in [
        (64, 356, 108, 26, 225),
        (52, 512, 158, 30, 250),
        (70, 668, 96, 26, 225),
    ]:
        line_round(d, x0, y, x0 + length, y, width, (255, 255, 255, alpha))
    return finish(img)


# ---------------------------------------------------------------------------
# Option 3: Watch Pin
# ---------------------------------------------------------------------------
def icon_watch_pin() -> Image.Image:
    img = grad(W, (37, 99, 235), (21, 33, 80))
    add_glow(img, 512, 380, 500, (147, 197, 253), 70)
    d = ImageDraw.Draw(img)

    cx, cy, r = 512, 404, 236
    tip = 870
    dvec = tip - cy
    phi = math.acos(r / dvec)
    tx_off = r * math.sin(phi)
    ty = cy + r * math.cos(phi)

    d.ellipse(bb(cx - r, cy - r, cx + r, cy + r), fill=PURE_WHITE)
    d.polygon([(P(cx - tx_off), P(ty)), (P(cx), P(tip)), (P(cx + tx_off), P(ty))], fill=PURE_WHITE)

    # Navy dial inside the pin head.
    d.ellipse(bb(cx - 152, cy - 152, cx + 152, cy + 152), fill=(11, 36, 71, 255))
    arc_round(d, cx, cy, 106, 28, 140, 334, WHITE)
    arc_round(d, cx, cy, 106, 28, 334, 400, RED)

    ang = 325
    length = 76
    nx = cx + length * math.cos(math.radians(ang))
    ny = cy + length * math.sin(math.radians(ang))
    line_round(d, cx, cy, nx, ny, 17, CYAN)
    d.ellipse(bb(cx - 24, cy - 24, cx + 24, cy + 24), fill=PURE_WHITE)
    return finish(img)


# ---------------------------------------------------------------------------
# Option 4: Overhead Road
# ---------------------------------------------------------------------------
def bezier(p0, p1, p2, p3, n=500):
    pts = []
    for i in range(n + 1):
        t = i / n
        mt = 1 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def icon_overhead_road() -> Image.Image:
    img = grad(W, (9, 18, 34), (12, 42, 63))
    add_glow(img, 512, 512, 450, (34, 211, 238), 70)

    cx, cy, r_disc, r_ring, ring_w = 512, 512, 346, 362, 34

    # Scene inside the round "watch" window.
    scene = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sd = ImageDraw.Draw(scene)
    sd.ellipse(bb(cx - r_disc, cy - r_disc, cx + r_disc, cy + r_disc), fill=(12, 44, 66, 255))

    pts = bezier((610, 900), (610, 650), (360, 560), (410, 110))
    road_fill = (226, 232, 240, 255)
    sd.line([(P(x), P(y)) for x, y in pts], fill=road_fill, width=P(136), joint="curve")
    for x, y in (pts[0], pts[-1]):
        sd.ellipse(bb(x - 68, y - 68, x + 68, y + 68), fill=road_fill)

    # Dashed center line.
    dash, gap, line_w = 46.0, 40.0, 20.0
    prev = pts[0]
    dist = 0.0
    for pt in pts[1:]:
        dist += math.hypot(pt[0] - prev[0], pt[1] - prev[1])
        if (dist % (dash + gap)) < dash:
            sd.line([P(prev[0]), P(prev[1]), P(pt[0]), P(pt[1])], fill=(11, 31, 51, 255), width=P(line_w))
            for x, y in (prev, pt):
                sd.ellipse(bb(x - line_w / 2, y - line_w / 2, x + line_w / 2, y + line_w / 2),
                           fill=(11, 31, 51, 255))
        prev = pt

    # Red alert dot on the road.
    dot = pts[int(len(pts) * 0.56)]
    sd.ellipse(bb(dot[0] - 70, dot[1] - 70, dot[0] + 70, dot[1] + 70), fill=PURE_WHITE)
    sd.ellipse(bb(dot[0] - 56, dot[1] - 56, dot[0] + 56, dot[1] + 56), fill=RED)

    # Clip the scene to the round window.
    mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(mask).ellipse(bb(cx - r_disc, cy - r_disc, cx + r_disc, cy + r_disc), fill=255)
    scene.putalpha(Image.composite(scene.getchannel("A"), Image.new("L", (W, W), 0), mask))
    img.alpha_composite(scene)

    # Watch ring.
    d = ImageDraw.Draw(img)
    d.ellipse(bb(cx - r_ring, cy - r_ring, cx + r_ring, cy + r_ring),
              outline=DEEP_CYAN, width=P(ring_w))
    return finish(img)


# ---------------------------------------------------------------------------
# Preview sheet helpers (1600 x 900)
# ---------------------------------------------------------------------------
PV = 2


def pv(v: float) -> int:
    return int(round(v * PV))


def pbb(x0: float, y0: float, x1: float, y1: float) -> list[int]:
    return [pv(x0), pv(y0), pv(x1), pv(y1)]


def rounded_rgba(im: Image.Image, frac: float = 0.225) -> Image.Image:
    w, h = im.size
    r = min(w, h) * frac
    m = Image.new("L", (w * 2, h * 2), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w * 2 - 1, h * 2 - 1], radius=int(r * 2), fill=255)
    m = m.resize((w, h), Image.LANCZOS)
    out = im.convert("RGBA")
    out.putalpha(m)
    return out


def generic_icon(c1, c2, glyph: str, size: int) -> Image.Image:
    g = grad(size * 2, c1, c2)
    d = ImageDraw.Draw(g)
    s = size * 2
    white = (255, 255, 255, 240)
    if glyph == "dot":
        d.ellipse([s * 0.30, s * 0.30, s * 0.70, s * 0.70], outline=white, width=int(s * 0.08))
        d.ellipse([s * 0.44, s * 0.44, s * 0.56, s * 0.56], fill=white)
    elif glyph == "bars":
        for i, hgt in enumerate((0.24, 0.38, 0.52)):
            x = s * (0.26 + i * 0.17)
            d.rounded_rectangle([x, s * (0.74 - hgt), x + s * 0.11, s * 0.74], radius=int(s * 0.05), fill=white)
    elif glyph == "play":
        d.polygon([(s * 0.36, s * 0.28), (s * 0.74, s * 0.5), (s * 0.36, s * 0.72)], fill=white)
    elif glyph == "mountain":
        d.polygon([(s * 0.2, s * 0.72), (s * 0.42, s * 0.4), (s * 0.58, s * 0.62),
                   (s * 0.68, s * 0.52), (s * 0.82, s * 0.72)], fill=white)
        d.ellipse([s * 0.58, s * 0.24, s * 0.72, s * 0.38], fill=white)
    elif glyph == "cloud":
        d.ellipse([s * 0.24, s * 0.42, s * 0.52, s * 0.7], fill=white)
        d.ellipse([s * 0.38, s * 0.3, s * 0.7, s * 0.62], fill=white)
        d.rounded_rectangle([s * 0.28, s * 0.52, s * 0.76, s * 0.72], radius=int(s * 0.1), fill=white)
    elif glyph == "grid":
        for i in range(2):
            for j in range(2):
                x = s * (0.28 + j * 0.24)
                y = s * (0.28 + i * 0.24)
                d.rounded_rectangle([x, y, x + s * 0.18, y + s * 0.18], radius=int(s * 0.04),
                                    outline=white, width=int(s * 0.06))
    elif glyph == "note":
        d.rounded_rectangle([s * 0.3, s * 0.26, s * 0.7, s * 0.74], radius=int(s * 0.06),
                            outline=white, width=int(s * 0.06))
        for k in range(2):
            y = s * (0.42 + k * 0.14)
            d.line([s * 0.4, y, s * 0.6, y], fill=white, width=int(s * 0.05))
    elif glyph == "pin":
        d.ellipse([s * 0.34, s * 0.26, s * 0.66, s * 0.58], fill=white)
        d.polygon([(s * 0.39, s * 0.5), (s * 0.5, s * 0.76), (s * 0.61, s * 0.5)], fill=white)
        d.ellipse([s * 0.44, s * 0.36, s * 0.56, s * 0.48], fill=(70, 70, 90, 255))
    elif glyph == "camera":
        d.rounded_rectangle([s * 0.24, s * 0.34, s * 0.76, s * 0.7], radius=int(s * 0.08),
                            outline=white, width=int(s * 0.07))
        d.ellipse([s * 0.4, s * 0.42, s * 0.6, s * 0.62], outline=white, width=int(s * 0.06))
    else:  # envelope
        d.rounded_rectangle([s * 0.22, s * 0.32, s * 0.78, s * 0.68], radius=int(s * 0.06),
                            outline=white, width=int(s * 0.06))
        d.line([s * 0.24, s * 0.36, s * 0.5, s * 0.54, s * 0.76, s * 0.36], fill=white, width=int(s * 0.06))
    return rounded_rgba(g.resize((size, size), Image.LANCZOS), 0.225)


ICON_SPECS = [
    ("speed-dial", "Speed Dial", "Classic speed gauge. Clear at every size.", icon_speed_dial),
    ("speed-h", "Speed H", "The letter H with speed lines. Bold and simple.", icon_speed_h),
    ("watch-pin", "Watch Pin", "A map pin with a speed dial inside: where and how fast.", icon_watch_pin),
    ("overhead-road", "Overhead Road", "A road from above inside a watch ring. A helicopter view.", icon_overhead_road),
]

PLACEHOLDER_APPS = [
    ("Photos", (239, 68, 68), (185, 28, 28), "mountain"),
    ("Camera", (100, 116, 139), (51, 65, 85), "camera"),
    ("Maps", (34, 197, 94), (21, 128, 61), "pin"),
    ("Calendar", (239, 68, 68), (220, 38, 38), "grid"),
    ("Clock", (15, 23, 42), (51, 65, 85), "dot"),
    ("Notes", (245, 158, 11), (217, 119, 6), "note"),
    ("Music", (244, 63, 94), (190, 24, 93), "play"),
    ("Weather", (56, 189, 248), (2, 132, 199), "cloud"),
    ("Mail", (59, 130, 246), (29, 78, 216), "envelope"),
    ("Store", (16, 185, 129), (5, 150, 105), "bars"),
]


def place(canvas: Image.Image, icon: Image.Image, x: float, y: float, size: float) -> None:
    im = icon.resize((pv(size), pv(size)), Image.LANCZOS).convert("RGBA")
    canvas.alpha_composite(im, (pv(x), pv(y)))


def make_preview(icon: Image.Image, idx: int, name: str, tagline: str, out_path: str) -> None:
    canvas = Image.new("RGBA", (pv(1600), pv(900)), (241, 245, 249, 255))
    d = ImageDraw.Draw(canvas)

    # Soft background gradient band at top.
    top_band = vgrad(pv(1600), pv(220), [(0.0, (255, 255, 255)), (1.0, (241, 245, 249))])
    top_band.putalpha(200)
    canvas.alpha_composite(top_band, (0, 0))
    d = ImageDraw.Draw(canvas)

    d.text((pv(48), pv(26)), f"Option {idx} \u00b7 {name}", font=font(pv(36), "ExtraBold"), fill=(15, 23, 42, 255))
    d.text((pv(48), pv(78)), tagline, font=font(pv(19), "Medium"), fill=(100, 116, 139, 255))

    # ---------------- Phone home screen ----------------
    px0, py0, pw, ph = 80, 128, 400, 736
    d.rounded_rectangle(pbb(px0, py0, px0 + pw, py0 + ph), radius=pv(58), fill=(8, 15, 30, 255))
    sx, sy, sw, sh = px0 + 12, py0 + 12, pw - 24, ph - 24
    screen = vgrad(pv(sw), pv(sh), [
        (0.0, (30, 64, 175)),
        (0.45, (91, 76, 196)),
        (0.75, (24, 64, 130)),
        (1.0, (10, 22, 48)),
    ])
    sd = ImageDraw.Draw(screen)
    sd.text((pv(sw / 2), pv(14)), "9:41", font=font(pv(17), "SemiBold"), fill=(255, 255, 255, 245), anchor="ma")

    cell = 68
    gap = 20
    margin = (sw - 4 * cell - 3 * gap) / 2
    row_y = [64, 172]
    labels = []
    # Row 1: Photos, HeliWatch, Camera, Maps
    row1 = [PLACEHOLDER_APPS[0], None, PLACEHOLDER_APPS[1], PLACEHOLDER_APPS[2]]
    row2 = [PLACEHOLDER_APPS[3], PLACEHOLDER_APPS[4], PLACEHOLDER_APPS[5], PLACEHOLDER_APPS[6]]
    for r, row in enumerate((row1, row2)):
        for c, spec in enumerate(row):
            x = margin + c * (cell + gap)
            y = row_y[r]
            if spec is None:
                ic = rounded_rgba(icon.resize((256, 256), Image.LANCZOS))
                place(screen, ic, x, y, cell)
                label = "HeliWatch"
            else:
                nm, c1, c2, glyph = spec
                ic = generic_icon(c1, c2, glyph, 256)
                place(screen, ic, x, y, cell)
                label = nm
            sd.text((pv(x + cell / 2), pv(y + cell + 4)), label, font=font(pv(11), "SemiBold"),
                    fill=(255, 255, 255, 240), anchor="ma")
    # Dock
    dock_h = 92
    dock_y = sh - dock_h - 14
    sd.rounded_rectangle(pbb(16, dock_y, sw - 16, dock_y + dock_h), radius=pv(30), fill=(255, 255, 255, 50))
    dock_specs = [PLACEHOLDER_APPS[7], PLACEHOLDER_APPS[8], PLACEHOLDER_APPS[9], PLACEHOLDER_APPS[0]]
    dsize = 60
    dgap = (sw - 32 - 4 * dsize) / 5
    for i, (nm, c1, c2, glyph) in enumerate(dock_specs):
        ic = generic_icon(c1, c2, glyph, 256)
        place(screen, ic, 16 + dgap + i * (dsize + dgap), dock_y + (dock_h - dsize) / 2, dsize)

    smask = Image.new("L", screen.size, 0)
    ImageDraw.Draw(smask).rounded_rectangle([0, 0, screen.width - 1, screen.height - 1],
                                            radius=pv(46), fill=255)
    screen.putalpha(smask)
    canvas.alpha_composite(screen, (pv(sx), pv(sy)))
    d = ImageDraw.Draw(canvas)
    d.text((pv(sx + sw / 2), pv(py0 + ph + 12)), "Phone home screen", font=font(pv(16), "SemiBold"),
           fill=(71, 85, 105, 255), anchor="ma")

    # ---------------- Store listing card ----------------
    card_x, card_y, card_w, card_h = 560, 128, 992, 300
    d.rounded_rectangle(pbb(card_x + 4, card_y + 6, card_x + card_w + 4, card_y + card_h + 6),
                        radius=pv(28), fill=(203, 213, 225, 120))
    d.rounded_rectangle(pbb(card_x, card_y, card_x + card_w, card_y + card_h),
                        radius=pv(28), fill=(255, 255, 255, 255))
    place(canvas, rounded_rgba(icon.resize((256, 256), Image.LANCZOS)), card_x + 36, card_y + 34, 128)
    d = ImageDraw.Draw(canvas)
    tx = card_x + 190
    d.text((pv(tx), pv(card_y + 32)), "HeliWatch: Teen Speed Monitor",
           font=font(pv(30), "ExtraBold"), fill=(15, 23, 42, 255))
    d.text((pv(tx), pv(card_y + 76)), "HeliWatch \u00b7 Family \u00b7 In-app purchases",
           font=font(pv(17), "Medium"), fill=(100, 116, 139, 255))

    # Pills
    pill_font = font(pv(15), "Bold")
    p1 = "7 days free"
    p1w = d.textlength(p1, font=pill_font) / PV
    d.rounded_rectangle(pbb(tx, card_y + 112, tx + p1w + 28, card_y + 144), radius=pv(16),
                        fill=(220, 252, 231, 255))
    d.text((pv(tx + 14), pv(card_y + 128)), p1, font=pill_font, fill=(22, 101, 52, 255), anchor="lm")
    p2 = "then $4.99/month"
    p2w = d.textlength(p2, font=pill_font) / PV
    x2 = tx + p1w + 28 + 12
    d.rounded_rectangle(pbb(x2, card_y + 112, x2 + p2w + 28, card_y + 144), radius=pv(16),
                        fill=(241, 245, 249, 255))
    d.text((pv(x2 + 14), pv(card_y + 128)), p2, font=pill_font, fill=(51, 65, 85, 255), anchor="lm")

    d.text((pv(tx), pv(card_y + 170)),
           "See your teen's speed and location live.",
           font=font(pv(19), "SemiBold"), fill=(30, 41, 59, 255))
    d.text((pv(tx), pv(card_y + 198)),
           "Get a ding when they go too fast.",
           font=font(pv(19), "Medium"), fill=(71, 85, 105, 255))
    d.text((pv(tx), pv(card_y + 244)),
           "Kid app is free \u00b7 Cancel any time in Google Play or the App Store",
           font=font(pv(15), "Medium"), fill=(148, 163, 184, 255))
    d.text((pv(card_x + card_w / 2), pv(card_y + card_h + 5)), "Google Play listing preview",
           font=font(pv(15), "SemiBold"), fill=(100, 116, 139, 255), anchor="ma")

    # ---------------- Bottom panels ----------------
    ay, ah = 464, 380
    ax, aw = 560, 470
    d.rounded_rectangle(pbb(ax, ay, ax + aw, ay + ah), radius=pv(28), fill=(255, 255, 255, 255))
    big = rounded_rgba(icon.resize((pv(300), pv(300)), Image.LANCZOS))
    canvas.alpha_composite(big, (pv(ax + (aw - 300) / 2), pv(ay + 26)))
    d = ImageDraw.Draw(canvas)
    d.text((pv(ax + aw / 2), pv(ay + 336)), "App icon \u00b7 1024 \u00d7 1024",
           font=font(pv(15), "SemiBold"), fill=(100, 116, 139, 255), anchor="ma")

    bx, bw = 1054, 498
    d.rounded_rectangle(pbb(bx, ay, bx + bw, ay + ah), radius=pv(28), fill=(255, 255, 255, 255))
    strip_x, strip_y, strip_w, strip_h = bx + 24, ay + 24, bw - 48, 272
    strip = vgrad(pv(strip_w), pv(strip_h), [
        (0.0, (30, 64, 175)), (0.5, (91, 76, 196)), (1.0, (10, 22, 48)),
    ])
    ImageDraw.Draw(strip).rounded_rectangle([0, 0, strip.width - 1, strip.height - 1],
                                            radius=pv(20), fill=(255, 255, 255, 0))
    sm = Image.new("L", strip.size, 0)
    ImageDraw.Draw(sm).rounded_rectangle([0, 0, strip.width - 1, strip.height - 1], radius=pv(20), fill=255)
    strip.putalpha(sm)
    canvas.alpha_composite(strip, (pv(strip_x), pv(strip_y)))
    d = ImageDraw.Draw(canvas)
    sizes = [132, 92, 66, 46]
    sgap = (strip_w - sum(sizes)) / (len(sizes) + 1)
    base_y = strip_y + 196
    cx = strip_x + sgap
    for sz in sizes:
        ic = rounded_rgba(icon.resize((256, 256), Image.LANCZOS))
        place(canvas, ic, cx, base_y - sz, sz)
        d = ImageDraw.Draw(canvas)
        d.text((pv(cx + sz / 2), pv(base_y + 14)), f"{sz}px", font=font(pv(14), "SemiBold"),
               fill=(255, 255, 255, 220), anchor="ma")
        cx += sz + sgap
    d.text((pv(bx + bw / 2), pv(ay + 336)), "Store, tablet, phone, small",
           font=font(pv(15), "SemiBold"), fill=(100, 116, 139, 255), anchor="ma")

    canvas.convert("RGB").resize((1600, 900), Image.LANCZOS).save(out_path, optimize=True)


def main() -> None:
    os.makedirs(ROOT, exist_ok=True)
    # Remove helper script/fonts from the visible folder? Keep them; they are small.
    for i, (slug, name, tagline, fn) in enumerate(ICON_SPECS, start=1):
        icon = fn()
        icon_path = os.path.join(ROOT, f"option-{i}-{slug}.png")
        icon.save(icon_path, optimize=True)
        preview_path = os.path.join(ROOT, f"preview-{i}-{slug}.png")
        make_preview(icon, i, name, tagline, preview_path)
        print("wrote", os.path.basename(icon_path), "and", os.path.basename(preview_path))


if __name__ == "__main__":
    main()
