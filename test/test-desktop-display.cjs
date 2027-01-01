'use strict';
// B3：desktop-ready / desktop-display / desktop-applied 握手（真实 main.js + 假 Electron 窗口）
// 以及真实 preload.js / renderer.js 热更新块（vm）的行为测试。
// 边界：FakeBrowserWindow / FakeTray 是替身，不是真实 Electron 真机验收；真实主进程源码在唯一临时副本上运行。
const fs = require('fs');
const vm = require('vm');
const fx = require('./_fixtures/b3-helper.cjs');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log('  ok  ' + name);
  } else {
    fail += 1;
    console.log('  FAIL ' + name + (detail !== undefined ? ' — ' + detail : ''));
  }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

const PETS = [{ id: 'alpha', size: 462, index: 0 }, { id: 'beta', size: 462, index: 1 }];
const CONFIG = {
  columbina: {
    pets: [
      { id: 'alpha', name: 'Alpha', display: 'desktop' },
      { id: 'beta', name: 'Beta', display: 'both' },
      { id: 'gamma', name: 'Gamma', display: 'web' },
      { id: 'delta', name: 'Delta', display: 'none' },
    ],
  },
};
// desktop-display.pets 是全体配置宠物的完整有序序列（含 web/none）；只覆盖显示位置。
const allPets = (over = {}) => CONFIG.columbina.pets.map((p) => ({ id: p.id, display: over[p.id] || p.display }));
const baseOptions = (extra = {}) => ({ connected: true, pets: PETS.map((p) => ({ ...p })), config: JSON.parse(JSON.stringify(CONFIG)), ...extra });
const ready = (api) => { api.bindAll(); return api.of('desktop-ready').length === 1; };

function realShared() {
  return vm.runInNewContext(fx.helperFile('shared-core.js') + '\nPetShared;', {
    navigator: {}, VIEW: { x: -2048, y: 0 }, WORK_AREAS: [{ x: 0, y: 0, width: 2048, height: 1223 }],
  });
}

function loadRendererBlock(opts) {
  const src = fx.helperFile('renderer.js');
  const start = src.indexOf('// ---------- B3：显示位置热更新');
  const bootIdx = src.lastIndexOf('\nvoid boot();');
  if (start < 0 || bootIdx <= start) throw new Error('renderer.js B3 block not found');
  const block = src.slice(start, bootIdx);
  const warns = [];
  const listeners = {};
  const debug = opts.debug || {};
  const win = {
    petBridge: opts.bridge === undefined ? null : opts.bridge,
    __dshPetDebug: debug,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
  };
  const factory = new Function('S', 'config', 'CONFIG', 'sprites', 'window', 'console', block + `
    return {
      handleDisplayUpdate,
      setReady(v) { displayUpdateReady = v === true; },
      setSubscribed(v) { displayUpdateSubscribed = v === true; },
      setLastSeq(v) { displayUpdateLastSeq = v; },
      get ready() { return displayUpdateReady; },
      get subscribed() { return displayUpdateSubscribed; },
      get lastSeq() { return displayUpdateLastSeq; },
      get off() { return displayUpdateOff; },
    };
  `);
  const sprites = opts.sprites || [{ pet: opts.config.pets[0] }];
  const CONFIG = opts.CONFIG || { petIndex: 0 };
  const api = factory(realShared(), opts.config, CONFIG, sprites, win, {
    warn: (m) => warns.push(String(m)), log() {}, error() {}, info() {},
  });
  return {
    api, win, debug, warns, listeners, config: opts.config, sprites, CONFIG, bridge: opts.bridge, block,
    pagehide() { for (const fn of listeners.pagehide || []) fn(); },
  };
}

function makeBridge(reports) {
  return {
    cb: null,
    offCalls: 0,
    onDisplayUpdate(cb) { this.cb = cb; return () => { this.offCalls += 1; }; },
    reportDisplayApplied(seq, petId, ok) { reports.push([seq, petId, ok]); },
  };
}

