import * as THREE from 'three';
import { extendMaterial } from './world-shading.js';
import { imagery, IMAGERY_GLSL } from './imagery.js';

/** Frontage codes shared with the facade shader. */
export const FRONT = { none: 0, shop: 1, lobby: 2, house: 3, works: 4, party: 6 };

const SIGN_WORDS = ['PIZZA', 'DELI', 'COFFEE', 'MARKET', 'BAKERY', 'TAVERN', 'PHARMACY', 'BOOKS', 'BARBER', 'GROCERY', 'CAFE', 'FLOWERS', 'DINER', 'SALON', 'BANK', 'HARDWARE',
  'NOODLES', 'JEWELERS', 'OPTICAL', 'SHOES', 'GRILL', 'LAUNDRY', 'RECORDS', 'CHEESE', 'PRODUCE', 'FISH CO', 'MEATS', 'TAILOR', 'GIFTS', 'PUB', 'BAGELS', 'STUDIO'];

let signTex = null;
/** 32 generic shop signs, white on black, in a 2 x 16 atlas. */
function signAtlas() {
  if (signTex) return signTex;
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 1024;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 1024);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const fonts = ['bold 46px Georgia', 'bold 44px "Arial Narrow", Arial', 'italic bold 46px Georgia', '600 40px "Trebuchet MS", sans-serif'];
  SIGN_WORDS.forEach((w, i) => {
    g.font = fonts[i % 4];
    g.fillText(w, (i % 2) * 512 + 256, Math.floor(i / 2) * 64 + 34, 440);
  });
  signTex = new THREE.CanvasTexture(c);
  signTex.flipY = false;
  signTex.anisotropy = 4;
  return signTex;
}

