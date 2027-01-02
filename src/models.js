/**
 * Low-poly street life: cars, PRT transit vehicles and pedestrians.
 *
 * Every model is in metres, has its origin at ground centre and faces +Z
 * (so the model's own left side is +X and its right/curb side is -X).
 * All merged geometries are indexed and carry `position`, `normal` and
 * `color` (linear RGB). Use them with a `vertexColors: true` material.
 * Nothing here touches the DOM, so the module imports cleanly in Node.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const colorCache = new Map();
/** sRGB hex -> linear RGB triple. */
function rgb(hex) {
  let c = colorCache.get(hex);
  if (!c) {
    const col = new THREE.Color(hex);
    c = [col.r, col.g, col.b];
    colorCache.set(hex, c);
  }
  return c;
}
const lin = (c) => (Array.isArray(c) ? c : rgb(c));

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const centroid = (pts) => mul(pts.reduce(add, [0, 0, 0]), 1 / pts.length);
const mirrorX = (p) => [-p[0], p[1], p[2]];

let groupCounter = 0;
/** A fresh smoothing group id; faces in one group share normals. */
const smoothGroup = () => ++groupCounter;

/**
 * Collects triangles for one component. `color` may be a hex, a linear
 * triple, or a function (point) -> colour for gradients. `group` 0 is flat.
 */
class Part {
  constructor({ crease = 60, limb = 0, part = 0 } = {}) {
    this.tris = [];
    this.crease = Math.cos(THREE.MathUtils.degToRad(crease));
    this.limb = limb;
    this.part = part;
  }

