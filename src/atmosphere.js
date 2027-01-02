import * as THREE from 'three';
import { world, WORLD_UNIFORMS_GLSL, NOISE_GLSL, HAZE_GLSL } from './world-shading.js';

/**
 * Sky dome for the city: graded scattering colours, a sun disc, and a lit
 * cloud deck projected onto a plane 1.6 km up. Output is scene-linear and goes
 * through the same tone mapping as everything else, and the horizon is the
 * same haze colour the terrain fades into.
 */
export function createAtmosphere() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const uniforms = {
    ...world,
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uTrueSun: { value: new THREE.Vector3(0, 1, 0) },
    uHorizon: { value: new THREE.Color() },
    uZenith: { value: new THREE.Color() },
    uGlow: { value: new THREE.Color() },
    uCityGlow: { value: new THREE.Color() },
    uFogColor: { value: new THREE.Color() },
    uFogBlend: { value: 1 },
    uDay: { value: 1 },
    uCloudLit: { value: new THREE.Color(1, 1, 1) },
    uCloudDark: { value: new THREE.Color(0.5, 0.5, 0.6) },
    uDusk: { value: 0 },
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uProbe: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    depthTest: true,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: `varying vec2 vNdc;
      void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.99999, 1.0); }`,
    fragmentShader: /* glsl */ `
      ${WORLD_UNIFORMS_GLSL}
      ${NOISE_GLSL}
      ${HAZE_GLSL}
      uniform vec3 uTrueSun, uCloudLit, uCloudDark, uGlow;
      uniform float uDay, uDusk, uProbe;
      uniform mat4 uInvProj, uCamWorld;
      varying vec2 vNdc;
      float cloudField(vec2 p, float lod) {
        float a = textureLod(uNoise, p, lod).r;
        float b = textureLod(uNoise, p * 2.7 + 0.31, lod).g;
        float c = textureLod(uNoise, p * 7.3 + 0.77, lod + 0.5).b;
        return a * 0.58 + b * 0.29 + c * 0.13;
      }
      void main() {
        vec3 dir;
        if (uProbe > 0.5) {
          vec2 uv = vNdc * 0.5 + 0.5;
          float phi = (uv.x - 0.5) * 6.2831853, th = (uv.y - 0.5) * 3.1415927;
          dir = vec3(cos(th) * cos(phi), sin(th), cos(th) * sin(phi));
        } else {
          vec4 v = uInvProj * vec4(vNdc, 0.5, 1.0);
          dir = normalize(mat3(uCamWorld) * normalize(v.xyz / v.w));
        }
        float y = max(dir.y, 0.0);
        vec3 col = mix(uSkyHorizon, uSkyZenith, 1.0 - exp(-y * 4.2));
        float mu = max(dot(dir, uTrueSun), 0.0);
        // Warm band toward the sun around sunrise and sunset.
        vec2 sh = normalize(uTrueSun.xz + 1e-5), dh = normalize(dir.xz + 1e-5);
        float toward = dot(sh, dh) * 0.5 + 0.5;
        col += uGlow * uDusk * pow(toward, 3.0) * exp(-y * 7.0) * 0.9;
        col += uGlow * (pow(mu, 8.0) * 0.10 + pow(mu, 64.0) * 0.35) * (1.0 - uNight.w * 0.8);
        float cover = uNight.w;
        // Stars and moon.
        if (uDay < 0.6 && uProbe < 0.5) {
          vec2 sp = dir.xz / (dir.y + 0.4) * 260.0;
          float st = wHash(floor(sp));
          float star = step(0.9965, st) * smoothstep(0.5, 0.0, length(fract(sp) - 0.5));
          col += vec3(0.5, 0.55, 0.7) * star * (1.0 - uDay * 1.6) * smoothstep(0.05, 0.4, dir.y) * (1.0 - cover);
          float md = dot(dir, normalize(vec3(0.5, 0.55, 0.65)));
          col += vec3(0.9, 0.95, 1.1) * (smoothstep(0.99985, 0.9999, md) * 2.0 + pow(max(md, 0.0), 300.0) * 0.05) * (1.0 - uDay);
        }
        if (uProbe < 0.5) col += uGlow * smoothstep(0.99988, 0.99994, mu) * 18.0 * uDay * (1.0 - smoothstep(0.5, 0.9, cover));

        if (dir.y > 0.005) {
          float t = (1600.0 - min(cameraPosition.y, 1200.0) * 0.5) / (dir.y + 0.03);
          vec2 p = (cameraPosition.xz * (1.0 - uProbe) + dir.xz * t) * 0.00011 + uWind * uWx.w * 0.0006;
          float lod = clamp(log2(t / 900.0), 0.0, 5.0) + uProbe * 3.0;
          float f = cloudField(p, lod);
          float th = mix(0.66, 0.22, cover);
          float dens = smoothstep(th, th + mix(0.10, 0.3, cover), f);
          dens = max(dens, smoothstep(0.75, 1.0, cover));
          if (dens > 0.001) {
            vec2 toSun = sh * 0.018;
            float f2 = cloudField(p + toSun, lod + 1.0);
            float thick = clamp((f - th) * 4.0, 0.0, 1.0);
            float lightT = clamp(0.62 + (f - f2) * 9.0 - thick * 0.35, 0.0, 1.0);
            lightT = mix(lightT, 0.25 + (f - 0.5) * 1.6, smoothstep(0.7, 1.0, cover));
            vec3 cc = mix(uCloudDark, uCloudLit, clamp(lightT, 0.0, 1.0));
            cc += uGlow * pow(mu, 6.0) * 0.5 * (1.0 - thick) * (1.0 - cover * 0.7);
            float fade = smoothstep(0.0, 0.16, dir.y);
            col = mix(col, mix(wHazeTint(dir), cc, 0.35 + 0.65 * fade), dens * smoothstep(0.005, 0.08, dir.y));
          }
        }
        // Meet the terrain haze exactly at the horizon.
        col = mix(col, wHazeTint(dir), 1.0 - smoothstep(-0.01, 0.10 + uHaze.x * 120.0, dir.y));
        if (uProbe > 0.5 && dir.y < 0.0) col = mix(col, uHazeColor * vec3(0.32, 0.30, 0.27), smoothstep(0.0, -0.15, dir.y));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  // Drawn after the opaque city so covered pixels are rejected by depth.
  mesh.renderOrder = 1000;
  mesh.onBeforeRender = (_r, _s, camera) => {
    uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    uniforms.uCamWorld.value.copy(camera.matrixWorld);
  };
  return mesh;
}

/** Neutral sky-over-ground probe. Its strength and tint follow the time of day through the lights. */
export function createSkyProbe() {
  const w = 64, h = 32, data = new Uint16Array(w * h * 4);
  const top = [0.42, 0.58, 0.9], hor = [0.85, 0.88, 0.92], gnd = [0.2, 0.18, 0.16];
  for (let j = 0; j < h; j++) {
    const y = (j / (h - 1)) * 2 - 1;
    for (let i = 0; i < w; i++) {
      for (let k = 0; k < 3; k++) {
        const v = y >= 0 ? top[k] + (hor[k] - top[k]) * Math.exp(-y * 4) : hor[k] + (gnd[k] - hor[k]) * Math.min(1, -y * 6);
        data[(j * w + i) * 4 + k] = THREE.DataUtils.toHalfFloat(v);
      }
      data[(j * w + i) * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
