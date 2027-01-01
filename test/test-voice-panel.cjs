// 假 DOM 里跑 voice.js，验证设置面板的「音量」「夜间勿扰」两节真的渲染出来了
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const REPO = require('path').join(__dirname, '..');
const SRC = path.join(REPO, 'runtime/electron-helper/voice/voice.js');
const src = fs.readFileSync(SRC, 'utf8');

// 一份桌面默认值对应一个新文档。每次在独立页面跑完整启动和设置面板。
const usage = fs.readFileSync(path.join(REPO, 'runtime/electron-helper/usage.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(path.dirname(SRC), 'voice-settings.js'), 'utf8');
function createPage(prefs) {
  function makeEl(tag) {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      _html: '',
      children: [],
      style: { setProperty() {}, getPropertyValue() { return ''; } },
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      attributes: {},
      value: '',
      textContent: '',
      scrollTop: 0,
      offsetTop: 0,
      offsetHeight: 0,
      offsetWidth: 0,
      isConnected: true,
      _on: {},
      addEventListener(type, fn, options) {
        (el._on[type] = el._on[type] || []).push(fn);
        options?.signal?.addEventListener('abort', () => el.removeEventListener(type, fn));
      },
      setPointerCapture(id) { el.captured = id; },
      hasPointerCapture(id) { return el.captured === id; },
      releasePointerCapture() { delete el.captured; },
      fire(type, ev) { (el._on[type] || []).forEach((fn) => fn(ev)); },
      removeEventListener(type, fn) { if (el._on[type]) el._on[type] = el._on[type].filter((listener) => listener !== fn); },
      setAttribute(k, v) { el.attributes[k] = v; if (k === 'value') el.value = v; },
      getAttribute(k) { return el.attributes[k]; },
      toggleAttribute(k, on) { if (on) el.attributes[k] = ''; else delete el.attributes[k]; },
      removeChild() {},
      remove() {},
      appendChild(c) { el.children.push(c); return c; },
      insertAdjacentHTML() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 462, height: 600, bottom: 600, right: 462 }; },
      play() { return Promise.resolve(); },
      pause() {},
      load() {},
      cloneNode() { return makeEl(tag); },
      querySelector(selector) {
        if (selector === '.cv-theme') return themeButton;
        if (selector === '.cv-card') return card;
        if (selector === '.cv-head') return head;
        return makeEl('div');
      },
      querySelectorAll() { return []; },
      closest() { return null; },
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._html; },
      set(v) { el._html = String(v); el.htmlWrites = (el.htmlWrites || 0) + 1; },
    });
    Object.defineProperty(el, 'className', {
      get() { return el._cls || ''; },
      set(v) { el._cls = String(v); },
    });
    return el;
  }

  const store = new Map();
  if (prefs) store.set('columbina-voice-local-v1', JSON.stringify(prefs));
  const created = [];
  const audioSources = [];
  const cvBody = makeEl('div'); // 假 DOM 不解析 innerHTML，单独给 #cv-body 一个稳定节点
  const themeButton = makeEl('button'), card = makeEl('div'), head = makeEl('div');
  cvBody.querySelector = selector => ({
    '[data-sec="volume"]': { parentElement: { offsetTop: 150 } },
    '[data-sec="quiet"]': { parentElement: { offsetTop: 300 } },
  })[selector] || null;
  const documentEvents = makeEl('document');
  const windowEvents = makeEl('window');
  const immediateTimers = [];
  const win = {};
  const doc = {
    readyState: 'complete',
    hidden: false,
    currentScript: { src: 'file:///C:/pet/runtime/electron-helper/voice/voice.js' },
    documentElement: makeEl('html'),
    head: makeEl('head'),
    body: makeEl('body'),
    title: 'pet',
    createElement(tag) { const el = makeEl(tag); created.push(el); return el; },
    createTextNode(t) { return { nodeValue: String(t) }; },
    getElementById(id) {
      if (id === 'columbina-usage') return null;
      if (id === 'cv-body') return cvBody; // renderPanel 只往这个节点里写
      const hit = created.find((el) => el.id === id);
      if (hit) return hit;
      const el = makeEl('span'); // 面板里的小节点（#cv-int-val 等）：按 id 复用，便于断言
      el.id = id;
      created.push(el);
      return el;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener: documentEvents.addEventListener,
    removeEventListener: documentEvents.removeEventListener,
    execCommand() {},
  };
  const ctx = {
    window: win,
    document: doc,
    location: { search: '?configUrl=http://127.0.0.1:60087/dsh-columbina-pet-7340/config', href: 'file:///C:/pet/runtime/electron-helper/index.html' },
    navigator: { language: 'zh-CN', userAgent: 'node-test' },
    console: { log() {}, info() {}, warn() {}, error(...a) { console.error('[voice.js]', ...a); } },
    setTimeout(fn, ms) { if (ms === 0) immediateTimers.push(fn); return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    fetch() { return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}), text: () => Promise.resolve('') }); },
    URL,
    URLSearchParams,
    AbortController,
    Date,
    Math,
    JSON,
    Promise,
    Map,
    Set,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    isFinite,
    parseFloat,
    parseInt,
    encodeURIComponent,
    decodeURIComponent,
    Audio: function Audio(src) {
      audioSources.push(src);
      return { play() { return Promise.resolve(); }, pause() {}, addEventListener() {}, load() {}, volume: 1, currentTime: 0, src: '' };
    },
    Image: function Image() { return makeEl('img'); },
    MutationObserver: function MutationObserver() { return { observe() {}, disconnect() {}, takeRecords() { return []; } }; },
    ResizeObserver: function ResizeObserver() { return { observe() {}, disconnect() {} }; },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue() { return ''; } }),
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
    },
    performance: { now: () => Date.now() },
    crypto: { randomUUID: () => 'x' },
    requestIdleCallback(cb) { return 0; },
    cancelIdleCallback() {},
  };
  ctx.window = win;
  Object.assign(win, {
    document: doc,
    location: ctx.location,
    navigator: ctx.navigator,
    console: ctx.console,
    setTimeout: ctx.setTimeout,
    clearTimeout: ctx.clearTimeout,
    setInterval: ctx.setInterval,
    clearInterval: ctx.clearInterval,
    requestAnimationFrame: ctx.requestAnimationFrame,
    Audio: ctx.Audio,
    Image: ctx.Image,
    MutationObserver: ctx.MutationObserver,
    ResizeObserver: ctx.ResizeObserver,
    matchMedia: ctx.matchMedia,
    getComputedStyle: ctx.getComputedStyle,
    localStorage: ctx.localStorage,
    performance: ctx.performance,
    fetch: ctx.fetch,
    innerWidth: 2560,
    innerHeight: 1600,
    devicePixelRatio: 1.5,
    addEventListener: windowEvents.addEventListener,
    removeEventListener: windowEvents.removeEventListener,
    __COLUMBINA_VOICE: {
      clips: [{ id: 'c1', file: 'official/a.ogg', text: '测试台词', scene: 'night', tags: [] }],
      menu: [],
      lines: [{
        label: '闲聊·歌',
        tab: '角色语音',
        t: { zh: '我的歌并不为谁而唱。', ja: '誰かのために歌うわけじゃない。', en: 'I do not sing for anyone in particular.' },
        f: { zh: 'zh/00.ogg', ja: 'ja/00.ogg', en: 'en/00.ogg' },
        labels: ['sing'],
      }, {
        label: '关于哥伦比娅自己·眼罩',
        tab: '角色语音',
        t: { zh: '很久以前的夜空。', en: 'Under the moonlight.' },
        f: { zh: 'zh/17.ogg' },
      }, {
        label: '关于桑多涅·发条其三',
        tab: '角色语音',
        t: { zh: '第三段台词。' },
        panelOrder: 0.5,
      }],
      scenes: {},
    },
  });

  vm.createContext(ctx);
  vm.runInContext(usage, ctx, { filename: 'usage.js' });
  vm.runInContext(src, ctx, { filename: 'voice.js' });
  const api = win.__columbinaVoice;

  function panelHtml(section) {
    cvBody._html = '';
    api.openSettings(section);
    return cvBody._html;
  }

  return {
    api, panelHtml, makeEl, store, created, audioSources, cvBody, themeButton, card, head,
    documentEvents, windowEvents, immediateTimers, doc, win, ctx,
  };
}
const {
  api, panelHtml, makeEl, store, created, audioSources, cvBody, themeButton, card, head,
  documentEvents, windowEvents, immediateTimers, doc,
} = createPage();

