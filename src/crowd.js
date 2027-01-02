import * as THREE from 'three';
import { carGeometries, carLightsGeometry, personGeometry } from './models.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { extendMaterial } from './world-shading.js';

// Real traffic is mostly white, black, grey and silver.
export const CAR_PAINT = [0xb8b8b4, 0x1c1d20, 0x7d8084, 0x4a4d52, 0xa4a6a8, 0x7a1a1a, 0x23395c, 0x2a2c30, 0x6b6e72, 0xc0c0bc, 0x3d4a3c, 0x8a7a62];
const CLOTHES = [0x2b3445, 0x7c2a26, 0xc9c5bb, 0x3f5a45, 0x1f1f22, 0xc79a2c, 0x5d6f86, 0x8a6f5a, 0x6b4a6e, 0x9aa0a6];

let blobTex;
/** Soft contact shadow shared by every moving thing. */
export function contactShadowMaterial(opacity = 0.55) {
  if (!blobTex) {
    const n = 32, d = new Uint8Array(n * n * 4);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = Math.abs((i + 0.5) / n * 2 - 1), y = Math.abs((j + 0.5) / n * 2 - 1);
      const r = Math.hypot(Math.max(0, x - 0.35), Math.max(0, y - 0.35)) / 0.65;
      const a = Math.max(0, 1 - r);
      d.set([0, 0, 0, Math.round(255 * a * a * (3 - 2 * a))], (j * n + i) * 4);
    }
    blobTex = new THREE.DataTexture(d, n, n);
    blobTex.magFilter = blobTex.minFilter = THREE.LinearFilter;
    blobTex.needsUpdate = true;
  }
  const m = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, opacity, depthWrite: false, fog: false });
  m.userData.noWorld = true;
  return m;
}
export function shadowQuad(w, l) {
  return new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2).translate(0, 0.06, 0);
}

export function carMaterials() {
  return {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.25 }),
    trim: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.2 }),
  };
}

/** Two-box stand-in for cars too far away to show detail. */
function farCarGeometry() {
  const part = (w, h, l, y, z, c) => {
    const g = new THREE.BoxGeometry(w, h, l).translate(0, y, z);
    g.deleteAttribute('uv');
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(c), 3));
    return g;
  };
  return mergeGeometries([part(1.8, 0.75, 4.4, 0.6, 0, 1), part(1.5, 0.5, 2.2, 1.2, -0.3, 0.12)]);
}

function instanced(geo, mat, n, root) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.frustumCulled = false;
  m.count = n;
  root.add(m);
  return m;
}

