import { describe, expect, it, vi } from 'vitest';
import { Camera, InstancedMesh, Matrix4, Texture, Vector3 } from 'three';
import type { PhotorealData } from '../../src/detail/photoreal/assets';
import { buildFoliage } from '../../src/detail/photoreal/foliage';
import { buildCars } from '../../src/detail/photoreal/cars';

const frame = { originE: 264000, originN: 1491750 };

describe('detailed street', () => {
  it('fits every vehicle part to both axes of the driveway', () => {
    const cars = buildCars(frame, [{ e: frame.originE, n: frame.originN, g: 160, dirE: 0, dirN: 1, grade: 0.09, crossGrade: -0.03 }]);
    try {
      expect(cars.group.children.length).toBeGreaterThan(1);
      for (const mesh of cars.group.children) {
        const matrix = new Matrix4();
        (mesh as InstancedMesh).getMatrixAt(0, matrix);
        const up = new Vector3(0, 1, 0).transformDirection(matrix);
        expect(up.distanceTo(new Vector3(0.03, 1, 0.09).normalize())).toBeLessThan(1e-5);
        expect(matrix.elements[13]).toBeCloseTo(160);
      }
    } finally {
      cars.dispose();
    }
  });

  it.each(['ok', 'truncated', 'left'] as const)('keeps mid-distance foliage until a valid close tile arrives (%s)', async outcome => {
    const nearTile = vi.fn(async () => new ArrayBuffer(outcome === 'truncated' ? 2 : 12));
    const levels = [0, 12, 24].map(byteOffset => ({ byteOffset, count: 1, size: 2, tileCounts: [1] }));
    const data: PhotorealData = {
      nearTile, foliage: new ArrayBuffer(24), wood: new Float32Array(), cover: new Texture(),
      areaCover: new Texture(), areaFoliage: new ArrayBuffer(0), areaBlocks: [],
      meta: {
        foliage: levels, tilesE: 1, tilesN: 1, foliageRecordBytes: 12,
        version: 1, bounds: { minE: 0, maxE: 50, minN: 0, maxN: 50 },
        res: 0.5, tile: 50, trunks: 0, wood: 0,
      },
    };
    const camera = new Camera();
    const redraw = vi.fn();
    const layer = buildFoliage(data, frame, new Texture(), [60, 170], redraw);
    camera.position.set(120, 100, 0);
    layer.update(camera);
    expect(nearTile).not.toHaveBeenCalled();
    camera.position.set(0, 100, 0);
    layer.update(camera);
    layer.update(camera);
    expect(nearTile).toHaveBeenCalledTimes(1);
    const middle = layer.group.getObjectByName('foliage-l1-t0')!;
    expect(middle.visible).toBe(true);
    if (outcome === 'left') layer.dispose();
    await Promise.resolve();
    if (outcome !== 'left') layer.update(camera);
    expect(redraw).toHaveBeenCalledTimes(outcome === 'ok' ? 1 : 0);
    expect(middle.visible).toBe(outcome !== 'ok');
    expect(layer.instances).toBe(outcome === 'ok' ? 4 : 2);
    if (outcome !== 'left') layer.dispose();
  });
});