const checks = [];
const beforePanel = (documentEvents._on.visibilitychange || []).length;
const vol = panelHtml('volume');
const pointer = { pointerId: 7, isPrimary: true, button: 0, buttons: 1, target: head, clientX: 10, clientY: 15, preventDefault() {} };
head.fire('pointerdown', pointer);
windowEvents.fire('pointermove', { ...pointer, clientX: 800, clientY: 415 });
windowEvents.fire('pointermove', { ...pointer, pointerId: 8, buttons: 0 });
const held = head.captured;
windowEvents.fire('pointermove', { ...pointer, clientX: 950, buttons: 0 });
windowEvents.fire('pointermove', pointer);
checks.push(['移出后松手，回到窗口不再跟随，其他指针不会打断拖动',
  held === 7 && !head.captured && card.style.left === '790px' && card.style.top === '400px']);
checks.push(['首次点名音量会滚到音量段', /data-sec="volume"/.test(vol) && cvBody.scrollTop > 100 && cvBody.scrollTop <= 150]);
const volumeInput = vol.match(/<input [^>]*data-act="volume"[^>]*>/)?.[0] || '';
checks.push(['音量滑杆 0~100 step5', ['type="range"', 'min="0"', 'max="100"', 'step="5"'].every(s => volumeInput.includes(s))]);
checks.push(['滑杆默认值 90', volumeInput.includes('value="90"')]);
checks.push(['文本框 #cv-vol-val', /id="cv-vol-val"/.test(vol)]);
checks.push(['静音开关 data-act="mute"', /data-act="mute"/.test(vol)]);
checks.push(['播放记录默认折叠并说明隐私范围',
  vol.includes('<details class="cv-log"><summary>播放记录</summary>') && vol.includes('仅本次运行 · 不含对话正文')]);

