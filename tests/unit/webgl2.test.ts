import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectWebGL2Support } from '../../src/graphics/webgl2';

describe('WebGL 2 renderer selection', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)))', true],
    ['llvmpipe (LLVM 18.1)', true],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)', false],
  ] as const)('recognizes %s and releases the temporary context', (name, software) => {
    const loseContext = vi.fn();
    const probe = {
      getExtension: (key: string) => key === 'WEBGL_debug_renderer_info'
        ? { UNMASKED_RENDERER_WEBGL: 37446 } : { loseContext },
      getParameter: (key: number) => key === 37446 ? name : 'unknown',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(probe as unknown as WebGL2RenderingContext);
    expect(detectWebGL2Support()).toMatchObject({ available: true, software });
    expect(loseContext).toHaveBeenCalledOnce();
  });
});
