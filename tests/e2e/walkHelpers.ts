import fs from 'node:fs';
import path from 'node:path';
import { expect, type CDPSession, type Locator, type Page, type TestInfo } from '@playwright/test';

export const CAPTURE_EVIDENCE = process.env.CAPTURE_EVIDENCE === '1';
export const EVIDENCE_DIR = path.resolve(process.cwd(), 'evidence');

export const isTouch = (testInfo: TestInfo) => testInfo.project.name === 'mobile-touch';
export const suffix = (testInfo: TestInfo) => (isTouch(testInfo) ? 'mobile-390' : 'desktop-1280');

export async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-03-${name}-${suffix(testInfo)}.png`) });
}

/** Blocks anything that is not this loopback origin and records the attempt. */
export async function enforceLocalOnly(page: Page): Promise<string[]> {
  const blocked: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(url) || url.startsWith('data:') || url.startsWith('blob:')) {
      void route.fallback();
      return;
    }
    blocked.push(url);
    void route.abort('blockedbyclient');
  });
  return blocked;
}

export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

export async function activate(locator: Locator, testInfo: TestInfo, viaKeyboard = !isTouch(testInfo)): Promise<void> {
  if (isTouch(testInfo)) {
    await locator.tap();
  } else if (viaKeyboard) {
    await locator.focus();
    await locator.page().keyboard.press('Enter');
  } else {
    await locator.click();
  }
}

/** Selects Barrigada Heights on the map, then Walk: two taps from the loaded overview. */
export async function enterStreetView(page: Page, testInfo: TestInfo): Promise<Locator> {
  await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
  await activate(page.getByTestId('target-barrigada-heights'), testInfo);
  const walk = page.getByTestId('walk-btn');
  await expect(walk).toBeVisible();
  await activate(walk, testInfo);
  const street = page.getByTestId('street-view');
  await expect(street).toBeVisible();
  await expect(page.getByTestId('island-3d-canvas')).toHaveCount(0);
  return street;
}

export async function waitReady(page: Page): Promise<Locator> {
  const street = page.getByTestId('street-view');
  await expect(street).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(street).toHaveAttribute('data-rendered', 'true');
  return street;
}

// Reset, pause and reduced-motion switches can publish mode synchronously.
// The camera and eye height are updated together in the next frame.
export async function waitModeSettled(page: Page, expectedMode: 'walk' | 'fly'): Promise<void> {
  const street = page.getByTestId('street-view');
  await expect(street).toHaveAttribute('data-mode', expectedMode);
  await expect(street).toHaveAttribute('data-transition', '', { timeout: 5_000 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

export interface Pose {
  e: number;
  n: number;
  heading: number;
  pitch: number;
  ground: number;
  eye: number;
  road: string;
  roadLabel: string;
  limit: string;
}

export async function pose(page: Page): Promise<Pose> {
  // This is a hot path during long holds. Read all HUD fields in one
  // browser call, without resolving a remote element handle for every frame.
  return page.evaluate(() => {
    const views = document.querySelectorAll<HTMLElement>('[data-testid="street-view"]');
    if (views.length !== 1) throw new Error(`Expected one street view, found ${views.length}`);
    const d = views[0]!.dataset;
    return {
      e: Number(d.e), n: Number(d.n), heading: Number(d.heading), pitch: Number(d.pitch),
      ground: Number(d.ground), eye: Number(d.eye), road: d.road ?? '', roadLabel: d.roadLabel ?? '', limit: d.limit ?? '',
    };
  });
}

/** Waits until the pose stops changing (motion has stopped). */
export async function settled(page: Page): Promise<Pose> {
  let last = await pose(page);
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(250);
    const next = await pose(page);
    if (next.e === last.e && next.n === last.n && next.heading === last.heading && next.pitch === last.pitch) return next;
    last = next;
  }
  throw new Error('Street view kept moving');
}

/** Real touch input through the DevTools protocol (simulated touch, not physical hardware). */
export class Touch {
  private constructor(private readonly cdp: CDPSession) {}

  static async on(page: Page): Promise<Touch> {
    return new Touch(await page.context().newCDPSession(page));
  }

  async start(x: number, y: number, id = 0): Promise<void> {
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id }] });
  }

  async move(x: number, y: number, id = 0): Promise<void> {
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id }] });
  }

  async end(): Promise<void> {
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  async cancel(): Promise<void> {
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  }
}

export async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Holds a movement control (key on desktop, pad button by touch on the phone) until `until` is true. */
export async function holdUntil(
  page: Page,
  testInfo: TestInfo,
  control: { key: string; pad: string },
  until: (p: Pose) => boolean,
  timeoutMs = 30_000,
): Promise<Pose> {
  let touch: Touch | null = null;
  if (isTouch(testInfo)) {
    touch = await Touch.on(page);
    const { x, y } = await centre(page.locator(`.pad-btn[data-move="${control.pad}"]`));
    await touch.start(x, y);
  } else {
    await page.keyboard.down(control.key);
  }
  const started = Date.now();
  try {
    for (;;) {
      const p = await pose(page);
      if (until(p)) return p;
      if (Date.now() - started > timeoutMs) throw new Error(`Timed out holding ${control.key}: ${JSON.stringify(p)}`);
      await page.waitForTimeout(30);
    }
  } finally {
    if (touch) await touch.end();
    else await page.keyboard.up(control.key);
  }
}
