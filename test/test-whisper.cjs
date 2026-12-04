// 用假 DOM 跑 lib/client.js 里的 whisper 模块，验证：跟随 / 续命 / 收尾
const fs = require('fs');
const SRC = require('path').join(__dirname, '..', 'lib', 'client.js');
const src = fs.readFileSync(SRC, 'utf8');
const start = src.indexOf('//#region src/shared/whisper.ts');
const end = src.indexOf('//#endregion', start);
if (start < 0 || end < 0) throw new Error('whisper region not found');
const code = src.slice(start, end);

// ---- 假 DOM ----
function makeStyle() {
  const vars = new Map();
  const writes = [];
  const style = {
    writes,
    cssText: '',
    left: '', top: '', width: '', height: '',
    setProperty(k, v) { writes.push(k); vars.set(k, v); },
    getPropertyValue(k) { return vars.get(k) || ''; },
  };
  return new Proxy(style, {
    set(target, key, value) {
      writes.push(key);
      return Reflect.set(target, key, value);
    },
  });
}
function makeClassList() {
  const set = new Set();
  return {
    add(c) { set.add(c); },
    remove(c) { set.delete(c); },
    contains(c) { return set.has(c); },
    _set: set,
  };
}
function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    style: makeStyle(),
    classList: makeClassList(),
    attributes: {},
    isConnected: false,
    _rect: { left: 0, top: 0, width: 0, height: 0 },
    parentNode: null,
    appendChild(c) { c.isConnected = true; c.parentNode = el; el.children.push(c); return c; },
    insertBefore(c, ref) {
      c.isConnected = true;
      c.parentNode = el;
      const i = ref ? el.children.indexOf(ref) : -1;
      if (i < 0) el.children.push(c); else el.children.splice(i, 0, c);
      return c;
    },
    removeChild(c) {
      c.isConnected = false;
      c.parentNode = null;
      const i = el.children.indexOf(c);
      if (i >= 0) el.children.splice(i, 1);
      return c;
    },
    get firstChild() { return el.children.length > 0 ? el.children[0] : null; },
    setAttribute(k, v) { el.attributes[k] = v; },
    getBoundingClientRect() { return el._rect; },
  };
  // 真实 DOM 里 className 赋值会同步 classList，测试桩也要跟上
  let cname = "";
  Object.defineProperty(el, "className", {
    get() { return cname; },
    set(v) {
      cname = String(v);
      el.classList._set.clear();
      for (const c of cname.split(/\s+/).filter(Boolean)) el.classList._set.add(c);
    },
  });
  let textVal = "";
  Object.defineProperty(el, "textContent", {
    get() { return textVal; },
    set(v) { textVal = String(v); el.children.length = 0; },
  });
  return el;
}

const rootRect = { left: 10, top: 20, width: 462, height: 600 };
const root = makeEl('div');
root.isConnected = true;
root._rect = { ...rootRect };
root.style.setProperty('--dsh-pet-size', '462px');
root.style.setProperty('--dsh-pet-font-bubble', '21px');
let currentRoot = root;

const body = makeEl('body');
body.isConnected = true;
const doc = {
  body,
  createElement: (t) => makeEl(t),
  querySelector: (sel) => (sel === '.dsh-pet-root' ? currentRoot : null),
};

// ---- 假时钟 + rAF ----
let now = 0;
let tseq = 1;
const timers = new Map();
const rafs = new Map();
let rseq = 1;
const win = {
  setTimeout(fn, ms) { const id = tseq++; timers.set(id, { fn, at: now + ms }); return id; },
  clearTimeout(id) { timers.delete(id); },
  requestAnimationFrame(cb) { const id = rseq++; rafs.set(id, cb); return id; },
  cancelAnimationFrame(id) { rafs.delete(id); },
  getComputedStyle: (el) => ({ getPropertyValue: (k) => el.style.getPropertyValue(k) }),
};
function tick() { const cbs = [...rafs.values()]; rafs.clear(); for (const cb of cbs) cb(now); }
function advance(ms) { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } }

