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

try {
	deadline.arm(20000, 'voice-degrade 用例（有 Promise 没结算）');

	// 1. 源码层面：全局一票否决已撤，失败只记当前文件
	check('没有 officialUnavailable 全局开关', voice.indexOf('officialUnavailable') < 0);
	check('error 分支只记当前文件', /failedOfficialFiles\[file\] = true;/.test(voice));
	check('入口按文件判定是否走原声',
		/if \(officialFile && \(manual \|\| !failedOfficialFiles\[officialFile\] \|\| cooled\)\)/.test(voice));
	check('自动路径有 30 秒冷却', /OFFICIAL_RETRY_COOLDOWN_MS = 30000;/.test(voice) && /failedOfficialAt\[officialFile\]/.test(voice));
	check('菜单点播也算手动重试', voice.includes("playLine(lineList[node.__columbinaLine], true, null, 'manual');"));
	check('真正开口后清掉失败记录', /if \(failedOfficialFiles\[file\]\) delete failedOfficialFiles\[file\];/.test(voice));
	check('修复成功后清空失败记录', /if \(data && data\.repaired\) clearFailedOfficialFiles\(\);/.test(voice));
	check('手动点播入口带 manual', voice.includes("playLine(line, true, null, 'manual');"));
	check('自动路径有忙碌闸（不打断当前播放）', /if \(!manual && speaking\) return null;/.test(voice));
	check('忙碌闸排在原声与切片两条路之前',
		voice.indexOf('if (!manual && speaking) return null;') < voice.indexOf('if (officialFile && (manual'));
	check('迟到 playing 不清失败记录（先验 settled/token/shouldSpeak）',
		/if \(settled \|\| token !== playToken\) return;\s*\n\s*if \(typeof shouldSpeak === 'function' && !shouldSpeak\(\)\) return;\s*\n\s*if \(failedOfficialFiles\[file\]\) delete/.test(voice));
	check('清记录排在字幕判断之前',
		voice.indexOf('if (failedOfficialFiles[file]) delete failedOfficialFiles[file];') <
		voice.indexOf("audio.addEventListener('playing', startSubs"));

	// 2. 行为：切出真实 playLine，失败过的文件跳过原声，其它照常
	const start = voice.indexOf('  function playLine(');
	const end = voice.indexOf('  // ---------- 借用 dsh-pet 的气泡 ----------');
	check('能切出 playLine', start >= 0 && end > start, `${start}/${end}`);

	const hits = [];
	const interrupts = [];
	const stops = { n: 0 };
	const mk = new Function(
		'byId', 'playClip', 'lineFileOf', 'lineTextOf', 'lockLine', 'enqueue', 'stopAudio',
		'recent', 'RECENT_MAX', 'showBubble', 'ownBubbleTake', 'holdBubbleTail', 'endOwnBubble', 'hits', 'interrupts', 'stops',
		'var voiceLang = "zh", subLang = "zh", lastText = "", lastAt = 0;\n' +
		'var speaking = false, playToken = 0, current = null;\n' +
		'var failedOfficialFiles = Object.create(null);\n' +
		'var failedOfficialAt = Object.create(null);\n' +
		'var OFFICIAL_RETRY_COOLDOWN_MS = 30000;\n' +
		'function playFileLine(line, withBubble, shouldSpeak, interrupt) { hits.push(line.t.zh); interrupts.push(interrupt); return null; }\n' +
		voice.slice(start, end) +
		'\nreturn { play: playLine, fail: function (f, at) { failedOfficialFiles[f] = true; failedOfficialAt[f] = at || Date.now(); },' +
		' setSpeaking: function (v) { speaking = v; } };'
	)(
		new Map(), () => Promise.resolve(), (line) => (line && line.f && line.f.zh) || '',
		() => '字幕', () => {}, (fn) => { fn(); }, () => { stops.n += 1; }, [], 6, () => true, 1, () => {}, () => {}, hits, interrupts, stops
	);

	mk.fail('zh/01.ogg');
	mk.play({ t: { zh: '一' }, f: { zh: 'zh/01.ogg' } }, true);
	check('失败过的原声文件不再走原声', hits.length === 0, 'hits=' + hits.join(','));

	mk.play({ t: { zh: '二' }, f: { zh: 'zh/02.ogg' } }, true);
	check('没试过的文件照常先走原声', hits.length === 1 && hits[0] === '二', 'hits=' + hits.join(','));

	mk.fail('zh/02.ogg');
	mk.play({ t: { zh: '二' }, f: { zh: 'zh/02.ogg' } }, true);
	check('同一条再点也不会重复尝试', hits.length === 1, 'hits=' + hits.join(','));
	mk.play({ t: { zh: '二' }, f: { zh: 'zh/02.ogg' } }, true, null, 'manual');
	check('手动点播可以重试失败过的文件', hits.length === 2 && hits[1] === '二', 'hits=' + hits.join(','));

	// 2.1 自动路径：冷却未到仍跳过，到期后允许再试（6.2sol 第七批复核第 4 条）
	mk.fail('zh/01.ogg');
	mk.play({ t: { zh: '一' }, f: { zh: 'zh/01.ogg' } }, true);
	check('冷却未到：自动路径仍跳过失败的', hits.length === 2, 'hits=' + hits.join(','));
	mk.fail('zh/01.ogg', Date.now() - 31000);
	mk.play({ t: { zh: '一' }, f: { zh: 'zh/01.ogg' } }, true);
	check('冷却到期：自动路径允许再试', hits.length === 3 && hits[2] === '一', 'hits=' + hits.join(','));

	// 2.2 自动路径不打断正在说的句子（6.2sol 第八批复核第 4 条）
	const beforeBusy = hits.length;
	const stopsBefore = stops.n;
	mk.setSpeaking(true);
	const rAutoBusy = mk.play({ t: { zh: '三' }, f: { zh: 'zh/03.ogg' } }, true);
	check('有人在说话时自动路径直接让路', rAutoBusy === null && hits.length === beforeBusy, 'hits=' + hits.join(','));
	check('让路时没有 stopAudio（不打断当前播放）', stops.n === stopsBefore, 'stops=' + (stops.n - stopsBefore));
	mk.play({ t: { zh: '三' }, f: { zh: 'zh/03.ogg' } }, true, null, 'manual');
	check('手动点播仍然立刻接管', hits.length === beforeBusy + 1 && hits.at(-1) === '三' && interrupts.at(-1) === true, 'hits=' + hits.join(','));
	mk.play({ t: { zh: '天气' }, f: { zh: 'zh/w.ogg' } }, true, null, 'after-current');
	check('手动天气有人在播也入队，不要求抢占', hits.at(-1) === '天气' && interrupts.at(-1) === false && stops.n === stopsBefore);
	mk.setSpeaking(false);
	mk.play({ t: { zh: '四' }, f: { zh: 'zh/04.ogg' } }, true);
	check('没人说话时自动路径照常走原声', hits[hits.length - 1] === '四' && hits.length === beforeBusy + 3, 'hits=' + hits.join(','));

	// 3. 修复成功：清空失败记录（同一会话内恢复）
	const hStart = voice.indexOf('  function clearFailedOfficialFiles() {');
	const hEnd = voice.indexOf('\n  }\n', hStart) + '\n  }'.length;
	check('能切出 clearing 实现', hStart >= 0 && hEnd > hStart, hStart + '/' + hEnd);
	const helperSrc = voice.slice(hStart, hEnd);
	const leftAfter = new Function('var failedOfficialFiles = { "zh/01.ogg": true, "zh/02.ogg": true };\n' +
		'var failedOfficialAt = { "zh/01.ogg": 1, "zh/02.ogg": 2 };\n' +
		helperSrc + '\nclearFailedOfficialFiles(); return { failedOfficialFiles: Object.keys(failedOfficialFiles), failedOfficialAt: Object.keys(failedOfficialAt) };')();
	check('修复后失败记录被清空（含时间戳）',
		leftAfter.failedOfficialFiles.length === 0 && leftAfter.failedOfficialAt.length === 0, JSON.stringify(leftAfter));
} catch (err) {
	check('用例过程没有抛错', false, String((err && err.stack) || err));
}

deadline.disarm();
const bad = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - bad.length, bad.length);
