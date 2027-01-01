// 检查：网页端（lib/client.js）的语音菜单 / 设置面板要和桌面端（runtime/electron-helper/voice/voice.js）对齐。
// 在 Node 中执行菜单构建与点击逻辑，不启动 React 或浏览器。
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const client = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8').replace(/\r\n/g, '\n');
const voice = fs.readFileSync(path.join(root, 'runtime', 'electron-helper', 'voice', 'voice.js'), 'utf8').replace(/\r\n/g, '\n');

const results = [];
function check(name, ok) {
	results.push({ name, ok: !!ok });
	if (!ok) console.log('  FAIL ' + name);
}

// ---- 1. 执行网页菜单跳转，核对桌面自定义入口----
{
	const menuStart = client.indexOf('const webPatchPrefs =');
	const web = new Function('setPanelSection', 'setPanelOpen', `
		const usageCloseRef = {}, WEB_VOICE_API = '/test', writes = [];
		let allowed = true, restored = 0;
		const wvLoadEpochRef = { current: 1 }, wvMountedRef = { current: true };
		const webPrefsShared = { writeSeq: {}, pendingArchived: { s: {} }, pendingStore: {}, pendingValues: {}, hostGen: 1, storeEpoch: 's', rev: 1, lastSavedRev: 1, seq: 1 };
		const webRestoreArchivedDrafts = store => store === 's' && ++restored;
		const toggleWebVoice = () => writes.push({ enabled: true });
		const applyWebSkin = () => writes.push('skin');
		const triggerWhisper = () => writes.push('whisper'), webTr = String;
		const webWritePrefs = p => writes.push(p), setWvReady = () => {}, webVoiceToggleValue = () => allowed ? false : null;
		let usage = null;
		const openColumbinaUsage = opts => {
			usage = opts;
			return () => { usage = null; opts.onOpen(false); };
		};
		const wvPrefsRef = { current: { menuLang: 'ja', panelLang: 'en' } }, wvIndexRef = {}, webCityRef = {}, animDwellRef = {};
		const webHm = String, webAnimDwellLabel = String, WEB_ANIM_DWELL_CHOICES = [];
		const readWebQuiet = () => ({}), readWebVolume = () => ({}), readWebIdle = () => ({});
		const readWebPower = () => false, webArchivedDraftCount = () => 1;
		${client.slice(menuStart, client.indexOf('useEffect(', menuStart))}
		${client.slice(client.indexOf('const handleMenuAction ='), client.indexOf('const handleContextMenu ='))}
		return {
			menu: webVoiceBranches(true), click: bindWebMenuAction(), reopen: bindWebMenuAction, shared: webPrefsShared, restored: () => restored,
			epoch: wvLoadEpochRef, mounted: wvMountedRef, usage: () => usage, writes,
			lock: () => { allowed = false; return webVoiceBranches(false); }
		};
	`);
	const desktop = new Function('trText', 'hhmmText', 'quietPref', 'mutedPref', 'volumePref',
		voice.slice(voice.indexOf('function buildQuietBranch('), voice.indexOf('function buildWhisperBranch(')) +
		'\nreturn [buildVolumeBranch(), buildQuietBranch()];')(String, String, {}, false, 0.5);
	let section, open;
	const { menu, click, usage, writes, lock } = web(value => { section = value; }, value => { open = value; });
	click({ action: 'usage' });
	check('用量中心跟随面板语言并关闭设置面板', !open && usage()?.language === 'en' && usage().base === '/test');
	click({ action: 'web-panel', value: 'volume' });
	check('重新打开设置时收起账本', open && !usage());
	const find = (items, parent, label) => items.find(item => item.label === parent)?.children?.find(item => item.label === label);
	for (const [parent, label, target] of [
		['音量', '自定义音量…', 'volume'], ['夜间勿扰', '自定义时段…', 'quiet'],
		['语言', '打开设置', 'lang'], ['模型大小', '打开设置', 'scale'],
		['待机动作', '选择动作…', 'idle'], ['语音包与素材', '打开面板', 'assets'],
		['设置面板', null, 'voice'],
	]) {
		const item = label ? find(menu, parent, label) : menu.find(item => item.label === parent);
		section = open = undefined;
		if (item?.action === 'web-panel') click(item);
		check(`网页 ${parent} → ${target}，实际 ${section}，打开 ${open}`, section === target && open === true);
		if (target === 'volume' || target === 'quiet') {
			check(`桌面 ${label} → ${target}`, find(desktop, parent, label)?.__columbinaOpenSettings === target);
		}
	}
	const scale = find(menu, '模型大小', 'x1.25');
	click(scale);
	click(find(menu, '语言', '配音').children.find(item => item.label === '日本語'));
	check('菜单语言与大小各通过统一保存入口写一次', JSON.stringify(writes) === JSON.stringify([{ scale: 1.25 }, { voiceLang: 'ja' }]));
	const locked = lock(); click(scale);
	check('无偏好时保留独立音量，旧大小菜单也不能写', writes.length === 2 && locked.some(item => item.label === '音量') && !locked.some(item => item.label === '模型大小'));
	const other = web(() => {}, () => {});
	const restore = other.menu.find(item => item.action === 'web-restore-drafts');
	const controls = [scale, ...find(menu, '语言', '配音').children, find(menu, '语言', '菜单').children[0],
		find(menu, '语言', '字幕').children[0], { action: 'web-skin', value: 'official' }, { action: 'web-voice-toggle' },
		{ action: 'web-voice-interval', value: 75 }, restore];
	other.shared.hostGen++;
	for (const leaf of controls) other.click(leaf);
	check('即便同库同值，旧宿主的菜单也不能改偏好、切形象或恢复草稿', !other.writes.length && !other.restored());
	const beforeEdit = other.reopen();
	other.shared.seq++;
	beforeEdit(restore);
	check('新编辑之后旧菜单不能移入归档草稿', !other.restored());
	other.reopen()(restore);
	check('新菜单能恢复当前库的草稿', other.restored() === 1);
	const beforeReload = other.reopen();
	other.epoch.current++;
	beforeReload(scale);
	const beforeMove = other.reopen();
	other.shared.storeEpoch = 't';
	beforeMove(scale);
	const beforeConflict = other.reopen();
	other.shared.rev++;
	beforeConflict(scale);
	const afterUnmount = other.reopen();
	other.mounted.current = false;
	afterUnmount(scale);
	check('重读、切库、版本先行和卸载都使旧菜单失效', !other.writes.length);
	// 台词全选与全不选只在设置面板里提供，旧动作不应再有保存或气泡副作用。
	const fresh = web(() => {}, () => {});
	fresh.click({ action: 'web-lines-all' });
	fresh.click({ action: 'web-lines-none' });
	check('旧的批量台词动作已失效，不写入也不冒气泡', !fresh.writes.length);
}

