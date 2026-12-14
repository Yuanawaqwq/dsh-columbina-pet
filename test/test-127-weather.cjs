// 1.2.7 · 天气链路：
// ① 手里的旧坐标过期了也先拿来用，不要每次点击都现场问 ipwho.is；
// ② 「重新定位」失败时退回旧坐标，不再让整句天气跟着塌；
// ③ 中文地名（geocoding）不挡天气请求：两边并行，地名最多再等 2.5s；
// ④ 手动点「今天的天气」先把手里那份端上气泡（带「哪一天的几点」），网络回来再换。
const fs = require('fs');
const path = require('path');
const deadline = require('./_deadline.cjs');

const ROOT = path.join(__dirname, '..');
const VOICE_SRC = fs.readFileSync(path.join(ROOT, 'runtime/electron-helper/voice/voice.js'), 'utf8').replace(/\r\n/g, '\n');

let passed = 0;
const fails = [];
function ok(cond, name) {
  if (cond) passed += 1;
  else fails.push(name);
}
function slice(src, startMarker, endMarker, from) {
  const start = src.indexOf(startMarker, from || 0);
  if (start < 0) throw new Error('missing start: ' + startMarker);
  const end = src.indexOf(endMarker, start);
  if (end < 0) throw new Error('missing end: ' + endMarker);
  return src.slice(start, end + endMarker.length);
}

const GEO_KEY = 'columbina-voice-geo-v1';
const CACHE_KEY = 'columbina-voice-weather-v1';
const DAY = 24 * 60 * 60 * 1000;

// 把整段天气取数逻辑切出来单独跑（从本地缓存键常量到 weatherWords 之前）
const REGION_START = VOICE_SRC.indexOf("  var WEATHER_GEO_KEY = 'columbina-voice-geo-v1';");
const REGION_END = VOICE_SRC.indexOf('  function weatherWords() {', REGION_START);
if (REGION_START < 0 || REGION_END < 0) throw new Error('weather region not found');
const REGION = VOICE_SRC.slice(REGION_START, REGION_END);

const WAIT = () => new Promise((r) => setTimeout(r, 0));

function build(fetchImpl, clock = { Date, setTimeout, clearTimeout }) {
  const calls = { urls: [], store: {}, bubbles: [] };
  const window = {
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(calls.store, k) ? calls.store[k] : null),
      setItem: (k, v) => { calls.store[k] = v; },
    },
  };
  class FakeAbortController {
    constructor() { this.signal = {}; }
    abort() { /* ignore */ }
  }
  const make = new Function(
    'window', 'normLang', 'subLang', 'bank', 'fetch', 'AbortController', 'setTimeout', 'clearTimeout', 'Date',
    REGION + '\nreturn { locate, readWeather, savedGeo, geoFresh, localizeCityWithin, localizeCity, sameCityName,' +
      ' bumpWeatherDisplay, weatherDisplayOwned,' +
      ' K: { geo: WEATHER_GEO_KEY, cache: WEATHER_CACHE_KEY, ttl: WEATHER_TTL_MS, geoTTL: WEATHER_GEO_TTL_MS },' +
      ' setGeo: function (g) { weatherGeo = g; }, setCache: function (c) { weatherCache = c; } };',
  );
  const api = make(
    window,
    (v) => v || 'zh',
    'zh',
    { menu: [] },
    async (url) => { calls.urls.push({ url, at: clock.Date.now() }); return fetchImpl(url); },
    FakeAbortController,
    clock.setTimeout,
    clock.clearTimeout,
    clock.Date,
  );
  return { api, calls };
}

function geoData(city, lat, lon) {
  return {
    ok: true,
    json: () => Promise.resolve({
      success: true, city, region: '', country: 'China', country_code: 'CN', latitude: lat, longitude: lon,
    }),
  };
}

function weatherData() {
  return {
    ok: true,
    json: () => Promise.resolve({
      current: { temperature_2m: 21.4, relative_humidity_2m: 66, weather_code: 3, wind_speed_10m: 12.2 },
      daily: { temperature_2m_max: [25.1], temperature_2m_min: [17.2], weather_code: [3] },
      timezone: 'Asia/Shanghai',
    }),
  };
}

function cityData() {
  return {
    ok: true,
    json: () => Promise.resolve({ results: [{ name: '广州' }] }),
  };
}

function seedGeo(calls, at) {
  calls.store[GEO_KEY] = JSON.stringify({ city: 'Guangzhou', lat: 23.1291, lon: 113.2644, countryCode: 'CN', at });
}


// 完整链路：把「天气取数区」和 speakWeather 拼进同一个闭包，让真实的缓存、
// 取数代次、展示代次共享一份；只把环境与可观测的副作用做成桩。
// 这样 ⑫（旧存档首条气泡）和 ⑭（晚到回包不许开口）能端到端跑，而不只是断言源码长相。
const PRES_SPEAK = (() => {
  const start = VOICE_SRC.indexOf('  function speakWeather(');
  const end = VOICE_SRC.indexOf('  function buildWeatherBranch(', start);
  if (start < 0 || !(end > start)) throw new Error('speakWeather slice not found');
  return VOICE_SRC.slice(start, end);
})();
const PRES_FLUSH = () => new Promise((r) => setImmediate(r));
const PRES_PLACES = {
  Guangzhou: { city: 'Guangzhou', cityZh: '广州', lat: 23.1, lon: 113.2, countryCode: 'CN' },
  Shanghai: { city: 'Shanghai', cityZh: '上海', lat: 31.2, lon: 121.5, countryCode: 'CN' },
};
const presReply = (data) => ({ ok: true, json: async () => data });
const presForecast = (temp) => presReply({
  current: { temperature_2m: temp, relative_humidity_2m: 50, weather_code: 0, wind_speed_10m: 1 },
  daily: { temperature_2m_max: [temp + 2], temperature_2m_min: [temp - 2], weather_code: [0] },
});

// 可控假时钟：定时器只在 advance() 里按到期顺序触发
function presClock() {
  let now = 1_800_000_000_000;
  let id = 0;
  const timers = new Map();
  return {
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(++id, { at: now + ms, fn }); return id; },
    clearTimeout(key) { timers.delete(key); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        const [key, timer] = next;
        timers.delete(key);
        now = timer.at;
        timer.fn();
        await PRES_FLUSH();
      }
      now = end;
      await PRES_FLUSH();
    },
  };
}

