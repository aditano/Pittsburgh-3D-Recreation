/**
 * Browser check of the camera and interface controls.
 *
 *   node scripts/check-controls.mjs <url> [screenshotDir]
 *
 * Frames are stepped by hand and most skip drawing, so this also runs in
 * reasonable time on software rendering.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://localhost:4173/';
const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.BENCH_CHANNEL || 'chrome',
  args: ['--no-sandbox', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(300000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 500)); });
await page.addInitScript(() => {
  localStorage.setItem('pgh-quality', 'low');
  localStorage.setItem('pgh-resolution', '50');
  let queue = [], now = 1000;
  window.requestAnimationFrame = (cb) => queue.push(cb);
  window.__step = (n = 1, dt = 50, draw = false) => {
    const r = window.__city.renderer, render = r.render;
    if (!draw) r.render = () => {};
    for (let i = 0; i < n; i++) {
      now += dt;
      const run = queue; queue = [];
      for (const cb of run) cb(now);
    }
    r.render = render;
  };
});
const step = (n = 5, dt = 50) => page.evaluate(([n, dt]) => window.__step(n, dt), [n, dt]);
const cam = () => page.evaluate(() => {
  const { camera, controls } = window.__city;
  return { p: camera.position.toArray(), t: controls.target.toArray(), d: camera.position.distanceTo(controls.target) };
});
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const drag = async (button, dx, dy) => {
  await page.mouse.move(600, 400);
  await page.mouse.down({ button });
  await page.mouse.move(600 + dx, 400 + dy, { steps: 8 });
  await page.mouse.up({ button });
  await step(150);
};
const text = (sel) => page.locator(sel).textContent();
const ok = (m) => console.log('ok', m);
const shot = async (name) => {
  if (!shots) return;
  await page.evaluate(() => {
    window.__city.settle();
    window.__step(1, 50, true);
    // Keep the drawn frame on screen while the page is captured.
    const c = window.__city.renderer.domElement;
    c.style.background = `url(${c.toDataURL('image/jpeg', 0.85)}) 0 0 / 100% 100%`;
  });
  await page.screenshot({ path: `${shots}/${name}.png` });
};

await page.goto(`${url}?bench=1`);
await page.waitForFunction(() => window.__city, null, { polling: 500 });
await step(2);

let a = await cam();
await drag('right', 120, 100);
let b = await cam();
assert.ok(dist(a.p, b.p) > 20, 'right-drag pans');
assert.ok(Math.abs(a.p[1] - b.p[1]) < 1e-3 && Math.abs(a.t[1] - b.t[1]) < 1e-3, 'pan keeps height');
assert.ok(Math.abs(a.d - b.d) < 1e-3);
ok(`right-drag pan ${dist(a.p, b.p).toFixed(1)} m, height change ${(b.p[1] - a.p[1]).toFixed(6)} m`);

await page.mouse.wheel(0, -400);
await step(100);
a = await cam();
assert.ok(a.d < b.d - 10, 'wheel zooms in');
ok('wheel zoom');
await drag('left', 150, 0);
b = await cam();
assert.ok(dist(a.p, b.p) > 20 && dist(a.t, b.t) < 1, 'left-drag orbits');
ok('left-drag orbit');

for (const v of await page.locator('#nav [data-view]').evaluateAll((l) => l.map((e) => e.dataset.view))) {
  a = await cam();
  await page.click(`#nav [data-view="${v}"]`);
  await step(2, 4000); await step(5);
  b = await cam();
  assert.ok(b.p.every(Number.isFinite) && dist(a.p, b.p) > 5, `view ${v}`);
}
await page.click('#nav [data-view="downtown"]');
await step(2, 4000); await step(5);
ok('camera presets and rotate');

for (const w of ['cloudy', 'fog', 'rain', 'snow', 'sunny']) {
  await page.click(`[data-weather="${w}"]`);
  await page.evaluate(() => window.__city.settle());
  await step(2);
  assert.ok(await page.locator(`[data-weather="${w}"].active`).count());
  const wx = await page.evaluate(() => window.__city.world.uWx.value.toArray());
  if (w === 'rain') assert.ok(wx[0] > 0.9);
  if (w === 'snow') assert.ok(wx[1] > 0.9);
}
ok('weather presets');

const settled = () => page.waitForFunction(() => !/Checking/.test(document.getElementById('live-status').textContent), null, { polling: 300 });
await page.click('#live-now');
await settled(); await step(2);
const expected = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const mins = (s) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
const clock = await text('#city-clock');
assert.ok(Math.abs(mins(clock) - mins(expected)) <= 2 || Math.abs(mins(clock) - mins(expected)) > 1437, `${clock} vs ${expected}`);
ok(`live: ${clock} ${await text('#live-status')}`);
await shot('live_desktop');
await page.click('[data-weather="sunny"]');
assert.equal(await page.getAttribute('#live-now', 'aria-pressed'), 'false');

await page.route(/open-meteo|weather\.gov/, (r) => r.abort());
await page.click('#live-now');
await settled(); await step(2);
assert.match(await text('#live-status'), /unavailable/);
ok('live offline fallback');
await page.unroute(/open-meteo|weather\.gov/);

await page.locator('#time-slider').fill('12');
await page.locator('#time-slider').blur();
await step(2);
assert.equal(await page.getAttribute('#live-now', 'aria-pressed'), 'false');
assert.equal(await text('#city-clock'), '12:00');
await page.click('#cycle-play');
await step(40);
assert.notEqual(await text('#city-clock'), '12:00');
await page.click('#cycle-play');
ok('time slider and play');

await page.uncheck('#street-life');
assert.equal(await page.evaluate(() => window.__city.cityLife.root.visible), false);
await page.check('#street-life');
await page.selectOption('#transit-route', 'rail');
await step(3);
await page.selectOption('#transit-route', 'none');
ok('street life and transit');

await page.click('#walk-toggle');
await step(5);
assert.ok(await page.evaluate(() => window.__city.walker.active));
a = await cam();
await page.keyboard.down('KeyW'); await step(20); await page.keyboard.up('KeyW');
b = await cam();
assert.ok(dist(a.p, b.p) > 0.3, 'walking moves');
await page.keyboard.press('Escape'); await step(3);
assert.equal(await page.evaluate(() => window.__city.walker.active), false);
await page.locator('summary', { hasText: 'Strip District' }).click();
await page.locator('#business-list button').first().click();
await step(3);
assert.ok(await page.evaluate(() => window.__city.walker.active));
await page.keyboard.press('Escape'); await step(3);
ok('walking');

await page.click('#settings-toggle');
for (const q of ['medium', 'ultra', 'high', 'low']) {
  await page.click(`[data-quality="${q}"]`);
  await page.evaluate(() => window.__step(1, 50, true));
}
await page.click('[data-resolution="75"]');
await step(1);
ok('quality and resolution');

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForFunction(() => document.body.classList.contains('mobile-ui'), null, { polling: 200 });
await step(2);
await page.click('.mobile-dock [data-mobile-panel="world"]');
await page.click('#live-now');
await settled(); await step(2);
assert.equal(await page.getAttribute('#live-now', 'aria-pressed'), 'true');
await shot('live_mobile');
ok('mobile sheet');

assert.deepEqual(errors, []);
await browser.close();
console.log('All control checks passed.');
