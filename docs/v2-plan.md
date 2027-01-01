# Pittsburgh 3D Recreation: v2 Roadmap

Goal: take this Three.js browser city from a procedural living maquette to a launch-demo grade experience, in the spirit of Playable Manhattan (data-dense buildings, signal traffic, rideable transit, permit scaffolding) and SF Racing (baked tiles, tight streamer budgets, vehicle physics, film grade).

Constraint for this plan: keep agent and compute usage lean. Prefer small, pass/fail stages over one giant swarm. Docs first; runtime and bake work lands only when a stage opens.

---

## 1. Current state (code audit)

Stack today: Vite app, Three.js `^0.170.0`, WebGLRenderer (not WebGPU), ACESFilmic tone mapping, optional UnrealBloom, quality tiers `low`/`medium`/`high`/`ultra`. Source of truth for the city is bundled JSON under `public/data/`, built offline by `scripts/`.

### What is procedural vs data-driven

| Layer | Source | Runtime treatment |
| --- | --- | --- |
| Core buildings (~7,488) | OSM footprints + height/levels tags in `pittsburgh.json` | Extruded / articulated in `architecture.js`; facade atlases procedural in `textures.js` |
| Fabric buildings (~77,621) | OSM Overpass via `scripts/build-fabric.mjs` → `fabric.json` | Same extrude path; chunk-merged 800 geoms per material |
| Streets / parks / water rings | OSM in `pittsburgh.json` | Road ribbons, park turf, river meshes |
| Terrain | AWS Terrarium z14 (USGS 3DEP) via `scripts/build-terrain.mjs` | 10 m Int16 grid (~1.55k × 1.18k), bilinear sample in `geo.js` |
| Land cover / woods | OSM → `landcover.json` | Vertex color / wooded raster into ground |
| Bridges (18 named) | OSM carriageways + hand form rules in `bridges.js` | Procedural steel/deck forms, merged |
| Landmarks / stadiums / Point / inclines | OSM + authored meshes (`landmarks.js`, `stadiums.js`, `point.js`) | Inclines are visual trestle + cars, not rideable |
| Traffic | OSM roads + 526 signal nodes (`street-detail.json`) | Instanced cars/peds; illustrative 2-phase signals (`signals.js`) |
| Transit | PRT GTFS snapshot → `transit.json` (98 routes, 2,148 stops) | Route explorer + illustrative vehicles; rail as surface overlay |
| Strip storefronts | OSM businesses → `strip-businesses.json` | Stylized signs/canopies |
| Sky / weather / day cycle | Procedural shaders | Fullscreen sky triangle, hemi+sun, rain/snow particles |
| Water shading | Procedural (`water.js`) + planar reflection (`reflections.js`) | Flow noise, Fresnel, pool-stage rivers (not bathymetry) |

No photogrammetry, no lidar meshes, no KTX2/Draco/Meshopt pipeline, no tile streamer, no WebGPU/TSL path.

### How data loads

Cold start fetches in parallel (`load-city-data.js`):

1. Required: `pittsburgh.json` (~6.5 MB)
2. Optional soft-fail: `landcover.json`, `fabric.json` (~8.9 MB), `transit.json` (~3.2 MB), `strip-businesses.json`, `street-detail.json`

All JSON is downloaded up front. There is no spatial paging. Coordinates are local meters (+X east, +Y up, +Z south), origin near downtown / the Point (`meta.origin` 40.441 N, 80.002 W).

Offline builders already live in `scripts/`: OSM Overpass cache, terrain bake, fabric, landcover, bridge/water/geography rebuilds, GTFS import (`import-transit.py`), street-detail import, and audit/verify harnesses. That is a solid seed for a v2 bake pipeline, but outputs are still monolithic JSON, not streamed tiles.

### Perf limits (as coded)