/** Instanced traffic and pedestrians. Instances beyond draw range are dropped. */
export function createCrowd(root, cars, people) {
  const g = carGeometries(), mats = carMaterials();
  const body = instanced(g.body, mats.body, cars, root);
  const trim = instanced(g.trim, mats.trim, cars, root);
  const farBody = instanced(farCarGeometry(), mats.body, cars, root);
  const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(4, 4, 4) });
  const lights = instanced(carLightsGeometry(), lightMat, cars, root);
  const beamMat = contactShadowMaterial(0.35);
  beamMat.color.setRGB(1.0, 0.9, 0.7);
  beamMat.blending = THREE.AdditiveBlending;
  beamMat.premultipliedAlpha = false;
  const beam = instanced(shadowQuad(4.5, 11).translate(0, 0.04, 7.5), beamMat, cars, root);
  // The shared blob is black; beams need white.
  // A separate texture: clone() would share the image with the shadow blob.
  const beamTex = new THREE.DataTexture(blobTex.image.data.map((v, i) => (i % 4 === 3 ? v : 255)), 32, 32);
  beamTex.magFilter = beamTex.minFilter = THREE.LinearFilter;
  beamTex.needsUpdate = true;
  beamMat.map = beamTex;
  const carShadow = instanced(shadowQuad(2.8, 5.6), contactShadowMaterial(0.6), cars, root);
  body.receiveShadow = trim.receiveShadow = true;

  const pg = personGeometry();
  const gait = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, people) * 2), 2);
  gait.setUsage(THREE.DynamicDrawUsage);
  pg.setAttribute('aGait', gait);
  const pm = extendMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), {
    key: 'crowd',
    defines: '#define W_NO_WEATHER',
    vertexPars: 'attribute float limb; attribute float part; attribute vec2 aGait;',
    vertexColor: `#ifdef USE_INSTANCING_COLOR
      vColor.rgb = part < 0.5 ? instanceColor : part < 1.5 ? color.rgb * (0.45 + 0.6 * aGait.y) : part < 2.5 ? mix(color.rgb, vec3(0.03), step(0.6, fract(aGait.y * 7.0))) : color.rgb;
      #endif`,
    vertexPre: `if (limb != 0.0) {
      float leg = step(0.75, abs(limb));
      float pivot = mix(1.40, 0.92, leg);
      float ang = sin(aGait.x) * sign(limb) * mix(-0.45, 0.5, leg);
      float c = cos(ang), s = sin(ang);
      vec2 q = vec2(transformed.y - pivot, transformed.z);
      transformed.y = pivot + q.x * c - q.y * s;
      transformed.z = q.x * s + q.y * c;
    }`,
  });
  const folk = instanced(pg, pm, people, root);
  const folkShadow = instanced(shadowQuad(0.9, 0.9), contactShadowMaterial(0.45), people, root);
  folk.receiveShadow = true;

  const paint = CAR_PAINT.map((c) => new THREE.Color(c)), cloth = CLOTHES.map((c) => new THREE.Color(c));
  body.setColorAt(0, paint[0]);
  farBody.setColorAt(0, paint[0]);
  folk.setColorAt(0, cloth[0]);
  const carMeshes = [body, trim, lights, beam, carShadow];
  const frustum = new THREE.Frustum(), pm4 = new THREE.Matrix4(), ball = new THREE.Sphere(new THREE.Vector3(), 6);
  let eye = null;
  let nc = 0, np = 0, nf = 0;
  const seen = (x, y, z) => { ball.center.set(x, y, z); return frustum.intersectsSphere(ball); };
  return {
    /** With a camera, off-screen instances are skipped and distant cars simplified. */
    setCamera(cam) {
      eye = cam.position;
      frustum.setFromProjectionMatrix(pm4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    },
    begin() { nc = np = nf = 0; },
    car(i, m) {
      const e = m.elements, col = paint[(i * 7) % paint.length];
      if (eye) {
        if (!seen(e[12], e[13], e[14])) return;
        if (Math.hypot(e[12] - eye.x, e[13] - eye.y, e[14] - eye.z) > 220) {
          m.toArray(farBody.instanceMatrix.array, nf * 16);
          col.toArray(farBody.instanceColor.array, nf * 3);
          nf++;
          return;
        }
      }
      for (const mesh of carMeshes) m.toArray(mesh.instanceMatrix.array, nc * 16);
      col.toArray(body.instanceColor.array, nc * 3);
      nc++;
    },
    person(i, m, phase) {
      if (eye && !seen(m.elements[12], m.elements[13], m.elements[14])) return;
      m.toArray(folk.instanceMatrix.array, np * 16);
      m.toArray(folkShadow.instanceMatrix.array, np * 16);
      cloth[(i * 3) % cloth.length].toArray(folk.instanceColor.array, np * 3);
      gait.array[np * 2] = phase;
      gait.array[np * 2 + 1] = (i * 0.618) % 1;
      np++;
    },
    end(night) {
      for (const mesh of [...carMeshes, farBody, folk, folkShadow]) {
        mesh.count = mesh === farBody ? nf : carMeshes.includes(mesh) ? nc : np;
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      gait.needsUpdate = true;
      lights.visible = beam.visible = night > 0.25;
    },
  };
}
