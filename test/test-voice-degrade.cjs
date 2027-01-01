// 原声失败只降级当前文件（第六批复核 3）：一条 404 不该把整套官方原声永久否掉
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const deadline = require('./_deadline.cjs');
const voice = read('runtime/electron-helper/voice/voice.js');

const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// 让同一份桌面脚本负责选句、播放、字幕、冷却和自检，只替换外部环境与启动轮询。
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data });
function desktop(index, bridge = true, native = true) {
	const audio = [], captions = [], requests = [], timers = new Map(), nodes = {};
	let now = Date.now();
	const sprite = {
		showWhisper(text) { this.whisperView = [{ text }]; this.whisperOn = true; captions.push(text); },
		renderBubble() {},
	};
	class Audio extends EventTarget {
		constructor(src) { super(); this.src = src; audio.push(this); }
		play() { this.playCalls = (this.playCalls || 0) + 1; return box.pending || Promise.resolve(); }
		fire(type) { if (type === 'playing') this.paused = false; this.dispatchEvent(new Event(type)); }
		pause() { this.paused = true; if (!box.noPauseEvent) this.fire('pause'); }
	}
	const box = {
		Audio, URL, URLSearchParams, sprites: [sprite], BRIDGE: bridge,
		BASE: 'dsh-columbina-pet-bridge://dsh-columbina-pet/dsh-columbina-pet-7340',
		location: { search: '?configUrl=http://localhost:3080/prefix/config' },
		document: Object.assign(new EventTarget(), { getElementById: id => nodes[id] ??= {}, querySelector: () => null }),
		petWindowVisibility: native ? new EventTarget() : null,
		window: Object.assign(new EventTarget(), { __COLUMBINA_VOICE: index }),
		Date: class extends Date { static now() { return now; } },
		setInterval() {}, clearInterval() {},
		setTimeout(fn, ms) { const id = () => fn(); timers.set(id, ms); return id; },
		clearTimeout(fn) { timers.delete(fn); },
		async fetch(url, opts) {
			requests.push([opts.method || 'GET', url]);
			return box.reply();
		},
	};
	const boot = voice.indexOf('  // ---------- 启动 ----------');
	require('node:vm').runInNewContext(voice.slice(0, boot) + `
		window.test = { assetsFetch, stopAssetsCheck, applySettings, loadSettings, watchReplies,
			bind: bindScheduledVisibility,
			scheduleWhisper, lineLocked,
			quiet: () => { quietPref = { on: true, start: 0, end: 1440 }; },
			fixRandom: n => { Math.random = () => n; },
			caption: text => showBubble(text, 3000, true),
			play: (i, mode) => playLine(lineList[i], true, null, mode),
			failed: () => Object.keys(failedOfficialFiles).length + Object.keys(failedOfficialAt).length,
			summary(data, lang) { assetsInfo = data; panelLang = lang; return assetsRows(); } };
	})();`, box);
	return Object.assign(box, box.window.test, {
		api: box.window.__columbinaVoice, sprite, audio, captions, requests, nodes, timers,
		tick(ms) { now += ms; },
		fireTimer() {
			const [fn, ms] = timers.entries().next().value;
			timers.delete(fn); now += ms; fn();
		},
		async next() { this.fireTimer(); await flush(); },
	});
}

function scheduled(index, { hidden = false, page = false, random = 0.25, native = true, ...settings } = {}) {
	const d = desktop(index, true, native);
	d.fixRandom(random);
	d.applySettings({ enabled: true, intervalSec: 90, lines: [76], voiceLang: 'zh', ...settings }, true);
	d.document.hidden = page;
	if (native) d.petWindowVisibility.hidden = hidden;
	d.watchReplies();
	d.unbind = d.bind();
	d.hide = (value, target = d.petWindowVisibility) => {
		target.hidden = value;
		target.dispatchEvent(new Event('visibilitychange'));
	};
	return d;
}

