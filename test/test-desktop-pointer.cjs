'use strict';
const assert = require('node:assert/strict');
const { loadHelper } = require('./_fixtures/electron-helper-harness.cjs');
const {
  pointerZone, decideWindowIgnore, POINTER_POLL_MS, OFF_BODY_RELEASE_MS,
} = require('../runtime/electron-helper/pointer-target.js');
const deadline = require('./_deadline.cjs');
deadline.arm(15000, 'desktop-pointer');
let pass = 0, fail = 0;

function geometry() {
  assert.equal(POINTER_POLL_MS, 60);
  assert.equal(OFF_BODY_RELEASE_MS, 400);
  // 640 宽的舞台，水平余量 80，顶部余量 100，脚底垫高 30。身体边界手算后再缩放。
  for (const s of [1, 1.25, 1.5, 1.75]) {
    const b = { x: -800 * s, y: -300 * s, width: 800 * s, height: 600 * s };
    const m = { l: 80 * s, t: 100 * s };
    for (const [x, y, expected] of [
      [-520, -120, 'body'], [-280, 165, 'body'], [-521, 20, 'margin'], [-279, 20, 'margin'],
      [-400, -121, 'margin'], [-400, 166, 'margin'], [-800, -300, 'margin'], [-1, 299, 'margin'],
      [-801, 0, 'outside'], [0, 0, 'outside'], [-10, -301, 'outside'], [-10, 300, 'outside'],
    ]) {
      const p = { x: x * s, y: y * s };
      assert.equal(pointerZone(b, p, m), expected);
      for (const old of [false, true]) for (const ms of [399, 400, 401]) {
        const want = expected === 'margin' ? old || ms >= 400 : expected === 'outside';
        assert.equal(decideWindowIgnore(b, p, old, false, ms, undefined, m), want);
        assert.equal(decideWindowIgnore(b, p, old, false, ms, undefined, m, expected), want);
      }
    }
  }
}

function busy() {
  const b = { x: -320, y: -80, width: 640, height: 520 };
  const controls = { dragging: false, rects: [{ x: 10, y: 20, width: 20, height: 30 }] };
  for (const [x, y, ignore] of [[-310, -60, false], [-291, -31, false], [-290, -31, true],
    [-291, -30, true], [0, 180, false], [900, 100, true]]) {
    const p = { x, y };
    assert.equal(decideWindowIgnore(b, p, false, true, 401, controls), ignore);
    assert.equal(decideWindowIgnore(b, p, false, true, 401, controls, undefined, pointerZone(b, p)), ignore);
  }
  assert.equal(decideWindowIgnore(null, null, true, true), false);
  assert.equal(decideWindowIgnore(null, null, true, true, 0, { dragging: true }), false);
}

function singleZone() {
  // 当同一轮已判过身体区域，不再读取边距。拖拽与命中控件时仍应直接短路。
  const margins = { get l() { throw new Error('repeated hit test'); } };
  const b = { x: 0, y: 0, width: 640, height: 480 };
  const p = { x: 1, y: 1 };
  const input = { rects: [{ x: 0, y: 0, width: 20, height: 20 }] };
  assert.equal(decideWindowIgnore(b, p, true, true, 0, input, margins), false);
  assert.equal(decideWindowIgnore(b, p, false, false, 0, null, margins, 'margin'), false);
  assert.equal(decideWindowIgnore(b, p, true, true, 0, { rects: [] }, margins, 'margin'), true);
}

async function scenario(name, n, run) {
  const pets = Array.from({ length: n }, (_, i) => ({ id: 'ABCD'[i], index: i, size: 320 }));
  let h;
  try {
    if (n) h = await loadHelper({ pets, connected: true });
    run(h, h?.pets(), (ms = 60) => {
      h.clock.push(ms);
      assert.deepEqual(h.clock.errors, []);
    });
    console.log('PASS ' + name);
    pass++;
  } catch (e) {
    console.error('FAIL ' + name, e);
    fail++;
  } finally {
    h?.cleanup();
  }
}

function immediate(h, { A }, tick) {
  A.showInactive();
  h.cursor = { x: 320, y: 250 };
  const flips = [];
  const original = A.setIgnoreMouseEvents.bind(A);
  A.setIgnoreMouseEvents = (ignore, opts) => { flips.push(ignore); original(ignore, opts); };
  tick(180);
  assert.deepEqual(flips, [false]);
  // 光标静止、窗口移走，也必须重新判定。
  A.contentBounds.x = 800;
  tick(120);
  assert.deepEqual(flips, [false, true]);
  h.emit('pet:input-busy', A, true);
  h.emit('pet:input-regions', A, { dragging: false, rects: [{ x: 0, y: 0, width: 20, height: 20 }] });
  h.cursor = { x: 819, y: 0 };
  h.emit('pet:set-interactive', A, true);
  assert.equal(A.ignoreMouse, false);
  h.cursor.x++;
  h.emit('pet:set-interactive', A, true);
  assert.equal(A.ignoreMouse, true);
  h.emit('pet:input-regions', A, { dragging: true, rects: [] });
  h.cursor = { x: -800, y: -900 };
  tick();
  assert.equal(A.ignoreMouse, false);
  h.emit('pet:input-busy', A, false);
  tick();
  assert.equal(A.ignoreMouse, true);
}

const active = h => h.clock.pending(t => t.interval === 60).length;

