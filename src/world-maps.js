import * as THREE from 'three';
import { WORLD, world } from './world-shading.js';

/** Scanline fill of a ring into a grid. `put(index)` is called per covered cell. */
export function fillRing(ring, g, put) {
  let minZ = Infinity, maxZ = -Infinity;
  for (const p of ring) { if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1]; }
  const r0 = Math.max(0, Math.ceil((minZ - g.minZ) / g.cell - 0.5));
  const r1 = Math.min(g.rows - 1, Math.floor((maxZ - g.minZ) / g.cell - 0.5));
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const z = g.minZ + (r + 0.5) * g.cell;
    xs.length = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j], b = ring[i];
      if (a[1] > z !== b[1] > z) xs.push(a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil((xs[k] - g.minX) / g.cell - 0.5));
      const c1 = Math.min(g.cols - 1, Math.floor((xs[k + 1] - g.minX) / g.cell - 0.5));
      for (let c = c0; c <= c1; c++) put(r * g.cols + c);
    }
  }
}

export function makeGrid(rect, cell) {
  return { minX: rect.minX, minZ: rect.minZ, cell, cols: Math.ceil(rect.w / cell), rows: Math.ceil(rect.d / cell) };
}

export function boxBlur(src, cols, rows, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < rows; y++) {
    const o = y * cols;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[o + Math.min(cols - 1, Math.max(0, k))];
    for (let x = 0; x < cols; x++) {
      tmp[o + x] = s * inv;
      s += src[o + Math.min(cols - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < cols; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(rows - 1, Math.max(0, k)) * cols + x];
    for (let y = 0; y < rows; y++) {
      out[y * cols + x] = s * inv;
      s += tmp[Math.min(rows - 1, y + r + 1) * cols + x] - tmp[Math.max(0, y - r) * cols + x];
    }
  }
  return out;
}

function dataTex(data, cols, rows, format = THREE.RGBAFormat, type = THREE.UnsignedByteType, mips = false) {
  const t = new THREE.DataTexture(data, cols, rows, format, type);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = mips;
  t.needsUpdate = true;
  return t;
}

/**
 * Bake the city-wide maps every material reads: sky visibility, street light,
 * occluder height, urban paving, terrain height and top-of-roof height.
 */
export function bakeWorldMaps({ buildings, network, yFn, lamps = [], cell = 10 }) {
  const g = makeGrid(WORLD, cell);
  const n = g.cols * g.rows;
  const h = new Float32Array(n);
  const ground = new Float32Array(n);
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) ground[r * g.cols + c] = yFn(g.minX + (c + 0.5) * cell, g.minZ + (r + 0.5) * cell);
  const at = (x, z) => {
    const c = Math.floor((x - g.minX) / cell), r = Math.floor((z - g.minZ) / cell);
    return c < 0 || r < 0 || c >= g.cols || r >= g.rows ? -1 : r * g.cols + c;
  };
  for (const b of buildings) {
    if (!b.f || b.f.length < 4) continue;
    const bh = b.h || 8;
    fillRing(b.f, g, (i) => { if (bh > h[i]) h[i] = bh; });
    const i = at(b.f[0][0], b.f[0][1]);
    if (i >= 0 && bh > h[i]) h[i] = bh;
  }

  const mass = boxBlur(boxBlur(h, g.cols, g.rows, 4), g.cols, g.rows, 4);
  // Sky visibility by horizon sampling in eight directions.
  const vis = new Float32Array(n).fill(1);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  const steps = [1, 2, 3, 5, 8, 13];
  const offs = Int32Array.from(dirs.flatMap(([dx, dz]) => steps.map((s) => Math.round(dz * s) * g.cols + Math.round(dx * s))));
  const inv = Float32Array.from(steps.map((s) => 1 / (s * cell)));
  const K = steps.length;
  for (let r = 13; r < g.rows - 13; r++) {
    for (let c = 13; c < g.cols - 13; c++) {
      const i = r * g.cols + c;
      if (mass[i] < 0.3) continue;
      let occ = 0;
      for (let d = 0; d < 8; d++) {
        let m = 0;
        for (let k = 0; k < K; k++) {
          const v = h[i + offs[d * K + k]] * inv[k];
          if (v > m) m = v;
        }
        occ += m / Math.sqrt(1 + m * m);
      }
      vis[i] = 1 - occ / 8;
    }
  }
  const visS = boxBlur(vis, g.cols, g.rows, 1);
  const cover = new Float32Array(n);
  for (let i = 0; i < n; i++) cover[i] = h[i] > 0 ? 1 : 0;
  const coverS = boxBlur(boxBlur(cover, g.cols, g.rows, 5), g.cols, g.rows, 5);

  const light = new Float32Array(n);
  const splat = (x, z, rad, amt) => {
    const R = Math.ceil(rad / cell);
    const c0 = Math.floor((x - g.minX) / cell), r0 = Math.floor((z - g.minZ) / cell);
    for (let r = Math.max(0, r0 - R); r <= Math.min(g.rows - 1, r0 + R); r++) {
      for (let c = Math.max(0, c0 - R); c <= Math.min(g.cols - 1, c0 + R); c++) {
        const dx = g.minX + (c + 0.5) * cell - x, dz = g.minZ + (r + 0.5) * cell - z;
        const d2 = (dx * dx + dz * dz) / (rad * rad);
        if (d2 < 1) light[r * g.cols + c] += amt * (1 - d2) * (1 - d2);
      }
    }
  };
  for (const s of network.segs) {
    const gain = s.road.rank >= 4 ? 0.16 : s.road.rank >= 3 ? 0.13 : 0.08;
    for (let t = 0; t < s.len; t += 10) splat(s.a[0] + s.ux * t, s.a[1] + s.uz * t, s.half + 16, gain * 1.25);
  }
  for (const b of network.bridges) {
    for (let i = 1; i < b.c.length; i++) {
      const a = b.c[i - 1], e = b.c[i], len = Math.hypot(e[0] - a[0], e[1] - a[1]);
      for (let t = 0; t < len; t += 8) splat(a[0] + ((e[0] - a[0]) * t) / len, a[1] + ((e[1] - a[1]) * t) / len, 18, 0.12);
    }
  }
  for (let i = 0; i < lamps.length; i += 5) splat(lamps[i], lamps[i + 2], 20, 0.45);

  const data = new Uint8Array(n * 4);
  const urban = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = Math.min(1, Math.max(0, (mass[i] - 6) / 10) + Math.max(0, coverS[i] - 0.5) * 2);
    urban[i] = u;
    data[i * 4] = Math.round(255 * Math.max(0, visS[i]));
    data[i * 4 + 1] = Math.round(255 * Math.min(1, light[i]));
    data[i * 4 + 2] = Math.min(255, Math.round(mass[i] * 2.2));
    data[i * 4 + 3] = Math.round(255 * u);
  }
  world.uWorldMap.value = dataTex(data, g.cols, g.rows);

  const hd = new Uint16Array(n * 2);
  for (let i = 0; i < n; i++) {
    hd[i * 2] = THREE.DataUtils.toHalfFloat(ground[i]);
    hd[i * 2 + 1] = THREE.DataUtils.toHalfFloat(Math.max(0.15, ground[i]) + h[i]);
  }
  world.uHeightMap.value = dataTex(hd, g.cols, g.rows, THREE.RGFormat, THREE.HalfFloatType);
  world.uWorldRect.value.set(g.minX, g.minZ, 1 / (g.cols * cell), 1 / (g.rows * cell));

  const sample = (arr) => (x, z) => { const i = at(x, z); return i < 0 ? 0 : arr[i]; };
  return { grid: g, built: sample(h), urban: sample(urban), mass: sample(mass), cover: sample(coverS) };
}

