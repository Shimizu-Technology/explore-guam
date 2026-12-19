"""Builds the photoreal layer for the Barrigada Heights sample from the 2020 NOAA lidar.

Inputs: the two pinned COPC tiles (see docs/SURVEY_CHECK.md), rasters.npz from rasters.py,
and public/data/barrigada-detail.json (building outlines, roads).
Outputs in --out:
  foliage.bin   Float32 records [e-E0, n-N0, z, size, shade, kind] per foliage voxel
  trunks.bin    Float32 records [e-E0, n-N0, groundZ, height, radius] per detected tree
  cover.png     RGBA 0.5 m ground map: R forest floor, G smooth paving, B tone (128 neutral), A shrub
  meta.json     bounds, counts, input digests
"""
import argparse, hashlib, json, math, os
import numpy as np, laspy
from scipy import ndimage
from PIL import Image, ImageDraw

E0, E1, N0, N1, RES = 264000.0, 264500.0, 1491750.0, 1492500.0, 0.5
W, H = int((E1 - E0) / RES), int((N1 - N0) / RES)
DE, DN, DZ = 0.44, 0.18, 0.43
VOX = 0.7

ap = argparse.ArgumentParser()
ap.add_argument('--rasters', required=True)
ap.add_argument('--manifest', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('tiles', nargs='+')
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
R = np.load(a.rasters)
ground = R['ground']
man = json.load(open(a.manifest))

# Building mask at 0.5 m, outlines grown by 0.6 m (eaves) for foliage exclusion.
bimg = Image.new('L', (W, H), 0)
dr = ImageDraw.Draw(bimg)
for b in man['buildings']:
    ring = [((e - E0) / RES, (n - N0) / RES) for e, n in b['ring']]
    dr.polygon(ring, fill=255)
bmask = np.asarray(bimg) > 0
bgrow = ndimage.binary_dilation(bmask, iterations=2)
# Lidar roofs sit 1.5 m east of the outlines (SURVEY_CHECK.md): exclude both positions.
shift = int(round(1.5 / RES))
bgrow = bgrow | np.roll(bgrow, shift, axis=1)

def gz(e, n):
    c = np.clip(((e - E0) / RES).astype(np.int64), 0, W - 1)
    r = np.clip(((n - N0) / RES).astype(np.int64), 0, H - 1)
    return ground[r, c], r, c

skip_vox = os.path.exists(os.path.join(a.out, 'voxels.npz'))
keys_all = []; mult_all = []; it_all = []
for f in ([] if skip_vox else a.tiles):
    with laspy.open(f) as rd:
        for ch in rd.chunk_iterator(2_000_000):
            e = np.asarray(ch.x) - DE; n = np.asarray(ch.y) - DN; z = np.asarray(ch.z) - DZ
            c = np.asarray(ch.classification)
            ok = (e >= E0) & (e < E1) & (n >= N0) & (n < N1) & (c == 1)
            e, n, z = e[ok], n[ok], z[ok]
            it = np.asarray(ch.intensity)[ok]
            nr = np.asarray(ch.number_of_returns)[ok]
            g, r, cc = gz(e, n)
            hag = z - g
            keep = (hag > 0.35) & (hag < 30) & ~bgrow[r, cc]
            e, n, z, it, nr, hag = e[keep], n[keep], z[keep], it[keep], nr[keep], hag[keep]
            ix = ((e - E0) / VOX).astype(np.int64); iy = ((n - N0) / VOX).astype(np.int64)
            iz = (z / VOX).astype(np.int64)
            key = (ix * 1200 + iy) * 400 + iz
            keys_all.append(key); mult_all.append(nr > 1); it_all.append(it.astype(np.float32))
if not skip_vox:
  key = np.concatenate(keys_all); mult = np.concatenate(mult_all); it = np.concatenate(it_all)
  uk, inv, cnt = np.unique(key, return_inverse=True, return_counts=True)
  mfrac = np.bincount(inv, weights=mult) / cnt
  imean = np.bincount(inv, weights=it) / cnt
  ix = uk // 400 // 1200; iy = (uk // 400) % 1200; iz = uk % 400
  ve = E0 + (ix + 0.5) * VOX; vn = N0 + (iy + 0.5) * VOX; vz = (iz + 0.5) * VOX
  g, _, _ = gz(ve, vn)
  vh = vz - g
  print('raw voxels', len(uk))
  # Neighbour support in a 3x3x3 block (drops wires and isolated returns).
  occ = set(uk.tolist())
  sup = np.zeros(len(uk), np.int32)
  for dx in (-1, 0, 1):
      for dy in (-1, 0, 1):
          for dz in (-1, 0, 1):
              if dx == dy == dz == 0:
                  continue
              nk = ((ix + dx) * 1200 + (iy + dy)) * 400 + (iz + dz)
              sup += np.isin(nk, uk)
  solid_low = (vh < 2.4) & (mfrac < 0.25)  # cars, walls, fences: single returns near the ground
  keep = (sup >= 4) & (cnt >= 2) & ~solid_low
  print('kept voxels', keep.sum(), 'support<4', (sup < 4).sum(), 'solid low', solid_low.sum())
  np.savez_compressed(os.path.join(a.out, 'voxels.npz'), e=ve[keep], n=vn[keep], z=vz[keep], h=vh[keep],
                      cnt=cnt[keep], mfrac=mfrac[keep], imean=imean[keep], sup=sup[keep])

# ---------------------------------------------------------------- foliage LODs
V = np.load(os.path.join(a.out, 'voxels.npz'))
ve, vn, vz, vh, mf, im = V['e'], V['n'], V['z'], V['h'], V['mfrac'], V['imean']
ix = np.floor((ve - E0) / VOX).astype(np.int64); iy = np.floor((vn - N0) / VOX).astype(np.int64)
iz = np.floor(vz / VOX).astype(np.int64)
key = (ix * 1200 + iy) * 400 + iz
order = np.argsort(key); key_s = key[order]
def present(k):
    p = np.searchsorted(key_s, k)
    p = np.minimum(p, len(key_s) - 1)
    return key_s[p] == k
# Outward normal: away from the occupied neighbourhood (radius 2 voxels), biased up.
acc = np.zeros((len(key), 3))
n6 = np.zeros(len(key), np.int32)
for dx in range(-2, 3):
    for dy in range(-2, 3):
        for dz in range(-2, 3):
            if dx == dy == dz == 0:
                continue
            hit = present(((ix + dx) * 1200 + (iy + dy)) * 400 + (iz + dz))
            w = 1.0 / math.sqrt(dx * dx + dy * dy + dz * dz) if False else 1.0
            acc[hit] += (dx, dy, dz)
            if abs(dx) + abs(dy) + abs(dz) == 1:
                n6 += hit
nrm = -acc
nrm[:, 2] += 1.5  # sky-facing bias
nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-6)
interior = n6 == 6
print('interior voxels', interior.sum(), 'of', len(key))
keep0 = ~interior
# Shade: brighter leaves where intensity is high (sunlit, healthy) relative to height band.
ish = np.clip((im - np.percentile(im, 5)) / (np.percentile(im, 95) - np.percentile(im, 5)), 0, 1)

