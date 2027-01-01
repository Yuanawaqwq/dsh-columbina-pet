// 桌面助手协调器：把「配置目标」翻译成受管 Electron 助手的启动 / 停机 / 保留决策。
// B5：只有宿主亲自握手并确认的目标才算应用；等价才保留、不确定就串行替换。
import { classifyDesktopChange, displayOnlyUpdate, displayPetsForTarget, sameDesktopTarget } from "./desktop-target.js";

// 这些失败由停机/进程退出负责收尾，不能再叠一套安全替换。
const NO_RECOVERY_REASONS = new Set(["cancelled", "stopped", "disposed", "exited", "disconnected"]);

function readyMatchesTarget(info, target) {
	if (!info || info.version !== 1 || !Number.isInteger(info.seq) || info.seq < 0) return false;
	if (!target || !Array.isArray(target.windows) || !Array.isArray(target.menu)) return false;
	if (!Array.isArray(info.windows) || !Array.isArray(info.tray)) return false;
	if (info.windows.length !== target.windows.length || info.tray.length !== target.menu.length) return false;
	const seen = new Set();
	for (let i = 0; i < target.windows.length; i++) {
		const want = target.windows[i];
		const got = info.windows[i];
		const id = String(want?.id ?? "");
		if (!id || seen.has(id)) return false;
		seen.add(id);
		if (!got || got.id !== id || got.petId !== id) return false;
		if (!Number.isInteger(got.width) || !Number.isInteger(got.height) || got.width <= 0 || got.height <= 0) return false;
		// 宽高验证窗口有效性，只有角色逻辑尺寸才与配置 size 同单位。
		if (!Number.isFinite(got.size) || got.size <= 0 || got.size !== want.size) return false;
	}
	for (let i = 0; i < target.menu.length; i++) {
		const want = target.menu[i];
		const got = info.tray[i];
		if (!want || !got) return false;
		if (got.id !== String(want.id)) return false;
		if (got.name !== String(want.name ?? "").trim()) return false;
		if (got.display !== String(want.display ?? "")) return false;
	}
	return true;
}

