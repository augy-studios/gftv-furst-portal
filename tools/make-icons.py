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
SUPERSAMPLING = 4                       # draw at 4x size, then shrink, for smooth edges
SAFE_RADIUS = 0.40 * SIZE - 8
BACKGROUND = (254, 220, 0)              # #fedc00
CARD = '#ffffff'
BLUE = '#2cabe1'                        # sister icon blue
BLUE_LIGHT = '#e1f3fc'
RED = '#fd0000'                         # the G of the wordmark
RED_DARK = '#c40000'
GREEN = '#17ad1b'                       # the T of the wordmark
WORDMARK_TOP = 690
# The globe sits centred left to right; the pin and the badge are placed
# relative to it, so the whole glyph moves with it.
GLOBE_X = SIZE // 2
GLOBE_Y = 430
GLOBE_RADIUS = 196
WORDMARK_BOTTOM = 852


def scaled(value):
    """Convert a coordinate on the 1024 grid to the supersampled canvas."""
    return round(value * SUPERSAMPLING)


def circle_box(center_x, center_y, radius):
    """The bounding box of a circle, in supersampled pixels."""
    return (
        scaled(center_x - radius),
        scaled(center_y - radius),
        scaled(center_x + radius),
        scaled(center_y + radius),
    )


def draw_teardrop(pen, center_x, center_y, radius, tip_y, fill):
    """Draw a map pin shape: a circle with a point below it.

    The point is joined to the circle along the two tangent lines from the tip,
    which is why there is a little trigonometry here.
    """
    pen.ellipse(circle_box(center_x, center_y, radius), fill=fill)
    distance_to_tip = tip_y - center_y
    angle = math.asin(radius / distance_to_tip)
    tangent_offset_x = radius * math.cos(angle)
    tangent_y = center_y + radius * math.sin(angle)
    pen.polygon(
        [
            (scaled(center_x - tangent_offset_x), scaled(tangent_y)),
            (scaled(center_x + tangent_offset_x), scaled(tangent_y)),
            (scaled(center_x), scaled(tip_y)),
        ],
        fill=fill,
    )


def draw_globe(canvas, pen):
    """Draw the globe: a pale disc, blue rim, two parallels, the equator and
    three meridians, with the lines clipped to the disc."""
    globe_x, globe_y, globe_radius = GLOBE_X, GLOBE_Y, GLOBE_RADIUS
    clip_mask = Image.new('L', canvas.size, 0)
    ImageDraw.Draw(clip_mask).ellipse(circle_box(globe_x, globe_y, globe_radius), fill=255)
    lines = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    line_pen = ImageDraw.Draw(lines)
    line_pen.ellipse(circle_box(globe_x, globe_y, globe_radius), fill=BLUE_LIGHT)
    line_width = scaled(14)
    left = scaled(globe_x - globe_radius)
    right = scaled(globe_x + globe_radius)
    for offset_y in (-105, 0, 105):
        line_y = scaled(globe_y + offset_y)
        line_pen.line((left, line_y, right, line_y), fill=BLUE, width=line_width)
    line_pen.line(
        (scaled(globe_x), scaled(globe_y - globe_radius), scaled(globe_x), scaled(globe_y + globe_radius)),
        fill=BLUE,
        width=line_width,
    )
    for radius_x in (98, 170):
        line_pen.ellipse(
            (
                scaled(globe_x - radius_x),
                scaled(globe_y - globe_radius),
                scaled(globe_x + radius_x),
                scaled(globe_y + globe_radius),
            ),
            outline=BLUE,
            width=line_width,
        )
    canvas.paste(lines, (0, 0), clip_mask)
    # The rim goes on last so it covers the ends of the lines.
    pen.ellipse(circle_box(globe_x, globe_y, globe_radius), outline=BLUE, width=scaled(24))


