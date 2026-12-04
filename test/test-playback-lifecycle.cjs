// 播放生命周期专项：桌面播放器「真正开始 / 收尾只结算一次」+ 气泡认号
// 只切 voice.js 里的两个纯函数，用假 Audio 驱动，不启动 Electron。
const fs = require('fs');
const path = require('path');
const VOICE = path.join(__dirname, '..', 'runtime', 'electron-helper', 'voice', 'voice.js');
const src = fs.readFileSync(VOICE, 'utf8').replace(/\r\n/g, '\n');

const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond, extra });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// ---------- 假 Audio ----------
function makeAudio(url) {
	const listeners = new Map();
	const a = {
		url,
		volume: 1,
		paused: true,
		ended: false,
		addEventListener(type, fn, opts) {
			if (!listeners.has(type)) listeners.set(type, []);
			listeners.get(type).push({ fn, once: !!(opts && opts.once) });
		},
		fire(type) {
			const list = listeners.get(type) || [];
			listeners.set(type, list.filter((l) => !l.once));
			for (const l of list) l.fn();
		},
		play() {
			a.paused = false;
			return Promise.resolve();
		},
		pause() {
			a.paused = true;
			a.fire('pause');
		},
		count(type) {
			return (listeners.get(type) || []).length;
		},
	};
	return a;
}
const created = [];
function AudioCtor(url) {
	const a = makeAudio(url);
	created.push(a);
	return a;
}

// ---------- 假时钟（只驱动看门狗） ----------
let wdNow = 1_000_000;
const intervals = new Map();
let intervalSeq = 0;
const FakeDate = { now: () => wdNow };
function fakeSetInterval(fn, ms) {
	const id = ++intervalSeq;
	intervals.set(id, { fn, ms });
	return id;
}
function fakeClearInterval(id) { intervals.delete(id); }
function tickOnce(ms) {
	wdNow += ms;
	for (const it of Array.from(intervals.values())) it.fn();
}

// ---------- 切出播放看门狗 ----------
const wStart = src.indexOf('  /* 播放看门狗：');
const wEnd = src.indexOf('  // ---------- 播放 ----------');
check('能切出播放看门狗', wStart >= 0 && wEnd > wStart);
const watchdogSrc = src.slice(wStart, wEnd);

// ---------- 切出 playClip ----------
const pStart = src.indexOf('  function playClip(clip, onStart, onEnd) {');
const pEnd = src.indexOf('  var queue = Promise.resolve();');
check('能切出 playClip', pStart >= 0 && pEnd > pStart);
const playClip = new Function(
	'Audio', 'CLIP_BASE', 'effectiveVolume', 'setInterval', 'clearInterval', 'Date',
	'var playToken = 0; var current = null; var speaking = false;\n' +
	watchdogSrc + '\n' +
	src.slice(pStart, pEnd) +
	'\nreturn playClip;'
)(AudioCtor, 'clips/', () => 0.8, fakeSetInterval, fakeClearInterval, FakeDate);

