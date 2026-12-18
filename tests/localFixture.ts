import { createHash } from 'node:crypto';
import type { DetailBuilding, EN } from '../src/detail/types';

/** Independent encoder for invented examples. The wire format never includes the map outline. */
export function outlineRef(digest: string, ring: readonly (readonly number[])[]): string {
  return createHash('sha256').update(JSON.stringify([digest, ring])).digest('hex');
}

export function fixtureRefs(digest: string, buildings: readonly DetailBuilding[]) {
  return new Map(buildings.map(({ ring }) => [JSON.stringify(ring), outlineRef(digest, ring)]));
}

export function localCentre(ring: readonly EN[]): EN {
  const [east, north] = ring[0]!;
  return [
    ring.reduce((sum, p) => sum + p[0] - east, 0) / ring.length,
    ring.reduce((sum, p) => sum + p[1] - north, 0) / ring.length,
  ];
}
