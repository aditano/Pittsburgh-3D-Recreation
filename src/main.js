import './gl-robust.js';
import './mobile-ui.js';
import { createStreetDetail, placeLamps, createLampGlows, makeFrontage } from './street-detail.js';
import { WORLD, world, installWorldShading, extendMaterial, adoptMaterial } from './world-shading.js';
import { decodeRoads, legacyRoads, buildRoadNetwork, trafficRoads, CURB_HEIGHT } from './road-network.js';
import { bakeWorldMaps, bakeCoverMap } from './world-maps.js';
import { loadImagery } from './imagery.js';
import { createGroundMaterial, createGround, createHorizon } from './ground.js';
import { FRONT, upgradeFacades } from './facades.js';
import { createSunShadows } from './sun-shadows.js';
import { useGroundPan, createFrameGovernor } from './camera-controls.js';
import { createAtmosphere, createSkyProbe } from './atmosphere.js';
import { buildOverpasses } from './overpasses.js';
import { placeStreetTrees, placeTrees, createTrees } from './trees.js';
import {createRiverReflections} from './reflections.js';
import { buildingIndex, createCityLife, createWalker } from './city-life.js';
import { createTransit } from './transit.js';
import { createStorefronts } from './storefronts.js';
import { createBuildingLod } from './building-lod.js';
import { createDayCycle } from './day-cycle.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  surfaceHeight,
  makeTerrain,
  makeWaterIndex,
  footprintCentroid,
  footprintWaterOverlap,
  footprintLandBaseY,
  hash01,
} from './geo.js';
import {
  createCityMaterials,
  buildingFamily,
  tintGeometry,
  applyXZUvs,
} from './textures.js';
import {
  buildArticulatedBuilding,
  buildRoofscape,
  createRoofscapeMaterial,
  detailTier,
  footprintSeed,
  footprintArea,
  trimTint,
} from './architecture.js';
import { buildBridges } from './bridges.js';
import { buildLandmarkMeshes, isLandmarkMeshBuilding, INCLINES } from './landmarks.js';
import { buildRooftopDetails } from './details.js';
import { createWeatherFX, applyWeatherLook } from './weather.js';
import {
  QUALITY,
  loadSettings,
  saveSettings,
  pixelRatioFor,
} from './quality.js';
import { loadCityDatasets, fetchOptionalJson } from './load-city-data.js';
import { disposeComposerResources, stabilizeBloom, msaaSamples } from './postprocessing.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const canvas = document.getElementById('c');
const layersEl = document.getElementById('layers');
const loaderEl = document.getElementById('loader');
const navEl = document.getElementById('nav');
const weatherEl = document.getElementById('weather');
const settingsToggle = document.getElementById('settings-toggle');
const settingsPanel = document.getElementById('settings');

let cityLife, walker, transit, storefronts, dayCycle, streetDetail, reflections, trees, lampGlows, groundAt, ground, buildingLod;
const BENCH = new URLSearchParams(location.search).has('bench');
installWorldShading();
const DAY_MODE = true;
const CLEAR_COLOR = DAY_MODE ? 0x8ec8f0 : 0x05070c;

/**
 * Phones (especially iOS Safari) will silently shrink the WebGL drawing buffer
 * and leak bloom-pass viewports when the scene is this heavy. Treat coarse
 * pointers, iOS, and Android as constrained; desktop keeps the full path.
 */
function isConstrainedGpu() {
  const ua = navigator.userAgent || '';
  const iOS =
    /iP(hone|ad|od)/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const small = Math.min(window.innerWidth, window.innerHeight) < 820;
  return iOS || android || (coarse && small);
}

const CONSTRAINED_GPU = isConstrainedGpu();
let settings = loadSettings(CONSTRAINED_GPU);

// Trades a little resolution for frame rate when the GPU cannot hold 60 fps.
const governor = createFrameGovernor({ apply: () => onResize() });
if (BENCH) governor.enabled = false;

function targetPixelRatio() {
  // Supersampling is an explicit choice of sharpness over speed.
  return Math.max(0.4, pixelRatioFor(settings.resolution) * (settings.resolution > 100 ? 1 : governor.scale));
}

const scene = new THREE.Scene();
scene.background = new THREE.Color(CLEAR_COLOR);
// Real Allegheny valley haze is a warm-grey blue, not the near-white the old
// value read as once the ambient came down.
// Allegheny valley haze: a touch denser than the old near-invisible value so
// distant ridges fall off into the sky lip instead of staying razor-sharp.
scene.fog = new THREE.FogExp2(DAY_MODE ? 0x9dbcd8 : 0x05070c, DAY_MODE ? 0.000125 : 0.00026);

/**
 * First view when the page opens: the Mount Washington overlook, looking north
 * across the Monongahela at downtown. The elevation grid puts the bluff edge
 * near (-1000, 126 m, 550); the camera sits just above that lip.
 * `views.mountwashington` is this same preset.
 */
const MOUNT_WASHINGTON_VIEW = {
  position: new THREE.Vector3(-1010, 195, 560),
  target: new THREE.Vector3(240, 60, -40),
};

const camera = new THREE.PerspectiveCamera(45, 1, 2, 25000);
camera.position.copy(MOUNT_WASHINGTON_VIEW.position);

let renderer;
try {
renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !CONSTRAINED_GPU,
  alpha: false,
  stencil: false,
  powerPreference: 'high-performance',
  logarithmicDepthBuffer: false,
});
} catch (error) {
  loaderEl.querySelector('.loader-text').textContent = '3D rendering is unavailable in this browser. Enable graphics acceleration, then reload, or try another browser.';
  loaderEl.classList.add('unsupported');
  document.body.classList.add('unsupported-3d');
  throw error;
}
renderer.setClearColor(CLEAR_COLOR, 1);
renderer.setPixelRatio(targetPixelRatio());
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = DAY_MODE ? 1.08 : 1.1;
renderer.shadowMap.enabled = QUALITY[settings.quality].shadows;
renderer.shadowMap.type = QUALITY[settings.quality].shadowSoft
  ? THREE.PCFSoftShadowMap
  : THREE.PCFShadowMap;

