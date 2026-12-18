import { PerspectiveCamera } from 'three';
import { createSharedWebGLRenderer, epsg8693ToLocal } from '../graphics/threeRenderer';
import { rendererName } from '../graphics/webgl2';
import { buildStreetScene } from './streetScene';
import type { DetailDataset } from './types';
import { idleInput, WALK_SPEED_MPS, WalkModel, type Edge, type WalkInput } from './walkModel';

export interface StreetHud {
  readonly software: boolean;
  readonly layer: HTMLElement;
  readonly location: HTMLElement;
  readonly compass: HTMLElement;
  readonly limit: HTMLElement;
  readonly pad: HTMLElement;
  readonly onContextLost: () => void;
}

export interface StreetViewHandle {
  reset(): void;
  setPaused(paused: boolean): void;
  dispose(): void;
}

export interface StreetViewModule {
  createStreetView(viewport: HTMLElement, dataset: DetailDataset, hud: StreetHud): StreetViewHandle;
}

const EDGE_LABEL: Record<Edge, string> = { north: 'north', south: 'south', east: 'east', west: 'west' };
const DRAG_DEG_PER_PX = 0.22;
const MAX_DT = 0.25;
const PAD_TAP_STEP_M = 2;
const PAD_TAP_TURN_DEG = 15;
const LIMIT_HOLD_MS = 1600;
const JUNCTION_RADIUS_M = 12;

function capture(el: Element, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Synthetic or already-released pointers cannot be captured; input still works.
  }
}

function compassWord(heading: number): string {
  const words = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  return words[Math.round(heading / 45) % 8]!;
}

/**
 * Walking view: one WebGL 2 renderer, keyboard, pointer and touch input, and the
 * HUD bindings. Movement stops on release, blur, hidden tabs and pointer cancel.
 */
