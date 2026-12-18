export type CoordinatePair = readonly [easting: number, northing: number];

export interface Epsg8693Bounds {
  readonly minE: number;
  readonly maxE: number;
  readonly minN: number;
  readonly maxN: number;
}

export interface IslandPolygon {
  readonly id: string;
  readonly name: string;
  readonly ring: readonly CoordinatePair[];
}

export interface PilotTarget {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly tileId: string;
  readonly bounds: Epsg8693Bounds;
  readonly center: CoordinatePair;
  readonly referenceStreets: readonly string[];
}

export interface IslandLandmark {
  readonly gnisId: string;
  readonly id: string;
  readonly name: string;
  readonly kind: 'village' | 'water' | 'peak';
  readonly epsg8693: CoordinatePair;
}

export interface ControlPoint {
  readonly gnisId: string;
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly epsg8693: CoordinatePair;
}

export interface GuamMapSourceMeta {
  readonly dataset: string;
  readonly vintage: string;
  readonly fips: string;
  readonly license: string;
  readonly transformations: readonly string[];
}

export interface GuamMapDataset {
  readonly schemaVersion: number;
  readonly crs: 'EPSG:8693';
  readonly crsName: string;
  readonly units: 'meters';
  readonly source: GuamMapSourceMeta;
  readonly bounds: Epsg8693Bounds;
  readonly islands: readonly IslandPolygon[];
  readonly pilotTarget: PilotTarget;
  readonly landmarks: readonly IslandLandmark[];
  readonly controlPoints: readonly ControlPoint[];
}

export interface SourceCredit {
  readonly id: string;
  readonly title: string;
  readonly status: 'active' | 'planned';
  readonly vintage: string;
  readonly agency: string;
  readonly license: string;
  readonly licenseUrl?: string;
  readonly sourceUrl: string;
  readonly linkLabel: string;
  readonly provenance: string;
  readonly edits: string;
}
