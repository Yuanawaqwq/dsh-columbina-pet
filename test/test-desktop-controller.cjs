// A2：桌面助手协调器（注入假进程 / 假时钟 / 假 Electron 查找）+ 实际 apply 接线。
// 旧代码没有 desktop-controller.js；行为红灯见 desktop-route-probe：旧入口同值重启、切 web 仍带空 PETS 拉起第二只。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

let createDesktopController;
let buildDesktopTarget;
const load = async () => {
	const ctl = await import(pathToFileURL(path.join(__dirname, "../lib/host/desktop-controller.js")).href);
	const target = await import(pathToFileURL(path.join(__dirname, "../lib/host/desktop-target.js")).href);
	createDesktopController = ctl.createDesktopController;
	buildDesktopTarget = target.buildDesktopTarget;
};
const flush = async (n = 10) => {
	for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};
const pet = (id, size, display, extra = {}) => ({ id, name: id, size, display, ...extra });
const targetOf = (...pets) => buildDesktopTarget({ main: { pets } });
const targetA = () => targetOf(pet("main", 462, "desktop", { whisperPrompt: "晚安" }));
const targetB = () => targetOf(pet("main", 500, "desktop", { whisperPrompt: "晚安" }));
const targetC = () => targetOf(pet("main", 520, "desktop", { whisperPrompt: "晚安" }));
const targetD = () => targetOf(pet("main", 540, "desktop", { whisperPrompt: "晚安" }));
const targetWeb = () => targetOf(pet("main", 462, "web"));

