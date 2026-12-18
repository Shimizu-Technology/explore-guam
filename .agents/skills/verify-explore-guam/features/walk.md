# Walk a side street

## Sub-features
Slope, junctions, collision, input release and landscape resize.

## How to get to it (user POV)
Choose Walk N Sabana. Follow the hill to Carinoso and Lirio, turn down each and return. Go back to Route 16 and try both directions.

## Driving it with Playwright
Run `tests/e2e/walk.spec.ts` and the junction test in `tests/e2e/streetscape.spec.ts`. Follow the street label, elevation and compass on `street-view`. Require progress on both carriageways, a stop on release, visible limits and immediate retreat. Confirm a new frame and unchanged position after resize.

## Gotchas
Allow time for the long route under software graphics. Check `tests/unit/walkModel.test.ts` separately for continuous distance, all four edges and collisions.
