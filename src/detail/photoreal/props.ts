import {
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SRGBColorSpace,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LIRIO_ROAD_LABEL, type DetailRoad, type EN } from '../types';
import type { Frame } from './foliage';

/**
 * Street furniture: stop signs where a street ends at another, and wheeled trash carts set out at
 * the end of some driveways.
 */
export interface PropLayer {
  readonly group: Group;
  dispose(): void;
}

function hash(i: number, k: number): number {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function distToPath(p: EN, path: readonly EN[]): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i += 1) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p[0] - ax - dx * t, p[1] - ay - dy * t));
  }
  return best;
}

function stopTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const oct = (r: number) => {
    g.beginPath();
    for (let i = 0; i < 8; i += 1) {
      const a = Math.PI / 8 + (i * Math.PI) / 4;
      const x = 128 + Math.cos(a) * r, y = 128 + Math.sin(a) * r;
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.closePath();
  };
  g.fillStyle = '#f4f1ec';
  oct(128);
  g.fill();
  g.fillStyle = '#b3141b';
  oct(117);
  g.fill();
  g.fillStyle = '#f4f1ec';
  g.font = 'bold 74px Helvetica, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('STOP', 128, 132);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function buildProps(frame: Frame, roads: readonly DetailRoad[], pads: readonly (readonly EN[])[], groundAt: (e: number, n: number) => number): PropLayer {
  const group = new Group();
  group.name = 'photoreal-props';
  const disposables: { dispose(): void }[] = [];
  const L = (e: number, n: number, h: number): [number, number, number] => [e - frame.originE, h, frame.originN - n];

  // ---- Stop signs at T-junctions.
  const tex = stopTexture();
  const faceMat = new MeshStandardMaterial({ map: tex, roughness: 0.45, metalness: 0.05 });
  const backMat = new MeshStandardMaterial({ color: '#8e9194', roughness: 0.5, metalness: 0.6 });
  const poleMat = new MeshStandardMaterial({ color: '#9fa3a6', roughness: 0.4, metalness: 0.8 });
  const plate = new CircleGeometry(0.38, 8);
  plate.rotateZ(Math.PI / 8);
  // Map UVs from the octagon's own extent to the texture square.
  const uv = plate.getAttribute('uv');
  const pp = plate.getAttribute('position');
  for (let i = 0; i < uv.count; i += 1) uv.setXY(i, 0.5 + pp.getX(i) / 0.76, 0.5 + pp.getY(i) / 0.76);
  const pole = new CylinderGeometry(0.028, 0.028, 2.6, 8);
  pole.translate(0, 1.3, 0);
  disposables.push(tex, faceMat, backMat, poleMat, plate, pole);
  let signs = 0;
  roads.forEach((r, ri) => {
    const path = r.path;
    if (path.length < 2) return;
    for (const end of [0, path.length - 1]) {
      const p = path[end]!;
      const q = path[end === 0 ? 1 : path.length - 2]!;
      const other = roads.find((o, oi) => oi !== ri && distToPath(p, o.path) < o.width / 2 + 3);
      if (!other) continue;
      // Travel direction toward the junction, and its right-hand side.
      let de = p[0] - q[0], dn = p[1] - q[1];
      const len = Math.hypot(de, dn) || 1;
      de /= len;
      dn /= len;
      const back = other.width / 2 + 2.2;
      const side = r.width / 2 + (r.label === LIRIO_ROAD_LABEL ? 1.95 : 0.9);
      const e = p[0] - de * back + dn * side;
      const n = p[1] - dn * back - de * side;
      const g = groundAt(e, n);
      const holder = new Object3D();
      holder.position.set(...L(e, n, g - 0.1));
      holder.rotation.y = Math.atan2(-de, dn);
      const poleMesh = new Mesh(pole, poleMat);
      const face = new Mesh(plate, faceMat);
      face.position.set(0, 2.35, 0.035);
      const backM = new Mesh(plate, backMat);
      backM.position.set(0, 2.35, 0.03);
      backM.rotation.y = Math.PI;
      for (const m of [poleMesh, face, backM]) {
        m.castShadow = true;
        m.receiveShadow = true;
        holder.add(m);
      }
      group.add(holder);
      signs += 1;
    }
  });

  // ---- Trash carts at the street end of some driveway and carport pads.
  const body = new CylinderGeometry(0.47, 0.4, 0.98, 4, 1);
  body.rotateY(Math.PI / 4);
  body.scale(1, 1, 1.12);
  body.translate(0, 0.53, 0);
  const lid = new BoxGeometry(0.7, 0.05, 0.8);
  lid.translate(0, 1.045, 0.02);
  const handle = new BoxGeometry(0.6, 0.06, 0.06);
  handle.translate(0, 0.98, -0.42);
  const shell = mergeGeometries([body.toNonIndexed(), lid, handle].map((g) => (g.index ? g.toNonIndexed() : g)))!;
  const wheels = new CylinderGeometry(0.11, 0.11, 0.62, 12);
  wheels.rotateZ(Math.PI / 2);
  wheels.translate(0, 0.11, -0.36);
  for (const g of [body, lid, handle]) g.dispose();
  const cartMat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.55, metalness: 0, side: DoubleSide });
  const wheelMat = new MeshStandardMaterial({ color: '#1b1b1b', roughness: 0.85 });
  disposables.push(shell, wheels, cartMat, wheelMat);
  const spots: { e: number; n: number; a: number }[] = [];
  const lirio = roads.find(r => r.label === LIRIO_ROAD_LABEL);
  pads.forEach((pad, i) => {
    if (pad.length < 4 || hash(i, 71) > 0.45) return;
    const [, b, c, d] = pad as [EN, EN, EN, EN];
    const oe = c[0] - b[0], on = c[1] - b[1];
    const ol = Math.hypot(oe, on) || 1;
    const ae = c[0] - d[0], an = c[1] - d[1];
    const al = Math.hypot(ae, an) || 1;
    const e = c[0] + (ae / al) * 0.75 - (oe / ol) * 0.7;
    const n = c[1] + (an / al) * 0.75 - (on / ol) * 0.7;
    // Leave both sidewalks and the curb ramps free, including space for a second cart.
    if (lirio && distToPath([e, n], lirio.path) < lirio.width / 2 + 3.1) return;
    // Face the street: the cart's handle side (-z) toward the house.
    spots.push({ e, n, a: Math.atan2(oe / ol, -on / ol) + (hash(i, 72) - 0.5) * 0.5 });
    if (hash(i, 73) < 0.4) spots.push({ e: e + (ae / al) * 0.8, n: n + (an / al) * 0.8, a: Math.atan2(oe / ol, -on / ol) + (hash(i, 74) - 0.5) * 0.6 });
  });
  if (spots.length) {
    const shellMesh = new InstancedMesh(shell, cartMat, spots.length);
    const wheelMesh = new InstancedMesh(wheels, wheelMat, spots.length);
    const o = new Object3D();
    const cols = ['#2d4a35', '#2d4a35', '#24324a', '#3a3d40'];
    spots.forEach((s, i) => {
      o.position.set(...L(s.e, s.n, groundAt(s.e, s.n)));
      o.rotation.set(0, s.a, 0);
      o.updateMatrix();
      shellMesh.setMatrixAt(i, o.matrix);
      wheelMesh.setMatrixAt(i, o.matrix);
      shellMesh.setColorAt(i, new Color(cols[Math.floor(hash(i, 75) * cols.length) % cols.length]!));
    });
    for (const m of [shellMesh, wheelMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      group.add(m);
    }
  }
  group.userData = { signs, carts: spots.length };
  return {
    group,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
