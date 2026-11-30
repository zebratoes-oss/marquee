"""Draws the app icons, the alert badge and the link-preview image into public/icons/.
Needs Pillow plus Limelight and Bebas Neue TTFs (Google Fonts, OFL)."""
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter
FONTS = sys.argv[1] if len(sys.argv) > 1 else "fonts"
OUT = sys.argv[2] if len(sys.argv) > 2 else "public/icons"
LIME = f"{FONTS}/Limelight.ttf"; BEB = f"{FONTS}/Bebas.ttf"
GOLD = (232, 185, 35); CRIM = (92, 8, 21); DARK = (16, 6, 8)

def bg(w, h):
    im = Image.new("RGB", (w, h), CRIM); d = ImageDraw.Draw(im)
    step = max(4, w // 40)
    for x in range(0, w, step * 3): d.rectangle([x, 0, x + step, h], fill=(70, 6, 16))
    g = Image.new("L", (w, h), 0); ImageDraw.Draw(g).ellipse([-w * .3, -h * .7, w * 1.3, h * .6], fill=110)
    g = g.filter(ImageFilter.GaussianBlur(w / 8))
    return Image.composite(Image.new("RGB", (w, h), (255, 110, 90)), im, g.point(lambda v: int(v * .45)))

def bulbs(d, box, r, gap):
    x0, y0, x1, y1 = box; n = max(1, round((x1 - x0) / gap)); m = max(1, round((y1 - y0) / gap))
    pts = [(x0 + i * (x1 - x0) / n, y0) for i in range(n + 1)] + [(x1, y0 + j * (y1 - y0) / m) for j in range(1, m + 1)]
    pts += [(x1 - i * (x1 - x0) / n, y1) for i in range(1, n + 1)] + [(x0, y1 - j * (y1 - y0) / m) for j in range(1, m)]
    for k, (x, y) in enumerate(pts):          # walk the frame so lit and dim bulbs alternate all the way round
        lit = k % 2 == 0
        if lit: d.ellipse([x - r * 1.8, y - r * 1.8, x + r * 1.8, y + r * 1.8], fill=(255, 207, 74, 70))
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 251, 224) if lit else (110, 79, 21))

def glow_text(im, text, font, c, fill=(255, 244, 200)):
    layer = Image.new("RGBA", im.size, (0, 0, 0, 0)); ImageDraw.Draw(layer).text(c, text, font=font, fill=(255, 140, 60, 255), anchor="mm")
    blur = layer.filter(ImageFilter.GaussianBlur(font.size / 9)); im.alpha_composite(blur); im.alpha_composite(blur)
    d = ImageDraw.Draw(im); d.text((c[0], c[1] + font.size * .04), text, font=font, fill=(122, 58, 0, 255), anchor="mm"); d.text(c, text, font=font, fill=fill + (255,), anchor="mm")

def icon(size, maskable=False):
    im = bg(size, size).convert("RGBA"); d = ImageDraw.Draw(im, "RGBA")
    m = size * (.18 if maskable else .1); box = [m, m * 1.05, size - m, size - m * .95]
    d.rounded_rectangle(box, radius=size * .09, fill=DARK + (255,), outline=GOLD + (255,), width=max(2, size // 60))
    i = size * .055; bulbs(d, [box[0] + i, box[1] + i, box[2] - i, box[3] - i], size * .014, size * .075)
    glow_text(im, "M", ImageFont.truetype(LIME, int(size * (.42 if maskable else .52))), (size / 2, size * .53))
    return im

for s, name in [(192, "icon-192.png"), (512, "icon-512.png"), (180, "apple-touch-icon.png")]: icon(s).convert("RGB").save(f"{OUT}/{name}")
icon(512, maskable=True).convert("RGB").save(f"{OUT}/maskable-512.png")
b = Image.new("RGBA", (96, 96), (0, 0, 0, 0)); ImageDraw.Draw(b).text((48, 50), "M", font=ImageFont.truetype(LIME, 70), fill=(255, 255, 255, 255), anchor="mm"); b.save(f"{OUT}/badge-96.png")
W, H = 1200, 630; og = bg(W, H).convert("RGBA"); d = ImageDraw.Draw(og, "RGBA")
box = [170, 120, 1030, 520]; d.rounded_rectangle(box, radius=36, fill=DARK + (255,), outline=GOLD + (255,), width=8)
bulbs(d, [box[0] + 30, box[1] + 30, box[2] - 30, box[3] - 30], 6, 34)
d.rounded_rectangle([470, 92, 730, 140], radius=24, fill=GOLD + (255,)); d.text((600, 117), "NOW PLAYING", font=ImageFont.truetype(BEB, 34), fill=(59, 10, 19), anchor="mm")
glow_text(og, "MARQUEE", ImageFont.truetype(LIME, 150), (600, 300))
d = ImageDraw.Draw(og, "RGBA"); d.rectangle([380, 390, 820, 442], fill=(248, 244, 238, 255)); d.text((600, 417), "THE MOVIE CHAIN GAME", font=ImageFont.truetype(BEB, 40), fill=(22, 17, 15), anchor="mm")
og.convert("RGB").save(f"{OUT}/og.png")
print("icons written to", OUT)
