import { Color } from 'three';
import { LIRIO_ROAD_LABEL, type DetailRoad, type EN } from '../types';
import { distanceToPath, makeSolid, nearSolid } from '../walkModel';
import type { Frame } from './foliage';
import runs from './frontages.json';
import { Builder } from './houses';

type XYZ = [number, number, number];
type Anchor = (offset: number) => EN;
const UP: XYZ = [0, 1, 0];
const concrete = new Color('#e4dfd6');
const gutter = new Color('#827e74');
const joint = new Color('#6c685e');
const iron = new Color('#464d4b');

// A shared miter at each turn keeps both edges continuous even at the short northern bends.
function stations(path: readonly EN[]) {
  const lengths = [0];
  const normals = path.slice(1).map(([e, n], i): EN => {
    const [x, y] = path[i]!;
    const len = Math.hypot(e - x, n - y);
    lengths.push(lengths[i]! + len);
    return [(y - n) / len, (e - x) / len];
  });
  const offsets = path.map((_, i): EN => {
    const a = normals[i - 1] ?? normals[0]!;
    const b = normals[i] ?? a;
    const scale = 1 + a[0] * b[0] + a[1] * b[1];
    return [(a[0] + b[0]) / scale, (a[1] + b[1]) / scale];
  });
  const at = (s: number): Anchor => {
    let i = 0;
    while (i < path.length - 2 && lengths[i + 1]! < s) i++;
    const f = (s - lengths[i]!) / (lengths[i + 1]! - lengths[i]!);
    const axis = (k: 0 | 1, d: number) => (1 - f) * (path[i]![k] + d * offsets[i]![k])
      + f * (path[i + 1]![k] + d * offsets[i + 1]![k]);
    return d => [axis(0, d), axis(1, d)];
  };
  return { at, length: lengths.at(-1)! };
}

// Reject distant plots by bounds before computing the distance to each individual edge.
function proximity(rings: readonly (readonly EN[])[]) {
  const solids = rings.map(makeSolid);
  return ([e, n]: EN, margin: number) => solids.some(s => nearSolid(s, e, n, margin));
}

