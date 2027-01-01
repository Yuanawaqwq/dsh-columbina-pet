'use strict';
// B4：托盘菜单（真实 main.js 于唯一临时副本运行 + 假 Tray/Menu/时钟）+ sprite.js 菜单请求（vm 装载真实源码）。
// 边界：
//   · FakeTray/FakeMenu 只是替身：验证的是“交给 Electron 的模板内容（label/type/checked/click）”与
//     “点击模板项后主进程做了什么”，不是真实 Electron 的托盘外观、系统勾选或窗口实际行为。
//   · 真实 Electron 菜单、真实网络（POST 已写入但响应断开）、真实宿主 PID/重启连续性：未测（见 notes/b3-tray.md）。
//   · 零外依赖：只用 node 内置模块与现有夹具 test/_fixtures/b3-helper.cjs。
const fs = require('fs');
const path = require('path');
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
const INITIAL = [
  { id: 'alpha', name: 'Alpha', display: 'desktop' },
  { id: 'beta', name: 'Beta', display: 'both' },
  { id: 'gamma', name: 'Gamma', display: 'web' },
  { id: 'delta', name: 'Delta', display: 'none' },
];
const DISPLAYS = ['web', 'desktop', 'both', 'none']; // 与 main.js displayChoices 顺序一致
const merged = (over = {}) => ({
  columbina: { pets: INITIAL.map((p) => ({ ...p, display: over[p.id] || p.display })) },
});
const initial = () => merged();
const allPets = (over = {}) => INITIAL.map((p) => ({ id: p.id, display: over[p.id] || p.display }));
const baseOptions = (extra = {}) => ({ connected: true, pets: PETS.map((p) => ({ ...p })), config: initial(), ...extra });
const ready = (api) => { api.bindAll(); return api.of('desktop-ready').length === 1; };

/** 模拟宿主 HTTP 服务：记录每次 fetch（方法/路径/请求体），由测试提供 handler。 */
function backend(handler) {
  const calls = [];
  const state = { handler };
  const fetch = async (url, init = {}) => {
    const method = String((init && init.method) || 'GET').toUpperCase();
    const u = String(url);
    const route = u.endsWith('/pet-display') ? 'pet-display' : u.endsWith('/config') ? 'config' : 'other';
    let body;
    try { body = init && init.body ? JSON.parse(init.body) : undefined; } catch { body = init && init.body; }
    calls.push({ method, route, url: u, body, cache: init && init.cache, headers: init && init.headers });
    if (!state.handler) throw new Error('unexpected fetch ' + method + ' ' + route);
    const n = calls.filter((c) => c.method === method && c.route === route).length;
    return state.handler(method, route, body, n, calls[calls.length - 1]);
  };
  return { calls, state, fetch };
}
const posts = (b) => b.calls.filter((c) => c.method === 'POST' && c.route === 'pet-display');
const configGets = (b) => b.calls.filter((c) => c.method === 'GET' && c.route === 'config');
const puts = (b) => b.calls.filter((c) => c.method === 'PUT' && c.route === 'config');

function normalHandler(post) {
  return async (method, route, body, n) => {
    if (method === 'GET' && route === 'config') return fx.jsonResponse(200, initial());
    if (method === 'POST' && route === 'pet-display') return post ? post(body, n) : fx.jsonResponse(409, { ok: false });
    throw new Error('unexpected ' + method + ' ' + route);
  };
}

async function open(handler, extra = {}) {
  const b = backend(handler);
  const api = await fx.loadB3({ ...baseOptions(), fetch: b.fetch, ...extra });
  return { api, b, h: api.h, tray: () => api.h.trayInstances[0] };
}

function clickChoice(tray, petId, display) {
  const pi = INITIAL.findIndex((p) => p.id === petId);
  const di = DISPLAYS.indexOf(display);
  const row = tray.menu && tray.menu.template[pi];
  const item = row && row.submenu && row.submenu[di];
  if (!item || typeof item.click !== 'function') throw new Error('menu item missing: ' + petId + '/' + display);
  item.click();
}
function menuChecks(tray, petId) {
  const pi = INITIAL.findIndex((p) => p.id === petId);
  const row = tray.menu && tray.menu.template[pi];
  return row && row.submenu ? row.submenu.map((i) => !!i.checked) : null;
}
/** 模拟系统把当前菜单的勾选改错（点了“两者”但实际窗口仍按 desktop 呈现的状态）。 */
function markSystemCheckedWrong(tray, petId, wrongDisplay) {
  const pi = INITIAL.findIndex((p) => p.id === petId);
  const sub = tray.menu.template[pi].submenu;
  sub.forEach((it, i) => { it.checked = DISPLAYS[i] === wrongDisplay; });
}
const idle = (api) => { const s = api.state(); return s.trayActiveRequest === null && s.trayNextRequest === null; };
const prefsFile = (h) => path.join(h.tmp, 'home', 'columbina-pet', 'voice', 'prefs.json');
function setMenuLang(api, value) {
  const f = prefsFile(api.h);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ menuLang: value }), 'utf8');
}
function tickLang(api) { api.h.clock.push(4000); }

