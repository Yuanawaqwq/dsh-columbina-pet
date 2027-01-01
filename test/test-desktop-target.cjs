// A1：桌面目标值与比较（纯函数、零依赖）。
// 旧代码没有 lib/host/desktop-target.js、也没有宿主侧行为比较值，本文件先以“模块/导出缺失”红；
// 行为红灯见 test/_fixtures/desktop-route-probe.cjs：旧入口对同值 POST /pet-display 再起第二只助手（starts=2）。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

let mod;
let target;
let config;
const load = async () => {
	mod = await import(pathToFileURL(path.join(__dirname, "../lib/host/desktop-target.js")).href);
	target = mod.buildDesktopTarget;
	config = await import(pathToFileURL(path.join(__dirname, "../lib/host/config.js")).href);
};

const pet = (id, size, display, extra = {}) => ({ id, name: id, size, display, ...extra });

test("isDesktopVisible 只认 desktop/both", () => {
	assert.equal(mod.isDesktopVisible("desktop"), true);
	assert.equal(mod.isDesktopVisible("both"), true);
	assert.equal(mod.isDesktopVisible("web"), false);
	assert.equal(mod.isDesktopVisible("none"), false);
	assert.equal(mod.isDesktopVisible("float"), false);
	assert.equal(mod.isDesktopVisible(void 0), false);
});

test("buildDesktopTarget：按 main→side 与宠物数组顺序，不排序；menu 含网页与隐藏", () => {
	const merged = {
		main: { pets: [
			pet("zeta", 300, "desktop"),
			pet("alpha", 300, "web"),
			pet("mid", 222, "both")
		] },
		side: { pets: [
			pet("z-side", 300, "both"),
			pet("n-side", 100, "none"),
			pet("a-side", 310, "desktop")
		] }
	};
	const t = target(merged);
	assert.deepEqual(t.windows, [
		{ id: "zeta", size: 300 },
		{ id: "mid", size: 222 },
		{ id: "z-side", size: 300 },
		{ id: "a-side", size: 310 }
	]);
	assert.deepEqual(t.menu, [
		{ id: "zeta", name: "zeta", display: "desktop" },
		{ id: "alpha", name: "alpha", display: "web" },
		{ id: "mid", name: "mid", display: "both" },
		{ id: "z-side", name: "z-side", display: "both" },
		{ id: "n-side", name: "n-side", display: "none" },
		{ id: "a-side", name: "a-side", display: "desktop" }
	]);
	assert.ok(Array.isArray(t.shape) && t.shape.length === 2);
});

test("两只同尺寸不同 id 必须可区分（窗口、名单、shape、决策）", () => {
	const a = target({ main: { pets: [pet("zeta", 300, "desktop")] } });
	const b = target({ main: { pets: [pet("alpha", 300, "desktop")] } });
	assert.notDeepEqual(a.windows, b.windows);
	assert.notDeepEqual(a.menu, b.menu);
	assert.notDeepEqual(a.shape, b.shape);
	assert.equal(mod.classifyDesktopChange(a, b, { live: true, allowSameTargetKeep: true, trayTrusted: true }), "replace");
});

test("只有网页 / 空集合 → windows 为空，classify 必为 stop（空目标优先于 force/live）", () => {
	const onlyWeb = target({ main: { pets: [pet("alpha", 300, "web"), pet("n", 120, "none")] } });
	assert.deepEqual(onlyWeb.windows, []);
	assert.equal(onlyWeb.menu.length, 2);
	const applied = target({ main: { pets: [pet("main", 462, "desktop")] } });
	assert.equal(mod.classifyDesktopChange(applied, onlyWeb, { live: true, force: true }), "stop");
	assert.equal(mod.classifyDesktopChange(applied, onlyWeb, { live: true, disposed: true }), "stop");
	const empty = target({});
	assert.deepEqual(empty.windows, []);
	assert.deepEqual(empty.menu, []);
	assert.equal(mod.classifyDesktopChange(applied, empty, { live: true }), "stop");
	assert.equal(mod.classifyDesktopChange(null, onlyWeb, { live: false }), "stop");
	// 未知枚举从严：不当作桌面，也不折成 desktop
	const weird = target({ main: { pets: [pet("main", 462, "desktop"), pet("odd", 200, "floating")] } });
	assert.deepEqual(weird.windows, [{ id: "main", size: 462 }]);
	assert.equal(target({ main: { pets: [pet("odd", 200, "floating")] } }).windows.length, 0);
});

