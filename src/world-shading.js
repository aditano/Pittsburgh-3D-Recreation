import * as THREE from 'three';

/**
 * One lighting and weather model shared by every lit material in the city.
 *
 * It is installed once, globally, through three's shader chunks and the
 * Material prototype, so bridges, stadiums, vehicles and facades all get the
 * same aerial perspective, cascaded sun shadow, sky occlusion, street light,
 * wetness and snow without each builder opting in.
 */

/** Extent covered by the world maps (metres). */
export const WORLD = { minX: -6300, minZ: -6000, w: 15000, d: 11200 };

function solid(r, g, b, a) {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  t.needsUpdate = true;
  return t;
}

export const world = {
  // x wetness, y snow cover, z falling rain, w time (s)
  uWx: { value: new THREE.Vector4(0, 0, 0, 0) },
  // x night 0..1, y interior glow 0..1, z street light gain, w cloud cover
  uNight: { value: new THREE.Vector4(0, 0, 0, 0.3) },
  // x haze density /m, y height falloff /m, z sun in-scatter, w max opacity
  uHaze: { value: new THREE.Vector4(0.00016, 0.0016, 0.5, 0.97) },
  uHazeColor: { value: new THREE.Color(0.6, 0.7, 0.85) },
  uHazeSun: { value: new THREE.Color(1, 0.9, 0.75) },
  uSunW: { value: new THREE.Vector3(0, 1, 0) },
  uSkyZenith: { value: new THREE.Color(0.1, 0.25, 0.6) },
  uSkyHorizon: { value: new THREE.Color(0.6, 0.7, 0.85) },
  uWind: { value: new THREE.Vector2(2.5, 1) },
  // r sky visibility at ground, g street light, b mean occluder height / 255 m, a urban paving
  uWorldMap: { value: solid(255, 0, 0, 0) },
  // r terrain height, g top-of-surface height
  uHeightMap: { value: solid(0, 0, 0, 0) },
  uNoise: { value: solid(128, 128, 128, 128) },
  uWorldRect: { value: new THREE.Vector4(WORLD.minX, WORLD.minZ, 1 / WORLD.w, 1 / WORLD.d) },
  // Ambient radiance arriving from above, for custom reflections and unlit effects.
  uAmbient: { value: new THREE.Color(0.5, 0.55, 0.65) },
  uSunColor: { value: new THREE.Color(3, 2.8, 2.5) },
};

export const NOISE_GLSL = /* glsl */ `
float wHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 wHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}`;

export const WORLD_UNIFORMS_GLSL = /* glsl */ `
uniform vec4 uWx;
uniform vec4 uNight;
uniform vec4 uHaze;
uniform vec3 uHazeColor;
uniform vec3 uHazeSun;
uniform vec3 uSunW;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec2 uWind;
uniform sampler2D uWorldMap;
uniform sampler2D uHeightMap;
uniform sampler2D uNoise;
uniform vec4 uWorldRect;
uniform vec3 uAmbient;
uniform vec3 uSunColor;
`;

/** Exponential height fog integrated along the view ray, with sun in-scatter. */
export const HAZE_GLSL = /* glsl */ `
vec3 wHazeTint(vec3 dir) {
  float mu = max(dot(dir, uSunW), 0.0);
  return uHazeColor + uHazeSun * (uHaze.z * (0.12 * mu * mu + 0.5 * pow(mu, 12.0)));
}
float wHazeAmount(vec3 from, vec3 to) {
  vec3 d = to - from;
  float dist = length(d);
  float k = uHaze.y;
  float h0 = max(from.y, 0.0);
  float dy = d.y * k;
  float integral = abs(dy) > 0.001 ? (1.0 - exp(-dy)) / dy : 1.0;
  float optical = uHaze.x * exp(-h0 * k) * integral * dist;
  // A thin uniform layer keeps high aerial views hazy toward the horizon.
  optical += uHaze.x * 0.2 * dist;
  return min(1.0 - exp(-optical), uHaze.w);
}
vec3 wApplyHaze(vec3 col, vec3 from, vec3 to) {
  vec3 dir = normalize(to - from + vec3(0.0, 1e-4, 0.0));
  return mix(col, wHazeTint(dir), wHazeAmount(from, to));
}`;