function createEnv() {
	const env = {
		port: 3000,
		electronPath: "C:/electron/electron.exe",
		initialTarget: targetA(),
		readError: null,
		disabled: false,
		graphical: true,
		flags: {},
		autoStop: true,
		retireHold: false,
		startThrows: false,
		instances: [],
		events: [],
		started: [],
		logs: [],
		launchErrors: [],
		refreshCalls: [],
		resolveCalls: 0,
		downloadCalls: 0,
		downloadGate: null,
		nextPid: 100,
		peakLive: 0,
		clock: {
			timers: new Map(),
			next: 1,
			tick(ms) {
				const due = [...this.timers.values()].filter((h) => h.ms <= ms).sort((a, b) => a.ms - b.ms);
				for (const h of due) {
					if (!this.timers.has(h.id)) continue;
					this.timers.delete(h.id);
					h.fn();
				}
			}
		}
	};
	env.setTimer = (fn, ms) => {
		const id = env.clock.next++;
		const handle = { id, fn, ms, unrefed: false, unref() { this.unrefed = true; return this; } };
		env.clock.timers.set(id, handle);
		return handle;
	};
	env.clearTimer = (handle) => {
		if (handle) env.clock.timers.delete(handle.id);
	};
	env.makeHelper = (target, electronPath, port, hooks = {}) => {
		const rec = {
			index: env.instances.length,
			target,
			electronPath,
			port,
			instance: null,
			startCalls: 0,
			stopCalls: 0,
			stopWaitCalls: 0,
			stopGates: [],
			pids: [],
			protocol: { ticket: 0, ready: false, confirmed: false, info: null, nextSeq: 0, pending: null },
			hooks
		};
		const settleProtocol = (result) => {
			const st = rec.protocol;
			const pending = st.pending;
			if (!pending) return false;
			st.pending = null;
			if (result.seq !== undefined && result.seq !== pending.seq) return false;
			st.confirmed = result.ok === true;
			if (result.ok !== true) st.ready = false;
			pending.resolve({ ok: result.ok === true, seq: pending.seq, reason: result.reason ?? null });
			return true;
		};
		const inst = {
			child: null,
			stopping: false,
			retiring: false,
			restartTimer: null,
			hasLiveChild() {
				return Boolean(inst.child);
			},
			start() {
				rec.startCalls += 1;
				if (env.startThrows) throw new Error("spawn boom");
				if (inst.child || inst.stopping || inst.retiring) return inst.child;
				inst.child = { pid: env.nextPid++ };
				rec.pids.push(inst.child.pid);
				env.events.push({ type: "start", pid: inst.child.pid, target: target.windows });
				const st = rec.protocol;
				st.ticket += 1;
				st.ready = false;
				st.confirmed = false;
				st.info = null;
				st.nextSeq = 0;
				st.pending = null;
				const child = inst.child;
				queueMicrotask(() => {
					if (inst.child !== child || inst.stopping || inst.retiring) return;
					const info = {
						type: "desktop-ready",
						version: 1,
						seq: 0,
						windows: target.windows.map((w) => ({ id: w.id, petId: w.id, size: w.size, width: 1386, height: 1115 })),
						tray: target.menu.map((m) => ({ id: m.id, name: String(m.name || "").trim(), display: String(m.display || "") }))
					};
					st.info = info;
					st.ready = true;
					rec.hooks?.onDesktopReady?.(info, st.ticket);
				});
				return inst.child;
			},
			getDesktopState() {
				const st = rec.protocol;
				if (!st.ticket) return null;
				return { ready: st.ready, confirmed: st.confirmed, ticket: st.ticket, info: st.info };
			},
			sendDisplayUpdate(pets) {
				const st = rec.protocol;
				if (!inst.child || !st.ready || st.pending) {
					const reason = st.pending ? "busy" : "not-ready";
					return { accepted: false, seq: -1, reason, promise: Promise.resolve({ ok: false, seq: -1, reason }) };
				}
				const seq = st.nextSeq++;
				let resolve;
				const promise = new Promise((r) => { resolve = r; });
				st.pending = { seq, pets, resolve };
				queueMicrotask(() => {
					if (st.pending?.seq === seq) settleProtocol({ ok: true, seq });
				});
				return { accepted: true, seq, reason: null, promise };
			},
			cancelDesktopUpdate(reason) {
				settleProtocol({ ok: false, reason: "cancelled", detail: reason });
				rec.protocol.ready = false;
				rec.protocol.confirmed = false;
				return { accepted: true, reason: "cancelled", detail: reason };
			},
			stop(reason) {
				rec.stopCalls += 1;
				inst.stopping = true;
				inst.child = null;
				settleProtocol({ ok: false, reason: "stopped" });
				rec.protocol.ready = false;
				rec.protocol.confirmed = false;
				env.events.push({ type: "stop", pid: rec.pids.at(-1) ?? null, reason });
			},
			stopAndWait(reason) {
				rec.stopWaitCalls += 1;
				inst.stopping = true;
				settleProtocol({ ok: false, reason: "stopped" });
				rec.protocol.ready = false;
				rec.protocol.confirmed = false;
				env.events.push({ type: "stopAndWait", pid: rec.pids.at(-1) ?? null, reason });
				if (env.retireHold) {
					// 宽限结束旧 child 仍活：等待预算到点返回，但实例留在 retiring，child 仍是活的。
					inst.retiring = true;
					rec.holdExit = () => {
						if (inst._heldReleased) return;
						inst._heldReleased = true;
						inst.child = null;
						inst.retiring = false;
						rec.hooks?.onExit?.();
						inst.stopping = false;
					};
					return Promise.resolve();
				}
				inst.child = null;
				const gate = { done: false };
				const promise = new Promise((resolve) => {
					gate.release = () => {
						if (gate.done) return;
						gate.done = true;
						inst.stopping = false;
						resolve();
					};
				});
				rec.stopGates.push(gate);
				if (env.autoStop) queueMicrotask(() => gate.release());
				return promise;
			}
		};
		rec.instance = inst;
		env.instances.push(rec);
		env.events.push({ type: "create", target: target.windows, electronPath, port });
		return inst;
	};
	env.deps = {
		readTarget: () => {
			if (env.readError) throw env.readError;
			return env.initialTarget;
		},
		createHelper: (target, electronPath, port, hooks) => env.makeHelper(target, electronPath, port, hooks),
		getPort: () => env.port,
		resolveElectronPath: () => {
			env.resolveCalls += 1;
			return env.electronPath;
		},
		ensureElectronDownload: () => {
			env.downloadCalls += 1;
			return new Promise((resolve, reject) => {
				env.downloadGate = { resolve, reject };
			});
		},
		writeLaunchError: (info) => env.launchErrors.push(info),
		helperDisabledByEnv: () => env.disabled,
		hasGraphicalDisplay: () => env.graphical,
		warn: (msg) => env.logs.push(msg),
		onStarted: (target, inst) => env.started.push({ target, inst }),
		flags: () => env.flags,
		refreshDisplay: async (target) => { env.refreshCalls.push(target); },
		setTimer: env.setTimer,
		clearTimer: env.clearTimer
	};
	env.boot = async () => {
		const ctl = createDesktopController(env.deps);
		env.ctl = ctl;
		await ctl.initialize();
		ctl.markReady();
		await flush();
		return ctl;
	};
	env.fire = async (target, options) => {
		env.ctl.request(target, options);
		await flush();
	};
	env.release = async (rec, index = 0) => {
		rec.stopGates[index].release();
		await flush();
	};
	env.liveCount = () => {
		const count = env.instances.filter((r) => r.instance.hasLiveChild()).length;
		env.peakLive = Math.max(env.peakLive, count);
		return count;
	};
	return env;
}

