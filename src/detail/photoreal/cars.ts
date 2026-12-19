import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Frame } from './foliage';
import type { ParkingSpot } from './houses';

/**
 * Parked cars in driveways and carports: bodies lofted from cross-sections along the length
 * (rounded plan corners, tumblehome greenhouse, wheel arches), the pickups, SUVs and sedans common
 * on island streets; glass with pillars, lamps, tyres and rims; clear-coated paint per instance.
 */
interface CarType {
  readonly length: number;
  readonly width: number;
  readonly sill: number;
  /** Beltline and hood/deck height along the length (x from the rear bumper). */
  readonly belt: readonly [number, number][];
  /** Roof line; where it is not above the belt there is no greenhouse. */
  readonly roof: readonly [number, number][];
  readonly wheels: readonly [number, number];
  readonly wheelR: number;
  /** B-pillar position. */
  readonly bPillar: number;
}

const TYPES: readonly CarType[] = [
  {
    // Sedan
    length: 4.75, width: 1.8, sill: 0.3, wheels: [0.95, 3.72], wheelR: 0.31, bPillar: 2.25,
    belt: [[0, 0.72], [0.12, 0.92], [0.5, 0.98], [3.2, 0.98], [3.6, 0.93], [4.55, 0.8], [4.75, 0.66]],
    roof: [[0, 0], [0.95, 0.98], [1.5, 1.42], [2.85, 1.44], [3.55, 0.98], [4.75, 0]],
  },
  {
    // SUV
    length: 4.75, width: 1.9, sill: 0.42, wheels: [0.95, 3.8], wheelR: 0.36, bPillar: 2.15,
    belt: [[0, 0.8], [0.06, 1.1], [3.5, 1.12], [3.85, 1.08], [4.6, 0.98], [4.75, 0.8]],
    roof: [[0, 0], [0.04, 1.1], [0.2, 1.72], [3.2, 1.75], [3.8, 1.12], [4.75, 0]],
  },
  {
    // Pickup, crew cab with a covered bed
    length: 5.35, width: 1.9, sill: 0.48, wheels: [1.05, 4.25], wheelR: 0.39, bPillar: 2.95,
    belt: [[0, 0.95], [0.05, 1.12], [3.8, 1.16], [4.2, 1.14], [5.2, 1.05], [5.35, 0.85]],
    roof: [[0, 0], [2.05, 1.12], [2.12, 1.84], [3.55, 1.86], [4.15, 1.16], [5.35, 0]],
  },
];

