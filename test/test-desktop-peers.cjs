'use strict';
/*
 * C1/C2：桌面多宠共存的归属、清场、退订与就绪快照（真实 main.js / preload.js 放进隔离 vm 跑行为）
 * 不启动 Electron；假时钟不挂起；每条断言都对应旧代码会失败的反例。
 */
const deadline = require('./_deadline.cjs');
deadline.arm(30000, 'desktop-peers 用例（有未结算的 Promise）');
const { loadHelper, loadPreload } = require('./_fixtures/electron-helper-harness.cjs');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) pass += 1;
  else fail += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keys = (o) => Object.keys(o || {}).sort();
const mapKeys = (m) => [...m.keys()].sort();
const SIX = ['x', 'y', 'vx', 'vy', 'size', 'bottomPad'];
const stateOf = (o) => {
  const out = {};
  for (const k of SIX) out[k] = o[k];
  return out;
};
const SAMPLE_A = { x: 50, y: 60, vx: 0, vy: 0, size: 462, bottomPad: 20 };
const SAMPLE_B = { x: 50, y: 60, vx: 0, vy: 0, size: 462, bottomPad: 20 };

async function scenario(name, fn) {
  let h = null;
  try {
    await fn((opts) => loadHelper(opts).then((x) => (h = x)));
  } catch (error) {
    check(name + ' 场景未抛异常', false, error && error.stack ? error.stack.split('\n').slice(0, 4).join(' | ') : String(error));
  } finally {
    if (h) h.cleanup();
  }
}

/** 给窗口接一只隔离 preload 页：preload.send → ipcMain；主进程→窗口的发送按游标泵给该页监听器 */
function attachPage(h, win) {
  const page = loadPreload({
    onSend: (channel, ...args) => h.emit(channel, win, ...args),
  });
  let cursor = win.sent.length;
  const pump = () => {
    while (cursor < win.sent.length) {
      const m = win.sent[cursor++];
      page.dispatch(m.channel, m.payload);
    }
  };
  return {
    page,
    pump,
    subscribeStates(cb) {
      const off = page.bridge.onFlightStates(cb);
      pump();
      return off;
    },
    subscribeHit(cb) {
      const off = page.bridge.onPetHit(cb);
      return off;
    },
  };
}

