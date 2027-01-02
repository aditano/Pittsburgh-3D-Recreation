import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { groundPan, useGroundPan, createFrameGovernor } from '../src/camera-controls.js';
import { snapToTexels, nearExtent, createSunShadows } from '../src/sun-shadows.js';
import { buildRoadNetwork, decodeRoads, legacyRoads, trafficRoads, CURB_HEIGHT } from '../src/road-network.js';
import { createCityLife, laneOffset } from '../src/city-life.js';
import { createDayCycle } from '../src/day-cycle.js';
import { createAtmosphere } from '../src/atmosphere.js';
import { createWeatherFX } from '../src/weather.js';
import { mapConditions } from '../src/live-conditions.js';
import { world } from '../src/world-shading.js';
import { buildArticulatedBuilding } from '../src/architecture.js';
import { createBuildingLod } from '../src/building-lod.js';

// ---- panning stays parallel to the ground
{
  const camera = new THREE.PerspectiveCamera(45, 1.5, 2, 25000);
  camera.position.set(-1000, 200, 500);
  const controls = useGroundPan(new OrbitControls(camera, null));
  controls.target.set(200, 60, 0);
  controls.update();
  const offset = camera.position.clone().sub(controls.target);
  const start = camera.position.clone();
  for (const [dx, dy] of [[120, 0], [0, 150], [-80, -200], [300, 90]]) {
    controls._pan(dx, dy);
    controls.update();
    assert.ok(Math.abs(camera.position.y - 200) < 1e-6, 'camera height is fixed while panning');
    assert.ok(Math.abs(controls.target.y - 60) < 1e-6, 'target height is fixed while panning');
    assert.ok(camera.position.clone().sub(controls.target).distanceTo(offset) < 1e-6, 'view direction is unchanged');
  }
  assert.ok(camera.position.distanceTo(start) > 10, 'panning moves the camera');
  // Dragging right pulls the world right, so the camera moves left.
  camera.position.set(0, 100, 100); camera.lookAt(0, 0, 0); camera.updateMatrix();
  const v = groundPan(camera, new THREE.Vector3(), 100, 0, 800);
  assert.ok(v.x < 0 && Math.abs(v.z) < 1e-9);
  assert.ok(groundPan(camera, new THREE.Vector3(), 0, 100, 800).z < 0, 'dragging down moves forward');
  controls._dollyIn(0.5);
  controls.update();
  assert.ok(camera.position.distanceTo(controls.target) < offset.length() - 1, 'zoom still works');
}

// ---- frame governor
{
  const run = (g, ms, seconds) => { for (let t = 0; t < seconds * 1000; t += ms()) g.frame(ms()); };
  const g = createFrameGovernor({ apply() {} });
  run(g, () => 16.7, 5);
  assert.equal(g.scale, 1);
  run(g, () => 8 + 16 * g.scale * g.scale, 20);
  assert.ok(g.scale < 1 && g.scale >= 0.6, 'slow GPU frames lower the resolution');
  run(g, () => 16.7, 60);
  assert.equal(g.scale, 1, 'resolution recovers');
  const capped = createFrameGovernor({ apply() {} });
  run(capped, () => 33.3, 20);
  assert.equal(capped.scale, 1, 'a 30 Hz cap does not cost resolution');
}

// ---- shadows are stable under small camera motion
{
  const dir = new THREE.Vector3(0.5, 0.6, 0.3).normalize();
  const a = snapToTexels(new THREE.Vector3(100, 20, 50), dir, 0.5, new THREE.Vector3());
  const b = snapToTexels(new THREE.Vector3(130, 25, 10), dir, 0.5, new THREE.Vector3());
  const x = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
  const steps = (b.dot(x) - a.dot(x)) / 0.5;
  assert.ok(Math.abs(steps - Math.round(steps)) < 1e-6, 'cascades move in whole texels');
  assert.ok(nearExtent(10) < nearExtent(1000));
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight();
  sun.castShadow = true; scene.add(sun, sun.target);
  const shadows = createSunShadows(sun, scene, 1024);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 200, 300); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const focus = new THREE.Vector3();
  shadows.update(camera, focus, 360, dir, true);
  for (const c of shadows.cascades) { c.light.shadow.map = {}; c.light.shadow.needsUpdate = false; }
  for (let i = 0; i < 20; i++) { focus.x += 1; shadows.update(camera, focus, 360, dir); }
  assert.ok(shadows.cascades.every((c) => !c.light.shadow.needsUpdate), 'small moves reuse the cached maps');
}