// ---- 偏好写入与播放生命周期 ----
// 完整面板、开关与宿主 POST 由 test-web-voice-index.cjs 验证。
// 装载前和装载中的编辑合并由 test-warmup-city.cjs 的真实装载流程验证。
check('装载只应用合并后的形象，不写回宿主',
  /applyWebSkin\(merged\.skin \|\| "official", \{ persist: false \}\);/.test(client) &&
  /if \(!opts \|\| opts\.persist !== false\)/.test(client));
check('迟到失败先核本次播放的 seq',
  (client.match(/if \(seq !== wvSeqRef\.current\) return;/g) || []).length === 2,
  'seq 守卫 ' + (client.match(/if \(seq !== wvSeqRef\.current\) return;/g) || []).length);
check('停止时把在途音频标成已取消',
  /wvSeqRef\.current \+= 1;\n\t\t\tif \(wvAudioRef\.current\) \{\n\t\t\t\twvAudioRef\.current\.__webGuardCancelled = true;/.test(client));
// ---- 2. 面板里有音量 / 夜间勿扰两段，且带 data-wsec 供跳段用 ----
check('面板有 volume 段', client.includes('"data-wsec": "volume"'));
check('面板有 quiet 段', client.includes('"data-wsec": "quiet"'));
check('音量滑杆是 0~100（步进 5）', /min: "0",\s*\n\s*max: "100",\s*\n\s*step: "5"/.test(client));
check('夜间勿扰有两个 time 输入', (client.match(/type: "time"/g) || []).length >= 2);
check('时间输入走 webParseHm 校验', client.includes('const mins = webParseHm(e.target.value);'));
check('非法时间直接忽略（不写坏值）', /if \(mins === null\) return;/.test(client));

// ---- 3. 跳段链路：web-panel 读 value → state → 面板滚动 ----
check('panelSection state 存在', client.includes('const [panelSection, setPanelSection] = useState("voice");'));
check('面板收到 section', client.includes('section: panelSection,'));
// test-panel-i18n 通过面板按钮实测跳段。
// ---- 4. 音量 / 勿扰真的落到播放与开口判断上 ----
check('播放时应用网页音量', client.includes('audio.volume = webEffectiveVolume();'));
check('勿扰时不自发开口', (client.match(/if \(webInQuiet\(\)\) return;/g) || []).length >= 2);
check('音量与勿扰各自一份 localStorage（不抢宿主设置）',
	client.includes('const WEB_QUIET_KEY = "columbina-voice-quiet-v1";') && client.includes('WEB_VOLUME_KEY'));

// ---- 5. 显示位置=两者时，网页端菜单不能退回最初始那套精简版 ----
check('网页菜单按 isWebVisible 判定而不是只认 web', client.includes('const isWeb = isWebVisible(cfg.display);'));

// ---- 6. 面板语言：独立于菜单，可跟随 ----
check('网页偏好默认 panelLang 空串（跟随菜单）', client.includes('panelLang: "",'));
check('面板按 plang 翻译', client.includes('const plang = prefs.panelLang || prefs.menuLang;') && client.includes('webTr(label, plang)'));
check('面板有「面板」语言行', client.includes('children: webTr("面板", plang)'));
check('面板语言有「跟随菜单」选项', client.includes('onClick: () => apply({ panelLang: "" })'));
check('面板语言四个 chip 都写同一字段', (client.match(/langChip\("panelLang", "/g) || []).length === 3);
check('helper 也接受空串面板语言', voice.includes('function normPanelLang(v, fallback)') && voice.includes("if (v === '') return '';"));
check('helper 面板文案过 panelTr', voice.includes('function panelTr(text) { return trText(text, panelLangNow()); }') && voice.includes("'<div class=\"cv-sec\" data-sec=\"lang\">' + panelTr('语言') + '</div>'"));

// ---- 7. 两端共享通用翻译，允许平台简写 ----
{
	const { desktopLabels, webLabels } = require('./_labels.cjs');
	const desktop = desktopLabels(voice);
	const web = webLabels(client);
	for (const lang of ['ja', 'en']) {
		const missing = Object.keys(desktop[lang]).filter(key => !web[lang][key]);
		check('网页覆盖桌面 ' + lang + ' 的全部键', !missing.length, missing.join(', '));
	}
	check('两端保留各自的余额标签', desktop.en['查看余额'] === 'Check balance' && web.translate('查看余额', 'en') === 'Balance');
	check('网页可翻译复合标签，未知文字保留', web.translate('中文 / 日本語', 'en') === 'Chinese / Japanese' &&
		web.translate('行星环', 'ja') === '行星环');
}

// ---- 8. 桌面端这一轮修的两处，别回退 ----
// test-voice-panel 已验证滑杆调整和重绘后的滚动位置。
check('桌面拖间隔不重建面板', /act === 'interval'/.test(voice) && voice.includes("document.getElementById('cv-int-val')"));


// ---- 9. 输入法上屏时按回车是「确认候选词」，不是发送（对应上游 #248 / #272）----
const shared = fs.readFileSync(path.join(root, 'runtime', 'electron-helper', 'shared-core.js'), 'utf8').replace(/\r\n/g, '\n');
const IME_HELPER = /function isImeComposing\(e\) \{\s*\n\s*const ev = e && e\.nativeEvent \? e\.nativeEvent : e;\s*\n\s*return !!ev && \(ev\.isComposing === true \|\| ev\.keyCode === 229\);\s*\n\}/;
check('网页端有输入法上屏判定（读 nativeEvent）', IME_HELPER.test(client));
check('桌面端有同一份输入法上屏判定', IME_HELPER.test(shared));
const CHAT_IME = new RegExp('input\\.addEventListener\\("keydown", \\(e\\) => \\{\\s*\\n\\t\\tif \\(isImeComposing\\(e\\)\\) \\{\\s*\\n\\t\\t\\tnoteImeEnter\\(e\\);');
check('网页聊天回车先问输入法', CHAT_IME.test(client));
check('桌面聊天回车先问输入法', CHAT_IME.test(shared));
const RESEND = new RegExp('if \\(consumeImeEnterResend\\(e\\)\\) \\{\\s*\\n\\t\\t\\te\\.preventDefault\\(\\);\\s*\\n\\t\\t\\treturn;');
check('两端都吞掉韩语 IME 的补发回车', RESEND.test(client) && RESEND.test(shared) &&
	(client.match(/consumeImeEnterResend\(e\)/g) || []).length === 3 &&
	(shared.match(/consumeImeEnterResend\(e\)/g) || []).length === 2);
const CLEAR = new RegExp('input\\.addEventListener\\("keyup", clearImeEnter\\);\\s*\\n\\tinput\\.addEventListener\\("blur", clearImeEnter\\);');
check('两端抬键 / 失焦都清掉补发标记', CLEAR.test(client) && CLEAR.test(shared));
check('模型搜索框先问输入法再选模型',
	/onKeyDown: \(e\) => \{\s*\n\t\t\t\tif \(isImeComposing\(e\)\) \{\s*\n\t\t\t\t\tnoteImeEnter\(e\);/.test(client) &&
	/if \(consumeImeEnterResend\(e\)\) return;/.test(client));
check('模型搜索框也挂抬键 / 失焦清理', /onKeyUp: clearImeEnter,\s*\n\t\t\tonBlur: clearImeEnter/.test(client));

check('模型下拉挂到 body 上（不受设置面板定位/裁剪影响）',
	/const portal = typeof rt\.createPortal === "function" \? rt\.createPortal : null;/.test(client) &&
	/portal\(panelNode, document\.body\)/.test(client) &&
	/const panelNode = open && pos \? h\("div", \{/.test(client));
check('下拉 effect 在没有 DOM 时直接返回',
	/if \(!open\) return;\s*\n\t\t\t\/\*[^\n]*\*\/\n\t\t\tif \(typeof document === "undefined" \|\| typeof window === "undefined"\) return;/.test(client));
check('下拉重新打开前会重置聚焦标记',
	/if \(!open\) \{\s*\n\t\t\t\tfocusOnceRef\.current = false;\s*\n\t\t\t\tsetQuery\(\"\"\);/.test(client));
check('body 不存在时不交给 createPortal',
	/&& typeof document !== "undefined" && document\.body \? portal\(panelNode, document\.body\) : panelNode/.test(client));
check('首次打开等挂载后再聚焦搜索框',
	/ref: \(el\) => \{\s*\n\t\t\t\tif \(el && open && !focusOnceRef\.current\)/.test(client));
check('下拉位置/宽度夹在视口内', /Math\.min\(Math\.max\(r\.width, 240\)/.test(client) &&
	/Math\.min\(r\.left, window\.innerWidth - width - 8\)/.test(client));
check('设置面板工厂拿到 createPortal（否则会静默退回内联渲染）',
	/makePetConfigSection\(\{\s*\n\t\t\t\th,\s*\n\t\t\t\tuseState,\s*\n\t\t\t\tuseEffect,\s*\n\t\t\t\tuseRef,\s*\n\t\t\t\tuseCallback,\s*\n\t\t\t\tt,\s*\n\t\t\t\tcreatePortal: portalFn/.test(client));

// 「重新定位」不吃六小时缓存；选句避重改存稳定键，索引重载后也不会失效
check('网页强制定位会跳过缓存直接问 IP',
	/const webFetchWeather = async \(subLang = "zh", force = false, gen, opts\)/.test(client) &&
	/\(force \? null : \(webGeoSession && webGeoFresh\(\{ at: webGeoSession\.at \}\) \? webGeoSession\.geo : null\) \|\| readWebGeo\(\)\)/.test(client));
check('新定位只翻代次，不动上一次成功的会话坐标',
	/const bumpWebGeoGen = \(\) => \{/.test(client) &&
	!/bumpWebGeoGen = \(\) => \{\n\twebGeoSession = null;/.test(client) &&
	/webGeoSession = \{ at: \(geo && Number\(geo\.at\)\) \|\| Date\.now\(\), geo \};/.test(client) &&
	/if \(handedGeo && !webGeoFresh\(handedGeo\)\) handedGeo = null;/.test(client));
check('重新定位先领定位代次与展示代次',
	/const geoGen = bumpWebGeoGen\(\);/.test(client) &&
	/const showGen = bumpWebWeatherShow\(\);/.test(client));
check('重新定位只到坐标与城市名，预报交给天气入口',
	/webFetchWeather\(\(wvPrefsRef\.current && wvPrefsRef\.current\.subLang\) \|\| "zh", true, geoGen, \{ locateOnly: true \}\)/.test(client) &&
	/if \(opts && opts\.locateOnly\) return \{ kind: "located", city: geo\.cityZh \|\| geo\.city \|\| "", geo \};/.test(client) &&
	/triggerWhisper\(webLocatedText\(city\), void 0, void 0, 4200, false\);/.test(client));
check('定位成功但预报失败时带出城市',
	(client.match(/err\.locatedCity = geo\.cityZh \|\| geo\.city \|\| "";/g) || []).length === 2 &&
	/webLocatedNoForecastText/.test(client));
check('定位代次过期就不写缓存、不说出口',
	/* 三处：IP 回包、天气回包、等定位醒来先验号（Astra 第五批复核第 1 条） */
	(client.match(/if \(!ownsWebGeo\(myGen\)\) return null;/g) || []).length === 3 &&
	/const ownsWebGeo = \(gen\) => gen != null && gen === webGeoGen;/.test(client) &&
	(client.match(/if \(!w \|\| !ownsWebWeatherShow\(showGen\)\) return;/g) || []).length === 2);
check('避重改存稳定键（三语共用 basename）',
	/const webLineKey = \(line\) => \{/.test(client) &&
	/String\(file\)\.split\("\/"\)\.pop\(\)/.test(client) &&
	/exclude\.indexOf\(webLineKey\(ln\)\) < 0 && exclude\.indexOf\(ln\) < 0/.test(client) &&
	/recent\.push\(key\);/.test(client));
check('天气播报的开口权一路传到失败气泡、900ms 与台词守卫',
	/if \(!ownsWebWeatherShow\(showGen\)\) return;\n\t\t\t\ttriggerWhisper\(webFailText\(\)/.test(client) &&
	/webAutoVoice\("weather", "musing", label, \(\) => ownsWebWeatherShow\(showGen\), "manual"\)/.test(client) &&
	/const playWebLine = \(line, guard, via\) => \{/.test(client) &&
	/playWebVoice\(scene, label, guard, via\)/.test(client) &&
	/if \(guard && !guard\(\)\) return;/.test(client));
check('说话来源一路透传到 playWebLine（手动点播不被当成自动播报）',
	/const webAutoVoice = \(source, scene, label, guard, via\) => \{/.test(client) &&
	/playWebVoice\(scene, label, guard, via\);/.test(client) &&
	/const playWebVoice = \(scene, label, guard, via\) => \{/.test(client) &&
	/playWebLine\(line, guard, via\);/.test(client));
check('读侧四态（含旧宿主空对象）与保存状态提示',
	/return \{ status: result\.status, prefs: null, rev: 0, contract: false, versioned: false \};/.test(client) &&
	/if \(!Object\.keys\(d\)\.length\) return \{ status: "unknown", prefs: null, rev: 0, contract: false, versioned: false \};/.test(client) &&
	/contract: true, versioned: hasRev \};/.test(client) && /contract: false, versioned: false \};/.test(client) &&
	/if \(!webAutoVoiceAllowed\(\)\) return;/.test(client) &&
	/webPrefsStatusText\(plang\)/.test(client) &&
	/if \(s\.saving > 0\)/.test(client));
check('取消标记前先核展示号',
	/* 第六批复核第 2 条：error 与 play().catch() 各一处，连 playing 内共 5 处守卫 */
	(client.match(/if \(guard && !guard\(\)\) return;/g) || []).length === 5);

// 判定本身：切出来当场跑，不只是看源码长相
const IME_START = client.indexOf('function isImeComposing(e) {');
const CLEAR_FN = client.indexOf('function clearImeEnter() {', IME_START);
const IME_END = client.indexOf('\n}', CLEAR_FN) + 2;
check('能切出输入法判定与补发逻辑', IME_START >= 0 && CLEAR_FN > IME_START && IME_END > CLEAR_FN);
const IME = new Function(client.slice(IME_START, IME_END) +
	'\nreturn { isImeComposing, noteImeEnter, consumeImeEnterResend, clearImeEnter };')();
check('合成事件读 nativeEvent.isComposing', IME.isImeComposing({ nativeEvent: { key: 'Enter', isComposing: true } }) === true);
check('合成事件读 nativeEvent.keyCode 229', IME.isImeComposing({ nativeEvent: { key: 'Enter', keyCode: 229 } }) === true);
check('合成事件里普通回车放行', IME.isImeComposing({ nativeEvent: { key: 'Enter', keyCode: 13 } }) === false);
check('普通事件仍然兼容', IME.isImeComposing({ key: 'Enter', keyCode: 229 }) === true);
check('空事件不炸', IME.isImeComposing(null) === false);
IME.noteImeEnter({ nativeEvent: { key: 'Process', keyCode: 229, code: 'Enter' } });
check('同一次物理回车的补发被认出来',
	IME.consumeImeEnterResend({ nativeEvent: { key: 'Enter', keyCode: 13, code: 'Enter' } }) === true);
check('按住不放时 repeat 的补发仍被吞', IME.consumeImeEnterResend({ nativeEvent: { key: 'Enter', keyCode: 13, code: 'Enter', repeat: true } }) === true);
check('补发闸没有提前清标记', IME.consumeImeEnterResend({ nativeEvent: { key: 'Enter', keyCode: 13, code: 'Enter' } }) === true);
check('按住回车不连发（两端显式忽略 repeat）', (client.match(/if \(e\.repeat === true\) return;/g) || []).length === 2 && (shared.match(/if \(e\.repeat === true\) return;/g) || []).length === 1);
IME.noteImeEnter({ nativeEvent: { key: 'Process', keyCode: 229, code: 'Enter' } });
IME.clearImeEnter();
check('抬键 / 失焦后不再吞', IME.consumeImeEnterResend({ nativeEvent: { key: 'Enter', keyCode: 13, code: 'Enter' } }) === false);
IME.noteImeEnter({ nativeEvent: { key: 'Process', keyCode: 229, code: 'Enter' } });
check('别的物理键不误吞', IME.consumeImeEnterResend({ nativeEvent: { key: 'Enter', keyCode: 13, code: 'NumpadEnter' } }) === false);

check('装载只快照、不清脏表（未确认的编辑能跨装载）',
  /const dirtyNow = wvPrefsDirtyRef\.current;/.test(client) &&
  /wvPrefsDirtyAtLoadRef\.current = atLoadSnap;/.test(client) &&
  /wvPrefsEditsInLoadRef\.current = null;/.test(client) &&
  /wvLoadOpenRef\.current = true;/.test(client));
check('交还网页语音时换代，只停自动来源的音频',
  /wvAutoVoiceEpochRef\.current \+= 1;/.test(client) &&
  /if \(wvAudioSourceRef\.current === "auto"\) stopWebVoice\(\);/.test(client) &&
  (client.match(/autoEpoch !== wvAutoVoiceEpochRef\.current/g) || []).length === 2,
  String((client.match(/autoEpoch !== wvAutoVoiceEpochRef\.current/g) || []).length));
check('排程只认本轮登记的资格（三处回调都要验）',
  (client.match(/wvLoadedEpochRef\.current !== wvLoadEpochRef\.current/g) || []).length === 3 &&
  /if \(!wvLoadedRef\.current \|\| wvLoadedEpochRef\.current !== wvLoadEpochRef\.current\) return;/.test(client));
check('装载开始时撤掉旧资格、旧热身与补播标记',
  /wvLoadedRef\.current = false;\n\t\t\twvLoadedEpochRef\.current = 0;\n\t\t\twvBlockedRef\.current = false;/.test(client));
check('城市展示走独立计数器，不借 wvReady',
	(client.match(/bumpWvCity\(\);/g) || []).length === 3 &&
	/const \[, setWvCityTick\] = useState\(0\);/ .test(client) &&
	/if \(cfg\.display !== "web" \|\| !wvReady \|\| !wvLoaded\) return;/.test(client) &&
	/}, \[cfg\.display, wvReady, wvLoaded\]\);/.test(client));
check('旧地名反查写回前确认仍是当前接受的坐标',
	/if \(hit && hit\.name && ownsWebGeo\(gen\) && webGeoSession && webGeoSession\.geo === geo && webGeoFresh\(geo\)\)/.test(client));
// 运行实际偏好订阅 effect，验证旧协议无 rev 的更新与恢复标记。
{
	const effectStart = client.indexOf('useEffect(() => {', client.indexOf('/* 共享语音开关翻回开启时'));
	const effectEnd = client.indexOf('}, []);', effectStart) + '}, []);'.length;
	const cmpStart = client.indexOf('const webSamePrefValue =');
	const cmpEnd = client.indexOf('const wvRereadingRef', cmpStart);
	const shared = { snapshotVersioned: false, storeEpoch: 'legacy@1', lastSavedStore: 'legacy@1',
		lastSavedRev: 0, lastSaved: { enabled: true, voiceLang: 'ja', intervalSec: 60 }, pendingValues: {} };
	const prefs = { current: { ...shared.lastSaved } };
	const marker = { current: { rev: 0, storeEpoch: 'legacy@1', snapshot: shared.lastSaved, restoreSeq: 0 } };
	const listeners = new Set();
	let ready = 0;
	new Function('useEffect', 'webVoiceEnabled', 'webAutoVoiceAllowed', 'webPrefsShared', 'wvPrefsRef',
		'wvPrefsSnapshotRef', 'webPrefsListeners', 'webNormalizePrefs', 'setWvReady',
		client.slice(cmpStart, cmpEnd) + '\n' + client.slice(effectStart, effectEnd))(
		fn => fn(), () => true, () => true, shared, prefs, marker, listeners, value => ({ ...value }), fn => { ready = fn(ready); });
	const notify = () => { for (const fn of listeners) fn(); };
	shared.lastSaved = { ...shared.lastSaved, voiceLang: 'en', intervalSec: 180 };
	notify();
	check('旧协议没有新 rev 时，其他卡仍跟上配音和间隔的确认值',
		prefs.current.voiceLang === 'en' && prefs.current.intervalSec === 180 && ready === 1);
	shared.pendingValues = { scale: 1.5 };
	shared.restoreSeq = 1;
	notify();
	shared.pendingValues = {};
	shared.lastSaved = { ...shared.lastSaved, scale: 1.5 };
	notify();
	const published = ready;
	shared.lastSaved = { ...shared.lastSaved };
	notify();
	check('保存恢复项后，相同快照通知不再重复触发恢复重排',
		prefs.current.scale === 1.5 && marker.current.restoreSeq === 1 && ready === published);
}
// 在宠物外松手，没有 pointerup，返回时事件只送到 window。
{
	const window = new EventTarget(), noop = () => {}, ref = current => ({ current });
	const dragRef = ref({}), boxPxRef = ref({ x: 120, y: 80 });
	const hit = {
		classList: { add: noop, remove: noop }, setPointerCapture(id) { this.id = id; },
		hasPointerCapture(id) { return this.id === id; }, releasePointerCapture() { delete this.id; },
	};
	let settled = 0;
	const env = {
		window, dragRef, boxPxRef, cfg: {}, console: { log: noop }, rootRef: ref(null), stageRef: ref(null),
		frozenRef: ref(false), throwStateRef: ref(null), lastPressAtRef: ref(0), pressScoreFiredRef: ref(false),
		dragTrailRef: ref([]), justDraggedRef: ref(false), SLINGSHOT_DOUBLE_MS: 500, halfW: 10, halfH: 10,
		stopThrow: noop, stopMove: noop, stopDragFollow: noop, setTipOn: noop, useEffect: noop, setTimeout: noop,
		resumeWorkStatusAnim: () => true, setDragging: noop, petSide: () => 0, petDragBox: () => ({}),
		clampNum: Number, clampRatio: Number, setCustomPos: () => { settled++; },
	};
	const down = new Function(...Object.keys(env),
		client.slice(client.indexOf('const handlePointerDown ='), client.indexOf('const handleClick =')) +
		'return handlePointerDown;')(...Object.values(env));
	down({ currentTarget: hit, pointerId: 1, pointerType: 'mouse', button: 0, clientX: 130, clientY: 90 });
	Object.assign(dragRef.current, { dragging: true, sling: true });
	const move = (pointerId, buttons) => window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId, buttons }));
	move(2, 0);
	move(1, 1);
	const held = dragRef.current.active && hit.id === 1;
	move(1, 0);
	move(1, 0);
	check('网页宠物只在自己的左键松开后收尾，回窗不触发弹射', held && !dragRef.current.active && !hit.id && settled === 1);
}
const failed = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - failed.length, failed.length);

console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