/** The pavement profile is illustrative. Low survey returns guide walls, never lot boundaries. */
export function buildStreetside(frame: Frame, roads: readonly DetailRoad[], pads: readonly EN[][],
  buildings: readonly { ring: readonly EN[] }[], groundAt: (e: number, n: number) => number,
  walker: { e: number; n: number }) {
  const paving = new Builder(), walls = new Builder();
  const barriers: EN[][] = [];
  // Height mask for low foliage. Look up once per leaf cluster, including late near tiles.
  const clearance = new Map<number, number>();
  const key = (e: number, n: number) => Math.round(e) * 4096 + Math.round(n);
  const clear = ([e, n]: EN, lift = 3.2) => {
    const x = Math.round(e), y = Math.round(n);
    const id = key(x, y);
    clearance.set(id, Math.max(clearance.get(id) ?? 0, groundAt(x, y) + lift));
  };
  const overPath = (e: number, n: number, z: number) => z < (clearance.get(key(e, n)) ?? 0);
  const road = roads.find(r => r.label === LIRIO_ROAD_LABEL);
  if (!road) return { paving, walls, barriers, overPath };
  const route = stations(road.path);
  const edge = road.width / 2;
  const nearPad = proximity(pads);
  const nearBuilding = proximity(buildings.map(b => b.ring));
  // Low objects and overhead lines are sometimes classified as foliage by the scan.
  for (let s = 0; s <= route.length; s += 0.5) {
    const anchor = route.at(s);
    for (let d = -edge - 0.5; d <= edge + 0.5; d += 0.5) clear(anchor(d), 8);
    for (const side of [-1, 1]) {
      for (let d = edge + 0.5; d < 14; d += 0.75) {
        const p = anchor(side * d);
        if (nearPad(p, 0.9)) clear(p, 4);
      }
    }
  }
  const other = roads.filter(r => r !== road).map(r => ({
    road: r,
    endsOnLirio: [r.path[0]!, r.path.at(-1)!].filter(p => distanceToPath(...p, road.path) < 0.01),
  }));
  const junctionClearance = ([e, n]: EN) => {
    let gap = Infinity;
    for (const { road: r, endsOnLirio } of other) {
      const distance = distanceToPath(e, n, r.path);
      // At a T, the opposite sidewalk is nearest to the endpoint on Lirio,
      // while the turning side is nearest to the approaching road segment.
      if (endsOnLirio.some(([x, y]) => Math.hypot(e - x, n - y) <= distance + 1e-6)) continue;
      gap = Math.min(gap, distance - r.width / 2);
    }
    return gap;
  };
  const xyz = ([e, n]: EN, lift: number): XYZ => [e - frame.originE, groundAt(e, n) + lift, frame.originN - n];
  for (const side of [-1, 1]) {
    const section = (s: number) => {
      const anchor = route.at(s);
      const at = (x: number) => anchor(side * (edge + x));
      const cut = nearPad(at(0.85), 0.28);
      const outer = at(1.68);
      const gap = junctionClearance(at(0.8));
      const skip = gap < 1.65 || nearBuilding(outer, 0.35);
      const height = cut || gap < 2.8 ? 0.12 : 0.23;
      const pos = (x: number, lift: number) => xyz(at(x), lift);
      return { at, pos, height, skip };
    };
    let a = section(0);
    for (let i = 1; i <= route.length * 2; i++) {
      const s = i / 2, b = section(s);
      if (a.skip !== b.skip) {
        const cap = a.skip ? b : a;
        const [e, n] = a.at(0), [x, y] = b.at(0);
        const sign = a.skip ? -1 : 1;
        paving.poly([cap.pos(0.19, -0.08), cap.pos(1.68, -0.08), cap.pos(1.68, cap.height),
          cap.pos(0.21, cap.height)], [sign * (x - e), 0, sign * (n - y)], gutter);
      }
      if (!a.skip && !b.skip) {
        for (let d = -0.75; d <= 2.5; d += 0.5) clear(b.at(d));
        // In the scene, increasing northing points along negative Z.
        const [e, n] = b.at(1.68), [x, y] = a.at(1.68);
        const outward: XYZ = [side * (y - n), 0, side * (x - e)];
        const inward: XYZ = [-outward[0], 0, -outward[2]];
        // Dark rain channel, raised curb with a chamfer, concrete panels and a shaded outer edge.
        const strip = (l: number, r: number, h0: number, h1: number, color: Color) =>
          paving.poly([a.pos(l, h0), a.pos(r, h0), b.pos(r, h1), b.pos(l, h1)], UP, color);
        strip(-0.035, 0.19, 0.108, 0.108, gutter);
        paving.poly([a.pos(0.19, 0.01), a.pos(0.21, a.height), b.pos(0.21, b.height), b.pos(0.19, 0.01)], inward, concrete);
        strip(0.21, 0.38, a.height, b.height, concrete);
        strip(0.38, 0.398, a.height, b.height, joint);
        const panel = concrete.clone().multiplyScalar(0.85 + Math.sin(Math.floor((i - 1) / 4) * 59) * 0.055);
        strip(0.398, 1.68, a.height, b.height, panel);
        if (i % 4 === 0 && a.height === b.height) {
          const seam = section(s - 0.019);
          paving.poly([seam.pos(0.398, b.height + 0.004), seam.pos(1.68, b.height + 0.004),
            b.pos(1.68, b.height + 0.004), b.pos(0.398, b.height + 0.004)], UP, joint);
        }
        paving.poly([a.pos(1.68, -0.1), b.pos(1.68, -0.1), b.pos(1.68, b.height), a.pos(1.68, a.height)], outward, gutter);
      }
      a = b;
    }
  }

  for (const { side, start, end, height, setback } of runs) {
    const at = (s: number) => route.at(s)(side * setback);
    const paint = new Color(height >= 1.8 ? '#d8d4c8' : '#bcb9ae');
    const rail = height <= 1.4;
    const blocked = (p: EN) => junctionClearance(p) < 1.35 || nearPad(p, 0.8)
      || nearBuilding(p, 1) || Math.hypot(p[0] - walker.e, p[1] - walker.n) < 1.5;
    let open = false;
    for (let s = start; s < end; s++) {
      const a = at(s), b = at(s + 1);
      if (blocked(a) || blocked(b)) { open = false; continue; }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u: XYZ = [(b[0] - a[0]) / len, 0, (a[1] - b[1]) / len];
      const v: XYZ = [-u[2], 0, u[0]];
      const shift = (p: EN, d: number): EN => [p[0] + v[0] * d, p[1] - v[2] * d];
      for (const p of [a, at(s + 0.5), b]) {
        for (const d of [-1.5, -1, -0.5, 0, 0.5, 1, 1.5]) clear(shift(p, d));
      }
      barriers.push([shift(a, -0.14), shift(b, -0.14), shift(b, 0.14), shift(a, 0.14)]);
      const g = Math.round(Math.min(groundAt(...a), groundAt(...b)) * 5) / 5;
      const top = g + (rail ? height * 0.52 : height);
      walls.topY = top;
      const center = xyz([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 0);
      walls.box(center, u, v, len / 2 + 0.003, 0.095, g - 0.18, top, paint);
      walls.box(center, u, v, len / 2 + 0.003, 0.122, top, top + 0.065, concrete);
      if (rail) {
        for (const h of [height * 0.74, height]) {
          walls.box(center, u, v, len / 2 + 0.01, 0.025, g + h, g + h + 0.045, iron, false);
        }
      }
      if (s === end - 1 || blocked(at(s + 2))) {
        walls.box(xyz(b, 0), u, v, 0.13, 0.14, g - 0.2, g + height + 0.12, paint);
      }
      if (!open || (s - start) % 3 === 0) {
        walls.box(xyz(a, 0), u, v, 0.13, 0.14, g - 0.2, g + height + 0.12, paint);
      }
      open = true;
    }
  }
  return { paving, walls, barriers, overPath };
}
