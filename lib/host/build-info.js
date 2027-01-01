import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// 入口哈希供旧客户端和发布工具核对。模块指纹还要覆盖单独替换、增加和删除的文件。
export function createBuildInfo(root) {
	const cache = new Map();
	function fileSha(rel) {
		try {
			const file = join(root, rel);
			const { mtimeMs, ctimeMs, size } = statSync(file);
			const key = [mtimeMs, ctimeMs, size].join(":");
			const previous = cache.get(rel);
			if (previous?.key === key) return previous.sha;
			const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
			cache.set(rel, { key, sha });
			return sha;
		} catch {
			return null;
		}
	}
	function version() {
		try {
			return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version || null;
		} catch {
			return null;
		}
	}
	function modulesSha() {
		try {
			const hash = createHash("sha256");
			for (const dir of ["lib", "lib/host", "lib/shared"]) {
				for (const name of readdirSync(join(root, dir)).sort()) {
					const rel = dir + "/" + name;
					if (!/\.[cm]?js$/.test(name) || rel === "lib/client.js") continue;
					const sha = fileSha(rel);
					if (!sha) return null;
					hash.update(rel + "\0" + sha + "\n");
				}
			}
			return hash.digest("hex");
		} catch {
			return null;
		}
	}

	const activatedVersion = version() ?? "0.0.0";
	const activatedBuildSha256 = fileSha("lib/index.js");
	const activatedHostModulesSha256 = modulesSha();
	function snapshot() {
		const diskVersion = version();
		const buildSha256 = fileSha("lib/index.js");
		const hostModulesSha256 = modulesSha();
		return {
			version: diskVersion ?? activatedVersion, diskVersion, activatedVersion,
			buildSha256, activatedBuildSha256, hostModulesSha256, activatedHostModulesSha256,
			needsRestart: (diskVersion !== null && diskVersion !== activatedVersion) ||
				buildSha256 !== activatedBuildSha256 || hostModulesSha256 !== activatedHostModulesSha256,
			clientBuildSha: fileSha("lib/client.js")
		};
	}
	return { activatedVersion, activatedBuildSha256, snapshot };
}
