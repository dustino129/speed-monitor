#!/usr/bin/env python3
"""Apply the Watch Pin logo (option 3) to the app assets.

Writes:
  app/assets/icon.png                    (iOS + master icon)
  app/assets/android-icon-foreground.png (pin only, inside the Android safe zone)
  app/assets/android-icon-background.png (blue gradient)
  app/assets/android-icon-monochrome.png (white pin for themed icons)
  app/assets/favicon.png                 (small rounded icon)
  app/assets/splash-icon.png             (full icon)
  logo-options/android-preview.png       (review sheet)
"""
from __future__ import annotations

import math
import os
import sys

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import make_logos as ml  # noqa: E402

ROOT = os.path.dirname(HERE)
ASSETS = os.path.join(ROOT, "app", "assets")
SIZE = ml.SIZE
W = ml.W
S = ml.S
WHITE = ml.PURE_WHITE
RED = ml.RED
CYAN = ml.CYAN
NAVY_DISC = (11, 36, 71, 255)
CLEAR = (0, 0, 0, 0)

MASTER_CENTER = (512.0, 519.0)  # middle of the pin's bounding box

# Pin geometry in master icon coordinates (1024 space).
PIN_CX, PIN_CY, PIN_R, PIN_TIP = 512.0, 404.0, 236.0, 870.0


def pin_geometry(scale: float, center: tuple[float, float]):
    """Maps the master pin into a new scale and center. Returns all points."""

    def M(x: float, y: float) -> tuple[float, float]:
        return (
            center[0] + (x - MASTER_CENTER[0]) * scale,
            center[1] + (y - MASTER_CENTER[1]) * scale,
        )

    cx, cy = M(PIN_CX, PIN_CY)
    r = PIN_R * scale
    tip_y = M(0, PIN_TIP)[1]
    dvec_m = PIN_TIP - PIN_CY
    phi = math.acos(PIN_R / dvec_m)
    tx_off = PIN_R * math.sin(phi)
    ty_m = PIN_CY + PIN_R * math.cos(phi)
    tl = M(PIN_CX - tx_off, ty_m)
    tr = M(PIN_CX + tx_off, ty_m)
    return cx, cy, r, tip_y, tl, tr


def draw_pin(d: ImageDraw.ImageDraw, scale: float, center: tuple[float, float], mono: bool = False) -> None:
    cx, cy, r, tip_y, tl, tr = pin_geometry(scale, center)

    def P(v: float) -> int:
        return ml.P(v)

    def bb(x0: float, y0: float, x1: float, y1: float):
        return ml.bb(x0, y0, x1, y1)

    # Pin body.
    d.ellipse(bb(cx - r, cy - r, cx + r, cy + r), fill=WHITE)
    d.polygon([(P(tl[0]), P(tl[1])), (P(cx), P(tip_y)), (P(tr[0]), P(tr[1]))], fill=WHITE)

    # Dial inside the pin head.
    disc_r = 152 * scale
    d.ellipse(bb(cx - disc_r, cy - disc_r, cx + disc_r, cy + disc_r), fill=CLEAR if mono else NAVY_DISC)

    arc_r = 106 * scale
    arc_w = 28 * scale
    ml.arc_round(d, cx, cy, arc_r, arc_w, 140, 334, WHITE)
    ml.arc_round(d, cx, cy, arc_r, arc_w, 334, 400, WHITE if mono else RED)

    ang = 325
    length = 76 * scale
    nx = cx + length * math.cos(math.radians(ang))
    ny = cy + length * math.sin(math.radians(ang))
    ml.line_round(d, cx, cy, nx, ny, 17 * scale, WHITE if mono else CYAN)

    hub = 24 * scale
    d.ellipse(bb(cx - hub, cy - hub, cx + hub, cy + hub), fill=WHITE)
    if mono:
        inner = 11 * scale
        d.ellipse(bb(cx - inner, cy - inner, cx + inner, cy + inner), fill=CLEAR)


def make_foreground(scale: float = 0.85) -> Image.Image:
    img = Image.new("RGBA", (W, W), CLEAR)
    draw_pin(ImageDraw.Draw(img), scale, (512.0, 512.0))
    return img.resize((SIZE, SIZE), Image.LANCZOS)


def make_monochrome(scale: float = 0.85) -> Image.Image:
    img = Image.new("RGBA", (W, W), CLEAR)
    draw_pin(ImageDraw.Draw(img), scale, (512.0, 512.0), mono=True)
    return img.resize((SIZE, SIZE), Image.LANCZOS)


def make_background() -> Image.Image:
    img = ml.grad(W, (37, 99, 235), (21, 33, 80))
    ml.add_glow(img, 512, 430, 540, (147, 197, 253), 70)
    return img.resize((SIZE, SIZE), Image.LANCZOS).convert("RGB")


def rounded_icon(icon: Image.Image, size: int, frac: float = 0.225) -> Image.Image:
    im = icon.resize((size * 4, size * 4), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size * 4 - 1, size * 4 - 1], radius=int(size * 4 * frac), fill=255
    )
    mask = mask.resize((size, size), Image.LANCZOS)
    im = im.resize((size, size), Image.LANCZOS)
    im.putalpha(mask)
    return im