const initialTheme = themeButton.title;
const volumeScroll = cvBody.scrollTop;
themeButton.onclick();
const dark = card.getAttribute('data-night') === '' && themeButton.title !== initialTheme &&
  cvBody.scrollTop === volumeScroll && cvBody.innerHTML === vol;
const quiet = panelHtml('quiet');
checks.push(['已打开时跳到勿扰段', /data-sec="quiet"/.test(quiet) && cvBody.scrollTop > 250 && cvBody.scrollTop <= 300]);
checks.push(['切深色保留表单与滚动位置，重绘后沿用偏好',
  dark && card.getAttribute('data-night') === '' && store.get('columbina-panel-theme') === 'dark']);
themeButton.onclick();
checks.push(['切回浅色，恢复可访问名称', card.getAttribute('data-night') === undefined &&
  themeButton.title === initialTheme && store.get('columbina-panel-theme') === 'light']);
checks.push(['勿扰开关 data-act="quiet"', /data-act="quiet"/.test(quiet)]);
checks.push(['起点 input type=time', /type="time"[^>]*data-act="quiet-start"/.test(quiet)]);
checks.push(['终点 input type=time', /type="time"[^>]*data-act="quiet-end"/.test(quiet)]);
checks.push(['默认 23:00–08:00', /value="23:00"/.test(quiet) && /value="08:00"/.test(quiet)]);
checks.push(['时段摘要 #cv-quiet-val', /id="cv-quiet-val"/.test(quiet)]);