  /** Convex polygon, wound so that it faces along `out`. */
  face(pts, color, out, group = 0) {
    // Newell normal is stable for slightly non-planar or degenerate quads.
    let n = [0, 0, 0];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
    }
    if (Math.hypot(...n) < 1e-9) return this;
    const ring = dot(n, out) < 0 ? [...pts].reverse() : pts;
    const fn = norm(dot(n, out) < 0 ? mul(n, -1) : n);
    const cols = ring.map((p) => lin(typeof color === 'function' ? color(p) : color));
    for (let i = 1; i < ring.length - 1; i++) {
      const v = [ring[0], ring[i], ring[i + 1]];
      const tn = cross(sub(v[1], v[0]), sub(v[2], v[0]));
      const area = Math.hypot(...tn);
      if (area < 1e-9) continue;
      this.tris.push({ v, c: [cols[0], cols[i], cols[i + 1]], n: fn, w: area, g: group });
    }
    return this;
  }

  /** Same face on both sides of the X axis. */
  both(pts, color, out, group = 0) {
    this.face(pts, color, out, group);
    return this.face(pts.map(mirrorX), color, mirrorX(out), group);
  }

  /**
   * Skin a list of rings. `pick(i, j)` may return false to skip a quad or
   * `{ to, color, group }` to redirect it. `inside(i)` gives an interior point.
   */
  loft(rings, color, { closed = true, group = 0, pick = null, inside = null } = {}) {
    const count = rings[0].length;
    for (let i = 0; i < rings.length - 1; i++) {
      const a = rings[i], b = rings[i + 1];
      const mid = inside ? inside(i) : centroid([...a, ...b]);
      for (let j = 0; j < (closed ? count : count - 1); j++) {
        const k = (j + 1) % count;
        const o = pick ? pick(i, j) : {};
        if (o === false) continue;
        const q = [a[j], a[k], b[k], b[j]];
        (o.to || this).face(q, o.color ?? color, sub(centroid(q), mid), o.group ?? group);
      }
    }
    return this;
  }

  /** Axis-aligned box from min/max corners; `skip` lists omitted sides, e.g. 'b' for bottom. */
  box(x0, y0, z0, x1, y1, z1, color, skip = '') {
    const P = (i, j, k) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
    const sides = {
      r: [[1, 0, 0], [P(1, 0, 0), P(1, 1, 0), P(1, 1, 1), P(1, 0, 1)]],
      l: [[-1, 0, 0], [P(0, 0, 0), P(0, 1, 0), P(0, 1, 1), P(0, 0, 1)]],
      t: [[0, 1, 0], [P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1)]],
      b: [[0, -1, 0], [P(0, 0, 0), P(1, 0, 0), P(1, 0, 1), P(0, 0, 1)]],
      f: [[0, 0, 1], [P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1)]],
      k: [[0, 0, -1], [P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0)]],
    };
    for (const s in sides) if (!skip.includes(s)) this.face(sides[s][1], color, sides[s][0]);
    return this;
  }

  /** Thin square beam between two points. */
  beam(a, b, r, color) {
    const d = norm(sub(b, a));
    const u = mul(norm(cross(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), r);
    const v = mul(norm(cross(d, u)), r);
    const ring = (p) => [add(add(p, u), v), add(sub(p, u), v), sub(sub(p, u), v), sub(add(p, u), v)];
    return this.loft([ring(a), ring(b)], color);
  }

  build(withRig = false) {
    const key = (p) => `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)},${Math.round(p[2] * 2000)}`;
    const shared = new Map();
    for (const t of this.tris) {
      if (!t.g) continue;
      for (const p of t.v) {
        const k = `${t.g}|${key(p)}`;
        if (!shared.has(k)) shared.set(k, []);
        shared.get(k).push(t);
      }
    }
    const pos = [], nor = [], col = [], idx = [];
    const welded = new Map();
    for (const t of this.tris) {
      for (let i = 0; i < 3; i++) {
        const p = t.v[i], c = t.c[i], k = key(p);
        let n = t.n;
        if (t.g) {
          let acc = [0, 0, 0];
          for (const o of shared.get(`${t.g}|${k}`)) if (dot(o.n, t.n) >= this.crease) acc = add(acc, mul(o.n, o.w));
          n = norm(acc);
        }
        const w = `${k}|${n.map((x) => Math.round(x * 200))}|${c.map((x) => Math.round(x * 2000))}`;
        let id = welded.get(w);
        if (id === undefined) {
          id = pos.length / 3;
          welded.set(w, id);
          pos.push(...p);
          nor.push(...n);
          col.push(...c);
        }
        idx.push(id);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (withRig) {
      const count = pos.length / 3;
      g.setAttribute('limb', new THREE.Float32BufferAttribute(new Float32Array(count).fill(this.limb), 1));
      g.setAttribute('part', new THREE.Float32BufferAttribute(new Float32Array(count).fill(this.part), 1));
    }
    g.setIndex(idx);
    return g;
  }
}

function merge(parts, withRig = false) {
  const pieces = parts.filter((p) => p.tris.length).map((p) => p.build(withRig));
  const merged = mergeGeometries(pieces, false);
  pieces.forEach((p) => p.dispose());
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/* ------------------------------------------------------------------ cars */

const WHITE = 0xffffff;
const GLASS_LO = 0x141c24;
const GLASS_HI = 0x3a4a5a;
const TIRE = 0x1b1c1e;
const WELL = 0x111214;
const HUB = 0xa9adb2;
const PLASTIC = 0x2a2c30;
const HEAD = 0xc8c4b8;
const TAIL = 0x8a1414;

const glass = (y0, y1) => (p) => mix(lin(GLASS_LO), lin(GLASS_HI), THREE.MathUtils.clamp((p[1] - y0) / (y1 - y0), 0, 1));

/** Wheel on the +X or -X side; `x` is the outer face distance from centre. */
function wheel(part, side, x, z, r, width, seg, hubSeg, { hub = 0.6, hubColor = HUB } = {}) {
  const ring = (px, rad, n, phase = 0) =>
    Array.from({ length: n }, (_, i) => {
      const a = phase + (i / n) * Math.PI * 2;
      return [px, r - Math.cos(a) * rad, z + Math.sin(a) * rad];
    });
  const xo = side * x, xi = side * (x - width);
  const outer = ring(xo, r, seg), inside = ring(xi, r, seg);
  part.loft([inside, outer], TIRE, { group: smoothGroup() });
  part.face(outer, TIRE, [side, 0, 0]);
  part.face(ring(xo + side * 0.012, r * hub, hubSeg, Math.PI / hubSeg), hubColor, [side, 0, 0]);
}

/** Full ring from a half profile listed bottom -> top on +X. */
function fullRing(half, z, top) {
  const right = half.map(([x, y]) => [x, y, z]);
  const left = right.map(mirrorX).reverse();
  return top === undefined ? [...right, ...left] : [...right, [0, top, z], ...left];
}

/**
 * Greenhouse shared by all cars. Columns run rear -> front:
 * [zBelt, zRoof, side, top] where side/top ('g' glass, 'p' paint) describe
 * the span that starts at that column.
 */
function cabin(body, trim, { cols, belt, beltAt = () => belt, roof, wb, wt, crown = 0.04, bulge = 0.08, frame = 0 }) {
  const g = glass(belt, roof);
  const gs = smoothGroup(), gp = smoothGroup();
  const last = cols.length - 1;
  const rings = cols.map(([zb, zt], i) => {
    const end = i === 0 || i === last;
    const b = beltAt(zb);
    const y = end ? b : roof;
    const w = end ? wb : wt;
    const push = i === 0 ? -bulge : i === last ? bulge : i === 1 ? -bulge * 0.6 : i === last - 1 ? bulge * 0.6 : 0;
    return [[wb, b, zb], [w, y, zt], [0, y + crown, zt + push], [-w, y, zt], [-wb, b, zb]];
  });
  body.loft(rings, WHITE, {
    closed: false,
    inside: (i) => [0, belt - 0.3, (cols[i][0] + cols[i + 1][0] + cols[i][1] + cols[i + 1][1]) / 4],
    pick: (i, j) => {
      const isSide = j === 0 || j === 3;
      const kind = isSide ? cols[i][2] : cols[i][3];
      return kind === 'g' ? { to: trim, color: g, group: gs } : { to: body, color: WHITE, group: gp };
    },
  });
  if (frame) {
    // Painted edges framing the windshield and rear window.
    for (const [i0, i1, dir] of [[0, 1, -1], [last, last - 1, 1]]) {
      const a = rings[i0], b = rings[i1];
      const n = norm(cross(sub(b[1], a[1]), sub(a[2], a[1])));
      const out = n[2] * dir < 0 ? mul(n, -1) : n;
      const off = mul(out, 0.012);
      const inset = (r) => mix(r[1], r[2], frame / Math.abs(r[1][0]));
      body.both([a[1], inset(a), inset(b), b[1]].map((p) => add(p, off)), WHITE, out);
    }
  }
}

/** Sample a station table [z, ...values] at z. */
function sample(table, z) {
  if (z <= table[0][0]) return table[0];
  for (let i = 1; i < table.length; i++) {
    if (z <= table[i][0]) {
      const a = table[i - 1], b = table[i], t = (z - a[0]) / (b[0] - a[0]);
      return a.map((v, k) => lerp(v, b[k], t));
    }
  }
  return table[table.length - 1];
}

const SEDAN = { half: 2.22, axle: 1.38, r: 0.33 };

/** Modern sedan, about 4.5 x 1.85 x 1.45 m. `body` is white for instanceColor tinting. */
export function carGeometries() {
  const body = new Part({ crease: 70 });
  const trim = new Part({ crease: 60 });
  const { half: L, axle, r } = SEDAN;

  // [z, halfWidth, top, bottom]
  const table = [
    [-L, 0.76, 0.88, 0.34],
    [-2.02, 0.87, 0.97, 0.27],
    [-1.5, 0.92, 0.98, 0.24],
    [0, 0.93, 0.95, 0.23],
    [1.0, 0.925, 0.92, 0.23],
    [1.95, 0.86, 0.8, 0.24],
    [L, 0.74, 0.68, 0.3],
  ];
  // Stations around each axle lift the sill into a wheel arch.
  const arch = 0.42;
  const zs = [[-L, 0], [-2.02, 0]];
  for (const a of [-axle, axle]) {
    zs.push([a - arch, 0], [a - 0.33, 0.55], [a - 0.13, 0.7], [a + 0.13, 0.7], [a + 0.33, 0.55], [a + arch, 0]);
  }
  zs.push([1.95, 0], [L, 0]);
  const crown = 0.05;
  const rings = zs.map(([z, lift]) => {
    const [, w, top, bot] = sample(table, z);
    const sill = Math.max(bot, lift);
    const mid = Math.min(top - 0.06, Math.max(lerp(bot, top, 0.55), sill + 0.07));
    return fullRing([[w * 0.95, sill], [w, mid], [w * 0.9, top]], z, top + crown);
  });
  const gh = smoothGroup();
  body.loft(rings, WHITE, {
    group: gh,
    inside: (i) => [0, 0.55, (zs[i][0] + zs[i + 1][0]) / 2],
    pick: (i, j) => (j === 6 ? { to: trim, color: WELL, group: 0 } : {}),
  });
  body.face(rings[0], WHITE, [0, 0, -1], gh);
  body.face(rings[rings.length - 1], WHITE, [0, 0, 1], gh);

  cabin(body, trim, {
    belt: 0.93, beltAt: (z) => sample(table, z)[2] - 0.01, roof: 1.41, wb: 0.8, wt: 0.6, crown: 0.04, bulge: 0.1, frame: 0.08,
    cols: [
      [-1.7, -1.7, 'p', 'g'],
      [-1.62, -0.85, 'p', 'p'],
      [-1.15, -0.62, 'g', 'p'],
      [-0.3, -0.26, 'p', 'p'],
      [-0.2, -0.18, 'g', 'p'],
      [0.98, 0.28, 'g', 'g'],
      [1.08, 1.08],
    ],
  });

  for (const a of [-axle, axle]) {
    // Dark wheel well behind each tyre.
    trim.both([[0.66, 0.3, a - arch], [0.66, 0.3, a + arch], [0.66, 0.72, a + arch], [0.66, 0.72, a - arch]], WELL, [1, 0, 0]);
    for (const s of [-1, 1]) wheel(trim, s, 0.9, a, r, 0.22, 10, 6);
  }

  // Bumpers and grille.
  const F = L + 0.012;
  trim.face([[-0.4, 0.46, F], [0.4, 0.46, F], [0.34, 0.62, F], [-0.34, 0.62, F]], 0x17191c, [0, 0, 1]);
  trim.face([[-0.3, 0.535, F + 0.006], [0.3, 0.535, F + 0.006], [0.3, 0.555, F + 0.006], [-0.3, 0.555, F + 0.006]], HUB, [0, 0, 1]);
  for (const d of [-1, 1]) {
    const y0 = d > 0 ? 0.28 : 0.32, y1 = y0 + 0.13;
    const plan = [[0.8, 2.1], [0.74, L + 0.03], [-0.74, L + 0.03], [-0.8, 2.1]];
    const ring = (y) => plan.map(([x, z]) => [x, y, z * d]);
    trim.loft([ring(y0), ring(y1)], PLASTIC, { closed: false, inside: () => [0, y0 + 0.06, 0] });
    trim.face(ring(y1), PLASTIC, [0, 1, 0]);
  }
  // Rocker strips between the arches.
  trim.both([[0.89, 0.23, -0.96], [0.89, 0.23, 0.96], [0.905, 0.31, 0.96], [0.905, 0.31, -0.96]], PLASTIC, [1, 0, 0]);

  return { body: merge([body]), trim: merge([trim]) };
}

/** Headlight and taillight quads that sit on the `carGeometries()` sedan. */
export function carLightsGeometry() {
  const p = new Part();
  const z = SEDAN.half + 0.02;
  p.both([[0.42, 0.56, z], [0.69, 0.57, z], [0.66, 0.66, z], [0.4, 0.65, z]], HEAD, [0, 0, 1]);
  p.both([[0.36, 0.72, -z], [0.71, 0.7, -z], [0.68, 0.84, -z], [0.4, 0.82, -z]], TAIL, [0, 0, -1]);
  return merge([p]);
}

/* --------------------------------------------------------- parked cars */

function parkedCar(s) {
  const body = new Part({ crease: 70 });
  const trim = new Part({ crease: 70 });
  const L = s.len / 2;
  const gh = smoothGroup();
  // [z, halfWidth, top]
  const rings = s.hull.map(([z, w, top]) => fullRing([[w * 0.97, s.sill], [w, lerp(s.sill, top, 0.6)], [w * 0.9, top]], z));
  body.loft(rings, WHITE, {
    group: gh,
    inside: (i) => [0, s.sill + 0.2, (s.hull[i][0] + s.hull[i + 1][0]) / 2],
    pick: (i, j) => (j === 5 ? { to: trim, color: WELL, group: 0 } : {}),
  });
  body.face(rings[0], WHITE, [0, 0, -1]);
  body.face(rings[rings.length - 1], WHITE, [0, 0, 1]);
  cabin(body, trim, { crown: 0.03, bulge: 0.06, ...s.cabin });

  for (const a of s.axles) {
    for (const side of [-1, 1]) {
      const x = side * (s.w + 0.005);
      const R = s.r + 0.06;
      trim.face([[x, s.sill, a - R], [x, s.r + R * 0.8, a - R * 0.6], [x, s.r + R * 0.8, a + R * 0.6], [x, s.sill, a + R]], WELL, [side, 0, 0]);
      wheel(trim, side, s.w + 0.02, a, s.r, 0.2, 7, 4, { hub: 0.62 });
    }
  }

  const [, wf, tf] = s.hull[s.hull.length - 1];
  const [, wr, tr] = s.hull[0];
  const quad = (x0, x1, y0, y1, d, c, mirror = false) => {
    const z = d * (L + 0.012);
    const q = [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
    if (mirror) trim.both(q, c, [0, 0, d]);
    else trim.face(q, c, [0, 0, d]);
  };
  quad(-wf * 0.95, wf * 0.95, s.sill, s.sill + 0.12, 1, PLASTIC);
  quad(-wr * 0.95, wr * 0.95, s.sill, s.sill + 0.12, -1, PLASTIC);
  quad(-wf * 0.45, wf * 0.45, lerp(s.sill, tf, 0.45), tf - 0.06, 1, 0x17191c);
  quad(wf * 0.55, wf * 0.9, tf - 0.15, tf - 0.05, 1, HEAD, true);
  quad(wr * 0.7, wr * 0.95, tr - 0.24, tr - 0.06, -1, TAIL, true);
  quad(-0.16, 0.16, s.sill + 0.2, s.sill + 0.34, -1, 0xc9c4a8);
  if (s.extra) s.extra(trim);
  return { body: merge([body]), trim: merge([trim]) };
}

/** Cheaper parked vehicles, in order: sedan, SUV, pickup. */
export function parkedCarVariants() {
  const sedan = carGeometries();
  {
    // Parked cars keep unlit lamps on the trim mesh.
    const lamps = carLightsGeometry();
    sedan.trim = mergeGeometries([sedan.trim, lamps]);
  }
  const suv = parkedCar({
    len: 4.7, w: 0.95, r: 0.38, sill: 0.34, axles: [-1.42, 1.45],
    hull: [[-2.35, 0.86, 1.12], [-2.1, 0.95, 1.16], [1.2, 0.95, 1.14], [2.35, 0.82, 1.0]],
    cabin: {
      belt: 1.13, roof: 1.72, wb: 0.84, wt: 0.68,
      cols: [[-2.25, -2.25, 'p', 'g'], [-2.2, -1.95, 'p', 'p'], [-1.9, -1.72, 'g', 'p'], [0.0, 0.0, 'p', 'p'], [0.12, 0.1, 'g', 'p'], [1.2, 0.55, 'g', 'g'], [1.25, 1.25]],
    },
  });
  const pickup = parkedCar({
    len: 5.4, w: 0.98, r: 0.4, sill: 0.42, axles: [-1.7, 1.75],
    hull: [[-2.7, 0.94, 1.2], [-2.5, 0.98, 1.22], [1.6, 0.98, 1.24], [2.7, 0.88, 1.14]],
    cabin: {
      belt: 1.21, roof: 1.85, wb: 0.86, wt: 0.72, bulge: 0.03,
      cols: [[-0.55, -0.55, 'p', 'g'], [-0.54, -0.48, 'p', 'p'], [-0.42, -0.38, 'g', 'p'], [0.35, 0.3, 'p', 'p'], [0.45, 0.38, 'g', 'p'], [1.5, 0.85, 'g', 'g'], [1.55, 1.55]],
    },
    extra: (trim) => {
      // Open bed suggested by a dark inset liner.
      trim.face([[-0.74, 1.235, -2.55], [0.74, 1.235, -2.55], [0.74, 1.24, -0.65], [-0.74, 1.24, -0.65]], 0x26282b, [0, 1, 0]);
    },
  });
  return [sedan, suv, pickup];
}

/* -------------------------------------------------------------- transit */

const PRT_WHITE = 0xf1f1ee;
const PRT_MAROON = 0x8e1b3a;
const PRT_PURPLE = 0x5b2c83;
const PRT_GOLD = 0xf2b21b;
const PRT_RED = 0xc8102e;
const ROOF_GREY = 0xb9bcc0;
const UNDER = 0x2b2d31;
const AMBER = 0xffa51f;

/** Flat decal on a side plane at x = ±x; pts are [z, y]. */
function sideDecal(part, side, x, pts, color) {
  part.face(pts.map(([z, y]) => [side * x, y, z]), color, [side, 0, 0]);
}
function sideRect(part, side, x, z0, z1, y0, y1, color) {
  sideDecal(part, side, x, [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], color);
}
/** Flat decal on an end plane at z, facing dir. */
function endRect(part, dir, z, x0, x1, y0, y1, color) {
  part.face([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], color, [0, 0, dir]);
}

/** Pittsburgh Regional Transit 40 ft bus, 12 x 2.6 x 3.1 m. */
export function busGeometry() {
  const shell = new Part({ crease: 50 });
  const deco = new Part();
  const running = new Part({ crease: 50 });
  const W = 1.27, L = 5.97, floor = 0.32, top = 2.95;

  // Plan outline with chamfered corners, extruded upward with a rounded roof edge.
  const plan = (inset) => {
    const w = W - inset, l = L - inset, c = 0.18;
    return [[w, l - c], [w - c, l], [-w + c, l], [-w, l - c], [-w, -l + c], [-w + c, -l], [w - c, -l], [w, -l + c]];
  };
  const level = (y, inset) => plan(inset).map(([x, z]) => [x, y, z]);
  const rings = [level(floor, 0.02), level(floor + 0.1, 0), level(top - 0.18, 0), level(top - 0.05, 0.07), level(top, 0.2)];
  const gs = smoothGroup();
  shell.loft(rings, PRT_WHITE, { group: gs });
  shell.face(rings[4], PRT_WHITE, [0, 1, 0]);
  shell.face(rings[0], UNDER, [0, -1, 0]);
  // Rooftop HVAC brings the height to 3.1 m.
  shell.box(-0.85, top, -4.6, 0.85, 3.1, -2.2, ROOF_GREY, 'b');

  const g = glass(1.35, 2.6);
  const X1 = W + 0.01, X2 = W + 0.02, X3 = W + 0.03;
  const axles = [-3.1, 3.4];

  for (const s of [-1, 1]) {
    // Window band with mullions.
    sideDecal(deco, s, X1, [[-3.3, 1.45], [5.6, 1.45], [5.6, 2.6], [-4.3, 2.6]], g);
    for (let z = -2.6; z < 5; z += 1.4) sideRect(deco, s, X2, z - 0.05, z + 0.05, 1.45, 2.6, 0x15181c);

    // Swoosh: three stripes run along the skirt and sweep up over the rear.
    // Each station is [z, y, dz, dy] spanning the full band.
    const path = [[5.7, 0.95, 0, 0.3], [2.5, 0.98, 0, 0.34], [-0.5, 1.0, 0, 0.38], [-2.4, 1.02, 0.1, 0.42],
      [-3.6, 1.12, 0.35, 0.45], [-4.6, 1.45, 0.7, 0.4], [-5.3, 2.0, 0.95, 0.3], [-5.7, 2.72, 1.1, 0]];
    const bands = [[PRT_MAROON, 0, 0.42], [PRT_PURPLE, 0.48, 0.3], [PRT_GOLD, 0.83, 0.17]];
    for (const [c, off, th] of bands) {
      const edge = (k, o) => [path[k][0] + path[k][2] * o, path[k][1] + path[k][3] * o];
      for (let k = 0; k < path.length - 1; k++) {
        sideDecal(deco, s, X2 + 0.004, [edge(k, off), edge(k + 1, off), edge(k + 1, off + th), edge(k, off + th)], c);
      }
    }

    for (const a of axles) {
      sideDecal(deco, s, X3 - 0.003, [[a - 0.62, floor], [a - 0.5, 0.95], [a - 0.25, 1.1], [a + 0.25, 1.1], [a + 0.5, 0.95], [a + 0.62, floor]], WELL);
      wheel(running, s, W + 0.018, a, 0.5, 0.3, 12, 8, { hub: 0.55 });
    }
  }
  // Curb-side doors.
  for (const [z0, z1] of [[4.3, 5.5], [-0.9, 0.4]]) {
    sideRect(deco, -1, X3 - 0.003, z0, z1, 0.42, 2.6, 0x1a2027);
    const m = (z0 + z1) / 2;
    sideRect(deco, -1, X3, z0 + 0.08, m - 0.04, 0.7, 2.5, g);
    sideRect(deco, -1, X3, m + 0.04, z1 - 0.08, 0.7, 2.5, g);
  }

  // Front: windshield, destination sign, lamps, bumper.
  const F = L + 0.012;
  endRect(deco, 1, F, -1.08, 1.08, 1.05, 2.38, g);
  endRect(deco, 1, F, -1.0, 1.0, 2.42, 2.76, 0x101114);
  endRect(deco, 1, F + 0.01, -0.88, -0.55, 2.5, 2.68, AMBER);
  for (let i = 0; i < 6; i++) endRect(deco, 1, F + 0.01, -0.42 + i * 0.22, -0.27 + i * 0.22, 2.53, 2.65, AMBER);
  endRect(deco, 1, F, -1.08, 1.08, 0.86, 0.98, PRT_MAROON);
  endRect(deco, 1, F, -1.08, 1.08, 0.8, 0.85, PRT_GOLD);
  for (const s of [-1, 1]) {
    endRect(deco, 1, F, s * 0.62, s * 1.02, 0.62, 0.76, HEAD);
    endRect(deco, -1, -F, s * 0.85, s * 1.05, 0.8, 1.3, TAIL);
    deco.box(-1.12, 0.32, s > 0 ? L - 0.1 : -6, 1.12, 0.56, s > 0 ? 6 : -L + 0.1, PLASTIC, s > 0 ? 'k' : 'f');
  }
  // Rear window and engine grille.
  endRect(deco, -1, -F, -0.9, 0.9, 1.9, 2.55, g);
  endRect(deco, -1, -F, -0.7, 0.7, 0.75, 1.5, UNDER);
  endRect(deco, -1, -F, -1.08, 1.08, 1.62, 1.8, PRT_PURPLE);

  return merge([shell, deco, running]);
}

/** Two-section articulated PRT light rail vehicle, about 25 m long. */
export function railGeometry() {
  const shell = new Part({ crease: 50 });
  const deco = new Part();
  const running = new Part({ crease: 50 });
  const W = 1.32, floor = 0.75, top = 3.55, gap = 0.45, end = 12.5;
  const g = glass(1.9, 2.95);

  // Cross-section with a slight tumblehome and rounded roof.
  const section = (z, s = 1, drop = 0) => {
    const w = W * s, t = top - drop;
    return fullRing([[w * 0.96, floor], [w, floor + 0.3], [w, t - 0.45], [w * 0.9, t - 0.12], [w * 0.65, t]], z);
  };
  // Nose stations: [distance from centre, width scale, roof drop]
  const nose = [[11.2, 1, 0], [12.0, 0.93, 0.08], [end, 0.72, 0.4]];

  for (const d of [-1, 1]) {
    const st = [[gap, 1, 0], ...nose];
    const rings = st.map(([z, s, drop]) => section(d * z, s, drop));
    const gs = smoothGroup();
    shell.loft(rings, PRT_WHITE, { group: gs, pick: (i, j) => (j === 9 ? { to: running, color: UNDER, group: 0 } : {}) });
    shell.face(rings[0], PRT_WHITE, [0, 0, -d]);
    shell.face(rings[rings.length - 1], PRT_WHITE, [0, 0, d]);

    const Z = (a, b) => (d > 0 ? [a, b] : [-b, -a]);
    const X1 = W + 0.012, X2 = W + 0.024;
    for (const s of [-1, 1]) {
      sideRect(deco, s, X1, ...Z(gap, 11.2), 1.35, 1.72, PRT_RED);
      sideRect(deco, s, X1, ...Z(gap, 11.2), 1.2, 1.27, PRT_RED);
      // Doors near the cab and near the articulation, windows between.
      const doors = [[1.6, 2.9], [9.2, 10.5]];
      for (const [a, b] of doors) {
        const m = (a + b) / 2;
        sideRect(deco, s, X2, ...Z(a, b), 1.0, 3.0, 0x8d9298);
        sideRect(deco, s, X2 + 0.01, ...Z(a + 0.12, m - 0.06), 1.85, 2.85, g);
        sideRect(deco, s, X2 + 0.01, ...Z(m + 0.06, b - 0.12), 1.85, 2.85, g);
      }
      for (let k = 0; k < 4; k++) {
        const a = 3.25 + k * 1.42;
        sideRect(deco, s, X1, ...Z(a, a + 1.22), 1.95, 2.95, g);
      }
      sideRect(deco, s, X1, ...Z(10.7, 11.15), 1.95, 2.95, g);
      sideRect(deco, s, X1, ...Z(0.7, 1.35), 1.95, 2.95, g);
    }
    // Stripe and cab glass wrap around the nose.
    for (let i = 0; i < nose.length - 1; i++) {
      const [za, sa, da] = nose[i], [zb, sb, db] = nose[i + 1];
      const strip = (y0, y1a, y1b, c) => {
        const xa = W * sa + 0.015, xb = W * sb + 0.015;
        deco.both([[xa, y0, d * za], [xb, y0, d * zb], [xb, y1b, d * zb], [xa, y1a, d * za]], c, [1, 0, d * 0.5]);
      };
      strip(1.35, 1.72, 1.72, PRT_RED);
      strip(1.95, 2.95 - da, 2.95 - db * 0.6, g);
    }
    const F = d * (end + 0.012), hw = W * 0.72;
    endRect(deco, d, F, -hw, hw, 1.35, 1.72, PRT_RED);
    endRect(deco, d, F, -hw + 0.08, hw - 0.08, 1.9, 2.68, g);
    endRect(deco, d, F, -0.55, 0.55, 2.74, 2.98, 0x101114);
    endRect(deco, d, F + d * 0.01, -0.42, 0.42, 2.81, 2.91, AMBER);
    for (const s of [-1, 1]) endRect(deco, d, F, s * 0.5, s * 0.8, 1.12, 1.28, d > 0 ? HEAD : TAIL);
    deco.box(-0.18, 0.62, Math.min(d * (end - 0.4), d * (end + 0.25)), 0.18, 0.85, Math.max(d * (end - 0.4), d * (end + 0.25)), UNDER);

    // Roof equipment and underfloor boxes.
    const [r0, r1] = Z(6.5, 9.5), [u0, u1] = Z(2.2, 7.6);
    deco.box(-0.8, top - 0.02, r0, 0.8, top + 0.25, r1, ROOF_GREY, 'b');
    running.box(-1.0, 0.4, u0, 1.0, floor, u1, UNDER, 't');
  }

  // Articulation bellows.
  const bellows = [];
  for (let i = 0; i <= 6; i++) {
    const z = lerp(-gap, gap, i / 6), w = W * (i % 2 ? 0.86 : 0.93);
    bellows.push(fullRing([[w, floor + 0.05], [w, top - 0.5], [w * 0.7, top - 0.15]], z));
  }
  deco.loft(bellows, 0x3a3c40);

  // Three bogies, the middle one under the articulation.
  for (const b of [-9.3, 0, 9.3]) {
    running.box(-0.95, 0.25, b - 1.3, 0.95, floor, b + 1.3, UNDER, 't');
    for (const o of [-0.95, 0.95]) for (const s of [-1, 1]) wheel(running, s, 1.02, b + o, 0.36, 0.14, 10, 6, { hub: 0.5, hubColor: 0x6d7177 });
  }

  // Single-arm pantograph on the front section.
  const pz = 3.2, steel = 0x4a4d52;
  deco.box(-0.6, top, pz - 0.7, 0.6, top + 0.15, pz + 0.7, steel, 'b');
  const base = [0, top + 0.15, pz + 0.5], knee = [0, top + 0.85, pz - 0.8], head = [0, top + 1.55, pz + 0.2];
  deco.beam(base, knee, 0.05, steel);
  for (const s of [-1, 1]) deco.beam(knee, [s * 0.35, head[1], head[2]], 0.03, steel);
  deco.beam([0, top + 0.15, pz - 0.3], [0, top + 0.55, pz - 0.25], 0.025, steel);
  deco.box(-0.85, head[1], head[2] - 0.15, 0.85, head[1] + 0.06, head[2] + 0.15, 0x2a2c30);
  for (const s of [-1, 1]) deco.beam([s * 0.85, head[1] + 0.03, head[2]], [s * 1.0, head[1] - 0.12, head[2]], 0.025, steel);

  return merge([shell, deco, running]);
}

/* --------------------------------------------------------------- people */

const SKIN = 0xc8956f;
const SHIRT = 0xc4c8cc;
const TROUSERS = 0x34435c;
const HAIR = 0x3b2a20;
const SHOES = 0x26262a;

const HIP_Y = 0.92, HIP_X = 0.1, SHOULDER_Y = 1.4, SHOULDER_X = 0.215;

/** Vertical tube through [y, rx, rz, cx, cz] levels (bottom -> top). */
function tube(part, levels, seg, color, { capTop = true, capBottom = true } = {}) {
  const rings = levels.map(([y, rx, rz, cx = 0, cz = 0]) =>
    Array.from({ length: seg }, (_, i) => {
      const a = ((i + 0.5) / seg) * Math.PI * 2;
      return [cx + Math.sin(a) * rx, y, cz + Math.cos(a) * rz];
    }),
  );
  const g = smoothGroup();
  part.loft(rings, color, { group: g });
  if (capBottom) part.face(rings[0], color, [0, -1, 0], g);
  if (capTop) part.face(rings[rings.length - 1], color, [0, 1, 0], g);
}

/**
 * 1.75 m pedestrian for instancing. Extra float attributes:
 *   limb: -1 left leg, 1 right leg, -0.5 left arm, 0.5 right arm, 0 torso/head
 *         (left is +X). Pivots: hips at y=0.92, shoulders at y=1.40, z=0.
 *   part: 0 clothing (tintable), 1 skin, 2 trousers, 3 hair/shoes.
 */
export function personGeometry() {
  const P = (limb, part) => new Part({ crease: 100, limb, part });
  const torso = P(0, 0), pelvis = P(0, 2), skin = P(0, 1), hair = P(0, 3);
  const parts = [torso, pelvis, skin, hair];

  tube(pelvis, [[0.84, 0.13, 0.09], [0.92, 0.175, 0.115], [1.0, 0.165, 0.11]], 6, TROUSERS, { capTop: false });
  tube(torso, [[0.98, 0.175, 0.12], [1.12, 0.16, 0.11], [1.3, 0.2, 0.13], [1.42, 0.215, 0.115], [1.48, 0.09, 0.075]], 6, SHIRT, { capBottom: false });
  tube(skin, [[1.45, 0.055, 0.055], [1.56, 0.05, 0.055]], 5, SKIN, { capTop: false, capBottom: false });
  tube(skin, [[1.52, 0.05, 0.06, 0, 0.02], [1.58, 0.085, 0.1, 0, 0.01], [1.7, 0.088, 0.1, 0, -0.005]], 6, SKIN, { capTop: false });

  // Hair cap: lower at the back, higher over the forehead.
  const seg = 6;
  const hairRing = (y, rx, rz, tilt) =>
    Array.from({ length: seg }, (_, i) => {
      const a = ((i + 0.5) / seg) * Math.PI * 2;
      const c = Math.cos(a);
      return [Math.sin(a) * rx, y + tilt * c, c * rz - 0.008];
    });
  const hr = [hairRing(1.64, 0.102, 0.12, 0.05), hairRing(1.715, 0.1, 0.115, 0.008), hairRing(1.75, 0.055, 0.065, 0)];
  const gh = smoothGroup();
  hair.loft(hr, HAIR, { group: gh, inside: () => [0, 1.62, 0] });
  hair.face(hr[2], HAIR, [0, 1, 0], gh);

  for (const s of [1, -1]) {
    const side = -s; // +X is the left side -> negative limb id
    const x = s * HIP_X;
    const leg = P(side, 2), shoe = P(side, 3);
    tube(leg, [[0.08, 0.052, 0.058, x, 0], [0.5, 0.066, 0.072, x, 0.01], [HIP_Y + 0.02, 0.088, 0.098, x, 0]], 6, TROUSERS, { capBottom: false });
    tube(shoe, [[0, 0.06, 0.145, x, 0.05], [0.11, 0.055, 0.075, x, 0.01]], 6, SHOES, { capTop: false, capBottom: false });

    const ax = s * (SHOULDER_X - 0.01);
    const arm = P(side * 0.5, 0), hand = P(side * 0.5, 1);
    tube(arm, [[0.9, 0.042, 0.045, ax + s * 0.02, 0.02], [1.15, 0.052, 0.056, ax + s * 0.015, 0], [SHOULDER_Y - 0.02, 0.062, 0.066, ax, 0], [SHOULDER_Y + 0.04, 0.03, 0.035, ax - s * 0.035, 0]], 5, SHIRT, { capBottom: false });
    tube(hand, [[0.79, 0.03, 0.04, ax + s * 0.022, 0.03], [0.92, 0.038, 0.042, ax + s * 0.02, 0.02]], 5, SKIN, { capTop: false });
    parts.push(leg, shoe, arm, hand);
  }
  return merge(parts, true);
}

/**
 * Walkable avatar, 1.75 m tall with feet at y=0, facing +Z.
 * `color` tints the shirt. `group.userData.gait(t, moving)` takes a phase in
 * radians and swings the limbs about X; they rest at 0 when not moving.
 */
export function createPerson(color = 0xe4b63f) {
  const root = new THREE.Group();
  root.name = 'person';
  const mat = (c, roughness = 0.8) => new THREE.MeshStandardMaterial({ color: c, roughness });
  const shirt = mat(color, 0.85), skin = mat(SKIN, 0.6), trousers = mat(TROUSERS, 0.9), dark = mat(HAIR, 0.7);

  const sphere = new THREE.SphereGeometry(1, 16, 12);
  const mesh = (parent, geo, m, x, y, z, sx = 1, sy = 1, sz = 1) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.scale.set(sx, sy, sz);
    o.castShadow = true;
    parent.add(o);
    return o;
  };
  const lathe = (profile) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 18);

  // Torso and pelvis, flattened front to back.
  mesh(root, lathe([[0, 0.82], [0.1, 0.83], [0.16, 0.88], [0.17, 0.95], [0.16, 1.02], [0, 1.02]]), trousers, 0, 0, 0, 1, 1, 0.68);
  mesh(root, lathe([[0, 0.97], [0.17, 0.97], [0.172, 1.0], [0.158, 1.12], [0.18, 1.24], [0.2, 1.34], [0.205, 1.4], [0.15, 1.455], [0.06, 1.49], [0, 1.49]]), shirt, 0, 0, 0, 1, 1, 0.66);

  // Neck and head.
  mesh(root, new THREE.CylinderGeometry(0.048, 0.055, 0.14, 12), skin, 0, 1.51, 0);
  mesh(root, sphere, skin, 0, 1.625, 0.005, 0.09, 0.115, 0.105);
  // Hair shell: a hemisphere whose rim drops toward the back of the head.
  const cap = new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const cp = cap.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(cp, i);
    const polar = Math.acos(THREE.MathUtils.clamp(v.y, -1, 1)) / (Math.PI / 2);
    const az = Math.atan2(v.x, v.z);
    const reach = Math.PI * lerp(0.36, 0.68, (1 - Math.cos(az)) / 2);
    v.setFromSphericalCoords(1, polar * reach, az);
    cp.setXYZ(i, v.x, v.y, v.z);
  }
  cap.computeVertexNormals();
  mesh(root, cap, dark, 0, 1.627, 0.002, 0.099, 0.123, 0.115);
  mesh(root, sphere, skin, 0, 1.615, 0.108, 0.016, 0.024, 0.02); // nose
  for (const s of [-1, 1]) {
    mesh(root, sphere, dark, s * 0.033, 1.64, 0.1, 0.011, 0.012, 0.008);
    mesh(root, sphere, skin, s * 0.09, 1.62, 0, 0.014, 0.026, 0.02);
  }

  const pivot = (name, x, y) => {
    const p = new THREE.Group();
    p.name = name;
    p.position.set(x, y, 0);
    root.add(p);
    return p;
  };
  const legGeo = lathe([[0, -0.86], [0.05, -0.86], [0.055, -0.75], [0.066, -0.58], [0.064, -0.44], [0.08, -0.22], [0.088, -0.02], [0.07, 0.05], [0, 0.08]]);
  const armGeo = lathe([[0, -0.52], [0.04, -0.51], [0.048, -0.38], [0.05, -0.27], [0.058, -0.12], [0.06, -0.02], [0.045, 0.03], [0, 0.05]]);

  const legs = [], arms = [];
  for (const [s, label] of [[1, 'left'], [-1, 'right']]) {
    const leg = pivot(`${label}Leg`, s * HIP_X, HIP_Y);
    mesh(leg, legGeo, trousers, 0, 0, 0);
    mesh(leg, sphere, dark, 0, -HIP_Y + 0.055, 0.05, 0.06, 0.055, 0.135);
    legs.push(leg);

    const arm = pivot(`${label}Arm`, s * (SHOULDER_X - 0.01), SHOULDER_Y - 0.01);
    const hang = new THREE.Group();
    hang.rotation.z = s * 0.07;
    arm.add(hang);
    mesh(hang, armGeo, shirt, 0, 0, 0);
    mesh(hang, sphere, skin, 0, -0.56, 0.005, 0.038, 0.065, 0.046);
    arms.push(arm);
  }

  root.userData.gait = (t, moving) => {
    const swing = moving ? Math.sin(t) : 0;
    legs[0].rotation.x = moving ? swing * 0.5 : 0;
    legs[1].rotation.x = moving ? -swing * 0.5 : 0;
    arms[0].rotation.x = moving ? -swing * 0.45 : 0;
    arms[1].rotation.x = moving ? swing * 0.45 : 0;
  };
  return root;
}
