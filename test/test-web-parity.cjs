// 静态检查：网页端（lib/client.js）的语音菜单 / 设置面板要和桌面端（runtime/electron-helper/voice/voice.js）对齐。
// 只读源码做断言——不启动 React，也不需要浏览器。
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

// ---- 1. 两个自定义入口都从菜单进了设置面板（桌面靠 __columbinaOpenSettings，网页靠 action+value）----
check('网页菜单有「自定义音量…」', client.includes('label: "自定义音量…"'));
check('偏好统一写入入口：菜单与面板都走 webWritePrefs',
  (client.match(/webWritePrefs\(/g) || []).length >= 6 &&
  /const webWritePrefs = \(patch, opts\) => \{/.test(client),
  'webWritePrefs 调用数 ' + (client.match(/webWritePrefs\(/g) || []).length);
check('装载合并按「装载前编辑 + 装载期间编辑」，不再按值比较',
  /const atLoad = wvPrefsDirtyAtLoadRef\.current;/.test(client) &&
  /const during = wvPrefsEditsInLoadRef\.current;/.test(client) &&
  /const confirmedNow = webPrefsShared\.confirmWriteSeq \|\| Object\.create\(null\);/.test(client) &&
  /for \(const k in atLoad\) \{/.test(client) &&
  /if \(Number\.isFinite\(lseq\) && Number\.isFinite\(confirmedNow\[k\]\) && confirmedNow\[k\] >= lseq\) continue;/.test(client) &&
  /for \(const k in during\) \{/.test(client) &&
  /confirmed\[k\] >= e\.seq\) continue;/.test(client) &&
  /merged\[k\] = e && typeof e === "object" && "value" in e \? e\.value : e;/.test(client) &&
  !/readBase\[k\] !== wvPrefsRef\.current\[k\]/.test(client));
check('装载只应用合并后的形象，不写回宿主',
  /applyWebSkin\(merged\.skin \|\| "official", \{ persist: false \}\);/.test(client) &&
  /if \(!opts \|\| opts\.persist !== false\)/.test(client));
check('迟到失败先核本次播放的 seq',
  (client.match(/if \(seq !== wvSeqRef\.current\) return;/g) || []).length === 2,
  'seq 守卫 ' + (client.match(/if \(seq !== wvSeqRef\.current\) return;/g) || []).length);
check('停止时把在途音频标成已取消',
  /wvSeqRef\.current \+= 1;\n\t\t\tif \(wvAudioRef\.current\) \{\n\t\t\t\twvAudioRef\.current\.__webGuardCancelled = true;/.test(client));
check('自定义音量跳 volume 段', /label: "自定义音量…"[\s\S]{0,160}?action: "web-panel"[\s\S]{0,40}?value: "volume"/.test(client));
check('网页菜单有「自定义时段…」', client.includes('label: "自定义时段…"'));
check('自定义时段跳 quiet 段', /label: "自定义时段…"[\s\S]{0,160}?action: "web-panel"[\s\S]{0,40}?value: "quiet"/.test(client));
check('桌面端同样两个入口（对拍基线）',
	voice.includes("label: '自定义音量…'") && voice.includes("label: '自定义时段…'"));

// ---- 2. 面板里有音量 / 夜间勿扰两段，且带 data-wsec 供跳段用 ----
check('面板有 volume 段', client.includes('"data-wsec": "volume"'));
check('面板有 quiet 段', client.includes('"data-wsec": "quiet"'));
check('音量滑杆是 0~100（步进 5）', /min: "0",\s*\n\s*max: "100",\s*\n\s*step: "5"/.test(client));
check('夜间勿扰有两个 time 输入', (client.match(/type: "time"/g) || []).length >= 2);
check('时间输入走 webParseHm 校验', client.includes('const mins = webParseHm(e.target.value);'));
check('非法时间直接忽略（不写坏值）', /if \(mins === null\) return;/.test(client));

// ---- 3. 跳段链路：web-panel 读 value → state → 面板滚动 ----
check('web-panel 认 value', /action === "web-panel"[\s\S]{0,120}?setPanelSection\(String\(leaf\$1\.value \|\| "voice"\)\)/.test(client));
check('panelSection state 存在', client.includes('const [panelSection, setPanelSection] = useState("voice");'));
check('面板收到 section', client.includes('section: panelSection,'));
check('跳段用 data-wsec 定位', client.includes("body.querySelector('[data-wsec=\"' + section + '\"]')"));
check('各「打开设置」叶子都带跳段目标',
	['lang', 'scale', 'idle', 'voice', 'assets'].every((k) => new RegExp('action: "web-panel",\\s*\\n?\\s*value: "' + k + '"').test(client)));
check('素材页叶子本来就是 assets', /label: "打开面板"[\s\S]{0,80}?value: "assets"/.test(client));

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
check('宿主的 /voice-prefs 认 panelLang', /panelLang: normalizePanelLang\(payload\.panelLang\)/.test(require('fs').readFileSync(path.join(root, 'lib', 'index.js'), 'utf8')));
check('helper 也接受空串面板语言', voice.includes('function normPanelLang(v, fallback)') && voice.includes("if (v === '') return '';"));
check('helper 面板文案过 panelTr', voice.includes('function panelTr(text) { return trText(text, panelLangNow()); }') && voice.includes("'<div class=\"cv-sec\" data-sec=\"lang\">' + panelTr('语言') + '</div>'"));

// ---- 7. 两端补充字典同源（ja/en 条目数一致，防止只改一边） ----
const helperDict = voice.match(/var PANEL_I18N = \{([\s\S]*?)\n  \};/);
const webDict = client.match(/const WEB_MENU_EXTRA_I18N = \{([\s\S]*?)\n\};/);
const countKeys = (block, lang) => {
	if (!block) return -1;
	const seg = block.split(lang + ': {')[1];
	if (!seg) return -1;
	const body = seg.split('},')[0];
	return (body.match(/^\s+(['"]).*?\1\s*:/gm) || []).length;
};
check('helper 补充字典 ja 条目数 > 60', countKeys(helperDict && helperDict[1], 'ja') > 60);
const keySet = (block, lang) => {
	if (!block) return null;
	const seg = block.split(lang + ': {')[1];
	if (!seg) return null;
	const body = seg.split('},')[0];
	const out = new Set();
	const re = /^\s+(['"])(.*?)\1\s*:/gm;
	let m;
	while ((m = re.exec(body))) out.add(m[2]);
	return out;
};
function helperKeysCoveredByWeb(lang) {
	const a = keySet(helperDict && helperDict[1], lang);
	const b = keySet(webDict && webDict[1], lang);
	if (!a || !b) return false;
	for (const k of a) if (!b.has(k)) return false;
	return true;
}
check('网页补充字典覆盖 helper ja 的全部键', helperKeysCoveredByWeb('ja'));
check('网页补充字典覆盖 helper en 的全部键', helperKeysCoveredByWeb('en'));
check('webTr 合并补充字典', client.includes('Object.assign({}, WEB_MENU_EXTRA_I18N[lang] || {}, WEB_MENU_I18N[lang] || {})'));

// ---- 8. 桌面端这一轮修的两处，别回退 ----
check('桌面面板重渲染留在原地', voice.includes('var keepScroll = target.scrollTop;') && voice.includes('body.scrollTop = keepScroll;'));
check('桌面只有菜单点名才跳段', voice.includes("var panelJumpSection = false;") && voice.includes("panelJumpSection = true; renderPanel();"));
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
check('宿主写盘失败（HTTP 200 + ok:false）不算保存成功',
	/if \(!d \|\| d\.ok === false\) \{/.test(client) &&
	/if \(d && d\.stale === true\) return \{ stale: true, rev: webRevProof\(d\.rev\) \? d\.rev : null \};/.test(client) &&
	/const proofRev = webRevProof\(d\.rev\) \? d\.rev : null;/.test(client) &&
	/const body = d\.prefs && typeof d\.prefs === "object" && !Array\.isArray\(d\.prefs\) \? webNormalizePrefs\(d\.prefs\) : null;/.test(client) &&
	/if \(d\.ok !== true \|\| proofRev === null \|\| !body\) return \{ unknown: true, prefs: body, rev: proofRev \};/.test(client) &&
	/return \{ prefs: body, rev: proofRev \};/.test(client));
check('偏好保存按写入序号确认，页面级队列串行发送',
	/const webConfirmPrefsSaved = \(sent, marked\) => \{/.test(client) &&
	/if \(now\[k\] !== marked\.fields\[k\]\) continue;/.test(client) &&
	/const prev = chains\[enqGen\] \|\| Promise\.resolve\(\);/.test(client) &&
	/const chains = webPrefsShared\.chains \|\| \(webPrefsShared\.chains = Object\.create\(null\)\);/.test(client) &&
	/const webPrefsShared = \{/.test(client) &&
	/webPrefsShared\.pending \+= 1;/.test(client));
check('偏好请求的截止连响应体一起包住，迟到写入带代次与基线版本',
	/const WEB_PREFS_SAVE_TIMEOUT_MS = 8000;/.test(client) &&
	/const strict = contractAtSend === true;/.test(client) &&
	/Promise\.race\(\[run, deadline\]\)/.test(client) &&
	/return \{ ok: true, d: await r\.json\(\) \};/.test(client) &&
	/__prefsEpoch: webPrefsEpoch/.test(client) &&
	/__prefsBaseRev: Number\.isFinite\(baseRev\) \? baseRev : \(webPrefsShared\.rev \|\| 0\)/.test(client) &&
	/__prefsContract: 2/.test(client) &&
	client.includes('if (res.stale) {'));
check('读侧四态（含旧宿主空对象）与保存状态提示',
	/return \{ status: result\.status, prefs: null, rev: 0, contract: false, versioned: false \};/.test(client) &&
	/if \(!Object\.keys\(d\)\.length\) return \{ status: "unknown", prefs: null, rev: 0, contract: false, versioned: false \};/.test(client) &&
	/contract: true, versioned: hasRev \};/.test(client) && /contract: false, versioned: false \};/.test(client) &&
	/if \(!webAutoVoiceAllowed\(\)\) return;/.test(client) &&
	/webPrefsStatusText\(plang\)/.test(client) &&
	/if \(s\.saving > 0\)/.test(client));
check('普通请求只等坐标落地，同代共用一次 IP',
	/* 第六批复核第 1 条：等待块等 coords，空缓存同代共用 webIpFlight */
	/if \(!force && webGeoWait\) \{/.test(client) &&
	/webGeoWait = coords;/.test(client) &&
	/webIpFlight = \{ gen: myGen, task \};/.test(client) &&
	/webGeoFlight = task;/.test(client) &&
	/if \(typeof onCoords === "function"\) onCoords\(geo\);/.test(client) &&
	/handedGeo = await webGeoWait;/.test(client) &&
	/let geo = handed\n\t\t\t\|\| \(force \? null : \(webGeoSession && webGeoFresh\(\{ at: webGeoSession\.at \}\) \? webGeoSession\.geo : null\) \|\| readWebGeo\(\)\);/.test(client) &&
	/if \(!force\) return run\(null, handedGeo\);/.test(client));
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

check('预报失败时用 locatedCity 刷新菜单城市',
	/if \(located\) \{\n\t\t\t\t\twebCityRef\.current = located;\n\t\t\t\t\tbumpWvCity\(\);/.test(client) &&
	/webLocatedNoForecastText\(located\)/.test(client));
check('装载有轮次计数，切模式时旧请求不能提交',
  /const wvLoadEpochRef = useRef\(0\);/.test(client) &&
  /const epoch = \+\+wvLoadEpochRef\.current;/.test(client) &&
  client.includes('const isCurrent = () => alive && epoch === wvLoadEpochRef.current'));
check('新一轮装载先撤掉旧就绪',
  /const epoch = \+\+wvLoadEpochRef\.current;\n\t\t\tsetWvLoaded\(false\);/.test(client));
check('旧草稿按编辑时的序号判断写入归属（6.2sol 第三十一批复核 2）',
  /const dseq = wvPrefsDirtySeqRef\.current \|\| \{\};/.test(client) &&
  client.includes('if (Number.isFinite(lseq) && webPrefsShared.writeSeq[k] !== lseq) continue;') &&
  client.includes('confirmed[k] = Math.max(confirmed[k] || 0, marked.fields[k])') &&
  /const confirmed = webPrefsShared\.confirmWriteSeq \|\| \(webPrefsShared\.confirmWriteSeq = Object\.create\(null\)\);/.test(client));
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
check('关闭语音后点按不再补播',
  /if \(!wvLoadedRef\.current \|\| !webAutoVoiceAllowed\(\)\) \{/.test(client) &&
  /\/\* 关了碎碎念就不再欠这一句补播/.test(client));
check('城市展示走独立计数器，不借 wvReady',
	(client.match(/bumpWvCity\(\);/g) || []).length === 3 &&
	/const \[, setWvCityTick\] = useState\(0\);/ .test(client) &&
	/if \(cfg\.display !== "web" \|\| !wvReady \|\| !wvLoaded\) return;/.test(client) &&
	/}, \[cfg\.display, wvReady, wvLoaded\]\);/.test(client));
check('旧地名反查写回前确认仍是当前接受的坐标',
	/if \(hit && hit\.name && ownsWebGeo\(gen\) && webGeoSession && webGeoSession\.geo === geo && webGeoFresh\(geo\)\)/.test(client));
check('会话坐标与磁盘共用同一条有效期',
	/const webGeoFresh = \(o\) => !!o && Date\.now\(\) - \(Number\(o\.at\) \|\| 0\) <= WEB_GEO_TTL_MS;/.test(client) &&
	/if \(!webGeoFresh\(o\)\) return null;/.test(client) &&
	/webGeoFresh\(\{ at: webGeoSession\.at \}\)/.test(client));
check('强制定位始终重新问 IP，不拿会话坐标顶替',
	/\(force \? null : \(webGeoSession/.test(client));
check('热身与周期播报分开存、分开清',
	/const wvWarmupRef = useRef\(0\);/.test(client) &&
	/wvWarmupRef\.current = window\.setTimeout\(\(\) => \{/.test(client) &&
	/window\.clearInterval\(timer\);/.test(client) &&
	!/if \(warmup\) window\.clearTimeout\(warmup\);/.test(client) &&
	/if \(cfg\.display === "web" && webVoiceEnabled\(\)\) return;/.test(client));
check('卸载的卡自己也收热身，不等 effect 重跑',
	/wvWarmupRef\.current = 0;/ .test(client) &&
	/if \(wvWarmupRef\.current\) window\.clearTimeout\(wvWarmupRef\.current\);/.test(client) &&
	/if \(cfg\.display !== "web" \|\| !wvReady \|\| !wvLoaded\) return;/.test(client) &&
	/}, \[cfg\.display, wvReady, wvLoaded\]\);/.test(client));
check('换代时唤醒旧等待者，不必挂到旧 IP 回包',
	/let webGeoWaitRelease = null;/.test(client) &&
	/webGeoWaitRelease\(null\);/.test(client) &&
	/webGeoWaitRelease = markCoords;/.test(client) &&
	/if \(webGeoWaitRelease === markCoords\) webGeoWaitRelease = null;/.test(client));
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
const failed = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - failed.length, failed.length);

console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
