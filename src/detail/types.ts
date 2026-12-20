import type { Epsg8693Bounds } from '../data/types';

export type EN = readonly [easting: number, northing: number];

export interface GridSpec {
  readonly minE: number;
  readonly minN: number;
  readonly step: number;
  readonly cols: number;
  readonly rows: number;
}

export const LIRIO_ROAD_LABEL = 'Lirio Avenue';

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

export interface MeasuredCanopyGap {
  readonly side: 'east' | 'west';
  readonly from: number;
  readonly to: number;
}

export interface MeasuredCanopyClipping {
  readonly rawCells: number;
  readonly keptCells: number;
  readonly buildingClipped: number;
  readonly roadClipped: number;
  readonly junctionClipped: number;
  readonly rawGroups: number;
  readonly renderedGroups: number;
}

export interface MeasuredCanopy {
  readonly route: readonly EN[];
  readonly corridorHalfWidth: number;
  readonly corridorCaps: 'flat';
  readonly e0: number;
  readonly n0: number;
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  readonly unit: number;
  /** Run-length encoded uint8 height steps `[step, run, ...]`, west to east, south to north. 0 = open. */
  readonly heights: readonly number[];
  /** Rendered roadside canopy openings after clipping (>= 5 m along Lirio within 12 m of centreline). */
  readonly gaps: readonly MeasuredCanopyGap[];
  /** Clipping summary against mapped buildings, road kerbs and junctions. */
  readonly clipping: MeasuredCanopyClipping;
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
  /** Measured 2020 NOAA corridor canopy along Lirio Avenue (30 m flat-ended buffer). */
  readonly canopy?: MeasuredCanopy;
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
  /** Exact lowercase hex SHA-256 over the original raw manifest response bytes before parsing. */
  readonly manifestSha256?: string;
  /** Geometry-keyed opaque references, computed from this exact manifest only. */
  readonly outlineRefs?: ReadonlyMap<string, string>;
}
