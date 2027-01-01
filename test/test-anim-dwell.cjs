// 动作切换。两端运行实际换源、计时、播完与卸载逻辑，只替换视频和环境。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setImmediate: settle } = require('node:timers/promises');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const web = read('lib/client.js');
const sprite = read('runtime/electron-helper/sprite.js');
const voice = read('runtime/electron-helper/voice/voice.js');
const events = read('runtime/electron-helper/events.js');
const noop = () => {};
function between(src, start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a);
  assert(a >= 0 && b > a, '找不到 ' + start);
  return src.slice(a, b);
}

function video() {
  const el = new EventTarget();
  const classes = new Set();
  return Object.assign(el, {
    style: {}, loop: false, readyState: 0, currentTime: 1, plays: 0, load: noop,
    paused: true, isConnected: true, pause() { el.paused = true; },
    classList: { add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k) },
    async ready() { await settle(); el.dispatchEvent(new Event('loadeddata')); await settle(); },
    end() { el.onended({ currentTarget: el }); },
    async play() { el.plays++; el.paused = false; },
  });
}

function desktop({ window, a, b, animations, next, reportPlayback, ms }) {
  const Sprite = new Function('navigator', 'window', 'S', sprite + '\nreturn PetSprite;')({}, window, { isEventAnim: () => false });
  new Function('PetSprite', 'S', between(events, 'PetSprite.prototype.onWorkTick =', 'PetSprite.prototype.onBalanceTick ='))(
    Sprite, { poolIncludes: () => true });
  const s = Object.assign(Object.create(Sprite.prototype), {
    videoA: a, videoB: b, front: 0, gen: 0, animations, pet: { workStatusEnabled: true }, playIdle: next, reportPlayback, renderBubble: noop,
    dragState: {}, workTimer: null, ac: new AbortController(), el: { remove: noop }, inputRegionElements: new Set(),
    inputRegionMutation: { disconnect: noop }, inputRegionResize: { disconnect: noop }, bubbleResize: { disconnect: noop },
    stopMove: noop, stopSquash: noop, stopDragFollow: noop, stopThrow: noop, closeMenu: noop,
  });
  const settings = between(voice, 'function writeAnimInterval(ms)', '\n  }') + '\n  }';
  window.__columbinaVoice = new Function('getSprite', 'localStorage', 'ANIM_INTERVAL_KEY', 'animIntervalMs',
    settings + '\nreturn {animInterval: n => n === undefined ? animIntervalMs : writeAnimInterval(n)};')(
      () => s, { setItem: noop }, 'interval', ms);
  return {
    sprite: s, startIdle: name => s.playIdleOnce(name),
    start: (name, id) => s.playOnce(name, id), loop: () => s.switchTo('idle', false),
    setMs: window.__columbinaVoice.animInterval, dispose: () => s.dispose(), idle: () => s.onWorkTick(null, 1),
  };
}

function browser({ window, a, b, animations, next, reportPlayback, ms }) {
  const ref = current => ({ current });
  const deps = {
    window, document: new EventTarget(), reportPlayback, videoARef: ref(a), videoBRef: ref(b), frontRef: ref(0),
    cfg: { workStatusEnabled: true }, petAnims: animations, pickNext: next, isEventAnim: () => false, thumbExt: () => '.webm',
    fetch: (...args) => deps.request(...args), request: async () => ({ ok: true, blob: noop }), URL: { createObjectURL: () => 'blob:test', revokeObjectURL: noop },
    animDwellRef: ref(ms), dwellRef: ref(null), pendingRef: ref(null), firstFrameRetryRef: ref(null),
    blobUrlRef: ref({}), pendingSquashRef: ref(false), pendingMoveRef: ref(null), facingRef: ref('left'),
    cueUrlRef: ref(null), playingPlaybackRef: ref(null), dragRef: ref({}), frozenRef: ref(false),
    animRef: ref('idle'), workStatusRef: ref(null), subtitleOwnerRef: ref(null),
    prevWorkTickRef: ref(0), prevWorkStateRef: ref('working'), workBubbleTimerRef: ref(null),
    poolIncludes: () => true, setWorkText: noop, setWorkBubbleOn: noop,
    writeWebAnimDwell: noop, clearWhisperSubtitleOverlay: noop,
    registerPose: () => noop, registerProgress: () => noop, stopThrow: noop, stopMove: noop, stopDragFollow: noop, stopSquash: noop,
  };
  const body = [
    between(web, 'const animationUrl = next =>', '\n\t\tuseEffect('),
    between(web, 'const stopDwell =', 'const moveRef ='),
    'const dispose = (() => {', between(web, 'const unregisterPose = registerPose(', '\n\t\t}, []);'), '})();',
    'function setMs(value) { const leaf$1 = { action: "web-anim-interval", value };',
    between(web, 'if (leaf$1.action === "web-anim-interval")', 'if (leaf$1.action === "web-line")'), '}',
    'function idle(workStatus = null, workStatusTick = 1) {',
    between(web, 'if (!cfg.workStatusEnabled) return;', 'const pool = petAnims.events?.workStatus;'), '}',
    'return {idle,start:(name,id=null)=>switchTo(name,true,id),loop:()=>switchTo("idle",false,null),setMs,dispose};',
  ];
  return { deps, ...new Function(...Object.keys(deps), body.join('\n'))(...Object.values(deps)) };
}

