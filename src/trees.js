import * as THREE from 'three';
import { extendMaterial } from './world-shading.js';
import { pointInPoly } from './geo.js';
import { isDowntown, isStrip } from './road-network.js';

/**
 * Pittsburgh's canopy: mostly oak, maple and sycamore.
 * Trees stand where the aerial photo shows dark green canopy. Distant trees are
 * merged low-poly crowns; near the camera they are swapped for leaf-card trees
 * with trunks and branches.
 */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

const TILE = 2000;
const NEAR = 170;

/** Decide where trees go. Returns a flat array [x, y, z, radius, height, r, g, b]. */
export function placeTrees({ yFn, terrainFn, waterIndex, network, maps, cover, photo, exclude, extra = [], constrained }) {
  const rnd = rng(99);
  const out = [];
  const toLin = (v) => Math.pow(v / 255, 2.2);
  const put = (x, z, r, h, tone) => {
    const v = 0.75 + rnd() * 0.5, hue = rnd();
    let c = [0.05 + hue * 0.025, 0.085 + hue * 0.02, 0.022];
    if (tone) c = [c[0] * 0.5 + tone[0] * 0.5, c[1] * 0.5 + tone[1] * 0.5, c[2] * 0.5 + tone[2] * 0.5];
    out.push(x, yFn(x, z), z, r, h, c[0] * v, c[1] * v, c[2] * v);
  };
  const step = constrained ? 26 : 15;
  for (let gx = -4600; gx < 8000; gx += step) {
    for (let gz = -4200; gz < 4200; gz += step) {
      const x = gx + rnd() * step, z = gz + rnd() * step, roll = rnd(), size = rnd();
      const core = x > -2600 && x < 5800 && z > -3000 && z < 2400;
      if (!core && roll > 0.4) continue;
      if (waterIndex.inside(x, z) || waterIndex.bankStrength(x, z) > 0.5) continue;
      const cv = cover.at(x, z);
      if (cv === 0 || cv === 3) continue;
      let dens, tone = null;
      const px = photo?.(x, z);
      if (px) {
        const [r, g, b] = px;
        const green = g - Math.max(r, b);
        const lum = (r + g + b) / 3;
        // Canopy is darker and greener than mown lawn.
        dens = green > 6 && lum < 125 ? Math.min(1, (green - 4) / 14) * (lum < 100 ? 1 : 0.6) : 0;
        if (cv === 2) dens = Math.max(dens, 0.7);
        if (maps.urban(x, z) > 0.5 && cv < 0) dens = 0;
        if (isDowntown(x, z) && cv < 0) dens *= 0.15;
        tone = [toLin(r) * 0.55, toLin(g) * 0.55, toLin(b) * 0.5];
      } else {
        const slope = Math.hypot(terrainFn(x + 30, z) - terrainFn(x - 30, z), terrainFn(x, z + 30) - terrainFn(x, z - 30)) / 60;
        dens = cv === 2 ? 0.9 : cv === 1 ? 0.3 : slope > 0.15 ? 0.7 : maps.urban(x, z) < 0.3 ? 0.25 : 0;
      }
      if (rnd() > dens) continue;
      if (maps.built(x, z) > 0) continue;
      if (network.edgeDistance(x, z) < 6) continue;
      if (exclude && pointInPoly(x, z, exclude)) continue;
      const r = (core ? 4 : 7) + size * 3;
      put(x, z, r, Math.min(20, r * 2.1 + 3), tone);
    }
  }
  for (const t of extra) put(t[0], t[1], t[2], t[3], null);
  return Float32Array.from(out);
}

/** Street trees in pits along the kerb. */
export function placeStreetTrees(network, blocked, waterIndex) {
  const rnd = rng(7), out = [];
  for (const s of network.segs) {
    if (!s.walk || s.run < 50) continue;
    const [x0, z0] = s.a;
    if (x0 < -2400 || x0 > 5600 || z0 < -3000 || z0 > 2000) continue;
    const urban = isDowntown(x0, z0) || isStrip(x0, z0);
    if ((s.id * 0.618) % 1 > (urban ? 0.3 : 0.5)) continue;
    const gap = urban ? 18 : 17;
    for (let a = Math.ceil(s.s / gap) * gap; a < s.s + s.len; a += gap) {
      if (a < Math.max(s.cut0, 0) + 12 || a > s.run - Math.max(s.cut1, 0) - 12) continue;
      for (const side of [-1, 1]) {
        if (rnd() < 0.35) continue;
        const o = (s.half + (urban ? 1.0 : s.walk + 1.5)) * side, t = a - s.s;
        const x = s.a[0] + s.ux * t - s.uz * o, z = s.a[1] + s.uz * t + s.ux * o;
        if (network.edgeDistance(x, z) < 0.7 || blocked(x, z) || blocked(x - s.uz * side * 2.5, z + s.ux * side * 2.5) || waterIndex.inside(x, z)) continue;
        const r = 1.7 + rnd() * 0.9;
        out.push([x, z, r, 5.5 + r * 1.3]);
      }
    }
  }
  return out;
}

function leafTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d'), rnd = rng(3);
  g.strokeStyle = 'rgb(90,80,70)'; g.lineWidth = 3;
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * 6.28;
    g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.cos(a) * 90, 128 + Math.sin(a) * 90); g.stroke();
  }
  for (let i = 0; i < 520; i++) {
    const a = rnd() * 6.28, d = Math.sqrt(rnd()) * (100 + 14 * Math.sin(a * 5));
    const x = 128 + Math.cos(a) * d, y = 128 + Math.sin(a) * d;
    const v = Math.floor(120 + rnd() * 135);
    g.fillStyle = `rgb(${v},${v},${Math.floor(v * 0.92)})`;
    g.beginPath(); g.ellipse(x, y, 6 + rnd() * 5, 3.5 + rnd() * 2.5, rnd() * 3.14, 0, 6.28); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Branching twigs for the leafless winter crown. */
function twigTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d'), rnd = rng(8);
  g.strokeStyle = '#fff'; g.lineCap = 'round';
  const grow = (x, y, a, len, w) => {
    const x1 = x + Math.cos(a) * len, y1 = y + Math.sin(a) * len;
    g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x1, y1); g.stroke();
    if (len < 14) return;
    for (const s of [-1, 1]) grow(x1, y1, a + s * (0.25 + rnd() * 0.4), len * (0.65 + rnd() * 0.15), Math.max(2.2, w * 0.7));
  };
  for (let i = 0; i < 5; i++) grow(128, 128, (i / 5) * 6.28 + rnd(), 42, 6);
  return new THREE.CanvasTexture(c);
}

// Unit crown: radius 1, centred at origin.
function crownTemplate() {
  const g = new THREE.IcosahedronGeometry(1, 0);
  const p = g.attributes.position;
  const verts = [], idx = [], map = new Map();
  for (let i = 0; i < p.count; i++) {
    const v = [p.getX(i), p.getY(i), p.getZ(i)], k = v.map((n) => n.toFixed(3)).join();
    if (!map.has(k)) { map.set(k, verts.length); verts.push(v); }
    idx.push(map.get(k));
  }
  return { verts, idx };
}

const FOLIAGE = {
  key: 'foliage',
  color: `vec4 tn = texture2D(uNoise, vWPos.xz * 0.09 + vWPos.y * 0.05);
    vec4 tn2 = texture2D(uNoise, vWPos.zy * 0.31 + vWPos.x * 0.2);
    diffuseColor.rgb *= 0.55 + 0.9 * (tn.b * 0.6 + tn2.a * 0.4);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.09, 0.08, 0.075) * (0.6 + 0.8 * tn.b), smoothstep(0.1, 0.6, uWx.y));`,
  surface: `wSnowKeep = 0.3; wWetKeep = 0.3;
    normal = normalize(normal + (tn2.rgb - 0.5) * 0.9);`,
  post: `{
    vec3 tv = normalize(vWPos - cameraPosition);
    float back = max(dot(tv, uSunW), 0.0);
    reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColor * (0.10 * back * back * back + 0.02);
  }`,
};

function nearCrown() {
  const rnd = rng(11), pos = [], nor = [], uv = [], col = [], idx = [];
  const n = 40;
  for (let i = 0; i < n; i++) {
    // Cards scattered through a few clumps.
    const a = rnd() * 6.28, e = Math.acos(1 - rnd() * 1.6), d = 0.3 + rnd() * 0.5;
    const c = new THREE.Vector3(Math.sin(e) * Math.cos(a), Math.cos(e), Math.sin(e) * Math.sin(a)).multiplyScalar(d);
    const f = new THREE.Vector3(rnd() - 0.5, rnd() - 0.3, rnd() - 0.5).normalize().lerp(c.clone().normalize(), 0.5).normalize();
    const t = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0.3, 1, 0.1)).normalize();
    const b = new THREE.Vector3().crossVectors(f, t);
    const s = 0.3 + rnd() * 0.14, base = pos.length / 3;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = c.clone().addScaledVector(t, u * s).addScaledVector(b, v * s);
      pos.push(p.x, p.y, p.z);
      const nn = p.clone().normalize().add(new THREE.Vector3(0, 0.35, 0)).normalize();
      nor.push(nn.x, nn.y, nn.z);
      uv.push(u * 0.5 + 0.5, v * 0.5 + 0.5);
      const ao = 0.55 + 0.75 * THREE.MathUtils.clamp(p.y * 0.5 + 0.5, 0, 1);
      col.push(ao, ao, ao);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

