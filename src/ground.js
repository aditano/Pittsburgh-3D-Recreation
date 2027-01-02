import * as THREE from 'three';
import { WORLD, extendMaterial } from './world-shading.js';
import { imagery, IMAGERY_GLSL } from './imagery.js';
import { segDist, isDowntown, isStrip } from './road-network.js';

const TEX_W = 2048;
const CELL = 16;
const MAX_PER_CELL = 24;
const FILLET = 3.0;

function floatTex(data, format, comps) {
  const rows = Math.max(1, Math.ceil(data.length / comps / TEX_W));
  const buf = new Float32Array(rows * TEX_W * comps);
  buf.set(data);
  const t = new THREE.DataTexture(buf, TEX_W, rows, format, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

/** Pack the road network into textures the ground shader can walk per pixel. */
export function packRoadTextures(network) {
  const { segs } = network;
  const seg = new Float32Array(Math.max(1, segs.length) * 16);
  const cols = Math.ceil(WORLD.w / CELL), rows = Math.ceil(WORLD.d / CELL);
  const cells = new Map();
  segs.forEach((s, i) => {
    const r = s.road;
    const mx = (s.a[0] + s.b[0]) / 2, mz = (s.a[1] + s.b[1]) / 2;
    const urban = isDowntown(mx, mz) || isStrip(mx, mz);
    let flags = 0;
    if (r.oneway) flags |= 1;
    if (s.cross0) flags |= 2;
    if (s.cross1) flags |= 4;
    if (r.brick) flags |= 8;
    if (!r.walk && r.cls !== 'pedestrian') flags |= 16;
    if (r.cls === 'pedestrian' || r.cls === 'living_street') flags |= 32;
    if (urban) flags |= 64;
    seg.set([s.a[0], s.a[1], s.b[0], s.b[1], s.half, s.walk, s.s, s.run, s.cut0, s.cut1, r.lanes, r.parking, s.id, flags, r.rank, (s.id * 0.618) % 1], i * 16);
    const pad = s.half + Math.max(s.walk, 1) + FILLET + 4;
    const i0 = Math.max(0, Math.floor((Math.min(s.a[0], s.b[0]) - pad - WORLD.minX) / CELL));
    const i1 = Math.min(cols - 1, Math.floor((Math.max(s.a[0], s.b[0]) + pad - WORLD.minX) / CELL));
    const j0 = Math.max(0, Math.floor((Math.min(s.a[1], s.b[1]) - pad - WORLD.minZ) / CELL));
    const j1 = Math.min(rows - 1, Math.floor((Math.max(s.a[1], s.b[1]) + pad - WORLD.minZ) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let k = i0; k <= i1; k++) {
        const d = segDist(s, WORLD.minX + (k + 0.5) * CELL, WORLD.minZ + (j + 0.5) * CELL) - pad;
        if (d > CELL * 0.71) continue;
        const key = j * cols + k;
        let l = cells.get(key);
        if (!l) cells.set(key, (l = []));
        l.push([d, i]);
      }
    }
  });
  const grid = new Float32Array(cols * rows * 2);
  const list = [];
  for (const [key, l] of cells) {
    // Group by road so the shader can union each road before blending roads.
    const keep = l.length > MAX_PER_CELL ? l.sort((p, q) => p[0] - q[0]).slice(0, MAX_PER_CELL) : l;
    keep.sort((p, q) => segs[p[1]].id - segs[q[1]].id || p[1] - q[1]);
    grid[key * 2] = list.length;
    grid[key * 2 + 1] = keep.length;
    for (const [, i] of keep) list.push(i);
  }
  const gridTex = new THREE.DataTexture(grid, cols, rows, THREE.RGFormat, THREE.FloatType);
  gridTex.minFilter = gridTex.magFilter = THREE.NearestFilter;
  gridTex.needsUpdate = true;
  return {
    uRoadGrid: { value: gridTex },
    uRoadList: { value: floatTex(Float32Array.from(list.length ? list : [0]), THREE.RedFormat, 1) },
    uRoadSeg: { value: floatTex(seg, THREE.RGBAFormat, 4) },
    uRoadRect: { value: new THREE.Vector4(WORLD.minX, WORLD.minZ, 1 / CELL, 0) },
    uRoadDim: { value: new THREE.Vector2(cols, rows) },
  };
}

const PARS = /* glsl */ `
${IMAGERY_GLSL}
uniform highp sampler2D uRoadGrid;
uniform highp sampler2D uRoadList;
uniform highp sampler2D uRoadSeg;
uniform vec4 uRoadRect;
uniform vec2 uRoadDim;
uniform sampler2D uCover;
uniform vec4 uCoverRect;
varying float vBank;

vec4 gSeg(int i, int k) { int t = i * 4 + k; return texelFetch(uRoadSeg, ivec2(t % ${TEX_W}, t / ${TEX_W}), 0); }
int gList(int t) { return int(texelFetch(uRoadList, ivec2(t % ${TEX_W}, t / ${TEX_W}), 0).r + 0.5); }
bool gFlag(float f, float bit) { return mod(floor(f / bit + 0.001), 2.0) > 0.5; }
float gSmin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
/** Coverage of a line of half width w at distance d, filtered over footprint px. */
float gLine(float d, float w, float px) {
  float e = max(px, 1e-3) * 0.75;
  float ww = max(w, e * 0.6);
  return (1.0 - smoothstep(ww - e, ww + e, abs(d))) * (w / ww);
}
float gBand(float x, float a, float b, float px) {
  float e = max(px, 1e-3) * 0.6;
  return smoothstep(a - e, a + e, x) * (1.0 - smoothstep(b - e, b + e, x));
}
/** Filtered periodic stripe: duty fraction of each period. */
float gStripe(float x, float period, float duty, float px) {
  float f = fract(x / period);
  float e = clamp(px / period, 0.002, 0.5);
  float v = smoothstep(0.0, e, f) * (1.0 - smoothstep(duty, duty + e, f));
  return mix(v, duty, smoothstep(0.25, 0.8, px / period));
}
vec3 gBricks(vec2 p, vec2 size, vec3 base, float px) {
  vec2 q = p / size;
  q.x += mod(floor(q.y), 2.0) * 0.5;
  vec2 id = floor(q), f = fract(q);
  vec2 edge = min(f, 1.0 - f) * size;
  float fade = 1.0 - smoothstep(size.y * 0.15, size.y * 0.6, px);
  float mortar = 1.0 - smoothstep(0.006, 0.012 + px, min(edge.x, edge.y));
  vec3 c = base * (0.78 + 0.44 * wHash(id));
  return mix(base, mix(c, base * 0.55, mortar), fade);
}
vec3 gImage(vec2 p, vec2 gx, vec2 gy) {
  vec2 uvW = (p - uImgWideRect.xy) * uImgWideRect.zw;
  vec2 uvC = (p - uImgCoreRect.xy) * uImgCoreRect.zw;
  float mc = wRectMask(uvC, 0.03);
  vec3 c = vec3(0.0);
  if (mc < 1.0) {
    c = textureGrad(uImgWide, uvW, gx * uImgWideRect.zw, gy * uImgWideRect.zw).rgb;
    float mw = wRectMask(uvW, 0.03);
    if (mw < 1.0) c = mix(textureGrad(uImgFar, (p - uImgFarRect.xy) * uImgFarRect.zw, gx * uImgFarRect.zw, gy * uImgFarRect.zw).rgb, c, mw);
  }
  if (mc > 0.0) c = mix(c, textureGrad(uImgCore, uvC, gx * uImgCoreRect.zw, gy * uImgCoreRect.zw).rgb, mc);
  return c;
}
`;

const COLOR = /* glsl */ `
vec2 gP = vWPos.xz;
vec2 gDx = dFdx(gP), gDy = dFdy(gP);
float gPx = max(length(gDx), length(gDy));
float gPxMin = max(min(length(gDx), length(gDy)), gPx * 0.15);
float gDist = length(vWPos - cameraPosition);
vec3 gNw = inverseTransformDirection(normalize(vNormal), viewMatrix);
vec4 gMap = texture2D(uWorldMap, wUv(gP));
vec4 gCover = texture2D(uCover, (gP - uCoverRect.xy) * uCoverRect.zw);
vec4 gN1 = textureGrad(uNoise, gP * 0.011, gDx * 0.011, gDy * 0.011);
vec4 gN2 = textureGrad(uNoise, gP * 0.093, gDx * 0.093, gDy * 0.093);
vec4 gN3 = textureGrad(uNoise, gP * 0.71, gDx * 0.71, gDy * 0.71);
float gNear = 1.0 - smoothstep(60.0, 420.0, gDist);
float gRough = 0.92;
float gPuddle = 0.0;
vec2 gBump = vec2(0.0);

// ---- natural and lot ground
vec3 gGrass = mix(vec3(0.060, 0.085, 0.026), vec3(0.105, 0.125, 0.040), gN1.r) * (0.8 + 0.4 * gN3.a);
vec3 gWood = mix(vec3(0.030, 0.045, 0.018), vec3(0.055, 0.070, 0.024), gN2.r);
vec3 gLot = vec3(0.150, 0.145, 0.138) * (0.85 + 0.3 * gN2.g);
vec3 gPave = vec3(0.24, 0.225, 0.205) * (0.88 + 0.24 * gN2.b);
float gGreen = 1.0 - gMap.a;
vec3 gCol;
if (uImgOn > 0.5) {
  vec3 raw = gImage(gP, gDx, gDy);
  vec3 img = wImgAlbedo(raw);
  float lum = dot(img, vec3(0.3, 0.6, 0.1));
  gGreen = smoothstep(0.004, 0.03, raw.g - max(raw.r, raw.b) * 0.97);
  gGreen = max(gGreen * (1.0 - gMap.a * 0.6), gCover.g * 0.8);
  gGreen *= 1.0 - gCover.r;
  // Up close the 2 m/px photo is too soft, so swap in real surface materials.
  vec3 hard = mix(gLot, gPave, smoothstep(0.12, 0.3, lum) * 0.8 + gMap.a * 0.2);
  hard = mix(hard, img * 1.1, 0.35);
  vec3 soft = mix(gGrass, gWood, gCover.b) ;
  soft = mix(soft, img, 0.4) * (0.85 + 0.3 * gN3.b);
  gCol = mix(img, mix(hard, soft, gGreen), gNear * 0.85);
  gCol *= 1.0 + (gN3.a - 0.5) * 0.35 * gNear;
} else {
  gGreen = clamp(max(gGreen, max(gCover.g, gCover.b)) - gCover.r, 0.0, 1.0);
  gCol = mix(mix(gLot, gPave, gMap.a), mix(gGrass, gWood, gCover.b), gGreen);
}
gCol = mix(gCol, vec3(0.36, 0.30, 0.21), gCover.a * 0.8);
// Parking bays on mapped lots.
if (gCover.r > 0.5 && gNear > 0.0) {
  vec2 q = mat2(0.92, 0.39, -0.39, 0.92) * gP;
  float row = mod(q.y, 17.0);
  float bay = gStripe(q.x, 2.7, 0.05, gPxMin) * step(row, 10.5);
  gCol = mix(gCol, gLot, gNear * 0.6);
  gCol = mix(gCol, vec3(0.55), bay * 0.7 * gNear);
}
gCol = mix(gCol, gPave * 1.1, smoothstep(0.45, 0.7, gMap.a) * (1.0 - gCover.g) * (1.0 - gCover.r) * gNear);
// River bank: riprap and mud.
gCol = mix(gCol, vec3(0.12, 0.105, 0.085) * (0.7 + 0.6 * gN3.b), smoothstep(0.35, 0.8, vBank));

// ---- road network, evaluated analytically
float gRoad = 1e3, gWalkD = 1e3, gOther = 1e3;
int gBest = -1;
float gBestD = 1e3;
vec2 gCell = floor((gP - uRoadRect.xy) * uRoadRect.z);
if (gCell.x >= 0.0 && gCell.y >= 0.0 && gCell.x < uRoadDim.x && gCell.y < uRoadDim.y && gPxMin < 8.0) {
  vec2 cellInfo = texelFetch(uRoadGrid, ivec2(gCell), 0).rg;
  int start = int(cellInfo.x + 0.5), count = int(cellInfo.y + 0.5);
  float curId = -1.0, curD = 1e3, curWalk = 1e3;
  float bestId = -1.0;
  float secondD = 1e3;
  for (int i = 0; i < ${MAX_PER_CELL}; i++) {
    if (i >= count) break;
    int si = gList(start + i);
    vec4 A = gSeg(si, 0), B = gSeg(si, 1);
    vec2 pa = gP - A.xy, ba = A.zw - A.xy;
    float t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);
    float d = length(pa - ba * t) - B.x;
    if (d > B.y + 7.0) continue;
    float id = gSeg(si, 3).x;
    if (id != curId) {
      if (curId >= 0.0) gRoad = gSmin(gRoad, curD, ${FILLET.toFixed(1)});
      curId = id; curD = 1e3;
    }
    curD = min(curD, d);
    if (B.y > 0.0) gWalkD = min(gWalkD, d - B.y);
    if (d < gBestD) {
      if (id != bestId) { secondD = gBestD; bestId = id; }
      gBestD = d; gBest = si;
    } else if (id != bestId) secondD = min(secondD, d);
  }
  if (curId >= 0.0) gRoad = gSmin(gRoad, curD, ${FILLET.toFixed(1)});
  gOther = secondD;
}

float gRoadM = 0.0, gWalkM = 0.0;
if (gBest >= 0) {
  vec4 A = gSeg(gBest, 0), B = gSeg(gBest, 1), C = gSeg(gBest, 2), D = gSeg(gBest, 3);
  vec2 ba = A.zw - A.xy;
  float len = length(ba);
  vec2 u = ba / len;
  vec2 pa = gP - A.xy;
  float along = B.z + dot(pa, u);
  float lat = dot(pa, vec2(-u.y, u.x));
  float halfW = B.x, run = B.w, lanes = max(C.z, 1.0), park = C.w, fl = D.y;
  bool oneway = gFlag(fl, 1.0), hwy = gFlag(fl, 16.0), ped = gFlag(fl, 32.0), urban = gFlag(fl, 64.0);
  // Footprint across and along the road, so thin lines stay crisp at grazing angles.
  vec2 nrm = vec2(-u.y, u.x);
  float pxL = max(abs(dot(gDx, nrm)) + abs(dot(gDy, nrm)), 0.002);
  float pxA = max(abs(dot(gDx, u)) + abs(dot(gDy, u)), 0.002);
  float aa = max(gPxMin, 0.01);
  gRoadM = 1.0 - smoothstep(-aa, aa, gRoad);
  gWalkM = 1.0 - smoothstep(-aa * 1.5, aa * 1.5, gWalkD);
  // In the core, paving runs from the kerb to the building line.
  gWalkM = max(gWalkM, smoothstep(0.45, 0.7, gMap.a) * (1.0 - gCover.g) * (1.0 - gCover.r) * step(0.1, B.y) * (1.0 - smoothstep(B.y + 2.0, B.y + 6.0, gBestD)));

  // Sidewalk: 1.5 m scored concrete flags with a granite kerb.
  vec2 wq = vec2(along, gBestD) / 1.52;
  vec2 wf = fract(wq);
  vec2 we = min(wf, 1.0 - wf) * 1.52;
  float joint = max(gLine(we.x, 0.008, pxA), gLine(we.y, 0.008, pxL));
  float slab = wHash(floor(wq) + D.x);
  vec3 walkC = vec3(0.30, 0.275, 0.235) * (0.9 + 0.14 * mix(slab, 0.5, smoothstep(0.3, 1.2, gPx)) + (gN2.r - 0.5) * 0.22);
  walkC *= 0.9 + 0.2 * gN3.a;
  walkC *= 1.0 - joint * 0.45;
  if (urban && D.w > 0.72) walkC = mix(walkC, gBricks(vec2(along, lat), vec2(0.22, 0.11), vec3(0.20, 0.095, 0.065), gPxMin), 0.85);
  float kerb = 1.0 - smoothstep(0.16 - aa, 0.16 + aa, gRoad);
  walkC = mix(walkC, vec3(0.40, 0.395, 0.38) * (0.85 + 0.3 * gN3.b), kerb * step(0.1, B.y));
  gCol = mix(gCol, walkC, gWalkM);
  // Gravel shoulder beside highways.
  if (hwy) gCol = mix(gCol, vec3(0.16, 0.14, 0.11) * (0.8 + 0.4 * gN3.a), (1.0 - smoothstep(0.5, 2.0, gRoad)) * 0.8);

  if (gRoadM > 0.0) {
    // Weathered asphalt: warm mid grey, as in street photos.
    float tone = 0.85 + 0.3 * D.w;
    vec3 asph = vec3(0.15, 0.142, 0.132) * tone * (0.82 + 0.36 * gN1.g) * (0.9 + 0.2 * gN2.b) * (0.82 + 0.36 * gN3.a);
    float drive = max(halfW - park, 1.5);
    float laneW = 2.0 * drive / lanes;
    float lx = (lat + drive) / laneW;
    float inLane = (fract(lx) - 0.5) * laneW;
    float onLanes = step(abs(lat), drive);
    float tq = (abs(inLane) - 0.85) / 0.35, oq = inLane / 0.4;
    float tracks = exp(-tq * tq) * onLanes;
    float oil = exp(-oq * oq) * onLanes;
    float detail = 1.0 - smoothstep(0.4, 2.0, gPxMin);
    asph *= 1.0 + (0.10 * tracks - 0.12 * oil * gN2.g) * detail;
    // Repair patches and tar seams.
    vec2 pq = vec2(along / 7.0, lat / 3.1);
    vec2 pid = floor(pq);
    float ph = wHash(pid + D.x * 3.1);
    vec2 pf = fract(pq);
    float patchM = step(0.86, ph) * gBand(pf.x, 0.1, 0.5 + ph * 0.4, pxA / 7.0) * gBand(pf.y, 0.15, 0.85, pxL / 3.1);
    asph *= 1.0 - 0.28 * patchM * detail;
    float crack = 1.0 - smoothstep(0.0, 0.012 + gPx * 0.02, abs(gN2.r - 0.5));
    asph *= 1.0 - crack * 0.2 * (1.0 - smoothstep(0.02, 0.08, gPxMin)) * smoothstep(0.62, 0.7, gN1.b);
    // Gutter grime.
    asph *= mix(0.72, 1.0, smoothstep(0.0, 0.7, -gRoad));
    if (gFlag(fl, 8.0)) asph = gBricks(vec2(lat, along), vec2(0.24, 0.13), vec3(0.17, 0.10, 0.075), gPxMin);
    if (ped) asph = gBricks(vec2(along, lat), vec2(0.6, 0.4), vec3(0.30, 0.27, 0.24), gPxMin);

    float d0 = along - C.x, d1 = (run - along) - C.y;
    bool c0 = gFlag(fl, 2.0), c1 = gFlag(fl, 4.0);
    float stop0 = c0 ? 4.6 : 0.5, stop1 = c1 ? 4.6 : 0.5;
    float open = gBand(along, C.x + stop0, run - C.y - stop1, pxA) * smoothstep(-0.5, 1.5, gOther);
    float white = 0.0, yellow = 0.0;
    if (!ped) {
      float dash = gStripe(along, 12.0, 0.27, pxA);
      if (!oneway && lanes >= 2.0 && D.z >= 3.0) {
        yellow = max(gLine(lat - 0.13, 0.055, pxL), gLine(lat + 0.13, 0.055, pxL));
      } else if (!oneway && D.z >= 2.5) yellow = gLine(lat, 0.06, pxL);
      float k = floor(lx + 0.5);
      if (k > 0.5 && k < lanes - 0.5 && (oneway || abs(k - lanes * 0.5) > 0.25) && D.z >= 2.0 && (D.z >= 3.0 || hwy)) {
        white = gLine((lx - k) * laneW, 0.06, pxL) * dash;
      }
      if (hwy) {
        white = max(white, gLine(lat - drive, 0.08, pxL));
        if (oneway) yellow = max(yellow, gLine(lat + drive, 0.08, pxL));
        else white = max(white, gLine(lat + drive, 0.08, pxL));
      } else if (park > 1.0 && D.z >= 4.0) {
        white = max(white, gLine(abs(lat) - drive, 0.05, pxL) * 0.8);
      }
      white *= open; yellow *= open;
      float edgeIn = gBand(lat, -halfW + 0.5, halfW - 0.5, pxL);
      for (int e = 0; e < 2; e++) {
        if (e == 0 ? !c0 : !c1) continue;
        float dd = e == 0 ? d0 : d1;
        float cw = gBand(dd, 0.3, 3.3, pxA) * edgeIn;
        if (urban) {
          asph = mix(asph, gBricks(vec2(lat, along), vec2(0.24, 0.12), vec3(0.21, 0.085, 0.06), gPxMin), cw);
          white = max(white, max(gLine(dd - 0.3, 0.12, pxA), gLine(dd - 3.3, 0.12, pxA)) * edgeIn);
        } else {
          white = max(white, cw * gStripe(lat, 1.2, 0.5, pxL));
        }
        // Stop bar across the approaching lanes (right-hand traffic).
        float approach = oneway ? (e == 1 ? 1.0 : 0.0) : (e == 1 ? step(0.2, lat) : step(lat, -0.2));
        white = max(white, gBand(dd, 4.0, 4.45, pxA) * edgeIn * approach);
      }
    }
    float wear = 0.65 + 0.35 * smoothstep(0.25, 0.6, gN3.r * 0.5 + gN2.a * 0.5);
    asph = mix(asph, vec3(0.62, 0.62, 0.60), white * wear);
    asph = mix(asph, vec3(0.62, 0.40, 0.06), yellow * wear);
    // Manhole covers.
    float mh = floor(along / 45.0);
    vec2 mc = vec2((mh + 0.3 + 0.4 * wHash(vec2(mh, D.x))) * 45.0, (wHash(vec2(D.x, mh)) - 0.5) * drive);
    float mr = length(vec2(along, lat) - mc);
    asph = mix(asph, vec3(0.07, 0.06, 0.055), (1.0 - smoothstep(0.33, 0.36 + aa, mr)) * detail * (ped ? 0.0 : 1.0));
    gCol = mix(gCol, asph, gRoadM);
    gRough = mix(gRough, 0.86, gRoadM);

    // Snow is ploughed off the lanes and banked at the kerb.
    float cleared = (1.0 - smoothstep(drive - 0.6, drive + 0.8, abs(lat) + (gN2.r - 0.5) * 1.2));
    cleared = max(cleared, 1.0 - smoothstep(0.0, 3.0, gOther));
    wSnowKeep = mix(1.0, mix(1.0, 0.30 + 0.12 * (1.0 - tracks) * gN2.b - 0.06 * tracks, cleared * (ped ? 0.5 : 1.0)), gRoadM);
    // Standing water collects in the gutter and in worn patches.
    float low = smoothstep(0.6, 0.72, gN2.g * 0.7 + gN1.a * 0.3 + (gN3.r - 0.5) * 0.12) * 0.7 + (1.0 - smoothstep(0.2, 1.0, -gRoad)) * smoothstep(0.4, 0.65, gN2.b) * 0.8;
    gPuddle = clamp(low, 0.0, 1.0) * gRoadM;
    gCol = mix(gCol, gCol * vec3(1.25, 1.2, 1.15), uWx.y * cleared * gRoadM * 0.6);
  }
  // Shovelled path down the middle of the sidewalk.
  float shov = gBand(gBestD, 0.6, max(B.y - 0.5, 1.6), 0.25 + gN3.r * 0.2);
  wSnowKeep = mix(wSnowKeep, 1.0 - shov * 0.62, gWalkM * (1.0 - gRoadM));
  gPuddle = max(gPuddle, smoothstep(0.66, 0.72, gN2.r) * gWalkM * 0.6);
  // Contact shade where the kerb meets the gutter.
  wAO = mix(1.0, 0.75, (1.0 - smoothstep(0.0, 0.35, abs(gRoad + 0.1))) * step(0.1, B.y) * detail_ao(gPxMin));
}
wWetKeep = mix(1.0, 0.5, gGreen * (1.0 - max(gRoadM, gWalkM)));
diffuseColor.rgb = gCol;
`;

const SURFACE = /* glsl */ `
roughnessFactor = gRough;
float gWet = uWx.x;
if (gWet > 0.001) {
  float hard = 1.0 - gGreen * (1.0 - max(gRoadM, gWalkM));
  float pud = gPuddle * gWet;
  diffuseColor.rgb *= mix(1.0, mix(0.55, 0.38, gRoadM), gWet * hard) * mix(1.0, 0.7, pud);
  roughnessFactor = mix(gRough, mix(0.42, 0.06, pud) + (gN3.a - 0.5) * 0.12, gWet * hard);
  wWetKeep = 0.0;
  vec3 V = normalize(cameraPosition - vWPos);
  vec2 rip = (gN3.rg - 0.5) * 0.08 * (1.0 - pud);
  if (uWx.z > 0.01 && gDist < 80.0) {
    for (int k = 0; k < 2; k++) {
      vec2 q = gP * (1.6 + float(k) * 0.9) + float(k) * 7.3;
      vec2 id = floor(q), f = fract(q) - 0.5;
      vec2 h = wHash2(id);
      float age = fract(uWx.w * 1.4 + h.x);
      vec2 o = f - (h - 0.5) * 0.4;
      float r = length(o);
      float ring = sin((r - age * 0.3) * 90.0) * exp(-abs(r - age * 0.3) * 40.0) * (1.0 - age);
      rip += o / max(r, 1e-3) * ring * 0.25 * uWx.z * (1.0 - smoothstep(20.0, 80.0, gDist));
    }
  }
  vec3 nW = normalize(vec3(rip.x, 1.0, rip.y));
  normal = normalize(mix(normal, (viewMatrix * vec4(nW, 0.0)).xyz, pud));
  vec3 R = reflect(-V, nW);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(V, nW), 0.0), 5.0);
  float gloss = gWet * hard * mix(0.4 + 0.3 * gN2.r, 0.9, pud) * mix(0.5, 1.0, gRoadM);
  // Street lights smear down wet asphalt.
  vec2 ahead = gP + normalize(R.xz + 1e-4) * 14.0;
  float streak = textureLod(uNoise, ahead * 0.045, 1.0).g * 0.6 + textureLod(uNoise, ahead * 0.13, 1.0).b * 0.4;
  vec3 lamps = vec3(1.0, 0.62, 0.30) * smoothstep(0.5, 0.75, streak) * (0.3 + gMap.g) * uNight.z * 0.6;
  // In a street canyon low reflections hit the buildings opposite.
  float canyon = clamp(gMap.b * 255.0 / 40.0, 0.0, 0.9);
  float side = textureLod(uNoise, vec2(atan(R.x, R.z) * 3.0, gP.y * 0.01), 1.0).r;
  vec3 refl = wSurround(vec3(R.x, R.y + 0.08 - canyon * (0.1 + 0.6 * side), R.z), 1.0);
  wExtraSpec = (refl + lamps) * fres * gloss;
}
`;

export function createGroundMaterial(network, cover) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0 });
  return extendMaterial(mat, {
    key: 'ground',
    uniforms: { ...imagery, ...packRoadTextures(network), uCover: { value: cover.tex }, uCoverRect: { value: cover.rect } },
    vertexPars: 'attribute float bank; varying float vBank;',
    vertexMain: 'vBank = bank;',
    pars: PARS + 'float detail_ao(float px) { return 1.0 - smoothstep(0.1, 0.6, px); }\n',
    color: COLOR,
    surface: SURFACE,
    // Wet ground carries its own reflection; the probe's would double it.
    light: `#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
      radiance *= 1.0 - 0.9 * gWet;
      #endif`,
  });
}