const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.className = 'label-layer';
labelRenderer.domElement.style.position = 'absolute';
labelRenderer.domElement.style.inset = '0';
labelRenderer.domElement.style.pointerEvents = 'none';
labelRenderer.domElement.style.zIndex = '1';
document.getElementById('app').appendChild(labelRenderer.domElement);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 80;
controls.maxDistance = 6000;
controls.maxPolarAngle = Math.PI * 0.49;
controls.target.copy(MOUNT_WASHINGTON_VIEW.target);
useGroundPan(controls);

const hemi = new THREE.HemisphereLight(0xcfe2f7, 0x4a5040, 0.8);
scene.add(hemi);

const SUN_DIR = new THREE.Vector3(0.55, 0.72, 0.42).normalize();
const sun = new THREE.DirectionalLight(0xfff6e8, 3);
sun.castShadow = QUALITY[settings.quality].shadows;
scene.add(sun);
scene.add(sun.target);
// Must follow `sun` directly: the far cascade is directional light 1.
const shadows = createSunShadows(sun, scene, QUALITY[settings.quality].shadowSize);

/**
 * Skylight fill for the shadow side, kept deliberately low to the horizon.
 *
 * It used to sit at 38 degrees of elevation, opposite the usual camera, and that
 * is the worst possible place for it: looking down at any horizontal surface the
 * half-vector lands within a few degrees of straight up, so `dot(N,H)` hits 0.995
 * across the whole surface at once and the entire river sat at the peak of the
 * specular lobe. It measured ~1.7 in linear radiance, an order of magnitude over
 * the water beneath it. Dropping it to 9 degrees keeps what it is for - lifting
 * vertical walls out of shadow - and takes it off the mirror direction for
 * everything flat.
 *
 * `sun` must stay the FIRST directional light added: the water shader reads
 * `directionalLights[0]` for its glitter lobe, so adding another before it would
 * hand the river a second sun.
 */
const fill = new THREE.DirectionalLight(DAY_MODE ? 0xbcd2ea : 0x6a7a9a, DAY_MODE ? 0.16 : 0.32);
fill.position.set(-1140, 180, -700);
scene.add(fill);

const materials = createCityMaterials({ dayMode: DAY_MODE, textureSize: CONSTRAINED_GPU ? 512 : 1024 });
upgradeFacades(materials.families);
extendMaterial(materials.waterMat, { key: 'water', defines: '#define W_NO_WEATHER', surface: 'wLamp = 0.0;' });
materials.envMap = createSkyProbe();
scene.environment = materials.envMap;
scene.environmentIntensity = 0.55;
const sky = createAtmosphere();
scene.add(sky);

const weatherFx = createWeatherFX();
scene.add(weatherFx.root);

let composer;
let bloomPass = null;
function bloomAllowed() {
  return !CONSTRAINED_GPU && QUALITY[settings.quality].bloom;
}
function disposeComposer() {
  if (!composer) return;
  disposeComposerResources(composer);
  composer = null;
  bloomPass = null;
}
function initComposer() {
  // UnrealBloomPass renders into a chain of smaller half-float targets and
  // composites back to the default framebuffer. On iOS that FBO/viewport
  // round-trip leaves the top of the canvas uncleared — a solid black
  // rectangle, HTML labels still visible on top. Daytime bloom is 0.12
  // anyway; skip the composer on constrained GPUs and render straight out.
  disposeComposer();
  if (!bloomAllowed()) return;
  // The canvas MSAA does nothing once rendering goes through a composer, so
  // the composer's own target has to be multisampled.
  composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(viewW, viewH, {
    type: THREE.HalfFloatType,
    samples: msaaSamples(renderer),
  }));
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(viewW, viewH),
    0.1,
    0.4,
    1.6,
  );
  bloomPass = stabilizeBloom(bloom);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(viewW, viewH);
}

function syncSettingsUi() {
  for (const btn of document.querySelectorAll('#quality-seg [data-quality]')) {
    btn.classList.toggle('active', btn.dataset.quality === settings.quality);
  }
  for (const btn of document.querySelectorAll('#resolution-seg [data-resolution]')) {
    btn.classList.toggle('active', Number(btn.dataset.resolution) === settings.resolution);
  }
  for (const btn of weatherEl.querySelectorAll('[data-weather]')) {
    btn.classList.toggle('active', btn.dataset.weather === settings.weather);
  }
}

function applyQuality() {
  const q = QUALITY[settings.quality];
  renderer.shadowMap.enabled = q.shadows;
  renderer.shadowMap.type = q.shadowSoft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  shadows.configure(q.shadows, q.shadowSize);
  governor.reset();
  reflections?.invalidate();
  weatherFx.setParticleScale(q.particles);
  if (bloomAllowed()) {
    if (!composer) initComposer();
  } else {
    disposeComposer();
  }
  onResize();
  syncSettingsUi();
}

// Live conditions are momentary; only a chosen preset is remembered.
let chosenWeather = settings.weather;
const persist = () => saveSettings({ ...settings, weather: chosenWeather });

function setWeather(kind, live = null) {
  settings.weather = kind;
  if (!live) { chosenWeather = kind; persist(); }
  weatherFx.setWeather(kind, live ? Math.max(0.25, live.intensity) : 0.8);
  reflections?.invalidate();
  applyWeatherLook(kind, {
    sky,
    scene,
    sun,
    hemi,
    fill,
    renderer,
    waterUniforms: materials.waterUniforms,
  });
  syncSettingsUi();
}

settingsToggle.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const open = settingsPanel.hasAttribute('hidden');
  settingsPanel.toggleAttribute('hidden', !open);
  settingsToggle.setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (ev) => {
  if (document.body.classList.contains('mobile-ui')) return;
  if (settingsPanel.hasAttribute('hidden')) return;
  if (settingsPanel.contains(ev.target) || settingsToggle.contains(ev.target)) return;
  settingsPanel.setAttribute('hidden', '');
  settingsToggle.setAttribute('aria-expanded', 'false');
});
document.getElementById('quality-seg').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-quality]');
  if (!btn) return;
  settings.quality = btn.dataset.quality;
  persist();
  applyQuality();
});
document.getElementById('resolution-seg').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-resolution]');
  if (!btn) return;
  settings.resolution = Number(btn.dataset.resolution);
  persist();
  governor.reset();
  onResize();
  syncSettingsUi();
});
weatherEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-weather]');
  if (!btn) return;
  dayCycle?.leaveLive();
  setWeather(btn.dataset.weather);
});
syncSettingsUi();

