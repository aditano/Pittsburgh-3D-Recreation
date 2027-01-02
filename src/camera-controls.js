import * as THREE from 'three';

const _right = new THREE.Vector3(), _fwd = new THREE.Vector3(), _off = new THREE.Vector3();

/**
 * Ground-plane offset for a drag of (dx, dy) pixels. The result never has a
 * vertical component, and the forward rate is stretched by the view's
 * obliquity so the ground stays under the cursor.
 */
export function groundPan(camera, target, dx, dy, viewHeight, out = new THREE.Vector3()) {
  _off.subVectors(camera.position, target);
  const dist = _off.length() || 1;
  const perPx = (2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, viewHeight);
  _right.setFromMatrixColumn(camera.matrix, 0);
  _right.y = 0;
  if (_right.lengthSq() < 1e-8) _right.set(1, 0, 0);
  _right.normalize();
  _fwd.set(_right.z, 0, -_right.x);
  const sinPitch = Math.max(0.3, Math.abs(_off.y) / dist);
  out.set(0, 0, 0).addScaledVector(_right, -dx * perPx).addScaledVector(_fwd, (dy * perPx) / sinPitch);
  out.y = 0;
  return out;
}

/** Make every pan gesture on an OrbitControls slide parallel to the ground. */
export function useGroundPan(controls) {
  controls.screenSpacePanning = false;
  const v = new THREE.Vector3();
  controls._pan = function (dx, dy) {
    this.object.updateMatrix();
    groundPan(this.object, this.target, dx, dy, this.domElement?.clientHeight || 800, v);
    this._panOffset.add(v);
    this._panOffset.y = 0;
  };
  return controls;
}

/**
 * Holds 60 fps by trading resolution. Steps down quickly when frames run long
 * and back up slowly, with a lockout so it cannot oscillate.
 */
export function createFrameGovernor({ apply, min = 0.6, target = 1000 / 60 }) {
  let scale = 1, acc = 0, n = 0, good = 0, hold = 0, enabled = true, ceiling = 1, sinceDrop = 1e9, before = 0, stuck = false;
  return {
    get scale() { return scale; },
    set enabled(v) { enabled = v; if (!v && scale !== 1) { scale = 1; apply(1); } },
    get enabled() { return enabled; },
    reset() { scale = 1; ceiling = 1; acc = n = good = hold = before = 0; stuck = false; },
    frame(ms) {
      if (!enabled || stuck || ms > 250 || ms <= 0) return;
      sinceDrop += ms;
      if (hold > 0) { hold -= ms; return; }
      acc += ms; n++;
      if (acc < 1000) return;
      const avg = acc / n;
      acc = n = 0;
      if (scale <= min && avg > target * 1.12 && avg > before * 0.92) {
        // Fewer pixels bought nothing: the limit is the CPU or a capped
        // display, so give the sharpness back.
        stuck = true; scale = 1; apply(1);
      } else if (avg > target * 1.12 && scale > min) {
        if (scale === 1) before = avg;
        // A drop soon after a rise means that level is out of reach.
        if (sinceDrop < 0) ceiling = scale - 0.05;
        scale = Math.max(min, +(scale - (avg > target * 1.5 ? 0.15 : 0.08)).toFixed(2));
        good = 0; hold = 500; sinceDrop = 0;
        apply(scale);
      } else if (avg < target * 1.04) {
        if (++good >= 4 && scale < ceiling) {
          scale = Math.min(ceiling, +(scale + 0.05).toFixed(2));
          good = 0; hold = 500; sinceDrop = -6000;
          apply(scale);
        }
      } else good = 0;
    },
  };
}
