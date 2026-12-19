import {
  BufferAttribute,
  DirectionalLight,
  Mesh,
  MeshLambertMaterial,
  type Scene,
} from 'three';
import type { PreparedLocalModel } from './localModel';

export const LOCAL_MODEL_MESH_NAME = 'local-exterior-model';

interface SavedSlice {
  readonly mesh: Mesh;
  readonly startFloat: number;
  readonly values: Float32Array;
}

interface ActiveLocalSwap {
  readonly buildingIndex: number;
  readonly mesh: Mesh;
  readonly material: MeshLambertMaterial;
  readonly savedSlices: SavedSlice[];
}

export interface LocalModelSceneController {
  registerHouseBatches(meshes: readonly Mesh[]): void;
  apply(model: PreparedLocalModel): void;
  remove(): boolean;
  isActive(): boolean;
  getActiveBuildingIndex(): number | null;
  dispose(): void;
}

function getBatchedMesh(scene: Scene, name: string): Mesh | null {
  const obj = scene.getObjectByName(name);
  return obj instanceof Mesh ? obj : null;
}

function hideGroupSlice(mesh: Mesh | null, buildingIndex: number): SavedSlice | null {
  if (!mesh) return null;
  const group = mesh.geometry.groups[buildingIndex];
  if (!group || group.count <= 0) return null;
  const posAttr = mesh.geometry.getAttribute('position');
  if (!(posAttr instanceof BufferAttribute)) return null;
  const arr = posAttr.array;
  if (!(arr instanceof Float32Array)) return null;
  const startFloat = group.start * 3;
  const endFloat = (group.start + group.count) * 3;
  if (startFloat < 0 || endFloat > arr.length) return null;
  const values = arr.slice(startFloat, endFloat);
  arr.fill(0, startFloat, endFloat);
  posAttr.needsUpdate = true;
  return { mesh, startFloat, values };
}

function restoreGroupSlice(slice: SavedSlice): void {
  const posAttr = slice.mesh.geometry.getAttribute('position');
  if (!(posAttr instanceof BufferAttribute)) return;
  const arr = posAttr.array;
  if (!(arr instanceof Float32Array)) return;
  if (slice.startFloat + slice.values.length > arr.length) return;
  arr.set(slice.values, slice.startFloat);
  posAttr.needsUpdate = true;
}

function markSunShadowDirty(scene: Scene): void {
  const sun = scene.getObjectByName('sun');
  if (sun instanceof DirectionalLight) {
    sun.shadow.needsUpdate = true;
  }
}

/**
 * Integrates a validated local exterior model into an active StreetScene using
 * the named batched meshes `'buildings'` and `'building-undersides'` and their
 * per-building geometry groups. The model uses its own untextured Lambert material
 * with vertex colours, so it reads as an estimate beside the street's buildings in every quality tier.
 */
export function createLocalModelSceneController(scene: Scene): LocalModelSceneController {
  let active: ActiveLocalSwap | null = null;
  const houseBatches = new Set<Mesh>();
  function maskHouse(mesh: Mesh): void {
    if (!active) return;
    const slice = hideGroupSlice(mesh, active.buildingIndex);
    if (slice) active.savedSlices.push(slice);
  }

  const restoreActive = (): boolean => {
    if (!active) return false;
    const prev = active;
    active = null;
    scene.remove(prev.mesh);
    prev.mesh.geometry.dispose();
    prev.material.dispose();
    for (const slice of prev.savedSlices) {
      restoreGroupSlice(slice);
    }
    markSunShadowDirty(scene);
    return true;
  };

  return {
    // The optional scenery can arrive after a visitor has chosen a file.
    registerHouseBatches(meshes) {
      for (const mesh of meshes) {
        if (houseBatches.has(mesh)) continue;
        houseBatches.add(mesh);
        maskHouse(mesh);
      }
      if (active) markSunShadowDirty(scene);
    },

    apply(prepared: PreparedLocalModel): void {
      const buildingsMesh = getBatchedMesh(scene, 'buildings');
      const undersidesMesh = getBatchedMesh(scene, 'building-undersides');
      if (!buildingsMesh || !buildingsMesh.geometry.groups[prepared.buildingIndex]) {
        prepared.geometry.dispose();
        throw new Error('Active street scene is missing the target building geometry group.');
      }

      // Build candidate mesh off-screen before touching the scene.
      const material = new MeshLambertMaterial({ vertexColors: true });
      const mesh = new Mesh(prepared.geometry, material);
      mesh.name = LOCAL_MODEL_MESH_NAME;
      mesh.renderOrder = buildingsMesh.renderOrder || 3;
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      // Atomically swap out any previous local model, hide the target slice, and insert the new mesh.
      restoreActive();
      const savedSlices: SavedSlice[] = [];
      const mainSlice = hideGroupSlice(buildingsMesh, prepared.buildingIndex);
      if (mainSlice) savedSlices.push(mainSlice);
      const underSlice = hideGroupSlice(undersidesMesh, prepared.buildingIndex);
      if (underSlice) savedSlices.push(underSlice);

      scene.add(mesh);
      active = {
        buildingIndex: prepared.buildingIndex,
        mesh,
        material,
        savedSlices,
      };
      houseBatches.forEach(maskHouse);
      markSunShadowDirty(scene);
    },

    remove(): boolean {
      return restoreActive();
    },

    isActive(): boolean {
      return active !== null;
    },

    getActiveBuildingIndex(): number | null {
      return active ? active.buildingIndex : null;
    },

    dispose(): void {
      restoreActive();
      houseBatches.clear();
    },
  };
}
