#!/usr/bin/env node
/**
 * 下载语音包（三语官方原声）到外置目录（默认 ~/.dsh/columbina-pet/voice/official）。
 *
 * 为什么外置：语音占整包约 18%，但只在「原声台词」开启且命中对应台词时才用到；
 * 把它从仓库里摘出去，安装体积能小一大截，需要时再拉一次即可（与 Electron 同一思路）。
 * 目标目录可以放在包外，升级换包时不会跟着被 pnpm 替换。
 *
 * 用法：
 *   node scripts/ensure-voice.mjs
 *   DSH_VOICE_PACK_FILE=D:/packs/voice.tar.gz node scripts/ensure-voice.mjs   # 本地包
 *   DSH_VOICE_PACK_SHA256=<sha256>  # 自备归档时显式指定；默认使用 package.json 中的校验值
 *   DSH_VOICE_PACK_URL=https://... node scripts/ensure-voice.mjs              # 只访问自定义地址，仍校验 SHA
 *   DSH_VOICE_PACK_TARGET=/path/to/voice/official node scripts/ensure-voice.mjs
 *   DSH_COLUMBINA_VOICE_TIMEOUT_MS=120000 DSH_COLUMBINA_VOICE_STALL_MS=20000 node scripts/ensure-voice.mjs
 *
 * 只补缺失的音轨。下载失败时保留原有语音并退出（1）。
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fillVoiceFiles, inspectVoicePack, readVoiceIndex, unpackVoicePack, voiceManifest, writeVoicePackMarker } from "../lib/voice-pack.js";
import { withPathLock } from "../lib/voice-prefs-lock.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dshHome = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || homedir(), ".dsh");
const userDir = join(dshHome, "columbina-pet");
const markerFile = join(userDir, "voice-pack.json");
const targetOfficial = resolve(process.env.DSH_VOICE_PACK_TARGET || join(userDir, "voice", "official"));
const voiceDir = join(root, "runtime", "electron-helper", "voice");

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version || "0.0.0";
const pack = pkg.voicePack || {};
const baseUrl = process.env.DSH_VOICE_PACK_URL || pack.url ||
	`https://github.com/Yuanawaqwq/dsh-columbina-pet/releases/download/v${version}/dsh-columbina-pet-voice-${version}.tar.gz`;
const expectSha = (process.env.DSH_VOICE_PACK_SHA256 || pack.sha256 || "").toLowerCase();
const defaultBudgetMs = 120000;
const requestedBudgetMs = Number(process.env.DSH_COLUMBINA_VOICE_TIMEOUT_MS);
const budgetMs = Number.isFinite(requestedBudgetMs) && requestedBudgetMs > 0 ? requestedBudgetMs : defaultBudgetMs;
const installWaitMs = 3 * Math.max(budgetMs, defaultBudgetMs) + 30000;

function verifyArchive(bytes) {
	const sha = createHash("sha256").update(bytes).digest("hex");
	if (sha !== expectSha) {
		const error = new Error(`sha256 不匹配：${sha}`);
		error.code = "VOICE_PACK_SHA256";
		throw error;
	}
}

/** 依次尝试：直连 → ghfast.top → gh-proxy.com（公开镜像，均为前缀拼接）。 */
function candidates() {
	const list = [{ label: "主源", url: baseUrl }];
	if (process.env.DSH_VOICE_PACK_URL) return list;
	list.push(
		{ label: "ghfast", url: "https://ghfast.top/" + baseUrl },
		{ label: "gh-proxy", url: "https://gh-proxy.com/" + baseUrl }
	);
	return list;
}

