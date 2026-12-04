// 网页天气：定位代次（谁有权写缓存）+ 展示代次（谁有权说出口），以及选句避重的稳定键
// 切出源码当场跑，不只看长相：假 localStorage + 可控 fetch，把「慢回包」真排一遍
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const deadline = require('./_deadline.cjs');
const client = read('lib/client.js');

const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// ---------- 1. 选句避重：键随索引重载不变 ----------
const keyStart = client.indexOf('const webLineText = (line, lang) => {');
const keyEnd = client.indexOf('const webWeatherSummary = (w, lang) => {');
check('能切出选句与避重实现', keyStart >= 0 && keyEnd > keyStart, `${keyStart}/${keyEnd}`);
const pickSrc = client.slice(keyStart, keyEnd);
const pickFn = new Function('webMenuMap', 'WEB_SCENE_POOLS',
	pickSrc + '\nreturn { webLineKey, webPickLine };')(() => new Map(), { musing: [] });

const mkLine = (n, zh) => ({ t: { zh }, f: { zh: 'zh/' + n, ja: 'ja/' + n, en: 'en/' + n } });
const lineA = mkLine('03.ogg', '一');
const lineB = mkLine('04.ogg', '二');
const lineC = mkLine('05.ogg', '三');

check('键只取 basename，不带语言目录', pickFn.webLineKey(lineA) === 'n:03.ogg', pickFn.webLineKey(lineA));
check('三语同名不同目录仍是同一句',
	pickFn.webLineKey({ f: { ja: 'ja/03.ogg' } }) === pickFn.webLineKey({ f: { en: 'en/03.ogg' } }));
const reparsed = JSON.parse(JSON.stringify(lineA));
check('索引重载（对象换新）后键不变', pickFn.webLineKey(reparsed) === pickFn.webLineKey(lineA));
check('不同台词键不同', pickFn.webLineKey(lineA) !== pickFn.webLineKey(lineB));

const idx = { lines: [lineA, lineB, lineC] };
const prefs = { voiceLang: 'zh' };
let sawExcluded = false;
for (let i = 0; i < 40; i += 1) {
	const pick = pickFn.webPickLine(idx, prefs, 'musing', null, [pickFn.webLineKey(lineA)]);
	if (!pick || pick === lineA) { sawExcluded = true; break; }
}
check('键命中后不会再抽到同一句', sawExcluded === false);

let sawLegacy = false;
for (let i = 0; i < 40; i += 1) {
	const pick = pickFn.webPickLine(idx, prefs, 'musing', null, [lineA]);
	if (!pick || pick === lineA) { sawLegacy = true; break; }
}
check('旧会话里存的对象仍然被认出来', sawLegacy === false);

// ---------- 2. 定位代次：写盘验号 ----------
const geoStart = client.indexOf('const WEB_GEO_KEY = ');
const geoEnd = client.indexOf('/** 余额气泡', geoStart);
check('能切出取天气实现', geoStart >= 0 && geoEnd > geoStart, `${geoStart}/${geoEnd}`);
const geoSrc = client.slice(geoStart, geoEnd);

const GEO_KEY = 'columbina-voice-geo-web-v1';
const store = new Map();
let storeThrow = false;
const fakeLS = {
	getItem: (k) => (store.has(k) ? store.get(k) : null),
	setItem: (k, v) => {
		if (storeThrow) throw new Error('quota');
		store.set(k, String(v));
	},
	removeItem: (k) => store.delete(k)
};

let ipQueue = [];
let wxQueue = [];
let geoQueue = [];
let ipCalls = 0;
const fetchStub = (url) => {
	if (url.indexOf('ipwho.is') >= 0) {
		ipCalls += 1;
		const next = ipQueue.shift();
		if (!next) throw new Error('不该发 IP 请求');
		return next();
	}
	if (url.indexOf('geocoding-api') >= 0) {
		const next = geoQueue.shift();
		if (!next) return Promise.resolve({ json: async () => ({ results: [] }) });
		return next();
	}
	if (url.indexOf('open-meteo.com') >= 0) {
		const next = wxQueue.shift();
		if (!next) throw new Error('不该发天气请求');
		return next();
	}
	return Promise.reject(new Error('unexpected url ' + url));
};
/* 假时钟：会话坐标的六小时有效期要能推进着测（6.2sol 第八批复核 3），切片里的 Date.now() 都走它 */
let fakeNow = Date.now();
const FakeDate = { now: () => fakeNow };
const geoFn = new Function('fetch', 'localStorage', 'webKindOf', 'Date', geoSrc +
	'\nreturn { webFetchWeather, readWebGeo, saveWebGeo, bumpWebGeoGen, bumpWebWeatherShow, ownsWebGeo, ownsWebWeatherShow, __resetSession: () => { webGeoSession = null; }, __getSession: () => webGeoSession };')(fetchStub, fakeLS, () => 'clear', FakeDate);

