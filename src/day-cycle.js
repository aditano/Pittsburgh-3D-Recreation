import * as THREE from 'three';
import {applyWeatherLook, WEATHER_LOOK} from './weather.js';
import {world} from './world-shading.js';
import {pittsburghClock, solarPosition, fetchLiveConditions} from './live-conditions.js';

const HOUR_MS = 3600000;
// The simulated day follows the real solar path over Pittsburgh on an early-autumn date.
const SIM_MIDNIGHT = Date.UTC(2026, 9, 1, 4);
const LIVE_REFRESH_MS = 10 * 60 * 1000;

const C = (r, g, b) => new THREE.Color(r, g, b);
const PAL = {
  zenithDay: C(0.035, 0.12, 0.42), horizonDay: C(0.36, 0.52, 0.78),
  zenithDusk: C(0.06, 0.1, 0.26), horizonDusk: C(0.62, 0.42, 0.34),
  zenithNight: C(0.003, 0.007, 0.02), horizonNight: C(0.03, 0.032, 0.048),
  zenithGrey: C(0.42, 0.46, 0.52), horizonGrey: C(0.56, 0.6, 0.65),
  sunHigh: C(1.0, 0.91, 0.80), sunLow: C(1.0, 0.52, 0.24), moon: C(0.55, 0.68, 1.0),
};
const MOON_DIR = new THREE.Vector3(0.5, 0.55, 0.65).normalize();
const ss = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

export function describeLive(live) {
  const c = live.conditions;
  const temp = c.tempF == null ? '' : ` · ${c.tempF}°F`;
  return `${c.label}${temp} · ${live.source}`;
}

