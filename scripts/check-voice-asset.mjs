#!/usr/bin/env node
/**
 * 发版前置检查：比较 package.json 的语音包配置、实际归档及三语索引。
 *
 * 用法：
 *   node scripts/check-voice-asset.mjs          # HEAD 检查，直连失败时试镜像
 *   node scripts/check-voice-asset.mjs --sha    # 完整下载并校验 SHA-256 与索引清单
 *   node scripts/check-voice-asset.mjs --strict # 网络不可达也算失败（默认只算警告）
 *   node scripts/check-voice-asset.mjs --file voice.tar.gz --index voice-index.js
 *   # --file 离线校验，可用 DSH_VOICE_CHECK_SHA256 / DSH_VOICE_CHECK_BYTES 指定候选包元数据
 *
 * 退出码：
 *   0  资产在、大小对（完整检查时 SHA 与三语清单也满足）
 *   1  资产不存在 / 大小或 SHA 不符 / 解包或清单检查失败
 *   2  参数无效或缺少有效的语音包配置
 *   3  网络不可达，无法判定（默认不算失败；加 --strict 时会变成 1）
 *
 * 单独指定 --index 会下载归档；配 --file 离线检查。
 * 默认地址的 HEAD 或 GET 请求失败时尝试镜像。指定 DSH_VOICE_CHECK_URL 时不追加公共镜像。
 * 传输层用 node:https（不用 fetch/undici）：Windows 上 fetch + AbortController
 * 在退出时偶发 libuv 断言崩溃（UV_HANDLE_CLOSING），也会污染退出码。
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { VOICE_PACK_SOURCES, readVoiceIndex, unpackVoicePack, voiceManifest } from "../lib/voice-pack.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const pack = pkg.voicePack || {};
// 三个环境变量只为测试/临时指向用，正常发版不需要设置。
const customUrl = process.env.DSH_VOICE_CHECK_URL;
const url = String(customUrl || pack.url || "").trim();
const expectSha = String(process.env.DSH_VOICE_CHECK_SHA256 || pack.sha256 || "").toLowerCase();
const expectBytes = Number(process.env.DSH_VOICE_CHECK_BYTES || pack.bytes || 0);
const defaultIndex = join(root, "runtime", "electron-helper", "voice", "voice-index.js");
const TIMEOUT_MS = Number(process.env.DSH_VOICE_CHECK_TIMEOUT_MS) || 20000;

const say = (mark, text) => console.log(`${mark} ${text}`);
const fmt = (n) => n.toLocaleString("en-US");

/** 发一个请求，自动跟最多 5 跳重定向。 */
function request(target, { method = "HEAD", timeout = TIMEOUT_MS } = {}) {
	return new Promise((ok) => {
		let hops = 0;
		const go = (current) => {
			const req = https.request(current, { method, timeout, headers: { "user-agent": "dsh-voice-check" } }, (res) => {
				res.once("error", (error) => ok({ status: 0, bytes: 0, error: error.message }));
				const status = res.statusCode || 0;
				const location = res.headers.location;
				if (status >= 300 && status < 400 && location && hops < 5) {
					hops += 1;
					res.resume();
					try {
						go(new URL(location, current).href);
					} catch (error) {
						ok({ status: 0, bytes: 0, error: error.message });
					}
					return;
				}
				const bytes = Number(res.headers["content-length"]) || 0;
				if (method === "HEAD" || status !== 200) {
					res.resume();
					res.on("end", () => ok({ status, bytes }));
					return;
				}
				const chunks = [];
				let got = 0;
				res.on("data", (chunk) => {
					got += chunk.length;
					if (expectBytes && got > expectBytes) {
						ok({ status, bytes: got });
						res.destroy();
						return;
					}
					chunks.push(chunk);
				});
				res.on("end", () => ok({ status, bytes: got, data: Buffer.concat(chunks, got) }));
			});
			req.on("timeout", () => req.destroy(new Error(`超时 ${timeout} ms`)));
			req.on("error", (error) => ok({ status: 0, bytes: 0, error: error.message }));
			req.end();
		};
		go(target);
	});
}

