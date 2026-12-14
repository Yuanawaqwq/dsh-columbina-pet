import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withPathLock } from "../voice-prefs-lock.js";
import { createUsageHistory } from "./usage-history.js";
import { digest, parseRates, sessionRow, summarizeUsage, usageRow } from "./usage.js";

const limit = 5000;
const empty = () => ({ version: 1, enabled: false, since: null, resumed: null, trimmed: false, rows: [], rates: {} });

async function load(file) {
	try {
		const text = await readFile(file, "utf8");
		const [header, ...lines] = text.trimEnd().split("\n");
		const state = JSON.parse(header);
		if (state?.version !== 1 || typeof state.enabled !== "boolean" || !state.rates || !text.endsWith("\n")) {
			throw new Error("invalid ledger");
		}
		state.rows = lines.map(line => JSON.parse(line));
		return state;
	} catch (error) {
		if (error.code === "ENOENT") return empty();
		throw error; // 不拿空账本覆盖读不出来的记录。
	}
}

async function save(file, state) {
	const temp = file + "." + randomUUID() + ".tmp";
	try {
		const { rows, ...header } = state;
		const text = [header, ...rows].map(value => JSON.stringify(value)).join("\n") + "\n";
		await writeFile(temp, text, { flag: "wx", mode: 0o600 });
		await rename(temp, file);
	} finally {
		await unlink(temp).catch(() => {});
	}
}

function change(state, action, now, history) {
	switch (action?.type) {
		case "recording":
			if (typeof action.enabled !== "boolean") return false;
			if (action.enabled && !state.enabled) {
				state.since ??= now;
				state.resumed = now;
			}
			state.enabled = action.enabled;
			return true;
		case "clear":
			if (action.confirm !== true) return false;
			state.rows = [];
			state.trimmed = false;
			state.since = state.resumed = state.enabled ? now : null;
			return true;
		case "rates": {
			const rates = parseRates(action.rates);
			if (!rates || !action.key || (!state.rows.some(r => r.key === action.key) && !history.hasModel(action.key))) return false;
			if (Object.keys(rates).length) state.rates[action.key] = rates;
			else delete state.rates[action.key];
			return true;
		}
		default: return false;
	}
}

const reply = (status, obj) => ({ kind: "json", status, obj, headers: { "cache-control": "no-store" } });

export function createUsageLedger(root, profile, services = {}) {
	const history = createUsageHistory(services.sessions);
	const file = join(root, "usage", digest(profile) + ".jsonl");
	let pending = Promise.resolve();
	let missed = 0;
	// 逐次串行化，跨进程再用同一路径锁。面板读操作等待之前入队的写入。
	function transact(operation) {
		const task = pending.then(async () => {
			const result = await withPathLock(file, async () => operation(await load(file)), 2000);
			if (result === null) throw new Error("busy");
			return result;
		});
		pending = task.catch(() => {});
		return task;
	}

	function record(row) {
		if (!row || !existsSync(file)) return;
		return transact(async state => {
			if (!state.enabled || row.at < state.resumed || state.rows.some(r => r.id === row.id)) return;
			if (state.trimmed && row.at < state.rows[0].at) return;
			// 一次正常调用只追加一行。控制项变更、乱序或满额轮换才原子重写。
			if (state.rows.length < limit && (!state.rows.length || row.at >= state.rows.at(-1).at)) {
				await appendFile(file, JSON.stringify(row) + "\n");
				return;
			}
			state.rows.push(row);
			state.rows.sort((a, b) => a.at - b.at);
			if (state.rows.length > limit) {
				state.rows.splice(0, 250);
				state.trimmed = true;
			}
			await save(file, state);
		}).catch(() => { missed++; });
	}

	async function route(url, method, body, headers) {
		// HTTP 只接受同源浏览器。桌面桥接直接进处理器，不开放通配 CORS。
		if (headers && (headers.origin === "null" ||
			(headers["sec-fetch-site"] && !["same-origin", "none"].includes(headers["sec-fetch-site"])))) {
			return reply(403, { error: "origin" });
		}
		if (method !== "GET" && method !== "POST") return reply(405, { error: "method" });
		let action;
		if (method === "POST") {
			if (headers && headers["content-type"]?.split(";")[0] !== "application/json") return reply(415, { error: "json" });
			try { action = JSON.parse(body); } catch { return reply(400, { error: "json" }); }
		}
		try {
			// 外部服务和汇总都不占用实时账本的文件锁。
			if (action?.type === "balance") {
				const result = await services.balance?.().catch(() => null);
				const wallets = result?.ok ? result.data.wallets.map(({ currency, total }) => ({ currency, total })) : [];
				return reply(200, { wallets });
			}
			if (method === "GET" && url.searchParams.has("progress")) return reply(200, { history: history.progress });
			const state = await transact(async state => {
				if (method === "POST" && action?.type !== "history") {
					if (!change(state, action, Date.now(), history)) return false;
					await save(file, state);
					if (action.type === "clear") {
						missed = 0;
						history.clear();
					}
				}
				return state;
			});
			if (!state) return reply(400, { error: "action" });
			if (action?.type === "history") {
				if (action.enabled === false) history.clear();
				else history.start();
			}
			const progress = history.progress;
			if (progress) state.rows = history.merge(state.rows);
			return reply(200, {
				profile, enabled: state.enabled, since: state.since, trimmed: state.trimmed,
				history: progress, first: state.rows[0]?.at, limit, missed, ...summarizeUsage(state, url.searchParams)
			});
		} catch {
			return reply(503, { error: "storage" });
		}
	}

	return {
		route,
		dispose: history.clear,
		session: (id, event, request) => record(sessionRow(id, event, request)),
		pet: (source, selection, usage, status) => record(usageRow(source, selection, usage, status))
	};
}
