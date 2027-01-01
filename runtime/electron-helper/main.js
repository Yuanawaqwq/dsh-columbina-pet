/**
 * dsh-pet desktop helper —— Electron 主进程
 *
 * 职责：为**每只桌面宠物**开一个独立的局部小窗口（透明、置顶、不可激活），
 * 窗口 = 宠物包围盒 + 四周外扩余量（renderer 的 WINDOW_MARGIN_RATIO，为气泡/弹窗预留空间），
 * 宠物移动时 renderer 逐帧上报 bounds，本进程 setContentBounds 让窗口跟随宠物。
 *
 * 为什么是「局部小窗口」而不是「全屏透明画布」：全屏透明置顶窗会触发 Windows DWM 视频合成黑屏
 * （播放中的视频画面变黑、声音继续）。触发与窗口**绝对尺寸无关**，需四项齐备：透明置顶 + 非点击穿透
 * + 可聚焦且已聚焦 + **完整盖住视频窗**（98% 覆盖即安全；一个仅占屏幕 26% 的小窗同样能触发，issue #60
 * 的单变量实测矩阵）。本进程恰好会凑齐前三项——悬停宠物即整窗翻成可交互、show() 出去的窗口本就是
 * 聚焦的——而全屏画布又把第四项白送（必然完整遮挡非全屏播放的视频），故"不做全屏画布"的结论不变，
 * 只是理由换成这套条件；现有形态靠**默认整窗穿透 + 小窗几乎不可能完整遮挡视频窗**规避。
 * （旧注释写作"窗口不全屏就不黑"，那是把 0.1.x 的「全屏画布 → 每宠小窗」与输入模型改造这两件
 * 同时发生的事，混成了一个自变量。）
 * 输入：窗口默认**整窗点击穿透**（setIgnoreMouseEvents(true,{forward:true})），渲染端在光标
 * 进/出宠物身体命中区时经 pet:set-interactive 翻转可交互——透明像素不挡下层应用，
 * 与浏览器 overlay（仅 .dsh-pet-hit 可交互）严格对齐。
 *
 * 数据通道（bridge 模式，DSH_PET_BRIDGE=1 由宿主注入）：
 * 渲染端不再直连宿主 WebServer（DSH Desktop 2.0.3+ 的浏览器访问闸门会拦无令牌裸 HTTP）——
 * 本进程注册自定义 scheme `dsh-columbina-pet-bridge://`，protocol.handle 收到渲染端请求后
 * 经 stdout JSON 行转发宿主，宿主通过本机 HTTP 回调应答。IPC 只发送退出或投递失败通知。
 * 宿主用与 HTTP 路由同一份 handlePetRoute 应答；素材应答带文件绝对路径，本进程读盘返回。
 * 无 DSH_PET_BRIDGE（手动 start-desktop / 开发流）时保持旧路径：渲染端直接 HTTP 访问宿主。
 *
 * 进程存亡（issue #56）：本进程的 stdout/stderr 是宿主给的管道，宿主一退出读端就消失（下一次写
 * 就是 EPIPE，而 Electron 默认处理器只会弹框且不退出）。故有「宿主存活」一节：管道守卫 +
 * 宿主 PID 探测，宿主没了就自己退——见那里的注释。
 *
 * 启动模式（issue #63）：若被以「纯 Node 模式」拉起（宿主透传了 ELECTRON_RUN_AS_NODE），内置
 * electron 模块不会注册，下面的 require 会失败——报一句能定位原因的话再退出，别只留 MODULE_NOT_FOUND。
 */
let electronApi;
try {
  electronApi = require('electron');
} catch (error) {
  process.stderr.write(
    '[dsh-pet helper] 启动失败：本进程被以「纯 Node 模式」拉起（ELECTRON_RUN_AS_NODE=' +
      JSON.stringify(process.env.ELECTRON_RUN_AS_NODE ?? null) +
      '）。该变量必须在 spawn 前删除（见 src/host/helper-process.ts 的 helperSpawnEnv），' +
      '运行期再删无效，设成空串会让 Electron 直接 abort。原始错误：' +
      (error instanceof Error ? error.message.split('\n')[0] : String(error)) +
      '\n',
  );
  process.exit(3);
}
const { app, BrowserWindow, ipcMain, screen, shell, protocol, Tray, Menu, nativeImage } = electronApi;
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const fsPromises = require('node:fs/promises');
const { createCallbackBridge, handleBridgeRequest } = require('./bridge-request.js');
// 点击穿透兜底通道的纯判定（不依赖 Electron 的 forward 鼠标钩子；见文件头注释）
const { decideWindowIgnore, pointerZone, bodyRect, POINTER_POLL_MS } = require('./pointer-target.js');
// 置顶看门狗：WS_EX_TOPMOST 只是样式位，不等于窗口真的在置顶带（见 topmost-watchdog.js 头部）
const {
  TOPMOST_WATCHDOG_TICK_MS,
  TOPMOST_WATCHDOG_ENABLED,
  shouldReassertTopmost,
  topmostLevel,
} = require('./topmost-watchdog.js');
// 宿主存活判定（issue #56：宿主退出 → 管道断开 → 自己退，绝不弹框、绝不留僵尸）
const { HOST_POLL_MS, hostIsGone, isBrokenPipeError, parseHostPid } = require('./host-liveness.js');
// 全局 DPI 线性化的纯判定与换算（含平台例外：macOS 的 DIP 已是「点」，无需补偿；见该文件头）
const { shouldLinearize, resolveForcedScale, resolvePetScale } = require('./dpi-linearization.js');
// 托盘的平台差异（模板图 / 左键是否自动弹菜单 / Dock）：规则住在模块里，main.js 只接线
const { trayPlatform } = require('./tray-platform.js');
const { buildDeskGeometry } = require('./desktop-geometry.js');

// 允许无用户手势直接播放（余额动画等）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// 显式定名：Helper 是被 `electron.exe <main.js>` 直接拉起的，Electron 取不到 app 名会回落成
// "Electron"，userData 便落到 %APPDATA%\Electron —— 那是所有这么跑的 Electron 脚本的公共目录，
// 我们的 DPI 缓存与 Chromium profile 都会和别人混在一起。必须赶在任何 getPath('userData') 之前设。
app.setName('dsh-columbina-pet-helper');

/** DPI 探测子进程模式：不建窗口，只把主屏 scaleFactor 打到 stdout 就退出（见 probePrimaryScale） */
const DPI_PROBE = process.env.DSH_PET_DPI_PROBE === '1';
/** 探测进程的输出标记（父进程按它抓值） */
const DPI_MARK = 'dsh-pet-primary-scale:';

// ---------- 宿主存活（issue #56）：管道断开 / 父进程消失 → 自己退出 ----------
//
// 【为什么必须自己退】宿主退出后，它在 helper 的 stdout/stderr 上握着的管道读端一起关闭；helper
// 下一次写（bridge 协议行 —— 渲染端每秒至少一条 /state 轮询）拿到 EPIPE。未处理的 'error'
// 事件 = 未捕获异常，而 Electron 主进程自带的处理器只弹一个模态框、**且不退出**
// （lib/browser/init.ts 原文注释："Don't quit on fatal error"）—— 桌宠就此卡死、进程赖着不走。
// 真机实测（宿主存活、只切断 stdout 管道）：那次写之后主线程彻底停住，14 秒里一次心跳都没有，
// 进程也一直没有退出。
//
// 两条路都要有，缺一不可：
//   ① 管道守卫：任何一次写失败都不许变成异常；管道断开本身就是"宿主已死"的铁证 → 立刻退。
//      它只在**上层真的写**的时候才触发；
//   ② 宿主探测：每 HOST_POLL_MS 用 kill(pid, 0) 问一次宿主还在不在，ESRCH 即退。
//      渲染端崩了/根本没起来时一次写都不会发生，只有 ② 能收敛。
// 两条路都只经 exitForDeadHost()，且只退一次。
let hostGone = false;
let tray = null;
const pointerWindows = new Map();
let pointerTimer;
/** 宿主没了 → 立刻退出。这里**不能**再打日志：管道已经断了，写只会再踩一次同一个错误 */
function exitForDeadHost() {
  if (hostGone) return;
  hostGone = true;
  destroyTray();
  app.exit(0); // 宿主消失是"环境要求我退"，不是自身崩溃，退出码 0
}

// ① 管道守卫：必须赶在**任何一次写**之前装上（probePrimaryScale 失败就会往 stderr 写）
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (isBrokenPipeError(error)) exitForDeadHost();
    // 其余流错误同样吞掉：Electron 的默认处理是弹模态框，任何流错误都不值得拿桌宠去换一个框
  });
}

// ② 宿主探测：DSH_PET_HOST_PID 由宿主 spawn 时注入；未注入/非法 → parseHostPid 给 0 → 不探测（不误退）。
// DPI 探测实例是一次性短命进程（它的父进程是 helper 而不是宿主），不参与这套机制。
const HOST_PID = parseHostPid(process.env.DSH_PET_HOST_PID);
if (!DPI_PROBE && HOST_PID > 0) {
  setInterval(() => {
    if (hostIsGone(HOST_PID)) exitForDeadHost();
  }, HOST_POLL_MS).unref?.();
}

// Windows 透明分层窗口（WS_EX_LAYERED）在 DWM 硬件加速合成下存在多处缺陷：
//   - 拖拽移动时窗口四周出现黑色边框（#37）
//   - 大透明窗移动覆盖小透明窗时，被覆盖窗口内容丢失（显示"消失"）
// 本进程只渲染轻量宠物动画（640×360），改走软件合成以规避上述缺陷，
// 不影响浏览器形态与主 DSH（独立进程）；非 Windows（macOS/Linux）合成路径不同，保留硬件加速。
if (process.platform === 'win32') {
  app.disableHardwareAcceleration();
}

// ---------- 全局 DPI 线性化（多显示器异构缩放的根因修复） ----------
//
// Windows 上 Chromium 的 DIP↔物理 换算是**逐显示器**的仿射变换，而且
// ScreenWin::DIPToScreenRect(hwnd, rect) 用的是「hwnd 当前归属屏」的那一组参数：
//   physical = (dip − D.dipOrigin) × D.scale + D.pixelOrigin
// 归属由 MonitorFromWindow(MONITOR_DEFAULTTONEAREST) 按面积占比决定，窗口骑缝时会反复翻转。
// 两屏缩放不同时，同一个 DIP 值在翻转前后落到不同物理位置、算出不同物理尺寸
// （实测 1.5/1.75 双屏：位置差 110px、924 DIP 宽的窗口尺寸差 231px），
// 于是 setContentBounds 每帧的落点在两套坐标系之间横跳 —— 这就是拖过屏缝时的「分身闪烁」，
// 也是两屏缩放一致时同样骑缝却毫无问题的原因。
//
// --force-device-scale-factor 让 Chromium 的 GetMonitorScaleFactors() 对所有显示器
// 直接返回同一个值，全部屏塌缩成**同一个**仿射变换 ⇒ DIPToScreenRect 的结果与窗口归属无关。
//
// 取值必须是 **1**，不能取主屏的 scaleFactor。实测（tools/probe-dpi.cjs，1.5 + 1.75 双屏）：
//   forced=1.5 → display.bounds 被二次缩放（主屏物理 3840 宽报成 1706 = 3840/1.5/1.5，
//                而同一块屏的 workArea 报 2560 = 3840/1.5，两者自相矛盾）。
//                DIPToScreenPoint 用 bounds.origin() 当 dipOrigin，于是
//                pixelOrigin(3840) ≠ dipOrigin(1706)×1.5，副屏多出 1281px 的**恒定**偏移——
//                比不加 switch 时的 75px 还糟。
//   forced=1   → bounds 与 workArea 一致，每块屏都满足 pixelOrigin == dipOrigin×scale，
//                DIP 与物理像素成为恒等映射，探针的 DELTA 全 0（尺寸差 231×151 也一并归零）。
// 所以这里锁死 1：坐标系 = Windows 物理像素，跨屏几何再无换算与舍入。
//
// 代价：宠物尺寸的单位从 DIP 变成物理像素，不补偿的话在 150% 的屏上会小 1/1.5。
// 用探测到的**真实主屏 scaleFactor** 乘进渲染端的 CONFIG.scale 抵掉（见 petScale()）——
// 主屏上的观感与修复前逐像素相同；其余屏改按主屏缩放渲染宠物（同尺寸同分辨率的两块屏上
// 物理大小反而一致了）。探测失败就整个不启用，退回修复前行为，不做没有补偿的缩放。
//
// 环境变量 DSH_PET_FORCE_DSF：'0' = 关闭本机制；其它正数 = 强制该值（排障用，会踩上面的 bug）。
//
// 「要不要启用 / 强制成几 / 渲染端乘几」三条规则已抽到 dpi-linearization.js（纯函数、带单测）——
// 其中包含一个平台例外：上面这套补偿的前提是「force-device-scale-factor 会把 DIP 换算成物理像素」，
// 那是 Windows 的行为，macOS 上不成立。原因与实测数据见该文件头，本文件不再复述。
//
// 取值时机是个麻烦：switch 必须在 app ready 之前设，而那时 screen 模块还不可用。
// 所以首次启动 spawn 一个自己的探测子进程（DSH_PET_DPI_PROBE=1，只打印 scaleFactor 就退出，
// ~0.5s）并把结果落盘；之后每次启动直接读缓存，零开销。

/** 主屏缩放缓存文件（userData 在 ready 前即可用） */
function dpiCacheFile() {
  return path.join(app.getPath('userData'), 'primary-scale.json');
}