/** Tileable value-noise fbm packed in four independent channels. */
export function makeNoiseTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  let seed = 1337;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const acc = new Float32Array(size * size);
  for (let ch = 0; ch < 4; ch++) {
    acc.fill(0);
    let amp = 1;
    let total = 0;
    const base = ch === 3 ? 32 : ch === 2 ? 8 : 4;
    for (let cells = base; cells <= size / 2; cells *= 2) {
      const lat = new Float32Array(cells * cells).map(rnd);
      const s = size / cells;
      for (let y = 0; y < size; y++) {
        const fy = y / s, y0 = Math.floor(fy), ty = fy - y0, wy = ty * ty * (3 - 2 * ty);
        const r0 = (y0 % cells) * cells, r1 = ((y0 + 1) % cells) * cells;
        for (let x = 0; x < size; x++) {
          const fx = x / s, x0 = Math.floor(fx), tx = fx - x0, wx = tx * tx * (3 - 2 * tx);
          const c1 = (x0 + 1) % cells;
          const a = lat[r0 + x0] + (lat[r0 + c1] - lat[r0 + x0]) * wx;
          const b = lat[r1 + x0] + (lat[r1 + c1] - lat[r1 + x0]) * wx;
          acc[y * size + x] += (a + (b - a) * wy) * amp;
        }
      }
      total += amp;
      amp *= 0.55;
    }
    let lo = Infinity, hi = -Infinity;
    for (const v of acc) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let i = 0; i < acc.length; i++) data[i * 4 + ch] = Math.round(((acc[i] - lo) / (hi - lo)) * 255);
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

const FRAG_PARS = /* glsl */ `
#define W_SHADING
${WORLD_UNIFORMS_GLSL}
${NOISE_GLSL}
${HAZE_GLSL}
varying vec3 vWPos;
float wSnowKeep = 1.0;
float wWetKeep = 1.0;
float wAO = 1.0;
float wLamp = 1.0;
vec3 wExtraSpec = vec3(0.0);
vec2 wUv(vec2 p) { return (p - uWorldRect.xy) * uWorldRect.zw; }
/** Analytic surroundings for glossy surfaces: sky above, city and ground below. */
vec3 wSurround(vec3 r, float open) {
  vec3 sky = mix(uSkyHorizon, uSkyZenith, sqrt(clamp(r.y, 0.0, 1.0)));
  vec3 city = uAmbient * vec3(0.22, 0.2, 0.18) + vec3(0.05, 0.035, 0.02) * uNight.x;
  return mix(city, sky, smoothstep(0.35 * (1.0 - open) - 0.05, 0.55 * (1.0 - open) + 0.12, r.y));
}
`;

const SURFACE = /* glsl */ `
vec3 wN = inverseTransformDirection(normal, viewMatrix);
vec4 wMap = texture2D(uWorldMap, wUv(vWPos.xz));
float wAbove = vWPos.y - texture2D(uHeightMap, wUv(vWPos.xz)).r;
float wUp = smoothstep(0.55, 0.85, wN.y);
#ifndef W_NO_WEATHER
if (uWx.x > 0.001) {
  float wet = uWx.x * wWetKeep * mix(0.45, 1.0, wUp);
  diffuseColor.rgb *= mix(1.0, 0.58, wet * (1.0 - metalnessFactor));
  roughnessFactor = mix(roughnessFactor, min(roughnessFactor, mix(0.5, 0.24, wUp)), wet);
}
if (uWx.y > 0.001) {
  float sn = textureLod(uNoise, vWPos.xz * 0.045, 0.0).r * 0.6 + textureLod(uNoise, vWPos.xz * 0.31, 0.0).g * 0.4;
  float cover = smoothstep(0.35, 0.75, wN.y) * uWx.y * wSnowKeep;
  cover = smoothstep(0.12, 0.5, cover + (sn - 0.5) * 0.5 * (1.0 - cover * 0.6));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.83, 0.88) * (0.92 + sn * 0.12), cover);
  roughnessFactor = mix(roughnessFactor, 0.82, cover);
  metalnessFactor *= 1.0 - cover;
}
#endif
`;

