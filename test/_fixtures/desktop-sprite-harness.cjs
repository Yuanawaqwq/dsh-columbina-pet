// 为 C2/D2/D3 服务的假 DOM：加载真实 shared-core.js + constants.js + sprite.js，
// 让 PetSprite 的构造 / sendBounds / dispose / 拖拽松手物理都能在 Node 里原样跑。
// 不启动 Electron、不联网；时钟与 rAF 全是假的（performance.now 跟假时钟同源）。
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createClock } = require('./electron-helper-harness.cjs');

const HELPER_DIR = path.join(__dirname, '..', '..', 'runtime', 'electron-helper');

function makeClassList() {
  const set = new Set();
  return {
    add(...names) { for (const n of names) { if (n) set.add(n); } },
    remove(...names) { for (const n of names) set.delete(n); },
    toggle(name, force) {
      const on = force === undefined ? !set.has(name) : !!force;
      if (on) set.add(name); else set.delete(name);
      return on;
    },
    contains(name) { return set.has(name); },
    _set: set,
  };
}

function makeElement(tag, win) {
  const listeners = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
    classList: makeClassList(),
    children: [],
    parentNode: null,
    attributes: {},
    innerHTML: '',
    textContent: '',
    className: '',
    width: 0,
    height: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    clientWidth: 0,
    clientHeight: 0,
    appendChild(child) { if (child) { child.parentNode = el; el.children.push(child); } return child; },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      if (child) child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
      else el._removed = true;
    },
    insertBefore(child) { return el.appendChild(child); },
    setAttribute(k, v) { el.attributes[k] = String(v); },
    removeAttribute(k) { delete el.attributes[k]; },
    getAttribute(k) { return k in el.attributes ? el.attributes[k] : null; },
    hasAttribute(k) { return k in el.attributes; },
    addEventListener(type, fn, opts) {
      if (!fn) return;
      const opt = typeof opts === 'object' && opts ? opts : {};
      if (opt.signal && opt.signal.aborted) return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (opt.signal) opt.signal.addEventListener('abort', () => el.removeEventListener(type, fn), { once: true });
    },
    removeEventListener(type, fn) { const set = listeners.get(type); if (set) set.delete(fn); },
    dispatchEvent(evt) {
      const e = evt || {};
      for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
      for (const fn of [...(listeners.get('*') || [])]) fn(e);
      return true;
    },
    listenerCount(type) { return type ? (listeners.get(type) || new Set()).size : [...listeners.values()].reduce((n, s) => n + s.size, 0); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    getContext() { return null; },
    play() { return Promise.resolve(); },
    pause() {},
    load() {},
    focus() {},
    blur() {},
    click() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    scrollIntoView() {},
    animate() { return { finished: Promise.resolve(), cancel() {}, finish() {} }; },
  };
  return el;
}

/**
 * 载入真实桌面端渲染脚本环境。
 * options.clock  共享假时钟（默认新建）
 * options.bridge 挂到 window.petBridge 的桥（null = 不提供）
 */