function fixture(build, ms = 2000) {
  const timers = new Map();
  const window = {
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  const h = {
    window, timers, a: video(), b: video(), ms, animations: { idle: [], turn: [], clicks: [], drag: [] },
    reports: [], changes: 0, next: () => h.changes++, reportPlayback: (id, state) => h.reports.push(id + ':' + state),
    waits: (duration = ms) => [...timers].filter(([, delay]) => delay === duration).map(([fn]) => fn),
  };
  return Object.assign(h, build(h));
}

const cases = [];
function check(name, fn) { cases.push({ name, fn }); }

for (const [side, build] of [['桌面', desktop], ['网页', browser]]) {
  check(side + ' 素材就绪后才开始计时，解除循环不提前上报结束', async () => {
    const h = fixture(build);
    h.start('first', 'request');
    await settle();
    assert.equal(h.waits().length, 0);
    await h.b.ready();
    assert.deepEqual([h.a.loop, h.b.loop, h.waits().length], [false, true, 1]);
    h.waits()[0]();
    assert.deepEqual([h.b.loop, h.b.plays, h.b.currentTime, h.changes], [false, 1, 1, 0]);
    assert.deepEqual(h.reports, ['request:playing']);
    h.b.end();
    assert.deepEqual([h.changes, h.reports], [1, ['request:playing', 'request:ended']]);
  });
  check(side + ' 换源取消旧计时，即使旧回调迟到也不影响新动作', async () => {
    const h = fixture(build);
    h.start('first'); await h.b.ready();
    const old = h.waits()[0];
    h.start('second');
    assert(!h.b.loop && !h.timers.has(old));
    await h.a.ready(); old();
    assert(h.a.loop && h.waits().length === 1);
    h.dispose();
    assert(!h.a.loop && !h.waits().length);
  });
  check(side + ' 卸载后晚到的就绪事件不启动播放', async () => {
    const h = fixture(build);
    h.start('slow'); h.dispose(); await h.b.ready();
    assert.equal(h.b.plays, 0);
  });
  check(side + ' A 片尾不能顶掉加载中的 B，同一目标再点也要等就绪才回报', async () => {
    const h = fixture(build);
    h.start('A', 'a'); await h.b.ready();
    h.start('B', 'b');
    h.b.end();
    assert.deepEqual([h.changes, h.reports], [0, ['a:playing', 'a:ended']]);
    h.start('B', 'c');
    assert.equal(h.reports.length, 2);
    await h.a.ready();
    assert.deepEqual([h.a.plays, h.a.loop, h.reports.at(-1)], [1, true, 'c:playing']);
    h.waits()[0](); h.a.end();
    assert.deepEqual([h.changes, h.reports.at(-1)], [1, 'c:ended']);
  });
  check(side + ' 旧片已结束且新片解码失败，恢复一次自动播放，忽略迟到的就绪', async () => {
    const h = fixture(build);
    h.start('A'); await h.b.ready();
    h.start('B', 'b'); h.b.end();
    await settle();
    assert.equal(h.changes, 0);
    h.a.onerror();
    await h.a.ready();
    assert.deepEqual([h.changes, h.a.plays, h.reports], [1, 0, ['b:failed']]);
  });
  check(side + ' B 被 C 取代，B 的迟到超时不能影响 C。只有 C 失败才接回自动播放', async () => {
    const h = fixture(build);
    h.start('A'); await h.b.ready();
    h.start('B', 'b'); h.b.end();
    const late = h.waits(10000)[0];
    h.start('C', 'c'); late();
    assert.deepEqual([h.changes, h.reports, h.waits(10000).length], [0, ['b:cancelled'], 1]);
    h.waits(10000)[0]();
    await h.a.ready();
    assert.deepEqual([h.changes, h.reports, h.a.plays], [1, ['b:cancelled', 'c:failed'], 0]);
  });
  check(side + ' 切换间隔 2 秒改为 5 秒，当前这遍播完，新时长从下一段生效', async () => {
    const h = fixture(build);
    h.start('A'); await h.b.ready(); h.setMs(5000);
    assert(!h.b.loop && !h.waits().length && !h.waits(5000).length);
    h.b.end();
    assert.equal(h.changes, 1);
    h.start('B'); await h.a.ready();
    assert(h.a.loop && h.waits(5000).length === 1);
  });
  check(side + ' 原生循环失效时重播，改为立即切换后最后一遍才回报结束', async () => {
    const h = fixture(build);
    h.start('first', 'a'); await h.b.ready(); h.b.loop = false;
    h.b.end();
    assert.deepEqual([h.b.currentTime, h.b.plays, h.changes, h.reports], [0, 2, 0, ['a:playing']]);
    h.setMs(0);
    assert.equal(h.waits().length, 0);
    h.b.end();
    assert.deepEqual([h.changes, h.reports], [1, ['a:playing', 'a:ended']]);
  });
  check(side + ' 工作结束后播完当前一遍即回待机，不再重播至间隔到期', async () => {
    const h = fixture(build, 60000);
    h.start('working'); await h.b.ready();
    assert(h.b.loop);
    h.idle();
    h.b.end();
    assert.deepEqual([h.changes, h.b.plays, h.waits().length], [1, 1, 0]);
  });
  check(side + ' 零间隔播一次，常驻循环不受切换间隔限制', async () => {
    const h = fixture(build, 0);
    h.start('first'); await h.b.ready();
    assert(!h.b.loop && !h.waits().length);
    h.b.end();
    assert.equal(h.changes, 1);
    const loop = fixture(build);
    loop.loop(); await loop.b.ready();
    assert(loop.b.loop && !loop.b.onended && !loop.waits().length);
  });
}
check('桌面 缓存命中时即使同步翻到前台，也只给新前台挂循环', () => {
  const h = fixture(desktop);
  h.b.readyState = 3;
  h.start('cached');
  assert.deepEqual([h.a.loop, h.b.loop, h.b.plays], [false, true, 1]);
});

// 复用浏览器的双层视频和真实换源逻辑，网络、可见性和时钟由本用例控制。
function coldCard() {
  const h = fixture(browser, 0);
  const attempts = [];
  h.deps.request = (url, { signal }) => new Promise((resolve, reject) => {
    attempts.push({ url, signal, reject, send: (ok = true) => resolve({ ok, status: ok ? 200 : 503, blob: noop }) });
  });
  return Object.assign(h, {
    attempts,
    visibility(hidden) {
      h.deps.document.hidden = hidden;
      h.deps.document.dispatchEvent(new Event('visibilitychange'));
    },
    tick(ms) {
      const list = h.waits(ms);
      assert.equal(list.length, 1, '缺少唯一的 ' + ms + 'ms 定时器');
      h.timers.delete(list[0]);
      list[0]();
      return list[0];
    },
  });
}

check('网页 首段单次断网后原卡自动出画面，成功即停止', async () => {
  const h = coldCard();
  h.start('月');
  h.attempts[0].reject(new Error('offline')); await settle();
  assert.equal(h.attempts.length, 1);
  const late = h.tick(500);
  assert.equal(h.attempts[1].url, h.attempts[0].url);
  h.attempts[1].send(); await h.b.ready(); late();
  assert(h.b.classList.contains('is-front') && !h.b.paused);
  assert.deepEqual([h.b.plays, h.attempts.length, h.timers.size, h.reports], [1, 2, 0, []]);
  h.dispose();
});

check('网页 首段持续 HTTP 失败最多三次，不因可见性变化重开预算', async () => {
  const h = coldCard();
  h.start('idle');
  for (const delay of [500, 1500, null]) {
    h.attempts.at(-1).send(false); await settle();
    if (delay) h.tick(delay);
  }
  h.visibility(true); h.visibility(false);
  assert.deepEqual([h.attempts.length, h.timers.size, h.deps.pendingRef.current], [3, 0, null]);
  h.dispose();
});

check('网页 首段相同目标重跑保留两次等待，耗尽后不重开，换目标可重试', async () => {
  const h = coldCard();
  h.start('A');
  for (const delay of [500, 1500]) {
    h.attempts.at(-1).send(false); await settle();
    const wait = h.waits(delay)[0];
    const count = h.attempts.length;
    h.start('A');
    assert.equal(h.attempts.length, count);
    assert.equal(h.tick(delay), wait);
  }
  h.attempts[2].send(false); await settle();
  h.start('A'); h.start('A');
  assert.deepEqual([h.attempts.length, h.timers.size, h.deps.pendingRef.current], [3, 0, null]);
  h.start('B'); h.attempts[3].send(false); await settle();
  h.tick(500); h.attempts[4].send(); await h.b.ready();
  h.start('B');
  assert.deepEqual([h.attempts.length, h.b.plays], [6, 1]);
  h.dispose();
});

check('网页 首段等待或耗尽时同名点播立即接管，不丢回执、不续旧重试', async () => {
  for (const exhausted of [false, true]) {
    const h = coldCard();
    h.start('A');
    h.attempts[0].send(false); await settle();
    const stale = h.waits(500)[0];
    if (exhausted) {
      h.tick(500); h.attempts[1].send(false); await settle();
      h.tick(1500); h.attempts[2].send(false); await settle();
    }
    const count = h.attempts.length;
    h.start('A', 'request');
    h.start('A'); // 同目标的普通换源不得抢走尚未完成的点播
    stale();
    assert.equal(h.attempts.length, count + 1);
    h.attempts.at(-1).send(exhausted);
    if (exhausted) { await h.b.ready(); h.b.end(); } else await settle();
    assert.deepEqual(h.reports, exhausted ? ['request:playing', 'request:ended'] : ['request:failed']);
    assert.equal(h.timers.size, 0);
    h.dispose();
  }
});

check('网页 隐藏中同目标重跑不破坏等待，直接地址和重新挂载可接管', async () => {
  const h = coldCard();
  h.start('A'); h.attempts[0].send(false); await settle();
  h.visibility(true); h.tick(500); h.start('A');
  assert.equal(h.attempts.length, 1);
  h.visibility(false); h.attempts[1].send(false); await settle();
  h.deps.cueUrlRef.current = '/local/cue';
  h.start('A');
  assert.equal(h.attempts[2].url, '/local/cue');
  h.attempts[2].send(false); await settle();
  assert.equal(h.timers.size, 0);
  h.start('A'); h.attempts[3].send(false); await settle();
  h.dispose();
  h.start('A');
  assert.equal(h.attempts.length, 5);
  h.dispose();
});

check('网页 等待时隐藏不发请求，恢复可见两次通知只继续一次，卸载取消等待', async () => {
  const h = coldCard();
  h.start('A');
  h.attempts[0].send(); await settle(); h.b.onerror();
  h.visibility(true); h.tick(500); h.visibility(true);
  assert.equal(h.attempts.length, 1);
  h.visibility(false); h.visibility(false);
  assert.equal(h.attempts.length, 2);
  h.visibility(true); h.attempts[1].send(false); await settle();
  h.tick(1500); h.dispose(); h.visibility(false);
  assert.deepEqual([h.attempts.length, h.timers.size, h.deps.pendingRef.current], [2, 0, null]);
});

check('网页 10 秒首段超时的迟到响应不能换源，新形象接管重试和回调', async () => {
  const h = coldCard();
  h.start('old'); h.tick(10000);
  assert(h.attempts[0].signal.aborted);
  const stale = h.waits(500)[0]; assert(stale);
  h.start('new');
  assert(!h.timers.has(stale)); stale();
  h.attempts[0].send(); await h.b.ready();
  assert.equal(h.b.plays, 0);
  h.attempts[1].send(); await h.b.ready();
  assert(h.attempts[1].url.includes('/new.'));
  assert.deepEqual([h.attempts.length, h.b.plays, h.timers.size], [2, 1, 0]);
  h.dispose();
});

check('网页 四卡分别恢复，卸载、换源与迟到的旧定时器互不干扰', async () => {
  const cards = Array.from({ length: 4 }, coldCard);
  for (const h of cards) { h.start('A'); h.attempts[0].send(false); }
  await settle();
  const detached = cards[0].waits(500)[0]; assert(detached);
  cards[0].dispose(); assert.equal(cards[0].timers.size, 0); detached();
  cards[1].visibility(true); cards[1].tick(500); cards[1].start('B'); cards[1].visibility(false);
  cards[2].tick(500); cards[3].tick(500);
  for (const h of cards.slice(1)) { h.attempts[1].send(); await h.b.ready(); }
  assert.deepEqual(cards.map(h => [h.attempts.length, h.b.plays]), [[1, 0], [2, 1], [2, 1], [2, 1]]);
  assert(cards[1].attempts[1].url.includes('/B.'));
  cards.slice(1).forEach(h => h.dispose());
});

check('网页 首段点播、直接地址和已有画面的后续换源失败不走首帧重试', async () => {
  const h = coldCard();
  h.start('A'); h.start('A', 'request');
  h.attempts[0].send(false); await settle();
  assert.deepEqual([h.reports, h.timers.size], [['request:failed'], 0]);
  h.deps.cueUrlRef.current = '/local/cue';
  h.start('url'); h.attempts[1].send(false); await settle();
  assert.equal(h.timers.size, 0);
  h.start('B'); h.attempts[2].send(); await h.b.ready();
  h.start('C'); h.attempts[3].send(false); await settle();
  assert.deepEqual([h.attempts.length, h.timers.size, h.b.plays, h.reports], [4, 0, 1, ['request:failed']]);
  h.dispose();
});


function desktopPower() {
  const h = fixture(desktop, 0);
  const listeners = new Map(), nativeWindow = { hidden: false };
  const doc = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  let now = 0, scheduled = 0;
  const sync = new Function('document', 'nativeWindow', 'getSprite', 'performance', 'setTimeout', 'clearTimeout',
    'let powerPref = false, powerPaused = null, powerHold = false, powerTimer = null, powerDue = 0;\n' +
    between(voice, 'function idleVideo()', 'function clampInterval(') +
    'return { enable(value) { powerPref = value; syncPowerMode(); }, visibility: syncIdleVisibility };')(
      doc, nativeWindow, () => h.sprite, { now: () => now },
      (fn, delay) => { scheduled++; return h.window.setTimeout(fn, delay); }, h.window.clearTimeout);
  return Object.assign(h, sync, {
    listeners, scheduled: () => scheduled,
    emit: (type, target) => listeners.get(type)?.({ target }),
    hide(value) { nativeWindow.hidden = value; sync.visibility(); },
    advance(ms) { now += ms; },
    tick(ms, elapsed = ms) {
      now += elapsed;
      const [fn] = h.waits(ms);
      assert(fn, '缺少等待 ' + ms + ' ms 的定时器');
      h.timers.delete(fn);
      fn();
    },
  });
}
check('桌面 高频移动只更新省电截止时间，最后一次操作满 30 秒才定格', async () => {
  const h = desktopPower();
  h.startIdle('walk'); await h.b.ready();
  h.enable(true);
  h.advance(12000);
  for (let i = 0; i < 100; i++) h.emit('mousemove');
  assert.equal(h.scheduled(), 1);
  h.tick(30000, 18000);
  assert(!h.b.paused);
  h.tick(12000);
  assert(h.b.paused);
  h.emit('mousedown');
  assert(!h.b.paused && h.a.paused);
  h.enable(false);
  assert.deepEqual([h.listeners.size, h.timers.size], [0, 0]);
  h.dispose();
});
check('桌面 待机时同名点播沿用加载，正常播完，回到自动待机才暂停', async () => {
  const h = desktopPower();
  h.startIdle('A'); await h.b.ready();
  h.enable(true); h.tick(30000);
  assert(h.b.paused);
  h.startIdle('B'); h.start('B', 'user'); await h.a.ready();
  h.emit('playing', h.a);
  assert(!h.a.paused);
  h.a.end();
  assert.deepEqual(h.reports, ['user:playing', 'user:ended']);
  h.startIdle('C'); await h.b.ready();
  h.emit('playing', h.b);
  assert(h.b.paused);
  h.enable(false);
  assert(!h.b.paused && h.a.paused);
  h.dispose();
});
check('桌面 隐藏暂停待机，显示时不解冻、不复播旧层或已卸载的视频', async () => {
  const h = desktopPower();
  h.startIdle('A'); await h.b.ready();
  h.enable(false); h.hide(true);
  assert(h.b.paused);
  h.hide(false);
  assert(!h.b.paused && h.a.paused);
  h.hide(true);
  h.sprite.frozen = true;
  h.hide(false);
  assert(h.b.paused);
  h.sprite.frozen = false;
  h.startIdle('B'); await h.a.ready();
  h.hide(true);
  h.a.isConnected = false;
  h.hide(false);
  assert(h.a.paused && h.b.paused);
  h.dispose();
});

(async () => {
  let fail = 0;
  for (const { name, fn } of cases) {
    try { await fn(); }
    catch (error) { fail++; console.error('FAIL ' + name, error); }
    await settle(); // 结算播放和加载回调再进入下一组
  }
  require('./_done.cjs')(cases.length - fail, fail);
  if (fail) process.exitCode = 1;
})();
