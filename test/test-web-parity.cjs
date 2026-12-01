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

const failed = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - failed.length, failed.length);

console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
