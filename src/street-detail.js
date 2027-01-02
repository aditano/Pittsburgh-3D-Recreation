import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { parkedCarVariants } from './models.js';
import { CAR_PAINT, carMaterials, contactShadowMaterial, shadowQuad } from './crowd.js';
import { CURB_HEIGHT, isDowntown, isStrip } from './road-network.js';
import { FRONT } from './facades.js';
import { roadwayLampHeading } from './details.js';
import { world, WORLD_UNIFORMS_GLSL, HAZE_GLSL } from './world-shading.js';

/**
 * Close-range street furniture, generated per 160 m tile around the camera
 * from the same road network and building fronts the rest of the city uses.
 */
const TILE = 160;

const hash = (a, b = 0) => {
  let h = Math.imul(Math.floor(a * 10) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(Math.floor(b * 10), 0xc2b2ae35);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};

function tint(g, hex) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g;
}
const box = (w, h, d, x, y, z, c) => tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), c);
const cyl = (r0, r1, h, x, y, z, c, n = 8) => tint(new THREE.CylinderGeometry(r0, r1, h, n).translate(x, y, z), c);
const join = (...p) => mergeGeometries(p.map((g) => (g.index ? g.toNonIndexed() : g)));

const IRON = 0x26282a;
/** Lamp posts. The arm reaches along +X, over the road. */
function lampGeometry(downtown) {
  if (downtown) {
    // Downtown's black twin-acorn posts.
    return join(cyl(0.14, 0.2, 0.8, 0, 0.4, 0, IRON), cyl(0.06, 0.1, 4.2, 0, 2.6, 0, IRON), box(1.3, 0.07, 0.07, 0, 4.5, 0, IRON),
      cyl(0.1, 0.06, 0.15, 0.6, 4.6, 0, IRON), cyl(0.1, 0.06, 0.15, -0.6, 4.6, 0, IRON));
  }
  return join(cyl(0.07, 0.13, 8.5, 0, 4.25, 0, 0x6d7073), box(2.4, 0.08, 0.08, 1.2, 8.4, 0, 0x6d7073), box(0.8, 0.16, 0.36, 2.5, 8.42, 0, 0x55585b));
}

/** Every street light in the city: [x, y, z, heading, kind]. */
export function placeLamps(network, yFn, blocked, waterIndex) {
  const out = [];
  for (const s of network.segs) {
    if (s.road.cls === 'pedestrian') continue;
    const down = isDowntown(s.a[0], s.a[1]) && s.walk > 0;
    const gap = down ? 26 : s.road.rank >= 3 ? 36 : 55;
    for (let a = Math.ceil((s.s - 8) / gap) * gap + 8; a < s.s + s.len; a += gap) {
      if (a < s.cut0 + 3 || a > s.run - s.cut1 - 3) continue;
      const side = Math.round(a / gap) % 2 ? 1 : -1, t = a - s.s, o = (s.half + 0.6) * side;
      const x = s.a[0] + s.ux * t - s.uz * o, z = s.a[1] + s.uz * t + s.ux * o;
      if (network.edgeDistance(x, z) < 0.3 || blocked(x, z) || waterIndex.inside(x, z)) continue;
      out.push(x, yFn(x, z) + (s.walk ? CURB_HEIGHT : 0), z, roadwayLampHeading(s.ux, s.uz, side), down ? 1 : 0);
    }
  }
  return out;
}

