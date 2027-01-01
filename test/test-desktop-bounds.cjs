'use strict';
/*
 * D2/D3：边界上报的预载去重、作废时机、真实 sprite.sendBounds / 尾部 timer / 飞行交错与停手终态，
 * 以及「全量广播轨迹」与「预载去重后的轨迹」在同一脚本、相同输入下的事件等价对照。
 * 全部加载真实 preload.js / sprite.js（必要接缝只为旧代码红测：PET_HELPER_TEST_PRELOAD / PET_HELPER_TEST_SPRITE）。
 */
const deadline = require('./_deadline.cjs');
deadline.arm(45000, 'desktop-bounds 用例（有未结算的 Promise）');
const path = require('node:path');
const { loadPreload, loadHelper } = require('./_fixtures/electron-helper-harness.cjs');
const { loadSpriteEnv } = require('./_fixtures/desktop-sprite-harness.cjs');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) pass += 1;
  else fail += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keys = (o) => Object.keys(o || {}).sort();
const FIELDS = ['x', 'y', 'width', 'height', 'boxX', 'boxY', 'size', 'bottomPad', 'vx', 'vy', 'marginL', 'marginT'];
const PRELOAD_OPT = process.env.PET_HELPER_TEST_PRELOAD ? { file: process.env.PET_HELPER_TEST_PRELOAD } : {};
const SPRITE_FILE = process.env.PET_HELPER_TEST_SPRITE || undefined;

function newPage(extra = {}) { return loadPreload({ ...PRELOAD_OPT, ...extra }); }
const arr = (b) => FIELDS.map((k) => b[k]);
function report(page, b) { page.bridge.setBounds(...arr(b)); }
function trace(page) { return page.sent('pet:set-bounds').map((s) => s.args[0]); }

// 12 个字段都有区分度：负坐标、亚像素、0、尾零、负速度、不同 margin（单位 DIP）
const BASE = {
  x: 10.0, y: -20.5, width: 400.5, height: 321.875,
  boxX: -100.25, boxY: 150.75, size: 462, bottomPad: 20,
  vx: -3.5, vy: 0.5, marginL: 90.125, marginT: 120.0,
};

