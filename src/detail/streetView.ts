import { PerspectiveCamera } from 'three';
import { createSharedWebGLRenderer, epsg8693ToLocal } from '../graphics/threeRenderer';
import { rendererName } from '../graphics/webgl2';
import type { StreetEntryChoice } from '../state/mapSession';
import { escapeHtml } from '../ui/escapeHtml';
import {
  FLIGHT_CLIMB_MPS,
  FLIGHT_SPEED_MPS,
  FlightModel,
  idleFlightInput,
  sampleModeTransition,
  type FlightPose,
  type FlightInput,
  type FlightLimit,
  type LandingTarget,
} from './flightModel';
import { iconFly, iconWalk } from './icons';
import {
  describeLocalModelLocation,
  localModelErrorMessage,
  parseAndBuildLocalModel,
  validateLocalModelFileSize,
  type LocalModelResult,
} from './localModel';
import { createLocalModelSceneController } from './localModelScene';
import { attachPhotoreal, type PhotorealLayer } from './photoreal';
import { buildStreetScene } from './streetScene';
import type { DetailDataset } from './types';
import {
  idleInput,
  resolveStreetStart,
  WALK_SPEED_MPS,
  WalkModel,
  type Edge,
} from './walkModel';

export type DetailMode = 'walk' | 'fly';

export interface StreetHud {
  readonly entry?: StreetEntryChoice;
  readonly software: boolean;
  readonly layer: HTMLElement;
  readonly modeBadge: HTMLElement;
  readonly walkBtn: HTMLButtonElement;
  readonly flyBtn: HTMLButtonElement;
  readonly location: HTMLElement;
  readonly compass: HTMLElement;
  readonly limit: HTMLElement;
  readonly notice: HTMLElement;
  readonly noticeText: HTMLElement;
  readonly pad: HTMLElement;
  readonly altitude: HTMLElement;
  readonly onContextLost: () => void;
}

export interface StreetViewHandle {
  reset(): void;
  setMode(mode: DetailMode): void;
  dismissNotice(): void;
  setPaused(paused: boolean): void;
  checkLocalModelFileSize(size: number): string | null;
  applyLocalModel(rawBytes: ArrayBuffer | Uint8Array): LocalModelResult;
  removeLocalModel(): boolean;
  hasLocalModel(): boolean;
  localModelLocation(): string | null;
  dispose(): void;
}

export interface StreetViewModule {
  createStreetView(viewport: HTMLElement, dataset: DetailDataset, hud: StreetHud): StreetViewHandle;
}

interface ModeTransition {
  readonly obstructed?: boolean;
  readonly kind: 'to-fly' | 'to-walk';
  readonly from: FlightPose;
  readonly to: FlightPose;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly landing?: LandingTarget;
}

const EDGE_LABEL: Record<Edge, string> = { north: 'north', south: 'south', east: 'east', west: 'west' };
const DRAG_DEG_PER_PX = 0.22;
const MAX_DT = 0.25;
const PAD_TAP_STEP_M = 2;
const PAD_TAP_FLY_M = 6;
const PAD_TAP_ALT_M = 4;
const PAD_TAP_TURN_DEG = 15;
const LIMIT_HOLD_MS = 1600;
const JUNCTION_RADIUS_M = 12;
const MODE_TRANSITION_MS = 450;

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

function isEdge(limit: FlightLimit): limit is Edge {
  return limit === 'north' || limit === 'south' || limit === 'east' || limit === 'west';
}

function formatLimitMessage(limits: readonly FlightLimit[], ceiling: number): string {
  const edges = limits.filter(isEdge);
  const hasCeiling = limits.includes('ceiling');
  if (edges.length && hasCeiling) {
    return `Edge of the Barrigada Heights sample (${edges.map((e) => EDGE_LABEL[e]).join(' and ')}) and flight ceiling reached. Move back or descend.`;
  }
  if (edges.length) {
    return `Edge of the Barrigada Heights sample (${edges.map((e) => EDGE_LABEL[e]).join(' and ')}). Turn back to keep exploring.`;
  }
  if (hasCeiling) {
    return `Flight ceiling reached: ${Math.round(ceiling)} m above sea level. The height beside the street name is above the ground. Descend to keep exploring.`;
  }
  if (limits.includes('roof')) {
    return 'Minimum safe height above rooftops. Climb or move over a street to descend.';
  }
  if (limits.includes('canopy')) {
    return 'Minimum safe height above tree canopy. Climb or move over a street to descend.';
  }
  if (limits.includes('ground')) {
    return 'Minimum safe height above ground and plantings. Switch to Walk to land on a street.';
  }
  return '';
}