function checkDefaults(index) {
	function page(settings) {
		const d = scheduled(index, { enabled: false, ...settings });
		d.window.setTimeout = d.setTimeout;
		d.window.clearTimeout = d.clearTimeout;
		d.document.createElement = tag => ({ tag });
		d.scripts = [];
		d.write = (script, value) => {
			d.document.currentScript = script;
			d.window.__COLUMBINA_VOICE_SETTINGS = value;
			d.document.currentScript = null;
		};
		d.document.head = {
			appendChild(script) {
				script.parentNode = this;
				d.scripts.push(script);
			},
			removeChild(script) { script.parentNode = null; },
		};
		d.loadSettings();
		return d;
	}
	const normal = page({ enabled: true });
	const [first] = normal.timers.keys();
	const script = normal.scripts[0];
	const { onload, onerror } = script;
	normal.loadSettings();
	check('默认脚本只有一份在途', normal.scripts.length === 1 && script.parentNode === normal.document.head);
	normal.write(script, { enabled: true, lines: [76], intervalSec: 160 });
	onload();
	check('成功后移除默认脚本、不再轮询，不重排首句', !script.parentNode && normal.timers.size === 1 &&
		normal.timers.has(first) && normal.api.nextInMs === 14500 && normal.api.state().settings.intervalSec === 160);
	normal.window.__COLUMBINA_VOICE_SETTINGS = { enabled: false };
	onload();
	onerror();
	normal.loadSettings();
	check('旧回调和重复请求不再改默认值', normal.scripts.length === 1 && normal.api.enabled && normal.timers.size === 1);
	normal.hide(true); normal.hide(false);
	check('恢复不重读成功脚本，使用新间隔和抖动', normal.api.nextInMs === 163750 && normal.timers.size === 1);
	normal.unbind();

	const retry = page();
	retry.write(retry.scripts[0], { enabled: true });
	retry.scripts[0].onerror();
	check('载入错误不采纳残留值，只等 15 秒重试', !retry.api.enabled && retry.timers.size === 1 &&
		[...retry.timers.values()][0] === 15000);
	if (retry.timers.size === 1 && !retry.api.enabled) {
		const [stale] = retry.timers.keys();
		retry.hide(true);
		check('原生隐藏暂停重试', !retry.timers.size);
		retry.hide(false);
		stale();
		retry.hide(false);
		check('恢复后旧重试失效，仅留一轮完整等待', retry.scripts.length === 1 && retry.timers.size === 1 &&
			[...retry.timers.values()][0] === 15000);
		retry.fireTimer();
		const second = retry.scripts[1];
		check('新的读取不能沿用旧全局值', !retry.window.__COLUMBINA_VOICE_SETTINGS && !retry.api.enabled);
		second.onload();
		check('脚本无结果仍可重试，保留禁用', !retry.api.enabled && retry.timers.size === 1);
		retry.window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
		check('缓存页面暂停读取', !retry.timers.size);
		retry.window.dispatchEvent(new Event('pageshow'));
		retry.fireTimer();
		retry.write(retry.scripts[2], { enabled: false, intervalSec: 170 });
		retry.scripts[2].onload();
		check('两次失败后重试成功，无多余节点和计时器', retry.scripts.every(s => !s.parentNode) &&
			!retry.timers.size && retry.api.state().settings.intervalSec === 170);
	}
	retry.unbind();

	const fail = page({ hidden: true });
	fail.scripts[0].onerror();
	check('首次可以隐藏读取，失败不在后台重试', fail.scripts.length === 1 && !fail.timers.size);
	fail.hide(false);
	for (let i = 0; i < 2; i++) {
		fail.fireTimer();
		fail.scripts.at(-1).onerror();
	}
	fail.hide(true, fail.document);
	fail.hide(false, fail.document);
	check('连续失败只重试两次，隐藏再恢复不重置次数', fail.scripts.length === 3 && !fail.timers.size && !fail.api.enabled);
	fail.unbind();

	for (const payload of [null, 'bad', [], {}, { at: '2026-12-30' }, { unknown: true }, { enabled: 'false', intervalSec: 80 }, { enabled: 0 }]) {
		const invalid = page();
		invalid.write(invalid.scripts[0], payload);
		invalid.scripts[0].onload();
		check('异常默认值不打开原声 ' + JSON.stringify(payload), !invalid.api.enabled &&
			invalid.timers.size === 1 && [...invalid.timers.values()][0] === 15000);
		invalid.unbind();
		check('文档退出时清空待重试任务 ' + JSON.stringify(payload), !invalid.timers.size);
	}

	const partial = page({ intervalSec: 135 });
	partial.write(partial.scripts[0], { intervalSec: 80 });
	partial.scripts[0].onload();
	check('仅给间隔的默认值不启用原声、不清空白名单', !partial.api.enabled && !partial.timers.size &&
		partial.api.state().settings.intervalSec === 80 && partial.api.state().settings.lines === 1);
	partial.unbind();

	const toggle = page({ intervalSec: 135, lines: [] });
	toggle.write(toggle.scripts[0], { enabled: true });
	toggle.scripts[0].onload();
	check('仅给开关不重置间隔或空白名单', toggle.api.enabled &&
		toggle.api.state().settings.intervalSec === 135 && toggle.api.state().settings.lines === 0);
	toggle.unbind();

	const stalled = page();
	const old = stalled.scripts[0], oldLoad = old.onload;
	const [expire] = stalled.timers.keys();
	check('未收到脚本回调时有一次有界等待', stalled.timers.size === 1 && stalled.timers.get(expire) === 8000);
	if (expire) {
		stalled.hide(true);
		stalled.fireTimer();
		check('隐藏期间清掉超时节点，后台不重试', !old.parentNode && !old.onload && !old.onerror &&
			!stalled.timers.size && !stalled.api.enabled);
		stalled.hide(false);
		check('超时后回到前台先等 15 秒', stalled.timers.size === 1 && [...stalled.timers.values()][0] === 15000);
		stalled.fireTimer();
		const second = stalled.scripts[1];
		stalled.write(old, { enabled: true });
		oldLoad();
		expire();
		check('过期回调不能结束新一轮', second.parentNode && stalled.timers.size === 1);
		second.onload();
		check('超时脚本迟到写入不能冒充无结果的新脚本', !stalled.api.enabled &&
			stalled.timers.size === 1 && [...stalled.timers.values()][0] === 15000);
		stalled.fireTimer();
		stalled.fireTimer();
		stalled.hide(true); stalled.hide(false);
		check('混合超时与无结果仍只尝试三次', !stalled.timers.size && stalled.scripts.length === 3 &&
			stalled.scripts.every(s => !s.parentNode) && !stalled.api.enabled);
	}
	stalled.unbind();

	const late = page();
	const hanging = late.scripts[0];
	const callback = hanging.onload;
	late.tick(500);
	late.hide(true); late.hide(false);
	check('脚本未回时不叠加读取，只保留本次超时任务', late.scripts.length === 1 &&
		late.timers.size === 1 && [...late.timers.values()][0] === 8000);
	late.window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
	late.write(hanging, { enabled: true });
	callback();
	check('文档销毁时解绑并忽略迟到成功', !hanging.parentNode && !hanging.onload && !hanging.onerror &&
		!late.api.enabled && !late.timers.size);
}

