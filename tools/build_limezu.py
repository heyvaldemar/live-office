#!/usr/bin/env python3
"""Build web/assets-limezu.js from Vladimir's own copy of LimeZu Modern Office Revamped and Modern Interiors (16x16).

The pack is licensed to him: never commit the output or the pack files, never publish them (see THIRD_PARTY.md).
    python3 tools/build_limezu.py <Modern_Office_Revamped dir> <moderninteriors-win dir> [out.js] [--ext <modernexteriors-win dir>] [--ui <modernuserinterface-win dir>]
Needs ImageMagick 7 (magick). Font and the fallback art come from web/assets.js.

Every piece is cut by a rectangle on a sheet (or a single PNG) and trimmed to its drawn pixels; animated pieces
keep their frame strip and carry [frame width, frame count] in `anim`.
"""
import base64, json, os, subprocess, sys, tempfile

args = [a for a in sys.argv[1:]]
ext = ui = None
if '--ext' in args:
    i = args.index('--ext'); ext = args[i + 1]; del args[i:i + 2]
if '--ui' in args:
    i = args.index('--ui'); ui = args[i + 1]; del args[i:i + 2]
if len(args) < 2:
    sys.exit(__doc__)
OFF, INT = args[0], args[1]
here = os.path.dirname(os.path.abspath(__file__))
OUT = args[2] if len(args) > 2 else os.path.join(here, '..', 'web', 'assets-limezu.js')

SRC = {
    'OS': os.path.join(OFF, '2_Modern_Office_Black_Shadow', 'Modern_Office_Black_Shadow.png'),
    'S': os.path.join(OFF, '4_Modern_Office_singles', '16x16'),
    'F': os.path.join(INT, '1_Interiors', '16x16', 'Room_Builder_subfiles', 'Room_Builder_Floors_16x16.png'),
    'W': os.path.join(INT, '1_Interiors', '16x16', 'Room_Builder_subfiles', 'Room_Builder_Walls_16x16.png'),
    'K': os.path.join(INT, '1_Interiors', '16x16', 'Theme_Sorter', '12_Kitchen_16x16.png'),
    'L': os.path.join(INT, '1_Interiors', '16x16', 'Theme_Sorter', '2_LivingRoom_16x16.png'),
    'A': os.path.join(INT, '3_Animated_objects', '16x16', 'spritesheets'),
}
if ext:
    SRC['E'] = os.path.join(ext, 'Modern_Exteriors_16x16', 'Animated_16x16', 'Animated_sheets_16x16')
    SRC['EB'] = os.path.join(ext, 'Modern_Exteriors_16x16', 'ME_Theme_Sorter_16x16', '4_Generic_Buildings_16x16.png')
    SRC['EG'] = os.path.join(ext, 'Modern_Exteriors_16x16', 'ME_Theme_Sorter_16x16', '17_Garden_16x16.png')
if ui:
    SRC['U'] = os.path.join(ui, '16x16', 'Modern_UI_Style_1.png')

