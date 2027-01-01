'use strict';
/*
 * 桌面助手隔离夹具（C/D 专用，零外部依赖，不启动真 Electron）
 * - loadHelper：把真实的 runtime/electron-helper/main.js 放进 vm，注入假 electron / 假时钟 / 假 BrowserWindow / 假 ipcMain。
 *   假时钟不自动运行：测试 push() 推进，定时器 handle 带 unref()/ref()，数量可查。
 * - loadPreload：把真实的 preload.js 放进 vm，注入假 contextBridge / ipcRenderer，记录每次 send 与每个 listener。
 * 只读源码，不改生产文件；所有断言都是行为断言。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const { createRequire } = require('node:module');

const SRC_ROOT = path.join(__dirname, '..', '..');
const HELPER_DIR = path.join(SRC_ROOT, 'runtime', 'electron-helper');

function createClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const clock = {
    now: 0,
    setTimeout(fn, ms, ...args) {
      const id = ++seq;
      const delay = Math.max(0, Number(ms) || 0);
      timers.set(id, { id, fn, args, due: now + delay, interval: null, unrefd: false });
      return { id, unref() { const t = timers.get(id); if (t) t.unrefd = true; return this; }, ref() { const t = timers.get(id); if (t) t.unrefd = false; return this; } };
    },
    setInterval(fn, ms, ...args) {
      const id = ++seq;
      const delay = Math.max(1, Number(ms) || 0);
      timers.set(id, { id, fn, args, due: now + delay, interval: delay, unrefd: false });
      return { id, unref() { const t = timers.get(id); if (t) t.unrefd = true; return this; }, ref() { const t = timers.get(id); if (t) t.unrefd = false; return this; } };
    },
    clearTimeout(handle) { if (handle && typeof handle === 'object') timers.delete(handle.id); },
    clearInterval(handle) { if (handle && typeof handle === 'object') timers.delete(handle.id); },
    clearImmediate(handle) { if (handle && typeof handle === 'object') timers.delete(handle.id); },
    setImmediate(fn, ...args) {
      const id = ++seq;
      timers.set(id, { id, fn, args, due: now, interval: null, immediate: true, unrefd: false });
      return { id, unref() { return this; }, ref() { return this; } };
    },
    /** 推进虚拟时钟；只执行 due <= now+ms 的定时器（interval 到点重排）。返回执行的回调数。 */
    push(ms) {
      const target = now + Math.max(0, Number(ms) || 0);
      let ran = 0;
      for (let guard = 0; guard < 100000; guard++) {
        let next = null;
        for (const t of timers.values()) {
          if (t.due > target) continue;
          if (!next || t.due < next.due || (t.due === next.due && t.id < next.id)) next = t;
        }
        if (!next) break;
        now = next.due;
        clock.now = now;
        if (next.interval != null) {
          next.due = now + next.interval;
        } else {
          timers.delete(next.id);
        }
        try {
          next.fn(...next.args);
        } catch (error) {
          clock.errors.push(error);
        }
        ran++;
      }
      now = target;
      clock.now = target;
      return ran;
    },
    pending(filter) {
      const all = [...timers.values()];
      return filter ? all.filter(filter) : all;
    },
    count(intervalOnly) {
      let n = 0;
      for (const t of timers.values()) if (!intervalOnly || t.interval != null) n++;
      return n;
    },
    errors: [],
  };
  return clock;
}

function flushTicks(times = 6) {
  // 只冲微任务（不依赖真实定时器），确保 fake 时钟完全不参与启动时序。
  let p = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => undefined);
  return p;
}

