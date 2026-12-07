"""Draws the app icons: a faceted gold gem on plum. Run: python tools/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
PLUM = (74, 31, 64)
SS = 4  # supersampling for smooth edges

# Gem in unit coordinates, centred on 0.5, 0.5.
DY = -0.04
P = {k: (x, y + DY) for k, (x, y) in {
    "tl": (0.35, 0.30), "tm": (0.50, 0.30), "tr": (0.65, 0.30),
    "gl": (0.22, 0.42), "g1": (0.42, 0.42), "g2": (0.58, 0.42), "gr": (0.78, 0.42),
    "c": (0.50, 0.78),
}.items()}
FACETS = [
    (("tl", "gl", "g1"), (214, 160, 66)),
    (("tl", "tm", "g1"), (240, 200, 110)),
    (("tm", "g2", "g1"), (252, 228, 160)),
    (("tm", "tr", "g2"), (236, 192, 100)),
    (("tr", "gr", "g2"), (196, 138, 48)),
    (("gl", "g1", "c"), (200, 144, 54)),
    (("g1", "g2", "c"), (232, 184, 92)),
    (("g2", "gr", "c"), (170, 112, 36)),
]
OUTLINE = ("tl", "tr", "gr", "c", "gl")
LINES = [("gl", "gr"), ("tl", "g1"), ("tm", "g1"), ("tm", "g2"), ("tr", "g2"), ("g1", "c"), ("g2", "c")]


def gem(size, scale=1.0, bg=PLUM, mono=False):
    n = size * SS
    img = Image.new("RGBA", (n, n), bg + (255,) if bg else (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def pt(k):
        x, y = P[k]
        return (n * (0.5 + (x - 0.5) * scale), n * (0.5 + (y - 0.5) * scale))

    if mono:
        d.polygon([pt(k) for k in OUTLINE], fill=(255, 255, 255, 255))
        w = max(1, int(n * 0.018 * scale))
        for a, b in LINES:
            d.line([pt(a), pt(b)], fill=(0, 0, 0, 0), width=w)
    else:
        for keys, colour in FACETS:
            d.polygon([pt(k) for k in keys], fill=colour + (255,))
        w = max(1, int(n * 0.008 * scale))
        for a, b in LINES:
            d.line([pt(a), pt(b)], fill=(120, 70, 20, 255), width=w)
        d.line([pt(k) for k in OUTLINE + (OUTLINE[0],)], fill=(255, 236, 190, 255), width=w * 2, joint="curve")
    return img.resize((size, size), Image.LANCZOS)


def main():
    OUT.mkdir(exist_ok=True)
    gem(192, 1.25).save(OUT / "icon-192.png")
    gem(512, 1.25).save(OUT / "icon-512.png")
    gem(512, 1.0).save(OUT / "icon-maskable-512.png")
    gem(180, 1.25).convert("RGB").save(OUT / "apple-touch-icon.png")
    gem(96, 1.3, bg=None, mono=True).save(OUT / "badge-96.png")
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
