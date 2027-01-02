import * as THREE from 'three';

/**
 * USGS public-domain orthoimagery of the city, baked by scripts/bake-imagery.py.
 * It drives distant ground colour, roof tone and tree placement. Every consumer
 * has a procedural fallback, so a failed download only loses detail.
 */
export const imagery = {
  uImgWide: { value: null },
  uImgCore: { value: null },
  uImgFar: { value: null },
  uImgWideRect: { value: new THREE.Vector4(-6300, -6000, 1 / 15000, 1 / 11200) },
  uImgCoreRect: { value: new THREE.Vector4(-2400, -2800, 1 / 8192, 1 / 5120) },
  uImgFarRect: { value: new THREE.Vector4(-30000, -30000, 1 / 60000, 1 / 60000) },
  uImgOn: { value: 0 },
};

export const IMAGERY_GLSL = /* glsl */ `
uniform sampler2D uImgWide;
uniform sampler2D uImgCore;
uniform sampler2D uImgFar;
uniform vec4 uImgWideRect;
uniform vec4 uImgCoreRect;
uniform vec4 uImgFarRect;
uniform float uImgOn;
float wRectMask(vec2 uv, float e) {
  vec2 m = smoothstep(vec2(0.0), vec2(e), uv) * smoothstep(vec2(0.0), vec2(e), 1.0 - uv);
  return m.x * m.y;
}
/** Orthophoto radiance turned into a plausible albedo. */
vec3 wImgAlbedo(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, 1.35), 0.0);
  return c * 0.62;
}
`;

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`imagery ${url}`));
    img.src = url;
  });
}

function toTexture(img, renderer, maxSize) {
  let src = img;
  if (img.width > maxSize) {
    src = document.createElement('canvas');
    src.width = maxSize;
    src.height = Math.round((img.height * maxSize) / img.width);
    src.getContext('2d').drawImage(img, 0, 0, src.width, src.height);
  }
  const t = new THREE.Texture(src);
  t.flipY = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  t.needsUpdate = true;
  return t;
}

function sampler(img, rect, width) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = Math.round((width * rect.d) / rect.w);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  return (x, z, out) => {
    const u = Math.floor(((x - rect.minX) / rect.w) * c.width), v = Math.floor(((z - rect.minZ) / rect.d) * c.height);
    if (u < 0 || v < 0 || u >= c.width || v >= c.height) return null;
    const i = (v * c.width + u) * 4;
    out[0] = px[i]; out[1] = px[i + 1]; out[2] = px[i + 2];
    return out;
  };
}

/** Resolves to a CPU sampler (sRGB 0..255) or null when imagery is unavailable. */
export async function loadImagery(renderer, { constrained = false, base = './imagery/' } = {}) {
  try {
    const res = await fetch(`${base}manifest.json`);
    if (!res.ok) return null;
    const { layers } = await res.json();
    const [wide, core, far] = await Promise.all(['wide', 'core', 'horizon'].map((k) => loadImage(base + layers[k].file)));
    const max = constrained ? 2048 : Math.min(4096, renderer.capabilities.maxTextureSize);
    const set = (tex, rect, img, l) => {
      imagery[tex].value = toTexture(img, renderer, max);
      imagery[rect].value.set(l.minX, l.minZ, 1 / l.w, 1 / l.d);
    };
    set('uImgWide', 'uImgWideRect', wide, layers.wide);
    set('uImgCore', 'uImgCoreRect', core, layers.core);
    set('uImgFar', 'uImgFarRect', far, layers.horizon);
    imagery.uImgOn.value = 1;
    const a = sampler(core, layers.core, 2048), b = sampler(wide, layers.wide, 2048);
    const out = [0, 0, 0];
    return (x, z) => a(x, z, out) || b(x, z, out);
  } catch (err) {
    console.warn('Orthoimagery unavailable, using procedural ground.', err);
    return null;
  }
}
