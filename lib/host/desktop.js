import { spawn } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAT, diag, electronBinaryUsable } from "./diagnostics.js";
import { dshHomeDir } from "./storage.js";

//#region src/host/helper-process.ts
const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, "../..");
const defaultHelperMain = resolve(packageRoot, "runtime", "electron-helper", "main.js");
const BRIDGE_PREFIX = "dsh-columbina-pet-bridge:";
function resolveElectronPath(candidates = []) {
	const seen = new Set();
	const list = [];
	const push = (value) => {
		if (!value || seen.has(value)) return;
		seen.add(value);
		list.push(value);
	};
	for (const value of candidates) push(value);
	if (process.env.DSH_PET_ELECTRON_PATH) push(process.env.DSH_PET_ELECTRON_PATH);
	if (process.env.DSH_ELECTRON_PATH) push(process.env.DSH_ELECTRON_PATH);
	try {
		const resolved = require("electron");
		if (typeof resolved === "string" && resolved) push(resolved);
	} catch {}
	push(defaultElectronExe());
	return list.find((value) => electronBinaryUsable(value));
}
function hasGraphicalDisplay() {
	if (process.platform !== "linux") return true;
	if (process.env.DSH_PET_DESKTOP_FORCE === "1") return true;
	return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}
/** $DSH_HOME/electron 落地目录下，可执行文件的相对路径（按平台） */
const ELECTRON_REL = PLAT === "win32" ? "electron.exe" : PLAT === "darwin" ? join("Electron.app", "Contents", "MacOS", "Electron") : "electron";
function electronLandingDir() {
	return join(dshHomeDir(), "electron");
}
function defaultElectronExe() {
	return join(electronLandingDir(), ELECTRON_REL);
}
/** 把启动失败写进 `$DSH_HOME/columbina-pet/launch-error.json`（失败也只是诊断信息，不抛） */
function writeLaunchError(payload) {
	try {
		const dir = join(dshHomeDir(), "columbina-pet");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "launch-error.json"), JSON.stringify({ at: new Date().toISOString(), ...payload }, null, 2) + "\n", "utf8");
	} catch {}
}
/**
 * 幂等的 Electron 准备：
 *   - 二进制可用 → 直接返回，不联网、不动目录（ENOENT 不触发重装）；
 *   - 文件在但不可用（半截/空壳）→ 只删那个文件，再解压覆盖（不碰同目录其它文件，避免误删共享的 Electron）；
 *   - 失败最多重试 2 次，并把原因写进 launch-error.json。
 */
