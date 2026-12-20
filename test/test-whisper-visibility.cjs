// 从真实调度器观察自动请求。虚拟时间，独立页面，用慢回执模拟模型。
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { startWhisperPoll, createWhisperViews } = require('../lib/host/whisper-poll.js');
const clock = mock.timers;
const flush = () => new Promise(resolve => setImmediate(resolve));
const pet = { id: 'main', display: 'web', whisperEnabled: true };
const config = { main: { pets: [pet], eventsRefreshSec: { whisper: 2 } } };
const calls = [];
const replies = [];
const pending = [];
let slow = false;
let pass = 0;

async function replayAfterCleanup(surface) {
  const views = createWhisperViews();
  const target = { ...pet, display: surface };
  const cfg = { main: { ...config.main, pets: [target] } };
  let count = 0;
  const stop = startWhisperPoll({}, () => cfg, { locked: () => false }, async () => { count++; }, views);
  const post = (seq, ids) => views.update(surface, JSON.stringify({ page: 'p1', seq, ids }));
  try {
    post(1, ['main']);
    clock.tick(2000);
    await flush();
    assert.equal(count, 1);
    if (surface === 'web') {
      post(2, []);
      clock.tick(240000);
    } else {
      views.clearDesktop();
    }
    assert.equal(views.visible(target), false);
    const accepted = post(1, ['main']);
    clock.tick(2000);
    await flush();
    assert.equal(count, 1, surface + ' 清理后重放旧上报不能再次请求模型');
    assert.equal(accepted, false);
    assert.equal(views.visible(target), false);
    if (surface === 'web') {
      assert.equal(post(2, ['main']), false, '与隐藏消息同序号也不能重新打开');
      assert.equal(views.visible(target), false);
      post(3, ['main']);
    } else {
      views.update('desktop', JSON.stringify({ page: 'new-helper', seq: 1, ids: ['main'] }));
    }
    clock.tick(1999);
    assert.equal(count, 1);
    clock.tick(1);
    assert.equal(count, 2, '恢复或新窗口须等满一周期');
    pass++;
  } finally {
    stop();
  }
}

function checkPageCapacity() {
  const views = createWhisperViews();
  const post = (surface, page, seq) => views.update(surface, JSON.stringify({ page, seq, ids: ['main'] }));
  for (let i = 0; i < 256; i++) assert.equal(post('web', String(i), 2), true);
  assert.equal(post('web', 'extra', 1), false, '保留在线页数量限制');
  clock.tick(45000);
  assert.equal(post('web', '0', 1), false);
  assert.equal(post('desktop', '0', 1), true, '跨端同名页面各自计序');
  for (let i = 1; i < 256; i++) assert.equal(post('web', 'new-' + i, 1), true, '历史序号不占在线名额');
  views.clearDesktop();
  assert.equal(views.visible(pet), true, '桌面退出不清网页');
  assert.equal(post('web', '255', 2), false, '历史满后仍保护最近退出的页面');
  assert.equal(post('web', '255', 3), true);
  views.dispose();
  pass++;
}

// 休眠期间宿主定时器也停走。唤醒时，旧定时器回调和页面续报可能以任意顺序到达。
function checkWake(heartbeatFirst) {
  const views = createWhisperViews();
  let count = 0;
  const stop = startWhisperPoll({}, () => config, { locked: () => false }, () => { count++; }, views);
  const report = seq => views.update('web', JSON.stringify({ page: 'sleep', seq, ids: ['main'] }));
  try {
    report(1);
    clock.setTime(Date.now() + 3600000);
    if (!heartbeatFirst) clock.tick(0);
    assert.equal(views.visible(pet), false);
    report(2);
    clock.tick(1999);
    assert.equal(count, 0, '休眠期间的周期不补发');
    clock.tick(1);
    assert.equal(count, 1, '唤醒后重新可见满一周期只生成一次');
    pass++;
  } finally {
    stop();
  }
}

// 用实际桌面共享段上报给真实调度器。最小化时 Chromium 仍可能保持 document.hidden=false。
function checkNativeWindow() {
  const helper = require('node:path').join(__dirname, '../runtime/electron-helper/shared-core.js');
  const document = new EventTarget(), window = new EventTarget(), nativeWindow = new EventTarget();
  const intervals = new Set(), reports = [];
  const views = createWhisperViews();
  const target = { ...pet, display: 'desktop' };
  const config = { main: { pets: [target], eventsRefreshSec: { whisper: 2 } } };
  let calls = 0;
  const stop = startWhisperPoll({}, () => config, { locked: () => false }, () => { calls++; }, views);
  const watch = require('node:vm').runInNewContext(
    require('node:fs').readFileSync(helper, 'utf8') + '\nPetShared.watchWhisperView;', {
      document, window, navigator: {}, AbortSignal,
      setInterval(fn, ms) { assert.equal(ms, 15000); intervals.add(fn); return fn; },
      clearInterval(fn) { intervals.delete(fn); },
      fetch(url, { body }) {
        reports.push(JSON.parse(body));
        assert(views.update('desktop', body));
        return Promise.resolve();
      },
    });
  function hide(surface, hidden) {
    surface.hidden = hidden;
    surface.dispatchEvent(new Event('visibilitychange'));
  }
  document.hidden = false;
  nativeWindow.hidden = true;
  const cancel = watch('/whisper-view', [target.id], nativeWindow);
  try {
    clock.tick(5000);
    assert.equal(calls, 0);
    assert.equal(intervals.size, 0);
    hide(nativeWindow, false);
    assert.equal(intervals.size, 1);
    const heartbeat = [...intervals][0];
    clock.tick(1999);
    hide(nativeWindow, true);
    assert.equal(intervals.size, 0);
    heartbeat();
    window.dispatchEvent(new Event('pageshow'));
    assert.deepEqual(reports.at(-1).ids, [], '迟到心跳或页面恢复不能覆盖原生隐藏');
    clock.tick(20000);
    assert.equal(calls, 0);
    pass++;

    hide(document, true);
    hide(nativeWindow, false);
    assert.equal(views.visible(target), false);
    hide(document, false);
    clock.tick(1999);
    assert.equal(calls, 0);
    clock.tick(1);
    assert.equal(calls, 1, '原生窗口与页面同时恢复后等待完整周期');
    document.dispatchEvent(new Event('freeze'));
    hide(nativeWindow, true);
    hide(nativeWindow, false);
    assert.equal(intervals.size, 0);
    document.dispatchEvent(new Event('resume'));
    assert.equal(intervals.size, 1);
    assert(reports.every((r, i) => r.seq === i + 1 && r.page === reports[0].page));
    pass++;

    cancel();
    const n = reports.length;
    hide(nativeWindow, true);
    hide(nativeWindow, false);
    window.dispatchEvent(new Event('pageshow'));
    assert.equal(reports.length, n, '卸载时撤销全部可见性监听');
    assert.equal(intervals.size, 0);
    assert.equal(views.visible(target), false);
    pass++;
  } finally { stop(); }
}

