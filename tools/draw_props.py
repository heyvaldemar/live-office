#!/usr/bin/env python3
"""Draw the free look's kitchen, meeting-room and lounge props in code (MIT, original pixel art).

  python3 tools/draw_props.py [--assets web/assets.js] [--preview DIR]

The layout in web/office.js places these by the same names and sizes as the LimeZu pack
(COFFEE_STATION 26x32, VENDING 23x34, A_FRIDGE frames 32x48 ...), so with this art the free
look gets its kitchen, meeting room and lounge instead of bare rugs. The colours are the ones
of the Pixel Agents furniture beside them. tools/build_assets.py calls draw() when it builds
web/assets.js; run alone, this patches the props into an existing web/assets.js in place.
TREE_POT is left out on purpose: the Christmas tree and the holidays hang on that name. So is
FRAME_1: the free walls are lower, and at its height it would hang on the ceiling line.
"""
import argparse
import base64
import io
import json
import os

from PIL import Image, ImageDraw

C = {
    "wl": (207, 168, 109), "wm": (179, 136, 87), "wd": (136, 92, 71), "wo": (83, 46, 61),       # wood, as the desks
    "ml": (225, 227, 233), "mm": (181, 191, 199), "md": (117, 123, 124), "mo": (63, 55, 64),     # metal and plastic, as the PCs
    "wh": (239, 235, 232), "ink": (57, 68, 73), "fr": (74, 78, 77),
    "rl": (194, 87, 105), "rm": (151, 38, 81), "ro": (66, 5, 23),                                  # the sofa's red
    "gl": (116, 178, 93), "gm": (69, 142, 72), "gd": (53, 100, 65), "go": (41, 42, 43),            # the plants
    "pl": (139, 122, 84), "pm": (114, 90, 63), "pd": (81, 59, 41), "po": (35, 13, 15),             # their pots
    "sc": (65, 96, 79), "sg": (96, 198, 119),
    "bl": (159, 211, 240), "bh": (217, 241, 255), "bd": (77, 125, 156),                            # water and glass
    "cof": (107, 74, 50), "amb": (255, 179, 71), "fire": (236, 92, 52), "yel": (246, 214, 92),
    "cork": (201, 154, 91), "corkd": (170, 122, 70), "dark": (38, 40, 52),
}


def rgba(c, a=255):
    return C[c] + (a,) if isinstance(c, str) else tuple(c) + (a,)


class Pix:
    """A small canvas with inclusive rectangles, the way pixel art is counted."""

    def __init__(self, w, h):
        self.im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.im)

    def r(self, x0, y0, x1, y1, c, a=255):
        x0, x1, y0, y1 = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1)
        if a == 255:
            self.d.rectangle([x0, y0, x1, y1], fill=rgba(c, a))
            return
        over = Image.new("RGBA", self.im.size, (0, 0, 0, 0))                 # see-through paint lies over what is there
        ImageDraw.Draw(over).rectangle([x0, y0, x1, y1], fill=rgba(c, a))
        self.im.alpha_composite(over)

    def box(self, x0, y0, x1, y1, fill, line):
        self.r(x0, y0, x1, y1, line)
        if x1 - x0 >= 2 and y1 - y0 >= 2:
            self.r(x0 + 1, y0 + 1, x1 - 1, y1 - 1, fill)

    def p(self, x, y, c, a=255):
        self.r(x, y, x, y, c, a)


