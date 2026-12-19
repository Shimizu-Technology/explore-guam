"""Builds the photoreal texture set from CC0 ambientCG sources (https://ambientcg.com, CC0 1.0).

usage: python textures.py <ambientcg-dir> <out-dir>
Copies 1K PBR maps for ground, paving, walls, bark and roofs, and composes leaf-cluster
cards (RGBA) from the LeafSet scans.
"""
import math, os, random, sys
import numpy as np
from PIL import Image, ImageFilter, ImageEnhance

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

COPY = {
    'grass': 'Grass004', 'grass2': 'Grass001', 'litter': 'ScatteredLeaves009', 'moss': 'Ground037',
    'dirt': 'Ground067', 'asphalt': 'Asphalt031', 'asphalt2': 'Asphalt026C', 'concrete': 'Concrete034',
    'plaster': 'Plaster001', 'bark': 'Bark012', 'roof': 'Concrete031', 'metal': 'CorrugatedSteel005',
}
for name, aid in COPY.items():
    for kind, suffix in (('color', 'Color'), ('normal', 'NormalGL'), ('rough', 'Roughness')):
        p = os.path.join(src, aid, f'{aid}_1K-JPG_{suffix}.jpg')
        if not os.path.exists(p):
            continue
        im = Image.open(p).convert('RGB' if kind != 'rough' else 'L')
        size = 1024 if kind != 'rough' else 512
        im = im.resize((size, size), Image.LANCZOS)
        im.save(os.path.join(out, f'{name}_{kind}.jpg'), quality=88)


def leaves_from(aid, grid):
    col = Image.open(os.path.join(src, aid, f'{aid}_1K-PNG_Color.png')).convert('RGB')
    op = Image.open(os.path.join(src, aid, f'{aid}_1K-PNG_Opacity.png')).convert('L')
    rgba = col.copy(); rgba.putalpha(op)
    w, h = rgba.size
    gx, gy = grid
    cells = []
    for j in range(gy):
        for i in range(gx):
            c = rgba.crop((i * w // gx, j * h // gy, (i + 1) * w // gx, (j + 1) * h // gy))
            bb = c.getchannel('A').point(lambda v: 255 if v > 40 else 0).getbbox()
            if bb:
                cells.append(c.crop(bb))
    return cells


def cluster(leaves, seed, size=512, count=70, leaf_scale=(0.16, 0.26), hue=(1.0, 1.0, 1.0), fill=0.42):
    rnd = random.Random(seed)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    items = []
    for _ in range(count):
        # Points in an irregular blob, denser at the centre.
        # Several sub-clumps (twig tips) instead of one disc: ragged, gappy silhouettes.
        sub = rnd.randrange(5)
        sa = sub * 1.2566 + seed
        sx, sy = math.cos(sa) * fill * size * 0.45, math.sin(sa) * fill * size * 0.45
        ang = rnd.random() * math.tau
        rad = (rnd.random() ** 0.8) * fill * size * 0.55
        ang2 = ang
        x0, y0 = sx + math.cos(ang2) * rad, sy + math.sin(ang2) * rad
        ang = math.atan2(y0, x0); rad = math.hypot(x0, y0)
        x = size / 2 + math.cos(ang) * rad
        y = size / 2 + math.sin(ang) * rad
        depth = rnd.random()
        items.append((depth, x, y))
    items.sort()
    for depth, x, y in items:
        leaf = rnd.choice(leaves)
        s = rnd.uniform(*leaf_scale) * size / max(leaf.size)
        lf = leaf.resize((max(2, int(leaf.size[0] * s)), max(2, int(leaf.size[1] * s))), Image.LANCZOS)
        lf = lf.rotate(rnd.uniform(0, 360), resample=Image.BICUBIC, expand=True)
        # Back leaves darker and bluer, front leaves lighter: self-shadowing inside the clump.
        shade = 0.45 + 0.7 * depth
        r, g, b, a = lf.split()
        r = r.point(lambda v: min(255, int(v * shade * hue[0])))
        g = g.point(lambda v: min(255, int(v * shade * hue[1])))
        b = b.point(lambda v: min(255, int(v * shade * hue[2] * (1.05 - 0.15 * depth))))
        lf = Image.merge('RGBA', (r, g, b, a))
        canvas.alpha_composite(lf, (int(x - lf.size[0] / 2), int(y - lf.size[1] / 2)))
    # Bleed colour into transparent texels so mipmaps don't fringe dark.
    arr = np.asarray(canvas).astype(np.float32)
    rgb, al = arr[..., :3], arr[..., 3:] / 255
    blur_rgb = np.asarray(Image.fromarray((rgb * al).astype(np.uint8)).filter(ImageFilter.GaussianBlur(12))).astype(np.float32)
    blur_a = np.asarray(Image.fromarray((al[..., 0] * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(12))).astype(np.float32)[..., None] / 255
    fillc = blur_rgb / np.maximum(blur_a, 1e-3)
    rgb = np.where(al > 0.5, rgb, fillc)
    outarr = np.concatenate([np.clip(rgb, 0, 255), arr[..., 3:]], axis=-1).astype(np.uint8)
    return Image.fromarray(outarr, 'RGBA')

broad = leaves_from('LeafSet024', (3, 3))
fine = leaves_from('LeafSet019', (1, 3))
# 2x2 atlas of four cluster variants: two broadleaf, one fine (tangantangan-like), one mixed.
atlas = Image.new('RGBA', (1024, 1024))
atlas.paste(cluster(broad, 1, count=190, leaf_scale=(0.07, 0.12), hue=(0.9, 0.98, 0.86)), (0, 0))
atlas.paste(cluster(broad, 2, count=240, leaf_scale=(0.055, 0.095), hue=(0.86, 0.96, 0.84)), (512, 0))
atlas.paste(cluster(fine, 3, count=110, leaf_scale=(0.16, 0.26), hue=(0.9, 1.0, 0.9)), (0, 512))
atlas.paste(cluster(broad + fine, 4, count=200, leaf_scale=(0.07, 0.15), hue=(0.95, 0.97, 0.82)), (512, 512))
atlas.save(os.path.join(out, 'leaves_atlas.png'), optimize=True)
print('textures written to', out, sorted(os.listdir(out)))