export function createStreetView(viewport: HTMLElement, dataset: DetailDataset, hud: StreetHud): StreetViewHandle {
  const handle = createSharedWebGLRenderer(viewport, {
    view: 'street',
    antialias: !hud.software,
    maxPixelRatio: hud.software ? 1 : 1.5,
    // Static sun shadows: the shadow map renders once per scene (see streetScene).
    shadows: true,
    onContextLost: hud.onContextLost,
  });
  if (!handle) throw new Error('Street view needs WebGL 2.');
  const { renderer, canvas } = handle;
  hud.layer.dataset.gpuMode = hud.software ? 'software' : 'hardware';
  hud.layer.dataset.gpu = rendererName(renderer.getContext());

  let street: ReturnType<typeof buildStreetScene>;
  try {
    // Software graphics and touch devices get the lighter planting and shadow map.
    const lite = hud.software || (window.matchMedia?.('(pointer: coarse)').matches ?? false);
    street = buildStreetScene(dataset, { quality: lite ? 'lite' : 'full' });
  } catch (error) {
    handle.dispose();
    throw error;
  }
  const walk = new WalkModel(dataset);
  const { origin } = dataset.manifest;
  const frame = { originE: origin.e, originN: origin.n };
  const camera = new PerspectiveCamera(62, 1, 0.1, 3000);
  camera.rotation.order = 'YXZ';

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const keys = new Set<string>();
  const padInput = idleInput();
  const padHeld = new Map<number, { move: string; btn: HTMLElement; sampled: boolean }>();
  let padRun = false;
  let paused = false;
  let dirty = true;
  let raf = 0;
  let last = performance.now();
  let lastLimitAt = 0;
  let lastLimitEdges = '';
  let disposed = false;
  let dragging: { id: number; x: number; y: number } | null = null;
  let lastAttrs = '';

  const resize = () => {
    const w = viewport.clientWidth || 1;
    const h = viewport.clientHeight || 1;
    handle.resize(w, h);
    camera.aspect = w / h;
    // Portrait screens get a wider vertical view so the street stays readable.
    camera.fov = w < h ? 72 : 62;
    camera.updateProjectionMatrix();
    dirty = true;
  };
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(viewport);
  resize();

  const syncCamera = () => {
    const pose = walk.getPose();
    const [x, y, z] = epsg8693ToLocal(pose.e, pose.n, walk.eyeHeight(), frame);
    camera.position.set(x, y, z);
    camera.rotation.set((pose.pitch * Math.PI) / 180, (-pose.heading * Math.PI) / 180, 0);
    street.sky.position.set(x, 0, z);
  };

  const showLimit = (edges: readonly Edge[], now: number) => {
    if (edges.length) {
      lastLimitAt = now;
      const key = edges.join(',');
      if (key !== lastLimitEdges) {
        lastLimitEdges = key;
        hud.limit.textContent = `Edge of the Barrigada Heights sample (${edges.map((e) => EDGE_LABEL[e]).join(' and ')}). Turn back to keep exploring.`;
        hud.limit.classList.add('street-limit--on');
        hud.layer.dataset.limit = key;
      }
    } else if (lastLimitEdges && now - lastLimitAt > LIMIT_HOLD_MS) {
      lastLimitEdges = '';
      hud.limit.classList.remove('street-limit--on');
      hud.limit.textContent = '';
      hud.layer.dataset.limit = '';
    }
  };

  const needle = hud.compass.querySelector<SVGGElement>('.street-compass-needle');
  let wasMoving = false;
  const syncHud = (moving: boolean) => {
    const pose = walk.getPose();
    const road = walk.nearestRoad();
    const junction = dataset.manifest.junctions.find((j) => Math.hypot(j.e - pose.e, j.n - pose.n) < JUNCTION_RADIUS_M);
    const label = junction ? junction.label : road ? road.label : 'Between streets';
    if (hud.location.textContent !== label) hud.location.textContent = label;
    needle?.setAttribute('transform', `rotate(${(-pose.heading).toFixed(1)} 20 20)`);
    const facing = `Facing ${compassWord(pose.heading)}, ${Math.round(pose.heading)} degrees from north`;
    if (hud.compass.getAttribute('aria-label') !== facing) hud.compass.setAttribute('aria-label', facing);
    const ground = walk.groundAt(pose.e, pose.n);
    const attrs = [pose.e.toFixed(2), pose.n.toFixed(2), pose.heading.toFixed(1), pose.pitch.toFixed(1), ground.toFixed(2), moving ? '1' : '0', road?.id ?? ''].join('|');
    if (attrs !== lastAttrs) {
      lastAttrs = attrs;
      const d = hud.layer.dataset;
      d.e = pose.e.toFixed(2);
      d.n = pose.n.toFixed(2);
      d.heading = pose.heading.toFixed(1);
      d.pitch = pose.pitch.toFixed(1);
      d.ground = ground.toFixed(2);
      d.eye = walk.eyeHeight().toFixed(2);
      d.moving = moving ? 'true' : 'false';
      d.road = road?.id ?? '';
      d.roadLabel = label;
    }
  };

  const readInput = (): WalkInput => {
    const k = (...names: string[]) => names.some((n) => keys.has(n));
    return {
      forward: (k('KeyW', 'ArrowUp') ? 1 : 0) - (k('KeyS', 'ArrowDown') ? 1 : 0) + padInput.forward,
      strafe: (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0),
      turn: (k('ArrowRight', 'KeyE') ? 1 : 0) - (k('ArrowLeft', 'KeyQ') ? 1 : 0) + padInput.turn,
      look: (k('KeyR', 'PageUp') ? 1 : 0) - (k('KeyF', 'PageDown') ? 1 : 0),
      run: k('ShiftLeft', 'ShiftRight') || padRun,
    };
  };

  const stopAll = () => {
    keys.clear();
    Object.assign(padInput, idleInput());
    dragging = null;
    for (const { btn } of padHeld.values()) btn.classList.remove('pad-btn--held');
    padHeld.clear();
    dirty = true;
  };

  const frameLoop = (now: number) => {
    if (disposed) return;
    raf = requestAnimationFrame(frameLoop);
    const dt = Math.min(MAX_DT, Math.max(0, (now - last) / 1000));
    last = now;
    let moving = false;
    if (!paused) {
      for (const held of padHeld.values()) held.sampled = true;
      const input = readInput();
      if (input.forward || input.strafe || input.turn || input.look) {
        const result = walk.step(input, dt);
        moving = result.moved > 0 || !!input.turn || !!input.look;
        showLimit(result.limits, now);
        dirty = true;
      } else {
        showLimit([], now);
      }
    }
    // Include the final stopped state, then skip street lookups while idle.
    if (dirty || moving !== wasMoving) syncHud(moving);
    wasMoving = moving;
    if (!dirty) return;
    dirty = false;
    syncCamera();
    renderer.render(street.scene, camera);
  };

  // Keyboard: active while the street view is shown and Sources is closed.
  const MOVEMENT_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'ShiftLeft', 'ShiftRight']);
  const onKeyDown = (event: KeyboardEvent) => {
    if (paused || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!MOVEMENT_KEYS.has(event.code)) return;
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (event.code.startsWith('Arrow') || event.code.startsWith('Page')) event.preventDefault();
    keys.add(event.code);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    keys.delete(event.code);
  };
  const onVisibility = () => {
    if (document.hidden) stopAll();
  };

  // Pointer and touch drag on the view to look around (no pointer lock).
  const onPointerDown = (event: PointerEvent) => {
    if (paused || event.button > 0) return;
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY };
    capture(canvas, event.pointerId);
    viewport.focus({ preventScroll: true });
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!dragging || dragging.id !== event.pointerId) return;
    const dx = event.clientX - dragging.x;
    const dy = event.clientY - dragging.y;
    dragging.x = event.clientX;
    dragging.y = event.clientY;
    // Drag the scene: moving right turns left, like holding the view.
    walk.look(-dx * DRAG_DEG_PER_PX, dy * DRAG_DEG_PER_PX);
    dirty = true;
  };
  const onPointerEnd = (event: PointerEvent) => {
    if (dragging?.id === event.pointerId) dragging = null;
  };

  // On-screen pad: hold to move, a click or Enter takes one step.
  // Each held pad button remembers its pointer, so a second finger dragging to look
  // can lift without stopping the walk.
  const applyPad = () => {
    const moves = new Set([...padHeld.values()].map((h) => h.move));
    padInput.forward = (moves.has('forward') ? 1 : 0) - (moves.has('back') ? 1 : 0);
    padInput.turn = (moves.has('turn-right') ? 1 : 0) - (moves.has('turn-left') ? 1 : 0);
  };
  const releasePointer = (event: PointerEvent) => {
    const held = padHeld.get(event.pointerId);
    if (!held) return;
    padHeld.delete(event.pointerId);
    // A fast tap can start and end between two rendered frames.
    if (!held.sampled && event.type === 'pointerup') stepOnce(held.move);
    if (![...padHeld.values()].some((h) => h.btn === held.btn)) held.btn.classList.remove('pad-btn--held');
    applyPad();
  };
  const stepOnce = (move: string) => {
    if (move === 'forward' || move === 'back') {
      const step = walk.step({ ...idleInput(), forward: move === 'forward' ? 1 : -1 }, PAD_TAP_STEP_M / WALK_SPEED_MPS);
      showLimit(step.limits, performance.now());
    } else if (move === 'turn-left' || move === 'turn-right') {
      walk.look(move === 'turn-left' ? -PAD_TAP_TURN_DEG : PAD_TAP_TURN_DEG, 0);
    }
    dirty = true;
  };
  const padButtons = [...hud.pad.querySelectorAll<HTMLButtonElement>('.pad-btn')];
  const padCleanups: (() => void)[] = [];
  for (const btn of padButtons) {
    const move = btn.dataset.move!;
    const holdable = move === 'forward' || move === 'back' || move === 'turn-left' || move === 'turn-right';
    const down = (event: PointerEvent) => {
      if (paused || !holdable || event.button !== 0) return;
      event.preventDefault();
      capture(btn, event.pointerId);
      padHeld.set(event.pointerId, { move, btn, sampled: false });
      btn.classList.add('pad-btn--held');
      applyPad();
    };
    const click = (event: MouseEvent) => {
      if (paused) return;
      if (holdable) {
        // Pointer movement is handled on press/release. Keyboard clicks have no click count.
        if (event.detail === 0) stepOnce(move);
        return;
      }
      if (move === 'turn-around') walk.look(180, 0);
      else if (move === 'run') {
        padRun = !padRun;
        btn.setAttribute('aria-pressed', String(padRun));
      }
      dirty = true;
    };
    const context = (event: Event) => event.preventDefault();
    btn.addEventListener('pointerdown', down);
    btn.addEventListener('click', click);
    btn.addEventListener('contextmenu', context);
    padCleanups.push(() => {
      btn.removeEventListener('pointerdown', down);
      btn.removeEventListener('click', click);
      btn.removeEventListener('contextmenu', context);
      btn.classList.remove('pad-btn--held');
      if (btn.dataset.move === 'run') btn.setAttribute('aria-pressed', 'false');
    });
  }
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerup', releasePointer, true);
  document.addEventListener('pointercancel', releasePointer, true);
  window.addEventListener('blur', stopAll);
  document.addEventListener('visibilitychange', onVisibility);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerEnd);
  canvas.addEventListener('pointercancel', onPointerEnd);
  canvas.addEventListener('lostpointercapture', onPointerEnd);
  if (!reducedMotion) canvas.classList.add('street-canvas--fade');

  syncHud(false);
  syncCamera();
  renderer.render(street.scene, camera);
  hud.layer.dataset.rendered = 'true';
  raf = requestAnimationFrame(frameLoop);

  return {
    reset() {
      stopAll();
      padRun = false;
      hud.pad.querySelector('[data-move="run"]')?.setAttribute('aria-pressed', 'false');
      walk.reset();
      showLimit([], Infinity);
      dirty = true;
    },
    setPaused(next: boolean) {
      paused = next;
      if (next) stopAll();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      stopAll();
      resizeObserver.disconnect();
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerup', releasePointer, true);
      document.removeEventListener('pointercancel', releasePointer, true);
      window.removeEventListener('blur', stopAll);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const fn of padCleanups) fn();
      padRun = false;
      street.dispose();
      handle.dispose();
      hud.limit.classList.remove('street-limit--on');
      hud.limit.textContent = '';
      const d = hud.layer.dataset;
      for (const key of ['gpu', 'gpuMode', 'e', 'n', 'heading', 'pitch', 'ground', 'eye', 'moving', 'road', 'roadLabel', 'limit', 'rendered']) delete d[key];
    },
  };
}
