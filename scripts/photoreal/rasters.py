"""Rasterise the two 2020 NOAA lidar tiles over the Barrigada Heights sample at 0.5 m.

Outputs (npz in --work): ground (class 2 min z, filled from DEM-ish interpolation),
dsm (max z of first returns, classes 1/2), gint (median intensity of class-2 returns),
tint (median intensity of the highest returns per cell), hits (first-return count).
"""
import argparse, numpy as np, laspy
from scipy import ndimage

E0, E1, N0, N1, RES = 264000.0, 264500.0, 1491750.0, 1492500.0, 0.5
W, H = int((E1 - E0) / RES), int((N1 - N0) / RES)
# Measured tile offset relative to the DEM frame (docs/SURVEY_CHECK.md).
# Tile→DEM frame offset (SURVEY_CHECK.md) plus the measured lidar→outline registration
# (lidar features sit ~0.75 m east and ~0.6 m south of the USA Structures outlines).
DE, DN, DZ = 0.44 + 0.75, 0.18 - 0.6, 0.43

ap = argparse.ArgumentParser()
ap.add_argument('--out', required=True)
ap.add_argument('tiles', nargs='+')
a = ap.parse_args()

ground_min = np.full(W * H, np.inf, np.float32)
dsm = np.full(W * H, -np.inf, np.float32)
gsum = np.zeros(W * H, np.float64); gcnt = np.zeros(W * H, np.int32)
zs = np.zeros(W * H, np.float64); zs2 = np.zeros(W * H, np.float64)
mr = np.zeros(W * H, np.int32)
tsum = np.zeros(W * H, np.float64); tcnt = np.zeros(W * H, np.int32)
hits = np.zeros(W * H, np.int32)
pts_top = []
for f in a.tiles:
    with laspy.open(f) as r:
        for ch in r.chunk_iterator(2_000_000):
            e = np.asarray(ch.x) - DE; n = np.asarray(ch.y) - DN; z = np.asarray(ch.z) - DZ
            c = np.asarray(ch.classification); it = np.asarray(ch.intensity).astype(np.float64)
            rn = np.asarray(ch.return_number)
            ok = (e >= E0) & (e < E1) & (n >= N0) & (n < N1) & ((c == 1) | (c == 2))
            e, n, z, c, it, rn = e[ok], n[ok], z[ok], c[ok], it[ok], rn[ok]
            col = ((e - E0) / RES).astype(np.int64); row = ((n - N0) / RES).astype(np.int64)
            idx = row * W + col
            g = c == 2
            np.minimum.at(ground_min, idx[g], z[g])
            np.add.at(gsum, idx[g], it[g]); np.add.at(gcnt, idx[g], 1)
            zg = z[g] - 150.0
            np.add.at(zs, idx[g], zg); np.add.at(zs2, idx[g], zg * zg)
            nr = np.asarray(ch.number_of_returns)[ok]
            np.add.at(mr, idx[(nr > 1) & (rn == 1)], 1)
            np.maximum.at(dsm, idx, z)
            f1 = rn == 1
            np.add.at(hits, idx[f1], 1)
            pts_top.append((idx, z, it))
# Intensity of returns within 0.3 m of each cell's top.
for idx, z, it in pts_top:
    near = z >= dsm[idx] - 0.3
    np.add.at(tsum, idx[near], it[near]); np.add.at(tcnt, idx[near], 1)

def fill(arr, valid):
    if valid.all():
        return arr
    ind = ndimage.distance_transform_edt(~valid, return_distances=False, return_indices=True)
    return arr[tuple(ind)]

shape = (H, W)
gm = ground_min.reshape(shape); gv = np.isfinite(gm)
ground = fill(np.where(gv, gm, 0), gv)
ground = ndimage.median_filter(ground, 3)
ds = dsm.reshape(shape); dv = np.isfinite(ds)
ds = fill(np.where(dv, ds, 0), dv)
gint = np.where(gcnt > 0, gsum / np.maximum(gcnt, 1), np.nan).reshape(shape)
gint = fill(np.nan_to_num(gint), gcnt.reshape(shape) > 0)
tint = (tsum / np.maximum(tcnt, 1)).reshape(shape)
np.savez_compressed(a.out, ground=ground.astype(np.float32), dsm=ds.astype(np.float32),
                    gint=gint.astype(np.float32), tint=tint.astype(np.float32),
                    hits=hits.reshape(shape), gcount=gcnt.reshape(shape),
                    zvar=(np.where(gcnt > 2, zs2 / np.maximum(gcnt, 1) - (zs / np.maximum(gcnt, 1)) ** 2, np.nan)).reshape(shape).astype(np.float32),
                    multi=mr.reshape(shape))
print('cells', W, H, 'ground cover', gv.mean(), 'dsm cover', dv.mean())
