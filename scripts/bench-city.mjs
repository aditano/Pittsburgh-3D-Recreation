/**
 * Fixed-camera captures and frame-rate measurement for the city.
 *
 *   node scripts/bench-city.mjs <url> <outDir> [--shots] [--fps] [--views a,b] [--runs 5] [--flicker]
 *   BENCH_GL=gpu BENCH_HEADED=1 uses the real GPU.
 *
 * Needs the `?bench` hook in src/main.js (window.__city). Frames are stepped
 * manually so every capture is taken after the same number of frames, and fps
 * is measured with the GPU drained (readPixels) at the end of each run.
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const VIEWS = {
  skyline: { pos: [-1010, 195, 560], target: [240, 60, -40] },
  downtown: { pos: [880, 430, 700], target: [180, 70, 40] },
  rooftop: { pos: [70, 115, -5], target: [270, 10, 97] },
  fifth: { pos: [153.3, 11.2, 45.6], target: [251, 15, 85.1] },
  strip: { pos: [1582.9, 11.8, -1184.8], target: [1536, 13.5, -1129.4] },
  rain: { pos: [153.3, 11.2, 45.6], target: [251, 15, 85.1], weather: 'rain' },
  snow: { pos: [70, 115, -5], target: [270, 10, 97], weather: 'snow' },
  snowstreet: { pos: [1582.9, 11.8, -1184.8], target: [1536, 13.5, -1129.4], weather: 'snow' },
  night: { pos: [-1010, 195, 560], target: [240, 60, -40], hour: 21.5 },
};

const args = process.argv.slice(2);
const flag = (n, d) => {
  const i = args.indexOf(`--${n}`);
  return i < 0 ? d : args[i + 1];
};
const url = args[0];
const out = args[1] || '/tmp/bench';
const doShots = args.includes('--shots');
const doFps = args.includes('--fps');
const doFlicker = args.includes('--flicker');
const runs = Number(flag('runs', 5));
const frames = Number(flag('frames', 6));
const [W, H] = flag('size', '1280x720').split('x').map(Number);
const names = flag('views', Object.keys(VIEWS).join(',')).split(',');
const prefix = flag('prefix', 'shot');
mkdirSync(out, { recursive: true });

const gl = process.env.BENCH_GL || 'swiftshader';
const browser = await chromium.launch({
  channel: 'chrome',
  headless: !process.env.BENCH_HEADED,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--ignore-gpu-blocklist',
    ...(gl === 'gpu' ? [] : ['--use-gl=angle', `--use-angle=${gl}`, '--enable-unsafe-swiftshader']),
  ],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.setDefaultTimeout(600000);
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text().slice(0, 3000));
});
page.on('pageerror', (e) => errors.push(String(e)));
await page.addInitScript((q) => {
  localStorage.setItem('pgh-quality', q);
  localStorage.setItem('pgh-resolution', '100');
  localStorage.setItem('pgh-weather', 'sunny');
  let queue = [];
  let now = 1000;
  window.requestAnimationFrame = (cb) => queue.push(cb);
  window.__step = (n = 1, dt = 1000 / 60) => {
    for (let i = 0; i < n; i++) {
      now += dt;
      const run = queue;
      queue = [];
      for (const cb of run) cb(now);
    }
  };
  window.__sync = () => {
    const g = window.__city.renderer.getContext();
    window.__city.renderer.setRenderTarget(null);
    g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, new Uint8Array(4));
  };
}, flag('quality', 'high'));

const t0 = Date.now();
await page.goto(url + (url.includes('?') ? '&' : '?') + 'bench=1', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => {
    const l = document.getElementById('loader');
    return l.classList.contains('hide') || !/Generating/.test(l.textContent);
  },
  null,
  { polling: 500 },
);
if (errors.length) console.error(errors.join('\n'));
const loadMs = Date.now() - t0;
console.error(`loaded in ${loadMs} ms`);

await page.evaluate(() => {
  document.getElementById('cycle-play').click();
  document.getElementById('weather-cycle').checked = false;
  const style = document.createElement('style');
  style.textContent = 'body > *:not(#app), .label-layer, .crosshair, #loader { display: none !important; }';
  document.head.append(style);
  const c = window.__city;
  c.controls.minDistance = 1;
  c.controls.maxPolarAngle = Math.PI;
  c.controls.enableDamping = false;
  window.__place = (v) => {
    c.stopAnim();
    c.controls.enabled = true;
    c.camera.position.set(...v.pos);
    c.controls.target.set(...v.target);
    c.camera.near = v.pos[1] - v.target[1] < 30 && v.pos[1] < 60 ? 0.3 : 2;
    c.camera.updateProjectionMatrix();
    const s = document.getElementById('time-slider');
    s.value = v.hour ?? 17;
    s.dispatchEvent(new Event('input'));
    c.setWeather(v.weather || 'sunny');
    c.settle?.();
  };
});

const rendererName = await page.evaluate(() => {
  const g = window.__city.renderer.getContext();
  const e = g.getExtension('WEBGL_debug_renderer_info');
  return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
});
const report = { url, size: [W, H], renderer: rendererName, loadMs, views: {} };

for (const name of names) {
  const v = VIEWS[name];
  await page.evaluate((v) => {
    window.__place(v);
    window.__step(2);
  }, v);
  const entry = (report.views[name] = {});
  if (doShots) {
    // Read back in the same task as the draw, before the buffer is cleared.
    const data = await page.evaluate(() => {
      window.__step(1);
      return window.__city.renderer.domElement.toDataURL('image/jpeg', 0.9);
    });
    writeFileSync(join(out, `${prefix}-${name}.jpg`), Buffer.from(data.split(',')[1], 'base64'));
  }
  if (doFps) {
    entry.fps = [];
    entry.cpuMs = [];
    for (let r = 0; r < runs; r++) {
      const m = await page.evaluate(
        ({ v, frames }) => {
          const c = window.__city;
          const info = c.renderer.info;
          window.__place(v);
          window.__step(1);
          window.__sync();
          info.autoReset = false;
          info.reset();
          let cpu = 0;
          const start = performance.now();
          for (let i = 0; i < frames; i++) {
            // Slow orbit-style drift so camera-dependent work is included.
            c.camera.position.x += 0.4;
            c.controls.target.x += 0.4;
            const a = performance.now();
            window.__step(1);
            cpu += performance.now() - a;
          }
          window.__sync();
          const ms = performance.now() - start;
          info.autoReset = true;
          return {
            fps: (frames * 1000) / ms,
            cpu: cpu / frames,
            calls: info.render.calls / frames,
            tris: info.render.triangles / frames,
          };
        },
        { v, frames },
      );
      entry.fps.push(+m.fps.toFixed(3));
      entry.cpuMs.push(+m.cpu.toFixed(2));
      entry.drawCalls = Math.round(m.calls);
      entry.triangles = Math.round(m.tris);
    }
  }
  if (doFlicker) {
    // Frame-to-frame change in brightness while the camera drifts. Smooth
    // motion gives small, even changes; flashes show up as spikes.
    entry.flicker = await page.evaluate(({ v, frames }) => {
      const c = window.__city, src = c.renderer.domElement;
      const cv = document.createElement('canvas'); cv.width = 160; cv.height = 90;
      const g = cv.getContext('2d', { willReadFrequently: true });
      window.__place(v); window.__step(3);
      let prev = null, prevMean = 0;
      const diffs = [], jumps = [];
      for (let i = 0; i < frames; i++) {
        c.camera.position.x += 1.5; c.controls.target.x += 1.5;
        window.__step(1);
        g.drawImage(src, 0, 0, 160, 90);
        const d = g.getImageData(0, 0, 160, 90).data, l = new Float32Array(160 * 90);
        let mean = 0, diff = 0;
        for (let k = 0; k < l.length; k++) {
          l[k] = 0.3 * d[k * 4] + 0.59 * d[k * 4 + 1] + 0.11 * d[k * 4 + 2];
          mean += l[k];
          if (prev) diff += Math.abs(l[k] - prev[k]);
        }
        mean /= l.length;
        if (prev) { diffs.push(diff / l.length); jumps.push(Math.abs(mean - prevMean)); }
        prev = l; prevMean = mean;
      }
      const med = [...diffs].sort((p, q) => p - q)[diffs.length >> 1];
      return { medianDiff: +med.toFixed(3), maxDiff: +Math.max(...diffs).toFixed(3), maxMeanJump: +Math.max(...jumps).toFixed(3) };
    }, { v, frames });
  }
  console.error(name, JSON.stringify(entry));
  writeFileSync(join(out, `${prefix}-report.json`), JSON.stringify({ ...report, errors }, null, 2));
}
if (errors.length) console.error(errors.slice(0, 5).join('\n'));
await browser.close();