async function checkScheduled(index) {
	for (const [native, page] of [[false, false], [true, false], [false, true], [true, true]]) {
		const d = scheduled(index);
		const [timer, delay] = d.timers.entries().next().value;
		if (native) d.hide(true);
		if (page) d.hide(true, d.document);
		// 模拟事件循环已取出到期任务，哪怕刚刚 clearTimeout，旧回调也可能执行。
		d.timers.delete(timer);
		d.tick(delay);
		timer();
		await flush();
		const calls = d.audio.reduce((n, a) => n + a.playCalls, 0);
		const expected = native || page ? 0 : 1;
		check('原声到期 窗口隐藏=' + native + ' 页面隐藏=' + page,
			delay === 14500 && d.audio.length === expected && calls === expected,
			'构造 ' + d.audio.length + ' 播放 ' + calls);
	}
	const d = scheduled(index, { hidden: true });
	d.hide(true, d.document);
	d.hide(false);
	check('初始原生快照隐藏，页面未恢复时不排首轮', !d.timers.size && !d.api.nextInMs);
	d.hide(false, d.document);
	const [stale] = d.timers.keys();
	d.tick(1000);
	d.hide(false);
	check('首次可见只等首轮，重复事件不重置', d.timers.size === 1 && d.timers.has(stale) && d.api.nextInMs === 13500);
	d.hide(true);
	d.applySettings({ enabled: true, intervalSec: 120, lines: [76] }, true);
	d.scheduleWhisper(120000);
	d.api.setEnabled(false);
	d.api.setEnabled(true);
	d.tick(240000);
	check('隐藏期间改间隔、开关都无计时器', !d.timers.size && !d.api.nextInMs);
	d.hide(false);
	const [fresh] = d.timers.keys();
	stale();
	await flush();
	check('恢复重等新间隔与抖动，过期任务不能清掉新轮次',
		d.timers.size === 1 && d.timers.has(fresh) && d.api.nextInMs === 123750 && !d.audio.length);
	d.api.setEnabled(false);
	d.hide(true); d.hide(false);
	check('禁用后恢复保持关闭', !d.timers.size && !d.api.nextInMs);
	const page = scheduled(index, { native: false });
	page.hide(true, page.document);
	check('无原生桥时仍能由页面取消', !page.timers.size);
	page.hide(false, page.document);
	page.window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
	page.hide(false, page.document);
	check('页面挂起后忽略重复可见通知', !page.timers.size);
	page.window.dispatchEvent(new Event('pageshow'));
	check('缓存页面返回恢复唯一计时器', page.timers.size === 1 && page.api.nextInMs === 93750);
	page.unbind();
	page.window.dispatchEvent(new Event('pageshow'));
	const listeners = require('node:events').getEventListeners;
	check('解绑撤销排程并移除监听，只留原有回复监听', !page.timers.size &&
		listeners(page.window, 'pagehide').length === 0 && listeners(page.window, 'pageshow').length === 0 &&
		listeners(page.document, 'visibilitychange').length === 1);
}

async function checkAutoOwnership(index) {
	const short = { lines: null, random: 0.9 };
	for (const [kind, settings] of [['整句', {}], ['短片', short]]) {
		const queued = scheduled(index, settings);
		queued.fireTimer();
		queued.hide(true); queued.hide(false);
		await flush();
		check(kind + '入队后隐藏再恢复，撤掉旧字幕与锁，无补播', !queued.audio.length &&
			!queued.lineLocked() && !queued.sprite.whisperOn && queued.timers.size === 1);
		for (const started of [false, true]) {
			const d = scheduled(index, settings);
			const pending = Promise.withResolvers();
			d.pending = pending.promise;
			d.noPauseEvent = true;
			await d.next();
			const a = d.audio[0];
			a.duration = 10;
			if (started) a.fire('playing');
			if (started && kind === '整句') {
				a.currentTime = 9.99; a.fire('timeupdate');
				check('整句换段后更新字幕归属', d.captions.length === 2 && d.captions[1] === index.lines[76].s.zh.at(-1)[1]);
			}
			const before = d.captions.length;
			const name = kind + (started ? '在播' : '缓冲');
			d.scheduleWhisper();
			check(name + '重排不打断本句', !a.paused && d.api.speaking && d.timers.size === 1);
			d.hide(true, d.document);
			check(name + '隐藏不依赖 pause 事件就能停播、收字幕、放行队列',
				a.paused && !d.api.current && !d.api.speaking && !d.sprite.whisperOn && !d.lineLocked() && !d.timers.size);
			d.hide(false, d.document);
			d.pending = null;
			d.api.playLine(0); await flush();
			const manual = d.audio[1];
			manual.fire('playing');
			const view = d.sprite.whisperView;
			for (const type of ['playing', 'error', 'timeupdate', 'pause', 'ended']) a.fire(type);
			pending.reject(Object.assign(new Error('aborted'), { name: 'NotSupportedError' }));
			await flush();
			d.hide(true);
			check(name + '迟到开播只停自身，错误和拒播不触发降级，手动音频和新字幕继续',
				a.paused && d.audio.length === 2 && !manual.paused && d.api.current?.src === manual.src &&
				d.sprite.whisperView === view && d.sprite.whisperOn && d.captions.length === before + 1 &&
				d.api.playbackLog().length === Number(started) + 1 && !d.failed() && d.lineLocked());
			d.api.setEnabled(false);
			check(name + '公开禁用仍会强制停止手动音频', manual.paused && !d.api.speaking);
		}
	}
	const d = scheduled(index, { voiceLang: 'ja' });
	const peer = scheduled(index, { voiceLang: 'en' });
	await d.next(); await peer.next();
	d.audio[0].fire('playing'); peer.audio[0].fire('playing');
	d.sprite.showWhisper('宿主接手');
	d.play(0, 'after-current');
	d.hide(true);
	await flush();
	check('日语定时取消不收宿主气泡，不解除天气的新锁，不影响另一窗英语播放',
		d.audio[0].paused && d.audio[0].src.endsWith('ja/33.ogg') && d.sprite.whisperOn && d.lineLocked() &&
		d.audio.length === 2 && d.api.speaking && !peer.audio[0].paused && peer.audio[0].src.endsWith('en/33.ogg'));
	d.audio[1].fire('playing'); d.hide(false); d.hide(true);
	check('天气排队后接手，隐藏不撤下新声音与字幕', !d.audio[1].paused && d.sprite.whisperOn);
	peer.api.setEnabled(false);
	peer.hide(true); peer.hide(false);
	check('关闭定时撤回在播且恢复不补念', peer.audio[0].paused && !peer.sprite.whisperOn && !peer.timers.size);
	for (const reason of ['勿扰', '工作']) {
		const blocked = scheduled(index);
		if (reason === '勿扰') blocked.quiet();
		else blocked.sprite.workState = 'thinking';
		await blocked.next();
		check(reason + '照旧拦截自动原声', !blocked.audio.length && blocked.timers.size === 1);
	}
}

