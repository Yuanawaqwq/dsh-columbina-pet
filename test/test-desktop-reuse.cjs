"use strict";

const { test: nodeTest, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { HelperProcess } = require("../lib/host/desktop.js");
const { createDesktopController } = require("../lib/host/desktop-controller.js");
const { buildDesktopTarget, menuEqual, windowsEqual } = require("../lib/host/desktop-target.js");

const fixture = path.join(__dirname, "_fixtures", "b5-fake-helper.cjs");
let passed = 0;
let failed = 0;
const test = (name, fn) => nodeTest(name, async () => {
	try {
		await fn();
		passed += 1;
	} catch (error) {
		failed += 1;
		throw error;
	}
});
after(() => {
	require("./_done.cjs")(passed, failed);
	if (failed > 0) process.exitCode = 1;
});
const flush = async (n = 12) => {
	for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(pred, label = "condition", timeout = 3500) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (await pred()) return;
		await sleep(10);
	}
	throw new Error(`waitFor timeout: ${label}`);
}
const pet = (id, size, display, extra = {}) => ({ id, name: id, size, display, ...extra });
const targetOf = (...pets) => buildDesktopTarget({ main: { pets } });
const targetDesktop = () => targetOf(pet("main", 462, "desktop", { whisperPrompt: "晚安" }));
const targetBoth = () => targetOf(pet("main", 462, "both", { whisperPrompt: "晚安" }));
const targetWeb = () => targetOf(pet("main", 462, "web"));
const targetNone = () => targetOf(pet("main", 462, "none"));
const silentLogger = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

function fakeClock() {
	let now = 0;
	let nextId = 1;
	const timers = new Map();
	return {
		timers,
		now: () => now,
		setTimer(fn, ms) {
			const id = nextId++;
			const handle = { id, at: now + Math.max(0, Number(ms) || 0), fn, unref() { return handle; } };
			timers.set(id, handle);
			return handle;
		},
		clearTimer(handle) {
			if (handle && typeof handle === "object") timers.delete(handle.id);
		},
		tick(ms) {
			now += ms;
			for (const h of [...timers.values()].sort((a, b) => a.at - b.at)) {
				if (h.at <= now && timers.has(h.id)) {
					timers.delete(h.id);
					h.fn();
				}
			}
		}
	};
}

async function launchReal(mode, options = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b5-helper-"));
	const logFile = path.join(dir, "log.jsonl");
	const clock = options.clock || fakeClock();
	const hooks = options.hooks || {};
	const helper = new HelperProcess({
		command: process.execPath,
		args: [fixture],
		cwd: dir,
		env: {
			B5_TARGET: JSON.stringify(options.readyTarget || targetDesktop()),
			B5_MODE: mode,
			B5_LOG: logFile,
			B5_DELAY_MS: String(options.delay ?? 0),
			B5_READY_DELAY_MS: String(options.readyDelay ?? 80)
		},
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
		...hooks
	}, silentLogger);
	helper.start();
	return {
		helper,
		clock,
		dir,
		logFile,
		readLog() {
			if (!fs.existsSync(logFile)) return [];
			return fs.readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
		}
	};
}
async function stopReal(launched) {
	try { await launched.helper.stopAndWait("test-done"); } catch {}
	try { fs.rmSync(launched.dir, { recursive: true, force: true }); } catch {}
}

// ── HelperProcess 真实子进程协议 ────────────────────────────────────────────────

test("B5 helper：真实 IPC 就绪、seq=0 确认、child.send 返回 false 不重发且发送与应用分离", async () => {
	const h = await launchReal("ok", { delay: 15 });
	try {
		await waitFor(() => h.helper.getDesktopState()?.ready === true, "ready");
		let state = h.helper.getDesktopState();
		assert.equal(state.confirmed, false, "仅 ready 不算 applied");
		assert.deepEqual(state.info.windows.map((w) => [w.id, w.petId, w.width > 0, w.height > 0]), [["main", "main", true, true]]);
		assert.deepEqual(state.info.tray.map((t) => [t.id, t.name, t.display]), [["main", "main", "desktop"]]);
		const first = h.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(first.accepted, true);
		assert.equal(first.seq, 0, "首个 display seq=0");
		const originalSend = h.helper.child.send;
		// 在真正调用 send 之前模拟内核积压返回 false；仍必须等真正 applied 确认。
		const firstPromise = first.promise;
		const firstSent = await first.sent;
		assert.equal(firstSent.ok, true, "Node 已入队只代表发送成功");
		assert.equal(h.helper.getDesktopState().confirmed, false, "发送成功但确认未到不得算 applied");
		const ack = await firstPromise;
		assert.equal(ack.ok, true);
		assert.equal(ack.seq, 0);
		state = h.helper.getDesktopState();
		assert.equal(state.ready, true);
		assert.equal(state.confirmed, true);
		// 第二个更新叠加 child.send=false：只能发一次。
		h.helper.child.send = function (msg, cb) {
			const ret = originalSend.call(this, msg, cb);
			return false;
		};
		const second = h.helper.sendDisplayUpdate([{ id: "main", display: "desktop" }]);
		h.helper.child.send = originalSend;
		assert.equal(second.accepted, true);
		assert.equal(second.seq, 1, "seq 严格递增");
		const secondAck = await second.promise;
		assert.deepEqual(secondAck, { ok: true, seq: 1, reason: null });
		await waitFor(() => h.helper.getDesktopState()?.confirmed === true, "second confirmed");
		await sleep(30);
		const receives = h.readLog().filter((e) => e.event === "display-recv");
		assert.deepEqual(receives.map((e) => e.seq), [0, 1], "child.send false 不得被盲目重发");
		assert.deepEqual(receives[0].pets, [{ id: "main", display: "both" }]);
	} finally {
		await stopReal(h);
	}
});