# name: (source, x, y, w, h) on a sheet, or (source, single number / file name); trimmed unless noted
CUT = {
    # floors (48x32 blocks) and walls (16x32 columns), repeated as patterns: no trim
    'FLOOR': ('F', 0, 192, 48, 32), 'FLOOR_KITCHEN': ('F', 64, 320, 48, 32), 'FLOOR_LOUNGE': ('F', 192, 416, 48, 32),
    'FLOOR_MEET': ('F', 0, 448, 48, 32), 'FLOOR_SERVER': ('F', 128, 448, 48, 32),
    'WALL': ('W', 368, 384, 16, 32), 'WALL_KITCHEN': ('W', 368, 224, 16, 32), 'WALL_LOUNGE': ('W', 192, 0, 16, 32),
    'WALL_MEET': ('W', 16, 256, 16, 32), 'WALL_SERVER': ('W', 16, 544, 16, 32),
    # desks and chairs
    'DESK_FRONT': ('OS', 96, 8, 48, 40), 'DESK_B': ('OS', 16, 8, 48, 40), 'DESK_C': ('OS', 16, 72, 48, 40), 'DESK_D': ('OS', 96, 72, 48, 40),
    'CHAIR_BACK': ('OS', 16, 128, 16, 32), 'CHAIR_FRONT': ('S', 101), 'CHAIR_FRONT_2': ('S', 107),
    'SIDE_CHAIR_A': ('S', 109), 'SIDE_CHAIR_B': ('S', 110), 'SIDE_DARK_A': ('S', 103), 'SIDE_DARK_B': ('S', 104),
    # on the desk
    'MON_BACK_1': ('S', 121), 'MON_BACK_2': ('S', 125), 'MON_FRONT_1': ('S', 130), 'MON_FRONT_2': ('S', 133),
    'LAPTOP': ('S', 136), 'KEYBOARD': ('S', 120), 'LAMP_1': ('S', 141), 'LAMP_2': ('S', 143), 'LAMP_3': ('S', 145),
    'PAPERS_1': ('S', 153), 'PAPERS_2': ('S', 154), 'PAPERS_3': ('S', 155), 'PHONE': ('S', 119),
    'PHOTO_1': ('S', 157), 'PHOTO_2': ('S', 158), 'PHOTO_3': ('S', 159), 'PHOTO_4': ('S', 160),
    'BACKPACK_1': ('S', 329), 'BACKPACK_2': ('S', 331), 'BACKPACK_3': ('S', 333), 'BACKPACK_4': ('S', 335),
    # floor furniture
    'PLANT': ('S', 98), 'PLANT_2': ('S', 99), 'PLANT_3': ('S', 100), 'LARGE_PLANT': ('OS', 96, 192, 16, 48),
    'WATER_COOLER': ('S', 173), 'BOOKSHELF': ('OS', 112, 192, 32, 48), 'VENDING': ('S', 175), 'PRINTER': ('S', 177),
    'COFFEE_STATION': ('S', 321), 'SOFA_FRONT': ('S', 200), 'TABLE_V': ('S', 195), 'TABLE_S': ('S', 194),
    'COFFEE_TABLE': ('S', 190), 'EGG_CHAIR': ('S', 196), 'GLASS': ('S', 208),
    # on the walls
    'WHITEBOARD': ('S', 171), 'WHITEBOARD_2': ('S', 172), 'BOARD': ('S', 170), 'PICTURE_1': ('S', 96), 'PICTURE_2': ('S', 97),
    'POPART': ('S', 164), 'CERT': ('S', 113), 'AC': ('S', 165),
    # living room and kitchen sheets
    'MAP': ('L', 160, 352, 32, 32), 'GLOBE': ('L', 192, 352, 16, 32), 'SHELF_BOOKS': ('L', 160, 384, 32, 48),
    'PALM': ('L', 224, 0, 32, 48), 'TREE_POT': ('L', 160, 16, 32, 32),
    'FRAME_1': ('L', 0, 448, 16, 16), 'FRAME_2': ('L', 0, 480, 16, 16), 'FRAME_3': ('L', 0, 512, 16, 32),
    'MICROWAVE': ('K', 144, 512, 32, 16),
}
if ext:   # the houses across the street and a bush, for the window view
    CUT.update({'EXT_FACADE_1': ('EB', 0, 0, 96, 40), 'EXT_FACADE_2': ('EB', 208, 0, 96, 40), 'EXT_FACADE_3': ('EB', 416, 0, 96, 40), 'EXT_BUSH': ('EG', 204, 32, 40, 40)})