const PARS = /* glsl */ `
${IMAGERY_GLSL}
uniform sampler2D uSigns;
uniform vec4 uGrid;      // cols, rows, bay width m, floor height m
uniform vec4 uWin;       // window rect in cell: x0, y0, x1, y1 (y up)
uniform vec4 uStyle;     // masonry 0 none 1 brick 2 stone, glass reflectivity, keep roof, modern
uniform vec3 uWallCol;
uniform vec3 uTrimCol;
varying vec4 vFace;
varying vec3 vFaceN;
varying vec3 vTint;

float fBox(vec2 p, vec2 a, vec2 b, float e) {
  vec2 s = smoothstep(a - e, a + e, p) * (1.0 - smoothstep(b - e, b + e, p));
  return s.x * s.y;
}
vec3 fShopCol(float h) {
  int i = int(h * 8.0);
  if (i == 0) return vec3(0.03, 0.09, 0.05);
  if (i == 1) return vec3(0.20, 0.03, 0.025);
  if (i == 2) return vec3(0.025, 0.04, 0.10);
  if (i == 3) return vec3(0.03, 0.03, 0.032);
  if (i == 4) return vec3(0.32, 0.20, 0.05);
  if (i == 5) return vec3(0.42, 0.39, 0.33);
  if (i == 6) return vec3(0.04, 0.11, 0.13);
  return vec3(0.12, 0.06, 0.03);
}
/** Ray-cast a box room behind the glass. o in metres inside the room opening, d into the room (+z). */
vec3 fRoom(vec2 o, vec3 d, vec3 size, float seed, float shop) {
  d.z = max(d.z, 0.05);
  vec3 inv = 1.0 / (d + vec3(1e-4, 1e-4, 0.0));
  vec3 lim = vec3(d.x > 0.0 ? size.x : 0.0, d.y > 0.0 ? size.y : 0.0, size.z);
  vec3 t3 = (lim - vec3(o, 0.0)) * inv;
  float t = min(min(t3.x, t3.y), t3.z);
  vec3 h = vec3(o, 0.0) + d * t;
  vec3 wall = mix(vec3(0.50, 0.44, 0.36), vec3(0.36, 0.38, 0.40), fract(seed * 7.1)) * (0.75 + 0.25 * smoothstep(0.0, 0.08, fract(h.x / 1.5 + h.z / 1.5)));
  wall = mix(wall, fShopCol(fract(seed * 3.7)) * 1.6 + 0.12, shop * 0.5);
  vec3 c;
  if (t == t3.z) {
    c = wall;
    if (shop > 0.5) {
      vec2 q = vec2(h.x / 0.22, h.y / 0.4);
      float unit = floor(h.x / 1.6);
      float goods = step(0.5, h.y) * step(h.y, 2.2) * step(0.2, fract(q.y)) * step(0.12, fract(h.x / 1.6)) * step(0.25, wHash(vec2(unit, seed)));
      float gh = wHash(floor(q) + seed);
      vec3 gc = mix(vec3(0.25, 0.2, 0.16), fShopCol(gh) * 1.8 + 0.08, 0.6) * (0.5 + wHash(floor(q) + 9.0));
      c = mix(c, gc, goods * 0.8);
    } else {
      c *= mix(0.45, 1.0, step(0.9, h.y));
      c = mix(c, vec3(0.2, 0.17, 0.14), fBox(h.xy, vec2(size.x * 0.6, 0.0), vec2(size.x * 0.6 + 0.9, 2.1), 0.03) * 0.8);
    }
  } else if (t == t3.y) {
    if (d.y > 0.0) {
      vec2 q = fract(h.xz / vec2(1.8, 2.4));
      c = vec3(0.6) + vec3(2.2) * fBox(q, vec2(0.3, 0.35), vec2(0.7, 0.65), 0.04);
    } else c = mix(vec3(0.16, 0.12, 0.09), vec3(0.25, 0.24, 0.22), fract(seed * 5.3));
  } else {
    c = wall * 0.72;
    if (shop > 0.5) c *= 0.8 + 0.25 * step(0.3, fract(h.y / 0.5)) * step(h.y, 2.2);
  }
  // A mid-room layer of furniture or display stock.
  float tm = size.z * 0.4 * inv.z;
  if (tm < t) {
    vec2 m = o + d.xy * tm;
    float col = floor(m.x / 1.3);
    float top = 0.7 + 0.9 * wHash(vec2(col, seed * 91.0)) * (0.4 + shop);
    if (m.y < top && fract(m.x / 1.3) > 0.15) { c = mix(vec3(0.12, 0.1, 0.09), fShopCol(wHash(vec2(col, seed))) + 0.1, shop); t = tm; }
  }
  return c * mix(1.0, 0.4, clamp(t / (size.z * 1.2), 0.0, 1.0));
}
vec3 fMasonry(vec2 p, float px, vec3 base) {
  if (uStyle.x < 0.5) return base;
  vec2 size = uStyle.x < 1.5 ? vec2(0.215, 0.072) : vec2(1.1, 0.48);
  float fade = 1.0 - smoothstep(size.y * 0.12, size.y * 0.55, px);
  if (fade <= 0.0) return base;
  vec2 q = p / size;
  q.x += mod(floor(q.y), 2.0) * 0.5;
  vec2 f = fract(q);
  vec2 e = min(f, 1.0 - f) * size;
  float jw = uStyle.x < 1.5 ? 0.006 : 0.008;
  float joint = 1.0 - smoothstep(jw, jw + px + 0.002, min(e.x, e.y));
  float r = wHash(floor(q));
  vec3 c = uStyle.x < 1.5 ? base * (0.72 + 0.56 * r) * vec3(1.0, 0.94 + 0.1 * r, 0.95) : base * (0.93 + 0.14 * r);
  vec3 m = uStyle.x < 1.5 ? mix(base, vec3(0.30, 0.28, 0.25), 0.55) : base * 0.7;
  return mix(base, mix(c, m, joint), fade);
}
`;