test("B5 helper：旧版助手不 ready、不接收 display、永不复用；晚到 ready 前也不发送", async () => {
	const old = await launchReal("old");
	try {
		await sleep(90);
		assert.equal(old.helper.getDesktopState()?.ready ?? false, false);
		const rejected = old.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(rejected.accepted, false);
		await sleep(30);
		assert.equal(old.readLog().filter((e) => e.event === "display-recv").length, 0, "旧版/未就绪 child 永不接收 display");
	} finally {
		await stopReal(old);
	}
	const late = await launchReal("late-ready", { readyDelay: 140 });
	try {
		await sleep(40);
		assert.equal(late.helper.getDesktopState()?.ready ?? false, false, "窗口未齐不得 ready");
		const rejected = late.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(rejected.accepted, false);
		await waitFor(() => late.helper.getDesktopState()?.ready === true, "late ready", 2000);
		await sleep(30);
		assert.equal(late.readLog().filter((e) => e.event === "display-recv").length, 0, "ready 前绝不投递 display");
		const first = late.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(first.accepted, true);
		assert.equal(first.seq, 0);
		assert.equal((await first.promise).ok, true);
	} finally {
		await stopReal(late);
	}
});

test("B5 helper：拒绝与部分失败撤销 ready/confirmed，后续未确认不得复用", async () => {
	const rejected = await launchReal("reject-all");
	try {
		await waitFor(() => rejected.helper.getDesktopState()?.ready === true, "ready");
		const handle = rejected.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "renderer-rejected");
		const state = rejected.helper.getDesktopState();
		assert.equal(state.ready, false);
		assert.equal(state.confirmed, false);
		const next = rejected.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(next.accepted, false, "被拒后旧 child 不得继续承接更新");
	} finally {
		await stopReal(rejected);
	}
	const partial = await launchReal("partial");
	try {
		await waitFor(() => partial.helper.getDesktopState()?.ready === true, "ready");
		const initial = partial.helper.sendDisplayUpdate([{ id: "main", display: "desktop" }]);
		assert.equal((await initial.promise).ok, true);
		const update = partial.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		const result = await update.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "window-missing");
		assert.equal(partial.helper.getDesktopState().ready, false, "部分窗口成功也只能整体失败");
		assert.equal(partial.helper.getDesktopState().confirmed, false);
	} finally {
		await stopReal(partial);
	}
});

test("B5 helper：错 seq 永不确认、2 秒超时单次、超时后的迟到确认无效", async () => {
	const wrong = await launchReal("wrong-seq");
	try {
		await waitFor(() => wrong.helper.getDesktopState()?.ready === true, "ready");
		const handle = wrong.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(handle.accepted, true);
		await waitFor(() => wrong.readLog().some((e) => e.event === "applied-sent"), "wrong ack arrived");
		assert.equal(wrong.helper.getDesktopState().confirmed, false, "错 seq 确认必须忽略");
		assert.equal(wrong.clock.timers.size, 1, "确认计时器唯一");
		wrong.clock.tick(1000);
		await flush();
		assert.equal(wrong.helper.getDesktopState().confirmed, false, "0.999 秒不得假超时");
		assert.equal(wrong.helper.getDesktopState().ready, true);
		wrong.clock.tick(1000);
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "apply-timeout");
		assert.equal(wrong.helper.getDesktopState().ready, false);
		assert.equal(wrong.helper.getDesktopState().confirmed, false);
		await sleep(30);
		assert.equal(wrong.readLog().filter((e) => e.event === "display-recv").length, 1, "超时不得自动重发");
	} finally {
		await stopReal(wrong);
	}
	const late = await launchReal("late-ack", { delay: 110 });
	try {
		await waitFor(() => late.helper.getDesktopState()?.ready === true, "ready");
		const handle = late.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		late.clock.tick(2000);
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "apply-timeout");
		await waitFor(() => late.readLog().some((e) => e.event === "applied-sent"), "late ack arrived");
		await sleep(40);
		assert.equal(late.helper.getDesktopState().ready, false, "超时撤销后迟到 ok 无效");
		assert.equal(late.helper.getDesktopState().confirmed, false);
	} finally {
		await stopReal(late);
	}
});

test("B5 helper：断线、send 回调错误、同步抛异常均使确认无效", async () => {
	const disconnected = await launchReal("disconnect");
	try {
		await waitFor(() => disconnected.helper.getDesktopState()?.ready === true, "ready");
		const handle = disconnected.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.match(String(result.reason), /disconnect/);
		assert.equal(disconnected.helper.getDesktopState().ready, false);
		assert.equal(disconnected.helper.getDesktopState().confirmed, false);
	} finally {
		await stopReal(disconnected);
	}
	const cbError = await launchReal("ok");
	try {
		await waitFor(() => cbError.helper.getDesktopState()?.ready === true, "ready");
		const originalSend = cbError.helper.child.send;
		cbError.helper.child.send = function (msg, cb) {
			if (msg?.type === "desktop-display") {
				cb?.(new Error("send callback failed"));
				return true;
			}
			return originalSend.call(this, msg, cb);
		};
		const handle = cbError.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		cbError.helper.child.send = originalSend;
		assert.equal(handle.accepted, true);
		assert.equal((await handle.sent).ok, false);
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "send-callback-error");
		assert.equal(cbError.helper.getDesktopState().ready, false);
		await sleep(30);
		assert.equal(cbError.readLog().filter((e) => e.event === "display-recv").length, 0);
	} finally {
		await stopReal(cbError);
	}
	const thrower = await launchReal("ok");
	try {
		await waitFor(() => thrower.helper.getDesktopState()?.ready === true, "ready");
		const originalSend = thrower.helper.child.send;
		thrower.helper.child.send = function (msg, cb) {
			if (msg?.type === "desktop-display") throw new Error("send threw synchronously");
			return originalSend.call(this, msg, cb);
		};
		let handle;
		try { handle = thrower.helper.sendDisplayUpdate([{ id: "main", display: "both" }]); }
		finally { thrower.helper.child.send = originalSend; }
		assert.equal(handle.accepted, true, "调用不抛给 HTTP 路由，转为失败确认");
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "send-threw");
		assert.equal(thrower.helper.getDesktopState().ready, false);
	} finally {
		await stopReal(thrower);
	}
	const lateCbErrors = [];
	const lateCb = await launchReal("ok", {
		hooks: { onDesktopInvalidated: (reason) => lateCbErrors.push(reason) }
	});
	try {
		await waitFor(() => lateCb.helper.getDesktopState()?.ready === true, "ready");
		const originalSend = lateCb.helper.child.send;
		let deferredCallback = null;
		lateCb.helper.child.send = function (msg, cb) {
			if (msg?.type !== "desktop-display") return originalSend.call(this, msg, cb);
			// 先让消息真实送达并收到 applied，回调错误之后才迟到：确认仍必须被撤销。
			deferredCallback = cb;
			return originalSend.call(this, msg, () => {});
		};
		const handle = lateCb.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		lateCb.helper.child.send = originalSend;
		assert.equal((await handle.promise).ok, true);
		assert.equal(lateCb.helper.getDesktopState().confirmed, true);
		deferredCallback?.(new Error("late send callback failure"));
		assert.equal(lateCb.helper.getDesktopState().ready, false, "迟到的回调错误仍必须撤销确认");
		assert.equal(lateCb.helper.getDesktopState().confirmed, false);
		assert.equal(lateCbErrors.includes("send-callback-error"), true);
	} finally {
		await stopReal(lateCb);
	}
});

