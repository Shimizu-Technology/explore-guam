"""Coarse photoreal layer for the backdrop around the sample, from the twelve 2020 NOAA lidar tiles
covering 263500–265000 E, 1491000–1493000 N (InPort 64811, public domain).

Outputs in --out:
  area_foliage.bin  records <u2 e*20, <u2 n*20 (rel. AE0/AN0), <u2 h*100 above ground, u1 size*10, u1 shade
  area_cover.png    RGBA 2 m ground map over the backdrop extent (R canopy, G smooth, B tone, A shrub)
  area_blocks.json  lidar building blocks outside the sample: oriented rectangles with heights
"""
import argparse, glob, json, math, os
import numpy as np, laspy
from scipy import ndimage
from PIL import Image

AE0, AE1, AN0, AN1 = 263500.0, 265000.0, 1491250.0, 1493000.0
SE0, SE1, SN0, SN1 = 264000.0, 264500.0, 1491750.0, 1492500.0
RES = 1.0
W, H = int((AE1 - AE0) / RES), int((AN1 - AN0) / RES)
DE, DN, DZ = 0.44 + 0.75, 0.18 - 0.6, 0.43

ap = argparse.ArgumentParser()
ap.add_argument('--tiles', required=True, help='folder of .copc.laz tiles')
ap.add_argument('--out', required=True)
a = ap.parse_args()

dsm = np.full(W * H, -np.inf, np.float32)
gmin = np.full(W * H, np.inf, np.float32)
first = np.zeros(W * H, np.int32)
multi = np.zeros(W * H, np.int32)
gsum = np.zeros(W * H, np.float64); gcnt = np.zeros(W * H, np.int32)
zs = np.zeros(W * H, np.float64); zs2 = np.zeros(W * H, np.float64)
for f in sorted(glob.glob(os.path.join(a.tiles, '*.copc.laz'))):
    with laspy.open(f) as rd:
        for ch in rd.chunk_iterator(3_000_000):
            e = np.asarray(ch.x) - DE; n = np.asarray(ch.y) - DN; z = np.asarray(ch.z) - DZ
            c = np.asarray(ch.classification)
            ok = (e >= AE0) & (e < AE1) & (n >= AN0) & (n < AN1) & ((c == 1) | (c == 2))
            e, n, z, c = e[ok], n[ok], z[ok], c[ok]
            rn = np.asarray(ch.return_number)[ok]; nr = np.asarray(ch.number_of_returns)[ok]
            it = np.asarray(ch.intensity)[ok].astype(np.float64)
            idx = ((n - AN0) / RES).astype(np.int64) * W + ((e - AE0) / RES).astype(np.int64)
            np.maximum.at(dsm, idx, z)
            g = c == 2
            np.minimum.at(gmin, idx[g], z[g])
            np.add.at(gsum, idx[g], it[g]); np.add.at(gcnt, idx[g], 1)
            zg = z[g] - 150
            np.add.at(zs, idx[g], zg); np.add.at(zs2, idx[g], zg * zg)
            f1 = rn == 1
            np.add.at(first, idx[f1], 1)
            np.add.at(multi, idx[f1 & (nr > 1)], 1)
    print('read', os.path.basename(f))

shape = (H, W)
def fill(arr, valid):
    ind = ndimage.distance_transform_edt(~valid, return_distances=False, return_indices=True)
    return arr[tuple(ind)]
gm = gmin.reshape(shape); gv = np.isfinite(gm)
ground = ndimage.median_filter(fill(np.where(gv, gm, 0), gv), 3)
ds = dsm.reshape(shape); dv = np.isfinite(ds)
ds = fill(np.where(dv, ds, 0), dv)
chm = np.clip(ds - ground, 0, 40)
mfrac = multi.reshape(shape) / np.maximum(first.reshape(shape), 1)
inside = np.zeros(shape, bool)
ys, xs = np.mgrid[0:H, 0:W]
ce = AE0 + (xs + 0.5) * RES; cn = AN0 + (ys + 0.5) * RES
inside = (ce >= SE0) & (ce < SE1) & (cn >= SN0) & (cn < SN1)

