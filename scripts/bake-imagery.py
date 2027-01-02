#!/usr/bin/env python3
"""Bake public-domain USGS/USDA orthoimagery into the city's local frame.

Writes public/imagery/*.jpg plus manifest.json. Each image is axis-aligned in
local metres (+X east, +Z south, row 0 = north edge), so the runtime samples it
with a plain linear mapping. Needs Pillow. Run: python3 scripts/bake-imagery.py
"""
import io, json, math, os, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'imagery')
URL = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export'
LAT0, LON0 = 40.441, -80.002
MLAT = 111320.0
MLON = MLAT * math.cos(math.radians(LAT0))

# name: (minX, minZ, width m, depth m, px w, px h, jpeg quality)
LAYERS = {
    'wide': (-6300, -6000, 15000, 11200, 3072, 2304, 78),
    'core': (-2400, -2800, 8192, 5120, 4096, 2560, 78),
    'horizon': (-30000, -30000, 60000, 60000, 1536, 1536, 72),
}


def fetch(x0, z0, w, d, pw, ph):
    bbox = f'{LON0 + x0 / MLON},{LAT0 - (z0 + d) / MLAT},{LON0 + (x0 + w) / MLON},{LAT0 - z0 / MLAT}'
    # ArcGIS widens the extent unless pixels are square in degrees, so ask for
    # that aspect and resample to square metres afterwards.
    rh = round(pw * (d / MLAT) / (w / MLON))
    q = urllib.parse.urlencode(dict(bbox=bbox, bboxSR=4326, imageSR=4326, size=f'{pw},{rh}', format='jpg', f='image'))
    for i in range(6):
        try:
            req = urllib.request.Request(f'{URL}?{q}', headers={'User-Agent': 'pittsburgh-3d-recreation/2.0'})
            img = Image.open(io.BytesIO(urllib.request.urlopen(req, timeout=120).read())).convert('RGB')
            return img.resize((pw, ph), Image.LANCZOS)
        except Exception as e:
            print('retry', e, file=sys.stderr)
            time.sleep(3 * (i + 1))
    raise SystemExit('imagery fetch failed')


def main():
    os.makedirs(OUT, exist_ok=True)
    manifest = {'source': 'USDA/USGS The National Map: Orthoimagery (public domain)', 'url': URL,
                'fetched': time.strftime('%Y-%m-%d'), 'layers': {}}
    for name, (x0, z0, w, d, pw, ph, q) in LAYERS.items():
        img = Image.new('RGB', (pw, ph))
        step = 1024
        jobs = [(px, py, min(step, pw - px), min(step, ph - py)) for py in range(0, ph, step) for px in range(0, pw, step)]

        def job(j):
            px, py, tw, th = j
            return j, fetch(x0 + px * w / pw, z0 + py * d / ph, tw * w / pw, th * d / ph, tw, th)

        with ThreadPoolExecutor(4) as ex:
            for (px, py, _, _), tile in ex.map(job, jobs):
                img.paste(tile, (px, py))
        path = os.path.join(OUT, f'{name}.jpg')
        img.save(path, quality=q, optimize=True, progressive=True)
        manifest['layers'][name] = {'file': f'{name}.jpg', 'minX': x0, 'minZ': z0, 'w': w, 'd': d}
        print(name, os.path.getsize(path))
    with open(os.path.join(OUT, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, indent=1)


main()
