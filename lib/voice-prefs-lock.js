import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";

const WAIT_MS = 300;

function lockAddress(file) {
	const dir = dirname(file);
	mkdirSync(dir, { recursive: true });
	let canonical = join(realpathSync.native(dir), basename(file));
	if (process.platform === "win32") canonical = canonical.toLowerCase();
	const digest = createHash("sha256").update(canonical).digest();
	// A kernel-owned endpoint is released even if the owner exits mid-write.
	// A local port collision on POSIX returns busy without entering the critical section.
	return process.platform === "win32"
		? { path: "\\\\.\\pipe\\dsh-columbina-prefs-" + digest.toString("hex") }
		: { host: "127.0.0.1", port: 18000 + digest.readUInt32BE() % 30000, exclusive: true };
}

function listen(server, address) {
	return new Promise((resolve, reject) => {
		const onError = (error) => {
			server.off("listening", onListening);
			reject(error);
		};
		const onListening = () => {
			server.off("error", onError);
			resolve();
		};
		server.once("error", onError);
		server.once("listening", onListening);
		server.listen(address);
	});
}

export function withVoicePrefsLock(file, operation) {
	return withPathLock(file, operation, WAIT_MS);
}

export async function withPathLock(file, operation, waitMs, retryMs = 8) {
	const address = lockAddress(file);
	const deadline = performance.now() + waitMs;
	const server = createServer((socket) => socket.destroy());
	for (;;) {
		try {
			await listen(server, address);
			break;
		} catch (error) {
			if (error?.code !== "EADDRINUSE") throw error;
			const remaining = deadline - performance.now();
			if (remaining <= 0) return null;
		await setTimeout(Math.min(remaining, retryMs + Math.random() * retryMs));
		}
	}
	try {
		return await operation();
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}