function buildPres({ city = 'Guangzhou', cached, holdGuangzhou = false, bridge = false, lang = 'zh', badForecast = false } = {}) {
  let forecasts = 0;
  const durations = [];
  const clock = presClock();
  const store = new Map([[GEO_KEY, JSON.stringify({ ...PRES_PLACES[city], at: clock.Date.now() })]]);
  if (cached) store.set(CACHE_KEY, JSON.stringify({ at: clock.Date.now(), ...cached }));
  let releaseOld;
  let noteStarted;
  const oldStarted = new Promise((resolve) => { noteStarted = resolve; });
  const oldResponse = new Promise((resolve) => { releaseOld = () => resolve(presForecast(21)); });
  const bubbles = [];
  const spoken = [];
  const deps = {
    Date: clock.Date,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    window: { localStorage: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) } },
    normLang: (v) => v,
    subLang: lang,
    bank: { menu: [] },
    fetch: async (url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        return presReply({ success: true, city: 'Shanghai', country_code: 'CN', latitude: 31.2, longitude: 121.5 });
      }
      if (url.indexOf('geocoding-api') >= 0) return presReply({ results: [{ name: '上海' }] });
      forecasts++;
      if (badForecast && forecasts === 1) return presReply({});
      if (url.indexOf('latitude=23.1') >= 0 && holdGuangzhou) { noteStarted(); return oldResponse; }
      return presForecast(url.indexOf('latitude=31.2') >= 0 ? 16 : 21);
    },
    stopAudio() {},
    retractBubble: () => bridge,
    showBubble(text, ms) { bubbles.push(text); durations.push(ms); },
    weatherSummary: (w) => w.city + ' / ' + w.temp + '℃',
    weatherLine: (w) => w.city + ' / ' + w.temp + '℃',
    playLine: (line) => spoken.push(line),
    scheduleWhisper() {},
  };
  const make = new Function(
    ...Object.keys(deps),
    [REGION, slice(VOICE_SRC, 'function weatherFailText()', '\n  }'), PRES_SPEAK, 'return { speakWeather, readWeather, locate, bumpWeatherDisplay };'].join('\n'),
  );
  return {
    api: make(...Object.values(deps)),
    clock,
    bubbles,
    spoken,
    oldStarted,
    releaseOld,
    durations,
    get forecasts() { return forecasts; },
    storedWeather: () => JSON.parse(store.get(CACHE_KEY)),
  };
}