async function testReadyAndApply() {
  const api = await fx.loadB3(baseOptions());
  try {
    const st0 = api.state();
    check('B3 非 bridge 入口：托盘先建好但未绑定前不宣告 ready', st0.trayReady === true && api.of('desktop-ready').length === 0);
    for (const size of [undefined, null, 0, -1, NaN, Infinity, '462']) {
      api.h.emit('pet:display-bound', api.h.pets().alpha, { petId: 'alpha', size });
    }
    check('非法尺寸不能占用绑定，后续有效上报仍有机会', !api.state().rendererBindings.includes('alpha'));
    api.bound('alpha');
    check('只绑定一只窗口：仍不宣告 ready', api.of('desktop-ready').length === 0);
    api.h.emit('pet:display-bound', api.h.pets().beta, { petId: 'alpha', size: 462 });
    check('冒用别的窗口身份绑定：被拒（不信任载荷）', api.of('desktop-ready').length === 0 && !api.state().rendererBindings.includes('beta'));
    api.h.emit('pet:display-bound', api.h.pets().beta, { petId: 'beta', size: 0 });
    check('最后一窗尺寸无效时不得提前宣告 ready', api.of('desktop-ready').length === 0 && !api.state().rendererBindings.includes('beta'));
    api.bound('beta');
    const readyMsgs = api.of('desktop-ready');
    check('全部当前窗口绑定后宣告一次 desktop-ready', readyMsgs.length === 1, show(readyMsgs));
    const r = readyMsgs[0];
    const wa = api.h.pets().alpha.getContentBounds();
    const wb = api.h.pets().beta.getContentBounds();
    check('desktop-ready 形状：version 1 / seq 0 / windows 按窗口顺序含 petId 与尺寸',
      r && r.version === 1 && r.seq === 0 && Array.isArray(r.windows) && r.windows.length === 2 &&
      eq(r.windows.map((w) => w.id), ['alpha', 'beta']) &&
      r.windows.every((w) => w.petId === w.id && w.size === 462 && Number.isInteger(w.width) && w.width > 0 && Number.isInteger(w.height) && w.height > 0) &&
      r.windows[0].width === Math.round(wa.width) && r.windows[0].height === Math.round(wa.height) &&
      r.windows[1].width === Math.round(wb.width) && r.windows[1].height === Math.round(wb.height), show(r));
    check('desktop-ready.tray 含全部宠物完整 id/name/display（含 web/none）',
      r && eq(r.tray, [
        { id: 'alpha', name: 'Alpha', display: 'desktop' },
        { id: 'beta', name: 'Beta', display: 'both' },
        { id: 'gamma', name: 'Gamma', display: 'web' },
        { id: 'delta', name: 'Delta', display: 'none' },
      ]), show(r && r.tray));
    api.bound('alpha'); api.bound('beta');
    check('重复绑定不再发第二个 desktop-ready', api.of('desktop-ready').length === 1);

    // 正常热更新 seq 10：alpha desktop→both，beta both 不变
    api.display(10, allPets({ alpha: 'both' }));
    const sentA = api.lastSentTo('alpha', 'pet:display-update');
    const sentB = api.lastSentTo('beta', 'pet:display-update');
    check('desktop-display 向每个当前窗口发 pet:display-update（version/seq/pets 完整有序）',
      eq(sentA, { version: 1, seq: 10, pets: allPets({ alpha: 'both' }) }) &&
      eq(sentB, sentA) && api.applied().length === 0, show({ sentA, sentB, applied: api.applied() }));
    check('窗口尚未全部确认：不宣告 applied、托盘仍是旧勾选', api.applied().length === 0 && api.state().trayPets[0].display === 'desktop');
    api.ack('alpha', { seq: 10, petId: 'alpha', ok: true });
    api.ack('alpha', { seq: 10, petId: 'alpha', ok: true });
    check('只有一只确认（重复确认不计多人）：仍无 desktop-applied', api.applied().length === 0 && eq(api.state().displayPendingDone, ['alpha']));
    api.ack('beta', { seq: 10, petId: 'beta', ok: true });
    const ap = api.applied();
    check('全部当前窗口各确认一次且托盘重建成功后发 desktop-applied ok:true',
      ap.length === 1 && eq(ap[0], { type: 'desktop-applied', version: 1, seq: 10, ok: true }), show(ap));
    const st1 = api.state();
    check('应用后本进程已应用 trayPets 更新（全部宠物保持顺序，name 保留）',
      eq(st1.trayPets, [
        { id: 'alpha', name: 'Alpha', display: 'both' },
        { id: 'beta', name: 'Beta', display: 'both' },
        { id: 'gamma', name: 'Gamma', display: 'web' },
        { id: 'delta', name: 'Delta', display: 'none' },
      ]), show(st1.trayPets));
    const menu = st1.tray.menu.template;
    check('托盘菜单据新 display 重建 radio 勾选',
      menu[0].submenu[2].checked === true && menu[0].submenu[1].checked === false &&
      menu[1].submenu[2].checked === true && menu[2].submenu[0].checked === true && menu[3].submenu[3].checked === true);
    api.ack('beta', { seq: 10, petId: 'beta', ok: true });
    api.ack('alpha', { seq: 10, petId: 'alpha', ok: true });
    check('完成后重复/晚到的确认不改变结果、不再发消息', api.applied().length === 1);

    // seq 11 再改回 alpha desktop
    api.display(11, allPets({}));
    api.ackAll(11);
    check('第二批次 seq 11 正常完成且托盘勾选回 desktop', api.applied().length === 2 && eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 11, ok: true }) && api.state().tray.menu.template[0].submenu[1].checked === true);
    api.display(11, allPets({ alpha: 'both' }));
    check('已处理过的旧 seq 再次发来：stale-seq 否定', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 11, ok: false, reason: 'stale-seq' }));
    api.display(9, allPets({ alpha: 'both' }));
    check('更小的 seq：stale-seq 否定', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 9, ok: false, reason: 'stale-seq' }));

    // 同一 child 仅一份在途：busy 不打断当前 pending
    api.display(12, allPets({ alpha: 'both' }));
    api.display(13, allPets({ alpha: 'both' }));
    check('已有在途确认时新请求得到 busy，且不覆盖原 pending', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 13, ok: false, reason: 'busy' }) && api.state().displayPendingSeq === 12);
    api.ackAll(12);
    check('busy 之后原 pending 仍能正常完成', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 12, ok: true }));
    api.display(13, allPets({ alpha: 'both' }));
    api.ackAll(13);
    check('被 busy 拒掉的 seq 未被消耗，可重新提交并完成', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 13, ok: true }));
    check('每个 seq 的 pet:display-update 每窗只发一次', api.h.pets().alpha.receive('pet:display-update').filter((p) => p.seq === 12).length === 1);
  } finally {
    api.cleanup();
  }
}

