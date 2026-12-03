#!/usr/bin/env python3
"""Build web/assets.js from third-party art (build time only; needs Pillow and fonttools).

  python3 tools/build_assets.py --pixel-agents <clone of pixel-agents-hq/pixel-agents at 4dd14d6> \\
      [--font <FSPixelSansUnicode-Regular.ttf>] [--out web]

The kitchen, meeting-room and lounge props come from tools/draw_props.py (drawn in code).
Nothing here runs on a host or in a browser: the result is one JS file of data URIs
(web/assets.js) that the TV page and the portfolio-map page both load. Sources and
licences: see THIRD_PARTY.md.
"""
import argparse
import base64
import glob
import io
import json
import os
import random
import sys

from PIL import Image

FRAME_W, FRAME_H = 16, 32
SHEET = (128, 96)
# furniture kept from Pixel Agents (MIT): file stem -> output name
FURNITURE = [
    "DESK_FRONT", "DESK_SIDE", "WOODEN_CHAIR_FRONT", "WOODEN_CHAIR_BACK", "WOODEN_CHAIR_SIDE",
    "PC_FRONT_OFF", "PC_FRONT_ON_1", "PC_FRONT_ON_2", "PC_FRONT_ON_3", "PC_BACK", "PC_SIDE",
    "PLANT", "PLANT_2", "LARGE_PLANT", "CACTUS", "BOOKSHELF", "DOUBLE_BOOKSHELF", "CLOCK",
    "WHITEBOARD", "SOFA_FRONT", "SOFA_BACK", "SOFA_SIDE", "BIN", "POT", "COFFEE_TABLE",
    "SMALL_PAINTING", "SMALL_PAINTING_2", "LARGE_PAINTING", "HANGING_PLANT",
]
LOOKS = 16


def tint(img, base):
    """Colour a grey sheet: grey 0x7b (the mid tone) becomes `base`, darker goes to black, lighter to white."""
    r0, g0, b0 = base
    px = img.load()
    out = img.copy()
    po = out.load()
    for y in range(img.height):
        for x in range(img.width):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            f = ((r + g + b) / 3.0) / 123.0
            if f <= 1.0:
                c = (r0 * f, g0 * f, b0 * f)
            else:
                k = min(1.0, (f - 1.0) * 1.6)
                c = (r0 + (255 - r0) * k, g0 + (255 - g0) * k, b0 + (255 - b0) * k)
            po[x, y] = (int(c[0]), int(c[1]), int(c[2]), a)
    return out


def swap(img, mapping):
    """Exact hex -> hex swaps (the wardrobe's own colourways)."""
    m = {tuple(int(k[i:i + 2], 16) for i in (1, 3, 5)): tuple(int(v[i:i + 2], 16) for i in (1, 3, 5))
         for k, v in mapping.items()}
    out = img.copy()
    px = out.load()
    for y in range(out.height):
        for x in range(out.width):
            r, g, b, a = px[x, y]
            if a and (r, g, b) in m:
                px[x, y] = m[(r, g, b)] + (a,)
    return out


def hexrgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def fill(img, rgb):
    out = img.copy()
    px = out.load()
    for y in range(out.height):
        for x in range(out.width):
            if px[x, y][3]:
                px[x, y] = rgb + (px[x, y][3],)
    return out


class Wardrobe:
    def __init__(self, root):
        self.art = os.path.join(root, "webview-ui/src/characters/art")
        self.w = json.load(open(os.path.join(self.art, "wardrobe.json")))

    def png(self, rel):
        p = os.path.join(self.art, rel + ".png")
        return Image.open(p).convert("RGBA") if os.path.exists(p) else None

    def part(self, slot, pid):
        return next((p for p in self.w["parts"][slot] if p["id"] == pid), None)

    def palette(self, slot):
        return [hexrgb(s["hex"]) for s in self.w["palettes"][slot]["squares"]]


