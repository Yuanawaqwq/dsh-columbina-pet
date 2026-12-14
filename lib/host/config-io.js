import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { withPathLock } from "../voice-prefs-lock.js";

/** 同一配置文件的写事务队列：先按路径串行（同进程），再用内核端点的路径锁串行（跨进程）。 */
const queues = new Map();

function queueKey(file) {
	const key = resolve(file);
	return process.platform === "win32" ? key.toLowerCase() : key;
}

/**
 * 在配置文件锁内执行读-改-写事务。
 * 锁键固定为传入文件（用户的 main-config.jsonc；/pet-display 写宠物条目文件时也用用户主配置路径），
 * 这样 PUT /config、POST /pet-display 与不同宿主进程的写入都不会交叉覆盖。
 * 等不到锁时抛 ECONFIGBUSY，让路由明确报错，绝不跳过锁继续写。
 */
export async function withConfigFileLock(file, operation, waitMs = 5000) {
	const key = queueKey(file);
	const previous = queues.get(key) ?? Promise.resolve();
	let release;
	const gate = new Promise((resolveGate) => { release = resolveGate; });
	const tail = previous.then(() => gate);
	queues.set(key, tail);
	await previous;
	try {
		let entered = false;
		const result = await withPathLock(file, async () => {
			entered = true;
			return operation();
		}, waitMs);
		if (!entered) {
			const error = new Error("配置正被另一个 DSH 进程写入，请稍后重试");
			error.code = "ECONFIGBUSY";
			throw error;
		}
		return result;
	} finally {
		release();
		if (queues.get(key) === tail) queues.delete(key);
	}
}

/** 原子替换配置：先写同目录唯一临时文件，再 rename 覆盖目标；调用方必须持有 withConfigFileLock。 */
export async function atomicWriteConfig(file, text) {
	await mkdir(dirname(file), { recursive: true });
	const temp = file + "." + randomUUID() + ".tmp";
	try {
		await writeFile(temp, text, { encoding: "utf8", flag: "wx" });
		await rename(temp, file);
	} finally {
		await unlink(temp).catch(() => {});
	}
}
