/**
 * One road network for rendering, traffic, pedestrians and street furniture.
 *
 * Roads are kept as centreline segments with a cross-section. The ground
 * shader evaluates the union of those segments analytically per pixel, so
 * intersections, kerb returns and sidewalks come out continuous with no
 * overlapping geometry and nothing floating above the terrain.
 */

export const ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'link', 'pedestrian'];
const RANK = { motorway: 6, trunk: 6, primary: 5, secondary: 4, tertiary: 3, link: 2, residential: 2, unclassified: 2, living_street: 1, pedestrian: 1 };
export const CURB_HEIGHT = 0.15;

export const isDowntown = (x, z) => x > -650 && x < 1050 && z > -560 && z < 620 && !(x > 700 && z < -250);
export const isStrip = (x, z) => x > 850 && x < 2700 && z > -2300 && z < -500;

/** Cross-section in metres for one way. */
export function crossSection(cls, lanes, oneway, x, z) {
  const core = isDowntown(x, z);
  const busy = core || isStrip(x, z) || Math.hypot(x - 4200, z + 150) < 900;
  let n = lanes || 0;
  let half, walk, parking = 0;
  switch (cls) {
    case 'motorway':
    case 'trunk':
      n = n || (oneway ? 2 : 4);
      half = (n * 3.6) / 2 + 1.6;
      walk = 0;
      break;
    case 'link':
      n = n || 1;
      half = (n * 3.8) / 2 + 1.2;
      walk = 0;
      break;
    case 'pedestrian':
      n = 0;
      half = 3;
      walk = 0;
      break;
    case 'primary':
    case 'secondary':
    case 'tertiary':
      n = Math.min(6, n || (oneway ? 2 : cls === 'primary' ? 4 : 2));
      parking = n <= 3 ? (oneway ? 1.2 : 2.2) : 0.4;
      half = (n * 3.3) / 2 + parking;
      walk = core ? 4.2 : busy ? 3.4 : 2.4;
      break;
    default:
      n = Math.min(3, n || (oneway ? 1 : 2));
      parking = oneway ? 1.3 : 1.6;
      half = (n * (oneway ? 3.6 : 2.9)) / 2 + parking;
      walk = core ? 3.2 : 2.0;
  }
  return { lanes: n, half: Math.min(13, half), walk, parking, rank: RANK[cls] ?? 2 };
}

export function decodeRoads(json) {
  if (!json?.roads?.length) return null;
  const classes = json.classes || ROAD_CLASSES;
  return json.roads.map((rec) => {
    const c = [];
    let x = 0, z = 0;
    for (let i = 4; i < rec.length; i += 2) {
      x += rec[i];
      z += rec[i + 1];
      c.push([x / 10, z / 10]);
    }
    const f = rec[2];
    if (f & 2) c.reverse();
    return { cls: classes[rec[0]], lanes: rec[1], oneway: !!(f & 3), bridge: !!(f & 4), tunnel: !!(f & 8), brick: !!(f & 16), name: json.names?.[rec[3]] || '', c };
  });
}

/** Fallback when roads.json is missing: merge the two older extracts. */
export function legacyRoads(streets = [], detail = null) {
  const out = [];
  let box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of detail?.roads || []) {
    const c = r.oneway === '-1' ? [...r.c].reverse() : r.c;
    out.push({ cls: r.highway, lanes: r.lanes, oneway: r.oneway === 'yes' || r.oneway === '-1', bridge: r.bridge, tunnel: r.tunnel, brick: false, name: r.name, c });
    for (const [x, z] of c) box = [Math.min(box[0], x), Math.min(box[1], z), Math.max(box[2], x), Math.max(box[3], z)];
  }
  const byRank = ['living_street', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary'];
  for (const s of streets) {
    const [x, z] = s.c[0];
    const covered = x > box[0] + 150 && x < box[2] - 150 && z > box[1] + 150 && z < box[3] - 150;
    if (covered && s.r < 5) continue;
    out.push({ cls: byRank[s.r ?? 1] || 'residential', lanes: 0, oneway: false, bridge: false, tunnel: false, brick: false, name: '', c: s.c });
  }
  return out;
}