async function checkAutoFallback(index) {
	// 当前原声索引没有多片映射，另造旧格式的整条与分段，播放仍用真实队列。
	for (const split of [false, true]) {
		const ids = ['c0060', 'c0061'];
		const fixture = { ...index, lines: [[ids, '甲乙', 2, '', split ? [[ids, '甲乙']] : null, 'zh/test.ogg']] };
		for (const where of ['两片之间', '第二片缓冲']) {
			const d = scheduled(fixture, { lines: [0] });
			await d.next(); d.audio[0].fire('error'); await flush();
			const first = d.audio[1];
			first.fire('playing'); first.fire('ended');
			const buffered = where === '第二片缓冲';
			if (buffered) await flush();
			d.hide(true); d.hide(false);
			if (buffered) d.audio[2].fire('playing');
			await flush();
			check((split ? '分段' : '整条') + '回退在' + where + '隐藏，取消剩余声音和字幕',
				d.failed() === 2 && first.src.endsWith('c0060.ogg') && d.audio.length === 2 + Number(buffered) &&
				(!buffered || d.audio[2].paused) && !d.api.speaking && !d.sprite.whisperOn &&
				d.api.playbackLog().length === 1 && d.timers.size === 1);
		}
	}
	for (const mid of [false, true]) {
		const d = scheduled(index);
		await d.next();
		if (mid) d.audio[0].fire('playing');
		d.audio[0].fire('error'); await flush();
		const old = [...d.timers.keys()].find(fn => d.timers.get(fn) < 10000);
		const before = d.captions.length;
		check((mid ? '开播后失败' : '无映射') + '可见时按原规则回退字幕',
			!!old && d.captions.at(-1).startsWith('原声暂不可用') && before === 1 + Number(mid));
		d.hide(true); d.hide(false);
		old(); await flush();
		check('隐藏撤回无声换段，迟到回调不复活', d.captions.length === before && !d.sprite.whisperOn &&
			d.timers.size === 1 && !d.lineLocked());
		await d.next();
		check('完整等待后只有下一轮重新尝试原声', d.audio.length === 2 && d.audio[1].playCalls === 1);
	}
	const racing = scheduled(index);
	await racing.next();
	racing.audio[0].fire('error');
	racing.hide(true); racing.hide(false);
	await flush();
	check('加载失败与异步回退间撤销，不再弹字幕', !racing.captions.length && racing.timers.size === 1);
}

function replyDesktop(index, watch = true) {
	const d = desktop(index);
	d.api.setEnabled(false);
	if (watch) d.watchReplies();
	d.innerWidth = d.innerHeight = 500;
	const bubble = d.sprite.bubble = {
		classList: { contains: name => name === 'is-on' },
		textContent: '', visible: true, left: 10,
		checkVisibility(opts) { return opts.visibilityProperty && opts.opacityProperty && this.visible; },
		getBoundingClientRect() { return { width: 100, height: 40, left: this.left, right: this.left + 100, top: 20, bottom: 60 }; },
	};
	d.document.querySelector = () => bubble;
	d.sprite.showWhisper = text => {
		bubble.textContent = text;
		d.sprite.whisperOn = true;
		d.sprite.whisperView = [{ text }];
		d.document.dispatchEvent(new Event('pet:whisper'));
	};
	d.hide = hidden => {
		d.petWindowVisibility.hidden = hidden;
		d.petWindowVisibility.dispatchEvent(new Event('visibilitychange'));
	};
	return d;
}

