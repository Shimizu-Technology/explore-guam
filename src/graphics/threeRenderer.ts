import * as THREE from 'three';

export interface LocalOrigin {
  readonly originE: number;
  readonly originN: number;
}

/**
 * Converts EPSG:8693 true-scale meters + ground elevation (meters) into Three.js
 * right-handed local coordinates:
 *   x = easting - originE   (+X is East)
 *   y = elevationMeters     (+Y is Up, true vertical scale, no exaggeration)
 *   z = originN - northing  (-Z is North)
 */
export function epsg8693ToLocal(
  easting: number,
  northing: number,
  elevationMeters: number,
  origin: LocalOrigin,
): readonly [x: number, y: number, z: number] {
  return [easting - origin.originE, elevationMeters, origin.originN - northing];
}

export function localToEpsg8693(
  x: number,
  z: number,
  origin: LocalOrigin,
): readonly [easting: number, northing: number] {
  return [x + origin.originE, origin.originN - z];
}

export interface SharedRendererOptions {
  readonly view?: 'island' | 'street';
  readonly antialias?: boolean;
  readonly maxPixelRatio?: number;
  readonly shadows?: boolean;
  readonly onContextLost?: (reason: string) => void;
}

export interface SharedRendererHandle {
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  resize(width: number, height: number): void;
  dispose(): void;
}

/**
 * Creates a single local WebGL 2 Three.js renderer mounted in `container`.
 * Returns `null` if WebGL 2 cannot be initialized so the caller can deterministically
 * fall back to the static 2D atlas.
 */
export function createSharedWebGLRenderer(
  container: HTMLElement,
  options: SharedRendererOptions = {},
): SharedRendererHandle | null {
  if (typeof document === 'undefined') {
    return null;
  }

  const canvas = document.createElement('canvas');
  const street = options.view === 'street';
  canvas.className = street ? 'street-canvas' : 'island-canvas';
  canvas.dataset.testid = street ? 'street-canvas' : 'island-3d-canvas';

  let context: WebGL2RenderingContext | null = null;
  try {
    context = canvas.getContext('webgl2', {
      antialias: options.antialias ?? true,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: false,
      preserveDrawingBuffer: false,
    });
  } catch {
    return null;
  }

  if (!context) {
    return null;
  }

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      context,
      antialias: options.antialias ?? true,
      alpha: false,
      powerPreference: 'high-performance',
    });
  } catch {
    const loseExt = context.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
    return null;
  }

  const maxPixelRatio = options.maxPixelRatio ?? 2;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  if (!street) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
  }

  if (options.shadows ?? true) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  let disposed = false;

  const handleContextLost = (event: Event) => {
    event.preventDefault();
    if (disposed) {
      return;
    }
    options.onContextLost?.('Your browser lost the 3D WebGL 2 graphics context.');
  };

  canvas.addEventListener('webglcontextlost', handleContextLost, false);
  container.appendChild(canvas);

  const initialWidth = Math.max(container.clientWidth, 1);
  const initialHeight = Math.max(container.clientHeight, 1);
  renderer.setSize(initialWidth, initialHeight, false);

  return {
    renderer,
    canvas,
    resize(width: number, height: number): void {
      if (disposed) {
        return;
      }
      const w = Math.max(Math.floor(width), 1);
      const h = Math.max(Math.floor(height), 1);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
      renderer.setSize(w, h, false);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      canvas.removeEventListener('webglcontextlost', handleContextLost, false);
      renderer.dispose();
      const loseExt = context?.getExtension('WEBGL_lose_context');
      loseExt?.loseContext();
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
    },
  };
}
