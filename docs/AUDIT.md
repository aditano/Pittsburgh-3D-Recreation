# Visual fidelity audit — Pittsburgh 3D Recreation

**Date:** 2026-12-02  
**Target:** https://aditano.github.io/Pittsburgh-3D-Recreation/  
**Method:** Playwright Chromium 1280×800, ANGLE/SwiftShader WebGL2, CDP `Page.captureScreenshot` (canvas `toDataURL` is blank with `preserveDrawingBuffer: false`).  
**Before shots:** [`docs/screenshots/before/`](screenshots/before/)

## Summary

The live build is already a capable procedural maquette: OSM footprints, landmark crowns (PPG spires, US Steel massing, Cathedral setbacks), gold Three Sisters / Fort Pitt forms, planar river reflections, ACES + sRGB, day cycle, instanced trees, and quality tiers that cap pixel ratio on constrained GPUs. The remaining gaps are mostly *readability and atmosphere* under late-afternoon lighting—hard shadow edges, weak distance haze, muted midday contrast, blocky canopy, and a half-float reflection probe that spams a WebGL warning—rather than a missing city.

## Capture notes

| Metric | Result |
| --- | --- |
| Cold load to loader hide | ~6.9–7.5 s (SwiftShader) |
| WebGL | WebGL 2.0 · ANGLE SwiftShader |
| Default quality / resolution | `high` / `100%` |
| Console errors | none |
| HTTP 404s / failed requests | none (11 successful requests) |
| Console warnings | `readPixels: type HALF_FLOAT but ArrayBufferView not Uint16Array` from the reflection capability probe; occasional SwiftShader “GPU stall due to ReadPixels” during that probe |

Viewpoints captured: Mount Washington, Downtown, The Point, Bridges, Oakland, Aerial, Cathedral, Stadiums, plus UI overview.

## Findings by category

### Lighting and shadows

- Late afternoon (~17:00 default) reads correctly in direction, but **shadow umbras are hard** with visible stair-stepping on ground planes (especially Downtown / Aerial). High quality already uses `PCFSoftShadowMap` at 2048²; the 3 km shadow frustum still under-samples soft penumbra.
- Shadow-side walls go quite dark; fill + hemisphere are intentionally low (to protect the river specular), so **street canyons lack contact shading** and some massing looks “pasted.”
- No cheap ambient occlusion; building bases and deck/ground junctions float slightly.

### Building materials and height variety

- Height variety and downtown silhouette are strong; PPG Place and US Steel read from Mount Washington and Downtown.
- Many mid-rises still read as **matte extruded boxes** at aerial ranges—window grids mip to grey, and daylight emissive is scaled to ~6% so interiors barely sparkle until night.
- Oakland / neighborhood stock is brick-heavy as intended, but roof and cornice contrast is soft under the current exposure.

### Window patterns

- Procedural facade atlases (brick / curtain / gothic) are present with emissive maps for night.
- At 17:00 the day-cycle still treats the scene as full day (`elevation ≈ 0.24`), so **window glow has not started**—dusk feels abrupt when it finally does.
- Glass families could use a bit more env response so PPG / curtain walls separate from masonry.

### Water shading and reflections

- Mount Washington / Bridges views show **planar skyline reflections** in the rivers; analytic Fresnel + flow noise exist in `water.js`.
- From higher cameras (Aerial, Downtown), water often reads as a **dark slate sheet**—reflections are low-contrast after tone mapping, and fine ripple bands drop out (by design) once under a few pixels.
- The half-float probe uses `Uint8Array` with `HalfFloatType`, which triggers the console `INVALID_OPERATION` and can force an 8-bit path even when half-float would work.

### Bridge detail

- Roberto Clemente / Andy Warhol / Rachel Carson read as **Aztec Gold** suspension forms with towers and cables (Bridges view sample RGB ~154,143,54).
- Fort Pitt / Fort Duquesne bowstring arches are present; from altitude the painted structure can collapse to a thin gold ribbon against deck asphalt.
- Cable members are thin → **alias heavily** against the sky/water; structural massing is good for a maquette, not an HAER survey.

### Terrain and hills