// ---- 交互：拖动滑杆 / 切换静音 / 改时段 ----
const panelEl = created.find((el) => el.id === 'columbina-voice-panel');
const fields = Object.fromEntries(['mute', 'quiet', 'enabled', 'volume'].map(act => {
  const field = makeEl(act === 'volume' ? 'input' : 'button');
  field.classList.toggle = (key, on) => { if (key === 'on') field.on = on; };
  return ['[data-act="' + act + '"]', field];
}));
const queryPanel = panelEl.querySelector;
panelEl.querySelector = selector => fields[selector] || queryPanel(selector);
const muted = fields['[data-act="mute"]'];
const slider = fields['[data-act="volume"]'];
const initialWrites = cvBody.htmlWrites;
checks.push(['原声设置指明 AI 定时生成的位置与调用', vol.includes('定时播放') && vol.includes('AI 碎碎念不发声') && vol.includes('调用模型') && vol.includes('DSH 设置 → 桌宠配置')]);
function fakeSlider(act, value) {
  return { id: '', value: String(value), getAttribute: (k) => (k === 'data-act' ? act : null) };
}
function fakeButton(act) {
  const el = { id: '', getAttribute: (k) => (k === 'data-act' ? act : null) };
  el.closest = (sel) => (/data-act/.test(sel) ? el : null);
  return el;
}
function volStore() {
  const raw = store.get('columbina-voice-volume-v1');
  return raw ? JSON.parse(raw) : null;
}
function quietStore() {
  const raw = store.get('columbina-voice-quiet-v1');
  return raw ? JSON.parse(raw) : null;
}

panelEl.fire('input', { target: fakeSlider('volume', 35) });
checks.push(['拖滑杆 → 存 0.35', (volStore() || {}).volume === 0.35]);

panelEl.fire('click', { target: fakeButton('mute') });
checks.push(['点静音 → 存 muted=true', (volStore() || {}).muted === true]);
checks.push(['静音同步开关、无障碍状态和滑杆', muted.on && muted.getAttribute('aria-checked') === 'true' &&
  slider.value === '0' && doc.getElementById('cv-vol-val').textContent === '静音']);

panelEl.fire('input', { target: fakeSlider('volume', 70) });
checks.push(['拖到 70 → 自动解除静音', (volStore() || {}).muted === false && (volStore() || {}).volume === 0.7]);
checks.push(['解除静音无需重开面板即可看到正确开关和数值', muted.on === false && muted.getAttribute('aria-checked') === 'false' &&
  slider.value === '70' && doc.getElementById('cv-vol-val').textContent === '70%']);

panelEl.fire('change', { target: fakeSlider('quiet-start', '21:30') });
panelEl.fire('change', { target: fakeSlider('quiet-end', '07:15') });
checks.push(['改时段 21:30/07:15 → 存进偏好', (quietStore() || {}).start === 21 * 60 + 30 && (quietStore() || {}).end === 7 * 60 + 15]);

panelEl.fire('change', { target: fakeSlider('quiet-start', '25:99') });
checks.push(['非法时间被丢弃', (quietStore() || {}).start === 21 * 60 + 30]);

panelEl.fire('click', { target: fakeButton('quiet') });
checks.push(['点勿扰开关 → 存 on=true', (quietStore() || {}).on === true]);
checks.push(['勿扰和时段摘要同步', fields['[data-act="quiet"]'].on && doc.getElementById('cv-quiet-val').textContent.includes('21:30–07:15')]);

// ---- 拖动间隔滑杆：即时生效、不重建面板、不跳滚动位置 ----
const localPrefs = () => {
  const raw = store.get('columbina-voice-local-v1');
  return raw ? JSON.parse(raw) : null;
};
cvBody.scrollTop = 120;
panelEl.fire('input', { target: fakeSlider('interval', 120) });
checks.push(['拖间隔滑杆 → 存 120 秒', (localPrefs() || {}).intervalSec === 120]);
checks.push(['拖间隔滑杆 → 文案跟着变', (created.find((el) => el.id === 'cv-int-val') || {}).textContent === '120 秒']);

cvBody.scrollTop = 120;
panelEl.fire('click', { target: fakeButton('mute') });
panelEl.fire('click', { target: fakeButton('enabled') });
checks.push(['原声开关同步设置', fields['[data-act="enabled"]'].getAttribute('aria-checked') === String(api.enabled)]);
panelEl.fire('click', { target: fakeButton('enabled') });
checks.push(['调节声音、静音和勿扰不重建台词列表，不丢滚动位置', cvBody.htmlWrites === initialWrites && cvBody.scrollTop === 120]);
const langButton = fakeButton('lang');
langButton.getAttribute = key => ({ 'data-act': 'lang', 'data-kind': 'panel', 'data-v': '' })[key];
panelEl.fire('click', { target: langButton });
checks.push(['重渲染后滚动位置留在原地', cvBody.scrollTop === 120]);
checks.push(['语言切换时重渲染确实发生了', cvBody.htmlWrites > initialWrites && cvBody._html.length > 0]);

