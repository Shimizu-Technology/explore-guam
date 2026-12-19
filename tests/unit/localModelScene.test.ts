import { buildHouses } from '../../src/detail/photoreal/houses';
import { fixtureRefs, localCentre, outlineRef } from '../localFixture';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { DirectionalLight, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import {
  LOCAL_MODEL_FORMAT,
  LOCAL_MODEL_SCHEMA_VERSION,
  parseAndBuildLocalModel,
} from '../../src/detail/localModel';
import {
  createLocalModelSceneController,
  LOCAL_MODEL_MESH_NAME,
} from '../../src/detail/localModelScene';
import { buildStreetScene } from '../../src/detail/streetScene';
import type { DetailBuilding, DetailDataset } from '../../src/detail/types';
import { loadShippedDetail, manifestPath } from './detailFixture';

const shipped = loadShippedDetail();
const shippedDigest = crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex');
const dataset: DetailDataset = { ...shipped, manifestSha256: shippedDigest, outlineRefs: fixtureRefs(shippedDigest, shipped.manifest.buildings) };

function buildSyntheticModelFor(building: DetailBuilding) {
  const [ce, cn] = localCentre(building.ring);
  const base = 0.2;
  const top = Math.min(building.top - building.base - 0.5, base + 2.0);
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      format: LOCAL_MODEL_FORMAT,
      schemaVersion: LOCAL_MODEL_SCHEMA_VERSION,
      manifestSha256: shippedDigest,
      outlineRef: outlineRef(shippedDigest, building.ring),
      parts: [
        {
          kind: 'box',
          center: [ce, cn],
          size: [1.0, 1.0],
          base,
          top,
          material: 'stucco-warm',
        },
      ],
    }),
  );
  const parsed = parseAndBuildLocalModel(bytes, { dataset });
  if (!parsed.ok) throw new Error(`Expected valid model: ${parsed.code}`);
  return parsed.model;
}

describe('Local exterior model scene integration', () => {
  it.each(['full', 'lite', 'software'] as const)('swaps a single building slice atomically, updates shadows, and restores bit-for-bit on replace and remove (%s)', (quality) => {
    const measuredIndices = dataset.manifest.buildings
      .map((b, i) => (b.roof?.status === 'measured' ? i : -1))
      .filter((i) => i >= 0);
    expect(measuredIndices.length).toBeGreaterThanOrEqual(2);
    const idxA = measuredIndices[0]!;
    const idxB = measuredIndices[1]!;

    const street = buildStreetScene(dataset, { quality });
    try {
      const buildingsMesh = street.scene.getObjectByName('buildings') as Mesh;
      const sun = street.scene.getObjectByName('sun') as DirectionalLight;
      const origPositions = new Float32Array(buildingsMesh.geometry.getAttribute('position').array as Float32Array);
      const groupA = buildingsMesh.geometry.groups[idxA]!;
      const groupB = buildingsMesh.geometry.groups[idxB]!;

      const ctrl = createLocalModelSceneController(street.scene);
      expect(ctrl.isActive()).toBe(false);

      // Apply to building A
      sun.shadow.needsUpdate = false;
      ctrl.apply(buildSyntheticModelFor(dataset.manifest.buildings[idxA]!));
      expect(ctrl.isActive()).toBe(true);
      expect(ctrl.getActiveBuildingIndex()).toBe(idxA);
      expect(sun.shadow.needsUpdate).toBe(true);

      const localMeshA = street.scene.getObjectByName(LOCAL_MODEL_MESH_NAME) as Mesh;
      expect(localMeshA).toBeInstanceOf(Mesh);
      expect(localMeshA.castShadow).toBe(true);
      expect(localMeshA.receiveShadow).toBe(true);

      // Slice A is zeroed, slice B is untouched
      const afterA = buildingsMesh.geometry.getAttribute('position').array as Float32Array;
      const sliceA = afterA.slice(groupA.start * 3, (groupA.start + groupA.count) * 3);
      expect(sliceA.every((v) => v === 0)).toBe(true);
      const sliceB = afterA.slice(groupB.start * 3, (groupB.start + groupB.count) * 3);
      expect(sliceB).toEqual(origPositions.slice(groupB.start * 3, (groupB.start + groupB.count) * 3));

      // Replace with building B: slice A must be restored bit-for-bit, slice B zeroed
      sun.shadow.needsUpdate = false;
      ctrl.apply(buildSyntheticModelFor(dataset.manifest.buildings[idxB]!));
      expect(ctrl.getActiveBuildingIndex()).toBe(idxB);
      expect(sun.shadow.needsUpdate).toBe(true);

      const afterB = buildingsMesh.geometry.getAttribute('position').array as Float32Array;
      expect(afterB.slice(groupA.start * 3, (groupA.start + groupA.count) * 3)).toEqual(
        origPositions.slice(groupA.start * 3, (groupA.start + groupA.count) * 3),
      );
      expect(afterB.slice(groupB.start * 3, (groupB.start + groupB.count) * 3).every((v) => v === 0)).toBe(true);

      // Remove restores entire buildings buffer bit-for-bit and removes mesh
      sun.shadow.needsUpdate = false;
      expect(ctrl.remove()).toBe(true);
      expect(ctrl.isActive()).toBe(false);
      expect(street.scene.getObjectByName(LOCAL_MODEL_MESH_NAME)).toBeUndefined();
      expect(sun.shadow.needsUpdate).toBe(true);
      expect(buildingsMesh.geometry.getAttribute('position').array).toEqual(origPositions);

      // Second remove is a safe no-op
      expect(ctrl.remove()).toBe(false);
    } finally {
      street.dispose();
    }
  }, 30_000);
});

it('masks only the selected detailed house regardless of which layer loads first', () => {
  const { buildings, roads, origin } = dataset.manifest;
  const target = buildings.findIndex(b => b.roof?.status === 'measured');
  const street = buildStreetScene(dataset, { quality: 'lite' });
  const shell = new MeshStandardMaterial();
  const houses = buildHouses({ originE: origin.e, originN: origin.n }, buildings, [], shell, {
    groundAt: () => 160, roads,
  });
  const batches = houses.meshes.filter(mesh => mesh.name.startsWith('pr-house-'));
  const snapshots = batches.map(mesh => mesh.geometry.getAttribute('position').array.slice());
  const ctrl = createLocalModelSceneController(street.scene);
  try {
    expect(batches.length).toBeGreaterThanOrEqual(3);
    for (const late of [true, false]) {
      if (!late) ctrl.registerHouseBatches(batches);
      ctrl.apply(buildSyntheticModelFor(buildings[target]!));
      if (late) ctrl.registerHouseBatches(batches);
      batches.forEach((mesh, i) => {
        expect(mesh.geometry.groups).toHaveLength(buildings.length);
        const { start, count } = mesh.geometry.groups[target]!;
        const expected = snapshots[i]!.slice();
        if (mesh.name === 'pr-house-shell') expect(count).toBeGreaterThan(0);
        expected.fill(0, start * 3, (start + count) * 3);
        expect(Buffer.from(mesh.geometry.getAttribute('position').array.buffer).equals(Buffer.from(expected.buffer))).toBe(true);
      });
      expect(ctrl.remove()).toBe(true);
      batches.forEach((mesh, i) => {
        expect(Buffer.from(mesh.geometry.getAttribute('position').array.buffer).equals(Buffer.from(snapshots[i]!.buffer))).toBe(true);
      });
    }
  } finally {
    ctrl.dispose();
    houses.dispose();
    shell.dispose();
    street.dispose();
  }
}, 30_000);