const api = new Function('document', 'window', code +
  '\nreturn { showWhisperSubtitle, hideWhisperSubtitle, extendWhisperSubtitle, clearWhisperSubtitleOverlay, trackWhisperSubtitleAudio };')(doc, win);

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond, extra });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// 1. 显示：浮层挂到 body，方框 = 宠物根节点矩形
check('show returns true', api.showWhisperSubtitle('今晚的月亮真好看', 5000) === true);
const host = body.children.find((c) => c.attributes['data-dsh-pet-subtitle'] === '1');
check('host mounted on body', !!host);
const sub = host && host.children[0];
check('subtitle text', sub && sub.textContent === '今晚的月亮真好看');
check('host box = root rect', host.style.left === '10px' && host.style.width === '462px',
  `left=${host.style.left} width=${host.style.width}`);
check('host inherits size vars', host.style.getPropertyValue('--dsh-pet-size') === '462px' &&
  host.style.getPropertyValue('--dsh-pet-font-bubble') === '21px');
check('is-on initially', sub.classList.contains('is-on'));

// 2. 跟随：宠物被拖到别处，下一帧浮层跟上
root._rect = { left: 305, top: 128, width: 462, height: 600 };
tick();
check('follows drag x', host.style.left === '305px', `left=${host.style.left}`);
check('follows drag y', host.style.top === '128px', `top=${host.style.top}`);

// 3. 缩放（换 2D 形象 / 模型大小）：宽度变化时重取字号变量
root._rect = { left: 305, top: 128, width: 320, height: 420 };
root.style.setProperty('--dsh-pet-size', '320px');
tick();
check('follows resize width', host.style.width === '320px', `width=${host.style.width}`);
check('refreshes size var on resize', host.style.getPropertyValue('--dsh-pet-size') === '320px');

// 4. 续命：认「这一口气泡的号」——同一口气泡能续，别的号续不上
const liveTake = sub.__take;
check('extend same take', Number.isFinite(liveTake) && liveTake > 0, `take=${liveTake}`);
check('extend same take accepted', api.extendWhisperSubtitle(liveTake, 7300) === true);
check('extend other take rejected', api.extendWhisperSubtitle(liveTake + 1, 7300) === false);
check('extend without take rejected', api.extendWhisperSubtitle(0, 7300) === false);

// 5. 到点自动淡出 + 停掉跟随循环
advance(7400);
check('auto fade removes is-on', !sub.classList.contains('is-on'));
const rafBefore = rafs.size;
tick();
check('follow loop stopped after fade', rafs.size === 0, `pending raf=${rafBefore}->${rafs.size}`);

// 6. 续命能把已淡出的同一句接回来（音频 metadata 迟到时就是这个场景）
api.showWhisperSubtitle('长句子测试', 3000);
advance(3100);
check('faded before extend', !sub.classList.contains('is-on'));
api.extendWhisperSubtitle(sub.__take, 6000);
check('extend resurrects same line', sub.classList.contains('is-on'));
advance(6100);
check('second fade works', !sub.classList.contains('is-on'));

// 7. 手动收起
api.showWhisperSubtitle('收起来', 9000);
api.hideWhisperSubtitle();
check('hide removes is-on', !sub.classList.contains('is-on'));
tick();
check('hide stops loop', rafs.size === 0);

// 8. 配图：浮层接管渲染后一度只写文本、把 image 丢了（1.2.5 回归），这里锁住图文两条路径
api.showWhisperSubtitle('带图的句子', 5000, '好吃', '', '');
const picBubble = host.children[0];
const picImg = picBubble.children[0];
check('meme img mounted first', !!picImg && picImg.tagName === 'IMG', picImg && picImg.tagName);
check('meme img class', picImg && picImg.className === 'pet-bub-img');
check('meme img src by name', picImg && picImg.src === '/dsh-columbina-pet-7340/pic/memes/%E5%A5%BD%E5%90%83.png', picImg && picImg.src);
check('meme img alt = name', picImg && picImg.alt === '好吃');
check('bubble has-img class', picBubble.classList.contains('has-img'));
check('text kept with img', picBubble.textContent === '带图的句子');

api.showWhisperSubtitle('显式 url 优先', 5000, '好吃', 'https://example.com/a.webp', '');
const urlImg = host.children[0].children[0];
check('explicit url wins over name', urlImg && urlImg.src === 'https://example.com/a.webp', urlImg && urlImg.src);
check('alt falls back to name', urlImg && urlImg.alt === '好吃');

api.showWhisperSubtitle('没有配图', 5000);
const plainBubble = host.children[0];
check('no img without image', plainBubble.children.length === 0, `children=${plainBubble.children.length}`);
check('no has-img without image', !plainBubble.classList.contains('has-img'));