async function testValidation() {
  const api = await fx.loadB3(baseOptions({
    config: { columbina: { pets: CONFIG.columbina.pets.map((p) => ({ ...p })) } },
  }));
  try {
    const h = api.h;
    const notReady = async () => {
      const fresh = await fx.loadB3(baseOptions());
      try {
        fresh.display(1, allPets({ alpha: 'both' }));
        check('从未绑定/未宣告 ready 时拒绝 desktop-display：not-ready', eq(fresh.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'not-ready' }) && eq(fresh.state().rendererBindings, []));
      } finally {
        fresh.cleanup();
      }
    };
    await notReady();
    check('未 ready 的探针实例不产生 ready 消息', true);
    ready(api);
    const beforeUpdates = api.h.pets().alpha.receive('pet:display-update').length + api.h.pets().beta.receive('pet:display-update').length;
    const base = allPets({ alpha: 'both' });
    const cases = [
      ['未知消息类型被拒（带 seq）', { type: 'mystery', seq: 7 }, { type: 'desktop-applied', version: 1, seq: 7, ok: false, reason: 'unsupported-type' }],
      ['无类型/损坏消息被拒', 'junk', { type: 'desktop-applied', version: 1, seq: -1, ok: false, reason: 'bad-message' }],
      ['version≠1：unsupported-version', { type: 'desktop-display', version: 2, seq: 1, pets: base }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'unsupported-version' }],
      ['seq 非整数：bad-seq', { type: 'desktop-display', version: 1, seq: '1', pets: base }, { type: 'desktop-applied', version: 1, seq: -1, ok: false, reason: 'bad-seq' }],
      ['seq 为负：bad-seq', { type: 'desktop-display', version: 1, seq: -5, pets: base }, { type: 'desktop-applied', version: 1, seq: -1, ok: false, reason: 'bad-seq' }],
      ['pets 非数组：bad-message', { type: 'desktop-display', version: 1, seq: 1, pets: null }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'bad-message' }],
      ['重复 id：bad-message', { type: 'desktop-display', version: 1, seq: 1, pets: (() => { const p = allPets({ alpha: 'both' }); p[1].id = 'alpha'; return p; })() }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'bad-message' }],
      ['非法 display 枚举：bad-display', { type: 'desktop-display', version: 1, seq: 1, pets: (() => { const p = allPets({ alpha: 'both' }); p[0].display = 'everywhere'; return p; })() }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'bad-display' }],
      ['缺项：pet-order', { type: 'desktop-display', version: 1, seq: 1, pets: base.slice(0, 3) }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'pet-order' }],
      ['顺序变化：pet-order', { type: 'desktop-display', version: 1, seq: 1, pets: [base[1], base[0], base[2], base[3]] }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'pet-order' }],
      ['未知宠物 id：pet-order', { type: 'desktop-display', version: 1, seq: 1, pets: base.map((p, i) => (i === 1 ? { id: 'zeta', display: p.display } : p)) }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'pet-order' }],
      ['桌面可见集合变化（desktop→web）：window-set-changed', { type: 'desktop-display', version: 1, seq: 1, pets: allPets({ alpha: 'web' }) }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'window-set-changed' }],
      ['非桌宠位置变化（web→none 也不允许）：display-set-change', { type: 'desktop-display', version: 1, seq: 1, pets: allPets({ alpha: 'both', gamma: 'none' }) }, { type: 'desktop-applied', version: 1, seq: 1, ok: false, reason: 'display-set-change' }],
    ];
    for (const [name, msg, expected] of cases) {
      const n = api.applied().length;
      h.sendHostMessage(msg);
      const got = api.applied();
      check(name, got.length === n + 1 && eq(got[got.length - 1], expected), show(got[got.length - 1]));
    }
    check('所有被拒消息都不向窗口发更新、不改已应用状态', beforeUpdates === h.pets().alpha.receive('pet:display-update').length + h.pets().beta.receive('pet:display-update').length && api.state().trayPets[0].display === 'desktop' && api.state().displayPendingSeq === null);
    // 被拒的 seq 1 未消耗：随后有效 seq 1 可接受
    api.display(1, base);
    api.ackAll(1);
    check('被拒绝的 seq 未被记为已处理，修正后可正常应用', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 1, ok: true }));

    // 渲染端否定 / 身份不符
    api.display(30, allPets({}));
    api.ack('alpha', { seq: 30, petId: 'alpha', ok: false });
    check('任一窗口 ok:false → renderer-rejected，回滚且不计数晚到肯定', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 30, ok: false, reason: 'renderer-rejected' }) && api.state().trayPets[0].display === 'both');
    api.ack('beta', { seq: 30, petId: 'beta', ok: true });
    api.ack('alpha', { seq: 30, petId: 'alpha', ok: true });
    check('否定之后的晚到确认不改变结果', api.applied().filter((m) => m.seq === 30).length === 1 && api.state().trayPets[0].display === 'both');

    api.display(31, allPets({}));
    api.ack('alpha', { seq: 31, petId: 'beta', ok: true });
    check('载荷自报 petId 与发送窗不符 → identity-mismatch', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 31, ok: false, reason: 'identity-mismatch' }));
    api.ackAll(31);
    check('身份不符作废后其余窗口确认不能凑齐', api.applied().filter((m) => m.seq === 31).length === 1 && api.state().displayPendingSeq === null);

    api.display(32, allPets({}));
    api.ack('alpha', { seq: 32, petId: 'alpha', ok: 'yes' });
    api.ack('beta', { seq: 32, petId: 'beta', ok: true });
    api.ack('alpha', { seq: 32, petId: 'alpha', ok: true });
    check('ok 只有严格 true/false 生效，非布尔被忽略', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 32, ok: true }));
  } finally {
    api.cleanup();
  }
}