const deferred = () => {
	let resolve;
	const p = new Promise((r) => { resolve = r; });
	return { p, resolve };
};
const ipOk = (city, lat) => () => Promise.resolve({
	json: async () => ({ success: true, city, region: '', country_code: 'CN', latitude: lat || 1, longitude: 2 })
});
const wxOk = (temp) => () => Promise.resolve({
	json: async () => ({
		current: { temperature_2m: temp, weather_code: 0 },
		daily: { temperature_2m_min: [temp - 5], temperature_2m_max: [temp + 5] }
	})
});

(async function run() {
	try {
		geoFn.__resetSession();
		deadline.arm(20000, 'web-geo-gen 用例（有 Promise 没结算）');

		// 2.1 代次语义：只有最后一位能写、能说
		geoFn.__resetSession(); const g1 = geoFn.bumpWebGeoGen();
		check('领号后当前号有效', geoFn.ownsWebGeo(g1) === true);
		geoFn.__resetSession(); const g2 = geoFn.bumpWebGeoGen();
		check('后一号出现后旧号失效', geoFn.ownsWebGeo(g1) === false && geoFn.ownsWebGeo(g2) === true);
		check('没带号的调用不再放行（严格比号，普通请求也钉号）',
			geoFn.ownsWebGeo(undefined) === false && geoFn.ownsWebGeo(null) === false);
		const s1 = geoFn.bumpWebWeatherShow();
		geoFn.bumpWebWeatherShow();
		check('展示号同样只有最后一位能说话', geoFn.ownsWebWeatherShow(s1) === false);

		// 2.2 缓存命中时不问 IP
		geoFn.saveWebGeo({ city: '杭州', countryCode: 'CN', lat: 30, lon: 120, at: Date.now() });
		wxQueue.push(wxOk(21));
		const cached = await geoFn.webFetchWeather('zh', false, geoFn.bumpWebGeoGen());
		check('缓存命中直接返回、不追加 IP 请求', !!cached && cached.city === '杭州', cached && cached.city);
		check('温度按整数收口', !!cached && cached.temp === 21 && cached.tmin === 16 && cached.tmax === 26,
			cached && `${cached.temp}/${cached.tmin}/${cached.tmax}`);

		// 2.3 过期定位号：IP 回包后不写缓存
		store.clear();
		geoFn.__resetSession();
		const stale = geoFn.bumpWebGeoGen();
		geoFn.bumpWebGeoGen();
		ipQueue.push(ipOk('北京', 3));
		const staleRes = await geoFn.webFetchWeather('zh', true, stale);
		check('过期代次的回包作废', staleRes === null);
		check('过期回包不写缓存', store.has(GEO_KEY) === false);

		// 2.4 两次重新定位在途，先发的晚回：不能盖掉后发的城市
		store.clear();
		ipQueue = [];
		wxQueue = [];
		const d1 = deferred();
		const d2 = deferred();
		ipQueue.push(() => d1.p, () => d2.p);
		wxQueue.push(wxOk(25), wxOk(18));
		geoFn.__resetSession(); const ga = geoFn.bumpWebGeoGen();
		geoFn.__resetSession(); const gb = geoFn.bumpWebGeoGen();
		const pa = geoFn.webFetchWeather('zh', true, ga);
		const pb = geoFn.webFetchWeather('zh', true, gb);
		d2.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 2, longitude: 3 }) });
		const wb = await pb;
		check('后发的重新定位正常回来', !!wb && wb.city === '上海', wb && wb.city);
		const savedB = JSON.parse(store.get(GEO_KEY) || 'null');
		check('缓存写的是后发的城市', savedB && savedB.city === '上海', savedB && savedB.city);
		d1.resolve({ json: async () => ({ success: true, city: '广州', region: '', country_code: 'CN', latitude: 4, longitude: 5 }) });
		const wa = await pa;
		check('先发的晚回被丢弃', wa === null);
		const after = JSON.parse(store.get(GEO_KEY) || 'null');
		check('旧城市没有盖回缓存', after && after.city === '上海', after && after.city);

		// 2.5 号在「IP 已回、天气未回」之间过期：天气也不许说出口
		store.clear();
		ipQueue = [];
		wxQueue = [];
		const dI = deferred();
		const dW = deferred();
		ipQueue.push(() => dI.p);
		wxQueue.push(() => dW.p);
		geoFn.__resetSession(); const gm = geoFn.bumpWebGeoGen();
		const pm = geoFn.webFetchWeather('zh', true, gm);
		dI.resolve({ json: async () => ({ success: true, city: '成都', region: '', country_code: 'CN', latitude: 6, longitude: 7 }) });
		await new Promise((r) => setTimeout(r, 0));
		const wrote = JSON.parse(store.get(GEO_KEY) || 'null');
		check('IP 回包时号还有效，缓存先落地', wrote && wrote.city === '成都', wrote && wrote.city);
		geoFn.__resetSession(); geoFn.bumpWebGeoGen();
		dW.resolve({ json: async () => ({ current: { temperature_2m: 20, weather_code: 0 }, daily: { temperature_2m_min: [15], temperature_2m_max: [25] } }) });
		const wm = await pm;
		check('天气回包时号已过期，就不说出口', wm === null);

		// 2.6 普通请求撞上在途的重新定位：只等坐标落地，不等整轮预报（复核 1 条 2 种顺序）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		const dRip = deferred();
		const dRwx = deferred();
		const dNwx = deferred();
		ipQueue.push(() => dRip.p);
		wxQueue.push(() => dRwx.p);
		wxQueue.push(() => dNwx.p);
		geoFn.__resetSession(); const gR = geoFn.bumpWebGeoGen();
		const pR = geoFn.webFetchWeather('zh', true, gR);
		const pN = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		dRip.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		check('坐标落地后两份预报都已发出', wxQueue.length === 0, 'left=' + wxQueue.length);
		check('普通请求没有另发 IP', ipQueue.length === 0, 'left=' + ipQueue.length);
		dRwx.resolve({ json: async () => ({ current: { temperature_2m: 24, weather_code: 0 }, daily: { temperature_2m_min: [19], temperature_2m_max: [29] } }) });
		const wR = await pR;
		check('重新定位先落定', !!wR && wR.city === '上海' && wR.temp === 24, wR && `${wR.city}/${wR.temp}`);
		dNwx.resolve({ json: async () => ({ current: { temperature_2m: 18, weather_code: 0 }, daily: { temperature_2m_min: [13], temperature_2m_max: [23] } }) });
		const wN = await pN;
		check('普通请求用同一份坐标说天气', !!wN && wN.city === '上海' && wN.temp === 18, wN && `${wN.city}/${wN.temp}`);
		// 2.7 普通请求的旧 IP 晚回：号已翻页，不许把旧城市写回（复核第 1 条第 1 种顺序）
		store.clear();
		geoFn.__resetSession(); geoFn.bumpWebGeoGen(); /* 清掉上一条用例留在页面会话里的坐标 */
		ipQueue = [];
		wxQueue = [];
		const dOldIp = deferred();
		ipQueue.push(() => dOldIp.p);
		const pN2 = geoFn.webFetchWeather('zh');
		geoFn.__resetSession();
		const gNew = geoFn.bumpWebGeoGen();
		const dNewIp = deferred();
		const dNewWx = deferred();
		ipQueue.push(() => dNewIp.p);
		wxQueue.push(() => dNewWx.p);
		const pR2 = geoFn.webFetchWeather('zh', true, gNew);
		dNewIp.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		dNewWx.resolve({ json: async () => ({ current: { temperature_2m: 22, weather_code: 0 }, daily: { temperature_2m_min: [17], temperature_2m_max: [27] } }) });
		const wR2 = await pR2;
		check('重新定位自己正常回来', !!wR2 && wR2.city === '上海', wR2 && wR2.city);
		dOldIp.resolve({ json: async () => ({ success: true, city: '广州', region: '', country_code: 'CN', latitude: 23, longitude: 113 }) });
		const wN2 = await pN2;
		check('旧 IP 晚回的那次普通请求作废', wN2 === null);
		const savedOld = JSON.parse(store.get(GEO_KEY) || 'null');
		check('旧城市没有写回缓存', !!savedOld && savedOld.city === '上海', savedOld && savedOld.city);

		// 2.8 空缓存下「定位 A → 普通天气 → 定位 B」：普通请求钉的是 A 的号，醒来即作废，不许转借 B 的号
		store.clear();
		ipQueue = [];
		wxQueue = [];
		ipCalls = 0;
		const dAip = deferred();
		const dBip = deferred();
		const dBwx = deferred();
		ipQueue.push(() => dAip.p, () => dBip.p);
		wxQueue.push(() => dBwx.p);
		geoFn.__resetSession(); const gA = geoFn.bumpWebGeoGen();
		const pA = geoFn.webFetchWeather('zh', true, gA);
		await new Promise((r) => setTimeout(r, 0));
		const pN8 = geoFn.webFetchWeather('zh');
		geoFn.__resetSession(); const gB = geoFn.bumpWebGeoGen();
		const pB = geoFn.webFetchWeather('zh', true, gB);
		dAip.resolve({ json: async () => ({ success: true, city: '广州', region: '', country_code: 'CN', latitude: 23, longitude: 113 }) });
		await new Promise((r) => setTimeout(r, 0));
		await new Promise((r) => setTimeout(r, 0));
		dBip.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		await new Promise((r) => setTimeout(r, 0));
		dBwx.resolve({ json: async () => ({ current: { temperature_2m: 26, weather_code: 0 }, daily: { temperature_2m_min: [21], temperature_2m_max: [31] } }) });
		const wA8 = await pA;
		const wB8 = await pB;
		const wN8 = await pN8;
		check('A 作废后普通请求整次作废（不转借 B 的号）', wA8 === null && wN8 === null, wN8 === null ? 'ok' : String(wN8));
		check('定位 B 正常回来', !!wB8 && wB8.city === '上海', wB8 && wB8.city);
		const saved8 = JSON.parse(store.get(GEO_KEY) || 'null');
		check('缓存最终是上海（广州没写回）', !!saved8 && saved8.city === '上海', saved8 && saved8.city);
		check('全程只发两次 IP 请求', ipCalls === 2 && ipQueue.length === 0, 'calls=' + ipCalls + ' left=' + ipQueue.length);

		// 2.9 空缓存、同代、两次普通请求：共用一次 IP，不各发一次（复核 1 条根因）
		store.clear();
		geoFn.__resetSession(); geoFn.bumpWebGeoGen(); /* 清掉上一条用例留在页面会话里的坐标 */
		ipQueue = [];
		wxQueue = [];
		ipCalls = 0;
		const dIp9 = deferred();
		ipQueue.push(() => dIp9.p);
		const pA9 = geoFn.webFetchWeather('zh');
		const pB9 = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		check('同代普通请求只发一次 IP', ipCalls === 1, 'calls=' + ipCalls);
		dIp9.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		const dWa9 = deferred();
		const dWb9 = deferred();
		wxQueue.push(() => dWa9.p);
		wxQueue.push(() => dWb9.p);
		await new Promise((r) => setTimeout(r, 0));
		dWb9.resolve({ json: async () => ({ current: { temperature_2m: 18, weather_code: 0 }, daily: { temperature_2m_min: [13], temperature_2m_max: [23] } }) });
		const wB9 = await pB9;
		check('两次普通请求都说上海', !!wB9 && wB9.city === '上海' && wB9.temp === 18, wB9 && `${wB9.city}/${wB9.temp}`);
		dWa9.resolve({ json: async () => ({ current: { temperature_2m: 24, weather_code: 0 }, daily: { temperature_2m_min: [19], temperature_2m_max: [29] } }) });
		const wA9 = await pA9;
		check('先发的那次也报上海（没有广州插队）', !!wA9 && wA9.city === '上海', wA9 && wA9.city);
		const saved9 = JSON.parse(store.get(GEO_KEY) || 'null');
		check('缓存只落了上海', !!saved9 && saved9.city === '上海', saved9 && saved9.city);

		// 2.10 写盘失败（localStorage 抛错）也不能退回旧缓存：跟随者直接用这次定位拿到的坐标（第二轮复核 1）
		ipCalls = 0;
		ipQueue = [];
		wxQueue = [];
		geoFn.saveWebGeo({ city: '广州', countryCode: 'CN', lat: 23, lon: 113, at: Date.now() });
		storeThrow = true;
		const dIp10 = deferred();
		const dWx10a = deferred();
		const dWx10b = deferred();
		ipQueue.push(() => dIp10.p);
		wxQueue.push(() => dWx10a.p);
		wxQueue.push(() => dWx10b.p);
		geoFn.__resetSession();
		const g10 = geoFn.bumpWebGeoGen();
		const pR10 = geoFn.webFetchWeather('zh', true, g10);
		const pN10 = geoFn.webFetchWeather('zh');
		dIp10.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		check('写盘失败时普通请求也没另发 IP', ipQueue.length === 0, 'left=' + ipQueue.length);
		check('两份预报都已发出', wxQueue.length === 0, 'left=' + wxQueue.length);
		dWx10a.resolve({ json: async () => ({ current: { temperature_2m: 24, weather_code: 0 }, daily: { temperature_2m_min: [19], temperature_2m_max: [29] } }) });
		dWx10b.resolve({ json: async () => ({ current: { temperature_2m: 18, weather_code: 0 }, daily: { temperature_2m_min: [13], temperature_2m_max: [23] } }) });
		const wR10 = await pR10;
		const wN10 = await pN10;
		check('重新定位仍说上海', !!wR10 && wR10.city === '上海', wR10 && wR10.city);
		check('普通请求沿用这次定位的坐标，没退回旧缓存', !!wN10 && wN10.city === '上海', wN10 && wN10.city);
		const cache10 = JSON.parse(store.get(GEO_KEY) || 'null');
		check('写盘失败：旧缓存原样留着（没被半截写入污染）', !!cache10 && cache10.city === '广州', cache10 && cache10.city);
		storeThrow = false;

		// 2.11 写盘失败：两条请求都结束后再点一次天气，仍按本次定位的上海取数（6.2sol 第七批复核第 3 条）
		ipCalls = 0;
		ipQueue = [];
		wxQueue = [];
		geoFn.saveWebGeo({ city: '广州', countryCode: 'CN', lat: 23, lon: 113, at: Date.now() });
		storeThrow = true;
		geoFn.__resetSession();
		const g11 = geoFn.bumpWebGeoGen();
		const dIp11 = deferred();
		const dWx11 = deferred();
		ipQueue.push(() => dIp11.p);
		wxQueue.push(() => dWx11.p);
		const pR11 = geoFn.webFetchWeather('zh', true, g11);
		dIp11.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		dWx11.resolve({ json: async () => ({ current: { temperature_2m: 25, weather_code: 0 }, daily: { temperature_2m_min: [20], temperature_2m_max: [30] } }) });
		const wR11 = await pR11;
		check('写盘失败：重新定位仍说上海', !!wR11 && wR11.city === '上海', wR11 && wR11.city);
		const dWx11b = deferred();
		wxQueue.push(() => dWx11b.p);
		const pN11 = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		check('两条请求结束后再点天气也不另发 IP', ipQueue.length === 0, 'left=' + ipQueue.length);
		dWx11b.resolve({ json: async () => ({ current: { temperature_2m: 17, weather_code: 0 }, daily: { temperature_2m_min: [12], temperature_2m_max: [22] } }) });
		const wN11 = await pN11;
		check('再点一次仍报上海（会话坐标优先于旧缓存）', !!wN11 && wN11.city === '上海' && wN11.temp === 17, wN11 && `${wN11.city}/${wN11.temp}`);
		const cache11 = JSON.parse(store.get(GEO_KEY) || 'null');
		check('旧缓存仍是广州（写盘确实失败）', !!cache11 && cache11.city === '广州', cache11 && cache11.city);
		storeThrow = false;

		// 2.12 只定位模式：拿到坐标与城市名就返回，不排预报请求（6.2sol 第七批复核第 1 条）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		geoFn.__resetSession();
		const g12 = geoFn.bumpWebGeoGen();
		const dIp12 = deferred();
		ipQueue.push(() => dIp12.p);
		const pR12 = geoFn.webFetchWeather('zh', true, g12, { locateOnly: true });
		dIp12.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		const wR12 = await pR12;
		check('只定位模式返回 located 与城市', !!wR12 && wR12.kind === 'located' && wR12.city === '上海', wR12 && wR12.kind + '/' + wR12.city);
		check('只定位模式没排预报请求', wxQueue.length === 0, 'left=' + wxQueue.length);
		check('只定位也把坐标落进缓存', (JSON.parse(store.get(GEO_KEY) || 'null') || {}).city === '上海');

		// 2.13 页面会话坐标也吃六小时有效期：过期后下一次点天气重新查 IP（6.2sol 第八批复核 3）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		fakeNow = 1790000000000;
		geoFn.__resetSession();
		const g13 = geoFn.bumpWebGeoGen();
		const dIp13 = deferred();
		const dWx13 = deferred();
		ipQueue.push(() => dIp13.p);
		wxQueue.push(() => dWx13.p);
		const p13 = geoFn.webFetchWeather('zh', false, g13);
		dIp13.resolve({ json: async () => ({ success: true, city: '上海', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		dWx13.resolve({ json: async () => ({ current: { temperature_2m: 21, weather_code: 0 }, daily: { temperature_2m_min: [16], temperature_2m_max: [26] } }) });
		const w13 = await p13;
		check('六小时内的会话坐标可用', !!w13 && w13.city === '上海' && w13.temp === 21, w13 && w13.city + '/' + w13.temp);
		const at13 = (JSON.parse(store.get(GEO_KEY) || 'null') || {}).at;
		const ip13 = ipCalls;
		const dWx13b = deferred();
		wxQueue.push(() => dWx13b.p);
		const p13b = geoFn.webFetchWeather('zh');
		dWx13b.resolve({ json: async () => ({ current: { temperature_2m: 20, weather_code: 0 }, daily: { temperature_2m_min: [15], temperature_2m_max: [25] } }) });
		const w13b = await p13b;
		check('六小时内不重新查 IP', ipCalls === ip13, 'ip=' + ipCalls);
		const at13b = (JSON.parse(store.get(GEO_KEY) || 'null') || {}).at;
		check('预报成功不续期 at（磁盘与会话同一条有效期）', at13b === at13, at13 + '/' + at13b);
		fakeNow += 7 * 3600 * 1000;
		const dIp13c = deferred();
		const dWx13c = deferred();
		ipQueue.push(() => dIp13c.p);
		wxQueue.push(() => dWx13c.p);
		const p13c = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		check('超过六小时：下次点天气重新查 IP', ipCalls === ip13 + 1, 'ip=' + ipCalls);
		dIp13c.resolve({ json: async () => ({ success: true, city: '北京', region: '', country_code: 'CN', latitude: 39, longitude: 116 }) });
		await new Promise((r) => setTimeout(r, 0));
		dWx13c.resolve({ json: async () => ({ current: { temperature_2m: 9, weather_code: 0 }, daily: { temperature_2m_min: [4], temperature_2m_max: [14] } }) });
		const w13c = await p13c;
		check('过期后按新定位取数', !!w13c && w13c.city === '北京' && w13c.temp === 9, w13c && w13c.city + '/' + w13c.temp);

		// 2.14 旧城市反查晚到：不能把新定位写下的有效缓存盖成过期城市（6.2sol 第九批复核 3）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		geoQueue = [];
		fakeNow = 1800000000000;
		geoFn.saveWebGeo({ city: 'Guangzhou', countryCode: 'CN', lat: 23, lon: 113, at: fakeNow - 6 * 3600 * 1000 + 5000 });
		geoFn.__resetSession();
		const g14 = geoFn.bumpWebGeoGen();
		const dGeoA = deferred();
		geoQueue.push(() => dGeoA.p);
		wxQueue.push(wxOk(30));
		const p14A = geoFn.webFetchWeather('zh', false, g14);
		await new Promise((r) => setTimeout(r, 0));
		fakeNow += 10000; // 磁盘只剩 5 秒有效期：会话 at 若被命中续期，B 会拿过期广州顶上（6.2sol 第十一批复核 1）
		const ip14Before = ipCalls;
		const dIpB = deferred();
		ipQueue.push(() => dIpB.p);
		const dGeoB = deferred();
		geoQueue.push(() => dGeoB.p);
		wxQueue.push(wxOk(20));
		const p14B = geoFn.webFetchWeather('zh', false, g14); // 同代：这条请求本身也验号通过
		await new Promise((r) => setTimeout(r, 0));
		check('磁盘过期后 B 确实重新问了 IP（会话 at 没被续期）', ipCalls === ip14Before + 1, 'ip=' + ipCalls);
		dIpB.resolve({ json: async () => ({ success: true, city: 'Shanghai', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		dGeoB.resolve({ json: async () => ({ results: [{ name: '上海' }] }) });
		await new Promise((r) => setTimeout(r, 0));
		check('新定位的中文名已写盘', (JSON.parse(store.get(GEO_KEY) || 'null') || {}).cityZh === '上海',
			(JSON.parse(store.get(GEO_KEY) || 'null') || {}).cityZh);
		dGeoA.resolve({ json: async () => ({ results: [{ name: '广州' }] }) });
		await new Promise((r) => setTimeout(r, 0));
		const w14A = await p14A;
		const w14B = await p14B;
		const cache14 = JSON.parse(store.get(GEO_KEY) || 'null') || {};
		check('晚到的旧地名不覆盖新城市', cache14.city === 'Shanghai' && cache14.cityZh === '上海',
			cache14.city + '/' + cache14.cityZh);
		check('旧城市那次请求仍按旧城返回（只是没资格写盘）', !!w14A && w14A.city === 'Guangzhou', w14A && w14A.city);
		check('新城市那次请求正常返回', !!w14B && w14B.city === '上海', w14B && w14B.city);

		// 2.15 上海定位成功但写盘失败，随后一次定位也失败：普通请求不能退回磁盘上的广州（6.2sol 第十批复核 1）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		geoQueue = [];
		geoFn.__resetSession();
		fakeNow = 1810000000000;
		const geoUrlLog = [];
		const oldFetch = null;
		geoFn.saveWebGeo({ city: 'Guangzhou', countryCode: 'CN', lat: 23, lon: 113, at: fakeNow });
		storeThrow = true;
		const g15 = geoFn.bumpWebGeoGen();
		const dIp15 = deferred();
		ipQueue.push(() => dIp15.p);
		geoQueue.push(() => Promise.resolve({ json: async () => ({ results: [] }) }));
		const pLoc15 = geoFn.webFetchWeather('zh', true, g15, { locateOnly: true });
		await new Promise((r) => setTimeout(r, 0));
		dIp15.resolve({ json: async () => ({ success: true, city: 'Shanghai', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		const loc15 = await pLoc15;
		check('写盘失败时定位仍完成（只到坐标与城市名）', !!loc15 && loc15.kind === 'located' && loc15.city === 'Shanghai', loc15 && loc15.city);
		check('写盘失败后磁盘仍是旧城', (JSON.parse(store.get(GEO_KEY) || 'null') || {}).city === 'Guangzhou');
		wxQueue.push(wxOk(18));
		const w15a = await geoFn.webFetchWeather('zh');
		check('写盘失败后第一次点天气仍用上海', !!w15a && w15a.city === 'Shanghai', w15a && w15a.city);
		// 再点一次重新定位，这次 IP 直接失败
		const g15b = geoFn.bumpWebGeoGen();
		ipQueue.push(() => Promise.reject(new Error('ip down')));
		let locFailed = false;
		try {
			await geoFn.webFetchWeather('zh', true, g15b, { locateOnly: true });
		} catch {
			locFailed = true;
		}
		check('写盘失败后再次定位失败（用例前提成立）', locFailed === true);
		const sess15 = geoFn.__getSession();
		check('定位失败不会清掉上一次成功的会话坐标', !!sess15 && sess15.geo && sess15.geo.city === 'Shanghai',
			sess15 && sess15.geo && sess15.geo.city);
		wxQueue.push(wxOk(19));
		const w15b = await geoFn.webFetchWeather('zh');
		check('随后一次定位失败，再点天气仍用上海（不退回广州）', !!w15b && w15b.city === 'Shanghai', w15b && w15b.city);
		check('磁盘里的广州没有被这次失败翻回去', (JSON.parse(store.get(GEO_KEY) || 'null') || {}).city === 'Guangzhou');
		storeThrow = false;

		// 2.16 命中缓存不能给会话 at 续期：磁盘剩 5 秒，点一次后推进 10 秒，必须重新问 IP（6.2sol 第十一批复核 1）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		geoQueue = [];
		fakeNow = 1820000000000;
		geoFn.__resetSession();
		geoFn.saveWebGeo({ city: 'Guangzhou', countryCode: 'CN', lat: 23, lon: 113, at: fakeNow - 6 * 3600 * 1000 + 5000 });
		const ip16 = ipCalls;
		wxQueue.push(wxOk(30));
		const w16a = await geoFn.webFetchWeather('zh');
		check('磁盘剩 5 秒时仍能直接命中', !!w16a && w16a.city === 'Guangzhou', w16a && w16a.city);
		check('命中缓存没有额外问 IP', ipCalls === ip16, 'ip=' + ipCalls);
		fakeNow += 10000;
		const dIp16 = deferred();
		ipQueue.push(() => dIp16.p);
		wxQueue.push(wxOk(20));
		const p16 = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		check('会话坐标过期后必须重新问 IP（at 没被续期）', ipCalls === ip16 + 1, 'ip=' + ipCalls);
		dIp16.resolve({ json: async () => ({ success: true, city: 'Shanghai', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		const w16b = await p16;
		check('过期后按新定位取数', !!w16b && w16b.city === 'Shanghai', w16b && w16b.city);

		// 2.17 交接坐标也吃有效期：坐标已交付、地名反查还挂着，推进 7 小时再点天气，不能拿过期坐标发预报（6.2sol 第十一批复核 1）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		geoQueue = [];
		fakeNow = 1830000000000;
		geoFn.__resetSession();
		const g17 = geoFn.bumpWebGeoGen();
		const dGeo17 = deferred();
		geoQueue.push(() => dGeo17.p);
		ipQueue.push(ipOk('Guangzhou', 23));
		const pLoc17 = geoFn.webFetchWeather('zh', true, g17, { locateOnly: true });
		await new Promise((r) => setTimeout(r, 0));
		fakeNow += 7 * 3600 * 1000;
		const ip17 = ipCalls;
		const dIp17 = deferred();
		ipQueue.push(() => dIp17.p);
		wxQueue.push(wxOk(19));
		const p17 = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		check('交接坐标过期后重新问 IP', ipCalls === ip17 + 1, 'ip=' + ipCalls);
		dIp17.resolve({ json: async () => ({ success: true, city: 'Shanghai', region: '', country_code: 'CN', latitude: 31, longitude: 121 }) });
		await new Promise((r) => setTimeout(r, 0));
		const w17 = await p17;
		check('按新定位取数，不用旧交接坐标', !!w17 && w17.city === 'Shanghai', w17 && w17.city);
		dGeo17.resolve({ json: async () => ({ results: [] }) });
		await pLoc17;

		// 2.18 换代时旧等待者立刻醒来（不必挂到旧 IP 回包）（6.2sol 第十一批复核 1）
		store.clear();
		ipQueue = [];
		wxQueue = [];
		geoQueue = [];
		geoFn.__resetSession();
		const dIp18 = deferred();
		ipQueue.push(() => dIp18.p);
		const g18 = geoFn.bumpWebGeoGen();
		const pLoc18 = geoFn.webFetchWeather('zh', true, g18, { locateOnly: true });
		await new Promise((r) => setTimeout(r, 0));
		const pB18 = geoFn.webFetchWeather('zh');
		await new Promise((r) => setTimeout(r, 0));
		geoFn.bumpWebGeoGen();
		const woke18 = await Promise.race([pB18, new Promise((r) => setTimeout(() => r('hang'), 200))]);
		check('换代后旧等待者立刻醒来并作废', woke18 === null, String(woke18));
		void pLoc18;

		deadline.disarm();
	} catch (err) {
		check('用例过程没有抛错', false, String((err && err.stack) || err));
		deadline.disarm();
	}
	const bad = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - bad.length, bad.length);
})();
