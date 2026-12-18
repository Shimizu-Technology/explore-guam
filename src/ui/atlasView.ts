import { escapeHtml } from './escapeHtml';
import type { ActiveViewId } from '../state/mapSession';
import type { CoordinatePair, GuamMapDataset } from '../data/types';
import { createAtlasProjection, type AtlasProjection } from '../geo/epsg8693';

const VIEWBOX_WIDTH = 920;
const VIEWBOX_HEIGHT = 1060;
const CAPTION_WIDTH = 162;
const TAP_SIZE = 44;
const CAPTION_MARGIN = 12;
const BELOW_PIN_Y = 29;

function ringToSvgPath(ring: readonly CoordinatePair[], projection: AtlasProjection): string {
  if (ring.length === 0) {
    return '';
  }
  const commands = ring.map((pt, index) => {
    const [x, y] = projection.project(pt);
    const prefix = index === 0 ? 'M' : 'L';
    return `${prefix}${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return `${commands.join(' ')} Z`;
}

export interface RenderedAtlas {
  readonly svgMarkup: string;
  readonly scaleBarWidthRatio: number;
}

/**
 * Renders a full-bleed, true-scale EPSG:8693 SVG atlas of Guam with:
 * - Pacific bathymetric shelf contours
 * - Subtle EPSG:8693 coordinate graticule
 * - Accurate U.S. Census 2023 Guam & Cocos Island shorelines
 * - Contextual orientation landmarks
 * - Interactive, keyboard-focusable Barrigada Heights pilot target (500 m × 750 m area)
 */
export function renderGuamAtlasSvg(
  dataset: GuamMapDataset,
  view: ActiveViewId,
): RenderedAtlas {
  const isSelected = view === 'detail';
  const [east, north] = dataset.pilotTarget.center;
  // Keep the adjacent bays in view and reserve room below for the street card.
  const bounds = isSelected
    ? { minE: east - 12000, maxE: east + 12000, minN: north - 17500, maxN: north + 9500 }
    : dataset.bounds;
  const projection = createAtlasProjection(bounds, VIEWBOX_WIDTH, VIEWBOX_HEIGHT, 0.12);

  const allIslandPaths = dataset.islands
    .map((island) => ({
      id: island.id,
      name: island.name,
      d: ringToSvgPath(island.ring, projection),
    }))
    .filter((item) => item.d.length > 0);

  // Graticule grid lines at clean 10 km EPSG:8693 intervals
  const eastingLines: string[] = [];
  for (let e = 240000; e <= 280000; e += 10000) {
    const [x] = projection.project([e, dataset.bounds.maxN]);
    eastingLines.push(
      `<line class="graticule-line" x1="${x.toFixed(1)}" y1="28" x2="${x.toFixed(1)}" y2="${VIEWBOX_HEIGHT - 28}" />` +
        `<text class="graticule-label" x="${(x + 4).toFixed(1)}" y="44">${e / 1000}E</text>`,
    );
  }

  const northingLines: string[] = [];
  for (let n = 1465000; n <= 1510000; n += 15000) {
    const [, y] = projection.project([dataset.bounds.minE, n]);
    northingLines.push(
      `<line class="graticule-line" x1="28" y1="${y.toFixed(1)}" x2="${VIEWBOX_WIDTH - 28}" y2="${y.toFixed(1)}" />` +
        `<text class="graticule-label" x="34" y="${(y - 6).toFixed(1)}">${n / 1000}N</text>`,
    );
  }

  // Pilot target: Barrigada Heights (264000–264500 E, 1491750–1492500 N)
  const target = dataset.pilotTarget;
  const [tx, ty] = projection.project(target.center);
  const [tileMinX, tileMaxY] = projection.project([target.bounds.minE, target.bounds.minN]);
  const [tileMaxX, tileMinY] = projection.project([target.bounds.maxE, target.bounds.maxN]);
  const tileW = Math.max(tileMaxX - tileMinX, 8);
  const tileH = Math.max(tileMaxY - tileMinY, 8);


  // Contextual orientation landmarks
  const landmarkMarkup = dataset.landmarks
    .map((lm) => {
      const [lx, ly] = projection.project(lm.epsg8693);
      const isWater = lm.kind === 'water';
      const onLeft = lm.id === 'apra-harbor' || lm.id === 'hagatna';
      const offsetX = onLeft ? -12 : 11;
      const anchor = onLeft ? 'end' : 'start';
      const offsetY = lm.id === 'tumon-bay' ? -8 : 4;
      return `<g class="landmark" data-landmark="${escapeHtml(lm.id)}">
        ${isWater ? '' : `<circle class="landmark-dot" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3.2" />`}
        <text class="landmark-label ${isWater ? 'landmark-label--water' : ''}" x="${(lx + offsetX).toFixed(1)}" y="${(ly + offsetY).toFixed(1)}" text-anchor="${anchor}">${escapeHtml(lm.name)}</text>
      </g>`;
    })
    .join('\n');

  // Scale bar: 10 km in EPSG:8693 meters
  const scaleBarKm = 10;
  const scaleUnits = projection.metersToUnits(scaleBarKm * 1000);
  const scaleBarWidthRatio = scaleUnits / VIEWBOX_WIDTH;

  const svgMarkup = `<svg
    class="atlas-svg"
    viewBox="0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}"
    preserveAspectRatio="xMidYMid meet"
    role="group"
    aria-label="${isSelected
      ? 'Barrigada Heights and the surrounding coast of Guam'
      : 'Guam and Cocos Island with Barrigada Heights marked'}"
    data-testid="guam-atlas-svg"
    data-view="${view}"
    data-crs="${escapeHtml(dataset.crs)}"
  >
    <defs>
      <linearGradient id="guamLandGradient" x1="18%" y1="12%" x2="84%" y2="90%">
        <stop offset="0%" stop-color="#83a868" />
        <stop offset="48%" stop-color="#588055" />
        <stop offset="100%" stop-color="#35573c" />
      </linearGradient>
      <filter id="landShadow" x="-15%" y="-15%" width="130%" height="130%">
        <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#051c29" flood-opacity="0.44" />
      </filter>
    </defs>

    <!-- Subtle EPSG:8693 coordinate graticule -->
    <g aria-hidden="true">
      ${eastingLines.join('\n')}
      ${northingLines.join('\n')}
    </g>

    <!-- Ocean region labels -->
    <g aria-hidden="true" opacity="${isSelected ? 0 : 1}">
      <text class="sea-label" x="84" y="250" transform="rotate(-14 84 250)">PHILIPPINE SEA</text>
      <text class="sea-label" x="620" y="830" transform="rotate(-14 620 830)">PACIFIC OCEAN</text>
    </g>

    <!-- Illustrative uniform-offset bathymetric shelf contours echoing Guam & Cocos Island -->
    <g aria-hidden="true">
      ${allIslandPaths
        .map(
          (island) => `
        <path class="bathymetry-outer" d="${island.d}" />
        <path class="bathymetry-mid" d="${island.d}" />
        <path class="bathymetry-shoal" d="${island.d}" />
      `,
        )
        .join('\n')}
    </g>

    <!-- Guam & Cocos Island true-scale shorelines (U.S. Census 2023, EPSG:8693) -->
    <g filter="url(#landShadow)" data-testid="guam-shoreline-layer">
      ${allIslandPaths
        .map(
          (island) => `
        <path class="guam-coast-sand" d="${island.d}" />
        <path class="guam-land" data-island="${escapeHtml(island.id)}" d="${island.d}" />
      `,
        )
        .join('\n')}
    </g>

    <!-- Contextual island landmarks -->
    <g aria-hidden="true">
      ${landmarkMarkup}
    </g>

    <!-- Barrigada Heights 500 m × 750 m pilot target (keyboard & pointer/touch interactive) -->
    <g
      class="pilot-target-group"
      role="button"
      tabindex="0"
      aria-label="Barrigada Heights — 500 by 750 meter neighborhood sample"
      aria-pressed="${isSelected ? 'true' : 'false'}"
      data-testid="target-barrigada-heights"
      data-selected="${isSelected ? 'true' : 'false'}"
    >
      <rect
        class="pilot-tile-footprint"
        x="${(tx - tileW / 2).toFixed(1)}"
        y="${(ty - tileH / 2).toFixed(1)}"
        width="${tileW.toFixed(1)}"
        height="${tileH.toFixed(1)}"
      />
      <g transform="translate(${tx} ${ty})">
        <g class="pilot-symbol">
          <rect class="pilot-target-hit" x="-22" y="-22" width="44" height="44" />
          <line class="pilot-leader" x1="0" y1="0" x2="32" y2="0" />
          <circle class="pilot-pulse-ring" r="13" />
          <circle class="pilot-beacon-outer" r="8" />
          <circle class="pilot-beacon-core" r="3.5" />
          <g class="pilot-caption">
            <rect class="pilot-callout-bg" width="${CAPTION_WIDTH}" height="${TAP_SIZE}" rx="12" />
            <text class="pilot-callout-title" text-anchor="middle" x="${CAPTION_WIDTH / 2}" y="27">${escapeHtml(target.name)}</text>
          </g>
        </g>
      </g>
    </g>
  </svg>`;

  return {
    svgMarkup,
    scaleBarWidthRatio,
  };
}

// Keep the label legible and the touch area constant as the map scales.
export function sizeAtlasSymbols(svg: SVGSVGElement, scaleBarRatio: number): number {
  const viewport = svg.getBoundingClientRect();
  const { width, height } = viewport;
  const scale = Math.min(width / VIEWBOX_WIDTH, height / VIEWBOX_HEIGHT);
  if (!scale) return 0;
  // A zoomed map may cut through a label at the edge of the screen.
  for (const label of svg.querySelectorAll<SVGGElement>('.landmark')) {
    const box = label.getBoundingClientRect();
    const clipped = box.left < viewport.left || box.right > viewport.right ||
      box.top < viewport.top || box.bottom > viewport.bottom;
    label.setAttribute('visibility', clipped ? 'hidden' : 'visible');
  }
  const symbol = svg.querySelector<SVGGElement>('.pilot-symbol')!;
  symbol.setAttribute('transform', `scale(${1 / scale})`);
  const origin = symbol.getScreenCTM();
  const space = origin ? viewport.right - origin.e : width / 2;
  const x = Math.min(32, Math.floor(space) - CAPTION_WIDTH - CAPTION_MARGIN);
  const below = x < 18;
  // The gap between the pin and its label is part of the same button.
  const hit = symbol.querySelector('.pilot-target-hit')!;
  const left = Math.min(-TAP_SIZE / 2, x);
  const top = below ? BELOW_PIN_Y : -TAP_SIZE / 2;
  hit.setAttribute('x', String(left));
  hit.setAttribute('width', String(x + CAPTION_WIDTH - left));
  hit.setAttribute('height', String(top + TAP_SIZE * 1.5));
  symbol.querySelector('.pilot-caption')!.setAttribute('transform',
    `translate(${x} ${top})`);
  const leader = symbol.querySelector('.pilot-leader')!;
  leader.setAttribute('x2', String(below ? Math.max(0, x + 28) : x));
  leader.setAttribute('y2', String(below ? top : 0));
  return scale * VIEWBOX_WIDTH * scaleBarRatio;
}
