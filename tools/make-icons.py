# GFTV FURST app icon. Flat, in the GFTV icon family (OneLink's OLG, HelloEvents'
# GHE): a glyph over the multicolour GFTV wordmark, on the #fedc00 background.
#
# The glyph is the furry convention status tracker: a globe (cons the world
# over), a red map pin with a paw print in it (a con, somewhere), and a green
# tick badge (its status, kept up to date).
#
# The wordmark is not redrawn: it is copied pixel for pixel from OneLink GFTV's
# OLG-main.png (gftv-linktree), so the four letters match the sister icons
# exactly without needing Arial Black installed. Pass that file's path as the
# second argument.
#
# Everything sits inside a centred circle of 40% radius, the maskable icon safe
# zone, so the icon survives being cropped to a circle with nothing cut off.
#
# Usage, from the project root:
#   python3 tools/make-icons.py main-site path/to/gftv-linktree/main-site/OLG-main.png
import math
import sys
from PIL import Image, ImageDraw

SIZE = 1024
SS = 4                                  # supersampling, for smooth edges
SAFE_RADIUS = 0.40 * SIZE - 8
BACKGROUND = (254, 220, 0)              # #fedc00
CARD = '#ffffff'
BLUE = '#2cabe1'                        # sister icon blue
BLUE_LIGHT = '#e1f3fc'
RED = '#fd0000'                         # the G of the wordmark
RED_DARK = '#c40000'
GREEN = '#17ad1b'                       # the T of the wordmark
WORDMARK_TOP, WORDMARK_BOTTOM = 690, 852


def s(value):
    return round(value * SS)


def draw_glyph():
    big = Image.new('RGBA', (SIZE * SS, SIZE * SS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(big)

    # The globe: a pale disc, blue rim, two parallels, the equator, and three
    # meridians, all clipped to the disc.
    gx, gy, gr = 486, 430, 196
    globe = Image.new('L', big.size, 0)
    ImageDraw.Draw(globe).ellipse((s(gx - gr), s(gy - gr), s(gx + gr), s(gy + gr)), fill=255)
    lines = Image.new('RGBA', big.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(lines)
    ld.ellipse((s(gx - gr), s(gy - gr), s(gx + gr), s(gy + gr)), fill=BLUE_LIGHT)
    w = s(14)
    ld.line((s(gx - gr), s(gy), s(gx + gr), s(gy)), fill=BLUE, width=w)
    for dy in (-105, 105):
        ld.line((s(gx - gr), s(gy + dy), s(gx + gr), s(gy + dy)), fill=BLUE, width=w)
    ld.line((s(gx), s(gy - gr), s(gx), s(gy + gr)), fill=BLUE, width=w)
    for rx in (98, 170):
        ld.ellipse((s(gx - rx), s(gy - gr), s(gx + rx), s(gy + gr)), outline=BLUE, width=w)
    big.paste(lines, (0, 0), globe)
    # White halo then the rim, like OneLink's card outline.
    draw.ellipse((s(gx - gr), s(gy - gr), s(gx + gr), s(gy + gr)), outline=BLUE, width=s(24))

    # The map pin: a white halo, the red teardrop, and a white paw in its head.
    px, py, pr, tip = 612, 282, 92, 470
    def teardrop(d, cx, cy, r, tip_y, fill):
        d.ellipse((s(cx - r), s(cy - r), s(cx + r), s(cy + r)), fill=fill)
        # Tangent points from the tip to the circle.
        dist = tip_y - cy
        angle = math.asin(r / dist)
        tx = r * math.cos(angle)
        ty = cy + r * math.sin(angle)
        d.polygon([(s(cx - tx), s(ty)), (s(cx + tx), s(ty)), (s(cx), s(tip_y))], fill=fill)
    teardrop(draw, px, py, pr + 16, tip + 22, CARD)
    teardrop(draw, px, py, pr, tip, RED)
    # Paw: the main pad and four toes.
    draw.ellipse((s(px - 40), s(py - 2), s(px + 40), s(py + 54)), fill=CARD)
    for tx, ty, rr in ((-50, -26, 17), (-19, -52, 18), (19, -52, 18), (50, -26, 17)):
        draw.ellipse((s(px + tx - rr), s(py + ty - rr * 1.2), s(px + tx + rr), s(py + ty + rr * 1.2)), fill=CARD)

    # The status badge: a green disc with a white tick, over the globe's lower left.
    bx, by, br = 330, 566, 76
    draw.ellipse((s(bx - br - 16), s(by - br - 16), s(bx + br + 16), s(by + br + 16)), fill=CARD)
    draw.ellipse((s(bx - br), s(by - br), s(bx + br), s(by + br)), fill=GREEN)
    draw.line([(s(bx - 36), s(by + 2)), (s(bx - 10), s(by + 30)), (s(bx + 38), s(by - 28))],
              fill=CARD, width=s(22), joint='curve')
    for cx, cy in ((bx - 36, by + 2), (bx + 38, by - 28)):
        draw.ellipse((s(cx - 11), s(cy - 11), s(cx + 11), s(cy + 11)), fill=CARD)

    return big.resize((SIZE, SIZE), Image.LANCZOS)


def render(output_directory, wordmark_source):
    icon = Image.new('RGBA', (SIZE, SIZE), BACKGROUND + (255,))
    glyph = draw_glyph()
    icon.alpha_composite(glyph)
    source = Image.open(wordmark_source).convert('RGBA')
    band = source.crop((0, WORDMARK_TOP, SIZE, WORDMARK_BOTTOM))
    icon.paste(band, (0, WORDMARK_TOP))

    # Check the safe circle: nothing painted beyond it.
    alpha = glyph.getchannel('A').load()
    farthest = 0.0
    for y in range(0, SIZE, 2):
        for x in range(0, SIZE, 2):
            if alpha[x, y] > 8:
                farthest = max(farthest, math.hypot(x - SIZE / 2, y - SIZE / 2))
    print(f'glyph reaches {farthest:.0f}px from the centre (safe circle {SAFE_RADIUS:.0f}px)')
    if farthest > SAFE_RADIUS:
        raise SystemExit('glyph leaves the maskable safe circle')

    icon = icon.convert('RGB')
    icon.save(f'{output_directory}/GFC-main.png', optimize=True)
    for size in (512, 192, 180):
        icon.resize((size, size), Image.LANCZOS).save(f'{output_directory}/GFC-{size}.png', optimize=True)
    icon.resize((256, 256), Image.LANCZOS).save(f'{output_directory}/favicon.ico', sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    # Windows tiles (browserconfig.xml).
    icon.resize((310, 310), Image.LANCZOS).save(f'{output_directory}/tile.png', optimize=True)
    wide = Image.new('RGB', (620, 300), BACKGROUND)
    wide.paste(icon.resize((300, 300), Image.LANCZOS), (160, 0))
    wide.save(f'{output_directory}/tile-wide.png', optimize=True)


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else 'main-site'
    src = sys.argv[2] if len(sys.argv) > 2 else '../gftv-linktree/main-site/OLG-main.png'
    render(out, src)
