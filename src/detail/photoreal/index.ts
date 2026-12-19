import {
  AgXToneMapping,
  Color,
  DepthTexture,
  DirectionalLight,
  FloatType,
  FogExp2,
  HalfFloatType,
  HemisphereLight,
  AmbientLight,
  Mesh,
  PMREMGenerator,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Material,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { PerspectiveCamera as PerspectiveCameraCtor } from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { loadLeafAtlas, loadPbr, loadPhotorealData, type PbrSet, type TextureName } from './assets';
import { buildFoliage, buildTrunks, type FoliageLayer, type Frame } from './foliage';
import { buildingMaterial, groundMaterial, worldMaterial } from './surfaces';

/** Direction toward the sun: east-southeast, ~52° up (scene x east, y up, z south). */
export const PR_SUN_DIR = new Vector3(0.6, 0.79, 0.15).normalize();

export interface PhotorealLayer {
  /** Renders one frame through the HDR pipeline. */
  render(camera: PerspectiveCamera): void;
  resize(width: number, height: number, pixelRatio: number): void;
  readonly ready: Promise<void>;
  dispose(): void;
}

export interface PhotorealOptions {
  readonly onInvalidate?: () => void;
  readonly signal?: AbortSignal;
  /** Debug: render straight to the canvas without the HDR post chain. */
  readonly direct?: boolean;
  /** Debug: lighting overrides (envI, sunI, exposure, ao, fog). */
  readonly tune?: Readonly<Record<string, number>>;
}

/**
 * Upgrades a built street scene in place: lidar foliage and trunks replace the procedural
 * planting, PBR materials replace flat colours, and frames render through a physically based
 * sky, image-based light, a camera-following sun shadow, GTAO and AgX tone mapping.
 */
export function attachPhotoreal(scene: Scene, renderer: WebGLRenderer, frame: Frame, opts: PhotorealOptions = {}): PhotorealLayer {
  const tune = (k: string, d: number) => opts.tune?.[k] ?? d;
  const disposables: { dispose(): void }[] = [];
  const replaced = new Map<Mesh, Material | Material[]>();

  // --- light: physical sky, image-based light, sun ------------------------------------
  for (const name of ['vegetation', 'measured-canopy-group', 'sky']) {
    const o = scene.getObjectByName(name);
    if (o) o.visible = false;
  }
  scene.traverse((o) => {
    if (o instanceof HemisphereLight || o instanceof AmbientLight) o.visible = false;
  });
  const sky = new Sky();
  sky.name = 'photoreal-sky';
  sky.scale.setScalar(2400);
  sky.frustumCulled = false;
  const u = sky.material.uniforms;
  u.turbidity!.value = 4.2;
  u.rayleigh!.value = 1.35;
  u.mieCoefficient!.value = 0.0045;
  u.mieDirectionalG!.value = 0.82;
  u.sunPosition!.value.copy(PR_SUN_DIR).multiplyScalar(1000);
  scene.add(sky);
  scene.background = null;
  const haze = new Color('#b9c9d6');
  scene.fog = new FogExp2(haze.getHex(), tune('fog', 0.00125));

  const pmrem = new PMREMGenerator(renderer);
  const envScene = new Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  Object.assign(envSky.material.uniforms.sunPosition!.value, PR_SUN_DIR.clone().multiplyScalar(1000));
  for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG'] as const) {
    envSky.material.uniforms[k]!.value = u[k]!.value;
  }
  envScene.add(envSky);
  // Ground bounce: a warm green lower hemisphere so shadowed sides pick up the yards.
  const envRt = pmrem.fromScene(envScene, 0.02, 0.1, 1000);
  scene.environment = envRt.texture;
  scene.environmentIntensity = tune('envI', 0.07);
  disposables.push(envRt, pmrem, envSky.geometry, envSky.material);

  const sun = scene.getObjectByName('sun') as DirectionalLight | undefined;
  if (sun) {
    sun.color.set('#fff3e0');
    sun.intensity = tune('sunI', 3.2);
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    sun.shadow.radius = 2;
  }

  // --- render targets and post --------------------------------------------------------
  const size = renderer.getDrawingBufferSize(new Vector2());
  const sceneRt = new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType, samples: 4 });
  sceneRt.depthTexture = new DepthTexture(size.x, size.y, FloatType);
  const postRt = new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType });
  const gtao = new GTAOPass(scene, new PerspectiveCameraCtor(62, size.x / size.y, 0.1, 3000), size.x, size.y, { depthTexture: sceneRt.depthTexture });
  gtao.output = GTAOPass.OUTPUT.Default;
  gtao.blendIntensity = tune('ao', 0.9);
  gtao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.5, thickness: 2.0, scale: 1.0, samples: 16, distanceFallOff: 1.0 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
  const output = new OutputPass();
  renderer.toneMapping = AgXToneMapping;
  renderer.toneMappingExposure = tune('exposure', 1.0);
  disposables.push(sceneRt, postRt, gtao, output);

  const shadowCentre = new Vector3(Infinity, 0, 0);
  // --- content ------------------------------------------------------------------------
  let foliage: FoliageLayer | null = null;
  const swap = (name: string, mat: Material) => {
    scene.traverse((o) => {
      if (o instanceof Mesh && o.name === name) {
        if (!replaced.has(o)) replaced.set(o, o.material);
        o.material = mat;
      }
    });
  };
  const names: TextureName[] = ['grass', 'grass2', 'litter', 'dirt', 'concrete', 'moss', 'asphalt', 'plaster', 'roof', 'bark'];
  const ready = (async () => {
    const [data, atlas, ...sets] = await Promise.all([
      loadPhotorealData(opts.signal),
      loadLeafAtlas(),
      ...names.map((n) => loadPbr(n)),
    ]);
    const t = Object.fromEntries(names.map((n, i) => [n, sets[i]!])) as Record<TextureName, PbrSet>;
    const ground = groundMaterial(frame, data.cover, t);
    const outside = worldMaterial(t.litter, { scale: 3, vertexColors: true, key: 'outside', tint: '#b7c2a0' });
    const asphalt = worldMaterial(t.asphalt, { scale: 3.2, tint: '#8c8c88', roughness: 1, key: 'asphalt', normalStrength: 0.8 });
    const kerb = worldMaterial(t.concrete, { scale: 1.6, tint: '#d9d5cc', key: 'kerb' });
    const buildings = buildingMaterial(t.plaster, t.roof);
    disposables.push(ground, outside, asphalt, kerb, buildings, data.cover as Texture, atlas);
    swap('ground', ground);
    swap('backdrop', outside);
    swap('edge-strip', outside);
    swap('apron', outside);
    swap('roads', asphalt);
    swap('road-edges', kerb);
    swap('buildings', buildings);
    swap('building-undersides', buildings);
    foliage = buildFoliage(data, frame, atlas);
    scene.add(foliage.group);
    const trunks = buildTrunks(data, frame, t.bark);
    scene.add(trunks.mesh);
    disposables.push(foliage, trunks);
    shadowCentre.set(Infinity, 0, 0);
    opts.onInvalidate?.();
  })();
  ready.catch(() => {});

  // --- camera-following sun shadow ----------------------------------------------------
  const camPos = new Vector3();
  const updateShadow = (camera: PerspectiveCamera) => {
    if (!sun) return;
    camera.getWorldPosition(camPos);
    const look = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    // Bias the shadow box ahead of the camera, where the view is.
    const ahead = camPos.clone().addScaledVector(new Vector3(look.x, 0, look.z).normalize(), 40);
    const half = Math.min(420, 85 + Math.max(0, camPos.y - 150) * 1.6);
    if (ahead.distanceTo(shadowCentre) < half * 0.18 && Math.abs(half - sun.shadow.camera.right) < 1) return;
    const texel = (half * 2) / sun.shadow.mapSize.x;
    // Snap to texels in light space to keep edges stable while walking.
    ahead.x = Math.round(ahead.x / texel) * texel;
    ahead.z = Math.round(ahead.z / texel) * texel;
    shadowCentre.copy(ahead);
    const cam = sun.shadow.camera;
    cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half;
    cam.near = 1; cam.far = 1600;
    cam.updateProjectionMatrix();
    sun.target.position.copy(ahead);
    sun.position.copy(ahead).addScaledVector(PR_SUN_DIR, 700);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
    sun.shadow.needsUpdate = true;
    renderer.shadowMap.needsUpdate = true;
  };

  return {
    ready,
    render(camera) {
      foliage?.update(camera);
      updateShadow(camera);
      sky.position.copy(camera.position);
      gtao.camera = camera;
      if (opts.direct) {
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);
        return;
      }
      renderer.setRenderTarget(sceneRt);
      renderer.render(scene, camera);
      gtao.render(renderer, postRt, sceneRt, 0, false);
      output.renderToScreen = true;
      output.render(renderer, null as unknown as WebGLRenderTarget, postRt, 0, false);
      renderer.setRenderTarget(null);
    },
    resize(width, height, pixelRatio) {
      const w = Math.max(1, Math.floor(width * pixelRatio));
      const h = Math.max(1, Math.floor(height * pixelRatio));
      sceneRt.setSize(w, h);
      postRt.setSize(w, h);
      gtao.setSize(w, h);
    },
    dispose() {
      for (const [mesh, mat] of replaced) mesh.material = mat;
      scene.remove(sky);
      sky.geometry.dispose();
      sky.material.dispose();
      for (const d of disposables) d.dispose();
      scene.environment = null;
    },
  };
}