// ---- road network
const road = (cls, c, extra = {}) => ({ cls, lanes: 0, oneway: false, bridge: false, tunnel: false, brick: false, name: '', c, ...extra });
const net = buildRoadNetwork([
  road('primary', [[-200, 0], [0, 0], [200, 0]], { name: 'Fifth Avenue' }),
  road('secondary', [[0, -200], [0, 0], [0, 200]], { name: 'Wood Street' }),
  road('motorway', [[-200, 400], [200, 400]]),
  road('primary', [[300, 0], [400, 0]], { bridge: true }),
  road('primary', [[500, 0], [600, 0]], { tunnel: true }),
]);
{
  assert.equal(net.junctions.length, 1);
  assert.equal(net.junctions[0].arms.length, 4);
  assert.equal(net.bridges.length, 1);
  assert.equal(net.segs.length, 5, 'tunnels and bridges are not painted on the ground');
  const s = net.query(100, 0).seg;
  assert.ok(net.edgeDistance(100, 0) < 0);
  assert.equal(net.lift(100, 0), 0);
  assert.equal(net.lift(100, s.half + 1), CURB_HEIGHT, 'sidewalk is raised');
  assert.equal(net.lift(100, 400 + 12), 0, 'motorways have no sidewalk');
  assert.ok(s.cut0 > 0 && s.cross0, 'markings stop at the junction and a crossing is marked');
  const tight = buildRoadNetwork([road('primary', [[-100, 0], [100, 0]])], { isBlocked: (x, z) => Math.abs(z) > 6 });
  assert.ok(tight.segs[0].half <= 5, 'carriageway narrows to fit between buildings');
  const seg = { half: 6, parking: 2, lanes: 2, oneway: false };
  assert.ok(laneOffset(seg, 0) > 0 && laneOffset(seg, 0) < 4);
  assert.ok(laneOffset({ ...seg, oneway: true }, 0) < 0 && laneOffset({ ...seg, oneway: true }, 1) > 0);
  assert.equal(decodeRoads(null), null);
  assert.equal(legacyRoads([{ r: 3, c: [[0, 0], [50, 0]] }]).length, 1);
  const real = decodeRoads(JSON.parse(readFileSync(new URL('../public/data/roads.json', import.meta.url))));
  assert.ok(real.length > 5000, 'bundled road network covers the city');
  assert.ok(real.some((r) => /Fifth Avenue/.test(r.name)));
  assert.ok(real.every((r) => r.cls && r.c.every((p) => p.every(Number.isFinite))));
}

// ---- traffic on the network
{
  const scene = new THREE.Scene();
  net.blocked = () => false;
  const life = createCityLife({ buildings: [] }, () => 10, { inside: () => false }, scene, true,
    { signals: [{ id: 1, p: [0, 0] }], roads: trafficRoads(net) }, () => false, net);
  life.setFocus(new THREE.Vector3(0, 10, 0), true);
  for (let i = 0; i < 200; i++) life.update(0.05, i * 0.05, 1);
  assert.ok(life.vehicles.length > 0);
  for (const v of life.vehicles) assert.ok(net.edgeDistance(v.x, v.z) < 3, 'cars stay on the carriageway');
  for (const p of life.pedestrians) assert.ok(!p.s.fast, 'nobody walks on the motorway');
}