def draw_pin(pen):
    """Draw the red map pin, with a white halo behind it and a paw in its head."""
    # Up and to the right of the globe's centre, its tip resting on the globe.
    pin_x, pin_y, pin_radius, pin_tip_y = GLOBE_X + 126, GLOBE_Y - 148, 92, GLOBE_Y + 40
    draw_teardrop(pen, pin_x, pin_y, pin_radius + 16, pin_tip_y + 22, CARD)
    draw_teardrop(pen, pin_x, pin_y, pin_radius, pin_tip_y, RED)
    # Paw: the main pad, then four toes (offset x, offset y, radius).
    pen.ellipse(
        (scaled(pin_x - 40), scaled(pin_y - 2), scaled(pin_x + 40), scaled(pin_y + 54)),
        fill=CARD,
    )
    for offset_x, offset_y, toe_radius in ((-50, -26, 17), (-19, -52, 18), (19, -52, 18), (50, -26, 17)):
        pen.ellipse(
            (
                scaled(pin_x + offset_x - toe_radius),
                scaled(pin_y + offset_y - toe_radius * 1.2),
                scaled(pin_x + offset_x + toe_radius),
                scaled(pin_y + offset_y + toe_radius * 1.2),
            ),
            fill=CARD,
        )


def draw_status_badge(pen):
    """Draw the green disc with a white tick, over the globe's lower left."""
    # Down and to the left of the globe's centre, overlapping its rim.
    badge_x, badge_y, badge_radius = GLOBE_X - 156, GLOBE_Y + 136, 76
    pen.ellipse(circle_box(badge_x, badge_y, badge_radius + 16), fill=CARD)
    pen.ellipse(circle_box(badge_x, badge_y, badge_radius), fill=GREEN)
    tick_points = [
        (scaled(badge_x - 36), scaled(badge_y + 2)),
        (scaled(badge_x - 10), scaled(badge_y + 30)),
        (scaled(badge_x + 38), scaled(badge_y - 28)),
    ]
    pen.line(tick_points, fill=CARD, width=scaled(22), joint='curve')
    # Round caps on both ends of the tick.
    for cap_x, cap_y in ((badge_x - 36, badge_y + 2), (badge_x + 38, badge_y - 28)):
        pen.ellipse(circle_box(cap_x, cap_y, 11), fill=CARD)


def draw_glyph():
    """Draw the globe, pin and badge on a transparent canvas and return it at
    the final size."""
    canvas = Image.new('RGBA', (SIZE * SUPERSAMPLING, SIZE * SUPERSAMPLING), (0, 0, 0, 0))
    pen = ImageDraw.Draw(canvas)
    draw_globe(canvas, pen)
    draw_pin(pen)
    draw_status_badge(pen)
    return canvas.resize((SIZE, SIZE), Image.LANCZOS)


def render(output_directory, wordmark_source):
    """Build every icon file into output_directory.

    The wordmark band is copied from the sister icon, the glyph is checked to
    stay inside the maskable safe circle, then each size is saved.
    """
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
    icon.resize((256, 256), Image.LANCZOS).save(
        f'{output_directory}/favicon.ico', sizes=[(16, 16), (32, 32), (48, 48), (64, 64)]
    )
    # Windows tiles (browserconfig.xml).
    icon.resize((310, 310), Image.LANCZOS).save(f'{output_directory}/tile.png', optimize=True)
    wide = Image.new('RGB', (620, 300), BACKGROUND)
    wide.paste(icon.resize((300, 300), Image.LANCZOS), (160, 0))
    wide.save(f'{output_directory}/tile-wide.png', optimize=True)


if __name__ == '__main__':
    output_directory = 'main-site'
    if len(sys.argv) > 1:
        output_directory = sys.argv[1]
    wordmark_source = '../gftv-linktree/main-site/OLG-main.png'
    if len(sys.argv) > 2:
        wordmark_source = sys.argv[2]
    render(output_directory, wordmark_source)
