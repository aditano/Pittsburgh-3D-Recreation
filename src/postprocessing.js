import { WebGLRenderTarget, HalfFloatType } from 'three';

/**
 * Release GPU resources owned by the postprocessing chain.
 *
 * three r170 EffectComposer.dispose() frees its ping-pong targets and the
 * internal copy pass, but not passes added with addPass. UnrealBloomPass owns
 * a mip chain of half-float targets, and its own dispose() leaves the
 * luminosity high-pass material allocated.
 */
export function disposePass(pass) {
  if (!pass) return;
  const highPass = pass.materialHighPassFilter ?? null;
  if (typeof pass.dispose === 'function') pass.dispose();
  if (highPass && typeof highPass.dispose === 'function') highPass.dispose();
}

export function disposeComposerResources(composer) {
  if (!composer) return;
  for (const pass of composer.passes ?? []) disposePass(pass);
  if (typeof composer.dispose === 'function') composer.dispose();
}

/**
 * Stable bloom input. The stock high-pass takes one bilinear tap per half-res
 * pixel with no ceiling, so a single sub-pixel highlight pops in and out of the
 * whole bloom chain as the camera moves. This averages four taps with
 * brightness weighting and caps the energy any one pixel can contribute.
 */
export function stabilizeBloom(pass) {
  const mat = pass.materialHighPassFilter;
  mat.fragmentShader = /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float luminosityThreshold;
    uniform float smoothWidth;
    varying vec2 vUv;
    vec3 tap(vec2 uv) {
      vec3 c = texture2D(tDiffuse, uv).rgb;
      if (any(isnan(c)) || any(isinf(c))) return vec3(0.0);
      c = max(c, vec3(0.0));
      float l = luminance(c);
      return c * min(1.0, 8.0 / max(l, 1e-4));
    }
    void main() {
      vec2 t = 1.0 / vec2(textureSize(tDiffuse, 0));
      vec3 a = tap(vUv + t * vec2(-1.0, -1.0)), b = tap(vUv + t * vec2(1.0, -1.0));
      vec3 c = tap(vUv + t * vec2(-1.0, 1.0)), d = tap(vUv + t * vec2(1.0, 1.0));
      vec4 w = 1.0 / (1.0 + vec4(luminance(a), luminance(b), luminance(c), luminance(d)) * 0.25);
      vec3 col = (a * w.x + b * w.y + c * w.z + d * w.w) / dot(w, vec4(1.0));
      float alpha = smoothstep(luminosityThreshold, luminosityThreshold + max(smoothWidth, 0.6), luminance(col));
      gl_FragColor = vec4(col * alpha, 1.0);
    }`;
  mat.needsUpdate = true;
  return pass;
}

let probedSamples = null;

/** Multisample count that a half-float target actually renders with here. */
export function msaaSamples(renderer) {
  if (probedSamples !== null) return probedSamples;
  probedSamples = 0;
  const gl = renderer.getContext();
  if (!renderer.capabilities.isWebGL2 || !gl.getExtension('EXT_color_buffer_float')) return 0;
  const samples = Math.min(4, renderer.capabilities.maxSamples);
  if (samples < 2) return 0;
  const target = new WebGLRenderTarget(4, 4, { type: HalfFloatType, samples });
  const previous = renderer.getRenderTarget();
  try {
    while (gl.getError() !== gl.NO_ERROR);
    renderer.setRenderTarget(target);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR) probedSamples = samples;
  } finally {
    renderer.setRenderTarget(previous);
    target.dispose();
  }
  return probedSamples;
}