def compose(wd, rnd, i):
    skin = rnd.choice(["Pale", None, "Tan", "Dark", None, "Pale"])
    body_id = rnd.choice(["flat", "bust"])
    layers = []

    def add(img):
        if img is not None:
            layers.append(img)

    body = wd.png("body/" + body_id)
    if skin:
        body = swap(body, wd.part("body", body_id)["swaps"][skin])
    top_c = rnd.choice(wd.palette("top"))
    pants_c = rnd.choice(wd.palette("pants"))
    add(body)
    add(tint(wd.png("under/" + body_id), pants_c))
    add(tint(wd.png("utop/" + body_id), top_c))
    eye = rnd.choice(["plain", "plain", "lashes", "lidded"]) if body_id == "bust" else rnd.choice(["plain", "stern"])
    whites = wd.png("eyes/plain/whites")
    add(whites)
    iris = wd.png("eyes/plain/iris.bottom")
    add(fill(iris, rnd.choice([(74, 59, 42), (46, 84, 120), (60, 110, 70), (90, 60, 40)])) if iris else None)
    lashes = wd.png("eyes/%s/lashes" % eye)
    add(fill(lashes, (40, 28, 24)) if lashes else None)
    outfit = rnd.random() < 0.18
    if outfit:
        full = rnd.choice(["business_suit", "suit_and_tie", "dress", "fitted_dress"])
        add(tint(wd.png("full/" + full), rnd.choice(wd.palette("jacket"))))
    else:
        pants = rnd.choice([p["id"] for p in wd.w["parts"]["pants"]])
        add(tint(wd.png("pants/" + pants), pants_c))
        top = rnd.choice([p["id"] for p in wd.w["parts"]["top"]])
        add(tint(wd.png("top/" + top), top_c))
        if rnd.random() < 0.35:
            jk = rnd.choice(["blazer", "vest", "open_shirt", "bomber"])
            add(tint(wd.png("jacket/" + jk), rnd.choice(wd.palette("jacket"))))
    shoe = rnd.choice(["sneakers", "boots"])
    add(tint(wd.png("shoes/" + shoe), rnd.choice([(40, 40, 46), (210, 210, 214), (120, 70, 50), (60, 70, 110)])))
    if rnd.random() < 0.25 and body_id == "flat":
        add(tint(wd.png("beard/" + rnd.choice(["stubble", "moustache", "goatee", "full_beard"])), rnd.choice(wd.palette("hair")[:6])))
    hair_c = rnd.choice(wd.palette("hair"))
    hair = rnd.choice([p["id"] for p in wd.w["parts"]["hair"]])
    add(tint(wd.png("hair/" + hair), hair_c))
    if rnd.random() < 0.15:
        add(wd.png("lanyard/lanyard") and tint(wd.png("lanyard/lanyard"), (60, 110, 200)))
    sheet = Image.new("RGBA", SHEET, (0, 0, 0, 0))
    for layer in layers:
        sheet.alpha_composite(layer)
    return sheet


def data_uri(img_or_bytes, mime="image/png"):
    if isinstance(img_or_bytes, Image.Image):
        buf = io.BytesIO()
        img_or_bytes.save(buf, "PNG", optimize=True)
        img_or_bytes = buf.getvalue()
    return "data:%s;base64,%s" % (mime, base64.b64encode(img_or_bytes).decode("ascii"))


def subset_font(path):
    from fontTools import subset
    opts = subset.Options()
    opts.flavor = None
    opts.layout_features = []
    opts.name_IDs = ["*"]       # keep copyright and licence strings in the name table
    opts.notdef_outline = True
    font = subset.load_font(path, opts)
    text = "".join(chr(c) for c in list(range(0x20, 0x7F)) + list(range(0xA0, 0x100)) + list(range(0x400, 0x460))
                   + [0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x00B7, 0x2192, 0x2191, 0x2193])
    sub = subset.Subsetter(opts)
    sub.populate(text=text)
    sub.subset(font)
    buf = io.BytesIO()
    font.save(buf)
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pixel-agents", required=True)
    ap.add_argument("--font")
    ap.add_argument("--out", default="web")
    ap.add_argument("--seed", type=int, default=24)
    a = ap.parse_args()
    root = a.pixel_agents
    wd = Wardrobe(root)
    rnd = random.Random(a.seed)

    cast = Image.new("RGBA", (SHEET[0], SHEET[1] * LOOKS), (0, 0, 0, 0))
    for i in range(LOOKS):
        cast.alpha_composite(compose(wd, rnd, i), (0, i * SHEET[1]))
    os.makedirs(a.out, exist_ok=True)
    cast.save(os.path.join(a.out, "cast.png"))  # preview only; the page uses assets.js

    furn = {}
    base = os.path.join(root, "webview-ui/public/assets/furniture")
    for name in FURNITURE:
        hits = glob.glob(os.path.join(base, "*", name + ".png"))
        if not hits:
            sys.exit("missing furniture " + name)
        furn[name] = data_uri(Image.open(hits[0]).convert("RGBA"))

    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from draw_props import draw                                    # the kitchen, meeting room and lounge, drawn in code
    props, anim = draw({k: Image.open(io.BytesIO(base64.b64decode(v.split(",", 1)[1]))).convert("RGBA") for k, v in furn.items()})
    furn.update({k: data_uri(v) for k, v in props.items()})
    assets = {"cast": data_uri(cast), "looks": LOOKS, "frame": [FRAME_W, FRAME_H], "furniture": furn, "anim": anim}
    if a.font:
        assets["font"] = data_uri(subset_font(a.font), "font/ttf")
    text = "/* generated by tools/build_assets.py; see THIRD_PARTY.md for sources and licences */\n"
    text += "window.OFFICE_ASSETS = " + json.dumps(assets, separators=(",", ":")) + ";\n"
    with open(os.path.join(a.out, "assets.js"), "w") as f:
        f.write(text)
    print("looks", LOOKS, "furniture", len(furn), "bytes", len(text), "font", bool(a.font))


if __name__ == "__main__":
    main()
