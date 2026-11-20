"""Generate VoxMind desktop PNG and multi-resolution ICO icons using Pillow."""

from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw


ASSETS_DIR = Path(__file__).resolve().parents[1] / "assets"


def _lerp_color(top: tuple[int, int, int], bottom: tuple[int, int, int], t: float) -> tuple[int, int, int, int]:
    r = int(round(top[0] + (bottom[0] - top[0]) * t))
    g = int(round(top[1] + (bottom[1] - top[1]) * t))
    b = int(round(top[2] + (bottom[2] - top[2]) * t))
    return (r, g, b, 255)


def render_icon(size: int = 256) -> Image.Image:
    scale = 4
    canvas_size = size * scale
    img = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = int(canvas_size * 0.04)
    radius = int(canvas_size * 0.22)
    draw.rounded_rectangle(
        [pad, pad, canvas_size - pad, canvas_size - pad],
        radius=radius,
        fill=(255, 253, 247, 255),
        outline=(231, 224, 212, 255),
        width=max(4, canvas_size // 64),
    )

    # Render waveform mask matching icon.svg proportions on a 76x76 grid
    mask = Image.new("L", (canvas_size, canvas_size), 0)
    mdraw = ImageDraw.Draw(mask)
    unit = (canvas_size - 2 * pad) / 76.0
    ox = pad + 2.0 * unit
    oy = pad + 6.0 * unit

    def s(x: float, y: float) -> tuple[int, int]:
        return (int(round(ox + x * unit)), int(round(oy + y * unit)))

    # Outer dots
    for cx, cy in ((3.0, 32.0), (69.0, 32.0)):
        x0, y0 = s(cx - 3.0, cy - 3.0)
        x1, y1 = s(cx + 3.0, cy + 3.0)
        mdraw.ellipse([x0, y0, x1, y1], fill=255)

    # 5 vertical pill bars
    bars = [
        (15.0, 21.0, 6.0, 22.0),
        (25.0, 11.0, 6.0, 42.0),
        (35.0, 3.0, 6.0, 58.0),
        (45.0, 13.0, 6.0, 38.0),
        (55.0, 22.0, 6.0, 20.0),
    ]
    for bx, by, bw, bh in bars:
        x0, y0 = s(bx, by)
        x1, y1 = s(bx + bw, by + bh)
        mdraw.rounded_rectangle([x0, y0, x1, y1], radius=int(round(3.0 * unit)), fill=255)

    # Vertical mint-to-blue gradient fill masked to waveform
    grad = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    top_rgb = (99, 200, 155)     # #63C89B
    bot_rgb = (77, 150, 255)     # #4D96FF
    gdraw = ImageDraw.Draw(grad)
    y_start = int(round(oy + 3.0 * unit))
    y_end = int(round(oy + 61.0 * unit))
    span = max(1, y_end - y_start)
    for y in range(y_start, y_end + 1):
        t = (y - y_start) / span
        gdraw.line([(0, y), (canvas_size, y)], fill=_lerp_color(top_rgb, bot_rgb, t))

    img.paste(grad, (0, 0), mask)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    master = render_icon(256)
    master.save(ASSETS_DIR / "icon.png", format="PNG")
    render_icon(32).save(ASSETS_DIR / "tray.png", format="PNG")
    master.save(
        ASSETS_DIR / "icon.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"Generated desktop icons in {ASSETS_DIR}")


if __name__ == "__main__":
    main()