# Buildings: tall, flat, single-return surfaces.
rough = ndimage.generic_filter(ds, np.std, size=3)
bld = (chm > 2.4) & (mfrac < 0.18) & (rough < 0.35)
bld = ndimage.binary_opening(bld, iterations=1)
bld = ndimage.binary_closing(bld, iterations=1)
lab, nlab = ndimage.label(bld & ~inside)
blocks = []
for k, sl in enumerate(ndimage.find_objects(lab), start=1):
    m = lab[sl] == k
    area = m.sum() * RES * RES
    if area < 35 or area > 4000:
        continue
    yy, xx = np.nonzero(m)
    e = AE0 + (xx + sl[1].start + 0.5) * RES; n = AN0 + (yy + sl[0].start + 0.5) * RES
    pts = np.stack([e, n], 1)
    mu = pts.mean(0)
    cov = np.cov((pts - mu).T)
    w_, v_ = np.linalg.eigh(cov)
    ax = v_[:, 1]
    ang = math.atan2(ax[1], ax[0])
    u = (pts - mu) @ np.array([math.cos(ang), math.sin(ang)])
    v = (pts - mu) @ np.array([-math.sin(ang), math.cos(ang)])
    hu = (np.percentile(u, 98) - np.percentile(u, 2)) / 2 + 0.5
    hv = (np.percentile(v, 98) - np.percentile(v, 2)) / 2 + 0.5
    if hu * hv * 4 > area * 1.9:
        continue  # not rectangular enough (likely canopy)
    tops = ds[sl][m]; gs = ground[sl][m]
    blocks.append(dict(e=round(float(mu[0]), 2), n=round(float(mu[1]), 2), a=round(ang, 4), hu=round(float(hu), 2), hv=round(float(hv), 2),
                       top=round(float(np.percentile(tops, 85)), 2), g=round(float(np.percentile(gs, 20)), 2)))
print('blocks', len(blocks))
json.dump(blocks, open(os.path.join(a.out, 'area_blocks.json'), 'w'))
bldg = ndimage.binary_dilation(lab > 0, iterations=1)

# Far foliage: one card per 3 m cell near the canopy top, plus a mid-crown card for tall trees.
rng = np.random.default_rng(11)
C = 3
Hc, Wc = H // C, W // C
chm_c = chm[:Hc * C, :Wc * C].reshape(Hc, C, Wc, C)
veg = (chm > 1.2) & ~bldg & ~inside
veg_c = veg[:Hc * C, :Wc * C].reshape(Hc, C, Wc, C)
cnt_c = veg_c.sum(axis=(1, 3))
top_c = np.where(veg_c, chm_c, 0).max(axis=(1, 3))
mean_c = np.where(veg_c, chm_c, 0).sum(axis=(1, 3)) / np.maximum(cnt_c, 1)
yy, xx = np.nonzero(cnt_c >= 3)
recs = []
for (y, x) in zip(yy, xx):
    h = float(top_c[y, x]); hm = float(mean_c[y, x])
    e = AE0 + (x + 0.5) * C + rng.uniform(-0.8, 0.8)
    n = AN0 + (y + 0.5) * C + rng.uniform(-0.8, 0.8)
    recs.append((e, n, max(0.8, h - 1.0), min(6.0, 2.2 + h * 0.16), (hm / max(h, 0.1))))
    if h > 6:
        recs.append((e + rng.uniform(-0.7, 0.7), n + rng.uniform(-0.7, 0.7), h * rng.uniform(0.45, 0.65), min(6.5, 2.5 + h * 0.2), 0.3))
r = np.array(recs)
rec = np.zeros(len(r), dtype=[('e', '<u2'), ('n', '<u2'), ('h', '<u2'), ('size', 'u1'), ('shade', 'u1')])
rec['e'] = np.round((r[:, 0] - AE0) * 20); rec['n'] = np.round((r[:, 1] - AN0) * 20)
rec['h'] = np.round(r[:, 2] * 100); rec['size'] = np.clip(np.round(r[:, 3] * 10), 1, 255)
rec['shade'] = np.round(np.clip(r[:, 4], 0, 1) * 255)
rec.tofile(os.path.join(a.out, 'area_foliage.bin'))
print('area foliage', len(rec))

# Ground cover at 2 m.
canopy = ndimage.gaussian_filter((chm > 2.0).astype(np.float32) * ~bldg, 2.0)
shrub = ndimage.gaussian_filter(((chm > 0.3) & (chm <= 2.0)).astype(np.float32), 1.0)
zv = np.where(gcnt > 2, zs2 / np.maximum(gcnt, 1) - (zs / np.maximum(gcnt, 1)) ** 2, 1).reshape(shape)
smooth = ndimage.gaussian_filter(((chm < 0.25) & (np.sqrt(np.clip(zv, 0, None)) < 0.012)).astype(np.float32), 1.5)
smooth = np.clip((smooth - 0.35) * 2.5, 0, 1)
gi = np.where(gcnt > 0, gsum / np.maximum(gcnt, 1), 0).reshape(shape).astype(np.float32)
gi = fill(gi, gcnt.reshape(shape) > 0)
tone = gi / np.maximum(ndimage.gaussian_filter(gi, 20), 1)
tone8 = np.clip(128 + (ndimage.gaussian_filter(tone, 1) - 1) * 160, 0, 255)
img = np.stack([canopy * 255, smooth * 255, tone8, shrub * 255], -1)
img = img.reshape(H // 2, 2, W // 2, 2, 4).mean(axis=(1, 3))
Image.fromarray(np.flipud(np.clip(img, 0, 255).astype(np.uint8)), 'RGBA').save(os.path.join(a.out, 'area_cover.png'), optimize=True)
json.dump(dict(bounds=dict(minE=AE0, maxE=AE1, minN=AN0, maxN=AN1), foliage=len(rec), blocks=len(blocks),
               recordBytes=8), open(os.path.join(a.out, 'area_meta.json'), 'w'))