// 1. 开口只认 playing：构造/加载阶段不算开始
(async function run() {
	// 兜底：某个 await 一直不结算时（比如看门狗被改坏了），事件循环排空会让进程
	// 悄悄以 0 退出，被 run.mjs 误判成通过。用真实定时器把「挂死」变成失败。
	const safety = setTimeout(() => {
		console.log('\nFAIL 用例没能跑完：有 Promise 一直没结算（看门狗没在结算）');
		process.exit(1);
	}, 20000);
	let started = 0;
	let ended = 0;
	const reasons = [];
	const clip = { id: 'c0001', duration: 1.2 };
	const p = playClip(clip, () => { started += 1; }, (why) => { ended += 1; reasons.push(why); });
	const a = created[created.length - 1];
	check('播放器拿到的地址带目录', a.url === 'clips/c0001.ogg', a.url);
	check('construct 阶段不算开口', started === 0);
	a.fire('loadedmetadata');
	check('loadedmetadata 不算开口', started === 0);
	a.fire('playing');
	check('playing 才算开口', started === 1);
	a.fire('playing');
	check('playing 只算一次', started === 1, `started=${started}`);
	await Promise.resolve();
	check('promise 还没结算', ended === 0);

	a.ended = true;
	a.paused = true;
	a.fire('pause');
	a.fire('ended');
	await p;
	check('pause + ended 只结算一次', ended === 1, `ended=${ended}`);
	check('自然结束的 pause 按播完结算', reasons.length === 1 && reasons[0] === 'ended', JSON.stringify(reasons));

	// 2a. 缓冲期作废：onStart 返回 false，实例停下来并只按 stale 结算一次
	let staleEnded = 0;
	const staleReasons = [];
	const ps = playClip({ id: 'c0010', duration: 3 }, () => false, (why) => { staleEnded += 1; staleReasons.push(why); });
	const as = created[created.length - 1];
	as.fire('playing');
	await ps;
	check('切片开口前作废时实例被暂停', as.paused === true);
	check('切片作废按 stale 结算一次', staleEnded === 1 && staleReasons[0] === 'stale', JSON.stringify(staleReasons));
	await Promise.resolve();
	check('作废后晚到的 pause 不重复结算', staleEnded === 1);

	// 2. 取消：只有 pause（没有 ended）也要结算
	let cancelEnded = 0;
	const cancelReasons = [];
	const p2 = playClip(clip, null, (why) => { cancelEnded += 1; cancelReasons.push(why); });
	const a2 = created[created.length - 1];
	a2.fire('playing');
	a2.pause();
	await p2;
	check('取消（仅 pause）也结算', cancelEnded === 1, `ended=${cancelEnded}`);
	check('真取消按 pause 结算', cancelReasons.length === 1 && cancelReasons[0] === 'pause', JSON.stringify(cancelReasons));

	// 2b. 结束前 50ms 内的手动暂停仍算取消（口径：只有 audio.ended 才是播完）
	let nearEnd = [];
	const p2b = playClip(clip, null, (why) => nearEnd.push(why));
	const a2b = created[created.length - 1];
	a2b.duration = 1;
	a2b.currentTime = 0.95; // 距结束 50ms
	a2b.ended = false;
	a2b.fire('playing');
	a2b.pause();
	await p2b;
	check('结束前 50ms 的手动暂停按取消结算', nearEnd.length === 1 && nearEnd[0] === 'pause', JSON.stringify(nearEnd));

	// 2c. 只剩几毫秒（ended 标志没来得及翻）时仍按播完
	let almostEnd = [];
	const p2c = playClip(clip, null, (why) => almostEnd.push(why));
	const a2c = created[created.length - 1];
	a2c.duration = 1;
	a2c.currentTime = 0.998;
	a2c.ended = false;
	a2c.fire('playing');
	a2c.pause();
	await p2c;
	check('差几毫秒仍按播完结算', almostEnd.length === 1 && almostEnd[0] === 'ended', JSON.stringify(almostEnd));

	// 3. error 也结算一次
	let errEnded = 0;
	const p3 = playClip(clip, null, () => { errEnded += 1; });
	const a3 = created[created.length - 1];
	a3.fire('error');
	await p3;
	check('error 也结算一次', errEnded === 1, `ended=${errEnded}`);

	// 4. 不传回调不炸
	const p4 = playClip({ id: 'c0002', duration: 0.4 });
	const a4 = created[created.length - 1];
	a4.fire('playing');
	a4.ended = true;
	a4.fire('ended');
	await p4;
	check('不传回调也能正常结算', true);

	// 5. 看门狗：按「一段时间内没有播放进展」结算，而不是按总时长
	// 5.0 启动预算只针对「一直没开口」：第 9 秒才 playing，不算起不来
	wdNow = 1_000_000;
	intervals.clear();
	let wdLate = [];
	const p0 = playClip({ id: 'c9000', duration: 5 }, null, (why) => wdLate.push(why));
	const a0 = created[created.length - 1];
	for (let i = 0; i < 9; i++) tickOnce(1000);
	a0.fire('playing');
	a0.currentTime = 1;
	tickOnce(1000);
	tickOnce(1000);
	check('已经开口就不按启动预算判超时', wdLate.length === 0, JSON.stringify(wdLate));
	a0.ended = true;
	a0.paused = true;
	a0.fire('pause');
	a0.fire('ended');
	await p0;

	// 5.1 一直没开口：10 秒到点结算一次并释放 Promise
	wdNow = 1_000_000;
	intervals.clear();
	let wdStart = [];
	const p5 = playClip({ id: 'c9001', duration: 2 }, null, (why) => wdStart.push(why));
	for (let i = 0; i < 9; i++) tickOnce(1000);
	check('启动预算内不判超时', wdStart.length === 0, `events=${wdStart.length}`);
	tickOnce(1000);
	check('10 秒仍没开口才按超时结算', wdStart.length === 1 && wdStart[0] === 'timeout', JSON.stringify(wdStart));
	await p5;
	tickOnce(5000);
	check('启动超时只结算一次', wdStart.length === 1);
	check('启动超时后看门狗已解除', intervals.size === 0, `intervals=${intervals.size}`);

	// 5.2 长音频持续有进展：duration=Infinity 也不误杀
	wdNow = 1_000_000;
	intervals.clear();
	let wdLong = [];
	const p6 = playClip({ id: 'c9002', duration: Infinity }, null, (why) => wdLong.push(why));
	const a6 = created[created.length - 1];
	a6.fire('playing');
	for (let i = 1; i <= 40; i++) {
		a6.currentTime = i * 0.75;
		tickOnce(1000);
	}
	check('duration=Infinity 时持续有进展不判卡死', wdLong.length === 0, JSON.stringify(wdLong));
	a6.ended = true;
	a6.paused = true;
	a6.fire('pause');
	a6.fire('ended');
	await p6;
	check('长音频自然结束仍按 ended 结算', wdLong.length === 1 && wdLong[0] === 'ended', JSON.stringify(wdLong));

	// 5.3 开口后位置不动：满 5 秒按 timeout 结算，并停掉实例
	wdNow = 1_000_000;
	intervals.clear();
	let wdStall = [];
	const p7 = playClip({ id: 'c9003', duration: 9 }, null, (why) => wdStall.push(why));
	const a7 = created[created.length - 1];
	a7.fire('playing');
	a7.currentTime = 0.4;
	tickOnce(1000);
	check('位置有推进时重置停滞计时', wdStall.length === 0);
	for (let i = 0; i < 4; i++) tickOnce(1000);
	check('停滞 4 秒还不判', wdStall.length === 0, JSON.stringify(wdStall));
	tickOnce(1000);
	check('停滞满 5 秒按 timeout 结算', wdStall.length === 1 && wdStall[0] === 'timeout', JSON.stringify(wdStall));
	await p7;
	check('超时顺手停掉这个实例', a7.paused === true);
	a7.pause();
	check('超时后晚到的 pause 被幂等闸挡住', wdStall.length === 1, JSON.stringify(wdStall));

	// 5.4 进程挂起恢复：那段空白不算卡死，先给一整窗再判
	wdNow = 1_000_000;
	intervals.clear();
	let wdResume = [];
	const p8 = playClip({ id: 'c9004', duration: 30 }, null, (why) => wdResume.push(why));
	const a8 = created[created.length - 1];
	a8.fire('playing');
	a8.currentTime = 2;
	tickOnce(1000);
	tickOnce(12000);
	check('挂起恢复后先给观察窗口', wdResume.length === 0, JSON.stringify(wdResume));
	tickOnce(2000);
	tickOnce(2000);
	check('观察窗口内不误杀', wdResume.length === 0, JSON.stringify(wdResume));
	tickOnce(2000);
	check('观察窗口过后仍无进展才结算', wdResume.length === 1 && wdResume[0] === 'timeout', JSON.stringify(wdResume));
	await p8;

	// 5.5 看门狗原语：开口时刻与「结算后立刻解除」由它自己保证，
	// 不能全靠外面的 done 顺手解除——那只是第二道保险。
	const armWatchdog = new Function(
		'setInterval', 'clearInterval', 'Date',
		watchdogSrc + '\nreturn armPlaybackWatchdog;'
	)(fakeSetInterval, fakeClearInterval, FakeDate);
	function wdAudio() {
		const l = {};
		return {
			currentTime: 0,
			addEventListener(t, fn) { l[t] = fn; },
			fire(t) { if (l[t] && l[t]) l[t](); },
		};
	}

	// 开口晚时，停滞计时从开口那一刻算，而不是从 arm 算
	wdNow = 3_000_000;
	intervals.clear();
	let lateReason = [];
	const aLate = wdAudio();
	armWatchdog(aLate, (why) => lateReason.push(why));
	tickOnce(1000);
	tickOnce(1000);
	tickOnce(1000);
	aLate.fire('playing'); // t0 + 3000 才开口
	tickOnce(1000);
	tickOnce(1000);
	tickOnce(1000);
	tickOnce(1000);
	check('停滞从开口那一刻起算', lateReason.length === 0, JSON.stringify(lateReason));
	tickOnce(1000);
	check('开口满 5 秒没有进展才判', lateReason.length === 1 && lateReason[0] === 'stall', JSON.stringify(lateReason));

	// 启动超时：判完立刻解除，不留下定时器
	wdNow = 3_000_000;
	intervals.clear();
	let startReason = [];
	const aStart = wdAudio();
	armWatchdog(aStart, (why) => startReason.push(why));
	for (let i = 0; i < 10; i++) tickOnce(1000);
	check('满 10 秒判 nostart', startReason.length === 1 && startReason[0] === 'nostart', JSON.stringify(startReason));
	check('判完当场解除定时器', intervals.size === 0, `intervals=${intervals.size}`);
	for (let i = 0; i < 5; i++) tickOnce(1000);
	check('解除后不再重复判', startReason.length === 1, JSON.stringify(startReason));

	// 停滞超时：同样当场解除
	wdNow = 3_000_000;
	intervals.clear();
	let stallReason = [];
	const aStall = wdAudio();
	const disarmStall = armWatchdog(aStall, (why) => stallReason.push(why));
	aStall.fire('playing');
	for (let i = 0; i < 5; i++) tickOnce(1000);
	check('开口后满 5 秒判 stall', stallReason.length === 1 && stallReason[0] === 'stall', JSON.stringify(stallReason));
	check('停滞判完当场解除定时器', intervals.size === 0, `intervals=${intervals.size}`);
	disarmStall();
	check('重复解除不抛错也不重复判', stallReason.length === 1, JSON.stringify(stallReason));

	// 5.6 切片入口：超时之后实例自己迟到的 playing，不能再点字幕
	wdNow = 5_000_000;
	intervals.clear();
	let lateStart = 0;
	let lateEnd = [];
	const p9 = playClip({ id: 'c9005', duration: 3 }, () => { lateStart += 1; }, (why) => lateEnd.push(why));
	const a9 = created[created.length - 1];
	for (let i = 0; i < 10; i++) tickOnce(1000);
	check('切片超时按 timeout 结算', lateEnd.length === 1 && lateEnd[0] === 'timeout', JSON.stringify(lateEnd));
	await p9;
	a9.fire('playing');
	check('超时后迟到的 playing 不点字幕', lateStart === 0, `start=${lateStart}`);

	// 5.7 原声入口：整套依赖注入，跑真实 playFileLine
	const fStart = src.indexOf('  function playFileLine(');
	const fEnd = src.indexOf('  function playLine(');
	check('能切出 playFileLine', fStart >= 0 && fEnd > fStart);
	const fileState = { bubbles: 0, tails: 0, closes: 0, last: null, fallbacks: [] };
	const segSpec = [[['a'], 'ab'], [['a'], 'cd']];
	const mkPlayFile = new Function(
		'Audio', 'OFFICIAL_BASE', 'effectiveVolume', 'setTimeout', 'clearTimeout', 'console',
		'lineFileOf', 'lineDurOf', 'subtitleOf', 'lineSegsOf', 'lockLine', 'stopAudio', 'enqueue',
		'showBubble', 'ownBubbleTake', 'holdBubbleTail', 'endOwnBubble', 'normChars',
		'voiceLang', 'subLang', 'setInterval', 'clearInterval', 'Date', 'playLineClips',
		'var speaking = false; var playToken = 0; var current = null;\n' +
		'var officialUnavailable = false; var failedOfficialFiles = Object.create(null); var failedOfficialAt = Object.create(null); var OFFICIAL_RETRY_COOLDOWN_MS = 30000; var lastText = ""; var lastAt = 0;\n' +
		'var fileTimers = [];\n' +
		'function clearFileTimers() { fileTimers.length = 0; }\n' +
		watchdogSrc + '\n' +
		src.slice(fStart, fEnd) +
		'\nreturn { play: playFileLine, failed: function () { return !!failedOfficialFiles["l1.ogg"]; },' +
		' timers: function () { return fileTimers.length; } };'
	)(
		AudioCtor, 'voice/', () => 1, (fn, ms) => ({ fn, ms }), () => {}, { warn() {} },
		() => 'l1.ogg', () => 2, () => '字幕', () => segSpec,
		() => {}, () => {},
		(fn) => { const p = fn(); fileState.last = p; return p; },
		(text, ms, whisper) => { fileState.bubbles += 1; return true; },
		7,
		() => { fileState.tails += 1; },
		() => { fileState.closes += 1; },
		(t) => String(t || '').replace(/\s/g, '').length,
		'zh', 'zh', fakeSetInterval, fakeClearInterval, FakeDate,
		line => { fileState.fallbacks.push(line.id); return Promise.resolve(); }
	);

	// 原声正常路径：开口才排字幕，自然结束留尾巴
	wdNow = 5_100_000;
	intervals.clear();
	fileState.tails = 0; fileState.closes = 0;
	mkPlayFile.play({ id: 'L2' }, true);
	const fb = created[created.length - 1];
	check('原声开口前不排字幕', mkPlayFile.timers() === 0, `timers=${mkPlayFile.timers()}`);
	fb.fire('playing');
	check('原声开口后按切片数排字幕', mkPlayFile.timers() === 2, `timers=${mkPlayFile.timers()}`);
	fb.ended = true;
	fb.fire('ended');
	await fileState.last;
	check('原声自然结束留尾巴', fileState.tails === 1 && fileState.closes === 0,
		`tails=${fileState.tails} closes=${fileState.closes}`);

	// 原声自然结束：pause 先到、ended 后到，也要留同一份余量、只结算一次
	wdNow = 5_150_000;
	intervals.clear();
	fileState.tails = 0; fileState.closes = 0;
	mkPlayFile.play({ id: 'L2b' }, true);
	const fb2 = created[created.length - 1];
	fb2.fire('playing');
	fb2.ended = true;
	fb2.fire('pause');
	fb2.fire('ended');
	await fileState.last;
	check('原声 pause→ended 也留尾巴', fileState.tails === 1 && fileState.closes === 0,
		`tails=${fileState.tails} closes=${fileState.closes}`);

	// 原声超时：晚到的 playing / ended / pause / error 全部不能再有副作用
	wdNow = 5_200_000;
	intervals.clear();
	fileState.tails = 0; fileState.closes = 0; fileState.bubbles = 0;
	mkPlayFile.play({ id: 'L3' }, true);
	const fc = created[created.length - 1];
	for (let i = 0; i < 10; i++) tickOnce(1000);
	check('原声没开口也按启动预算结算', fileState.closes === 1, `closes=${fileState.closes}`);
	await fileState.last;
	fc.fire('playing');
	check('原声超时后迟到的 playing 不排字幕', mkPlayFile.timers() === 0, `timers=${mkPlayFile.timers()}`);
	fc.fire('ended');
	check('原声超时后迟到的 ended 不加尾巴', fileState.tails === 0, `tails=${fileState.tails}`);
	fc.fire('pause');
	check('原声超时后迟到的 pause 不再收气泡', fileState.closes === 1, `closes=${fileState.closes}`);
	fc.fire('error');
	check('原声超时后迟到的 error 不否决官方原声', mkPlayFile.failed() === false);

	// 5.8 原声展示闸：轮到这一句时已经不要了，不开声、不排字幕、放行队列
	wdNow = 5_300_000;
	intervals.clear();
	fileState.tails = 0; fileState.closes = 0;
	const audioBefore = created.length;
	mkPlayFile.play({ id: 'L4' }, true, () => false);
	check('原声失效时进队列就放弃', created.length === audioBefore && mkPlayFile.timers() === 0,
		`audio=${created.length} timers=${mkPlayFile.timers()}`);
	await fileState.last;

	let stillWanted = true;
	mkPlayFile.play({ id: 'L5' }, true, () => stillWanted);
	/* enqueue 异步：等这一句真正建好实例，再去改判并派发事件 */
	await new Promise((r) => setTimeout(r, 0));
	const fd = created[created.length - 1];
	stillWanted = false;
	fd.fire('playing');
	check('原声开口瞬间失效则不排字幕', mkPlayFile.timers() === 0, `timers=${mkPlayFile.timers()}`);
	fd.ended = true;
	fd.fire('ended');
	await fileState.last;
	check('原声开口瞬间失效也放行队列', true);

	mkPlayFile.play({ id: 'fallback-once' }, true);
	const failBeforePlaying = created.at(-1);
	failBeforePlaying.fire('error');
	failBeforePlaying.fire('ended');
	await fileState.last;
	check('原声开口前报错只降级一次，并先结算旧实例',
		fileState.fallbacks.join(',') === 'fallback-once' && intervals.size === 0 && mkPlayFile.failed());
	let currentBeforeError = true;
	mkPlayFile.play({ id: 'stale-no-fallback' }, true, () => currentBeforeError);
	currentBeforeError = false;
	created.at(-1).fire('error');
	await fileState.last;
	check('原声在展示号作废后报错，不再降级播放', fileState.fallbacks.join(',') === 'fallback-once');

	// 5.9 切片同段第二片：段头过后才失效，第二片开口时也要停下
	{
		const got = { clips: [], bubbles: 0, tails: 0, closes: 0, last: null };
		const byId = new Map([['s1', { duration: 1 }], ['s2', { duration: 1 }]]);
		const mkPlayLine = new Function('byId', 'playClip', 'lineFileOf', 'lineTextOf', 'lockLine', 'enqueue', 'stopAudio', 'recent', 'RECENT_MAX', 'showBubble', 'ownBubbleTake', 'holdBubbleTail', 'endOwnBubble', 'src',
			'var voiceLang = "zh", subLang = "zh", lastText = "", lastAt = 0; var speaking = false, playToken = 0, current = null; var officialUnavailable = false; var failedOfficialFiles = Object.create(null); var failedOfficialAt = Object.create(null); var OFFICIAL_RETRY_COOLDOWN_MS = 30000; function playFileLine() { return null; }\n' +
			src.slice(
				src.indexOf('  function playLine('),
				src.indexOf('  // ---------- 借用 dsh-pet 的气泡 ----------')
			) + '\nreturn playLine;'
		)(
			byId,
			(clip, onStart, onEnd) => {
				const inst = {
					clip: clip, onStart: onStart, onEnd: onEnd, paused: false, settled: 0,
					start: function () {
						const r = typeof onStart === 'function' ? onStart() : undefined;
						if (r === false) { this.paused = true; this.settled += 1; }
						return r;
					},
					end: function (why) {
						if (this.settled) return;
						this.settled += 1;
						if (onEnd) onEnd(why);
						if (this._resolve) this._resolve(inst);
					},
				};
				inst._p = new Promise((r) => { inst._resolve = r; });
				got.clips.push(inst);
				return inst._p;
			},
			() => null,
			() => 'ab',
			() => {},
			(fn) => { const p = fn(); got.last = p; return p; },
			() => {},
			[],
			140,
			(text, ms, whisper) => { got.bubbles += 1; return true; },
			7,
			() => { got.tails += 1; },
			() => { got.closes += 1; },
			src
		);
		let wantSeg = true;
		const line = { ids: ['s1', 's2'], s: { zh: [[['s1', 's2'], 'ab']] }, d: { zh: 1 } };
		mkPlayLine(line, true, () => wantSeg);
		await new Promise((r) => setTimeout(r, 0));
		check('5.9 段头照常弹气泡', got.clips.length === 1 && got.clips[0].start() !== false && got.bubbles === 1,
			`clips=${got.clips.length} bubbles=${got.bubbles}`);
		got.clips[0].end('ended');
		await new Promise((r) => setTimeout(r, 0));
		check('5.9 第二片确实起来了', got.clips.length === 2, `clips=${got.clips.length}`);
		wantSeg = false;
		got.clips[1].start();
		check('5.9 第二片开口时失效会停下实例', got.clips[1].paused === true, `paused=${got.clips[1].paused}`);
		await new Promise((r) => setTimeout(r, 0));

		const officialOnly = { index: 0, ids: [], s: { zh: [[[], 'ab']] }, d: { zh: 1 } };
		mkPlayLine(officialOnly, true, () => false);
		check('原声无映射且展示号作废，字幕不出现', got.clips.length === 2 && got.bubbles === 1);
		mkPlayLine(officialOnly, true, () => true);
		await got.last;
		check('原声无映射时退成字幕且不凭空启动音频', got.clips.length === 2 && got.bubbles === 2);
	}

	// ---------- 切出 endOwnBubble ----------
	const eStart = src.indexOf('  function endOwnBubble(take, text) {');
	const eEnd = src.indexOf('  /**\n   * 把当前气泡收起来。');
	check('能切出 endOwnBubble', eStart >= 0 && eEnd > eStart);
	const env = { ownBubbleTake: 7, ownBubbleText: '这一句', ownBubbleView: null, sprite: null, retracted: 0 };
	const body = src.slice(eStart, eEnd)
		.replace(/ownBubbleTake/g, 'env.ownBubbleTake')
		.replace(/ownBubbleText/g, 'env.ownBubbleText')
		.replace(/ownBubbleView/g, 'env.ownBubbleView');
	const endOwnBubble = new Function('env', 'retractBubble', 'getSprite',
		body + '\nreturn endOwnBubble;')(env, () => { env.retracted += 1; return true; }, () => env.sprite);

	check('自己的号能收', endOwnBubble(7) === true && env.retracted === 1);
	check('旧号收不动新气泡', endOwnBubble(6) === false && env.retracted === 1);
	check('没号不收', endOwnBubble(0) === false && env.retracted === 1);
	check('文字对不上也不收', endOwnBubble(7, '另一句') === false && env.retracted === 1);
	env.ownBubbleText = '这一句';
	check('号与文字都对才收', endOwnBubble(7, '这一句') === true && env.retracted === 2);
	env.ownBubbleTake = 7;
	env.ownBubbleView = { v: 1 };
	env.sprite = { whisperView: { v: 2 } };
	check('宿主换了新 view 就不收', endOwnBubble(7) === false && env.retracted === 2);
	env.sprite = { whisperView: env.ownBubbleView };
	check('view 仍是自己的才收', endOwnBubble(7) === true && env.retracted === 3);

	// ---------- 切出 holdBubbleTail（末段阅读余量） ----------
	const tStart = src.indexOf('  var BUBBLE_TAIL_MS = 900;');
	const tEnd = src.indexOf('  /**\n   * 把当前气泡收起来。');
	check('能切出 holdBubbleTail', tStart >= 0 && tEnd > tStart);
	const tailBody = src.slice(tStart, tEnd)
		.replace(/ownBubbleTake/g, 'env.ownBubbleTake')
		.replace(/ownBubbleView/g, 'env.ownBubbleView');
	let fakeNow = 0;
	const timers = [];
	const fakeSetTimeout = (fn, ms) => { timers.push({ at: fakeNow + (ms || 0), fn, done: false }); return timers.length; };
	const advance = (ms) => {
		fakeNow += ms;
		for (;;) {
			let due = null;
			for (const t of timers) if (!t.done && t.at <= fakeNow && (due === null || t.at < due.at)) due = t;
			if (due === null) return;
			due.done = true;
			due.fn();
		}
	};
	const tailRets = [];
	const clearedTimers = [];
	env.sprite = { whisperTimer: null };
	const holdBubbleTail = new Function('env', 'endOwnBubble', 'setTimeout', 'getSprite', 'window',
		tailBody + '\nreturn holdBubbleTail;')(env,
		(take) => { if (env.ownBubbleTake !== take) return false; tailRets.push(take); return true; },
		fakeSetTimeout,
		() => env.sprite,
		{ clearTimeout: (id) => { clearedTimers.push(id); } });

	env.ownBubbleTake = 7;
	env.sprite.whisperTimer = 42;
	check('余量窗口内不收气泡', holdBubbleTail(7, 900) === true && tailRets.length === 0);
	check('留尾先接管自己的隐藏定时器', clearedTimers.indexOf(42) >= 0 && env.sprite.whisperTimer === null);
	advance(899);
	check('差 1ms 还不收', tailRets.length === 0);
	advance(1);
	check('到点收掉自己的气泡', tailRets.length === 1 && tailRets[0] === 7);

	env.ownBubbleTake = 7;
	check('不给毫秒时用默认 900', holdBubbleTail(7) === true);
	advance(899);
	check('默认余量也不提前收', tailRets.length === 1);
	advance(1);
	check('默认余量到点才收', tailRets.length === 2);

	env.ownBubbleTake = 7;
	holdBubbleTail(7, 900);
	env.ownBubbleTake = 8; // 同一句立刻重播，领了新号
	advance(900);
	check('旧尾巴收不到新气泡', tailRets.length === 2 && env.ownBubbleTake === 8);

	env.ownBubbleTake = 7;
	check('取消时余量为 0 立刻收', holdBubbleTail(7, 0) === true && tailRets.length === 3);
	const timersBeforeStale = timers.length;
	check('旧号挂不上尾巴', holdBubbleTail(6, 900) === false);
	check('旧号连定时器都不排', timers.length === timersBeforeStale, `timers=${timers.length} before=${timersBeforeStale}`);

	// 宿主已经弹了自己的新气泡：旧原声的尾巴连它的定时器都不许碰
	env.ownBubbleTake = 7;
	env.ownBubbleView = { v: 1 };
	env.sprite = { whisperView: { v: 2 }, whisperTimer: 99 };
	const clearedBeforeView = clearedTimers.length;
	const timersBeforeView = timers.length;
	check('宿主换了 view 时旧尾巴直接退出', holdBubbleTail(7, 900) === false);
	check('旧尾巴不清宿主气泡的定时器', env.sprite.whisperTimer === 99 && clearedTimers.length === clearedBeforeView);
	check('旧尾巴也不排自己的定时器', timers.length === timersBeforeView);
	env.sprite = { whisperView: env.ownBubbleView, whisperTimer: 7 };
	check('view 仍是自己的才接管定时器', holdBubbleTail(7, 900) === true && env.sprite.whisperTimer === null);

	// 末片摘掉「估算段长 + 800ms」的隐藏定时器，交给真实终态
	const pinStart = src.indexOf('  /* 末段字幕交给真实终态');
	check('能切出 pinBubbleForTail', pinStart >= 0 && pinStart < tEnd);
	const pinBody = src.slice(pinStart, tEnd).replace(/ownBubbleTake/g, 'env.ownBubbleTake');
	const pinBubbleForTail = new Function('env', 'getSprite', 'window',
		pinBody + '\nreturn pinBubbleForTail;')(env, () => env.sprite,
		{ clearTimeout: (id) => { clearedTimers.push(id); } });
	env.ownBubbleTake = 11;
	env.sprite = { whisperTimer: 5 };
	check('末片摘掉隐藏定时器', pinBubbleForTail(11) === true && env.sprite.whisperTimer === null);
	env.sprite = { whisperTimer: 6 };
	check('不是自己的号就不碰定时器', pinBubbleForTail(10) === false && env.sprite.whisperTimer === 6);

	// 5.10 原声末片：字幕由真实终态接管，缓冲把声音拖长也不提前收
	{
		const got = { bubbles: 0, pins: [], tails: 0, closes: 0, last: null };
		const pend = [];
		const segs3 = [[['a'], '一'], [['a'], '二'], [['a'], '三']];
		const mk = new Function(
			'Audio', 'OFFICIAL_BASE', 'effectiveVolume', 'setTimeout', 'clearTimeout', 'console',
			'lineFileOf', 'lineDurOf', 'subtitleOf', 'lineSegsOf', 'lockLine', 'stopAudio', 'enqueue',
			'showBubble', 'ownBubbleTake', 'holdBubbleTail', 'endOwnBubble', 'pinBubbleForTail', 'normChars',
			'voiceLang', 'subLang', 'setInterval', 'clearInterval', 'Date',
			'var speaking = false; var playToken = 0; var current = null;\n' +
			'var officialUnavailable = false; var failedOfficialFiles = Object.create(null); var failedOfficialAt = Object.create(null); var OFFICIAL_RETRY_COOLDOWN_MS = 30000; var lastText = ""; var lastAt = 0;\n' +
			'var fileTimers = [];\n' +
			'function clearFileTimers() { fileTimers.length = 0; }\n' +
			watchdogSrc + '\n' +
			src.slice(fStart, fEnd) + '\nreturn playFileLine;'
		)(
			AudioCtor, 'voice/', () => 1, (fn) => { pend.push(fn); return pend.length; }, () => {},
			{ warn() {} },
			() => 'l9.ogg', () => 3, () => '字幕', () => segs3,
			() => {}, () => {},
			(fn) => { const p = fn(); got.last = p; return p; },
			() => { got.bubbles += 1; return true; },
			21,
			() => { got.tails += 1; },
			() => { got.closes += 1; },
			(t) => { got.pins.push(t); },
			(t) => String(t || '').replace(/\s/g, '').length,
			'zh', 'zh', fakeSetInterval, fakeClearInterval, FakeDate
		);
		wdNow = 6_000_000;
		intervals.clear();
		mk({ id: 'L9' }, true);
		const fe = created[created.length - 1];
		fe.fire('playing');
		check('三片字幕各排一个定时器', pend.length === 3, `pend=${pend.length}`);
		pend[0](); pend[1]();
		check('前两片照常弹自己的字幕', got.bubbles === 2);
		check('前两片不接管末片', got.pins.length === 0, JSON.stringify(got.pins));
		pend[2]();
		check('末片弹完就摘掉估算定时器', got.bubbles === 3 && got.pins.length === 1 && got.pins[0] === 21,
			`bubbles=${got.bubbles} pins=${JSON.stringify(got.pins)}`);
		fe.ended = true;
		fe.fire('ended');
		await got.last;
		check('真实结束才留余量', got.tails === 1 && got.closes === 0, `tails=${got.tails} closes=${got.closes}`);
		const bubblesBefore = got.bubbles;
		pend[2]();
		check('结算之后迟到的字幕不再弹', got.bubbles === bubblesBefore);

		mk({ id: 'L10' }, true);
		const ff = created[created.length - 1];
		ff.fire('playing');
		pend.slice(-3).forEach((fn) => fn());
		ff.fire('error');
		await got.last;
		check('原声报错也收掉接管的字幕', got.closes === 1 && got.tails === 1,
			`closes=${got.closes} tails=${got.tails}`);
	}

	// ---------- 结构：调用点接线 ----------
	const playFile = src.slice(fStart, fEnd);
	check('原声用 playing 起字幕', /audio\.addEventListener\('playing', startSubs, \{ once: true \}\);/.test(playFile));
	check('原声 ended 后留阅读余量', /holdBubbleTail\(take\);/.test(playFile));
	check('原声的自然结束不立刻收', !/ended', function \(\) \{\n          \/\* 原声一句一个文件：ended 就是这一句念完了，气泡再陪一会儿再收 \*\/\n          endOwnBubble\(take\);/.test(playFile));
	check('原声结算有幂等闸', /if \(settled\) return;/.test(playFile));
	check('原声取消立刻收气泡', /if \(!natural\) endOwnBubble\(take\);/.test(playFile));
	check('原声也能分辨自然结束的 pause', /var natural = audio\.ended === true/.test(playFile));
	check('原声末片字幕交给真实终态', /if \(i === segs\.length - 1 && take\) pinBubbleForTail\(take\);/.test(playFile));
	check('原声结算后的迟到字幕不再弹气泡', /if \(settled \|\| token !== playToken\) return;/.test(playFile));
	check('旧尾巴先认 view 再碰定时器', /if \(ownBubbleView && sprite && sprite\.whisperView && sprite\.whisperView !== ownBubbleView\) return false;\n    if \(sprite && sprite\.whisperTimer/.test(src));
	const playLineBody = src.slice(src.indexOf('  function playLine('), src.indexOf('  // ---------- 借用 dsh-pet 的气泡 ----------'));
	check('切片每片起播都在 playing 验展示号', /var head = \(i === 0 && withBubble !== false && text\);/.test(playLineBody) &&
		/var onStart = \(head \|\| typeof shouldSpeak === 'function'\) \? function \(\) \{/.test(playLineBody));
	check('切片段头才弹气泡', /if \(head\) take = showBubble\(text, holdMs, true\)/.test(playLineBody));
	check('整句分支同样每片验号', /var head = \(i === 0 && withBubble !== false && wholeText\);/.test(playLineBody) &&
		/if \(head\) wholeTake = showBubble\(wholeText, wholeMs\)/.test(playLineBody));
	check('切片末片自然结束留余量、取消立刻收', /segIndex === segCount - 1\)\s*\? function \(why\) \{ if \(why === 'ended'\) holdBubbleTail\(take\); else endOwnBubble\(take\); \}/.test(playLineBody));
	check('整句末片同样区分 ended 与取消', /i === wholeIds\.length - 1\)\s*\? function \(why\) \{ if \(why === 'ended'\) holdBubbleTail\(wholeTake\); else endOwnBubble\(wholeTake\); \}/.test(playLineBody));
	check('余量常量是 900ms', /var BUBBLE_TAIL_MS = 900;/.test(src));
	check('playClip 把结束原因交给收尾', /onEnd\(why \|\| ''\);/.test(src) && /done\(natural \? 'ended' : 'pause'\)/.test(src) && /done\('error'\)/.test(src));
	check('自然结束的 pause 走播完语义', /var natural = audio\.ended === true/.test(src));
	check('进队列时再问一次该不该说', /if \(typeof shouldSpeak === 'function' && !shouldSpeak\(\)\) return null;/.test(playLineBody));

	check('playClip 接上看门狗', /watchdog = armPlaybackWatchdog\(audio, function \(\) \{\n        done\('timeout'\)/.test(src));
	check('原声接上看门狗', /watchdog = armPlaybackWatchdog\(audio, function \(\) \{\n          if \(settled\) return;\n          endOwnBubble\(take\);/.test(src));
	check('看门狗判据是「没有进展」而不是总时长', /if \(now - lastProgressAt >= WATCHDOG_STALL_MS\)/.test(src) && /if \(pos > lastPos \+ 0\.05\)/.test(src));
	check('启动预算 10 秒、停滞阈值 5 秒', /var WATCHDOG_START_MS = 10000;/.test(src) && /var WATCHDOG_STALL_MS = 5000;/.test(src));
	check('挂起恢复有观察窗口', /if \(gap > WATCHDOG_RESUME_MS\)/.test(src));
	check('切片入口先过 settled 闸', /if \(settled\) return;\n          if \(token !== playToken\) return;/.test(src));
	check('原声入口先过 settled 闸', /if \(subsStarted \|\| settled\) return;/.test(src));
	check('原声终态先过 settled 再留尾巴', /if \(settled\) return;\n          holdBubbleTail\(take\);/.test(src));
	check('原声入口也带展示闸', /if \(typeof shouldSpeak === 'function' && !shouldSpeak\(\)\) return null;\n      stopAudio\(\);/.test(playFile));
	check('原声首片开口前验展示号', /if \(typeof shouldSpeak === 'function' && !shouldSpeak\(\)\) \{\n            finish\(\);/.test(playFile));
	check('切片字幕回调也验展示号', (playLineBody.match(/if \(typeof shouldSpeak === 'function' && !shouldSpeak\(\)\) return false;/g) || []).length === 2);
	check('字幕回调作废时让 playClip 停掉实例', /var proceed = true;\n          try \{ proceed = onStart\(\); \}/.test(src) && /if \(proceed === false\) \{\n            done\('stale'\);/.test(src));

	clearTimeout(safety);
	const failed = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - failed.length, failed.length);

	console.log(`\n${results.length - failed.length}/${results.length} passed`);
	if (failed.length) process.exit(1);
})();
