"""Builds the photoreal layer for the Barrigada Heights sample from the 2020 NOAA lidar.

Inputs: the two pinned COPC tiles (see docs/SURVEY_CHECK.md), rasters.npz from rasters.py,
and public/data/barrigada-detail.json (building outlines, roads).
Outputs in --out:
  foliage.bin   Float32 records [e-E0, n-N0, z, size, shade, kind] per foliage voxel
  wood.bin      Float32 segments [e0-E0, n0-N0, z0, e1-E0, n1-N0, z1, r0]: trunks and limbs
  cover.png     RGBA 0.5 m ground map: R forest floor, G smooth paving, B tone (128 neutral), A shrub
  meta.json     bounds, counts, input digests
"""
import argparse, hashlib, json, math, os
import numpy as np, laspy
from scipy import ndimage
from PIL import Image, ImageDraw

E0, E1, N0, N1, RES = 264000.0, 264500.0, 1491750.0, 1492500.0, 0.5
W, H = int((E1 - E0) / RES), int((N1 - N0) / RES)
# Tile→DEM frame offset (SURVEY_CHECK.md) plus the measured lidar→outline registration
# (lidar features sit ~0.75 m east and ~0.6 m south of the USA Structures outlines).
DE, DN, DZ = 0.44 + 0.75, 0.18 - 0.6, 0.43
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
# ---------------------------------------------------------------- wires and poles (voxel linearity)
S1 = np.zeros((len(key), 3)); S2 = np.zeros((len(key), 3, 3)); NC = np.zeros(len(key))
for dx in range(-2, 3):
    for dy in range(-2, 3):
        for dz in range(-2, 3):
            hit = present(((ix + dx) * 1200 + (iy + dy)) * 400 + (iz + dz)) if (dx or dy or dz) else np.ones(len(key), bool)
            off = np.array([dx, dy, dz], float)
            S1[hit] += off; S2[hit] += np.outer(off, off); NC[hit] += 1
mu = S1 / NC[:, None]
cov = S2 / NC[:, None, None] - mu[:, :, None] * mu[:, None, :]
ev, evec = np.linalg.eigh(cov)
l1 = ev[:, 2]; l2 = ev[:, 1]
lin = (l1 - l2) / np.maximum(l1, 1e-6)
dirz = np.abs(evec[:, 2, 2])
wire = (lin > 0.7) & (dirz < 0.5) & (NC <= 20) & (vh > 3.5)
print('wire voxels', wire.sum())
from skimage.transform import probabilistic_hough_line
wimg = np.zeros((int((N1 - N0)), int((E1 - E0))), bool)
wimg[np.clip((vn[wire] - N0).astype(int), 0, wimg.shape[0] - 1), np.clip((ve[wire] - E0).astype(int), 0, wimg.shape[1] - 1)] = True
segs = probabilistic_hough_line(wimg, threshold=8, line_length=30, line_gap=10, rng=np.random.default_rng(3))
# Keep long, well-supported segments; merge near-duplicates.
lines = []
we, wn, wh = ve[wire], vn[wire], vh[wire]
for (x0, y0), (x1, y1) in sorted(segs, key=lambda sg: -math.hypot(sg[1][0] - sg[0][0], sg[1][1] - sg[0][1])):
    a0 = np.array([E0 + x0 + 0.5, N0 + y0 + 0.5]); a1 = np.array([E0 + x1 + 0.5, N0 + y1 + 0.5])
    d = a1 - a0; L = np.linalg.norm(d); u = d / L
    rel = np.stack([we - a0[0], wn - a0[1]], 1)
    t = rel @ u; off = np.abs(rel @ np.array([-u[1], u[0]]))
    near = (off < 1.2) & (t > -2) & (t < L + 2)
    if near.sum() < L * 0.35 or L < 35:
        continue
    ts = np.linspace(0, 1, 25)
    se = a0[0] + d[0] * ts; sn = a0[1] + d[1] * ts
    over = bgrow[np.clip(((sn - N0) / RES).astype(int), 0, H - 1), np.clip(((se - E0) / RES).astype(int), 0, W - 1)].mean()
    if over > 0.25:
        continue
    dup = False
    for q in lines:
        qa, qb = np.array(q[0]), np.array(q[1])
        qu = (qb - qa) / np.linalg.norm(qb - qa)
        if abs(qu @ u) > 0.97:
            # parallel: duplicate if both ends are within 3 m of the other line and overlapping
            pd = [abs((p_ - qa) @ np.array([-qu[1], qu[0]])) for p_ in (a0, a1)]
            if max(pd) < 3.0:
                ta = sorted([(a0 - qa) @ qu, (a1 - qa) @ qu]); lq = np.linalg.norm(qb - qa)
                if ta[1] > -5 and ta[0] < lq + 5:
                    dup = True; break
    if dup:
        continue
    lines.append([a0.tolist(), a1.tolist(), float(np.median(wh[near]))])
