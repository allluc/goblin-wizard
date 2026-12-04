#!/usr/bin/env python3
"""Render the pixel-art goblin wizard into the app icon + header logo.
Usage: python3 tools/make-icons.py [A|B|C|D|E]   (default A; needs Pillow)
Sprites live in assets/sprites.json as 16x16 grids with a colour legend."""
import json, os, sys
from PIL import Image

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
data = json.load(open(os.path.join(root, 'assets', 'sprites.json')))
key = (sys.argv[1] if len(sys.argv) > 1 else 'A').upper()
if key not in data: sys.exit(f'unknown variant {key}; choose from {", ".join(data)}')
v = data[key]
im = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
for y, row in enumerate(v['grid']):
    for x, c in enumerate(row):
        if c != '.':
            h = v['pal'][c]
            im.putpixel((x, y), tuple(int(h[i:i + 2], 16) for i in (1, 3, 5)) + (255,))
os.makedirs(os.path.join(root, 'build'), exist_ok=True)
im.save(os.path.join(root, 'src', 'renderer', 'logo.png'))                                   # header logo (shown at 2x, pixelated)
big = im.resize((512, 512), Image.NEAREST); big.save(os.path.join(root, 'build', 'icon.png'))  # window + installer icon
print(f'variant {key} ({v["name"]}) -> src/renderer/logo.png, build/icon.png')
