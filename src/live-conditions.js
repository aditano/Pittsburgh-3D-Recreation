// Live clock, sun position and weather for downtown Pittsburgh.
// World frame: +X east, +Y up, +Z south.

const LAT = 40.441;
const LON = -80.002;
const RAD = Math.PI / 180;
const HOUR_MS = 3600000;
const DAY_MS = 86400000;

const OPEN_METEO_URL =
  `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}` +
  '&current=temperature_2m,precipitation,snowfall,weather_code,cloud_cover,' +
  'wind_speed_10m,wind_direction_10m,visibility&timezone=GMT&timeformat=unixtime';
const NWS_STATIONS = ['KAGC', 'KPIT'];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ---------------------------------------------------------------- clock

const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

function localParts(date) {
  const ms = new Date(date).getTime();
  if (!Number.isFinite(ms)) throw new RangeError('Invalid date');
  const p = {};
  for (const { type, value } of clockFormat.formatToParts(ms)) p[type] = Number(value);
  const h = p.hour % 24;
  const dayMs = Date.UTC(p.year, p.month - 1, p.day);
  const wallMs = dayMs + ((h * 60 + p.minute) * 60 + p.second) * 1000;
  const offset = Math.round((wallMs - Math.floor(ms / 1000) * 1000) / 60000) / 60;
  return { ms, year: p.year, dayMs, h, m: p.minute, s: p.second, offset };
}

/** Current wall-clock time in Pittsburgh. */
export function pittsburghClock(date = new Date()) {
  const { year, dayMs, h, m, s, offset } = localParts(date);
  return {
    hour: h + m / 60 + s / 3600,
    dayOfYear: Math.round((dayMs - Date.UTC(year, 0, 1)) / DAY_MS) + 1,
    utcOffsetHours: offset,
    label: `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`,
  };
}

// ---------------------------------------------------------------- sun

// Solar declination (radians) and equation of time (minutes), after the
// NOAA solar calculator (Meeus).
function solarTerms(ms) {
  const t = (ms / DAY_MS + 2440587.5 - 2451545) / 36525;
  const l0 = (((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360) + 360) % 360;
  const m = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD;
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c =
    Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m) * 0.000289;
  const omega = (125.04 - 1934.136 * t) * RAD;
  const lambda = (l0 + c - 0.00569 - 0.00478 * Math.sin(omega)) * RAD;
  const meanObliq = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliq = (meanObliq + 0.00256 * Math.cos(omega)) * RAD;
  const decl = Math.asin(Math.sin(obliq) * Math.sin(lambda));
  const y = Math.tan(obliq / 2) ** 2;
  const l = l0 * RAD;
  const eqTime =
    (4 / RAD) *
    (y * Math.sin(2 * l) -
      2 * e * Math.sin(m) +
      4 * e * y * Math.sin(m) * Math.cos(2 * l) -
      0.5 * y * y * Math.sin(4 * l) -
      1.25 * e * e * Math.sin(2 * m));
  return { decl, eqTime };
}

/**
 * Geometric sun position. Elevation and azimuth are radians, azimuth
 * clockwise from north in [0, 2π). `dir` points toward the sun.
 */
export function solarPosition(date = new Date(), lat = LAT, lon = LON) {
  const ms = new Date(date).getTime();
  if (!Number.isFinite(ms)) throw new RangeError('Invalid date');
  const { decl, eqTime } = solarTerms(ms);
  const utcMin = (((ms % DAY_MS) + DAY_MS) % DAY_MS) / 60000;
  const solarMin = (((utcMin + eqTime + 4 * lon) % 1440) + 1440) % 1440;
  const hourAngle = (solarMin / 4 - 180) * RAD;
  const phi = lat * RAD;

  const east = -Math.cos(decl) * Math.sin(hourAngle);
  const north = Math.sin(decl) * Math.cos(phi) - Math.cos(decl) * Math.cos(hourAngle) * Math.sin(phi);
  const up = Math.sin(decl) * Math.sin(phi) + Math.cos(decl) * Math.cos(hourAngle) * Math.cos(phi);

  const elevation = Math.asin(clamp(up, -1, 1));
  const azimuth = (Math.atan2(east, north) + 2 * Math.PI) % (2 * Math.PI);
  return { elevation, azimuth, dir: [east, up, -north] };
}

