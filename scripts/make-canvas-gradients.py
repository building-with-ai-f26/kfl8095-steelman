"""Generate the twenty gradient canvases a space can choose (G-02).

Each canvas is a vertical gradient through five colours, from the top of the
board to its bottom, under a small repeating texture. Every one runs from its
lighter end at the top to its darker end at the bottom (the builder, Dec 3), so
a set of colours listed dark first is turned over. Every colour is muted, keeping
70 percent of its chroma and lifted in lightness so its darkest end is a deep
slate rather than black, so the canvases are calmer and lighter than the
pictures (the builder, Dec 3): hatching, halftone dots,
digits, scanlines, and so on. The builder chose them on Dec 3 from a set shared
freely on Twitter. Only the colours were taken from the pictures: each texture
is redrawn here as a small SVG or CSS tile, so no picture is copied.

The CSS goes between the gradients:start and gradients:end markers in the
prototype's stylesheet, where the six pale canvases are defined. Each rule sets
--sm-paper to the middle colour, --sm-canvas-stops to the five colours (the
board reads them to choose black or white ink, ink.ts), and the same layer
lists the pale canvases set, with the light first. --sm-on-canvas-fill gives what sits on
the canvas with a see-through fill, such as + Option and a list's empty box, a nearly white one instead, and
--sm-on-canvas-pad pads an error sentence that gains that fill (app.css). --sm-swatch-size is a close-up for
the canvas picker's swatches (the builder, Dec 5): the texture as large as the page draws it, over a gradient
three times the swatch's height, so a swatch shows the middle third of its gradient.

Run from the repository root:  python3 scripts/make-canvas-gradients.py
Then run:                       python3 scripts/sync-prototype.py
"""

from pathlib import Path
import math
import random
from urllib.parse import quote

root = Path(__file__).resolve().parents[1]
SOURCE = root / "docs/prototype/source/steelman-refined.html"
START, END = "/* gradients:start */", "/* gradients:end */"
rng = random.Random(1203)


def svg(width, height, body):
    """A tile as a CSS url(), with only the characters CSS and SVG need escaped."""
    text = f"<svg xmlns='http://www.w3.org/2000/svg' width='{width}' height='{height}' viewBox='0 0 {width} {height}'>{body}</svg>"
    return 'url("data:image/svg+xml,' + quote(text, safe=" ='/:;,.-()#") .replace("#", "%23") + '")'


def wave(width, height, amplitude, opacity, color="fff", width_px=1):
    """One sine line across a tile, starting and ending at the same height and slope, so it repeats with no seam."""
    points = " ".join(f"{x:.1f},{height / 2 + amplitude * math.sin(2 * math.pi * x / width):.2f}" for x in range(0, width + 1, 2))
    return svg(width, height, f"<polyline points='{points}' fill='none' stroke='#{color}' stroke-opacity='{opacity}' stroke-width='{width_px}'/>")


def dots(width, height, centres, radius, opacity, color="fff"):
    return svg(width, height, "".join(f"<circle cx='{x}' cy='{y}' r='{radius}' fill='#{color}' fill-opacity='{opacity}'/>" for x, y in centres))


def text_tile(columns, rows, cell, characters, opacity, size):
    body = f"<g font-family='ui-monospace,Menlo,monospace' font-size='{size}' fill='#fff' fill-opacity='{opacity}' text-anchor='middle'>"
    for row in range(rows):
        for column in range(columns):
            body += f"<text x='{column * cell + cell / 2}' y='{row * cell + cell * .72:.1f}'>{rng.choice(characters)}</text>"
    return svg(columns * cell, rows * cell, body + "</g>")