function lerpLine(line: readonly [number, number][], x: number): number {
  for (let i = 1; i < line.length; i += 1) {
    const [x1, y1] = line[i]!;
    const [x0, y0] = line[i - 1]!;
    if (x <= x1) return y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / Math.max(1e-6, x1 - x0)));
  }
  return line[line.length - 1]![1];
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Lofted body: one geometry for paint and one for glass, sharing positions and normals. */
function loftBody(t: CarType): { paint: BufferGeometry; glass: BufferGeometry } {
  const xs: number[] = [];
  for (let x = 0; x <= t.length + 1e-6; x += 0.08) xs.push(Math.min(x, t.length));
  if (xs[xs.length - 1]! < t.length) xs.push(t.length);
  const K = 17;
  const pos: number[] = [];
  const col: number[] = [];
  for (const x of xs) {
    const hw = (t.width / 2) * (0.8 + 0.2 * smooth(0, 0.5, Math.min(x, t.length - x)));
    let sill = t.sill;
    for (const wx of t.wheels) sill = Math.max(sill, t.wheelR + Math.sqrt(Math.max(0, (t.wheelR + 0.07) ** 2 - (x - wx) ** 2)));
    const belt = lerpLine(t.belt, x);
    const gh = Math.max(0, lerpLine(t.roof, x) - belt);
    const k = smooth(0, 0.25, gh);
    const tp = belt + gh;
    const half: [number, number][] = [
      [sill, 0.9 * hw],
      [sill + 0.08, 0.975 * hw],
      [(sill + belt) / 2, hw],
      [belt - 0.04, 0.985 * hw],
      [belt, 0.95 * hw],
      [belt + 0.01 + (tp - 0.07 - belt) * k, hw * (0.86 - 0.08 * k)],
      [tp + 0.02 * (1 - k), hw * (0.6 + 0.08 * k)],
      [tp + 0.03 - 0.005 * k, hw * 0.32],
      [tp + 0.035, 0],
    ];
    const ring = [...half, ...half.slice(0, 8).reverse().map(([y, z]) => [y, -z] as [number, number])];
    for (const [y, z] of ring) pos.push(x, y, z);
    // Unpainted black plastic along the sills and at the bumper ends; paint above.
    const endTrim = Math.min(x, t.length - x) < 0.1;
    ring.forEach((_, k) => {
      const low = k <= 1 || k >= K - 2;
      const c = low || (endTrim && (k <= 2 || k >= K - 3)) ? 0.06 : 1;
      col.push(c, c, c);
    });
  }
  const paintIdx: number[] = [];
  const glassIdx: number[] = [];
  for (let s = 0; s + 1 < xs.length; s += 1) {
    const xm = (xs[s]! + xs[s + 1]!) / 2;
    const slope = Math.abs(lerpLine(t.roof, xs[s + 1]!) - lerpLine(t.roof, xs[s]!)) / (xs[s + 1]! - xs[s]!);
    const cabin = lerpLine(t.roof, xm) > lerpLine(t.belt, xm) + 0.12;
    const screen = cabin && slope > 0.35;
    const side = cabin && !screen && Math.abs(xm - t.bPillar) > 0.07;
    for (let k = 0; k < K - 1; k += 1) {
      const a = s * K + k, b = s * K + k + 1, c = (s + 1) * K + k, d = (s + 1) * K + k + 1;
      const glass = ((k === 4 || k === 11) && side) || (k >= 5 && k <= 10 && screen);
      (glass ? glassIdx : paintIdx).push(a, c, b, b, c, d);
    }
  }
  // End caps (bumper faces).
  for (const [s, flip] of [[0, true], [xs.length - 1, false]] as const) {
    const ci = pos.length / 3;
    let cy = 0;
    for (let k = 0; k < K; k += 1) cy += pos[(s * K + k) * 3 + 1]!;
    pos.push(xs[s]!, cy / K, 0);
    col.push(0.06, 0.06, 0.06);
    for (let k = 0; k < K - 1; k += 1) {
      const a = s * K + k, b = s * K + k + 1;
      if (flip) paintIdx.push(ci, a, b);
      else paintIdx.push(ci, b, a);
    }
    // Close the ring across the underside.
    if (flip) paintIdx.push(ci, s * K + K - 1, s * K);
    else paintIdx.push(ci, s * K, s * K + K - 1);
  }
  const all = new BufferGeometry();
  const posAttr = new Float32BufferAttribute(pos, 3);
  const colAttr = new Float32BufferAttribute(col, 3);
  all.setAttribute('position', posAttr);
  all.setIndex([...paintIdx, ...glassIdx]);
  all.computeVertexNormals();
  const normal = all.getAttribute('normal');
  const paint = new BufferGeometry();
  paint.setAttribute('position', posAttr);
  paint.setAttribute('normal', normal);
  paint.setAttribute('color', colAttr);
  paint.setIndex(paintIdx);
  const glass = new BufferGeometry();
  glass.setAttribute('position', posAttr);
  glass.setAttribute('normal', normal);
  glass.setIndex(glassIdx);
  all.dispose();
  return { paint, glass };
}

/** Head and tail lamps as thin coloured boxes on the bumper faces. */
function lamps(t: CarType): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const add = (x: number, y: number, z: number, w: number, h: number, col: Color) => {
    const b = new BoxGeometry(0.05, h, w);
    b.translate(x, y, z);
    const c: number[] = [];
    for (let i = 0; i < b.getAttribute('position').count; i += 1) c.push(col.r, col.g, col.b);
    b.setAttribute('color', new Float32BufferAttribute(c, 3));
    parts.push(b);
  };
  const head = new Color('#cfd6da');
  const tail = new Color('#7a0d0b');
  const hy = lerpLine(t.belt, t.length - 0.12) - 0.09;
  const ty = lerpLine(t.belt, 0.1) - 0.1;
  for (const side of [-1, 1]) {
    add(t.length - 0.06, hy, side * (t.width / 2 - 0.3), 0.36, 0.11, head);
    add(0.04, ty, side * (t.width / 2 - 0.22), 0.3, 0.14, tail);
  }
  add(t.length - 0.03, hy - 0.08, 0, t.width * 0.36, 0.1, new Color('#1a1c1d'));
  // Number plates, front and rear.
  const plate = new Color('#e8e6df');
  add(t.length + 0.005, t.sill + 0.16, 0, 0.5, 0.12, plate);
  add(-0.005, ty - 0.2, 0, 0.5, 0.12, plate);
  // Door mirrors at the base of the A-pillars.
  const mx = (() => {
    let best = t.length * 0.6;
    for (let x = t.length * 0.4; x < t.length; x += 0.02) {
      if (lerpLine(t.roof, x) - lerpLine(t.belt, x) > 0.12) best = x;
    }
    return best - 0.1;
  })();
  const my = lerpLine(t.belt, mx) + 0.1;
  for (const side of [-1, 1]) add(mx, my, side * (t.width / 2 + 0.06), 0.16, 0.12, new Color('#141516'));
  const g = mergeGeometries(parts)!;
  for (const b of parts) b.dispose();
  return g;
}