function finishNow(job) {
  let r = job.next();
  while (!r.done) r = job.next();
  return r.value;
}

// A generator, so chunks streamed in while flying never stall a frame.
function* terrainGeometry(heightFn, waterIndex, x0, z0, w, d, step) {
  const nx = Math.ceil(w / step), nz = Math.ceil(d / step);
  const sx = w / nx, sz = d / nz;
  const n = (nx + 1) * (nz + 1), rim = 2 * (nx + nz) + 4;
  const pos = new Float32Array((n + rim) * 3), nor = new Float32Array((n + rim) * 3), bank = new Float32Array(n + rim);
  const hs = new Float32Array((nx + 3) * (nz + 3));
  for (let j = -1; j <= nz + 1; j++) {
    for (let i = -1; i <= nx + 1; i++) hs[(j + 1) * (nx + 3) + i + 1] = heightFn(x0 + i * sx, z0 + j * sz);
    if (j % 8 === 0) yield;
  }
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const v = j * (nx + 1) + i, h = (j + 1) * (nx + 3) + i + 1;
      const x = x0 + i * sx, z = z0 + j * sz;
      pos[v * 3] = x; pos[v * 3 + 1] = hs[h]; pos[v * 3 + 2] = z;
      const gx = (hs[h - 1] - hs[h + 1]) / (2 * sx), gz = (hs[h - nx - 3] - hs[h + nx + 3]) / (2 * sz);
      const l = Math.hypot(gx, 1, gz);
      nor[v * 3] = gx / l; nor[v * 3 + 1] = 1 / l; nor[v * 3 + 2] = gz / l;
      bank[v] = waterIndex.inside(x, z) ? 1 : waterIndex.bankStrength(x, z);
    }
  }
  yield;
  const idx = new Uint32Array(nx * nz * 6 + rim * 12);
  let o = 0;
  const tri = (a, b, c) => { idx[o++] = a; idx[o++] = b; idx[o++] = c; };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, e = c + 1;
    tri(a, c, b); tri(b, c, e);
  }
  // Skirts hide cracks between chunks of different resolution.
  let next = n;
  const skirt = (count, at) => {
    let prev = -1, pv = -1;
    for (let k = 0; k <= count; k++) {
      const v = at(k), s = next++;
      pos.set([pos[v * 3], pos[v * 3 + 1] - 15, pos[v * 3 + 2]], s * 3);
      nor.set(nor.subarray(v * 3, v * 3 + 3), s * 3);
      bank[s] = bank[v];
      if (prev >= 0) { tri(prev, s, pv); tri(pv, s, v); tri(prev, pv, s); tri(pv, v, s); }
      prev = s; pv = v;
    }
  };
  skirt(nx, (i) => i); skirt(nx, (i) => nz * (nx + 1) + i);
  skirt(nz, (j) => j * (nx + 1)); skirt(nz, (j) => j * (nx + 1) + nx);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('bank', new THREE.BufferAttribute(bank, 1));
  g.setIndex(new THREE.BufferAttribute(idx.subarray(0, o), 1));
  g.computeBoundingSphere();
  return g;
}

