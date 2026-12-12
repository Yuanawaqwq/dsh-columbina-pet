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

async function run() {
	deadline.arm(20000, 'voice-degrade 用例（有 Promise 没结算）');

	// 1. 源码层面：全局一票否决已撤，失败只记当前文件
	check('没有 officialUnavailable 全局开关', voice.indexOf('officialUnavailable') < 0);
	check('error 分支只记当前文件', /failedOfficialFiles\[file\] = true;/.test(voice));
	check('入口按文件判定是否走原声',
		/if \(officialFile && \(manual \|\| !failedOfficialFiles\[officialFile\] \|\| cooled\)\)/.test(voice));
	check('自动路径有 30 秒冷却', /OFFICIAL_RETRY_COOLDOWN_MS = 30000;/.test(voice) && /failedOfficialAt\[officialFile\]/.test(voice));
	check('菜单点播仍走共同的手动入口', voice.includes('playManualLine(node.__columbinaLine);'));
	check('真正开口后清掉失败记录', /if \(failedOfficialFiles\[file\]\) delete failedOfficialFiles\[file\];/.test(voice));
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

	// 3. 两端消费同一份修复结果，桌面只在确认齐全后恢复已降级的原声。
	const hStart = voice.indexOf('  function clearFailedOfficialFiles() {');
	const hEnd = voice.indexOf('\n  }\n', hStart) + '\n  }'.length;
	check('能切出 clearing 实现', hStart >= 0 && hEnd > hStart, hStart + '/' + hEnd);
	const helperSrc = voice.slice(hStart, hEnd);
	const fetchStart = voice.indexOf('  function assetsFetch(');
	const fetchEnd = voice.indexOf('\n  }\n', fetchStart) + '\n  }'.length;
	const desktopRepair = new Function('fetch', 'sayQuiet', `
		var failedOfficialFiles = { "zh/01.ogg": true };
		var failedOfficialAt = { "zh/01.ogg": 1 };
		var assetsBusy = "", assetsNote = "", assetsInfo = null, API_BASE = "/";
		var panelTr = text => text, refreshAssets = () => {};
		${helperSrc}
		${voice.slice(fetchStart, fetchEnd)}
		return async () => {
			await assetsFetch(true);
			return { assetsNote, failures: Object.keys(failedOfficialFiles).length + Object.keys(failedOfficialAt).length };
		};
	`);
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
		const bubbles = [];
		const { assetsNote, failures } = await desktopRepair(
			async () => ({ ok, status: ok ? 200 : 503, json: async () => data }),
			(message) => bubbles.push(message)
		)();
		check(title + '的两端提示和桌面失败记录', webLabel(ok ? data : null) === text &&
			(ok ? assetsNote.startsWith(text) : assetsNote.includes('HTTP 503')) &&
			bubbles[0] === text && failures === expectedFailures);
	}

	// 4. 新旧宿主响应都能展示，缺件标题使用与搜索面板相同的翻译。
	const { readVoiceIndex, voiceManifest } = await import('../lib/voice-pack.js');
	const index = readVoiceIndex(path.join(root, 'runtime/electron-helper/voice/voice-index.js'));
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
	const desktopI18n = voice.slice(voice.indexOf('  var MENU_I18N ='), voice.indexOf('  function intervalText('));
	const escapeSrc = voice.slice(voice.indexOf('  function cvEscape('), voice.indexOf('  function idleModeRow('));
	const desktopSummary = new Function('assetsInfo', 'lang', desktopI18n + escapeSrc +
		voice.slice(voice.indexOf('  function assetsMb('), voice.indexOf('  function refreshAssets(')) +
		'\nconst panelTr = text => trText(text, lang); return assetsRows();');
	const englishTitle = 'About Sandrone: Clockwork Nature III';
	const japaneseTitle = 'サンドローネについて・ゼンマイ その三';
	check('网页和桌面显示各语言数量与本地化缺件标题',
		webSummary(data, 'en').includes('Japanese ' + (ja - 1) + '/' + ja + ' (Missing ' + englishTitle + ')') &&
		desktopSummary(data, 'en').includes((ja - 1) + '/' + ja + ' · Missing ' + englishTitle) &&
		webSummary(data, 'ja').includes(japaneseTitle) && desktopSummary(data, 'ja').includes(japaneseTitle));
	const legacy = { voice: { ready: true, zh: 76, ja: 76, en: 76, files: 228, bytes: 42 } };
	check('旧宿主仍显示原有素材摘要', webSummary(legacy, 'en') === '76 voice lines' &&
		desktopSummary(legacy, 'en').includes('228 段'));
}

run().catch((err) => {
	check('用例过程没有抛错', false, String((err && err.stack) || err));
}).finally(() => {
	deadline.disarm();
	const bad = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - bad.length, bad.length);
});