- **GPU path:** WebGL2 only. Constrained devices (iOS / Android / coarse+small) default to medium quality, 50% resolution, 512 atlases, no bloom, no MSAA.
- **Shadows:** Single directional map, up to 2048² PCF soft; ~2.4 km frustum that follows the camera. No cascades.
- **Buildings:** Merged static meshes per facade family in chunks of 800. Fabric + core can exceed ~85k footprints in memory after parse/extrude.
- **Traffic:** Cap 540 cars / 100 peds desktop, 160 / 35 constrained. Not microscopic or calibrated.
- **Reflections:** Planar probe with Hz/scale caps by quality; ultra is every-frame and expensive.
- **Post:** Bloom only (gated). No SSR, GTAO, FSR, motion blur, or film grain.
- **Load:** ~22 MB of JSON on the wire before decode; SwiftShader audit in `docs/AUDIT.md` saw ~7 s to interactive. No memory guard or mid-session refresh.
- **Known visual gaps** (from `docs/AUDIT.md`): hard shadow edges, weak AO, soft hills, bead-like trees, dark aerial water, no true landmark photogrammetry.

Bottom line: v1 is a capable one-shot city. v2 needs bake + stream + rideables + realism without blowing the cold-load and frame budgets.

---

## 2. Target architecture

Three pieces, kept separate so agents can own one without thrashing the others.

### A. Offline bake (`scripts/`)

Input: PASDA/WPRDC/PRT/OSM/USGS (and optional aerial).  
Output: versioned tile packages under something like `public/tiles/` or an external CDN, never giant single JSON for the full metro.

Proposed bake steps (pipeline sketch, not yet implemented):

1. **CRS / grid** - Project to a fixed local or UTM-like meter frame; cut **512 m** tiles (SF Racing pattern) with a 1-tile skirt for seams.
2. **Terrain** - 1 m class DEM where available (PASDA Allegheny lidar DEM / USGS 3DEP), else current 10 m grid resampled; write quantized heightmaps + normal maps.
3. **Ground layers** - Roads, sidewalks, land cover, parcels, tree points as separate layer blobs with priority tags.
4. **Buildings** - Footprints + heights; merge static geometry per material per tile; landmarks as named overrides.
5. **Transit / water / bridges** - Centerlines, stop points, incline alignments, bridge decks as tile-local or shared “linear” assets.
6. **Compress** - KTX2 textures, Draco or Meshopt meshes, Brotli (or equivalent) on tile manifests.

Bake must be reproducible from `scripts/` with a lockfile of source URLs and fetch dates.

### B. Runtime streamer (frame budget)

Replace monolithic `buildCity` with a camera-driven streamer:

| Budget | Target (from SF Racing lesson) |
| --- | --- |
| Attach / LOD / unload | ≤ ~1.5 ms / frame |
| Plan next loads | ≤ ~0.5 ms / frame |
| Lookahead | ~4 s along velocity |
| Hysteresis | ~12% to avoid thrash |
| Concurrent loads | ~8 |
| Layer priority | Terrain + roads first, then buildings, then props/vegetation, then detail |

Keep the existing quality tiers; add a **memory guard** that drops distant LODs and refreshes at natural breaks (route change, loader screen, camera preset jump).

### C. Asset format plan

| Asset | Format | Notes |
| --- | --- | --- |
| Tile manifest | compact JSON or binary header | bounds, layer offsets, LOD list, content hash |
| Terrain | quantized height + KTX2 normals/albedo | stream first |
| Static meshes | glTF with Meshopt or Draco | merged per material inside tile |
| Instancing | instance buffers (trees, lamps, cars) | chunked, not one city-wide mesh |
| Facades / aerial | KTX2 (basisu) | atlas or trim sheets; no raw PNG atlases at scale |
| Audio / UI overlays | existing HTML HUD | excluded from motion blur / grade where possible |

Renderer aspiration (not stage-0): Three.js WebGPU + TSL when the streamer is stable on WebGL, then port materials. Do not block rideables or bake on WebGPU.

---

## 3. Real Pittsburgh data sources (verified)

Each link was checked live for this doc. Licenses below are as stated on the source pages; always re-read terms before redistribution.

### Lidar and DEM