/** Sunrise and sunset for the Pittsburgh calendar day containing `date`. */
export function sunTimes(date = new Date()) {
  const { dayMs } = localParts(date);
  const phi = LAT * RAD;
  const event = (sign) => {
    let minutes = 720 - 4 * LON + sign * 360;
    for (let i = 0; i < 3; i++) {
      const { decl, eqTime } = solarTerms(dayMs + minutes * 60000);
      const cosH = Math.cos(90.833 * RAD) / (Math.cos(phi) * Math.cos(decl)) - Math.tan(phi) * Math.tan(decl);
      const halfDay = (Math.acos(clamp(cosH, -1, 1)) / RAD) * 4;
      minutes = 720 - 4 * LON - eqTime + sign * halfDay;
    }
    const at = dayMs + minutes * 60000;
    return (at - dayMs) / HOUR_MS + localParts(at).offset;
  };
  return { sunrise: event(-1), sunset: event(1) };
}

// ---------------------------------------------------------------- conditions

// WMO code -> [kind, label, intensity, default cloud]
const WMO = {
  0: ['sunny', 'Clear', 0, 0.05],
  1: ['sunny', 'Mostly clear', 0, 0.25],
  2: ['sunny', 'Partly cloudy', 0, 0.5],
  3: ['cloudy', 'Overcast', 0, 0.95],
  10: ['fog', 'Mist', 0, 0.7],
  45: ['fog', 'Fog', 0, 0.9],
  48: ['fog', 'Freezing fog', 0, 0.9],
  51: ['rain', 'Light drizzle', 0.15, 0.9],
  53: ['rain', 'Drizzle', 0.2, 0.95],
  55: ['rain', 'Heavy drizzle', 0.3, 1],
  56: ['rain', 'Light freezing drizzle', 0.15, 0.95],
  57: ['rain', 'Freezing drizzle', 0.25, 1],
  61: ['rain', 'Light rain', 0.3, 0.95],
  63: ['rain', 'Rain', 0.55, 1],
  65: ['rain', 'Heavy rain', 0.85, 1],
  66: ['rain', 'Light freezing rain', 0.3, 0.95],
  67: ['rain', 'Freezing rain', 0.6, 1],
  71: ['snow', 'Light snow', 0.3, 0.95],
  73: ['snow', 'Snow', 0.55, 1],
  75: ['snow', 'Heavy snow', 0.9, 1],
  77: ['snow', 'Snow grains', 0.2, 0.95],
  80: ['rain', 'Light showers', 0.3, 0.75],
  81: ['rain', 'Showers', 0.55, 0.85],
  82: ['rain', 'Heavy showers', 0.9, 0.95],
  85: ['snow', 'Light snow showers', 0.3, 0.75],
  86: ['snow', 'Heavy snow showers', 0.8, 0.9],
  95: ['rain', 'Thunderstorm', 0.75, 1],
  96: ['rain', 'Thunderstorm with hail', 0.85, 1],
  99: ['rain', 'Thunderstorm with heavy hail', 1, 1],
};

const CLOUDY_THRESHOLD = 0.6;

function defaultVisibility(kind, intensity, code) {
  if (kind === 'fog') return code === 10 ? 3000 : 500;
  if (kind === 'snow') return 8000 - 7000 * intensity;
  if (kind === 'rain') return 12000 - 9000 * intensity;
  return kind === 'cloudy' ? 16000 : 24000;
}

function inferCode(precip, snow, cover, visibility, tempC) {
  const pick = (rate, [a, b], codes) => codes[rate < a ? 0 : rate < b ? 1 : 2];
  if (snow > 0) return pick(snow, [0.5, 2], [71, 73, 75]);
  if (precip > 0) {
    return tempC !== null && tempC <= 0
      ? pick(precip, [1, 3], [71, 73, 75])
      : pick(precip, [2.5, 7.6], [61, 63, 65]);
  }
  if (visibility !== null && visibility < 1000) return 45;
  if (cover === null || cover < 20) return 0;
  if (cover < 40) return 1;
  return cover < 80 ? 2 : 3;
}

/**
 * Map a normalized observation to scene conditions. `precipMm` and `snowCm`
 * are treated as hourly rates. `tempF` is null when temperature is unknown.
 */