// ---- live mode and world weather
{
  const els = {};
  for (const id of ['city-clock', 'time-slider', 'cycle-play', 'weather-cycle', 'live-now', 'live-status']) {
    els[id] = { value: '17', checked: true, textContent: '', on: {}, attrs: {}, addEventListener(n, f) { this.on[n] = f; }, setAttribute(n, v) { this.attrs[n] = v; } };
  }
  globalThis.document = { getElementById: (id) => els[id], activeElement: null };
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(); scene.fog = new THREE.FogExp2();
  const bulb = new THREE.MeshStandardMaterial();
  const ctx = {
    scene, sky: createAtmosphere(), sun: new THREE.DirectionalLight(), hemi: new THREE.HemisphereLight(), fill: new THREE.DirectionalLight(),
    renderer: { setClearColor() {} }, sunDir: new THREE.Vector3(), lamps: [bulb],
    waterUniforms: { uWaterDay: { value: 1 }, uWaterZenith: { value: new THREE.Color() }, uWaterHorizon: { value: new THREE.Color() }, uFlow: { value: 1 }, uPrecip: { value: 0 } },
    materials: { families: {}, roadMat: {} },
  };
  let weather = 'sunny', fail = false;
  // 03:30 UTC is 22:30 the previous evening in Pittsburgh (EST).
  const now = () => new Date(Date.UTC(2027, 0, 3, 3, 30));
  const fetchLive = async () => {
    if (fail) throw new Error('offline');
    return { source: 'Open-Meteo', conditions: mapConditions({ code: 73, snowCm: 1, tempC: -3, cloudCover: 100 }) };
  };
  const cycle = createDayCycle(ctx, () => weather, (k) => { weather = k; }, { fetchLive, now });
  cycle.update(0.016);
  assert.equal(world.uWx.value.y, 0);
  await cycle.goLive();
  cycle.settle(); cycle.update(0.016);
  assert.equal(els['city-clock'].textContent, '22:30');
  assert.equal(weather, 'snow');
  assert.equal(els['weather-cycle'].checked, false);
  assert.equal(els['live-now'].attrs['aria-pressed'], 'true');
  assert.match(els['live-status'].textContent, /27°F · Open-Meteo/);
  assert.ok(world.uWx.value.y > 0.5, 'snow settles in the world');
  assert.ok(bulb.emissiveIntensity > 0, 'streamed street lamps light at night');
  els['time-slider'].value = '12'; els['time-slider'].on.input();
  assert.equal(els['live-now'].attrs['aria-pressed'], 'false', 'scrubbing leaves live mode');
  weather = 'rain'; cycle.settle(); cycle.update(0.016);
  assert.equal(world.uWx.value.x, 1);
  assert.ok(ctx.sun.intensity > 0);
  fail = true;
  weather = 'sunny'; els['weather-cycle'].checked = true;
  await cycle.goLive(); cycle.update(0.016);
  assert.equal(els['city-clock'].textContent, '22:30', 'the clock still syncs without weather');
  assert.match(els['live-status'].textContent, /unavailable/);

  const fx = createWeatherFX();
  fx.setWeather('rain');
  assert.ok(fx.root.visible && fx.root.children.every((m) => m.material.depthTest), 'precipitation is depth-tested in the world');
  fx.setWeather('sunny');
  assert.equal(fx.root.visible, false);
}

// ---- buildings carry facade data and a cheaper distant proxy
{
  const footprint = [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]];
  const b = buildArticulatedBuilding({ footprint, height: 60, baseY: 10, style: 'brick', tier: 2, facade: { ground: () => 10, frontage: () => 1 } });
  assert.ok(b.wall.attributes.aFace);
  const tris = (g) => (g ? g.index.count / 3 : 0);
  assert.ok(tris(b.far) > 0 && tris(b.far) < (tris(b.wall) + tris(b.trim)) / 2);
  const lod = createBuildingLod();
  lod.addSwapped([{ x: 0, z: 0, near: [b.wall, b.trim], far: [b.far] }], new THREE.MeshBasicMaterial(), { range: 500 });
  const m = lod.root.children[0], near = m.geometry;
  lod.update(new THREE.Vector3(2000, 0, 0));
  const far = m.geometry;
  assert.notEqual(far, near);
  lod.update(new THREE.Vector3(0, 0, 0));
  assert.equal(m.geometry, near);
  lod.setCheap(true); assert.equal(m.geometry, far);
  lod.setCheap(false); assert.equal(m.geometry, near);
}

for (const dir of ['public/imagery/', 'public/data/']) {
  const url = new URL(`../${dir}`, import.meta.url);
  for (const f of readdirSync(url)) if (dir.includes('imagery') || f === 'roads.json') assert.ok(statSync(new URL(f, url)).size < 10e6, `${f} is under 10 MB`);
}

console.log('Passed: ground-plane panning, frame governor, stable shadows, road network, lane traffic, live mode, world weather, and building LOD.');