async function checkArchive(data, indexFile) {
	if (expectBytes && data.length !== expectBytes) {
		throw new Error(`归档大小不符：拿到 ${fmt(data.length)} B，期望 ${fmt(expectBytes)} B`);
	}
	const sha = createHash("sha256").update(data).digest("hex");
	if (sha !== expectSha) throw new Error(`sha256 不符：拿到 ${sha}，期望 ${expectSha}`);
	say("✓", `sha256 一致：${sha.slice(0, 16)}…`);
	const manifest = voiceManifest(readVoiceIndex(indexFile));
	const temp = realpathSync(tmpdir());
	const staging = mkdtempSync(join(temp, "dsh-columbina-voice-check-"));
	try {
		const { files } = await unpackVoicePack(staging, data, manifest);
		say("✓", `归档包含索引要求的全部 ${files} 条三语音轨`);
	} finally {
		rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
	}
}

async function main(options) {
	const indexFile = options.index ?? defaultIndex;
	const strict = options.strict || process.env.DSH_VOICE_CHECK_STRICT === "1";
	if (options.file === "" || options.index === "") {
		say("✗", "--file 和 --index 需要文件路径");
		return (process.exitCode = 2);
	}
	if ((!options.file && !url) || !/^[a-f0-9]{64}$/.test(expectSha) || !Number.isSafeInteger(expectBytes) || expectBytes < 0) {
		say("✗", "语音包需要有效的 SHA-256（可选 bytes），联网模式还需要 URL");
		return (process.exitCode = 2);
	}
	if (options.file) {
		say("·", `离线检查语音包：${options.file}`);
		await checkArchive(readFileSync(options.file), indexFile);
		return;
	}

	say("·", `检查语音包资产：${customUrl ? "自备源" : url}`);
	if (expectBytes) say("·", `期望大小：${fmt(expectBytes)} B`);

	let directStatus;
	const sources = customUrl ? VOICE_PACK_SOURCES.custom : VOICE_PACK_SOURCES.preflight;
	for (const { prefix: mirror } of sources) {
		const source = mirror || "直连";
		const target = mirror + url;
		const probe = await request(target);
		if (!mirror) directStatus = probe.status;
		if (probe.status !== 200) {
			say("⚠", `${source} HEAD 失败：${probe.status || probe.error}`);
			continue;
		}
		if (expectBytes && probe.bytes && probe.bytes !== expectBytes) {
			say("✗", `${source} HEAD 大小不符：拿到 ${fmt(probe.bytes)} B，期望 ${fmt(expectBytes)} B`);
			return (process.exitCode = 1);
		}

		if (options.sha || options.index) {
			say("·", `${source} 下载并校验 SHA-256 与三语清单…`);
			const got = await request(target, { method: "GET", timeout: 300000 });
			if (got.status !== 200) {
				say("⚠", `${source} GET 下载失败：${got.status || got.error}`);
				continue;
			}
			if (expectBytes && got.bytes !== expectBytes) {
				say("✗", `${source} 下载大小不符：拿到 ${fmt(got.bytes)} B，期望 ${fmt(expectBytes)} B`);
				return (process.exitCode = 1);
			}
			await checkArchive(got.data, indexFile);
		}

		say("✓", mirror ? `镜像可取：${mirror}（${fmt(probe.bytes)} B）` : `直连可取：200，${fmt(probe.bytes)} B`);
		say("✓", "语音包资产自检通过");
		process.exitCode = 0;
		return;
	}

	if (directStatus === 404 || directStatus === 410) {
		say("✗", `主源资产不可取（HTTP ${directStatus}）`);
		return (process.exitCode = 1);
	}
	say("⚠", "无法判定：未能完成所请求的检查");
	process.exitCode = strict ? 1 : 3;
}

let options;
try {
	({ values: options } = parseArgs({ options: {
		sha: { type: "boolean" }, strict: { type: "boolean" },
		file: { type: "string" }, index: { type: "string" },
	} }));
} catch (error) {
	say("✗", error.message);
	process.exitCode = 2;
}
if (options) await main(options).catch((error) => {
	say("✗", error.message);
	process.exitCode = 1;
});