function instrumentSource(source, names) {
  let out = source;
  for (const name of names) {
    const re = new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{');
    const m = re.exec(out);
    if (!m) continue;
    const at = m.index + m[0].length;
    out = out.slice(0, at) + ' globalThis.__petProbeHit(' + JSON.stringify(name) + ');' + out.slice(at);
  }
  return out;
}

async function loadHelper(options = {}) {
  const clock = createClock();
  const unique = 'helper-cd-' + process.pid + '-' + Math.random().toString(36).slice(2);
  const tmp = path.join(os.tmpdir(), unique);
  fs.mkdirSync(path.join(tmp, 'userData'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'home'), { recursive: true });

  const calls = { quit: 0, exit: [], openExternal: [] };
  const ipcListeners = new Map();
  const ipcMain = {
    on(channel, fn) {
      if (!ipcListeners.has(channel)) ipcListeners.set(channel, []);
      ipcListeners.get(channel).push(fn);
    },
    emit(channel, event, ...args) {
      const list = ipcListeners.get(channel) || [];
      for (const fn of [...list]) fn(event, ...args);
      return list.length;
    },
    listenerCount(channel) { return (ipcListeners.get(channel) || []).length; },
  };

  const appListeners = new Map();
  const app = {
    commandLine: { appendSwitch() {} },
    setName() {},
    disableHardwareAcceleration() {},
    getPath(name) {
      if (name === 'userData') return path.join(tmp, 'userData');
      if (name === 'home') return path.join(tmp, 'home');
      return tmp;
    },
    whenReady() { return Promise.resolve(); },
    on(event, fn) {
      if (!appListeners.has(event)) appListeners.set(event, []);
      appListeners.get(event).push(fn);
    },
    once(event, fn) {
      const wrap = (...a) => { const l = appListeners.get(event) || []; const i = l.indexOf(wrap); if (i >= 0) l.splice(i, 1); fn(...a); };
      app.on(event, wrap);
    },
    emit(event, ...args) { for (const fn of [...(appListeners.get(event) || [])]) fn(...args); },
    quit() { calls.quit += 1; app.emit('before-quit'); },
    exit(code) { calls.exit.push(code); },
  };

  const wcToWin = new WeakMap();
  const instances = [];
  const trayInstances = [];
  let nextWinId = 1;
  const harness = { sends: [], onSendBefore: null, onSendAfter: null };

  class FakeWebContents {
    constructor(win) {
      this.win = win;
      this._listeners = new Map();
      this.destroyed = false;
      this.zoomFactor = 1;
      this.backgroundThrottling = true;
    }
    on(event, fn) { if (!this._listeners.has(event)) this._listeners.set(event, []); this._listeners.get(event).push(fn); }
    once(event, fn) {
      const wrap = (...a) => { const l = this._listeners.get(event) || []; const i = l.indexOf(wrap); if (i >= 0) l.splice(i, 1); fn(...a); };
      this.on(event, wrap);
    }
    emit(event, ...args) { for (const fn of [...(this._listeners.get(event) || [])]) fn(...args); }
    listenerCount(event) { return (this._listeners.get(event) || []).length; }
    send(channel, payload) {
      if (this.destroyed || this.win.isDestroyed()) throw new Error('Object has been destroyed');
      if (harness.onSendBefore) harness.onSendBefore(this.win, channel, payload);
      if (this.destroyed || this.win.isDestroyed()) throw new Error('Object has been destroyed');
      if (this.win.failSend && this.win.failSend(channel)) throw new Error('send failed (injected)');
      this.win.sent.push({ channel, payload });
      harness.sends.push({ win: this.win, petId: this.win.petId, channel, payload });
      if (harness.onSendAfter) harness.onSendAfter(this.win, channel, payload);
    }
    setBackgroundThrottling(v) { this.backgroundThrottling = v; }
    setZoomFactor(v) { this.zoomFactor = v; }
    isDestroyed() { return this.destroyed; }
    executeJavaScript() { return Promise.resolve(undefined); }
    capturePage() { return Promise.resolve({ toPNG: () => Buffer.alloc(0) }); }
  }

  class FakeBrowserWindow {
    constructor(opts) {
      this.id = nextWinId++;
      this.options = opts;
      this.destroyed = false;
      this.visible = false;
      this.minimized = false;
      this.focusCount = 0;
      this.contentBounds = { x: opts.x || 0, y: opts.y || 0, width: opts.width || 0, height: opts.height || 0 };
      this.setContentBoundsCalls = [];
      this._listeners = new Map();
      this.sent = [];
      this.webContents = new FakeWebContents(this);
      this.petId = null;
      wcToWin.set(this.webContents, this);
      instances.push(this);
    }
    on(event, fn) { if (!this._listeners.has(event)) this._listeners.set(event, []); this._listeners.get(event).push(fn); }
    once(event, fn) {
      const wrap = (...a) => { const l = this._listeners.get(event) || []; const i = l.indexOf(wrap); if (i >= 0) l.splice(i, 1); fn(...a); };
      this.on(event, wrap);
    }
    emit(event, ...args) { for (const fn of [...(this._listeners.get(event) || [])]) fn(...args); }
    listenerCount(event) { return (this._listeners.get(event) || []).length; }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible && !this.destroyed; }
    isMinimized() { return this.minimized; }
    showInactive() { if (this.destroyed) return; this.visible = true; this.emit('show'); }
    hide() { if (this.destroyed) return; this.visible = false; this.emit('hide'); }
    focus() { this.focusCount += 1; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouse = ignore; this.ignoreOpts = opts; }
    getBounds() { return { ...this.contentBounds }; }
    getContentBounds() { return { ...this.contentBounds }; }
    setContentBounds(rect) { this.setContentBoundsCalls.push({ ...rect }); this.contentBounds = { ...rect }; }
    loadFile(file, opts) { this.loaded = { file, opts }; return Promise.resolve(); }
    destroy() {
      if (this.destroyed) return;
      this.webContents.destroyed = true;
      this.destroyed = true;
      this.visible = false;
      this.emit('closed');
      if (FakeBrowserWindow.getAllWindows().length === 0) app.emit('window-all-closed');
    }
    close() { this.destroy(); }
    /** 测试辅助 */
    receive(channel) { return this.sent.filter((m) => m.channel === channel).map((m) => m.payload); }
    lastReceive(channel) { const list = this.receive(channel); return list.length ? list[list.length - 1] : undefined; }
  }
  FakeBrowserWindow.getAllWindows = () => instances.filter((w) => !w.destroyed);
  FakeBrowserWindow.fromWebContents = (wc) => wcToWin.get(wc) || null;

  class FakeTray {
    constructor(icon) {
      this.icon = icon;
      this.destroyed = false;
      this._listeners = new Map();
      this.tooltip = null;
      this.menu = null;
      trayInstances.push(this);
    }
    on(event, fn) { if (!this._listeners.has(event)) this._listeners.set(event, []); this._listeners.get(event).push(fn); }
    setToolTip(t) { this.tooltip = t; }
    setContextMenu(m) { this.menu = m; }
    popUpContextMenu() {}
    destroy() { this.destroyed = true; }
    click() { for (const fn of this._listeners.get('click') || []) fn(); }
  }
  const Menu = { buildFromTemplate: (t) => ({ template: t }) };
  const nativeImage = {
    createFromPath: () => ({ isEmpty: () => false, resize() { return this; }, setTemplateImage() {} }),
  };

  const displays = options.displays || (() => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }]);
  const screenListeners = new Map();
  const screen = {
    getAllDisplays() { return typeof displays === 'function' ? displays() : displays; },
    getPrimaryDisplay() { const all = screen.getAllDisplays(); return all[0]; },
    getCursorScreenPoint() { return harness.cursor || { x: 0, y: 0 }; },
    on(event, fn) { if (!screenListeners.has(event)) screenListeners.set(event, []); screenListeners.get(event).push(fn); },
    emit(event, ...args) { for (const fn of screenListeners.get(event) || []) fn(...args); },
  };

  const electronApi = {
    app,
    BrowserWindow: FakeBrowserWindow,
    ipcMain,
    screen,
    shell: { openExternal(url) { calls.openExternal.push(url); return Promise.resolve(); } },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Tray: FakeTray,
    Menu,
    nativeImage,
  };

  const realRequire = createRequire(path.join(HELPER_DIR, 'main.js'));
  const petsEnv = options.pets || [{ id: 'main', size: 462, index: 0 }];
  const config = options.config || { columbina: { pets: petsEnv.map((p) => ({ id: p.id, name: p.name || p.id, display: 'desktop' })) } };
  const env = {
    DSH_PET_PETS: JSON.stringify(petsEnv),
    DSH_PET_BRIDGE: '',
    DSH_PET_FORCE_DSF: '0',
    DSH_PET_HOST_PID: '',
    DSH_PET_SMOKE: '',
    DSH_PET_SCALE: '',
    DSH_HOME: path.join(tmp, 'home'),
    DSH_PET_CONFIG_URL: 'http://127.0.0.1:3080/dsh-columbina-pet-7340/config',
    ELECTRON_RUN_AS_NODE: '',
  };
  if (options.env) Object.assign(env, options.env);

  const procListeners = new Map();
  const processStub = {
    env,
    platform: options.platform || 'win32',
    argv: [],
    connected: options.connected === true,
    stdout: { on() {}, write() { return true; } },
    stderr: { on() {}, write() { return true; } },
    on(event, fn) {
      if (!procListeners.has(event)) procListeners.set(event, []);
      procListeners.get(event).push(fn);
    },
    once(event, fn) {
      const wrap = (...a) => {
        const l = procListeners.get(event) || [];
        const i = l.indexOf(wrap);
        if (i >= 0) l.splice(i, 1);
        fn(...a);
      };
      processStub.on(event, wrap);
    },
    emit(event, ...args) { for (const fn of [...(procListeners.get(event) || [])]) fn(...args); },
    exit(code) { calls.exit.push(code); },
  };

  let fetchCount = 0;
  async function fakeFetch() {
    fetchCount += 1;
    return { status: 200, text: async () => JSON.stringify(config) };
  }

  const probeHits = {};
  const probe = { hits: probeHits };
  const context = vm.createContext({
    console: { log() {}, error() {}, warn() {}, info() {} },
    Buffer,
    URL,
    URLSearchParams,
    performance: { now: () => clock.now },
    AbortController,
    Response,
    TextEncoder,
    TextDecoder,
    fetch: options.fetch || fakeFetch,
    setTimeout: clock.setTimeout.bind(clock),
    clearTimeout: clock.clearTimeout.bind(clock),
    setInterval: clock.setInterval.bind(clock),
    clearInterval: clock.clearInterval.bind(clock),
    setImmediate: clock.setImmediate.bind(clock),
    clearImmediate: clock.clearImmediate.bind(clock),
    process: processStub,
    __petProbeHit(name) { probeHits[name] = (probeHits[name] || 0) + 1; },
  });

  const mainFile = options.mainFile || path.join(HELPER_DIR, 'main.js');
  let source = fs.readFileSync(mainFile, 'utf8');
  if (options.instrument) source = instrumentSource(source, options.instrument === true ? ['snapshotPetStates', 'sendStatesTo', 'broadcastPetStates', 'updatePetState', 'petForSender', 'sameFlightState'] : options.instrument);
  const probeTail = `
;globalThis.__petHelperProbe = {
  windows, petStates, lastRequestedBounds, winMargins, inputRegions, inputBusy, windowIgnore,
  updatePetState, broadcastPetStates,
  snapshotPetStates: typeof snapshotPetStates === 'function' ? snapshotPetStates : null,
  sendStatesTo: typeof sendStatesTo === 'function' ? sendStatesTo : null,
  sameFlightState: typeof sameFlightState === 'function' ? sameFlightState : null,
  petForSender: typeof petForSender === 'function' ? petForSender : null,
  getTray: function () { return tray; },
  setTray: function (v) { tray = v; },
  destroyTray: destroyTray,
  createPetWindows: createPetWindows,
  getPointerFallbackPaused: function () { return pointerFallbackPaused; },
  setPointerFallbackPaused: function (v) { pointerFallbackPaused = v; },
};
`;
  const wrapped = '(function (exports, require, module, __filename, __dirname) {\n' + source + probeTail + '\nreturn module.exports;\n})';
  const moduleObj = { exports: {} };
  const localRequire = (id) => {
    if (id === 'electron') return electronApi;
    return realRequire(id);
  };
  const fn = vm.runInContext(wrapped, context, { filename: mainFile });
  fn(moduleObj.exports, localRequire, moduleObj, mainFile, HELPER_DIR);
  probe.data = context.__petHelperProbe;
  probe.context = context;

  harness.clock = clock;
  harness.calls = calls;
  harness.app = app;
  harness.ipcMain = ipcMain;
  harness.BrowserWindow = FakeBrowserWindow;
  harness.Tray = FakeTray;
  harness.trayInstances = trayInstances;
  harness.screen = screen;
  harness.electronApi = electronApi;
  harness.probe = probe;
  harness.tmp = tmp;
  harness.getFetchCount = () => fetchCount;
  harness.boot = async () => {
    for (let i = 0; i < 12; i++) await flushTicks(8);
  };
  harness.pets = () => Object.fromEntries([...probe.data.windows.entries()]);
  harness.tray = () => probe.data.getTray();
  harness.cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } };
  harness.emit = (channel, win, ...args) => ipcMain.emit(channel, { sender: win ? win.webContents : { fakeSender: true } }, ...args);
  harness.sendHostMessage = (message) => processStub.emit('message', message);
  harness.setBounds = (win, overrides = {}) => {
    const full = { x: 100, y: 120, width: 300, height: 200, boxX: 50, boxY: 60, size: 462, bottomPad: 20, vx: 0, vy: 0, marginL: 90, marginT: 120, ...overrides };
    harness.emit('pet:set-bounds', win, full);
    return full;
  };
  harness.reportFlight = (win, overrides = {}) => {
    const full = { x: 100, y: 120, vx: 3, vy: -2, size: 462, bottomPad: 20, ...overrides };
    harness.emit('pet:report-flight', win, full);
    return full;
  };
  harness.reportCollide = (win, targetId, vx, vy) => harness.emit('pet:collide-result', win, { targetId, vx, vy });
  await harness.boot();
  // 记录 petId：以主进程 windows 表为准（旧代码在 createPetWindows 里 windows.set 时还没有我们的标注）
  for (const [pid, win] of probe.data.windows) win.petId = pid;
  return harness;
}

