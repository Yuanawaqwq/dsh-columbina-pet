// 第十一批：热身与周期播报分开排（调音量不吞热身）+ 三种城市更新共用一组行为断言
// 6.2sol 第十批复核第 2 条：只刷新界面的操作不能清掉还没到点的热身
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

// ---------- 1. 切出「热身 + 周期播报」两段 effect ----------
const schedStart = client.indexOf('useEffect(() => {\n\t\t\tif (cfg.display !== "web" || !wvReady || !wvLoaded) return;');
check('能切出碎碎念排程 effect', schedStart > 0, schedStart);
const schedEnd = client.indexOf('\t\t}, [cfg.display, wvReady]);', client.indexOf('wvWarmedRef.current = false;', schedStart)) +
	'\t\t}, [cfg.display, wvReady]);'.length;
const schedSrc = client.slice(schedStart, schedEnd);
check('切出的源码含热身与周期两段', schedSrc.indexOf('wvWarmupRef.current = window.setTimeout') > 0 &&
	schedSrc.indexOf('webAutoVoice("interval"') > 0);

// 统一资格判断：排程夹具要把生产那一段一起切出来跑（6.2sol 第二十五批复核 P2-3）
const allowedStart = client.indexOf('const webVoiceEnabled = () => {');
const allowedEnd = client.indexOf('/** 页面级还有没有未确认的字段', allowedStart);
check('能切出自动语音的统一资格', allowedStart > 0 && allowedEnd > allowedStart, `${allowedStart}/${allowedEnd}`);
const allowedSrc = client.slice(allowedStart, allowedEnd);

// 卡片卸载清理 effect（与碎碎念排程不同的那个）：它才是真正在卸载时收热身的
const cardMark = client.indexOf('const g = webCardShowRef.current;');
const cardStart = client.lastIndexOf('useEffect(() => {', cardMark);
const cardEnd = client.indexOf('}, []);', cardMark) + '}, []);'.length;
const cardUnmountSrc = client.slice(cardStart, cardEnd);
check('能切出卡片卸载清理 effect', cardStart > 0 && cardEnd > cardStart);

function makeClock() {
	let now = 0;
	let seq = 0;
	const timers = new Map();
	const setTimeoutFake = (fn, ms) => { seq += 1; timers.set(seq, { at: now + (ms || 0), fn, kind: 't' }); return seq; };
	const setIntervalFake = (fn, ms) => { seq += 1; timers.set(seq, { at: now + (ms || 0), fn, kind: 'i', every: ms }); return seq; };
	const clearFake = (id) => { timers.delete(id); };
	const advance = (ms) => {
		const target = now + ms;
		for (;;) {
			let next = null;
			for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next[1].at)) next = [id, t];
			if (!next) break;
			now = next[1].at;
			const [id, t] = next;
			if (t.kind === 'i') t.at = now + t.every; else timers.delete(id);
			t.fn();
		}
		now = target;
	};
	return { setTimeout: setTimeoutFake, setInterval: setIntervalFake, clearTimeout: clearFake, clearInterval: clearFake, advance, timers, now: () => now };
}

function makeHost() {
	const clock = makeClock();
	const state = { warm: 0, interval: 0, quiet: false, loaded: true };
	const wvWarmedRef = { current: false };
	const wvWarmupRef = { current: 0 };
	const prefsRef = { current: { enabled: true, intervalSec: 90, subLang: 'zh' } };
	let cleanups = [];
	let lastErr = null;
	const runEffect = () => {
		cleanups = [];
		const useEffect = (fn) => { const c = fn(); if (typeof c === 'function') cleanups.push(c); return c; };
		const body = new Function('useEffect', 'cfg', 'wvReady', 'wvLoaded', 'wvPrefsRef', 'workStatusRef', 'wvWarmedRef', 'wvWarmupRef',
			'webInQuiet', 'webAutoVoice', 'webSceneByClock', 'window', 'console', 'wvAutoVoiceEpochRef', 'wvAudioSourceRef',
			'wvLoadedRef', 'wvLoadedEpochRef', 'wvLoadEpochRef', 'webPrefsShared',
			allowedSrc + '\n' + schedSrc + '\nreturn null;');
		try {
			body(useEffect, { display: 'web' }, 1, state.loaded, prefsRef, { current: null }, wvWarmedRef, wvWarmupRef,
				() => state.quiet,
				(kind) => { if (kind === 'warmup') state.warm += 1; else state.interval += 1; },
				() => 'musing', clock, { log() {} },
				{ current: 0 }, { current: null }, { current: true }, { current: 0 }, { current: 0 }, { autoPaused: false });
		} catch (e) { lastErr = e; }
	};
	const rerun = () => { for (const c of cleanups) c(); runEffect(); };
	// 卸载的卡不会再有 effect 重跑：跑排序 effect 的清理 + 卡片卸载清理，模拟父组件直接移除
	const mounted = { current: true };
	const runCardEffect = (setup) => {
		new Function('useEffect', 'webCardShowRef', 'ownsWebWeatherShow', 'bumpWebWeatherShow', 'webDropStaleAudio', 'stopWebVoice', 'wvWarmupRef', 'wvWarmedRef', 'window', 'wvMountedRef',
			cardUnmountSrc + '\nreturn null;')(
			setup,
			{ current: null }, () => false, () => 0, () => {}, () => {},
			wvWarmupRef, wvWarmedRef, clock, mounted
		);
	};
	const unmount = () => {
		for (const c of cleanups) c();
		cleanups = [];
		let cleanup = null;
		runCardEffect((fn) => { cleanup = fn(); });
		cleanup();
	};
	// 重挂：排程 effect 与卡片卸载 effect 的 setup 再跑一次，模拟同一张卡重新挂载
	const remount = () => {
		runEffect();
		runCardEffect((fn) => { fn(); });
	};
	const setLoaded = (v) => { state.loaded = v; };
	return { clock, state, wvWarmedRef, wvWarmupRef, prefsRef, mounted, runEffect, rerun, unmount, remount, setLoaded, err: () => lastErr };
}

// 首次就绪：第 12 秒热身、第 90 秒周期
const host = makeHost();
host.runEffect();
check('首次就绪后排了热身', host.state.warm === 0 && host.clock.timers.size === 2);
host.clock.advance(11999);
check('第 11.999 秒还没热身', host.state.warm === 0);
host.clock.advance(1);
check('第 12 秒热身说了一句', host.state.warm === 1, `warm=${host.state.warm}`);

// 第 2 秒调音量：bump 导致 effect 重跑，热身不能被清掉
const host2 = makeHost();
host2.runEffect();
host2.clock.advance(2000);
host2.rerun(); // 音量菜单 bump wvReady
host2.clock.advance(9000);
check('调音量后第 11 秒还没热身（还没到点）', host2.state.warm === 0);
host2.clock.advance(1000);
check('调音量后第 12 秒热身仍触发一次', host2.state.warm === 1, `warm=${host2.state.warm}`);
host2.clock.advance(80000);
check('周期播报按新排程照常走', host2.state.interval === 1, `interval=${host2.state.interval}`);

// 语音关掉：热身被收掉；再开：允许重新排
const host3 = makeHost();
host3.runEffect();
host3.clock.advance(3000);
host3.prefsRef.current.enabled = false;
host3.rerun();
check('关掉语音后热身定时器被收掉', host3.wvWarmupRef.current === 0 && host3.wvWarmedRef.current === false);
host3.clock.advance(20000);
check('关掉语音后不会再有热身', host3.state.warm === 0);
host3.prefsRef.current.enabled = true;
host3.rerun();
host3.clock.advance(12000);
check('重新开启语音后热身可以再排一次', host3.state.warm === 1, `warm=${host3.state.warm}`);

// 真就绪：索引或偏好还没装载时，菜单刷新不能把热身放出去（6.2sol 第十一批复核 3）
const host4 = makeHost();
host4.setLoaded(false);
host4.runEffect();
check('未真就绪时不排热身也不排周期', host4.clock.timers.size === 0, String(host4.clock.timers.size));
host4.clock.advance(1000);
host4.rerun(); // 第 1 秒调音量：只 bump wvReady，不能提前满足就绪
host4.clock.advance(12000);
check('初始化慢时调音量不会提前开口', host4.state.warm === 0, `warm=${host4.state.warm}`);
host4.setLoaded(true);
host4.rerun();
host4.clock.advance(12000);
check('真就绪后热身才排、只排一次', host4.state.warm === 1, `warm=${host4.state.warm}`);

// 反向顺序：偏好先回来且 enabled:false，索引后到也不能用默认 true 开口
const host5 = makeHost();
host5.setLoaded(false);
host5.prefsRef.current = { enabled: false, intervalSec: 90, subLang: 'zh' };
host5.runEffect();
host5.clock.advance(13000);
check('偏好 enabled:false 时热身不空跑', host5.state.warm === 0, `warm=${host5.state.warm}`);
host5.setLoaded(true);
host5.rerun();
host5.clock.advance(13000);
check('索引晚到后也不再补一次热身', host5.state.warm === 0, `warm=${host5.state.warm}`);

// 卸载：第 2 秒卸掉卡，越过第 12 秒也不能开口（6.2sol 第十一批复核 2）
const host6 = makeHost();
host6.runEffect();
host6.clock.advance(2000);
host6.unmount();
check('卸载清理收掉了热身定时器', host6.wvWarmupRef.current === 0 && host6.wvWarmedRef.current === false);
host6.clock.advance(20000);
check('卸载后越过第 12 秒也没有热身', host6.state.warm === 0, `warm=${host6.state.warm}`);
check('卸载后没有残留定时器', host6.clock.timers.size === 0, String(host6.clock.timers.size));

// 共享开关翻转监听：不翻转不 bump，翻转才重排（6.2sol 第二十八批复核 2）
const flipMark = client.indexOf('let lastEnabled = webVoiceEnabled();');
const flipStart = client.lastIndexOf('useEffect(() => {', flipMark);
const flipEnd = client.indexOf('\t\t}, []);', flipMark) + '\t\t}, []);'.length;
const flipSrc = client.slice(flipStart, flipEnd);
check('能切出共享开关翻转的监听 effect', flipStart > 0 && flipEnd > flipStart, `${flipStart}/${flipEnd}`);
let flipEnabled = false;
let flipAllowed = true;
let flipBumps = 0;
const flipListeners = new Set();
const flipPrefs = { current: { enabled: false, intervalSec: 90, subLang: 'zh' } };
/* 后台协商会改共享快照/存储代次：活卡监听要能把它整份并进来（6.2sol 第三十七批复核 P2） */
const flipShared = { lastSaved: null, lastSavedRev: 0, storeEpoch: '', pendingValues: null, pendingStore: null };
const flipSnap = { current: { rev: -1, storeEpoch: '' } };
const flipNormalize = (p) => ({ enabled: true, intervalSec: 90, voiceLang: 'zh', subLang: 'zh', menuLang: 'zh', panelLang: 'zh', scale: 1, skin: 'official', lines: null, ...p });
new Function('useEffect', 'webVoiceEnabled', 'webAutoVoiceAllowed', 'webPrefsListeners', 'setWvReady', 'wvPrefsRef',
	'webPrefsShared', 'webNormalizePrefs', 'wvPrefsSnapshotRef', flipSrc + '\nreturn null;')(
	(fn) => { fn(); },
	() => flipEnabled,
	() => flipAllowed,
	flipListeners,
	() => { flipBumps += 1; },
	flipPrefs,
	flipShared,
	flipNormalize,
	flipSnap
);
check('翻转监听挂了一次', flipListeners.size === 1);
flipListeners.forEach((fn) => fn());
check('没翻转不重排', flipBumps === 0, `bumps=${flipBumps}`);
flipEnabled = true;
flipListeners.forEach((fn) => fn());
check('关→开重排一次', flipBumps === 1, `bumps=${flipBumps}`);
check('关→开时把本卡旧值同步成开', flipPrefs.current.enabled === true, String(flipPrefs.current.enabled));
flipListeners.forEach((fn) => fn());
check('已开再通知不重复重排', flipBumps === 1, `bumps=${flipBumps}`);
flipEnabled = false;
flipListeners.forEach((fn) => fn());
check('开→关也重排一次', flipBumps === 2, `bumps=${flipBumps}`);
check('开→关时把本卡旧值同步成关', flipPrefs.current.enabled === false, String(flipPrefs.current.enabled));
// 自动资格恢复也要重排：装载时因暂停提前返回的卡，别卡解除暂停后要重新拿到计时器（6.2sol 第二十八批复核 2）
flipAllowed = false;
flipListeners.forEach((fn) => fn());
check('资格关闭也重排一次', flipBumps === 3, `bumps=${flipBumps}`);
check('资格翻转不改本卡开关字段', flipPrefs.current.enabled === false, String(flipPrefs.current.enabled));
flipAllowed = true;
flipListeners.forEach((fn) => fn());
check('资格恢复再重排一次', flipBumps === 4, `bumps=${flipBumps}`);
flipListeners.forEach((fn) => fn());
check('资格未变不重复重排', flipBumps === 4, `bumps=${flipBumps}`);
flipEnabled = true;
flipListeners.forEach((fn) => fn());
check('资格恢复后再开开关，同步本卡值', flipBumps === 5 && flipPrefs.current.enabled === true, `bumps=${flipBumps}`);
flipShared.lastSaved = { enabled: true, intervalSec: 180, voiceLang: 'en' };
flipShared.lastSavedRev = 2;
flipShared.storeEpoch = 'se-b';
flipShared.lastSavedStore = 'se-b';
flipListeners.forEach((fn) => fn());
check('后台换库后活卡应用新快照并重排',
	flipPrefs.current.intervalSec === 180 && flipPrefs.current.voiceLang === 'en' && flipBumps === 6,
	JSON.stringify({ i: flipPrefs.current.intervalSec, l: flipPrefs.current.voiceLang, b: flipBumps }));

// 换库时旧库快照不能记成新库的已应用标记：否则新库真正的 rev:0 快照会被跳过（6.2sol 第三十八批复核 P2-1）
flipShared.storeEpoch = 'se-c';
flipShared.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'ja' };
flipShared.lastSavedStore = 'se-a';
flipShared.lastSavedRev = 0;
flipListeners.forEach((fn) => fn());
check('换库先到的仍是旧库快照时不覆盖活卡',
	flipPrefs.current.intervalSec === 180 && flipPrefs.current.voiceLang === 'en' && flipBumps === 6,
	JSON.stringify({ i: flipPrefs.current.intervalSec, l: flipPrefs.current.voiceLang, b: flipBumps }));
flipShared.lastSaved = { enabled: true, intervalSec: 180, voiceLang: 'en' };
flipShared.lastSavedStore = 'se-c';
flipShared.lastSavedRev = 0;
flipListeners.forEach((fn) => fn());
check('新库 rev:0 快照仍能应用',
	flipPrefs.current.intervalSec === 180 && flipPrefs.current.voiceLang === 'en' && flipBumps === 7,
	JSON.stringify({ i: flipPrefs.current.intervalSec, l: flipPrefs.current.voiceLang, b: flipBumps }));
// 空库确认：活卡回到默认值，不能让旧库内容继续开口（6.2sol 第三十八批复核 P2-3）
flipShared.storeEpoch = 'se-d';
flipShared.lastSaved = null;
flipShared.lastSavedStore = 'se-d';
flipListeners.forEach((fn) => fn());
check('空库确认后活卡回到默认值',
	flipPrefs.current.enabled === true && flipBumps === 8,
	JSON.stringify({ enabled: flipPrefs.current.enabled, b: flipBumps }));
// 归属未定的草稿（pendingStore 记为空代次）不能压住新库的确认值（同批复核 P2-3）
flipShared.storeEpoch = 'se-e';
flipShared.pendingValues = { enabled: false };
flipShared.pendingStore = { enabled: '' };
flipListeners.forEach((fn) => fn());
check('归属未定的草稿不参与新库合并',
	flipPrefs.current.enabled === true && flipBumps === 9,
	JSON.stringify({ enabled: flipPrefs.current.enabled, b: flipBumps }));
flipShared.pendingValues = null;
flipShared.pendingStore = null;

// 重挂：setup → cleanup → setup 后挂载标记必须恢复（6.2sol 第二十八批复核 1）
const host7 = makeHost();
host7.runEffect();
host7.clock.advance(2000);
host7.unmount();
check('卸载后挂载标记为 false', host7.mounted.current === false);
host7.remount();
check('重挂后挂载标记恢复 true', host7.mounted.current === true);
host7.clock.advance(12000);
check('重挂后热身照常触发一次', host7.state.warm === 1, `warm=${host7.state.warm}`);

// ---------- 2. 三种城市更新：菜单城市 + 热身截止时间 ----------
const genStart = client.indexOf('let webWeatherShowGen = 0;');
const genLine = 'const ownsWebWeatherShow = (gen) => gen != null && gen === webWeatherShowGen;';
const genEnd = client.indexOf(genLine, genStart) + genLine.length;
const genFn = new Function(client.slice(genStart, genEnd) + '\nreturn { bumpWebWeatherShow, ownsWebWeatherShow };')();

const wxStart = client.indexOf('const speakWebWeather = async () => {');
const wxEnd = client.indexOf('const applyWebSkin = (id');
const wxSrc = client.slice(wxStart, wxEnd);
check('能切出天气播报与重新定位', wxStart > 0 && wxEnd > wxStart);

const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

function makeWeatherHost(wxImpl) {
	const state = { menu: '', whisper: [], voices: 0, ticks: 0, drops: 0, pending: [] };
	const webCardShowRef = { current: null };
	const api = new Function('webCardShowRef', 'webDropStaleAudio', 'wvPrefsRef', 'webThinkingText', 'triggerWhisper',
		'webFetchWeather', 'bumpWebWeatherShow', 'ownsWebWeatherShow', 'webCityRef', 'bumpWvCity', 'webWeatherSummary',
		'WEB_WEATHER_LABELS', 'webAutoVoice', 'window', 'webFailText', 'webLocatedText', 'webLocatedNoForecastText',
		'bumpWebGeoGen',
		wxSrc + '\nreturn { speakWebWeather, relocateWebWeather };'
	)(
		webCardShowRef,
		() => { state.drops += 1; },
		{ current: { subLang: 'zh' } },
		() => '让我看看今天的天气…',
		(t) => state.whisper.push(t),
		wxImpl,
		genFn.bumpWebWeatherShow,
		genFn.ownsWebWeatherShow,
		{ get current() { return state.menu; }, set current(v) { state.menu = v; } },
		() => { state.ticks += 1; },
		(w) => (w.city || '') + ' 晴',
		{ 0: 'clear' },
		() => { state.voices += 1; },
		{ setTimeout: (fn) => { fn(); return 1; } },
		() => '问不到天气',
		(city) => '已定位到' + city,
		(city) => '已定位到' + city + '，暂时取不到天气预报',
		() => 1
	);
	return { api, state, webCardShowRef };
}

async function withWarmup(fn) {
	const h = makeHost();
	h.runEffect();
	await fn(h);
	return h;
}

