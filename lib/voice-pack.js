import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const LANGUAGES = ["zh", "ja", "en"];
const FILE_NAME = /^[a-z0-9_-]+[.]ogg$/i;

// 安装与发布预检沿用各自的镜像优先级。自备地址只访问指定来源。
const primary = { label: "主源", prefix: "" };
const ghfast = { label: "ghfast", prefix: "https://ghfast.top/" };
const ghProxy = { label: "gh-proxy", prefix: "https://gh-proxy.com/" };
export const VOICE_PACK_SOURCES = {
	install: [primary, ghfast, ghProxy],
	preflight: [primary, ghProxy, ghfast],
	custom: [primary]
};

export function readVoiceIndex(file) {
	const source = readFileSync(file, "utf8");
	const from = source.indexOf("{");
	const to = source.lastIndexOf("}");
	if (from < 0 || to <= from) throw new Error("voice-index.js 结构不可解析");
	return JSON.parse(source.slice(from, to + 1));
}

export function voiceManifest(index) {
	if (!Array.isArray(index?.lines) || !index.lines.length) throw new Error("缺少原声台词索引");
	const titles = new Map();
	const expected = { zh: 0, ja: 0, en: 0 };
	for (const [i, line] of index.lines.entries()) {
		for (const lang of LANGUAGES) {
			const rel = line?.f?.[lang];
			if (typeof rel !== "string" || !rel.startsWith(lang + "/") || !FILE_NAME.test(rel.slice(lang.length + 1))) {
				throw new Error(`原声台词 ${i} 的 ${lang} 音轨路径无效`);
			}
			if (!titles.has(rel)) {
				titles.set(rel, line.label || rel);
				expected[lang]++;
			}
		}
	}
	const paths = [...titles.keys()].sort();
	return {
		paths,
		titles,
		expected,
		sha256: createHash("sha256").update(paths.join("\n")).digest("hex")
	};
}

function fileSize(file) {
	try {
		const stat = lstatSync(file);
		return stat.isFile() ? stat.size : 0;
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return 0;
		throw error;
	}
}

export function inspectVoicePack(dir, manifest) {
	const present = { zh: 0, ja: 0, en: 0 };
	const missing = [];
	let bytes = 0;
	for (const rel of manifest.paths) {
		const size = fileSize(join(dir, rel));
		if (size > 0) {
			present[rel.slice(0, 2)]++;
			bytes += size;
		} else {
			missing.push(rel);
		}
	}
	return {
		ready: missing.length === 0,
		present,
		files: manifest.paths.length - missing.length,
		bytes,
		missing
	};
}

// The caller verifies the archive hash and owns the staging directory.
export async function unpackVoicePack(staging, archiveBytes, manifest) {
	const archive = "voice.tar.gz";
	writeFileSync(join(staging, archive), archiveBytes);
	const tar = process.env.TAR_BIN || "tar";
	await new Promise((resolve, reject) => {
		// Relative paths keep GNU tar on Windows from interpreting a drive letter as a host.
		const child = spawn(tar, ["-xzf", archive, "-C", "."], { cwd: staging, stdio: ["ignore", "inherit", "inherit"] });
		child.once("error", reject);
		child.once("close", (code) => code === 0 ? resolve() : reject(new Error(`${tar} exit ${code}`)));
	});
	const source = join(staging, "official");
	for (const subdir of ["", ...LANGUAGES]) {
		if (!lstatSync(join(source, subdir), { throwIfNoEntry: false })?.isDirectory()) {
			throw new Error(`语音归档缺少目录：official/${subdir}`);
		}
	}
	const status = inspectVoicePack(source, manifest);
	if (!status.ready) throw new Error(`语音归档缺少 ${status.missing.length} 条音轨（如 ${status.missing[0]}）`);
	return { source, files: status.files };
}

function atomicWrite(file, write) {
	mkdirSync(dirname(file), { recursive: true });
	const temp = file + "." + randomUUID() + ".tmp";
	try {
		write(temp);
		renameSync(temp, file);
	} finally {
		try { unlinkSync(temp); } catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	}
}

// The caller holds the destination lock. Each completed file is safe to keep on a retry.
export function fillVoiceFiles(source, target, missing) {
	for (const rel of missing) {
		const input = join(source, rel);
		const output = join(target, rel);
		if (fileSize(input) > 0 && fileSize(output) === 0) {
			atomicWrite(output, (temp) => copyFileSync(input, temp));
		}
	}
}

export function writeVoicePackMarker(file, version, dir, manifest, status) {
	let prev;
	try { prev = JSON.parse(readFileSync(file, "utf8")); } catch {}
	if (prev?.version === version && prev.dir === dir && prev.manifestSha256 === manifest.sha256 &&
		prev.files === status.files && prev.bytes === status.bytes) return;
	const marker = {
		version,
		dir,
		at: new Date().toISOString(),
		manifestSha256: manifest.sha256,
		files: status.files,
		bytes: status.bytes
	};
	atomicWrite(file, (temp) => writeFileSync(temp, JSON.stringify(marker, null, 2)));
}
