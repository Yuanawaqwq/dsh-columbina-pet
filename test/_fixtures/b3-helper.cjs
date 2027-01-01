'use strict';
// B3/B4 测试夹具：复用 electron-helper-harness.cjs 的 Electron 替身，把真实 runtime/electron-helper/main.js
// 原文复制到唯一临时目录，仅在文件末尾追加一段“只读/调用探针”（不改原文件、不改已有夹具），
// 暴露 B3 握手、B4 托盘内部函数与当前状态，以及宿主 IPC 发送记录。
// 边界：没有真实 Electron / Tray / Menu / BrowserWindow；渲染窗的 preload/renderer 由测试里的 vm 装载真实源码。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadHelper, loadPreload, SRC_ROOT, HELPER_DIR } = require('./electron-helper-harness.cjs');

const PROBE = `
;globalThis.__b3Probe = {
  tryAnnounceDesktopReady, handleDesktopDisplay, handleHostMessage, handleDisplayBound, handleDisplayApplied,
  failDisplayPending, completeDisplayPending, applyTrayMenu, menuPetsFromConfig, traySetPetDisplay,
  runStartTray, startTray, watchTrayLang, writeTraySnapshot, captureTraySnapshot, persistTraySnapshot,
  readAuthoritativeTrayConfig, reportTraySwitch, reportTrayResyncFailed,
  state() {
    return {
      trayPets: Array.isArray(trayPets) ? trayPets.map((p) => ({ ...p })) : [],
      trayLang, trayGen, trayReady, tray, trayClickBound,
      traySnapshotWriting, traySnapshotQueued,
      trayActiveRequest, trayNextRequest, trayClickSeq, trayStaleSuccess,
      displayPendingSeq: displayPending ? displayPending.seq : null,
      displayPendingDone: displayPending ? [...displayPending.done] : [],
      lastDisplaySeqHandled, desktopReadySent, desktopPoisonedReason,
      rendererBindings: [...rendererBindings.keys()],
      windows: [...windows.keys()],
      quitting, hostGone,
    };
  },
};
`;

async function loadB3(options = {}) {
  const srcTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-src-'));
  const mainSource = fs.readFileSync(path.join(HELPER_DIR, 'main.js'), 'utf8');
  const mainFile = path.join(srcTmp, 'main.js');
  fs.writeFileSync(mainFile, mainSource + '\n' + PROBE, 'utf8');
  let h;
  try {
    h = await loadHelper({ ...options, mainFile });
  } catch (e) {
    try { fs.rmSync(srcTmp, { recursive: true, force: true }); } catch { /* ignore */ }
    throw e;
  }
  const hostSent = [];
  h.probe.context.process.send = (message) => { hostSent.push(message); };
  const b3 = h.probe.context.__b3Probe;
  const api = {
    h,
    b3,
    hostSent,
    state: () => b3.state(),
    of(type) { return hostSent.filter((m) => m && m.type === type); },
    applied() { return api.of('desktop-applied'); },
    last(type) { const a = api.of(type); return a[a.length - 1]; },
    bound(petId, win) {
      const w = win || h.pets()[petId];
      h.emit('pet:display-bound', w, { petId, size: options.pets?.find(p => p.id === petId)?.size ?? 462 });
      return w;
    },
    bindAll() {
      for (const [id, win] of h.probe.data.windows) h.emit('pet:display-bound', win, { petId: id, size: options.pets?.find(p => p.id === id)?.size ?? 462 });
    },
    display(seq, pets, extra = {}) {
      h.sendHostMessage({ type: 'desktop-display', version: 1, seq, pets, ...extra });
    },
    ack(petId, payload, win) {
      const w = win || h.pets()[petId];
      h.emit('pet:display-applied', w, payload);
    },
    ackAll(seq, ok = true) {
      for (const [id] of h.probe.data.windows) api.ack(id, { seq, petId: id, ok });
    },
    lastSentTo(petId, channel) {
      const w = h.pets()[petId];
      return w ? w.lastReceive(channel) : undefined;
    },
    cleanup() {
      try { h.cleanup(); } catch { /* ignore */ }
      try { fs.rmSync(srcTmp, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
  return api;
}

/** 读取真实 helper 文本（用于静态/行为断言）。 */
function helperFile(name) {
  return fs.readFileSync(path.join(HELPER_DIR, name), 'utf8');
}

/** 让真实 Node 事件循环跑几拍（被测 main 内定时器是夹具的假时钟，不会自动推进）。 */
async function ticks(n = 6) {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return !!predicate();
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function jsonResponse(status, value) {
  return { status, text: async () => (typeof value === 'string' ? value : JSON.stringify(value)) };
}

module.exports = { loadB3, loadHelper: loadB3, loadPreload, helperFile, ticks, waitFor, deferred, jsonResponse, SRC_ROOT, HELPER_DIR };