test("初启幂等、等待就绪不提前启动、等待中提交只更新目标、markReady 幂等", async () => {
	const env = createEnv();
	const ctl = createDesktopController(env.deps);
	await ctl.initialize();
	await ctl.initialize();
	await flush();
	assert.equal(env.instances.length, 0, "未就绪不得启动");
	assert.equal(env.resolveCalls, 0);
	ctl.request(targetA(), { reason: "during-loading" });
	ctl.request(targetB(), { reason: "during-loading" });
	await flush();
	assert.equal(env.instances.length, 0, "syncDesktop 等待中提交不能提前启动");
	assert.equal(env.clock.timers.size, 0);
	ctl.markReady();
	ctl.markReady();
	await flush();
	assert.equal(env.instances.length, 1);
	assert.deepEqual(env.instances[0].target.windows, targetB().windows, "启动必须用等待期间的最新目标");
	ctl.markReady();
	await flush();
	assert.equal(env.instances.length, 1, "重复 markReady 不得重启");
});

test("首次读配置失败不拉起、不探测 Electron；下一次成功提交可恢复", async () => {
	const env = createEnv();
	env.readError = new Error("bad config");
	env.electronPath = void 0;
	const ctl = await env.boot();
	assert.equal(env.instances.length, 0);
	assert.equal(env.resolveCalls, 0);
	assert.equal(env.downloadCalls, 0);
	assert.ok(env.logs.some((l) => l.includes("读取宠物配置失败")));
	env.readError = null;
	env.electronPath = "C:/electron/electron.exe";
	await env.fire(targetA(), { reason: "config-put" });
	assert.equal(env.instances.length, 1);
	assert.equal(ctl.running(), true);
});

test("空目标/只有网页：不探测 Electron、不下载、不 spawn；等端口也不 arm 定时器", async () => {
	const env = createEnv();
	env.initialTarget = targetOf(pet("main", 462, "web"), pet("hidden", 120, "none"));
	env.electronPath = void 0;
	env.port = 0;
	await env.boot();
	await env.fire(targetOf(pet("main", 462, "web")));
	await env.fire(targetWeb(), { force: true });
	assert.equal(env.resolveCalls, 0);
	assert.equal(env.downloadCalls, 0);
	assert.equal(env.instances.length, 0);
	assert.equal(env.clock.timers.size, 0);
});

test("端口重试：单个 500ms unref 定时器；只重查不捕获旧目标/旧 Electron 路径，构造时取最新状态", async () => {
	const env = createEnv();
	env.port = 0;
	env.electronPath = "E1";
	const tA1 = targetA();
	env.initialTarget = tA1;
	const ctl = await env.boot();
	assert.equal(env.clock.timers.size, 1);
	const timer = [...env.clock.timers.values()][0];
	assert.equal(timer.ms, 500);
	assert.equal(timer.unrefed, true);
	assert.equal(env.resolveCalls, 0, "端口未就绪不探测 Electron");
	assert.equal(env.instances.length, 0);
	env.electronPath = "E2";
	await env.fire(targetB(), { reason: "b" });
	await env.fire(targetC(), { reason: "c" });
	const tA2 = targetA();
	await env.fire(tA2, { reason: "a-again" });
	assert.equal(env.clock.timers.size, 1, "连续请求不得叠出第二个重试定时器");
	env.port = 3200;
	env.clock.tick(500);
	await flush();
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].target, tA2, "旧 A→B→新 A 必须取最新目标对象");
	assert.equal(env.instances[0].electronPath, "E2", "不得使用失效的旧 electronPath");
	assert.equal(env.instances[0].port, 3200);
	assert.equal(env.clock.timers.size, 0);
});

test("切到空目标取消端口定时器；迟到回调无副作用", async () => {
	const env = createEnv();
	env.port = 0;
	await env.boot();
	assert.equal(env.clock.timers.size, 1);
	const stale = [...env.clock.timers.values()][0];
	await env.fire(targetWeb(), { reason: "to-web" });
	assert.equal(env.clock.timers.size, 0);
	stale.fn();
	await flush();
	assert.equal(env.clock.timers.size, 0, "迟到回调不得重新 arm 定时器");
	assert.equal(env.instances.length, 0);
});