function traceRing(path, ring) {
  path.moveTo(ring[0][0], -ring[0][1]);
  for (let i = 1; i < ring.length - 1; i++) {
    path.lineTo(ring[i][0], -ring[i][1]);
  }
  path.closePath();
}

function footprintShape(footprint, holes = null) {
  const shape = new THREE.Shape();
  traceRing(shape, footprint);
  for (const hole of holes || []) {
    if (!hole || hole.length < 4) continue;
    const path = new THREE.Path();
    traceRing(path, hole);
    shape.holes.push(path);
  }
  return shape;
}

function flatPolygon(footprint, y, yFn, holes = null) {
  const shape = footprintShape(footprint, holes);
  const geom = new THREE.ShapeGeometry(shape);
  geom.rotateX(-Math.PI / 2);
  let lift = y;
  if (yFn) {
    const [cx, cz] = footprintCentroid(footprint);
    lift = yFn(cx, cz) + y;
  }
  geom.translate(0, lift, 0);
  return geom;
}

function smoothstep(a, b, v) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const LABELS = [];

function addLabel(text, position, rank = 2) {
  const el = document.createElement('div');
  el.className = 'label';
  el.textContent = text;
  el.style.cssText = `
    color: rgba(242,244,248,0.85);
    font-family: "DM Sans", system-ui, sans-serif;
    font-size: 10px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    white-space: nowrap;
    /*
     * A tight opaque ring, then a soft one. A single wide glow is what map
     * labels usually get and it works over sky, but 12 px of 15%-transparent
     * black spread around 10 px type is nearly invisible against a sunlit
     * limestone facade, which is most of what these sit on. The 1 px ring is
     * what actually separates the glyphs from the building; the wide glow just
     * darkens the surround.
     */
    text-shadow:
      0 1px 0 rgba(4,7,12,0.95), 1px 0 0 rgba(4,7,12,0.95),
      0 -1px 0 rgba(4,7,12,0.95), -1px 0 0 rgba(4,7,12,0.95),
      0 0 10px rgba(4,7,12,0.9);
    user-select: none;
    pointer-events: none;
    transition: opacity 160ms linear;
  `;
  const obj = new CSS2DObject(el);
  obj.position.copy(position);
  scene.add(obj);

  const stemMat = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.25,
  });
  const stem = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(position.x, Math.max(0, position.y - position.y * 0.55), position.z),
    position.clone(),
  ]);
  const line = new THREE.Line(stem, stemMat);
  scene.add(line);

  // Width is measured once the glyphs exist rather than guessed from the
  // character count, because the tracking is wide enough that a proportional
  // estimate is off by a third on the longer names.
  LABELS.push({ el, obj, line, stemMat, rank, width: 0, anchor: position.clone() });
  return obj;
}

const LABEL_FADE_NEAR = 2600;
const LABEL_FADE_FAR = 4200;
const LABEL_PAD_X = 10;
const LABEL_PAD_Y = 7;

/**
 * Hide labels that collide on screen, and fade out the far ones.
 *
 * With every landmark labelled at once, an oblique view stacks a dozen names
 * into the same few hundred pixels near the horizon and the result is an
 * unreadable smear that also hides the city behind it. So each frame the labels
 * are projected, sorted near-to-far within their rank, and kept only while
 * their box does not touch a box already kept. Nearest wins, which is the
 * behaviour you want: the thing you flew to keeps its name.
 *
 * The kept boxes are compared by brute force. There are only a few dozen
 * labels, so a grid or an interval tree would cost more to maintain than the
 * comparisons it saves.
 */
const labelProj = new THREE.Vector3();
const keptBoxes = [];

/**
 * The fixed chrome - title block, layer readout, view bar - competes for the
 * same pixels, and a landmark name printed across the middle of the standfirst
 * makes both unreadable. The panels are the same white type on the same scene,
 * so neither one wins by z-order. Seeding the collision list with their real
 * boxes means the existing nearest-wins pass handles it: the chrome is simply a
 * region already claimed by something more important than any label.
 */
const chromeSelectors = ['.hud-tl', '.hud-tr', '#nav', '#weather'];
function reserveChrome() {
  for (const sel of chromeSelectors) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    keptBoxes.push([r.left - 4, r.right + 4, r.top - 4, r.bottom + 4]);
  }
}

function updateLabels(w, h) {
  keptBoxes.length = 0;
  reserveChrome();
  const candidates = [];

  for (const lab of LABELS) {
    const dist = camera.position.distanceTo(lab.anchor);
    labelProj.copy(lab.anchor).project(camera);
    const behind = labelProj.z > 1 || labelProj.z < -1;
    const offscreen = labelProj.x < -1.08 || labelProj.x > 1.08 || labelProj.y < -1.08 || labelProj.y > 1.08;
    if (behind || offscreen || dist > LABEL_FADE_FAR) {
      lab.el.style.opacity = '0';
      lab.line.visible = false;
      continue;
    }
    if (!lab.width) lab.width = lab.el.offsetWidth || 0;
    candidates.push({
      lab,
      dist,
      x: (labelProj.x * 0.5 + 0.5) * w,
      y: (-labelProj.y * 0.5 + 0.5) * h,
    });
  }

  candidates.sort((a, b) => a.lab.rank - b.lab.rank || a.dist - b.dist);

  for (const c of candidates) {
    const halfW = (c.lab.width || 90) * 0.5 + LABEL_PAD_X;
    const x0 = c.x - halfW;
    const x1 = c.x + halfW;
    const y0 = c.y - 6 - LABEL_PAD_Y;
    const y1 = c.y + 6 + LABEL_PAD_Y;
    let clear = true;
    for (const b of keptBoxes) {
      if (x1 > b[0] && x0 < b[1] && y1 > b[2] && y0 < b[3]) {
        clear = false;
        break;
      }
    }
    if (!clear) {
      c.lab.el.style.opacity = '0';
      c.lab.line.visible = false;
      continue;
    }
    keptBoxes.push([x0, x1, y0, y1]);
    // Fade rather than pop, so a label that survives the collision test at the
    // edge of range does not blink on and off as the camera drifts.
    const fade = 1 - smoothstep(LABEL_FADE_NEAR, LABEL_FADE_FAR, c.dist);
    c.lab.el.style.opacity = String(0.9 * fade);
    c.lab.line.visible = fade > 0.15;
    c.lab.stemMat.opacity = 0.25 * fade;
  }
}