function readCachedPrimaryScale() {
  try {
    const v = Number(JSON.parse(readFileSync(dpiCacheFile(), 'utf8')).scaleFactor);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0; // 首次启动/文件损坏：当作无缓存，重新探测
  }
}

function writeCachedPrimaryScale(value) {
  try {
    writeFileSync(dpiCacheFile(), JSON.stringify({ scaleFactor: value }), 'utf8');
  } catch (e) {
    console.error('[dsh-pet-desktop-helper] write dpi cache failed:', String(e && e.message ? e.message : e));
  }
}

/** 从探测子进程的输出里抓 scaleFactor（0 = 没抓到） */
function parseProbeOutput(text) {
  const m = new RegExp(DPI_MARK + '([0-9.]+)').exec(String(text || ''));
  const v = m ? Number(m[1]) : 0;
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** 拉起探测子进程读主屏 scaleFactor（同一个 electron + 同一个 main.js，走 DPI_PROBE 分支） */
function probePrimaryScale() {
  const opts = {
    env: { ...process.env, DSH_PET_DPI_PROBE: '1', DSH_PET_BRIDGE: '0', DSH_PET_SMOKE: '0' },
    timeout: 20000,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  let out = '';
  try {
    out = execFileSync(process.execPath, [__filename, '--dsh-pet-dpi-probe'], opts);
  } catch (e) {
    // 只认 stdout，不认退出码：一个不开窗口的 Electron 进程调 app.exit() 在 Windows 上
    // 偶发 0xC0000005（退出期访问违例），但那时值早就写出来了，丢掉它纯属浪费一次冷启动。
    out = e && e.stdout ? String(e.stdout) : '';
    if (!parseProbeOutput(out)) {
      const detail = [
        e && e.status !== undefined ? 'status=' + e.status : '',
        e && e.stderr ? 'stderr=' + String(e.stderr).trim().slice(0, 300) : '',
      ]
        .filter(Boolean)
        .join(' ');
      console.error(
        '[dsh-pet-desktop-helper] dpi probe failed:',
        String(e && e.message ? e.message : e).split('\n')[0],
        detail,
      );
      return 0; // 探测失败：不加 switch，退回修复前行为（多屏异构 DPI 会闪，但不影响可用性）
    }
  }
  const v = parseProbeOutput(out);
  if (v > 0) writeCachedPrimaryScale(v);
  return v;
}

/** 真实主屏 scaleFactor（探测所得；0 = 未知）。开启线性化后 screen API 只会报 1，只能靠它。 */
let PRIMARY_SCALE = 0;
/** 实际生效的强制缩放（0 = 未启用，坐标系维持修复前的逐屏 DIP） */
let FORCED_SCALE = 0;
const FORCE_DSF = process.env.DSH_PET_FORCE_DSF;
if (shouldLinearize({ platform: process.platform, dpiProbe: DPI_PROBE, forceDsf: FORCE_DSF })) {
  PRIMARY_SCALE = readCachedPrimaryScale() || probePrimaryScale();
  const forced = resolveForcedScale({ forceDsf: FORCE_DSF, primaryScale: PRIMARY_SCALE });
  if (forced > 0) {
    app.commandLine.appendSwitch('force-device-scale-factor', String(forced));
    FORCED_SCALE = forced;
  }
}

/**
 * 渲染端的 CONFIG.scale：宿主给的基准 × 物理像素补偿。
 * 线性化开启后 1 逻辑像素 = 1 物理像素，宠物按主屏缩放放大回原来的观感。
 */
function petScale() {
  return resolvePetScale({
    baseScale: process.env.DSH_PET_SCALE,
    primaryScale: PRIMARY_SCALE,
    forcedScale: FORCED_SCALE,
  });
}

/** bridge 模式：DSH_PET_BRIDGE=1（宿主注入）。开启时注册 dsh-columbina-pet-bridge scheme + 管道转发 */
const BRIDGE = process.env.DSH_PET_BRIDGE === '1';

/** 「打开网站」这一项的去向（宿主按自身形态注入）：
 *  'desktop' = 宿主是 DSH 桌面应用 → 唤起桌面应用主窗口；
 *  'site'    = dsh web / 独立模式 / 手写 start-desktop（无该变量）→ 原行为：默认浏览器打开站点。 */
const OPEN_TARGET = process.env.DSH_PET_OPEN_TARGET === 'desktop' ? 'desktop' : 'site';
/** 协议行前缀（与 helper-process.ts 的 BRIDGE_PREFIX 一致） */
const BRIDGE_PREFIX = 'dsh-columbina-pet-bridge:';

if (BRIDGE) {
  // 自定义 scheme：standard（可解析 URL）+ secure（按 https 对待）+ supportFetchAPI（fetch 可用）
  // + stream（视频流）+ corsEnabled（让 CORS 规则生效，配合响应里的 ACAO 头放行 file:// 源页面）
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'dsh-columbina-pet-bridge',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true,
        corsEnabled: true,
      },
    },
  ]);
}

/** 窗口表：petId -> BrowserWindow */
const windows = new Map();

/** win.id -> 上一次**请求**的内容区矩形（"x,y,w,h"）：pet:set-bounds 的去重基准，见那里的注释 */
const lastRequestedBounds = new Map();

/**
 * win.id -> 渲染端上报的窗口余量 `{ l, t }`（DIP）。
 * 上边距按气泡最大高度加高后**余量不再四边相等**，命中区不能再按「窗口宽/4」反推——
 * 这里存下来交给 pointer-target 的 spriteHitRect（见那里的注释）。
 */
const winMargins = new Map();

/**
 * 宠物间碰撞 broker 状态：petId -> { x, y, vx, vy, size, bottomPad }。
 * 来源：pet:set-bounds（位置+尺寸+速度，随漫游/拖拽/静止保真上报，每帧一次）+
 *       pet:report-flight（飞行中每 ~30ms 高频补充速度）。
 * 任何更新都广播全量给所有窗口——每窗飞行方用它做跨窗碰撞检测（滞后 ≤ 1 帧，可接受）。
 */
const petStates = new Map();

// 两窗可能同时依据旧速度计算出冲量。每对活窗在身体分开前只接纳第一组，
// 不设时间锁。以窗实例为键，换同名窗口不会继承上次的接触。
const contacts = new Map();
function touching(a, b) {
  const one = petStates.get(windowPetIds.get(a));
  const two = petStates.get(windowPetIds.get(b));
  if (!one || !two || one.size <= 0 || two.size <= 0) return false;
  const x = bodyRect(one.x, one.y, one.size, one.bottomPad);
  const y = bodyRect(two.x, two.y, two.size, two.bottomPad);
  return x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top;
}

function trackContact(a, b) {
  if (!contacts.has(a)) contacts.set(a, new Set());
  contacts.get(a).add(b);
}

// 即使只是一方先松开，另一窗口的预载也必须能立即开始下一次碰撞。
function endContact(win, peerId) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed?.()) return;
  try {
    win.webContents.send('pet:contact-end', peerId);
  } catch (error) {
    // 窗口退出时对端可能已失效，仍须清完其余接触和窗口登记。
    console.error('[dsh-pet-desktop-helper] contact-end send failed: ' + String(error));
  }
}

function releaseContacts(win, all = false) {
  const peers = contacts.get(win);
  if (!peers) return;
  for (const other of peers) {
    if (!all && touching(win, other)) continue;
    peers.delete(other);
    const back = contacts.get(other);
    back.delete(win);
    if (!back.size) contacts.delete(other);
    if (!all) endContact(win, windowPetIds.get(other));
    endContact(other, windowPetIds.get(win));
  }
  if (!peers.size) contacts.delete(win);
}

/** win → petId：只对仍在 windows 表里、且 owner 没被新窗顶替的窗口有效（见 registerPetWindow / petForSender） */
const windowPetIds = new WeakMap();

/** 登记宠物窗口的唯一入口：同一 petId 的新窗顶替旧窗后，旧窗的 sender 立即失效（windows.get(id) !== win） */
function registerPetWindow(petId, win) {
  const old = windows.get(petId);
  if (old && old !== win) {
    setPointerVisible(old, false);
    releaseContacts(old, true);
    petStates.delete(petId);
  }
  windows.set(petId, win);
  windowPetIds.set(win, petId);
}

/**
 * 所有渲染端输入的唯一身份查询：sender → petId。
 * 不是本进程登记窗口、已销毁、或已被同 petId 的新窗顶替的旧窗一律返回 undefined。
 */
function petForSender(sender) {
  const win = BrowserWindow.fromWebContents(sender);
  if (!win || win.isDestroyed()) return undefined;
  const petId = windowPetIds.get(win);
  if (!petId || windows.get(petId) !== win) return undefined;
  return petId;
}

// ---------- B3：显示位置热更新握手（desktop-ready / desktop-display / desktop-applied） ----------
//
// 仅宿主经 IPC 通道拉起的助手参与（process.connected）。手动 start-desktop、纯 HTTP 流程与
// DPI 探测子进程不宣告、也不接受热更新。所有「资格」都只属于当前这一个进程实例：
// 托盘建好 + 每个配置窗口都由该窗当前页面完成绑定后才宣告 desktop-ready（只发一次）；
// 之后任何窗口丢失/销毁/导航都会永久撤销资格，宿主必须换一个新 child 走冷恢复。
const HOST_IPC = process.connected === true && !DPI_PROBE;
/** 等渲染窗确认的最长时间：到点按 apply-timeout 否定，该 seq 不能再被后续到达的 ok 凑齐。 */
const DISPLAY_APPLY_TIMEOUT_MS = 4000;

/** 已进入退出流程（before-quit 之后）：不再建/重建菜单、不再发宿主消息。 */
let quitting = false;
/** petId → { win }：该窗口「当前页面」完成了绑定并报告就绪（每个 petId 只认当时的 owner 窗口）。 */
const rendererBindings = new Map();
let desktopReadySent = false;
/** 首个 desktop-ready 发出后若窗口丢失/导航，这里记下原因；之后永不再宣告、热更新一律 not-ready。 */
let desktopPoisonedReason = '';
/** 同一时刻只允许一份在途确认：{ seq, pets:[{id,display}], expected:Set, winById:Map, done:Set, timer } */
let displayPending = null;
let lastDisplaySeqHandled = -1;

function hasHostLink() {
  return process.connected === true && typeof process.send === 'function';
}

function hostLinkUsable() {
  return HOST_IPC && !hostGone && !quitting && hasHostLink();
}

/** 子 → 父消息的唯一出口：管道已断/正在退出时静默丢弃，绝不把退出流程拖进异常。 */
function sendHostEvent(message) {
  if (!hostLinkUsable()) return false;
  try {
    process.send(message);
    return true;
  } catch (e) {
    console.error('[dsh-pet-desktop-helper] host message failed: ' + (message && message.type) + ' ' + String(e && e.message ? e.message : e));
    return false;
  }
}

function isDesktopOrBoth(display) {
  return display === 'desktop' || display === 'both';
}

/** 只认仍登记在 windows 里、未销毁、且当前页面已绑定的那个窗口。 */
function boundWindowFor(petId) {
  const win = windows.get(petId);
  if (!win || win.isDestroyed()) return null;
  const binding = rendererBindings.get(petId);
  if (!binding || binding.win !== win) return null;
  return win;
}

function configuredDesktopIds() {
  return petsFromEnv().map((pet) => pet.id);
}

/** 全部条件齐备才宣告一次：托盘已按配置建好、窗口顺序与全体名单一致、每个当前页面都已绑定。 */
function tryAnnounceDesktopReady() {
  if (!HOST_IPC || desktopReadySent || desktopPoisonedReason || !hostLinkUsable()) return false;
  if (!trayReady || !Array.isArray(trayPets) || trayPets.length === 0) return false;
  const order = configuredDesktopIds();
  // 配置里同一 id 出现多次时无法一一对应窗口，绝不宣告（保守）。
  if (new Set(order).size !== order.length) return false;
  if (windows.size !== order.length) return false;
  const winList = [];
  for (const id of order) {
    const win = boundWindowFor(id);
    if (!win) return false;
    let bounds;
    try {
      bounds = win.getContentBounds();
    } catch {
      return false;
    }
    const width = Math.round(Number(bounds && bounds.width));
    const height = Math.round(Number(bounds && bounds.height));
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return false;
    // 实际窗口还包含边距、屏幕缩放和面板，另报渲染端绑定的角色逻辑尺寸。
    winList.push({ id, petId: id, size: rendererBindings.get(id).size, width, height });
  }
  // 托盘含全体宠物（web/none 也在内）；桌面窗口名单必须恰好是托盘里 desktop/both 的那部分，
  // 且相对顺序一致（宿主按同一份成品配置生成 target.menu 与窗口列表）。
  const visibleTrayIds = trayPets.filter((pet) => isDesktopOrBoth(pet.display)).map((pet) => pet.id);
  if (visibleTrayIds.length !== order.length || visibleTrayIds.some((id, i) => id !== order[i])) return false;
  desktopReadySent = true;
  lastDisplaySeqHandled = -1;
  const sent = sendHostEvent({
    type: 'desktop-ready',
    version: 1,
    seq: 0,
    windows: winList,
    tray: trayPets.map((pet) => ({ id: pet.id, name: pet.name, display: pet.display })),
  });
  if (!sent) {
    desktopReadySent = false;
    return false;
  }
  return true;
}

function rejectDisplay(seq, reason) {
  sendHostEvent({
    type: 'desktop-applied',
    version: 1,
    seq: Number.isInteger(seq) && seq >= 0 ? seq : -1,
    ok: false,
    reason,
  });
}

