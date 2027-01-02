import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
/** Lamp arm points back at the carriageway. +X east, +Z south; side +1 is the mesh's positive offset. */
export function roadwayLampHeading(ux, uz, side) {
  return Math.atan2(ux * side, uz * side);
}

export function buildRooftopDetails(buildings, yFn) {
  const group = new THREE.Group();
  group.name = 'rooftop-details';
  const antennaGeoms = [];
  const domeGeoms = [];
  const spireGeoms = [];

  for (const b of buildings) {
    if (b.landmarkMesh || !b.f || b.f.length < 4) continue;
    const h = b.h || 10;
    if (h < 60) continue;
    const roof = b.roof || (h > 120 ? 'antenna' : null);
    if (!roof) continue;

    let cx = 0;
    let cz = 0;
    const n = b.f.length - 1;
    for (let i = 0; i < n; i++) {
      cx += b.f[i][0];
      cz += b.f[i][1];
    }
    cx /= n;
    cz /= n;
    const baseY = yFn(cx, cz) + h;

    if (roof === 'antenna') {
      const pole = new THREE.CylinderGeometry(0.16, 0.3, h * 0.075, 5);
      pole.translate(cx, baseY + h * 0.0375, cz);
      antennaGeoms.push(pole);
      const dish = new THREE.CylinderGeometry(1, 1, 0.25, 8);
      dish.translate(cx, baseY + h * 0.045, cz);
      antennaGeoms.push(dish);
    } else if (roof === 'spire') {
      const spire = new THREE.ConeGeometry(1.4, h * 0.055, 4);
      spire.translate(cx, baseY + h * 0.0275, cz);
      spireGeoms.push(spire);
    }
  }

  // A mast is a few centimetres of painted steel against the sky, so it reads
  // as a dark line or as nothing at all. At 0x6a6a6a with metalness 0.45 these
  // caught the sky and turned into pale flecks floating over the skyline.
  const detailMat = new THREE.MeshStandardMaterial({
    color: 0x2c2d2f,
    roughness: 0.72,
    metalness: 0.2,
  });
  const spireMat = new THREE.MeshStandardMaterial({
    color: 0x4a4a46,
    roughness: 0.7,
    metalness: 0.15,
  });

  if (antennaGeoms.length) {
    const merged = mergeGeometries(antennaGeoms, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, detailMat);
      mesh.castShadow = true;
      group.add(mesh);
      for (const g of antennaGeoms) g.dispose();
    }
  }
  if (spireGeoms.length) {
    const merged = mergeGeometries(spireGeoms, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, spireMat);
      mesh.castShadow = true;
      group.add(mesh);
      for (const g of spireGeoms) g.dispose();
    }
  }
  return group;
}
