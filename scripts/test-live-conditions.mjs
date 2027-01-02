import assert from 'node:assert/strict';
import { fetchLiveConditions, mapConditions, pittsburghClock, solarPosition, sunTimes } from '../src/live-conditions.js';

const deg = (r) => (r * 180) / Math.PI;
const near = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg}: expected ${expected} ± ${tol}, got ${actual}`);

// Clock and DST
assert.deepEqual(pittsburghClock(new Date('2026-01-15T12:42:00Z')), {
  hour: 7.7, dayOfYear: 15, utcOffsetHours: -5, label: '7:42 AM',
});
const summer = pittsburghClock(new Date('2026-07-04T21:05:00Z'));
assert.equal(summer.utcOffsetHours, -4);
assert.equal(summer.dayOfYear, 185);
assert.equal(summer.label, '5:05 PM');
assert.equal(pittsburghClock(new Date('2026-03-08T06:59:00Z')).label, '1:59 AM');
assert.equal(pittsburghClock(new Date('2026-03-08T07:00:00Z')).label, '3:00 AM');
assert.equal(pittsburghClock(new Date('2026-11-01T05:59:00Z')).utcOffsetHours, -4);
assert.equal(pittsburghClock(new Date('2026-11-01T06:00:00Z')).utcOffsetHours, -5);
const midnight = pittsburghClock(new Date('2027-01-01T05:00:00Z'));
assert.deepEqual([midnight.hour, midnight.dayOfYear, midnight.label], [0, 1, '12:00 AM']);
assert.equal(pittsburghClock(new Date('2027-01-01T03:00:00Z')).dayOfYear, 365);
assert.equal(pittsburghClock(new Date('2026-06-21T16:00:00Z')).label, '12:00 PM');

// Solar position
const noon = solarPosition(new Date('2026-06-21T17:22:00Z'));
near(deg(noon.elevation), 73, 0.5, 'June noon elevation');
near(deg(noon.azimuth), 180, 3, 'June noon azimuth');
assert.ok(noon.dir[2] > 0.2 && noon.dir[1] > 0.9, 'noon sun is high and south');
near(Math.hypot(...noon.dir), 1, 1e-9, 'unit vector');
near(deg(solarPosition(new Date('2026-12-21T17:18:00Z')).elevation), 26.1, 0.5, 'December noon elevation');
assert.ok(solarPosition(new Date('2026-06-21T04:00:00Z')).elevation < 0, 'midnight sun below horizon');
const morning = solarPosition(new Date('2026-06-21T12:00:00Z'));
assert.ok(morning.elevation > 0 && morning.dir[0] > 0.7, 'morning sun in the east');
assert.ok(deg(morning.azimuth) > 45 && deg(morning.azimuth) < 135);
assert.ok(solarPosition(new Date('2026-06-21T22:00:00Z')).dir[0] < -0.7, 'evening sun in the west');

// Sun times
const june = sunTimes(new Date('2026-06-21T16:00:00Z'));
near(june.sunrise, 5.83, 0.08, 'June sunrise');
near(june.sunset, 20.9, 0.08, 'June sunset');
assert.deepEqual(sunTimes(new Date('2026-06-22T02:00:00Z')), june, 'uses the local calendar day');
const december = sunTimes(new Date('2026-12-21T16:00:00Z'));
near(december.sunrise, 7.7, 0.08, 'December sunrise');
near(december.sunset, 16.97, 0.08, 'December sunset');
const dstDay = sunTimes(new Date('2026-03-08T05:30:00Z'));
near(dstDay.sunrise, 7.7, 0.1, 'sunrise on DST start uses EDT');
near(deg(solarPosition(new Date(Date.UTC(2026, 5, 21) + (june.sunrise + 4) * 3600000)).elevation), -0.833, 0.1, 'sun on horizon at sunrise');

// WMO mapping
const kinds = {
  sunny: [0, 1], cloudy: [3], fog: [45, 48],
  rain: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99],
  snow: [71, 73, 75, 77, 85, 86],
};
for (const [kind, codes] of Object.entries(kinds)) {
  for (const code of codes) {
    const c = mapConditions({ code });
    assert.equal(c.kind, kind, `WMO ${code}`);
    assert.ok(c.cloud >= 0 && c.cloud <= 1 && c.visibility > 0 && c.label);
    if (kind === 'rain' || kind === 'snow') assert.ok(c.intensity > 0 && c.intensity <= 1);
    else assert.equal(c.intensity, 0);
  }
}
const light = mapConditions({ code: 61, cloudCover: 90, precipMm: 0.5, windKph: 36, windDir: 270, visibilityM: 8000, tempC: 20 });
assert.equal(light.label, 'Light rain');
assert.equal(light.cloud, 0.9);
assert.equal(light.visibility, 8000);
assert.equal(light.tempF, 68);
near(light.wind[0], 10, 1e-9, 'west wind blows east');
near(light.wind[1], 0, 1e-9, 'west wind has no z');
near(mapConditions({ windKph: 18, windDir: 0 }).wind[1], 5, 1e-9, 'north wind blows south');
assert.ok(mapConditions({ code: 65 }).intensity > mapConditions({ code: 61 }).intensity);
assert.ok(mapConditions({ code: 75, snowCm: 50 }).intensity <= 1);
assert.equal(mapConditions({ code: 2, cloudCover: 75 }).kind, 'cloudy');

const empty = mapConditions({ code: null, cloudCover: null, precipMm: null, snowCm: null, windKph: null, windDir: null, visibilityM: null, tempC: null });
assert.equal(empty.kind, 'sunny');
assert.deepEqual(empty.wind, [0, 0]);
assert.equal(empty.tempF, null);
assert.deepEqual(mapConditions(null), empty);
assert.equal(mapConditions({ snowCm: 1 }).kind, 'snow');
assert.equal(mapConditions({ precipMm: 3, tempC: 15 }).kind, 'rain');
assert.equal(mapConditions({ cloudCover: 95 }).kind, 'cloudy');
assert.equal(mapConditions({ visibilityM: 300 }).kind, 'fog');

// Fetching
const now = new Date('2026-06-21T16:00:00Z');
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (status = 503) => ({ ok: false, status, json: async () => ({}) });
const q = (value, unitCode = '') => ({ value, unitCode });

function mockFetch(routes) {
  const calls = [];
  const impl = async (url, opts) => {
    assert.ok(opts.signal instanceof AbortSignal);
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    return key ? routes[key](opts) : fail(404);
  };
  return { impl, calls };
}

const meteo = mockFetch({
  'api.open-meteo.com': () => ok({
    current: {
      time: now.getTime() / 1000, interval: 900, temperature_2m: 0, precipitation: 0.2, snowfall: 0,
      weather_code: 61, cloud_cover: 100, wind_speed_10m: 10, wind_direction_10m: 90, visibility: null,
    },
  }),
});
const live = await fetchLiveConditions({ fetchImpl: meteo.impl, now });
assert.equal(meteo.calls.length, 1);
assert.equal(live.source, 'Open-Meteo');
assert.equal(live.observedAt, now.toISOString());
assert.equal(live.conditions.kind, 'rain');
assert.equal(live.conditions.tempF, 32);
assert.ok(live.conditions.visibility > 0);
assert.deepEqual(live.clock, pittsburghClock(now));
assert.deepEqual(live.sun, solarPosition(now));
assert.deepEqual(live.sunTimes, june);

const nws = (props) => () => ok({ properties: { timestamp: '2026-06-21T15:53:00+00:00', ...props } });

const fallback = mockFetch({
  'api.open-meteo.com': () => fail(),
  KAGC: nws({
    textDescription: 'Heavy Snow and Fog/Mist',
    presentWeather: [
      { intensity: null, modifier: null, weather: 'fog_mist', rawString: 'BR' },
      { intensity: 'heavy', modifier: null, weather: 'snow', rawString: '+SN' },
    ],
    temperature: q(-10, 'wmoUnit:degC'),
    windSpeed: q(18, 'wmoUnit:km_h-1'),
    windDirection: q(180),
    visibility: q(null),
    cloudLayers: [{ amount: 'OVC' }],
  }),
});
const backup = await fetchLiveConditions({ fetchImpl: fallback.impl, now });
assert.equal(backup.source, 'National Weather Service');
assert.equal(backup.observedAt, '2026-06-21T15:53:00.000Z');
assert.equal(backup.conditions.kind, 'snow');
assert.equal(backup.conditions.label, 'Heavy snow and fog/mist');
assert.equal(backup.conditions.tempF, 14);
assert.equal(backup.conditions.cloud, 1);
near(backup.conditions.wind[1], -5, 1e-9, 'south wind blows north');

let aborted = false;
const slow = mockFetch({
  'api.open-meteo.com': ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
  }),
  KAGC: () => fail(500),
  KPIT: nws({ textDescription: 'Light Rain', presentWeather: null, temperature: q(null), cloudLayers: null }),
});
const third = await fetchLiveConditions({ fetchImpl: slow.impl, now, timeoutMs: 20 });
assert.ok(aborted, 'timeout aborts the request');
assert.equal(third.source, 'National Weather Service');
assert.equal(third.conditions.kind, 'rain');
assert.equal(third.conditions.label, 'Light rain');
assert.equal(third.conditions.tempF, null);

const sparse = mockFetch({
  'api.open-meteo.com': () => ok({ current: { weather_code: null, temperature_2m: null } }),
  KAGC: nws({ textDescription: '', presentWeather: [], cloudLayers: [], temperature: q(10) }),
  KPIT: nws({ textDescription: 'Mostly Cloudy' }),
});
const filled = await fetchLiveConditions({ fetchImpl: sparse.impl, now });
assert.equal(filled.conditions.kind, 'cloudy');
assert.equal(filled.conditions.label, 'Mostly cloudy');

const unavailable = (err) => err instanceof Error && /unavailable/i.test(err.message) && err.message.length < 80;
const down = mockFetch({});
await assert.rejects(fetchLiveConditions({ fetchImpl: down.impl, now }), unavailable);
assert.equal(down.calls.length, 3);
await assert.rejects(fetchLiveConditions({ fetchImpl: async () => { throw new TypeError('offline'); }, now }), unavailable);
await assert.rejects(fetchLiveConditions({ fetchImpl: async () => ok(null), now }), unavailable);
await assert.rejects(fetchLiveConditions({ fetchImpl: () => new Promise(() => {}), now, timeoutMs: 10 }), unavailable);

console.log('Passed: Pittsburgh clock and DST, solar position, sun times, WMO mapping, provider fallback, timeouts, and total failure.');