(async function run() {
  deadline.arm(30000, '127-weather 用例（有 Promise 没结算）');
  const now = Date.now();

  // ① 旧坐标过期：照样先拿来用，别现场问 ipwho.is 再等一遍
  {
    const clock = presClock();
    let releaseProbe;
    const probe = new Promise((resolve) => { releaseProbe = resolve; });
    const { api, calls } = build(() => probe, clock);
    const oldAt = clock.Date.now() - 30 * DAY;
    seedGeo(calls, oldAt);
    let geo;
    const located = api.locate(false).then((value) => { geo = value; });
    await clock.advance(0);
    ok(geo && geo.city === 'Guangzhou', '① 过期坐标仍然能用');
    ok(geo?.at === oldAt, '① IP 探测还没回包就拿到了存档坐标');
    ok(api.geoFresh(geo) === false, '① 过期判定要准（24h）');
    ok(calls.store[GEO_KEY].indexOf('Guangzhou') >= 0, '① 存档没有被清掉');
    releaseProbe(geoData('Shanghai', 31.2304, 121.4737));
    await located;
  }

  // ② 重新定位失败：退回旧坐标，不抛错
  {
    const { api, calls } = build(() => Promise.reject(new Error('offline')));
    seedGeo(calls, now - 2 * DAY);
    const geo = await api.locate(true);
    ok(geo && geo.city === 'Guangzhou', '② 重新定位失败要退回旧坐标');
    ok(calls.urls.length >= 1 && calls.urls[0].url.indexOf('ipwho.is') >= 0, '② 确实试过网络');
    ok(calls.store[GEO_KEY].indexOf('Guangzhou') >= 0, '② 失败后存档还在');
  }

  // ③ 连旧坐标都没有：这次才真的报错
  {
    const { api } = build(() => Promise.reject(new Error('offline')));
    let err = null;
    try { await api.locate(true); } catch (e) { err = e; }
    ok(err && /offline/.test(err.message), '③ 一无所知时如实报错（交给上层兜底）');
  }

  // ④ 地名不挡天气：两个请求同时发出；地名再慢也最多等 2.5s，等不到就先按英文名播
  {
    const clock = presClock();
    let resolveCity;
    const slowCity = new Promise((resolve) => { resolveCity = resolve; });
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
      if (url.indexOf('geocoding-api') >= 0) return slowCity;
      return Promise.resolve(weatherData());
    }, clock);
    let w;
    const reading = api.readWeather({ fresh: true }).then((forecast) => { w = forecast; });
    await clock.advance(0);
    const weatherTry = calls.urls.find((u) => u.url.indexOf('open-meteo.com/v1/forecast') >= 0);
    const cityTry = calls.urls.find((u) => u.url.indexOf('geocoding-api') >= 0);
    ok(!!weatherTry && !!cityTry && weatherTry.at === cityTry.at, '④ 两个请求并行发出');
    await clock.advance(2499);
    ok(w === undefined, '④ 地名窗口到期前仍在等待');
    await clock.advance(1);
    ok(w?.temp === 21 && w.city === 'Guangzhou', '④ 地名等满 2.5 秒后用英文地名播报');
    resolveCity(cityData());
    await reading;
  }

  // ⑤ 地名够快就换成中文
  {
    const { api } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
      if (url.indexOf('geocoding-api') >= 0) return Promise.resolve(cityData());
      return Promise.resolve(weatherData());
    });
    const w = await api.readWeather({ fresh: true });
    ok(w.city === '广州', '⑤ 地名回来了就播中文');
  }

  // ⑤.5 坐标过期刷新时，中文名不能丢（ipwho.is 只给英文，之前反查到的要接过来）
  {
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
      return Promise.resolve(weatherData());
    });
    calls.store[GEO_KEY] = JSON.stringify({
      city: 'Guangzhou', lat: 23.1291, lon: 113.2644, countryCode: 'CN', cityZh: '广州', at: now - 2 * DAY,
    });
    const geo = await api.locate(true);
    ok(geo.city === 'Guangzhou', '⑤.5 重新定位拿到了新坐标');
    ok(geo.cityZh === '广州', '⑤.5 中文名跟着旧坐标一起接过来（别打回 Guangzhou）');
    const w = await api.readWeather({ fresh: true });
    ok(w.city === '广州', '⑤.5 播报里还是中文地名');
  }

  // ⑤.6 地名等超时了也不放弃：后台问到了会写进缓存，下一次就是中文
  {
    const clock = presClock();
    let resolveCity;
    const slowCity = new Promise((resolve) => { resolveCity = resolve; });
    const { api, calls } = build((url) => {
      if (url.indexOf('geocoding-api') >= 0) return slowCity;
      return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
    }, clock);
    seedGeo(calls, clock.Date.now());
    const locate = api.localizeCityWithin({ city: 'Guangzhou', lat: 23.1291, lon: 113.2644, countryCode: 'CN' }, 100);
    await clock.advance(100);
    const geo = await locate;
    ok(geo && !geo.cityZh, '⑤.6 超时先按英文名走');
    resolveCity(cityData());
    await clock.advance(0);
    ok(String(calls.store[GEO_KEY] || '').indexOf('广州') >= 0, '⑤.6 后台问到了要落进缓存，下次直接中文');
  }

  // ⑥ 20 分钟内：直接给缓存，不再动网络
  {
    const clock = presClock();
    const { api, calls } = build(async (url) => {
      if (url.includes('ipwho.is')) return geoData('Guangzhou', 23.1291, 113.2644);
      if (url.includes('geocoding-api')) return cityData();
      return weatherData();
    }, clock);
    api.setCache({ at: clock.Date.now() - 3 * 60 * 1000, temp: 19, tmin: 17, tmax: 25, kind: 'over', city: '广州', code: 3 });
    const w = await api.readWeather({ fresh: false });
    ok(w && w.temp === 19, '⑥ 缓存命中要立刻返回');
    ok(calls.urls.length === 0, '⑥ 缓存命中不该发请求');
    const forced = await api.readWeather({ fresh: true });
    ok(calls.urls.length > 0 && forced?.temp === 21, '⑥ fresh:true 发请求并交回新预报');
  }

  // ⑦ 手动点的入口都要带 manual:true（面板 / 菜单 / helper 命令）
  {
    const hits = VOICE_SRC.split('speakWeather({ geo: !weatherGeo, manual: true })').length - 1;
    ok(hits === 2, '⑦ 面板与右键菜单都走手动模式（实际 ' + hits + ' 处）');
    ok(/speakWeather\(\{ geo: force === 'geo', manual: true \}\)/.test(VOICE_SRC), '⑦ helper 命令 weather 也走手动模式');
  }

  // ⑧ 旧预报的日期按本地时间显示，不能把昨天的读数看作今天。
  {
    const at = (year, day, hour, minute) => new Date(year, 10, day, hour, minute).getTime();
    const now = at(2026, 19, 21, 30);
    class FixedDate extends Date {
      constructor(value = now) { super(value); }
      static now() { return now; }
    }
    const age = new Function('Date', 'normLang', 'subLang', 'w',
      slice(VOICE_SRC, 'function weatherAgeText(w)', '\n  }') + '\nreturn weatherAgeText(w);');
    const yesterday = at(2026, 18, 19, 13);
    for (const [lang, stamp, expected] of [
      ['zh', at(2026, 19, 9, 5), '（旧数据 · 09:05）'], ['zh', yesterday, '（旧数据 · 11-18 19:13）'],
      ['zh', at(2025, 18, 19, 13), '（旧数据 · 2025-11-18 19:13）'],
      ['zh', now - 3 * 60000, ''], ['zh', 0, ''],
      ['en', yesterday, ' (older reading, 11-18 19:13)'], ['ja', yesterday, '（古い記録・11-18 19:13）'],
    ]) {
      const got = age(FixedDate, (v) => v, lang, { at: stamp });
      ok(got === expected, '⑧ ' + lang + ' 旧数据日期 ' + stamp + ' 期望 ' + expected + ' 实际 ' + got);
    }
  }

  // 慢请求直到第 4 秒才提示。用错语言或计时提前都能从气泡看出来。
  for (const [lang, text] of [['zh', '云有点厚，再等等…'], ['ja', '雲が少し厚いみたい、もう少し待ってね…'],
    ['en', 'The readings are slow to come... give me a moment…']]) {
    const h = buildPres({ lang, holdGuangzhou: true });
    const speech = h.api.speakWeather({ manual: true });
    await h.oldStarted;
    await h.clock.advance(3999);
    ok(h.bubbles.length === 1, '⑧ ' + lang + ' 未到 4 秒只有第一条气泡');
    await h.clock.advance(1);
    ok(h.bubbles[1] === text, '⑧ ' + lang + ' 第 4 秒的等待提示，实际 ' + h.bubbles[1]);
    h.releaseOld();
    await PRES_FLUSH();
    await h.clock.advance(5000);
    await speech;
  }
  // 首次取数失败，有旧预报时 8 秒后静默刷新，否则在 20 秒后重试。
  for (const cached of [undefined, { city: '广州', temp: 12 }]) {
    const h = buildPres({ cached, badForecast: true });
    const speech = h.api.speakWeather({ manual: true });
    await PRES_FLUSH();
    const wait = cached ? 8000 : 20000;
    if (cached) ok(h.bubbles.length === 1 && h.bubbles[0] === '广州 / 12℃', '⑧ 缓存先展示且不重复显示');
    else ok(h.bubbles[1]?.includes('问不到') && h.durations[1] === 5600, '⑧ 失败提示保留 5.6 秒');
    const before = h.bubbles.length;
    await h.clock.advance(wait - 1);
    await speech;
    ok(h.forecasts === 1 && h.bubbles.length === before, '⑧ 等待刷新期间不重复请求或补弹中间态');
    await h.clock.advance(1);
    ok(h.forecasts === 2 && h.storedWeather()?.temp === 21 && h.bubbles.length === before, '⑧ 静默刷新成功 ' + wait + 'ms');
  }
  {
    ok(/snap\.stale = Date\.now\(\) - \(Number\(snap\.at\) \|\| 0\) >= 5 \* 60 \* 1000;/.test(VOICE_SRC), '⑧ 旧数据要标成 stale');
    ok(/function retractBubble\(\)/.test(VOICE_SRC), '⑧ 有收气泡的小工具');
    ok(/snap\.city = String\(g0\.cityZh\);/.test(VOICE_SRC), '⑧ 旧数据里的英文地名先换回中文');
    ok(/weatherCache\.city = geo\.cityZh;/.test(VOICE_SRC), '⑧ 反查到中文名后顺手改天气存档，下次先端旧数据也是中文');
    ok(/readWeather\(\{ fresh: manual, geo: opts\.geo === true \}\)/.test(VOICE_SRC), '⑧ 手动点强制刷新，自动轮转仍吃缓存');
  }

  // ⑨ 晚到的地名反查不能把「已经换过的城市」写回去（串城：上海定位 + 广州反查）
  {
    const delay = (ms, val) => new Promise((r) => setTimeout(() => r(val), ms));
    const geocoding = (name) => ({ ok: true, json: () => Promise.resolve({ results: [{ name }] }) });
    const forecast = (temp) => ({
      ok: true,
      json: () => Promise.resolve({
        current: { temperature_2m: temp, relative_humidity_2m: 60, weather_code: 3, wind_speed_10m: 10 },
        daily: { temperature_2m_max: [temp + 3], temperature_2m_min: [temp - 2], weather_code: [3] },
        timezone: 'Asia/Shanghai',
      }),
    });
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        return delay(1, {
          ok: true,
          json: () => Promise.resolve({
            success: true, city: 'Shanghai', region: '', country: 'China',
            country_code: 'CN', latitude: 31.2, longitude: 121.5,
          }),
        });
      }
      if (url.indexOf('geocoding') >= 0) {
        // 广州这趟慢 120 ms，会晚于「重新定位到上海」完成——正是串城现场
        if (url.indexOf('Guangzhou') >= 0) return delay(120, geocoding('广州'));
        return delay(5, geocoding('上海'));
      }
      if (url.indexOf('latitude=31.2') >= 0) return delay(1, forecast(16));
      return delay(1, forecast(21));
    });
    api.setGeo({
      city: 'Guangzhou', region: 'Guangdong', country: 'China', countryCode: 'CN',
      lat: 23.1, lon: 113.2, at: Date.now(),
    });
    api.setCache(null);
    const slow = api.readWeather({ fresh: true });            // 广州这趟：地名 120 ms 后才回
    await WAIT();
    const fast = api.readWeather({ fresh: true, geo: true }); // 10 ms 时重新定位到上海
    await new Promise((r) => setTimeout(r, 220));             // 等广州那趟晚到的反查落地
    slow.catch(() => {});
    fast.catch(() => {});
    const geoNow = JSON.parse(calls.store[GEO_KEY] || '{}');
    const cacheNow = JSON.parse(calls.store[CACHE_KEY] || '{}');
    ok(geoNow.city === 'Shanghai', '⑨ 晚到的广州反查不能把坐标打回广州（实际 ' + geoNow.city + '）');
    ok(cacheNow.city === '上海', '⑨ 天气存档的城市名要来自身份校验过的那座城（实际 ' + cacheNow.city + '）');
    ok(cacheNow.temp === 16, '⑨ 温度必须是上海那份，不能被广州的 21℃ 覆盖（实际 ' + cacheNow.temp + '）');
    ok(/function ownsWeatherGeo\(geo, gen\)/.test(VOICE_SRC), '⑨ 有代次 + 坐标双重校验');
    ok(/if \(!ownsWeatherGeo\(geo, gen\)\) return geo;/.test(VOICE_SRC), '⑨ 地名写回前必须过校验');
    ok(/if \(gen === weatherGen && \(!weatherGeo \|\| sameSpot\(weatherGeo, geo\)\)\) \{/.test(VOICE_SRC), '⑨ 天气写盘前也要比代次和坐标');
  }

  // ⑩ 晚到的旧「定位」请求不能覆盖新坐标（fetchGeo 自己写盘，也要过代次）
  {
    let n = 0;
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        n += 1;
        // 第一次定位先发，但 150 ms 才回来；第二次 10 ms 就回来了
        if (n === 1) return new Promise((r) => setTimeout(() => r(geoData('Guangzhou', 23.1291, 113.2644)), 150));
        return new Promise((r) => setTimeout(() => r(geoData('Shanghai', 31.2304, 121.4737)), 10));
      }
      if (url.indexOf('geocoding') >= 0) {
        return new Promise((r) => setTimeout(() => r({ ok: true, json: () => Promise.resolve({ results: [] }) }), 5));
      }
      return weatherData();
    });
    seedGeo(calls, now - 2 * DAY);
    const slow = api.readWeather({ fresh: true, geo: true });   // 广州这趟：150 ms 才回来
    await WAIT();
    const fast = api.readWeather({ fresh: true, geo: true });   // 10 ms 时已经定位到上海
    await new Promise((r) => setTimeout(r, 260));
    slow.catch(() => {});
    fast.catch(() => {});
    const geoNow = JSON.parse(calls.store[GEO_KEY] || '{}');
    ok(geoNow.city === 'Shanghai', '⑩ 晚到的旧定位不能把坐标打回广州（实际 ' + geoNow.city + '）');
    ok(/if \(gen !== geoGen\) return null;/.test(VOICE_SRC), '⑩ 失效定位明确取消，不交出旧坐标');
  }

  // ⑪ 当前城市的反查，不能给「旧城那份预报」改归属
  {
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        return new Promise((r) => setTimeout(() => r(geoData('Shanghai', 31.2304, 121.4737)), 1));
      }
      if (url.indexOf('geocoding') >= 0) {
        return new Promise((r) => setTimeout(() => r({ ok: true, json: () => Promise.resolve({ results: [{ name: '上海' }] }) }), 5));
      }
      return { ok: false, status: 500, json: () => Promise.resolve({}) }; // 上海这次预报一直失败
    });
    seedGeo(calls, now); // 坐标存档：广州
    const oldCache = {
      at: now - 10 * 60 * 1000, temp: 21, code: 3, kind: 'over', city: '广州',
      humidity: 66, wind: 12, tmin: 17, tmax: 25, lat: 23.1291, lon: 113.2644, tz: 'Asia/Shanghai',
    };
    calls.store[CACHE_KEY] = JSON.stringify(oldCache);
    api.setCache(oldCache);
    const res = await api.readWeather({ fresh: true, geo: true });
    ok(res && res.stale === true, '⑪ 上海预报失败要回退旧数据');
    ok(res.city === '广州', '⑪ 旧预报留着自己那座城的名字（实际 ' + res.city + '）');
    ok(res.temp === 21, '⑪ 广州的 21℃ 不能被当成上海的（实际 ' + res.temp + '）');
    const cacheNow = JSON.parse(calls.store[CACHE_KEY] || '{}');
    ok(cacheNow.city === '广州', '⑪ 反查不能改旧预报的归属（实际 ' + cacheNow.city + '）');
    ok(/sameSpot\(weatherCache, geo\)/.test(VOICE_SRC), '⑪ 改天气存档的城市名要先确认同一处');
  }

  // ⑫ 旧存档（没记坐标）不能拿当前城市的译名去贴它的首条气泡
  {
    const { api } = build(() => Promise.reject(new Error('offline')));
    ok(api.sameCityName('Guangzhou', 'guangzhou') === true, '⑫ 原文城市名一致（忽略大小写）才算同城');
    ok(api.sameCityName('广州', 'Shanghai') === false, '⑫ 广州 ≠ 上海，不能拿上海的译名去贴');
    ok(api.sameCityName('', '') === false, '⑫ 空名不算同城');
    ok(/var mayRename = cacheHasSpot/.test(VOICE_SRC), '⑫ 首条气泡改名要先判归属');
    ok(/sameCityName\(snap\.city, g0 && g0\.city\)/.test(VOICE_SRC), '⑫ 没坐标的旧存档按原文城市名比对');
  }

  // ⑬ 同坐标的开机预热反查，不能把磁盘上的定位时间（at）退回旧值
  {
    const { api, calls } = build((url) => {
      if (url.indexOf('geocoding') >= 0) {
        return new Promise((r) => setTimeout(() => r({ ok: true, json: () => Promise.resolve({ results: [{ name: '广州' }] }) }), 120));
      }
      return Promise.reject(new Error('unexpected ' + url));
    });
    seedGeo(calls, now - 60 * 1000);            // 旧记录：at 是一分钟前
    const oldGeo = api.savedGeo();               // 预热时拿到的那份对象
    // 期间有一次新定位，坐标一样但 at 更新
    api.setGeo({ city: 'Guangzhou', lat: 23.1291, lon: 113.2644, countryCode: 'CN', at: now });
    await api.localizeCity(oldGeo, undefined);   // 晚到的反查（不传代次：只比坐标）
    const disk = JSON.parse(calls.store[GEO_KEY] || '{}');
    ok(disk.cityZh === '广州', '⑬ 译名要补进存档');
    ok(disk.at === now, '⑬ 定位时间不能被旧对象整份写回（实际 ' + disk.at + '，期望 ' + now + '）');
    ok(/var curGeo = savedGeo\(\)/.test(VOICE_SRC), '⑬ 写回要合并到当前坐标记录');
  }

  // ⑭ 展示代次：写盘有 weatherGen 守着，但「说出口」是另一条路——
  //    晚到的旧结果不许再更新气泡、不许延迟揭晓、也不许念它那座城的台词。
  {
    const { api } = build((url) => Promise.reject(new Error('unexpected ' + url)));
    const first = api.bumpWeatherDisplay();
    const second = api.bumpWeatherDisplay();
    ok(first !== second, '⑭ 每次领到的展示号都不一样');
    ok(api.weatherDisplayOwned(second), '⑭ 最新那次仍然有效');
    ok(!api.weatherDisplayOwned(first), '⑭ 被顶掉的那次不许再开口');
  }
  {
    const start = VOICE_SRC.indexOf('  function speakWeather(opts) {');
    const end = VOICE_SRC.indexOf('  function buildWeatherBranch() {', start);
    ok(start >= 0 && end > start, '⑭ 能切出 speakWeather');
    const body = VOICE_SRC.slice(start, end);
    ok(/var myShow = bumpWeatherDisplay\(\);/.test(body), '⑭ 播报开头要领展示号');
    ok(/if \(!weatherDisplayOwned\(myShow\)\) return w;/.test(body), '⑭ 回包一到要先认号');
    ok(/if \(!weatherDisplayOwned\(myShow\)\) return;\n {14}var rest = bridgeMinMs/.test(body), '⑭ 延迟揭晓要认号');
    ok(body.includes("playLine(line, true, function () { return weatherDisplayOwned(myShow); }, manual ? 'after-current' : undefined);"), '⑭ 念台词时把展示号和手动排队方式交给队列');
    ok(/if \(!weatherDisplayOwned\(myShow\)\) return w;\n {10}\/\* 这句要排进语音队列/.test(body), '⑭ 排队前再认一次号');
    ok(/if \(!weatherDisplayOwned\(myShow\)\) return null;/.test(body), '⑭ 失败分支也要认号');
    ok(/bumpWeatherDisplay\(\);\n {6}readWeather\(\{ fresh: true, geo: true \}\)/.test(VOICE_SRC), '⑭ 面板「重新定位」要领号');
    ok(/var relocateShow = bumpWeatherDisplay\(\);\n {14}var rl = normLang/.test(VOICE_SRC), '⑭ 右键「重新定位」要领号');
    ok(/if \(force === 'geo'\) bumpWeatherDisplay\(\);/.test(VOICE_SRC), '⑭ 天气接口的 geo 模式要领号');
  }


  // ⑮ 完整链路：真实 speakWeather + 真实取数，走假时钟与假 fetch
  {
    // ⑫ 的端到端：无坐标的广州旧档，当前定位已换成上海
    const h = buildPres({ city: 'Shanghai', cached: { city: '广州', temp: 21 } });
    const speech = h.api.speakWeather({ manual: true });
    ok(h.bubbles[0] === '广州 / 21℃', '⑮ 首条仍说广州的 21℃（实际 ' + h.bubbles[0] + '）');
    await PRES_FLUSH();
    await h.clock.advance(5000);
    await speech;
    ok(h.bubbles[h.bubbles.length - 1] === '上海 / 16℃', '⑮ 新数据到了才切到当前城市（实际 ' + h.bubbles[h.bubbles.length - 1] + '）');
    ok(h.spoken.length === 1 && h.spoken[0] === '上海 / 16℃', '⑮ 念的也是新数据');
  }
  {
    // ⑭ 旧回包晚到：上海定位与预报都完成之后，才放回广州那份
    const h = buildPres({ holdGuangzhou: true });
    const speech = h.api.speakWeather({ manual: true });
    ok(h.api.speakWeather({ manual: true }) === speech, '⑮ 进行中再点一次共用同一趟，不重复开口');
    await h.oldStarted;
    h.api.bumpWeatherDisplay();                 // 与「重新定位」同一条路
    const located = await h.api.locate(true);
    ok(located.city === 'Shanghai', '⑮ 定位确实换到上海');
    await h.api.readWeather({ fresh: true, geo: false });
    const before = [...h.bubbles];
    h.releaseOld();
    await PRES_FLUSH();
    await h.clock.advance(5000);
    await speech;
    const saved = h.storedWeather();
    ok(saved.city === '上海' && saved.temp === 16, '⑮ 存档保持上海 16℃（实际 ' + saved.city + ' / ' + saved.temp + '）');
    ok(h.bubbles.join('|') === before.join('|'), '⑮ 旧回包不许再改气泡');
    ok(h.spoken.length === 0, '⑮ 旧回包不许再念台词');
  }
  {
    // ⑭ 桥接句已经出现，随后被顶掉：延迟揭晓与音频都不许再执行
    const config = { cached: { ...PRES_PLACES.Guangzhou, temp: 15 }, bridge: true };
    const normal = buildPres(config);
    const normalSpeech = normal.api.speakWeather({ manual: true });
    await PRES_FLUSH();
    ok(normal.bubbles.length === 2, '⑮ 旧数据 + 桥接句，一共两句（实际 ' + normal.bubbles.length + '）');
    await normal.clock.advance(1999);
    ok(normal.bubbles.at(-1) === '唔……让我再看一眼。' && normal.durations.at(-1) === 6000, '⑮ 过渡气泡停留至少 2 秒，最长 6 秒');
    await normal.clock.advance(1);
    ok(normal.bubbles.at(-1) === '广州 / 21℃', '⑮ 两秒后揭晓');
    await normal.clock.advance(3000);
    await normalSpeech;
    ok(normal.spoken.length === 1, '⑮ 没被顶掉时台词照常念');

    const h = buildPres(config);
    const speech = h.api.speakWeather({ manual: true });
    await PRES_FLUSH();
    const before = [...h.bubbles];
    h.api.bumpWeatherDisplay();
    await h.clock.advance(5000);
    await speech;
    ok(h.bubbles.join('|') === before.join('|'), '⑮ 被顶掉后不再揭晓');
    ok(h.spoken.length === 0, '⑮ 被顶掉后不再念台词');
  }

  // ⑯ 修复回归：旧展示号的 pending 不再吞掉新播报；写盘要核对坐标；右键重定位开口前验号
  {
    const h = buildPres({ holdGuangzhou: true });
    const first = h.api.speakWeather({ manual: true });
    await h.oldStarted;
    h.api.bumpWeatherDisplay();                 // 用户重新定位，旧播报的号被顶掉
    const located = await h.api.locate(true);   // 重定位同时把坐标换到上海
    ok(located.city === 'Shanghai', '⑯ 新播报前定位已换到上海');
    const second = h.api.speakWeather({ manual: true });
    ok(second !== first, '⑯ 旧展示号的 pending 不再合并新播报');
    h.releaseOld();
    await PRES_FLUSH();
    await h.clock.advance(5000);
    await first;
    await second;
    ok(h.bubbles.join('|').indexOf('上海 / 16℃') >= 0, '⑯ 新播报照常开口（' + h.bubbles.join('|') + '）');
  }
  {
    const h = buildPres({ holdGuangzhou: true });
    const p = h.api.readWeather({ fresh: true });      // 用存档的广州坐标取数，预报挂住
    await h.oldStarted;
    const located = await h.api.locate(true);          // 右键重定位：坐标换上海，取数代次没变
    ok(located.city === 'Shanghai', '⑯ 定位确实换到上海');
    h.releaseOld();
    await p;
    let wrote = null;
    try { wrote = h.storedWeather(); } catch (e) { wrote = null; }
    ok(!wrote || wrote.city !== '广州', '⑯ 旧坐标的预报不许写成新鲜缓存（实际 ' + (wrote && wrote.city) + '）');
  }
  ok(/if \(!weatherDisplayOwned\(relocateShow\)\) return;\n {16}showBubble\(weatherLocText\(/.test(VOICE_SRC), '⑯ 重定位成功开口前验号');
  ok(/if \(!weatherDisplayOwned\(relocateShow\)\) return;\n {16}showBubble\(weatherFailText\(\)/.test(VOICE_SRC), '⑯ 重定位失败开口前也验号');
  ok(/if \(gen === weatherGen && \(!weatherGeo \|\| sameSpot\(weatherGeo, geo\)\)\)/.test(VOICE_SRC), '⑯ 写盘同时核对坐标');

  // ⑲ 合流资格：右键重新定位领了新定位代次后，旧请求不再被后台刷新搭上
  {
    let geoCalls = 0;
    let releaseGeo = null;
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        geoCalls += 1;
        if (geoCalls === 1) {
          return new Promise((resolve) => {
            releaseGeo = () => resolve(geoData('Guangzhou', 23.1291, 113.2644));
          });
        }
        return new Promise((resolve) => setTimeout(() => resolve(geoData('Shanghai', 31.2304, 121.4737)), 10));
      }
      return Promise.resolve(weatherData());
    });
    seedGeo(calls, Date.now());                      // 存档坐标仍新鲜：普通刷新不会自己起网络
    const forced = api.readWeather({ fresh: true, geo: true });  // 面板 A 正在强制定位
    await WAIT();
    const bg1 = api.readWeather({ fresh: true });    // 后台刷新：应当搭上 A
    ok(bg1 === forced, '⑲ 手动定位在飞时后台刷新搭同一趟');
    const located = await api.locate(true);          // 右键 B：领新的定位代次
    ok(located.city === 'Shanghai', '⑲ 右键定位到上海');
    const bg2 = api.readWeather({ fresh: true });    // 不能再搭已失效的 A
    ok(bg2 !== forced, '⑲ 右键换代后旧请求失去合流资格');
    releaseGeo();
    const w1 = await forced;
    const w2 = await bg2;
    ok(Math.abs(w1.lat - 23.1291) < 0.01, '⑲ 旧请求仍按自己的广州坐标收尾（' + w1.lat + '）');
    ok(Math.abs(w2.lat - 31.2304) < 0.01, '⑲ 新请求拿的是上海（' + w2.lat + '）');
  }
  ok(/weatherInflightGeo === geoGen/.test(VOICE_SRC), '⑲ 合流要核对定位代次');

  // ⑳ 同轮定位的在途预报：右键预热复用后台那趟，不另发一趟上海
  {
    const geos = [];
    const weathers = [];
    let weatherCalls = 0;
    const { api } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        return new Promise((resolve) => { geos.push(() => resolve(geoData('Shanghai', 31.2304, 121.4737))); });
      }
      if (url.indexOf('geocoding') >= 0) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [] }) });
      }
      weatherCalls += 1;
      return new Promise((resolve) => { weathers.push(() => resolve(weatherData())); });
    });
    const forced = api.locate(true);              // 右键：正在等 IP
    const bg = api.readWeather({ fresh: true });  // 旧数据重试：搭上这趟定位，先起一趟预报
    await WAIT();
    geos.forEach((f) => f());
    await WAIT();
    await WAIT();
    const prewarm = api.readWeather({ fresh: true }); // 右键拿到坐标后的预热
    prewarm.catch(function () {});               // 变异版本会另起一趟并超时：先挂住拒绝，别让进程崩掉
    ok(prewarm === bg, '⑳ 同轮预热复用后台那趟预报');
    ok(weatherCalls === 1, '⑳ 只发一趟上海预报（' + weatherCalls + '）');
    // 让所有在途请求都收尾：变异版本里会另起一趟，别把 Promise 挂成未结算
    geos.forEach((f) => f());
    weathers.forEach((f) => f());
    const w = await bg;
    ok(Math.abs(w.lat - 31.2304) < 0.01, '⑳ 复用那趟按上海收尾（' + w.lat + '）');
    await prewarm.catch(function () {});
    await forced.catch(function () {});
  }
  ok(/!inflightSpot && weatherInflightForced\) return weatherInflight;/.test(VOICE_SRC), '⑳ 强制定位在途时仍可复用');

  // ㉑ 旧坐标在途 + IP 已换城：用户点「今天的天气」不搭旧城预报
  {
    let releaseIp = null;
    const lats = [];
    const weatherWait = [];
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        return new Promise((resolve) => { releaseIp = () => resolve(geoData('Shanghai', 31.2304, 121.4737)); });
      }
      if (url.indexOf('geocoding') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [] }) });
      const m = /latitude=([0-9.]+)/.exec(url);
      lats.push(m ? Number(m[1]) : 0);
      return new Promise((resolve) => { weatherWait.push(() => resolve(weatherData())); });
    });
    seedGeo(calls, Date.now() - 30 * DAY);      // 广州旧坐标过期：先按旧坐标查，同时后台换 IP
    const bg = api.readWeather({ fresh: true }); // 后台刷新：拿广州坐标起了一趟
    await WAIT();
    releaseIp();                                 // IP 回上海并写盘
    await WAIT();
    await WAIT();
    const click = api.readWeather({ fresh: true }); // 用户点「今天的天气」
    ok(click !== bg, '㉑ 换城后不搭旧城在途预报');
    await WAIT();
    await WAIT();
    weatherWait.forEach((f) => f());
    const w = await click;
    ok(Math.abs(w.lat - 31.2304) < 0.01, '㉑ 手动取数走上海（' + w.lat + '）');
    ok(lats.length === 2 && Math.abs(lats[0] - 23.1291) < 0.01 && Math.abs(lats[1] - 31.2304) < 0.01,
      '㉑ 旧城一趟、新城一趟（' + lats.join(',') + '）');
    await bg.catch(function () {});
  }
  ok(/sameSpot\(inflightSpot, landedSpot\)/.test(VOICE_SRC), '㉑ 合流要核对已落地坐标');

  // ㉒ 强制定位等 IP 期间，两次普通刷新搭同一趟，不发两趟上海
  {
    let releaseIp = null;
    let weatherCalls = 0;
    const weathers = [];
    const { api } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        return new Promise((resolve) => { releaseIp = () => resolve(geoData('Shanghai', 31.2304, 121.4737)); });
      }
      if (url.indexOf('geocoding') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [] }) });
      weatherCalls += 1;
      return new Promise((resolve) => { weathers.push(() => resolve(weatherData())); });
    });
    const forced = api.locate(true);
    const r1 = api.readWeather({ fresh: true });
    await WAIT();
    const r2 = api.readWeather({ fresh: true });
    ok(r1 === r2, '㉒ 两次普通刷新搭同一趟强制定位');
    releaseIp();
    await WAIT();
    await WAIT();
    ok(weatherCalls === 1, '㉒ 只发一趟上海预报（' + weatherCalls + '）');
    weathers.forEach((f) => f());
    const [w1, w2] = await Promise.all([r1, r2]);
    ok(Math.abs(w1.lat - 31.2304) < 0.01 && w1.lat === w2.lat, '㉒ 两次拿到同一份上海预报');
    await forced.catch(function () {});
  }

  // ㉓ 新强制定位接管在途请求时，旧请求的坐标不能留给它
  {
    let ipCalls = 0;
    const ips = [];
    const weathers = [];
    const lats = [];
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        ipCalls += 1;
        if (ipCalls === 1) return Promise.resolve(geoData('Shanghai', 31.2304, 121.4737));
        return new Promise((resolve) => { ips.push(() => resolve(geoData('Shanghai', 31.2304, 121.4737))); });
      }
      if (url.indexOf('geocoding') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [] }) });
      const m = /latitude=([0-9.]+)/.exec(url);
      lats.push(m ? Number(m[1]) : 0);
      return new Promise((resolve) => { weathers.push(() => resolve(weatherData())); });
    });
    seedGeo(calls, Date.now() - 30 * DAY);   // 广州旧坐标过期：先用它查，同时自动换 IP
    const bg = api.readWeather({ fresh: true });
    await WAIT();
    await WAIT();                            // 自动换城：坐标已是上海，广州预报在途
    const forced = api.readWeather({ fresh: true, geo: true }); // 新强制定位接管槽位
    const normal = api.readWeather({ fresh: true });            // 普通刷新不该因旧坐标另起第三趟
    ok(normal === forced, '㉓ 接管后普通刷新搭新强制定位');
    ips.forEach((f) => f());
    await WAIT();
    await WAIT();
    weathers.forEach((f) => f());
    await Promise.all([bg.catch(function () {}), forced, normal]);
    ok(weathers.length === 2, '㉓ 只发广州、上海两趟（' + weathers.length + '）');
    const stored = JSON.parse(calls.store[api.K.cache]);
    ok(stored && Math.abs(stored.lat - 31.2304) < 0.01, '㉓ 缓存落在上海（' + (stored && stored.lat) + '）');
  }
  ok(/weatherInflightSpot = null;/.test(VOICE_SRC), '㉓ 登记新请求时清空旧坐标');

  // ⑰ 修复回归：失效定位取消、手动定位期间普通刷新复用同一趟、内存坐标参与写回校验
  {
    let n = 0;
    const { api } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        n += 1;
        if (n === 1) return new Promise((r) => setTimeout(() => r(geoData('Guangzhou', 23.1291, 113.2644)), 60));
        return new Promise((r) => setTimeout(() => r(geoData('Shanghai', 31.2304, 121.4737)), 10));
      }
      return weatherData();
    });
    const slow = api.locate(true);                 // 冷启动：没有旧坐标可退
    await WAIT();
    const fast = await api.locate(true);
    ok(fast.city === 'Shanghai', '⑰ 后点的定位拿上海');
    let cancelled = false;
    try { await slow; } catch (e) { cancelled = true; }
    ok(cancelled, '⑰ 冷启动时失效定位明确取消，不把自己的坐标当结果交出去');
  }
  {
    let geoCalls = 0;
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) {
        geoCalls += 1;
        return new Promise((r) => setTimeout(() => r(geoData('Shanghai', 31.2304, 121.4737)), 40));
      }
      if (url.indexOf('geocoding') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [] }) });
      return weatherData();
    });
    seedGeo(calls, now - 30 * DAY);                // 旧坐标过期：普通刷新本来会拿它另起一趟
    const forced = api.locate(true);
    const normal = api.locate(false);
    ok(geoCalls === 1, '⑰ 强制定位期间普通刷新复用它，不再另发（实际 ' + geoCalls + '）');
    const pair = await Promise.all([forced, normal]);
    ok(pair[0].city === 'Shanghai' && pair[1].city === 'Shanghai', '⑰ 普通刷新拿到手动定位的新坐标');
  }
  {
    const gz = { city: 'Guangzhou', countryCode: 'CN', lat: 23.1291, lon: 113.2644 };
    const { api, calls } = build((url) => {
      if (url.indexOf('geocoding') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [{ name: '广州' }] }) });
      return weatherData();
    });
    api.setGeo({ city: 'Shanghai', lat: 31.2304, lon: 121.4737 });
    await api.localizeCity(gz);
    ok(calls.store[api.K.geo] === undefined, '⑰ 内存坐标已换城时，旧坐标的反查不许写盘');
  }

  // ⑱ 修复回归：后台刷新搭上正在进行的强制定位；过期反查不许先改内存译名
  {
    let releaseWeather = null;
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
      if (url.indexOf('geocoding') >= 0) return Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [] }) });
      if (releaseWeather === null) return new Promise((r) => { releaseWeather = () => r(weatherData()); });
      return Promise.resolve(weatherData());
    });
    const forced = api.readWeather({ fresh: true, geo: true });
    await WAIT();
    const bg = api.readWeather({ fresh: true });
    ok(bg === forced, '⑱ 后台刷新搭上正在进行的强制定位，不另起一代');
    releaseWeather();
    const pair = await Promise.all([forced, bg]);
    ok(pair[0] && pair[1] && pair[0].city === pair[1].city, '⑱ 两趟拿到同一份结果');
    ok(calls.urls.filter((u) => u.url.indexOf('api.open-meteo') >= 0 && u.url.indexOf('geocoding') < 0).length === 1, '⑱ 只发一次天气请求');
  }
  {
    const gz = { city: 'Guangzhou', countryCode: 'CN', lat: 23.1291, lon: 113.2644 };
    const { api } = build((url) => url.indexOf('geocoding') >= 0
      ? Promise.resolve({ ok: true, json: () => Promise.resolve({ results: [{ name: '广州' }] }) })
      : weatherData());
    api.setGeo({ city: 'Shanghai', lat: 31.2304, lon: 121.4737 });
    await api.localizeCity(gz, 0);
    ok(gz.cityZh === undefined, '⑱ 过期反查不许先改内存译名（实际 ' + gz.cityZh + '）');
    ok(/if \(!ownsWeatherGeo\(geo, gen\)\) return geo;\n        geo\.cityZh = String\(hit\.name\);/.test(VOICE_SRC), '⑱ 反查写入顺序：先验归属再改译名');
  }

  deadline.disarm();
  require('./_done.cjs')(passed, fails.length);
  if (fails.length) {
    for (const f of fails) console.log('  ✗ ' + f);
    console.log('[1.2.7-weather] ' + passed + '/' + (passed + fails.length) + ' 通过');
    process.exitCode = 1;
  } else {
    console.log('[1.2.7-weather] ' + passed + '/' + passed + ' 通过');
  }
})();
