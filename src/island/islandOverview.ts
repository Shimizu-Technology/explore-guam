import * as THREE from 'three';
import type { GuamMapDataset } from '../data/types';
import { createSharedWebGLRenderer, type SharedRendererHandle } from '../graphics/threeRenderer';
import {
  iconArrowDown,
  iconArrowUp,
  iconMinus,
  iconPlus,
  iconRecenter,
  iconRotateLeft,
  iconRotateRight,
  iconTarget,
} from '../ui/icons';
import { escapeHtml } from '../ui/escapeHtml';
import { IslandCameraRig, type IslandCameraPose } from './cameraRig';
import { createIslandScene, type IslandSceneBundle } from './islandScene';
import type { GuamTerrainDataset } from './terrainData';

export interface IslandCameraTelemetry {
  readonly pose: IslandCameraPose;
  readonly metersPerCssPixel: number;
  readonly markerOnScreen: boolean;
}

export interface IslandOverviewOptions {
  readonly mapDataset: GuamMapDataset;
  readonly terrain: GuamTerrainDataset;
  readonly initialSelectedTargetId: string | null;
  readonly onSelectTarget: (targetId: string) => void;
  readonly onContextLost: (reason: string) => void;
  readonly onCameraChange?: (telemetry: IslandCameraTelemetry) => void;
}

export interface IslandOverviewHandle {
  setSelectedTarget(targetId: string | null): void;
  resetView(): void;
  recenter(): void;
  rotateBy(deltaRad: number): void;
  tiltBy(deltaRad: number): void;
  zoomBy(factor: number): void;
  getCameraTelemetry(): IslandCameraTelemetry;
  focusStage(): void;
  dispose(): void;
}

const FOV_DEG = 42;
const KEY_ROTATE_STEP = 0.2;
const KEY_TILT_STEP = 0.12;
const ZOOM_IN_FACTOR = 0.82;
const ZOOM_OUT_FACTOR = 1.22;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Mounts the interactive 3D WebGL 2 Guam island overview into `stageEl`.
 * Returns `null` if WebGL 2 renderer creation fails so the caller can fall back to the 2D atlas.
 */