/** 载入真实 preload.js（假 electron），返回桥对象与记录。 */
function loadPreload(options = {}) {
  const ipcListeners = new Map();
  const sends = [];
  const exposed = {};
  let failNext = null;
  const ipcRenderer = {
    on(channel, fn) {
      if (!ipcListeners.has(channel)) ipcListeners.set(channel, []);
      ipcListeners.get(channel).push(fn);
    },
    removeListener(channel, fn) {
      const list = ipcListeners.get(channel) || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
      return ipcRenderer;
    },
    listenerCount(channel) { return (ipcListeners.get(channel) || []).length; },
    send(channel, ...args) {
      if (failNext) {
        const f = failNext;
        failNext = null;
        if (f === channel) throw new Error('ipc send failed (injected): ' + channel);
      }
      sends.push({ channel, args });
      if (options.onSend) options.onSend(channel, ...args);
    },
  };
  const contextBridge = {
    exposeInMainWorld(name, api) { exposed[name] = api; },
  };
  const preloadFile = options.file || path.join(HELPER_DIR, 'preload.js');
  const source = fs.readFileSync(preloadFile, 'utf8');
  const realRequire = createRequire(path.join(HELPER_DIR, 'preload.js'));
  const localRequire = (id) => (id === 'electron' ? { contextBridge, ipcRenderer } : realRequire(id));
  const context = vm.createContext({
    require: localRequire,
    console,
    window: {},
    setTimeout: options.clock ? options.clock.setTimeout.bind(options.clock) : setTimeout,
    clearTimeout: options.clock ? options.clock.clearTimeout.bind(options.clock) : clearTimeout,
  });
  vm.runInContext(source, context, { filename: preloadFile });
  const bridge = exposed.petBridge;
  const record = {
    bridge,
    ipc: ipcRenderer,
    sends,
    listeners(channel) { return [...(ipcListeners.get(channel) || [])]; },
    listenerCount(channel) { return (ipcListeners.get(channel) || []).length; },
    /** 模拟主进程 → 页面；返回回调执行结果数组 */
    dispatch(channel, payload) {
      const results = [];
      for (const fn of [...(ipcListeners.get(channel) || [])]) results.push(fn({ fakeEvent: true }, payload));
      return results;
    },
    sent(channel) { return sends.filter((s) => s.channel === channel); },
    /** 让下一次指定 channel 的 send 抛错（清掉标记后正常） */
    failNextSend(channel) { failNext = channel; },
    /** 页面销毁/重载：preload 上下文消失，监听器全没 */
    destroyPage() { ipcListeners.clear(); },
  };
  return record;
}

/** 把 preload 实例接到 helper 的假窗口上：preload.send → ipcMain.emit；main send → preload dispatch。 */
function connectRenderer(harness, win, preload) {
  const mainSends = [];
  const originalSend = win.webContents.send.bind(win.webContents);
  // 通过 harness.onSendAfter 把消息转给这个窗口对应的 preload（按 win 分派，多窗独立）
  const prevAfter = harness.onSendAfter;
  harness.onSendAfter = (targetWin, channel, payload) => {
    if (targetWin === win) mainSends.push({ channel, payload });
    if (prevAfter) prevAfter(targetWin, channel, payload);
  };
  return { mainSends, originalSend };
}

module.exports = { loadHelper, loadPreload, createClock, SRC_ROOT, HELPER_DIR };