if ui:    # frames and plates for dialogs, bubbles and signs; item icons
    CUT.update({'UI_FRAME': ('U', 52, 124, 40, 40), 'UI_PLATE': ('U', 8, 244, 36, 36), 'UI_PLATE_2': ('U', 56, 244, 36, 36),
                'UI_PHONE': ('U', 128, 128, 16, 16), 'UI_HOURGLASS': ('U', 128, 160, 16, 16), 'UI_MAG': ('U', 224, 144, 16, 16),
                'UI_BOOK': ('U', 124, 178, 26, 28), 'UI_GEAR': ('U', 156, 178, 26, 26), 'UI_HEART': ('U', 176, 160, 16, 16), 'UI_STAR': ('U', 176, 16, 16, 16)})
    # top-bar buttons: 16x16 icon buttons (dark; orange for a switch that is on) and 24x14 plates for text buttons
    BTN = {'PLUS': (2, 1), 'MINUS': (3, 1), 'FULL': (1, 2), 'DOWN': (6, 2), 'UP': (7, 2), 'SOUND': (6, 3), 'MUTE': (7, 3), 'VOICE': (4, 0)}
    for n, (c, r) in BTN.items():
        CUT['UI_B_' + n] = ('U', 384 + 16 * c, 16 + 16 * r, 16, 16)
        if n in ('FULL', 'SOUND', 'VOICE'):
            CUT['UI_B_' + n + '_ON'] = ('U', 544 + 16 * c, 16 + 16 * r, 16, 16)
    CUT.update({'UI_B_TEXT': ('U', 396, 1, 24, 14), 'UI_B_TEXT_ON': ('U', 556, 1, 24, 14)})
NOTRIM = {k for k in CUT if k.startswith('FLOOR') or k.startswith('WALL') or k.startswith('UI_B_')}
# animated strips: name: (source, file, frame width, frames, frame height)
ANIM = {
    'A_COFFEE': ('A', 'animated_coffee.png', 16, 6), 'A_SERVER': ('A', 'animated_control_room_server.png', 16, 3),
    'A_CLOCK': ('A', 'animated_cuckoo_clock.png', 16, 10), 'A_CAT': ('A', 'animated_cat.png', 48, 12),
    'A_FISH': ('A', 'animated_fishtank_orange.png', 32, 8), 'A_FIRE': ('A', 'animated_chimney.png', 32, 3),
    'A_FRIDGE': ('A', 'animated_fridge.png', 32, 7), 'A_TOASTER': ('A', 'animated_toaster.png', 16, 11),
    'A_SINK': ('A', 'animated_sink.png', 32, 3), 'A_TV': ('A', 'animated_old_tv.png', 32, 6),
}
ANIM.update({'A_WALL': ('A', 'animated_control_room_screens.png', 64, 11), 'A_CAM': ('A', 'animated_security_camera_wall_left_.png', 16, 10)})
# a desk monitor whose screen scrolls a web page: only the monitor of each frame (rows 4 to 18), the desk keeps its own keyboard
ANIM_CROP = {'A_SCREEN': ('A', 'animated_control_room_facebook_scrolling.png', 16, 12, '192x15+0+4')}
if ext:
    ANIM['A_PIGEON'] = ('E', 'Pigeon_16x16.png', 16, 6)


def magick(*a):
    subprocess.run(['magick', *map(str, a)], check=True)


def single(n):
    return os.path.join(SRC['S'], 'Modern_Office_Singles_%d.png' % n)


for k, p in SRC.items():
    if not os.path.exists(p):
        sys.exit('missing: %s (%s)' % (p, k))

tmp = tempfile.mkdtemp()
furn, anim = {}, {}
uri = lambda p: 'data:image/png;base64,' + base64.b64encode(open(p, 'rb').read()).decode()
for name, spec in CUT.items():
    out = os.path.join(tmp, name + '.png')
    if spec[0] == 'S':
        magick(single(spec[1]), '-trim', '+repage', out)
    else:
        src, x, y, w, h = spec
        cmd = [SRC[src], '-crop', '%dx%d+%d+%d' % (w, h, x, y), '+repage']
        if name not in NOTRIM:
            cmd += ['-trim', '+repage']
        magick(*cmd, out)
    furn[name] = uri(out)
for name, (src, fn, fw, n) in ANIM.items():
    p = os.path.join(SRC[src], fn)
    if not os.path.exists(p):
        print('skip (missing):', fn); continue
    furn[name] = uri(p); anim[name] = [fw, n]