function formatLandingNotice(landing: LandingTarget): string {
  const dist = Math.max(1, Math.round(landing.distance));
  if (landing.reason === 'building') {
    return `Moved ${dist} m from a rooftop to ${landing.roadLabel}, keeping your heading.`;
  }
  if (landing.reason === 'edge') {
    return `Moved ${dist} m inside the edge of the modelled area to ${landing.roadLabel}, keeping your heading.`;
  }
  if (landing.reason === 'fallback') {
    return `Returned to ${landing.roadLabel} to land safely, keeping your heading.`;
  }
  return `Moved ${dist} m to the nearest safe street (${landing.roadLabel}), keeping your heading.`;
}

/**
 * Walking and flight view: one WebGL 2 renderer, keyboard, pointer and touch input,
 * mode transitions, and the HUD bindings. Movement stops on release, blur, hidden
 * tabs and pointer cancel.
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
  // Software graphics fall back to plain vertex-coloured surfaces without
  // textures or leaf clusters; touch hardware keeps lite colour textures;
  // desktop GPUs get full relief and bark textures.
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const quality = hud.software ? 'software' : coarse ? 'lite' : 'full';
  try {
    street = buildStreetScene(dataset, { quality });
  } catch (error) {
    handle.dispose();
    throw error;
  }
  const entry = hud.entry ?? 'walk';
  const localModels = createLocalModelSceneController(street.scene);
  hud.layer.dataset.localModel = 'none';
  const entryStart = resolveStreetStart(dataset, entry);
  const walk = new WalkModel(dataset, entryStart);
  const flight = new FlightModel(dataset, entryStart);
  hud.layer.dataset.entry = entry;
  const { origin } = dataset.manifest;
  const frame = { originE: origin.e, originN: origin.n };
  const camera = new PerspectiveCamera(62, 1, 0.1, 3000);
  camera.rotation.order = 'YXZ';

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const keys = new Set<string>();
  const padInput = idleFlightInput();
  const padHeld = new Map<number, { move: string; btn: HTMLElement; sampled: boolean }>();
  let mode: DetailMode = 'walk';
  let transition: ModeTransition | null = null;
  let padRun = false;
  let paused = false;
  let dirty = true;
  let raf = 0;
  let last = performance.now();
  let lastLimitAt = 0;
  let lastLimitKey = '';
  let disposed = false;
  let dragging: { id: number; x: number; y: number } | null = null;
  let lastAttrs = '';
  let lastLocationKey = '';
  let activeLocalModelBuildingIndex: number | null = null;

  // Photoreal layer (lidar foliage, PBR surfaces, physical sky, GTAO): on by default on every
  // hardware GPU (phones get the lite tier); `?photoreal=0` turns it off.
  const photorealParam = new URLSearchParams(window.location.search).get('photoreal');
  const wantPhotoreal = !hud.software && photorealParam !== '0';
  let photoreal: PhotorealLayer | null = null;
  const sceneryAbort = new AbortController();
  const draw = () => {
    if (photoreal) photoreal.render(camera);
    else renderer.render(street.scene, camera);
  };

  const resize = () => {
    const w = viewport.clientWidth || 1;
    const h = viewport.clientHeight || 1;
    handle.resize(w, h);
    photoreal?.resize(w, h, renderer.getPixelRatio());
    camera.aspect = w / h;
    // Portrait screens get a wider vertical view so the street stays readable.
    camera.fov = w < h ? 72 : 62;
    camera.updateProjectionMatrix();
    dirty = true;
  };
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(viewport);
  resize();

  const cameraFrame = (now: number) => {
    if (transition) {
      return sampleModeTransition(transition.from, transition.to, (now - transition.startedAt) / transition.durationMs, transition.obstructed);
    }
    const pose = mode === 'fly' ? flight.getPose() : { ...walk.getPose(), alt: walk.eyeHeight() };
    return { pose, opacity: 1 };
  };

  const syncModeUi = () => {
    hud.layer.dataset.mode = mode;
    hud.layer.dataset.transition = transition?.kind ?? '';
    hud.layer.dataset.ceiling = flight.ceiling.toFixed(1);
    hud.walkBtn.setAttribute('aria-pressed', String(mode === 'walk'));
    hud.flyBtn.setAttribute('aria-pressed', String(mode === 'fly'));
    if (transition?.landing?.repositioned) hud.flyBtn.setAttribute('aria-disabled', 'true');
    else hud.flyBtn.removeAttribute('aria-disabled');
    hud.altitude.hidden = mode !== 'fly';
    hud.modeBadge.innerHTML = mode === 'fly' ? `${iconFly()}<span>Flying</span>` : `${iconWalk()}<span>Walking</span>`;
    const fwdBtn = hud.pad.querySelector<HTMLButtonElement>('[data-move="forward"]');
    const backBtn = hud.pad.querySelector<HTMLButtonElement>('[data-move="back"]');
    const runBtn = hud.pad.querySelector<HTMLButtonElement>('[data-move="run"]');
    if (fwdBtn) fwdBtn.setAttribute('aria-label', mode === 'fly' ? 'Fly forward' : 'Walk forward');
    if (backBtn) backBtn.setAttribute('aria-label', mode === 'fly' ? 'Fly back' : 'Walk back');
    if (runBtn) runBtn.setAttribute('aria-label', mode === 'fly' ? 'Fast flight' : 'Run');
  };

  const dismissNotice = () => {
    hud.notice.hidden = true;
    hud.noticeText.textContent = '';
    hud.layer.dataset.repositioned = 'false';
  };

  const applyLanding = (target: LandingTarget) => {
    const landing = flight.completeLanding(walk, target);
    if (landing.repositioned) {
      hud.noticeText.textContent = formatLandingNotice(landing);
      hud.notice.hidden = false;
      hud.layer.dataset.repositioned = 'true';
    } else {
      dismissNotice();
    }
  };

  const syncCamera = (now: number) => {
    const { pose, opacity } = cameraFrame(now);
    canvas.style.opacity = opacity === 1 ? '' : String(opacity);
    const [x, y, z] = epsg8693ToLocal(pose.e, pose.n, pose.alt, frame);
    camera.position.set(x, y, z);
    camera.rotation.set((pose.pitch * Math.PI) / 180, (-pose.heading * Math.PI) / 180, 0);
    street.sky.position.set(x, 0, z);
  };

  const showLimit = (limits: readonly FlightLimit[], now: number) => {
    if (limits.length) {
      lastLimitAt = now;
      const limitTag = limits.join(',');
      // Keyed on the limits only: the live height belongs to the location label, so
      // the announced message doesn't repeat every metre while holding at the ceiling.
      if (limitTag !== lastLimitKey) {
        lastLimitKey = limitTag;
        hud.limit.textContent = formatLimitMessage(limits, flight.ceiling);
        hud.limit.classList.add('street-limit--on');
        hud.layer.dataset.limit = limitTag;
      }
    } else if (lastLimitKey && now - lastLimitAt > LIMIT_HOLD_MS) {
      lastLimitKey = '';
      hud.limit.classList.remove('street-limit--on');
      hud.limit.textContent = '';
      hud.layer.dataset.limit = '';
    }
  };

  const needle = hud.compass.querySelector<SVGGElement>('.street-compass-needle');
  const northLabel = needle?.querySelector('text');
  let wasMoving = false;
  const syncHud = (moving: boolean, now: number) => {
    const { pose } = cameraFrame(now);
    const ground = walk.groundAt(pose.e, pose.n);
    const agl = pose.alt - ground;
    const roadRadius = mode === 'fly' || (transition?.kind === 'to-walk' && agl > 3) ? 12 : 6;
    const road = walk.nearestRoadAt(pose.e, pose.n, roadRadius);
    const junction = dataset.manifest.junctions.find((j) => Math.hypot(j.e - pose.e, j.n - pose.n) < JUNCTION_RADIUS_M);
    const baseLabel = junction ? junction.label : road ? road.label : 'Between streets';
    const roadText = mode === 'fly' && baseLabel === 'Between streets' ? 'Barrigada Heights' : baseLabel;
    const heightText = mode === 'fly' ? ` · ${Math.max(0, Math.round(agl))} m above ground` : '';
    const locationKey = `${mode}|${roadText}${heightText}`;
    if (locationKey !== lastLocationKey) {
      lastLocationKey = locationKey;
      if (mode === 'fly') {
        hud.location.innerHTML = `<span class="street-location-road">${escapeHtml(roadText)}</span><span class="street-location-height">${escapeHtml(heightText)}</span>`;
      } else {
        hud.location.textContent = roadText;
      }
    }
    needle?.setAttribute('transform', `rotate(${(-pose.heading).toFixed(1)} 20 20)`);
    northLabel?.setAttribute('transform', `rotate(${pose.heading.toFixed(1)} 20 8)`);
    const facing = `Facing ${compassWord(pose.heading)}, ${Math.round(pose.heading)} degrees from north`;
    if (hud.compass.getAttribute('aria-label') !== facing) hud.compass.setAttribute('aria-label', facing);
    const transKey = transition?.kind ?? '';
    const attrs = [
      mode,
      transKey,
      pose.e.toFixed(2),
      pose.n.toFixed(2),
      pose.alt.toFixed(2),
      pose.heading.toFixed(1),
      pose.pitch.toFixed(1),
      ground.toFixed(2),
      moving ? '1' : '0',
      road?.id ?? '',
    ].join('|');
    if (attrs !== lastAttrs) {
      lastAttrs = attrs;
      const d = hud.layer.dataset;
      d.mode = mode;
      d.transition = transKey;
      d.e = pose.e.toFixed(2);
      d.n = pose.n.toFixed(2);
      d.heading = pose.heading.toFixed(1);
      d.pitch = pose.pitch.toFixed(1);
      d.ground = ground.toFixed(2);
      d.eye = pose.alt.toFixed(2);
      d.altitude = pose.alt.toFixed(2);
      d.agl = agl.toFixed(2);
      d.ceiling = flight.ceiling.toFixed(1);
      d.moving = moving ? 'true' : 'false';
      d.road = road?.id ?? '';
      d.roadLabel = baseLabel;
    }
  };

  const readInput = (): FlightInput => {
    const k = (...names: string[]) => names.some((n) => keys.has(n));
    const flying = mode === 'fly';
    const up = k('PageUp');
    const down = k('PageDown');
    return {
      forward: (k('KeyW', 'ArrowUp') ? 1 : 0) - (k('KeyS', 'ArrowDown') ? 1 : 0) + padInput.forward,
      strafe: (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0),
      turn: (k('ArrowRight', 'KeyE') ? 1 : 0) - (k('ArrowLeft', 'KeyQ') ? 1 : 0) + padInput.turn,
      look: Number(k('KeyR') || (!flying && up)) - Number(k('KeyF') || (!flying && down)),
      run: k('ShiftLeft', 'ShiftRight') || padRun,
      ascend: flying ? Number(k('Space') || up) - Number(k('KeyC') || down) + padInput.ascend : 0,
    };
  };

  const stopAll = () => {
    keys.clear();
    Object.assign(padInput, idleFlightInput());
    dragging = null;
    for (const { btn } of padHeld.values()) btn.classList.remove('pad-btn--held');
    padHeld.clear();
    dirty = true;
  };

  const setMode = (next: DetailMode) => {
    // Finish a sideways landing before allowing another lift. Reset and Island
    // can still interrupt it, and a direct vertical switch can reverse in place.
    if (disposed || paused || next === mode || transition?.landing?.repositioned) return;
    stopAll();
    showLimit([], Infinity);
    const now = performance.now();
    const from = cameraFrame(now).pose;
    if (next === 'fly') {
      dismissNotice();
      const target = flight.takeoffFrom(
        { e: from.e, n: from.n, heading: from.heading, pitch: from.pitch },
        from.alt,
      );
      mode = 'fly';
      transition = reducedMotion
        ? null
        : { kind: 'to-fly', from, to: target, startedAt: now, durationMs: MODE_TRANSITION_MS,
            obstructed: flight.hasCanopyAt(from.e, from.n) };
    } else {
      const landing = flight.planLanding(walk, from);
      mode = 'walk';
      if (reducedMotion) {
        transition = null;
        applyLanding(landing);
      } else {
        transition = {
          kind: 'to-walk',
          from,
          to: { e: landing.e, n: landing.n, alt: landing.eye, heading: landing.heading, pitch: landing.pitch },
          startedAt: now,
          durationMs: MODE_TRANSITION_MS,
          landing,
        };
      }
    }
    syncModeUi();
    dirty = true;
  };

  const finishTransition = () => {
    if (!transition) return;
    const { landing } = transition;
    transition = null;
    if (landing) applyLanding(landing);
    hud.flyBtn.removeAttribute('aria-disabled');
    hud.layer.dataset.transition = '';
    dirty = true;
  };

  const frameLoop = (now: number) => {
    if (disposed) return;
    raf = requestAnimationFrame(frameLoop);
    const dt = Math.min(MAX_DT, Math.max(0, (now - last) / 1000));
    last = now;
    let moving = false;
    if (!paused) {
      if (transition) {
        moving = true;
        dirty = true;
        if (now - transition.startedAt >= transition.durationMs) {
          finishTransition();
          moving = false;
        }
      } else {
        for (const held of padHeld.values()) held.sampled = true;
        const input = readInput();
        if (mode === 'fly') {
          if (input.forward || input.strafe || input.turn || input.look || input.ascend) {
            const result = flight.step(input, dt);
            moving = result.moved > 0 || !!input.turn || !!input.look;
            showLimit(result.limits, now);
            dirty = true;
          } else {
            showLimit([], now);
          }
        } else if (input.forward || input.strafe || input.turn || input.look) {
          const result = walk.step(input, dt);
          moving = result.moved > 0 || !!input.turn || !!input.look;
          showLimit(result.limits, now);
          dirty = true;
        } else {
          showLimit([], now);
        }
      }
    }
    // Include the final stopped state, then skip street lookups while idle.
    if (dirty || moving !== wasMoving) syncHud(moving, now);
    wasMoving = moving;
    if (!dirty) return;
    dirty = false;
    syncCamera(now);
    draw();
  };

  // Keyboard: active while the street view is shown and Sources is closed.
  const MOVEMENT_KEYS = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'KeyC',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown',
    'ShiftLeft', 'ShiftRight', 'Space',
  ]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (paused || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!MOVEMENT_KEYS.has(event.code)) return;
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (event.code === 'Space') {
      // Never hijack Space from focused buttons; climb only in Fly mode.
      if (mode !== 'fly' || target?.tagName === 'BUTTON') return;
      event.preventDefault();
    } else if (event.code.startsWith('Arrow') || event.code.startsWith('Page')) {
      event.preventDefault();
    }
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
    if (!dragging || dragging.id !== event.pointerId || transition) return;
    const dx = event.clientX - dragging.x;
    const dy = event.clientY - dragging.y;
    dragging.x = event.clientX;
    dragging.y = event.clientY;
    // Drag the scene: moving right turns left, like holding the view.
    if (mode === 'fly') flight.look(-dx * DRAG_DEG_PER_PX, dy * DRAG_DEG_PER_PX);
    else walk.look(-dx * DRAG_DEG_PER_PX, dy * DRAG_DEG_PER_PX);
    dirty = true;
  };
  const onPointerEnd = (event: PointerEvent) => {
    if (dragging?.id === event.pointerId) dragging = null;
  };

  // On-screen pad & altitude controls: hold to move, a click or Enter takes one step.
  // Each held button remembers its pointer, so a second finger dragging to look
  // can lift without stopping movement.
  const applyPad = () => {
    const moves = new Set([...padHeld.values()].map((h) => h.move));
    padInput.forward = (moves.has('forward') ? 1 : 0) - (moves.has('back') ? 1 : 0);
    padInput.turn = (moves.has('turn-right') ? 1 : 0) - (moves.has('turn-left') ? 1 : 0);
    padInput.ascend = (moves.has('ascend') ? 1 : 0) - (moves.has('descend') ? 1 : 0);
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
    if (transition) return;
    if (mode === 'fly') {
      if (move === 'forward' || move === 'back') {
        const step = flight.step(
          { ...idleFlightInput(), forward: move === 'forward' ? 1 : -1 },
          PAD_TAP_FLY_M / FLIGHT_SPEED_MPS,
        );
        showLimit(step.limits, performance.now());
      } else if (move === 'ascend' || move === 'descend') {
        const step = flight.step(
          { ...idleFlightInput(), ascend: move === 'ascend' ? 1 : -1 },
          PAD_TAP_ALT_M / FLIGHT_CLIMB_MPS,
        );
        showLimit(step.limits, performance.now());
      } else if (move === 'turn-left' || move === 'turn-right') {
        flight.look(move === 'turn-left' ? -PAD_TAP_TURN_DEG : PAD_TAP_TURN_DEG, 0);
      }
    } else if (move === 'forward' || move === 'back') {
      const step = walk.step({ ...idleInput(), forward: move === 'forward' ? 1 : -1 }, PAD_TAP_STEP_M / WALK_SPEED_MPS);
      showLimit(step.limits, performance.now());
    } else if (move === 'turn-left' || move === 'turn-right') {
      walk.look(move === 'turn-left' ? -PAD_TAP_TURN_DEG : PAD_TAP_TURN_DEG, 0);
    }
    dirty = true;
  };
  const controlButtons = [
    ...hud.pad.querySelectorAll<HTMLButtonElement>('.pad-btn'),
    ...hud.altitude.querySelectorAll<HTMLButtonElement>('.alt-btn'),
  ];
  const padCleanups: (() => void)[] = [];
  for (const btn of controlButtons) {
    const move = btn.dataset.move!;
    const holdable = move === 'forward' || move === 'back' || move === 'turn-left' || move === 'turn-right'
      || move === 'ascend' || move === 'descend';
    let pointerPress = false;
    const down = (event: PointerEvent) => {
      if (paused || event.button !== 0) return;
      pointerPress = true;
      if (holdable) {
        event.preventDefault();
        capture(btn, event.pointerId);
        padHeld.set(event.pointerId, { move, btn, sampled: false });
        btn.classList.add('pad-btn--held');
        applyPad();
      } else if (event.pointerType === 'mouse') {
        // Keep keyboard focus off pointer-clicked buttons so Space still climbs in Fly mode.
        event.preventDefault();
      }
      if (
        document.activeElement instanceof HTMLElement &&
        hud.layer.contains(document.activeElement) &&
        document.activeElement !== viewport
      ) {
        viewport.focus({ preventScroll: true });
      }
    };
    const click = (event: MouseEvent) => {
      const fromPointer = event.detail > 0 || pointerPress;
      pointerPress = false;
      if (paused) return;
      if (holdable) {
        // Pointer movement is handled on press/release. Keyboard clicks have no click count.
        if (!fromPointer) stepOnce(move);
        return;
      }
      if (move === 'turn-around') {
        if (transition) return;
        if (mode === 'fly') flight.look(180, 0);
        else walk.look(180, 0);
      } else if (move === 'run') {
        padRun = !padRun;
        btn.setAttribute('aria-pressed', String(padRun));
      }
      if (fromPointer) viewport.focus({ preventScroll: true });
      dirty = true;
    };
    const keydown = () => { pointerPress = false; };
    const blur = () => { pointerPress = false; };
    const context = (event: Event) => event.preventDefault();
    btn.addEventListener('pointerdown', down);
    btn.addEventListener('click', click);
    btn.addEventListener('keydown', keydown);
    btn.addEventListener('blur', blur);
    btn.addEventListener('contextmenu', context);
    padCleanups.push(() => {
      btn.removeEventListener('pointerdown', down);
      btn.removeEventListener('click', click);
      btn.removeEventListener('keydown', keydown);
      btn.removeEventListener('blur', blur);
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

  dismissNotice();
  syncModeUi();
  const initialNow = performance.now();
  syncHud(false, initialNow);
  syncCamera(initialNow);
  draw();
  hud.layer.dataset.rendered = 'true';
  if (wantPhotoreal) {
    hud.layer.dataset.photoreal = 'loading';
    const loadingMessage = 'Adding trees, textures and lighting…';
    hud.noticeText.textContent = loadingMessage;
    hud.notice.hidden = false;
    void attachPhotoreal(street.scene, renderer, dataset, {
      lite: quality !== 'full',
      signal: sceneryAbort.signal,
      walker: () => walk.getPose(),
      onInvalidate: () => { dirty = true; },
    }).then(
      (layer) => {
        if (disposed) {
          layer.dispose();
          return;
        }
        localModels.registerHouseBatches(layer.houseBatches);
        walk.addBarriers(layer.barriers);
        photoreal = layer;
        hud.layer.dataset.photoreal = 'on';
        if (hud.noticeText.textContent === loadingMessage) dismissNotice();
        resize();
      },
      (error: unknown) => {
        if (disposed) return;
        console.warn('Photoreal layer failed; keeping the standard street scene.', error);
        hud.layer.dataset.photoreal = 'failed';
        sceneryAbort.abort();
        hud.noticeText.textContent = 'Extra scenery unavailable. You can still walk and fly.';
        hud.notice.hidden = false;
        dirty = true;
      },
    );
  }
  raf = requestAnimationFrame(frameLoop);

  return {
    reset() {
      stopAll();
      transition = null;
      mode = 'walk';
      padRun = false;
      hud.pad.querySelector('[data-move="run"]')?.setAttribute('aria-pressed', 'false');
      walk.reset();
      dismissNotice();
      showLimit([], Infinity);
      syncModeUi();
      dirty = true;
    },
    setMode,
    dismissNotice,
    setPaused(next: boolean) {
      paused = next;
      if (next) {
        stopAll();
        finishTransition();
      }
    },
    checkLocalModelFileSize(size: number): string | null {
      const code = validateLocalModelFileSize(size);
      return code ? localModelErrorMessage(code) : null;
    },
    applyLocalModel(rawBytes: ArrayBuffer | Uint8Array): LocalModelResult {
      if (disposed) {
        return { ok: false, code: 'read-failed', message: localModelErrorMessage('read-failed') };
      }
      const now = performance.now();
      const { pose } = cameraFrame(now);
      const result = parseAndBuildLocalModel(rawBytes, {
        dataset,
        plants: street.plants,
        canopyTrunks: street.canopyTrunks,
        cameraPose: { e: pose.e, n: pose.n, alt: pose.alt },
      });
      if (!result.ok) return result;
      localModels.apply(result.model);
      photoreal?.invalidateLighting();
      activeLocalModelBuildingIndex = result.model.buildingIndex;
      hud.layer.dataset.localModel = 'active';
      renderer.shadowMap.needsUpdate = true;
      dirty = false;
      syncCamera(now);
      draw();
      return result;
    },
    removeLocalModel(): boolean {
      if (disposed) return false;
      const removed = localModels.remove();
      activeLocalModelBuildingIndex = null;
      hud.layer.dataset.localModel = 'none';
      if (removed) {
        photoreal?.invalidateLighting();
        const now = performance.now();
        renderer.shadowMap.needsUpdate = true;
        dirty = false;
        syncCamera(now);
        draw();
      }
      return removed;
    },
    hasLocalModel(): boolean {
      return !disposed && localModels.isActive();
    },
    localModelLocation(): string | null {
      if (disposed || !localModels.isActive() || activeLocalModelBuildingIndex === null) return null;
      const building = dataset.manifest.buildings[activeLocalModelBuildingIndex];
      if (!building) return null;
      const { pose } = cameraFrame(performance.now());
      return describeLocalModelLocation(building.ring, pose);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      activeLocalModelBuildingIndex = null;
      cancelAnimationFrame(raf);
      transition = null;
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
      sceneryAbort.abort();
      localModels.dispose();
      photoreal?.dispose();
      photoreal = null;
      street.dispose();
      handle.dispose();
      dismissNotice();
      hud.limit.classList.remove('street-limit--on');
      hud.limit.textContent = '';
      hud.altitude.hidden = true;
      hud.walkBtn.setAttribute('aria-pressed', 'true');
      hud.flyBtn.setAttribute('aria-pressed', 'false');
      hud.flyBtn.removeAttribute('aria-disabled');
      hud.modeBadge.innerHTML = `${iconWalk()}<span>Walking</span>`;
      const d = hud.layer.dataset;
      for (const key of [
        'entry', 'gpu', 'gpuMode', 'mode', 'transition', 'e', 'n', 'heading', 'pitch',
        'ground', 'eye', 'altitude', 'agl', 'ceiling', 'moving', 'road', 'roadLabel',
        'limit', 'repositioned', 'rendered', 'localModel', 'photoreal',
      ]) delete d[key];
      d.mode = 'walk';
    },
  };
}