async function ensureElectronDownload(options = {}) {
	const exe = defaultElectronExe();
	if (electronBinaryUsable(exe)) return exe;
	for (let attempt = 1; attempt <= 2; attempt++) {
		if (existsSync(exe) && !electronBinaryUsable(exe)) {
			try {
				unlinkSync(exe);
				console.warn("[dsh-pet] 发现不可用的 Electron 可执行文件，已删除后重下");
			} catch {}
		}
		const found = await ensureElectronDownloadOnce(options).catch((error) => {
			console.warn(`[dsh-pet] Electron 准备第 ${attempt} 次失败：${error instanceof Error ? error.message : String(error)}`);
			return void 0;
		});
		if (found && electronBinaryUsable(found)) return found;
		writeLaunchError({ stage: "electron-download", attempt, expected: exe });
	}
	return void 0;
}
async function ensureElectronDownloadOnce(options = {}) {
	const version = options.version || process.env.DSH_PET_ELECTRON_VERSION || "43.3.0";
	const mirror = options.mirror || process.env.DSH_PET_ELECTRON_MIRROR || "https://npmmirror.com/mirrors/electron/";
	const timeoutMs = options.timeoutMs ?? 10 * 60 * 1e3;
	const targetDir = electronLandingDir();
	const exe = defaultElectronExe();
	if (electronBinaryUsable(exe)) return exe;
	const log = (message) => console.log(`[dsh-pet] ${message}`);
	const warn = (message) => console.warn(`[dsh-pet] ${message}`);
	const startedAt = Date.now();
	log(`Electron not found, downloading v${version} (${PLAT}-${process.arch}) ...`);
	try {
		mkdirSync(targetDir, { recursive: true });
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error(`Electron download timed out after ${timeoutMs}ms`)), timeoutMs);
		timer.unref?.();
		let nextLogAt = Date.now() + 3e3;
		try {
			const { downloadArtifact } = await import("@electron/get");
			const zipPath = await downloadArtifact({
				version: `v${version}`,
				artifactName: "electron",
				mirrorOptions: { mirror: mirror.replace(/\/$/, "") + "/" },
				downloadOptions: {
					signal: controller.signal,
					quiet: true,
					getProgressCallback: async (progress) => {
						const now = Date.now();
						if (!progress.total || now < nextLogAt) return;
						nextLogAt = now + 3e3;
						log(`downloading ${(progress.transferred / 1024 / 1024).toFixed(1)}MB / ${(progress.total / 1024 / 1024).toFixed(1)}MB`);
					}
				}
			});
			const seconds = ((Date.now() - startedAt) / 1e3).toFixed(1);
			log(`download complete (${seconds}s), extracting to ${targetDir} ...`);
			const { default: extract } = await import("@electron-internal/extract-zip");
			await extract(zipPath, { dir: targetDir });
			if (!existsSync(exe)) throw new Error(`Electron zip extracted, but ${ELECTRON_REL} not found`);
			const readySeconds = ((Date.now() - startedAt) / 1e3).toFixed(1);
			log(`ready in ${readySeconds}s: ${exe}`);
			return exe;
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		warn(`ensure failed: ${error instanceof Error ? error.message : String(error)}`);
		warn("desktop pet unavailable. Set DSH_PET_ELECTRON_PATH to an existing Electron, or retry later.");
		return void 0;
	}
}
function defaultLaunch(options = {}) {
	const electronPath = resolveElectronPath([options.electronPath]);
	if (!electronPath) throw new Error("dsh-columbina-pet: cannot resolve Electron executable. Set DSH_PET_ELECTRON_PATH or install electron.");
	const helperPath = options.helperPath || defaultHelperMain;
	return {
		command: electronPath,
		args: [helperPath]
	};
}
const HELPER_STOP_TIMEOUT_MS = 3e3;
const HELPER_STOP_GRACE_MS = 1e3;
/** 真实退出判定：无 pid（spawn error 不保证再有 exit）或 exitCode/signalCode 已落才算退出；close 不算 */
function childHasExited(child) {
	if (!child) return true;
	if (child.pid === void 0) return true;
	if (child.exitCode !== null && child.exitCode !== void 0) return true;
	if (child.signalCode !== null && child.signalCode !== void 0) return true;
	return false;
}
function helperSpawnEnv(hostPid, extra) {
	const env = {
		...process.env,
		DSH_PET_HOST_PID: String(hostPid),
		...extra
	};
	delete env.ELECTRON_RUN_AS_NODE;
	return env;
}
/** B3 v1 desktop-ready 结构校验；语义（与目标窗口/托盘一致）由 controller 对照当前目标完成。 */
function normalizeDesktopReady(message) {
	if (!message || message.version !== 1 || !Number.isInteger(message.seq) || message.seq < 0) return null;
	if (!Array.isArray(message.windows) || !Array.isArray(message.tray)) return null;
	const windows = [];
	for (const w of message.windows) {
		if (!w || typeof w.id !== "string" || !w.id || typeof w.petId !== "string" || !w.petId) return null;
		if (!Number.isInteger(w.width) || w.width <= 0 || !Number.isInteger(w.height) || w.height <= 0) return null;
		if (!Number.isFinite(w.size) || w.size <= 0) return null;
		windows.push({ id: w.id, petId: w.petId, size: w.size, width: w.width, height: w.height });
	}
	const tray = [];
	for (const t of message.tray) {
		if (!t || typeof t.id !== "string" || !t.id || typeof t.name !== "string" || typeof t.display !== "string") return null;
		tray.push({ id: t.id, name: t.name, display: t.display });
	}
	return { version: 1, seq: message.seq, windows, tray };
}
var HelperProcess = class {
	constructor(options = {}, logger = console) {
		this.options = options;
		this.logger = logger;
		this.child = void 0;
		this.stopping = false;
		this.retiring = false;
		this.retiringChild = void 0;
		this.stopPromise = void 0;
		this.restartTimer = void 0;
		this.restartFailures = 0;
		this.lastStartAt = 0;
		this.stdoutBuffer = "";
		// B5：每个 child 单独持有协议资格；ticket 递增，迟到消息/确认永远不能跨 child 生效。
		this.desktop = void 0;
		this.nextDesktopTicket = 0;
	}
	beginDesktopSession(child) {
		const ticket = ++this.nextDesktopTicket;
		const state = {
			ticket,
			child,
			ready: false,
			confirmed: false,
			info: null,
			nextSeq: 0,
			pending: null,
			timer: null,
			invalidated: false
		};
		this.desktop = state;
		return state;
	}
	/** 撤销当前 child 的桌面协议资格。只认创建该 session 的 child；旧 child 迟到消息不触碰新状态。 */
	invalidateDesktopChild(child, reason, options = {}) {
		const state = this.desktop;
		if (!state || state.child !== child) return false;
		const pending = state.pending;
		const hadPending = Boolean(pending);
		const wasUsable = state.ready || state.confirmed || hadPending;
		state.ready = false;
		state.confirmed = false;
		state.pending = null;
		state.child = null;
		state.invalidated = true;
		if (state.timer) {
			try { (this.options.clearTimer || clearTimeout)(state.timer); } catch {}
			state.timer = null;
		}
		if (pending) {
			pending.resolve({
				ok: false,
				seq: pending.seq,
				reason: options.pendingReason ?? reason,
				...(options.detail !== undefined ? { detail: options.detail } : {})
			});
		}
		// 有 pending 时调用方会从 promise 结果处理失败；无 pending 的资格丧失（未知消息/断开/退出）才通知 hook。
		// 启动替换/正常停机/已经撤销过都不再触发协调，避免恢复叠加。
		if (!hadPending && wasUsable && options.notify !== false && !options.silentNotify) {
			try { this.options.onDesktopInvalidated?.(reason, state.ticket); } catch {}
		}
		return true;
	}
	getDesktopState() {
		const state = this.desktop;
		if (!state) return null;
		return {
			ready: state.ready,
			confirmed: state.confirmed,
			ticket: state.ticket,
			info: state.info,
			nextSeq: state.nextSeq,
			pendingSeq: state.pending ? state.pending.seq : null
		};
	}
	/** 发送显示更新：发送回调成功与应用确认分开；同一 child 仅一个在途 seq，失败/不确定即撤销资格。 */
	sendDisplayUpdate(pets) {
		const state = this.desktop;
		const child = state?.child;
		if (!state || !child || !state.ready || state.invalidated || state.pending || this.stopping || this.retiring) {
			const reason = state?.pending ? "busy" : "not-ready";
			const failed = { ok: false, seq: -1, reason };
			return { accepted: false, seq: -1, reason, sent: Promise.resolve(failed), promise: Promise.resolve(failed) };
		}
		if (!Array.isArray(pets) || pets.some((p) => !p || typeof p.id !== "string" || typeof p.display !== "string")) {
			const failed = { ok: false, seq: -1, reason: "bad-pets" };
			return { accepted: false, seq: -1, reason: "bad-pets", sent: Promise.resolve(failed), promise: Promise.resolve(failed) };
		}
		const seq = state.nextSeq++;
		let resolvePending;
		const promise = new Promise((resolve) => { resolvePending = resolve; });
		let resolveSent;
		const sent = new Promise((resolve) => { resolveSent = resolve; });
		const pending = { seq, resolve: resolvePending, sentResolve: resolveSent, sentSettled: false };
		state.pending = pending;
		const setTimer = this.options.setTimer || ((fn, ms) => {
			const timer = setTimeout(fn, ms);
			timer.unref?.();
			return timer;
		});
		const timeoutMs = Number.isFinite(this.options.displayAckTimeoutMs) && this.options.displayAckTimeoutMs > 0
			? this.options.displayAckTimeoutMs
			: 2e3;
		state.timer = setTimer(() => {
			if (this.desktop !== state || state.pending !== pending) return;
			state.timer = null;
			this.invalidateDesktopChild(child, "apply-timeout", { pendingReason: "apply-timeout" });
		}, timeoutMs);
		state.timer?.unref?.();
		const finishSent = (value) => {
			if (pending.sentSettled) return;
			pending.sentSettled = true;
			resolveSent(value);
		};
		const message = {
			type: "desktop-display",
			version: 1,
			seq,
			pets: pets.map((p) => ({ id: p.id, display: p.display }))
		};
		try {
			const queued = child.send(message, (error) => {
				if (error) {
					finishSent({ ok: false, seq, reason: "send-callback-error" });
					if (this.desktop === state) {
						this.invalidateDesktopChild(child, "send-callback-error", { pendingReason: "send-callback-error" });
					}
					return;
				}
				// send 回调成功只代表已交给 IPC；不得在这里置 confirmed。返回 false 只表示背压，绝不重发。
				finishSent({ ok: true, seq, reason: null });
			});
			if (queued === false) {
				// Node 的 send 返回 false 表示内核队列积压，不代表拒绝；等待真实 desktop-applied（或超时）。
				diag(this.logger, "debug", "[dsh-pet desktop helper] desktop-display queued under backpressure");
			}
		} catch (error) {
			finishSent({ ok: false, seq, reason: "send-threw" });
			if (this.desktop === state) {
				this.invalidateDesktopChild(child, "send-threw", { pendingReason: "send-threw" });
			}
		}
		return { accepted: true, seq, reason: null, sent, promise };
	}
	/** 立即取消待确认更新，不等 2 秒超时；返回的 pending promise 会以 cancelled 结束。 */
	cancelDisplayUpdate(reason = "cancelled") {
		const state = this.desktop;
		if (!state || !state.child) return { accepted: false, reason: "no-child" };
		const hadPending = Boolean(state.pending);
		this.invalidateDesktopChild(state.child, "cancelled", {
			pendingReason: "cancelled",
			detail: reason,
			notify: false
		});
		return { accepted: hadPending, reason: hadPending ? "cancelled" : "no-pending", detail: reason };
	}
	onChildMessage(child, message) {
		const state = this.desktop;
		if (!state || state.child !== child) return;
		if (this.child !== child || this.stopping || this.retiring) return;
		if (!message || typeof message !== "object" || Array.isArray(message)) {
			// 损坏到连对象都不是的消息无法证明当前 child 仍可信：直接撤销资格，交给 controller。
			this.invalidateDesktopChild(child, "bad-message");
			return;
		}
		if (message.type === "desktop-ready") {
			if (state.ready || state.confirmed || state.pending) {
				// 同 child 重发 ready 视作协议异常，撤销资格，不沿用旧标记。
				this.invalidateDesktopChild(child, "duplicate-ready");
				return;
			}
			const info = normalizeDesktopReady(message);
			if (!info) {
				this.invalidateDesktopChild(child, "bad-desktop-ready");
				return;
			}
			state.ready = true;
			state.confirmed = false;
			state.info = info;
			state.nextSeq = info.seq;
			try {
				this.options.onDesktopReady?.(info, state.ticket);
			} catch (error) {
				if (this.desktop === state && state.child === child) {
					this.invalidateDesktopChild(child, "ready-callback-error", { pendingReason: "ready-callback-error" });
				}
			}
			return;
		}
		if (message.type === "desktop-applied") {
			const pending = state.pending;
			if (message.version !== 1 || !Number.isInteger(message.seq) || typeof message.ok !== "boolean") {
				this.invalidateDesktopChild(child, "bad-desktop-applied", { pendingReason: "bad-desktop-applied" });
				return;
			}
			if (!pending || message.seq !== pending.seq) {
				// 旧 seq / 错 seq / 无在途的迟到确认：无影响，不自动重发，由现有超时收口。
				return;
			}
			const seq = pending.seq;
			if (message.ok) {
				const st = this.desktop;
				if (!st || st.child !== child || st.pending !== pending) return;
				st.pending = null;
				if (st.timer) {
					try { (this.options.clearTimer || clearTimeout)(st.timer); } catch {}
					st.timer = null;
				}
				st.confirmed = true;
				pending.resolve({ ok: true, seq, reason: null });
				return;
			}
			const reason = typeof message.reason === "string" && message.reason ? message.reason : "apply-rejected";
			this.invalidateDesktopChild(child, reason, { pendingReason: reason });
			return;
		}
		if (message.type === "display-change") {
			if (message.version !== 1 || typeof message.id !== "string" || typeof message.display !== "string") {
				this.invalidateDesktopChild(child, "bad-display-change");
				return;
			}
			try { this.options.onDisplayChange?.(message, state.ticket); }
			catch { this.invalidateDesktopChild(child, "display-change-callback-error"); }
			return;
		}
		if (message.type === "display-resync-failed") {
			if (message.version !== 1 || typeof message.id !== "string" || typeof message.display !== "string") {
				this.invalidateDesktopChild(child, "bad-display-resync-failed");
				return;
			}
			try { this.options.onDisplayResyncFailed?.(message, state.ticket); }
			catch { this.invalidateDesktopChild(child, "resync-callback-error"); }
			return;
		}
		// 未知类型/损坏消息：宿主无法证明状态一致，撤销当前 child 资格，由 controller 串行替换。
		this.invalidateDesktopChild(child, "unknown-message");
	}
	/** 只读：当前 child 是否真实存活（无 pid 的 spawn error、已落 exitCode/signalCode 都不算） */
	hasLiveChild() {
		return Boolean(this.child) && !childHasExited(this.child);
	}
	clearRestartTimer() {
		if (this.restartTimer) clearTimeout(this.restartTimer);
		this.restartTimer = void 0;
	}
	releaseRetiring(child) {
		if (this.retiringChild !== child) return;
		this.retiringChild = void 0;
		this.retiring = false;
	}
	start() {
		if (this.child || this.stopping || this.retiring) return this.child;
		this.lastStartAt = Date.now();
		const helperPath = this.options.helperPath || defaultHelperMain;
		const launch = this.options.command ? {
			command: this.options.command,
			args: this.options.args || [helperPath]
		} : defaultLaunch(this.options);
		const command = launch.command;
		const args = this.options.args || launch.args;
		const cwd = this.options.cwd || dshHomeDir();
		mkdirSync(cwd, { recursive: true });
		const child = spawn(command, args, {
			cwd,
			env: helperSpawnEnv(process.pid, this.options.env),
			// 独立控制通道只传退出和回调失败通知。素材、正文仍走原桥接。
			stdio: ["pipe", "pipe", "pipe", "ipc"],
			windowsHide: true
		});
		return this.adoptChild(child, command);
	}
	/** 接管 child 的事件（真实 spawn 与测试假 child 共用；只按身份回调当前 child）。 */
	adoptChild(child, command) {
		this.child = child;
		this.stdoutBuffer = "";
		this.beginDesktopSession(child);
		child.on("message", (message) => this.onChildMessage(child, message));
		child.once("disconnect", () => {
			const wasCurrent = this.desktop?.child === child;
			this.invalidateDesktopChild(child, "disconnected", { pendingReason: "disconnected" });
			// IPC 已断的 child 不再具备协议能力；结束它，让既有 exit → 退避重启接管，
			// 而不是让 controller 另起一套安全替换。
			if (wasCurrent && this.child === child && !this.stopping && !this.retiring && !childHasExited(child)) {
				try { child.kill(); } catch {}
			}
		});
		child.once("error", (error) => {
			diag(this.logger, "error", `dsh-pet desktop helper failed to start: ${error.message}`);
			// 起不来的原因（不可执行 / 被沙箱拦 / 路径失效）落盘一份：下次不必重新取证
			writeLaunchError({
				stage: "helper-spawn",
				command,
				message: error.message
			});
			if (child.pid === void 0 && this.child === child) {
				this.invalidateDesktopChild(child, "exited", { pendingReason: "exited", notify: false });
				this.child = void 0;
				this.stdoutBuffer = "";
				this.releaseRetiring(child);
				this.options.onExit?.();
				this.scheduleRestart();
			}
		});
		child.once("exit", (code, signal) => {
			this.releaseRetiring(child);
			if (this.child !== child) return;
			this.invalidateDesktopChild(child, "exited", { pendingReason: "exited", notify: false });
			this.child = void 0;
			this.stdoutBuffer = "";
			this.options.onExit?.();
			if (!this.stopping && !this.retiring) {
				diag(this.logger, "warn", `dsh-pet desktop helper exited (code=${String(code)}, signal=${String(signal)}); restarting`);
				this.scheduleRestart();
			}
		});
		child.stdout.on("data", (chunk) => {
			if (this.child === child && !this.stopping && !this.retiring) this.onStdoutChunk(String(chunk));
		});
		child.stderr.on("data", (chunk) => {
			const line = String(chunk).trim();
			if (line) diag(this.logger, "warn", `[dsh-pet desktop helper] ${line}`);
		});
		child.stdin?.on("error", () => {});
		return child;
	}
	/** stdout 按行缓冲：`dsh-columbina-pet-bridge:` 前缀整行 = 协议请求，其余 = 日志行 */
	onStdoutChunk(chunk) {
		this.stdoutBuffer += chunk;
		let nl;
		while ((nl = this.stdoutBuffer.indexOf("\n")) >= 0) {
			const line = this.stdoutBuffer.slice(0, nl);
			this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
			const trimmed = line.trim();
			if (!trimmed) continue;
			if (trimmed.startsWith(BRIDGE_PREFIX)) {
				this.handleBridgeLine(trimmed);
				continue;
			}
			diag(this.logger, "debug", `[dsh-pet desktop helper] ${trimmed}`);
		}
	}
	/** 处理一条协议请求：交给宿主 bridgeHandler，结果按 id POST 回 main.js 的回调服务器
	*  （cb 由请求行携带；不走 stdin —— Electron 主进程收不到 piped stdin） */
	async handleBridgeLine(line) {
		const child = this.child;
		if (!child?.stdin || !this.options.bridgeHandler) return;
		let req;
		try {
			req = JSON.parse(line.slice(BRIDGE_PREFIX.length));
		} catch {
			diag(this.logger, "warn", "[dsh-pet desktop helper] bridge 协议行非法，已忽略");
			return;
		}
		if (typeof req.id !== "number") return;
		let resp;
		try {
			resp = await this.options.bridgeHandler(req);
		} catch (e) {
			resp = {
				id: req.id,
				status: 500,
				contentType: "application/json; charset=utf-8",
				body: JSON.stringify({ error: `bridge handler error: ${e instanceof Error ? e.message : String(e)}` })
			};
		}
		// 重启后新窗口的请求编号从头开始，不把旧请求的结果交给新进程。
		if (this.child === child && !this.stopping && !this.retiring) await this.sendBridgeResponse(req, resp, child);
	}
	/** 把应答发回 main.js：优先 POST 到请求行携带的 cb（本地回调服务器）；无 cb 时回写 stdin（低版本兼容） */
	async sendBridgeResponse(req, resp, child) {
		const cb = typeof req.cb === "string" && /^https?:[/][/]/.test(req.cb) ? req.cb : "";
		if (cb) {
			let failure;
			try {
				const result = await fetch(cb, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(resp),
					// 只限制本地回送，不计入生成、下载等业务耗时。
					signal: AbortSignal.timeout(5000),
					redirect: "error"
				});
				await result.body?.cancel();
				if (result.ok) return;
				failure = "HTTP " + result.status;
			} catch (error) {
				failure = error?.name === "TimeoutError" ? "timeout" : "transport";
			}
			if (this.child !== child || this.stopping || this.retiring) return;
			diag(this.logger, "warn", `[dsh-pet desktop helper] bridge response failed (${failure})`);
			// 请求可能已生效，只通知原请求失败，绝不重发业务操作。
			if (child.connected) child.send({ type: "bridge-failed", id: req.id }, () => {});
			return;
		}
		if (!child?.stdin || child.stdin.destroyed) return;
		try {
			child.stdin.write(BRIDGE_PREFIX + JSON.stringify(resp) + "\n");
		} catch {}
	}
	/** 宿主卸载不等退出，配置重启则必须等待旧助手退出（issue #64）。 */
	stop(reason = "plugin-disposed") {
		void this.stopAndWait(reason);
	}
	/** Windows 上 kill 会跳过 before-quit。先让 Electron 清理托盘，卡住再强制结束。 */
	stopAndWait(reason = "plugin-disposed", timeoutMs = HELPER_STOP_TIMEOUT_MS) {
		this.stopping = true;
		this.clearRestartTimer();
		if (this.desktop?.child) {
			this.invalidateDesktopChild(this.desktop.child, "stopped", { pendingReason: "stopped", notify: false });
		}
		// 已有退出中的实例复用同一个停止任务，不重复发 quit/kill。
		if (this.stopPromise) return this.stopPromise;
		const child = this.child;
		if (!child) return Promise.resolve();
		diag(this.logger, "debug", `dsh-pet desktop helper stopping (${reason})`);
		this.retiring = true;
		this.retiringChild = child;
		this.stopPromise = this.runStop(child, reason, timeoutMs);
		return this.stopPromise;
	}
	async runStop(child, reason, timeoutMs) {
		// 无 pid 的 spawn error 等不到 exit：交给 waitForChildExit 的 error/立即退出分支，不在这里 kill。
		if (child.pid !== void 0 && !childHasExited(child)) {
			if (child.connected) {
				try {
					child.send({ type: "quit" }, (err) => {
						if (err && this.child === child && !childHasExited(child)) {
							try {
								child.kill();
							} catch {}
						}
					});
				} catch {
					if (this.child === child && !childHasExited(child)) {
						try {
							child.kill();
						} catch {}
					}
				}
			} else {
				try {
					child.kill();
				} catch {}
			}
		}
		await waitForChildExit(child, timeoutMs, () => {
			if (this.child !== child) return;
			diag(this.logger, "warn", `dsh-pet desktop helper 未在 ${timeoutMs}ms 内退出，升级 SIGKILL（${reason}）`);
			try {
				child.kill("SIGKILL");
			} catch {}
		});
		// 等待预算（超时 + 宽限）结束后再查真实退出：仍活就留在 retiring，阻止新建，等 exit 回调按身份释放。
		if (this.child === child && !childHasExited(child)) {
			diag(this.logger, "warn", `dsh-pet desktop helper 在等待预算用完后仍未退出，保持 retiring（${reason}）`);
		}
	}
	scheduleRestart() {
		if (this.restartTimer || this.stopping) return;
		if (helperRunIsStable(Date.now() - this.lastStartAt)) this.restartFailures = 0;
		else this.restartFailures += 1;
		if (shouldCircuitBreak(this.restartFailures, this.resolveMaxFailures())) {
			diag(this.logger, "error", `dsh-pet desktop helper crashed ${this.restartFailures} consecutive times; circuit breaker tripped, no more restarts. Fix the environment (e.g. DISPLAY/headless) or set DSH_PET_RESTART_MAX_FAILURES to raise the limit.`);
			return;
		}
		const base = this.resolveRestartBaseMs();
		const delay = restartBackoffDelayMs(this.restartFailures - 1, base);
		diag(this.logger, "warn", `dsh-pet desktop helper exited; restarting in ${Math.round(delay)}ms (attempt ${this.restartFailures}, consecutive-crash limit ${this.resolveMaxFailures()})`);
		this.restartTimer = setTimeout(() => {
			this.restartTimer = void 0;
			if (this.stopping || this.retiring || this.child) return;
			this.start();
		}, delay);
		this.restartTimer.unref?.();
	}
	/** 退避基值：DSH_PET_RESTART_BASE_MS（ms，>0）可调，默认 750。 */
	resolveRestartBaseMs() {
		return envPositiveInt(process.env.DSH_PET_RESTART_BASE_MS, RESTART_BASE_MS_DEFAULT);
	}
	/** 熔断阈值：DSH_PET_RESTART_MAX_FAILURES（次，>0）可调，默认 12。 */
	resolveMaxFailures() {
		return envPositiveInt(process.env.DSH_PET_RESTART_MAX_FAILURES, RESTART_MAX_FAILURES_DEFAULT);
	}
};
/**
* 等子进程真正退出（issue #64 的"停止要等干净"那一步）：
*   - 已经退出（exitCode/signalCode 有值）或无 pid（spawn error 等不到 exit）→ 立即 resolve，不挂监听；
*   - 只等 `exit`：`close` 只代表 stdio 管道关闭，远早于进程真正退出；
*   - 无 pid 的 spawn `error` 到达时同样结束等待，避免永久卡住；
*   - 到 timeoutMs 调 onTimeout()（调用方升级 SIGKILL），再给 HELPER_STOP_GRACE_MS 宽限；
*   - 宽限到点仍未退出就 resolve——调用方（配置保存触发的重启）绝不能被无限挂住。
*/
function waitForChildExit(child, timeoutMs, onTimeout) {
	if (childHasExited(child)) return Promise.resolve();
	return new Promise((resolve$1) => {
		let killTimer;
		let giveUpTimer;
		let settled = false;
		const done = () => {
			if (settled) return;
			settled = true;
			clearTimeout(killTimer);
			if (giveUpTimer) clearTimeout(giveUpTimer);
			child.removeListener("exit", done);
			child.removeListener("error", onSpawnError);
			resolve$1();
		};
		const onSpawnError = () => {
			if (child.pid === void 0) done();
		};
		killTimer = setTimeout(() => {
			if (settled) return;
			onTimeout();
			giveUpTimer = setTimeout(done, HELPER_STOP_GRACE_MS);
			giveUpTimer.unref?.();
		}, timeoutMs);
		killTimer.unref?.();
		child.once("exit", done);
		child.once("error", onSpawnError);
		// 注册回调与这次二次检查之间，child 可能已经同步退出/报错。
		if (childHasExited(child)) done();
	});
}
const HELPER_STABLE_MS = 3 * 60 * 1e3;
function restartBackoffDelayMs(consecutiveFailures, baseMs = 750) {
	const MAX = 3e4;
	const raw = baseMs * 2 ** Math.max(0, consecutiveFailures);
	return Math.min(raw, MAX);
}
function shouldCircuitBreak(consecutiveFailures, limit = 12) {
	return consecutiveFailures >= limit;
}
function helperRunIsStable(elapsedMs) {
	return elapsedMs >= HELPER_STABLE_MS;
}
/** 退避基值（ms）：默认 750 与旧版首延一致，DSH_PET_RESTART_BASE_MS 可调。 */
const RESTART_BASE_MS_DEFAULT = 750;
/** 熔断阈值（连续崩溃次数）：默认 12，DSH_PET_RESTART_MAX_FAILURES 可调。 */
const RESTART_MAX_FAILURES_DEFAULT = 12;
/** 非负整数 env 解析（非法/未设回落默认），供重启参数读取共用。 */
function envPositiveInt(value, fallback) {
	const parsed = Number.parseInt(String(value ?? ""), 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

//#endregion

export {
	HelperProcess, defaultElectronExe, electronLandingDir, ensureElectronDownload,
	hasGraphicalDisplay, resolveElectronPath, writeLaunchError
};
