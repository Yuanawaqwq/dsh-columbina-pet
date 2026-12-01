// 播放生命周期专项：桌面播放器「真正开始 / 收尾只结算一次」+ 气泡认号
// 只切 voice.js 里的两个纯函数，用假 Audio 驱动，不启动 Electron。
const fs = require('fs');
const path = require('path');
const VOICE = path.join(__dirname, '..', 'runtime', 'electron-helper', 'voice', 'voice.js');
const src = fs.readFileSync(VOICE, 'utf8');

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

// ---------- 切出 playClip ----------
const pStart = src.indexOf('  function playClip(clip, onStart, onEnd) {');
const pEnd = src.indexOf('  var queue = Promise.resolve();');
check('能切出 playClip', pStart >= 0 && pEnd > pStart);
const playClip = new Function(
	'Audio', 'CLIP_BASE', 'effectiveVolume',
	'var playToken = 0; var current = null; var speaking = false;\n' +
	src.slice(pStart, pEnd) +
	'\nreturn playClip;'
)(AudioCtor, 'clips/', () => 0.8);

// 1. 开口只认 playing：构造/加载阶段不算开始
(async function run() {
	// 兜底：某个 await 一直不结算时（比如收尾被改坏了），事件循环排空会让进程
	// 悄悄以 0 退出，被 run.mjs 误判成通过。用真实定时器把「挂死」变成失败。
	const safety = setTimeout(() => {
		console.log('\nFAIL 用例没能跑完：有 Promise 一直没结算（播放没收尾）');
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

	// ---------- 切出 endOwnBubble ----------
	const eStart = src.indexOf('  function endOwnBubble(take, text) {');
	const eEnd = src.indexOf('  /**\n   * 把当前气泡收起来。');
	check('能切出 endOwnBubble', eStart >= 0 && eEnd > eStart);
	const env = { ownBubbleTake: 7, ownBubbleText: '这一句', retracted: 0 };
	const body = src.slice(eStart, eEnd)
		.replace(/ownBubbleTake/g, 'env.ownBubbleTake')
		.replace(/ownBubbleText/g, 'env.ownBubbleText');
	const endOwnBubble = new Function('env', 'retractBubble',
		body + '\nreturn endOwnBubble;')(env, () => { env.retracted += 1; return true; });

	check('自己的号能收', endOwnBubble(7) === true && env.retracted === 1);
	check('旧号收不动新气泡', endOwnBubble(6) === false && env.retracted === 1);
	check('没号不收', endOwnBubble(0) === false && env.retracted === 1);
	check('文字对不上也不收', endOwnBubble(7, '另一句') === false && env.retracted === 1);
	env.ownBubbleText = '这一句';
	check('号与文字都对才收', endOwnBubble(7, '这一句') === true && env.retracted === 2);

	// ---------- 切出 holdBubbleTail（末段阅读余量） ----------
	const tStart = src.indexOf('  var BUBBLE_TAIL_MS = 900;');
	const tEnd = src.indexOf('  /**\n   * 把当前气泡收起来。');
	check('能切出 holdBubbleTail', tStart >= 0 && tEnd > tStart);
	const tailBody = src.slice(tStart, tEnd).replace(/ownBubbleTake/g, 'env.ownBubbleTake');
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
	const holdBubbleTail = new Function('env', 'endOwnBubble', 'setTimeout',
		tailBody + '\nreturn holdBubbleTail;')(env,
		(take) => { if (env.ownBubbleTake !== take) return false; tailRets.push(take); return true; },
		fakeSetTimeout);

	env.ownBubbleTake = 7;
	check('余量窗口内不收气泡', holdBubbleTail(7, 900) === true && tailRets.length === 0);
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

	// ---------- 结构：调用点接线 ----------
	const playFile = src.slice(src.indexOf('  function playFileLine(line, withBubble) {'), src.indexOf('  function playLine(line, withBubble, shouldSpeak) {'));
	check('原声用 playing 起字幕', /audio\.addEventListener\('playing', startSubs, \{ once: true \}\);/.test(playFile));
	check('原声 ended 后留阅读余量', /holdBubbleTail\(take\);/.test(playFile));
	check('原声的自然结束不立刻收', !/ended', function \(\) \{\n          \/\* 原声一句一个文件：ended 就是这一句念完了，气泡再陪一会儿再收 \*\/\n          endOwnBubble\(take\);/.test(playFile));
	check('原声结算有幂等闸', /if \(settled\) return;/.test(playFile));
	check('原声取消立刻收气泡', /if \(!natural\) endOwnBubble\(take\);/.test(playFile));
	check('原声也能分辨自然结束的 pause', /var natural = audio\.ended === true/.test(playFile));
	const playLineBody = src.slice(src.indexOf('  function playLine(line, withBubble, shouldSpeak) {'), src.indexOf('  // ---------- 借用 dsh-pet 的气泡 ----------'));
	check('切片在首个切片 playing 时才弹', /var onStart = \(i === 0 && withBubble !== false && text\) \? function \(\) \{/.test(playLineBody));
	check('切片末片自然结束留余量、取消立刻收', /segIndex === segCount - 1\)\s*\? function \(why\) \{ if \(why === 'ended'\) holdBubbleTail\(take\); else endOwnBubble\(take\); \}/.test(playLineBody));
	check('整句末片同样区分 ended 与取消', /i === wholeIds\.length - 1\)\s*\? function \(why\) \{ if \(why === 'ended'\) holdBubbleTail\(wholeTake\); else endOwnBubble\(wholeTake\); \}/.test(playLineBody));
	check('余量常量是 900ms', /var BUBBLE_TAIL_MS = 900;/.test(src));
	check('playClip 把结束原因交给收尾', /onEnd\(why \|\| ''\);/.test(src) && /done\(natural \? 'ended' : 'pause'\)/.test(src) && /done\('error'\)/.test(src));
	check('自然结束的 pause 走播完语义', /var natural = audio\.ended === true/.test(src));
	check('进队列时再问一次该不该说', /if \(typeof shouldSpeak === 'function' && !shouldSpeak\(\)\) return null;/.test(playLineBody));

	clearTimeout(safety);
	const failed = results.filter((r) => !r.ok);
	console.log(`\n${results.length - failed.length}/${results.length} passed`);
	if (failed.length) process.exit(1);
})();
