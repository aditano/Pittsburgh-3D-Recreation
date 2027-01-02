import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Buildings merged per map cell. Each cell can swap its articulated geometry
 * for a plain massing proxy, or stop drawing its smallest buildings, once the
 * camera is far enough away that the difference is a pixel or two.
 */
export function createBuildingLod() {
  const root = new THREE.Group();
  root.name = 'buildings';
  const cells = [];
  const last = new THREE.Vector3(1e9, 0, 0);

  function group(items, size) {
    const out = new Map();
    for (const it of items) {
      const k = Math.floor(it.x / size) * 1000 + Math.floor(it.z / size);
      const l = out.get(k);
      if (l) l.push(it); else out.set(k, [it]);
    }
    return out.values();
  }
  function merge(list) {
    const g = mergeGeometries(list, false);
    for (const x of list) x.dispose();
    if (g) { g.computeBoundingBox(); g.computeBoundingSphere(); }
    return g;
  }
  function mesh(g, mat) {
    const m = new THREE.Mesh(g, mat);
    m.castShadow = m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    root.add(m);
    return m;
  }

  return {
    root,
    /** items: { x, z, near: [geom], far: [geom] }. */
    addSwapped(items, mat, { size = 1600, range = 900 } = {}) {
      for (const l of group(items, size)) {
        const near = merge(l.flatMap((i) => i.near)), far = merge(l.flatMap((i) => i.far));
        if (!near || !far) continue;
        cells.push({ m: mesh(near, mat), near, far, box: near.boundingBox, range, isFar: false });
      }
    },
    /** items: { x, z, geom, weight }. Beyond `range` only the heaviest `keep` share is drawn. */
    addThinned(items, mat, { size = 1200, range = 2500, keep = 0.4, limit = Infinity } = {}) {
      for (const l of group(items, size)) {
        l.sort((a, b) => b.weight - a.weight);
        const n = Math.ceil(l.length * keep);
        let cut = 0;
        for (let i = 0; i < n; i++) cut += l[i].geom.index ? l[i].geom.index.count : l[i].geom.attributes.position.count;
        const g = merge(l.map((i) => i.geom));
        if (!g) continue;
        cells.push({ m: mesh(g, mat), cut, box: g.boundingBox, range, limit, isFar: false });
      }
    },
    /** Returns true when any cell changed. */
    update(cam, force = false) {
      if (!force && last.distanceToSquared(cam) < 900) return false;
      last.copy(cam);
      let changed = false;
      for (const c of cells) {
        const d = c.box.distanceToPoint(cam);
        const far = d > c.range * (c.isFar ? 0.92 : 1.08);
        if (c.limit) c.m.visible = d < c.limit;
        if (far === c.isFar) continue;
        c.isFar = far;
        changed = true;
        if (c.far) c.m.geometry = far ? c.far : c.near;
        else c.m.geometry.setDrawRange(0, far ? c.cut : Infinity);
      }
      return changed;
    },
    /** Draw every cell at its cheapest while `on`, for the reflection pass. */
    setCheap(on) {
      for (const c of cells) {
        if (c.far) c.m.geometry = on || c.isFar ? c.far : c.near;
        else if (on) { c.was = c.m.visible; c.m.visible = false; } else c.m.visible = c.was;
      }
    },
  };
}
