import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const URL = process.env.AUDIT_URL || 'https://aditano.github.io/Pittsburgh-3D-Recreation/';
const OUT = process.env.AUDIT_OUT || '/agent/repos/Pittsburgh-3D-Recreation/docs/screenshots/before';
fs.mkdirSync(OUT, { recursive: true });

const viewNames = [
  'mountwashington',
  'downtown',
  'point',
  'bridges',
  'oakland',
  'aerial',
  'cathedral',
  'stadiums',
];

const consoleMsgs = [];
const failedRequests = [];
const allRequests = [];

// Prefer full Chrome over headless-shell for WebGL presentation
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader-webgl',
    '--enable-webgl',
    '--enable-webgl2',
    '--ignore-gpu-blocklist',
    '--disable-gpu-sandbox',
    '--in-process-gpu',
  ],
});

const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
page.setDefaultTimeout(120000);

page.on('console', (msg) => consoleMsgs.push({ type: msg.type(), text: msg.text() }));
page.on('pageerror', (err) => consoleMsgs.push({ type: 'pageerror', text: String(err) }));
page.on('requestfailed', (req) => failedRequests.push({ url: req.url(), error: req.failure()?.errorText || 'failed' }));
page.on('response', (res) => {
  allRequests.push({ url: res.url(), status: res.status() });
  if (res.status() >= 400) failedRequests.push({ url: res.url(), error: `HTTP ${res.status()}` });
});

const t0 = Date.now();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('hide'), { timeout: 180000 });
const loadMs = Date.now() - t0;
await page.waitForTimeout(5000);

const glInfo = await page.evaluate(() => {
  const canvas = document.getElementById('c');
  const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
  if (!gl) return { ok: false };
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  // Force a read of clear color via getParameter after a render tick
  return {
    ok: true,
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    version: gl.getParameter(gl.VERSION),
    drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    contextAttrs: gl.getContextAttributes(),
  };
});

const cdp = await context.newCDPSession(page);

async function hideChrome(hide) {
  await page.evaluate((h) => {
    for (const id of ['nav', 'layers', 'settings', 'settings-toggle', 'weather', 'loader', 'time-controls']) {
      const el = document.getElementById(id);
      if (el) el.style.visibility = h ? 'hidden' : '';
    }
    document.querySelectorAll('.label-layer, .mobile-sheet, #walk-toggle, #transit-panel').forEach((el) => {
      el.style.visibility = h ? 'hidden' : '';
    });
  }, hide);
}

async function capture(name) {
  await page.evaluate((n) => {
    document.querySelector(`button[data-view="${n}"]`)?.click();
  }, name);
  await page.waitForTimeout(3500);
  // Ensure a render happened and try to read pixels from the framebuffer after forcing preserve
  const pixelProbe = await page.evaluate(() => {
    const canvas = document.getElementById('c');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return null;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const buf = new Uint8Array(4);
    gl.readPixels(w >> 1, h >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const err = gl.getError();
    return { center: [...buf], err, w, h };
  });
  await hideChrome(true);
  await page.waitForTimeout(200);
  // CDP capture of the presented page (works even when canvas buffer was cleared)
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  const file = path.join(OUT, `before-${name}.png`);
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  await hideChrome(false);
  return { name, file, bytes: fs.statSync(file).size, pixelProbe };
}

const shots = [];
for (const name of viewNames) {
  console.error(`capturing ${name}...`);
  shots.push(await capture(name));
}

await page.evaluate(() => document.querySelector('button[data-view="mountwashington"]')?.click());
await page.waitForTimeout(3000);
const ui = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
fs.writeFileSync(path.join(OUT, 'before-ui-overview.png'), Buffer.from(ui.data, 'base64'));

const report = {
  url: URL,
  viewport: { width: 1280, height: 800 },
  loadMs,
  glInfo,
  shots,
  consoleErrors: consoleMsgs.filter((m) => m.type === 'error' || m.type === 'pageerror'),
  consoleWarnings: consoleMsgs.filter((m) => m.type === 'warning'),
  consoleAllCount: consoleMsgs.length,
  failedRequests,
  httpErrors: allRequests.filter((r) => r.status >= 400),
  requestCount: allRequests.length,
};
fs.writeFileSync(path.join(OUT, 'audit-raw.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