test("非 force 同目标：A 阶段默认 replace；B2 keep 需 allowSameTargetKeep+trayTrusted+非冷启动；force 必 replace 且消费后不残留", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	assert.equal(env.instances.length, 1);
	await env.fire(targetA(), { reason: "same" });
	assert.equal(env.instances.length, 2, "A 阶段缺字段/未确认等价 → 走原串行重启");
	assert.equal(env.instances[0].stopWaitCalls, 1);
	assert.equal(env.instances[0].instance.hasLiveChild(), false);
	assert.equal(env.liveCount(), 1, "任何时刻最多一只存活受管助手");
	env.flags = { allowSameTargetKeep: true, trayTrusted: true, coldStart: false };
	await env.fire(targetA(), { reason: "same" });
	assert.equal(env.instances.length, 2, "确认过的完全同值 keep 不重启");
	assert.equal(env.started.length, 2);
	env.flags = { allowSameTargetKeep: true, trayTrusted: false };
	await env.fire(targetA());
	assert.equal(env.instances.length, 3, "托盘状态不可信回冷路径");
	env.flags = { allowSameTargetKeep: true, trayTrusted: true, coldStart: true };
	await env.fire(targetA());
	assert.equal(env.instances.length, 4, "冷启动不得 keep");
	env.flags = { allowSameTargetKeep: true, trayTrusted: true, coldStart: false };
	await env.fire(targetA(), { force: true, reason: "force" });
	assert.equal(env.instances.length, 5, "force 必须 replace");
	await env.fire(targetA(), { reason: "after-force" });
	assert.equal(env.instances.length, 5, "强制标志消费后普通保存按 keep 处理");
	assert.equal(ctl.running(), true);
});

test("启动抛错：只撤本实例，不留悬空 owner，不误停下一只；下一次请求可重试", async () => {
	const env = createEnv();
	env.startThrows = true;
	const ctl = await env.boot();
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].startCalls, 1);
	assert.equal(ctl.running(), false);
	assert.ok(env.logs.some((l) => l.includes("桌面助手启动失败")));
	env.startThrows = false;
	await env.fire(targetB());
	assert.equal(env.instances.length, 2);
	assert.equal(env.instances[1].instance.hasLiveChild(), true);
	assert.equal(ctl.running(), true);
	assert.equal(ctl.isOwner(env.instances[0].instance), false);
	assert.equal(ctl.isOwner(env.instances[1].instance), true);
	assert.equal(env.instances[0].stopCalls + env.instances[0].stopWaitCalls, 0);
});

test("stopAndWait 屏障与 dirty 合并：旧进程未退净绝不 spawn；连续请求只起最后一只", async () => {
	const env = createEnv();
	env.autoStop = false;
	await env.boot();
	assert.equal(env.instances.length, 1);
	env.ctl.request(targetB(), { reason: "b" });
	await flush();
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].stopWaitCalls, 1);
	assert.equal(env.liveCount(), 0);
	env.ctl.request(targetC(), { reason: "c" });
	env.ctl.request(targetD(), { reason: "d" });
	await flush();
	assert.equal(env.instances.length, 1, "旧进程未退出前不得创建新进程");
	await env.release(env.instances[0]);
	assert.equal(env.instances.length, 2);
	assert.equal(env.instances[0].stopWaitCalls, 1, "同一次替换只等一次旧退出");
	assert.equal(env.instances[1].target.windows[0].size, 540, "运行中请求只保留最后的 desired");
	assert.equal(env.instances[1].startCalls, 1);
	assert.equal(env.liveCount(), 1);
	const types = env.events.map((e) => e.type);
	assert.ok(types.lastIndexOf("stopAndWait") < types.indexOf("create", 1), "先等旧退出，再构造新实例");
});

