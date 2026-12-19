# Explore Guam

Private local 3D island atlas and Barrigada Heights neighborhood explorer.

Open on the full 3D outline of Guam and Cocos Island using the 2020 NOAA terrain survey. Drag to rotate and tilt, or focus the map with Tab and use the arrow keys. Pinch, scroll or press `+` and `−` to zoom. Select **Barrigada Heights** on the map or use the persistent **Barrigada Heights** button to open the 500 m × 750 m neighborhood card, then choose **Walk Lirio**, **Walk N Sabana** or **Fly overhead** (two taps total from the loaded overview). **Reset view** fits the whole island again. Choose **2D** for a lighter map and **Open 3D map** to return. The map opens in 2D if WebGL 2 is unavailable.

The viewer runs locally on `127.0.0.1` only. All terrain, road, building and shoreline assets are bundled locally with zero outbound runtime requests, tracking, accounts, keys or location access. External links inside **Sources** open only when you choose to activate them.

The terrain uses EPSG:8693 horizontal coordinates and GUVD04 elevations in meters at true 1:1 vertical scale. The overview samples ground every 150 m, smoothing steep slopes and small coastal features. Its scale bar estimates horizontal distance at the screen center. This model is illustrative and unsuitable for navigation.

## Walking and flight in Barrigada Heights

- **Walk Lirio** starts at N Sabana facing south along the 475 m route to S Sabana.
- **Walk N Sabana:** Eye-height walking on 1 m bare-earth NOAA ground along Census roads (N Sabana Barrigada Drive, S Sabana Barrigada Drive, Route 16 / Army Drive including its split section, Carinoso, Lirio Avenue, Flores Rosa Loop) among illustrative low-rise buildings and tropical planting. Use `W`/`S` or `↑`/`↓` to walk, `←`/`→` or `Q`/`E` to turn, `A`/`D` to step sideways, `R`/`F` to look up and down, `Shift` to run, drag to look, or use the on-screen touch pad.
- **Fly overhead:** Switch between **Walk** and **Fly** in one tap, or enter directly from the area card. Use `Space` or `Page Up` to climb, `C` or `Page Down` to descend, or the on-screen **Climb** / **Descend** buttons. Switching back to **Walk** lands on the nearest safe street inside the sample with your heading preserved and explains any repositioning with a one-tap **Return to start** fallback.
- **Recovery:** **Reset** returns to the walking start for the entry you chose. **Fly overhead** uses the N Sabana start. **Island**, `Escape` or browser Back returns to the full Guam overview. Browser Forward reopens the original entry mode at its starting position. Reload always starts at the island.

## Detailed street preview

On compatible hardware, you can move through the standard view while the extra scenery loads. Append `?photoreal=0` to the local URL to keep the standard view. The detailed view estimates roofs and tree cover separately from the standard view. The 29 measured roof checks apply to the standard view. Generated facades, fences and vehicles are illustrative. Surface materials use [ambientCG](https://ambientcg.com/) scans under CC0.

The production build splits the finest foliage into 50 m tiles. Only nearby tiles load, and a missing tile leaves the middle level visible. The development renderer reads the full source file. For the production loading and fallback checks on a Metal-capable Mac, run `npm run build` followed by `GUAM_METAL=1 npm run test:e2e -- tests/e2e/detailed-street.spec.ts`.

## Prerequisites

- **Node.js 22.22.0** (pinned in `.node-version` and `.nvmrc`)

## Local Doctor, Build, Run & Exact Stop

```bash
# 1. Install dependencies (Node 22.22.0)
npm ci

# 2. Build the local production bundle into dist/
npm run build

# Doctor and browser tests require this one-time install. The viewer uses your own browser.
npx playwright install chromium

# 3. Verify local environment, bundled offline assets, build, and Chromium
npm run doctor

# 4. Start the loopback-only local production server (127.0.0.1:4173)
npm run start:local
# Or choose a custom loopback port:
# PORT=4175 npm run start:local
```

When started, `scripts/serve-local.mjs` prints the exact loopback URL and PID:

```text
Explore Guam local build running at http://127.0.0.1:4173/
Loopback-only (127.0.0.1); PID <pid>. Stop with Ctrl+C or: kill <pid>
```

**Exact stop:** press `Ctrl+C` in the foreground terminal, or run `kill <pid>` using the exact PID printed at startup. Do not use broad process kills.

## Local Checks & QA Verification

```bash
# Fast local gate: TypeScript check, ESLint, Vitest unit tests, and production build
npm run check

# Headless Playwright visitor checks (1280px desktop keyboard/pointer + 390px simulated touch)
npm run test:e2e
# To refresh the test screenshots and measurements in evidence/
CAPTURE_EVIDENCE=1 npm run test:e2e

# On macOS use Metal for focused integrated launch regressions (marker & persistent 2-tap entry, active
# Reset/Island transition interruptions, pad stability, disabled Fly fade, screen-reader keys)
GUAM_METAL=1 npx playwright test tests/e2e/integrated.spec.ts --project=desktop-chrome --project=mobile-touch

# Reproducible production verification: cold overview, cold Walk & Fly entry at
# 10 Mbps / 100 ms RTT, 30-second moving traversal per width, and renderer report
# Add --gpu on macOS to request ANGLE Metal hardware acceleration; add --capture to refresh evidence/
npm run verify:local -- --gpu  # macOS only. Omit --gpu elsewhere.

# Cold 3D overview check only (10 Mbps / 100 ms RTT + 30-frame orbit drag)
node scripts/measure-overview-perf.mjs
```

The browser tests and verification scripts start temporary loopback servers on `127.0.0.1` (`4173`, `4183`, `4187`). Set `GUAM_TEST_PORT` (or `--port` for `verify:local`) to use another free port. Simulated touch at `390 × 844` in headless Chromium is distinct from physical phone hardware; check the printed `gpu` / `accelerated` fields to distinguish hardware ANGLE Metal from SwiftShader software rendering.

See [evidence/p1-06-qa.md](evidence/p1-06-qa.md) for the integrated QA record, measurements, paired captures, and remaining human/hardware gates.

## Data Credits & Provenance

- **Guam Shoreline & Cocos Island:** U.S. Census Bureau, 2023 Cartographic Boundary (`cb_2023_us_state_500k`), Public Domain.
- **Place Names:** U.S. Geological Survey / U.S. Board on Geographic Names (GNIS Domestic Names, Guam).
- **Elevation & Lidar Bounds:** NOAA National Geodetic Survey / Office for Coastal Management, 2020 NOAA NGS Topobathy Lidar DEM (`InPort 64812`, tile `2020_260000e_1495000n`), Public Domain.
- **Road Network:** U.S. Census Bureau TIGERweb Transportation (Layer 6 secondary roads and Layer 8 local roads), Public Domain.
- **Building Footprints:** FEMA Geospatial Response Office & Oak Ridge National Laboratory (ORNL), USA Structures, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (exterior outlines only; heights, roofs, windows, vegetation and colors are illustrative).

See [docs/DATA_PROVENANCE.md](docs/DATA_PROVENANCE.md), [docs/DETAIL_DATA.md](docs/DETAIL_DATA.md), and the in-app **Sources** dialog for full vintages, transformations, modeled-feature notices, and non-navigational disclaimers.
