# Pittsburgh 3D Recreation

Procedural Three.js recreation of Pittsburgh as a living architectural maquette — extruded OSM building footprints, street network, three-rivers confluence, stylized bridges, and a continuous day/night lighting cycle (default late afternoon).

Inspired by [Daniel Farinax’s San Francisco Three.js city loop](https://x.com/daniel_farinax/status/2088353519225237799).

## Features

- **OSM-derived city**: building footprints, streets, and parks for the Pittsburgh core
- **Three Rivers**: Allegheny, Monongahela, and Ohio at the Point
- **Landmark labels**: U.S. Steel Tower, PPG Place, Cathedral of Learning, stadiums, and more
- **City of Bridges**: Roberto Clemente, Andy Warhol, Rachel Carson, Fort Pitt, and others
- **Terrain**: soft hills for Mount Washington / North Side / Oakland
- **Camera presets**: Aerial · Downtown · The Point · Bridges · Oakland · Rotate
- **Controls**: left-drag orbits, right-drag pans across the ground at a fixed height, scroll zooms
- **Pittsburgh now**: matches the current Pittsburgh time and weather

## Run locally

```bash
npm install
npm run dev
```

Open the URL Vite prints (default `http://localhost:5173`).

## Build

```bash
npm run build
npm run preview
```

## Data

City geometry lives in `public/data/pittsburgh.json` (generated from OpenStreetMap Overpass extract + hand-authored river/bridge/landmark overlays). Coordinates are local meters: **+X east, +Y up, +Z south**, origin near downtown / the Point.

## Living city

- **Transit explorer:** 98 PRT routes and their 2,149 in-frame stops, including Red,
  Blue and Silver T lines. Select a route to isolate it, show its stops, or fly
  to it. All in-frame GTFS shape variants are retained. Moving buses/trains are
  illustrative simulations, not live vehicle positions or arrival predictions.
  Rail geometry is a surface overlay, including underground sections. Service
  outside the model boundary is clipped, not replaced with straight shortcuts.
- **Time and weather:** a continuous 24-hour lighting cycle (12 real minutes),
  time scrubber, pause/resume, stars, sunset colors, illuminated facades and
  street lamps, headlights, and an optional 90-second sunny/rain/snow cycle.
  **Pittsburgh now** follows the real local clock and fetches current weather
  from Open-Meteo (National Weather Service as fallback) every ten minutes.
  Rain and snow fall in the world, wet the ground and settle on roofs.
- **Street life:** instanced cars travel connected OSM road segments with lane
  offsets, mapped one-way restrictions, car-following gaps and controlled
  intersections; pedestrians walk alongside roads. This remains an ambient
  simulation rather than a calibrated microscopic traffic model. Vehicles
  reverse only where a legal reverse segment exists, otherwise stop at dead ends. Bridge traffic is not
  synthesized across water where the road extract has no usable elevation.
- **Strip District:** nine OSM-located businesses, including Primanti Bros.,
  Penn Mac, Wholey's, Pamela's, DeLuca's, Stamoolis, Enrico Biscotti and
  Prestogeorge, with stylized signs, canopies and pavement furniture. These are
  interpretive facade treatments, not photographed replicas.
- **Third person:** choose **Walk the city**, or select a Strip business.
  WASD/arrows move, Shift runs, drag looks around, Escape exits. Touch controls
  appear on coarse-pointer devices. Terrain following, building/water collision
  and a shortened camera boom keep exploration grounded. Building interiors,
  bridge decks and underground stations are not walkable in this version.

### Data refresh and validation

The bundled transit snapshot comes from PRT's official GTFS download, feed
`Merged_Clever_2606_2`, valid June 28 through October 14, 2026. It is a static
snapshot; this application does not claim to show current service alerts.

```sh
curl -L https://www.rideprt.org/developerresources/GTFS.zip -o /tmp/GTFS.zip
python scripts/import-transit.py /tmp/GTFS.zip
npm test
npm run build
```

Sources: [PRT developer resources](https://www.rideprt.org/business-center/developer-resources/),
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
Each business record includes its original OSM feature URL. Existing USGS 3DEP
terrain and detailed building geometry remain the geographic foundation.


## Visual fidelity notes

See [`docs/realism.md`](docs/realism.md) for the current renderer and its photo and video references.
See [`docs/AUDIT.md`](docs/AUDIT.md) for a Playwright-based visual audit (1280×800,
SwiftShader) and before/after screenshots under `docs/screenshots/`. Facades,
water, bridges, trees and sky remain procedural; no copyrighted textures are
bundled. External data licenses are listed under [License](#license).

## Higher-detail core and lighting

- USGS-derived elevation is now resampled from the original Terrarium tiles at
  **10 m** spacing (previously 40 m), with **1,823,173 samples** and no data gaps.
  This improves use of the existing elevation source, not its underlying survey
  accuracy. Terrain near the camera uses 10 m spacing on desktop; distant ground
  and constrained devices use a lighter mesh.
- Desktop facade atlases are **1024 × 1024** (previously 512 × 512), with mipmaps
  and anisotropic filtering. Phones retain 512-pixel atlases. Roads, sidewalks and
  markings are drawn in the ground shader, and nearby detail adds curbs, shopfronts and street furniture.
  These treatments follow the mapped footprints and remain procedural.
- A shared planar reflection captures the actual skyline and bridges in the
  water. Ultra refreshes a full-resolution target every frame (multisampled
  when the color buffer is 8-bit, otherwise a 3×3 blur — half-float MSAA comes
  back black on ANGLE). High is 40% resolution and Medium about a third. Both
  refresh every frame while the camera moves and up to 10 Hz at rest, and Low plus phones keep the analytic sky reflection. Rain
  rings, fine wind ripples, Fresnel reflectance and sky colors respond to
  conditions. The rivers are pool-stage water, not ocean waves; this is visual
  simulation rather than a hydrological model.
- Windows light individually after dark. Street lamps,
  illuminated business signs and vehicle headlights respond to darkness.
  Two cached shadow cascades cover the near view and the wider city.
- **9,320 mapped OSM ways and 526 OSM signal nodes** underpin the road
  network. Nearby heads share a controller. Two opposing phases alternate
  green/yellow with all-red clearance; cars brake for red signals and queue
  behind leaders. Signal timings and lane assignments are illustrative, not
  Pittsburgh's actual traffic-engineering plans. Crosswalks and stop bars are
  procedurally placed at junctions.

Reference photograph used for skyline, river reflectance and urban-fabric
comparison: [Terminal 21 downtown Pittsburgh aerial](https://www.liveterminal21.com/).
The photograph is reference-only and is not redistributed in this repository.
Additional geographic context: [City of Pittsburgh GIS](https://www.pittsburghpa.gov/Business-Development/Geographic-Information-Systems-Mapping-Open-Data/Geographic-Information-System-GIS-Mapping)
and [Allegheny County building-footprint documentation](https://data.wprdc.org/dataset/allegheny-county-building-footprint-locations).
Existing OSM building footprints remain the model geometry. Public-domain
orthoimagery colours the ground and guides tree placement; it is not photogrammetry.

Refresh road metadata/signals with `node scripts/import-street-detail.mjs --refresh`.
Rebuild terrain from the cached elevation source with `node scripts/build-terrain.mjs`.

## License

Copyright 2026 Anthony DiTano.

Source code in this repository is licensed under the GNU General Public License, version 3 or any later version (`GPL-3.0-or-later`). The full text is in [LICENSE](LICENSE).

Third-party map data and models keep their own licenses. This GPL grant does not relicense them:

- OpenStreetMap extracts, and the city model derived from them (buildings, streets, parks, water, bridges, and related geometry), are © OpenStreetMap contributors and available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/).
- The elevation grid is resampled from AWS Terrain Tiles (Terrarium encoding of USGS 3DEP bare-earth elevation). USGS 3DEP data is United States government work in the public domain.
- Ground imagery is USDA/USGS orthoimagery from [The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map), in the public domain.
- Live weather is requested at runtime from [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) or the [National Weather Service](https://www.weather.gov/documentation/services-web-api).
- The bundled transit snapshot is Pittsburgh Regional Transit GTFS and remains under [PRT's terms](https://www.rideprt.org/business-center/developer-resources/).