// ---- 面板语言：独立于菜单、可跟随、字典真的生效 ----
const langHtml = panelHtml('lang');
checks.push(['语言段有「面板」一行', /data-kind="panel"/.test(langHtml)]);
checks.push(['面板语言有「跟随菜单」选项（data-v 空串）', /data-act="lang" data-kind="panel" data-v=""/.test(langHtml)]);
checks.push(['面板语言默认跟随菜单（zh 下三个 chip 都不是当前）', !/data-kind="panel" data-v="ja">[^<]*<\/button>.*?class="cv-chip on"[^>]*data-kind="panel"/.test(langHtml)]);

api.setLang('panel', 'ja');
checks.push(['设置面板语言 → ja', api.lang.panel === 'ja']);
const jaPanel = panelHtml('voice');
checks.push(['日文区分原声和 AI 定时生成', jaPanel.includes('定期再生') && jaPanel.includes('AI のつぶやきは無音')]);
checks.push(['播放记录随面板切日文', jaPanel.includes('再生履歴') && jaPanel.includes('会話の本文は含みません')]);
checks.push(['日文面板文案生效', jaPanel.indexOf('録音ボイスのつぶやき') >= 0 && jaPanel.indexOf('碎碎念') < 0]);
checks.push(['日文面板语言 chip 高亮在 日本語', /class="cv-chip on" data-act="lang" data-kind="panel" data-v="ja"/.test(jaPanel)]);

api.setLang('menu', 'en');
const enPanel = panelHtml('voice');
checks.push(['面板语言独立于菜单（菜单换 en 面板仍 ja）', enPanel.indexOf('録音ボイスのつぶやき') >= 0 && enPanel.indexOf('Recorded whispers') < 0]);

api.setLang('panel', '');
const followPanel = panelHtml('voice');
checks.push(['播放记录跟随菜单英文', followPanel.includes('Playback log') && followPanel.includes('No message text')]);
checks.push(['英文区分原声和 AI 定时生成', followPanel.includes('Play on a timer') && followPanel.includes('AI whispers are silent')]);
checks.push(['面板语言回到「跟随菜单」→ 用菜单语言', followPanel.indexOf('Recorded whispers') >= 0]);
checks.push(['跟随菜单后 api.lang.panel 为空串', api.lang.panel === '']);

// ---- 台词列表：面板语言不是中文时显示该语言正文，不显示中文标题 ----
api.setLang('panel', 'ja');
const jaLines = panelHtml('lines');
checks.push(['日文面板台词列表显示日文标题（官方内文本「世間話・歌」）', jaLines.indexOf('世間話・歌') >= 0]);
checks.push(['日文面板台词列表不再出现中文标题', jaLines.indexOf('闲聊·歌') < 0]);
api.setLang('panel', 'zh');

const previewOrder = (html) => Array.from(html.matchAll(/data-act="line-preview" data-idx="(\d+)"/g), (match) => match[1]);
const checkedLines = (html) => Array.from(html.matchAll(/data-act="line" data-idx="(\d+)" checked/g), (match) => match[1]);
checks.push(['桌面面板依照展示顺序排列，保留试听的原索引', previewOrder(panelHtml('lines')).join(',') === '0,2,1']);
function loadDefaults(page, run = () => vm.runInContext(settingsSource, page.ctx)) {
  const script = page.created.find(el => el.tagName === 'SCRIPT' && el.src?.startsWith('./voice/voice-settings.js?'));
  page.doc.currentScript = script;
  run();
  page.doc.currentScript = null;
  script.onload();
}
function syncedSelection(lines) {
  const page = createPage();
  loadDefaults(page, () => { page.win.__COLUMBINA_VOICE_SETTINGS = { lines, intervalSec: 120 }; });
  return checkedLines(page.panelHtml('lines')).join(',');
}
checks.push(['桌面默认设置区分全不选、明确白名单和全选',
  syncedSelection([]) === '' && syncedSelection([1]) === '1' && syncedSelection(null) === '0,2,1']);

