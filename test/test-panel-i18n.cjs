// 面板文案三语静态扫描（issue 1.2.3 P1 的回归点）：
// 面板区域内所有 label / hint / placeholder / children 出现中文字面量时，必须包在
// webTr()/panelTr()/webFmt()/panelFmtArgs() 里——1.2.3 的「开/关」「秒」就是三元/拼接漏网。
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const CLIENT = path.join(REPO, 'lib/client.js');
const VOICE = path.join(REPO, 'runtime/electron-helper/voice/voice.js');
const MAIN = path.join(REPO, 'runtime/electron-helper/main.js');
const INDEX = path.join(REPO, 'lib/index.js');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log('  ok  ' + name);
  } else {
    fail += 1;
    console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
}

const CJK = /[\u3400-\u9fff\u3040-\u30ff]/;
const WRAPPED = /webTr\(|panelTr\(|webFmt\(|panelFmtArgs\(/;
const KEY_FIELD = /(label|hint|placeholder|children):\s*([^,\n]*)/g;

/** 抽 [start, end) 之间的源码，按行找未包翻译函数的中文字面量。 */
function scanRegion(src, startMarker, endMarker) {
  const from = src.indexOf(startMarker);
  const to = src.indexOf(endMarker, from + startMarker.length);
  if (from < 0 || to < 0) throw new Error('找不到区域：' + startMarker + ' … ' + endMarker);
  const region = src.slice(from, to);
  const hits = [];
  region.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(KEY_FIELD)) {
      const expr = m[2];
      if (!CJK.test(expr) || WRAPPED.test(expr)) continue;
      hits.push(startMarker + ':' + (i + 1) + ' ' + line.trim().slice(0, 100));
    }
  });
  return hits;
}

const clientSrc = fs.readFileSync(CLIENT, 'utf8');
const voiceSrc = fs.readFileSync(VOICE, 'utf8');
const mainSrc = fs.readFileSync(MAIN, 'utf8');
const indexSrc = fs.readFileSync(INDEX, 'utf8');

// 1) 网页设置面板：makeWebSettingsPanel 到 PetCard 之间不得有裸中文文案
const webHits = scanRegion(clientSrc, 'function makeWebSettingsPanel', 'function PetCard(');
check('网页设置面板无未翻译的中文文案', webHits.length === 0, webHits.slice(0, 8).join(' | '));

// 2) helper 设置面板：linesBlock 到 panelClick 之间同样
const helperHits = scanRegion(voiceSrc, 'function linesBlock(', 'function panelClick(');
check('桌面设置面板无未翻译的中文文案', helperHits.length === 0, helperHits.slice(0, 8).join(' | '));

// 3) 定向回归：三处开关与间隔单位必须走 webTr / panelTr
check(
  '网页开关走 webTr（碎碎念）',
  clientSrc.includes('children: webTr(voiceNow ? "开" : "关", plang)') &&
    clientSrc.includes('const voiceNow = getVoiceEnabled();') &&
    clientSrc.includes('getVoiceEnabled: webVoiceToggleValue'),
);
check(
  '面板开关取值函数每次重渲染都现读（不是渲染时捕获的布尔值）',
  (() => {
    const wiring = /getVoiceEnabled: ([^,\n]+),/.exec(clientSrc);
    if (!wiring) return false;
    let flag = false;
    const getVoiceNow = new Function('webVoiceToggleValue', 'return (' + wiring[1] + ');')(() => flag);
    const before = getVoiceNow();
    flag = true;
    return before === false && getVoiceNow() === true;
  })(),
);
check(
  '网页开关走 webTr（静音 / 勿扰）',
  clientSrc.includes('children: webTr(volNow.muted ? "开" : "关", plang)') &&
    clientSrc.includes('children: webTr(quietNow.on ? "开" : "关", plang)'),
);
check(
  '网页间隔单位走 webTr',
  clientSrc.includes('+ " " + webTr("秒", plang)'),
);
check(
  '桌面间隔单位走 panelTr',
  voiceSrc.includes("intVal.textContent = intervalSec + ' ' + panelTr('秒');"),
);

// 4) 间隔范围两端一致：60–180
const intervalBlock = (() => {
  const at = clientSrc.indexOf('h(\"span\", { children: webTr(\"间隔\", plang) })');
  return at < 0 ? '' : clientSrc.slice(at, at + 520);
})();
const sliderMin = /min:\s*"(\d+)"/.exec(intervalBlock);
const sliderMax = /max:\s*"(\d+)"/.exec(intervalBlock);
check(
  '网页间隔滑杆为 60–180',
  Boolean(sliderMin && sliderMax && sliderMin[1] === '60' && sliderMax[1] === '180'),
  `min=${sliderMin && sliderMin[1]} max=${sliderMax && sliderMax[1]}`,
);
check('网页调度夹取 60–180', clientSrc.includes('Math.max(60, Math.min(180, Math.round(wvPrefsRef.current.intervalSec || 90)))'));
check('网页调度不再放行 15 秒', !clientSrc.includes('Math.max(15,'));
check(
  '桌面夹取函数为 60–180',
  /function clampInterval\(value\)\s*\{[\s\S]{0,200}?Math\.min\(180, Math\.max\(60/.test(voiceSrc),
);

// 5) 首开定位、再次跳转与重绘留在当前位置由 test-voice-panel.cjs 实跑。

// 6) 托盘三语
check('托盘有三语表', /TRAY_I18N = \{/.test(mainSrc) && /ja:\s*\{[^}]*デスクトップのみ/.test(mainSrc));
check('托盘 label 走 displayChoices()', /label: choice\.label/.test(mainSrc) && /displayChoices\(trayLang\)/.test(mainSrc));
check('托盘 tooltip 走三语', /tray\.setToolTip\(table\.tooltip\)/.test(mainSrc));
check(
  '托盘不再写死中文 label',
  !/label: '仅网页'/.test(mainSrc) && !/label: '都不（隐藏）'/.test(mainSrc),
);
check('托盘读 prefs.json 的 menuLang', /prefs\.menuLang/.test(mainSrc));
const trayPathStart = mainSrc.indexOf('const trayPrefsFile =');
const trayPathEnd = mainSrc.indexOf('/** 读 prefs.json', trayPathStart);
const trayPrefsPath = new Function('process', 'app', 'path', mainSrc.slice(trayPathStart, trayPathEnd) + '\nreturn trayPrefsFile();');
const pathApi = { join: (...parts) => parts.join('/') };
check('托盘从 DSH_HOME 指向的偏好库读语言',
  trayPrefsPath({ env: { DSH_HOME: '/isolated' } }, {}, pathApi) === '/isolated/columbina-pet/voice/prefs.json' &&
  trayPrefsPath({ env: {} }, { getPath: () => '/user' }, pathApi) === '/user/.dsh/columbina-pet/voice/prefs.json');
check('托盘语言变化会重建菜单', /watchTrayLang\(\)/.test(mainSrc) && /applyTrayMenu\(\);/.test(mainSrc));

// 8) helper 改语言后把偏好推给宿主（托盘与网页端才能读到同一次改动）
const prefsStart = voiceSrc.indexOf('function pushPrefsToHost(');
const prefsEnd = voiceSrc.indexOf('function readVolumePrefs(', prefsStart);
const sent = [];
const local = [];
const win = {
  PetShared: { postAction: (url, body) => sent.push([url, body]) },
  localStorage: { setItem: (_key, value) => local.push(JSON.parse(value)) },
};
const writePrefs = new Function('window', 'BASE', `
  var localAt, LOCAL_KEY = 'prefs', enabled = true, intervalSec = 90, scalePref = 1, allowedLines = null;
  var voiceLang = 'zh', subLang = 'en', menuLang = 'ja', panelLang = 'en';
  ${voiceSrc.slice(prefsStart, prefsEnd)}
  return writeLocalPrefs;
`)(win, '/api');
writePrefs();
check('普通本地偏好改动不向宿主重发语言', local.length === 1 && sent.length === 0);
writePrefs('menu');
writePrefs('panel');
check('桌面向宿主只发这次单独改动的语言字段',
  JSON.stringify(sent) === JSON.stringify([
    ['/api/voice-prefs', { menuLang: 'ja' }], ['/api/voice-prefs', { panelLang: 'en' }],
  ]));

// 10) 字典尾部没有 ',},' 的仓促排版
check('字典尾部排版整齐', !clientSrc.includes('",},') && !voiceSrc.includes('",},'));
// 7) display-changes.ndjson 有轮转 + 冷启动只读尾部
check('审计日志有体积上限常量', /DISPLAY_CHANGE_LOG_MAX_BYTES/.test(indexSrc));
check('审计日志轮转函数存在', /function rotateDisplayChangeLog|const rotateDisplayChangeLog = /.test(indexSrc));
check('冷启动只读尾部', /stat2\.size - 64 \* 1024|64 \* 1024/.test(indexSrc));

// 11) 第四十五批 P1：页面设置面板是独立组件，不能直接引用 PetCard 作用域里的保存函数
const panelFrom = clientSrc.indexOf('function makeWebSettingsPanel');
const panelTo = clientSrc.indexOf('function PetCard(', panelFrom);
check('设置面板区域可定位', panelFrom > 0 && panelTo > panelFrom);
const panelRegion = panelFrom >= 0 && panelTo > panelFrom ? clientSrc.slice(panelFrom, panelTo) : '';
check('设置面板不直接调用 webPrefsHasPending（P1 根因）', !/webPrefsHasPending\s*\(/.test(panelRegion));
check('设置面板不直接调用 webWritePrefs（P1 根因）', !/webWritePrefs\s*\(/.test(panelRegion));
check('页脚保存按钮由 props 回调驱动',
  /webRestoredPendingCount\(\) > 0 && onSaveRestored/.test(panelRegion) && /onSaveRestored\(\);/.test(panelRegion));
check('面板签名接收 onSaveRestored', /onToggleVoice, onSaveRestored/.test(panelRegion));
check('卡片把保存恢复草稿的回调传给面板',
  /onSaveRestored: \(\) => \{/.test(clientSrc) && /webRestoredPendingPatch\(\)/.test(clientSrc));

// Render the production panel with real translations and controlled hook state.
{
  const cssStart = clientSrc.indexOf('//#region pet/settings');
  const theme = clientSrc.slice(clientSrc.indexOf('//#region pet/panel-theme'), clientSrc.indexOf('//#region pet/usage'));
  const i18nStart = clientSrc.indexOf('const WEB_MENU_I18N =');
  const i18nEnd = clientSrc.indexOf('const WEB_VOICE_API =', i18nStart);
  const imeStart = clientSrc.indexOf('function isImeComposing(');
  const imeEnd = clientSrc.indexOf('\n}', imeStart) + 2;
  let busy = null;
  const makePanel = new Function(
    'webPrefsListeners', 'webPrefsStatusText', 'webGetBusySave', 'webPrefsShared',
    'webArchivedDraftCount', 'webRestoredPendingCount', 'readWebVolume', 'readWebQuiet',
    'readWebIdle', 'webHm',
    clientSrc.slice(imeStart, imeEnd) + '\n' + clientSrc.slice(i18nStart, i18nEnd) + '\n' +
      theme + clientSrc.slice(cssStart, panelTo) + '\nreturn makeWebSettingsPanel;',
  )(new Set(), () => '', () => busy, { saving: 0 }, () => 0, () => 0,
    () => ({ volume: 1 }), () => ({ on: false }), () => ({}), () => '00:00');

  const values = [];
  let slot = 0;
  const panel = makePanel({
    useState(value) {
      const index = slot++;
      if (index >= values.length) values[index] = value;
      return [values[index], (next) => { values[index] = typeof next === 'function' ? next(values[index]) : next; }];
    },
    useRef(value) { return { current: value }; },
    useEffect() {},
    h: (type, props) => ({ type, props }),
  });
  const presses = [];
  const patches = [];
  const retries = [];
  const props = {
    open: true, getVoiceEnabled: () => true,
    index: { lines: [
      { label: '闲聊·歌', t: { zh: '我的歌与月亮有关。' } },
      { label: '关于哥伦比娅自己·眼罩', t: { zh: '很久以前的夜空。', en: 'Under the moonlight.' } },
    ] },
    prefs: { menuLang: 'zh', panelLang: 'en', subLang: 'zh', lines: null },
    onPreviewLine: (index) => presses.push(index),
    patch: (value) => patches.push(value),
    onRetryBusy: (value) => retries.push(value),
  };
  const render = () => {
    slot = 0;
    const flatten = (node) => Array.isArray(node) ? node.flatMap(flatten)
      : node?.props ? [node, ...flatten(node.props.children)] : [];
    return flatten(panel(props));
  };
  const find = (nodes, type, predicate) => nodes.find((node) => node.type === type && predicate(node.props));
  const search = (nodes) => find(nodes, 'input', (props) => props.type === 'search');
  const button = (nodes, text) => find(nodes, 'button', (props) => props.children === text);
  const allButtons = (nodes) => nodes.filter((n) => n.type === 'button' && n.props.children === 'Select all').length;
  const initial = render();
  const body = find(initial, 'div', p => p.className === 'cv-body');
  const shortcuts = initial.filter(n => n.props['data-jump']);
  const headings = initial.filter(n => n.props['data-wsec']).map(n => n.props['data-wsec']);
  const scroller = {
    scrollTop: 0,
    querySelector(selector) {
      const i = headings.findIndex(id => selector === '[data-wsec="' + id + '"]');
      return i < 0 ? null : { parentElement: { offsetTop: i * 100 } };
    },
  };
  body.props.ref.current = scroller;
  check('六个快捷入口能定位到对应区域，不改偏好',
    shortcuts.map(n => n.props['data-jump']).join() === 'voice,lang,scale,assets,lines,weather' &&
    shortcuts.every(n => {
      scroller.scrollTop = -1;
      n.props.onClick();
      const top = headings.indexOf(n.props['data-jump']) * 100;
      return scroller.scrollTop >= 0 && Math.abs(scroller.scrollTop - top) < 30;
    }) && patches.length === 0);
  search(initial).props.onChange({ target: { value: '  EYE MASK  ' } });
  let nodes = render();
  const previews = nodes.filter((n) => n.type === 'button' && n.props.children === 'Preview');
  check('网页实际面板按完整英文标题筛选并隐藏台词批量操作',
    previews.length === 1 && previews[0].props['aria-label'].includes('Eye Mask') &&
    allButtons(initial) === 2 && allButtons(nodes) === 1);
  previews[0].props.onClick();
  check('试听使用原索引且不调用偏好写入', presses[0] === 1 && patches.length === 0);
  find(nodes, 'input', (p) => p.type === 'checkbox').props.onChange();
  check('筛选中退选只改原列表该行', JSON.stringify(patches[0]) === '{"lines":[0]}');

  props.prefs.panelLang = 'ja';
  props.prefs.subLang = 'en';
  search(render()).props.onChange({ target: { value: 'moonlight' } });
  nodes = render();
  check('网页混合语言时按完整字幕正文找得到同一句',
    button(nodes, '試聴')?.props['aria-label'].includes('アイマスク'));
  let stopped = false;
  let prevented = false;
  search(nodes).props.onKeyDown({
    key: 'Enter', nativeEvent: { isComposing: true },
    stopPropagation() { stopped = true; }, preventDefault() { prevented = true; },
  });
  check('网页搜索框的上屏回车不传播，也不阻止候选确认', stopped && !prevented && presses.length === 1);
  search(nodes).props.onChange({ target: { value: 'no such line' } });
  nodes = render();
  check('网页搜索无结果并可以清除',
    nodes.some((node) => node.props.children === '一致する台詞がありません') && !!button(nodes, '検索をクリア'));
  button(nodes, '検索をクリア').props.onClick();
  check('清除网页搜索恢复全部台词', render().filter((n) => n.type === 'button' && n.props.children === '試聴').length === 2);

  props.prefs.panelLang = 'en';
  const earlier = { baseRev: 7 };
  busy = earlier;
  const oldButton = button(render(), 'Retry save');
  busy = { baseRev: 8 };
  oldButton.props.onClick();
  check('页脚按钮只提交渲染时那条重试记录', retries[0] === earlier);

  props.index.lines.push({ label: '关于桑多涅·发条其三', t: { zh: '第三段台词。' }, panelOrder: 0.5 });
  props.prefs.panelLang = 'zh';
  props.prefs.lines = [1];
  const ordered = render();
  const orderedPreviews = ordered.filter((n) => n.type === 'button' && n.props.children === '试听');
  const boxes = ordered.filter((n) => n.type === 'input' && n.props.type === 'checkbox');
  orderedPreviews.forEach((n) => n.props.onClick());
  check('网页面板按展示顺序排第三句，试听和勾选都认原索引',
    presses.slice(-3).join(',') === '0,2,1' && boxes.map((n) => n.props.checked).join(',') === 'false,false,true');
}

require('./_done.cjs')(pass, fail);
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail === 0 ? 0 : 1);