print('wire runs', len(lines))
# Poles along each run: ends and about every 40 m; merge poles that coincide.
poles = []
for a0, a1, hw in lines:
    a0 = np.array(a0); a1 = np.array(a1); L = np.linalg.norm(a1 - a0)
    k = max(1, round(L / 40))
    for i in range(k + 1):
        p_ = a0 + (a1 - a0) * i / k
        poles.append([float(p_[0]), float(p_[1]), hw + 1.2])
merged = []
for p_ in poles:
    m_ = [q for q in merged if math.hypot(p_[0] - q[0], p_[1] - q[1]) < 8]
    if m_:
        q = m_[0]; q[0] = (q[0] + p_[0]) / 2; q[1] = (q[1] + p_[1]) / 2; q[2] = max(q[2], p_[2])
    else:
        merged.append(list(p_))
poles = merged
# Spans follow the runs between consecutive poles near each run.
spans = []
for a0, a1, hw in lines:
    a0 = np.array(a0); a1 = np.array(a1); L = np.linalg.norm(a1 - a0); u = (a1 - a0) / L
    on = []
    for i, p_ in enumerate(poles):
        rel = np.array(p_[:2]) - a0
        if abs(rel @ np.array([-u[1], u[0]])) < 6 and -6 < rel @ u < L + 6:
            on.append((rel @ u, i))
    on.sort()
    for (t0, i0), (t1, i1) in zip(on, on[1:]):
        if t1 - t0 > 6 and [i0, i1] not in spans:
            spans.append([i0, i1])
print('poles', len(poles), 'spans', len(spans))
json.dump(dict(poles=[[round(p_[0] - E0, 2), round(p_[1] - N0, 2), round(p_[2], 2)] for p_ in poles], spans=spans),
          open(os.path.join(a.out, 'wires.json'), 'w'))
# Remove wire voxels and anything thin hugging the detected runs at wire height.
strip = wire.copy()
for a0, a1, hw in lines:
    a0 = np.array(a0); a1 = np.array(a1); L = np.linalg.norm(a1 - a0); u = (a1 - a0) / L
    rel = np.stack([ve - a0[0], vn - a0[1]], 1)
    t = rel @ u; off = np.abs(rel @ np.array([-u[1], u[0]]))
    strip |= (off < 1.3) & (t > -3) & (t < L + 3) & (vh > hw - 3.2) & (vh < hw + 2.0) & (NC <= 34)
print('stripped near wires', strip.sum())
interior = interior | strip
# Floating debris: small connected clusters (1.4 m grid) that never come within 3 m of the ground.
keepv = ~interior
cx = ((ve - E0) / 1.4).astype(int); cy = ((vn - N0) / 1.4).astype(int); cz = ((vz - 100) / 1.4).astype(int)
grid = np.zeros((cx.max() + 2, cy.max() + 2, cz.max() + 2), bool)
grid[cx[keepv], cy[keepv], cz[keepv]] = True
lab3, nl = ndimage.label(grid, structure=np.ones((3, 3, 3)))
sizes = np.bincount(lab3.ravel())
vl = lab3[cx, cy, cz]
minh = np.full(nl + 1, 99.0)
np.minimum.at(minh, vl[keepv], vh[keepv])
debris = keepv & (sizes[vl] < 40) & (minh[vl] > 3.0)
print('floating debris voxels', debris.sum())
interior = interior | debris
print('interior voxels', interior.sum(), 'of', len(key))
keep0 = ~interior
# Shade: brighter leaves where intensity is high (sunlit, healthy) relative to height band.
ish = np.clip((im - np.percentile(im, 5)) / (np.percentile(im, 95) - np.percentile(im, 5)), 0, 1)