test("classify 基本判定顺序：已释放/空→stop，force→replace，无活进程→start，未确认同值→replace，确认后 keep", () => {
	const merged = { main: { pets: [pet("main", 462, "desktop", { whisperPrompt: "晚安" })] } };
	const a = target(merged);
	assert.equal(mod.classifyDesktopChange(null, a, { live: false }), "start");
	assert.equal(mod.classifyDesktopChange(a, a, { live: false }), "start");
	assert.equal(mod.classifyDesktopChange(a, a, { live: true }), "replace");
	assert.equal(mod.classifyDesktopChange(a, a, { live: true, force: true, allowSameTargetKeep: true, trayTrusted: true }), "replace");
	assert.equal(mod.classifyDesktopChange(a, target(merged), { live: true, allowSameTargetKeep: true, trayTrusted: true }), "keep");
	assert.equal(mod.classifyDesktopChange(a, target(merged), { live: true, allowSameTargetKeep: true, trayTrusted: true, coldStart: true }), "replace");
	assert.equal(mod.classifyDesktopChange(a, target(merged), { live: true, allowSameTargetKeep: true, trayTrusted: false }), "replace");
	assert.equal(mod.classifyDesktopChange(a, target(merged), { live: true, trayTrusted: true }), "replace");
	// 缺 shape 的旧值不可确认等价，宁可 replace
	assert.equal(mod.classifyDesktopChange({ windows: a.windows, menu: a.menu }, a, { live: true, allowSameTargetKeep: true, trayTrusted: true }), "replace");
});

test("desktop↔both 只折叠 shape：窗口不变、名单变化；A 阶段 replace，B5 条件齐备才 refreshDisplay", () => {
	const mk = (display) => ({ main: { pets: [pet("main", 462, display, { whisperPrompt: "晚安" })] } });
	const desk = target(mk("desktop"));
	const both = target(mk("both"));
	assert.deepEqual(desk.windows, both.windows);
	assert.deepEqual(desk.shape, both.shape);
	assert.notDeepEqual(desk.menu, both.menu);
	assert.equal(desk.menu[0].display, "desktop");
	assert.equal(both.menu[0].display, "both");
	assert.equal(mod.classifyDesktopChange(desk, both, { live: true }), "replace");
	assert.equal(mod.classifyDesktopChange(desk, both, { live: true, allowSameTargetKeep: true, trayTrusted: true }), "replace");
	assert.equal(mod.classifyDesktopChange(desk, both, { live: true, allowMenuRefresh: true, trayTrusted: true, coldStart: false }), "refreshDisplay");
	assert.equal(mod.classifyDesktopChange(desk, both, { live: true, allowMenuRefresh: true, trayTrusted: true, coldStart: true }), "replace");
	assert.equal(mod.classifyDesktopChange(desk, both, { live: true, allowMenuRefresh: true, trayTrusted: false }), "replace");
	assert.equal(mod.classifyDesktopChange(desk, both, { live: true, allowMenuRefresh: true, trayTrusted: true, force: true }), "replace");
	assert.equal(mod.classifyDesktopChange(both, desk, { live: true, allowMenuRefresh: true, trayTrusted: true }), "refreshDisplay");
});

test("只改一个字段就不能复用：尺寸、顺序、未知字段、字体、位置、人设、语音、可见名单", () => {
	const base = () => ({ main: { pets: [
		pet("a", 300, "desktop", { whisperPrompt: "一", whisperEnabled: true, font: { family: "A", scale: 1 }, position: { corner: "top-left", marginX: 1 }, voice: "v1", futureField: { deep: [1, 2] } }),
		pet("b", 200, "desktop", { whisperPrompt: "二" })
	] } });
	const t0 = target(base());
	const keepFlags = { live: true, allowSameTargetKeep: true, allowMenuRefresh: true, trayTrusted: true };
	const cases = [
		["尺寸", (m) => { m.main.pets[0].size = 301; }],
		["顺序", (m) => { m.main.pets.reverse(); }],
		["名字", (m) => { m.main.pets[0].name = "新名字"; }],
		["人设", (m) => { m.main.pets[0].whisperPrompt = "三"; }],
		["语音开关", (m) => { m.main.pets[0].whisperEnabled = false; }],
		["字体", (m) => { m.main.pets[0].font.family = "B"; }],
		["位置", (m) => { m.main.pets[0].position.marginX = 2; }],
		["未来字段", (m) => { m.main.pets[0].futureField.deep[1] = 3; }],
		["宠物新增/名单", (m) => { m.main.pets.push(pet("c", 100, "web")); }],
		["display web→none", (m) => { m.main.pets.push(pet("c", 100, "web")); }],
		["display 未知枚举", (m) => { m.main.pets[0].display = "floating"; }]
	];
	for (const [label, mutate] of cases) {
		const m = base();
		mutate(m);
		const t = target(m);
		if (label === "display web→none") {
			// 先 web 后 none：名单不同（display 字段变了）
			const mWeb = base(); mWeb.main.pets.push(pet("c", 100, "web"));
			const mNone = base(); mNone.main.pets.push(pet("c", 100, "none"));
			const tw = target(mWeb);
			const tn = target(mNone);
			assert.deepEqual(tw.windows, tn.windows, label);
			assert.notDeepEqual(tw.menu, tn.menu, label);
			assert.notDeepEqual(tw.shape, tn.shape, label);
			assert.ok(mod.classifyDesktopChange(tw, tn, keepFlags) !== "keep" && mod.classifyDesktopChange(tw, tn, keepFlags) !== "refreshDisplay", label);
			continue;
		}
		if (label === "尺寸" || label === "顺序" || label === "未来字段" || label === "字体" || label === "位置" || label === "人设" || label === "语音开关" || label === "display 未知枚举") {
			assert.notDeepEqual(t.shape, t0.shape, label);
		}
		const verdict = mod.classifyDesktopChange(t0, t, keepFlags);
		assert.ok(verdict === "replace" || verdict === "stop", label + " → " + verdict);
	}
});