// Count each inline style assignment during one second at 60 Hz, after mounting.
const fractionalRect = { left: 1234.5678, top: 129.375, width: 321.125, height: 420.875 };
root._rect = { ...fractionalRect };
tick();
const writes = host.style.writes;
writes.length = 0;
for (let frame = 0; frame < 60; frame++) {
  advance(1000 / 60);
  tick();
}
check('no style writes in a stationary second at 60 Hz', writes.length === 0, `${writes.length} writes/s`);

writes.length = 0;
for (let frame = 0; frame < 60; frame++) {
  const jitter = frame % 2 === 0 ? 0.49 : -0.49;
  for (const key of Object.keys(fractionalRect)) root._rect[key] = fractionalRect[key] + jitter;
  advance(1000 / 60);
  tick();
}
check('no style writes at up to 0.5px of bounding-box jitter', writes.length === 0, `${writes.length} writes/s`);

writes.length = 0;
root._rect = { ...fractionalRect, left: fractionalRect.left + 0.3 };
tick();
root._rect.left = fractionalRect.left + 0.6;
tick();
check('subpixel motion accumulates against the last applied position', writes.join() === 'left' &&
  host.style.left === `${root._rect.left}px`, `writes=${writes.join()}`);

writes.length = 0;
root._rect.left += 12;
root._rect.top += 8;
tick();
check('drag writes only changed axes on the next frame', writes.join() === 'left,top' &&
  host.style.left === `${root._rect.left}px` && host.style.top === `${root._rect.top}px`, `writes=${writes.join()}`);

writes.length = 0;
root._rect.width += 10;
tick();
check('a resize with unchanged CSS variables writes only width', writes.join() === 'width', `writes=${writes.join()}`);

const replacement = makeEl('div');
replacement.isConnected = true;
replacement._rect = { ...root._rect };
replacement.style.setProperty('--dsh-pet-size', '400px');
replacement.style.setProperty('--dsh-pet-font-bubble', '21px');
root.isConnected = false;
currentRoot = replacement;
writes.length = 0;
tick();
check('a replacement root refreshes changed variables with the same geometry', writes.join() === '--dsh-pet-size' &&
  host.style.getPropertyValue('--dsh-pet-size') === '400px', `writes=${writes.join()}`);

// 切显示模式 / 卸载时：浮层要立刻摘掉，不能留在页面上等它自己到点
// 组件卸载清理里真的接上了它（切显示模式走的就是这条路径）
const cleanupAt = src.indexOf('clearWhisperSubtitleOverlay(subtitleOwnerRef.current);');
check('unmount cleanup calls the overlay clear', cleanupAt > 0 &&
  src.slice(Math.max(0, cleanupAt - 500), cleanupAt).indexOf('stopDwell();') >= 0);

api.showWhisperSubtitle('网页端刚说完这句', 9000);
check('overlay mounted on the host', body.children[0].children.length >= 1);
api.clearWhisperSubtitleOverlay();
check('clear removes the overlay element', body.children[0].children.length === 0);
api.showWhisperSubtitle('切到桌面端之后的新一句', 9000);
advance(5000);
check('the cleared timer does not hide the next line', body.children[0].children.length === 1 &&
  body.children[0].children[0].classList.contains('is-on'));


// 9. 归属：两张宠物卡共用同一浮层时，A 卡卸载不能摘掉 B 卡正在显示的字幕
const rootA = makeEl('div');
rootA.isConnected = true;
rootA._rect = { left: 1, top: 2, width: 100, height: 100 };
rootA.style.setProperty('--dsh-pet-size', '100px');
rootA.style.setProperty('--dsh-pet-font-bubble', '18px');
const rootB = makeEl('div');
rootB.isConnected = true;
rootB._rect = { left: 700, top: 50, width: 300, height: 400 };
rootB.style.setProperty('--dsh-pet-size', '300px');
rootB.style.setProperty('--dsh-pet-font-bubble', '21px');
const tokenA = {};
const tokenB = {};
api.showWhisperSubtitle('A 卡的字幕', 9000, void 0, void 0, void 0, tokenA, rootA);
check('owner A drives box', host.style.left === '1px', `left=${host.style.left}`);
api.showWhisperSubtitle('B 卡的字幕', 9000, void 0, void 0, void 0, tokenB, rootB);
check('owner B takes over box', host.style.left === '700px', `left=${host.style.left}`);
check('A unmount clear leaves B subtitle',
  api.clearWhisperSubtitleOverlay(tokenA) === false &&
  body.children[0].children.length === 1 &&
  body.children[0].children[0].classList.contains('is-on'));