def lod(sel, cell):
    e, n, z = ve[sel], vn[sel], vz[sel]
    k = (np.floor((e - E0) / cell).astype(np.int64) * 2000 + np.floor((n - N0) / cell).astype(np.int64)) * 1000 + np.floor(z / cell).astype(np.int64)
    uk, inv, cnt = np.unique(k, return_inverse=True, return_counts=True)
    def mean(x):
        return np.bincount(inv, weights=x) / cnt
    nn = np.stack([mean(nrm[sel, 0]), mean(nrm[sel, 1]), mean(nrm[sel, 2])], 1)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-6)
    return dict(e=mean(e), n=mean(n), z=mean(z), h=mean(vh[sel]), shade=mean(ish[sel]), nrm=nn, cnt=cnt)

levels = [
    dict(ve=ve[keep0], vn=vn[keep0], vz=vz[keep0], h=vh[keep0], shade=ish[keep0], nrm=nrm[keep0], cnt=np.ones(keep0.sum()), size=1.35),
]
l1 = lod(keep0, 1.4); l1['size'] = 2.5
l2 = lod(keep0, 2.8); l2['size'] = 4.6
for L in (l1, l2):
    L['ve'], L['vn'], L['vz'] = L.pop('e'), L.pop('n'), L.pop('z')