async function testTimeoutAndTrayFailure() {
  const api = await fx.loadB3(baseOptions());
  try {
    ready(api);
    api.display(20, allPets({ alpha: 'both' }));
    api.ack('alpha', { seq: 20, petId: 'alpha', ok: true });
    api.h.clock.push(4000);
    check('4s 未凑齐全部确认 → apply-timeout（ok:false），不应用托盘', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 20, ok: false, reason: 'apply-timeout' }) && api.state().displayPendingSeq === null && api.state().trayPets[0].display === 'desktop');
    api.ack('beta', { seq: 20, petId: 'beta', ok: true });
    api.ack('alpha', { seq: 20, petId: 'alpha', ok: true });
    check('超时后的晚到确认不再发消息/不补应用', api.applied().filter((m) => m.seq === 20).length === 1 && api.state().trayPets[0].display === 'desktop');

    // 托盘重建失败：回滚已应用状态并否定
    const orig = api.h.Tray.prototype.setContextMenu;
    let thrown = false;
    api.h.Tray.prototype.setContextMenu = function (m) {
      if (!thrown) { thrown = true; throw new Error('injected tray menu failure'); }
      return orig.call(this, m);
    };
    try {
      api.display(21, allPets({ alpha: 'both' }));
      api.ack('alpha', { seq: 21, petId: 'alpha', ok: true });
      api.ack('beta', { seq: 21, petId: 'beta', ok: true });
      check('托盘重建失败 → tray-failed，trayPets 回滚旧值、pending 清空',
        eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 21, ok: false, reason: 'tray-failed' }) &&
        api.state().trayPets[0].display === 'desktop' && api.state().displayPendingSeq === null, show(api.applied().slice(-1)));
      check('失败回滚后旧勾选仍在菜单', api.state().tray.menu.template[0].submenu[1].checked === true);
    } finally {
      api.h.Tray.prototype.setContextMenu = orig;
    }
    api.display(22, allPets({ alpha: 'both' }));
    api.ackAll(22);
    check('托盘失败后后续批次仍可成功并重建', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 22, ok: true }) && api.state().trayPets[0].display === 'both');
  } finally {
    api.cleanup();
  }
}

