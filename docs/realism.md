# Realism pass

How the city is drawn, and the references it was matched against.

## Systems

| Area | Module | Approach |
| --- | --- | --- |
| Roads and sidewalks | `road-network.js`, `ground.js` | One OSM network (9,320 ways) with lanes, one-way, bridge, tunnel and brick tags. The ground shader evaluates the union of all segments per pixel, so junctions, rounded kerbs, sidewalks, markings and crosswalks are continuous and lie exactly on the terrain. Carriageways narrow to fit between buildings. |
| Overpasses | `overpasses.js` | Elevated decks and piers for mapped bridges that are not landmark bridges. |
| Panning | `camera-controls.js` | Every pan gesture moves camera and target in the horizontal plane only. |
| Shared lighting | `world-shading.js`, `world-maps.js` | All materials share height haze, shadow cascades, baked sky visibility, street-light irradiance, wetness and snow cover. |
| Shadows | `sun-shadows.js` | Two cached cascades that move only in whole texels. |
| Facades | `facades.js`, `architecture.js` | Per-wall window bays, masonry, parallax interiors, and ground floors chosen from the street each wall faces. |
| Street furniture | `street-detail.js` | Kerbs, lamps, parked cars, awnings, hydrants, poles and shelters, streamed in 160 m tiles near the camera. |
| Trees | `trees.js` | Placed where the aerial photo shows canopy; leaf-card trees up close. |
| Weather | `weather.js`, `atmosphere.js` | World-space rain and snow, occluded by buildings and stopped by roofs, with splashes, wet reflective ground and accumulated snow. |
| Live conditions | `live-conditions.js`, `day-cycle.js` | Pittsburgh clock and solar position, with weather from Open-Meteo and the National Weather Service as fallback. Neither needs a key. |
| Performance | `building-lod.js`, `camera-controls.js` | Distance proxies for buildings, thinned distant houses and trees, terrain LOD, and dynamic resolution. |

## Lighting flashes

Several independent causes were removed:

- The shadow frustum followed the camera every frame without texel alignment.
- Reflections were throttled while the camera moved, so stale captures popped.
- Sub-pixel specular glints fed the bloom pass. They are now limited in the shader and filtered before bloom.
- The post-processing target had no antialiasing.
- Road, sidewalk and marking meshes overlapped and z-fought.
- `visualViewport` scroll events resized the canvas.

## Measuring

```sh
npm run build && npm run preview &
BENCH_GL=gpu BENCH_HEADED=1 node scripts/bench-city.mjs http://localhost:4173/ /tmp/bench --shots --fps --runs 5 --frames 300
```

`--flicker` reports frame-to-frame brightness change while the camera drifts.
`node scripts/check-controls.mjs http://localhost:4173/` exercises the controls in a browser.

Without `BENCH_GL=gpu` the script uses SwiftShader software rendering, which is only useful for comparing builds.

Rebuild baked data with `node scripts/bake-roads.mjs --refresh` and `python3 scripts/bake-imagery.py`.

## References

Used for study only. None are bundled.

### Video (City Channel Pittsburgh)

- [Driving in the Rain](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Driving_in_the_Rain)
- [Drone Shots](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Drone_Shots)
- [Finer Snow](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Finer_Snow)
- [more snow](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_more_snow)
- [Grant Street to Heinz Field](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Grant_Street_to_Heinz_Field)
- [Parkway Grant Street](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Parkway_Grant_Street)
- [Smithfield Street Bridge](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Smithfield_Street_Bridge)
- [Three Rivers](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Three_Rivers)
- [Night Skyline](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Night_Skyline)
- [Night Helicopter](https://archive.org/details/ccpghpa-City_Channel_Pittsburgh_Station_ID_-_Night_Helicopter)

### Photographs (Wikimedia Commons)

- <https://commons.wikimedia.org/wiki/File:BNY_Mellon_Center_Pittsburgh_2022.jpg>
- <https://commons.wikimedia.org/wiki/File:Downtown_Pittsburgh_Allegheny_River_dusk.jpg>
- <https://commons.wikimedia.org/wiki/File:Lawrenceville_-_Pittsburgh.jpg>
- <https://commons.wikimedia.org/wiki/File:Oakland_(Pittsburgh)_from_the_air.jpg>
- <https://commons.wikimedia.org/wiki/File:Pittsburgh_-_Acrisure_Stadium_and_Skyline_(53910936115).jpg>
- <https://commons.wikimedia.org/wiki/File:Pittsburgh_from_above.jpg>
- <https://commons.wikimedia.org/wiki/File:20120725_16_Wood_St._@_5th_Ave_(8641667798).jpg>
- <https://commons.wikimedia.org/wiki/File:Cast-iron_front,_Fifth_Avenue,_Pittsburgh,_2021-05-07.jpg>
- <https://commons.wikimedia.org/wiki/File:628_and_626_Smithfield_Street,_Pittsburgh,_2025-12-27.jpg>
- <https://commons.wikimedia.org/wiki/File:643_Smithfield_Street,_Pittsburgh,_2023-11-24.jpg>
- <https://commons.wikimedia.org/wiki/File:Allegheny_County_Courthouse_in_2016.jpg>
- <https://commons.wikimedia.org/wiki/File:BNY_Mellon_Center_(Pittsburgh)_as_seen_at_Fifth_at_Grant_in_2016.jpg>
- <https://commons.wikimedia.org/wiki/File:Montana_Apartments,_Garfield,_Pittsburgh,_2015-04-02,_02.jpg>
- <https://commons.wikimedia.org/wiki/File:Keech_Block,_Penn_Avenue,_2025-03-23.jpg>
- <https://commons.wikimedia.org/wiki/File:New_Buildings,_Penn_Avenue,_Garfield,_2015-03-29.jpg>
- <https://commons.wikimedia.org/wiki/File:20120725_07_Liberty_Ave._@_Smithfield_St_(8638362937).jpg>
- <https://commons.wikimedia.org/wiki/File:606_Liberty_Avenue,_Pittsburgh,_2019-10-10,_02.jpg>
- <https://commons.wikimedia.org/wiki/File:101_Wood_Street,_2025-05-24-1.jpg>
- <https://commons.wikimedia.org/wiki/File:2022-05-15_12_52_14_View_of_downtown_Pittsburgh,_Allegheny_County,_Pennsylvania_from_the_Interstate_579_Veterans_Memorial_Bridge_over_the_Allegheny_River.jpg>
- <https://commons.wikimedia.org/wiki/File:2022-05-15_12_57_10_View_north_along_Pennsylvania_State_Route_885_(Boulevard_of_the_Allies)_at_McDevitt_Place_in_Pittsburgh,_Allegheny_County,_Pennsylvania.jpg>
- <https://commons.wikimedia.org/wiki/File:Downtown_from_North_Shore,_2015-02-09,_01.jpg>
- <https://commons.wikimedia.org/wiki/File:Downtown_Pittsburgh_in_the_Rain_from_31st_Street_Bridge,_2015-09-13,_02.jpg>
- <https://commons.wikimedia.org/wiki/File:Pgh_2013-08-22_14.46.55_(11121834535).jpg>
- <https://commons.wikimedia.org/wiki/File:2016_August_City_Shoot_(166814703).jpeg>
- <https://commons.wikimedia.org/wiki/File:2016_August_City_Shoot_(166814725).jpeg>