/**
 * Labels are anchored to the footprint the dataset actually holds.
 *
 * The `landmarks` array in the dataset carries hand-placed anchors that have
 * drifted badly from the geometry they name - the Carnegie Museum label sat
 * 780 m west of the museum, the Monongahela Incline label 1.1 km west of the
 * incline - so a viewer reading the labels was being told the buildings were in
 * the wrong place even where they were not. Resolving each label against the
 * dataset by name keeps the two in step by construction.
 *
 * Bridges are labelled by `buildBridges` from their own deck geometry, so the
 * six bridge entries in the array are dropped rather than drawn twice.
 */
const LABELLED = [
  ['U.S. STEEL TOWER', 'U.S. Steel Tower'],
  ['PPG PLACE', 'One PPG Place'],
  ['BNY MELLON CENTER', 'BNY Mellon Center'],
  ['FIFTH AVENUE PLACE', 'Fifth Avenue Place'],
  ['ONE OXFORD CENTRE', 'One Oxford Centre'],
  ['TOWER AT PNC PLAZA', 'Tower at PNC Plaza'],
  ['GULF TOWER', 'Gulf Tower'],
  ['KOPPERS BUILDING', 'Koppers Building'],
  ['GRANT BUILDING', 'Grant Building'],
  ['UNION TRUST BUILDING', 'Union Trust Building'],
  ['ALLEGHENY COUNTY COURTHOUSE', 'Allegheny County Courthouse'],
  ['CONVENTION CENTER', 'David L. Lawrence Convention Center'],
  ['PNC PARK', 'PNC Park'],
  ['ACRISURE STADIUM', 'Acrisure Stadium'],
  ['PPG PAINTS ARENA', 'PPG Paints Arena'],
  ['ANDY WARHOL MUSEUM', 'The Andy Warhol Museum'],
  ['SCIENCE CENTER', 'Kamin Science Center'],
  ['CATHEDRAL OF LEARNING', 'Cathedral of Learning'],
  ['HEINZ MEMORIAL CHAPEL', 'Heinz Memorial Chapel'],
  ['CARNEGIE MUSEUM', 'Carnegie Museum of Natural History'],
  ['SOLDIERS & SAILORS MEMORIAL', 'Soldiers and Sailors Memorial Hall'],
  ['PHIPPS CONSERVATORY', 'Phipps Conservatory'],
];

/** Districts, which name a place rather than a building. */
const DISTRICT_LABELS = [
  ['POINT STATE PARK', -800, -70, 40],
  ['MOUNT WASHINGTON', -720, 1000, 60],
  ['THE STRIP DISTRICT', 1500, -900, 50],
  ['OAKLAND', 4200, 0, 60],
];

function placeLandmarkLabels(data, yFn) {
  const byName = new Map();
  for (const b of data.buildings || []) {
    if (!b.n || !b.f || b.f.length < 4) continue;
    const prev = byName.get(b.n);
    if (!prev || (b.h || 0) > (prev.h || 0)) byName.set(b.n, b);
  }
  const loose = (want) => {
    const key = want.toLowerCase();
    for (const [n, b] of byName) if (n.toLowerCase().includes(key)) return b;
    return null;
  };

  for (const [text, want] of LABELLED) {
    const b = byName.get(want) || loose(want);
    if (!b) continue;
    const [cx, cz] = footprintCentroid(b.f);
    // Taller wins a collision: on a skyline view the towers are what a viewer
    // is trying to identify, and a 14 m museum label sitting in front of a
    // 250 m tower's label is the wrong one to keep.
    const rank = 2 + Math.max(0, 1 - (b.h || 0) / 260);
    addLabel(text, new THREE.Vector3(cx, yFn(cx, cz) + Math.max(24, b.h || 24) + 28, cz), rank);
  }
  for (const [text, x, z, lift] of DISTRICT_LABELS) {
    addLabel(text, new THREE.Vector3(x, yFn(x, z) + lift, z), 0);
  }
  // Straight off the funicular alignments the meshes are built from, so the
  // label cannot drift away from the incline it names.
  for (const inc of INCLINES) {
    const [x, z] = inc.upper;
    addLabel(inc.n.toUpperCase(), new THREE.Vector3(x, yFn(x, z) + 34, z), 1);
  }
}

function buildingTint(b, cx, cz) {
  const n = (b.n || '').toLowerCase();
  if (/u\.?s\.? steel|us steel/.test(n)) return new THREE.Color(0x6a4a3a);
  if (/ppg/.test(n)) return new THREE.Color(0xd8ece6);
  if (/koppers/.test(n)) return new THREE.Color(0x4a7a58);
  if (/gulf tower|grant building/.test(n)) return new THREE.Color(0x9a9488);
  if (/cathedral|chapel|church/.test(n)) return new THREE.Color(0xc8c2b6);
  // These tints multiply the facade atlas, including the roof pin. Anything
  // much below ~0.7 crushed Carnegie's slate decks to a black slab in Oakland.
  if (/carnegie|sandstone|soldiers/.test(n)) return new THREE.Color(0xd4cfc4);
  if (/convention/.test(n)) return new THREE.Color(0xd8dcd8);
  // The family palette already carries the hue, so this only needs to break up
  // the repetition: a wide spread in value plus a slight warm/cool drift, so two
  // neighbours in the same family are not the same building twice.
  const h = hash01(cx, cz);
  const g = hash01(cz * 3.1, cx * 1.7);
  const cool = b.h > 70 ? 0.58 : 0.07;
  return new THREE.Color().setHSL(cool + g * 0.06, 0.03 + h * 0.07, 0.74 + h * 0.3);
}