test("await 后重验：停旧期间改目标只取最新目标、改空目标不再启动、dispose 让在途失效", async () => {
	// 旧 A → B → 新 A（内容相同但 revision/对象不同）：不得拿旧 A 的完成事件当确认
	const env = createEnv();
	env.autoStop = false;
	await env.boot();
	assert.equal(env.ctl.isCurrent(1), true);
	const tA2 = targetA();
	env.ctl.request(targetB(), { reason: "b" });
	await flush();
	assert.equal(env.ctl.isCurrent(2), true);
	assert.equal(env.ctl.isCurrent(1), false);
	env.ctl.request(tA2, { reason: "a-again" });
	await flush();
	assert.equal(env.ctl.isCurrent(3), true);
	assert.equal(env.instances.length, 1);
	await env.release(env.instances[0]);
	assert.equal(env.instances.length, 2);
	assert.equal(env.instances[1].target, tA2, "必须为新 A 重新构造并启动");
	// 停旧期间切 web：停完不启动
	const env2 = createEnv();
	env2.autoStop = false;
	await env2.boot();
	env2.ctl.request(targetB(), { reason: "b" });
	await flush();
	env2.ctl.request(targetWeb(), { reason: "to-web" });
	await flush();
	await env2.release(env2.instances[0]);
	assert.equal(env2.instances.length, 1, "空目标不得再起第二只");
	assert.equal(env2.ctl.running(), false);
	assert.equal(env2.liveCount(), 0);
	// 停旧期间 dispose：释放旧进程后也不得启动
	const env3 = createEnv();
	env3.autoStop = false;
	await env3.boot();
	env3.ctl.request(targetB(), { reason: "b" });
	await flush();
	const stopped = env3.ctl.dispose("uninstall");
	await stopped;
	await env3.release(env3.instances[0]);
	assert.equal(env3.instances.length, 1);
	assert.equal(env3.ctl.running(), false);
	assert.equal(env3.ctl.isOwner(env3.instances[0].instance), false);
});

test("空目标必停：不建空 PETS 实例、不探测 Electron；切回桌面才按最新目标重建", async () => {
	const env = createEnv();
	env.autoStop = false;
	const ctl = await env.boot();
	assert.equal(env.instances.length, 1);
	const resolvesBefore = env.resolveCalls;
	env.electronPath = void 0;
	env.flags = { allowSameTargetKeep: true, trayTrusted: true, coldStart: false };
	ctl.request(targetWeb(), { force: true, reason: "pet-display-web" });
	await flush();
	assert.equal(env.instances.length, 1);
	await env.release(env.instances[0]);
	assert.equal(env.instances.length, 1, "空目标不得再 spawn（旧代码会用空 PETS 起第二只）");
	assert.equal(env.instances[0].instance.hasLiveChild(), false);
	assert.equal(ctl.running(), false);
	assert.equal(env.resolveCalls, resolvesBefore, "空目标不准备 Electron");
	assert.equal(env.downloadCalls, 0);
	env.electronPath = "C:/electron/electron.exe";
	await env.fire(targetA(), { reason: "back-to-desktop" });
	assert.equal(env.instances.length, 2);
	assert.equal(env.instances[1].target.windows[0].id, "main");
	assert.equal(ctl.running(), true);
});

test("逃生开关 / 无图形环境：不探测 Electron、不下载、不 spawn；一次性告警；恢复后能启动", async () => {
	const env = createEnv();
	env.electronPath = void 0;
	env.disabled = true;
	await env.boot();
	await env.fire(targetB());
	assert.equal(env.resolveCalls, 0);
	assert.equal(env.downloadCalls, 0);
	assert.equal(env.instances.length, 0);
	assert.equal(env.logs.filter((l) => l.includes("DSH_PET_NO_HELPER=1")).length, 1);
	env.disabled = false;
	env.graphical = false;
	await env.fire(targetB());
	await env.fire(targetC());
	assert.equal(env.resolveCalls, 0);
	assert.equal(env.downloadCalls, 0);
	assert.equal(env.instances.length, 0);
	assert.equal(env.logs.filter((l) => l.includes("未检测到图形显示环境")).length, 1);
	env.graphical = true;
	env.electronPath = "C:/electron/electron.exe";
	await env.fire(targetC());
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].target.windows[0].size, 520);
});

test("Electron 下载：同一时刻仅一个 promise；下载期间切 web 不取消不重下；完成后按最新目标构造并复用就绪路径", async () => {
	const env = createEnv();
	env.electronPath = void 0;
	const ctl = await env.boot();
	assert.equal(env.downloadCalls, 1);
	assert.equal(env.instances.length, 0);
	await flush();
	assert.equal(env.downloadCalls, 1, "同一次决定不得重复触发下载");
	await env.fire(targetWeb(), { reason: "to-web" });
	assert.equal(env.downloadCalls, 1);
	assert.equal(env.instances.length, 0);
	const tNew = targetB();
	await env.fire(tNew, { reason: "back" });
	assert.equal(env.downloadCalls, 1, "下载不因目标变化而二次启动");
	assert.equal(env.instances.length, 0);
	env.downloadGate.resolve("C:/downloaded/electron.exe");
	await flush();
	assert.equal(env.downloadCalls, 1);
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].target, tNew, "宠物/尺寸/地址取最新目标");
	assert.equal(env.instances[0].electronPath, "C:/downloaded/electron.exe");
	await env.fire(targetWeb(), { reason: "to-web-2" });
	assert.equal(ctl.running(), false);
	await env.fire(targetC(), { reason: "back-2" });
	assert.equal(env.downloadCalls, 1, "已就绪二进制应复用，不再下载");
	assert.equal(env.instances.length, 2);
	assert.equal(env.instances[1].electronPath, "C:/downloaded/electron.exe");
});

