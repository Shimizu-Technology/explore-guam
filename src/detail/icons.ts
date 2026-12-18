/**
 * Street view icons in the atlas icon style (20x20 viewBox, 1.75 px stroke). No emoji.
 */
const svg = (body: string, size = 18): string =>
  `<svg class="icon" viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const iconWalk = (): string =>
  svg('<circle cx="11" cy="3.6" r="1.6"/><path d="M8.2 18l2-5.2 2.6 2.4V18"/><path d="M10.2 12.8l.9-5.3-3 1.4-1.4 2.7"/><path d="M11.1 7.5l1.6 2.6 2.6.9"/>');

export const iconFly = (): string =>
  svg('<path d="M2.5 11.5L17.5 4.5 13 17l-3.2-4.2-7.3-1.3z"/><path d="M17.5 4.5L9.8 12.8"/>');

export const iconIsland = (): string =>
  svg('<path d="M3 13.5c2.2-1.4 3.7-5.6 6.2-7.1 1.7-1 3.5.4 4.6 2 1.2 1.7 2.3 3.6 3.2 5.1"/><path d="M2.5 16.5c1.6-.9 3-.9 4.6 0s3 .9 4.6 0 3-.9 4.6 0"/>');

export const iconArrowUp = (): string => svg('<path d="M10 16V4"/><path d="M5 9l5-5 5 5"/>', 22);
export const iconArrowDown = (): string => svg('<path d="M10 4v12"/><path d="M5 11l5 5 5-5"/>', 22);
export const iconClimb = (): string => svg('<path d="M5 12l5-5 5 5"/><path d="M5 17l5-5 5 5"/><path d="M4 3.5h12"/>', 22);
export const iconDescend = (): string => svg('<path d="M5 3l5 5 5-5"/><path d="M5 8l5 5 5-5"/><path d="M4 16.5h12"/>', 22);
export const iconDismiss = (): string => svg('<path d="M5 5l10 10"/><path d="M15 5L5 15"/>', 16);
export const iconTurnLeft = (): string => svg('<path d="M15.5 16v-5a4 4 0 0 0-4-4H4.5"/><path d="M8 3.5L4.5 7 8 10.5"/>', 22);
export const iconTurnRight = (): string => svg('<path d="M4.5 16v-5a4 4 0 0 1 4-4h7"/><path d="M12 3.5L15.5 7 12 10.5"/>', 22);
export const iconTurnAround = (): string =>
  svg('<path d="M6 16V8.5a4 4 0 0 1 8 0V12"/><path d="M10.8 9.2L14 12.4l3.2-3.2"/>', 22);
export const iconRun = (): string =>
  svg('<path d="M4 6.5h6M2.5 10h6M4 13.5h5"/><path d="M11.5 15.5l3.5-5.5-3-1.5 1-4 3.5 3.5"/>', 22);

/** North cue for street view: rotated by the page to keep pointing at grid north. */
export const compassSvg = (): string => `<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
    <circle cx="20" cy="20" r="18.5" fill="rgba(9,44,63,0.82)" stroke="rgba(169,222,236,0.45)"/>
    <g class="street-compass-needle">
      <path d="M20 10.5l4 10L20 18.4l-4 2.1L20 10.5z" fill="#f7f3e8"/>
      <path d="M20 33l-3.2-9.6 3.2 1.8 3.2-1.8L20 33z" fill="#8fd2df"/>
      <text x="20" y="9" text-anchor="middle" font-size="7" font-weight="700" fill="#ffd166" font-family="Georgia, serif">N</text>
    </g>
  </svg>`;