test("B5 helper：取消立即拒绝 pending 并清计时器；事件 hook 转发未知/损坏消息撤销资格", async () => {
	const silent = await launchReal("silent", { clock: fakeClock() });
	try {
		await waitFor(() => silent.helper.getDesktopState()?.ready === true, "ready");
		const handle = silent.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(silent.clock.timers.size, 1);
		silent.helper.cancelDisplayUpdate("web");
		const result = await handle.promise;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "cancelled");
		assert.equal(result.detail, "web");
		assert.equal(silent.clock.timers.size, 0, "取消必须清掉超时计时器");
		assert.equal(silent.helper.getDesktopState().ready, false);
		const second = silent.helper.sendDisplayUpdate([{ id: "main", display: "both" }]);
		assert.equal(second.accepted, false);
	} finally {
		await stopReal(silent);
	}
	const events = [];
	const ok = await launchReal("ok", {
		hooks: {
			onDisplayChange: (msg, ticket) => events.push({ kind: "change", msg, ticket }),
			onDisplayResyncFailed: (msg, ticket) => events.push({ kind: "resync", msg, ticket }),
			onDesktopInvalidated: (reason) => events.push({ kind: "invalidated", reason })
		}
	});
	try {
		await waitFor(() => ok.helper.getDesktopState()?.ready === true, "ready");
		const ticket = ok.helper.getDesktopState().ticket;
		ok.helper.child.emit("message", { type: "display-change", version: 1, id: "main", display: "both" });
		ok.helper.child.emit("message", { type: "display-resync-failed", version: 1, id: "main", display: "desktop", reason: "tray-drift" });
		assert.equal(events[0].kind, "change");
		assert.equal(events[0].msg.id, "main");
		assert.equal(events[0].ticket, ticket);
		assert.equal(events[1].kind, "resync");
		assert.equal(events[1].msg.reason, "tray-drift");
		ok.helper.child.emit("message", { type: "totally-unknown", version: 1 });
		await waitFor(() => ok.helper.getDesktopState()?.ready === false, "invalidated on unknown");
		assert.equal(events.some((e) => e.kind === "invalidated"), true);
	} finally {
		await stopReal(ok);
	}
	const malformed = await launchReal("ok", {
		hooks: {
			onDesktopInvalidated: (reason) => events.push({ kind: "invalidated", reason })
		}
	});
	try {
		await waitFor(() => malformed.helper.getDesktopState()?.ready === true, "ready");
		malformed.helper.child.emit("message", null);
		assert.equal(malformed.helper.getDesktopState().ready, false, "非对象损坏消息也必须撤销资格");
		assert.equal(malformed.helper.getDesktopState().confirmed, false);
		assert.equal(events.at(-1).reason, "bad-message");
	} finally {
		await stopReal(malformed);
	}
});

// ── Controller 协议替身：确定性控制 ready / applied / 乱序 ──────────────────────

function readyForTarget(target, overrides = {}) {
	return {
		type: "desktop-ready",
		version: 1,
		seq: 0,
		windows: target.windows.map((w) => ({ id: w.id, petId: w.id, size: w.size, width: 1386, height: 1115 })),
		tray: target.menu.map((m) => ({ id: m.id, name: String(m.name || "").trim(), display: String(m.display || "") })),
		...overrides
	};
}