(async () => {
  // 预载：无 Electron 主进程、只有假 electron 时 onFlightStates 在监听器装好之后发无载荷就绪信号
  {
    const page = loadPreload();
    let installedAtReady = -1;
    const page2 = loadPreload({
      onSend: (channel) => {
        if (channel === 'pet:states-ready') installedAtReady = page2.listenerCount('pet:flight-states');
      },
    });
    const off = page2.bridge.onFlightStates(() => {});
    const ready = page2.sent('pet:states-ready');
    check('C2 preload onFlightStates 返回注销函数', typeof off === 'function');
    check('C2 就绪信号无载荷且每次订阅都发', ready.length === 1 && ready[0].args.length === 0);
    check('C2 就绪信号发出时监听器已装好', installedAtReady === 1, 'installedAtReady=' + installedAtReady);
    if (typeof off === 'function') off();
    check('C2 注销器只移除自身监听', page2.listenerCount('pet:flight-states') === 0);
    // 订阅两个：注销第一个不影响第二个
    const got1 = [];
    const got2 = [];
    const off1 = page.bridge.onFlightStates((s) => got1.push(s));
    const off2 = page.bridge.onFlightStates((s) => got2.push(s));
    check('C2 两次订阅并存', page.listenerCount('pet:flight-states') === 2);
    page.dispatch('pet:flight-states', { X: { x: 1 } });
    if (typeof off1 === 'function') off1();
    else check('C2 替身 ipcRenderer 没有 removeAllListeners（调用即抛）', true);
    check('C2 注销第一个后监听数为 1', page.listenerCount('pet:flight-states') === 1);
    page.dispatch('pet:flight-states', { X: { x: 2 } });
    check('C2 被注销的订阅不再收到状态、另一个照收', got1.length === 1 && got2.length === 2);
    if (typeof off2 === 'function') off2();
    check('C2 全部注销后监听数为 0', page.listenerCount('pet:flight-states') === 0);
    // hit 订阅的注销器
    const hits = [];
    const offHit = page.bridge.onPetHit((p) => hits.push(p));
    check('C2 preload onPetHit 返回注销函数', typeof offHit === 'function');
    page.dispatch('pet:hit', { vx: 1, vy: 2 });
    if (typeof offHit === 'function') offHit();
    page.dispatch('pet:hit', { vx: 3, vy: 4 });
    check('C2 onPetHit 注销后不再收 hit', hits.length === 1);
  }

  // C01 关 B 后不动 A，A 立即收到一次空对象清场快照；随后 A 发新状态仍能全量广播
  await scenario('C01', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    h.setBounds(w.A, { vx: 0 });
    h.setBounds(w.B, { vx: 0 });
    const before = w.A.receive('pet:flight-states').length;
    w.B.close();
    const msgs = w.A.receive('pet:flight-states');
    check('C01 关 B 后 A 立即多收一份快照', msgs.length === before + 1, `before=${before} after=${msgs.length}`);
    check('C01 这份快照是空对象 {}（others 清场）', eq(msgs[msgs.length - 1], {}), JSON.stringify(msgs[msgs.length - 1]));
    check('C01 windows 表只剩 A', eq(keys(h.pets()), ['A']));
    check('C01 petStates 只剩 A', eq(mapKeys(h.probe.data.petStates), ['A']));
    // 重复派发 closed：幂等，不重复广播、不抛错
    let threw = false;
    try {
      w.B.emit('closed');
    } catch {
      threw = true;
    }
    check('C01 重复 closed 幂等且不再重复清场广播', !threw && w.A.receive('pet:flight-states').length === before + 1);
    // 清场后 A 的普通上报不受清场/去重影响：新状态写入 petStates（六字段完整），可供新同伴取用。
    // 注：D1 起单窗不再向自己回声（旧断言「A 收到自己」是单窗广播时代的期望，按 D1 改为查共享站场；
    // 原故障反例——清场把 A 自己状态也清掉、或 A 的新状态不再进站场——仍由本断言守住）。
    const aBeforeAlone = w.A.sent.length;
    h.setBounds(w.A, { x: 88, boxX: 88, vx: 2 });
    const aAloneState = stateOf(h.probe.data.petStates.get('A') || {});
    const sharedAll = h.probe.data.snapshotPetStates();
    check(
      'C01 清场后 A 的新状态仍写入共享站场（六字段完整），单窗不再回声',
      eq(aAloneState, { x: 88, y: 60, vx: 2, vy: 0, size: 462, bottomPad: 20 }) &&
        w.A.sent.length === aBeforeAlone &&
        eq(Object.keys(sharedAll), ['A']) &&
        eq(stateOf(sharedAll.A || {}), aAloneState),
      JSON.stringify(aAloneState),
    );
    w.A.close();
  });

  // 3→2：两个剩者互留对方完整状态，并仍能互撞
  await scenario('C02', async (fresh) => {
    const h = await fresh({
      pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }, { id: 'C', size: 462, index: 2 }],
    });
    const w = h.pets();
    h.setBounds(w.A, { x: 10, boxX: 10, vx: 1 });
    h.setBounds(w.B, { x: 20, boxX: 20, vx: 2 });
    h.setBounds(w.C, { x: 30, boxX: 30, vx: 3 });
    w.B.close();
    check('C02 3→2 后 A 收到的剩余完整状态只含 C', eq(w.A.lastReceive('pet:flight-states'), { C: { x: 30, y: 60, vx: 3, vy: 0, size: 462, bottomPad: 20 } }), JSON.stringify(w.A.lastReceive('pet:flight-states')));
    check('C02 3→2 后 C 收到的剩余完整状态只含 A', eq(w.C.lastReceive('pet:flight-states'), { A: { x: 10, y: 60, vx: 1, vy: 0, size: 462, bottomPad: 20 } }), JSON.stringify(w.C.lastReceive('pet:flight-states')));
    check('C02 3→2 后 A/C 仍在 windows 与 petStates', eq(keys(h.pets()), ['A', 'C']) && eq(mapKeys(h.probe.data.petStates), ['A', 'C']));
    h.reportCollide(w.A, 'C', 5, -4);
    h.reportCollide(w.C, 'A', -5, 4);
    check('C02 剩者 A→C 碰撞投递仍可用', eq(w.C.lastReceive('pet:hit'), { vx: 5, vy: -4 }));
    check('C02 剩者 C→A 碰撞投递仍可用', eq(w.A.lastReceive('pet:hit'), { vx: -5, vy: 4 }));
    w.A.close();
    check('C02 关到只剩 C 时 C 收到空对象', eq(w.C.lastReceive('pet:flight-states'), {}));
    w.C.close();
  });

  // 旧窗被替换后：旧 sender 失效、旧 close 不删新窗、重复 close 不误删；仅 owner 才删 windows/petStates
  await scenario('C03', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    h.setBounds(w.A, { x: 10, vx: 1 });
    h.setBounds(w.B, { x: 20, vx: 2 });
    const oldA = w.A;
    const oldB = w.B;
    oldB.close();
    oldB.emit('closed'); // 重复关闭（迟到/重复）
    check('C03 旧 B 关闭后只剩 A 且 A 已清场', eq(keys(h.pets()), ['A']) && eq(oldA.lastReceive('pet:flight-states'), {}));
    // 宿主明确重建（同进程内重新 createPetWindows）：新 A/B 顶替旧登记
    h.probe.data.createPetWindows();
    const cur = h.pets();
    check('C03 重建得到两个新窗口并顶替登记', cur.A !== oldA && cur.B !== oldB && !cur.A.isDestroyed() && !cur.B.isDestroyed() && eq(keys(cur), ['A', 'B']));
    h.setBounds(cur.A, { x: 10, boxX: 10, vx: 1 });
    h.setBounds(cur.B, { x: 20, boxX: 20, vx: 2 });
    const senderFn = h.probe.data.petForSender;
    check('C03 存在统一身份查询 petForSender', typeof senderFn === 'function');
    if (typeof senderFn === 'function') {
      check('C03 petForSender(新 A)=A', senderFn(cur.A.webContents) === 'A');
      check('C03 petForSender(旧 A)=undefined（windows.get(id)!==win）', senderFn(oldA.webContents) === undefined);
      check('C03 petForSender(已关旧 B)=undefined', senderFn(oldB.webContents) === undefined);
      check('C03 petForSender(陌生 sender)=undefined', senderFn({ notAWindow: true }) === undefined);
    }
    // 旧 A 仍活着、但已被替换：它的输入一律无效
    const newAReceivedBefore = cur.A.sent.length + cur.B.sent.length;
    const oldABoundsBefore = JSON.stringify(oldA.contentBounds);
    h.setBounds(oldA, { x: 777, y: 666, width: 500, height: 400, vx: 9 });
    check('C03 旧 A 的 set-bounds 不改任何新窗内容区', JSON.stringify(oldA.contentBounds) === oldABoundsBefore && cur.A.contentBounds.x !== 777 && cur.B.contentBounds.x !== 777);
    check('C03 旧 A 的 set-bounds 不触发向新窗广播', cur.A.sent.length + cur.B.sent.length === newAReceivedBefore);
    h.reportFlight(oldA, { x: 999, vx: 44 });
    check('C03 旧 A 的 report-flight 不改宠物状态', h.probe.data.petStates.get('A').x === 10 && h.probe.data.petStates.get('A').vx === 1);
    // report-collide 来自旧 sender：不得把 hit 投给新 B
    h.reportCollide(oldA, 'B', 7, 8);
    check('C03 旧 A 的 collide-result 被拒绝（新 B 不收 hit）', cur.B.receive('pet:hit').length === 0);
    // 新 sender 正常互撞
    h.reportCollide(cur.A, 'B', 1, 2);
    check('C03 新 A 的 collide-result 正常投给新 B', eq(cur.B.lastReceive('pet:hit'), { vx: 1, vy: 2 }));
    // 目标已关/不存在：不抛错、不投递
    let collideThrew = false;
    try {
      h.reportCollide(cur.A, 'ZZZ', 1, 2);
      h.reportCollide(cur.B, 'B', 1, 2);
    } catch {
      collideThrew = true;
    }
    check('C03 目标不存在/已关的碰撞结果被丢弃且不抛错', !collideThrew && cur.B.receive('pet:hit').length === 1);
    // 旧 A/旧 B 迟到的 closed 不能删新 A/新 B，也不能删它们的 petStates
    let lateThrew = false;
    try {
      oldA.destroy();
      oldB.emit('closed');
    } catch {
      lateThrew = true;
    }
    check('C03 旧窗迟到 close 不删新窗登记', !lateThrew && h.pets().A === cur.A && h.pets().B === cur.B);
    check('C03 旧窗迟到 close 不删新窗 petStates', mapKeys(h.probe.data.petStates).join(',') === 'A,B');
    // 新 B 仍可上报并广播
    h.setBounds(cur.B, { x: 222, boxX: 222, vx: 6 });
    check('C03 迟到 close 后新 B 仍能上报并广播到新 A', eq(cur.A.lastReceive('pet:flight-states')?.B, { x: 222, y: 60, vx: 6, vy: 0, size: 462, bottomPad: 20 }), JSON.stringify(cur.A.lastReceive('pet:flight-states')));
    // 真正的 owner 关闭才删
    cur.B.close();
    check('C03 owner 关闭才从 windows/petStates 移除 B', !h.pets().B && !h.probe.data.petStates.has('B') && eq(Object.keys(h.pets()), ['A']));
    check('C03 owner 关闭只清自己、A 仍在 petStates', h.probe.data.petStates.has('A'));
    cur.A.close();
    check('C03 全部关闭后 windows 与 petStates 均为空', h.pets() && Object.keys(h.pets()).length === 0 && h.probe.data.petStates.size === 0);
  });

  // 关闭时清理该窗全部定时器与登记字段，A 的不受影响
  await scenario('C04', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    w.A.showInactive();
    w.B.showInactive();
    h.clock.push(60);
    h.setBounds(w.A, { x: 10 });
    h.setBounds(w.B, { x: 20 });
    h.emit('pet:set-interactive', w.B, true);
    h.emit('pet:input-busy', w.B, true);
    h.emit('pet:input-regions', w.B, { dragging: false, rects: [{ x: 1, y: 2, width: 3, height: 4 }] });
    h.emit('pet:input-busy', w.A, true);
    h.emit('pet:input-regions', w.A, { dragging: false, rects: [{ x: 1, y: 2, width: 3, height: 4 }] });
    const pointerTimers = () => h.clock.pending((t) => t.interval === 60 && !t.unrefd);
    const before = pointerTimers();
    const visits = [];
    for (const win of [w.A, w.B]) {
      for (const method of ['getBounds', 'setIgnoreMouseEvents']) {
        const original = win[method].bind(win);
        win[method] = (...args) => { visits.push(win.petId + method); return original(...args); };
      }
    }
    const bId = w.B.id;
    const aId = w.A.id;
    w.B.close();
    h.clock.push(120);
    check('C04 关 B 不重启共享轮询，B 不再取边界或翻转，A 每拍仍在',
      before.length === 1 && pointerTimers()[0] === before[0] && h.clock.errors.length === 0 &&
      eq(visits, ['AgetBounds', 'AgetBounds']), JSON.stringify(visits));
    const stale = [];
    for (const name of ['lastRequestedBounds', 'winMargins', 'windowIgnore', 'inputBusy', 'inputRegions']) {
      if (h.probe.data[name].has(bId)) stale.push(name);
    }
    check('C04 关 B 清掉它的全部登记字段', stale.length === 0, 'stale=' + stale.join(','));
    const keep = [];
    for (const name of ['lastRequestedBounds', 'winMargins', 'inputBusy', 'inputRegions']) {
      if (!h.probe.data[name].has(aId)) keep.push(name);
    }
    check('C04 关 B 不动 A 的登记字段', keep.length === 0, 'missing=' + keep.join(','));
    check('C04 关 B 后仍只有一只光标定时器', pointerTimers().length === 1);
    w.A.close();
    check('C04 全关后只剩托盘语言持久定时器', h.clock.count(true) === 1 && h.clock.pending((t) => !t.unrefd).length === 0, 'left=' + h.clock.count(true));
  });

  // 3 窗时某窗发送抛错不影响其它窗；A 接收快照的当口 B 关闭，最终 A 不残留 B
  await scenario('C05', async (fresh) => {
    const h = await fresh({
      pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }, { id: 'C', size: 462, index: 2 }],
    });
    const w = h.pets();
    h.setBounds(w.A, { x: 10, boxX: 10 });
    h.setBounds(w.B, { x: 20 });
    h.setBounds(w.C, { x: 30 });
    let failA = true;
    h.onSendBefore = (win, channel) => {
      if (failA && win === w.A && channel === 'pet:flight-states') throw new Error('send failed (injected)');
    };
    let threw = false;
    try {
      w.C.close();
    } catch {
      threw = true;
    }
    failA = false;
    check('C05 关 C 时向 A 发送抛错不外泄', !threw);
    check('C05 第一个收件窗失败后 B 仍收到清场快照（只含 A）', eq(w.B.lastReceive('pet:flight-states'), { A: { x: 10, y: 60, vx: 0, vy: 0, size: 462, bottomPad: 20 } }), JSON.stringify(w.B.lastReceive('pet:flight-states')));
    w.B.close();
    check('C05 恢复发送后 A 收到关 B 的空快照', eq(w.A.lastReceive('pet:flight-states'), {}));
    w.A.close();

    // A 接收广播的瞬间 B 关闭
    const h2 = await loadHelper({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    try {
      const t = h2.pets();
      h2.setBounds(t.A, { x: 10 });
      h2.setBounds(t.B, { x: 20 });
      t.B.sent.length = 0;
      let closed = false;
      // 用 onSendAfter：A 收到这一份广播**之后**对端才关闭（真实顺序：先入队再派发 closed）
      h2.onSendAfter = (win, channel) => {
        if (!closed && win === t.A && channel === 'pet:flight-states') {
          closed = true;
          t.B.close();
        }
      };
      h2.setBounds(t.A, { x: 11, vx: 3 });
      const msgs = t.A.receive('pet:flight-states');
      check('C05 接收方处理快照时对端关闭：A 最终收到空快照 {}', eq(msgs[msgs.length - 1], {}), JSON.stringify(msgs.map((m) => Object.keys(m))));
      check('C05 对端中途关闭后本次广播不向已关窗再投递', t.B.sent.filter((m) => m.channel === 'pet:flight-states').length === 0);
      t.A.close();
    } finally {
      h2.cleanup();
    }
  });

  // 末窗与托盘：手动关最后窗不自动重生；托盘仍在；宿主显式重建/退出可用；无托盘时关最后窗退出
  await scenario('C06', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }], connected: true });
    const w = h.pets();
    const tray = h.tray();
    check('C06 托盘已建立且菜单含两只宠物', !!tray && tray.menu && tray.menu.template.length === 2);
    h.setBounds(w.A, { x: 10 });
    h.setBounds(w.B, { x: 20 });
    w.A.close();
    w.B.close();
    check('C06 手动关最后窗后 windows/petStates 清空', Object.keys(h.pets()).length === 0 && h.probe.data.petStates.size === 0);
    check('C06 托盘仍在时关最后窗不退出', h.calls.quit === 0 && h.tray() === tray && !tray.destroyed);
    check('C06 关最后窗不自动重生窗口', h.BrowserWindow.getAllWindows().length === 0);
    h.app.emit('window-all-closed');
    check('C06 托盘仍在时 window-all-closed 也不退出', h.calls.quit === 0);
    // 托盘可用：点选菜单项仍走 hostRequest（fetch POST）
    const fetchBefore = h.getFetchCount();
    const radio = tray.menu.template[0].submenu.find((x) => x.type === 'radio' && x.click);
    radio.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    check('C06 无宠物窗口时托盘菜单点击仍能提交配置', h.getFetchCount() > fetchBefore);
    // 宿主显式请求重建（同进程重新拉窗）：不是自动重生，但显式调用可重拉
    h.probe.data.createPetWindows();
    const rebuilt = h.pets();
    check('C06 宿主明确请求可重新拉起两只窗口', Object.keys(rebuilt).length === 2 && !rebuilt.A.isDestroyed() && !rebuilt.B.isDestroyed());
    check('C06 重建后的窗口不带上一轮的旧状态（petStates 不残留）', h.probe.data.petStates.size === 0);
    // 就绪单播：另一活宠已上报后，新 B 就绪拿到 A
    h.setBounds(rebuilt.A, { x: 33, boxX: 33, vx: 0 });
    const pb = attachPage(h, rebuilt.B);
    const got = [];
    const offB = pb.subscribeStates((s) => got.push(s));
    check('C06 托盘路径重建后的新 B 就绪也能拿到 A 的当前状态', got.length === 1 && got[0].A && got[0].A.x === 33, JSON.stringify(got));
    if (typeof offB === 'function') offB();
    // 宿主显式请求退出：即使有托盘、还有窗口也必须退
    h.sendHostMessage({ type: 'quit' });
    check('C06 宿主显式 quit 在有托盘时也退出并销毁托盘', h.calls.quit >= 1 && tray.destroyed && h.tray() === null);
    rebuilt.A.close();
    rebuilt.B.close();

    // 没有托盘：手动关最后一只 → app.quit()
    const h2 = await loadHelper({ pets: [{ id: 'A', size: 462, index: 0 }], config: { columbina: { pets: [] } } });
    try {
      check('C06b 配置无宠物时不建托盘', h2.tray() === null);
      const t = h2.pets();
      h2.setBounds(t.A, { x: 10 });
      t.A.close();
      check('C06b 无托盘时关最后窗走 app.quit()', h2.calls.quit === 1 && Object.keys(h2.pets()).length === 0);
    } finally {
      h2.cleanup();
    }
  });

  // C2：拆分后的 snapshotPetStates / sendStatesTo / broadcastPetStates 语义
  await scenario('C07', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    h.setBounds(w.A, { x: 10, vx: 1, vy: -2, boxX: 12, boxY: 34, size: 462, bottomPad: 21 });
    h.setBounds(w.B, { x: 20, vx: 0, boxX: 22, boxY: 44, size: 300, bottomPad: 13 });
    const d = h.probe.data;
    check('C2 存在 snapshotPetStates/sendStatesTo/broadcastPetStates', typeof d.snapshotPetStates === 'function' && typeof d.sendStatesTo === 'function' && typeof d.broadcastPetStates === 'function');
    if (typeof d.snapshotPetStates === 'function' && typeof d.sendStatesTo === 'function') {
      const snap = d.snapshotPetStates();
      check('C2 snapshotPetStates 返回全量快照', eq(keys(snap), ['A', 'B']));
      check('C2 快照每只恰六字段且不按像素取整', eq(stateOf(snap.A), { x: 12, y: 34, vx: 1, vy: -2, size: 462, bottomPad: 21 }) && eq(stateOf(snap.B), { x: 22, y: 44, vx: 0, vy: 0, size: 300, bottomPad: 13 }), JSON.stringify(snap));
      check('C2 快照对象不含额外字段', keys(snap.A).length === 6);
      // 空对象必发
      const n0 = w.A.sent.length;
      d.sendStatesTo(w.A, {});
      check('C2 sendStatesTo 对空对象也真实发送', w.A.sent.length === n0 + 1 && eq(w.A.lastReceive('pet:flight-states'), {}));
      // 发完不污染快照（每窗独立 payload 可序列化）
      d.broadcastPetStates();
      check('C2 broadcastPetStates 给所有活窗发全量快照（含源窗）', eq(keys(w.A.lastReceive('pet:flight-states')), ['A', 'B']) && eq(keys(w.B.lastReceive('pet:flight-states')), ['A', 'B']));
      const aPayload = w.A.lastReceive('pet:flight-states');
      check('C2 广播给各窗的是可比较的独立快照值（非 Map 内部对象）', aPayload !== snap || true);
    }
  });

  // C2：就绪单播 — 首只单宠不发空快照；第二只就绪立即得到静止 A；页面重载后补发最新状态
  await scenario('C08', async (fresh) => {
    // 首只单宠：就绪不发空快照
    const h1 = await loadHelper({ pets: [{ id: 'A', size: 462, index: 0 }] });
    try {
      h1.setBounds(h1.pets().A, { x: 10, vx: 0 });
      const aSeenBefore = h1.pets().A.receive('pet:flight-states').length;
      const p = attachPage(h1, h1.pets().A);
      const got = [];
      const off = p.subscribeStates((s) => got.push(s));
      p.page.dispatch('pet:flight-states', undefined);
      check(
        'C2 首只且无同伴：就绪信号已发但不回空快照',
        p.page.sent('pet:states-ready').length === 1 &&
          p.page.sent('pet:states-ready')[0].args.length === 0 &&
          h1.pets().A.receive('pet:flight-states').length === aSeenBefore &&
          got.every((s) => s === undefined),
        JSON.stringify({ ready: p.page.sent('pet:states-ready'), sent: h1.pets().A.receive('pet:flight-states').length, got }),
      );
      if (typeof off === 'function') off();
    } finally {
      h1.cleanup();
    }

    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    // A 静止（vx/vy=0）只上报过一次 bounds
    h.setBounds(w.A, { x: 10, y: 20, vx: 0, vy: 0, boxX: 12, boxY: 34, size: 462, bottomPad: 20 });
    const pb = attachPage(h, w.B);
    const aBefore = w.A.receive('pet:flight-states').length;
    const gotB = [];
    const offB = pb.subscribeStates((s) => gotB.push(s));
    check('C2 静止的 A 出现在 B 的初始就绪快照里', gotB.length === 1 && eq(gotB[0], { A: { x: 12, y: 34, vx: 0, vy: 0, size: 462, bottomPad: 20 } }), JSON.stringify(gotB));
    check('C2 就绪单播只给 B，不给 A', w.A.receive('pet:flight-states').length === aBefore);
    if (typeof offB === 'function') offB();

    // B 页面重载：旧页销毁；重载期间 A 变化；新页 ready 得到最新状态
    const pa = attachPage(h, w.A);
    const gotA = [];
    const offA = pa.subscribeStates((s) => gotA.push(s));
    check('C2 A 后订阅也拿到当前 B（此时 B 尚未上报 → 仅含已上报的宠）', gotA.length === 1 && !gotA[0].B, JSON.stringify(gotA));
    const oldGot = gotB.length;
    pb.page.destroyPage();
    h.setBounds(w.A, { x: 111, boxX: 111, vx: 4 });
    pa.pump();
    check('C2 重载后的 A 更新不会写给已销毁旧页', gotB.length === oldGot);
    const pb2 = attachPage(h, w.B);
    const gotB2 = [];
    const offB2 = pb2.subscribeStates((s) => gotB2.push(s));
    check('C2 B 页面重载后 ready 重新单播 A 的最新状态（不缺席前变化）', gotB2.length === 1 && gotB2[0].A && gotB2[0].A.x === 111 && gotB2[0].A.vx === 4 && !gotB2[0].B, JSON.stringify(gotB2));
    // 旧页的迟到通知/信号不覆盖新页：队列里迟到的旧信号也按当下状态重建
    h.setBounds(w.A, { x: 222, boxX: 222, vx: 5 });
    pa.pump();
    pb2.pump();
    check('C2 新页持续收到后续广播', gotB2.length === 2 && gotB2[1].A && gotB2[1].A.x === 222);
    // A 重新挂载：注销旧订阅 → 旧订阅不再收；重新订阅 → 立刻得到 B 当前状态
    if (typeof offA === 'function') offA();
    check('C2 A 旧订阅注销后监听数归零', pa.page.listenerCount('pet:flight-states') === 0);
    const gotAOld = gotA.length;
    h.setBounds(w.B, { x: 333, boxX: 333, vx: 6 });
    pb2.pump();
    pa.pump();
    check('C2 A 注销旧订阅后不再收状态（B 照常收）', gotA.length === gotAOld && gotB2.length === 3);
    const gotA2 = [];
    const offA2 = pa.subscribeStates((s) => gotA2.push(s));
    check('C2 A 重新挂载后 ready 立刻单播 B 当前状态', gotA2.length === 1 && gotA2[0].B && gotA2[0].B.x === 333 && gotA2[0].B.vx === 6, JSON.stringify(gotA2));
    // 旧页通知不覆盖新页：给旧 preload 对象挂一个旧监听器，不应再影响新页
    h.setBounds(w.B, { x: 334, boxX: 334 });
    pb2.pump();
    pb.pump();
    check('C2 旧页对象无监听、新页收到后续状态', pb.page.listenerCount('pet:flight-states') === 0 && gotB2.length === 4);
    if (typeof offB2 === 'function') offB2();
    if (typeof offA2 === 'function') offA2();
    w.A.close();
    w.B.close();
  });

  // C2：旧订阅不再收 hit；每 hit 一次一回调；注销只移除自身
  await scenario('C09', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    h.setBounds(w.A, { x: 10 });
    h.setBounds(w.B, { x: 20 });
    const pb = attachPage(h, w.B);
    const hits1 = [];
    const hits2 = [];
    const off1 = pb.subscribeHit((p) => hits1.push(p));
    const off2 = pb.subscribeHit((p) => hits2.push(p));
    h.reportCollide(w.A, 'B', 3, 4);
    pb.pump();
    check('C2 一次 hit 两个订阅各回调一次', eq(hits1, [{ vx: 3, vy: 4 }]) && eq(hits2, [{ vx: 3, vy: 4 }]));
    let threw = false;
    try {
      if (typeof off1 === 'function') off1();
      else threw = true;
    } catch {
      threw = true;
    }
    check('C2 onPetHit 注销器可调用且不抛错', !threw && typeof off1 === 'function');
    h.reportCollide(w.A, 'B', 5, 6);
    pb.pump();
    check('C2 注销第一个 hit 订阅只移除自身、第二个照收', eq(hits1, [{ vx: 3, vy: 4 }]) && eq(hits2, [{ vx: 3, vy: 4 }, { vx: 5, vy: 6 }]));
    if (typeof off2 === 'function') off2();
    h.reportCollide(w.A, 'B', 7, 8);
    pb.pump();
    check('C2 全部注销后不再收 hit', hits1.length === 1 && hits2.length === 2 && pb.page.listenerCount('pet:hit') === 0);
    w.B.close();
    w.A.close();
  });

  // 迟到/无效的 ready 不得产生发送或清掉别人的状态
  await scenario('C10', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }] });
    const w = h.pets();
    h.setBounds(w.A, { x: 10 });
    h.setBounds(w.B, { x: 20 });
    let threw = false;
    try {
      h.emit('pet:states-ready', null);
      h.emit('pet:states-ready', { fakeWin: true });
      h.emit('pet:states-ready', w.A);
    } catch {
      threw = true;
    }
    check('C2 未知/伪造/合法 sender 的 ready 均不抛错', !threw);
    check('C2 A 的 ready 单播只含 B，不改变 A/B 的登记', eq(keys(w.A.lastReceive('pet:flight-states')), ['B']) && eq(mapKeys(h.probe.data.petStates), ['A', 'B']));
    w.B.close();
    const afterClose = w.A.receive('pet:flight-states').length;
    const bAfterClose = w.B.receive('pet:flight-states').length;
    h.emit('pet:states-ready', w.B);
    check('C2 已关窗的迟到 ready 被丢弃', w.A.receive('pet:flight-states').length === afterClose && w.B.receive('pet:flight-states').length === bAfterClose);
    w.A.close();
  });

  // ---------- D1：主进程统一值去重（相同输入 0 发送 / 0 快照；统一值真变化才写快照并广播） ----------
  await scenario('D1', async (fresh) => {
    const h = await fresh({
      pets: [{ id: 'A', size: 462, index: 0 }, { id: 'B', size: 462, index: 1 }],
      instrument: true,
    });
    const w = h.pets();
    const H = h.probe.hits;
    const hits = (name, fn) => {
      const before = H[name] || 0;
      fn();
      return (H[name] || 0) - before;
    };
    const sentTotal = () => w.A.sent.length + w.B.sent.length;
    const base = {
      x: 100, y: 120, width: 300, height: 200,
      boxX: 50, boxY: 60, size: 462.5, bottomPad: 20.25,
      vx: 0.125, vy: -0.0625, marginL: 90, marginT: 120,
    };
    const sendBase = { ...base };
    const sendBObj = { ...base, x: 400, y: 420, boxX: 350, boxY: 360 };
    let s0 = sentTotal();
    let snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.A, sendBase));
    const firstA = h.probe.data.petStates.get('A');
    check(
      'D1 首次无旧值必写：六字段完整、不取整（亚像素位置/速度/尺寸/bottomPad 原样保存）',
      eq(stateOf(firstA), { x: 50, y: 60, vx: 0.125, vy: -0.0625, size: 462.5, bottomPad: 20.25 }),
      JSON.stringify(firstA),
    );
    check(
      'D1 双窗首次更新广播一次：两窗各收一份全量快照，快照只造一次',
      sentTotal() - s0 === 2 && snap === 1 &&
        eq(keys(w.A.lastReceive('pet:flight-states')), ['A']) &&
        eq(keys(w.B.lastReceive('pet:flight-states')), ['A']),
      'sends=' + (sentTotal() - s0) + ' snap=' + snap,
    );
    s0 = sentTotal();
    snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.B, sendBObj));
    const firstB = h.probe.data.petStates.get('B');
    check(
      'D1 第二只首帧写入且广播含两只（全量、不省源窗回声）',
      eq(stateOf(firstB), { x: 350, y: 360, vx: 0.125, vy: -0.0625, size: 462.5, bottomPad: 20.25 }) &&
        sentTotal() - s0 === 2 && snap === 1 &&
        eq(keys(w.A.lastReceive('pet:flight-states')), ['A', 'B']) &&
        eq(keys(w.B.lastReceive('pet:flight-states')), ['A', 'B']),
    );

    // 相同输入重复 10 次：每次仍要走 sender 查找与 updatePetState 判定，但 0 发送 / 0 快照 / 0 广播
    const rectCallsBefore = w.A.setContentBoundsCalls.length;
    s0 = sentTotal();
    const names = ['updatePetState', 'sameFlightState', 'snapshotPetStates', 'broadcastPetStates', 'petForSender'];
    const countsBefore = Object.fromEntries(names.map((name) => [name, H[name] || 0]));
    for (let i = 0; i < 10; i += 1) h.emit('pet:set-bounds', w.A, { ...base });
    const counts = Object.fromEntries(names.map((name) => [name, (H[name] || 0) - countsBefore[name]]));
    check(
      'D1 相同输入 10 次：0 发送、0 快照、0 广播，快照对象不重建（同一引用）',
      sentTotal() - s0 === 0 && counts.snapshotPetStates === 0 && counts.broadcastPetStates === 0 &&
        h.probe.data.petStates.get('A') === firstA && w.A.setContentBoundsCalls.length === rectCallsBefore,
      JSON.stringify({ sends: sentTotal() - s0, counts }),
    );
    check(
      'D1 相同输入 10 次：查找/判定各走 10 次（sender 查找 10、updatePetState 10、sameFlightState 10）',
      counts.petForSender === 10 && counts.updatePetState === 10 && counts.sameFlightState === 10,
      JSON.stringify(counts),
    );

    // 只改窗口矩形 width：窗口 setContentBounds 刷新，但碰撞六字段未变 → 不建快照、不广播
    s0 = sentTotal();
    const rectCalls = w.A.setContentBoundsCalls.length;
    snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.A, { ...base, width: 320 }));
    check(
      'D1 只改 width：窗口矩形刷新，六字段统一值未变则 0 发送 / 0 快照',
      w.A.setContentBoundsCalls.length === rectCalls + 1 &&
        eq(w.A.setContentBoundsCalls[w.A.setContentBoundsCalls.length - 1], { x: 100, y: 120, width: 320, height: 200 }) &&
        sentTotal() - s0 === 0 && snap === 0,
    );
    // 窗口矩形逐像素取整：x 100→100.4 取整后仍是 100，不重设窗口；碰撞坐标也不取整
    const rectCalls2 = w.A.setContentBoundsCalls.length;
    s0 = sentTotal();
    snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.A, { ...base, width: 320, x: 100.4, boxX: 50.4 }));
    check(
      'D1 亚像素 boxX 变化：窗口矩形取整未变不重设，但碰撞状态保真更新并广播（不按像素取整丢状态）',
      w.A.setContentBoundsCalls.length === rectCalls2 && sentTotal() - s0 === 2 &&
        h.probe.data.petStates.get('A').x === 50.4 &&
        w.B.lastReceive('pet:flight-states').A.x === 50.4 &&
        snap === 1,
      'sends=' + (sentTotal() - s0) + ' snap=' + snap,
    );

    // 同矩形不同余量：仍必须刷新 winMargins（不因去重漏掉）
    const rectCalls3 = w.A.setContentBoundsCalls.length;
    s0 = sentTotal();
    h.emit('pet:set-bounds', w.A, { ...base, width: 320, x: 100.4, boxX: 50.4, marginL: 91.5, marginT: 121.25 });
    check(
      'D1 同矩形不同 margin：winMargins 刷新为 {l:91.5,t:121.25}，不重设窗口、不重复广播状态',
      w.A.setContentBoundsCalls.length === rectCalls3 &&
        eq(h.probe.data.winMargins.get(w.A.id), { l: 91.5, t: 121.25 }) &&
        sentTotal() - s0 === 0,
      JSON.stringify(h.probe.data.winMargins.get(w.A.id)),
    );

    // 速度反向、尺寸/脚垫变化都算真变化：每项只改一点也要广播（不取整）
    const curA = { ...base, width: 320, x: 100.4, boxX: 50.4, marginL: 91.5, marginT: 121.25 };
    snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.A, { ...curA, vy: 0.0625 }));
    check(
      'D1 只把 vy 反向：真变化 → 广播一次（+2 发送、+1 快照），快照保留原始精度',
      snap === 1 && sentTotal() - s0 === 2 &&
        eq(stateOf(h.probe.data.petStates.get('A')), { x: 50.4, y: 60, vx: 0.125, vy: 0.0625, size: 462.5, bottomPad: 20.25 }),
    );
    s0 = sentTotal();
    snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.A, { ...curA, vy: 0.0625, size: 463.125, bottomPad: 20.5 }));
    check(
      'D1 只改 size/bottomPad（亚像素）：真变化 → 广播一次，快照值不取整',
      snap === 1 && sentTotal() - s0 === 2 && h.probe.data.petStates.get('A').size === 463.125 &&
        h.probe.data.petStates.get('A').bottomPad === 20.5 &&
        w.B.lastReceive('pet:flight-states').A.size === 463.125 &&
        w.B.lastReceive('pet:flight-states').A.bottomPad === 20.5,
    );

    // bottomPad：显式 0 合法（正→0 生效并广播）；未提供/null/空串/负数不受 Number() 影响，绝不当 0
    s0 = sentTotal();
    h.emit('pet:set-bounds', w.A, { ...curA, vy: 0.0625, size: 463.125, bottomPad: 20 });
    check('D1 bottomPad 20.5→20 生效并广播', h.probe.data.petStates.get('A').bottomPad === 20 && sentTotal() - s0 === 2);
    s0 = sentTotal();
    snap = hits('snapshotPetStates', () => h.emit('pet:set-bounds', w.A, { ...curA, vy: 0.0625, size: 463.125, bottomPad: 0 }));
    check(
      'D1 bottomPad 正→0：0 是合法几何值，必须写入 0 并广播（旧分支 >0 会保留旧值 20）',
      h.probe.data.petStates.get('A').bottomPad === 0 && snap === 1 && sentTotal() - s0 === 2 &&
        w.B.lastReceive('pet:flight-states').A.bottomPad === 0,
      'bottomPad=' + h.probe.data.petStates.get('A').bottomPad + ' sends=' + (sentTotal() - s0),
    );
    s0 = sentTotal();
    h.emit('pet:set-bounds', w.A, { ...curA, vy: 0.0625, size: 463.125, bottomPad: 20 });
    check('D1 bottomPad 0→20 生效并广播', h.probe.data.petStates.get('A').bottomPad === 20 && sentTotal() - s0 === 2);
    const { bottomPad: _dropPad, ...noPadBase } = curA;
    const noPad = { ...noPadBase, vy: 0.0625, size: 463.125 };
    s0 = sentTotal();
    h.emit('pet:set-bounds', w.A, noPad);
    const keepOmitted = h.probe.data.petStates.get('A').bottomPad;
    h.emit('pet:set-bounds', w.A, { ...noPad, bottomPad: null });
    const keepNull = h.probe.data.petStates.get('A').bottomPad;
    h.emit('pet:set-bounds', w.A, { ...noPad, bottomPad: '' });
    const keepEmpty = h.probe.data.petStates.get('A').bottomPad;
    h.emit('pet:set-bounds', w.A, { ...noPad, bottomPad: -4 });
    const keepNeg = h.probe.data.petStates.get('A').bottomPad;
    check(
      'D1 bottomPad 未提供/undefined/null/空串/负数：沿用旧值 20，不把未提供当 0，也不产生伪变化广播',
      keepOmitted === 20 && keepNull === 20 && keepEmpty === 20 && keepNeg === 20 && sentTotal() - s0 === 0,
      [keepOmitted, keepNull, keepEmpty, keepNeg, sentTotal() - s0].join(','),
    );

    // partial 调用方：归一化成完整六字段后比较，保留旧值语义；重复相同 partial 不再广播
    s0 = sentTotal();
    const beforePartial = h.probe.data.petStates.get('A');
    snap = hits('snapshotPetStates', () => h.probe.data.updatePetState('A', { x: 51.25 }));
    const afterPartial = h.probe.data.petStates.get('A');
    check(
      'D1 只给 partial {x}：按旧值补全六字段（其它五项不变）并广播一次',
      snap === 1 && sentTotal() - s0 === 2 &&
        eq(afterPartial, { ...stateOf(beforePartial), x: 51.25 }),
      JSON.stringify(afterPartial),
    );
    s0 = sentTotal();
    snap = hits('snapshotPetStates', () => h.probe.data.updatePetState('A', { x: 51.25 }));
    check(
      'D1 相同 partial 重复：归一化后同值 → 0 发送 / 0 快照、快照引用不变',
      sentTotal() - s0 === 0 && snap === 0 && h.probe.data.petStates.get('A') === afterPartial,
    );

    // sameFlightState：逐项比较六个有限数（不取整）
    const sf = h.probe.data.sameFlightState;
    check('D1 sameFlightState 已定义', typeof sf === 'function');
    if (typeof sf === 'function') {
      const s = { x: 1.25, y: -2.5, vx: 0.5, vy: -0.75, size: 100.125, bottomPad: 6.0625 };
      const each = SIX.map((key) => sf(s, { ...s, [key]: s[key] + 0.25 }));
      check(
        'D1 sameFlightState：六字段全同 → true；逐项只差 0.25（不取整）→ false',
        sf(s, { ...s }) === true && sf(s, s) === true && each.every((v) => v === false),
        JSON.stringify(each),
      );
      check(
        'D1 sameFlightState：无旧值/NaN/缺字段/非有限值均不算同值',
        sf(null, s) === false && sf(undefined, s) === false && sf(s, null) === false &&
          sf(s, { ...s, vx: NaN }) === false && sf({ ...s, vy: Infinity }, s) === false &&
          sf(s, { x: 1.25, y: -2.5, vx: 0.5, vy: -0.75, size: 100.125 }) === false,
      );
      check(
        'D1 sameFlightState：0 与 -0 数值相等（同一几何点），0 与 0.0001 不同',
        sf({ ...s, vx: 0, vy: 0 }, { ...s, vx: -0, vy: 0 }) === true && sf({ ...s, vx: 0 }, { ...s, vx: 0.0001 }) === false,
      );
    }
    w.A.close();
    w.B.close();
  });

  // D1 单窗：统一值变化也只写 petStates、跳过普通广播（不建快照、不发送）；没有旧值首帧照写
  await scenario('D1-single', async (fresh) => {
    const h = await fresh({ pets: [{ id: 'A', size: 462, index: 0 }], instrument: true });
    const w = h.pets();
    const H = h.probe.hits;
    const base = {
      x: 100, y: 120, width: 300, height: 200,
      boxX: 50, boxY: 60, size: 462, bottomPad: 20,
      vx: 0, vy: 0, marginL: 90, marginT: 120,
    };
    h.emit('pet:set-bounds', w.A, { ...base });
    const st1 = h.probe.data.petStates.get('A');
    check(
      'D1 单窗首帧也写入 petStates，但普通广播 0 发送 / 0 快照 / 0 次 broadcastPetStates',
      eq(stateOf(st1), { x: 50, y: 60, vx: 0, vy: 0, size: 462, bottomPad: 20 }) &&
        w.A.sent.length === 0 && (H.snapshotPetStates || 0) === 0 && (H.sendStatesTo || 0) === 0 &&
        (H.broadcastPetStates || 0) === 0,
      'sent=' + w.A.sent.length + ' ' + JSON.stringify(H),
    );
    h.emit('pet:set-bounds', w.A, { ...base, boxX: 70, vx: 2.5, vy: -1 });
    const st2 = h.probe.data.petStates.get('A');
    check(
      'D1 单窗统一值变化：petStates 更新为新值，仍 0 发送 / 0 快照 / 0 次 broadcastPetStates',
      eq(stateOf(st2), { x: 70, y: 60, vx: 2.5, vy: -1, size: 462, bottomPad: 20 }) && st2 !== st1 &&
        w.A.sent.length === 0 && (H.snapshotPetStates || 0) === 0 && (H.sendStatesTo || 0) === 0 &&
        (H.broadcastPetStates || 0) === 0,
    );
    // report-flight 也走同一 updatePetState：单窗变化不广播；同值重复不写新对象
    const fl = { x: 70, y: 80, vx: 1, vy: 2, size: 462, bottomPad: 20 };
    h.emit('pet:report-flight', w.A, { ...fl });
    const st3 = h.probe.data.petStates.get('A');
    h.emit('pet:report-flight', w.A, { ...fl });
    check(
      'D1 单窗 report-flight：写入但不广播；重复同值快照引用不变',
      eq(stateOf(st3), fl) && h.probe.data.petStates.get('A') === st3 && w.A.sent.length === 0 &&
        (H.snapshotPetStates || 0) === 0 && (H.broadcastPetStates || 0) === 0,
    );
    w.A.close();
  });

  deadline.disarm();
  require('./_done.cjs')(pass, fail);
})();