const fresh = createPage();
loadDefaults(fresh);
checks.push(['完整启动读取随包默认脚本', fresh.api.state().settings.settingsAt === fresh.win.__COLUMBINA_VOICE_SETTINGS.at]);
const delayed = createPage();
delayed.panelHtml('voice');
delayed.created.find(el => el.id === 'columbina-voice-panel').fire('click', { target: fakeButton('enabled') });
delayed.api.setLang('voice', 'ja');
loadDefaults(delayed, () => {
  vm.runInContext(settingsSource, delayed.ctx);
  delayed.win.__COLUMBINA_VOICE_SETTINGS.at = '2000-01-01T00:00:00.000Z';
});
checks.push(['读取期间从面板关闭原声和改语言，迟到的旧默认值不覆盖', !delayed.api.enabled &&
  delayed.api.lang.voice === 'ja' && delayed.api.nextInMs === 0]);

for (const [at, expected] of [['2026-12-20', false], ['2026-12-25', true], ['2026-12-30', true], [undefined, true]]) {
  const saved = createPage({ at: '2026-12-25', enabled: false, menuLang: 'ja', lines: [], intervalSec: 120 });
  loadDefaults(saved, () => {
    saved.win.__COLUMBINA_VOICE_SETTINGS = { at, enabled: true, menuLang: 'en', lines: [1], intervalSec: 240 };
  });
  checks.push(['默认时间 ' + (at || '缺省') + ' 与已有本地偏好沿用原优先级',
    saved.api.enabled === expected && saved.api.lang.menu === (expected ? 'en' : 'ja') &&
    saved.api.state().settings.intervalSec === (expected ? 180 : 120) &&
    checkedLines(saved.panelHtml('lines')).join(',') === (expected ? '1' : '')]);
}

