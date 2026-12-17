"""Makes tests/fixtures/scanned/Signals - scanned handout.pdf: two pages that are only images (no text
layer), like a photocopied handout, for the "Read scanned pages" path. Fictional content.

    python scripts/make-scanned-pdf.py
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "tests", "fixtures", "scanned")
FONT = "C:/Windows/Fonts/arial.ttf" if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

PAGES = [
    [
        ("h", "Signals and Systems - Handout 2"),
        ("h", "The Fourier transform"),
        ("p", "The Fourier transform writes a signal as a sum of sinusoids."),
        ("p", "Each frequency has an amplitude and a phase."),
        ("p", "A linear time-invariant system multiplies each frequency"),
        ("p", "by its transfer function, evaluated on the imaginary axis."),
        ("p", "The system is stable when all poles of the transfer function"),
        ("p", "lie in the left half plane."),
    ],
    [
        ("h", "Convolution"),
        ("p", "Convolution in time is multiplication in frequency."),
        ("p", "The impulse response is the inverse Fourier transform"),
        ("p", "of the transfer function."),
        ("p", "Sampling faster than twice the highest frequency"),
        ("p", "avoids aliasing (the Nyquist rate)."),
    ],
]


def page(lines):
    img = Image.new("L", (1240, 1754), 250)  # A4 at 150 dpi, off-white like a photocopy
    d = ImageDraw.Draw(img)
    y = 140
    for kind, text in lines:
        f = ImageFont.truetype(FONT, 44 if kind == "h" else 34)
        d.text((120, y), text, fill=25, font=f)
        y += 90 if kind == "h" else 62
    return img.filter(ImageFilter.GaussianBlur(0.6)).convert("RGB")


os.makedirs(OUT, exist_ok=True)
imgs = [page(p) for p in PAGES]
path = os.path.join(OUT, "Signals - scanned handout.pdf")
imgs[0].save(path, save_all=True, append_images=imgs[1:], resolution=150)
print(path, os.path.getsize(path), "bytes")