function createEnv(options = {}) {
	const env = {
		port: 3000,
		electronPath: "C:/electron/electron.exe",
		initialTarget: options.initialTarget || targetDesktop(),
		flags: {
			allowSameTargetKeep: true,
			allowMenuRefresh: false,
			trayTrusted: true,
			coldStart: false,
			allowDisplayUpdate: true,
			...options.flags
		},
		autoReady: options.autoReady !== false,
		confirmMode: options.confirmMode || "ok",
		readyOverride: options.readyOverride || null,
		targetForReady: options.targetForReady || null,
		instances: [],
		started: [],
		events: [],
		nextPid: 200,
		manualUpdateSeq: options.manualUpdateSeq ?? true,
		disposed: 0
	};
	env.makeHelper = (target, electronPath, port, hooks = {}) => {
		const rec = {
			index: env.instances.length,
			target,
			hooks,
			instance: null,
			stopCalls: 0,
			stopWaitCalls: 0,
			pids: [],
			displayCalls: [],
			cancelReasons: [],
			manual: new Map(),
			state: { ready: false, confirmed: false, ticket: 0, info: null, nextSeq: 0, pending: null }
		};
		const inst = {
			child: null,
			stopping: false,
			retiring: false,
			restartTimer: null,
			hasLiveChild() { return Boolean(inst.child); },
			start() {
				if (inst.child || inst.stopping || inst.retiring) return inst.child;
				inst.child = { pid: env.nextPid++ };
				rec.pids.push(inst.child.pid);
				const st = rec.state;
				st.ticket += 1;
				st.ready = false;
				st.confirmed = false;
				st.info = null;
				st.nextSeq = 0;
				st.pending = null;
				env.events.push({ type: "start", rec, pid: inst.child.pid });
				if (env.autoReady) queueMicrotask(() => emitReady(inst));
				return inst.child;
			},
			stop(reason) {
				rec.stopCalls += 1;
				inst.child = null;
				settlePending(rec, { ok: false, reason: "stopped" });
				rec.state.ready = false;
				rec.state.confirmed = false;
				env.events.push({ type: "stop", rec, reason });
			},
			stopAndWait(reason) {
				rec.stopWaitCalls += 1;
				inst.stopping = true;
				inst.child = null;
				settlePending(rec, { ok: false, reason: "stopped" });
				rec.state.ready = false;
				rec.state.confirmed = false;
				env.events.push({ type: "stopAndWait", rec, reason });
				return Promise.resolve().then(() => { inst.stopping = false; });
			},
			getDesktopState() {
				const st = rec.state;
				if (!st.ticket) return null;
				return { ready: st.ready, confirmed: st.confirmed, ticket: st.ticket, info: st.info };
			},
			sendDisplayUpdate(pets) {
				const st = rec.state;
				if (!inst.child || !st.ready || st.pending) {
					const reason = st.pending ? "busy" : "not-ready";
					return { accepted: false, seq: -1, reason, sent: Promise.resolve({ ok: false, seq: -1, reason }), promise: Promise.resolve({ ok: false, seq: -1, reason }) };
				}
				const seq = st.nextSeq++;
				let resolvePromise;
				const promise = new Promise((resolve) => { resolvePromise = resolve; });
				const entry = { seq, pets: pets.map((p) => ({ ...p })), resolve: resolvePromise };
				st.pending = entry;
				rec.displayCalls.push({ seq, pets: entry.pets });
				if (env.confirmMode === "manual" || (env.confirmMode === "manual-updates" && seq > 0)) {
					rec.manual.set(seq, entry);
				} else if (env.confirmMode === "reject-all" || (env.confirmMode === "reject-updates" && seq > 0)) {
					queueMicrotask(() => settlePending(rec, { ok: false, reason: "renderer-rejected", seq }));
				} else {
					queueMicrotask(() => settlePending(rec, { ok: true, seq }));
				}
				return { accepted: true, seq, reason: null, sent: Promise.resolve({ ok: true, seq, reason: null }), promise };
			},
			cancelDesktopUpdate(reason) {
				rec.cancelReasons.push(reason);
				settlePending(rec, { ok: false, reason: "cancelled", detail: reason });
				rec.state.ready = false;
				rec.state.confirmed = false;
				return { accepted: true, reason: "cancelled", detail: reason };
			}
		};
		rec.instance = inst;
		env.instances.push(rec);
		env.events.push({ type: "create", rec });
		return inst;
	};
	function settlePending(rec, result) {
		const st = rec.state;
		const entry = st.pending;
		if (!entry) return false;
		st.pending = null;
		if (result.seq !== undefined && result.seq !== entry.seq) return false;
		if (result.ok) {
			st.confirmed = true;
		} else {
			st.confirmed = false;
			st.ready = false;
		}
		entry.resolve({ ok: Boolean(result.ok), seq: entry.seq, reason: result.reason ?? null, ...(result.detail !== undefined ? { detail: result.detail } : {}) });
		return true;
	}
	function emitReady(inst, override = null) {
		const rec = env.instances.find((r) => r.instance === inst);
		if (!rec || !inst.child) return;
		if (override === false) return;
		const baseTarget = env.targetForReady ? env.targetForReady(rec, rec.target) : rec.target;
		let info = readyForTarget(baseTarget);
		if (env.readyOverride) info = env.readyOverride(info, rec) || info;
		if (override) info = { ...info, ...override };
		if (!info) return;
		const st = rec.state;
		st.info = info;
		st.ready = true;
		st.confirmed = false;
		st.nextSeq = Number.isInteger(info.seq) && info.seq >= 0 ? info.seq : 0;
		st.pending = null;
		rec.hooks.onDesktopReady?.(info, st.ticket);
	}
	env.emitReady = (rec, override = null) => emitReady(rec.instance, override);
	env.resolvePending = async (rec, result = { ok: true }) => {
		const seq = rec.state.pending?.seq;
		if (seq === undefined) throw new Error("no pending display on instance");
		const manual = rec.manual.get(seq);
		const finalResult = { ...result, seq: result.seq ?? seq };
		const ok = settlePending(rec, finalResult);
		if (manual && ok) rec.manual.delete(seq);
		await flush();
		return ok;
	};
	env.release = async (rec, seq) => {
		const manual = rec.manual.get(seq);
		if (!manual) throw new Error(`no manual pending seq=${seq}`);
		rec.manual.delete(seq);
		const ok = settlePending(rec, { ok: true, seq });
		await flush();
		return ok;
	};
	env.reject = async (rec, seq, reason = "renderer-rejected") => {
		const manual = rec.manual.get(seq);
		if (!manual) throw new Error(`no manual pending seq=${seq}`);
		rec.manual.delete(seq);
		const ok = settlePending(rec, { ok: false, seq, reason });
		await flush();
		return ok;
	};
	env.deps = {
		readTarget: () => env.initialTarget,
		createHelper: (target, electronPath, port, hooks) => env.makeHelper(target, electronPath, port, hooks),
		getPort: () => env.port,
		resolveElectronPath: () => env.electronPath,
		ensureElectronDownload: () => Promise.reject(new Error("not expected")),
		writeLaunchError: () => {},
		helperDisabledByEnv: () => false,
		hasGraphicalDisplay: () => true,
		warn: () => {},
		onStarted: (target, inst) => env.started.push({ target, inst }),
		flags: () => env.flags,
		refreshDisplay: async () => {},
		setTimer: (fn, ms) => {
			const t = setTimeout(fn, ms);
			t.unref?.();
			return t;
		},
		clearTimer: (t) => clearTimeout(t)
	};
	env.boot = async () => {
		const ctl = createDesktopController(env.deps);
		env.ctl = ctl;
		await ctl.initialize();
		ctl.markReady();
		await flush();
		return ctl;
	};
	env.request = async (target, options = {}) => {
		const p = env.ctl.request(target, options);
		await flush();
		// settle auto-confirm microtasks + ready handshake
		for (let i = 0; i < 5; i++) await flush();
		return p;
	};
	env.last = () => env.instances.at(-1);
	return env;
}