function failDisplayPending(pending, reason) {
  if (!pending || displayPending !== pending) return;
  displayPending = null;
  if (pending.timer) clearTimeout(pending.timer);
  sendHostEvent({ type: 'desktop-applied', version: 1, seq: pending.seq, ok: false, reason });
}

/**
 * 窗口丢失/销毁/导航：撤掉该窗当前页面的绑定；有在途确认以首因否定（该 seq 作废，迟到 ok 无效）；
 * 已宣告过 ready 的实例从此永久失格。被同 petId 新窗顶替的旧窗事件不会误伤新窗。
 */
function noteDesktopWindowGone(win, reason) {
  const petId = win ? windowPetIds.get(win) : undefined;
  if (!petId) return;
  if (windows.get(petId) !== win) return;
  rendererBindings.delete(petId);
  if (displayPending && displayPending.expected.has(petId)) failDisplayPending(displayPending, reason);
  if (desktopReadySent && !desktopPoisonedReason) desktopPoisonedReason = reason;
}

function handleDesktopDisplay(message) {
  if (!HOST_IPC || quitting || hostGone) return;
  const seq = Number.isInteger(message && message.seq) && message.seq >= 0 ? message.seq : -1;
  if (message.version !== 1) return rejectDisplay(seq, 'unsupported-version');
  if (seq < 0) return rejectDisplay(-1, 'bad-seq');
  if (displayPending) return rejectDisplay(seq, 'busy');
  if (!desktopReadySent || desktopPoisonedReason) return rejectDisplay(seq, 'not-ready');
  if (seq <= lastDisplaySeqHandled) return rejectDisplay(seq, 'stale-seq');
  const pets = message.pets;
  if (!Array.isArray(pets)) return rejectDisplay(seq, 'bad-message');
  const seen = new Set();
  for (const item of pets) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return rejectDisplay(seq, 'bad-message');
    if (!DISPLAY_CHOICE_VALUES.includes(item.display)) return rejectDisplay(seq, 'bad-display');
    if (seen.has(item.id)) return rejectDisplay(seq, 'bad-message');
    seen.add(item.id);
  }
  const order = configuredDesktopIds();
  if (!trayReady || !Array.isArray(trayPets)) return rejectDisplay(seq, 'not-ready');
  // 父进程发来的必须是全体配置名单的完整有序序列（缺项、多出、乱序全拒绝）；
  // 窗口名单只是其中 desktop/both 的那部分。
  if (pets.length !== trayPets.length || pets.some((item, i) => item.id !== trayPets[i].id)) return rejectDisplay(seq, 'pet-order');
  const prevById = new Map(trayPets.map((pet) => [pet.id, pet]));
  // 桌面可见集合与顺序不允许经热更新改变（需要窗口增减的切换由宿主冷替换）。
  const prevVisible = trayPets.filter((pet) => isDesktopOrBoth(pet.display)).map((pet) => pet.id);
  const nextVisible = pets.filter((pet) => isDesktopOrBoth(pet.display)).map((pet) => pet.id);
  if (prevVisible.length !== nextVisible.length || prevVisible.some((id, i) => id !== nextVisible[i])) {
    return rejectDisplay(seq, 'window-set-changed');
  }
  // 每项变更只能发生在 desktop 与 both 之间（web/none 的进出一律不归热更新管）。
  for (const item of pets) {
    const prev = prevById.get(item.id);
    if (item.display !== prev.display && !(isDesktopOrBoth(prev.display) && isDesktopOrBoth(item.display))) {
      return rejectDisplay(seq, 'display-set-change');
    }
  }
  if (windows.size !== order.length) return rejectDisplay(seq, 'window-missing');
  const winById = new Map();
  for (const id of order) {
    const win = boundWindowFor(id);
    if (!win) return rejectDisplay(seq, 'window-missing');
    winById.set(id, win);
  }
  lastDisplaySeqHandled = seq;
  const pending = {
    seq,
    pets: pets.map((item) => ({ id: item.id, display: item.display })),
    expected: new Set(order),
    winById,
    done: new Set(),
    timer: null,
  };
  displayPending = pending;
  pending.timer = setTimeout(() => {
    if (displayPending === pending) failDisplayPending(pending, 'apply-timeout');
  }, DISPLAY_APPLY_TIMEOUT_MS);
  pending.timer.unref?.();
  for (const id of order) {
    const win = winById.get(id);
    if (!win || win.isDestroyed() || boundWindowFor(id) !== win) {
      failDisplayPending(pending, 'window-lost');
      return;
    }
    try {
      win.webContents.send('pet:display-update', { version: 1, seq, pets: pending.pets });
    } catch {
      failDisplayPending(pending, 'window-lost');
      return;
    }
    // send 期间同步触发 closed/navigation 钩子时 pending 已被否定：立即停手。
    if (displayPending !== pending) return;
  }
}

function completeDisplayPending(pending) {
  if (displayPending !== pending) return;
  for (const id of pending.expected) {
    if (boundWindowFor(id) !== pending.winById.get(id)) {
      failDisplayPending(pending, 'window-lost');
      return;
    }
  }
  if (!tray || quitting || hostGone) {
    failDisplayPending(pending, 'tray-failed');
    return;
  }
  const prevPets = trayPets;
  const nameById = new Map(prevPets.map((pet) => [pet.id, pet.name]));
  const nextPets = pending.pets.map((item) => ({ id: item.id, name: nameById.get(item.id) ?? '', display: item.display }));
  trayPets = nextPets;
  trayGen += 1;
  let applied = false;
  try {
    applied = applyTrayMenu();
  } catch (e) {
    console.error('[dsh-pet-desktop-helper] tray rebuild failed: ' + String(e && e.message ? e.message : e));
  }
  if (!applied) {
    // 托盘没按新状态重建成功：回滚已应用状态，尽量把菜单恢复成旧勾选，再否定。
    trayPets = prevPets;
    trayGen += 1;
    if (!quitting && !hostGone && tray) {
      try {
        applyTrayMenu();
      } catch {
        /* 已是失败路径：保留首因 tray-failed */
      }
    }
    failDisplayPending(pending, 'tray-failed');
    return;
  }
  displayPending = null;
  if (pending.timer) clearTimeout(pending.timer);
  sendHostEvent({ type: 'desktop-applied', version: 1, seq: pending.seq, ok: true });
}

function handleDisplayBound(event, message) {
  if (!HOST_IPC || quitting || hostGone) return;
  if (desktopReadySent || desktopPoisonedReason) return; // 宣告过/已失格：重绑不改变资格
  const petId = petForSender(event.sender);
  if (!petId) return;
  if (!message || typeof message !== 'object' || message.petId !== petId) return;
  // 无效首报不能占用绑定。有效数值是否符合启动目标仍由宿主核对。
  if (!Number.isFinite(message.size) || message.size <= 0) return;
  const win = windows.get(petId);
  if (!win || win.isDestroyed()) return;
  const prev = rendererBindings.get(petId);
  if (prev && prev.win === win) return; // 幂等：同一页面重复上报不再触发宣告
  rendererBindings.set(petId, { win, size: message.size });
  tryAnnounceDesktopReady();
}

function handleDisplayApplied(event, message) {
  if (!HOST_IPC || quitting || hostGone) return;
  const petId = petForSender(event.sender);
  if (!petId) return; // 已销毁/被顶替/非本进程窗口：不计数
  const pending = displayPending;
  if (!pending || !message || typeof message !== 'object') return;
  if (message.seq !== pending.seq) return; // 重复、晚到或别的 seq：不改变结果
  if (message.petId !== petId) {
    failDisplayPending(pending, 'identity-mismatch');
    return;
  }
  if (!pending.expected.has(petId) || pending.winById.get(petId) !== windows.get(petId)) return;
  if (rendererBindings.get(petId)?.win !== windows.get(petId)) {
    failDisplayPending(pending, 'window-lost');
    return;
  }
  if (pending.done.has(petId)) return; // 每窗只计一次：重复的肯定/否定都不再改变结果
  if (message.ok === true) {
    pending.done.add(petId);
    if (pending.done.size === pending.expected.size) completeDisplayPending(pending);
    return;
  }
  if (message.ok === false) failDisplayPending(pending, 'renderer-rejected');
}

/** 宿主 → 子进程的全部消息入口：保留 quit / bridge-failed，其余 desktop-* 走热更新，未知类型一律拒绝。 */
function handleHostMessage(message) {
  if (message?.type === 'quit') {
    app.quit();
    return;
  }
  if (message?.type === 'bridge-failed') {
    bridge.failed(message.id);
    return;
  }
  if (!HOST_IPC) return;
  if (message && typeof message === 'object' && message.type === 'desktop-display') {
    handleDesktopDisplay(message);
    return;
  }
  const seq = message && Number.isInteger(message.seq) && message.seq >= 0 ? message.seq : -1;
  const reason = message && typeof message === 'object' && typeof message.type === 'string' ? 'unsupported-type' : 'bad-message';
  sendHostEvent({ type: 'desktop-applied', version: 1, seq, ok: false, reason });
}

/**
 * 收集当前登记且仍存活的宠物快照（碰撞检测的共享站场）。
 * exceptId 用于清场/就绪单播时剔除接收者自己的条目：2→1 关掉 B 后 A 收到的就是空对象 `{}`。
 * 空对象是有效消息（清场），与「没有可发的东西」无关，调用方不得用真值判断跳过。
 */
function snapshotPetStates(exceptId) {
  const states = {};
  for (const [pid, win] of windows) {
    if (pid === exceptId) continue;
    if (!win || win.isDestroyed() || windowPetIds.get(win) !== pid) continue;
    const s = petStates.get(pid);
    if (!s) continue;
    states[pid] = { x: s.x, y: s.y, vx: s.vx, vy: s.vy, size: s.size, bottomPad: s.bottomPad };
  }
  return states;
}

/** 单窗投递一份快照；接收方在检查后、发送时销毁/抛错只记日志，不能拖累其它窗 */
function sendStatesTo(win, states) {
  if (!win || win.isDestroyed()) return false;
  try {
    win.webContents.send('pet:flight-states', states);
    return true;
  } catch (error) {
    console.error(
      '[dsh-pet-desktop-helper] flight-states send failed: ' + String(error && error.message ? error.message : error),
    );
    return false;
  }
}

/**
 * 把当前全量宠物状态广播给所有窗口（碰撞检测的共享站场）。
 * omitSelf=false：普通更新，保持全量快照（含源窗口回声，本轮不省）；
 * omitSelf=true：关窗清场，逐窗剔除自己，2→1 时剩者也会收到一次 `{}`。
 */
function broadcastPetStates(omitSelf = false) {
  if (!omitSelf) {
    const states = snapshotPetStates();
    for (const win of windows.values()) sendStatesTo(win, states);
    return;
  }
  for (const [pid, win] of windows) {
    if (!win || win.isDestroyed() || windowPetIds.get(win) !== pid) continue;
    sendStatesTo(win, snapshotPetStates(pid));
  }
}

/** 碰撞站场状态的六个字段（x/y 是包围盒左上角，vx/vy 速度，size/bottomPad 身体盒参数） */
const FLIGHT_STATE_KEYS = ['x', 'y', 'vx', 'vy', 'size', 'bottomPad'];
const EMPTY_FLIGHT_STATE = Object.freeze({ x: 0, y: 0, vx: 0, vy: 0, size: 0, bottomPad: 0 });

/** 统一值逐项比较：两边六个字段都是有限数且一一相等才算同值（不取整：亚像素位置/速度/档位都要保真） */
function sameFlightState(prev, next) {
  if (!prev || !next) return false;
  for (const key of FLIGHT_STATE_KEYS) {
    if (!Number.isFinite(prev[key]) || !Number.isFinite(next[key]) || prev[key] !== next[key]) return false;
  }
  return true;
}

/**
 * 记录/更新一只宠物的状态并广播。
 * 只有统一值真变化才写快照并走普通广播（首次无旧值必写）；相同输入不建快照、不发送。
 * 两个调用点（pet:set-bounds / pet:report-flight）都传齐六个有限数字段，这里直接保存调用方新建的对象
 * （不再每帧 Object.assign 复制）；将来若有只给 partial 的调用方，按旧值归一化成完整六字段后再比较。
 * 单窗时普通广播没有接收者：先写 petStates 再跳过广播。关窗清场/就绪重绑不经此函数，空对象也照发。
 */
function updatePetState(petId, partial) {
  const prev = petStates.get(petId);
  let next = partial;
  if (!partial || !FLIGHT_STATE_KEYS.every((key) => Number.isFinite(partial[key]))) {
    const base = prev || EMPTY_FLIGHT_STATE;
    next = {};
    for (const key of FLIGHT_STATE_KEYS) {
      next[key] = partial && Number.isFinite(partial[key]) ? partial[key] : base[key];
    }
  }
  if (prev && sameFlightState(prev, next)) return;
  petStates.set(petId, next);
  if (contacts.size) releaseContacts(windows.get(petId));
  if (windows.size < 2) return;
  broadcastPetStates();
}

/**
 * 每窗口当前穿透状态（true = 整窗点击穿透）。所有 setIgnoreMouseEvents 只经本文件
 * （创建时初始化 + pet:set-interactive 翻转 + 光标兜底轮询），这里镜像真实状态，供冒烟断言/排查使用
 * （Electron 无 isIgnoringMouseEvents 取值 API）。
 */
const windowIgnore = new Map();

