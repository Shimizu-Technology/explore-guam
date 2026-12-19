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

def rosette_cluster(leaves, seed, size=1024, rosettes=26, per=(5, 9), length=(0.13, 0.19), hue=(1.0, 1.0, 1.0), twig=True, spray=False):
    """Leaf rosettes at twig tips (mango, breadfruit, tropical almond habit): leaves radiate from
    each tip with random foreshortening; back tips darker; thin twigs visible through the gaps."""
    rnd = random.Random(seed)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    from PIL import ImageDraw
    # Irregular crown outline: 4-6 lobes.
    lobes = []
    for _ in range(rnd.randint(5, 7)):
        a, r = rnd.random() * math.tau, size * rnd.uniform(0.06, 0.2)
        lobes.append((size / 2 + math.cos(a) * r, size / 2 + math.sin(a) * r, size * rnd.uniform(0.15, 0.22)))
    tips = []
    while len(tips) < rosettes:
        lx, ly, lr = rnd.choice(lobes)
        a, r = rnd.random() * math.tau, lr * math.sqrt(rnd.random())
        tips.append((rnd.random(), lx + math.cos(a) * r, ly + math.sin(a) * r))
    tips.sort()
    if twig:
        d = ImageDraw.Draw(canvas)
        # Short twigs from interior branch points to each tip, mostly hidden by the leaves.
        hubs = [(lx, ly + lr * 0.5) for lx, ly, lr in lobes]
        for depth, x, y in tips:
            hx, hy = min(hubs, key=lambda h: (h[0] - x) ** 2 + (h[1] - y) ** 2)
            c = int(55 + 35 * depth)
            d.line([(hx, hy), (x, y)], fill=(c, int(c * 0.82), int(c * 0.64), 255), width=max(1, int(3 * size / 1024)))
    for depth, x, y in tips:
        k = rnd.randint(*per)
        tilt = rnd.random() * math.tau
        tiltAmt = rnd.uniform(0.0, 0.7)
        shade = 0.5 + 0.62 * depth
        start = rnd.random() * math.tau
        for j in range(k):
            ang = start + j * math.tau / k + rnd.uniform(-0.25, 0.25)
            leaf = rnd.choice(leaves)
            L = rnd.uniform(*length) * size
            fore = 1.0 - tiltAmt * abs(math.cos(ang - tilt))
            s = L / leaf.size[1]
            lf = leaf.resize((max(2, int(leaf.size[0] * s * rnd.uniform(0.85, 1.1))), max(2, int(leaf.size[1] * s * fore))), Image.LANCZOS)
            # Leaf image has its base at the bottom: rotate so the tip points along ang.
            deg = -math.degrees(ang) - 90
            lf = lf.rotate(deg, resample=Image.BICUBIC, expand=True)
            off = L * fore * 0.5
            cx, cy = x + math.cos(ang) * off, y + math.sin(ang) * off
            sh = shade * rnd.uniform(0.88, 1.1)
            r, g, b, a = lf.split()
            r = r.point(lambda v, sh=sh: min(255, int(v * sh * hue[0])))
            g = g.point(lambda v, sh=sh: min(255, int(v * sh * hue[1])))
            b = b.point(lambda v, sh=sh, dp=depth: min(255, int(v * sh * hue[2] * (1.08 - 0.2 * dp))))
            lf = Image.merge('RGBA', (r, g, b, a))
            canvas.alpha_composite(lf, (int(cx - lf.size[0] / 2), int(cy - lf.size[1] / 2)))
    return bleed(canvas, 10 * size // 512)


def spray_cluster(leaves, seed, size=1024, count=60, length=(0.3, 0.45), hue=(1.0, 1.0, 1.0)):
    """Fine bipinnate sprays (tangantangan / acacia habit) fanned out from a few branch points."""
    rnd = random.Random(seed)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    items = []
    for _ in range(count):
        a, r = rnd.random() * math.tau, size * 0.3 * math.sqrt(rnd.random())
        items.append((rnd.random(), size / 2 + math.cos(a) * r, size / 2 + math.sin(a) * r * 0.85))
    items.sort()
    for depth, x, y in items:
        leaf = rnd.choice(leaves)
        s = rnd.uniform(*length) * size / max(leaf.size)
        lf = leaf.resize((max(2, int(leaf.size[0] * s)), max(2, int(leaf.size[1] * s * rnd.uniform(0.5, 1.0)))), Image.LANCZOS)
        lf = lf.rotate(rnd.uniform(0, 360), resample=Image.BICUBIC, expand=True)
        sh = 0.5 + 0.6 * depth
        r, g, b, a = lf.split()
        r = r.point(lambda v: min(255, int(v * sh * hue[0])))
        g = g.point(lambda v: min(255, int(v * sh * hue[1])))
        b = b.point(lambda v: min(255, int(v * sh * hue[2])))
        canvas.alpha_composite(Image.merge('RGBA', (r, g, b, a)), (int(x - lf.size[0] / 2), int(y - lf.size[1] / 2)))
    return bleed(canvas, 10 * size // 512)


def bleed(canvas, radius):
    arr = np.asarray(canvas).astype(np.float32)
    rgb, al = arr[..., :3], arr[..., 3:] / 255
    blur_rgb = np.asarray(Image.fromarray((rgb * al).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius))).astype(np.float32)
    blur_a = np.asarray(Image.fromarray((al[..., 0] * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius))).astype(np.float32)[..., None] / 255
    fillc = blur_rgb / np.maximum(blur_a, 1e-3)
    # Far-field fill: mean leaf colour so low mips don't go black.
    mean = (rgb * al).sum((0, 1)) / max(al.sum(), 1)
    fillc = np.where(blur_a > 0.02, fillc, mean)
    rgb = np.where(al > 0.5, rgb, fillc)
    return Image.fromarray(np.concatenate([np.clip(rgb, 0, 255), arr[..., 3:]], axis=-1).astype(np.uint8), 'RGBA')


def normalise(img, target):
    """Scale a cluster's leaf colour to a common mean so variants differ in form, not brightness."""
    arr = np.asarray(img).astype(np.float32)
    m = arr[..., 3] > 107
    mean = arr[m][:, :3].mean(0)
    arr[..., :3] = np.clip(arr[..., :3] * (np.array(target) / np.maximum(mean, 1)), 0, 255)
    return Image.fromarray(arr.astype(np.uint8), 'RGBA')


broad = leaves_from('LeafSet024', (3, 3))
fine = leaves_from('LeafSet019', (1, 3))
long_ = leaves_from('LeafSet013', (6, 1))[:4]  # the last two are heavily spotted
# 2x2 atlas, 1024 per variant: mango-like rosettes, round-leaf rosettes, tangantangan sprays, mixed.
atlas = Image.new('RGBA', (2048, 2048))
atlas.paste(normalise(rosette_cluster(long_, 11, rosettes=85, per=(6, 10), length=(0.11, 0.15), hue=(0.82, 0.95, 0.78)), (82, 114, 42)), (0, 0))
atlas.paste(normalise(rosette_cluster(broad, 12, rosettes=150, per=(4, 6), length=(0.065, 0.09), hue=(0.86, 0.96, 0.82)), (80, 116, 46)), (1024, 0))
atlas.paste(normalise(spray_cluster(fine, 13, count=170, length=(0.3, 0.44), hue=(0.95, 1.0, 0.9)), (60, 96, 40)), (0, 1024))
atlas.paste(normalise(rosette_cluster(long_ + broad, 14, rosettes=115, per=(5, 8), length=(0.075, 0.12), hue=(0.9, 0.97, 0.8)), (84, 116, 44)), (1024, 1024))
atlas.save(os.path.join(out, 'leaves_atlas.png'), optimize=True)
print('textures written to', out, sorted(os.listdir(out)))