for name, (src, fn, fw, n, crop) in ANIM_CROP.items():
    p = os.path.join(SRC[src], fn)
    if not os.path.exists(p):
        print('skip (missing):', fn); continue
    o = os.path.join(tmp, name + '.png'); magick(p, '-crop', crop, '+repage', o)
    furn[name] = uri(o); anim[name] = [fw, n]

# characters: each session wears a look of its own, put together in the browser from Character Generator layers
# (body, eyes, outfit, hairstyle, an accessory now and then), picked by its id. Every layer is cut the same way
# as a look: 25 columns x 3 rows (down, up, right) of 16x32 frames
#   0-5 walk, 6 stand, 7-12 idle (breathing, blinking), 13-18 phone, 19-24 sitting sideways (facing right; flipped for left)
# generator sheet rows (32 px): 0 stand, 1 idle, 2 walk, 4 sit, 6 phone; animation rows run right 0-5, up 6-11, left 12-17, down 18-23
GEN = os.path.join(INT, '2_Characters', 'Character_Generator')
FRAMES = {d: [(2, o + c) for c in range(6)] + [(1, o)] + [(1, o + c) for c in range(6)] + [(6, c) for c in range(4, 10)] + [(4, c) for c in range(6)]
          for d, o in (('down', 18), ('up', 6), ('right', 0))}


def strip(src, out):
    """One layer (or a premade look) as a 400x96 strip: three rows of 25 frames."""
    cmd = [src, '-write', 'mpr:s', '+delete', '-background', 'none']
    for d in ('down', 'up', 'right'):
        cmd += ['(']
        for r, c in FRAMES[d]:
            cmd += ['(', 'mpr:s', '-crop', '16x32+%d+%d' % (c * 16, r * 32), '+repage', ')']
        cmd += ['+append', ')']
    magick(*cmd, '-append', out)


# what an office wears: skin tones only (no green or lilac bodies), everyday clothes (no chef, medic, swimwear, overalls,
# sports kit, sailor suit or hooded costume), natural hair colours (no 27-29 anime styles); a beard or moustache takes the
# hair's colour; no cap (the helpers wear the yellow one)
BODIES = [1, 2, 3, 4, 7]
OUTFITS = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 14, 15, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 29]
HAIRS = list(range(1, 27))
HAIR_COLOURS = [1, 2, 3, 5, 6, 7]         # ginger, light brown, brown, grey, ash, near black (dark brown maps unevenly, left out)
BEARD_OF = {1: 2, 2: 3, 3: 1, 5: 4, 6: 4, 7: 5}   # hair colour -> beard and moustache variant
GLASSES = [1, 2, 4, 6]
BEANIES = [1, 3, 4, 5]
gen = lambda *a: os.path.join(GEN, *a)


def colours(f, crop='896x224+0+0'):
    """Pixel -> RGBA hex of the rows a look uses (0 to 7), for palette maps between colour variants of one drawing."""
    out = subprocess.run(['magick', f, '-crop', crop, '+repage', 'txt:-'], capture_output=True, text=True, check=True).stdout
    d = {}
    for line in out.splitlines()[1:]:
        xy, rest = line.split(':', 1)
        h = rest.split('#')[1][:8].lower()
        if h[6:] != '00':
            d[xy] = h
    return d


def palette(base, other):
    """The colour swap that turns one variant into another: each base colour to the colour it most often becomes.
    Colour variants in these packs are palette swaps of one drawing, so the browser can recolour one strip."""
    m = {}
    for k, c in base.items():
        m.setdefault(c, {}); t = other.get(k, c); m[c][t] = m[c].get(t, 0) + 1
    return [[c, max(t, key=t.get)] for c, t in sorted(m.items()) if max(t, key=t.get) != c]