function loadSpriteEnv(options = {}) {
  const clock = options.clock || createClock();
  const fetchCalls = [];
  const fetchStub = (url) => {
    fetchCalls.push(String(url));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' });
  };
  const rafQueue = new Map();
  let rafSeq = 0;
  const rAF = (fn) => {
    const id = ++rafSeq;
    rafQueue.set(id, fn);
    return id;
  };
  const cAF = (id) => { rafQueue.delete(id); };
  let roCount = 0;
  let moCount = 0;
  let roDisconnected = 0;
  let moDisconnected = 0;
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; roCount += 1; }
    observe(t) { this.targets.push(t); }
    unobserve(t) { const i = this.targets.indexOf(t); if (i >= 0) this.targets.splice(i, 1); }
    disconnect() { if (!this.disconnected) { roDisconnected += 1; } this.disconnected = true; this.targets = []; }
  }
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; moCount += 1; }
    observe() {}
    disconnect() { if (!this.disconnected) { moDisconnected += 1; } this.disconnected = true; }
    takeRecords() { return []; }
  }
  const winListeners = new Map();
  const doc = {
    body: null,
    documentElement: null,
    getElementById(id) { return id === 'root' ? doc._root : null; },
    createElement(tag) { return makeElement(tag, win); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    addEventListener(type, fn, opts) {
      if (!fn) return;
      const opt = typeof opts === 'object' && opts ? opts : {};
      if (opt.signal && opt.signal.aborted) return;
      if (!winListeners.has('doc:' + type)) winListeners.set('doc:' + type, new Set());
      winListeners.get('doc:' + type).add(fn);
    },
    removeEventListener(type, fn) { const set = winListeners.get('doc:' + type); if (set) set.delete(fn); },
  };
  doc.body = makeElement('body', null);
  doc.documentElement = makeElement('html', null);
  doc._root = makeElement('div', null);
  doc.documentElement.style = { setProperty() {}, removeProperty() {} };
  doc.body.style = { setProperty() {}, removeProperty() {} };
  doc._root.id = 'root';

  const win = {
    __dshPetDebug: { errors: [] },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1080 },
    innerWidth: 1920,
    innerHeight: 1080,
    location: { search: '', href: 'http://127.0.0.1:3080/runtime/electron-helper/index.html' },
    navigator: { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0) DSH-Test' },
    document: doc,
    setTimeout: clock.setTimeout.bind(clock),
    clearTimeout: clock.clearTimeout.bind(clock),
    setInterval: clock.setInterval.bind(clock),
    clearInterval: clock.clearInterval.bind(clock),
    requestAnimationFrame: rAF,
    cancelAnimationFrame: cAF,
    addEventListener(type, fn, opts) {
      if (!fn) return;
      const opt = typeof opts === 'object' && opts ? opts : {};
      if (opt.signal && opt.signal.aborted) return;
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
      if (opt.signal) opt.signal.addEventListener('abort', () => win.removeEventListener(type, fn), { once: true });
    },
    removeEventListener(type, fn) { const set = winListeners.get(type); if (set) set.delete(fn); },
    listenerCount(type) { return type ? (winListeners.get(type) || new Set()).size : [...winListeners.values()].reduce((n, s) => n + s.size, 0); },
    listenerTypes() { const out = {}; for (const [k, s] of winListeners) if (s.size) out[k] = s.size; return out; },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }; },
    getComputedStyle() { return { getPropertyValue() { return ''; } }; },
    petBridge: options.bridge || null,
    requestAnimationFrame: rAF,
    cancelAnimationFrame: cAF,
  };
  win.window = win;
  win.globalThis = win;

  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    window: win,
    document: doc,
    navigator: win.navigator,
    location: win.location,
    screen: win.screen,
    innerWidth: 1920,
    innerHeight: 1080,
    URL,
    URLSearchParams,
    AbortController,
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame: rAF,
    cancelAnimationFrame: cAF,
    performance: { now: () => clock.now },
    fetch: fetchStub,
    setTimeout: clock.setTimeout.bind(clock),
    clearTimeout: clock.clearTimeout.bind(clock),
    setInterval: clock.setInterval.bind(clock),
    clearInterval: clock.clearInterval.bind(clock),
    requestIdleCallback: (fn) => clock.setTimeout(() => fn({ timeRemaining: () => 50, didTimeout: false }), 1),
    cancelIdleCallback: clock.clearTimeout.bind(clock),
    queueMicrotask,
  });
  vm.runInContext('globalThis.window = window;', ctx);
  const sharedSrc = fs.readFileSync(path.join(HELPER_DIR, 'shared-core.js'), 'utf8');
  vm.runInContext(sharedSrc, ctx, { filename: 'shared-core.js' });
  win.PetShared = vm.runInContext('PetShared', ctx);
  const constantsSrc = fs.readFileSync(path.join(HELPER_DIR, 'constants.js'), 'utf8').replace(/\r\n/g, '\n');
  vm.runInContext(constantsSrc, ctx, { filename: 'constants.js' });
  const spriteFile = options.spriteFile || path.join(HELPER_DIR, 'sprite.js');
  const spriteSrc = fs.readFileSync(spriteFile, 'utf8').replace(/\r\n/g, '\n');
  vm.runInContext(spriteSrc + '\n;globalThis.__PetSpriteClass = PetSprite;\n', ctx, { filename: 'sprite.js' });
  const PetSprite = ctx.__PetSpriteClass;
  const S = win.PetShared;
  const cfg = {
    animations: {
      idle: ['idle.webm'],
      turn: [],
      drag: [],
      clicks: [],
      moves: { actions: [] },
      categories: [],
      events: {},
    },
    animationWeights: {},
  };
  ctx.__cfgArg = cfg;
  vm.runInContext('cfg = __cfgArg;', ctx);

  const stats = {
    fetchCalls,
    roCreated: () => roCount,
    moCreated: () => moCount,
    roDisconnected: () => roDisconnected,
    moDisconnected: () => moDisconnected,
  };

  function createSprite(petOverrides = {}) {
    const pet = {
      id: 'A',
      name: '哥伦比娅',
      size: 200,
      position: { corner: 'bottom-right', marginX: 20, marginY: 20 },
      ...petOverrides,
    };
    ctx.__petArg = pet;
    ctx.__configArg = { pets: [pet], physics: S.DEFAULT_PHYSICS, confineToScreen: false };
    vm.runInContext('config = __configArg;', ctx);
    const sp = new PetSprite(pet);
    sp._petConfig = pet;
    return sp;
  }

  function stepFrame(dt = 16) {
    clock.push(dt);
    const due = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, fn] of due) {
      try { fn(clock.now); } catch (e) { clock.errors.push(e); }
    }
  }
  function rafCount() { return rafQueue.size; }

  return { clock, ctx, window: win, document: doc, rootEl: doc._root, PetSprite, S, createSprite, stepFrame, rafCount, stats, fetchStub };
}

module.exports = { loadSpriteEnv };