async function checkReplies(index) {
	const d = replyDesktop(index);
	const bubble = d.sprite.bubble;
	const reply = d.sprite.showWhisper;
	const scan = async () => { d.tick(2000); if (d.timers.size) d.fireTimer(); await flush(); };
	const text = '这样做对不对？对不对？';
	reply(text);
	await scan();
	check('连续两个确认问句只起一次「对不对」', d.audio.length === 1 && d.audio[0].src.endsWith('/c0769.ogg'));
	d.audio[0].fire('ended'); await flush();
	check('第二个确认问句不重复排同一切片', d.audio.length === 1);
	d.document.dispatchEvent(new Event('pet:whisper')); await scan();
	d.document.dispatchEvent(new Event('pet:whisper')); await scan();
	check('待机重绘跨过冷却也不复读同一个回复', d.audio.length === 1);
	reply(text);
	await scan();
	check('同文的新回复仍可正常配音', d.audio.length === 2);
	d.audio.at(-1).fire('ended'); await flush();
	reply('你好！谢谢你们！');
	bubble.visible = false; await scan();
	bubble.visible = true; bubble.left = 510; reply('你好！谢谢你们！'); await scan();
	bubble.left = 10; d.document.hidden = true; reply('你好！谢谢你们！'); await scan();
	d.document.hidden = false; reply('你好！谢谢你们！'); d.sprite.whisperOn = false; await scan();
	check('隐藏、移出窗口、页面不可见或残留文字都不出声', d.audio.length === 2);
	reply('你好！谢谢你们！');
	await scan();
	check('不同切片的第一段正常开播', d.audio.at(-1).src.endsWith('/c0092.ogg'));
	reply('你好！谢谢你们！');
	d.audio.at(-1).fire('ended'); await flush();
	check('同文新气泡顶掉旧气泡，旧回复第二段失效', d.audio.length === 3);
	await scan();
	d.audio.at(-1).fire('ended'); await flush();
	check('可见回复的两个不同切片照常顺序播放', d.audio.length === 5 && d.audio.at(-1).src.endsWith('/c0434.ogg'));
	bubble.visible = false;
	d.audio.at(-1).fire('playing'); await flush();
	check('缓冲期间气泡消失，迟到的播放立即停下', d.audio.at(-1).paused && !d.api.speaking);
	bubble.visible = true;
	reply(text); d.tick(2000); d.fireTimer();
	d.sprite.whisperOn = false;
	await flush();
	check('尚未出队就被撤下的回复不创建音频', d.audio.length === 5);
	check('显式点播无需回复气泡', d.api.speak('谢谢你们').join() === 'c0434');
	await flush();
	check('显式点播正常开播', d.audio.length === 6 && d.audio.at(-1).src.endsWith('/c0434.ogg'));
}

async function checkReplyTiming(index) {
	const d = replyDesktop(index);
	const reply = d.sprite.showWhisper;
	const waitForReply = async text => { reply(text); await d.next(); };
	const end = async ms => { d.tick(ms); d.audio.at(-1).fire('ended'); await flush(); };
	await waitForReply('马上就要回去了。');
	d.audio[0].fire('playing');
	await waitForReply('你好！');
	await waitForReply('谢谢你们！');
	check('新回复不打断正在播的长片段', d.audio.length === 1 && !d.audio[0].paused);
	await end(1660);
	check('只补播最新可见回复，无需下一次重绘', d.audio.length === 2 && d.audio[1].src.endsWith('/c0434.ogg'));
	await end(810);
	await waitForReply('这样做对不对？');
	await end(515);
	await waitForReply('谢谢你们！');
	check('冷却只补剩下的 135 毫秒', d.audio.length === 3 && d.timers.size === 1 &&
		[...d.timers.values()][0] === 135);
	await d.next();
	check('冷却到期主动重查一次', d.audio.length === 4 && d.audio[3].src.endsWith('/c0434.ogg') && !d.timers.size);
	await end(810);
	await waitForReply('马上就要回去了。');
	d.document.dispatchEvent(new Event('pet:whisper'));
	await end(2760);
	await waitForReply('马上就要回去了。');
	check('播放中重复通知不把后续同文新回复认作字幕', d.audio.length === 6);
	await waitForReply('谢谢你们！');
	d.sprite.whisperOn = false;
	await end(2300);
	check('等待播放结束时已撤下的回复不补播', d.audio.length === 6);

	const logSize = d.api.playbackLog().length;
	d.caption('谢谢你们！');
	if (d.timers.size) await d.next();
	check('自己弹的原声字幕不自动配音', d.audio.length === 6);
	d.hide(true); d.caption('谢谢你们！'); d.hide(false);
	check('原声字幕也不会在隐藏时被误记成新回复', d.api.playbackLog().length === logSize && !d.timers.size);
	await waitForReply('谢谢你们！');
	check('同文的新回复与自己的字幕分开判定', d.audio.length === 7);
	await end(810);
	d.sprite.workState = 'working';
	await waitForReply('你好！');
	d.sprite.workState = null;
	check('工作期间不抢播、结束后不追读', d.audio.length === 7 && !d.timers.size);
}

