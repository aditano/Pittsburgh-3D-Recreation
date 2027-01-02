import * as THREE from 'three';
import { world, WORLD_UNIFORMS_GLSL, NOISE_GLSL, HAZE_GLSL } from './world-shading.js';

/**
 * Precipitation that lives in the world.
 *
 * Every drop and flake has a fixed world-space path. The field is tiled and
 * only the tiles around the camera are drawn, in three nested shells, so moving
 * the camera gives true parallax and buildings occlude what falls behind them.
 * Particles stop at the roof or ground beneath them, are lit by the sky and by
 * street lights, and rain throws up splashes where it lands.
 */
const VERT = /* glsl */ `
${WORLD_UNIFORMS_GLSL}
${NOISE_GLSL}
${HAZE_GLSL}
attribute vec4 aSeed;
attribute float aShell;
uniform float uSnow;
uniform float uAmount;
uniform float uPix;
uniform vec3 uFocus;
varying vec2 vQ;
varying vec4 vCol;
varying float vKind;
void main() {
  float size = aShell < 0.5 ? 22.0 : aShell < 1.5 ? 70.0 : 240.0;
  vec3 box = vec3(size, size * 0.8, size);
  float speed = mix(9.0, 1.3, uSnow) * (0.8 + 0.4 * aSeed.w);
  vec3 vel = vec3(uWind.x, -speed, uWind.y) * vec3(mix(0.6, 0.8, uSnow), 1.0, mix(0.6, 0.8, uSnow));
  vec3 p = aSeed.xyz * box + vel * uWx.w;
  if (uSnow > 0.5) {
    float ph = aSeed.w * 40.0;
    p.x += sin(uWx.w * 1.3 + ph) * 0.35;
    p.z += cos(uWx.w * 1.1 + ph * 1.7) * 0.35;
  }
  vec3 centre = cameraPosition + uFocus * size * 0.3;
  p = centre + mod(p - centre + box * 0.5, box) - box * 0.5;
  vec2 uv = (p.xz - uWorldRect.xy) * uWorldRect.zw;
  float ground = textureLod(uHeightMap, uv, 0.0).g;
  vec3 toCam = cameraPosition - p;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec3 rel = abs(p - centre) / (box * 0.5);
  float edge = 1.0 - smoothstep(0.7, 1.0, max(rel.x, max(rel.y, rel.z)));
  float alive = step(ground, p.y) * step(fract(aSeed.w * 7.13 + aSeed.x), uAmount);
  float px = dist * uPix;
  vec3 pos;
  float alpha;
  if (uSnow > 0.5) {
    float r = 0.006 + 0.008 * aSeed.x * aSeed.y + 0.003;
    r *= 1.0 + aShell * 1.2;
    float rr = max(r, px * 0.9);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), V));
    vec3 up = cross(V, right);
    pos = p + (right * position.x + up * position.y) * rr;
    alpha = 0.85 * clamp(r / rr * 1.5, 0.2, 1.0);
  } else {
    vec3 axis = normalize(vel);
    float len = speed * 0.022 * (1.0 + aShell * 0.8);
    float w = 0.0016 * (1.0 + aShell * 2.0);
    float ww = max(w, px * 0.6);
    vec3 right = normalize(cross(axis, V));
    pos = p + right * position.x * ww + axis * position.y * len;
    alpha = 0.22 * clamp(w / ww * 2.2, 0.3, 1.0);
  }
  alpha *= edge * alive * smoothstep(1.0, 3.0, dist) * (1.0 - aShell * 0.22);
  float lamp = textureLod(uWorldMap, uv, 0.0).g * uNight.z * (1.0 - smoothstep(4.0, 16.0, p.y - ground));
  vec3 lightC = uAmbient * 1.25 + uSunColor * 0.12 + vec3(1.0, 0.7, 0.4) * lamp * 0.9 + vec3(0.02, 0.022, 0.03);
  vCol = vec4(wApplyHaze(lightC * mix(0.9, 1.15, uSnow), cameraPosition, p), alpha);
  vQ = position.xy;
  gl_Position = alpha < 0.003 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(pos, 1.0);
}`;

const FRAG = /* glsl */ `
uniform float uSnow;
varying vec2 vQ;
varying vec4 vCol;
void main() {
  float a = uSnow > 0.5
    ? smoothstep(1.0, 0.25, length(vQ))
    : (1.0 - abs(vQ.x)) * (1.0 - vQ.y * vQ.y);
  gl_FragColor = vec4(vCol.rgb, vCol.a * a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const SPLASH_VERT = /* glsl */ `