test("Electron 下载失败：记录一次 launch-error、不自动重试；下一次显式恢复可重试（null 不写 launchError）", async () => {
	const env = createEnv();
	env.electronPath = void 0;
	await env.boot();
	assert.equal(env.downloadCalls, 1);
	env.downloadGate.reject(new Error("net down"));
	await flush();
	assert.equal(env.launchErrors.length, 1);
	assert.equal(env.launchErrors[0].stage, "electron");
	assert.ok(env.launchErrors[0].message.includes("net down"));
	await flush();
	env.clock.tick(1000);
	await flush();
	assert.equal(env.downloadCalls, 1, "失败不得自动重试");
	assert.equal(env.instances.length, 0);
	await env.fire(targetB(), { reason: "retry" });
	assert.equal(env.downloadCalls, 2, "显式恢复能重试");
	env.downloadGate.resolve(null);
	await flush();
	assert.equal(env.launchErrors.length, 1, "下载返回 null 沿用 console 告警，不写 launchError");
	assert.ok(env.logs.some((l) => l.includes("Electron download failed")));
	await flush();
	env.clock.tick(1000);
	await flush();
	assert.equal(env.downloadCalls, 2, "null 失败后也不得自动重试");
	await env.fire(targetB(), { reason: "retry-2" });
	assert.equal(env.downloadCalls, 3);
	env.downloadGate.resolve("C:/ok/electron.exe");
	await flush();
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].electronPath, "C:/ok/electron.exe");
});

test("异常退出/退避：running 只认真实存活 child；同目标不抢旧实例退避，目标变化或彻底无退避才换新", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	const first = env.instances[0];
	assert.equal(ctl.running(), true);
	first.instance.child = null;
	first.instance.restartTimer = { unref() {} };
	assert.equal(ctl.running(), false, "退避无 child 不算真正活着");
	await env.fire(targetA(), { reason: "same-while-backoff" });
	assert.equal(env.instances.length, 1, "同目标交给旧实例自己的退避，不叠第二套");
	assert.equal(first.stopWaitCalls, 0);
	await env.fire(targetB(), { reason: "changed" });
	assert.equal(first.stopWaitCalls, 1);
	assert.equal(env.instances.length, 2);
	assert.equal(ctl.isOwner(first.instance), false);
	assert.equal(ctl.isOwner(env.instances[1].instance), true);
	const second = env.instances[1];
	second.instance.child = null;
	second.instance.restartTimer = null;
	assert.equal(ctl.running(), false, "熔断/无退避也不算活着");
	await env.fire(targetB(), { reason: "explicit-recover" });
	assert.equal(second.stopWaitCalls, 1);
	assert.equal(env.instances.length, 3);
	assert.equal(ctl.running(), true);
});

test("retiring 持有位：宽限后旧 child 仍活 → 保存返回、峰值 1、exit 后才按最新目标起新；旧 exit 重入无副作用", async () => {
	const env = createEnv();
	env.retireHold = true;
	const ctl = await env.boot();
	const first = env.instances[0];
	assert.equal(env.liveCount(), 1);
	assert.equal(typeof first.hooks.onExit, "function", "入口必须给实例注入 onExit 回调");
	await env.fire(targetB(), { reason: "b-while-old-stuck" });
	assert.equal(first.stopWaitCalls, 1, "旧实例只停止一次");
	assert.equal(first.instance.stopping, true);
	assert.equal(first.instance.retiring, true);
	assert.equal(first.instance.hasLiveChild(), true, "宽限后旧 child 仍真实存活");
	assert.equal(env.instances.length, 1, "旧进程未退净绝不 spawn 新实例");
	assert.equal(ctl.running(), false, "owner 已让位，running 只认真实持有的新实例");
	await env.fire(targetC(), { reason: "c-still-holding", force: true });
	await env.fire(targetD(), { reason: "d-still-holding" });
	assert.equal(env.instances.length, 1, "持有期间再保存/强制重载也不得再起新实例");
	assert.equal(first.stopWaitCalls, 1, "同一个旧实例不重复 stopAndWait（不叠第二套停杀）");
	assert.equal(env.liveCount(), 1, "任何时刻最多一只真实存活的受管助手");
	first.holdExit();
	assert.equal(first.instance.retiring, false);
	assert.equal(first.instance.hasLiveChild(), false);
	await flush();
	assert.equal(env.instances.length, 2, "旧退出后只起一只新实例");
	assert.equal(env.instances[1].target.windows[0].size, 540, "只拉最新目标 D");
	assert.equal(env.liveCount(), 1);
	assert.equal(env.peakLive, 1, "全程峰值 1");
	assert.equal(ctl.running(), true);
	// 旧 exit 重入 / 迟到回调：不得影响新实例。
	first.holdExit();
	first.hooks.onExit();
	await flush();
	assert.equal(env.instances.length, 2, "旧 exit 重入不得再起实例");
	assert.equal(ctl.running(), true);
	assert.equal(env.instances[1].instance.hasLiveChild(), true);
	assert.equal(env.liveCount(), 1);
});