const petDisplayOptions = (extra = {}) => ({ reason: "pet-display", allowDisplayUpdate: true, ...extra });

test("B5 controller：desktop↔both 经 /pet-display 门控热更新不重启；PID 连续、seq 递增、等价才 keep", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	assert.equal(env.instances.length, 1);
	assert.equal(ctl.canReuse(targetDesktop()), true, "初始 seq=0 确认后才可复用");
	const pid = env.last().pids[0];
	await env.request(targetBoth(), petDisplayOptions());
	assert.equal(env.instances.length, 1, "desktop→both 必须热更新不重启");
	assert.equal(ctl.canReuse(targetBoth()), true);
	assert.deepEqual(env.last().displayCalls.map((c) => c.seq), [0, 1]);
	assert.deepEqual(env.last().displayCalls[1].pets, [{ id: "main", display: "both" }]);
	assert.equal(env.last().pids[0], pid);
	await env.request(targetDesktop(), petDisplayOptions());
	assert.equal(env.instances.length, 1, "both→desktop 同 PID");
	assert.deepEqual(env.last().displayCalls.map((c) => c.seq), [0, 1, 2]);
	assert.equal(ctl.canReuse(targetDesktop()), true);
	// 同目标同值：仍只走正常 display 确认路径，不额外重启。
	await env.request(targetDesktop(), { reason: "config-put" });
	assert.equal(env.instances.length, 1, "同目标同值保留，保留 B2 语义");
	assert.equal(env.last().displayCalls.length, 3, "没有显示差异无需多发 display");
	ctl.dispose("test-end");
	await flush();
});

test("B5 controller：PUT 非 pet-display、force、trayTrusted 未证、无 allowSameTargetKeep、coldStart 均走串行替换", async () => {
	for (const scenario of [
		{ name: "PUT 路径无 allowDisplayUpdate", flags: {}, run: (env) => env.request(targetBoth(), { reason: "config-put" }), note: "PUT 必须替换" },
		{ name: "flags 未开 allowDisplayUpdate", flags: { allowDisplayUpdate: false }, run: (env) => env.request(targetBoth(), petDisplayOptions()), note: "flag 门控必须生效" },
		{ name: "trayTrusted=false", flags: { trayTrusted: false }, run: (env) => env.request(targetBoth(), petDisplayOptions()), note: "tray 未证必须替换" },
		{ name: "force=true", flags: {}, run: (env) => env.request(targetDesktop(), petDisplayOptions({ force: true })), note: "force 串行替换" },
		{ name: "allowSameTargetKeep=false", flags: { allowSameTargetKeep: false }, run: (env) => env.request(targetDesktop(), petDisplayOptions()), note: "关闭同目标保留必须替换" },
		{ name: "coldStart=true", flags: { coldStart: true }, run: (env) => env.request(targetDesktop(), { reason: "reload", force: true }), note: "冷启动语义替换" }
	]) {
		const env = createEnv({ flags: scenario.flags });
		const ctl = await env.boot();
		const before = env.instances.length;
		assert.equal(before, 1, scenario.name);
		await scenario.run(env);
		assert.equal(env.instances.length, 2, `${scenario.name}: ${scenario.note}`);
		assert.equal(env.last().displayCalls.length, 1, `${scenario.name}: 新 child 只做自身初始 seq=0 确认`);
		assert.equal(env.last().displayCalls[0].seq, 0, `${scenario.name}: 新 child 的 seq 从 0 重新开始`);
		assert.deepEqual(env.last().displayCalls[0].pets, [{ id: "main", display: env.last().target.menu[0].display }]);
		assert.notEqual(env.instances[0].pids[0], env.instances[1].pids[0], `${scenario.name}: 新旧 PID 不同`);
		ctl.dispose("test-end");
		await flush();
	}
});

test("B5 controller：未就绪/未确认/不完整握手/托盘名单不符都不可复用且最多替换一次", async () => {
	const env = createEnv({ autoReady: false });
	const ctl = await env.boot();
	assert.equal(env.instances.length, 1);
	assert.equal(ctl.canReuse(targetDesktop()), false, "未 ready 不可复用");
	await env.request(targetDesktop(), petDisplayOptions());
	assert.equal(env.instances.length, 2, "未就绪同目标请求走串行替换，不热修");
	assert.equal(env.instances[0].displayCalls.length, 0, "未就绪 child 从未被发送 display");
	ctl.dispose("test-end");
	await flush();

	// 只 ready 未 applied 不能复用；收到确认后才可热更新。
	const fresh = createEnv({ confirmMode: "manual" });
	const ctl2 = await fresh.boot();
	assert.equal(fresh.last().state.ready, true);
	assert.equal(ctl2.canReuse(targetDesktop()), false, "ready 但 seq=0 未确认不可复用");
	await fresh.release(fresh.last(), 0);
	assert.equal(ctl2.canReuse(targetDesktop()), true, "ready+applied 才可复用");
	await fresh.request(targetBoth(), petDisplayOptions());
	assert.equal(fresh.instances.length, 1);
	assert.equal(ctl2.canReuse(targetBoth()), false, "更新在途未确认不可宣称新目标已 applied");
	await fresh.release(fresh.last(), 1);
	assert.equal(ctl2.canReuse(targetBoth()), true);
	ctl2.dispose("test-end");
	await flush();

	// 托盘名单缺失/错误、窗口丢失/晚到：握手校验不通过 → 一次安全替换，不无限重启。
	for (const mutate of [
		(info) => ({ ...info, tray: [{ id: "main", name: "main", display: "both" }] }),
		(info) => ({ ...info, tray: [{ id: "main", name: "main" }] }),
		(info) => ({ ...info, windows: [] }),
		(info) => ({ ...info, windows: [{ ...info.windows[0], width: 0 }] }),
		(info) => ({ ...info, windows: [{ ...info.windows[0], size: 480 }] }),
		(info) => ({ ...info, windows: [{ ...info.windows[0], size: undefined }] }),
		(info) => ({ ...info, version: 2 }),
		(info) => ({ ...info, seq: -3 })
	]) {
		const bad = createEnv({ readyOverride: mutate });
		const c = await bad.boot();
		await flush(20);
		assert.equal(bad.instances.length, 2, `不完整握手必须最多替换一次: ${mutate.toString().slice(0, 80)}`);
		assert.equal(bad.last().displayCalls.length, 0, "握手不匹配的 child 绝不能被发送 display");
		assert.equal(c.canReuse(targetDesktop()), false);
		c.dispose("test-end");
		await flush();
	}
});