| Source | URL | Provides | License / terms |
| --- | --- | --- | --- |
| PASDA Allegheny County LiDAR 2017 (Terrain / DEM products) | https://www.pasda.psu.edu/uci/DataSummary.aspx?dataset=1711 | 6 ft DEM, breaklines, contours; REST/WMS | County “as is” use constraints; PASDA distribution liability. Confirm per-product notice before bake. |
| PASDA Allegheny County LiDAR 2017 (LAS) | https://www.pasda.psu.edu/uci/DataSummary.aspx?dataset=1714 | LAS point clouds | Same family of county/PASDA terms |
| PASDA Lidar Navigator (Allegheny 2017 tiles) | https://maps.psiee.psu.edu/LidarNavigator/index.htm | Tile index / downloads | Portal access |
| USGS 3DEP (already used via Terrarium) | AWS Terrarium / 3DEP | Bare-earth elevation | USGS public domain |

### Building footprints and heights

| Source | URL | Provides | License / terms |
| --- | --- | --- | --- |
| Allegheny County Building Footprint Locations (WPRDC) | https://data.wprdc.org/dataset/allegheny-county-building-footprint-locations | Photogrammetric roof outlines (GeoJSON, SHP, REST) | Resource pages often show “License not specified”; treat as county GIS data and keep attribution. Historical harvest note on dataset. |
| Allegheny County Property Assessments (WPRDC) | https://data.wprdc.org/dataset/property-assessments | Stories, year built, exterior, living area by parcel | Creative Commons CC0 (resource metadata) |
| OpenStreetMap buildings (current runtime) | https://www.openstreetmap.org/copyright | Footprints, some heights/levels | ODbL |

Height strategy: prefer county footprints for planimetry; join assessments / OSM tags / lidar DSM-DEM for height. Do not invent heights.

### WPRDC city life and construction

| Source | URL | Provides | License / terms |
| --- | --- | --- | --- |
| PLI Permits | https://data.wprdc.org/dataset/pli-permits | Building / BDA / demo / related permits with lat/lon, parcel, work type | Creative Commons Attribution |
| City of Pittsburgh Trees | https://data.wprdc.org/dataset/city-trees | Street/park tree inventory (stale since 2020) | Creative Commons Attribution |
| Allegheny County Parcel Boundaries | https://data.wprdc.org/dataset/allegheny-county-parcel-boundaries1 | Parcel polygons + PIN; PASDA canonical pointer | License often unspecified on resources; authoritative PASDA summary https://www.pasda.psu.edu/uci/DataSummary.aspx?dataset=1214 |

Scaffolding: there is no dedicated “scaffolding locations” feed. Derive construction props from active PLI building / BDA / demolition permits (and optional street-closure fields), then place procedural scaffolds on those parcels.

### Transit: T, busways, buses, inclines

| Source | URL | Provides | License / terms |
| --- | --- | --- | --- |
| PRT Web Developer Resources | https://www.rideprt.org/business-resources/web-developer-resources/ | Static GTFS, GTFS-RT bus/rail, GIS hub link | PRT Developer License Agreement (attribution required; nonexclusive, revocable) |
| PRT GTFS zip (direct) | https://www.rideprt.org/developerresources/GTFS.zip | Current static feed (buses, light rail, inclines in modern feeds) | Same developer license |
| PRT GTFS archive (WPRDC) | https://data.wprdc.org/dataset/gtfs-archive | Historical picks | See PRT tech doc / steward notes |
| PRT Open GIS (routes include MI / DQI inclines) | https://open-data-pgh-transit.hub.arcgis.com/datasets/prt-routes-current-full-system | Route geometries; incline shapes noted as manually added | Hub lists CC0 for that layer; still respect PRT developer terms for GTFS |
| Riding the Inclines (PRT) | https://www.rideprt.org/services/riding-the-inclines | Hours, fares, Monongahela ops | Informational |
| Duquesne Incline (operator site) | https://www.duquesneincline.org/ | Hours, history; nonprofit operator | Site copyright; use for research, not asset scraping |

Repo already imports GTFS via `scripts/import-transit.py`. Inclines appear as `route_type` 7 in the importer and as authored meshes in `landmarks.js`.

### Bridges