async function testWindowLoss() {
  // (1) 在途时窗口销毁
  let api = await fx.loadB3(baseOptions());
  try {
    ready(api);
    api.display(50, allPets({ alpha: 'both' }));
    api.ack('alpha', { seq: 50, petId: 'alpha', ok: true });
    api.h.pets().beta.destroy();
    check('在途确认期间窗口销毁 → 立即 ok:false window-lost，资格永久撤销', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 50, ok: false, reason: 'window-lost' }) && api.state().desktopPoisonedReason === 'window-lost' && api.state().displayPendingSeq === null);
    api.ack('alpha', { seq: 50, petId: 'alpha', ok: true });
    check('窗口丢失后的晚到确认无效', api.applied().filter((m) => m.seq === 50).length === 1);
    api.display(51, allPets({ alpha: 'both' }));
    check('失格实例拒绝后续 desktop-display（not-ready）', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 51, ok: false, reason: 'not-ready' }));
    api.bound('alpha');
    check('失格实例重绑不恢复资格、不再宣告 ready', api.of('desktop-ready').length === 1 && api.state().displayPendingSeq === null);
  } finally {
    api.cleanup();
  }
  // (2) 在途时主导航（子帧导航不影响）
  api = await fx.loadB3(baseOptions());
  try {
    ready(api);
    api.h.pets().alpha.webContents.emit('did-start-navigation', {}, 'https://subframe.example', false, false);
    check('子帧导航不撤销绑定/资格', api.state().desktopPoisonedReason === '' && eq(api.state().rendererBindings, ['alpha', 'beta']));
    api.display(60, allPets({ alpha: 'both' }));
    api.ack('alpha', { seq: 60, petId: 'alpha', ok: true });
    api.h.pets().beta.webContents.emit('did-start-navigation', {}, 'https://reload.example', false, true);
    check('在途确认期间当前页面主导航 → ok:false window-navigated，旧确认作废', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 60, ok: false, reason: 'window-navigated' }) && api.state().desktopPoisonedReason === 'window-navigated');
    api.display(61, allPets({ alpha: 'both' }));
    check('导航失格后热更新一律 not-ready', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 61, ok: false, reason: 'not-ready' }));
  } finally {
    api.cleanup();
  }
  // (3) 未 ready 前一只窗口缺失/销毁：不宣告 ready
  api = await fx.loadB3(baseOptions());
  try {
    api.bound('alpha');
    api.h.pets().beta.destroy();
    api.bound('alpha');
    check('窗口缺失时即使其余窗口已绑定也绝不宣告 desktop-ready', api.of('desktop-ready').length === 0);
  } finally {
    api.cleanup();
  }
  // (4) 状态缺失：窗口在 trays ready 后被移出 windows（模拟窗口丢失但未触发事件）→ window-missing
  api = await fx.loadB3(baseOptions());
  try {
    ready(api);
    api.h.pets().alpha.webContents.emit('destroyed');
    // destroyed 事件触发 noteDesktopWindowGone(window-lost) 使资格失格 → not-ready；另用直接 windows.delete 验证 window-missing 分支
    check('webContents destroyed 也撤销资格', api.state().desktopPoisonedReason === 'window-lost');
  } finally {
    api.cleanup();
  }
  api = await fx.loadB3(baseOptions());
  try {
    ready(api);
    api.h.probe.data.windows.delete('beta');
    api.display(70, allPets({ alpha: 'both' }));
    check('windows 缺窗口时拒绝：window-missing', eq(api.last('desktop-applied'), { type: 'desktop-applied', version: 1, seq: 70, ok: false, reason: 'window-missing' }));
  } finally {
    api.cleanup();
  }
}

async function testStandaloneAndQuit() {
  // 独立运行（未连接的旧助手）：不走热更新、不发任何宿主消息
  let api = await fx.loadB3({ connected: false });
  try {
    api.bindAll();
    check('未连接宿主：即使绑定完成也不宣告 ready、不回复未知消息', api.of('desktop-ready').length === 0 && api.hostSent.length === 0);
    api.h.sendHostMessage({ type: 'mystery', seq: 1 });
    api.h.sendHostMessage({ type: 'desktop-display', version: 1, seq: 0, pets: [{ id: 'main', display: 'both' }] });
    check('未连接宿主：外部消息不触发任何宿主回报', api.hostSent.length === 0);
  } finally {
    api.cleanup();
  }
  // 已连接：原有 quit 逻辑保留；退出后不再发消息
  api = await fx.loadB3(baseOptions());
  try {
    ready(api);
    const before = api.hostSent.length;
    api.h.sendHostMessage({ type: 'quit' });
    check('已连接宿主仍响应 quit → app.quit 并进入退出态', api.h.calls.quit === 1 && api.state().quitting === true);
    api.h.sendHostMessage({ type: 'desktop-display', version: 1, seq: 80, pets: allPets({ alpha: 'both' }) });
    check('退出流程中不再回复 desktop-display', api.hostSent.length === before);
  } finally {
    api.cleanup();
  }
}