test("B5 controller：desktop→both→desktop 乱序，先收齐旧 seq 真实结果再发最新值", async () => {
	const env = createEnv({ confirmMode: "manual" });
	const ctl = await env.boot();
	await env.release(env.last(), 0);
	assert.equal(ctl.canReuse(targetDesktop()), true);
	await env.request(targetBoth(), petDisplayOptions());
	await env.request(targetDesktop(), petDisplayOptions());
	assert.equal(env.instances.length, 1, "等待旧 seq 结果期间不得提前冷替换/重启");
	assert.deepEqual(env.last().displayCalls.map((c) => [c.seq, c.pets[0].display]), [[0, "desktop"], [1, "both"]], "最新值 desktop 不得在旧 seq=1 出结果前抢跑");
	await env.release(env.last(), 1); // 旧目标 both 真实成功
	await flush();
	assert.deepEqual(env.last().displayCalls.map((c) => [c.seq, c.pets[0].display]), [[0, "desktop"], [1, "both"], [2, "desktop"]], "旧结果收齐后补发最新值，不因最新值等于旧 applied 而跳过");
	assert.equal(env.instances.length, 1, "旧结果成功且最新值仅 display 差异可继续用同一 child");
	assert.equal(ctl.canReuse(targetDesktop()), false, "最新 seq=2 未确认前不可假称完成");
	await env.release(env.last(), 2);
	assert.equal(ctl.canReuse(targetDesktop()), true);
	assert.equal(env.instances.length, 1);
	ctl.dispose("test-end");
	await flush();

	// 旧 seq 结果失败/不确定，尽管最新值等于最初 applied 的 desktop，也必须冷恢复。
	const failed = createEnv({ confirmMode: "manual" });
	const ctl3 = await failed.boot();
	await failed.release(failed.last(), 0);
	await failed.request(targetBoth(), petDisplayOptions());
	await failed.request(targetDesktop(), petDisplayOptions());
	assert.equal(failed.instances.length, 1);
	await failed.reject(failed.last(), 1, "renderer-rejected");
	await flush(20);
	assert.equal(failed.instances.length, 2, "旧更新结果不确定必须冷恢复，不能凭最新值==旧 applied 跳过");
	await failed.release(failed.last(), 0);
	assert.equal(ctl3.canReuse(targetDesktop()), true);
	assert.equal(failed.last().displayCalls.length, 1);
	ctl3.dispose("test-end");
	await flush();
});

test("B5 controller：web/none/force/dispose 同步取消 pending、立即停机不等超时；空目标永远只停", async () => {
	for (const action of ["web", "none", "force", "dispose"]) {
		const env = createEnv({ confirmMode: "manual-updates" });
		const ctl = await env.boot();
		await env.request(targetBoth(), petDisplayOptions());
		const rec = env.last();
		assert.equal(rec.state.pending?.seq, 1, `${action}: 先有确定在途`);
		let drain;
		if (action === "web") drain = ctl.request(targetWeb(), { reason: "pet-display" });
		else if (action === "none") drain = ctl.request(targetNone(), { reason: "pet-display" });
		else if (action === "force") drain = ctl.request(targetDesktop(), petDisplayOptions({ force: true }));
		else drain = ctl.dispose("test-dispose");
		assert.equal(rec.cancelReasons.length, 1, `${action}: request 同步取消在途更新`);
		assert.ok(rec.cancelReasons[0], `${action}: 取消需带原因`);
		assert.equal(rec.instance.child, null, `${action}: 旧 child 立即停机，不等 2 秒确认`);
		await flush(20);
		await drain;
		if (action === "force") {
			assert.equal(env.instances.length, 2, "force 串行启动一个新 child");
		} else {
			assert.equal(env.instances.length, 1, `${action}: 不得为取消后的旧目标启动替换 child`);
		}
		if (action === "web" || action === "none") assert.equal(ctl.running(), false, `${action}: 空目标只停不拉起`);
		ctl.dispose("test-end");
		await flush();
	}
});