def bayer(n=8):
    """The n by n Bayer matrix, values 0 to n*n - 1."""
    matrix = [[0]]
    while len(matrix) < n:
        size = len(matrix)
        matrix = [[4 * matrix[y % size][x % size] + [0, 2, 3, 1][(y // size) * 2 + (x // size)] for x in range(size * 2)] for y in range(size * 2)]
    return matrix


def tiles():
    """Each texture: its layers, their sizes on a board, and their sizes on a miniature or a swatch."""
    braille = [(x * 7 + 3.5, y * 7 + 3.5) for y in range(6) for x in range(6) if rng.random() < .55]
    matrix = bayer()
    dither = "".join(f"<rect x='{x * 5}' y='{y * 5}' width='5' height='5'/>" for y in range(8) for x in range(8) if matrix[y][x] < 22)
    pixels = "".join(
        f"<rect x='{x * 10 + .5}' y='{y * 10 + .5}' width='9' height='9' fill='#{rng.choice(['fff', '000'])}' fill-opacity='{rng.uniform(.03, .13):.2f}'/>"
        for y in range(4) for x in range(4)
    )
    mezzotint = svg(160, 160, "<filter id='m'><feTurbulence type='fractalNoise' baseFrequency='.55' numOctaves='2' seed='7'/>"
                    "<feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 9 -5.2'/></filter><rect width='160' height='160' filter='url(#m)' opacity='.32'/>")
    return {
        "hatching": (["repeating-linear-gradient(135deg,#ffffff2e 0 1px,#ffffff00 1px 7.8px)"], ["auto"], ["auto"]),
        "flow lines": ([wave(240, 12, 1.6, .2)], ["240px 12px"], ["120px 6px"]),
        "film grain": (["var(--sm-grain)", "var(--sm-grain)"], ["180px 180px", "130px 130px"], ["90px 90px", "65px 65px"]),
        "digits": ([text_tile(4, 4, 16, "0123456789", .2, 10)], ["64px 64px"], ["32px 32px"]),
        "ring halftone": (["radial-gradient(circle,#ffffff00 0 2.4px,#ffffff38 2.7px 3.5px,#ffffff00 3.8px)"], ["13px 13px"], ["6.5px 6.5px"]),
        "engraving": (
            ["repeating-linear-gradient(60deg,#ffffff1c 0 1px,#ffffff00 1px 9px)", "repeating-linear-gradient(-60deg,#ffffff1c 0 1px,#ffffff00 1px 9px)",
             "repeating-linear-gradient(0deg,#00000014 0 1px,#00000000 1px 9px)"],
            ["auto", "auto", "auto"], ["auto", "auto", "auto"],
        ),
        "triangle dots": ([svg(18, 18, "<g fill='#000' fill-opacity='.13'><path d='M4.5 2L8 8H1z'/><path d='M13.5 16L10 10h7z'/></g>")], ["18px 18px"], ["9px 9px"]),
        "LED matrix": (["radial-gradient(circle,#ffffff47 0 2.1px,#ffffff00 2.7px)"], ["13px 13px"], ["6.5px 6.5px"]),
        "hex dots": ([dots(13, 22.52, [(0, 0), (13, 0), (0, 22.52), (13, 22.52), (6.5, 11.26)], 2.6, .22)], ["13px 22.52px"], ["6.5px 11.26px"]),
        "fluted glass": (["repeating-linear-gradient(90deg,#ffffff00 0,#ffffff26 8px,#0000001f 13px,#ffffff00 14px)"], ["auto"], ["auto"]),
        "wave lines": ([wave(56, 14, 2.4, .32)], ["56px 14px"], ["28px 7px"]),
        "contour bands": (["var(--sm-contours)"], ["480px 480px"], ["240px 240px"]),
        "ascii": ([text_tile(8, 6, 9, ".:-=+*#%@", .24, 9)], ["72px 54px"], ["36px 27px"]),
        "braille": ([dots(42, 42, braille, 1.1, .34)], ["42px 42px"], ["21px 21px"]),
        "mezzotint": ([mezzotint], ["160px 160px"], ["80px 80px"]),
        "diamond dots": ([svg(13, 13, "<path d='M6.5 3.6L9.4 6.5 6.5 9.4 3.6 6.5z' fill='#fff' fill-opacity='.26'/>")], ["13px 13px"], ["6.5px 6.5px"]),
        "Bayer dither": ([svg(40, 40, f"<g fill='#fff' fill-opacity='.16'>{dither}</g>")], ["40px 40px"], ["20px 20px"]),
        "pixel dither": ([svg(40, 40, pixels)], ["40px 40px"], ["20px 20px"]),
        "CRT scanlines": (
            ["repeating-linear-gradient(0deg,#0000002e 0 1px,#00000000 1px 4px)",
             "repeating-linear-gradient(90deg,#ff40401f 0 4px,#ff404000 4px 6px,#40ff701a 6px 10px,#40ff7000 10px 12px,#4070ff24 12px 16px,#4070ff00 16px 18px)"],
            ["auto", "auto"], ["auto", "auto"],
        ),
        "halftone": ([dots(14, 14, [(0, 0), (14, 0), (0, 14), (14, 14), (7, 7)], 2.6, .3, "000")], ["14px 14px"], ["7px 7px"]),
    }


# Key, label, the five colours from top to bottom, and the texture.
GRADIENTS = [
    ("indigo-hour", "Indigo hour", "#23284F #403D6E #826897 #DBA29E #F4C99E", "hatching"),
    ("cedar-smoke", "Cedar smoke", "#1E1A17 #3A312A #685B50 #A09487 #CFC6BA", "flow lines"),
    # Moon haze's picture is dark, then light in the middle, then dark again; its colours run from the light one down here.
    ("moon-haze", "Moon haze", "#E2D8C7 #A19D98 #747883 #3A404E #232836", "film grain"),
    ("kyoto-dusk", "Kyoto dusk", "#0A1633 #1E3D6E #8294A8 #EBAE7E #E66C27", "digits"),
    ("harbor-dawn", "Harbor dawn", "#0F1A30 #263953 #62687C #B28887 #D9AB9E", "ring halftone"),
    ("moss-light", "Moss light", "#DFE3D3 #A6B79C #5D765D #223225 #090D0A", "engraving"),
    ("yuzu-grove", "Yuzu grove", "#F3EFD2 #E9DEA1 #CFC770 #99A454 #5B6E3B", "triangle dots"),
    ("aurora-field", "Aurora field", "#8AAEDB #9BC79F #487F48 #0F271A #050807", "LED matrix"),
    ("sage-horizon", "Sage horizon", "#0E1A31 #2B4872 #7C9FC4 #9DBB87 #6F9658", "hex dots"),
    ("kelp-forest", "Kelp forest", "#08130F #15332F #51664D #A5A36E #E3D7A4", "fluted glass"),
    ("low-tide", "Low tide", "#C8D5C7 #86B1AC #3E767E #173C4A #0A1A24", "wave lines"),
    ("fuji-morning", "Fuji morning", "#F4EAE2 #ECC8B8 #C0B7BE #7989A7 #3E5079", "contour bands"),
    ("snow-country", "Snow country", "#D6DADF #C7CDD4 #9BA2AC #59606B #252A32", "ascii"),
    ("lantern-dusk", "Lantern dusk", "#28344F #65637A #C1AC9A #BDA6A3 #8E939E", "braille"),
    ("tottori-dunes", "Tottori dunes", "#1A2B4A #476285 #B2B4AF #CCA371 #A9733F", "mezzotint"),
    ("autumn-ridge", "Autumn ridge", "#24160F #5D2E1C #A45631 #D38D5C #EAC08C", "diamond dots"),
    ("persimmon-haze", "Persimmon haze", "#C4CCD3 #D3BEB8 #E0A68F #E28058 #D45530", "Bayer dither"),
    ("plum-ember", "Plum ember", "#2A0E16 #8F302B #BB866C #8CBBC4 #D8D3DC", "pixel dither"),
    ("shrine-gate", "Shrine gate", "#10121E #2D1827 #7C2D32 #C57B71 #E2D3CE", "CRT scanlines"),
    ("red-horizon", "Red horizon", "#0C0B0C #7A2621 #D7585E #EEB0BD #C2C6CD", "halftone"),
]


def luminance(hex_colour):
    """A colour's relative luminance, as WCAG works it out."""
    channels = []
    for i in (1, 3, 5):
        c = int(hex_colour[i:i + 2], 16) / 255
        channels.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


#: How much of each colour's chroma is kept. The builder asked on Dec 3 for the gradients to be less vibrant, so each
#: colour keeps its lightness in OKLab and loses 30 percent of its distance from gray.
CHROMA_KEPT = 0.7
#: The lightest a colour's darkest end can fall to. The builder also asked for them to be lighter, with less black, so
#: each colour's OKLab lightness L becomes LIGHTNESS_FLOOR + (1 - LIGHTNESS_FLOOR) * L: black becomes a deep slate,
#: white stays white, and the order from light to dark is kept.
LIGHTNESS_FLOOR = 0.3


def _linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _encoded(c):
    c = min(1.0, max(0.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def muted(hex_colour, kept=CHROMA_KEPT, floor=LIGHTNESS_FLOOR):
    """The colour with its hue, only `kept` of its chroma, and its lightness lifted toward white from `floor`."""
    r, g, b = (_linear(int(hex_colour[i:i + 2], 16) / 255) for i in (1, 3, 5))
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    L = floor + (1 - floor) * L
    A = (1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s) * kept
    B = (0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s) * kept
    l, m, s = ((L + 0.3963377774 * A + 0.2158037573 * B) ** 3, (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, (L - 0.0894841775 * A - 1.2914855480 * B) ** 3)
    rgb = (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
    return "#" + "".join(f"{round(_encoded(c) * 255):02X}" for c in rgb)


def light_first(colours):
    """The colours from the lighter end to the darker one, so every canvas is lighter at its top (the builder, Dec 3)."""
    return colours if luminance(colours[0]) > luminance(colours[-1]) else colours[::-1]


def css():
    textures = tiles()
    lines = [
        START,
        "  /* Twenty gradient canvases (G-02, the builder, Dec 3), generated by scripts/make-canvas-gradients.py: edit that and run it",
        "     again, then run scripts/sync-prototype.py. Each runs through five colours from the top of the element to its bottom, under",
        "     a small texture, with the light first. --sm-canvas-stops lists the colours, so the board can choose black or white ink for",
        "     what it draws straight on the canvas (ink.ts), and --sm-on-canvas-fill fills what sits on the canvas with a see-through",
        "     fill (app.css). --sm-paper, the middle colour, is what a list mixes into its own gray. --sm-swatch-size draws the canvas",
        "     picker's swatch as a close-up: the texture at its page size over the middle of the gradient. */",
    ]
    for key, label, stops, texture in GRADIENTS:
        colours = light_first([muted(each) for each in stops.split()])
        layers, sizes, thumb = textures[texture]
        fill = f"linear-gradient(180deg,{','.join(colours)})"
        texture_layers = ",".join([*layers, fill])
        lines.append(
            f'  #steelman-study [data-canvas="{key}"] {{ --sm-paper:{colours[2]}; --sm-canvas-stops:{",".join(colours)}; --sm-on-canvas-fill:#ffffffe6; --sm-on-canvas-pad:8px 12px; '
            f"--sm-canvas-image:var(--sm-canvas-light),{texture_layers}; --sm-canvas-size:100% 100%,{','.join(sizes)},100% 100%; "
            f"--sm-canvas-texture:{texture_layers}; --sm-canvas-texture-size:{','.join(sizes)},100% 100%; "
            f"--sm-thumb-size:100% 100%,{','.join(thumb)},100% 100%; --sm-swatch-size:100% 100%,{','.join(sizes)},100% 300%; }} /* {label}: {texture} */"
        )
    lines.append("  " + END)
    return "\n".join(lines)


def main():
    text = SOURCE.read_text()
    start, end = text.index(START), text.index(END) + len(END)
    SOURCE.write_text(text[:start] + css().lstrip() + text[end:])
    print(f"Wrote {len(GRADIENTS)} gradient canvases into {SOURCE.relative_to(root)}")


if __name__ == "__main__":
    main()