/** Whether any river cell is inside the view, so reflections can be skipped. */
function waterVisibility(waterIndex) {
  const boxes = [];
  const C = 400;
  for (let x = -4800; x < 8800; x += C) for (let z = -4200; z < 4800; z += C) {
    let wet = false;
    for (let i = 0; i < 8 && !wet; i++) for (let j = 0; j < 8 && !wet; j++) wet = waterIndex.inside(x + i * 50 + 25, z + j * 50 + 25);
    if (wet) boxes.push(new THREE.Box3(new THREE.Vector3(x, -1, z), new THREE.Vector3(x + C, 1, z + C)));
  }
  const frustum = new THREE.Frustum(), m = new THREE.Matrix4();
  return () => {
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    return boxes.some((b) => frustum.intersectsBox(b));
  };
}

async function buildCity(data, landcover, fabric, transitData, businessData, streetData, roadData, photo) {
  const terrainFn = makeTerrain(data.terrain);
  // The rivers need two masks with opposite biases. Everything that shapes or
  // dresses the landform reads the true OSM water outline, so no ground is left
  // standing inside a river. Building culling reads an eroded outline, so the
  // wharves and riverfront blocks that legitimately overhang the bank survive.
  const waterIndex = makeWaterIndex(data.water || []);
  const waterCull = makeWaterIndex(data.water || [], { erosion: 12 });
  const yFn = (x, z) => surfaceHeight(x, z, terrainFn, waterIndex);

  groundAt = yFn;
  const allBuildings = [...(data.buildings || []), ...(fabric?.buildings || [])];
  const solids = buildingIndex(allBuildings);
  const pointRing = data.pointPark?.f;

  // One road network drives the painted streets, traffic, furniture and fronts.
  const network = buildRoadNetwork(decodeRoads(roadData) || legacyRoads(data.streets || [], streetData), {
    waterIndex,
    isBlocked: solids,
  });
  network.blocked = solids;
  const lamps = placeLamps(network, yFn, solids, waterIndex);
  const maps = bakeWorldMaps({ buildings: allBuildings, network, yFn, lamps, cell: CONSTRAINED_GPU ? 20 : 10 });
  const cover = bakeCoverMap(WORLD, CONSTRAINED_GPU ? 10 : 5, landcover?.polys || [], data.parks || []);
  ground = createGround(yFn, waterIndex, createGroundMaterial(network, cover), { constrained: CONSTRAINED_GPU });
  scene.add(ground, createHorizon(yFn));

  const walkY = (x, z) => yFn(x, z) + CURB_HEIGHT;
  const frontageFor = makeFrontage(network, solids);
  const fronts = [];
  function facadeFor(b, family, height, seed) {
    const classify = frontageFor(b, family, height, footprintArea(b.f), seed);
    const top = yFn(b.f[0][0], b.f[0][1]) + height;
    return {
      ground: walkY,
      pitch: family === 'brick' || family === 'lowrise',
      frontage(x, z, nx, nz, len) {
        const kind = classify(x, z, nx, nz, len);
        if ((kind === FRONT.shop || kind === FRONT.lobby || kind === FRONT.house) && len > 4) fronts.push({ x, z, nx, nz, len, kind, top });
        return kind;
      },
    };
  }

  const waterGeoms = [];
  for (const w of data.water) {
    if (w.f.length < 4) continue;
    try {
      const g = flatPolygon(w.f, 0.15, null, w.holes);
      applyXZUvs(g, 0.004);
      waterGeoms.push(g);
    } catch {
      /* skip */
    }
  }
  if (waterGeoms.length) {
    const waterMesh = new THREE.Mesh(mergeGeometries(waterGeoms, false), materials.waterMat);
    waterMesh.receiveShadow = true;
    scene.add(waterMesh);
  }

  const buckets = {
    lowrise: [],
    brick: [],
    limestone: [],
    steel: [],
    glass: [],
    ppg: [],
    gothic: [],
    stadium: [],
    artdeco: [],
    chapel: [],
    sandstone: [],
    copper: [],
    convention: [],
    steelTower: [],
    glasshouse: [],
  };
  let buildingCount = 0;
  const roofGeoms = [];
  const tiers = [0, 0, 0];
  // Rooftop clutter is placed in a second pass from the source records, so it
  // has to be told which of them actually became a building. Otherwise the
  // culled river footprints and the floating landings sprout vents and cooling
  // towers over open water with nothing underneath them.
  const roofSubjects = [];

  for (const b of data.buildings) {
    if (!b.f || b.f.length < 4) continue;
    if (isLandmarkMeshBuilding(b)) continue;
    if (footprintWaterOverlap(b.f, waterCull) > 0.18) continue;
    try {
      const family = buildingFamily(b);
      const spec = materials.families[family];
      const [cx, cz] = footprintCentroid(b.f);

      // A handful of footprints stand out over the river: the Gateway Clipper
      // landing, boathouses and marina sheds, all tagged `building=yes` with no
      // height and so handed a storeys-tall default. They are floating landings,
      // so cap them and float them instead of standing them on the riverbed.
      const afloat = footprintWaterOverlap(b.f, waterIndex) > 0.6;
      const height = afloat ? Math.min(Math.max(3, b.h || 10), 7) : Math.max(3, b.h || 10);
      const baseY = afloat ? 0.4 : footprintLandBaseY(b.f, yFn, waterIndex);

      // On a slope the base is taken from the highest footprint corner, so the
      // downhill wall needs a skirt to stay buried in the hillside.
      let low = baseY;
      if (!afloat) for (const [vx, vz] of b.f) low = Math.min(low, yFn(vx, vz));
      const skirt = Math.min(28, Math.max(0, baseY - low) + 1.2);

      const seed = footprintSeed(b.f);
      const tier = detailTier(b.f, height);
      const tint = buildingTint(b, cx, cz);

      const { wall, trim, far, roofRing, roofY } = buildArticulatedBuilding({
        footprint: b.f,
        height,
        baseY,
        style: family,
        seed,
        floorH: spec.floorH,
        windowW: spec.windowW,
        skirt,
        facade: facadeFor(b, family, height, seed),
      });
      if (!wall) continue;

      tintGeometry(wall, tint);
      const near = [wall];
      if (trim) {
        tintGeometry(trim, trimTint(tint));
        near.push(trim);
      }
      if (far) tintGeometry(far, tint);
      (buckets[family] ||= []).push({ x: cx, z: cz, near, far: far ? [far] : near });

      if (tier > 0) {
        const roof = buildRoofscape({
          footprint: b.f,
          height,
          baseY,
          seed,
          tier,
          style: family,
          roofRing,
          roofY,
        });
        if (roof) roofGeoms.push({ x: cx, z: cz, geom: roof, weight: height });
      }

      if (!afloat) roofSubjects.push(b);
      tiers[tier] += 1;
      buildingCount += 1;
    } catch (err) {
      if (!buildingCount) console.warn(err);
    }
  }

  /**
   * The other 90% of the city.
   *
   * `pittsburgh.json` models 7,482 buildings, which is 8.6% of the OSM stock in
   * frame and nearly all of it downtown. Everywhere else - Lawrenceville, the
   * South Side flats, Squirrel Hill, the whole North Side - was a thin scatter
   * of buildings on empty hillside, which is the single biggest reason the city
   * did not read as Pittsburgh: the neighbourhoods that give it its shape were
   * missing. `fabric.json` carries the remaining 77,621 as footprint and height
   * only.
   *
   * Deliberately forced to tier 0, a plain extrusion with no articulation, no
   * cornice and no roofscape. At the tier-1 average of 133 triangles this layer
   * alone would be 10.3M triangles and swamp the modelled downtown it exists to
   * surround; as plain prisms over footprints averaging 5.6 corners it is closer
   * to 1.2M, about the same as the detailed core. These are background: at the
   * distance you ever see them, the silhouette and the wall tone are all that
   * survives anyway.
   *
   * The skirt matters more here than downtown. This is a city of ridges and
   * hollows, most of this stock sits on ground that falls away across the plot,
   * and without a skirt every house on a slope shows daylight under its uphill
   * wall.
   */
  let fabricCount = 0;
  const fabricBuckets = {};
  // Too small to read in the river, so the reflection pass skips them.
  const unreflected = [];
  if (fabric?.buildings?.length) {
    for (const b of fabric.buildings) {
      if (!b.f || b.f.length < 4) continue;
      if (footprintWaterOverlap(b.f, waterCull) > 0.35) continue;
      try {
        const family = buildingFamily(b);
        const spec = materials.families[family];
        if (!spec) continue;

        const height = Math.max(3, b.h || 8);
        const baseY = footprintLandBaseY(b.f, yFn, waterIndex);
        let low = baseY;
        for (const [vx, vz] of b.f) low = Math.min(low, yFn(vx, vz));
        const skirt = Math.min(28, Math.max(0, baseY - low) + 1.2);

        const { wall } = buildArticulatedBuilding({
          footprint: b.f,
          height,
          baseY,
          style: family,
          seed: footprintSeed(b.f),
          tier: 0,
          floorH: spec.floorH,
          windowW: spec.windowW,
          skirt,
          facade: facadeFor(b, family, height, footprintSeed(b.f)),
        });
        if (!wall) continue;

        tintGeometry(wall, buildingTint(b, ...footprintCentroid(b.f)));
        const [fx, fz] = b.f[0];
        (fabricBuckets[family] ||= []).push({ x: fx, z: fz, geom: wall, weight: height * height * footprintArea(b.f) });
        fabricCount += 1;
      } catch {
        /* skip degenerate */
      }
    }
  }

  buildingLod = createBuildingLod();
  scene.add(buildingLod.root);
  // Rare families get one city-wide batch so they cost a single draw call.
  const cellFor = (items, size) => (items.length < 600 ? 1e6 : size);
  for (const [name, items] of Object.entries(buckets)) {
    if (materials.families[name]) buildingLod.addSwapped(items, materials.families[name].mat, { size: cellFor(items, 1600), range: CONSTRAINED_GPU ? 600 : 1100 });
  }
  for (const [name, items] of Object.entries(fabricBuckets)) {
    buildingLod.addThinned(items, materials.families[name].mat, { size: cellFor(items, 2000), range: CONSTRAINED_GPU ? 1500 : 2600, keep: 0.35 });
  }
  // Overruns, plant and parapets; sub-pixel beyond a couple of kilometres.
  if (roofGeoms.length) buildingLod.addThinned(roofGeoms, createRoofscapeMaterial({ dayMode: DAY_MODE }), { size: 2000, range: 900, keep: 0.3, limit: 2200 });

  scene.add(buildLandmarkMeshes(data.buildings, yFn, waterIndex, data.pointPark, waterCull));
  const roofDetails = buildRooftopDetails(roofSubjects, yFn);
  scene.add(roofDetails);
  unreflected.push(roofDetails);
  scene.add(buildOverpasses(network, data.bridges || [], yFn, waterIndex));

  const bridgeGroup = buildBridges(data.bridges || [], {
    yFn,
    waterIndex,
    // Bridges outrank buildings in a collision: they are the landmarks a viewer
    // navigates by here, and unlike a tower they cannot be identified by shape.
    addLabel: (text, position) => addLabel(text, position, 1.5),
    dayMode: DAY_MODE,
  });
  scene.add(bridgeGroup);

  trees = createTrees(placeTrees({
    yFn, terrainFn, waterIndex, network, maps, cover, photo, exclude: pointRing,
    extra: placeStreetTrees(network, solids, waterIndex), constrained: CONSTRAINED_GPU,
  }), { constrained: CONSTRAINED_GPU });
  scene.add(trees.root);

  placeLandmarkLabels(data, yFn);

  cityLife = createCityLife(data, yFn, waterIndex, scene, CONSTRAINED_GPU,
    { signals: streetData?.signals || [], roads: trafficRoads(network) }, solids, network);
  streetDetail = createStreetDetail({ network, yFn, blocked: solids, lamps, fronts, constrained: CONSTRAINED_GPU });
  lampGlows = createLampGlows(lamps);
  scene.add(streetDetail.root, lampGlows);
  const stopWalking = () => { walker?.exit(); document.getElementById('walk-toggle').textContent = 'Walk the city'; };
  walker = createWalker({camera, controls, canvas, scene, life: cityLife, yFn, waterIndex, buildings: data.buildings || [], onExit: stopWalking, collision: solids, street: network});
  function walkAt(p) {
    anim = null;
    rotateMode = false;
    walker.enter(...p);
    if (walker.active) document.getElementById('walk-toggle').textContent = 'Exit walking';
    else controls.enabled = true;
  }
  document.getElementById('walk-toggle').addEventListener('click',()=>walker.active?stopWalking():walkAt([controls.target.x,controls.target.z]));
  function focusAt(p){stopWalking();rotateMode=false;animateCamera({position:new THREE.Vector3(p[0]+180,yFn(...p)+210,p[1]+230),target:new THREE.Vector3(p[0],yFn(...p)+15,p[1])},1200);}
  if(transitData)transit=createTransit(transitData,scene,yFn,focusAt);
  else document.getElementById('transit-info').textContent='Transit data unavailable. Reload to try again.';
  if(businessData)storefronts=createStorefronts(businessData,data.buildings,yFn,scene,walkAt);
  dayCycle=createDayCycle({sky,scene,sun,hemi,fill,renderer,waterUniforms:materials.waterUniforms,sunDir:SUN_DIR,materials,camera,groundAt:yFn,lamps:[streetDetail.lampMaterial]},()=>settings.weather,setWeather);
  scene.traverse((o) => {
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) adoptMaterial(m);
  });
  reflections = createRiverReflections(renderer, scene, camera, materials.waterUniforms, materials.waterMat,
    [weatherFx.root, transit?.root, cityLife.root, streetDetail.root, cityLife.signals.root, storefronts?.root, ...unreflected, ...LABELS.map((l) => l.line)],
    waterVisibility(waterIndex), (on) => buildingLod.setCheap(on));
  document.getElementById('street-life').addEventListener('change',e=>{cityLife.root.visible=e.target.checked;});
  const total = buildingCount + fabricCount;
  layersEl.textContent = `buildings ${total.toLocaleString()} · live`;
  return total;
}