const PAINTS = ['#f2f2ef', '#f2f2ef', '#e9e9e6', '#b9bcbf', '#a5a9ad', '#2b2d30', '#16181a', '#7d1d1d', '#1f3555', '#5b6066', '#c7c0b0', '#30473a'];

function hash(i: number, k: number): number {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export interface CarLayer {
  readonly group: Group;
  dispose(): void;
}

export function buildCars(frame: Frame, spots: readonly ParkingSpot[]): CarLayer {
  const group = new Group();
  group.name = 'photoreal-cars';
  const paint = new MeshPhysicalMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.5, metalness: 0.08, clearcoat: 1, clearcoatRoughness: 0.06, side: DoubleSide });
  const lamp = new MeshStandardMaterial({ vertexColors: true, roughness: 0.15, metalness: 0.1, envMapIntensity: 10 });
  const glass = new MeshStandardMaterial({ color: '#0c1114', roughness: 0.05, metalness: 0.2, envMapIntensity: 13 });
  const tyre = new MeshStandardMaterial({ color: '#151515', roughness: 0.9 });
  const rim = new MeshStandardMaterial({ color: '#9a9da0', roughness: 0.35, metalness: 0.9, envMapIntensity: 8 });
  const byType: ParkingSpot[][] = TYPES.map(() => []);
  spots.forEach((s, i) => byType[Math.floor(hash(i, 1) * TYPES.length) % TYPES.length]!.push(s));
  const disposables: { dispose(): void }[] = [paint, glass, tyre, rim, lamp];
  const m = new Matrix4();
  const q = new Quaternion();
  const pos = new Vector3();
  const one = new Vector3(1, 1, 1);
  const across = new Vector3();
  const up = new Vector3();
  const dir = new Vector3();
  TYPES.forEach((t, ti) => {
    const list = byType[ti]!;
    if (!list.length) return;
    const { paint: body, glass: gl } = loftBody(t);
    const lampG = lamps(t);
    const tyres: BufferGeometry[] = [];
    const rims: BufferGeometry[] = [];
    const xs = t.wheels;
    for (const x of xs) {
      for (const side of [-1, 1]) {
        const ty = new CylinderGeometry(t.wheelR, t.wheelR, 0.24, 18);
        ty.rotateX(Math.PI / 2);
        ty.translate(x, t.wheelR, side * (t.width / 2 - 0.13));
        tyres.push(ty);
        const rm = new CylinderGeometry(t.wheelR * 0.62, t.wheelR * 0.62, 0.02, 14);
        rm.rotateX(Math.PI / 2);
        rm.translate(x, t.wheelR, side * (t.width / 2 - 0.005));
        rims.push(rm);
      }
    }
    const tyreG = mergeGeometries(tyres)!;
    const rimG = mergeGeometries(rims)!;
    for (const g of [...tyres, ...rims]) g.dispose();
    // Centre on the footprint.
    body.translate(-t.length / 2, 0, 0); // shared positions: the glass geometry moves with it
    for (const g of [tyreG, rimG, lampG]) g.translate(-t.length / 2, 0, 0);
    const meshes = [
      new InstancedMesh(body, paint, list.length),
      new InstancedMesh(gl, glass, list.length),
      new InstancedMesh(tyreG, tyre, list.length),
      new InstancedMesh(rimG, rim, list.length),
      new InstancedMesh(lampG, lamp, list.length),
    ];
    list.forEach((s, i) => {
      // Local frame: x east, z south. The profile's +x is the nose.
      // Fit the rigid body to the driveway, preserving pitch and crossfall.
      dir.set(s.dirE, s.grade, -s.dirN).normalize();
      across.set(s.dirN, s.crossGrade, s.dirE);
      up.crossVectors(across, dir).normalize();
      across.crossVectors(dir, up);
      q.setFromRotationMatrix(m.makeBasis(dir, up, across));
      pos.set(s.e - frame.originE, s.g, frame.originN - s.n);
      m.compose(pos, q, one);
      for (const mesh of meshes) mesh.setMatrixAt(i, m);
      meshes[0]!.setColorAt(i, new Color(PAINTS[Math.floor(hash(i * 7 + ti, 3) * PAINTS.length) % PAINTS.length]!));
    });
    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
      disposables.push(mesh);
    }
    disposables.push(body, gl, tyreG, rimG, lampG);
  });
  return {
    group,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