(async function run() {
	try {
		deadline.arm(20000, 'warmup-city 用例（有 Promise 没结算）');

		// 2.1 预报成功：城市落到菜单，热身截止时间不动
		const h1 = makeHost();
		h1.runEffect();
		h1.clock.advance(2000);
		const w1 = makeWeatherHost(() => Promise.resolve({ city: '上海', temp: 21, kind: 0 }));
		await w1.api.speakWebWeather();
		h1.rerun(); // 城市 state 更新会 bump wvReady（城市计数器不 bump 它，但这里模拟任意 UI 刷新）
		h1.clock.advance(10000);
		check('预报成功：菜单城市=上海', w1.state.menu === '上海', w1.state.menu);
		check('预报成功：热身仍在第 12 秒触发一次', h1.state.warm === 1, `warm=${h1.state.warm}`);
		check('预报成功：城市刷新恰好触发一次渲染', w1.state.ticks === 1, `ticks=${w1.state.ticks}`);

		// 2.2 已定位但预报失败：菜单也要落到新城市，热身不动
		const h2 = makeHost();
		h2.runEffect();
		h2.clock.advance(2000);
		const w2 = makeWeatherHost(() => {
			const e = new Error('wx down');
			e.locatedCity = '上海';
			return Promise.reject(e);
		});
		await w2.api.speakWebWeather();
		h2.rerun();
		h2.clock.advance(10000);
		check('定位成功但预报失败：菜单城市=上海', w2.state.menu === '上海', w2.state.menu);
		check('定位成功但预报失败：气泡带城市', w2.state.whisper.indexOf('已定位到上海，暂时取不到天气预报') >= 0);
		check('定位成功但预报失败：热身仍在第 12 秒触发', h2.state.warm === 1, `warm=${h2.state.warm}`);
		check('定位成功但预报失败：城市刷新恰好触发一次渲染', w2.state.ticks === 1, `ticks=${w2.state.ticks}`);

		// 2.3 只重新定位：菜单城市=上海，热身不动
		const h3 = makeHost();
		h3.runEffect();
		h3.clock.advance(2000);
		const w3 = makeWeatherHost(() => Promise.resolve({ kind: 'located', city: '上海', geo: { lat: 31, lon: 121 } }));
		await w3.api.relocateWebWeather();
		h3.rerun();
		h3.clock.advance(10000);
		check('只重新定位：菜单城市=上海', w3.state.menu === '上海', w3.state.menu);
		check('只重新定位：热身仍在第 12 秒触发', h3.state.warm === 1, `warm=${h3.state.warm}`);
		check('只重新定位：城市刷新恰好触发一次渲染', w3.state.ticks === 1, `ticks=${w3.state.ticks}`);

		// 2.4 过期回包：菜单城市不更新
		const w4 = makeWeatherHost(() => new Promise((r) => setTimeout(r, 5)).then(() => ({ city: '广州', temp: 25, kind: 0 })));
		const p4 = w4.api.speakWebWeather();
		genFn.bumpWebWeatherShow(); // 展示号被顶掉
		const w4res = await p4;
		check('过期回包不更新菜单城市', w4.state.menu === '' && w4res === undefined, `menu=${w4.state.menu}`);
		check('过期回包不触发城市渲染', w4.state.ticks === 0, `ticks=${w4.state.ticks}`);

		// ---------- 2.6 手势补播：关闭碎碎念或未就绪时都不许补播（6.2sol 第十三批复核 3） ----------
		const gStart = client.indexOf('const onGesture = () => {');
		check('能切出手势补播回调', gStart > 0, gStart);
		const gEnd = client.indexOf('\t\t\t};', client.indexOf('webAutoVoice("gesture"', gStart)) + 5;
		const gestureSrc = client.slice(gStart, gEnd);
		const gestureFull = allowedSrc + '\n' + gestureSrc;
		check('手势补播复用统一资格并核了就绪', /webAutoVoiceAllowed\(\)/.test(gestureFull) && /wvLoadedRef\.current/.test(gestureFull));
		check('统一资格里核了共享关闭与暂停', /pend\.enabled === false/.test(gestureFull) && /saved\.enabled === false/.test(gestureFull) && /autoPaused/.test(gestureFull));
		const runGesture = (enabled, loaded, blocked, autoPaused, sharedIn) => {
			const calls = [];
			const blockedRef = { current: blocked };
			const blockedRevokeRef = { current: null };
			const sharedG = sharedIn || { autoPaused: !!autoPaused };
			new Function('wvBlockedRef', 'wvBlockedRevokeRef', 'wvPrefsRef', 'wvLoadedRef', 'webAutoVoice', 'webSceneByClock', 'webPrefsShared',
				gestureFull + '\nreturn onGesture;')(blockedRef, blockedRevokeRef, { current: { enabled } }, { current: loaded },
				(kind) => calls.push(kind), () => 'musing', sharedG)();
			return { calls, blocked: blockedRef.current };
		};
		const g1 = runGesture(false, true, true);
		check('关闭碎碎念后点按不补播', g1.calls.length === 0 && g1.blocked === false, `calls=${g1.calls.length}`);
		const g2 = runGesture(true, false, true);
		check('未就绪时点按不补播', g2.calls.length === 0 && g2.blocked === false, `calls=${g2.calls.length}`);
		const g3 = runGesture(true, true, true);
		check('开着且就绪时点按补播一次', g3.calls.length === 1 && g3.blocked === false, `calls=${g3.calls.length}`);
		const g4 = runGesture(true, true, false);
		check('没被拦过就不补播', g4.calls.length === 0, `calls=${g4.calls.length}`);
		const g5 = runGesture(true, true, true, true);
		check('读失败暂停时点按也不补播（6.2sol 第十八批复核 P2-5）', g5.calls.length === 0, `calls=${g5.calls.length}`);
		const g6 = runGesture(true, true, true, false, { autoPaused: false, lastSaved: { enabled: false } });
		check('别页确认关闭后本卡点按不补播（6.2sol 第二十五批复核 P2-3）', g6.calls.length === 0 && g6.blocked === false, `calls=${g6.calls.length}`);
		const g7 = runGesture(true, true, true, false, { autoPaused: false, pendingValues: { enabled: false } });
		check('本卡有待确认的关闭时点按也不补播（同批复核 P2-3）', g7.calls.length === 0 && g7.blocked === false, `calls=${g7.calls.length}`);

		// ---------- 2.5 装载轮次：双端切仅网页，旧偏好不能把热身放出来（6.2sol 第十二批复核 P2） ----------
		const loadStart = client.indexOf('if (!isWebVisible(cfg.display)) return;');
		check('能切出装载 effect', loadStart > 0, loadStart);
		const loadEnd = client.indexOf('}, [cfg.display]);', loadStart) + '}, [cfg.display]);'.length;
		const loadSrc2 = client.slice(client.lastIndexOf('useEffect(() => {', loadStart), loadEnd);
		const sharedSrc = client.slice(client.indexOf('const webRevProof ='), client.indexOf('const webFetchPrefsV2 ='))
			+ client.slice(client.indexOf('const webCommitEmptyStore ='), client.indexOf('/** 恢复草稿只搬'))
			+ client.slice(client.indexOf('const webProbePrefsHost ='), client.indexOf('const webSavePrefs ='))
			+ client.slice(client.indexOf('const webBusySaveOwned ='), client.indexOf('/** 版本证明只认'));
		check('装载夹具使用实际提交和探测逻辑', sharedSrc.includes('const webCommitPrefsSnapshot =') && sharedSrc.includes('const webProbePrefsHost ='));
		check('装载 effect 里先撤掉旧就绪', loadSrc2.indexOf('setWvLoaded(false);') > 0);
		check('装载 effect 提交前验轮次', loadSrc2.includes('const isCurrent = () => alive && epoch === wvLoadEpochRef.current'));
		const markStart = client.indexOf('const webMarkPrefsDirty = (patch, restoring) => {');
		const confirmStart = client.indexOf('/** 宿主明确确认这笔保存成功后');
		const writeStart = client.indexOf('const webWritePrefs = (patch, opts) => {');
		const writeEnd = client.indexOf('/** 菜单里改了待机池');
		check('能切出偏好写入的真实实现（脏表 / 确认 / 串行发送）',
			markStart > 0 && confirmStart > markStart && writeStart > confirmStart && writeEnd > writeStart,
			`${markStart}/${confirmStart}/${writeStart}/${writeEnd}`);
		const prefSrc = client.slice(markStart, client.indexOf('\t\t/* 热身那句的定时器：与周期播报分开存'))
			+ client.slice(writeStart, writeEnd);

		/* 页面级偏好状态：卡片重建时只有它还活着（6.2sol 第十七批复核 P2-1） */
		const makeSharedPrefs = () => ({
			chain: null,
			seq: 0,
			writeSeq: Object.create(null),
			pendingValues: Object.create(null),
			lastSaved: null,
			lastSavedRev: 0,
			snapshotVersioned: false,
			pending: 0,
			saving: 0,
			unsaved: false,
			readState: '',
			readFailed: false,
			rev: 0,
			strict: false,
			holdUntil: 0,
			callSeq: 0,
			lastCallId: 0,
			conflict: false,
			confirmSeq: 0,
			revokeSeq: 0,
			autoPaused: false
		});
		function makeLoadHost(sharedIn) {
			const shared = sharedIn || makeSharedPrefs();
			const clock2 = makeClock();
			const armed = { warm: 0 };
			const windowStub = {
				setTimeout: (fn, ms) => {
					if (ms === 12000) armed.warm += 1;
					return clock2.setTimeout(fn, ms);
				},
				clearTimeout: clock2.clearTimeout,
				setInterval: clock2.setInterval,
				clearInterval: clock2.clearInterval
			};
			const st = { warm: 0, interval: 0, loaded: false, ready: 1, display: 'both' };
		/* 宿主身份桩：null = healthz 拿不到，用例可改 hostStub.now 模拟宿主被换 */
		const hostStub = { now: null };
		/* 宿主探测桩：deferHost 打开后回包由用例手动放行，用来复演迟到 /healthz */
		const hostQ = [];
		let deferHost = false;
			const warmRef = { current: false };
			const warmupRef = { current: 0 };
			const idxRef = { current: null };
			const prefsR = { current: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' } };
			const loadEpochRef = { current: 0 };
			const loadedRef = { current: false };
			const loadedEpochRef = { current: 0 };
			const blockedRef = { current: false };
			const blockedRevokeRef = { current: null };
			const readBaseRef = { current: null };
		const dirtyRef = { current: null };
		const dirtySeqRef = { current: null };
		const dirtyAtLoadRef = { current: null };
		const editsInLoadRef = { current: null };
		const loadOpenRef = { current: false };
		const prefsSnapRef = { current: { rev: -1, storeEpoch: '' } };
		const skinCalls = [];
			let schedClean = [];
			let loadClean = null;
			let needLoad = true;
			let pendingLoaded = null;
			let pendingReady = null;
			const runSched = (snap) => {
				for (const c of schedClean) c();
				schedClean = [];
				const useEffect = (fn) => {
					const c = fn();
					if (typeof c === 'function') schedClean.push(c);
				};
				new Function('useEffect', 'cfg', 'wvReady', 'wvLoaded', 'wvPrefsRef', 'workStatusRef', 'wvWarmedRef', 'wvWarmupRef',
					'webInQuiet', 'webAutoVoice', 'webSceneByClock', 'window', 'console', 'wvAutoVoiceEpochRef', 'wvAudioSourceRef',
					'wvLoadedRef', 'wvLoadedEpochRef', 'wvLoadEpochRef', 'webPrefsShared',
					allowedSrc + '\n' + schedSrc + '\nreturn null;')(useEffect, { display: snap.display }, snap.ready, snap.loaded, prefsR, { current: null },
					warmRef, warmupRef, () => false,
					(kind) => {
						if (kind === 'warmup') st.warm += 1; else st.interval += 1;
					},
					() => 'musing', windowStub, { log() {} },
					{ current: 0 }, { current: null }, loadedRef, loadedEpochRef, loadEpochRef, shared);
			};
			const deferred2 = () => {
				let res;
				let reject;
				const p = new Promise((a, b) => { res = a; reject = b; });
				return { p, res, reject };
			};
			const indexQ = [];
			const prefsQ = [];
			const webLoadIndex = () => { const d = deferred2(); indexQ.push(d); return d.p; };
			/* 第十八批起 webFetchPrefs 回 { status, prefs }：老用例仍可直接塞裸偏好对象 */
			const webFetchPrefs = () => {
				const d = deferred2();
				const legacyBuild = shared.negotiated === 'legacy' ? shared.hostBuild : undefined;
				prefsQ.push({
					res: (v) => d.res({ legacyBuild, ...(v && typeof v === 'object' && typeof v.status === 'string' ? v : { status: 'ok', prefs: v }) })
				});
				return d.p;
			};
			let flushing = false;
			const scheduleAsync = () => { queueMicrotask(() => flush()); };
			const defaults = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
			const webHostIdentity = () => {
				if (!deferHost) return Promise.resolve(hostStub.now);
				const d = deferred2();
				hostQ.push(d);
				return d.p;
			};
			const webNormalizePrefs = (raw) => ({ enabled: true, intervalSec: 90, voiceLang: 'zh', subLang: 'zh',
				menuLang: 'zh', panelLang: '', scale: 1, skin: '', lines: null, ...raw });
			const common = new Function('webPrefsShared', 'WEB_VOICE_DEFAULT', 'webNormalizePrefs', 'webHostIdentity',
				sharedSrc + '\nreturn { webCommitPrefsSnapshot, webProbePrefsHost, webClearPendingDraft, webBusySaveOwned, webGetBusySave, webPrefsStatusText };')(
				shared, defaults, webNormalizePrefs, webHostIdentity);
			const suspend = { n: 0 };
			const runLoad = () => {
				if (loadClean) loadClean();
				const useEffect = (fn) => { loadClean = fn(); };
				new Function('useEffect', 'isWebVisible', 'webLoadIndex', 'webFetchPrefs', 'wvIndexRef', 'wvPrefsRef', 'wvLoadEpochRef',
					'setWvLoaded', 'setWvReady', 'applyWebSkin', 'cfg',
					'wvLoadedRef', 'wvLoadedEpochRef', 'wvBlockedRef', 'wvBlockedRevokeRef', 'wvWarmupRef', 'wvWarmedRef', 'wvPrefsReadBaseRef', 'wvPrefsDirtyRef', 'wvPrefsDirtySeqRef', 'wvPrefsDirtyAtLoadRef', 'wvPrefsEditsInLoadRef', 'wvLoadOpenRef', 'wvPrefsSnapshotRef', 'window', 'webHostIdentity',
					'webPrefsShared', 'webPrefsNotify', 'webPrefsHasPending', 'WEB_VOICE_DEFAULT', 'webCommitPrefsSnapshot', 'webProbePrefsHost', 'webSuspendAutoVoice',
					loadSrc2 + '\nreturn null;')(useEffect, (d) => d !== 'desktop', webLoadIndex, webFetchPrefs, idxRef, prefsR, loadEpochRef,
					(v) => { pendingLoaded = v; scheduleAsync(); }, (v) => { pendingReady = v; scheduleAsync(); }, (id, opts) => { skinCalls.push([id, opts && opts.persist === false ? 'persist:false' : 'persist']); }, { display: st.display },
					loadedRef, loadedEpochRef, blockedRef, blockedRevokeRef, warmupRef, warmRef, readBaseRef, dirtyRef, dirtySeqRef,
				dirtyAtLoadRef, editsInLoadRef, loadOpenRef, prefsSnapRef, windowStub, webHostIdentity,
					shared, () => {}, () => Object.keys(shared.pendingValues || {}).length > 0, defaults,
					common.webCommitPrefsSnapshot, common.webProbePrefsHost, () => { suspend.n += 1; shared.revokeSeq += 1; });
			};
			/* 一次渲染 = 一份 display/ready/loaded 快照；effect 按声明顺序跑（装载先、排程后），
			 * effect 里的 setState 只入队，等这一轮 effect 全跑完才提交下一帧（6.2sol 第十三批复核 5）。 */
			const flush = () => {
				if (flushing) return;
				flushing = true;
				try {
				for (let guard = 0; guard < 12; guard += 1) {
					const snap = { display: st.display, ready: st.ready, loaded: st.loaded };
					if (needLoad) {
						needLoad = false;
						runLoad();
					}
					runSched(snap);
					if (pendingLoaded === null && pendingReady === null) return;
					if (pendingLoaded !== null) { st.loaded = pendingLoaded; pendingLoaded = null; }
					if (pendingReady !== null) {
						st.ready = typeof pendingReady === 'function' ? pendingReady(st.ready) : pendingReady;
						pendingReady = null;
					}
				}
				} finally { flushing = false; }
			};
			/* 模拟生产里的用户写入：改本地值 + 记脏（装载期间还要记进「装载期间编辑」表） */
			const edit = (patch) => {
				prefsR.current = { ...prefsR.current, ...patch };
				if (!dirtyRef.current) dirtyRef.current = Object.create(null);
				if (!dirtySeqRef.current) dirtySeqRef.current = Object.create(null);
				const seq = ++shared.seq;
				for (const k in patch) {
					dirtyRef.current[k] = patch[k];
					dirtySeqRef.current[k] = seq;
					shared.writeSeq[k] = seq;
					shared.pendingValues[k] = patch[k];
				}
				if (loadOpenRef.current) {
					if (!editsInLoadRef.current) editsInLoadRef.current = Object.create(null);
					for (const k in patch) editsInLoadRef.current[k] = patch[k];
				}
			};
			const confirmSaved = (patch) => {
				const dirty = dirtyRef.current;
				if (!dirty) return;
				for (const k in patch) {
					if (dirty[k] !== patch[k]) continue;
					delete dirty[k];
					if (shared.pendingValues[k] === patch[k]) delete shared.pendingValues[k];
				}
			};
			/* 真实偏好写入（webWritePrefs + webConfirmPrefsSaved）：保存结果由用例控制，
			 * 用来验「失败不清脏」「按序号确认」「同一张卡串行」（6.2sol 第十六批复核 P2-1、P2-2）。 */
			const saveQ = [];
			/* 保存桩：记下发送时的基准版本；版本与快照写回交给生产代码的接收规则 */
			const webSavePrefs = (patch, seq, baseRev, contractAtSend) => {
				const d = deferred2();
				saveQ.push({ patch: { ...patch }, seq, baseRev, contractAtSend, res: d.res, reject: d.reject });
				return d.p;
			};
			const mountedRef = { current: true };
			const prefFns = new Function('wvPrefsRef', 'wvPrefsDirtyRef', 'wvPrefsDirtySeqRef',
				'wvLoadOpenRef', 'wvPrefsEditsInLoadRef', 'webSavePrefs', 'WEB_VOICE_DEFAULT',
				'webPrefsShared', 'webPrefsNotify', 'setWvReady', 'webNormalizePrefs', 'webFetchPrefs',
				'window', 'WEB_PREFS_SAVE_TIMEOUT_MS', 'applyWebSkin', 'webSuspendAutoVoice',
				'useRef', 'wvLoadEpochRef', 'wvMountedRef', 'webCommitPrefsSnapshot', 'webClearPendingDraft',
				'webBusySaveOwned', prefSrc + '\nreturn { webWritePrefs, webRereadPrefs };')(prefsR, dirtyRef, dirtySeqRef, loadOpenRef,
				editsInLoadRef, webSavePrefs, { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' },
				shared, () => {}, (v) => { pendingReady = v; scheduleAsync(); }, webNormalizePrefs, webFetchPrefs,
				windowStub, 8000, (id, opts) => { skinCalls.push([id, opts && opts.persist === false ? 'persist:false' : 'persist']); }, () => { suspend.n += 1; shared.revokeSeq += 1; },
				(v) => ({ current: v }), loadEpochRef, mountedRef, common.webCommitPrefsSnapshot, common.webClearPendingDraft, common.webBusySaveOwned);
			const write = prefFns.webWritePrefs;
			const switchTo = (disp) => { st.display = disp; needLoad = true; flush(); };
			return { clock: clock2, st, armed, prefsR, indexQ, prefsQ, switchTo, flush, dirtyRef, dirtySeqRef, hostStub, hostQ, setDeferHost: (v) => { deferHost = v; }, skinCalls,
				dirtyAtLoadRef, editsInLoadRef, loadOpenRef, edit, confirmSaved, write, saveQ, shared, suspend,
				reread: prefFns.webRereadPrefs, getBusySave: common.webGetBusySave, prefsStatus: common.webPrefsStatusText, loadEpochRef, mountedRef };
		}
		const tick = () => new Promise((r) => setTimeout(r, 0));

		// 2.5.1 双端已装载 enabled:true，切到仅网页后新偏好挂住：旧就绪那一帧也不能排热身
		const L = makeLoadHost();
		L.switchTo('both');
		L.indexQ[0].res({ lines: [] });
		await tick();
		check('装载时先问偏好', L.prefsQ.length === 1, String(L.prefsQ.length));
		L.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('双端装载成功后标记就绪', L.st.loaded === true);
		check('双端模式下不排热身（只有仅网页才出声）', L.armed.warm === 0 && L.st.warm === 0, `armed=${L.armed.warm}`);
		L.switchTo('web');
		check('切换后的第一次提交连热身定时器都不能挂上', L.armed.warm === 0 && L.st.warm === 0, `armed=${L.armed.warm}`);
		L.clock.advance(12000);
		check('旧就绪的那一帧不能把热身放出去', L.st.warm === 0, `warm=${L.st.warm}`);
		L.indexQ[1].res({ lines: [] });
		await tick();
		L.clock.advance(12000);
		check('新偏好未到时越过第 12 秒也不开口', L.st.warm === 0, `warm=${L.st.warm}`);
		L.prefsQ[1].res({ enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		L.clock.advance(20000);
		check('新偏好是关闭时，就绪后也不开口', L.st.warm === 0, `warm=${L.st.warm}`);

		// 2.5.2 旧偏好晚回：不能覆盖新偏好
		const M = makeLoadHost();
		M.switchTo('both');
		M.indexQ[0].res({ lines: [] });
		await tick();
		check('双端偏好请求在途', M.prefsQ.length === 1);
		M.switchTo('web');
		await tick();
		M.indexQ[1].res({ lines: [] });
		await tick();
		M.prefsQ[1].res({ enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('新偏好（关闭）已提交', M.st.loaded === true && M.prefsR.current.enabled === false, String(M.prefsR.current.enabled));
		M.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('旧偏好晚回不覆盖新偏好', M.prefsR.current.enabled === false, String(M.prefsR.current.enabled));
		M.clock.advance(20000);
		check('旧偏好晚回也不会排热身', M.st.warm === 0, `warm=${M.st.warm}`);

		// 2.5.3 同一轮里用户刚关掉碎碎念：读回来的旧 GET 不能把开关重新打开
		const N = makeLoadHost();
		N.switchTo('both');
		N.indexQ[0].res({ lines: [] });
		await tick();
		N.edit({ enabled: false });
		N.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('读取期间关掉的碎碎念不会被旧 GET 打开', N.prefsR.current.enabled === false, String(N.prefsR.current.enabled));
		N.clock.advance(20000);
		check('被关掉之后也不会因为旧 GET 排热身', N.st.warm === 0, `warm=${N.st.warm}`);

		// 2.5.4 正向对照：切到仅网页、新偏好也是开启时，热身照常排一次并开口
		const P = makeLoadHost();
		P.switchTo('both');
		P.indexQ[0].res({ lines: [] });
		await tick();
		P.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		P.switchTo('web');
		await tick();
		P.indexQ[1].res({ lines: [] });
		await tick();
		P.prefsQ[1].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('真就绪后热身只排一次', P.armed.warm === 1 && P.st.warm === 0, `armed=${P.armed.warm}`);
		P.clock.advance(12000);
		check('第 12 秒热身说了一句', P.st.warm === 1, `warm=${P.st.warm}`);

		// 2.5.5 读取期间「先开再关」回到同一个值：值比较认不出，脏表要认得出（6.2sol 第十四批复核 1）
		const Q = makeLoadHost();
		Q.switchTo('both');
		Q.indexQ[0].res({ lines: [] });
		await tick();
		Q.edit({ enabled: true });
		Q.edit({ enabled: false });
		Q.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('读取期间先开再关，最终仍保持关', Q.prefsR.current.enabled === false, String(Q.prefsR.current.enabled));
		Q.clock.advance(20000);
		check('先开再关之后也不会开口', Q.st.warm === 0, `warm=${Q.st.warm}`);

		// 2.5.6 形象：合并后的 skin 要生效，且装载只应用界面、不写回宿主（同批 2）
		const R = makeLoadHost();
		R.switchTo('both');
		R.indexQ[0].res({ lines: [] });
		await tick();
		R.edit({ skin: 'cyber' });
		R.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('旧 GET 的形象不覆盖用户刚换的那张', R.prefsR.current.skin === 'cyber', String(R.prefsR.current.skin));
		check('装载只把合并后的形象应用到界面',
			R.skinCalls.length === 1 && R.skinCalls[0][0] === 'cyber' && R.skinCalls[0][1] === 'persist:false',
			JSON.stringify(R.skinCalls));

		// 2.5.7 上一轮还没确认的编辑要跨装载保留：保存没落地就切模式，旧 GET 带不回旧开关（6.2sol 第十五批复核 1）
		const S = makeLoadHost();
		S.switchTo('both');
		S.indexQ[0].res({ lines: [] });
		await tick();
		S.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		S.edit({ enabled: false });
		S.switchTo('web');
		await tick();
		S.indexQ[1].res({ lines: [] });
		await tick();
		S.prefsQ[1].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('未确认的编辑跨装载保留（旧 GET 带不回开）', S.prefsR.current.enabled === false, String(S.prefsR.current.enabled));
		S.clock.advance(20000);
		check('跨模式保留后也不会开口', S.st.warm === 0, `warm=${S.st.warm}`);

		// 2.5.8 装载期间保存确认（脏表被清）也不能丢本地值：靠装载开始时的快照（同批 1）
		const W = makeLoadHost();
		W.switchTo('both');
		await tick();
		W.edit({ enabled: false });
		W.confirmSaved({ enabled: false });
		W.indexQ[0].res({ lines: [] });
		await tick();
		W.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('保存确认后装载仍保留本地值', W.prefsR.current.enabled === false, String(W.prefsR.current.enabled));

		// 2.5.9 宿主写盘失败（HTTP 200 + {ok:false}）不能当成确认：脏字段留着，切模式后旧 GET 带不回开（6.2sol 第十六批 P2-1）
		const F = makeLoadHost();
		F.switchTo('both');
		await tick();
		F.indexQ[0].res({ lines: [] });
		await tick();
		F.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		F.write({ enabled: false });
		await tick();
		check('偏好写入真的发出了保存请求', F.saveQ.length === 1, `save=${F.saveQ.length}`);
		F.saveQ[0].res(null);
		await tick();
		check('写盘失败不清未确认字段', !!F.dirtyRef.current && F.dirtyRef.current.enabled === false,
			JSON.stringify(F.dirtyRef.current));
		F.switchTo('web');
		await tick();
		F.indexQ[1].res({ lines: [] });
		await tick();
		F.prefsQ[1].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('写盘失败后切模式仍保持关', F.prefsR.current.enabled === false, String(F.prefsR.current.enabled));
		F.clock.advance(20000);
		check('写盘失败后切模式不会重新开口', F.st.warm === 0, `warm=${F.st.warm}`);
		/* 宿主回包本身的失败契约：HTTP 200 + { ok:false } 必须归一成 null（同批 P2-1） */
		const webNormalizePrefsStub = (raw) => ({ enabled: true, intervalSec: 90, lines: null, menuLang: 'zh', panelLang: '', voiceLang: 'zh', subLang: 'zh', scale: 1, skin: 'official', ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) });
		const saveStart = client.indexOf('const webSavePrefs = async (patch, seq, baseRev, contractAtSend) => {');
		const saveEnd = client.indexOf('/** 素材自检', saveStart);
		check('能切出 webSavePrefs', saveStart > 0 && saveEnd > saveStart, `${saveStart}/${saveEnd}`);
		const saveSrc = client.slice(saveStart, client.lastIndexOf('};', saveEnd) + 2);
		const makeSaveShared = () => ({ strict: false, rev: 0 });
		/* webSavePrefs 切片从函数本身开始，版本证明要从外面递进去（6.2sol 第三十批复核 1）。 */
		const webRevProofArg = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
		const runSave = (reply) => new Function('fetch', 'WEB_VOICE_API', 'window', 'webPrefsEpoch', 'webPrefsShared', 'webNormalizePrefs', 'webRevProof', saveSrc + '\nreturn webSavePrefs;')(
			async () => ({ ok: true, json: async () => reply }), '/api',
			{ setTimeout: () => 0, clearTimeout: () => {} }, 'test-epoch', makeSaveShared(), webNormalizePrefsStub, webRevProofArg)({ enabled: false }, 1, false);
		const savedBad = await runSave({ ok: false, error: 'EACCES' });
		check('宿主写盘失败回 {ok:false} 时算保存失败', savedBad === null, String(savedBad));
		const savedOk = await runSave({ ok: true, prefs: { enabled: false }, rev: 3 });
		check('宿主确认成功才带回偏好', !!savedOk && !!savedOk.prefs && savedOk.prefs.enabled === false, JSON.stringify(savedOk));
		const savedMixed = await runSave({ ok: false, prefs: { enabled: true } });
		check('{ok:false} 即使带了 prefs 也按失败算', savedMixed === null, JSON.stringify(savedMixed));
		const savedStale = await runSave({ ok: false, stale: true, rev: 4, error: 'stale prefs seq' });
		check('被宿主判迟到时回 {stale:true}', !!savedStale && savedStale.stale === true, JSON.stringify(savedStale));
		/* 基准版本由调用方钉住、随请求体发出（同批复核 P2-2） */
		let sentBody = null;
		const savedBase = await new Function('fetch', 'WEB_VOICE_API', 'window', 'webPrefsEpoch', 'webPrefsShared', 'webNormalizePrefs', 'webRevProof', saveSrc + '\nreturn webSavePrefs;')(
			async (url, init) => { sentBody = init && init.body ? JSON.parse(init.body) : null; return { ok: true, json: async () => ({ ok: true, prefs: { enabled: false }, rev: 5 }) }; }, '/api',
			{ setTimeout: () => 0, clearTimeout: () => {} }, 'test-epoch', makeSaveShared(), webNormalizePrefsStub, webRevProofArg)({ enabled: false }, 1, 7);
		check('基准版本随请求体发出', !!sentBody && sentBody.__prefsBaseRev === 7, String(sentBody && sentBody.__prefsBaseRev));
		check('成功回包带回版本与快照', !!savedBase && savedBase.rev === 5 && savedBase.prefs.enabled === false, JSON.stringify(savedBase));

		// 2.5.10 关 A → 开 B → 关 C：首笔同值确认不许删掉末笔（6.2sol 第十六批 P2-2）
		const T = makeLoadHost();
		T.write({ enabled: false });
		T.write({ enabled: true });
		T.write({ enabled: false });
		await tick();
		check('同一张卡的偏好保存串行发送', T.saveQ.length === 1, `save=${T.saveQ.length}`);
		T.saveQ[0].res({ prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' } });
		await tick();
		check('首笔同值确认不删末笔编辑', !!T.dirtyRef.current && T.dirtyRef.current.enabled === false,
			JSON.stringify(T.dirtyRef.current));
		check('首笔确认后接着发第二笔', T.saveQ.length === 2, `save=${T.saveQ.length}`);
		T.saveQ[1].res({ prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' } });
		await tick();
		check('第二笔确认也不删末笔', !!T.dirtyRef.current && T.dirtyRef.current.enabled === false,
			JSON.stringify(T.dirtyRef.current));
		check('第二笔确认后接着发第三笔', T.saveQ.length === 3, `save=${T.saveQ.length}`);
		T.saveQ[2].res({ prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' } });
		await tick();
		check('末笔确认后才清掉未确认标记', !T.dirtyRef.current || !('enabled' in T.dirtyRef.current),
			JSON.stringify(T.dirtyRef.current));
		check('本地值停在末笔（关）', T.prefsR.current.enabled === false, String(T.prefsR.current.enabled));

		// 2.5.11 真实接线：旧轮 POST 挂着 → 新轮 GET 先读到旧值 → 放行 POST 确认 → 放行 GET（6.2sol 第十六批六问 1）
		const V = makeLoadHost();
		V.switchTo('both');
		await tick();
		V.indexQ[0].res({ lines: [] });
		await tick();
		V.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		V.write({ enabled: false });
		await tick();
		V.switchTo('web');
		await tick();
		V.indexQ[1].res({ lines: [] });
		await tick();
		V.saveQ[0].res({ prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' } });
		await tick();
		check('旧轮 POST 确认后脏表已清', !V.dirtyRef.current || !('enabled' in V.dirtyRef.current),
			JSON.stringify(V.dirtyRef.current));
		V.prefsQ[1].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('旧轮 POST 确认后，新轮旧 GET 仍交回本地关', V.prefsR.current.enabled === false,
			String(V.prefsR.current.enabled));
		V.clock.advance(20000);
		check('这条真实接线也不会重新开口', V.st.warm === 0, `warm=${V.st.warm}`);

		// 2.5.12 卡片重建：旧卡那笔迟到的 POST 不能盖过新卡已保存的偏好（6.2sol 第十七批复核 P2-1）
		const sharedPage = makeSharedPrefs();
		const A = makeLoadHost(sharedPage);
		A.write({ voiceLang: 'ja' });
		await tick();
		check('旧卡这一笔先进页面级队列', A.saveQ.length === 1, `save=${A.saveQ.length}`);
		/* 切模式 = 卡片重建：脏表与 refs 都是新的，只有页面级 webPrefsShared 还在 */
		const B = makeLoadHost(sharedPage);
		B.write({ voiceLang: 'en' });
		await tick();
		check('新卡的保存排在旧卡后面，不抢跑', B.saveQ.length === 0 && sharedPage.pending === 2,
			`save=${B.saveQ.length} pending=${sharedPage.pending}`);
		A.saveQ[0].res({ prefs: { voiceLang: 'ja' } });
		await tick();
		check('旧卡确认后新卡这一笔才发出', B.saveQ.length === 1, `save=${B.saveQ.length}`);
		check('旧卡的迟到确认不会动新卡的待确认编辑', !!B.dirtyRef.current && B.dirtyRef.current.voiceLang === 'en',
			JSON.stringify(B.dirtyRef.current));
		B.saveQ[0].res({ prefs: { voiceLang: 'en' } });
		await tick();
		check('最终落盘的是新卡这一笔', !!sharedPage.lastSaved && sharedPage.lastSaved.voiceLang === 'en',
			String(sharedPage.lastSaved && sharedPage.lastSaved.voiceLang));
		check('两笔都结算后队列清空', sharedPage.pending === 0, `pending=${sharedPage.pending}`);

		// 2.5.12b 旧卡的回包只能淘汰旧队列，不能把 holdUntil 推过新卡已排队的编辑（6.2sol 第三十四批 P2#3）
		const sharedH = makeSharedPrefs();
		const HA = makeLoadHost(sharedH);
		HA.write({ voiceLang: 'ja' });
		await tick();
		const HB = makeLoadHost(sharedH);
		HB.write({ voiceLang: 'en' });
		await tick();
		check('新卡这笔排在旧卡后面', HB.saveQ.length === 0 && sharedH.pending === 2,
			`save=${HB.saveQ.length} pending=${sharedH.pending}`);
		HA.saveQ[0].res({ hostChanged: true });
		await tick();
		check('旧卡回包只淘汰旧队列，holdUntil 停在旧卡这一笔', sharedH.holdUntil === 1, `holdUntil=${sharedH.holdUntil}`);

		// 2.5.12c 跨宿主第一笔编辑独立排队：旧代次在途不能拦住新宿主（6.2sol 第三十五批复核 P2#2/Q4）
		const sharedGen2 = makeSharedPrefs();
		sharedGen2.hostGen = 0;
		const GenA = makeLoadHost(sharedGen2);
		GenA.write({ voiceLang: 'ja' });
		await tick();
		check('旧代次的笔挂在队列里', GenA.saveQ.length === 1 && sharedGen2.pending === 1,
			`save=${GenA.saveQ.length} pending=${sharedGen2.pending}`);
		sharedGen2.hostGen = 1;
		const GenB = makeLoadHost(sharedGen2);
		GenB.write({ voiceLang: 'en' });
		await tick();
		check('新宿主的第一笔编辑不等旧代次在途', GenB.saveQ.length === 1 && sharedGen2.pending === 2,
			`save=${GenB.saveQ.length} pending=${sharedGen2.pending}`);
		GenA.saveQ[0].res({ prefs: { voiceLang: 'ja' } });
		GenB.saveQ[0].res({ prefs: { voiceLang: 'en' } });
		await tick();
		check('两代次各自结算后队列清空', sharedGen2.pending === 0, `pending=${sharedGen2.pending}`);

		// 2.5.12d 普通装载提交前再核存储域：后台换库后旧库回包不能覆盖新库快照（6.2sol 第三十九批复核 P2#1）
		const L1 = makeLoadHost();
		L1.shared.hostGen = 1;
		L1.shared.instanceId = 'pi-b';
		L1.shared.storeEpoch = 'se-b';
		L1.shared.lastSaved = { enabled: true, intervalSec: 180, voiceLang: 'en', subLang: 'zh', skin: 'official' };
		L1.shared.lastSavedStore = 'se-b';
		L1.shared.lastSavedRev = 1;
		L1.shared.rev = 1;
		L1.switchTo('both');
		L1.indexQ[0].res({ lines: [] });
		await tick();
		const staleA = { status: 'ok', prefs: { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' }, rev: 5, contract: true, versioned: true, instanceId: 'pi-a', storeEpoch: 'se-b', genAtFetch: 0 };
		L1.prefsQ[0].res(staleA);
		await tick();
		check('换库后旧库回包不覆盖新库快照', L1.shared.lastSaved.voiceLang === 'en' && L1.shared.lastSavedRev === 1,
			JSON.stringify({ v: L1.shared.lastSaved && L1.shared.lastSaved.voiceLang, r: L1.shared.lastSavedRev }));
		L1.prefsQ[1].res(staleA);
		await tick();
		check('提交前换库的装载不标就绪', L1.st.loaded === false, String(L1.st.loaded));

		// 2.5.12f 同宿主代次、不同存储代次：回包也不能落地（6.2sol 第三十九批复核 P2#1）
		const L3 = makeLoadHost();
		L3.shared.hostGen = 1;
		L3.shared.instanceId = 'pi-b';
		L3.shared.storeEpoch = 'se-b';
		L3.shared.lastSaved = { enabled: true, intervalSec: 180, voiceLang: 'en', subLang: 'zh', skin: 'official' };
		L3.shared.lastSavedStore = 'se-b';
		L3.shared.lastSavedRev = 1;
		L3.shared.rev = 1;
		L3.switchTo('both');
		L3.indexQ[0].res({ lines: [] });
		await tick();
		const staleB = { status: 'ok', prefs: { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' }, rev: 5, contract: true, versioned: true, instanceId: 'pi-a', storeEpoch: 'se-a', genAtFetch: 1 };
		L3.prefsQ[0].res(staleB);
		await tick();
		L3.prefsQ[1].res(staleB);
		await tick();
		check('同代次不同存储的回包不覆盖当前快照', L3.shared.lastSaved.voiceLang === 'en' && L3.st.loaded === false,
			JSON.stringify({ v: L3.shared.lastSaved && L3.shared.lastSaved.voiceLang, loaded: L3.st.loaded }));

		// 2.5.12g 保存确认后归档草稿不再复活（6.2sol 第四十批复核 P2#2）
		const G2 = makeLoadHost();
		G2.switchTo('both');
		await tick();
		G2.indexQ[0].res({ lines: [] });
		await tick();
		G2.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		G2.shared.storeEpoch = 'se-a';
		G2.shared.pendingArchived = { 'se-a': { values: { enabled: false }, stores: { enabled: 'se-a' } } };
		G2.write({ enabled: true });
		await tick();
		G2.saveQ[0].res({ prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1 });
		await tick();
		check('保存确认后归档里的同字段草稿被删掉',
			!(G2.shared.pendingArchived['se-a'].values.enabled),
			JSON.stringify(G2.shared.pendingArchived));

		// 2.5.12h 空库确认后，新编辑的基准版本从 0 起（6.2sol 第四十二批复核 P2#3 ①）
		const E2 = makeLoadHost();
		E2.switchTo('both');
		await tick();
		E2.indexQ[0].res({ lines: [] });
		await tick();
		E2.prefsQ[0].res({ status: 'missing', rev: 0, prefs: null, contract: true, versioned: true, storeEpoch: 'se-empty-9' });
		await tick();
		E2.write({ enabled: true });
		await tick();
		check('空库确认后新编辑从 baseRev 0 发出',
			E2.saveQ.length === 1 && E2.saveQ[0].baseRev === 0,
			JSON.stringify({ saves: E2.saveQ.length, baseRev: E2.saveQ[0] && E2.saveQ[0].baseRev }));

		// 2.5.12e 版本重读途中换库：host_changed 结束本轮提交，不拿旧库快照标记就绪（6.2sol 第三十九批复核 P2#2）
		const L2 = makeLoadHost();
		L2.shared.hostGen = 0;
		L2.shared.instanceId = 'pi-a';
		L2.shared.storeEpoch = 'se-a';
		L2.shared.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' };
		L2.shared.lastSavedStore = 'se-a';
		L2.shared.lastSavedRev = 5;
		L2.shared.rev = 5;
		L2.shared.strict = true;
		L2.shared.snapshotVersioned = true;
		L2.switchTo('both');
		L2.indexQ[0].res({ lines: [] });
		await tick();
		L2.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' }, rev: 2, contract: true, versioned: true, storeEpoch: 'se-a', genAtFetch: 0 });
		await tick();
		check('旧版本先触发一次重读', L2.prefsQ.length === 2, String(L2.prefsQ.length));
		L2.prefsQ[1].res({ status: 'host_changed', prefs: null, rev: null, contract: false, versioned: false, hostChanged: true });
		await tick();
		check('重读途中换库时不标就绪、不暂停共享已确认快照', L2.st.loaded === false && L2.shared.autoPaused === false,
			JSON.stringify({ loaded: L2.st.loaded, paused: L2.shared.autoPaused }));

		// 2.5.12i 已就绪的新库不被过期装载的失败分支带成 read_error（6.2sol 第四十二批复核 P2#3 ③）
		const L4 = makeLoadHost();
		L4.shared.hostGen = 0;
		L4.shared.instanceId = 'pi-a';
		L4.shared.storeEpoch = 'se-a';
		L4.shared.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' };
		L4.shared.lastSavedStore = 'se-a';
		L4.shared.lastSavedRev = 1;
		L4.shared.rev = 1;
		L4.shared.strict = true;
		L4.shared.snapshotVersioned = true;
		L4.switchTo('both');
		L4.indexQ[0].res({ lines: [] });
		await tick();
		/* 另一张卡先提交新库，随后旧卡取得原来那份回包。 */
		L4.shared.hostGen = 1;
		L4.shared.instanceId = 'pi-b';
		L4.shared.storeEpoch = 'se-b';
		L4.shared.lastSaved = { enabled: true, intervalSec: 180, voiceLang: 'en', subLang: 'zh', skin: 'official' };
		L4.shared.lastSavedStore = 'se-b';
		L4.shared.lastSavedRev = 1;
		L4.shared.rev = 1;
		L4.shared.readState = 'ok';
		L4.shared.readFailed = false;
		L4.shared.autoPaused = false;
		L4.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 180, voiceLang: 'ja', subLang: 'zh', skin: 'official' }, rev: 1, contract: true, versioned: true, instanceId: 'pi-a', storeEpoch: 'se-a', genAtFetch: 0 });
		await tick();
		L4.prefsQ[1].res({ status: 'host_changed', hostChanged: true });
		await tick();
		check('已就绪的新库不被过期装载的失败分支带成 read_error',
			L4.shared.readState === 'ok' && L4.shared.readFailed === false && L4.shared.autoPaused === false &&
			L4.shared.lastSaved && L4.shared.lastSaved.voiceLang === 'en' && L4.st.loaded === false,
			JSON.stringify({ state: L4.shared.readState, failed: L4.shared.readFailed, paused: L4.shared.autoPaused, lang: L4.shared.lastSaved && L4.shared.lastSaved.voiceLang, loaded: L4.st.loaded }));

		// 2.5.12j 重读中间分支换库：只结束本卡装载，不把已就绪的新库带成 read_error（6.2sol 第四十三批复核 P2#3）
		const L5 = makeLoadHost();
		L5.shared.hostGen = 0;
		L5.shared.instanceId = 'pi-a';
		L5.shared.storeEpoch = 'se-a';
		L5.shared.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' };
		L5.shared.lastSavedStore = 'se-a';
		L5.shared.lastSavedRev = 5;
		L5.shared.rev = 5;
		L5.shared.strict = true;
		L5.shared.snapshotVersioned = true;
		L5.switchTo('both');
		L5.indexQ[0].res({ lines: [] });
		await tick();
		L5.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 60, voiceLang: 'ja', subLang: 'zh', skin: 'official' }, rev: 2, contract: true, versioned: true, storeEpoch: 'se-a', genAtFetch: 0 });
		await tick();
		/* 重读在途时，另一张卡已经把页面带进已确认的新库并恢复播报 */
		L5.shared.hostGen = 1; L5.shared.instanceId = 'pi-b'; L5.shared.storeEpoch = 'se-b';
		L5.shared.lastSaved = { enabled: true, intervalSec: 180, voiceLang: 'en', subLang: 'zh', skin: 'official' };
		L5.shared.lastSavedStore = 'se-b'; L5.shared.lastSavedRev = 1; L5.shared.rev = 1;
		L5.shared.readState = 'ok'; L5.shared.readFailed = false; L5.shared.autoPaused = false;
		L5.prefsQ[1].res({ status: 'host_changed', prefs: null, rev: null, contract: false, versioned: false, hostChanged: true });
		await tick();
		check('重读中间分支换库只结束本卡装载，不把新库带成 read_error',
			L5.shared.readState === 'ok' && L5.shared.readFailed === false && L5.shared.autoPaused === false &&
			L5.shared.lastSaved && L5.shared.lastSaved.voiceLang === 'en' && L5.st.loaded === false,
			JSON.stringify({ state: L5.shared.readState, failed: L5.shared.readFailed, paused: L5.shared.autoPaused, lang: L5.shared.lastSaved && L5.shared.lastSaved.voiceLang, loaded: L5.st.loaded }));

		// 2.5.12k 旧宿主切换：开新的 legacy 临时域，旧草稿留原域（6.2sol 第四十三批复核 P2#2）
		const V2 = makeLoadHost();
		const sh2 = V2.shared;
		sh2.negotiated = 'legacy';
		sh2.v2 = false; sh2.v2Known = true; sh2.strict = false;
		sh2.hostGen = 2;
		sh2.instanceId = '';
		sh2.storeEpoch = 'legacy';
		sh2.hostBuild = 'build-A';
		sh2.legacyBuild = 'build-A';
		sh2.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'zh', subLang: 'zh', skin: 'official' };
		sh2.lastSavedRev = 0;
		sh2.lastSavedStore = 'legacy';
		sh2.snapshotVersioned = false;
		sh2.pendingValues = { voiceLang: 'ja' };
		sh2.pendingStore = { voiceLang: 'legacy' };
		sh2.pendingArchived = Object.create(null);
		/* 页面开着时旧宿主 A 被换回 B：A 的待确认草稿不能压住 B 已确认的值 */
		V2.hostStub.now = 'build-B';
		V2.switchTo('both');
		await tick();
		V2.indexQ[0].res({ lines: [] });
		await tick();
		V2.prefsQ[0].res({ enabled: true, intervalSec: 60, voiceLang: 'zh', subLang: 'zh', skin: 'official' });
		await tick();
		check('旧宿主切换开新的 legacy 临时域，旧草稿留原域',
			sh2.storeEpoch === 'legacy@3' && !!sh2.pendingArchived['legacy'] && sh2.pendingArchived['legacy'].values.voiceLang === 'ja' &&
			sh2.pendingValues.voiceLang === undefined,
			JSON.stringify({ store: sh2.storeEpoch, draft: sh2.pendingValues, arch: sh2.pendingArchived['legacy'] && sh2.pendingArchived['legacy'].values }));

		// 2.5.12n 两张卡共用一轮探测：先到的有效结论要能被采纳（6.2sol 第四十五批复核 P2-2）
		{
			const sharedP = makeSharedPrefs();
			const A = makeLoadHost(sharedP);
			const B = makeLoadHost(sharedP);
			A.setDeferHost(true);
			B.setDeferHost(true);
			A.switchTo('both');
			B.switchTo('both');
			A.indexQ[0].res({ lines: [] });
			B.indexQ[0].res({ lines: [] });
			await tick();
			check('两张卡都发出了宿主探测', A.hostQ.length === 1 && B.hostQ.length === 1,
				JSON.stringify({ a: A.hostQ.length, b: B.hostQ.length }));
			A.hostQ[0].res('build-B');
			await tick();
			check('先到的有效探测被采纳，不被后一张卡的在途探测作废',
				sharedP.hostBuild === 'build-B', String(sharedP.hostBuild));
			check('探测序号记到共享代次上', sharedP.hostProbeGen === (sharedP.hostGen || 0),
				JSON.stringify({ probeGen: sharedP.hostProbeGen, hostGen: sharedP.hostGen }));
			B.hostQ[0].res('build-B');
			await tick();
		}
		// 2.5.12o 探测 await 期间卡片换轮次：旧卡不能再发首读（6.2sol 第四十五批复核 P2-3）
		{
			const L = makeLoadHost();
			L.setDeferHost(true);
			L.switchTo('both');
			L.indexQ[0].res({ lines: [] });
			await tick();
			check('旧卡已挂起在宿主探测上', L.hostQ.length === 1 && L.prefsQ.length === 0,
				JSON.stringify({ host: L.hostQ.length, prefs: L.prefsQ.length }));
			/* 卡片卸载 / 换轮次：旧 effect 的清理把 alive 置 false，再放行旧探测 */
			L.switchTo('desktop');
			L.hostQ[0].res('build-X');
			await tick();
			check('卸载后的旧卡不再发起偏好读取', L.prefsQ.length === 0, String(L.prefsQ.length));
			L.switchTo('both');
			L.indexQ[1].res({ lines: [] });
			await tick();
			L.hostQ[1].res('build-X');
			await tick();
			check('新轮次照常读取偏好', L.prefsQ.length === 1, String(L.prefsQ.length));
		}
		// 2.5.15 卡片重建后待确认的关闭值要跟着新卡生效：旧卡那笔还没回来，新卡 GET 读到旧的开启（6.2sol 第十八批复核 P2-1）
		const sharedPending = makeSharedPrefs();
		const PA = makeLoadHost(sharedPending);
		PA.write({ enabled: false });
		await tick();
		check('旧卡这一笔挂在页面级队列里', PA.saveQ.length === 1 && sharedPending.pendingValues.enabled === false,
			`save=${PA.saveQ.length} pending=${JSON.stringify(sharedPending.pendingValues)}`);
		const PB = makeLoadHost(sharedPending);
		PB.switchTo('web');
		await tick();
		PB.indexQ[0].res({ lines: [] });
		await tick();
		PB.prefsQ[0].res({ enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' });
		await tick();
		check('新卡装载时旧 GET 的开启盖不住待确认的关闭', PB.prefsR.current.enabled === false,
			String(PB.prefsR.current.enabled));
		check('新卡装载后也不排热身', PB.armed.warm === 0 && PB.st.warm === 0, `armed=${PB.armed.warm}`);
		PA.saveQ[0].res({ prefs: { enabled: false } });
		await tick();
		check('旧卡确认后新卡仍保持关', PB.prefsR.current.enabled === false, String(PB.prefsR.current.enabled));
		PB.clock.advance(20000);
		check('这条路径也不会开口', PB.st.warm === 0, `warm=${PB.st.warm}`);

		// 2.5.13 偏好读失败且没有上次确认值：用默认值兜底，但暂停自动播报（6.2sol 第十七批复核六问 5）
		const RD = makeLoadHost();
		RD.switchTo('web');
		RD.indexQ[0].res({ lines: [] });
		await tick();
		RD.prefsQ[0].res({ ok: false, status: 'read_error', error: 'EACCES' });
		await tick();
		check('读失败也算装载完成', RD.st.loaded === true, String(RD.st.loaded));
		check('读失败时界面知道偏好未读取', RD.shared.readFailed === true && RD.shared.autoPaused === true,
			`readFailed=${RD.shared.readFailed} autoPaused=${RD.shared.autoPaused}`);
		check('读失败时用默认值兜底', RD.prefsR.current.enabled === true, String(RD.prefsR.current.enabled));
		RD.clock.advance(12000);
		RD.clock.advance(15000);
		check('读失败时热身与周期都不开口', RD.st.warm === 0 && RD.st.interval === 0,
			`warm=${RD.st.warm} interval=${RD.st.interval}`);

		// 2.5.14 读失败但有上次确认值：沿用上次的值，自动播报照常（同六问 5）
		const sharedLast = makeSharedPrefs();
		sharedLast.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official', voiceLang: 'zh', menuLang: 'zh', panelLang: 'zh', scale: 1 };
		const RE = makeLoadHost(sharedLast);
		RE.switchTo('web');
		RE.indexQ[0].res({ lines: [] });
		await tick();
		RE.prefsQ[0].res({ ok: false, status: 'read_error', error: 'EIO' });
		await tick();
		check('有上次确认值时不再暂停播报', RE.shared.readFailed === true && RE.shared.autoPaused === false,
			`readFailed=${RE.shared.readFailed} autoPaused=${RE.shared.autoPaused}`);
		RE.clock.advance(12000);
		check('沿用上次确认值时热身照常开口', RE.st.warm === 1, `warm=${RE.st.warm}`);

		// 2.5.16 旧宿主裸 {} 分不清首次与读失败：按未知处理，暂停自动播报（6.2sol 第十八批复核 P2-3）
		const UN = makeLoadHost();
		UN.switchTo('web');
		UN.indexQ[0].res({ lines: [] });
		await tick();
		UN.prefsQ[0].res({ status: 'unknown', prefs: null });
		await tick();
		check('旧宿主空对象按未知处理', UN.shared.readState === 'unknown' && UN.shared.readFailed === true,
			`state=${UN.shared.readState} readFailed=${UN.shared.readFailed}`);
		check('未知状态且没有上次确认值时暂停播报', UN.shared.autoPaused === true, String(UN.shared.autoPaused));
		UN.clock.advance(12000);
		UN.clock.advance(15000);
		check('未知状态时不自动开口', UN.st.warm === 0 && UN.st.interval === 0, `warm=${UN.st.warm}`);

		// 2.5.17 成功 GET 也要刷新「上次确认值」：之后的读失败沿用最近一次读到的关闭（同批复核 P2-3）
		const sharedG = makeSharedPrefs();
		sharedG.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const GG = makeLoadHost(sharedG);
		GG.switchTo('web');
		await tick();
		GG.indexQ[0].res({ lines: [] });
		await tick();
		GG.prefsQ[0].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2 });
		await tick();
		check('成功 GET 会刷新上次确认值', !!sharedG.lastSaved && sharedG.lastSaved.enabled === false,
			JSON.stringify(sharedG.lastSaved));
		GG.switchTo('desktop');
		await tick();
		GG.switchTo('web');
		await tick();
		GG.indexQ[1].res({ lines: [] });
		await tick();
		GG.prefsQ[1].res({ status: 'read_error', prefs: null });
		await tick();
		check('之后读失败沿用最近一次成功 GET 的关闭值', GG.prefsR.current.enabled === false,
			String(GG.prefsR.current.enabled));
		check('有上次确认值时不暂停播报', GG.shared.autoPaused === false, String(GG.shared.autoPaused));

		// 2.5.18 未保存标记要按页面级待确认字段算：B 成功保存别的字段不能清掉 A 的失败（同批复核 P2-4）
		const sharedU = makeSharedPrefs();
		const UA = makeLoadHost(sharedU);
		UA.write({ enabled: false });
		await tick();
		UA.saveQ[0].res(null);
		await tick();
		check('A 失败后页面级仍说未保存', sharedU.unsaved === true && sharedU.pendingValues.enabled === false,
			`unsaved=${sharedU.unsaved} pending=${JSON.stringify(sharedU.pendingValues)}`);
		const UB = makeLoadHost(sharedU);
		UB.write({ menuLang: 'en' });
		await tick();
		check('B 这一笔排在 A 之后', UB.saveQ.length === 1, `save=${UB.saveQ.length}`);
		UB.saveQ[0].res({ prefs: { menuLang: 'en' } });
		await tick();
		check('B 成功保存别的字段也不能清掉 A 的未保存标记', sharedU.unsaved === true,
			`unsaved=${sharedU.unsaved} pending=${JSON.stringify(sharedU.pendingValues)}`);

		// 2.5.19 A 保存确认先到、B 的旧 GET 后回：版本只能向前，不能把刚关掉的重新打开（6.2sol 第十九批复核 P2-1）
		const sharedPost = makeSharedPrefs();
		sharedPost.strict = true;
		const CPA = makeLoadHost(sharedPost);
		CPA.write({ enabled: false });
		await tick();
		check('旧卡把关闭发出去', CPA.saveQ.length === 1 && sharedPost.pendingValues.enabled === false,
			`save=${CPA.saveQ.length} pending=${JSON.stringify(sharedPost.pendingValues)}`);
		CPA.saveQ[0].res({ ok: true, prefs: { enabled: false }, rev: 1 });
		await tick();
		check('旧卡确认后页面级记住关闭与版本 1', !!sharedPost.lastSaved && sharedPost.lastSaved.enabled === false && sharedPost.rev === 1,
			`lastSaved=${JSON.stringify(sharedPost.lastSaved)} rev=${sharedPost.rev}`);
		const CPB = makeLoadHost(sharedPost);
		CPB.switchTo('web');
		await tick();
		CPB.indexQ[0].res({ lines: [] });
		await tick();
		CPB.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0 });
		await tick();
		check('旧 GET 被丢弃并重新读取', CPB.prefsQ.length === 2 && CPB.st.loaded === false, `q=${CPB.prefsQ.length} loaded=${CPB.st.loaded}`);
		CPB.prefsQ[1].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1 });
		await tick();
		check('旧 GET 的开启不能盖掉更新的确认值', CPB.prefsR.current.enabled === false, String(CPB.prefsR.current.enabled));
		check('版本没有被旧 GET 退回去', sharedPost.rev === 1, String(sharedPost.rev));
		CPB.clock.advance(12000);
		check('旧 GET 之后热身也不开口', CPB.st.warm === 0 && CPB.armed.warm === 0,
			`warm=${CPB.st.warm} armed=${CPB.armed.warm}`);

		// 2.5.20 反序：旧 GET 先读到关、随后别的卡把开存进去，最后仍以较新的确认值为准（同批复核 P2-1）
		const sharedOrder = makeSharedPrefs();
		sharedOrder.strict = true;
		const CPOD = makeLoadHost(sharedOrder);
		CPOD.switchTo('web');
		await tick();
		CPOD.indexQ[0].res({ lines: [] });
		await tick();
		const heldGet = CPOD.prefsQ[0];
		const CPOE = makeLoadHost(sharedOrder);
		CPOE.write({ enabled: true });
		await tick();
		check('另一张卡把开送出去', CPOE.saveQ.length === 1, `save=${CPOE.saveQ.length}`);
		CPOE.saveQ[0].res({ ok: true, prefs: { enabled: true }, rev: 2 });
		await tick();
		heldGet.res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0 });
		await tick();
		check('迟到的旧 GET 叠加较新的已确认值', CPOD.prefsR.current.enabled === true, String(CPOD.prefsR.current.enabled));

		// 2.5.21 跨页冲突不自动补送：保留待确认字段、提示用户，用户下次编辑带新 rev 重试（同批复核 P2-2）
		const sharedConflict = makeSharedPrefs();
		sharedConflict.strict = true;
		const CPF = makeLoadHost(sharedConflict);
		CPF.write({ enabled: false });
		await tick();
		check('冲突前只有一笔在发', CPF.saveQ.length === 1, `save=${CPF.saveQ.length}`);
		CPF.saveQ[0].res({ ok: false, stale: true, rev: 2, error: 'stale prefs rev' });
		await tick();
		check('被别的窗口抢先时不自动补送', CPF.saveQ.length === 1, `save=${CPF.saveQ.length}`);
		check('冲突后采纳宿主版本', sharedConflict.rev === 2, String(sharedConflict.rev));
		check('冲突时保留待确认编辑并提示', sharedConflict.conflict === true && sharedConflict.unsaved === true &&
			sharedConflict.pendingValues.enabled === false,
			`conflict=${sharedConflict.conflict} unsaved=${sharedConflict.unsaved} pending=${JSON.stringify(sharedConflict.pendingValues)}`);
		CPF.write({ enabled: false });
		await tick();
		check('用户再次编辑会重新发送', CPF.saveQ.length === 2, `save=${CPF.saveQ.length}`);
		CPF.saveQ[1].res({ ok: true, prefs: { enabled: false }, rev: 3 });
		await tick();
		check('保存成功后去掉冲突提示', sharedConflict.conflict === false && sharedConflict.unsaved === false,
			`conflict=${sharedConflict.conflict} unsaved=${sharedConflict.unsaved}`);



		// 2.5.22 首屏只有较新版本号、还没有任何已确认值：丢弃旧 GET、重读，重读前不开口（6.2sol 第二十批复核 P2-1）
		const sharedFirst = makeSharedPrefs();
		sharedFirst.rev = 1;
		const FP = makeLoadHost(sharedFirst);
		FP.switchTo('web');
		await tick();
		FP.indexQ[0].res({ lines: [] });
		await tick();
		FP.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0 });
		await tick();
		check('首屏旧快照先不提交', FP.st.loaded === false && FP.prefsQ.length === 2, `loaded=${FP.st.loaded} q=${FP.prefsQ.length}`);
		FP.clock.advance(13000);
		check('重读期间不开口', FP.st.warm === 0 && FP.armed.warm === 0, `warm=${FP.st.warm}`);
		FP.prefsQ[1].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1 });
		await tick();
		check('重读拿到较新的关闭值', FP.prefsR.current.enabled === false, String(FP.prefsR.current.enabled));
		check('首屏零播放', FP.st.warm === 0 && FP.armed.warm === 0, `warm=${FP.st.warm}`);

		// 2.5.23 迟到的旧 POST 确认不能把已经见过的新快照退回去（同批复核 P2-1）
		const sharedLate = makeSharedPrefs();
		sharedLate.rev = 2;
		sharedLate.lastSaved = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const LP = makeLoadHost(sharedLate);
		LP.write({ enabled: true });
		await tick();
		check('迟到的旧确认已发出', LP.saveQ.length === 1, String(LP.saveQ.length));
		LP.saveQ[0].res({ ok: true, prefs: { enabled: true }, rev: 1 });
		await tick();
		check('旧确认不回退已确认快照', !!sharedLate.lastSaved && sharedLate.lastSaved.enabled === false,
			JSON.stringify(sharedLate.lastSaved));
		check('旧确认不回退版本', sharedLate.rev === 2, String(sharedLate.rev));

		// 2.5.24 冲突发生时，此前已排队的第二笔不发出；用户再编辑才放行（同批复核 P2-2）
		const sharedHold = makeSharedPrefs();
		const HP = makeLoadHost(sharedHold);
		HP.write({ voiceLang: 'ja' });
		HP.write({ voiceLang: 'en' });
		await tick();
		check('两笔里只有第一笔先发', HP.saveQ.length === 1, `save=${HP.saveQ.length}`);
		HP.saveQ[0].res({ ok: false, stale: true, rev: 2, error: 'stale prefs rev' });
		await tick();
		check('冲突前已排队的第二笔不发出', HP.saveQ.length === 1, `save=${HP.saveQ.length}`);
		check('冲突提示保留、待确认值还在', sharedHold.conflict === true && sharedHold.pendingValues.voiceLang === 'en',
			`conflict=${sharedHold.conflict} pending=${JSON.stringify(sharedHold.pendingValues)}`);
		HP.write({ voiceLang: 'en' });
		await tick();
		check('用户再次编辑才放行', HP.saveQ.length === 2, `save=${HP.saveQ.length}`);

		// 2.5.25 失效装载晚回的旧格式不能撤销当前装载协商好的严格模式（同批复核 P2-4）
		const sharedStrict = makeSharedPrefs();
		const SP = makeLoadHost(sharedStrict);
		SP.switchTo('web');
		await tick();
		SP.indexQ[0].res({ lines: [] });
		await tick();
		const oldGet = SP.prefsQ[0];
		check('第一轮装载的偏好请求在途', !!oldGet);
		SP.switchTo('both');
		await tick();
		SP.indexQ[1].res({ lines: [] });
		await tick();
		SP.prefsQ[1].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, contract: true });
		await tick();
		check('新装载协商到 v2 契约', sharedStrict.strict === true, `strict=${sharedStrict.strict}`);
		oldGet.res({ enabled: true });
		await tick();
		check('失效装载晚回的旧格式不撤销严格模式', sharedStrict.strict === true, `strict=${sharedStrict.strict}`);

		// 2.5.26 装载验活后按契约撤销：旧宿主裸对象把严格模式关掉（同批复核 P2-4）
		const sharedLegacy = makeSharedPrefs();
		sharedLegacy.strict = true;
		const LG = makeLoadHost(sharedLegacy);
		LG.switchTo('web');
		await tick();
		LG.indexQ[0].res({ lines: [] });
		await tick();
		LG.prefsQ[0].res({ enabled: false });
		await tick();
		check('旧宿主裸对象撤销严格模式', sharedLegacy.strict === false, `strict=${sharedLegacy.strict}`);

		// 2.5.27 已知有更新版本、重读又失败：旧快照只供界面参考，自动语音继续暂停（6.2sol 第二十一批复核 P2-1）
		const sharedSnap = makeSharedPrefs();
		sharedSnap.rev = 1;
		sharedSnap.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const SN = makeLoadHost(sharedSnap);
		SN.switchTo('web');
		await tick();
		SN.indexQ[0].res({ lines: [] });
		await tick();
		SN.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0 });
		await tick();
		check('比已知版本旧的快照先触发重读', SN.prefsQ.length === 2 && SN.st.loaded === false,
			`q=${SN.prefsQ.length} loaded=${SN.st.loaded}`);
		SN.prefsQ[1].res({ ok: false, status: 'read_error', prefs: null });
		await tick();
		check('重读失败后界面仍按旧快照显示', SN.prefsR.current.enabled === true, String(SN.prefsR.current.enabled));
		check('快照比已知版本旧时继续暂停播报', SN.shared.autoPaused === true,
			`rev=${SN.shared.rev} snapRev=${SN.shared.lastSavedRev}`);
		SN.clock.advance(12000);
		SN.clock.advance(15000);
		check('过期快照不让热身与周期开口', SN.st.warm === 0 && SN.st.interval === 0,
			`warm=${SN.st.warm} interval=${SN.st.interval}`);

		// 2.5.28 迟到的旧确认不清待确认字段：更新的已确认快照里已是别的值就保留本地编辑并提示冲突（同批复核 P2-1）
		const sharedLateKeep = makeSharedPrefs();
		sharedLateKeep.rev = 2;
		sharedLateKeep.lastSaved = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		sharedLateKeep.lastSavedRev = 2;
		const LK = makeLoadHost(sharedLateKeep);
		LK.write({ enabled: true });
		await tick();
		check('这一笔的基准是已知版本 2', LK.saveQ.length === 1 && LK.saveQ[0].baseRev === 2,
			`save=${LK.saveQ.length} base=${LK.saveQ[0] && LK.saveQ[0].baseRev}`);
		LK.saveQ[0].res({ ok: true, prefs: { enabled: true }, rev: 1 });
		await tick();
		check('已确认快照不退回到旧确认', !!sharedLateKeep.lastSaved && sharedLateKeep.lastSaved.enabled === false,
			JSON.stringify(sharedLateKeep.lastSaved));
		check('版本不退回到旧确认', sharedLateKeep.rev === 2, String(sharedLateKeep.rev));
		check('待确认字段保留，界面不退回旧值',
			!!LK.dirtyRef.current && LK.dirtyRef.current.enabled === true && sharedLateKeep.pendingValues.enabled === true,
			`dirty=${JSON.stringify(LK.dirtyRef.current)} pending=${JSON.stringify(sharedLateKeep.pendingValues)}`);
		check('冲突提示出现', sharedLateKeep.conflict === true && sharedLateKeep.unsaved === true,
			`conflict=${sharedLateKeep.conflict} unsaved=${sharedLateKeep.unsaved}`);

		// 2.5.29 队列基准只接本队列前一笔的确认：别页推进过版本时后笔不发（6.2sol 第二十二批复核 P2-2）
		const sharedQueue = makeSharedPrefs();
		const QP = makeLoadHost(sharedQueue);
		QP.write({ voiceLang: 'ja' });
		QP.write({ voiceLang: 'en' });
		await tick();
		check('两笔里只有第一笔先发', QP.saveQ.length === 1, `save=${QP.saveQ.length}`);
		check('第一笔基准是本页已知版本 0', QP.saveQ[0].baseRev === 0, String(QP.saveQ[0].baseRev));
		sharedQueue.rev = 2;
		sharedQueue.lastSaved = { voiceLang: 'zh' };
		sharedQueue.lastSavedRev = 2;
		QP.saveQ[0].res({ ok: true, prefs: { voiceLang: 'ja' }, rev: 1 });
		await tick();
		check('旧成功确认保留别页的最新快照',
			sharedQueue.lastSaved.voiceLang === 'zh' && sharedQueue.rev === 2,
			`lastSaved=${JSON.stringify(sharedQueue.lastSaved)} rev=${sharedQueue.rev}`);
		check('别页推进过版本时排队的第二笔不发出', QP.saveQ.length === 1, `save=${QP.saveQ.length}`);
		check('第二笔的待确认值与冲突提示都保留',
			sharedQueue.pendingValues.voiceLang === 'en' && sharedQueue.conflict === true,
			`pending=${JSON.stringify(sharedQueue.pendingValues)} conflict=${sharedQueue.conflict}`);

		// 2.5.30 首笔保存失败：后笔不借队列发出（同批复核 P2-2）
		const FL = makeLoadHost();
		FL.write({ voiceLang: 'ja' });
		FL.write({ voiceLang: 'en' });
		await tick();
		check('首笔失败前也只发第一笔', FL.saveQ.length === 1, `save=${FL.saveQ.length}`);
		FL.saveQ[0].res(null);
		await tick();
		check('首笔失败后后笔不发出', FL.saveQ.length === 1, `save=${FL.saveQ.length}`);
		check('后笔待确认值保留', FL.shared.pendingValues.voiceLang === 'en',
			JSON.stringify(FL.shared.pendingValues));

		// 2.5.31 同页前后笔都确认成功：后笔按前一笔的版本发出，不误报冲突（同批复核 P2-2）
		const DP = makeLoadHost();
		DP.write({ voiceLang: 'ja' });
		DP.write({ enabled: false });
		await tick();
		DP.saveQ[0].res({ ok: true, prefs: { voiceLang: 'ja', enabled: true }, rev: 1 });
		await tick();
		check('后笔按前一笔确认的版本发出',
			DP.saveQ.length === 2 && DP.saveQ[1].baseRev === 1,
			`save=${DP.saveQ.length} base=${DP.saveQ[1] && DP.saveQ[1].baseRev}`);
		DP.saveQ[1].res({ ok: true, prefs: { voiceLang: 'ja', enabled: false }, rev: 2 });
		await tick();
		check('前后笔都成功时没有冲突提示',
			DP.shared.rev === 2 && DP.shared.conflict === false && !DP.shared.pendingValues.enabled,
			`rev=${DP.shared.rev} conflict=${DP.shared.conflict} pending=${JSON.stringify(DP.shared.pendingValues)}`);

		// 2.5.32 迟到的同内容数组不算冲突（6.2sol 第二十二批复核 P2-1）
		const sharedArr = makeSharedPrefs();
		sharedArr.rev = 2;
		sharedArr.lastSavedRev = 2;
		sharedArr.lastSaved = { enabled: true, lines: [8, 9], intervalSec: 90, subLang: 'zh', skin: 'official' };
		const AR = makeLoadHost(sharedArr);
		AR.write({ lines: [8, 9] });
		await tick();
		AR.saveQ[0].res({ ok: true, prefs: { enabled: true, lines: [8, 9], intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1 });
		await tick();
		check('同内容数组的旧确认不误报冲突', sharedArr.conflict === false, String(sharedArr.conflict));
		check('同内容数组的待确认字段被清掉',
			!sharedArr.pendingValues.lines && !(AR.dirtyRef.current && 'lines' in AR.dirtyRef.current),
			`pending=${JSON.stringify(sharedArr.pendingValues)} dirty=${JSON.stringify(AR.dirtyRef.current)}`);

		// 2.5.33 旧宿主裸对象按「无版本快照」接收，不再被判过期（同批复核 P2-4）
		const sharedBare = makeSharedPrefs();
		sharedBare.rev = 1;
		sharedBare.lastSavedRev = 1;
		sharedBare.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const BR = makeLoadHost(sharedBare);
		BR.switchTo('web');
		await tick();
		BR.indexQ[0].res({ lines: [] });
		await tick();
		BR.prefsQ[0].res({ status: 'ok', prefs: { enabled: false }, rev: 0, versioned: false });
		await tick();
		check('旧宿主裸对象被当作有效快照接收', BR.prefsR.current.enabled === false, String(BR.prefsR.current.enabled));
		check('旧快照不触发重读', BR.prefsQ.length === 1, String(BR.prefsQ.length));
		check('旧快照不暂停自动播报', sharedBare.autoPaused === false, String(sharedBare.autoPaused));

		// 2.5.34 冲突只涨版本也要重算暂停：POST 路径同样停自动语音（同批复核 P2-4）
		const sharedPause = makeSharedPrefs();
		sharedPause.rev = 1;
		sharedPause.lastSavedRev = 1;
		sharedPause.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const PS = makeLoadHost(sharedPause);
		PS.switchTo('web');
		await tick();
		PS.indexQ[0].res({ lines: [] });
		await tick();
		PS.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1 });
		await tick();
		check('装载后自动播报恢复', sharedPause.autoPaused === false, String(sharedPause.autoPaused));
		PS.write({ voiceLang: 'ja' });
		await tick();
		PS.saveQ[0].res({ ok: false, stale: true, rev: 2 });
		await tick();
		check('冲突抬高版本后自动播报暂停', sharedPause.autoPaused === true,
			`rev=${sharedPause.rev} snapRev=${sharedPause.lastSavedRev}`);
		PS.clock.advance(12000);
		check('冲突后热身不开口', PS.st.warm === 0, `warm=${PS.st.warm}`);

		// 2.5.35 首次配置读不到时暂停，成功保存后恢复排程（同批复核 P2-4）
		const sharedMissing = makeSharedPrefs();
		const MS = makeLoadHost(sharedMissing);
		MS.switchTo('web');
		await tick();
		MS.indexQ[0].res({ lines: [] });
		await tick();
		MS.prefsQ[0].res({ ok: true, status: 'missing', prefs: null });
		await tick();
		check('首次配置 missing 时暂停自动播报', sharedMissing.autoPaused === true, String(sharedMissing.autoPaused));
		MS.write({ enabled: true });
		await tick();
		MS.saveQ[0].res({ ok: true, prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1 });
		await tick();
		check('保存成功后解除暂停', sharedMissing.autoPaused === false, String(sharedMissing.autoPaused));
		MS.clock.advance(12000);
		check('暂停解除后排程恢复，热身开口', MS.st.warm === 1, `warm=${MS.st.warm}`);

		// 2.5.36 保存回包契约：v2 缺版本、只回版本都按未知处理（6.2sol 第二十三批复核 P2-2 / P2-6）
		const apiStart = client.indexOf('const webSavePrefs = async (patch, seq, baseRev, contractAtSend) => {');
		check('能切出 webSavePrefs', apiStart > 0, apiStart);
		const apiEnd = client.indexOf('\n};\n', client.indexOf('if (timer) window.clearTimeout(timer);', apiStart)) + '\n};\n'.length;
		const apiSrc = client.slice(apiStart, apiEnd);
		const makeSaveApi = (shared0) => {
			const bodies = [];
			const fetchStub = async () => ({ ok: true, json: async () => bodies.shift() });
			const fn = new Function('fetch', 'WEB_VOICE_API', 'WEB_PREFS_SAVE_TIMEOUT_MS', 'window', 'webPrefsEpoch', 'webPrefsShared', 'console', 'webNormalizePrefs', 'webRevProof',
				apiSrc + '\nreturn webSavePrefs;')(fetchStub, '', 8000,
				{ setTimeout: () => 0, clearTimeout: () => {} }, 'test-epoch', shared0, { log() {} }, webNormalizePrefsStub, webRevProofArg);
			return { bodies, call: fn };
		};
		const apiV2 = makeSaveApi({ strict: true, rev: 1, lastSavedRev: 1, lastSaved: { enabled: true } });
		apiV2.bodies.push({ ok: true, prefs: { enabled: true } });
		const rNoRev = await apiV2.call({ voiceLang: 'ja' }, 1, 0, true);
		check('v2 缺版本的成功回包按未知处理', !!rNoRev && rNoRev.unknown === true && rNoRev.rev === null, JSON.stringify(rNoRev));
		apiV2.bodies.push({ ok: true, rev: 2 });
		const rRevOnly = await apiV2.call({ voiceLang: 'ja' }, 2, 1, true);
		check('只回版本的回包保留版本信号', !!rRevOnly && rRevOnly.unknown === true && rRevOnly.rev === 2, JSON.stringify(rRevOnly));
		const apiOld = makeSaveApi({ strict: false, rev: 0, lastSavedRev: 0 });
		apiOld.bodies.push({ ok: true, prefs: { enabled: true } });
		const rOld = await apiOld.call({ voiceLang: 'ja' }, 1, 0, false);
		check('旧宿主缺版本仍按成功接队', !!rOld && !rOld.unknown && !!rOld.prefs && rOld.rev === null, JSON.stringify(rOld));
		apiV2.bodies.push({ ok: true, prefs: [], rev: 1 });
		const rArr = await apiV2.call({ voiceLang: 'ja' }, 3, 1, true);
		check('数组偏好不能确认保存', !!rArr && rArr.unknown === true && rArr.rev === 1 && !rArr.prefs, JSON.stringify(rArr));
		apiV2.bodies.push({ ok: true, prefs: { enabled: true }, rev: -1 });
		const rNeg = await apiV2.call({ voiceLang: 'ja' }, 4, 1, true);
		check('负版本号不能确认保存', !!rNeg && rNeg.unknown === true && rNeg.rev === null, JSON.stringify(rNeg));
		apiV2.bodies.push({ ok: true, prefs: { enabled: true }, rev: 1.5 });
		const rFrac = await apiV2.call({ voiceLang: 'ja' }, 5, 1, true);
		check('非整数版本号不能确认保存', !!rFrac && rFrac.unknown === true && rFrac.rev === null, JSON.stringify(rFrac));
		/* 契约在发送时钉住：发出时是 v2，途中共享 strict 被读失败降级，也要按 v2 要求版本证明。 */
		const apiPinned = makeSaveApi({ strict: false, rev: 0, lastSavedRev: 0 });
		apiPinned.bodies.push({ ok: true, prefs: { enabled: true } });
		const rPinned = await apiPinned.call({ voiceLang: 'ja' }, 1, 0, true);
		check('发送时是 v2，途中降级也要版本证明', !!rPinned && rPinned.unknown === true && rPinned.rev === null, JSON.stringify(rPinned));
		apiPinned.bodies.push({ ok: true, prefs: { enabled: true } });
		const rPinnedOld = await apiPinned.call({ voiceLang: 'ja' }, 2, 0, false);
		check('发送时是非严格，回包按旧宿主接队', !!rPinnedOld && !rPinnedOld.unknown && !!rPinnedOld.prefs, JSON.stringify(rPinnedOld));

		// 2.5.37 v2 缺版本的第一笔不替后笔推进基准：后笔不能借别页的版本覆盖它（同批复核 P2-2）
		const sharedBorrow = makeSharedPrefs();
		sharedBorrow.rev = 1;
		sharedBorrow.lastSavedRev = 1;
		sharedBorrow.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const BW = makeLoadHost(sharedBorrow);
		BW.switchTo('web');
		await tick();
		BW.indexQ[0].res({ lines: [] });
		await tick();
		BW.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, contract: true });
		await tick();
		check('v2 装载后处于严格模式', sharedBorrow.strict === true, String(sharedBorrow.strict));
		BW.write({ voiceLang: 'ja' });
		BW.write({ voiceLang: 'en' });
		await tick();
		check('两笔入队先只发第一笔', BW.saveQ.length === 1, String(BW.saveQ.length));
		BW.saveQ[0].res({ unknown: true, prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: null });
		sharedBorrow.rev = 2;
		await tick();
		check('缺版本的成功不算确认，后笔不发出', BW.saveQ.length === 1, `save=${BW.saveQ.length}`);
		check('后笔的待确认值保留', sharedBorrow.pendingValues.voiceLang === 'en', JSON.stringify(sharedBorrow.pendingValues));

		// 2.5.38 冲突期间别页关掉语音：本页只保存语言成功后，当前卡要采用宿主的关闭值（同批复核 P2-5）
		const sharedOwn = makeSharedPrefs();
		sharedOwn.rev = 2;
		sharedOwn.lastSavedRev = 2;
		sharedOwn.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const OW = makeLoadHost(sharedOwn);
		OW.switchTo('web');
		await tick();
		OW.indexQ[0].res({ lines: [] });
		await tick();
		OW.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		await tick();
		check('装载开启快照后不暂停', sharedOwn.autoPaused === false, String(sharedOwn.autoPaused));
		OW.write({ voiceLang: 'ja' });
		await tick();
		OW.saveQ[0].res({ ok: false, stale: true, rev: 3 });
		await tick();
		check('别页关闭后本页冲突暂停', sharedOwn.autoPaused === true, String(sharedOwn.autoPaused));
		OW.write({ voiceLang: 'en' });
		await tick();
		check('冲突后新编辑直接发出', OW.saveQ.length === 2, String(OW.saveQ.length));
		OW.saveQ[1].res({ ok: true, prefs: { enabled: false, voiceLang: 'en' }, rev: 4 });
		await tick();
		check('成功保存后当前卡采用宿主快照', OW.prefsR.current.enabled === false, String(OW.prefsR.current.enabled));
		check('待确认字段仍叠加在卡上', OW.prefsR.current.voiceLang === 'en', String(OW.prefsR.current.voiceLang));
		check('POST 回包缺省字段沿用默认值补齐', OW.prefsR.current.intervalSec === 90, String(OW.prefsR.current.intervalSec));
		check('暂停随确认解除', sharedOwn.autoPaused === false, String(sharedOwn.autoPaused));
		OW.clock.advance(12000);
		check('本页只保存语言，旧开启值不再开口', OW.st.warm === 0, `warm=${OW.st.warm}`);

		// 2.5.39 只回版本、没有偏好体：按未知处理，保持暂停且不开口（同批复核 P2-6）
		const sharedRevOnly = makeSharedPrefs();
		sharedRevOnly.rev = 1;
		sharedRevOnly.lastSavedRev = 1;
		sharedRevOnly.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const RO = makeLoadHost(sharedRevOnly);
		RO.switchTo('web');
		await tick();
		RO.indexQ[0].res({ lines: [] });
		await tick();
		RO.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, contract: true });
		await tick();
		RO.write({ voiceLang: 'ja' });
		await tick();
		RO.saveQ[0].res({ unknown: true, rev: 2 });
		await tick();
		check('只回版本时按未知处理，不确认字段', !!RO.dirtyRef.current && RO.dirtyRef.current.voiceLang === 'ja',
			JSON.stringify(RO.dirtyRef.current));
		check('版本推进但快照未更新，自动播报暂停', sharedRevOnly.autoPaused === true, String(sharedRevOnly.autoPaused));
		RO.clock.advance(12000);
		check('未知确认后热身不开口', RO.st.warm === 0, `warm=${RO.st.warm}`);

		// 2.5.40 无版本快照的身份：v2 → 旧宿主 → v2 往返要重新取得带版本快照（同批复核 P2-3）
		const sharedSwap = makeSharedPrefs();
		sharedSwap.rev = 2;
		sharedSwap.lastSavedRev = 2;
		sharedSwap.lastSaved = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const SW = makeLoadHost(sharedSwap);
		SW.switchTo('web');
		await tick();
		SW.indexQ[0].res({ lines: [] });
		await tick();
		SW.prefsQ[0].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		await tick();
		check('v2 装载后快照带版本', sharedSwap.snapshotVersioned === true, String(sharedSwap.snapshotVersioned));
		SW.switchTo('web');
		await tick();
		SW.indexQ[1].res({ lines: [] });
		await tick();
		SW.prefsQ[1].res({ status: 'ok', prefs: { enabled: false }, rev: 0, versioned: false });
		await tick();
		check('旧宿主快照被接收', SW.prefsR.current.enabled === false, String(SW.prefsR.current.enabled));
		check('旧快照标记为无版本', sharedSwap.snapshotVersioned === false, String(sharedSwap.snapshotVersioned));
		SW.switchTo('web');
		await tick();
		SW.indexQ[2].res({ lines: [] });
		await tick();
		SW.prefsQ[2].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		await tick();
		check('回到 v2 重新取得带版本快照', sharedSwap.snapshotVersioned === true, String(sharedSwap.snapshotVersioned));
		check('lastSavedRev 记回 v2 版本', sharedSwap.lastSavedRev === 2, String(sharedSwap.lastSavedRev));


		// 2.5.41 只回较新版本：抬高版本下限并只读重读一次，读到新快照才解除暂停（6.2sol 第二十四批复核 P2-1、P2-2）
		const sharedReRead25 = makeSharedPrefs();
		sharedReRead25.rev = 1;
		sharedReRead25.lastSavedRev = 1;
		sharedReRead25.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const RR25 = makeLoadHost(sharedReRead25);
		RR25.switchTo('web');
		await tick();
		RR25.indexQ[0].res({ lines: [] });
		await tick();
		RR25.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, contract: true });
		await tick();
		RR25.write({ voiceLang: 'ja' });
		await tick();
		RR25.saveQ[0].res({ unknown: true, rev: 2 });
		await tick();
		check('只回较新版本时抬高版本下限', sharedReRead25.rev === 2, String(sharedReRead25.rev));
		check('只回较新版本后发起一次重读', RR25.prefsQ.length === 2, String(RR25.prefsQ.length));
		check('重读未回来前保持暂停', sharedReRead25.autoPaused === true, String(sharedReRead25.autoPaused));
		RR25.prefsQ[1].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		await tick();
		check('重读读到新快照后解除暂停', sharedReRead25.autoPaused === false, String(sharedReRead25.autoPaused));
		check('重读的快照写回卡片', RR25.prefsR.current.enabled === false, String(RR25.prefsR.current.enabled));
		RR25.clock.advance(12000);
		check('重读后按新快照保持关闭，不按旧值开口', RR25.st.warm === 0, `warm=${RR25.st.warm}`);

		// 2.5.42 只回版本后旧 GET 晚回：低版本不能把暂停解除（同批复核 P2-1）
		const sharedLateGet25 = makeSharedPrefs();
		sharedLateGet25.rev = 3;
		sharedLateGet25.lastSavedRev = 0;
		sharedLateGet25.autoPaused = true;
		sharedLateGet25.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const LG25 = makeLoadHost(sharedLateGet25);
		LG25.switchTo('web');
		await tick();
		LG25.indexQ[0].res({ lines: [] });
		await tick();
		LG25.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0, contract: true });
		await tick();
		check('旧快照比已知版本旧时只重读一次', LG25.prefsQ.length === 2, String(LG25.prefsQ.length));
		LG25.prefsQ[1].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0, contract: true });
		await tick();
		check('重读仍拿到低版本时保持暂停', sharedLateGet25.autoPaused === true, String(sharedLateGet25.autoPaused));
		LG25.clock.advance(15000);
		check('旧 GET 晚回不能恢复自动语音', LG25.st.warm === 0, `warm=${LG25.st.warm}`);

		// 2.5.43 旧宿主无版本的 POST 成功不能把无版本快照标成 v2（同批复核 P2-4）
		const sharedIdent25 = makeSharedPrefs();
		const ID25 = makeLoadHost(sharedIdent25);
		ID25.switchTo('web');
		await tick();
		ID25.indexQ[0].res({ lines: [] });
		await tick();
		ID25.prefsQ[0].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0, versioned: false });
		await tick();
		check('旧宿主快照不算版本证明', sharedIdent25.snapshotVersioned === false, String(sharedIdent25.snapshotVersioned));
		ID25.write({ menuLang: 'en' });
		await tick();
		ID25.saveQ[0].res({ ok: true, prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official', menuLang: 'en' }, rev: null });
		await tick();
		check('旧宿主无版本的 POST 不清版本身份', sharedIdent25.snapshotVersioned === false, String(sharedIdent25.snapshotVersioned));
		ID25.switchTo('web');
		await tick();
		ID25.indexQ[1].res({ lines: [] });
		await tick();
		ID25.prefsQ[1].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official', menuLang: 'en' }, rev: 2, contract: true });
		await tick();
		check('回到 v2 重新取得带版本快照', sharedIdent25.snapshotVersioned === true, String(sharedIdent25.snapshotVersioned));

		// 2.5.44 双卡：别页关掉语音后，本卡只保存语言成功，也不许按旧值开口（同批复核 P2-3）
		const sharedDual25 = makeSharedPrefs();
		sharedDual25.rev = 2;
		sharedDual25.lastSavedRev = 2;
		sharedDual25.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const CARD_A25 = makeLoadHost(sharedDual25);
		const CARD_B25 = makeLoadHost(sharedDual25);
		CARD_A25.switchTo('web');
		CARD_B25.switchTo('web');
		await tick();
		CARD_A25.indexQ[0].res({ lines: [] });
		CARD_B25.indexQ[0].res({ lines: [] });
		await tick();
		CARD_A25.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		CARD_B25.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		await tick();
		check('两张卡都排上了热身', CARD_A25.armed.warm >= 1 && CARD_B25.armed.warm >= 1, `a=${CARD_A25.armed.warm} b=${CARD_B25.armed.warm}`);
		CARD_A25.write({ voiceLang: 'ja' });
		await tick();
		CARD_A25.saveQ[0].res({ ok: false, stale: true, rev: 3 });
		await tick();
		check('本卡冲突后暂停自动语音', sharedDual25.autoPaused === true, String(sharedDual25.autoPaused));
		CARD_B25.write({ enabled: false });
		await tick();
		check('另一张卡的保存照常发出', CARD_B25.saveQ.length === 1, `save=${CARD_B25.saveQ.length}`);
		CARD_B25.saveQ[0].res({ ok: true, prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 4 });
		await tick();
		CARD_A25.write({ voiceLang: 'en' });
		await tick();
		CARD_A25.saveQ[1].res({ ok: true, prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official', voiceLang: 'en' }, rev: 5 });
		await tick();
		check('本卡成功后按宿主快照合并成关', CARD_A25.prefsR.current.enabled === false, String(CARD_A25.prefsR.current.enabled));
		CARD_A25.clock.advance(12000);
		CARD_B25.clock.advance(12000);
		check('双卡冲突后两卡都不按旧值开口', CARD_A25.st.warm === 0 && CARD_B25.st.warm === 0, `a=${CARD_A25.st.warm} b=${CARD_B25.st.warm}`);

		// 2.5.46 重读验活：切了装载轮次 / 卡已卸载 / 契约被重新协商，旧重读都不能写回（6.2sol 第二十五批复核 P2-2）
		const sharedRR26 = makeSharedPrefs();
		sharedRR26.strict = true;
		sharedRR26.rev = 1;
		sharedRR26.lastSavedRev = 1;
		sharedRR26.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		const RR26 = makeLoadHost(sharedRR26);
		RR26.switchTo('web');
		await tick();
		RR26.indexQ[0].res({ lines: [] });
		await tick();
		RR26.prefsQ[0].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, contract: true });
		await tick();
		sharedRR26.autoPaused = true;
		RR26.reread();
		await tick();
		check('重读发出一次 GET', RR26.prefsQ.length === 2, `q=${RR26.prefsQ.length}`);
		RR26.loadEpochRef.current += 1;
		RR26.prefsQ[1].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 3, contract: true });
		await tick();
		await tick();
		check('旧装载轮次的重读晚回不写快照', RR26.prefsR.current.enabled === false, String(RR26.prefsR.current.enabled));
		RR26.reread();
		await tick();
		RR26.mountedRef.current = false;
		RR26.prefsQ[2].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 3, contract: true });
		await tick();
		await tick();
		check('卡已卸载后旧重读晚回不写快照', RR26.prefsR.current.enabled === false, String(RR26.prefsR.current.enabled));
		RR26.mountedRef.current = true;
		RR26.reread();
		await tick();
		sharedRR26.strict = false;
		RR26.prefsQ[3].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 3, contract: true });
		await tick();
		await tick();
		check('契约被重新协商后旧重读不写快照', RR26.prefsR.current.enabled === false, String(RR26.prefsR.current.enabled));

		// 2.5.47 跨契约的队列：旧宿主 ACK 在 v2 协商之后才回来，队尾不能借新的版本写（同批复核 P2-5）
		const sharedCX26 = makeSharedPrefs();
		sharedCX26.strict = false;
		const CX26 = makeLoadHost(sharedCX26);
		CX26.switchTo('web');
		await tick();
		CX26.indexQ[0].res({ lines: [] });
		await tick();
		CX26.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 0, versioned: false, contract: false });
		await tick();
		CX26.write({ voiceLang: 'ja' });
		await tick();
		check('旧契约下首笔照常发出', CX26.saveQ.length === 1 && CX26.saveQ[0].contractAtSend === false,
			`save=${CX26.saveQ.length}`);
		CX26.write({ voiceLang: 'en' });
		await tick();
		sharedCX26.strict = true;
		sharedCX26.rev = 3;
		CX26.saveQ[0].res({ ok: true, prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official', voiceLang: 'ja' }, rev: null });
		await tick();
		await tick();
		check('旧 ACK 晚回、契约已换时队尾不发', CX26.saveQ.length === 1, `save=${CX26.saveQ.length}`);
		check('待确认编辑仍保留', sharedCX26.pendingValues.voiceLang === 'en', String(sharedCX26.pendingValues.voiceLang));
		check('仍显示有改动尚未保存', sharedCX26.unsaved === true, String(sharedCX26.unsaved));

		// 2.5.48 同版本的 stale 没有新信息：不抬版本、不暂停、不撤权（6.2sol 第二十六批复核 P2-2）
		const sharedS27 = makeSharedPrefs();
		sharedS27.strict = true;
		sharedS27.rev = 2;
		sharedS27.lastSaved = { enabled: true };
		sharedS27.snapshotVersioned = true;
		const S27 = makeLoadHost(sharedS27);
		S27.write({ voiceLang: 'ja' });
		await tick();
		S27.saveQ[0].res({ ok: false, stale: true, rev: 2 });
		await tick();
		await tick();
		check('同版本 stale 不抬版本', sharedS27.rev === 2, String(sharedS27.rev));
		check('同版本 stale 不暂停自动语音', sharedS27.autoPaused === false, String(sharedS27.autoPaused));
		check('同版本 stale 不撤权', S27.suspend.n === 0 && sharedS27.revokeSeq === 0, `suspend=${S27.suspend.n} seq=${sharedS27.revokeSeq}`);
		S27.write({ voiceLang: 'en' });
		await tick();
		S27.saveQ[1].res({ ok: false, stale: true, rev: 5 });
		await tick();
		await tick();
		check('版本真的前进才暂停并撤权', sharedS27.rev === 5 && sharedS27.autoPaused === true && S27.suspend.n === 1,
			`rev=${sharedS27.rev} paused=${sharedS27.autoPaused} suspend=${S27.suspend.n}`);

		// 2.5.49 装载中途不撤已交给播放器的音频（同批复核 P2-3）：
		// 暂停仍成立（已知 rev 比快照新），但合并后的快照是开，这条无新信息的装载不该撤权。
		const sharedL27 = makeSharedPrefs();
		sharedL27.strict = true;
		sharedL27.autoPaused = true;
		sharedL27.rev = 3;
		sharedL27.lastSaved = { enabled: true };
		sharedL27.snapshotVersioned = true;
		const L27 = makeLoadHost(sharedL27);
		L27.switchTo('web');
		await tick();
		L27.indexQ[0].res({ lines: [] });
		await tick();
		L27.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, versioned: true, contract: true });
		await tick();
		check('旧版本快照触发重读', L27.prefsQ.length === 2, String(L27.prefsQ.length));
		L27.prefsQ[1].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, versioned: true, contract: true });
		await tick();
		check('重读还是旧版本：保持暂停、不撤已有音频', sharedL27.autoPaused === true && L27.suspend.n === 0,
			`paused=${sharedL27.autoPaused} suspend=${L27.suspend.n}`);

		// 2.5.50 合并快照明确为关才撤权（同批复核 P2-3）
		const sharedC27 = makeSharedPrefs();
		const C27 = makeLoadHost(sharedC27);
		C27.switchTo('web');
		await tick();
		C27.indexQ[0].res({ lines: [] });
		await tick();
		C27.prefsQ[0].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, versioned: true, contract: true });
		await tick();
		check('合并为关时撤一次权', C27.suspend.n === 1 && sharedC27.revokeSeq === 1, `suspend=${C27.suspend.n} seq=${sharedC27.revokeSeq}`);

		// 2.5.51 普通 GET 失败不把已知开启的暂停打开（同批复核 P2-1）
		const sharedF27 = makeSharedPrefs();
		const F27 = makeLoadHost(sharedF27);
		F27.switchTo('web');
		await tick();
		F27.indexQ[0].res({ lines: [] });
		await tick();
		F27.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, versioned: true, contract: true });
		await tick();
		check('成功装载后不暂停', sharedF27.autoPaused === false && sharedF27.lastSavedRev === 1, `paused=${sharedF27.autoPaused}`);
		F27.switchTo('both');
		await tick();
		F27.indexQ[1].res({ lines: [] });
		await tick();
		F27.prefsQ[1].res({ status: 'read_error', rev: null });
		await tick();
		check('普通 GET 失败不把暂停打开', sharedF27.autoPaused === false && F27.suspend.n === 0,
			`paused=${sharedF27.autoPaused} suspend=${F27.suspend.n}`);

		// 2.5.52 读失败但回包报出更高版本：存储已换代，要暂停并撤权（6.2sol 第二十八批复核 1）
		const sharedR28 = makeSharedPrefs();
		sharedR28.lastSaved = { enabled: true };
		sharedR28.lastSavedRev = 1;
		sharedR28.snapshotVersioned = true;
		sharedR28.rev = 1;
		const R28 = makeLoadHost(sharedR28);
		R28.switchTo('web');
		await tick();
		R28.indexQ[0].res({ lines: [] });
		await tick();
		R28.prefsQ[0].res({ status: 'parse_error', rev: 2, versioned: true, contract: true });
		await tick();
		check('读失败报出更高版本时暂停', sharedR28.autoPaused === true, String(sharedR28.autoPaused));
		check('读失败报出更高版本时撤一次权', R28.suspend.n === 1 && sharedR28.revokeSeq === 1,
			`suspend=${R28.suspend.n} seq=${sharedR28.revokeSeq}`);
		check('已知版本抬到读失败回包的版本', sharedR28.rev === 2, String(sharedR28.rev));

		// 2.5.53 读失败但回包版本与已知相同：没有新证据，沿用快照、不暂停、不撤权（同批复核 1 的反向对照）
		const sharedR29 = makeSharedPrefs();
		sharedR29.lastSaved = { enabled: true };
		sharedR29.lastSavedRev = 2;
		sharedR29.snapshotVersioned = true;
		sharedR29.rev = 2;
		const R29 = makeLoadHost(sharedR29);
		R29.switchTo('web');
		await tick();
		R29.indexQ[0].res({ lines: [] });
		await tick();
		R29.prefsQ[0].res({ status: 'read_error', rev: 2, versioned: true, contract: true });
		await tick();
		check('同版本读失败不暂停', sharedR29.autoPaused === false, String(sharedR29.autoPaused));
		check('同版本读失败不撤权', R29.suspend.n === 0, String(R29.suspend.n));

		// 2.5.54 共享确认开后，页面级有效开关不再被本卡旧关闭值挡住（6.2sol 第二十八批复核 2）
		const runVoiceEnabled = (prefs0, shared0) => {
			return new Function('wvPrefsRef', 'webPrefsShared',
				allowedSrc + '\nreturn webVoiceEnabled;')({ current: { ...prefs0 } }, shared0)();
		};
		check('本卡旧关闭 + 共享已确认开启 → 有效开关为开',
			runVoiceEnabled({ enabled: false }, { lastSaved: { enabled: true } }) === true);
		check('本卡开着 + 共享已确认关闭 → 有效开关为关',
			runVoiceEnabled({ enabled: true }, { lastSaved: { enabled: false } }) === false);
		check('本卡开着 + 共享待确认关闭 → 有效开关为关',
			runVoiceEnabled({ enabled: true }, { pendingValues: { enabled: false } }) === false);
		check('共享没有信息时仍读本卡值',
			runVoiceEnabled({ enabled: false }, {}) === false && runVoiceEnabled({ enabled: true }, {}) === true);

		// 2.5.55 跨卡从关到开：别卡确认后本卡预热照常排（装载层面的回归）
		const sharedB28 = makeSharedPrefs();
		sharedB28.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		sharedB28.lastSavedRev = 2;
		sharedB28.snapshotVersioned = true;
		sharedB28.rev = 2;
		const B28 = makeLoadHost(sharedB28);
		B28.prefsR.current = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		B28.switchTo('web');
		await tick();
		B28.indexQ[0].res({ lines: [] });
		await tick();
		B28.prefsQ[0].res({ status: 'read_error', rev: 2, versioned: true, contract: true });
		await tick();
		check('读失败沿用共享确认的开：热身排上', B28.armed.warm >= 1, `armed=${B28.armed.warm}`);
		B28.clock.advance(12000);
		check('读失败沿用共享确认的开：第 12 秒开口', B28.st.warm === 1, `warm=${B28.st.warm}`);

		// 2.5.56 保存确认后收到的更新 GET：带版本就按 rev 判新旧，不能被 confirmSeq 丢掉（6.2sol 第二十八批复核 1）
		const sharedV29 = makeSharedPrefs();
		const V29 = makeLoadHost(sharedV29);
		V29.switchTo('web');
		await tick();
		V29.indexQ[0].res({ lines: [] });
		await tick();
		/* 装载开始后、GET 在途时，另一张卡完成了一笔确认（rev 1，关） */
		sharedV29.confirmSeq += 1;
		sharedV29.lastSaved = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		sharedV29.lastSavedRev = 1;
		sharedV29.snapshotVersioned = true;
		sharedV29.rev = 1;
		V29.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, versioned: true, contract: true });
		await tick();
		check('确认后的更新 GET 仍刷新共享快照', sharedV29.lastSaved.enabled === true && sharedV29.lastSavedRev === 2,
			`enabled=${sharedV29.lastSaved.enabled} rev=${sharedV29.lastSavedRev}`);
		check('确认后的更新 GET 不误开暂停', sharedV29.autoPaused === false, String(sharedV29.autoPaused));
		check('本卡用上更新的快照', V29.prefsR.current.enabled === true, String(V29.prefsR.current.enabled));

		// 2.5.57 被拒收的无版本快照不拿来初始化本卡（同批复核 1 的反向对照）
		const sharedU29 = makeSharedPrefs();
		const U29 = makeLoadHost(sharedU29);
		U29.switchTo('web');
		await tick();
		U29.indexQ[0].res({ lines: [] });
		await tick();
		sharedU29.confirmSeq += 1;
		sharedU29.lastSaved = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		sharedU29.lastSavedRev = 2;
		sharedU29.snapshotVersioned = true;
		sharedU29.rev = 2;
		U29.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, versioned: false, contract: false });
		await tick();
		check('被拒收的无版本快照不改共享快照', sharedU29.lastSaved.enabled === false, String(sharedU29.lastSaved.enabled));
		check('本卡不显示被拒收的旧开启值', U29.prefsR.current.enabled === false, String(U29.prefsR.current.enabled));
		check('无版本拒收不误开暂停', sharedU29.autoPaused === false, String(sharedU29.autoPaused));

		// 2.5.58 装载期间的旧编辑已被后续确认覆盖：不许再叠回本卡（6.2sol 第二十九批复核 5）
		const sharedW30 = makeSharedPrefs();
		const W30 = makeLoadHost(sharedW30);
		W30.switchTo('web');
		await tick();
		W30.indexQ[0].res({ lines: [] });
		await tick();
		sharedW30.writeSeq.enabled = 3;
		sharedW30.seq = 3;
		W30.editsInLoadRef.current = { enabled: { value: true, seq: 3 } };
		sharedW30.confirmWriteSeq = { enabled: 3 };
		W30.prefsQ[0].res({ status: 'ok', prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, versioned: true, contract: true });
		await tick();
		check('被后续确认覆盖的旧编辑不再叠回本卡', W30.prefsR.current.enabled === false, String(W30.prefsR.current.enabled));
		check('装载提交清掉装载期间编辑表', W30.editsInLoadRef.current === null);

		// 2.5.59 开关展示/取反用「最新待确认值优先」的共用入口（6.2sol 第二十九批复核 5）
		const runToggleValue = (prefs0, shared0) => new Function('wvPrefsRef', 'webPrefsShared',
			allowedSrc + '\nreturn webVoiceToggleValue;')({ current: { ...prefs0 } }, shared0)();
		check('待确认的开优先于已确认的关', runToggleValue({ enabled: false }, { pendingValues: { enabled: true }, lastSaved: { enabled: false } }) === true);
		check('待确认的关优先于已确认的开', runToggleValue({ enabled: true }, { pendingValues: { enabled: false }, lastSaved: { enabled: true } }) === false);
		check('无待确认值时用已确认快照', runToggleValue({ enabled: false }, { lastSaved: { enabled: true } }) === true);
		check('共享没有信息时用本卡值', runToggleValue({ enabled: true }, {}) === true);
		check('菜单翻转走共用入口（连点两次不会都写开）',
			/web-voice-toggle"\) \{\n\t\t\t\t\/\*[^\n]*\*\/\n\t\t\t\ttoggleWebVoice\(\);/.test(client) &&
			!/const next = !webVoiceEnabled\(\);/.test(client));

		// 2.5.60 装载前被后续确认覆盖的草稿不许再叠回本卡（6.2sol 第三十批复核 4）
		const sharedX31 = makeSharedPrefs();
		const X31 = makeLoadHost(sharedX31);
		X31.write({ enabled: false });
		await tick();
		check('装载前草稿记下原始写入序号', sharedX31.writeSeq.enabled === sharedX31.seq && sharedX31.seq > 0,
			`seq=${sharedX31.seq} write=${sharedX31.writeSeq.enabled}`);
		const dirtySeq31 = sharedX31.writeSeq.enabled;
		X31.switchTo('web');
		await tick();
		/* 装载开始后，本页那笔关闭保存先确认（待确认值被清掉、确认序号记下） */
		X31.saveQ[0].res({ prefs: { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2 });
		await tick();
		check('关闭确认记下字段写入序号', sharedX31.confirmWriteSeq.enabled === dirtySeq31,
			`confirmed=${sharedX31.confirmWriteSeq.enabled} seq=${dirtySeq31}`);
		check('关闭确认后待确认值清空', !sharedX31.pendingValues || sharedX31.pendingValues.enabled === void 0);
		X31.indexQ[0].res({ lines: [] });
		await tick();
		X31.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, versioned: true, contract: true });
		await tick();
		check('装载前被后续确认覆盖的草稿不再叠回本卡', X31.prefsR.current.enabled === true, String(X31.prefsR.current.enabled));
		check('装载前草稿被覆盖时不误撤权', X31.suspend.n === 0, String(X31.suspend.n));

		// 2.5.61 v2 成功信封缺合法版本：不拿它当快照盖掉已确认值（6.2sol 第三十批复核 1）
		const sharedY31 = makeSharedPrefs();
		sharedY31.lastSaved = { enabled: false, intervalSec: 90, subLang: 'zh', skin: 'official' };
		sharedY31.lastSavedRev = 2;
		sharedY31.snapshotVersioned = true;
		sharedY31.rev = 2;
		const Y31 = makeLoadHost(sharedY31);
		Y31.switchTo('web');
		await tick();
		Y31.indexQ[0].res({ lines: [] });
		await tick();
		Y31.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: null, versioned: false, contract: true });
		await tick();
		check('v2 缺版本的开启信封不改共享快照', sharedY31.lastSaved.enabled === false, String(sharedY31.lastSaved.enabled));
		check('v2 缺版本时本卡用上次确认的快照', Y31.prefsR.current.enabled === false, String(Y31.prefsR.current.enabled));
		check('v2 缺版本不误开暂停', sharedY31.autoPaused === false, String(sharedY31.autoPaused));

		// 2.5.62 旧草稿借不到别卡的新序号：失去字段写入归属的条目不许叠回（6.2sol 第三十一批复核 2）
		const shared62 = makeSharedPrefs();
		shared62.lastSaved = { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' };
		shared62.lastSavedRev = 1;
		shared62.rev = 1;
		shared62.snapshotVersioned = true;
		const Z62 = makeLoadHost(shared62);
		/* A 的旧草稿：编辑发生在 seq=1 */
		Z62.dirtyRef.current = { enabled: false };
		Z62.dirtySeqRef.current = { enabled: 1 };
		/* 之后别的卡写过同一字段（seq=2），它的 ACK 走了「借已确认快照清待确认」的路径，
		 * 没推进确认序号——正是这条缺口让旧草稿能借到新序号。 */
		shared62.writeSeq.enabled = 2;
		shared62.pendingValues = Object.create(null);
		Z62.switchTo('web');
		await tick();
		Z62.indexQ[0].res({ lines: [] });
		await tick();
		Z62.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 2, versioned: true, contract: true });
		await tick();
		check('旧草稿借到别卡新序号时不许叠回本卡', Z62.prefsR.current.enabled === true, String(Z62.prefsR.current.enabled));
		check('旧草稿失去归属时不误撤权', Z62.suspend.n === 0, String(Z62.suspend.n));

		// 2.5.63 宿主临时读失败不撤销已确认的 v2 能力（6.2sol 第三十一批复核 5）
		const shared63 = makeSharedPrefs();
		shared63.strict = true;
		shared63.hostBuild = 'orig';
		const Z63 = makeLoadHost(shared63);
		Z63.hostStub.now = 'orig';
		Z63.switchTo('web');
		await tick();
		Z63.indexQ[0].res({ lines: [] });
		await tick();
		Z63.prefsQ[0].res({ status: 'read_error', rev: 0 });
		await tick();
		check('读失败沿用已确认的 strict', shared63.strict === true, String(shared63.strict));
		check('读失败仍走默认值兜底', Z63.prefsR.current.enabled === true, String(Z63.prefsR.current.enabled));

		// 2.5.64 构建探测与路由证明分开：探测不能让在途 v2 写入降低确认标准。
		const shared64 = makeSharedPrefs();
		shared64.strict = true;
		shared64.hostBuild = 'orig';
		const Z64 = makeLoadHost(shared64);
		Z64.hostStub.now = 'other';
		Z64.switchTo('web');
		await tick();
		Z64.indexQ[0].res({ lines: [] });
		await tick();
		Z64.prefsQ[0].res({ status: 'read_error', rev: 0 });
		await tick();
		check('构建变动但偏好读失败时，保留已证实的 v2 写入契约', shared64.strict === true, String(shared64.strict));
		check('宿主身份变化被记下', shared64.hostBuild === 'other', String(shared64.hostBuild));
		/* 同一宿主重新读数成功（v2 契约）：能力恢复 */
		Z64.switchTo('web');
		await tick();
		Z64.indexQ[1].res({ lines: [] });
		await tick();
		Z64.prefsQ[1].res({ status: 'ok', prefs: { enabled: true, intervalSec: 90, subLang: 'zh', skin: 'official' }, rev: 1, versioned: true, contract: true });
		await tick();
		check('重新协商出 v2 后 strict 恢复', shared64.strict === true, String(shared64.strict));

		const makeBusyHost = () => {
			const shared = makeSharedPrefs();
			Object.assign(shared, {
				hostGen: 1, strict: true, negotiated: 'v2', rev: 7, lastSavedRev: 7,
				instanceId: 'pi-a', storeEpoch: 'store-a', lastSavedStore: 'store-a',
				pendingStore: Object.create(null),
			});
			return makeLoadHost(shared);
		};
		const getLockRejection = async (host) => {
			host.write({ intervalSec: 105 });
			await tick();
			host.saveQ[0].res({ busy: true });
			await tick();
			return host.getBusySave();
		};

		const lockBusy = makeBusyHost();
		const firstBusy = await getLockRejection(lockBusy);
		check('锁忙保留 105 秒编辑和发送时的 rev 7', firstBusy?.baseRev === 7 &&
			lockBusy.shared.pendingValues.intervalSec === 105 && lockBusy.saveQ.length === 1);
		const replacementCard = makeLoadHost(lockBusy.shared);
		replacementCard.write(firstBusy.patch, { busyRetry: firstBusy });
		replacementCard.write(firstBusy.patch, { busyRetry: firstBusy });
		await tick();
		const retried = replacementCard.saveQ[0];
		check('重挂卡片后双击只按 rev 7 发一次，网络序号递增',
			replacementCard.saveQ.length === 1 && retried?.baseRev === 7 &&
			retried?.seq > lockBusy.saveQ[0].seq && retried?.patch.intervalSec === 105);
		retried.res({ prefs: { intervalSec: 105 }, rev: 8 });
		await tick();
		check('新卡无本地脏表也能在确认后清共享草稿', !Object.hasOwn(lockBusy.shared.pendingValues, 'intervalSec') &&
			lockBusy.shared.lastSaved.intervalSec === 105 && replacementCard.getBusySave() === null);

		const interruptedRetry = makeBusyHost();
		const initialRecord = await getLockRejection(interruptedRetry);
		interruptedRetry.write(initialRecord.patch, { busyRetry: initialRecord });
		await tick();
		interruptedRetry.saveQ[1].res(null);
		await tick();
		const refreshedRecord = interruptedRetry.getBusySave();
		check('重试结果未知时保留草稿和新按钮，页脚说明未确认',
			refreshedRecord?.baseRev === 7 && refreshedRecord !== initialRecord &&
			interruptedRetry.shared.pendingValues.intervalSec === 105 && interruptedRetry.prefsStatus('zh') === '未确认是否保存');
		interruptedRetry.write(initialRecord.patch, { busyRetry: initialRecord });
		await tick();
		check('结果未知后不会自动补写，原来那颗按钮也已失效', interruptedRetry.saveQ.length === 2);
		if (refreshedRecord) {
			interruptedRetry.write(refreshedRecord.patch, { busyRetry: refreshedRecord });
			interruptedRetry.write(refreshedRecord.patch, { busyRetry: refreshedRecord });
			await tick();
		}
		const manualRetry = interruptedRetry.saveQ[2];
		check('再点新按钮仍只用 rev 7 发一次原字段，并递增请求序号',
			interruptedRetry.saveQ.length === 3 && manualRetry?.baseRev === 7 &&
			manualRetry?.seq > interruptedRetry.saveQ[1].seq && manualRetry?.patch.intervalSec === 105);
		manualRetry?.res({ prefs: { intervalSec: 105 }, rev: 8 });
		await tick();
		check('再次重试有确认后清草稿和按钮', interruptedRetry.shared.lastSavedRev === 8 &&
			interruptedRetry.getBusySave() === null && !Object.hasOwn(interruptedRetry.shared.pendingValues, 'intervalSec'));

		const rereadBusy = makeBusyHost();
		await getLockRejection(rereadBusy);
		rereadBusy.reread();
		await tick();
		rereadBusy.prefsQ.at(-1).res({ status: 'ok', prefs: { enabled: true, intervalSec: 135 }, rev: 8, contract: true,
			versioned: true, v2: true, instanceId: 'pi-a', storeEpoch: 'store-a', genAtFetch: 1 });
		await tick();
		check('先读到新版本时撤下按钮，说明草稿仍保留且不发写入',
			rereadBusy.shared.lastSavedRev === 8 && rereadBusy.shared.lastSaved.intervalSec === 135 &&
			rereadBusy.shared.pendingValues.intervalSec === 105 && rereadBusy.getBusySave() === null &&
			rereadBusy.saveQ.length === 1 && rereadBusy.prefsStatus('zh') === '偏好版本已更新 · 本页草稿仍保留');

		const supersededRetry = makeBusyHost();
		const supersededRecord = await getLockRejection(supersededRetry);
		supersededRetry.write(supersededRecord.patch, { busyRetry: supersededRecord });
		await tick();
		supersededRetry.write({ intervalSec: 120 });
		supersededRetry.saveQ[1].res(null);
		await tick();
		check('重试途中有新编辑时，旧失败回包不恢复按钮', supersededRetry.getBusySave() === null &&
			supersededRetry.shared.pendingValues.intervalSec === 120);

		const queuedBusy = makeBusyHost();
		const queuedRecord = await getLockRejection(queuedBusy);
		queuedBusy.write(queuedRecord.patch, { busyRetry: queuedRecord });
		queuedBusy.shared.rev = 8;
		await tick();
		check('重试在队列里看到新版本时报告冲突、保留草稿且不发 POST',
			queuedBusy.saveQ.length === 1 && queuedBusy.shared.pendingValues.intervalSec === 105 && queuedBusy.shared.conflict);

		const knownConflict = makeBusyHost();
		const staleClick = await getLockRejection(knownConflict);
		knownConflict.shared.rev = 8;
		knownConflict.write(staleClick.patch, { busyRetry: staleClick });
		await tick();
		check('新版本已到但旧按钮尚未重绘时也走冲突分支',
			knownConflict.saveQ.length === 1 && knownConflict.shared.conflict && knownConflict.getBusySave() === null);

		const editedBusy = makeBusyHost();
		const outOfDateButton = await getLockRejection(editedBusy);
		editedBusy.write({ intervalSec: 120 });
		await tick();
		editedBusy.saveQ[1].res({ busy: true });
		await tick();
		editedBusy.write(outOfDateButton.patch, { busyRetry: outOfDateButton });
		await tick();
		check('旧按钮不接管新版 busy，保留新的 120 秒编辑',
			editedBusy.saveQ.length === 2 && editedBusy.getBusySave()?.patch.intervalSec === 120);
		const secondBusy = editedBusy.getBusySave();
		editedBusy.shared.hostGen++;
		editedBusy.shared.storeEpoch = 'store-b';
		editedBusy.write(secondBusy.patch, { busyRetry: secondBusy });
		await tick();
		check('换库后旧按钮不会写入新库', editedBusy.saveQ.length === 2 && editedBusy.getBusySave() === null);

		const thrownRetry = makeBusyHost();
		const beforeThrow = await getLockRejection(thrownRetry);
		thrownRetry.write(beforeThrow.patch, { busyRetry: beforeThrow });
		await tick();
		thrownRetry.saveQ[1].reject(new Error('队列处理器异常'));
		await tick();
		const afterThrow = thrownRetry.getBusySave();
		check('队列抛异常时以结果未知收尾，原字段仍可按原版手动重试', thrownRetry.saveQ.length === 2 &&
			thrownRetry.shared.saving === 0 && afterThrow?.baseRev === 7 &&
			afterThrow.patch.intervalSec === 105 && thrownRetry.prefsStatus('zh') === '未确认是否保存');
		check('队列异常恢复为本次调用的新按钮，保持字段序号和存储域', afterThrow && afterThrow !== beforeThrow &&
			afterThrow.callId === thrownRetry.shared.lastCallId && afterThrow.callId > beforeThrow.callId &&
			afterThrow.marked === beforeThrow.marked && afterThrow.store === beforeThrow.store);

		const oldStoreRetry = makeBusyHost();
		const oldStoreRecord = await getLockRejection(oldStoreRetry);
		oldStoreRetry.write(oldStoreRecord.patch, { busyRetry: oldStoreRecord });
		await tick();
		Object.assign(oldStoreRetry.shared, {
			hostGen: 2, instanceId: 'pi-b', storeEpoch: 'store-b', lastSavedStore: 'store-b', rev: 3, lastSavedRev: 3,
		});
		const newStoreCard = makeLoadHost(oldStoreRetry.shared);
		newStoreCard.write({ intervalSec: 120 });
		await tick();
		newStoreCard.saveQ[0].res({ busy: true });
		await tick();
		const newStoreRecord = newStoreCard.getBusySave();
		oldStoreRetry.saveQ[1].reject(new Error('旧库存储请求异常'));
		await tick();
		check('换库后旧重试异常不覆盖新库的忙重试入口', newStoreRecord?.baseRev === 3 &&
			newStoreRecord.patch.intervalSec === 120 && newStoreCard.getBusySave() === newStoreRecord &&
			newStoreCard.shared.pendingValues.intervalSec === 120);

		const staleRetry = makeBusyHost();
		const beforeStale = await getLockRejection(staleRetry);
		staleRetry.write(beforeStale.patch, { busyRetry: beforeStale });
		await tick();
		staleRetry.reread();
		await tick();
		staleRetry.prefsQ.at(-1).res({ status: 'ok', prefs: { enabled: true, intervalSec: 105 }, rev: 8, contract: true,
			versioned: true, v2: true, instanceId: 'pi-a', storeEpoch: 'store-a', genAtFetch: 1 });
		await tick();
		staleRetry.saveQ[1].res({ stale: true, rev: 8 });
		await tick();
		check('宿主拒绝已发出的旧基准重试时提示重新确认，不推断是哪个窗口写入',
			staleRetry.saveQ[1].baseRev === 7 && staleRetry.shared.lastSavedRev === 8 && staleRetry.shared.conflict &&
			staleRetry.getBusySave() === null && staleRetry.shared.pendingValues.intervalSec === 105 &&
			staleRetry.prefsStatus('zh') === '有改动尚未保存 · 需重新确认偏好');

		// 2.7 applyWebSkin：用户主动形象才写回宿主
		const skStart = client.indexOf('const applyWebSkin = (id, opts) => {');
		check('能切出 applyWebSkin', skStart > 0, skStart);
		const skEnd = client.indexOf('\n\t\t};', client.indexOf('return true;', skStart)) + '\n\t\t};'.length;
		const skinSrc = client.slice(skStart, skEnd);
		const runSkin = (id, opts, prefs0) => {
			const saves = [];
			const dirty = [];
			const ref = { current: { ...prefs0 } };
			const anims = [];
			new Function('wvIndexRef', 'setSkinAnims', 'setSkinId', 'webIdlePoolOf', 'setAnim', 'wvPrefsRef',
				'webSavePrefs', 'webMarkPrefsDirty', 'console',
				skinSrc + '\nreturn applyWebSkin;')({ current: { skins: [{ id: 'official', tree: {} }, { id: 'cyber', tree: {} }] } },
				(v) => anims.push(v), () => {}, () => [], () => {}, ref,
				(patch) => saves.push(patch), (patch) => dirty.push(patch), { log() {} });
		};
		// 上面的调用没返回应用函数，改成取出再调用
		const makeSkin = (prefs0) => {
			const saves = [];
			const dirty = [];
			const ref = { current: { ...prefs0 } };
			const apply = new Function('wvIndexRef', 'setSkinAnims', 'setSkinId', 'webIdlePoolOf', 'setAnim', 'wvPrefsRef',
				'webWritePrefs', 'console',
				skinSrc + '\nreturn applyWebSkin;')({ current: { skins: [{ id: 'official', tree: {} }, { id: 'cyber', tree: {} }] } },
				() => {}, () => {}, () => [], () => {}, ref,
				(patch, opts) => { saves.push(patch); if (!opts || opts.persist !== false) dirty.push(patch); }, { log() {} });
			return { apply, saves, dirty, ref };
		};
		const s1 = makeSkin({ skin: 'official' });
		s1.apply('cyber', { persist: false });
		check('装载时的形象应用不写回宿主', s1.saves.length === 0 && s1.dirty.length === 0 && s1.ref.current.skin === 'official',
			JSON.stringify({ saves: s1.saves, dirty: s1.dirty, skin: s1.ref.current.skin }));
		const s2 = makeSkin({ skin: 'official' });
		s2.apply('cyber');
		check('用户主动换形象会写回宿主并记脏',
			s2.saves.length === 1 && s2.saves[0].skin === 'cyber' && s2.dirty.length === 1 && s2.ref.current.skin === 'cyber',
			JSON.stringify({ saves: s2.saves, dirty: s2.dirty }));

		// 2.5.12l 迟到的 /healthz 探测不能给当前旧宿主再换一代（6.2sol 第四十四批复核 P2-2）
		const LPb = makeLoadHost();
		LPb.shared.hostGen = 1;
		LPb.shared.instanceId = 'pi-a';
		LPb.shared.storeEpoch = 'se-a';
		LPb.shared.negotiated = 'v2';
		LPb.setDeferHost(true);
		LPb.switchTo('both');
		LPb.indexQ[0].res({ lines: [] });
		await tick();
		check('装载先等宿主身份探测', LPb.hostQ.length === 1, String(LPb.hostQ.length));
		// 另一张卡已切到 build-B 的 legacy@2
		LPb.shared.hostGen = 2;
		LPb.shared.instanceId = '';
		LPb.shared.storeEpoch = 'legacy@2';
		LPb.shared.negotiated = 'legacy';
		LPb.shared.hostBuild = 'build-B';
		LPb.hostQ[0].res('build-A');
		await tick();
		check('过期探测不改宿主构建与代次', LPb.shared.hostGen === 2 && LPb.shared.storeEpoch === 'legacy@2' && LPb.shared.hostBuild === 'build-B',
			JSON.stringify({ gen: LPb.shared.hostGen, store: LPb.shared.storeEpoch, build: LPb.shared.hostBuild }));

		// 2.5.12m 首读过期只重读一次；重读再遇换库静默结束（6.2sol 第四十四批复核 P2-3）
		const LMb = makeLoadHost();
		LMb.shared.hostGen = 0;
		LMb.shared.instanceId = 'pi-a';
		LMb.shared.storeEpoch = 'se-a';
		LMb.shared.rev = 1;
		LMb.shared.snapshotVersioned = true;
		LMb.shared.lastSaved = { enabled: true, voiceLang: 'ja' };
		LMb.shared.lastSavedStore = 'se-a';
		LMb.shared.lastSavedRev = 1;
		LMb.switchTo('both');
		LMb.indexQ[0].res({ lines: [] });
		await tick();
		const prefsA = { status: 'ok', prefs: { enabled: true, voiceLang: 'ja', intervalSec: 90, subLang: 'zh', skin: 'official' },
			rev: 1, contract: true, versioned: true, instanceId: 'pi-a', storeEpoch: 'se-a', genAtFetch: 0 };
		// 另一张卡已确认到 se-b 并恢复播报
		LMb.shared.hostGen = 1;
		LMb.shared.storeEpoch = 'se-b';
		LMb.shared.lastSaved = { enabled: true, voiceLang: 'en' };
		LMb.shared.lastSavedStore = 'se-b';
		LMb.shared.lastSavedRev = 1;
		LMb.shared.readState = 'ok';
		LMb.shared.autoPaused = false;
		LMb.prefsQ[0].res(prefsA);
		await tick();
		check('首读过期后重读一次', LMb.prefsQ.length === 2, String(LMb.prefsQ.length));
		// 重读期间又换到 se-c
		LMb.shared.hostGen = 2;
		LMb.shared.storeEpoch = 'se-c';
		LMb.shared.lastSaved = { enabled: true, voiceLang: 'fr' };
		LMb.shared.lastSavedStore = 'se-c';
		LMb.shared.lastSavedRev = 1;
		LMb.prefsQ[1].res(Object.assign({}, prefsA, { storeEpoch: 'se-b', genAtFetch: 1 }));
		await tick();
		check('重读再遇换库静默结束、不暂停新库',
			LMb.st.loaded === false && LMb.shared.readState === 'ok' && LMb.shared.readFailed === false && LMb.shared.autoPaused === false &&
			LMb.shared.lastSaved && LMb.shared.lastSaved.voiceLang === 'fr',
			JSON.stringify({ loaded: LMb.st.loaded, readState: LMb.shared.readState, paused: LMb.shared.autoPaused, lang: LMb.shared.lastSaved && LMb.shared.lastSaved.voiceLang }));
		{
			const S = makeSharedPrefs();
			Object.assign(S, { hostGen: 3, negotiated: 'legacy', storeEpoch: 'legacy@3',
				hostBuild: 'build-A', legacyBuild: 'build-A', lastSavedStore: 'legacy@3',
				lastSaved: { enabled: true, voiceLang: 'ja' }, pendingStore: { enabled: 'legacy@3' } });
			S.pendingValues.enabled = false;
			const A = makeLoadHost(S);
			const B = makeLoadHost(S);
			A.setDeferHost(true);
			B.setDeferHost(true);
			A.switchTo('both');
			A.indexQ[0].res({ lines: [] });
			await tick();
			A.hostQ[0].res(null);
			await tick();
			const supplementId = S.hostProbeSeq;
			B.switchTo('both');
			B.indexQ[0].res({ lines: [] });
			await tick();
			B.hostQ[0].res('build-A');
			await tick();
			A.hostQ[1].res('build-B');
			await tick();
			check('补探按发出时的号判先后，旧补探不能切走活卡的草稿', S.hostProbeAccepted > supplementId &&
				S.hostBuild === 'build-A' && S.hostGen === 3 && S.pendingValues.enabled === false && A.prefsQ.length === 1);
		}
		{
			const L = makeLoadHost();
			const S = L.shared;
			Object.assign(S, { hostGen: 4, negotiated: 'legacy', storeEpoch: 'legacy@4', hostBuild: 'build-A',
				legacyBuild: 'build-A', hostProbeAccepted: 1, hostProbeSeq: 1, hostProbeGen: 4 });
			L.setDeferHost(true);
			L.switchTo('both');
			L.indexQ[0].res({ lines: [] });
			await tick();
			L.hostQ[0].res(null);
			await tick();
			L.hostQ[1].res(null);
			await tick();
			check('两次探测超时后不读无身份的旧协议快照', L.hostQ.length === 2 && L.prefsQ.length === 0 &&
				L.st.loaded === false && S.hostGen === 4 && S.storeEpoch === 'legacy@4');
		}
		{
			const L = makeLoadHost();
			const S = L.shared;
			Object.assign(S, { storeEpoch: 'se-restored', rev: 5, seq: 2, pendingStore: { enabled: 'se-restored', menuLang: 'se-restored' },
				pendingRev: { enabled: 2 }, restoredSeq: { enabled: 2 } });
			S.pendingValues.enabled = false;
			S.pendingValues.menuLang = 'ja';
			S.writeSeq.enabled = 2;
			L.write({ enabled: false }, { restoring: true });
			L.write({ enabled: false }, { restoring: true });
			await tick();
			check('恢复保存进行中重复点击只发一笔，且不带普通草稿', L.saveQ.length === 1 &&
				Object.keys(L.saveQ[0].patch).length === 1 && L.saveQ[0].patch.enabled === false);
			L.saveQ[0].res(null);
			await tick();
			check('恢复保存失败仍能按原值重试，原始基准保持不变', S.pendingValues.enabled === false &&
				S.restoredSeq.enabled === S.writeSeq.enabled && S.pendingRev.enabled === 2 && S.restoredSavingGen === undefined);
			L.write({ enabled: false }, { restoring: true });
			await tick();
			L.saveQ[1].res({ prefs: { enabled: false }, rev: 6 });
			await tick();
			check('恢复保存匹配确认后才清该项，普通草稿仍保留', S.lastSaved.enabled === false &&
				S.restoredSeq.enabled === undefined && S.pendingValues.enabled === undefined && S.pendingValues.menuLang === 'ja');
		}
		{
			const L = makeLoadHost();
			const S = L.shared;
			Object.assign(S, { negotiated: 'v2', hostGen: 2, instanceId: 'pi-a', storeEpoch: 'se-a', lastSavedStore: 'se-a',
				lastSaved: { enabled: true, voiceLang: 'zh' }, rev: 3, lastSavedRev: 3, pendingStore: Object.create(null) });
			L.write({ voiceLang: 'ja' });
			await tick();
			L.saveQ[0].res(null);
			await tick();
			L.switchTo('both');
			L.indexQ[0].res({ lines: [] });
			await tick();
			L.prefsQ[0].res({ status: 'ok', prefs: { enabled: true, voiceLang: 'en' }, rev: 1, contract: true,
				versioned: true, v2: true, instanceId: 'pi-b', storeEpoch: 'se-b', genAtFetch: 2 });
			await tick();
			check('同一张卡的旧编辑随源库归档，不从卡片脏表叠回新库', S.pendingArchived['se-a'].values.voiceLang === 'ja' &&
				L.st.loaded && L.prefsR.current.voiceLang === 'en' && S.pendingValues.voiceLang === undefined);
		}
		deadline.disarm();
	} catch (err) {
		check('用例过程没有抛错', false, String((err && err.stack) || err));
		deadline.disarm();
	}
	const bad = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - bad.length, bad.length);
})();