(async () => {
  // ---------- A. menuPetsFromConfig ----------
  {
    const { api, h } = await open(normalHandler());
    try {
      const f = api.b3.menuPetsFromConfig;
      check('A1 非对象/数组输入返回空', eq(f(null), []) && eq(f(undefined), []) && eq(f([]), []));
      const out = f({
        columbina: { pets: [{ id: ' alpha ', name: '  Alpha  ', display: 'desktop' }, { id: '', name: 'x', display: 'both' }, { name: 'no-id', display: 'web' }] },
        others: { pets: [{ id: 'beta', name: '', display: 'both' }] },
        junk: { pets: 'nope' },
      });
      check('A2 跨条目保留全部宠物、过滤空 id', eq(out.map((p) => p.id), [' alpha ', 'beta']) && out[0].name === 'Alpha' && out[1].name === '' && out[0].display === 'desktop' && out[1].display === 'both', show(out));
      const st = api.state();
      check('A3 初始 GET 成功：托盘按完整宠物列表创建（4 只，保留 web/none）', h.trayInstances.length === 1 && eq(st.trayPets.map((p) => p.id + ':' + p.display), ['alpha:desktop', 'beta:both', 'gamma:web', 'delta:none']) && st.trayReady === true, show(st.trayPets));
    } finally { api.cleanup(); }
  }

  // ---------- B. 初始 GET 失败不创建托盘；重试只创建一次、click 只绑一次、语言定时器只一个 ----------
  {
    let gets = 0;
    const { api, h } = await open(async (method, route) => {
      if (method === 'GET' && route === 'config') {
        gets += 1;
        return gets === 1 ? fx.jsonResponse(500, { error: 'init-down' }) : fx.jsonResponse(200, initial());
      }
      throw new Error('unexpected ' + method + ' ' + route);
    });
    try {
      check('B1 首次 GET 失败：不建 Tray、不 ready、无 desktop-ready', h.trayInstances.length === 0 && api.state().trayReady === false && api.of('desktop-ready').length === 0 && api.state().tray === null, show(api.state()));
      const ok1 = await api.b3.runStartTray();
      const tray = api.h.trayInstances[0];
      check('B3 重试成功：建且只建一个 Tray，trayReady', ok1 === true && h.trayInstances.length === 1 && api.state().trayReady === true && !!tray, show(api.state()));
      check('B2 托盘已 ready 但窗口尚未全部绑定时不宣告 desktop-ready', api.of('desktop-ready').length === 0, String(api.of('desktop-ready').length));
      check('B4 click 只在首次绑一次', tray && tray._listeners.get('click') && tray._listeners.get('click').length === 1, tray && show(tray._listeners.get('click') && tray._listeners.get('click').length));
      let pops = 0;
      if (tray) tray.popUpContextMenu = () => { pops += 1; };
      if (tray) tray.click();
      check('B5 Windows 左键单击弹出菜单一次', pops === 1, String(pops));
      const ok2 = await api.b3.runStartTray();
      if (tray) tray.click();
      check('B6 再次 runStartTray：不重建 Tray、不重复绑 click', ok2 === true && h.trayInstances.length === 1 && tray._listeners.get('click').length === 1 && pops === 2, show({ n: h.trayInstances.length, pops, l: tray && tray._listeners.get('click').length }));
      check('B7 watchTrayLang 只登记一个 4s 定时器', h.clock.pending((t) => t.interval === 4000).length === 1, String(h.clock.pending((t) => t.interval === 4000).length));
      check('B8 提示语沿用语言表（zh 初始）', tray && tray.tooltip === 'dsh-pet 桌面宠物' && eq(tray.menu.template[0].submenu.map((i) => i.label), ['仅网页', '仅桌面', '两者', '都不（隐藏）']) && tray.menu.template.every((row) => row.submenu.every((i) => i.type === 'radio')), tray && tray.tooltip);
      // 初始 GET 里的显示尚未被宿主确认前，不应宣告 desktop-ready 直到窗口绑定完成
      const beforeBind = api.of('desktop-ready').length;
      api.bindAll();
      check('B9 绑定全部窗口后才宣告 desktop-ready（且只一条）', beforeBind === 0 && api.of('desktop-ready').length === 1, `before=${beforeBind} after=${api.of('desktop-ready').length}`);
      const mainSrc = fx.helperFile('main.js');
      check('B10 两条托盘启动入口仍在（静态守卫：bridge 监听就绪后启动 / 非 bridge 直接启动；真实 bridge 通道行为未测）', /bridge\.listen\(server,\s*startTray\)/.test(mainSrc) && /if \(!BRIDGE\) void startTray\(\);/.test(mainSrc));
    } finally { api.cleanup(); }
  }

  // ---------- C. 初始/刷新 GET 在途期间新配置被应用：旧 GET 返回不得覆盖 ----------
  {
    const { api, b, h } = await open(normalHandler());
    try {
      const tray = h.trayInstances[0];
      ready(api);
      const gate = fx.deferred();
      let gets = 0;
      b.state.handler = async (method, route) => {
        if (method === 'GET' && route === 'config') {
          gets += 1;
          if (gets === 1) return gate.promise;
          return fx.jsonResponse(200, initial());
        }
        throw new Error('unexpected ' + method + ' ' + route);
      };
      const p = api.b3.runStartTray();
      await fx.waitFor(() => gets === 1);
      api.display(1, allPets({ alpha: 'both' }));
      api.ackAll(1);
      const appliedOk = await fx.waitFor(() => api.applied().some((m) => m.seq === 1 && m.ok === true));
      const before = api.state();
      check('C1 延迟 GET 在途时热更新仍能应用（alpha→both）', appliedOk && before.trayPets[0].display === 'both' && eq(menuChecks(tray, 'alpha'), [false, false, true, false]), show(before.trayPets));
      const genBefore = before.trayGen;
      const appliedBefore = api.applied().length;
      gate.resolve(fx.jsonResponse(200, initial())); // 旧配置：alpha=desktop
      const r = await p;
      const after = api.state();
      check('C2 旧 GET 返回被判为过期（false），不覆盖 trayPets', r === false && eq(after.trayPets, before.trayPets) && after.trayGen === genBefore, show({ r, pets: after.trayPets, gen: after.trayGen, genBefore }));
      check('C3 旧返回后菜单仍勾 alpha=both，不增 desktop-applied', eq(menuChecks(tray, 'alpha'), [false, false, true, false]) && api.applied().length === appliedBefore && api.state().trayReady === true);
      // C4 初始 GET 在途时语言被切换：旧返回也不得覆盖已生效的语言/菜单（trayGen 已变）
      const gate2 = fx.deferred();
      let lateGets = 0;
      b.state.handler = async (method, route) => {
        if (method === 'GET' && route === 'config') {
          lateGets += 1;
          return gate2.promise;
        }
        throw new Error('unexpected ' + method + ' ' + route);
      };
      const p2 = api.b3.runStartTray();
      await fx.waitFor(() => lateGets === 1);
      setMenuLang(api, 'en'); tickLang(api);
      const enApplied = api.state().trayLang === 'en' && tray.tooltip === 'dsh-pet desktop pet';
      setMenuLang(api, 'ja'); // 不再触发定时器：若旧 GET 被错误采纳，会直接采用当时文件里的 ja
      gate2.resolve(fx.jsonResponse(200, initial()));
      const r2 = await p2;
      check('C4 初始 GET 在途时语言改变：旧返回作废，不回写语言/宠物/菜单', enApplied && r2 === false && api.state().trayLang === 'en' && tray.tooltip === 'dsh-pet desktop pet' && eq(menuChecks(tray, 'alpha'), [false, false, true, false]) && eq(api.state().trayPets, before.trayPets), show({ enApplied, r2, lang: api.state().trayLang, pets: api.state().trayPets }));
    } finally { api.cleanup(); }
  }

  // ---------- D. 语言切换：4s 频率重绘、无变化不重建、以当时有效语言为准、非法回落 zh ----------
  {
    const { api, b, h } = await open(normalHandler());
    try {
      const tray = h.trayInstances[0];
      const enLabels = ['Web only', 'Desktop only', 'Both', 'Hidden'];
      const jaLabels = ['Webのみ', 'デスクトップのみ', '両方', '非表示'];
      const zhLabels = ['仅网页', '仅桌面', '两者', '都不（隐藏）'];
      check('D1 初始 zh', api.state().trayLang === 'zh' && tray.tooltip === 'dsh-pet 桌面宠物');
      setMenuLang(api, 'en'); tickLang(api);
      const enMenu = tray.menu;
      check('D2 切到 en：tooltip 与全部菜单项标签为英文', api.state().trayLang === 'en' && tray.tooltip === 'dsh-pet desktop pet' && tray.menu.template.every((row) => eq(row.submenu.map((i) => i.label), enLabels)), show(tray.menu.template.map((r) => r.submenu.map((i) => i.label))));
      check('D3 en 下每条仍为 radio 且每条主标签是宠物名', tray.menu.template.map((r) => r.label).join(',') === 'Alpha,Beta,Gamma,Delta' && tray.menu.template.every((row) => row.submenu.every((i) => i.type === 'radio')));
      tickLang(api); tickLang(api);
      check('D4 同一语言拍不重建菜单（menu 引用不变）', tray.menu === enMenu && api.state().trayLang === 'en');
      setMenuLang(api, 'ja'); tickLang(api);
      check('D5 切到 ja', api.state().trayLang === 'ja' && tray.tooltip === 'dsh-pet デスクトップペット' && tray.menu.template.every((row) => eq(row.submenu.map((i) => i.label), jaLabels)), tray.tooltip);
      setMenuLang(api, 'fr'); tickLang(api);
      check('D6 非法语言回落 zh', api.state().trayLang === 'zh' && tray.tooltip === 'dsh-pet 桌面宠物' && tray.menu.template.every((row) => eq(row.submenu.map((i) => i.label), zhLabels)), api.state().trayLang);
      check('D7 语言变化不重新 GET 配置、不重建 Tray、不重绑定时器', configGets(b).length === 1 && h.trayInstances.length === 1 && h.clock.pending((t) => t.interval === 4000).length === 1, show({ gets: configGets(b).length }));
      // 以当时有效语言为准：en 之后马上 ja（时钟只到一次 4s 拍）→ 最终是 ja
      setMenuLang(api, 'en'); setMenuLang(api, 'ja'); tickLang(api);
      check('D8 定时器触发时读取“当时有效”的语言（en 被 ja 覆盖）', api.state().trayLang === 'ja' && tray.tooltip === 'dsh-pet デスクトップペット' && eq(tray.menu.template[0].submenu.map((i) => i.label), jaLabels));
    } finally { api.cleanup(); }
  }

  // ---------- E. 成功切换：POST 校验 → display-change → 宿主确认后重建菜单；同项双击只一次 POST ----------
  {
    const gate = fx.deferred();
    const { api, b, h } = await open(normalHandler(async () => gate.promise));
    try {
      const tray = h.trayInstances[0];
      ready(api);
      const oldMenu = tray.menu;
      clickChoice(tray, 'alpha', 'both');
      clickChoice(tray, 'alpha', 'both');
      await fx.ticks(6);
      check('E1 同项双击只发一次 POST（模板来源是最近已应用 trayPets）', posts(b).length === 1 && api.state().trayActiveRequest && api.state().trayNextRequest === null, show({ posts: posts(b).length, st: api.state().trayNextRequest }));
      check('E2 POST URL 与载荷：source 固定 tray，仅 token 也随本次请求记录', posts(b).length === 1 && posts(b)[0].method === 'POST' && posts(b)[0].url.endsWith('/pet-display') && eq(posts(b)[0].body, { id: 'alpha', display: 'both', source: 'tray' }) && api.state().trayClickSeq >= 1, posts(b)[0] && show(posts(b)[0].body));
      check('E3 响应前不发 display-change', api.of('display-change').length === 0);
      gate.resolve(fx.jsonResponse(200, merged({ alpha: 'both' })));
      const changed = await fx.waitFor(() => api.of('display-change').length === 1);
      check('E4 2xx 合并结果目标值相符后才发 display-change（一次）', changed && eq(api.of('display-change')[0], { type: 'display-change', version: 1, id: 'alpha', display: 'both' }), show(api.of('display-change')));
      check('E5 宿主确认前：托盘仍按旧已应用状态，不自行改勾/不重建菜单', api.state().trayPets[0].display === 'desktop' && tray.menu === oldMenu && eq(menuChecks(tray, 'alpha'), [false, true, false, false]) && api.of('display-change').length === 1 && posts(b).length === 1, show(api.state().trayPets));
      api.display(1, allPets({ alpha: 'both' }));
      api.ackAll(1);
      const applied = await fx.waitFor(() => api.applied().some((m) => m.seq === 1 && m.ok === true));
      check('E6 宿主经 B3 通道确认后：菜单据最近已应用 trayPets 重建，alpha 勾到 both', applied && api.state().trayPets[0].display === 'both' && tray.menu !== oldMenu && eq(menuChecks(tray, 'alpha'), [false, false, true, false]) && api.state().trayReady === true, show({ applied, checked: menuChecks(tray, 'alpha') }));
      check('E7 确认完成不再重复 display-change，也不重发 POST', api.of('display-change').length === 1 && posts(b).length === 1);
    } finally { api.cleanup(); }
  }

  // ---------- F. 双击不同目标：旧返回成功不得生效，新请求才报宿主 ----------
  {
    const gates = [];
    const { api, b, h } = await open(async (method, route) => {
      if (method === 'GET' && route === 'config') return fx.jsonResponse(200, initial());
      if (method === 'POST' && route === 'pet-display') {
        const g = fx.deferred();
        gates.push(g);
        return g.promise;
      }
      throw new Error('unexpected ' + method + ' ' + route);
    });
    try {
      ready(api);
      const tray = h.trayInstances[0];
      clickChoice(tray, 'alpha', 'desktop');
      await fx.waitFor(() => gates.length === 1);
      clickChoice(tray, 'alpha', 'both');
      await fx.ticks(6);
      check('F1 在途时第二次不同点击只排队，不并发 POST', posts(b).length === 1 && api.state().trayNextRequest && api.state().trayNextRequest.display === 'both', show(api.state().trayNextRequest && { id: api.state().trayNextRequest.id, display: api.state().trayNextRequest.display }));
      gates[0].resolve(fx.jsonResponse(200, merged({ alpha: 'desktop' }))); // 旧请求成功（值为 desktop）
      const secondSent = await fx.waitFor(() => gates.length === 2);
      check('F2 旧请求成功后只发新请求，不向宿主报旧目标', secondSent && posts(b).length === 2 && posts(b)[1].body.display === 'both' && api.of('display-change').length === 0, show({ posts: posts(b).map((p) => p.body), changes: api.of('display-change') }));
      check('F3 旧成功被标记为过期成功（供后续不确定失败触发一次权威 GET）', api.state().trayStaleSuccess === true && api.state().trayActiveRequest !== null && api.state().trayActiveRequest.display === 'both');
      gates[1].resolve(fx.jsonResponse(200, merged({ alpha: 'both' })));
      const changed = await fx.waitFor(() => api.of('display-change').length === 1);
      check('F4 仅新目标（both）成功后才发一条 display-change', changed && eq(api.of('display-change')[0], { type: 'display-change', version: 1, id: 'alpha', display: 'both' }), show(api.of('display-change')));
      check('F5 不重试 POST，无 resync-failed', posts(b).length === 2 && api.of('display-resync-failed').length === 0);
    } finally { api.cleanup(); }
  }

  // ---------- F6. 点击回到在途目标：取消排队项并把在途请求提升为最新，不重复 POST ----------
  {
    const gate = fx.deferred();
    const { api, b, h } = await open(async (method, route) => {
      if (method === 'GET' && route === 'config') return fx.jsonResponse(200, initial());
      if (method === 'POST' && route === 'pet-display') return gate.promise;
      throw new Error('unexpected ' + method + ' ' + route);
    });
    try {
      ready(api);
      const tray = h.trayInstances[0];
      clickChoice(tray, 'alpha', 'both');
      await fx.waitFor(() => posts(b).length === 1);
      clickChoice(tray, 'alpha', 'desktop'); // 排队（不同目标）
      await fx.ticks(6);
      check('F6a 不同目标排队仍只有一次 POST', posts(b).length === 1 && api.state().trayNextRequest && api.state().trayNextRequest.display === 'desktop', show({ posts: posts(b).length, next: api.state().trayNextRequest && api.state().trayNextRequest.display }));
      clickChoice(tray, 'alpha', 'both'); // 最新意图回到在途目标
      await fx.ticks(6);
      check('F6b 点击回到在途目标：排队项取消（为空），不新建 POST', api.state().trayNextRequest === null && posts(b).length === 1 && api.state().trayActiveRequest !== null && api.state().trayActiveRequest.display === 'both', show({ next: api.state().trayNextRequest && api.state().trayNextRequest.display, posts: posts(b).length, active: api.state().trayActiveRequest && api.state().trayActiveRequest.display }));
      gate.resolve(fx.jsonResponse(200, merged({ alpha: 'both' })));
      const changed = await fx.waitFor(() => api.of('display-change').length === 1 && idle(api));
      check('F6c 在途请求按最新成功处理：仅一条 display-change both，total POST 仍 1', changed && eq(api.of('display-change'), [{ type: 'display-change', version: 1, id: 'alpha', display: 'both' }]) && posts(b).length === 1, show({ changes: api.of('display-change'), posts: posts(b).length }));
    } finally { api.cleanup(); }
  }

  // ---------- G. 明确失败：纠回系统已勾错的选项；不通知宿主；不校对、不重试、不改已应用状态 ----------
  {
    const cases = [
      ['HTTP 500', () => fx.jsonResponse(500, { ok: false, reason: 'boom' })],
      ['200 {ok:false}（冲突）', () => fx.jsonResponse(200, { ok: false, reason: 'conflict' })],
      ['200 合并结果值仍为 desktop（值不符）', () => fx.jsonResponse(200, merged())],
      ['200 合并结果缺目标', () => fx.jsonResponse(200, { columbina: { pets: INITIAL.filter((p) => p.id !== 'alpha').map((p) => ({ ...p })) } })],
    ];
    for (const [label, respond] of cases) {
      const { api, b, h } = await open(normalHandler(async () => respond()));
      try {
        ready(api);
        const tray = h.trayInstances[0];
        const oldMenu = tray.menu;
        markSystemCheckedWrong(tray, 'alpha', 'both');
        clickChoice(tray, 'alpha', 'both');
        await fx.ticks(4);
        await fx.waitFor(() => idle(api));
        check(`G ${label}：系统勾错的 both 被纠回 desktop（菜单重建）`, tray.menu !== oldMenu && eq(menuChecks(tray, 'alpha'), [false, true, false, false]), show({ same: tray.menu === oldMenu, checks: menuChecks(tray, 'alpha') }));
        check(`G ${label}：不发 display-change / display-resync-failed，不自动重试 POST、不 GET 校对`, api.of('display-change').length === 0 && api.of('display-resync-failed').length === 0 && posts(b).length === 1 && configGets(b).length === 1, show({ change: api.of('display-change').length, resync: api.of('display-resync-failed').length, posts: posts(b).length, gets: configGets(b).length }));
        check(`G ${label}：已应用 trayPets 不变`, api.state().trayPets[0].display === 'desktop' && idle(api));
      } finally { api.cleanup(); }
    }
  }

  // ---------- H. 结果不确定（请求可能已写入但响应断开/异常）：只做一次带序号的权威 GET 校对 ----------
  {
    const cases = [
      {
        label: '网络失败 → GET 证实未变（仍旧态）',
        post: () => { throw new Error('ECONNRESET'); },
        resync: () => fx.jsonResponse(200, initial()),
        change: 0, resyncReason: null, corrected: true,
      },
      {
        label: '200 非 JSON → GET 证明目标已落地',
        post: () => ({ status: 200, json: async () => { throw new SyntaxError('not json'); } }),
        resync: () => fx.jsonResponse(200, merged({ alpha: 'both' })),
        change: 1, resyncReason: null, corrected: false,
      },
      {
        label: '200 非 JSON → GET 漂移（旧请求已落地但不足以证明本次目标）',
        post: () => ({ status: 200, json: async () => { throw new SyntaxError('not json'); } }),
        resync: () => fx.jsonResponse(200, merged({ beta: 'web', alpha: 'both' })),
        change: 0, resyncReason: 'resync-drift', corrected: true,
      },
      {
        label: '请求可能已写入 → 校对 GET 503',
        post: () => { throw new Error('ECONNRESET'); },
        resync: () => fx.jsonResponse(503, {}),
        change: 0, resyncReason: 'resync-failed', corrected: true,
      },
      {
        label: '请求可能已写入 → 校对 GET 非 JSON',
        post: () => { throw new Error('ECONNRESET'); },
        resync: () => ({ status: 200, text: async () => '<html>oops' }),
        change: 0, resyncReason: 'resync-invalid', corrected: true,
      },
    ];
    for (const c of cases) {
      const { api, b, h } = await open(async (method, route, body, n) => {
        if (method === 'GET' && route === 'config') return n === 1 ? fx.jsonResponse(200, initial()) : c.resync();
        if (method === 'POST' && route === 'pet-display') return c.post();
        throw new Error('unexpected ' + method + ' ' + route);
      });
      try {
        ready(api);
        const tray = h.trayInstances[0];
        const oldMenu = tray.menu;
        markSystemCheckedWrong(tray, 'alpha', 'both');
        clickChoice(tray, 'alpha', 'both');
        await fx.ticks(4);
        await fx.waitFor(() => idle(api));
        check(`H ${c.label}：display-change=${c.change}`, api.of('display-change').length === c.change && (c.change === 0 || eq(api.of('display-change')[0], { type: 'display-change', version: 1, id: 'alpha', display: 'both' })), show(api.of('display-change')));
        if (c.resyncReason === null) {
          check(`H ${c.label}：无 resync-failed`, api.of('display-resync-failed').length === 0, show(api.of('display-resync-failed')));
        } else {
          check(`H ${c.label}：仅一条 display-resync-failed（reason=${c.resyncReason}）`, api.of('display-resync-failed').length === 1 && eq(api.of('display-resync-failed')[0], { type: 'display-resync-failed', version: 1, id: 'alpha', display: 'both', reason: c.resyncReason }), show(api.of('display-resync-failed')));
        }
        if (c.corrected) {
          check(`H ${c.label}：纠回系统勾错的选项（desktop）`, tray.menu !== oldMenu && eq(menuChecks(tray, 'alpha'), [false, true, false, false]), show(menuChecks(tray, 'alpha')));
        } else {
          check(`H ${c.label}：证明已落地时无需重建菜单（已勾 both）`, tray.menu === oldMenu && eq(menuChecks(tray, 'alpha'), [false, false, true, false]));
        }
        check(`H ${c.label}：POST 仅一次不重试，GET 恰好两次（初始 + 一次权威校对），trayPets 不被 HTTP 返回反向修改`, posts(b).length === 1 && configGets(b).length === 2 && api.state().trayPets[0].display === 'desktop', show({ posts: posts(b).length, gets: configGets(b).length, pets: api.state().trayPets }));
      } finally { api.cleanup(); }
    }
  }

  // ---------- H6. 旧请求的权威 GET 在途时用户又点了新目标：旧结论作废，不得通知宿主 ----------
  {
    const resyncGate = fx.deferred();
    const post2Gate = fx.deferred();
    let gets = 0;
    const { api, b, h } = await open(async (method, route, body, n) => {
      if (method === 'GET' && route === 'config') {
        gets += 1;
        if (gets === 1) return fx.jsonResponse(200, initial());
        return resyncGate.promise;
      }
      if (method === 'POST' && route === 'pet-display') {
        if (n === 1) throw new Error('ECONNRESET');
        return post2Gate.promise;
      }
      throw new Error('unexpected ' + method + ' ' + route);
    });
    try {
      ready(api);
      const tray = h.trayInstances[0];
      const oldMenu = tray.menu;
      clickChoice(tray, 'alpha', 'both'); // POST1 断 → 权威 GET 挂起
      await fx.waitFor(() => gets === 2 && api.state().trayActiveRequest !== null);
      clickChoice(tray, 'alpha', 'desktop'); // 用户改主意：排队新目标
      markSystemCheckedWrong(tray, 'alpha', 'desktop');
      await fx.ticks(6);
      resyncGate.resolve(fx.jsonResponse(200, merged({ alpha: 'both' }))); // 旧 POST 其实落地了
      const second = await fx.waitFor(() => posts(b).length === 2);
      await fx.ticks(4);
      check('H6a 旧校对即使显示旧目标已落地也作废：不发 display-change / resync-failed，随后只发新目标 POST', second && api.of('display-change').length === 0 && api.of('display-resync-failed').length === 0 && posts(b)[1].body.display === 'desktop' && posts(b).length === 2, show({ change: api.of('display-change'), resync: api.of('display-resync-failed'), posts: posts(b).map((p) => p.body.display) }));
      check('H6b 旧结论作废时不回写 trayPets、不把菜单改回旧目标（系统仍勾最新点击 desktop）', eq(menuChecks(tray, 'alpha'), [false, true, false, false]) && api.state().trayPets[0].display === 'desktop' && tray.menu === oldMenu, show({ checks: menuChecks(tray, 'alpha'), sameMenu: tray.menu === oldMenu, pets: api.state().trayPets }));
      post2Gate.resolve(fx.jsonResponse(200, merged({ alpha: 'desktop' })));
      const settled = await fx.waitFor(() => idle(api));
      await fx.ticks(6);
      check('H6c 新目标回到与已应用一致：全程无伪造的 display-change（旧 both 从未报给宿主），状态落定', settled && api.of('display-change').length === 0 && api.of('display-resync-failed').length === 0 && api.state().trayPets[0].display === 'desktop' && eq(menuChecks(tray, 'alpha'), [false, true, false, false]), show({ settled, change: api.of('display-change'), resync: api.of('display-resync-failed'), pets: api.state().trayPets }));
    } finally { api.cleanup(); }
  }

  // ---------- I. 旧成功 + 新请求显式失败：仍须一次权威 GET；旧写入已落地但无法证明新目标 → 冷恢复消息 ----------
  {
    const g1 = fx.deferred();
    const g2 = fx.deferred();
    const { api, b, h } = await open(async (method, route, body, n) => {
      if (method === 'GET' && route === 'config') return n === 1 ? fx.jsonResponse(200, initial()) : fx.jsonResponse(200, merged({ alpha: 'both' }));
      if (method === 'POST' && route === 'pet-display') return n === 1 ? g1.promise : g2.promise;
      throw new Error('unexpected ' + method + ' ' + route);
    });
    try {
      ready(api);
      const tray = h.trayInstances[0];
      const oldMenu = tray.menu;
      clickChoice(tray, 'alpha', 'both');
      await fx.waitFor(() => posts(b).length === 1);
      clickChoice(tray, 'alpha', 'desktop');
      await fx.ticks(6);
      check('I1 第一次在途时第二次点击排队（仍只有一次 POST）', posts(b).length === 1 && api.state().trayNextRequest && api.state().trayNextRequest.display === 'desktop');
      g1.resolve(fx.jsonResponse(200, merged({ alpha: 'both' })));
      const second = await fx.waitFor(() => posts(b).length === 2);
      check('I2 旧请求成功只发新请求、不通知宿主；trayPets 仍 desktop', second && api.of('display-change').length === 0 && api.state().trayPets[0].display === 'desktop', show(api.of('display-change')));
      markSystemCheckedWrong(tray, 'alpha', 'both'); // 系统菜单当前被点了 both
      g2.resolve(fx.jsonResponse(409, { ok: false, reason: 'conflict' }));
      const sent = await fx.waitFor(() => api.of('display-resync-failed').length === 1 && idle(api));
      check('I3 新请求显式失败（但此前有旧成功）→ 发 display-resync-failed，reason=resync-drift（GET 显示旧写入 both 已落地）', sent && eq(api.of('display-resync-failed')[0], { type: 'display-resync-failed', version: 1, id: 'alpha', display: 'desktop', reason: 'resync-drift' }), show(api.of('display-resync-failed')));
      check('I4 不误报 display-change；纠回当前已应用 desktop；POST 共 2 次不重试；GET 共 2 次', api.of('display-change').length === 0 && eq(menuChecks(tray, 'alpha'), [false, true, false, false]) && tray.menu !== oldMenu && posts(b).length === 2 && configGets(b).length === 2, show({ change: api.of('display-change').length, checks: menuChecks(tray, 'alpha'), posts: posts(b).length, gets: configGets(b).length }));
    } finally { api.cleanup(); }
  }

  // ---------- J. 退出 / 连接断开后：在途 POST 返回不得重建菜单或通知宿主 ----------
  {
    const gate = fx.deferred();
    const { api, b, h } = await open(normalHandler(async () => gate.promise));
    let tray;
    try {
      ready(api);
      tray = h.trayInstances[0];
      clickChoice(tray, 'alpha', 'both');
      await fx.waitFor(() => posts(b).length === 1);
      const menuBefore = tray.menu;
      h.sendHostMessage({ type: 'quit' });
      const quit = await fx.waitFor(() => api.state().quitting === true && tray.destroyed === true);
      check('J1 quit：进入退出、Tray 销毁、app.quit 被调用一次', quit && api.state().quitting === true && tray.destroyed === true && h.calls.quit === 1, show({ quitting: api.state().quitting, destroyed: tray.destroyed, quit: h.calls.quit }));
      gate.resolve(fx.jsonResponse(200, merged({ alpha: 'both' })));
      await fx.ticks(10);
      check('J2 quit 后在途 POST 成功返回：不发 display-change、不重建菜单、不新建 Tray、不改 trayPets', api.of('display-change').length === 0 && api.of('display-resync-failed').length === 0 && tray.menu === menuBefore && h.trayInstances.length === 1 && api.state().trayPets[0].display === 'desktop', show({ change: api.of('display-change').length, pets: api.state().trayPets }));
    } finally { api.cleanup(); }
  }
  {
    const gate = fx.deferred();
    const { api, b, h } = await open(normalHandler(async () => gate.promise));
    try {
      ready(api);
      const tray = h.trayInstances[0];
      clickChoice(tray, 'alpha', 'both');
      await fx.waitFor(() => posts(b).length === 1);
      const menuBefore = tray.menu;
      const proc = h.probe.context.process;
      proc.connected = false;
      proc.emit('disconnect');
      const gone = await fx.waitFor(() => api.state().hostGone === true && tray.destroyed === true);
      check('J3 disconnect：hostGone、Tray 销毁、app.exit(0)', gone && api.state().hostGone === true && tray.destroyed === true && h.calls.exit.includes(0), show({ gone: api.state().hostGone, destroyed: tray.destroyed, exit: h.calls.exit }));
      gate.resolve(fx.jsonResponse(200, merged({ alpha: 'both' })));
      await fx.ticks(10);
      check('J4 断开后在途 POST 成功返回：不发 display-change / resync-failed、不重建菜单', api.of('display-change').length === 0 && api.of('display-resync-failed').length === 0 && tray.menu === menuBefore && api.state().trayPets[0].display === 'desktop', show({ change: api.of('display-change').length, resync: api.of('display-resync-failed').length }));
    } finally { api.cleanup(); }
  }

  // ---------- K. 诊断快照写序：单个写任务 + 最新待写快照；失败后可继续 ----------
  {
    const { api, h } = await open(normalHandler());
    const stateFile = path.join(h.tmp, 'userData', 'tray-state.json');
    const fsPromises = fs.promises;
    const origWrite = fsPromises.writeFile;
    try {
      const firstDone = await fx.waitFor(() => fs.existsSync(stateFile) && api.state().traySnapshotWriting === null, 3000);
      check('K0 初始快照落盘（zh）', firstDone && JSON.parse(fs.readFileSync(stateFile, 'utf8')).menuLang === 'zh' && api.state().traySnapshotQueued === null, fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8').slice(0, 80) : 'missing');
      // (1) 第一次写慢、第二次写快：第二次必须等第一次结束才写，且最终只落最新（ja）
      const slow = [];
      const gate = fx.deferred();
      const started = fx.deferred();
      fsPromises.writeFile = async function patchedSlow(file, data, enc) {
        if (String(file) !== stateFile) return origWrite.call(this, file, data, enc);
        slow.push(JSON.parse(String(data)));
        if (slow.length === 1) { started.resolve(); await gate.promise; }
        return origWrite.call(this, file, data, enc);
      };
      try {
        setMenuLang(api, 'en'); tickLang(api);
        await fx.waitFor(() => slow.length === 1, 3000);
        check('K1 第一次快照写（en）开始并卡住', slow.length === 1 && slow[0].menuLang === 'en' && api.state().traySnapshotWriting !== null, show(slow.map((s) => s.menuLang)));
        setMenuLang(api, 'ja'); tickLang(api);
        await fx.ticks(10);
        const st = api.state();
        check('K2 写任务在途时第二次切换（ja）不并发启动第二次写，只挂最新待写快照', slow.length === 1 && st.traySnapshotQueued && st.traySnapshotQueued.menuLang === 'ja' && st.traySnapshotWriting !== null, show({ slow: slow.map((s) => s.menuLang), queued: st.traySnapshotQueued && st.traySnapshotQueued.menuLang }));
        gate.resolve();
        const done = await fx.waitFor(() => slow.length === 2 && api.state().traySnapshotWriting === null, 3000);
        const disk = done ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
        check('K3 放行后顺序写（en→ja），最终落盘为最新 ja（旧 en 不覆盖）', done && eq(slow.map((s) => s.menuLang), ['en', 'ja']) && disk && disk.menuLang === 'ja' && disk.pets.length === 4 && disk.choices.length === 4, show({ slow: slow.map((s) => s.menuLang), disk: disk && disk.menuLang }));
      } finally {
        fsPromises.writeFile = origWrite;
      }
      // (2) 写失败后可继续：第 1 次写抛错，最新挂起快照仍要落盘
      let attempts = 0;
      const persisted = [];
      fsPromises.writeFile = async function patchedFail(file, data, enc) {
        if (String(file) !== stateFile) return origWrite.call(this, file, data, enc);
        attempts += 1;
        if (attempts === 1) throw new Error('disk full (injected by b3-tray test)');
        await origWrite.call(this, file, data, enc);
        persisted.push(JSON.parse(String(data)));
      };
      try {
        setMenuLang(api, 'zh'); tickLang(api);
        setMenuLang(api, 'en'); tickLang(api);
        const done = await fx.waitFor(() => persisted.length === 1 && api.state().traySnapshotWriting === null, 3000);
        const disk = done ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
        check('K4 首次写失败后写任务可继续：最新挂起快照（en）落盘，磁盘为 en', done && attempts === 2 && eq(persisted.map((s) => s.menuLang), ['en']) && disk && disk.menuLang === 'en', show({ attempts, persisted: persisted.map((s) => s.menuLang), disk: disk && disk.menuLang }));
        check('K5 写任务结束后状态清空（无卡死标记）', api.state().traySnapshotWriting === null && api.state().traySnapshotQueued === null, show({ w: api.state().traySnapshotWriting, q: api.state().traySnapshotQueued && api.state().traySnapshotQueued.menuLang }));
      } finally {
        fsPromises.writeFile = origWrite;
      }
    } finally {
      fsPromises.writeFile = origWrite;
      api.cleanup();
    }
  }

  // ---------- L. sprite.js 桌面菜单请求：真实失败判断、可诊断无敏感信息提示、物理开关使用新读 display ----------
  {
    const jsonRes = (status, value) => ({ ok: status >= 200 && status < 300, status, json: async () => value });
    function loadSprite(handler) {
      const calls = [];
      const warns = [];
      const debug = {};
      const sandbox = {
        BASE: 'http://helper.test/dsh-columbina-pet-7340',
        window: { __dshPetDebug: debug, addEventListener() {}, removeEventListener() {} },
        console: { warn: (...a) => warns.push(a.map((x) => String(x)).join(' ')), log() {}, error() {} },
        navigator: {},
        VIEW: { x: -2048, y: 0 },
        WORK_AREAS: [{ x: 0, y: 0, width: 2048, height: 1223 }],
        fetch: async (url, init = {}) => {
          const method = String((init && init.method) || 'GET').toUpperCase();
          const u = String(url);
          const route = u.endsWith('/pet-display') ? 'pet-display' : u.endsWith('/config') ? 'config' : 'other';
          let body;
          try { body = init && init.body ? JSON.parse(init.body) : undefined; } catch { body = init && init.body; }
          calls.push({ method, route, url: u, body, cache: init && init.cache, headers: init && init.headers });
          if (method === 'GET' && route === 'config') return handler('GET', route, body);
          if (method === 'POST' && route === 'pet-display') return handler('POST', route, body);
          if (method === 'PUT' && route === 'config') return handler('PUT', route, body);
          throw new Error('unexpected ' + method + ' ' + u);
        },
        setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
        requestAnimationFrame() {}, devicePixelRatio: 1,
      };
      vm.createContext(sandbox);
      vm.runInContext(fx.helperFile('shared-core.js') + '\nvar S = PetShared;', sandbox, { filename: 'b3-tray-shared-core.js' });
      const PetSprite = vm.runInContext(fx.helperFile('sprite.js') + '\nPetSprite;', sandbox, { filename: 'b3-tray-sprite.js' });
      return { PetSprite, calls, warns, debug };
    }
    function spriteInst(PetSprite, pet = {}, physics = {}) {
      const sp = Object.create(PetSprite.prototype);
      sp.pet = { id: 'alpha', display: 'desktop', ...pet };
      sp.physics = { gravity: 1400, restitution: 0.78, ...physics };
      return sp;
    }
    const sensitive = (w) => /http:\/\/|https:\/\/|helper\.test|dsh-columbina|\/pet-display|\/etc\/|secret/i.test(w);

    try {
      // L1 setPetDisplay 成功
      {
        const s = loadSprite(async () => jsonRes(200, merged({ alpha: 'both' })));
        const sp = spriteInst(s.PetSprite);
        const r = await sp.setPetDisplay('both');
        check('L1 setPetDisplay 成功：true、debug 记录、sprite.pet.display 不被自行修改', r === true && eq(s.debug.lastDisplayRequest, { id: 'alpha', display: 'both', ok: true, reason: '' }) && sp.pet.display === 'desktop' && s.warns.length === 0, show({ r, d: s.debug.lastDisplayRequest, warns: s.warns }));
        check('L2 请求 POST /pet-display，载荷 id/display/source=desktop-menu，仅一次', s.calls.length === 1 && s.calls[0].method === 'POST' && s.calls[0].url === 'http://helper.test/dsh-columbina-pet-7340/pet-display' && s.calls[0].headers && s.calls[0].headers['content-type'] === 'application/json' && eq(s.calls[0].body, { id: 'alpha', display: 'both', source: 'desktop-menu' }), show(s.calls));
      }
      // L3 空 display 不发请求
      {
        const s = loadSprite(async () => { throw new Error('should not fetch'); });
        const sp = spriteInst(s.PetSprite);
        const r = await sp.setPetDisplay('');
        check('L3 空 display 直接 false，不发请求、不写 debug', r === false && s.calls.length === 0 && s.debug.lastDisplayRequest === undefined);
      }
      // L4 失败分类
      const displayCases = [
        ['HTTP 409', async () => ({ ok: false, status: 409, json: async () => ({ ok: false }) }), 'http-409'],
        ['HTTP 状态缺失', async () => ({ ok: false }), 'http-unknown'],
        ['2xx 非 JSON', async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }), 'unparsable'],
        ['2xx 数组', async () => jsonRes(200, []), 'bad-response'],
        ['2xx ok:false + 合法 reason', async () => jsonRes(200, { ok: false, reason: 'conflict' }), 'conflict'],
        ['2xx ok:false + 非法 reason（不做透传）', async () => jsonRes(200, { ok: false, reason: '../etc/passwd' }), 'rejected'],
        ['2xx 缺目标', async () => jsonRes(200, { columbina: { pets: [{ id: 'beta', display: 'both' }] } }), 'target-missing'],
        ['2xx 值不符（仍 desktop）', async () => jsonRes(200, merged()), 'value-mismatch'],
        ['网络拒绝', async () => { throw new Error('ECONNRESET http://helper.test/dsh-columbina-pet-7340/pet-display?token=secret'); }, 'network'],
      ];
      for (const [label, handler, reason] of displayCases) {
        const s = loadSprite(handler);
        const sp = spriteInst(s.PetSprite);
        const r = await sp.setPetDisplay('both');
        const w = s.warns.join(' | ');
        check(`L4 ${label}：false、debug.reason=${reason}、真实失败判断生效、不重试`, r === false && eq(s.debug.lastDisplayRequest, { id: 'alpha', display: 'both', ok: false, reason }) && s.calls.length === 1 && sp.pet.display === 'desktop', show({ r, debug: s.debug.lastDisplayRequest, calls: s.calls.length }));
        check(`L5 ${label}：warn 可诊断（pet/display/reason）且不含 URL/路径/响应内容`, s.warns.length === 1 && w.includes('pet=alpha') && w.includes('display=both') && w.includes('reason=' + reason) && !sensitive(w), w);
      }
      // L6 物理开关：再读配置拿到新 display（忽略 sprite.pet.display 的旧值），PUT 写回新值
      {
        const freshCfg = {
          main: {
            pets: [
              { id: 'alpha', name: 'Alpha', size: 462, display: 'both', balanceEnabled: true, position: { corner: 'bottom-right' }, whisperEnabled: true },
              { id: 'beta', name: 'Beta', size: 462, display: 'web' },
            ],
          },
        };
        const s = loadSprite(async (method, route) => {
          if (method === 'GET' && route === 'config') return jsonRes(200, freshCfg);
          if (method === 'PUT' && route === 'config') return jsonRes(200, { ok: true });
          throw new Error('unexpected ' + method);
        });
        const sp = spriteInst(s.PetSprite, { display: 'desktop' }, { gravity: 1400, restitution: 0.78 });
        const r = await sp.togglePhysics();
        const put = puts(s);
        check('L6 togglePhysics 成功：先 GET（cache:no-store）再 PUT，返回 true、debug 记录', r === true && s.calls.length === 2 && s.calls[0].method === 'GET' && s.calls[0].route === 'config' && s.calls[0].cache === 'no-store' && put.length === 1 && eq(s.debug.lastPhysicsRequest, { ok: true, reason: '' }) && s.warns.length === 0, show({ r, calls: s.calls.map((c) => [c.method, c.route, c.cache]), debug: s.debug.lastPhysicsRequest }));
        const sent = put[0] ? put[0].body : null;
        const expectedOff = { gravity: 0, restitution: 0, groundFriction: 8, ceilingBounce: false, throwPower: 0.02, petCollision: false };
        check('L7 PUT 配置中本宠 display 为新读到的 both（不是 sprite.pet.display 旧 desktop），并保留 main 条目宠物列表与字段', !!sent && eq(sent.physics, expectedOff) && sent.pets.length === 2 && eq(sent.pets[0], { id: 'alpha', name: 'Alpha', size: 462, balanceEnabled: true, display: 'both', position: { corner: 'bottom-right' }, whisperEnabled: true, workStatusEnabled: false, fixedEnabled: false }) && sent.pets[1].id === 'beta' && sent.pets[1].display === 'web', show(sent && sent.pets));
        check('L8 写回成功后 sprite.pet.display 仍不被本地篡改（由配置重载/热更新负责）', sp.pet.display === 'desktop');
      }
      // L9 关闭状态打开物理：PUT 写开启参数
      {
        const cfg = { main: { pets: [{ id: 'alpha', name: 'Alpha', size: 462, display: 'desktop' }] } };
        const s = loadSprite(async (method) => (method === 'GET' ? jsonRes(200, cfg) : jsonRes(200, { ok: true })));
        const sp = spriteInst(s.PetSprite, {}, { gravity: 0, restitution: 0 });
        const r = await sp.togglePhysics();
        const sent = puts(s)[0] && puts(s)[0].body;
        const expectedOn = { gravity: 1400, restitution: 0.78, groundFriction: 2.5, ceilingBounce: true, throwPower: 1, petCollision: false };
        check('L9 关闭→打开：PUT physics 为开启参数', r === true && !!sent && eq(sent.physics, expectedOn), show(sent && sent.physics));
      }
      // L10 物理开关失败路径：不 PUT、不重试、warn 无敏感信息
      const physicsCases = [
        ['GET 500', async (method) => (method === 'GET' ? { ok: false, status: 500, json: async () => ({}) } : jsonRes(200, { ok: true })), 0, 'config-http-500'],
        ['GET 非 JSON', async (method) => (method === 'GET' ? { ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } } : jsonRes(200, { ok: true })), 0, 'config-unparsable'],
        ['GET 数组', async (method) => (method === 'GET' ? jsonRes(200, []) : jsonRes(200, { ok: true })), 0, 'config-invalid'],
        ['本宠不在配置', async (method) => (method === 'GET' ? jsonRes(200, { main: { pets: [{ id: 'beta', display: 'both' }] } }) : jsonRes(200, { ok: true })), 0, 'pet-missing'],
        ['合并新值与 main 待写值不一致', async (method) => (method === 'GET' ? jsonRes(200, { columbina: { pets: [{ id: 'alpha', display: 'both' }] }, main: { pets: [{ id: 'alpha', display: 'desktop', size: 462 }] } }) : jsonRes(200, { ok: true })), 0, 'display-mismatch'],
        ['PUT 500', async (method) => (method === 'GET' ? jsonRes(200, { main: { pets: [{ id: 'alpha', display: 'both', size: 462 }] } }) : { ok: false, status: 500 }), 1, 'put-http-500'],
        ['网络拒绝', async () => { throw new Error('ECONNRESET http://helper.test/dsh-columbina-pet-7340/config'); }, 0, 'network'],
      ];
      for (const [label, handler, expectedPuts, reason] of physicsCases) {
        const s = loadSprite(handler);
        const sp = spriteInst(s.PetSprite, { display: 'desktop' }, { gravity: 1400, restitution: 0.78 });
        const r = await sp.togglePhysics();
        const w = s.warns.join(' | ');
        check(`L10 ${label}：false、不写配置、debug.reason=${reason}`, r === false && eq(s.debug.lastPhysicsRequest, { ok: false, reason }) && puts(s).length === expectedPuts && configGets(s).length === 1 && sp.pet.display === 'desktop', show({ r, debug: s.debug.lastPhysicsRequest, puts: puts(s).length, gets: configGets(s).length }));
        check(`L11 ${label}：warn 只含短 reason，无 URL/路径`, s.warns.length === 1 && w.includes('reason=' + reason) && !sensitive(w), w);
      }
    } catch (e) {
      check('L sprite.js 测试装载/执行未抛异常', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
    }
  }

  require('./_done.cjs')(pass, fail);
})().catch((e) => {
  check('测试脚本未捕获异常', false, e && e.stack ? e.stack.split('\n').slice(0, 6).join(' | ') : String(e));
  require('./_done.cjs')(pass, fail);
});
