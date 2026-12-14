import { appendFileSync, closeSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { readJsonc } from "./config.js";
import { dshHomeDir } from "./storage.js";

/** 当前平台标识（win32 / darwin / linux） */
const PLAT = process.platform;
//#region diag-helpers
/**
* Electron 可执行文件的**头部**像不像本平台的程序（只读 4KB，不 spawn）。
*
* 为什么要这一步：原来只校验 `size > 1e6`，于是 Windows 上一个 6MB 的 DLL 改名 `.exe`
* 就能通过（`d3d10warp.dll` 实测可以），spawn 必然失败，而失败日志又走 `logger.error?.()`
* ——两边一起静默。这里把「改名的库 / 半截文件」在候选阶段就挡掉。
*
* 只在 win32 上收紧：macOS/Linux 的 Electron 产物格式不同（Mach-O / ELF），
* 在没有实测样本的情况下宁可不判，保持原有宽松行为。
*/
function binaryHeaderAcceptable(file) {
	try {
		const fd = openSync(file, "r");
		let head;
		try {
			const buf = Buffer.alloc(4096);
			const n = readSync(fd, buf, 0, buf.length, 0);
			head = buf.subarray(0, n);
		} finally {
			closeSync(fd);
		}
		if (PLAT !== "win32") return true;
		if (head.length < 64 || head[0] !== 0x4d || head[1] !== 0x5a) return false;
		const peOff = head.readUInt32LE(60);
		if (peOff < 64 || peOff + 24 > head.length) return false;
		if (head[peOff] !== 0x50 || head[peOff + 1] !== 0x45 || head[peOff + 2] !== 0 || head[peOff + 3] !== 0) return false;
		const characteristics = head.readUInt16LE(peOff + 22);
		return (characteristics & 0x2000) === 0;
	} catch {
		return true;
	}
}
/** Electron 可执行文件是否真的可用（存在 + 非 0 字节 + 至少 1MB + 头部像程序） */
function electronBinaryUsable(file) {
	try {
		const st = statSync(file);
		if (!st.isFile() || st.size <= 1e6) return false;
		return binaryHeaderAcceptable(file);
	} catch {
		return false;
	}
}
/** 诊断日志文件的轮转阈值（超过就留一份 `.1`，别让它无限长）。 */
const DIAG_LOG_MAX_BYTES = 2 * 1024 * 1024;
/**
* 诊断日志文件的路径：只有设置了 `DSH_PET_DIAG_LOG` 才落盘。
*
* 为什么需要：桌面 App 把宿主 stdout 直接 pipe 给 App，而 App 是 GUI 进程、没有接收方，
* console 写得再清楚也留不下痕迹。设了这个环境变量，诊断在「看不见终端」的宿主里也有据可查。
* 不设 = 完全不碰文件系统，与原来行为一致。
*/
/** 配置里给的诊断日志路径（`main-config.jsonc` 的 `diagLog`），没配就是空串。 */
let DIAG_LOG_FROM_CONFIG = "";
function diagLogPath(env = process.env) {
	const value = env?.DSH_PET_DIAG_LOG;
	if (typeof value === "string" && value.trim() !== "") return value.trim();
	return DIAG_LOG_FROM_CONFIG || void 0;
}
/**
* 读主配置里的 `diagLog`：`true` = 默认路径（`$DSH_HOME/columbina-pet/diag.log`）；
* 字符串 = 自定义路径（相对路径落在 `$DSH_HOME/columbina-pet/` 下）；其它/缺省 = 关闭。
*
* 环境变量 `DSH_PET_DIAG_LOG` 仍然优先（临时排障用），这里只当兜底——
* 桌面用户改配置比"在快捷方式里塞环境变量"容易得多。
*/
function applyDiagLogSetting(file) {
	const config = readJsonc(file);
	if (!config || Array.isArray(config)) return DIAG_LOG_FROM_CONFIG;
	const raw = config.diagLog;
	let next = "";
	if (raw === true) next = join(dshHomeDir(), "columbina-pet", "diag.log");
	else if (typeof raw === "string" && raw.trim() !== "") {
		const p = raw.trim();
		next = /^([A-Za-z]:[\\/]|\/)/.test(p) ? p : join(dshHomeDir(), "columbina-pet", p);
	}
	DIAG_LOG_FROM_CONFIG = next;
	return next;
}
/** 监听目录以接住写入和原子替换。解析失败时沿用最后一份有效配置。 */
function watchDiagLogSetting(file) {
	const dir = dirname(file);
	let watcher;
	let timer;
	const stop = () => {
		clearTimeout(timer);
		watcher?.close();
		watcher = void 0;
	};
	try {
		mkdirSync(dir, { recursive: true });
		watcher = watch(dir, { persistent: false }, (_event, name) => {
			const changed = name && join(dir, name);
			if (changed && (process.platform === "win32"
				? changed.toLowerCase() !== file.toLowerCase() : changed !== file)) return;
			clearTimeout(timer);
			timer = setTimeout(() => applyDiagLogSetting(file), 300);
			timer.unref?.();
		});
		watcher.on("error", stop);
	} catch {
		stop();
	}
	applyDiagLogSetting(file);
	return stop;
}
/** 把一条诊断追加到 `DSH_PET_DIAG_LOG` 指向的文件（2MB 轮转）；任何异常都不外抛。 */
function appendDiagLog(level, message) {
	const file = diagLogPath();
	if (file === void 0) return;
	try {
		try {
			if (statSync(file).size > DIAG_LOG_MAX_BYTES) {
				try {
					unlinkSync(`${file}.1`);
				} catch {}
				renameSync(file, `${file}.1`);
			}
		} catch {}
		appendFileSync(file, `${new Date().toISOString()} [${level}] ${message}\n`);
	} catch {}
}
/**
* 诊断输出。**先写 console，再转给宿主 logger**。
*
* 为什么必须走 console：DSH 的 `ctx.logger` 是个 pino 风格的采集器（实测键为
* bufferSize / buffer / ctx / _snMessage / _snExporter / exporters），`logger.warn(msg)` 只进它的
* 缓冲区，`dsh web` 的终端上看不到——原来那些 `logger.warn?.()` 调用因此等于静默，
* 「桌面宠物起不来」在宿主里不留任何痕迹。插件的其它失败路径（语音包、Electron 下载）本来就用
* console，这里保持口径一致。
*
* logger 侧照发（进宿主日志/遥测）；两侧各自 try/catch，任何一侧抛错都不影响另一侧，
* 也绝不让诊断本身把插件搞挂。设置了 `DSH_PET_DIAG_LOG` 时，同一条消息还会追加进文件
* （见 appendDiagLog），给没有终端的桌面宿主留证据。
*/
function diag(logger, level, message) {
	const sink = console[level] || console.log;
	try {
		sink.call(console, message);
	} catch {}
	appendDiagLog(level, message);
	const fn = logger?.[level];
	if (typeof fn === "function") {
		try {
			fn.call(logger, message);
		} catch {}
	}
}
/** 逃生开关：`DSH_PET_NO_HELPER=1` 时完全跳过 Electron 探测与下载（沙箱 / CI / 无窗口环境用）。 */
function helperDisabledByEnv(env = process.env) {
	return env?.DSH_PET_NO_HELPER === "1";
}
//#endregion

export {
	PLAT, applyDiagLogSetting, binaryHeaderAcceptable, diag, diagLogPath,
	electronBinaryUsable, helperDisabledByEnv, watchDiagLogSetting
};
