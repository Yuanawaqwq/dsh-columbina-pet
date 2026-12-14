import { inspectVoicePack, readVoiceIndex, voiceManifest, writeVoicePackMarker } from "./voice-pack.js";
import { withPathLock, withVoicePrefsLock } from "./voice-prefs-lock.js";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { spawn } from "node:child_process";
import { createUsageLedger } from "./host/usage-ledger.js";
import { createBuildInfo } from "./host/build-info.js";
import {
	appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync,
	readdirSync, statSync, writeFileSync
} from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	PlaybackStore, decideAnim, decideBroadcast, decideBubbleClear, decidePosition,
	decideThrow, normalizeBroadcastAnim, normalizeBroadcastDuration,
	normalizeBroadcastText, parsePlaybackPath, parseWaitQuery, positionLeafData
} from "./host/actions.js";
import { createBalanceService } from "./host/balance.js";
import { composeSystemPrompt, petPersona } from "./host/calendar.js";
import { atomicWriteConfig, withConfigFileLock } from "./host/config-io.js";
import {
	ID_FORBIDDEN, PET_DISPLAY_SET, findPetInstance, flattenPetList,
	migrateLegacyUserRoot, migrateUserConfig, readAllConfig, readPetConfigEntry,
	readUserConfig, saveUserConfig, sliceMemoryRounds
} from "./host/config.js";
import { createConfigRoute } from "./host/config-route.js";
import { automaticWhisperSchedule, configuredModel, generateChat, generateWhisper } from "./host/conversation.js";
import {
	HelperProcess, defaultElectronExe, electronLandingDir, ensureElectronDownload,
	hasGraphicalDisplay, resolveElectronPath, writeLaunchError
} from "./host/desktop.js";
import { applyDiagLogSetting, diag, helperDisabledByEnv, watchDiagLogSetting } from "./host/diagnostics.js";
import { crossSiteWriteBlocked, looksMojibake, readBody, sendFile, sendJson, sendText, siteEntryUrl } from "./host/http.js";
import { LockStore } from "./host/lock.js";
import { limitPool, pickMeme, readMemePool } from "./host/memes.js";
import { MENU_WAIT_MAX_MS, MenuRegistry } from "./host/menu.js";
import {
	GOAL_UPDATE_TOOL, HOST_WORK_STATUS_STATES, PoseStore, SURFACE_TEXT, TASK_TEXT_MAX,
	WorkStatusStore, agentErrorFrame, currentTaskFromTodo, displayCovers,
	goalUpdateAction, hasBlockingActivity, isCompletionTurnEnd, normalizePoseInput,
	normalizeSurface, reduceNotifyFrame, reduceWorkStatus, sessionIdOf,
	shouldNotifySession, withSessionId
} from "./host/presence.js";
import { PollStateStore, parseStateWaitQuery } from "./host/state.js";
import { dshHomeDir, profileNameFrom, storageEntries } from "./host/storage.js";
import { createVoicePrefsHandler } from "./host/voice-prefs.js";

//#region src/host/index.ts
const name = "pet";
const inject = [
	"webServer",
	"agentDefaultModel",
	"credentials",
	"llm",
	"commands",
	"connection"
];
/** 本包目录：宿主构建产物位于 lib/，其上一级即包根。 */
const PACKAGE_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
/** 语音包外置目录：放在 ~/.dsh/columbina-pet/voice，升级时沿用已有音轨，缺件时才取归档。 */
const VOICE_EXTERNAL_DIR = join(dshHomeDir(), "columbina-pet", "voice");
/** 网页与桌面通过宿主读取这个目录。旧包迁移由安装器执行。 */
const VOICE_OFFICIAL_DIR = join(VOICE_EXTERNAL_DIR, "official");
const VOICE_INDEX_FILE = join(PACKAGE_ROOT, "runtime", "electron-helper", "voice", "voice-index.js");
/** 语音包下载状态（给 /healthz 用，失败原因不再只留在子进程 stderr 里）。 */
let voiceLastError = null;
let voiceLastAttempt = null;
let voiceIndexCache = null;
function loadVoiceIndex() {
	const { mtimeMs, size } = statSync(VOICE_INDEX_FILE);
	if (voiceIndexCache?.mtimeMs !== mtimeMs || voiceIndexCache?.size !== size) {
		const index = readVoiceIndex(VOICE_INDEX_FILE);
		voiceIndexCache = { mtimeMs, size, index, manifest: voiceManifest(index) };
	}
	return voiceIndexCache;
}
function officialVoiceStatus() {
	try {
		const { manifest } = loadVoiceIndex();
		const { ready, present, files, bytes, missing } = inspectVoicePack(VOICE_OFFICIAL_DIR, manifest);
		const languages = Object.fromEntries(Object.entries(present).map(([lang, count]) => [lang, {
			present: count, expected: manifest.expected[lang], missing: []
		}]));
		for (const path of missing) {
			const group = languages[path.slice(0, 2)];
			if (group.missing.length < 2) group.missing.push(manifest.titles.get(path));
		}
		return { dir: VOICE_OFFICIAL_DIR, ready, ...present, files, bytes, expected: manifest.paths.length, languages };
	} catch (error) {
		return { dir: VOICE_OFFICIAL_DIR, ready: false, zh: 0, ja: 0, en: 0, files: 0, bytes: 0, error: error.message };
	}
}
/** 某目录下指定后缀的文件数与总字节（素材自检用）。 */
function dirFileStats(dir, ext) {
	try {
		const names = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext));
		let bytes = 0;
		for (const name of names) {
			try {
				bytes += statSync(join(dir, name)).size;
			} catch {}
		}
		return { dir, count: names.length, bytes };
	} catch {
		return { dir, count: 0, bytes: 0 };
	}
}
/** 素材自检：语音包 / 动作切片 / 表情包各数一遍，缺哪块一眼能看出来（设置面板「检查素材」用）。 */
function assetsHealth(voice = officialVoiceStatus()) {
	const webm = dirFileStats(join(PACKAGE_ROOT, "assets", "webm"), ".webm");
	return {
		ok: voice.ready && webm.count >= 200,
		voice,
		webm,
		memes: dirFileStats(join(PACKAGE_MEMES_DIR), ".png"),
		version: PACKAGE_VERSION,
		lastError: voice.ready ? null : (voice.error ?? voiceLastError),
		busy: Boolean(voiceEnsure),
		checkedAt: new Date().toISOString()
	};
}

/** 已就绪时只更新 marker，与安装器共用同一个目录锁。 */
function refreshVoicePackMarker() {
	return withPathLock(join(VOICE_OFFICIAL_DIR, ".voice-pack-install"), () => {
		const { manifest } = loadVoiceIndex();
		const status = inspectVoicePack(VOICE_OFFICIAL_DIR, manifest);
		if (status.ready) {
			writeVoicePackMarker(join(dirname(VOICE_EXTERNAL_DIR), "voice-pack.json"), PACKAGE_VERSION, VOICE_OFFICIAL_DIR, manifest, status);
		}
	}, 300).catch((error) => {
		console.warn(`[dsh-pet] 语音包标记刷新失败：${error.message}`);
	});
}

let voiceEnsure = null;
/** 语音包缺失时在后台迁移或下载，启动和手动修复共用在途任务。 */
function ensureVoicePack(voice = officialVoiceStatus()) {
	if (voiceEnsure) return voiceEnsure;
	if (voice.ready) return refreshVoicePackMarker();
	const script = join(PACKAGE_ROOT, "scripts", "ensure-voice.mjs");
	console.log(`[dsh-pet] 正在补齐语音包：${VOICE_OFFICIAL_DIR}`);
	voiceLastAttempt = new Date().toISOString();
	voiceEnsure = new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [script], {
			env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", DSH_HOME: dshHomeDir(), DSH_VOICE_PACK_TARGET: VOICE_OFFICIAL_DIR },
			stdio: ["ignore", "ignore", "pipe"],
			windowsHide: true
		});
		let err = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk) => { err = (err + chunk).slice(-500); });
		child.once("error", reject);
		child.once("close", (code) => {
			if (code === 0) resolve();
			else {
				const last = err.trim().split(/\r?\n/).at(-1);
				reject(new Error(last || `ensure-voice exit ${code}`));
			}
		});
	}).then(() => {
		const current = officialVoiceStatus();
		if (!current.ready) throw new Error(current.error || "语音安装后仍有缺失");
		voiceLastError = null;
		console.log("[dsh-pet] 语音包就绪");
	}).catch((error) => {
		voiceLastError = error.message;
		console.warn(`[dsh-pet] 语音包修复失败：${error.message}`);
	}).finally(() => {
		voiceEnsure = null;
	});
	return voiceEnsure;
}

/**
 * 同装上游 `dsh-pet` 时进入「共存模式」：
 *   - 不抢旧路由 `/dsh-pet-7340`（否则上游注册冲突会让它的 entry 直接加载失败）；
 *   - 不迁移 `~/.dsh/dsh-pet`（那是上游的用户目录，抢过来会把它配置搬空）。
 */
const UPSTREAM_PET_INSTALLED = (() => {
	try {
		const siblingRoot = join(PACKAGE_ROOT, "..");
		return readdirSync(siblingRoot).some((name) => /^dsh-pet($|[-_.])/.test(name) && name !== "dsh-columbina-pet");
	} catch {
		return false;
	}
})();
/** 旧前缀 `/dsh-pet-7340` 是否显式开启（默认关闭：同装上游时不抢路由）。 */
const LEGACY_ROUTE_ENABLED = process.env.DSH_PET_LEGACY_ROUTE === "1";
/** 包内 assets 根 */
const PACKAGE_ROOT_ASSETS = join(PACKAGE_ROOT, "assets");
/** 包内表情包目录（表情包池的最后一环：assets/memes/<名称>.png） */
const PACKAGE_MEMES_DIR = join(PACKAGE_ROOT_ASSETS, "memes");
const buildInfo = createBuildInfo(PACKAGE_ROOT);
const PACKAGE_VERSION = buildInfo.activatedVersion;

/**
 * 外部素材根：`$DSH_HOME/columbina-pet/assets`。
 * 存在同名文件时优先于包内 `assets/`，让「仓库只留元数据、素材单独下发/迁移」成为可选路径；
 * 不存在时行为与 1.0.1 完全一致（全部读包内）。
 */
const EXTERNAL_ASSETS_DIR = (() => {
	try {
		return join(dshHomeDir(), "columbina-pet", "assets");
	} catch {
		return "";
	}
})();
/** 某个素材相对路径的候选根（外部优先，包内兜底） */
function assetCandidates(rel) {
	const list = [];
	if (EXTERNAL_ASSETS_DIR) list.push(join(EXTERNAL_ASSETS_DIR, rel));
	list.push(join(PACKAGE_ROOT_ASSETS, rel));
	return list;
}
/** 返回第一个存在的素材路径（都不存在时返回 undefined） */
function firstExistingAsset(rel) {
	return assetCandidates(rel).find((file) => existsSync(file));
}
/** 递归数素材文件数（只给 /healthz 用；目录不存在返回 0） */
function countAssetFiles(dir) {
	if (!dir) return 0;
	try {
		let total = 0;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			total += entry.isDirectory() ? countAssetFiles(join(dir, entry.name)) : 1;
		}
		return total;
	} catch {
		return 0;
	}
}
/**
 * 解码请求路径。
 * 百分号编码本身可能不是 UTF-8（例如 Windows 控制台里的 curl 会按 GBK 编码中文路径，
 * 晚安 → %CD%ED%B0%B2），这时 decodeURIComponent 抛 `URI malformed`，整条路由会 500。
 * 这里降级成「尽量 UTF-8 重读，不行就原样返回」，让它走到 404 而不是 500 —— 路径写错是 404，
 * 不该伪装成服务端故障。
 */
