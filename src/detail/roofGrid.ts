import type { EN } from './types';

export function decodeLabels(labels: readonly number[], cols: number, rows: number): Uint8Array {
  const out = new Uint8Array(cols * rows);
  let offset = 0;
  for (let i = 0; i < labels.length; i += 2) {
    const label = labels[i]!;
    const run = labels[i + 1]!;
    out.fill(label, offset, offset + run);
    offset += run;
  }
  return out;
}

export function smoothLabels(out: Uint8Array, cols: number, rows: number): Uint8Array {
  // Suppress a single cell when at least six neighbours share a different label.
  if (cols >= 3 && rows >= 3) {
    const cleaned = new Uint8Array(out);
    const counts = new Uint8Array(16);
    for (let r = 1; r < rows - 1; r += 1) {
      for (let c = 1; c < cols - 1; c += 1) {
        const cur = out[r * cols + c]!;
        counts.fill(0);
        let bestLabel = cur;
        let bestCount = 0;
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            if (dr === 0 && dc === 0) continue;
            const nb = out[(r + dr) * cols + (c + dc)]!;
            const cnt = (counts[nb] = counts[nb]! + 1);
            if (cnt > bestCount) {
              bestCount = cnt;
              bestLabel = nb;
            }
          }
        }
        if (bestLabel !== cur && bestCount >= 6) {
          cleaned[r * cols + c] = bestLabel;
        }
      }
    }
    return cleaned;
  }
  return out;
}

/** Clips a 2D polygon against an axis-aligned rectangle [x0, x1] x [y0, y1]. */
export function clipToRect(poly: readonly EN[], x0: number, x1: number, y0: number, y1: number): EN[] {
  let pts: EN[] = [...poly];
  const clipEdge = (inside: (p: EN) => boolean, intersect: (a: EN, b: EN) => EN): void => {
    if (pts.length === 0) return;
    const next: EN[] = [];
    let prev = pts[pts.length - 1]!;
    let prevIn = inside(prev);
    for (const curr of pts) {
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) next.push(intersect(prev, curr));
        next.push(curr);
      } else if (prevIn) {
        next.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    pts = next;
  };
  clipEdge((p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]);
  clipEdge((p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]);
  clipEdge((p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]);
  clipEdge((p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]);
  return pts;
}