def make_android_preview(master: Image.Image, fg: Image.Image, bg: Image.Image, mono: Image.Image, out: str) -> None:
    PV = 2
    pw, ph = 1400, 620

    def p(v: float) -> int:
        return int(round(v * PV))

    canvas = Image.new("RGBA", (p(pw), p(ph)), (241, 245, 249, 255))
    d = ImageDraw.Draw(canvas)
    d.text((p(40), p(24)), "Watch Pin applied to the app", font=ml.font(p(32), "ExtraBold"), fill=(15, 23, 42, 255))
    d.text((p(40), p(68)), "Phone icon, Android circle, Android rounded square, themed icon, small size.",
           font=ml.font(p(17), "Medium"), fill=(100, 116, 139, 255))

    # 1. Master phone icon
    x0 = 40
    icon_big = rounded_icon(master, 280)
    canvas.alpha_composite(icon_big.resize((p(280), p(280)), Image.LANCZOS), (p(x0), p(120)))
    d = ImageDraw.Draw(canvas)
    d.text((p(x0 + 140), p(412)), "Phone icon", font=ml.font(p(16), "SemiBold"), fill=(71, 85, 105, 255), anchor="ma")

    # 2. Android adaptive previews: background + foreground, masked.
    def adaptive(shape: str, size: int) -> Image.Image:
        comp = bg.copy().convert("RGBA")
        comp.alpha_composite(fg)
        comp = comp.resize((size * 2, size * 2), Image.LANCZOS)
        mask = Image.new("L", (size * 2, size * 2), 0)
        md = ImageDraw.Draw(mask)
        if shape == "circle":
            md.ellipse([0, 0, size * 2 - 1, size * 2 - 1], fill=255)
        else:
            md.rounded_rectangle([0, 0, size * 2 - 1, size * 2 - 1], radius=int(size * 2 * 0.25), fill=255)
        mask = mask.resize((size, size), Image.LANCZOS)
        comp = comp.resize((size, size), Image.LANCZOS)
        comp.putalpha(mask)
        return comp

    ax = 380
    canvas.alpha_composite(adaptive("circle", 240), (p(ax), p(140)))
    canvas.alpha_composite(adaptive("squircle", 240), (p(ax + 290), p(140)))
    d = ImageDraw.Draw(canvas)
    d.text((p(ax + 120), p(392)), "Android circle", font=ml.font(p(16), "SemiBold"), fill=(71, 85, 105, 255), anchor="ma")
    d.text((p(ax + 410), p(392)), "Android rounded square", font=ml.font(p(16), "SemiBold"),
           fill=(71, 85, 105, 255), anchor="ma")

    # 3. Themed (monochrome) icon on a tinted pill.
    tx, ty = 980, 140
    pill = Image.new("RGBA", (p(200), p(200)), (0, 0, 0, 0))
    ImageDraw.Draw(pill).rounded_rectangle([0, 0, pill.width - 1, pill.height - 1], radius=p(100), fill=(30, 58, 138, 255))
    canvas.alpha_composite(pill, (p(tx), p(ty)))
    tam = mono.resize((p(170), p(170)), Image.LANCZOS).copy()
    # Tint the white silhouette light blue.
    r, g, b, a = tam.split()
    tam = Image.merge("RGBA", (r.point(lambda v: 191), g.point(lambda v: 219), b.point(lambda v: 254), a))
    canvas.alpha_composite(tam, (p(tx + 15), p(ty + 15)))
    d = ImageDraw.Draw(canvas)
    d.text((p(tx + 100), p(352)), "Themed icon", font=ml.font(p(16), "SemiBold"), fill=(71, 85, 105, 255), anchor="ma")

    # 4. Small sizes on a strip.
    strip = ml.vgrad(p(400), p(150), [(0.0, (30, 64, 175)), (0.5, (91, 76, 196)), (1.0, (10, 22, 48))])
    sm = Image.new("L", strip.size, 0)
    ImageDraw.Draw(sm).rounded_rectangle([0, 0, strip.width - 1, strip.height - 1], radius=p(24), fill=255)
    strip.putalpha(sm)
    canvas.alpha_composite(strip, (p(40), p(452)))
    d = ImageDraw.Draw(canvas)
    cx = 70
    for sz in (96, 64, 48, 36):
        sm_ic = rounded_icon(master, 256).resize((p(sz), p(sz)), Image.LANCZOS)
        canvas.alpha_composite(sm_ic, (p(cx), p(452 + (150 - sz) / 2)))
        cx += sz + 26
    d.text((p(1110), p(512)), "Small sizes", font=ml.font(p(16), "SemiBold"), fill=(71, 85, 105, 255))

    canvas.convert("RGB").resize((pw, ph), Image.LANCZOS).save(out, optimize=True)


def main() -> None:
    os.makedirs(ASSETS, exist_ok=True)
    master = ml.icon_watch_pin()  # RGB 1024
    master.save(os.path.join(ASSETS, "icon.png"), optimize=True)
    master.save(os.path.join(ASSETS, "splash-icon.png"), optimize=True)

    fg = make_foreground()
    fg.save(os.path.join(ASSETS, "android-icon-foreground.png"), optimize=True)

    bg = make_background()
    bg.save(os.path.join(ASSETS, "android-icon-background.png"), optimize=True)

    mono = make_monochrome()
    mono.save(os.path.join(ASSETS, "android-icon-monochrome.png"), optimize=True)

    fav = rounded_icon(master, 96)
    fav.save(os.path.join(ASSETS, "favicon.png"), optimize=True)

    make_android_preview(master, fg, bg, mono, os.path.join(HERE, "android-preview.png"))
    print("Assets written to", ASSETS)


if __name__ == "__main__":
    main()