async function checkLineSearch() {
  const search = doc.getElementById('cv-line-search');
  const rows = doc.getElementById('cv-line-results');
  const bulk = doc.getElementById('cv-line-bulk');
  search.focus = () => { search.focused = true; };
  api.setLang('panel', 'en');
  panelHtml('lines');
  const body = cvBody._html;

  search.value = '  EYE MASK  ';
  panelEl.fire('input', { target: search });
  checks.push(['桌面用英文完整标题筛选，保留原始索引且不重建面板',
    rows._html.includes('data-act="line-preview" data-idx="1"') &&
    !rows._html.includes('data-idx="0"') && bulk.hidden && cvBody._html === body]);
  api.setLang('sub', 'en');
  search.value = 'moonlight';
  panelEl.fire('input', { target: search });
  checks.push(['桌面可按另一种语言的字幕正文搜索', rows._html.includes('data-idx="1"')]);

  const writesBeforeComposition = rows.htmlWrites;
  search.value = 'yanzhao';
  panelEl.fire('input', { target: search, isComposing: true });
  search.value = "yan'zhao";
  panelEl.fire('input', { target: search, inputType: 'insertCompositionText' });
  panelEl.fire('compositionstart', { target: search });
  search.value = 'yan zhao';
  panelEl.fire('change', { target: search });
  checks.push(['桌面候选未上屏时保留上一版结果和试听按钮',
    rows.htmlWrites === writesBeforeComposition && rows._html.includes('data-act="line-preview" data-idx="1"')]);
  search.value = 'Eye Mask';
  panelEl.fire('input', { target: search, isComposing: true, inputType: 'insertCompositionText' });
  panelEl.fire('compositionend', { target: search });
  panelEl.fire('input', { target: search });
  checks.push(['候选上屏按最终文本筛选，随后同值 input 不重复刷新',
    rows.htmlWrites === writesBeforeComposition + 1 && rows._html.includes('data-idx="1"') && !rows._html.includes('data-idx="0"')]);

  const before = JSON.stringify(localPrefs());
  const preview = fakeButton('line-preview');
  const get = preview.getAttribute;
  preview.getAttribute = (key) => key === 'data-idx' ? '1' : get(key);
  const writesBeforeBlur = rows.htmlWrites;
  panelEl.fire('change', { target: search });
  checks.push(['点试听导致搜索框失焦时，同一查询不重建结果行', rows.htmlWrites === writesBeforeBlur]);
  panelEl.fire('compositionstart', { target: search });
  search.value = 'pinyin';
  panelEl.fire('input', { target: search, isComposing: true, inputType: 'insertCompositionText' });
  panelEl.fire('pointerdown', { target: preview, pointerId: 1, isPrimary: true, button: 0 });
  search.value = 'sing for anyone';
  panelEl.fire('compositionend', { target: search });
  panelEl.fire('input', { target: search });
  documentEvents.fire('pointerup', { pointerId: 2 });
  immediateTimers.splice(0).forEach((fn) => fn());
  documentEvents.fire('pointerup', { pointerId: 1 });
  checks.push(['按住试听时上屏新查询，保持按下的结果直到原点击处理',
    rows.htmlWrites === writesBeforeBlur && rows._html.includes('data-idx="1"')]);
  panelEl.fire('click', { target: preview });
  immediateTimers.splice(0).forEach((fn) => fn());
  await new Promise((resolve) => setImmediate(resolve));
  checks.push(['桌面试听打开原始索引的音频，偏好保持原样',
    audioSources.some((url) => url.endsWith('/zh/17.ogg')) && JSON.stringify(localPrefs()) === before]);
  checks.push(['点击处理后用候选上屏的新查询刷新结果',
    rows._html.includes('data-idx="0"') && !rows._html.includes('data-idx="1"')]);

  panelEl.fire('pointerdown', { target: preview, pointerId: 3, isPrimary: true, button: 0 });
  search.value = '不存在的台词';
  panelEl.fire('input', { target: search });
  documentEvents.fire('pointercancel', { pointerId: 3 });
  immediateTimers.splice(0).forEach((fn) => fn());
  checks.push(['无结果后可清除并回到全部台词',
    rows._html.includes('No matching lines') && bulk.hidden]);
  panelEl.fire('click', { target: fakeButton('line-clear') });
  checks.push(['清除恢复台词的展示顺序和全选入口，并聚焦搜索',
    previewOrder(rows._html).join(',') === '0,2,1' && !bulk.hidden && search.focused]);

  const beforeHide = rows.htmlWrites;
  const audioBeforeHide = audioSources.length;
  panelEl.fire('pointerdown', { target: preview, pointerId: 4, isPrimary: true, button: 0 });
  search.value = 'sing for anyone';
  panelEl.fire('input', { target: search });
  doc.hidden = true;
  documentEvents.fire('visibilitychange', {});
  doc.hidden = false;
  documentEvents.fire('visibilitychange', {});
  checks.push(['抬手丢失且面板被隐藏后恢复，结果同步一次且未触发试听',
    rows.htmlWrites === beforeHide + 1 && rows._html.includes('data-idx="0"') && !rows._html.includes('data-idx="1"') &&
    audioSources.length === audioBeforeHide]);

  panelEl.fire('pointerdown', { target: preview, pointerId: 5, isPrimary: true, button: 0 });
  search.value = 'moonlight';
  panelEl.fire('input', { target: search });
  panelEl.fire('focusin', { target: search });
  checks.push(['同窗口漏掉抬手时，回到搜索框即恢复结果刷新',
    rows._html.includes('data-idx="1"') && !rows._html.includes('data-idx="0"')]);

  const beforeClose = rows.htmlWrites;
  panelEl.fire('pointerdown', { target: preview, pointerId: 6, isPrimary: true, button: 0 });
  search.value = 'sing for anyone';
  panelEl.fire('input', { target: search });
  documentEvents.fire('pointerup', { pointerId: 6 });
  windowEvents.fire('blur', {});
  immediateTimers.splice(0).forEach((fn) => fn());
  checks.push(['窗口失焦关闭面板会卸掉可见性监听，晚到的释放定时器不刷新旧结果',
    (documentEvents._on.visibilitychange || []).length === beforePanel && rows.htmlWrites === beforeClose]);
}
checkLineSearch().catch((error) => {
  console.error(error);
  checks.push(['台词搜索行为用例', false]);
}).then(() => {
  let bad = 0;
  for (const [name, ok] of checks) {
    if (!ok) bad += 1;
    console.log((ok ? 'ok   ' : 'FAIL ') + name);
  }
  require('./_done.cjs')(checks.length - bad, bad);
  console.log(bad === 0 ? `[voice-panel] ${checks.length}/${checks.length} 通过` : `[voice-panel] ${bad} 项失败`);
  process.exit(bad === 0 ? 0 : 1);
});