/**
 * Terrain in frustum-culled chunks. Chunks near the camera use the full 10 m
 * grid, built on demand; the rest use a coarser one.
 */
export function createGround(heightFn, waterIndex, material, { constrained = false } = {}) {
  const group = new THREE.Group();
  group.name = 'ground';
  const CH = 2000, chunks = [];
  const addChunk = (x0, z0, w, d, step) => {
    const coarse = finishNow(terrainGeometry(heightFn, waterIndex, x0, z0, w, d, step * (constrained ? 1.6 : 1)));
    const m = new THREE.Mesh(coarse, material);
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    group.add(m);
    chunks.push({ m, coarse, fine: null, x0, z0, w, d, used: 0 });
  };
  for (let z0 = WORLD.minZ; z0 < WORLD.minZ + WORLD.d; z0 += CH) {
    for (let x0 = WORLD.minX; x0 < WORLD.minX + WORLD.w; x0 += CH) {
      const w = Math.min(CH, WORLD.minX + WORLD.w - x0), d = Math.min(CH, WORLD.minZ + WORLD.d - z0);
      if (x0 + w > -2400 && x0 < 5600 && z0 + d > -3000 && z0 < 2200) {
        for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) addChunk(x0 + (i * w) / 2, z0 + (j * d) / 2, w / 2, d / 2, 25);
      } else addChunk(x0, z0, w, d, 50);
    }
  }
  const last = new THREE.Vector3(1e9, 0, 0);
  let pending = false, clock = 0;
  group.userData.update = (cam, all = false) => {
    if (!pending && last.distanceToSquared(cam) < 1600) return;
    last.copy(cam);
    clock++;
    pending = false;
    const end = performance.now() + 2;
    for (const c of chunks) {
      const dx = Math.max(c.x0 - cam.x, 0, cam.x - c.x0 - c.w), dz = Math.max(c.z0 - cam.z, 0, cam.z - c.z0 - c.d);
      const dist = Math.hypot(dx, dz, Math.max(0, cam.y - 100));
      if (dist < (constrained ? 350 : 600)) {
        c.used = clock;
        if (!c.fine) {
          c.job ||= terrainGeometry(heightFn, waterIndex, c.x0, c.z0, c.w, c.d, (constrained ? 20 : 10) * (c.w > 1000 ? 2 : 1));
          if (all) c.fine = finishNow(c.job);
          else while (!c.fine && performance.now() < end) {
            const r = c.job.next();
            if (r.done) c.fine = r.value;
          }
          if (!c.fine) { pending = true; continue; }
          c.job = null;
        }
        c.m.geometry = c.fine;
      } else if (dist > (constrained ? 450 : 750)) {
        c.m.geometry = c.coarse;
        c.job = null;
        if (c.fine && clock - c.used > 20) { c.fine.dispose(); c.fine = null; }
      }
    }
  };
  return group;
}

