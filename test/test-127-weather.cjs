// 1.2.7 · 天气链路：
// ① 手里的旧坐标过期了也先拿来用，不要每次点击都现场问 ipwho.is；
// ② 「重新定位」失败时退回旧坐标，不再让整句天气跟着塌；
// ③ 中文地名（geocoding）不挡天气请求：两边并行，地名最多再等 1.5s；
// ④ 手动点「今天的天气」先把手里那份端上气泡（带「哪一天的几点」），网络回来再换。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VOICE_SRC = fs.readFileSync(path.join(ROOT, 'runtime/electron-helper/voice/voice.js'), 'utf8');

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

function build(fetchImpl) {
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
    'window', 'normLang', 'subLang', 'bank', 'fetch', 'AbortController', 'setTimeout', 'clearTimeout',
    REGION + '\nreturn { locate, readWeather, savedGeo, geoFresh, localizeCityWithin, localizeCity, sameCityName,' +
      ' K: { geo: WEATHER_GEO_KEY, cache: WEATHER_CACHE_KEY, ttl: WEATHER_TTL_MS, geoTTL: WEATHER_GEO_TTL_MS },' +
      ' setGeo: function (g) { weatherGeo = g; }, setCache: function (c) { weatherCache = c; } };',
  );
  const api = make(
    window,
    (v) => v || 'zh',
    'zh',
    { menu: [] },
    (url) => { calls.urls.push({ url, at: Date.now() }); return fetchImpl(url); },
    FakeAbortController,
    setTimeout,
    clearTimeout,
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

(async function run() {
  const now = Date.now();

  // ① 旧坐标过期：照样先拿来用，别现场问 ipwho.is 再等一遍
  {
    const { api, calls } = build(() => new Promise(() => { /* 永不返回：走网络就会挂住 */ }));
    seedGeo(calls, now - 30 * DAY);
    const geo = await api.locate(false);
    ok(geo && geo.city === 'Guangzhou', '① 过期坐标仍然能用');
    ok(geo.at === now - 30 * DAY, '① 用的是存档里那份，不是新问来的');
    ok(api.geoFresh(geo) === false, '① 过期判定要准（24h）');
    ok(calls.store[GEO_KEY].indexOf('Guangzhou') >= 0, '① 存档没有被清掉');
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
    const slowCity = new Promise((resolve) => setTimeout(() => resolve(cityData()), 4000));
    const { api, calls } = build((url) => {
      if (url.indexOf('ipwho.is') >= 0) return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
      if (url.indexOf('geocoding-api') >= 0) return slowCity;
      return Promise.resolve(weatherData());
    });
    const t0 = Date.now();
    const w = await api.readWeather({ fresh: true });
    const ms = Date.now() - t0;
    const weatherTry = calls.urls.find((u) => u.url.indexOf('open-meteo.com/v1/forecast') >= 0);
    const cityTry = calls.urls.find((u) => u.url.indexOf('geocoding-api') >= 0);
    ok(!!w && w.temp === 21, '④ 数据拿到了');
    ok(ms < 2800, '④ 地名卡住时最多等 2.5s 就走（实测 ' + ms + 'ms）');
    ok(!!weatherTry && !!cityTry && Math.abs(weatherTry.at - cityTry.at) < 200, '④ 两个请求是并行发出的');
    ok(w.city === 'Guangzhou', '④ 地名没等到就先用英文名播出去');
    slowCity.catch(() => {});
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
    const { api, calls } = build((url) => {
      if (url.indexOf('geocoding-api') >= 0) return new Promise((r) => setTimeout(() => r(cityData()), 600));
      return Promise.resolve(geoData('Guangzhou', 23.1291, 113.2644));
    });
    calls.store[GEO_KEY] = JSON.stringify({ city: 'Guangzhou', lat: 23.1291, lon: 113.2644, countryCode: 'CN', at: now });
    const geo = await api.localizeCityWithin({ city: 'Guangzhou', lat: 23.1291, lon: 113.2644, countryCode: 'CN' }, 100);
    ok(geo && !geo.cityZh, '⑤.6 超时先按英文名走');
    await new Promise((r) => setTimeout(r, 900));
    ok(String(calls.store[GEO_KEY] || '').indexOf('广州') >= 0, '⑤.6 后台问到了要落进缓存，下次直接中文');
  }

  // ⑥ 20 分钟内：直接给缓存，不再动网络
  {
    const { api, calls } = build(() => new Promise(() => { /* 不该被调用 */ }));
    api.setCache({ at: now - 3 * 60 * 1000, temp: 19, tmin: 17, tmax: 25, kind: 'over', city: '广州', code: 3 });
    const w = await api.readWeather({ fresh: false });
    ok(w && w.temp === 19, '⑥ 缓存命中要立刻返回');
    ok(calls.urls.length === 0, '⑥ 缓存命中不该发请求');
    const forced = api.readWeather({ fresh: true });
    await WAIT();
    ok(calls.urls.length > 0, '⑥ fresh:true 才真的去问网络');
    forced.catch(() => {});
  }

  // ⑦ 手动点的入口都要带 manual:true（面板 / 菜单 / helper 命令）
  {
    const hits = VOICE_SRC.split('speakWeather({ geo: !weatherGeo, manual: true })').length - 1;
    ok(hits === 2, '⑦ 面板与右键菜单都走手动模式（实际 ' + hits + ' 处）');
    ok(/speakWeather\(\{ geo: force === 'geo', manual: true \}\)/.test(VOICE_SRC), '⑦ helper 命令 weather 也走手动模式');
  }

  // ⑧ 手动模式：先端旧数据、网络回来再换，且不再插「云有点厚」
  {
    ok(/var manual = opts\.manual === true;/.test(VOICE_SRC), '⑧ speakWeather 认 manual');
    ok(/earlyText = weatherSummary\(snap\);/.test(VOICE_SRC), '⑧ 先把手里的那份算成一句');
    ok(/snap\.stale = Date\.now\(\) - \(Number\(snap\.at\) \|\| 0\) >= 5 \* 60 \* 1000;/.test(VOICE_SRC), '⑧ 旧数据要标成 stale');
    ok(/var reassure = earlyText \? null : setTimeout/.test(VOICE_SRC), '⑧ 已经有旧数据就不再插中间态');
    ok(/if \(summary !== earlyText\) \{/.test(VOICE_SRC), '⑧ 新旧一样就别重复刷气泡');
    ok(/if \(earlyText && retractBubble\(\)\) \{/.test(VOICE_SRC), '⑧ 换新的先收回旧气泡，不原地换字');
    ok(/function retractBubble\(\)/.test(VOICE_SRC), '⑧ 有收气泡的小工具');
    ok(/唔……让我再看一眼。/.test(VOICE_SRC), '⑧ 收起来之前先垫一句过渡（不静默换字）');
    ok(/var bridgeMinMs = 2000;/.test(VOICE_SRC), '⑧ 过渡句至少留 2 秒读完（不能闪一下就没）');
    ok(/var bridgeMaxMs = 6000;/.test(VOICE_SRC), '⑧ 数据迟迟不回时过渡句也一直挂着');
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
    ok(/if \(gen === weatherGen\) \{/.test(VOICE_SRC), '⑨ 天气写盘前也要比代次');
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
    ok(/if \(gen !== geoGen\) return savedGeo\(\) \|\| geo;/.test(VOICE_SRC), '⑩ 定位写回要过代次校验');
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

  if (fails.length) {
    for (const f of fails) console.log('  ✗ ' + f);
    console.log('[1.2.7-weather] ' + passed + '/' + (passed + fails.length) + ' 通过');
    process.exitCode = 1;
  } else {
    console.log('[1.2.7-weather] ' + passed + '/' + passed + ' 通过');
  }
})();
