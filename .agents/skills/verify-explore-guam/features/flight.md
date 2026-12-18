# Fly and land

## Sub-features
Direct flight, takeoff from walking, altitude limits, safe landing and heading.

## How to get to it (user POV)
Choose Fly overhead from the area card or Fly while walking. Climb, turn, descend and select Walk above a roof.

## Driving it with Playwright
Run `tests/e2e/flight.spec.ts`. Compare heading before and after landing. Expect a nearby street and a repositioning notice. Check that `street-limit` appears at the ceiling and descent works immediately. Check the keyboard climb after a pointer click.

## Gotchas
Space activates a focused button. Use the viewport for climb. The ceiling is 250 m above the elevation datum. The HUD shows height above local ground.