/** Distant land out to the horizon, so the city never ends in a cut edge. */
export function createHorizon(heightFn) {
  const rings = [0, 400, 1200, 2500, 4500, 8000, 13000, 22000];
  const per = 160;
  const cx = WORLD.minX + WORLD.w / 2, cz = WORLD.minZ + WORLD.d / 2;
  const pos = [], idx = [];
  for (let r = 0; r < rings.length; r++) {
    for (let i = 0; i < per; i++) {
      const a = (i / per) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
      const t = Math.min((WORLD.w / 2) / Math.max(Math.abs(dx), 1e-6), (WORLD.d / 2) / Math.max(Math.abs(dz), 1e-6));
      const ex = cx + dx * t, ez = cz + dz * t;
      const edge = heightFn(ex, ez);
      const o = rings[r];
      const roll = 110 + 45 * Math.sin(a * 9 + o * 0.0007) + 25 * Math.sin(a * 23 - o * 0.001);
      const k = Math.min(1, o / 2500);
      pos.push(ex + dx * (o - (r ? 0 : 30)), (r ? edge + (roll - edge) * k : edge - 6), ez + dz * (o - (r ? 0 : 30)));
    }
  }
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < per; i++) {
    const a = r * per + i, b = r * per + ((i + 1) % per), c = a + per, d = b + per;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = extendMaterial(new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide }), {
    key: 'horizon',
    uniforms: { ...imagery },
    pars: IMAGERY_GLSL,
    color: `vec3 hc = vec3(0.07, 0.085, 0.05);
      if (uImgOn > 0.5) hc = wImgAlbedo(texture2D(uImgFar, (vWPos.xz - uImgFarRect.xy) * uImgFarRect.zw).rgb);
      diffuseColor.rgb = hc;`,
    surface: `totalEmissiveRadiance += vec3(1.0, 0.6, 0.3) * uNight.x * 0.05 * smoothstep(0.72, 0.85, texture2D(uNoise, vWPos.xz * 0.004).a) * smoothstep(0.08, 0.16, diffuseColor.g);`,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.name = 'horizon';
  return mesh;
}