export function mountIslandOverview(
  stageEl: HTMLElement,
  options: IslandOverviewOptions,
): IslandOverviewHandle | null {
  const { mapDataset, terrain, onSelectTarget, onContextLost, onCameraChange } = options;

  const viewportEl = document.createElement('div');
  viewportEl.className = 'island-viewport';
  viewportEl.setAttribute('data-testid', 'island-3d-viewport');
  viewportEl.setAttribute('data-crs', 'EPSG:8693');
  viewportEl.setAttribute('tabindex', '0');
  viewportEl.setAttribute('role', 'application');
  viewportEl.setAttribute(
    'aria-label',
    'Interactive 3D map of Guam and Cocos Island. Use arrow keys to rotate and tilt, plus and minus to zoom, or drag to orbit.',
  );

  const canvasHost = document.createElement('div');
  canvasHost.className = 'island-canvas-host';
  viewportEl.appendChild(canvasHost);

  // Mount container first so clientWidth/clientHeight are accurate
  stageEl.innerHTML = '';
  stageEl.appendChild(viewportEl);

  const rendererHandle: SharedRendererHandle | null = createSharedWebGLRenderer(canvasHost, {
    antialias: true,
    maxPixelRatio: 2,
    shadows: true,
    onContextLost,
  });

  if (!rendererHandle) {
    stageEl.innerHTML = '';
    return null;
  }

  const sceneBundle: IslandSceneBundle = createIslandScene(mapDataset, terrain);

  const width = Math.max(viewportEl.clientWidth, 1);
  const height = Math.max(viewportEl.clientHeight, 1);
  const camera = new THREE.PerspectiveCamera(FOV_DEG, width / height, 80, 380000);
  const rig = new IslandCameraRig(mapDataset.bounds, terrain.meta.origin, width / height, FOV_DEG);

  // Projected marker & landmark overlay layer
  const overlayEl = document.createElement('div');
  overlayEl.className = 'island-overlay-layer';
  overlayEl.setAttribute('aria-hidden', 'false');

  const landmarkEls = new Map<string, HTMLDivElement>();
  for (const lm of sceneBundle.landmarkAnchors) {
    const el = document.createElement('div');
    el.className = `island-landmark ${lm.kind === 'water' ? 'island-landmark--water' : ''}`;
    el.setAttribute('data-landmark', lm.id);
    el.setAttribute('aria-hidden', 'true');
    el.textContent = lm.name;
    overlayEl.appendChild(el);
    landmarkEls.set(lm.id, el);
  }

  const pilotBtn = document.createElement('button');
  pilotBtn.type = 'button';
  pilotBtn.className = 'island-pilot-marker';
  pilotBtn.setAttribute('data-testid', 'target-barrigada-heights');
  pilotBtn.setAttribute('aria-label', 'Barrigada Heights — 500 meter neighborhood sample');
  pilotBtn.setAttribute('aria-pressed', 'false');
  pilotBtn.innerHTML = `
    <span class="island-pilot-pin" aria-hidden="true"></span>
    <span class="island-pilot-label">${escapeHtml(mapDataset.pilotTarget.name)}</span>
  `;
  overlayEl.appendChild(pilotBtn);
  viewportEl.appendChild(overlayEl);

  // Always-available keyboard-accessible neighborhood selector + camera controls
  const hudEl = document.createElement('div');
  hudEl.className = 'island-hud-controls';
  hudEl.setAttribute('data-testid', 'island-camera-controls');
  hudEl.innerHTML = `
    <button
      type="button"
      class="control-btn control-btn--primary island-neighborhood-btn"
      data-testid="select-barrigada-btn"
      aria-label="Select Barrigada Heights neighborhood"
      aria-pressed="false"
    >
      ${iconTarget()}
      <span>Barrigada Heights</span>
    </button>
    <div class="camera-pad" role="group" aria-label="3D camera controls">
      <button type="button" class="camera-btn" data-testid="cam-rotate-left" aria-label="Rotate island left">
        ${iconRotateLeft()}
      </button>
      <button type="button" class="camera-btn" data-testid="cam-rotate-right" aria-label="Rotate island right">
        ${iconRotateRight()}
      </button>
      <button type="button" class="camera-btn" data-testid="cam-tilt-up" aria-label="Tilt view higher">
        ${iconArrowUp()}
      </button>
      <button type="button" class="camera-btn" data-testid="cam-tilt-down" aria-label="Tilt view lower">
        ${iconArrowDown()}
      </button>
      <button type="button" class="camera-btn" data-testid="cam-zoom-in" aria-label="Zoom in">
        ${iconPlus()}
      </button>
      <button type="button" class="camera-btn" data-testid="cam-zoom-out" aria-label="Zoom out">
        ${iconMinus()}
      </button>
      <button type="button" class="camera-btn" data-testid="cam-recenter" aria-label="Recenter island view">
        ${iconRecenter()}
      </button>
    </div>
  `;
  viewportEl.appendChild(hudEl);

  const selectNeighborhoodBtn = hudEl.querySelector<HTMLButtonElement>(
    '[data-testid="select-barrigada-btn"]',
  )!;

  let selectedTargetId: string | null = options.initialSelectedTargetId;
  let disposed = false;
  let rafId = 0;
  let lastTime = performance.now();
  let lastMarkerOnScreen = true;
  let reducedMotion = prefersReducedMotion();

  const motionQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  const handleMotionChange = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
  };
  motionQuery?.addEventListener('change', handleMotionChange);

  const projectVec = new THREE.Vector3();

  function computeTelemetry(): IslandCameraTelemetry {
    const pose = rig.getPose();
    const h = Math.max(viewportEl.clientHeight, 1);
    const vFovRad = (FOV_DEG * Math.PI) / 180;
    const visibleHeightMeters = 2 * pose.distance * Math.tan(vFovRad / 2);
    return {
      pose,
      metersPerCssPixel: visibleHeightMeters / h,
      markerOnScreen: lastMarkerOnScreen,
    };
  }

  function syncTelemetryAttributes(telemetry: IslandCameraTelemetry): void {
    const { pose, markerOnScreen } = telemetry;
    viewportEl.dataset.azimuth = pose.azimuth.toFixed(3);
    viewportEl.dataset.polar = pose.polar.toFixed(3);
    viewportEl.dataset.distance = Math.round(pose.distance).toString();
    viewportEl.dataset.targetX = Math.round(pose.targetX).toString();
    viewportEl.dataset.targetZ = Math.round(pose.targetZ).toString();
    viewportEl.dataset.markerVisible = markerOnScreen ? 'true' : 'false';
  }

  function updateOverlays(): void {
    const w = viewportEl.clientWidth;
    const h = viewportEl.clientHeight;
    if (w <= 0 || h <= 0) {
      return;
    }

    // Project Barrigada Heights pilot beacon
    projectVec.copy(sceneBundle.pilotAnchor.worldPosition).project(camera);
    const px = (projectVec.x * 0.5 + 0.5) * w;
    const py = (-projectVec.y * 0.5 + 0.5) * h;
    const inFront = projectVec.z >= -1 && projectVec.z <= 1;
    const margin = 36;
    const onScreen = inFront && px >= margin && px <= w - margin && py >= 68 && py <= h - margin;

    lastMarkerOnScreen = onScreen;
    if (onScreen) {
      pilotBtn.hidden = false;
      pilotBtn.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
    } else {
      pilotBtn.hidden = true;
    }

    // Project contextual Guam landmarks (avoid overlapping the Barrigada Heights callout pill)
    for (const lm of sceneBundle.landmarkAnchors) {
      const el = landmarkEls.get(lm.id);
      if (!el) continue;
      projectVec.copy(lm.worldPosition).project(camera);
      const lx = (projectVec.x * 0.5 + 0.5) * w;
      const ly = (-projectVec.y * 0.5 + 0.5) * h;
      const overlapsPilot =
        onScreen && lx >= px - 86 && lx <= px + 185 && ly >= py - 34 && ly <= py + 34;
      const visible =
        !overlapsPilot &&
        projectVec.z >= -1 &&
        projectVec.z <= 1 &&
        lx >= 48 &&
        lx <= w - 48 &&
        ly >= 82 &&
        ly <= h - 96;
      if (visible) {
        el.hidden = false;
        el.style.transform = `translate3d(${lx.toFixed(1)}px, ${ly.toFixed(1)}px, 0)`;
      } else {
        el.hidden = true;
      }
    }
  }

  function renderFrame(): void {
    if (disposed) return;
    rig.applyToCamera(camera);
    camera.updateMatrixWorld();
    rendererHandle!.renderer.render(sceneBundle.scene, camera);
    updateOverlays();
    const telemetry = computeTelemetry();
    syncTelemetryAttributes(telemetry);
    onCameraChange?.(telemetry);
  }

  let needsRender = true;
  function requestRender(): void {
    needsRender = true;
  }

  function tick(now: number): void {
    if (disposed) return;
    const dt = Math.min((now - lastTime) / 1000, 0.1);
    lastTime = now;
    const moved = rig.update(dt, reducedMotion);
    if (moved || needsRender) {
      needsRender = false;
      renderFrame();
    }
    rafId = window.requestAnimationFrame(tick);
  }

  function applySelectionVisuals(targetId: string | null): void {
    const isSelected = targetId === mapDataset.pilotTarget.id;
    sceneBundle.setPilotSelected(isSelected);
    pilotBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    pilotBtn.dataset.selected = isSelected ? 'true' : 'false';
    selectNeighborhoodBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
  }

  function handleSelectPilot(): void {
    onSelectTarget(mapDataset.pilotTarget.id);
  }

  pilotBtn.addEventListener('click', handleSelectPilot);
  selectNeighborhoodBtn.addEventListener('click', handleSelectPilot);

  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-rotate-left"]')!.addEventListener('click', () => {
    rig.rotateBy(-KEY_ROTATE_STEP, reducedMotion);
    requestRender();
  });
  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-rotate-right"]')!.addEventListener('click', () => {
    rig.rotateBy(KEY_ROTATE_STEP, reducedMotion);
    requestRender();
  });
  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-tilt-up"]')!.addEventListener('click', () => {
    rig.tiltBy(-KEY_TILT_STEP, reducedMotion);
    requestRender();
  });
  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-tilt-down"]')!.addEventListener('click', () => {
    rig.tiltBy(KEY_TILT_STEP, reducedMotion);
    requestRender();
  });
  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-zoom-in"]')!.addEventListener('click', () => {
    rig.zoomByFactor(ZOOM_IN_FACTOR, reducedMotion);
    requestRender();
  });
  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-zoom-out"]')!.addEventListener('click', () => {
    rig.zoomByFactor(ZOOM_OUT_FACTOR, reducedMotion);
    requestRender();
  });
  hudEl.querySelector<HTMLButtonElement>('[data-testid="cam-recenter"]')!.addEventListener('click', () => {
    if (selectedTargetId === mapDataset.pilotTarget.id) {
      rig.recenter(
        {
          easting: mapDataset.pilotTarget.center[0],
          northing: mapDataset.pilotTarget.center[1],
          elevationMeters: sceneBundle.pilotElevationMeters,
        },
        reducedMotion,
      );
    } else {
      rig.recenter(undefined, reducedMotion);
    }
    requestRender();
  });

  // Pointer drag (orbit) & two-pointer pinch (zoom)
  const activePointers = new Map<number, { x: number; y: number }>();
  let lastPinchDist: number | null = null;

  const getPinchDistance = (): number | null => {
    if (activePointers.size < 2) return null;
    const pts = Array.from(activePointers.values());
    const a = pts[0]!;
    const b = pts[1]!;
    return Math.hypot(b.x - a.x, b.y - a.y);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') {
      return;
    }
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try {
      rendererHandle.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer id
    }
    lastPinchDist = getPinchDistance();
  };

  const handlePointerMove = (event: PointerEvent) => {
    const prev = activePointers.get(event.pointerId);
    if (!prev) return;
    const dx = event.clientX - prev.x;
    const dy = event.clientY - prev.y;
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (activePointers.size >= 2) {
      const currDist = getPinchDistance();
      if (currDist && lastPinchDist && currDist > 10 && lastPinchDist > 10) {
        rig.zoomByFactor(lastPinchDist / currDist, true);
        requestRender();
      }
      lastPinchDist = currDist;
      return;
    }

    // Single pointer drag orbits azimuth & tilts polar
    rig.rotateBy(-dx * 0.0065, true);
    rig.tiltBy(-dy * 0.0055, true);
    requestRender();
  };

  const handlePointerEnd = (event: PointerEvent) => {
    activePointers.delete(event.pointerId);
    lastPinchDist = getPinchDistance();
  };

  const clearPointers = () => {
    activePointers.clear();
    lastPinchDist = null;
  };

  // Native TouchEvent fallback for multi-touch pinch gestures
  let lastTouchPinchDist: number | null = null;
  const handleTouchStart = (event: TouchEvent) => {
    if (event.touches.length === 2) {
      const t0 = event.touches[0]!;
      const t1 = event.touches[1]!;
      lastTouchPinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    }
  };
  const handleTouchMove = (event: TouchEvent) => {
    if (event.touches.length === 2) {
      event.preventDefault();
      const t0 = event.touches[0]!;
      const t1 = event.touches[1]!;
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      if (lastTouchPinchDist && dist > 10 && lastTouchPinchDist > 10) {
        rig.zoomByFactor(lastTouchPinchDist / dist, true);
        requestRender();
      }
      lastTouchPinchDist = dist;
    }
  };
  const handleTouchEnd = (event: TouchEvent) => {
    if (event.touches.length < 2) {
      lastTouchPinchDist = null;
    }
  };

  const handleWheel = (event: WheelEvent) => {
    event.preventDefault();
    const factor = event.deltaY > 0 ? 1.12 : 0.89;
    rig.zoomByFactor(factor, reducedMotion);
    requestRender();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    // Do not hijack keys when modal is open or user is typing in a form element
    const modal = document.querySelector<HTMLElement>('[data-testid="sources-backdrop"]');
    if (modal && !modal.hidden) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
    ) {
      return;
    }

    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        rig.rotateBy(-KEY_ROTATE_STEP, reducedMotion);
        requestRender();
        break;
      case 'ArrowRight':
        event.preventDefault();
        rig.rotateBy(KEY_ROTATE_STEP, reducedMotion);
        requestRender();
        break;
      case 'ArrowUp':
        event.preventDefault();
        rig.tiltBy(-KEY_TILT_STEP, reducedMotion);
        requestRender();
        break;
      case 'ArrowDown':
        event.preventDefault();
        rig.tiltBy(KEY_TILT_STEP, reducedMotion);
        requestRender();
        break;
      case '+':
      case '=':
        event.preventDefault();
        rig.zoomByFactor(ZOOM_IN_FACTOR, reducedMotion);
        requestRender();
        break;
      case '-':
      case '_':
        event.preventDefault();
        rig.zoomByFactor(ZOOM_OUT_FACTOR, reducedMotion);
        requestRender();
        break;
      default:
        break;
    }
  };

  const canvas = rendererHandle.canvas;
  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerEnd);
  canvas.addEventListener('pointercancel', handlePointerEnd);
  canvas.addEventListener('touchstart', handleTouchStart, { passive: true });
  canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
  canvas.addEventListener('touchend', handleTouchEnd, { passive: true });
  canvas.addEventListener('touchcancel', handleTouchEnd, { passive: true });
  canvas.addEventListener('wheel', handleWheel, { passive: false });
  window.addEventListener('blur', clearPointers);
  document.addEventListener('keydown', handleKeyDown);

  const resizeObserver = new ResizeObserver(() => {
    if (disposed) return;
    const w = Math.max(viewportEl.clientWidth, 1);
    const h = Math.max(viewportEl.clientHeight, 1);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    rendererHandle.resize(w, h);
    rig.setAspect(w / h, selectedTargetId === null);
    requestRender();
  });
  resizeObserver.observe(viewportEl);

  // Initial framing & render
  applySelectionVisuals(selectedTargetId);
  if (selectedTargetId === mapDataset.pilotTarget.id) {
    rig.frameNeighborhood(
      mapDataset.pilotTarget.center[0],
      mapDataset.pilotTarget.center[1],
      sceneBundle.pilotElevationMeters,
      true,
    );
  }
  renderFrame();
  rafId = window.requestAnimationFrame(tick);

  return {
    setSelectedTarget(targetId: string | null): void {
      if (disposed) return;
      selectedTargetId = targetId;
      applySelectionVisuals(targetId);
      if (targetId === mapDataset.pilotTarget.id) {
        rig.frameNeighborhood(
          mapDataset.pilotTarget.center[0],
          mapDataset.pilotTarget.center[1],
          sceneBundle.pilotElevationMeters,
          reducedMotion,
        );
      } else {
        rig.resetToFullIsland(reducedMotion);
      }
      if (reducedMotion) {
        renderFrame();
      } else {
        requestRender();
      }
    },
    resetView(): void {
      if (disposed) return;
      selectedTargetId = null;
      applySelectionVisuals(null);
      rig.resetToFullIsland(reducedMotion);
      if (reducedMotion) {
        renderFrame();
      } else {
        requestRender();
      }
    },
    recenter(): void {
      if (disposed) return;
      if (selectedTargetId === mapDataset.pilotTarget.id) {
        rig.recenter(
          {
            easting: mapDataset.pilotTarget.center[0],
            northing: mapDataset.pilotTarget.center[1],
            elevationMeters: sceneBundle.pilotElevationMeters,
          },
          reducedMotion,
        );
      } else {
        rig.recenter(undefined, reducedMotion);
      }
      if (reducedMotion) {
        renderFrame();
      } else {
        requestRender();
      }
    },
    rotateBy(deltaRad: number): void {
      if (disposed) return;
      rig.rotateBy(deltaRad, reducedMotion);
      requestRender();
    },
    tiltBy(deltaRad: number): void {
      if (disposed) return;
      rig.tiltBy(deltaRad, reducedMotion);
      requestRender();
    },
    zoomBy(factor: number): void {
      if (disposed) return;
      rig.zoomByFactor(factor, reducedMotion);
      requestRender();
    },
    getCameraTelemetry(): IslandCameraTelemetry {
      return computeTelemetry();
    },
    focusStage(): void {
      viewportEl.focus();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      motionQuery?.removeEventListener('change', handleMotionChange);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerEnd);
      canvas.removeEventListener('pointercancel', handlePointerEnd);
      canvas.removeEventListener('touchstart', handleTouchStart);
      canvas.removeEventListener('touchmove', handleTouchMove);
      canvas.removeEventListener('touchend', handleTouchEnd);
      canvas.removeEventListener('touchcancel', handleTouchEnd);
      canvas.removeEventListener('wheel', handleWheel);
      window.removeEventListener('blur', clearPointers);
      document.removeEventListener('keydown', handleKeyDown);
      sceneBundle.dispose();
      rendererHandle.dispose();
      if (viewportEl.parentElement === stageEl) {
        stageEl.removeChild(viewportEl);
      }
    },
  };
}