async function checkWindowVisibility(index) {
	const d = replyDesktop(index);
	const reply = d.sprite.showWhisper;
	const text = '这样做对不对？';
	reply(text); d.hide(true); d.hide(false);
	check('稳定期内隐藏又恢复，撤回旧配音', !d.timers.size);
	d.hide(true); reply(text); d.hide(false);
	check('原生窗口隐藏即使页面可见也不排队，恢复不补念', !d.timers.size && !d.audio.length);
	reply('你好！谢谢你们！'); await d.next();
	d.audio[0].fire('playing');
	d.hide(true); d.hide(false);
	d.audio[0].fire('ended'); await flush();
	check('两段之间快速最小化和还原，旧第二段仍作废', d.audio.length === 1);
	d.tick(2000); reply(text); await d.next();
	d.hide(true); d.hide(false);
	d.audio[1].fire('playing'); await flush();
	check('缓冲时隐藏，恢复后迟到的播放立即停止', d.audio[1].paused && !d.api.speaking);
	d.tick(2000); reply(text); await d.next();
	d.audio[2].fire('playing');
	const log = d.api.playbackLog();
	check('恢复后新回复正常，诊断记录来源、片段及窗口状态',
		log.at(-1).event === 'playing' && log.at(-1).id === 'c0769' && log.at(-1).source === 'reply' &&
		log.some(row => row.event === 'hidden' && row.windowHidden && !row.pageHidden));
	log.at(-1).source = 'changed';
	check('诊断查询返回副本', d.api.playbackLog().at(-1).source === 'reply');
	d.hide(true);
	for (let i = 0; i < 60; i++) reply('不应记录的正文-' + i);
	const recent = d.api.playbackLog();
	check('只保留最近 48 个事件，字段不含正文或地址', recent.length === 48 &&
		!JSON.stringify(recent).includes('不应记录') && recent.every(e =>
			Object.keys(e).sort().join() === 'bubbleOn,event,id,ms,pageHidden,reply,source,windowHidden'));
}

// 从宿主的 say 叶子一路跑过真实读入、气泡创建和配音监听。刻意用同一句话反复换来源。
async function checkWhisperSources(index) {
	const d = replyDesktop(index, false);
	d.Event = Event;
	d.PetSprite = class {};
	d.BUBBLE_DURATION_MS = 5000;
	d.window.setTimeout = () => 1;
	d.window.clearTimeout = () => {};
	require('node:vm').runInNewContext(read('runtime/electron-helper/shared-core.js') +
		'\nconst S = PetShared;\n' + read('runtime/electron-helper/events.js') +
		'\nwindow.say = data => applySayLeaf("main", { data });', d);
	const sp = d.sprite;
	Object.assign(sp, d.PetSprite.prototype, {
		pet: { id: 'main' }, animations: { events: {} },
		renderBubble() { this.bubble.textContent = this.whisperView?.[0]?.text || ''; },
	});
	const say = data => d.window.say({ text: '谢谢你', anim: false, ...data });
	const ai = { source: 'ai-whisper' };
	say(ai);
	d.watchReplies();
	check('监听器晚启动，纯文字 AI 碎碎念可见且无配音', sp.whisperOn && sp.bubble.textContent === '谢谢你' &&
		!sp.whisperImage && !d.timers.size && !d.audio.length);
	say({ image: 'chat' });
	check('带图聊天照常进入稳定等待', d.timers.size === 1 && sp.whisperImage === 'chat');
	say({ ...ai, image: 'meme' });
	d.document.dispatchEvent(new Event('pet:whisper'));
	d.hide(true); d.hide(false); d.tick(6000); await flush();
	check('带图 AI 碎碎念替换同文聊天，撤销旧等待且恢复时也不播', sp.whisperOn &&
		sp.whisperImage === 'meme' && !d.timers.size && !d.audio.length);
	say({ image: 'chat' }); await d.next();
	check('下一条同文带图聊天只配单数感谢', d.audio.length === 1 && d.audio[0].src.endsWith('/c0061.ogg'));
	d.audio[0].fire('playing');
	say({ text: '对不对？' }); await d.next();
	say(ai);
	d.audio[0].fire('ended'); await flush();
	check('AI 碎碎念顶掉正在等旧音频的聊天，既不抢播也不补播', d.audio.length === 1 &&
		!d.timers.size && !d.audio[0].paused && !d.api.speaking);
	d.tick(2000);
	say({ text: '你好！谢谢你！' }); await d.next();
	d.audio[1].fire('playing');
	say(ai); d.audio[1].fire('ended'); await flush();
	check('两片之间换成 AI 碎碎念，不播上一条的下一片', d.audio.length === 2 && !d.timers.size);
	d.tick(2000); say({}); await d.next();
	say(ai); d.audio[2].fire('playing'); await flush();
	check('缓冲时被 AI 碎碎念替换，迟来的聊天开播立即取消', d.audio[2].paused && !d.api.speaking);
	d.window.say({ clear: true });
	check('清空气泡后没有旧来源残留', !sp.whisperOn && !sp.whisperView && !d.timers.size);
	d.tick(2000); say({}); await d.next();
	check('无来源的原有聊天仍可配音', d.audio.length === 4 && d.audio[3].src.endsWith('/c0061.ogg'));
	d.audio[3].fire('ended'); await flush();
}