layers = []                                # (kind, file) in sheet order
for b in BODIES: layers.append(('body', gen('Bodies', '16x16', 'Body_%02d.png' % b)))
for e in range(1, 8): layers.append(('eyes', gen('Eyes', '16x16', 'Eyes_%02d.png' % e)))
outfits = []                               # [strip, [palette per further colour]]
for o in OUTFITS:
    vs = sorted(f for f in os.listdir(gen('Outfits', '16x16')) if f.startswith('Outfit_%02d_' % o) and f.endswith('.png'))
    base = colours(gen('Outfits', '16x16', vs[0]))
    outfits.append([len(layers), [palette(base, colours(gen('Outfits', '16x16', v))) for v in vs[1:]]])
    layers.append(('outfit', gen('Outfits', '16x16', vs[0])))
hairs = []
for h in HAIRS:
    hairs.append(len(layers)); layers.append(('hair', gen('Hairstyles', '16x16', 'Hairstyle_%02d_%02d.png' % (h, HAIR_COLOURS[0]))))
PG = os.path.join(ui, '16x16', 'Portrait_Generator') if ui else None   # talking heads for the dialog box, from the same layers
hair_pal = [[]]                            # a palette per hair colour, the first is the drawing itself
for c in HAIR_COLOURS[1:]:
    acc = {}
    pairs = [(gen('Hairstyles', '16x16', 'Hairstyle_%02d_%02d.png' % (h, HAIR_COLOURS[0])), gen('Hairstyles', '16x16', 'Hairstyle_%02d_%02d.png' % (h, c)), '896x224+0+0') for h in HAIRS[:8]]
    if PG:                                 # portraits use one more shade; the swap is the same for every style, eight are plenty
        pairs += [(os.path.join(PG, 'Hairstyles', 'PG_Hairstyle_%02d_%d.png' % (h, HAIR_COLOURS[0])), os.path.join(PG, 'Hairstyles', 'PG_Hairstyle_%02d_%d.png' % (h, c)), '320x32+0+0') for h in HAIRS[:8]]
    for a, b, crop in pairs:
        for fr, to in palette(colours(a, crop), colours(b, crop)):
            if fr.endswith('ff'):              # the soft shadow under the hair stays as it is
                acc.setdefault(fr, {}); acc[fr][to] = acc[fr].get(to, 0) + 1
    hair_pal.append([[fr, max(t, key=t.get)] for fr, t in sorted(acc.items())])
for v in range(1, 6): layers.append(('beard', gen('Accessories', '16x16', 'Accessory_13_Beard_%02d.png' % v)))
for v in range(1, 6): layers.append(('mustache', gen('Accessories', '16x16', 'Accessory_12_Mustache_%02d.png' % v)))
for v in GLASSES: layers.append(('glasses', gen('Accessories', '16x16', 'Accessory_15_Glasses_%02d.png' % v)))
for v in BEANIES: layers.append(('beanie', gen('Accessories', '16x16', 'Accessory_11_Beanie_%02d.png' % v)))
for _, f in layers:
    if not os.path.exists(f):
        sys.exit('missing: ' + f)
PER_ROW = 8                                # strips per sheet row, so the sheet stays under every browser's size limit
strips = []
for i, (_, f) in enumerate(layers):
    o = os.path.join(tmp, 'l%03d.png' % i); strip(f, o); strips.append(o)