function createDesktopController(deps = {}) {
	const flagsOf = () => (typeof deps.flags === "function" ? deps.flags() || {} : deps.flags || {});
	const state = {
		initialized: false,
		ready: false,
		disposed: false,
		desiredKnown: false,
		desired: null,
		revision: 0,
		forcePending: false,
		allowDisplayUpdate: false,
		displaySentRevision: -1,
		dirty: false,
		draining: false,
		drainPromise: null,
		disposePromise: null,
		owner: null,
		ownerTarget: null,
		ownerTargetRevision: 0,
		applied: null,
		appliedRevision: 0,
		readyFingerprint: null,
		displayPending: null,
		recoveryUsed: false,
		recoveryTarget: null,
		blockedOwner: null,
		safetyReplace: false,
		// HelperProcess 自己会结束断线 child 并按既有退避重启；这期间不要由 controller 另起实例。
		transportOwner: null,
		retiringHolder: null,
		generation: 0,
		portTimer: null,
		electronEnsure: null,
		downloadFailed: false,
		publishedPath: void 0,
		noEnvWarned: false,
		noGraphWarned: false,
		lastRefreshError: null
	};

	const isAlive = (inst) => Boolean(inst && typeof inst.hasLiveChild === "function" && inst.hasLiveChild());
	// 请求路径需要在返回前就发起停机（取消在途确认不等超时），但串行退净仍由 retireOwner 等待。
	const earlyStops = new WeakMap();

	const invalidateApplied = () => {
		state.applied = null;
		state.appliedRevision = 0;
		state.readyFingerprint = null;
	};

	const retiringAlive = () => {
		if (!state.retiringHolder) return false;
		if (isAlive(state.retiringHolder)) return true;
		state.retiringHolder = null;
		return false;
	};

	const retireOwner = async (reason) => {
		const inst = state.owner;
		if (!inst) return;
		// 先撤资格/取消确认，再做任何异步等待。
		state.generation += 1;
		state.owner = null;
		deps.onRetire?.();
		state.ownerTarget = null;
		state.ownerTargetRevision = 0;
		invalidateApplied();
		state.safetyReplace = false;
		if (state.displayPending && state.displayPending.inst === inst) {
			cancelPendingDisplay("retire");
		}
		const alive = isAlive(inst);
		if (alive) state.retiringHolder = inst;
		const early = earlyStops.get(inst);
		if (early) {
			try {
				await early;
			} catch (error) {
				deps.warn?.(`桌面助手停机等待失败：${error?.message || error}`);
			}
			if (isAlive(inst)) state.retiringHolder = inst;
			else if (state.retiringHolder === inst) state.retiringHolder = null;
		} else if (typeof inst.stopAndWait === "function") {
			try {
				await inst.stopAndWait(reason);
			} catch (error) {
				deps.warn?.(`桌面助手停机等待失败：${error?.message || error}`);
			}
			if (isAlive(inst)) state.retiringHolder = inst;
			else if (state.retiringHolder === inst) state.retiringHolder = null;
		} else if (typeof inst.stop === "function") {
			try { inst.stop(reason); } catch {}
		}
	};

	const stopQuietly = (inst, reason) => {
		if (!inst) return;
		if (state.displayPending && state.displayPending.inst === inst) cancelPendingDisplay(reason);
		try { inst.stop?.(reason); } catch {}
	};

	const beginEarlyStop = (inst, reason) => {
		if (!inst) return Promise.resolve();
		const existing = earlyStops.get(inst);
		if (existing) return existing;
		let promise;
		try {
			if (typeof inst.stopAndWait === "function") promise = Promise.resolve(inst.stopAndWait(reason));
			else {
				inst.stop?.(reason);
				promise = Promise.resolve();
			}
		} catch (error) {
			promise = Promise.resolve();
		}
		earlyStops.set(inst, promise);
		return promise;
	};

	/** 返回 null 表示「基础资格通过且目标是等价或已授权的 display-only 更新」。 */
	const reuseBlockReason = (target) => {
		if (state.disposed) return "disposed";
		if (!state.desiredKnown || !state.desired) return "invalid";
		if (!state.owner || !isAlive(state.owner)) return "no-owner";
		if (state.owner.stopping || state.owner.retiring || earlyStops.has(state.owner)) return "retiring";
		if (state.forcePending) return "force";
		const flags = flagsOf();
		if (!flags.allowSameTargetKeep) return "flag-disabled";
		if (!flags.trayTrusted) return "tray-untrusted";
		if (flags.coldStart) return "cold-start";
		const f = state.readyFingerprint;
		if (!f || f.instance !== state.owner || f.generation !== state.generation) return "not-ready";
		if (!state.applied || typeof state.owner.getDesktopState !== "function") return "not-confirmed";
		let hs;
		try { hs = state.owner.getDesktopState(); } catch { return "state-error"; }
		if (!hs || hs.ticket !== f.ticket || hs.ready !== true || hs.confirmed !== true) return "child-changed";
		if (state.displayPending) return "pending";
		if (sameDesktopTarget(state.applied, target) && (state.applied === f.target || sameDesktopTarget(f.target, target))) return null;
		if (displayOnlyUpdate(state.applied, target) && (state.applied === f.target || displayOnlyUpdate(f.target, target))
			&& state.allowDisplayUpdate === true && flags.allowDisplayUpdate === true) return null;
		return "target-differs";
	};

	const canReuse = (target) => reuseBlockReason(target) === null;

	const trayTrusted = () => {
		if (state.disposed || !state.desiredKnown || !state.desired || !state.owner || !isAlive(state.owner)
			|| state.forcePending || state.safetyReplace) return false;
		const f = state.readyFingerprint;
		if (!f || f.instance !== state.owner || f.generation !== state.generation || !state.applied) return false;
		let hs = null;
		try { hs = state.owner.getDesktopState?.(); } catch { return false; }
		if (!hs || hs.ticket !== f.ticket || hs.ready !== true || hs.confirmed !== true) return false;
		const info = hs.info;
		const menu = f.target?.menu;
		if (!info || !Array.isArray(info.tray) || !Array.isArray(menu) || info.tray.length !== menu.length) return false;
		for (let i = 0; i < menu.length; i++) {
			const got = info.tray[i];
			const want = menu[i];
			if (!got || !want || got.id !== String(want.id) || got.name !== String(want.name ?? "").trim() || typeof got.display !== "string") return false;
		}
		return true;
	};

	const triggerSafetyReplace = (inst, reason) => {
		if (state.disposed || !inst || state.owner !== inst) return;
		if (!isAlive(inst) || inst.restartTimer || inst.stopping || inst.retiring) return;
		if (!state.desiredKnown || !state.desired || !(state.desired.windows?.length > 0)) return;
		if (state.recoveryUsed && state.recoveryTarget && sameDesktopTarget(state.recoveryTarget, state.desired)) {
			state.blockedOwner = inst;
			deps.warn?.(`桌面助手显示确认失败（${reason || "unknown"}）；同一目标已执行过一次安全替换，停止自动重试`);
			return;
		}
		state.recoveryUsed = true;
		state.recoveryTarget = state.desired;
		state.safetyReplace = true;
		state.dirty = true;
		kick();
	};

	const applyDisplayOutcome = (pending, result) => {
		if (state.disposed || !pending) return;
		if (state.owner !== pending.inst || state.generation !== pending.generation) return;
		if (result && result.ok === true) {
			state.transportOwner = null;
			state.applied = pending.target;
			state.ownerTarget = pending.target;
			state.ownerTargetRevision = pending.revision;
			state.appliedRevision = pending.revision;
			const fp = state.readyFingerprint;
			if (fp && fp.instance === pending.inst && fp.generation === pending.generation) {
				fp.target = pending.target;
			}
			return;
		}
		const reason = result?.reason || "display-failed";
		invalidateApplied();
		if (reason === "disconnected") state.transportOwner = pending.inst;
		if (NO_RECOVERY_REASONS.has(reason)) return;
		triggerSafetyReplace(pending.inst, reason);
	};

	const settlePendingDisplay = async () => {
		const pending = state.displayPending;
		if (!pending) return null;
		let result;
		try { result = await pending.promise; }
		catch (error) { result = { ok: false, seq: pending.seq, reason: "confirm-error" }; }
		if (state.displayPending === pending) state.displayPending = null;
		if (!state.disposed) applyDisplayOutcome(pending, result);
		return result;
	};

	const beginDisplayUpdate = (inst, target, revision, kind, ticket) => {
		if (state.disposed || state.owner !== inst || state.displayPending) return null;
		if (typeof inst.sendDisplayUpdate !== "function") return null;
		let result;
		try { result = inst.sendDisplayUpdate(displayPetsForTarget(target)); }
		catch (error) { return null; }
		if (!result || result.accepted !== true) return null;
		const pending = {
			inst,
			seq: result.seq,
			target,
			revision,
			kind,
			generation: state.generation,
			ticket: ticket ?? state.readyFingerprint?.ticket,
			promise: Promise.resolve(result.promise)
		};
		state.displayPending = pending;
		pending.promise.then(() => {
			if (!state.disposed) { state.dirty = true; kick(); }
		}, () => {
			if (!state.disposed) { state.dirty = true; kick(); }
		});
		return pending;
	};

	function cancelPendingDisplay(reason) {
		const pending = state.displayPending;
		if (!pending) return false;
		state.displayPending = null;
		try {
			const cancel = pending.inst.cancelDesktopUpdate || pending.inst.cancelDisplayUpdate;
			if (typeof cancel === "function") cancel.call(pending.inst, reason);
		} catch {}
		return true;
	}

	const handleDisplayReady = (inst, info, ticket) => {
		if (state.disposed || state.owner !== inst) return;
		let hs = null;
		try { hs = inst.getDesktopState?.(); } catch {}
		if (hs && hs.ticket !== ticket) return;
		const run = () => {
			if (state.disposed || state.owner !== inst) return;
			if (state.retiringHolder === inst) return;
			const target = state.ownerTarget;
			if (!target || !readyMatchesTarget(info, target)) {
				invalidateApplied();
				triggerSafetyReplace(inst, "bad-desktop-ready");
				return;
			}
			state.readyFingerprint = {
				instance: inst,
				generation: state.generation,
				ticket,
				info,
				target
			};
			const pending = beginDisplayUpdate(inst, target, state.ownerTargetRevision ?? state.revision, "initial", ticket);
			if (!pending) {
				invalidateApplied();
				triggerSafetyReplace(inst, "initial-confirm-rejected");
			}
		};
		// 若同 child 另一份 old pending？在 normal ready 时不应有 pending；有则延迟到它结束，不叠发。
		if (state.displayPending) {
			const waitPending = state.displayPending;
			waitPending.promise.finally(() => {
				if (!state.disposed) { state.dirty = true; kick(); }
			});
			return;
		}
		run();
	};

	const handleDesktopInvalidated = (inst, reason, ticket) => {
		if (state.disposed || state.owner !== inst) return;
		let hs = null;
		try { hs = inst.getDesktopState?.(); } catch {}
		if (hs && hs.ticket !== ticket) return;
		invalidateApplied();
		if (reason === "disconnected") {
			state.transportOwner = inst; // HelperProcess 结束断线 child，交给既有退出退避重启。
			return;
		}
		triggerSafetyReplace(inst, reason || "desktop-invalidated");
	};

	// 运行时托盘事件可能先于 /pet-display 请求抵达：只读回宿主当前配置并替换 desired，
	// 不把事件内容当成 applied，也不重置显式请求开启的恢复预算。
	const adoptLatestDesired = () => {
		let latest = null;
		try { latest = deps.readTarget?.(); } catch { latest = null; }
		if (!latest || typeof latest !== "object") return state.desired;
		if (state.desired && sameDesktopTarget(state.desired, latest)) return state.desired;
		state.revision += 1;
		state.desired = latest;
		state.desiredKnown = true;
		state.displaySentRevision = -1;
		if (state.portTimer) {
			deps.clearTimer?.(state.portTimer);
			state.portTimer = null;
		}
		if (!(latest.windows?.length > 0)) {
			state.forcePending = false;
			if (state.owner) stopQuietly(state.owner, "empty-target");
		}
		return latest;
	};

	const handleDisplayChange = (inst, msg, ticket) => {
		if (state.disposed || state.owner !== inst) return;
		const fp = state.readyFingerprint;
		if (!fp || fp.instance !== inst || fp.ticket !== ticket) return;
		if (state.displayPending) return; // 已在同步/协调，幂等忽略
		let hs = null;
		try { hs = inst.getDesktopState?.(); } catch {}
		if (!hs || hs.ticket !== ticket || hs.ready !== true) return;
		const target = adoptLatestDesired();
		if (!target) return;
		// trayTrusted 依赖当前确认记录。先核对身份再等待本次重确认。
		const flags = flagsOf();
		if (flags.allowDisplayUpdate !== true || flags.trayTrusted !== true) {
			triggerSafetyReplace(inst, msg?.reason || "display-change-untrusted");
			return;
		}
		if (!target || !(target.windows?.length > 0)) {
			state.dirty = true;
			kick();
			return;
		}
		if (!(sameDesktopTarget(fp.target, target) || displayOnlyUpdate(fp.target, target))) {
			triggerSafetyReplace(inst, msg?.reason || "display-change-stale");
			return;
		}
		state.displaySentRevision = state.revision;
		const pending = beginDisplayUpdate(inst, target, state.revision, "reconcile", ticket);
		if (!pending) triggerSafetyReplace(inst, msg?.reason || "display-change-send-failed");
	};

	const handleDisplayResyncFailed = (inst, msg, ticket) => {
		if (state.disposed || state.owner !== inst) return;
		const fp = state.readyFingerprint;
		if (fp && (fp.instance !== inst || fp.ticket !== ticket)) return;
		if (state.displayPending && state.displayPending.inst === inst) cancelPendingDisplay("resync-failed");
		adoptLatestDesired();
		invalidateApplied();
		triggerSafetyReplace(inst, msg?.reason || "display-resync-failed");
	};

	const handleHelperExit = (inst) => {
		if (!inst) return;
		const wasOwner = state.owner === inst;
		const wasRetiring = state.retiringHolder === inst;
		if (wasOwner) {
			// 退出/崩溃清确认；恢复交给既有退避，不叠第二套恢复。
			invalidateApplied();
			state.safetyReplace = false;
			if (state.transportOwner === inst) state.transportOwner = null;
			if (state.displayPending && state.displayPending.inst === inst) {
				state.displayPending = null;
			}
		}
		if (wasRetiring) {
			state.retiringHolder = null;
			if (!wasOwner && !state.disposed) {
				state.dirty = true;
				kick();
			}
		}
	};

	const hooksFor = (getInstance) => ({
		onExit: () => handleHelperExit(getInstance()),
		onDesktopReady: (info, ticket) => handleDisplayReady(getInstance(), info, ticket),
		onDesktopInvalidated: (reason, ticket) => handleDesktopInvalidated(getInstance(), reason, ticket),
		onDisplayChange: (msg, ticket) => handleDisplayChange(getInstance(), msg, ticket),
		onDisplayResyncFailed: (msg, ticket) => handleDisplayResyncFailed(getInstance(), msg, ticket)
	});

	const startFresh = (target, rev) => {
		if (state.disposed || !state.desiredKnown || state.desired !== target || state.revision !== rev) return;
		if (!target || !target.windows?.length) return;
		if (state.retiringHolder) {
			if (retiringAlive()) return;
		}
		const port = typeof deps.getPort === "function" ? deps.getPort() : deps.port;
		if (!port) {
			armPortTimer();
			return;
		}
		const electronPath = state.publishedPath || deps.resolveElectronPath?.();
		if (!electronPath) {
			ensureElectron();
			return;
		}
		let instance;
		const hooks = hooksFor(() => instance);
		instance = deps.createHelper(target, electronPath, port, hooks);
		state.generation += 1;
		state.owner = instance;
		state.ownerTarget = target;
		state.ownerTargetRevision = rev;
		invalidateApplied();
		state.displayPending = null;
		state.safetyReplace = false;
		state.transportOwner = null;
		state.blockedOwner = null;
		try {
			instance.start();
		} catch (error) {
			if (state.owner === instance) {
				state.owner = null;
				state.ownerTarget = null;
				state.ownerTargetRevision = 0;
				invalidateApplied();
				state.displayPending = null;
			}
			deps.warn?.(`桌面助手启动失败：${error?.message || error}`);
			return;
		}
		if (state.owner === instance && state.forcePending) state.forcePending = false;
		try { deps.onStarted?.(target, instance); } catch {}
	};

	const armPortTimer = () => {
		if (state.portTimer) return;
		let handle = null;
		handle = deps.setTimer(() => {
			if (state.portTimer !== handle) return;
			state.portTimer = null;
			if (state.disposed || !state.desiredKnown || !state.desired || !(state.desired.windows?.length > 0)) return;
			if (state.owner || (state.retiringHolder && retiringAlive())) return;
			const port = typeof deps.getPort === "function" ? deps.getPort() : deps.port;
			if (port) startFresh(state.desired, state.revision);
			else armPortTimer();
		}, 500);
		handle?.unref?.();
		state.portTimer = handle;
	};

	const ensureElectron = () => {
		if (state.downloadFailed) return state.electronEnsure || Promise.resolve();
		if (state.electronEnsure) return state.electronEnsure;
		state.electronEnsure = Promise.resolve()
			.then(() => deps.ensureElectronDownload?.())
			.then((resolvedPath) => {
				if (state.disposed) return;
				if (!resolvedPath) {
					state.downloadFailed = true;
					deps.warn?.("Electron download failed（桌面助手将不启动）");
					return;
				}
				state.downloadFailed = false;
				state.publishedPath = resolvedPath;
				if (!state.ready || !state.desiredKnown || !state.desired || !(state.desired.windows?.length > 0)) return;
				if (state.owner || (state.retiringHolder && retiringAlive())) return;
				state.dirty = true;
				kick();
			}, (error) => {
				state.downloadFailed = true;
				if (!state.disposed) {
					deps.writeLaunchError?.({ stage: "electron", message: error?.message || String(error) });
				}
			})
			.finally(() => { state.electronEnsure = null; });
		return state.electronEnsure;
	};

	const skipReasons = () => {
		const reasons = [];
		if (state.disposed) reasons.push("disposed");
		if (!state.initialized || !state.ready || !state.desiredKnown) reasons.push("not-ready");
		if (deps.helperDisabledByEnv?.()) reasons.push("disabled-by-env");
		if (deps.hasGraphicalDisplay && !deps.hasGraphicalDisplay()) reasons.push("no-graphical-display");
		if (state.retiringHolder && retiringAlive()) reasons.push("retiring-holder");
		return reasons;
	};

	const decideOnce = async () => {
		const reasons = skipReasons();
		if (reasons.length) {
			if (reasons.includes("disabled-by-env") && !state.noEnvWarned) {
				state.noEnvWarned = true;
				deps.warn?.("桌面助手已被 DSH_PET_NO_HELPER=1 禁用");
			}
			if (reasons.includes("no-graphical-display") && !state.noGraphWarned) {
				state.noGraphWarned = true;
				deps.warn?.("未检测到图形显示环境，不启动桌面助手");
			}
			return;
		}
		const target = state.desired;
		const rev = state.revision;
		const reason = state.forcePending ? "force" : "decide";
		const hasDesktop = Boolean(target && target.windows?.length > 0);
		if (state.displayPending) {
			const settled = await settlePendingDisplay();
			if (state.disposed) { stopQuietly(state.owner, "disposed"); return; }
			if (settled?.ok === true) {
				// 正常确认只改 applied；若期间有新目标，dirty 已置位，交给下一轮。
				return;
			}
			// 失败/取消：若 pending 是旧确认且当前 owner 已被退掉，交给下一轮；否则继续按现状决定。
			// 若仍需当前目标，triggerSafetyReplace 已置 safetyReplace/dirty（或 blockedOwner）。
			// 不在这里直接返回：safetyReplace 由循环下一轮串行替换。
			return;
		}
		if (!hasDesktop) {
			state.forcePending = false;
			if (state.owner) await retireOwner("empty-target");
			return;
		}
		if (state.owner && isAlive(state.owner) && state.safetyReplace) {
			await retireOwner("display-confirm-failed");
			if (state.disposed || !state.desiredKnown || state.desired !== target || state.revision !== rev) return;
			if (state.retiringHolder && retiringAlive()) return;
			startFresh(target, rev);
			return;
		}
		if (state.owner && isAlive(state.owner)) {
			if (state.transportOwner === state.owner) return;
			if (canReuse(target)) {
				// 同值 PUT 已确认。显式切换还需检查窗口是否仍在，按 revision 只发一次。
				if (!state.allowDisplayUpdate || !flagsOf().allowDisplayUpdate || state.displaySentRevision === rev) return;
				state.displaySentRevision = rev;
				if (!beginDisplayUpdate(state.owner, target, rev, "update")) {
					invalidateApplied();
					triggerSafetyReplace(state.owner, "display-send-rejected");
					return;
				}
				await settlePendingDisplay();
				return;
			}
			// 本次修订刚拉起的实例还在握手/初始确认途中：等它自己回来；旧版永不 ready 时由下一次显式请求触发串行替换。
			if (!state.forcePending && !state.safetyReplace && state.ownerTarget === target
				&& state.ownerTargetRevision === rev && !state.owner.restartTimer) {
				return;
			}
			// B2 legacy：显式 allowMenuRefresh 时仍可刷新菜单而不重启（B5 的 /pet-display 优先走上面确认路径）。
			const flags = flagsOf();
			if (!state.forcePending && state.applied && state.readyFingerprint && deps.refreshDisplay
				&& flags.allowMenuRefresh === true && flags.trayTrusted === true && !flags.coldStart) {
				let verdict = null;
				try { verdict = classifyDesktopChange(state.applied, target, { ...flags, live: isAlive(state.owner) }); } catch {}
				if (verdict === "refreshDisplay") {
					try {
						await deps.refreshDisplay(target);
					} catch (error) {
						deps.warn?.(`桌面助手中继刷新失败：${error?.message || error}`);
						return;
					}
					if (state.disposed || !state.desiredKnown || state.desired !== target || state.revision !== rev) return;
					if (state.owner && isAlive(state.owner)) {
						state.applied = target;
						state.appliedRevision = rev;
					}
					return;
				}
			}
			if (state.owner.restartTimer && !state.forcePending && state.ownerTarget && (sameDesktopTarget(state.ownerTarget, target) || displayOnlyUpdate(state.ownerTarget, target))) {
				// 既有退避正在接管同一目标：不叠第二套恢复。
				return;
			}
			if (state.blockedOwner === state.owner && !state.forcePending) {
				// 同一目标安全替换预算已用尽：自动路径不再重启；显式请求会清 blockedOwner。
				return;
			}
			if (earlyStops.has(state.owner)) {
				await retireOwner(reason);
				if (state.disposed || !state.desiredKnown || state.desired !== target || state.revision !== rev) return;
				if (state.retiringHolder && retiringAlive()) return;
				startFresh(target, rev);
				return;
			}
			if (state.owner.stopping || state.owner.retiring) return;
			const oldTarget = state.ownerTarget;
			await retireOwner(reason);
			if (state.disposed || !state.desiredKnown || state.desired !== target || state.revision !== rev) return;
			if (state.retiringHolder && retiringAlive()) return;
			// 停旧期间目标可能已语义回到同值但对象更新：只有 revision/对象仍一致才启动。
			if (oldTarget === target && state.forcePending === false && state.ownerTargetRevision === rev) return;
			startFresh(target, rev);
			return;
		}
		// owner 缺失 / 已退净 / 退避接管中。
		if (state.retiringHolder && retiringAlive()) return;
		if (state.owner && isAlive(state.owner)) return;
		if (state.owner && state.owner.restartTimer && state.ownerTarget
			&& (sameDesktopTarget(state.ownerTarget, target) || displayOnlyUpdate(state.ownerTarget, target))
			&& !state.forcePending && !state.safetyReplace) {
			// 既有 helper 退避定时器会重建 child；控制器不另起一套。
			return;
		}
		if (state.blockedOwner && state.blockedOwner === state.owner && !state.forcePending) return;
		if (state.owner) {
			// 仍登记但无活 child（崩溃/停止）：释放旧 owner 后按当前目标串行启动。
			await retireOwner(reason);
			if (state.disposed || !state.desiredKnown || state.desired !== target || state.revision !== rev) return;
			if (state.retiringHolder && retiringAlive()) return;
		}
		startFresh(target, rev);
	};

	const kick = () => {
		if (state.draining) return state.drainPromise || Promise.resolve();
		state.draining = true;
		state.drainPromise = (async () => {
			try {
				while (state.dirty && !state.disposed) {
					state.dirty = false;
					await decideOnce();
				}
			} catch (error) {
				deps.warn?.(`桌面助手协调器异常：${error?.stack || error}`);
			} finally {
				state.draining = false;
				state.drainPromise = null;
			}
		})();
		return state.drainPromise;
	};

	const request = (target, options = {}) => {
		if (state.disposed) return Promise.resolve();
		const force = options.force === true;
		const allowDisplayUpdate = options.allowDisplayUpdate === true;
		state.allowDisplayUpdate = allowDisplayUpdate;
		state.displaySentRevision = -1;
		state.revision += 1;
		state.desired = target;
		state.desiredKnown = true;
		state.downloadFailed = false;
		// 显式用户动作开启新一轮失败预算。
		state.recoveryUsed = false;
		state.recoveryTarget = null;
		state.blockedOwner = null;
		state.transportOwner = null;
		if (force) state.forcePending = true;
		const hasDesktop = Boolean(target && target.windows?.length > 0);
		if (!hasDesktop && state.portTimer) {
			try { deps.clearTimer?.(state.portTimer); } catch {}
			state.portTimer = null;
		}
		const pending = state.displayPending;
		const keepPending = Boolean(pending && !force && hasDesktop && allowDisplayUpdate
			&& (sameDesktopTarget(pending.target, target) || displayOnlyUpdate(pending.target, target)));
		if (pending && !keepPending) cancelPendingDisplay(force ? "force" : hasDesktop ? "target-changed" : "empty-target");
		if ((!hasDesktop || force) && state.owner) {
			// 停机/强制替换不等确认超时：同步发起 stopAndWait；decideOnce 仍等它退净后才启动新 child。
			beginEarlyStop(state.owner, force ? "force" : "empty-target");
		}
		state.dirty = true;
		kick();
		// HTTP 返回不等待确认；确认由控制器后台推进。
		return Promise.resolve();
	};

	// 配置写后读回失败：作废旧目标并保守停旧，不猜空目标、不再读第二次。
	const invalidate = (reason = "invalid") => {
		if (state.disposed) return Promise.resolve();
		state.desiredKnown = false;
		state.desired = null;
		state.revision += 1;
		state.forcePending = false;
		state.allowDisplayUpdate = false;
		state.displaySentRevision = -1;
		state.displayPending && cancelPendingDisplay(reason);
		if (state.portTimer) {
			try { deps.clearTimer?.(state.portTimer); } catch {}
			state.portTimer = null;
		}
		invalidateApplied();
		state.transportOwner = null;
		state.safetyReplace = false;
		state.blockedOwner = null;
		if (state.owner) beginEarlyStop(state.owner, reason);
		if (state.retiringHolder && state.retiringHolder !== state.owner) beginEarlyStop(state.retiringHolder, reason);
		state.dirty = false;
		return Promise.resolve();
	};

	const initialize = async () => {
		if (state.initialized) return;
		state.initialized = true;
		try {
			const rev = state.revision;
			const target = await deps.readTarget?.();
			if (state.disposed || rev !== state.revision) return;
			state.desired = target ?? null;
			state.desiredKnown = true;
			state.revision += 1;
			state.dirty = true;
			await kick();
		} catch (error) {
			deps.warn?.(`读取宠物配置失败：${error?.message || error}`);
		}
	};

	const markReady = () => {
		if (state.disposed) return;
		state.ready = true;
		state.dirty = true;
		kick();
	};

	const dispose = (reason = "dispose") => {
		if (state.disposePromise) return state.disposePromise;
		state.disposed = true;
		state.ready = false;
		state.dirty = false;
		if (state.portTimer) {
			try { deps.clearTimer?.(state.portTimer); } catch {}
			state.portTimer = null;
		}
		if (state.displayPending) cancelPendingDisplay(reason);
		const owner = state.owner;
		const holder = state.retiringHolder;
		state.owner = null;
		state.ownerTarget = null;
		state.ownerTargetRevision = 0;
		invalidateApplied();
		state.displayPending = null;
		state.transportOwner = null;
		state.retiringHolder = null;
		state.generation += 1;
		state.disposePromise = (async () => {
			for (const inst of new Set([owner, holder])) {
				if (!inst) continue;
				try {
					inst.stop?.(reason);
				} catch (error) {
					deps.warn?.(`桌面助手释放失败：${error?.message || error}`);
				}
			}
		})();
		return state.disposePromise;
	};

	return {
		initialize,
		markReady,
		request,
		invalidate,
		dispose,
		running: () => Boolean(state.owner && isAlive(state.owner)),
		isCurrent: (revision) => !state.disposed && state.desiredKnown && state.revision === revision,
		isOwner: (instance) => !state.disposed && state.owner === instance,
		canReuse,
		trayTrusted,
		// 供测试/故障定位只读观察，不参与决策。
		getState: () => ({
			revision: state.revision,
			applied: state.applied,
			appliedRevision: state.appliedRevision,
			pendingSeq: state.displayPending?.seq ?? null,
			owner: state.owner,
			retiring: Boolean(state.retiringHolder),
			recoveryUsed: state.recoveryUsed,
			blocked: Boolean(state.blockedOwner)
		}),
	};
}

export { createDesktopController, readyMatchesTarget };
