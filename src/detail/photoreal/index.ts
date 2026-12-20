import {
  AgXToneMapping,
  ACESFilmicToneMapping,
  NeutralToneMapping,
  Color,
  CubeCamera,
  DepthTexture,
  DirectionalLight,
  FloatType,
  FogExp2,
  HalfFloatType,
  HemisphereLight,
  AmbientLight,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  BackSide,
  PMREMGenerator,
  Scene,
  Vector2,
  Vector3,
  WebGLCubeRenderTarget,
  WebGLRenderTarget,
  type Material,
  type PerspectiveCamera,
  type Texture,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { PerspectiveCamera as PerspectiveCameraCtor } from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const GradeShader = {
  name: 'PhotorealGrade',
  uniforms: {
    tDiffuse: { value: null }, saturation: { value: 1.04 }, contrast: { value: 1.03 }, vignette: { value: 0.16 },
    texel: { value: new Vector2(1 / 1280, 1 / 800) }, sharpen: { value: 0.17 }, fringe: { value: 0.0008 }, grain: { value: 0.006 }, seed: { value: 0 },
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  // A camera's signature on top of the grade: lateral colour fringing toward the frame edges, the
  // phone-camera habit of sharpening, and fine luminance grain.
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float saturation, contrast, vignette, sharpen, fringe, grain, seed;
    uniform vec2 texel; varying vec2 vUv;
    float gHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    void main() {
      vec2 d = vUv - 0.5;
      vec2 off = d * dot(d, d) * fringe;
      vec3 c = vec3(texture2D(tDiffuse, vUv - off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + off).b);
      vec3 blur = (texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb + texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb
        + texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb + texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb) * 0.25;
      c = max(c + (c - blur) * sharpen, 0.0);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, saturation);
      c = clamp((c - 0.5) * contrast + 0.5, 0.0, 1.0);
      c *= 1.0 - vignette * dot(d, d) * 1.4;
      // Grain strongest in the mid-tones, as on a small sensor.
      float g = gHash(gl_FragCoord.xy + seed * 61.7) + gHash(gl_FragCoord.xy * 1.37 + seed * 17.3) - 1.0;
      c += g * grain * (0.35 + 2.6 * l * (1.0 - l));
      // Ordered dither against banding in the sky.
      c += (gHash(gl_FragCoord.xy + 0.5) - 0.5) / 255.0;
      gl_FragColor = vec4(c, 1.0);
    }`,
};
import { fetchAsset, loadLeafAtlas, loadPbr, loadPhotorealData, type PbrSet, type TextureName } from './assets';
import { FOLIAGE_UNIFORMS, buildAreaFoliage, buildFoliage, buildTrunks, foliageDepthMaterial, foliageMaterial, type FoliageLayer, type Frame } from './foliage';
import { NOISE_GLSL, buildingMaterial, groundMaterial, worldMaterial } from './surfaces';
import { buildHouses, type RoofFit } from './houses';
import { buildUtility, type WireData } from './utility';
import { buildGrass, type GrassLayer } from './grass';
import { buildCars } from './cars';
import { buildProps } from './props';
import { MeshStandardMaterial } from 'three';
import { BACKDROP_SINK_M, drawnHeight, GROUND_STRIDE } from '../scenery/landscape';
import { buildStreetside } from './streetside';
import type { DetailDataset, EN } from '../types';

/** Direction toward the sun: east-southeast, ~52° up (scene x east, y up, z south). */
export const PR_SUN_DIR = new Vector3(0.6, 0.79, 0.15).normalize();

export interface PhotorealLayer {
  /** Renders one frame through the HDR pipeline. */
  render(camera: PerspectiveCamera): void;
  resize(width: number, height: number, pixelRatio: number): void;
  readonly barriers: readonly EN[][];
  readonly houseBatches: readonly Mesh[];
  invalidateLighting(): void;
  dispose(): void;
}

export interface PhotorealOptions {
  readonly walker?: () => { e: number; n: number };
  readonly onInvalidate?: () => void;
  readonly signal?: AbortSignal;
  /** Debug: render straight to the canvas without the HDR post chain. */
  readonly direct?: boolean;
  /**
   * Phone tier: 2048 shadows, 2x MSAA, no GTAO, 0.95 render scale, a smaller grass ring and nearer
   * foliage level-of-detail switches.
   */
  readonly lite?: boolean;
  /** Debug: lighting overrides (envI, sunI, exposure, ao, fog). */
  readonly tune?: Readonly<Record<string, number>>;
}

/**
 * Upgrades a built street scene in place: lidar foliage and trunks replace the procedural
 * planting, PBR materials replace flat colours, and frames render through a physically based
 * sky, image-based light, a camera-following sun shadow, GTAO and AgX tone mapping.
 */
export async function attachPhotoreal(scene: Scene, renderer: WebGLRenderer, dataset: DetailDataset, opts: PhotorealOptions = {}): Promise<PhotorealLayer> {
  // Leave every standard mesh and light intact until all required files arrive.
  // A late response must never modify a street the visitor has already left.
  if (!renderer.extensions.has('EXT_color_buffer_float')) throw new Error('HDR unavailable');
  const names: TextureName[] = ['grass', 'grass2', 'litter', 'dirt', 'concrete', 'moss', 'asphalt', 'plaster', 'roof', 'bark'];
  const [data, atlas, roofs, wires, ...sets] = await Promise.all([
    loadPhotorealData(opts.signal),
    loadLeafAtlas(),
    fetchAsset('roofs.json', opts.signal).then((r) => r.json() as Promise<(RoofFit | null)[]>),
    fetchAsset('wires.json', opts.signal).then((r) => r.json() as Promise<WireData>),
    ...names.map((n) => loadPbr(n)),
  ]);
  opts.signal?.throwIfAborted();
  if (!Array.isArray(roofs) || roofs.length !== dataset.manifest.buildings.length ||
      roofs.some(roof => roof !== null && (![roof.peak, roof.eave, roof.angle].every(Number.isFinite) ||
        !['flat', 'hip', 'gable'].includes(roof.kind))) ||
      !Array.isArray(wires?.poles) || !Array.isArray(wires.spans) ||
      wires.poles.some(pole => !Array.isArray(pole) || pole.length !== 3 || !pole.every(Number.isFinite)) ||
      wires.spans.some(span => !Array.isArray(span) || span.length !== 2 ||
        span.some(i => !Number.isInteger(i) || i < 0 || i >= wires.poles.length))) {
    throw new Error('Incompatible street assets');
  }

  const frame: Frame = { originE: dataset.manifest.origin.e, originN: dataset.manifest.origin.n };
  const groundAt = (e: number, n: number) => drawnHeight(dataset.ground, GROUND_STRIDE, e, n);
  const backdropAt = (e: number, n: number) => drawnHeight(dataset.backdrop, 1, e, n) - BACKDROP_SINK_M;
  const tune = (k: string, d: number) => opts.tune?.[k] ?? d;
  const lite = opts.lite === true;
  const renderScale = lite ? 0.95 : 1;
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
  u.turbidity!.value = tune('turbidity', 2.8);
  u.rayleigh!.value = tune('rayleigh', 2.0);
  u.mieCoefficient!.value = 0.0045;
  u.mieDirectionalG!.value = 0.82;
  u.sunPosition!.value.copy(PR_SUN_DIR).multiplyScalar(1000);
  // Trade-wind cumulus.
  if (u.cloudCoverage) {
    // The add-on's cloud layer draws soft smears; trade-wind cumulus are drawn below instead.
    u.cloudCoverage.value = tune('clouds', 0);
    u.cloudDensity!.value = tune('cloudDensity', 0.75);
    u.cloudScale!.value = tune('cloudScale', 0.00022);
    u.cloudElevation!.value = tune('cloudElevation', 0.62);
    u.time!.value = 40;
  }
  // The physical sky tone-maps to a pale wash overhead; deepen and saturate it above the horizon
  // (the horizon is left as is so it still meets the fog colour).
  u.prSkyGain = { value: tune('skyGain', 0.5) };
  u.prSkySat = { value: tune('skySat', 1.15) };
  u.prSkyScale = { value: 1 };
  u.prCloudCover = { value: tune('cumulus', 0.4) };
  u.prCloudBright = { value: tune('cloudBright', 2.2) };
  sky.material.fragmentShader = sky.material.fragmentShader
    .replace('void main() {', `uniform float prSkyGain;\nuniform float prSkySat;\nuniform float prSkyScale;\nuniform float prCloudCover, prCloudBright;\n${NOISE_GLSL}
      float prCloudField(vec2 p) {
        return prNoise(p) * 0.5 + prNoise(p * 2.03 + 1.7) * 0.25 + prNoise(p * 4.1 + 5.3) * 0.14 + prNoise(p * 8.3 + 9.1) * 0.07 + prNoise(p * 16.7 + 3.3) * 0.04;
      }
      void main() {`)
    .replace('gl_FragColor = vec4( texColor, 1.0 );', `
      float prUp = smoothstep(0.0, 0.28, direction.y);
      float prL = dot(texColor, vec3(0.2126, 0.7152, 0.0722));
      texColor = mix(texColor, max(mix(vec3(prL), texColor, prSkySat), 0.0) * prSkyGain * vec3(0.9, 0.96, 1.1), prUp);
      // Trade-wind cumulus on a flat cloud deck: puffs bright where they face the sun, grey-blue
      // where they shade themselves, smaller and hazier toward the horizon.
      if (direction.y > 0.0) {
        vec2 cp = direction.xz / (direction.y + 0.05) * 1.7 + vec2(13.0, 7.0);
        float cd = prCloudField(cp);
        float cov = smoothstep(prCloudCover, prCloudCover + 0.19, cd);
        vec2 toSun = normalize(vSunDirection.xz + 1e-4);
        float cs = prCloudField(cp + toSun * 0.08);
        float lit = clamp(0.74 - (cs - cd) * 6.0 - (cd - prCloudCover) * 1.2, 0.0, 1.0);
        vec3 cloud = mix(vec3(0.4, 0.45, 0.54), vec3(0.97, 0.99, 1.0), lit) * prCloudBright;
        float horizon = smoothstep(0.0, 0.14, direction.y);
        texColor = mix(texColor, cloud, cov * mix(0.35, 0.97, horizon));
      }
      gl_FragColor = vec4( texColor * prSkyScale, 1.0 );`);
  scene.add(sky);
  scene.background = null;
  const haze = new Color('#b9c9d6');
  // Aerial perspective: the haze carries the horizon sky's radiance (above 1 in the HDR target),
  // so distant terrain melts into the sky instead of greying out under it.
  scene.fog = new FogExp2(haze.getHex(), tune('fog', 0.0005));
  scene.fog.color.multiplyScalar(tune('fogBright', 3.0));

  const pmrem = new PMREMGenerator(renderer);
  const envScene = new Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  Object.assign(envSky.material.uniforms.sunPosition!.value, PR_SUN_DIR.clone().multiplyScalar(1000));
  for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudCoverage', 'cloudDensity', 'cloudScale', 'cloudElevation', 'time'] as const) {
    if (!envSky.material.uniforms[k] || !u[k]) continue;
    envSky.material.uniforms[k]!.value = u[k]!.value;
  }
  envScene.add(envSky);
  // Ground bounce: a warm green-grey lower hemisphere so shaded walls pick up the yards.
  const groundDome = new Mesh(new SphereGeometry(500, 32, 16, 0, Math.PI * 2, Math.PI / 2 - 0.02, Math.PI / 2 + 0.02),
    // The env is scaled by environmentIntensity (small, because the physical sky radiance is huge), so the
    // dome carries the sunlit-ground radiance divided by that scale: albedo·E/π ≈ 0.24 → ≈3.4.
    new MeshBasicMaterial({ color: new Color(tune('bounceR', 0.8), tune('bounceG', 0.85), tune('bounceB', 0.6)).multiplyScalar(tune('bounce', 3.2)), side: BackSide }));
  envScene.add(groundDome);
  disposables.push(groundDome.geometry, groundDome.material);
  const envRt = pmrem.fromScene(envScene, 0.02, 0.1, 1000);
  scene.environment = envRt.texture;
  scene.environmentIntensity = tune('envI', 0.119);
  disposables.push(envRt, pmrem, envSky.geometry, envSky.material);

  const sun = scene.getObjectByName('sun') as DirectionalLight | undefined;
  if (sun) {
    sun.color.set('#fff3e0');
    sun.intensity = tune('sunI', 3.6);
    sun.shadow.mapSize.setScalar(lite ? 2048 : 4096);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    sun.shadow.radius = 2;
  }

  // --- render targets and post --------------------------------------------------------
  const size = renderer.getDrawingBufferSize(new Vector2()).multiplyScalar(renderScale).floor();
  const sceneRt = new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType, samples: lite ? 2 : 4 });
  sceneRt.depthTexture = new DepthTexture(size.x, size.y, FloatType);
  const postRt = new WebGLRenderTarget(size.x, size.y, { type: HalfFloatType });
  const gtao = new GTAOPass(scene, new PerspectiveCameraCtor(62, size.x / size.y, 0.1, 3000), size.x, size.y, { depthTexture: sceneRt.depthTexture });
  gtao.output = GTAOPass.OUTPUT.Default;
  gtao.blendIntensity = tune('ao', 0.9);
  gtao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.5, thickness: 2.0, scale: 1.0, samples: 16, distanceFallOff: 1.0 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
  // Fade AO out with distance: normals rebuilt from far-field depth band into moiré rings.
  gtao.gtaoMaterial.fragmentShader = gtao.gtaoMaterial.fragmentShader.replace(
    'ao = pow(ao, scale);',
    'ao = pow(ao, scale);\n      ao = mix(ao, 1.0, smoothstep(90.0, 220.0, -viewPos.z));',
  );
  gtao.gtaoMaterial.needsUpdate = true;
  const output = new OutputPass();
  const ldrRt = new WebGLRenderTarget(size.x, size.y);
  const grade = new ShaderPass(GradeShader);
  grade.uniforms.saturation!.value = tune('saturation', 1.04);
  grade.uniforms.contrast!.value = tune('contrast', 1.03);
  grade.uniforms.vignette!.value = tune('vignette', 0.16);
  grade.uniforms.sharpen!.value = tune('sharpen', 0.17);
  grade.uniforms.fringe!.value = tune('fringe', 0.0008);
  grade.uniforms.grain!.value = tune('grain', 0.006);
  (grade.uniforms.texel!.value as Vector2).set(1 / size.x, 1 / size.y);
  grade.renderToScreen = true;
  disposables.push(ldrRt, grade);
  renderer.toneMapping = [AgXToneMapping, NeutralToneMapping, ACESFilmicToneMapping][tune('tm', 0)] ?? AgXToneMapping;
  renderer.toneMappingExposure = tune('exposure', 1.0);
  disposables.push(sceneRt, postRt, gtao, output);

  const shadowCentre = new Vector3(Infinity, 0, 0);

  // --- reflection probe -----------------------------------------------------------------
  // Glass and car paint mirror the street around the viewer, not just the sky: a small cube
  // capture of the scene at eye height, refreshed as the viewer moves. (With scene.environment
  // alone, three replaces each material's envMapIntensity by the scene's small intensity.)
  const probeRt = new WebGLCubeRenderTarget(lite ? 64 : 128, { type: HalfFloatType });
  const probe = new CubeCamera(0.3, 3000, probeRt);
  const probeAt = new Vector3(Infinity, 0, 0);
  const probeEvery = lite ? 30 : 18;
  const probeMaterials: Material[] = [];
  disposables.push(probeRt);
  const useProbe = (root: { traverse(cb: (o: unknown) => void): void }, names?: readonly string[]) => {
    root.traverse((o) => {
      if (!(o instanceof Mesh) || (names && !names.includes(o.name))) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!('envMap' in m) || probeMaterials.includes(m)) continue;
        (m as MeshStandardMaterial).envMap = probeRt.texture;
        // Clearcoated paint under carports and trees: the capture cannot see what shades the car.
        (m as MeshStandardMaterial).envMapIntensity = 'clearcoat' in m ? tune('probePaint', 1) : 1;
        // Debug hook (t_probeDiffuse) for the capture's share of diffuse fill.
        const prev = m.onBeforeCompile.bind(m);
        m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, r: WebGLRenderer) => {
          prev(shader, r);
          shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>',
            '#include <lights_fragment_end>\n reflectedLight.indirectDiffuse *= ' + tune('probeDiffuse', 1).toFixed(3) + ';');
        };
        const key = m.customProgramCacheKey.bind(m);
        m.customProgramCacheKey = () => key() + '-probe';
        m.needsUpdate = true;
        probeMaterials.push(m);
      }
    });
  };
  const updateProbe = (camera: PerspectiveCamera) => {
    if (!probeMaterials.length) return;
    camera.getWorldPosition(camPos);
    const g = groundAt(camPos.x + frame.originE, frame.originN - camPos.z);
    const at = new Vector3(camPos.x, Math.min(camPos.y, g + 1.6), camPos.z);
    if (at.distanceTo(probeAt) < probeEvery) return;
    probeAt.copy(at);
    probe.position.copy(at);
    probe.updateMatrixWorld();
    const hidden = [grass?.mesh].filter((o): o is Mesh => !!o && o.visible);
    for (const o of hidden) o.visible = false;
    sky.position.copy(at);
    // The drawn sky is far brighter than sunlit ground (tone mapping folds it down on screen):
    // captured as is, it floods reflections and fill. Scale it (and the horizon haze that matches
    // it) to the level the scene's own sky light uses, and drop the sun disc, a near-point of huge
    // radiance that direct sunlight already covers.
    const disc = u.showSunDisc?.value as number | undefined;
    if (u.showSunDisc) u.showSunDisc.value = 0;
    const skyScale = tune('probeSky', 0.12);
    u.prSkyScale!.value = skyScale;
    const fogColor = (scene.fog as FogExp2).color;
    fogColor.multiplyScalar(skyScale);
    probe.update(renderer, scene);
    fogColor.multiplyScalar(1 / skyScale);
    u.prSkyScale!.value = 1;
    if (u.showSunDisc) u.showSunDisc.value = disc;
    for (const o of hidden) o.visible = true;
    probeRt.texture.needsPMREMUpdate = true;
  };

  // --- content ------------------------------------------------------------------------
  let foliage: FoliageLayer | null = null;
  let grass: GrassLayer | null = null;
  const swap = (name: string, mat: Material) => {
    scene.traverse((o) => {
      if (o instanceof Mesh && o.name === name) {
        if (!replaced.has(o)) replaced.set(o, o.material);
        o.material = mat;
      }
    });
  };
  const t = Object.fromEntries(names.map((n, i) => [n, sets[i]!])) as Record<TextureName, PbrSet>;
  const ground = groundMaterial(frame, data.cover, data.meta.bounds, t);
  const areaGround = groundMaterial(frame, data.areaCover, { minE: 263500, maxE: 265000, minN: 1491250, maxN: 1493000 }, t);
  areaGround.customProgramCacheKey = () => 'pr-ground-area';
  // Far apron: canopy-toned and plain; it sits in haze beyond the lidar backdrop.
  const outside = new MeshStandardMaterial({ vertexColors: true, color: '#5d6d45', roughness: 1 });
  // Vertex colours carry the street's crown, wheel-track, shoulder and gutter shading; the
  // scale lifts them back to the measured asphalt albedo.
  const asphalt = worldMaterial(t.asphalt, { scale: 3.2, tint: '#f6f0e4', vertexColors: true, vertexScale: 2.35, wear: true, road: 'asphalt', roughness: 1, key: 'asphalt', normalStrength: 0.8 });
  const kerb = worldMaterial(t.concrete, { scale: 1.6, tint: '#ffffff', vertexColors: true, vertexScale: 0.62, wear: true, road: 'kerb', key: 'kerb' });
  const buildings = buildingMaterial(t.plaster, t.roof);
  disposables.push(ground, areaGround, data.areaCover, outside, asphalt, kerb, buildings, data.cover as Texture, atlas);
  swap('ground', ground);
  swap('backdrop', areaGround);
  swap('edge-strip', areaGround);
  swap('apron', outside);
  swap('roads', asphalt);
  swap('road-edges', kerb);
  for (const name of ['buildings', 'building-undersides']) {
    const o = scene.getObjectByName(name);
    if (o) o.visible = false;
  }
  const blockWalls = buildingMaterial(t.plaster, t.roof, { block: true });
  disposables.push(blockWalls);
  const houses = buildHouses(frame, dataset.manifest.buildings, roofs, buildings, { groundAt, roads: dataset.manifest.roads, blockMaterial: blockWalls });
  for (const m of houses.meshes) scene.add(m);
  disposables.push(houses);
  const { paving, walls, barriers, overPath } = buildStreetside(frame, dataset.manifest.roads, houses.pads,
    dataset.manifest.buildings, groundAt, opts.walker?.() ?? dataset.manifest.start);
  const pavement = worldMaterial(t.concrete, { scale: 2.1, vertexColors: true, wear: true, key: 'pavement' });
  disposables.push(pavement);
  for (const [builder, material, name] of [[paving, pavement, 'pavement'], [walls, blockWalls, 'walls']] as const) {
    const mesh = new Mesh(builder.geometry(), material);
    mesh.name = 'pr-' + name;
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    disposables.push(mesh.geometry);
  }
  const cars = buildCars(frame, houses.parking);
  scene.add(cars.group);
  useProbe(cars.group);
  for (const m of houses.meshes) useProbe(m, ['pr-house-glass']);
  disposables.push(cars);
  const props = buildProps(frame, dataset.manifest.roads, houses.pads, groundAt);
  scene.add(props.group);
  disposables.push(props);
  // Lidar building blocks around the sample, on the drawn backdrop.
  const blockBuildings = data.areaBlocks.map((bk, i) => {
    const ca = Math.cos(bk.a), sa = Math.sin(bk.a);
    const ring = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([su, sv]) => [bk.e + su * bk.hu * ca - sv * bk.hv * sa, bk.n + su * bk.hu * sa + sv * bk.hv * ca] as [number, number]);
    const g = Math.min(...ring.map(([e, n]) => backdropAt(e, n)));
    return { id: `area-${i}`, ring, base: g - 0.6, top: g + Math.max(2.8, bk.top - bk.g), storeys: 1, area: bk.hu * bk.hv * 4, centreInside: false };
  });
  const blockFits = blockBuildings.map((bb) => ({ kind: 'flat' as const, eave: bb.top, peak: bb.top, angle: 0, bright: 0.7, ground: bb.base + 0.6, measured: true }));
  const areaHouses = buildHouses(frame, blockBuildings, blockFits, buildings, { groundAt: backdropAt, roads: [] });
  for (const m of areaHouses.meshes) scene.add(m);
  disposables.push(areaHouses);
  const areaFoliage = buildAreaFoliage(data.areaFoliage, frame, backdropAt, foliageMaterial(atlas), foliageDepthMaterial(atlas));
  scene.add(areaFoliage);
  disposables.push(areaFoliage.geometry, areaFoliage.material);
  if (areaFoliage.customDepthMaterial) disposables.push(areaFoliage.customDepthMaterial);
  foliage = buildFoliage(data, frame, atlas, lite ? [60, 170] : [95, 260], () => {
    shadowCentre.set(Infinity, 0, 0);
    opts.onInvalidate?.();
  }, overPath);
  scene.add(foliage.group);
  const utility = buildUtility(wires, frame, groundAt, t.concrete);
  scene.add(utility.group);
  disposables.push(utility);
  grass = buildGrass(frame, data.cover, t, { bounds: data.meta.bounds, groundAt, roads: dataset.manifest.roads, buildings: dataset.manifest.buildings, pads: houses.pads, ...(lite ? { radius: 10, cell: 0.3 } : {}) });
  scene.add(grass.mesh);
  disposables.push(grass);
  const trunks = buildTrunks(data, frame, t.bark);
  scene.add(trunks.mesh);
  disposables.push(foliage, trunks);
  shadowCentre.set(Infinity, 0, 0);
  opts.onInvalidate?.();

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

  const renderFrame = (camera: PerspectiveCamera) => {
    if (opts.direct) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }
    renderer.setRenderTarget(sceneRt);
    renderer.render(scene, camera);
    if (!lite) gtao.render(renderer, postRt, sceneRt, 0, false);
    output.renderToScreen = false;
    output.render(renderer, ldrRt, lite ? sceneRt : postRt, 0, false);
    grade.uniforms.seed!.value = (grade.uniforms.seed!.value as number + 1) % 97;
    grade.render(renderer, null as unknown as WebGLRenderTarget, ldrRt, 0, false);
    renderer.setRenderTarget(null);
  };

  return {
    barriers,
    houseBatches: houses.meshes.filter((mesh) => mesh.geometry.groups.length > 0),
    invalidateLighting() {
      probeAt.set(Infinity, 0, 0);
      shadowCentre.set(Infinity, 0, 0);
    },
    render(camera) {
      foliage?.update(camera);
      grass?.update(camera);
      updateShadow(camera);
      updateProbe(camera);
      sky.position.copy(camera.position);
      FOLIAGE_UNIFORMS.prSunView.value.copy(PR_SUN_DIR).transformDirection(camera.matrixWorldInverse);
      gtao.camera = camera;
      // Depth precision: pull the near plane out with height above the ground (aerial views).
      const near0 = camera.near;
      const agl = camera.position.y - groundAt(camera.position.x + frame.originE, frame.originN - camera.position.z);
      const near = Math.min(4, Math.max(near0, agl * 0.015));
      if (near !== near0) {
        camera.near = near;
        camera.updateProjectionMatrix();
      }
      try {
        renderFrame(camera);
      } finally {
        if (near !== near0) {
          camera.near = near0;
          camera.updateProjectionMatrix();
        }
      }
    },
    resize(width, height, pixelRatio) {
      const w = Math.max(1, Math.floor(width * pixelRatio * renderScale));
      const h = Math.max(1, Math.floor(height * pixelRatio * renderScale));
      sceneRt.setSize(w, h);
      postRt.setSize(w, h);
      ldrRt.setSize(w, h);
      gtao.setSize(w, h);
      (grade.uniforms.texel!.value as Vector2).set(1 / w, 1 / h);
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
