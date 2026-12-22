"""
Cult Cleaner — NSIS bitmap generator (dark, matches the app's #0C0C0E).

Run from anywhere:   python resources/generate_bitmaps.py
Needs:               pip install pillow      (+ resources/icon.png)

Produces (24-bit BMP, the only format NSIS accepts):
  resources/installerSidebar.bmp    164 x 314   welcome / finish page
  resources/uninstallerSidebar.bmp  164 x 314
  resources/installerHeader.bmp     150 x 57    header strip of inner pages

Every bitmap is drawn at 3x and downsampled with LANCZOS for smooth edges, and
its background is EXACTLY the page colour (12, 12, 14) so there is no visible
seam between the picture and the page (page colour = MUI_BGCOLOR 0C0C0E).
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
BG = (12, 12, 14)
SS = 3  # supersampling factor

FONT_BOLD = [
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/seguisb.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
FONT_REG = [
    "C:/Windows/Fonts/segoeui.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def font(candidates, size):
    for path in candidates:
        try:
            return ImageFont.truetype(path, size * SS)
        except OSError:
            continue
    return ImageFont.load_default()


def load_icon(size):
    path = HERE / "icon.png"
    icon = Image.open(path).convert("RGBA")
    return icon.resize((size * SS, size * SS), Image.Resampling.LANCZOS)


def spaced_text(draw, xy_center, text, fnt, fill, tracking=0.0):
    """Centre text horizontally with letter-spacing (tracking in px, pre-SS)."""
    gap = tracking * SS
    widths = [draw.textlength(ch, font=fnt) for ch in text]
    total = sum(widths) + gap * (len(text) - 1)
    x = xy_center[0] - total / 2
    y = xy_center[1]
    for ch, w in zip(text, widths):
        draw.text((x, y), ch, font=fnt, fill=fill)
        x += w + gap


def glow(size, center, radius, color, alpha, blur):
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    cx, cy = center
    d.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=color + (alpha,))
    return layer.filter(ImageFilter.GaussianBlur(blur))


def create_sidebar(out_path, mode):
    w, h = 164 * SS, 314 * SS
    accent = (255, 122, 0) if mode == "install" else (236, 92, 80)
    img = Image.new("RGBA", (w, h), BG + (255,))

    # soft accent bloom behind the logo; fades to exactly BG at the borders
    img.alpha_composite(glow((w, h), (w // 2, 128 * SS), 62 * SS, accent, 70, 26 * SS))

    # logo with a soft drop shadow
    icon_px = 68
    icon = load_icon(icon_px)
    ix, iy = (w - icon.width) // 2, 94 * SS
    shadow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse(
        [ix + 6 * SS, iy + icon.height - 4 * SS, ix + icon.width - 6 * SS, iy + icon.height + 8 * SS],
        fill=(0, 0, 0, 170),
    )
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(7 * SS)))
    img.alpha_composite(icon, (ix, iy))

    d = ImageDraw.Draw(img)

    # CULT+CLEANER: плюс — акцент, как в шапке приложения.
    f_brand = font(FONT_BOLD, 12)
    parts = [("CULT", (245, 245, 247, 255)), ("+", accent + (255,)), ("CLEANER", (245, 245, 247, 255))]
    brand_gap = 1.1 * SS
    widths = [sum(d.textlength(ch, font=f_brand) for ch in text) + brand_gap * (len(text) - 1) for text, _ in parts]
    total = sum(widths) + brand_gap * (len(parts) - 1)
    bx = w / 2 - total / 2
    for (text, color), width in zip(parts, widths):
        x = bx
        for ch in text:
            d.text((x, 182 * SS), ch, font=f_brand, fill=color)
            x += d.textlength(ch, font=f_brand) + brand_gap
        bx += width + brand_gap

    tagline = "ОПТИМИЗАЦИЯ WINDOWS" if mode == "install" else "УДАЛЕНИЕ ПРОГРАММЫ"
    f_sub = font(FONT_BOLD, 7)
    tw = d.textlength(tagline, font=f_sub)
    d.text(((w - tw) / 2, 204 * SS), tagline, font=f_sub, fill=(150, 150, 165, 255))

    # hairline with an accent core
    ly = 222 * SS
    d.line([(30 * SS, ly), (w - 30 * SS, ly)], fill=(255, 255, 255, 26), width=SS)
    d.line([(w // 2 - 18 * SS, ly), (w // 2 + 18 * SS, ly)], fill=accent + (200,), width=SS)

    if mode == "install":
        features = ["Очистка и твики", "Автозагрузка", "ИИ-ассистент"]
        f_feat = font(FONT_REG, 8)
        for i, text in enumerate(features):
            y = (242 + i * 18) * SS
            d.ellipse([28 * SS, y + 3 * SS, 33 * SS, y + 8 * SS], fill=accent + (215,))
            d.text((39 * SS, y), text, font=f_feat, fill=(196, 198, 208, 255))
    else:
        f_note = font(FONT_REG, 7)
        note = "Настройки и лицензия сохранятся"
        nw = d.textlength(note, font=f_note)
        d.text(((w - nw) / 2, 245 * SS), note, font=f_note, fill=(150, 150, 165, 255))

    out = img.resize((164, 314), Image.Resampling.LANCZOS).convert("RGB")
    out.save(out_path, "BMP")
    print(f"Generated {out_path} (164x314)")


def create_header(out_path):
    w, h = 150 * SS, 57 * SS
    img = Image.new("RGBA", (w, h), BG + (255,))
    icon = load_icon(38)
    ix, iy = w - icon.width - 14 * SS, (h - icon.height) // 2
    img.alpha_composite(glow((w, h), (ix + icon.width // 2, h // 2), 26 * SS, (255, 122, 0), 55, 14 * SS))
    img.alpha_composite(icon, (ix, iy))
    d = ImageDraw.Draw(img)

    # Знак CULT+CLEANER слева от иконки: заполняет пустой левый край шапки.
    f_brand = font(FONT_BOLD, 9)
    parts = [("CULT", (245, 245, 247, 255)), ("+", (255, 122, 0, 255)), ("CLEANER", (245, 245, 247, 255))]
    gap = 0.8 * SS
    x = 8 * SS
    for text, color in parts:
        for ch in text:
            d.text((x, 17 * SS), ch, font=f_brand, fill=color)
            x += d.textlength(ch, font=f_brand) + gap

    # Акцентная линия на всю ширину картинки: слева плавно проявляется из фона, справа доходит до края без обрыва.
    ly = h - 4 * SS
    accent = (255, 122, 0)
    for px in range(w):
        a = min(1.0, (px / (w - 1)) / 0.45)
        for dy, k in ((0, 1.0), (1, 1.0), (2, 1.0), (3, 1.0), (4, 1.0), (5, 1.0)):
            c = tuple(int(BG[i] + (accent[i] - BG[i]) * a * k) for i in range(3))
            d.point((px, ly + dy), fill=c + (255,))
    out = img.resize((150, 57), Image.Resampling.LANCZOS).convert("RGB")
    out.save(out_path, "BMP")
    print(f"Generated {out_path} (150x57)")


if __name__ == "__main__":
    create_sidebar(HERE / "installerSidebar.bmp", "install")
    create_sidebar(HERE / "uninstallerSidebar.bmp", "uninstall")
    create_header(HERE / "installerHeader.bmp")