# Shrub skirts: low foliage whose underside the lidar missed (or the solid-low filter took)
# is filled down toward the ground, off roads and buildings, so shrubs and hedges don't hover.
rimg = Image.new('L', (W, H), 0)
dri = ImageDraw.Draw(rimg)
for rd in man['roads']:
    dri.line([((e - E0) / RES, (n - N0) / RES) for e, n in rd['path']], fill=255, width=int(round((rd['width'] + 1.2) / RES)))
nofill = bgrow | (np.asarray(rimg) > 0)
low = keep0 & (vh > 1.0) & (vh < 3.2)
under = present(key - 1)
_, rr_, cc_ = gz(ve, vn)
src = np.nonzero(low & ~under & ~nofill[rr_, cc_])[0]
steps = np.floor((vh[src] - 0.45) / VOX).astype(int)
rep = np.repeat(src, steps)
k_ = np.concatenate([np.arange(1, s_ + 1) for s_ in steps]) if len(steps) else np.zeros(0, int)
fill = dict(e=ve[rep], n=vn[rep], z=vz[rep] - k_ * VOX, h=vh[rep] - k_ * VOX,
            shade=ish[rep] * np.clip(1 - 0.12 * k_, 0.5, 1), nrm=nrm[rep] * np.array([1, 1, 0.4]))
fill['nrm'] /= np.maximum(np.linalg.norm(fill['nrm'], axis=1, keepdims=True), 1e-6)
print('shrub skirt voxels', len(rep))
F = dict(e=np.concatenate([ve[keep0], fill['e']]), n=np.concatenate([vn[keep0], fill['n']]),
         z=np.concatenate([vz[keep0], fill['z']]), h=np.concatenate([vh[keep0], fill['h']]),
         shade=np.concatenate([ish[keep0], fill['shade']]), nrm=np.concatenate([nrm[keep0], fill['nrm']]))

def lod(F, cell):
    e, n, z = F['e'], F['n'], F['z']
    k = (np.floor((e - E0) / cell).astype(np.int64) * 2000 + np.floor((n - N0) / cell).astype(np.int64)) * 1000 + np.floor(z / cell).astype(np.int64)
    uk, inv, cnt = np.unique(k, return_inverse=True, return_counts=True)
    def mean(x):
        return np.bincount(inv, weights=x) / cnt
    nn = np.stack([mean(F['nrm'][:, 0]), mean(F['nrm'][:, 1]), mean(F['nrm'][:, 2])], 1)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-6)
    return dict(e=mean(e), n=mean(n), z=mean(z), h=mean(F['h']), shade=mean(F['shade']), nrm=nn, cnt=cnt)

