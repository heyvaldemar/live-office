#!/usr/bin/env python3
"""Build the office's tab icon: web/favicon.ico (16, 32 and 48 px) and web/icon-192.png (phones, the home screen).

Drawn here pixel by pixel on a 16 x 16 grid in the colours of the page's own plates (no art from the licensed set):
a cream plate in a dark brown frame, a monitor with green terminal lines and a yellow cursor, a desk, a red mug.
Every size is the same drawing scaled by a whole number, so the pixels stay square.  Stdlib only.
    python3 tools/build_favicon.py [--preview out.png]
"""
import os
import struct
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GRID = [
    "..KKKKKKKKKKKK..",
    ".KPPPPPPPPPPPPK.",
    "KPPPPPPPPPPPPPpK",
    "KPPMMMMMMMMMPPpK",
    "KPPMSSSSSSSMPPpK",
    "KPPMSLLLLSSMPPpK",
    "KPPMSSSSSSSMPPpK",
    "KPPMSLLSCSSMPPpK",
    "KPPMSSSSSSSMPrpK",
    "KPPMMMMMMMMMRRpK",
    "KPPPPPPMMPPPRRpK",
    "KWWWWWWWWWWWWWWK",
    "KwwwwwwwwwwwwwwK",
    "KppppppppppppppK",
    ".KppppppppppppK.",
    "..KKKKKKKKKKKK..",
]
COLOURS = {
    'K': '3b2416',   # the frame, as on the page's plates
    'P': 'f3e4c2',   # cream
    'p': 'd8bf94',   # its shade
    'M': '2e2a38',   # the monitor
    'S': '1d2626',   # a dark screen
    'L': '8fe3a8',   # terminal lines, the green of «in the terminal»
    'C': 'ffd76a',   # the cursor
    'W': 'c08a5a',   # the desk
    'w': '8a5b39',   # its front
    'R': 'c8452f',   # a mug
    'r': 'f4efe6',   # its steam
}


def pixels(k):
    rows = []
    for line in GRID:
        assert len(line) == 16, line
        row = bytearray()
        for ch in line:
            rgba = bytes(4) if ch == '.' else bytes.fromhex(COLOURS[ch]) + b'\xff'
            row += rgba * k
        rows.extend([bytes(row)] * k)
    return rows


def png(rows):
    w, h = len(rows[0]) // 4, len(rows)
    raw = b''.join(b'\x00' + r for r in rows)
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def ico(images):                                    # PNG images inside an ICO, as every current browser reads them
    head = struct.pack('<HHH', 0, 1, len(images))
    off, entries, data = 6 + 16 * len(images), b'', b''
    for size, blob in images:
        entries += struct.pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32, len(blob), off + len(data))
        data += blob
    return head + entries + data


def main():
    web = os.path.join(ROOT, 'web')
    with open(os.path.join(web, 'favicon.ico'), 'wb') as f:
        f.write(ico([(16 * k, png(pixels(k))) for k in (1, 2, 3)]))
    with open(os.path.join(web, 'icon-192.png'), 'wb') as f:
        f.write(png(pixels(12)))
    print('wrote web/favicon.ico (16, 32, 48) and web/icon-192.png')
    if '--preview' in sys.argv:                     # the drawing large, on a light and a dark tab
        k, pad = 16, 16
        big = pixels(k)
        out = []
        for bg in ('f1f3f4', '202124'):
            b = bytes.fromhex(bg) + b'\xff'
            out += [b * (256 + 2 * pad)] * pad
            for r in big:
                px = bytearray()
                for i in range(0, len(r), 4):
                    px += r[i:i + 4] if r[i + 3] else b
                out.append(b * pad + bytes(px) + b * pad)
            out += [b * (256 + 2 * pad)] * pad
        with open(sys.argv[sys.argv.index('--preview') + 1], 'wb') as f:
            f.write(png(out))


if __name__ == '__main__':
    main()