async function run() {
	deadline.arm(20000, 'voice-degrade 用例（有 Promise 没结算）');
	const { readVoiceIndex, voiceManifest } = await import('../lib/voice-pack.js');
	const index = readVoiceIndex(path.join(root, 'runtime/electron-helper/voice/voice-index.js'));
	checkDefaults(index);
	await checkScheduled(index);
	await checkAutoOwnership(index);
	await checkAutoFallback(index);
	await checkReplies(index);
	await checkReplyTiming(index);
	await checkWindowVisibility(index);
	await checkWhisperSources(index);
	const prefix = { zh: '原声暂不可用', ja: '音声を再生できません', en: 'Audio unavailable' };
	for (const lang of Object.keys(prefix)) {
		const d = desktop(index);
		d.applySettings({ voiceLang: 'ja', subLang: lang, lines: [76] });
		d.api.whisper('musing', true);
		await flush();
		const a = d.audio[0];
		check(lang + ' 勾选 76，日语原声走完整桥接前缀', a.src === d.BASE + '/voice/official/ja/33.ogg');
		a.fire('error'); a.fire('playing');
		await flush();
		for (let i = 0; i < 12 && d.timers.size; i++) await d.next();
		const expected = index.lines[76].s[lang].map(s => s[1]);
		expected[0] = prefix[lang] + ' · ' + expected[0];
		check(lang + ' 无声时按字幕语言分段，只提示一次，不播无关片段',
			JSON.stringify(d.captions) === JSON.stringify(expected) && !d.api.speaking && d.audio.length === 1);
		d.applySettings({ voiceLang: lang, lines: [] });
		check(lang + ' 空白名单不抽台词', d.api.whisper('musing', true) === null);
	}

	const d = desktop(index);
	d.api.playLine(76); await flush();
	d.audio[0].fire('error'); await flush();
	d.audio[0].fire('playing');
	d.play(76); await flush();
	check('迟到的 playing 不解除 30 秒自动冷却', d.audio.length === 1 && d.failed() === 2);
	const old = [...d.timers.keys()][0];
	d.play(0); await flush();
	const other = d.audio.at(-1);
	old();
	check('另一条照播，旧字幕不能回来', d.audio.length === 2 && d.captions.length === 2);
	d.play(76);
	check('自动播放不打断当前音频', !other.paused && d.api.speaking);
	d.api.playLine(76); await flush();
	check('手动可打断并重试', other.paused && d.audio.length === 3);
	d.audio.at(-1).fire('error'); await flush();
	d.tick(31000);
	d.play(76); await flush();
	check('冷却到期可再试', d.audio.length === 4);
	d.audio.at(-1).fire('playing');
	check('确认开口清掉失败记录', d.failed() === 0);
	d.play(0, 'after-current'); await flush();
	check('天气播报排在当前原声后面', d.audio.length === 4 && !d.audio.at(-1).paused);
	d.audio.at(-1).fire('ended'); await flush();
	check('前一句自然结束后天气播报开口', d.audio.length === 5);

	const mid = desktop(index);
	mid.api.playLine(76); await flush();
	const playing = mid.audio[0];
	playing.fire('playing');
	playing.currentTime = 24;
	playing.fire('seeked');
	const part = mid.captions.at(-1);
	playing.fire('error'); await flush();
	check('中途解码失败从当段接读，释放音频', part !== mid.captions[0] &&
		mid.captions.at(-1) === prefix.zh + ' · ' + part && !mid.api.speaking && mid.timers.size === 1);
	mid.api.stop();
	check('取消无声回退立即收起并停止换段', !mid.sprite.whisperOn && !mid.timers.size);
	mid.api.playLine(76); await flush();
	mid.audio.at(-1).fire('error'); await flush();
	mid.sprite.showWhisper('宿主新通知');
	await mid.next();
	check('新通知顶替后旧字幕不再抢回', mid.captions.at(-1) === '宿主新通知' && !mid.timers.size);

	const restored = desktop(index);
	restored.applySettings({ enabled: false, intervalSec: 135, lines: [76], at: '2026-12-13' }, true);
	restored.applySettings({ enabled: true, intervalSec: 90, lines: null, at: '2026-10-29' });
	const settings = restored.api.state().settings;
	check('桌面关闭自动播放后，旧默认值不能覆盖间隔和勾选', !settings.enabled && settings.intervalSec === 135 && settings.lines === 1);

	const http = desktop(index, false);
	http.api.playLine(76); await flush();
	http.reply = () => response({ voice: { ready: true } });
	await http.assetsFetch(false);
	check('独立 HTTP 沿用 configUrl 的路径', http.audio[0].src === 'http://localhost:3080/prefix/voice/official/zh/33.ogg' &&
		http.requests[0][1] === 'http://localhost:3080/prefix/voice/health');

	const client = read('lib/client.js');
	const webStart = client.indexOf('const webVoiceRepairLabel');
	const webEnd = client.indexOf('\n};', webStart) + '\n};'.length;
	const webLabel = new Function(client.slice(webStart, webEnd) + '\nreturn webVoiceRepairLabel;')();
	for (const [title, data, ok, text, expectedFailures] of [
		['修复成功', { voice: { ready: true }, repaired: true }, true, '语音包已修好', 0],
		['原本齐全', { voice: { ready: true }, repaired: false }, true, '语音包已齐全', 0],
		['仍有缺失', { voice: { ready: false }, repaired: false }, true, '修复未完成，仍有语音缺失', 2],
		['请求失败', { voice: { ready: true }, repaired: true }, false, '暂时无法检查语音包', 2],
		['语音目录不可读', { voice: { ready: false, error: 'EACCES' } }, true, '暂时无法检查语音包', 2],
	]) {
		const h = desktop(index);
		h.api.playLine(76); await flush();
		h.audio[0].fire('error'); await flush();
		h.reply = () => response(data, ok ? 200 : 503);
		await h.assetsFetch(true);
		const note = h.nodes['cv-assets-note'].textContent;
		check(title + '的两端提示和桌面失败记录', webLabel(ok ? data : null) === text &&
			(ok ? note.startsWith(text) : note.includes('HTTP 503')) &&
			h.captions.at(-1) === text && h.failed() === expectedFailures);
	}

	const h = desktop(index);
	const rows = () => h.nodes['cv-assets'].innerHTML;
	const ready = { voice: { ready: true, files: 231 } };
	for (const status of [403, 200, 401, 200]) {
		h.reply = () => response(ready, status);
		const pending = h.assetsFetch(false);
		check(status + ' 检查中不残留旧计数', rows().includes('检查中') && !rows().includes('231'));
		await pending;
		check(status + ' 主区与请求结果相符', status === 200 ? rows().includes('已就绪') :
			rows().includes('暂时无法检查') && !rows().includes('231') && h.nodes['cv-assets-note'].textContent.includes(status));
	}
	const before = h.requests.length;
	h.reply = () => h.requests.length === before + 1 ? response(null, 502) : response({ busy: true });
	await Promise.all([h.assetsFetch(true), h.assetsFetch(true)]);
	for (let i = 0; i < 61; i++) await h.next();
	const calls = h.requests.slice(before);
	check('桥接超时后超过 120 秒仍只观察同一任务', rows().includes('修复中') && h.nodes['cv-assets-repair'].disabled &&
		calls[0].join() === 'POST,' + h.BASE + '/voice/repair' && calls.slice(1).every(r => r.join() === 'GET,' + h.BASE + '/voice/health'));
	h.reply = () => response({ voice: { ready: false }, lastError: 'download failed' });
	await h.next();
	check('最终失败时停止轮询且可重试', !h.timers.size && !h.nodes['cv-assets-repair'].disabled &&
		h.nodes['cv-assets-note'].textContent.includes('修复未完成'));
	h.reply = () => response({ busy: true });
	await h.assetsFetch(false);
	h.stopAssetsCheck();
	check('关闭面板停止本地轮询', !h.timers.size);
	let release;
	h.reply = () => new Promise(resolve => { release = resolve; });
	const stale = h.assetsFetch(true);
	h.stopAssetsCheck();
	h.reply = () => response(ready);
	await h.assetsFetch(false);
	release(response(null, 502)); await stale;
	check('重开后迟到响应不能覆盖新结果或重新启动轮询', rows().includes('已就绪') && !h.timers.size &&
		h.requests.at(-2)[0] === 'POST');

	const manifest = voiceManifest(index);
	check('发条其三沿用新增编号 76 并排在其二之后', index.lines[76]?.label === '关于桑多涅·发条其三' &&
		index.lines[76].panelOrder === 32.5 && ['zh', 'ja', 'en'].every(lang => index.lines[76].f[lang] === lang + '/33.ogg'));
	const { zh, ja, en } = manifest.expected;
	const host = read('lib/index.js');
	const statusSrc = host.slice(host.indexOf('function officialVoiceStatus()'), host.indexOf('/** 某目录下指定后缀'));
	const getVoiceStatus = new Function('loadVoiceIndex', 'inspectVoicePack', 'VOICE_OFFICIAL_DIR',
		statusSrc + '\nreturn officialVoiceStatus;')(() => ({ manifest }), () => ({
			ready: false, present: { zh, ja: ja - 1, en }, files: manifest.paths.length - 1, bytes: 42, missing: ['ja/33.ogg'],
		}), '/official');
	const data = { voice: getVoiceStatus() };
	check('素材自检保留旧计数字段并标出日语缺件标题', data.voice.ja === ja - 1 &&
		data.voice.expected === zh + ja + en && data.voice.languages.ja.expected === ja &&
		data.voice.languages.ja.present === ja - 1 && data.voice.languages.ja.missing.join() === '关于桑多涅·发条其三');

	const webI18n = client.slice(client.indexOf('const WEB_MENU_I18N ='), client.indexOf('const WEB_VOICE_API ='));
	const webSummary = new Function(webI18n + client.slice(client.indexOf('const webAssetsText ='),
		client.indexOf('/** 网页端音量 / 静音')) + '\nreturn webAssetsText;')();
	const desktopSummary = h.summary;
	const englishTitle = 'About Sandrone: Clockwork Nature III';
	const japaneseTitle = 'サンドローネについて・ゼンマイ その三';
	check('网页和桌面显示各语言数量与本地化缺件标题',
		webSummary(data, 'en').includes('Japanese ' + (ja - 1) + '/' + ja + ' (Missing ' + englishTitle + ')') &&
		desktopSummary(data, 'en').includes((ja - 1) + '/' + ja + ' · Missing ' + englishTitle) &&
		webSummary(data, 'ja').includes(japaneseTitle) && desktopSummary(data, 'ja').includes(japaneseTitle));
	const legacy = { voice: { ready: true, zh: 76, ja: 76, en: 76, files: 228, bytes: 42 } };
	check('旧宿主仍显示原有素材摘要', webSummary(legacy, 'en') === '76 voice lines' &&
		desktopSummary(legacy, 'en').includes('228 clips') && desktopSummary(legacy, 'zh').includes('228 段') &&
		desktopSummary(legacy, 'ja').includes('228 本'));
}

run().catch((err) => {
	check('用例过程没有抛错', false, String((err && err.stack) || err));
}).finally(() => {
	deadline.disarm();
	const bad = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - bad.length, bad.length);
});
