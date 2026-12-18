# Explore Guam

Orbit Guam and Cocos Island using the 2020 NOAA terrain survey. Drag to rotate and tilt, or focus the map with Tab and use the arrow keys. Pinch, scroll or press + and − to zoom. Select **Barrigada Heights** on the map or use the fixed button to see the 500 m square and nearby street names. **Reset view** fits the island again. Choose **2D** for a lighter map and **Open 3D map** to return. The map opens in 2D if WebGL 2 is unavailable.

The viewer runs on this computer at `127.0.0.1`. It uses bundled assets, has no tracking or location access and contacts no outside service. The links in **Sources** open only on request.

The terrain uses EPSG:8693 horizontal coordinates and GUVD04 elevations in meters, at true vertical scale. The overview samples every 150 m. It smooths steep terrain and small coastal features. The scale bar in 3D estimates horizontal distance at the center of the screen. This model is unsuitable for navigation.

## Barrigada Heights street view (`p1.03`)

Select **Barrigada Heights** on the map, then **Walk N Sabana**. The street view loads on demand and walks true-scale NOAA ground at eye height among Census roads and plain USA Structures solids inside the 500 m sample. Use W/S or the up and down arrows to walk, the left and right arrows to turn, A/D to step sideways, R/F to look up and down, Shift to run and drag to look. Tap the arrows to step or turn, hold them to keep moving and drag the view to look around. **Reset** returns to the starting street, **Island**, Escape or browser Back returns to the whole island. Browser Forward reopens the walk at its start. Reload always starts at the island. Without WebGL 2 the card explains why and keeps the map. See [the street data notes](docs/DETAIL_DATA.md) for sources and processing.

## Prerequisites

- **Node.js 22.22.0** (pinned in `.node-version` and `.nvmrc`)

## Repeatable Install, Build, Launch & Exact Stop

```bash
# 1. Install dependencies
npm ci

# 2. Build the local production bundle into dist/
npm run build

# 3. Start the loopback-only local production server (127.0.0.1:4173)
npm run start:local
# Or choose a custom loopback port:
# PORT=4175 npm run start:local
```

When started, `scripts/serve-local.mjs` prints the exact loopback URL and PID:

```text
Explore Guam local build running at http://127.0.0.1:4173/
Loopback-only (127.0.0.1); PID <pid>. Stop with Ctrl+C or: kill <pid>
```

**Exact stop:** press `Ctrl+C` in the foreground terminal, or run `kill <pid>` using the exact PID printed at startup.

## Local Checks & Visitor Verification

```bash
# Fast local gate: TypeScript check, ESLint, Vitest unit tests, and production build
npm run check

# Install Chromium once before running the visitor checks
npx playwright install chromium

# Headless Playwright visitor checks (1280px desktop keyboard/pointer + 390px simulated touch)
npm run test:e2e

# Cold 3D overview at 10 Mbps and 100 ms latency, followed by a 30-frame drag
node scripts/measure-overview-perf.mjs
```

The tests and measurement script start temporary loopback servers on ports 4173 and 4183 respectively. Set `GUAM_TEST_PORT` to an unused port if necessary.

To regenerate paired evidence screenshots under `evidence/`:

```bash
CAPTURE_EVIDENCE=1 npm run test:e2e
```

## Data Provenance

See [docs/DATA_PROVENANCE.md](docs/DATA_PROVENANCE.md) and the in-app **Sources** dialog for input vintages, licenses, transformations, modeled-feature notices, and non-navigational disclaimers.