test("B5 controller：失败最多一次安全替换，不无限握手重启；空目标只停", async () => {
	const env = createEnv({ confirmMode: "reject-all" });
	const ctl = await env.boot();
	await flush(40);
	assert.equal(env.instances.length, 2, "初始确认失败最多追加一次安全替换");
	assert.deepEqual(env.instances.map((r) => r.displayCalls.map((c) => c.seq)), [[0], [0]]);
	assert.equal(env.instances[0].stopWaitCalls >= 1, true, "旧实例必须 stopAndWait");
	assert.notEqual(env.instances[0].pids[0], env.instances[1].pids[0], "替换必须新 PID");
	assert.equal(ctl.canReuse(targetDesktop()), false);
	// 再多请求/时间流逝也不得让失败重试叠加成新的替换链（仍可串行替换当前失败实例？禁止第三实例）。
	await sleep(30);
	await flush(30);
	assert.equal(env.instances.length, 2);
	ctl.dispose("test-end");
	await flush();

const updateFail = createEnv({ confirmMode: "reject-updates" });
	const ctl2 = await updateFail.boot();
	assert.equal(updateFail.instances.length, 1);
	await updateFail.request(targetBoth(), petDisplayOptions());
	await flush(40);
	assert.equal(updateFail.instances.length, 2, "运行中更新失败只为当前目标替换一次");
	assert.deepEqual(updateFail.last().target.windows, targetBoth().windows, "新 child 启动时按当前目标构建");
	await flush(20);
	assert.equal(ctl2.canReuse(targetBoth()), true, "新 child 初始 seq=0 确认成功即恢复");
	ctl2.dispose("test-end");
	await flush();

	// 取消后的空目标：原 pending 永远不确认也不得触发安全替换。
	const empty = createEnv({ confirmMode: "manual" });
	const ctl3 = await empty.boot();
	await empty.request(targetWeb(), { reason: "pet-display" });
	await flush(30);
	assert.equal(empty.instances.length, 1, "去 web 仅取消/停止，不替换，也不等待超时");
	assert.equal(empty.last().cancelReasons.length >= 1, true);
	ctl3.dispose("test-end");
	await flush();
});

test("B5 controller：进程退出交回既有退避，不叠加第二套恢复；crash 清空 applied", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	const rec = env.last();
	const inst = rec.instance;
	const firstPid = rec.pids[0];
	// 模拟既有退避已挂上：controller 只因退出清确认，不得新建实例/叠第二条定时器。
	inst.restartTimer = { id: "backoff" };
	inst.child = null;
	rec.hooks.onExit?.();
	await flush();
	assert.equal(ctl.canReuse(targetDesktop()), false, "child 退出即撤销 applied");
	assert.equal(rec.instance.hasLiveChild(), false);
	await env.request(targetDesktop(), petDisplayOptions());
	assert.equal(env.instances.length, 1, "退避期间同目标请求交给既有退避，不另起 child");
	// 退避结束，既有 helper 重建 child：新 child 的 ready/seq=0 重新确认。
	inst.restartTimer = null;
	rec.state.ready = false;
	rec.state.confirmed = false;
	inst.child = { pid: env.nextPid++ };
	rec.pids.push(inst.child.pid);
	rec.state.ticket += 1;
	rec.state.nextSeq = 0;
	const rebootInfo = readyForTarget(targetDesktop());
	rec.state.info = rebootInfo;
	rec.state.ready = true;
	rec.hooks.onDesktopReady?.(rebootInfo, rec.state.ticket);
	await flush(20);
	assert.equal(env.instances.length, 1, "既有退避重启不换实例");
	assert.equal(ctl.canReuse(targetDesktop()), true, "新 child 重新握手+seq=0 确认后才恢复资格");
	assert.notEqual(rec.pids.at(-1), firstPid);
	ctl.dispose("test-end");
	await flush();
});

test("B5 controller：在途确认遇到进程断线/退出时交给既有退避，不触发第二套安全替换", async () => {
	const env = createEnv({ confirmMode: "manual-updates" });
	const ctl = await env.boot();
	const rec = env.last();
	const inst = rec.instance;
	await env.request(targetBoth(), petDisplayOptions());
	const pendingSeq = rec.state.pending.seq;
	// 模拟 IPC 先断开、子进程尚未退出（restartTimer 也还没挂上）时，在途确认先失败。
	// 此时 owner 仍算存活；不得因此触发安全替换去抢跑 helper 的退出退避。
	rec.state.ready = false;
	rec.state.confirmed = false;
	await env.reject(rec, pendingSeq, "disconnected");
	await flush(30);
	assert.equal(env.instances.length, 1, "在途确认的断线不得越过既有退避另起实例");
	assert.equal(ctl.getState().recoveryUsed, false, "传输断线不消耗确认失败的安全替换预算");
	// 随后进程退出，既有 helper 退避接管。
	inst.restartTimer = { id: "backoff" };
	inst.child = null;
	rec.hooks.onExit?.();
	await env.request(targetBoth(), petDisplayOptions());
	assert.equal(env.instances.length, 1, "退避期间同目标请求继续交给既有退避");
	ctl.dispose("test-end");
	await flush();
});

test("B5 controller：配置读回失败 invalidate 作废旧目标并保守停旧，下一次显式请求才重新拉起", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	assert.equal(ctl.canReuse(targetDesktop()), true);
	assert.equal(ctl.trayTrusted(), true);
	await ctl.invalidate("readback-failed");
	await flush(20);
	assert.equal(ctl.canReuse(targetDesktop()), false, "invalidate 后旧确认无效");
	assert.equal(ctl.trayTrusted(), false, "invalidate 后不再信任托盘");
	assert.equal(env.instances[0].stopWaitCalls >= 1, true, "旧助手必须被保守停止");
	assert.equal(env.instances.length, 1, "invalidate 不得把读回失败当成空目标或启动新实例");
	await env.request(targetDesktop(), petDisplayOptions());
	assert.equal(env.instances.length, 2, "之后新的显式请求才串行拉起新实例");
	assert.equal(ctl.canReuse(targetDesktop()), true);
	ctl.dispose("test-end");
	await flush();
});

