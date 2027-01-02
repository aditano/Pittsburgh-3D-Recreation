import * as THREE from 'three';

/**
 * Two cached, texel-snapped sun shadow cascades.
 *
 * The old single frustum was re-centred on the orbit target every frame with
 * no texel alignment, so every shadow edge crawled while the camera moved. Here
 * each cascade only moves in whole-texel steps, and only once the view has
 * drifted well away from its centre. Between moves the map is reused as is.
 */
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _c = new THREE.Vector3(), _f = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const DEPTH = 3000;

export function snapToTexels(center, dir, texel, out) {
  _x.crossVectors(UP, dir);
  if (_x.lengthSq() < 1e-6) _x.set(1, 0, 0);
  _x.normalize();
  _y.crossVectors(dir, _x);
  const a = center.dot(_x), b = center.dot(_y), c = center.dot(dir);
  return out.set(0, 0, 0)
    .addScaledVector(_x, Math.round(a / texel) * texel)
    .addScaledVector(_y, Math.round(b / texel) * texel)
    .addScaledVector(dir, Math.round(c / 50) * 50);
}

/** Half extent of the near cascade for a given viewing distance, in coarse steps. */
export function nearExtent(viewDist) {
  const steps = [70, 140, 280, 480];
  for (const s of steps) if (viewDist < s * 1.5) return s;
  return steps[steps.length - 1];
}

export function createSunShadows(sun, scene, size = 2048) {
  const far = new THREE.DirectionalLight(0xffffff, 0);
  far.castShadow = sun.castShadow;
  scene.add(far, far.target);
  const cascades = [sun, far].map((light, i) => {
    light.shadow.mapSize.set(size, size);
    light.shadow.autoUpdate = false;
    light.shadow.camera.near = 10;
    light.shadow.camera.far = DEPTH * 2;
    return { light, half: i ? 1800 : 280, center: new THREE.Vector3(1e9, 0, 0), dir: new THREE.Vector3(), age: 0, dirty: true };
  });
  const dir = new THREE.Vector3(0, 1, 0);

  function place(c, at, half) {
    const s = c.light.shadow, cam = s.camera;
    c.half = half;
    cam.left = cam.bottom = -half;
    cam.right = cam.top = half;
    cam.updateProjectionMatrix();
    const texel = (2 * half) / s.mapSize.x;
    snapToTexels(at, dir, texel, c.center);
    c.dir.copy(dir);
    s.normalBias = texel * 1.6;
    s.bias = -(0.05 + texel * 0.6) / (DEPTH * 2);
    c.light.target.position.copy(c.center);
    c.light.position.copy(c.center).addScaledVector(dir, DEPTH);
    c.light.updateMatrixWorld();
    c.light.target.updateMatrixWorld();
    s.needsUpdate = true;
    c.dirty = false;
    c.age = 0;
  }

  return {
    far,
    cascades,
    invalidate(nearOnly = false) { cascades[0].dirty = true; if (!nearOnly) cascades[1].dirty = true; },
    configure(enabled, mapSize) {
      for (const c of cascades) {
        c.light.castShadow = enabled;
        if (c.light.shadow.mapSize.x !== mapSize) {
          c.light.shadow.map?.dispose();
          c.light.shadow.map = null;
          c.light.shadow.mapSize.set(mapSize, mapSize);
        }
        c.dirty = true;
      }
    },
    /** `focus` is the point of interest, `viewDist` how far the camera is from it. */
    update(camera, focus, viewDist, sunDir, force = false) {
      // Keep grazing light usable for shadowing.
      dir.copy(sunDir);
      if (dir.y < 0.12) { dir.y = 0.12; }
      dir.normalize();
      if (!sun.castShadow) {
        sun.target.position.copy(focus);
        sun.position.copy(focus).addScaledVector(dir, DEPTH);
        return;
      }
      camera.getWorldDirection(_f);
      _f.y = 0;
      if (_f.lengthSq() > 1e-6) _f.normalize();
      const near = cascades[0];
      let half = nearExtent(viewDist);
      // Hysteresis so hovering on a boundary cannot flip sizes.
      if (half !== near.half && Math.abs(nearExtent(viewDist * 0.85) - near.half) * Math.abs(nearExtent(viewDist * 1.15) - near.half) === 0) half = near.half;
      const lead = viewDist < 30 ? half * 0.55 : 0;
      _c.copy(focus).addScaledVector(_f, lead);
      const wants = [[near, half, _c.clone()], [cascades[1], 1800, _c.clone().addScaledVector(_f, 700)]];
      let done = false;
      for (const [c, h, at] of wants) {
        c.age++;
        const moved = Math.hypot(at.x - c.center.x, at.z - c.center.z) > c.half * 0.22 || Math.abs(at.y - c.center.y) > 150;
        // About a third of a degree of sun travel.
        const turned = c.dir.dot(dir) < 0.99998;
        const urgent = c.dirty || !c.light.shadow.map || h !== c.half;
        if (urgent || ((moved || turned) && (force || !done))) {
          place(c, at, h);
          done = true;
        }
      }
    },
  };
}