function counts(h, wins, tick) {
  let reads = 0;
  const visited = new Map();
  h.screen.getCursorScreenPoint = () => { reads++; return { x: 0, y: 0 }; };
  const list = Object.values(wins);
  for (const w of list) {
    const get = w.getBounds.bind(w);
    w.getBounds = () => { visited.set(w, (visited.get(w) || 0) + 1); return get(); };
  }
  for (const n of [0, 1, 2, 4, 1, 0]) {
    list.forEach((w, i) => { if (i < n) w.showInactive(); else w.hide(); });
    reads = 0;
    visited.clear();
    tick(6000);
    assert.equal(reads, n ? 100 : 0, n + ' visible');
    assert.equal(active(h), n ? 1 : 0);
    list.forEach((w, i) => assert.equal(visited.get(w) || 0, i < n ? 100 : 0));
  }
}

function visibility(h, { A, B }, tick) {
  h.cursor = { x: 0, y: 0 };
  h.emit('pet:set-interactive', A, true);
  h.emit('pet:set-interactive', B, true);
  A.emit('ready-to-show');
  tick(59);
  B.emit('ready-to-show');
  tick(301);
  assert.equal(A.ignoreMouse, false);
  B.showInactive();
  A.webContents.emit('did-finish-load');
  tick();
  assert.equal(A.ignoreMouse, true);
  assert.equal(B.ignoreMouse, false, 'B 只显示了 361 ms，不能提前穿透');
  tick();
  assert.equal(B.ignoreMouse, true);
  h.cursor = { x: 320, y: 250 };
  tick();
  assert.equal(B.ignoreMouse, false);
  h.cursor = { x: 0, y: 0 };
  tick(360);
  B.minimized = true;
  B.emit('minimize');
  A.hide();
  assert.equal(active(h), 0);
  tick(900);
  B.minimized = false;
  B.emit('restore');
  tick(360);
  assert.equal(B.ignoreMouse, false);
  tick();
  assert.equal(B.ignoreMouse, true);
  assert.deepEqual(B.receive('pet:window-visible'), [true, true, false, true]);
  B.failSend = channel => channel === 'pet:window-visible';
  B.hide();
  assert.equal(active(h), 0);
}

function failure(h, { A, B }, tick) {
  A.showInactive();
  B.showInactive();
  let reads = 0;
  h.screen.getCursorScreenPoint = () => {
    reads++;
    if (reads === 1) throw new Error('screen unavailable');
    return { x: 320, y: 240 };
  };
  const get = A.getBounds.bind(A);
  A.getBounds = () => { throw new Error('window unavailable'); };
  tick();
  assert.equal(reads, 1);
  assert.equal(B.ignoreMouse, true);
  tick();
  assert.equal(B.ignoreMouse, false);
  B.hide();
  A.getBounds = () => ({ width: 7, height: 7 });
  tick();
  assert.equal(reads, 2);
  A.getBounds = get;
  tick();
  assert.equal(A.ignoreMouse, false);

  // 在一次原生调用中同步关窗和显示另一只。新窗口从下一轮开始取点。
  h.screen.getCursorScreenPoint = () => {
    reads++;
    if (reads === 4) { A.close(); B.showInactive(); }
    return { x: -1, y: -1 };
  };
  tick();
  assert.equal(h.probe.data.windowIgnore.has(A.id), false);
  assert.equal(B.ignoreMouse, false);
  tick();
  assert.equal(B.ignoreMouse, true);
}

function lifecycle(h, { A }, tick) {
  A.showInactive();
  h.probe.data.createPetWindows();
  const fresh = h.pets().A;
  A.showInactive();
  A.webContents.emit('did-finish-load');
  h.emit('pet:set-interactive', A, true);
  assert.equal(active(h), 0);
  assert.equal(A.ignoreMouse, true);
  fresh.showInactive();
  A.close();
  let reads = 0;
  h.screen.getCursorScreenPoint = () => { reads++; return { x: 320, y: 250 }; };
  h.probe.data.setPointerFallbackPaused(true);
  tick(600);
  assert.equal(reads, 0);
  h.probe.data.setPointerFallbackPaused(false);
  tick();
  assert.equal(reads, 1);
  assert.equal(fresh.ignoreMouse, false);
  h.probe.context.process.emit('disconnect');
  assert.equal(active(h), 0);
  fresh.showInactive();
  tick(300);
  assert.equal(reads, 1);
  assert.deepEqual(h.calls.exit, [0]);
}

function quitting(h, { A }, tick) {
  A.showInactive();
  h.app.quit();
  h.app.quit();
  A.showInactive();
  tick();
  assert.equal(active(h), 0);
}

(async () => {
  await scenario('C01 非对称余量、四档缩放、命中边界及停留阈值', 0, geometry);
  await scenario('C02 控件边缘、拖拽和旧 busy 租约', 0, busy);
  await scenario('C03 一轮只算一次区域', 0, singleZone);
  await scenario('C03 移动窗体与即时 IPC 不复用上次的光标', 1, immediate);
  await scenario('C04 零至四窗同拍共享取点，边界逐窗读取', 4, counts);
  await scenario('C05/C06 错峰显示、重载、隐藏、最小化、恢复', 2, visibility);
  await scenario('C07 短暂取样失败和取样内换窗隔离', 2, failure);
  await scenario('C08 替换同 ID 窗口、冒烟暂停和宿主断联', 1, lifecycle);
  await scenario('C08 正常退出撤销登记且不得再启', 1, quitting);
  deadline.disarm();
  require('./_done.cjs')(pass, fail);
})();
