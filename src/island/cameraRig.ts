import * as THREE from 'three';
import type { Epsg8693Bounds } from '../data/types';
import { epsg8693ToLocal, type LocalOrigin } from '../graphics/threeRenderer';

export interface IslandCameraPose {
  readonly azimuth: number; // radians; 0 = camera south looking north (north-up)
  readonly polar: number; // radians from +Y vertical axis
  readonly distance: number; // meters from target
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
}

export interface IslandCameraLimits {
  readonly minPolar: number;
  readonly maxPolar: number;
  readonly minDistance: number;
  readonly maxDistance: number;
  readonly minTargetX: number;
  readonly maxTargetX: number;
  readonly minTargetZ: number;
  readonly maxTargetZ: number;
}

export const DEFAULT_ISLAND_POLAR = 0.56; // ~32 deg oblique bird's-eye angle
export const DEFAULT_ISLAND_AZIMUTH = 0; // north-up
export const MIN_ISLAND_POLAR = 0.2; // ~11.5 deg near-zenith
export const MAX_ISLAND_POLAR = 1.24; // ~71 deg dramatic oblique, always above ocean
export const MIN_ISLAND_DISTANCE = 5200; // close-up on ridges & Barrigada Heights
export const MAX_ISLAND_DISTANCE = 155000; // wide Pacific framing (fits portrait 390px + Cocos Island cleanly)

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeAngle(radians: number): number {
  let a = radians % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function shortestAngleDelta(from: number, to: number): number {
  return normalizeAngle(to - from);
}

/**
 * Computes the camera distance needed to frame all of Guam + Cocos Island
 * within the current viewport aspect ratio and vertical FOV.
 */
export function computeFullIslandFitDistance(
  islandBounds: Epsg8693Bounds,
  aspect: number,
  fovDeg: number,
  polar = DEFAULT_ISLAND_POLAR,
): number {
  const widthM = islandBounds.maxE - islandBounds.minE; // ~36.8 km
  const heightM = islandBounds.maxN - islandBounds.minN; // ~46.3 km

  const vFovRad = (fovDeg * Math.PI) / 180;
  const safeAspect = Math.max(aspect, 0.35);
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * safeAspect);

  // Account for foreshortening along N-S when tilted by `polar` and add comfortable margin
  const projectedHeight = heightM * Math.cos(polar) + 450 * Math.sin(polar);
  const margin = safeAspect < 0.75 ? 1.28 : 1.38;

  const distForHeight = ((projectedHeight * margin) / 2) / Math.tan(vFovRad / 2);
  const distForWidth = ((widthM * margin) / 2) / Math.tan(hFovRad / 2);

  return clamp(Math.max(distForHeight, distForWidth), MIN_ISLAND_DISTANCE, MAX_ISLAND_DISTANCE);
}

export function createIslandCameraLimits(
  islandBounds: Epsg8693Bounds,
  origin: LocalOrigin,
): IslandCameraLimits {
  const [minX, , maxZ] = epsg8693ToLocal(islandBounds.minE, islandBounds.minN, 0, origin);
  const [maxX, , minZ] = epsg8693ToLocal(islandBounds.maxE, islandBounds.maxN, 0, origin);
  const pad = 2500;
  return {
    minPolar: MIN_ISLAND_POLAR,
    maxPolar: MAX_ISLAND_POLAR,
    minDistance: MIN_ISLAND_DISTANCE,
    maxDistance: MAX_ISLAND_DISTANCE,
    minTargetX: Math.min(minX, maxX) - pad,
    maxTargetX: Math.max(minX, maxX) + pad,
    minTargetZ: Math.min(minZ, maxZ) - pad,
    maxTargetZ: Math.max(minZ, maxZ) + pad,
  };
}

export class IslandCameraRig {
  private current: IslandCameraPose;
  private beforeSelection: IslandCameraPose | null = null;
  private goal: IslandCameraPose;
  private readonly limits: IslandCameraLimits;
  private readonly islandBounds: Epsg8693Bounds;
  private readonly origin: LocalOrigin;
  private readonly fovDeg: number;
  private aspect: number;