| Source | URL | Provides | License / terms |
| --- | --- | --- | --- |
| OpenStreetMap bridges (current) | OSM / Overpass | Carriageway geometry used by `rebuild-bridges.mjs` | ODbL |
| PennDOT Bridges (PASDA) | https://www.pasda.psu.edu/uci/DataSummary.aspx?dataset=35 | Statewide bridge inventory points / attributes | PennDOT / PASDA terms |
| PennDOT open data hub | https://gis-hub-pennshare.hub.arcgis.com/pages/open-data~ec980454d02f45fb91225489c7854b9d | State and local bridge layers | PennDOT open data terms |

Use PennDOT for inventory metadata (length, year, condition); keep OSM/authored meshes for visible structure until a measured bridge program exists.

### River bathymetry

| Source | URL | Provides | License / terms |
| --- | --- | --- | --- |
| USGS SIR 2013-5145 (Three Rivers, Allegheny County) | https://pubs.usgs.gov/sir/2013/5145/support/sir2013-5145.pdf | Documents 2006 bathymetric transects on Allegheny, Monongahela, Ohio near Pittsburgh | USGS publication (US gov work); supporting data availability needs a follow-up fetch |
| USGS DS 784 (Monongahela pools) | https://pubs.usgs.gov/ds/784/ | Bathymetric surveys for Grays Landing / Maxwell pools (upstream of city core) | USGS |
| USACE Pittsburgh District hydrographic program | https://geospatial-lrp.usace.army.mil/hydro.html | Navigation hydro surveys for district waterways | USACE distribution; not a bulk open dump on that page |
| USACE eHydro (national) | catalogued via USGS water tools / ArcGIS | Channel surveys where published | USACE |
| USGS upper Allegheny bathymetry (far upstream) | https://www.usgs.gov/data/bathymetric-data-selected-reaches-upper-allegheny-river-between-warren-and-west-hickory-pa | CC0 point bathymetry, not city reaches | CC0 1.0 |

Honest gap: **dense, open, city-core bathymetry for the Point confluence is not a single click-to-download product**. Plan water depth as: pool elevation + channel centerline deepening from published transect studies / USACE where licensable, else artistic depth with documented approximation.

### Useful related sources

- City of Pittsburgh GIS / open data portal (linked from README): aerial context, city layers.
- PRT GTFS-RT: live vehicles later (optional); not required for rideable demo paths.
- OSM traffic signals already power `street-detail.json` (526 nodes).

---

## 4. Feature targets

### Rideable T and inclines

- **T (Red / Blue / Silver):** rideable cars along GTFS shapes; underground sections need portals or interior proxy, not only surface overlay.
- **Busways / buses:** optional follow-on; same vehicle pathing stack.
- **Monongahela and Duquesne Inclines:** replace static cars with player/NPC cabins on the real alignments (`INCLINES` endpoints already close to station footprints); boarding at upper/lower stations; schedule cadence from PRT hours (~15 min) as ambience.

### Permit-driven scaffolding and construction

- Nightly or bake-time pull of PLI permits → cluster by parcel → spawn scaffolds, fencing, cranes for active building/BDA/demo work.
- Prefer parcel polygons for placement; fall back to permit lat/lon.
- Keep props procedural (no scraped site photos).

### Traffic and signals

- Keep OSM topology; improve signal timing as still illustrative unless a real timing feed appears.
- Bridge decks must participate in the graph (v1 avoids inventing bridge traffic without elevation).
- Car-following and reds stay; add rideable player vehicle only after streamer budgets exist.

### River water upgrade

- Fresnel + flow already exist; add depth-aware color, better reflections (SSR or improved planar), optional soft foam at banks.
- Bathymetry where data allows; otherwise documented channel profile.
- Keep “pool stage” honesty: not an ocean sim.

### Hills and terrain

- Promote PASDA / 3DEP into the bake at finer spacing near Mount Washington, North Side, Oakland.
- Layered noise micro-relief on top of DEM for dirt/rock break-up (see realism checklist).
- Cliff/bluff treatment for the Mount Washington face as a landmark mesh if DEM alone rounds it off.

### Landmark buildings