function decodePathSafely(raw) {
	try {
		return decodeURIComponent(raw);
	} catch {
		try {
			return Buffer.from(raw, "latin1").toString("utf8");
		} catch {
			return raw;
		}
	}
}
/** 路由前缀 */
const ROUTE_PREFIX = "/dsh-columbina-pet-7340";
/** 兼容期旧前缀：上游 dsh-pet 占用时注册失败会被吞掉，不影响主前缀 */
const LEGACY_ROUTE_PREFIX = "/dsh-pet-7340";
/**
* 宿主是不是 **DSH 桌面应用**（Electron 宿主）。
*
* 判据只用 `process.versions.electron`：桌面应用以 `ELECTRON_RUN_AS_NODE=1` 跑宿主（见 dsh.cmd），
* 该字段照样在；而 `dsh web` / 独立模式都是纯 Node 进程，取不到它。据此把「打开网站」自动分派：
* 桌面宿主 → 唤起桌面应用窗口（helper 走 `dsh://open`），其余 → 浏览器打开站点。
*/
const isDesktopHost = () => Boolean(process.versions.electron);
/** 不同扩展名对应的 Content-Type 映射 */
const MIME = {
	".webm": "video/webm",
	".mov": "video/quicktime",
	".mp4": "video/mp4",
	".png": "image/png",
	".json": "application/json; charset=utf-8",
	".jsonc": "application/json; charset=utf-8",
	".ttf": "font/ttf",
	".woff": "font/woff",
	".woff2": "font/woff2"
};
/**
* 规范化并校验请求路径，确保它在 assets 根目录内（防路径穿越）。
* @returns 规范化后的绝对文件路径；非法（穿越）时返回 undefined
*/
function resolveAsset(root, rel) {
	if (rel.length === 0) return void 0;
	const candidate = normalize(join(root, rel));
	const rootWithSep = root.endsWith(sep) ? root : root + sep;
	if (candidate !== root && !candidate.startsWith(rootWithSep)) return void 0;
	return candidate;
}
/** 在 root 下解析并确认实体存在；非法（穿越）或不存在时返回 undefined */
function resolveExisting(root, rel) {
	const candidate = resolveAsset(root, rel);
	return candidate && existsSync(candidate) ? candidate : void 0;
}
/** 该宠物是否参与桌面模式（Electron 透明窗） */
const isDesktopVisible = (display) => display === "desktop" || display === "both";
function apply(ctx) {
	const { registerBalanceProvider, listBalanceProviders, queryBalance } = createBalanceService();
	const dshHome = resolveDshHome();
	const userRoot = join(dshHome, "columbina-pet");
	const usageLedger = createUsageLedger(userRoot, profileNameFrom(PACKAGE_ROOT) ?? process.env.DSH_PROFILE ?? "default", {
		sessions: () => ctx.get("sessionQuery", false),
		balance: () => queryBalance("deepseek-account", undefined, resolveAccount)
	});
	// 先认配置里的诊断日志开关（`main-config.jsonc` 的 `diagLog`），这样下面第一条
	// activated 就能落进文件；环境变量 DSH_PET_DIAG_LOG 仍然优先。
	applyDiagLogSetting(join(userRoot, "main-config.jsonc"));
	// 启动时把"跑的是哪份代码"写进宿主日志：用户报"装了没生效"时，先看这一行，
	// 不用先猜 /healthz 怎么访问。/healthz 报的是同一份数据的三方对照。
	{
		const build = buildInfo.snapshot();
		const build8 = build.buildSha256?.slice(0, 8) ?? "unknown";
		diag(ctx.logger, "info", `[dsh-pet] activated ${PACKAGE_VERSION} build ${build8}`);
		if (build.needsRestart) {
			diag(
				ctx.logger,
				"warn",
				"[dsh-pet] 宿主文件或版本已变化，需要完整退出 DSH 再打开才会加载新代码"
			);
		}
		// 宿主 logger 在桌面版里不落盘（只进子进程 stdout），用户看不到；再写一份可读文件。
		try {
			mkdirSync(userRoot, { recursive: true });
			writeFileSync(
				join(userRoot, "activation.json"),
				JSON.stringify(
					{
						activatedAt: new Date().toISOString(),
						...build,
						packageRoot: PACKAGE_ROOT
					},
					null,
					2
				) + "\n",
				"utf8"
			);
		} catch (error) {
			diag(ctx.logger, "warn", `[dsh-pet] 写 activation.json 失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (!UPSTREAM_PET_INSTALLED) migrateLegacyUserRoot(join(dshHome, "dsh-pet"), userRoot, (msg) => console.log("[dsh-pet] " + msg));
	const userConfigPath = join(userRoot, "main-config.jsonc");
	ctx.effect(() => watchDiagLogSetting(userConfigPath), "dsh-columbina-pet: diag log config");
	const legacyUserConfigPath = join(userRoot, "main-config.json");
	const petConfigDir = join(userRoot, "pet");
	/**
	* 显示位置改动审计（1.2.3）。
	* 为什么要有：display 被写成 none 之后网页半和桌面 helper 都会消失、连托盘都不剩，
	* 用户只会看到「桌宠不见了」；而配置写入没有客户端指纹、宿主也没有请求日志，
	* 事后无法回答「是谁点的」。这里把每一次 display 写入记成一行 NDJSON，
	* /healthz 回最近 10 条，下次再出现同样的事一眼能定性。
	*/
	const DISPLAY_CHANGE_LOG = join(userRoot, "display-changes.ndjson");
	const DISPLAY_CHANGE_RING_MAX = 30;
	const DISPLAY_CHANGE_SOURCES = /* @__PURE__ */ new Set(["web-menu", "desktop-menu", "tray", "settings-panel", "api"]);
	const displayChangeRing = [];
	const normalizeDisplaySource = (value) => {
		const source = typeof value === "string" ? value.trim() : "";
		return DISPLAY_CHANGE_SOURCES.has(source) ? source : "api";
	};
	const DISPLAY_CHANGE_LOG_MAX_BYTES = 256 * 1024;
	const DISPLAY_CHANGE_LOG_KEEP_LINES = 200;
	let displayChangeWrites = 0;
	/** 追加写只在文件超过 256 KB 时轮转一次：保留最后 200 行，避免 ndjson 无限长大。 */
	const rotateDisplayChangeLog = () => {
		try {
			const stat2 = statSync(DISPLAY_CHANGE_LOG);
			if (stat2.size <= DISPLAY_CHANGE_LOG_MAX_BYTES) return;
			const lines = readFileSync(DISPLAY_CHANGE_LOG, "utf8").split("\n").filter((line) => line.trim());
			writeFileSync(DISPLAY_CHANGE_LOG, lines.slice(-DISPLAY_CHANGE_LOG_KEEP_LINES).join("\n") + "\n", "utf8");
		} catch {
			/* 轮转失败不影响主链路：下一条写入继续追加 */
		}
	};
	const recordDisplayChange = (change) => {
		const entry = {
			at: (/* @__PURE__ */ new Date()).toISOString(),
			id: String(change.id ?? ""),
			from: change.from == null ? null : String(change.from),
			to: String(change.to ?? ""),
			source: normalizeDisplaySource(change.source)
		};
		displayChangeRing.push(entry);
		if (displayChangeRing.length > DISPLAY_CHANGE_RING_MAX) displayChangeRing.shift();
		try {
			mkdirSync(dirname(DISPLAY_CHANGE_LOG), { recursive: true });
			appendFileSync(DISPLAY_CHANGE_LOG, JSON.stringify(entry) + "\n", "utf8");
			displayChangeWrites += 1;
			if (displayChangeWrites % 50 === 0) rotateDisplayChangeLog();
		} catch (error) {
			console.log("[dsh-pet] 显示位置审计写入失败：" + (error instanceof Error ? error.message : String(error)));
		}
		return entry;
	};
	/** /healthz 用：进程内的环形缓冲优先，进程刚起时回落到磁盘尾部（跨重启也答得出）。 */
	const recentDisplayChanges = (limit = 10) => {
		if (displayChangeRing.length) return displayChangeRing.slice(-limit);
		try {
			// 冷启动只读尾部 64 KB：文件最多 256 KB，读全量没必要，也不会被超长单行拖住
			const stat2 = statSync(DISPLAY_CHANGE_LOG);
			const start = Math.max(0, stat2.size - 64 * 1024);
			const fd = openSync(DISPLAY_CHANGE_LOG, "r");
			let raw = "";
			try {
				const buffer2 = Buffer.alloc(stat2.size - start);
				readSync(fd, buffer2, 0, buffer2.length, start);
				raw = buffer2.toString("utf8");
			} finally {
				closeSync(fd);
			}
			const lines = raw.replace(/^[^\n]*\n/, "").trim().split("\n");
			return lines.slice(-limit).map((line) => {
				try {
					return JSON.parse(line);
				} catch {
					return null;
				}
			}).filter(Boolean);
		} catch {
			return [];
		}
	};
	const configPaths = {
		defaultFile: firstExistingAsset("config.jsonc") ?? join(PACKAGE_ROOT, "assets", "config.jsonc"),
		userFile: userConfigPath,
		legacyUserFile: legacyUserConfigPath,
		petDir: petConfigDir
	};
	migrateUserConfig(configPaths, (msg) => console.log("[dsh-pet] " + msg));
	const thumbUserRoot = join(userRoot, "main-animation");
	const memesUserRoot = join(userRoot, "memes");
	/**
	* 表情包目录链 —— 与动画素材（/thumb）**同一套素材归属语义**：
	*   - `pet/<素材根>-memes/` 存在（种类自带表情包）：**只查它**，池与路由都不回落——
	*     查不到即 404 / 该条目剔除（与 `pet/<素材根>-animation/` 的独占规则逐字一致）；
	*   - 否则：用户目录 `$DSH_HOME/dsh-pet/memes/` 优先，其次包内 `assets/memes/`（逐文件合并，
	*     与「main-animation/<ext> → 包内 assets/<ext>」的主素材链同构）。
	* 池（readMemePool）与路由（/pic/memes）必须走**同一个函数**：池里能选的名字，
	* 路由必须取得到，否则气泡配图会图裂。
	* 素材根一律先过 resolveAsset：它来自 URL 段，Windows 上 %5C 解出的反斜杠不会被
	* rest.split('/') 切开，直接 join 会让 `..\..\x` 逃出用户根读盘（与 /thumb 同一道防线）。
	*/
	const memeDirsFor = (assetRoot) => {
		const own = resolveAsset(petConfigDir, assetRoot + "-memes");
		if (own !== void 0 && existsSync(own)) return [own];
		return [memesUserRoot, ...assetCandidates("memes")];
	};
	const state = new PollStateStore();
	const menuRegistry = new MenuRegistry();
	ctx.provide("petApi7340", { balance: {
		register: registerBalanceProvider,
		list: listBalanceProviders
	} });
	const playback = new PlaybackStore();
	const workStatus = new WorkStatusStore();
	/** 外部写入槽：固定会话 id，最后写入者生效；不做多写者仲裁/租约/会话管理 */
	const EXTERNAL_WORK_SESSION = "api";
	let externalWorkSeq = 0;
	const WORK_STATE_GAP_MS = 5e3;
	/** 忙碌档：只有这两个档位之间的互切算"抖动"，其余档位变化一律立即写 */
	const isBusyTier = (s) => s === "working" || s === "result";
	let publishedWork = "\0";
	let publishedState = null;
	let publishedTask = null;
	let publishedWorkAt = 0;
	let workFlushTimer = null;
	const publishWorkStatus = () => {
		const snap = workStatus.snapshot();
		const key = String(snap.state) + "\0" + String(snap.task);
		if (key === publishedWork) return;
		const churn = snap.task === publishedTask && isBusyTier(publishedState) && isBusyTier(snap.state);
		const wait = WORK_STATE_GAP_MS - (Date.now() - publishedWorkAt);
		if (churn && wait > 0) {
			workFlushTimer ?? (workFlushTimer = setTimeout(() => {
				workFlushTimer = null;
				publishWorkStatus();
			}, wait));
			return;
		}
		if (workFlushTimer !== null) {
			clearTimeout(workFlushTimer);
			workFlushTimer = null;
		}
		publishedWork = key;
		publishedState = snap.state;
		publishedTask = snap.task;
		publishedWorkAt = Date.now();
		state.writeSection("workStatus", {
			state: snap.state,
			task: snap.task
		});
	};
	const lock = new LockStore({ onChange: (petId, data) => state.writePet(petId, "lock", data) });
	const pose = new PoseStore();
	/**
	* `?surface=` 的**参数级**校验（缺省 / 非法 → `bad-request`）。放在读盘之前：必然失败的请求
	* 不碰磁盘（与 pet 空串同一处境）。通过则给出收窄后的取值。
	*/
	const surfaceParam = (params) => {
		const want = normalizeSurface(params.get("surface"));
		if (want !== null) return {
			ok: true,
			want
		};
		return {
			ok: false,
			res: {
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason: "bad-request",
					message: SURFACE_TEXT
				}
			}
		};
	};
	/**
	* `?surface=` 与该宠物 `display` 的对齐校验（issue #122 第 1 条）：不满足 → `pet-not-displayed`
	* + **实际 display 原样回给调用方**（调用方据此一眼知道该怎么办），放行回 null。
	*
	* 这是**前置校验**，不是按面分发——指令照旧写进同一个叶子、两端内容照旧完全一致
	* （要"网页播 A、桌面播 B"用两只宠物表达，见 ./surface 的第 1 条边界）。
	*/
	const surfaceMismatch = (pet, petId, want) => {
		const display = String(pet.display ?? "");
		if (displayCovers(want, display)) return null;
		return {
			kind: "json",
			status: 200,
			obj: {
				ok: false,
				reason: "pet-not-displayed",
				message: petId + " 的显示模式是 " + display + "，不满足 surface=" + want,
				display
			}
		};
	};
	/**
	* 决策函数**之后**的 surface 校验（`/anim`、`/broadcast`、`/bubble/clear`、`/position`、
	* `/throw` 共用）：这五条的 pet 解析住在各自的决策模块里，所以这里按 `petId` 再查一次实例取
	* `display`（配置已在手，成本可忽略）。放行回 null。
	*
	* 位置与 `lockBlocked` 一致——都在决策函数之后、任何副作用之前，所以校验顺序是
	* 「body → pet → surface → 锁」。
	*/
	const surfaceBlocked = (cfg, petId, params) => {
		const p = surfaceParam(params);
		if (!p.ok) return p.res;
		return surfaceMismatch(findPetInstance(cfg, petId)?.pet ?? {}, petId, p.want);
	};
	/**
	* 路由层的 pet 参数解析（`/lock`、`/lock/release`、`/whisper`、`/chat` 用——这四条没有独立决策层；
	* `/anim`、`/broadcast`、`/bubble/clear`、`/position`、`/throw` 的同一套校验住在各自的决策模块里，
	* 口径与这里逐字一致）：**必填**且必须真实存在。
	*
	* 两种失败分开报（issue #122 第 1 条「绝不默认退到列表第一只」）：
	* 没给 / 空串 → `pet-required`；给了但配置里没有 → `unknown-pet`。
	*
	* 收紧前这四条是 `get('pet') || resolveActivePetId() || 'main'`：缺省会落到"当前桌宠"
	* = **有效宠物列表第一只**（`/whisper`、`/chat` 更彻底——`?? ''` 直接空串：人设按 main 条目取、
	* 生成结果写进没人消费的 `pets[""].say`，还回 ok:true——钱花了、话丢了、调用方以为成功）。
	* 落点随用户 /pet 操作而变、失败也不报，第三方无从预期，故整条缺省链已删除：
	* pet 与 `/pet-display` 的 `id` 一样是必填项。
	*
	* `cfg` 传**惰性读取**：pet 空串时不必碰磁盘（与 /broadcast 的 text/duration 同一处境，
	* routes.test.ts 里"配置不可达"那一组断言正是靠这个顺序钉住的）。
	*
	* `opts.surface` = 是否同时校验 `?surface=`。**只对会产生渲染端可见效果的端点开**：
	* `/lock`、`/whisper`、`/chat` 的 POST。`/lock/release` 与 `/chat` 的 GET 不开——
	* 释放必须永远能成功（否则宠物中途被隐藏就撤不掉锁），读记忆与显示在哪一端无关。
	*/
	const requirePet = (params, cfg, opts) => {
		const fail = (reason, message) => ({
			ok: false,
			res: {
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason,
					message
				}
			}
		});
		const petId = String(params.get("pet") ?? "").trim();
		if (!petId) return fail("pet-required", "pet 必填：要指定操作哪只桌宠");
		let want = null;
		if (opts?.surface === true) {
			const p = surfaceParam(params);
			if (!p.ok) return {
				ok: false,
				res: p.res
			};
			want = p.want;
		}
		const found = findPetInstance(cfg(), petId);
		if (!found) return fail("unknown-pet", "没有这只桌宠：" + petId);
		if (want !== null) {
			const mismatch = surfaceMismatch(found.pet, petId, want);
			if (mismatch) return {
				ok: false,
				res: mismatch
			};
		}
		return {
			ok: true,
			petId,
			entry: found.entry,
			conf: found.conf,
			pet: found.pet
		};
	};
	/**
	* 动作端点的占用门禁（`/anim`、`/broadcast`、`/position`、`/throw`、`/bubble/clear` 共用）：
	* 放行回 null，否则直接给出路由应答。抽成一个函数，是为了让"哪些接口受占用约束"只有一处可查。
	*
	* **无锁时按「有没有带 `lock`」分流**：没带 → 返回 null（既有调用方一个字都不用改）；
	* 带了但查不到锁 → `lock-lost`，旧租约不能继续执行迟到请求。
	* 没带这一支就是「不传 lock = 现状零变化」（issue #122 最重要的边界）的落点。
	*
	* 位置放在决策函数**之后**：`petId` 要先解析出来才知道问哪只宠物的锁，而这时还没有任何副作用
	* （没写叶子、没建播放记录、没调模型）。所以"先判锁再干活"这个意图是满足的，只是与
	* body 校验的先后为「body → pet → 锁」——两者都不合法时报的是 body 的错。
	*/
	const lockBlocked = (petId, params) => {
		const g = lock.gate(petId, String(params.get("lock") ?? ""));
		if (g.ok) return null;
		return {
			kind: "json",
			status: 200,
			obj: g.reason === "lock-lost" ? {
				ok: false,
				reason: g.reason,
				cause: g.cause,
				message: g.message
			} : {
				ok: false,
				reason: g.reason,
				message: g.message
			}
		};
	};
	const pushNotifyFrame = (frame) => {
		state.writeSection("notify", frame);
	};
	const turnFlags = new Map();
	/** 终态（success/error）展示窗口定时器：约 60s 后清掉该会话条目，陈旧完成态不再浮上来（Bug 2/3） */
	const terminalTimers = new Map();
	const TERMINAL_KEEP_MS = 60 * 1e3;
	/** 取消某会话待执行的终态清理：会话已回到非终态，那次清理到点后既不清理也不重排，留着只会误导 */
	const cancelTerminalCleanup = (sessionId) => {
		const t = terminalTimers.get(sessionId);
		if (t === void 0) return;
		clearTimeout(t);
		terminalTimers.delete(sessionId);
	};
	/** 排一个终态清理定时器（每会话一个，已排则跳过） */
	const scheduleTerminalCleanup = (sessionId) => {
		if (terminalTimers.has(sessionId)) return;
		const t = setTimeout(() => {
			terminalTimers.delete(sessionId);
			const sessionState = workStatus.stateOf(sessionId);
			if (sessionState === "success" || sessionState === "error") {
				workStatus.clear(sessionId);
				turnFlags.delete(sessionId);
				publishWorkStatus();
			}
		}, TERMINAL_KEEP_MS);
		terminalTimers.set(sessionId, t);
	};
	const NOTIFY_ACTIVITY_DELAY_MS = 1500;
	/** 每会话一个待查定时器（同会话连续收尾只保留最后一次：后到覆盖先到，与单槽帧同语义） */
	const notifyActivityTimers = new Map();
	/** 这条会话是否还有在跑的活；判据不可用一律 false＝放行 */
	const sessionHasRunningWork = async (sessionId) => {
		const waterfall = ctx.waterfall;
		if (typeof waterfall !== "function") return false;
		try {
			const activity = await waterfall.call(ctx, "workspace/session-activity", { sessionId }, () => Promise.resolve([]));
			return hasBlockingActivity(activity);
		} catch {
			return false;
		}
	};
	/** 排一个活动门定时器：到点确认空闲才推这一帧 */
	const scheduleCompletionNotify = (sessionId, event) => {
		const prev = notifyActivityTimers.get(sessionId);
		if (prev !== void 0) clearTimeout(prev);
		notifyActivityTimers.set(sessionId, setTimeout(() => {
			notifyActivityTimers.delete(sessionId);
			(async () => {
				if (await sessionHasRunningWork(sessionId)) return;
				const frame = reduceNotifyFrame(event);
				if (frame) pushNotifyFrame(withSessionId(frame, sessionId));
			})();
		}, NOTIFY_ACTIVITY_DELAY_MS));
	};
	let activePetId = "";
	const lastWhisperAt = new Map();
	const memoryPath = join(userRoot, "memory.json");
	let chatQueue = Promise.resolve();
	/** 读记忆文件：不存在 → 空；损坏 → 显式报错 + 备份原始文件（绝不静默丢数据）+ 重建空记忆 */
	const readMemory = async () => {
		let raw;
		try {
			raw = await readFile(memoryPath, "utf8");
		} catch {
			return {};
		}
		try {
			const parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== "object") throw new Error("not an object");
			return parsed;
		} catch (e) {
			console.error(`dsh-columbina-pet: 记忆文件损坏已备份（对话将从头开始）：${memoryPath}（${e instanceof Error ? e.message : String(e)}）`);
			try {
				await mkdir(userRoot, { recursive: true });
				await writeFile(`${memoryPath}.bak-${Date.now()}`, raw, "utf8");
			} catch {}
			return {};
		}
	};
	const writeMemory = async (mem) => {
		await mkdir(userRoot, { recursive: true });
		await writeFile(memoryPath, JSON.stringify(mem, null, 2), "utf8");
	};
	/** 把一次读写封进串行队列（同进程内防交错），返回 fn 的结果 */
	const withMemoryLock = (fn) => {
		const run = chatQueue.then(fn, fn);
		chatQueue = run.then(() => void 0, () => void 0);
		return run;
	};
	/** 某宠物的最终人设 system：**实例级** `pets[].whisperPrompt` 优先，没写回落到所属条目
	*  （写在该条目 `pets` 里的实例 → 那个条目；主配置的实例 → `main`）的 whisperPrompt（合并器已填默认）。
	*  拼装本身在 ./persona（纯函数、有单测）：人设正文 + 一句名字声明（name，缺失已按 id）+ 一行时间背景
	*  （日期/星期/时刻/时段/工作日或周末/节日）——碎碎念与对话共用同一份拼装。
	*  时间每次现算（这里传 new Date()），所以拿到的永远是**当前**时刻，不需要额外的刷新机制。
	*
	*  收 `findPetInstance` 的**命中结果**而不是 `(petId, cfg)`：两个调用方都已经解析过了，这里再查一次
	*  只会多出一处"查不到就兜底 main"的不可达分支。 */
	const petSystemPrompt = (found) => composeSystemPrompt({
		prompt: petPersona(found.conf, found.pet),
		name: String(found.pet.name ?? ""),
		id: String(found.pet.id ?? ""),
		now: new Date()
	});
	/** 对话记忆轮数（1 轮 = 1 问 1 答）：该宠物**所属条目**的 chatMemoryRounds（合并器已填默认非负数字）。
	*  同样收**已解析的条目配置**：两个调用方都已经拿到 `findPetInstance` 的结果。 */
	const memoryRounds = (conf) => {
		const v = Number(conf.chatMemoryRounds);
		return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 5;
	};
	/** 生成/返回某宠物的一句碎碎念（周期 GET 与菜单手动触发共用的同一逻辑）：
	*  每只宠物独立生成（人设 = 它自己的 whisperPrompt，没写回落到所属条目）。生成成功就写进 S 的 pets.<id>.say——
	*  碎碎念 / 命令气泡 / 对话回复在前端本来就是**同一条展示链路**（同一个 triggerWhisper、
	*  同一个气泡槽、同一批 events.whisper 动画），所以合并成同一个叶子；"周期内不重复"由
	*  调度侧的 lastWhisperAt 保证，不再需要一份 whisperCache（多端共享也由 S 天然保证）。
	*  配图（whisperImageEnabled 开启时）：从表情包池**随机抽 1 张**，把描述注入指令并随文本一起写。
	*
	*  失败**带回真实 reason**（含 `unknown-pet`：目标宠物在"校验那次读"与这里之间被删掉了）。
	*  成功**带回生成的文本**（与同时写进叶子的那份完全相同）——调用方拿到就不必再拉一拍 /state。 */
	const publishWhisper = async (petId) => {
		const cfg = readAllConfig(configPaths);
		const found = findPetInstance(cfg, petId);
		if (!found) return {
			ok: false,
			reason: "unknown-pet",
			message: "没有这只桌宠：" + petId
		};
		const system = petSystemPrompt(found);
		const meme = found.conf.whisperImageEnabled === true ? pickMeme(readMemePool(found.conf.memes, memeDirsFor(found.entry))) : void 0;
		const result = await generateWhisper(ctx, system, meme, configuredModel(found.conf, "whisperModel"), usageLedger.pet);
		if (!result.ok) {
			console.warn("[dsh-pet] 碎碎念生成失败 pet=" + petId + " reason=" + result.reason + (result.message ? " " + result.message : ""));
			return result;
		}
		if (looksMojibake(result.text)) {
			console.warn("[dsh-pet] 碎碎念文本含 U+FFFD，已丢弃 pet=" + petId + " text=" + JSON.stringify(result.text));
			return {
				ok: false,
				reason: "bad-encoding",
				message: "模型输出含替换字符 U+FFFD"
			};
		}
		state.writePet(petId, "say", result.image ? {
			text: result.text,
			image: result.image
		} : { text: result.text });
		return {
			ok: true,
			text: result.text,
			...result.image ? { image: result.image } : {}
		};
	};
	/** 与某只宠物对话：截取最近记忆 → 生成回复 → 写入记忆 → 把回复写进 S 的 pets.<id>.say。
	*  供 POST /chat（动作端点）与 /chat 命令共用同一条路径（锁内读写，防两端交错写盘）。
	*  配图（chatImageEnabled 开启时）：把表情包清单交给模型按语境选一张，命中池内才随回复写回。
	*  成功**带回回复文本**（与同时写进叶子的那份完全相同）——调用方拿到就不必再拉一拍 /state。 */
	const chatWithPet = async (petId, text) => withMemoryLock(async () => {
		var _found$entry;
		const cfg = readAllConfig(configPaths);
		const found = findPetInstance(cfg, petId);
		if (!found) return {
			ok: false,
			reason: "unknown-pet",
			message: "没有这只桌宠：" + petId
		};
		const rounds = memoryRounds(found.conf);
		const system = petSystemPrompt(found);
		const pool = found.conf.chatImageEnabled === true ? limitPool(readMemePool(found.conf.memes, memeDirsFor(found.entry)), Number(found.conf.chatImageLimit)) : [];
		const mem = await readMemory();
		const bucket = mem[_found$entry = found.entry] ?? (mem[_found$entry] = {});
		const entry = bucket[petId] ?? (bucket[petId] = { messages: [] });
		const list = sliceMemoryRounds(entry.messages, rounds);
		const generated = await generateChat(ctx, system, list, text, pool, configuredModel(found.conf, "chatModel"), usageLedger.pet);
		if (!generated.ok) return generated;
		const now = Date.now();
		entry.messages.push({
			role: "user",
			content: text,
			ts: now
		});
		entry.messages.push({
			role: "assistant",
			content: generated.text,
			ts: now
		});
		await writeMemory(mem);
		state.writePet(petId, "say", generated.image ? {
			text: generated.text,
			image: generated.image
		} : { text: generated.text });
		return {
			ok: true,
			text: generated.text,
			...generated.image ? { image: generated.image } : {}
		};
	});
	/**
	* 当前生效宠物列表 = readAllConfig 成品拍平（main + 文件宠物全部条目；合并器已保证 id 唯一、
	* 字段填满），命令与桌面模式都从这里取。
	*/
	const effectivePetList = () => flattenPetList(readAllConfig(configPaths));
	/** 余额刷新周期（秒）：成品 main 条目的 eventsRefreshSec.balance（合并器已填默认；非法兜底 1800） */
	const balancePeriodSec = (cfg) => {
		const ers = cfg.main?.eventsRefreshSec;
		const n = Number(ers?.balance);
		return Number.isFinite(n) && n > 0 ? n : 1800;
	};
	/** 碎碎念周期（秒）：该宠物**所属条目**的 eventsRefreshSec.whisper（合并器已填默认；非法兜底 300）。
	*  收**已解析的条目配置**：唯一调用方是周期调度，而它的 `petId` 就是从**同一份 cfg** 拍平出来的，
	*  所以这里再查一次只会多出一处"查不到就兜底 main"的不可达分支。 */
	const whisperPeriodSec = (conf) => {
		const ers = conf.eventsRefreshSec;
		const n = Number(ers?.whisper);
		return Number.isFinite(n) && n > 0 ? n : 300;
	};
	/**
	* 刷新余额并写入 S —— host 侧**唯一**的余额查询点。
	*
	* 改造前是每个客户端各自按自己的定时器去查（浏览器一个 + 桌面每窗口一个）：同一份外部 API
	* 被重复请求、两端还可能看到新旧不一致的数据。现在只有这里查，两端都从 /state 读同一份结果。
	*
	* 失败也写进 S（reason 区分 unsupported / credential-missing / fetch-error）——余额不可用要弹
	* 文字说明气泡，不能静默；意外异常同样落成 fetch-error，不吞。
	*
	* @param manual 这次刷新是不是"用户要的"（/balance 命令、桌面「查看余额」菜单）。
	*   标记随数据一起写进叶子：只有 host 知道是谁要的，前端据此决定余额不可用时要不要**必弹**
	*   文字说明（decideBalanceNotice 的 explicit；周期刷新则只在原因变化时弹一次，免得反复刷屏）。
	*/
	/**
	* 账号服务要求的调用方身份（`AccountClientMetadata`）：Platform 用它派生五个客户端头，
	* 只影响**请求来源标识**与**服务端本地化文案**，不参与余额数值与币种。
	*
	* - version：本插件版本（读自身 package.json；读不到回落 '0.0.0'——该字段只是标识）
	* - locale：本插件是中文产品，固定 `zh-CN`（Platform 侧归一到 zh_CN）
	* - timezoneOffsetSeconds：本机 UTC 偏移（东八区为 +28800）
	*/
	const accountClientMetadata = () => {
		let version = "0.0.0";
		try {
			const raw = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
			if (typeof raw.version === "string" && raw.version.length > 0) version = raw.version;
		} catch {}
		return {
			version,
			locale: "zh-CN",
			timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
		};
	};
	// `deepseek-account`（免费额度 / 平台登录）没有 API Key：它的凭证是 DSH 账号服务
	// 持有的授权记录，只能经 getBalance 查询。账号服务是**可选**服务（软取，不放进
	// inject）——没装账号插件时它不在场，此时该路由报 credential-missing 而不是崩。
	const resolveAccount = async () => {
		const account = ctx.get("deepseekAccount", false);
		if (!account) return void 0;
		return account.getBalance(accountClientMetadata());
	};
	const refreshBalance = async (manual = false) => {
		const mark = (v) => manual ? {
			...v,
			manual: true
		} : v;
		try {
			const sel = ctx.agentDefaultModel.currentSelection();
			const resolveKey = async (ref) => {
				const rc = await ctx.credentials.resolve(credentialRef(ref));
				return rc?.value;
			};
			let result = await queryBalance(sel.provider, resolveKey, resolveAccount);
			// 默认模型可能挂在 API Key 版服务商（deepseek-official）上，而用户其实是「账号登录」
			// 没填 DEEPSEEK_API_KEY：按 ref 取凭证必然 credential-missing。别直接报「缺少凭证」，
			// 先退到账号余额；账号那条失败信息（未登录 / 授权过期）更贴近用户能修的东西。
			if (!result.ok && result.reason === "credential-missing" && sel.provider !== "deepseek-account" && ctx.get("deepseekAccount", false)) {
				const fallback = await queryBalance("deepseek-account", resolveKey, resolveAccount);
				if (fallback.ok || fallback.reason !== "credential-missing") result = fallback;
			}
			state.writeSection("balance", mark(result));
		} catch (e) {
			state.writeSection("balance", mark({
				ok: false,
				provider: "unknown",
				reason: "fetch-error",
				message: e instanceof Error ? e.message : String(e)
			}));
		}
	};
	/** 当前交互桌宠 id：/pet 已选且仍存在 → 该宠物；未选/已失效 → 有效宠物列表第一只（进程内，重启回默认） */
	const resolveActivePetId = () => {
		try {
			const eff = effectivePetList();
			if (eff.length === 0) return "";
			if (activePetId && eff.some((p) => String(p.id) === activePetId)) return activePetId;
			return String(eff[0].id);
		} catch {
			return activePetId;
		}
	};
	/** 宠物的显示名（name，缺失回落 id）——命令文案用 */
	const petDisplayName = (pet) => {
		const n = String(pet.name ?? "").trim();
		return n || String(pet.id ?? "");
	};
	let hasDesktopPet = false;
	/**
	* 桌面模式是否**曾经**成功启动过（粘性，仅本插件生命周期内有效）。
	* 把「没有桌面宠物就不启动」放宽成「从来没有过桌面宠物才不启动」：桌面宠物被全部改成
	* web/none 之后，Helper 仍会带着空宠物列表重启并常驻——因为托盘（桌面端显示开关）是此时
	* 唯一还能把宠物切回桌面的入口，Helper 一退它就没了。
	* 纯浏览器用户（从未有过桌面宠物）不受影响：照旧不探测、不下载、不拉起 Electron。
	*/
	let desktopModeEverActive = false;
	const refreshDesktop = () => {
		hasDesktopPet = false;
		try {
			hasDesktopPet = effectivePetList().some((p) => isDesktopVisible(p.display));
		} catch (e) {
			diag(ctx.logger, "warn", `[dsh-pet] 宠物配置非法，桌面模式已跳过：${e instanceof Error ? e.message : String(e)}`);
		}
	};
	refreshDesktop();
	/** 桌面可见宠物列表（[{id,size}]）：透传 Helper 决定创建几个局部窗口（每宠物一个）。 */
	const desktopPetList = () => {
		try {
			return effectivePetList().filter((p) => isDesktopVisible(p.display)).map((p) => ({
				id: String(p.id),
				size: Number(p.size)
			}));
		} catch {
			return [];
		}
	};
	let helper;
	let startRetryTimer;
	let electronEnsure;
	let disposed = false;
	/** 「无图形环境」提示只在进程生命周期内打一次，避免守护循环刷屏 */
	let displayWarned = false;
	/** 逃生开关（DSH_PET_NO_HELPER=1）提示只打一次 */
	let noHelperWarned = false;
	/** 用已确认存在的 Electron 路径拉起桌面 Helper（每只桌面宠物一个局部小窗口）。 */
	const launchHelper = (electronPath) => {
		if (helper || disposed) return;
		if (!hasDesktopPet && !desktopModeEverActive) return;
		const port = typeof ctx.webServer?.port === "number" ? ctx.webServer.port : 0;
		if (!port || port <= 0) {
			if (!startRetryTimer) {
				startRetryTimer = setTimeout(() => {
					startRetryTimer = void 0;
					launchHelper(electronPath);
				}, 500);
				startRetryTimer.unref?.();
			}
			return;
		}
		const origin = `http://127.0.0.1:${port}`;
		const siteUrl = siteEntryUrl(ctx, origin);
		const configUrl = `${origin}${ROUTE_PREFIX}/config`;
		helper = new HelperProcess({
			electronPath,
			env: {
				DSH_PET_CONFIG_URL: configUrl,
				DSH_PET_SITE_URL: siteUrl,
				DSH_PET_OPEN_TARGET: isDesktopHost() ? "desktop" : "site",
				DSH_PET_SCALE: "1",
				DSH_PET_BRIDGE: "1",
				DSH_PET_PETS: JSON.stringify(desktopPetList())
			},
			bridgeHandler: async (req) => {
				const result = await handlePetRoute(req.url ?? "/", req.method ?? "GET", req.body);
				if (result.kind === "file") return {
					id: req.id,
					status: 200,
					contentType: result.contentType,
					file: result.file
				};
				if (result.kind === "text") return {
					id: req.id,
					status: result.status,
					contentType: "text/plain; charset=utf-8",
					body: result.body
				};
				if (result.kind === "none") return {
					id: req.id,
					status: 204,
					contentType: "text/plain; charset=utf-8",
					body: ""
				};
				return {
					id: req.id,
					status: result.status,
					contentType: "application/json; charset=utf-8",
					body: JSON.stringify(result.obj)
				};
			}
		}, ctx.logger ?? console);
		try {
			helper.start();
			desktopModeEverActive = true;
			diag(ctx.logger, "info", `dsh-pet desktop helper started (config: ${configUrl})`);
		} catch (e) {
			diag(ctx.logger, "warn", `dsh-pet desktop helper start failed: ${e instanceof Error ? e.message : String(e)}`);
			helper = void 0;
		}
	};
	/** 拉起桌面 Helper：先探测本机 Electron；缺失时进程内异步下载
	*  （不 spawn 子进程，CLI node 与 DSH Desktop 均适用），下载完成后自动拉起。 */
	const startHelper = () => {
		if (helperDisabledByEnv()) {
			if (!noHelperWarned) {
				noHelperWarned = true;
				diag(ctx.logger, "info", "[dsh-pet] DSH_PET_NO_HELPER=1：已跳过桌面宠物（不做 Electron 探测与下载）；浏览器内宠物不受影响。");
			}
			return;
		}
		if (helper || electronEnsure || disposed) return;
		if (!hasDesktopPet && !desktopModeEverActive) return;
		if (!hasGraphicalDisplay()) {
			if (!displayWarned) {
				displayWarned = true;
				diag(ctx.logger, "warn", "[dsh-pet] 未检测到图形显示环境（DISPLAY/WAYLAND_DISPLAY 均为空），已跳过桌面宠物。浏览器内宠物不受影响；如需在服务器上启用桌面模式，请配置 Xvfb 后设置 DSH_PET_DESKTOP_FORCE=1。");
			}
			return;
		}
		const found = resolveElectronPath();
		if (found) {
			launchHelper(found);
			return;
		}
		console.warn(`[dsh-pet] Electron not found, downloading to ${defaultElectronExe()} ...`);
		electronEnsure = ensureElectronDownload().then((path) => {
			if (path) launchHelper(path);
			else console.warn("[dsh-pet] Electron download failed; desktop pet unavailable. Set DSH_PET_ELECTRON_PATH and restart, or retry later.");
		}).catch((error) => {
			writeLaunchError({ stage: "electron", message: error instanceof Error ? error.message : String(error) });
		}).finally(() => {
			electronEnsure = void 0;
		});
	};
	/** 停止桌面 Helper（保留配置，可再次拉起）。宿主退出/插件卸载路径：不等它退干净（见 stopAndWait）。 */
	const stopHelper = (reason = "settings-change") => {
		if (startRetryTimer) {
			clearTimeout(startRetryTimer);
			startRetryTimer = void 0;
		}
		helper?.stop(reason);
		helper = void 0;
	};
	/** 停止并**等旧 helper 真正退出**：配置变更触发的"停旧起新"专用（issue #64）。 */
	const stopHelperAndWait = async (reason) => {
		if (startRetryTimer) {
			clearTimeout(startRetryTimer);
			startRetryTimer = void 0;
		}
		const old = helper;
		helper = void 0;
		await old?.stopAndWait(reason);
	};
	/**
	* 宠物配置（display / size 等）变更后：重解析桌面宠物，**等旧 helper 退出**再拉起新的。
	*
	* 为什么要等（issue #64）：Electron 收到 SIGTERM 后关窗是异步的（几百 ms 起），"发完 kill 就 spawn
	* 新进程"会让旧窗口（旧大小）与新窗口（新大小）短暂共存——用户看到的就是"改完大小冒出来第二只宠物"。
	* 为什么要串行：连续保存会触发多次重启，两次重启交错同样会同时拉起两个 helper，所以用队列串起来。
	* 队列自身绝不留下 rejected 状态，否则后续保存再也不会重启 helper。
	*/
	let desktopSyncQueue = Promise.resolve();
	const syncDesktop = () => {
		desktopSyncQueue = desktopSyncQueue.then(async () => {
			refreshDesktop();
			await stopHelperAndWait("desktop-config-change");
			/* 没有桌面宠物就不要再把 Helper 拉起来：切回 web 之后它只剩 3 个空转进程（~178 MB、HWND=0，
			   见 columbina-pet-issue.md 问题一末尾）。用户把显示位置切回桌面时，syncDesktop 会重新走到这里。 */
			if (hasDesktopPet) startHelper();
			else if (desktopModeEverActive) diag(ctx.logger, "info", "[dsh-pet] 没有桌面宠物，桌面 Helper 已退出（切回桌面时会自动重启）");
		}).catch((e) => {
			diag(ctx.logger, "warn", `[dsh-pet] 重启桌面 Helper 失败：${e instanceof Error ? e.message : String(e)}`);
		});
		return desktopSyncQueue;
	};
	/** 扩展名 → 素材子目录名（webm → webm/，mov → mov/；其余落在动画目录平级放行） */
	const animSubdirFor = (ext) => ext === ".mov" ? "mov" : "webm";
	/** 包内动画素材根：按扩展名取子目录（webm/ 随包发布；mov/ 不存在时为 404 兜底，仅 macOS 自维护）。 */
	const assetRootFor = (ext) => firstExistingAsset(animSubdirFor(ext)) ?? join(PACKAGE_ROOT, "assets", animSubdirFor(ext));
	/** 用户动画根：按扩展名取子目录（main-animation/webm 或 main-animation/mov）。 */
	const userRootFor = (ext) => join(thumbUserRoot, animSubdirFor(ext));
	const handleVoicePrefsRoute = createVoicePrefsHandler(VOICE_EXTERNAL_DIR);
	const handleConfig = createConfigRoute({ configPaths, userRoot, userConfigPath, recordDisplayChange, syncDesktop, applyDiagLogSetting });
	/** 单次业务路由(WebServer 注册 → HTTP 落盘 / 桌面 Helper 管道 → scheme 应答,共用同一份实现):
	*  输入只需 rawUrl(/dsh-columbina-pet-7340/... + 查询) + method + body 文本;返回 RouteResult(JSON/文本/文件),
	*  消费方各自落盘——业务逻辑只有一份,两端天然一致(硬契约:浏览器/桌面行为严格对齐)。
	*  signal（可选）：调用方断开时**中止挂起等待**（只有 /playback 的 wait 分支会用到）。
	*  管道侧不传——桌面渲染端不查 /playback；HTTP 侧由注册处按 res 的 close 触发。 */
	const handlePetRoute = async (rawUrl, method, body, signal, headers) => {
		const url = new URL(rawUrl, "http://localhost");
		const matchedPrefix = [ROUTE_PREFIX, LEGACY_ROUTE_PREFIX].find((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix + "/"));
		const rest = decodePathSafely(url.pathname.slice((matchedPrefix ?? ROUTE_PREFIX).length + 1));
		if (rest === "usage") return usageLedger.route(url, method, body, headers);
		if (rest === "config") return handleConfig(method, body, url);
		if (rest === "pet-display") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			const fail = (reason, message) => ({
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason,
					message
				}
			});
			let payload;
			try {
				payload = JSON.parse(body ?? "");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			const petId$1 = typeof payload.id === "string" ? payload.id.trim() : "";
			const nextDisplay = String(payload.display ?? "");
			if (!petId$1) return fail("pet-required", "pet 必填：要指定操作哪只桌宠");
			if (!PET_DISPLAY_SET.has(nextDisplay)) return fail("bad-request", `display 必须是 web / desktop / both / none：${nextDisplay}`);
			try {
				return await withConfigFileLock(userConfigPath, async () => {
					let merged;
					try {
						merged = readAllConfig(configPaths);
					} catch (e) {
						return fail("generate-error", e instanceof Error ? e.message : String(e));
					}
					const hit = findPetInstance(merged, petId$1);
					if (!hit) return fail("unknown-pet", `没有这只桌宠：${petId$1}`);
					let layerPath;
					let existing;
					if (hit.entry === "main") {
						layerPath = userConfigPath;
						const user = readUserConfig(configPaths);
						const force = url.searchParams.get("force") === "1" || payload.force === true;
						if (user.unparsable && !force) return {
							kind: "json",
							status: 409,
							obj: {
								ok: false,
								error: "user config is unparsable",
								reason: "config-unparsable",
								message: "用户配置文件无法解析，未写入；确认覆盖请带 ?force=1",
								needConfirm: true,
								userFile: layerPath
							}
						};
						existing = user.raw;
					} else {
						const file$1 = readPetConfigEntry(configPaths, hit.entry);
						if (!file$1) return fail("generate-error", `宠物条目配置文件找不到：${hit.entry}`);
						layerPath = file$1.path;
						existing = file$1.raw;
					}
					const layerPets = Array.isArray(hit.conf.pets) ? hit.conf.pets : [];
					const beforePet = layerPets.find((p) => String(p.id) === petId$1);
					const prevDisplay = beforePet && typeof beforePet.display === "string" ? beforePet.display : null;
					const pets = layerPets.map((p) => String(p.id) === petId$1 ? {
						...p,
						display: nextDisplay
					} : p);
					const clean = saveUserConfig({ pets }, existing);
					if (!clean) return fail("bad-request", "宠物配置非法");
					try {
						await atomicWriteConfig(layerPath, JSON.stringify(clean, null, 2));
					} catch (e) {
						return fail("generate-error", e instanceof Error ? e.message : String(e));
					}
					if (prevDisplay !== nextDisplay) recordDisplayChange({
						id: petId$1,
						from: prevDisplay,
						to: nextDisplay,
						source: payload.source
					});
					state.writeSection("config", {});
					if (nextDisplay === "none") lock.release({
						petId: petId$1,
						force: true
					});
					syncDesktop();
					return {
						kind: "json",
						status: 200,
						obj: readAllConfig(configPaths)
					};
				});
			} catch (e) {
				if (e?.code === "ECONFIGBUSY") return {
					kind: "json",
					status: 503,
					obj: { ok: false, error: e.message, reason: "busy" }
				};
				return fail("generate-error", e instanceof Error ? e.message : String(e));
			}
		}
		if (rest === "reload") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			syncDesktop();
			return {
				kind: "json",
				status: 200,
				obj: { reloading: true }
			};
		}
		if (rest === "config/meta") return {
			kind: "json",
			status: 200,
			obj: {
				user: userConfigPath,
				default: join(PACKAGE_ROOT, "assets", "config.jsonc"),
				animations: thumbUserRoot,
				memes: memesUserRoot,
				storage: storageEntries({
					userDataRoot: userRoot,
					electronDir: electronLandingDir(),
					home: homedir(),
					packageRoot: PACKAGE_ROOT
				}),
				profile: profileNameFrom(PACKAGE_ROOT) ?? ""
			}
		};
		if (rest === "menu/item") {
			if (method === "DELETE") {
				const result$1 = menuRegistry.clear(url.searchParams.get("owner") ?? "");
				if (!result$1.ok) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: result$1.reason,
						message: result$1.message
					}
				};
				state.writeSection("menu", { items: menuRegistry.snapshot() });
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: true,
						removed: result$1.removed
					}
				};
			}
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			const result = menuRegistry.register(parsed);
			if (!result.ok) return {
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason: result.reason,
					message: result.message
				}
			};
			state.writeSection("menu", { items: menuRegistry.snapshot() });
			return {
				kind: "json",
				status: 200,
				obj: { ok: true }
			};
		}
		if (rest === "menu/events") {
			if (method !== "GET") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			const owner = url.searchParams.get("owner") ?? "";
			const rawWait = Number(url.searchParams.get("wait") ?? "0");
			const waitMs = Number.isFinite(rawWait) && rawWait > 0 ? Math.min(rawWait, MENU_WAIT_MAX_MS) : 0;
			const events = await menuRegistry.poll(owner, waitMs);
			if (events === null) return {
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason: "unknown-owner",
					message: "这个 owner 没有注册，重新注册即可"
				}
			};
			return {
				kind: "json",
				status: 200,
				obj: {
					ok: true,
					events
				}
			};
		}
		if (rest === "menu/click") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			return {
				kind: "json",
				status: 200,
				obj: menuRegistry.click(parsed)
			};
		}
		if (rest === "models") {
			if (method !== "GET") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			try {
				const llm = ctx.llm;
				const named = (id, name$1) => {
					const pid = String(id ?? "");
					return {
						id: pid,
						name: String(name$1 ?? "") || pid
					};
				};
				let providers = (typeof llm?.listProviders === "function" ? llm.listProviders() : []).map((p) => named(p?.id, p?.name));
				if (providers.length === 0 && typeof llm?.listConfigurableProviders === "function") providers = llm.listConfigurableProviders().map((p) => named(p?.provider, p?.displayName));
				providers = providers.filter((p) => p.id);
				const catalog = await Promise.all(providers.map(async (p) => {
					let models = [];
					try {
						const list = await llm?.listModels?.(p.id);
						models = (Array.isArray(list) ? list : []).map((m) => named(m?.id, m?.name)).filter((m) => m.id);
					} catch {}
					return {
						...p,
						models
					};
				}));
				return {
					kind: "json",
					status: 200,
					obj: { providers: catalog }
				};
			} catch (e) {
				return {
					kind: "json",
					status: 500,
					obj: { error: e instanceof Error ? e.message : String(e) }
				};
			}
		}
		if (rest === "state") {
			if (method !== "GET") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			const headers = { "cache-control": "no-cache, no-store" };
			const parsed = parseStateWaitQuery(url.searchParams.get("since"), url.searchParams.get("timeout"));
			if (parsed.kind === "error") return {
				kind: "json",
				status: 400,
				obj: { error: parsed.error }
			};
			const current = state.read();
			if (parsed.kind === "none" || current.counter !== parsed.since) return {
				kind: "json",
				status: 200,
				obj: current,
				headers
			};
			const since = parsed.since;
			return await new Promise((resolveWait) => {
				let settled = false;
				/** 收尾：只认第一次（唤醒 / 超时 / 取消 / 调用方断开 都可能先后到达） */
				const settle = (result) => {
					if (settled) return;
					settled = true;
					resolveWait(result);
				};
				const cancel = state.wait({
					since,
					timeoutMs: parsed.timeoutMs,
					onWake: () => settle({
						kind: "json",
						status: 200,
						obj: state.read(),
						headers
					})
				});
				const onAbort = () => {
					cancel();
					settle({ kind: "none" });
				};
				if (signal?.aborted) {
					onAbort();
					return;
				}
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
		if (rest === "work-status") {
			if (method === "DELETE") {
				if (workStatus.clear(EXTERNAL_WORK_SESSION)) publishWorkStatus();
				return {
					kind: "text",
					status: 204,
					body: ""
				};
			}
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			if (Buffer.byteLength(body ?? "", "utf8") > 8 * 1024) return {
				kind: "json",
				status: 413,
				obj: { error: "body too large" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {
				kind: "json",
				status: 400,
				obj: { error: "invalid JSON body" }
			};
			const payload = parsed;
			const state$1 = payload.state;
			if (typeof state$1 !== "string" || !HOST_WORK_STATUS_STATES.includes(state$1)) return {
				kind: "json",
				status: 400,
				obj: { error: "invalid state" }
			};
			let task;
			if (Object.prototype.hasOwnProperty.call(payload, "task")) if (payload.task === null) task = null;
			else if (typeof payload.task === "string") {
				const trimmed = payload.task.trim();
				if (trimmed === "") task = null;
				else if (Array.from(trimmed).length > TASK_TEXT_MAX) return {
					kind: "json",
					status: 400,
					obj: { error: `task too long (max ${TASK_TEXT_MAX} code points)` }
				};
				else task = trimmed;
			} else return {
				kind: "json",
				status: 400,
				obj: { error: "invalid task" }
			};
			externalWorkSeq += 1;
			workStatus.setState(EXTERNAL_WORK_SESSION, state$1, externalWorkSeq);
			if (task !== void 0) workStatus.setTask(EXTERNAL_WORK_SESSION, task);
			publishWorkStatus();
			return {
				kind: "json",
				status: 200,
				obj: {
					state: workStatus.stateOf(EXTERNAL_WORK_SESSION) ?? state$1,
					task: workStatus.taskOf(EXTERNAL_WORK_SESSION)
				}
			};
		}
		if (rest === "balance") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			await refreshBalance(true);
			return {
				kind: "json",
				status: 200,
				obj: { ok: true }
			};
		}
		if (rest === "lock" || rest === "lock/release") {
			const isRelease = rest === "lock/release";
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "null");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			const o = parsed && typeof parsed === "object" ? parsed : {};
			try {
				const who = requirePet(url.searchParams, () => readAllConfig(configPaths), { surface: !isRelease });
				if (!who.ok) return who.res;
				const petId$1 = who.petId;
				if (isRelease) {
					const d$1 = lock.release({
						petId: petId$1,
						lockId: o.lockId,
						force: o.force
					});
					if (!d$1.ok) {
						const obj$1 = {
							ok: false,
							reason: d$1.reason,
							message: d$1.message
						};
						if (d$1.reason === "lock-lost") obj$1.cause = d$1.cause;
						return {
							kind: "json",
							status: 200,
							obj: obj$1
						};
					}
					return {
						kind: "json",
						status: 200,
						obj: { ok: true }
					};
				}
				const d = lock.acquire({
					petId: petId$1,
					lockId: o.lockId,
					ttl: o.ttl
				});
				if (!d.ok) {
					const obj$1 = {
						ok: false,
						reason: d.reason,
						message: d.message
					};
					if (d.reason === "locked") obj$1.expiresAt = d.expiresAt;
					if (d.reason === "lock-lost") obj$1.cause = d.cause;
					return {
						kind: "json",
						status: 200,
						obj: obj$1
					};
				}
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: true,
						lockId: d.lockId,
						petId: d.petId,
						expiresAt: d.expiresAt
					}
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "whisper") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			try {
				const who = requirePet(url.searchParams, () => readAllConfig(configPaths), { surface: true });
				if (!who.ok) return who.res;
				const r = await publishWhisper(who.petId);
				if (r.ok) return {
					kind: "json",
					status: 200,
					obj: {
						ok: true,
						text: r.text,
						...r.image ? { image: r.image } : {}
					}
				};
				const obj$1 = {
					ok: false,
					reason: r.reason
				};
				if (r.message) obj$1.message = r.message;
				return {
					kind: "json",
					status: 200,
					obj: obj$1
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "broadcast") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "null");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			const o = parsed && typeof parsed === "object" ? parsed : {};
			if (looksMojibake(o.text)) {
				console.warn("[dsh-pet] 拒绝乱码 text（含 U+FFFD）：请按 UTF-8 提交");
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "bad-encoding",
						message: "text 含 U+FFFD：请按 UTF-8 提交（Windows 控制台可先用 chcp 65001，或从文件 --data-binary @body.json）"
					}
				};
			}
			if (!normalizeBroadcastText(o.text)) return {
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason: "bad-request",
					message: "text 为空"
				}
			};
			const duration = normalizeBroadcastDuration(o.duration);
			if (duration === null) return {
				kind: "json",
				status: 200,
				obj: {
					ok: false,
					reason: "bad-request",
					message: "duration 必须是 ≥0 的有限数字（毫秒）"
				}
			};
			const anim = normalizeBroadcastAnim(o.anim);
			try {
				const cfg = readAllConfig(configPaths);
				const d = decideBroadcast({
					cfg,
					requested: String(url.searchParams.get("pet") ?? ""),
					text: o.text,
					image: o.image,
					url: o.url,
					duration,
					anim,
					memeDirs: memeDirsFor
				});
				if (!d.ok) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: d.reason,
						message: d.message
					}
				};
				const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
				if (noSurface) return noSurface;
				const blocked = lockBlocked(d.petId, url.searchParams);
				if (blocked) return blocked;
				const pic = d.url !== void 0 ? { url: d.url } : d.image !== void 0 ? { image: d.image } : {};
				state.writePet(d.petId, "say", {
					text: d.text,
					...pic,
					duration: d.duration,
					anim: d.anim
				});
				return {
					kind: "json",
					status: 200,
					obj: { ok: true }
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "bubble/clear") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			try {
				const cfg = readAllConfig(configPaths);
				const d = decideBubbleClear({
					cfg,
					requested: String(url.searchParams.get("pet") ?? "")
				});
				if (!d.ok) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: d.reason,
						message: d.message
					}
				};
				const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
				if (noSurface) return noSurface;
				const blocked = lockBlocked(d.petId, url.searchParams);
				if (blocked) return blocked;
				state.writePet(d.petId, "say", { clear: true });
				return {
					kind: "json",
					status: 200,
					obj: { ok: true }
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "anim") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "null");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			const o = parsed && typeof parsed === "object" ? parsed : {};
			try {
				const cfg = readAllConfig(configPaths);
				const d = decideAnim({
					cfg,
					requested: String(url.searchParams.get("pet") ?? ""),
					name: o.name,
					url: o.url,
					facing: o.facing
				});
				if (!d.ok) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: d.reason,
						message: d.message
					}
				};
				const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
				if (noSurface) return noSurface;
				const blocked = lockBlocked(d.petId, url.searchParams);
				if (blocked) return blocked;
				const record = playback.create(d.petId, d.url ?? d.name ?? "");
				state.writePet(d.petId, "anim", {
					...d.url !== void 0 ? { url: d.url } : { name: d.name },
					playbackId: record.playbackId,
					...d.facing === void 0 ? {} : { facing: d.facing }
				});
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: true,
						playbackId: record.playbackId
					}
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "position" || rest === "throw") {
			const isPosition = rest === "position";
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsed;
			try {
				parsed = JSON.parse(body ?? "null");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			const o = parsed && typeof parsed === "object" ? parsed : {};
			try {
				const cfg = readAllConfig(configPaths);
				const requested = String(url.searchParams.get("pet") ?? "");
				if (isPosition) {
					const d$1 = decidePosition({
						cfg,
						requested,
						x: o.x,
						y: o.y,
						mode: o.mode,
						duration: o.duration
					});
					if (!d$1.ok) return {
						kind: "json",
						status: 200,
						obj: {
							ok: false,
							reason: d$1.reason,
							message: d$1.message
						}
					};
					const noSurface$1 = surfaceBlocked(cfg, d$1.petId, url.searchParams);
					if (noSurface$1) return noSurface$1;
					const blocked$1 = lockBlocked(d$1.petId, url.searchParams);
					if (blocked$1) return blocked$1;
					state.writePet(d$1.petId, "position", positionLeafData(d$1));
					return {
						kind: "json",
						status: 200,
						obj: {
							ok: true,
							x: d$1.x,
							y: d$1.y
						}
					};
				}
				const d = decideThrow({
					cfg,
					requested,
					angle: o.angle,
					power: o.power
				});
				if (!d.ok) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: d.reason,
						message: d.message
					}
				};
				const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
				if (noSurface) return noSurface;
				const blocked = lockBlocked(d.petId, url.searchParams);
				if (blocked) return blocked;
				state.writePet(d.petId, "throw", {
					angle: d.angle,
					power: d.power
				});
				return {
					kind: "json",
					status: 200,
					obj: { ok: true }
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "pose" || rest === "pose/report") {
			const isReport = rest === "pose/report";
			if (isReport && method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			if (!isReport && method !== "GET") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			let parsedPose;
			if (isReport) try {
				parsedPose = JSON.parse(body ?? "null");
			} catch {
				return {
					kind: "json",
					status: 400,
					obj: { error: "invalid JSON body" }
				};
			}
			try {
				const who = requirePet(url.searchParams, () => readAllConfig(configPaths));
				if (!who.ok) return who.res;
				if (isReport) {
					const p = normalizePoseInput(parsedPose);
					if (!p.ok) return {
						kind: "json",
						status: 200,
						obj: {
							ok: false,
							reason: p.reason,
							message: p.message
						}
					};
					pose.set(who.petId, p.pose);
					return {
						kind: "json",
						status: 200,
						obj: { ok: true }
					};
				}
				const display = String(who.pet.display ?? "");
				if (!displayCovers("desktop", display)) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "pet-not-displayed",
						message: who.petId + " 的显示模式是 " + display + "；桌面端实况只对 display 含 desktop 的宠物有",
						display
					}
				};
				const snap = pose.get(who.petId);
				if (snap === void 0) return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "pose-unavailable",
						message: "还没收到过这只宠物的桌面端实况（桌面端没起来，或刚重启还没来得及上报）"
					}
				};
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: true,
						petId: who.petId,
						...snap
					}
				};
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		const playbackPath = rest === "playback" || rest.startsWith("playback/") ? parsePlaybackPath(rest) : void 0;
		if (playbackPath) {
			const playbackId = playbackPath.playbackId;
			if (playbackPath.isReport) {
				if (method !== "POST") return {
					kind: "json",
					status: 405,
					obj: { error: "method not allowed" }
				};
				let reported;
				try {
					reported = JSON.parse(body ?? "null");
				} catch {
					return {
						kind: "json",
						status: 400,
						obj: { error: "invalid JSON body" }
					};
				}
				const o = reported && typeof reported === "object" ? reported : {};
				const outcome = playback.report(playbackId, o.status, o.reason);
				if (outcome === "unknown") return {
					kind: "json",
					status: 404,
					obj: { error: "unknown playback" }
				};
				if (outcome === "invalid") return {
					kind: "json",
					status: 400,
					obj: { error: "invalid status" }
				};
				return {
					kind: "json",
					status: 200,
					obj: { ok: true }
				};
			}
			if (method !== "GET") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			const record = playback.get(playbackId);
			if (!record) return {
				kind: "json",
				status: 404,
				obj: { error: "unknown playback" }
			};
			const parsed = parseWaitQuery(url.searchParams.get("wait"), url.searchParams.get("timeout"));
			if (parsed.kind === "error") return {
				kind: "json",
				status: 400,
				obj: { error: parsed.error }
			};
			if (parsed.kind === "none") return {
				kind: "json",
				status: 200,
				obj: {
					...record,
					matched: false
				}
			};
			const { wait: waitList, timeoutMs } = parsed;
			if (waitList.includes(record.status)) return {
				kind: "json",
				status: 200,
				obj: {
					...record,
					matched: true
				}
			};
			return await new Promise((resolveWait) => {
				let settled = false;
				/** 收尾：只认第一次（唤醒 / 超时 / 取消 / 调用方断开 都可能先后到达） */
				const settle = (result) => {
					if (settled) return;
					settled = true;
					resolveWait(result);
				};
				const cancel = playback.wait({
					playbackId,
					wait: waitList,
					timeoutMs,
					onWake: (r, matched) => settle({
						kind: "json",
						status: 200,
						obj: {
							...r,
							matched
						}
					})
				});
				if (cancel === void 0) {
					settle({
						kind: "json",
						status: 404,
						obj: { error: "unknown playback" }
					});
					return;
				}
				const onAbort = () => {
					cancel();
					settle({ kind: "none" });
				};
				if (signal?.aborted) {
					onAbort();
					return;
				}
				signal?.addEventListener("abort", onAbort, { once: true });
			});
		}
		if (rest === "chat") {
			if (method !== "GET" && method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			try {
				const roundsRaw = method === "GET" ? url.searchParams.get("rounds") : null;
				let roundsOverride = null;
				if (roundsRaw !== null && roundsRaw.trim() !== "") {
					const n = Number(roundsRaw);
					if (!Number.isInteger(n) || n < 0 || n > 200) return {
						kind: "json",
						status: 200,
						obj: {
							ok: false,
							reason: "bad-request",
							message: "rounds 必须是 0–200 的整数（不传则用配置）"
						}
					};
					roundsOverride = n;
				}
				let cfgCache;
				const cfg = () => cfgCache ?? (cfgCache = readAllConfig(configPaths));
				const who = requirePet(url.searchParams, cfg, { surface: method === "POST" });
				if (!who.ok) return who.res;
				const petId$1 = who.petId;
				if (method === "GET") {
					const mem = await readMemory();
					const bucket = mem[who.entry] ?? {};
					const list = (bucket[petId$1]?.messages ?? []).slice();
					const rounds = roundsOverride ?? memoryRounds(who.conf);
					const messages = sliceMemoryRounds(list, rounds);
					return {
						kind: "json",
						status: 200,
						obj: {
							ok: true,
							messages,
							rounds
						}
					};
				}
				if (method === "POST") {
					const parsed = JSON.parse(body ?? "null") ?? {};
					const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
					if (!text) return {
						kind: "json",
						status: 200,
						obj: {
							ok: false,
							reason: "bad-request",
							message: "消息为空"
						}
					};
					if (text.length > 2e3) return {
						kind: "json",
						status: 200,
						obj: {
							ok: false,
							reason: "bad-request",
							message: "消息过长（限 2000 字）"
						}
					};
					const result = await chatWithPet(petId$1, text);
					return {
						kind: "json",
						status: 200,
						obj: result
					};
				}
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: {
						ok: false,
						reason: "generate-error",
						message: e instanceof Error ? e.message : String(e)
					}
				};
			}
		}
		if (rest === "healthz") {
			const electron = resolveElectronPath();
			const voice = officialVoiceStatus();
			let launchError = null;
			try {
				launchError = JSON.parse(readFileSync(join(dshHomeDir(), "columbina-pet", "launch-error.json"), "utf8"));
			} catch {}
			return {
				kind: "json",
				status: 200,
				obj: {
					ok: electron !== void 0,
					...buildInfo.snapshot(),
					helperDisabled: helperDisabledByEnv(),
					electron: electron ?? null,
					helperRunning: Boolean(helper),
					assetRoots: {
						external: EXTERNAL_ASSETS_DIR || null,
						packaged: PACKAGE_ROOT_ASSETS,
						externalActive: Boolean(EXTERNAL_ASSETS_DIR) && existsSync(EXTERNAL_ASSETS_DIR),
						externalFileCount: countAssetFiles(EXTERNAL_ASSETS_DIR)
					},
					voicePack: {
						active: voice.ready,
						dir: VOICE_OFFICIAL_DIR,
						downloading: Boolean(voiceEnsure),
						lastError: voice.ready ? null : (voice.error ?? voiceLastError),
						lastAttempt: voiceLastAttempt
					},
					launchError,
					displayLog: DISPLAY_CHANGE_LOG,
					displayChanges: recentDisplayChanges(10)
				}
			};
		}
		/* web 端（display=web）用的语音资源：索引脚本 + 共享偏好。
		 * 桌面 helper 走 file:// 读自己那份，浏览器只能走宿主路由。 */
		if (rest === "voice-index.js") {
			if (!existsSync(VOICE_INDEX_FILE)) return {
				kind: "text",
				status: 404,
				body: "dsh-columbina-pet: voice-index.js not found"
			};
			return {
				kind: "file",
				file: VOICE_INDEX_FILE,
				contentType: "text/javascript; charset=utf-8"
			};
		}
		if (rest === "voice-index.json") {
			/* 浏览器端不注入 <script>（CSP 可能拦），直接给解析好的 JSON */
			let parsed;
			try {
				parsed = loadVoiceIndex().index;
			} catch (e) {
				return {
					kind: "json",
					status: 200,
					obj: { error: e instanceof Error ? e.message : String(e) }
				};
			}
			return {
				kind: "json",
				status: 200,
				obj: parsed
			};
		}
		if (rest === "voice/health") {
			if (method !== "GET") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			return {
				kind: "json",
				status: 200,
				obj: assetsHealth(),
				headers: { "cache-control": "no-cache, no-store", "access-control-allow-origin": "*" }
			};
		}
		if (rest === "voice/repair") {
			if (method !== "POST") return {
				kind: "json",
				status: 405,
				obj: { error: "method not allowed" }
			};
			const before = officialVoiceStatus();
			await ensureVoicePack(before);
			const after = officialVoiceStatus();
			return {
				kind: "json",
				status: 200,
				obj: { ...assetsHealth(after), repaired: !before.ready && after.ready },
				headers: { "cache-control": "no-cache, no-store", "access-control-allow-origin": "*" }
			};
		}
		if (rest === "voice-prefs" || rest === "voice-prefs-v2") {
			const unavailable = (status) => ({
				kind: "json", status: 503,
				headers: { "cache-control": "no-store", "access-control-allow-origin": "*" },
				obj: { ok: false, status }
			});
			try {
				const prefsFile = join(VOICE_EXTERNAL_DIR, "prefs.json");
				const response = await withVoicePrefsLock(prefsFile, () => handleVoicePrefsRoute(rest, method, body, rawUrl));
				return response ?? unavailable("busy");
			} catch (e) {
				diag(ctx.logger, "warn", "[dsh-pet] 偏好文件不可用：" + (e instanceof Error ? e.message : String(e)));
				return unavailable(method === "POST" ? "write_error" : "read_error");
			}
		}
		const [scope, ...restParts] = rest.split("/");
		if (scope === "voice") {
			// 请求形如 /voice/official/zh/00.ogg：前缀里已经带了一层 official，目录本身又以 official 结尾
			const voiceParts = restParts[0] === "official" ? restParts.slice(1) : restParts;
			const voiceFile = resolveExisting(VOICE_OFFICIAL_DIR, voiceParts.join("/"));
			if (voiceFile === void 0) return {
				kind: "text",
				status: 404,
				body: "dsh-columbina-pet: voice not found"
			};
			const voiceExt = voiceFile.slice(voiceFile.lastIndexOf(".")).toLowerCase();
			return {
				kind: "file",
				file: voiceFile,
				contentType: voiceExt === ".ogg" ? "audio/ogg" : (MIME[voiceExt] ?? "application/octet-stream")
			};
		}
		if (scope === "font") {
			const fontRel = restParts.join("/");
			let fontFile;
			for (const root of assetCandidates("fonts")) {
				fontFile = resolveExisting(root, fontRel);
				if (fontFile !== void 0) break;
			}
			if (fontFile === void 0) return {
				kind: "text",
				status: 404,
				body: "dsh-columbina-pet: font not found"
			};
			const ext$1 = fontFile.slice(fontFile.lastIndexOf(".")).toLowerCase();
			return {
				kind: "file",
				file: fontFile,
				contentType: MIME[ext$1] ?? "application/octet-stream"
			};
		}
		if (scope === "pic") {
			if (restParts[0] === "memes") {
				const segs = restParts.slice(1);
				const scoped = segs.length >= 2;
				const assetRoot = scoped ? segs[0] : "main";
				if (scoped && (assetRoot.length > 64 || ID_FORBIDDEN.test(assetRoot))) return {
					kind: "text",
					status: 400,
					body: "dsh-columbina-pet: invalid asset root"
				};
				const rel = (scoped ? segs.slice(1) : segs).join("/");
				let picFile$1;
				for (const dir of memeDirsFor(assetRoot)) {
					picFile$1 = resolveExisting(dir, rel);
					if (picFile$1 !== void 0) break;
				}
				if (picFile$1 === void 0) return {
					kind: "text",
					status: 404,
					body: "dsh-columbina-pet: pic not found"
				};
				const ext$2 = picFile$1.slice(picFile$1.lastIndexOf(".")).toLowerCase();
				return {
					kind: "file",
					file: picFile$1,
					contentType: MIME[ext$2] ?? "application/octet-stream"
				};
			}
			const picRel = restParts.join("/");
			let picFile;
			for (const root of assetCandidates("pic")) {
				picFile = resolveExisting(root, picRel);
				if (picFile !== void 0) break;
			}
			if (picFile === void 0) return {
				kind: "text",
				status: 404,
				body: "dsh-columbina-pet: pic not found"
			};
			const ext$1 = picFile.slice(picFile.lastIndexOf(".")).toLowerCase();
			return {
				kind: "file",
				file: picFile,
				contentType: MIME[ext$1] ?? "application/octet-stream"
			};
		}
		if (scope !== "thumb") return {
			kind: "text",
			status: 400,
			body: "dsh-columbina-pet: expected /dsh-columbina-pet-7340/thumb/<petId>/<file>"
		};
		const [petId, ...nameParts] = restParts;
		if (!petId || nameParts.length === 0) return {
			kind: "text",
			status: 400,
			body: "dsh-columbina-pet: expected /dsh-columbina-pet-7340/thumb/<petId>/<file>"
		};
		if (ID_FORBIDDEN.test(petId)) return {
			kind: "text",
			status: 400,
			body: "dsh-columbina-pet: invalid pet id"
		};
		const fileName = nameParts.join("/");
		const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
		if (ext !== ".webm" && ext !== ".mov") return {
			kind: "text",
			status: 400,
			body: "dsh-columbina-pet: unsupported animation format (expected .webm or .mov)"
		};
		const extraAnimDir = resolveAsset(petConfigDir, petId + "-animation");
		/** 按扩展名查同名素材（专属目录优先；否则用户根 → 包内根） */
		const findAnim = (e) => {
			const name$1 = fileName.replace(/\.(webm|mov)$/i, "") + e;
			return extraAnimDir !== void 0 && existsSync(extraAnimDir) ? resolveExisting(extraAnimDir, name$1) : resolveExisting(userRootFor(e), name$1) ?? resolveExisting(assetRootFor(e), name$1);
		};
		let file = findAnim(ext);
		let servedExt = ext;
		if (file === void 0 && ext === ".mov") {
			const fb = findAnim(".webm");
			if (fb !== void 0) {
				file = fb;
				servedExt = ".webm";
			}
		}
		if (file === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-columbina-pet: asset not found"
		};
		return {
			kind: "file",
			file,
			contentType: MIME[servedExt] ?? "application/octet-stream"
		};
	};
	/** 前缀路由处理器：新前缀与兼容前缀共用，内部按 URL 自己判断前缀 */
	const assetRouteHandler = async (req, res) => {
			const blocked = crossSiteWriteBlocked(req);
			if (blocked !== void 0) {
				sendJson(res, 403, blocked);
				return;
			}
			const abort = new AbortController();
			const onClose = () => abort.abort();
			res.on("close", onClose);
			try {
				const body = req.method === "PUT" || req.method === "POST" ? await readBody(req) : void 0;
				const result = await handlePetRoute(req.url ?? "/", req.method ?? "GET", body, abort.signal, req.headers);
				res.off("close", onClose);
				if (result.kind === "json") sendJson(res, result.status, result.obj, result.headers);
				else if (result.kind === "text") sendText(res, result.status, result.body);
				else if (result.kind === "none") {} else await sendFile(res, result.file, result.contentType, req);
			} catch (e) {
				res.off("close", onClose);
				if (!res.destroyed && !res.writableEnded) sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
			}
	};
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: ROUTE_PREFIX,
		// DSH 0.3.0-rc.2 起 WebRoute 默认 auth="required"；桌宠路由自带跨站写校验，
		// 并明确支持本机脚本不带 DSH Cookie 访问 /healthz、/broadcast 等（见 README）。
		auth: "anonymous",
		handler: assetRouteHandler
	}), "dsh-columbina-pet: /dsh-columbina-pet-7340 asset route");
	/**
	 * 兼容期：旧客户端/书签仍请求 `/dsh-pet-7340`。
	 * 若该前缀已被上游 dsh-pet 占用会抛 duplicate prefix，这里吞掉即可——新前缀才是主路径。
	 */
	ctx.effect(() => {
		if (!LEGACY_ROUTE_ENABLED) {
			console.log("[dsh-pet] 旧前缀 /dsh-pet-7340 默认关闭（DSH_PET_LEGACY_ROUTE=1 可开启）");
			return () => {};
		}
		try {
			return ctx.webServer.register({
				kind: "prefix",
				path: "/dsh-pet-7340",
				auth: "anonymous",
				handler: assetRouteHandler
			});
		} catch (error) {
			diag(ctx.logger, "warn", `dsh-columbina-pet: 旧前缀 /dsh-pet-7340 注册失败（多半是上游 dsh-pet 已占用），忽略：${error instanceof Error ? error.message : String(error)}`);
			return () => {};
		}
	}, "dsh-columbina-pet: legacy /dsh-pet-7340 asset route");
	ctx.effect(() => {
		const dispose = ctx.on("session/event", (session, event) => {
			const type = event?.type;
			if (!type) return;
			const sessionId = String(session?.header?.id ?? session?.id ?? "unknown");
			if ((type === "assistant/message" || type === "assistant/attempt") && event.seq >= (session?.inheritedEventCount ?? 0)) {
				const request = type === "assistant/attempt" ? session?.requestContext?.() ?? session?.requestHeader?.()?.config : undefined;
				usageLedger.session(sessionId, event, request);
			}
			if (type === "todo/write") {
				if (workStatus.has(sessionId)) {
					workStatus.setTask(sessionId, currentTaskFromTodo(event));
					publishWorkStatus();
				}
				return;
			}
			if (type === "user/message") {
				const source = event?.data?.source;
				if (source?.kind === "goal") {
					const flags = turnFlags.get(sessionId) ?? {
						goalRound: false,
						closing: null
					};
					flags.goalRound = true;
					turnFlags.set(sessionId, flags);
				}
				return;
			}
			if (type === "turn/start") {
				turnFlags.set(sessionId, {
					goalRound: false,
					closing: null
				});
				workStatus.setTask(sessionId, null);
				publishWorkStatus();
			}
			if (type === "tool/call" && String(event?.data?.name ?? "") === GOAL_UPDATE_TOOL) {
				const action = goalUpdateAction(String(event?.data?.arguments ?? ""));
				if (action) {
					const flags = turnFlags.get(sessionId) ?? {
						goalRound: false,
						closing: null
					};
					flags.closing = action;
					turnFlags.set(sessionId, flags);
				}
			}
			const next = reduceWorkStatus(event, turnFlags.get(sessionId));
			if (!next) {
				if (type === "turn/end") {
					turnFlags.delete(sessionId);
					cancelTerminalCleanup(sessionId);
					workStatus.clear(sessionId);
					publishWorkStatus();
				}
				return;
			}
			const seq = Number(event.seq ?? 0);
			if (!workStatus.setState(sessionId, next, seq)) return;
			publishWorkStatus();
			if (next === "success" || next === "error") scheduleTerminalCleanup(sessionId);
			else cancelTerminalCleanup(sessionId);
		});
		return () => {
			dispose();
			usageLedger.dispose();
			for (const t of terminalTimers.values()) clearTimeout(t);
			terminalTimers.clear();
		};
	}, "dsh-columbina-pet: work-status session events");
	ctx.effect(() => {
		const sessionDispose = ctx.on(
			"session/event",
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(session, event) => {
				if (!shouldNotifySession(session)) return;
				if (isCompletionTurnEnd(event)) {
					scheduleCompletionNotify(sessionIdOf(session), event);
					return;
				}
				const frame = reduceNotifyFrame(event);
				if (frame) pushNotifyFrame(withSessionId(frame, sessionIdOf(session)));
			}
);
		const errorDispose = ctx.on(
			"agent/error",
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(payload) => {
				pushNotifyFrame(agentErrorFrame(payload?.error));
			}
);
		return () => {
			for (const t of notifyActivityTimers.values()) clearTimeout(t);
			notifyActivityTimers.clear();
			sessionDispose();
			errorDispose();
		};
	}, "dsh-columbina-pet: notify frames");
	ctx.effect(() => ctx.commands.register({
		name: "balance",
		description: "手动触发桌宠余额显示（立即弹出余额气泡）",
		handler: () => {
			refreshBalance(true);
			return {
				kind: "success",
				text: "已触发桌宠余额显示"
			};
		}
	}), "dsh-columbina-pet: /balance command");
	ctx.effect(() => {
		let disposed$1 = false;
		let timer = null;
		function arm(sec) {
			if (disposed$1) return;
			timer = setTimeout(() => void tick(), Math.max(1e3, sec * 1e3));
		}
		async function tick() {
			let sec;
			try {
				const cfg = readAllConfig(configPaths);
				sec = balancePeriodSec(cfg);
				if (flattenPetList(cfg).some((p) => p.balanceEnabled === true)) await refreshBalance();
			} catch {
				return;
			}
			arm(sec);
		}
		tick();
		return () => {
			disposed$1 = true;
			if (timer !== null) clearTimeout(timer);
		};
	}, "dsh-columbina-pet: balance poll");
	ctx.effect(() => {
		let disposed$1 = false;
		let timer = null;
		function arm(sec) {
			if (disposed$1) return;
			timer = setTimeout(() => void tick(), Math.max(1e3, sec * 1e3));
		}
		function tick() {
			let next = 300;
			try {
				const cfg = readAllConfig(configPaths);
				const now = Date.now();
				let min = Infinity;
				for (const pet of flattenPetList(cfg)) {
					const petId = String(pet.id ?? "");
					if (!petId) continue;
					const found = findPetInstance(cfg, petId);
					if (!found) continue;
					const schedule = automaticWhisperSchedule(ctx.standaloneAi, pet.whisperEnabled === true, whisperPeriodSec(found.conf));
					if (!schedule.enabled) continue;
					const sec = schedule.periodSec;
					min = Math.min(min, sec);
					if (now - (lastWhisperAt.get(petId) ?? 0) < sec * 1e3) continue;
					if (lock.locked(petId)) continue;
					lastWhisperAt.set(petId, now);
					publishWhisper(petId).catch(() => {});
				}
				if (Number.isFinite(min)) next = min;
			} catch {
				return;
			}
			arm(next);
		}
		tick();
		return () => {
			disposed$1 = true;
			if (timer !== null) clearTimeout(timer);
		};
	}, "dsh-columbina-pet: whisper poll");
	ctx.effect(() => ctx.commands.register({
		name: "pet",
		description: "选择桌宠（/chat 对话的目标；支持选择框或手输 id/名字）",
		input: { hint: "[宠物 id 或名字]（留空查看当前）" },
		handler: ({ rawInput }) => {
			const arg = rawInput.trim();
			let eff;
			try {
				eff = effectivePetList();
			} catch {
				eff = [];
			}
			if (!arg) {
				const cur = resolveActivePetId();
				const found = eff.find((p) => String(p.id) === cur);
				return {
					kind: "success",
					text: "当前桌宠：" + (found ? petDisplayName(found) : cur || "（无可交互桌宠）")
				};
			}
			const byId = eff.find((p) => String(p.id) === arg);
			if (byId) {
				activePetId = String(byId.id);
				return {
					kind: "success",
					text: "已选择桌宠：" + petDisplayName(byId)
				};
			}
			const byName = eff.filter((p) => petDisplayName(p) === arg);
			if (byName.length === 1) {
				activePetId = String(byName[0].id);
				return {
					kind: "success",
					text: "已选择桌宠：" + petDisplayName(byName[0])
				};
			}
			if (byName.length > 1) return {
				kind: "error",
				text: "「" + arg + "」有 " + byName.length + " 只桌宠（id：" + byName.map((p) => String(p.id)).join("、") + "），请用 id 指定"
			};
			return {
				kind: "error",
				text: "找不到桌宠「" + arg + "」（id 或名字都行；/pet 回车可打开选择框）"
			};
		}
	}), "dsh-columbina-pet: /pet command");
	ctx.effect(() => ctx.commands.register({
		name: "chat",
		description: "与桌宠对话：留空 = 碎碎念一句；输入消息 = 正常对话",
		input: { hint: "[消息]（留空 = 碎碎念）" },
		handler: ({ rawInput }) => {
			const petId = resolveActivePetId();
			if (!petId) return {
				kind: "error",
				text: "没有可交互的桌宠"
			};
			const text = rawInput.trim();
			if (!text) {
				publishWhisper(petId).catch((e) => console.warn("[dsh-pet] 碎碎念异常：" + (e instanceof Error ? e.message : String(e))));
				return {
					kind: "success",
					text: "已让桌宠碎碎念一句"
				};
			}
			if (text.length > 2e3) return {
				kind: "error",
				text: "消息过长（限 2000 字）"
			};
			chatWithPet(petId, text).then((r) => {
				if (!r.ok) console.warn("[dsh-pet] 对话失败 reason=" + r.reason + (r.message ? " " + r.message : ""));
			});
			return {
				kind: "success",
				text: "已发送，桌宠马上回应"
			};
		}
	}), "dsh-columbina-pet: /chat command");
	ctx.effect(() => () => {
		disposed = true;
		if (workFlushTimer !== null) {
			clearTimeout(workFlushTimer);
			workFlushTimer = null;
		}
		lock.releaseAll();
		playback.cancelAll();
		state.cancelAll();
		stopHelper("dsh-host-stop");
	});
	ensureVoicePack();
	// 0.3 的认证插件可能晚于桌宠挂载。等加载器就绪再取入口，不阻塞插件自身加载。
	const loading = typeof ctx.connection?.authenticatedUrl === "function" ? null : ctx.get?.("loader", false)?.await?.();
	if (loading) loading.then(startHelper, startHelper);
	else startHelper();
}

//#endregion
export { apply, inject, name };