/** 翻转整窗穿透的**唯一出口**：状态与 windowIgnore 镜像永远一起更新（穿透期间保留 forward） */
function setWindowIgnore(win, ignore) {
  win.setIgnoreMouseEvents(ignore, { forward: true });
  windowIgnore.set(win.id, ignore);
}

/** 冒烟期间暂停兜底轮询：它按**真实光标**翻转 windowIgnore，会干扰冒烟对渲染端通道的断言 */
let pointerFallbackPaused = false;

/**
 * 每窗口「渲染端正拿着鼠标输入」标记（win.id → true/false），由渲染端经 `pet:input-busy` 上报。
 *
 * 为什么必须由渲染端说了算：兜底通道判定的是"光标与**窗口矩形**"的关系，而窗口矩形比宠物身体大
 * 一圈（四周各半只宠物的余量）。拖拽时宠物由 rAF 弹簧追赶光标、**滞后**于光标；甩得快时滞后量
 * 超过那一圈余量，光标就落在矩形外 → 判成"窗外" → 翻回穿透 → 渲染端正在拖拽的 window 级
 * pointermove/pointerup 全断（鼠标还按着，宠物却按旧速度"飞"出去，连松手都没人报）。
 *
 * 主进程**无法自行判断**这件事（光看光标位置和窗口位移分不清"拖拽跟手"与"漫游/抛掷"），
 * 而渲染端知道（拖拽中 / 菜单开着 / 对话弹窗开着）。所以只由它上报，busy 期间本进程绝不翻回穿透。
 */
const inputBusy = new Map();
/** 新渲染端把菜单/聊天框局部矩形单独上报，避免忙碌态下整窗透明余量吞点击。 */
const inputRegions = new Map();

// [#55] 系统鼠标钩子失效时仍可交互。同一拍只读一次光标，位置、输入租约与余量停留各窗独立。
function stopPointerPolling() {
  clearInterval(pointerTimer);
  pointerTimer = undefined;
  pointerWindows.clear();
}

function setPointerVisible(win, visible) {
  if (!visible || quitting || hostGone || windows.get(windowPetIds.get(win)) !== win) {
    if (pointerWindows.delete(win) && !pointerWindows.size) stopPointerPolling();
    return;
  }
  if (pointerWindows.has(win)) return; // 重复 show / did-finish-load 不重置计时
  pointerWindows.set(win, { lastAt: performance.now(), offBodyMs: 0 });
  pointerTimer ??= setInterval(pollVisiblePointers, POINTER_POLL_MS);
}

function pollVisiblePointers() {
  if (quitting || hostGone || pointerFallbackPaused) return;
  const now = performance.now();
  let point;
  for (const [win, state] of pointerWindows) {
    if (state.lastAt >= now) continue; // 原生调用中同步加入的窗口从下一拍开始
    if (win.isDestroyed() || windows.get(windowPetIds.get(win)) !== win) {
      setPointerVisible(win, false);
      continue;
    }
    let bounds;
    try {
      bounds = win.getBounds();
    } catch {
      continue; // 一窗暂不可读，不影响其他窗口
    }
    if (!bounds || bounds.width < 8 || bounds.height < 8) continue; // 首帧尺寸还没落定
    if (!point) {
      try {
        point = screen.getCursorScreenPoint();
        if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
      } catch {
        return; // 本轮无坐标，下一轮重试，绝不沿用旧值
      }
    }
    if (pointerWindows.get(win) !== state) continue; // 取样中可能关窗或被同 ID 新窗顶替
    pollWindowPointer(win, state, bounds, point, now);
  }
}

function pollWindowPointer(win, state, bounds, point, now) {
  const ignoring = windowIgnore.get(win.id) !== false;
  const busy = inputBusy.get(win.id) === true;
  const margins = winMargins.get(win.id);
  const zone = pointerZone(bounds, point, margins);
  // 错峰加入可能只过了 1 ms，不能记满一拍；休眠或冒烟暂停后也最多累加一拍。
  const elapsed = Math.min(POINTER_POLL_MS, now - state.lastAt);
  state.lastAt = now;
  state.offBodyMs = !busy && zone === 'margin' ? state.offBodyMs + elapsed : 0;
  const next = decideWindowIgnore(bounds, point, ignoring, busy, state.offBodyMs, inputRegions.get(win.id), margins, zone);
  if (next !== ignoring) {
    try {
      setWindowIgnore(win, next);
    } catch {
      // 原生翻转失败时镜像不变，下一拍按实时状态再判。
    }
  }
}

/**
 * 桌面宠物列表（[{id,size}]）：宿主经 DSH_PET_PETS 透传（每只宠物一个窗口）。
 * 解析失败/未透传（手动 start-desktop）时回落到单个默认宠物窗口；renderer 首帧发来的
 * set-bounds 会按真实配置自校正尺寸与位置。
 * **空数组是合法输入，不等于「未透传」**：宿主在「桌面宠物被全部关掉、但 Helper 仍需活着
 * 托住托盘」时会明确传 []（见 src/host/index.ts 的 desktopModeEverActive），此时必须建
 * 0 个窗口——回落成默认窗口会让渲染端读到「没有 desktop/both 宠物」并弹出红色错误条。
 */
function petsFromEnv() {
  try {
    const raw = process.env.DSH_PET_PETS || '';
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      return arr.map((p, i) => ({
        id: String(p?.id ?? `pet-${i}`),
        size: Number(p?.size) > 0 ? Number(p.size) : 462,
        index: i,
      }));
    }
  } catch {
    /* fallthrough */
  }
  return [{ id: 'main', size: 462, index: 0 }];
}

/** 窗口初始尺寸 = 宠物包围盒 + 四周外扩余量（4×0.5×size，与 renderer 的 WINDOW_MARGIN_RATIO 一致；
 *  renderer 首帧 set-bounds 会按真实配置精确覆盖，这里只是避免启动瞬间的尺寸跳变）。 */
function petWindowSize(size) {
  const height = (size * 9) / 16;
  const bottomPad = (size * (9 / 16) * (360 - 330)) / 360;
  const m = Math.round(size * 0.5);
  return { width: Math.round(size) + m * 2, height: Math.round(height + bottomPad) + m * 2 };
}

/**
 * 桌面几何：**逐显示器的工作区列表** + 它们的外接矩形 + 主屏下标。
 *
 * 外接矩形（hull）仍然是渲染端视口 VIEW 的来源——它只用作坐标系原点与比例换算基准。
 * 但所有边界判定（漫游落点 / 抛掷反弹 / 角落定位 / 菜单夹取）必须走 areas 的**并集**：
 * 显示器摆放不规则时 hull 里会有大片不属于任何屏的空洞，以 hull 为边界会把宠物放进去
 * （实测右倒 T 型双屏：hull 的 23.7% 是空洞，宠物飞进去就彻底看不见了）。
 */
function deskGeometry() {
  return buildDeskGeometry(screen.getAllDisplays(), screen.getPrimaryDisplay().id, process.platform);
}

function createPetWindows() {
  const geo = deskGeometry();
  const area = geo.hull;
  const configUrl = process.env.DSH_PET_CONFIG_URL || 'http://127.0.0.1:3080/dsh-columbina-pet-7340/config';
  const pets = petsFromEnv();
  const scale = petScale();
  for (const pet of pets) {
    // 初始窗口尺寸也要吃缩放补偿，否则启动瞬间会有一次可见的尺寸跳变
    const { width, height } = petWindowSize(pet.size * scale);
    const win = new BrowserWindow({
      width,
      height,
      x: area.x, // 初始左上角；renderer 首帧按配置角落/位置校正
      y: area.y,
      show: false,
      useContentSize: true,
      // macOS 默认会把已显示窗口的 y 钳到菜单栏下沿；局部画布的透明余量必须允许伸出屏幕。
      enableLargerThanScreen: true,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      // 可聚焦：对话输入框/菜单需要窗口焦点才能打字（focusable:false 会让输入框永远无法聚焦）。
      // 显示时使用 showInactive()，不打断其它应用；用户主动点对话输入框时仍然允许获得焦点。
      focusable: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        paintWhenInitiallyHidden: false,
        spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, topmostLevel(process.platform));
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // 窗口被其他窗口（另一只宠物）完全遮挡时，Chromium 默认会暂停本窗口渲染，
    // 导致大宠物移动盖过小宠物时小宠物显示为"消失"。关闭后台节流，让被遮挡
    // 窗口持续渲染，移开遮挡后立刻恢复显示。
    win.webContents.setBackgroundThrottling(false);
    // 后台仍在渲染时，最小化也可能保持 document.hidden === false。
    // 每个窗口只通知自己的页面。重载后补发快照，避免漏掉早于脚本注册的 show。
    function reportVisibility() {
      if (win.isDestroyed() || quitting || hostGone) return;
      const visible = win.isVisible() && !win.isMinimized();
      setPointerVisible(win, visible);
      try {
        win.webContents.send('pet:window-visible', visible);
      } catch {
        // 页面卸载时发送可能失败。主进程按窗口可见性收放轮询，重载完成后再补快照。
      }
    }
    for (const event of ['show', 'restore', 'hide', 'minimize']) win.on(event, reportVisibility);
    win.webContents.on('did-finish-load', reportVisibility);
    win.webContents.on('console-message', (event) => {
      const message = event.message;
      if (typeof message === 'string' && message.startsWith('[columbina-playback] ')) {
        process.stderr.write(message.replace(/[\r\n]/g, ' ') + '\n');
      }
    });
    // 屏蔽 Electron 默认右键菜单：右键菜单由渲染端统一自绘组件弹出（两端一致），绝无双菜单
    win.webContents.on('context-menu', (event) => event.preventDefault());
    // B3：主框架导航（含 reload）即视为旧页面作废——撤绑定、否定在途确认、ready 后永久失格。
    win.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
      if (isMainFrame === false) return;
      noteDesktopWindowGone(win, 'window-navigated');
    });
    win.webContents.once('destroyed', () => noteDesktopWindowGone(win, 'window-lost'));
    // 页面级缩放 = petScale()（渲染端 CONFIG.scale 的同一来源）：整窗内容统一放大，渲染端坐标系
    // 回到 CSS 像素——右键菜单/积分弹窗/聊天框等固定 px UI 随之恢复 DIP 观感，不再逐处补偿
    // （见 DESIGN.md §3.5；跨进程交换仍走物理像素，由渲染端 toScreen/toLocal 收口）。
    // webPreferences.zoomFactor 对 show:false 的窗口不生效（实测），须在加载完成后设置。
    win.webContents.on('did-finish-load', () => {
      win.webContents.setZoomFactor(scale);
    });
    // 默认整窗点击穿透（renderer 在光标进/出身体命中区时经 IPC 翻转可交互）；
    // forward:true 保证穿透期间 mousemove 仍转发进渲染端做命中判定。
    setWindowIgnore(win, true);
    // 两个启动信号只允许第一次显示窗口，不能把已经隐藏或最小化的窗口再拉起来。
    let shown = false;
    function showInitially() {
      if (shown || win.isDestroyed()) return;
      shown = true;
      if (!win.isVisible() && !win.isMinimized()) win.showInactive();
    }
    win.once('ready-to-show', showInitially);
    // [#55 兜底显示] paintWhenInitiallyHidden:false 时渲染器可能不产出首帧，ready-to-show 便永不触发
    // （Electron 文档原文：ready-to-show "will never fire if you use paintWhenInitiallyHidden: false"），
    // 而 show() 只挂在它上面 → 窗口永远隐藏（进程活着、宠物逻辑照跑，桌面上什么都没有）。
    // 页面加载完成后强制兜底一次；zoomFactor 的设置在更早注册的 did-finish-load 里，顺序不受影响。
    win.webContents.once('did-finish-load', () => {
      setTimeout(showInitially, 400);
    });
    // [置顶看门狗] 建窗时那次 setAlwaysOnTop 之后再没人复查过：外部任何一次 z 序扰动都能让桌宠
    // 沉到普通窗下面——而 `WS_EX_TOPMOST` 位还在（点击穿透的读-改-写会把它写回来），于是
    // "是不是置顶"永远查得出 true、宠物却再也看不见，用户侧只能重启 helper 才回来。
    // 这里低频重钉一次：落地就是 SetWindowPos(HWND_TOPMOST, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE)，
    // 不移动、不重绘、不抢焦点（判定的纯逻辑与全部依据见 topmost-watchdog.js）。
    //
    // 【注意】总开关 `TOPMOST_WATCHDOG_ENABLED` 当前是 **关闭** 的：重钉会把桌宠抬到所有置顶窗口
    // 之上，打断全屏游戏与截图。关闭的理由、代价、以及一个尚未解决的「显示桌面后误置顶」bug，
    // 都写在 topmost-watchdog.js 的文件头里 —— 要重新启用前请先读完那几节。
    let lastTopmostAssertMs = Date.now();
    let topmostTimer;
    if (TOPMOST_WATCHDOG_ENABLED) topmostTimer = setInterval(() => {
      const nowMs = Date.now();
      const due = shouldReassertTopmost(
        {
          nowMs,
          lastAssertMs: lastTopmostAssertMs,
          destroyed: win.isDestroyed(),
          visible: win.isVisible(),
          paused: pointerFallbackPaused,
        },
        TOPMOST_WATCHDOG_ENABLED,
      );
      if (!due) return;
      lastTopmostAssertMs = nowMs;
      win.setAlwaysOnTop(true, topmostLevel(process.platform));
    }, TOPMOST_WATCHDOG_TICK_MS);
    win.on('closed', () => {
      // 必须先于 windows.delete：noteDesktopWindowGone 要靠 windows.get(petId)===win 判断 owner。
      noteDesktopWindowGone(win, 'window-lost');
      setPointerVisible(win, false);
      clearInterval(topmostTimer);
      releaseContacts(win, true);
      windowPetIds.delete(win);
      // 只有 owner（windows 表里仍是这只窗）才删登记；被新窗顶替的旧窗迟到 close 不得误删新窗
      if (windows.get(pet.id) === win) {
        windows.delete(pet.id);
        petStates.delete(pet.id);
        // 清场走逐窗剔除自己：2→1 时剩下的那只必须立刻收到空对象，不能因为快照里还有它自己就跳过
        broadcastPetStates(true);
      }
      lastRequestedBounds.delete(win.id);
      winMargins.delete(win.id);
      windowIgnore.delete(win.id);
      inputBusy.delete(win.id);
      inputRegions.delete(win.id);
    });
    win
      .loadFile('index.html', {
        query: {
          configUrl,
          bridge: BRIDGE ? '1' : '0',
          // 工具项「打开网站」的文案按宿主形态自动变（见 sprite.js）：desktop=唤起桌面应用 / site=打开站点
          openTarget: OPEN_TARGET,
          scale: String(scale),
          petIndex: String(pet.index),
          workAreaW: String(area.width),
          workAreaH: String(area.height),
          workAreaX: String(area.x),
          workAreaY: String(area.y),
          // 逐屏工作区（屏幕坐标）+ 主屏下标：渲染端所有边界判定走它们的并集，不走外接矩形。
          // 首帧就要用（position() 定角落），所以走 query；运行期变化再经 pet:displays 推送。
          areas: JSON.stringify(geo.areas),
          workAreas: JSON.stringify(geo.workAreas),
          topInsetRatio: String(geo.topInsetRatio),
          // 逐屏完整面板（含任务栏区）：抛掷越界侧探测用（任务栏条带不当墙，见 shared/physics.ts）
          panels: JSON.stringify(geo.panels),
          primaryIndex: String(geo.primaryIndex),
        },
      })
      .catch((error) => {
        console.error(`[dsh-pet-desktop-helper] page load failed (${pet.id}):`, error);
        win.destroy();
      });
    registerPetWindow(pet.id, win);
  }
}