check('A hide leaves B subtitle',
  api.hideWhisperSubtitle(tokenA) === false &&
  body.children[0].children[0].classList.contains('is-on'));
rootA.isConnected = false;
check('B unmount clear removes its own subtitle',
  api.clearWhisperSubtitleOverlay(tokenB) === true && body.children[0].children.length === 0);

// 10. 旧音频收尾不能撤掉新字幕的定时器与跟随（旧实例不是当前浮层的 owner）
function makeFakeAudio() {
  const ls = new Map();
  const a = {
    duration: 9, currentTime: 0, paused: true, ended: false,
    addEventListener(t, fn) { if (!ls.has(t)) ls.set(t, []); ls.get(t).push(fn); },
    fire(t) { for (const fn of ls.get(t) || []) fn(); },
  };
  return a;
}
api.showWhisperSubtitle('A 的声音', 9000);
const subA = body.children[0].children[0];
const takeA = subA.__take;
api.showWhisperSubtitle('B 的字幕', 9000);
const audA = makeFakeAudio();
check('旧音频接入字幕跟踪', api.trackWhisperSubtitleAudio(audA, 'A 的声音', takeA) === true);
audA.fire('pause');
advance(4500);
check('旧音频收尾后新字幕仍在', body.children[0].children.length === 1 &&
  body.children[0].children[0].classList.contains('is-on'));
advance(4600);
check('新字幕按自己的截止时间收起', body.children[0].children.length === 1 &&
  !body.children[0].children[0].classList.contains('is-on'));

// 11. 双卡卸载接线：执行真实的卡片清理回调，A 卸载不能带走 B 的字幕与展示资格
// 6.2sol 第九批复核 1：保留零依赖，用假 DOM + 轻量 Hook 桩跑实际清理回调；真实 React 生命周期顺序留给真机
const cardMark = src.indexOf('const g = webCardShowRef.current;');
const effectStart = src.lastIndexOf('useEffect(() => {', cardMark);
const effectMarker = '}, []);';
const effectEnd = src.indexOf(effectMarker, cardMark) + effectMarker.length;
check('能切出卡片卸载清理 effect', effectStart > 0 && effectEnd > effectStart, `${effectStart}/${effectEnd}`);
const effectSrc = src.slice(effectStart, effectEnd);
// useEffect 桩：立刻执行外层 effect，拿到它返回的里层清理函数
function runCardCleanup(currentShowGen, refGen) {
  const rec = { drop: 0, stop: 0, bump: 0, gen: currentShowGen, timersCleared: 0 };
  const warmup = { current: 4242 };
  const warmed = { current: true };
  const owns = (g) => g != null && g === rec.gen;
  const bump = () => { rec.bump += 1; rec.gen += 1; return rec.gen; };
  let cleanup = null;
  const run = new Function('useEffect', 'webCardShowRef', 'ownsWebWeatherShow', 'bumpWebWeatherShow', 'webDropStaleAudio', 'stopWebVoice', 'wvWarmupRef', 'wvWarmedRef', 'window', 'wvMountedRef',
    effectSrc + '\nreturn null;');
  run((fn) => { cleanup = fn(); }, { current: refGen }, owns, bump,
    () => { rec.drop += 1; }, () => { rec.stop += 1; }, warmup, warmed,
    { setTimeout: () => 0, clearTimeout: () => { rec.timersCleared += 1; }, clearInterval: () => {} }, { current: true });
  cleanup();
  rec.warmup = warmup.current;
  rec.warmed = warmed.current;
  return rec;
}
// B 卡（展示号 10）正在显示字幕
const rootB2 = makeEl('div');
rootB2.isConnected = true;
rootB2._rect = { left: 40, top: 60, width: 200, height: 300 };
rootB2.style.setProperty('--dsh-pet-size', '200px');
rootB2.style.setProperty('--dsh-pet-font-bubble', '20px');
const tokenB2 = {};
api.showWhisperSubtitle('B 卡接管中的字幕', 9000, void 0, void 0, void 0, tokenB2, rootB2);
check('B 卡字幕已上浮层', body.children[0].children.length === 1 && body.children[0].children[0].classList.contains('is-on'));
// A 卡（展示号 9，已被 B 顶掉）卸载：只允许撤销自己仍有效的那张
const recA = runCardCleanup(10, 9);
check('A 的清理确实跑了', recA.drop === 1 && recA.stop === 1, `drop=${recA.drop}/stop=${recA.stop}`);
check('A 卸载不翻掉 B 的展示号', recA.bump === 0 && recA.gen === 10, `bump=${recA.bump}/gen=${recA.gen}`);
check('A 卸载后 B 的字幕还在', body.children[0].children.length === 1 && body.children[0].children[0].classList.contains('is-on'));
check('卸载清理也收掉旧卡的热身（6.2sol 第十一批复核 2）',
  effectSrc.indexOf('if (wvWarmupRef.current) window.clearTimeout(wvWarmupRef.current);') >= 0 &&
  effectSrc.indexOf('wvWarmedRef.current = false;') >= 0);
