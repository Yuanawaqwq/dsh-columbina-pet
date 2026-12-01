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
  '\nreturn { showWhisperSubtitle, hideWhisperSubtitle, extendWhisperSubtitle, clearWhisperSubtitleOverlay };')(doc, win);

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

const failed = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - failed.length, failed.length);

console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