- Mount Washington bluff and North Side relief are visible; 10 m DEM resampling (per README) reads as soft hills rather than cliffs.
- Distant hills still look **smoothed / stepped** under fog; rock outcrops are not modeled (acceptable for maquette scope).

### Tree coverage

- Instanced broadleaf (icosahedron) + conifer (cone) with per-instance tint—good performance.
- At overlook and aerial ranges canopies read as **bright green beads**; missing trunks and soft silhouette variation make hillside forest look sparse even when density is high.

### Sky and fog

- Fullscreen sky triangle with zenith/horizon/sun glow; horizon lip matches fog colour (no hard seam).
- Exp2 fog density `0.00009` is **too light** for Allegheny valley haze—distant ridges stay sharper than the sky gradient suggests.
- Almost no cloud structure; sky reads as a clean gradient.

### Aliasing

- Bridge cables, deck edges, and distant tower silhouettes show jaggies at 1× DPR.
- MSAA is on for desktop (`antialias: !CONSTRAINED_GPU`); still insufficient for 1-pixel cables. Phones correctly disable MSAA.

### Tone mapping / colour

- `ACESFilmicToneMapping` + `SRGBColorSpace` are already set (README accurate).
- Day exposure `1.0` leaves the city slightly **muddy/grey** in SwiftShader captures; sun intensity is high but ambient contrast is low, so the grade feels flat rather than sunlit.

### Performance and load time

- ~7 s to interactive on SwiftShader is acceptable for this asset weight; production GPU should be faster.
- Quality settings (low→ultra), resolution %, bloom gated off phones, reflection Hz caps—solid Safari/mobile story.
- Reflection + bloom + ultra targets remain the cost cliffs; keep them quality-gated.

### Mobile Safari behavior (code review; not device-tested here)

- `isConstrainedGpu()` covers iOS / Android / coarse+small; defaults quality `medium`, resolution `50%`, texture atlases 512, no bloom, no MSAA, pixel ratio capped at 2×pct.
- Matches the README claim; no change that reintroduces heavy post on the constrained path should land.

### Console / network / README

- No 404s on the live Pages deploy; `base: './'` keeps relative asset URLs valid.
- README data licenses (OSM ODbL, USGS/Terrarium, PRT GTFS) match code comments; GTFS validity window June–October 2026 matches the UI note.
- README “Higher-detail core and lighting” section accurately describes planar reflections, day/night emission, and quality tiers.
- Minor: live title is “Pittsburgh · Living City”; README lead still says “dark architectural-maquette style” while the default path is a **day** cycle starting at 17:00—wording is slightly behind the product.

## Priority for fixes

1. Fix half-float reflection probe (`Uint16Array` / safer capability test) — silence warning, correct path.
2. Stronger valley fog/haze + slight day exposure lift — depth and punch.
3. Cheap facade contact AO + earlier dusk window emissive — massing and life at 17:00–19:00.
4. Soften shadow presentation (tighter useful frustum / soft map settings) without breaking water lighting order.
5. Richer instanced trees (trunk + fuller canopy) and slightly stronger glass/PPG env response.
6. Leave bridge topology alone unless cable thickness can rise a little without breaking the gold silhouette.

## Changes landed in this PR

- Fixed half-float reflection probe (`Uint16Array`) — console `INVALID_OPERATION` gone on after-capture.
- Stronger Exp2 valley fog, slightly higher day exposure, tighter shadow frustum.
- Facade contact AO via UV height; earlier dusk window/lamp emissive ramp.
- Fuller instanced trees (dual canopy + trunks); thicker suspension members; stronger PPG/glass env response; soft sky cloud sheets.
- After shots: [`docs/screenshots/after/`](screenshots/after/)

## Out of scope / remains after this pass

- Photogrammetry or copyrighted facade photos.
- Full SSAO/SSR stacks (too heavy for iPhone Safari).
- Per-bridge HAER-accurate member counts.
- Real-time PRT vehicle positions.
- Shadow penumbra is improved but still hard at aerial scales; true cascades would help further.
- Water at extreme altitude still reads dark; raising reflection contrast without washing dusk is unfinished.
- Cathedral / PPG crowns remain stylized maquette forms, not measured BIM.