const COLOR = /* glsl */ `
float fPacked = floor(vFace.w + 0.5);
float fSeed = floor(fPacked / 64.0) / 255.0;
float fRem = mod(fPacked, 64.0);
float fFront = floor(fRem / 8.0);
float fKind = mod(fRem, 8.0);
vec3 fN = normalize(vFaceN);
vec3 fToCam = cameraPosition - vWPos;
float fDist = length(fToCam);
vec3 fV = fToCam / fDist;
vec3 fT = normalize(vec3(fN.z, 0.0, -fN.x) + vec3(1e-5, 0.0, 0.0));
vec2 fP = vec2(vFace.x, vWPos.y);
float fLen = vFace.y;
float fH = vWPos.y - vFace.z;
float fPx = max(length(fwidth(fP)), 1e-4);
vec2 fCellUv = vMapUv * uGrid.xy;
vec2 fCell = floor(fCellUv), fIn = fract(fCellUv);
vec2 fCellD = fwidth(fCellUv);
vec3 fRay = vec3(-dot(fV, fT), -fV.y, dot(fV, fN));
float fGlass = texture2D(roughnessMap, vMapUv).r;
float fRough = -1.0;
vec3 fEmit = vec3(0.0);
float fRefl = uStyle.y;
vec3 fReflTint = vec3(1.0);
float fNearD = 1.0 - smoothstep(120.0, 260.0, fDist);
vec3 fWall = uWallCol * vTint;
vec4 fNz = texture2D(uNoise, vec2(fP.x + vWPos.x * 0.37, fP.y) * 0.05);
vec3 fWarm = mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.92, 1.0), step(0.7, fract(fSeed * 13.7)) * 0.8);

if (fKind > 2.5 && fKind < 3.5) {
  // Roofs: membrane, gravel and shingle, toned by the aerial photo.
  fGlass = 0.0;
  if (uStyle.z < 0.5) {
    float pitched = 1.0 - smoothstep(0.93, 0.985, fN.y);
    float r = fract(fSeed * 7.31);
    vec3 flatC = r < 0.3 ? vec3(0.36, 0.355, 0.345) : r < 0.62 ? vec3(0.25, 0.245, 0.235) : r < 0.9 ? vec3(0.12, 0.12, 0.12) : vec3(0.30, 0.26, 0.21);
    vec3 shingle = r < 0.45 ? vec3(0.085, 0.085, 0.09) : r < 0.75 ? vec3(0.14, 0.105, 0.085) : r < 0.9 ? vec3(0.17, 0.17, 0.17) : vec3(0.16, 0.07, 0.05);
    vec4 rn = texture2D(uNoise, vWPos.xz * 0.08);
    vec3 rc = mix(flatC, shingle, pitched) * (0.82 + 0.36 * rn.r);
    if (uImgOn > 0.5) {
      vec2 uvC = (vWPos.xz - uImgCoreRect.xy) * uImgCoreRect.zw;
      vec3 im = wRectMask(uvC, 0.01) > 0.5 ? textureLod(uImgCore, uvC, 1.5).rgb : textureLod(uImgWide, (vWPos.xz - uImgWideRect.xy) * uImgWideRect.zw, 1.0).rgb;
      float l = clamp(dot(wImgAlbedo(im), vec3(0.33)), 0.06, 0.5);
      rc = mix(rc, vec3(l) * vec3(1.02, 1.0, 0.97), 0.45 * (1.0 - pitched * 0.6));
    }
    float seam = (1.0 - smoothstep(0.0, 0.06, abs(fract(vWPos.x / 3.0) - 0.5))) * (1.0 - pitched) * fNearD;
    float course = (0.85 + 0.3 * step(0.5, fract(vWPos.y / 0.25))) ;
    rc *= (1.0 - seam * 0.2) * mix(1.0, course, pitched * (1.0 - smoothstep(30.0, 90.0, fDist)));
    diffuseColor.rgb = rc;
  }
  fRough = 0.9;
} else if (fKind < 0.5) {
  // ---- window wall
  vec3 tex = diffuseColor.rgb * 0.85;
  float r1 = wHash(fCell + fSeed * 97.0);
  float r2 = wHash(vec2(fCell.y, floor(fCell.x / 3.0)) + fSeed * 31.0);
  float resolved = 1.0 - smoothstep(0.5, 1.3, max(fCellD.x, fCellD.y));
  vec3 wallC = fMasonry(fP, fPx, tex) * (0.9 + 0.2 * fNz.r);
  // Soot streaks under sills.
  wallC *= 1.0 - 0.12 * smoothstep(0.55, 0.8, texture2D(uNoise, vec2((fP.x + vWPos.z) * 0.35, fP.y * 0.02)).g) * step(0.5, uStyle.x);
  float litFrac = 0.06 + 0.34 * pow(fract(fSeed * 5.17), 1.5);
  float lit = step(mix(r1, r2, 0.2 + uStyle.w * 0.6), litFrac + 0.04);
  float on = smoothstep(r1 * 0.8, r1 * 0.8 + 0.2, uNight.y * 1.1);
  vec3 room;
  if (fNearD > 0.0 && fGlass > 0.02) {
    vec2 span = uGrid.zw * vec2(uStyle.w > 0.5 ? 2.0 : 1.0, 1.0);
    vec2 o = vec2(fract(fCellUv.x / (uStyle.w > 0.5 ? 2.0 : 1.0)), fIn.y) * span;
    room = fRoom(o, fRay, vec3(span, 4.5), r2 + fSeed, 0.0);
    // Blinds drawn to different heights.
    float blind = step(uWin.w - (uWin.w - uWin.y) * fract(r1 * 7.0) * 0.85, fIn.y) * step(0.45, fract(r1 * 3.3));
    room = mix(room, vec3(0.75, 0.72, 0.66), blind);
    room = mix(vec3(0.45), room, fNearD);
  } else room = vec3(0.45);
  vec3 glassC = mix(min(tex, vec3(0.3)) * 0.5, min(tex, vec3(0.25)) * 0.2 + room * 0.05, fNearD * (1.0 - uStyle.w * 0.5));
  diffuseColor.rgb = mix(wallC, glassC, fGlass);
  float litAvg = mix(litFrac * uNight.y * 0.45, lit * on * (0.5 + 1.3 * fract(r2 * 17.0 + r1)), resolved);
  fEmit = fWarm * room * litAvg * fGlass * (uStyle.w > 0.5 ? 1.6 : 2.0) * step(0.001, uNight.y);
  fReflTint = uStyle.y > 0.3 ? mix(vec3(1.0), normalize(tex + 0.02) * 1.7, 0.5) : vec3(1.0);
  fRefl *= 0.8 + 0.4 * mix(0.5, r1, resolved);
} else {
  fGlass = 0.0;
  fRough = 0.85;
  if (fKind < 1.5) diffuseColor.rgb = fMasonry(fP, fPx * (uStyle.x < 1.5 ? 4.0 : 1.0), diffuseColor.rgb) * (0.92 + 0.16 * fNz.g);
  else if (fKind < 2.5) {
    if (uStyle.z < 0.5 && uStyle.w < 0.5) diffuseColor.rgb = mix(diffuseColor.rgb, fWall * 0.6, 0.6);
  } else diffuseColor.rgb = fMasonry(fP, fPx, fWall) * (0.86 + 0.28 * fNz.r);
}

// ---- ground storey, measured from the pavement in front of each wall
bool fIsBase = fKind > 3.5 && fKind < 4.5;
if ((fIsBase || fKind < 0.5) && fH > -50.0) {
  float top = fFront < 1.5 ? 4.3 : fFront < 2.5 ? 5.4 : fFront < 3.5 ? 3.0 : 4.6;
  if (fFront > 0.5 && (fH < top || fIsBase)) {
    float e = max(fPx, 0.004);
    vec3 c = diffuseColor.rgb;
    float g = 0.0;
    vec3 em = vec3(0.0);
    float refl = 0.08;
    vec2 q = vec2(fP.x, fH);
    if (fH > top) {
      // Mezzanine over the shopfront on tall bases.
      float nb = max(1.0, floor(fLen / 3.2));
      float bw = fLen / nb;
      vec2 w = vec2(mod(q.x, bw), fH - top);
      g = fBox(w, vec2(bw * 0.22, 0.9), vec2(bw * 0.78, 3.0), e);
      c = mix(fMasonry(fP, fPx, uStyle.w > 0.5 ? uTrimCol * vTint : fWall), vec3(0.03), g);
      em = fWarm * 0.5 * g * uNight.y * step(0.5, wHash(vec2(floor(q.x / bw), fSeed)));
    } else if (fFront < 2.5) {
      bool lobby = fFront > 1.5;
      float nb = max(1.0, floor((fLen - 0.6) / (lobby ? 6.0 : 5.5)));
      float bw = (fLen - 0.6) / nb;
      float bi = clamp(floor((q.x - 0.3) / bw), 0.0, nb - 1.0);
      vec2 w = vec2(q.x - 0.3 - bi * bw, fH);
      float hs = wHash(vec2(bi + floor(fLen), fSeed * 61.0));
      vec3 frame = lobby ? vec3(0.05, 0.05, 0.055) : fShopCol(hs);
      vec3 pier = lobby || uStyle.w > 0.5 ? vec3(0.20, 0.195, 0.19) * (0.8 + 0.5 * fract(fSeed * 3.0)) : fMasonry(fP, fPx, fWall);
      float x0 = lobby ? 0.45 : 0.35, x1 = bw - x0;
      float y0 = lobby ? 0.12 : 0.55, y1 = lobby ? 4.6 : 3.25;
      float opening = fBox(w, vec2(x0, 0.0), vec2(x1, y1 + 0.08), e);
      float doorX = hs < 0.5 ? x0 + 0.75 : x1 - 0.75;
      if (lobby) doorX = bw * 0.5;
      float dw = lobby ? 1.3 : 0.55;
      g = max(fBox(w, vec2(x0 + 0.07, y0), vec2(x1 - 0.07, y1), e), fBox(w, vec2(doorX - dw + 0.08, 0.15), vec2(doorX + dw - 0.08, 2.42), e));
      // Mullions and transom bar.
      float panes = max(1.0, floor((x1 - x0) / 1.6));
      float mx = (w.x - x0) / ((x1 - x0) / panes);
      float mull = 1.0 - smoothstep(0.03, 0.03 + e, abs(fract(mx + 0.5) - 0.5) * ((x1 - x0) / panes));
      mull = max(mull, 1.0 - smoothstep(0.04, 0.04 + e, abs(w.y - 2.55)));
      mull = max(mull, (1.0 - smoothstep(0.04, 0.04 + e, abs(abs(w.x - doorX) - dw))) * step(w.y, 2.55));
      g *= 1.0 - mull * (1.0 - smoothstep(0.1, 0.4, fPx));
      c = mix(pier, lobby ? frame : frame, opening);
      if (!lobby) {
        // Sign band.
        float band = fBox(w, vec2(x0 - 0.1, 3.4), vec2(x1 + 0.1, 4.15), e);
        vec3 bandC = fract(hs * 9.0) < 0.6 ? frame : vec3(0.04);
        float sw = min(x1 - x0, 5.2);
        vec2 su = vec2((w.x - (bw - sw) * 0.5) / sw, (w.y - 3.45) / 0.65);
        float si = floor(fract(hs * 17.3) * 32.0);
        vec2 cellS = vec2(mod(si, 2.0), floor(si / 2.0));
        vec2 auv = (cellS + vec2(clamp(su.x, 0.0, 1.0), 1.0 - clamp(su.y, 0.02, 0.98))) / vec2(2.0, 16.0);
        float txt = textureLod(uSigns, auv, max(0.0, log2(fPx * 100.0))).r * step(0.0, su.x) * step(su.x, 1.0) * step(0.0, su.y) * step(su.y, 1.0);
        vec3 ink = dot(bandC, vec3(0.33)) > 0.25 ? vec3(0.03) : vec3(0.85, 0.78, 0.6);
        c = mix(c, mix(bandC, ink, txt), band);
        em += ink * txt * band * uNight.y * 1.6;
        // Shadow under the cornice line.
        c *= 1.0 - 0.35 * smoothstep(4.1, 4.3, fH);
      }
      float open = lobby ? 1.0 : step(0.18, fract(hs * 5.1));
      vec3 room = fDist < 220.0 && g > 0.01 ? fRoom(vec2(w.x, w.y), fRay, vec3(bw, lobby ? 5.0 : 3.6, lobby ? 9.0 : 7.0), lobby ? fSeed : hs, lobby ? 0.0 : 1.0) : vec3(0.4);
      vec3 lightC = lobby ? vec3(1.0, 0.86, 0.66) : mix(vec3(1.0, 0.78, 0.52), vec3(0.9, 0.95, 1.0), step(0.6, fract(hs * 3.9)));
      em += room * lightC * g * mix(0.08, 1.0, open) * ((lobby ? 0.045 : 0.07) + (lobby ? 0.6 : 0.9) * uNight.y);
      c = mix(c, vec3(0.015), g);
      refl = 0.12;
    } else if (fFront < 3.5) {
      // House front: a door with a stoop line and flanking windows.
      float nb = max(1.0, floor(fLen / 3.0));
      float bw = fLen / nb;
      float bi = floor(q.x / bw);
      vec2 w = vec2(q.x - bi * bw - bw * 0.5, fH);
      bool isDoor = abs(bi - floor(fSeed * nb)) < 0.5;
      c = fMasonry(fP, fPx, fWall);
      c = mix(c, vec3(0.22, 0.21, 0.2), 1.0 - smoothstep(0.45, 0.45 + e, fH));
      if (isDoor) {
        float fr = fBox(w, vec2(-0.62, 0.3), vec2(0.62, 2.6), e);
        float dr = fBox(w, vec2(-0.48, 0.3), vec2(0.48, 2.45), e);
        c = mix(mix(c, vec3(0.6, 0.58, 0.54), fr), fShopCol(fract(fSeed * 11.0)), dr);
        g = fBox(w, vec2(-0.3, 1.6), vec2(0.3, 2.25), e);
      } else {
        float fr = fBox(w, vec2(-0.62, 1.0), vec2(0.62, 2.6), e);
        g = fBox(w, vec2(-0.52, 1.1), vec2(0.52, 2.5), e) * smoothstep(0.02, 0.02 + e, abs(w.y - 1.8));
        c = mix(c, vec3(0.6, 0.58, 0.54), fr);
      }
      c = mix(c, vec3(0.03), g);
      em = fWarm * g * uNight.y * step(0.5, wHash(vec2(bi, fSeed * 7.0))) * 0.9;
    } else {
      // Works front: roll-up doors and high windows.
      float nb = max(1.0, floor(fLen / 7.0));
      float bw = fLen / nb;
      float bi = floor(q.x / bw);
      vec2 w = vec2(q.x - bi * bw - bw * 0.5, fH);
      c = fMasonry(fP, fPx, fWall);
      if (wHash(vec2(bi, fSeed * 3.0)) < 0.45) {
        float dr = fBox(w, vec2(-1.7, 0.0), vec2(1.7, 3.6), e);
        c = mix(c, vec3(0.26, 0.27, 0.27) * (0.8 + 0.2 * step(0.5, fract(fH * 5.0))), dr);
      } else {
        g = fBox(w, vec2(-1.8, 1.3), vec2(1.8, 3.2), e) * smoothstep(0.03, 0.03 + e, abs(fract(w.x / 0.9) - 0.5) * 0.9);
        c = mix(c, vec3(0.03), g);
        em = fWarm * g * uNight.y * 0.5 * step(0.5, fSeed);
      }
    }
    diffuseColor.rgb = c;
    fGlass = g; fEmit = em; fRefl = refl; fReflTint = vec3(1.0); fRough = 0.8;
  } else if (fIsBase) {
    diffuseColor.rgb = fMasonry(fP, fPx, uStyle.w > 0.5 ? uTrimCol * vTint * 1.2 : fWall);
  }
  // Splash-back grime and contact occlusion at the foot of the wall.
  float foot = smoothstep(-0.2, 1.6, fH);
  diffuseColor.rgb *= mix(0.72, 1.0, foot);
  wAO = mix(0.6, 1.0, smoothstep(0.0, 5.0, fH));
}
`;

