/**
 * Device quality and drawing-buffer scale.
 *
 * Quality changes shadows, bloom and weather particle density. Resolution is a
 * separate multiplier on `devicePixelRatio` (capped at 2), so a phone can run
 * medium shadows at 50% resolution without also forcing the desktop path.
 */

export const QUALITY_ORDER = ['low', 'medium', 'high', 'ultra'];

export const QUALITY = {
  low: {
    shadows: false,
    shadowSize: 512,
    shadowSoft: false,
    bloom: false,
    particles: 0.28,
    reflection: false,
    reflectionScale: 0,
    reflectionHz: 0,
    reflectionSamples: 0,
    reflectionCap: 512,
  },
  medium: {
    shadows: true,
    shadowSize: 1024,
    shadowSoft: false,
    bloom: false,
    particles: 0.55,
    reflection: true,
    reflectionScale: 0.33,
    reflectionHz: 12,
    reflectionSamples: 0,
    reflectionCap: 768,
  },
  high: {
    shadows: true,
    shadowSize: 2048,
    shadowSoft: true,
    bloom: true,
    particles: 1,
    reflection: true,
    reflectionScale: 0.4,
    reflectionHz: 30,
    reflectionSamples: 2,
    reflectionCap: 1024,
  },
  ultra: {
    shadows: true,
    shadowSize: 2048,
    shadowSoft: true,
    bloom: true,
    particles: 1.35,
    // Drawing-buffer resolution, every frame. Samples apply only when the
    // reflection target is unsigned-byte; half-float uses a blur instead.
    reflection: true,
    reflectionScale: 1,
    reflectionHz: 0,
    reflectionSamples: 4,
    reflectionCap: 2560,
  },
};

export const RESOLUTION_PCTS = [50, 75, 100, 150, 200];

const QUALITY_KEY = 'pgh-quality';
const RESOLUTION_KEY = 'pgh-resolution';
const WEATHER_KEY = 'pgh-weather';

export function defaultQuality(constrained) {
  return constrained ? 'medium' : 'high';
}

export function defaultResolution(constrained) {
  return constrained ? 50 : 100;
}

function readSetting(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing and locked-down webviews reject storage. Settings still
    // apply for this visit; they just cannot be remembered.
  }
}

export function loadSettings(constrained) {
  const qualityRaw = (readSetting(QUALITY_KEY) || '').toLowerCase();
  const quality = QUALITY[qualityRaw] ? qualityRaw : defaultQuality(constrained);
  const resRaw = Number(readSetting(RESOLUTION_KEY));
  const resolution = RESOLUTION_PCTS.includes(resRaw) ? resRaw : defaultResolution(constrained);
  const weatherRaw = (readSetting(WEATHER_KEY) || '').toLowerCase();
  const weather = ['rain', 'snow', 'cloudy', 'fog'].includes(weatherRaw) ? weatherRaw : 'sunny';
  return { quality, resolution, weather };
}

export function saveSettings({ quality, resolution, weather }) {
  if (quality) writeSetting(QUALITY_KEY, quality);
  if (resolution) writeSetting(RESOLUTION_KEY, String(resolution));
  if (weather) writeSetting(WEATHER_KEY, weather);
}

export function pixelRatioFor(resolutionPct) {
  const cap = Math.min(window.devicePixelRatio || 1, 2);
  return Math.max(0.5, cap * (resolutionPct / 100));
}