// ---------- bridge 协议（渲染端 custom scheme → 本进程 → 宿主 stdout JSON 行 + 本地回调） ----------
// 渲染端的每个 fetch 都落到 dsh-columbina-pet-bridge://，protocol.handle 把请求以一行 JSON 写 stdout 转发宿主。
// 宿主应答**不走近 0 号管道**：Electron 主进程在 Windows 上收不到 piped stdin（electron#4218），
// 所以本进程开一个 127.0.0.1 随机端口 HTTP 回调（DSH 闸门只拦 DSH WebServer 路由，管不到这里）；
// 请求行携带回调 URL，宿主处理完 POST 应答回来，按 id 唤醒等待中的请求。
// 素材（webm/字体/光标）：宿主只回文件绝对路径，本进程自行读盘应答（二进制不过管道）。
// 协议行统一前缀 BRIDGE_PREFIX，宿主侧按前缀区分协议与日志（console 输出也走 stdout）。

const bridge = createCallbackBridge(request => {
  process.stdout.write(BRIDGE_PREFIX + JSON.stringify(request) + '\n');
});
const bridgeRequest = bridge.request;

// 仅宿主启动的助手有 IPC。回调已到达或已超时时，迟到的失败通知无效。
if (process.connected && !DPI_PROBE) {
  process.on('message', handleHostMessage);
  process.once('disconnect', exitForDeadHost);
}

/** 本地回调服务器：宿主把应答 POST 到这里（127.0.0.1 随机端口，绕开 stdin/DSH 闸门） */
function startBridgeCallback() {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/respond') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('dsh-pet: not found');
      return;
    }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        bridge.respond(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain' });
        res.end('dsh-pet: bad payload');
      }
    });
    req.on('error', () => {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('dsh-pet: bad payload');
    });
  });
  server.on('error', (e) => {
    console.error('[dsh-pet-desktop-helper] bridge callback server error:', String(e && e.message ? e.message : e));
  });
  bridge.listen(server, startTray);
}

// ---------- 系统托盘：桌面端显示开关 ----------
// 仍有桌面宠物时，托盘能把其他宠物切回桌面。最后一只也切走时，宿主会停止助手和托盘。
// 读配置与写回都走渲染端在用的同一条 bridge（手动 start-desktop 流退回 HTTP）。
// 菜单是静态的，但每次切换 display 都会让宿主重启本进程（syncDesktop），新进程按新配置重建菜单，
// 所以这里不需要任何「重建菜单刷新勾选」的逻辑。

const PET_ROUTE = '/dsh-columbina-pet-7340';
const ORIGIN = new URL(process.env.DSH_PET_CONFIG_URL || 'http://127.0.0.1:3080/dsh-columbina-pet-7340/config').origin;
const TRAY_PLATFORM = trayPlatform(process.platform);

/** 与宿主 handlePetRoute 通信：bridge 模式走管道，手动 start-desktop 流退回 HTTP 直连 */
async function hostRequest(method, url, body) {
  if (BRIDGE) return bridgeRequest(method, url, body);
  const resp = await fetch(ORIGIN + url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body,
  });
  return { status: resp.status, body: await resp.text() };
}

/**
 * 显示位置四项（文案与 lib/client.js 的 displayMenuBranch 一致）。
 * 1.2.3 起托盘不再用「一个复选框翻转」——旧实现 desktop 点一下直接跳 none（屏幕上连托盘图标
 * 都会消失，成了单向门）。现在四项平铺、当前项打勾，任何一项都是显式选择。
 */
const DISPLAY_CHOICE_VALUES = ['web', 'desktop', 'both', 'none'];
/** 托盘文案三语：helper 主进程读不到渲染端的 menuLang，直接读共享的 prefs.json。 */
const TRAY_I18N = {
  zh: { tooltip: 'dsh-pet 桌面宠物', labels: ['仅网页', '仅桌面', '两者', '都不（隐藏）'] },
  en: { tooltip: 'dsh-pet desktop pet', labels: ['Web only', 'Desktop only', 'Both', 'Hidden'] },
  ja: { tooltip: 'dsh-pet デスクトップペット', labels: ['Webのみ', 'デスクトップのみ', '両方', '非表示'] },
};
const TRAY_LANG_FALLBACK = 'zh';
const trayPrefsFile = () => path.join(process.env.DSH_HOME || path.join(app.getPath('home'), '.dsh'),
  'columbina-pet', 'voice', 'prefs.json');
/** 读 prefs.json 的 menuLang；读不到（首次启动/文件损坏）一律回落中文。 */
const trayMenuLang = () => {
  try {
    const prefs = JSON.parse(readFileSync(trayPrefsFile(), 'utf8'));
    const lang = typeof prefs.menuLang === 'string' ? prefs.menuLang.trim() : '';
    return Object.prototype.hasOwnProperty.call(TRAY_I18N, lang) ? lang : TRAY_LANG_FALLBACK;
  } catch {
    return TRAY_LANG_FALLBACK;
  }
};
const displayChoices = (lang) => {
  const table = TRAY_I18N[lang] || TRAY_I18N[TRAY_LANG_FALLBACK];
  return DISPLAY_CHOICE_VALUES.map((value, index) => ({ value, label: table.labels[index] }));
};

/** 上一次**已应用**的菜单语言与宠物快照（含全部宠物，不只是桌面可见的）：语言变了原地重建，不必等 syncTray。 */
let trayLang = null;
let trayPets = [];
let trayReady = false;
/** 本地已应用状态（trayPets/trayLang 或托盘本身）每变一次 +1；异步旧返回凭它判断自己是否已过期。 */
let trayGen = 0;
let trayStartPromise = null;
let trayClickBound = false;

/** 诊断快照串行写：单个在写任务 + 最新一份待写快照（旧快照被新快照覆盖，值在入队时已捕获）。 */
let traySnapshotWriting = null;
let traySnapshotQueued = null;

/** 点击操作的单调 token：只有 token 仍是最新的请求才允许改托盘/通知宿主。 */
let trayClickSeq = 0;
/** 当前在途请求 { token, id, display, promise, resolve } */
let trayActiveRequest = null;
/** 最多排一个最新请求；更新的点击直接把它标成 superseded（它还没发过 POST）。 */
let trayNextRequest = null;
/** 被更新点击取代、但仍已成功写入宿主的请求：后续权威校对/成功方不得对外声称结果。 */
let trayStaleSuccess = false;

/** 成品聚合形状 { <条目>: <整份配置文档> }：所有条目全部宠物按文档顺序摊平（id/name/display 原样沿用）。 */
function menuPetsFromConfig(merged) {
  if (!merged || typeof merged !== 'object' || Array.isArray(merged)) return [];
  return Object.values(merged)
    .flatMap((conf) => (conf && Array.isArray(conf.pets) ? conf.pets : []))
    .map((pet) => ({
      id: String((pet && pet.id) || ''),
      name: String((pet && pet.name) || '').trim(), // host 已保证 name 缺失时回落 id
      display: String((pet && pet.display) || ''),
    }))
    .filter((pet) => pet.id);
}

function trayAlive() {
  return !quitting && !hostGone && !!tray;
}

function trayAppliedPet(id) {
  return Array.isArray(trayPets) ? trayPets.find((pet) => pet.id === id) : undefined;
}

function trayFailureLog(req, detail) {
  console.error(
    '[dsh-pet-desktop-helper] tray pet-display failed: token=' + req.token + ' id=' + req.id + ' ' + detail,
  );
}

function trayPetsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.id !== y.id || x.name !== y.name || x.display !== y.display) return false;
  }
  return true;
}

/** 权威 GET 是否能「证明」本次点击的目标已落地：只有目标 id 变为请求值、其余每项与本地已应用状态一致。 */
function trayConfigProvesTarget(configPets, appliedPets, req) {
  if (!Array.isArray(configPets) || !Array.isArray(appliedPets) || configPets.length !== appliedPets.length) return false;
  let targetSeen = false;
  for (let i = 0; i < configPets.length; i++) {
    const c = configPets[i];
    const a = appliedPets[i];
    if (!c || !a || c.id !== a.id || c.name !== a.name) return false;
    if (c.id === req.id) {
      if (c.display !== req.display) return false;
      targetSeen = true;
    } else if (c.display !== a.display) {
      return false;
    }
  }
  return targetSeen;
}