export function mapConditions(obs) {
  const o = obs || {};
  const precip = Math.max(0, num(o.precipMm) ?? 0);
  const snow = Math.max(0, num(o.snowCm) ?? 0);
  const cover = num(o.cloudCover) === null ? null : clamp(o.cloudCover, 0, 100);
  const visibilityM = num(o.visibilityM) !== null && o.visibilityM >= 0 ? o.visibilityM : null;
  const tempC = num(o.tempC);

  let code = num(o.code);
  if (!WMO[code]) code = inferCode(precip, snow, cover, visibilityM, tempC);
  let [kind, label, intensity, cloud] = WMO[code];
  if (cover !== null) cloud = cover / 100;

  if (code <= 3 && (code === 3 || cloud >= CLOUDY_THRESHOLD)) {
    kind = 'cloudy';
    if (code < 3) label = cloud >= 0.85 ? 'Overcast' : 'Mostly cloudy';
  }

  if (kind === 'rain' || kind === 'snow') {
    const measured =
      kind === 'snow'
        ? snow > 0 ? Math.sqrt(snow / 3) : precip > 0 ? Math.sqrt(precip / 4) : null
        : precip > 0 ? Math.sqrt(precip / 10) : null;
    if (measured !== null) intensity = (intensity + clamp(measured, 0.1, 1)) / 2;
    intensity = clamp(intensity, 0, 1);
  }

  let wind = [0, 0];
  const windKph = num(o.windKph);
  const windDir = num(o.windDir);
  if (windKph > 0 && windDir !== null) {
    const speed = windKph / 3.6;
    const from = windDir * RAD;
    wind = [-speed * Math.sin(from), speed * Math.cos(from)];
  }

  return {
    kind,
    intensity,
    cloud,
    wind,
    visibility: visibilityM ?? defaultVisibility(kind, intensity, code),
    label,
    tempF: tempC === null ? null : Math.round((tempC * 9) / 5 + 32) + 0,
  };
}

// ---------------------------------------------------------------- providers