function trunkGeometry() {
  // Unit height; crown centre at y = 1.
  const parts = [];
  const limb = (x0, y0, z0, x1, y1, z1, r0, r1) => {
    const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1);
    const g = new THREE.CylinderGeometry(r1, r0, a.distanceTo(b), 6, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()));
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    parts.push(g);
  };
  limb(0, -0.05, 0, 0, 0.62, 0, 0.026, 0.018);
  for (let i = 0; i < 4; i++) {
    const a = i * 1.7;
    limb(0, 0.55 + i * 0.03, 0, Math.cos(a) * 0.18, 1.0 + (i % 2) * 0.1, Math.sin(a) * 0.18, 0.012, 0.004);
  }
  const pos = [], nor = [];
  for (const g of parts) { const n = g.toNonIndexed(); pos.push(...n.attributes.position.array); nor.push(...n.attributes.normal.array); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

export function createTrees(trees, { constrained = false } = {}) {
  const root = new THREE.Group();
  root.name = 'trees';
  const S = 8, count = trees.length / S;
  const focus = { value: new THREE.Vector4(0, -1e5, 0, 0) };
  const farMat = extendMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), {
    ...FOLIAGE,
    uniforms: { uTreeFocus: focus },
    vertexPars: 'attribute vec3 aCentre; uniform vec4 uTreeFocus;',
    vertexPre: 'if (distance(aCentre, uTreeFocus.xyz) < uTreeFocus.w) transformed = aCentre;',
  });
  const { verts, idx } = crownTemplate();
  const tiles = new Map(), cells = new Map();
  const ck = (i, j) => (i + 500) * 1000 + j + 500;
  for (let i = 0; i < count; i++) {
    const x = trees[i * S], z = trees[i * S + 2];
    const k = ck(Math.floor(x / TILE), Math.floor(z / TILE));
    (tiles.get(k) || tiles.set(k, []).get(k)).push(i);
    const c = ck(Math.floor(x / 100), Math.floor(z / 100));
    (cells.get(c) || cells.set(c, []).get(c)).push(i);
  }
  const rnd = rng(5);
  const far = [];
  for (const list of tiles.values()) {
    // Shuffle so that drawing a prefix thins the tile evenly.
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    const nv = list.length * verts.length;
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), cen = new Float32Array(nv * 3);
    const ind = new Uint32Array(list.length * idx.length);
    list.forEach((i, n) => {
      const o = i * S, x = trees[o], y = trees[o + 1], z = trees[o + 2], r = trees[o + 3], h = trees[o + 4];
      const ry = Math.min(h * 0.5, r * 1.05), cy = y + h - ry;
      const rot = rnd() * 6.28, cs = Math.cos(rot), sn = Math.sin(rot);
      verts.forEach((v, k) => {
        const q = (n * verts.length + k) * 3, j = 0.8 + rnd() * 0.4;
        const vx = v[0] * cs - v[2] * sn, vz = v[0] * sn + v[2] * cs;
        pos[q] = x + vx * r * j; pos[q + 1] = cy + v[1] * ry * (v[1] < 0 ? 1.3 : j); pos[q + 2] = z + vz * r * j;
        nor[q] = vx; nor[q + 1] = v[1] + 0.4; nor[q + 2] = vz;
        const ao = 0.45 + 0.75 * (v[1] * 0.5 + 0.5);
        col[q] = trees[o + 5] * ao; col[q + 1] = trees[o + 6] * ao; col[q + 2] = trees[o + 7] * ao;
        cen[q] = x; cen[q + 1] = y; cen[q + 2] = z;
      });
      for (let k = 0; k < idx.length; k++) ind[n * idx.length + k] = n * verts.length + idx[k];
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aCentre', new THREE.BufferAttribute(cen, 3));
    g.setIndex(new THREE.BufferAttribute(ind, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const m = new THREE.Mesh(g, farMat);
    m.castShadow = !constrained; m.receiveShadow = true; m.matrixAutoUpdate = false;
    root.add(m); far.push(m);
  }

  const MAX = constrained ? 200 : 500;
  const leafMat = extendMaterial(new THREE.MeshStandardMaterial({ map: leafTexture(), alphaTest: 0.45, side: THREE.DoubleSide, vertexColors: true, roughness: 0.9 }), {
    ...FOLIAGE, key: 'leaves',
    uniforms: { uTwigs: { value: twigTexture() } },
    pars: 'uniform sampler2D uTwigs;',
    color: `vec4 tn2 = texture2D(uNoise, vWPos.zy * 0.31 + vWPos.x * 0.2);
      // Pittsburgh's hardwoods drop their leaves before the snow comes.
      float bare = smoothstep(0.1, 0.6, uWx.y);
      if (bare > 0.0) diffuseColor.a = mix(diffuseColor.a, texture2D(uTwigs, vMapUv).a * 1.4, bare);
      diffuseColor.rgb = mix(diffuseColor.rgb * 1.5, vec3(0.07, 0.06, 0.052), bare);`,
    surface: `wSnowKeep = 0.15; wWetKeep = 0.3;
      normal = normalize(vNormal);`,
  });
  const crowns = new THREE.InstancedMesh(nearCrown(), leafMat, MAX);
  const trunks = new THREE.InstancedMesh(trunkGeometry(), new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 1 }), MAX);
  for (const m of [crowns, trunks]) { m.count = 0; m.frustumCulled = false; m.castShadow = m.receiveShadow = true; root.add(m); }
  crowns.setColorAt(0, new THREE.Color());
  const d = new THREE.Object3D(), last = new THREE.Vector3(1e9, 0, 0), thinnedAt = last.clone();
  const range = constrained ? 110 : NEAR;
  return {
    root, count, far,
    /** Returns true when the near set changed. */
    update(cam, groundY) {
      if (thinnedAt.distanceToSquared(cam) > 2500) {
        thinnedAt.copy(cam);
        for (const m of far) {
          const d = m.geometry.boundingBox.distanceToPoint(cam), n = m.geometry.index.count / idx.length;
          const share = d < 1500 ? 1 : d < 3000 ? 0.5 : 0.25;
          m.geometry.setDrawRange(0, Math.ceil(n * share) * idx.length);
        }
      }
      const low = cam.y - groundY < range;
      if (!low) {
        if (!crowns.count) return false;
        crowns.count = trunks.count = 0; focus.value.w = 0; last.x = 1e9;
        return true;
      }
      if (last.distanceTo(cam) < 25) return false;
      last.copy(cam);
      const pick = [];
      const R = Math.ceil(range / 100), ci = Math.floor(cam.x / 100), cj = Math.floor(cam.z / 100);
      for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) for (const t of cells.get(ck(ci + i, cj + j)) || []) {
        const o = t * S, dist = Math.hypot(trees[o] - cam.x, trees[o + 1] - cam.y, trees[o + 2] - cam.z);
        if (dist < range) pick.push([dist, t]);
      }
      pick.sort((a, b) => a[0] - b[0]);
      const n = Math.min(MAX, pick.length);
      focus.value.set(cam.x, cam.y, cam.z, pick.length > MAX ? pick[MAX][0] : range);
      for (let k = 0; k < n; k++) {
        const o = pick[k][1] * S, x = trees[o], y = trees[o + 1], z = trees[o + 2], r = trees[o + 3], h = trees[o + 4];
        const ry = Math.min(h * 0.42, r * 1.05), cy = h - ry;
        d.rotation.set(0, pick[k][1] * 2.4, 0);
        d.position.set(x, y + cy, z); d.scale.set(r * 1.1, ry * 1.1, r * 1.1); d.updateMatrix();
        crowns.setMatrixAt(k, d.matrix);
        crowns.instanceColor.setXYZ(k, trees[o + 5], trees[o + 6], trees[o + 7]);
        d.position.y = y; const tw = Math.min(cy, r * 2.2); d.scale.set(tw, cy, tw); d.updateMatrix();
        trunks.setMatrixAt(k, d.matrix);
      }
      crowns.count = trunks.count = n;
      crowns.instanceMatrix.needsUpdate = trunks.instanceMatrix.needsUpdate = crowns.instanceColor.needsUpdate = true;
      return true;
    },
  };
}