const SURFACE = /* glsl */ `
totalEmissiveRadiance = fEmit;
// Floodlit crowns on some towers after dark.
if (fKind > 0.5 && fKind < 1.5 && uNight.x > 0.01) {
  float crownH = vWPos.y - texture2D(uHeightMap, wUv(vWPos.xz)).r;
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.8, 0.55) * 0.5 * uNight.x * smoothstep(90.0, 150.0, crownH) * step(0.4, fract(fSeed * 3.3));
}
if (fRough >= 0.0) { roughnessFactor = fRough; metalnessFactor = 0.0; }
else { metalnessFactor *= 0.3; roughnessFactor = max(roughnessFactor, 0.5); }
roughnessFactor = mix(roughnessFactor, 0.35, fGlass * 0.7);
wWetKeep *= 1.0 - fGlass;
if (fGlass > 0.01) {
  // Slight per-pane tilt breaks reflections up the way real glazing does.
  vec2 tilt = (wHash2(fCell + fSeed * 13.0) - 0.5) * 0.035 * uStyle.w * (1.0 - smoothstep(0.2, 0.6, fCellD.x));
  vec3 n = normalize(fN + fT * tilt.x + vec3(0.0, tilt.y, 0.0));
  vec3 R = reflect(-fV, n);
  float fres = fRefl + (1.0 - fRefl) * pow(1.0 - max(dot(fV, n), 0.0), 5.0);
  vec4 around = texture2D(uWorldMap, wUv(vWPos.xz + fN.xz * 12.0));
  float above = vWPos.y - texture2D(uHeightMap, wUv(vWPos.xz)).r;
  // The skyline opposite: neighbouring blocks hide the low sky.
  float skyline = atan(R.x, R.z) * 6.0;
  float blocks = textureLod(uNoise, vec2(floor(skyline) * 0.137, 0.3), 0.0).r;
  float horizon = clamp((around.b * 255.0 * 1.3 - above) / 60.0, -0.1, 0.9) + (blocks - 0.5) * 0.35 + (1.0 - around.r) * 0.25;
  vec3 env = wSurround(vec3(R.x, R.y - horizon, R.z), 1.0);
  float sunSide = max(dot(normalize(vec3(-R.x, 0.3, -R.z)), uSunW), 0.0);
  // Reflected facades opposite: a loose grid of wall and window.
  vec3 hit = vWPos + R * (25.0 / max(dot(R, fN), 0.2));
  vec2 rq = vec2(dot(hit, fT) / 3.2, hit.y / 3.8);
  vec2 rf = abs(fract(rq) - 0.5);
  float rwin = (1.0 - smoothstep(0.1, 0.5, max(rf.x, rf.y))) * (1.0 - smoothstep(0.1, 0.4, fPx / 3.2));
  rwin = 0.25 * rwin + 0.75 * textureLod(uNoise, rq * vec2(0.03, 0.06), 1.0).g;
  float bld = 1.0 - smoothstep(horizon - 0.05, horizon + 0.1, R.y);
  env += uSunColor * (0.02 + 0.04 * blocks) * sunSide * bld * (1.0 - rwin * 0.6);
  env *= 1.0 - rwin * bld * 0.25;
  wExtraSpec = env * fReflTint * fres * fGlass;
    totalEmissiveRadiance *= 1.0 - fres * 0.6;
}
`;