test("dispose：幂等、只停当前持有实例、撤定时器、让下载/请求在途失效", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	const firstRec = env.instances[0];
	const first = firstRec.instance;
	await ctl.dispose("dsh-host-stop");
	await ctl.dispose("again");
	assert.equal(firstRec.stopCalls, 1);
	assert.equal(firstRec.stopWaitCalls, 0);
	assert.equal(ctl.running(), false);
	assert.equal(ctl.isOwner(first), false);
	assert.equal(ctl.isCurrent(1), false);
	await ctl.request(targetB());
	await ctl.request(targetWeb());
	ctl.markReady();
	await flush();
	assert.equal(env.instances.length, 1);
	assert.equal(env.clock.timers.size, 0);
	// 端口等待中释放
	const env2 = createEnv();
	env2.port = 0;
	const ctl2 = await env2.boot();
	assert.equal(env2.clock.timers.size, 1);
	env2.port = 3000;
	await ctl2.dispose();
	await flush();
	assert.equal(env2.clock.timers.size, 0);
	env2.clock.tick(1000);
	await flush();
	assert.equal(env2.instances.length, 0);
	// 下载在途释放：迟到成功不得开机、不写错误
	const env3 = createEnv();
	env3.electronPath = void 0;
	const ctl3 = await env3.boot();
	assert.equal(env3.downloadCalls, 1);
	const resolvesBefore = env3.resolveCalls;
	await ctl3.dispose();
	await flush();
	env3.downloadGate.resolve("C:/late/electron.exe");
	await flush();
	assert.equal(env3.instances.length, 0);
	assert.equal(env3.launchErrors.length, 0);
	assert.equal(env3.resolveCalls, resolvesBefore);
});

test("flags 透传：menu 变化且 allowMenuRefresh+trayTrusted+非冷启动 → refreshDisplay 不重启，并更新 applied", async () => {
	const env = createEnv();
	const ctl = await env.boot();
	env.flags = { allowMenuRefresh: true, trayTrusted: true, coldStart: false };
	const both = targetOf(pet("main", 462, "both", { whisperPrompt: "晚安" }));
	await env.fire(both, { reason: "display-both" });
	assert.equal(env.refreshCalls.length, 1);
	assert.deepEqual(env.refreshCalls[0].menu, both.menu);
	assert.equal(env.instances.length, 1);
	assert.equal(env.instances[0].instance.hasLiveChild(), true);
	const desk = targetA();
	await env.fire(desk, { reason: "display-desktop" });
	assert.equal(env.refreshCalls.length, 2, "applied 已更新为 both，再切回 desktop 仍是 refreshDisplay");
	assert.equal(env.instances.length, 1);
	env.flags = { allowMenuRefresh: true, trayTrusted: false };
	await env.fire(both, { reason: "untrusted-tray" });
	assert.equal(env.instances.length, 2, "托盘不可信 → 冷路径 replace");
	assert.equal(ctl.running(), true);
});

test("首次异步读回晚于用户切换时只采用最新目标", async () => {
	const env = createEnv();
	const gate = Promise.withResolvers();
	env.deps.readTarget = () => gate.promise;
	const ctl = createDesktopController(env.deps);
	const init = ctl.initialize();
	await ctl.request(targetB());
	gate.resolve(targetA());
	await init;
	ctl.markReady();
	await flush();
	assert.deepEqual(env.instances.map(x => x.target.windows), [targetB().windows]);
	await ctl.dispose();
});