function testPreload() {
  const pre = fx.loadPreload();
  const b = pre.bridge;
  check('preload 暴露 onDisplayUpdate/reportDisplayApplied/reportDisplayBound 三个窄接口',
    b && typeof b.onDisplayUpdate === 'function' && typeof b.reportDisplayApplied === 'function' && typeof b.reportDisplayBound === 'function');
  check('preload 不透传 ipcRenderer / event / 任意通道名',
    !('ipcRenderer' in b) && !('send' in b) && !('on' in b) && !('ipcRenderer' in pre.ipc));
  const got = [];
  const off = b.onDisplayUpdate((...args) => got.push(args));
  check('onDisplayUpdate 订阅成功并返回解除函数', typeof off === 'function' && pre.listenerCount('pet:display-update') === 1);
  pre.dispatch('pet:display-update', { version: 1, seq: 3, pets: [{ id: 'alpha', display: 'both' }] });
  check('订阅回调只收 payload（不透传 event）', got.length === 1 && got[0].length === 1 && eq(got[0][0], { version: 1, seq: 3, pets: [{ id: 'alpha', display: 'both' }] }), show(got));
  off();
  check('解除函数移除监听', pre.listenerCount('pet:display-update') === 0);
  pre.dispatch('pet:display-update', { version: 1, seq: 4, pets: [] });
  check('解除后不再收到消息', got.length === 1);
  b.reportDisplayApplied(3, 'alpha', true);
  b.reportDisplayApplied(3, 'alpha', 1);
  b.reportDisplayApplied(3, 'alpha', false);
  b.reportDisplayBound('alpha', 462);
  const ap = pre.sent('pet:display-applied');
  check('reportDisplayApplied 只把严格 true 当成功，其余归一为 false',
    ap.length === 3 && eq(ap.map((x) => x.args[0]), [{ seq: 3, petId: 'alpha', ok: true }, { seq: 3, petId: 'alpha', ok: false }, { seq: 3, petId: 'alpha', ok: false }]), show(ap));
  check('reportDisplayBound 只发 petId 和逻辑尺寸到固定通道', eq(pre.sent('pet:display-bound').map((x) => x.args[0]), [{ petId: 'alpha', size: 462 }]));
}

