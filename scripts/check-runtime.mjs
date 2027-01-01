import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = rel => readFileSync(join(root, rel), "utf8").replaceAll("\r\n", "\n");
const helper = "runtime/electron-helper";

// DSH 同步加载单个经典脚本。只内联已明确共用的段，保留其余网页实现及初始化顺序。
const core = read(helper + "/shared-core.js");
const voice = read(helper + "/voice/voice.js");
const original = read("lib/client.js");
let client = original;
const changed = [];
function section(text, name) {
	const tag = "//#region " + name + "\n";
	const start = text.indexOf(tag);
	const end = text.indexOf("//#endregion", start);
	if (start < 0 || end < 0 || text.lastIndexOf(tag) !== start || text.slice(start + tag.length, end).includes("//#region ")) {
		throw new Error("缺少、重复或嵌套的共享段 " + name);
	}
	return text.slice(start, end);
}
function sync(source, name) {
	const expected = section(source, name);
	const current = section(client, name);
	if (current === expected) return;
	changed.push(name);
	client = client.replace(current, () => expected);
}
for (const name of [
	"pickers", "constants", "work-status", "score", "score-popup", "tooltip", "chat",
	"balance/tone", "balance/parse", "balance/handlers/money", "balance/handlers/points",
	"balance/handlers/windows", "balance/handlers/index", "balance/percent", "balance/view", "balance/notice"
]) sync(core, "src/shared/" + name + ".ts");
sync(core, "pet/sticker-preview");
sync(core, "pet/whisper-view");
sync(core, "pet/motion-plan");
sync(core, "pet/config-pets");
sync(core, "pet/font-presets");
sync(core, "pet/state-readers");
sync(core, "pet/throw-math");
sync(voice, "pet/stickers");
sync(voice, "pet/labels");
sync(voice, "pet/settings");
const usage = read(helper + "/usage.js");
sync(usage, "pet/panel-theme");
sync(usage, "pet/usage");

if (changed.length && !process.argv.includes("--sync")) {
	throw new Error("网页共享段有差异，请核对桌面源文件后执行 npm run sync:shared\n" + changed.join("\n"));
}

// node --check 只解析，不运行插件或启动 Electron。
for (const dir of ["lib", "lib/host", "lib/shared", helper, helper + "/voice", "scripts"]) {
	for (const name of readdirSync(join(root, dir))) {
		if (!/\.[cm]?js$/.test(name)) continue;
		const file = dir + "/" + name;
		if (file === "lib/client.js" && changed.length) {
			execFileSync(process.execPath, ["--check"], { input: client, stdio: ["pipe", "inherit", "inherit"] });
		} else {
			execFileSync(process.execPath, ["--check", join(root, file)], { stdio: "inherit" });
		}
	}
}
if (changed.length) writeFileSync(join(root, "lib/client.js"), client);
console.log(changed.length ? "已同步 " + changed.join(", ") : "运行代码语法通过，网页共享段与桌面一致。");