/** 失败/不确定后唯一允许的权威 GET 校对（不自动重发 POST）。 */
async function readAuthoritativeTrayConfig() {
  let resp;
  try {
    resp = await hostRequest('GET', PET_ROUTE + '/config');
  } catch {
    return { ok: false, reason: 'resync-failed' };
  }
  if (!resp || typeof resp.status !== 'number' || resp.status < 200 || resp.status >= 300) {
    return { ok: false, reason: 'resync-failed' };
  }
  let parsed;
  try {
    parsed = JSON.parse(resp.body || '');
  } catch {
    return { ok: false, reason: 'resync-invalid' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.ok === false) {
    return { ok: false, reason: 'resync-invalid' };
  }
  const pets = menuPetsFromConfig(parsed);
  if (!pets.length) return { ok: false, reason: 'resync-invalid' };
  return { ok: true, pets };
}

/** 托盘已确认目标：若当前已应用托盘状态尚未体现，就请宿主走协调（desktop-display 或冷重启）。 */
function reportTraySwitch(req) {
  if (!trayAlive()) return;
  const applied = trayAppliedPet(req.id);
  if (applied && applied.display === req.display) return; // 宿主已确认到托盘，无需重复协调
  sendHostEvent({ type: 'display-change', version: 1, id: req.id, display: req.display });
}

function reportTrayResyncFailed(req, reason) {
  if (!trayAlive()) return;
  sendHostEvent({ type: 'display-resync-failed', version: 1, id: req.id, display: req.display, reason });
}

/** 用最近已应用的 trayPets 重建菜单：纠正系统已勾错的 radio，也把托盘恢复成本地认定的事实。 */
function correctTrayMenu() {
  if (!trayAlive() || !trayReady) return;
  try {
    applyTrayMenu();
  } catch (e) {
    console.error('[dsh-pet-desktop-helper] tray menu correction failed:', String(e && e.message ? e.message : e));
  }
}

function startNextTrayRequest() {
  if (trayActiveRequest) return;
  const next = trayNextRequest;
  if (!next) return;
  trayNextRequest = null;
  if (!trayAlive() || !trayReady) {
    next.resolve({ ok: false, skipped: true });
    startNextTrayRequest();
    return;
  }
  trayActiveRequest = next;
  runTrayRequest(next);
}

async function runTrayRequest(req) {
  let outcome = 'failure';
  let failureDetail = '';
  let ambiguous = false;
  let parsed = null;
  let resp = null;
  try {
    resp = await hostRequest(
      'POST',
      PET_ROUTE + '/pet-display',
      JSON.stringify({ id: req.id, display: req.display, source: 'tray' }),
    );
  } catch {
    ambiguous = true;
    failureDetail = 'request-failed';
  }
  if (!ambiguous) {
    if (!resp || typeof resp.status !== 'number' || !Number.isFinite(resp.status)) {
      ambiguous = true;
      failureDetail = 'bad-response';
    } else if (resp.status < 200 || resp.status >= 300) {
      failureDetail = 'http-' + resp.status;
    } else {
      let okJson = true;
      try {
        parsed = JSON.parse(resp.body || '');
      } catch {
        okJson = false;
      }
      if (!okJson || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        ambiguous = true;
        failureDetail = 'unparsable';
      } else if (parsed.ok === false) {
        failureDetail = typeof parsed.reason === 'string' && parsed.reason ? parsed.reason : 'rejected';
      } else {
        const pets = menuPetsFromConfig(parsed);
        const hit = pets.find((pet) => pet.id === req.id);
        if (!hit) failureDetail = 'target-missing';
        else if (hit.display !== req.display) failureDetail = 'value-mismatch';
        else outcome = 'success';
      }
    }
  }

  // 已被更新点击取代：无论成功失败都不得再改托盘/通知宿主；只记下「旧写入可能已生效」供最新请求校对。
  if (req.token !== trayClickSeq) {
    if (outcome === 'success') trayStaleSuccess = true;
    if (trayActiveRequest === req) trayActiveRequest = null;
    trayFailureLog(req, 'superseded(' + outcome + (failureDetail ? ':' + failureDetail : '') + ')');
    req.resolve({ ok: failureDetail === 'request-failed' ? false : outcome === 'success', superseded: true });
    startNextTrayRequest();
    return;
  }

  if (outcome === 'success') {
    trayStaleSuccess = false;
    if (trayActiveRequest === req) trayActiveRequest = null;
    reportTraySwitch(req);
    req.resolve({ ok: true });
    startNextTrayRequest();
    return;
  }

  // 失败、但请求可能已写入（响应断/不可解析/无状态）或此前有旧请求成功过：只做一次权威 GET 校对。
  if (ambiguous || trayStaleSuccess) {
    trayFailureLog(req, (ambiguous ? 'ambiguous:' : 'stale-write:') + failureDetail);
    const res = await readAuthoritativeTrayConfig();
    if (req.token !== trayClickSeq) {
      // 校对期间又被更新的点击取代：本次结论作废，交给最新请求重新开始。
      trayStaleSuccess = false;
      if (trayActiveRequest === req) trayActiveRequest = null;
      req.resolve({ ok: false, superseded: true });
      startNextTrayRequest();
      return;
    }
    trayStaleSuccess = false;
    if (trayActiveRequest === req) trayActiveRequest = null;
    if (res.ok) {
      const appliedNow = Array.isArray(trayPets) ? trayPets : [];
      const current = trayAppliedPet(req.id);
      if (current && current.display === req.display && trayPetsEqual(res.pets, appliedNow)) {
        // 并发的桌面确认已经把托盘/宿主都带到目标：无需再协调。
        req.resolve({ ok: true, alreadyApplied: true });
      } else if (trayPetsEqual(res.pets, appliedNow)) {
        // 权威配置仍是旧状态：写入没有落地 → 纠正系统里可能已勾错的菜单，不上报宿主。
        trayFailureLog(req, 'resync:not-landed(' + failureDetail + ')');
        correctTrayMenu();
        req.resolve({ ok: false, reason: failureDetail });
      } else if (trayConfigProvesTarget(res.pets, appliedNow, req)) {
        // 权威配置证明本次目标确已落地：按成功处理，请宿主协调显示。
        req.resolve({ ok: true, verified: true });
        reportTraySwitch(req);
      } else {
        // 配置漂移且无法证明就是本次目标：不自动重发 POST，请宿主走冷恢复。
        trayFailureLog(req, 'resync:drift(' + res.reason + ')');
        correctTrayMenu();
        reportTrayResyncFailed(req, 'resync-drift');
        req.resolve({ ok: false, reason: 'resync-drift' });
      }
    } else {
      trayFailureLog(req, 'resync:' + res.reason + '(' + failureDetail + ')');
      correctTrayMenu();
      reportTrayResyncFailed(req, res.reason);
      req.resolve({ ok: false, reason: res.reason });
    }
    startNextTrayRequest();
    return;
  }

  // 明确失败（4xx/5xx 或合法 JSON 里的 ok:false）：只记录 token，纠正菜单，不上报宿主。
  trayFailureLog(req, 'status=' + (resp && resp.status) + ' reason=' + failureDetail);
  if (trayActiveRequest === req) trayActiveRequest = null;
  correctTrayMenu();
  req.resolve({ ok: false, reason: failureDetail });
  startNextTrayRequest();
}

function startTrayRequest(req) {
  trayActiveRequest = req;
  runTrayRequest(req).catch((e) => {
    // 兜底：内部异常也必须落定 promise、不卡死后续点击。
    trayFailureLog(req, 'internal-error:' + String(e && e.message ? e.message : e));
    if (trayActiveRequest === req) trayActiveRequest = null;
    req.resolve({ ok: false, reason: 'internal-error' });
    startNextTrayRequest();
  });
}

/**
 * 写回某只宠物的 display（返回的 promise 只用于测试/内部等待，进度界面不展示）：
 * 只有 2xx + 可解析 JSON + 非 ok:false + 合并结果里目标存在且值相符才算成功；始终保持来源 source:'tray'。
 * 不相干的失败只记录本次 token，系统菜单由最近已应用的 trayPets 纠正；最新点击的失败可能已被旧请求写脏，
 * 因此只允许一次带序号的权威 GET 校对，绝不自动重试 POST。
 */
function traySetPetDisplay(id, display) {
  if (!trayAlive() || !trayReady) return Promise.resolve({ ok: false, skipped: true });
  if (typeof id !== 'string' || !id || !trayAppliedPet(id)) return Promise.resolve({ ok: false, reason: 'unknown-pet' });
  if (!DISPLAY_CHOICE_VALUES.includes(display)) return Promise.resolve({ ok: false, reason: 'bad-request' });
  // 点击的目标正是在途请求：复用它（双击同一项不重复 POST）。若中间还排着另一个目标的点击，
  // 这次点击就是最新意图——取消排队项，把在途请求提升为最新（换新 token），其返回后按最新处理。
  if (
    trayActiveRequest &&
    trayActiveRequest.id === id &&
    trayActiveRequest.display === display
  ) {
    if (trayNextRequest) {
      const dropped = trayNextRequest;
      trayNextRequest = null;
      trayActiveRequest.token = ++trayClickSeq;
      dropped.resolve({ ok: false, superseded: true });
    }
    return trayActiveRequest.promise;
  }
  if (trayNextRequest && trayNextRequest.id === id && trayNextRequest.display === display) {
    return trayNextRequest.promise;
  }
  let resolveFn;
  const promise = new Promise((resolve) => {
    resolveFn = resolve;
  });
  const req = { token: ++trayClickSeq, id, display, promise, resolve: resolveFn };
  if (trayActiveRequest || trayNextRequest) {
    if (trayNextRequest) trayNextRequest.resolve({ ok: false, superseded: true });
    trayNextRequest = req;
    return promise;
  }
  startTrayRequest(req);
  return promise;
}

/** 托盘图标：包内 logo 缩到 16×16（macOS 要模板图，否则深色菜单栏下看不见） */
function trayIcon() {
  const file = path.join(__dirname, '..', '..', 'assets', 'logo.png');
  let img = nativeImage.createFromPath(file);
  if (img.isEmpty()) {
    // 读不到图标 = 托盘不可见但菜单逻辑照跑，最难查的一种坏法：必须留下能定位的日志
    console.error('[dsh-pet-desktop-helper] tray icon missing or unreadable: ' + file);
    return img;
  }
  img = img.resize({ width: 16, height: 16 });
  if (TRAY_PLATFORM.templateImage) img.setTemplateImage(true);
  return img;
}

/**
 * 建托盘：列出**配置里全部**宠物（含 display 为 web/none 的——它们当前不在桌面上、勾是空的，
 * 点一下就能送回来，这是托盘相对宠物右键菜单的增量）。勾 = 当前 display 含 desktop/both。
 */
/** 托盘菜单没法远程打开：每次建完落一份快照，出问题时这里是唯一取证点。 */
async function persistTraySnapshot(snapshot) {
  const trayStateFile = path.join(app.getPath('userData'), 'tray-state.json');
  await fsPromises.mkdir(path.dirname(trayStateFile), { recursive: true });
  await fsPromises.writeFile(trayStateFile, JSON.stringify(snapshot, null, 2), 'utf8');
}

/** 在建菜单的当下同步捕获快照：之后无论 await 多久/状态怎么变，落盘的都必须是那一刻的值。 */
function captureTraySnapshot() {
  return {
    at: new Date().toISOString(),
    menuLang: trayLang,
    pets: trayPets.map((pet) => ({ ...pet })),
    choices: displayChoices(trayLang).map((choice) => ({ ...choice })),
  };
}

/**
 * 诊断快照单写队列：单个在写任务 + 只保留最新一份待写快照。
 * 先入队后等待，所以两次写并发时落盘顺序与最新值都确定；某次失败只记日志，队列继续写后面的。
 */
function writeTraySnapshot() {
  let snapshot;
  try {
    snapshot = captureTraySnapshot();
  } catch (e) {
    console.error('[dsh-pet-desktop-helper] tray snapshot failed:', String(e && e.message ? e.message : e));
    return Promise.resolve();
  }
  traySnapshotQueued = snapshot;
  if (!traySnapshotWriting) {
    traySnapshotWriting = (async () => {
      try {
        while (traySnapshotQueued) {
          const next = traySnapshotQueued;
          traySnapshotQueued = null;
          try {
            await persistTraySnapshot(next);
          } catch (e) {
            console.error('[dsh-pet-desktop-helper] tray snapshot failed:', String(e && e.message ? e.message : e));
          }
        }
      } finally {
        traySnapshotWriting = null;
      }
    })();
  }
  return traySnapshotWriting;
}

/** 按当前已应用的 trayPets / trayLang 重建托盘菜单（建、换语言、纠错、采纳宿主确认都走这里）。 */
function applyTrayMenu() {
  if (!tray) return false;
  const table = TRAY_I18N[trayLang] || TRAY_I18N[TRAY_LANG_FALLBACK];
  const choices = displayChoices(trayLang);
  tray.setToolTip(table.tooltip);
  tray.setContextMenu(
    Menu.buildFromTemplate(
      trayPets.map((pet) => ({
        label: pet.name || pet.id,
        submenu: choices.map((choice) => ({
          label: choice.label,
          type: 'radio',
          checked: pet.display === choice.value,
          click: () => {
            void traySetPetDisplay(pet.id, choice.value);
          },
        })),
      })),
    ),
  );
  void writeTraySnapshot();
  return true;
}

/** 菜单语言是在渲染进程里改的，主进程没有事件可听——4s 看一次 prefs.json，变了就原地重建。 */
function watchTrayLang() {
  setInterval(() => {
    if (!tray || quitting || hostGone) return;
    const lang = trayMenuLang();
    if (lang === trayLang) return;
    const prevLang = trayLang;
    trayLang = lang;
    trayGen += 1;
    try {
      applyTrayMenu();
    } catch (e) {
      trayLang = prevLang; // 重建失败：保持旧语言，下一拍再看（以当时有效语言为准）
      console.error('[dsh-pet-desktop-helper] tray language rebuild failed:', String(e && e.message ? e.message : e));
      return;
    }
    console.error('[dsh-pet-desktop-helper] tray language -> ' + lang);
  }, 4000).unref?.();
}

/** 一次托盘初始化/刷新：只建一次 Tray、只绑一次 click；初始 GET 全程持有发起时的本地更新序号。 */
async function runStartTray() {
  const startGen = trayGen;
  let prevPets = trayPets;
  let prevLang = trayLang;
  try {
    const resp = await hostRequest('GET', PET_ROUTE + '/config');
    if (quitting || hostGone) return false;
    if (!resp || typeof resp.status !== 'number' || resp.status < 200 || resp.status >= 300) {
      throw new Error('config http ' + (resp && resp.status));
    }
    const merged = JSON.parse(resp.body || '{}');
    // 成品聚合的形状是 { <条目>: <整份配置文档> }——**顶层键不是宠物**，宠物在各条目的
    // `pets` 数组里。与渲染端同一契约（renderer.js 的 loadConfig → S.flattenConfigPets，
    // 规则源码见 src/shared/config.ts:26）。菜单只要 id/name/display，故不吹条目级字段。
    // 踩过的坑：把条目本身当宠物读 → name/display 恒为 undefined → 标题回落成 id（菜单只剩
    // 一个条目）、勾选恒为未选中、点击恒提交 desktop（现象就是「显示与不显示没区别」）。
    const pets = menuPetsFromConfig(merged);
    // 初始 GET 在途期间已有新配置经宿主确认被应用：旧返回作废，不得覆盖。
    if (trayGen !== startGen) return false;
    if (!pets.length) return false; // 配置里没有任何宠物：没有可切换的对象，不建托盘
    prevPets = trayPets;
    prevLang = trayLang;
    trayPets = pets;
    trayLang = trayMenuLang();
    trayGen += 1;
    if (!tray) tray = new Tray(trayIcon());
    // Windows 上 setContextMenu 只接管右键，左键默认什么都不做（macOS 相反：左键即弹菜单）。
    // click 只绑定一次（多次 startTray 也绝不重复绑）。
    if (TRAY_PLATFORM.leftClickPopsMenu && !trayClickBound) {
      trayClickBound = true;
      tray.on('click', () => {
        if (tray) tray.popUpContextMenu();
      });
    }
    const applied = applyTrayMenu();
    if (!applied) throw new Error('menu not applied');
    trayReady = true;
    tryAnnounceDesktopReady();
    return true;
  } catch (e) {
    // 初始化/刷新失败：回滚到此前已应用的状态（若有），保持未就绪/旧菜单，不向宿主宣告。
    if (trayGen === startGen + 1) {
      trayPets = prevPets;
      trayLang = prevLang;
      trayGen = startGen;
    }
    console.error('[dsh-pet-desktop-helper] tray init failed:', String(e && e.message ? e.message : e));
    return false;
  }
}

function startTray() {
  if (!trayStartPromise) trayStartPromise = runStartTray();
  return trayStartPromise;
}

app.whenReady().then(() => {
  // 探测子进程：此时没有 force-device-scale-factor，读到的是 Windows 的真实主屏缩放。
  // 退出推迟一拍——在 ready 回调里直接 app.exit() 会赶在 stdout 落盘前拆掉进程
  if (DPI_PROBE) {
    process.stdout.write(DPI_MARK + screen.getPrimaryDisplay().scaleFactor + '\n');
    setTimeout(() => app.exit(0), 0);
    return;
  }
  console.error(
    '[dsh-pet-desktop-helper] displays: ' +
      JSON.stringify(deskGeometry()) +
      ' forcedScaleFactor=' +
      (FORCED_SCALE || 'off') +
      ' primaryScale=' +
      (PRIMARY_SCALE || 'unknown') +
      ' petScale=' +
      petScale(),
  );

  if (BRIDGE) {
    // 自定义 scheme 接住渲染端全部请求（配置/余额/碎碎念/广播/素材）
    protocol.handle('dsh-columbina-pet-bridge', (request) =>
      handleBridgeRequest(request, { bridgeRequest }).catch((e) => {
        console.error('[dsh-pet-desktop-helper] bridge handler error:', String(e && e.message ? e.message : e));
        return new Response('dsh-pet: bridge error', {
          status: 502,
          headers: { 'access-control-allow-origin': '*' },
        });
      }),
    );
    startBridgeCallback();
  }

  // macOS：桌面宠物不该占 Dock——托盘才是桌面端的常驻入口，Dock 里多一个图标只会碍事
  if (TRAY_PLATFORM.hideDock && app.dock) app.dock.hide();

  // 桥接模式在本地端口开始监听后初始化托盘。建窗始终并行。
  if (!BRIDGE) void startTray();
  watchTrayLang();

  createPetWindows();

  // B3：渲染窗的绑定就绪与显示应用确认（只经 preload 白名单暴露的窄通道上报）。
  ipcMain.on('pet:display-bound', handleDisplayBound);
  ipcMain.on('pet:display-applied', handleDisplayApplied);

  // 宠物窗口跟随：renderer 逐帧上报窗口内容区位置/尺寸
  ipcMain.on('pet:set-bounds', (event, bounds) => {
    const petId = petForSender(event.sender);
    if (!petId) return;
    const win = windows.get(petId);
    const x = Number(bounds?.x);
    const y = Number(bounds?.y);
    const width = Number(bounds?.width);
    const height = Number(bounds?.height);
    if (![x, y, width, height].every(Number.isFinite)) return;
    // 去重必须比较**我们上一次请求的值**，绝不能拿 win.getContentBounds() 回读值来比：
    // 跨缩放屏的 DIP↔物理 往返有 ScaleToEnclosingRect（向外取整）与 origin 舍入，
    // 读回值与设定值永远不相等，去重永远不生效，反而变成每帧强制重设窗口位置。
    const rect = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    const key = rect.x + ',' + rect.y + ',' + rect.width + ',' + rect.height;
    if (lastRequestedBounds.get(win.id) !== key) {
      lastRequestedBounds.set(win.id, key);
      win.setContentBounds(rect, false);
    }
    // 窗口余量（左右/上）：命中区判定的依据，余量四边不再相等（上边距按气泡最大高度加高）
    const ml = Number(bounds?.marginL);
    const mt = Number(bounds?.marginT);
    if (Number.isFinite(ml) && Number.isFinite(mt)) winMargins.set(win.id, { l: ml, t: mt });
    // 碰撞站场：位置必须用**包围盒左上角**（renderer 显式上报 boxX/boxY）——
    // 窗口坐标 = 包围盒 − margin（半只宠物宽），直接拿窗口坐标会让跨窗检测整体错位
    const bx = Number(bounds?.boxX);
    const by = Number(bounds?.boxY);
    const size = Number(bounds?.size);
    // bottomPad=0 是合法几何值（脚底无额外垫高）：显式提供且 ≥0 就用新值；只有未提供/null/空串/负数/NaN
    // 才沿用旧值（最终落 0）。不能直接 Number(bounds?.bottomPad)：Number(null)/Number('')===0 会把缺省当 0。
    const rawPad = bounds?.bottomPad;
    const bottomPad = rawPad === null || rawPad === undefined || rawPad === '' ? NaN : Number(rawPad);
    const vx = Number(bounds?.vx);
    const vy = Number(bounds?.vy);
    // 位置 + 尺寸 + 速度一并登记：set-bounds 是每次位置变化都会触发的全量上报
    // （此前只更新 x/y，静止宠物 size 永远为 0，跨窗碰撞检测 `!o.size` 直接跳过它）；
    // 速度取渲染端上报值（飞行中实时、静止/拖拽 = 0），落地后不再残留旧飞行速度。
    updatePetState(petId, {
      x: Number.isFinite(bx) ? bx : x,
      y: Number.isFinite(by) ? by : y,
      size: Number.isFinite(size) && size > 0 ? size : petStates.get(petId)?.size || 0,
      bottomPad: Number.isFinite(bottomPad) && bottomPad >= 0 ? bottomPad : petStates.get(petId)?.bottomPad || 0,
      vx: Number.isFinite(vx) ? vx : 0,
      vy: Number.isFinite(vy) ? vy : 0,
    });
  });

  // 渲染端订阅完 pet:flight-states 后的无载荷就绪信号（B3 热更新握手落地前的后备）：
  // 只向 sender 的窗口单播其它活宠的当前状态，不让 did-finish-load 提前消耗唯一首帧。
  // 首只宠物且没有任何同伴窗口时不发空快照；有同伴窗口但对方尚未上报时发 {} 无害。
  ipcMain.on('pet:states-ready', (event) => {
    const petId = petForSender(event.sender);
    if (!petId) return;
    let hasPeer = false;
    for (const [pid, peerWin] of windows) {
      if (pid === petId) continue;
      if (peerWin && !peerWin.isDestroyed() && windowPetIds.get(peerWin) === pid) {
        hasPeer = true;
        break;
      }
    }
    if (!hasPeer) return;
    sendStatesTo(windows.get(petId), snapshotPetStates(petId));
  });

  // 飞行状态上报（碰撞站场）：renderer 飞行中每 ~30ms 上报一次自己的位置/速度/尺寸
  ipcMain.on('pet:report-flight', (event, state) => {
    const petId = petForSender(event.sender);
    if (!petId) return;
    const s = state || {};
    const x = Number(s.x);
    const y = Number(s.y);
    const vx = Number(s.vx);
    const vy = Number(s.vy);
    const size = Number(s.size);
    const rawPad = s.bottomPad;
    const bottomPad = rawPad === null || rawPad === undefined || rawPad === '' ? NaN : Number(rawPad);
    if (![x, y, vx, vy, size, bottomPad].every(Number.isFinite)) return;
    updatePetState(petId, { x, y, vx, vy, size, bottomPad });
  });

  // 先核对来源与目标。双端冲量必须在这里统一决定，发送方不能在本地先弹一次。
  ipcMain.on('pet:collide-result', (event, payload) => {
    const senderId = petForSender(event.sender);
    if (!senderId) return;
    const targetId = payload && typeof payload === 'object' ? String(payload.targetId || '') : '';
    const vx = Number(payload?.vx);
    const vy = Number(payload?.vy);
    const source = windows.get(senderId);
    const targetWin = windows.get(targetId);
    if (!targetId || targetId === senderId || !Number.isFinite(vx) || !Number.isFinite(vy) ||
        !targetWin || targetWin.isDestroyed() || windowPetIds.get(targetWin) !== targetId) {
      if (payload?.rebound !== undefined) endContact(source, targetId);
      return;
    }
    if (payload.rebound !== undefined) {
      const own = payload.rebound;
      if (contacts.get(source)?.has(targetWin)) return;
      if (!own || !Number.isFinite(own.vx) || !Number.isFinite(own.vy) ||
          !Number.isSafeInteger(own.token) || !touching(source, targetWin)) {
        endContact(source, targetId);
        return;
      }
      trackContact(source, targetWin);
      trackContact(targetWin, source);
      source.webContents.send('pet:hit', { vx: own.vx, vy: own.vy, token: own.token });
    }
    // 兼容旧窗口只上报目标冲量的消息，旧调用者已在本地处理自身回弹。
    targetWin.webContents.send('pet:hit', { vx, vy });
  });

  // 点击穿透翻转：renderer 在光标进/出身体命中区时上报；穿透期间仍保留 forward（mousemove 继续转发）。
  // 兜底轮询（见 pollVisiblePointers）也走同一个出口 setWindowIgnore，两条通道共享同一份镜像状态。
  ipcMain.on('pet:set-interactive', (event, interactive) => {
    const petId = petForSender(event.sender);
    if (!petId) return;
    const win = windows.get(petId);
    const input = inputRegions.get(win.id);
    // 渲染端的旧 menuOpen/chatOpen 守卫会请求整窗可交互；这里按真实光标和控件矩形裁定。
    const ignoring =
      interactive && input && inputBusy.get(win.id)
        ? decideWindowIgnore(
            win.getContentBounds(),
            screen.getCursorScreenPoint(),
            false,
            true,
            0,
            input,
            winMargins.get(win.id),
          )
        : !interactive;
    setWindowIgnore(win, ignoring);
  });

  // 拖拽持有完整输入租约；菜单/对话则由 inputRegions 把交互限制在实际控件矩形内。
  // 只存标记、不直接翻转窗口——**唯一出口**仍是 setWindowIgnore（在兜底轮询里按完整规则判定），
  // 否则会出现"两条通道抢着翻同一个窗口"的竞态。
  // 设置面板要焦点：showInactive 出来的窗口渲染端 focus() 无效，只能主进程代劳。
  ipcMain.on('pet:focus-window', (event) => {
    const petId = petForSender(event.sender);
    if (petId) windows.get(petId).focus();
  });

  ipcMain.on('pet:input-busy', (event, busy) => {
    const petId = petForSender(event.sender);
    if (!petId) return;
    const win = windows.get(petId);
    inputBusy.set(win.id, !!busy);
  });

  ipcMain.on('pet:input-regions', (event, input) => {
    const petId = petForSender(event.sender);
    if (!petId) return;
    const win = windows.get(petId);
    if (!input || !Array.isArray(input.rects)) return;
    const rects = input.rects.filter(
      (r) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0,
    );
    inputRegions.set(win.id, { dragging: input.dragging === true, rects });
  });

  // 右键菜单「打开网站」：交给**系统默认浏览器**打开（等效于网页里 Ctrl+点击链接新标签页），
  // 不建专属窗口——宠物窗口机制是透明小窗，不该承载常规网页浏览。URL 由渲染端从
  // configUrl 推导 = DSH webServer 端口，端口变化自动跟随
  const openSite = (url) => {
    // 宿主注入的已鉴权站点 URL（含本进程启动令牌）：DSH 只在 `GET /` 接受它并换发绑定 authority 的
    // 浏览器 Cookie，裸 origin 在默认浏览器里必然 401（#87）。令牌等价登录态，所以**只在与目标同
    // origin 时**才启用——绝不让它被带去别的站点；取不到该变量（旧宿主 / standalone / 手写
    // start-desktop）时，行为与以前完全一致。
    let target = url;
    const authed = process.env.DSH_PET_SITE_URL || '';
    if (/^https?:[/][/]/.test(authed)) {
      try {
        if (new URL(authed).origin === new URL(url).origin) target = authed;
      } catch {
        /* 形状不对：保持裸地址（原行为） */
      }
    }
    shell.openExternal(target).catch((error) => {
      console.error('[dsh-pet-desktop-helper] openExternal failed:', error);
    });
  };

  // 去向由宿主形态决定（OPEN_TARGET，宿主按自身形态注入）：
  //   desktop（宿主 = DSH 桌面应用）→ 用应用自注册的 dsh:// 协议把主窗口叫回前台：已运行则第二个实例
  //     被单实例锁拦下、宿主收到 second-instance 后 focusPrimaryWindow()；未运行则协议直接把应用拉起来。
  //     比 spawn 宿主 exe 干净——不必处理 ELECTRON_RUN_AS_NODE（spawn 继承它就成了 node 模式，起不了界面）
  //     与安装路径探测。
  //   site（dsh web / 独立模式）→ 原行为：系统默认浏览器打开站点。
  ipcMain.on('pet:open-site', (event, payload) => {
    if (!petForSender(event.sender)) return;
    const url = payload && typeof payload === 'object' ? String(payload.url || '') : '';
    if (!/^https?:[/][/]/.test(url)) return;
    if (OPEN_TARGET === 'desktop') {
      // 协议未注册（绿色版 / 注册表被清）时回落成打开站点，至少不是"点了没反应"
      shell.openExternal('dsh://open').catch((error) => {
        console.error('[dsh-pet-desktop-helper] open dsh:// failed, falling back to site:', error);
        openSite(url);
      });
      return;
    }
    openSite(url);
  });

  // 显示器热更新：分辨率/缩放变化、插拔屏、旋转都会让桌面几何失效。原先几何只在
  // createPetWindows() 算一次并经 URL query 注入，渲染端 VIEW 是模块顶层常量，运行期永不更新——
  // 表现为「改了分辨率后可移动范围还是旧的」。这里重算并推给所有窗口，渲染端就地重挂。
  let displaysTimer = null;
  const pushDisplays = () => {
    const geo = deskGeometry();
    lastRequestedBounds.clear(); // 坐标系变了，去重缓存作废，下一帧必须真的重设一次
    for (const win of windows.values()) {
      if (!win.isDestroyed()) win.webContents.send('pet:displays', geo);
    }
    console.error('[dsh-pet-desktop-helper] displays changed: ' + JSON.stringify(geo));
    // 主屏缩放可能一起变了（它决定宠物的尺寸补偿）。线性化生效期间 screen API 只报被强制的值，
    // 真实值只能靠探测子进程拿；不一致就刷新缓存，下次启动自动用上。
    if (FORCED_SCALE > 0) {
      setTimeout(() => {
        const real = probePrimaryScale();
        if (real > 0 && Math.abs(real - PRIMARY_SCALE) > 1e-6) {
          console.error(
            '[dsh-pet-desktop-helper] primary scaleFactor changed ' +
              PRIMARY_SCALE +
              ' -> ' +
              real +
              '; restart the desktop pet to resize',
          );
        }
      }, 1000).unref?.();
    }
  };
  /** 显示器事件会连发（一次改动能来好几条），去抖后只重算一次 */
  const scheduleDisplays = () => {
    if (displaysTimer) clearTimeout(displaysTimer);
    displaysTimer = setTimeout(() => {
      displaysTimer = null;
      pushDisplays();
    }, 300);
  };
  screen.on('display-metrics-changed', scheduleDisplays);
  screen.on('display-added', scheduleDisplays);
  screen.on('display-removed', scheduleDisplays);

  // 冒烟自检模式（默认关闭）：DSH_PET_SMOKE=1 时延时截图到 DSH_PET_SMOKE_OUT 后退出，
  // 用于验证窗口/渲染/动画链路（如 CI 或本地验证）。
  if (process.env.DSH_PET_SMOKE === '1') {
    const smokeOut = process.env.DSH_PET_SMOKE_OUT || path.join(app.getPath('temp'), 'dsh-pet-smoke.png');
    const afterMs = Number(process.env.DSH_PET_SMOKE_AFTER_MS || 9000);
    const target = windows.values().next().value;
    if (target) {
      // 转发渲染端 console（定位动画/余额/错误问题）
      target.webContents.on('console-message', (event) => {
        console.log(`[renderer:${event.level}] ${event.message}`);
      });
    }
    setTimeout(async () => {
      try {
        const first = windows.values().next().value;
        if (first && !first.isDestroyed()) {
          const dump = await first.webContents.executeJavaScript(`(async () => ({
            hasBridge: typeof window.petBridge !== 'undefined',
            hasSetInteractive: typeof window.petBridge?.setInteractive === 'function',
            viewport: window.innerWidth + 'x' + window.innerHeight,
            dpr: window.devicePixelRatio,
            debug: window.__dshPetDebug || null,
            sprites: document.querySelectorAll('.pet-sprite').length,
            errorVisible: document.getElementById('pet-error').classList.contains('visible'),
            errorText: document.getElementById('pet-error').textContent,
            firstBubble: (document.querySelector('.pet-bubble.is-on') || { textContent: '' }).textContent.slice(0, 120),
            hitCursor: (function () {
              var hit = document.querySelector('.pet-hit');
              return hit ? getComputedStyle(hit).cursor : '';
            })(),
            dragTransform: (function () {
              var hit = document.querySelector('.pet-hit');
              var stage = document.querySelector('.pet-stage');
              if (!hit || !stage) return 'no-sprite';
              var out = { idle: stage.style.transform };
              hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 120, screenX: 120, screenY: 120, pointerId: 91 }));
              out.duringClick = stage.style.transform;
              hit.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 120, clientY: 120, screenX: 120, screenY: 120, pointerId: 91 }));
              out.afterClick = stage.style.transform;
              hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200, screenX: 200, screenY: 200, pointerId: 92 }));
              hit.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 280, clientY: 240, screenX: 280, screenY: 240, pointerId: 92 }));
              out.duringDrag = stage.style.transform;
              window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 280, clientY: 240, screenX: 280, screenY: 240, pointerId: 92 }));
              out.afterDrag = stage.style.transform;
              return out;
            })(),
            releaseKeptPosition: await (async function () {
              // 独立不变量：把宠物先拖到工作区内的固定安全点（600,300），松手后窗口位置必须原地不动。
              // 拖拽抛掷物理（弹簧跟手+甩抛）下：指针长距跳跃后弹簧需要 ~0.3s 收敛，
              // 松手前停留超过 RELEASE_STALE_MS(150ms) 判为「温柔放下」（估速 null，不抛掷）——
              // 所以先等弹簧到位、再停留才松手，只测"释放瞬间是否位移"。
              var d = window.__dshPetDebug;
              var hit = document.querySelector('.pet-hit');
              if (!d || !d.dragPos || !hit) return null;
              var P = { x: d.dragPos.x, y: d.dragPos.y };
              var T = { x: 600, y: 300 }; // 目标窗口左上角（1708×1020 工作区内，远离四边）
              var upX = 1000 + (T.x - P.x);
              var upY = 600 + (T.y - P.y);
              var sleep = function (ms) {
                return new Promise(function (r) {
                  setTimeout(r, ms);
                });
              };
              hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 1000, clientY: 600, screenX: 1000, screenY: 600, pointerId: 93 }));
              hit.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: upX, clientY: upY, screenX: upX, screenY: upY, pointerId: 93 }));
              await sleep(400); // 弹簧跟随收敛
              var during = { x: d.dragPos.x, y: d.dragPos.y };
              await sleep(200); // 轨迹过期 → 估速 null → 温柔放下（不抛掷）
              window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: upX, clientY: upY, screenX: upX, screenY: upY, pointerId: 93 }));
              await sleep(80); // 释放处理完成
              var released = d.lastDragRelease ? { x: d.lastDragRelease.x, y: d.lastDragRelease.y } : null;
              return {
                during: during,
                released: released,
                kept: !!(released && Math.abs(released.x - during.x) <= 1 && Math.abs(released.y - during.y) <= 1),
              };
            })(),
            interactiveFlip: (function () {
              // 点击穿透命中判定：光标在命中区内→可交互；移出→穿透；拖拽中（pointer 已捕获）→强制可交互。
              // hitRect 是 sprite 坐标，mousemove 用窗口坐标——测试事件需加上窗口外扩余量 winMargin。
              var d = window.__dshPetDebug;
              var hit = document.querySelector('.pet-hit');
              if (!d || !d.hitRect || !d.winMargin || !hit) return null;
              var r = d.hitRect;
              var m = d.winMargin;
              var xIn = m.l + r.x + r.w / 2;
              var yIn = m.t + r.y + r.h / 2;
              var xOut = Math.max(0, m.l + r.x - 20);
              var yOut = Math.max(0, m.t + r.y - 20);
              var out = {};
              window.dispatchEvent(new MouseEvent('mousemove', { clientX: xIn, clientY: yIn, screenX: xIn, screenY: yIn }));
              out.inside = d.interactive === true;
              window.dispatchEvent(new MouseEvent('mousemove', { clientX: xOut, clientY: yOut, screenX: xOut, screenY: yOut }));
              out.outside = d.interactive === false;
              hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: xIn, clientY: yIn, screenX: xIn, screenY: yIn, pointerId: 94 }));
              window.dispatchEvent(new MouseEvent('mousemove', { clientX: xOut, clientY: yOut, screenX: xOut, screenY: yOut }));
              out.duringDragForced = d.interactive === true;
              window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: xOut, clientY: yOut, screenX: xOut, screenY: yOut, pointerId: 94 }));
              return out;
            })(),
            videoSrcA: (document.querySelectorAll('.pet-sprite video')[0] || { src: '' }).src,
            videoSrcB: (document.querySelectorAll('.pet-sprite video')[1] || { src: '' }).src,
            // 右键菜单自检：在命中区派发 contextmenu → 校验菜单挂载/根文案/子面板/运行错误
            menuSmoke: await (async function () {
              // 前面 drag/release/interactive 测试刚拖过宠：justDragged 100ms 内屏蔽右键，
              // 真实用户不会拖完立刻右键——先等 250ms 消除该时序影响
              await new Promise(function (resolve) {
                setTimeout(resolve, 250);
              });
              var hit = document.querySelector('.pet-hit');
              var d = window.__dshPetDebug;
              if (!hit || !d) return null;
              var errsBefore = (d.errors || []).length;
              try {
                hit.dispatchEvent(
                  new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 400, clientY: 260, screenX: 400, screenY: 260 }),
                );
              } catch (err) {
                return { threw: String(err), menuMounted: false };
              }
              var menu = document.querySelector('.dsh-pet-menu');
              var out = {
                threw: null,
                menuMounted: !!menu,
                menuOpen: d.menuOpen === true,
                rootText: menu ? menu.textContent.slice(0, 60) : '',
                errsNew: (d.errors || []).length - errsBefore,
              };
              if (menu) {
                var branch = menu.querySelector('.dsh-pet-menu-branch');
                if (branch) {
                  branch.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, relatedTarget: menu }));
                  var panels = Array.prototype.slice.call(
                    menu.querySelectorAll('.dsh-pet-menu-column'),
                  );
                  var visible = function () {
                    return panels.filter(function (p) {
                      return p.style.display !== 'none';
                    });
                  };
                  out.panelCount = panels.length;
                  out.lvl2AfterHoverRoot = visible().length;
                  // 二级：悬停「动作」下的第一个分类 → 打开三级面板（具体动画）
                  var panel1 = visible().filter(function (p) {
                    return p !== panels[0];
                  })[0];
                  if (panel1) {
                    var cat = panel1.querySelector('.dsh-pet-menu-branch');
                    if (cat) {
                      cat.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, relatedTarget: panel1 }));
                      await new Promise(function (resolve) {
                        setTimeout(resolve, 50);
                      });
                      out.lvl3AfterHoverCat = visible().length;
                      // 重放用户路径：鼠标从分类项移向三级面板（先离开分类项进入 4px 缝隙，
                      // 再进入三级面板）——缝隙里 mouseleave 会排 160ms 关闭定时器
                      cat.dispatchEvent(
                        new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }),
                      );
                      await new Promise(function (resolve) {
                        setTimeout(resolve, 60);
                      });
                      var panel2 = visible()[visible().length - 1];
                      if (panel2) {
                        panel2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
                      }
                      await new Promise(function (resolve) {
                        setTimeout(resolve, 220);
                      });
                      out.lvl3SurvivedAfterReenter = visible().length;
                      // 极端情况：缝隙停留超过关闭延时（鼠标犹豫）
                      cat.dispatchEvent(
                        new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }),
                      );
                      await new Promise(function (resolve) {
                        setTimeout(resolve, 260);
                      });
                      out.lvl3AfterGapHover = visible().length;
                    }
                  }
                }
              }
              return out;
            })(),
          }))()`);
          console.log(
            '[dsh-pet-desktop-helper] smoke dump: windows=' +
              windows.size +
              ' ids=' +
              JSON.stringify([...windows.keys()]) +
              ' => ' +
              JSON.stringify(dump),
          );
          console.log('[dsh-pet-desktop-helper] smoke bounds:', JSON.stringify(first.getContentBounds()));
          // 点击穿透 round-trip：setInteractive(true)→窗口捕获输入（忽略鼠标=false）；
          // setInteractive(false)→恢复整窗穿透（忽略鼠标=true）。状态取自主进程镜像 windowIgnore。
          // 期间暂停兜底轮询：它按真实光标位置翻转，冒烟时鼠标不在宠物身上会覆盖本断言的状态。
          pointerFallbackPaused = true;
          await first.webContents.executeJavaScript('window.petBridge.setInteractive(true); true;');
          await new Promise((r) => setTimeout(r, 80));
          const interactiveIgnoring = windowIgnore.get(first.id);
          await first.webContents.executeJavaScript('window.petBridge.setInteractive(false); true;');
          await new Promise((r) => setTimeout(r, 80));
          const passthroughIgnoring = windowIgnore.get(first.id);
          pointerFallbackPaused = false;
          console.log(
            '[dsh-pet-desktop-helper] smoke interactive round-trip:',
            JSON.stringify({ interactiveIgnoring, passthroughIgnoring }),
          );
          const image = await first.webContents.capturePage();
          writeFileSync(smokeOut, image.toPNG());
          console.log('[dsh-pet-desktop-helper] smoke capture:', smokeOut);
        }
      } catch (error) {
        console.error('[dsh-pet-desktop-helper] smoke capture failed:', error);
      }
      setTimeout(() => app.quit(), 500);
    }, afterMs);
  }
});

// 进入退出流程：热更新/托盘操作的后续异步步骤一律不再改菜单、不再发宿主消息。
// （单独注册，和 destroyTray 的解构无关；重复 before-quit 无副作用。）
app.on('before-quit', () => {
  quitting = true;
});

// 正常退出和宿主断联共用清理。断联时不能再向已经关闭的日志管道写入。
function destroyTray() {
  stopPointerPolling();
  if (!tray) return;
  try {
    tray.destroy();
  } catch (e) {
    if (!hostGone) console.error('[dsh-pet-desktop-helper] tray destroy failed');
  }
  tray = null;
}
app.on('before-quit', destroyTray);

app.on('window-all-closed', () => {
  // 关窗时保留可用的托盘。配置切换时由宿主显式请求退出。
  if (tray) return;
  app.quit();
});
