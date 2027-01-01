/**
 * 宿主内部的桌面需求值：有效宠物 → windows / menu / shape。
 * 只在宿主内比较；shape 不写日志、不发子进程、不改写共享配置。
 */
import { isDeepStrictEqual } from "node:util";
import { DESKTOP_BEHAVIOR } from "./config.js";

/** 该宠物是否参与桌面模式（Electron 透明窗） */
const isDesktopVisible = (display) => display === "desktop" || display === "both";

/** 只在比较副本里把 desktop 与 both 折成同一个值，其余字段原样保留。 */
function foldBehavior(value) {
	// 配置只含 JSON 值。只折叠宠物显示选项，保留未知对象里同名字段的差异。
	const view = structuredClone(value);
	if (Array.isArray(view?.pets)) {
		for (const pet of view.pets) if (pet?.display === "both") pet.display = "desktop";
	}
	return view;
}
/**
 * 从合并配置算出桌面目标。顺序严格沿 Object.values(merged) 与宠物数组顺序，禁止排序。
 * 空目标 = windows 为空（menu 仍保留全体名单）。
 */
function buildDesktopTarget(merged) {
	const windows = [];
	const menu = [];
	const shape = [];
	const entries = merged && typeof merged === "object" ? Object.entries(merged) : [];
	for (const [entry, conf] of entries) {
		shape.push([entry, foldBehavior(conf?.[DESKTOP_BEHAVIOR] ?? conf)]);
		const pets = Array.isArray(conf?.pets) ? conf.pets : [];
		for (const pet of pets) {
			if (!pet || typeof pet !== "object") continue;
			if (isDesktopVisible(pet.display)) windows.push({ id: String(pet.id), size: Number(pet.size) });
			menu.push({ id: String(pet.id), name: String(pet.name ?? ""), display: pet.display });
		}
	}
	return { windows, menu, shape };
}
function windowsEqual(a, b) {
	const left = Array.isArray(a) ? a : [];
	const right = Array.isArray(b) ? b : [];
	return isDeepStrictEqual(left, right);
}
function menuEqual(a, b) {
	return Array.isArray(a) && Array.isArray(b) && isDeepStrictEqual(a, b);
}
/** B5：完全等价（窗口 id/size/顺序、全部行为 shape、全体名单 id/name/display 完全一致）。 */
function sameDesktopTarget(a, b) {
	if (!a || !b) return false;
	return windowsEqual(a.windows, b.windows)
		&& menuEqual(a.menu, b.menu)
		&& a.shape !== void 0 && b.shape !== void 0
		&& isDeepStrictEqual(a.shape, b.shape);
}
/**
 * B5：只允许 desktop↔both 的显示位置差异供宿主侧热更新。
 * windows 的 id/size/顺序、完整行为 shape（fold 后）、全体名单的 id/name/顺序都必须一致，且确有 display 变化。
 */
function displayOnlyUpdate(a, b) {
	if (!a || !b) return false;
	if (!windowsEqual(a.windows, b.windows)) return false;
	if (a.shape === void 0 || b.shape === void 0 || !isDeepStrictEqual(a.shape, b.shape)) return false;
	if (!Array.isArray(a.menu) || !Array.isArray(b.menu) || a.menu.length !== b.menu.length) return false;
	let differs = false;
	for (let i = 0; i < a.menu.length; i++) {
		const left = a.menu[i];
		const right = b.menu[i];
		if (!left || !right || left.id !== right.id || left.name !== right.name) return false;
		if (left.display !== right.display) {
			if (!isDesktopVisible(left.display) || !isDesktopVisible(right.display)) return false;
			differs = true;
		}
	}
	return differs;
}
/**
 * 全体配置宠物的完整有序 {id,display} 列表（含 web/none；与 desktop-ready.tray 同序）。
 * B3 子进程按此核对托盘名单，并只向其中 desktop/both 的窗口下发显示更新。
 */
function displayPetsForTarget(target) {
	const menu = Array.isArray(target?.menu) ? target.menu : [];
	return menu.map((item) => ({ id: String(item.id), display: String(item.display) }));
}
/**
 * 纯函数决策：stop / start / replace / keep / refreshDisplay。
 * flags: { disposed, force, live, allowSameTargetKeep, allowMenuRefresh, trayTrusted, coldStart }
 * A 阶段不传 allowSameTargetKeep / allowMenuRefresh，只会得到 stop / start / replace。
 */
function classifyDesktopChange(applied, target, flags = {}) {
	const windows = Array.isArray(target?.windows) ? target.windows : [];
	if (flags.disposed || windows.length === 0) return "stop";
	if (flags.force) return "replace";
	if (!flags.live || !applied) return "start";
	if (!windowsEqual(applied.windows, windows)) return "replace";
	if (applied.shape === void 0 || target.shape === void 0) return "replace";
	if (!isDeepStrictEqual(applied.shape, target.shape)) return "replace";
	const menuSame = menuEqual(applied.menu, target.menu);
	const trusted = Boolean(flags.trayTrusted) && !flags.coldStart;
	if (menuSame) {
		if (flags.allowSameTargetKeep && trusted) return "keep";
		return "replace";
	}
	if (flags.allowMenuRefresh && trusted) return "refreshDisplay";
	return "replace";
}

export { buildDesktopTarget, classifyDesktopChange, displayOnlyUpdate, displayPetsForTarget, foldBehavior, isDesktopVisible, menuEqual, sameDesktopTarget, windowsEqual };