/** Fine land-cover mask: r paved, g lawn, b wood, a sand. */
export function bakeCoverMap(rect, cell, polys, parks) {
  const g = makeGrid(rect, cell);
  const data = new Uint8Array(g.cols * g.rows * 4);
  const chan = { 0: 0, 1: 1, 2: 2, 3: 3 };
  const paint = (ring, ch) => fillRing(ring, g, (i) => {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = data[i * 4 + 3] = 0;
    data[i * 4 + ch] = 255;
  });
  for (const p of polys) if (p.c === 2 && p.f?.length > 3) paint(p.f, 2);
  for (const p of parks) if (p.f?.length > 3) paint(p.f, 1);
  for (const p of polys) if (p.c !== 2 && p.f?.length > 3 && chan[p.c] !== undefined) paint(p.f, chan[p.c]);
  const tex = dataTex(data, g.cols, g.rows, THREE.RGBAFormat, THREE.UnsignedByteType, true);
  return {
    tex,
    rect: new THREE.Vector4(g.minX, g.minZ, 1 / (g.cols * cell), 1 / (g.rows * cell)),
    at(x, z) {
      const c = Math.floor((x - g.minX) / cell), r = Math.floor((z - g.minZ) / cell);
      if (c < 0 || r < 0 || c >= g.cols || r >= g.rows) return -1;
      const i = (r * g.cols + c) * 4;
      for (let k = 0; k < 4; k++) if (data[i + k]) return k;
      return -1;
    },
  };
}
