export interface WebGL2ProbeResult {
  readonly available: boolean;
  readonly reason: string;
}

/**
 * Checks whether the current browser environment can create a WebGL 2 context.
 * Always cleans up the temporary probe context so GPU resources are not leaked.
 */
export function detectWebGL2Support(): WebGL2ProbeResult {
  if (typeof document === 'undefined') {
    return {
      available: false,
      reason: 'Browser document is unavailable for WebGL 2 detection.',
    };
  }

  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      failIfMajorPerformanceCaveat: false,
    });
    if (!gl) {
      return {
        available: false,
        reason: 'Your browser couldn’t start WebGL 2.',
      };
    }

    const loseExt = gl.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();

    return {
      available: true,
      reason: 'WebGL 2 graphics support detected.',
    };
  } catch {
    return {
      available: false,
      reason: 'Your browser couldn’t start WebGL 2.',
    };
  }
}