test("shape 只读副本：不折叠原始对象，不改写共享配置，不含内部符号泄漏", () => {
	const src = { main: { pets: [pet("main", 300, "both", { whisperPrompt: "晚安" })] } };
	const t = target(src);
	assert.equal(src.main.pets[0].display, "both");
	assert.equal(t.shape[0][1].pets[0].display, "desktop");
	assert.equal(JSON.stringify(src).includes("desktop"), false);
	// 修改原对象不影响已算出的目标
	const snapshot = JSON.stringify(t);
	src.main.pets[0].future = { display: "both" };
	const withFuture = target(src);
	assert.equal(withFuture.shape[0][1].pets[0].future.display, "both");
	src.main.pets[0].future.display = "desktop";
	assert.notDeepEqual(withFuture.shape, target(src).shape, "嵌套 display 不可被当作宠物显示选项");
	src.main.pets[0].size = 999;
	assert.equal(JSON.stringify(t), snapshot);
});

function writeJsonc(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}
function withHome(fn) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pet-target-"));
	try {
		fs.mkdirSync(path.join(dir, "pet"), { recursive: true });
		return fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}
function files(dir) {
	return {
		defaultFile: path.join(dir, "default.jsonc"),
		userFile: path.join(dir, "main-config.jsonc"),
		legacyUserFile: path.join(dir, "legacy.jsonc"),
		petDir: path.join(dir, "pet")
	};
}
function baseConfig() {
	return {
		pets: [{ id: "main", name: "主宠", size: 462, display: "desktop", whisperEnabled: true, balanceEnabled: false, workStatusEnabled: false, fixedEnabled: false, position: { corner: "bottom-right", marginX: 18, marginY: 18 } }],
		font: { family: "Microsoft YaHei" },
		futureTop: { mode: "a" }
	};
}
function userConfig(extra = {}) {
	return {
		pets: [{ id: "main", name: "主宠", whisperPrompt: "今晚唱歌", futurePet: { voice: "a" } }],
		futureTop: { mode: "b" },
		...extra
	};
}
function petFiles(dir, opts = {}) {
	writeJsonc(path.join(dir, "pet", "a-other-config.json"), {
		pets: [
			{ id: "other", name: "甲", size: 300, display: opts.otherDisplay || "both", futurePet: { tone: opts.otherTone ?? 1 } },
			{ id: "other-web", name: "乙", size: 200, display: "web" }
		]
	});
	writeJsonc(path.join(dir, "pet", "b-side-config.jsonc"), {
		pets: [{ id: "side", name: "侧", size: 280, display: opts.sideDisplay || "desktop" }],
		futureEntry: opts.futureEntry || [1, 2]
	});
}
function prepare(dir, opts = {}) {
	writeJsonc(path.join(dir, "default.jsonc"), baseConfig());
	writeJsonc(path.join(dir, "main-config.jsonc"), userConfig(opts.user || {}));
	petFiles(dir, opts.pet || {});
}

test("真实 readAllConfig：main→文件宠物扫描顺序携带行为值；windows/menu 顺序与 snapshots 生效", () => withHome((dir) => {
	prepare(dir);
	const merged = config.readAllConfig(files(dir));
	assert.deepEqual(Object.keys(merged), ["main", "a-other", "b-side"]);
	const fresh = config.readAllConfig(files(dir));
	const t = target(fresh);
	assert.deepEqual(t.windows, [
		{ id: "main", size: 462 },
		{ id: "other", size: 300 },
		{ id: "side", size: 280 }
	]);
	assert.deepEqual(t.menu, [
		{ id: "main", name: "主宠", display: "desktop" },
		{ id: "other", name: "甲", display: "both" },
		{ id: "other-web", name: "乙", display: "web" },
		{ id: "side", name: "侧", display: "desktop" }
	]);
	// 原始共享对象不被折叠、不加可枚举字段、未知字段不泄漏到 GET 响应（JSON）。
	const text = JSON.stringify(merged);
	assert.equal(text.includes("futurePet"), false);
	assert.equal(text.includes("tone"), false);
	assert.equal(text.includes("dsh-columbina"), false);
	assert.equal(merged.main.pets[0].display, "desktop");
	assert.equal(Object.keys(merged.main).includes("shape"), false);
	const t2 = target(config.readAllConfig(files(dir)));
	assert.deepEqual(t.shape, t2.shape);
}));