check('A 卸载后它的清理确实收掉了热身定时器', recA.timersCleared === 1 && recA.warmup === 0 && recA.warmed === false,
  `clear=${recA.timersCleared}/warm=${recA.warmup}/${recA.warmed}`);
// B 自己卸载：仍持有效号，才翻号并摘自己的字幕
const recB = runCardCleanup(10, 10);
check('B 卸载撤销自己的展示资格', recB.bump === 1 && recB.gen === 11, `bump=${recB.bump}/gen=${recB.gen}`);
check('B 卸载后可以摘掉自己的字幕', api.clearWhisperSubtitleOverlay(tokenB2) === true);
check('碎碎念排程与热身收尾共用依赖，城市更新都不重排',
  (src.match(/\}, \[cfg\.display, wvReady\]\);/g) || []).length === 1 &&
  (src.match(/\}, \[cfg\.display, wvReady, wvLoaded\]\);/g) || []).length === 1);

// 12. 双卡两向：真实播报回调 + 真实卸载清理（6.2sol 第十批复核 3）
async function dualCardChecks() {
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };
const showGenStart = src.indexOf('let webWeatherShowGen = 0;');
const showGenLine = 'const ownsWebWeatherShow = (gen) => gen != null && gen === webWeatherShowGen;';
const showGenEnd = src.indexOf(showGenLine, showGenStart) + showGenLine.length;
const genFn = new Function(src.slice(showGenStart, showGenEnd) + '\nreturn { bumpWebWeatherShow, ownsWebWeatherShow };')();
const speakStart = src.indexOf('const speakWebWeather = async () => {');
const speakEnd = src.indexOf('const applyWebSkin = (id, opts) => {');
check('能切出天气播报实现', speakStart > 0 && speakEnd > speakStart, `${speakStart}/${speakEnd}`);
const speakSrc = src.slice(speakStart, speakEnd);

