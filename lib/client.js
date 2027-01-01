;(()=>{
// DSH 会把同一份客户端 bundle 在不同时机执行多次：启动期预载一次，装/启用插件或热更新时
// 再按新 rev 取一次。排队阶段（__ModuleLoader__.mode === "queue"）重复排队同名 module 会让
// create() 抛 duplicate id，所以只在排队阶段去重；进入 live 阶段说明页面已经建好模块系统，
// 这时必须真的 load()，否则重新启用之后插件再也不会重新上架（浏览器里表现为宠物和设置项一起消失）。
const clientRegistration = typeof window === "undefined" ? undefined : window.__ModuleLoader__;
const clientQueuePhase = clientRegistration !== undefined && clientRegistration !== null && clientRegistration.mode === "queue";
if (clientQueuePhase) {
	if (globalThis.__dshColumbinaClientBooted === true) return;
	globalThis.__dshColumbinaClientBooted = true;
}

// 与桌面共用的段以 runtime/electron-helper 为准，详见 scripts/check-runtime.mjs。
//#region src/shared/pickers.ts
const pick = (pool, exclude) => {
	const entries = exclude ? pool.filter((n) => n !== exclude) : pool;
	const src = entries.length ? entries : pool;
	return src[Math.floor(Math.random() * src.length)];
};
const pickSlot = (slot, exclude) => {
	if (typeof slot === "string") return slot;
	const entries = exclude === void 0 ? slot : slot.filter((n) => n !== exclude);
	const src = entries.length ? entries : slot;
	return src[Math.floor(Math.random() * src.length)];
};
const slotIncludes = (slot, anim) => typeof slot === "string" ? slot === anim : slot.includes(anim);
const poolIncludes = (pool, anim) => pool.some((slot) => slotIncludes(slot, anim));
const isEventAnim = (events, anim) => events ? Object.values(events).some((pool) => poolIncludes(pool, anim)) : false;
const nextWorkStatusAnim = (pool, current) => {
	const idx = pool.findIndex((slot$1) => slotIncludes(slot$1, current));
	if (idx === -1) return null;
	const slot = pool[idx];
	if (!Array.isArray(slot) || slot.length <= 1) return null;
	return pickSlot(slot, current);
};
const randomBetween = (min, max) => Math.floor(min + Math.random() * (max - min));
const pickWeightedCategory = (categories, facing) => {
	const cats = categories.filter((c) => c.actions.length > 0);
	if (!cats.length) return null;
	const filtered = cats.filter((c) => !(c.noMirror && facing === "right"));
	const eligible = filtered.length ? filtered : cats;
	const totalW = eligible.reduce((s, c) => s + c.weight, 0) || 1;
	let t = Math.random() * totalW;
	for (const c of eligible) {
		t -= c.weight;
		if (t <= 0) return c;
	}
	return eligible[eligible.length - 1];
};
const rollKind = (roll, w, opts) => {
	const turn = opts?.fixed ? 0 : w.turn;
	const move = opts?.fixed ? 0 : w.move;
	const topEnd = (w.idle + turn + move) / 100;
	if (roll < w.idle / 100) return "idle";
	if (roll < (w.idle + turn) / 100) return "turn";
	if (roll < topEnd) return "move";
	return "action";
};
const pickCategoryAction = (categories, idlePool, facing, current) => {
	const cat = pickWeightedCategory(categories, facing);
	if (!cat) return {
		id: "FALLBACK",
		name: pick(idlePool, current)
	};
	return {
		id: cat.id,
		name: pick(cat.actions, current)
	};
};

//#endregion
//#region src/shared/displays.ts
const rectRight = (r) => r.x + r.width;
const rectBottom = (r) => r.y + r.height;
const pointInRect = (r, x, y) => x >= r.x && x < rectRight(r) && y >= r.y && y < rectBottom(r);
const rectAtPoint = (rects, x, y) => {
	for (const r of rects) if (pointInRect(r, x, y)) return r;
	return null;
};

//#endregion
//#region pet/motion-plan
const planMove = (o) => {
	const side = o.sideAllow ?? 0;
	const distance = randomBetween(o.minDist, o.maxDist);
	const target = o.cx + o.dir * distance;
	if (o.areas && o.areas.length > 0) {
		const bodyHalf = o.halfW - side;
		if (!rectAtPoint(o.areas, target - bodyHalf - o.margin, o.cy)) return null;
		if (!rectAtPoint(o.areas, target + bodyHalf + o.margin, o.cy)) return null;
	} else {
		const leftBound = o.margin + o.halfW - side;
		const rightBound = o.W - o.margin - o.halfW + side;
		if (target < leftBound || target > rightBound) return null;
	}
	return {
		startRatio: o.cx / o.W,
		startYRatio: o.cy / o.H,
		targetRatio: target / o.W,
		totalRatio: Math.abs(target - o.cx) / o.W
	};
};
//#endregion

//#region src/shared/config.ts
const PET_DISPLAYS = [
	"web",
	"desktop",
	"both",
	"none"
];
const isWebVisible = (display) => display === "web" || display === "both";
/** 数值夹取：NaN/Infinity 一律退回 lo，避免脏坐标把宠物送进屏幕外。 */
const clampNum = (v, lo, hi) => {
	if (!Number.isFinite(v)) return lo;
	return hi < lo ? lo : Math.min(Math.max(v, lo), hi);
};
/** 把归一化位置夹回可见区（中心点至少留半个身体在屏内）。 */
const clampRatio = (v, half, span) => {
	if (!Number.isFinite(v)) return .5;
	const pad = Math.min(.5, Math.max(0, half / Math.max(1, span)));
	return Math.min(Math.max(v, pad), 1 - pad);
};
//#endregion
//#region pet/config-pets
function flattenConfigPets(merged) {
	const out = [];
	for (const [entry, conf] of Object.entries(merged)) {
		const list = Array.isArray(conf?.pets) ? conf.pets : [];
		for (const p of list) out.push({
			...p,
			animations: conf.animations,
			animationWeights: conf.animationWeights,
			eventsRefreshSec: conf.eventsRefreshSec,
			physics: conf.physics,
			font: conf.font,
			confineToScreen: conf.confineToScreen,
			workStatusTexts: conf.workStatusTexts,
			whisperModel: conf.whisperModel,
			chatModel: conf.chatModel,
			assetRoot: entry,
			extra: entry !== "main"
		});
	}
	return out;
}
//#endregion

//#region src/shared/balance/tone.ts
const QUOTA_WARN_PERCENT = 70;
const QUOTA_CRIT_PERCENT = 90;
function quotaTone(percent) {
	if (percent >= QUOTA_CRIT_PERCENT) return "crit";
	if (percent >= QUOTA_WARN_PERCENT) return "warn";
	return "ok";
}

//#endregion
//#region src/shared/balance/parse.ts
/**
* 可选数字：缺省 → undefined；出现但非法 → null（调用方据此整拍跳过——不把 NaN/字符串送进展示层）。
*/
function optNum(value) {
	if (value === void 0 || value === null) return void 0;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}
function toBalanceState(raw) {
	if (!raw || typeof raw !== "object") return null;
	const r = raw;
	const provider = String(r.provider ?? "unknown");
	if (r.ok !== true) {
		const reason = r.reason === "unsupported" || r.reason === "credential-missing" || r.reason === "fetch-error" ? r.reason : "fetch-error";
		return {
			provider,
			ok: false,
			reason,
			message: typeof r.message === "string" ? r.message : void 0
		};
	}
	const d = r.data;
	if (!d || typeof d !== "object") return null;
	if (r.shape === "windows") {
		const monthly = optNum(d.monthly);
		const rolling = optNum(d.rolling);
		const weekly = optNum(d.weekly);
		const rollingCapUsd = optNum(d.rollingCapUsd);
		const weeklyCapUsd = optNum(d.weeklyCapUsd);
		const monthlyCapUsd = optNum(d.monthlyCapUsd);
		if (monthly === void 0 || monthly === null) return null;
		if (rolling === null || weekly === null || rollingCapUsd === null || weeklyCapUsd === null || monthlyCapUsd === null) return null;
		return {
			provider,
			shape: "windows",
			ok: true,
			rolling,
			weekly,
			monthly,
			rollingCapUsd,
			weeklyCapUsd,
			monthlyCapUsd,
			rollingLabel: typeof d.rollingLabel === "string" && d.rollingLabel.length > 0 ? d.rollingLabel : void 0,
			rollingResetsAt: typeof d.rollingResetsAt === "string" ? d.rollingResetsAt : void 0,
			weeklyResetsAt: typeof d.weeklyResetsAt === "string" ? d.weeklyResetsAt : void 0,
			monthlyResetsAt: typeof d.monthlyResetsAt === "string" ? d.monthlyResetsAt : void 0
		};
	}
	if (r.shape === "money") {
		const raw$1 = Array.isArray(d.wallets) ? d.wallets : [];
		const wallets = [];
		for (const item of raw$1) {
			if (!item || typeof item !== "object") continue;
			const w = item;
			if (typeof w.currency !== "string" || w.currency.length === 0) continue;
			if (typeof w.total !== "string" || w.total.length === 0) continue;
			wallets.push({
				currency: w.currency,
				total: w.total,
				granted: typeof w.granted === "string" && w.granted.length > 0 ? w.granted : "0.00",
				toppedUp: typeof w.toppedUp === "string" && w.toppedUp.length > 0 ? w.toppedUp : "0.00",
				fullBalance: typeof w.fullBalance === "string" && w.fullBalance.length > 0 ? w.fullBalance : void 0
			});
		}
		if (wallets.length === 0) return null;
		return {
			provider,
			shape: "money",
			ok: true,
			wallets,
			tier: d.tier === "peak" || d.tier === "idle" ? d.tier : void 0
		};
	}
	if (r.shape === "points") {
		if (typeof d.unit !== "string" || d.unit.length === 0) return null;
		if (typeof d.total !== "string" || d.total.length === 0) return null;
		return {
			provider,
			shape: "points",
			ok: true,
			points: {
				unit: d.unit,
				total: d.total,
				full: typeof d.full === "string" && d.full.length > 0 ? d.full : void 0
			}
		};
	}
	return null;
}

//#endregion
//#region src/shared/balance/handlers/money.ts
/**
* money：各币种按**自己的基准**（`fullBalance`）算「剩余比例」，再相加折算成已用百分比。
* 没有基准的币种跳过（不参与折算，不替它猜一个）；一个带基准的都没有 → undefined（不播档位）。
*/
function moneyPercent(v) {
	let remaining = 0;
	let based = 0;
	for (const w of v.wallets ?? []) {
		const total = Number(w.total);
		const full = Number(w.fullBalance);
		if (!Number.isFinite(total) || !Number.isFinite(full) || full <= 0) continue;
		remaining += total / full;
		based++;
	}
	if (based === 0) return void 0;
	return Math.max(0, Math.min(100, 100 - remaining * 100));
}
/**
* money：一行「余额（峰时/谷时）¥x.xx」。
*
* 只显示 `total !== 0` 的币种（**负数要显示**——透支是真的欠钱；正好 0 的不占地方），
* CNY 优先，用符号拼、`/` 分隔；全都为 0 时兜底显示主币种 ¥0.00（否则气泡会空一行）。
* 档位装饰（峰/谷）只有提供该计价规则的服务商才有；没有就不加括号那一段。
*/
function moneyRows(v) {
	const visible = (v.wallets ?? []).filter((w) => Number(w.total) !== 0).sort((a, b) => (a.currency === "CNY" ? 0 : 1) - (b.currency === "CNY" ? 0 : 1));
	const amount = visible.length > 0 ? visible.map((w) => (w.currency === "USD" ? "$" : "¥") + w.total).join("/") : "¥0.00";
	if (!v.tier) return [{
		role: "label",
		text: "余额 " + amount
	}];
	return [
		{
			role: "label",
			text: "余额（"
		},
		{
			role: "tier",
			tier: v.tier,
			text: v.tier === "peak" ? "峰时" : "谷时"
		},
		{
			role: "label",
			text: "）" + amount
		}
	];
}
const moneyHandler = {
	percent: moneyPercent,
	rows: moneyRows
};

//#endregion
//#region src/shared/balance/handlers/points.ts
/**
* points：与 money 同一套「按基准折算」的数学，数据来自 `points` 而非 `wallets`。
* 没有基准 / 基准非法 → undefined（不播档位，不替服务商猜一个）。
*/
function pointsPercent(v) {
	const total = Number(v.points?.total);
	const full = Number(v.points?.full);
	if (!Number.isFinite(total) || !Number.isFinite(full) || full <= 0) return void 0;
	return Math.max(0, Math.min(100, 100 - total / full * 100));
}
/**
* points：一行「余额 800 积分」。
* 单位是数据带出的后缀，**绝不套货币符号**（`currency` 那套 $/¥ 判断只属于 money）。
* 0 也照常显示：0 积分是真实读数。
*/
function pointsRows(v) {
	const p = v.points;
	if (!p) return [{
		role: "label",
		text: "积分数据不可用"
	}];
	return [{
		role: "label",
		text: "余额 " + p.total + " " + p.unit
	}];
}
const pointsHandler = {
	percent: pointsPercent,
	rows: pointsRows
};

//#endregion
//#region src/shared/balance/handlers/windows.ts
const WINDOW_LABELS = {
	weekly: "周",
	monthly: "月"
};
const DEFAULT_ROLLING_LABEL = "5h";
/** 窗口展示名：滚动窗取服务商自报值（缺省 5h），周/月走固定表 */
function windowLabel(v, w) {
	if (w === "rolling") return v.rollingLabel ?? DEFAULT_ROLLING_LABEL;
	return WINDOW_LABELS[w];
}
/** 各窗口的满额度（USD）：全部来自数据（展示层不写死任何服务商的额度） */
function windowQuotas(v) {
	return {
		rolling: v.rollingCapUsd,
		weekly: v.weeklyCapUsd,
		monthly: v.monthlyCapUsd
	};
}
function urgentWindow(v) {
	if (v.shape !== "windows") return void 0;
	const quotas = windowQuotas(v);
	const resets = {
		rolling: v.rollingResetsAt,
		weekly: v.weeklyResetsAt,
		monthly: v.monthlyResetsAt
	};
	const present = [
		"rolling",
		"weekly",
		"monthly"
	].filter((w) => v[w] !== void 0);
	if (present.length === 0) return void 0;
	const allQuotas = present.every((w) => {
		const quota = quotas[w];
		return quota !== void 0 && quota > 0;
	});
	let best;
	for (const w of present) {
		const percent = v[w] ?? 0;
		const quota = quotas[w];
		const cand = {
			label: windowLabel(v, w),
			percent,
			quotaUsd: quota,
			remainingUsd: allQuotas && quota !== void 0 ? quota * (100 - percent) / 100 : void 0,
			resetsAt: resets[w]
		};
		if (best === void 0) {
			best = cand;
			continue;
		}
		const moreUrgent = allQuotas ? (cand.remainingUsd ?? 0) < (best.remainingUsd ?? 0) : cand.percent > best.percent;
		if (moreUrgent) best = cand;
	}
	return best;
}
function resetInText(iso) {
	if (!iso) return "";
	const t = new Date(iso).getTime();
	if (!Number.isFinite(t)) return "";
	const delta = t - Date.now();
	if (delta <= 0) return "已重置";
	const hoursF = delta / 36e5;
	if (hoursF >= 96) return (Math.round(hoursF / 24 * 10) / 10).toFixed(1) + " 天";
	return Math.max(.1, Math.round(hoursF * 10) / 10).toFixed(1) + " 小时";
}
/** windows：三窗口取最大（只有月窗口时就是它自己） */
function windowsPercent(v) {
	return Math.max(v.rolling ?? 0, v.weekly ?? 0, v.monthly ?? 0);
}
/** windows：两行 —— 最紧迫窗口的「已用 N%」+ 重置倒计时 */
function windowsRows(v) {
	const w = urgentWindow(v);
	if (!w) return [{
		role: "label",
		text: "额度数据不可用"
	}];
	const reset = resetInText(w.resetsAt);
	return [{
		role: "label",
		text: w.label + "额度已用 " + Math.round(w.percent) + "%"
	}, {
		role: "sub",
		text: reset ? reset + "重置" : "已重置"
	}];
}
/**
* windows：展开态每个存在窗口一行 —— 窗口名 + 进度条 + 已用百分比 + 重置倒计时。
* 只列**存在**的窗口：`rolling` / `weekly` 缺省 = 该服务商没有这个窗口，不补 0、不画空条。
*/
function windowsDetail(v) {
	const resets = {
		rolling: v.rollingResetsAt,
		weekly: v.weeklyResetsAt,
		monthly: v.monthlyResetsAt
	};
	const rows = [];
	for (const w of [
		"rolling",
		"weekly",
		"monthly"
	]) {
		const percent = v[w];
		if (percent === void 0) continue;
		const reset = resetInText(resets[w]);
		const usedText = Math.round(percent) + "%";
		const resetText = reset === "" ? "已重置" : reset + "重置";
		rows.push({
			role: "quota",
			text: windowLabel(v, w) + " " + usedText + " " + resetText,
			label: windowLabel(v, w),
			percent,
			tone: quotaTone(percent),
			usedText,
			resetText
		});
	}
	return rows.length > 0 ? rows : windowsRows(v);
}
const windowsHandler = {
	percent: windowsPercent,
	rows: windowsRows,
	detail: windowsDetail
};

//#endregion
//#region src/shared/balance/handlers/index.ts
const HANDLERS = {
	windows: windowsHandler,
	money: moneyHandler,
	points: pointsHandler
};

//#endregion
//#region src/shared/balance/percent.ts
function balancePercent(v) {
	return HANDLERS[v.shape].percent(v);
}
function balanceEventIndex(p) {
	if (p === 100) return 5;
	const i = Math.floor(p / 20);
	return i < 5 ? i : 4;
}

//#endregion
//#region src/shared/balance/view.ts
/** 不可用状态的气泡行（显式说明原因，绝不伪造数字）：
*  - unsupported：服务商未登记查询接口（配置事实，不是故障）→ 报出 provider id，便于自查"当前到底是谁"
*  - credential-missing：缺凭证 → 次要行放 host 报的凭证名（不含 message 时不留空行）
*  - fetch-error：抓取失败 → 次要行放底层错误
* 次要行为空的会被剔除：空 div 在气泡里会白占一行高度。 */
function unavailableRows(state) {
	const rows = state.reason === "unsupported" ? [{
		role: "error",
		text: "当前服务商暂不支持余额查询"
	}, {
		role: "sub",
		text: "当前服务商：" + state.provider
	}] : state.reason === "credential-missing" ? [{
		role: "error",
		text: "缺少余额查询凭证"
	}, {
		role: "sub",
		text: state.message ?? ""
	}] : [{
		role: "error",
		text: "余额查询失败"
	}, {
		role: "sub",
		text: state.message ?? ""
	}];
	return rows.filter((r) => r.role !== "quota" && r.text !== "");
}
function balanceBubbleView(state) {
	if (!state.ok) return unavailableRows(state);
	return HANDLERS[state.shape].rows(state);
}
function balanceDetailView(state) {
	if (!state.ok) return unavailableRows(state);
	const handler = HANDLERS[state.shape];
	return handler.detail ? handler.detail(state) : handler.rows(state);
}

//#endregion
//#region src/shared/balance/notice.ts
function decideBalanceNotice(state, lastKey, explicit) {
	if (state.ok) return {
		show: false,
		key: null
	};
	const key = state.reason + ":" + state.provider;
	return {
		show: explicit || key !== lastKey,
		key
	};
}

//#endregion
//#region src/shared/work-status.ts
const WORK_STATUS_STATES = [
	"thinking",
	"working",
	"result",
	"waiting",
	"success",
	"error"
];
const WORK_STATUS_INDEX = {
	thinking: 0,
	working: 1,
	result: 2,
	waiting: 3,
	success: 4,
	error: 5
};
function toWorkStatus(raw) {
	if (!raw || typeof raw !== "object") return null;
	const r = raw;
	const state = r.state === null || typeof r.state === "string" && WORK_STATUS_STATES.includes(r.state) ? r.state : null;
	return {
		state,
		task: typeof r.task === "string" ? r.task : null
	};
}

//#endregion
//#region pet/sticker-preview
// 表情包时刻用本次动作的首帧。只预览，不启动第二个播放器循环。
function createStickerPreview(src, label) {
	injectMemeBubbleCss();
	const preview = document.createElement("video");
	preview.className = MEME_IMG_CLASS;
	preview.style.aspectRatio = "1";
	preview.muted = true;
	preview.playsInline = true;
	preview.preload = "auto";
	preview.setAttribute("aria-label", label);
	preview.onerror = () => preview.remove();
	preview.src = src;
	return preview;
}
//#endregion
//#region pet/whisper-view
// 每个网页/桌面窗口独立登记。失焦不等于不可见，隐藏后立即撤回，异常断开由宿主过期。
function watchWhisperView(url, ids, nativeWindow) {
	if (!ids.length) return;
	const page = globalThis.crypto?.randomUUID?.() ?? Date.now() + "-" + Math.random();
	let seq = 0;
	let timer;
	let paused = false;
	function report(visible) {
		const body = JSON.stringify({ page, seq: ++seq, ids: visible ? ids : [] });
		fetch(url, {
			method: "POST", headers: { "content-type": "application/json" }, body,
			keepalive: !visible, signal: AbortSignal.timeout(8000)
		}).catch(() => {});
	}
	function visible() {
		return !paused && !document.hidden && !nativeWindow?.hidden;
	}
	function update() {
		clearInterval(timer);
		const active = visible();
		report(active);
		if (active) timer = setInterval(() => report(visible()), 15000);
	}
	function pause() { paused = true; update(); }
	function resume() { paused = false; update(); }
	const listeners = [
		[document, "visibilitychange", update], [document, "freeze", pause], [document, "resume", resume],
		[window, "pagehide", pause], [window, "pageshow", resume]
	];
	if (nativeWindow) listeners.push([nativeWindow, "visibilitychange", update]);
	for (const [target, name, fn] of listeners) target.addEventListener(name, fn);
	update();
	return () => {
		for (const [target, name, fn] of listeners) target.removeEventListener(name, fn);
		pause();
	};
}
//#endregion
//#region src/shared/state.ts
/** 叶子规范化：形状不对（非对象 / counter 非数字）→ null（丢弃，不让脏数据进渲染层） */
function normLeaf(value) {
	if (!value || typeof value !== "object") return null;
	const leaf$1 = value;
	if (typeof leaf$1.counter !== "number" || !Number.isFinite(leaf$1.counter)) return null;
	return {
		counter: leaf$1.counter,
		data: leaf$1.data ?? null
	};
}
async function fetchState(baseUrl = "/dsh-columbina-pet-7340/state", wait, ownerSignal) {
	/* 连接一直不结算时不能无限挂着：给「挂起时长 + 8s」的硬预算，到点 abort，按失败返回让循环退避重试 */
	const budget = (wait ? wait.timeoutMs : 0) + 8000;
	const ac = typeof AbortController === "function" ? new AbortController() : null;
	const hard = typeof setTimeout === "function" ? setTimeout(() => {
		if (ac) try { ac.abort(); } catch {}
	}, budget) : 0;
	const stop = () => {
		if (hard) clearTimeout(hard);
		ac?.abort();
	};
	ownerSignal?.addEventListener("abort", stop);
	try {
		const url = wait ? `${baseUrl}?since=${wait.since}&timeout=${wait.timeoutMs}&compact=1` : baseUrl;
		const res = await fetch(url, { cache: "no-store", signal: ac ? ac.signal : void 0 });
		if (!res.ok) return null;
		const raw = await res.json().catch(() => null);
		if (!raw || typeof raw !== "object") return null;
		const sections = {};
		const rawSections = raw.sections && typeof raw.sections === "object" ? raw.sections : {};
		for (const [name, value] of Object.entries(rawSections)) {
			const leaf$1 = normLeaf(value);
			if (leaf$1) sections[name] = leaf$1;
		}
		const pets = {};
		const rawPets = raw.pets && typeof raw.pets === "object" ? raw.pets : {};
		for (const [petId, entry] of Object.entries(rawPets)) {
			if (!entry || typeof entry !== "object") continue;
			const leaves = {};
			for (const [name, value] of Object.entries(entry)) {
				const leaf$1 = normLeaf(value);
				if (leaf$1) leaves[name] = leaf$1;
			}
			pets[petId] = leaves;
		}
		return {
			counter: typeof raw.counter === "number" && Number.isFinite(raw.counter) ? raw.counter : void 0,
			sections,
			pets
		};
	} catch {
		return null;
	} finally {
		ownerSignal?.removeEventListener("abort", stop);
		if (hard) clearTimeout(hard);
	}
}
//#endregion
//#region pet/state-readers
/** 遍历 S 的所有叶子（顺序：sections 在前、pets 在后） */
function* walkLeaves(s) {
	for (const [name, leaf$1] of Object.entries(s.sections ?? {})) yield ["sections." + name, leaf$1];
	for (const [petId, leaves] of Object.entries(s.pets ?? {})) for (const [name, leaf$1] of Object.entries(leaves ?? {})) yield ["pets." + petId + "." + name, leaf$1];
}
function flattenCounters(s) {
	const out = {};
	for (const [path, leaf$1] of walkLeaves(s)) out[path] = leaf$1.counter;
	return out;
}
function takeChanged(s, baseline) {
	const out = [];
	for (const [path, leaf$1] of walkLeaves(s)) {
		if (baseline[path] === leaf$1.counter) continue;
		baseline[path] = leaf$1.counter;
		out.push({
			path,
			leaf: leaf$1
		});
	}
	return out;
}
function readBalance(leaf$1) {
	const state = toBalanceState(leaf$1.data);
	if (!state) return null;
	const manual = leaf$1.data.manual === true;
	return {
		state,
		manual
	};
}
function readSay(leaf$1) {
	if (!leaf$1.data || typeof leaf$1.data !== "object") return null;
	const d = leaf$1.data;
	if (d.clear === true) return { kind: "clear" };
	if (typeof d.text !== "string" || !d.text) return null;
	return {
		kind: "say",
		text: d.text,
		source: d.source === "ai-whisper" ? d.source : void 0,
		image: typeof d.image === "string" ? d.image : void 0,
		url: typeof d.url === "string" ? d.url : void 0,
		duration: typeof d.duration === "number" && Number.isFinite(d.duration) && d.duration >= 0 ? d.duration : void 0,
		anim: typeof d.anim === "boolean" ? d.anim : void 0
	};
}
function readWorkStatus(leaf$1) {
	return toWorkStatus(leaf$1.data);
}
function readAnim(leaf$1) {
	if (!leaf$1.data || typeof leaf$1.data !== "object") return null;
	const d = leaf$1.data;
	const name = typeof d.name === "string" && d.name ? d.name : void 0;
	const url = typeof d.url === "string" && d.url ? d.url : void 0;
	if (name === void 0 && url === void 0) return null;
	return {
		name,
		url,
		playbackId: typeof d.playbackId === "string" && d.playbackId ? d.playbackId : void 0,
		facing: d.facing === "left" || d.facing === "right" ? d.facing : void 0
	};
}
function readLock(leaf$1) {
	if (!leaf$1.data || typeof leaf$1.data !== "object") return null;
	const d = leaf$1.data;
	if (d.locked === false) return { locked: false };
	if (d.locked !== true) return null;
	if (typeof d.expiresAt !== "number" || !Number.isFinite(d.expiresAt)) return null;
	return {
		locked: true,
		expiresAt: d.expiresAt
	};
}
function readPosition(leaf$1) {
	if (!leaf$1.data || typeof leaf$1.data !== "object") return null;
	const d = leaf$1.data;
	if (typeof d.x !== "number" || !Number.isFinite(d.x)) return null;
	if (typeof d.y !== "number" || !Number.isFinite(d.y)) return null;
	if (d.mode !== "instant" && d.mode !== "spring" && d.mode !== "line") return null;
	if (d.mode === "line") {
		if (typeof d.duration !== "number" || !Number.isFinite(d.duration) || d.duration < 0) return null;
		return {
			x: d.x,
			y: d.y,
			mode: "line",
			duration: d.duration
		};
	}
	return {
		x: d.x,
		y: d.y,
		mode: d.mode,
		duration: 0
	};
}
function readThrow(leaf$1) {
	if (!leaf$1.data || typeof leaf$1.data !== "object") return null;
	const d = leaf$1.data;
	if (typeof d.angle !== "number" || !Number.isFinite(d.angle)) return null;
	if (typeof d.power !== "number" || !Number.isFinite(d.power) || d.power <= 0) return null;
	return {
		angle: d.angle,
		power: d.power
	};
}
//#endregion
//#region pet/web-state-write
async function postAction(baseUrl, body) {
	try {
		const res = await fetch(baseUrl, {
			method: "POST",
			...body === void 0 ? {} : {
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body)
			}
		});
		if (!res.ok) return false;
		const data = await res.json().catch(() => null);
		return data?.ok === true;
	} catch {
		return false;
	}
}

//#endregion
//#region src/shared/whisper.ts
/** 碎碎念字幕浮层：脱离 React 生命周期，直接挂 body，位置跟随宠物根节点 */
const WHISPER_SUBTITLE_BOX_FIELDS = ["left", "top", "width", "height"];
let whisperSubtitleHost = null;
let whisperSubtitleEl = null;
let whisperSubtitleTimer = 0;
let whisperSubtitleRaf = 0;
/** 缓存命中的宠物根节点；断开后自动重查（换形象会重建 DOM） */
let whisperSubtitleRoot = null;
/** 这口气泡归哪张宠物卡：A 卡卸载时不许摘掉 B 卡正在显示的字幕 */
let whisperSubtitleOwner = null;
/** 定位用的 DOM 根节点：归属靠稳定 token，位置才靠这张卡的根节点 */
let whisperSubtitleOwnerRoot = null;
/** 当前浮层上次实际写入的坐标、尺寸和 CSS 变量。 */
let whisperSubtitleStyles = {};
/** 这一口气泡的号：同一句字幕被重播时，旧音频的 ended/pause 不许收掉新气泡 */
let whisperSubtitleTake = 0;
function whisperSubtitleHostEl() {
	if (whisperSubtitleHost !== null && whisperSubtitleHost.isConnected) return whisperSubtitleHost;
	const host = document.createElement("div");
	host.setAttribute("data-dsh-pet-subtitle", "1");
	host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147482000";
	if (document.body) document.body.appendChild(host);
	whisperSubtitleHost = host;
	whisperSubtitleStyles = {};
	return host;
}
/** 把浮层方框钉到宠物根节点的实时矩形上。拖拽/抛飞/换形象/改模型大小坐标都会变，
*  所以显示期间每帧都要重算——只算一次就是「字幕停在原地」那个 bug。 */
function syncWhisperSubtitleBox() {
	const root = whisperSubtitleOwnerRoot !== null && whisperSubtitleOwnerRoot.isConnected ? whisperSubtitleOwnerRoot : whisperSubtitleRoot !== null && whisperSubtitleRoot.isConnected ? whisperSubtitleRoot : document.querySelector(".dsh-pet-root");
	if (root === null) return null;
	const rect = root.getBoundingClientRect();
	const style = whisperSubtitleHostEl().style;
	let refreshVars = root !== whisperSubtitleRoot;
	for (const key of WHISPER_SUBTITLE_BOX_FIELDS) {
		const value = rect[key];
		const last = whisperSubtitleStyles[key];
		// 和上次写入值比，忽略半像素内的抖动，也让缓慢拖动逐步累积到下一次写入。
		if (last !== void 0 && Math.abs(value - last) <= 0.5) continue;
		style[key] = value + "px";
		whisperSubtitleStyles[key] = value;
		if (key === "width") refreshVars = true;
	}
	if (refreshVars) {
		whisperSubtitleRoot = root;
		const css = window.getComputedStyle(root);
		const vars = {
			"--dsh-pet-size": css.getPropertyValue("--dsh-pet-size").trim() || rect.width + "px",
			"--dsh-pet-font-bubble": css.getPropertyValue("--dsh-pet-font-bubble").trim() || "21px"
		};
		for (const [key, value] of Object.entries(vars)) {
			if (whisperSubtitleStyles[key] === value) continue;
			style.setProperty(key, value);
			whisperSubtitleStyles[key] = value;
		}
	}
	return rect;
}
/** 跟随循环：标签页不可见时浏览器自己会暂停 rAF，不用额外开关 */
function whisperSubtitleFollow() {
	whisperSubtitleRaf = 0;
	if (whisperSubtitleEl === null || !whisperSubtitleEl.classList.contains("is-on")) return;
	syncWhisperSubtitleBox();
	whisperSubtitleRaf = window.requestAnimationFrame(whisperSubtitleFollow);
}
function startWhisperSubtitleFollow() {
	if (whisperSubtitleRaf !== 0) return;
	whisperSubtitleRaf = window.requestAnimationFrame(whisperSubtitleFollow);
}
function stopWhisperSubtitleFollow() {
	if (whisperSubtitleRaf !== 0) window.cancelAnimationFrame(whisperSubtitleRaf);
	whisperSubtitleRaf = 0;
}
/** 设定隐没定时器并让跟随循环跑起来；ms 非法或太短时退回 3600 */
function armWhisperSubtitleHide(ms) {
	window.clearTimeout(whisperSubtitleTimer);
	const hold = Number(ms);
	const plan = Number.isFinite(hold) && hold > 600 ? hold : 3600;
	whisperSubtitleTimer = window.setTimeout(() => {
		if (whisperSubtitleEl !== null) whisperSubtitleEl.classList.remove("is-on");
		stopWhisperSubtitleFollow();
		console.log("[dsh-pet] 字幕收起（计划 " + Math.round(plan) + "ms）");
	}, plan);
	startWhisperSubtitleFollow();
}
/** 浮层用的配图来源：显式 url 优先，否则按表情包名拼路径（与 WhisperBubble 同一口径）*/
function whisperSubtitleImage(image, url, assetRoot) {
	const href = String(url === null || url === void 0 ? "" : url).trim();
	const key = String(image === null || image === void 0 ? "" : image).trim();
	if (href !== "") return {
		src: href,
		alt: key !== "" ? key : href
	};
	if (key === "") return null;
	return {
		src: memeImageUrl(key, "/dsh-columbina-pet-7340", assetRoot),
		alt: key
	};
}
/** 把字幕贴到宠物头顶，ms 到点淡出。带 image/url 时按 WhisperBubble 的结构补一张表情包——
*  浮层接管渲染后这里只写了文本，配图就丢了（1.2.5 的回归），改成图文都在这儿拼。 */
function showWhisperSubtitle(text, ms, image, url, assetRoot, owner, ownerRoot, preview) {
	const body = String(text === null || text === void 0 ? "" : text);
	if (!body || typeof document === "undefined" || !document.body) return false;
	const host = whisperSubtitleHostEl();
	/* 记住这口气泡的主人（稳定 token，不是随时会被 React 置空的 DOM ref）；
	   根节点只用来定位。不传就退回「无主」，保持旧调用方行为 */
	whisperSubtitleOwner = owner != null ? owner : null;
	whisperSubtitleOwnerRoot = ownerRoot != null ? ownerRoot : null;
	if (syncWhisperSubtitleBox() === null) {
		console.warn("[dsh-pet] 找不到 .dsh-pet-root，碎碎念字幕无处安放");
		return false;
	}
	if (whisperSubtitleEl === null || !whisperSubtitleEl.isConnected) {
		whisperSubtitleEl = document.createElement("div");
		host.appendChild(whisperSubtitleEl);
	}
	const pic = whisperSubtitleImage(image, url, assetRoot);
	whisperSubtitleEl.className = "dsh-pet-bubble dsh-pet-whisper" + (preview || pic !== null ? " " + MEME_BUBBLE_CLASS : "") + " is-on";
	whisperSubtitleEl.textContent = body;
	if (preview) whisperSubtitleEl.prepend(preview);
	else if (pic !== null) {
		const img = document.createElement("img");
		img.className = MEME_IMG_CLASS;
		img.src = pic.src;
		img.alt = pic.alt;
		/* 图在上、字在下，与 WhisperBubble 的 children 顺序一致 */
		whisperSubtitleEl.insertBefore(img, whisperSubtitleEl.firstChild ?? null);
	}
	whisperSubtitleTake += 1;
	whisperSubtitleEl.__take = whisperSubtitleTake;
	armWhisperSubtitleHide(ms);
	return true;
}
function hideWhisperSubtitle(owner) {
	if (owner != null && whisperSubtitleOwner != null && owner !== whisperSubtitleOwner) return false;
	window.clearTimeout(whisperSubtitleTimer);
	if (whisperSubtitleEl !== null) whisperSubtitleEl.classList.remove("is-on");
	stopWhisperSubtitleFollow();
	return true;
}
/** 彻底收掉浮层：切显示模式（网页 → 桌面）或组件卸载时用。
*  只 remove("is-on") 是淡出，而宿主是挂在 document.body 上的、不随 React 卸载消失，
*  于是「网页端刚说完一句、切到桌面端，气泡还留在页面上，等它自己到点才没」。
*  这里直接摘元素、清定时器、把跟随循环停掉。 */
function clearWhisperSubtitleOverlay(owner) {
	if (owner != null && whisperSubtitleOwner != null && owner !== whisperSubtitleOwner) return false;
	window.clearTimeout(whisperSubtitleTimer);
	whisperSubtitleTimer = 0;
	stopWhisperSubtitleFollow();
	if (whisperSubtitleEl !== null) {
		whisperSubtitleEl.classList.remove("is-on");
		if (whisperSubtitleEl.parentNode) whisperSubtitleEl.parentNode.removeChild(whisperSubtitleEl);
	}
	whisperSubtitleEl = null;
	whisperSubtitleOwner = null;
	whisperSubtitleOwnerRoot = null;
	whisperSubtitleStyles = {};
	return true;
}
/** 元数据迟到时，只为本次播放的兜底字幕延长显示时间。 */
function extendWhisperSubtitle(take, ms) {
	const el = whisperSubtitleEl;
	if (el === null || !el.isConnected) return false;
	/* 认号不认字：同一句话被重播时，旧音频的 loadedmetadata 不许给新气泡续命 */
	if (!take || el.__take !== take) return false;
	const hold = Number(ms);
	if (!Number.isFinite(hold) || hold <= 600) return false;
	el.classList.add("is-on");
	armWhisperSubtitleHide(hold);
	return true;
}
/** 字幕跟音频同寿：每 250ms 按「还能播多久」重设隐没定时器。
*  loadedmetadata 一辈子只来一次，只要那一次 show() 没上字幕（seq 变了、自动播放被拦后补播、
*  或者兜底 2600ms 先挂了字幕），浮层就永远停在 3600ms——声音还在读、字先没。
*  这条路径不依赖任何一次性事件：音频只要在走就有 timeupdate，每一跳都把定时器推到
*  「音频结束 + 600ms」；文案对不上就撒手，免得旧音频把下一句收掉。 */
function trackWhisperSubtitleAudio(audio, text, take) {
	const body = String(text === null || text === void 0 ? "" : text);
	if (!body || !audio || typeof audio.addEventListener !== "function") return false;
	/* 认领靠「这次播放领到的那口气泡」的号，不靠文本相等：
	 * 同一句立刻重播时，旧音频的 ended/pause 会和下一句的 playing 挨得很近，
	 * 比文本会把新气泡收掉（实测旧 pause 比新 playing 早约 25ms）。 */
	const mine = Number(take) || (whisperSubtitleEl !== null ? whisperSubtitleEl.__take : 0);
	const owns = () => whisperSubtitleEl !== null && whisperSubtitleEl.isConnected && whisperSubtitleEl.__take === mine;
	let logged = false;
	let settled = false;
	/* 自然结束、取消、失败各自只结算一次 */
	const end = () => {
		if (settled) return;
		settled = true;
		/* 不归这次展示管的旧音频：只结算自己，别碰新字幕的定时器与跟随 */
		if (!owns()) return;
		window.clearTimeout(whisperSubtitleTimer);
		whisperSubtitleTimer = 0;
		hideWhisperSubtitle();
	};
	const align = () => {
		if (settled) return;
		if (audio.paused || audio.ended) return;
		if (!owns()) return;
		const total = Number(audio.duration);
		const now = Number(audio.currentTime) || 0;
		const left = Number.isFinite(total) ? (total - now) * 1000 : NaN;
		whisperSubtitleEl.classList.add("is-on");
		/* 时长已知就锚到「音频结束 + 600ms」；拿不到（Ogg 流常见的 Infinity，旧代码会静默退回
		 * 3600ms = 字幕先没、声音还在读）就 1.5 秒续一次——音频只要在走，timeupdate 每 250ms
		 * 就会把它推回去，停播（暂停/结束）后 1.5 秒自然收。 */
		if (Number.isFinite(left) && left > 0) armWhisperSubtitleHide(left + 600);
		else armWhisperSubtitleHide(1500);
		if (!logged) {
			logged = true;
			console.log("[dsh-pet] 字幕跟音频 duration=" + (Number.isFinite(total) ? total.toFixed(2) + "s" : "未知") + " 「" + (body.length > 14 ? body.slice(0, 14) + "…" : body) + "」");
		}
	};
	/* 开口：真正开始出声才挂字幕（入队与 loadedmetadata 都可能早于出声） */
	audio.addEventListener("playing", () => {
		if (settled || !owns()) return;
		/* 兜底字幕已经收起后，旧音频迟到的 playing 可能先被播放监听 pause；同一次事件里这里再点
		 * is-on 就会闪一帧。paused 或取消标记在，就不许把字幕重新点亮（6.2sol 第二十九批复核 4）。 */
		if (audio.paused || audio.__webGuardCancelled) return;
		whisperSubtitleEl.classList.add("is-on");
	}, { once: true });
	/* 收尾：播放任务结束（原声是一句一个文件，ended 即整句结束） */
	audio.addEventListener("ended", end, { once: true });
	audio.addEventListener("error", end, { once: true });
	/* 取消会先来一个 pause；自然结束时 pause 紧挨着 ended，两者都走同一个幂等结算 */
	audio.addEventListener("pause", end, { once: true });
	audio.addEventListener("timeupdate", align);
	align();
	return true;
}
function whisperBubbleView(state) {
	if (state.ok) return [{
		role: "label",
		text: state.text
	}];
	const msg = state.reason === "provider-missing" ? "当前对话未配置模型，碎碎念不可用" : "碎碎念生成失败" + (state.message ? "：" + state.message : "");
	return [{
		role: "label",
		text: msg
	}];
}
function memeImageUrl(name, base = "/dsh-columbina-pet-7340", assetRoot = "") {
	const root = String(assetRoot ?? "").trim();
	const prefix = root ? "/pic/memes/" + encodeURIComponent(root) : "/pic/memes";
	return base + prefix + "/" + encodeURIComponent(name) + ".png";
}
const MEME_IMG_CLASS = "pet-bub-img";
const MEME_BUBBLE_CLASS = "has-img";
const MEME_BUBBLE_CSS = [".pet-bub-img{--m:var(--f,calc(var(--dsh-pet-size,var(--pet-size,462px))*0.0455));display:block;width:calc(var(--m)*7.4725);max-width:100%;height:auto;border-radius:calc(var(--m)*0.5714);margin:0 auto calc(var(--m)*0.3736);object-fit:cover;pointer-events:none;user-select:none}", ".pet-bubble.has-img,.dsh-pet-bubble.has-img{min-width:0}"].join("");
/** 只注入一次（两端共用；页面已有同一标记则跳过） */
let memeCssInjected = false;
function injectMemeBubbleCss() {
	if (memeCssInjected || typeof document === "undefined") return;
	memeCssInjected = true;
	if (document.querySelector("style[data-plugin-css=\"dsh-pet/meme-bubble\"]") !== null) return;
	const tag = document.createElement("style");
	tag.dataset.plugin = "dsh-pet";
	tag.dataset.pluginCss = "dsh-pet/meme-bubble";
	tag.textContent = MEME_BUBBLE_CSS;
	document.head.appendChild(tag);
}

//#endregion
//#region src/client/bubble.ts
/** 气泡内联样式：白色半透明圆润泡 + 底部小尾巴指向宠物；字体用上首软糖体（本地打包，稳定）。
* 尺寸分两类锚点：
*  - 气泡**盒子**（宽上下限/内边距/圆角/尾巴/阴影/行间距/角标）锚在字号 `--f` 上（em 语义）：
*    字号调大盒子同步变大，文字永远装得下——不再出现「字长大了、框没长」把文字顶出白底；
*  - 气泡**位置**（bottom 偏移）仍锚在 `--dsh-pet-size`，保证气泡始终贴在宠物头顶同一点。
* 系数 = 原系数 ÷ 0.0455（原字号系数），故默认 462px 宠物 / 21px 字号下与改造前逐像素一致：
* ×0.0455 → 1em、最小宽 0.26 → 5.7143、最大宽 0.5 → 10.989 等。
* 字号：正文取 --dsh-pet-font-bubble（两端按该宠物尺寸算好注入，见 shared/fonts.ts 的 resolveFontPx）；
* 气泡内其余层级按「相对正文的比例」派生——故统一先定义局部变量 --f = 正文最终字号，
* 子元素经自定义属性继承取用；变量未注入时 --f 回退到原表达式，行为与改造前逐像素一致。
* 换行：正文不锁 nowrap，折行只在内容真的超过宽度上限时才发生（见下一条）。
* 宽度为什么必须写 width:max-content：气泡是 left:50% 的绝对定位盒，它的「可用宽度」只有包含块的一半
* （= 宠物宽度的一半），shrink-to-fit 会先被这道墙卡死——max-width 调多大都不生效，字号一大就折行/顶出。
* 写 width:max-content 后盒子先按内容取宽，再由 max-width 收口（= min(字号口径上限, 包含块 100%)），
* 「字变大 → 框变宽」才真正生效，且永不超过宠物本身宽度（桌面窗口只比宠物大一圈，超了会被裁）。
* 断词用 break-word 而非 anywhere：只在整词放不下时才断，不会把 85% / ¥12.34 这类数字拆到两行。 */
const bubbleCss = [
	"@font-face{font-family:\"ShangshouSoftCandy\";src:url(\"/dsh-columbina-pet-7340/font/上首软糖体.ttf\") format(\"truetype\");font-display:swap;font-weight:400}",
	".dsh-pet-bubble{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(100% - var(--dsh-pet-size)*0.108);width:max-content;min-width:calc(var(--f)*5.7143);max-width:min(calc(var(--f)*16),100%);box-sizing:content-box;padding:calc(var(--f)*0.4835) calc(var(--f)*0.6593);border-radius:calc(var(--f)*0.7692);background:rgba(255,255,255,.92);--f0:var(--dsh-pet-font-bubble,calc(var(--dsh-pet-size)*0.0455));--f:var(--f0);color:#2b2b2b;font-family:var(--dsh-pet-font-family,\"ShangshouSoftCandy\",\"Yuanti SC\",\"YouYuan\",\"幼圆\",\"Comic Sans MS\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif);font-size:var(--f);line-height:1.6;z-index:3;pointer-events:none;box-shadow:0 calc(var(--f)*0.1978) calc(var(--f)*0.7692) rgba(0,0,0,.14),0 1px 3px rgba(0,0,0,.08);backdrop-filter:blur(6px);opacity:0;transition:opacity .25s ease;white-space:normal;overflow-wrap:break-word}",
	".dsh-pet-bubble::after{content:\"\";position:absolute;left:50%;bottom:calc(var(--f)*-0.3736);transform:translateX(-50%);border:calc(var(--f)*0.3736) solid transparent;border-top-color:rgba(255,255,255,.92);border-bottom:none}",
	".dsh-pet-bubble.is-on{opacity:1}",
	".dsh-pet-bubble.dsh-pet-whisper{font-size:calc(var(--f)*0.7473);min-width:calc(var(--f)*2.1978);max-width:min(calc(var(--f)*10.989),100%)}",
	".dsh-pet-bubble .pet-bub-title{font-size:calc(var(--f)*0.7692);color:rgba(43,43,43,.6);margin-bottom:calc(var(--f)*0.1978)}",
	".dsh-pet-bubble .pet-bub-row{display:flex;justify-content:space-between;gap:calc(var(--f)*0.6593);flex-wrap:wrap}",
	".dsh-pet-bubble .pet-bub-row>span{white-space:nowrap}",
	".dsh-pet-bubble .pet-bub-sub{font-size:calc(var(--f)*0.7692);color:rgba(43,43,43,.6)}",
	".dsh-pet-bubble .pet-bub-val{font-variant-numeric:tabular-nums;font-weight:650;color:#1f1f1f}",
	".dsh-pet-bubble .pet-bub-err{color:#d94f3d;font-size:calc(var(--f)*0.7692)}",
	".dsh-pet-bubble .pet-bub-tag{margin-left:calc(var(--f)*0.2857);font-size:calc(var(--f)*0.4835);color:rgba(43,43,43,.55);border:1px solid rgba(43,43,43,.25);border-radius:calc(var(--f)*0.2857);padding:0 calc(var(--f)*0.1978);vertical-align:1px}",
	".dsh-pet-bubble .pet-bub-tier{font-weight:700}",
	".dsh-pet-bubble .pet-bub-tier-peak{color:#e53935}",
	".dsh-pet-bubble .pet-bub-tier-idle{color:#2e9e4f}",
	".dsh-pet-bubble.is-clickable{pointer-events:auto;cursor:pointer}",
	".dsh-pet-bubble.is-expanded{--f:calc(var(--f0)*0.6);width:min(calc(var(--f)*21),100%);max-width:100%}",
	".dsh-pet-bubble.is-on.is-fading{opacity:0}",
	".dsh-pet-bubble .pet-bub-quota{display:flex;align-items:center;gap:calc(var(--f)*0.4);margin:calc(var(--f)*0.13) 0}",
	".dsh-pet-bubble .pet-bub-quota-label{flex:none;min-width:calc(var(--f)*1.9);font-size:calc(var(--f)*0.7692);color:rgba(43,43,43,.6)}",
	".dsh-pet-bubble .pet-bub-quota-bar{flex:1 1 auto;height:calc(var(--f)*0.5);border-radius:calc(var(--f)*0.25);background:rgba(43,43,43,.12);overflow:hidden}",
	".dsh-pet-bubble .pet-bub-quota-fill{display:block;height:100%;border-radius:inherit;background:#2e9e4f}",
	".dsh-pet-bubble .pet-bub-quota-fill.pet-bub-quota-warn{background:#e8952f}",
	".dsh-pet-bubble .pet-bub-quota-fill.pet-bub-quota-crit{background:#e53935}",
	".dsh-pet-bubble .pet-bub-quota-used{flex:none;min-width:calc(var(--f)*2.2);text-align:right;font-variant-numeric:tabular-nums;font-weight:650;color:#1f1f1f}",
	".dsh-pet-bubble .pet-bub-quota-reset{flex:none;min-width:calc(var(--f)*2.6);text-align:right;font-size:calc(var(--f)*0.7692);color:rgba(43,43,43,.6)}"
].join("\n");
/** 只注入一次 */
function injectBubbleCss() {
	if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"dsh-pet/bubble\"]") === null) {
		const tag = document.createElement("style");
		tag.dataset.plugin = "dsh-pet";
		tag.dataset.pluginCss = "dsh-pet/bubble";
		tag.textContent = bubbleCss;
		document.head.appendChild(tag);
	}
}
/** 行数据 → React 节点（shared 视图的薄壳） */
function rowsToNodes(h, rows) {
	if (rows.some((r) => r.role === "tier")) return h("div", {
		className: "pet-bub-row",
		children: rows.map((r, i) => {
			if (r.role === "quota") return null;
			if (r.role === "tier") return h("span", {
				key: i,
				className: "pet-bub-tier pet-bub-tier-" + r.tier,
				children: r.text
			});
			return h("span", {
				key: i,
				children: r.text
			});
		})
	});
	return rows.map((r, i) => {
		if (r.role === "quota") return h("div", {
			key: i,
			className: "pet-bub-quota",
			children: [
				h("span", {
					key: "label",
					className: "pet-bub-quota-label",
					children: r.label
				}),
				h("span", {
					key: "bar",
					className: "pet-bub-quota-bar",
					children: h("i", {
						className: "pet-bub-quota-fill pet-bub-quota-" + r.tone,
						style: { width: Math.max(0, Math.min(100, r.percent)) + "%" }
					})
				}),
				h("span", {
					key: "used",
					className: "pet-bub-quota-used",
					children: r.usedText
				}),
				h("span", {
					key: "reset",
					className: "pet-bub-quota-reset",
					children: r.resetText
				})
			]
		});
		if (r.role === "error") return h("div", {
			key: i,
			className: "pet-bub-err",
			children: r.text
		});
		if (r.role === "sub") return h("div", {
			key: i,
			className: "pet-bub-row pet-bub-sub",
			children: r.text
		});
		return h("div", {
			key: i,
			className: "pet-bub-row",
			children: r.text
		});
	});
}
/** 展开/收起时换内容的等待时长（ms）：与 .dsh-pet-bubble 的 opacity 过渡同为 .25s，
*  淡出走完后才换内容，否则内容会在半透明时被替换 = 看得见的硬切 */
const BALANCE_FADE_MS = 250;
function makeBalanceBubble(rt) {
	const { h, useState, useEffect } = rt;
	injectBubbleCss();
	return function BalanceBubble({ state, on, expanded, onToggle }) {
		const [full, setFull] = useState(false);
		const [fading, setFading] = useState(false);
		useEffect(() => {
			if (expanded === full) return;
			setFading(true);
			const timer = window.setTimeout(() => {
				setFull(expanded);
				setFading(false);
			}, BALANCE_FADE_MS);
			return () => window.clearTimeout(timer);
		}, [expanded, full]);
		const rows = full ? balanceDetailView(state) : balanceBubbleView(state);
		const clickable = state.ok && state.shape === "windows";
		const wrap = state.ok ? "" : " dsh-pet-whisper";
		return h("div", {
			className: "dsh-pet-bubble" + wrap + (on ? " is-on" : "") + (clickable ? " is-clickable" : "") + (full ? " is-expanded" : "") + (fading ? " is-fading" : ""),
			onClick: clickable ? (e) => {
				e.stopPropagation();
				onToggle();
			} : void 0,
			children: rowsToNodes(h, rows)
		});
	};
}
function makeWhisperBubble(rt) {
	const { h } = rt;
	injectBubbleCss();
	injectMemeBubbleCss();
	return function WhisperBubble({ text, image, url, assetRoot, on }) {
		const rows = whisperBubbleView({
			ok: true,
			text,
			ts: 0
		});
		const key = String(image ?? "").trim();
		const href = String(url ?? "").trim();
		const src = href || (key ? memeImageUrl(key, "/dsh-columbina-pet-7340", assetRoot) : "");
		return h("div", {
			className: "dsh-pet-bubble dsh-pet-whisper" + (src ? " " + MEME_BUBBLE_CLASS : "") + (on ? " is-on" : ""),
			children: src ? [h("img", {
				key: "img",
				className: MEME_IMG_CLASS,
				src,
				alt: key || href
			}), rowsToNodes(h, rows)] : rowsToNodes(h, rows)
		});
	};
}

//#endregion
//#region src/shared/constants.ts
const CANVAS_H = 360;
const FEET_Y = 330;
const HIT_BOX = {
	x0: 200,
	y0: 50,
	x1: 440,
	y1: 335
};
const DRAG_THRESHOLD = 5;
const SLINGSHOT_DOUBLE_MS = 200;
const PET_REF_WIDTH = 462;
const ANIMATION_EXT = ".webm";

//#endregion
//#region src/shared/score.ts
const SCORE_MIN_SPEED = 400;
/** 每 100 px/s 记 1 分（基准尺寸 462px 下） */
const SCORE_SPEED_PER_POINT = 100;
const clickScore = (speed, size) => {
	if (speed <= 0 || size <= 0) return 0;
	return Math.max(1, Math.round(speed / SCORE_SPEED_PER_POINT * (PET_REF_WIDTH / size)));
};

//#endregion
//#region src/shared/score-popup.ts
const SCORE_POPUP_DURATION_MS = 2200;
const SCORE_POPUP_CSS = [
	".dsh-pet-score{position:fixed;z-index:2147483002;min-width:120px;text-align:center;",
	"background:rgba(255,255,255,.97);border:1px solid rgba(255,179,0,.35);border-radius:12px;",
	"box-shadow:0 10px 32px rgba(0,0,0,.22);padding:8px 16px 9px;user-select:none;pointer-events:auto;",
	"font-family:var(--dsh-pet-font-family,'ShangshouSoftCandy','Yuanti SC','YouYuan','幼圆','Comic Sans MS','PingFang SC','Microsoft YaHei',sans-serif);}",
	".dsh-pet-score.is-in{animation:dshPetScorePop .28s ease}",
	".dsh-pet-score-val{font-size:22px;line-height:1.25;font-weight:700;color:#ff8f00;font-variant-numeric:tabular-nums}",
	".dsh-pet-score-sub{font-size:11px;line-height:1.4;color:rgba(43,43,43,.6);margin-top:2px;white-space:nowrap}",
	".dsh-pet-score-burst{position:fixed;inset:0;pointer-events:none;z-index:2147483002}",
	".dsh-pet-score-particle{position:absolute;border-radius:50%;pointer-events:none}",
	"@keyframes dshPetScorePop{from{transform:scale(.6);opacity:0}to{transform:scale(1);opacity:1}}"
].join("");
/** 粒子只注入一次（同 CHAT_CSS 的 injectChatCss 模式） */
let scoreCssInjected = false;
function injectScoreCss() {
	if (scoreCssInjected || typeof document === "undefined") return;
	scoreCssInjected = true;
	const tag = document.createElement("style");
	tag.dataset.plugin = "dsh-pet";
	tag.dataset.pluginCss = "dsh-pet/score";
	tag.textContent = SCORE_POPUP_CSS;
	document.head.appendChild(tag);
}
/** 粒子数量 */
const BURST_COUNT = 20;
/** 初速范围（px/s） */
const BURST_SPEED_MIN = 120;
const BURST_SPEED_MAX = 460;
/** 重力（px/s²）：粒子向上喷出后回落 */
const BURST_GRAVITY = 700;
/** 单粒子寿命范围（ms） */
const BURST_LIFE_MIN = 500;
const BURST_LIFE_MAX = 900;
/** 粒子半径范围（px） */
const BURST_RADIUS_MIN = 3;
const BURST_RADIUS_MAX = 7;
/** 暖色盘（积分/庆祝感） */
const BURST_COLORS = [
	"#ffb300",
	"#ff8f00",
	"#ff7043",
	"#f4511e",
	"#ffc400",
	"#ffd54f",
	"#ef5350"
];
function spawnScoreBurst(x, y) {
	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	injectScoreCss();
	const root = document.createElement("div");
	root.className = "dsh-pet-score-burst";
	document.body.appendChild(root);
	const parts = [];
	for (let i = 0; i < BURST_COUNT; i++) {
		const angle = Math.random() * Math.PI * 2;
		const speed = BURST_SPEED_MIN + Math.random() * (BURST_SPEED_MAX - BURST_SPEED_MIN);
		const r = BURST_RADIUS_MIN + Math.random() * (BURST_RADIUS_MAX - BURST_RADIUS_MIN);
		const el = document.createElement("div");
		el.className = "dsh-pet-score-particle";
		el.style.left = x + "px";
		el.style.top = y + "px";
		el.style.width = r * 2 + "px";
		el.style.height = r * 2 + "px";
		el.style.background = BURST_COLORS[Math.floor(Math.random() * BURST_COLORS.length)];
		root.appendChild(el);
		parts.push({
			el,
			vx: Math.cos(angle) * speed,
			vy: Math.sin(angle) * speed - 80,
			t0: performance.now(),
			life: BURST_LIFE_MIN + Math.random() * (BURST_LIFE_MAX - BURST_LIFE_MIN)
		});
	}
	const step = () => {
		const now = performance.now();
		let alive = false;
		for (const p of parts) {
			const tSec = (now - p.t0) / 1e3;
			const lifeRatio = (now - p.t0) / p.life;
			if (lifeRatio >= 1) continue;
			alive = true;
			p.el.style.transform = "translate(" + p.vx * tSec + "px," + (p.vy * tSec + .5 * BURST_GRAVITY * tSec * tSec) + "px)";
			p.el.style.opacity = String(Math.max(0, 1 - lifeRatio));
		}
		if (alive) requestAnimationFrame(step);
		else root.remove();
	};
	requestAnimationFrame(step);
}
function mountScorePopup(opts) {
	injectScoreCss();
	const x = opts.x;
	const y = opts.y;
	const root = document.createElement("div");
	root.className = "dsh-pet-score";
	const val = document.createElement("div");
	val.className = "dsh-pet-score-val";
	val.textContent = "+" + opts.score;
	const sub = document.createElement("div");
	sub.className = "dsh-pet-score-sub";
	sub.textContent = "速度 " + Math.round(opts.speed) + " · 大小 " + Math.round(opts.size);
	root.appendChild(val);
	root.appendChild(sub);
	document.body.appendChild(root);
	const rr = root.getBoundingClientRect();
	root.style.left = Math.max(4, Math.min(x - rr.width / 2, window.innerWidth - rr.width - 4)) + "px";
	root.style.top = Math.max(4, y - rr.height - 14) + "px";
	root.offsetWidth;
	root.classList.add("is-in");
	let closed = false;
	let timer = null;
	const close = () => {
		if (closed) return;
		closed = true;
		if (timer !== null) window.clearTimeout(timer);
		timer = null;
		document.removeEventListener("mousedown", onDocPointerDown, true);
		document.removeEventListener("keydown", onDocKeyDown, true);
		root.remove();
		if (opts.onClose) opts.onClose();
	};
	const mountedAt = performance.now();
	let graceConsumed = false;
	const onDocPointerDown = (e) => {
		if (closed) return;
		if (!graceConsumed) {
			graceConsumed = true;
			if (e.timeStamp - mountedAt < 300) return;
		}
		if (root.contains(e.target)) return;
		close();
	};
	const onDocKeyDown = (e) => {
		if (closed) return;
		if (e.key === "Escape") close();
	};
	document.addEventListener("mousedown", onDocPointerDown, true);
	document.addEventListener("keydown", onDocKeyDown, true);
	timer = window.setTimeout(close, SCORE_POPUP_DURATION_MS);
	return {
		el: root,
		close
	};
}

//#endregion
//#region src/shared/menu.ts
const displayMenuBranch = () => ({
	label: "显示位置",
	children: [
		{
			label: "仅网页",
			action: "set-display",
			display: "web"
		},
		{
			label: "仅桌面",
			action: "set-display",
			display: "desktop"
		},
		{
			label: "两者",
			action: "set-display",
			display: "both"
		},
		{
			label: "都不",
			action: "set-display",
			display: "none"
		}
	]
});
const MORE_MENU_LABEL = "更多";
function readMenuItems(data) {
	if (!data || typeof data !== "object") return [];
	const items = data.items;
	if (!Array.isArray(items)) return [];
	const out = [];
	for (const item of items) {
		if (!item || typeof item !== "object") continue;
		const owner = item.owner;
		const label = item.label;
		if (typeof owner === "string" && owner !== "" && typeof label === "string" && label !== "") out.push({
			owner,
			label
		});
	}
	return out;
}
function buildMoreBranch(items) {
	const groups = new Map();
	for (const item of items) {
		const list = groups.get(item.owner);
		if (list) list.push(item.label);
		else groups.set(item.owner, [item.label]);
	}
	const children = [];
	for (const [owner, labels] of groups) if (labels.length === 1) children.push({
		label: labels[0],
		action: "third-party",
		owner
	});
	else children.push({
		label: owner,
		children: labels.map((label) => ({
			label,
			action: "third-party",
			owner
		}))
	});
	return children.length > 0 ? {
		label: MORE_MENU_LABEL,
		children
	} : null;
}
/** 事件名 → 分类标签（无映射时用事件名本身） */
const EVENT_LABELS = {
	balance: "余额档位",
	whisper: "碎碎念",
	workStatus: "工作状态"
};
const leaf = (anim) => ({
	label: anim,
	anim
});
function buildMenuTree(animations) {
	const groups = [];
	const pools = [
		["待机", animations.idle],
		["转向", animations.turn],
		["拖拽", animations.drag],
		["点击回应", animations.clicks],
		["移动", animations.moves.actions.map((m) => m.name)]
	];
	for (const [label, pool] of pools) if (pool.length) groups.push({
		label,
		children: pool.map(leaf)
	});
	const cats = (animations.categories ?? []).filter((c) => c.actions.length > 0);
	for (const c of cats) groups.push({
		label: c.id,
		children: c.actions.map(leaf)
	});
	const events = animations.events ?? {};
	for (const key of Object.keys(events)) {
		const pool = events[key] ?? [];
		const names = [];
		for (const slot of pool) if (typeof slot === "string") names.push(slot);
		else names.push(...slot);
		if (names.length) groups.push({
			label: EVENT_LABELS[key] ?? key,
			children: names.map(leaf)
		});
	}
	if (!groups.length) return [];
	return [{
		label: "动作",
		children: groups
	}];
}
function isNoMirrorAnimation(categories, anim) {
	return (categories ?? []).some((c) => c.noMirror === true && c.actions.includes(anim));
}
const MENU_CSS = [
	".dsh-pet-menu{position:fixed;left:0;top:0;z-index:2147483000;color:#2b2b2b;font-size:13px;line-height:1.5;",
	"font-family:'Microsoft YaHei UI','Segoe UI','PingFang SC',sans-serif;user-select:none;pointer-events:auto}",
	".dsh-pet-menu,.dsh-pet-menu *{box-sizing:border-box}",
	".dsh-pet-menu-column{position:absolute;min-width:150px;max-width:300px;padding:4px;",
	"background:rgba(255,255,255,.98);border:1px solid rgba(0,0,0,.12);border-radius:8px;",
	"box-shadow:0 8px 28px rgba(0,0,0,.2);max-height:min(62vh,460px);overflow-y:auto;",
	"scrollbar-width:thin;scrollbar-color:rgba(0,0,0,.22) transparent}",
	".dsh-pet-menu-column::-webkit-scrollbar{width:8px;height:8px}",
	".dsh-pet-menu-column::-webkit-scrollbar-track{background:transparent}",
	".dsh-pet-menu-column::-webkit-scrollbar-thumb{background:rgba(0,0,0,.16);border-radius:4px;",
	"border:2px solid transparent;background-clip:content-box}",
	".dsh-pet-menu-column::-webkit-scrollbar-thumb:hover{background:rgba(43,99,255,.4);",
	"border:2px solid transparent;background-clip:content-box}",
	".dsh-pet-menu-column::-webkit-scrollbar-corner{background:transparent}",
	".dsh-pet-menu-item{position:relative;display:flex;align-items:center;justify-content:space-between;",
	"gap:14px;padding:5px 12px;border-radius:6px;white-space:nowrap;cursor:default}",
	".dsh-pet-menu-item:hover{background:rgba(43,99,255,.14)}",
	".dsh-pet-menu-item>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis}",
	".dsh-pet-menu-hint{color:#9aa0a6;font-size:12px;flex:none;white-space:nowrap}",
	".dsh-pet-menu-arrow{color:#9aa0a6;font-size:12px;flex:none}"
].join("");
function isBranchNode(n) {
	return "children" in n && Array.isArray(n.children);
}
function mountContextMenu(opts) {
	const { tree, x, y, onAction, onClose, clamp } = opts;
	const c = clamp && Number.isFinite(clamp.x + clamp.y + clamp.w + clamp.h) ? clamp : {
		x: 0,
		y: 0,
		w: window.innerWidth,
		h: window.innerHeight
	};
	const root = document.createElement("div");
	root.className = "dsh-pet-menu";
	root.style.left = "0px";
	root.style.top = "0px";
	root.addEventListener("contextmenu", (e) => e.preventDefault());
	let closed = false;
	/** 每个面板当前展开的子面板（无 = 未展开）；hideChain 会沿链清除 */
	const openChild = new Map();
	/** 指针整体离开菜单树的兜底关闭定时器（root mouseover 重新进入即取消） */
	let leaveTimer = null;
	/** 关闭某面板及其后代面板整条链（display:none + 清 openChild 链） */
	const hideChain = (panel) => {
		panel.style.display = "none";
		const child = openChild.get(panel);
		if (child) {
			openChild.delete(panel);
			hideChain(child);
		}
	};
	/** 把面板显示在触发项旁边：右缘展开，贴右/下边缘自动翻转夹取（在 clamp 矩形内） */
	const showPanel = (panel, item) => {
		const rect = item.getBoundingClientRect();
		panel.style.left = "";
		panel.style.top = "";
		panel.style.display = "block";
		let left = rect.right + 4;
		if (left + panel.offsetWidth > c.x + c.w - 4) left = rect.left - panel.offsetWidth - 4;
		left = Math.max(c.x + 4, left);
		let top = rect.top;
		if (top + panel.offsetHeight > c.y + c.h - 4) top = Math.max(c.y + 4, c.y + c.h - 4 - panel.offsetHeight);
		panel.style.left = left + "px";
		panel.style.top = top + "px";
	};
	/** 构建一层面板（nodes 列表）；分支项的子面板**平级**挂到 root 下，不嵌套。
	*  面板自身先入 DOM、子面板随后入 → 层级越深绘制越靠上（子菜单盖在父菜单上层）。 */
	const buildPanel = (nodes) => {
		const panel = document.createElement("div");
		panel.className = "dsh-pet-menu-column";
		panel.style.display = "none";
		if (clamp) panel.style.maxHeight = Math.min(460, Math.max(120, c.h - 16)) + "px";
		root.appendChild(panel);
		for (const node of nodes) {
			const item = document.createElement("div");
			item.className = "dsh-pet-menu-item";
			if (isBranchNode(node)) {
				item.classList.add("dsh-pet-menu-branch");
				const label = document.createElement("span");
				label.textContent = node.label;
				const arrow = document.createElement("span");
				arrow.className = "dsh-pet-menu-arrow";
				arrow.textContent = "▸";
				item.appendChild(label);
				item.appendChild(arrow);
				const childPanel = buildPanel(node.children);
				item.addEventListener("mouseenter", () => {
					const prev = openChild.get(panel);
					if (prev && prev !== childPanel) hideChain(prev);
					openChild.set(panel, childPanel);
					showPanel(childPanel, item);
				});
			} else {
				const label = document.createElement("span");
				label.textContent = node.label;
				item.appendChild(label);
				if (node.hint) {
					const hint = document.createElement("span");
					hint.className = "dsh-pet-menu-hint";
					hint.textContent = node.hint;
					item.appendChild(hint);
				}
				item.addEventListener("click", (e) => {
					e.preventDefault();
					e.stopPropagation();
					if (closed) return;
					close();
					onAction(node);
				});
			}
			panel.appendChild(item);
		}
		return panel;
	};
	const rootPanel = buildPanel(tree);
	rootPanel.style.display = "block";
	document.body.appendChild(root);
	rootPanel.style.left = "";
	rootPanel.style.top = "";
	const rw = rootPanel.offsetWidth;
	const rh = rootPanel.offsetHeight;
	rootPanel.style.left = Math.max(c.x + 4, Math.min(x, c.x + c.w - rw - 4)) + "px";
	rootPanel.style.top = Math.max(c.y + 4, Math.min(y, c.y + c.h - rh - 4)) + "px";
	root.addEventListener("mouseleave", () => {
		if (leaveTimer !== null) window.clearTimeout(leaveTimer);
		leaveTimer = window.setTimeout(() => {
			leaveTimer = null;
			close();
		}, 200);
	});
	root.addEventListener("mouseover", () => {
		if (leaveTimer !== null) {
			window.clearTimeout(leaveTimer);
			leaveTimer = null;
		}
	});
	const onDocPointerDown = (e) => {
		if (closed) return;
		if (root.contains(e.target)) return;
		close();
	};
	const onDocKeyDown = (e) => {
		if (closed) return;
		if (e.key === "Escape") close();
	};
	document.addEventListener("mousedown", onDocPointerDown, true);
	document.addEventListener("keydown", onDocKeyDown, true);
	const close = () => {
		if (closed) return;
		closed = true;
		if (leaveTimer !== null) window.clearTimeout(leaveTimer);
		leaveTimer = null;
		document.removeEventListener("mousedown", onDocPointerDown, true);
		document.removeEventListener("keydown", onDocKeyDown, true);
		root.remove();
		if (onClose) onClose();
	};
	return {
		el: root,
		close
	};
}

//#endregion
//#region src/shared/tooltip.ts
const TOOLTIP_CLASS = "pet-tooltip";
const TOOLTIP_GAP_RATIO = .022;
function tooltipPlacement(cursor, tip, bounds, gap) {
	const clamp = (v, lo, hi) => hi < lo ? lo : Math.min(Math.max(v, lo), hi);
	const rightMax = bounds.x + bounds.w;
	const bottomMax = bounds.y + bounds.h;
	let x = cursor.x + gap;
	if (x + tip.w > rightMax) x = cursor.x - gap - tip.w;
	x = clamp(x, bounds.x, rightMax - tip.w);
	let y = cursor.y + gap;
	if (y + tip.h > bottomMax) y = cursor.y - gap - tip.h;
	y = clamp(y, bounds.y, bottomMax - tip.h);
	return {
		x,
		y
	};
}
const TOOLTIP_CSS = [
	".pet-tooltip{",
	"position:fixed;left:0;top:0;",
	"max-width:calc(var(--dsh-pet-size,var(--pet-size,462px))*0.8);",
	"padding:calc(var(--dsh-pet-size,var(--pet-size,462px))*0.010) calc(var(--dsh-pet-size,var(--pet-size,462px))*0.021);",
	"border-radius:calc(var(--dsh-pet-size,var(--pet-size,462px))*0.016);",
	"background:rgba(255,255,255,.96);color:#1f1f1f;",
	"border:1px solid rgba(0,0,0,.12);",
	"font-family:var(--dsh-pet-font-family,\"ShangshouSoftCandy\",\"Yuanti SC\",\"YouYuan\",\"幼圆\",\"Comic Sans MS\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif);",
	"font-size:var(--dsh-pet-font-tip,calc(var(--dsh-pet-size,var(--pet-size,462px))*0.026));line-height:1.4;",
	"white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
	"box-shadow:0 calc(var(--dsh-pet-size,var(--pet-size,462px))*0.004) calc(var(--dsh-pet-size,var(--pet-size,462px))*0.013) rgba(0,0,0,.18);",
	"opacity:0;transition:opacity .12s ease;pointer-events:none;z-index:2}",
	".pet-tooltip.is-on{opacity:1}"
].join("");

//#endregion
//#region src/shared/chat.ts
const SEND_TIMEOUT_MS = 6e4;
/**
 * 输入法还在上屏时按回车是「确认候选词」，不是发送。
 * Chromium 在上屏那一下会给 keydown 带上 isComposing，keyCode 也固定是 229；
 * 两个都判：compositionend 有时先于 keydown 到达，那时 isComposing 已经是 false。
 */
function isImeComposing(e) {
	const ev = e && e.nativeEvent ? e.nativeEvent : e;
	return !!ev && (ev.isComposing === true || ev.keyCode === 229);
}
/** 韩语 Microsoft IME 会在同一次物理回车上补发第二个 keydown（key 是 Enter、keyCode 13、
 *  isComposing 已经 false）。记下上屏那一下的物理键，补发那下直接吞掉；
 *  标记要留到同一物理键的 keyup / 失焦（或按了别的键），不能吞一下就跑——
 *  按住不放时 repeat=true 的 13 会再来一次，提前清标记就漏过去了。 */
let imeEnterCode = "";
function noteImeEnter(e) {
	const ev = e && e.nativeEvent ? e.nativeEvent : e;
	if (ev && (ev.key === "Enter" || ev.key === "Process") && ev.keyCode === 229) imeEnterCode = String(ev.code || "Enter");
}
function consumeImeEnterResend(e) {
	const ev = e && e.nativeEvent ? e.nativeEvent : e;
	const code = String(ev && ev.code ? ev.code : "");
	if (imeEnterCode === "" || code !== imeEnterCode) return false;
	/* 不清标记：同一物理键按住不放时，repeat 的 13 会再来一次 */
	return true;
}
function clearImeEnter() {
	imeEnterCode = "";
}
async function sendChat(baseUrl, text) {
	const res = await fetch(baseUrl, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ text }),
		signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
	});
	const raw = await res.json().catch(() => null);
	if (!raw || typeof raw !== "object") throw new Error("dsh-pet: 对话响应非法");
	const o = raw;
	if (o.ok !== true) return {
		ok: false,
		reason: o.reason === "provider-missing" || o.reason === "generate-error" || o.reason === "config-error" ? o.reason : "bad-request",
		message: typeof o.message === "string" ? o.message : void 0
	};
	return { ok: true };
}
const CHAT_CSS = [
	".dsh-pet-chat{position:fixed;z-index:2147483001;width:160px;max-width:80vw;",
	"background:rgba(255,255,255,.98);border:1px solid rgba(0,0,0,.12);border-radius:10px;",
	"box-shadow:0 10px 32px rgba(0,0,0,.22);color:#2b2b2b;font-size:14px;line-height:1.5;",
	"font-family:var(--dsh-pet-font-family,'ShangshouSoftCandy','Yuanti SC','YouYuan','幼圆','Comic Sans MS','PingFang SC','Microsoft YaHei',sans-serif);",
	"user-select:none}",
	".dsh-pet-chat *{box-sizing:border-box}",
	".dsh-pet-chat-input{display:block;width:100%;border:none;outline:none;background:transparent;",
	"padding:8px 11px 9px;font-size:14px;line-height:1.45;color:#2b2b2b;font-family:inherit;",
	"resize:none;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}",
	".dsh-pet-chat-input::placeholder{color:rgba(43,43,43,.45)}",
	".dsh-pet-chat-input:disabled{opacity:.55}",
	".dsh-pet-chat-err{color:#d94f3d;font-size:12px;padding:0 12px 8px;white-space:pre-wrap;overflow-wrap:anywhere}"
].join("");
/** 输入框宽度自适应参数：初始小宽 → 随文本增宽 → 封顶后折行增高 */
const CHAT_MIN_W = 160;
const CHAT_MAX_W = 340;
const CHAT_H_PAD = 22;
let chatCssInjected = false;
function injectChatCss() {
	if (chatCssInjected || typeof document === "undefined") return;
	chatCssInjected = true;
	const tag = document.createElement("style");
	tag.dataset.plugin = "dsh-pet";
	tag.dataset.pluginCss = "dsh-pet/chat";
	tag.textContent = CHAT_CSS;
	document.head.appendChild(tag);
}
function mountChatDialog(opts) {
	injectChatCss();
	const { petId, surface, x, y, onSent, onClose, clamp } = opts;
	const baseUrl = opts.baseUrl ?? "/dsh-columbina-pet-7340/chat";
	const withPet = baseUrl + "?pet=" + encodeURIComponent(petId) + "&surface=" + surface;
	const c = clamp && Number.isFinite(clamp.x + clamp.y + clamp.w + clamp.h) ? clamp : {
		x: 0,
		y: 0,
		w: window.innerWidth,
		h: window.innerHeight
	};
	const root = document.createElement("div");
	root.className = "dsh-pet-chat";
	const input = document.createElement("textarea");
	input.className = "dsh-pet-chat-input";
	input.placeholder = "说点什么…";
	input.maxLength = 2e3;
	input.rows = 1;
	let measureCtx = null;
	const measureText = (text) => {
		const ctx = measureCtx ?? (measureCtx = document.createElement("canvas").getContext("2d"));
		ctx.font = getComputedStyle(input).font;
		return ctx.measureText(text).width;
	};
	const resizeInput = () => {
		const textW = measureText(input.value || " ");
		const w = Math.max(CHAT_MIN_W, Math.min(Math.ceil(textW + CHAT_H_PAD), CHAT_MAX_W));
		root.style.width = w + "px";
		input.style.height = "auto";
		input.style.height = Math.max(input.scrollHeight, 22) + "px";
	};
	input.addEventListener("input", resizeInput);
	resizeInput();
	const err = document.createElement("div");
	err.className = "dsh-pet-chat-err";
	err.style.display = "none";
	root.appendChild(input);
	root.appendChild(err);
	document.body.appendChild(root);
	resizeInput();
	const rr = root.getBoundingClientRect();
	root.style.left = Math.max(c.x + 4, Math.min(x, c.x + c.w - rr.width - 4)) + "px";
	root.style.top = Math.max(c.y + 4, Math.min(y, c.y + c.h - rr.height - 4)) + "px";
	let closed = false;
	let sending = false;
	const close = () => {
		if (closed) return;
		closed = true;
		document.removeEventListener("mousedown", onDocPointerDown, true);
		document.removeEventListener("keydown", onDocKeyDown, true);
		root.remove();
		if (onClose) onClose();
	};
	const onDocPointerDown = (e) => {
		if (closed) return;
		if (root.contains(e.target)) return;
		close();
	};
	const onDocKeyDown = (e) => {
		if (closed) return;
		if (e.key === "Escape") close();
	};
	document.addEventListener("mousedown", onDocPointerDown, true);
	document.addEventListener("keydown", onDocKeyDown, true);
	const doSend = () => {
		if (closed || sending) return;
		const text = input.value.trim();
		if (!text) return;
		sending = true;
		input.disabled = true;
		sendChat(withPet, text).then((state) => {
			if (state.ok) {
				close();
				if (onSent) onSent();
			} else {
				err.textContent = "对话失败：" + (state.message ?? state.reason);
				err.style.display = "block";
			}
		}).catch((e) => {
			err.textContent = "对话异常：" + String(e && e.message ? e.message : e);
			err.style.display = "block";
		}).finally(() => {
			sending = false;
			input.disabled = false;
			if (!closed) input.focus();
		});
	};
	input.addEventListener("keydown", (e) => {
		if (isImeComposing(e)) {
			noteImeEnter(e);
			return;
		}
		if (consumeImeEnterResend(e)) {
			e.preventDefault();
			return;
		}
		clearImeEnter();
		if (e.key === "Enter") {
			e.preventDefault();
			/* 按住回车不放会连发一串 keydown：补发闸只管输入法那一下，
			   这里显式忽略 repeat，别再连发消息。 */
			if (e.repeat === true) return;
			doSend();
		}
	});
	input.addEventListener("keyup", clearImeEnter);
	input.addEventListener("blur", clearImeEnter);
	input.focus();
	return {
		el: root,
		close
	};
}

//#endregion
//#region src/client/pose.ts
/** petId → 取当前实况的函数（PetCard 挂载时注册、卸载时摘除） */
const readers$1 = new Map();
function registerPose(petId, read) {
	readers$1.set(petId, read);
	return () => {
		if (readers$1.get(petId) === read) readers$1.delete(petId);
	};
}
function readPose(petId) {
	if (typeof petId !== "string" || petId === "") return null;
	const read = readers$1.get(petId);
	return read === void 0 ? null : read();
}

//#endregion
//#region src/client/progress.ts
/** petId → 取当前进度的函数（PetCard 挂载时注册、卸载时摘除） */
const readers = new Map();
function registerProgress(petId, read) {
	readers.set(petId, read);
	return () => {
		if (readers.get(petId) === read) readers.delete(petId);
	};
}
function readProgress(petId) {
	if (typeof petId !== "string" || petId === "") return null;
	const read = readers.get(petId);
	return read === void 0 ? null : read();
}

//#endregion
//#region pet/font-presets
const FONT_PRESETS = [
	{
		id: "candy",
		stack: "\"ShangshouSoftCandy\",\"Yuanti SC\",\"YouYuan\",\"幼圆\",\"Comic Sans MS\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
	},
	{
		id: "yahei",
		stack: "\"Microsoft YaHei\",\"PingFang SC\",sans-serif"
	},
	{
		id: "youyuan",
		stack: "\"YouYuan\",\"Yuanti SC\",sans-serif"
	},
	{
		id: "kaiti",
		stack: "\"KaiTi\",\"STKaiti\",serif"
	},
	{
		id: "simsun",
		stack: "\"SimSun\",\"Songti SC\",serif"
	},
	{
		id: "comic",
		stack: "\"Comic Sans MS\",\"Comic Sans\",cursive"
	},
	{
		id: "system",
		stack: "system-ui,sans-serif"
	}
];
const FONT_SIZE_MIN = 4;
const FONT_SIZE_MAX = 200;
const DEFAULT_FONT = {
	family: "candy",
	size: 21,
	followPet: true
};
function fontStackOf(id) {
	return (FONT_PRESETS.find((p) => p.id === id) ?? FONT_PRESETS[0]).stack;
}
const FONT_REF_SIZE = 462;
const BUBBLE_FONT_BASE_PX = .0455 * FONT_REF_SIZE;
const TIP_FONT_BASE_PX = .026 * FONT_REF_SIZE;
function resolveFontPx(font, size) {
	const own = Number(font?.size);
	const ratio = Number.isFinite(own) && own > 0 ? own / DEFAULT_FONT.size : 1;
	const w = Number(size);
	const follow = font?.followPet !== false;
	const scale = follow && Number.isFinite(w) && w > 0 ? w / FONT_REF_SIZE : 1;
	return {
		bubble: BUBBLE_FONT_BASE_PX * ratio * scale,
		tip: TIP_FONT_BASE_PX * ratio * scale
	};
}
//#endregion

//#region src/shared/physics.ts
const SPRING_K = 200;
const SPRING_C = 30;
const TRAIL_KEEP_MS = 200;
const RELEASE_WINDOW_MS = 150;
const RELEASE_STALE_MS = 150;
const MIN_SPAN_MS = 20;
const SEG_MIN_DT_MS = 8;
const DEAD_ZONE_SPEED = 500;
const MAX_THROW_SPEED = 3600;
const PEAK_WEIGHT = .5;
const ACCEL_REF = 8e3;
const ACCEL_GAIN_MAX = .6;
const GRAVITY = 1400;
const RESTITUTION = .78;
const GROUND_FRICTION = 2.5;
const DEFAULT_PHYSICS = {
	gravity: GRAVITY,
	restitution: RESTITUTION,
	groundFriction: GROUND_FRICTION,
	ceilingBounce: true,
	throwPower: 1,
	petCollision: false
};
const DEFAULT_THROW_POWER = 1;
const REST_VY = 40;
const REST_VX = 15;
const MAX_STEP_DT = .05;
const SQ_SQUASH = .55;
const SQ_DURATION_MS = 220;
const SQ_SOFT_SPEED = 300;
const SQ_HARD_SPEED = 1500;
const SQ_MAX_SQUASH = .55;
const landingSquash = (impactSpeed) => {
	const t = Math.min(Math.max((Math.abs(impactSpeed) - SQ_SOFT_SPEED) / (SQ_HARD_SPEED - SQ_SOFT_SPEED), 0), 1);
	return Math.min(.8, 1 - t * (1 - SQ_MAX_SQUASH));
};
const squashScale = (u, squash = SQ_SQUASH) => {
	if (u < .45) {
		const p$1 = u / .45;
		return 1 - (1 - squash) * p$1 * p$1;
	}
	const p = (u - .45) / .55;
	const c1 = 1.70158;
	const c3 = c1 + 1;
	const f = 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
	return Math.min(1.12, squash + (1 - squash) * Math.max(f, 0));
};
const throwBounds = (o) => {
	const h = o.size * 9 / 16;
	return {
		minX: -o.sideAllow,
		minY: 0,
		maxX: o.W - o.size + o.sideAllow,
		maxY: o.H - h
	};
};
//#endregion
//#region pet/throw-math
const trimTrail = (trail, now) => {
	const cutoff = now - TRAIL_KEEP_MS;
	let i = 0;
	while (i < trail.length && trail[i].t < cutoff) i++;
	return i === 0 ? trail : trail.slice(i);
};
const springStep = (v, x, target, dt, power = DEFAULT_THROW_POWER) => v + ((target - x) * SPRING_K - v * SPRING_C) * power * dt;
const softClampSpeed = (speed) => {
	if (speed <= 0) return 0;
	return MAX_THROW_SPEED * (1 - Math.exp(-speed / MAX_THROW_SPEED));
};
const THROW_SPEED_ANCHOR = 1200;
const throwVelocity = (angleDeg, power) => {
	const speed = softClampSpeed(power * THROW_SPEED_ANCHOR);
	const rad = angleDeg * Math.PI / 180;
	return {
		vx: Math.cos(rad) * speed,
		vy: -Math.sin(rad) * speed
	};
};
const SLINGSHOT_REF_RATIO = .6;
const slingshotRefDist = (size) => size > 0 ? size * SLINGSHOT_REF_RATIO : 0;
const slingshotPower = (dist, size) => {
	const ref = slingshotRefDist(size);
	if (!(ref > 0) || !(dist > 0) || !Number.isFinite(dist)) return 0;
	return dist / ref;
};
const pullAngle = (pullX, pullY) => Math.atan2(pullY, -pullX) * 180 / Math.PI;
const slingshotVelocity = (angleDeg, power, throwPower = DEFAULT_THROW_POWER) => {
	const speed = THROW_SPEED_ANCHOR * Math.max(0, power) * Math.max(0, throwPower);
	if (speed === 0) return {
		vx: 0,
		vy: 0
	};
	const rad = angleDeg * Math.PI / 180;
	return {
		vx: Math.cos(rad) * speed,
		vy: -Math.sin(rad) * speed
	};
};
const estimateReleaseVelocity = (trail, now, physics = DEFAULT_PHYSICS) => {
	if (trail.length === 0) return null;
	const last = trail[trail.length - 1];
	if (now - last.t > RELEASE_STALE_MS) return null;
	const win = trail.filter((s) => now - s.t <= RELEASE_WINDOW_MS);
	if (win.length < 2) return null;
	const t0 = win[0].t;
	const x0 = win[0].x;
	const y0 = win[0].y;
	const t1 = win[win.length - 1].t;
	const x1 = win[win.length - 1].x;
	const y1 = win[win.length - 1].y;
	const spanMs = t1 - t0;
	if (spanMs < MIN_SPAN_MS) return null;
	const baseVx = (x1 - x0) / spanMs * 1e3;
	const baseVy = (y1 - y0) / spanMs * 1e3;
	const baseSpeed = Math.hypot(baseVx, baseVy);
	if (baseSpeed < 1e-6) return null;
	const segSpeeds = [];
	let px = x0;
	let py = y0;
	let pt = t0;
	for (const s of win.slice(1)) {
		const dt = s.t - pt;
		if (dt >= SEG_MIN_DT_MS) {
			segSpeeds.push({
				speed: Math.hypot(s.x - px, s.y - py) / dt * 1e3,
				tEnd: s.t
			});
			px = s.x;
			py = s.y;
			pt = s.t;
		}
	}
	const peakSpeed = segSpeeds.length ? Math.max(...segSpeeds.map((v) => v.speed)) : baseSpeed;
	let accel = 0;
	if (segSpeeds.length >= 2) {
		const lastSeg = segSpeeds[segSpeeds.length - 1];
		const firstSeg = segSpeeds[0];
		accel = (lastSeg.speed - firstSeg.speed) / Math.max((lastSeg.tEnd - firstSeg.tEnd) / 1e3, MIN_SPAN_MS / 1e3);
	}
	const speedBeforeClamp = ((1 - PEAK_WEIGHT) * baseSpeed + PEAK_WEIGHT * peakSpeed) * (1 + Math.min(Math.max(accel, 0) / ACCEL_REF, 1) * ACCEL_GAIN_MAX);
	const speed = softClampSpeed(speedBeforeClamp) * physics.throwPower;
	if (speed < DEAD_ZONE_SPEED) return null;
	return {
		vx: baseVx / baseSpeed * speed,
		vy: baseVy / baseSpeed * speed
	};
};
const throwStep = (s, dtRaw, b, physics = DEFAULT_PHYSICS) => {
	const dt = Math.min(Math.max(dtRaw, 0), MAX_STEP_DT);
	let { x, y, vx, vy } = s;
	vy += physics.gravity * dt;
	x += vx * dt;
	y += vy * dt;
	let bounced = false;
	if (x < b.minX) {
		x = b.minX;
		vx = Math.abs(vx) * physics.restitution;
		bounced = true;
	} else if (x > b.maxX) {
		x = b.maxX;
		vx = -Math.abs(vx) * physics.restitution;
		bounced = true;
	}
	if (y < b.minY) {
		if (physics.ceilingBounce) {
			y = b.minY;
			vy = Math.abs(vy) * physics.restitution;
			bounced = true;
		}
	} else if (y >= b.maxY) {
		y = b.maxY;
		vx *= Math.max(0, 1 - physics.groundFriction * dt);
		if (Math.abs(vy) < REST_VY) vy = 0;
		else vy = -Math.abs(vy) * physics.restitution;
		bounced = true;
	}
	const speed = Math.hypot(vx, vy);
	const atRest = y >= b.maxY - 1 && Math.abs(vy) < 1 && Math.abs(vx) < REST_VX || bounced && speed < REST_VY && Math.abs(vy) < 1;
	return {
		x,
		y,
		vx,
		vy,
		bounced,
		atRest
	};
};
//#endregion
//#region pet/web-throw-substeps
const SUBSTEP_PX = 8;
const SUBSTEP_MAX = 64;
const throwSubsteps = (vx, vy, dt) => {
	const travel = Math.hypot(vx, vy) * Math.min(Math.max(dt, 0), MAX_STEP_DT);
	if (!(travel > SUBSTEP_PX)) return 1;
	return Math.min(SUBSTEP_MAX, Math.ceil(travel / SUBSTEP_PX));
};
const PET_BOUNCE_E = .995;
const bodyPixelBox = (o) => {
	const h = o.size * 9 / 16;
	return {
		left: o.x + HIT_BOX.x0 / 640 * o.size,
		top: o.y + o.bottomPad + HIT_BOX.y0 / 360 * h,
		right: o.x + HIT_BOX.x1 / 640 * o.size,
		bottom: o.y + o.bottomPad + HIT_BOX.y1 / 360 * h
	};
};
const rectsOverlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const collidePet = (fly, hit) => {
	const hf = fly.size * 9 / 16 / 2;
	const hh = hit.size * 9 / 16 / 2;
	const cx = hit.x + hit.size / 2 - (fly.x + fly.size / 2);
	const cy = hit.y + hh - (fly.y + hf);
	const dist = Math.hypot(cx, cy);
	if (dist < 1e-6) return null;
	const nx = cx / dist;
	const ny = cy / dist;
	const vrel = (fly.vx - hit.vx) * nx + (fly.vy - hit.vy) * ny;
	if (vrel <= 0) return null;
	const e = PET_BOUNCE_E;
	const m1 = fly.size * fly.size;
	const m2 = hit.size * hit.size;
	const v1n = fly.vx * nx + fly.vy * ny;
	const v2n = hit.vx * nx + hit.vy * ny;
	const v1n2 = ((m1 - e * m2) * v1n + (1 + e) * m2 * v2n) / (m1 + m2);
	const v2n2 = ((m2 - e * m1) * v2n + (1 + e) * m1 * v1n) / (m1 + m2);
	return {
		fvx: fly.vx - v1n * nx + v1n2 * nx,
		fvy: fly.vy - v1n * ny + v1n2 * ny,
		hvx: hit.vx - v2n * nx + v2n2 * nx,
		hvy: hit.vy - v2n * ny + v2n2 * ny
	};
};

//#endregion
//#region src/shared/notify.ts
const NOTIFY_ICONS$1 = {
	done: "notify-done",
	error: "notify-error",
	truncated: "notify-truncated",
	approval: "notify-approval",
	question: "notify-question",
	test: "notify-test"
};
const MAX_BODY = 80;
function truncate(text) {
	return text.length > MAX_BODY ? text.slice(0, MAX_BODY) + "…" : text;
}
function frameToToast(frame) {
	switch (frame.type) {
		case "session/event": {
			const ev = frame.event ?? {};
			if (ev.type !== "turn/end") return null;
			const kind = ev.data?.reason?.kind;
			if (kind === "completed") return {
				title: "对话完成",
				body: "",
				icon: NOTIFY_ICONS$1.done
			};
			if (kind === "error") return {
				title: "生成失败",
				body: ev.data?.reason?.error?.message ?? "",
				icon: NOTIFY_ICONS$1.error
			};
			if (kind === "max-tokens") return {
				title: "输出被截断",
				body: "已达到输出 token 上限",
				icon: NOTIFY_ICONS$1.truncated
			};
			return null;
		}
		case "approval/requested": {
			const toolName = typeof frame.toolName === "string" ? frame.toolName : "";
			const reason = typeof frame.reason === "string" && frame.reason ? frame.reason : "";
			return {
				title: "正在申请权限",
				body: (toolName ? "工具「" + toolName + "」" : "") + (reason ? "：" + reason : ""),
				icon: NOTIFY_ICONS$1.approval
			};
		}
		case "question/requested": {
			const q = Array.isArray(frame.questions) && frame.questions[0]?.question || "";
			return {
				title: "模型在等你回答",
				body: q,
				icon: NOTIFY_ICONS$1.question
			};
		}
		case "host/agent-error": return {
			title: "生成失败",
			body: typeof frame.message === "string" ? frame.message : "",
			icon: NOTIFY_ICONS$1.error
		};
		default: return null;
	}
}

//#endregion
//#region src/client/notify.ts
let pageVisible = typeof document !== "undefined" && !document.hidden;
let pageFocused = typeof document !== "undefined" && document.hasFocus();
function refreshVisible() {
	pageVisible = !document.hidden;
}
function refreshFocused() {
	pageFocused = document.hasFocus();
}
/** 注册聚焦/可见性监听，返回解绑函数 */
function initFocusTracking() {
	if (typeof document === "undefined") return () => {};
	document.addEventListener("visibilitychange", refreshVisible);
	window.addEventListener("focus", refreshFocused);
	window.addEventListener("blur", refreshFocused);
	return () => {
		document.removeEventListener("visibilitychange", refreshVisible);
		window.removeEventListener("focus", refreshFocused);
		window.removeEventListener("blur", refreshFocused);
	};
}
/** 用户是否在看本页（页面可见且持有焦点）——是则跳过通知 */
function isPageActive() {
	return pageVisible && pageFocused;
}
/** 图标 URL（pic 路由由宿主提供：assets/pic → /dsh-columbina-pet-7340/pic/<file>） */
const PIC = (name) => "/dsh-columbina-pet-7340/pic/" + name + ".png";
const NOTIFY_ICONS = {
	done: PIC(NOTIFY_ICONS$1.done),
	error: PIC(NOTIFY_ICONS$1.error),
	truncated: PIC(NOTIFY_ICONS$1.truncated),
	approval: PIC(NOTIFY_ICONS$1.approval),
	question: PIC(NOTIFY_ICONS$1.question),
	test: PIC(NOTIFY_ICONS$1.test)
};
/** 当前生效的总开关（由主界面提交的有效配置更新——设置页保存后即时生效，无需刷新） */
let notifyEnabled = true;
/** 当前生效的会话跳转器（app.ts 注入；旧版 DSH 没有 uiWorkspace 时为 undefined） */
let sessionNavigator;
function wireNotificationClick(n, sessionId) {
	n.onclick = () => {
		n.close();
		if (sessionId !== void 0) try {
			sessionNavigator?.openSession(sessionId);
		} catch {}
		window.focus();
		if (!/electron/i.test(navigator.userAgent)) return;
		const frame = document.createElement("iframe");
		frame.style.display = "none";
		frame.src = "dsh://open";
		document.body.append(frame);
		setTimeout(() => frame.remove(), 1e3);
	};
}
/** 发一条系统通知；总开关关闭 / 环境不支持 / 未授权 / 聚焦本页 时静默跳过。
* 日志（【弹窗】类型：内容）在门之后记录——只有真正发出通知时才记，被门拦下的触发不产生日志。 */
function toast(title, body, icon, sessionId) {
	if (!notifyEnabled) return;
	if (isPageActive()) return;
	if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
	console.log("【弹窗】" + title + (body ? "：" + body : ""));
	try {
		const opts = {};
		if (body) opts.body = truncate(body);
		if (icon) opts.icon = icon;
		const n = new Notification(title, opts);
		wireNotificationClick(n, sessionId);
	} catch {}
}
/** 帧 → toast 并发出（映射来自 shared；未知帧静默跳过）。
* 帧里的 sessionId 一并透传：点击时据此跳到那条会话。 */
function toastFrame(frame) {
	const t = frameToToast(frame);
	if (!t) return;
	toast(t.title, t.body, PIC(t.icon), typeof frame.sessionId === "string" ? frame.sessionId : void 0);
}
async function requestNotificationPermission() {
	if (typeof Notification === "undefined") return {
		ok: false,
		reason: "unsupported"
	};
	if (Notification.permission === "granted") return { ok: true };
	if (Notification.permission === "denied") return {
		ok: false,
		reason: "denied"
	};
	try {
		const p = await Notification.requestPermission();
		if (p === "granted") return { ok: true };
		if (p === "denied") return {
			ok: false,
			reason: "rejected"
		};
		return {
			ok: false,
			reason: "error",
			message: "权限未授予（" + p + "）"
		};
	} catch (e) {
		return {
			ok: false,
			reason: "error",
			message: e instanceof Error ? e.message : String(e)
		};
	}
}
/** 读取系统通知总开关：读成品聚合 main 条目（用户层优先、缺省回落默认，host 已合并好）；
* 拉取/解析失败时不阻塞（默认开启）。 */
async function readNotificationsEnabled() {
	try {
		const r = await fetch("/dsh-columbina-pet-7340/config");
		if (!r.ok) return true;
		const d = await r.json().catch(() => null);
		return typeof d?.main?.notificationsEnabled === "boolean" ? d.main.notificationsEnabled : true;
	} catch {
		return true;
	}
}
function notifyFromFrame(frame) {
	toastFrame(frame);
}
function initNotify(navigator$1) {
	sessionNavigator = navigator$1;
	readNotificationsEnabled().then((enabled) => {
		if (!petBridge.loader?.ready) notifyEnabled = enabled;
		if (typeof Notification !== "undefined" && notifyEnabled && Notification.permission === "default") requestNotificationPermission();
	});
	return initFocusTracking();
}

//#endregion
//#region src/client/settings.ts
const petBridge = {
	current: [],
	loader: null,
	reload: (merged) => petBridge.loader?.reload(merged),
	async write(run) {
		if (petBridge.loader) return petBridge.loader.write(run);
		// 设置页可能先挂载。新出现的容器只读宿主，不采用它挂载前发出的写回包。
		try {
			const merged = await run();
			return petBridge.loader ? null : merged;
		} finally {
			petBridge.reload();
		}
	},
	template: void 0
};
function validateMerged(merged) {
	if (!Array.isArray(merged?.main?.pets)) throw new Error("Invalid config response");
	return merged;
}
// 超时涵盖响应头和正文。即使请求不响应 abort，也要释放调用方的等待。
async function requestWithDeadline(request, controller, message) {
	const { signal } = controller;
	const stopped = new Promise((_, reject) => {
		signal.onabort = () => reject(new Error(message));
	});
	const timer = setTimeout(() => controller.abort(), 8000);
	try {
		return await Promise.race([request(signal), stopped]);
	} finally {
		clearTimeout(timer);
		signal.onabort = null;
	}
}
function configRequest(request, controller = new AbortController()) {
	return requestWithDeadline(request, controller, "配置请求已取消或超时");
}
function loadMerged(controller) {
	return configRequest(async (signal) => {
		const r = await fetch("/dsh-columbina-pet-7340/config", { cache: "no-store", signal });
		if (!r.ok) throw new Error("config HTTP " + r.status);
		return validateMerged(await r.json());
	}, controller);
}
function writeMerged(path, method, body) {
	return configRequest(async (signal) => {
		const options = { method, signal };
		if (body) {
			options.headers = { "content-type": "application/json" };
			options.body = JSON.stringify(body);
		}
		const res = await fetch("/dsh-columbina-pet-7340/" + path, options);
		if (method === "PUT" && res.status === 409) {
			const info = await res.json().catch(() => null);
			throw Object.assign(new Error("config HTTP 409"), { corrupt: true, userFile: info?.userFile });
		}
		if (!res.ok) throw new Error(path + " HTTP " + res.status);
		const merged = await res.json();
		if (merged?.ok === false) throw new Error(String(merged.reason ?? "配置写入被拒"));
		return validateMerged(merged);
	});
}
/** 每次挂载一个加载器。控制器也是这次读取的凭据，过期响应不能改画面或安排重试。 */
function createWebConfigLoader(applyMerged, hooks = {}) {
	let disposed = false, ready = false, dirty = false;
	let active = null, retry = null, failures = 0;
	let writes = 0, concurrent = false;
	// hooks.refresh：一次配置读取开始（新的取回窗口）；hooks.abandon：不再重试、放弃这次刷新（含卸载）。
	// 网页「只说一次」用它们判断 .say 是在等哪一轮配置确认；加载器本身不关心业务。
	function cancel() {
		clearTimeout(retry);
		retry = null;
		active?.abort();
		active = null;
	}
	function commit(merged) {
		applyMerged(merged);
		ready = true;
		failures = 0;
	}
	async function read() {
		const controller = active = new AbortController();
		dirty = false;
		hooks.refresh?.();
		try {
			const merged = await loadMerged(controller);
			if (active === controller && !dirty) commit(merged);
		} catch (error) {
			if (active !== controller || dirty) return;
			console.error("[dsh-pet] 配置读取失败，保留当前渲染列表", error);
			const delay = [1000, 3000][failures++];
			if (!ready && delay) retry = setTimeout(read, delay);
			else hooks.abandon?.();
		} finally {
			if (active === controller) {
				active = null;
				if (dirty) read();
			}
		}
	}
	function reload(merged) {
		if (disposed) return;
		if (writes || (merged == null && active)) {
			dirty = true;
			return;
		}
		cancel();
		if (merged == null) read();
		else commit(validateMerged(merged));
	}
	// 一个异步调用覆盖整批写入，finally 只结算一次。并发写无法从返回顺序推断落盘顺序。
	async function write(run) {
		cancel();
		if (++writes > 1) concurrent = true;
		let merged;
		try {
			merged = await run();
			if (disposed || concurrent) return null;
			commit(merged);
			return merged;
		} catch (error) {
			if (!error?.corrupt || !ready) dirty = true;
			throw error;
		} finally {
			if (--writes === 0) {
				if (disposed) petBridge.reload();
				else if (dirty || concurrent) read();
				concurrent = false;
			}
		}
	}
	return {
		reload, write,
		get ready() { return ready; },
		dispose() {
			disposed = true;
			cancel();
			hooks.abandon?.();
		}
	};
}
const NS = "pet.config";
/** 一处「服务商 + 模型」是否合法：**要么都留空（= 跟随当前对话）要么都非空**。
*  与宿主 config.ts 的 modelSelectionValid 同一套规则（非法宿主回 400，这里先就地给红字提示）。 */
const modelPairValid = (m) => m.provider.trim() === "" === (m.model.trim() === "");
/**
* 设置页内联 CSS（只服务「AI 模型」单下拉选择器）。
*
* 为什么要有 CSS 而不是全用行内 style：hover / focus-visible / 箭头旋转这些**伪类与过渡**
* 行内样式表达不了，而这个选择器是照 DSH 对话框右下角的模型选择器做的——触发器要有 hover、
* 浮层要有阴影与滚动，只能落到样式表。注入方式与宠物页面同一套（data-plugin-css 去重，
* 官方插件标准做法）。
*
* 类名统一 dsh-pet-mp__ 前缀（mp = model picker），不会撞到 DSH 自己的类名。
*/
const SETTINGS_CSS = [
	".dsh-pet-mp{position:relative;min-width:0;display:flex;flex-direction:column;gap:4px}",
	".dsh-pet-mp__trigger{display:flex;align-items:center;gap:6px;width:100%;max-width:340px;height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-align:left;cursor:pointer;outline:none}",
	".dsh-pet-mp__trigger:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary)}",
	".dsh-pet-mp__trigger:focus-visible{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}",
	".dsh-pet-mp__trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}",
	".dsh-pet-mp__label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
	".dsh-pet-mp__sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex-shrink:1000;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}",
	".dsh-pet-mp__chevron{flex:none;margin-left:auto;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary));transition:transform .12s}",
	".dsh-pet-mp__chevron.is-open{transform:rotate(180deg)}",
	".dsh-pet-mp__panel{position:fixed;z-index:2147483000;display:flex;flex-direction:column;gap:4px;padding:4px;overflow:hidden;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-prominent,0 8px 30px rgba(0,0,0,.35));color:var(--dsw-alias-label-primary)}",
	".dsh-pet-mp__search{box-sizing:border-box;width:100%;height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;outline:none}",
	".dsh-pet-mp__search:focus{border-color:var(--dsw-alias-state-business-primary)}",
	".dsh-pet-mp__list{display:flex;flex-direction:column;min-height:0;overflow-y:auto;scrollbar-width:thin}",
	".dsh-pet-mp__group{padding:6px 8px 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
	".dsh-pet-mp__item{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}",
	".dsh-pet-mp__item:hover:not(:disabled),.dsh-pet-mp__item.is-active{background:var(--dsw-alias-interactive-bg-hover)}",
	".dsh-pet-mp__item[aria-checked=\"true\"]{color:var(--dsw-alias-state-business-primary)}",
	".dsh-pet-mp__item:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}",
	".dsh-pet-mp__name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
	".dsh-pet-mp__check{flex:none;margin-left:auto}",
	".dsh-pet-mp__status{padding:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}",
	".dsh-pet-cfg{container-type:inline-size;display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}",
	".dsh-pet-cfg__title{display:flex;align-items:center;gap:6px;margin:0;font-size:16px;font-weight:500;line-height:24px}",
	".dsh-pet-cfg__card{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px}",
	".dsh-pet-cfg__cardHead{display:flex;align-items:center;gap:6px;min-height:20px}",
	".dsh-pet-cfg__cardTitle{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}",
	".dsh-pet-cfg__grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 16px;align-items:end}",
	".dsh-pet-cfg__grid4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 16px;align-items:end}",
	".dsh-pet-cfg__grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px;align-items:end}",
	"@container (max-width:600px){.dsh-pet-cfg__grid4{grid-template-columns:repeat(2,minmax(0,1fr))}}",
	"@container (max-width:400px){.dsh-pet-cfg__grid2,.dsh-pet-cfg__grid3,.dsh-pet-cfg__grid4{grid-template-columns:minmax(0,1fr)}}",
	".dsh-pet-cfg__field{display:flex;flex-direction:column;gap:4px;min-width:0}",
	".dsh-pet-cfg__flabel{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary)}",
	".dsh-pet-cfg__inp{box-sizing:border-box;width:100%;min-height:28px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}",
	".dsh-pet-cfg__inp:focus{border-color:var(--dsw-alias-state-business-primary)}",
	".dsh-pet-cfg__inp:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}",
	".dsh-pet-cfg__persona{display:flex;flex-direction:column;gap:2px;min-width:0}",
	".dsh-pet-cfg__area{min-height:66px;resize:vertical;line-height:18px}",
	".dsh-pet-cfg__count{font-size:11px;color:var(--dsw-alias-label-tertiary);text-align:right}",
	".dsh-pet-cfg__toggle{display:flex;align-items:center;gap:6px;min-width:0;font-size:13px;color:var(--dsw-alias-label-primary)}",
	".dsh-pet-cfg__toggle>label{display:inline-flex;align-items:center;gap:6px;cursor:pointer;min-width:0}",
	".dsh-pet-cfg__toggle>label>span{overflow-wrap:anywhere}",
	".dsh-pet-cfg__toggle input[type=checkbox]{flex:none;width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}",
	".dsh-pet-cfg [data-tip]{position:relative}",
	".dsh-pet-cfg [data-tip]::after{display:none;content:attr(data-tip);position:absolute;left:-4px;bottom:calc(100% + 8px);width:max-content;max-width:260px;padding:6px 10px;border-radius:8px;background:var(--dsw-alias-tooltip-bg);color:#fff;font-size:12px;font-style:normal;font-weight:400;line-height:18px;text-align:left;white-space:normal;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .12s ease;box-shadow:0 6px 20px rgba(0,0,0,.22);z-index:2147483000}",
	".dsh-pet-cfg [data-tip]:hover::after{display:block;opacity:1;visibility:visible}",
	".dsh-pet-cfg [data-tip][data-tip-end]::after{left:auto;right:-4px}",
	".dsh-pet-cfg__q{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px;border:1px solid var(--dsw-alias-label-tertiary);border-radius:50%;color:var(--dsw-alias-label-tertiary);font-size:10px;font-style:normal;line-height:1;cursor:help;user-select:none}",
	".dsh-pet-cfg__btn{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:4px 14px;font:inherit;font-size:12px;line-height:20px;cursor:pointer;white-space:nowrap}",
	".dsh-pet-cfg__btn:hover:not(:disabled):not(.is-primary){background:var(--dsw-alias-interactive-bg-hover)}",
	".dsh-pet-cfg__btn:disabled{opacity:.5;cursor:default}",
	".dsh-pet-cfg__btn.is-primary{border-color:var(--dsw-alias-button-info-fill);background:var(--dsw-alias-button-info-fill);color:#fff}",
	".dsh-pet-cfg__btn.is-primary:hover:not(:disabled){border-color:var(--dsw-alias-button-info-hover);background:var(--dsw-alias-button-info-hover)}",
	".dsh-pet-cfg__btn.is-danger{border-color:var(--dsw-alias-state-error-secondary);color:var(--dsw-alias-state-error-primary)}",
	".dsh-pet-cfg__btn.is-sm{padding:2px 10px}",
	".dsh-pet-cfg__btn.is-ghost{border-style:dashed;color:var(--dsw-alias-label-secondary)}",
	".dsh-pet-cfg__tabs{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
	".dsh-pet-cfg__tabsLabel{font-size:12px;color:var(--dsw-alias-label-secondary)}",
	".dsh-pet-cfg__tab{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:4px 12px;font:inherit;font-size:13px;cursor:pointer}",
	".dsh-pet-cfg__tab:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
	".dsh-pet-cfg__tab:disabled{opacity:.5;cursor:default}",
	".dsh-pet-cfg__tab.is-active{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-active)}",
	".dsh-pet-cfg__tab.is-ghost{border-style:dashed;color:var(--dsw-alias-label-secondary)}",
	".dsh-pet-cfg__actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px}",
	".dsh-pet-cfg__msg{margin-left:4px;font-size:12px;color:var(--dsw-alias-state-success-primary)}",
	".dsh-pet-cfg__msg.is-err{color:var(--dsw-alias-state-error-primary)}",
	".dsh-pet-cfg__note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}",
	".dsh-pet-cfg__path{font-size:12px;line-height:18px;word-break:break-all;user-select:text;color:var(--dsw-alias-label-secondary)}",
	".dsh-pet-cfg__path b{color:var(--dsw-alias-label-primary);font-weight:400}",
	".dsh-pet-cfg__hidden{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border:1px solid var(--dsw-alias-state-warning-primary);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-warning-primary) 12%,transparent);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}",
	".dsh-pet-cfg__hidden span{flex:1;min-width:200px}",
	".dsh-pet-cfg__cmd{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,\"Courier New\",monospace;font-size:12px;line-height:18px;word-break:break-all;user-select:text;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}"
].join("\n");
const settingsCssTag = "dsh-pet/settings.css";
/** 注入设置页 CSS（只注入一次；与宠物页面 injectCss 同一套 data-plugin-css 去重） */
function injectSettingsCss() {
	if (typeof document === "undefined") return;
	if (document.querySelector("style[data-plugin-css=\"" + settingsCssTag + "\"]") !== null) return;
	const tag = document.createElement("style");
	tag.dataset.plugin = "dsh-pet";
	tag.dataset.pluginCss = settingsCssTag;
	tag.textContent = SETTINGS_CSS;
	document.head.appendChild(tag);
}
const zh = {
	nav: "桌宠配置",
	intro: "管理多个桌宠：每个宠物可独立设置大小与位置（保存后即时生效）。",
	petCardTitle: "宠物配置",
	petCardHint: "每只宠物独立配置：名字 / 大小 / 显示位置 / 位置 / 偏移 / 四个功能开关。改完点最下面的「保存」即时生效。",
	globalTitle: "全局开关",
	globalHint: "所有宠物共用（pet pack 可在自己种类文件里单独覆盖）。这几个开关只改本地状态，随「保存」整包写入用户配置（不做即时写入）；系统通知在保存后即时重读，无需刷新页面。",
	cornerHint: "宠物贴着屏幕的哪个角（桌面端按各自显示器的工作区算）。",
	marginXHint: "距所选角落的水平距离（px），可为任意数字。",
	marginYHint: "距所选角落的垂直距离（px），可为任意数字。",
	"cmd.chat": "对话",
	"cmd.pet": "桌宠",
	"cmd.balance": "余额",
	petsLabel: "宠物列表",
	add: "添加宠物",
	remove: "删除",
	confirmRemove: "确定删除宠物「{id}」吗？",
	confirmTitle: "确认操作",
	cancel: "取消",
	ok: "知道了",
	atLeastOne: "至少保留一个宠物。",
	emptyPets: "暂无宠物，点击「添加宠物」创建。",
	sizeLabel: "大小（宽度 px）",
	sizeHint: "高度自动 = 宽度 × 9/16。",
	nameLabel: "名字",
	nameHint: "显示名：鼠标悬浮宠物时弹出，也会加进 AI 人设（你的名字是 X）。可重复，留空按宠物 id 处理。",
	personaLabel: "人设（可选）",
	personaHint: "只影响这只宠物。留空 = 跟随所属条目的人设——输入框里的灰色文字就是那份内容。实际发给模型的 system = 这段 + 自动追加的「你的名字是“<名字>”」+ 当前时间背景，所以别在这里再写名字和日期。",
	personaCount: "{n} 字",
	balanceEnabled: "余额功能",
	balanceEnabledHint: "启用后该宠物触发余额动画并显示余额气泡。",
	whisperEnabled: "AI 碎碎念",
	whisperEnabledHint: "定时调用模型生成一句话，可能消耗模型额度。AI 碎碎念只显示气泡和可选配图，不配音。下方「人设」留空时跟随条目。原声台词请在右键菜单「原声碎碎念」里设置。",
	workStatusEnabled: "工作状态联动",
	workStatusEnabledHint: "启用后该宠物跟随 DSH 工作状态：思考/工作中/等待确认/完成/出错时自动切对应动画并弹气泡（动画池在配置顶层，仅监听不调用模型）。",
	fixedEnabled: "宠物固定",
	fixedEnabledHint: "启用后随机动画不再让宠物自己转向或走开，只播原地待机与随机小动作；右键菜单点播、接口触发、余额/碎碎念/工作状态动画不受影响。",
	displayLabel: "显示位置",
	displayHint: "web=仅浏览器 / desktop=仅桌面 / both=两者都显示 / none=都不显示",
	"display.web": "仅浏览器",
	"display.desktop": "仅桌面",
	"display.both": "两者都显示",
	"display.none": "都不显示",
	cornerLabel: "位置",
	"corner.top-left": "左上角",
	"corner.top-right": "右上角",
	"corner.bottom-left": "左下角",
	"corner.bottom-right": "右下角",
	marginX: "水平偏移",
	marginY: "垂直偏移",
	save: "保存",
	saveHotkey: "Ctrl+S / Cmd+S",
	sync: "同步",
	confirmSync: "确定同步吗？将用项目内置的默认配置（完整字段 + 注释）覆盖用户配置，当前的自定义内容会丢失。",
	corruptTitle: "用户配置已损坏，未保存",
	corruptConfirm: "强行保存",
	corruptBody: "用户配置文件解析不了（内容已损坏，不是合法 JSON/JSONC）：{path}。继续保存会按白名单重建这个文件——它里面现有的内容（animations / physics / memes 等自定义字段）会全部丢失。取消 = 不动文件（先去把配置改回合法再保存）；确认 = 强行保存（丢弃文件里现有的内容）。",
	syncHint: "「同步」会把项目内置的默认配置（含注释与全部高级字段）写入用户配置文件，覆盖当前自定义内容；之后可直接编辑该文件。注意两点：① 文件一旦生成即为显式覆盖层——插件升级后内置默认的变化不会自动生效（除非再次同步或删除该文件）；② 在本页点「保存」会按白名单重写该文件（字段值保留，但注释会被去掉）。",
	configMeta: "高级配置（文件）",
	configMetaHint: "用户配置可覆盖宠物列表 / 动画池 / 播放权重，修改后刷新或重启生效：浏览器端刷新页面，桌面端右键宠物 →「重载配置」（重载全部桌面宠物窗口）；默认配置为完整参考。",
	defaultConfig: "默认配置（只读，完整参考）",
	userConfig: "用户配置（自定义覆盖）",
	animationDir: "动画素材目录（可自定义/扩充动画）",
	memesDir: "表情包目录（可自定义/扩充配图）",
	saved: "已保存，桌宠即时生效。",
	hiddenBanner: "所有桌宠都被隐藏了（显示位置＝都不）——屏幕上没有可点的地方。从这里拉回来：",
	hiddenRestore: "恢复为仅桌面",
	hiddenRestored: "已恢复：桌宠回到桌面右下角。",
	loadError: "加载配置失败",
	loading: "正在加载配置…",
	retry: "重试",
	invalid: "请检查输入：大小需为正数，边距可为任意数字。",
	busy: "保存中…",
	extraPetsHint: "另 {n} 只额外宠物由 pet/ 目录文件定义（<名>-config.json + <名>-animation/ + <名>-memes/），它们不在此列表——改文件后浏览器刷新页面、桌面端右键「重载配置」即可生效。",
	notifyToggle: "系统通知",
	notifyToggleHint: "对话完成 / 生成失败 / 权限申请 / 用户选择，在窗口失焦时弹出系统级通知（桌面右下角）。",
	whisperImageToggle: "AI 碎碎念配图",
	whisperImageToggleHint: "AI 碎碎念时从表情包池随机抽一张，连同那句话一起显示（图片映射在配置文件顶层 memes）。token：碎碎念本来就每次生成都要调一次模型，配图只是把抽中那张的名称+描述（约 100 字符 / ≈60 token）加进同一次请求，增量可忽略。",
	chatImageToggle: "对话配图",
	chatImageToggleHint: "对话时由 AI 按当前语境从表情包池挑一张配图（可不挑；图片映射在配置文件顶层 memes）。token：每条消息都要把整张清单附进请求，当前约 1.1k 字符（≈650 token，约碎碎念配图的 11 倍），并随图片数量线性增长；关掉则一个字符都不附。",
	confineToggle: "锁定在当前屏幕",
	confineToggleHint: "多屏用户：开了之后宠物只在当前所在那块屏幕内活动——甩出去的宠物只在松手时所在那块屏内弹（屏缝当墙，不飞到隔壁屏），自主漫游也只在当前所在那块屏内走（越出屏缝的那一步直接取消）。关掉则照常跨屏飞行 / 跨屏行走。只影响桌面模式——浏览器 overlay 本来就只在视口内活动。",
	physicsTitle: "物理（拖拽抛掷手感）",
	physicsHint: "全局默认，所有宠物共用（pet pack 可在自己种类文件里单独覆盖）；随「保存」写入用户配置（不做即时写入）。浏览器保存后即时生效，桌面端由保存重载宠物窗口后生效。",
	"physics.gravity": "重力 gravity",
	"physics.gravityHint": "px/s²，越大落得越快；0 = 无重力（抛出去匀速直线飞）",
	"physics.restitution": "弹性 restitution",
	"physics.restitutionHint": "0~1，碰壁 / 落地反弹保留的速度比例（1 = 完全弹性，0 = 撞上即停）",
	"physics.groundFriction": "地面摩擦 groundFriction",
	"physics.groundFrictionHint": "/s，落地后水平速度的衰减率；0 = 冰面不减速",
	"physics.throwPower": "总力度 throwPower",
	"physics.throwPowerHint": "> 0，弹簧跟手与甩出初速的整体倍率（1 = 默认；越大越跟手、甩得越猛）",
	physicsCeilingBounce: "顶部反弹 ceilingBounce",
	physicsCeilingBounceHint: "关掉后抛掷可飞出屏幕顶部（重力仍会把它拉回来）",
	physicsPetCollision: "宠物互撞 petCollision",
	physicsPetCollisionHint: "飞行中的宠物撞到别的宠物按动量守恒弹开（质量 ∝ 尺寸²）",
	invalidPhysics: "请检查物理参数：重力 / 地面摩擦 ≥ 0，弹性 0~1，总力度 > 0。",
	fontTitle: "外观与字体",
	fontHint: "字体种类作用于现在用软糖体的全部文字：宠物气泡、悬浮提示、对话窗、得分弹窗；字号只作用于宠物气泡与悬浮提示（对话窗与得分弹窗的字号不变）。全局默认，所有宠物共用（pet pack 可在自己种类文件里单独覆盖）；随「保存」写入用户配置，浏览器保存后即时生效，桌面端由保存重载宠物窗口后生效。",
	fontFamilyLabel: "字体",
	fontFamilyHint: "「软糖体（内置）」随插件提供；其余为系统字体，机器上没装时自动回退到字体栈里的下一个（不会空白或报错）。",
	fontSizeLabel: "字号（px）",
	fontSizeHint: "气泡正文字号；悬浮提示与气泡内的小字按既有比例派生。范围 4~200。",
	fontFollowToggle: "字号随宠物大小缩放",
	fontFollowToggleHint: "开启（默认）：宠物调大时字号等比放大，462 宽时正好是上面设定的字号；关闭：字号恒定，不随宠物大小变化。",
	invalidFont: "请检查字体设置：字体需在下拉列表内，字号需为 4~200 的数字。",
	"font.candy": "软糖体（内置）",
	"font.yahei": "微软雅黑 / 苹方",
	"font.youyuan": "幼圆",
	"font.kaiti": "楷体",
	"font.simsun": "宋体",
	"font.comic": "漫画体",
	"font.system": "系统默认",
	modelTitle: "AI 模型与对话上下文",
	modelHint: "AI 碎碎念与对话各自用哪个模型，以及对话每次带多少历史进上下文。选「跟随当前对话」= 用你当前对话正在用的那个模型（默认）。全局默认：对所有宠物生效，pet pack 可在自己种类文件里单独覆盖。选项与 DSH 的模型选择器同源，由宿主实时提供。",
	modelFollow: "跟随当前对话",
	modelSearch: "搜索模型…",
	modelEmpty: "没有匹配的模型。",
	modelNoModels: "没有可用的模型。",
	modelLoading: "正在刷新模型列表…",
	modelTriggerAria: "选择模型，当前 {model}",
	modelUnknown: "（当前配置，不在列表中）",
	modelNone: "该服务商没有可用模型",
	whisperModelLabel: "AI 碎碎念模型",
	chatModelLabel: "对话模型",
	modelFieldHint: "选「跟随当前对话」= 用当前对话的模型；指定了但调用失败会自动回落到当前对话的模型重试一次。",
	invalidModel: "请检查模型设置：服务商与模型要么都选，要么都留空（跟随当前对话）。",
	modelCatalogFailed: "模型列表加载失败（刷新页面可重试）；当前配置值仍会原样保留。",
	chatMemory: "对话历史条数",
	chatMemoryHint: "每次对话请求携带的最近历史轮数（1 轮 = 1 问 1 答；0 = 不带历史，每句都是全新对话）。对话记忆本身全存不删，此值只决定截多少进上下文——越大越记得住，也越费 token。全局默认，所有宠物共用（pet pack 可在自己种类文件里单独覆盖）。",
	invalidChatMemory: "请检查对话历史条数：需为 ≥ 0 的数字。",
	chatImageLimit: "对话配图张数上限",
	chatImageLimitHint: "对话时发给模型的表情包清单最多几张（「前 N 张」= 配置里写在前面的那 N 条，想让哪几张优先被发出去就把顺序往前挪）。整张清单是每条消息都要附的，token 随张数线性增长——张数一多就是纯烧钱，限制成前 N 张，模型只从这几张里挑。0 = 不限制（全部发）。内置默认 10。全局默认，所有宠物共用（pet pack 可在自己种类文件里覆盖）。只影响对话选图：碎碎念只带抽中的那一张。",
	invalidChatImageLimit: "请检查对话配图张数上限：需为 ≥ 0 的数字（0 = 不限制）。",
	notifyTest: "测试弹窗",
	notifyTestOk: "测试通知已发送，请查看桌面右下角。",
	notifyDenyUnsupported: "当前环境不支持系统通知（浏览器无 Notification API）。",
	notifyDenyBlocked: "通知权限已被浏览器标记为「阻止」。",
	notifyDenyRejected: "你在权限询问弹窗中选择了「阻止」。",
	notifyDenyError: "申请权限时出错",
	notifyGuide: "引导：点击地址栏左侧 🔒/ⓘ →「网站设置」→「通知」→ 改为「允许」，刷新页面后重试。",
	storageTitle: "卸载与存储",
	storageHint: "插件在本机落下的全部位置。删缓存不影响使用（会自动重下/重建）；删「插件用户数据」会丢配置与对话记忆。",
	"storage.userData": "插件用户数据：自定义配置 main-config.jsonc、对话记忆 memory.json、自定义动画素材 main-animation/、文件宠物 pet/",
	"storage.electron": "桌面宠物用的 Electron 运行时（体积较大；删除后下次启用桌面模式会自动重新下载）",
	"storage.desktopCache": "桌面宠物窗口的缓存与主屏缩放缓存（可删，会自动重建）",
	"storage.electronCache": "Electron 安装包下载缓存（可删，需要时会重新下载）",
	"storage.package": "插件本体（由 DSH 管理，用下面的卸载命令移除，不要手删）",
	storageMissing: "（尚未创建）",
	uninstallTitle: "卸载方法",
	uninstallStep1: "1. 先退出 DSH（桌面宠物随之退出）；不要在桌宠运行时删除上面的文件。",
	uninstallStep2: "2. 卸载插件本体（终端执行，会同时从 profile 的 bundle 层移除）：",
	uninstallStep3: "3. 按需删除上面的位置：缓存类删了无影响；「插件用户数据」删了会丢配置与对话记忆（想保留就先备份其中的 main-config.jsonc）。",
	uninstallCmd: "dsh plugin --profile {profile} remove dsh-pet"
};
const en = {
	nav: "Pet Config",
	intro: "Manage multiple pets: each pet has its own size and position (applies instantly after saving).",
	petCardTitle: "Pet",
	petCardHint: "Per-pet settings: name / size / display / corner / offsets / the four feature switches. Click \"Save\" at the bottom to apply instantly.",
	globalTitle: "Global switches",
	globalHint: "Shared by every pet (a pet pack may override them in its own kind file). These switches only change local state and are written to the user config on \"Save\" (never written immediately); system notifications re-read right after saving, no page refresh needed.",
	cornerHint: "Which screen corner the pet sticks to (per-monitor work area in desktop mode).",
	marginXHint: "Horizontal distance from the chosen corner (px); any number.",
	marginYHint: "Vertical distance from the chosen corner (px); any number.",
	"cmd.chat": "Chat",
	"cmd.pet": "Pet",
	"cmd.balance": "Balance",
	petsLabel: "Pets",
	add: "Add pet",
	remove: "Remove",
	confirmRemove: "Delete pet \"{id}\"?",
	confirmTitle: "Confirm action",
	cancel: "Cancel",
	ok: "Got it",
	atLeastOne: "Keep at least one pet.",
	emptyPets: "No pets yet — click \"Add pet\" to create one.",
	sizeLabel: "Size (width px)",
	sizeHint: "Height is automatic = width × 9/16.",
	nameLabel: "Name",
	nameHint: "Shown on hover and added to AI personas (\"your name is X\"). Duplicates allowed; empty falls back to the pet id.",
	personaLabel: "Persona (optional)",
	personaHint: "Applies to this pet only. Leave empty to follow the entry persona — the grey text inside the box is exactly that. The system prompt actually sent = this text + an appended 「your name is \"<name>\"」 line + the current time context, so do not repeat the name or the date here.",
	personaCount: "{n} chars",
	balanceEnabled: "Balance",
	balanceEnabledHint: "When enabled, this pet plays balance animations and shows the balance bubble.",
	whisperEnabled: "AI whispers",
	whisperEnabledHint: "Periodically generates a line via AI and may consume model quota. AI whispers show a silent bubble with an optional image. Leave the persona blank to use the entry default. For local voice playback, use Recorded whispers in the context menu.",
	workStatusEnabled: "Work status",
	workStatusEnabledHint: "When enabled, this pet follows DSH work state: thinking / working / waiting / done / error switch animations and show bubbles (pool in top-level config; listening only, no model calls).",
	fixedEnabled: "Pin in place",
	fixedEnabledHint: "When enabled, the random chain no longer turns this pet or walks it away — only idle and in-place actions play. Right-click picks, API triggers and balance / whisper / work-status animations are unaffected.",
	displayLabel: "Display",
	displayHint: "web = browser only / desktop = desktop only / both = both / none = neither",
	"display.web": "Browser only",
	"display.desktop": "Desktop only",
	"display.both": "Both",
	"display.none": "Neither",
	cornerLabel: "Position",
	"corner.top-left": "Top-left",
	"corner.top-right": "Top-right",
	"corner.bottom-left": "Bottom-left",
	"corner.bottom-right": "Bottom-right",
	marginX: "Horizontal offset",
	marginY: "Vertical offset",
	save: "Save",
	saveHotkey: "Ctrl+S / Cmd+S",
	sync: "Sync",
	confirmSync: "Sync? This overwrites the user config with the bundled default config (all fields + comments); current customizations are lost.",
	corruptTitle: "User config is corrupted — not saved",
	corruptConfirm: "Save anyway",
	corruptBody: "The user config file cannot be parsed (corrupted, not valid JSON/JSONC): {path}. Saving now rebuilds it from the whitelist — everything currently in that file (animations / physics / memes …) will be lost. Cancel = leave the file untouched (fix it and save again); Confirm = save anyway (discard what is in the file).",
	syncHint: "\"Sync\" writes the bundled default config (comments + every advanced field included) to the user config file, overwriting your current customizations; the file is then directly editable. Two caveats: (1) once created, that file is an explicit override layer — later changes to the bundled defaults will not take effect automatically (until you sync again or delete the file); (2) clicking \"Save\" on this page rewrites the file from a whitelist — field values are kept, comments are dropped.",
	configMeta: "Advanced (files)",
	configMetaHint: "User config may override pets / animation pools / weights — refresh or restart to apply: refresh the page in the browser, or right-click a desktop pet → \"Reload config\" (rebuilds every desktop pet window). The default config is the complete reference.",
	defaultConfig: "Default config (read-only, complete reference)",
	userConfig: "User config (custom overrides)",
	animationDir: "Animation assets dir (add/customize animations here)",
	memesDir: "Meme images dir (add/customize images here)",
	saved: "Saved — the pets updated instantly.",
	hiddenBanner: "Every pet is hidden (Display = none) — there is nothing on screen to click. Bring it back here:",
	hiddenRestore: "Show on desktop",
	hiddenRestored: "Restored — the pet is back at the bottom-right of the desktop.",
	loadError: "Failed to load config",
	loading: "Loading config…",
	retry: "Retry",
	invalid: "Check your input: size must be positive; margins can be any number.",
	busy: "Saving…",
	extraPetsHint: "{n} extra pet(s) are file-defined in the pet/ directory (<name>-config.json + <name>-animation/ + <name>-memes/). They are not in this list — after editing the files, refresh the page (browser) or right-click a desktop pet → \"Reload config\".",
	notifyToggle: "System notifications",
	notifyToggleHint: "OS-level toasts (bottom-right of the desktop) for conversation completion, failures, permission requests, and questions — only while this window is unfocused.",
	whisperImageToggle: "AI whisper images",
	whisperImageToggleHint: "Attach one random meme from the pool to each whisper line (image mapping lives in the top-level `memes` config field). Tokens: a whisper already calls the model every cycle, so the image only appends the name + description of that one meme (~100 chars / ~60 tokens) to the same request — negligible.",
	chatImageToggle: "Chat images",
	chatImageToggleHint: "Let the AI pick one meme from the pool that fits the current context (optional; mapping lives in the top-level `memes` config field). Tokens: every message carries the whole catalog — currently ~1.1k chars (~650 tokens, about 11x the whisper case) and growing with the number of images; turning this off appends nothing at all.",
	confineToggle: "Lock to the current screen",
	confineToggleHint: "Multi-monitor: when on, the pet stays inside the screen it is currently on — a thrown pet bounces only inside the screen it was released on (screen seams act as walls, so it never flies to the neighbouring monitor), and autonomous wandering only walks within the screen it is currently on (a step that would cross the seam is simply cancelled). Turn this off to let it cross screens as usual. Desktop only — the browser overlay always stays inside the viewport anyway.",
	physicsTitle: "Physics (drag & throw feel)",
	physicsHint: "Global default, shared by every pet (a pet pack may override it in its own kind file); written to the user config on \"Save\" (never written immediately). Applies instantly in the browser; on the desktop it applies once Save reloads the pet windows.",
	"physics.gravity": "Gravity",
	"physics.gravityHint": "px/s² — the higher, the faster it falls; 0 = weightless (flies straight forever)",
	"physics.restitution": "Bounciness",
	"physics.restitutionHint": "0–1, speed kept when bouncing off a wall or the floor (1 = perfectly elastic, 0 = stops dead)",
	"physics.groundFriction": "Ground friction",
	"physics.groundFrictionHint": "per second, horizontal damping while on the ground; 0 = frictionless ice",
	"physics.throwPower": "Throw power",
	"physics.throwPowerHint": "> 0, overall multiplier for spring tracking and release speed (1 = default; higher = tighter tracking, harder throws)",
	physicsCeilingBounce: "Ceiling bounce",
	physicsCeilingBounceHint: "Turn this off to let a throw fly out through the top of the screen (gravity still pulls it back)",
	physicsPetCollision: "Pet collisions",
	physicsPetCollisionHint: "A flying pet bounces off the others with momentum conservation (mass ∝ size²)",
	invalidPhysics: "Check the physics values: gravity / ground friction ≥ 0, bounciness 0–1, throw power > 0.",
	fontTitle: "Appearance & font",
	fontHint: "The family applies to every place that currently uses the candy font: pet bubble, hover tooltip, chat popup, score popup. The size applies only to the pet bubble and the hover tooltip (chat and score popups keep their own size). Global default, shared by every pet (a pet pack may override it in its own kind file); written to the user config on \"Save\" — instant in the browser, and on the desktop it applies once Save reloads the pet windows.",
	fontFamilyLabel: "Font",
	fontFamilyHint: "\"Candy (bundled)\" ships with the plugin; the others are system fonts. If a font is missing on this machine, it falls back to the next one in the stack (never blank, never an error).",
	fontSizeLabel: "Font size (px)",
	fontSizeHint: "Bubble body text size; the tooltip and the smaller lines inside the bubble scale proportionally. Range 4–200.",
	fontFollowToggle: "Scale font with pet size",
	fontFollowToggleHint: "On (default): the font grows with the pet — at 462 px width it is exactly the size above. Off: the size stays fixed regardless of pet size.",
	invalidFont: "Check the font settings: the family must be in the list and the size must be a number between 4 and 200.",
	"font.candy": "Candy (bundled)",
	"font.yahei": "Microsoft YaHei / PingFang",
	"font.youyuan": "YouYuan",
	"font.kaiti": "KaiTi",
	"font.simsun": "SimSun",
	"font.comic": "Comic Sans MS",
	"font.system": "System default",
	modelTitle: "AI models & chat context",
	modelHint: "Which model each of whisper and chat uses, and how much history every chat request carries. \"Follow current conversation\" uses the model your current conversation is on (default). Global default: applies to every pet, and a pet pack may override it in its own kind file. The options come from the same source as the DSH model picker, served live by the host.",
	modelFollow: "Follow current conversation",
	modelSearch: "Search models…",
	modelEmpty: "No matching models.",
	modelNoModels: "No models available.",
	modelLoading: "Refreshing model list…",
	modelTriggerAria: "Select model, current {model}",
	modelUnknown: " (current config, not in the list)",
	modelNone: "No models available for this provider",
	whisperModelLabel: "AI whisper model",
	chatModelLabel: "Chat model",
	modelFieldHint: "\"Follow current conversation\" uses the conversation model; if a chosen model fails, the plugin falls back to the conversation model and retries once.",
	invalidModel: "Check the model settings: pick both a provider and a model, or leave both empty (follow the current conversation).",
	modelCatalogFailed: "Failed to load the model list (refresh the page to retry); your current values are kept as they are.",
	chatMemory: "Chat history rounds",
	chatMemoryHint: "How many recent rounds each chat request carries (1 round = 1 question + 1 answer; 0 = no history, every message starts fresh). The memory itself keeps everything — this only decides how much goes into the context: higher remembers more and costs more tokens. Global default, shared by every pet (a pet pack may override it in its own kind file).",
	invalidChatMemory: "Check the chat history rounds: it must be a number ≥ 0.",
	chatImageLimit: "Chat image limit",
	chatImageLimitHint: "How many memes at most are listed to the model during chat (\"first N\" = the first N you wrote in the config, so move the ones you want sent to the front). That whole list is attached to every message and tokens grow linearly with the count, so a long list is pure burn; capping it to the first N makes the model pick only among those. 0 = no limit (send everything). Built-in default 10. Global default, shared by every pet (a pet pack may override it in its own kind file). Chat only — a whisper carries just the one meme it drew.",
	invalidChatImageLimit: "Check the chat image limit: it must be a number ≥ 0 (0 = no limit).",
	notifyTest: "Test notification",
	notifyTestOk: "Test notification sent — check the bottom-right of your desktop.",
	notifyDenyUnsupported: "System notifications are not supported in this environment (no Notification API).",
	notifyDenyBlocked: "Notification permission is blocked by the browser.",
	notifyDenyRejected: "You chose \"Block\" in the permission prompt.",
	notifyDenyError: "Failed to request permission",
	notifyGuide: "Guide: click the 🔒/ⓘ icon next to the address bar → Site settings → Notifications → set to \"Allow\", then refresh and retry.",
	storageTitle: "Uninstall & storage",
	storageHint: "Every location this plugin writes to. Deleting cache folders is harmless (they re-download / rebuild); deleting \"plugin user data\" loses your config and chat memory.",
	"storage.userData": "Plugin user data: custom config main-config.jsonc, chat memory memory.json, custom animation assets main-animation/, file pets pet/",
	"storage.electron": "Electron runtime used by the desktop pet (large; re-downloaded automatically the next time desktop mode starts)",
	"storage.desktopCache": "Desktop pet window cache and primary-monitor scale cache (safe to delete, rebuilt automatically)",
	"storage.electronCache": "Electron installer download cache (safe to delete, re-downloaded when needed)",
	"storage.package": "The plugin itself (managed by DSH — remove it with the command below instead of deleting it)",
	storageMissing: " (not created yet)",
	uninstallTitle: "How to uninstall",
	uninstallStep1: "1. Quit DSH first (the desktop pet exits with it); do not delete these files while the pet is running.",
	uninstallStep2: "2. Remove the plugin itself (run in a terminal; this also drops it from the profile bundle layer):",
	uninstallStep3: "3. Delete the locations above as needed: cache folders are harmless; deleting \"plugin user data\" loses your config and chat memory (back up main-config.jsonc first if you want to keep it).",
	uninstallCmd: "dsh plugin --profile {profile} remove dsh-pet"
};
function makePetConfigSection(rt) {
	const { h, useState, useEffect, useRef, useCallback, t } = rt;
	injectSettingsCss();
	const CORNERS = [
		"top-left",
		"top-right",
		"bottom-left",
		"bottom-right"
	];
	const cornerLabel = (c) => t("corner." + c);
	const inputClass = "dsh-pet-cfg__inp";
	/** 等宽字体栈（路径与命令展示用；不引外部字体，走系统栈，避免多拉一份资源） */
	const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, \"Courier New\", monospace";
	/** 生成一个未占用的宠物 id（pet-2、pet-3…） */
	const nextId = (list) => {
		let n = 2;
		for (;; n++) {
			const id = "pet-" + n;
			if (!list.some((p) => p.id === id)) return id;
		}
	};
	/**
	* 悬浮说明（通用件，本页所有解释小字的唯一去处）：返回**展开到任意元素上**的属性，
	* 带了它就悬浮出气泡（CSS 的 `[data-tip]::after`）。问号与保存按钮共用这一套。
	*
	* 为什么返回属性、而不是包一层 DOM 的组件：宿主常常在 flex 容器里（底部操作区、
	* 卡片头），包一层会把 gap / 对齐 / 拉伸全打乱。展开属性则对布局零影响。
	* 为什么走 data-tip + CSS 而不是行内样式：hover 与过渡只有 CSS 能表达。
	*
	* @param text 说明正文（已翻译）
	* @param end 气泡右对齐（给栅格最右一列 / 贴右缘的元素用，免得气泡顶出设置页）
	*/
	const tip = (text, end = false) => end ? {
		"data-tip": text,
		"data-tip-end": ""
	} : { "data-tip": text };
	/**
	* 问号说明入口：只是气泡的一个宿主外观（圆形 `?`），说明文字走 `tip()` 的同一套机制。
	*
	* 为什么用 `<i>` 而不是 `<button>`：它只是说明入口，点了不该有任何行为，也不该被
	* Tab 当成操作项；真正的可交互入口是它旁边的输入框 / 开关。
	*/
	const q = (text, end = false) => h("i", {
		className: "dsh-pet-cfg__q",
		...tip(text, end),
		"aria-label": text,
		role: "img",
		children: "?"
	});
	/** 卡片头：标题 + 问号说明（+ 可选右侧动作，由调用方自行 append） */
	const cardHead = (title, tip$1, end = false) => h("div", {
		className: "dsh-pet-cfg__cardHead",
		children: [h("span", {
			key: "t",
			className: "dsh-pet-cfg__cardTitle",
			children: title
		}), tip$1 ? q(tip$1, end) : null]
	});
	/** 一个字段：标签（+ 问号）在上、控件在下 */
	const field = (label, control, tip$1, end = false) => h("div", {
		className: "dsh-pet-cfg__field",
		children: [h("span", {
			key: "l",
			className: "dsh-pet-cfg__flabel",
			children: tip$1 ? [label, q(tip$1, end)] : label
		}), control]
	});
	/**
	* 开关的一格：勾选框 + 标题 + 问号。
	* label 为文案键：标题 = t(label)，说明 = t(label + 'Hint')（说明进问号，不再占一行小字）。
	* 说明挂在问号上而不是整格——点标题只切开关，看说明去点问号，两个动作不再抢同一次点击。
	*/
	const toggleCell = (label, value, disabled, onToggle, end = false) => h("div", {
		className: "dsh-pet-cfg__toggle",
		children: [h("label", {
			key: "l",
			children: [h("input", {
				key: "i",
				type: "checkbox",
				checked: value,
				disabled,
				onChange: (e) => onToggle(e.target.checked)
			}), h("span", {
				key: "t",
				children: t(label)
			})]
		}), q(t(label + "Hint"), end)]
	});
	/**
	* 「模型」单下拉选择器（碎碎念 / 对话各一个实例）——照 DSH 对话框右下角的模型选择器写：
	* 一个触发器按钮（当前模型 + 服务商小字 + 箭头）→ 点开一个浮层：搜索框 + 按服务商分组的
	* 模型清单（选中项打勾），最上面一项是「跟随当前对话」。
	*
	* 与 DSH 那份的对应关系：
	*  - 触发器 aria-haspopup/aria-expanded、浮层 role=menu、分组头 + role=menuitemradio[aria-checked]、
	*    搜索 role=searchbox —— 无障碍语义一致；
	*  - 浮层 position:fixed（脱离设置页滚动容器，不被 overflow 裁掉）+ 外部点击 / Esc 关闭 + 滚动跟随；
	*  - 搜索是**大小写不敏感的有序子序列**匹配（DSH 同款：输入 dsc 能命中 DeepSeek Chat）；
	*  - 数据来自 GET /models（宿主 llm 服务），与 DSH 模型选择器同一份来源。
	*
	* 为什么不用两个 <select>：DSH 自己就是"一个按钮 → 一个浮层里的分组清单"，两个下拉框既占地方，
	* 又容易留下"选了服务商没选模型"的非法组合。这里也**不再提供**"手填模型 id"的退路：
	* 列不出模型的服务商本来也没法调用，列出来只会诱人踩坑。
	*
	* 定义在工厂作用域（而非 PetConfigSection 内）：组件类型必须跨渲染稳定，否则每次渲染都会
	* 重新挂载，浮层状态（打开/搜索词/高亮）会当场丢失。
	*/
	const ModelPicker = (props) => {
		const [open, setOpen] = useState(false);
		const [query, setQuery] = useState("");
		const [active, setActive] = useState(0);
		const [pos, setPos] = useState(null);
		const rootRef = useRef(null);
		const panelRef = useRef(null);
		const focusOnceRef = useRef(false);
		const groups = props.catalog ?? [];
		const group = groups.find((g) => g.id === props.value.provider);
		const picked = group?.models.find((m) => m.id === props.value.model);
		const isFollow = props.value.provider === "";
		const triggerLabel = isFollow ? t("modelFollow") : picked?.name ?? props.value.model;
		const triggerSub = isFollow ? "" : group?.name ?? props.value.provider + t("modelUnknown");
		const q$1 = query.trim().toLowerCase();
		const hit = (text) => {
			if (q$1 === "") return true;
			let i = 0;
			for (const ch of text.toLowerCase()) {
				if (ch === q$1[i]) i += 1;
				if (i >= q$1.length) return true;
			}
			return false;
		};
		const rows = [];
		if (q$1 === "") rows.push({
			kind: "follow",
			key: "__follow"
		});
		for (const g of groups) {
			const models = g.models.filter((m) => hit(m.name + " " + m.id));
			if (models.length === 0 && !(q$1 === "" && g.models.length === 0)) continue;
			rows.push({
				kind: "group",
				key: g.id,
				name: g.name
			});
			if (models.length === 0) {
				rows.push({
					kind: "none",
					key: g.id + "/__none"
				});
				continue;
			}
			for (const m of models) rows.push({
				kind: "model",
				key: g.id + "/" + m.id,
				provider: g.id,
				model: m
			});
		}
		const selectable = rows.map((r, i) => r.kind === "group" || r.kind === "none" ? -1 : i).filter((i) => i >= 0);
		const commit = (v) => {
			props.onChange(v);
			setOpen(false);
			setQuery("");
		};
		const pick$1 = (row) => {
			if (!row) return;
			if (row.kind === "follow") commit({
				provider: "",
				model: ""
			});
			else if (row.kind === "model") commit({
				provider: row.provider,
				model: row.model.id
			});
		};
		const step = (dir) => {
			if (selectable.length === 0) return;
			const at = selectable.indexOf(active);
			const next = selectable[at < 0 ? 0 : (at + dir + selectable.length) % selectable.length];
			setActive(next);
			panelRef.current?.querySelector("[data-row=\"" + next + "\"]")?.scrollIntoView({ block: "nearest" });
		};
		useEffect(() => {
			if (!open) return;
			/* 没有 DOM 的环境（预渲染 / 纯逻辑测试替身）不挂全局监听 */
			if (typeof document === "undefined" || typeof window === "undefined") return;
			const el = rootRef.current;
			const place = () => {
				if (!el) return;
				const r = el.getBoundingClientRect();
				const below = window.innerHeight - r.bottom - 12;
				const above = r.top - 12;
				const width = Math.min(Math.max(r.width, 240), Math.max(200, Math.min(420, window.innerWidth - 16)));
				const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
				const up = below < 240 && above > below;
				setPos(up ? {
					left,
					bottom: window.innerHeight - r.top + 4,
					width,
					maxHeight: Math.min(360, above)
				} : {
					left,
					top: r.bottom + 4,
					width,
					maxHeight: Math.min(360, below)
				});
			};
			place();
			const onDown = (e) => {
				const target = e.target;
				if (target && (rootRef.current?.contains(target) === true || panelRef.current?.contains(target) === true)) return;
				setOpen(false);
			};
			const onKey = (e) => {
				if (e.key === "Escape") setOpen(false);
			};
			document.addEventListener("mousedown", onDown, true);
			document.addEventListener("keydown", onKey, true);
			window.addEventListener("scroll", place, true);
			window.addEventListener("resize", place);
			return () => {
				document.removeEventListener("mousedown", onDown, true);
				document.removeEventListener("keydown", onKey, true);
				window.removeEventListener("scroll", place, true);
				window.removeEventListener("resize", place);
			};
		}, [open]);
		const toggle = () => {
			if (props.disabled) return;
			if (!open) {
				focusOnceRef.current = false;
				setQuery("");
				const at = rows.findIndex((r) => r.kind === "model" && r.provider === props.value.provider && r.model.id === props.value.model);
				setActive(at >= 0 ? at : 0);
			}
			if (open) focusOnceRef.current = false;
			setOpen(!open);
		};
		const searchRow = h("input", {
			key: "search",
			/* 面板这一帧才挂到 body 上：挂载后再聚焦，首次打开才拿得到焦点 */
			ref: (el) => {
				if (el && open && !focusOnceRef.current) {
					focusOnceRef.current = true;
					try { el.focus(); } catch (e) { /* ignore */ }
				}
			},
			type: "text",
			className: "dsh-pet-mp__search",
			role: "searchbox",
			placeholder: t("modelSearch"),
			"aria-label": t("modelSearch"),
			value: query,
			disabled: props.disabled,
			onChange: (e) => {
				setQuery(e.target.value);
				setActive(selectable.length > 0 ? selectable[0] : 0);
			},
			onKeyDown: (e) => {
				if (isImeComposing(e)) {
					noteImeEnter(e);
					return;
				}
				if (consumeImeEnterResend(e)) return;
				clearImeEnter();
				if (e.key === "ArrowDown") {
					e.preventDefault();
					step(1);
				} else if (e.key === "ArrowUp") {
					e.preventDefault();
					step(-1);
				} else if (e.key === "Enter") {
					e.preventDefault();
					if (e.repeat === true) return;
					pick$1(rows[active]);
				}
			},
			onKeyUp: clearImeEnter,
			onBlur: clearImeEnter
		});
		const rowNode = (row, index) => {
			if (row.kind === "group") return h("div", {
				key: row.key,
				className: "dsh-pet-mp__group",
				children: row.name
			});
			if (row.kind === "none") return h("div", {
				key: row.key,
				className: "dsh-pet-mp__status",
				children: t("modelNone")
			});
			const checked = row.kind === "follow" ? isFollow : props.value.provider === row.provider && props.value.model === row.model.id;
			return h("button", {
				key: row.key,
				type: "button",
				role: "menuitemradio",
				"aria-checked": checked,
				"data-row": index,
				className: "dsh-pet-mp__item" + (index === active ? " is-active" : ""),
				disabled: props.disabled,
				onClick: () => pick$1(row),
				onMouseMove: () => setActive(index),
				children: [h("span", {
					key: "n",
					className: "dsh-pet-mp__name",
					children: row.kind === "follow" ? t("modelFollow") : row.model.name
				}), h("span", {
					key: "c",
					className: "dsh-pet-mp__check",
					children: checked ? "✓" : ""
				})]
			});
		};
		const portal = typeof rt.createPortal === "function" ? rt.createPortal : null;
		const panelNode = open && pos ? h("div", {
			key: "panel",
			ref: panelRef,
			className: "dsh-pet-mp__panel",
			role: "menu",
			"aria-label": props.label,
			style: {
				left: pos.left + "px",
				top: pos.top === void 0 ? void 0 : pos.top + "px",
				bottom: pos.bottom === void 0 ? void 0 : pos.bottom + "px",
				width: pos.width + "px",
				maxHeight: pos.maxHeight + "px"
			},
			children: [searchRow, props.catalog === null ? h("div", {
				key: "loading",
				className: "dsh-pet-mp__status",
				children: props.failed ? t("modelCatalogFailed") : t("modelLoading")
			}) : rows.length === 0 ? h("div", {
				key: "empty",
				className: "dsh-pet-mp__status",
				role: "status",
				children: groups.length === 0 ? t("modelNoModels") : t("modelEmpty")
			}) : h("div", {
				key: "list",
				className: "dsh-pet-mp__list",
				role: "group",
				children: rows.map(rowNode)
			})]
		}) : null;
		return h("div", {
			ref: rootRef,
			className: "dsh-pet-mp",
			children: [h("button", {
				key: "trigger",
				type: "button",
				className: "dsh-pet-mp__trigger",
				disabled: props.disabled,
				"aria-haspopup": "menu",
				"aria-expanded": open,
				"aria-label": t("modelTriggerAria").replace("{model}", triggerLabel),
				onClick: toggle,
				children: [
					h("span", {
						key: "l",
						className: "dsh-pet-mp__label",
						children: triggerLabel
					}),
					triggerSub ? h("span", {
						key: "s",
						className: "dsh-pet-mp__sub",
						children: triggerSub
					}) : null,
					h("span", {
						key: "c",
						className: "dsh-pet-mp__chevron" + (open ? " is-open" : ""),
						children: "▾"
					})
				]
			}), panelNode && portal && typeof document !== "undefined" && document.body ? portal(panelNode, document.body) : panelNode]
		});
	};
	return function PetConfigSection() {
		const initPets = petBridge.current.filter((p) => !p.extra);
		const extraCount = petBridge.current.filter((p) => p.extra).length;
		const [pets, setPets] = useState(initPets.map((p) => ({
			...p,
			position: { ...p.position }
		})));
		const [selId, setSelId] = useState(initPets[0]?.id ?? "");
		const [saving, setBusy] = useState(false);
		const [loadState, setLoadState] = useState("loading");
		const [loadAttempt, setLoadAttempt] = useState(0);
		const busy = saving || loadState !== "ready";
		const [msg, setMsg] = useState({
			kind: "",
			text: ""
		});
		const rootRef = useRef(null);
		const [dialog, setDialog] = useState(null);
		const [paths, setPaths] = useState(null);
		useEffect(() => {
			fetch("/dsh-columbina-pet-7340/config/meta").then((r) => r.ok ? r.json() : null).then((p) => setPaths(p)).catch(() => console.warn("[dsh-pet] 读取配置文件路径失败"));
		}, []);
		const [notifyEnabled$1, setNotifyEnabled] = useState(true);
		const [whisperImage, setWhisperImage] = useState(false);
		const [chatImage, setChatImage] = useState(false);
		const [confineScreen, setConfineScreen] = useState(false);
		const [physics, setPhysics] = useState({ ...DEFAULT_PHYSICS });
		const [font, setFont] = useState({ ...DEFAULT_FONT });
		const [whisperModel, setWhisperModel] = useState({
			provider: "",
			model: ""
		});
		const [chatModel, setChatModel] = useState({
			provider: "",
			model: ""
		});
		const [chatMemory, setChatMemory] = useState(5);
		const [chatImageLimit, setChatImageLimit] = useState(10);
		const [entryPrompt, setEntryPrompt] = useState("");
		const [catalog, setCatalog] = useState(null);
		const [catalogErr, setCatalogErr] = useState(false);
		const [permMsg, setPermMsg] = useState({
			kind: "",
			text: ""
		});
		const applyConfig = useCallback((merged) => {
			const m = merged.main;
			const loadedPets = m.pets;
			setPets(loadedPets.map((p) => ({
				...p,
				position: { ...p.position }
			})));
			setEntryPrompt(typeof m.whisperPrompt === "string" ? m.whisperPrompt : "");
			setSelId((id) => loadedPets.some((p) => p.id === id) ? id : loadedPets[0]?.id ?? "");
			if (typeof m.notificationsEnabled === "boolean") setNotifyEnabled(m.notificationsEnabled);
			if (typeof m.whisperImageEnabled === "boolean") setWhisperImage(m.whisperImageEnabled);
			if (typeof m.chatImageEnabled === "boolean") setChatImage(m.chatImageEnabled);
			if (typeof m.confineToScreen === "boolean") setConfineScreen(m.confineToScreen);
			if (m.physics && typeof m.physics === "object") setPhysics({
				...DEFAULT_PHYSICS,
				...m.physics
			});
			if (m.font && typeof m.font === "object") setFont({
				...DEFAULT_FONT,
				...m.font
			});
			const wm = m.whisperModel;
			if (wm && typeof wm.provider === "string" && typeof wm.model === "string") setWhisperModel({
				provider: wm.provider,
				model: wm.model
			});
			const cm = m.chatModel;
			if (cm && typeof cm.provider === "string" && typeof cm.model === "string") setChatModel({
				provider: cm.provider,
				model: cm.model
			});
			const cmr = Number(m.chatMemoryRounds);
			if (Number.isFinite(cmr) && cmr >= 0) setChatMemory(cmr);
			const cil = Number(m.chatImageLimit);
			if (Number.isFinite(cil) && cil >= 0) setChatImageLimit(cil);
		}, []);
		useEffect(() => {
			let alive = true;
			const controller = new AbortController();
			loadMerged(controller).then((merged) => {
				if (!alive) return;
				applyConfig(merged);
				setLoadState("ready");
				if (!petBridge.loader?.ready) petBridge.reload();
			}).catch(() => {
				if (alive) setLoadState("error");
			});
			return () => {
				alive = false;
				controller.abort();
			};
		}, [applyConfig, loadAttempt]);
		useEffect(() => {
			let alive = true;
			fetch("/dsh-columbina-pet-7340/models").then((r) => r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))).then((d) => {
				if (!alive) return;
				if (d && Array.isArray(d.providers)) setCatalog(d.providers);
				else setCatalogErr(true);
			}).catch(() => {
				if (alive) setCatalogErr(true);
			});
			return () => {
				alive = false;
			};
		}, []);
		const toggleNotify = async (v) => {
			setNotifyEnabled(v);
			if (v) await requestNotificationPermission();
		};
		/**
		* 「测试弹窗」按钮：发一条测试系统通知，验证整条链路通不通。
		*
		* 顺带承担申请权限的职责——没授权时先申请（借这次用户手势，无手势的自动申请可能被浏览器
		* 静默压制），授权成功再发测试通知。所以这一个按钮同时是「拿权限」和「验链路」的入口，
		* 不需要再单独摆一个「获取权限」按钮。
		*/
		const testNotification = async () => {
			setPermMsg({
				kind: "",
				text: ""
			});
			const r = await requestNotificationPermission();
			if (!r.ok) {
				const reason = r.reason === "unsupported" ? t("notifyDenyUnsupported") : r.reason === "denied" ? t("notifyDenyBlocked") : r.reason === "rejected" ? t("notifyDenyRejected") : t("notifyDenyError") + (r.message ? "：" + r.message : "");
				setPermMsg({
					kind: "err",
					text: reason + (r.reason === "unsupported" ? "" : " " + t("notifyGuide"))
				});
				return;
			}
			try {
				wireNotificationClick(new Notification("测试通知", {
					body: "【dsh-pet】系统通知已就绪。",
					icon: NOTIFY_ICONS.test
				}));
			} catch {}
			setPermMsg({
				kind: "ok",
				text: t("notifyTestOk")
			});
		};
		const cur = pets.find((p) => p.id === selId) ?? null;
		const updateSel = (patch) => setPets((list) => list.map((p) => {
			if (p.id !== selId) return p;
			const { position: posPatch,...rest } = patch;
			return {
				...p,
				...rest,
				position: posPatch ? {
					...p.position,
					...posPatch
				} : p.position
			};
		}));
		const validated = () => {
			for (const p of pets) if (!Number.isFinite(p.size) || p.size <= 0 || !Number.isFinite(p.position.marginX) || !Number.isFinite(p.position.marginY)) {
				setMsg({
					kind: "err",
					text: t("invalid")
				});
				return false;
			}
			if (!Number.isFinite(physics.gravity) || physics.gravity < 0 || !Number.isFinite(physics.restitution) || physics.restitution < 0 || physics.restitution > 1 || !Number.isFinite(physics.groundFriction) || physics.groundFriction < 0 || !Number.isFinite(physics.throwPower) || physics.throwPower <= 0) {
				setMsg({
					kind: "err",
					text: t("invalidPhysics")
				});
				return false;
			}
			if (!modelPairValid(whisperModel) || !modelPairValid(chatModel)) {
				setMsg({
					kind: "err",
					text: t("invalidModel")
				});
				return false;
			}
			if (!Number.isFinite(chatMemory) || chatMemory < 0) {
				setMsg({
					kind: "err",
					text: t("invalidChatMemory")
				});
				return false;
			}
			if (!Number.isFinite(chatImageLimit) || chatImageLimit < 0) {
				setMsg({
					kind: "err",
					text: t("invalidChatImageLimit")
				});
				return false;
			}
			if (!FONT_PRESETS.some((p) => p.id === font.family) || !Number.isFinite(font.size) || font.size < FONT_SIZE_MIN || font.size > FONT_SIZE_MAX) {
				setMsg({
					kind: "err",
					text: t("invalidFont")
				});
				return false;
			}
			return true;
		};
		const panelRef = useRef(null);
		useEffect(() => {
			const panel = panelRef.current = { alive: true, saving: false };
			return () => { panel.alive = false; };
		}, []);
		const submit = async (run, success, refreshDraft = false) => {
			const panel = panelRef.current;
			if (!panel?.alive || panel.saving || busy) return;
			panel.saving = true;
			setBusy(true);
			setMsg({ kind: "", text: "" });
			try {
				const merged = await petBridge.write(run);
				if (!panel.alive) return;
				if (merged && refreshDraft) applyConfig(merged);
				setMsg({ kind: "ok", text: t(success) });
			} catch (error) {
				if (!panel.alive) return;
				if (error?.corrupt) setDialog({
					kind: "corrupt",
					path: typeof error.userFile === "string" ? error.userFile : paths?.user ?? ""
				});
				else setMsg({ kind: "err", text: t("loadError") });
			} finally {
				panel.saving = false;
				if (panel.alive) setBusy(false);
			}
		};
		const save = (force = false) => {
			if (busy || !validated()) return;
			return submit(() => writeMerged("config" + (force === true ? "?force=1" : ""), "PUT", {
				source: "settings-panel",
				pets,
				notificationsEnabled: notifyEnabled$1,
				whisperImageEnabled: whisperImage,
				chatImageEnabled: chatImage,
				confineToScreen: confineScreen,
				physics,
				whisperModel,
				chatModel,
				chatMemoryRounds: chatMemory,
				chatImageLimit,
				font
			}), "saved");
		};
		const saveRef = useRef(() => {});
		useEffect(() => {
			saveRef.current = () => void save();
		});
		useEffect(() => {
			const onKey = (e) => {
				if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
				if (e.key.toLowerCase() !== "s") return;
				const root = rootRef.current;
				if (!root || !root.isConnected || root.getClientRects().length === 0) return;
				e.preventDefault();
				saveRef.current();
			};
			document.addEventListener("keydown", onKey);
			return () => document.removeEventListener("keydown", onKey);
		}, []);
		const sync = () => setDialog({ kind: "sync" });
		/**
		* 全部宠物都 display=none 时的恢复入口（1.2.3）。
		* 为什么需要：none 会让网页半不渲染、桌面 helper 不启动、连托盘图标都没有，
		* 屏幕上就没有任何还能点的地方了——只剩这个设置页。所以这里必须给一键回来的按钮。
		*/
		const hiddenPets = pets.filter((p) => p.display === "none");
		const allHidden = pets.length > 0 && hiddenPets.length === pets.length;
		const restoreHidden = () => submit(async () => {
			let merged;
			const restored = new Set();
			const panel = panelRef.current;
			try {
				for (const p of hiddenPets) {
					merged = await writeMerged("pet-display", "POST", {
						id: p.id,
						display: "desktop",
						source: "settings-panel"
					});
					restored.add(p.id);
				}
				return merged;
			} catch (error) {
				// 中途失败只修正已经恢复的显示位置，保留其余草稿。
				if (panel.alive && restored.size) setPets((list) => list.map((p) =>
					restored.has(p.id) ? { ...p, display: "desktop" } : p));
				throw error;
			}
		}, "hiddenRestored", true);
		const doSync = () => submit(() => writeMerged("config", "POST"), "saved", true);
		const addPet = () => {
			const tpl = petBridge.template;
			if (!tpl) return;
			const id = nextId(pets);
			setPets((list) => [...list, {
				id,
				name: id,
				size: tpl.size,
				balanceEnabled: tpl.balanceEnabled,
				whisperEnabled: tpl.whisperEnabled,
				workStatusEnabled: tpl.workStatusEnabled,
				fixedEnabled: tpl.fixedEnabled,
				display: tpl.display,
				position: { ...tpl.position }
			}]);
			setSelId(id);
		};
		const removeSel = () => {
			setDialog({ kind: pets.length <= 1 ? "lastOne" : "remove" });
		};
		const doRemove = () => {
			const list = pets.filter((p) => p.id !== selId);
			setPets(list);
			setSelId(list[0].id);
		};
		/** 宠物数值输入（大小 / 水平偏移 / 垂直偏移）——宽度交给栅格，不再各自写死 */
		const numInput = (key, value, setter) => h("input", {
			type: "number",
			className: inputClass,
			step: key === "size" ? "10" : "1",
			min: key === "size" ? "120" : "",
			value: String(value),
			disabled: busy,
			onChange: (e) => setter(Number(e.target.value))
		});
		/** 物理参数的一格：标签 + 问号在上、数字输入在下（说明进问号） */
		const physField = (key, step, min, end = false) => field(t("physics." + key), h("input", {
			type: "number",
			className: inputClass,
			step,
			min,
			value: String(physics[key]),
			disabled: busy,
			onChange: (e) => setPhysics((p) => ({
				...p,
				[key]: Number(e.target.value)
			}))
		}), t("physics." + key + "Hint"), end);
		/** 「全局默认」的一个数字格：标签 + 问号在上、数字输入在下（说明 = t(label + 'Hint') 进问号） */
		const globalNumField = (label, value, setter) => field(t(label), h("input", {
			type: "number",
			className: inputClass,
			step: "1",
			min: "0",
			value: String(value),
			disabled: busy,
			onChange: (e) => setter(Number(e.target.value))
		}), t(label + "Hint"));
		/** 「AI 模型」的一格：标签 + 问号在上、单下拉选择器在下 */
		const modelCell = (key, value, setter, end = false) => {
			const label = t(key === "whisperModel" ? "whisperModelLabel" : "chatModelLabel");
			return field(label, h(ModelPicker, {
				label,
				value,
				disabled: busy,
				catalog,
				failed: catalogErr,
				onChange: setter
			}), t("modelFieldHint"), end);
		};
		return h("section", {
			ref: rootRef,
			className: "dsh-pet-cfg",
			style: { maxWidth: "720px" },
			children: [
				h("h2", {
					className: "dsh-pet-cfg__title",
					children: [t("nav"), q(extraCount > 0 ? t("intro") + "\n" + t("extraPetsHint").replace("{n}", String(extraCount)) : t("intro"))]
				}),
				loadState === "ready" && allHidden ? h("div", {
					role: "alert",
					className: "dsh-pet-cfg__hidden",
					children: [
						h("span", { key: "t", children: t("hiddenBanner") }),
						h("button", {
							key: "b",
							type: "button",
							className: "dsh-pet-cfg__btn",
							disabled: busy,
							onClick: () => void restoreHidden(),
							children: t("hiddenRestore")
						})
					]
				}) : null,
				loadState !== "ready" ? h("div", {
					role: loadState === "error" ? "alert" : "status",
					className: "dsh-pet-cfg__actions",
					children: [h("span", { children: t(loadState === "error" ? "loadError" : "loading") }), loadState === "error" ? h("button", {
						type: "button",
						className: "dsh-pet-cfg__btn",
						onClick: () => {
							setLoadState("loading");
							setLoadAttempt((attempt) => attempt + 1);
						},
						children: t("retry")
					}) : null]
				}) : null,
				h("div", {
					className: "dsh-pet-cfg__tabs",
					children: [
						h("span", {
							key: "label",
							className: "dsh-pet-cfg__tabsLabel",
							children: t("petsLabel")
						}),
						...pets.map((p) => h("button", {
							key: p.id,
							type: "button",
							onClick: () => setSelId(p.id),
							className: "dsh-pet-cfg__tab" + (p.id === selId ? " is-active" : ""),
							children: (p.name || p.id) + " (" + p.size + "px)"
						})),
						h("button", {
							key: "add",
							type: "button",
							onClick: addPet,
							disabled: busy,
							className: "dsh-pet-cfg__tab is-ghost",
							children: "+ " + t("add")
						})
					]
				}),
				cur ? h("div", {
					className: "dsh-pet-cfg__card",
					children: [
						h("div", {
							className: "dsh-pet-cfg__cardHead",
							children: [
								h("span", {
									key: "t",
									className: "dsh-pet-cfg__cardTitle",
									children: t("petCardTitle")
								}),
								q(t("petCardHint")),
								h("div", {
									key: "acts",
									style: {
										marginLeft: "auto",
										display: "flex",
										alignItems: "center",
										gap: "6px"
									},
									children: [
										msg.text ? h("span", {
											key: "msg",
											className: "dsh-pet-cfg__msg" + (msg.kind === "err" ? " is-err" : ""),
											children: msg.text
										}) : null,
										h("button", {
											key: "sv",
											type: "button",
											onClick: () => void save(),
											disabled: busy,
											className: "dsh-pet-cfg__btn is-primary is-sm",
											...tip(t("saveHotkey")),
											children: t("save")
										}),
										h("button", {
											key: "rm",
											type: "button",
											onClick: removeSel,
											disabled: busy,
											className: "dsh-pet-cfg__btn is-danger is-sm",
											children: t("remove")
										})
									]
								})
							]
						}),
						h("div", {
							className: "dsh-pet-cfg__grid3",
							children: [
								field(t("nameLabel"), h("input", {
									type: "text",
									className: inputClass,
									value: String(cur.name ?? ""),
									disabled: busy,
									maxLength: 50,
									onChange: (e) => updateSel({ name: e.target.value })
								}), t("nameHint")),
								field(t("sizeLabel"), numInput("size", cur.size, (v) => updateSel({ size: v })), t("sizeHint")),
								field(t("displayLabel"), h("select", {
									className: inputClass,
									value: cur.display,
									disabled: busy,
									onChange: (e) => updateSel({ display: e.target.value }),
									children: PET_DISPLAYS.map((d) => h("option", {
										key: d,
										value: d,
										children: t("display." + d)
									}))
								}), t("displayHint"), true)
							]
						}),
						h("div", {
							className: "dsh-pet-cfg__grid3",
							children: [
								field(t("cornerLabel"), h("select", {
									className: inputClass,
									value: cur.position.corner,
									disabled: busy,
									onChange: (e) => updateSel({ position: { corner: e.target.value } }),
									children: CORNERS.map((c) => h("option", {
										key: c,
										value: c,
										children: cornerLabel(c)
									}))
								}), t("cornerHint")),
								field(t("marginX"), numInput("marginX", cur.position.marginX, (v) => updateSel({ position: { marginX: v } })), t("marginXHint")),
								field(t("marginY"), numInput("marginY", cur.position.marginY, (v) => updateSel({ position: { marginY: v } })), t("marginYHint"), true)
							]
						}),
						h("div", {
							className: "dsh-pet-cfg__grid4",
							children: [
								toggleCell("balanceEnabled", !!cur.balanceEnabled, busy, (v) => updateSel({ balanceEnabled: v })),
								toggleCell("whisperEnabled", !!cur.whisperEnabled, busy, (v) => updateSel({ whisperEnabled: v })),
								toggleCell("workStatusEnabled", !!cur.workStatusEnabled, busy, (v) => updateSel({ workStatusEnabled: v })),
								toggleCell("fixedEnabled", !!cur.fixedEnabled, busy, (v) => updateSel({ fixedEnabled: v }), true)
							]
						}),
						field(t("personaLabel"), h("div", {
							className: "dsh-pet-cfg__persona",
							children: [h("textarea", {
								className: inputClass + " dsh-pet-cfg__area",
								rows: 3,
								value: String(cur.whisperPrompt ?? ""),
								disabled: busy,
								placeholder: entryPrompt,
								onChange: (e) => updateSel({ whisperPrompt: e.target.value })
							}), h("span", {
								className: "dsh-pet-cfg__count",
								children: t("personaCount").replace("{n}", String(String(cur.whisperPrompt ?? "").length))
							})]
						}), t("personaHint"))
					]
				}) : h("p", {
					className: "dsh-pet-cfg__note",
					children: t("emptyPets")
				}),
				h("div", {
					className: "dsh-pet-cfg__card",
					children: [cardHead(t("globalTitle"), t("globalHint")), h("div", {
						className: "dsh-pet-cfg__grid4",
						children: [
							toggleCell("notifyToggle", notifyEnabled$1, busy, (v) => void toggleNotify(v)),
							toggleCell("whisperImageToggle", whisperImage, busy, setWhisperImage),
							toggleCell("chatImageToggle", chatImage, busy, setChatImage),
							toggleCell("confineToggle", confineScreen, busy, setConfineScreen, true)
						]
					})]
				}),
				h("div", {
					className: "dsh-pet-cfg__card",
					children: [
						cardHead(t("fontTitle"), t("fontHint")),
						h("div", {
							className: "dsh-pet-cfg__grid2",
							children: [field(t("fontFamilyLabel"), h("select", {
								className: inputClass,
								value: font.family,
								disabled: busy,
								onChange: (e) => setFont((f) => ({
									...f,
									family: e.target.value
								})),
								children: FONT_PRESETS.map((p) => h("option", {
									key: p.id,
									value: p.id,
									children: t("font." + p.id)
								}))
							}), t("fontFamilyHint")), field(t("fontSizeLabel"), h("input", {
								type: "number",
								className: inputClass,
								step: "1",
								min: String(FONT_SIZE_MIN),
								max: String(FONT_SIZE_MAX),
								value: String(font.size),
								disabled: busy,
								onChange: (e) => setFont((f) => ({
									...f,
									size: Number(e.target.value)
								}))
							}), t("fontSizeHint"), true)]
						}),
						h("div", {
							className: "dsh-pet-cfg__grid2",
							children: [toggleCell("fontFollowToggle", font.followPet, busy, (v) => setFont((f) => ({
								...f,
								followPet: v
							})))]
						})
					]
				}),
				h("div", {
					className: "dsh-pet-cfg__card",
					children: [
						cardHead(t("modelTitle"), t("modelHint")),
						catalogErr ? h("p", {
							className: "dsh-pet-cfg__note",
							style: { color: "var(--dsw-alias-state-error-primary)" },
							children: t("modelCatalogFailed")
						}) : null,
						h("div", {
							className: "dsh-pet-cfg__grid2",
							children: [modelCell("whisperModel", whisperModel, setWhisperModel), modelCell("chatModel", chatModel, setChatModel, true)]
						}),
						h("div", {
							className: "dsh-pet-cfg__grid4",
							children: [globalNumField("chatMemory", chatMemory, setChatMemory), globalNumField("chatImageLimit", chatImageLimit, setChatImageLimit)]
						})
					]
				}),
				h("div", {
					className: "dsh-pet-cfg__card",
					children: [
						cardHead(t("physicsTitle"), t("physicsHint")),
						h("div", {
							className: "dsh-pet-cfg__grid4",
							children: [
								physField("gravity", "50", "0"),
								physField("restitution", "0.01", "0"),
								physField("groundFriction", "0.1", "0"),
								physField("throwPower", "0.05", "0.05", true)
							]
						}),
						h("div", {
							className: "dsh-pet-cfg__grid2",
							children: [toggleCell("physicsCeilingBounce", physics.ceilingBounce, busy, (v) => setPhysics((p) => ({
								...p,
								ceilingBounce: v
							}))), toggleCell("physicsPetCollision", physics.petCollision, busy, (v) => setPhysics((p) => ({
								...p,
								petCollision: v
							})), true)]
						})
					]
				}),
				h("div", {
					className: "dsh-pet-cfg__actions",
					children: [
						h("button", {
							type: "button",
							disabled: busy,
							onClick: () => void save(),
							className: "dsh-pet-cfg__btn is-primary",
							...tip(t("saveHotkey")),
							children: t("save")
						}),
						h("button", {
							type: "button",
							disabled: busy,
							onClick: sync,
							className: "dsh-pet-cfg__btn",
							children: t("sync")
						}),
						h("button", {
							type: "button",
							onClick: () => void testNotification(),
							className: "dsh-pet-cfg__btn",
							children: t("notifyTest")
						}),
						q(t("syncHint")),
						msg.text ? h("span", {
							className: "dsh-pet-cfg__msg" + (msg.kind === "err" ? " is-err" : ""),
							children: msg.text
						}) : null,
						permMsg.text ? h("span", {
							className: "dsh-pet-cfg__msg" + (permMsg.kind === "err" ? " is-err" : ""),
							children: permMsg.text
						}) : null
					]
				}),
				paths ? h("div", {
					className: "dsh-pet-cfg__card",
					children: [
						cardHead(t("configMeta"), t("configMetaHint")),
						h("div", {
							className: "dsh-pet-cfg__path",
							children: t("defaultConfig") + "：" + paths.default
						}),
						h("div", {
							className: "dsh-pet-cfg__path",
							children: t("userConfig") + "：" + paths.user
						}),
						h("div", {
							className: "dsh-pet-cfg__path",
							children: t("animationDir") + "：" + paths.animations
						}),
						paths.memes ? h("div", {
							className: "dsh-pet-cfg__path",
							children: t("memesDir") + "：" + paths.memes
						}) : null
					]
				}) : null,
				paths && paths.storage && paths.storage.length > 0 ? h("div", {
					className: "dsh-pet-cfg__card",
					children: [
						cardHead(t("storageTitle"), t("storageHint")),
						...paths.storage.map((s) => h("div", {
							key: s.key,
							className: "dsh-pet-cfg__path",
							children: [h("b", {
								key: "p",
								style: { fontFamily: MONO },
								children: s.path
							}), h("span", {
								key: "d",
								children: " — " + t("storage." + s.key) + (s.exists === false ? t("storageMissing") : "")
							})]
						})),
						h("div", {
							key: "ut",
							className: "dsh-pet-cfg__cardTitle",
							style: { marginTop: "4px" },
							children: t("uninstallTitle")
						}),
						h("div", {
							key: "u1",
							className: "dsh-pet-cfg__note",
							children: t("uninstallStep1")
						}),
						h("div", {
							key: "u2",
							className: "dsh-pet-cfg__note",
							children: t("uninstallStep2")
						}),
						h("div", {
							key: "cmd",
							className: "dsh-pet-cfg__cmd",
							children: t("uninstallCmd").replace("{profile}", paths.profile || "<profile>")
						}),
						h("div", {
							key: "u3",
							className: "dsh-pet-cfg__note",
							children: t("uninstallStep3")
						})
					]
				}) : null,
				dialog ? h("div", {
					style: {
						position: "fixed",
						inset: 0,
						zIndex: 2147483647,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						background: "rgba(0, 0, 0, 0.45)"
					},
					onClick: () => setDialog(null),
					children: h("div", {
						style: {
							width: "340px",
							maxWidth: "calc(100vw - 40px)",
							background: "var(--dsw-alias-bg-layer-1)",
							border: "1px solid var(--dsw-alias-border-l2)",
							borderRadius: "12px",
							padding: "16px 18px",
							boxShadow: "0 8px 30px rgba(0, 0, 0, 0.35)",
							display: "flex",
							flexDirection: "column",
							gap: "12px"
						},
						onClick: (e) => e.stopPropagation(),
						children: [
							h("div", {
								style: {
									fontSize: "14px",
									fontWeight: 500,
									color: "var(--dsw-alias-label-primary)"
								},
								children: dialog.kind === "corrupt" ? t("corruptTitle") : t("confirmTitle")
							}),
							h("div", {
								style: {
									fontSize: "13px",
									lineHeight: "20px",
									color: "var(--dsw-alias-label-secondary)"
								},
								children: dialog.kind === "remove" ? t("confirmRemove").replace("{id}", selId) : dialog.kind === "lastOne" ? t("atLeastOne") : dialog.kind === "corrupt" ? t("corruptBody").replace("{path}", dialog.path) : t("confirmSync")
							}),
							h("div", {
								style: {
									display: "flex",
									gap: "8px",
									justifyContent: "flex-end"
								},
								children: dialog.kind === "lastOne" ? [h("button", {
									key: "ok",
									type: "button",
									onClick: () => setDialog(null),
									className: "dsh-pet-cfg__btn is-primary",
									children: t("ok")
								})] : [h("button", {
									key: "cancel",
									type: "button",
									onClick: () => setDialog(null),
									className: "dsh-pet-cfg__btn",
									children: t("cancel")
								}), h("button", {
									key: "confirm",
									type: "button",
									onClick: () => {
										const d = dialog;
										setDialog(null);
										if (d.kind === "remove") doRemove();
										else if (d.kind === "corrupt") save(true);
										else doSync();
									},
									className: "dsh-pet-cfg__btn " + (dialog.kind === "sync" ? "is-primary" : "is-danger"),
									children: dialog.kind === "remove" ? t("remove") : dialog.kind === "corrupt" ? t("corruptConfirm") : t("sync")
								})]
							})
						]
					})
				}) : null
			]
		});
	};
}

//#endregion
//#region pet/panel-theme
// 只为桌宠自己的卡片设色，不改变宿主主题。桌面和网页各用自己的本机偏好。
function petPanelColors(selector) {
	return `
	${selector}{color-scheme:light;--paper:#fff;--canvas:#f5f7fe;--field:#f6f8ff;--rail:#e8ecf8;--edge:#dde5f9;
		--ink:#212f54;--muted:#53658a;--link:#3e56b5;--hover:#e9edff;--select:#5067c9;--focus:#7d97fa;
		--thumb:#becbee;--off:#a7b4d1;--bar:#b4c4f7;--ok:#28736b;--warn:#92591a;--danger:#ab344a;--danger-bg:#fff0f1}
	${selector}[data-night]{color-scheme:dark;--paper:#1b2540;--canvas:#10182d;--field:#131d35;--rail:#10192f;--edge:#344364;
		--ink:#eff2ff;--muted:#b5c2e4;--link:#b3c4ff;--hover:#2b3b61;--select:#526bc6;--focus:#aabaff;
		--thumb:#475983;--off:#52617f;--bar:#566caf;--ok:#85d9c8;--warn:#efbe7d;--danger:#ffb6bf;--danger-bg:#482739}
	`;
}

let petThemeChoice;
function bindPetTheme(panel, button, language) {
	const key = "columbina-panel-theme";
	let night = petThemeChoice === "dark";
	try { night = localStorage.getItem(key) === "dark"; } catch { /* 存储不可用时仍可切换 */ }
	function update() {
		panel.toggleAttribute("data-night", night);
		const label = language === "ja" ? (night ? "ライトモードに切り替え" : "ダークモードに切り替え") :
			language === "en" ? (night ? "Switch to light mode" : "Switch to dark mode") : (night ? "切换到浅色" : "切换到深色");
		button.title = label;
		button.setAttribute("aria-label", label);
		button.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
			(night ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>' :
				'<path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z"/><path d="m17 3 1.1 2.9L21 7l-2.9 1.1L17 11l-1.1-2.9L13 7l2.9-1.1Z" fill="currentColor" stroke="none"/>') + '</svg>';
	}
	button.onclick = () => {
		night = !night;
		petThemeChoice = night ? "dark" : "light";
		try { localStorage.setItem(key, petThemeChoice); } catch { /* 仅本次有效 */ }
		update();
	};
	update();
}

// 设置和用量面板共用。移出窗口后系统可能吃掉 pointerup，回到窗口时再检查左键。
function bindPanelDrag(card, head, onChange) {
	if (!head) return () => {};
	const abort = new AbortController();
	const options = { signal: abort.signal, capture: true };
	let drag, moved = false;
	function place(x, y) {
		card.style.margin = "0";
		card.style.right = card.style.bottom = "auto";
		card.style.left = Math.round(Math.max(8, Math.min(x, window.innerWidth - card.offsetWidth - 8))) + "px";
		card.style.top = Math.round(Math.max(8, Math.min(y, window.innerHeight - card.offsetHeight - 8))) + "px";
		onChange?.(!!drag);
	}
	function fit() {
		const r = card.getBoundingClientRect();
		if (moved) place(r.left, r.top);
		else onChange?.(!!drag);
	}
	function stop(e) {
		if (!drag || (e?.pointerId != null && e.pointerId !== drag.id)) return;
		const { id } = drag;
		drag = null;
		if (head.hasPointerCapture(id)) head.releasePointerCapture(id);
		onChange?.(false);
	}
	head.addEventListener("pointerdown", e => {
		if (drag || e.button !== 0 || !e.isPrimary || e.target.closest("button,input,select,a")) return;
		const r = card.getBoundingClientRect();
		drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
		try { head.setPointerCapture(drag.id); } catch { /* 窗口监听仍可收尾 */ }
		e.preventDefault();
		onChange?.(true);
	}, options);
	window.addEventListener("pointermove", e => {
		if (!drag || e.pointerId !== drag.id) return;
		if (!(e.buttons & 1)) return stop(e);
		moved = true;
		place(e.clientX - drag.dx, e.clientY - drag.dy);
	}, options);
	for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, stop, { signal: abort.signal, capture: type !== "blur" });
	head.addEventListener("lostpointercapture", stop, options);
	document.addEventListener("visibilitychange", stop, options);
	window.addEventListener("resize", fit, options);
	const observer = new ResizeObserver(fit);
	observer.observe(card);
	return () => {
		stop();
		abort.abort();
		observer.disconnect();
	};
}
//#endregion
//#region pet/usage
// 用量中心只在打开和操作时读取宿主。桌面和网页复用同一套视图与交互。
function openColumbinaUsage({ base, language, onOpen }) {
	document.getElementById("columbina-usage")?.close();
	const t = (zh, en, ja) => language === "ja" ? ja : language === "en" ? en : zh;
	const title = t("用量中心", "Usage center", "使用量センター");
	const overview = t("用户总览", "Overview", "概要");
	const ledger = t("用量账本", "Ledger", "利用履歴");
	const options = t("统计设置", "Settings", "集計設定");
	const rates = t("计价设置", "Pricing", "単価設定");
	const unknown = t("未上报", "Not reported", "未報告");
	const noPrice = t("未计价", "Unpriced", "未計算");
	const sourceNames = {
		session: t("DSH 会话", "DSH sessions", "DSH 会話"),
		chat: t("桌宠对话", "Pet chat", "マスコット会話"),
		whisper: t("AI 碎碎念", "AI whispers", "AI のつぶやき")
	};
	const statusNames = { ok: t("完成", "Completed", "完了"), failed: t("失败", "Failed", "失敗"), aborted: t("中断", "Interrupted", "中断") };
	const fields = {
		input: t("普通输入", "Input", "通常入力"), read: t("缓存读取", "Cache read", "キャッシュ読取"),
		write: t("缓存写入", "Cache write", "キャッシュ書込"), output: t("输出", "Output", "出力")
	};
	const periods = { today: t("今天", "Today", "今日"), week: t("近 7 天", "7 days", "7 日間"), month: t("本月", "Month", "今月"), all: t("全部", "All", "全期間") };
	const fmt = value => value == null ? unknown : value.toLocaleString("en-US");
	const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
	const cost = value => value == null ? noPrice : value > 0 && value < 0.000001 ? "<¥0.000001" :
		"¥" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
	const calls = n => t(fmt(n) + " 次", fmt(n) + (n === 1 ? " call" : " calls"), fmt(n) + " 回");
	const modelName = m => [m.provider, m.model].filter(Boolean).join(" / ") || t("未知模型", "Unknown model", "モデル不明");
	const date = at => new Date(at).toLocaleDateString(t("zh-CN", "en-CA", "ja-JP"));
	const oldFocus = document.activeElement;
	const shell = document.createElement("div");
	shell.id = "columbina-usage";
	shell.setAttribute("role", "dialog");
	shell.setAttribute("aria-label", title);
	shell.lang = language || "zh";
	shell.tabIndex = -1;
	shell.style.cssText = "position:fixed;z-index:2147483646;pointer-events:auto;outline:none;width:min(464px,100vw - 16px);height:min(672px,100vh - 16px);inset:0;margin:auto";
	const root = shell.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = `
	${petPanelColors("article")}
	*{box-sizing:border-box}
	article{height:100%;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--edge);border-radius:22px;background:var(--canvas);
		color:var(--ink);box-shadow:0 12px 40px #13255438,0 3px 9px #22345a1a;font:13px/1.5 system-ui,"Microsoft YaHei UI",sans-serif;
		text-align:left;font-variant-numeric:tabular-nums;letter-spacing:normal;user-select:text;container-type:inline-size}
	button,select,input{font:inherit;line-height:1.4;color:inherit;border:0;min-width:0;border-radius:9px;background:transparent;padding:7px 10px}
	button,select,summary{cursor:pointer}button,summary{touch-action:manipulation}button{font-weight:550}
	button:hover,summary:hover{background:var(--hover)}button:disabled{opacity:.45;cursor:default}
	button:focus-visible,summary:focus-visible,select:focus,input:focus{outline:2px solid var(--focus);outline-offset:-1px}
	header,.row,.tabs,.toolbar,.stat,.item,summary{display:flex;align-items:center;gap:8px}
	header{cursor:move;user-select:none;touch-action:none;padding:14px 17px 11px;background:var(--paper);gap:5px}
	.logo{width:30px;height:30px;flex-shrink:0;color:var(--link)}
	.heading{font-size:17px;letter-spacing:.01em;white-space:nowrap;font-weight:680}
	.chip{font-size:11px;margin-left:3px;max-width:28%;border-radius:6px;padding:2px 6px;color:var(--muted);background:var(--rail)}
	.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
	.end{margin-left:auto}.grow{flex:1;min-width:0}
	.icon{padding:6px;color:var(--muted);line-height:0;flex:none}
	svg{display:block}
	.tabs{background:var(--paper);border-bottom:1px solid var(--edge);padding:0 16px;gap:18px}
	.tabs button{border-radius:0;border-bottom:2px solid transparent;padding:7px 1px 10px;color:var(--muted);white-space:nowrap}
	.tabs .active{border-bottom-color:var(--link);color:var(--link);font-weight:700}
	.tabs .state{margin-left:auto;font-size:11px;color:var(--ok);display:flex;align-items:center;gap:5px;padding-bottom:3px}
	.state:before{content:"";display:inline-block;border-radius:50%;height:6px;width:6px;background:currentColor}
	.tabs .off,.warn{color:var(--warn)}
	main{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--thumb) transparent;padding:14px 16px 20px;min-height:0;flex:1}
	.account{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;margin-bottom:10px;color:var(--muted);font-size:12px}
	.account b{color:var(--ink);font-size:14px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
	.account button{padding:4px 6px}.history{width:100%;font-size:12px;line-height:1.5}
	.toolbar{margin-bottom:12px;flex-wrap:wrap;gap:5px}
	.segment{background:var(--rail);display:flex;gap:2px;padding:3px;border-radius:11px}
	.segment button{font-size:12px;color:var(--muted);padding:5px 9px}
	.segment .active{box-shadow:0 2px 4px #28448018;background:var(--paper);color:var(--link)}
	.link{color:var(--link);font-size:12px}.hero{position:relative;overflow:hidden;padding:17px 18px 15px;border-radius:17px;color:#fff;
		background:radial-gradient(ellipse at 92% 5%,#706cc2 0,transparent 51%),linear-gradient(117deg,#1e2c55,#354a89 74%,#4859a1)}
	.orbit{position:absolute;right:-10px;top:-8px;width:146px;pointer-events:none}
	.hero .caption{color:#dbe5ff;font-size:12px}.hero strong{position:relative;display:block;font-size:clamp(21px,8cqw,35px);line-height:1.25;letter-spacing:-.025em;margin:3px 0 8px;overflow-wrap:anywhere}
	.hero .row{position:relative;flex-wrap:wrap;gap:6px 14px}
	.hero .foot{border-top:1px solid #ffffff28;padding-top:10px;margin-top:12px;font-size:12px}
	.hero button{padding:3px 7px;color:white;background:#ffffff1a;font-size:12px}.hero button:hover{background:#ffffff33}
	.stat{padding:13px 2px 2px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 17px}
	.stat .row{gap:6px;font-size:12px;justify-content:space-between;flex-wrap:wrap}
	.dot{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:5px}
	.stat b{font-weight:650}
	.block{border-radius:15px;background:var(--paper);border:1px solid var(--edge);padding:12px 14px;margin-top:11px}
	.block:first-child{margin-top:0}
	h3,h4,p{margin:0}h3{font-size:14px}h4{font-size:13px}p,.muted{font-size:12px;color:var(--muted);line-height:1.65}
	p{margin-top:7px;overflow-wrap:anywhere}.small{font-size:11px}
	.chart{height:97px;display:flex;gap:3px;margin-top:9px}
	.chart button{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:end;padding:0;gap:5px;font-size:11px;color:var(--muted)}
	.chart .value{font-size:10px;line-height:1;color:var(--muted)}
	.chart i{display:block;max-width:30px;width:74%;border-radius:5px 5px 2px 2px;background:var(--bar)}
	.chart:not(.hourly) button:last-child:not(.blank) i,.chart button:not(.blank):hover i{background:var(--link)}
	.chart .blank i{background:var(--rail)}
	.insights{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:11px}
	.insight{border-radius:14px;text-align:left;background:var(--paper);border:1px solid var(--edge);padding:10px 13px;min-width:0;font-weight:400}
	.insight strong{display:block;font-size:22px;letter-spacing:-.02em;line-height:1.4}
	.insight .meter{max-width:none}.insight .meter i{background:#33a399}
	.insight .small{overflow-wrap:anywhere}.insight .row{justify-content:space-between;color:var(--link)}
	.rhythm .segment button{padding:4px 8px}
	.rhythm .small{font-size:11px}.rhythm .stat{border-top:1px solid var(--edge);margin-top:9px;padding-top:9px}
	.rhythm .hint{display:block;font-size:11px;margin:6px 0 0;min-height:17px}
	.chart.hourly{gap:1px;position:relative;margin-bottom:20px;height:77px}
	.hourly span{position:absolute;bottom:-19px}
	.calendar{display:grid;grid-template-columns:15px;grid-auto-flow:column;grid-template-rows:repeat(7,16px);grid-auto-columns:minmax(0,1fr);gap:4px;margin-top:6px}
	.calendar button,.legend i{border-radius:4px;padding:0;background:var(--rail)}
	.calendar button:hover{outline:2px solid var(--link);outline-offset:0}
	.legend{display:flex;gap:3px;align-items:center;font-size:10px}
	.legend i{width:11px;height:11px;border-radius:3px}
	[data-heat="1"]{background:color-mix(in srgb,var(--rail),#6484ed 24%)!important}
	[data-heat="2"]{background:color-mix(in srgb,var(--rail),#6385e6 52%)!important}
	[data-heat="3"]{background:#6183d6!important}
	[data-heat="4"]{background:#4252ac!important}
	[data-night] [data-heat="4"]{background:#b4c6ff!important}
	.calendar-nav{justify-content:space-between;color:var(--muted);margin-top:6px}
	.calendar-nav button{padding:2px 6px}.calendar-nav{flex-wrap:wrap;gap:4px}
	.calendar-nav .row{gap:4px}
	.trace{border-top:1px dashed var(--edge);padding:8px 0;margin-top:6px;overflow-wrap:anywhere}
	.trace .row{flex-wrap:wrap;gap:3px 8px;font-size:12px}.trace .stat{padding-top:5px}
	.filters .segment button{flex:1}
	.item{width:100%;justify-content:space-between;text-align:left;padding:9px 4px;font-size:12px}
	.item+.item,details+details{border-top:1px solid var(--edge)}
	.meter{height:4px;display:block;background:var(--rail);border-radius:6px;margin-top:5px;max-width:90%}
	.meter i{display:block;height:100%;border-radius:6px;background:#849ae8}
	.item b{display:block;font-weight:650}.right{text-align:right}
	.actions{flex-wrap:wrap;gap:5px;margin-top:12px}
	.primary{color:white;background:#475fba;padding:9px 14px}.primary:hover{background:#354ea9}
	.danger{color:var(--danger);background:var(--danger-bg)}.danger:hover{box-shadow:inset 0 0 0 1px currentColor}
	select,input{background:var(--paper);border:1px solid var(--edge);padding:8px;max-width:100%;width:100%;font-size:12px}
	label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted);min-width:0}
	.subtotal{padding:11px 14px;border-radius:12px;background:linear-gradient(120deg,#233664,#4c5899);color:white;flex-wrap:wrap}
	.subtotal b{font-size:15px}.subtotal .small{color:#e0e8ff}
	.filters{display:grid;grid-template-columns:2fr 3fr;gap:7px;margin-bottom:11px}
	summary{list-style:none;padding:11px 0;font-size:12px}summary::-webkit-details-marker{display:none}
	summary b{display:block}summary .right{padding-left:7px;max-width:48%;overflow-wrap:anywhere}
	details[open] .more{transform:rotate(90deg)}details[open]{padding-bottom:12px}
	.meta{overflow-wrap:anywhere;white-space:normal}
	.empty{text-align:center;padding:32px 9px 20px}
	.empty .logo{margin:0 auto 12px;width:48px;height:48px}
	.entry{padding:20px;margin:6px 0 14px}.entry h3{font-size:19px;position:relative;margin-top:18px}
	.entry p{color:#e0e9ff;position:relative;max-width:80%}
	@container(max-width:370px){header{padding:10px 9px;gap:2px}.heading{font-size:15px}.chip{display:none}.icon{padding:5px}.heading{overflow:hidden;text-overflow:ellipsis}.tabs{padding:0 10px;gap:10px}.tabs .state{font-size:10px}
	main{padding:10px}.segment button{padding:5px 8px}.stat{gap:7px}.block{padding:10px}.orbit{width:110px}.hero{padding:14px}.caption{position:relative}}
	@container(max-width:290px){header .logo{display:none}.icon{padding:4px}.tabs .state,.chip,.orbit,.chart .value{display:none}.tabs{gap:8px}.stat,.filters{grid-template-columns:1fr}.hero strong{font-size:21px}.entry p{max-width:100%}}
	`;
	const panel = document.createElement("article");
	root.append(style, panel);
	const el = (tag, cls, text) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text != null) node.textContent = text;
		return node;
	};
	function box(cls, ...children) {
		const n = el("div", cls);
		n.append(...children);
		return n;
	}
	function button(text, click, cls = "") {
		const b = el("button", cls, text);
		b.type = "button";
		b.onclick = click;
		return b;
	}
	const icons = {
		refresh: '<path d="M20 11a8 8 0 1 0-1.8 6M20 4v7h-7"/>',
		settings: '<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2.4"/><circle cx="9" cy="17" r="2.4"/>',
		close: '<path d="m6 6 12 12M18 6 6 18"/>'
	};
	function icon(key, name, click, cls = "") {
		const b = button("", click, "icon " + cls);
		b.title = name;
		b.setAttribute("aria-label", name);
		b.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[key] + '</svg>';
		return b;
	}
	function moon(large = false) {
		const n = el("div", large ? "orbit" : "logo");
		n.setAttribute("aria-hidden", "true");
		n.innerHTML = large ? '<svg viewBox="0 0 146 117" fill="none"><ellipse cx="80" cy="48" rx="75" ry="31" transform="rotate(-31 80 48)" stroke="#c3ccff" stroke-opacity=".31"/><circle cx="84" cy="48" r="40" stroke="#ccdfff" stroke-opacity=".22"/><path fill="#fff2c4" d="M92 24a24 24 0 1 0 15 37 26 26 0 0 1-15-37Z"/><g fill="#fff9db"><path d="m111 27 2 6 6 2-6 2-2 6-2-6-6-2 6-2zM49 69l1.5 4.5L55 75l-4.5 1.5L49 81l-1.5-4.5L43 75l4.5-1.5z"/><circle cx="98" cy="15" r="1.5"/><circle cx="35" cy="48" r="2"/></g></svg>' :
			'<svg viewBox="0 0 32 32" fill="currentColor"><path d="M17 2a14 14 0 1 0 13 18A14 14 0 0 1 17 2Z"/><path d="m23 4 1.8 5.2L30 11l-5.2 1.8L23 18l-1.8-5.2L16 11l5.2-1.8z" fill="#b08a4d"/></svg>';
		return n;
	}
	function select(label, items, value, change) {
		const s = el("select");
		s.setAttribute("aria-label", label);
		for (const [key, text] of items) s.add(new Option(text, key));
		s.value = value;
		s.onchange = () => change(s.value);
		return s;
	}
	const query = { range: "today", source: "", model: "", day: "", hour: "", group: "turn", page: 1 };
	let hourly = false;
	let data, active = "overview", sub = "", priceKey = "", clearing = false;
	let closed = false;
	const abort = new AbortController();
	let unbindDrag, progressTimer;
	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(progressTimer);
		unbindDrag?.();
		abort.abort();
		shell.remove();
		onOpen?.(false);
		if (oldFocus?.isConnected) oldFocus.focus({ preventScroll: true });
	}
	shell.close = close;
	document.addEventListener("pointerdown", e => {
		if (!e.composedPath().includes(shell)) close();
	}, { capture: true, signal: abort.signal });
	if (onOpen) {
		window.petBridge?.focusWindow?.();
		window.addEventListener("blur", close, { signal: abort.signal });
	}
	window.addEventListener("keydown", event => {
		if (event.key === "Escape") {
			event.stopPropagation();
			if (sub && data) show(""); else close();
		}
	}, { capture: true, signal: abort.signal });
	for (const type of ["keydown", "pointerdown", "mousedown", "wheel", "contextmenu"]) {
		shell.addEventListener(type, e => e.stopPropagation());
	}
	document.body.append(shell);
	onOpen?.(true);
	shell.focus();
	const head = el("header");
	const tabs = box("tabs");
	const main = el("main");
	panel.append(head, tabs, main);
	unbindDrag = bindPanelDrag(shell, head, dragging => onOpen?.(true, dragging));
	const closeBtn = icon("close", t("关闭", "Close", "閉じる"), close);
	const themeBtn = el("button", "icon theme");
	themeBtn.type = "button";
	bindPetTheme(panel, themeBtn, language);
	head.append(moon(), el("span", "heading grow", title), themeBtn, closeBtn);
	main.append(el("p", "empty", t("正在读取本地账本…", "Loading local ledger…", "読み込み中…")));
	async function request(params, action) {
		const response = await fetch(base + "/usage?" + new URLSearchParams(params), {
			method: action ? "POST" : "GET", cache: "no-store",
			headers: action && !base.startsWith("dsh-columbina-pet-bridge:") ? { "content-type": "application/json" } : {},
			body: action ? JSON.stringify(action) : undefined,
			signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)])
		});
		if (!response.ok) throw new Error();
		return response.json();
	}
	const wallet = el("b");
	wallet.setAttribute("aria-live", "polite");
	let balanceRequest;
	async function refreshBalance() {
		wallet.textContent = "…";
		const current = balanceRequest = request({}, { type: "balance" });
		const result = await current.catch(() => null);
		if (closed || current !== balanceRequest) return;
		wallet.textContent = result?.wallets?.map(w => w.currency + " " + w.total).join(" · ") ||
			t("暂不可用", "Unavailable", "取得できません");
	}
	function refresh() {
		refreshBalance();
		load(data?.history ? { type: "history" } : undefined);
	}
	async function load(action) {
		clearTimeout(progressTimer);
		main.inert = tabs.inert = true;
		head.querySelectorAll("button").forEach(b => { if (b !== closeBtn && b !== themeBtn) b.disabled = true; });
		try {
			const next = await request(query, action);
			if (closed) return;
			data = next;
			query.page = next.page;
			show("");
			if (action?.type === "rates") {
				const done = el("p", "state", t("单价已保存，估算已更新", "Rates saved and estimates updated", "単価を保存し、概算を更新しました"));
				done.setAttribute("role", "status");
				main.prepend(done);
			}
		} catch {
			if (closed) return;
			sub = "";
			tabs.replaceChildren();
			head.replaceChildren(moon(), el("span", "heading grow", title), themeBtn, closeBtn);
			main.replaceChildren(box("empty", moon(), el("h3", "", t("暂时无法核对账本", "Ledger unavailable", "履歴を確認できません")),
				el("p", "", t("请检查宿主版本与存储权限。若刚刚更改了设置，请重新读取确认。", "Check the host and storage permissions. Reload to verify any changes.", "ホストと保存先の権限を確認し、再読み込みしてください。")),
				button(t("重新读取", "Reload", "再読み込み"), () => load(), "link")));
		} finally {
			main.inert = tabs.inert = false;
		}
	}
	function navigate(view, filters = {}) {
		active = view;
		Object.assign(query, { day: "", hour: "", source: "", model: "", page: 1 }, filters);
		load();
	}
	function renderAccount() {
		const history = data.history;
		const label = history?.running ? t("停止统计", "Stop scan", "中止") : history ?
			t("移除历史统计", "Hide history", "集計を解除") : t("统计本地历史", "Include history", "過去分を集計");
		const action = button(label, () => {
			Object.assign(query, { range: history ? "today" : "all", day: "", hour: "", source: "", model: "", page: 1 });
			load({ type: "history", enabled: !history });
		}, "link end");
		const account = box("account", el("span", "", t("DeepSeek 余额", "DeepSeek balance", "DeepSeek 残高")), wallet, action);
		main.append(account);
		if (!history) {
			const note = t("按需读取 DSH 可见会话的用量，仅在内存中合并去重。", "Merge usage from sessions visible to DSH in memory, without duplicates.", "DSH で表示可能な会話の使用量をメモリ上で重複なく集計します。");
			action.title = note;
			if (!data.since) account.append(el("span", "history", note));
			return;
		}
		const status = el("span", "history");
		status.setAttribute("role", "status");
		account.append(status);
		function update(p) {
			if (p.unavailable) {
				status.textContent = t("无法访问会话历史，请检查宿主后刷新。", "Session history unavailable. Check the host and refresh.", "会話履歴を取得できません。ホストを確認して更新してください。");
				return;
			}
			status.textContent = (p.running ? t("正在统计 ", "Reading ", "集計中 ") : t("已读取 ", "Read ", "読込済み ")) +
				(p.done - p.failed) + "/" + p.total + t(" 个会话", " sessions", " 件の会話") +
				(p.failed ? t("，部分会话读取失败", " · Some sessions unavailable", "（一部取得失敗）") : "");
			if (!p.running) return;
			progressTimer = setTimeout(async () => {
				const result = await request({ progress: 1 }).catch(() => null);
				if (!status.isConnected || main.inert || closed) return;
				if (!result) status.textContent = t("进度读取失败，请刷新", "Refresh to check progress", "更新して進捗を確認してください");
				else if (result.history?.running) update(result.history);
				else load();
			}, 800);
		}
		update(history);
	}
	function show(view) {
		clearTimeout(progressTimer);
		sub = view;
		clearing = false;
		const profile = el("span", "chip ellipsis", data.profile);
		profile.title = data.profile;
		head.replaceChildren(moon(), el("span", "heading", title), profile,
			icon("refresh", t("刷新", "Refresh", "更新"), refresh, "end"),
			themeBtn, icon("settings", options, () => show(sub === "settings" ? "" : "settings")), closeBtn);
		tabs.replaceChildren(
			button(overview, () => navigate("overview"), active === "overview" && !sub ? "active" : ""),
			button(ledger, () => navigate("ledger"), active === "ledger" && !sub ? "active" : ""),
			el("span", "state" + (data.enabled ? "" : " off"), data.enabled ? t("记录中", "Recording", "記録中") :
				data.since ? t("已暂停", "Paused", "一時停止") : t("实时未开", "Live off", "記録オフ"))
		);
		main.replaceChildren();
		main.scrollTop = 0;
		if (sub) {
			main.append(box("row", el("h3", "grow", sub === "rates" ? rates : options), button(t("返回", "Back", "戻る"), () => show(""), "link")));
			if (sub === "rates") renderRates(); else renderSettings();
			return;
		}
		renderAccount();
		if (!data.since && data.first == null) {
			if (data.history?.running) return;
			if (data.history && !data.history.unavailable) {
				main.append(el("p", "muted", t("这些会话里没有可统计的模型调用。", "No model calls found in these sessions.", "集計できる呼び出しがありません。")));
			}
			main.append(box("hero entry", moon(true), el("span", "caption", "TOKEN  /  " + data.profile),
				el("h3", "", t("从下一次对话开始", "Start with the next call", "次の会話から記録")),
				el("p", "", t("看看每天用了多少 Token，哪些模型用得最多。", "Track daily tokens and see which models you use most.", "毎日のトークン数とモデル別の利用状況を確認できます。"))));
			renderSettings();
			return;
		}
		if (data.since && !data.enabled) main.append(box("row toolbar", el("span", "muted grow", t("已暂停新增记录", "Recording paused", "記録を一時停止中")), button(t("继续记录", "Resume", "再開"), () => load({ type: "recording", enabled: true }), "link")));
		if (data.missed) main.append(el("p", "warn", t("本次启动有记录保存失败，统计可能不完整。", "Some entries could not be saved.", "保存に失敗した記録があります。")));
		const segment = box("segment");
		for (const [key, name] of Object.entries(periods)) {
			segment.append(button(name, () => navigate(active, { ...query, range: key, page: 1, day: "", hour: "" }), key === query.range && !query.day ? "active" : ""));
		}
		main.append(box("toolbar", segment, button(rates + " ›", () => { priceKey = query.model; show("rates"); }, "end link")));
		if (active === "overview") renderOverview();
		else renderLedger();
		const partial = data.trimmed ? t("早期记录已轮换", "Older entries rotated out", "古い記録は整理済み") : "";
		main.append(el("p", "small", [t("起算于 ", "Since ", "集計開始 ") + date(data.history ? data.first ?? data.since : data.since), partial,
			t("仅本地 · 金额为估算值", "Local only · Estimated costs", "ローカルのみ · 金額は概算")].filter(Boolean).join("  ·  ")));
	}
	function details(row) {
		const grid = box("stat");
		const colors = ["#576ed0", "#348f94", "#ab7eba", "#c68743"];
		for (const [key, name] of Object.entries(fields)) {
			const dot = el("i", "dot");
			dot.style.background = colors.shift();
			const label = el("span", "muted", name);
			label.prepend(dot);
			grid.append(box("row", label, el("b", "", fmt(row[key]))));
		}
		return grid;
	}
	const tokens = summary => summary.reported ? fmt(summary.total) : summary.calls ? "—" : "0";
	const priced = summary => summary.priced ? cost(summary.cost) : noPrice;
	function missingTurns() {
		if (data.total.ungrouped) main.append(el("p", "warn", t(
			"部分请求缺少轮次，已单列。可点「统计本地历史」或刷新补齐旧记录。",
			"Some calls have no turn and are listed separately. Include or refresh history to recover old records.",
			"ターン不明のリクエストは個別表示します。過去分の集計または更新で補える場合があります。")));
	}
	function renderSummary() {
		missingTurns();
		const s = data.total;
		if (active === "ledger") {
			const coverage = t("已上报 ", "Reported ", "報告済み ") + s.reported + "/" + s.calls;
			const currency = t("估算 ", "Est. ", "概算 ") + s.priced + "/" + s.calls;
			main.append(box("row subtotal",
				box("grow", el("b", "", tokens(s) + " Token"), el("div", "small", coverage)),
				box("right", el("b", "", priced(s)), el("div", "small", currency))));
			return;
		}
		const hitRate = s.cacheHitRate == null ? "—" : (s.cacheHitRate * 100).toFixed(1) + "%";
		const hero = box("hero", moon(true), el("div", "caption", periods[query.range] + "  /  " + t("总 Token", "Total tokens", "合計トークン")),
			el("strong", "", tokens(s)),
			box("row", box("row", el("span", "caption", t("API 请求", "API requests", "API リクエスト")), el("b", "", fmt(s.calls))),
				el("span", "caption", t("用量已上报 ", "Usage reported ", "使用量報告済み ") + s.reported + "/" + s.calls)));
		if (s.detailed && s.detailed === s.reported) hero.append(el("div", "caption",
			t("不含缓存读取 ", "Excluding cache reads ", "キャッシュ読取を除く ") + fmt(s.total - s.read) + " Token"));
		hero.append(box("row foot", el("span", "caption", t("费用估算", "Estimated cost", "概算額")), el("b", "", priced(s)),
			button(t("计价 ", "Priced ", "計算済み ") + s.priced + "/" + s.calls + "  ›", () => { priceKey = query.model; show("rates"); }, "end")));
		main.append(hero);
		const cache = box("insight", el("span", "muted", t("缓存命中率", "Cache hit rate", "キャッシュヒット率")),
			el("strong", "", hitRate), el("div", "muted small", fields.read + " · " + (s.detailed ? fmt(s.read) : "—")));
		cache.title = t("缓存读取 ÷ 全部输入，按有明细的 Token 加权", "Cache reads ÷ all input tokens with a breakdown", "内訳のある入力トークンに占めるキャッシュ読取の割合");
		const fill = el("i");
		fill.style.width = hitRate === "—" ? "0" : hitRate;
		cache.append(box("meter", fill));
		const sessions = button("", () => navigate("ledger", { source: "session", group: "turn" }), "insight");
		sessions.append(box("row", el("span", "muted", t("活跃会话", "Active sessions", "アクティブな会話")), "›"),
			el("strong", "", s.sessions == null || (!s.sessions && s.ungrouped) ? "—" : fmt(s.sessions)),
			el("div", "muted small", t("对话轮次", "Turns", "ターン数") + " · " + (s.turns == null || (!s.turns && s.ungrouped) ? "—" : fmt(s.turns))));
		sessions.title = t("所选时段内有请求的 DSH 会话，点击看轮次", "DSH sessions with requests in this period. View turns", "期間中にリクエストのあった DSH 会話。クリックしてターンを表示");
		main.append(box("insights", sessions, cache));
		if (s.detailed) main.append(details(s));
		if (s.reported > s.detailed) main.append(el("p", "warn", t("部分记录只有总量，未计入分项。", "Some reports have totals only.", "内訳のない記録は合計にのみ含まれます。")));
		if (s.reported < s.calls) main.append(el("p", "", t("未上报的调用只计次数。", "Unreported calls count as calls only.", "未報告分は回数のみ集計します。")));
	}
	const hourLabel = h => String(h).padStart(2, "0") + ":00";
	function renderRhythm() {
		const r = data.rhythm;
		if (!r) return;
		const card = box("block rhythm");
		main.append(card);
		const dailyLabel = t("按天", "Daily", "日別");
		const hourlyLabel = t("按小时", "Hourly", "時間別");
		const period = el("span", "muted small");
		const hint = el("span", "muted hint");
		const guide = t("悬停看用量，点击查账本", "Hover for usage, click for the ledger", "ホバーで使用量、クリックで明細を表示");
		const controls = box("segment");
		function cell(d, label, filter) {
			const b = button("", () => navigate("ledger", filter), d.calls ? "" : "blank");
			const text = label + "  ·  " + tokens(d) + " Token  ·  " + calls(d.calls);
			b.title = text;
			b.setAttribute("aria-label", text);
			b.onmouseenter = b.onfocus = () => { hint.textContent = text; };
			b.onmouseleave = b.onblur = () => { hint.textContent = guide; };
			return b;
		}

		function bars() {
			const chart = box(hourly ? "chart hourly" : "chart");
			const series = hourly ? r.hours : data.days;
			const max = Math.max(1, ...series.map(d => d.total));
			series.forEach((d, i) => {
				const b = cell(d, hourly ? hourLabel(i) : d.date, hourly ? { hour: String(i) } : { day: d.date });
				const fill = el("i");
				fill.style.height = Math.max(4, Math.round(66 * d.total / max)) + "px";
				if (!hourly && d.calls) b.append(el("span", "value", d.reported ? compact.format(d.total) : "—"));
				b.append(fill);
				if (!hourly || i % 4 === 0) b.append(el("span", "", hourly ? i : d.date.slice(-2)));
				chart.append(b);
			});
			card.append(chart);
		}
		function calendar() {
			const map = new Map(r.days.map(d => [d.date, d]));
			const first = Date.parse(query.range === "month" ? data.from : r.days[0].date);
			const last = Date.parse(data.today);
			const day = 86400000;
			const grid = box("calendar");
			const label = el("span", "small");
			const legend = el("span", "legend", t("少", "Low", "少"));
			for (let level = 0; level <= 4; level++) {
				const dot = el("i");
				dot.dataset.heat = level;
				legend.append(dot);
			}
			legend.append(t("多", "High", "多"));
			const prev = button("‹", () => draw(end - 112 * day));
			const next = button("›", () => draw(end + 112 * day));
			prev.title = t("更早", "Earlier", "前へ");
			next.title = t("后一段", "Later", "次へ");
			const iso = at => new Date(at).toISOString().slice(0, 10);
			// 周一在上，每列一周。日期键已按宿主本地时间生成，UTC 这里只用于日历运算。
			const until = last + (7 - (new Date(last).getUTCDay() || 7)) * day;
			let end = until;
			function draw(to) {
				end = to;
				const start = Math.max(first, end - 111 * day);
				prev.disabled = start <= first;
				next.disabled = end >= until;
				label.textContent = iso(start).slice(2).replaceAll("-", "/") + " – " + iso(Math.min(end, last)).slice(2).replaceAll("-", "/");
				label.title = iso(start) + " – " + iso(Math.min(end, last));
				grid.replaceChildren();
				for (let i = 0; i < 7; i++) grid.append(el("span", "muted small", i % 2 ? "" : t("一三五日", "MWFS", "月水金日")[i / 2]));
				for (let at = start; at <= Math.min(end, last); at += day) {
					const date = iso(at);
					const d = map.get(date) ?? { calls: 0 };
					const b = cell(d, date, { day: date });
					b.dataset.heat = d.calls ? Math.max(1, Math.ceil(4 * Math.sqrt((d.total || 0) / (r.peak?.total || 1)))) : 0;
					if (at === start) b.style.gridRowStart = new Date(at).getUTCDay() || 7;
					grid.append(b);
				}
			}
			draw(until);
			card.append(box("row calendar-nav", box("row", prev, label, next), legend), grid);
		}
		function draw() {
			controls.replaceChildren(...[dailyLabel, hourlyLabel].map((label, i) =>
				button(label, () => { hourly = !!i; draw(); }, hourly === !!i ? "active" : "")));
			period.textContent = !hourly && query.range === "today" ? periods.week : periods[query.range];
			hint.textContent = guide;
			card.replaceChildren(box("row", el("h3", "grow", t("使用节奏", "Activity", "利用リズム")), period, controls));
			if (!hourly && (data.days.length > 7 || (query.range === "all" && r.days[0]?.date < data.days[0].date))) calendar();
			else bars();
			card.append(hint);
			const metric = (name, value) => box("row", el("span", "muted", name), el("b", "", value));
			if (query.range !== "today" && r.days.length) {
				const peak = metric(t("最高日", "Peak day", "最多日"), r.peak ? r.peak.date.slice(5) + " · " + compact.format(r.peak.total) : "—");
				if (r.peak) peak.title = r.peak.date + " · " + fmt(r.peak.total) + " Token";
				card.append(box("stat",
					metric(t("活跃天数", "Active days", "利用日数"), fmt(r.days.length)),
					metric(t("活跃日均", "Avg / day", "利用日平均"), r.average == null ? "—" : compact.format(r.average)),
					peak, metric(t("连续 / 最长", "Streak / best", "連続 / 最長"), r.streak + " / " + r.best)));
			}
		}
		draw();
	}
	function renderOverview() {
		renderSummary();
		renderRhythm();
		if (!data.total.calls) {
			main.append(box("empty", el("h3", "", t("这段时间还没有记录", "No calls in this period", "この期間の記録はありません")),
				el("p", "", t("对话或 AI 碎碎念后，点右上角刷新。", "Refresh after a chat or AI whisper.", "会話や AI のつぶやきの後に更新してください。"))));
			return;
		}
		function group(name, rows, key) {
			const list = box("block", el("h3", "", name));
			for (const [id, text, s] of rows) {
				const item = button("", () => navigate("ledger", { [key]: id }), "item");
				const fill = el("i");
				fill.style.width = (data.total.total ? Math.min(100, s.total * 100 / data.total.total) : 0) + "%";
				const label = el("b", "ellipsis", text);
				label.title = text;
				item.append(box("grow", label, box("meter", fill)), box("right", el("b", "", tokens(s) + " Token"),
					el("span", "muted small", calls(s.calls) + "  ·  " + priced(s))), el("span", "muted", "›"));
				list.append(item);
			}
			main.append(list);
		}
		group(t("模型用量", "By model", "モデル別"), data.models.filter(m => m.calls).map(m => [m.key, modelName(m), m]), "model");
		group(t("调用来源", "By source", "呼び出し元"), Object.entries(data.sources).map(([k, s]) => [k, sourceNames[k], s]), "source");
	}
	function renderLedger() {
		const all = t("全部模型", "All models", "全モデル");
		const any = t("全部来源", "All sources", "すべての提供元");
		function filter(key, value) { navigate("ledger", { ...query, [key]: value, page: 1 }); }
		const filters = box("filters",
			select(any, [["", any], ...Object.entries(sourceNames)], query.source, v => filter("source", v)),
			select(all, [["", all], ...data.models.map(m => [m.key, modelName(m)])], query.model, v => filter("model", v)));
		const day = el("input");
		day.type = "date";
		day.max = data.today;
		day.value = query.day;
		day.setAttribute("aria-label", t("指定日期", "Choose date", "日付指定"));
		day.onchange = () => { if (day.validity.valid) filter("day", day.value); };
		const hour = t("全部时段", "All hours", "全時間帯");
		filters.append(day, select(hour, [["", hour], ...Array.from({ length: 24 }, (_, i) => [String(i), hourLabel(i) + " – " + String(i).padStart(2, "0") + ":59"])],
			query.hour, v => filter("hour", v)));
		const mode = box("segment");
		for (const [key, text] of [["turn", t("按轮次", "Turns", "ターン別")], ["call", t("按请求", "Calls", "リクエスト別")]]) {
			mode.append(button(text, () => filter("group", key), query.group === key ? "active" : ""));
		}
		main.append(filters, box("toolbar", mode, button(t("清除筛选", "Reset filters", "条件を解除"), () => navigate("ledger"), "link end")));
		renderSummary();
		if (query.group === "turn" && data.total.turns) main.append(el("p", "small", t(
			"仅合并筛选范围内同一轮的请求。会话按本次结果中的最近活动编号。",
			"Turns include matching calls only. Sessions are numbered by recency in this view.",
			"条件に合うリクエストを同じターンにまとめ、会話は表示範囲の新着順に番号を付けます。")));
		if (!data.rows.length) {
			main.append(el("div", "empty muted", t("没有符合条件的调用", "No matching calls", "該当する記録はありません")));
			return;
		}
		const list = box("block");
		const clock = at => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
		function requestDetails(row) {
			const section = box("trace", box("row", el("b", "meta", modelName(row)), el("span", "end muted", clock(row.at))),
				box("row", el("span", "muted", statusNames[row.status]), el("b", "", row.total == null ? unknown : fmt(row.total) + " Token"),
					el("span", "end", cost(row.cost))));
			if (row.input != null) section.append(details(row));
			else if (row.total != null) section.append(el("p", "", t("只有总量可核实，未参与估价。", "Only the total is verifiable. Excluded from cost.", "合計のみ確認できるため、概算の対象外です。")));

			return section;
		}
		for (const row of data.rows) {
			const item = el("details");
			const stamp = new Date(row.at);
			const time = (stamp.getMonth() + 1) + "/" + stamp.getDate() + " " + clock(row.at);
			const heading = el("summary");
			const turn = row.requests;
			const title = turn ? t("会话 " + row.session + " · 第 " + row.turn + " 轮", "Session " + row.session + " · Turn " + row.turn,
				"会話 " + row.session + " · " + row.turn + " ターン目") : row.model || modelName(row);
			const name = el("b", "ellipsis", title);
			const models = turn ? [...new Set(turn.map(r => r.model || modelName(r)))].join(" + ") : modelName(row);
			name.title = models;
			const caption = box("grow", name, el("div", "muted small", time + " · " + (turn ? calls(row.calls) : sourceNames[row.source])));
			if (turn) caption.append(el("div", "muted small ellipsis", models));
			const amount = turn ? priced(row) : cost(row.cost);
			const count = turn ? tokens(row) + " Token" : row.total === null ? unknown : fmt(row.total) + " Token";
			const value = box("right", el("b", "", count), el("span", "muted small", amount));
			if (turn && (row.priced < row.calls || row.reported < row.calls)) {
				value.append(el("div", "muted small", t("上报 ", "Reported ", "報告 ") + row.reported + "/" + row.calls +
					" · " + t("计价 ", "Priced ", "計算 ") + row.priced + "/" + row.calls));
			}
			heading.append(caption, value, el("span", "more", "›"));
			item.append(heading);
			// 长轮次仅在展开时创建逐次请求的 DOM。
			item.ontoggle = () => {
				if (!item.open || item.children.length > 1) return;
				if (row.detailed && row.calls > 1) item.append(details(row));
				const entries = turn || [row];
				for (const request of entries) item.append(requestDetails(request));
				const first = entries.find(request => request.key);
				if (first) item.append(button(rates + " ›", () => { priceKey = first.key; show("rates"); }, "link"));
			};
			list.append(item);
		}
		main.append(list);
		if (data.pages > 1) {
			const page = delta => navigate("ledger", { ...query, page: data.page + delta });
			const prev = button(t("上一页", "Previous", "前へ"), () => page(-1), "link");
			const next = button(t("下一页", "Next", "次へ"), () => page(1), "link");
			prev.disabled = data.page <= 1;
			next.disabled = data.page >= data.pages;
			main.append(box("row actions", prev, el("span", "muted", data.page + " / " + data.pages), next));
		}
	}
	function renderRates() {
		const models = data.models.filter(m => m.key !== "unknown");
		if (!models.length) {
			main.append(el("p", "block", t("收到带服务商和模型的记录后，就能在这里设置单价。", "Prices become available after a provider and model are reported.", "提供元とモデルの記録が届くと単価を設定できます。")));
			return;
		}
		const model = models.find(m => m.key === priceKey) || models[0];
		const form = el("form", "block");
		form.append(select(rates, models.map(m => [m.key, modelName(m)]), model.key, v => { priceKey = v; show("rates"); }),
			el("p", "", t("人民币 / 每百万 Token。普通输入不含缓存，输出包含已上报的推理用量。", "CNY per million tokens. Input excludes cache. Output includes reported reasoning.", "100 万トークンあたりの人民元。通常入力はキャッシュを除き、出力には報告された推論分を含みます。")));
		if (model.preset) {
			const { input, read, output } = model.preset;
			form.append(el("p", "meta", (model.manual ? t("已按手动单价计价", "Manual rates active", "手動単価を適用中") :
				t("内置估算 · DeepSeek", "Built-in estimate · DeepSeek", "標準の概算 · DeepSeek"))),
				el("p", "", t("空闲档 · 输入 / 缓存读写 / 输出", "Off-peak · Input / cache / output", "通常時 · 入力 / キャッシュ / 出力") +
					"  " + [input, read, output].join(" / ")),
				el("p", "", t("北京时间周一至周五 9–12、14–18 时双倍，周末及已收录的节假日除外。按记录时间估算，实际扣费以账单为准。",
					"Double on weekdays 09–12 and 14–18 Beijing time, excluding known holidays. Estimated per request, not actual charges.",
					"北京時間の平日 9–12 時、14–18 時は 2 倍。登録済みの祝日を除きます。リクエストごとの概算です。")),
				el("h4", "actions", t("手动覆盖", "Override rates", "単価を指定")));
			if (model.manual) form.append(button(t("恢复内置估算", "Restore automatic pricing", "標準の概算に戻す"),
				() => load({ type: "rates", key: model.key, rates: {} }), "link"));
		}
		const grid = box("stat");
		for (const [k, name] of Object.entries(fields)) {
			const input = el("input");
			input.name = k;
			input.type = "number";
			input.min = "0";
			input.max = "100000000";
			input.step = "any";
			input.placeholder = model.preset && !model.manual ? t("自动", "Auto", "自動") : noPrice;
			input.value = model.rates[k] ?? "";
			const label = el("label", "", name);
			label.append(input);
			grid.append(label);
		}
		if (model.preset && !model.manual) form.oninput = () => {
			const inputs = [...grid.querySelectorAll("input")];
			const editing = inputs.some(input => input.value !== "");
			for (const input of inputs) input.placeholder = editing ? noPrice : t("自动", "Auto", "自動");
		};
		const save = button(t("保存单价", "Save rates", "保存"), null, "primary");
		save.type = "submit";
		form.onsubmit = e => {
			e.preventDefault();
			const values = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v === "" ? null : Number(v)]));
			load({ type: "rates", key: model.key, rates: values });
		};
		form.append(grid, el("p", "", t("手动价不分时段，留空表示未知，填 0 表示免费。全部留空撤销手动价。保存后重算历史，非零分项缺价时整笔不计入金额。", "Manual rates are flat and reprice history. Zero is free. Missing rates exclude a call. Clear all fields to remove the override.", "手動単価は一律で履歴に適用されます。0 は無料です。必要な単価が欠けた明細は金額から除外します。全欄を空にすると手動設定を解除します。")),
			box("row actions", save, button(t("取消", "Cancel", "キャンセル"), () => show(""))));
		main.append(form);
	}
	function renderSettings() {
		const label = data.enabled ? t("暂停记录", "Pause", "一時停止") : data.since ? t("继续记录", "Resume", "再開") : t("开启本地统计", "Start recording", "記録を開始");
		const config = box("block", el("h3", "meta", data.profile + " · " + t("本地账本", "Local ledger", "ローカル履歴")),
			el("p", "", t("记录当前配置下的 DSH 会话、桌宠对话和 AI 碎碎念。实时账本从开启时算起，历史统计可在总览中单独选择。", "Count DSH sessions, pet chat and AI whispers in this profile from now on. History is optional in Overview.", "この設定の会話、マスコット会話、AI のつぶやきを開始時点から記録します。過去分は概要で別途集計できます。")),
			el("p", "", t("最多保留最近 5,000 笔调用的时间、来源、模型、结果、数值、轮号、会话摘要标识与去重标识。不保存聊天内容或密钥。", "Keep up to 5,000 calls with time, source, model, outcome, counts, turn, hashed session ID and a deduplication ID. No messages or API keys.", "直近 5,000 件の日時、提供元、モデル、結果、数値、ターン、ハッシュ化した会話 ID、重複防止用 ID のみを保存します。会話やキーは保存しません。")),
			box("row actions", button(label, () => load({ type: "recording", enabled: !data.enabled }), "primary")));
		main.append(config);
		if (!data.since) return;
		main.append(box("block", el("h3", "", rates), el("p", "", t("已识别的 DeepSeek 模型可自动估算，手动单价优先。用量只统计收到的报告，无法推算订阅额度或剩余余额。", "Manual rates override built-in DeepSeek estimates. Reported tokens cannot determine a subscription quota or balance.", "対応する DeepSeek モデルの概算より手動設定を優先します。トークン数から契約の残り利用枠や残高は算出しません。")),
			button(rates + " ›", () => show("rates"), "link")));
		const clear = t("清除记录", "Clear entries", "履歴を消去");
		const actions = box("row actions");
		const confirm = button(clear, () => {
			if (clearing) {
				Object.assign(query, { range: "today", model: "", source: "", day: "", hour: "", page: 1 });
				active = "overview";
				load({ type: "clear", confirm: true });
			} else {
				clearing = true;
				confirm.textContent = t("确认永久清除", "Delete permanently", "完全に削除");
				actions.append(button(t("取消", "Cancel", "キャンセル"), () => show("settings")));
			}
		}, "danger");
		actions.append(confirm);
		main.append(box("block", el("h3", "", clear), el("p", "", t("只清除本配置的用量记录，保留单价和原始聊天。无法撤销。", "Only this profile’s entries are deleted. Rates and chats stay. This cannot be undone.", "この設定の履歴だけを消去します。単価と会話は残ります。元に戻せません。")), actions));
	}
	refresh();
	return close;
}
//#endregion
//#region src/client/pet.ts
/** 本次会话已定论的动画扩展名（null = 尚未判断）。模块级：一次判断，整页复用。 */
let resolvedExt = null;
/** 是否该先要 mov：只有 macOS 上的 WebKit（Safari / WKWebView）需要 HEVC-with-Alpha。
*  **不能用 canPlayType 判断**——Safari 能播 VP9 webm 却会丢弃 alpha（表现为黑底），
*  「能解码」与「透明还在」是两件事，后者没有任何 Web API 可查询。 */
const prefersMov = () => {
	const ua = navigator.userAgent;
	if (/Chrome|Chromium|Edg|OPR|Firefox|FxiOS/i.test(ua)) return false;
	return /Mac/i.test(navigator.platform || ua);
};
/** 解析本次要用的扩展名：显式常量（用户按 README 改成 .mov）优先，否则按渲染端判断。
*  宿主侧对缺失的 .mov 会退回同名 .webm（src/host/index.ts 的 thumb 分支），
*  所以这里只管「要哪一种」，无需探测素材是否真的存在。 */
const thumbExt = () => {
	if (resolvedExt === null) {
		const explicit = ANIMATION_EXT;
		resolvedExt = explicit === ".mov" || prefersMov() ? ".mov" : ".webm";
	}
	return resolvedExt;
};
/** 余额气泡展示时长（ms）：定时自动消失，与动画生命周期解耦 */
const BUBBLE_DURATION_MS = 10 * 1e3;
/** /state 长轮询的挂起时长（ms）：宿主在"版本没变"时最多挂这么久。
*  5s 是维护版的第一步：宿主上限 10s，叶子一变立刻回包；空闲请求从约 60 次/分降到 12 次/分。
*  验收过「点击 → 气泡」延迟后，再决定要不要继续拉到 8–10s。 */
const STATE_WAIT_MS = 5e3;
/** 老宿主 / 请求失败时的轮询间隔（ms）。老宿主不认识 since/timeout，会**立刻**返回全量，
*  不退避就是忙等；网络失败同理。 */
const STATE_FALLBACK_MS = 1e3;
/** 内联 CSS —— 注入一次（官方插件标准做法） */
const css = [
	".dsh-pet-root{position:fixed;z-index:40;pointer-events:none;user-select:none}",
	".dsh-pet-root[data-corner=\"bottom-right\"]{right:var(--dsh-pet-mx,24px);bottom:var(--dsh-pet-my,0)}",
	".dsh-pet-root[data-corner=\"bottom-left\"]{left:var(--dsh-pet-mx,24px);bottom:var(--dsh-pet-my,0)}",
	".dsh-pet-root[data-corner=\"top-right\"]{right:var(--dsh-pet-mx,24px);top:var(--dsh-pet-my,0)}",
	".dsh-pet-root[data-corner=\"top-left\"]{left:var(--dsh-pet-mx,24px);top:var(--dsh-pet-my,0)}",
	".dsh-pet-stage{position:relative;width:var(--dsh-pet-size,462px);height:calc(var(--dsh-pet-size,462px)*9/16);pointer-events:none}",
	".dsh-pet-video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;opacity:0;transition:opacity .18s ease;transform-origin:center}",
	".dsh-pet-video.is-front{opacity:1}",
	".dsh-pet-hit{position:absolute;pointer-events:auto;cursor:url(\"/dsh-columbina-pet-7340/pic/cursor-grab.png\") 16 16, grab;z-index:1;touch-action:none;-webkit-user-select:none;-webkit-touch-callout:none}",
	".dsh-pet-hit.dragging{cursor:url(\"/dsh-columbina-pet-7340/pic/cursor-grabbing.png\") 16 16, grabbing}",
	"@media (prefers-reduced-motion: reduce){.dsh-pet-video{transition:none}}",
	MENU_CSS,
	TOOLTIP_CSS
].join("\n");
const cssTag = "dsh-pet/style.css";
function injectCss$1() {
	if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"" + cssTag + "\"]") === null) {
		const tag = document.createElement("style");
		tag.dataset.plugin = "dsh-pet";
		tag.dataset.pluginCss = cssTag;
		tag.textContent = css;
		document.head.appendChild(tag);
	}
}
function makePetUI(rt) {
	const { h, useState, useEffect, useRef } = rt;
	/* 面板要拿到同源的 h/hooks：模块级函数取不到 rt，必须在工厂里创建 */
	const WebSettingsPanel = makeWebSettingsPanel(rt);
	const createPortal = rt.createPortal;
	injectCss$1();
/* 网页专属文案和简写。通用翻译在桌面 voice.js 维护，运行 npm run sync:shared 更新下方共享段。 */
const WEB_MENU_I18N = {
	"ja": {
		"语音包与素材": "ボイスパック・素材",
		"检查素材、缺了一键修复": "素材チェック・欠けたら一括修復",
		"自定义时段…": "時間帯を自分で…",
		"自定义音量…": "音量を自分で…",
		"开关 / 间隔 / 选台词": "オンオフ / 間隔 / セリフ選択",
		"原声碎碎念：未确认": "録音ボイス：未確認",
		"读取中": "読み込み中",
		"请稍后重新打开菜单": "後でもう一度メニューを開いてください",
		"原声碎碎念：读取中": "録音ボイス：読み込み中",
		"偏好未读取，请在定时播放旁重新读取": "設定を読み込めませんでした。定期再生の「再読み込み」を押してください。",
		"重新读取": "再読み込み",
		"（跨午夜）": "（日付をまたぐ）",
		"这段时间不主动开口（手动点台词照常播）": "この時間は自分から話さない（手動の台詞は再生）",
		"偏好库正忙 · 有改动尚未保存": "設定の保存先が使用中です · 未保存の変更があります",
		"重试保存": "保存を再試行",
		"未确认是否保存": "保存を確認できませんでした",
		"偏好版本已更新 · 本页草稿仍保留": "設定が更新されました · このページの下書きは保持されています",
		"有改动尚未保存 · 需重新确认偏好": "未保存の変更があります · 設定を再確認してください",
		"右键桌宠可再次打开": "右クリックで再度開く",
		"自己选（还没勾）": "自分で選ぶ（まだ未選択）",
		"自己选 · {n} 段": "自分で選ぶ・{n} 本",
		"（这套共 {n} 段）": "（このセットは全 {n} 本）",
		"：": "：",
		"当前：": "現在：",
		"点右侧按钮检查一次": "右のボタンで一度チェック",
		"缺少 {n} 条音轨": "ボイス音声が {n} 件不足",
		"修复失败：": "修復失敗：",
		"按网络定位": "ネットワークから推定",
		"全部台词都留下了。": "セリフは全部残すね。",
		"那我只在你叫我的时候开口。": "呼ばれた時だけ話すね。",
		"检查失败：": "チェック失敗：",
		"修复中…": "修復中…",
		"恢复上次的草稿": "前回の下書きを復元",
		"已恢复 ": "復元しました ",
		" 项": " 件",
		"把切换存储前没保存的设置放回面板": "切り替え前に未保存だった設定をパネルに戻します",
		"保存恢复的草稿": "復元した下書きを保存",
		"声音：开": "サウンド：オン",
		"声音：关": "サウンド：オフ",
		"播一句": "ひとこと",
		"官方": "公式",
		"关：随时都可能开口": "オフ：いつでも話しかける",
		"夜间勿扰": "夜間サイレント",
		"夜间勿扰：开": "夜間サイレント：オン",
		"夜间勿扰：关": "夜間サイレント：オフ",
		"30 秒无操作定格": "30 秒操作がないと停止",
		"勾选立即生效": "選ぶとすぐ反映",
		"已选": "選択済み"
	},
	"en": {
		"省电模式": "Power saving",
		"检查素材、缺了一键修复": "Check assets, repair if missing",
		"在设置面板里填时分": "set the time in the settings panel",
		"在设置面板里拖 0~100%": "drag 0–100% in the settings panel",
		"开关 / 间隔 / 选台词": "Toggle / interval / pick lines",
		"原声碎碎念：未确认": "Recorded whispers: unconfirmed",
		"读取中": "Loading",
		"请稍后重新打开菜单": "Reopen the menu in a moment",
		"原声碎碎念：读取中": "Recorded whispers: loading",
		"偏好未读取，请在定时播放旁重新读取": "Preferences unavailable. Select Reload preferences next to Play on a timer.",
		"重新读取": "Reload preferences",
		"选择台词…": "Pick lines…",
		"恢复上次的草稿": "Restore last drafts",
		"把切换存储前没保存的设置放回面板": "Put settings left unsaved before the store switch back in the panel",
		"保存恢复的草稿": "Save restored drafts",
		"已恢复 ": "Restored ",
		" 项": " item(s)",
		"省电模式：开": "Power saving: on",
		"省电模式：关": "Power saving: off",
		"关": "off",
		"这段时间不主动开口（手动点台词照常播）": "no unprompted lines in these hours (manual lines still play)",
		"偏好库正忙 · 有改动尚未保存": "preference store is busy · changes not saved",
		"有改动尚未保存 · 需重新确认偏好": "change not saved · review preferences",
		"重试保存": "Retry save",
		"未确认是否保存": "could not confirm save",
		"偏好版本已更新 · 本页草稿仍保留": "preferences updated · draft kept on this page",
		"：": ": ",
		"当前：": "Now: ",
		"点右侧按钮检查一次": "Use the button on the right to check",
		"缺少 {n} 条音轨": "{n} voice tracks missing",
		"修复失败：": "Repair failed: ",
		"按网络定位": "By network location",
		"全部台词都留下了。": "Every line stays.",
		"那我只在你叫我的时候开口。": "I'll only speak when you call me.",
		"检查失败：": "Check failed: ",
		"自己选（还没勾）": "Custom (nothing picked yet)",
		"自己选 · {n} 段": "Custom · {n} clips",
		"（这套共 {n} 段）": "({n} clips in this set)",
		"修复中…": "Repairing…",
		"查看余额": "Balance",
		"回到初始位置": "Back to home",
		"显示位置": "Display",
		"点击回应": "Click",
		"移动": "Move",
		"声音：开": "Sound: on",
		"声音：关": "Sound: off",
		"播一句": "Say a line",
		"官方": "Official",
		"点一下切换": "click to toggle",
		"关闭勿扰": "Turn quiet off",
		"开启勿扰": "Turn quiet on",
		"关：随时都可能开口": "Off — she may speak anytime",
		"夜间勿扰：开": "Quiet hours: on",
		"夜间勿扰：关": "Quiet hours: off",
		"30 秒无操作定格": "Freeze after 30 s idle",
		"当前形象全部动作": "All actions of this model",
		"勾选立即生效": "applies immediately",
		"已选": "picked"
	}
};
//#region pet/stickers
// 表情包用当前形象的全部动作，独立于自动待机的精选和自选列表。
function stickersForSkin(stickers, skin) {
	if (!skin || !stickers?.length) return [];
	const clips = new Set(skin.pool?.length ? skin.pool : skin.tree?.idle);
	return stickers.filter(item => clips.has(item.clip));
}
//#endregion
//#region pet/labels
  var MENU_I18N = {
    ja: {
      '打开网站': 'サイトを開く', '打开软件': 'アプリを開く', '查看余额': '残高を見る', '用量中心': '使用量センター',
      '对话': '会話', '回到初始位置': '元の位置に戻す', '重载配置': '設定を再読み込み',
      '真实物理：开': '物理挙動：オン', '真实物理：关': '物理挙動：オフ', '点一下切换': 'クリックで切替',      '设置面板': '設定パネル', '检查、勾选、修复都在这里': 'チェック・選択・修復はここから',
      '显示位置': '表示先', '仅网页': 'ウェブのみ', '仅桌面': 'デスクトップのみ', '两者': '両方', '都不': 'どちらも表示しない',
      '动作': 'モーション', '待机': '待機', '转向': '振り向き', '拖拽': 'ドラッグ', '点击回应': 'クリック反応', '移动': '移動',
      '亲昵': 'なかよし', '俏皮': 'おちゃめ', '小动作': 'しぐさ', '心情': '気分',
      '余额档位': '残高レベル', '碎碎念表情': 'つぶやきスタンプ', '工作状态': '作業状態',
      '切换间隔': '切替間隔', '2D live 形象': '2D Live モデル', '原声台词': 'オリジナルボイス',
      '原声碎碎念': '録音ボイスのつぶやき', '语言': '言語', '模型大小': 'モデルサイズ',
      '配音': '音声', '字幕': '字幕', '菜单': 'メニュー',
      '中文': '中国語', '日本語': '日本語', 'English': 'English',
      '开': 'オン', '关': 'オフ',
      "这段时间不主动开口": "この時間は自分から話さない",
      "现在会说话": "いまは話します",
      '开启省电': '省電力モードをオン', '关闭省电': '省電力モードをオフ',
      "动画照常播": "アニメは通常再生",
      "定格待机动图，省 CPU / 电量": "待機モーションを止めて節電",
      "闲着 30 秒后暂停待机动图": "30 秒操作がないと停止",
      "一直播": "常に再生",
      "中性待机，不会随机哭/坐牢": "おだやかな待機のみ（ランダムなし）",
      "在下面逐个勾": "下でひとつずつチェック",
      "共 {n} 段，剧情动作也会出现": "全 {n} 本（ストーリー動作も含む）",
      "已选 {n} 段": "{n} 本を選択中",
      '官方表情包': '公式スタンプ', '去眼罩': 'アイマスクなし',
      '带眼罩睁眼': 'アイマスク（開眼）', '带眼罩闭眼': 'アイマスク（閉眼）',
      '当前': '現在', '更多': 'その他', '表情': 'スタンプ',
      '打开设置': '設定を開く', '在 DSH 设置里改': 'DSH 設定で変更', 'Ctrl+左键': 'Ctrl+左クリック',
      "闲暇一下 · 娅娅的表情包时刻": "ひととき · コロンビーナのスタンプ",
      "发一张 Q 版表情": "Q 版スタンプを一枚",
      '天气': '天気', '今天的天气': '今日の天気', '重新定位': '位置情報を更新',
      '音量': '音量', '静音：开': 'ミュート：オン', '静音：关': 'ミュート：オフ',
      '原声碎碎念：开': '録音ボイス：オン', '原声碎碎念：关': '録音ボイス：オフ',
      '夜间勿扰': 'おやすみモード', '开启勿扰': 'おやすみモードをオン', '关闭勿扰': 'おやすみモードをオフ',
      '播报一次': '1回読み上げる', '按网络重新认城市': 'ネットから都市を再取得',
      '待机动作': '待機モーション', '精选（推荐）': 'おすすめ', '当前形象全部动作': 'このモデルの全動作', '自己选…': '自分で選ぶ', '选择动作…': 'モーションを選ぶ',
    },
    en: {
      '打开网站': 'Open site', '打开软件': 'Open app', '查看余额': 'Check balance', '用量中心': 'Usage center',
      '对话': 'Chat', '回到初始位置': 'Back to start', '重载配置': 'Reload config',
      '真实物理：开': 'Physics: on', '真实物理：关': 'Physics: off', '点一下切换': 'Click to toggle',      '设置面板': 'Settings panel', '检查、勾选、修复都在这里': 'Check, pick and repair live here',
      '显示位置': 'Show on', '仅网页': 'Web only', '仅桌面': 'Desktop only', '两者': 'Both', '都不': 'None',
      '动作': 'Actions', '待机': 'Idle', '转向': 'Turn', '拖拽': 'Drag', '点击回应': 'Click reply', '移动': 'Walk',
      '亲昵': 'Affection', '俏皮': 'Playful', '小动作': 'Gestures', '心情': 'Mood',
      '余额档位': 'Balance tiers', '碎碎念表情': 'Whisper faces', '工作状态': 'Work status',
      '切换间隔': 'Switch interval', '2D live 形象': '2D live model', '原声台词': 'Voice lines',
      '原声碎碎念': 'Recorded whispers', '语言': 'Language', '模型大小': 'Model size',
      '配音': 'Voice', '字幕': 'Subtitles', '菜单': 'Menu',
      '中文': 'Chinese', '日本語': 'Japanese', 'English': 'English',
      '开': 'On', '关': 'Off',
      '这段时间不主动开口': 'no unprompted lines',
      '现在会说话': 'she can speak now',
      '开启省电': 'Turn power saver on', '关闭省电': 'Turn power saver off',
      '动画照常播': 'Animations play as usual',
      '定格待机动图，省 CPU / 电量': 'Freeze idle motion to save CPU',
      '闲着 30 秒后暂停待机动图': 'Pause idle motion after 30s',
      '一直播': 'Always playing',
      '中性待机，不会随机哭/坐牢': 'Neutral idle only',
      '在下面逐个勾': 'Tick them one by one below',
      '共 {n} 段，剧情动作也会出现': 'All {n} clips, story actions included',
      '已选 {n} 段': '{n} selected',
      '官方表情包': 'Official stickers', '去眼罩': 'No blindfold',
      '带眼罩睁眼': 'Blindfold · open', '带眼罩闭眼': 'Blindfold · closed',
      '当前': 'Now', '更多': 'More', '表情': 'Sticker',
      '打开设置': 'Open settings', '在 DSH 设置里改': 'Change in DSH settings', 'Ctrl+左键': 'Ctrl+Click',
      '闲暇一下 · 娅娅的表情包时刻': 'A quiet moment · sticker time',
      '发一张 Q 版表情': 'Send a chibi sticker',
      '天气': 'Weather', '今天的天气': "Today's weather", '重新定位': 'Refresh location',
      '音量': 'Volume', '静音：开': 'Mute: on', '静音：关': 'Mute: off',
      '原声碎碎念：开': 'Recorded whispers: on', '原声碎碎念：关': 'Recorded whispers: off',
      '夜间勿扰': 'Quiet hours', '开启勿扰': 'Turn on', '关闭勿扰': 'Turn off',
      '播报一次': 'Ask now', '按网络重新认城市': 'Re-detect from network',
      '待机动作': 'Idle actions', '精选（推荐）': 'Curated', '当前形象全部动作': 'All actions', '自己选…': 'Pick my own…', '选择动作…': 'Choose actions…',
    },
  };

  /* 设置面板 / 补充菜单文案：与 MENU_I18N 合并查表（面板语言默认跟随菜单语言）。
   * 老的 MENU_I18N 里没有的键都放这里，避免再往那个大对象中间插行。 */
  var PANEL_I18N = {
    ja: {
      "省电模式": "省電力モード",
      "声音": "音声", "外观": "外観", "素材": "素材", "台词": "台詞", "关闭": "閉じる",
      "播放记录": "再生履歴", "暂无播放记录": "再生履歴はありません",
      "仅本次运行 · 不含对话正文": "今回の起動中のみ · 会話の本文は含みません",
      "回复": "返信", "点播": "手動再生", "原声片段": "ボイス断片", "开始播放": "再生開始",
      "等待上一段": "再生待ち", "等待间隔": "間隔待ち", "气泡已换或已收起": "吹き出し変更・終了",
      "窗口已隐藏": "ウィンドウ非表示", "气泡不可见": "吹き出し非表示", "气泡在窗外": "吹き出しが範囲外",
      "工作提示优先": "作業表示を優先", "无匹配片段": "該当ボイスなし",
      "只有一套形象": "モデルは1種類です", "张": "枚", "开始时间": "開始時刻", "结束时间": "終了時刻",
      "语音包与素材": "ボイスパックと素材",
      "自检 / 修复": "チェック／修復",
      "打开面板": "パネルを開く",
      "检查素材、缺了一键修复": "素材を確認、欠けていれば一括修復",
      "打开设置面板，可搜索勾选": "設定パネルで検索・選択",
      "自定义时段…": "時間帯を自分で決める…",
      "在设置面板里填时分": "設定パネルで時刻を入力",
      "自定义音量…": "音量を自分で決める…",
      "在设置面板里拖 0~100%": "設定パネルで 0〜100% をドラッグ",
      "开关 / 间隔 / 选台词": "オン・オフ／間隔／セリフ",
      "间隔": "間隔",
      "选择台词…": "セリフを選ぶ…",
      "打开设置面板": "設定パネルを開く",
      "在 DSH 里打开面板": "DSH でパネルを開く",
      "省电模式：开": "省電力モード：オン",
      "省电模式：关": "省電力モード：オフ",
      "面板": "パネル",
      "秒": "秒",
      "段": "本",
      "关": "オフ",
      "（跨午夜）": "（日をまたぐ）",
      "自己选（还没勾，暂用精选）": "自分で選ぶ（未選択・おすすめを使用）",
      "（这套共 ": "（このイメージは全 ",
      " 段）": " 段）",
      "还没认出城市": "都市がまだ分かりません",
      "检查中": "チェック中",
      "修复中": "修復中",
      "没有匹配「": "「",
      "」的动作": "」に一致するモーションはありません",
      "跟随菜单": "メニューに合わせる",
      "碎碎念": "つぶやき",
      "原声碎碎念": "録音ボイスのつぶやき",
      "定时播放": "定期再生",
      "AI 碎碎念不发声，定时生成会调用模型。": "AI のつぶやきは無音です。定期生成には AI モデルを使います。",
      "开关在 DSH 设置 → 桌宠配置。": "切り替えは DSH の設定 → Pet Config で行えます。",
      "静音": "ミュート",
      "勿扰": "おやすみモード",
      "时段": "時間帯",
      "这段时间不主动开口（手动点台词照常播）": "この時間は自分から話しません（手動再生は可）",
      "批量": "一括",
      "全选": "全選択",
      "全不选": "全解除",
      "还原精选": "おすすめに戻す",
      "搜索动作名（呆 / 哭 / 睡觉 …）": "モーション名で検索（呆然／泣く／寝る…）",
      "搜索台词标题或正文": "台詞のタイトル・本文を検索", "清除搜索": "検索をクリア", "没有匹配的台词": "一致する台詞がありません", "试听": "試聴",
      "检查素材": "素材をチェック",
      "一键修复": "一括修復",
      "结果": "結果",
      "还没检查过": "まだチェックしていません",
      "状态": "状態",
      "还没检查": "まだチェックしていません",
      "语音包": "ボイスパック",
      "动作切片": "モーションクリップ",
      "表情包": "スタンプ",
      "已就绪": "準備完了",
      "缺失": "欠落",
      "城市": "都市",
      "哥伦比娅 · 设置": "コロンビーナ · 設定",
      "右键桌宠可再次打开": "ペットを右クリックでいつでも開けます",
      "改动即时生效 · 只记在本机偏好里": "変更は即反映 · この端末の設定にのみ保存",
      "只念勾选的句子": "チェックしたセリフのみ",
      "模式": "モード",
      "精选": "おすすめ",
      "全部动作": "全モーション",
      "自己选": "自分で選ぶ",
      "闲聊": "雑談",
      "问候": "あいさつ",
      "关于我": "わたしについて",
      "关于我们": "わたしたちについて",
      "想要了解哥伦比娅": "コロンビーナを知りたい",
      "关于同伴": "仲間について",
      "突破的感受": "突破の想い",
      "战斗中的低语": "戦いの中のささやき",
      "元素战技与爆发": "元素スキルと元素爆発",
      "角色语音": "キャラクターボイス",
      "其他": "その他",
      "对话完成": "会話完了",
      "生成失败": "生成に失敗",
      "输出被截断": "出力が途切れました",
      "正在申请权限": "権限を要求中",
      "模型在等你回答": "モデルがあなたの返答を待っています",
      "语音包不完整，可以一键重下（约 26.6 MB）": "ボイスパックが不完全です（約 26.6 MB を一括ダウンロード可）",
      /* ---- 官方形象的动作名会去掉「哥伦比娅-」前缀 ---- */
      "吃点东西": "おやつ",
      "哼歌": "鼻歌",
      "困困": "ねむねむ",
      "开心": "ごきげん",
      "张望": "きょろきょろ",
      "待机": "待機",
      "待机二": "待機2",
      "打个招呼": "ごあいさつ",
      "打瞌睡": "居眠り",
      "抱一下": "ハグ",
      "摸摸头": "なでる",
      "点头": "うなずき",
      "被拎起": "つまみ上げ",
      "走动": "歩き",
      "蹦一下": "ぴょん",
      "转个圈": "くるっ",
      "轻轻摇": "ゆらゆら",
      /* ---- 官方形象的动作名会去掉「哥伦比娅-」前缀 ---- */
      /* ---- 动作切片名（素材文件名，只有中文）---- */
      "Raid 1": "Raid 1",
      "Raid 2": "Raid 2",
      "冒泡 1": "あぶく 1",
      "冒泡 2": "あぶく 2",
      "刀 1": "刀 1",
      "刀 2": "刀 2",
      "到达(拿勺子)": "到着（スプーン）",
      "到达(拿筷子)": "到着（箸）",
      "到达": "到着",
      "反向点赞": "低評価",
      "叹号": "感嘆符",
      "呆 1": "呆然 1",
      "呆 2": "呆然 2",
      "呆 3": "呆然 3",
      "呆(贴纸) 1": "呆然（シール） 1",
      "呆(贴纸) 2": "呆然（シール） 2",
      "呆(贴纸) 3": "呆然（シール） 3",
      "哭 1": "泣く 1",
      "哭 2": "泣く 2",
      "哭 3": "泣く 3",
      "喝(饮料杯)": "飲む（カップ）",
      "坐牢 1": "収監 1",
      "坐牢 2": "収監 2",
      "头晕": "目眩",
      "害羞 1": "照れる 1",
      "害羞 2": "照れる 2",
      "工作(小睡)": "仕事（うたた寝）",
      "工作(普通)": "仕事（通常）",
      "工作(生气)": "仕事（怒り）",
      "工作(疲倦)": "仕事（疲れ）",
      "得分(0分)": "得点（0点）",
      "得分(10分)": "得点（10点）",
      "惊吓": "びっくり",
      "打字(恼怒)": "タイピング（イライラ）",
      "打字(普通)": "タイピング（通常）",
      "打字(生气)": "タイピング（怒り）",
      "指": "指差し",
      "摸头": "なでなで",
      "撬棍 1": "バール 1",
      "撬棍 2": "バール 2",
      "撬棍 3": "バール 3",
      "敲头": "頭叩き",
      "期待": "期待",
      "死亡": "死亡",
      "汗": "汗",
      "点赞": "いいね",
      "爱心 1": "ハート 1",
      "爱心 2 (2)": "ハート 2（2）",
      "爱心 2 (3)": "ハート 2（3）",
      "爱心 2": "ハート 2",
      "爱心 3 (2)": "ハート 3（2）",
      "爱心 3 (3)": "ハート 3（3）",
      "爱心 3": "ハート 3",
      "玫瑰": "バラ",
      "生气": "怒り",
      "睡觉 (UU)": "寝る（UU）",
      "睡觉(准备阶段1)": "寝る（準備1）",
      "睡觉(准备阶段2)": "寝る（準備2）",
      "睡觉(普通)": "寝る（通常）",
      "笑": "笑う",
      "紧张 1": "緊張 1",
      "紧张 2": "緊張 2",
      "红包 1": "お年玉 1",
      "红包 2": "お年玉 2",
      "自我安慰": "自分をなだめる",
      "舔舔": "ぺろぺろ",
      "荧光棒 1": "ペンライト 1",
      "荧光棒 2": "ペンライト 2",
      "记录 1": "記録 1",
      "记录 2": "記録 2",
      "通知_提示 Bits": "通知：Bits",
      "通知_提示 星星_收藏": "通知：スター",
      "通知_提示 点赞": "通知：いいね",
      "通知_提示 爱心_喜欢": "通知：ハート",
      "通知_提示 硬币": "通知：コイン",
      "钱": "お金",
      "问号": "疑問符",
      "静音 1": "ミュート 1",
      "静音 2": "ミュート 2",
      "馋(刀叉)": "食欲（カトラリー）",
      "馋(筷子)": "食欲（箸）",
      "驾驶": "運転",
      "哥伦比娅-吃点东西": "コロンビーナ：おやつ",
      "哥伦比娅-哼歌": "コロンビーナ：鼻歌",
      "哥伦比娅-困困": "コロンビーナ：ねむねむ",
      "哥伦比娅-开心": "コロンビーナ：ごきげん",
      "哥伦比娅-张望": "コロンビーナ：きょろきょろ",
      "哥伦比娅-待机": "コロンビーナ：待機",
      "哥伦比娅-待机二": "コロンビーナ：待機2",
      "哥伦比娅-打个招呼": "コロンビーナ：ごあいさつ",
      "哥伦比娅-打瞌睡": "コロンビーナ：居眠り",
      "哥伦比娅-抱一下": "コロンビーナ：ハグ",
      "哥伦比娅-摸摸头": "コロンビーナ：頭なで",
      "哥伦比娅-点头": "コロンビーナ：うなずき",
      "哥伦比娅-被拎起": "コロンビーナ：つまみ上げ",
      "哥伦比娅-走动": "コロンビーナ：歩き",
      "哥伦比娅-蹦一下": "コロンビーナ：ぴょん",
      "哥伦比娅-转个圈": "コロンビーナ：くるっ",
      "哥伦比娅-轻轻摇": "コロンビーナ：ゆらゆら",
      "睁眼": "目を開ける",
      "闭眼": "目を閉じる",
      "语音 {n} 句": "ボイス {n} 句",
      "语音缺失（{n} 句）": "ボイス不足（{n} 句）",
      "动作 {n} 段": "モーション {n} 本",
      "表情 {n} 张": "スタンプ {n} 枚",
      "读取失败": "読み取り失敗",
      "检查中…": "チェック中…",
      "已检查 ": "チェック済み ",
      "语音包已修好": "ボイスパックの修復が完了したよ",
      "语音包已齐全": "ボイスパックは揃っているよ",
      "中文配音": "中国語音声",
      "日语配音": "日本語音声",
      "英语配音": "英語音声",
      "缺少": "不足",
      "修复未完成，仍有语音缺失": "修復が完了していないため、不足しているボイスがあります",
      "原声暂不可用": "音声を再生できません",
      "暂时无法检查语音包": "現在ボイスパックを確認できません",
      "请求失败：": "リクエスト失敗：",
      "已检查 {when} · 语音包 {v} 段 / 动作 {w} 段 / 表情 {m} 张": "チェック {when} · ボイス {v} 句 / モーション {w} 本 / スタンプ {m} 枚",
    },
    en: {
      '省电模式': 'Power saver',
      '声音': 'Sound', '外观': 'Look', '素材': 'Assets', '台词': 'Lines', '关闭': 'Close',
      '播放记录': 'Playback log', '暂无播放记录': 'No playback events yet',
      '仅本次运行 · 不含对话正文': 'This session only · No message text',
      '回复': 'Reply', '点播': 'Manual', '原声片段': 'Voice clip', '开始播放': 'Started',
      '等待上一段': 'Waiting for audio', '等待间隔': 'Cooldown', '气泡已换或已收起': 'Bubble changed or closed',
      '窗口已隐藏': 'Window hidden', '气泡不可见': 'Bubble hidden', '气泡在窗外': 'Outside window',
      '工作提示优先': 'Work status active', '无匹配片段': 'No matching clip',
      '只有一套形象': 'One model available', '张': 'images', '开始时间': 'Start time', '结束时间': 'End time',
      '语音包与素材': 'Voice pack & assets',
      '自检 / 修复': 'Check / repair',
      '打开面板': 'Open panel',
      '检查素材、缺了一键修复': 'Check assets, repair missing in one click',
      '打开设置面板，可搜索勾选': 'Open the panel to search and tick',
      '自定义时段…': 'Custom hours…',
      '在设置面板里填时分': 'Fill the times in the panel',
      '自定义音量…': 'Custom volume…',
      '在设置面板里拖 0~100%': 'Drag 0–100% in the panel',
      '开关 / 间隔 / 选台词': 'Toggle / interval / lines',
      '间隔': 'Interval',
      '选择台词…': 'Choose lines…',
      '打开设置面板': 'Open settings panel',
      '在 DSH 里打开面板': 'Open in DSH',
      '省电模式：开': 'Power saver: on',
      '省电模式：关': 'Power saver: off',
      '面板': 'Panel',
      '跟随菜单': 'Follow menu',
      '秒': 's',
      '段': 'clips',
      '关': 'Off',
      '（跨午夜）': ' (crosses midnight)',
      '自己选（还没勾，暂用精选）': 'Custom (nothing ticked — curated for now)',
      '（这套共 ': ' (this form has ',
      ' 段）': ' clips)',
      '还没认出城市': 'City not recognised yet',
      '检查中': 'Checking',
      '修复中': 'Repairing',
      '没有匹配「': 'No motion matches "',
      '」的动作': '"',
      '碎碎念': 'Whisper',
      '原声碎碎念': 'Recorded whispers',
      '定时播放': 'Play on a timer',
      'AI 碎碎念不发声，定时生成会调用模型。': 'AI whispers are silent. Each scheduled whisper uses the AI model.',
      '开关在 DSH 设置 → 桌宠配置。': 'Turn them on or off in DSH Settings → Pet Config.',
      '静音': 'Mute',
      '勿扰': 'Quiet',
      '时段': 'Hours',
      '这段时间不主动开口（手动点台词照常播）': 'No unprompted lines here (manual playback works)',
      '批量': 'Bulk',
      '全选': 'Select all',
      '全不选': 'Select none',
      '还原精选': 'Reset to curated',
      '搜索动作名（呆 / 哭 / 睡觉 …）': 'Search motion names (idle / cry / sleep …)',
      "搜索台词标题或正文": "Search titles or dialogue", "清除搜索": "Clear search", "没有匹配的台词": "No matching lines", "试听": "Preview",
      '检查素材': 'Check assets',
      '一键修复': 'Repair all',
      '结果': 'Result',
      '还没检查过': 'Not checked yet',
      '状态': 'Status',
      '还没检查': 'Not checked yet',
      '语音包': 'Voice pack',
      '动作切片': 'Motion clips',
      '表情包': 'Stickers',
      '已就绪': 'Ready',
      '缺失': 'Missing',
      '城市': 'City',
      '哥伦比娅 · 设置': 'Columbina · Settings',
      '右键桌宠可再次打开': 'Right-click the pet to reopen',
      '改动即时生效 · 只记在本机偏好里': 'Applies immediately · saved in local prefs only',
      '只念勾选的句子': 'Only ticked lines',
      '模式': 'Mode',
      '精选': 'Curated',
      '全部动作': 'All motions',
      '自己选': 'Custom',
      '闲聊': 'Chat',
      '问候': 'Greetings',
      '关于我': 'About me',
      '关于我们': 'About us',
      '想要了解哥伦比娅': 'Getting to know Columbina',
      '关于同伴': 'About companions',
      '突破的感受': 'Ascension thoughts',
      '战斗中的低语': 'Whispers in battle',
      '元素战技与爆发': 'Elemental skill & burst',
      '角色语音': 'Character voice',
      '其他': 'Other',
      '对话完成': 'Chat finished',
      '生成失败': 'Generation failed',
      '输出被截断': 'Output truncated',
      '正在申请权限': 'Requesting permission',
      '模型在等你回答': 'Waiting for your reply',
      '语音包不完整，可以一键重下（约 26.6 MB）': 'Voice pack incomplete (one-click re-download ~26.6 MB)',
      /* ---- 动作切片名（素材文件名，只有中文）---- */
      'Raid 1': 'Raid 1',
      'Raid 2': 'Raid 2',
      '冒泡 1': 'Bubbling 1',
      '冒泡 2': 'Bubbling 2',
      '刀 1': 'Knife 1',
      '刀 2': 'Knife 2',
      '到达(拿勺子)': 'Arrive (spoon)',
      '到达(拿筷子)': 'Arrive (chopsticks)',
      '到达': 'Arrive',
      '反向点赞': 'Thumbs Down',
      '叹号': 'Exclamation Mark',
      '呆 1': 'Dazed 1',
      '呆 2': 'Dazed 2',
      '呆 3': 'Dazed 3',
      '呆(贴纸) 1': 'Dazed (sticker) 1',
      '呆(贴纸) 2': 'Dazed (sticker) 2',
      '呆(贴纸) 3': 'Dazed (sticker) 3',
      '哭 1': 'Crying 1',
      '哭 2': 'Crying 2',
      '哭 3': 'Crying 3',
      '喝(饮料杯)': 'Drink (cup)',
      '坐牢 1': 'Jailed 1',
      '坐牢 2': 'Jailed 2',
      '头晕': 'Dizzy',
      '害羞 1': 'Shy 1',
      '害羞 2': 'Shy 2',
      '工作(小睡)': 'Working (napping)',
      '工作(普通)': 'Working (normal)',
      '工作(生气)': 'Working (angry)',
      '工作(疲倦)': 'Working (tired)',
      '得分(0分)': 'Score (0 pts)',
      '得分(10分)': 'Score (10 pts)',
      '惊吓': 'Startled',
      '打字(恼怒)': 'Typing (annoyed)',
      '打字(普通)': 'Typing (normal)',
      '打字(生气)': 'Typing (angry)',
      '指': 'Point',
      '摸头': 'Head Pat',
      '撬棍 1': 'Crowbar 1',
      '撬棍 2': 'Crowbar 2',
      '撬棍 3': 'Crowbar 3',
      '敲头': 'Head Bonk',
      '期待': 'Hopeful',
      '死亡': 'Death',
      '汗': 'Sweat',
      '点赞': 'Thumbs Up',
      '爱心 1': 'Heart 1',
      '爱心 2 (2)': 'Heart 2 (2)',
      '爱心 2 (3)': 'Heart 2 (3)',
      '爱心 2': 'Heart 2',
      '爱心 3 (2)': 'Heart 3 (2)',
      '爱心 3 (3)': 'Heart 3 (3)',
      '爱心 3': 'Heart 3',
      '玫瑰': 'Rose',
      '生气': 'Angry',
      '睡觉 (UU)': 'Sleeping (UU)',
      '睡觉(准备阶段1)': 'Sleeping (prep 1)',
      '睡觉(准备阶段2)': 'Sleeping (prep 2)',
      '睡觉(普通)': 'Sleeping (normal)',
      '笑': 'Laughing',
      '紧张 1': 'Nervous 1',
      '紧张 2': 'Nervous 2',
      '红包 1': 'Red Packet 1',
      '红包 2': 'Red Packet 2',
      '自我安慰': 'Self-Comfort',
      '舔舔': 'Lick Lick',
      '荧光棒 1': 'Glow Stick 1',
      '荧光棒 2': 'Glow Stick 2',
      '记录 1': 'Record 1',
      '记录 2': 'Record 2',
      '通知_提示 Bits': 'Notify: Bits',
      '通知_提示 星星_收藏': 'Notify: Star Favorite',
      '通知_提示 点赞': 'Notify: Thumbs Up',
      '通知_提示 爱心_喜欢': 'Notify: Heart Like',
      '通知_提示 硬币': 'Notify: Coin',
      '钱': 'Money',
      '问号': 'Question Mark',
      '静音 1': 'Mute 1',
      '静音 2': 'Mute 2',
      '馋(刀叉)': 'Hungry (fork & knife)',
      '馋(筷子)': 'Hungry (chopsticks)',
      '驾驶': 'Driving',
      '哥伦比娅-吃点东西': 'Columbina: Snack',
      '哥伦比娅-哼歌': 'Columbina: Humming',
      '哥伦比娅-困困': 'Columbina: Sleepy',
      '哥伦比娅-开心': 'Columbina: Happy',
      '哥伦比娅-张望': 'Columbina: Look Around',
      '哥伦比娅-待机': 'Columbina: Idle',
      '哥伦比娅-待机二': 'Columbina: Idle 2',
      '哥伦比娅-打个招呼': 'Columbina: Hello',
      '哥伦比娅-打瞌睡': 'Columbina: Dozing',
      '哥伦比娅-抱一下': 'Columbina: Hug',
      '哥伦比娅-摸摸头': 'Columbina: Head Pat',
      '哥伦比娅-点头': 'Columbina: Nod',
      '哥伦比娅-被拎起': 'Columbina: Picked Up',
      '哥伦比娅-走动': 'Columbina: Walking',
      '哥伦比娅-蹦一下': 'Columbina: Hop',
      '哥伦比娅-转个圈': 'Columbina: Spin',
      '哥伦比娅-轻轻摇': 'Columbina: Sway',
      '睁眼': 'Eyes Open',
      '闭眼': 'Eyes Closed',
      "语音 {n} 句": "{n} voice lines",
      "语音缺失（{n} 句）": "{n} voice lines missing",
      "动作 {n} 段": "{n} motion clips",
      "表情 {n} 张": "{n} stickers",
      "读取失败": "Read failed",
      "检查中…": "Checking…",
      "已检查 ": "Checked ",
      "语音包已修好": "Voice pack repaired",
      "语音包已齐全": "Voice pack is complete",
      "中文配音": "Chinese",
      "日语配音": "Japanese",
      "英语配音": "English",
      "缺少": "Missing",
      "修复未完成，仍有语音缺失": "Repair incomplete. Some audio is still missing.",
      "原声暂不可用": "Audio unavailable",
      "暂时无法检查语音包": "Unable to check the voice pack right now",
      "请求失败：": "Request failed: ",
      "已检查 {when} · 语音包 {v} 段 / 动作 {w} 段 / 表情 {m} 张": "Checked {when} · {v} voice lines / {w} motion clips / {m} stickers",
    
      "吃点东西": "Snack",
      "哼歌": "Humming",
      "困困": "Sleepy",
      "开心": "Happy",
      "张望": "Look Around",
      "待机": "Idle",
      "待机二": "Idle 2",
      "打个招呼": "Hello",
      "打瞌睡": "Dozing",
      "抱一下": "Hug",
      "摸摸头": "Head Pat",
      "点头": "Nod",
      "被拎起": "Picked Up",
      "走动": "Walking",
      "蹦一下": "Hop",
      "转个圈": "Spin",
      "轻轻摇": "Sway",
    },
  };

  /* 台词标题（voice-index.js 里每句只有中文标题）：菜单 / 面板按标题显示，
   * 标题没有对应译文时才退回该语言的正文。ja 用「・」、en 用「 · 」分隔。 */
  var TITLE_I18N = {
    ja: {
    '闲聊·歌': '世間話・歌',
    '闲聊·月亮': '世間話・月',
    '闲聊·漫步': '世間話・散歩',
    '早上好': 'おはよう',
    '中午好': 'こんにちは',
    '晚上好': 'こんばんは',
    '晚安': 'おやすみ',
    '下雨的时候': '雨の日',
    '雨过天晴': '雨上がり',
    '打雷的时候': '雷の日',
    '下雪的时候': '雪の日',
    '刮大风了': '暴風の日',
    '在沙漠的时候': '砂漠にいる時',
    '初次见面': '初めまして',
    '关于哥伦比娅自己·眼罩': 'コロンビーナ自身について・アイマスク',
    '关于哥伦比娅自己·家': 'コロンビーナ自身について・家',
    '哥伦比娅的爱好': 'コロンビーナの趣味',
    '哥伦比娅的烦恼': 'コロンビーナの悩み',
    '喜欢的食物': '好きな食べ物',
    '讨厌的食物': '嫌いな食べ物',
    '生日': '誕生日',
    '收到赠礼·其一': '贈り物を受け取る・1',
    '收到赠礼·其二': '贈り物を受け取る・2',
    '收到赠礼·其三': '贈り物を受け取る・3',
    '关于我们·事迹': '功績について',
    '关于我们·旅行': '旅について',
    '关于「三相月临」': '「三相月臨」について',
    '有什么想要分享': 'シェアしたいこと',
    '感兴趣的见闻': '興味のあること',
    '想要了解哥伦比娅·其一': 'コロンビーナを知る・1',
    '想要了解哥伦比娅·其二': 'コロンビーナを知る・2',
    '想要了解哥伦比娅·其三': 'コロンビーナを知る・3',
    '想要了解哥伦比娅·其四': 'コロンビーナを知る・4',
    '想要了解哥伦比娅·其五': 'コロンビーナを知る・5',
    '关于菈乌玛': 'ラウマについて',
    '关于尼可': 'ニコについて',
    '关于那维莱特': 'ヌヴィレットについて',
    '关于尘世七执政': '俗世の七執政について',
    '关于「冰之女皇」': '「氷の女皇」について',
    '关于「丑角」': '「道化」について',
    '关于「队长」': '「隊長」について',
    '关于「博士」': '「博士」について',
    '关于阿蕾奇诺': 'アルレッキーノについて',
    '关于「公鸡」': '「雄鶏」について',
    '关于桑多涅·发条': 'サンドローネについて・ゼンマイ',
    '关于桑多涅·发条其二': 'サンドローネについて・ゼンマイ その二',
    '关于桑多涅·发条其三': 'サンドローネについて・ゼンマイ その三',
    '关于「富人」': '「富者」について',
    '关于罗莎琳': 'ロザリンについて',
    '关于「公子」': '「公子」について',
    '突破的感受·起': '突破した感想・起',
    '突破的感受·承': '突破した感想・承',
    '突破的感受·转': '突破した感想・転',
    '突破的感受·合': '突破した感想・結',
    '打开宝箱·其一': '宝箱を開ける・1',
    '打开宝箱·其二': '宝箱を開ける・2',
    '打开宝箱·其三': '宝箱を開ける・3',
    '生命值低·其一': 'HP低下・1',
    '生命值低·其二': 'HP低下・2',
    '生命值低·其三': 'HP低下・3',
    '同伴生命值低·其一': '仲間HP低下・1',
    '同伴生命值低·其二': '仲間HP低下・2',
    '倒下·其一': '戦闘不能・1',
    '倒下·其二': '戦闘不能・2',
    '倒下·其三': '戦闘不能・3',
    '普通受击·其一': 'ダメージを受ける・1',
    '重受击·其一': '重ダメージを受ける・1',
    '重受击·其二': '重ダメージを受ける・2',
    '加入队伍·其一': 'チーム加入・1',
    '加入队伍·其二': 'チーム加入・2',
    '加入队伍·其三': 'チーム加入・3',
    '元素战技·其一': '元素スキル・1',
    '元素战技·其二': '元素スキル・2',
    '元素战技·其三': '元素スキル・3',
    '元素爆发·其一': '元素爆発・1',
    '元素爆发·其二': '元素爆発・2',
    '元素爆发·其三': '元素爆発・3',
    },
    en: {
    '闲聊·歌': 'Chat: Singing',
    '闲聊·月亮': 'Chat: Moongazing',
    '闲聊·漫步': 'Chat: Long Walks',
    '早上好': 'Good Morning',
    '中午好': 'Good Afternoon',
    '晚上好': 'Good Evening',
    '晚安': 'Good Night',
    '下雨的时候': 'When It Rains',
    '雨过天晴': 'After the Rain',
    '打雷的时候': 'When Thunder Strikes',
    '下雪的时候': 'When It Snows',
    '刮大风了': 'When the Wind Is Blowing',
    '在沙漠的时候': 'In the Desert',
    '初次见面': 'Hello',
    '关于哥伦比娅自己·眼罩': 'About Columbina: Eye Mask',
    '关于哥伦比娅自己·家': 'About Columbina: Home',
    '哥伦比娅的爱好': 'Columbina\'s Hobbies',
    '哥伦比娅的烦恼': 'Columbina\'s Troubles',
    '喜欢的食物': 'Favorite Food',
    '讨厌的食物': 'Least Favorite Food',
    '生日': 'Birthday',
    '收到赠礼·其一': 'Receiving a Gift: I',
    '收到赠礼·其二': 'Receiving a Gift: II',
    '收到赠礼·其三': 'Receiving a Gift: III',
    '关于我们·事迹': 'About Us: Great Deeds',
    '关于我们·旅行': 'About Us: Traveling',
    '关于「三相月临」': 'About the "Tri-Lunar Convergence"',
    '有什么想要分享': 'Something to Share',
    '感兴趣的见闻': 'Interesting Things',
    '想要了解哥伦比娅·其一': 'More About Columbina: I',
    '想要了解哥伦比娅·其二': 'More About Columbina: II',
    '想要了解哥伦比娅·其三': 'More About Columbina: III',
    '想要了解哥伦比娅·其四': 'More About Columbina: IV',
    '想要了解哥伦比娅·其五': 'More About Columbina: V',
    '关于菈乌玛': 'About Lauma',
    '关于尼可': 'About Nicole',
    '关于那维莱特': 'About Neuvillette',
    '关于尘世七执政': 'About The Seven',
    '关于「冰之女皇」': 'About the Tsaritsa',
    '关于「丑角」': 'About The Jester',
    '关于「队长」': 'About The Captain',
    '关于「博士」': 'About The Doctor',
    '关于阿蕾奇诺': 'About Arlecchino',
    '关于「公鸡」': 'About The Rooster',
    '关于桑多涅·发条': 'About Sandrone: Clockwork Nature',
    '关于桑多涅·发条其二': 'About Sandrone: Clockwork Nature II',
    '关于桑多涅·发条其三': 'About Sandrone: Clockwork Nature III',
    '关于「富人」': 'About Regrator',
    '关于罗莎琳': 'About Rosalyne',
    '关于「公子」': 'About Childe',
    '突破的感受·起': 'Feelings About Ascension: Intro',
    '突破的感受·承': 'Feelings About Ascension: Building Up',
    '突破的感受·转': 'Feelings About Ascension: Getting Stronger',
    '突破的感受·合': 'Feelings About Ascension: Climax',
    '打开宝箱·其一': 'Opening Treasure Chest · 1',
    '打开宝箱·其二': 'Opening Treasure Chest · 2',
    '打开宝箱·其三': 'Opening Treasure Chest · 3',
    '生命值低·其一': 'Low HP · 1',
    '生命值低·其二': 'Low HP · 2',
    '生命值低·其三': 'Low HP · 3',
    '同伴生命值低·其一': 'Ally at Low HP · 1',
    '同伴生命值低·其二': 'Ally at Low HP · 2',
    '倒下·其一': 'Fallen · 1',
    '倒下·其二': 'Fallen · 2',
    '倒下·其三': 'Fallen · 3',
    '普通受击·其一': 'Light Hit Taken · 1',
    '重受击·其一': 'Heavy Hit Taken · 1',
    '重受击·其二': 'Heavy Hit Taken · 2',
    '加入队伍·其一': 'Joining Party · 1',
    '加入队伍·其二': 'Joining Party · 2',
    '加入队伍·其三': 'Joining Party · 3',
    '元素战技·其一': 'Elemental Skill · 1',
    '元素战技·其二': 'Elemental Skill · 2',
    '元素战技·其三': 'Elemental Skill · 3',
    '元素爆发·其一': 'Elemental Burst · 1',
    '元素爆发·其二': 'Elemental Burst · 2',
    '元素爆发·其三': 'Elemental Burst · 3',
    },
  };
  // 每个界面只在初始化时合并一次。网页可按自己的交互覆盖少量文案。
  function petLabels(lang, overrides) {
    const titles = TITLE_I18N[lang];
    const table = Object.assign(Object.create(null), MENU_I18N[lang], PANEL_I18N[lang], titles, overrides);
    // 索引的完整标题可能带省略号，菜单省去它。两种键都指向同一条原有译文。
    for (const key of Object.keys(titles)) table[key + '…'] ??= titles[key];
    return table;
  }
//#endregion

const webLabels = Object.create(null);
for (const lang of ["ja", "en"]) {
	const table = petLabels(lang, WEB_MENU_I18N[lang]);
	webLabels[lang] = { table, keys: Object.keys(table).sort((a, b) => b.length - a.length) };
}
const webTr = (text, lang) => {
	const labels = webLabels[lang];
	if (!text || !labels) return text;
	const { table, keys } = labels;
	if (table[text] !== undefined) return table[text];
	let out = text;
	for (const key of keys) {
		if (out.includes(key)) out = out.split(key).join(table[key]);
	}
	return out;
};
/** 带一个 {n} 占位的模板翻译（数字不进字典）。 */
const webFmt = (template, n, lang) => webTr(template, lang).split("{n}").join(String(n));
const webTranslateTree = (nodes, lang) => {
	if (!Array.isArray(nodes) || lang === "zh") return nodes;
	return nodes.map((node) => {
		if (!node || typeof node !== "object") return node;
		const next = { ...node, label: webTr(node.label, lang) };
		if (Array.isArray(node.children)) next.children = webTranslateTree(node.children, lang);
		if (node.hint) next.hint = webTr(node.hint, lang);
		return next;
	});
};

/* ---------- 网页模式：声音 / 天气引擎 ----------
 * 桌面版的语音由 runtime/electron-helper/voice/voice.js 驱动；网页版没有 sidecar，
 * 这里走宿主路由取索引与偏好（/voice-index.json、/voice-prefs），音频走
 * /voice/official/<lang>/<file>。只在 display === "web" 时启用，避免与桌面 helper 双响。 */
const WEB_VOICE_API = "/dsh-columbina-pet-7340";
const WEB_VOICE_DEFAULT = { enabled: true, intervalSec: 90, voiceLang: "zh", subLang: "zh", menuLang: "zh", panelLang: "", scale: 1, skin: "", lines: null };
/** 「切换间隔」：单次动作最短播放时间。档位与桌面 voice.js 的
 *  ANIM_INTERVAL_CHOICES 同一份（0 = 放完立即切，也是网页的默认值）。
 *  偏好只能落 localStorage —— 宿主 /voice-prefs 的白名单不认识这个键，POST 过去会被丢掉；
 *  桌面那边同样存在 localStorage（ANIM_INTERVAL_KEY），两边各自一份互不干扰。 */
const WEB_ANIM_DWELL_KEY = "columbina-pet-anim-interval";
const WEB_ANIM_DWELL_CHOICES = [0, 1000, 2000, 3000, 5000, 8000, 12000, 20000, 30000, 45000, 60000];
const readWebAnimDwell = () => {
	try {
		const raw = localStorage.getItem(WEB_ANIM_DWELL_KEY);
		if (raw === null) return 0;
		const n = Number(raw);
		if (!Number.isFinite(n) || n < 0) return 0;
		return Math.min(60000, Math.round(n));
	} catch {
		return 0;
	}
};
const writeWebAnimDwell = (ms) => {
	try {
		localStorage.setItem(WEB_ANIM_DWELL_KEY, String(Math.max(0, Math.min(60000, Math.round(ms)))));
	} catch {}
};
const webAnimDwellLabel = (ms, lang) => {
	if (!(ms > 0)) {
		if (lang === "ja") return "アニメ終了で即切替";
		if (lang === "en") return "Switch when finished";
		return "动图放完立即切";
	}
	const sec = ms / 1000;
	const n = sec % 1 === 0 ? String(sec) : sec.toFixed(1);
	if (lang === "ja") return "最低 " + n + " 秒再生";
	if (lang === "en") return "Play at least " + n + "s";
	return "至少播放 " + n + " 秒";
};
const WEB_SCENE_POOLS = {
	greet: ["greet", "thanks", "friend", "wish"],
	night: ["night", "moon", "dream", "sleepy"],
	comfort: ["comfort", "thanks"],
	cheer: ["cheer", "thanks"],
	play: ["play", "sing"],
	musing: ["musing", "self", "lore", "sing", "food", "memory"]
};
const WEB_WEATHER_LABELS = { rain: "下雨的时候", drizzle: "下雨的时候", shower: "下雨的时候", thunder: "打雷的时候", snow: "下雪的时候", wind: "刮大风了" };
const WEB_KIND_WORDS = {
	clear: { zh: "晴", ja: "晴れ", en: "clear" },
	partly: { zh: "晴间多云", ja: "晴れ時々曇り", en: "partly cloudy" },
	cloud: { zh: "多云", ja: "曇り", en: "cloudy" },
	overcast: { zh: "阴", ja: "曇り", en: "overcast" },
	fog: { zh: "有雾", ja: "霧", en: "foggy" },
	drizzle: { zh: "小雨", ja: "小雨", en: "light rain" },
	rain: { zh: "下雨", ja: "雨", en: "rain" },
	shower: { zh: "阵雨", ja: "にわか雨", en: "showers" },
	snow: { zh: "下雪", ja: "雪", en: "snow" },
	thunder: { zh: "打雷", ja: "雷雨", en: "thunder" }
};
const webSceneByClock = (now = new Date()) => {
	const h = now.getHours();
	if (h >= 23 || h < 5) return "night";
	if (h < 9) return "greet";
	return "musing";
};
const WEB_QUIET_KEY = "columbina-voice-quiet-v1";
const WEB_POWER_KEY = "columbina-voice-power-v1";
const WEB_IDLE_KEY = "columbina-voice-idle-v1";
const readWebQuiet = () => {
	try {
		const o = JSON.parse(localStorage.getItem(WEB_QUIET_KEY) || "null");
		if (!o || typeof o !== "object") return {
			on: false,
			start: 23 * 60,
			end: 8 * 60
		};
		return {
			on: !!o.on,
			start: Number.isFinite(Number(o.start)) ? Number(o.start) : 23 * 60,
			end: Number.isFinite(Number(o.end)) ? Number(o.end) : 8 * 60
		};
	} catch {
		return {
			on: false,
			start: 23 * 60,
			end: 8 * 60
		};
	}
};
const saveWebQuiet = (v) => {
	try {
		localStorage.setItem(WEB_QUIET_KEY, JSON.stringify(v));
	} catch {}
};
const webHm = (m) => {
	const n = Math.max(0, Math.min(24 * 60, Math.round(Number(m) || 0)));
	return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
};
/** "07:30" → 450（分钟）；格式或范围不对返回 null（与桌面 parseHhmm 同规则）。 */
const webParseHm = (text) => {
	const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || "").trim());
	if (!m) return null;
	const hh = Number(m[1]);
	const mm = Number(m[2]);
	if (!(hh >= 0 && hh < 24) || !(mm >= 0 && mm < 60)) return null;
	return hh * 60 + mm;
};
const webInQuiet = (q) => {
	const cfg = q || readWebQuiet();
	if (!cfg || !cfg.on) return false;
	const d = new Date();
	const m = d.getHours() * 60 + d.getMinutes();
	const s = Number(cfg.start) || 0;
	const e = Number(cfg.end) || 0;
	return s <= e ? m >= s && m < e : m >= s || m < e;
};
const readWebPower = () => {
	try {
		return localStorage.getItem(WEB_POWER_KEY) === "1";
	} catch {
		return false;
	}
};
const saveWebPower = (on) => {
	try {
		localStorage.setItem(WEB_POWER_KEY, on ? "1" : "0");
	} catch {}
};
const WEB_PHYSICS_KEY = "columbina-physics-web-v1";
const readWebPhysics = () => {
	try {
		return localStorage.getItem(WEB_PHYSICS_KEY) !== "0";
	} catch {
		return true;
	}
};
const saveWebPhysics = (on) => {
	try {
		localStorage.setItem(WEB_PHYSICS_KEY, on ? "1" : "0");
	} catch {}
};
/** 真实物理关掉：松手不再甩飞、不再弹跳，直接落回地面（对应桌面 physics 段的 throwPower/gravity 关法） */
const webPhysicsFor = (base, on) => on ? base : {
	...base,
	throwPower: 0,
	restitution: 0,
	ceilingBounce: false,
	groundFriction: 40,
	petCollision: false
};
const readWebIdle = () => {
	try {
		const o = JSON.parse(localStorage.getItem(WEB_IDLE_KEY) || "null");
		if (!o || typeof o !== "object") return {
			mode: "curated",
			picks: {}
		};
		return {
			mode: o.mode === "all" || o.mode === "custom" ? o.mode : "curated",
			picks: o.picks && typeof o.picks === "object" ? o.picks : {}
		};
	} catch {
		return {
			mode: "curated",
			picks: {}
		};
	}
};
const saveWebIdle = (v) => {
	try {
		localStorage.setItem(WEB_IDLE_KEY, JSON.stringify(v));
	} catch {}
};
const webStripAnim = (name, skin) => {
	const prefix = skin && skin.poolPrefix ? String(skin.poolPrefix) : "";
	if (prefix && String(name).indexOf(prefix) === 0) return String(name).slice(prefix.length);
	return String(name).replace(/^[^-·]+[-·]/, "");
};
const webAllIdleOf = (skin) => {
	if (!skin) return [];
	const curated = skin.tree && Array.isArray(skin.tree.idle) ? skin.tree.idle : [];
	return Array.isArray(skin.pool) && skin.pool.length ? skin.pool : curated;
};
/** 待机池：精选 = 形象自带那几段；全部 = 这套形象的全部动作；自己选 = 勾中的那几段 */
const webIdlePoolOf = (skin) => {
	if (!skin) return [];
	const curated = skin.tree && Array.isArray(skin.tree.idle) ? skin.tree.idle : [];
	const pref = readWebIdle();
	if (pref.mode === "all") {
		const all = webAllIdleOf(skin);
		return all.length ? all : curated;
	}
	if (pref.mode === "custom") {
		const picks = (pref.picks && pref.picks[skin.id]) || [];
		const all = webAllIdleOf(skin);
		const hit = picks.filter((n) => all.indexOf(n) >= 0);
		if (hit.length) return hit;
	}
	return curated;
};
const webIdleText = (skin, lang) => {
	const pref = readWebIdle();
	if (pref.mode === "all") return webTr("全部动作", lang);
	if (pref.mode === "custom") {
		const n = (pref.picks && skin && pref.picks[skin.id] ? pref.picks[skin.id].length : 0);
		return n ? webFmt("自己选 · {n} 段", n, lang) : webTr("自己选（还没勾）", lang);
	}
	return webTr("精选", lang);
};
async function readWebVoiceIndex(signal) {
	const r = await fetch(WEB_VOICE_API + "/voice-index.json", { cache: "no-store", signal });
	if (!r.ok) return null;
	const data = await r.json();
	if (Array.isArray(data?.lines)) return data;
	console.warn("[dsh-pet] voice-index 解析失败");
	return null;
}
// 同页卡片只共用正在读取的索引。卡片卸载时不取消别人的请求，读取结束后也不缓存结果。
let webIndexInFlight = null;
function webLoadIndex() {
	if (webIndexInFlight) return webIndexInFlight;
	const pending = Promise.resolve()
		.then(() => requestWithDeadline(readWebVoiceIndex, new AbortController(), "语音索引请求已取消或超时"))
		.catch(() => {
			console.warn("[dsh-pet] voice-index 拉取失败");
			return null;
		})
		.finally(() => {
			if (webIndexInFlight === pending) webIndexInFlight = null;
		});
	webIndexInFlight = pending;
	return pending;
}
/* 页面级偏好保存状态（6.2sol 第十七批复核 P2-1、P2-2）：
 * 卡片会随切模式重建，保存队列、字段序号、最近确认值都必须活在页面里；
 * 否则重建前那笔迟到的 POST 会把新卡刚保存的偏好盖掉，一笔挂住的请求会把整条队堵死。 */
const WEB_PREFS_SAVE_TIMEOUT_MS = 8000;
/** 偏好对象的归一化：GET 与 POST 的确认快照共用一套默认值补齐规则。
 * 宿主只回偏好的「已知字段」：只改菜单语言的 POST 回包没有 enabled，直接覆盖卡片会把语音开关写成
 * undefined、热身被吞（6.2sol 第二十四批复核 P2-3）。 */
const webNormalizePrefs = (raw) => ({ ...WEB_VOICE_DEFAULT, ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) });
/* 每次页面装载一个代次：宿主据此认出「旧页面迟到的写入」，同一代次内再按序号定先后 */
const webPrefsEpoch = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2);
const webPrefsShared = {
	chain: null,
	seq: 0,
	writeSeq: Object.create(null),
	/* 每个字段最近一次被宿主确认到的写入序号：装载提交时据此丢掉已被后续确认覆盖的旧编辑
	 * （6.2sol 第二十九批复核 5）。 */
	confirmWriteSeq: Object.create(null),
	/* 待确认的字段值也放页面级：卡片重建后新卡要拿它叠加，
	 * 否则旧卡那笔还没回来的关闭值会随卡片一起消失（6.2sol 第十八批复核 P2-1）。 */
	pendingValues: Object.create(null),
	lastSaved: null,
	/* 快照自己的版本：已知 rev 比它新时，这份快照只供界面参考、自动语音继续暂停
	 * （6.2sol 第二十一批复核 P2-1）。 */
	lastSavedRev: 0,
	/* 快照是否带版本：旧宿主裸对象按无版本快照接收，回到 v2 时再重新取得带版本快照
	 * （6.2sol 第二十三批复核 P2-3）。 */
	snapshotVersioned: false,
	pending: 0,
	/* 在途请求数：页脚据此说「正在保存」而不是「有改动尚未保存」（同批复核 P2-4） */
	saving: 0,
	busySave: null,
	unsaved: false,
	/* 别的窗口先落了新版本：本地改动保留但不再自动补送，页脚照实提示（6.2sol 第十九批复核 P2-2） */
	conflict: false,
	readState: "",
	readFailed: false,
	/* 宿主版本号（最近一次读到/确认的 rev）与「宿主是否支持拒绝迟到写入」 */
	rev: 0,
	strict: false,
	/* 跨页冲突发生时把此前已排队的写入挡住：只有之后的新编辑才放行（6.2sol 第二十批复核 P2-2） */
	holdUntil: 0,
	callSeq: 0,
	lastCallId: 0,
	/* 读不到偏好且没有上次确认值：界面要说明，且暂停自动播报（六问 5） */
	autoPaused: false,
	/* 自动语音撤权号：暂停时递增；已经交给播放器、还在缓冲的自动音频到 playing 时
	 * 发现自己的号已作废，当场撤权（6.2sol 第二十五批复核 P2-4）。 */
	revokeSeq: 0,
	/* 宿主身份（已激活的入口指纹）：页面开着时宿主可能被换回旧版本，
	 * 身份一变就先把 strict 收起来，等这次装载的 GET 重新协商出 v2 能力后再启用截止放行
	 * （6.2sol 第三十一批复核 5）。 */
	hostBuild: null,
	/* 第三十三批：/voice-prefs-v2 协商成功后才为 true；旧宿主（明确 404）保持串行兼容模式。
	 * v2Known 只记「已经问过」，瞬时失败不降级（6.2sol 第三十三批复核 1）。 */
	v2: false,
	v2Known: false,
	/* 第三十四批：路由协商状态机 unknown / v2 / legacy；路由、截止与身份校验都以它为准，
	 * legacy 只在确认宿主没有 v2 路由后成立（6.2sol 第三十四批复核 P2#2）。 */
	negotiated: "unknown",
	/* 每个待确认字段写在哪个存储代次下：换库后旧草稿不再参与本库的开关/播报（同批 P2#4）。 */
	pendingStore: Object.create(null),
	/* 每个宿主代次在排的写入数：依赖与基准版本只认同代次前笔（6.2sol 第三十五批复核 P2#2/Q4）。 */
	pendingGen: Object.create(null),
	/* 按存储域另存的未确认草稿：换库时移出生效范围，切回旧库/重建卡片还能重试 */
	pendingArchived: Object.create(null),
	/* 宿主实例与存储代次：v2 GET 带回；任一变化就重建版本域（同批复核 2/3）。 */
	instanceId: "",
	storeEpoch: "",
	hostGen: 0
};
const webPrefsListeners = new Set();
const webPrefsNotify = () => {
	webPrefsListeners.forEach((fn) => {
		try {
			fn();
		} catch {}
	});
};
/* 忙的回包没有版本证明。重试资格只来自发出时的那一笔和仍待确认的字段。 */
const webBusySaveOwned = (save) => {
	const s = webPrefsShared;
	return !!save && s.negotiated === "v2" && s.strict && !s.conflict &&
		save.hostGen === s.hostGen && save.instanceId === s.instanceId &&
		save.store === s.storeEpoch && save.callId > s.holdUntil &&
		Object.keys(save.patch).every((key) => s.writeSeq[key] === save.marked.fields[key] &&
			s.pendingStore[key] === save.store && Object.hasOwn(s.pendingValues, key));
};
const webBusySaveCurrent = (save) => webBusySaveOwned(save) && save.baseRev === webPrefsShared.rev;
const webGetBusySave = () => webBusySaveCurrent(webPrefsShared.busySave) ? webPrefsShared.busySave : null;
/** 面板页脚的保存状态文案：卡片重建后仍说真话（同 P2-1） */
const webPrefsStatusText = (plang) => {
	const s = webPrefsShared;
	const en = plang === "en";
	/* 暂停有两种成因：一次都没读到过，或是已知版本比快照新（别页改过）——分开说，别把冲突说成读失败。 */
	if (s.autoPaused) return s.lastSaved ? (en ? "preferences out of date · auto voice paused" : "偏好有更新待确认 · 自动播报已暂停") : (en ? "preferences unread · auto voice paused" : "偏好未读取 · 自动播报已暂停");
	/* 请求在途与「失败了还没保存」要分开说（6.2sol 第十八批复核 P2-4） */
	if (s.saving > 0) return en ? "saving changes…" : "正在保存…";
	if (s.conflict) return en ? "change not saved · review preferences" : "有改动尚未保存 · 需重新确认偏好";
	const save = webGetBusySave();
	if (save) {
		if (save.unconfirmed) return "未确认是否保存";
		return en ? "preference store is busy · changes not saved" : "偏好库正忙 · 有改动尚未保存";
	}
	if (s.busySave?.baseRev < s.rev && webBusySaveOwned(s.busySave)) return "偏好版本已更新 · 本页草稿仍保留";
	if (s.unsaved || s.pending > 0) return en ? "change not saved yet" : "有改动尚未保存";
	if (s.readFailed) return en ? "preferences unread · using last confirmed" : "偏好未读取 · 正沿用上次确认的值";
	return en ? "changes apply instantly · saved on this machine only" : "改动即时生效 · 只记在本机偏好里";
};
/** 版本证明只认显式的非负安全整数：0 合法；缺失、小数、负数、超安全整数都不算。
 *  解析器不能把缺失的 rev 补成 0 再声称「带版本」，否则 confirmSeq 会被绕过
 *  （6.2sol 第二十九批复核 1）。 */
const webRevProof = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
/** v2 专用路由的探测截止：覆盖响应头与 JSON 体；超时只表示身份未知，不降级旧协议
 * （6.2sol 第三十三批复核 1/4）。 */
const WEB_PREFS_V2_TIMEOUT_MS = 2000;
/* 只认「已识别的旧宿主」：404，或 400 + 它固定的 expected <挂载前缀>/thumb/<petId>/<file> 文案；
 * 普通 400 / 405 是协商失败，不能据此降级，也不能据此把写入改走旧路由（6.2sol 第三十五批复核 Q3）。
 * 实测旧宿主回的是带挂载前缀的 `... expected /dsh-columbina-pet-7340/thumb/<petId>/<file>`，
 * 前缀段可有可无（6.2sol 第三十六批复核 P1#1）。 */
const webV2RouteAbsent = (status, text) => {
	if (status === 404) return true;
	if (status !== 400 || typeof text !== "string") return false;
	/* 只认实际验证过的旧宿主原文：必须带插件挂载前缀，且前缀只有一段
	 * （6.2sol 第三十七批复核 Q1-a）。 */
	return /^dsh-columbina-pet: expected \/[^\s/]+\/thumb\/\S+$/.test(text.trim());
};
/** 待确认值和附属账本一起清理。归档只在换域或匹配的保存确认时变动。 */
const webClearPendingDraft = (key, confirmed = false) => {
	const s = webPrefsShared;
	delete s.pendingValues[key];
	if (s.pendingStore) delete s.pendingStore[key];
	if (s.pendingRev) delete s.pendingRev[key];
	if (s.restoredSeq) delete s.restoredSeq[key];
	if (!confirmed) return;
	const bucket = s.pendingArchived && s.pendingArchived[s.storeEpoch || ""];
	if (!bucket) return;
	if (bucket.values) delete bucket.values[key];
	if (bucket.stores) delete bucket.stores[key];
	if (bucket.revs) delete bucket.revs[key];
};
const webArchivePrefsDrafts = (store) => {
	if (!store) return;
	const s = webPrefsShared;
	const archived = s.pendingArchived || (s.pendingArchived = Object.create(null));
	const baseRev = s.lastSavedStore === store
		? (webRevProof(s.lastSavedRev) ? s.lastSavedRev : s.rev)
		: null;
	for (const key in s.pendingValues) {
		if (!s.pendingStore || s.pendingStore[key] !== store) continue;
		const bucket = archived[store] || (archived[store] = { values: Object.create(null), stores: Object.create(null) });
		if (!webRevProof(bucket.rev)) bucket.rev = webRevProof(baseRev) ? baseRev : null;
		bucket.values[key] = s.pendingValues[key];
		bucket.stores[key] = store;
		const since = s.pendingRev && s.pendingRev[key];
		const rev = webRevProof(since) ? since : baseRev;
		if (webRevProof(rev)) (bucket.revs || (bucket.revs = Object.create(null)))[key] = rev;
		else if (bucket.revs) delete bucket.revs[key];
		webClearPendingDraft(key);
		delete s.writeSeq[key];
		if (s.confirmWriteSeq) delete s.confirmWriteSeq[key];
	}
};
const webSwitchPrefsScope = (instanceId, storeEpoch) => {
	const s = webPrefsShared;
	const prevStore = s.storeEpoch || "";
	if (prevStore !== storeEpoch) webArchivePrefsDrafts(prevStore);
	s.busySave = null;
	s.hostGen = (s.hostGen || 0) + 1;
	s.instanceId = instanceId;
	s.storeEpoch = storeEpoch;
	s.strict = false;
	s.rev = 0;
	s.lastSavedRev = 0;
	s.snapshotVersioned = false;
	s.lastSaved = null;
	s.lastSavedStore = "";
	s.autoPaused = true;
	s.revokeSeq += 1;
	s.conflict = true;
	s.holdUntil = Math.max(s.holdUntil, s.lastCallId);
};
const webEnterLegacyScope = () => {
	webSwitchPrefsScope("", "legacy@" + ((webPrefsShared.hostGen || 0) + 1));
};
const webSetNegotiated = (state) => {
	const s = webPrefsShared;
	if (state === "legacy" && s.negotiated !== "legacy") webEnterLegacyScope();
	s.negotiated = state;
	s.v2 = state === "v2";
	s.v2Known = state !== "unknown";
	s.strict = state === "v2";
};
const webPrefsAdoptIdentity = (instanceId, storeEpoch, genAtFetch) => {
	const s = webPrefsShared;
	if ((s.hostGen || 0) !== genAtFetch) return "stale";
	if (!instanceId || !storeEpoch || (instanceId === s.instanceId && storeEpoch === s.storeEpoch)) return "same";
	if (!s.instanceId && !s.storeEpoch) {
		/* 首次绑定也要使之前发出的无归属请求失效。 */
		s.hostGen = (s.hostGen || 0) + 1;
		s.instanceId = instanceId;
		s.storeEpoch = storeEpoch;
		return "initial";
	}
	webSwitchPrefsScope(instanceId, storeEpoch);
	return "switched";
};
/** 第三十三批：v2 专用 GET。只有明确的 404 才说明宿主还是旧版本；超时、网络错误、
 *  看不懂的响应都按读失败处理，不擅自降级（6.2sol 第三十三批复核 1）。 */
const webFetchPrefsV2 = async () => {
	const genAtFetch = webPrefsShared.hostGen || 0;
	let timer = 0;
	const ctrl = typeof AbortController === "function" ? new AbortController() : null;
	const deadline = new Promise((resolve) => {
		timer = window.setTimeout(() => {
			if (ctrl) {
				try {
					ctrl.abort();
				} catch {
					/* 忽略 */
				}
			}
			resolve(void 0);
		}, WEB_PREFS_V2_TIMEOUT_MS);
	});
	const run = (async () => {
		const r = await fetch(
			WEB_VOICE_API + "/voice-prefs-v2",
			ctrl ? { cache: "no-store", signal: ctrl.signal } : { cache: "no-store" }
		);
		if (!r.ok) {
			let text = "";
			if (r.status === 400) {
				try {
					text = typeof r.text === "function" ? await r.text() : "";
				} catch {
					text = "";
				}
			}
			if (webV2RouteAbsent(r.status, text)) return { fallback: true };
			return { failed: true };
		}
		let d;
		try {
			d = await r.json();
		} catch {
			return { badJson: true };
		}
		return { d };
	})().catch(() => ({ failed: true }));
	let out;
	try {
		out = await Promise.race([run, deadline]);
	} finally {
		if (timer) window.clearTimeout(timer);
	}
	const miss = (status) => ({
		status,
		prefs: null,
		rev: null,
		contract: false,
		versioned: false,
		/* 超时/网络/坏 JSON 没拿到 v2 回包：路由仍未确认，不能据此当成 v2（也不改 negotiated） */
		v2: false,
		genAtFetch
	});
	if (out === void 0) return { ...miss("read_error"), timedOut: true };
	if (!out || out.failed) return miss("read_error");
	if (out.badJson) return miss("parse_error");
	if (out.fallback) return { fallback: true, genAtFetch };
	const d = out.d;
	if (!d || typeof d !== "object" || Array.isArray(d)) return miss("parse_error");
	/* responseIdentity：服务端身份只作为结果交回调用方，由确认代次的调用方统一提交；
	 * 迟到的回包不许在这里改路由或身份（6.2sol 第三十五批复核 P2#4）。 */
	const hasRev = webRevProof(d.rev);
	const identity = {
		instanceId: typeof d.instanceId === "string" ? d.instanceId : "",
		storeEpoch: typeof d.storeEpoch === "string" ? d.storeEpoch : ""
	};
	const base = { prefs: null, rev: hasRev ? d.rev : null, contract: false, versioned: hasRev, v2: true, ...identity, genAtFetch };
	if (d.ok === false) {
		const status = d.status === "parse_error" ? "parse_error" : "read_error";
		return { status, ...base, identityFailure: d.status === "read_error" || d.status === "parse_error" };
	}
	if (d.status !== "ok" && d.status !== "missing") return { status: "read_error", ...base };
	/* 空库必须带 rev 0：更高版本说明文件不是真空，按读失败处理（6.2sol 第三十七批复核 Q3）。 */
	if (d.status === "missing" && d.rev !== 0) {
		/* 空库信封里的版本号不可信：不能让它抬高共享写入基准（6.2sol 第三十八批复核 P2-2）。 */
		return { status: "read_error", ...base, rev: null, versioned: false };
	}
	const raw = d.status === "ok" ? d.prefs : {};
	if (d.status === "ok" && (!raw || typeof raw !== "object" || Array.isArray(raw)))
		return { status: "parse_error", ...base };
	return {
		status: d.status,
		prefs: d.status === "ok" ? webNormalizePrefs(raw) : null,
		rev: hasRev ? d.rev : null,
		contract: true,
		versioned: hasRev,
		v2: true,
		...identity,
		genAtFetch
	};
};
const webCommitEmptyStore = () => {
	const s = webPrefsShared;
	s.lastSaved = null;
	s.lastSavedRev = 0;
	s.snapshotVersioned = false;
	s.rev = 0;
	s.lastSavedStore = s.storeEpoch || "";
};
const webPrefsNeedPause = (s) => !s.lastSaved || (s.lastSavedStore || "") !== (s.storeEpoch || "") ||
	(s.strict === true && s.snapshotVersioned === false) || s.rev > s.lastSavedRev;
/** 唯一的偏好快照提交边界。调用方在同一同步栈完成草稿确认和卡片更新后再通知订阅者。 */
const webCommitPrefsSnapshot = (res, { source = "load", isCurrent, confirmAtStart } = {}) => {
	const s = webPrefsShared;
	const gen = s.hostGen || 0;
	if (!res || res.hostChanged || (isCurrent && !isCurrent()) ||
		(Number.isFinite(res.genAtFetch) && res.genAtFetch !== gen) ||
		(res.hostBuildAtFetch !== undefined && res.hostBuildAtFetch !== (s.hostBuild || "")) ||
		(!res.v2 && !res.fallback && res.storeEpoch && s.storeEpoch && res.storeEpoch !== s.storeEpoch)) {
		return { retry: "scope" };
	}
	const saved = source === "save";
	const readId = res.readId || 0;
	const lateRead = readId > 0 && readId < (s.prefsAcceptedRead || 0);
	const hasIdentity = typeof res.instanceId === "string" && !!res.instanceId &&
		typeof res.storeEpoch === "string" && !!res.storeEpoch && !res.storeEpoch.startsWith("legacy");
	const rev = (!res.v2 || hasIdentity) && res.versioned !== false && webRevProof(res.rev) ? res.rev : null;
	const versioned = rev !== null;
	if (saved && (res.unknown || res.stale)) {
		const advanced = versioned && rev > s.rev;
		if (advanced) {
			s.rev = rev;
			s.autoPaused = webPrefsNeedPause(s);
		}
		return { advanced };
	}
	const hasPrefs = !!res.prefs && typeof res.prefs === "object" && !Array.isArray(res.prefs);
	const missing = !saved && res.status === "missing" && rev === 0;
	const identityChange = res.v2 && hasIdentity && (res.instanceId !== s.instanceId || res.storeEpoch !== s.storeEpoch);
	const legacyMove = res.legacyBuild && s.negotiated === "legacy" && res.legacyBuild !== s.legacyBuild;
	const validV2 = res.v2 && hasIdentity && (missing || (res.status === "ok" && hasPrefs && versioned));
	const verifiedV2 = validV2 || (res.v2 && hasIdentity && res.identityFailure === true);
	const hasSnapshot = saved ? hasPrefs : res.status === "ok" && hasPrefs &&
		(res.v2 ? validV2 : res.contract !== true || versioned);
	const confirmedDuringRead = (s.confirmSeq || 0) !== (confirmAtStart ?? res.confirmAtFetch ?? (s.confirmSeq || 0));
	if (lateRead && (identityChange || legacyMove || res.fallback)) return { retry: "scope" };
	if (!identityChange && !legacyMove && !res.fallback && versioned && rev < s.rev) return { retry: "version" };
	if (lateRead && (!hasSnapshot || !versioned)) return { prefs: s.lastSaved };
	if (source === "reread" && (!hasSnapshot || !versioned || identityChange || res.fallback)) return { ignored: true };
	if (res.fallback) webSetNegotiated("legacy");
	if (legacyMove) webEnterLegacyScope();
	if (res.legacyBuild && s.negotiated === "legacy") {
		s.legacyBuild = res.legacyBuild;
		s.hostProbeGen = s.hostGen || 0;
	}
	if (verifiedV2) {
		webPrefsAdoptIdentity(res.instanceId, res.storeEpoch, gen);
		webSetNegotiated("v2");
	}
	if (readId && (hasSnapshot || missing || verifiedV2 || res.fallback)) {
		s.prefsAcceptedRead = Math.max(s.prefsAcceptedRead || 0, readId);
	}
	const acceptSnapshot = hasSnapshot && (saved || (versioned && res.contract !== false) || !confirmedDuringRead);
	const readFailed = !saved && !missing && !hasSnapshot;
	const newerRevOnReadFail = readFailed && versioned && rev > s.rev && !identityChange;
	if (!saved) {
		s.readState = readFailed && (res.status === "ok" || res.status === "missing") ? "read_error" : res.status;
		s.readFailed = readFailed;
		if (!readFailed && !res.v2 && !res.fallback && s.negotiated !== "legacy") s.strict = res.contract === true;
	}
	if (missing) webCommitEmptyStore();
	if (!identityChange || verifiedV2) {
		if (versioned) s.rev = rev;
		if (acceptSnapshot) {
			s.lastSaved = saved ? webNormalizePrefs(res.prefs) : res.prefs;
			s.snapshotVersioned = versioned || !saved && res.versioned !== false && res.contract === undefined;
			s.lastSavedRev = versioned ? rev : (s.rev || 0);
			s.lastSavedStore = s.storeEpoch || "";
		}
	}
	s.autoPaused = (readFailed && s.autoPaused) || webPrefsNeedPause(s);
	return {
		accepted: acceptSnapshot || missing,
		newerRevOnReadFail,
		prefs: s.lastSaved || (hasSnapshot && !acceptSnapshot ? { ...WEB_VOICE_DEFAULT, enabled: false } : WEB_VOICE_DEFAULT)
	};
};
/** 恢复草稿只搬当前域同字段空出的条目。 */
const webRestoreArchivedDrafts = (store) => {
	const s = webPrefsShared;
	const key = store || s.storeEpoch || "";
	if (!key || key !== (s.storeEpoch || "")) return 0;
	const bucket = s.pendingArchived && s.pendingArchived[key];
	if (!bucket || !bucket.values) return 0;
	if (!s.pendingValues) s.pendingValues = Object.create(null);
	if (!s.pendingStore) s.pendingStore = Object.create(null);
	const revMap = s.pendingRev || (s.pendingRev = Object.create(null));
	const keepValues = Object.create(null);
	const keepStores = Object.create(null);
	const keepRevs = Object.create(null);
	let n = 0;
	for (const k in bucket.values) {
		/* 同字段已有活动草稿：旧值留在归档里，等那笔活动草稿落定后再恢复
		 * （6.2sol 第四十三批复核 P2#1：不能被整桶删除顺手带走）。 */
		if (s.pendingValues[k] !== undefined) {
			keepValues[k] = bucket.values[k];
			keepStores[k] = (bucket.stores && bucket.stores[k]) || key;
			if (bucket.revs && Number.isFinite(bucket.revs[k])) keepRevs[k] = bucket.revs[k];
			continue;
		}
		s.pendingValues[k] = bucket.values[k];
		s.pendingStore[k] = key;
		/* 恢复出来的字段记进恢复账本并占用一个写入序号：之后被重新编辑、确认或被换域清掉，
		 * 就不再算「仍有效的恢复项」（6.2sol 第四十五批复核 P2-4）。 */
		const rseq = ++s.seq;
		s.writeSeq[k] = rseq;
		(s.restoredSeq || (s.restoredSeq = Object.create(null)))[k] = rseq;
		if (bucket.revs && Number.isFinite(bucket.revs[k])) revMap[k] = bucket.revs[k];
		else if (Number.isFinite(bucket.rev)) revMap[k] = bucket.rev;
		n += 1;
	}
	if (n <= 0) return 0;
	/* 只删实际搬出的条目；被挡住的旧值连同它的基准版本留在原桶（同批复核 P2#1）。 */
	if (Object.keys(keepValues).length) {
		const kept = { values: keepValues, stores: keepStores };
		if (Object.keys(keepRevs).length) kept.revs = keepRevs;
		if (Number.isFinite(bucket.rev)) kept.rev = bucket.rev;
		s.pendingArchived[key] = kept;
	} else {
		delete s.pendingArchived[key];
	}
	s.restoreSeq = (s.restoreSeq || 0) + 1;
	webPrefsNotify();
	return n;
};
/** 当前存储域还有多少条归档草稿可恢复：设置面板与菜单据此决定是否露出恢复入口。 */
const webArchivedDraftCount = (store) => {
	const s = webPrefsShared;
	const key = store || s.storeEpoch || "";
	const bucket = key && s.pendingArchived && s.pendingArchived[key];
	if (!bucket || !bucket.values) return 0;
	/* 只数真正能搬出的条目：同字段已有活动草稿的旧值会被挡住，按钮不能虚报 1 却恢复 0 项
	 * （6.2sol 第四十五批复核 P2-4）。 */
	let n = 0;
	for (const k in bucket.values) {
		if (s.pendingValues && s.pendingValues[k] !== undefined) continue;
		n += 1;
	}
	return n;
};
/** 恢复账本里仍有效的字段：值仍在活动表、仍属当前存储域、且之后没被重新编辑。
 *  保存入口只提交这部分；普通未保存编辑继续留待确认（6.2sol 第四十五批复核 P2-4）。 */
const webRestoredPendingPatch = () => {
	const s = webPrefsShared;
	const out = {};
	const marks = s.restoredSeq;
	if (!marks || !s.pendingValues) return out;
	for (const k in marks) {
		if (s.pendingValues[k] === undefined) continue;
		if (s.pendingStore && s.pendingStore[k] !== (s.storeEpoch || "")) continue;
		if (s.writeSeq[k] !== marks[k]) continue;
		out[k] = s.pendingValues[k];
	}
	return out;
};
const webRestoredPendingCount = () => Object.keys(webRestoredPendingPatch()).length;
let webNegotiateInFlight = null;
const webNegotiatePrefs = (opts = {}) => {
	const s = webPrefsShared;
	if (!opts.force && s.negotiated !== "unknown" && !opts.commit) return Promise.resolve(s.negotiated);
	if (webNegotiateInFlight) return webNegotiateInFlight;
	webNegotiateInFlight = (async () => {
		try {
			const res = await webFetchPrefs(undefined, true);
			const out = webCommitPrefsSnapshot(res, { source: "background" });
			if (out.retry === "scope") return "stale";
			if (!out.retry) webPrefsNotify();
			return s.negotiated;
		} finally {
			webNegotiateInFlight = null;
		}
	})();
	return webNegotiateInFlight;
};
/** 只取数和解释协议，身份、版本和快照由同步提交入口一次处理。 */
const webFetchPrefs = async (isCurrent, probeV2 = false) => {
	const s = webPrefsShared;
	const genAtFetch = s.hostGen || 0;
	const storeAtFetch = s.storeEpoch || "";
	const legacyBuild = s.hostBuild || "";
	const readId = (s.prefsReadSeq || 0) + 1;
	s.prefsReadSeq = readId;
	const request = { genAtFetch, readId, confirmAtFetch: s.confirmSeq || 0, hostBuildAtFetch: legacyBuild };
	const current = () => (!isCurrent || isCurrent()) && genAtFetch === (s.hostGen || 0) &&
		storeAtFetch === (s.storeEpoch || "") && legacyBuild === (s.hostBuild || "");
	const old = { status: "host_changed", prefs: null, rev: null, contract: false, versioned: false, hostChanged: true };
	if (!current()) return old;
	const knownLegacy = !probeV2 && s.negotiated === "legacy" && (!legacyBuild || !s.legacyBuild || legacyBuild === s.legacyBuild);
	if (!knownLegacy) {
		const v2 = await webFetchPrefsV2();
		if (!current()) return old;
		if (!v2.fallback) return { ...v2, ...request };
		if (probeV2 && s.negotiated === "legacy") return old;
	}
	const legacy = await webFetchPrefsLegacy();
	if (!current()) return old;
	/* 旧快照没有身份，读完再验一次构建。核验失败的回包不能加入旧域或重开临时域。 */
	if (legacyBuild) {
		const confirmedBuild = await webHostIdentity();
		if (!current()) return old;
		if (confirmedBuild !== legacyBuild) return { ...old, legacyProofExpired: true };
	}
	return { ...legacy, ...request, legacyBuild, ...(knownLegacy ? { storeEpoch: storeAtFetch } : { fallback: true }) };
};
const webFetchPrefsLegacy = async () => {
	const ctrl = typeof AbortController === "function" ? new AbortController() : null;
	let timer;
	const deadline = new Promise((resolve) => {
		timer = window.setTimeout(() => {
			resolve({ status: "read_error" });
			ctrl?.abort();
		}, WEB_PREFS_V2_TIMEOUT_MS);
	});
	const read = (async () => {
		const r = await fetch(WEB_VOICE_API + "/voice-prefs?contract=2", { cache: "no-store", signal: ctrl?.signal });
		if (!r.ok) return { status: "read_error" };
		try {
			return { data: await r.json() };
		} catch {
			return { status: "parse_error" };
		}
	})().catch(() => ({ status: "read_error" }));
	let result;
	try {
		result = await Promise.race([read, deadline]);
	} finally {
		window.clearTimeout(timer);
	}
	if (result.status) return { status: result.status, prefs: null, rev: 0, contract: false, versioned: false };
	const d = result.data;
	/* 新宿主：{ ok, status, prefs, rev }；contract 只在完整、有效的 v2 回包上成立。
	 * 能力判定不在这里改共享状态：等装载验活之后再统一更新（6.2sol 第二十批复核 P2-4）。 */
	/* 失败回包没有 prefs 键（宿主只回 { ok:false, status, error }），所以 status 也要能单独认出包装 */
	if (d && typeof d === "object" && !Array.isArray(d) && (typeof d.status === "string" || "prefs" in d)) {
		/* 缺失/非法 rev 一律保留「没有版本证据」：不能补成 0 再拿去比较（6.2sol 第二十九批复核 1）。 */
		const hasRev = webRevProof(d.rev);
		const rev = hasRev ? d.rev : null;
		if (d.ok === false) return { status: d.status === "parse_error" ? "parse_error" : "read_error", prefs: null, rev, contract: false, versioned: hasRev };
		if (d.status === "read_error" || d.status === "parse_error") return { status: d.status, prefs: null, rev, contract: false, versioned: hasRev };
		if (d.status === "missing") return { status: "missing", prefs: null, rev, contract: true, versioned: hasRev };
		/* 认不出的状态一律按读失败：{ ok:true, status:"unexpected" } 不能当成读到了 */
		if (d.status !== "ok") return { status: "read_error", prefs: null, rev, contract: false, versioned: hasRev };
		const p = d.prefs;
		/* status:"ok" 但 prefs 不是对象：解析失败，也不能顺手把严格模式打开（同批复核 P2-4） */
		if (!p || typeof p !== "object" || Array.isArray(p)) return { status: "parse_error", prefs: null, rev, contract: false, versioned: hasRev };
		return { status: "ok", prefs: webNormalizePrefs(p), rev, contract: true, versioned: hasRev };
	}
	/* 旧宿主：裸对象。空 {} 分不清「首次配置」还是「读失败」，按未知处理（6.2sol 第十八批复核 P2-3） */
	/* 旧宿主没有拒绝迟到写入的能力：契约结论是 false，装载验活后据此撤销严格模式（同批复核 P2-3） */
	if (!d || typeof d !== "object" || Array.isArray(d)) return { status: "parse_error", prefs: null, rev: 0, contract: false, versioned: false };
	if (!Object.keys(d).length) return { status: "unknown", prefs: null, rev: 0, contract: false, versioned: false };
	/* 旧宿主没有版本：按「无版本的有效快照」接收，不能当成 rev:0 的新数据去和已知版本比较，
	 * 否则每次装载都被判过期并暂停（6.2sol 第二十二批复核 P2-4）。 */
	return { status: "ok", prefs: webNormalizePrefs(d), rev: 0, contract: false, versioned: false };
};
/** 宿主身份优先取激活时的入口指纹，兼容旧宿主返回的完整诊断。
 * 身份一变就不能再按「已协商 v2」放行截止（6.2sol 第三十一批复核 5）。 */
const webHostIdentity = async (timeoutMs) => {
	let timer = 0;
	const ctrl = typeof AbortController === "function" ? new AbortController() : null;
	const deadline = new Promise((resolve) => {
		timer = window.setTimeout(() => {
			resolve(null);
			ctrl?.abort();
		}, typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 1200);
	});
	const run = (async () => {
		const r = await fetch(WEB_VOICE_API + "/healthz?identity=1", { cache: "no-store", signal: ctrl?.signal });
		if (!r.ok) return null;
		const d = await r.json();
		return d && typeof d === "object" ? (d.activatedBuildSha256 || d.buildSha256 || null) : null;
	})().catch(() => null);
	try {
		return await Promise.race([run, deadline]);
	} catch {
		return null;
	} finally {
		if (timer) window.clearTimeout(timer);
	}
};
/** 在发送时领号。旧协议没有响应身份，必须等本轮有有效宿主证明才读。 */
const webProbePrefsHost = async (isCurrent, indexReady) => {
	const s = webPrefsShared;
	const acceptedAtStart = s.hostProbeAccepted || 0;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const gen = s.hostGen || 0;
		const id = (s.hostProbeSeq || 0) + 1;
		s.hostProbeSeq = id;
		const build = await webHostIdentity();
		// 同时发起两笔读取，索引成功且卡片仍在原轮次后，才允许修改共享身份。
		if (indexReady && !(await indexReady)) return false;
		if (!isCurrent()) return false;
		if (build && gen === (s.hostGen || 0) && id > (s.hostProbeAccepted || 0)) {
			s.hostBuild = build;
			s.hostProbeAccepted = id;
			s.hostProbeGen = gen;
		}
		if (s.negotiated !== "legacy" ||
			(s.hostProbeGen === (s.hostGen || 0) && (s.hostProbeAccepted || 0) > acceptedAtStart)) return true;
	}
	return false;
};
const webSavePrefs = async (patch, seq, baseRev, contractAtSend) => {
	/* 截止要连响应体一起包住（6.2sol 第十八批复核 P2-2）：fetch 在响应头到达时就结算，
	 * body 挂住时旧写法照样会把整条队列卡死。只有宿主确认支持拒绝迟到写入（strict）才启用截止放行：
	 * 旧宿主没有拒绝能力，用截止放行反而可能让晚到的旧写入盖掉新值（同批复核 P2-6）。 */
	/* 契约在发送这一刻钉住：途中一次读失败把共享 strict 降级，也不能改判这笔回包
	 * （6.2sol 第二十四批复核 P2-5）。 */
	const strict = contractAtSend === true;
	/* 路由只看协商结论；还没协商出来（unknown）时不拿未协商的旧路由写入，
	 * 先发起一次只读协商，草稿留给用户重试（6.2sol 第三十四批复核 P2#2、Q3/Q4）。 */
	const routeV2 = webPrefsShared.negotiated === "v2";
	/* 探测已经看到换宿主时，旧协议缺少服务端身份校验。先等新域快照，不能把旧域的编辑写过去。 */
	if (webPrefsShared.negotiated === "legacy" && webPrefsShared.hostBuild &&
		webPrefsShared.hostBuild !== webPrefsShared.legacyBuild) return { blocked: true };
	/* v2 写入必须带齐身份：空实例、空存储代次或与已确认存储域不符时一律不发 POST，
	 * 先重新协商，等可确认的 v2 身份。空库确认后 lastSavedStore 就是该域、rev 从 0
	 * 起，仍能正常写入（6.2sol 第四十二批复核 Q2）。 */
	const idStore = webPrefsShared.storeEpoch || "";
	const idInstance = webPrefsShared.instanceId || "";
	if (routeV2 && (!idStore || !idInstance || String(idStore).indexOf("legacy") === 0 || !webPrefsShared.lastSavedStore || webPrefsShared.lastSavedStore !== idStore)) {
		webNegotiatePrefs({ force: true, commit: true });
		return { hostChanged: true, rev: null };
	}
	if (webPrefsShared.negotiated === "unknown") {
		/* 未协商时的只读协商要顺带提交快照：否则重试仍带 baseRev 0
		 * （6.2sol 第三十七批复核 P2#3）。 */
		if (typeof webNegotiatePrefs === "function") webNegotiatePrefs({ force: false, commit: true });
		return { blocked: true };
	}
	let timer = 0;
	const deadline = strict ? new Promise((resolve) => {
		timer = window.setTimeout(() => resolve(null), WEB_PREFS_SAVE_TIMEOUT_MS);
	}) : null;
	/* 回包归属：这笔保存出发时的宿主代次。超时丢弃后迟到的回包不能再改协商状态（第三十六批复核 P2#4）。 */
	const genAtSend = webPrefsShared.hostGen || 0;
	const run = (async () => {
		const r = await fetch(WEB_VOICE_API + (routeV2 ? "/voice-prefs-v2" : "/voice-prefs"), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				...patch,
				/* 队列与地址栏都过不了管道侧（桌面 Helper 走 scheme，没有自定义头），所以放 body 里 */
				__prefsEpoch: webPrefsEpoch,
				__prefsSeq: seq || 0,
				/* 基准版本由调用方在入队时钉住：队列里排好的笔不借别页的版本（同批复核 P2-2） */
				__prefsBaseRev: Number.isFinite(baseRev) ? baseRev : (webPrefsShared.rev || 0),
				__prefsContract: 2,
				/* 第三十三批：v2 路由把写入绑到实例与存储代次；旧宿主忽略这两个字段 */
				__prefsInstance: webPrefsShared.instanceId || "",
				__prefsStoreEpoch: webPrefsShared.storeEpoch || ""
			})
		});
		/* 宿主换回了没有 v2 路由的旧版本（404，或已识别的旧宿主 400 文案）：协商降级，旧协议不承接这一笔；
		 * 普通 400/405 只算这次写失败（6.2sol 第三十五批复核 Q3）。 */
		if (routeV2 && !r.ok) {
			let text = "";
			try {
				text = typeof r.text === "function" ? await r.text() : "";
			} catch {
				text = "";
			}
			if (webV2RouteAbsent(r.status, text)) return { routeGone: true };
			if (strict && r.status === 503) {
				try {
					const body = JSON.parse(text);
					if (body?.ok === false && body.status === "busy") return { busy: true };
				} catch {}
			}
			return { ok: false };
		}
		if (!r.ok) return { ok: false };
		return { ok: true, d: await r.json() };
	})().catch(() => null);
	try {
		const res = deadline ? await Promise.race([run, deadline]) : await run;
		/* 超时或网络层失败：结果未知，调用方保留未确认字段 */
		if (!res) return null;
		// v2 路由消失、宿主换实例或换库，都只读重协商。迟到的旧回包不能降级当前宿主。
		const d = res.d;
		if (res.routeGone === true || (d?.ok === false && (d.instanceChanged === true || d.storeChanged === true))) {
			if ((webPrefsShared.hostGen || 0) === genAtSend) {
				webSetNegotiated("unknown");
				webNegotiatePrefs({ force: true, commit: true });
			}
			return { hostChanged: true, rev: webRevProof(d?.rev) ? d.rev : null };
		}
		if (res.busy) return (webPrefsShared.hostGen || 0) === genAtSend ? { busy: true } : null;
		if (!res.ok) return null;
		// HTTP 200 仍可能对应写盘失败，此时保留本地草稿。
		if (!d || d.ok === false) {
			if (d && d.stale === true) return { stale: true, rev: webRevProof(d.rev) ? d.rev : null };
			return null;
		}
		/* 版本必须是有效的非负整数；偏好体必须是对象（数组也不行）——任一不满足都不能算确认成功
		 * （6.2sol 第二十四批复核 P2-1：{ok:true,prefs:[],rev:1} 以前会清掉待确认标记）。 */
		const proofRev = webRevProof(d.rev) ? d.rev : null;
		const body = d.prefs && typeof d.prefs === "object" && !Array.isArray(d.prefs) ? webNormalizePrefs(d.prefs) : null;
		if (routeV2 && ((d.instanceId && d.instanceId !== idInstance) || (d.storeEpoch && d.storeEpoch !== idStore))) {
			return { hostChanged: true, rev: null };
		}
		/* v2：ok === true、非负整数版本、偏好对象三者齐全才算确认成功；缺一项按未知处理——
		 * 版本信号留给调用方抬高下限并触发一次重读，不确认字段、也不让队尾借共享版本推进。 */
		/* 不做身份回写：保存回包可能已被页内更新的探测取代，身份只由 GET 协商路径采纳（同批 P2#3）。 */
		if (strict) {
			if (d.ok !== true || proofRev === null || !body) return { unknown: true, prefs: body, rev: proofRev };
			return { prefs: body, rev: proofRev };
		}
		/* 旧宿主没有版本能力：只认偏好体，能接队就接（同批复核 P2-5）。 */
		if (!body) return null;
		return { prefs: body, rev: proofRev };
	} catch {
		return null;
	} finally {
		if (timer) window.clearTimeout(timer);
	}
};
/** 素材自检（宿主 /voice/health）：语音包、动作切片、表情包各有多少。 */
const webAssetsHealth = async () => {
	try {
		const r = await fetch(WEB_VOICE_API + "/voice/health", { cache: "no-store" });
		if (!r.ok) return null;
		return await r.json();
	} catch {
		return null;
	}
};
/** 语音包缺失时一键重下（宿主 /voice/repair，下载完才返回，可能要等一两分钟）。 */
const webAssetsRepair = async () => {
	try {
		const r = await fetch(WEB_VOICE_API + "/voice/repair", { method: "POST" });
		if (!r.ok) return null;
		return await r.json();
	} catch {
		return null;
	}
};
const webVoiceRepairLabel = (data) => {
	if (data?.voice?.error || typeof data?.voice?.ready !== "boolean") return "暂时无法检查语音包";
	if (!data.voice.ready) return "修复未完成，仍有语音缺失";
	return data.repaired ? "语音包已修好" : "语音包已齐全";
};
/** 把自检结果压成一行人话（lang 传面板语言，缺省中文）。 */
const webAssetsText = (d, lang) => {
	if (!d) return webTr("读取失败", lang);
	const parts = [];
	const voice = d.voice;
	if (voice?.error) parts.push(webTr("暂时无法检查语音包", lang));
	else if (voice?.languages) {
		for (const [key, label] of [["zh", "中文配音"], ["ja", "日语配音"], ["en", "英语配音"]]) {
			const group = voice.languages[key];
			if (!group) continue;
			const count = webTr(label, lang) + " " + group.present + "/" + group.expected;
			const titles = group.missing.map((title) => webTr(title, lang));
			const more = group.expected - group.present > titles.length ? "…" : "";
			parts.push(titles.length ? count + " (" + webTr("缺少", lang) + " " + titles.join(", ") + more + ")" : count);
		}
	}
	else if (voice?.ready) parts.push(webFmt("语音 {n} 句", voice.zh, lang));
	else if (Number.isFinite(voice?.expected)) parts.push(webFmt("缺少 {n} 条音轨", voice.expected - voice.files, lang));
	else parts.push(webFmt("语音缺失（{n} 句）", voice?.zh ?? 0, lang));
	if (d.webm) parts.push(webFmt("动作 {n} 段", d.webm.count, lang));
	if (d.memes) parts.push(webFmt("表情 {n} 张", d.memes.count, lang));
	return parts.join(" · ");
};
/** 网页端音量 / 静音：和桌面同一套键名，存在 localStorage。 */
const WEB_VOLUME_KEY = "columbina-voice-volume-v1";
const readWebVolume = () => {
	try {
		const raw = window.localStorage.getItem(WEB_VOLUME_KEY);
		if (!raw) return { volume: 0.9, muted: false };
		const p = JSON.parse(raw);
		return {
			volume: typeof p.volume === "number" && isFinite(p.volume) ? Math.min(1, Math.max(0, p.volume)) : 0.9,
			muted: p.muted === true
		};
	} catch {
		return { volume: 0.9, muted: false };
	}
};
const saveWebVolume = (next) => {
	try {
		window.localStorage.setItem(WEB_VOLUME_KEY, JSON.stringify(next));
	} catch {}
};
const webEffectiveVolume = () => {
	const p = readWebVolume();
	return p.muted ? 0 : p.volume;
};
/** menu 表：短标签 → lineList 下标 */
const webMenuMap = (index) => {
	const map = new Map();
	for (const group of (index && index.menu) || []) {
		const arr = group[1] || [];
		for (const pair of arr) map.set(String(pair[0]), pair[1]);
	}
	return map;
};
const webLineText = (line, lang) => {
	if (!line || !line.t) return "";
	return line.t[lang] || line.t.zh || "";
};
const webLineFile = (line, lang) => {
	if (!line || !line.f) return "";
	return line.f[lang] || line.f.zh || "";
};

/* 避重用的稳定键：同一句在 zh/ja/en 目录下 basename 相同，取 basename；
 * 索引重载（换形象 / 改显示模式）后对象身份会变，历史里存键才不会失效 */
const webLineKey = (line) => {
	if (!line) return "";
	const f = line.f || {};
	const file = f.zh || f.ja || f.en || "";
	if (file) return "n:" + String(file).split("/").pop();
	if (line.i != null) return "i:" + String(line.i);
	return "t:" + webLineText(line, "zh");
};
const webPickLine = (index, prefs, scene, label, exclude) => {
	const lines = (index && index.lines) || [];
	const map = webMenuMap(index);
	const labels = label ? [label] : WEB_SCENE_POOLS[scene] || WEB_SCENE_POOLS.musing;
	const allowed = (i) => (Array.isArray(prefs.lines) ? prefs.lines.includes(i) : true);
	const preferred = [];
	const rest = [];
	for (let i = 0; i < lines.length; i += 1) {
		if (!allowed(i)) continue;
		const ln = lines[i];
		const hit = labels.some((name) => {
			const idx = map.get(name);
			return idx === i || (typeof ln.label === "string" && ln.label.indexOf(name) === 0);
		});
		(hit ? preferred : rest).push(ln);
	}
	/* 勾成「一句都不念」时保持安静，不要偷偷回落到全量 */
	if (!preferred.length && !rest.length) return null;
	const pool = preferred.length ? preferred : rest;
	const withFile = pool.filter((ln) => webLineFile(ln, prefs.voiceLang));
	const finalPool = withFile.length ? withFile : pool;
	if (!finalPool.length) return null;
	/* 尽量不重样：池子够大时排除最近说过的几句，池子小就退回全量 */
	const fresh = exclude && exclude.length ? finalPool.filter((ln) => {
		/* 历史里存的是稳定键；旧会话里可能还留着台词对象，两种都认 */
		return exclude.indexOf(webLineKey(ln)) < 0 && exclude.indexOf(ln) < 0;
	}) : finalPool;
	const picked = fresh.length ? fresh : finalPool;
	return picked[Math.floor(Math.random() * picked.length)];
};
const webWeatherSummary = (w, lang) => {
	const word = (WEB_KIND_WORDS[w.kind] || WEB_KIND_WORDS.clear)[lang] || WEB_KIND_WORDS.clear.zh;
	if (lang === "ja") return "今日は" + word + "、" + w.temp + "℃（" + w.tmin + "〜" + w.tmax + "℃） · " + w.city;
	if (lang === "en") return "Today " + word + ", " + w.temp + "℃ (" + w.tmin + "–" + w.tmax + "℃) · " + w.city;
	return "今天" + word + "，" + w.temp + "℃，" + w.tmin + "~" + w.tmax + "℃ · " + w.city;
};
const webKindOf = (code) => {
	if (code === 0) return "clear";
	if (code <= 2) return "partly";
	if (code === 3) return "overcast";
	if (code === 45 || code === 48) return "fog";
	if (code >= 51 && code <= 57) return "drizzle";
	if (code >= 61 && code <= 67) return "rain";
	if (code >= 71 && code <= 77 || code === 85 || code === 86) return "snow";
	if (code >= 80 && code <= 82) return "shower";
	if (code >= 95) return "thunder";
	return "clear";
};
const WEB_GEO_KEY = "columbina-voice-geo-web-v1";
/* 定位代次（谁有权写缓存）与展示代次（谁有权说出口）分开领号：
 * 桌面端是 geoGen / weatherDisplayGen 两个号，网页这边同构，慢回包回来自动作废。
 * 两个号都严格比号：普通请求也会在入口钉住「出发时的定位号」，不再有 undefined 通行。 */
let webGeoGen = 0;
let webWeatherShowGen = 0;
/* 强制定位在途时挂这里；普通请求撞上就先排队等它落定，再读缓存（复核第 1 条第 2 种顺序） */
let webGeoFlight = null;
/* 强制定位「坐标已落地」的信号：普通请求只等坐标，不等那第一份预报（第六批复核 1） */
let webGeoWait = null;
/* 换代时用它把还在等坐标的普通请求立刻放行（唤醒后验号自然作废），不必挂到旧 IP 回包（6.2sol 第十一批复核 1） */
let webGeoWaitRelease = null;
/* 同代普通请求共用的在途 IP 定位：空缓存连点两次天气，只该问一次定位（第六批复核 1） */
let webIpFlight = null;
/* 本页面会话里最后成功拿到、且仍在六小时内的坐标：写盘失败、或随后一次定位失败，普通请求都还按它取数。
 * 新的一次定位只翻代次，不动这份坐标；等新 IP 真的成功再替换（6.2sol 第十批复核第 1 条）。 */
let webGeoSession = null;
const bumpWebGeoGen = () => {
	/* 只翻号，不丢上一次已成功的坐标——这次定位若失败，普通请求还得靠它，不能退回磁盘上的旧城 */
	/* 换代时先唤醒还在等坐标的普通请求，它们醒来验号就作废了，不用等旧 IP 回包（6.2sol 第十一批复核 1） */
	if (webGeoWaitRelease) {
		webGeoWaitRelease(null);
		webGeoWaitRelease = null;
	}
	webGeoWait = null;
	return ++webGeoGen;
};
const bumpWebWeatherShow = () => ++webWeatherShowGen;
const ownsWebGeo = (gen) => gen != null && gen === webGeoGen;
const ownsWebWeatherShow = (gen) => gen != null && gen === webWeatherShowGen;
const WEB_GEO_TTL_MS = 6 * 3600 * 1000;
/* 磁盘与会话共用同一条有效期：从 IP 定位成功那刻起算，预报成功或补译城市名都不续期（6.2sol 第八批复核 3） */
const webGeoFresh = (o) => !!o && Date.now() - (Number(o.at) || 0) <= WEB_GEO_TTL_MS;
const readWebGeo = () => {
	try {
		const o = JSON.parse(localStorage.getItem(WEB_GEO_KEY) || "null");
		if (!o || typeof o.lat !== "number" || typeof o.lon !== "number") return null;
		if (!webGeoFresh(o)) return null;
		return o;
	} catch {
		return null;
	}
};
const saveWebGeo = (o) => {
	try {
		localStorage.setItem(WEB_GEO_KEY, JSON.stringify(o));
	} catch {}
};
/** 中文界面里「Guangzhou」不好看：再问一次地名库拿中文名（桌面 localizeCity 的网页版） */
const webLocalizeCity = async (geo, subLang, gen) => {
	if (!geo || !geo.city || geo.cityZh) return geo;
	if (subLang !== "zh" || geo.countryCode !== "CN") return geo;
	try {
		const u = "https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(geo.city) + "&count=1&language=zh&format=json";
		const d = await (await fetch(u, { cache: "no-store" })).json();
		const hit = d && Array.isArray(d.results) ? d.results[0] : null;
		/* 写回前确认：这份坐标仍是页面当前接受的那一份。
		 * 否则「六小时截止前开始的旧城市反查」会在新定位写盘后晚到，把有效缓存盖成过期城市
		 * （6.2sol 第九批复核 3：A 广州反查跨过截止、B 上海已写盘、A 最后回来）。 */
		if (hit && hit.name && ownsWebGeo(gen) && webGeoSession && webGeoSession.geo === geo && webGeoFresh(geo)) {
			geo.cityZh = String(hit.name);
			saveWebGeo(geo);
		}
	} catch {}
	return geo;
};
const webFetchWeather = async (subLang = "zh", force = false, gen, opts) => {
	/* force：用户在菜单里点「重新定位」，六小时缓存也要让路，直接问一次 IP */
	/* 谁有权写盘：入口就把号钉死——必须在等定位之前钉，否则醒来会借到等待期间新领的号 */
	const myGen = gen == null ? webGeoGen : gen;
	/* 普通请求撞上正在进行的强制定位：只等「坐标落地」那一刻，不等第一份预报。
	 * 等整轮的话，上海坐标早就写盘了，用户再点一次天气还得陪它把预报走完、再发一份同坐标的预报。
	 * 醒来先验号：等待期间被新定位顶掉，这次请求整次作废，不转借新号（Astra 第五批复核第 1 条）。 */
	/* 跟随这次定位：醒来后直接沿用定位拿到的坐标，写盘失败也不退回读旧缓存（Astra 第二轮复核 1） */
	let handedGeo = null;
	if (!force && webGeoWait) {
		try {
			handedGeo = await webGeoWait;
		} catch {}
		/* 醒来先验号：等待期间被新定位顶掉，这次请求整次作废，不转借新号 */
		if (!ownsWebGeo(myGen)) return null;
		/* 交接的坐标也吃同一条有效期：等得太久才被放行，这份坐标已经过期，不能拿它发预报（6.2sol 第十一批复核 1） */
		if (handedGeo && !webGeoFresh(handedGeo)) handedGeo = null;
	}
	const run = async (onCoords, handed) => {
		/* 页面会话里的最新有效坐标优先：写盘失败、或随后一次定位失败，下一次点天气都还按它取数。
		 * 会话里的坐标和磁盘吃同一条 at 有效期，六小时一到就跟缓存一起作废。
		 * 强制定位（force）始终重新问 IP，不拿会话坐标顶替（6.2sol 第十批复核第 1 条）。 */
		let geo = handed
			|| (force ? null : (webGeoSession && webGeoFresh({ at: webGeoSession.at }) ? webGeoSession.geo : null) || readWebGeo());
		if (!geo) {
			/* 同代普通请求共用一次在途 IP 定位：空缓存下连点两次天气，只该问一次 IP（第六批复核 1）。 */
			const shared = !force && webIpFlight && webIpFlight.gen === myGen ? webIpFlight.task : null;
			const task = shared || (async () => {
				const g = await (await fetch("https://ipwho.is/?fields=success,city,region,country_code,latitude,longitude", { cache: "no-store" })).json();
				if (!g || g.success === false || typeof g.latitude !== "number") throw new Error("geo failed");
				/* 等 IP 回包的这段时间里号已经翻页（又点了重新定位）：这次结果作废，别再写回缓存 */
				if (!ownsWebGeo(myGen)) return null;
				const next = {
					city: String(g.city || g.region || ""),
					countryCode: String(g.country_code || ""),
					lat: Number(g.latitude),
					lon: Number(g.longitude),
					at: Date.now()
				};
				saveWebGeo(next);
				return next;
			})();
			if (!shared) webIpFlight = { gen: myGen, task };
			try {
				geo = await task;
			} finally {
				if (webIpFlight && webIpFlight.task === task) webIpFlight = null;
			}
			if (!geo) return null;
		}
		/* 记进页面会话：即使随后写盘失败、或下一次定位失败，本页后续请求也不必退回旧缓存。
		 * at 必须沿用坐标自己的时间（IP 回包那一刻），不能每次命中都写成 now——否则旧坐标会被无限续期，
		 * 磁盘过期了还在发预报（6.2sol 第十一批复核 1）。 */
		webGeoSession = { at: (geo && Number(geo.at)) || Date.now(), geo };
		/* 坐标已经拿到（缓存或刚问回来）：放行还在等「定位落地」的普通请求 */
		if (typeof onCoords === "function") onCoords(geo);
		await webLocalizeCity(geo, subLang, myGen);
		/* 只定位模式：「重新定位」拿到坐标与城市名就完成，预报交给「今天的天气」（6.2sol 第七批复核第 1 条） */
		if (opts && opts.locateOnly) return { kind: "located", city: geo.cityZh || geo.city || "", geo };
		const q = "https://api.open-meteo.com/v1/forecast?latitude=" + geo.lat + "&longitude=" + geo.lon +
			"&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1";
		let d;
		try {
			d = await (await fetch(q, { cache: "no-store" })).json();
		} catch (err) {
			/* 定位已成功、只是预报取不到：把城市带出去，界面才能说「已定位到上海，暂时取不到天气预报」 */
			err.locatedCity = geo.cityZh || geo.city || "";
			throw err;
		}
		const cur = d && d.current;
		const daily = d && d.daily;
		if (!cur || !daily) {
			const err = new Error("weather failed");
			err.locatedCity = geo.cityZh || geo.city || "";
			throw err;
		}
		/* 天气回来了但号已经翻页：保留已落盘的城市、丢弃这次预报（不回滚，回滚可能盖掉更新的写入） */
		if (!ownsWebGeo(myGen)) return null;
		return {
			kind: webKindOf(cur.weather_code),
			temp: Math.round(cur.temperature_2m),
			tmin: Math.round(daily.temperature_2m_min[0]),
			tmax: Math.round(daily.temperature_2m_max[0]),
			city: geo.cityZh || geo.city || ""
		};
	};
	if (!force) return run(null, handedGeo);
	/* 强制定位：一拿到坐标就 resolve，让排队的普通请求先走，不必陪这轮预报 */
	let markCoords = () => {};
	const coords = new Promise((resolve) => {
		markCoords = (g) => {
			/* 坐标已交付：等待槽当时就清掉，后来的普通请求统一走会话有效期检查（6.2sol 第十一批复核 1） */
			if (webGeoWait === coords) webGeoWait = null;
			if (webGeoWaitRelease === markCoords) webGeoWaitRelease = null;
			resolve(g || null);
		};
	});
	const task = run(markCoords);
	webGeoFlight = task;
	webGeoWait = coords;
	webGeoWaitRelease = markCoords;
	try {
		return await task;
	} finally {
		markCoords();
		if (webGeoWait === coords) webGeoWait = null;
		if (webGeoWaitRelease === markCoords) webGeoWaitRelease = null;
		if (webGeoFlight === task) webGeoFlight = null;
	}
};

	/** 余额气泡（哑组件：数据与显隐由 PetCard 传入；展开态的两个 hook 由这里注入） */
	const BalanceBubble = makeBalanceBubble({
		h,
		useState,
		useEffect
	});
	/** 碎碎念气泡（哑组件：文本与显隐由 PetCard 传入） */
	const WhisperBubble = makeWhisperBubble({ h });
	/** 单个宠物实例（配置由容器 PetMulti 传入；碎碎念轮询/触发/气泡完全自理） */
	/* ---------- 网页模式设置面板 ----------
 * 桌面版的面板活在桌宠窗口里（overlay.js）；网页版直接铺在页面上。
 * 内容与桌面面板对齐：碎碎念 / 语言 / 模型大小 / 形象 / 原声台词 / 天气。 */
//#region pet/settings
// 桌面和网页共用视觉样式和跳转目标，各自保留偏好存取与事件绑定。
const settingsLinks = [
	["voice", "声音"], ["lang", "语言"], ["scale", "外观"],
	["assets", "素材"], ["lines", "台词"], ["weather", "天气"]
];

function jumpToSetting(body, section) {
	const hit = body.querySelector('[data-wsec="' + section + '"]') || body.querySelector('[data-sec="' + section + '"]');
	if (hit) body.scrollTop = Math.max(0, hit.parentElement.offsetTop - 10);
}

const settingsCss = () => `
${petPanelColors(".cv-settings .cv-card")}
.cv-settings{display:flex;align-items:center;justify-content:center;position:fixed;inset:0;z-index:2147483000;pointer-events:none;
	font:13px/1.5 "Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;letter-spacing:normal;text-align:left}
.cv-settings.cv-web{pointer-events:auto;background:rgba(12,21,48,.42)}
.cv-settings *{box-sizing:border-box}
.cv-settings .cv-card{color:var(--ink);pointer-events:auto;position:absolute;display:flex;flex-direction:column;isolation:isolate;
	width:min(448px,calc(100vw - 24px));max-height:min(672px,calc(100vh - 32px));overflow:hidden;
	border:1px solid var(--edge);border-radius:21px;background:var(--canvas);box-shadow:0 18px 54px #101d4636;container-type:inline-size}
.cv-settings .cv-head{display:flex;align-items:center;gap:10px;position:relative;overflow:hidden;flex:none;padding:14px 17px;
	user-select:none;touch-action:none;cursor:move;background:radial-gradient(ellipse at 80% 0%,#7071bd,transparent 65%),linear-gradient(115deg,#1b2b58,#435aa1);color:white}
.cv-settings .cv-head:before{content:"";position:absolute;right:37px;top:-6px;width:139px;height:62px;
	border:1px solid #e0e6ff4a;border-radius:50%;transform:rotate(-28deg);pointer-events:none}
.cv-settings .cv-theme{margin-left:auto;flex:none;padding:4px;z-index:1;color:#fff2c2;line-height:0}
.cv-settings .cv-theme:hover{background:#ffffff24;color:#fff}
.cv-settings .cv-theme svg{width:30px;height:30px;stroke-width:1.5}
.cv-settings .cv-card:not([data-night]) .cv-theme svg{fill:currentColor}
.cv-settings .cv-head:focus-within button:focus-visible{outline-color:#fff2c2}
.cv-settings .cv-title{font-size:17px;font-weight:700;letter-spacing:.02em;z-index:1}
.cv-settings .cv-sub{display:block;font-size:11px;font-style:normal;font-weight:400;letter-spacing:normal;color:#e2e7ff}
.cv-settings button,.cv-settings input{margin:0;font:inherit;letter-spacing:normal;line-height:1.4;accent-color:var(--select)}
.cv-settings button{border:0;border-radius:8px;padding:5px 9px;cursor:pointer;color:var(--link);font-size:12px;font-weight:600;background:transparent}
.cv-settings button:hover{background:var(--hover);color:var(--link)}
.cv-settings button:disabled,.cv-settings .cv-card input:disabled{opacity:.55;cursor:default}
.cv-settings :is(input,button):focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.cv-settings .cv-x{height:30px;width:30px;flex:none;padding:0;color:#fff;font-size:21px;line-height:1;font-weight:400;margin-left:12px;background:#ffffff14}
.cv-settings .cv-x:hover{background:#ffffff38;color:white}
.cv-settings .cv-nav{display:flex;align-items:center;justify-content:space-between;gap:2px;flex:none;padding:5px 10px;background:var(--paper);border-bottom:1px solid var(--edge)}
.cv-settings .cv-nav button{flex:auto;padding:6px 4px;color:var(--muted)}
.cv-settings .cv-body{position:relative;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;
	scrollbar-color:var(--thumb) transparent;padding:12px 14px;overflow-wrap:anywhere;line-height:1.5}
.cv-settings .cv-block{display:block;padding:10px 14px;background:var(--paper);border-radius:15px;border:1px solid var(--edge)}
.cv-settings .cv-block+.cv-block{margin-top:10px}
.cv-settings .cv-sec{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700;color:var(--ink);margin:0 0 5px}
.cv-settings .cv-sec:before{content:"";width:4px;height:14px;background:#6379d7;border-radius:4px}
.cv-settings .cv-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;min-height:34px}
.cv-settings .cv-row>span:first-child{min-width:3em}
.cv-settings .cv-row>.cv-chips{justify-content:flex-end}
.cv-settings .cv-chips,.cv-settings .cv-actions{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.cv-settings .cv-chip{border:1px solid var(--edge);background:var(--field);color:var(--muted);font-weight:500}
.cv-settings .cv-chip.on{background:var(--select);border-color:var(--select);color:#fff;font-weight:600}
.cv-settings .cv-mini{padding:5px 7px;flex:none}
.cv-settings .cv-switch{flex:none;width:38px;height:22px;padding:0;border-radius:99px;background:var(--off);
	position:relative;color:transparent;font-size:0;transition:background .15s}
.cv-settings .cv-switch:hover{background:#8c9cbf;color:transparent}
.cv-settings .cv-switch.on{background:var(--select)}
.cv-settings .cv-switch:before{content:"";display:block;position:absolute;left:3px;top:3px;width:16px;height:16px;
	border-radius:50%;background:#fff;box-shadow:0 1px 4px #20325d40;transition:transform .15s}
.cv-settings .cv-switch.on:before{transform:translateX(16px)}
.cv-settings input[type=range]{flex:1;min-width:32px;max-width:64%;height:18px;cursor:pointer;padding:0}
.cv-settings .cv-val,.cv-settings .cv-row>input[type=range]+span{color:var(--muted);font-variant-numeric:tabular-nums;text-align:right;font-size:12px}
.cv-settings .cv-row>input[type=range]+span{min-width:48px;font-weight:600}
.cv-settings .cv-search,.cv-settings .cv-time{background:var(--field);color:var(--ink);font-size:12px;border-radius:8px;border:1px solid var(--edge);
	padding:6px 8px;min-width:0}
.cv-settings .cv-card[data-night] input{accent-color:#a2b6ff}
.cv-settings .cv-scale{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:4px}
.cv-settings .cv-scale button{padding-inline:1px;font-variant-numeric:tabular-nums}
@container (max-width:410px){.cv-settings .cv-scale{grid-template-columns:repeat(4,minmax(0,1fr))}}
.cv-settings .cv-time{width:104px;height:31px}
.cv-settings .cv-search{width:100%;flex:1}
.cv-settings .cv-search::placeholder{color:var(--muted)}
.cv-settings .cv-hint,.cv-settings .cv-empty{font-size:11.5px;color:var(--muted)}
.cv-settings .cv-lines{margin:5px 0 1px;padding:4px 6px;max-height:246px;overflow:auto;border:1px solid var(--edge);border-radius:11px;
	scrollbar-width:thin;scrollbar-color:var(--thumb) transparent}
.cv-settings .cv-lines .cv-row{padding:0}
.cv-settings .cv-lines .cv-row:hover,.cv-settings .cv-lines>.cv-line:hover{background:var(--hover);border-radius:7px}
.cv-settings .cv-grp{font-size:11.5px;font-weight:600;padding:5px;color:var(--muted)}
.cv-settings .cv-line{display:flex;gap:9px;align-items:center;flex:1;cursor:pointer;margin:0;padding:6px 5px;font-size:12px;color:var(--ink)}
.cv-settings .cv-line input{flex:none;cursor:pointer;width:14px;height:14px}
.cv-settings .cv-foot{padding:9px 17px;color:var(--muted);font-size:11.5px;background:var(--paper);border-top:1px solid var(--edge);overflow:auto;max-height:26vh;flex:none}
.cv-settings .cv-foot button{margin-left:6px}
@container (max-width:380px){
	.cv-settings .cv-body{padding:10px 8px}
	.cv-settings .cv-block{padding:9px 10px}
	.cv-settings .cv-nav{padding:4px;flex-wrap:wrap}
	.cv-settings .cv-nav button{font-size:11px}
	.cv-settings .cv-chip{padding:5px 7px}
	.cv-settings .cv-row{flex-wrap:wrap;gap:5px}
	.cv-settings .cv-row>.cv-chips{justify-content:flex-start}
	.cv-settings .cv-time{padding:5px 3px;width:94px}
	.cv-settings .cv-head{padding:10px;gap:5px}
	.cv-settings .cv-theme svg{width:23px;height:23px}
	.cv-settings .cv-x{margin-left:0}
}
@media(prefers-reduced-motion:reduce){.cv-settings .cv-switch,.cv-settings .cv-switch:before{transition:none}}
@media(max-height:380px){
	.cv-settings .cv-sub{display:none}
	.cv-settings .cv-head{padding:5px 12px}
	.cv-settings .cv-x{margin-left:2px}
}
`;
//#endregion
function makeWebSettingsPanel(rt) {
	const { useState, useRef, useEffect } = rt;
	const hj = rt.h;
	/* jsx-runtime 的 jsx(type, props, key) 第三个参数是 key，不是 children。
	* 面板里沿用 h(type, props, children) 的写法，这里统一包一层，避免子树被吞。 */
	const h = (type, props, child) => child === void 0 ? hj(type, props) : hj(type, Object.assign({}, props, { children: child }));
	return function WebSettingsPanel({ open, onClose, index, prefs, patch, onWeather, onRelocate, city, onIdleChange, section, getVoiceEnabled, onRereadVoice, onToggleVoice, onSaveRestored, onPreviewLine, onRetryBusy }) {
	const [, forceTick] = useState(0);
	/* 开关当前值每次渲染现读：通知重渲染时不能拿父卡上一轮的布尔快照（6.2sol 第三十批复核 2）。 */
	const voiceNow = getVoiceEnabled();
	const locked = voiceNow == null;
	const busySave = onRetryBusy ? webGetBusySave() : null;
	/* 保存状态在页面级：卡片重建不影响它，这里订阅变化刷新页脚（6.2sol 第十七批复核 P2） */
	useEffect(() => {
		const fn = () => forceTick((v) => v + 1);
		webPrefsListeners.add(fn);
		return () => {
			webPrefsListeners.delete(fn);
		};
	}, []);
	const [assets, setAssets] = useState(null);
	const [assetsBusy, setAssetsBusy] = useState(false);
	const [assetsNote, setAssetsNote] = useState("");
	const [draftNote, setDraftNote] = useState("");
	const [idleQ, setIdleQ] = useState("");
	const [lineQ, setLineQ] = useState("");
	const lineSearchRef = useRef(null);
	const cardRef = useRef(null);
	const bodyRef = useRef(null);
	useEffect(() => {
		const card = cardRef.current;
		if (open && card) return bindPanelDrag(card, card.querySelector(".cv-head"));
	}, [open]);
	useEffect(() => {
		if (!open) return;
		const onKey = (e) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose]);
	/* 菜单点名某一段（音量/夜间勿扰/待机动作…）时才滚过去；平时重渲染不动滚动位置。 */
	useEffect(() => {
		if (!open || !section) return;
		const body = bodyRef.current;
		if (!body) return;
		const timer = setTimeout(() => {
			jumpToSetting(body, section);
		}, 0);
		return () => clearTimeout(timer);
	}, [open, section]);
	if (!open) return null;
	/* 面板语言：空串=跟随菜单。面板里所有文案都用它翻译，与菜单语言解耦。 */
	const plang = prefs.panelLang || prefs.menuLang;
	const bump = () => forceTick((v) => v + 1);
	const apply = (next) => {
		if (locked) return;
		patch(next);
		bump();
	};
	const volNow = readWebVolume();
	const quietNow = readWebQuiet();
	const langChip = (field, value, name) => h("button", {
		disabled: locked, key: field + value,
		type: "button",
		className: prefs[field] === value ? "cv-chip on" : "cv-chip",
		onClick: () => apply({ [field]: value }),
		children: name
	});
	const langRow = (label, field) => h("div", { className: "cv-row" }, [
		h("span", { children: webTr(label, plang) }),
		h("div", { className: "cv-chips" }, [
			langChip(field, "zh", "中文"),
			langChip(field, "ja", "日本語"),
			langChip(field, "en", "English")
		])
	]);
	const lines = (index && index.lines) || [];
	const skins = (index && index.skins) || [];
	const skinNow = skins.find((s) => s.id === (prefs.skin || "official")) || skins[0] || null;
	const idleAllNames = skinNow ? webAllIdleOf(skinNow) : [];
	const idleOn = skinNow ? webIdlePoolOf(skinNow) : [];
	const idleMode = readWebIdle().mode || "curated";
	const idleQuery = String(idleQ || "").trim().toLowerCase();
	const idleShown = idleAllNames.filter((n) => !idleQuery || webStripAnim(n, skinNow).toLowerCase().indexOf(idleQuery) >= 0 || String(n).toLowerCase().indexOf(idleQuery) >= 0);
	const setIdleMode = (mode) => {
		const st = readWebIdle();
		saveWebIdle(Object.assign({}, st, { mode: mode }));
		if (onIdleChange) onIdleChange();
		bump();
	};
	const toggleIdle = (name) => {
		const st = readWebIdle();
		const picks = Object.assign({}, st.picks || {});
		const key = skinNow ? skinNow.id : "official";
		const cur = picks[key] && picks[key].length ? picks[key].slice() : idleOn.slice();
		const at = cur.indexOf(name);
		if (at >= 0) cur.splice(at, 1);
		else cur.push(name);
		picks[key] = cur;
		saveWebIdle({ mode: "custom", picks: picks });
		if (onIdleChange) onIdleChange();
		bump();
	};
	const setIdleAll = (on) => {
		const st = readWebIdle();
		const picks = Object.assign({}, st.picks || {});
		picks[skinNow ? skinNow.id : "official"] = on ? idleAllNames.slice() : [];
		saveWebIdle({ mode: "custom", picks: picks });
		if (onIdleChange) onIdleChange();
		bump();
	};
	const lineQuery = lineQ.trim().toLowerCase();
	// 排序和筛选只影响展示，勾选和试听继续使用源索引。
	const shownLines = lines.flatMap((line, i) => {
		const title = line.label || ("#" + i);
		const translated = webTr(String(title), plang);
		const text = line.t?.[prefs.subLang] || line.t?.zh || "";
		const localized = plang !== "zh" && translated === title ? (line.t?.[plang] || line.t?.zh || "") : "";
		if (lineQuery && !translated.toLowerCase().includes(lineQuery) && !localized.toLowerCase().includes(lineQuery) &&
			!text.toLowerCase().includes(lineQuery)) return [];
		const shown = localized ? (localized.length > 22 ? localized.slice(0, 22) + "…" : localized) : translated;
		return [{ i, shown, text, order: Number.isFinite(line.panelOrder) ? line.panelOrder : i }];
	});
	shownLines.sort((a, b) => a.order - b.order);
	const allPicked = !Array.isArray(prefs.lines);
	const toggleLine = (i) => {
		const cur = allPicked ? lines.map((_, n) => n) : prefs.lines.slice();
		const at = cur.indexOf(i);
		if (at >= 0) cur.splice(at, 1);
		else cur.push(i);
		cur.sort((a, b) => a - b);
		apply({ lines: cur.length === lines.length ? null : cur });
	};
	const sizes = [50, 75, 100, 125, 150, 200, 250, 300];
	return h("div", {
		className: "cv-settings cv-web",
		onPointerDown: (e) => {
			if (e.target === e.currentTarget) onClose();
		},
		children: h("div", {
			ref: cardRef, role: "dialog", "aria-label": webTr("哥伦比娅 · 设置", plang),
			className: "cv-card",
			onPointerDown: (e) => e.stopPropagation(),
			children: [
		h("style", { children: settingsCss() }),
		h("div", { className: "cv-head" }, [
			h("div", {}, [
				h("span", { className: "cv-title", children: webTr("哥伦比娅 · 设置", plang) }),
				h("i", { className: "cv-sub", children: webTr("右键桌宠可再次打开", plang) })
			]),
			h("button", { type: "button", className: "cv-theme", ref: (button) => {
				if (button) bindPetTheme(button.closest(".cv-card"), button, plang);
			} }),
			h("button", { type: "button", className: "cv-x", "aria-label": webTr("关闭", plang), onClick: onClose, children: "×" })
		]),
		h("div", { className: "cv-nav" }, settingsLinks.map(([id, label]) =>
			h("button", { type: "button", key: id, "data-jump": id, onClick: () => jumpToSetting(bodyRef.current, id), children: webTr(label, plang) })
		)),
		h("div", { ref: bodyRef, className: "cv-body" }, [
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "voice", className: "cv-sec", children: webTr("原声碎碎念", plang) }),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("定时播放", plang) }),
					voiceNow === undefined ? h("span", { role: "status", children: webTr("读取中", plang) }) : voiceNow === null ? h("button", {
						type: "button", className: "cv-mini", onClick: onRereadVoice,
						children: webTr("重新读取", plang)
					}) : h("button", {
						type: "button",
						role: "switch", "aria-checked": !!voiceNow, "aria-label": webTr("定时播放", plang),
						className: voiceNow ? "cv-switch on" : "cv-switch",
						onClick: () => onToggleVoice(),
						children: webTr(voiceNow ? "开" : "关", plang)
					})
				]),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("间隔", plang) }),
					h("input", {
						type: "range",
						min: "60",
						max: "180",
						step: "15",
						disabled: locked, value: prefs.intervalSec || 90,
						onChange: (e) => apply({ intervalSec: Number(e.target.value) }),
						"aria-label": webTr("间隔", plang)
					}),
					h("span", { children: (prefs.intervalSec || 90) + " " + webTr("秒", plang) })
				]),
				h("div", { className: "cv-hint" }, [
					webTr("AI 碎碎念不发声，定时生成会调用模型。", plang),
					h("br", {}),
					webTr("开关在 DSH 设置 → 桌宠配置。", plang)
				])
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "volume", className: "cv-sec", children: webTr("音量", plang) }),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("音量", plang) }),
					h("input", {
						type: "range",
						min: "0",
						max: "100",
						step: "5",
						value: String(volNow.muted ? 0 : Math.round(volNow.volume * 100)),
						onChange: (e) => {
							const pct = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
							const cur = readWebVolume();
							saveWebVolume({
								volume: pct / 100,
								muted: pct > 0 ? false : cur.muted
							});
							bump();
						},
						"aria-label": webTr("音量", plang)
					}),
					h("span", { children: volNow.muted ? webTr("静音", plang) : Math.round(volNow.volume * 100) + "%" })
				]),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("静音", plang) }),
					h("button", {
						type: "button",
						role: "switch", "aria-checked": !!volNow.muted, "aria-label": webTr("静音", plang),
						className: volNow.muted ? "cv-switch on" : "cv-switch",
						onClick: () => {
							const cur = readWebVolume();
							saveWebVolume({
								volume: cur.volume,
								muted: !cur.muted
							});
							bump();
						},
						children: webTr(volNow.muted ? "开" : "关", plang)
					})
				])
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "quiet", className: "cv-sec", children: webTr("夜间勿扰", plang) }),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("勿扰", plang) }),
					h("button", {
						type: "button",
						role: "switch", "aria-checked": !!quietNow.on, "aria-label": webTr("勿扰", plang),
						className: quietNow.on ? "cv-switch on" : "cv-switch",
						onClick: () => {
							const cur = readWebQuiet();
							saveWebQuiet({
								on: !cur.on,
								start: cur.start,
								end: cur.end
							});
							bump();
						},
						children: webTr(quietNow.on ? "开" : "关", plang)
					})
				]),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("时段", plang) }),
					h("div", { className: "cv-actions" }, [
						h("input", {
							type: "time",
							step: "60",
							value: webHm(quietNow.start),
							className: "cv-time", "aria-label": webTr("开始时间", plang),
							onChange: (e) => {
								const mins = webParseHm(e.target.value);
								if (mins === null) return;
								const cur = readWebQuiet();
								saveWebQuiet({
									on: cur.on,
									start: mins,
									end: cur.end
								});
								bump();
							}
						}),
						h("span", { children: "–" }),
						h("input", {
							type: "time",
							step: "60",
							value: webHm(quietNow.end),
							className: "cv-time", "aria-label": webTr("结束时间", plang),
							onChange: (e) => {
								const mins = webParseHm(e.target.value);
								if (mins === null) return;
								const cur = readWebQuiet();
								saveWebQuiet({
									on: cur.on,
									start: cur.start,
									end: mins
								});
								bump();
							}
						})
					])
				]),
				h("div", {
					className: "cv-hint",
					children: quietNow.on ? webHm(quietNow.start) + "–" + webHm(quietNow.end) + (quietNow.start > quietNow.end ? webTr("（跨午夜）", plang) : "") + " · " + webTr("这段时间不主动开口（手动点台词照常播）", plang) : webTr("关：随时都可能开口", plang)
				})
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "lang", className: "cv-sec", children: webTr("语言", plang) }),
				langRow("配音", "voiceLang"),
				langRow("字幕", "subLang"),
				langRow("菜单", "menuLang"),
				/* 面板语言可以独立于菜单：空串 = 跟随菜单（菜单换语言时面板跟着换）。 */
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("面板", plang) }),
					h("div", { className: "cv-chips" }, [
						h("button", {
							disabled: locked, key: "panel-follow",
							type: "button",
							className: !prefs.panelLang ? "cv-chip on" : "cv-chip",
							onClick: () => apply({ panelLang: "" }),
							children: webTr("跟随菜单", plang)
						}),
						langChip("panelLang", "zh", "中文"),
						langChip("panelLang", "ja", "日本語"),
						langChip("panelLang", "en", "English")
					])
				])
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "scale", className: "cv-sec", children: webTr("模型大小", plang) }),
				h("div", { className: "cv-scale" }, sizes.map((pct) => h("button", {
					disabled: locked, key: pct,
					type: "button",
					className: Math.round((prefs.scale || 1) * 100) === pct ? "cv-chip on" : "cv-chip",
					onClick: () => apply({ scale: pct / 100 }),
					children: pct + "%"
				})))
			]),
			h("section", { className: "cv-block" }, [
				h("div", { className: "cv-sec", children: webTr("2D live 形象", plang) }),
				h("div", { className: "cv-chips" }, skins.map((sk) => h("button", {
					disabled: locked, key: sk.id,
					type: "button",
					className: (prefs.skin || "official") === sk.id ? "cv-chip on" : "cv-chip",
					onClick: () => apply({ skin: sk.id }),
					children: webTr(sk.name || sk.id, plang)
				})))
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "idle", className: "cv-sec", children: webTr("待机动作", plang) }),
				h("div", { className: "cv-chips" }, ["curated", "all", "custom"].map((mode) => h("button", {
					key: "idlemode-" + mode,
					type: "button",
					className: idleMode === mode ? "cv-chip on" : "cv-chip",
					onClick: () => setIdleMode(mode),
					children: webTr(mode === "curated" ? "精选（推荐）" : mode === "all" ? "当前形象全部动作" : "自己选…", plang)
				}))),
				h("div", { className: "cv-row" }, [
					h("span", { children: (skinNow ? webIdleText(skinNow, plang) : webTr("精选", plang)) + (skinNow ? webFmt("（这套共 {n} 段）", idleAllNames.length, plang) : "") }),
					h("div", { className: "cv-actions" }, [
						h("button", { type: "button", className: "cv-mini", onClick: () => setIdleAll(true), children: webTr("全选", plang) }),
						h("button", { type: "button", className: "cv-mini", onClick: () => setIdleAll(false), children: webTr("全不选", plang) })
					])
				]),
				h("input", {
					type: "text",
					value: idleQ,
					placeholder: webTr("搜索动作名（呆 / 哭 / 睡觉 …）", plang),
					onChange: (e) => setIdleQ(e.target.value),
					className: "cv-search"
				}),
				h("div", { className: "cv-lines" }, idleShown.length ? idleShown.map((name) => h("label", { key: "idle-" + name, className: "cv-line" }, [
					h("input", { type: "checkbox", checked: idleOn.indexOf(name) >= 0, onChange: () => toggleIdle(name) }),
					h("span", { children: webTr(webStripAnim(name, skinNow), plang) })
				])) : [h("div", { key: "idle-empty", className: "cv-hint", children: webTr("没有匹配「", plang) + idleQ + webTr("」的动作", plang) })])
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "assets", className: "cv-sec", children: webTr("语音包与素材", plang) }),
				h("div", { className: "cv-row" }, [
					h("span", { children: assets ? webAssetsText(assets, plang) : webTr("点右侧按钮检查一次", plang) }),
					h("button", {
						type: "button",
						className: "cv-mini",
						disabled: assetsBusy,
						onClick: async () => {
							if (assetsBusy) return;
							setAssetsBusy(true);
							setAssetsNote("");
							try {
								const fresh = await webAssetsHealth();
								if (fresh?.voice) setAssets(fresh);
								setAssetsNote(fresh?.voice && !fresh.voice.error
									? webTr("已检查 ", plang) + new Date().toLocaleTimeString("zh-CN", { hour12: false })
									: webTr("暂时无法检查语音包", plang));
							} catch (e) {
								setAssetsNote(webTr("检查失败：", plang) + (e && e.message ? e.message : String(e)));
							} finally {
								setAssetsBusy(false);
							}
						},
						children: assetsBusy ? webTr("检查中…", plang) : webTr("检查素材", plang)
					})
				]),
				assetsNote ? h("div", { className: "cv-row" }, [
					h("span", { children: assetsNote })
				]) : null,
				assets && assets.voice && !assets.voice.ready ? h("div", { className: "cv-row" }, [
					h("span", { children: webTr("语音包不完整，可以一键重下（约 26.6 MB）", plang) }),
					h("button", {
						type: "button",
						className: "cv-mini",
						disabled: assetsBusy,
						onClick: async () => {
							if (assetsBusy) return;
							setAssetsBusy(true);
							setAssetsNote("");
							try {
								const fresh = await webAssetsRepair();
								// Keep the last actionable state if the request did not reach the host.
								if (typeof fresh?.voice?.ready === "boolean" && !fresh.voice.error) setAssets(fresh);
								setAssetsNote(webTr(webVoiceRepairLabel(fresh), plang));
							} catch (e) {
								setAssetsNote(webTr("修复失败：", plang) + (e && e.message ? e.message : String(e)));
							} finally {
								setAssetsBusy(false);
							}
						},
						children: assetsBusy ? webTr("修复中…", plang) : webTr("一键修复", plang)
					})
				]) : null
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "lines", className: "cv-sec", children: webTr("原声台词", plang) }),
				h("div", { className: "cv-row" }, [
					h("input", {
						ref: lineSearchRef, type: "search", value: lineQ,
						"aria-label": webTr("搜索台词标题或正文", plang),
						placeholder: webTr("搜索台词标题或正文", plang),
						className: "cv-search",
						onChange: (e) => setLineQ(e.target.value),
						onKeyDown: (e) => {
							if (e.key !== "Enter") return;
							e.stopPropagation();
							if (!isImeComposing(e)) e.preventDefault();
						}
					}),
					lineQ ? h("button", {
						type: "button", className: "cv-chip",
						onClick: () => { setLineQ(""); lineSearchRef.current?.focus(); },
						children: webTr("清除搜索", plang)
					}) : null
				]),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("只念勾选的句子", plang) + " · " + (allPicked ? lines.length : prefs.lines.length) + "/" + lines.length }),
					!lineQuery ? h("div", { className: "cv-actions" }, [
						h("button", { type: "button", disabled: locked, className: "cv-mini", onClick: () => apply({ lines: null }), children: webTr("全选", plang) }),
						h("button", { type: "button", disabled: locked, className: "cv-mini", onClick: () => apply({ lines: [] }), children: webTr("全不选", plang) })
					]) : null
				]),
				h("div", { className: "cv-lines" }, shownLines.length ? shownLines.map(({ i, shown, text }) =>
					h("div", { key: i, className: "cv-row" }, [
						h("label", { className: "cv-line", title: text }, [
							h("input", { disabled: locked, type: "checkbox", checked: allPicked || prefs.lines.indexOf(i) >= 0, onChange: () => toggleLine(i) }),
							h("span", { children: shown })
						]),
						h("button", {
							type: "button", className: "cv-mini",
							"aria-label": webTr("试听", plang) + " " + shown,
							onClick: () => onPreviewLine(i), children: webTr("试听", plang)
						})
					])
				) : h("span", { children: webTr("没有匹配的台词", plang) }))
			]),
			h("section", { className: "cv-block" }, [
				h("div", { "data-wsec": "weather", className: "cv-sec", children: webTr("天气", plang) }),
				h("div", { className: "cv-row" }, [
					h("span", { children: webTr("城市", plang) }),
					h("span", { className: "cv-val", children: city || webTr("按网络定位", plang) })
				]),
				h("div", { className: "cv-actions" }, [
					h("button", { type: "button", className: "cv-chip", onClick: () => { onClose(); if (onRelocate) onRelocate(); }, children: webTr("重新定位", plang) }),
					h("button", { type: "button", className: "cv-chip", onClick: () => { onClose(); onWeather(); }, children: webTr("播报一次", plang) })
				])
			])
		]),
		h("div", { className: "cv-foot" }, [
			h("span", { children: voiceNow === undefined ? webTr("读取中", plang) : voiceNow === null ? webTr("偏好未读取，请在定时播放旁重新读取", plang) : webTr(webPrefsStatusText(plang), plang) }),
			busySave ? h("button", {
				type: "button", disabled: locked || webPrefsShared.saving > 0,
				className: "cv-chip",
				onClick: () => onRetryBusy(busySave), children: webTr("重试保存", plang)
			}) : null,
			!locked && webArchivedDraftCount() > 0 ? h("button", {
				type: "button",
				className: "cv-chip",
				onClick: () => {
					const n = webRestoreArchivedDrafts();
					setDraftNote(n > 0 ? webTr("已恢复 ", plang) + n + webTr(" 项", plang) : "");
				},
				children: webTr("恢复上次的草稿", plang) + " (" + webArchivedDraftCount() + ")"
			}) : null,
			webRestoredPendingCount() > 0 && onSaveRestored ? h("button", {
				type: "button",
				disabled: locked || webPrefsShared.restoredSavingGen === (webPrefsShared.hostGen || 0),
				className: "cv-chip",
				onClick: () => {
					onSaveRestored();
				},
				children: webTr("保存恢复的草稿", plang)
			}) : null,
			draftNote ? h("span", { style: { marginLeft: "6px" }, children: draftNote }) : null
		])
		]
		})
	});
	};
}
function isActiveWork(status) {
	const state = status?.state;
	return !!state && state !== "success" && state !== "error";
}
function PetCard({ cfg, balance, balanceTick, balanceNoticeTick, balanceManual, workStatus, workStatusTick, say, sayTick, claimSay, animCue, finishAnimCue, posCue, posCueTick, throwCue, throwCueTick, lock, lockTick, menuItemsRef, arena }) {
		const wvPrefsRef = useRef({ ...WEB_VOICE_DEFAULT });
		const scale = wvPrefsRef.current.scale;
		const size = Number.isFinite(scale) && scale !== 1 ? Math.max(160, Math.round(cfg.size * scale)) : cfg.size;
		const fontPx = resolveFontPx(cfg.font, size);
		const halfW = size / 2;
		const halfH = size * 9 / 16 / 2;
		/** 与 throwBounds 同一套水平余量：身体贴边时允许半个透明边越界，拖拽范围也照它来。 */
		const petSide = () => (HIT_BOX.x0 / 640) * size;
		/** 与 throwBounds 完全一致的拖拽/落点边界（minX 可为负、maxY 用 9:16 视频盒高）。 */
		const petDragBox = () => {
			const side = petSide();
			return {
				minX: -side,
				maxX: Math.max(-side, window.innerWidth - size + side),
				minY: 0,
				maxY: Math.max(0, window.innerHeight - size * 9 / 16)
			};
		};
		const bottomPad = size * (9 / 16) * (CANVAS_H - FEET_Y) / CANVAS_H;
		const [skinAnims, setSkinAnims] = useState(null);
		const [skinId, setSkinId] = useState("");
		const petAnims = skinAnims || cfg.animations;
		const petWeights = cfg.animationWeights;
		const [anim, setAnim] = useState(petAnims.idle[0] ?? "");
		const [once, setOnce] = useState(true);
		const [facing, setFacing] = useState("left");
		const [dragging, setDragging] = useState(false);
		const [tipOn, setTipOn] = useState(false);
		const tipRef = useRef(null);
		const [customPos, setCustomPos] = useState(null);
		const [corner, setCorner] = useState(cfg.position.corner);
		const [margin, setMargin] = useState({
			x: cfg.position.marginX,
			y: cfg.position.marginY
		});
		const [bubbleOn, setBubbleOn] = useState(false);
		const [balanceExpanded, setBalanceExpanded] = useState(false);
		const bubbleTimerRef = useRef(null);
		/* 网页模式声音引擎（display !== "web" 时不会启动） */
		const wvIndexRef = useRef(null);
		/* 已应用的快照及恢复序号。旧宿主没有版本号，需比较快照内容。 */
		const wvPrefsSnapshotRef = useRef({ rev: -1, storeEpoch: "", snapshot: null, restoreSeq: 0 });
		const wvAudioRef = useRef(null);
		const wvSeqRef = useRef(0);
		/** 热身那句每个页面会话只排一次：wvReady 变化会让 whisper effect 重挂，别再补第二句。 */
		const wvWarmedRef = useRef(false);
		/* 装载轮次：切显示模式时旧请求可能才回来，旧偏好不能提交、也不能排热身。 */
		const wvLoadEpochRef = useRef(0);
		/* 本轮装载是否真的就绪：排程认它，不认上一帧的 wvLoaded。
		 * 切模式的第一帧 effect 顺序是「装载先跑、排程后跑」，wvLoaded 还是旧值 true，只看 state 会当场排热身（6.2sol 第十三批复核 1）。 */
		const wvLoadedRef = useRef(false);
		/* 已经就绪的是哪一轮：与 wvLoadEpochRef 对齐才算数，旧轮次一律作废。 */
		const wvLoadedEpochRef = useRef(0);
		/* 本轮读取期间用户改过的字段 → 最后一次本地值；只按字段名记，往返同值也认得出（6.2sol 第十四批复核 1） */
		const wvPrefsDirtyRef = useRef(null);
		/* 草稿字段各自的原始写入序号：装载开始时不能拿当前 writeSeq 顶替，
		 * 否则旧草稿会配到别的卡后来的新序号上（6.2sol 第三十一批复核 2）。 */
		const wvPrefsDirtySeqRef = useRef(null);
		/* 本轮装载开始时还没被保存确认的写入：切模式后新一轮 GET 不能把它们丢掉（6.2sol 第十五批复核 1） */
		const wvPrefsDirtyAtLoadRef = useRef(null);
		/* 本轮装载期间发生的写入（含已确认的）：GET 发出后到达的它们同样优先 */
		const wvPrefsEditsInLoadRef = useRef(null);
		const wvLoadOpenRef = useRef(false);
		/* 卡片是否还挂着：重读、旧请求晚回时都不能把快照写进已经卸载的卡（6.2sol 第二十五批复核 P2-2）。 */
		const wvMountedRef = useRef(true);
		/* 网页自动语音的代次：交出控制权时翻号，旧一轮的晚到失败不再算「被拦」（6.2sol 第十五批复核 2） */
		const wvAutoVoiceEpochRef = useRef(0);
		const wvAudioSourceRef = useRef(null);
		/* 字段序号、保存队列、最近确认值都在页面级 webPrefsShared：卡片随切模式重建，
		 * 旧卡那笔迟到的 POST 仍要和重建后的新卡排在同一条队里（6.2sol 第十七批复核 P2-1）。 */
		/** 把用户这次改的字段记进本轮脏表：装载提交时以它为准 */
		const webMarkPrefsDirty = (patch, restoring) => {
			if (!patch) return null;
			if (!wvPrefsDirtyRef.current) wvPrefsDirtyRef.current = Object.create(null);
			/* 每个字段带一笔页面级序号：确认回来时只有「序号仍是这一笔」的字段才算干净（同 P2-2） */
			const seq = ++webPrefsShared.seq;
			const fields = Object.create(null);
			for (const k in patch) {
				webPrefsShared.writeSeq[k] = seq;
				/* 待确认值本身也放页面级：卡片重建后新卡首次装载要拿它叠加（6.2sol 第十八批复核 P2-1） */
				webPrefsShared.pendingValues[k] = patch[k];
				/* 记下这一笔属于哪个存储代次：换库后旧草稿不再生效（同批 P2#4） */
				if (webPrefsShared.pendingStore) webPrefsShared.pendingStore[k] = webPrefsShared.storeEpoch || "";
				/* 草稿形成时记下它看到的那一版：恢复/归档都按这条基准展示，不随库的 rev 前进被改写
				 * （6.2sol 第四十三批复核 P2#5）。 */
				if (restoring) {
					webPrefsShared.restoredSeq[k] = seq;
				} else {
					if (webPrefsShared.restoredSeq) delete webPrefsShared.restoredSeq[k];
					const revMap = webPrefsShared.pendingRev || (webPrefsShared.pendingRev = Object.create(null));
					revMap[k] = webPrefsShared.rev;
				}
				wvPrefsDirtyRef.current[k] = patch[k];
				if (!wvPrefsDirtySeqRef.current) wvPrefsDirtySeqRef.current = Object.create(null);
				wvPrefsDirtySeqRef.current[k] = seq;
				fields[k] = seq;
			}
			/* 装载期间的写入单独记一份：保存确认会把脏字段清掉，但这一轮 GET 已经发出，
			 * 它带回来的仍是旧值，所以这些字段在提交时照样优先（6.2sol 第十五批复核 1）。 */
			if (wvLoadOpenRef.current) {
				if (!wvPrefsEditsInLoadRef.current) wvPrefsEditsInLoadRef.current = Object.create(null);
				/* 带写入序号：提交时才能认出「这笔已被后面的确认覆盖」（6.2sol 第二十九批复核 5）。 */
				for (const k in patch) wvPrefsEditsInLoadRef.current[k] = { value: patch[k], seq };
			}
			return { seq, fields };
		};
		/** 宿主明确确认这笔保存成功后，才清掉「没被改过」的脏字段（6.2sol 第十六批复核 P2-1、P2-2） */
		const webConfirmPrefsSaved = (sent, marked) => {
			webPrefsShared.confirmSeq = (webPrefsShared.confirmSeq || 0) + 1;
			const dirty = wvPrefsDirtyRef.current;
			if (!sent || !marked || !marked.fields) return;
			const now = webPrefsShared.writeSeq;
			/* 记每个字段最近确认到的写入序号：装载提交时据此丢掉已被后续确认覆盖的旧编辑
			 * （6.2sol 第二十九批复核 5）。 */
			const confirmed = webPrefsShared.confirmWriteSeq || (webPrefsShared.confirmWriteSeq = Object.create(null));
			for (const k in sent) {
				if (Number.isFinite(marked.fields[k])) confirmed[k] = Math.max(confirmed[k] || 0, marked.fields[k]);
				/* 这笔之后又被改过（含卡片重建后新卡写的那笔）→ 序号已变，末笔继续以本地为准 */
				if (now[k] !== marked.fields[k]) continue;
				if (dirty && webSamePrefValue(dirty[k], sent[k])) delete dirty[k];
				if (webSamePrefValue(webPrefsShared.pendingValues[k], sent[k])) webClearPendingDraft(k, true);
			}
		};
		/** 两个偏好值是否同内容：数组经 JSON 解析后每次都是新引用，引用比较会把「没变」当成「变了」
		*  （6.2sol 第二十二批复核 P2-1）。 */
		const webSamePrefValue = (a, b) => {
			if (a === b) return true;
			const aArr = Array.isArray(a);
			const bArr = Array.isArray(b);
			if (aArr || bArr) {
				if (!aArr || !bArr || a.length !== b.length) return false;
				for (let i = 0; i < a.length; i += 1) if (!webSamePrefValue(a[i], b[i])) return false;
				return true;
			}
			if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
			const ak = Object.keys(a);
			const bk = Object.keys(b);
			if (ak.length !== bk.length) return false;
			for (const k of ak) {
				if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
				if (!webSamePrefValue(a[k], b[k])) return false;
			}
			return true;
		};
		/** 已知版本有推进但确认不完整时，只读补一次，不补发 POST。 */
		const wvRereadingRef = useRef(0);
		const webRereadPrefs = (recoverLoad = false) => {
			if (wvRereadingRef.current) return;
			wvRereadingRef.current = 1;
			const epoch = wvLoadEpochRef.current;
			const contract = webPrefsShared.strict;
			let active = true;
			const isCurrent = () => active && wvMountedRef.current &&
				epoch === wvLoadEpochRef.current && contract === webPrefsShared.strict &&
				(!recoverLoad || (webPrefsShared.readFailed && !webPrefsShared.lastSaved));
			let timer = 0;
			const deadline = new Promise((resolve) => {
				timer = window.setTimeout(() => { active = false; resolve(null); }, WEB_PREFS_SAVE_TIMEOUT_MS);
			});
			Promise.race([webFetchPrefs(isCurrent), deadline]).then((res) => {
				const wasPaused = webPrefsShared.autoPaused;
				// 首次读回需允许绑定存储身份。保存后的校验仍只接受同一身份的带版本快照。
				const out = webCommitPrefsSnapshot(res, { source: recoverLoad ? "load" : "reread", isCurrent });
				if (!out.accepted) return;
				const merged = { ...out.prefs };
				const pend = webPrefsShared.pendingValues;
				for (const k in pend) {
					if (webPrefsShared.pendingStore && webPrefsShared.pendingStore[k] !== (webPrefsShared.storeEpoch || "")) continue;
					merged[k] = pend[k];
				}
				wvPrefsRef.current = merged;
				if (wasPaused && !webPrefsShared.autoPaused) setWvReady((v) => v + 1);
				webPrefsNotify();
				applyWebSkin(merged.skin || "official", { persist: false });
			}).catch(() => {}).finally(() => {
				active = false;
				wvRereadingRef.current = 0;
				if (timer) window.clearTimeout(timer);
			});
		};
		// 菜单展示最新意图。自动播报立即服从关闭，开启则仍以已保存的状态为准。
		const webPendingVoiceSwitch = () => {
			const { pendingStore, storeEpoch, pendingValues } = webPrefsShared;
			if (pendingStore && Object.hasOwn(pendingStore, "enabled") && pendingStore.enabled !== (storeEpoch || "")) return;
			return pendingValues?.enabled;
		};
		const webSavedVoiceEnabled = () => {
			const saved = webPrefsShared.lastSaved?.enabled;
			return typeof saved === "boolean" ? saved : !!wvPrefsRef.current.enabled;
		};
		const webVoiceEnabled = () => webPendingVoiceSwitch() !== false && webSavedVoiceEnabled();
		const webAutoVoiceAllowed = () => webVoiceEnabled() && !webPrefsShared.autoPaused;
		// undefined 表示本卡还在装载，null 表示需手动重读。已确认空库仍可使用默认值。
		const webVoiceToggleValue = () => {
			if (!wvLoadedRef.current) return wvLoadOpenRef.current || !wvLoadEpochRef.current ? undefined : null;
			if (webPrefsShared.readFailed && !webPrefsShared.lastSaved) return null;
			const pending = webPendingVoiceSwitch();
			return typeof pending === "boolean" ? pending : webSavedVoiceEnabled();
		};
		/** 页面级还有没有未确认的字段：未保存标记只认待确认值，不认某一张卡的脏表（6.2sol 第十八批复核 P2-4） */
		const webPrefsHasPending = () => {
			const p = webPrefsShared.pendingValues;
			if (!p) return false;
			const psPending = webPrefsShared.pendingStore;
			for (const k in p) {
				if (psPending && Object.prototype.hasOwnProperty.call(psPending, k) && psPending[k] !== (webPrefsShared.storeEpoch || "")) continue;
				return true;
			}
			return false;
		};
		/** 菜单与设置面板共用的翻转入口：按最新待确认值取反并立即入队，
		 *  连点两次不会都写成「开」（6.2sol 第二十九批复核 5）。 */
		const toggleWebVoice = () => {
			const value = webVoiceToggleValue();
			if (value == null) return;
			const next = !value;
			webWritePrefs({ enabled: next });
			if (!next) stopWebVoice();
			setWvReady((v) => v + 1);
		};
		/* 热身那句的定时器：与周期播报分开存，音量/语言这类只刷新界面的操作重跑 effect 时不能把它清掉 */
		const wvWarmupRef = useRef(0);
		/* 网页模式也说「不连着重复」：滚一个最多 6 句的小窗 */
		const wvRecentRef = useRef([]);
		const wvAudioGuardRef = useRef(null);
		const webCardShowRef = useRef(null);
		const wvBlockedRef = useRef(false);
		/* 登记「被拦待补播」时的共享撤权号：消费补播前要核对，撤过权的那句不再补
		 * （6.2sol 第二十八批复核 3）；手动点播登记 null，不参与共享撤权。 */
		const wvBlockedRevokeRef = useRef(null);
		const [wvReady, setWvReady] = useState(0);
		/* 「索引 + 偏好」都装载完成的真正就绪：音量/语言菜单只 bump wvReady，不能提前把热身放出去。
		 * 初始化慢时（索引先到、偏好后到），默认 enabled:true 不能在真偏好回来之前开口（6.2sol 第十一批复核 3）。 */
		const [wvLoaded, setWvLoaded] = useState(false);
		const [wvLoadAttempt, setWvLoadAttempt] = useState(0);
		const retryWebPrefs = () => {
			if (webVoiceToggleValue() !== null) return;
			if (wvLoadedRef.current) return webRereadPrefs(true);
			// 索引或旧宿主身份失败时没有可用的首读上下文，复用整轮装载。
			wvLoadOpenRef.current = true;
			setWvLoadAttempt((n) => n + 1);
		};
		/* 城市展示单独一个计数器：菜单读 webCityRef，城市变了只需重渲染。
		 * 不能借 wvReady —— 碎碎念 effect 依赖它，一碰就把热身与间隔定时器清掉重排
		 * （6.2sol 第九批复核 4：12 秒热身前刷新城市会白白取消热身）。 */
		const [, setWvCityTick] = useState(0);
		const bumpWvCity = () => setWvCityTick((v) => v + 1);
		const [webPowerOn, setWebPowerOn] = useState(() => readWebPower());
		const [webPhysicsOn, setWebPhysicsOn] = useState(() => readWebPhysics());
		const physicsNow = webPhysicsFor(cfg.physics, webPhysicsOn);
		const [panelOpen, setPanelOpen] = useState(false);
		const [panelSection, setPanelSection] = useState("voice");
		const [workBubbleOn, setWorkBubbleOn] = useState(false);
		const workBubbleTimerRef = useRef(null);
		const [workText, setWorkText] = useState(null);
		const usageCloseRef = useRef(null);
		const menuRef = useRef(null);
		const chatRef = useRef(null);
		useEffect(() => {
			setCorner(cfg.position.corner);
			setMargin({
				x: cfg.position.marginX,
				y: cfg.position.marginY
			});
		}, [
			cfg.position.corner,
			cfg.position.marginX,
			cfg.position.marginY
		]);
		const [seq, setSeq] = useState(0);
		const animDwellRef = useRef(readWebAnimDwell());
		/** 当前单次动作的循环与计时器。换源、改档位、卸载都释放同一份状态。 */
		const dwellRef = useRef(null);
		/** 最近一次按网络认到的城市（桌面 readWeather 的 w.city；只做菜单 hint / 面板展示用） */
		const webCityRef = useRef("");
		const rootRef = useRef(null);
		/** 碎碎念浮层的归属 token：稳定对象，卸载清理时 ref.current 已经被 React 置空了 */
		const subtitleOwnerRef = useRef({});
		const stageRef = useRef(null);
		const videoARef = useRef(null);
		const videoBRef = useRef(null);
		const frontRef = useRef(0);
		const pendingRef = useRef(null);
		const firstFrameRetryRef = useRef(null);
		// 点播编号和直接地址只交给下一次换源。清空时不能再次触发换源，
		// 否则快速失败的点播会被当成普通首帧重试。
		const cueUrlRef = useRef(null);
		const cuePlaybackRef = useRef(null);
		const playRequested = (name, playbackId, url = null) => {
			stopMove();
			cueUrlRef.current = url;
			cuePlaybackRef.current = playbackId ?? null;
			setOnce(true);
			setAnim(name);
			if (url !== null || playbackId != null) setSeq((s) => s + 1);
		};
		/** 当前正在播的第三方点播编号（null = 自播动画，不上报）；播完 / 失败 / 被打断后清空 */
		const playingPlaybackRef = useRef(null);
		const frozenRef = useRef(lock?.locked === true && lock.expiresAt > Date.now());
		/** 解冻定时器：宿主不会到点推送"锁没了"，这里按叶子里的 expiresAt 自己解除 */
		const lockTimerRef = useRef(null);
		const dragRef = useRef({
			active: false,
			dragging: false,
			sx: 0,
			sy: 0,
			offX: 0,
			offY: 0,
			lpTimer: null,
			sling: false,
			anchorX: 0,
			anchorY: 0
		});
		const justDraggedRef = useRef(false);
		const dragTrailRef = useRef([]);
		const boxPxRef = useRef(null);
		const dragTargetRef = useRef(null);
		const dragVelRef = useRef({
			vx: 0,
			vy: 0
		});
		const dragFollowRef = useRef(null);
		const dragFollowTokenRef = useRef(0);
		const throwRef = useRef(null);
		const throwTokenRef = useRef(0);
		const throwStateRef = useRef(null);
		const pressScoreFiredRef = useRef(false);
		const lastPressAtRef = useRef(0);
		const squashRef = useRef(null);
		const squashTokenRef = useRef(0);
		const pendingSquashRef = useRef(false);
		const animRef = useRef(anim);
		animRef.current = anim;
		const workStatusRef = useRef(workStatus);
		workStatusRef.current = workStatus;
		const blobUrlRef = useRef({
			a: null,
			b: null
		});
		/**
		* 播放回执上报（issue #122 第 3 项）：把这一段点播的**真实**状态告诉 host。
		*
		* 只对第三方点播（带 playbackId）上报；自播动画（随机链 / 点击 / 拖拽 / 碎碎念 / 余额…）不报。
		* 为什么必须有这一层：host 只知道"受理了"，不知道播没播完——动画在浏览器里播，只有这里知道真相。
		* 失败静默（postAction 从不抛）+ 一条 warn：回执是附加能力，绝不能因为它把播放本身搞挂。
		*/
		const reportPlayback = (playbackId, status, reason) => {
			if (status !== "playing") finishAnimCue(cfg.id, playbackId);
			postAction("/dsh-columbina-pet-7340/playback/" + encodeURIComponent(playbackId) + "/report", reason === void 0 ? { status } : {
				status,
				reason
			}).then((ok) => {
				if (!ok) console.warn("[dsh-pet] 播放回执未送达 pet=" + cfg.id + " id=" + playbackId + " status=" + status);
			});
		};
		const animationUrl = next => "/dsh-columbina-pet-7340/thumb/" + encodeURIComponent(cfg.assetRoot ?? cfg.id) + "/" + encodeURIComponent(next) + thumbExt();
		// 首段失败时没有旧片尾来触发 pickNext。把等待也放在本卡的换源槽里，
		// 换形象、点播或卸载均复用 pending.clear()，迟到的回调不能抢回前台。
		const retryFirstFrame = (name, once, attempt) => {
			const wait = {
				clear() {
					window.clearTimeout(timer);
					document.removeEventListener("visibilitychange", resume);
				}
			};
			const resume = () => {
				if (pendingRef.current !== wait) return;
				if (document.hidden) {
					document.addEventListener("visibilitychange", resume);
					return;
				}
				wait.clear();
				pendingRef.current = null;
				switchTo(name, once, null, attempt + 1);
			};
			pendingRef.current = wait;
			const timer = window.setTimeout(resume, attempt === 0 ? 500 : 1500);
		};
		const switchTo = (next, nextOnce, cuePlaybackId, attempt = 0) => {
			const cueUrl = cueUrlRef.current;
			cueUrlRef.current = null;
			if (!next) return;
			const assetUrl = cueUrl ?? animationUrl(next);
			// 解锁等操作可能只更新 seq。等待中或次数耗尽后，同目标不另开一轮。
			// 新点播和直接地址必须接管，不能把回执交给没有播放能力的等待对象。
			const held = firstFrameRetryRef.current;
			if (held && attempt === 0 && cuePlaybackId === null && cueUrl == null &&
				held.url === assetUrl && held.once === nextOnce) return;
			firstFrameRetryRef.current = null;
			const pending = pendingRef.current;
			if (pending && pending.anim === next && pending.once === nextOnce) {
				if (pendingSquashRef.current) {
					pendingSquashRef.current = false;
					const front = frontRef.current === 0 ? videoARef : videoBRef;
					if (front.current) startSquash(front.current);
				}
				// 仍在加载，回执归最新的点播，不能提前给旧前台换编号。
				if (cuePlaybackId !== null) pending.playbackId = cuePlaybackId;
				return;
			}
			const targetIsB = frontRef.current === 0;
			const el = targetIsB ? videoBRef.current : videoARef.current;
			if (!el) return;
			pending?.clear();
			if (pending?.playbackId) reportPlayback(pending.playbackId, "cancelled", "superseded");
			stopDwell();
			const job = { anim: next, once: nextOnce, playbackId: cuePlaybackId, frontEnded: pending?.frontEnded };
			pendingRef.current = job;
			const inEvents = isEventAnim(petAnims.events, next);
			if (inEvents) console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " switch " + next + " once=" + nextOnce);
			el.loop = !nextOnce;
			el.muted = true;
			el.autoplay = true;
			el.playsInline = true;
			// 下载和解码共用一次加载。换源、卸载、失败或就绪都收掉这次请求的资源。
			const ac = new AbortController();
			const failed = (reason, err) => {
				if (pendingRef.current !== job) return;
				job.clear();
				pendingRef.current = null;
				if (job.playbackId) reportPlayback(job.playbackId, "failed", reason);
				console.warn("[dsh-pet] 素材加载失败 pet=" + cfg.id + " anim=" + next + "：" + err + "（已释放本次切换）");
				if (job.frontEnded && !dragRef.current.active) pickNext();
				// 双层视频只检查当前前台。失败的后台片可能已经创建了自己的 blob URL。
				else if (job.playbackId === null && cueUrl == null &&
					!blobUrlRef.current[targetIsB ? "a" : "b"]) {
					firstFrameRetryRef.current = { url: assetUrl, once: nextOnce };
					if (attempt < 2) retryFirstFrame(next, nextOnce, attempt);
				}
			};
			const timer = window.setTimeout(() => failed("asset-load", "10s 超时"), 1e4);
			job.clear = () => {
				window.clearTimeout(timer);
				ac.abort();
				el.removeEventListener("loadeddata", onReady);
				el.onerror = null;
			};
			const onReady = () => {
				if (pendingRef.current !== job) return;
				job.clear();
				const cuePlaybackId = job.playbackId;
				el.onended = nextOnce ? handleEnded : null;
				el.onerror = cuePlaybackId === null ? null : () => reportPlayback(cuePlaybackId, "failed", "decode-error");
				const old = frontRef.current === 0 ? videoARef : videoBRef;
				el.classList.add("is-front");
				if (old.current && old.current !== el) {
					old.current.classList.remove("is-front");
					old.current.onended = null;
					old.current.onerror = null;
					old.current.pause();
					const outgoing = playingPlaybackRef.current;
					if (outgoing !== null && outgoing !== cuePlaybackId) reportPlayback(outgoing, "cancelled", "superseded");
				}
				frontRef.current = frontRef.current === 0 ? 1 : 0;
				pendingRef.current = null;
				playingPlaybackRef.current = cuePlaybackId;
				el.style.transform = facingRef.current === "right" ? "scaleX(-1)" : "";
				el.play().then(() => {
					if (cuePlaybackId !== null) reportPlayback(cuePlaybackId, "playing");
				}).catch(() => {
					if (cuePlaybackId === null) return;
					if (playingPlaybackRef.current === cuePlaybackId) playingPlaybackRef.current = null;
					reportPlayback(cuePlaybackId, "failed", "play-rejected");
				});
				/* 「切换间隔」只对一次性动画有意义（循环动画本来就一直放着，没必要停一会儿再切） */
				if (nextOnce) armDwell(el);
				if (pendingSquashRef.current) {
					pendingSquashRef.current = false;
					startSquash(el);
				}
				if (pendingMoveRef.current) startMoveDrive(el);
			};
			fetch(assetUrl, { cache: "default", signal: ac.signal }).then((r) => {
				if (!r.ok) throw new Error("asset HTTP " + r.status);
				return r.blob();
			}).then((blob) => {
				if (pendingRef.current !== job) return;
				const slot = targetIsB ? "b" : "a";
				const oldUrl = blobUrlRef.current[slot];
				if (oldUrl) URL.revokeObjectURL(oldUrl);
				const obj = URL.createObjectURL(blob);
				blobUrlRef.current[slot] = obj;
				el.onerror = () => failed("decode-error", "video error");
				el.addEventListener("loadeddata", onReady);
				el.src = obj;
				el.load();
			}).catch((err) => failed("asset-load", err));
		};
		useEffect(() => {
			const playbackId = cuePlaybackRef.current;
			cuePlaybackRef.current = null;
			switchTo(anim, once, playbackId);
		}, [anim, once, seq]);
		useEffect(() => {
			const unregisterPose = registerPose(cfg.id, () => ({
				x: currentCenterX() / window.innerWidth,
				y: currentCenterY() / window.innerHeight,
				facing: facingRef.current
			}));
			const unregisterProgress = registerProgress(cfg.id, () => {
				const el = frontRef.current === 0 ? videoARef.current : videoBRef.current;
				const playbackId = playingPlaybackRef.current;
				const anim$1 = animRef.current;
				if (el === null) return {
					playbackId,
					anim: anim$1,
					currentTime: 0,
					duration: 0,
					paused: true,
					buffering: false
				};
				const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
				return {
					playbackId,
					anim: anim$1,
					currentTime: el.currentTime,
					duration,
					paused: el.paused,
					buffering: el.readyState < 3 || el.seeking
				};
			});
			const bu = blobUrlRef.current;
			return () => {
				pendingRef.current?.clear();
				pendingRef.current = null;
				firstFrameRetryRef.current = null;
				unregisterPose();
				unregisterProgress();
				stopMove();
				stopDragFollow();
				stopThrow();
				stopSquash();
				stopDwell();
				// 卸载可能发生在切显示模式时（网页 → 桌面）：碎碎念浮层挂在 body 上，
				// 不跟着 React 走，得在这里收掉，否则会留在页面上等它自己到点。
				clearWhisperSubtitleOverlay(subtitleOwnerRef.current);
				if (bu.a) URL.revokeObjectURL(bu.a);
				if (bu.b) URL.revokeObjectURL(bu.b);
			};
		}, []);
		useEffect(() => () => {
			if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
		}, []);
		useEffect(() => () => {
			usageCloseRef.current?.();
			if (menuRef.current) {
				menuRef.current.close();
				menuRef.current = null;
			}
			if (chatRef.current) {
				chatRef.current.close();
				chatRef.current = null;
			}
		}, []);
		const prevTickRef = useRef(0);
		useEffect(() => {
			if (balanceTick === 0 || balanceTick === prevTickRef.current) return;
			prevTickRef.current = balanceTick;
			if (frozenRef.current && !balanceManual) return;
			if (!balance || !balance.ok) return;
			if (!cfg.balanceEnabled && !balanceManual) return;
			const p = balancePercent(balance);
			if (balanceManual || p !== void 0) {
				setBalanceExpanded(false);
				setBubbleOn(true);
				if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
				bubbleTimerRef.current = window.setTimeout(() => setBubbleOn(false), BUBBLE_DURATION_MS);
			}
			if (!cfg.balanceEnabled) return;
			if (p === void 0) return;
			const pool = petAnims.events?.balance;
			if (!pool || pool.length === 0) {
				console.error("[dsh-pet] 配置缺少 animations.events.balance，无法播放余额事件动画");
				return;
			}
			const idx = balanceEventIndex(p);
			const slot = pool[idx];
			if (!slot) {
				console.error("[dsh-pet] balance 档位索引越界：p=" + p + " idx=" + idx);
				return;
			}
			const name = pickSlot(slot, animRef.current);
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " balance pet=" + cfg.id + " p=" + p.toFixed(1) + "% -> [档" + idx + "] " + name);
			stopMove();
			setOnce(true);
			setAnim(name);
		}, [balanceTick]);
		const prevNoticeRef = useRef(0);
		useEffect(() => {
			if (!cfg.balanceEnabled && !balanceManual) return;
			if (balanceNoticeTick === 0 || balanceNoticeTick === prevNoticeRef.current) return;
			prevNoticeRef.current = balanceNoticeTick;
			if (frozenRef.current && !balanceManual) return;
			if (!balance || balance.ok) return;
			setBubbleOn(true);
			if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
			bubbleTimerRef.current = window.setTimeout(() => setBubbleOn(false), BUBBLE_DURATION_MS);
		}, [balanceNoticeTick]);
		const prevWorkTickRef = useRef(0);
		const prevWorkStateRef = useRef(void 0);
		useEffect(() => {
			if (!cfg.workStatusEnabled) return;
			if (workStatusTick === 0 || workStatusTick === prevWorkTickRef.current) return;
			prevWorkTickRef.current = workStatusTick;
			if (frozenRef.current) return;
			if (!workStatus || workStatus.state === null) {
				console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " " + (prevWorkStateRef.current ?? "null") + "->null    播完即停（回待机，收起气泡）");
				prevWorkStateRef.current = null;
				if (poolIncludes(petAnims.events?.workStatus ?? [], animRef.current)) {
					stopDwell();
					const front = frontRef.current === 0 ? videoARef.current : videoBRef.current;
					if (front) {
						front.loop = false;
						front.onended = handleEnded;
					}
				}
				if (workBubbleTimerRef.current !== null) window.clearTimeout(workBubbleTimerRef.current);
				workBubbleTimerRef.current = null;
				setWorkText(null);
				setWorkBubbleOn(false);
				return;
			}
			const pool = petAnims.events?.workStatus;
			if (!pool || pool.length === 0) {
				console.error("[dsh-pet] 配置缺少 animations.events.workStatus，无法播放工作状态动画");
				return;
			}
			const idx = WORK_STATUS_INDEX[workStatus.state];
			const slot = pool[idx];
			if (slot === void 0) {
				console.error("[dsh-pet] work-status 档位索引越界：state=" + workStatus.state + " idx=" + idx);
				return;
			}
			const name = pickSlot(slot, animRef.current);
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " " + (prevWorkStateRef.current ?? "null") + "->" + workStatus.state + "    " + name);
			const stateChanged = prevWorkStateRef.current !== workStatus.state;
			prevWorkStateRef.current = workStatus.state;
			stopMove();
			const textGroup = Array.isArray(cfg.workStatusTexts) ? cfg.workStatusTexts[idx] : void 0;
			const configuredText = Array.isArray(textGroup) && textGroup.length > 0 ? textGroup[Math.floor(Math.random() * textGroup.length)] : void 0;
			setWorkText(workStatus.task ?? configuredText ?? null);
			const terminal = workStatus.state === "success" || workStatus.state === "error";
			if (stateChanged) {
				setWorkBubbleOn(true);
				if (workBubbleTimerRef.current !== null) window.clearTimeout(workBubbleTimerRef.current);
				workBubbleTimerRef.current = terminal ? window.setTimeout(() => setWorkBubbleOn(false), BUBBLE_DURATION_MS) : null;
			}
			const rotating = !terminal && Array.isArray(slot) && slot.length > 1;
			setOnce(terminal || rotating);
			setAnim(name);
		}, [workStatusTick]);
		// 只说一次：资格判断与删除都在副作用里做（渲染阶段不删，React 放弃本次渲染也不吞消息）。
		// 闭包里的 say 只是「我曾被渲染时看到的那一条」：父层按对象身份确认它仍是当前项才交给本卡。
		useEffect(() => {
			const said = say && claimSay ? claimSay(cfg.id, say) : null;
			if (!said) return;
			if (said.kind === "clear") {
				clearWhisperBubble();
				return;
			}
			triggerWhisper(said.text, said.image, said.url, said.duration, said.anim);
		}, [sayTick]);
		useEffect(() => {
			if (!animCue) return;
			const explicitFacing = animCue.facing !== void 0;
			if (animCue.facing !== void 0) {
				setFacing(animCue.facing);
				facingRef.current = animCue.facing;
			}
			if (animCue.url !== void 0) {
				playRequested(animCue.url, animCue.playbackId, animCue.url);
				return;
			}
			if (animCue.name === void 0) return;
			handleMenuAction({
				label: animCue.name,
				anim: animCue.name
			}, animCue.playbackId, explicitFacing);
		}, [animCue]);
		const prevPosSeqRef = useRef(0);
		useEffect(() => {
			if (!posCue || posCue.seq === prevPosSeqRef.current) return;
			prevPosSeqRef.current = posCue.seq;
			applyPositionCue(posCue.x, posCue.y, posCue.mode, posCue.duration);
		}, [posCueTick]);
		const prevThrowSeqRef = useRef(0);
		useEffect(() => {
			if (!throwCue || throwCue.seq === prevThrowSeqRef.current) return;
			prevThrowSeqRef.current = throwCue.seq;
			applyThrowCue(throwCue.angle, throwCue.power);
		}, [throwCueTick]);
		/** 收起说话气泡（`POST /bubble/clear` 的落点）。
		*  **只动气泡**：正在播的动画、余额气泡、工作状态气泡都不碰——气泡与动作是两把锁、
		*  分别释放（issue #122 第 5 条）。 */
		const clearWhisperBubble = () => {
			hideWhisperSubtitle(subtitleOwnerRef.current);
		};
		const triggerWhisper = (text, image, url, duration, anim$1, stickerClip) => {
			let name = stickerClip ?? null;
			if (anim$1 !== false) {
				const pool = petAnims.events?.whisper;
				if (!pool || pool.length === 0) {
					/* 动画池缺失只丢动画，绝不丢气泡：有声音（或自言自语）就必须有字幕 */
					console.warn("[dsh-pet] 配置缺少 animations.events.whisper，只显示气泡不切动画");
				} else name = pickSlot(pick(pool, animRef.current), animRef.current);
			}
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " whisper pet=" + cfg.id + (name === null ? " （不联动动画）" : " -> [" + name + "]") + " 「" + text + "」");
			if (name !== null) {
				stopMove();
				setOnce(true);
				setAnim(name);
			}
			if (duration === 0) return;
			/* 独立字幕浮层按卡片归属管理配图和显示时长。 */
			const preview = stickerClip ? createStickerPreview(animationUrl(stickerClip), stickerClip) : null;
			if (!showWhisperSubtitle(text, duration ?? BUBBLE_DURATION_MS, image, url, cfg.assetRoot, subtitleOwnerRef.current, rootRef.current, preview)) {
				console.warn("[dsh-pet] 碎碎念字幕浮层挂载失败");
			}
		};
		/** 播一条指定的官方原声 + 字幕（菜单「原声台词」逐句点播用，对应桌面 playLine）。 */
		const playWebLine = (line, guard, via) => {
			if (!line) return;
			/* guard：这条台词还有没有开口权（天气播报用展示号；卡片卸载后一律没有） */
			if (guard && !guard()) return;
			const prefs = wvPrefsRef.current;
			const file = webLineFile(line, prefs.voiceLang);
			const text = webLineText(line, prefs.subLang);
			if (text) {
				const key = webLineKey(line);
				const recent = wvRecentRef.current.filter((t) => t !== key && t !== line);
				recent.push(key);
				while (recent.length > 6) recent.shift();
				wvRecentRef.current = recent;
			}
			if (wvAudioRef.current) {
				try {
					wvAudioRef.current.pause();
				} catch {}
				wvAudioRef.current = null;
			}
			const seq = ++wvSeqRef.current;
			const source = via === "manual" ? "manual" : "auto";
			const autoEpoch = wvAutoVoiceEpochRef.current;
			wvAudioSourceRef.current = source;
			let shown = false;
			let myAudio = null;
			let myTake = 0;
			let cancelledByGuard = false;
			const show = (fallbackMs) => {
				if (shown) return;
				/* 撤权后迟到的元数据、2.6 秒兜底与补播失败回调都不能再挂字幕：
				 * 自动音频要核当前资格、实例和撤权号（6.2sol 第二十八批复核 5）。 */
				if (source === "auto") {
					if (!webAutoVoiceAllowed()) return;
					if (myAudio !== null && (wvAudioRef.current !== myAudio || myAudio.__webGuardCancelled ||
						myAudio.__webRevokeSeq !== webPrefsShared.revokeSeq)) return;
				}
				if (guard && !guard()) return;
				/* 只要这条音频还是当前正在放的那条，就照常上字幕。
				 * 之前只看 seq：拖动宠物、手势补播、任务推进都会让 playWebLine 多走一次，
				 * seq 一动，前一条的声音还在响、字幕却被丢掉（表现为「有声音没字幕」）。 */
				const mine = myAudio !== null && wvAudioRef.current === myAudio && !myAudio.paused;
				if (!text || (!mine && seq !== wvSeqRef.current)) {
					console.warn("[dsh-pet] 字幕丢弃 seq=" + seq + " 当前=" + wvSeqRef.current + " 文本=" + (text ? "有" : "空") + " 音频在放=" + (mine ? "是" : "否"));
					return;
				}
				shown = true;
				triggerWhisper(text, void 0, void 0, fallbackMs, false);
				myTake = whisperSubtitleEl !== null ? whisperSubtitleEl.__take : 0;
				if (myAudio !== null) trackWhisperSubtitleAudio(myAudio, text, myTake);
			};
			if (!file) {
				show(3600);
				return;
			}
			/* index 里的文件名自带语言目录（如 zh/74.ogg），别再拼一次 voiceLang */
			const rel = file.indexOf("/") >= 0 ? file : prefs.voiceLang + "/" + file;
			const audio = new Audio(WEB_VOICE_API + "/voice/official/" + rel);
			audio.volume = webEffectiveVolume();
			/* 记下领这条播放器时的撤权号：中途暂停会递增共享号，缓冲中的旧自动音频到 playing 时据此作废
			 * （6.2sol 第二十五批复核 P2-4）。 */
			audio.__webRevokeSeq = webPrefsShared.revokeSeq;
			wvAudioRef.current = audio;
			myAudio = audio;
			wvAudioGuardRef.current = guard || null;
			/* 记「这次开口被拦，下次点按补播一句」：只给自动来源登记——手动点播失败若也进这条队列，
			 * 下一次普通点击会按当前场景另挑一句，而不是用户刚点的那句（6.2sol 第二十九批复核 3）。
			 * 自动来源还要仍归本卡、未撤权、资格还在，否则撤权后迟到的失败会在资格恢复时多补一次。 */
			const markBlocked = () => {
				if (source !== "auto") return false;
				if (wvAudioRef.current !== myAudio || audio.__webRevokeSeq !== webPrefsShared.revokeSeq || !webAutoVoiceAllowed()) return false;
				wvBlockedRef.current = true;
				wvBlockedRevokeRef.current = webPrefsShared.revokeSeq;
				return true;
			};
			/* 每次 playing 都验一次号与资格：同一音频二次缓冲也要挡，不能用 once 把它一次消费掉
			 * （6.2sol 第二十八批复核 4；Astra 第五批复核末条）。 */
			audio.addEventListener("playing", () => {
				/* 缓冲期间自动语音被暂停（别页关掉、版本冲突）：已经交给播放器的这条也要撤权。
				 * 手动点播是正向对照，不在此列（同批复核 P2-6）。 */
				if (source === "auto" && (audio.__webRevokeSeq !== webPrefsShared.revokeSeq || !webAutoVoiceAllowed())) {
					cancelledByGuard = true;
					audio.__webGuardCancelled = true;
					try {
						audio.pause();
					} catch {}
					return;
				}
				if (guard && !guard()) {
					cancelledByGuard = true;
					audio.__webGuardCancelled = true;
					try {
						audio.pause();
					} catch {}
				}
			});
			audio.addEventListener("loadedmetadata", () => {
				/* 缓冲期间可能已经被重新定位/卸载顶掉：拿到元数据也不许起播 */
				if (cancelledByGuard || audio.__webGuardCancelled) return;
				/* 撤权发生在兜底字幕收起之后：迟到的元数据不许把已经收起的字幕重新挂回来
				 * （6.2sol 第二十八批复核 4）。首次展示和续时共用这套自动音频资格检查。 */
				if (source === "auto" && (wvAudioRef.current !== myAudio || audio.__webRevokeSeq !== webPrefsShared.revokeSeq || !webAutoVoiceAllowed())) return;
				if (guard && !guard()) return;
				const ms = Math.round((audio.duration || 4) * 1000) + 1200;
				if (!shown) {
					show(ms);
					return;
				}
				/* 已经挂过 2.6s 兜底字幕：拿到真实时长后把气泡续到音频结束。
				 * 不续的话字幕会比声音先收，同一格里立刻被任务文案顶上（表现为「碎碎念被顶掉」）。 */
				if (wvAudioRef.current === audio && text) {
					extendWhisperSubtitle(myTake, ms);
				}
			}, { once: true });
			audio.addEventListener("error", () => {
				if (cancelledByGuard || audio.__webGuardCancelled) return;
				/* 这次播放已经被 stopWebVoice 换代：迟到的失败不许再挂起补播（6.2sol 第十四批复核 3） */
				if (seq !== wvSeqRef.current) return;
				/* 交出自动语音控制权后，旧一轮的失败也不再算「被拦」（6.2sol 第十五批复核 2） */
				if (source === "auto" && autoEpoch !== wvAutoVoiceEpochRef.current) return;
				/* 跨卡作废：这张卡的展示号已经被别卡顶掉，这次失败不该记成「被拦」，
				 * 否则下一次用户点页面还会额外补播一句过期台词（第六批复核 2）。 */
				if (guard && !guard()) return;
				/* 撤权发生在开口之前（还在缓冲就报了 error）：这条失败不算「被拦」，
				 * 别给下一次点按留下补播（6.2sol 第二十八批复核 3）。 */
				markBlocked();
				show(3600);
			}, { once: true });
			/* 兜底：某些浏览器/格式下 loadedmetadata 可能迟迟不来，2.6 秒后仍没字幕就先挂一条 */
			window.setTimeout(() => show(3600), 2600);
			audio.play().catch(() => {
				/* 被我们自己按号作废掐掉的拒绝，不算「被拦」——别让下一次点击去补播一句过期台词 */
				if (cancelledByGuard || audio.__webGuardCancelled) return;
				if (seq !== wvSeqRef.current) return;
				if (source === "auto" && autoEpoch !== wvAutoVoiceEpochRef.current) return;
				/* A 的音频还在缓冲、B 已重新定位：A 先被拒时还没走到 playing 的取消处理，
				 * 这里必须自己核对展示号，别把「过期」记成「被拦」（第六批复核 2）。 */
				if (guard && !guard()) return;
				/* 多半是自动播放被拦：记下来，等下次用户点按时补播；
				 * 自动来源先核当前实例、撤权号与资格，撤权后的拒绝不登记（同批复核 3）。 */
				markBlocked();
				show(3600);
			});
		};
		/** 按场景/标签挑一句官方原声（桌面 playScene 的网页对应物） */
		const playWebVoice = (scene, label, guard, via) => {
			const index = wvIndexRef.current;
			if (!index) return;
			const line = webPickLine(index, wvPrefsRef.current, scene, label, wvRecentRef.current);
			if (!line) return;
			playWebLine(line, guard, via);
		};
		/** 上一句还没播完？自动碎碎念必须让路，否则 11 秒内就会把长句掐掉换下一句。 */
		const webVoiceBusy = () => {
			const a = wvAudioRef.current;
			return !!a && !a.paused && !a.ended;
		};
		const webAutoVoice = (source, scene, label, guard, via) => {
			if (webVoiceBusy()) {
				console.log("[dsh-pet] 碎碎念让路 来源=" + source + "（上一句还在播）");
				return;
			}
			console.log("[dsh-pet] 碎碎念触发 来源=" + source);
			/* 说话来源一路传到 playWebLine：手动点的天气在切模式时不该被当成自动播报掐掉（P2-3） */
			playWebVoice(scene, label, guard, via);
		};
		const stopWebVoice = () => {
			wvSeqRef.current += 1;
			if (wvAudioRef.current) {
				wvAudioRef.current.__webGuardCancelled = true;
				try {
					wvAudioRef.current.pause();
				} catch {}
				wvAudioRef.current = null;
			}
			wvAudioGuardRef.current = null;
			/* 关了碎碎念就不再欠这一句补播，别让下次点按把它补回来（同 3） */
			wvBlockedRef.current = false;
			wvBlockedRevokeRef.current = null;
		};
		/** 展示号作废后，掐掉那条还挂着号、尚未开口的音频（不是被拦，别记 wvBlockedRef） */
		const webDropStaleAudio = () => {
			const g = wvAudioGuardRef.current;
			if (!g || g()) return;
			const a = wvAudioRef.current;
			if (a) {
				a.__webGuardCancelled = true;
				try {
					a.pause();
				} catch {}
			}
			wvAudioRef.current = null;
			wvAudioGuardRef.current = null;
		};
		/** 自动语音失去资格时，连已经交给播放器、还在缓冲的那条也撤权：暂停只挡得住新排程，
		 * 挡不住已经创建的自动音频（6.2sol 第二十四批复核 P2-6）。手动点播不在此列。 */
		const webSuspendAutoVoice = () => {
			/* 撤权号递增：暂停不只挡住新排程，已经交给播放器、还在缓冲的旧自动音频到 playing 时也要作废
			 * （6.2sol 第二十五批复核 P2-4）。手动点播不看这个号。 */
			webPrefsShared.revokeSeq += 1;
			if (wvAudioSourceRef.current === "auto") stopWebVoice();
		};
		const webFailText = () => {
			const lang = wvPrefsRef.current.subLang;
			if (lang === "ja") return "天気は…今は聞けないみたい。";
			if (lang === "en") return "I can't reach the weather right now.";
			return "今天的天气…这会儿问不到呢。";
		};
		const webLocatedText = (city) => {
			const lang = wvPrefsRef.current.subLang;
			if (lang === "ja") return "「" + city + "」にいるのね。";
			if (lang === "en") return "Got it — you're in " + city + ".";
			return "已定位到" + city + "。";
		};
		const webLocatedNoForecastText = (city) => {
			const lang = wvPrefsRef.current.subLang;
			if (lang === "ja") return city + "にいるのは分かったけど、天気予報は今は取れないみたい。";
			if (lang === "en") return "You're in " + city + ", but I can't get the forecast right now.";
			return "已定位到" + city + "，暂时取不到天气预报。";
		};
		const webThinkingText = () => {
			const lang = wvPrefsRef.current.subLang;
			if (lang === "ja") return "今日の天気を見てみるね…";
			if (lang === "en") return "Let me check the weather…";
			return "让我看看今天的天气…";
		};
		const speakWebWeather = async () => {
			const prefs = wvPrefsRef.current;
			/* 领展示号：回包慢的时候若已经有人点了「重新定位」，这次播报作废 */
			const showGen = bumpWebWeatherShow();
			webCardShowRef.current = showGen;
			webDropStaleAudio();
			try {
				triggerWhisper(webThinkingText(), void 0, void 0, 6000, false);
				const w = await webFetchWeather((wvPrefsRef.current && wvPrefsRef.current.subLang) || "zh");
				if (!w || !ownsWebWeatherShow(showGen)) return;
				webCityRef.current = w.city || "";
				bumpWvCity();
				const text = webWeatherSummary(w, prefs.subLang);
				triggerWhisper(text, void 0, void 0, Math.min(9200, 3600 + text.length * 130), false);
				const label = WEB_WEATHER_LABELS[w.kind];
					/* 用户主动点的天气标 manual：切到双端时继续播，只撤号不掐声（6.2sol 第十六批复核 P2-3） */
				window.setTimeout(() => webAutoVoice("weather", "musing", label, () => ownsWebWeatherShow(showGen), "manual"), 900);
			} catch (e) {
				/* 这次播报已经被顶掉（重新定位/卸载）就连「问不到」也别弹 */
				if (!ownsWebWeatherShow(showGen)) return;
				const located = (e && e.locatedCity) || "";
				/* 定位已经成功、只是预报失败：菜单城市也跟着落到新地方，别停在旧城（6.2sol 第八批复核 2） */
				if (located) {
					webCityRef.current = located;
					bumpWvCity();
				}
				triggerWhisper(located ? webLocatedNoForecastText(located) : webFailText(), void 0, void 0, 4600, false);
			}
		};
		/** 「重新定位」：重新按网络认一次城市（桌面 readWeather({geo:true}) 的网页对应物）。
		*  网页不缓存城市，所以这里只做一次重取，再报一句"我看到你在哪"。 */
		const relocateWebWeather = async () => {
			/* 定位号管「谁有权写缓存」，展示号管「谁有权说出口」 */
			const geoGen = bumpWebGeoGen();
			const showGen = bumpWebWeatherShow();
			webCardShowRef.current = showGen;
			webDropStaleAudio();
			try {
				/* 只到「坐标 + 城市名」就完成：预报交给「今天的天气」，不再陪这轮走完（6.2sol 第七批复核第 1 条） */
				const w = await webFetchWeather((wvPrefsRef.current && wvPrefsRef.current.subLang) || "zh", true, geoGen, { locateOnly: true });
				if (!w || !ownsWebWeatherShow(showGen)) return;
				const city = (w && w.city) || "？";
				webCityRef.current = city;
				bumpWvCity();
				triggerWhisper(webLocatedText(city), void 0, void 0, 4200, false);
			} catch {
				/* 过期的那次失败也别再报，只有最后一次重新定位有权说话 */
				if (!ownsWebWeatherShow(showGen)) return;
				triggerWhisper(webFailText(), void 0, void 0, 4200, false);
			}
		};
		/** 换形象：把动画树换成这套的（和桌面 applySkin 同源，素材走 /pic 路由） */
		const applyWebSkin = (id, opts) => {
			const index = wvIndexRef.current;
			const skins = (index && index.skins) || [];
			let skin = null;
			for (const sk of skins) if (sk.id === id) skin = sk;
			if (!skin || !skin.tree) return false;
			const adjusted = {
				...skin.tree,
				idle: webIdlePoolOf(skin)
			};
			setSkinAnims(adjusted);
			setSkinId(skin.id);
			/* 初始化装载时只应用界面，不写回宿主：用户主动换形象才持久化（6.2sol 第十四批复核 2） */
			if (!opts || opts.persist !== false) {
				wvPrefsRef.current = { ...wvPrefsRef.current, skin: skin.id };
				/* 走统一入口：皮肤也进待确认与保存队列，失败时页脚能说出来，不会留下永远清不掉的脏字段 */
				webWritePrefs({ skin: skin.id });
			}
			if (adjusted.idle.length) {
				try {
					setAnim(adjusted.idle[0]);
				} catch {}
			}
			return true;
		};
		/* 偏好写入的唯一入口：先落本地并记「未确认」，保存回来后按值清掉已确认的字段。
		* 菜单与面板都走这里，避免漏记，也把「未确认」集中在一处管理（6.2sol 第十五批复核 1）。 */
		const webWritePrefs = (patch, opts) => {
			if (!patch) return;
			const enqGen = webPrefsShared.hostGen || 0;
			const enqStore = webPrefsShared.storeEpoch || "";
			const enqInstance = webPrefsShared.instanceId || "";
			const retry = opts?.busyRetry;
			const restoring = opts?.restoring === true;
			if (restoring && webPrefsShared.restoredSavingGen === enqGen) return;
			let marked;
			if (retry) {
				if (retry !== webPrefsShared.busySave || !webBusySaveOwned(retry) || webPrefsShared.saving > 0) return;
				webPrefsShared.busySave = null;
				marked = retry.marked;
			} else {
				wvPrefsRef.current = { ...(wvPrefsRef.current || WEB_VOICE_DEFAULT), ...patch };
				marked = webMarkPrefsDirty(patch, restoring);
				if (!marked || opts?.persist === false) return;
			}
			// 重试换网络请求序号，确认时仍对应原来的字段编辑序号。
			const seq = retry ? ++webPrefsShared.seq : marked.seq;
			const sent = retry ? retry.patch : { ...patch };
			/* 第三十三批：写入在入队时就绑定宿主/存储代次；只记发前代次会让旧宿主排队的编辑
			 * 借到新宿主的资格（6.2sol 第三十三批复核 6）。 */
			if (restoring) webPrefsShared.restoredSavingGen = enqGen;
			const scopeCurrent = () => enqGen === (webPrefsShared.hostGen || 0) && enqStore === (webPrefsShared.storeEpoch || "");
			/* 后笔只接在本队列前一笔「确认成功」之后：用户是在前笔还没结算时又改的，才算依赖；
			* 前笔失败、结果未知或别页推进了版本时，后笔不发出、保留待确认值（6.2sol 第二十二批复核 P2-2）。 */
			/* 依赖只认同代次的前笔：旧宿主在途的写入不能拦下新宿主的第一笔编辑（6.2sol 第三十五批复核 P2#2/Q4）。 */
			const pgen = webPrefsShared.pendingGen || (webPrefsShared.pendingGen = Object.create(null));
			const depends = (pgen[enqGen] || 0) > 0;
			pgen[enqGen] = (pgen[enqGen] || 0) + 1;
			const callId = ++webPrefsShared.callSeq;
			webPrefsShared.lastCallId = callId;
			/* 界面立刻反映「有话没确认」：请求在途时页脚说「正在保存」，失败或超时后说「有改动尚未保存」 */
			webPrefsShared.unsaved = true;
			webPrefsShared.pending += 1;
			webPrefsShared.saving += 1;
			webPrefsNotify();
			/* 页面级串行：同一页（含重建后的新卡）两笔保存不能抢在彼此前面落盘（同 P2-1） */
			/* 队列按宿主代次拆开：旧宿主在途的写入不能串住新宿主的第一笔编辑，同代次仍是一条链
			 * （6.2sol 第三十五批复核 P2#2/Q4）。 */
			const chains = webPrefsShared.chains || (webPrefsShared.chains = Object.create(null));
			const prev = chains[enqGen] || Promise.resolve();
			chains[enqGen] = prev
				.catch(() => null)
				.then(async (before) => {
					/* 冲突发生时已排队的写入一律不发出：用户没再编辑，不能替他把别的窗口的新值盖回去
					* （6.2sol 第二十批复核 P2-2）。之后的新编辑 callId 更大，自然放行。 */
					if (callId <= webPrefsShared.holdUntil) return { blocked: true };
					/* 入队之后换了宿主/存储：这笔旧队列不再自动发送，保留草稿等用户重试（同批复核 6）。 */
					if (!scopeCurrent()) return { blocked: true };
					/* 这笔自己走的是哪一代契约：后面「前笔 ACK / 新 GET 把契约换掉」时都要按发送时这一代算
					 * （6.2sol 第二十五批复核 P2-5）。 */
					const contractAtSend = webPrefsShared.strict === true;
					/* 基准版本：首笔用本页已知版本；排队的后笔只认前一笔实际确认成功后的版本。
					* 前一笔失败 / 被拒 / 结果未知都不能替后笔推进基准（6.2sol 第二十二批复核 P2-2）。 */
					let baseRev;
					if (retry) {
						if (!webBusySaveOwned(retry) || retry.baseRev > webPrefsShared.rev) return { blocked: true };
						baseRev = retry.baseRev;
					} else if (depends) {
						/* v2 宿主要求回包同时带版本和偏好体才算确认；旧宿主（非 strict）没有版本，只认序号，按 FIFO 接队。
						 * 缺版本的成功回包不能替后笔推进基准，否则后笔会借共享状态里别页的新版本覆盖它（6.2sol 第二十三批复核 P2-2）。 */
						/* v2 宿主确认成功时一定带版本（缺版本回包已被 webSavePrefs 判未知），旧宿主只认序号。 */
						const confirmed = !!before && before.gen === enqGen && before.sent === true && before.stale !== true;
						if (!confirmed) {
							if (before && before.stale === true) webPrefsShared.conflict = true;
							webPrefsNotify();
							return { blocked: true };
						}
						/* 前一笔和这一笔不是同一代契约（旧宿主 ACK 在 v2 协商之后才回来）：后笔不能借新的版本号
						 * 接着写，否则会拿别页刚保存的 rev 把旧编辑盖回去（6.2sol 第二十五批复核 P2-5）。
						 * 保留待确认值，等用户明确再改一次。 */
						if (typeof before.contract === "boolean" && before.contract !== contractAtSend) {
							webPrefsNotify();
							return { blocked: true };
						}
						baseRev = Number.isFinite(before.rev) ? before.rev : (webPrefsShared.rev || 0);
					} else {
						baseRev = webPrefsShared.rev || 0;
					}
					/* 别页在排队等待期间推进了版本：这一笔带着旧基准发出只会被拒，先不发、保留待确认值。 */
					if (Number.isFinite(webPrefsShared.rev) && baseRev < webPrefsShared.rev) {
						webPrefsShared.conflict = true;
						webPrefsNotify();
						return { blocked: true };
					}
					/* 用发出这一刻的契约解析这笔回包；途中读失败把 strict 降级了也不能改判（同批复核 P2-5）。 */
					const res = await webSavePrefs(sent, seq, baseRev, contractAtSend);
					/* 未协商出宿主能力：不自动降级写，草稿保留等用户重试（同批 Q3） */
					if (res && res.blocked === true) return { blocked: true };
					if (!res) return { failed: true, unconfirmed: true };
					if (!scopeCurrent()) return { stale: true, hostChanged: true };
					if (res.busy) {
						const busy = { patch: sent, marked, hostGen: enqGen, store: enqStore,
							instanceId: enqInstance, baseRev, callId };
						if (webBusySaveOwned(busy)) webPrefsShared.busySave = busy;
						return { failed: true };
					}
					if (res.hostChanged) {
						webPrefsShared.conflict = true;
						webPrefsShared.holdUntil = Math.max(webPrefsShared.holdUntil, callId);
						return { stale: true, hostChanged: true };
					}
					const wasPaused = webPrefsShared.autoPaused;
					const out = webCommitPrefsSnapshot({ ...res, genAtFetch: enqGen, storeEpoch: enqStore }, { source: "save" });
					if (res.unknown) {
						if (Number.isFinite(res.rev) && res.rev > webPrefsShared.lastSavedRev) {
							webSuspendAutoVoice();
							webRereadPrefs();
						}
						return { failed: true, unconfirmed: true };
					}
					if (res.stale) {
						webPrefsShared.conflict = true;
						webPrefsShared.holdUntil = Math.max(webPrefsShared.holdUntil, webPrefsShared.lastCallId);
						if (out.advanced && webPrefsShared.autoPaused) webSuspendAutoVoice();
						return { sent: true, stale: true, contract: contractAtSend, rev: out.advanced ? res.rev : null, prefs: null };
					}
					if (out.retry === "version") {
						/* 旧确认只清仍与更新的已确认快照一致的字段。 */
						const matching = {};
						const snap = webPrefsShared.lastSaved || {};
						for (const k in sent) {
							if (webSamePrefValue(snap[k], sent[k])) matching[k] = sent[k];
							else if (webSamePrefValue(wvPrefsDirtyRef.current?.[k], sent[k])) webPrefsShared.conflict = true;
						}
						if (Object.keys(matching).length) webConfirmPrefsSaved(matching, marked);
					} else {
						if (out.retry) return { stale: true, hostChanged: true };
						webPrefsShared.conflict = false;
						webConfirmPrefsSaved(sent, marked);
						if (out.accepted) {
							const merged = { ...out.prefs };
							const pend = webPrefsShared.pendingValues;
							for (const k in pend) {
								const owner = webPrefsShared.pendingStore;
								if (owner && Object.hasOwn(owner, k) && owner[k] !== enqStore) continue;
								merged[k] = pend[k];
							}
							wvPrefsRef.current = merged;
						}
						if (wasPaused && !webPrefsShared.autoPaused) setWvReady((v) => v + 1);
					}
					return { sent: true, stale: false, contract: contractAtSend, rev: Number.isFinite(res.rev) ? res.rev : null, prefs: res.prefs || null };
				})
				.catch(() => ({ failed: true, unconfirmed: true }))
				.then((outcome) => {
					if (retry && outcome?.unconfirmed) {
						// 结果未知仍沿用原基准。新记录只供下一次明确点击使用。
						const unconfirmed = { ...retry, callId, unconfirmed: true };
						if (webBusySaveOwned(unconfirmed)) webPrefsShared.busySave = unconfirmed;
					}
					webPrefsShared.pending -= 1;
					const pg = webPrefsShared.pendingGen || (webPrefsShared.pendingGen = Object.create(null));
					pg[enqGen] = Math.max(0, (pg[enqGen] || 0) - 1);
					if (outcome && typeof outcome === "object") outcome.gen = enqGen;
					webPrefsShared.saving -= 1;
					if (restoring && webPrefsShared.restoredSavingGen === enqGen) delete webPrefsShared.restoredSavingGen;
					webPrefsShared.unsaved = webPrefsHasPending();
					webPrefsNotify();
					return outcome;
				});
		};
		/** 菜单里改了待机池：立刻把当前形象的动画树重算一遍，不用重进页面 */
		const refreshWebIdle = () => {
			const skin = webIdleSkin();
			if (!skin || !skin.tree) return;
			setSkinAnims({
				...skin.tree,
				idle: webIdlePoolOf(skin)
			});
			setSkinId(skin.id);
		};
		/** 面板/菜单改偏好：先落 ref，再写宿主 prefs.json，最后按需即时生效 */
		/* 桌面版的「闲暇一下 · 表情包时刻」：随机一张贴纸 + 台词，不开口 */
		const playWebSticker = () => {
			const index = wvIndexRef.current;
			const skin = index?.skins?.find(s => s.id === skinId);
			const list = stickersForSkin(index?.stickers, skin);
			if (!list.length) return;
			const recent = wvRecentRef.current;
			const pool = list.filter((it) => recent.indexOf("sticker:" + it.clip) < 0);
			const pickOne = pool.length ? pool : list;
			const it = pickOne[Math.floor(Math.random() * pickOne.length)];
			const recentNext = recent.concat("sticker:" + it.clip).slice(-6);
			wvRecentRef.current = recentNext;
			triggerWhisper(it.text, void 0, void 0, 4600, false, it.clip);
		};
		const playManualWebLine = (idx) => {
			const lines = wvIndexRef.current?.lines;
			const line = Array.isArray(lines) ? lines[idx] : null;
			if (line) playWebLine(line, void 0, "manual");
		};
		const webPatchPrefs = (next) => {
			if (webVoiceToggleValue() == null) return;
			webWritePrefs(next);
			setWvReady((v) => v + 1);
			/* 保存已经在 webWritePrefs 里做过一次，这里只应用界面，别重复写宿主（6.2sol 第十五批复核 2） */
			if (typeof next.skin === "string" && next.skin) applyWebSkin(next.skin, { persist: false });
			if (next.enabled === false) stopWebVoice();
		};
		const webLangLabel = (v) => v === "ja" ? "日本語" : v === "en" ? "English" : "中文";
		const webLangLeaves = (field) => [["zh", "中文"], ["ja", "日本語"], ["en", "English"]].map(([value, name]) => ({
			label: name,
			action: "web-voice-lang",
			field,
			value,
			hint: (wvPrefsRef.current || WEB_VOICE_DEFAULT)[field] === value ? "当前" : ""
		}));
		/** 原声台词：与桌面 buildMenuBranch 同结构 —— 分组 → 逐句点播 */
		const webLinesBranch = () => {
			const groups = (wvIndexRef.current && wvIndexRef.current.menu) || [];
			const lines = (wvIndexRef.current && wvIndexRef.current.lines) || [];
			const lang = (wvPrefsRef.current || WEB_VOICE_DEFAULT).menuLang || "zh";
			/* 和桌面一样「标题 + 正文摘要」：标题走字典（TITLE_I18N 已并进
			 * webLabels），hint 给该语言正文的前十几个字，好分辨是哪一句。 */
			const clip = (text, max) => {
				const s = String(text || "");
				return s.length > max ? s.slice(0, max) + "…" : s;
			};
			const lineTitle = (idx, title) => {
				if (lang === "zh") return String(title);
				const translated = webTr(String(title), lang);
				if (translated !== String(title)) return translated;
				const line = lines[idx];
				return clip(line && line.t ? (line.t[lang] || line.t.zh || "") : "", 16) || String(title);
			};
			const lineHint = (idx) => {
				const line = lines[idx];
				const text = line && line.t ? (line.t[lang] || line.t.zh || "") : "";
				return clip(text, lang === "zh" ? 11 : 14);
			};
			const children = groups.map((group) => ({
				label: String(group[0]),
				children: (group[1] || []).map((pair) => ({
					label: lineTitle(pair[1], pair[0]),
					hint: lineHint(pair[1]),
					action: "web-line",
					value: pair[1]
				}))
			})).filter((node) => node.children.length);
			return children.length ? {
				label: "原声台词",
				children
			} : null;
		};
		/** 夜间勿扰：时段内碎碎念自动闭嘴（手动点「原声台词」照常播），和桌面 buildQuietBranch 同结构 */
		const webQuietBranch = () => {
			const q = readWebQuiet();
			const presets = [[22 * 60, 7 * 60], [23 * 60, 8 * 60], [0, 9 * 60], [1 * 60, 10 * 60]];
			return {
				label: "夜间勿扰",
				hint: q.on ? "开 · " + webHm(q.start) + "–" + webHm(q.end) : "关",
				children: [{
					label: q.on ? "关闭勿扰" : "开启勿扰",
					hint: q.on ? "现在会说话" : "这段时间不主动开口",
					action: "web-quiet-toggle",
					value: "toggle"
				}, ...presets.map(([s, e]) => ({
					label: webHm(s) + "–" + webHm(e),
					hint: q.start === s && q.end === e ? "当前" : "",
					action: "web-quiet-preset",
					value: s + ":" + e
				})), {
					// 任意时段：跳进设置面板的「夜间勿扰」那一段，自己填时分（与桌面同文案）
					label: "自定义时段…",
					hint: "在设置面板里填时分",
					action: "web-panel",
					value: "quiet"
				}]
			};
		};
		/** 省电模式：30 秒无操作定格待机视频（和桌面 buildPowerBranch 同结构） */
		const webPowerBranch = () => {
			const on = !!readWebPower();
			return {
				label: "省电模式",
				hint: on ? "30 秒无操作定格" : "关",
				children: [{
					label: on ? "省电模式：开" : "省电模式：关",
					hint: "点一下切换",
					action: "web-power-toggle",
					value: "toggle"
				}]
			};
		};
		/** 真实物理：和桌面「真实物理：开/关」同一句文案，点一下切换 */
		const webPhysicsBranch = () => {
			const on = readWebPhysics();
			return {
				label: on ? "真实物理：开" : "真实物理：关",
				hint: "点一下切换",
				action: "web-physics-toggle",
				value: "toggle"
			};
		};
		/** 设置面板：和桌面新加的顶层「设置面板」同一个位置（语音包与素材之后） */
		const webPanelBranch = () => ({
			label: "设置面板",
			hint: "检查、勾选、修复都在这里",
			action: "web-panel",
			value: "voice"
		});
		/** 语音包与素材：和桌面 buildAssetsBranch 同结构（打开设置面板里那一节） */
		const webAssetsBranch = () => ({
			label: "语音包与素材",
			hint: "检查素材、缺了一键修复",
			children: [{
				label: "打开面板",
				hint: "在 DSH 里打开面板",
				action: "web-panel",
				value: "assets"
			}]
		});
		/** 待机动作：精选 / 全部动作 / 自己选（和桌面 buildIdleBranch 同结构） */
		const webIdleSkin = () => {
			const skins = wvIndexRef.current?.skins || [];
			const activeId = wvPrefsRef.current.skin || "official";
			return skins.findLast((sk) => sk.id === activeId) || skins[0];
		};
		const webIdleBranch = () => {
			const skin = webIdleSkin();
			const pref = readWebIdle();
			const children = [["curated", "精选（推荐）"], ["all", "当前形象全部动作"], ["custom", "自己选…"]].map(([v, label]) => ({
				label,
				hint: pref.mode === v ? "当前" : "",
				action: "web-idle-mode",
				value: v
			}));
			// 和桌面端一致：不在菜单里塞 82 个动作，直接打开设置面板的「待机动作」区，
			// 那里能搜索、能全选/全不选，勾了立刻生效。
			children.push({
				label: "选择动作…",
				hint: "打开设置面板",
				action: "web-panel",
				value: "idle"
			});
			return {
				label: "待机动作",
				hint: skin ? webIdleText(skin, (wvPrefsRef.current || WEB_VOICE_DEFAULT).menuLang || "zh") : "",
				children
			};
		};
		/** 原声碎碎念：开关 / 间隔 / 选台词（与桌面 buildWhisperBranch 同结构，间隔档位同一份） */
		/** 音量：静音开关 + 五档（和桌面 buildVolumeBranch 同结构）。 */
		const webVolumeBranch = () => {
			const cur = readWebVolume();
			return {
				label: "音量",
				hint: cur.muted ? "静音" : Math.round(cur.volume * 100) + "%",
				children: [
					{
						label: cur.muted ? "静音：开" : "静音：关",
						hint: "点一下切换",
						action: "web-mute",
						value: "toggle"
					},
					...[0.2, 0.4, 0.6, 0.8, 1].map((v) => ({
						label: Math.round(v * 100) + "%",
						hint: !cur.muted && Math.abs(v - cur.volume) < 0.001 ? "当前" : "",
						action: "web-volume",
						value: v
					})),
					{
						// 0–100% 任意值：跳进设置面板的「音量」那一段拖滑杆（与桌面同文案）
						label: "自定义音量…",
						hint: "在设置面板里拖 0~100%",
						action: "web-panel",
						value: "volume"
					}
				]
			};
		};
		const webWhisperBranch = () => {
			const voice = webVoiceToggleValue();
			const settings = { label: "选择台词…", hint: "打开设置面板", action: "web-panel", value: "voice" };
			if (voice == null) return {
				label: "原声碎碎念",
				children: [voice === undefined ? {
					label: "原声碎碎念：读取中", hint: "请稍后重新打开菜单", action: "web-voice-loading"
				} : {
					label: "原声碎碎念：未确认", hint: "重新读取", action: "web-voice-reread"
				}, settings]
			};
			const prefs = wvPrefsRef.current;
			const cur = Math.max(60, Math.min(180, Math.round(prefs.intervalSec || 90)));
			const intervals = [60, 75, 90, 105, 120, 150, 180];
			if (intervals.indexOf(cur) < 0) intervals.push(cur);
			intervals.sort((a, b) => a - b);
			return {
				label: "原声碎碎念",
				hint: "开关 / 间隔 / 选台词",
				children: [{
					label: voice ? "原声碎碎念：开" : "原声碎碎念：关",
					hint: "点一下切换",
					action: "web-voice-toggle"
				}, {
					label: "间隔",
					hint: cur + " 秒",
					children: intervals.map((sec) => ({
						label: sec + " 秒",
						action: "web-voice-interval",
						value: sec,
						hint: prefs.intervalSec === sec ? "当前" : ""
					}))
				}, settings]
			};
		};
		/** 菜单里接在「对话」后面的语音段：切换间隔 / 2D live 形象 / 语言 / 模型大小 / 天气
		*  —— 顺序与桌面 installMenu 往 chat 之后 splice 的那一串一致。 */
		const webVoiceBranches = (editable) => {
			const prefs = wvPrefsRef.current || WEB_VOICE_DEFAULT;
			const lang = prefs.menuLang || "zh";
			const city = (webCityRef.current || "").trim();
			const skins = (wvIndexRef.current && wvIndexRef.current.skins) || [];
			const activeSkin = skins.find((sk) => sk.id === (prefs.skin || "official"));
			/* 桌面 buildSkinBranch：只有一套形象时整项不出现 */
			const skinBranch = skins.length >= 2 ? {
				label: "2D live 形象",
				hint: activeSkin ? "当前：" + (activeSkin.name || activeSkin.id) : "",
				children: skins.map((sk) => ({
					label: sk.name || sk.id,
					action: "web-skin",
					value: sk.id,
					hint: (prefs.skin || "official") === sk.id ? "当前" : ""
				}))
			} : null;
			/* 桌面 installMenu 的 extras 顺序：音量 → 夜间勿扰 → 省电模式 → 待机动作 → 语音包与素材 */
			const volumeBranch = webVolumeBranch();
			const quietBranch = webQuietBranch();
			const powerBranch = webPowerBranch();
			const idleBranch = webIdleBranch();
			const assetsBranch = webAssetsBranch();
			const scale = typeof prefs.scale === "number" ? prefs.scale : 1;
			return [{
				label: "切换间隔",
				hint: webAnimDwellLabel(animDwellRef.current, lang),
				children: WEB_ANIM_DWELL_CHOICES.map((ms) => ({
					label: webAnimDwellLabel(ms, lang),
					action: "web-anim-interval",
					value: ms,
					hint: Math.abs(ms - animDwellRef.current) < 1 ? "当前" : ""
				}))
			}, ...(editable ? [...(skinBranch ? [skinBranch] : []), {
				label: "语言",
				hint: webLangLabel(prefs.voiceLang) + " / " + webLangLabel(prefs.subLang) + " / " + webLangLabel(prefs.menuLang),
				children: [
					{ label: "配音", hint: webLangLabel(prefs.voiceLang), children: webLangLeaves("voiceLang") },
					{ label: "字幕", hint: webLangLabel(prefs.subLang), children: webLangLeaves("subLang") },
					{ label: "菜单", hint: webLangLabel(prefs.menuLang), children: webLangLeaves("menuLang") },
					{ label: "打开设置", hint: "在 DSH 里打开面板", action: "web-panel", value: "lang" }
				]
			}, {
				label: "模型大小",
				hint: "x" + scale,
				children: [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3].map((k) => ({
					label: "x" + k,
					action: "web-size",
					value: Math.round(k * 100),
					hint: Math.abs(k - scale) < 0.001 ? "当前" : ""
				})).concat([{
					label: "打开设置",
					hint: "在 DSH 里打开面板",
					action: "web-panel",
					value: "scale"
				}])
			}] : []), {
				label: "天气",
				hint: city || "播报一次",
				children: [{
					label: "今天的天气",
					action: "web-weather",
					hint: city || "播报一次"
				}, {
					label: "重新定位",
					action: "web-weather-relocate",
					hint: "按网络重新认城市"
				}]
			}, volumeBranch, quietBranch, powerBranch, assetsBranch, ...(editable && webArchivedDraftCount() > 0 ? [{ label: "恢复上次的草稿", hint: "把切换存储前没保存的设置放回面板", action: "web-restore-drafts", value: "restore" }] : []), webPanelBranch(), idleBranch];
		};
		/* 页面里有她（web / both）就先把台词索引与偏好读进来：菜单要按偏好渲染。
		 * 但真正出声只在仅网页模式：桌面 helper 有自己的 sidecar，both 下双响会更吵。 */
		useEffect(() => {
			if (!isWebVisible(cfg.display)) return;
			let alive = true;
			/* 新一轮装载开始，先撤掉上一轮的「已就绪」。双端已经装载过 enabled:true 时，
			 * 切到仅网页若沿用旧就绪，旧偏好能在第 12 秒把热身放出去（6.2sol 第十二批复核）。 */
			const epoch = ++wvLoadEpochRef.current;
			setWvLoaded(false);
			/* 同一帧里排程 effect 还会读到旧的 wvLoaded，所以这里同时撤掉 ref 里的资格，
			 * 并把上一轮的热身与「被拦待补播」一起收掉：新偏好回来之前不该有任何声音（同 1、3）。 */
			wvLoadedRef.current = false;
			wvLoadedEpochRef.current = 0;
			wvBlockedRef.current = false;
			wvBlockedRevokeRef.current = null;
			wvLoadOpenRef.current = true;
			/* 装载前的草稿也记写入序号：提交时与装载期间的编辑走同一套确认过滤
			 * （6.2sol 第三十批复核 4）。 */
			{
				const dirtyNow = wvPrefsDirtyRef.current;
				if (dirtyNow) {
					const atLoadSnap = Object.create(null);
					/* 用编辑发生那一刻的序号：当前 writeSeq 可能已经被别的卡的更新写入占用了。 */
					const dseq = wvPrefsDirtySeqRef.current || {};
					for (const k in dirtyNow) atLoadSnap[k] = { value: dirtyNow[k], seq: dseq[k] };
					wvPrefsDirtyAtLoadRef.current = atLoadSnap;
				} else {
					wvPrefsDirtyAtLoadRef.current = null;
				}
			}
			wvPrefsEditsInLoadRef.current = null;
			/* 装载期间如果又完成了一笔保存确认，回包里的旧快照不能再盖掉较新的确认值（2.5.11 的真实接线）。 */
			const confirmAtStart = webPrefsShared.confirmSeq || 0;
			/* 这里不再清空脏表：双端装载期间关掉碎碎念、保存还没确认就切到仅网页时，
			 * 新一轮 GET 会带回旧 enabled:true，清了脏表就会把它重新打开（6.2sol 第十五批复核 1）。 */
			if (wvWarmupRef.current) window.clearTimeout(wvWarmupRef.current);
			wvWarmupRef.current = 0;
			wvWarmedRef.current = false;
			const closeLoad = () => {
				wvLoadOpenRef.current = false;
				wvPrefsDirtyAtLoadRef.current = null;
				wvPrefsEditsInLoadRef.current = null;
			};
			(async () => {
				const isCurrent = () => alive && epoch === wvLoadEpochRef.current;
				const indexReady = webLoadIndex();
				const hostReady = webProbePrefsHost(isCurrent, indexReady);
				const index = await indexReady;
				if (!index || !await hostReady || !isCurrent()) return;
				let res = await webFetchPrefs(isCurrent);
				// 同源请求排队可能耗尽首读期限。只补一次 v2 读取，不重放写入或协议错误。
				if (res?.timedOut && !webPrefsShared.lastSaved && isCurrent()) res = await webFetchPrefs(isCurrent);
				let out = webCommitPrefsSnapshot(res, { isCurrent, confirmAtStart });
				if (out.retry && isCurrent()) {
					if (out.retry === "scope" && (webPrefsShared.negotiated === "legacy" || res?.legacyProofExpired) &&
						!await webProbePrefsHost(isCurrent)) return;
					res = await webFetchPrefs(isCurrent);
					out = webCommitPrefsSnapshot(res, { isCurrent, confirmAtStart });
				}
				if (out.retry === "scope" || !isCurrent()) return;
				const prefs = out.prefs || webPrefsShared.lastSaved || { ...WEB_VOICE_DEFAULT, enabled: false };
				// 加载前和加载中都可能编辑同一字段。按编辑序号判断，避免旧响应覆盖刚改回原值的设置。
				const merged = { ...prefs };
				const { pendingStore, storeEpoch, writeSeq, confirmWriteSeq, pendingValues } = webPrefsShared;
				const inScope = (key) => !pendingStore || !Object.hasOwn(pendingStore, key) || pendingStore[key] === (storeEpoch || "");
				const applyEdits = (edits) => {
					for (const key in edits) {
						if (!inScope(key)) continue;
						const edit = edits[key];
						const seq = edit?.seq;
						const confirmed = confirmWriteSeq?.[key];
						if (Number.isFinite(seq) && (writeSeq[key] !== seq || (Number.isFinite(confirmed) && confirmed >= seq))) continue;
						merged[key] = edit && typeof edit === "object" && "value" in edit ? edit.value : edit;
					}
				};
				applyEdits(wvPrefsDirtyAtLoadRef.current);
				applyEdits(wvPrefsEditsInLoadRef.current);
				// 当前库的待确认字段跨卡片保留，最后覆盖装载结果。
				for (const key in pendingValues) {
					if (inScope(key)) merged[key] = pendingValues[key];
				}
				const mergedClosed = merged.enabled === false || webPrefsShared.lastSaved?.enabled === false;
				/* 读失败却报出更高版本时也要撤权：存储已换代，旧音频不能继续开口（6.2sol 第二十八批复核 1）。 */
				if (mergedClosed || out.newerRevOnReadFail) webSuspendAutoVoice();
				closeLoad();
				wvIndexRef.current = index;
				wvPrefsRef.current = merged;
				wvPrefsSnapshotRef.current = {
					rev: Number.isFinite(webPrefsShared.lastSavedRev) ? webPrefsShared.lastSavedRev : -1,
					storeEpoch: webPrefsShared.storeEpoch || "",
					snapshot: webPrefsShared.lastSaved,
					restoreSeq: webPrefsShared.restoreSeq || 0
				};
				wvLoadedRef.current = true;
				wvLoadedEpochRef.current = epoch;
				setWvLoaded(true);
				setWvReady((v) => v + 1);
				applyWebSkin(merged.skin || "official", { persist: false });
				webPrefsShared.unsaved = webPrefsHasPending();
				webPrefsNotify();
			})().finally(() => {
				if (alive && epoch === wvLoadEpochRef.current) {
					closeLoad();
					if (!wvLoadedRef.current) setWvReady((v) => v + 1);
				}
			});
			return () => {
				alive = false;
				closeLoad();
			};
		}, [cfg.display, wvLoadAttempt]);
		/* 共享语音开关翻回开启时（别页确认、旧卡确认晚到），本卡本地旧值不能永久挡住热身：
		 * 只在实际翻转时 bump 一次 wvReady 让排程重跑；保存状态变化不重置周期计时器
		 * （6.2sol 第二十八批复核 2）。 */
		useEffect(() => {
			let lastEnabled = webVoiceEnabled();
			/* 自动资格也会随共享快照/暂停标志变化：装载时因暂停提前返回的卡，
			 * 要在别卡解除暂停后重新拿到播报计时器（6.2sol 第二十八批复核 2）。 */
			let lastAllowed = webAutoVoiceAllowed();
			const fn = () => {
				const s = webPrefsShared;
				const now = webVoiceEnabled();
				const allowedNow = webAutoVoiceAllowed();
				/* 后台换库/新快照：活卡也要把共享确认快照整份并进来，不能只同步 enabled，
				 * 否则排程仍按旧库的间隔和语言开口（6.2sol 第三十七批复核 P2）。 */
				const snapRev = Number.isFinite(s.lastSavedRev) ? s.lastSavedRev : -1;
				const snapStore = s.storeEpoch || "";
				const savedStore = s.lastSavedStore || "";
				const marker = wvPrefsSnapshotRef.current;
				/* 用户显式恢复草稿时，本卡也要立刻用上恢复进 pendingValues 的字段
				 * （6.2sol 第四十三批复核 P2#1：已打开卡片没应用恢复的语言）。 */
				const restoreSeq = s.restoreSeq || 0;
				const restoreChanged = restoreSeq !== ((marker && marker.restoreSeq) || 0);
				/* 只有「内容确实属于当前存储」的快照才能记进已应用标记：换库时旧库 lastSaved
				 * 还在，不能把它记成新库的 rev 0，否则新库真正的 rev:0 快照会被跳过
				 * （6.2sol 第三十八批复核 P2-1）。 */
				const savedForCurrent = !!s.lastSaved && savedStore === snapStore;
				const storeMoved = snapStore !== (marker.storeEpoch || "");
				const snapshotChanged = savedForCurrent && (snapRev !== marker.rev || storeMoved ||
					(s.snapshotVersioned === false && !webSamePrefValue(s.lastSaved, marker.snapshot)));
				/* 空库确认：没有可用的当前库快照且存储已换，活卡回到默认值
				 * （6.2sol 第三十八批复核 P2-3）。 */
				const resetToDefault = !s.lastSaved && storeMoved;
				if (snapshotChanged || resetToDefault || restoreChanged) {
					const merged = snapshotChanged || resetToDefault
						? webNormalizePrefs(snapshotChanged ? s.lastSaved : null)
						: { ...wvPrefsRef.current };
					const pend = s.pendingValues;
					for (const k in pend) {
						if (s.pendingStore && Object.hasOwn(s.pendingStore, k) && s.pendingStore[k] !== snapStore) continue;
						merged[k] = pend[k];
					}
					wvPrefsRef.current = merged;
					if (snapshotChanged || resetToDefault) {
						marker.rev = snapshotChanged ? snapRev : -1;
						marker.storeEpoch = snapStore;
						marker.snapshot = snapshotChanged ? s.lastSaved : null;
					}
					marker.restoreSeq = restoreSeq;
				}
				if (now === lastEnabled && allowedNow === lastAllowed && !snapshotChanged && !resetToDefault && !restoreChanged) return;
				if (now !== lastEnabled) {
					lastEnabled = now;
					/* 把本卡旧值同步成共享有效值：别卡确认开启后，本卡不能继续拿旧关闭值挡排程。 */
					wvPrefsRef.current = { ...wvPrefsRef.current, enabled: now };
				}
				lastAllowed = allowedNow;
				setWvReady((v) => v + 1);
			};
			webPrefsListeners.add(fn);
			return () => {
				webPrefsListeners.delete(fn);
			};
		}, []);
		useEffect(() => {
			if (cfg.display !== "web" || !wvReady || !wvLoaded) return;
			/* 切模式的第一帧 wvLoaded 还是旧值 true：本轮资格没登记就一律不排（同 1） */
			if (!wvLoadedRef.current || wvLoadedEpochRef.current !== wvLoadEpochRef.current) return;
			/* 资格要读共享确认快照：别页刚关掉语音时，本卡上的旧值不能替它开口（6.2sol 第二十四批复核 P2-3）。 */
			/* 资格读共享快照：别页刚关掉语音时，本卡上的旧值不能替它开口（6.2sol 第二十五批复核 P2-3）。 */
			if (!webAutoVoiceAllowed()) return;
			/* 任务状态只用于「这次跳过」，绝不能进依赖数组：否则每推一次状态就把计时器清掉重排，
		 * 碎碎念会被无限推迟（实测 90 秒变十几分钟）。workStatusRef 在组件顶部每帧更新。 */
			const intervalSecNow = Math.max(60, Math.min(180, Math.round(wvPrefsRef.current.intervalSec || 90)));
			const interval = intervalSecNow * 1000;
			console.log("[dsh-pet] 碎碎念排程 间隔=" + interval / 1000 + "s");
			/* 热身那句不被「正在干活」挡掉：用户想听见它。
			 * 定时器存进 ref：音量、语言、静音这类操作会 bump wvReady 让本 effect 重跑，
			 * 重跑时不能把还没到点的热身清掉（6.2sol 第十批复核第 2 条）。 */
			if (!wvWarmedRef.current) {
				wvWarmedRef.current = true;
				wvWarmupRef.current = window.setTimeout(() => {
					wvWarmupRef.current = 0;
					/* 12 秒里可能切过模式、换过轮次、被关掉：到点还要再验一次（同 1） */
					if (!wvLoadedRef.current || wvLoadedEpochRef.current !== wvLoadEpochRef.current) return;
					if (!webAutoVoiceAllowed()) return;
					if (webInQuiet()) return;
					webAutoVoice("warmup", webSceneByClock());
				}, 12000);
			}
			const timer = window.setInterval(() => {
				if (!wvLoadedRef.current || wvLoadedEpochRef.current !== wvLoadEpochRef.current) return;
				if (!webAutoVoiceAllowed()) return;
				if (isActiveWork(workStatusRef.current)) return;
				if (webInQuiet()) return;
				webAutoVoice("interval", webSceneByClock());
			}, interval);
			return () => {
				window.clearInterval(timer);
			};
		}, [cfg.display, wvReady, wvLoaded]);
		/* 热身是「一次」的事，与周期播报分开清理：离开网页控制、或语音被关掉时才收掉，
		 * 并允许下次重新就绪时再排。调音量、切语言不碰它（6.2sol 第十批复核第 2 条）。 */
		useEffect(() => {
			if (cfg.display === "web" && webVoiceEnabled()) return;
			if (wvWarmupRef.current) window.clearTimeout(wvWarmupRef.current);
			wvWarmupRef.current = 0;
			wvWarmedRef.current = false;
			/* 交出网页自动语音控制：旧一轮的自动音频立刻失效，晚到的拒绝不再算「被拦」。
			 * 用户自己点播的原声（manual）不打断（6.2sol 第十五批复核 2）。 */
			wvAutoVoiceEpochRef.current += 1;
			if (wvAudioSourceRef.current === "auto") stopWebVoice();
		}, [cfg.display, wvReady]);
		/* 浏览器自动播放策略：热身那句可能被拦（无用户手势）。记下被拦状态，
		 * 下一次点按屏幕时补播一句，而不是一直沉默。 */
		useEffect(() => {
			if (cfg.display !== "web") return;
			const onGesture = () => {
				if (!wvBlockedRef.current) return;
				/* 关闭碎碎念、还在装载、或偏好没读到（自动播报暂停）时，不许借这次点按补播一句
				 * （6.2sol 第十三批复核 3；第十八批复核 P2-5：手势补播也在自动暂停范围内） */
				if (!wvLoadedRef.current || !webAutoVoiceAllowed()) {
					wvBlockedRef.current = false;
					wvBlockedRevokeRef.current = null;
					return;
				}
				/* 登记之后共享撤权号又变过：这次补播对应的音频早已作废，别补一句过期的
				 * （6.2sol 第二十八批复核 3）。手动点播登记 null，不参与这个比较。 */
				if (wvBlockedRevokeRef.current !== null && wvBlockedRevokeRef.current !== webPrefsShared.revokeSeq) {
					wvBlockedRef.current = false;
					wvBlockedRevokeRef.current = null;
					return;
				}
				wvBlockedRef.current = false;
				wvBlockedRevokeRef.current = null;
				webAutoVoice("gesture", webSceneByClock());
			};
			document.addEventListener("pointerdown", onGesture, { passive: true });
			return () => document.removeEventListener("pointerdown", onGesture);
		}, [cfg.display]);
		useEffect(() => {
			/* setup 显式恢复挂载标记：同一 effect 走 setup → cleanup → setup 重挂后，
			 * 重读和迟到的请求不能被上一次 cleanup 的 false 永久挡掉（6.2sol 第二十八批复核 1）。 */
			wvMountedRef.current = true;
			return () => {
				wvMountedRef.current = false;
				/* 卡片卸载：只撤销「本卡最后领、且仍然有效」的那张展示号。
				 * 无条件翻号会误伤同屏其他卡在途的播报（Astra 第五批复核第 3 条）。 */
				const g = webCardShowRef.current;
				if (g != null && ownsWebWeatherShow(g)) bumpWebWeatherShow();
				webDropStaleAudio();
				stopWebVoice();
				/* 卸载的卡不会再跑热身收尾 effect：这里要亲自把 12 秒热身收掉，否则老卡还能开口（6.2sol 第十一批复核 2） */
				if (wvWarmupRef.current) window.clearTimeout(wvWarmupRef.current);
				wvWarmupRef.current = 0;
				wvWarmedRef.current = false;
			};
		}, []);
		/* 省电模式：30 秒没动鼠标就把桌宠视频定格（桌面 pauseIdleVideos 的网页版） */
		useEffect(() => {
			if (cfg.display !== "web" || !webPowerOn) return;
			let timer = 0;
			let held = false;
			const videos = () => {
				const root = rootRef.current;
				const list = root ? root.querySelectorAll("video") : document.querySelectorAll("video");
				return Array.prototype.slice.call(list);
			};
			const hold = () => {
				if (held) return;
				held = true;
				videos().forEach((v) => {
					try {
						v.pause();
					} catch {}
				});
			};
			const resume = () => {
				if (!held) return;
				held = false;
				videos().forEach((v) => {
					try {
						const p = v.play();
						if (p && typeof p.catch === "function") p.catch(() => void 0);
					} catch {}
				});
			};
			const kick = () => {
				window.clearTimeout(timer);
				resume();
				timer = window.setTimeout(hold, 3e4);
			};
			const onVisible = () => {
				if (document.hidden) hold();
				else kick();
			};
			kick();
			window.addEventListener("mousemove", kick, { passive: true });
			window.addEventListener("pointerdown", kick, { passive: true });
			document.addEventListener("visibilitychange", onVisible);
			return () => {
				window.clearTimeout(timer);
				window.removeEventListener("mousemove", kick);
				window.removeEventListener("pointerdown", kick);
				document.removeEventListener("visibilitychange", onVisible);
				resume();
			};
		}, [cfg.display, webPowerOn]);
		useEffect(() => {
			const onResize = () => setCustomPos((prev) => prev ? { ...prev } : prev);
			window.addEventListener("resize", onResize);
			return () => window.removeEventListener("resize", onResize);
		}, []);
		const pickNext = () => {
			if (frozenRef.current) return;
			const animations = petAnims;
			const animationWeights = petWeights;
			const roll = Math.random();
			const k = rollKind(roll, animationWeights, { fixed: cfg.fixedEnabled });
			let kind;
			let next;
			if (k === "idle") {
				kind = "IDLE";
				next = pick(animations.idle, animRef.current);
				setAnim(next);
			} else if (k === "turn") {
				kind = "TURN";
				next = pick(animations.turn, animRef.current);
				setAnim(next);
			} else if (k === "move") {
				const moved = tryMove();
				if (moved === false) {
					const act = pickCategoryAction(animations.categories, animations.idle, facingRef.current, animRef.current);
					kind = act.id;
					next = act.name;
					setAnim(next);
				} else {
					kind = "MOVES";
					next = typeof moved === "string" ? moved : "移动进行中(不重播)";
				}
			} else {
				const act = pickCategoryAction(animations.categories, animations.idle, facingRef.current, animRef.current);
				kind = act.id;
				next = act.name;
				setAnim(next);
			}
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " facing=" + facingRef.current + " roll=" + roll.toFixed(4) + " -> [" + kind + "] " + next);
			setOnce(true);
			setSeq((s) => s + 1);
		};
		const resumeWorkStatusAnim = () => {
			if (frozenRef.current) return false;
			const ws = workStatusRef.current;
			if (!isActiveWork(ws)) return false;
			const pool = petAnims.events?.workStatus;
			if (!pool || pool.length === 0) return false;
			const idx = WORK_STATUS_INDEX[ws.state];
			const slot = pool[idx];
			if (slot === void 0) return false;
			const name = pickSlot(slot, animRef.current);
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " 互动结束恢复状态动画: " + name);
			setOnce(Array.isArray(slot) && slot.length > 1);
			setAnim(name);
			return true;
		};
		const stopDwell = () => {
			const dwell = dwellRef.current;
			if (!dwell) return;
			dwellRef.current = null;
			window.clearTimeout(dwell.timer);
			try { dwell.el.loop = false; } catch { /* ignore */ }
		};
		/** 从缓冲就绪开始计时。到点只解除循环，等这一遍自然结束再切换。 */
		const armDwell = (el) => {
			const ms = animDwellRef.current;
			if (!(ms > 0)) return;
			const dwell = { el };
			dwellRef.current = dwell;
			try { el.loop = true; } catch { /* 不支持原生循环时由 ended 重播 */ }
			dwell.timer = window.setTimeout(() => {
				if (dwellRef.current === dwell) stopDwell();
			}, ms);
		};
		const handleEnded = (e) => {
			const evEl = e && e.currentTarget;
			if (evEl && !evEl.classList.contains("is-front")) return;
			// 兜底重播仍属于同一次点播，等最后一遍结束再通知宿主。
			const dwell = dwellRef.current;
			if (dwell && !dragRef.current.active && !frozenRef.current) {
				try {
					dwell.el.currentTime = 0;
					dwell.el.play().catch(() => {
						if (dwellRef.current !== dwell) return;
						stopDwell();
						handleEnded(e);
					});
					return;
				} catch { stopDwell(); }
			}
			const donePlayback = playingPlaybackRef.current;
			if (donePlayback !== null) {
				playingPlaybackRef.current = null;
				reportPlayback(donePlayback, "ended");
			}
			if (dragRef.current.active || frozenRef.current) return;
			// 新动作加载中，旧片尾只结算自己的回执。加载失败才恢复自动切换。
			if (pendingRef.current) {
				pendingRef.current.frontEnded = true;
				return;
			}
			const animations = petAnims;
			const isEvent = isEventAnim(animations.events, animRef.current);
			if (isEvent && isActiveWork(workStatusRef.current)) {
				const nextWork = nextWorkStatusAnim(animations.events?.workStatus ?? [], animRef.current);
				if (nextWork !== null) {
					console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " workStatus 档内轮换: " + animRef.current + " -> " + nextWork);
					setOnce(true);
					setAnim(nextWork);
					setSeq((s) => s + 1);
					return;
				}
				if (poolIncludes(animations.events?.workStatus ?? [], animRef.current)) {
					console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " workStatus 循环续播: " + animRef.current);
					setOnce(false);
					setSeq((s) => s + 1);
					return;
				}
			}
			if (isEvent) {
				console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " 事件动画播完 ended anim=" + animRef.current + " ws=" + (workStatusRef.current && workStatusRef.current.state || "null"));
			} else if (animations.turn.includes(animRef.current)) {
				const next = facing === "left" ? "right" : "left";
				setFacing(next);
				facingRef.current = next;
			}
			if (isEvent || animations.drag.includes(animRef.current) || animations.clicks.includes(animRef.current)) {
				if (resumeWorkStatusAnim()) return;
				if (animations.idle.length) setAnim(pick(animations.idle, animRef.current));
				setOnce(true);
				setSeq((s) => s + 1);
				return;
			}
			pickNext();
		};
		const moveRef = useRef(null);
		const moveTokenRef = useRef(0);
		const pendingMoveRef = useRef(null);
		const customPosRef = useRef(customPos);
		customPosRef.current = customPos;
		const currentCenterX = () => {
			const cp = customPosRef.current;
			if (cp) return cp.rx * window.innerWidth;
			const rootEl = rootRef.current;
			if (rootEl) return rootEl.getBoundingClientRect().left + halfW;
			return window.innerWidth - 24 - halfW;
		};
		const currentCenterY = () => {
			const cp = customPosRef.current;
			if (cp) return cp.ry * window.innerHeight;
			const rootEl = rootRef.current;
			if (rootEl) return rootEl.getBoundingClientRect().top + halfH;
			return window.innerHeight - 20 - halfH;
		};
		const startMoveDrive = (el) => {
			const pm = pendingMoveRef.current;
			if (!pm || moveRef.current !== null) return;
			pendingMoveRef.current = null;
			const { startRatio, startYRatio, targetRatio, dir, totalRatio, leadSec, tailSec } = pm;
			const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 10.09;
			const travelWindow = Math.max(.1, duration - leadSec - tailSec);
			const token = ++moveTokenRef.current;
			const step = () => {
				if (moveTokenRef.current !== token) return;
				const t = el.currentTime || 0;
				const rootEl = rootRef.current;
				if (rootEl) {
					const W = window.innerWidth;
					const H = window.innerHeight;
					let ratioX;
					if (t <= leadSec) ratioX = startRatio;
					else if (t >= duration - tailSec) ratioX = targetRatio;
					else ratioX = startRatio + dir * totalRatio * ((t - leadSec) / travelWindow);
					const px = ratioX * W;
					const py = startYRatio * H;
					rootEl.style.left = px - halfW + "px";
					rootEl.style.top = py - halfH + "px";
					rootEl.style.right = "auto";
					rootEl.style.bottom = "auto";
				}
				if (t < duration - tailSec) moveRef.current = requestAnimationFrame(step);
				else {
					moveRef.current = null;
					setCustomPos({
						rx: targetRatio,
						ry: startYRatio
					});
				}
			};
			moveRef.current = requestAnimationFrame(step);
		};
		/** 尝试发起一次移动：占用中返回 true（不重播），无法移动返回 false，成功返回动作名（供日志显示具体动作）。
		*  preferredName 传入时固定使用该动画（右键菜单点播移动动画），否则与随机链一致随机从 moves.actions 选。 */
		const tryMove = (preferredName) => {
			if (moveRef.current !== null || pendingMoveRef.current || throwRef.current !== null) return true;
			const moves = petAnims.moves;
			const actions = moves.actions;
			if (!actions.length) return false;
			const chosen = preferredName ? actions.find((a) => a.name === preferredName) ?? null : actions[Math.floor(Math.random() * actions.length)];
			if (!chosen) return false;
			const mp = Object.assign({}, moves.default, chosen.params || {});
			const dir = facingRef.current === "right" ? 1 : -1;
			const W = window.innerWidth;
			const distScale = size / PET_REF_WIDTH;
			const plan = planMove({
				cx: currentCenterX(),
				cy: currentCenterY(),
				W,
				H: window.innerHeight,
				dir,
				minDist: mp.minDist * distScale,
				maxDist: mp.maxDist * distScale,
				margin: mp.margin,
				halfW,
				sideAllow
			});
			if (!plan) return false;
			pendingMoveRef.current = {
				...plan,
				dir,
				leadSec: mp.leadSec,
				tailSec: mp.tailSec
			};
			setOnce(true);
			setAnim(chosen.name);
			return chosen.name;
		};
		const stopMove = () => {
			pendingMoveRef.current = null;
			moveTokenRef.current++;
			if (moveRef.current !== null) {
				cancelAnimationFrame(moveRef.current);
				moveRef.current = null;
			}
			stopPosFollow();
		};
		/** 停止弹簧跟随（不碰 dragState：指针捕获期间由 pointerdown/up 独立管理） */
		const stopDragFollow = () => {
			dragFollowTokenRef.current++;
			if (dragFollowRef.current !== null) {
				cancelAnimationFrame(dragFollowRef.current);
				dragFollowRef.current = null;
			}
			dragTargetRef.current = null;
			dragVelRef.current = {
				vx: 0,
				vy: 0
			};
		};
		/** 停止抛掷（宠物在空中被抓住/点菜单/回家时立即定格在当前落点）。
		*  同时清速度状态 throwStateRef——否则「抓住后温柔放下」会残留最后一次飞行速度，
		*  静止的宠物点一下就误判为飞行中。点击积分用的飞行动态由 pointerdown 提前记录。 */
		const stopThrow = () => {
			throwTokenRef.current++;
			if (throwRef.current !== null) {
				cancelAnimationFrame(throwRef.current);
				throwRef.current = null;
			}
			throwStateRef.current = null;
		};
		/** rAF 弹簧跟随：包围盒朝拖拽目标（指针-抓取偏移）过阻尼追赶，抹平高频抖动 */
		const startDragFollow = (rootEl) => {
			if (dragFollowRef.current !== null) return;
			const token = ++dragFollowTokenRef.current;
			let last = performance.now();
			const step = () => {
				if (dragFollowTokenRef.current !== token) return;
				const target = dragTargetRef.current;
				if (!target) {
					dragFollowRef.current = null;
					return;
				}
				const now = performance.now();
				const dt = Math.min((now - last) / 1e3, 1 / 30);
				last = now;
				const vel = dragVelRef.current;
				let x = boxPxRef.current?.x ?? 0;
				let y = boxPxRef.current?.y ?? 0;
				vel.vx = springStep(vel.vx, x, target.x, dt, cfg.physics.throwPower);
				vel.vy = springStep(vel.vy, y, target.y, dt, cfg.physics.throwPower);
				x += vel.vx * dt;
				y += vel.vy * dt;
				// 弹簧过冲也不能越过视口边界（否则松手前就已经看不见了）
				const db2 = petDragBox();
				x = clampNum(x, db2.minX, db2.maxX);
				y = clampNum(y, db2.minY, db2.maxY);
				boxPxRef.current = {
					x,
					y
				};
				rootEl.style.left = x + "px";
				rootEl.style.top = y + "px";
				rootEl.style.right = "auto";
				rootEl.style.bottom = "auto";
				dragFollowRef.current = requestAnimationFrame(step);
			};
			dragFollowRef.current = requestAnimationFrame(step);
		};
		/** 抛掷驱动：重力 + 边缘反弹 + 落地摩擦，落定后提交 customPos（飞行中只改 DOM，避免逐帧 React 重渲染） */
		const startThrow = (px, py, vx, vy) => {
			stopDragFollow();
			stopMove();
			const bounds = throwBounds({
				W: window.innerWidth,
				H: window.innerHeight,
				size,
				sideAllow
			});
			const token = ++throwTokenRef.current;
			let state = {
				x: px,
				y: py,
				vx,
				vy
			};
			let last = performance.now();
			let prevGrounded = false;
			const rootEl = rootRef.current;
			const step = () => {
				if (throwTokenRef.current !== token) return;
				const now = performance.now();
				const dt = (now - last) / 1e3;
				last = now;
				const fallingVy = state.vy;
				const substeps = throwSubsteps(state.vx, state.vy, dt);
				let res = throwStep(state, dt / substeps, bounds, physicsNow);
				for (let i = 1; i < substeps && !res.atRest; i++) res = throwStep(res, dt / substeps, bounds, physicsNow);
				state = {
					x: res.x,
					y: res.y,
					vx: res.vx,
					vy: res.vy
				};
				throwStateRef.current = state;
				if (cfg.physics.petCollision) {
					const myBody = bodyPixelBox({
						x: state.x,
						y: state.y,
						size,
						bottomPad
					});
					for (const slotId of Object.keys(arena.current.slots)) {
						if (slotId === cfg.id) continue;
						const slot = arena.current.slots[slotId];
						const otherBox = slot.getBox();
						if (!otherBox) continue;
						const otherBody = bodyPixelBox({
							x: otherBox.x,
							y: otherBox.y,
							size: slot.size,
							bottomPad: slot.bottomPad
						});
						if (!rectsOverlap(myBody, otherBody)) continue;
						const vel = slot.getVel();
						const hit = collidePet({
							x: state.x,
							y: state.y,
							vx: state.vx,
							vy: state.vy,
							size
						}, {
							x: otherBox.x,
							y: otherBox.y,
							vx: vel.vx,
							vy: vel.vy,
							size: slot.size
						});
						if (hit) {
							state.vx = hit.fvx;
							state.vy = hit.fvy;
							throwStateRef.current = state;
							slot.onHit(hit.hvx, hit.hvy);
							break;
						}
					}
				}
				if (rootEl) {
					rootEl.style.left = res.x + "px";
					rootEl.style.top = res.y + "px";
					rootEl.style.right = "auto";
					rootEl.style.bottom = "auto";
				}
				boxPxRef.current = {
					x: res.x,
					y: res.y
				};
				customPosRef.current = {
					rx: (res.x + halfW) / window.innerWidth,
					ry: (res.y + halfH) / window.innerHeight
				};
				const grounded = res.y >= bounds.maxY - 1;
				if (res.bounced && grounded && !prevGrounded) {
					const frontEl = frontRef.current === 0 ? videoARef.current : videoBRef.current;
					if (frontEl) startSquash(frontEl, landingSquash(fallingVy));
				}
				prevGrounded = grounded;
				if (res.atRest) {
					throwRef.current = null;
					throwStateRef.current = null;
					setCustomPos(customPosRef.current);
					return;
				}
				throwRef.current = requestAnimationFrame(step);
			};
			throwRef.current = requestAnimationFrame(step);
		};
		/** 被撞回调（宠物间碰撞）：被其它飞行中宠物撞到 → 停当前动作，从落点以新初速抛出去（全复用现有物理） */
		const startThrowLatestRef = useRef(() => {});
		startThrowLatestRef.current = startThrow;
		/** 位置指令的跟随 rAF（spring 与 line 共用同一个句柄）。与拖拽跟手分开：拖拽没有终点
		*  （指针一直喂目标），这条有终点，收敛/到点后必须自己收掉，否则 rAF 永远转下去。 */
		const posFollowRef = useRef(null);
		const posFollowTokenRef = useRef(0);
		const stopPosFollow = () => {
			posFollowTokenRef.current++;
			if (posFollowRef.current !== null) {
				cancelAnimationFrame(posFollowRef.current);
				posFollowRef.current = null;
			}
		};
		/**
		* 执行一条位置指令：把宠物**中心**挪到归一化坐标 (rx, ry)。
		* `mode` 三选一——`instant` 一帧到位并提交 customPos；`spring` 走拖拽那套过阻尼弹簧；
		* `line` 在 `duration` 毫秒里**直线**走完（`duration <= 0` 等同 instant）。
		* 用户正按着宠物（`active` 含点击与拖拽）时**整拍丢弃**——手指底下的东西不该跑；
		* 这与动画链的守卫同一语义（见 handleEnded）。丢弃是静默的：接口早已回过 ok。
		*/
		const applyPositionCue = (rx, ry, mode, duration) => {
			if (dragRef.current.active) return;
			stopThrow();
			stopMove();
			const px = rx * window.innerWidth - halfW;
			const py = ry * window.innerHeight - halfH;
			const rootEl = rootRef.current;
			if (!rootEl || mode === "instant" || mode === "line" && duration <= 0) {
				boxPxRef.current = {
					x: px,
					y: py
				};
				setCustomPos({
					rx,
					ry
				});
				return;
			}
			const token = ++posFollowTokenRef.current;
			/** 落笔：写 ref + 四个 style（弹簧与直线两条路共用；原先是各写一遍） */
			const paint = (x, y) => {
				boxPxRef.current = {
					x,
					y
				};
				rootEl.style.left = x + "px";
				rootEl.style.top = y + "px";
				rootEl.style.right = "auto";
				rootEl.style.bottom = "auto";
			};
			if (mode === "line") {
				const from = boxPxRef.current ?? {
					x: px,
					y: py
				};
				const t0 = performance.now();
				const step$1 = () => {
					if (posFollowTokenRef.current !== token) return;
					const p = Math.min((performance.now() - t0) / duration, 1);
					if (p >= 1) {
						paint(px, py);
						posFollowRef.current = null;
						setCustomPos({
							rx,
							ry
						});
						return;
					}
					paint(from.x + (px - from.x) * p, from.y + (py - from.y) * p);
					posFollowRef.current = requestAnimationFrame(step$1);
				};
				posFollowRef.current = requestAnimationFrame(step$1);
				return;
			}
			let last = performance.now();
			const vel = {
				vx: 0,
				vy: 0
			};
			const step = () => {
				if (posFollowTokenRef.current !== token) return;
				const now = performance.now();
				const dt = Math.min((now - last) / 1e3, 1 / 30);
				last = now;
				let x = boxPxRef.current?.x ?? px;
				let y = boxPxRef.current?.y ?? py;
				vel.vx = springStep(vel.vx, x, px, dt, cfg.physics.throwPower);
				vel.vy = springStep(vel.vy, y, py, dt, cfg.physics.throwPower);
				x += vel.vx * dt;
				y += vel.vy * dt;
				paint(x, y);
				if (Math.abs(px - x) < .5 && Math.abs(py - y) < .5 && Math.abs(vel.vx) < 1 && Math.abs(vel.vy) < 1) {
					paint(px, py);
					posFollowRef.current = null;
					setCustomPos({
						rx,
						ry
					});
					return;
				}
				posFollowRef.current = requestAnimationFrame(step);
			};
			posFollowRef.current = requestAnimationFrame(step);
		};
		/**
		* 执行一条抛掷指令：角度（度，`0` = 正右，逆时针为正）+ 力度倍率 → 初速度，交给 startThrow。
		* 下游（重力 / 反弹 / 地面摩擦 / 落地 Q 弹 / 宠物间碰撞 / 落定提交位置）全是**既有行为**，
		* 本接口不引入任何新物理。不设死区：接口是明确命令，power 再小也照抛。
		*/
		const applyThrowCue = (angleDeg, power) => {
			if (dragRef.current.active) return;
			const { vx, vy } = throwVelocity(angleDeg, power);
			const box = boxPxRef.current ?? {
				x: currentCenterX() - halfW,
				y: currentCenterY() - halfH
			};
			startThrow(box.x, box.y, vx, vy);
		};
		const onPetHit = (vx, vy) => {
			stopMove();
			stopDragFollow();
			stopThrow();
			const bx = boxPxRef.current;
			let sx = 0;
			let sy = 0;
			if (bx) {
				sx = bx.x;
				sy = bx.y;
			} else {
				const r = rootRef.current?.getBoundingClientRect();
				if (r) {
					sx = r.left;
					sy = r.top;
				}
			}
			startThrowLatestRef.current(sx, sy, vx, vy);
		};
		useEffect(() => {
			const arenaSlots = arena.current.slots;
			arenaSlots[cfg.id] = {
				size,
				bottomPad,
				getBox: () => {
					if (boxPxRef.current) return boxPxRef.current;
					const r = rootRef.current?.getBoundingClientRect();
					return r ? {
						x: r.left,
						y: r.top
					} : null;
				},
				getVel: () => throwRef.current !== null && throwStateRef.current ? {
					vx: throwStateRef.current.vx,
					vy: throwStateRef.current.vy
				} : {
					vx: 0,
					vy: 0
				},
				onHit: onPetHit
			};
			return () => {
				delete arenaSlots[cfg.id];
			};
		}, [
			cfg.id,
			size,
			bottomPad,
			arena
		]);
		/** Q 弹挤压：前台视频垂直压扁（贴地锚定，transform-origin:bottom）再回弹；
		*  与桌面同构，曲线在 shared（squashScale）。depth = 下压幅度（点击固定 0.55；
		*  落地按冲击速度 landingSquash 动态取）。reduce-motion 时跳过。 */
		const startSquash = (el, depth = SQ_SQUASH) => {
			if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
			const token = ++squashTokenRef.current;
			if (squashRef.current !== null) cancelAnimationFrame(squashRef.current);
			const origin = el.style.transformOrigin;
			el.style.transformOrigin = "bottom";
			const t0 = performance.now();
			const step = () => {
				if (squashTokenRef.current !== token) return;
				const u = Math.min((performance.now() - t0) / SQ_DURATION_MS, 1);
				const scale = squashScale(u, depth);
				el.style.transform = (facingRef.current === "right" ? "scaleX(-1) " : "") + "scaleY(" + scale + ")";
				if (u < 1) squashRef.current = requestAnimationFrame(step);
				else {
					squashRef.current = null;
					el.style.transformOrigin = origin;
					el.style.transform = facingRef.current === "right" ? "scaleX(-1)" : "";
				}
			};
			squashRef.current = requestAnimationFrame(step);
		};
		const stopSquash = () => {
			squashTokenRef.current++;
			if (squashRef.current !== null) {
				cancelAnimationFrame(squashRef.current);
				squashRef.current = null;
			}
		};
		const facingRef = useRef(facing);
		facingRef.current = facing;
		/** 把提示框摆到光标右下（右边/下边装不下自动翻边并夹回视口内）。
		*  直接写 DOM style 而不走 React 状态：鼠标每动一下都更新状态会让整个 PetCard 重渲染，
		*  代价远大于这一次样式写入（root 的位置也是这么直接写的）。
		*  bounds 用视口——提示是 position:fixed，坐标就是 clientX/clientY 这一套。 */
		const placeTip = (clientX, clientY) => {
			const tipEl = tipRef.current;
			if (!tipEl) return;
			const viewport = document.documentElement;
			const p = tooltipPlacement({
				x: clientX,
				y: clientY
			}, {
				w: tipEl.offsetWidth,
				h: tipEl.offsetHeight
			}, {
				x: 0,
				y: 0,
				w: viewport.clientWidth,
				h: viewport.clientHeight
			}, size * TOOLTIP_GAP_RATIO);
			tipEl.style.left = p.x + "px";
			tipEl.style.top = p.y + "px";
		};
		/** 冻结 / 解冻的**实际动作**（只在真的翻转时做事：挂载那一次不动作，否则平白补播一段 idle） */
		const applyFreeze = (next) => {
			if (frozenRef.current === next) return;
			frozenRef.current = next;
			const el = frontRef.current === 0 ? videoARef.current : videoBRef.current;
			const stamp = "[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id;
			if (next) {
				stopMove();
				el?.pause();
				const interrupted = playingPlaybackRef.current;
				if (interrupted !== null) {
					playingPlaybackRef.current = null;
					reportPlayback(interrupted, "cancelled", "frozen");
				}
				console.log(stamp + " 占用锁生效：冻结（随机链停 + 当前动画暂停）");
				return;
			}
			console.log(stamp + " 占用锁解除：恢复");
			if (resumeWorkStatusAnim()) return;
			if (petAnims.idle.length) {
				setAnim(pick(petAnims.idle, animRef.current));
				setOnce(true);
				setSeq((s) => s + 1);
			}
		};
		useEffect(() => {
			if (lockTimerRef.current !== null) {
				window.clearTimeout(lockTimerRef.current);
				lockTimerRef.current = null;
			}
			const expiresAt = lock?.locked === true ? lock.expiresAt : 0;
			applyFreeze(expiresAt > Date.now());
			if (expiresAt <= Date.now()) return;
			lockTimerRef.current = window.setTimeout(() => {
				lockTimerRef.current = null;
				applyFreeze(false);
			}, Math.max(0, expiresAt - Date.now()));
			return () => {
				if (lockTimerRef.current !== null) {
					window.clearTimeout(lockTimerRef.current);
					lockTimerRef.current = null;
				}
			};
		}, [lockTick, lock]);
		const handlePointerDown = (e) => {
			if (e.button !== 0 || dragRef.current.active) return;
			if (frozenRef.current) {
				if (lockTimerRef.current !== null) {
					window.clearTimeout(lockTimerRef.current);
					lockTimerRef.current = null;
				}
				applyFreeze(false);
				postAction("/dsh-columbina-pet-7340/lock/release?pet=" + encodeURIComponent(cfg.id), { force: true });
			}
			const grabState = throwStateRef.current;
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " grab vx=" + (grabState ? Math.round(grabState.vx) : 0) + " vy=" + (grabState ? Math.round(grabState.vy) : 0) + " |v|=" + (grabState ? Math.round(Math.hypot(grabState.vx, grabState.vy)) : 0));
			pressScoreFiredRef.current = false;
			if (grabState) {
				const grabSpeed = Math.hypot(grabState.vx, grabState.vy);
				if (grabSpeed >= SCORE_MIN_SPEED) {
					const sc = clickScore(grabSpeed, size);
					pressScoreFiredRef.current = true;
					console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " click-score speed=" + Math.round(grabSpeed) + " size=" + size + " -> +" + sc);
					spawnScoreBurst(e.clientX, e.clientY);
					mountScorePopup({
						x: e.clientX,
						y: e.clientY,
						score: sc,
						speed: grabSpeed,
						size
					});
				}
			}
			stopThrow();
			stopDragFollow();
			stopMove();
			dragTrailRef.current = [];
			e.currentTarget.classList.add("dragging");
			e.currentTarget.setPointerCapture(e.pointerId);
			setTipOn(false);
			const rootEl = rootRef.current;
			let offX = 0;
			let offY = 0;
			if (rootEl) {
				const rr = rootEl.getBoundingClientRect();
				offX = e.clientX - (rr.left + rr.width / 2);
				offY = e.clientY - (rr.top + rr.height / 2);
				boxPxRef.current = {
					x: rr.left,
					y: rr.top
				};
			}
			const pressNow = performance.now();
			const sling = pressNow - lastPressAtRef.current < SLINGSHOT_DOUBLE_MS;
			lastPressAtRef.current = sling ? 0 : pressNow;
			const anchor = boxPxRef.current;
			const capture = new AbortController();
			const options = { capture: true, signal: capture.signal };
			// 窗外松手可能没有 pointerup，返回时落点也未必在宠物身上。
			window.addEventListener("pointermove", ev => {
				if (!(ev.buttons & 1)) handlePointerUp(ev);
			}, options);
			window.addEventListener("blur", handlePointerUp, { signal: capture.signal });
			dragRef.current = {
				active: true,
				hit: e.currentTarget,
				pointerId: e.pointerId,
				capture,
				dragging: false,
				sx: e.clientX,
				sy: e.clientY,
				offX,
				offY,
				lpTimer: null,
				sling,
				anchorX: anchor ? anchor.x + halfW : e.clientX,
				anchorY: anchor ? anchor.y + halfH : e.clientY
			};
			if (e.pointerType !== "mouse" && e.pointerType !== "pen") {
				const lpEl = e.currentTarget;
				const lpId = e.pointerId;
				const lpX = e.clientX;
				const lpY = e.clientY;
				dragRef.current.lpTimer = setTimeout(() => {
					dragRef.current.lpTimer = null;
					const dl = dragRef.current;
					if (!dl.active || dl.dragging) return;
					handlePointerUp({ type: "longpress", pointerId: lpId });
					pressScoreFiredRef.current = true;
					console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " -> [TOUCH-MENU]");
					lpEl.dispatchEvent(new MouseEvent("contextmenu", {
						bubbles: true,
						cancelable: true,
						view: window,
						clientX: lpX,
						clientY: lpY,
						button: 2
					}));
				}, 500);
			}
		};
		const handlePointerMove = (e) => {
			if (tipOn) placeTip(e.clientX, e.clientY);
			const d = dragRef.current;
			if (!d.active || e.pointerId !== d.pointerId) return;
			const dx = e.clientX - d.sx;
			const dy = e.clientY - d.sy;
			if (d.lpTimer && Math.hypot(dx, dy) > 8) {
				clearTimeout(d.lpTimer);
				d.lpTimer = null;
			}
			if (!d.dragging) {
				if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
				d.dragging = true;
				setDragging(true);
				setOnce(true);
				if (petAnims.drag.length) {
					const name = pick(petAnims.drag);
					console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " -> [DRAG] " + name);
					setAnim(name);
				}
			}
			const now = performance.now();
			dragTrailRef.current = trimTrail([...dragTrailRef.current, {
				t: now,
				x: e.clientX,
				y: e.clientY
			}], now);
			// 拖拽目标也夹在视口内：原实现不夹，宠物被拖出窗口时就直接飞出可见区（等同消失）。
			const db = petDragBox();
			dragTargetRef.current = {
				x: clampNum(e.clientX - d.offX - halfW, db.minX, db.maxX),
				y: clampNum(e.clientY - d.offY - halfH, db.minY, db.maxY)
			};
			const rootEl = rootRef.current;
			if (rootEl) startDragFollow(rootEl);
			const stageEl = stageRef.current;
			if (stageEl) stageEl.style.transform = "none";
		};
		const handlePointerUp = (e) => {
			const d = dragRef.current;
			if (!d.active || (e.pointerId != null && e.pointerId !== d.pointerId)) return;
			const cancelled = e.type !== "pointerup";
			d.capture.abort();
			if (d.lpTimer) {
				clearTimeout(d.lpTimer);
				d.lpTimer = null;
			}
			const wasDragging = d.dragging;
			d.active = false;
			d.dragging = false;
			const hit = d.hit;
			d.hit = null;
			hit.classList.remove("dragging");
			if (cancelled && hit.hasPointerCapture(d.pointerId)) hit.releasePointerCapture(d.pointerId);
			stopDragFollow();
			if (wasDragging) {
				justDraggedRef.current = true;
				setTimeout(() => {
					justDraggedRef.current = false;
				}, 100);
				setDragging(false);
				const stageEl = stageRef.current;
				if (stageEl) stageEl.style.transform = "translateY(" + bottomPad + "px)";
				if (!resumeWorkStatusAnim()) {
					if (petAnims.idle.length) setAnim(pick(petAnims.idle, animRef.current));
					setOnce(true);
				}
				const bx = boxPxRef.current;
				const db3 = petDragBox();
				const px = clampNum(bx ? bx.x : e.clientX - d.offX - halfW, db3.minX, db3.maxX);
				const py = clampNum(bx ? bx.y : e.clientY - d.offY - halfH, db3.minY, db3.maxY);
				// 丢失捕获时就地落下，不能把回窗的坐标当成一次抛掷。
				if (d.sling && !cancelled) {
					const pullX = px + halfW - d.anchorX;
					const pullY = py + halfH - d.anchorY;
					const dist = Math.hypot(pullX, pullY);
					const power = slingshotPower(dist, size);
					const v = slingshotVelocity(pullAngle(pullX, pullY), power, physicsNow.throwPower);
					dragTrailRef.current = [];
					console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " sling dist=" + Math.round(dist) + " power=" + power.toFixed(2) + " vx=" + Math.round(v.vx) + " vy=" + Math.round(v.vy));
					startThrow(px, py, v.vx, v.vy);
				} else {
					const vel = !cancelled && estimateReleaseVelocity(dragTrailRef.current, performance.now(), physicsNow);
					dragTrailRef.current = [];
					if (vel) {
						console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " release vx=" + Math.round(vel.vx) + " vy=" + Math.round(vel.vy) + " |v|=" + Math.round(Math.hypot(vel.vx, vel.vy)));
						startThrow(px, py, vel.vx, vel.vy);
					} else setCustomPos({
						rx: clampRatio((px + halfW) / window.innerWidth, halfW - petSide(), window.innerWidth),
						ry: clampRatio((py + halfH) / window.innerHeight, halfH, window.innerHeight)
					});
				}
			}
			if (cancelled) return;
			const hitRect = hit.getBoundingClientRect();
			if (e.clientX >= hitRect.left && e.clientX <= hitRect.right && e.clientY >= hitRect.top && e.clientY <= hitRect.bottom) {
				placeTip(e.clientX, e.clientY);
				setTipOn(true);
			}
		};
		useEffect(() => () => {
			const d = dragRef.current;
			d.capture?.abort();
			if (d.lpTimer) clearTimeout(d.lpTimer);
		}, []);
		const handleClick = () => {
			const d = dragRef.current;
			if (d.active || d.dragging || justDraggedRef.current) return;
			if (pressScoreFiredRef.current) {
				pressScoreFiredRef.current = false;
				stopThrow();
				stopMove();
				return;
			}
			stopThrow();
			stopMove();
			setOnce(true);
			if (!petAnims.clicks.length) return;
			const name = pick(petAnims.clicks);
			console.log("[dsh-pet] " + new Date().toTimeString().slice(0, 8) + " pet=" + cfg.id + " -> [CLICK] " + name);
			pendingSquashRef.current = true;
			setSeq((s) => s + 1);
			setAnim(name);
		};
		/** `keepFacing` = 调用方已**显式指定**朝向（POST /anim 的 facing）：跳过下面"文字类动画
		*  点播前强制朝左"那条镜像修正——显式值优先。右键菜单点播不传（保持原语义）。 */
		const handleMenuAction = (leaf$1, playbackId, keepFacing = false) => {
			if (leaf$1.action === "third-party") {
				const owner = leaf$1.owner ?? "";
				if (owner !== "") postAction("/dsh-columbina-pet-7340/menu/click", {
					owner,
					label: leaf$1.label,
					pet: cfg.id
				}).catch((e) => console.warn("[dsh-pet] 第三方菜单点击上报失败", e));
				return;
			}
			if (leaf$1.action === "usage") {
				const prefs = wvPrefsRef.current || WEB_VOICE_DEFAULT;
				setPanelOpen(false);
				usageCloseRef.current = openColumbinaUsage({
					base: WEB_VOICE_API, language: prefs.panelLang || prefs.menuLang,
					onOpen: open => { if (!open) usageCloseRef.current = null; }
				});
				return;
			}
			if (leaf$1.action === "show-balance") {
				console.info("[dsh-pet] 菜单查看余额 pet=" + cfg.id);
				postAction("/dsh-columbina-pet-7340/balance").then((ok) => {
					if (!ok) console.warn("[dsh-pet] 余额刷新动作未成功 pet=" + cfg.id);
				}).catch((e) => console.warn("[dsh-pet] 余额刷新异常", e));
				return;
			}
			if (leaf$1.action === "whisper") {
				console.info("[dsh-pet] 菜单触发碎碎念 pet=" + cfg.id);
				postAction("/dsh-columbina-pet-7340/whisper?pet=" + encodeURIComponent(cfg.id) + "&surface=web").then((ok) => {
					if (!ok) console.warn("[dsh-pet] 碎碎念手动触发失败 pet=" + cfg.id);
				}).catch((e) => console.warn("[dsh-pet] 碎碎念手动触发异常", e));
				return;
			}
			if (leaf$1.action === "chat") {
				if (chatRef.current) chatRef.current.close();
				const hitRect = stageRef.current?.querySelector(".dsh-pet-hit")?.getBoundingClientRect();
				chatRef.current = mountChatDialog({
					petId: cfg.id,
					baseUrl: "/dsh-columbina-pet-7340/chat",
					surface: "web",
					x: hitRect ? hitRect.right + 6 : window.innerWidth - 256,
					y: hitRect ? hitRect.top + 6 : 8,
					onSent: () => {
						console.info("[dsh-pet] 对话已发送 pet=" + cfg.id);
					},
					onClose: () => {
						chatRef.current = null;
					}
				});
				return;
			}
			if (leaf$1.action === "set-display") {
				const display = leaf$1.display;
				if (!display) return;
				console.info("[dsh-pet] 菜单切换显示位置 pet=" + cfg.id + " display=" + display);
				petBridge.write(() => writeMerged("pet-display", "POST", {
					id: cfg.id,
					display,
					source: "web-menu"
				})).catch((e) => console.warn("[dsh-pet] 显示位置切换失败", e));
				return;
			}
			if (leaf$1.action === "home") {
				stopThrow();
				stopMove();
				setCustomPos(null);
				return;
			}
			if (leaf$1.action === "web-panel") {
				usageCloseRef.current?.();
				setPanelSection(String(leaf$1.value || "voice"));
				setPanelOpen(true);
				return;
			}
			if (leaf$1.action === "web-sticker") {
				playWebSticker();
				return;
			}
			if (leaf$1.action === "web-mute") {
				const cur = readWebVolume();
				saveWebVolume({ ...cur, muted: !cur.muted });
				setWvReady((v) => v + 1);
				return;
			}
			if (leaf$1.action === "web-volume") {
				const value = Number(leaf$1.value);
				if (!Number.isFinite(value)) return;
				saveWebVolume({ volume: Math.min(1, Math.max(0, value)), muted: false });
				setWvReady((v) => v + 1);
				return;
			}
			if (leaf$1.action === "web-voice-loading") return;
			if (leaf$1.action === "web-voice-reread") {
				retryWebPrefs();
				return;
			}
			if (leaf$1.action === "web-quiet-toggle") {
				const q = readWebQuiet();
				saveWebQuiet({
					...q,
					on: !q.on
				});
				return;
			}
			if (leaf$1.action === "web-quiet-preset") {
				const parts = String(leaf$1.value || "").split(":");
				const s = Number(parts[0]);
				const e = Number(parts[1]);
				if (!Number.isFinite(s) || !Number.isFinite(e)) return;
				saveWebQuiet({
					on: true,
					start: s,
					end: e
				});
				return;
			}
			if (leaf$1.action === "web-power-toggle") {
				const next = !readWebPower();
				saveWebPower(next);
				setWebPowerOn(next);
				return;
			}
			if (leaf$1.action === "web-physics-toggle") {
				const next = !readWebPhysics();
				saveWebPhysics(next);
				setWebPhysicsOn(next);
				return;
			}
			if (leaf$1.action === "web-idle-mode") {
				const pref = readWebIdle();
				const mode = String(leaf$1.value || "");
				if (mode !== "curated" && mode !== "all" && mode !== "custom") return;
				saveWebIdle({
					...pref,
					mode
				});
				refreshWebIdle();
				return;
			}
			if (leaf$1.action === "web-weather") {
				speakWebWeather();
				return;
			}
			if (leaf$1.action === "web-weather-relocate") {
				relocateWebWeather();
				return;
			}
			if (leaf$1.action === "web-anim-interval") {
				const ms = Number(leaf$1.value);
				if (!Number.isFinite(ms)) return;
				writeWebAnimDwell(ms);
				animDwellRef.current = Math.max(0, Math.min(60000, Math.round(ms)));
				stopDwell();
				return;
			}
			if (leaf$1.action === "web-line") {
				playManualWebLine(Number(leaf$1.value));
				return;
			}
			if (!leaf$1.anim) return;
			if (!keepFacing && isNoMirrorAnimation(petAnims.categories, leaf$1.anim) && facingRef.current === "right") setFacing("left");
			if (petAnims.moves.actions.some((a) => a.name === leaf$1.anim) && tryMove(leaf$1.anim) !== false) {
				if (playbackId != null) reportPlayback(playbackId, "failed", "busy");
				return;
			}
			playRequested(leaf$1.anim, playbackId);
		};
		// 菜单独立挂在 body，直到点击才读取共享状态。保存时既要认原卡和原库，
		// 也要认打开时那个字段。另一卡刚编辑、尚未收到回包时，只有共享序号和草稿先变。
		const bindWebMenuAction = () => {
			const epoch = wvLoadEpochRef.current;
			const enabled = webVoiceToggleValue();
			const prefs = wvPrefsRef.current;
			const s = webPrefsShared;
			const { hostGen, storeEpoch, seq, rev } = s;
			const writes = { ...s.writeSeq };
			const archived = s.pendingArchived[storeEpoch];
			const current = (field) => {
				if (!wvMountedRef.current || epoch !== wvLoadEpochRef.current || hostGen !== s.hostGen || storeEpoch !== s.storeEpoch) return false;
				const voice = webVoiceToggleValue();
				if (enabled == null || voice == null) return false;
				// 只收到版本冲突，还没有对应的新快照，无法证明旧菜单的值仍然有效。
				if (s.rev !== rev && s.rev > s.lastSavedRev) return false;
				// 恢复涉及整批草稿，不能在新编辑或换桶后使用旧入口。
				if (!field) return archived && archived === s.pendingArchived[storeEpoch] && seq === s.seq && rev === s.rev;
				if (writes[field] !== s.writeSeq[field]) return false;
				if (field === "enabled") return enabled === voice;
				const pending = s.pendingStore[field] === storeEpoch && Object.hasOwn(s.pendingValues, field);
				return prefs[field] === wvPrefsRef.current[field] && (!pending || prefs[field] === s.pendingValues[field]);
			};
			// 需要保存的菜单项只从这里提交。面板有自己的实时装载状态，本地设置与手动点播仍走原入口。
			const patch = (field, value) => {
				if (current(field)) webPatchPrefs({ [field]: value });
			};
			return (leaf) => {
				if (leaf.action === "web-voice-toggle") {
					if (current("enabled")) toggleWebVoice();
					return;
				}
				if (leaf.action === "web-restore-drafts") {
					if (current() && webRestoreArchivedDrafts(storeEpoch) > 0) {
						setPanelSection("voice");
						setPanelOpen(true);
					}
					return;
				}
				if (leaf.action === "web-voice-lang") {
					const { field, value } = leaf;
					if ((field === "voiceLang" || field === "subLang" || field === "menuLang") &&
						(value === "zh" || value === "ja" || value === "en")) patch(field, value);
					return;
				}
				if (leaf.action === "web-skin") {
					if (leaf.value) patch("skin", String(leaf.value));
					return;
				}
				if (leaf.action === "web-voice-interval" || leaf.action === "web-size") {
					const value = Number(leaf.value);
					if (!Number.isFinite(value)) return;
					if (leaf.action === "web-size") patch("scale", value / 100);
					else patch("intervalSec", value);
					return;
				}
				handleMenuAction(leaf);
			};
		};
		const handleContextMenu = (e) => {
			const more = buildMoreBranch(menuItemsRef.current);
			/* 「网页端」的判定要看她是否真的画在页面里：display 为 web 和 both 都算。
			 * 以前写的是 display === "web"，于是「两者都显示」时网页那只会退回最初始那套精简菜单
			 * （没有语言/音量/勿扰/设置面板等分支），看起来像桌宠退回了老版本。 */
			const isWeb = isWebVisible(cfg.display);
			const voice = isWeb ? webVoiceBranches(webVoiceToggleValue() != null) : [];
			const linesBranch = isWeb ? webLinesBranch() : null;
			const whisperBranch = isWeb ? webWhisperBranch() : null;
			/* 顺序对齐桌面（runtime/electron-helper/voice/voice.js 的 installMenu / polishNode）：
			*  查看余额 → 用量中心 → 闲暇一下 · 表情包时刻（桌面那个顶栏「碎碎念」被改名改成这个）→ 对话 →
			*  [切换间隔 / 2D live 形象 / 语言 / 模型大小 / 天气] → 回到初始位置 → 显示位置 →
			*  动作 → 更多 → 原声台词 → 原声碎碎念。
			*  桌面独有的「打开网站 / 真实物理 / 重载配置」网页没有；网页独有的「设置面板」
			*  顶在桌面「重载配置」那一格（都是这一侧的维护入口）。 */
			const idleItem = isWeb ? {
				label: "闲暇一下 · 娅娅的表情包时刻",
				action: "web-sticker"
			} : {
				label: "碎碎念",
				action: "whisper"
			};
			const tools = [
				{
					label: "查看余额",
					action: "show-balance"
				},
				{ label: "用量中心", action: "usage" },
				idleItem,
				{
					label: "对话",
					action: "chat"
				},
				...voice,
				{
					label: "回到初始位置",
					action: "home"
				},
				webPhysicsBranch(),
				displayMenuBranch()
			];
			const tree = [
				...tools,
				...buildMenuTree(petAnims),
				...(more ? [more] : []),
				...(linesBranch ? [linesBranch] : []),
				...(whisperBranch ? [whisperBranch] : [])
			];
			if (!tree.length) return;
			e.preventDefault();
			e.stopPropagation();
			const d = dragRef.current;
			if (d.active || d.dragging || justDraggedRef.current) return;
			stopThrow();
			stopMove();
			if (menuRef.current) menuRef.current.close();
			const menuLangNow = (wvPrefsRef.current || WEB_VOICE_DEFAULT).menuLang || "zh";
			const finalTree = webTranslateTree(tree, menuLangNow);
			menuRef.current = mountContextMenu({
				tree: finalTree,
				x: e.clientX,
				y: e.clientY,
				onAction: bindWebMenuAction(),
				onClose: () => {
					if (menuRef.current) menuRef.current = null;
				}
			});
		};
		const sideAllow = HIT_BOX.x0 / 640 * size;
		const stageStyle = dragging ? { transform: "none" } : { transform: "translateY(" + bottomPad + "px)" };
		const rootStyle = customPos ? (() => {
			const rx = clampRatio(customPos.rx, Math.max(1, halfW - petSide()), window.innerWidth);
			const ry = clampRatio(customPos.ry, halfH, window.innerHeight);
			return {
				left: rx * window.innerWidth - halfW + "px",
				top: ry * window.innerHeight - halfH + "px",
				right: "auto",
				bottom: "auto"
			};
		})() : {};
		/** 点余额气泡：切换展开/收起，并把 10s 计时器重置一次
		*  （不重置的话，第 8 秒才点开就只剩 2 秒，"看完整信息"这个目的就落空了） */
		const toggleBalanceDetail = () => {
			setBalanceExpanded((v) => !v);
			if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
			bubbleTimerRef.current = window.setTimeout(() => setBubbleOn(false), BUBBLE_DURATION_MS);
		};
		const workTerminal = workStatus?.state === "success" || workStatus?.state === "error";
		const bubbleNode = (() => {
			/* 说话气泡优先：干活的进度气泡常年亮着，不能把原声台词的字幕挡掉 */
			/* 碎碎念字幕走 showWhisperSubtitle() 的独立浮层（见文件上方），这里不再重复渲染 */
			if (workTerminal && workBubbleOn && workText && cfg.workStatusEnabled) return h(WhisperBubble, {
				text: workText,
				on: workBubbleOn
			});
			if (bubbleOn && balance && (cfg.balanceEnabled || balanceManual)) return h(BalanceBubble, {
				state: balance,
				on: bubbleOn,
				expanded: balanceExpanded,
				onToggle: toggleBalanceDetail
			});
			if (workBubbleOn && workText && cfg.workStatusEnabled) return h(WhisperBubble, {
				text: workText,
				on: workBubbleOn
			});
			return null;
		})();
		const commonVideoProps = {
			muted: true,
			playsInline: true,
			autoPlay: true
		};
		const hitProps = {
			className: "dsh-pet-hit",
			style: {
				left: HIT_BOX.x0 / 640 * 100 + "%",
				top: HIT_BOX.y0 / 360 * 100 + "%",
				width: (HIT_BOX.x1 - HIT_BOX.x0) / 640 * 100 + "%",
				height: (HIT_BOX.y1 - HIT_BOX.y0) / 360 * 100 + "%"
			},
			onClick: handleClick,
			onPointerDown: handlePointerDown,
			onPointerMove: handlePointerMove,
			onPointerUp: handlePointerUp,
			onPointerCancel: handlePointerUp,
			onLostPointerCapture: handlePointerUp,
			onPointerEnter: (e) => {
				placeTip(e.clientX, e.clientY);
				setTipOn(true);
			},
			onPointerLeave: () => setTipOn(false),
			onContextMenu: handleContextMenu,
			"aria-label": cfg.name
		};
		return h("div", {
			ref: rootRef,
			className: "dsh-pet-root",
			"data-corner": corner,
			"data-facing": facing,
			style: Object.assign({
				"--dsh-pet-size": size + "px",
				"--dsh-pet-mx": margin.x + "px",
				"--dsh-pet-my": margin.y + "px",
				"--dsh-pet-font-bubble": fontPx.bubble + "px",
				"--dsh-pet-font-tip": fontPx.tip + "px"
			}, rootStyle),
			children: [
				bubbleNode,
				h("div", {
					ref: stageRef,
					className: "dsh-pet-stage",
					style: stageStyle,
					children: [
						h("video", Object.assign({}, commonVideoProps, {
							ref: videoARef,
							className: "dsh-pet-video is-front"
						})),
						h("video", Object.assign({}, commonVideoProps, {
							ref: videoBRef,
							className: "dsh-pet-video"
						})),
						h("div", hitProps)
					]
				}),
				panelOpen ? (() => {
					const node = h(WebSettingsPanel, {
						open: panelOpen,
						section: panelSection,
						onClose: () => setPanelOpen(false),
						index: wvIndexRef.current,
						prefs: wvPrefsRef.current || {},
						patch: webPatchPrefs,
						getVoiceEnabled: webVoiceToggleValue,
						onToggleVoice: toggleWebVoice,
						onRereadVoice: retryWebPrefs,
						onWeather: speakWebWeather,
						onRelocate: relocateWebWeather,
						city: webCityRef.current,
						onIdleChange: refreshWebIdle,
						onPreviewLine: playManualWebLine,
						onRetryBusy: (retry) => webWritePrefs(retry.patch, { busyRetry: retry }),
						onSaveRestored: () => {
							const restored = webRestoredPendingPatch();
							if (Object.keys(restored).length) webWritePrefs(restored, { restoring: true });
						}
					});
					return createPortal ? createPortal(node, document.body) : node;
				})() : null,
				h("div", {
					ref: tipRef,
					className: TOOLTIP_CLASS + (tipOn ? " is-on" : ""),
					"aria-hidden": "true",
					children: cfg.name
				})
			]
		});
	}
	/** 多开容器：一次拉取成品配置 → 拍平 → 渲染多个 PetCard */
	function PetMulti() {
		const [pets, setPets] = useState([]);
		const [ready, setReady] = useState(false);
		const arenaRef = useRef({ slots: {} });
		const [balance, setBalance] = useState(null);
		const [balanceTick, setBalanceTick] = useState(0);
		const [balanceNoticeTick, setBalanceNoticeTick] = useState(0);
		const [balanceManual, setBalanceManual] = useState(false);
		const noticeKeyRef = useRef(null);
		const applyBalanceRef = useRef(() => {});
		applyBalanceRef.current = (state, explicit) => {
			setBalance(state);
			setBalanceManual(explicit);
			if (state.ok) {
				setBalanceTick((t) => t + 1);
				return;
			}
			const { show, key } = decideBalanceNotice(state, noticeKeyRef.current, explicit);
			noticeKeyRef.current = key;
			if (show) setBalanceNoticeTick((t) => t + 1);
			if (state.reason !== "unsupported") console.error("[dsh-pet] 余额查询失败 reason=" + state.reason + (state.message ? " " + state.message : ""));
		};
		const [workStatus, setWorkStatus] = useState(null);
		const [workStatusTick, setWorkStatusTick] = useState(0);
		useEffect(() => {
			const family = pets[0]?.font?.family;
			if (family === void 0) return;
			document.documentElement.style.setProperty("--dsh-pet-font-family", fontStackOf(family));
		}, [pets]);
		const [sayTick, setSayTick] = useState(0);
		// 网页「只说一次」三件套：webIdsRef = 当前确认在网页展示的宠物；pendingSayRef = 尚未被消费的发言（每宠至多一条最新）；
		// sayGateRef 非空 = 有一轮配置正在取回：期间到达的 .say 先扣住，等新配置落地按资格结算，旧发言不因卡片重挂载复活。
		const webIdsRef = useRef(new Set());
		const pendingSayRef = useRef(new Map());
		const sayGateRef = useRef(null);
		/** 开始/继续等一轮配置。counter 是这轮状态帧里 sections.config 的序号；拿不到就是 null（不猜先后）。 */
		function armSayGate(counter) {
			const cur = sayGateRef.current?.counter;
			const next = typeof counter === "number" ? counter : null;
			const merged = typeof cur === "number" && typeof next === "number" ? Math.max(cur, next) : (typeof cur === "number" ? cur : next);
			sayGateRef.current = { counter: merged };
		}
		/** 新配置落地（读取提交或写入直提）：结算等待中的发言、换可见名单、撤门。 */
		function syncWebSayTargets(flattened) {
			const nextIds = new Set();
			for (const p of flattened) if (isWebVisible(p.display)) nextIds.add(p.id);
			const prevIds = webIdsRef.current;
			const gate = sayGateRef.current;
			let changed = false;
			for (const [petId, entry] of pendingSayRef.current) {
				if (!nextIds.has(petId)) {
					pendingSayRef.current.delete(petId);
					continue;
				}
				if (!entry.held) continue;
				// 一直可见的按正常顺序消费；刚回到网页的只认明确晚于这次返回配置的新发言；其余丢弃。
				const newer = gate !== null && typeof gate.counter === "number" && typeof entry.counter === "number" && entry.counter > gate.counter;
				if (prevIds.has(petId) || newer) {
					entry.held = false;
					changed = true;
				} else pendingSayRef.current.delete(petId);
			}
			webIdsRef.current = nextIds;
			sayGateRef.current = null;
			if (changed) setSayTick((t) => t + 1);
		}
		/** 状态帧里的一条 .say：等配置时先扣住；否则只放行当前确认在网页展示的宠物。 */
		function queueWebSay(petId, leaf) {
			const said = readSay(leaf);
			if (!said) return;
			if (sayGateRef.current !== null) {
				pendingSayRef.current.set(petId, { counter: leaf.counter, said, held: true });
				return;
			}
			if (!webIdsRef.current.has(petId)) return;
			pendingSayRef.current.set(petId, { counter: leaf.counter, said, held: false });
			setSayTick((t) => t + 1);
		}
		/** 卡片副作用里的一次性领取：须是当前那一条、没在等配置、宠物仍可见；旧闭包/重复执行拿不到第二次。 */
		function claimSay(petId, expected) {
			if (sayGateRef.current !== null) return null;
			if (!webIdsRef.current.has(petId)) return null;
			const cur = pendingSayRef.current.get(petId);
			if (!cur || cur !== expected || cur.held) return null;
			pendingSayRef.current.delete(petId);
			return cur.said;
		}
		useEffect(() => {
			/** 唯一填充点：host 成品聚合 → 渲染列表。初始加载与设置页保存/同步后重载都走这里——
			*  条目级字段（动画池/权重/刷新周期/物理参数/工作状态文案）只由 flattenConfigPets 吹入，
			*  容器不再自己拼任何字段（曾经的第二份补吹实现漏过 physics，导致新增/同步后拖不动）。 */
			const loader = createWebConfigLoader((merged) => {
				const flattened = flattenConfigPets(merged);
				petBridge.current = flattened;
				petBridge.template = merged.main.pets[0];
				notifyEnabled = merged.main.notificationsEnabled !== false;
				syncWebSayTargets(flattened);
				setPets(flattened);
				setReady(true);
			}, {
				refresh() {
					if (sayGateRef.current === null) sayGateRef.current = { counter: null };
				},
				abandon() {
					for (const [petId, entry] of pendingSayRef.current) if (entry.held) pendingSayRef.current.delete(petId);
					sayGateRef.current = null;
				}
			});
			petBridge.loader?.dispose();
			petBridge.loader = loader;
			loader.reload();
			return () => {
				loader.dispose();
				if (petBridge.loader === loader) petBridge.loader = null;
				pendingSayRef.current = new Map();
				webIdsRef.current = new Set();
				sayGateRef.current = null;
			};
		}, []);
		const visiblePets = pets.filter((p) => isWebVisible(p.display));
		const whisperIds = JSON.stringify(visiblePets.filter(p => p.whisperEnabled).map(p => p.id));
		useEffect(() => {
			if (ready) return watchWhisperView("/dsh-columbina-pet-7340/whisper-view", JSON.parse(whisperIds));
		}, [ready, whisperIds]);
		const [, setAnimCueTick] = useState(0);
		const animCueRef = useRef(Object.create(null));
		// 只撤下本次已结束的点播。旧回执不能拿走后来那条，也不清除普通动作。
		function finishAnimCue(petId, playbackId) {
			if (animCueRef.current[petId]?.playbackId === playbackId) delete animCueRef.current[petId];
		}
		const [posCueTick, setPosCueTick] = useState(0);
		const posCueRef = useRef({});
		const [throwCueTick, setThrowCueTick] = useState(0);
		const throwCueRef = useRef({});
		const [lockTick, setLockTick] = useState(0);
		const lockRef = useRef({});
		const menuItemsRef = useRef([]);
		useEffect(() => {
			if (!ready) return;
			const owner = new AbortController();
			let fallback;
			let baseline = null;
			let since;
			let longPoll = true;
			/** 应用一份 S：首拉只记基线，之后按 counter 变化逐个分发 */
			const applyState = (s) => {
				if (baseline === null) {
					baseline = flattenCounters(s);
					// 首帧恢复当前忙闲，不递增动作计数，也不重播旧气泡。
					const initialWork = s.sections.workStatus;
					if (initialWork) setWorkStatus(readWorkStatus(initialWork));
					menuItemsRef.current = readMenuItems(s.sections.menu?.data);
					if (s.sections.config?.counter) {
						armSayGate(s.sections.config.counter);
						petBridge.reload();
					}
					return;
				}
				const changes = takeChanged(s, baseline);
				// 先认配置这一轮的门，再分发同一帧里的宠物叶子：同帧「配置 20 + 消息 21」的消息要按门结算。
				for (const { path, leaf: leaf$1 } of changes) {
					if (path === "sections.config" && leaf$1.data !== null) armSayGate(leaf$1.counter);
				}
				for (const { path, leaf: leaf$1 } of changes) {
					if (leaf$1.data === null) continue;
					if (path === "sections.config") petBridge.reload();
					else if (path === "sections.balance") {
						const hit = readBalance(leaf$1);
						if (hit) applyBalanceRef.current(hit.state, hit.manual);
					} else if (path === "sections.workStatus") {
						const snap = readWorkStatus(leaf$1);
						if (snap) {
							setWorkStatus(snap);
							setWorkStatusTick((t) => t + 1);
						}
					} else if (path === "sections.notify") notifyFromFrame(leaf$1.data);
					else if (path === "sections.menu") menuItemsRef.current = readMenuItems(leaf$1.data);
					else if (path.startsWith("pets.") && path.endsWith(".say")) {
						const petId = path.slice(5, -4);
						queueWebSay(petId, leaf$1);
					} else if (path.startsWith("pets.") && path.endsWith(".anim")) {
						const petId = path.slice(5, -5);
						const hit = readAnim(leaf$1);
						if (hit) {
							// readAnim 为每条新指令创建独立对象，同名连续点播也会触发。
							animCueRef.current[petId] = hit;
							setAnimCueTick((t) => t + 1);
						}
					} else if (path.startsWith("pets.") && path.endsWith(".position")) {
						const petId = path.slice(5, -9);
						const hit = readPosition(leaf$1);
						if (hit) {
							posCueRef.current[petId] = {
								...hit,
								seq: (posCueRef.current[petId]?.seq ?? 0) + 1
							};
							setPosCueTick((t) => t + 1);
						}
					} else if (path.startsWith("pets.") && path.endsWith(".throw")) {
						const petId = path.slice(5, -6);
						const hit = readThrow(leaf$1);
						if (hit) {
							throwCueRef.current[petId] = {
								...hit,
								seq: (throwCueRef.current[petId]?.seq ?? 0) + 1
							};
							setThrowCueTick((t) => t + 1);
						}
					} else if (path.startsWith("pets.") && path.endsWith(".lock")) {
						const petId = path.slice(5, -5);
						const hit = readLock(leaf$1);
						if (hit) {
							lockRef.current[petId] = hit;
							setLockTick((t) => t + 1);
						}
					}
				}
			};
			const loop = async () => {
				while (!owner.signal.aborted) {
					let s = null;
					try {
						s = await fetchState(void 0, longPoll && since !== void 0 ? {
							since,
							timeoutMs: STATE_WAIT_MS
						} : void 0, owner.signal);
					} catch {}
					if (owner.signal.aborted) return;
					if (s) {
						longPoll = typeof s.counter === "number";
						if (longPoll) since = s.counter;
						applyState(s);
					}
					if (!s || !longPoll) await new Promise((r) => { fallback = setTimeout(r, STATE_FALLBACK_MS); });
				}
			};
			loop();
			return () => {
				owner.abort();
				clearTimeout(fallback);
			};
		}, [ready]);
		return ready ? visiblePets.map((p) => h(PetCard, {
			key: p.id,
			cfg: p,
			balance,
			balanceTick,
			balanceNoticeTick,
			balanceManual,
			workStatus,
			workStatusTick,
			say: pendingSayRef.current.get(p.id),
			sayTick,
			claimSay,
			animCue: animCueRef.current[p.id],
			finishAnimCue,
			posCue: posCueRef.current[p.id],
			posCueTick,
			throwCue: throwCueRef.current[p.id],
			throwCueTick,
			lock: lockRef.current[p.id],
			lockTick,
			menuItemsRef,
			arena: arenaRef
		})) : null;
	}
	return PetMulti;
}

//#endregion
//#region src/client/command-faces.ts
function installCommandFaces(commandUi, faces) {
	const original = commandUi.candidates;
	if (typeof original !== "function") {
		console.warn("[dsh-pet] 命令图标不可用：commandUi.candidates 缺失（命令本身仍可用，只是没有图标）");
		return () => {};
	}
	const patched = async (session, req) => {
		const rows = await original.call(commandUi, session, req);
		try {
			if (!Array.isArray(rows)) return rows;
			return rows.map((raw) => {
				if (raw === null || typeof raw !== "object") return raw;
				const row = raw;
				const face = faces.get(typeof row.name === "string" ? row.name : "");
				if (face === void 0 || row.icon !== void 0) return row;
				return {
					...row,
					label: face.label(),
					icon: face.icon
				};
			});
		} catch (error) {
			console.warn("[dsh-pet] 命令图标补丁异常，本次退回原始菜单行：" + (error instanceof Error ? error.message : String(error)));
			return rows;
		}
	};
	commandUi.candidates = patched;
	return () => {
		if (commandUi.candidates === patched) commandUi.candidates = original;
	};
}

//#endregion
//#region src/client/nav-icon.ts
/**
* 设置面板导航图标补丁 —— 把「桌宠配置」那一行的兜底齿轮换成指定图标。
*
* ## 为什么需要它
*
* DSH 设置面板的导航图标是**按分区 id 硬编码的白名单 + 兜底齿轮**，没有任何给第三方
* 分区配图标的入口：
*
*   · `dsh-client-ui-settings-general/lib/client.js` 的 `navIcon(id)`（:243-269）只认
*     account / models / agent-presets / plugins / archived-sessions 五个 id，其余
*     一律 `IconSettingsOutlineMedium` —— 源码注释原文就是 "unknown ids fall back
*     to the settings gear"；
*   · 导航行数据是 `ctx.slots.entries("settings.section")` 投影出来的
*     `{ id, order, label }`（同文件 :1023-1028），**没有图标位**；
*   · slot 契约里也没有：ui-slots 的 `KindOptions`（list 分支，:564-569）与
*     `StoredEntry.options`（:621-627）都只有 id / order / label / priority，
*     `settings.section` 的 owner props 只有 `{ close }`。
*
* `navIcon` 是 settings-general 模块内部的私有函数，外部拿不到引用，所以只能在
* **DOM 层**做：盯住设置面板（shell 用 `createPortal(..., document.body)` 直接挂在
* body 上）→ 按行标题认出我们那一行 → 打标记 → 用 CSS 盖住齿轮、画上我们的字形。
*
* ## 为什么是「打标记 + CSS」而不是「换掉那个 svg」
*
* 那个 `<svg>` 是 shell 的 React 节点。`replaceWith` 成自己的节点后，React 手里仍
* 攥着已脱离文档的旧 svg，那一行卸载时 React 会对它 `removeChild` →
* `NotFoundError` 直接崩。本模块**不动 DOM 结构**：只加一个 React 从不 diff 的
* `data-*` 属性，字形交给 `::before` + `mask` 画，React 全程无感。
*
* ## 认行只能靠标题文本
*
* 行里只有 id / order / label 三个字段，而投影到 DOM 的只有 label —— `<button>` 上
* 只有 class / aria-current / data-modal-autofocus，既没有 id 也没有 order。所以按标题
* 文本认。不能用 `:nth-child`：`account` 行是**条件出现**的（凭据存储后才注册），
* 位置会漂。
*
* ## 降级策略（保证绝不会把设置面板弄坏）
*
* 1. 环境缺 document / MutationObserver → 完全不装，只告警；
* 2. 图标渲不成 SVG（react-dom 不可用等）→ 完全不装，只告警（齿轮照旧）；
* 3. 认不出那一行 → 什么都不做（齿轮照旧），不报错；
* 4. 面板反复开关 → 观察者重新打标记，幂等。
*
* 将来 DSH 给 `settings.section` 加上 icon 选项后，删掉本模块与调用点即可。
*/
/** 注入的样式表去重标记（与宠物页面 / 设置页同一套 `data-plugin-css` 约定）。 */
const STYLE_TAG = "dsh-pet/nav-icon.css";
/** 打在目标行 `<button>` 上的标记属性：React 从不 diff 它，重渲染 / 切语言都不会掉。 */
const MARK = "data-dsh-pet-nav";
/** 设置面板根节点：shell 用 `createPortal(..., document.body)`（settings-general lib/client.js:341）。 */
const PANEL_SELECTOR = "[data-shortcut-modal=\"settings\"]";
/**
* 面板内部的类名来自 CSS Modules，**哈希前缀会随 DSH 构建变**（当前是 `VOzbGW_navList`），
* 但 `navList` / `navCell` / `navLabel` / `navIcon` 这些名字是源码里写死的
* （`"navIcon": "VOzbGW_navIcon"`），所以只匹配名字部分，不硬编码全名。
*/
const LIST_SELECTOR = "[class*=\"navList\"]";
const CELL_SELECTOR = "[class*=\"navCell\"]";
const LABEL_SELECTOR = "[class*=\"navLabel\"]";
function svgMaskUri(svg) {
	const source = svg.trim();
	if (source === "") return "";
	const namespaced = /<svg[^>]*\sxmlns=/i.test(source) ? source : source.replace(/<svg\b/i, "<svg xmlns=\"http://www.w3.org/2000/svg\"");
	return "url(\"data:image/svg+xml," + encodeURIComponent(namespaced.split("currentColor").join("#000")) + "\")";
}
/** 换字形用的 CSS：盖住齿轮，用 `::before` + mask 画上我们的图标。 */
function cssFor(glyph) {
	return [
		"/* 「桌宠配置」行的导航图标：见 dsh-pet/src/client/nav-icon.ts 的模块注释 */",
		"[" + MARK + "] [class*=\"navIcon\"]{display:none}",
		"[" + MARK + "]::before{content:\"\";flex:none;width:16px;height:16px;background-color:currentColor;-webkit-mask:" + glyph + " center/16px 16px no-repeat;mask:" + glyph + " center/16px 16px no-repeat}"
	].join("\n");
}
/** 注入样式表（只注入一次）。 */
function injectCss(doc, glyph) {
	if (doc.querySelector("style[data-plugin-css=\"" + STYLE_TAG + "\"]") !== null) return;
	const tag = doc.createElement("style");
	tag.dataset.plugin = "dsh-pet";
	tag.dataset.pluginCss = STYLE_TAG;
	tag.textContent = cssFor(glyph);
	doc.head.appendChild(tag);
}
/** 异常 → 单行文案（告警用）。 */
function describe(error) {
	return error instanceof Error ? error.message : String(error);
}
function installSectionNavIcon(target) {
	const doc = typeof document === "undefined" ? void 0 : document;
	const Observer = typeof MutationObserver === "undefined" ? void 0 : MutationObserver;
	if (doc === void 0 || Observer === void 0 || doc.body === null) {
		console.warn("[dsh-pet] 设置页导航图标不可用：缺少 document / body / MutationObserver（齿轮照旧）");
		return () => {};
	}
	let glyph;
	try {
		glyph = svgMaskUri(target.renderSvg());
	} catch (error) {
		console.warn("[dsh-pet] 设置页导航图标不可用：图标渲染失败（齿轮照旧）：" + describe(error));
		return () => {};
	}
	if (glyph === "") {
		console.warn("[dsh-pet] 设置页导航图标不可用：图标渲成了空 SVG（齿轮照旧）");
		return () => {};
	}
	injectCss(doc, glyph);
	let warned = false;
	/** 给面板里标题匹配的那一行打标记（幂等；已打过的不再读标题）。 */
	const markPanel = (panel) => {
		try {
			const wanted = target.label();
			if (wanted === "") return;
			const list = panel.querySelector(LIST_SELECTOR);
			if (list === null) return;
			for (const cell of list.querySelectorAll(CELL_SELECTOR)) {
				if (cell.getAttribute(MARK) !== null) continue;
				if (cell.querySelector(LABEL_SELECTOR)?.textContent === wanted) cell.setAttribute(MARK, "");
			}
		} catch (error) {
			if (!warned) {
				warned = true;
				console.warn("[dsh-pet] 设置页导航图标补丁异常，本次跳过（齿轮照旧）：" + describe(error));
			}
		}
	};
	let watched;
	let panelObserver;
	const sync = () => {
		const panel = doc.querySelector(PANEL_SELECTOR);
		if (panel === null) {
			panelObserver?.disconnect();
			panelObserver = void 0;
			watched = void 0;
			return;
		}
		markPanel(panel);
		if (panel === watched) return;
		panelObserver?.disconnect();
		watched = panel;
		panelObserver = new Observer(() => {
			markPanel(panel);
		});
		panelObserver.observe(panel, {
			childList: true,
			subtree: true
		});
	};
	sync();
	const bodyObserver = new Observer(sync);
	bodyObserver.observe(doc.body, { childList: true });
	return () => {
		bodyObserver.disconnect();
		panelObserver?.disconnect();
	};
}

//#endregion
//#region src/client/app.ts
function makeFactory() {
	return (require) => {
		const module = { exports: {} };
		const react = require("react");
		const { useEffect, useRef, useState, useCallback } = react;
		const { jsx: h } = require("react/jsx-runtime");
		let primitives;
		try {
			primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		} catch (error) {
			console.warn("[dsh-pet] 图标模块不可用：" + (error instanceof Error ? error.message : String(error)));
		}
		let renderIconSvg;
		let portalFn = null;
		try {
			const { createRoot } = require("react-dom/client");
			const { flushSync, createPortal } = require("react-dom");
			portalFn = typeof createPortal === "function" ? createPortal : null;
			renderIconSvg = (icon) => {
				const holder = document.createElement("div");
				const root = createRoot(holder);
				try {
					flushSync(() => root.render(h(icon, { size: 16 })));
					return holder.innerHTML;
				} finally {
					root.unmount();
				}
			};
		} catch (error) {
			console.warn("[dsh-pet] 图标渲染器不可用（react-dom 缺失）：" + (error instanceof Error ? error.message : String(error)));
		}
		const PetMulti = makePetUI({
			h,
			useState,
			useEffect,
			useRef,
			createPortal: portalFn
		});
		const name = "pet";
		const inject = [
			"slots",
			"locale",
			"connection",
			"remote",
			"remote.commands",
			"commandUi"
		];
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "dsh-pet: dictionaries");
			const t = ctx.locale.bind(NS);
			ctx.provide("petApi7340", {
				pose: readPose,
				progress: readProgress
			});
			ctx.effect(() => initNotify({ openSession: (sessionId) => ctx.get?.("uiWorkspace")?.openSession?.(sessionId) }), "dsh-pet: notifications");
			ctx.effect(() => {
				const commandUi = ctx.get?.("commandUi");
				if (!commandUi || typeof commandUi.decorate !== "function") {
					console.warn("[dsh-pet] 命令选择框不可用：commandUi 服务缺失（/pet 仍可手输 id 或名字）");
					return () => {};
				}
				return commandUi.decorate({
					name: "pet",
					available: () => true,
					ui: {
						kind: "popupSelect",
						options: async () => petBridge.current.map((p) => ({
							id: p.id,
							label: p.name || p.id,
							detail: (p.assetRoot && p.assetRoot !== p.id ? p.assetRoot + " / " : "") + p.id
						})),
						onSelect: async (option, session) => {
							await ctx.remote?.commands?.execute(session.sessionId, "/pet " + option.id, []);
						}
					}
				});
			}, "dsh-pet: /pet picker");
			ctx.effect(() => {
				const commandUi = ctx.get?.("commandUi");
				const icons = primitives;
				if (commandUi === void 0 || icons === void 0) {
					console.warn("[dsh-pet] 命令图标不可用（命令本身仍可用，只是没有图标）");
					return () => {};
				}
				return installCommandFaces(commandUi, new Map([
					["chat", {
						label: () => t("cmd.chat"),
						icon: icons.IconQueueOutlineRegular
					}],
					["pet", {
						label: () => t("cmd.pet"),
						icon: icons.IconUsersOutlineRegular
					}],
					["balance", {
						label: () => t("cmd.balance"),
						icon: icons.IconGaugeOutlineRegular
					}]
				]));
			}, "dsh-pet: command faces");
			ctx.effect(() => {
				const renderIcon = renderIconSvg;
				const icon = primitives?.IconSlidersTwoOutlineMedium;
				if (renderIcon === void 0 || icon === void 0) {
					console.warn("[dsh-pet] 设置页导航图标不可用（那一行仍是齿轮）");
					return () => {};
				}
				return installSectionNavIcon({
					label: () => t("nav"),
					renderSvg: () => renderIcon(icon)
				});
			}, "dsh-pet: settings nav icon");
			ctx.slots.inject("shell.overlay", function* () {
				yield ctx.slots.register({
					name: "shell.overlay",
					id: "pet",
					order: 1e3
				}, () => h(PetMulti, {}));
			});
			const PetConfigSection = makePetConfigSection({
				h,
				useState,
				useEffect,
				useRef,
				useCallback,
				t,
				createPortal: portalFn
			});
			ctx.slots.inject("settings.section", function* () {
				yield ctx.slots.register({
					name: "settings.section",
					id: "pet-config",
					order: 30,
					label: () => t("nav"),
					inject: () => ({ t })
				}, PetConfigSection);
			});
		}
		module.exports = {
			apply,
			inject,
			name
		};
		return module.exports;
	};
}

//#endregion
//#region src/client/index.ts
if (clientRegistration === undefined || clientRegistration === null) {
	console.warn("[dsh-pet] 模块加载器不可用：桌宠的网页半没有注册");
} else {
	try {
		clientRegistration.load({
			id: "dsh-columbina-pet",
			factory: makeFactory()
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (!/duplicate/i.test(message)) throw error;
		console.warn("[dsh-pet] 同一个 id 的模块已经注册过，忽略这次重复注册：" + message);
	}
}

//#endregion
})();