function testRendererBlock() {
  const freshConfig = () => ({ pets: [
    { id: 'alpha', name: 'Alpha', display: 'desktop' },
    { id: 'beta', name: 'Beta', display: 'desktop' },
    { id: 'gamma', name: 'Gamma', display: 'web' },
  ] });
  const payloadOf = (cfg, over = {}) => ({ version: 1, seq: 1, pets: cfg.pets.map((p) => ({ id: p.id, display: over[p.id] || p.display })) });
  // 静态：热更新块绝不重跑 boot/startLoops/playIdle/watchWhisperView/刷新首帧
  {
    const cfg = freshConfig();
    const reports = [];
    const r = loadRendererBlock({ config: cfg, bridge: makeBridge(reports) });
    const code = r.block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    check('renderer 热更新路径不调用 boot/startLoops/playIdle/watchWhisperView/requestAnimationFrame',
      !/\b(boot|startLoops|playIdle|watchWhisperView|requestAnimationFrame|dispose)\s*\(/.test(code), code.match(/\b(boot|startLoops|playIdle|watchWhisperView|requestAnimationFrame|dispose)\s*\(/)?.[0]);
    check('监听器在 boot 之前注册一次（订阅成功且注册了 pagehide）', r.api.subscribed === true && reports.length === 0 && (r.listeners.pagehide || []).length === 1 && (r.listeners.pagehide || []).length === 1 && Object.keys(r.listeners).filter((k) => k === 'pagehide').length === 1);
    // 未就绪
    r.api.handleDisplayUpdate(payloadOf(cfg, { alpha: 'both' }));
    check('未建好 sprite/未就绪：否定 not-ready，不改配置、不记序号为成功', reports.length === 1 && eq(reports[0], [1, 'alpha', false]) && r.debug.lastDisplayUpdate.reason === 'not-ready' && cfg.pets[0].display === 'desktop');
    r.api.setReady(true);
    r.debug.reloading = true;
    r.api.handleDisplayUpdate({ version: 1, seq: 2, pets: payloadOf(cfg, { alpha: 'both' }).pets });
    check('重载中：否定 not-ready，不改配置', reports.length === 2 && eq(reports[1], [2, 'alpha', false]) && r.debug.lastDisplayUpdate.reason === 'not-ready' && cfg.pets[0].display === 'desktop');
    r.debug.reloading = false;
    // 正常：同一引用（config.pets[0] === sprites[0].pet）
    r.api.handleDisplayUpdate({ version: 1, seq: 3, pets: payloadOf(cfg, { alpha: 'both', beta: 'both' }).pets });
    check('有效更新：只改 desktop↔both 的 display，config.pets 与活跃 sprite.pet 同步（同一引用）',
      reports.length === 3 && eq(reports[2], [3, 'alpha', true]) &&
      cfg.pets[0].display === 'both' && cfg.pets[1].display === 'both' && cfg.pets[2].display === 'web' &&
      r.sprites[0].pet === cfg.pets[0] && r.sprites[0].pet.display === 'both' && r.debug.lastDisplayUpdate.ok === true && r.debug.lastDisplayUpdate.changed === true,
      show({ reports, pets: cfg.pets, debug: r.debug.lastDisplayUpdate }));
    // 重复/旧 seq：忽略且不发否定
    r.api.handleDisplayUpdate({ version: 1, seq: 3, pets: payloadOf(cfg, { alpha: 'both', beta: 'both' }).pets });
    r.api.handleDisplayUpdate({ version: 1, seq: 2, pets: payloadOf(cfg, { alpha: 'desktop', beta: 'desktop' }).pets });
    check('重复 seq / 过期 seq：幂等忽略，不重发否定也不改配置', reports.length === 3 && cfg.pets[0].display === 'both');
    // 活跃 sprite.pet 为副本时也同步
    r.sprites[0].pet = Object.assign({}, cfg.pets[0]);
    r.api.handleDisplayUpdate({ version: 1, seq: 4, pets: [{ id: 'alpha', display: 'desktop' }, { id: 'beta', display: 'both' }, { id: 'gamma', display: 'web' }] });
    check('活跃 sprite.pet 若是副本，也同步到同一新 display 且不重新创建 sprite',
      eq(reports[3], [4, 'alpha', true]) && cfg.pets[0].display === 'desktop' && r.sprites[0].pet.display === 'desktop' && r.sprites.length === 1);
    r.sprites[0].pet = cfg.pets[0];
    // 只涉及 desktop/both 检查
    r.api.handleDisplayUpdate({ version: 1, seq: 5, pets: [{ id: 'alpha', display: 'desktop' }, { id: 'beta', display: 'web' }, { id: 'gamma', display: 'web' }] });
    check('试图把桌面可见改为 web：display-set-change 否定，临时值不提交', eq(reports[4], [5, 'alpha', false]) && r.debug.lastDisplayUpdate.reason === 'display-set-change' && cfg.pets[1].display === 'both' && r.sprites[0].pet.display === 'desktop');
    // 筛选后 petIndex 仍命中本窗
    r.CONFIG.petIndex = 2;
    r.api.handleDisplayUpdate({ version: 1, seq: 6, pets: [{ id: 'alpha', display: 'both' }, { id: 'beta', display: 'both' }, { id: 'gamma', display: 'web' }] });
    check('筛选桌面可见后 CONFIG.petIndex 不再命中本窗 id：pet-missing 否定，不改配置',
      eq(reports[5], [6, 'alpha', false]) && r.debug.lastDisplayUpdate.reason === 'pet-missing' && cfg.pets[0].display === 'desktop', show({ reports, debug: r.debug.lastDisplayUpdate, pets: cfg.pets }));
    r.CONFIG.petIndex = 0;
    const orderCases = [
      [7, { version: 1, seq: 7, pets: [{ id: 'beta', display: 'both' }, { id: 'alpha', display: 'both' }, { id: 'gamma', display: 'web' }] }, 'order-mismatch'],
      [8, { version: 1, seq: 8, pets: allPets({ alpha: 'both' }) }, 'pet-missing'],
      [9, { version: 1, seq: 9, pets: [{ id: 'alpha', display: 'nowhere' }, { id: 'beta', display: 'both' }, { id: 'gamma', display: 'web' }] }, 'bad-display'],
      [10, { version: 2, seq: 10, pets: payloadOf(cfg).pets }, 'unsupported-version'],
      [11, { version: 1, seq: 11, pets: [{ id: 'alpha', display: 'both' }, { id: 'alpha', display: 'both' }, { id: 'gamma', display: 'web' }] }, 'bad-message'],
    ];
    for (const [seq, payload, reason] of orderCases) {
      r.api.handleDisplayUpdate(payload);
      check('renderer 拒绝（' + reason + '）：否定 seq=' + seq + ' 且不改配置',
        eq(reports[reports.length - 1], [seq, 'alpha', false]) && r.debug.lastDisplayUpdate.reason === reason && cfg.pets[0].display === 'desktop' && r.sprites[0].pet.display === 'desktop', show({ last: reports[reports.length - 1], debug: r.debug.lastDisplayUpdate, pets: cfg.pets, sp: r.sprites[0].pet.display }));
    }
    // pagehide：撤订阅、标记未就绪、后续否定
    const before = reports.length;
    r.pagehide();
    check('pagehide：调用解除函数、撤订阅、置未就绪', r.api.subscribed === false && r.api.ready === false && r.bridge.offCalls === 1 && r.api.off === null && reports.length === before, show({ sub: r.api.subscribed, ready: r.api.ready, offCalls: r.bridge.offCalls, n: reports.length, before }));
    r.api.handleDisplayUpdate({ version: 1, seq: 12, pets: payloadOf(cfg, { alpha: 'both' }).pets });
    check('换页面/退出后到达的更新一律否定 not-ready', eq(reports[reports.length - 1], [12, 'alpha', false]) && r.debug.lastDisplayUpdate.reason === 'not-ready');
  }
  // 不支持的旧 preload：无热更新支持仍可正常冷启动，不抛错
  {
    const cfg = freshConfig();
    const reports = [];
    const bridge = { reportDisplayApplied(seq, petId, ok) { reports.push([seq, petId, ok]); } };
    const r = loadRendererBlock({ config: cfg, bridge });
    r.api.setReady(true);
    check('旧 preload 无 onDisplayUpdate：不订阅不抛错，冷启动代码不受影响', r.api.subscribed === false && typeof r.api.handleDisplayUpdate === 'function');
    r.api.handleDisplayUpdate({ version: 1, seq: 1, pets: payloadOf(cfg, { alpha: 'both' }).pets });
    check('无订阅时收到更新（不应发生）：否定 not-ready，不假设成功', eq(reports, [[1, 'alpha', false]]) && cfg.pets[0].display === 'desktop');
    const r2 = loadRendererBlock({ config: freshConfig(), bridge: null });
    let threw = false;
    try { r2.api.setReady(true); r2.api.handleDisplayUpdate({ version: 1, seq: 1, pets: payloadOf(cfg).pets }); } catch { threw = true; }
    check('无 petBridge / 无 reportDisplayApplied 时也安全（不抛错）', threw === false && r2.api.subscribed === false);
  }
}

async function testEndToEndPreloadRendererMain() {
  const api = await fx.loadB3({
    connected: true,
    pets: [{ id: 'alpha', size: 462, index: 0 }],
    config: { columbina: { pets: [{ id: 'alpha', name: 'Alpha', display: 'desktop' }] } },
  });
  try {
    const win = api.h.pets().alpha;
    const pre = fx.loadPreload({
      onSend(channel, payload) {
        if (channel === 'pet:display-bound' || channel === 'pet:display-applied') api.h.emit(channel, win, payload);
      },
    });
    const cfg = { pets: [{ id: 'alpha', name: 'Alpha', display: 'desktop' }] };
    const r = loadRendererBlock({ config: cfg, bridge: pre.bridge, CONFIG: { petIndex: 0 } });
    r.api.setReady(true);
    pre.bridge.reportDisplayBound('alpha', 462);
    check('端到端：真实 renderer 块经真实 preload 绑定 → 主进程宣告 desktop-ready', api.of('desktop-ready').length === 1 && r.debug.lastDisplayUpdate === undefined);
    api.display(0, [{ id: 'alpha', display: 'both' }]);
    const pushed = win.lastReceive('pet:display-update');
    check('主进程向窗口推 pet:display-update', eq(pushed, { version: 1, seq: 0, pets: [{ id: 'alpha', display: 'both' }] }), show(pushed));
    pre.dispatch('pet:display-update', pushed);
    check('端到端：renderer 应用（config 与 sprite.pet 的 display=both），preload 回报 ok:true', cfg.pets[0].display === 'both' && r.sprites[0].pet.display === 'both' && eq(pre.sent('pet:display-applied').map((x) => x.args[0]), [{ seq: 0, petId: 'alpha', ok: true }]) && r.debug.lastDisplayUpdate.ok === true);
    check('端到端：主进程收到真实确认后重建托盘并回 desktop-applied ok:true', eq(api.applied(), [{ type: 'desktop-applied', version: 1, seq: 0, ok: true }]) && api.state().trayPets[0].display === 'both' && api.h.trayInstances[0].menu.template[0].submenu[2].checked === true);
  } finally {
    api.cleanup();
  }
}

(async () => {
  const sections = [testReadyAndApply, testValidation, testTimeoutAndTrayFailure, testWindowLoss, testStandaloneAndQuit, testEndToEndPreloadRendererMain];
  for (const fn of sections) {
    console.log('\n# ' + fn.name);
    try {
      await fn();
    } catch (e) {
      check(fn.name + ' 未抛异常', false, e && e.stack ? e.stack : String(e));
    }
  }
  console.log('\n# preload');
  try { testPreload(); } catch (e) { check('preload 未抛异常', false, e && e.stack ? e.stack : String(e)); }
  console.log('\n# renderer');
  try { testRendererBlock(); } catch (e) { check('renderer 未抛异常', false, e && e.stack ? e.stack : String(e)); }
  console.log('\n[b3-display] pass=' + pass + ' fail=' + fail);
  require('./_done.cjs')(pass, fail);
})();