async function fetchJson(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Request timed out'));
    }, timeoutMs);
  });
  const request = (async () => {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res || res.ok === false || res.status >= 400) throw new Error(`HTTP ${res?.status ?? 'error'}`);
    return res.json();
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function toIso(value, offsetSeconds, fallback) {
  let ms = NaN;
  if (num(value) !== null) ms = value * 1000;
  else if (typeof value === 'string' && value) {
    const zoned = /(Z|[+-]\d\d:?\d\d)$/i.test(value);
    ms = zoned ? Date.parse(value) : Date.parse(`${value}Z`) - (num(offsetSeconds) ?? 0) * 1000;
  }
  return new Date(Number.isFinite(ms) ? ms : fallback).toISOString();
}

function hasData(obs) {
  return [obs.code, obs.cloudCover, obs.tempC, obs.windKph, obs.visibilityM].some((v) => num(v) !== null);
}

async function fromOpenMeteo(fetchImpl, now, timeoutMs) {
  const body = await fetchJson(fetchImpl, OPEN_METEO_URL, timeoutMs);
  const c = body?.current;
  if (!c) throw new Error('No current conditions');
  const perHour = num(c.interval) > 0 ? 3600 / c.interval : 1;
  const rate = (v) => (num(v) === null ? null : v * perHour);
  const obs = {
    code: c.weather_code,
    cloudCover: c.cloud_cover,
    precipMm: rate(c.precipitation),
    snowCm: rate(c.snowfall),
    windKph: c.wind_speed_10m,
    windDir: c.wind_direction_10m,
    visibilityM: c.visibility,
    tempC: c.temperature_2m,
  };
  if (!hasData(obs)) throw new Error('Empty observation');
  return {
    conditions: mapConditions(obs),
    source: 'Open-Meteo',
    observedAt: toIso(c.time, body.utc_offset_seconds, now),
  };
}

function quantity(q) {
  const value = num(q?.value);
  if (value === null) return null;
  const unit = String(q.unitCode || '').replace(/^.*:/, '');
  switch (unit) {
    case 'degF': return ((value - 32) * 5) / 9;
    case 'K': return value - 273.15;
    case 'm_s-1': return value * 3.6;
    case 'km': return value * 1000;
    case 'cm': return value * 10;
    default: return value;
  }
}

const CLOUD_AMOUNTS = { SKC: 0, CLR: 0, FEW: 20, SCT: 45, BKN: 75, OVC: 100, VV: 100 };

function skyCover(text) {
  if (/mostly (cloudy|overcast)/.test(text)) return 75;
  if (/partly (cloudy|sunny)|scattered clouds/.test(text)) return 45;
  if (/mostly (clear|sunny)|few clouds|a few clouds/.test(text)) return 20;
  if (/cloudy|overcast/.test(text)) return 100;
  if (/clear|sunny|fair/.test(text)) return 0;
  return null;
}

// Map a weather phrase (textDescription or a presentWeather entry) to a WMO code.
function phraseCode(text, tempC) {
  const level = /\b(light|slight|flurr)/.test(text) ? 0 : /\b(heavy|dense|blizzard)/.test(text) ? 2 : 1;
  const showers = /shower/.test(text);
  const freezing = /freezing/.test(text);
  if (/thunder|t-storm/.test(text)) return /hail/.test(text) ? (level === 2 ? 99 : 96) : 95;
  if (/snow grains/.test(text)) return 77;
  if (/snow|flurr|blizzard|sleet|ice pellets|ice crystals/.test(text)) {
    return showers ? (level === 2 ? 86 : 85) : [71, 73, 75][level];
  }
  if (/drizzle/.test(text)) return freezing ? (level === 0 ? 56 : 57) : [51, 53, 55][level];
  if (/rain|shower|hail/.test(text)) {
    if (freezing) return level === 0 ? 66 : 67;
    return (showers ? [80, 81, 82] : [61, 63, 65])[level];
  }
  if (/unknown precipitation|wintry mix/.test(text)) return tempC !== null && tempC <= 0 ? 71 : 61;
  if (/mist/.test(text)) return 10;
  if (/fog/.test(text)) return freezing ? 48 : 45;
  return null;
}

const SEVERITY = { fog: 1, rain: 2, snow: 3 };

function presentWeatherCode(list, tempC) {
  let best = null;
  let bestRank = 0;
  for (const w of Array.isArray(list) ? list : []) {
    if (!w || w.inVicinity || /^VC/.test(w.rawString || '')) continue;
    const phrase = [w.intensity, w.modifier, w.weather].filter(Boolean).join(' ').replace(/_/g, ' ').toLowerCase();
    const code = phraseCode(phrase, tempC);
    if (code === null) continue;
    const rank = code >= 95 ? 4 : SEVERITY[WMO[code][0]];
    if (rank > bestRank || (rank === bestRank && WMO[code][2] > WMO[best][2])) {
      best = code;
      bestRank = rank;
    }
  }
  return best;
}

async function fromNwsStation(station, fetchImpl, now, timeoutMs) {
  const body = await fetchJson(fetchImpl, `https://api.weather.gov/stations/${station}/observations/latest`, timeoutMs);
  const p = body?.properties;
  if (!p) throw new Error('No observation');
  const description = typeof p.textDescription === 'string' ? p.textDescription.trim() : '';
  const text = description.toLowerCase();
  const tempC = quantity(p.temperature);

  const layers = (Array.isArray(p.cloudLayers) ? p.cloudLayers : [])
    .map((l) => CLOUD_AMOUNTS[String(l?.amount || '').toUpperCase()])
    .filter((v) => v !== undefined);
  const cloudCover = layers.length ? Math.max(...layers) : skyCover(text);

  const textCode = /in vicinity/.test(text) ? null : phraseCode(text, tempC);
  const weatherCode = presentWeatherCode(p.presentWeather, tempC) ?? textCode;
  let code = weatherCode;
  if (code === null && cloudCover !== null) code = inferCode(0, 0, cloudCover, null, tempC);

  const precipitating = code !== null && WMO[code][2] > 0;
  const obs = {
    code,
    cloudCover,
    precipMm: precipitating ? quantity(p.precipitationLastHour) : null,
    snowCm: null,
    windKph: quantity(p.windSpeed),
    windDir: num(p.windDirection?.value),
    visibilityM: quantity(p.visibility),
    tempC,
  };
  if (!hasData(obs)) throw new Error('Empty observation');

  const conditions = mapConditions(obs);
  const textMatches = textCode === null ? weatherCode === null : weatherCode !== null && WMO[textCode][0] === WMO[weatherCode][0];
  if (description && textMatches) conditions.label = text[0].toUpperCase() + text.slice(1);

  return {
    complete: code !== null,
    result: {
      conditions,
      source: 'National Weather Service',
      observedAt: toIso(p.timestamp, 0, now),
    },
  };
}

async function fromNws(fetchImpl, now, timeoutMs) {
  let partial = null;
  let lastError;
  for (const station of NWS_STATIONS) {
    try {
      const { complete, result } = await fromNwsStation(station, fetchImpl, now, timeoutMs);
      if (complete) return result;
      partial ??= result;
    } catch (err) {
      lastError = err;
    }
  }
  if (partial) return partial;
  throw lastError;
}

/** Fetch current Pittsburgh weather, falling back from Open-Meteo to the NWS. */
export async function fetchLiveConditions({ fetchImpl = globalThis.fetch, now = new Date(), timeoutMs = 8000 } = {}) {
  const date = new Date(now);
  const clock = pittsburghClock(date);
  const errors = [];
  for (const provider of [fromOpenMeteo, fromNws]) {
    try {
      const weather = await provider(fetchImpl, date.getTime(), timeoutMs);
      return {
        clock,
        sun: solarPosition(date),
        sunTimes: sunTimes(date),
        ...weather,
      };
    } catch (err) {
      errors.push(err);
    }
  }
  throw new Error('Live weather is unavailable right now.', { cause: new AggregateError(errors) });
}