- Keep authored crowns (PPG, US Steel, Cathedral, stadiums).
- Add a short list of “hero” upgrades with measured massing (county footprint + height + optional facade trim), still procedural materials unless rights-cleared photos exist.
- No copyrighted facade packs by default.

### Loading screens with Pittsburgh history

- Route map + elevation profile for the next ride or camera path.
- Short local history cards (inclines, Three Rivers, steel, bridges) and control tips.
- Double as the memory-guard refresh boundary.

---

## 5. Realism pass checklist

Map the SF Racing / Manhattan look onto this codebase. Each item is a checkbox for a dedicated pass, not a vague vibe.

| Cue | v1 today | v2 target |
| --- | --- | --- |
| Layered noise terrain | Soft DEM mesh | DEM + multi-octave noise / break-up maps |
| Normal / roughness maps | Flat-ish materials, procedural facade atlas | Packed normal+roughness on ground, water, key facades |
| AO | Cheap UV height contact only | GTAO or bent-normal / screen AO at high/ultra |
| HDRI sky | Procedural sky triangle + tiny env map | Poly Haven (or similar CC) HDRI, rotated with time of day |
| Soft shadows | Single PCF map | Cascaded soft shadows; tighter near cascade for walking |
| Fresnel water | Yes, analytic | Keep; add depth tint + stronger env response |
| Backlit leaves | Bead icosahedra | Translucent leaf cards / better impostors, rim light |
| Dust | Weather rain/snow only | God-ray dust / valley haze particles at low density |
| Sun rays | Sunset color only | Optional volumetric shafts (quality-gated) |
| Motion blur, sharp UI | None | Edge-weighted blur; spare player vehicle + HTML HUD |
| Cool/warm grade + grain | ACES exposure only | Split-tone grade (cool shadows, warm highlights) + film grain |

Do not enable the full stack on mobile. Gate behind `high`/`ultra` and desktop.

---

## 6. Staged milestones

Lean usage: each stage is a **bounded agent set** (typically 1 lead + 0-2 specialists). Pass/fail is binary. Rough scope is work shape, not calendar time.

### Stage 0: Freeze the contract

- **Scope:** This roadmap; agree tile size (512 m), CRS, layer priority, budget numbers; inventory licenses into a short ATTRIBUTION draft.
- **Agents:** 1 docs/plan.
- **Pass:** `docs/v2-plan.md` merged; open questions listed below still open but owned.
- **Fail:** Scope creep into code or CI workflow edits.

### Stage 1: Tile bake MVP (terrain + roads)

- **Scope:** Extend `scripts/` to emit a small downtown tile set: DEM, road polylines/ribbons, manifest. No runtime streamer yet; a debug viewer or dump is enough.
- **Agents:** 1 bake pipeline, optional 1 data-fetch.
- **Pass:** ≥ N contiguous 512 m tiles rebuild cleanly from script; hashes stable; terrain+roads layers present.
- **Fail:** Still only monolithic JSON; unreproducible fetches.

### Stage 2: Runtime streamer skeleton

- **Scope:** Load/unload tile layers under the frame budget; keep v1 monolithic path behind a flag until parity.
- **Agents:** 1 runtime, 1 perf probe (Playwright or HUD timers).
- **Pass:** Attach/LOD/unload ≤ 1.5 ms and plan ≤ 0.5 ms on a reference desktop trace; 8 concurrent loads; hysteresis works; memory does not climb without bound on a long flythrough.
- **Fail:** Hitches > budget; leaks; mobile regression vs v1 medium.

### Stage 3: Buildings as streamed merged meshes

- **Scope:** County footprints + height join; per-tile merge-by-material; KTX2 facade upgrade for desktop.
- **Agents:** 1 bake, 1 runtime materials.
- **Pass:** Downtown + adjacent tiles show continuous fabric without loading full `fabric.json`; draw calls bounded; silhouette competitive with v1.
- **Fail:** Visual holes; RAM worse than v1; license attribution missing.

### Stage 4: Rideable inclines + T slice