test("B5 controller：display-change/display-resync-failed 经 hooks 触发协调；替换失败预算不无限", async () => {
	const env = createEnv({ confirmMode: "manual-updates" });
	let current = env.initialTarget;
	env.deps.flags = () => ({ ...env.flags, trayTrusted: env.ctl.trayTrusted() });
	env.deps.readTarget = () => current;
	const ctl = await env.boot();
	const rec = env.instances[0];
	assert.equal(ctl.canReuse(targetDesktop()), true);
	// POST 后外部托盘漂移：先读回最新配置，再协调（这里配置仍是 desktop → 不信任旧 applied，至少撤销）。
	current = targetDesktop();
	rec.hooks.onDisplayChange?.({ type: "display-change", version: 1, id: "main", display: "desktop" }, rec.state.ticket);
	await flush(30);
	assert.equal(ctl.canReuse(targetDesktop()), false, "display-change 后旧确认撤销");
	assert.equal(env.instances.length, 1, "用真实 trayTrusted 判定时也不能误重启");
	assert.equal(rec.manual.size, 1, "旧窗口必须收到重新确认");
	// 不同 target 的运行时事件也只能触发串行替换，不能直接改 applied。
	current = targetBoth();
	rec.hooks.onDisplayResyncFailed?.({ type: "display-resync-failed", version: 1, id: "main", display: "both", reason: "tray-drift" }, rec.state.ticket);
	await flush(40);
	assert.equal(env.instances.length, 2, "resync-failed 必须冷恢复当前目标");
	assert.deepEqual(env.last().target.windows, targetBoth().windows);
	// 新 child 永远拒绝且再次发 resync：最多一次追加，不无限。
	env.instances[1].hooks.onDisplayResyncFailed?.({ type: "display-resync-failed", version: 1, id: "main", display: "both", reason: "tray-drift" }, env.instances[1].state.ticket);
	await flush(40);
	assert.equal(env.instances.length, 2, "同一失败链不能无限冷重启");
	ctl.dispose("test-end");
	await flush();
});

// ── 真 fork HelperProcess + 真 controller 集成 ─────────────────────────────────

test("B5 集成：真 fork 假助手 + controller，desktop↔both 保 PID、乱序串行、旧版永不复用", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b5-controller-real-"));
	const logFile = path.join(dir, "controller-real.log");
	const created = [];
	const deps = {
		readTarget: () => targetDesktop(),
		createHelper: (target, electronPath, port, hooks) => {
			const h = new HelperProcess({
				command: process.execPath,
				args: [fixture],
				cwd: dir,
				env: {
					B5_TARGET: JSON.stringify(target),
					B5_MODE: "ok",
					B5_LOG: logFile,
					B5_DELAY_MS: "35"
				},
				...hooks
			}, silentLogger);
			created.push({ helper: h, target });
			return h;
		},
		getPort: () => 3000,
		resolveElectronPath: () => "node",
		ensureElectronDownload: () => Promise.reject(new Error("unexpected")),
		writeLaunchError: () => {},
		helperDisabledByEnv: () => false,
		hasGraphicalDisplay: () => true,
		warn: () => {},
		onStarted: () => {},
		flags: () => ({ allowSameTargetKeep: true, allowMenuRefresh: false, trayTrusted: true, coldStart: false, allowDisplayUpdate: true }),
		refreshDisplay: async () => {},
		setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
		clearTimer: (t) => clearTimeout(t)
	};
	const ctl = createDesktopController(deps);
	try {
		await ctl.initialize();
		ctl.markReady();
		await waitFor(() => ctl.canReuse(targetDesktop()), "real initial ready+confirm");
		assert.equal(created.length, 1);
		const firstHelper = created[0].helper;
		const pid = firstHelper.child.pid;
		await ctl.request(targetBoth(), petDisplayOptions());
		await waitFor(() => ctl.canReuse(targetBoth()), "real both applied");
		assert.equal(created.length, 1, "desktop→both 真 IPC 热更新");
		assert.equal(firstHelper.child.pid, pid, "PID 连续");
		// 乱序：先提交 both 再立刻 desktop；真子进程按 35ms 延迟回 seq，controller 必须串行等旧结果再发最新值。
		ctl.request(targetBoth(), petDisplayOptions());
		await sleep(6);
		await ctl.request(targetDesktop(), petDisplayOptions());
		await waitFor(() => ctl.canReuse(targetDesktop()), "real desktop latest applied");
		assert.equal(created.length, 1, "乱序最新目标仍保 PID");
		const lines = fs.readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
		const receives = lines.filter((e) => e.event === "display-recv");
		assert.deepEqual(receives.map((e) => [e.seq, e.pets[0].display]), [[0, "desktop"], [1, "both"], [2, "both"], [3, "desktop"]], "显示消息严格有序、旧 seq 结果收齐后才送最新值");
		assert.equal(new Set(lines.map((e) => e.pid)).size, 1, "全程同一 child PID");
	} finally {
		ctl.dispose("real-test-end");
		await flush(20);
		for (const c of created) {
			try { await c.helper.stopAndWait("cleanup"); } catch {}
		}
		try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
	}

	// 旧版助手不报告 desktop-ready：即便请求带 allowDisplayUpdate 也绝不能热修/复用，必须串行替换。
	const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), "b5-controller-old-"));
	const olds = [];
	const oldDeps = {
		...deps,
		readTarget: () => targetDesktop(),
		createHelper: (target, electronPath, port, hooks) => {
			const h = new HelperProcess({
				command: process.execPath,
				args: [fixture],
				cwd: oldDir,
				env: { B5_TARGET: JSON.stringify(target), B5_MODE: "old", B5_LOG: path.join(oldDir, "old.log") },
				...hooks
			}, silentLogger);
			olds.push(h);
			return h;
		}
	};
	const oldCtl = createDesktopController(oldDeps);
	try {
		await oldCtl.initialize();
		oldCtl.markReady();
		await sleep(90);
		assert.equal(olds.length, 1);
		assert.equal(oldCtl.canReuse(targetDesktop()), false, "旧版助手永不视为可复用");
		await oldCtl.request(targetDesktop(), petDisplayOptions());
		await waitFor(() => olds.length === 2, "old helper serial replacement");
		assert.equal(olds.length, 2, "旧版同目标最多串行替换一次，不无限重启");
		assert.equal(oldCtl.canReuse(targetDesktop()), false);
	} finally {
		oldCtl.dispose("old-test-end");
		await flush(20);
		for (const h of olds) {
			try { await h.stopAndWait("cleanup"); } catch {}
		}
		try { fs.rmSync(oldDir, { recursive: true, force: true }); } catch {}
	}
});