/** Night-time points of light for every lamp, visible across the whole city. */
export function createLampGlows(lamps) {
  const n = lamps.length / 5, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = lamps[i * 5], y = lamps[i * 5 + 1], z = lamps[i * 5 + 2], h = lamps[i * 5 + 3], k = lamps[i * 5 + 4];
    const r = k ? 0 : 2.5;
    pos.set([x + Math.cos(h) * r, y + (k ? 4.9 : 8.2), z - Math.sin(h) * r], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...world, uScale: { value: 800 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `${WORLD_UNIFORMS_GLSL}${HAZE_GLSL}
      uniform float uScale; varying vec3 vC;
      void main() {
        vec4 mv = viewMatrix * vec4(position, 1.0);
        float d = max(-mv.z, 1.0);
        float px = 1.6 * uScale / d;
        gl_PointSize = clamp(px, 2.0, 48.0);
        float e = min(1.0, px * px / 4.0) * (1.0 - wHazeAmount(cameraPosition, position));
        vC = vec3(1.0, 0.72, 0.42) * uNight.z * (0.25 + 1.6 * e) * smoothstep(3.0, 12.0, d);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying vec3 vC;
      void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); gl_FragColor = vec4(vC * max(0.0, exp(-r * 5.0) - 0.01), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const p = new THREE.Points(g, mat);
  p.frustumCulled = false;
  p.name = 'lamp-glows';
  return p;
}

/** Decide what the ground floor of a wall is. */
export function makeFrontage(network, blocked) {
  return (b, family, height, area, seed) => (x, z, nx, nz, len) => {
    if (blocked(x + nx * 1.2, z + nz * 1.2)) return FRONT.party;
    if (family === 'gothic' || family === 'chapel' || family === 'glasshouse' || family === 'stadium') return FRONT.none;
    let q = network.query(x + nx * 3, z + nz * 3);
    if (!q.seg || q.d > 14) q = network.query(x + nx * 10, z + nz * 10);
    const house = height < 11 && area < 260;
    if (!q.seg || q.d > 16 || !q.seg.walk) return house || height > 30 ? FRONT.none : FRONT.works;
    // Only walls that face the road get a front.
    const s = q.seg;
    const facing = Math.abs(nx * s.uz - nz * s.ux);
    if (facing < 0.6) return FRONT.none;
    if (height > 45 || family === 'glass' || family === 'ppg' || family === 'steel' || family === 'steelTower') return seed < 0.5 && len > 14 ? FRONT.shop : FRONT.lobby;
    if (isDowntown(x, z)) return family === 'sandstone' || family === 'limestone' && height > 25 ? FRONT.lobby : FRONT.shop;
    if (isStrip(x, z)) return s.road.rank >= 3 || seed < 0.4 ? FRONT.shop : FRONT.works;
    if (s.road.rank >= 3 && (!house || seed < 0.5)) return FRONT.shop;
    if (house) return FRONT.house;
    return area > 1500 ? FRONT.works : s.road.rank >= 3 ? FRONT.shop : FRONT.lobby;
  };
}

const AWNINGS = [0x7a2320, 0x1f4a33, 0x22345a, 0x2a2a2c, 0xa8742a, 0x5a2a3a, 0x2f5f63];

export function createStreetDetail({ network, yFn, blocked, lamps, fronts, constrained }) {
  const root = new THREE.Group();
  root.name = 'street-detail';
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  const tinted = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  const bulb = new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0xffc878, emissiveIntensity: 0 });
  bulb.userData.cityLamp = true;
  const cm = carMaterials();
  const shadowMat = contactShadowMaterial(0.6);

  const awning = join(
    tint(new THREE.BoxGeometry(1, 0.06, 1.5).rotateX(0.32).translate(0, 0, 0.7), 0xffffff),
    box(1, 0.28, 0.04, 0, -0.37, 1.41, 0xdddddd),
  );
  const kinds = {
    lamp: [lampGeometry(false), solid, true],
    lampD: [lampGeometry(true), solid, true],
    bulb: [box(0.6, 0.05, 0.26, 2.5, 8.32, 0, 0xffffff), bulb, false],
    bulbD: [join(tint(new THREE.SphereGeometry(0.2, 8, 6).scale(1, 1.3, 1).translate(0.6, 4.9, 0), 0xffffff), tint(new THREE.SphereGeometry(0.2, 8, 6).scale(1, 1.3, 1).translate(-0.6, 4.9, 0), 0xffffff)), bulb, false],
    hydrant: [join(cyl(0.13, 0.15, 0.7, 0, 0.35, 0, 0xc8a020), cyl(0.05, 0.15, 0.15, 0, 0.77, 0, 0xc8a020), box(0.46, 0.1, 0.1, 0, 0.5, 0, 0xb0b0b0)), solid, true],
    bin: [join(cyl(0.3, 0.26, 0.95, 0, 0.47, 0, 0x1f2a24, 10), cyl(0.32, 0.32, 0.08, 0, 0.98, 0, 0x15181a, 10)), solid, true],
    meter: [join(cyl(0.03, 0.03, 1.1, 0, 0.55, 0, 0x555555, 5), box(0.3, 0.6, 0.25, 0, 1.3, 0, 0x3a4048), box(0.34, 0.05, 0.3, 0, 1.65, 0, 0x222831)), solid, true],
    bench: [join(box(1.8, 0.06, 0.45, 0, 0.45, 0, 0x6b4a30), box(1.8, 0.35, 0.05, 0, 0.75, -0.22, 0x6b4a30), box(0.06, 0.45, 0.45, 0.8, 0.22, 0, IRON), box(0.06, 0.45, 0.45, -0.8, 0.22, 0, IRON)), solid, true],
    planter: [join(box(1.2, 0.6, 0.8, 0, 0.3, 0, 0x8a857c), tint(new THREE.IcosahedronGeometry(0.5, 1).scale(1.1, 0.6, 0.75).translate(0, 0.75, 0), 0x3d5a2a)), solid, true],
    sign: [join(cyl(0.03, 0.03, 3, 0, 1.5, 0, 0x777777, 5), box(0.9, 0.2, 0.02, 0, 3.0, 0, 0x1d6b45), box(0.02, 0.2, 0.9, 0, 2.78, 0, 0x1d6b45)), solid, true],
    pole: [join(cyl(0.12, 0.17, 10, 0, 5, 0, 0x4e3f31, 6), box(2.2, 0.1, 0.1, 0, 9.3, 0, 0x4e3f31), cyl(0.25, 0.25, 0.8, 0.3, 7.8, 0, 0x777b7d)), solid, true],
    shelter: [join(box(3.6, 0.1, 1.6, 0, 2.5, 0, 0x3a3d42), box(3.6, 0.16, 0.04, 0, 2.48, 0.8, 0x4a2c66), box(3.4, 0.05, 0.05, 0, 2.2, -0.7, IRON), box(1.1, 1.7, 0.08, 1.1, 1.3, -0.7, 0x6f7478), box(0.06, 2.5, 0.06, 1.7, 1.25, -0.7, IRON), box(0.06, 2.5, 0.06, -1.7, 1.25, -0.7, IRON), box(0.06, 2.5, 0.06, 1.7, 1.25, 0.7, IRON), box(0.06, 2.5, 0.06, -1.7, 1.25, 0.7, IRON), box(2.2, 0.06, 0.4, 0, 0.5, -0.4, 0x555555)), solid, true],
    awning: [awning, tinted, true],
    canopy: [join(box(1, 0.25, 2.2, 0, 0, 1.1, 0x3a3c3e), box(0.96, 0.03, 2.0, 0, -0.14, 1.1, 0x9a968c)), solid, true],
    ledge: [box(1, 1, 1, 0, 0, 0.5, 0xffffff), tinted, true],
    porch: [join(box(3.2, 0.15, 2.0, 0, 2.9, 1.0, 0xd8d4cc), box(0.14, 2.9, 0.14, 1.45, 1.45, 1.85, 0xd8d4cc), box(0.14, 2.9, 0.14, -1.45, 1.45, 1.85, 0xd8d4cc), box(3.2, 1.6, 2.0, 0, -0.5, 1.0, 0x7d776e)), solid, true],
    shadow: [shadowQuad(2.8, 5.6), shadowMat, false],
  };
  // Icosahedron is non-indexed; normalise mixed merges.
  parkedCarVariants().forEach((v, i) => {
    kinds[`car${i}`] = [v.body, cm.body, true];
    kinds[`trim${i}`] = [v.trim, cm.trim, false];
  });
  const kerbMat = new THREE.MeshStandardMaterial({ color: 0x8c8880, roughness: 0.9, side: THREE.DoubleSide });

  const tk = (i, j) => (i + 500) * 1000 + j + 500;
  const bucket = () => new Map();
  const add = (m, x, z, v) => { const k = tk(Math.floor(x / TILE), Math.floor(z / TILE)); let l = m.get(k); if (!l) m.set(k, (l = [])); l.push(v); };
  const segB = bucket(), lampB = bucket(), frontB = bucket(), juncB = bucket();
  for (const s of network.segs) {
    const seen = new Set();
    for (let t = 0; t <= s.len + 40; t += 40) {
      const u = Math.min(t, s.len), x = s.a[0] + s.ux * u, z = s.a[1] + s.uz * u, k = tk(Math.floor(x / TILE), Math.floor(z / TILE));
      if (!seen.has(k)) { seen.add(k); add(segB, x, z, s); }
    }
  }
  for (let i = 0; i < lamps.length; i += 5) add(lampB, lamps[i], lamps[i + 2], i);
  for (const f of fronts) add(frontB, f.x, f.z, f);
  for (const j of network.junctions) add(juncB, j.x, j.z, j);

  const d = new THREE.Object3D();
  d.rotation.order = 'YXZ';
  const col = new THREE.Color();

  // A generator, so a dense tile can be spread over several frames.
  function* buildTile(ti, tj) {
    const k = tk(ti, tj), items = {};
    const mine = (x, z) => Math.floor(x / TILE) === ti && Math.floor(z / TILE) === tj;
    const put = (kind, x, y, z, h, sx = 1, sy = 1, sz = 1, c = null, pitch = 0) => {
      d.position.set(x, y, z); d.rotation.set(pitch, h, 0); d.scale.set(sx, sy, sz); d.updateMatrix();
      const it = (items[kind] ||= { m: [], c: [] });
      for (let i = 0; i < 16; i++) it.m.push(d.matrix.elements[i]);
      if (c !== null) { col.set(c); it.c.push(col.r, col.g, col.b); }
    };
    for (const i of lampB.get(k) || []) {
      const down = lamps[i + 4];
      put(down ? 'lampD' : 'lamp', lamps[i], lamps[i + 1], lamps[i + 2], lamps[i + 3]);
      put(down ? 'bulbD' : 'bulb', lamps[i], lamps[i + 1], lamps[i + 2], lamps[i + 3]);
    }
    const kerb = [];
    for (const s of segB.get(k) || []) {
      yield;
      if (!s.walk) continue;
      const at = (t, o) => [s.a[0] + s.ux * t - s.uz * o, s.a[1] + s.uz * t + s.ux * o];
      const urban = isDowntown(s.a[0], s.a[1]) || isStrip(s.a[0], s.a[1]);
      const head = Math.atan2(s.ux, s.uz);
      // Raised kerb stones, stopping wherever another road opens.
      const n = Math.ceil(s.len / 3);
      for (const side of [-1, 1]) {
        for (let i = 0; i < n; i++) {
          const t0 = (s.len * i) / n, t1 = (s.len * (i + 1)) / n;
          const m = at((t0 + t1) / 2, s.half * side);
          if (!mine(m[0], m[1])) continue;
          const probe = at((t0 + t1) / 2, (s.half + 1.2) * side);
          if (network.edgeDistance(probe[0], probe[1]) < 1.1) continue;
          const A = at(t0, s.half * side), B = at(t1, s.half * side), C = at(t1, (s.half + 0.18) * side), D = at(t0, (s.half + 0.18) * side);
          const ya = yFn(...A), yb = yFn(...B), yc = yFn(...C) + CURB_HEIGHT, yd = yFn(...D) + CURB_HEIGHT;
          const a0 = [A[0], ya - 0.3, A[1]], b0 = [B[0], yb - 0.3, B[1]], a1 = [A[0], ya + CURB_HEIGHT, A[1]], b1 = [B[0], yb + CURB_HEIGHT, B[1]];
          const c1 = [C[0], yc, C[1]], d1 = [D[0], yd, D[1]], c0 = [C[0], yc - 0.5, C[1]], d0 = [D[0], yd - 0.5, D[1]];
          kerb.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1, ...a1, ...b1, ...c1, ...a1, ...c1, ...d1, ...d1, ...c1, ...c0, ...d1, ...c0, ...d0);
        }
      }
      const clear = (a, m) => a > Math.max(s.cut0, 0) + m && a < s.run - Math.max(s.cut1, 0) - m;
      const each = (gap, off, fn) => { for (let a = Math.ceil((s.s - off) / gap) * gap + off; a < s.s + s.len; a += gap) fn(a, a - s.s); };
      // Parked cars.
      if (s.road.parking >= 1.1) {
        const occ = isDowntown(s.a[0], s.a[1]) ? 0.3 : urban ? 0.5 : 0.3;
        each(6.8, 0, (a, t) => {
          if (!clear(a, 11)) return;
          for (const side of s.road.oneway ? [1] : [-1, 1]) {
            const r = hash(s.id + side, a);
            if (r > occ) continue;
            const [x, z] = at(t + (r - 0.3), (s.half - 1.05) * side);
            if (!mine(x, z) || blocked(x, z)) continue;
            const dir = s.road.oneway ? 1 : side;
            const y0 = yFn(x - s.ux * 1.5 * dir, z - s.uz * 1.5 * dir), y1 = yFn(x + s.ux * 1.5 * dir, z + s.uz * 1.5 * dir);
            const vr = hash(a, s.id * 3 + side), v = vr < 0.5 ? 0 : vr < 0.9 ? 1 : 2, h = head + (dir < 0 ? Math.PI : 0), p = -Math.atan2(y1 - y0, 3);
            const c = CAR_PAINT[Math.floor(hash(x, z) * CAR_PAINT.length)];
            put(`car${v}`, x, (y0 + y1) / 2, z, h, 1, 1, 1, c, p);
            put(`trim${v}`, x, (y0 + y1) / 2, z, h, 1, 1, 1, null, p);
            put('shadow', x, (y0 + y1) / 2, z, h, 1, 1, 1, null, p);
          }
        });
      }
      // Kerbside furniture.
      each(urban ? 11 : 23, 5, (a, t) => {
        if (!clear(a, 6)) return;
        for (const side of [-1, 1]) {
          const r = hash(a * 1.7, s.id + side * 7);
          const [x, z] = at(t, (s.half + 0.65) * side);
          if (!mine(x, z) || blocked(x, z) || network.edgeDistance(x, z) < 0.5) continue;
          const y = yFn(x, z) + CURB_HEIGHT * 0.5;
          // Face the road.
          const face = Math.atan2(s.uz * side, -s.ux * side);
          let kind = null;
          if (r < 0.07) kind = 'hydrant';
          else if (urban) kind = r < 0.2 ? 'bin' : r < 0.32 && s.road.parking >= 1.1 ? 'meter' : r < 0.4 ? 'bench' : r < 0.52 ? 'planter' : r < 0.535 && s.road.rank >= 4 && s.walk > 3 ? 'shelter' : null;
          else kind = r < 0.12 && s.road.rank >= 3 ? 'bin' : r < 0.5 && side > 0 ? 'pole' : null;
          if (!kind) continue;
          if (kind === 'shelter' || kind === 'bench') {
            const [bx, bz] = at(t, (s.half + Math.min(1.6, s.walk * 0.45)) * side);
            if (!blocked(bx, bz)) put(kind, bx, yFn(bx, bz) + 0.05, bz, face);
          } else put(kind, x, y, z, face);
        }
      });
    }
    for (const j of juncB.get(k) || []) {
      if (j.arms.length < 3 || !j.arms[0].road.walk) continue;
      const a = j.arms[0], o = j.half + 2.2;
      for (const sd of [1, -1]) {
        const x = j.x + a.ux * o - a.uz * (a.road.half + 0.7) * sd, z = j.z + a.uz * o + a.ux * (a.road.half + 0.7) * sd;
        if (network.edgeDistance(x, z) > 0.4 && !blocked(x, z)) { put('sign', x, yFn(x, z), z, Math.atan2(a.ux, a.uz)); break; }
      }
    }
    // Relief on building fronts.
    yield;
    for (const f of frontB.get(k) || []) {
      const h = Math.atan2(f.nx, f.nz), tx = f.nz, tz = -f.nx;
      const along = (u) => [f.x + tx * (u - f.len / 2), f.z + tz * (u - f.len / 2)];
      if (f.kind === FRONT.shop || f.kind === FRONT.lobby) {
        const lobby = f.kind === FRONT.lobby;
        const nb = Math.max(1, Math.floor((f.len - 0.6) / (lobby ? 6 : 5.5))), bw = (f.len - 0.6) / nb;
        for (let i = 0; i < nb; i++) {
          const [x, z] = along(0.3 + (i + 0.5) * bw), y = yFn(x, z) + CURB_HEIGHT, r = hash(x, z);
          if (lobby) { if (i === nb >> 1 || (nb > 5 && i === 1)) put('canopy', x, y + 3.4, z, h, Math.min(bw, 5)); }
          else if (r < 0.4 && network.edgeDistance(x + f.nx * 1.6, z + f.nz * 1.6) > 0.3) put('awning', x, y + 3.25, z, h, bw - 0.9, 1, 1, AWNINGS[Math.floor(hash(z, x) * AWNINGS.length)]);
          // Pilasters between bays.
          const [px, pz] = along(0.3 + i * bw);
          put('ledge', px, yFn(px, pz) + 2.0, pz, h, 0.4, 4.6, 0.12, lobby ? 0x5e5b57 : 0x6f675d);
        }
        const y = yFn(f.x, f.z) + CURB_HEIGHT + (lobby ? 5.4 : 4.35);
        if (f.top > y + 1) {
          const segs = Math.ceil(f.len / 12);
          for (let i = 0; i < segs; i++) {
            const [x, z] = along(((i + 0.5) * f.len) / segs);
            put('ledge', x, yFn(x, z) + CURB_HEIGHT + (lobby ? 5.4 : 4.35), z, h, f.len / segs + 0.05, 0.22, 0.25, 0x7a7268);
          }
        }
      } else if (f.kind === FRONT.house && f.len > 5 && hash(f.x, f.z) < 0.6) {
        if (network.edgeDistance(f.x + f.nx * 2.5, f.z + f.nz * 2.5) > 1) put('porch', f.x, yFn(f.x, f.z), f.z, h);
      }
    }

    const g = new THREE.Group();
    // Bake every prop in the tile into one mesh per material.
    const batches = new Map();
    for (const [kind, it] of Object.entries(items)) {
      const [geo, mat] = kinds[kind];
      const key = mat === tinted ? solid : mat === cm.trim ? cm.body : mat;
      let b = batches.get(key);
      if (!b) batches.set(key, (b = { list: [], nv: 0, ni: 0 }));
      const src = geo.userData.flat || (geo.userData.flat = {
        p: geo.attributes.position.array, n: geo.attributes.normal.array,
        c: geo.attributes.color?.array, uv: geo.attributes.uv?.array,
        i: geo.index ? geo.index.array : Uint32Array.from({ length: geo.attributes.position.count }, (_, k) => k),
      });
      const count = it.m.length / 16;
      b.list.push([src, it, count]);
      b.nv += (src.p.length / 3) * count; b.ni += src.i.length * count;
    }
    for (const [mat, b] of batches) {
      const P = new Float32Array(b.nv * 3), N = new Float32Array(b.nv * 3), C = new Float32Array(b.nv * 3), U = mat === shadowMat ? new Float32Array(b.nv * 2) : null, I = new Uint32Array(b.ni);
      let vo = 0, io = 0;
      for (const [src, it, count] of b.list) {
        const nv = src.p.length / 3;
        for (let k = 0; k < count; k++) {
          const e = it.m, q = k * 16;
          const cr = it.c.length ? it.c[k * 3] : 1, cg = it.c.length ? it.c[k * 3 + 1] : 1, cb = it.c.length ? it.c[k * 3 + 2] : 1;
          // Inverse squared scale keeps normals right under non-uniform scale.
          const s0 = 1 / (e[q] ** 2 + e[q + 1] ** 2 + e[q + 2] ** 2), s1 = 1 / (e[q + 4] ** 2 + e[q + 5] ** 2 + e[q + 6] ** 2), s2 = 1 / (e[q + 8] ** 2 + e[q + 9] ** 2 + e[q + 10] ** 2);
          for (let v = 0; v < nv; v++) {
            const a = v * 3, o = (vo + v) * 3;
            const x = src.p[a], y = src.p[a + 1], z = src.p[a + 2];
            P[o] = e[q] * x + e[q + 4] * y + e[q + 8] * z + e[q + 12];
            P[o + 1] = e[q + 1] * x + e[q + 5] * y + e[q + 9] * z + e[q + 13];
            P[o + 2] = e[q + 2] * x + e[q + 6] * y + e[q + 10] * z + e[q + 14];
            const nx = src.n[a] * s0, ny = src.n[a + 1] * s1, nz = src.n[a + 2] * s2;
            N[o] = e[q] * nx + e[q + 4] * ny + e[q + 8] * nz;
            N[o + 1] = e[q + 1] * nx + e[q + 5] * ny + e[q + 9] * nz;
            N[o + 2] = e[q + 2] * nx + e[q + 6] * ny + e[q + 10] * nz;
            if (src.c) { C[o] = src.c[a] * cr; C[o + 1] = src.c[a + 1] * cg; C[o + 2] = src.c[a + 2] * cb; }
            if (U && src.uv) { U[(vo + v) * 2] = src.uv[v * 2]; U[(vo + v) * 2 + 1] = src.uv[v * 2 + 1]; }
          }
          for (let t = 0; t < src.i.length; t++) I[io++] = src.i[t] + vo;
          vo += nv;
          if (k % 8 === 7) yield;
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(C, 3));
      if (mat === shadowMat) geo.setAttribute('uv', new THREE.BufferAttribute(U, 2));
      geo.setIndex(new THREE.BufferAttribute(I, 1));
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = !constrained && (mat === solid || mat === cm.body);
      m.receiveShadow = mat !== shadowMat;
      m.userData.own = true;
      m.matrixAutoUpdate = false;
      g.add(m);
    }
    if (kerb.length) {
      yield;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(kerb, 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, kerbMat);
      m.receiveShadow = true; m.userData.own = true;
      g.add(m);
    }
    return g;
  }

  const live = new Map();
  const R = constrained ? 160 : 240;
  let job = null, near = false;
  const finish = (k, g) => { live.set(k, g); root.add(g); };
  return {
    root,
    lampMaterial: bulb,
    /** Returns true when tiles changed. */
    update(cam, groundY, all = false) {
      let changed = false;
      near = cam.y - groundY < (near && !all ? 230 : 200);
      const want = new Set();
      if (near) {
        const ci = Math.floor(cam.x / TILE), cj = Math.floor(cam.z / TILE), n = Math.ceil(R / TILE);
        const todo = [];
        for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
          const dist = Math.hypot((ci + i + 0.5) * TILE - cam.x, (cj + j + 0.5) * TILE - cam.z);
          if (dist > R + TILE * 0.5 + (!all && live.has(tk(ci + i, cj + j)) ? 40 : 0)) continue;
          const k = tk(ci + i, cj + j);
          want.add(k);
          if (!live.has(k)) todo.push([dist, ci + i, cj + j, k]);
        }
        todo.sort((a, b) => a[0] - b[0]);
        if (all) {
          job = null;
          for (const [, i, j, k] of todo) {
            const it = buildTile(i, j);
            let r = it.next();
            while (!r.done) r = it.next();
            finish(k, r.value); changed = true;
          }
        } else {
          if (job && !want.has(job.k)) job = null;
          const end = performance.now() + 2.5;
          while (performance.now() < end) {
            if (!job) {
              const next = todo.shift();
              if (!next) break;
              job = { k: next[3], it: buildTile(next[1], next[2]) };
            }
            const r = job.it.next();
            if (r.done) { finish(job.k, r.value); job = null; changed = true; }
          }
        }
      } else job = null;
      for (const [k, g] of live) {
        if (want.has(k)) continue;
        root.remove(g);
        for (const m of g.children) { if (m.userData.own) m.geometry.dispose(); else m.dispose(); }
        live.delete(k); changed = true;
      }
      return changed;
    },
  };
}
