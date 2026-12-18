# Find Barrigada Heights

## Sub-features
Orbit, zoom, Reset view, marker and persistent selector.

## How to get to it (user POV)
Start on Guam. Rotate and zoom, reset, then open Barrigada Heights with the pin or the named button. Try Walk and Fly separately.

## Driving it with Playwright
Run `tests/e2e/island3d.spec.ts` and `tests/e2e/integrated.spec.ts`. Check Tab and Enter on the map. Compare the restored camera pose. Use both `target-barrigada-heights` and `select-barrigada-btn`. The second tap on `walk-btn` or `fly-btn` must reach the rendered street with the chosen mode. Reload restores the island.

## Gotchas
The pin can move offscreen while zooming. The persistent selector must still work. Record Leon's recognition separately from automated geography checks.