function makeCard(menu) {
  const rec = { whisper: [], voices: 0, pending: [], drops: 0, cityTick: 0 };
  const timers = [];
  const timerMs = [];
  const fireTimers = () => { for (const fn of timers.splice(0)) fn(); };
  const webCardShowRef = { current: null };
  const speak = new Function(
    'webCardShowRef', 'webDropStaleAudio', 'wvPrefsRef', 'webThinkingText', 'triggerWhisper',
    'webFetchWeather', 'bumpWebWeatherShow', 'ownsWebWeatherShow', 'webCityRef', 'bumpWvCity', 'webWeatherSummary',
    'WEB_WEATHER_LABELS', 'webAutoVoice', 'window', 'webFailText', 'webLocatedText', 'webLocatedNoForecastText',
    speakSrc + '\nreturn speakWebWeather;'
  )(
    webCardShowRef,
    () => { rec.drops += 1; },
    { current: { subLang: 'zh', voiceLang: 'zh' } },
    () => '让我看看今天的天气…',
    (t) => rec.whisper.push(t),
    () => { const d = deferred(); rec.pending.push(d); return d.p; },
    genFn.bumpWebWeatherShow,
    genFn.ownsWebWeatherShow,
    menu,
    () => { rec.cityTick += 1; },
    (w) => (w.city || '') + ' 晴',
    { 0: 'clear' },
    (_src, _scene, _label, guard) => { if (typeof guard !== 'function' || !guard()) return; rec.voices += 1; },
    { setTimeout: (fn, ms) => { timers.push(fn); timerMs.push(ms); return timers.length; }, clearTimeout: () => {}, clearInterval: () => {} },
    () => '问不到天气',
    (city) => '已定位到' + city,
    (city) => '已定位到' + city + '，暂时取不到天气预报'
  );
  const unmount = () => {
    let cleanup = null;
    new Function('useEffect', 'webCardShowRef', 'ownsWebWeatherShow', 'bumpWebWeatherShow', 'webDropStaleAudio', 'stopWebVoice', 'wvWarmupRef', 'wvWarmedRef', 'window', 'wvMountedRef',
      effectSrc + '\nreturn null;')(
      (fn) => { cleanup = fn(); },
      webCardShowRef, genFn.ownsWebWeatherShow, genFn.bumpWebWeatherShow,
      () => { rec.drops += 1; }, () => {},
      { current: 0 }, { current: false },
      { setTimeout: () => 0, clearTimeout: () => {}, clearInterval: () => {} },
      { current: true }
    );
    cleanup();
  };
  return { speak, unmount, rec, webCardShowRef, fireTimers, timerMs };
}
const menu = { current: '' };
const cardA = makeCard(menu);
const cardB = makeCard(menu);
const pA1 = cardA.speak();   // A 领 g1
const pB1 = cardB.speak();   // B 领 g2，A 被顶掉
cardA.unmount();             // A 卸载：自己不持有效号，不翻号
const gw1 = { city: 'Shanghai', temp: 21, kind: 0 };
cardA.rec.pending[0].resolve(gw1);
await Promise.resolve();
await Promise.resolve();
cardA.fireTimers();
check('A 卸载后它的晚回预报不再更新城市', menu.current !== 'Shanghai' || cardA.rec.whisper.indexOf('Shanghai 晴') < 0);
cardB.rec.pending[0].resolve(gw1);
await Promise.resolve();
await Promise.resolve();
check('A 卸载后 B 的晚回预报仍更新城市', menu.current === 'Shanghai', menu.current);
check('B 的字幕照常弹出', cardB.rec.whisper.indexOf('Shanghai 晴') >= 0);
cardB.fireTimers();
check('B 在第 900ms 拿到播报机会', cardB.rec.voices === 1, `voices=${cardB.rec.voices}`);
// 第 899ms 被新展示号接管：那个 900ms 回调不能再开口（6.2sol 第十一批复核 4）
const cardE = makeCard(menu);
cardE.speak();
cardE.rec.pending[0].resolve({ city: 'Hangzhou', temp: 18, kind: 0 });
await Promise.resolve();
await Promise.resolve();
check('E 的预报已显示', cardE.rec.whisper.indexOf('Hangzhou 晴') >= 0);
genFn.bumpWebWeatherShow();
check('900 ms 播报窗口按 900 ms 排队', cardE.timerMs.includes(900), JSON.stringify(cardE.timerMs));
check('900 ms 前没有提前发声（撤号在定时器之前）', cardE.rec.voices === 0, String(cardE.rec.voices));
cardE.fireTimers();
check('被新展示号接管后，旧 900ms 回调不开口', cardE.rec.voices === 0, `voices=${cardE.rec.voices}`);
// 第二向：B 卸载后，两卡的在途回包都不再更新
const cardC = makeCard(menu);
const cardD = makeCard(menu);
const pC = cardC.speak();
const pD = cardD.speak();
const menuBefore = menu.current;
const whisperBefore = cardD.rec.whisper.length;
const whisperCBefore = cardC.rec.whisper.length;
cardD.unmount();             // D 自己持有效号：翻号并撤销资格
cardC.rec.pending[0].resolve({ city: 'Beijing', temp: 9, kind: 0 });
cardD.rec.pending[0].resolve({ city: 'Beijing', temp: 9, kind: 0 });
await Promise.all([pC, pD]);
cardC.fireTimers();
cardD.fireTimers();
check('卸载后两卡的晚回预报都不更新城市', menu.current === menuBefore, menu.current);
check('卸载后 C 的晚回预报不弹字幕', cardC.rec.whisper.length === whisperCBefore, String(cardC.rec.whisper.length));
check('卸载后 D 的晚回预报不弹字幕', cardD.rec.whisper.length === whisperBefore);
check('卸载后两卡的晚回预报都不再拿播报机会', cardC.rec.voices === 0 && cardD.rec.voices === 0,
  `${cardC.rec.voices}/${cardD.rec.voices}`);

}
dualCardChecks().then(() => {
  const failed = results.filter((r) => !r.ok);
  require('./_done.cjs')(results.length - failed.length, failed.length);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
});
