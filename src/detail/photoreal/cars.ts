import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Shape,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Frame } from './foliage';
import type { ParkingSpot } from './houses';

/**
 * Parked cars in driveways and carports: extruded side profiles for the pickups, SUVs and sedans
 * common on island streets, with a glasshouse, tyres and rims; clear-coated paint per instance.
 */
interface CarType {
  readonly length: number;
  readonly width: number;
  /** Side profile (x from the rear bumper, y up), counter-clockwise. */
  readonly body: readonly [number, number][];
  /** Window band profile, drawn just proud of the body. */
  readonly glass: readonly [number, number][];
  readonly wheelBase: number;
  readonly wheelR: number;
}

const TYPES: readonly CarType[] = [
  {
    // Sedan
    length: 4.7, width: 1.78, wheelBase: 2.75, wheelR: 0.31,
    body: [[0.0, 0.32], [4.62, 0.32], [4.72, 0.55], [4.68, 0.74], [3.75, 0.94], [3.05, 1.42], [1.85, 1.44], [1.1, 1.0], [0.08, 0.96], [0.0, 0.72]],
    glass: [[1.2, 0.98], [3.62, 0.96], [2.98, 1.38], [1.92, 1.4]],
  },
  {
    // SUV
    length: 4.8, width: 1.9, wheelBase: 2.85, wheelR: 0.36,
    body: [[0.0, 0.42], [4.72, 0.42], [4.82, 0.68], [4.76, 0.98], [3.9, 1.12], [3.3, 1.74], [0.18, 1.76], [0.02, 1.35], [0.0, 0.9]],
    glass: [[0.12, 1.16], [3.82, 1.13], [3.28, 1.68], [0.22, 1.7]],
  },
  {
    // Pickup, crew cab
    length: 5.35, width: 1.88, wheelBase: 3.2, wheelR: 0.38,
    body: [[0.0, 0.45], [5.25, 0.45], [5.35, 0.7], [5.3, 1.05], [4.2, 1.18], [3.65, 1.84], [2.05, 1.86], [1.95, 1.14], [0.02, 1.12], [0.0, 0.8]],
    glass: [[2.08, 1.2], [4.12, 1.2], [3.63, 1.78], [2.12, 1.8]],
  },
];

const PAINTS = ['#f2f2ef', '#f2f2ef', '#e9e9e6', '#b9bcbf', '#a5a9ad', '#2b2d30', '#16181a', '#7d1d1d', '#1f3555', '#5b6066', '#c7c0b0', '#30473a'];

function extrude(points: readonly [number, number][], depth: number, bevel: number): BufferGeometry {
  const shape = new Shape(points.map(([x, y]) => new Vector2(x, y)));
  const g = new ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, steps: 1, curveSegments: 4 });
  g.translate(0, 0, -depth / 2);
  return g;
}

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
  const paint = new MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.42, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 9 });
  const glass = new MeshStandardMaterial({ color: '#0c1114', roughness: 0.05, metalness: 0.2, envMapIntensity: 13 });
  const tyre = new MeshStandardMaterial({ color: '#151515', roughness: 0.9 });
  const rim = new MeshStandardMaterial({ color: '#9a9da0', roughness: 0.35, metalness: 0.9, envMapIntensity: 8 });
  const byType: ParkingSpot[][] = TYPES.map(() => []);
  spots.forEach((s, i) => byType[Math.floor(hash(i, 1) * TYPES.length) % TYPES.length]!.push(s));
  const disposables: { dispose(): void }[] = [paint, glass, tyre, rim];
  const m = new Matrix4();
  const q = new Quaternion();
  const pos = new Vector3();
  const one = new Vector3(1, 1, 1);
  const xAxis = new Vector3(1, 0, 0);
  const dir = new Vector3();
  TYPES.forEach((t, ti) => {
    const list = byType[ti]!;
    if (!list.length) return;
    const bevel = 0.07;
    const body = extrude(t.body, t.width - bevel * 2, bevel);
    // Glass band slightly wider and taller than the body around it.
    const gl = extrude(t.glass, t.width - bevel * 2 + 0.02, bevel + 0.004);
    const tyres: BufferGeometry[] = [];
    const rims: BufferGeometry[] = [];
    const xs = [(t.length - t.wheelBase) / 2 + (t.length > 5 ? -0.1 : 0.05), (t.length + t.wheelBase) / 2 + (t.length > 5 ? -0.1 : 0.05)];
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
    for (const g of [body, gl, tyreG, rimG]) g.translate(-t.length / 2, 0, 0);
    const meshes = [
      new InstancedMesh(body, paint, list.length),
      new InstancedMesh(gl, glass, list.length),
      new InstancedMesh(tyreG, tyre, list.length),
      new InstancedMesh(rimG, rim, list.length),
    ];
    list.forEach((s, i) => {
      // Local frame: x east, z south. The profile's +x is the nose.
      dir.set(s.dirE, 0, -s.dirN).normalize();
      q.setFromUnitVectors(xAxis, dir);
      pos.set(s.e - frame.originE, s.g + 0.02, frame.originN - s.n);
      m.compose(pos, q, one);
      for (const mesh of meshes) mesh.setMatrixAt(i, m);
      meshes[0]!.setColorAt(i, new Color(PAINTS[Math.floor(hash(i * 7 + ti, 3) * PAINTS.length) % PAINTS.length]!).convertSRGBToLinear());
    });
    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
    disposables.push(body, gl, tyreG, rimG);
  });
  return {
    group,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