export function createDayCycle(ctx, getWeather, setWeather, {fetchLive = fetchLiveConditions, now = () => new Date()} = {}) {
  const lamps = [...(ctx.lamps || [])];
  ctx.scene.traverse((o) => {
    if (o.material?.userData?.cityLamp) lamps.push(o.material);
  });
  const facades = Object.values(ctx.materials.families).map((f) => ({mat: f.mat, base: f.mat.emissiveIntensity}));
  let hour = 17;
  let elapsed = 0;
  let lastWeather = 0;
  let weatherSeen = getWeather();
  let midnight = SIM_MIDNIGHT;
  const clock = document.getElementById('city-clock');
  const slider = document.getElementById('time-slider');
  const play = document.getElementById('cycle-play');
  const weatherCycle = document.getElementById('weather-cycle');
  const liveBtn = document.getElementById('live-now');
  const liveStatus = document.getElementById('live-status');
  let running = true;
  let live = null; // {conditions, fetchedAt}
  let liveToken = 0;
  let snap = true;

  const setRunning = (on) => {
    running = on;
    play.textContent = running ? 'Pause day' : 'Resume day';
    // Pressed means the day cycle is paused (matches the Resume label state).
    play.setAttribute('aria-pressed', String(!running));
  };
  const status = (text) => { if (liveStatus) liveStatus.textContent = text; };
  const markLive = (on) => {
    liveBtn?.setAttribute('aria-pressed', String(on));
    if (liveBtn) liveBtn.textContent = on ? 'Live in Pittsburgh' : 'Pittsburgh now';
  };
  function leaveLive() {
    liveToken++;
    if (!live) return;
    live = null;
    markLive(false);
    status('');
  }
  function syncClock() {
    const d = now();
    const c = pittsburghClock(d);
    hour = c.hour;
    midnight = d.getTime() - c.hour * HOUR_MS;
  }
  async function refreshLive(first) {
    const token = ++liveToken;
    if (first) status('Checking Pittsburgh weather…');
    try {
      const res = await fetchLive({now: now()});
      if (token !== liveToken) return;
      live = {conditions: res.conditions, fetchedAt: now().getTime()};
      weatherCycle.checked = false;
      setWeather(res.conditions.kind, res.conditions);
      weatherSeen = getWeather();
      status(describeLive(res));
    } catch {
      if (token !== liveToken) return;
      if (live) live.fetchedAt = now().getTime();
      status('Clock is live. Weather is unavailable right now.');
    }
  }
  function goLive() {
    syncClock();
    weatherSeen = getWeather();
    weatherCycle.checked = false;
    setRunning(false);
    live = {conditions: null, fetchedAt: now().getTime()};
    markLive(true);
    return refreshLive(true);
  }
  liveBtn?.addEventListener('click', () => {
    if (live) leaveLive();
    else goLive();
  });

  play.addEventListener('click', () => {
    leaveLive();
    setRunning(!running);
  });
  slider.addEventListener('input', () => {
    leaveLive();
    hour = Number(slider.value);
  });
  let scrubbing = false;
  const stopScrub = () => {
    scrubbing = false;
  };
  slider.addEventListener('pointerdown', () => {
    scrubbing = true;
  });
  slider.addEventListener('pointerup', stopScrub);
  slider.addEventListener('pointercancel', stopScrub);
  slider.addEventListener('blur', stopScrub);
  const nightColor = new THREE.Color(0x070e23);
  const nightHorizon = new THREE.Color(0x222a45);
  const warm = new THREE.Color(0xf4a56e);
  const warmLamps = new THREE.Color(0xf4b561);
  const sunny = WEATHER_LOOK.sunny;
  const tmp = new THREE.Color(), tmp2 = new THREE.Color();
  const state = {cloud: 0.3, haze: 0.0001, wet: 0, snow: 0, rain: 0, grey: 0, sun: 1};

  function lightWorld(dt, dir, look) {
    const c = live?.conditions;
    const intensity = c ? c.intensity : 0.7;
    const precip = look.precip > 0;
    const target = {
      cloud: c ? c.cloud : look.cloud,
      haze: c ? THREE.MathUtils.clamp(look.haze * (1 + 3000 / Math.max(400, c.visibility)) - 0.00002, look.haze, 0.0025) : look.haze,
      wet: c && weatherSeen === 'rain' ? 0.6 + 0.4 * intensity : look.wet,
      snow: c && weatherSeen === 'snow' ? 0.55 + 0.45 * intensity : look.snowCover,
      rain: weatherSeen === 'rain' ? Math.max(0.3, intensity) : 0,
      grey: weatherSeen === 'sunny' ? (c ? ss(0.4, 0.8, c.cloud) * 0.4 : 0) : weatherSeen === 'cloudy' ? (c ? 0.45 + 0.4 * ss(0.6, 1, c.cloud) : 0.75) : 1,
      sun: look.sun / sunny.sun,
    };
    if (c) world.uWind.value.set(c.wind[0], c.wind[1]).clampLength(0.5, 9);
    else world.uWind.value.set(2.5, 1);
    const k = snap ? 1 : 1 - Math.exp(-dt * 1.5);
    const slow = snap ? 1 : 1 - Math.exp(-dt * 0.7);
    snap = false;
    for (const key of Object.keys(state)) state[key] += (target[key] - state[key]) * (key === 'wet' || key === 'snow' ? slow : k);

    const e = dir[1];
    const day = ss(-0.14, 0.18, e);
    const high = ss(0.02, 0.4, e);
    const dusk = ss(-0.2, 0.0, e) * (1 - ss(0.04, 0.3, e));
    const grey = state.grey;
    const dim = weatherSeen === 'rain' ? 0.62 : 1;
    const u = ctx.sky.material.uniforms;

    world.uSkyZenith.value.copy(PAL.zenithDusk).lerp(PAL.zenithDay, high).lerp(tmp.copy(PAL.zenithGrey).multiplyScalar(dim * (0.22 + 0.78 * high)), grey).lerp(PAL.zenithNight, 1 - day);
    world.uSkyHorizon.value.copy(PAL.horizonDusk).lerp(PAL.horizonDay, high).lerp(tmp.copy(PAL.horizonGrey).multiplyScalar(dim * (0.28 + 0.72 * high)), grey).lerp(PAL.horizonNight, 1 - day);
    world.uHazeColor.value.copy(world.uSkyHorizon.value);
    if (grey < 1) world.uHazeColor.value.lerp(tmp.copy(world.uSkyZenith.value), 0.12 * (1 - grey));

    const sunUp = ss(-0.03, 0.08, e);
    const sunCol = tmp.copy(PAL.sunLow).lerp(PAL.sunHigh, ss(0.03, 0.45, e));
    const sunI = 4.2 * sunUp * (0.5 + 0.5 * ss(0.05, 0.4, e)) * state.sun;
    world.uHazeSun.value.copy(sunCol).multiplyScalar(sunUp * (1 - grey) * (0.5 + dusk * 0.8));
    world.uHaze.value.set(state.haze, precip || grey > 0.5 ? 0.0012 : 0.0018, 0.6, 0.985);

    if (e > -0.06) {
      ctx.sunDir.set(dir[0], Math.max(0.05, e), dir[2]).normalize();
      ctx.sun.color.copy(sunCol);
      ctx.sun.intensity = sunI;
    } else {
      ctx.sunDir.copy(MOON_DIR);
      ctx.sun.color.copy(PAL.moon);
      ctx.sun.intensity = 0.07 * ss(-0.06, -0.2, e) * (1 - grey * 0.8);
    }
    world.uSunW.value.copy(ctx.sunDir);
    world.uSunColor.value.copy(ctx.sun.color).multiplyScalar(ctx.sun.intensity);

    // Sky light. Overcast trades direct sun for a brighter dome.
    const amb = (0.8 + 0.85 * grey) * (0.25 + 0.75 * high) * day * (0.7 + 0.3 * dim);
    tmp2.copy(world.uSkyZenith.value).lerp(world.uSkyHorizon.value, 0.55);
    const lum = Math.max(1e-4, (tmp2.r + tmp2.g + tmp2.b) / 3);
    tmp2.multiplyScalar(1 / lum).lerp(C(1, 1, 1), 0.65);
    ctx.hemi.color.copy(tmp2);
    ctx.hemi.groundColor.setRGB(0.42, 0.37, 0.31).lerp(C(0.8, 0.82, 0.86), state.snow * 0.7);
    ctx.hemi.intensity = amb + 0.06;
    if (day < 1) ctx.hemi.color.lerp(C(0.75, 0.85, 1.2), 1 - day);
    ctx.fill.intensity = 0.12 * day * (1 - grey * 0.7);
    ctx.fill.color.setRGB(1, 0.93, 0.85);
    ctx.scene.environmentIntensity = 0.015 + (0.32 + 0.35 * grey) * day * (0.5 + 0.5 * high);
    world.uAmbient.value.copy(ctx.hemi.color).multiplyScalar((ctx.hemi.intensity + ctx.scene.environmentIntensity * 1.6) / Math.PI);

    const night = 1 - ss(-0.12, 0.12, e);
    const interior = Math.max(night, (1 - ss(0.02, 0.25, e)) * 0.25, grey * 0.1);
    const lamp = ss(0.1, -0.06, e) * 1.3;
    world.uNight.value.set(night, interior, lamp, state.cloud);
    world.uWx.value.set(state.wet, state.snow, state.rain, world.uWx.value.w + dt);

    u.uTrueSun.value.set(dir[0], dir[1], dir[2]);
    u.uSunDir.value.copy(ctx.sunDir);
    u.uDay.value = day;
    u.uDusk.value = dusk * (1 - grey * 0.8);
    u.uGlow.value.copy(sunCol).multiplyScalar(1.1 * ss(-0.2, 0.02, e) * (1 - grey * 0.7));
    u.uCloudLit.value.copy(sunCol).multiplyScalar((0.25 + 1.25 * high + 0.5 * dusk) * day).lerp(tmp2.copy(world.uSkyHorizon.value).multiplyScalar(1.25), grey);
    u.uCloudLit.value.add(tmp2.setRGB(0.016, 0.016, 0.022).multiplyScalar(1 - day));
    u.uCloudDark.value.copy(world.uSkyZenith.value).lerp(world.uSkyHorizon.value, 0.5).multiplyScalar(weatherSeen === 'rain' ? 0.55 : 0.85);
    ctx.waterUniforms.uWaterDay.value = day;
    ctx.waterUniforms.uWaterZenith.value.copy(world.uSkyZenith.value);
    ctx.waterUniforms.uWaterHorizon.value.copy(world.uHazeColor.value);
    ctx.scene.fog.color.copy(world.uHazeColor.value);
    ctx.scene.background.copy(world.uHazeColor.value);
    ctx.renderer.setClearColor(ctx.scene.background, 1);
    // Eye adaptation: open up at dusk and under cloud.
    // Cameras open up down in the street canyons.
    const low = ctx.camera ? 1 - ss(10, 120, ctx.camera.position.y - (ctx.groundAt?.(ctx.camera.position.x, ctx.camera.position.z) ?? 0)) : 0;
    ctx.renderer.toneMappingExposure = 0.95 + low * 0.3 * day + (1 - high) * 0.25 * day + grey * 0.1 + night * 0.3;
    for (const mat of lamps) {
      mat.emissive.setHex(0xffc878);
      mat.emissiveIntensity = lamp * 3;
    }
    return night;
  }

  return {
    goLive,
    leaveLive,
    settle() { snap = true; },
    get hour() { return hour; },
    update(dt) {
    elapsed += dt;
    if (live) {
      syncClock();
      if (now().getTime() - live.fetchedAt > LIVE_REFRESH_MS) {
        live.fetchedAt = now().getTime();
        refreshLive(false);
      }
    } else if (running) hour = (hour + dt / 30) % 24;
    const weather = getWeather();
    // A manual change restarts the 90s hold, so picking rain is not undone a frame later.
    if (weather !== weatherSeen) {
      leaveLive();
      weatherSeen = weather;
      lastWeather = elapsed;
    }
    if (weatherCycle.checked && elapsed - lastWeather > 90) {
      leaveLive();
      lastWeather = elapsed;
      const next = {sunny: 'rain', rain: 'snow', snow: 'sunny'}[weatherSeen] || 'sunny';
      setWeather(next);
      weatherSeen = getWeather();
    }
    const {dir} = solarPosition(new Date(midnight + hour * HOUR_MS));
    const elevation = dir[1];
    const day = THREE.MathUtils.smoothstep(elevation, -0.12, 0.3);
    let night = 1 - day;
    const interior = THREE.MathUtils.clamp(
      night + THREE.MathUtils.smoothstep(elevation, 0.42, 0.12) * 0.55,
      0,
      1,
    );
    applyWeatherLook(weatherSeen, ctx);
    const sunBase = ctx.sun.intensity;
    const hemiBase = ctx.hemi.intensity;
    const fillBase = ctx.fill.intensity;
    const envBase = ctx.scene.environmentIntensity;
    const sunset = Math.max(0, 1 - Math.abs(elevation) / 0.32) * day;
    const u = ctx.sky.material.uniforms;
    u.uDay.value = day;
    u.uZenith.value.lerp(nightColor, night);
    u.uHorizon.value.lerp(warm, sunset * 0.7).lerp(nightHorizon, night);
    u.uGlow.value.lerp(warm, sunset);
    u.uCityGlow.value.lerp(warmLamps, night);
    ctx.waterUniforms.uWaterDay.value = day;
    ctx.waterUniforms.uWaterZenith.value.copy(u.uZenith.value);
    ctx.waterUniforms.uWaterHorizon.value.copy(u.uHorizon.value);
    ctx.sunDir.set(dir[0], Math.max(0.05, elevation), dir[2]).normalize();
    u.uSunDir.value.copy(ctx.sunDir);
    ctx.sun.intensity = sunBase * day;
    ctx.sun.color.lerp(warm, sunset);
    ctx.hemi.intensity = 0.14 + hemiBase * day;
    // Rain and snow keep their ratio to the sunny baseline.
    ctx.fill.intensity = (0.08 + 0.12 * day) * (fillBase / sunny.fill);
    ctx.scene.environmentIntensity = (0.045 + 0.375 * day) * (envBase / sunny.env);
    ctx.scene.fog.color.lerp(nightHorizon, night);
    ctx.scene.background.copy(ctx.scene.fog.color);
    ctx.renderer.setClearColor(ctx.scene.background, 1);
    if (u.uFogColor) u.uFogColor.value.copy(ctx.scene.fog.color);
    if (u.uTrueSun) {
      night = lightWorld(dt, dir, WEATHER_LOOK[weatherSeen] || sunny);
    } else {
      for (const mat of lamps) {
        mat.emissive.setHex(0xffc878);
        mat.emissiveIntensity = interior * 3;
      }
      for (const {mat, base} of facades) mat.emissiveIntensity = base + interior * 0.85;
    }
    const horiz = Math.hypot(ctx.sunDir.x, ctx.sunDir.z) || 1;
    ctx.fill.position.set(-ctx.sunDir.x / horiz, 0.158, -ctx.sunDir.z / horiz).normalize().multiplyScalar(1400);
    const h = Math.floor(hour);
    const m = Math.floor((hour - h) * 60);
    const text = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    if (clock.textContent !== text) clock.textContent = text;
    if (!scrubbing && document.activeElement !== slider) slider.value = hour;
    ctx.materials.roadMat.roughness = weatherSeen === 'rain' ? 0.35 : 0.9;
    return night;
  }};
}
