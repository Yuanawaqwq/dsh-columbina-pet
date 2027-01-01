// 测试替身：把 lib/host/desktop.js 换成内存里的假 HelperProcess（只在测试进程里注册）。
// 真实 Electron/下载/进程都不碰；状态放 globalThis.__petDesktopFake，由 worker 夹具记录。
const FAKE_SOURCE = [
	"const state = () => globalThis.__petDesktopFake;",
	"const snapshot = () => state();",
	"export class HelperProcess {",
	"	constructor(options = {}, logger = console) {",
	"		this.options = options;",
	"		this.logger = logger;",
	"		this.child = undefined;",
	"		this.stopping = false;",
	"		this.retiring = false;",
	"		this.readyChild = undefined;",
	"		this.startedTimes = 0;",
	"		const s = snapshot();",
	"		s.instances.push(this);",
	"		s.events.push({ type: 'construct', env: { ...(options.env || {}) } });",
	"	}",
	"	hasLiveChild() { return Boolean(this.child) && !this.stopping && !this.retiring && this.child.exitCode == null; }",
	"	isReady() { return this.hasLiveChild() && this.readyChild === this.child; }",
	"	start() {",
	"		if (this.stopping || this.retiring || this.child) return this.child;",
	"		const s = snapshot();",
	"		this.startedTimes += 1;",
	"		this.child = { pid: s.nextPid++, exitCode: null, signalCode: null };",
	"		this.readyChild = this.child;",
	"		s.events.push({ type: 'start', env: { ...(this.options.env || {}) } });",
	"		return this.child;",
	"	}",
	"	stop(reason) {",
	"		const s = snapshot();",
	"		this.stopping = true;",
	"		s.events.push({ type: 'stop', reason });",
	"	}",
	"	async stopAndWait(reason) {",
	"		this.stopping = true;",
	"		const s = snapshot();",
	"		s.events.push({ type: 'stop', reason });",
	"		this.child = undefined;",
	"		this.readyChild = undefined;",
	"		this.stopping = false;",
	"	}",
	"	scheduleRestart() {}",
	"}",
	"export function defaultElectronExe() { return 'C:/fake/electron.exe'; }",
	"export function electronLandingDir() { return 'C:/fake/electron'; }",
	"export async function ensureElectronDownload() { const s = snapshot(); s.events.push({ type: 'download' }); if (s.downloadGate) await s.downloadGate; return s.downloadPath; }",
	"export function hasGraphicalDisplay() { return true; }",
	"export function resolveElectronPath() { const s = snapshot(); s.events.push({ type: 'resolve' }); return s.electronPath; }",
	"export function writeLaunchError(payload) { const s = snapshot(); s.events.push({ type: 'launch-error', payload }); }"
].join("\n");
const FAKE_URL = "data:text/javascript;charset=utf-8," + encodeURIComponent(FAKE_SOURCE);
export async function resolve(specifier, context, nextResolve) {
	const result = await nextResolve(specifier, context);
	if (typeof result.url === "string" && /\/lib\/host\/desktop\.js$/.test(result.url)) {
		return { ...result, url: FAKE_URL, shortCircuit: true };
	}
	return result;
}
