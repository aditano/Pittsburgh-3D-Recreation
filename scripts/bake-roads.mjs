/**
 * Bake one road network for the whole scene from OpenStreetMap.
 *
 * The rendered streets and the traffic graph used to come from two different
 * extracts, and the rendered one had no motorway/ramp/bridge/tunnel tags. This
 * pulls every drivable way in frame with the tags the surface needs.
 *
 *   node scripts/bake-roads.mjs [--refresh]
 *
 * Output public/data/roads.json: { source, fetched, classes, roads: [[cls, lanes, flags, name, x0, z0, dx, dz, ...]] }
 * Coordinates are decimetres, delta coded. flags: 1 oneway, 2 oneway reversed, 4 bridge, 8 tunnel, 16 brick/sett.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { project, unproject, ROOT, SCENE } from './osm.mjs';

const CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'link', 'pedestrian'];
const [south, west] = unproject(SCENE.minX - 600, SCENE.maxZ - 800);
const [north, east] = unproject(SCENE.maxX - 900, SCENE.minZ - 500);
const cache = process.env.ROAD_CACHE || '/tmp/pgh-roads-raw.json';
const MIRRORS = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchTile(bbox) {
  const query = `[out:json][timeout:90];way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|pedestrian)(_link)?$"](${bbox});out tags geom;`;
  for (let attempt = 0; attempt < 16; attempt++) {
    const url = MIRRORS[attempt % MIRRORS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pittsburgh-3d-recreation/2.0' },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(100000),
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      if (json.remark || !json.elements?.length) throw new Error(json.remark || 'empty');
      return json.elements;
    } catch (e) {
      console.error(url, e.message);
      await sleep(4000);
    }
  }
  throw new Error(`no mirror answered for ${bbox}`);
}

let raw;
if (existsSync(cache) && !process.argv.includes('--refresh')) raw = JSON.parse(readFileSync(cache, 'utf8'));
else {
  const byId = new Map();
  const N = 3;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const la = (k) => (south + ((north - south) * k) / N).toFixed(5);
      const lo = (k) => (west + ((east - west) * k) / N).toFixed(5);
      for (const e of await fetchTile([la(i), lo(j), la(i + 1), lo(j + 1)].join(','))) byId.set(e.id, e);
      console.error(`tile ${i},${j}: ${byId.size}`);
    }
  }
  raw = { elements: [...byId.values()] };
  writeFileSync(cache, JSON.stringify(raw));
}
if (!raw) process.exit(1);

const names = [''];
const nameIdx = new Map([['', 0]]);
const roads = [];
for (const e of raw.elements) {
  const t = e.tags || {};
  if (!e.geometry || e.geometry.length < 2 || t.area === 'yes') continue;
  const cls = CLASSES.indexOf(t.highway.endsWith('_link') ? 'link' : t.highway);
  if (cls < 0) continue;
  let flags = 0;
  const oneway = t.oneway || (cls === 0 || cls === 8 || t.junction === 'roundabout' ? 'yes' : 'no');
  if (oneway === 'yes' || oneway === '1') flags |= 1;
  if (oneway === '-1') flags |= 2;
  if (t.bridge && t.bridge !== 'no') flags |= 4;
  if (t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage') flags |= 8;
  if (/sett|cobble|brick|paving_stones/.test(t.surface || '')) flags |= 16;
  const name = t.name || t.ref || '';
  if (!nameIdx.has(name)) {
    nameIdx.set(name, names.length);
    names.push(name);
  }
  const rec = [cls, parseInt(t.lanes, 10) || 0, flags, nameIdx.get(name)];
  let px = 0, pz = 0, n = 0;
  for (const g of e.geometry) {
    const [x, z] = project(g.lat, g.lon).map((v) => Math.round(v * 10));
    if (n && x === px && z === pz) continue;
    rec.push(x - px, z - pz);
    px = x; pz = z; n++;
  }
  if (n >= 2) roads.push(rec);
}
const out = { source: '© OpenStreetMap contributors, ODbL', fetched: new Date().toISOString().slice(0, 10), classes: CLASSES, names, roads };
writeFileSync(join(ROOT, 'public/data/roads.json'), JSON.stringify(out));
console.log(`${roads.length} roads`);
