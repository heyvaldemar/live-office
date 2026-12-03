#!/usr/bin/env python3
"""Build web/officepixel.ttf: Press Start 2P with a plain lowercase t, under its own name.

Press Start 2P draws t as a dagger (a full-width bar across a centred stem), which reads as a cross on the TV.
This copy redraws that one glyph on the font's own 8x8 grid: a shorter stem than h or l, the bar on it and a foot
that turns right, like f turned over. Everything else is the original. The SIL OFL reserves the name
"Press Start 2P", so the copy is called Office Pixel; it stays under the OFL (docs/Press-Start-2P-OFL.txt).

Needs fontTools (pip install fonttools).  python3 tools/build_font.py [src.ttf] [out.ttf]
"""
import os
import sys

from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import ttProgram

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
T = ['........',          # rows top to bottom; row 6 sits on the baseline; '#' is one font pixel (125 units of 1000)
     '...##...',
     '.######.',
     '...##...',
     '...##...',
     '...##...',
     '....###.']


def build(src, out):
    f = TTFont(src)
    pen, u = TTGlyphPen(None), 125
    for r, line in enumerate(T):                     # one rectangle per run of pixels, clockwise: TrueType outer contours
        c = 0
        while c < 8:
            if line[c] != '#':
                c += 1
                continue
            e = c
            while e < 8 and line[e] == '#':
                e += 1
            x0, x1, y1 = c * u, e * u, 1000 - r * u
            y0 = y1 - u
            pen.moveTo((x0, y0)); pen.lineTo((x0, y1)); pen.lineTo((x1, y1)); pen.lineTo((x1, y0)); pen.closePath()
            c = e
    g = pen.glyph()
    g.program = ttProgram.Program()
    g.program.fromBytecode(b'')
    f['glyf']['t'] = g
    g.recalcBounds(f['glyf'])
    f['hmtx']['t'] = (f['hmtx']['t'][0], g.xMin)
    if 'DSIG' in f:
        del f['DSIG']                                # the signature no longer matches
    for rec in f['name'].names:
        s = rec.toUnicode()
        if rec.nameID == 0:
            s = s.rstrip() + ' Lowercase t redrawn 2026 for live-office; distributed under the SIL Open Font License 1.1.'
        elif rec.nameID == 6:
            s = 'OfficePixel-Regular'
        elif rec.nameID in (1, 3, 4, 16, 17, 18, 21):
            s = s.replace('Press Start 2P', 'Office Pixel').replace('PressStart2P', 'OfficePixel')
        rec.string = s
    left = [r.nameID for r in f['name'].names if r.nameID != 0 and 'Press Start' in r.toUnicode()]
    if left:
        sys.exit('name records still carry the reserved name: %s' % left)
    f.save(out)
    print('wrote', os.path.relpath(out, ROOT), os.path.getsize(out), 'bytes')


if __name__ == '__main__':
    a = sys.argv[1:]
    build(a[0] if a else os.path.join(ROOT, 'fonts', 'PressStart2P-Regular.ttf'),
          a[1] if len(a) > 1 else os.path.join(ROOT, 'web', 'officepixel.ttf'))