/**
 * Framing is anchored on the real projected positions: the Point fountain at
 * (-765, -80), the Three Sisters at x = -112 / 46 / 190, the Cathedral of
 * Learning at (4133, -369), and the Mount Washington bluff edge, which the
 * elevation grid puts at roughly (-1000, 550) and 126 m above pool.
 */
const views = {
  strip: {position:new THREE.Vector3(1750,260,-780),target:new THREE.Vector3(1480,30,-1140)},
  aerial: {
    position: new THREE.Vector3(-300, 2500, 900),
    target: new THREE.Vector3(-300, 0, -180),
  },
  downtown: {
    position: new THREE.Vector3(880, 430, 700),
    target: new THREE.Vector3(180, 70, 40),
  },
  point: {
    position: new THREE.Vector3(-280, 240, 240),
    target: new THREE.Vector3(-790, 20, -80),
  },
  bridges: {
    position: new THREE.Vector3(300, 260, -140),
    target: new THREE.Vector3(20, 30, -540),
  },
  // Both venues, from the north, with the skyline behind them. The old framing
  // sat between the two looking away from PNC Park, so the "stadiums" view held
  // one stadium and half a mile of parking.
  stadiums: {
    position: new THREE.Vector3(-700, 430, -1620),
    target: new THREE.Vector3(-740, 30, -640),
  },
  oakland: {
    position: new THREE.Vector3(4780, 430, 260),
    target: new THREE.Vector3(4050, 110, -320),
  },
  cathedral: {
    position: new THREE.Vector3(4460, 300, -60),
    target: new THREE.Vector3(4133, 150, -369),
  },
  mountwashington: MOUNT_WASHINGTON_VIEW,
};

