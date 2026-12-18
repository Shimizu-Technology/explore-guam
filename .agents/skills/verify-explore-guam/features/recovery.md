# Recover and inspect sources

## Sub-features
Limits, interruptions, data errors, graphics loss, source credits, focus and history.

## How to get to it (user POV)
Reach an edge, back away, reset and open Sources. Read the elevation date and modeled-feature notice. Close it and select Island. Also try Back, Forward and reload.

## Driving it with Playwright
Use `tests/e2e/walk-fallback.spec.ts`, `visitor.spec.ts`, `island3d.spec.ts`, `walk.spec.ts` and `integrated.spec.ts` in the same directory. Verify focus return and NOAA 2020, Census, ORNL and FEMA credits. Cancel during load and retry failed data. Reset and Island must interrupt active mode switches. With WebGL unavailable the atlas and Retry graphics remain usable.

## Gotchas
Keep external source links closed during offline checks. Forward reopens the original mode at its start. Reload always returns to the island.