  constructor(
    islandBounds: Epsg8693Bounds,
    origin: LocalOrigin,
    aspect: number,
    fovDeg = 42,
  ) {
    this.islandBounds = islandBounds;
    this.origin = origin;
    this.aspect = Math.max(aspect, 0.35);
    this.fovDeg = fovDeg;
    this.limits = createIslandCameraLimits(islandBounds, origin);

    const initial = this.computeHomePose();
    this.current = initial;
    this.goal = initial;
  }

  computeHomePose(): IslandCameraPose {
    const centerE = (this.islandBounds.minE + this.islandBounds.maxE) / 2;
    const centerN = (this.islandBounds.minN + this.islandBounds.maxN) / 2;
    const [tx, , tz] = epsg8693ToLocal(centerE, centerN, 0, this.origin);
    const distance = computeFullIslandFitDistance(
      this.islandBounds,
      this.aspect,
      this.fovDeg,
      DEFAULT_ISLAND_POLAR,
    );
    return {
      azimuth: DEFAULT_ISLAND_AZIMUTH,
      polar: DEFAULT_ISLAND_POLAR,
      distance,
      targetX: tx,
      targetY: 80,
      targetZ: tz,
    };
  }

  private clampPose(pose: IslandCameraPose): IslandCameraPose {
    return {
      azimuth: normalizeAngle(pose.azimuth),
      polar: clamp(pose.polar, this.limits.minPolar, this.limits.maxPolar),
      distance: clamp(pose.distance, this.limits.minDistance, this.limits.maxDistance),
      targetX: clamp(pose.targetX, this.limits.minTargetX, this.limits.maxTargetX),
      targetY: clamp(pose.targetY, 0, 500),
      targetZ: clamp(pose.targetZ, this.limits.minTargetZ, this.limits.maxTargetZ),
    };
  }

  setAspect(aspect: number, refitIfHome = false): void {
    const previousFit = this.computeHomePose().distance;
    const atHomeDistance = this.goal.distance === previousFit;
    this.aspect = Math.max(aspect, 0.35);
    if (this.beforeSelection?.distance === previousFit) {
      this.beforeSelection = { ...this.beforeSelection, distance: this.computeHomePose().distance };
    }
    if (refitIfHome && atHomeDistance) {
      const home = this.computeHomePose();
      this.goal = { ...this.goal, distance: home.distance };
      this.current = { ...this.current, distance: home.distance };
    }
  }

  rotateBy(deltaAzimuthRad: number, immediate = false): void {
    this.goal = this.clampPose({
      ...this.goal,
      azimuth: this.goal.azimuth + deltaAzimuthRad,
    });
    if (immediate) {
      this.current = { ...this.goal };
    }
  }

  tiltBy(deltaPolarRad: number, immediate = false): void {
    this.goal = this.clampPose({
      ...this.goal,
      polar: this.goal.polar + deltaPolarRad,
    });
    if (immediate) {
      this.current = { ...this.goal };
    }
  }

  zoomByFactor(factor: number, immediate = false): void {
    this.goal = this.clampPose({
      ...this.goal,
      distance: this.goal.distance * factor,
    });
    if (immediate) {
      this.current = { ...this.goal };
    }
  }

  closeNeighborhood(immediate = false): void {
    this.goal = this.beforeSelection ?? this.computeHomePose();
    this.beforeSelection = null;
    if (immediate) this.current = this.goal;
  }

  resetToFullIsland(immediate = false): void {
    this.beforeSelection = null;
    this.goal = this.computeHomePose();
    if (immediate) {
      this.current = { ...this.goal };
    }
  }

  private neighborhoodDistance(): number {
    return this.aspect < 0.75 ? 16500 : 12500;
  }