levels += [l1, l2]
TILE = 50.0
TX, TY = int((E1 - E0) / TILE), int((N1 - N0) / TILE)
rng = np.random.default_rng(7)
fol_meta = []
blobs = []
for li, L in enumerate(levels):
    n_ = len(L['ve'])
    tile = np.clip(np.floor((L['ve'] - E0) / TILE).astype(int), 0, TX - 1) * TY + np.clip(np.floor((L['vn'] - N0) / TILE).astype(int), 0, TY - 1)
    o = np.argsort(tile, kind='stable')
    rec = np.zeros(n_, dtype=[('e', '<u2'), ('n', '<u2'), ('z', '<u2'), ('size', 'u1'), ('shade', 'u1'), ('nx', 'i1'), ('ny', 'i1'), ('nz', 'i1'), ('var', 'u1')])
    rec['e'] = np.round((L['ve'][o] - E0) * 50); rec['n'] = np.round((L['vn'][o] - N0) * 50)
    rec['z'] = np.round((L['vz'][o] - 100) * 100)
    jitter = rng.uniform(0.8, 1.25, n_)
    rec['size'] = np.clip(np.round(L['size'] * jitter * 20), 1, 255)
    rec['shade'] = np.round(np.clip(L['shade'][o], 0, 1) * 255)
    nn = L['nrm'][o]
    rec['nx'] = np.round(nn[:, 0] * 127); rec['ny'] = np.round(nn[:, 1] * 127); rec['nz'] = np.round(nn[:, 2] * 127)
    # Variant: fine foliage for low dense scrub (tangantangan), broadleaf otherwise.
    hh = L['h'][o]
    var = rng.integers(0, 2, n_)
    var = np.where((hh < 7) & (rng.random(n_) < 0.6), 2, var)
    var = np.where(rng.random(n_) < 0.15, 3, var)
    rec['var'] = var
    counts = np.bincount(tile[o], minlength=TX * TY)
    blobs.append(rec.tobytes())
    fol_meta.append(dict(count=int(n_), tileCounts=counts.tolist(), size=L['size']))
    print('lod', li, n_)
with open(os.path.join(a.out, 'foliage.bin'), 'wb') as fh:
    offs = []
    for b in blobs:
        offs.append(fh.tell()); fh.write(b)
for m_, o_ in zip(fol_meta, offs):
    m_['byteOffset'] = o_

# ---------------------------------------------------------------- trunks
chm = np.zeros((H // 2, W // 2), np.float32)  # 1 m
cx = np.clip(((ve - E0)).astype(int), 0, W // 2 - 1); cy = np.clip(((vn - N0)).astype(int), 0, H // 2 - 1)
np.maximum.at(chm, (cy, cx), vh)
sm = ndimage.gaussian_filter(chm, 1.2)
mx = ndimage.maximum_filter(sm, size=5)
peaks = (sm == mx) & (sm > 3.0) & (chm > 3.5)
py, px = np.nonzero(peaks)
th = chm[py, px]
te = E0 + px + 0.5; tn = N0 + py + 0.5
tg, _, _ = gz(te, tn)
tr = np.zeros(len(te), dtype=[('e', '<f4'), ('n', '<f4'), ('g', '<f4'), ('h', '<f4'), ('r', '<f4')])
tr['e'] = te - E0; tr['n'] = tn - N0; tr['g'] = tg; tr['h'] = th * rng.uniform(0.55, 0.75, len(te)); tr['r'] = 0.05 + th * rng.uniform(0.009, 0.016, len(te))
tr.tofile(os.path.join(a.out, 'trunks.bin'))
print('trunks', len(te))

# ---------------------------------------------------------------- ground cover map
ndsm = R['dsm'] - ground
vegtop = np.zeros((H, W), np.float32)
c2 = np.clip(((ve - E0) / RES).astype(int), 0, W - 1); r2 = np.clip(((vn - N0) / RES).astype(int), 0, H - 1)
np.maximum.at(vegtop, (r2, c2), vh)
canopy = ndimage.gaussian_filter((vegtop > 2.0).astype(np.float32), 2.0)
shrub = ndimage.gaussian_filter(((vegtop > 0.3) & (vegtop <= 2.0)).astype(np.float32), 1.0)
zstd = np.sqrt(np.nan_to_num(R['zvar'], nan=1.0))
openg = (ndsm < 0.25) & ~bmask
smooth = ndimage.gaussian_filter((openg & (zstd < 0.011)).astype(np.float32), 1.0)
smooth = np.clip((smooth - 0.35) * 2.5, 0, 1)
gi = R['gint'].astype(np.float32)
tone = gi / np.maximum(ndimage.gaussian_filter(gi, 20), 1)
tone = ndimage.gaussian_filter(tone, 0.7)
tone8 = np.clip(128 + (tone - 1) * 160, 0, 255)
img = np.stack([np.clip(canopy * 255, 0, 255), smooth * 255, tone8, np.clip(shrub * 255, 0, 255)], -1).astype(np.uint8)
Image.fromarray(np.flipud(img), 'RGBA').save(os.path.join(a.out, 'cover.png'), optimize=True)

meta = dict(version=1, bounds=dict(minE=E0, maxE=E1, minN=N0, maxN=N1), res=RES, tile=TILE, tilesE=TX, tilesN=TY,
            foliageRecordBytes=12, foliage=fol_meta, trunks=int(len(te)),
            source='NOAA 2020 Guam topobathy lidar (InPort 64811), tiles 20200123_264000e_1492000n / 1492500n; offsets 0.44 E 0.18 N 0.43 Z')
json.dump(meta, open(os.path.join(a.out, 'meta.json'), 'w'), indent=1)
