"""Нарезка листа иконок с зелёным фоном (#00FF00) на отдельные PNG с прозрачностью.

Пример:
  python scripts/slice-icons.py лист.png --cols 3 --rows 3 --size 256 --out src/renderer/src/assets/icons \
      --names clean apps startup disk dupes tweaks tools fixes assistant

Что делает: убирает зелёный фон (мягкий край + подавление зелёного отлива на краях), находит иконки по
проекциям (устойчиво к неидеальной сетке, при сбое режет на ровные клетки), обрезает пустые поля, вписывает
каждую в квадрат с одинаковым отступом и сохраняет PNG и WebP заданного размера.
"""
import argparse
import os
import sys

from PIL import Image, ImageChops


def key_green(img: Image.Image, lo: float, hi: float) -> Image.Image:
    """RGBA без зелёного фона: альфа считается по тому, насколько зелёный канал выше красного и синего."""
    r, g, b = img.convert("RGB").split()
    d = ImageChops.subtract(g, ImageChops.lighter(r, b))  # у чистого фона ≈255, у иконок заметно меньше
    span = max(hi - lo, 1.0)
    alpha = d.point(lambda v: int(round(255 * (1.0 - min(max((v - lo) / span, 0.0), 1.0)))))
    # Подавление отлива: на краях зелёный не выше max(r, b), иначе по контуру остаётся салатовая кайма.
    g_clamped = ImageChops.darker(g, ImageChops.lighter(r, b))
    edge = alpha.point(lambda v: 255 if v < 255 else 0)
    g2 = Image.composite(g_clamped, g, edge)
    return Image.merge("RGBA", (r, g2, b, alpha))


def despill(img: Image.Image) -> Image.Image:
    """Повторная чистка после ресайза: интерполяция на краях снова может дать зелёный оттенок."""
    r, g, b, al = img.split()
    g_clamped = ImageChops.darker(g, ImageChops.lighter(r, b))
    edge = al.point(lambda v: 255 if v < 255 else 0)
    return Image.merge("RGBA", (r, Image.composite(g_clamped, g, edge), b, al))


def bands(mask_1d: list[bool], expected: int, min_len: int) -> list[tuple[int, int]] | None:
    """Участки подряд идущих «занятых» строк/столбцов. None, если их число не совпало с ожидаемым."""
    runs, start = [], None
    for i, v in enumerate(mask_1d):
        if v and start is None:
            start = i
        elif not v and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(mask_1d)))
    runs = [r for r in runs if r[1] - r[0] >= min_len]
    return runs if len(runs) == expected else None


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("src")
    p.add_argument("--cols", type=int, default=3)
    p.add_argument("--rows", type=int, default=3)
    p.add_argument("--size", type=int, default=256, help="сторона итоговой иконки, px")
    p.add_argument("--pad", type=float, default=0.06, help="поле вокруг иконки, доля стороны")
    p.add_argument("--lo", type=float, default=40, help="порог: ниже — точно иконка")
    p.add_argument("--hi", type=float, default=140, help="порог: выше — точно фон")
    p.add_argument("--out", default="icons-out")
    p.add_argument("--names", nargs="*")
    p.add_argument("--webp", action="store_true", help="сохранять ещё и WebP")
    a = p.parse_args()

    rgba = key_green(Image.open(a.src), a.lo, a.hi)
    w, h = rgba.size
    mask_img = rgba.getchannel("A").point(lambda v: 255 if v > 25 else 0)
    data = mask_img.tobytes()
    row_busy = [any(data[y * w : (y + 1) * w]) for y in range(h)]
    col_busy = [any(data[x::w]) for x in range(w)]

    rows = bands(row_busy, a.rows, max(8, h // 60))
    cols = bands(col_busy, a.cols, max(8, w // 60))
    if rows is None or cols is None:
        print("сетка по проекциям не нашлась, режу на ровные клетки", file=sys.stderr)
        rows = [(i * h // a.rows, (i + 1) * h // a.rows) for i in range(a.rows)]
        cols = [(i * w // a.cols, (i + 1) * w // a.cols) for i in range(a.cols)]

    os.makedirs(a.out, exist_ok=True)
    n = 0
    for ri, (y0, y1) in enumerate(rows):
        for ci, (x0, x1) in enumerate(cols):
            cell = rgba.crop((x0, y0, x1, y1))
            box = mask_img.crop((x0, y0, x1, y1)).getbbox()
            if not box:
                continue
            crop = cell.crop(box)
            cw, ch = crop.size
            side = int(max(ch, cw) / (1 - 2 * a.pad))
            canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
            canvas.paste(crop, ((side - cw) // 2, (side - ch) // 2))
            canvas = despill(canvas.resize((a.size, a.size), Image.LANCZOS))
            name = a.names[n] if a.names and n < len(a.names) else f"icon-{n + 1}"
            canvas.save(os.path.join(a.out, f"{name}.png"), optimize=True)
            if a.webp:
                canvas.save(os.path.join(a.out, f"{name}.webp"), quality=90, method=6)
            n += 1
    print(f"готово: {n} иконок -> {a.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