test("真实 readAllConfig：用户/文件改一个未知字段或人设也会让 shape 变化（sanitized merged 看不出）", () => withHome((dir) => {
	prepare(dir);
	const t0 = target(config.readAllConfig(files(dir)));
	const flags = { live: true, allowSameTargetKeep: true, allowMenuRefresh: true, trayTrusted: true };
	const check = (label, opts, expectPending) => {
		prepare(dir, opts);
		const t = target(config.readAllConfig(files(dir)));
		assert.notDeepEqual(t.shape, t0.shape, label);
		assert.ok(["replace", "start"].includes(mod.classifyDesktopChange(t0, t, flags)), label);
		assert.ok(expectPending(t0, t), label);
	};
	check("用户顶层未来字段", { user: { futureTop: { mode: "c" } } }, () => true);
	check("用户宠物未知字段", { user: { pets: [{ id: "main", name: "主宠", whisperPrompt: "今晚唱歌", futurePet: { voice: "b" } }] } }, () => true);
	check("用户宠物人设变化", { user: { pets: [{ id: "main", name: "主宠", whisperPrompt: "明晚再唱", futurePet: { voice: "a" } }] } }, () => true);
	check("文件宠物未知字段", { pet: { otherTone: 2 } }, () => true);
	check("文件条目未来字段", { pet: { futureEntry: [1, 3] } }, () => true);
	check("文件宠物可见名单变化", { pet: { sideDisplay: "web" } }, (a, b) => a.windows.length === b.windows.length + 1);
}));

test("真实 readAllConfig：desktop↔both 在文件与用户层都折叠 shape 但保留 menu 差异", () => withHome((dir) => {
	prepare(dir);
	const t0 = target(config.readAllConfig(files(dir)));
	prepare(dir, { pet: { otherDisplay: "desktop" } });
	const otherDesk = config.readAllConfig(files(dir));
	const t1 = target(otherDesk);
	assert.deepEqual(t0.windows, t1.windows);
	assert.deepEqual(t0.shape, t1.shape);
	assert.notDeepEqual(t0.menu, t1.menu);
	assert.equal(otherDesk["a-other"].pets[0].display, "desktop");
	assert.equal(mod.classifyDesktopChange(t0, t1, { live: true }), "replace");
	assert.equal(mod.classifyDesktopChange(t0, t1, { live: true, allowMenuRefresh: true, trayTrusted: true }), "refreshDisplay");
	// 用户层把 main 的 display 从 desktop 改成 both
	prepare(dir, { user: { pets: [{ id: "main", name: "主宠", display: "both", whisperPrompt: "今晚唱歌", futurePet: { voice: "a" } }] } });
	const t2 = target(config.readAllConfig(files(dir)));
	assert.deepEqual(t0.windows, t2.windows);
	assert.deepEqual(t0.shape, t2.shape);
	assert.equal(t2.menu[0].display, "both");
	// 只改用户层人设 → 名单不变、shape 变、必须换进程
	prepare(dir, { user: { pets: [{ id: "main", name: "主宠", whisperPrompt: "哼一句", futurePet: { voice: "a" } }] } });
	const t3 = target(config.readAllConfig(files(dir)));
	assert.deepEqual(t0.menu, t3.menu);
	assert.notDeepEqual(t0.shape, t3.shape);
	assert.equal(mod.classifyDesktopChange(t0, t3, { live: true, allowSameTargetKeep: true, allowMenuRefresh: true, trayTrusted: true }), "replace");
}));

(async () => {
	let pass = 0;
	let fail = 0;
	try {
		await load();
	} catch (error) {
		fail += 1;
		console.error("✗ 加载 lib/host/desktop-target.js 失败：" + (error?.message || error));
	}
	if (mod) for (const { name, fn } of tests) {
		try {
			await fn();
			pass += 1;
		} catch (error) {
			fail += 1;
			console.error("✗ " + name + "\n  " + String(error?.stack || error).split("\n").slice(0, 26).join("\n  "));
		}
	}
	require("./_done.cjs")(pass, fail);
})();