const KEEP_ROOF = new Set(['copper', 'glasshouse', 'gothic', 'chapel', 'ppg']);

/** Replace each facade family's shading with the world-aware facade model. */
export function upgradeFacades(families) {
  for (const [name, fam] of Object.entries(families)) {
    const mat = fam.mat;
    const i = mat.userData.facade;
    if (!i) continue;
    delete mat.onBeforeCompile;
    delete mat.customProgramCacheKey;
    // The shader writes its own emission.
    mat.emissiveMap = null;
    const punched = i.era === 'punched' || i.era === 'panel';
    const win = punched
      ? [(1 - i.winW) / 2, 1 - i.headDrop - i.winH, (1 + i.winW) / 2, 1 - i.headDrop]
      : i.era === 'ribbon' ? [0, 1 - i.headDrop - i.bandH, 1, 1 - i.headDrop] : [0, i.spandrelH, 1, 1];
    const masonry = i.wall === 'brick' ? 1 : i.wall === 'stone' ? 2 : 0;
    const refl = { glass: 0.42, ppg: 0.55, steel: 0.25, steelTower: 0.12, convention: 0.3 }[name] ?? 0.1;
    const modern = i.era === 'curtain' || i.era === 'ribbon' ? 1 : 0;
    extendMaterial(mat, {
      key: 'facade',
      uniforms: {
        ...imagery,
        uSigns: { value: signAtlas() },
        uGrid: { value: new THREE.Vector4(i.cols, i.rows, fam.windowW, fam.floorH) },
        uWin: { value: new THREE.Vector4(...win) },
        uStyle: { value: new THREE.Vector4(masonry, refl, KEEP_ROOF.has(name) ? 1 : 0, modern) },
        uWallCol: { value: new THREE.Color(i.base) },
        uTrimCol: { value: new THREE.Color(i.trim) },
      },
      vertexPars: 'attribute vec4 aFace; varying vec4 vFace; varying vec3 vFaceN; varying vec3 vTint;',
      vertexMain: `vFace = aFace; vFaceN = normal;
        #ifdef USE_COLOR
        vTint = color.rgb;
        #else
        vTint = vec3(1.0);
        #endif`,
      pars: PARS,
      color: COLOR,
      surface: SURFACE,
      light: `#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
        radiance *= 1.0 - fGlass * 0.8;
        #endif`,
    });
  }
}