/** 单次下载：总预算 + 停滞检测（长时间没有新字节就立刻换镜像，而不是干等满预算）。 */
async function fetchArchive(url) {
	const stallMs = Number(process.env.DSH_COLUMBINA_VOICE_STALL_MS) || 20000;
	console.log(`[voice] 下载语音包 ${url}（总预算 ${Math.round(budgetMs / 1000)}s，停滞 ${Math.round(stallMs / 1000)}s 换镜像）`);
	const ctrl = new AbortController();
	const startedAt = Date.now();
	let lastByteAt = startedAt;
	let got = 0;
	let reason = "";
	const tick = setInterval(() => {
		const now = Date.now();
		if (now - startedAt > budgetMs) {
			reason = `总预算 ${Math.round(budgetMs / 1000)}s 用完（已收 ${(got / 1048576).toFixed(1)} MB）`;
			ctrl.abort();
		} else if (now - lastByteAt > stallMs) {
			reason = `${Math.round(stallMs / 1000)}s 没有新字节（已收 ${(got / 1048576).toFixed(1)} MB）`;
			ctrl.abort();
		}
	}, 500);
	try {
		let res;
		try {
			res = await fetch(url, { redirect: "follow", signal: ctrl.signal });
		} catch (error) {
			throw new Error(`下载请求失败：${error && error.message ? error.message : String(error)}`);
		}
		if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
		const total = Number(res.headers.get("content-length")) || 0;
		const chunks = [];
		for await (const chunk of res.body) {
			chunks.push(chunk);
			got += chunk.length;
			lastByteAt = Date.now();
			if (total && got % (4 * 1024 * 1024) < chunk.length) {
				process.stdout.write(`\r[voice] ${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
			}
		}
		process.stdout.write("\n");
		if (reason) throw new Error(reason);
		const buf = Buffer.concat(chunks);
		verifyArchive(buf);
		return buf;
	} catch (error) {
		if (reason) throw new Error(reason);
		throw error;
	} finally {
		clearInterval(tick);
	}
}

async function downloadArchive() {
	if (!/^[a-f0-9]{64}$/.test(expectSha)) throw new Error("语音包缺少有效的 SHA-256");
	if (process.env.DSH_VOICE_PACK_FILE) {
		const bytes = readFileSync(process.env.DSH_VOICE_PACK_FILE);
		verifyArchive(bytes);
		return bytes;
	}
	const failures = [];
	for (const { label, url } of candidates()) {
		try {
			return await fetchArchive(url);
		} catch (e) {
			failures.push({ label, error: e });
			console.warn(`[voice] ${url} 失败：${e instanceof Error ? e.message : String(e)}`);
		}
	}
	const main = failures.find(({ error }) => error?.code === "VOICE_PACK_SHA256") ?? failures[0];
	const describe = ({ label, error }) => label + "：" + String(error?.message ?? error).replace(/\s+/g, " ").slice(0, 100);
	const details = [main, ...failures.filter((failure) => failure !== main)].map(describe);
	throw new Error(details.join("；"));
}

function mergeVoicePack(source, manifest) {
	let live = inspectVoicePack(targetOfficial, manifest);
	if (!live.ready) {
		fillVoiceFiles(source, targetOfficial, live.missing);
		live = inspectVoicePack(targetOfficial, manifest);
	}
	if (live.ready) writeVoicePackMarker(markerFile, version, targetOfficial, manifest, live);
	return live;
}

function removeStaging(staging) {
	try {
		rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
	} catch (error) {
		console.warn(`[voice] 清理语音临时目录失败：${error.message}`);
	}
}

async function install() {
	// The destination lock covers its staging directories. Give each tar process
	// a new directory in case one from a killed installer is still exiting.
	const temp = tmpdir();
	// Acquiring the lock inside targetOfficial creates the directory on a fresh install.
	const target = realpathSync.native(targetOfficial);
	const targetKey = process.platform === "win32" ? target.toLowerCase() : target;
	const stagingPrefix = `dsh-columbina-voice-${createHash("sha256").update(targetKey).digest("hex").slice(0, 24)}-`;
	try {
		for (const entry of readdirSync(temp, { withFileTypes: true })) {
			if (entry.isDirectory() && entry.name.startsWith(stagingPrefix)) {
				removeStaging(join(temp, entry.name));
			}
		}
	} catch (error) {
		console.warn(`[voice] 检查语音临时目录失败：${error.message}`);
	}
	const manifest = voiceManifest(readVoiceIndex(join(voiceDir, "voice-index.js")));
	const existing = mergeVoicePack(join(voiceDir, "official"), manifest);
	if (existing.ready) {
		console.log(`[voice] 三语音轨已齐全（${existing.files}），跳过下载`);
		return;
	}

	const bytes = await downloadArchive();
	const staging = mkdtempSync(join(temp, stagingPrefix));
	try {
		const { source } = await unpackVoicePack(staging, bytes, manifest);
		const installed = mergeVoicePack(source, manifest);
		if (!installed.ready) throw new Error(`语音安装不完整，仍缺 ${installed.missing.length} 条音轨`);
		console.log(`[voice] 完成：${installed.files} 条音轨 → ${targetOfficial}`);
	} finally {
		removeStaging(staging);
	}
}

try {
	// The owner rechecks the destination before downloading. Process exit releases the lock.
	const result = await withPathLock(join(targetOfficial, ".voice-pack-install"), install, installWaitMs, 150);
	if (result === null) throw new Error("等待同一语音目录安装超时，请稍后重试");
} catch (e) {
	console.error("[voice] 需要原声时请重跑 node node_modules/dsh-columbina-pet/scripts/ensure-voice.mjs");
	console.error(`[voice] 安装失败：${e instanceof Error ? e.message : String(e)}`);
	process.exitCode = 1;
}
