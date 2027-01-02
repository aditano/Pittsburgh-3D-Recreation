import * as THREE from 'three';
import { segDist } from './road-network.js';

const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`;

/**
 * Decks for every mapped road bridge that has no hand-built structure: valley
 * crossings, highway viaducts and ramps. Connected bridge ways share one
 * height profile, pinned to the ground only where the chain meets a road.
 */
export function buildOverpasses(network, majorBridges, yFn, waterIndex) {
  const major = majorBridges.map((b) => {
    const a = b.pts[0], e = b.pts[b.pts.length - 1];
    const len = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1;
    return { a, b: e, len, ux: (e[0] - a[0]) / len, uz: (e[1] - a[1]) / len };
  });
  const onMajor = (x, z) => major.some((s) => segDist(s, x, z) < 35);
  const ways = network.bridges.filter((b) => {
    if (b.length < 6 || b.cls === 'pedestrian') return false;
    let hit = 0;
    for (const p of b.c) if (onMajor(p[0], p[1])) hit++;
    return hit < b.c.length / 2;
  });

  // Graph of deck samples.
  const nodes = [], index = new Map(), chains = [];
  const node = (p) => {
    const k = key(p);
    if (index.has(k)) return index.get(k);
    const n = { x: p[0], z: p[1], g: Math.max(0, yFn(p[0], p[1])), adj: [], dist: Infinity, ends: 0 };
    index.set(k, n); nodes.push(n);
    return n;
  };
  for (const w of ways) {
    const ch = [node(w.c[0])];
    ch[0].ends++;
    for (let i = 1; i < w.c.length; i++) {
      const a = w.c[i - 1], b = w.c[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(len / 12));
      for (let s = 1; s <= steps; s++) {
        const n = s === steps ? node(b) : { x: a[0] + ((b[0] - a[0]) * s) / steps, z: a[1] + ((b[1] - a[1]) * s) / steps, adj: [], dist: Infinity, ends: 0 };
        if (n.g === undefined) { n.g = Math.max(0, yFn(n.x, n.z)); nodes.push(n); }
        const prev = ch[ch.length - 1], l = len / steps;
        prev.adj.push([n, l]); n.adj.push([prev, l]);
        ch.push(n);
      }
    }
    ch[ch.length - 1].ends++;
    chains.push({ w, ch });
  }
  const groundEnds = new Set();
  for (const s of network.segs) { groundEnds.add(key(s.a)); groundEnds.add(key(s.b)); }

  // Distance from the nearest ground connection, and the height carried from it.
  let queue = nodes.filter((n) => n.adj.length === 1 || groundEnds.has(key([n.x, n.z])));
  for (const n of queue) { n.dist = 0; n.anchor = onMajor(n.x, n.z) ? Math.max(n.g, 14) : n.g; n.src = n; }
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    for (const [m, l] of n.adj) if (n.dist + l < m.dist) { m.dist = n.dist + l; m.anchor = n.anchor; m.src = n.src; queue.push(m); }
  }
  // Blend anchors across each connected component.
  for (const n of nodes) {
    if (n.seen) continue;
    const comp = [n]; n.seen = true;
    for (let i = 0; i < comp.length; i++) for (const [m] of comp[i].adj) if (!m.seen) { m.seen = true; comp.push(m); }
    const anchors = comp.filter((m) => m.dist === 0);
    let span = 0;
    for (const m of comp) if (Number.isFinite(m.dist)) span = Math.max(span, m.dist);
    const crosses = comp.some((m) => m.dist > 8 && (waterIndex.inside(m.x, m.z) || network.edgeDistance(m.x, m.z) < 0));
    const lift = crosses ? Math.min(6.5, span * 0.12) : 0;
    for (const m of comp) {
      let sw = 0, sy = 0;
      for (const a of anchors) {
        const wgt = 1 / (Math.hypot(a.x - m.x, a.z - m.z) ** 2 + 1);
        sw += wgt; sy += wgt * a.anchor;
      }
      const base = sw ? sy / sw : m.g;
      const ramp = Number.isFinite(m.dist) ? Math.min(1, m.dist / Math.max(1, Math.min(span, 110))) : 1;
      m.y = Math.max(m.g, base + lift * ramp * ramp * (3 - 2 * ramp)) + 0.05;
    }
    for (let it = 0; it < 6; it++) for (const m of comp) {
      if (m.dist === 0 || !m.adj.length) continue;
      let s = 0; for (const [o] of m.adj) s += o.y;
      m.y = Math.max(m.g + 0.05, (m.y + s / m.adj.length) / 2);
    }
  }

  const pos = [], col = [];
  const quad = (a, b, c, d, k) => { pos.push(...a, ...b, ...c, ...a, ...c, ...d); for (let i = 0; i < 6; i++) col.push(...k); };
  const ASPH = [0.13, 0.126, 0.12], CONC = [0.2, 0.19, 0.17], UNDER = [0.1, 0.095, 0.09];
  for (const { w, ch } of chains) {
    const hw = w.half + (w.walk ? 1.2 : 0.4);
    const side = ch.map((n, i) => {
      const p = ch[Math.max(0, i - 1)], q = ch[Math.min(ch.length - 1, i + 1)];
      const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      return [-(q.z - p.z) / l, (q.x - p.x) / l];
    });
    const P = (i, o, dy) => [ch[i].x + side[i][0] * o, ch[i].y + dy, ch[i].z + side[i][1] * o];
    let run = 15;
    for (let i = 0; i < ch.length - 1; i++) {
      const j = i + 1;
      quad(P(i, -hw, 0), P(i, hw, 0), P(j, hw, 0), P(j, -hw, 0), ASPH);
      quad(P(i, hw, -1.3), P(i, -hw, -1.3), P(j, -hw, -1.3), P(j, hw, -1.3), UNDER);
      for (const s of [-1, 1]) {
        const o = s * hw, inn = s * (hw - 0.35);
        quad(P(i, o, -1.3), P(j, o, -1.3), P(j, o, 0.9), P(i, o, 0.9), CONC);
        quad(P(i, inn, 0), P(j, inn, 0), P(j, inn, 0.9), P(i, inn, 0.9), CONC);
        quad(P(i, inn, 0.9), P(j, inn, 0.9), P(j, o, 0.9), P(i, o, 0.9), CONC);
      }
      run += Math.hypot(ch[j].x - ch[i].x, ch[j].z - ch[i].z);
      if (run > 32 && ch[j].y - ch[j].g > 3 && (waterIndex.inside(ch[j].x, ch[j].z) || network.edgeDistance(ch[j].x, ch[j].z) > 1)) {
        run = 0;
        const n = ch[j], g = yFn(n.x, n.z) - 1, top = n.y - 1.2;
        for (const o of hw > 5 ? [-hw * 0.55, hw * 0.55] : [0]) {
          const cx = n.x + side[j][0] * o, cz = n.z + side[j][1] * o, r = 0.9;
          const c4 = [[-r, -r], [r, -r], [r, r], [-r, r]];
          for (let k = 0; k < 4; k++) {
            const A = c4[k], B = c4[(k + 1) % 4];
            quad([cx + A[0], g, cz + A[1]], [cx + B[0], g, cz + B[1]], [cx + B[0], top, cz + B[1]], [cx + A[0], top, cz + A[1]], CONC);
          }
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.name = 'overpasses';
  return mesh;
}
