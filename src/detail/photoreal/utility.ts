import {
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  TubeGeometry,
  Vector3,
  BoxGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PbrSet } from './assets';
import type { Frame } from './foliage';

/** Power poles and spans traced from the lidar (scripts/photoreal/prepare.py, wires.json). */
export interface WireData {
  readonly poles: readonly [number, number, number][];
  readonly spans: readonly [number, number][];
}

const E0 = 264000;
const N0 = 1491750;

function hash(i: number, k: number): number {
  const s = Math.sin(i * 91.7 + k * 47.3) * 43758.5453;
  return s - Math.floor(s);
}

export function buildUtility(data: WireData, frame: Frame, groundAt: (e: number, n: number) => number, concrete: PbrSet): { group: Group; dispose(): void } {
  const group = new Group();
  group.name = 'photoreal-utility';
  const pos = data.poles.map(([e, n, h]) => {
    const E = E0 + e;
    const N = N0 + n;
    const g = groundAt(E, N);
    const height = Math.min(13, Math.max(8, h));
    return { base: new Vector3(E - frame.originE, g, frame.originN - N), height };
  });
  // Crossarm axis: perpendicular to the mean direction of the pole's spans.
  const dirs = pos.map(() => new Vector3());
  for (const [i, j] of data.spans) {
    const d = pos[j]!.base.clone().sub(pos[i]!.base).setY(0).normalize();
    // Align sign so opposite spans reinforce.
    const di = dirs[i]!;
    di.add(di.dot(d) < 0 ? d.clone().negate() : d);
    const dj = dirs[j]!;
    dj.add(dj.dot(d) < 0 ? d.clone().negate() : d);
  }
  const arms = dirs.map((d) => {
    const v = d.lengthSq() > 0 ? d.normalize() : new Vector3(1, 0, 0);
    return new Vector3(-v.z, 0, v.x);
  });

  // Poles: tapered spun-concrete columns.
  const poleGeom = new CylinderGeometry(0.12, 0.18, 1, 10, 1);
  poleGeom.translate(0, 0.5, 0);
  const uv = poleGeom.getAttribute('uv');
  for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * 1.2, uv.getY(i) * 7);
  const poleMat = new MeshStandardMaterial({ map: concrete.color, normalMap: concrete.normal, color: new Color('#b8b3a8'), roughness: 0.9 });
  const poles = new InstancedMesh(poleGeom, poleMat, pos.length);
  const m = new Matrix4();
  pos.forEach((p, i) => {
    m.makeScale(1, p.height + 1.2, 1);
    m.setPosition(p.base.x, p.base.y - 1.2, p.base.z);
    poles.setMatrixAt(i, m);
  });
  poles.castShadow = true;
  poles.receiveShadow = true;
  group.add(poles);

  // Crossarms, insulators and the odd transformer, merged into one mesh.
  const parts: BufferGeometry[] = [];
  const q = new Quaternion();
  const attach: Vector3[][] = [];
  pos.forEach((p, i) => {
    const top = p.base.clone().setY(p.base.y + p.height);
    const arm = arms[i]!;
    const yaw = Math.atan2(-arm.z, arm.x);
    q.setFromAxisAngle(new Vector3(0, 1, 0), yaw);
    const armY = top.y - 0.35;
    const armG = new BoxGeometry(2.4, 0.1, 0.1).applyMatrix4(new Matrix4().compose(new Vector3(top.x, armY, top.z), q, new Vector3(1, 1, 1)));
    parts.push(armG);
    const pts: Vector3[] = [];
    for (const off of [-1.05, 1.05]) {
      const c = new Vector3(top.x + arm.x * off, armY + 0.05, top.z + arm.z * off);
      parts.push(new CylinderGeometry(0.05, 0.07, 0.22, 8).translate(c.x, c.y + 0.11, c.z));
      pts.push(c.clone().setY(c.y + 0.2));
    }
    // Top pin insulator and a lower communications cable.
    parts.push(new CylinderGeometry(0.05, 0.07, 0.25, 8).translate(top.x, top.y + 0.1, top.z));
    pts.push(top.clone().setY(top.y + 0.22));
    pts.push(p.base.clone().setY(p.base.y + p.height - 2.6).addScaledVector(arm, 0.2));
    attach.push(pts);
    if (hash(i, 1) < 0.16) {
      const t = p.base.clone().setY(p.base.y + p.height - 1.8).addScaledVector(arm.clone().set(arm.z, 0, -arm.x), 0.45);
      parts.push(new CylinderGeometry(0.32, 0.32, 1.0, 14).translate(t.x, t.y, t.z));
    }
  });
  const hardware = new Mesh(mergeGeometries(parts.map((g) => g.toNonIndexed()), false)!, new MeshStandardMaterial({ color: '#8d9091', roughness: 0.6, metalness: 0.3 }));
  for (const g of parts) g.dispose();
  hardware.castShadow = true;
  group.add(hardware);

  // Conductors with catenary sag.
  const wires: BufferGeometry[] = [];
  for (const [i, j] of data.spans) {
    const A = attach[i]!;
    const B = attach[j]!;
    // Pair attachment points so wires don't cross: match the arm sides by projection.
    const dir = pos[j]!.base.clone().sub(pos[i]!.base);
    const span = Math.hypot(dir.x, dir.z);
    const sideA = arms[i]!;
    const sideB = arms[j]!;
    const flip = sideA.dot(sideB) < 0;
    const pairs: [Vector3, Vector3, number][] = [
      [A[0]!, flip ? B[1]! : B[0]!, 0.014],
      [A[1]!, flip ? B[0]! : B[1]!, 0.014],
      [A[2]!, B[2]!, 0.012],
      [A[3]!, B[3]!, 0.022],
    ];
    for (const [a, b, r] of pairs) {
      const sag = span * (r > 0.02 ? 0.028 : 0.018);
      const pts: Vector3[] = [];
      for (let k = 0; k <= 12; k += 1) {
        const t = k / 12;
        const p = a.clone().lerp(b, t);
        p.y -= 4 * sag * t * (1 - t);
        pts.push(p);
      }
      wires.push(new TubeGeometry(new CatmullRomCurve3(pts), 24, r, 4, false).toNonIndexed());
    }
  }
  const wireMesh = wires.length ? new Mesh(mergeGeometries(wires, false)!, new MeshStandardMaterial({ color: '#1b1c1c', roughness: 0.55, metalness: 0.4 })) : null;
  for (const g of wires) g.dispose();
  if (wireMesh) {
    wireMesh.castShadow = true;
    group.add(wireMesh);
  }
  return {
    group,
    dispose() {
      poleGeom.dispose();
      poleMat.dispose();
      hardware.geometry.dispose();
      (hardware.material as MeshStandardMaterial).dispose();
      wireMesh?.geometry.dispose();
      (wireMesh?.material as MeshStandardMaterial | undefined)?.dispose();
    },
  };
}