const LIGHTING = /* glsl */ `
{
  // Sky visibility baked from the building massing, released with height.
  float occH = max(wMap.b * 255.0, 6.0);
  float open = clamp(wAbove / (occH * 1.15), 0.0, 1.0);
  float vis = mix(wMap.r, 1.0, open * open * (3.0 - 2.0 * open));
  vis = mix(0.5, 1.0, vis) * wAO;
  irradiance *= vis;
  #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
  iblIrradiance *= vis;
  radiance *= mix(vis, 1.0, 0.25);
  #endif
  // Street lighting as irradiance, so it lights albedo like a real lamp.
  float lamp = wMap.g * uNight.z * wLamp * (1.0 - smoothstep(5.0, 18.0, wAbove));
  irradiance += vec3(1.0, 0.62, 0.30) * lamp * lamp * (0.25 + 0.75 * wUp) * 1.4;
}
`;

const CASCADE_FN = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( W_SHADING )
float wEdge(vec4 c) {
  vec2 e = abs(c.xy / c.w * 2.0 - 1.0);
  return max(e.x, e.y);
}
float wCascadeShadow() {
  DirectionalLightShadow n = directionalLightShadows[0];
  DirectionalLightShadow f = directionalLightShadows[1];
  float en = wEdge(vDirectionalShadowCoord[0]);
  float ef = wEdge(vDirectionalShadowCoord[1]);
  float farS = 1.0;
  float nearS = 1.0;
  if (en < 1.0) nearS = getShadow(directionalShadowMap[0], n.shadowMapSize, n.shadowIntensity, n.shadowBias, n.shadowRadius, vDirectionalShadowCoord[0]);
  if (en > 0.82) {
    farS = getShadow(directionalShadowMap[1], f.shadowMapSize, f.shadowIntensity, f.shadowBias, f.shadowRadius, vDirectionalShadowCoord[1]);
    farS = mix(farS, 1.0, smoothstep(0.85, 1.0, ef));
  }
  return mix(nearS, farS, smoothstep(0.82, 0.98, en));
}
#endif
`;

function patch(src, needle, repl) {
  if (!src.includes(needle)) throw new Error(`world-shading: missing ${needle}`);
  return src.replace(needle, repl);
}

let installed = false;

function inject(shader, material) {
  if (!material.isMeshStandardMaterial && !material.isMeshLambertMaterial && !material.isMeshPhongMaterial && !material.isMeshBasicMaterial) return;
  if (material.userData.noWorld) return;
  Object.assign(shader.uniforms, world);
  const lit = !!material.isMeshStandardMaterial;
  const opts = material.userData.world || {};
  if (opts.uniforms) Object.assign(shader.uniforms, opts.uniforms);
  if (opts.vertexPre) shader.vertexShader = patch(shader.vertexShader, '#include <begin_vertex>', `#include <begin_vertex>\n${opts.vertexPre}`);
  if (opts.vertexColor) shader.vertexShader = patch(shader.vertexShader, '#include <color_vertex>', `#include <color_vertex>\n${opts.vertexColor}`);
  shader.vertexShader = patch(shader.vertexShader, '#include <common>', '#include <common>\nvarying vec3 vWPos;\n' + (opts.vertexPars || ''));
  shader.vertexShader = patch(shader.vertexShader, '#include <project_vertex>', `#include <project_vertex>
  {
    vec4 wp = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
    #endif
    vWPos = (modelMatrix * wp).xyz;
  }
  ${opts.vertexMain || ''}`);
  let f = shader.fragmentShader;
  f = patch(f, '#include <common>', `#include <common>\n${opts.defines || ''}\n${FRAG_PARS}\n${opts.pars || ''}`);
  if (lit) {
    f = patch(f, '#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>\n${CASCADE_FN}`);
    if (opts.color) f = patch(f, '#include <color_fragment>', `#include <color_fragment>\n${opts.color}`);
    f = patch(f, '#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${opts.surface || ''}\n${SURFACE}`);
    let begin = THREE.ShaderChunk.lights_fragment_begin;
    const orig = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
    begin = patch(begin, orig, `#if NUM_DIR_LIGHT_SHADOWS > 1
      #if UNROLLED_LOOP_INDEX == 0
      directLight.color *= ( directLight.visible && receiveShadow ) ? wCascadeShadow() : 1.0;
      #else
      directLight.visible = false;
      #endif
      #else
      ${orig}
      #endif`);
    const call = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
    const at = begin.lastIndexOf(call);
    if (at < begin.indexOf('getDirectionalLightInfo')) throw new Error('world-shading: missing directional light call');
    begin = begin.slice(0, at) + `#if !( defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX == 1 )
      ${call}
      #endif` + begin.slice(at + call.length);
    f = patch(f, '#include <lights_fragment_begin>', begin);
    f = patch(f, '#include <lights_fragment_end>', `${LIGHTING}\n${opts.light || ''}\n#include <lights_fragment_end>\nreflectedLight.indirectSpecular += wExtraSpec;\n${opts.post || ''}`);
    // Specular fireflies from sub-pixel glints are what bloom turns into
    // full-screen flashes while the camera moves. Soft-limit them at the source.
    f = patch(f, 'vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;',
      `vec3 wSpec = reflectedLight.directSpecular;
      float wPeak = max(max(wSpec.r, wSpec.g), wSpec.b);
      wSpec *= wPeak > 1.5 ? (1.5 + (wPeak - 1.5) / (1.0 + (wPeak - 1.5) * 0.6)) / wPeak : 1.0;
      vec3 totalSpecular = wSpec + reflectedLight.indirectSpecular;`);
    f = patch(f, '#include <opaque_fragment>', `outgoingLight = clamp(outgoingLight, vec3(0.0), vec3(24.0));
    #ifdef USE_FOG
    outgoingLight = wApplyHaze(outgoingLight, cameraPosition, vWPos);
    #endif
    #include <opaque_fragment>`);
    f = patch(f, '#include <fog_fragment>', '');
  } else {
    const haze = material.blending === THREE.AdditiveBlending
      ? 'outgoingLight *= 1.0 - wHazeAmount(cameraPosition, vWPos);'
      : 'outgoingLight = wApplyHaze(outgoingLight, cameraPosition, vWPos);';
    f = patch(f, '#include <opaque_fragment>', `${opts.unlit || ''}
    #ifdef USE_FOG
    ${haze}
    #endif
    #include <opaque_fragment>`);
    f = patch(f, '#include <fog_fragment>', '');
  }
  shader.fragmentShader = f;
}

/** Install the shared model for every material compiled from now on. */
export function installWorldShading() {
  if (installed) return;
  installed = true;
  world.uNoise.value = makeNoiseTexture();
  THREE.Material.prototype.onBeforeCompile = function (shader) {
    inject(shader, this);
  };
  THREE.Material.prototype.customProgramCacheKey = function () {
    return `w1|${this.userData.world?.key || ''}|${this.userData.noWorld ? 1 : 0}|${this.blending === THREE.AdditiveBlending ? 1 : 0}`;
  };
}

/** Attach material-specific GLSL that runs inside the shared model. */
export function extendMaterial(material, opts) {
  material.userData.world = opts;
  material.needsUpdate = true;
  return material;
}

/** Make sure a material with its own compile hook also gets the shared model. */
export function adoptMaterial(material) {
  if (!Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile') || material.userData.adopted) return;
  if (material.onBeforeCompile.chained) return;
  const own = material.onBeforeCompile;
  const ownKey = material.customProgramCacheKey.call(material);
  material.userData.adopted = true;
  material.onBeforeCompile = function (shader, renderer) {
    inject(shader, this);
    own.call(this, shader, renderer);
  };
  material.customProgramCacheKey = () => `w1|${material.userData.world?.key || ''}|${ownKey}`;
  material.needsUpdate = true;
}