  /**
   * Recenters focus on the island center (or a provided EPSG:8693 coordinate)
   * without discarding the visitor's current orbit azimuth/tilt.
   */
  recenter(
    point?: { readonly easting: number; readonly northing: number; readonly elevationMeters?: number },
    immediate = false,
  ): void {
    const easting = point?.easting ?? (this.islandBounds.minE + this.islandBounds.maxE) / 2;
    const northing = point?.northing ?? (this.islandBounds.minN + this.islandBounds.maxN) / 2;
    const elev = point?.elevationMeters ?? 80;
    const [tx, ty, tz] = epsg8693ToLocal(easting, northing, elev, this.origin);
    this.goal = this.clampPose({
      ...this.goal,
      distance: point ? this.neighborhoodDistance() : this.computeHomePose().distance,
      targetX: tx,
      targetY: ty,
      targetZ: tz,
    });
    if (immediate) {
      this.current = { ...this.goal };
    }
  }

  /**
   * Frames the named Barrigada Heights 500 m × 750 m area cleanly in the viewport.
   */
  frameNeighborhood(
    easting: number,
    northing: number,
    elevationMeters: number,
    immediate = false,
  ): void {
    const [tx, ty, tz] = epsg8693ToLocal(easting, northing, elevationMeters, this.origin);
    this.beforeSelection ??= this.goal;
    this.goal = this.clampPose({
      azimuth: -0.32, // gentle southwest-to-northeast vantage showing Tumon & Hagåtña coast
      polar: 0.72,
      distance: this.neighborhoodDistance(),
      targetX: tx,
      targetY: ty,
      targetZ: tz,
    });
    if (immediate) {
      this.current = { ...this.goal };
    }
  }

  /**
   * Advances smooth interpolation. When `reducedMotion` is true, snaps directly to goal.
   * Returns true if the camera pose changed meaningfully this tick.
   */
  update(deltaSeconds: number, reducedMotion: boolean): boolean {
    // A late frame should finish the move instead of replaying a backlog of easing steps.
    if (reducedMotion || deltaSeconds >= 0.12) {
      const changed = !this.posesEqual(this.current, this.goal);
      this.current = { ...this.goal };
      return changed;
    }

    const alpha = 1 - Math.exp(-deltaSeconds * 12);
    const dAz = shortestAngleDelta(this.current.azimuth, this.goal.azimuth);
    const dPo = this.goal.polar - this.current.polar;
    const dDist = this.goal.distance - this.current.distance;
    const dX = this.goal.targetX - this.current.targetX;
    const dY = this.goal.targetY - this.current.targetY;
    const dZ = this.goal.targetZ - this.current.targetZ;

    if (
      Math.abs(dAz) < 1e-4 &&
      Math.abs(dPo) < 1e-4 &&
      Math.abs(dDist) < 1 &&
      Math.abs(dX) < 1 &&
      Math.abs(dY) < 0.5 &&
      Math.abs(dZ) < 1
    ) {
      const changed = !this.posesEqual(this.current, this.goal);
      this.current = { ...this.goal };
      return changed;
    }

    this.current = {
      azimuth: normalizeAngle(this.current.azimuth + dAz * alpha),
      polar: this.current.polar + dPo * alpha,
      distance: this.current.distance + dDist * alpha,
      targetX: this.current.targetX + dX * alpha,
      targetY: this.current.targetY + dY * alpha,
      targetZ: this.current.targetZ + dZ * alpha,
    };
    return true;
  }

  applyToCamera(camera: THREE.PerspectiveCamera): void {
    const { azimuth, polar, distance, targetX, targetY, targetZ } = this.current;
    const sinPolar = Math.sin(polar);
    const x = targetX + distance * sinPolar * Math.sin(azimuth);
    const y = targetY + distance * Math.cos(polar);
    const z = targetZ + distance * sinPolar * Math.cos(azimuth);

    camera.position.set(x, Math.max(y, 120), z);
    camera.lookAt(targetX, targetY, targetZ);
  }

  getPose(): IslandCameraPose {
    return this.current;
  }

  isMoving(): boolean {
    return !this.posesEqual(this.current, this.goal);
  }

  private posesEqual(a: IslandCameraPose, b: IslandCameraPose): boolean {
    return (
      a.azimuth === b.azimuth &&
      a.polar === b.polar &&
      a.distance === b.distance &&
      a.targetX === b.targetX &&
      a.targetY === b.targetY &&
      a.targetZ === b.targetZ
    );
  }
}