let rotateMode = false;
let anim = null;

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

function animateCamera(toView, duration = 2200) {
  const fromPos = camera.position.clone();
  const fromTarget = controls.target.clone();
  const toPos = toView.position.clone();
  const toTarget = toView.target.clone();
  const start = performance.now();
  controls.enabled = false;
  anim = { start, duration, fromPos, fromTarget, toPos, toTarget };
}

function setView(name, duration = 2200) {
  walker?.exit();
  document.getElementById('walk-toggle').textContent='Walk the city';
  if (name === 'rotate') {
    rotateMode = !rotateMode;
    for (const btn of navEl.querySelectorAll('button')) {
      btn.classList.toggle('active', btn.dataset.view === 'rotate' ? rotateMode : false);
    }
    if (rotateMode) animateCamera(views.downtown, 1600);
    else controls.enabled = true;
    return;
  }
  rotateMode = false;
  controls.enabled = true;
  for (const btn of navEl.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.view === name);
  }
  if (views[name]) animateCamera(views[name], duration);
}

for (const btn of navEl.querySelectorAll('button[data-view]')) {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setView(btn.dataset.view);
  });
}

/** `#point`, `#stadiums`, ... jumps straight to a preset, so a viewpoint is linkable. */
function viewFromHash() {
  const name = location.hash.replace(/^#/, '').toLowerCase();
  return views[name] ? name : null;
}

window.addEventListener('hashchange', () => {
  const name = viewFromHash();
  if (name) setView(name);
});

let viewW = window.innerWidth;
let viewH = window.innerHeight;

function viewportCssSize() {
  const el = renderer.domElement;
  let w = Math.round(el.clientWidth);
  let h = Math.round(el.clientHeight);
  if (w < 2 || h < 2) {
    const vv = window.visualViewport;
    w = Math.round(vv?.width || window.innerWidth);
    h = Math.round(vv?.height || window.innerHeight);
  }
  return { w, h };
}

function onResize() {
  const { w, h } = viewportCssSize();
  viewW = w;
  viewH = Math.max(h, 1);
  camera.aspect = viewW / viewH;
  camera.updateProjectionMatrix();

  const ratio = targetPixelRatio();
  renderer.setPixelRatio(ratio);
  renderer.setSize(viewW, viewH, false);

  // Safari will quietly give you a smaller drawing buffer than you asked for
  // when GPU memory is tight. Three.js still sizes the viewport to the request,
  // so the extra rows (WebGL origin is bottom-left) stay uncleared — a black
  // slab across the top of the canvas at some camera angles / memory loads.
  const gl = renderer.getContext();
  const expectedW = Math.max(1, Math.floor(viewW * renderer.getPixelRatio()));
  const expectedH = Math.max(1, Math.floor(viewH * renderer.getPixelRatio()));
  if (gl.drawingBufferWidth < expectedW || gl.drawingBufferHeight < expectedH) {
    const fit = Math.min(gl.drawingBufferWidth / viewW, gl.drawingBufferHeight / viewH);
    renderer.setPixelRatio(Math.max(0.75, Math.floor(fit * 100) / 100));
    renderer.setSize(viewW, viewH, false);
  }

  renderer.setViewport(0, 0, viewW, viewH);
  renderer.setScissorTest(false);

  labelRenderer.setSize(viewW, viewH);
  if (composer) {
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(viewW, viewH);
  }
}
window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', onResize);
window.visualViewport?.addEventListener('resize', onResize);
window.visualViewport?.addEventListener('scroll', () => {
  const { w, h } = viewportCssSize();
  if (w !== viewW || h !== viewH) onResize();
});
onResize();

let lastTick = performance.now();
let settleNext = true;
let shadowStale = 0;
const focus = new THREE.Vector3();
const lookDir = new THREE.Vector3();

/** Camera-dependent scene state, run after the camera has moved this frame. */
function updateView(force) {
  if (!groundAt) return;
  const cam = camera.position;
  const below = Math.max(0, groundAt(cam.x, cam.z));
  const viewDist = walker?.active ? 5 : cam.distanceTo(controls.target);
  if (walker?.active || viewDist < 150) {
    camera.getWorldDirection(lookDir);
    focus.copy(cam).addScaledVector(lookDir, 120);
  } else focus.copy(controls.target);
  cityLife.setFocus(focus, force, camera);
  ground.userData.update(cam, force);
  cityLife.signals.root.visible = cam.y - below < 400;
  if (storefronts) for (const g of storefronts.root.children) g.visible = g.position.distanceToSquared(cam) < 900 * 900;
  buildingLod.update(cam, force);
  const changed = trees.update(cam, below) | streetDetail.update(cam, below, force);
  if (changed) shadowStale = shadowStale || 1;
  // Coalesce shadow refreshes while tiles stream in.
  if (shadowStale && (force || ++shadowStale > 20)) { shadows.invalidate(true); shadowStale = 0; }
  shadows.update(camera, walker?.active ? cam : controls.target, viewDist, SUN_DIR, force);
}

function tick(now) {
  requestAnimationFrame(tick);
  const frameMs = now - lastTick;
  const dt = Math.max(0, Math.min(0.05, frameMs / 1000));
  lastTick = now;
  if (dayCycle) governor.frame(frameMs);

  const cw = Math.round(renderer.domElement.clientWidth);
  const ch = Math.round(renderer.domElement.clientHeight);
  if (cw !== viewW || ch !== viewH) onResize();

  if (anim) {
    const t = anim.duration <= 0 ? 1 : Math.min(1, (now - anim.start) / anim.duration);
    const e = easeInOut(t);
    camera.position.lerpVectors(anim.fromPos, anim.toPos, e);
    controls.target.lerpVectors(anim.fromTarget, anim.toTarget, e);
    if (t >= 1) {
      anim = null;
      controls.enabled = !rotateMode;
    }
  } else if (rotateMode) {
    const t = now * 0.00012;
    const r = 980;
    camera.position.x = Math.cos(t) * r;
    camera.position.z = Math.sin(t) * r;
    camera.position.y = 480;
    controls.target.set(20, 50, -20);
  }

  walker?.update(dt);
  if (!walker?.active) controls.update();
  camera.updateMatrixWorld();

  const night=dayCycle?.update(dt) ?? 0;
  if (bloomPass) {
    bloomPass.strength = 0.08 + night * 0.4;
    bloomPass.threshold = 1.8 - night * 1.1;
  }
  const force = settleNext && !!dayCycle;
  if (force) settleNext = false;
  updateView(force);
  cityLife?.update(dt,now*.001,night);
  transit?.update(dt);
  storefronts?.update(night);
  materials.waterUniforms.uTime.value = now * 0.001;
  const bufferH = renderer.domElement.height;
  weatherFx.update(dt, camera, bufferH);
  if (lampGlows) {
    lampGlows.visible = world.uNight.value.z > 0.01;
    lampGlows.material.uniforms.uScale.value = bufferH / (2 * Math.tan((camera.fov * Math.PI) / 360));
  }

  reflections?.update(
    dt,
    !CONSTRAINED_GPU && QUALITY[settings.quality].reflection,
    QUALITY[settings.quality],
    force,
  );
  renderer.setViewport(0,0,viewW,viewH);
  if (composer) {
    composer.render();
    renderer.setViewport(0, 0, viewW, viewH);
  } else {
    renderer.render(scene, camera);
  }
  updateLabels(viewW, viewH);
  labelRenderer.render(scene, camera);
}
requestAnimationFrame(tick);

(async () => {
  try {
    // Land cover, fabric, transit, storefronts, and street detail each fail soft.
    // A network error or broken JSON file drops that layer to its empty fallback
    // instead of leaving the loader stuck on the whole city.
    const extras = Promise.all([fetchOptionalJson('./data/roads.json'), loadImagery(renderer, { constrained: CONSTRAINED_GPU })]);
    const loaded = await loadCityDatasets({
      city: './data/pittsburgh.json',
      landcover: './data/landcover.json',
      fabric: './data/fabric.json',
      transit: './data/transit.json',
      businesses: './data/strip-businesses.json',
      streets: './data/street-detail.json',
    });
    await buildCity(loaded.city, loaded.landcover, loaded.fabric, loaded.transit, loaded.businesses, loaded.streets, ...(await extras));
    applyQuality();
    setWeather(settings.weather);
    const start = viewFromHash() || 'mountwashington';
    setView(start, 0);
    // Land on the overlook (or a #hash preset) before the next frame, so the
    // first painted view is that camera rather than a flight in from elsewhere.
    if (anim) {
      camera.position.copy(anim.toPos);
      controls.target.copy(anim.toTarget);
      anim = null;
      controls.enabled = true;
    }
    for (const btn of navEl.querySelectorAll('button[data-view]')) {
      btn.classList.toggle('active', btn.dataset.view === start);
    }
    if (BENCH) {
      window.__city = {
        camera, controls, renderer, scene, setWeather, world, walker, dayCycle, cityLife,
        stopAnim() { anim = null; rotateMode = false; },
        settle() { settleNext = true; dayCycle.settle(); weatherFx.settle(); },
      };
    }
    loaderEl.classList.add('hide');
  } catch (err) {
    console.error(err);
    loaderEl.querySelector('.loader-text').textContent = String(err.message || err);
  }
})();