${WORLD_UNIFORMS_GLSL}
${NOISE_GLSL}
attribute vec4 aSeed;
uniform float uAmount;
uniform vec3 uFocus;
varying vec2 vQ;
varying vec4 vCol;
void main() {
  float t = uWx.w * 2.6 + aSeed.w * 10.0;
  float age = fract(t);
  vec2 jump = wHash2(aSeed.xy * 91.0 + floor(t));
  vec2 c = cameraPosition.xz + uFocus.xz * 14.0;
  vec2 xz = c + mod(jump * 44.0 - c, 44.0) - 22.0;
  vec2 uv = (xz - uWorldRect.xy) * uWorldRect.zw;
  vec2 hm = textureLod(uHeightMap, uv, 0.0).rg;
  // Only on open ground, where the height field matches the surface.
  float ok = step(hm.g - max(hm.r, 0.15), 0.6) * step(aSeed.z, uAmount);
  vec3 p = vec3(xz.x, max(hm.r, 0.15) + 0.12, xz.y);
  vec3 V = normalize(cameraPosition - p);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), V) + 1e-4);
  float s = 0.025 + age * 0.04;
  p += right * position.x * s + vec3(0.0, (position.y * 0.5 + 0.5) * s, 0.0);
  vQ = position.xy;
  float lamp = textureLod(uWorldMap, uv, 0.0).g * uNight.z;
  vCol = vec4(uAmbient * 1.3 + vec3(1.0, 0.7, 0.4) * lamp, (1.0 - age) * 0.3 * ok * (1.0 - smoothstep(12.0, 28.0, distance(cameraPosition, p))));
  gl_Position = ok < 0.5 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const SPLASH_FRAG = /* glsl */ `
varying vec2 vQ;
varying vec4 vCol;
void main() {
  vec2 q = vec2(vQ.x, vQ.y * 0.5 + 0.5);
  // A brief soft burst of spray.
  float crown = smoothstep(1.0, 0.0, length(q * vec2(1.0, 1.2))) * (0.6 + 0.4 * sin(atan(q.y, q.x + 1e-4) * 9.0));
  gl_FragColor = vec4(vCol.rgb, vCol.a * crown);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Shafts of rain or snow hanging under the cloud base, seen from the air.
const CURTAIN_VERT = /* glsl */ `
${WORLD_UNIFORMS_GLSL}
attribute vec4 aSeed;
uniform vec3 uFocus;
varying vec2 vQ;
varying vec4 vCol;
varying float vSeed;
void main() {
  float span = 9000.0;
  vec2 c = cameraPosition.xz;
  vec2 w = aSeed.xy * span + uWind * uWx.w * 3.0;
  vec2 xz = c + mod(w - c, span) - span * 0.5;
  vec3 p = vec3(xz.x, 450.0, xz.y);
  vec3 V = cameraPosition - p;
  float d = length(V);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), V) + 1e-4);
  p += right * position.x * (500.0 + 500.0 * aSeed.z) + vec3(0.0, position.y * 520.0, 0.0);
  vQ = position.xy;
  vSeed = aSeed.w;
  vCol = vec4(uHazeColor * 0.82, smoothstep(500.0, 1600.0, d) * (1.0 - smoothstep(3200.0, 4500.0, d)));
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const CURTAIN_FRAG = /* glsl */ `
${WORLD_UNIFORMS_GLSL}
uniform float uAmount;
uniform float uSnow;
varying vec2 vQ;
varying vec4 vCol;
varying float vSeed;
void main() {
  vec2 q = vec2(vQ.x * 0.35 + vQ.y * 0.05 + vSeed, vQ.y * 0.04 + uWx.w * mix(0.05, 0.012, uSnow));
  float n = texture2D(uNoise, q).r * 0.7 + texture2D(uNoise, q * vec2(3.0, 1.0)).g * 0.3;
  float m = (1.0 - smoothstep(0.2, 1.0, abs(vQ.x))) * (1.0 - smoothstep(0.3, 1.0, abs(vQ.y)));
  gl_FragColor = vec4(vCol.rgb, vCol.a * m * smoothstep(0.35, 0.7, n) * 0.4 * uAmount);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function field(count, shells) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seed = new Float32Array(count * 4), shell = new Float32Array(count);
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 4; k++) seed[i * 4 + k] = rnd();
    const r = rnd();
    shell[i] = shells ? (r < 0.4 ? 0 : r < 0.75 ? 1 : 2) : 0;
  }
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  g.setAttribute('aShell', new THREE.InstancedBufferAttribute(shell, 1));
  g.instanceCount = count;
  return g;
}

const MAX_DROPS = 26000;

export function createWeatherFX() {
  const root = new THREE.Group();
  root.name = 'weather';
  const u = { ...world, uSnow: { value: 0 }, uAmount: { value: 1 }, uPix: { value: 0.001 }, uFocus: { value: new THREE.Vector3() } };
  const make = (count, vs, fs, shells, order) => {
    const m = new THREE.Mesh(field(count, shells), new THREE.ShaderMaterial({
      uniforms: u, vertexShader: vs, fragmentShader: fs, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    m.frustumCulled = false;
    m.renderOrder = order;
    root.add(m);
    return m;
  };
  const curtains = make(36, CURTAIN_VERT, CURTAIN_FRAG, false, 18);
  const drops = make(MAX_DROPS, VERT, FRAG, true, 20);
  const splashes = make(2500, SPLASH_VERT, SPLASH_FRAG, false, 19);
  root.visible = false;
  let kind = 'sunny', scale = 1, intensity = 0.8, level = 0;
  const counts = () => {
    drops.geometry.instanceCount = Math.floor(MAX_DROPS * Math.min(1, scale) * (kind === 'snow' ? 0.8 : 1));
    splashes.visible = kind === 'rain';
  };
  return {
    root,
    setWeather(next, amount = 0.8) {
      if (next !== kind) level = 0;
      kind = next;
      intensity = amount;
      root.visible = kind === 'rain' || kind === 'snow';
      u.uSnow.value = kind === 'snow' ? 1 : 0;
      counts();
    },
    setParticleScale(s) { scale = s; counts(); },
    settle() { level = 1; },
    update(dt, camera, viewH = 800) {
      if (!root.visible) return;
      level = Math.min(1, level + dt * 0.8);
      u.uAmount.value = (0.25 + 0.75 * intensity) * level;
      u.uPix.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / viewH;
      camera.getWorldDirection(u.uFocus.value);
      curtains.visible = camera.position.y > 60;
    },
  };
}

export const WEATHER_LOOK = {
  sunny: {
    horizon: 0xb8d4f0,
    zenith: 0x4a90d9,
    glow: 0xfff4d8,
    city: 0xe8f0f8,
    fog: 0x9dbcd8,
    fogDensity: 0.00009,
    clear: 0x8ec8f0,
    sun: 2.9,
    sunColor: 0xfff6e8,
    hemi: 0.4,
    fill: 0.16,
    exposure: 1.0,
    env: 0.42,
    flow: 1.0,
    precip: 0,
    cloud: 0.3, haze: 0.000055, wet: 0, snowCover: 0,
  },
  cloudy: {
    horizon: 0xc4ccd4, zenith: 0x8e9aa8, glow: 0x9aa4ae, city: 0x8a949e, fog: 0xaab4be, fogDensity: 0.00012,
    clear: 0xaab4be, sun: 0.9, sunColor: 0xe6eaf0, hemi: 0.62, fill: 0.2, exposure: 1.0, env: 0.3, flow: 1.1, precip: 0,
    cloud: 0.92, haze: 0.00017, wet: 0, snowCover: 0,
  },
  fog: {
    horizon: 0xc0c6cc, zenith: 0xa4acb4, glow: 0x9aa4ae, city: 0x8a949e, fog: 0xb4bcc4, fogDensity: 0.0006,
    clear: 0xb4bcc4, sun: 0.6, sunColor: 0xe6eaf0, hemi: 0.62, fill: 0.2, exposure: 1.0, env: 0.3, flow: 0.8, precip: 0,
    cloud: 1.0, haze: 0.0016, wet: 0.25, snowCover: 0,
  },
  rain: {
    horizon: 0x8aa0b4,
    zenith: 0x4a5c70,
    glow: 0x6a7a88,
    city: 0x6e7c88,
    fog: 0x7a8a98,
    fogDensity: 0.00016,
    clear: 0x6e8294,
    sun: 0.55,
    sunColor: 0xc8d0d8,
    hemi: 0.52,
    fill: 0.22,
    exposure: 0.92,
    env: 0.22,
    flow: 1.35,
    precip: 1,
    cloud: 1.0, haze: 0.0006, wet: 1, snowCover: 0,
  },
  snow: {
    horizon: 0xd8e2ec,
    zenith: 0xa8b8c8,
    glow: 0xe8eef4,
    city: 0xd0d8e0,
    fog: 0xc8d2dc,
    fogDensity: 0.00014,
    clear: 0xc5d0da,
    sun: 1.15,
    sunColor: 0xe8eef6,
    hemi: 0.58,
    fill: 0.2,
    exposure: 1.04,
    env: 0.28,
    flow: 0.72,
    precip: 2,
    cloud: 1.0, haze: 0.0007, wet: 0.3, snowCover: 1,
  },
};

export function applyWeatherLook(kind, ctx) {
  const look = WEATHER_LOOK[kind] || WEATHER_LOOK.sunny;
  const { sky, scene, sun, hemi, fill, renderer, waterUniforms } = ctx;
  sky.material.uniforms.uHorizon.value.setHex(look.horizon);
  sky.material.uniforms.uZenith.value.setHex(look.zenith);
  sky.material.uniforms.uGlow.value.setHex(look.glow);
  sky.material.uniforms.uCityGlow.value.setHex(look.city);
  scene.fog.color.setHex(look.fog);
  scene.fog.density = look.fogDensity;
  scene.background.setHex(look.clear);
  renderer.setClearColor(look.clear, 1);
  sun.intensity = look.sun;
  sun.color.setHex(look.sunColor);
  hemi.intensity = look.hemi;
  fill.intensity = look.fill;
  renderer.toneMappingExposure = look.exposure;
  scene.environmentIntensity = look.env;
  waterUniforms.uFlow.value = look.flow;
  waterUniforms.uPrecip.value = look.precip;
}
