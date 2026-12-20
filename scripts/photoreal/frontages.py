"""Estimate roadside wall runs from rasters.py's registered half-metre public lidar grid."""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_closing, find_objects, label

ROOT = Path(__file__).resolve().parents[2]


def wall_runs(path, surface, side):
    """Keep low, sustained returns in a consistent setback band. Distances run from the north."""
    delta = np.diff(path, axis=0)
    lengths = np.linalg.norm(delta, axis=1)
    chain = np.r_[0, lengths.cumsum()]
    s = np.arange(0.5, chain[-1], 1)
    i = np.searchsorted(chain, s) - 1
    direction = delta[i] / lengths[i, None]
    points = path[i] + direction * (s - chain[i])[:, None]
    normal = direction[:, ::-1] * [-side, side]
    offsets = np.arange(4.75, 9.25, 0.25)
    xy = points[:, None, :] + normal[:, None, :] * offsets[None, :, None]
    col, row = np.floor((xy - [264000, 1491750]) * 2).astype(int).T
    h = surface[row.T, col.T]
    candidates = []
    for k in range(2, len(offsets) - 2):
        band = h[:, k - 2:k + 3]
        profile = np.max(np.where(np.isfinite(band), band, 0), axis=1)
        low = (profile >= 0.55) & (profile <= 2.35)
        groups, _ = label(binary_closing(low, structure=np.ones(3)))
        for (run,) in find_objects(groups):
            valid = profile[run][low[run]]
            if len(valid) < 4 or np.std(valid) > 0.45:
                continue
            height = float(np.median(valid))
            score = len(valid) - np.std(valid) * 3 - (run.stop - run.start - len(valid))
            candidates.append((score, run.start, run.stop, offsets[k], round(height, 1)))
    # Keep only the strongest supported line at each station. No attempt to infer parcels.
    used = np.zeros(len(s), bool)
    runs = []
    for _, a, b, setback, height in sorted(candidates, reverse=True):
        if used[a:b].any():
            continue
        used[a:b] = True
        runs.append(dict(side=side, start=a, end=b, setback=float(setback), height=height))
    return sorted(runs, key=lambda r: r['start'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('rasters')
    args = parser.parse_args()
    roads = json.loads((ROOT / 'public/data/barrigada-detail.json').read_text())['roads']
    path = np.array(next(r['path'] for r in roads if r['label'] == 'Lirio Avenue'))
    with np.load(args.rasters) as data:
        surface = np.where((data['hits'] > 0) & (data['multi'] <= data['hits'] * 0.5),
                           data['dsm'] - data['ground'], 0)
    runs = [run for side in (-1, 1) for run in wall_runs(path, surface, side)]
    dest = ROOT / 'src/detail/photoreal/frontages.json'
    dest.write_text('[\n  ' + ',\n  '.join(json.dumps(r) for r in runs) + '\n]\n')
    print(len(runs), 'candidate walls covering', sum(r['end'] - r['start'] for r in runs), 'm')
