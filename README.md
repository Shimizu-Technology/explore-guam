# Explore Guam · Private Local Atlas (`p1.01`)

Private, loopback-only local web build showing an accurate, true-scale EPSG:8693 static atlas of Guam with Barrigada Heights marked. Select Barrigada Heights for a closer map and the names of nearby streets. Reset view or Escape restores the island. This map is also the fallback for browsers without WebGL 2.

- **Local-only:** binds strictly to `127.0.0.1` (no LAN sharing, no remote assets, no outbound runtime network requests, no accounts, payments, telemetry, or location access).
- **True-scale EPSG:8693 frame:** all shoreline geometry, scale bars, and the Barrigada Heights 500 m sample bounds (`264000–264500 E`, `1492000–1492500 N`) share `NAD83(MA11) / UTM zone 55N` meters.
- **Modular lifecycle:** `src/state/mapSession.ts` manages the switch between island and neighborhood framing, `AbortController` cancellation, stale-response ignoring, retry, and graphics fallback so future Three.js 3D island overview and Barrigada Heights walk modules can attach independently.

## Barrigada Heights street view (`p1.03`)

Select Barrigada Heights on the map, then **Walk N Sabana**: two taps from the loaded island. The street view loads on demand and walks true-scale NOAA ground at eye height among Census roads and plain USA Structures solids inside the 500 m sample. Use W/S or the up and down arrows to walk, the left and right arrows to turn, A/D to step sideways, R/F to look up and down, Shift to run and drag to look. On touch, hold the on-screen arrows and drag the view. **Reset** returns to the starting street, **Island** (or Escape) returns to the whole island, and reloading always starts at the island. Without WebGL 2 the card explains why and keeps the map. Data details: [docs/DETAIL_DATA.md](docs/DETAIL_DATA.md).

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
```

To regenerate paired evidence screenshots under `evidence/`:

```bash
CAPTURE_EVIDENCE=1 npm run test:e2e
```

## Data Provenance

See [docs/DATA_PROVENANCE.md](docs/DATA_PROVENANCE.md) and the in-app **Sources** dialog for input vintages, licenses, transformations, modeled-feature notices, and non-navigational disclaimers.
