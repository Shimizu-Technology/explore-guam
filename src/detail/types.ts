import type { Epsg8693Bounds } from '../data/types';

export type EN = readonly [easting: number, northing: number];

export interface GridSpec {
  readonly minE: number;
  readonly minN: number;
  readonly step: number;
  readonly cols: number;
  readonly rows: number;
}

export interface DetailRoad {
  readonly id: string;
  readonly label: string;
  readonly sourceNames: readonly string[];
  readonly layer: readonly number[];
  readonly class: 'secondary' | 'local';
  readonly width: number;
  readonly length: number;
  readonly minBuildingClearance: number;
  readonly widthNote?: string;
  readonly path: readonly EN[];
}

export type RoofFacet = readonly [a: number, b: number, c: number];

export interface MeasuredRoofGrid {
  readonly e0: number;
  readonly n0: number;
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  /** Run-length encoded facet indices `[label, run, ...]`, west to east, south to north. */
  readonly labels: readonly number[];
}

export interface MeasuredRoof {
  readonly status: 'measured';
  readonly origin: EN;
  readonly facets: readonly RoofFacet[];
  readonly grid: MeasuredRoofGrid;
  readonly pitched: boolean;
}

export interface EstimatedCorridorRoof {
  readonly status: 'estimate';
  readonly reason: string;
}

export type CorridorRoof = MeasuredRoof | EstimatedCorridorRoof;

export interface DetailBuilding {
  readonly id: string;
  readonly ring: readonly EN[];
  /** Bottom of the solid (below the lowest ground under the footprint). */
  readonly base: number;
  /** Highest roof height in GUVD04 metres (measured peak for corridor measured roofs, estimated top otherwise). */
  readonly top: number;
  readonly storeys: number;
  readonly area: number;
  readonly centreInside: boolean;
  /** Present on the 33 whole outlines intersecting the 30 m Lirio survey corridor. */
  readonly roof?: CorridorRoof;
}

export interface DetailJunction {
  readonly id: string;
  readonly label: string;
  readonly e: number;
  readonly n: number;
  readonly ground: number;
  readonly reference: number;
}

export interface DetailStart {
  readonly roadLabel: string;
  readonly e: number;
  readonly n: number;
  readonly heading: number;
}

export interface DetailManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly crs: 'EPSG:8693';
  readonly verticalDatum: string;
  readonly bounds: Epsg8693Bounds;
  readonly origin: { readonly e: number; readonly n: number };
  readonly ground: {
    readonly file: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly encoding: string;
    readonly baseHeight: number;
    readonly detail: GridSpec;
    readonly backdrop: GridSpec;
  };
  readonly roads: readonly DetailRoad[];
  readonly buildings: readonly DetailBuilding[];
  readonly junctions: readonly DetailJunction[];
  readonly start: DetailStart;
}

export interface HeightGrid extends GridSpec {
  readonly heights: Float32Array;
}

export interface DetailDataset {
  readonly manifest: DetailManifest;
  readonly ground: HeightGrid;
  readonly backdrop: HeightGrid;
  readonly bytes: number;
}