- **Scope:** Player boarding for both inclines; one T trunk line rideable end-to-end inside the model; loading screen with map/elevation/history.
- **Agents:** 1 gameplay/transit, 1 UI.
- **Pass:** Board, ride, exit without clipping through terrain; schedule/path from GTFS/GIS; HUD stays readable.
- **Fail:** Surface-only fake ride; no underground policy; broken mobile UI.

### Stage 5: Permits, traffic hardening, bridge graph

- **Scope:** PLI → scaffolding props; traffic across bridges; signal UX polish; tree points from WPRDC where useful.
- **Agents:** 1 city-life, optional 1 data.
- **Pass:** Active permit sites visible; cars cross key bridges; no signal gridlock demo case from `test-city-life.mjs` regressions.
- **Fail:** Random scaffolds on wrong parcels; traffic deadlocks.

### Stage 6: Realism pass (desktop ultra)

- **Scope:** Checklist in §5 for desktop `high`/`ultra` only: HDRI, cascades or better soft shadows, AO, water depth/Fresnel boost, grade+grain, optional shafts/blur.
- **Agents:** 1 graphics, 1 capture/audit (update `docs/AUDIT.md` style shots).
- **Pass:** Side-by-side after shots beat v1 on Mount Washington / Point / Downtown; mobile path unchanged defaults.
- **Fail:** Mobile melted; checklist items mostly unchecked.

### Stage 7 (optional): WebGPU / TSL preview

- **Scope:** Feature-flag WebGPU renderer; port a subset of materials; FSR1-like upscale experiment only if budget demands.
- **Agents:** 1 renderer specialist.
- **Pass:** Flagged path runs the streamer on a clean desktop GPU without functional regressions.
- **Fail:** Blocks WebGL path; becomes a time sink before Stages 4-6 are green.

---

## 7. Risks and open questions

**Risks**

- **License mash-up:** OSM ODbL + PRT developer license + county “as is” + CC BY permits. Need a clear ATTRIBUTION and what derived tiles may be redistributed on GitHub Pages.
- **Monolithic → streamed rewrite:** Easy to break walk mode, reflections, and quality tiers. Keep a flag and parity tests.
- **Bathymetry gap:** City-core open bathymetry is thin; over-claiming river depth would be dishonest.
- **Hero building rights:** Photo-derived facades (Manhattan style) need rights; default stays procedural.
- **Perf cliff:** GTAO + SSR + cascades + bloom can erase the streamer win if ungated.
- **Agent sprawl:** Owner wants lean usage. Parallelize only across stage boundaries or clearly split bake vs runtime.
- **GTFS freshness:** Bundled feed expires; rideables must not pretend to be live arrivals unless GTFS-RT is explicitly added.
- **Incline ownership UX:** Duquesne is PRT-owned / nonprofit-operated; Mon is PRT-operated. Copy and scheduling should cite correctly.

**Open questions**

1. Host tiles on GitHub Pages, or external object storage / CDN?
2. Exact CRS: keep current local frame, or rebase bake to UTM 17N for PASDA joins?
3. Minimum hero landmark list for v2 (beyond PPG, US Steel, Cathedral, stadiums)?
4. Is player car / SF-Racing-like physics in scope, or only transit rideables?
5. Accept approximate channel depth until USACE data access is sorted?
6. WebGPU: preview in Stage 7, or hard requirement for “launch demo” branding?
7. How aggressive on live PLI updates vs bake-time snapshots?

---

## Appendix: v1 numbers snapshot

From the audited tree (rounded):

- Core buildings: 7,488  
- Fabric buildings: 77,621  
- Streets in city JSON: 6,852 (detail roads 3,804; signals 526)  
- Parks: 189; bridges: 18; landmarks: 27  
- Transit: 98 routes, 2,148 stops  
- Terrain: 10 m grid, 1549 × 1177, pool elev 216.5 m  
- Three.js: r170 WebGL; GPL-3.0-or-later code; third-party data keeps its own licenses  

Reference demos for aspiration only: Playable Manhattan (data density, scaffolding, WebGPU stack) and SF Racing (512 m tiles, streamer budgets, physics, film grade). Pittsburgh v2 should steal their **systems**, not their assets.