(async () => {
  // ---------------- D2 预载：只做一次边界缓存，与主进程无关 ----------------
  {
    const p = newPage();
    report(p, BASE);
    const done = p.sent('pet:set-bounds');
    check('D2-preload 首次上报：12 字段原样发出 1 次', done.length === 1 && eq(done[0].args[0], BASE), JSON.stringify(done[0] && done[0].args[0]));
    check('D2-preload 首次上报字段顺序与桥约定一致', eq(Object.keys(done[0].args[0]), FIELDS));
    // 600 次相同输入（含尾零写法 10.0 / 120.00）：整轮只应有 1 条 IPC
    for (let i = 0; i < 600; i++) report(p, { ...BASE, x: 10.0, marginT: 120.0 });
    check('D2-preload 600 次相同 setBounds：只发首条，最后坐标仍在', p.sent('pet:set-bounds').length === 1 && eq(trace(p)[0], BASE));

    // 12 字段逐个只改一项：每次都真的穿过 IPC，逐项核对值；再同值重发不增
    let cur = { ...BASE };
    const alts = {
      x: -10.25, y: 20.75, width: 400.75, height: 301.5,
      boxX: 100.5, boxY: -150.25, size: 180, bottomPad: 0,
      vx: 3.5, vy: -7.125, marginL: 90.25, marginT: 121,
    };
    for (const field of FIELDS) {
      cur = { ...cur, [field]: alts[field] };
      const before = p.sent('pet:set-bounds').length;
      report(p, cur);
      const after = p.sent('pet:set-bounds');
      check('D2-preload 逐字段只改 ' + field + '（' + BASE[field] + '→' + alts[field] + '）→ 新发 1 条且值正确',
        after.length === before + 1 && eq(after[after.length - 1].args[0], cur), 'before=' + before + ' after=' + after.length);
      report(p, cur);
      check('D2-preload 改 ' + field + ' 后同值重发不再发', p.sent('pet:set-bounds').length === before + 1);
    }
    // 速度反向（正→负→正）与同整数值的亚像素差（取整会相同，禁止取整）
    let before = p.sent('pet:set-bounds').length;
    report(p, { ...cur, vx: -cur.vx, vy: -cur.vy });
    report(p, { ...cur, vx: -cur.vx, vy: -cur.vy, boxX: Math.floor(cur.boxX) + 0.01 });
    report(p, { ...cur, vx: -cur.vx, vy: -cur.vy, boxX: Math.floor(cur.boxX) + 0.49 });
    check('D2-preload 速度反向与同整数不同亚像素（+0.01 → +0.49）都算变化', p.sent('pet:set-bounds').length === before + 3);
    report(p, { ...cur, vx: -cur.vx, vy: -cur.vy, boxX: Math.floor(cur.boxX) + 0.49 });
    check('D2-preload 浮点精确比较：相同小数再次被压住', p.sent('pet:set-bounds').length === before + 3);

    // 同窗新角色：同一个 preload 实例（窗口没重建）换成另一只宠物的体格/包围盒/余量，整组变化必须发出
    {
      const q = newPage();
      report(q, BASE);
      const nextPet = {
        x: 310.5, y: 420.25, width: 300.5, height: 220.125,
        boxX: -150.25, boxY: 200.5, size: 180, bottomPad: 0,
        vx: 0, vy: 0, marginL: 75.25, marginT: 160.5,
      };
      report(q, nextPet);
      const s1 = q.sent('pet:set-bounds');
      report(q, nextPet);
      check('D2-preload 同窗新角色：size/bottomPad/box/margin 整组变化发出 1 条，随后同值压住',
        s1.length === 2 && eq(s1[1].args[0], nextPet) && eq(Object.keys(s1[1].args[0]), FIELDS) && q.sent('pet:set-bounds').length === 2,
        JSON.stringify(s1[1] && s1[1].args[0]));
    }
  }

  // 非法输入沿用原校验：预载不拦截、不把不可比较的数据写进缓存
  {
    const p = newPage();
    report(p, BASE);
    const bad1 = { ...BASE, x: NaN };
    report(p, bad1);
    let s = p.sent('pet:set-bounds');
    check('D2-preload 非有限值 NaN 照旧透传（由主进程校验），不被缓存吞掉', s.length === 2 && Number.isNaN(s[1].args[0].x));
    report(p, bad1);
    check('D2-preload 连续非法输入不被当成已发送', p.sent('pet:set-bounds').length === 3);
    report(p, BASE);
    const afterBad = p.sent('pet:set-bounds');
    check('D2-preload 非法输入之后的合法同值仍会发出', afterBad.length === 4 && eq(afterBad[3].args[0], BASE));
    report(p, BASE);
    check('D2-preload 合法输入恢复缓存：再同值被压住', p.sent('pet:set-bounds').length === 4);
    const p2 = newPage();
    report(p2, { ...BASE, marginT: undefined });
    report(p2, { ...BASE, marginT: undefined });
    check('D2-preload 缺字段（undefined）照旧透传且不进缓存', p2.sent('pet:set-bounds').length === 2);
    report(p2, BASE);
    check('D2-preload 缺字段之后首次合法值必发', p2.sent('pet:set-bounds').length === 3 && eq(p2.sent('pet:set-bounds')[2].args[0], BASE));
  }

  // 发送抛错：不更新缓存，重试同值必须仍然经过 IPC
  {
    const p = newPage();
    report(p, BASE);
    const alt = { ...BASE, x: BASE.x + 1 };
    p.failNextSend('pet:set-bounds');
    let threw = false;
    try { report(p, alt); } catch (e) { threw = true; }
    check('D2-preload 发送抛错：异常照旧上抛且 IPC 记录未增', threw && p.sent('pet:set-bounds').length === 1);
    report(p, alt);
    check('D2-preload 发送抛错后重试同值：真的发出去并更新缓存', p.sent('pet:set-bounds').length === 2 && eq(trace(p)[1], alt));
    report(p, alt);
    check('D2-preload 重试成功后的同值才被压住', p.sent('pet:set-bounds').length === 2);
    const p2 = newPage();
    p2.failNextSend('pet:set-bounds');
    try { report(p2, BASE); } catch (e) { /* expected */ }
    report(p2, BASE);
    check('D2-preload 首次发送就抛错：首帧未被记为已发，重试必发', p2.sent('pet:set-bounds').length === 1 && eq(trace(p2)[0], BASE));
  }

  // 窗口间缓存独立
  {
    const a = newPage();
    const b = newPage();
    report(a, BASE);
    report(b, BASE);
    report(a, BASE);
    report(b, BASE);
    check('D2-preload 双窗各自首帧各发 1 条，互不串缓存', a.sent('pet:set-bounds').length === 1 && b.sent('pet:set-bounds').length === 1);
    report(a, { ...BASE, vx: 9 });
    report(b, BASE);
    check('D2-preload 窗 A 变化不影响窗 B 的缓存', a.sent('pet:set-bounds').length === 2 && b.sent('pet:set-bounds').length === 1);
    report(a, BASE);
    check('D2-preload 窗 A 改回旧值：B 的旧值不能替 A 命中缓存', a.sent('pet:set-bounds').length === 3 && eq(trace(a)[2], BASE));
  }

  // reportFlight / onDisplays / onFlightStates 重订阅 / 页面重建 作废缓存
  {
    const p = newPage();
    report(p, BASE);
    p.bridge.reportFlight({ x: 1, y: 2, vx: 3, vy: -4, size: 462, bottomPad: 20 });
    const rf = p.sent('pet:report-flight');
    check('D2-preload reportFlight 原样上报', rf.length === 1 && eq(rf[0].args[0], { x: 1, y: 2, vx: 3, vy: -4, size: 462, bottomPad: 20 }));
    report(p, BASE);
    check('D2-preload reportFlight 后的同值 setBounds 重新发出（缓存已失效）', p.sent('pet:set-bounds').length === 2);
    report(p, BASE);
    check('D2-preload reportFlight 失效后再次建立缓存', p.sent('pet:set-bounds').length === 2);

    const pd = newPage();
    report(pd, BASE);
    let inside = null;
    pd.bridge.onDisplays((geo) => { inside = pd.sent('pet:set-bounds').length; report(pd, BASE); return false; });
    const geo = { hull: { x: 0, y: 0, width: 1920, height: 1080 }, areas: [{ x: 0, y: 0, width: 1920, height: 1080 }], primaryIndex: 0 };
    pd.dispatch('pet:displays', geo);
    check('D2-preload 收 pet:displays：在调用渲染端回调之前就作废缓存', inside === 1 && pd.sent('pet:set-bounds').length === 2, 'inside=' + inside);
    check('D2-preload 显示器回调返回 false 后，下次同值 setBounds 也能通过', pd.sent('pet:set-bounds').length === 2);
    report(pd, BASE);
    check('D2-preload 回调后重新上报成功一次，之后同值又被缓存压住', pd.sent('pet:set-bounds').length === 2);
    let geom = null;
    const pe = newPage();
    report(pe, BASE);
    pe.bridge.onDisplays((g) => { geom = g; throw new Error('renderer boom'); });
    let rethrow = false;
    try { pe.dispatch('pet:displays', { marker: 42 }); } catch (e) { rethrow = true; }
    report(pe, BASE);
    check('D2-preload 显示器回调抛错仍已作废缓存、回调收到原 geo', rethrow && eq(geom, { marker: 42 }) && pe.sent('pet:set-bounds').length === 2);

    const pr = newPage();
    report(pr, BASE);
    const offStates = pr.bridge.onFlightStates(() => {});
    check('D2-preload onFlightStates 返回函数注销器并已装监听', typeof offStates === 'function' && pr.listenerCount('pet:flight-states') === 1);
    report(pr, BASE);
    check('D2-preload 订阅/重绑 onFlightStates 使旧缓存失效', pr.sent('pet:set-bounds').length === 2);
    report(pr, BASE);
    const offStates2 = pr.bridge.onFlightStates(() => {});
    report(pr, BASE);
    check('D2-preload 再次 onFlightStates 重新绑定也失效缓存', typeof offStates2 === 'function' && pr.sent('pet:set-bounds').length === 3);
    if (typeof offStates === 'function') offStates();
    check('D2-preload 只摘自己的 states 监听，另一个订阅仍在', pr.listenerCount('pet:flight-states') === 1);
    if (typeof offStates2 === 'function') offStates2();
    check('D2-preload states 注销器幂等/清空', pr.listenerCount('pet:flight-states') === 0);
    // 页面重载 = preload 上下文重建：新实例首帧必发，旧实例销毁不影响新实例
    pr.destroyPage();
    const pr2 = newPage();
    report(pr2, BASE);
    report(pr2, BASE);
    check('D2-preload 页面重建（新 preload 实例）首帧必发、随后同值仍压住', pr2.sent('pet:set-bounds').length === 1 && pr.listenerCount('pet:flight-states') === 0);
  }

  // onPetHit 注销器只移除自身监听；命中负载原样交付
  {
    const p = newPage();
    const got1 = [];
    const got2 = [];
    const off1 = p.bridge.onPetHit((x) => got1.push(x));
    const off2 = p.bridge.onPetHit((x) => got2.push(x));
    check('D2-preload onPetHit 返回注销器', typeof off1 === 'function' && typeof off2 === 'function');
    if (typeof off1 === 'function') off1();
    check('D2-preload 摘掉第一个 hit 订阅后监听数 1', p.listenerCount('pet:hit') === 1);
    const hit = { vx: 250, vy: -180 };
    p.dispatch('pet:hit', hit);
    check('D2-preload 旧订阅不再收 hit，只留第二个订阅原样收到', got1.length === 0 && got2.length === 1 && eq(got2[0], hit));
    if (typeof off1 === 'function') off1();
    check('D2-preload 重复摘除同一注销器幂等、第二个仍在', p.listenerCount('pet:hit') === 1);
    if (typeof off2 === 'function') off2();
    p.dispatch('pet:hit', hit);
    check('D2-preload 两个注销器都调用后监听清零、不再派发', p.listenerCount('pet:hit') === 0 && got2.length === 1);
  }

  // ---------------- C2/D2/D3 真实 sprite.js ----------------
  function makeSpritePage() {
    const page = newPage();
    const env = loadSpriteEnv({ bridge: page.bridge, spriteFile: SPRITE_FILE });
    return { page, env };
  }

  // C2：构造订阅 → dispose 主动注销；AbortController / 观察者 / 定时器 / el 清理；无返回值替身桥兼容
  {
    const page = newPage();
    const env = loadSpriteEnv({ bridge: page.bridge, spriteFile: SPRITE_FILE });
    const baseWin = env.window.listenerCount();
    const baseTimers = env.clock.count();
    const s = env.createSprite();
    check('C2-sprite 构造后安装 states/hit 各 1 个预载监听', page.listenerCount('pet:flight-states') === 1 && page.listenerCount('pet:hit') === 1);
    const ready = page.sent('pet:states-ready');
    check('C2-sprite 真实预载在订阅装好后发 1 次无载荷就绪信号', ready.length === 1 && ready[0].args.length === 0);
    check('C2-sprite 构造后 window 监听 +5、尾部 pose 定时器 +1', env.window.listenerCount() === baseWin + 5 && env.clock.count() === baseTimers + 1 && env.rafCount() === 0,
      JSON.stringify(env.window.listenerTypes()) + ' timers=' + env.clock.count());
    const self = { x: 1700, y: 948, vx: 0, vy: 0, size: 200, bottomPad: 9.375 };
    const Bst = { x: 300, y: 400, vx: 5, vy: -3, size: 200, bottomPad: 9.375 };
    const Cst = { x: 500, y: 600, vx: 0, vy: 0, size: 200, bottomPad: 9.375 };
    page.dispatch('pet:flight-states', { A: self, B: Bst, C: Cst });
    check('C2-sprite 收到广播：排除自己、收录其它活宠', eq(keys(s.others), ['B', 'C']), JSON.stringify(keys(s.others)));
    const prevRef = s.others;
    page.dispatch('pet:flight-states', { C: Cst });
    check('C2-sprite 新广播整表替换 this.others（旧 B/C 不残留、换了对象）',
      eq(keys(s.others), ['C']) && s.others !== prevRef && s.others.B === undefined && s.others.C && s.others.C.x === Cst.x, JSON.stringify(s.others));
    s.dispose();
    check('C2-sprite dispose 主动撤掉两条订阅，预载监听归零', page.listenerCount('pet:flight-states') === 0 && page.listenerCount('pet:hit') === 0);
    check('C2-sprite dispose 后 window 监听、定时器、rAF 全部回到基线（含 poseTimer）',
      env.window.listenerCount() === baseWin && env.clock.count() === baseTimers && env.rafCount() === 0,
      JSON.stringify(env.window.listenerTypes()) + ' timers=' + env.clock.count() + ' raf=' + env.rafCount());
    check('C2-sprite dispose 断开 2 个 ResizeObserver 与 1 个 MutationObserver 并移除 el',
      env.stats.roDisconnected() === 2 && env.stats.moDisconnected() === 1 && env.rootEl.children.length === 0 && s.el.parentNode === null);
    const before = page.sent('pet:set-bounds').length;
    page.dispatch('pet:hit', { vx: 300, vy: -200 });
    check('C2-sprite dispose 后旧订阅不再收 hit（不启动新飞行/不发消息）',
      page.listenerCount('pet:hit') === 0 && env.rafCount() === 0 && page.sent('pet:set-bounds').length === before, 'raf=' + env.rafCount());
    let twice = false;
    try { s.dispose(); } catch (e) { twice = true; }
    check('C2-sprite 重复 dispose 幂等不抛错，others 不被迟到通知改写', !twice && eq(keys(s.others), ['C']));
  }

  // 无返回值替身桥（旧桥）：onFlightStates/onPetHit 不返回注销器不应抛错，其余清理照常
  {
    const seen = [];
    const legacy = {
      onFlightStates(cb) { seen.push(cb); },
      onPetHit(cb) { seen.push(cb); },
      setBounds() {}, reportFlight() {}, reportCollide() {}, setInteractive() {}, setInputBusy() {},
      setInputRegions() {}, focusWindow() {}, openDshSite() {}, onDisplays() {}, onWindowVisibility() {},
    };
    const env = loadSpriteEnv({ bridge: legacy, spriteFile: SPRITE_FILE });
    const baseWin = env.window.listenerCount();
    let threw = null;
    let s = null;
    try { s = env.createSprite(); s.dispose(); } catch (e) { threw = e; }
    check('C2-sprite 兼容无返回值替身桥：构造 + dispose 不抛错', threw === null && seen.length === 2, threw ? String(threw && threw.message) : '');
    check('C2-sprite 无返回值桥 dispose 后 window/定时器/el 仍复原',
      env.window.listenerCount() === baseWin && env.clock.count() === 0 && env.rootEl.children.length === 0,
      JSON.stringify(env.window.listenerTypes()) + ' timers=' + env.clock.count());
  }

  // D3：真实 sprite.sendBounds → 真实 preload：位置、12 字段、尾部 timer、亚像素取整、重复压缩
  {
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    let sent = page.sent('pet:set-bounds');
    check('D3-sprite 首帧 sendBounds 经预载发出 1 条 12 字段消息', sent.length === 1 && FIELDS.every((k) => typeof sent[0].args[0][k] === 'number'));
    const first = sent[0].args[0];
    check('D3-sprite 首帧数值：包围盒/尺寸/边距/零速度/底部余量',
      first.boxX === 1700 && first.boxY === 948 && first.size === 200 && first.marginL === 100 && first.marginT === 100 &&
      first.vx === 0 && first.vy === 0 && first.width === 400 && first.bottomPad > 0, JSON.stringify(first));
    const timers0 = env.clock.pending();
    check('D3-sprite 首帧安排唯一尾部 pose 定时器（400ms 后冲刷）',
      timers0.length === 1 && timers0[0].due - env.clock.now === 400, 'count=' + timers0.length);
    for (let i = 0; i < 50; i++) s.sendBounds(s.pos.x, s.pos.y);
    check('D2-sprite 同位置重复 50 次 sendBounds：预载压成 0 条新 IPC，精灵位置保持',
      page.sent('pet:set-bounds').length === 1 && s.pos.x === 1700 && s.pos.y === 948);
    check('D3-sprite 重复 sendBounds 不重复排尾部定时器（节流仍 1 个）', env.clock.count() === 1);
    s.sendBounds(1702.5, 947.25);
    sent = page.sent('pet:set-bounds');
    check('D3-sprite 亚像素移动：精灵位置取整落盘、预载发出新包围盒',
      sent.length === 2 && s.pos.x === 1703 && s.pos.y === 947 && sent[1].args[0].boxX === 1703 && sent[1].args[0].boxY === 947 &&
      sent[1].args[0].x === 1603 && sent[1].args[0].y === 847,
      JSON.stringify(s.pos) + ' ' + JSON.stringify(sent[1] && sent[1].args[0]));
    s.sendBounds(1702.5, 947.25);
    check('D3-sprite 同参数再发被预载吞掉但位置不变', page.sent('pet:set-bounds').length === 2 && s.pos.x === 1703 && s.pos.y === 947);
    env.clock.push(400);
    check('D3-spirit 400ms 到点冲刷一次实况并清 poseTimer', s.poseTimer === null && env.clock.count() === 0 && env.stats.fetchCalls.length === 1,
      'fetch=' + env.stats.fetchCalls.length + ' timers=' + env.clock.count());
    s.sendBounds(1704, 947);
    check('D3-sprite 冲刷后下一次 sendBounds 重排尾部定时器', env.clock.count() === 1 && page.sent('pet:set-bounds').length === 3);
    s.dispose();
    check('D3-sprite dispose 清掉尾部 pose 定时器与全部监听', env.clock.count() === 0 && env.window.listenerCount() === 1 && page.listenerCount('pet:flight-states') === 0);
  }

  // D05：弹簧积分保留小数，窗口只收到取整后有变化的位置。两轴反向，按住不松也必须到位。
  for (const fps of [30, 60, 120, 165]) {
    for (const target of [{ x: 600, y: 19 }, { x: 19, y: 500 }]) {
      const { page, env } = makeSpritePage();
      const s = env.createSprite();
      const label = 'D05 ' + fps + ' Hz → ' + JSON.stringify(target);
      s.sendBounds(200, 100);
      const before = trace(page).length;
      const send = s.sendBounds.bind(s);
      let raw;
      s.sendBounds = (x, y) => { raw = { x, y }; send(x, y); };
      s.dragTarget = target;
      s.startDragFollow();
      // 参照轨迹只从上一帧的浮点位置推算。即使连续几帧都落在同一像素，也要核对速度。
      let { x, y } = s.pos;
      let vx = 0, vy = 0, positionError = 0, speedError = 0;
      const expected = [];
      for (let i = 0; i < fps * 4; i++) {
        const last = env.clock.now;
        env.stepFrame(1000 / fps);
        const dt = Math.min((env.clock.now - last) / 1000, 1 / 30);
        vx = env.S.springStep(vx, x, target.x, dt);
        vy = env.S.springStep(vy, y, target.y, dt);
        const oldX = Math.round(x), oldY = Math.round(y);
        x += vx * dt;
        y += vy * dt;
        positionError = Math.max(positionError, Math.abs(raw.x - x), Math.abs(raw.y - y));
        speedError = Math.max(speedError, Math.abs(s.dragVel.vx - vx), Math.abs(s.dragVel.vy - vy));
        if (Math.round(x) !== oldX || Math.round(y) !== oldY) expected.push([Math.round(x), Math.round(y)]);
      }
      check(label + ' 逐帧浮点位置连续', !env.clock.errors.length && positionError < 1e-9, '最大偏差 ' + positionError);
      check(label + ' 逐帧速度连续且趋零', speedError < 1e-9 && Math.hypot(s.dragVel.vx, s.dragVel.vy) < 1e-6, '最大偏差 ' + speedError);
      const sent = trace(page).slice(before);
      check(label + ' 窗口边界取整并去重', eq(sent.map(b => [b.boxX, b.boxY]), expected) &&
        sent.every(b => Number.isInteger(b.x) && Number.isInteger(b.y) && b.vx === 0 && b.vy === 0));
      check(label + ' 松手前已到位', eq(s.pos, target), JSON.stringify(s.pos));
      s.dispose();
    }
  }

  // 总力度可设为任意正有限数。大倍率遇长帧曾反向震荡至飞出屏幕。另验同时间戳和长短帧交替。
  for (const [fps, throwPower] of [[30, 2], [60, 4], [120, 8], [165, 11], [0, 8], [0, Number.MAX_VALUE], [0, 0.02]]) {
    const { env } = makeSpritePage();
    const s = env.createSprite({ physics: { ...env.S.DEFAULT_PHYSICS, throwPower } });
    s.sendBounds(200, 500);
    s.dragTarget = { x: 600, y: 100 };
    s.startDragFollow();
    const delays = fps ? [1000 / fps] : [0, 8, 22, 48, 5];
    let stable = true;
    for (let i = 0; env.clock.now < 5000; i++) {
      const prev = s.pos;
      const ms = delays[i % delays.length];
      env.stepFrame(ms);
      stable &&= s.pos.x >= prev.x && s.pos.x <= 600 && s.pos.y <= prev.y && s.pos.y >= 100 &&
        (ms !== 0 || eq(prev, s.pos)) && Number.isFinite(Math.hypot(s.dragVel.vx, s.dragVel.vy));
    }
    check('D05 ' + (fps ? fps + ' Hz' : '长短帧') + ' 总力度 ' + throwPower + ' 不反向发散，双轴到位',
      stable && !env.clock.errors.length && eq(s.pos, s.dragTarget) && Math.hypot(s.dragVel.vx, s.dragVel.vy) < 1e-6, JSON.stringify(s.pos));
    s.dispose();
  }

  // D05：真实按下、甩出、空中抓停、立即反向再拖、轻放。避免虚拟时钟的首次按下命中双击弹弓。
  for (const throwPower of [1, 2]) {
    const { page, env } = makeSpritePage();
    const physics = { ...env.S.DEFAULT_PHYSICS, throwPower };
    const s = env.createSprite({ physics: { ...physics } });
    const label = 'D05 总力度 ' + throwPower;
    env.S.spawnScoreBurst = env.S.mountScorePopup = () => {}; // 假 DOM 不绘制抓取积分特效
    const grab = () => s.onPointerDown({ button: 0, pointerId: 1, screenX: s.pos.x + s.halfW, screenY: s.pos.y + s.halfH });
    const move = (dx, dy) => s.onPointerMove({ screenX: s.dragState.sx + dx, screenY: s.dragState.sy + dy });
    s.sendBounds(200, 300);
    env.clock.push(env.S.SLINGSHOT_DOUBLE_MS + 1);
    grab();
    env.clock.push(env.S.SLINGSHOT_DOUBLE_MS + 1);
    move(40, -10);
    env.stepFrame(25);
    move(140, -30);
    env.stepFrame(16);
    const release = { ...s.pos };
    const velocity = env.S.estimateReleaseVelocity(s.dragTrail, env.clock.now, physics);
    s.onPointerUp();
    check(label + ' 松手从跟随位置抛出，不吸到指针', release.x < 340 && eq(s.pos, release) && s.dragFollow === null && s.throwRef !== null);
    env.stepFrame(16);
    check(label + ' 抛出沿用指针轨迹初速', velocity && s.throwState && s.throwState.vx === velocity.vx && s.pos.x > release.x);
    const caught = { ...s.pos };
    grab();
    const frozen = trace(page).at(-1);
    check(label + ' 空中抓停，当前位置只留零速', eq(s.pos, caught) && s.throwState === null && s.throwRef === null &&
      frozen.boxX === caught.x && frozen.boxY === caught.y && frozen.vx === 0 && frozen.vy === 0);
    move(-110, 40);
    env.stepFrame(16);
    const vx = env.S.springStep(0, caught.x, caught.x - 110, 0.016, throwPower);
    check(label + ' 再拖从抓停位置和零初速开始', s.dragVel.vx === vx && s.pos.x === Math.round(caught.x + vx * 0.016) && env.rafCount() === 1);
    const placed = { ...s.pos };
    const count = trace(page).length;
    s.onPointerUp();
    env.stepFrame(16);
    check(label + ' 轻放留在当前像素，旧拖动和飞行均已取消', !env.clock.errors.length && eq(s.pos, placed) &&
      trace(page).length === count && env.rafCount() === 0 && s.throwRef === null && s.dragFollow === null);
    s.dispose();
  }

  // D2：飞行中 reportFlight 节流失效缓存，但每帧 sendBounds 仍都抵达主进程；真实飞行交错
  {
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    const orig = s.sendBounds.bind(s);
    let calls = 0;
    s.sendBounds = (px, py) => { calls += 1; return orig(px, py); };
    s.startThrow(100, 300, 150, -300);
    let frames = 0;
    while (s.throwRef !== null && frames < 1500) { env.stepFrame(16); frames += 1; }
    const sent = page.sent('pet:set-bounds');
    const reports = page.sent('pet:report-flight');
    // 每帧 1 次 + 落地那一刻 atRest 清完 throwState 再补 1 条零速终态（见下方专门断言）；每一次都穿过 IPC
    check('D2/D3 真实飞行交错：每一帧 sendBounds 都抵达预载/主进程（reportFlight 不吞边界），仅落地多补一条终态',
      frames > 3 && calls === frames + 1 && sent.length === 1 + calls, 'frames=' + frames + ' calls=' + calls + ' sent=' + sent.length);
    const lastPkg = sent[sent.length - 1].args[0];
    check('D3-sprite 飞行中 reportFlight 持续经节流上报（>=3 次），且末条边界为静止零速',
      reports.length >= 3 && lastPkg.vx === 0 && lastPkg.vy === 0, 'reports=' + reports.length + ' last=' + JSON.stringify(lastPkg));
    check('D3-sprite 飞行中 reportFlight 负载字段完整（x,y,vx,vy,size,bottomPad）',
      reports.every((m) => eq(Object.keys(m.args[0]), ['x', 'y', 'vx', 'vy', 'size', 'bottomPad'])));
    s.dispose();
  }

  // D2：停手 / 点击 / 右键菜单打断空中飞行：冻结位置 + 终态零速补报；PowerShell 里的旧 sprite 红测正是缺这一条
  {
    // 直接 stopThrow（被撞/抓取/回角落等路径共用）
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    s.startThrow(100, 200, 150, -300);
    for (let i = 0; i < 3; i++) env.stepFrame(16);
    const before = trace(page);
    const lastBefore = before[before.length - 1];
    check('D2-sprite 空中停手前：最后上报确实带非零速度', (lastBefore.vx !== 0 || lastBefore.vy !== 0) && env.rafCount() === 1, 'vx=' + lastBefore.vx + ' vy=' + lastBefore.vy);
    s.stopThrow();
    const after = trace(page);
    const last = after[after.length - 1];
    check('D2-sprite 空中 stopThrow 仅补 1 条终态：位置冻结、vx=vy=0',
      after.length === before.length + 1 && last.vx === 0 && last.vy === 0 && last.boxX === lastBefore.boxX && last.boxY === lastBefore.boxY,
      'before=' + before.length + ' after=' + after.length + ' last=' + JSON.stringify(last));
    s.stopThrow();
    check('D2-sprite 重复 stopThrow 幂等：不再补报', trace(page).length === after.length);
    const posAfter = { ...s.pos };
    env.stepFrame(16); env.stepFrame(16);
    check('D2-sprite stopThrow 后不再飞行/移动/发边界', env.rafCount() === 0 && eq(s.pos, posAfter) && trace(page).length === after.length);
    s.dispose();
  }
  {
    // 点击打断：真实 onClick 路径（点击飞行中的宠物 = 收手停住）
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    s.startThrow(100, 200, 150, -300);
    for (let i = 0; i < 3; i++) env.stepFrame(16);
    const before = trace(page);
    const lastBefore = before[before.length - 1];
    s.onClick({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false });
    const after = trace(page);
    const last = after[after.length - 1];
    check('D2-sprite 点击打断：onClick 停住后补报冻结位置零速终态',
      after.length === before.length + 1 && last.vx === 0 && last.vy === 0 && last.boxX === lastBefore.boxX && last.boxY === lastBefore.boxY && env.rafCount() === 0,
      'vx=' + last.vx + ' vy=' + last.vy + ' count ' + before.length + '→' + after.length);
    s.dispose();
  }
  {
    // 右键菜单打断：真实 onContextMenu 路径
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    s.startThrow(100, 200, 150, -300);
    for (let i = 0; i < 3; i++) env.stepFrame(16);
    const before = trace(page);
    const lastBefore = before[before.length - 1];
    let menuErr = null;
    try { s.onContextMenu({ preventDefault() {} }); } catch (e) { menuErr = e; }
    const after = trace(page);
    const last = after[after.length - 1];
    check('D2-sprite 右键菜单打断：onContextMenu 弹出菜单后补报冻结位置零速终态',
      menuErr === null && s.menuOpen === true && after.length === before.length + 1 && last.vx === 0 && last.vy === 0 &&
      last.boxX === lastBefore.boxX && last.boxY === lastBefore.boxY && env.rafCount() === 0,
      menuErr ? menuErr.message : ('menuOpen=' + s.menuOpen + ' vx=' + last.vx + ' vy=' + last.vy));
    s.dispose();
  }
  {
    // 自然落地：横向余速 <REST_VX 时落地帧 sendBounds 还带非零 vx；atRest 清 throwState 后必须补一条零速
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    s.startThrow(100, 950, 10, 0);
    let frames = 0;
    while (s.throwRef !== null && frames < 600) { env.stepFrame(16); frames += 1; }
    const sent = trace(page);
    const last = sent[sent.length - 1];
    const prev = sent[sent.length - 2];
    check('D2-sprite 自然落地：存在带残余横向速度的落地帧，随后补 1 条冻结位置零速终态',
      frames > 1 && s.throwRef === null && s.throwState === null && prev && (prev.vx !== 0 || prev.vy !== 0) &&
      sent.length === 2 + frames && last.vx === 0 && last.vy === 0 && last.boxX === prev.boxX && last.boxY === prev.boxY,
      'frames=' + frames + ' sent=' + sent.length + ' last=' + JSON.stringify(last) + ' prevVx=' + (prev && prev.vx));
    s.dispose();
  }
  {
    // 自然落地但落地帧速度已经恰好是零：不补发（已有最后零值）
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    s.startThrow(300, 950, 0, 0);
    let frames = 0;
    while (s.throwRef !== null && frames < 600) { env.stepFrame(16); frames += 1; }
    const sent = trace(page);
    const last = sent[sent.length - 1];
    check('D2-sprite 落地帧已是零速（竖直落体）：不重复补发，消息数=1+帧数',
      frames > 1 && s.throwRef === null && sent.length === 1 + frames && last.vx === 0 && last.vy === 0,
      'frames=' + frames + ' sent=' + sent.length);
    s.dispose();
  }
  {
    // 从未飞过 / 已销毁：stopThrow 不补发任何边界
    const { page, env } = makeSpritePage();
    const s = env.createSprite();
    const n0 = trace(page).length;
    s.stopThrow();
    check('D2-sprite 从未飞过：stopThrow 不补发', trace(page).length === n0);
    s.startThrow(100, 200, 150, -300);
    for (let i = 0; i < 3; i++) env.stepFrame(16);
    const n1 = trace(page).length;
    s.dispose();
    check('D2-sprite dispose 中即使仍在飞行也不补发终态（不向已销毁窗口发消息）', trace(page).length === n1 && env.clock.count() === 0 && env.rafCount() === 0,
      'n1=' + n1 + ' now=' + trace(page).length);
  }

  // ---------------------------------------------------------------------------
  // C 的完整广播轨迹 vs D（预载去重）事件等价：同一脚本、相同输入，分别喂给真实 main.js
  // 参照跑：A 直接逐条 h.emit（等于 D2 之前每次 setBounds 都穿 IPC）；D 跑：A 走真实 preload。
  // ---------------------------------------------------------------------------
  async function runEquiv(viaPreload) {
    const h = await loadHelper({ pets: [{ id: 'A', size: 200, index: 0 }, { id: 'B', size: 200, index: 1 }] });
    try {
      const w = h.pets();
      const A = w.A;
      const B = w.B;
      let cursorB = 0;
      const pageB = newPage({ onSend: (ch, ...args) => h.emit(ch, B, ...args) });
      const seenB = [];
      const hitsB = [];
      pageB.bridge.onFlightStates((states) => seenB.push(JSON.parse(JSON.stringify(states))));
      pageB.bridge.onPetHit((payload) => hitsB.push(payload));
      const drainB = () => {
        while (cursorB < B.sent.length) {
          const m = B.sent[cursorB++];
          pageB.dispatch(m.channel, m.payload);
        }
      };
      drainB();
      let pageA = null;
      let apiA;
      if (viaPreload) {
        pageA = newPage({ onSend: (ch, ...args) => h.emit(ch, A, ...args) });
        pageA.bridge.onFlightStates(() => {});
        apiA = pageA.bridge;
      } else {
        apiA = {
          setBounds(...a) {
            const [x, y, width, height, boxX, boxY, size, bottomPad, vx, vy, marginL, marginT] = a;
            h.emit('pet:set-bounds', A, { x, y, width, height, boxX, boxY, size, bottomPad, vx, vy, marginL, marginT });
          },
          reportFlight(st) { h.emit('pet:report-flight', A, st); },
          reportCollide(id, vx, vy) { h.emit('pet:collide-result', A, { targetId: id, vx, vy }); },
        };
      }
      // B 静止在场（自己的首条状态）
      h.emit('pet:set-bounds', B, {
        x: 500, y: 500, width: 400, height: 300, boxX: 600, boxY: 600, size: 200, bottomPad: 9.375,
        vx: 0, vy: 0, marginL: 100, marginT: 100,
      });
      drainB();
      const base = {
        x: 100, y: 120, width: 400, height: 321.875, boxX: 100, boxY: 200, size: 200, bottomPad: 9.375,
        vx: 0, vy: 0, marginL: 100, marginT: 100,
      };
      // 同一份脚本：30 帧亚像素移动 → 30 帧完全静止重复 → 30 帧速度正负交替 + 两次飞行上报 + 一次命中 B
      const script = [];
      for (let i = 0; i < 30; i++) script.push({ ...base, boxX: 100 + i * 0.25, vx: 2, vy: -1 });
      for (let i = 0; i < 30; i++) script.push({ ...script[script.length - 1] });
      for (let i = 0; i < 30; i++) script.push({ ...base, boxX: 107.25, vx: i % 2 ? 4 : -4, vy: i % 3 ? -2 : 3 });
      for (let i = 0; i < script.length; i++) {
        const st = script[i];
        apiA.setBounds(...arr(st));
        if (i === 20 || i === 70) apiA.reportFlight({ x: st.boxX, y: st.boxY, vx: st.vx, vy: st.vy, size: 200, bottomPad: 9.375 });
        if (i === 80) apiA.reportCollide('B', 250, -180);
        drainB();
      }
      const collapse = (list) => {
        const out = [];
        for (const s of list) {
          if (!s || !s.A) continue;
          const t = JSON.stringify(s.A);
          if (!out.length || out[out.length - 1] !== t) out.push(t);
        }
        return out;
      };
      return {
        sendsA: pageA ? pageA.sent('pet:set-bounds').length : script.length,
        recvA: collapse(seenB),
        seenRaw: seenB.length,
        finalA: JSON.parse(JSON.stringify(h.probe.data.petStates.get('A'))),
        hitsB: hitsB.length,
        lastHit: hitsB[0] && { vx: hitsB[0].vx, vy: hitsB[0].vy },
        windowMarginA: JSON.parse(JSON.stringify(h.probe.data.winMargins.get(A.id) || null)),
      };
    } finally {
      h.cleanup();
    }
  }

  try {
    const full = await runEquiv(false);
    const dedup = await runEquiv(true);
    if (process.env.PET_DEBUG) console.log('EQUIV', JSON.stringify({ full: { finalA: full.finalA, margin: full.windowMarginA, sends: full.sendsA, raw: full.seenRaw }, dedup: { finalA: dedup.finalA, margin: dedup.windowMarginA, sends: dedup.sendsA, raw: dedup.seenRaw } }));
    check('D3 事件等价：参照跑 90 条全量穿过主进程，D 跑 90 次上报只发 60 条（30 帧静止重复被压掉）',
      full.sendsA === 90 && dedup.sendsA === 60, 'full=' + full.sendsA + ' dedup=' + dedup.sendsA);
    check('D3 事件等价：接收端 B 看到的 A 状态序列（折叠相邻重复后）两条轨迹逐项一致',
      full.recvA.length === 60 && dedup.recvA.length === 60 && eq(full.recvA, dedup.recvA), 'full=' + full.recvA.length + ' dedup=' + dedup.recvA.length);
    check('D3 事件等价：B 收到的广播条数两条轨迹一致（主进程按真实变化广播，重复输入不增发）',
      full.seenRaw === dedup.seenRaw && dedup.seenRaw < 90, 'full=' + full.seenRaw + ' dedup=' + dedup.seenRaw);
    check('D3 事件等价：主进程最终 petStates / A 窗余量完全一致（末帧速度 4,-2 未取整丢失）',
      eq(full.finalA, dedup.finalA) && eq(full.windowMarginA, dedup.windowMarginA) && dedup.finalA.vx === 4 && dedup.finalA.vy === -2 && !!dedup.windowMarginA);
    check('D3 事件等价：B 被撞一次、命中负载（vx/vy）两条轨迹一致',
      full.hitsB === 1 && dedup.hitsB === 1 && eq(full.lastHit, dedup.lastHit) && eq(dedup.lastHit, { vx: 250, vy: -180 }),
      JSON.stringify(dedup.lastHit));
  } catch (error) {
    check('D3 事件等价对照场景未抛异常', false, error && error.stack ? error.stack.split('\n').slice(0, 4).join(' | ') : String(error));
  }

  deadline.disarm();
  require('./_done.cjs')(pass, fail);
})();