const key = (p) => (Math.round(p[0] * 4) + 40000) * 100000 + Math.round(p[1] * 4) + 40000;

/** Drop near-collinear vertices, always keeping shared nodes. */
function simplify(c, keep, tol = 0.35) {
  if (c.length < 3) return c;
  const out = [c[0]];
  let a = c[0];
  for (let i = 1; i < c.length - 1; i++) {
    const p = c[i], b = c[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    const dev = Math.abs((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / len;
    if (keep(p) || dev > tol || len > 120) {
      out.push(p);
      a = p;
    }
  }
  out.push(c[c.length - 1]);
  return out;
}

export function buildRoadNetwork(roads, { waterIndex = null, isBlocked = null, cell = 32 } = {}) {
  const usable = roads.filter((r) => !r.tunnel && r.c.length >= 2);
  const degree = new Map();
  const widest = new Map();
  const best = new Map();
  for (const r of usable) {
    const m = r.c[r.c.length >> 1];
    Object.assign(r, crossSection(r.cls, r.lanes, r.oneway, m[0], m[1]));
    r.c.forEach((p, i) => {
      const k = key(p);
      degree.set(k, (degree.get(k) || 0) + (i === 0 || i === r.c.length - 1 ? 1 : 2));
      widest.set(k, Math.max(widest.get(k) || 0, r.half));
      best.set(k, Math.max(best.get(k) || 0, r.rank));
    });
  }

  // Fit the carriageway between the buildings that line it.
  if (isBlocked) {
    for (const r of usable) {
      if (!r.walk) continue;
      let clear = Infinity;
      for (let i = 1; i < r.c.length; i++) {
        const a = r.c[i - 1], b = r.c[i];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 8) continue;
        const nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len;
        const steps = Math.min(4, Math.ceil(len / 30));
        for (let s = 0; s < steps; s++) {
          const t = (s + 0.5) / steps;
          const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
          for (const side of [-1, 1]) {
            for (let d = 3; d < Math.min(clear, r.half + 2); d += 0.75) {
              if (isBlocked(x + nx * d * side, z + nz * d * side)) { clear = d; break; }
            }
          }
        }
      }
      if (clear < r.half + 1.6) {
        r.half = Math.max(2.6, clear - 1.8);
        r.parking = Math.max(0, r.half - (r.lanes * 3) / 2);
        r.lanes = Math.max(1, Math.min(r.lanes, Math.floor((r.half * 2) / 2.9)));
      }
    }
  }

  const segs = [];
  const junctions = new Map();
  const bridges = [];
  let wayId = 0;
  const ids = new Map();
  for (const r of usable) {
    const c = simplify(r.c, (p) => degree.get(key(p)) > 2);
    const id = r.name ? ids.get(r.name) ?? (ids.set(r.name, ++wayId), wayId) : ++wayId;
    r.id = id;
    let length = 0;
    const cum = [0];
    for (let i = 1; i < c.length; i++) cum.push((length += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1])));
    if (length < 1) continue;
    if (r.bridge) {
      bridges.push({ ...r, c, length });
      continue;
    }
    // Split into runs between junctions so markings know where to stop.
    let start = 0;
    for (let i = 1; i < c.length; i++) {
      const k = key(c[i]);
      const junction = degree.get(k) > 2;
      if (!junction && i < c.length - 1) continue;
      const k0 = key(c[start]);
      const j0 = degree.get(k0) > 2, j1 = junction;
      const run = cum[i] - cum[start];
      const cut0 = j0 ? widest.get(k0) + 1.5 : -1000;
      const cut1 = j1 ? widest.get(k) + 1.5 : -1000;
      const crossing = r.walk > 0 && run > 30;
      for (let j = start; j < i; j++) {
        const a = c[j], b = c[j + 1];
        const len = cum[j + 1] - cum[j];
        if (len < 0.05) continue;
        if (waterIndex && waterIndex.inside((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) continue;
        segs.push({
          a, b, len, ux: (b[0] - a[0]) / len, uz: (b[1] - a[1]) / len,
          road: r, id, half: r.half, walk: r.walk, s: cum[j] - cum[start], run,
          cut0, cut1,
          cross0: crossing && j0 && best.get(k0) >= 3,
          cross1: crossing && j1 && best.get(k) >= 3,
        });
      }
      for (const [kk, on, p] of [[k0, j0, c[start]], [k, j1, c[i]]]) {
        if (!on) continue;
        let jn = junctions.get(kk);
        if (!jn) junctions.set(kk, (jn = { x: p[0], z: p[1], half: widest.get(kk), rank: best.get(kk), arms: [] }));
        const q = kk === k0 ? c[start + 1] : c[i - 1];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        jn.arms.push({ ux: (q[0] - p[0]) / l, uz: (q[1] - p[1]) / l, road: r, run });
      }
      start = i;
    }
  }

  const grid = new Map();
  const gk = (i, j) => (i + 2000) * 4096 + (j + 2000);
  segs.forEach((s, n) => {
    const pad = s.half + s.walk + 8;
    const i0 = Math.floor((Math.min(s.a[0], s.b[0]) - pad) / cell), i1 = Math.floor((Math.max(s.a[0], s.b[0]) + pad) / cell);
    const j0 = Math.floor((Math.min(s.a[1], s.b[1]) - pad) / cell), j1 = Math.floor((Math.max(s.a[1], s.b[1]) + pad) / cell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const cx = (i + 0.5) * cell, cz = (j + 0.5) * cell;
        if (segDist(s, cx, cz) > pad + cell * 0.71) continue;
        const k = gk(i, j);
        let list = grid.get(k);
        if (!list) grid.set(k, (list = []));
        list.push(n);
      }
    }
  });

  /** Nearest carriageway edge: negative inside the road. */
  function query(x, z) {
    const list = grid.get(gk(Math.floor(x / cell), Math.floor(z / cell)));
    let d = Infinity, seg = null;
    if (list) {
      for (const n of list) {
        const s = segs[n];
        const e = segDist(s, x, z) - s.half;
        if (e < d) { d = e; seg = s; }
      }
    }
    return { d, seg };
  }
  const edgeDistance = (x, z) => query(x, z).d;
  /** Height of the walking surface above the terrain. */
  function lift(x, z) {
    const { d, seg } = query(x, z);
    return seg && seg.walk > 0 && d > 0 && d < seg.walk + 6 ? CURB_HEIGHT : 0;
  }

  return { roads: usable, segs, bridges, junctions: [...junctions.values()], grid, gk, cell, query, edgeDistance, lift };
}

export function segDist(s, x, z) {
  const px = x - s.a[0], pz = z - s.a[1];
  const t = Math.max(0, Math.min(s.len, px * s.ux + pz * s.uz));
  return Math.hypot(px - s.ux * t, pz - s.uz * t);
}

/** Records in the shape createCityLife expects. */
export function trafficRoads(network, bounds = { minX: -2400, maxX: 5600, minZ: -3400, maxZ: 2000 }) {
  const out = [];
  for (const r of network.roads) {
    if (r.bridge || r.cls === 'pedestrian' || r.cls === 'living_street') continue;
    const [x, z] = r.c[0];
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) continue;
    if (r.rank < 3 && r.cls !== 'link') continue;
    out.push({ highway: r.cls, oneway: r.oneway ? 'yes' : 'no', name: r.name, c: r.c, half: r.half, walk: r.walk, lanes: r.lanes, parking: r.parking, fast: !r.walk });
  }
  return out;
}