rows = []
for r in range(0, len(strips), PER_ROW):
    o = os.path.join(tmp, 'lr%02d.png' % (r // PER_ROW))
    magick('-background', 'none', *strips[r:r + PER_ROW], '+append', o); rows.append(o)
sheet = os.path.join(tmp, 'parts.png')
magick('-background', 'none', *rows, '-append', '-define', 'png:compression-level=9', sheet)
kinds = {}
for i, (k, _) in enumerate(layers): kinds.setdefault(k, []).append(i)
kinds.update(outfit=outfits, hair=hairs, hairPal=hair_pal, beardOf=[BEARD_OF[c] - 1 for c in HAIR_COLOURS])
parts = dict(sheet=None, perRow=PER_ROW, w=400, h=96, **kinds)
pg_sheet = None
if PG:   # the same choices as a portrait: skin, eyes, hair (recoloured the same way), beard, moustache, glasses, beanie; row 0 talks
    pgl = []
    pgl += [('body', os.path.join(PG, 'Skins', 'PG_Skin_%d.png' % b)) for b in BODIES]
    pgl += [('eyes', os.path.join(PG, 'Eyes', 'PG_Eyes_%02d.png' % e)) for e in range(1, 8)]
    pgl += [('hair', os.path.join(PG, 'Hairstyles', 'PG_Hairstyle_%02d_%d.png' % (h, HAIR_COLOURS[0]))) for h in HAIRS]
    pgl += [('beard', os.path.join(PG, 'Accessories', 'PG_Accessory_13_Beard_%d.png' % v)) for v in range(1, 6)]
    pgl += [('mustache', os.path.join(PG, 'Accessories', 'PG_Accessory_12_Mustache_%d.png' % v)) for v in range(1, 6)]
    pgl += [('glasses', os.path.join(PG, 'Accessories', 'PG_Accessory_15_Glasses_%d.png' % v)) for v in GLASSES]
    pgl += [('beanie', os.path.join(PG, 'Accessories', 'PG_Accessory_11_Beanie_%d.png' % v)) for v in BEANIES]
    for _, f in pgl:
        if not os.path.exists(f):
            sys.exit('missing: ' + f)
    PG_ROW = 6
    ps = []
    for i, (_, f) in enumerate(pgl):
        o = os.path.join(tmp, 'p%03d.png' % i); magick(f, '-crop', '320x32+0+0', '+repage', o); ps.append(o)
    prow = []
    for r in range(0, len(ps), PG_ROW):
        o = os.path.join(tmp, 'pr%02d.png' % (r // PG_ROW)); magick('-background', 'none', *ps[r:r + PG_ROW], '+append', o); prow.append(o)
    # the box every head stays in over all frames and layers, so the dialog can show it bigger
    box = subprocess.run(['magick', *ps, '-crop', '32x32', '+repage', '-background', 'none', '-flatten', '-format', '%@', 'info:'],
                         capture_output=True, text=True, check=True).stdout.strip()
    bw, rest = box.split('x'); bh, bx, by = rest.split('+')
    pg_sheet = os.path.join(tmp, 'portraits.png')
    magick('-background', 'none', *prow, '-append', '-define', 'png:compression-level=9', pg_sheet)
    pk = {}
    for i, (k, _) in enumerate(pgl): pk.setdefault(k, []).append(i)
    parts['pg'] = dict(sheet=None, perRow=PG_ROW, w=320, h=32, frames=10, box=[int(bx), int(by), int(bw), int(bh)], **pk)

base = open(os.path.join(here, '..', 'web', 'assets.js')).read()
j = json.loads(base[base.index('{'):base.rindex('}') + 1])
j.pop('cast', None); j.pop('looks', None)   # looks come from the layers (parts) instead of a premade cast
parts['sheet'] = uri(sheet)
if pg_sheet:
    parts['pg']['sheet'] = uri(pg_sheet)
j['parts'] = parts
j['furniture'].update(furn)
j['anim'] = anim
j['cols'] = {'walk': [0, 1, 2, 3, 4, 5], 'stand': 6, 'idle': [7, 8, 9, 10, 11, 12], 'type': [7, 8], 'read': [7, 8], 'seated': 6,
             'phone': [13, 14, 15, 16, 17, 18], 'sit': [19, 20, 21, 22, 23, 24]}
j['walkFps'] = 10
j['skinAt'] = [7, 17]
j['chairOver'] = True
j['cozy'] = 2                        # the dense office plan with rooms, desk sets and animated pieces
j['credit'] = 'Графика: LimeZu · limezu.itch.io'
with open(OUT, 'w') as f:
    f.write('/* generated by tools/build_limezu.sh (build_limezu.py) from a licensed copy of LimeZu Modern Office and Modern Interiors; never commit or publish */\n'
            'window.OFFICE_ASSETS = ' + json.dumps(j) + ';\n')
print('wrote', OUT, os.path.getsize(OUT), 'bytes,', len(layers), 'layers (%d KB),' % (os.path.getsize(sheet) // 1024), len(furn), 'pieces,', len(anim), 'animated')