function startWorker() {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pet-ctl-"));
	const child = fork(path.join(__dirname, "_fixtures", "desktop-fake-worker.cjs"), [], {
		env: { ...process.env, DSH_HOME: home, DSH_PET_NO_HELPER: undefined },
		stdio: ["ignore", "pipe", "pipe", "ipc"]
	});
	let stderr = "";
	child.stderr.on("data", (d) => { stderr += String(d); });
	let nextId = 1;
	const pending = new Map();
	const ready = Promise.withResolvers();
	child.on("message", (msg) => {
		if (!msg || typeof msg !== "object") return;
		if (msg.phase === "ready") { ready.resolve(msg); return; }
		const waiter = pending.get(msg.id);
		if (waiter) { pending.delete(msg.id); waiter.resolve(msg); }
	});
	child.once("error", ready.reject);
	child.on("exit", (code, signal) => {
		ready.reject(new Error("worker exited before ready: " + stderr.slice(-800)));
		for (const waiter of pending.values()) waiter.reject(new Error(`worker exited code=${code} signal=${signal} stderr=${stderr.slice(-800)}`));
		pending.clear();
	});
	const call = (msg, timeoutMs = 15000) => new Promise((resolve, reject) => {
		const id = nextId++;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(new Error(`worker request timeout ${msg.type}/${msg.path || ""} stderr=${stderr.slice(-800)}`));
		}, timeoutMs);
		pending.set(id, {
			resolve: (value) => { clearTimeout(timer); resolve(value); },
			reject: (error) => { clearTimeout(timer); reject(error); }
		});
		child.send({ ...msg, id });
	});
	const stop = async () => {
		try { child.kill(); } catch {}
		await new Promise((resolve) => {
			if (child.exitCode !== null) return resolve();
			child.once("exit", resolve);
			setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 3000).unref?.();
		});
		try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
	};
	return { ready: ready.promise, call, stop, getStderr: () => stderr };
}

test("实际 apply 接线：初启按目标 PETS 启动；切 web 只停不重建空 PETS；切回桌面按最新目标重启；通知计数每次 +1", async () => {
	const worker = startWorker();
	try {
		let timeout;
		const boot = await Promise.race([
			worker.ready,
			new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("worker ready timeout " + worker.getStderr().slice(-600))), 15000); })
		]).finally(() => clearTimeout(timeout));
		assert.equal(boot.fake.instances.length, 1, "真实入口应起一只助手");
		assert.equal(boot.fake.instances[0].live, true);
		assert.deepEqual(JSON.parse(boot.fake.instances[0].env.DSH_PET_PETS), [{ id: "main", size: 462 }]);
		assert.equal(typeof boot.fake.instances[0].env.DSH_PET_CONFIG_URL, "string");
		assert.equal(typeof boot.fake.instances[0].env.DSH_PET_SITE_URL, "string");
		const n0 = boot.fake.notifyCount;
		const web = await worker.call({ type: "http", method: "POST", path: "pet-display", body: { id: "main", display: "web" }, settleMs: 120 });
		assert.equal(web.status, 200, web.text || JSON.stringify(web.json));
		assert.equal(web.fake.instances.length, 1, "切 web 后不得用空 PETS 再起第二只（旧入口的缺陷）");
		assert.equal(web.fake.instances[0].live, false);
		assert.equal(web.fake.notifyCount - n0, 1, "一次真实提交只写一次 config 通知");
		const n1 = web.fake.notifyCount;
		const back = await worker.call({ type: "http", method: "POST", path: "pet-display", body: { id: "main", display: "desktop" }, settleMs: 120 });
		assert.equal(back.status, 200, back.text || JSON.stringify(back.json));
		assert.equal(back.fake.instances.length, 2, "切回桌面应重新拉起一只");
		assert.equal(back.fake.instances[1].live, true);
		assert.deepEqual(JSON.parse(back.fake.instances[1].env.DSH_PET_PETS), [{ id: "main", size: 462 }]);
		assert.equal(back.fake.notifyCount - n1, 1);
		assert.equal(back.fake.instances.filter((i) => i.live).length, 1);
	} finally {
		await worker.stop();
	}
});

(async () => {
	let pass = 0;
	let fail = 0;
	try {
		await load();
	} catch (error) {
		fail += 1;
		console.error("✗ 加载协调器失败：" + (error?.stack || error));
	}
	if (createDesktopController) for (const { name, fn } of tests) {
		try {
			await fn();
			pass += 1;
		} catch (error) {
			fail += 1;
			console.error("✗ " + name + "\n  " + String(error?.stack || error).split("\n").slice(0, 12).join("\n  "));
		}
	}
	require("./_done.cjs")(pass, fail);
})();