async function run() {
  checkNativeWindow();
  checkWake(true);
  checkWake(false);
  await replayAfterCleanup('web');
  await replayAfterCleanup('desktop');
  checkPageCapacity();
  const views = createWhisperViews();
  const send = (page, seq, ids, surface = 'web') =>
    views.update(surface, JSON.stringify({ page, seq, ids }));
  const stop = startWhisperPoll({}, () => config, { locked: () => false }, async (id, current) => {
    calls.push(id);
    if (slow) await new Promise((resolve, reject) => pending.push({ resolve, reject }));
    if (current()) replies.push(id);
  }, views);
  async function tick(ms = 2000) { clock.tick(ms); await flush(); }
  await tick();
  assert.equal(calls.length, 0, '无页面时不可自动生成');
  send('a', 1, ['main']);
  await tick(1999);
  assert.equal(calls.length, 0);
  await tick(1);
  assert.deepEqual(replies, ['main']);
  send('b', 1, ['main']);
  send('a', 2, []);
  await tick();
  assert.equal(calls.length, 2, '仍有另一页显示');
  send('b', 2, []);
  send('a', 1, ['main']);
  await tick(8000);
  assert.equal(calls.length, 2, '最后一页关闭，迟到的旧上报不能复活');
  send('b', 3, ['main']);
  await tick(1999);
  assert.equal(calls.length, 2);
  await tick(1);
  assert.equal(calls.length, 3);
  pass++;

  pet.display = 'none';
  views.refresh();
  await tick();
  assert.equal(calls.length, 3);
  pet.display = 'desktop';
  views.refresh();
  await tick();
  assert.equal(calls.length, 3, '网页上报不能替代桌面');
  send('helper', 1, ['main'], 'desktop');
  await tick();
  assert.equal(calls.length, 4);
  pet.display = 'both';
  views.refresh();
  await tick();
  assert.equal(calls.length, 5, '两端共用一个周期');
  send('b', 4, []);
  await tick();
  assert.equal(calls.length, 6, '网页隐藏不影响桌面');
  views.clearDesktop();
  await tick();
  assert.equal(calls.length, 6);
  send('c', 1, ['main']);
  await tick(61000);
  assert.equal(calls.length, 6, '过期页面不能产生补发');
  pass++;

  config.main.eventsRefreshSec.whisper = 240;
  send('c', 2, ['main']);
  for (let i = 1; i <= 15; i++) {
    await tick(15000);
    send('c', 2 + i, ['main']);
  }
  await tick(14999);
  assert.equal(calls.length, 6);
  await tick(1);
  assert.equal(calls.length, 7, '续期不应重置默认的 240 秒间隔');
  await tick(240000);
  assert.equal(calls.length, 7, '无续期时即使下一个周期到期，也不发起请求');
  pass++;

  config.main.eventsRefreshSec.whisper = 2;
  const start = calls.length;
  slow = true;
  const other = { ...pet, id: 'other' };
  config.main.pets.push(other);
  send('d', 1, ['main', 'other']);
  await tick();
  await tick();
  assert.deepEqual(calls.slice(start), ['main', 'other'], '每宠最多一个未完成请求');
  pending.shift().resolve();
  pending.shift().reject(new Error('mock timeout'));
  await flush();
  await tick();
  assert.deepEqual(calls.slice(start + 2), ['main', 'other'], '成功和失败都释放占用');
  send('d', 2, ['other']);
  send('d', 3, ['main', 'other']);
  other.whisperEnabled = false;
  const count = replies.length;
  pending.splice(0).forEach(p => p.resolve());
  await flush();
  assert.equal(replies.length, count, '曾隐藏或已关闭，旧回复作废');
  await tick();
  assert.equal(calls.length, start + 5);
  stop();
  pending.shift().resolve();
  await tick(60000);
  assert.equal(replies.length, count, '卸载后旧回复作废');
  assert.equal(calls.length, start + 5);
  pass++;
}

clock.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
run().finally(() => clock.reset()).then(() => require('./_done.cjs')(pass, 0)).catch(e => {
  console.error(e);
  process.exitCode = 1;
});