levels = [
    dict(ve=F['e'], vn=F['n'], vz=F['z'], h=F['h'], shade=F['shade'], nrm=F['nrm'], cnt=np.ones(len(F['e'])), size=1.35),
]
l1 = lod(F, 1.4); l1['size'] = 2.5
l2 = lod(F, 2.8); l2['size'] = 4.6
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
# Only voxels that survived wire stripping and debris removal count as crown.
alive = ~(strip | debris)
chm = np.zeros((H // 2, W // 2), np.float32)  # 1 m
cx = np.clip(((ve - E0)).astype(int), 0, W // 2 - 1); cy = np.clip(((vn - N0)).astype(int), 0, H // 2 - 1)
np.maximum.at(chm, (cy[alive], cx[alive]), vh[alive])
sm = ndimage.gaussian_filter(chm, 1.2)
mx = ndimage.maximum_filter(sm, size=5)
# Crown support: plenty of foliage around the peak (poles and wires carry very little).
dens = ndimage.uniform_filter(np.zeros_like(chm) + 0, 1)
occ2 = np.zeros_like(chm)
np.add.at(occ2, (cy[alive], cx[alive]), 1.0)
dens = ndimage.uniform_filter(occ2, size=5) * 25
peaks = (sm == mx) & (sm > 3.0) & (chm > 3.5) & (dens > 40)
py, px = np.nonzero(peaks)
th = chm[py, px]
te = E0 + px + 0.5; tn = N0 + py + 0.5
tg, _, _ = gz(te, tn)
if poles:
    P = np.array([[p_[0], p_[1]] for p_ in poles])
    dmin = np.min(np.hypot(te[:, None] - P[None, :, 0], tn[:, None] - P[None, :, 1]), axis=1)
    okt = dmin > 3.0
    te, tn, th, tg = te[okt], tn[okt], th[okt], tg[okt]
# A trunk needs a crown: enough live foliage within 2.6 m around its upper half. Bare sticks
# (unlisted poles, stripped service drops) fail this.
from scipy.spatial import cKDTree
av = alive & (vh > 1.5)
kd = cKDTree(np.stack([ve[av], vn[av]], 1)); avh = vh[av]
crown_ok = np.array([np.sum((avh[idx] > 0.45 * h_) & (avh[idx] < h_ + 1.0)) >= 30
                     for idx, h_ in zip(kd.query_ball_point(np.stack([te, tn], 1), 2.6), th)], bool)
print('trunks without crown dropped', int((~crown_ok).sum()))
te, tn, th, tg = te[crown_ok], tn[crown_ok], th[crown_ok], tg[crown_ok]
# Where a trunk may stand: not in a building, not on a road or its kerb (1 m grid).
tk = Image.new('L', (W // 2, H // 2), 255)
dk = ImageDraw.Draw(tk)
for b in man['buildings']:
    dk.polygon([((e - E0), (n - N0)) for e, n in b['ring']], fill=0)
for rd in man['roads']:
    pts = [((e - E0), (n - N0)) for e, n in rd['path']]
    dk.line(pts, fill=0, width=int(round(rd['width'] + 1.6)))
    for x_, y_ in pts:
        rr = (rd['width'] + 1.6) / 2
        dk.ellipse([x_ - rr, y_ - rr, x_ + rr, y_ + rr], fill=0)
trunkable = np.asarray(tk) > 0
ok_t = trunkable[np.clip((tn - N0).astype(int), 0, H // 2 - 1), np.clip((te - E0).astype(int), 0, W // 2 - 1)]
te, tn, th, tg = te[ok_t], tn[ok_t], th[ok_t], tg[ok_t]
# Every crown cluster gets at least one trunk: label the 1 m canopy and add one under each
# unsupported cluster, at the trunkable cell nearest its foliage centre of mass.
canopy1 = (chm > 2.5) & (occ2 > 0)
lab, nlab = ndimage.label(canopy1, structure=np.ones((3, 3)))
has = np.zeros(nlab + 1, bool)
has[lab[np.clip((tn - N0).astype(int), 0, H // 2 - 1), np.clip((te - E0).astype(int), 0, W // 2 - 1)]] = True
areas = np.bincount(lab.ravel(), minlength=nlab + 1)
slices = ndimage.find_objects(lab)
add_e, add_n, add_h = [], [], []
for ci in range(1, nlab + 1):
    if has[ci] or areas[ci] < 5 or slices[ci - 1] is None:
        continue
    sl = slices[ci - 1]
    sub = (lab[sl] == ci)
    w8 = occ2[sl] * sub
    yy, xx = np.nonzero(sub & trunkable[sl])
    if len(yy) == 0:
        continue
    cy0, cx0 = ndimage.center_of_mass(w8)
    k_ = np.argmin((yy - cy0) ** 2 + (xx - cx0) ** 2)
    if (yy[k_] - cy0) ** 2 + (xx[k_] - cx0) ** 2 > 9:
        continue  # crown hangs over a road or roof from a tree we cannot place
    add_e.append(E0 + sl[1].start + xx[k_] + 0.5); add_n.append(N0 + sl[0].start + yy[k_] + 0.5)
    add_h.append(float(chm[sl][sub].max()))
if add_e:
    ae, an_, ah = np.array(add_e), np.array(add_n), np.array(add_h)
    ag, _, _ = gz(ae, an_)
    te = np.concatenate([te, ae]); tn = np.concatenate([tn, an_]); th = np.concatenate([th, ah]); tg = np.concatenate([tg, ag])
print('trunks added under unsupported crowns', len(add_e))
# Wood segments [e0, n0, z0, e1, n1, z1, r0] (e, n relative to E0, N0): a slightly leaning trunk
# into the crown and 3–6 limbs reaching out toward crown voxels.
segs = []
for e_, n_, h_, g_ in zip(te, tn, th, tg):
    r0 = 0.05 + h_ * rng.uniform(0.009, 0.016)
    top = g_ + h_ * rng.uniform(0.5, 0.68)
    lean = rng.normal(0, 0.03, 2) * h_
    te1, tn1 = e_ + lean[0], n_ + lean[1]
    segs.append([e_ - E0, n_ - N0, g_ - 0.4, te1 - E0, tn1 - N0, top, r0])
    idx = kd.query_ball_point([te1, tn1], min(5.0, 1.5 + h_ * 0.35))
    if not idx:
        continue
    idx = np.array(idx)
    hz = avh[idx]
    cand = idx[(hz > (top - g_) * 0.9) & (hz < h_ * 0.9)]
    if len(cand) == 0:
        continue
    pts = np.stack([kd.data[cand, 0], kd.data[cand, 1], g_ + avh[cand]], 1)
    az = np.arctan2(pts[:, 1] - tn1, pts[:, 0] - te1)
    nb = int(rng.integers(3, 7))
    for bi_ in range(nb):
        lo_, hi_ = -np.pi + bi_ * 2 * np.pi / nb, -np.pi + (bi_ + 1) * 2 * np.pi / nb
        sel = np.nonzero((az >= lo_) & (az < hi_))[0]
        if len(sel) == 0:
            continue
        # Farthest of a few random picks: limbs reach toward the crown edge.
        pick = rng.choice(sel, min(4, len(sel)), replace=False)
        d2 = (pts[pick, 0] - te1) ** 2 + (pts[pick, 1] - tn1) ** 2
        q = pts[pick[np.argmax(d2)]]
        zs = top - rng.uniform(0.2, 1.2)
        st = np.array([te1, tn1, zs])
        end = st + (q - st) * 0.8
        L_ = float(np.linalg.norm(end - st))
        # Two bent pieces (rising elbow, slight sideways kink), thinning outward, plus a fork.
        side = np.array([-(end - st)[1], (end - st)[0], 0.0])
        side /= max(np.linalg.norm(side), 1e-6)
        mid = st + (end - st) * rng.uniform(0.4, 0.55) + np.array([0, 0, L_ * rng.uniform(0.08, 0.2)]) + side * L_ * rng.normal(0, 0.08)
        rb = r0 * rng.uniform(0.4, 0.6)
        segs.append([st[0] - E0, st[1] - N0, st[2], mid[0] - E0, mid[1] - N0, mid[2], rb])
        segs.append([mid[0] - E0, mid[1] - N0, mid[2], end[0] - E0, end[1] - N0, end[2], rb * 0.62])
        if L_ > 1.5:
            fk = mid + (end - st) * 0.35 + side * L_ * rng.choice([-1, 1]) * rng.uniform(0.2, 0.35) + np.array([0, 0, L_ * 0.15])
            segs.append([mid[0] - E0, mid[1] - N0, mid[2], fk[0] - E0, fk[1] - N0, fk[2], rb * 0.45])
segs = np.array(segs, np.float32)
segs.tofile(os.path.join(a.out, 'wood.bin'))
print('trunks', len(te), 'wood segments', len(segs))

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
            foliageRecordBytes=12, foliage=fol_meta, trunks=int(len(te)), wood=int(len(segs)),
            source='NOAA 2020 Guam topobathy lidar (InPort 64811), tiles 20200123_264000e_1492000n / 1492500n; offsets 0.44 E 0.18 N 0.43 Z')
json.dump(meta, open(os.path.join(a.out, 'meta.json'), 'w'), indent=1)

# ---------------------------------------------------------------- roofs per building
dsm = R['dsm']; tint = R['tint']
tlo, thi = np.percentile(tint, [5, 95])
roofs = []
for bi, b in enumerate(man['buildings']):
    ring = np.array(b['ring'])
    im1 = Image.new('L', (W, H), 0)
    ImageDraw.Draw(im1).polygon([((e - E0) / RES, (n - N0) / RES) for e, n in ring], fill=255)
    inner = ndimage.binary_erosion(np.asarray(im1) > 0, iterations=1)
    rr, cc = np.nonzero(inner)
    if len(rr) < 8:
        roofs.append(None); continue
    z = dsm[rr, cc]; g = ground[rr, cc]
    hag = z - g
    vegf = R['multi'][rr, cc] / np.maximum(R['hits'][rr, cc], 1)
    # Solid roof cells: raised, mostly single returns (overhanging foliage returns several).
    ok = (hag > 1.8) & (vegf < 0.3)
    if ok.sum() < 8:
        roofs.append(dict(kind='flat', eave=float(np.median(g) + 3.0), peak=float(np.median(g) + 3.4), angle=0.0, bright=0.5, ground=float(np.median(g)), measured=False)); continue
    e = E0 + (cc[ok] + 0.5) * RES; n = N0 + (rr[ok] + 0.5) * RES; z = z[ok]
    # Oriented frame from the outline's longest edge.
    d = np.diff(np.vstack([ring, ring[:1]]), axis=0)
    k = np.argmax(np.hypot(d[:, 0], d[:, 1]))
    ang = math.atan2(d[k, 1], d[k, 0])
    ca, sa = math.cos(ang), math.sin(ang)
    ce, cn = e.mean(), n.mean()
    u = (e - ce) * ca + (n - cn) * sa; v = -(e - ce) * sa + (n - cn) * ca
    uc = (u.max() + u.min()) / 2; vc = (v.max() + v.min()) / 2
    au = np.abs(u - uc); av = np.abs(v - vc)
    hu = (u.max() - u.min()) / 2; hv = (v.max() - v.min()) / 2
    zs = np.sort(z)
    peak = float(np.percentile(z, 97))
    def fit(x):
        A = np.vstack([np.ones_like(x), x]).T
        coef, *_ = np.linalg.lstsq(A, z, rcond=None)
        res = z - A @ coef
        return coef, float(np.median(np.abs(res)))
    flat_res = float(np.median(np.abs(z - np.median(z))))
    cg_v, gv_res = fit(av)            # gable, ridge along u
    cg_u, gu_res = fit(au)            # gable, ridge along v
    hipd = np.maximum(av, au - (hu - hv) if hu > hv else au)
    if hv > hu:
        hipd = np.maximum(au, av - (hv - hu))
    ch, hip_res = fit(hipd)
    cands = [('flat', flat_res, 0.0, 0.0), ('gable', gv_res, cg_v[1], ang), ('gable', gu_res, cg_u[1], ang + math.pi / 2), ('hip', hip_res, ch[1], ang)]
    kind, res, slope, rang = min(cands, key=lambda c: c[1] + (0.0 if c[0] == 'flat' else 0.04))
    if kind != 'flat' and not (-1.2 < slope < -0.15):
        kind, slope = 'flat', 0.0
    gmed = float(np.median(ground[rr, cc]))
    if kind == 'flat':
        top = float(np.percentile(z, 60))
        eave = top
    else:
        run = hv if (kind == 'gable' and rang == ang) else (hu if kind == 'gable' else min(hu, hv))
        top = peak
        eave = peak + slope * run
    br = float(np.clip((np.median(tint[rr, cc][ok]) - tlo) / (thi - tlo), 0, 1))
    roofs.append(dict(kind=kind, eave=round(eave, 2), peak=round(top, 2), angle=round(rang, 4), bright=round(br, 3),
                      ground=round(gmed, 2), res=round(res, 3), measured=True))
kinds = {}
for r_ in roofs:
    if r_: kinds[r_['kind']] = kinds.get(r_['kind'], 0) + 1
print('roof kinds', kinds)
json.dump(roofs, open(os.path.join(a.out, 'roofs.json'), 'w'))