def strip(frames):
    w, h = frames[0].width, frames[0].height
    out = Image.new("RGBA", (w * len(frames), h), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        out.alpha_composite(f, (i * w, 0))
    return out


def cabinet(c, x0, x1, top, bottom):
    """A kitchen base unit: a light worktop, wooden doors, a dark plinth."""
    c.box(x0, top, x1, top + 3, "ml", "mo")
    c.r(x0 + 1, top + 1, x1 - 1, top + 1, "wh")
    c.box(x0, top + 3, x1, bottom, "wm", "wo")
    c.r(x0 + 1, top + 4, x1 - 1, top + 4, "wl")
    mid = (x0 + x1) // 2
    c.r(mid, top + 5, mid, bottom - 2, "wd")
    for hx in (mid - 2, mid + 2):
        c.r(hx, top + 7, hx, top + 9, "md")
    c.r(x0 + 1, bottom - 1, x1 - 1, bottom - 1, "wd")


def fridge():
    frames = []
    for k in range(4):
        c = Pix(32, 48)
        x0, x1, y0, y1 = 1, 16, 9, 47
        c.r(x0 + 2, y1, x1 + 1, y1, "go", 90)                                # its shadow on the floor
        c.box(x0, y0, x1, y1 - 1, "ml", "mo")
        c.r(x0 + 1, y0 + 1, x1 - 1, y0 + 1, "wh")
        c.r(x1 - 1, y0 + 2, x1 - 1, y1 - 3, "mm")
        if k == 0:
            c.r(x0 + 1, y0 + 12, x1 - 1, y0 + 12, "md")                      # freezer above, fridge below
            c.r(x1 - 3, y0 + 4, x1 - 3, y0 + 9, "md")
            c.r(x1 - 3, y0 + 15, x1 - 3, y0 + 23, "md")
            c.r(x0 + 3, y0 + 17, x0 + 6, y0 + 19, "yel")                      # a note on the door
            c.r(x0 + 4, y0 + 16, x0 + 5, y0 + 16, "rm")
        else:
            c.r(x0 + 1, y0 + 12, x1 - 1, y0 + 12, "md")
            c.r(x1 - 3, y0 + 4, x1 - 3, y0 + 9, "md")
            c.r(x0 + 1, y0 + 13, x1 - 1, y1 - 2, "bh")                       # the lit inside
            c.r(x0 + 1, y0 + 13, x1 - 1, y0 + 13, "mm")
            for sy in (y0 + 20, y0 + 27):
                c.r(x0 + 1, sy, x1 - 1, sy, "mm")
            c.r(x0 + 2, y0 + 16, x0 + 3, y0 + 19, "wh"); c.r(x0 + 2, y0 + 15, x0 + 3, y0 + 15, "bd")   # milk
            c.r(x0 + 6, y0 + 17, x0 + 8, y0 + 19, "amb")                                               # juice
            c.r(x0 + 10, y0 + 18, x0 + 13, y0 + 19, "gm")                                              # greens
            c.r(x0 + 3, y0 + 24, x0 + 6, y0 + 26, "rl"); c.r(x0 + 9, y0 + 23, x0 + 12, y0 + 26, "yel")
            c.r(x0 + 2, y0 + 31, x0 + 13, y0 + 34, "gl", 160)                                          # the crisper
            dw = 3 if k == 1 else 6                                          # the door swings out to the right
            c.box(x1 + 1, y0 + 12, x1 + dw, y1 - 1, "mm", "mo")
            c.r(x1 + 2, y0 + 13, x1 + dw - 1, y0 + 13, "ml")
            if dw > 3:
                for sy in (y0 + 18, y0 + 24):
                    c.r(x1 + 2, sy, x1 + dw - 1, sy, "md")
            for px in range(x1 + 1, x1 + 9):                                  # the light spills on the floor
                c.r(px, y1 - 1, px, y1, "yel", 70)
        frames.append(c.im)
    return strip(frames)


def sink():
    frames = []
    for k in range(3):
        c = Pix(32, 32)
        cabinet(c, 0, 31, 14, 31)
        c.box(7, 13, 22, 15, "mm", "mo")                                     # the basin set into the worktop
        c.r(8, 14, 21, 14, "md")
        c.r(15, 6, 16, 6, "mo"); c.r(14, 7, 14, 12, "mo"); c.r(15, 7, 15, 12, "md")   # the tap
        c.r(16, 6, 18, 6, "md"); c.r(18, 7, 18, 8, "md")
        c.r(13, 12, 16, 12, "mo")
        c.r(24, 10, 26, 13, "bl"); c.r(24, 9, 26, 9, "bd"); c.r(25, 8, 25, 8, "wh")    # the soap
        c.r(3, 11, 5, 13, "wh"); c.r(3, 11, 5, 11, "md")                              # a cup by the sink
        if k:
            for y in range(9, 14):
                c.p(18, y, "bl" if (y + k) % 2 else "bh")
            c.p(17 if k == 1 else 19, 13, "bh")
        frames.append(c.im)
    return strip(frames)


def coffee_station():
    c = Pix(26, 32)
    cabinet(c, 0, 25, 16, 31)
    c.box(3, 3, 15, 16, "md", "mo")                                          # the machine
    c.r(4, 4, 14, 4, "mm")
    c.box(5, 6, 13, 9, "dark", "mo")
    c.p(6, 7, "sg"); c.p(12, 7, "amb")
    c.r(6, 11, 12, 11, "mo")                                                 # the group head and its cup
    c.r(8, 12, 10, 12, "md")
    c.box(7, 13, 11, 15, "wh", "md"); c.r(8, 13, 10, 13, "cof")
    c.r(2, 1, 6, 2, "cof"); c.r(2, 1, 6, 1, "pd")                            # beans on top
    c.box(18, 9, 22, 15, "wh", "md")                                         # a stack of cups
    c.r(19, 11, 21, 11, "mm"); c.r(19, 13, 21, 13, "mm")
    c.box(18, 5, 22, 8, "rl", "ro")                                          # a tin of sugar
    return c.im


def vending():
    c = Pix(23, 34)
    c.r(2, 33, 22, 33, "go", 90)
    c.box(0, 0, 22, 32, "rl", "ro")
    c.r(1, 1, 21, 1, (226, 132, 146))
    c.box(2, 3, 14, 24, "dark", "ro")                                        # the glass with three rows of snacks
    snacks = ["yel", "gm", "amb", "bl", "rl", "wh", "sg", "amb", "yel", "bd", "gl", "rl"]
    for row in range(3):
        y = 6 + row * 6
        c.r(3, y + 3, 13, y + 3, "md")
        for col in range(3):
            x = 4 + col * 3
            c.r(x, y, x + 1, y + 2, snacks[(row * 3 + col) % len(snacks)])
    c.r(3, 4, 3, 10, (255, 255, 255), 120)                                    # a reflection
    c.box(16, 4, 20, 13, "ml", "mo")                                         # the keypad and the coin slot
    for yy in (6, 8, 10):
        c.p(17, yy, "md"); c.p(19, yy, "md")
    c.r(17, 15, 19, 15, "mo")
    c.p(18, 18, "sg")
    c.box(3, 26, 14, 30, "mo", "ro")                                         # where it drops
    c.r(4, 27, 13, 27, "dark")
    return c.im


def water_cooler():
    c = Pix(14, 30)
    c.r(3, 29, 12, 29, "go", 90)
    c.box(3, 1, 10, 11, "bl", "bd")                                          # the bottle
    c.r(4, 2, 4, 9, "bh"); c.r(5, 0, 8, 0, "bd"); c.r(6, 0, 7, 1, "bd")
    c.r(4, 6, 9, 6, "bh", 160)
    c.box(2, 11, 11, 28, "ml", "md")                                         # the stand
    c.r(3, 12, 10, 12, "wh")
    c.box(4, 14, 9, 18, "mm", "md")
    c.p(5, 16, "rm"); c.p(8, 16, "bd")                                       # hot and cold
    c.r(4, 20, 9, 20, "mo")                                                  # the drip tray
    c.r(3, 27, 10, 27, "mm")
    return c.im


def plant_3():
    c = Pix(12, 26)
    c.box(2, 17, 9, 25, "wh", "md")                                          # a white pot
    c.r(3, 18, 8, 18, "mm")
    leaves = [(5, 2, 15), (3, 5, 16), (7, 4, 16), (2, 9, 16), (9, 8, 16), (6, 0, 14)]
    for x, top, bottom in leaves:
        for y in range(top, bottom + 1):
            c.p(x, y, "gd" if y == top else ("gl" if (y + x) % 5 == 0 else "gm"))
        c.p(x, bottom + 1, "gd")
    return c.im


def table_small():
    c = Pix(22, 26)
    c.r(3, 25, 19, 25, "go", 80)
    c.box(0, 1, 21, 12, "wl", "wo")                                          # the top, seen from above
    c.r(1, 2, 20, 2, (226, 196, 140))
    c.r(1, 11, 20, 11, "wm")
    c.box(0, 12, 21, 15, "wd", "wo")                                         # its edge
    c.box(9, 15, 12, 23, "wd", "wo")                                         # one leg
    c.box(5, 22, 16, 24, "wm", "wo")
    return c.im


def table_long():
    c = Pix(22, 41)
    c.r(2, 40, 20, 40, "go", 80)
    c.box(0, 0, 21, 33, "wl", "wo")
    c.r(1, 1, 20, 1, (226, 196, 140))
    for y in range(4, 33, 7):                                                # the grain
        c.r(3, y, 9, y, "wm")
        c.r(12, y + 3, 18, y + 3, "wm")
    c.box(4, 6, 9, 12, "wh", "mm")                                           # papers and a laptop left out
    c.r(5, 8, 8, 8, "mm"); c.r(5, 10, 7, 10, "mm")
    c.box(12, 20, 18, 25, "mm", "mo"); c.r(13, 21, 17, 23, "sc")
    c.box(0, 33, 21, 36, "wd", "wo")
    c.box(1, 36, 3, 39, "wd", "wo"); c.box(18, 36, 20, 39, "wd", "wo")
    return c.im


def mug():
    frames = []
    wisps = [[], [(7, 17), (8, 15)], [(8, 16), (7, 14), (8, 12)], [(7, 15), (8, 13), (7, 11)], [(8, 14), (7, 12)], [(7, 13)]]
    for k in range(6):
        c = Pix(16, 32)
        c.box(5, 19, 10, 25, "wh", "md")
        c.r(6, 20, 9, 20, "cof")
        c.r(11, 21, 12, 21, "md"); c.p(12, 22, "md"); c.r(11, 23, 12, 23, "md")
        for x, y in wisps[k]:
            c.p(x, y, "ml", 170)
            c.p(x, y - 1, "ml", 110)
        frames.append(c.im)
    return strip(frames)


def whiteboard():
    c = Pix(30, 23)
    c.box(0, 0, 29, 19, "wh", "fr")
    c.r(1, 1, 28, 1, (255, 255, 255))
    c.r(3, 15, 3, 4, "bd"); c.r(3, 15, 14, 15, "bd")                         # a chart that goes up
    for i, h in enumerate((3, 5, 4, 8, 10)):
        c.r(5 + i * 2, 15 - h, 5 + i * 2, 14, "rm" if i == 4 else "bd")
    c.box(18, 4, 22, 8, "yel", (214, 178, 64))                               # sticky notes
    c.box(23, 6, 27, 10, "rl", "rm")
    c.r(18, 12, 26, 12, "ink"); c.r(18, 14, 24, 14, "ink")
    c.box(4, 20, 25, 21, "mm", "md")                                         # the marker tray
    c.r(7, 19, 9, 19, "rm"); c.r(11, 19, 13, 19, "bd")
    return c.im


def cork_board():
    c = Pix(30, 23)
    c.box(0, 0, 29, 21, "cork", "wo")
    c.r(1, 1, 28, 1, "wm")
    for x, y in ((4, 15), (9, 18), (14, 4), (20, 17), (25, 6), (7, 6), (17, 12), (26, 19)):
        c.p(x, y, "corkd")
    for x, y, col in ((3, 3, "yel"), (11, 7, "bh"), (19, 3, "rl"), (21, 11, "yel"), (4, 12, "gl")):
        c.box(x, y, x + 5, y + 5, col, "md")
        c.p(x + 2, y, "rm")
    c.r(12, 15, 18, 15, "ink"); c.r(12, 17, 16, 17, "ink")
    return c.im


def certificate():
    c = Pix(14, 16)
    c.box(0, 0, 13, 15, "wh", "wo")
    c.r(1, 1, 12, 1, "wd"); c.r(1, 14, 12, 14, "wd"); c.r(1, 1, 1, 14, "wd"); c.r(12, 1, 12, 14, "wd")
    c.r(4, 4, 9, 4, "ink"); c.r(3, 6, 10, 6, "mm"); c.r(3, 8, 10, 8, "mm")
    c.box(8, 10, 10, 12, "rm", "ro")
    return c.im


def bookcase():
    c = Pix(32, 34)
    c.r(2, 33, 30, 33, "go", 90)
    c.box(0, 0, 31, 32, "wm", "wo")
    spines = ["rm", "bd", "gm", "yel", "wh", "rl", "sc", "amb", "pm", "bl"]
    for s in range(3):
        y0, y1 = 2 + s * 10, 9 + s * 10
        c.r(2, y0, 29, y1, "wo")
        x, i = 3, s * 3
        while x < 28:
            w = 2 if (i % 3) else 1
            h = 5 + (i * 7) % 3
            c.r(x, y1 - h, x + w - 1, y1, spines[i % len(spines)])
            x += w + (1 if i % 4 == 3 else 0)
            i += 1
        c.r(1, y1 + 1, 30, y1 + 1, "wl")
    return c.im


def stove():
    frames = []
    for k in range(3):
        c = Pix(32, 48)
        c.r(14, 0, 17, 21, "mo"); c.r(15, 0, 15, 21, "md")                   # the flue
        c.r(6, 46, 27, 47, "go", 90)
        c.box(7, 22, 25, 44, (52, 52, 60), "dark")                           # the iron box
        c.r(8, 23, 24, 23, "md")
        c.box(10, 27, 22, 38, "dark", "mo")                                  # the glass door and the fire behind it
        flames = [[(12, 35, 3), (15, 33, 5), (19, 34, 4)], [(12, 34, 4), (16, 32, 6), (19, 35, 3)], [(13, 35, 3), (15, 34, 4), (18, 32, 6)]][k]
        for x, top, wdt in flames:
            for y in range(top, 38):
                c.r(x, y, x + (wdt // 2), y, "fire" if y > top + 1 else "amb")
            c.p(x + 1, top, "yel")
        c.r(11, 37, 21, 37, "amb")
        c.r(9, 40, 23, 41, "mo")
        c.r(8, 44, 9, 46, "dark"); c.r(23, 44, 24, 46, "dark")              # feet
        c.r(26, 38, 30, 44, "wd"); c.r(26, 41, 30, 41, "wo"); c.r(27, 39, 29, 39, "wm")   # logs beside it
        frames.append(c.im)
    return strip(frames)


def aquarium():
    frames = []
    for k in range(8):
        c = Pix(32, 32)
        c.box(4, 22, 27, 31, "wd", "wo")                                     # the cabinet
        c.r(15, 24, 15, 30, "wo")
        c.box(4, 7, 27, 22, "bl", "bd")                                      # the tank
        c.r(5, 8, 26, 8, "bh")
        c.r(5, 19, 26, 21, "yel"); c.r(5, 21, 26, 21, "pl")                  # sand
        for x, h in ((7, 7), (9, 5), (23, 8), (25, 5)):
            c.r(x, 21 - h, x, 20, "gm")
        fx = 6 + (k * 3) % 18
        c.r(fx, 12, fx + 2, 13, "amb"); c.p(fx + 3 if k < 4 else fx - 1, 12, "fire")
        gx = 22 - (k * 2) % 14
        c.r(gx, 16, gx + 1, 16, "rl"); c.p(gx + 2, 16, "rm")
        c.p(12 + k % 2, 10 + (8 - k) % 8 // 2, "bh")                         # bubbles
        frames.append(c.im)
    return strip(frames)


def palm():
    c = Pix(12, 31)
    c.box(2, 22, 9, 30, "pl", "po")
    c.r(3, 23, 8, 23, "pm")
    c.r(5, 11, 6, 22, "pd"); c.r(5, 13, 5, 21, "pm")
    fronds = [[(4, 10), (3, 10), (2, 11), (1, 12), (0, 13)], [(7, 10), (8, 10), (9, 11), (10, 12), (11, 13)],
              [(4, 9), (3, 8), (2, 8), (1, 9)], [(7, 9), (8, 8), (9, 8), (10, 9)],
              [(5, 9), (5, 8), (4, 7), (4, 6), (3, 5)], [(6, 9), (6, 8), (7, 7), (7, 6), (8, 5)], [(5, 10), (6, 10), (6, 7), (6, 6), (6, 5), (5, 4)]]
    for f in fronds:
        for i, (x, y) in enumerate(f):
            c.p(x, y, "gd" if i == len(f) - 1 else ("gl" if i % 2 else "gm"))
        x, y = f[-1]
        if y + 1 < 31:
            c.p(x, y + 1, "gd")
    return c.im


def side_chairs(base):
    """The side chairs are the Pixel Agents side chair cut to the pack's 12x23, once each way."""
    ch = base["WOODEN_CHAIR_SIDE"]
    x0, y0, x1, y1 = ch.getbbox()
    a = Image.new("RGBA", (12, 23), (0, 0, 0, 0))
    a.alpha_composite(ch.crop((x0, y0, x1, y1)), (0, 23 - (y1 - y0)))
    return a, a.transpose(Image.FLIP_LEFT_RIGHT)


def draw(base):
    """base: the Pixel Agents furniture as PIL images. Returns ({name: image}, {name: [frame width, frames]})."""
    ca, cb = side_chairs(base)
    art = {
        "A_FRIDGE": fridge(), "A_SINK": sink(), "COFFEE_STATION": coffee_station(), "VENDING": vending(),
        "WATER_COOLER": water_cooler(), "PLANT_3": plant_3(), "TABLE_S": table_small(), "SIDE_CHAIR_A": ca,
        "SIDE_CHAIR_B": cb, "A_COFFEE": mug(), "TABLE_V": table_long(),
        "WHITEBOARD_2": whiteboard(), "BOARD": cork_board(), "CERT": certificate(), "SHELF_BOOKS": bookcase(),
        "A_FIRE": stove(), "A_FISH": aquarium(), "PALM": palm(),
    }
    anim = {"A_FRIDGE": [32, 4], "A_SINK": [32, 3], "A_COFFEE": [16, 6], "A_FIRE": [32, 3], "A_FISH": [32, 8]}
    return art, anim


def png_uri(img):
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--assets", default="web/assets.js")
    ap.add_argument("--preview", help="also write each prop as a PNG, four times its size, into this folder")
    a = ap.parse_args()
    text = open(a.assets).read()
    head, _, body = text.partition("window.OFFICE_ASSETS = ")
    assets = json.loads(body.strip().rstrip(";"))
    base = {k: Image.open(io.BytesIO(base64.b64decode(v.split(",", 1)[1]))).convert("RGBA")
            for k, v in assets["furniture"].items()}
    art, anim = draw(base)
    for k, img in art.items():
        assets["furniture"][k] = png_uri(img)
    assets["anim"] = dict(assets.get("anim", {}), **anim)
    with open(a.assets, "w") as f:
        f.write(head + "window.OFFICE_ASSETS = " + json.dumps(assets, separators=(",", ":")) + ";\n")
    if a.preview:
        os.makedirs(a.preview, exist_ok=True)
        for k, img in art.items():
            img.resize((img.width * 4, img.height * 4), Image.NEAREST).save(os.path.join(a.preview, k + ".png"))
    print("props", len(art), "animated", len(anim), "bytes", os.path.getsize(a.assets))


if __name__ == "__main__":
    main()
